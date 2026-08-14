import { spawn } from "child_process";
import * as fs from "fs";
import * as net from "net";
import * as path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extensionPath = path.join(__dirname, "..");
const gameRoot = "M:\\MTS Project\\Mind the School";
const sdkPath = "M:\\RenPy";
const debugPort = 14711;

function injectBridge() {
  const source = path.join(extensionPath, "bridge");
  const target = path.join(gameRoot, "game", "_renpy_debug");
  fs.mkdirSync(target, { recursive: true });
  for (const file of fs.readdirSync(source)) {
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
  console.log("Bridge injected to", target);
}

function waitForPort(port, timeoutMs = 60000) {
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
          reject(new Error(`Port ${port} not open after ${timeoutMs}ms`));
        } else {
          setTimeout(tryConnect, 500);
        }
      });
      socket.connect(port, "127.0.0.1");
    };
    tryConnect();
  });
}

injectBridge();
const renpyExe = path.join(sdkPath, "renpy.exe");
console.log("Spawning", renpyExe, gameRoot);
const child = spawn(renpyExe, [gameRoot], {
  cwd: sdkPath,
  env: { ...process.env, RENPY_DEBUG: "1", RENPY_DEBUG_PORT: String(debugPort) },
  stdio: ["ignore", "pipe", "pipe"],
});

child.stdout.on("data", (d) => process.stdout.write("[stdout] " + d));
child.stderr.on("data", (d) => process.stderr.write("[stderr] " + d));
child.on("exit", (code) => console.log("exit", code));

try {
  await waitForPort(debugPort, 90000);
  console.log("SUCCESS: debug port", debugPort, "is open");
} catch (err) {
  console.error("FAILED:", err.message);
}

spawn("taskkill", ["/pid", String(child.pid), "/f", "/t"]);
