const vscode = require("vscode");
const { getConfiguration, definitionToSymbolInformation } = require("./helpers");
const lite = require("./erlang_lite");

let _rtChannel = void 0;
function rtLog(msg) {
    try {
        if (!_rtChannel) _rtChannel = vscode.window.createOutputChannel("Ctags Companion");
        _rtChannel.appendLine("[rt] " + msg);
    } catch (e) { }
}

const MAX_GREP_RESULTS = 16;

// Reserved words / literals / keywords must not be resolved as symbols:
// e.g. jsx_decoder.erl defines false/true as decoder functions, which made
// hovering the false literal show unrelated definitions.
const RESERVED_WORDS = {};
for (const w of ["true","false","undefined","null","_","after","begin","case","catch","cond","end","fun","if","let","of","receive","try","when","andalso","orelse","and","or","xor","div","rem","band","bor","bsl","bsr","bnot","not","record","define","type","module","include","ifdef","ifndef","else","endif","undef","export","import","spec","callback","behaviour","behavior","compile","file","line","author","vsn","on_load","dialyzer"]) RESERVED_WORDS[w] = true;

function localSymbolKind(kind) {
    const SK = vscode.SymbolKind;
    if (kind === "function") return SK.Function;
    if (kind === "macro") return SK.Constant;
    if (kind === "record") return SK.Struct;
    if (kind === "type") return SK.TypeParameter;
    if (kind === "module") {
        const keys = Object.keys(SK);
        const key = keys.find(k => k.toLowerCase().startsWith("mod") && typeof SK[k] === "number");
        return key ? SK[key] : SK.Variable;
    }
    return SK.Variable;
}

function lineOfLocation(location) {
    try {
        const range = location && location.range;
        if (!range) return -1;
        const start = range.start;
        if (start && typeof start === "object") {
            if (typeof start.line === "number") return start.line;
            if (typeof start.lineNumber === "number") return start.lineNumber;
        }
        if (typeof start === "number") return start;
        if (typeof range.startLine === "number") return range.startLine;
    } catch (e) { }
    return -1;
}

function locationKey(uri, location) {
    const u = uri && uri.toString ? uri.toString() : "";
    return u + ":" + lineOfLocation(location);
}

