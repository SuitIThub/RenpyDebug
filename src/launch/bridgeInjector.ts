import * as fs from "fs";
import * as path from "path";

const BRIDGE_DIR_NAME = "_renpy_debug";
const BRIDGE_FILES = [
  "0000_renpy_debug.rpy",
  "renpy_debug_server.py",
  "renpy_debug_hooks.py",
  "renpy_debug_protocol.py",
];

export function getBridgeSourceDir(extensionPath: string): string {
  return path.join(extensionPath, "bridge");
}

export function getBridgeTargetDir(gameRoot: string): string {
  return path.join(gameRoot, "game", BRIDGE_DIR_NAME);
}

export function injectBridge(extensionPath: string, gameRoot: string): string {
  const source = getBridgeSourceDir(extensionPath);
  const target = getBridgeTargetDir(gameRoot);

  if (!fs.existsSync(source)) {
    throw new Error(`Bridge source not found: ${source}`);
  }

  fs.mkdirSync(target, { recursive: true });

  for (const file of BRIDGE_FILES) {
    const src = path.join(source, file);
    const dst = path.join(target, file);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing bridge file: ${file}`);
    }
    fs.copyFileSync(src, dst);
  }

  return target;
}

export function removeBridge(gameRoot: string): void {
  const target = getBridgeTargetDir(gameRoot);
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

export function ensureBridgeGitignore(gameRoot: string): void {
  const gitignorePath = path.join(gameRoot, ".gitignore");
  const entry = `game/${BRIDGE_DIR_NAME}/`;
  let content = "";
  if (fs.existsSync(gitignorePath)) {
    content = fs.readFileSync(gitignorePath, "utf8");
    if (content.includes(BRIDGE_DIR_NAME)) {
      return;
    }
    if (!content.endsWith("\n")) {
      content += "\n";
    }
  }
  content += `\n# Ren'Py Debug bridge (auto-injected)\n${entry}\n`;
  fs.writeFileSync(gitignorePath, content, "utf8");
}
