# 对话流式传输

## 范围与逆向工程说明

本文覆盖可复用的对话流式传输链路：由 CopilotKit runtime 产生的 AG-UI 事件，被镜像为应用自有的、可重放的 SSE 账本（ledger），由移动端/Web 客户端消费，并与持久化的 thread 消息做对账。

上游参考是只读项目 `LingWu`。其技术名称为 **REA MCP**。本 Codex runtime 中并未注册内嵌的 `mcp__rea__*` 工具，因此直接调用会返回 `unsupported call`。于是直接启动了 REA 6.3.0 自带的 stdio MCP server；它对外宣称提供 139 个工具，其中包括 `analyze_javascript_application`、`inspect_analysis_view` 和 `trace_application_feature`。

对整个项目以及 `web/src` 的分析仍然超过了 300 秒的时限。因此改为对上游对话代码的五个文件只读副本（`ChatScreen.tsx`、`api.ts`、`store.tsx`、`types.ts` 与 `api.test.ts`，位于 `/private/tmp/rea-lingwu-conversation`）做静态分析。REA 在 4.6 秒内完成：

- 证据 `ev_74b40034b90bee5a94e3a37b622c167f65330193102c317f10dbd15f481d7d61` 覆盖 5 个文件、170,654 文本字节、24,037 个 AST 节点、328 条发现，解析失败 0 次，完整性矛盾 0 处。
- 应用图包含 183 个节点、338 条边；语义图包含 11,333 个节点。语义投影保留了 2,946 个未知项，而不是凭空捏造已解析的边。
- 完整的 MCP 响应超过了 10 MiB 的 stdio 响应预算。server 保留了证据，`inspect_analysis_view` 投影出摘要证据 `ev_59a58301216e0b1a38e149b8fa96a269e54108fd0b0c3ecdef7ea93a9d050011`，`export_evidence_bundle` 写出了 21,082,644 字节、含 2 条记录的 bundle。
- 从 `api.ts` 出发的 `trace_application_feature` 匹配到 2 个种子，遍历了 183 个节点、338 条边、89 条终点路径，保留 139 条已观测事实与 471 条推断事实。其证据 id 为 `ev_b1120ba492cbf77e5c433b7b8163a7a20a8b0f95ff81673a290baf6f84010cd0`。

REA 独立定位到上游 `api.ts` 中第 492 行的 `WebSocket` 请求、第 137 与 318 行的 `fetch` 调用，以及第 463 与 465 行的不可重试关闭码 4401/4404。这些都是静态观测：REA 解析的是静态源码，并不能证明运行时确实执行过。下文的细节将这份证据与直接的只读源码走查相结合。上游项目没有任何文件被修改。

后续的持续只读走查把服务端与恢复路径锁定到以下源码坐标：

- `lingwu/server/events.py:39-126`：每个 thread 有一个 2000 事件的 `Timeline`，以 JSON 持久化；写入在 0.3 秒内合并，并在第 76-81 行使用临时文件替换。
- `lingwu/server/events.py:161-184`：`EventBus` 通过每客户端一个、上限为 1000 条消息的 asyncio 队列扇出，并移除队列已满的订阅者。
- `lingwu/server/api.py:1961-2003`：`/ws` 在首帧完成鉴权，发送 `hello` 快照，运行专用的队列泵，对鉴权失败以 4401 关闭，并在 `finally` 中取消订阅。十秒的鉴权时限在第 2070-2084 行。
- `lingwu/server/api.py:609-619`：持久化历史可通过 `GET /api/threads/{id}/events` 获取，支持 `limit`、`before` 与 `has_more` 分页。
- `lingwu/server/webui.py:373-404`：第一个文本增量创建 `stream_start`，每个增量在该 stream id 下发出 `delta`，完成时发出 `stream_end`，随后持久化的 assistant 事件替换临时气泡。
- `web/src/store.tsx:433-452` 归约这三种流帧；第 607-620 行把一串 WebSocket 消息合并到一次渲染；第 669-674 行在重连后重新加载当前 active timeline。
- `web/src/api.ts:463-522` 将 4401 映射为鉴权错误、4404 映射为终态 gone 状态，并对其余关闭码使用 500 ms 起、上限 15 秒的指数退避重试。其 `onopen` 在第 496 行重置尝试次数，这带有“打开后立即关闭”的重试病灶；本地实现通过只在收到字节后才重置，现已规避该问题。
- `web/src/screens/ChatScreen.tsx:119-138` 使用 120 px 的跟随阈值与 400 px 的 **Latest** 阈值；第 156-157 行使用 `ResizeObserver` 来应对渲染之后才增长的内容。