function isSearchableSymbol(symbol) {
    if (!symbol) return false;
    if (RESERVED_WORDS[symbol]) return false;
    if (symbol === "undefined" || symbol === "null") return false;
    return /^[A-Za-z0-9_@']{1,60}$/.test(symbol);
}

function grepRegexp(symbol) {
    return "^" + symbol + "\\s*(\\|^-record\\s*(\\s*" + symbol + "\\|^-define\\s*(\\s*" + symbol + "\\|^-type\\s+" + symbol + "\\|^-module\\s*(\\s*" + symbol + "\\|^" + symbol + "\\s*=";
}

function shortPath(path, cwd) {
    if (!path) return "";
    if (cwd && path.indexOf(cwd) === 0) return path.slice(cwd.length + 1);
    return path;
}

async function greqWorkspace(exec, cwd, symbol) {
    if (!isSearchableSymbol(symbol)) return [];
    const re = grepRegexp(symbol);
    const rootsList = ["src include apps", "src include"];
    for (const roots of rootsList) {
        try {
            const command = "grep -rn --include=*.erl --include=*.hrl '" + re + "' " + roots + " | head -20";
            const lines = (await exec(command, { cwd })) || [];
            const out = [];
            for (const line of lines) {
                const m = /^([^:]+):(\d+):(.*)$/.exec(line);
                if (!m) continue;
                const relPath = m[1];
                const lineNo = Number(m[2]);
                const text = m[3];
                if (!(lineNo > 0)) continue;
                const col = text.indexOf(symbol);
                out.push({ relPath: relPath, line: lineNo - 1, col: col < 0 ? 0 : col, text: text.trim() });
                if (out.length >= MAX_GREP_RESULTS) break;
            }
            if (out.length > 0) return out;
        } catch (e) { }
    }
    return [];
}

function qualifiedModuleName(wordRange, text) {
    try {
        if (!wordRange || !wordRange.start || !text) return "";
        const lineNo = wordRange.start.line;
        const col = wordRange.start.character;
        const lines = text.split("\n");
        const before = (lines[lineNo] || "").slice(0, col);
        const m = /([A-Za-z0-9_@']+)\s*:\s*$/.exec(before);
        return m ? m[1] : "";
    } catch (e) { return ""; }
}

// Resolve a call written as Module:symbol(...) inside the module's own file.
async function greqModuleSymbol(exec, cwd, moduleName, symbol, add) {
    if (!isSearchableSymbol(moduleName) || !isSearchableSymbol(symbol)) return false;
    try {
        const modCmd = "grep -rn --include=*.erl --include=*.hrl '^-module\\s*(\\s*" + moduleName + "' src include apps | head -3";
        const modLines = (await exec(modCmd, { cwd })) || [];
        let modPath = "";
        for (const line of modLines) {
            const mm = /^([^:]+):(\d+):(.*)$/.exec(line);
            if (mm) { modPath = mm[1]; break; }
        }
        if (!modPath) return false;
        const cmd2 = "grep -n '^" + symbol + "\\s*(' " + modPath + " | head -20";
        const lines2 = (await exec(cmd2, { cwd })) || [];
        let any = false;
        for (const line of lines2) {
            const fm = /^(\d+):(.*)$/.exec(line);
            if (!fm) continue;
            const lineNo = Number(fm[1]);
            const text2 = fm[2];
            const col = text2.indexOf(symbol);
            add(cwd + "/" + modPath, new vscode.Position(lineNo - 1, col < 0 ? 0 : col));
            any = true;
        }
        return any;
    } catch (e) { return false; }
}

function greqLocations(cwd, results) {
    const out = [];
    for (const r of results) {
        try {
            const abs = cwd + "/" + r.relPath;
            const u = vscode.Uri.file ? vscode.Uri.file(abs) : vscode.Uri.parse(abs);
            out.push(new vscode.Location(u, new vscode.Position(r.line, r.col)));
        } catch (e) { }
    }
    return out;
}

// Definitions provider based on readtags command line utility
// https://docs.ctags.io/en/latest/man/readtags.1.html
class ReadtagsProvider {
    /**
     * @param {function(string, object): Promise<string[]>} exec
     */
    constructor(exec) {
        this.exec = exec;
        this._hoverCache = new Map();
    }

    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} position
     * @returns {Promise<vscode.Location[]>}
     */
    async provideDefinition(document, position) {
        if (!document || !document.uri) return [];
        const scope = vscode.workspace.getWorkspaceFolder(document.uri);
        if (scope === undefined) return [];

        const cwd = scope.uri.fsPath;
        const text = document.getText() || "";
        const wordRange = document.getWordRangeAtPosition(position);
        const symbol = (document.getText(wordRange) || "").trim();
        rtLog("provideDefinition sym=" + JSON.stringify(symbol) + " cwd=" + cwd + " doc=" + (document.uri.fsPath || document.uri.toString()));
        if (!symbol || symbol.length > 120) { rtLog("provideDefinition skip symbol"); return []; }
        if (RESERVED_WORDS[symbol]) { rtLog("provideDefinition reserved sym=" + symbol); return []; }
        const merged = [];
        const seen = new Map();
        const add = (loc) => {
            if (!loc) return;
            const key = locationKey(loc.uri, loc);
            if (seen.has(key)) return;
            seen.set(key, true);
            merged.push(loc);
        };

        // 1. Local definitions (function-local variables and current-file symbols)
        try {
            const lineNumber = wordRange && wordRange.start && typeof wordRange.start.line === "number"
                ? wordRange.start.line
                : (position && typeof position.line === "number" ? position.line : 0);
            const localDefinitions = lite.findLocalDefinition(document.getText(), symbol, lineNumber) || [];
            for (const d of localDefinitions) {
                add(new vscode.Location(document.uri, new vscode.Position(d.line, d.col || 0)));
            }
        } catch (e) { }

        // 2. Qualified call Module:symbol(...) - resolve inside the module file first
        let qualifiedResolved = false;
        try {
            const qm = qualifiedModuleName(wordRange, text);
            if (qm) {
                const before = merged.length;
                qualifiedResolved = await greqModuleSymbol(this.exec, cwd, qm, symbol, (path, pos) => {
                    const u = vscode.Uri.file ? vscode.Uri.file(path) : vscode.Uri.parse(path);
                    add(new vscode.Location(u, pos));
                });
                rtLog("provideDefinition module=" + qm + " sym=" + symbol + " resolved=" + qualifiedResolved + " count=" + (merged.length - before));
            }
        } catch (e) { }

        // 3. Workspace grep fallback (works even when the tags file is stale)
        if (!qualifiedResolved) {
            try {
                const greqResults = await greqWorkspace(this.exec, cwd, symbol);
                for (const loc of greqLocations(cwd, greqResults)) add(loc);
            } catch (e) { }
        }

        // 4. readtags (tag file lookup)
        try {
            const command = getConfiguration(scope).get("readtagsGoToDefinitionCommand");
            const definitions = qualifiedResolved ? [] : await this.exec(`${command} '${symbol}' | head -20`, { cwd });
            const locations = (definitions || [])
                .map(d => definitionToSymbolInformation(d, scope))
                .map(si => si.location)
                .filter(loc => !!loc);
            for (const loc of locations) add(loc);
        } catch (e) { }

        rtLog("provideDefinition result sym=" + symbol + " count=" + merged.length + " keys=" + JSON.stringify(merged.map(l => (l.uri && (l.uri.fsPath || l.uri.toString())) + ":" + lineOfLocation(l))));
        return merged;
    }

    /**
     * @param {string} query
     * @returns {Promise<vscode.SymbolInformation[]>}
     */
    async provideWorkspaceSymbols(query) {
        if (!query) return [];
        if (vscode.workspace.workspaceFolders === undefined) return [];

        const results = await Promise.all(vscode.workspace.workspaceFolders.map(async scope => {
            try {
                const command = getConfiguration(scope).get("readtagsGoToSymbolInWorkspaceCommand");
                const cwd = scope.uri.fsPath;
                const definitions = await this.exec(`${command} '${query}'`, { cwd, maxBuffer: Infinity });
                return (definitions || []).map(d => definitionToSymbolInformation(d, scope));
            } catch (e) {
                return [];
            }
        }));
        return results.flat();
    }

    /**
     * @param {vscode.TextDocument} document
     * @returns {Promise<vscode.SymbolInformation[]>}
     */
    async provideDocumentSymbols(document) {
        if (!document || !document.uri) return [];
        const scope = vscode.workspace.getWorkspaceFolder(document.uri);

        let definitions = [];
        try {
            const command = getConfiguration(scope).get("ctagsGoToSymbolInEditorCommand");
            definitions = await this.exec(`${command} '${document.uri.fsPath}'`, {});
        } catch (e) {
            definitions = [];
        }
        if (!definitions) definitions = [];

        let symbols = [];
        try {
            symbols = definitions.map(d => definitionToSymbolInformation(d));
        } catch (e) {
            symbols = [];
        }

        // Local fallback keeps outline / go-to-symbol-in-editor working even
        // when tags are stale or the command is unavailable.
        const merged = [];
        const seen = new Map();
        const add = (info) => {
            const key = locationKey(info.location && info.location.uri, info.location) + ":" + info.name;
            if (seen.has(key)) return;
            seen.set(key, true);
            merged.push(info);
        };

        try {
            const localSymbols = lite.findDocumentSymbols(document.getText()) || [];
            for (const symbol of localSymbols) {
                const location = new vscode.Location(document.uri, new vscode.Position(symbol.line, symbol.col || 0));
                const info = new vscode.SymbolInformation(
                    symbol.name,
                    localSymbolKind(symbol.kind),
                    "",
                    location);
                add(info);
            }
        } catch (e) { }

        for (const info of symbols) add(info);

        return merged;
    }

    /**
     * Hover provider: shows kind and definition of the symbol under the cursor.
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} position
     * @returns {Promise<{contents: string[], range?: vscode.Range} | undefined>}
     */
    async provideHover(document, position) {
        if (!document || !document.uri) return;
        let wordRange = undefined;
        try { wordRange = document.getWordRangeAtPosition(position); } catch (e) { }
        if (!wordRange) { rtLog("provideHover no wordRange"); return; }
        rtLog("provideHover pos=" + JSON.stringify(position) + " range=" + JSON.stringify({s: wordRange.start, e: wordRange.end}));
        const text = document.getText() || "";
        const symbol = (document.getText(wordRange) || "").trim();
        if (!symbol || symbol.length > 120) return;
        if (RESERVED_WORDS[symbol]) {
            rtLog("provideHover reserved sym=" + symbol);
            const desc = (symbol === "true" || symbol === "false") ? "Erlang 布尔字面量"
                : (symbol === "undefined" || symbol === "null") ? "Erlang 字面量"
                : symbol === "_" ? "Erlang 匿名匹配符"
                : "Erlang 关键字";
            return { contents: ["**" + symbol + "**", desc], range: wordRange };
        }

        let scope = undefined;
        try { scope = vscode.workspace.getWorkspaceFolder(document.uri); } catch (e) { }
        const cwd = scope && scope.uri && scope.uri.fsPath ? scope.uri.fsPath : "";
        const docPath = document.uri.fsPath || document.uri.toString();
        const lines = text.split("\n");

        const contents = ["**" + symbol + "**"];
        const kinds = [];
        try {
            const docSyms = lite.findDocumentSymbols(text) || [];
            for (const s of docSyms) {
                if (s.name === symbol && kinds.indexOf(s.kind) < 0) kinds.push(s.kind);
            }
        } catch (e) { }

        let localLine = -1;
        try {
            const ln = wordRange.start && typeof wordRange.start.line === "number" ? wordRange.start.line : 0;
            const localDefinitions = lite.findLocalDefinition(text, symbol, ln) || [];
            if (localDefinitions.length > 0) localLine = localDefinitions[0].line;
        } catch (e) { }

        let hoverQualified = "";
        try { hoverQualified = qualifiedModuleName(wordRange, text); } catch (e) { }
        const cacheKoy = (hoverQualified ? hoverQualified + ":" : "") + symbol;
        let defs = this._hoverCache.get(cacheKoy);
        if (!defs) {
            defs = [];
            const seen = new Map();
            const addDef = (path, line, snippet) => {
                if (line < 0) return;
                const key = path + ":" + line;
                if (seen.has(key)) return;
                seen.set(key, true);
                defs.push({ path: path, line: line, snippet: snippet || "" });
            };
            if (localLine >= 0) addDef(docPath, localLine, lines[localLine] || "");
            let qualifiedResolved = false;
            if (hoverQualified && isSearchableSymbol(symbol)) {
                try {
                    qualifiedResolved = await greqModuleSymbol(this.exec, cwd, hoverQualified, symbol, (path, pos) => addDef(path, pos.line, ""));
                } catch (e) { }
            }
            if (isSearchableSymbol(symbol) && !qualifiedResolved) {
                try {
                    const greqResults = await greqWorkspace(this.exec, cwd, symbol);
                    for (const g of greqResults) addDef(cwd + "/" + g.relPath, g.line, g.text);
                } catch (e) { }
                try {
                    const command = getConfiguration(scope).get("readtagsGoToDefinitionCommand");
                    const definitions = await this.exec(`${command} '${symbol}'`, { cwd });
                    for (const d of definitions || []) {
                        let snippet = "";
                        try {
                            const pieces = d.split("\t");
                            for (const p of pieces) {
                                if (p.startsWith("/") && p.length > 2) {
                                    let s = p.slice(1);
                                    if (s.endsWith("/;\"")) s = s.slice(0, -3);
                                    else if (s.endsWith("/;")) s = s.slice(0, -2);
                                    snippet = s;
                                    break;
                                }
                            }
                        } catch (e) { }
                        const si = definitionToSymbolInformation(d, scope);
                        if (si && si.location) {
                            const u = si.location.uri;
                            const p = u.fsPath || u.toString();
                            addDef(p, lineOfLocation(si.location), snippet);
                        }
                    }
                } catch (e) { }
            }
            if (this._hoverCache.size > 100) this._hoverCache.clear();
            this._hoverCache.set(cacheKoy, defs);
        }

        if (kinds.length > 0) contents.push("kind: " + kinds.join(", "));
        try {
            const ikey = Object.keys(lite).find(s => s.toLowerCase().startsWith("anal"));
            const afn = ikey ? lite[ikey] : void 0;
            const liteDiags = typeof afn === "function" ? (afn(text, {}) || []) : [];
            const curLine = wordRange.start && typeof wordRange.start.line === "number" ? wordRange.start.line : -1;
            for (const dg of liteDiags) {
                if (dg && dg.line === curLine) contents.push((dg.severity === "error" ? "error: " : "warning: ") + dg.message);
            }
        } catch (e) { rtLog("hover diag err " + (e && e.message)); }
        let shown = 0;
        for (const d of defs) {
            if (shown >= 4) break;
            contents.push("defined at " + shortPath(d.path, cwd) + ":" + (d.line + 1));
            if (d.snippet) {
                const sn = d.snippet.length > 200 ? d.snippet.slice(0, 197) + "..." : d.snippet;
                contents.push("    " + sn);
            }
            shown++;
        }
        if (shown === 0) contents.push("no definition found (erlang-lite)");
        return { contents: contents, range: wordRange };
    }
}

module.exports = { ReadtagsProvider };
