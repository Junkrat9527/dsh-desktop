// dsh-desktop — standalone Electron shell for DeepSeek Harness (dsh)
// Frameless native window, custom title bar + status bar, ZCode-style dark
// IDE theme. No native File/Edit menus.
'use strict'

const { app, BrowserWindow, Menu, Tray, Notification, shell, dialog, ipcMain, protocol } = require('electron')
const { spawn } = require('node:child_process')
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')

const DSH_URL = process.env.DSH_URL || 'http://127.0.0.1:3080'

// Attachment store: DSH_HOME/attachments/v1/objects/<first-two>/<sha256>
const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '', '.dsh')
const ATTACH_ROOT = path.join(DSH_HOME, 'attachments', 'v1', 'objects')

// Custom scheme: serves attachment bytes to the injected chat-restoration script.
protocol.registerSchemesAsPrivileged([
  { scheme: 'zide-img', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])

// Sniff image type from magic bytes.
function sniffImageType(buf) {
  if (!buf || buf.length < 12) return 'application/octet-stream'
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif'
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp'
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  return 'application/octet-stream'
}
const APP_TITLE = 'dsh — ZCode IDE'

// ---- boot diagnostics -----------------------------------------------------
// Logs/shots go to the Electron userData dir (writable even when the app is
// packaged; __dirname inside app.asar is read-only).
const BOOT_LOG = path.join(app.getPath('userData'), 'dsh-desktop.log')
// The parent shell may close our stdout pipe (e.g. the launcher job exited);
// a raw write then throws EPIPE. Swallow stream errors so the app never
// crash-loops, and never let console output escape the log() try/catch.
process.stdout.on('error', () => {})
process.stderr.on('error', () => {})
function log(...args) {
  const line = new Date().toISOString() + ' ' + args.join(' ') + '\n'
  try { fs.appendFileSync(BOOT_LOG, line, 'utf8') } catch {}
  try { process.stdout.write('[dsh-desktop] ' + line) } catch {}
}
// Handlers write to the file directly (never console) so an EPIPE or any
// other console failure cannot re-enter this handler.
process.on('uncaughtException', (err) => {
  const line = new Date().toISOString() + ' UNCAUGHT: ' + (err && err.stack || err) + '\n'
  try { fs.appendFileSync(BOOT_LOG, line, 'utf8') } catch {}
})
process.on('unhandledRejection', (reason) => {
  const line = new Date().toISOString() + ' UNHANDLED REJECTION: ' + (reason && reason.stack || reason) + '\n'
  try { fs.appendFileSync(BOOT_LOG, line, 'utf8') } catch {}
})

// ---- dsh server lifecycle -------------------------------------------------
const DSH_INSTALL_URL = 'https://deepseek.com/harness/'
const DSH_GITHUB_URL = 'https://github.com/deepseek-ai/deepseek-harness'

function checkServer(url, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now()
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume()
        resolve(true)
      })
      req.setTimeout(2000, () => req.destroy())
      req.on('error', () => {
        if (Date.now() - started > timeoutMs) return resolve(false)
        setTimeout(attempt, 600)
      })
    }
    attempt()
  })
}

// Port from DSH_URL so the spawned dsh binds exactly where we probe.
function dshPort() {
  try {
    const port = new URL(DSH_URL).port
    return port || '3080'
  } catch (e) { return '3080' }
}

// Locate the dsh command. Returns the resolved command string, or null when
// dsh is not installed anywhere we look.
function findDshCommand() {
  if (process.env.DSH_CMD && fs.existsSync(process.env.DSH_CMD)) return process.env.DSH_CMD
  const candidates = []
  if (process.platform === 'win32') {
    const npmDir = process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : ''
    if (npmDir) candidates.push(path.join(npmDir, 'dsh.cmd'))
  }
  const pathDirs = (process.env.PATH || '').split(path.delimiter)
  for (const dir of pathDirs) {
    if (!dir) continue
    const names = process.platform === 'win32'
      ? ['dsh.cmd', 'dsh.exe', 'dsh.ps1']
      : ['dsh']
    for (const n of names) {
      const p = path.join(dir, n)
      if (fs.existsSync(p)) candidates.push(p)
    }
  }
  for (const c of candidates) if (fs.existsSync(c)) return c
  return null
}

let dshChild = null

