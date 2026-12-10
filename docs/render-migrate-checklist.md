# Render 迁移到新加坡 · 照抄填写清单

> 背景：把 `lingwu-api` 与 `lingwu-browser` 从默认的俄勒冈（美西）搬到新加坡（与 Supabase 数据库同区），
> 消除跨太平洋往返导致的「打开会话一直加载」。见 [timeline.md](./timeline.md) 2026-12-02 条目。
>
> **Render 不支持原地改区域**，只能在控制台删除旧服务、重新同步蓝图重建。

## 第一步（务必先做）：抄下旧值

**在删除旧服务之前**，打开 Render 控制台 → 旧 `lingwu-api` → **Environment** 选项卡，
把下面「需要手填」表格里的每个变量点开、复制其值（或整页截图保存）。
`lingwu-browser` 的变量全部由蓝图自动生成，无需抄。

## 需要手填的变量（共 17 个，蓝图标了 `sync: false`）

| 变量名 | 从哪里拿 | 说明 / 注意 |
|---|---|---|
| `DATABASE_URL` | 旧服务 Environment；或 Supabase 控制台 → Connect → Connection string | 长串 `postgresql://...`，用 **6543** 端口的 pooler 串 |
| `SUPABASE_URL` | 旧服务 / Supabase → Settings → API → Project URL | |
| `SUPABASE_PUBLISHABLE_KEY` | 同上，Project API keys 中的 publishable/anon | 可公开 |
| `SUPABASE_SECRET_KEY` | 同上，secret/service_role | **机密，别外泄** |
| `SESSION_SIGNING_KEY` | 旧服务 Environment；或持久盘 `cat /var/data/lingwu/session-signing-key`；都没有则 `openssl rand -base64 32` 新生成 | 抄旧值可让现有用户不掉线；新生成 = 所有人需重新登录 |
| `TOKEN_ENCRYPTION_KEY` | **必须与本地 `.env` 里的一模一样**；也已存在旧服务 Environment | **最不能新生成**，换了会导致历史加密数据解不开 |
| `DEEPSEEK_API_KEY` | 旧服务 / 本地 `.env` | |
| `GOOGLE_CLIENT_ID` | 旧服务 / 本地 `.env` / Google Cloud Console | |
| `GOOGLE_CLIENT_SECRET` | 同上 | 机密 |
| `WEB_SEARCH_API_KEY` | 旧服务 / 本地 `.env`（platform.parallel.ai） | 可选，不填也能跑（走免费档） |
| `CPK_INTELLIGENCE_API_KEY` | 旧服务 / 本地 `.env` | CopilotKit 必需，缺了对话不可用 |
| `CPK_TELEMETRY_ID` | 旧服务 / 本地 `.env` | **不要自己编**，只在原项目里有 |
| `HINDSIGHT_BASE_URL` | 通常就是 `https://api.hindsight.vectorize.io` | 不填则记忆引擎降级为本地关键词召回 |
| `HINDSIGHT_API_KEY` | 旧服务 / 本地 `.env` | 云端 Hindsight 必填 |
| `FINANCEDB_API_KEY` | 旧服务 / 本地 `.env`（open.invstbot.com） | 权威金融库请求头 `X-API-Key`；留空则分析不读权威库，其余来源如旧 |
| `E2B_API_KEY` | 旧服务 / 本地 `.env` | 云端「电脑」沙箱用 |
| `COMPUTER_DEPLOYMENT_ID` | 旧服务 / 本地 `.env` | **务必抄旧值**：它就是沙箱归属名，改了会连不上已有沙箱 |

## 无需手动填的变量（蓝图已自动配好，重建后自动生效）

- 固定值：`HOST`、`WORKSPACE_MODE`、`AGENT_BACKEND`、`MODEL`、`DATA_DIR`、`TASK_WORKER_ENABLED`、
  `RATE_LIMIT_MAX_REQUESTS`、`TRUST_PROXY=cloudflare`、`BRIEFING_SCHEDULE_*`、`EVENT_JUDGE`、`MARKET_DATA_*`、`PDF*`、
  `RISK_FREE_RATE`、`PUBLIC_WEB_URL`、`ALLOWED_ORIGINS`、`SESSION_TTL_MS`、`DEEPSEEK_BASE_URL`、
  `FINANCEDB_API_BASE`、`WEB_SEARCH_ENABLED`、`COPILOTKIT_TELEMETRY_DISABLED`、`BROWSER_WORKER_URL`、
  `COMPUTER_ENABLED`、`COMPUTER_PROVIDER`
- 自动派生：`PUBLIC_API_URL`、`EXPO_PUBLIC_API_URL`（指向新服务的网址，重建后自动更新）
- 自动生成：`LINGWU_ACCESS_KEY`、`WORKER_TOKEN`（在校验 Supabase 三件套后，`LINGWU_ACCESS_KEY` 用不到）

## 第二步：控制台之外要同步的地方

| 位置 | 要改什么 | 为什么 |
|---|---|---|
| Google Cloud Console → OAuth 客户端 → 已获授权的重定向 URI | 改成 `https://<新 API 域名>/api/google/callback` | 回调地址写死在新域名上，不改则 Google 登录/授权失败 |
| （可选）自定义域名 `app.lingwu.xyz` | 若你在 Render 给前端绑过自定义域名，重建后需重新绑定 | 蓝图里 `PUBLIC_WEB_URL` 已固定为它 |

> 前端静态站 `lingwu-web` 的接口地址由蓝图 `fromService` 自动跟随新 API，**不用手改**。

## 第三步：重建后自检

1. 打开 `https://<新 API 域名>/api/health`，应返回正常。
2. 打开前端首页，能正常登录、能打开会话（不再长时间转圈）。
3. 若之前用「电脑」功能，确认 E2B 沙箱能连上（`COMPUTER_DEPLOYMENT_ID` 抄对了才行）。
4. 若你平时用 `https://app.lingwu.xyz`，再单独检查一次；当前这次迁移后已恢复 `HTTP 200`，
   后续若再出现证书/SSL 错误，再回 Render 控制台检查 `lingwu-web` 的自定义域名绑定与证书状态。
5. 打开 `https://<新 API 域名>/api/health` 的 `market_data.akshare` 字段：
   当前这次迁移补装后应看到 `available`；若仍是 `akshare_missing` / `timeout`，说明
   `lingwu-api` 的构建/启动命令没有带上 AKShare 安装或超时配置，A 股会退化为延迟数据。

## 第四步：清理存量「超重」旧会话（与迁移独立）

```bash
pnpm thread:cleanup                       # 只体检，列出各会话体积，不删
pnpm thread:cleanup -- --force            # 确认后再删（会重建干净主会话）
pnpm thread:cleanup -- --force --thread <线程id>   # 只删指定会话
```
本次已实删 1 条超重主线程：`89ce4a12-83fc-4bf0-b8bb-650515786c9d`。
详见 [cleanup-thread.ts](../apps/server/src/cleanup-thread.ts) 头部注释。
