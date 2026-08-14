import {
  DebugSession,
  InitializedEvent,
  OutputEvent,
  StoppedEvent,
  ContinuedEvent,
  TerminatedEvent,
  Thread,
} from "@vscode/debugadapter";
import { DebugProtocol } from "@vscode/debugprotocol";
import * as fs from "fs";
import * as path from "path";
import { ChildProcess } from "child_process";
import { DapConnection } from "./dapTransport";
import {
  cleanupBridge,
  killGameProcess,
  launchGameForAdapter,
  normalizePath,
  waitForDebugPort,
  watchPidExit,
} from "./adapterLaunch";

interface LaunchRequestArguments extends DebugProtocol.LaunchRequestArguments {
  gameRoot?: string;
  sdkPath?: string;
  debugPort?: number;
  stopOnEntry?: boolean;
  cleanupBridgeOnExit?: boolean;
  extensionPath?: string;
  showConsole?: boolean;
}

export class RenpyDebugSession extends DebugSession {
  private gameProcess?: ChildProcess;
  private gamePid?: number;
  private stopGameMonitor?: () => void;
  private leaveGameRunning = false;
  private bridge?: DapConnection;
  private gameRoot = "";
  private debugPort = 14711;
  private bridgeSeq = 0;
  private pendingRequests = new Map<number, (response: DebugProtocol.Response) => void>();
  private connected = false;
  private cleanupBridgeOnExit = true;
  private extensionPath = "";
  private intentionalDisconnect = false;
  private reconnecting = false;
  private reloadInProgress = false;
  private breakpointCache = new Map<string, DebugProtocol.SourceBreakpoint[]>();

  protected override initializeRequest(
    response: DebugProtocol.InitializeResponse,
    _args: DebugProtocol.InitializeRequestArguments
  ): void {
    response.body = response.body ?? {};
    response.body.supportsConfigurationDoneRequest = true;
    response.body.supportsEvaluateForHovers = true;
    response.body.supportsConditionalBreakpoints = false;
    response.body.supportTerminateDebuggee = true;
    response.body.supportsTerminateRequest = true;
    response.body.supportsExceptionInfoRequest = true;
    response.body.supportsExceptionDetails = false;
    response.body.exceptionBreakpointFilters = [
      { filter: "all", label: "All Exceptions", default: true },
    ];
    this.sendResponse(response);
    this.sendEvent(new InitializedEvent());
  }

  protected override async launchRequest(
    response: DebugProtocol.LaunchResponse,
    args: LaunchRequestArguments
  ): Promise<void> {
    try {
      if (!args.gameRoot) {
        throw new Error("gameRoot is required. Open the Ren'Py project folder as workspace root.");
      }
      if (!args.sdkPath) {
        throw new Error("sdkPath is required. Set renpyDebug.sdkPath in settings.");
      }

      this.extensionPath =
        args.extensionPath ??
        process.env.RENPY_DEBUG_EXTENSION_PATH ??
        path.join(__dirname, "..");
      this.gameRoot = normalizePath(args.gameRoot);
      this.debugPort = args.debugPort ?? 14711;
      this.cleanupBridgeOnExit = args.cleanupBridgeOnExit ?? true;

      const bridgeSource = path.join(this.extensionPath, "bridge");
      if (!fs.existsSync(bridgeSource)) {
        throw new Error(`Bridge not found at ${bridgeSource}`);
      }

      this.log(`Launching Ren'Py project: ${this.gameRoot}`);
      this.log(`Using SDK: ${normalizePath(args.sdkPath)}`);

      const launched = await launchGameForAdapter({
        extensionPath: this.extensionPath,
        gameRoot: this.gameRoot,
        sdkPath: args.sdkPath,
        debugPort: this.debugPort,
        showConsole: args.showConsole,
      });

      this.gameProcess = launched.process;
      this.gamePid = launched.gamePid;
      this.leaveGameRunning = false;

      const onGameExit = (code: number | null, source: string) => {
        if (this.leaveGameRunning) {
          this.log(`Ignored ${source} exit after disconnect (game left running).`);
          return;
        }
        if (this.reloadInProgress || this.reconnecting) {
          this.log(`Game process exited with code ${code} during reload (ignored).`);
          return;
        }
        this.log(`Game process exited with code ${code} (${source})`);
        this.stopGameMonitor?.();
        this.stopGameMonitor = undefined;
        this.sendEvent(new TerminatedEvent());
        this.doCleanup();
      };

      if (launched.consoleWindow) {
        this.log("Ren'Py log console window opened (Start-Process / launcher style).");
        if (this.gamePid) {
          this.log(`Tracking game console PID ${this.gamePid}`);
          this.stopGameMonitor = watchPidExit(this.gamePid, () => onGameExit(0, "console-pid"));
        } else {
          this.log("Warning: console PID not reported; Stop may not close the game cleanly.");
        }
        // Helper PowerShell exits immediately after Start-Process — not the game.
        this.gameProcess.on("exit", () => {
          /* ignore */
        });
      } else {
        this.gameProcess.stdout?.on("data", (chunk: Buffer) => {
          const text = this.sanitizeGameOutput(chunk.toString());
          if (text) {
            this.sendEvent(new OutputEvent(text, "stdout"));
          }
        });
        this.gameProcess.stderr?.on("data", (chunk: Buffer) => {
          const text = this.sanitizeGameOutput(chunk.toString());
          if (text) {
            this.sendEvent(new OutputEvent(text, "stderr"));
          }
        });
        this.gameProcess.on("exit", (code) => onGameExit(code, "child-process"));
      }

      this.log(`Waiting for debug bridge on port ${this.debugPort}...`);
      await waitForDebugPort(this.debugPort, 90000);
      await this.connectBridge();

      if (args.stopOnEntry) {
        await this.bridgeRequest("pause", {});
      }

      this.sendResponse(response);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log(`Launch failed: ${message}`);
      this.sendEvent(new OutputEvent(`Launch failed: ${message}\n`, "stderr"));
      response.success = false;
      response.message = message;
      this.sendResponse(response);
      this.doCleanup();
    }
  }

