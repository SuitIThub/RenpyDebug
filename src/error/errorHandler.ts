import * as vscode from "vscode";

const ERROR_CHANNEL_NAME = "Ren'Py Errors";

let errorChannel: vscode.OutputChannel | undefined;

export function getErrorChannel(): vscode.OutputChannel {
  if (!errorChannel) {
    errorChannel = vscode.window.createOutputChannel(ERROR_CHANNEL_NAME);
  }
  return errorChannel;
}

export function reportRuntimeError(short: string, full: string, tracebackPath?: string): void {
  const channel = getErrorChannel();
  channel.clear();
  channel.appendLine("=== Ren'Py Runtime Error ===");
  channel.appendLine("");
  channel.appendLine(short);
  channel.appendLine("");
  channel.appendLine(full);
  if (tracebackPath) {
    channel.appendLine("");
    channel.appendLine(`Traceback file: ${tracebackPath}`);
  }
  channel.show(true);
}

export function reportCompileErrors(output: string, gameRoot: string): vscode.Diagnostic[] {
  const channel = getErrorChannel();
  channel.clear();
  channel.appendLine("=== Ren'Py Compile Errors ===");
  channel.appendLine("");
  channel.appendLine(output);
  channel.show(true);

  const diagnostics: vscode.Diagnostic[] = [];
  const fileLineRe = /File "([^"]+)", line (\d+):\s*(.+)/g;
  let match: RegExpExecArray | null;

  while ((match = fileLineRe.exec(output)) !== null) {
    let filePath = match[1].replace(/\\/g, "/");
    if (filePath.startsWith("game/")) {
      filePath = `${gameRoot}/${filePath}`;
    }
    const line = parseInt(match[2], 10) - 1;
    const message = match[3].trim();
    const uri = vscode.Uri.file(filePath);
    diagnostics.push(
      new vscode.Diagnostic(
        new vscode.Range(Math.max(0, line), 0, Math.max(0, line), 200),
        message,
        vscode.DiagnosticSeverity.Error
      )
    );
  }

  return diagnostics;
}

export function registerErrorDiagnosticsCollection(): vscode.DiagnosticCollection {
  return vscode.languages.createDiagnosticCollection("renpyDebugErrors");
}
