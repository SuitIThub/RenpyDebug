import * as fs from "fs";
import * as path from "path";

/**
 * Cursor/VS Code child processes often lack the user's shell PATH (e.g. nvm).
 * Use the editor-bundled Node for the debug adapter when available.
 */
export function getNodeExecutable(): string {
  const execDir = path.dirname(process.execPath);
  const winEmbedded = path.join(execDir, "resources", "app", "resources", "helpers", "node.exe");
  const unixEmbedded = path.join(execDir, "resources", "app", "resources", "helpers", "node");

  if (process.platform === "win32" && fs.existsSync(winEmbedded)) {
    return winEmbedded;
  }
  if (fs.existsSync(unixEmbedded)) {
    return unixEmbedded;
  }

  return "node";
}
