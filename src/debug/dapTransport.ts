import * as net from "net";
import { EventEmitter } from "events";

export class DapConnection extends EventEmitter {
  private socket: net.Socket | null = null;
  private buffer = "";

  connect(host: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket = new net.Socket();
      this.socket.setEncoding("utf8");
      let settled = false;

      this.socket.on("data", (data: string) => {
        this.buffer += data;
        this.processBuffer();
      });

      this.socket.on("error", (err) => {
        this.emit("error", err);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      this.socket.on("close", () => {
        this.emit("close");
      });

      this.socket.connect(port, host, () => {
        settled = true;
        resolve();
      });
    });
  }

  send(message: object): void {
    const body = JSON.stringify(message);
    const header = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n`;
    this.socket?.write(header + body);
  }

  close(): void {
    this.socket?.destroy();
    this.socket = null;
  }

  private processBuffer(): void {
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        return;
      }

      const header = this.buffer.slice(0, headerEnd);
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }

      const length = parseInt(match[1], 10);
      const bodyStart = headerEnd + 4;
      if (this.buffer.length < bodyStart + length) {
        return;
      }

      const body = this.buffer.slice(bodyStart, bodyStart + length);
      this.buffer = this.buffer.slice(bodyStart + length);

      try {
        const message = JSON.parse(body);
        this.emit("message", message);
      } catch {
        // ignore malformed
      }
    }
  }
}

export function parseDapMessages(buffer: string): { messages: object[]; rest: string } {
  const messages: object[] = [];
  let remaining = buffer;

  while (true) {
    const headerEnd = remaining.indexOf("\r\n\r\n");
    if (headerEnd === -1) {
      break;
    }

    const header = remaining.slice(0, headerEnd);
    const match = /Content-Length:\s*(\d+)/i.exec(header);
    if (!match) {
      remaining = remaining.slice(headerEnd + 4);
      continue;
    }

    const length = parseInt(match[1], 10);
    const bodyStart = headerEnd + 4;
    if (remaining.length < bodyStart + length) {
      break;
    }

    const body = remaining.slice(bodyStart, bodyStart + length);
    remaining = remaining.slice(bodyStart + length);

    try {
      messages.push(JSON.parse(body));
    } catch {
      // skip
    }
  }

  return { messages, rest: remaining };
}

export function formatDapMessage(message: object): string {
  const body = JSON.stringify(message);
  return `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
}
