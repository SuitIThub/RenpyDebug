import { spawn } from "child_process";
import * as path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adapterPath = path.join(__dirname, "..", "out", "debugAdapter.js");
const extensionPath = path.join(__dirname, "..");

function send(msg) {
  const body = JSON.stringify(msg);
  return `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
}

const child = spawn("node", [adapterPath], {
  env: {
    ...process.env,
    RENPY_DEBUG_EXTENSION_PATH: extensionPath,
  },
  stdio: ["pipe", "pipe", "pipe"],
});

let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString();
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) break;
    const header = buffer.slice(0, headerEnd);
    const match = /Content-Length: (\d+)/i.exec(header);
    if (!match) break;
    const length = Number(match[1]);
    const start = headerEnd + 4;
    if (buffer.length < start + length) break;
    const body = buffer.slice(start, start + length);
    buffer = buffer.slice(start + length);
    const msg = JSON.parse(body);
    console.log("<<", msg.type, msg.command ?? msg.event, msg.success ?? "", msg.message ?? "");
    if (msg.type === "event" && msg.event === "output") {
      process.stdout.write(msg.body?.output ?? "");
    }
  }
});

child.stderr.on("data", (d) => process.stderr.write(d));

let seq = 1;
function request(command, args = {}) {
  child.stdin.write(send({ seq: seq++, type: "request", command, arguments: args }));
}

setTimeout(() => {
  request("initialize", {
    clientID: "test",
    adapterID: "renpy",
    linesStartAt1: true,
    columnsStartAt1: true,
    pathFormat: "path",
  });
}, 100);

setTimeout(() => {
  request("launch", {
    gameRoot: "M:\\MTS Project\\Mind the School",
    sdkPath: "M:\\RenPy",
    debugPort: 14711,
    extensionPath,
    stopOnEntry: false,
  });
}, 500);

setTimeout(() => {
  child.stdin.write(send({ seq: seq++, type: "request", command: "disconnect", arguments: { restart: false } }));
}, 120000);

setTimeout(() => {
  child.kill();
  process.exit(0);
}, 125000);