  protected override setBreakPointsRequest(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments
  ): void {
    const sourcePath = args.source?.path;
    if (sourcePath) {
      this.breakpointCache.set(sourcePath, args.breakpoints ?? []);
    }
    this.forwardRequest(response, "setBreakpoints", args);
  }

  protected override configurationDoneRequest(
    response: DebugProtocol.ConfigurationDoneResponse,
    args: DebugProtocol.ConfigurationDoneArguments
  ): void {
    this.forwardRequest(response, "configurationDone", args);
  }

  protected override threadsRequest(response: DebugProtocol.ThreadsResponse): void {
    if (!this.connected) {
      response.body = { threads: [new Thread(1, "Ren'Py Main")] };
      this.sendResponse(response);
      return;
    }
    this.forwardRequest(response, "threads", {});
  }

  protected override stackTraceRequest(
    response: DebugProtocol.StackTraceResponse,
    args: DebugProtocol.StackTraceArguments
  ): void {
    this.forwardRequest(response, "stackTrace", args);
  }

  protected override scopesRequest(
    response: DebugProtocol.ScopesResponse,
    args: DebugProtocol.ScopesArguments
  ): void {
    this.forwardRequest(response, "scopes", args);
  }

  protected override variablesRequest(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments
  ): void {
    this.forwardRequest(response, "variables", args);
  }

  protected override continueRequest(
    response: DebugProtocol.ContinueResponse,
    args: DebugProtocol.ContinueArguments
  ): void {
    this.forwardRequest(response, "continue", args);
  }

  protected override nextRequest(
    response: DebugProtocol.NextResponse,
    args: DebugProtocol.NextArguments
  ): void {
    this.forwardRequest(response, "next", args);
  }

  protected override stepInRequest(
    response: DebugProtocol.StepInResponse,
    args: DebugProtocol.StepInArguments
  ): void {
    this.forwardRequest(response, "stepIn", args);
  }

  protected override stepOutRequest(
    response: DebugProtocol.StepOutResponse,
    args: DebugProtocol.StepOutArguments
  ): void {
    this.forwardRequest(response, "stepOut", args);
  }

  protected override pauseRequest(
    response: DebugProtocol.PauseResponse,
    args: DebugProtocol.PauseArguments
  ): void {
    this.forwardRequest(response, "pause", args);
  }

  protected override evaluateRequest(
    response: DebugProtocol.EvaluateResponse,
    args: DebugProtocol.EvaluateArguments
  ): void {
    this.forwardRequest(response, "evaluate", args);
  }

  protected override exceptionInfoRequest(
    response: DebugProtocol.ExceptionInfoResponse,
    args: DebugProtocol.ExceptionInfoArguments
  ): void {
    this.forwardRequest(response, "exceptionInfo", args);
  }

