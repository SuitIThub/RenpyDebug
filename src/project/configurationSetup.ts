import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import {
  checkEnvironment,
  formatEnvironmentReport,
  hasBlockingEnvironmentIssues,
  isConfigurationIssue,
  type EnvironmentIssue,
  validateForDebugSession,
  validateGameRootValue,
  validateSdkPathValue,
} from "./environmentCheck";
import { getConfiguredGameRoot, isRenpyProject } from "./projectDetector";
import { detectSdkPathFromProject } from "./projectData";
import { getDebugPort, getSdkPath } from "./sdkPath";

export interface ConfigurationHints {
  sdkPath?: string;
  gameRoot?: string;
}

export function getConfigurationHints(workspaceFolder?: string): ConfigurationHints {
  const hints: ConfigurationHints = {};

  if (workspaceFolder && isRenpyProject(workspaceFolder)) {
    hints.gameRoot = workspaceFolder;
  }

  const detectedSdk = detectSdkPathFromProject(workspaceFolder);
  if (detectedSdk) {
    hints.sdkPath = detectedSdk;
  }

  return hints;
}

export function applyWorkspaceSettingsToDebugConfig(
  folder: vscode.WorkspaceFolder | undefined,
  config: vscode.DebugConfiguration
): void {
  const wsConfig = vscode.workspace.getConfiguration("renpyDebug", folder?.uri);
  const settingsSdk = wsConfig.get<string>("sdkPath");
  const settingsGameRoot = wsConfig.get<string>("gameRoot");
  const settingsPort = wsConfig.get<number>("debugPort");

  if (settingsSdk) {
    config.sdkPath = settingsSdk;
  }
  if (settingsGameRoot) {
    config.gameRoot = settingsGameRoot;
  }
  if (settingsPort !== undefined) {
    config.debugPort = settingsPort;
  }
}

function resolveWorkspaceVariables(value: string, folder?: vscode.WorkspaceFolder): string {
  if (!value.includes("${")) {
    return value;
  }

  const workspaceRoot =
    folder?.uri.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";

  return value
    .replace(/\$\{workspaceFolder\}/g, workspaceRoot)
    .replace(/\$\{workspaceFolderBasename\}/g, path.basename(workspaceRoot));
}

export function resolveDebugPaths(
  folder: vscode.WorkspaceFolder | undefined,
  config: vscode.DebugConfiguration
): void {
  if (typeof config.gameRoot === "string") {
    config.gameRoot = path.normalize(resolveWorkspaceVariables(config.gameRoot, folder));
  }
  if (typeof config.sdkPath === "string") {
    config.sdkPath = path.normalize(resolveWorkspaceVariables(config.sdkPath, folder));
  }
}

function storageValueForGameRoot(gameRoot: string, folder?: vscode.WorkspaceFolder): string {
  const workspaceRoot = folder?.uri.fsPath;
  if (workspaceRoot && path.normalize(gameRoot) === path.normalize(workspaceRoot)) {
    return "${workspaceFolder}";
  }
  return gameRoot;
}

async function promptFolderPath(
  title: string,
  prompt: string,
  defaultValue?: string,
  validate: (value: string) => string | undefined,
  folder?: vscode.WorkspaceFolder
): Promise<string | undefined> {
  const method = await vscode.window.showQuickPick(
    [
      { label: "Browse for folder…", description: "Pick the folder in a file dialog", id: "browse" },
      { label: "Enter path manually…", description: "Type or paste an absolute path", id: "manual" },
    ],
    { placeHolder: title }
  );

  if (!method) {
    return undefined;
  }

  if (method.id === "browse") {
    const defaultUri =
      defaultValue && fs.existsSync(defaultValue)
        ? vscode.Uri.file(defaultValue)
        : folder?.uri;

    const uris = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: "Select folder",
      defaultUri,
    });

    if (!uris?.[0]) {
      return undefined;
    }

    const selected = uris[0].fsPath;
    const error = validate(selected);
    if (error) {
      void vscode.window.showErrorMessage(error);
      return promptFolderPath(title, prompt, selected, validate, folder);
    }
    return selected;
  }

  return vscode.window.showInputBox({
    prompt,
    value: defaultValue ?? "",
    validateInput: validate,
  });
}

async function promptSdkPath(
  hint?: string,
  folder?: vscode.WorkspaceFolder
): Promise<string | undefined> {
  return promptFolderPath(
    "Ren'Py SDK path",
    "Folder containing renpy.exe and the renpy/ library",
    hint,
    validateSdkPathValue,
    folder
  );
}

async function promptGameRoot(
  hint?: string,
  folder?: vscode.WorkspaceFolder
): Promise<string | undefined> {
  return promptFolderPath(
    "Ren'Py project root",
    "Folder that contains the game/ directory",
    hint,
    validateGameRootValue,
    folder
  );
}