// Make sure the dsh web server is reachable. Results:
//   { started, ok, reason?, error?, detail? }
//   reason: 'not-installed' | 'spawn-error' | 'exited' | 'timeout'
async function ensureServer() {
  if (await checkServer(DSH_URL, 3000)) return { started: false, ok: true }

  const command = findDshCommand()
  if (!command) {
    return {
      started: false, ok: false, reason: 'not-installed',
      error: '未检测到 dsh（DeepSeek Harness）',
      detail: '本应用依赖 dsh 提供本地服务。\n\n安装命令：\n  npm install -g @deepseek-ai/dsh\n\n官方安装教程：\n' + DSH_INSTALL_URL,
    }
  }

  log('spawning dsh:', command, 'web --port', dshPort())
  const child = spawn(command, ['web', '--port', dshPort()], {
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  dshChild = child

  let stderrBuf = ''
  child.stdout.on('data', (d) => { try { process.stdout.write('[dsh] ' + d) } catch (e) {} })
  child.stderr.on('data', (d) => {
    stderrBuf = (stderrBuf + d).slice(-4000)
    try { process.stderr.write('[dsh] ' + d) } catch (e) {}
  })

  const spawnFailed = new Promise((resolve) => child.once('error', (err) => resolve({ spawnErr: err })))
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ exited: code, signal })))

  const outcome = await Promise.race([
    checkServer(DSH_URL, 60000).then((ok) => ({ ok })),
    spawnFailed,
    exited,
  ])

  if (outcome.spawnErr) {
    return {
      started: false, ok: false, reason: 'spawn-error',
      error: '无法启动 dsh 进程：' + (outcome.spawnErr.message || outcome.spawnErr),
      detail: '请确认已全局安装 @deepseek-ai/dsh，或设置 DSH_CMD 环境变量指向 dsh 命令。\n\n官方安装教程：\n' + DSH_INSTALL_URL,
    }
  }
  if (outcome.exited !== undefined) {
    return {
      started: false, ok: false, reason: 'exited',
      error: 'dsh 启动后立即退出（退出码 ' + outcome.exited + '）',
      detail: (stderrBuf.trim() ? 'dsh 输出：\n' + stderrBuf.trim() + '\n\n' : '') + '官方安装教程：\n' + DSH_INSTALL_URL,
    }
  }
  if (!outcome.ok) {
    return {
      started: false, ok: false, reason: 'timeout',
      error: 'dsh 启动超时（60 秒内未就绪）',
      detail: (stderrBuf.trim() ? 'dsh 输出：\n' + stderrBuf.trim() + '\n\n' : '') + '请检查 ' + DSH_URL + ' 是否被其他程序占用，或查看官方文档：\n' + DSH_INSTALL_URL,
    }
  }
  return { started: true, ok: true }
}

// Show the failure dialog and let the user retry / open the official docs.
// Returns true when the server is ready, false to quit, or 'retry'.
async function bootServer() {
  const r = await ensureServer()
  log('ensureServer ->', JSON.stringify({ started: r.started, ok: r.ok, reason: r.reason || '-' }))
  if (r.ok) {
    if (r.started) log('dsh server started')
    else log('reusing existing dsh server at', DSH_URL)
    return true
  }

  if (r.reason === 'not-installed') {
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: 'dsh 未安装',
      message: '未检测到 dsh（DeepSeek Harness）',
      detail: r.detail,
      buttons: ['打开安装教程', '退出'],
      defaultId: 0,
      noLink: true,
    })
    if (response === 0) shell.openExternal(DSH_INSTALL_URL)
    return false
  }

  const { response } = await dialog.showMessageBox({
    type: 'error',
    title: 'dsh 启动失败',
    message: r.error || 'dsh 启动失败',
    detail: (r.detail || '') + '\n\n你可以重试，或打开官方安装教程。',
    buttons: ['重试', '打开安装教程', '退出'],
    defaultId: 0,
    noLink: true,
  })
  if (response === 0) return 'retry'
  if (response === 1) shell.openExternal(DSH_INSTALL_URL)
  return false
}

// ---- ZCode theme + chrome injection ---------------------------------------
// Theme: intentionally NO overrides — the app renders exactly like the web
// version (dsh default dark theme). Only window chrome is injected below.

const CHROME_CSS = `
  html, body { background-color: #131519 !important; }
  ::-webkit-scrollbar { width: 10px; height: 10px; }
  ::-webkit-scrollbar-thumb { background: #2b2f37; border-radius: 5px; border: 2px solid transparent; background-clip: content-box; }
  ::-webkit-scrollbar-thumb:hover { background: #3a3f4a; background-clip: content-box; }
  ::-webkit-scrollbar-track { background: transparent; }

  /* slim invisible drag strip at the very top so the frameless window is
     still movable without any visible status bar */
  #zide-dragbar {
    position: fixed; left: 0; top: 0; width: 100%; height: 22px;
    z-index: 2147482999; -webkit-app-region: drag; user-select: none;
  }
  /* top-right window controls; 32px buttons vertically aligned with the
     page's Session log pill (same height, same border/radius language) and
     anchored flush to the window's right edge. Room is reserved by nudging
     Session log left, so they never overlap it. */
  #zide-wincontrols { -webkit-app-region: no-drag; }
  [class*="sessionLogButton"] { margin-right: 88px !important; }
  #zide-wincontrols .winbtn {
    width: 32px; height: 32px; border: 0.8px solid var(--zide-winbtn-border, rgb(58, 63, 74)); background: transparent;
    color: var(--zide-winbtn-fg, #e7e9ee); border-radius: 8px;
    display: flex; align-items: center; justify-content: center; cursor: pointer;
    transition: background .12s ease, color .12s ease, border-color .12s ease;
  }
  #zide-wincontrols .winbtn:hover { background: var(--zide-winbtn-hover, rgba(58, 63, 74, 0.35)); color: var(--zide-winbtn-fg-hover, #fff); border-color: var(--zide-winbtn-border-hover, rgb(74, 80, 96)); }
  #zide-wincontrols .winbtn.close:hover { background: #e81123; color: #fff; border-color: #e81123; }
  @keyframes zide-blink { to { visibility: hidden; } }
`

