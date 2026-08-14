import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { getNodeExecutable } from "../debug/nodePath";
import { getBridgeSourceDir } from "../launch/bridgeInjector";
import { getGameDir, isRenpyProject } from "./projectDetector";
import { getDebugPort, getSdkPath } from "./sdkPath";

export type EnvironmentSeverity = "error" | "warning";

export interface EnvironmentIssue {
  severity: EnvironmentSeverity;
  code: string;
  message: string;
  detail?: string;
}

export interface EnvironmentCheckOptions {
  extensionPath: string;
  gameRoot?: string;
  sdkPath?: string;
  debugPort?: number;
  requireGameRoot?: boolean;
  requireSdk?: boolean;
}

const BRIDGE_FILES = [
  "0000_renpy_debug.rpy",
  "renpy_debug_server.py",
  "renpy_debug_hooks.py",
  "renpy_debug_protocol.py",
];

export const DEBUG_INTEGRITY_POINTS = [
  "The debugger never edits your game scripts (.rpy / .rpym). It only copies a bridge into game/_renpy_debug/ while debugging.",
  "Debug hooks run only when the game is launched with RENPY_DEBUG=1 (debug sessions and explicit debug launch). Normal play without the debugger is unaffected.",
  "Stopping the debug session removes the injected bridge folder when cleanupBridgeOnExit is enabled (default). Disconnecting leaves the game running and only detaches tracing.",
  "game/_renpy_debug/ is added to .gitignore automatically so bridge files are not committed by accident.",
  "Hot reload uses Ren'Py's native reload_script(); the extension does not patch the SDK or rewrite project files.",
  "Breakpoints and stepping observe execution; they do not change save data, persistent flags, or script compilation outside standard Ren'Py dev reload.",
];

