# 从 Render 迁到 Zeabur / CloudBase · 照抄填写清单

> 背景：把 LingWu（灵悟）从 Render 迁到**中国区可访问**的平台，流程尽量复刻 Render「连 Git 仓库 → 自动构建 → 填环境变量 → 上线」的体验。
> 配套文件：[render-migrate-checklist.md](./render-migrate-checklist.md)（同一个项目的 Render 换区清单）、[O2-定时任务与部署手册.md](./O2-定时任务与部署手册.md)（环境变量权威说明）、[migrate-day-runbook.md](./migrate-day-runbook.md)（**当天照着勾选的执行手册**）。
>
> **这份清单怎么用**：先看第 0 步选平台，再看第 1 步搞懂「哪个服务搬到哪」，然后**务必先做第 2 步抄旧值**，再照第 3 步一路填下去。
> 真正上手操作时，建议对照 [migrate-day-runbook.md](./migrate-day-runbook.md) 按时间顺序逐条打勾。

---

## 第 0 步：先选平台（决定后只做对应的第 3 步）

| 平台 | 适合谁 | 像 Render 的程度 | 中国区节点 | 注意 |
|---|---|---|---|---|
| **Zeabur** | 想最省事、流程最贴 Render | ★★★★★ | 支持把服务挂到自己的腾讯云/阿里云主机 | 中文界面、支付宝可付；自定义域名需备案 |
| **腾讯云 CloudBase 云托管** | 想用大厂、要合规备案、生态全 | ★★★ | 原生国内节点 | 数据库/存储/登录换成 CloudBase 全家桶；需备案 |
| Sealos | 想一体化（数据库/定时任务/对象存储都自带） | ★★★★ | 国产 K8s | 计费按真实资源，开源可迁移 |
| 国内云服务器 + 1Panel/Docker | 想完全自主可控、长期最省 | ★★ | 任意国内节点 | 要自己维护；同样要备案 |

> **本清单只详细写 Zeabur 与 CloudBase 两家**。想选 Sealos 或自建，告诉我就按同样格式补一份。

**先记住一个铁律**：本项目**必须用「容器 / 常驻进程」类平台，不能用纯云函数（Serverless 函数）**。
原因：① [lingwu-browser](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/worker/Dockerfile) 要常驻 Chromium；② `lingwu-api` 是长跑进程；③ 每日简报的定时器跑在 API 进程内（`TASK_WORKER_ENABLED=true`），不依赖外部 cron。

---

## 第 1 步：三个服务对照表（先看懂搬什么）

Render 上现在是 3 个服务（[render.yaml](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/render.yaml)）：

| Render 服务 | 类型 | 关键配置 | Zeabur 怎么搬 | CloudBase 怎么搬 |
|---|---|---|---|---|
| `lingwu-api` | Node 容器 | 构建 `./scripts/render-build-api.sh`、启动 `pnpm start`、健康检查 `/api/health`、持久盘 `/var/data` 5GB | 建一个服务，指向本仓库，用根目录 [Dockerfile](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/Dockerfile)（已含 python3+akshare+poppler），挂载持久卷到 `/var/data` | 云托管 CloudRun：用根目录 [Dockerfile](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/Dockerfile)，挂载 CFS 到 `/var/data` |
| `lingwu-browser` | Docker 容器 | 用 [apps/worker/Dockerfile](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/worker/Dockerfile)、端口 8790、持久盘 `/data` 5GB | 再建一个服务，`dockerfilePath=apps/worker/Dockerfile`，挂载持久卷到 `/data` | 云托管再建一个服务，同 Dockerfile，挂载 CFS 到 `/data` |
| `lingwu-web` | 静态站 | `expo export --platform web --output-dir dist/web` | 建静态服务，发布目录 `apps/mobile/dist/web` | 用 CloudBase 静态网站托管，上传 `dist/web` |

**服务间内网互调（必须）**：API 通过 `BROWSER_WORKER_URL` 调 browser worker。
- Render：`http://lingwu-browser:8790`
- Zeabur：用内网域名 `http://<browser服务名>.zeabur.internal:8790`
- CloudBase：用云托管内网服务名（控制台「服务访问」里能看到）

**数据库（建议一并换）**：现在记录库用 Supabase Postgres（在海外，国内访问慢且偶发不稳）。
- Zeabur：可直接加一个自带的 PostgreSQL 服务，`DATABASE_URL` 指向它。
- CloudBase：用 CloudBase 的 PostgreSQL。
- 换库要执行一次 `pnpm db:migrate`（见第 4 步）。

---

## 第 2 步：**务必先做** —— 抄下旧值（16 个手动变量）

