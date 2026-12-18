# 技术方案：接入 FreeFall 本机桌面代理（桌面端 + 手机遥控）

> 状态：设计待评审 ｜ 目标端：① 灵悟桌面客户端（macOS）② 灵悟手机 App（遥控）
> 关联：[COMPUTER.md](./COMPUTER.md)（云端 E2B 沙箱，与本方案互补）、[OPENBOT-INTEGRATION.md](./OPENBOT-INTEGRATION.md)（外部能力对接的既有范式）

## 1. 要解决的问题

FreeFall 是一个**运行在用户自己 Mac 上的语音 + 屏幕代理**：它能看到本机屏幕、能用鼠标键盘操作本机 App。灵悟要做的不是"把 FreeFall 搬上服务器"，而是**把 FreeFall 接成灵悟的一只手**：

- 桌面端：在灵悟对话里说一句"帮我在浏览器里查一下 XXX"，由本机 FreeFall 执行。
- 手机端：人不在电脑前时，用手机给本机下指令、看执行结果截图。

**关键前提（不可绕过）**：屏幕采集与鼠标键盘执行只可能发生在用户本机。因此 FreeFall 永远以**本机独立进程**存在，灵悟只通过它的公开接口（MCP / WebSocket）对接。

## 2. FreeFall 的三个组成部分与可对接面

| 组成 | 内容 | 位置 | 灵悟如何使用 |
| --- | --- | --- | --- |
| 眼 + 手 | 屏幕采集、鼠标键盘执行 | 用户 Mac | 不改造，由 FreeFall 自身负责 |
| 脑 | 规划模型 + 决策模型 | 用户 Mac（可指向灵悟同一模型） | 可选：复用灵悟已配置的模型 |
| 接口 | `freefall mcp`（HTTP，`127.0.0.1:8766`，Bearer 鉴权）与 `freefall serve`（WebSocket `ws://127.0.0.1:8765/v1/session`） | 用户 Mac | **本方案的对接点** |

MCP 暴露的工具：`freefall_observe`（最新屏幕帧）、`freefall_run_task`、`freefall_task_status` / `freefall_tasks`、`freefall_act`、`freefall_decide`、`freefall_point`、`freefall_stop`、`freefall_set_mode`。

## 3. 总体架构

```
                 ┌──────────────── 用户 Mac ────────────────┐
                 │  FreeFall 菜单栏 App（眼 + 手）            │
                 │        ↕ 127.0.0.1:8766 (MCP, Bearer)     │
                 │  灵悟桌面端（Electron）                    │
                 │   ├─ 本地模式：内置 apps/server 也在此     │
                 │   └─ 设备桥：连灵悟云端的长连接            │
                 └───────────────┬──────────────────────────┘
                                 │ HTTPS / SSE（账号级）
                    ┌────────────▼────────────┐
                    │  灵悟云端 apps/server    │
                    │  设备通道 + 指令路由      │
                    └────────────┬────────────┘
                                 │ HTTPS
                          ┌──────▼──────┐
                          │ 灵悟手机 App │
                          └─────────────┘
```

两条链路，分两期落地：

- **链路 A（本机直连）**：桌面端本地模式下，本机 `apps/server` 直接访问 `127.0.0.1:8766`。**服务端不出网、无需中继**，最快见效。
- **链路 B（云端中继）**：手机 → 云端 → 桌面端长连接 → FreeFall。用于手机遥控。

## 4. 分期实施

### P0 · 链路 A：本机 MCP 连接器（桌面端本地模式）

**目标**：桌面端"本地模式"下，对话里可直接驱动本机 FreeFall。零中继、零公网暴露。

服务端改动：

1. [connectors/catalog.ts](../apps/server/src/connectors/catalog.ts) 新增 `ConnectorTransport` 值 `"mcp-local"`，并登记一个连接器条目（如 `freefall-local`，分类 `development`）。
2. [connectors/mcp.ts](../apps/server/src/connectors/mcp.ts) 的 URL 校验目前**只允许公网 https**（`assertPublicUrlLiteral`）。为 `mcp-local` 增加一条**独立的、更严的**分支：
   - 仅允许 `127.0.0.1` / `::1` 字面量，禁止任何域名、禁止 DNS 解析、禁止重定向；
   - 仅当 `FREEFALL_ENABLED=true` 且服务端自身监听在本机（本地模式）时才注册该连接器；
   - 云端模式下该连接器**不出现在任何列表里**（避免出现"连不上"的死入口）。
3. 该连接器**不计入**"能力市场"的公网连接器网格，作为内置能力呈现（与"智能体电脑"同级的悬浮入口，见 [COMPUTER.md](./COMPUTER.md) §"移除连接器卡片"的既有做法）。

桌面端改动：

4. [apps/desktop/electron/main.mjs](../apps/desktop/electron/main.mjs) 在 `mode: local` 分支中：探测 `127.0.0.1:8766` 是否可用 → 可用则向本机 server 注入 `FREEFALL_MCP_URL` / `FREEFALL_MCP_TOKEN`；不可用则提示"请先启动 FreeFall"（引导安装，不阻塞启动）。

**P0 验收**：本机已启动 `freefall mcp --http 127.0.0.1:8766`，在桌面端本地模式对话中下达"在浏览器搜索 XXX"，FreeFall 在 Dry-run 模式下规划并展示落点；切 Background 模式后真实执行；执行回执出现在对话工具卡中。