## 在 LingWu 中观测到的上游设计

上游实现使用 WebSocket 事件总线加持久化 timeline：

- `lingwu/server/events.py`：每个 thread 有一个有序的 `Timeline` JSON 日志，保留 2000 个事件，并在 0.3 秒合并延迟后写入。`EventBus` 向 `asyncio.Queue` 订阅者扇出，带 1000 条消息的缓冲；队列满则丢弃慢订阅者。
- `lingwu/server/api.py`：`WS /ws` 在首帧鉴权，发送 `hello` 状态快照，鉴权失败以 4401 关闭。历史事件可通过 `GET /api/threads/{id}/events` 分页获取。
- `lingwu/server/webui.py`：第一个文本增量创建 stream id 并发出 `stream_start`，后续每个分片发出 `delta`，完成时发出 `stream_end`。持久化的 assistant 事件在可用时复用该 stream id。
- `web/src/store.tsx`：reducer 把增量追加到 live stream，用持久化的 assistant 事件替换它，把多条 WebSocket 消息合并为一次 dispatch，并在 WebSocket 重连后重新加载当前 active timeline。
- `web/src/api.ts`：socket token 放在首帧而非 URL 中。重连延迟从约 500 ms 开始，翻倍直到 15 秒上限，并对关闭码 4401（鉴权）与 4404（runtime 已消失）停止重试。
- `web/src/screens/ChatScreen.tsx`：渲染部分生成的 assistant 气泡；在 120 px 内固定到底部，仅在超过 400 px 时显示 **Latest** 按钮，并使用 `ResizeObserver` 修正首次渲染之后新增的高度。其 polite live region 只播报开始与完整回复的结束，绝不逐 token 播报。

该设计简单有效，但 WebSocket 重连只能通过重新加载 timeline 来恢复。在持久化之前丢失的增量没有序号，无法据此请求精确的后缀。此处的实现保留了相同的 UX 模型，同时让传输可重放。移动端也镜像了上游的滚动阈值，并在连接恢复后重新水合 thread 历史，以恢复在断连期间错过的非文本卡片。

## 当前架构

```text
model / agent
     |
     | AG-UI events (RUN_STARTED, TEXT_MESSAGE_*, RUN_FINISHED, RUN_ERROR)
     v
ConversationAgent.run
     |
     | middleware tap (agent.use)
     v
ConversationStream ledger -- persisted tail --> Store
     |                                   |
     | live fan-out                      | replay by sequence
     v                                   v
GET /api/conversation/stream/:threadId (SSE)
     |
     | fetch/ReadableStream in a browser, XHR progress in React Native
     v
SSE parser -> sequence gate -> draft reducer -> chat reconciliation
```

账本是一面镜子，而不是第二次模型调用。CopilotKit runtime 仍负责模型执行与 Rich Threads 持久化。镜像观测的是 runtime 即将传输的确切 AG-UI 事件，因此事件顺序与错误语义得以保留。

CopilotKit 会为每个请求克隆一个 agent。因此 `ConversationAgent.clone()` 复用基础克隆并复制其构造依赖，从而保留诸如流式 tap 之类的 middleware。否则直接传输仍能工作，但 SSE 账本会是空的。

## 服务端协议

### 端点

```http
GET /api/conversation/stream/:threadId
Accept: text/event-stream
Last-Event-ID: 42
```

当缺少 `Last-Event-ID` 时，接受 `?after=42`。header 优先。owner 由现有的已鉴权 Hono middleware 解析；账本键为 `owner + threadId`。

### SSE 帧

该路由先发送一个初始重试提示：

```text
retry: 3000

```

随后在任何重放之前发出一个 `ready` 控制帧：

```text
event: ready
data: {"protocol":1,"reset":false,"replayFrom":42,"active":true,"lastEventId":43,"oldestEventId":1,"eventCount":43,"run":{"runId":"...","status":"running",...}}
```

