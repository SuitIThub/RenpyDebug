import * as fs from "fs";
import * as path from "path";
import { resolveConfigPath } from "./projectDetector";
import { validateSdkPathValue } from "./environmentCheck";

/**
 * Ren'Py Launcher writes `.renpy-sdk` as UTF-16 LE (often without BOM).
 */
export function readRenpySidecarText(filePath: string): string {
  const buffer = fs.readFileSync(filePath);
  if (buffer.length === 0) {
    return "";
  }

  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString("utf16le").replace(/\0/g, "").trim();
  }

  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.alloc(buffer.length - 2);
    for (let i = 2; i < buffer.length - 1; i += 2) {
      swapped[i - 2] = buffer[i + 1];
      swapped[i - 1] = buffer[i];
    }
    return swapped.toString("utf16le").replace(/\0/g, "").trim();
  }

  if (buffer.length >= 4 && buffer[1] === 0x00 && buffer[3] === 0x00) {
    return buffer.toString("utf16le").replace(/\0/g, "").trim();
  }

  return buffer.toString("utf8").replace(/\0/g, "").trim();
}

export function readRenpySdkFile(workspaceFolder: string): string | undefined {
  const renpySdkFile = path.join(workspaceFolder, ".renpy-sdk");
  if (!fs.existsSync(renpySdkFile)) {
    return undefined;
  }

  const fromFile = readRenpySidecarText(renpySdkFile);
  if (!fromFile) {
    return undefined;
  }

  const normalized = path.normalize(fromFile);
  if (validateSdkPathValue(normalized)) {
    return undefined;
  }
  return normalized;
}

function readLaunchJsonSdkPath(workspaceFolder: string): string | undefined {
  const launchJsonPath = path.join(workspaceFolder, ".vscode", "launch.json");
  if (!fs.existsSync(launchJsonPath)) {
    return undefined;
  }

  try {
    const raw = fs.readFileSync(launchJsonPath, "utf8");
    const launch = JSON.parse(raw) as { configurations?: Array<{ type?: string; sdkPath?: string }> };
    for (const config of launch.configurations ?? []) {
      if (config.type !== "renpy" || !config.sdkPath) {
        continue;
      }
      const sdkPath = path.normalize(resolveConfigPath(String(config.sdkPath)));
      if (!validateSdkPathValue(sdkPath)) {
        return sdkPath;
      }
    }
  } catch {
    return undefined;
  }

  return undefined;
}

export function detectSdkPathFromProject(workspaceFolder?: string): string | undefined {
  if (!workspaceFolder) {
    return undefined;
  }

  const fromRenpySdk = readRenpySdkFile(workspaceFolder);
  if (fromRenpySdk) {
    return fromRenpySdk;
  }

  return readLaunchJsonSdkPath(workspaceFolder);
}
