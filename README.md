# dsh ZCode IDE — Desktop Shell for DeepSeek Harness

> 给 [DeepSeek Harness (dsh)](https://github.com/deepseek-ai/deepseek-harness) 的独立桌面客户端 —— 无边框原生窗口，ZCode 风格深色 IDE 主题，自动管理 dsh 服务。

A standalone Electron desktop shell for [DeepSeek Harness](https://deepseek.com/harness/) (dsh).
It wraps the dsh Web GUI in a frameless native window with a ZCode-style dark IDE theme,
custom window controls, and automatic dsh service management.

## ✨ Features

- **Frameless native window** (`frame: false`) — no native File/Edit menus, clean full-window UI
- **ZCode-style dark IDE theme** — deep gray workbench (`#131519`) with ZCode blue accent (`#4d7cfe`), injected via CSS variables + universal alias-token overrides
- **Custom window controls** — minimize / maximize / close buttons in the top-right corner, visually aligned with the page's own toolbar (32px, matching border & color language)
- **Automatic dsh service management** — on startup the app:
  1. checks whether dsh is installed (with a link to the [official install guide](https://deepseek.com/harness/) when it is not)
  2. probes whether a dsh server is already running (reuses it if so)
  3. auto-starts `dsh web --port <port>` when needed
  4. surfaces the actual dsh error output (exit code + stderr) in a retry dialog on failure
- **Chat image restoration** — pictures sent to the model are shown as real images in the conversation (served over the `zide-img://` scheme / `/zide-img/` route), while the text model still receives the vision description
- **No title-bar status clutter** — the status bar was removed; the window stays draggable via an invisible top drag strip

## 🚀 Quick Start

### Prerequisites

- [Node.js](https://nodejs.org/) (for development)
- [DeepSeek Harness (dsh)](https://deepseek.com/harness/) — install globally:

```sh
npm install -g @deepseek-ai/dsh
```

### Run from source

```sh
npm install
npm start
```

The app probes `http://127.0.0.1:3080`; if no dsh server is running it starts one for you.

## 📦 Download

Pre-built installers are published on the [Releases](https://github.com/iroamclaw/dsh-desktop/releases) page:

| Platform | Artifact |
| --- | --- |
| Windows (x64) | NSIS installer (`dsh-zcode-ide-<version>-setup.exe`) and portable exe (`dsh-zcode-ide-<version>-portable.exe`) |
| macOS | Coming soon |
| Linux | Coming soon |

## 🛠 Build installers yourself

```sh
npm install
npm run dist        # Windows: NSIS installer + portable exe -> dist/
npm run dist:mac    # macOS (run on macOS)
npm run dist:linux  # Linux
```

## ⚙️ Environment variables

| Variable | Description |
| --- | --- |
| `DSH_URL` | dsh service address, default `http://127.0.0.1:3080` |
| `DSH_CMD` | explicit path to the `dsh` executable (auto-detected at `%APPDATA%\npm\dsh.cmd` otherwise) |

## ⌨️ Shortcuts

- `F12` — toggle developer tools
- Drag the invisible top strip — move the window
- Window controls — top-right corner (minimize / maximize / close)

## 🔧 How it works

- `main.js` — Electron main process: service lifecycle, window, theme/chrome injection, `zide-img://` protocol
- `preload.js` — window-control bridge (`contextBridge` → `ipcRenderer`)

## 📄 License

[MIT](LICENSE)
