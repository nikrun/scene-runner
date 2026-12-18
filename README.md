<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://nikrun.dev/brand/nikrun-lockup-dark.svg">
    <img alt="Nikrun" src="https://nikrun.dev/brand/nikrun-lockup-light.svg" height="52">
  </picture>
</p>

# Nikrun Scene Runner

[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg)](./LICENSE)
[![Website: nikrun.dev](https://img.shields.io/badge/website-nikrun.dev-0b0e14)](https://nikrun.dev)

> **Declarative VS Code and terminal screenshot/video generator for Nikrun repositories.**

[nikrun.dev](https://nikrun.dev) · [CLI](https://github.com/nikrun/cli) · [SDKs](https://github.com/nikrun/sdk) · [VS Code Extension](https://github.com/nikrun/vscode) · [GitHub Action](https://github.com/nikrun/github-setup) · [Website](https://github.com/nikrun/web) · [Examples](https://github.com/nikrun/examples)

---

**Nikrun Scene Runner** keeps capture automation separate from repository content. Consumer repositories (such as `web`, `vscode`, or `example`) store small declarative JSON scene files in a `scenes/` folder, and `scene-runner` drives an isolated local VS Code instance (with optional `nikrun/vscode` extension loading and a clean integrated shell) to export cropped WebP screenshots, MP4/WebM clips, GIFs, and WebP poster frames.

---

## Requirements

- **Node.js 20+**
- **Visual Studio Code** installed locally (or `SCENE_RUNNER_VSCODE` pointing to `Code.exe` / `code`)
- **`ffmpeg`** on `PATH` (or `FFMPEG_PATH` pointing to the binary; on Windows, `@ffmpeg-installer/win32-x64` can also be installed locally inside `scene-runner`)

## Setup

```bash
npm install
```

On Windows ARM64, if `ffmpeg` is not on `PATH`, you can install a local binary inside `scene-runner` without changing `package.json`:

```powershell
npm install --no-save --force @ffmpeg-installer/win32-x64
```

## CLI Usage

```bash
# Run all scenes in a directory
node ../scene-runner/bin/scene-runner.mjs ./scenes

# List resolved scenes without launching VS Code
node ../scene-runner/bin/scene-runner.mjs ./scenes --list

# Run only specific scene IDs in dark mode
node ../scene-runner/bin/scene-runner.mjs ./scenes --only vscode-demo,ci --theme dark
```

---

## Scene Directory Layout

A consumer repository places scene files in `scenes/` alongside an optional `_defaults.json`:

```text
scenes/
├── _defaults.json      # Shared workspace, outputDir, extensionDevPath, window & crop defaults
├── vscode-demo.json    # One scene per screenshot or video
└── ci.json
```

All `.json` files except `_*` and `*.schema.json` are executed when passing a directory.

### Example `_defaults.json`

```json
{
  "$schema": "../../scene-runner/schema/scene.schema.json",
  "workspace": "../../example/hello",
  "outputDir": "../src/public/home-shots",
  "extensionDevPath": "../../vscode",
  "themes": ["dark", "light"],
  "window": { "width": 1120, "height": 720 },
  "crop": { "region": "workbench", "width": 854, "height": 354 },
  "extraCrops": [
    { "outputDir": "../src/public/docs-shots", "width": 960, "height": 540 }
  ]
}
```

Additional top-level options supported in scenes and `_defaults.json`:
- `extraCrops` — Array of `{ outputDir, width, height, region?, offsetX?, offsetY?, includeHeader? }` to export multiple resolutions/crops from a single capture pass.
- `isolatedNikrunHome` — Temporary `NIKRUN_HOME` folder created fresh before the scene and removed afterwards (ideal for repeatable `nik sdk install` or `install.ps1` demos).
- `env` — Extra environment variables passed to VS Code and its integrated terminal (e.g. `{ "NIKRUN_NO_MODIFY_PATH": "1" }`).
- `overlay` — Backend-independent mouse cursor, click ripple, and keystroke badge overlays composited per crop during video encoding (works identically across VS Code, terminal scenes, and `extraCrops`).

### Video Overlays (`overlay`)

Add `overlay` to `_defaults.json` or individual scene files (shorthand booleans like `"cursor": true` are also supported):

```json
"overlay": {
  "cursor": {
    "enabled": true,
    "scale": 1,
    "clickRipple": true,
    "smoothMove": true,
    "moveDurationMs": 260
  },
  "keys": {
    "enabled": true,
    "position": "bottom-right",
    "durationMs": 1300,
    "fontSize": 14,
    "shortcutsOnly": false
  }
}
```

Per-step overrides: `showKey` (`false` to suppress a step, `true` to force display on `typeText`/`runCommand`), `keyLabel` (custom chord such as `"Control+Enter"`), and `keyDurationMs`.

### Example Scene (`vscode-demo.json`)

```json
{
  "$schema": "../../scene-runner/schema/scene.schema.json",
  "id": "vscode-demo",
  "themes": ["dark"],
  "steps": [
    { "action": "openFile", "path": "src/Main.pas", "line": 17 },
    { "action": "waitForLsp" },
    { "action": "recordStart", "fps": 20 },
    { "action": "hoverSymbol", "text": "CreateFor", "holdMs": 1400 },
    { "action": "screenshot", "name": "vscode-demo-poster" },
    { "action": "gotoDefinition", "text": "CreateFor", "holdMs": 1600 },
    { "action": "recordStop" }
  ]
}
```

---

## Available Step Actions

| Action | Key Fields | Purpose |
| :--- | :--- | :--- |
| `openFile` | `path`, `line?`, `waitMs?` | Open workspace file via Quick Open and optionally scroll to `line`. |
| `gotoLine` | `line`, `waitMs?` | Jump to a line in the active editor and center it in the crop band. |
| `waitForLsp` | `timeoutMs?`, `settleMs?` | Wait for Nikrun extension / `nik lsp` status item readiness. |
| `hoverSymbol` | `text`, `occurrence?`, `holdMs?` | Move cursor onto a visible symbol and wait for the hover popup. |
| `gotoDefinition` | `text?`, `occurrence?`, `holdMs?` | Trigger `F12` (*Go to Definition*) on the optional symbol or cursor. |
| `openTerminal` | `maximized?`, `waitMs?` | Open the isolated `SceneShell` integrated terminal (maximized by default). |
| `runCommand` | `command`, `clearBefore?`, `waitForText?`, `timeoutMs?`, `waitMs?` | Type and execute a command inside the integrated terminal, optionally waiting until `waitForText` appears. |
| `toggleSidebar` | `visible` | Show or hide the primary Explorer sidebar (`Ctrl+B`). |
| `commandPalette` | `command`, `waitMs?` | Execute any VS Code Command Palette entry. |
| `pressKey` | `key`, `waitMs?` | Send a Playwright key chord (e.g. `Escape`, `F12`). |
| `typeText` | `text`, `delayMs?` | Type raw text into the focused control. |
| `wait` | `ms` | Wait for a fixed duration in milliseconds. |
| `screenshot` | `name?`, `region?` | Capture a cropped lossless WebP (`workbench`, `editor`, `terminal`, or `window`). |
| `recordStart` | `name?`, `fps?`, `quality?` | Start capturing screencast frames. |
| `recordStop` | `formats?`, `poster?`, `posterFrame?`, `maxDurationSec?`, `holdLastMs?`, `region?` | Stop capture and encode `mp4`, `webm`, `gif`, and optional `-poster.webp` (lossy, quality 90; `first` or `last` frame). |

---

## License

Copyright (c) 2026 The Nikrun Contributors.

Licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`) — see [LICENSE](./LICENSE).
