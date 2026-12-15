# LingWu Desktop（Electron 壳）

把仓库里的本地服务端（`apps/server`）与导出的 Web 前端（`apps/mobile`）打进一个 macOS / Windows 安装包。

## 打包

```bash
pnpm --dir apps/desktop dist        # 当前平台
pnpm --dir apps/desktop dist:mac    # macOS .dmg（默认本机架构，Intel 包用 electron-builder --mac --x64）
pnpm --dir apps/desktop dist:win    # Windows NSIS 安装器（x64）
pnpm --dir apps/desktop dist:all    # 双平台（顺序构建，勿把 --mac --win 同时传给一次 electron-builder，图标转换会互相踩写导致 480x480 报错）
```

产物在 `apps/desktop/release/`。

## 本地调试

```bash
pnpm --dir apps/desktop dev
```

会先构建 bundle（Web 导出 + 服务端编译 + npm 扁平安装生产依赖），再以未打包模式启动 Electron。

## 结构

- `electron/main.mjs`：主进程。选空闲端口 → `fork` 本地服务端（`ELECTRON_RUN_AS_NODE`，`DATA_DIR` 指向 `app.getPath("userData")`）→ 等 `/api/health` → 打开窗口加载 `http://127.0.0.1:<port>/`。
- `electron/preload.cjs`：通过 `contextBridge` 把动态端口注入页面（`window.__LINGWU_DESKTOP__.apiUrl`），前端 `src/api.ts` 会优先读取。
- `scripts/build.mjs`：编排构建。服务端 bundle 在 `apps/desktop/dist/server` 里用 npm 扁平安装生产依赖（不用 `pnpm deploy`，符号链接树在 Windows 打包链路不可靠），`extraResources` 打进 `resources/server`；Web 产物在 `resources/web`，由服务端通过 `LINGWU_WEB_DIST_DIR` 同源托管（无 CORS、无 `file://` 资源路径问题）。

## 云端模式（默认，连接 Render 线上数据）

安装包**默认就是云端客户端**：启动后直接加载线上前端（`https://app.lingwu.xyz`，API `https://api.lingwu.xyz`），每个用户用自己的邮箱验证码登录，获得独立工作区，数据在云端 Postgres/Storage。安装后无需任何配置。

userData 目录下的 `settings.json` 用于自定义（可选）：

- 指定其他云端地址：`{ "cloudUrl": "https://app.lingwu.xyz" }`
- 切回本地模式（内置服务端 + 本地 PGlite，需要本地 `.env`）：`{ "mode": "local" }`

```json
{ "mode": "local" }
```

- macOS：`~/Library/Application Support/LingWu/settings.json`；Windows：`%APPDATA%\LingWu\settings.json`。
- 开发调试可用环境变量覆盖：`LINGWU_DESKTOP_CLOUD_URL=https://app.lingwu.xyz pnpm --dir apps/desktop dev`。
- 本地模式不启动云端、读 userData 下的 `.env`（至少含 `CPK_INTELLIGENCE_API_KEY`），数据存本地。

## 版本更新与发布（GitHub Releases）

客户端启动后会拉取 `https://github.com/quncezhineng/lingwu/releases/latest/download/update.json` 比较版本，发现新版本弹窗提示并打开对应安装包下载链接：

- PC（Electron）：`desktop.version` 与 `app.getVersion()`（`package.json` 的 `version`）比较，按平台打开 `desktop.downloads.mac` / `desktop.downloads.win`。
- Android：`android.version` 与 `app.json` 的 `version` 比较，打开 `android.url`。
- 网页版（app.lingwu.xyz）随部署即最新，不做检查。
- 因安装包未签名（macOS 无 Developer ID、Windows 无代码签名证书），不做静默自动更新（Squirrel.Mac 要求签名），采用「检测 → 弹窗 → 浏览器打开下载链接」模式。

发新版本步骤：

1. 改版本号：`apps/desktop/package.json` 的 `version`、`apps/mobile/app.json` 的 `version`（并把 `android.versionCode` +1）。
2. 打包：桌面 `pnpm --dir apps/desktop dist:all`；Android 在 `apps/mobile/android` 下执行 `./gradlew :app:assembleRelease -x lintVitalRelease -PreactNativeArchitectures=arm64-v8a,armeabi-v7a`（需 `ANDROID_HOME`、`JAVA_HOME`、`EXPO_PUBLIC_API_URL=https://api.lingwu.xyz`），产物复制到 `apps/mobile/release/LingWu-<version>-android.apk`。
3. 写 `update.json`（文件名固定，随 release 资产上传）：

```json
{
  "desktop": {
    "version": "0.1.1",
    "notes": "更新说明",
    "downloads": {
      "mac": "https://github.com/quncezhineng/lingwu/releases/download/v0.1.1/LingWu-0.1.1-arm64.dmg",
      "win": "https://github.com/quncezhineng/lingwu/releases/download/v0.1.1/LingWu-0.1.1-setup.exe"
    }
  },
  "android": {
    "version": "0.1.1",
    "notes": "更新说明",
    "url": "https://github.com/quncezhineng/lingwu/releases/download/v0.1.1/LingWu-0.1.1-android.apk"
  }
}
```

4. 发布：`gh release create v0.1.1 apps/desktop/release/LingWu-0.1.1-arm64.dmg apps/desktop/release/LingWu-0.1.1-setup.exe apps/mobile/release/LingWu-0.1.1-android.apk update.json --repo quncezhineng/lingwu --title "LingWu v0.1.1" --notes "更新说明"`。

## 数据与配置

- 用户数据（PGlite 数据库、文件）在 `app.getPath("userData")/data`（macOS：`~/Library/Application Support/LingWu`）。
- 模型 Key 等在应用内「设置」中配置；也可以在 userData 目录放 `.env`（服务器启动时读取）。

## 分发注意

- 未签名的包在 macOS 会被 Gatekeeper 拦（需 `Developer ID` 签名 + 公证，配置 `CSC_LINK`/`CSC_KEY_PASSWORD` 或 `notarytool`），Windows 上会触发 SmartScreen（需代码签名证书）。
- 在 Apple Silicon macOS 上交叉构建 Windows 安装包时，NSIS 编译器是 x64 二进制，需要先装 Rosetta 2：`softwareupdate --install-rosetta --agree-to-license`。纯净 CI 上建议直接用 `windows-latest` runner 构建。
- 浏览器 Worker（`apps/worker`，Playwright）不打进安装包；需要浏览器能力的场景请在 `.env` 里配置远程 `BROWSER_WORKER_URL`/`WORKER_TOKEN`。
- 首次启动前需要在 `app.getPath("userData")` 目录放一份 `.env`（至少包含 `CPK_INTELLIGENCE_API_KEY`，live 模式还需 `TOKEN_ENCRYPTION_KEY` 等），否则本地服务会因配置缺失退出并弹错。
