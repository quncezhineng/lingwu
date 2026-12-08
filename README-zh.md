  <div align="center">

# LingWu 灵悟

**你的个人投研智能体 — 带着浏览器、终端与文件，持续工作。兼容任何智能体框架。**

Your personal investment research agent — with a browser, terminal, files, and work that keeps going. Compatible with any agent harness.

提出目标，跟随计划，审核动作，最后拿到可复核的成果。
基于 CopilotKit React Native 构建，覆盖 iOS、Android 与 Web。

[快速开始](#快速开始) · [项目介绍](#项目介绍) · [功能](#功能) · [架构](#架构) · [Wiki](docs/WIKI.md) · [文档](docs/README.md) · [English](README.md) · [贡献指南](CONTRIBUTING.md)

[![CI](https://github.com/quncezhineng/lingwu/actions/workflows/ci.yml/badge.svg)](https://github.com/quncezhineng/lingwu/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<a href="https://trendshift.io/repositories/254992?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-254992" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/254992/daily?language=TypeScript" alt="CopilotKit%2Flingwu | Trendshift" width="250" height="55"/></a>

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/quncezhineng/lingwu)

</div>

> **Alpha 版本，用于自托管与二次开发。** 开放式推理、真实 Google 账户、CopilotKit Rich Threads 需要各自单独配置。已通过验证的能力见 [验证结果](docs/VERIFICATION.md)，未完成集成见 [路线图](ROADMAP.md)。

## 项目介绍

LingWu（灵悟）是一款**个人投研智能体**，构建于一个通用智能体运行时之上。它把"研究一只股票"从一次问答，变成一条可以被查看、继续和复用的工作流：观察 → 记忆 → 分析 → 交付 → 跟踪。它将行情数据、组合跟踪、研究报告、长期记忆、持久化任务、常驻 Chromium 浏览器与可选的 Linux 工作区整合在一个应用里，运行自己的服务端、任务 Worker 与浏览器 Worker，源码以 MIT 协议开放，可检查、可修改。其运行时同时通过标准 AG-UI 服务端入口（`POST /api/ag-ui`）对外暴露，任何兼容 AG-UI 的客户端或智能体框架都能驱动同一条工作流。

它不只是聊天的股票机器人，而是一名带着行情、浏览器、文件、任务队列和长期记忆工作的投研助理。你可以让它每天生成市场简报、研究一个标的、导入并分析持仓、在价格或公开页面发生变化时提醒你，也可以让多个专业 Agent 围绕一个复杂问题分工、互相等待依赖，最后汇总成一份完整报告。

### 投研闭环

| 环节     | 用户看到什么          | 系统在后台做什么                                     |
| ------ | --------------- | -------------------------------------------- |
| **观察** | 自选行情、涨跌幅、持仓市值   | 沿「权威金融库 → Yahoo → AKShare」链路拉取行情，合并缓存，标记过期数据 |
| **记忆** | 偏好、论点、分析、决策     | 按账户、Agent、频道作用域隔离保存，并双写 Hindsight            |
| **分析** | 每日简报、单标的研究、组合风险 | 执行简报生成、研究任务和组合指标计算                           |
| **交付** | 对话卡片、研报、文件、分享链接 | 保存结构化产物，支持导出和网页打印 PDF                        |
| **跟踪** | 价格提醒、网页监控、论点周检  | 基于 SQL 租约调度后台任务，去重通知并处理失败退避                  |

### 已经落地的投研能力

| 能力             | 当前体验                                                     |
| -------------- | -------------------------------------------------------- |
| **每日市场简报**     | 汇总 A 股、港股、美股、风险指标、大宗商品共 16 个指数与自选标的异动；支持定时、手动生成、补跑和失败重试  |
| **观察列表**       | 多列表管理；全市场名录搜索（A 股、港股、美股、ETF、场外基金）；批量行情摘要；日涨跌幅超过 2% 标记为异动 |
| **深度研究**       | 对单个标的生成行情、新闻、同业和启发式估值报告；产物可查看、分享、导出                      |
| **投资组合**       | CSV 导入或手工录入；按币种计算成本、市值、浮动盈亏、配置和风险指标                      |
| **投资笔记与论点**    | 记录买入/卖出理由、研究笔记和论点；每周生成幂等回检记录与提醒                          |
| **价格与网页监控**    | 价格高于/低于、涨跌幅阈值；公开页面内容变化、文本出现、价格阈值                         |
| **多 Agent 协作** | 8 种专家模板；频道内 2–10 名 Agent；DAG 编排、依赖解锁、失败传播和汇总             |
| **长期记忆**       | 账户共享、Agent 私有、频道共享三档作用域；支持金融术语和投融资阶段字段                   |
| **可信交付**       | 邮件/日历外部写入必须人工审核；分享链接；报告与文件可追溯                            |

### 重要的能力边界

- 研究是**投研底稿**，不是完整卖方研报：当前不包含完整三大报表、一致预期和 DCF。
- 论点周检会提示"待人工确认"，不会用模型伪造成立或不成立。
- 组合按人民币、美元、港币分别汇总，不做未经确认的汇率折算。
- 市场简报的"今日事件"尚未接入，空事件不代表今天没有事件。
- 当前是应用内通知，设备推送、公告事件流和交易日历仍在规划中。
- 产品不提供买卖建议、收益承诺或交易执行。

完整的产品定义、工作流、数据模型、API 与实现边界见 **[个人投研智能体：产品与架构全景](docs/个人投研智能体.md)**，工程与部署问题见 **[项目 Wiki](docs/WIKI.md)**。

## 功能

| 界面               | 本 alpha 版本的能力                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------ |
| **对话**           | CopilotKit 无头聊天 + 流式 AG-UI 事件，邮箱搜索与阅读，输入框内的发送/停止，可见的追问队列，草稿保留，委派任务，以及内联的邮件、浏览器、PDF、计划、金融卡片 |
| **智能体电脑**        | 常驻浏览器配置与接管控制台；可选隔离 Linux 终端、命令回执、可编辑工作区文件与 PDF 传输                                          |
| **活动**           | 持久化任务计划、进度、输入请求、暂停/恢复/取消/重试、审核与已存回执；SQL 租约恢复中断的工作                                          |
| **灵感**           | 带来源证据的建议，可编辑、采纳或忽略；排除已发送的回复与已完成的重合工作                                                       |
| **目标与跟踪**        | 目标与里程碑；对公开页面变化、文本出现、人民币/港币/美元价格阈值的周期性检查，去重提醒与失败退避                                          |
| **文档**           | 邮件附件 → PDF → 请求填写的表单值 → 已填写副本 → 已审核回复 → 回执；原生/Web PDF 查看、翻页、缩放、支持的字段与分享                    |
| **金融**           | 导入交易 CSV 生成消费汇总，含分类、交易明细与储蓄目标动作                                                            |
| **Gmail 与日历**    | Google OAuth 适配器、完整邮件线程、草稿/附件、日历发现，以及经过审核的事件创建/更新/删除；需要真实凭证                                |
| **个人上下文**        | 可编辑的称呼、语气、头像与记忆；后台更新偏好与持久化应用内通知                                                            |
| **Rich Threads** | CopilotKit Intelligence 在每种模式下的持久化，含稳定的主对话、旁聊、重命名、归档、恢复与回放；需要仅存服务端的项目密钥                    |

以上投研能力是产品的主要界面。底层通用智能体能力与计划中的扩展见 [功能清单](docs/FEATURES.md)；研究、组合、监控、记忆与多智能体工作流的权威状态图见 [个人投研智能体](docs/个人投研智能体.md)。健康/银行/社交连接器、设备推送、语音、生成的可执行工具、自动预订/支付均在 [路线图](ROADMAP.md) 中。

## 快速开始

**要求：** Node 22+、pnpm 11.19.0，以及 CopilotKit Intelligence 项目密钥。本地示例应用不需要模型、Google 账户或 Docker。

```sh
git clone https://github.com/quncezhineng/lingwu.git lingwu
cd lingwu
pnpm install --frozen-lockfile
cp .env.example .env
npx copilotkit@latest login
npx copilotkit@latest project select
# 将生成的仅服务端项目密钥填入 .env 的 CPK_INTELLIGENCE_API_KEY。
# 同时保留 CLI 生成的 CPK_TELEMETRY_ID（部署到服务端环境时也要保留）。
pnpm dev
```

在另一个终端：

```sh
pnpm dev:web
```

打开 [localhost:8081](http://localhost:8081)。API 运行在 [localhost:8787/api/health](http://localhost:8787/api/health)。

### 试一试

1. 打开**观察列表**，添加 `AAPL`、`600519` 或 `0700.HK`。加载行情摘要并打开标的页。
2. 生成今日**市场简报**，查看指数表、自选异动与数据不全提示。
3. 输入\*\*"研究 AAPL"\*\*，打开已保存的研究报告产物。
4. 创建**投资组合**，导入一份小型持仓 CSV，对比不同币种下的配置、盈亏与风险。
5. 创建**价格提醒**，用**立即检查**验证触发与通知去重。
6. 输入\*\*"完成许可单"\*\*，查看一个持久化文档任务，填入虚构表单值并审核准备好的回复。
7. 启动[浏览器 Worker](#浏览器-worker)并配置模型，输入\*\*"看看 Hacker News 有什么好玩的"**或**"总结 copilotkit.ai"\*\*。跟随内联浏览器，用 **Take control** 打开它的会话。

想跑无模型的浏览器流程，参考 [AI Mock 演示配置](docs/DEMO.md#run-the-agent-browser-demo)。

iOS 或 Android 上使用 `pnpm --dir apps/mobile ios` 或 `pnpm --dir apps/mobile android`，需要 Xcode 或 Android 工具链。PDF 阅读器需要 Expo 开发构建，见 [原生配置](apps/mobile/README.md)。

## 部署到 Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/quncezhineng/lingwu)

[render.yaml](render.yaml) 部署三个服务：API、Web 应用与私有浏览器。API 对 `/` 返回 JSON，因此 UI 是独立的静态站点。

### 首次运行

1. 点击 **Deploy to Render**，等待 `lingwu-api`、`lingwu-web`、`lingwu-browser` 上线。
2. 在 `lingwu-api` 上打开 **Environment**，复制 `LINGWU_ACCESS_KEY`。
3. 打开 `lingwu-web` 的 URL，用该密钥登录。
4. 发送一条消息。

部署表单需要你提供三个值，其余两个由 Render 生成。

| 变量                                                              | 由谁设置                                                                                                                       | 缺失时的后果                      |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `CPK_INTELLIGENCE_API_KEY`                                      | 你。运行 `npx copilotkit@latest login`，再 `npx copilotkit@latest project select`。仅保留在服务端                                        | 对话无法开启线程                    |
| `CPK_TELEMETRY_ID`                                              | 你。保留同一次项目选择生成的身份                                                                                                           | 运行用量无法归属到 Intelligence 注册账户 |
| `OPENAI_API_KEY`                                                | 你。默认 `openai/gpt-5` 使用。改用 Anthropic、Google、DeepSeek（`DEEPSEEK_API_KEY`）或 Moonshot（`MOONSHOT_API_KEY`）时，需修改 `MODEL` 并提供对应密钥 | 模型调用失败                      |
| `LINGWU_ACCESS_KEY`                                             | Render                                                                                                                     | 无法登录；仅当未设置 Supabase 变量时使用   |
| `TOKEN_ENCRYPTION_KEY`                                          | Render                                                                                                                     | API 在 live 模式下拒绝启动          |
| `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`SUPABASE_SECRET_KEY` | 你                                                                                                                          | 可选。不设则每个部署共享一个密钥、单一所有者      |

健康检查：`https://<lingwu-api>/api/health`。

### 用户账户

设置 `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`SUPABASE_SECRET_KEY`，即可将部署变为多用户工作区：

1. 创建（或复用）一个 Supabase 项目，从 **Project Settings → API** 复制 **Project URL**、**anon public** 与 **service\_role**。
2. 在 `lingwu-api` 上设置这三个变量并重启。`/api/health` 随后报告 `"authMode": "supabase"`，应用会显示邮箱登录界面而非访问密钥输入框。
3. 在 Supabase SQL Editor 中运行 [supabase/migrations/0001\_accounts.sql](supabase/migrations/0001_accounts.sql)（或 `supabase db push`）。它创建 profile、审计日志与资源索引表、私有头像桶，以及为每个新注册用户播种 profile 行的触发器。
4. 每位访客用邮箱和密码注册，或用验证码登录（Supabase 邮箱 OTP）。账户存于 Supabase Auth（`auth.users`），并在 `public.user_profiles` 中有对应行。
5. 每条工作区记录都存于该账户 id 之下，因此对话、文件、草稿与 Google 连接只对登录者本人可见。
6. `SUPABASE_SECRET_KEY` 只保留在服务端，绝不发送给应用。

不设置这三个变量则保持原有的单一所有者行为，一个部署仍可作为个人工作区。

### 服务

| 服务               | 计划                              | 运行内容                                                   |
| ---------------- | ------------------------------- | ------------------------------------------------------ |
| `lingwu-api`     | Standard，`/var/data` 挂 1 GB 磁盘  | Hono API 与进程内任务 Worker；`DATA_DIR` 为 `/var/data/lingwu` |
| `lingwu-web`     | 静态站点                            | Expo Web 导出产物；`EXPO_PUBLIC_API_URL` 在构建时写入             |
| `lingwu-browser` | 私有服务，Standard，`/data` 挂 1 GB 磁盘 | Playwright 与 Chromium；API 在私网内调用它                      |

**Standard** 是能保持运行的最小计划。512 MB 下进程会在绑定端口前耗尽内存，因为 PGlite 会加载嵌入式 Postgres 构建。

**存储。** 默认情况下，记录存于嵌入式 PGlite 数据库，PDF 与签名密钥存于磁盘，文件落到 Supabase Storage。设置 `DATABASE_URL` 可将记录库迁到外部 Postgres（生产推荐），设置 Supabase 三变量可将文件落到私有 Supabase Storage 桶。未挂磁盘的重新部署会清空磁盘本地数据。对话线程由 CopilotKit Intelligence 存储，因此即使磁盘从未挂载，重新登录后线程仍可加载。

**必须使用 live 模式。** Render 绑定 `0.0.0.0`，而 sample 模式会拒绝任何非 loopback 的主机。Blueprint 已设置 `WORKSPACE_MODE=live`。

**浏览功能默认包含，也可移除。** `lingwu-browser` 是私有服务，没有公开 URL。API 通过 Render 生成的令牌访问 `http://lingwu-browser:8790`。若私有主机名不是 `lingwu-browser`，请将 `BROWSER_WORKER_URL` 设为 `http://<该主机>:8790`。若要移除此服务部署，删除 `lingwu-browser` 服务以及 `lingwu-api` 上的 `BROWSER_WORKER_URL` 与 `WORKER_TOKEN` 项。对话、草稿与任务仍可运行；页面读取、截图与 **Take control** 不可用。

Docker 电脑与 Google 邮件/日历需要以下章节的配置，本 Blueprint 不会启动它们。

## 配置智能体与 Google

将 [.env.example](.env.example) 中带注释的设置复制到你的私有 `.env`：

1. 设置 `AGENT_BACKEND=model`、`MODEL=provider/model-id` 及对应的 provider 密钥，作为部署默认值。支持的 provider 有 OpenAI、Anthropic、Google、DeepSeek 与 Moonshot。配置 `TOKEN_ENCRYPTION_KEY` 后，用户可从下拉框选择 provider 与模型，并在 **我的 → 设置 → 模型连接** 中输入自己的 API Key（DeepSeek 优先）。Provider 端点与模型参数为共享的服务端配置。密钥在服务端加密，绝不回传给应用。个人连接与 **Apps → Model** 选择按账户隔离，重启后仍保留。见 [个人模型连接](docs/USER-MODEL-CONNECTION.md)。
2. 用 `npx copilotkit@latest login` 与 `npx copilotkit@latest project select` 创建或选择 CopilotKit Intelligence 项目，将生成的 `CPK_INTELLIGENCE_API_KEY` 仅保留在服务端。
3. 使用个人邮件/日历时，设置 `WORKSPACE_MODE=live`、生成的 `CPK_INTELLIGENCE_API_KEY`，以及包含 32 个随机字节（base64 编码）的 `TOKEN_ENCRYPTION_KEY`。然后选择一种登录方式：三组 [Supabase 变量](#用户账户) 实现一人一账户，或使用至少 24 个字符的随机 `LINGWU_ACCESS_KEY` 实现单一共享密钥。重启 API。
4. 配置一个启用 Gmail 与 Calendar API 的 Google OAuth Web 客户端。设置 `GOOGLE_CLIENT_ID` 与 `GOOGLE_CLIENT_SECRET`，并将 `${PUBLIC_API_URL}/api/google/callback` 注册为重定向 URI。在 Google 项目中配置同意/测试用户访问。
5. 打开 **Apps → Gmail**（或 **Google Calendar**），连接读权限，需要时授予写权限。每次发送或日历变更仍需各自的已存审核。更换/断开账户会使挂起的连接绑定工作失效。

Google 凭证在静态存储中加密。文件 URL 与浏览器控制台使用短时签名。此部署由共享访问密钥保护单一所有者，不是多租户认证系统。远程主机请使用 HTTPS 与受限网络访问，本地数据模式保持 loopback。

## 公开网页搜索

网页搜索默认开启。在 API 与任何独立任务 Worker 上设置 `WEB_SEARCH_ENABLED=false` 可关闭。配置模型后，委派任务与内置模型聊天（`AGENT_BACKEND=model`）使用 [Parallel 免费、免密钥的 Search MCP](https://docs.parallel.ai/integrations/mcp/search-mcp) 作为内置搜索 provider。例如问"找出 CopilotKit React Native 的官方配置说明并引用来源"。结果包含来源 URL 与摘录，委派任务将其存为证据。脚本化示例聊天与外部 AG-UI 对话保留各自工具。

搜索会向 Parallel 发送模型生成的查询与上下文（可能包含你对话或任务中的信息）以及一个随机的、每次聊天/任务独立的会话标识。见 [Parallel 隐私政策](https://parallel.ai/privacy-policy)。免费访问有限流，失败会如实报告且无付费兜底。停止聊天或中断任务会取消其搜索。

## 浏览器 Worker

在 `.env` 中设置 `BROWSER_WORKER_URL=http://127.0.0.1:8790` 和至少 32 个字符的随机 `WORKER_TOKEN`。

```sh
pnpm --dir apps/worker exec playwright install chromium
pnpm dev:browser
```

或使用 `docker compose --env-file .env -f infra/compose.yaml up --build -d`。API 与 Worker 必须使用相同的令牌。会话拥有常驻 Chromium 配置；应用可打开实时截图控制台并导入 PDF 下载。智能体工具可读取公开页面，并将交互式工作交给用户。[Worker 配置与边界](apps/worker/README.md)。

## 持久化与运维

### Linux 终端与工作区

构建电脑镜像，在 API 上启用，然后打开 **电脑 → 终端 → 启动电脑**：

```sh
docker build -t lingwu-computer:local apps/computer
COMPUTER_ENABLED=true pnpm dev
```

API 需要访问 Docker CLI 与引擎。命令运行在无宿主目录挂载、无凭证的非 root 容器中。命名的 `/workspace` 卷在停止后仍保留文件。终端网络被禁用，公开网页访问走浏览器 Worker。命令有 30 秒限制，并保存输出/退出回执。**文件** 支持文件夹、文本编辑，以及与文档之间的 PDF 传输。这是 Linux 容器，不是完整操作系统虚拟机。[配置、Colima 选项与边界](docs/COMPUTER.md)。

对于无法使用 Docker 的托管部署（如 Render），设置 `COMPUTER_PROVIDER=e2b-desktop` 及 `E2B_API_KEY`、`COMPUTER_DEPLOYMENT_ID`，改为在隔离的 E2B Desktop 虚拟机中运行每位所有者的电脑。见 [E2B 桌面章节](docs/COMPUTER.md#run-the-computer-on-an-e2b-desktop-optional)。

### 应用存储

默认情况下，嵌入式 PGlite、文档与签名密钥存放在 `.lingwu/`，浏览器配置存放在 `.lingwu/browser-profiles/`。请保持该目录私有并备份。API 承载任务 Worker；后台工作需要宿主机保持运行。

使用独立任务 Worker 时，为两个进程配置相同的 `DATABASE_URL`、密钥与共享 `DATA_DIR`，然后在 API 上设置 `TASK_WORKER_ENABLED=false` 并运行 `pnpm dev:worker`。PGlite 无法被多个进程同时打开。生产命令为 `pnpm build:server`、`pnpm start` 与 `pnpm start:worker`。只运行一个 API 实例，任务 Worker 通过 SQL 租约协调。

外部写入结果不确定时不会发生隐藏重试，先核对 provider 结果再创建替代。暂停/取消会阻止后续任务步骤；已审核的、在途的 provider 请求可能仍会完成。

## CopilotKit Rich Threads

每次部署都需要在 API 服务端设置 `CPK_INTELLIGENCE_API_KEY`，用于 CopilotKit Intelligence 的对话持久化与回放。用 `npx copilotkit@latest login` 与 `npx copilotkit@latest project select` 创建或选择项目，设置生成的仅服务端密钥并重启 API。原生菜单使用 `useThreads`；丰富的工具结果会链接回已保存的任务、文档与浏览器会话。

Intelligence 是独立服务，不包含在本仓库的 MIT 许可内。仓库不附带任何项目密钥。[配置与验证边界](docs/RICH-THREADS.md)。

## 注册与运行追踪

CopilotKit SDK 通过共享的 CopilotKit sink 将运行遥测发送到 PostHog，`accessibility_title` 为 `"LingWu"`。遥测默认全量采集，显式的 SDK 退出与采样设置优先。部署时请将 CLI 生成的 `CPK_TELEMETRY_ID` 与仅服务端项目密钥一并保留。Intelligence 会单独记录完成的账户注册；sink 解析身份后，LingWu 运行用量可与这些账户关联。[配置、退出与 PostHog 验证](docs/TELEMETRY.md)。

## 架构

```mermaid
flowchart TD
  Client[Expo / React Native / Web] -->|AG-UI 与鉴权 API| API[Hono + CopilotKit runtime]
  AGUI[任意兼容 AG-UI 的客户端] -->|POST /api/ag-ui| API
  API --> Tasks[持久化任务 Worker]
  API --> Threads[CopilotKit Intelligence 每种模式均必需]
  API --> Store[(PGlite 或 PostgreSQL)]
  Tasks --> Store
  Tasks --> Review[已存动作审核]
  Review --> Google[Gmail / Calendar 适配器]
  Tasks --> Browser[Chromium Worker + 常驻配置]
  API --> Browser
  API --> Computer[可选 Docker Linux 电脑]
  Tasks --> Computer
  Computer --> Volume[(持久化工作区卷)]
  Tasks --> Files[PDF 文件 + 结构化产物]
  API -. 未来适配器 .-> OpenBot[OpenBot]
```

| 目录                      | 职责                                             |
| ----------------------- | ---------------------------------------------- |
| `apps/mobile`           | 共享 iOS、Android 与 Web 界面，使用 CopilotKit 无头 hooks |
| `apps/server`           | API、CopilotKit 运行时、身份边界、任务引擎、审核、文件与持久化         |
| `apps/worker`           | 令牌保护的 Playwright 浏览器服务，带常驻配置                   |
| `apps/computer`         | 非 root Linux 镜像、受限文件系统助手与真实容器验证                |
| `packages/domain`       | 共享类型与请求校验                                      |
| `packages/integrations` | 行情、Google、PDF 与浏览器协议适配器                        |
| `packages/backends`     | 可选 OpenBot HTTP 适配器及其身份边界                      |
| `tests`                 | 工作流、运行时、持久化、provider 契约与授权测试                   |

### OpenBot 兼容性

灵悟的原生客户端与个人智能体工作流独立于 OpenBot。禁用的 OpenBot 适配器针对上游接口做了固定与契约测试。实时的用户/会话桥接、例程映射与电脑后端接线仍是未来工作。OpenBot 的 Intelligence 运行时不是裸 AG-UI 端点。[集成契约](docs/OPENBOT-INTEGRATION.md)。

## 开发

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build:server
pnpm build:web
pnpm build:ios
pnpm build:android
pnpm --dir apps/worker typecheck
pnpm test:browser
pnpm test:computer
```

平台构建脚本导出 JavaScript/Hermes bundle，不会产出签名应用二进制。可安装的 iOS 与 Android 构建需通过 EAS Build 完成——见 [移动端发布指南](docs/MOBILE-打包与上架手册.md)。浏览器检查使用受控 HTTP fixture；本地检查需要安装 Chromium，容器检查需要 Docker 与镜像构建的 registry 访问。CI 也会运行浏览器与 Linux 电脑容器。见 [贡献指南](CONTRIBUTING.md) 与 [验证结果](docs/VERIFICATION.md)。

## 贡献与许可

欢迎提 issue 与 pull request。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)、[ROADMAP.md](ROADMAP.md) 与 [安全策略](SECURITY.md)。

MIT 许可。由 CopilotKit 构建，保留其原始界面与虚构素材。网站、邮件与文档内容只提供证据，不构成行动许可。
