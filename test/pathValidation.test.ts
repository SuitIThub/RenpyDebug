import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import {
  validateGameRootValue,
  validateSdkPathValue,
} from "../src/project/environmentCheck";

describe("path validation", () => {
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

  it("accepts a valid SDK layout", () => {
    const sdkPath = makeTempDir("renpy-sdk-");
    fs.mkdirSync(path.join(sdkPath, "renpy"));
    fs.writeFileSync(path.join(sdkPath, "renpy.py"), "# stub");

    expect(validateSdkPathValue(sdkPath)).toBeUndefined();
  });

  it("rejects game root without game folder", () => {
    const root = makeTempDir("renpy-root-");
    expect(validateGameRootValue(root)).toMatch(/game/);
  });

  it("accepts game root with game folder", () => {
    const root = makeTempDir("renpy-root-");
    fs.mkdirSync(path.join(root, "game"));
    expect(validateGameRootValue(root)).toBeUndefined();
  });
});
