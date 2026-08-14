import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkEnvironment,
  hasBlockingEnvironmentIssues,
} from "../src/project/environmentCheck";

describe("environmentCheck", () => {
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

  it("reports missing game folder as error when required", () => {
    const extensionPath = makeTempDir("renpy-ext-");
    fs.mkdirSync(path.join(extensionPath, "out"));
    fs.writeFileSync(path.join(extensionPath, "out", "extension.js"), "");
    fs.writeFileSync(path.join(extensionPath, "out", "debugAdapter.js"), "");
    fs.mkdirSync(path.join(extensionPath, "bridge"));
    for (const file of [
      "0000_renpy_debug.rpy",
      "renpy_debug_server.py",
      "renpy_debug_hooks.py",
      "renpy_debug_protocol.py",
    ]) {
      fs.writeFileSync(path.join(extensionPath, "bridge", file), "");
    }

    const gameRoot = makeTempDir("renpy-game-");
    const sdkPath = makeTempDir("renpy-sdk-");
    fs.mkdirSync(path.join(sdkPath, "renpy"));

    const issues = checkEnvironment({
      extensionPath,
      gameRoot,
      sdkPath,
      requireGameRoot: true,
      requireSdk: true,
    });

    expect(hasBlockingEnvironmentIssues(issues)).toBe(true);
    expect(issues.some((issue) => issue.code === "game.missing")).toBe(true);
  });

  it("passes when extension, game, and sdk layout exist", () => {
    const extensionPath = makeTempDir("renpy-ext-");
    fs.mkdirSync(path.join(extensionPath, "out"));
    fs.writeFileSync(path.join(extensionPath, "out", "extension.js"), "");
    fs.writeFileSync(path.join(extensionPath, "out", "debugAdapter.js"), "");
    fs.mkdirSync(path.join(extensionPath, "bridge"));
    for (const file of [
      "0000_renpy_debug.rpy",
      "renpy_debug_server.py",
      "renpy_debug_hooks.py",
      "renpy_debug_protocol.py",
    ]) {
      fs.writeFileSync(path.join(extensionPath, "bridge", file), "");
    }

    const gameRoot = makeTempDir("renpy-game-");
    fs.mkdirSync(path.join(gameRoot, "game"));

    const sdkPath = makeTempDir("renpy-sdk-");
    fs.mkdirSync(path.join(sdkPath, "renpy"));
    fs.writeFileSync(path.join(sdkPath, "renpy.py"), "# stub");

    const issues = checkEnvironment({
      extensionPath,
      gameRoot,
      sdkPath,
      debugPort: 14711,
      requireGameRoot: true,
      requireSdk: true,
    });

    expect(hasBlockingEnvironmentIssues(issues)).toBe(false);
  });
});
