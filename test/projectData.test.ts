import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectSdkPathFromProject,
  readRenpySidecarText,
} from "../src/project/projectData";

describe("projectData", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it("reads UTF-16 LE .renpy-sdk without BOM", () => {
    const root = makeTempDir("renpy-root-");
    const sdkPath = makeTempDir("renpy-sdk-");
    fs.mkdirSync(path.join(sdkPath, "renpy"));
    fs.writeFileSync(path.join(sdkPath, "renpy.py"), "# stub");

    const renpySdkFile = path.join(root, ".renpy-sdk");
    fs.writeFileSync(renpySdkFile, Buffer.from(`${sdkPath}\n`, "utf16le"));

    expect(readRenpySidecarText(renpySdkFile)).toBe(sdkPath);
    expect(detectSdkPathFromProject(root)).toBe(path.normalize(sdkPath));
  });

  it("reads sdk path from launch.json when .renpy-sdk is missing", () => {
    const root = makeTempDir("renpy-root-");
    const sdkPath = makeTempDir("renpy-sdk-");
    fs.mkdirSync(path.join(sdkPath, "renpy"));
    fs.writeFileSync(path.join(sdkPath, "renpy.py"), "# stub");

    const vscodeDir = path.join(root, ".vscode");
    fs.mkdirSync(vscodeDir);
    fs.writeFileSync(
      path.join(vscodeDir, "launch.json"),
      JSON.stringify({
        configurations: [
          {
            type: "renpy",
            request: "launch",
            name: "Debug",
            sdkPath: sdkPath.replace(/\\/g, "/"),
          },
        ],
      })
    );

    expect(detectSdkPathFromProject(root)).toBe(path.normalize(sdkPath));
  });
});
