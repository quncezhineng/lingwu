import { fork } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { app, BrowserWindow, dialog, Menu, shell } from "electron";

const isDev = !app.isPackaged;

// 打包后 app.name 默认取包名 @lingwu/desktop，会让 userData 落在 "@lingwu/desktop" 目录；
// 显式命名，使 .env / settings.json / data 统一位于 "LingWu"（与 README 一致）。
app.setName("LingWu");

// 打包后的默认访问地址：分发给任何用户时开箱即用云端（各自邮箱登录、独立工作区）。
const DEFAULT_CLOUD_URL = "https://app.lingwu.xyz";

/**
 * 模式解析（未配置 settings.json 时默认云端）：
 * - 环境变量 LINGWU_DESKTOP_CLOUD_URL：强制云端并覆盖地址（调试用）；
 * - userData/settings.json：{"mode":"local"} 切本地模式；{"cloudUrl":"..."} 指定云端地址；
 * - 其余情况一律云端 DEFAULT_CLOUD_URL。
 */
function resolveCloudUrl() {
  const fromEnv = process.env.LINGWU_DESKTOP_CLOUD_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  let settings = null;
  try {
    settings = JSON.parse(
      readFileSync(path.join(app.getPath("userData"), "settings.json"), "utf8"),
    );
  } catch {
    // 没有 settings.json：按默认云端处理。
  }
  if (settings?.mode === "local") return null;
  const value = typeof settings?.cloudUrl === "string" ? settings.cloudUrl.trim() : "";
  return value ? value.replace(/\/+$/, "") : DEFAULT_CLOUD_URL;
}

/** 云端模式窗口内允许跳转的域名：应用自身、Supabase 登录与 Google OAuth；其余交给系统浏览器。 */
function isCloudNavigationAllowed(url, cloudUrl) {
  try {
    const target = new URL(url);
    if (target.origin === new URL(cloudUrl).origin) return true;
    const host = target.hostname;
    return (
      host === "accounts.google.com" ||
      host.endsWith(".supabase.co") ||
      host === "lingwu.xyz" ||
      host.endsWith(".lingwu.xyz") ||
      host.endsWith(".onrender.com")
    );
  } catch {
    return false;
  }
}

/** dist/server 与 dist/web 在开发时来自 apps/desktop/dist，打包后在 resources 下。 */
function bundlePath(...segments) {
  return isDev
    ? path.join(import.meta.dirname, "..", "dist", ...segments)
    : path.join(process.resourcesPath, ...segments);
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolvePort(address.port));
    });
  });
}

function startServer(port) {
  const entry = path.join(bundlePath("server"), "dist/apps/server/src/index.js");
  const dataDir = path.join(app.getPath("userData"), "data");
  const child = fork(entry, [], {
    execPath: process.execPath,
    cwd: app.getPath("userData"),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      // Origin 白名单与 publicUrl 必须与窗口页面同源（127.0.0.1 而非 localhost）。
      PUBLIC_API_URL: `http://127.0.0.1:${port}`,
      ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
      LINGWU_WEB_DIST_DIR: bundlePath("web"),
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  child.stdout?.on("data", (chunk) => process.stdout.write(`[server] ${chunk}`));
  child.stderr?.on("data", (chunk) => {
    process.stderr.write(`[server] ${chunk}`);
    child.lastErrorOutput = `${child.lastErrorOutput ?? ""}${chunk}`.slice(-2000);
  });
  return child;
}

async function waitForHealth(port, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) return;
    } catch {
      // server 还在启动，继续轮询。
    }
    await new Promise((tick) => setTimeout(tick, 300));
  }
  throw new Error("本地服务在 45 秒内没有就绪，请检查日志。");
}

const UPDATE_MANIFEST_URL =
  "https://github.com/quncezhineng/lingwu/releases/latest/download/update.json";

