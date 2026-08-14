import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

export function isRenpyProject(folder?: string): boolean {
  const root = folder ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) {
    return false;
  }
  return fs.existsSync(path.join(root, "game"));
}

export function getConfiguredGameRoot(): string | undefined {
  const config = vscode.workspace.getConfiguration("renpyDebug");
  const configured = config.get<string>("gameRoot");
  if (!configured?.trim()) {
    return undefined;
  }
  return resolveConfigPath(configured);
}

export function getGameRoot(configGameRoot?: string): string {
  if (configGameRoot) {
    return resolveConfigPath(configGameRoot);
  }

  const fromSettings = getConfiguredGameRoot();
  if (fromSettings) {
    return fromSettings;
  }

  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!folder) {
    throw new Error("No workspace folder open");
  }
  return folder;
}

export function getGameDir(gameRoot: string): string {
  return path.join(gameRoot, "game");
}

export function resolveConfigPath(value: string): string {
  if (value.includes("${workspaceFolder}")) {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
    return value.replace(/\$\{workspaceFolder\}/g, ws);
  }
  return path.normalize(value);
}

export function toGameRelativePath(absolutePath: string, gameRoot: string): string {
  const gameDir = getGameDir(gameRoot);
  const rel = path.relative(gameDir, absolutePath).replace(/\\/g, "/");
  if (!rel.startsWith("..")) {
    return rel;
  }
  const relRoot = path.relative(gameRoot, absolutePath).replace(/\\/g, "/");
  if (!relRoot.startsWith("..")) {
    return relRoot;
  }
  return absolutePath.replace(/\\/g, "/");
}

export function fromGameRelativePath(gameRelative: string, gameRoot: string): string {
  const normalized = gameRelative.replace(/\\/g, "/");
  if (path.isAbsolute(normalized)) {
    return normalized;
  }
  if (normalized.startsWith("game/")) {
    return path.join(gameRoot, normalized);
  }
  return path.join(getGameDir(gameRoot), normalized);
}