**在动 Render 之前**，打开 Render 控制台 → 旧 `lingwu-api` → **Environment**，
把下面每个变量点开、复制值（或整页截图）。这些是蓝图里 `sync: false` 的，只存在控制台里，删了就拿不回来。

| 变量名 | 从哪里拿 | 说明 / 注意 |
|---|---|---|
| `DATABASE_URL` | 旧服务 / Supabase → Connect | 长串 `postgresql://...`，用 **6543** 端口 pooler 串 |
| `SUPABASE_URL` | 旧服务 / Supabase → Settings → API | |
| `SUPABASE_PUBLISHABLE_KEY` | 同上 | 可公开 |
| `SUPABASE_SECRET_KEY` | 同上 | **机密，别外泄** |
| `SESSION_SIGNING_KEY` | 旧服务；或持久盘 `cat /var/data/lingwu/session-signing-key`；都没有则 `openssl rand -base64 32` | 抄旧值可让现有用户不掉线 |
| `TOKEN_ENCRYPTION_KEY` | **必须与本地 `.env` 一致** | **最不能换**，换了历史加密数据解不开 |
| `DEEPSEEK_API_KEY` | 旧服务 / 本地 `.env` | |
| `GOOGLE_CLIENT_ID` | 旧服务 / 本地 `.env` | |
| `GOOGLE_CLIENT_SECRET` | 同上 | 机密 |
| `WEB_SEARCH_API_KEY` | 旧服务 / 本地 `.env`（platform.parallel.ai） | 可选 |
| `CPK_INTELLIGENCE_API_KEY` | 旧服务 / 本地 `.env` | CopilotKit 必需 |
| `CPK_TELEMETRY_ID` | 旧服务 / 本地 `.env` | **不要自己编** |
| `HINDSIGHT_BASE_URL` | 通常 `https://api.hindsight.vectorize.io` | 不填则记忆引擎降级 |
| `HINDSIGHT_API_KEY` | 旧服务 / 本地 `.env` | |
| `E2B_API_KEY` | 旧服务 / 本地 `.env` | 云端「电脑」沙箱用 |
| `COMPUTER_DEPLOYMENT_ID` | 旧服务 / 本地 `.env` | **务必抄旧值**，改了连不上已有沙箱 |

**无需手动填的（蓝图会自动配好，搬过去照 render.yaml 里的固定值写死即可）**：
`HOST=0.0.0.0`、`WORKSPACE_MODE=live`、`AGENT_BACKEND=model`、`MODEL=deepseek/deepseek-flash`、
`TASK_WORKER_ENABLED=true`、`RATE_LIMIT_MAX_REQUESTS=1200`、`BRIEFING_SCHEDULE_ENABLED=true`、
`BRIEFING_SCHEDULE_UTC_HOUR=0`、`EVENT_JUDGE=rules`、`MARKET_DATA_AKSHARE_TIMEOUT_MS=10000`、
`MARKET_DATA_HEALTH_TTL_MS=300000`、`PDFTOTEXT_BIN=pdftotext`、`PDF_HEALTH_TTL_MS=300000`、
`PDF_HEALTH_TIMEOUT_MS=3000`、`RISK_FREE_RATE=0.02`、`WEB_SEARCH_ENABLED=true`、
`COPILOTKIT_TELEMETRY_DISABLED=true`、`COMPUTER_ENABLED=true`、`COMPUTER_PROVIDER=e2b-desktop`、
`DEEPSEEK_BASE_URL=https://api.deepseek.com/v1`、`SESSION_TTL_MS=604800000`。
`ALLOWED_ORIGINS`、`PUBLIC_API_URL`、`PUBLIC_WEB_URL` 改成新平台自己的值（见下文对应步骤）。
`DATA_DIR=/var/data/lingwu` 与 `AKSHARE_PYTHON=/opt/lingwu/py/bin/python` 已写死在 [Dockerfile](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/Dockerfile) 里，一般不用再填。

---

## 第 3 步 A：Zeabur 照抄填写

### A-1. 用现成的镜像（已完成，直接用）

本项目构建时要额外装 `python3 + akshare + poppler-utils`（[render-build-api.sh](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/scripts/render-build-api.sh) 在 Render 上做的事）。
这些已经固化进**仓库根目录的 [Dockerfile](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/Dockerfile)**，`lingwu-api` 直接用它即可。

平台侧只需填：构建上下文 = 仓库根目录、Dockerfile 路径 = `/Dockerfile`、端口 = `8787`、
健康检查 = `/api/health`。镜像里已设好 `AKSHARE_PYTHON=/opt/lingwu/py/bin/python`
与 `DATA_DIR=/var/data/lingwu`（平台环境变量可覆盖）。

