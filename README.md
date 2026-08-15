# dsh Desktop — DeepSeek Harness 桌面客户端

> 给 [DeepSeek Harness (dsh)](https://github.com/deepseek-ai/deepseek-harness) 的独立桌面客户端 —— 无边框原生窗口，深色 IDE 主题，自动管理 dsh 服务。

[English](#english) | [中文](#中文)

---

## 中文

### ✨ 功能特性

- **无边框原生窗口**（`frame: false`）—— 无原生 File/Edit 菜单，全窗口干净界面
- **深色 IDE 主题** —— 深灰工作台（`#131519`）+ 蓝色强调色（`#4d7cfe`），通过 CSS 变量与通用别名 token 覆盖注入
- **自定义窗口控制** —— 右上角最小化 / 最大化 / 关闭按钮，与页面工具栏视觉对齐（32px、同边框与配色语言）
- **自动 dsh 服务管理** —— 启动时：
  1. 检查 dsh 是否安装（未安装时给出[官方安装指南](https://deepseek.com/harness/)链接）
  2. 探测 dsh 服务是否已在运行（已运行则直接复用）
  3. 需要时自动启动 `dsh web --port <端口>`
  4. 启动失败时在重试对话框中展示 dsh 的真实错误输出（退出码 + stderr）
- **聊天图片还原** —— 发给模型的图片在对话中以真实图片显示（通过 `zide-img://` 协议 / `/zide-img/` 路由），文本模型仍收到视觉描述
- **无状态栏干扰** —— 底部状态栏已移除；窗口通过顶部隐形拖拽条保持可拖动

### 🚀 快速开始

#### 前置条件

- [Node.js](https://nodejs.org/)（开发用）
- [DeepSeek Harness (dsh)](https://deepseek.com/harness/) —— 全局安装：

```sh
npm install -g @deepseek-ai/dsh
```

#### 从源码运行

```sh
npm install
npm start
```

应用会探测 `http://127.0.0.1:3080`；如果没有正在运行的 dsh 服务，会自动启动一个。

### 📦 下载

预构建安装包发布在 [Releases](https://github.com/Junkrat9527/dsh-desktop/releases) 页面：

| 平台 | 安装包 |
| --- | --- |
| Windows (x64) | NSIS 安装程序（`dsh-zcode-ide-<版本>-setup.exe`）和便携版（`dsh-zcode-ide-<版本>-portable.exe`） |
| macOS | 即将推出 |
| Linux | 即将推出 |

### 🛠 自行构建安装包

```sh
npm install
npm run dist        # Windows：NSIS 安装包 + 便携版 -> dist/
npm run dist:mac    # macOS（需在 macOS 上运行）
npm run dist:linux  # Linux
```

### ⚙️ 环境变量

| 变量 | 说明 |
| --- | --- |
| `DSH_URL` | dsh 服务地址，默认 `http://127.0.0.1:3080` |
| `DSH_CMD` | dsh 可执行文件的显式路径（否则自动检测 `%APPDATA%\npm\dsh.cmd`） |

### ⌨️ 快捷键

- `F12` — 开发者工具
- 拖动顶部隐形条 — 移动窗口
- 右上角窗口控制 — 最小化 / 最大化 / 关闭

### 🔧 项目结构

- `main.js` — Electron 主进程：服务生命周期、窗口、主题/界面注入、`zide-img://` 协议
- `preload.js` — 窗口控制桥接（`contextBridge` → `ipcRenderer`）

### 📄 许可证

[MIT](LICENSE)

---

## English

### ✨ Features

- **Frameless native window** (`frame: false`) — no native File/Edit menus, clean full-window UI
- **Dark IDE theme** — deep gray workbench (`#131519`) with blue accent (`#4d7cfe`), injected via CSS variables + universal alias-token overrides
- **Custom window controls** — minimize / maximize / close buttons in the top-right corner, visually aligned with the page's own toolbar (32px, matching border & color language)
- **Automatic dsh service management** — on startup the app:
  1. checks whether dsh is installed (with a link to the [official install guide](https://deepseek.com/harness/) when it is not)
  2. probes whether a dsh server is already running (reuses it if so)
  3. auto-starts `dsh web --port <port>` when needed
  4. surfaces the actual dsh error output (exit code + stderr) in a retry dialog on failure
- **Chat image restoration** — pictures sent to the model are shown as real images in the conversation (served over the `zide-img://` scheme / `/zide-img/` route), while the text model still receives the vision description
- **No status-bar clutter** — the status bar was removed; the window stays draggable via an invisible top drag strip

### 🚀 Quick Start

#### Prerequisites

- [Node.js](https://nodejs.org/) (for development)
- [DeepSeek Harness (dsh)](https://deepseek.com/harness/) — install globally:

```sh
npm install -g @deepseek-ai/dsh
```

#### Run from source

```sh
npm install
npm start
```

The app probes `http://127.0.0.1:3080`; if no dsh server is running it starts one for you.

### 📦 Download

Pre-built installers are published on the [Releases](https://github.com/Junkrat9527/dsh-desktop/releases) page:

| Platform | Artifact |
| --- | --- |
| Windows (x64) | NSIS installer (`dsh-zcode-ide-<version>-setup.exe`) and portable exe (`dsh-zcode-ide-<version>-portable.exe`) |
| macOS | Coming soon |
| Linux | Coming soon |

### 🛠 Build installers yourself

```sh
npm install
npm run dist        # Windows: NSIS installer + portable exe -> dist/
npm run dist:mac    # macOS (run on macOS)
npm run dist:linux  # Linux
```

### ⚙️ Environment variables

| Variable | Description |
| --- | --- |
| `DSH_URL` | dsh service address, default `http://127.0.0.1:3080` |
| `DSH_CMD` | explicit path to the `dsh` executable (auto-detected at `%APPDATA%\npm\dsh.cmd` otherwise) |

### ⌨️ Shortcuts

- `F12` — toggle developer tools
- Drag the invisible top strip — move the window
- Window controls — top-right corner (minimize / maximize / close)

### 🔧 How it works

- `main.js` — Electron main process: service lifecycle, window, theme/chrome injection, `zide-img://` protocol
- `preload.js` — window-control bridge (`contextBridge` → `ipcRenderer`)

### 📄 License

[MIT](LICENSE)