async function promptDebugPort(current?: number): Promise<number | undefined> {
  const value = await vscode.window.showInputBox({
    prompt: "TCP port used by the debug bridge",
    value: String(current ?? 14711),
    validateInput: (input) => {
      const port = Number(input);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return "Enter an integer between 1 and 65535.";
      }
      return undefined;
    },
  });

  if (!value) {
    return undefined;
  }
  return Number(value);
}

export async function promptAndSaveMissingSettings(
  folder: vscode.WorkspaceFolder | undefined,
  issues: EnvironmentIssue[],
  hints: ConfigurationHints
): Promise<boolean> {
  const fixableErrors = issues.filter(
    (issue) => issue.severity === "error" && isConfigurationIssue(issue)
  );
  if (fixableErrors.length === 0) {
    return false;
  }

  await vscode.window.showInformationMessage(
    "Ren'Py Debug needs configuration before it can start. You will be prompted for the missing values; they are saved to your workspace settings.",
    { modal: true }
  );

  const configTarget = folder
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
  const configuration = vscode.workspace.getConfiguration("renpyDebug", folder?.uri);

  const needsSdk = fixableErrors.some((issue) => issue.code.startsWith("sdk."));
  const needsGameRoot = fixableErrors.some(
    (issue) =>
      issue.code === "gameRoot.missing" ||
      issue.code === "gameRoot.invalid" ||
      issue.code === "game.missing"
  );
  const needsPort = fixableErrors.some((issue) => issue.code === "port.invalid");

  if (needsSdk) {
    const current = configuration.get<string>("sdkPath")?.trim();
    const sdkPath = await promptSdkPath(hints.sdkPath ?? current, folder);
    if (!sdkPath) {
      return false;
    }
    await configuration.update("sdkPath", sdkPath, configTarget);
  }

  if (needsGameRoot) {
    const configured = getConfiguredGameRoot();
    const current =
      configured && !validateGameRootValue(configured) ? configured : undefined;
    const gameRoot = await promptGameRoot(
      current ?? hints.gameRoot ?? folder?.uri.fsPath,
      folder
    );
    if (!gameRoot) {
      return false;
    }
    await configuration.update(
      "gameRoot",
      storageValueForGameRoot(gameRoot, folder),
      configTarget
    );
  }

  if (needsPort) {
    const debugPort = await promptDebugPort(configuration.get<number>("debugPort"));
    if (debugPort === undefined) {
      return false;
    }
    await configuration.update("debugPort", debugPort, configTarget);
  }

  return true;
}

export async function bootstrapWorkspaceSettings(
  folder?: vscode.WorkspaceFolder,
  log?: (message: string) => void
): Promise<void> {
  if (!folder) {
    return;
  }

  const configuration = vscode.workspace.getConfiguration("renpyDebug", folder.uri);
  const configTarget = vscode.ConfigurationTarget.Workspace;
  const workspacePath = folder.uri.fsPath;

  const currentSdk = configuration.get<string>("sdkPath")?.trim();
  if (!currentSdk) {
    const detectedSdk = detectSdkPathFromProject(workspacePath);
    if (detectedSdk) {
      await configuration.update("sdkPath", detectedSdk, configTarget);
      if (log) {
        log(`Auto-configured renpyDebug.sdkPath from project data: ${detectedSdk}`);
      }
    }
  }

  const currentGameRoot = configuration.get<string>("gameRoot")?.trim();
  if (!currentGameRoot && isRenpyProject(workspacePath)) {
    await configuration.update("gameRoot", "${workspaceFolder}", configTarget);
    if (log) {
      log("Auto-configured renpyDebug.gameRoot to ${workspaceFolder}");
    }
  }
}

export async function runSettingsWizard(folder?: vscode.WorkspaceFolder): Promise<boolean> {
  const hints = getConfigurationHints(folder?.uri.fsPath);
  const configuration = vscode.workspace.getConfiguration("renpyDebug", folder?.uri);
  const configTarget = folder
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;

  const currentSdk = configuration.get<string>("sdkPath")?.trim();
  const sdkPath = await promptSdkPath(hints.sdkPath ?? currentSdk, folder);
  if (!sdkPath) {
    return false;
  }
  await configuration.update("sdkPath", sdkPath, configTarget);

  const configuredRoot = getConfiguredGameRoot();
  const validRoot =
    configuredRoot && !validateGameRootValue(configuredRoot) ? configuredRoot : undefined;
  const gameRoot = await promptGameRoot(
    validRoot ?? hints.gameRoot ?? folder?.uri.fsPath,
    folder
  );
  if (!gameRoot) {
    return false;
  }
  await configuration.update(
    "gameRoot",
    storageValueForGameRoot(gameRoot, folder),
    configTarget
  );

  return true;
}