每个 AG-UI 事件被包装进一个 `agui` 帧，其 SSE `id` 即账本序号：

```text
id: 44
event: agui
data: {"threadId":"...","seq":44,"ts":"2026-10-17T...","runId":"...","event":{"type":"TEXT_MESSAGE_CONTENT","messageId":"...","delta":"Hello"}}
```

附件失败会以终态控制帧报告：

```text
event: stream_error
data: {"message":"The live reply channel is unavailable."}
```

服务端每 15 秒发送一个 SSE 注释心跳。注释帧不会创建客户端消息，但能让代理与客户端看门狗不把空闲连接当作已死。

### 重放与重置规则

- `after` 是账本序号，不是字节偏移。它在连接中断后恢复精确的事件后缀，包括所有文本增量。
- 不带游标的新连接会从当前 active run 的第一个保留事件开始跟随。若 run 长于保留窗口、其 RUN_STARTED 已被淘汰，则重放从最旧的保留事件开始而非当前尾部，从而在重新加载时仍能重建实时回答中可见的部分。若 thread 处于空闲状态，实时投递从当前尾部开始；更早轮次仍以持久化消息历史为真相来源。
- 位于保留窗口内的游标只按顺序收到 `seq > after` 的事件。
- 游标超前于账本、早于保留窗口、非整数或其他无效情形，会触发 `ready.reset = true` 并重放保留的尾部（或从起点重放 active run）。客户端在应用该重放前先清空其先前的草稿与游标。
- 保留上限为每 owner/thread 2000 个事件或 8 MiB UTF-8 JSON，以先到者为准。脏账本每 400 ms 合并一次：新事件追加到 `conversation_stream_events` 表（每事件一行，主键为 `owner, thread_id, seq`），而 `records` 中那条很小的 `conversation-streams` 元数据行（run、消息时间、游标）仅在 run 开始/结束或首次记录消息时间时重写。滑出窗口的行以每批 200 行删除，并在关闭时删除。较旧的构建把整个事件数组存在元数据行内；这类行仍可读取，下一次写入会将其迁移到表中。因此重启后可重放近期尾部。加载时，事件会被过滤、排序并去重；只暴露最新的连续后缀，发布游标由其最后一个事件推导而来。这避免了陈旧或损坏的持久化记录造成内部序号空洞、从而让每个客户端永远重新同步。
- 扇出是进程本地的。多实例部署需要在 `ConversationStream.publish` 之前放置共享的 pub/sub（例如 Redis 或 Postgres 的 `LISTEN/NOTIFY`）。

### 背压与关闭

当消费者停止排空流时，该路由会停止发送并关闭连接，而不是允许服务端缓冲无界增长。客户端带着其最后应用的 id 重连，并从账本补齐。`ConversationStream.close()` 会刷出脏尾部、清空订阅者，并在服务端关闭期间被调用。

### 反向代理检查清单

SSE 需要不缓冲的响应，以及长于 15 秒心跳的读取超时。在请求上保留 `Last-Event-ID` 与 `Authorization`，并保持 HTTP/1.1 或 HTTP/2 启用。该路由已发送 `X-Accel-Buffering: no`，但代理配置仍必须禁用其自身的缓冲。一个 Caddy v2 示例：

```caddyfile
chat.example.com {
  reverse_proxy 127.0.0.1:8787 {
    flush_interval -1
  }
}
```

等价的 Nginx 配置：

```nginx
location /api/conversation/stream/ {
  proxy_pass http://127.0.0.1:8787;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_buffering off;
  proxy_cache off;
  proxy_read_timeout 1h;
}
```

这些片段属于部署指引，并不代表某个具体的 staging 代理已被测试。请用 `curl -N` 验证，确认帧在响应结束前到达，然后杀掉一个客户端连接并用最后的 `id:` 重连，以检查后缀重放。

## 客户端协议

### 传输

