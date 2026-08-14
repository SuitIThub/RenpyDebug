# Ren'Py Debug

DAP debugger for Ren'Py projects in VS Code / Cursor.

## Features

- **DAP Debugger**: Breakpoints, step over/into/out, variables, watch, call stack, debug console
- **Hot Reload**: Reload scripts from the debug toolbar while the session is active
- **Log Console**: Optional OS console window (like the Ren'Py launcher)
- **Game Launch / Lint**: Start the project or run Ren'Py lint from the command palette
- **Environment Check**: Validates SDK path and project layout; interactive setup when missing

Language features (syntax highlighting, IntelliSense, etc.) are intentionally out of scope — use a separate Ren'Py language extension for that.

## Setup

1. Install the VSIX or press F5 from this repo to run the Extension Development Host
2. Open your Ren'Py project folder (containing `game/`)
3. Set `renpyDebug.sdkPath` (prompted automatically on first debug launch if missing)
4. Start debugging with a `renpy` launch configuration

## Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `renpyDebug.sdkPath` | _(empty)_ | Path to Ren'Py SDK |
| `renpyDebug.gameRoot` | `${workspaceFolder}` | Project root containing `game/` |
| `renpyDebug.debugPort` | `14711` | Debug bridge TCP port |
| `renpyDebug.showConsole` | `true` | Open Ren'Py log console on launch |
| `renpyDebug.cleanupBridgeOnExit` | `true` | Remove injected bridge files after Stop |

## Debug Configuration

```json
{
  "type": "renpy",
  "request": "launch",
  "name": "Debug Ren'Py",
  "gameRoot": "${config:renpyDebug.gameRoot}",
  "sdkPath": "${config:renpyDebug.sdkPath}",
  "debugPort": "${config:renpyDebug.debugPort}",
  "showConsole": true
}
```

## Commands

- `Ren'Py Debug: Launch Game` — Run without debugger
- `Ren'Py Debug: Kill Game` — Stop a launched game
- `Ren'Py Debug: Lint Project` — Run Ren'Py linter
- `Ren'Py Debug: Configure Settings` — Interactive SDK / project setup
- `Ren'Py Debug: Check Environment` — Validate required paths
- `Ren'Py Debug: Hot Reload` — Reload scripts in an active debug session

## Disconnect vs Stop

- **Disconnect** — Detach the debugger; the game keeps running
- **Stop** — End the debug session and close the game

## Architecture

The extension injects a Python debug bridge into `game/_renpy_debug/` at debug session start. The bridge hooks into Ren'Py and exposes a DAP server over TCP that the Node.js debug adapter connects to. Bridge files are removed on Stop when `cleanupBridgeOnExit` is enabled.
