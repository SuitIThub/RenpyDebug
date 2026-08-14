import * as net from "net";
import * as path from "path";
import { ChildProcess } from "child_process";
import {
  getRenpyConsoleLaunch,
  getRenpyExecutable,
  killGameProcess as killAdapterGameProcess,
  normalizePath,
  spawnRenpyProcess,
} from "../debug/adapterLaunch";
import { injectBridge } from "./bridgeInjector";
import { getGameRoot } from "../project/projectDetector";
import { getDebugPort, getSdkPath } from "../project/sdkPath";
import * as vscode from "vscode";

export interface LaunchOptions {
  gameRoot?: string;
  sdkPath?: string;
  debugPort?: number;
  debug?: boolean;
  extensionPath: string;
  showConsole?: boolean;
}

export interface LaunchedGame {
  process: ChildProcess;
  gameRoot: string;
  debugPort: number;
}

function buildLaunchEnv(debug: boolean, debugPort: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };

  // Avoid leaking host PYTHON* vars into the SDK interpreter (same as Ren'Py launcher).
  for (const key of Object.keys(env)) {
    if (key.startsWith("PYTHON")) {
      delete env[key];
    }
  }

  if (debug) {
    env.RENPY_DEBUG = "1";
    env.RENPY_DEBUG_PORT = String(debugPort);
  }

  return env;
}

export async function launchGame(options: LaunchOptions): Promise<LaunchedGame> {
  const gameRoot = normalizePath(getGameRoot(options.gameRoot));
  const sdkPath = normalizePath(getSdkPath(options.sdkPath));
  const debugPort = getDebugPort(options.debugPort);
  const debug = options.debug !== false;
  const showConsole =
    options.showConsole ??
    vscode.workspace.getConfiguration("renpyDebug").get<boolean>("showConsole", true);

  if (debug) {
    injectBridge(options.extensionPath, gameRoot);
  }

  const env = buildLaunchEnv(debug, debugPort);
  const consoleLaunch = showConsole ? getRenpyConsoleLaunch(sdkPath, gameRoot) : undefined;
  const command = consoleLaunch?.command ?? getRenpyExecutable(sdkPath);
  const args = consoleLaunch?.args ?? [gameRoot];

  const launched = spawnRenpyProcess({
    command,
    args,
    cwd: sdkPath,
    env,
    showConsole: showConsole && Boolean(consoleLaunch),
  });

  if (!launched.consoleWindow) {
    launched.process.stdout?.on("data", (chunk: Buffer) => {
      process.stdout.write(`[Ren'Py] ${chunk.toString()}`);
    });
    launched.process.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(`[Ren'Py] ${chunk.toString()}`);
    });
  }

  return { process: launched.process, gameRoot, debugPort };
}

export function waitForDebugPort(port: number, timeoutMs = 60000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tryConnect = () => {
      const socket = new net.Socket();
      socket.setTimeout(1000);
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Debug bridge did not start on port ${port} within ${timeoutMs}ms`));
        } else {
          setTimeout(tryConnect, 500);
        }
      });
      socket.connect(port, "127.0.0.1");
    };
    tryConnect();
  });
}

export function killGameProcess(child: ChildProcess | undefined, gamePid?: number): void {
  killAdapterGameProcess(child, gamePid);
}

export function getProjectName(gameRoot: string): string {
  return path.basename(gameRoot);
}