- 浏览器使用 `fetch()` 加 `response.body.getReader()`。header 包含 bearer token，并在首个成功事件之后包含 `Last-Event-ID`。
- React Native 使用 `XMLHttpRequest` 的渐进式 `responseText`，因为其 `fetch` 并非在每个 runtime 上都能可靠地暴露增量响应体。由于 `responseText` 否则会保留整个会话，传输在 1,048,576 个字符处轮换，并立即从 `Last-Event-ID` 恢复。
- 两种传输共用同一个增量解析器。它处理任意拆分分片、LF/CRLF/单独 CR、多行 `data:`、注释、retry 字段，以及末尾没有空行的最后一帧。解析器缓冲上限为 2 MB。

### 序号闸门与渲染

`applyEnvelope()` 忽略重复或乱序的序号。若发现空洞，它设置 `resync` 而不应用部分回答，随后 hook 立即从最后应用的 id 重连；服务端重放缺失的后缀。观测到空洞时不等待 45 秒的看门狗。

文本事件按 `messageId` 累积到草稿中，因此后续分片绝不会创建第二个 assistant 气泡。`RUN_FINISHED` 将该 run 的草稿标记为完成并清除 active run；`RUN_ERROR` 做同样的事并暴露一个可重试的错误。

### 重连与清理

初始 transcript 水合从 `GET /api/conversation/threads/:threadId/messages?limit=30` 读取最新 30 条可见消息，而不是用 `connectAgent` 的历史重放。读者向上滚动时，用排他的 `before=<messageId>` 游标加载更早的页；工具结果会被包含但不计入单独的可见消息。legacy transcript 接受相同的分页查询。初始位置是最新页的底部，前插更早页时会恢复读者的偏移。提交一轮对话时会单独恢复完整的持久化上下文，而不扩大可见历史窗口。Rich Threads 当前会把所有消息返回给服务端；分页约束的是应用响应，而非上游 SDK 的读取。分页请求与 `GET /api/conversation/threads/:threadId/context` 共用一个 owner 限定、有界的 30 秒快照缓存，并采用 single-flight 读取；推进本地事件序号会使该缓存失效。

- 指数退避从约 500 ms 开始，上限 15 秒，带 jitter，最多允许 12 次尝试。鉴权错误与 thread 缺失错误为不可重试。
- 尝试计数器仅在传输投递了字节后才重置。一个打开后立即关闭的服务端或代理，无法把每次重试都压在基础延迟上。
- 45 秒心跳看门狗捕获从不发出 FIN 的半开连接。
- 每个传输都有一个 generation id。来自已被替换连接的 callback 无法改变新连接的状态。
- thread 切换、禁用该 hook、卸载、手动重试与重连都会中止请求并清除所有定时器。在干净关闭时，解析器会在下一个连接重置解析器状态之前，刷出一个缺少末尾空行的完整帧。
- 出现 live-channel 错误时显示手动重试按钮；`stream_error` 会被呈现出来，且不丢弃已收到的文本。

### 消息完整性

`verifyDrafts()` 将完成的草稿与持久化的 assistant 消息做比较：

- 按 message id 匹配是权威的。
- runtime 可能以新的 id 持久化 assistant 消息。只有最新的一条、尚未被认领、且裁剪后文本完全相同的持久化消息，才会被接受为文本回退匹配。
- 缺少持久化对应项时，在持久化追平过程中报告为 pending。
- 文本不一致属于完整性失败。UI 保留/优先使用持久化文本，并显示警告，而不是展示未经核验的流式回答。
- 不存在不一致时，较长的版本胜出，因此滞后的 runtime 传输无法把可重放的 SSE 通道已投递的文本倒退回去。

聊天还通过 message id 或已核验文本避免重复气泡，仅在用户已经贴近底部时才跟随新内容，并通过 polite live region 播报流的开始/完成，而不是逐 token 播报。

## 故障处理汇总

| 故障                               | 行为                                                                |
| ---------------------------------- | ------------------------------------------------------------------- |
| 事件序号空洞                       | 立即从最后应用的 id 重连；服务端重放后缀                            |
| 网络中断 / 半开 socket             | 指数退避；45 秒看门狗；用 `Last-Event-ID` 续传                      |
| 游标超出保留窗口                   | `ready.reset`；清空草稿并从保留尾部重建                             |
| 鉴权过期 / thread 缺失             | 停止重试循环并显示具体错误                                          |
| SSE 解析器遇到部分帧               | 缓冲直到帧完整；上限 2 MB                                           |
| SSE 消费者过慢                     | 服务端关闭而非增长内存；客户端从账本续传                            |
| runtime `RUN_ERROR`                | 完成草稿、显示错误、提供重试                                       |
| 持久化文本与流式文本不一致         | 持久化文本胜出；显示完整性警告                                      |
| 进程重启                           | 从 `Store` 重放近期账本尾部                                         |

