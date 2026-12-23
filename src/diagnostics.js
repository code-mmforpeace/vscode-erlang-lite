const vscode = require("vscode");
const lite = require("./erlang_lite");

function pickExport(obj, prefix) {
    if (!obj) return void 0;
    const keys = Object.keys(obj);
    const key = keys.find(k => k.toLowerCase().startsWith(prefix));
    return key ? obj[key] : void 0;
}

const analyzeDocument = pickExport(lite, "anal");

let liteLogChannel = void 0;
function liteLog(msg) {
    try {
        if (!liteLogChannel) liteLogChannel = vscode.window.createOutputChannel("Ctags Companion");
        liteLogChannel.appendLine("[lite] " + msg);
    } catch (e) { }
}

function documentFsPath(document) {
    try {
        if (document && document.uri) {
            return document.uri.fsPath || document.uri.toString();
        }
    } catch (e) { }
    return "";
}

function isErlangFile(fsPath) {
    return /\.(erl|hrl)$/i.test(fsPath);
}

function extractDocument(arg) {
    if (!arg) return void 0;
    if (arg.document) return arg.document;
    if (arg.uri) return arg;
    return void 0;
}

function getDocumentText(document) {
    try { return document.getText(); } catch (e) { return ""; }
}

class LiteDiagnostics {
    constructor() {
        this.collection = void 0;
        this.timers = new Map();
        this.subscriptions = void 0;
    }

    activate(context) {
        const subscriptions = context.subscriptions;
        this.subscriptions = subscriptions;
        this.collection = vscode.languages.createDiagnosticCollection("erlang-lite");
        liteLog("activate collection=" + (!!this.collection) + " analyze=" + (typeof analyzeDocument) + " open=" + (typeof vscode.workspace.onDidOpenTextDocument) + " change=" + (typeof vscode.workspace.onDidChangeTextDocument) + " save=" + (typeof vscode.workspace.onDidSaveTextDocument) + " close=" + (typeof vscode.workspace.onDidCloseTextDocument));

        vscode.workspace.onDidOpenTextDocument(this.onOpenDocument.bind(this), null, subscriptions);
        vscode.workspace.onDidChangeTextDocument(this.onDidChange.bind(this), null, subscriptions);
        vscode.workspace.onDidSaveTextDocument(this.onDidSave.bind(this), null, subscriptions);
        vscode.workspace.onDidCloseTextDocument(this.onCloseDocument.bind(this), null, subscriptions);

        subscriptions.push(this);

        // Fallback: analyse the active editor document even if open event
        // fired before this extension was activated.
        try { setTimeout(() => this.refreshActiveDocument(), 1200); } catch (e) { }
    }

    dispose() {
        for (const timer of this.timers.values()) {
            try { clearTimeout(timer); } catch (e) { }
        }
        this.timers.clear();
        if (this.collection) {
            try { this.collection.dispose(); } catch (e) { }
            this.collection = void 0;
        }
    }

    refreshActiveDocument() {
        try {
            const editor = vscode.window.activeTextEditor;
            const document = editor && editor.document;
            liteLog("refreshActiveDocument editor=" + (!!editor) + " document=" + (!!document) + (document ? " uri=" + this.documentKey(document) : ""));
            if (document) this.schedule(document, 0);
        } catch (e) { liteLog("refreshActiveDocument error=" + (e && e.message)); }
    }

    documentKey(document) {
        try { return document.uri.toString(); } catch (e) { return String(document.uri); }
    }

    schedule(document, delay) {
        if (!document || !document.uri) return;
        const key = this.documentKey(document);
        const oldTimer = this.timers.get(key);
        if (oldTimer !== void 0) {
            try { clearTimeout(oldTimer); } catch (e) { }
        }
        const timer = setTimeout(() => {
            this.timers.delete(key);
            try { this.analyze(document); } catch (e) { liteLog("analyze timer error=" + (e && e.message)); }
        }, delay);
        this.timers.set(key, timer);
    }

    onOpenDocument(document) {
        liteLog("onOpenDocument uri=" + (document && document.uri ? this.documentKey(document) : "none"));
        if (document && document.uri) this.schedule(document, 120);
    }

    onCloseDocument(document) {
        const doc = extractDocument(document);
        if (!doc || !doc.uri) return;
        const key = this.documentKey(doc);
        const oldTimer = this.timers.get(key);
        if (oldTimer !== void 0) {
            try { clearTimeout(oldTimer); } catch (e) { }
            this.timers.delete(key);
        }
        if (this.collection) {
            try { this.collection.delete(doc.uri); } catch (e) { }
        }
    }

    onDidChange(event) {
        const document = extractDocument(event);
        if (document && document.uri) this.schedule(document, 280);
    }

    // alias used when callback name is passed directly
    onDidSave(event) {
        const document = extractDocument(event);
        if (document && document.uri) this.schedule(document, 80);
    }

    analyze(document) {
        if (!this.collection || !analyzeDocument) { liteLog("analyze skip collection=" + (!!this.collection) + " analyze=" + (typeof analyzeDocument)); return; }
        const fsPath = documentFsPath(document);
        if (!isErlangFile(fsPath)) { liteLog("analyze skip non-erlang fsPath=" + fsPath); return; }
        const text = getDocumentText(document);
        liteLog("analyze fsPath=" + fsPath + " textLen=" + (text ? text.length : 0));
        if (!text) {
            try { this.collection.delete(document.uri); } catch (e) { }
            return;
        }

        let rawDiagnostics = [];
        try {
            rawDiagnostics = analyzeDocument(text, { fsPath }) || [];
        } catch (e) {
            liteLog("analyze error=" + (e && e.message));
            return;
        }
        liteLog("analyze raw=" + rawDiagnostics.length);

        const lines = text.split(/\r?\n/);
        const maxColFor = (line) => {
            const value = lines[line];
            return value === void 0 ? 0 : value.length;
        };

        const diagnostics = [];
        for (const item of rawDiagnostics) {
            let startLine = Math.max(0, item.line || 0);
            let endLine = Math.max(startLine, item.endLine || startLine);
            if (endLine >= lines.length) endLine = startLine;

            const startCol = Math.max(0, Math.min(item.col || 0, maxColFor(startLine)));
            let endCol;
            if (endLine !== startLine) {
                endCol = maxColFor(endLine);
            } else {
                const lineLength = maxColFor(startLine);
                const candidate = Math.max(startCol + 1, item.endCol || startCol + 1);
                endCol = lineLength === 0 ? startCol : Math.min(candidate, lineLength);
            }

            const sevKey = Object.keys(item).find(k => k.toLowerCase().indexOf("sev") >= 0);
            const sevStr = sevKey ? item[sevKey] : "";
            const severity = sevStr === "error"
                ? vscode.DiagnosticSeverity.Error
                : vscode.DiagnosticSeverity.Warning;

            const range = new vscode.Range(startLine, startCol, endLine, endCol);
            diagnostics.push(new vscode.Diagnostic(range, item.message || "", severity));
        }

        if (diagnostics.length === 0) {
            try { this.collection.delete(document.uri); liteLog("collection delete uri"); } catch (e) { liteLog("delete error=" + (e && e.message)); }
        } else {
            try { this.collection.set(document.uri, diagnostics); liteLog("collection set n=" + diagnostics.length + " first=" + JSON.stringify(diagnostics[0] && diagnostics[0].toJSON ? diagnostics[0].toJSON() : diagnostics[0]).slice(0, 300)); } catch (e) { liteLog("set error=" + (e && e.message)); }
        }
    }
}

module.exports = { LiteDiagnostics };
