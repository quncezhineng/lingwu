# 技术方案：AG-UI 进一步集成

> 状态：**方向 A 已落地**（`POST /api/ag-ui` 标准 AG-UI 服务端入口已实现，见 [timeline.md](./timeline.md) 2026-12-05 条目）；其余方向 B–E 仍为待评估方案。
> 关联文档：[OPENBOT-INTEGRATION.md](./OPENBOT-INTEGRATION.md)、[conversation-streaming.md](./conversation-streaming.md)、[ROADMAP.md](../ROADMAP.md)

## 一句话结论

AG-UI 已经是灵悟对话的**主干协议**，不需要"引入"；"进一步集成"的实质是把灵悟从"AG-UI 的使用者"扩展成"AG-UI 的服务端"，让任意 AG-UI 客户端（OpenBot、Slack/Teams 频道、终端、其它 Agent）都能直连灵悟。

---

## 1. 背景与目标

AG-UI 是一个开放的、事件驱动的协议，用来标准化"AI Agent ↔ 用户界面"之间的连接（详情见 `https://docs.ag-ui.com/introduction`）。它和 MCP（Agent↔工具/数据）、A2A（Agent↔Agent）并列为三大 Agent 协议。

本项目的目标：

1. **确认现状**：AG-UI 在灵悟里的集成深度。
2. **明确可进一步集成的空间**：哪些标准能力还没用上、值不值得做。
3. **给出可执行的落地路线**：分方向、分优先级、列到文件级改动点。
4. **本期只出方案**，不改代码。

## 2. 现状核实（有据可查）