## 验证

聚焦的流式测试套件（31 个测试）：

```sh
pnpm exec tsx --import ./tests/setup.ts --test \
  tests/conversation-stream.test.ts \
  apps/mobile/test/sse.test.ts \
  apps/mobile/test/conversation-stream.test.ts
```

覆盖内容包括：

- 任意 SSE 分片边界、CRLF、多行 data、注释、retry、末尾部分帧，以及超大帧保护；
- 按 message id 累积文本、重复抑制、序号空洞重同步、run 错误、reset、完整性匹配/不匹配，以及被重命名的持久化 id；
- 精确后缀重放、跟随 active run、active run 起点被淘汰后的保留尾部重放、陈旧游标重置、重启持久化、持久化账本归一化、内部空洞恢复、`Last-Event-ID` 路由、非整数游标拒绝、UTF-8 字节保留，以及 200 个并发订阅者并清理失败订阅者；
- 注入的心跳与 retry 提示、按字节有界的慢消费者断开并精确恢复后缀，以及 200 个被丢弃客户端、其帧在任意边界处被重新分片；
- 一个真实的 loopback HTTP server，带有断开的连接与恢复的后缀，此外还有内存中的 Hono 路由测试；
- 一次通过本地 CopilotKit handler 的真实 HTTP AG-UI run，端到端验证直接 AG-UI 流式传输与镜像 SSE 账本。

项目检查：

```sh
pnpm typecheck
pnpm lint
```

在本工作区中 `pnpm test` 无法启动，因为 `tsx` 会创建一个 Unix IPC socket，而沙箱拒绝为其执行 `listen`。因此，同样的测试文件改用 Node 22 的 `--experimental-transform-types` 与一个临时 loader 运行，该 loader 解析应用的无扩展名 TypeScript import。结果：31 个测试，30 通过，1 失败。唯一的失败是真实 loopback 测试，它在任何断言运行之前就被 `listen EPERM: operation not permitted 127.0.0.1` 阻断。所有内存中的路由测试、200 订阅者测试、200 重新分片客户端测试、重启持久化测试与端到端 CopilotKit 测试均通过。`pnpm typecheck` 通过。`pnpm lint` 通过，仅剩已有的 Biome 配置 schema 版本提示（`biome.json` 中为 2.5.13，而 CLI 为 2.5.15）。请在受限沙箱之外运行 loopback 测试，以覆盖剩余的 socket 路径。

本工作区尚未声称已验证的项目：真机 2G/有损网络仿真，或真实 staging 反向代理。本地故障套件模拟了断连、任意帧拆分与慢消费者，但不模拟运营商无线行为。在把这些部署场景视为已验证之前，请用有代表性的移动网络运行一次 staging 浸泡测试。

API 部署有意为单实例；项目 README 要求单一 API 进程，且 PGlite 无法被多进程打开。因此流扇出、序号分配与保留都保持进程本地。运行多个 API 副本将需要共享的 pub/sub 层与共享的每 thread 序号分配器；仅添加扇出并不能使该拓扑安全。本仓库不声称支持多实例。

## 相关文件

- `apps/server/src/engine/stream.ts`：账本、保留、重放、持久化、扇出。
- `apps/server/src/engine/stream-routes.ts`：已鉴权的 SSE 路由、心跳、背压。
- `apps/server/src/agent.ts`：AG-UI middleware tap 注册。
- `apps/server/src/engine/conversation.ts`：clone 安全的流中间件传播。
- `apps/mobile/src/sse.ts`：增量 SSE 解析器。
- `apps/mobile/src/conversation-stream.ts`：传输、重连状态、草稿、完整性检查。
- `apps/mobile/src/chat.tsx`：实时气泡渲染、去重、滚动、无障碍。
- `tests/conversation-stream.test.ts`、`apps/mobile/test/sse.test.ts`、`apps/mobile/test/conversation-stream.test.ts`：聚焦覆盖。