export function findRenpyLauncher(sdkPath: string): string | undefined {
  const candidates =
    process.platform === "win32"
      ? [path.join(sdkPath, "renpy.exe")]
      : [path.join(sdkPath, "renpy.sh"), path.join(sdkPath, "renpy.py")];

  if (process.platform !== "win32") {
    candidates.push(path.join(sdkPath, "renpy.exe"));
  }
  candidates.push(path.join(sdkPath, "renpy.py"));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function findSdkPython(sdkPath: string): string | undefined {
  const libDir = path.join(sdkPath, "lib");
  if (!fs.existsSync(libDir)) {
    return undefined;
  }

  const pythonDirs = fs
    .readdirSync(libDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("py3-"))
    .map((entry) => path.join(libDir, entry.name));

  for (const pythonDir of pythonDirs) {
    const pythonExe =
      process.platform === "win32"
        ? path.join(pythonDir, "python.exe")
        : path.join(pythonDir, "python");
    if (fs.existsSync(pythonExe)) {
      return pythonExe;
    }
  }
  return undefined;
}

export function validateSdkPathValue(sdkPath: string): string | undefined {
  const trimmed = sdkPath.trim();
  if (!trimmed) {
    return "Path is required.";
  }
  if (!fs.existsSync(trimmed)) {
    return "Path does not exist.";
  }
  if (!fs.existsSync(path.join(trimmed, "renpy"))) {
    return "Not a Ren'Py SDK folder (missing renpy/).";
  }
  if (!findRenpyLauncher(trimmed)) {
    return "No renpy.exe, renpy.sh, or renpy.py found in this folder.";
  }
  return undefined;
}

export function validateGameRootValue(gameRoot: string): string | undefined {
  const trimmed = gameRoot.trim();
  if (!trimmed) {
    return "Path is required.";
  }
  if (!fs.existsSync(trimmed)) {
    return "Path does not exist.";
  }
  if (!fs.existsSync(getGameDir(trimmed))) {
    return "No game/ folder found — select the Ren'Py project root, not the game/ subfolder.";
  }
  return undefined;
}

export const CONFIGURATION_ISSUE_CODES = new Set([
  "sdk.missing",
  "sdk.launcher",
  "sdk.invalid",
  "gameRoot.missing",
  "gameRoot.invalid",
  "game.missing",
  "port.invalid",
]);

export function isConfigurationIssue(issue: EnvironmentIssue): boolean {
  return CONFIGURATION_ISSUE_CODES.has(issue.code);
}

export function checkEnvironment(options: EnvironmentCheckOptions): EnvironmentIssue[] {
  const issues: EnvironmentIssue[] = [];
  const extensionPath = options.extensionPath;

  const extensionMain = path.join(extensionPath, "out", "extension.js");
  if (!fs.existsSync(extensionMain)) {
    issues.push({
      severity: "error",
      code: "extension.build",
      message: "Extension build output is missing.",
      detail: `Run npm run compile in ${extensionPath}`,
    });
  }

  const adapterMain = path.join(extensionPath, "out", "debugAdapter.js");
  if (!fs.existsSync(adapterMain)) {
    issues.push({
      severity: "error",
      code: "adapter.build",
      message: "Debug adapter build output is missing.",
      detail: `Expected ${adapterMain}`,
    });
  }

  const bridgeSource = getBridgeSourceDir(extensionPath);
  if (!fs.existsSync(bridgeSource)) {
    issues.push({
      severity: "error",
      code: "bridge.missing",
      message: "Debug bridge source folder is missing.",
      detail: bridgeSource,
    });
  } else {
    for (const file of BRIDGE_FILES) {
      const filePath = path.join(bridgeSource, file);
      if (!fs.existsSync(filePath)) {
        issues.push({
          severity: "error",
          code: "bridge.file",
          message: `Missing bridge file: ${file}`,
          detail: filePath,
        });
      }
    }
  }

  const nodePath = getNodeExecutable();
  if (nodePath !== "node" && !fs.existsSync(nodePath)) {
    issues.push({
      severity: "error",
      code: "node.missing",
      message: "Node.js runtime for the debug adapter was not found.",
      detail: nodePath,
    });
  }

  if (!vscode.workspace.workspaceFolders?.length) {
    issues.push({
      severity: "warning",
      code: "workspace.missing",
      message: "No workspace folder is open.",
      detail: "Open the Ren'Py project root (folder that contains game/).",
    });
  }

  const gameRoot = options.gameRoot;
  if (options.requireGameRoot) {
    if (!gameRoot) {
      issues.push({
        severity: "error",
        code: "gameRoot.missing",
        message: "gameRoot is not configured.",
        detail: "Set gameRoot to the folder that contains game/ (usually ${workspaceFolder}).",
      });
    } else if (!fs.existsSync(gameRoot)) {
      issues.push({
        severity: "error",
        code: "gameRoot.invalid",
        message: `gameRoot does not exist: ${gameRoot}`,
      });
    } else if (!fs.existsSync(getGameDir(gameRoot))) {
      issues.push({
        severity: "error",
        code: "game.missing",
        message: `No game/ folder found under ${gameRoot}`,
        detail: "Open the Ren'Py project root, not the game/ subfolder.",
      });
    }
  } else if (gameRoot && fs.existsSync(gameRoot) && !fs.existsSync(getGameDir(gameRoot))) {
    issues.push({
      severity: "warning",
      code: "game.missing",
      message: `No game/ folder under ${gameRoot}`,
    });
  }

  const sdkPath = options.sdkPath ?? getSdkPath();
  if (options.requireSdk) {
    if (!sdkPath || !fs.existsSync(sdkPath)) {
      issues.push({
        severity: "error",
        code: "sdk.missing",
        message: "Ren'Py SDK path is not configured or does not exist.",
        detail: `Set renpyDebug.sdkPath (currently: ${sdkPath ?? "(empty)"})`,
      });
    } else {
      const launcher = findRenpyLauncher(sdkPath);
      if (!launcher) {
        issues.push({
          severity: "error",
          code: "sdk.launcher",
          message: `No Ren'Py launcher found in SDK path: ${sdkPath}`,
          detail: "Expected renpy.exe, renpy.sh, or renpy.py",
        });
      }

      const renpyLib = path.join(sdkPath, "renpy");
      if (!fs.existsSync(renpyLib)) {
        issues.push({
          severity: "error",
          code: "sdk.invalid",
          message: "SDK folder does not contain renpy/ — check renpyDebug.sdkPath.",
          detail: sdkPath,
        });
      }

      if (!findSdkPython(sdkPath)) {
        issues.push({
          severity: "warning",
          code: "sdk.python",
          message: "Bundled SDK Python was not found (showConsole launch may not work).",
          detail: path.join(sdkPath, "lib", "py3-*"),
        });
      }
    }
  }

  const renpySdkFile = gameRoot ? path.join(gameRoot, ".renpy-sdk") : undefined;
  if (renpySdkFile && fs.existsSync(renpySdkFile)) {
    const fromFile = fs.readFileSync(renpySdkFile, "utf8").trim();
    if (fromFile && fs.existsSync(fromFile) && sdkPath && path.normalize(fromFile) !== path.normalize(sdkPath)) {
      issues.push({
        severity: "warning",
        code: "sdk.mismatch",
        message: ".renpy-sdk points to a different SDK than renpyDebug.sdkPath.",
        detail: `.renpy-sdk: ${fromFile}\nsettings: ${sdkPath}`,
      });
    }
  }

  const debugPort = options.debugPort ?? getDebugPort();
  if (!Number.isInteger(debugPort) || debugPort < 1 || debugPort > 65535) {
    issues.push({
      severity: "error",
      code: "port.invalid",
      message: `Invalid debug port: ${debugPort}`,
      detail: "Use an integer between 1 and 65535.",
    });
  } else if (debugPort < 1024) {
    issues.push({
      severity: "warning",
      code: "port.privileged",
      message: `Debug port ${debugPort} is below 1024 — prefer 14711 or another high port.`,
    });
  }

  return issues;
}

export function formatEnvironmentReport(issues: EnvironmentIssue[]): string {
  const lines: string[] = ["Ren'Py Debug — environment check", ""];

  if (issues.length === 0) {
    lines.push("All required components are present.");
    return lines.join("\n");
  }

  const errors = issues.filter((issue) => issue.severity === "error");
  const warnings = issues.filter((issue) => issue.severity === "warning");

  if (errors.length > 0) {
    lines.push(`Errors (${errors.length}):`);
    for (const issue of errors) {
      lines.push(`  [error] ${issue.message}`);
      if (issue.detail) {
        lines.push(`          ${issue.detail}`);
      }
    }
    lines.push("");
  }

  if (warnings.length > 0) {
    lines.push(`Warnings (${warnings.length}):`);
    for (const issue of warnings) {
      lines.push(`  [warn] ${issue.message}`);
      if (issue.detail) {
        lines.push(`         ${issue.detail}`);
      }
    }
    lines.push("");
  }

  lines.push("Project integrity (debugger design):");
  for (const point of DEBUG_INTEGRITY_POINTS) {
    lines.push(`  • ${point}`);
  }

  return lines.join("\n");
}

export async function reportEnvironment(
  options: EnvironmentCheckOptions,
  output?: vscode.OutputChannel
): Promise<EnvironmentIssue[]> {
  const issues = checkEnvironment(options);
  const report = formatEnvironmentReport(issues);

  if (output) {
    output.appendLine(report);
    output.show(true);
  }

  const errors = issues.filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    const preview = errors.map((issue) => issue.message).join("\n");
    await vscode.window.showErrorMessage(
      `Ren'Py Debug: environment check failed (${errors.length} error(s)). See output for details.`,
      "Show Output"
    ).then((choice) => {
      if (choice === "Show Output" && output) {
        output.show(true);
      }
    });
  } else if (issues.some((issue) => issue.severity === "warning")) {
    void vscode.window.showInformationMessage(
      "Ren'Py Debug: environment check completed with warnings. See output for details."
    );
  } else {
    void vscode.window.showInformationMessage("Ren'Py Debug: environment check passed.");
  }

  return issues;
}

export function validateForDebugSession(
  extensionPath: string,
  gameRoot: string,
  sdkPath: string,
  debugPort?: number
): EnvironmentIssue[] {
  return checkEnvironment({
    extensionPath,
    gameRoot,
    sdkPath,
    debugPort,
    requireGameRoot: true,
    requireSdk: true,
  });
}

export function hasBlockingEnvironmentIssues(issues: EnvironmentIssue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}

export async function runStartupEnvironmentCheck(
  extensionPath: string,
  output: vscode.OutputChannel
): Promise<void> {
  if (!isRenpyProject()) {
    output.appendLine("Ren'Py Debug: no game/ folder in workspace — skipping environment check.");
    return;
  }

  const gameRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const issues = checkEnvironment({
    extensionPath,
    gameRoot,
    sdkPath: getSdkPath(),
    debugPort: getDebugPort(),
    requireGameRoot: true,
    requireSdk: true,
  });

  output.appendLine(formatEnvironmentReport(issues));

  const errors = issues.filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    output.appendLine("");
    output.appendLine(
      `Environment check: ${errors.length} error(s) — fix before debugging. Command: Ren'Py Debug: Check Environment`
    );
    output.show(true);
  }
}