function injectChrome(win) {
  const svgMin = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><line x1="2" y1="8" x2="14" y2="8"/></svg>'
  const svgMax = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/></svg>'
  const svgRestore = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M5.5 5 V3.5 a1.5 1.5 0 0 1 1.5-1.5 h5.5 a1.5 1.5 0 0 1 1.5 1.5 V9 a1.5 1.5 0 0 1-1.5 1.5 H10.5"/></svg>'
  const svgClose = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><line x1="3.5" y1="3.5" x2="12.5" y2="12.5"/><line x1="12.5" y1="3.5" x2="3.5" y2="12.5"/></svg>'

  const script = `
    (() => {
      const root = document.documentElement;
      const body = document.body;
      if (body) {
        /* window-control colors follow the page theme: dark page -> light
           icons, light page -> dark icons (keeps them visible in both) */
        const adaptWinbtns = () => {
          let lum = 255;
          try {
            // dsh's body bg may differ from the visible frame bg; walk up from
            // a real point to find the first opaque background.
            let el = document.elementFromPoint(Math.floor(window.innerWidth / 2), 80);
            let bg = '';
            while (el) {
              bg = getComputedStyle(el).backgroundColor;
              if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') break;
              bg = '';
              el = el.parentElement;
            }
            const m = bg ? bg.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/) : null;
            if (m) lum = (+m[1] * 299 + +m[2] * 587 + +m[3] * 114) / 1000;
          } catch (e) {}
          const dark = lum < 128;
          root.style.setProperty('--zide-winbtn-fg', dark ? '#e7e9ee' : '#3f4753');
          root.style.setProperty('--zide-winbtn-border', dark ? 'rgb(58, 63, 74)' : '#c9cdd6');
          root.style.setProperty('--zide-winbtn-hover', dark ? 'rgba(58, 63, 74, 0.35)' : 'rgba(0, 0, 0, 0.08)');
          root.style.setProperty('--zide-winbtn-fg-hover', dark ? '#fff' : '#1a1d22');
          root.style.setProperty('--zide-winbtn-border-hover', dark ? 'rgb(74, 80, 96)' : '#aeb4c0');
        };
        adaptWinbtns();
        setInterval(adaptWinbtns, 2000);
        /* invisible drag strip so the frameless window stays movable */
        if (!document.getElementById('zide-dragbar')) {
          const drag = document.createElement('div');
          drag.id = 'zide-dragbar';
          document.body.appendChild(drag);
        }
      }
      if (!document.getElementById('zide-skin')) {
        const style = document.createElement('style');
        style.id = 'zide-skin';
        style.textContent = ${JSON.stringify(CHROME_CSS)};
        document.head.appendChild(style);
      }

      const MIN = ${JSON.stringify(svgMin)};
      const MAX = ${JSON.stringify(svgMax)};
      const RESTORE = ${JSON.stringify(svgRestore)};
      const CLOSE = ${JSON.stringify(svgClose)};

      /* window controls — top-right corner, flush against the window's right
         edge. Not tied to Session log, so they never overlap it. */
      if (!document.getElementById('zide-wincontrols')) {
        const wc = document.createElement('div');
        wc.id = 'zide-wincontrols';
        wc.innerHTML =
          '<button class="winbtn" data-act="min" title="最小化">' + MIN + '</button>' +
          '<button class="winbtn" data-act="max" title="最大化">' + MAX + '</button>' +
          '<button class="winbtn close" data-act="close" title="关闭">' + CLOSE + '</button>';
        wc.style.cssText = 'position:fixed;z-index:2147483000;display:flex;gap:4px;align-items:center;top:12px;right:8px;';
        document.body.appendChild(wc);
        const wcBtn = (act) => wc.querySelector('[data-act="' + act + '"]');
        wcBtn('min').addEventListener('click', () => window.zide && window.zide.minimize());
        wcBtn('max').addEventListener('click', () => window.zide && window.zide.toggleMaximize());
        wcBtn('close').addEventListener('click', () => window.zide && window.zide.close());
        if (window.zide && window.zide.onMaximizeChange) {
          window.zide.onMaximizeChange((max) => {
            wcBtn('max').innerHTML = max ? RESTORE : MAX;
            wcBtn('max').title = max ? '还原' : '最大化';
          });
        }
        /* keep the group flush at the top-right. Vertical position follows
           the Session log pill (same top edge, same 32px height) so the two
           always sit on one line; falls back to 12px when no pill is present.
           (Room is reserved by the [class*=sessionLogButton] CSS margin.) */
        const anchor = () => {
          wc.style.right = '8px';
          wc.style.left = 'auto';
          var top = 12;
          try {
            var allB = document.querySelectorAll('button');
            for (var i = 0; i < allB.length; i++) {
              var c = String(allB[i].className || '');
              if (c.indexOf('sessionLogButton') !== -1) {
                var r = allB[i].getBoundingClientRect();
                if (r.top > -1 && r.width > 0) top = Math.round(r.top);
                break;
              }
            }
          } catch (e) {}
          wc.style.top = top + 'px';
        };
        anchor();
        window.addEventListener('resize', anchor);
        setInterval(anchor, 2000);
        /* diagnostic: report window-control button layout (once) */
        setTimeout(function () {
          try {
            var btns = wc.querySelectorAll('.winbtn');
            var info = [];
            for (var i = 0; i < btns.length; i++) {
              var b = btns[i];
              var r2 = b.getBoundingClientRect();
              info.push('[data-act=' + b.getAttribute('data-act') + '] x=' +
                Math.round(r2.left) + ' y=' + Math.round(r2.top) +
                ' w=' + Math.round(r2.width) + ' h=' + Math.round(r2.height));
            }
            /* also report the Session log button rect to check for overlap */
            var slog = null;
            var allBtns = document.querySelectorAll('button');
            for (var si = 0; si < allBtns.length; si++) {
              var c = String(allBtns[si].className || '');
              if ((allBtns[si].textContent || '').indexOf('Session log') !== -1 || c.indexOf('sessionLogButton') !== -1) { slog = allBtns[si]; break; }
            }
            var slogInfo = 'slog=none';
            if (slog) {
              var sr = slog.getBoundingClientRect();
              var cs = getComputedStyle(slog);
              slogInfo = 'slog x=' + Math.round(sr.left) + '..' + Math.round(sr.right) + ' y=' + Math.round(sr.top) + '..' + Math.round(sr.bottom) +
                ' cls=' + (slog.className || '').toString().slice(0, 60) +
                ' style=' + ['height', 'minHeight', 'borderRadius', 'background', 'backgroundColor', 'color', 'fontSize', 'padding', 'paddingLeft', 'paddingRight', 'border', 'gap'].map(function (k) { return k + ':' + (cs[k] || '').slice(0, 30); }).join(' ');
            }
            if (window.zide && window.zide.diag) window.zide.diag('WINCTRLS: ' + info.join(' | ') + ' | innerW=' + window.innerWidth + ' | ' + slogInfo);
            else console.log('WINCTRLS: ' + info.join(' | '));
          } catch (e) {}
        }, 300);
        /* delayed re-check after the chat UI settles */
        setTimeout(function () {
          try {
            var slog2 = null;
            var btn2 = document.querySelectorAll('button');
            for (var si2 = 0; si2 < btn2.length; si2++) {
              var c2 = String(btn2[si2].className || '');
              if (c2.indexOf('sessionLogButton') !== -1) { slog2 = btn2[si2]; break; }
            }
            var msg = 'SLOG-delayed';
            if (slog2) {
              var sr2 = slog2.getBoundingClientRect();
              msg = 'SLOG x=' + Math.round(sr2.left) + '..' + Math.round(sr2.right) + ' y=' + Math.round(sr2.top) + '..' + Math.round(sr2.bottom) + ' innerW=' + window.innerWidth;
            }
            if (window.zide && window.zide.diag) window.zide.diag(msg); else console.log(msg);
          } catch (e) {}
        }, 2500);
      }

      /* ---- chat image restoration -----------------------------------
         The vision bridge leaves '[用户发送的图片: <sha256>] <description>'
         in the durable message (the model needs the description; the UI
         should show the original image instead). Replace those bubbles
         with the real image served over zide-img://. */
      var MARKER_RE = /\\[用户发送的图片: ([0-9a-f]{64})\\]/;
      function restoreBubbles() {
        var all = document.querySelectorAll('body *');
        for (var i = 0; i < all.length; i++) {
          var el = all[i];
          if (el.children.length !== 0) continue;
          if (el.getAttribute && el.getAttribute('data-zide-done')) continue;
          var t = el.textContent || '';
          if (t.length === 0) continue;
          var m = t.match(MARKER_RE);
          if (!m) continue;
          var node = el;
          // climb to the markdown content container when present (holds all
          // paragraphs of the description, so nothing of it stays visible)
          while (node.parentElement && /^_markdown/.test(String(node.parentElement.className || ''))) {
            node = node.parentElement;
          }
          // fallback: climb while the parent contains nothing but this text
          if (node === el) {
            var leafText = t.trim();
            while (node.parentElement && (node.parentElement.textContent || '').trim() === leafText) {
              node = node.parentElement;
            }
          }
          if (node.getAttribute && node.getAttribute('data-zide-done')) continue;
          node.setAttribute('data-zide-done', '1');
          node.innerHTML = '';
          var img = document.createElement('img');
          img.src = 'zide-img://img/' + m[1];
          img.style.maxWidth = 'min(420px, 100%)';
          img.style.maxHeight = '420px';
          img.style.borderRadius = '8px';
          img.style.display = 'block';
          img.alt = '用户发送的图片';
          node.appendChild(img);
        }
      }
      try {
        new MutationObserver(restoreBubbles).observe(document.body, { childList: true, subtree: true });
        restoreBubbles();
      } catch (e) { if (window.zide && window.zide.diag) window.zide.diag('observer setup failed: ' + (e && e.message)); }

      /* ---- text-model image bridge ------------------------------------
         Optional capability driven by the host zide-img plugin: when the
         composer sends draft images and the host bridge is available
         (GET /zide-img/bridge-config answers), the images are stored and
         described, then replaced by the marker text so pure-text models can
         receive them. Without the plugin (config 404) this script never
         intercepts anything and dsh's native behavior (and its own error
         messages) stays untouched. The same guard flag is used by the
         plugin-injected copy, so only one copy ever runs. */
      (function bridgeTap() {
        if (window.__zideBridgeInstalled) return;
        window.__zideBridgeInstalled = 1;
        var PREFIX = '[用户发送的图片: ';
        var cfg = null;
        var skipNext = false;
        var bridging = false;
        function findTextarea() {
          var els = document.querySelectorAll('textarea');
          for (var i = 0; i < els.length; i++) {
            var r = els[i].getBoundingClientRect();
            if (r.width > 100 && r.bottom > window.innerHeight * 0.6) return els[i];
          }
          return null;
        }
        function isSendButton(el) {
          if (!el || el.nodeType !== 1) return false;
          var b = el.closest ? el.closest('button') : null;
          if (!b) return false;
          var label = (b.getAttribute('aria-label') || '').trim();
          return label.indexOf('发送') !== -1 || label.indexOf('Send') !== -1;
        }
        function diag(msg) {
          try {
            if (window.zide && window.zide.diag) window.zide.diag('BRIDGE: ' + msg);
            else console.log('BRIDGE: ' + msg);
          } catch (e) {}
        }
        function findDraftImages() {
          var ta = findTextarea();
          if (!ta) return null;
          var r = ta.getBoundingClientRect();
          var out = [];
          var all = document.querySelectorAll('img[src^="blob:"], img[src^="data:image/"]');
          for (var i = 0; i < all.length; i++) {
            var img = all[i];
            var ir = img.getBoundingClientRect();
            if (ir.width < 30 || ir.height < 30) continue;
            if (ir.bottom > r.top + 2) continue;
            if (ir.top < r.top - 500) continue;
            var p = img.parentElement;
            while (p && p !== document.body) {
              var b = p.querySelector('button');
              if (b) { out.push({ img: img, del: b }); break; }
              p = p.parentElement;
            }
          }
          return out.length ? out : null;
        }
        function blobToBase64(blob) {
          return new Promise(function (resolve, reject) {
            var fr = new FileReader();
            fr.onload = function () { resolve(String(fr.result)); };
            fr.onerror = reject;
            fr.readAsDataURL(blob);
          });
        }
        function sha256hex(buf) {
          return crypto.subtle.digest('SHA-256', buf).then(function (h) {
            return Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
          });
        }
        function postJson(url, body) {
          return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
            .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('http ' + r.status)); });
        }
        function currentModel() {
          var btns = document.querySelectorAll('button[aria-label]');
          for (var i = 0; i < btns.length; i++) {
            var l = btns[i].getAttribute('aria-label') || '';
            var m = /当前([^，,]+)/.exec(l);
            if (m) return m[1];
          }
          return '';
        }
        function inBypass(model) {
          if (!cfg || !cfg.bypassModels || !cfg.bypassModels.length) return false;
          for (var i = 0; i < cfg.bypassModels.length; i++) {
            if (model.indexOf(cfg.bypassModels[i]) !== -1) return true;
          }
          return false;
        }
        function setTextarea(ta, text) {
          if (!ta) return;
          var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, text);
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
        function clickSend() {
          var btns = document.querySelectorAll('button');
          for (var i = 0; i < btns.length; i++) {
            if (isSendButton(btns[i])) { btns[i].click(); return; }
          }
        }
        function handleSend(e) {
          if (bridging || !cfg || cfg.enabled === false) {
            diag('skip: bridging=' + bridging + ' cfg=' + (cfg ? 'yes' : 'no') + ' enabled=' + (cfg && cfg.enabled));
            return;
          }
          if (skipNext) { skipNext = false; return; }
          var drafts = findDraftImages();
          if (!drafts) { diag('no draft images'); return; }
          diag('intercept, ' + drafts.length + ' draft image(s), model=' + currentModel());
          if (inBypass(currentModel())) { diag('model in bypass, native send'); return; }
          e.preventDefault();
          e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
          bridging = true;
          var ta = findTextarea();
          var baseText = ta ? ta.value : '';
          var jobs = drafts.map(function (d) {
            return fetch(d.img.src).then(function (r) { return r.blob(); }).then(function (blob) {
              return Promise.all([blobToBase64(blob), sha256hex(blob.arrayBuffer())]).then(function (pair) {
                var b64 = pair[0], sha = pair[1];
                return postJson('/zide-img/put', { image: b64 })
                  .then(function (put) {
                    if (!put || !put.sha256) throw new Error('put failed');
                    return postJson('/zide-img/describe', { image: b64 })
                      .then(function (desc) {
                        var text = desc && desc.description ? desc.description : '（图片描述生成失败）';
                        return { sha: put.sha256, text: text, img: d.img };
                      });
                  })
                  .catch(function () { return { err: true, img: d.img }; });
              });
            }).catch(function () { return { err: true, img: d.img }; });
          });
          Promise.all(jobs).then(function (results) {
            bridging = false;
            var anyPutFailed = false;
            var texts = [];
            for (var i = 0; i < results.length; i++) {
              if (results[i].err) { anyPutFailed = true; break; }
              texts.push(PREFIX + results[i].sha + '] ' + results[i].text);
            }
            if (anyPutFailed) {
              diag('put failed, releasing native send');
              skipNext = true;
              clickSend();
              return;
            }
            for (var j = 0; j < results.length; j++) {
              var p = results[j].img.parentElement;
              while (p && p !== document.body) {
                var b = p.querySelector('button');
                if (b) { try { b.click(); } catch (e2) {} break; }
                p = p.parentElement;
              }
            }
            var newText = texts.join('\\n\\n');
            setTextarea(ta, baseText ? baseText + '\\n\\n' + newText : newText);
            diag('bridged, resending (' + texts.length + ' image(s))');
            skipNext = true;
            setTimeout(clickSend, 120);
          });
        }
        document.addEventListener('click', function (e) { if (isSendButton(e.target)) handleSend(e); }, true);
        document.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
          var ta = findTextarea();
          if (!ta || document.activeElement !== ta) return;
          handleSend(e);
        }, true);
        fetch('/zide-img/bridge-config').then(function (r) { return r.ok ? r.json() : null; })
          .then(function (c) { cfg = c; diag('config loaded: ' + (c ? JSON.stringify(c) : 'null')); })
          .catch(function () { cfg = null; diag('config load failed'); });
      })();

      /* ---- self test (protocol + bubble replacement) ---- */
      (function selfTest() {
        var say = function (s) {
          if (window.zide && window.zide.diag) window.zide.diag('SELFTEST: ' + s);
          else console.log('SELFTEST: ' + s);
        };
        setTimeout(function () {
          var known = '7478507383a82ae8e1d82aef810cd175331ea0803ba94917103dee979e273943';
          // 1) protocol test: keep the img in the DOM until the load settles
          var t = document.createElement('img');
          t.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
          t.onload = function () { say('protocol-ok w=' + t.naturalWidth + ' h=' + t.naturalHeight); t.remove(); };
          t.onerror = function () { say('protocol-FAIL'); t.remove(); };
          t.src = 'zide-img://img/' + known;
          document.body.appendChild(t);
          // 2) bubble replacement test: mimic the real markdown container
          //    (multi-paragraph description) — the WHOLE container must go
          var wrap = document.createElement('div');
          wrap.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
          var md = document.createElement('div');
          md.className = '_markdown_test';
          var p1 = document.createElement('p');
          p1.textContent = '[用户发送的图片: ' + known + '] 第一段描述';
          var p2 = document.createElement('p');
          p2.textContent = '第二段描述，必须一起被隐藏';
          md.appendChild(p1); md.appendChild(p2);
          wrap.appendChild(md);
          document.body.appendChild(wrap);
          restoreBubbles();
          setTimeout(function () {
            var img = md.querySelector('img');
            if (img && md.querySelectorAll('p').length === 0) { say('bubble-ok md-replaced src=' + img.src); setTimeout(function () { wrap.remove(); }, 800); }
            else { say('bubble-FAIL md=' + md.innerHTML.slice(0, 120)); wrap.remove(); }
          }, 300);
        }, 2500);
      })();
    })();
  `
  win.webContents.executeJavaScript(script).catch((err) => {
    log('chrome injection failed:', err && err.message || err)
  })
}

