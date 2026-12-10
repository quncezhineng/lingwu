# 迁移当天执行手册 · 逐条打勾

> 配套：[zeabur-cloudbase-migrate-checklist.md](./zeabur-cloudbase-migrate-checklist.md)（怎么填的完整说明）、[render-migrate-checklist.md](./render-migrate-checklist.md)、[O2-定时任务与部署手册.md](./O2-定时任务与部署手册.md)。
>
> **怎么用**：这份是「当天照着做」的操作手册，按时间顺序排列，做完一条勾一条（`- [ ]` → `- [x]`）。
> 清单负责解释「为什么」，本手册负责「现在点哪里」。两家平台（Zeabur / CloudBase）能通用的就通用，有差异的地方标了【Zeabur】/【CloudBase】。
>
> **总时长参考**：顺利的话一个下午能跑完上线；数据库迁移与观察期可延到次日。

---

## 阶段 0 · 迁移前一天（准备，不动线上）

- [ ] **选好平台**：看 [清单第 0 步](./zeabur-cloudbase-migrate-checklist.md)，确定用 Zeabur 还是 CloudBase（本手册后续按选定平台执行）。
- [ ] **确认铁律**：目标平台必须是「容器 / 常驻进程」类，**不能选纯云函数**（原因见清单第 0 步）。
- [ ] **准备好本仓库访问权**：平台要能连到你的 Git 仓库（GitHub/GitLab 授权）。
- [ ] **本地试构建镜像**：见下面 [0.1 本地试构建映像](#01-本地试构建映像推荐一次即可)（推荐做一次，能提前暴露构建问题）。
- [ ] **抄旧值通读一遍**：先把下面「阶段 1 的抄值表」看一遍，知道要抄哪些，避免当天手忙脚乱。
- [ ] **记下回滚底线**：迁移期间**先不删 Render 旧服务**（见文末回滚预案）。

### 0.1 本地试构建映像（推荐，一次即可）

> 目的：在真正部署前，先在你自己电脑上把 `lingwu-api` 的镜像构建一遍。构建通过 = 云端大概率也能通过；失败的话当天提前修，不耽误上线。
> 你本机**已装 Docker**（29.9.3），但需要先**把 Docker Desktop 打开**（守护进程要在运行，否则命令会卡住不动）。

按顺序执行下面 4 步：

**第 1 步 · 打开 Docker Desktop**

- [ ] 在「启动台 / 应用程序」里打开 **Docker**（Docker.app），等右下角鲸鱼图标不再闪动（约 10~30 秒）。

**第 2 步 · 确认守护进程已就绪**

```bash
docker ps
```

- [ ] 能打印出表头（`CONTAINER ID  IMAGE ...`，哪怕没有容器）＝就绪，继续下一步。
- [ ] 若报错 `failed to connect to the docker API ... daemon is running`＝Docker Desktop 还没起完，等半分钟重跑 `docker ps`。

**第 3 步 · 进入项目目录并构建**

```bash
cd /Users/luffy/Code/QunCeZhiNeng/lingwu
docker build -t lingwu-api:test .
```

- [ ] 看到最后一行 `naming to docker.io/library/lingwu-api:test`（或 `=> => writing image ...`）＝构建成功。
- [ ] 首次构建要下载基础镜像、装 akshare，**耗时较久（几分钟到十几分钟）属正常**，耐心等。
- [ ] 失败就整段报错发我，一起看。

**第 4 步 · 快速自检构建产物（可选）**

```bash
# 确认镜像在了
docker images | grep lingwu-api

# 确认镜像里 python 与 akshare 真的装好了
docker run --rm --entrypoint /opt/lingwu/py/bin/python lingwu-api:test -c "import akshare; print('akshare', akshare.__version__)"

# 确认 poppler 的 pdftotext 在
docker run --rm --entrypoint pdftotext lingwu-api:test -v
```

- [ ] `docker images` 能看到 `lingwu-api:test`
- [ ] 第二句打印 `akshare 1.18.91`
- [ ] 第三句打印 `pdftotext version ...`

> 没装 Docker 或不想折腾：这一步可跳过，直接靠云端构建 + 阶段 6 的 `/api/health` 自检兜底。

---

## 阶段 1 · 抄旧值 + 建平台骨架（当天开始）

> **顺序不能反**：必须**先把旧值抄下来**，再去新平台建服务。

### 1.1 抄下 16 个手动环境变量

打开 Render 控制台 → 旧 `lingwu-api` → **Environment**，逐个点开复制（或整页截图）。逐项打勾：

- [ ] `DATABASE_URL`（Supabase → Connect，用 **6543** 端口 pooler 串）
- [ ] `SUPABASE_URL`
- [ ] `SUPABASE_PUBLISHABLE_KEY`
- [ ] `SUPABASE_SECRET_KEY`（机密）
- [ ] `SESSION_SIGNING_KEY`（抄旧值，用户不掉线）
- [ ] `TOKEN_ENCRYPTION_KEY`（**必须与本地 `.env` 一致**，最不能换）
- [ ] `DEEPSEEK_API_KEY`
- [ ] `GOOGLE_CLIENT_ID`
- [ ] `GOOGLE_CLIENT_SECRET`
- [ ] `WEB_SEARCH_API_KEY`
- [ ] `CPK_INTELLIGENCE_API_KEY`
- [ ] `CPK_TELEMETRY_ID`（不要自己编）
- [ ] `HINDSIGHT_BASE_URL`（通常 `https://api.hindsight.vectorize.io`）
- [ ] `HINDSIGHT_API_KEY`
- [ ] `E2B_API_KEY`
- [ ] `COMPUTER_DEPLOYMENT_ID`（改了连不上已有沙箱）

> 抄完先存到一个只有你能看的地方（如本地 `.env.migrate`），**别提交进 Git**。

### 1.2 生成一个 `WORKER_TOKEN`

- [ ] 生成随机值：`openssl rand -base64 32`
- [ ] 记下来：`WORKER_TOKEN = ______________`（api 与 browser 两侧必须**一模一样**）。

### 1.3 建平台骨架

- [ ] **【Zeabur】** 新建 Project → 连接 Git 仓库。
- [ ] **【CloudBase】** 控制台 → 云开发 → 新建环境；开通：**云托管（CloudRun）**、**PostgreSQL**、**静态网站托管**、**文件存储（CFS）**。
- [ ] 记下平台自动分配的域名 / 环境 ID，后面填 `PUBLIC_API_URL` 等要用。

---

## 阶段 2 · 部署 `lingwu-browser`（先起它，API 要连它）

- [ ] 新建服务 `lingwu-browser`，Dockerfile = `apps/worker/Dockerfile`，端口 `8790`。
- [ ] 挂持久卷：
  - 【Zeabur】Volume 挂到 `/data`
  - 【CloudBase】CFS 挂到 `/data`
- [ ] 填环境变量：
  - [ ] `WORKER_HOST=0.0.0.0`
  - [ ] `WORKER_DATA_DIR=/data`
  - [ ] `WORKER_MAX_SESSIONS=3`
  - [ ] `WORKER_MAX_PROFILES=20`
  - [ ] `WORKER_TOKEN=阶段 1.2 生成的那串`
- [ ] 部署，状态变绿（Running）。
- [ ] **记下它的内网地址**（API 要用）：
  - 【Zeabur】`http://lingwu-browser.zeabur.internal:8790`
  - 【CloudBase】控制台「服务访问」里的内网服务地址

---

## 阶段 3 · 部署 `lingwu-api`

- [ ] 新建服务 `lingwu-api`，Dockerfile = 仓库**根目录** `/Dockerfile`，端口 `8787`。
- [ ] 健康检查路径填 `/api/health`。
- [ ] 挂持久卷：
  - 【Zeabur】Volume 挂到 `/var/data`
  - 【CloudBase】CFS 挂到 `/var/data`
- [ ] 填环境变量，分三组：

  **A. 阶段 1.1 抄下的 16 个值** —— 全部填进去。

  **B. 固定值**（照抄，见 [清单第 2 步](./zeabur-cloudbase-migrate-checklist.md)）：
  - [ ] `HOST=0.0.0.0`、`WORKSPACE_MODE=live`、`AGENT_BACKEND=model`
  - [ ] `MODEL=deepseek/deepseek-flash`、`DEEPSEEK_BASE_URL=https://api.deepseek.com/v1`
  - [ ] `TASK_WORKER_ENABLED=true`、`RATE_LIMIT_MAX_REQUESTS=1200`
  - [ ] `TRUST_PROXY`：入口是 Cloudflare（含 Cloudflare 隧道）时填 `cloudflare`；入口是会**覆盖** `X-Forwarded-For` 的反向代理时填 `true`；不确定就先不填，上线后按 [2026-12-10 安全变更](./changes-2026-12-10-security.md#上线前需要人工做的事) 的方法核实后再定
  - [ ] `BRIEFING_SCHEDULE_ENABLED=true`、`BRIEFING_SCHEDULE_UTC_HOUR=0`、`EVENT_JUDGE=rules`
  - [ ] `MARKET_DATA_AKSHARE_TIMEOUT_MS=10000`、`MARKET_DATA_HEALTH_TTL_MS=300000`
  - [ ] `PDFTOTEXT_BIN=pdftotext`、`PDF_HEALTH_TTL_MS=300000`、`PDF_HEALTH_TIMEOUT_MS=3000`
  - [ ] `RISK_FREE_RATE=0.02`、`WEB_SEARCH_ENABLED=true`
  - [ ] `COPILOTKIT_TELEMETRY_DISABLED=true`
  - [ ] `COMPUTER_ENABLED=true`、`COMPUTER_PROVIDER=e2b-desktop`
  - [ ] `SESSION_TTL_MS=604800000`

  **C. 指向本部署的值**（换成新平台给的）：
  - [ ] `PUBLIC_API_URL` = 新 API 公网地址
  - [ ] `PUBLIC_WEB_URL` = 新前端公网地址
  - [ ] `ALLOWED_ORIGINS` = 前端地址（多个逗号分隔）
  - [ ] `BROWSER_WORKER_URL` = 阶段 2 记下的内网地址
  - [ ] `WORKER_TOKEN` = 与阶段 2 **完全相同**的值
  - [ ] 【CloudBase 若换库】`DATABASE_URL` = CloudBase PostgreSQL 连接串；不用 Supabase 登录则删掉 `SUPABASE_*`
  - [ ] （`DATA_DIR=/var/data/lingwu`、`AKSHARE_PYTHON=/opt/lingwu/py/bin/python` **已在镜像里写死，不用填**）
- [ ] 部署，状态变绿（Running）。

---

## 阶段 4 · 部署 `lingwu-web`（前端静态站）

- [ ] 【Zeabur】新建静态服务，指向 `apps/mobile`：
  - 构建命令：`pnpm install --frozen-lockfile && pnpm --dir apps/mobile exec expo export --platform web --output-dir dist/web --clear`
  - 发布目录：`apps/mobile/dist/web`
  - 模式：**SPA**（所有路径回退 `/index.html`）
- [ ] 【CloudBase】静态网站托管：
  - 本地先设好 `EXPO_PUBLIC_API_URL` 再构建（命令同上），把 `apps/mobile/dist/web` 整个目录上传
  - 索引文档 `index.html`；错误页 / 404 回退 `index.html`
- [ ] 构建环境变量：
  - [ ] `EXPO_PUBLIC_API_URL` = 阶段 3 的新 API 公网地址（**必须构建时设置**，会内联进产物）
- [ ] 构建成功、页面能打开。

> ⚠️ **改了 API 地址就要重新构建前端**（地址被打包进产物里了），所以构建命令带 `--clear`。

---

## 阶段 5 · 数据库迁移（**仅当换了数据库**）

- [ ] 未换库（仍用 Supabase）：跳过本阶段。
- [ ] 换到新库：在能连到新库的环境里执行一次
  ```bash
  pnpm db:migrate
  ```
- [ ] 执行无报错。

---

## 阶段 6 · 上线自检（逐条打勾，全过才算成功）

```bash
# 1) 进程健康：应返回 { "ok": true }
curl -s https://<你的API地址>/api/health | jq

# 2) A 股链路：应看到 status=available
curl -s https://<你的API地址>/api/health | jq '.market_data.akshare'

# 3) 财报 PDF 解析：应看到 pdf.status=available
curl -s https://<你的API地址>/api/health | jq '.pdf'
```

- [ ] `ok: true`
- [ ] `market_data.akshare.status = available`（若是 `unavailable` = 退化成 Yahoo 15 分钟延迟，说明 akshare 没装上）
- [ ] `pdf.status = available`（否则没装 poppler）
- [ ] 前端首页能打开、能登录、**打开会话不再长时间转圈**
- [ ] 上传一个 PDF 财报，能正常解析
- [ ] A 股标的取价是**实时**的（不是 15 分钟延迟）
- [ ] 「电脑」功能：E2B 沙箱能连上（`COMPUTER_DEPLOYMENT_ID` 抄对了才行）
- [ ] **次日**看 `lingwu-api` 日志有无 `"phase":"briefing-schedule","outcome":"enqueued"` → 有则定时简报正常

---

## 阶段 7 · 切正式域名（可选，测试通过后再做）

- [ ] 先用平台默认域名跑通（**这一步不用备案**）。
- [ ] 要绑自定义域名且解析到国内节点：**先完成 ICP 备案**，否则国内访问被拦。
- [ ] 绑好域名后，**改这几处指向新域名**并**重新构建前端**：
  - [ ] `PUBLIC_API_URL`、`PUBLIC_WEB_URL`、`ALLOWED_ORIGINS`
  - [ ] Google 回调地址：`https://<新 API 域名>/api/google/callback`
  - [ ] 前端 `EXPO_PUBLIC_API_URL` → 重建前端

---

## 阶段 8 · 观察期与收尾（稳定几天后）

- [ ] 新旧两套**并行跑几天**，确认新平台稳定。
- [ ] 保旧服务期间，两边的 `TOKEN_ENCRYPTION_KEY` / `SESSION_SIGNING_KEY` **保持一致**（这样两边数据都能解、用户不掉线）。
- [ ] 确认无问题后，再**删掉 Render 旧服务**（否则继续留着，不影响）。

---

## 回滚预案（万一不顺，随时可退）

- [ ] **不删 Render 旧服务**：新平台出问题时，旧服务还在就能立刻退。
- [ ] 前端切回旧域名：**只改一处** `EXPO_PUBLIC_API_URL` → 指向 Render 的 API 地址 → 重新构建前端即可。
- [ ] 数据库若已切新库：回切时把 `DATABASE_URL` 改回原 Supabase 串；因旧服务一直在跑，数据未丢。
- [ ] 关键底线：两侧 `TOKEN_ENCRYPTION_KEY` / `SESSION_SIGNING_KEY` 一致，则用户无需重新登录、历史加密数据可解。
