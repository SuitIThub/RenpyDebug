import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { normalizePath } from "./adapterLaunch";
import { getNodeExecutable } from "./nodePath";
import { ensureDebugConfiguration, applyWorkspaceSettingsToDebugConfig } from "../project/configurationSetup";
import { getDebugPort } from "../project/sdkPath";

export class RenpyDebugAdapterDescriptorFactory implements vscode.DebugAdapterDescriptorFactory {
  constructor(
    private readonly extensionPath: string,
    private readonly log: (message: string) => void = () => undefined
  ) {}

  createDebugAdapterDescriptor(
    _session: vscode.DebugSession
  ): vscode.ProviderResult<vscode.DebugAdapterDescriptor> {
    const adapterPath = path.join(this.extensionPath, "out", "debugAdapter.js");
    if (!fs.existsSync(adapterPath)) {
      const message = `Ren'Py Debug: debug adapter not found at ${adapterPath}. Run npm run compile in the extension folder.`;
      this.log(message);
      void vscode.window.showErrorMessage(message);
      return undefined;
    }

    const nodePath = getNodeExecutable();
    this.log(`Starting debug adapter: ${nodePath} ${adapterPath}`);

    return new vscode.DebugAdapterExecutable(nodePath, [adapterPath], {
      cwd: this.extensionPath,
      env: {
        ...process.env,
        RENPY_DEBUG_EXTENSION_PATH: this.extensionPath,
      },
    });
  }
}

export class RenpyDebugConfigurationProvider implements vscode.DebugConfigurationProvider {
  constructor(
    private readonly extensionPath: string,
    private readonly log: (message: string) => void = () => undefined
  ) {}

  provideDebugConfigurations(
    folder: vscode.WorkspaceFolder | undefined
  ): vscode.ProviderResult<vscode.DebugConfiguration[]> {
    const wsConfig = vscode.workspace.getConfiguration("renpyDebug", folder?.uri);

    return [
      {
        type: "renpy",
        request: "launch",
        name: "Debug Ren'Py",
        gameRoot: wsConfig.get<string>("gameRoot", "${workspaceFolder}"),
        sdkPath: wsConfig.get<string>("sdkPath", ""),
        debugPort: wsConfig.get<number>("debugPort", 14711),
        stopOnEntry: false,
      },
    ];
  }

  resolveDebugConfiguration(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration
  ): vscode.ProviderResult<vscode.DebugConfiguration> {
    if (!config.type && !config.request && !config.name) {
      const editor = vscode.window.activeTextEditor;
      if (editor?.document.languageId === "renpy") {
        config.type = "renpy";
        config.request = "launch";
        config.name = "Debug Ren'Py";
      }
    }

    if (config.type !== "renpy") {
      return config;
    }

    applyWorkspaceSettingsToDebugConfig(folder, config);

    if (!config.gameRoot) {
      config.gameRoot = folder?.uri.fsPath ?? "${workspaceFolder}";
    }
    if (!config.debugPort) {
      config.debugPort = getDebugPort();
    }
    if (config.showConsole === undefined) {
      config.showConsole = vscode.workspace
        .getConfiguration("renpyDebug", folder?.uri)
        .get<boolean>("showConsole", true);
    }

    config.extensionPath = this.extensionPath;
    return config;
  }

  resolveDebugConfigurationWithSubstitutedVariables(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration
  ): vscode.ProviderResult<vscode.DebugConfiguration> {
    if (config.type !== "renpy") {
      return config;
    }

    this.log(`Resolving debug configuration '${config.name ?? "Ren'Py"}'...`);

    const workspaceRoot = folder?.uri.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!config.gameRoot && workspaceRoot) {
      config.gameRoot = workspaceRoot;
    }

    if (typeof config.gameRoot === "string") {
      config.gameRoot = normalizePath(config.gameRoot);
    }
    if (typeof config.sdkPath === "string") {
      config.sdkPath = normalizePath(config.sdkPath);
    }

    config.extensionPath = this.extensionPath;

    this.log(`gameRoot=${config.gameRoot ?? "(missing)"}`);
    this.log(`sdkPath=${config.sdkPath ?? "(missing)"}`);

    return ensureDebugConfiguration(this.extensionPath, folder, config, this.log);
  }
}