// ---- app lifecycle ---------------------------------------------------------
const gotLock = app.requestSingleInstanceLock()
log('start, lock =', gotLock)
if (!gotLock) {
  app.quit()
} else {
  let mainWindow = null
  let tray = null
  let isQuitting = false
  let trayHintShown = false

  // Close-behavior preference: what the close button does, remembered across
  // sessions when the user checks "记住我的选择".
  const CLOSE_PREF_FILE = () => path.join(app.getPath('userData'), 'close-preference.json')
  function readClosePreference() {
    try { return JSON.parse(fs.readFileSync(CLOSE_PREF_FILE(), 'utf8')) } catch (e) { return null }
  }
  function writeClosePreference(pref) {
    try { fs.writeFileSync(CLOSE_PREF_FILE(), JSON.stringify(pref)) } catch (e) { log('pref write failed:', e && e.message || e) }
  }
  function clearClosePreference() {
    try { fs.unlinkSync(CLOSE_PREF_FILE()) } catch (e) {}
  }

  // Stop the local dsh server: the child this app spawned, or (when dsh runs
  // externally) whatever process listens on DSH_URL.
  function stopDshServer() {
    return new Promise((resolve) => {
      if (dshChild && !dshChild.killed) {
        const child = dshChild
        dshChild = null
        child.once('exit', () => resolve())
        try { child.kill() } catch (e) {}
        setTimeout(resolve, 1500)
        return
      }
      try {
        const { execSync } = require('node:child_process')
        const port = new URL(DSH_URL).port || '3080'
        const out = execSync('netstat -ano -p tcp', { encoding: 'utf8', windowsHide: true })
        const pids = new Set()
        for (const line of out.split(/\r?\n/)) {
          const m = /LISTENING/.test(line) ? new RegExp(':' + port + '\\s+\\S+\\s+LISTENING\\s+(\\d+)').exec(line) : null
          if (m) pids.add(m[1])
        }
        for (const pid of pids) {
          if (String(pid) === String(process.pid)) continue
          try { process.kill(Number(pid)) } catch (e) {}
        }
        log('stopDshServer: external pids killed:', JSON.stringify([...pids]))
        setTimeout(resolve, 1200)
      } catch (e) {
        log('stopDshServer error:', e && e.message || e)
        resolve()
      }
    })
  }

  // Tray menu: restart the local dsh service (kill listener, boot again, reload
  // the window so the freshly injected host-plugin scripts take effect).
  async function restartDshServer() {
    log('tray: restarting dsh server')
    await stopDshServer()
    await new Promise((r) => setTimeout(r, 1200))
    const result = await bootServer()
    if (result === true) {
      log('tray: dsh restarted, reloading window')
      try { mainWindow.webContents.reload() } catch (e) {}
      try { showMainWindow() } catch (e) {}
    } else {
      dialog.showErrorBox('dsh 服务重启失败', '后台 dsh 服务未能启动。\n\n' + DSH_INSTALL_URL)
    }
  }

  async function applyCloseAction(action, killDsh) {
    if (action === 'minimize') {
      try { mainWindow.hide() } catch (e) {}
      log('closed to tray')
      if (!trayHintShown) {
        trayHintShown = true
        try {
          new Notification({ title: 'dsh ZCode IDE', body: '已最小化到系统托盘。点击托盘鲸鱼图标可恢复窗口。' }).show()
        } catch (e) { log('tray hint notification failed:', e && e.message || e) }
      }
      return
    }
    log('quit requested, killDsh=' + killDsh)
    isQuitting = true
    if (killDsh) {
      await stopDshServer()
    } else {
      // keep the local dsh service running after we exit
      dshChild = null
    }
    app.quit()
  }

  // The close-button flow: ask (unless a default was remembered), then act.
  async function handleCloseRequest() {
    const pref = readClosePreference()
    if (pref && pref.remember) {
      log('close: using remembered preference', JSON.stringify(pref))
      applyCloseAction(pref.action === 'quit' ? 'quit' : 'minimize', !!pref.killDsh)
      return
    }
    let win = mainWindow
    const result = await dialog.showMessageBox(win, {
      type: 'question',
      title: '关闭 dsh ZCode IDE',
      message: '关闭窗口后的行为？',
      detail: '最小化到托盘：应用与后台 dsh 服务继续运行，可从托盘鲸鱼图标恢复。\n退出：关闭应用；可选择是否同时关闭后台 dsh 服务。',
      buttons: ['最小化到托盘', '退出（保留后台 dsh 服务）', '退出并关闭后台 dsh 服务'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      checkboxLabel: '记住我的选择，下次关闭时直接执行',
    })
    const remember = !!result.checkboxChecked
    if (result.response === 1 || result.response === 2) {
      const killDsh = result.response === 2
      if (remember) writeClosePreference({ action: 'quit', killDsh, remember: true })
      applyCloseAction('quit', killDsh)
    } else {
      if (remember) writeClosePreference({ action: 'minimize', killDsh: false, remember: true })
      applyCloseAction('minimize', false)
    }
  }

  const showMainWindow = () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }

  const createTray = () => {
    try {
      tray = new Tray(path.join(__dirname, 'build', 'icon.png'))
      tray.setToolTip('dsh ZCode IDE')
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: '显示主窗口', click: showMainWindow },
        { label: '重启后台 dsh 服务', click: () => restartDshServer() },
        { label: '关闭行为设置…', click: () => {
            clearClosePreference()
            log('close preference cleared')
            dialog.showMessageBox({
              type: 'info',
              title: '关闭行为',
              message: '已恢复询问。下次点击关闭按钮时会再次弹出选择。',
            })
          } },
        { type: 'separator' },
        { label: '退出 dsh ZCode IDE', click: () => { isQuitting = true; app.quit() } },
      ]))
      tray.on('click', showMainWindow)
      tray.on('double-click', showMainWindow)
      log('tray created')
    } catch (e) {
      log('tray failed:', e && e.message || e)
    }
  }

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    log('ready')
    app.setName('dsh ZCode IDE')

    // No native menus — the app is a clean frameless window.
    Menu.setApplicationMenu(null)

    // Make sure the dsh web server is up (check → auto-start → report errors),
    // with a bounded retry loop through the dialog.
    let serverReady = false
    for (let attempt = 0; attempt < 5; attempt++) {
      const result = await bootServer()
      if (result === true) { serverReady = true; break }
      if (result === false) break
      log('user chose retry (attempt ' + (attempt + 1) + ')')
    }
    if (!serverReady) {
      log('dsh server not ready; quitting')
      app.quit()
      return
    }

    mainWindow = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 960,
      minHeight: 600,
      backgroundColor: '#131519',
      title: APP_TITLE,
      icon: path.join(__dirname, 'build', 'icon.png'), // taskbar icon (dev mode; packaged builds embed it in the exe)
      show: false,
      frame: false, // frameless: custom title bar injected into the page
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    log('window created')

    // Forward renderer console messages to the boot log (diagnostics).
    mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      log('RENDERER[' + level + ']', String(message).slice(0, 400), 'at', line, sourceId)
    })

    // Serve attachment bytes over zide-img://img/<sha256> for the injected
    // chat-restoration script (shows the original image in place of the
    // "[用户发送的图片: <id>]" text the vision bridge leaves in the log).
    protocol.handle('zide-img', async (request) => {
      try {
        const url = new URL(request.url)
        const id = (url.pathname || '').replace(/^\//, '').trim()
        if (!/^[0-9a-f]{64}$/i.test(id)) return new Response('bad id', { status: 400 })
        const file = path.join(ATTACH_ROOT, id.slice(0, 2), id)
        const data = await fs.promises.readFile(file)
        return new Response(data, {
          status: 200,
          headers: { 'Content-Type': sniffImageType(data), 'Cache-Control': 'no-store' },
        })
      } catch (err) {
        log('zide-img error:', err && err.message || err)
        return new Response('not found', { status: 404 })
      }
    })

    // window-control IPC
    ipcMain.on('zide:minimize', () => mainWindow && mainWindow.minimize())
    ipcMain.on('zide:toggle-maximize', () => {
      if (!mainWindow) return
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
    })
    ipcMain.on('zide:close', () => mainWindow && mainWindow.close())
    ipcMain.on('zide:diag', (_e, text) => log('PAGE-DIAG:', text))
    mainWindow.on('maximize', () => mainWindow.webContents.send('zide:maximize-changed', true))
    mainWindow.on('unmaximize', () => mainWindow.webContents.send('zide:maximize-changed', false))

    // Close button (and window close) asks what to do: minimize to tray or
    // quit (optionally stopping the local dsh service). A remembered default
    // (close-preference.json) skips the dialog. A real quit path always sets
    // isQuitting first.
    mainWindow.on('close', (event) => {
      if (isQuitting) {
        log('quitting, window closes')
        return
      }
      event.preventDefault()
      handleCloseRequest()
    })

    // external links open in the system browser, never in-app
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url)
      return { action: 'deny' }
    })

    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') {
        mainWindow.webContents.toggleDevTools()
        event.preventDefault()
      }
    })

    mainWindow.webContents.on('did-finish-load', () => {
      log('did-finish-load')
      injectChrome(mainWindow)
      mainWindow.setTitle(APP_TITLE)
      // theme diagnostic: who owns the alias tokens + how the preference is stored
      mainWindow.webContents.executeJavaScript(`
        (() => {
          const out = [];
          const all = document.querySelectorAll('*');
          let hits = [];
          for (const el of all) {
            const s = getComputedStyle(el);
            const v = s.getPropertyValue('--dsw-alias-bg-base').trim();
            if (v && v !== '#131519' && v !== '') {
              hits.push(el.tagName + '.' + String(el.className).slice(0, 60) + ' -> ' + v);
              if (hits.length >= 4) break;
            }
          }
          out.push('var-owners: ' + JSON.stringify(hits));
          out.push('html[data-theme]=' + document.documentElement.getAttribute('data-theme') + ' class=' + String(document.documentElement.className).slice(0, 60));
          out.push('body[data-theme]=' + document.body.getAttribute('data-theme') + ' class=' + String(document.body.className).slice(0, 60));
          out.push('localStorage keys: ' + JSON.stringify(Object.keys(localStorage)));
          const el = document.elementFromPoint(Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2));
          if (el) {
            const cs = getComputedStyle(el);
            out.push('center-el: ' + el.tagName + '.' + String(el.className).slice(0, 60) + ' bg=' + cs.backgroundColor + ' layer1=' + cs.getPropertyValue('--dsw-alias-bg-layer-1').trim() + ' base=' + cs.getPropertyValue('--dsw-alias-bg-base').trim());
          }
          return out.join('\\n');
        })()
      `).then((r) => log('DIAG:', r)).catch((e) => log('DIAG error:', e && e.message || e))
      // capture a screenshot for design iteration
      setTimeout(async () => {
        try {
          const image = await mainWindow.webContents.capturePage()
          const dir = path.join(app.getPath('userData'), 'shots')
          fs.mkdirSync(dir, { recursive: true })
          const file = path.join(dir, 'latest.png')
          fs.writeFileSync(file, image.toPNG())
          log('captured', file)
        } catch (e) {
          log('capture failed:', e && e.message || e)
        }
      }, 1500)
    })

    mainWindow.once('ready-to-show', () => { log('ready-to-show'); mainWindow.show() })
    mainWindow.on('closed', () => { log('window closed'); mainWindow = null })

    createTray()

    try {
      await mainWindow.loadURL(DSH_URL)
      log('loadURL resolved')
    } catch (e) {
      log('loadURL ERROR:', e && e.message || e)
    }
  })

  app.on('window-all-closed', () => {
    // Never quit on close: the app lives in the tray. A real quit always goes
    // through app.quit() with isQuitting=true (tray menu / before-quit).
    if (isQuitting) {
      log('window-all-closed -> quit')
      app.quit()
    } else {
      log('window-all-closed -> staying in tray')
    }
  })

  app.on('before-quit', () => {
    log('before-quit')
    isQuitting = true
    if (tray) { try { tray.destroy() } catch (e) {} tray = null }
    // The local dsh service is only stopped when the user explicitly chose
    // "退出并关闭后台 dsh 服务" (applyCloseAction already killed it). All
    // other quit paths leave it running.
  })
}
