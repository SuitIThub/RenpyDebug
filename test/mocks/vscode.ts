export class Range {
  constructor(
    public startLine: number,
    public startCharacter: number,
    public endLine: number,
    public endCharacter: number
  ) {}
}

export class Position {
  constructor(public line: number, public character: number) {}
}

export class Uri {
  static file(path: string) {
    return { fsPath: path };
  }
}

export const workspace = {
  workspaceFolders: undefined as { uri: { fsPath: string } }[] | undefined,
  getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
};

export const window = {
  showInformationMessage: () => undefined,
  showErrorMessage: () => undefined,
  showWarningMessage: () => undefined,
  createOutputChannel: () => ({ appendLine: () => undefined, clear: () => undefined, show: () => undefined }),
};

export const commands = { executeCommand: () => undefined };
export const languages = {
  createDiagnosticCollection: () => ({ set: () => undefined, clear: () => undefined, dispose: () => undefined }),
  registerCompletionItemProvider: () => ({ dispose: () => undefined }),
  registerDefinitionProvider: () => ({ dispose: () => undefined }),
  registerHoverProvider: () => ({ dispose: () => undefined }),
  registerDocumentSymbolProvider: () => ({ dispose: () => undefined }),
};

export enum DiagnosticSeverity {
  Error = 0,
  Warning = 1,
}

export class Diagnostic {
  constructor(public range: Range, public message: string, public severity?: DiagnosticSeverity) {}
}

export class CompletionItem {
  constructor(public label: string, public kind?: number) {}
}

export enum CompletionItemKind {
  Keyword = 14,
  Reference = 21,
  Variable = 9,
}

export class Hover {
  constructor(public contents: string) {}
}

export class DocumentSymbol {
  constructor(
    public name: string,
    public detail: string,
    public kind: number,
    public range: Range,
    public selectionRange: Range
  ) {}
}

export enum SymbolKind {
  Method = 6,
  Class = 5,
  Variable = 6,
}

export const debug = {
  registerDebugConfigurationProvider: () => ({ dispose: () => undefined }),
  registerDebugAdapterDescriptorFactory: () => ({ dispose: () => undefined }),
};

export class DebugAdapterExecutable {
  constructor(public command: string, public args: string[], public options?: object) {}
}

export class ExtensionContext {
  extensionPath = "";
  subscriptions: unknown[] = [];
}
