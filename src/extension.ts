import * as vscode from "vscode";
import { ChildProcess } from "child_process";
import { spawn } from "child_process";
import { RenpyDebugAdapterDescriptorFactory, RenpyDebugConfigurationProvider } from "./debug/debugDescriptor";
import { ensureBridgeGitignore } from "./launch/bridgeInjector";
import { killGameProcess, launchGame } from "./launch/gameLauncher";
import { reportCompileErrors, registerErrorDiagnosticsCollection } from "./error/errorHandler";
import { isRenpyProject, getGameRoot } from "./project/projectDetector";
import {
  checkEnvironment,
  reportEnvironment,
  runStartupEnvironmentCheck,
} from "./project/environmentCheck";
import {
  ensureProjectConfiguration,
  bootstrapWorkspaceSettings,
  runSettingsWizard,
} from "./project/configurationSetup";
import { getRenpyExecutable, getSdkPath } from "./project/sdkPath";

let errorDiagnostics: vscode.DiagnosticCollection;
let gameProcess: ChildProcess | undefined;
let gameRoot = "";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("Ren'Py Debug");
  output.appendLine("Ren'Py Debug extension activated.");

  const projectDetected = isRenpyProject();
  vscode.commands.executeCommand("setContext", "renpyDebug.projectDetected", projectDetected);

  if (projectDetected) {
    gameRoot = getGameRoot();
    ensureBridgeGitignore(gameRoot);
    const folder = vscode.workspace.workspaceFolders?.[0];
    await bootstrapWorkspaceSettings(folder, (message) => output.appendLine(message));
    await runStartupEnvironmentCheck(context.extensionPath, output);
  }

  errorDiagnostics = registerErrorDiagnosticsCollection();

  context.subscriptions.push(
    output,
    errorDiagnostics,
    vscode.commands.registerCommand("renpyDebug.launchGame", () => launchGameCommand(context)),
    vscode.commands.registerCommand("renpyDebug.killGame", () => killGameCommand()),
    vscode.commands.registerCommand("renpyDebug.lintProject", () => lintProjectCommand()),
    vscode.commands.registerCommand("renpyDebug.hotReload", () => hotReloadCommand()),
    vscode.commands.registerCommand("renpyDebug.configure", () => configureCommand(context)),
    vscode.commands.registerCommand("renpyDebug.checkEnvironment", () =>
      checkEnvironmentCommand(context)
    ),
    ...(() => {
      const debugConfigProvider = new RenpyDebugConfigurationProvider(
        context.extensionPath,
        (message) => output.appendLine(message)
      );
      const debugAdapterFactory = new RenpyDebugAdapterDescriptorFactory(
        context.extensionPath,
        (message) => output.appendLine(message)
      );

      return [
        vscode.debug.registerDebugConfigurationProvider("renpy", debugConfigProvider),
        vscode.debug.registerDebugConfigurationProvider(
          "renpy",
          debugConfigProvider,
          vscode.DebugConfigurationProviderTriggerKind.Initial
        ),
        vscode.debug.registerDebugAdapterDescriptorFactory("renpy", debugAdapterFactory),
      ];
    })(),
    vscode.debug.registerDebugAdapterTrackerFactory("renpy", {
      createDebugAdapterTracker(session) {
        return {
          onWillStartSession() {
            output.appendLine(`Preparing debug session: ${session.name}`);
            output.show(true);
          },
          onError(error) {
            output.appendLine(`Debug adapter error: ${error.message ?? error}`);
            output.show(true);
          },
          onExit(code, signal) {
            output.appendLine(`Debug adapter exited (code=${code ?? "?"}, signal=${signal ?? "?"})`);
            if (code !== 0 && code !== null && !signal) {
              output.show(true);
            }
          },
        };
      },
    }),
    vscode.debug.onDidStartDebugSession((session) => {
      if (session.type === "renpy") {
        output.appendLine(`Debug session started: ${session.name}`);
        output.show(true);
      }
    }),
    vscode.debug.onDidTerminateDebugSession((session) => {
      if (session.type === "renpy") {
        output.appendLine(`Debug session ended: ${session.name}`);
      }
    })
  );
}

export function deactivate(): void {
  killGameProcess(gameProcess);
  gameProcess = undefined;
}

async function launchGameCommand(context: vscode.ExtensionContext): Promise<void> {
  try {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const paths = await ensureProjectConfiguration(context.extensionPath, folder);
    if (!paths) {
      return;
    }

    const launched = await launchGame({
      extensionPath: context.extensionPath,
      gameRoot: paths.gameRoot,
      sdkPath: paths.sdkPath,
      debug: false,
    });
    gameProcess = launched.process;
    vscode.window.showInformationMessage("Ren'Py game launched.");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Failed to launch game: ${msg}`);
  }
}

function killGameCommand(): void {
  killGameProcess(gameProcess);
  gameProcess = undefined;
  vscode.window.showInformationMessage("Ren'Py game stopped.");
}

async function lintProjectCommand(): Promise<void> {
  try {
    const root = getGameRoot();
    const sdk = getSdkPath();
    const exe = getRenpyExecutable(sdk);
    const child = spawn(exe, [root, "lint"], { cwd: sdk });
    let output = "";
    child.stdout?.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr?.on("data", (d: Buffer) => (output += d.toString()));
    await new Promise<void>((resolve, reject) => {
      child.on("close", () => resolve());
      child.on("error", reject);
    });
    reportCompileErrors(output, root);
    errorDiagnostics.clear();
    if (output.trim()) {
      vscode.window.showWarningMessage("Lint completed — see Ren'Py Errors output.");
    } else {
      vscode.window.showInformationMessage("Lint passed with no issues.");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Lint failed: ${msg}`);
  }
}

async function configureCommand(_context: vscode.ExtensionContext): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const saved = await runSettingsWizard(folder);
  if (!saved) {
    return;
  }
  vscode.window.showInformationMessage("Ren'Py Debug settings saved to workspace configuration.");
}

async function checkEnvironmentCommand(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("Ren'Py Debug");
  const root = isRenpyProject() ? getGameRoot() : undefined;
  await reportEnvironment(
    {
      extensionPath: context.extensionPath,
      gameRoot: root,
      sdkPath: getSdkPath(),
      debugPort: vscode.workspace.getConfiguration("renpyDebug").get("debugPort", 14711),
      requireGameRoot: Boolean(root),
      requireSdk: true,
    },
    output
  );
}

async function hotReloadCommand(): Promise<void> {
  const session = vscode.debug.activeDebugSession;
  if (!session || session.type !== "renpy") {
    vscode.window.showWarningMessage("Start a Ren'Py debug session first.");
    return;
  }
  try {
    await session.customRequest("reloadScript");
    vscode.window.showInformationMessage("Ren'Py hot reload triggered.");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    vscode.window.showWarningMessage(`Hot reload: ${msg}`);
  }
}