  protected override disconnectRequest(
    response: DebugProtocol.DisconnectResponse,
    args: DebugProtocol.DisconnectArguments
  ): void {
    // VS Code/Cursor often sends terminateDebuggee=true for launch sessions even on
    // Disconnect. Only the explicit terminate/Stop request should close the game.
    const terminateDebuggee = false;
    this.log(
      `disconnect requested (client terminateDebuggee=${String(args.terminateDebuggee)} → keeping game running)`
    );
    void this.endSession(response, terminateDebuggee, "disconnect");
  }

  protected override terminateRequest(
    response: DebugProtocol.TerminateResponse,
    _args: DebugProtocol.TerminateArguments
  ): void {
    this.log("terminate/Stop requested — closing game");
    void this.endSession(response, true, "terminate");
  }

  private async endSession(
    response: DebugProtocol.Response,
    terminateDebuggee: boolean,
    reason: "disconnect" | "terminate"
  ): Promise<void> {
    this.intentionalDisconnect = true;
    if (this.connected && this.bridge) {
      try {
        await this.bridgeRequest("disconnect", { terminateDebuggee });
      } catch {
        // ignore bridge errors while ending the session
      }
    }

    if (terminateDebuggee) {
      this.leaveGameRunning = false;
      this.stopGameMonitor?.();
      this.stopGameMonitor = undefined;
      killGameProcess(this.gameProcess, this.gamePid);
      this.gameProcess = undefined;
      this.gamePid = undefined;
      this.doCleanup(true);
      this.log(
        reason === "terminate"
          ? "Debug session stopped — game closed."
          : "Debug session ended — game closed."
      );
    } else {
      // Detach only: leave OS console + Ren'Py process running.
      this.leaveGameRunning = true;
      this.stopGameMonitor?.();
      this.stopGameMonitor = undefined;
      this.gameProcess = undefined;
      this.gamePid = undefined;
      this.detachAdapter();
      this.log("Debugger disconnected — game left running.");
    }

    response.success = true;
    this.sendResponse(response);
  }

  protected override customRequest(
    command: string,
    response: DebugProtocol.Response,
    args: DebugProtocol.LaunchRequestArguments
  ): void {
    if (command === "reloadScript") {
      this.reloadInProgress = true;
      this.log("Hot reload requested...");
      if (!this.connected || !this.bridge) {
        this.reloadInProgress = false;
        response.success = false;
        response.message = "Not connected to debug bridge";
        this.sendResponse(response);
        return;
      }

      const bridgeSeq = ++this.bridgeSeq;
      this.pendingRequests.set(bridgeSeq, (bridgeResponse) => {
        response.success = bridgeResponse.success;
        response.message = bridgeResponse.message;
        response.body = bridgeResponse.body;
        this.sendResponse(response);
        if (!bridgeResponse.success) {
          this.reloadInProgress = false;
        }
      });

      this.bridge.send({
        seq: bridgeSeq,
        type: "request",
        command: "reloadScript",
        arguments: args ?? {},
      });
      return;
    }
    response.success = false;
    response.message = `Unknown custom request: ${command}`;
    this.sendResponse(response);
  }

  private async connectBridge(): Promise<void> {
    this.bridge?.close();
    this.bridge = new DapConnection();
    this.bridge.on("message", (msg) => this.onBridgeMessage(msg));
    this.bridge.on("error", (err) => {
      this.log(`Bridge connection error: ${err.message}`);
    });
    this.bridge.on("close", () => {
      if (this.intentionalDisconnect) {
        return;
      }
      if (this.reloadInProgress || (this.gameProcess && !this.gameProcess.killed)) {
        void this.reconnectBridge();
        return;
      }
      if (this.connected) {
        this.sendEvent(new TerminatedEvent());
      }
    });

    await this.bridge.connect("127.0.0.1", this.debugPort);
    this.connected = true;
    this.log("Connected to debug bridge");

    await this.bridgeRequest("initialize", {
      clientID: "renpy-debug",
      adapterID: "renpy",
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: "path",
    });

    await this.bridgeRequest("launch", { gameRoot: this.gameRoot });
    await this.syncBreakpoints();
  }

  private async syncBreakpoints(): Promise<void> {
    for (const [sourcePath, breakpoints] of this.breakpointCache) {
      if (breakpoints.length === 0) {
        continue;
      }
      await this.bridgeRequest("setBreakpoints", {
        source: { path: sourcePath },
        breakpoints,
      });
    }
  }

