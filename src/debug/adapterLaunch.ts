import { ChildProcess, spawn } from "child_process";
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { injectBridge, removeBridge } from "../launch/bridgeInjector";

export interface AdapterLaunchOptions {
  extensionPath: string;
  gameRoot: string;
  sdkPath: string;
  debugPort: number;
  showConsole?: boolean;
}

export interface AdapterLaunchedGame {
  process: ChildProcess;
  gameRoot: string;
  debugPort: number;
  /** True when an OS console window shows Ren'Py log output. */
  consoleWindow: boolean;
  /** Real game/console PID when launched via Start-Process (independent of adapter). */
  gamePid?: number;
}

interface TrackedGameProcess extends ChildProcess {
  renpyConsolePid?: number;
}

export function normalizePath(value: string): string {
  return path.normalize(value.replace(/\//g, path.sep));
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

function findSdkPython(sdkPath: string, preferConsole: boolean): string | undefined {
  const libDir = path.join(sdkPath, "lib");
  if (!fs.existsSync(libDir)) {
    return undefined;
  }

  const pythonDirs = fs
    .readdirSync(libDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("py3-"))
    .map((entry) => path.join(libDir, entry.name));

  // Prefer native platform folder when present.
  const preferred =
    process.platform === "win32"
      ? pythonDirs.filter((dir) => /windows/i.test(path.basename(dir)))
      : process.platform === "darwin"
        ? pythonDirs.filter((dir) => /mac/i.test(path.basename(dir)))
        : pythonDirs.filter((dir) => /linux/i.test(path.basename(dir)));

  const ordered = preferred.length > 0 ? [...preferred, ...pythonDirs] : pythonDirs;

  for (const pythonDir of ordered) {
    if (process.platform === "win32") {
      const consolePython = path.join(pythonDir, "python.exe");
      const windowedPython = path.join(pythonDir, "pythonw.exe");
      if (preferConsole && fs.existsSync(consolePython)) {
        return consolePython;
      }
      if (!preferConsole && fs.existsSync(windowedPython)) {
        return windowedPython;
      }
      if (fs.existsSync(consolePython)) {
        return consolePython;
      }
    } else {
      const python = path.join(pythonDir, "python");
      if (fs.existsSync(python)) {
        return python;
      }
    }
  }

  return undefined;
}

export function getRenpyConsoleLaunch(
  sdkPath: string,
  gameRoot: string
): { command: string; args: string[] } | undefined {
  const renpyPy = path.join(sdkPath, "renpy.py");
  if (!fs.existsSync(renpyPy)) {
    return undefined;
  }

  const pythonExe = findSdkPython(sdkPath, true);
  if (!pythonExe) {
    return undefined;
  }

  return { command: pythonExe, args: [renpyPy, gameRoot] };
}

function quoteBatArg(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Launch like the Ren'Py launcher: write a .bat and ShellExecute it so Windows
 * allocates a real visible console. Spawning cmd.exe directly from Electron
 * often creates no window even with windowsHide=false.
 *
 * Important: Start-Process is fire-and-forget (no -Wait). The returned ChildProcess
 * is only the short-lived PowerShell helper. The real game PID is reported via
 * onConsolePid so disconnect can leave the game running when the adapter exits.
 */
export function spawnWithVisibleWindowsConsole(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  onConsolePid?: (pid: number) => void
): ChildProcess {
  const stamp = `${process.pid}-${Date.now()}`;
  const batPath = path.join(os.tmpdir(), `renpy-debug-console-${stamp}.bat`);

  const envLines: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      continue;
    }
    if (key === "RENPY_DEBUG" || key === "RENPY_DEBUG_PORT" || key.startsWith("RENPY_")) {
      const safe = String(value).replace(/([&|<>^"%])/g, "^$1");
      envLines.push(`set "${key}=${safe}"`);
    }
  }

  const bat = [
    "@echo off",
    "setlocal EnableExtensions",
    "title Ren'Py Log",
    `cd /d ${quoteBatArg(cwd)}`,
    ...envLines,
    `${quoteBatArg(command)} ${args.map(quoteBatArg).join(" ")}`,
    "set EXITCODE=%ERRORLEVEL%",
    `del ${quoteBatArg(batPath)} >nul 2>&1`,
    "exit /b %EXITCODE%",
    "",
  ].join("\r\n");

  fs.writeFileSync(batPath, bat, "utf8");

  // No -Wait: the console process must outlive the debug adapter on Disconnect.
  const psScript = [
    `$p = Start-Process -FilePath ${psQuote(batPath)} -WorkingDirectory ${psQuote(cwd)} -PassThru`,
    `if (-not $p) { Write-Error 'Failed to start RenPy console'; exit 1 }`,
    `Write-Output ('PID=' + $p.Id)`,
    `exit 0`,
  ].join("; ");

  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript],
    {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }
  ) as TrackedGameProcess;

  let buffer = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    const match = buffer.match(/PID=(\d+)/);
    if (match) {
      const pid = Number(match[1]);
      child.renpyConsolePid = pid;
      onConsolePid?.(pid);
    }
  });

  return child;
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function watchPidExit(pid: number, onExit: () => void, intervalMs = 1000): () => void {
  const timer = setInterval(() => {
    if (!isPidAlive(pid)) {
      clearInterval(timer);
      onExit();
    }
  }, intervalMs);

  return () => clearInterval(timer);
}

export function spawnRenpyProcess(options: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  showConsole: boolean;
  onConsolePid?: (pid: number) => void;
}): { process: ChildProcess; consoleWindow: boolean } {
  const { command, args, cwd, env, showConsole, onConsolePid } = options;

  if (showConsole && process.platform === "win32") {
    return {
      process: spawnWithVisibleWindowsConsole(command, args, cwd, env, onConsolePid),
      consoleWindow: true,
    };
  }

  return {
    process: spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
    }),
    consoleWindow: false,
  };
}

function stripHostPythonEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of Object.keys(next)) {
    if (key.startsWith("PYTHON")) {
      delete next[key];
    }
  }
  return next;
}

export async function launchGameForAdapter(options: AdapterLaunchOptions): Promise<AdapterLaunchedGame> {
  const gameRoot = normalizePath(options.gameRoot);
  const sdkPath = normalizePath(options.sdkPath);
  const debugPort = options.debugPort;

  if (!fs.existsSync(path.join(gameRoot, "game"))) {
    throw new Error(`Ren'Py project not found (missing game/ folder): ${gameRoot}`);
  }

  injectBridge(options.extensionPath, gameRoot);

  const env = stripHostPythonEnv({
    ...process.env,
    RENPY_DEBUG: "1",
    RENPY_DEBUG_PORT: String(debugPort),
  });

  const useConsole = options.showConsole !== false;
  const consoleLaunch = useConsole ? getRenpyConsoleLaunch(sdkPath, gameRoot) : undefined;
  if (useConsole && !consoleLaunch) {
    throw new Error(
      `Could not find SDK python.exe for console launch under ${path.join(sdkPath, "lib")}. ` +
        `Set showConsole to false to launch via renpy.exe without a log window.`
    );
  }

  const command = consoleLaunch?.command ?? getRenpyExecutable(sdkPath);
  const args = consoleLaunch?.args ?? [gameRoot];

  let gamePid: number | undefined;
  const launched = spawnRenpyProcess({
    command,
    args,
    cwd: sdkPath,
    env,
    showConsole: useConsole && Boolean(consoleLaunch),
    onConsolePid: (pid) => {
      gamePid = pid;
    },
  });

  // Console launch: wait briefly for Start-Process to report the real PID.
  if (launched.consoleWindow) {
    const deadline = Date.now() + 5000;
    while (gamePid === undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const tracked = launched.process as TrackedGameProcess;
      if (tracked.renpyConsolePid) {
        gamePid = tracked.renpyConsolePid;
      }
    }
  }

  return {
    process: launched.process,
    gameRoot,
    debugPort,
    consoleWindow: launched.consoleWindow,
    gamePid,
  };
}

export function waitForDebugPort(port: number, timeoutMs = 90000): Promise<void> {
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

export function killGameProcess(
  child: ChildProcess | undefined,
  gamePid?: number
): void {
  if (process.platform === "win32") {
    const targets = new Set<number>();
    if (gamePid) {
      targets.add(gamePid);
    }
    if (child) {
      const tracked = child as TrackedGameProcess;
      if (tracked.renpyConsolePid) {
        targets.add(tracked.renpyConsolePid);
      }
      if (child.pid) {
        targets.add(child.pid);
      }
    }
    for (const pid of targets) {
      spawn("taskkill", ["/pid", String(pid), "/f", "/t"], { stdio: "ignore" });
    }
    return;
  }

  if (!child || child.killed) {
    return;
  }
  child.kill("SIGTERM");
}

export function cleanupBridge(gameRoot: string): void {
  removeBridge(gameRoot);
}