### A-2. 建三个服务（依次点）

| 顺序 | 操作 | 对照 Render |
|---|---|---|
| 1 | Zeabur → New Project → 连接你的 Git 仓库 | 相当于「Blueprint」 |
| 2 | 在同一项目里 Create Service → `lingwu-browser`，选 Dockerfile：`apps/worker/Dockerfile` | 对应 `pserv` |
| 3 | Create Service → `lingwu-api`，选根目录 Dockerfile 路径 `/Dockerfile`；端口填 `8787` | 对应 `web` |
| 4 | 给 `lingwu-api` 加持久卷（Volume），挂载路径 `/var/data` | 对应 `disk: /var/data` |
| 5 | 给 `lingwu-browser` 加持久卷，挂载路径 `/data` | 对应 `disk: /data` |
| 6 | 静态服务：Create Service → 指向 `apps/mobile`，构建命令 `pnpm install --frozen-lockfile && pnpm --dir apps/mobile exec expo export --platform web --output-dir dist/web --clear`，**发布目录 `apps/mobile/dist/web`** | 对应 `lingwu-web` |

### A-3. 填环境变量（Environment → 一个个 Add）

- `lingwu-api`：把**第 2 步抄下的 16 个值**全部填进去，再补上第 2 步里「无需手动填」的那批固定值。
- 逐个改掉这几个「指向本部署」的值：
  - `PUBLIC_API_URL` = 你的 API 服务公网地址（Zeabur 会给一个 `*.zeabur.app` 域名）
  - `PUBLIC_WEB_URL` = 你的前端公网地址（绑了自定义域名就填自定义域名）
  - `ALLOWED_ORIGINS` = 前端地址（多个用英文逗号隔开）
  - `BROWSER_WORKER_URL` = `http://lingwu-browser.zeabur.internal:8790`
