const vscode = require('vscode');

const { ReadtagsProvider } = require("./readtags");
const { EXTENSION_NAME, TASK_NAME } = require("./constants");
const { getConfiguration, commandGuard, tryExec } = require("./helpers");
const { rebuildCtags } = require("./ctags");
const { LiteDiagnostics } = require("./diagnostics");

/**
 *
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
    console.time("[Ctags Companion] activate");

    const documentSelector = getConfiguration().get("documentSelector");

    if (vscode.workspace.workspaceFolders) {
        vscode.workspace.workspaceFolders.forEach(scope =>
            context.subscriptions.push(
                vscode.tasks.registerTaskProvider("shell", {
                    provideTasks: () => {
                        const command = getConfiguration(scope).get("command");
                        if (commandGuard(command)) return [];
                        const task = new vscode.Task(
                            { type: "shell" },
                            scope,
                            TASK_NAME,
                            EXTENSION_NAME,
                            new vscode.ShellExecution(command),
                            []
                        );
                        task.presentationOptions.reveal = vscode.TaskRevealKind.Silent;
                        return [task];
                    },
                    resolveTask: (task) => task
                })
            ));
    }

    context.subscriptions.push(vscode.commands.registerCommand("ctags-companion.rebuildCtags", rebuildCtags));

    const liteDiagnostics = new LiteDiagnostics();
    let liteEnabled = true;
    try {
        const configValue = getConfiguration().get("erlangLite.enable");
        if (configValue === false) liteEnabled = false;
    } catch (e) { }
    if (liteEnabled) {
        liteDiagnostics.activate(context);
        context.subscriptions.push(vscode.commands.registerCommand("ctags-companion.liteRefresh", () => liteDiagnostics.refreshActiveDocument()));
    }

    const provider = new ReadtagsProvider(tryExec);
    context.subscriptions.push(vscode.languages.registerDefinitionProvider(documentSelector, provider));
    context.subscriptions.push(vscode.languages.registerWorkspaceSymbolProvider(provider));
    context.subscriptions.push(vscode.languages.registerDocumentSymbolProvider(documentSelector, provider, { label: EXTENSION_NAME }));
    context.subscriptions.push(vscode.languages.registerHoverProvider(documentSelector, provider));

    console.timeEnd("[Ctags Companion] activate");
}

module.exports = { activate };