function compareVersions(a, b) {
  const pa = String(a)
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b)
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 启动后检查 GitHub Release 的更新清单，有新版本则弹窗引导下载（未签名包无法静默自更新）。 */
async function checkForUpdates(window) {
  if (!app.isPackaged) return;
  try {
    const response = await fetch(UPDATE_MANIFEST_URL, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const manifest = await response.json();
    const info = manifest?.desktop;
    const url = info?.downloads?.[process.platform === "darwin" ? "mac" : "win"];
    if (!info?.version || !url) return;
    if (compareVersions(info.version, app.getVersion()) <= 0) return;
    const { response: choice } = await dialog.showMessageBox(window, {
      type: "info",
      title: "发现新版本",
      message: `发现新版本 ${info.version}（当前 ${app.getVersion()}）`,
      detail: `${info.notes ? `${info.notes}\n\n` : ""}点击「立即更新」将在浏览器打开下载链接，下载安装即可完成更新。`,
      buttons: ["立即更新", "稍后"],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) void shell.openExternal(url);
  } catch {
    // 离线或 GitHub 不可达时静默跳过，不影响正常使用。
  }
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: "appMenu" }] : []),
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]),
  );
}

function createWindow({ windowUrl, apiUrl, cloudUrl }) {
  const window = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    title: "灵悟 LingWu",
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      additionalArguments: apiUrl ? [`--lingwu-api-url=${apiUrl}`] : [],
    },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    const allowed = cloudUrl ? isCloudNavigationAllowed(url, cloudUrl) : url.startsWith(windowUrl);
    if (!allowed) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });
  window.webContents.once("did-finish-load", () => {
    console.log(`[lingwu] window loaded from ${windowUrl}/`);
    void checkForUpdates(window);
  });
  if (cloudUrl) {
    window.webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        // -3（ERR_ABORTED）是重定向打断的正常加载，不算失败。
        if (!isMainFrame || errorCode === -3) return;
        const retry = dialog.showMessageBoxSync(window, {
          type: "warning",
          title: "无法连接云端",
          message: `云端页面加载失败（${errorDescription}）`,
          detail: `地址：${validatedURL}\n请确认网络可用后重试。`,
          buttons: ["重试", "退出"],
          defaultId: 0,
          cancelId: 1,
        });
        if (retry === 0) {
          void window.loadURL(`${windowUrl}/`);
        } else {
          app.quit();
        }
      },
    );
  }
  void window.loadURL(`${windowUrl}/`);
}

let serverProcess = null;

async function boot() {
  const cloudUrl = resolveCloudUrl();
  if (cloudUrl) {
    console.log(`[lingwu] 云端模式：${cloudUrl}`);
    createWindow({ windowUrl: cloudUrl, apiUrl: null, cloudUrl });
    return;
  }
  const port = await getFreePort();
  serverProcess = startServer(port);
  serverProcess.on("exit", (code) => {
    // before-quit 里我们会主动 kill，此时 Windows 上 code 可能是 null。
    if (app.isQuitting) return;
    const detail = serverProcess?.lastErrorOutput?.trim();
    dialog.showErrorBox(
      "灵悟已停止",
      `本地服务意外退出（code=${String(code)}）。${detail ? `\n\n${detail}` : ""}`,
    );
    app.quit();
  });
  await waitForHealth(port);
  createWindow({
    windowUrl: `http://127.0.0.1:${port}`,
    apiUrl: `http://127.0.0.1:${port}`,
    cloudUrl: null,
  });
}

function stopServer() {
  if (serverProcess && !serverProcess.killed) serverProcess.kill("SIGTERM");
  serverProcess = null;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  app.whenReady().then(() => {
    buildMenu();
    boot().catch((error) => {
      dialog.showErrorBox("灵悟启动失败", String(error instanceof Error ? error.stack : error));
      app.quit();
    });
  });

  app.on("before-quit", () => {
    app.isQuitting = true;
    stopServer();
  });
  app.on("window-all-closed", () => app.quit());
}