function getResolvedProjectPaths(folder?: vscode.WorkspaceFolder): {
  gameRoot: string;
  sdkPath: string;
  debugPort: number;
} {
  const gameRootSetting = getConfiguredGameRoot();
  const gameRoot =
    gameRootSetting ??
    folder?.uri.fsPath ??
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
    "";
  const sdkPath = getSdkPath();
  const debugPort = getDebugPort();
  return { gameRoot, sdkPath, debugPort };
}

export async function ensureProjectConfiguration(
  extensionPath: string,
  folder?: vscode.WorkspaceFolder,
  log?: (message: string) => void
): Promise<{ gameRoot: string; sdkPath: string; debugPort: number } | undefined> {
  await bootstrapWorkspaceSettings(folder, log);

  const hints = getConfigurationHints(folder?.uri.fsPath);
  let paths = getResolvedProjectPaths(folder);

  let issues = checkEnvironment({
    extensionPath,
    gameRoot: paths.gameRoot,
    sdkPath: paths.sdkPath,
    debugPort: paths.debugPort,
    requireGameRoot: true,
    requireSdk: true,
  });

  if (!hasBlockingEnvironmentIssues(issues)) {
    return paths;
  }

  const hasConfigErrors = issues.some(
    (issue) => issue.severity === "error" && isConfigurationIssue(issue)
  );
  if (!hasConfigErrors) {
    if (log) {
      log(formatEnvironmentReport(issues));
    }
    void vscode.window.showErrorMessage(
      "Ren'Py Debug: environment check failed. See 'Ren'Py Debug' output for details."
    );
    return undefined;
  }

  const saved = await promptAndSaveMissingSettings(folder, issues, hints);
  if (!saved) {
    return undefined;
  }

  paths = getResolvedProjectPaths(folder);
  issues = checkEnvironment({
    extensionPath,
    gameRoot: paths.gameRoot,
    sdkPath: paths.sdkPath,
    debugPort: paths.debugPort,
    requireGameRoot: true,
    requireSdk: true,
  });

  if (hasBlockingEnvironmentIssues(issues)) {
    if (log) {
      log(formatEnvironmentReport(issues));
    }
    void vscode.window.showErrorMessage(
      "Ren'Py Debug: configuration is still incomplete. See 'Ren'Py Debug' output for details."
    );
    return undefined;
  }

  return paths;
}

export async function ensureDebugConfiguration(
  extensionPath: string,
  folder: vscode.WorkspaceFolder | undefined,
  config: vscode.DebugConfiguration,
  log?: (message: string) => void
): Promise<vscode.DebugConfiguration | undefined> {
  await bootstrapWorkspaceSettings(folder, log);
  applyWorkspaceSettingsToDebugConfig(folder, config);
  resolveDebugPaths(folder, config);

  let issues = validateForDebugSession(
    extensionPath,
    config.gameRoot as string,
    config.sdkPath as string,
    config.debugPort as number | undefined
  );

  if (!hasBlockingEnvironmentIssues(issues)) {
    for (const issue of issues) {
      if (issue.severity === "warning" && log) {
        log(`[warn] ${issue.message}`);
      }
    }
    if (log) {
      log("Debug configuration accepted.");
    }
    return config;
  }

  const hasConfigErrors = issues.some(
    (issue) => issue.severity === "error" && isConfigurationIssue(issue)
  );
  if (!hasConfigErrors) {
    if (log) {
      log(formatEnvironmentReport(issues));
    }
    void vscode.window.showErrorMessage(
      "Ren'Py Debug: environment check failed. See 'Ren'Py Debug' output for details."
    );
    return undefined;
  }

  const hints = getConfigurationHints(folder?.uri.fsPath);
  const saved = await promptAndSaveMissingSettings(folder, issues, hints);
  if (!saved) {
    return undefined;
  }

  applyWorkspaceSettingsToDebugConfig(folder, config);
  resolveDebugPaths(folder, config);

  issues = validateForDebugSession(
    extensionPath,
    config.gameRoot as string,
    config.sdkPath as string,
    config.debugPort as number | undefined
  );

  if (hasBlockingEnvironmentIssues(issues)) {
    if (log) {
      log(formatEnvironmentReport(issues));
    }
    void vscode.window.showErrorMessage(
      "Ren'Py Debug: configuration is still incomplete. See 'Ren'Py Debug' output for details."
    );
    return undefined;
  }

  for (const issue of issues) {
    if (issue.severity === "warning" && log) {
      log(`[warn] ${issue.message}`);
    }
  }
  if (log) {
    log("Debug configuration accepted.");
  }
  return config;
}
