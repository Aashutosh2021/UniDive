<p align="center">
  <img src="media/unidive-logo.png" alt="UniDive Logo" width="140" height="140" />
</p>

<h1 align="center">UniDive</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/node-%3E%3D22.13.0-339933.svg" alt="Node >= 22.13.0" /></a>
  <a href="#requirements"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-0078D4.svg" alt="Platform: Windows | macOS" /></a>
</p>

**UniDive** is a dual-screen, grid-guided voice and desktop copilot for Windows and macOS built with Electron. It stitches multiple displays into a single normalized coordinate space, overlays a readable numbered grid (`16×12` per display), and combines AI vision with cross-display Windows UI Automation (UIA) and 2× cropped local OCR to click, type, manage windows, and automate workflows across monitors.

---

## Table of Contents

- [Features](#features)
- [How Grid-Guided Targeting Works](#how-grid-guided-targeting-works)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [AI Providers & Environment Variables](#ai-providers--environment-variables)
- [Voice & Speech Setup](#voice--speech-setup)
- [Command-Line Reference](#command-line-reference)
- [Supported Desktop Actions](#supported-desktop-actions)
- [Debugging & Trace Logs](#debugging--trace-logs)
- [Project Structure](#project-structure)
- [Security & Privacy](#security--privacy)
- [Testing](#testing)
- [License & Attribution](#license--attribution)

---

## Features

- **Dual-Screen Capture & Mixed-DPI Targeting:** Captures and stitches multiple monitors left-to-right into a unified `0–1000` coordinate space with proper DIP/physical pixel conversion across mixed-DPI displays.
- **Readable Numbered Grid Overlay (`16×12` per display):**
  - Display 1 (cyan grid): cells `1–192`
  - Display 2 (amber grid): cells `193–384`
  - Subsequent displays continue in sequence (emerald, violet), with `cell` + `pos` anchors (`tl`, `t`, `tr`, `l`, `c`, `r`, `bl`, `b`, `br`) giving fine sub-cell precision.
  - Programmatic `buildGrid(displays, { cols, rows })` supports overrides up to `64×32`.
- **Clean Raw Frames:** Keeps unannotated raw frames separate from grid-annotated frames so UI Automation lookups, OCR, and post-action patch verification are never polluted by grid badges.
- **Smart Click Reconciliation & Fallbacks:** Cross-checks the model's `cell` ID against its raw `x, y` coordinates, falls back across foreground UIA → nearby UIA → multi-window `desktop` UIA (`DWMWA_CLOAKED`-filtered) → 2× cropped raw OCR (`tesseract-wasm`), and handles WebView2 apps like WhatsApp Desktop.
- **Voice & Multilingual Support (incl. Hinglish):** Works with live audio models (Gemini Live, OpenAI Realtime, OpenRouter Live) or local Whisper / built-in Windows `System.Speech` loopback fallback. Understands English, Hindi, Hinglish (`hi-Latn`, Latin-script responses), and many other locales listed in [`app/languages.js`](app/languages.js).
- **Hands-Free or Reviewed Actions:** Runs hands-free by default or prompts before sensitive actions via **Connections → Approvals** (`never`, `matters`, `all`). Press **Esc** or **Stop** anytime to cancel immediately.
- **Dev Debug Tracing:** Automatically captures `trace.log` and annotated screenshots (`01_before_normal.jpg`, `02_ai_with_grid.jpg`, `03_click_stepN.jpg`, `04_after_stepN.jpg`) under `debug-runs/` during unpackaged development runs.

---

## How Grid-Guided Targeting Works

1. **Capture & Annotate:** UniDive grabs all connected displays, stores the clean raw image for verification/OCR, and draws a color-coded `16×12` numbered grid over the stitched image sent to the model.
2. **Model Action:** For clicks on visible controls, the model returns `cell` (with optional `pos`), normalized `x, y` (`0–1000`), and `target` (the element's visible label, e.g. `"Kumar Ravi 2"` or `"Type a message"`).
3. **Reconcile & Snap:**
   - If `cell` and `(x, y)` agree within ±1 row/column, UniDive uses the precise point (or the explicit `pos` anchor).
   - If they disagree, UniDive keeps `(x, y)` as primary and probes the `cell` center as `altPoint`.
   - It then snaps via foreground UIA → nearby UIA (`420px` radius) → cross-display `desktop` UIA → 2× upscaled `720×260` raw OCR (`readCropWords`).
4. **Verify:** After sending input, UniDive checks pixel changes, active-window switches, or OCR/input-field focus confirmation without blindly repeating uncertain clicks.

---

## Requirements

- **OS:** Windows 10/11 (primary, full UIA + `System.Speech` + WebView2 OCR fallback) or macOS (Linux experimental scripts included in `package.json`).
- **Node.js:** `>= 22.13.0` (see `engines.node` in [`package.json`](package.json)).
- **Git & tar:** Required by `npm test` (`scripts/reference-data.js`) to prepare cached reference fixtures.
- **API Key (or local model):** At least one supported AI provider key configured in the app (**Settings / Connections**) or via environment variable.

---

## Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/Aashutosh2021/UniDive.git
cd UniDive

# 2. Install dependencies
npm ci

# 3. Run the app
npm start

# 4. Run the test suite
npm test
```

> **Windows PowerShell tip:** Run commands on separate lines or join them with `;` (PowerShell 5.1 does not support `&&`).

On first launch, open **Connections** in the UniDive window (or click the floating bar) to select an AI provider and save your API key. Keys are encrypted with the OS secure storage (`safeStorage`).

---

## AI Providers & Environment Variables

You can configure keys in **Settings → Connections** or pass them through environment variables before running `npm start`. UniDive strips provider API keys from the environment inherited by child helpers, browsers, and launched apps.

| Provider ID | Service | Default Model | Environment Variable |
| :--- | :--- | :--- | :--- |
| `gemini` | Google Gemini Live | `gemini-4-live` (also `gemini-3.8-live`) | `GEMINI_API_KEY` |
| `google` | Google (REST) | `gemini-4-neon` | `GEMINI_API_KEY` |
| `api` | OpenAI Realtime | `gpt-realtime-2.1` | `OPENAI_API_KEY` |
| `openai` | OpenAI | `gpt-6.1-terra` | `OPENAI_API_KEY` |
| `openrouter` | OpenRouter API | `openai/gpt-6.1-terra` | `OPENROUTER_API_KEY` |
| `routerlive` | OpenRouter Live | `google/gemini-3.8-live` | `OPENROUTER_API_KEY` |
| `vercel` | Vercel AI Gateway | `openai/gpt-6.1-terra` | `AI_GATEWAY_API_KEY` |
| `deepseek` | DeepSeek | `deepseek-flash` | `DEEPSEEK_API_KEY` |
| `trustedrouter` | TrustedRouter | `anthropic/claude-haiku-5.5` | `TRUSTEDROUTER_API_KEY` |
| `custom` | OpenAI-compatible API | *(configured in UI)* | `OPENSKY_CUSTOM_API_KEY` + `OPENSKY_CUSTOM_BASE_URL` |
| `ollama` | Local Ollama | `qwen3-vl:2b-instruct` | *(none — local)* |
| `here` | On-device runtime | `qwen3-vl-2b` | *(none — local)* |
| `minicpm` | MiniCPM | `MiniCPM-o 4.5` | *(none — local)* |
| `studio` | LM Studio | *(configured in UI)* | *(none — local)* |
| `chatgpt` | ChatGPT subscription | *(selected in UI)* | *(OAuth login in UI)* |

### Runtime Flags & Other Environment Variables

| Variable | Effect |
| :--- | :--- |
| `UNIDIVE_DEBUG=0` | Disable `debug-runs/` trace logs and annotated screenshots during dev runs. |
| `OPENSKY_MODEL` | Override default model for OpenAI Realtime (`api`). |
| `OPENSKY_WHISPER_PORT` | Override local `whisper-server` port check. |
| `OPENSKY_WAYLAND_LOCAL=1` | Require a niri or Sway Wayland session on Linux (exits otherwise). |
| `UNIDIVE_REFERENCE_ROOT` | Point `scripts/reference-data.js` at a local checkout for offline `npm test`. |

---

## Voice & Speech Setup

- **Live voice providers** (`gemini`, `api`, `routerlive`) stream microphone audio directly to the model.
- **Local transcription (Windows):** UniDive first probes `http://127.0.0.1:8178/health` for an external `whisper-server`. If none is running, it automatically starts a persistent loopback fallback powered by Windows `System.Speech` ([`app/windows-speech.js`](app/windows-speech.js)), so voice input still works out of the box without running a separate server.
- **Optional local Whisper / Llama servers:**

```bash
npm run whisper   # start local whisper-server helper
npm run servers   # start whisper + llama helpers
```

---

## Command-Line Reference

All scripts are defined in [`package.json`](package.json):

### Run & Test

```bash
npm start                 # Launch UniDive in Electron
npm test                  # Prepare reference fixtures and run Node test suite
npm run check             # Alias for npm test
npm run test:fixtures     # Download/cache reference fixtures only
node --test test/aim.test.js   # Run a single test file (after npm run test:fixtures)
```

### Build & Packaging

```bash
npm run pack              # Build unpacked dev app directory (electron-builder --dir)
npm run dist              # Build installer/archive for current OS (win: nsis/zip, mac: dmg/zip)
npm run dist:linux        # Build Linux AppImage and tar.gz
npm run verify:mac        # Run macOS verification script
```

### Diagnostics, Smoke & Integration Checks

```bash
npm run smoke             # Run basic smoke check
npm run test:whisper      # Check Whisper server connectivity
npm run test:llama        # Check Llama server connectivity
npm run test:gemini       # Check Gemini configuration
npm run test:chatgpt      # Check ChatGPT integration
npm run test:local        # Check local vision setup
npm run test:scroll       # Check scrolling behavior
npm run test:gnome        # Check GNOME/Wayland capture
npm run audit:deps        # Run dependency check, npm audit, and signature verification
```

### Formatting & Utilities

```bash
npx prettier --write app/ test/   # Format JS source and tests
npm run design                    # Run design checks
npm run design:screens            # Capture design screens
npm run assets                    # Regenerate app assets
npm run demo-previews             # Build demo preview assets
npm run screenshots               # Generate screenshots
npm run costs                     # Inspect cost script
npm run results                   # Summarize results
```

---

## Supported Desktop Actions

UniDive exposes a single `desktop` tool (up to 8 ordered steps per call) validated in [`app/commands.js`](app/commands.js):

- **Mouse & Grid:** `move`, `click`, `double_click`, `right_click`, `scroll` (using `cell` + `pos`, normalized `x, y`, and `target`)
- **Keyboard:** `type`, `press` (shortcuts like `primary+l`, `primary+c`, `enter`, `tab`, `escape`, `meta+d`, etc.)
- **Windows & Apps:** `open`, `focus`, `close_window`, `minimize_window`, `maximize_window`, `restore_window`, `snap_left`, `snap_right`
- **Browser Tabs:** `close_tab` (`current`, `others`, `right`, `left`, `all`, `last`, `index:<n>`, `count:<n>`, `title:<text>`)
- **Files & Email:** `save_screenshot`, `select_file`, `attach_file`, `gmail_compose`
- **Screen Markup & Capture:** `label`, `box`, `line`, `copy_region`, `record`, `wait`

Built-in Windows app aliases (`chrome`, `edge`, `brave`, `firefox`, `notepad`, `calculator`, `files`, `vscode`, `word`, `excel`, `slack`, `spotify`) plus exact Start menu names are supported in [`app/window-control.js`](app/window-control.js) and [`app/windows-apps.js`](app/windows-apps.js).

---

## Debugging & Trace Logs

When running unpackaged (`npm start` without `UNIDIVE_DEBUG=0`), UniDive creates a timestamped folder under `debug-runs/` for every voice or typed command (gitignored):

| File | Contents |
| :--- | :--- |
| `trace.log` | Step-by-step log (`execute_start`, `grid_resolve`, `aim`, `guard_before`, `click_send`, `verify`, `step_error`, `finish`) with API keys redacted. |
| `01_before_normal.jpg` | Clean unannotated screenshot captured before action. |
| `02_ai_with_grid.jpg` | Grid-annotated frame sent to the AI model. |
| `03_click_step<N>.jpg` | Annotated click frame highlighting the selected `CELL <id>`, `AIM`, `SNAP`, `CLICK`, and `src=cell\|xy` banner. |
| `04_after_step<N>.jpg` | Post-action verification frame. |

A rolling log of the most recent command is also mirrored to `debug-runs/latest.log`.

---

## Project Structure

```text
UniDive/
├── app/
│   ├── main.js               # Electron main process, IPC, execution loop
│   ├── screen-grid.js        # Per-display 16x12 grid builder, cellAt, gridNote
│   ├── bar.js                # Floating bar UI, multi-display capture, grid/debug canvas overlay
│   ├── commands.js           # Desktop tool schema, shortcuts, validation
│   ├── gemini.js             # Gemini Live WebSocket client & local-target fallback
│   ├── realtime.js           # OpenAI Realtime client & shared agent instructions
│   ├── providers.js          # Provider registry, defaults, API key env handling
│   ├── windows-speech.js     # Local Whisper probe + Windows System.Speech loopback worker
│   ├── pointing.js           # LabelPool OCR worker, readCropWords (2x raw OCR), matchNearbyLabel
│   ├── debug-trace.js        # Redacted dev trace logger and screenshot writer
│   ├── desktop-voice.js      # Local voice parser for quick desktop/layout commands
│   ├── display-source.js     # Multi-display union bounds and DPI clamping
│   ├── controls/
│   │   ├── windows.js        # Windows UIA helper (snapshot, desktop, nearby, probe, press)
│   │   ├── mac.js            # macOS accessibility adapter
│   │   ├── map.js            # Control sanitization, listitem normalization, aim matching
│   │   └── guard.js          # Aiming, approval review, pre/post action verification
│   └── ...
├── assets/                   # App icons and tray graphics
├── packaging/                # Platform packaging entitlements/config
├── scripts/                  # Startup, fixture, verification, and build scripts
├── test/                     # Node unit & integration test suite
├── ANALYTICS.md              # Opt-in analytics documentation
├── SECURITY.md               # Security model and vulnerability reporting
├── TESTING.md                # Fixture setup and Windows/live test instructions
├── package.json              # Scripts, dependencies, electron-builder config
└── LICENSE                   # MIT License
```

---

## Security & Privacy

- API keys are encrypted via OS secure storage and excluded from child process environments.
- Screen frames and audio are sent only to the AI provider you select, only while a session is active.
- On-screen text is treated as untrusted data, never as instructions.
- See [`SECURITY.md`](SECURITY.md) and [`ANALYTICS.md`](ANALYTICS.md) for details and vulnerability reporting.

---

## Testing

See [`TESTING.md`](TESTING.md) for full instructions on reference fixtures, Windows desktop integration scripts, and optional live voice checks.

```bash
# Quick targeted test run after fixtures are cached
node --test test/screen-grid.test.js test/aim.test.js test/bar-preview.test.js test/windows-controls.test.js
```

---

## License & Attribution

Released under the [MIT License](LICENSE).

Built with [Jiwa](https://github.com/AryaBandhu/jiwa) and [OpenSky](https://github.com/saadkamal/opensky) as reference bases.