  private async reconnectBridge(): Promise<void> {
    if (this.reconnecting || this.intentionalDisconnect) {
      return;
    }
    this.reconnecting = true;
    this.connected = false;
    this.pendingRequests.clear();
    this.log("Debug bridge disconnected — reconnecting after reload...");
    try {
      await waitForDebugPort(this.debugPort, 90000);
      await this.connectBridge();
      this.log("Reconnected to debug bridge after reload.");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log(`Reconnect failed: ${message}`);
      if (!this.intentionalDisconnect) {
        this.sendEvent(new TerminatedEvent());
      }
    } finally {
      this.reconnecting = false;
      this.reloadInProgress = false;
    }
  }

  private forwardRequest(
    response: DebugProtocol.Response,
    command: string,
    args: object
  ): void {
    if (!this.connected || !this.bridge) {
      response.success = true;
      response.body = response.body ?? {};
      this.sendResponse(response);
      return;
    }

    const bridgeSeq = ++this.bridgeSeq;
    this.pendingRequests.set(bridgeSeq, (bridgeResponse) => {
      response.success = bridgeResponse.success;
      response.message = bridgeResponse.message;
      response.body = bridgeResponse.body;
      this.sendResponse(response);
    });

    this.bridge.send({
      seq: bridgeSeq,
      type: "request",
      command,
      arguments: args,
    });
  }

  private bridgeRequest(command: string, args: object): Promise<DebugProtocol.Response> {
    return new Promise((resolve, reject) => {
      if (!this.bridge) {
        reject(new Error("Not connected"));
        return;
      }
      const seq = ++this.bridgeSeq;
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(seq);
        reject(new Error(`Bridge request timeout: ${command}`));
      }, 30000);

      this.pendingRequests.set(seq, (response) => {
        clearTimeout(timeout);
        if (response.success) {
          resolve(response);
        } else {
          reject(new Error(response.message ?? `Bridge request failed: ${command}`));
        }
      });

      this.bridge.send({ seq, type: "request", command, arguments: args });
    });
  }

  private onBridgeMessage(msg: DebugProtocol.ProtocolMessage): void {
    if (msg.type === "response") {
      const response = msg as DebugProtocol.Response;
      const handler = this.pendingRequests.get(response.request_seq);
      if (handler) {
        this.pendingRequests.delete(response.request_seq);
        handler(response);
      }
      return;
    }

    if (msg.type !== "event") {
      return;
    }

    const event = msg as DebugProtocol.Event;
    if (event.event === "stopped") {
      const body = event.body as DebugProtocol.StoppedEventBody;
      const stopped = new StoppedEvent(body.reason ?? "breakpoint", body.threadId ?? 1);
      stopped.body.allThreadsStopped = body.allThreadsStopped ?? true;
      if (body.text) {
        stopped.body.description = body.text;
      }
      this.log(`Paused: ${body.reason ?? "breakpoint"} at ${body.text ?? "?"}`);
      this.sendEvent(stopped);
    } else if (event.event === "continued") {
      const body = event.body as DebugProtocol.ContinuedEventBody;
      this.sendEvent(new ContinuedEvent(body.threadId ?? 1, body.allThreadsContinued ?? true));
    } else if (event.event === "terminated") {
      this.sendEvent(new TerminatedEvent());
    } else if (event.event === "output") {
      const body = event.body as DebugProtocol.OutputEventBody;
      this.sendEvent(new OutputEvent(body.output ?? "", body.category ?? "stdout"));
    }
  }

  private detachAdapter(): void {
    this.connected = false;
    this.bridge?.close();
    this.bridge = undefined;
  }

  private doCleanup(removeBridge = true): void {
    this.detachAdapter();
    this.intentionalDisconnect = true;
    if (removeBridge && this.cleanupBridgeOnExit && this.gameRoot) {
      cleanupBridge(this.gameRoot);
    }
  }

  private sanitizeGameOutput(text: string): string {
    if (!text.trim()) {
      return "";
    }

    // Ren'Py prints full tracebacks to stdout before our exception handler runs.
    if (
      text.includes("Full traceback:") ||
      (text.includes('File "') && text.includes(", line "))
    ) {
      const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i];
        if (/^[\w.]+Error:\s/.test(line) || /^[\w.]+:\s/.test(line)) {
          return `${line}\n`;
        }
      }
      return "";
    }

    return text;
  }

  private log(message: string): void {
    this.sendEvent(new OutputEvent(`${message}\n`, "console"));
  }
}

if (require.main === module) {
  process.on("uncaughtException", (err) => {
    console.error("Uncaught exception in debug adapter:", err);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection in debug adapter:", reason);
  });
  RenpyDebugSession.run(RenpyDebugSession);
}