- （`DATA_DIR` 与 `AKSHARE_PYTHON` 已由镜像写死为 `/var/data/lingwu` 和 `/opt/lingwu/py/bin/python`，无需再填。）
- `lingwu-browser`：`WORKER_HOST=0.0.0.0`、`WORKER_DATA_DIR=/data`、`WORKER_MAX_SESSIONS=3`、`WORKER_MAX_PROFILES=20`、`WORKER_TOKEN=自己生成一串随机值`（**这个值要和 api 侧的 `WORKER_TOKEN` 一模一样**）。
- 静态服务（`lingwu-web`）：
  - `EXPO_PUBLIC_API_URL` = API 公网地址（**必须在构建时设置**）。
  - 前端在打包时把该地址**内联进产物**（见 [api.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/mobile/src/api.ts#L7-L10)）；不设置会退回 `http://127.0.0.1:8787`，线上直接连不上。
  - 因此**改了 API 地址必须重新构建前端**（所以构建命令带 `--clear`，避免旧的地址被缓存）。
  - 路由回退：前端是单页应用，需把「所有路径回退到 `/index.html`」（Render 上是 `rewrite /*` → `/index.html`）。Zeabur 静态服务选「SPA」模式；CloudBase 静态托管设「索引文档 `index.html` + 404/错误页回退 `index.html`」，否则分享链接等深层路径刷新会 404。

### A-4. 域名与备案

- 先直接用 Zeabur 给的 `*.zeabur.app` 域名测试，**这一步不用备案**。
- 要绑自己的域名（如 `app.lingwu.xyz`）且解析到国内节点，**需先完成 ICP 备案**，否则国内访问会被拦。

---

## 第 3 步 B：CloudBase 云托管照抄填写

> CloudBase 是一体化后端，建议把数据库/存储/登录**一起换成 CloudBase 自己的**，别再跨海连 Supabase。

### B-1. 开通与建环境

1. 腾讯云控制台 → 云开发 CloudBase → 新建环境（记下环境 ID）。
2. 依次开通：**云托管（CloudRun）**、**PostgreSQL 数据库**、**静态网站托管**、**文件存储（CFS）**。

### B-2. 建三个服务

| 顺序 | 操作 | 对照 Render |
|---|---|---|
| 1 | 云托管 → 新建服务 `lingwu-browser`，代码源选「本地代码/Git」，指定 `apps/worker/Dockerfile`，端口 `8790`，挂 CFS 到 `/data` | `pserv` |
| 2 | 云托管 → 新建服务 `lingwu-api`，代码源选「本地代码/Git」，Dockerfile 路径填 `/Dockerfile`（根目录，已含 python3+akshare+poppler），端口 `8787`，挂 CFS 到 `/var/data` | `web` |
| 3 | 静态托管 → 部署前端：本地执行 `pnpm install --frozen-lockfile && pnpm --dir apps/mobile exec expo export --platform web --output-dir dist/web --clear`（**构建前先设好 `EXPO_PUBLIC_API_URL`**），再把 **`apps/mobile/dist/web`** 整个目录上传 | `lingwu-web` |

### B-3. 填环境变量（云托管 → 服务 → 环境变量）

- 与 Zeabur 完全一样：`lingwu-api` 填**第 2 步的 16 个值** + 固定值。
- 指向本部署的改法：
  - `DATABASE_URL` = **CloudBase PostgreSQL 的连接串**（不是 Supabase 那串）
  - `PUBLIC_API_URL` / `PUBLIC_WEB_URL` / `ALLOWED_ORIGINS` = 云托管给的访问地址 / 静态托管地址
  - `BROWSER_WORKER_URL` = 云托管内网服务地址（控制台「服务访问」里查）
  - `SUPABASE_*` 三项：**如果用 CloudBase 登录就删掉**（删掉后登录走 `LINGWU_ACCESS_KEY` 单账号模式）；要继续用 Supabase Auth 就保留。
  - （`DATA_DIR=/var/data/lingwu` 与 `AKSHARE_PYTHON` 已由镜像写死，无需再填。）
- `lingwu-browser`：与 Zeabur 的 A-3 一模一样。

### B-4. 域名与备案

- CloudBase 默认域名可直接测试。
- 自定义域名 + 国内节点：**必须 ICP 备案**。

---

## 第 4 步：中国区特有的 4 件事（别漏，否则会踩坑）

1. **备案**：自定义域名解析到国内节点要备案；先不备案就用平台默认域名跑通再说。
2. **海外依赖会变慢/可能不通**（这是换到国内后**最需要提前确认**的）：
   - `Supabase`（现用数据库/存储/登录）——海外，建议按第 3 步 B 换成国内 PG。
   - `E2B`（云端「电脑」沙箱）、`Hindsight`（vectorize.io）、`parallel.ai`（网页搜索）、`CopilotKit`——均海外，国内服务器访问可能超时。
   - `DeepSeek`（api.deepseek.com）在国内可正常访问，**不受影响**。
   - 建议：迁移前先在目标服务器上 `curl` 这几个地址，确认哪些能通，再决定哪些功能保留/降级。
3. **Google 集会是「可选功能」**：登录本身走 Supabase 邮箱验证码，不依赖 Google；
   Google 只用于 Gmail/日历集成，国内服务器调不通时会**降级**（不影响主流程）。
   回调地址记得同步为新地址：`https://<新 API 域名>/api/google/callback`。
4. **定时简报不用额外配 cron**：调度器跑在 API 进程内（`TASK_WORKER_ENABLED=true`），
   只要进程常驻、`BRIEFING_SCHEDULE_ENABLED=true` 就会每天自动出简报。

---

## 第 5 步：迁完后自检（照做一遍）

```bash
# 1) 进程健康：应返回 { "ok": true }
curl -s https://<你的API地址>/api/health | jq

# 2) A 股链路：应看到 status=available
curl -s https://<你的API地址>/api/health | jq '.market_data.akshare'

# 3) 财报 PDF 解析：应看到 pdf.status=available
curl -s https://<你的API地址>/api/health | jq '.pdf'
```

再手动确认：
1. 前端首页能打开、能登录、能打开会话（不再长时间转圈）。
2. 上传一个 PDF 财报，能解析（否则是没装 poppler）。
3. A 股标的取价是实时的（`unavailable` = 退化成 Yahoo 15 分钟延迟，说明没装 akshare）。
4. 若用了「电脑」功能，确认 E2B 沙箱能连上（`COMPUTER_DEPLOYMENT_ID` 抄对了才行）。
5. 次日看 `lingwu-api` 日志有没有 `"phase":"briefing-schedule","outcome":"enqueued"` → 有则定时简报正常。

> 换了数据库的话，先执行一次迁移：`pnpm db:migrate`（在能连到新库的环境里跑）。

---

## 第 6 步：回滚（万一不顺）

- **不要删 Render 旧服务**，先让它继续跑着；新平台自检全过、稳定几天后再删。
- 旧服务保留期间，两个平台的 `TOKEN_ENCRYPTION_KEY` / `SESSION_SIGNING_KEY` 必须一致，
  这样两边数据都能解、用户不掉线（详见 [O2-定时任务与部署手册.md](./O2-定时任务与部署手册.md) §2.8）。
- 前端前随时可切回 Render 域名：只改 `EXPO_PUBLIC_API_URL` 一处即可。
