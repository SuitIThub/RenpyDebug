import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { resolveConfigPath } from "./projectDetector";

export function getSdkPath(override?: string): string {
  if (override) {
    return resolveConfigPath(override);
  }

  const config = vscode.workspace.getConfiguration("renpyDebug");
  const configured = config.get<string>("sdkPath", "");
  if (!configured?.trim()) {
    return "";
  }

  return path.normalize(resolveConfigPath(configured));
}

export function getRenpyExecutable(sdkPath: string): string {
  const win = path.join(sdkPath, "renpy.exe");
  if (process.platform === "win32" && fs.existsSync(win)) {
    return win;
  }
  const sh = path.join(sdkPath, "renpy.sh");
  if (fs.existsSync(sh)) {
    return sh;
  }
  const py = path.join(sdkPath, "renpy.py");
  if (fs.existsSync(py)) {
    return py;
  }
  throw new Error(`Ren'Py executable not found in SDK path: ${sdkPath}`);
}

export function getDebugPort(override?: number): number {
  if (override !== undefined) {
    return override;
  }
  return vscode.workspace.getConfiguration("renpyDebug").get<number>("debugPort", 14711);
}