### P1 · 链路 B：设备通道（手机遥控）

**目标**：手机 App 可在本人授权下遥控本机桌面代理。

服务端新增 `apps/server/src/device-routes.ts`（挂在 `/api/devices`，沿用 `owner` 中间件）：

| 方法 | 路径 | 调用方 | 作用 |
| --- | --- | --- | --- |
| POST | `/api/devices/register` | 桌面端 | 注册本设备，返回 `deviceId`（绑定当前 owner） |
| GET | `/api/devices/stream` | 桌面端 | SSE 长连接，服务端在此推送待执行指令 |
| POST | `/api/devices/:id/result` | 桌面端 | 回传执行结果与最新截图 |
| POST | `/api/devices/:id/command` | 手机 / 网页 | 入队一条指令（如 `freefall_run_task`） |
| GET | `/api/devices` | 手机 / 网页 | 设备在线状态、最近任务 |

约束：
- 设备与 `owner` 强绑定，跨账号不可见；指令入队校验 owner。
- 设备离线时指令**不得静默成功**，需返回"桌面前端未连接"。
- 截图沿用现有 `latestScreenshot` 的无缓存、仅 Owner 可读模式。

桌面端改动：新增 `apps/desktop/electron/freefall-bridge.mjs`，负责「云端 SSE 指令 → 本机 FreeFall MCP 调用 → 结果/截图回传」，并复用 FreeFall 的安全网关（发送/删除/支付/输密码需确认）。

**P1 验收**：手机 App 发起指令，桌面端接收并驱动 FreeFall 执行，手机端在任务卡中看到执行回执与最新截图；桌面端退出后手机端明确显示"设备离线"。

### P2 · 体验闭环

- 移动端"本机桌面"页：参照现有 E2B 桌面做法（移动端展示**最新截图** + "打开桌面"按钮，见 [COMPUTER.md](./COMPUTER.md)）。
- 安全确认可下发到手机：FreeFall 请求确认（发送/删除/支付/凭据）时，在手机上显示倒计时确认卡。
- 对话内"实时桌面"卡：Web 复用现有 `desktop-stream`，移动端降级为截图轮询。

## 5. 配置项（拟）

```dotenv
# 桌面端本地模式专用；云端部署不生效，连接器也不注册
FREEFALL_ENABLED=false
FREEFALL_MCP_URL=http://127.0.0.1:8766/mcp
FREEFALL_MCP_TOKEN=...        # 由 `openssl rand -hex 32` 生成；render.yaml 中设 sync:false
```

`FREEFALL_MCP_TOKEN` 与 `E2B_API_KEY` 同级别：仅存服务端 / 桌面端本机，**绝不进入沙箱、绝不回传给 App**；下发前一律脱敏（沿用现有 `maskedKey` 约定）。

## 6. 安全与隐私边界

| 项 | 约束 |
| --- | --- |
| 网络 | FreeFall MCP/HTTP 必须绑 `127.0.0.1` + Bearer；本方案新增的 `mcp-local` 通道**只允许 loopback 字面量**，禁止域名与重定向 |
| 云端可达性 | 云端 server **永远不尝试**访问用户 loopback；本机能力只经设备通道中继 |
| 屏幕/语音外发 | 屏幕帧、语音、当前 App 文本会发给所选模型；本地化可用本机 Whisper，但屏幕仍外发——需在首次使用时显式告知并取得同意 |
| 危险操作 | 发送、删除、支付、输入凭据一律需确认（复用 FreeFall 安全网关），灵悟侧不得绕过 |
| 账号隔离 | 设备、截图、任务全部挂 `owner`；跨账号不可见 |
| 令牌 | 设备令牌加密存储（复用 `TOKEN_ENCRYPTION_KEY`），仅回传 `maskedKey` |

## 7. 已知限制

1. **平台**：FreeFall 官方 App 仅支持 **macOS 14+ / Apple 芯片**；Windows、Linux 仍是预览版。Windows 桌面端暂不可用。
2. **手机端能力**：手机只能"遥控 + 看截图"，不能在手机上操作 Mac 桌面（移动端本就不具备该能力，与现有 E2B 桌面一致）。
3. **网页版**：本次不做（普通浏览器无法操控系统桌面；若未来需要，须先安装本机助手并由页面访问 `http://127.0.0.1`）。
4. **与 E2B 沙箱的区别**：`apps/computer`（E2B）是**云端 Linux 沙箱**，FreeFall 是**本机 Mac**。两者互补，共用一个入口时需明确区分，避免用户误解。

## 8. 主要风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 现有 MCP 连接器强制公网 https 校验 | P0 若直接复用会被拦截 | 新增独立 `mcp-local` 分支，不放宽既有公网校验 |
| 云端够不到 loopback | 手机链路必须中继 | P1 设备通道（长连接 + 指令队列） |
| FreeFall 未签名、权限易失效 | 用户安装受阻 | 首次使用引导；文档说明权限授予步骤 |
| 屏幕数据合规 | 数据外发不可控感 | 显式同意 + 本地模型选项 + 明示"发送给谁" |

## 9. 待确认

- P0 是否接受"仅桌面端本地模式可用"（云端模式看不到该入口）？
- 手机端首版是否只需"发指令 + 看截图"，实时桌面流放 P2？