| 能力 | 现状 | 证据 |
| --- | --- | --- |
| AG-UI 运行时 | 已用 `@copilotkit/runtime` 的 `CopilotRuntime` + `createCopilotHonoHandler`，挂在 `/api/copilotkit` | [agent.ts](../apps/server/src/agent.ts#L87-L98)、[app.ts](../apps/server/src/app.ts#L1479-L1499) |
| 事件模型 | 所有 Agent 产出 AG-UI `BaseEvent` | [stream.ts](../apps/server/src/engine/stream.ts#L1-L18)、[tanstack-agent.ts](../apps/server/src/engine/tanstack-agent.ts#L328-L336) |
| 可回放事件账本 | 自定义 `ConversationStream`，把 AG-UI 事件再包一层 `{threadId,seq,ts,runId,event}`，经 SSE 下发 | [stream.ts](../apps/server/src/engine/stream.ts#L184-L197)、[stream-routes.ts](../apps/server/src/engine/stream-routes.ts#L80-L82) |
| 客户端 | `@copilotkit/react-native` + 自研 SSE 解析器 | [mobile/package.json](../apps/mobile/package.json#L21-L22)、[conversation-stream.ts](../apps/mobile/src/conversation-stream.ts#L1-L4) |
| 外部 AG-UI 后端 | `@ag-ui/client` 的 `HttpAgent` 已用于 `agentBackend=agui` 模式（**消费**外部 Agent） | [agent.ts](../apps/server/src/agent.ts#L52-L55) |
| OpenBot 对接 | 有边界文档与禁用态适配器，未连通 | [OPENBOT-INTEGRATION.md](./OPENBOT-INTEGRATION.md) |

**关键判断**：灵悟目前是 AG-UI 的"客户端/内部生产者"，**尚未对外暴露标准的 AG-UI 服务端入口**。

## 3. 关键约束（决定方案形态）

1. **Intelligence 模式已启用**：`CPK_INTELLIGENCE_API_KEY` 为必填（[config.ts](../apps/server/src/config.ts#L224-L227)）。该模式下 `/api/copilotkit/agent/:id/run` 返回的是 Intelligence 连接元数据，**不是裸 AG-UI SSE**（[OPENBOT-INTEGRATION.md](./OPENBOT-INTEGRATION.md) 已核实）。→ 想对外提供裸 AG-UI，**不能简单转发现有 runtime 路由**，必须自建入口。
2. **认证统一在 `/api/*` 中间件**：`app.use("/api/*")` 注入 `owner`（[app.ts](../apps/server/src/app.ts#L673-L684)）。新端点放到 `/api/` 下即可复用，无需另写鉴权。
3. **自定义账本是灵悟独有能力**：断线续传、序号门、消息时间戳（`seq`/`replayFrom`/`times`）不能被协议替换掉，只能"并存"。
4. **单实例内存 fan-out**：账本 fan-out 当前是进程内（[stream.ts](../apps/server/src/engine/stream.ts#L192-L196) 注释）。对外可用性受部署形态影响（多实例需 Redis/PG pub-sub），与协议本身无关。

## 4. 方向总览与优先级

| 方向 | 内容 | 价值 | 成本 | 优先级 |
| --- | --- | --- | --- | --- |
| **A. 标准 AG-UI 服务端入口** | 新增 `POST /api/ag-ui`，收 `RunAgentInput`、吐裸 AG-UI SSE | 最高：让灵悟"可被任意 AG-UI 客户端调用" | 中 | **P0** |
| **B. 客户端协议统一** | 移动端可选引入 `@ag-ui/client` | 统一协议、少维护 | 低（但会与自定义续传冲突） | P2 |
| **D. 生成式 UI 规范对齐** | 现有 JEV 生成式 UI 向 A2UI / MCP Apps 靠拢 | 第三方客户端可一致渲染 | 中 | P1 |
| **C. A2A 中间件** | Agent↔Agent 协作 | 面向未来生态 | 高、收益不确定 | P3 |
| **E. 多 Agent 组合标准化** | 用 AG-UI 子 Agent 模式规范现有编排器 | 复用已有编排能力 | 中 | P2 |

**本期方案重点：方向 A。** 其余方向给出思路，择机推进。

---

## 5. 方向 A：标准 AG-UI 服务端入口（重点）

### 5.1 目标接口

```http
POST /api/ag-ui
Content-Type: application/json
Authorization: Bearer <登录令牌>

<RunAgentInput>   # AG-UI 标准请求体：threadId / runId / messages / tools / context / state / forwardedProps

--- 响应 ---
200 text/event-stream

data: {"type":"RUN_STARTED", ...}

data: {"type":"TEXT_MESSAGE_CHUNK", ...}

data: {"type":"RUN_FINISHED", ...}

```

- **首事件必须是 `RUN_STARTED`、末事件是 `RUN_FINISHED` 或 `RUN_ERROR`**（`@ag-ui/client` 的 `verify` 会校验，历史踩坑见 [timeline.md](./timeline.md#L845)）。
- 事件体是**裸 AG-UI `BaseEvent`**，不套灵悟的 `seq/ts` 信封——保证任意 AG-UI 客户端可直接消费。
- 不带 `Last-Event-ID` 语义（协议纯净）；灵悟自家的断线续传仍走 `GET /api/conversation/stream/:threadId`。

### 5.2 两条实现路线

**A1（推荐）直接复用 Agent 执行链**

- 从 [agent.ts](../apps/server/src/agent.ts#L46-L86) 的 `agents` 工厂里**抽出可复用函数**（当前是 `makeRuntime` 内部闭包，外部拿不到）。
- 复用同一 `ConversationAgent`（或 `model` 后端）执行：`agent.run(input)` → `Observable<BaseEvent>`。
- 复用两条旁路：`stream.observe(...)`（镜像进账本）+ `archive.observe(...)`（正文落库），并保留 [agent.ts](../apps/server/src/agent.ts#L59-L79) 里"用户提问打点/归档"的钩子。
- 编码为裸 SSE 返回。
- **代价**：绕过 CopilotKit runtime，需要自行保证 thread 正文持久化（Intelligence Rich Threads）。若必须写回 Intelligence，可复用 `intelligence` 客户端（参考 [app.ts](../apps/server/src/app.ts#L375-L402) 对 `intelligence.getThreadMessages` 的用法）。

**A2（不推荐）转码现有 runtime 路由**

- 转发 `POST /api/copilotkit/agent/default/run` 再转成裸 SSE。
- 但 Intelligence 模式下该响应是连接元数据而非裸 SSE（[OPENBOT-INTEGRATION.md](./OPENBOT-INTEGRATION.md)），**不可行**（除非未来运行在非 Intelligence 模式）。

### 5.3 与现有账本的关系

- 账本继续服务灵悟自家 App（断线续传、时间戳），**不对外暴露**。
- 裸 AG-UI 入口与账本共享**同一条事件源**（`stream.observe` 包在 `Observable` 上），因此两条通道事件顺序一致、不重复跑模型（现有设计已是"tap 而非二次调用"，见 [stream.ts](../apps/server/src/engine/stream.ts#L184-L189)）。

### 5.4 鉴权与隔离

- 放 `/api/ag-ui`，自动复用 `owner` 中间件。
- 账本 key 已是 `owner + threadId`，天然做到用户隔离。
- 若 OpenBot 需要 `/ag-ui` 裸路径，可在网关层做路径重写，或另挂一个显式鉴权的别名路由。

### 5.5 文件级改动点（仅清单，不实现）

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/agent.ts` | 抽出可复用的 Agent 构造/执行函数（供 runtime 与新入口共用） |
| `apps/server/src/engine/agui-routes.ts`（新增） | `POST /api/ag-ui`：校验 `RunAgentInput` → 执行 → 编码裸 SSE |
| `apps/server/src/app.ts` | 注册该路由；`/api/health` 可选暴露"是否支持 AG-UI 服务端" |
| `tests/agui-endpoint.test.ts`（新增） | 首帧 `RUN_STARTED`、末帧 `RUN_FINISHED`、鉴权、错误→`RUN_ERROR`、与账本事件一致、未配置模型→503 |
| `docs/OPENBOT-INTEGRATION.md` | 补充"灵悟作为 AG-UI 服务端"的对接小节 |

### 5.6 风险

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 正文一致性 | 绕过 runtime 后，Intelligence 与自有副本可能重复/缺失 | 明确"正文以谁为准"；落库只用一条通道 |
| 能力缺失 | 绕过 runtime 会丢 CopilotKit 的 `identifyUser`/telemetry | 记录并接受；或在新入口手动补 telemetry |
| 多实例 | 账本 fan-out 为进程内 | 与协议无关；多实例前先上共享 pub/sub |
| 协议纯度 | 灵悟需要续传，协议本身无 seq | 续传走专用端点，裸入口保持纯净 |

---

## 6. 其它方向（思路，不展开）

### 方向 B：客户端协议统一（P2）
- 现状：移动端用自研 [sse.ts](../apps/mobile/src/sse.ts) + 序号门。
- 可选：引入 `@ag-ui/client` 作为**适配层**，而非整体替换——保留灵悟续传能力。
- 结论：收益有限，暂不做。

### 方向 D：生成式 UI 规范对齐（P1）
- 现状：JEV 自定义生成式 UI（见 [jev-generative-ui.md](./demos/jev-generative-ui.md)、`skills/ui-tools/generative-ui`）。
- AG-UI 支持 A2UI / MCP Apps 两种生成式 UI 规范。
- 做法：先加**兼容层**，把 JEV 输出映射为 A2UI 语义，使第三方客户端可渲染；自家渲染保持不变。
- 价值：配合方向 A，第三方客户端（如 OpenBot）能一致展示卡片/图表。

### 方向 C：A2A 中间件（P3）
- 让灵悟与其它 Agent 互相调用/协作。成本高、收益不确定，先搁置。

### 方向 E：多 Agent 组合标准化（P2）
- 用 AG-UI 子 Agent 模式规范现有编排器（多 Agent 编排见 [技术方案-多Agent编排与事件溯源.md](./技术方案-多Agent编排与事件溯源.md)）。

---

## 7. 建议实施顺序

1. **方向 A**：抽出可复用 Agent 执行函数 → 新增 `/api/ag-ui` → 补测试与对接文档。
2. **方向 D 兼容层**：让第三方客户端能渲染灵悟卡片。
3. 视需求再看 B / E / C。

## 8. 验收标准（方向 A）

- 用任意 AG-UI 客户端（如 `@ag-ui/client` 的 `HttpAgent` 指向 `http://<host>/api/ag-ui`）可完成一轮对话，拿到完整事件序列。
- 事件序列与灵悟自家 `/api/conversation/stream/:threadId` 的事件**一一对应**（顺序、内容一致）。
- 未配置模型时返回 503，与现有 `/api/copilotkit/*` 行为一致。
- 跨用户不可访问他人 thread。
