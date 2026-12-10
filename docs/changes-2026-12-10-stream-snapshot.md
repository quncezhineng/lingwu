# 2026-12-10 变更说明：对话流回放窗口改为逐事件追加

上海时间 2026-12-10。对应架构评审 H4（流式快照写放大）。

## 问题

`ConversationStream`（[stream.ts](../apps/server/src/engine/stream.ts)）把每个 AG-UI 事件镜像进一个回放窗口（最近 2000 条 / 8MB），供断线续看。原来的持久化方式是：每 400ms 把**整个**事件数组 `put` 成 `records` 表里 `kind=conversation-streams` 的一行。模型一次只吐 1～2 个字，账本记录每一个原始增量（一次回复上千个事件），所以一轮回复要把越来越大的整份 JSON 重写上百次。窗口顶满后，每次写入都是完整的 2000 条事件。

## 谁读这份快照

全部读取都经过 `ConversationStream.ensure()` 载入的内存窗口，没有脚本直接读 `conversation-streams` 这一行：

| 读者 | 入口 | 用到的数据 |
|---|---|---|
| 断线续看 / 刷新后跟上进行中的回复 | `GET /api/conversation/stream/:threadId` → `attach()`（[stream-routes.ts](../apps/server/src/engine/stream-routes.ts)） | 事件、`lastSeq`、run |
| 会话历史、消息时间 | `messageTimes()`、`rebuiltMessages()`（[app.ts](../apps/server/src/app.ts) 的 `ConversationHistory.read`） | 时间表、文本增量 |
| 历史缓存版本号 | `status().lastEventId`（app.ts） | `lastSeq` |
| 主线程自动恢复 | `status().active`（app.ts 主线程恢复段） | run 状态 |
| 暂停 / 恢复、回执、频道镜像 | 都是 `publish()` 写入方，读取仍走上面几项 | — |
| 存量迁移脚本 | [migrate-to-postgres.ts](../apps/server/src/migrate-to-postgres.ts) 原样搬 `records` | 整行 |

`cleanup-thread.ts`、`restore-archive.ts`、`backfill-archive.ts` 不碰这份数据。所以只要 `ensure()` 载入后的内存状态与原来一致，所有读者的行为都不变。

## 方案：按事件追加

- **新表 `conversation_stream_events`**（`owner, thread_id, seq` 主键，`ts` 存原始 ISO 文本，`event jsonb`）。DDL 加在 [db.ts](../apps/server/src/db.ts) 的 `SCHEMA_STATEMENTS`（PGlite 与 Postgres 启动时都会 `CREATE TABLE IF NOT EXISTS`），并单独给出 [supabase/migrations/0005_conversation_stream_events.sql](../supabase/migrations/0005_conversation_stream_events.sql)（额外开启 RLS，不建策略）。
- **`Store` 新增三个方法**：`appendStreamEvents`（一条 `INSERT … SELECT FROM jsonb_array_elements … ON CONFLICT DO UPDATE` 写完一批，同 seq 以后写为准）、`readStreamEvents`（取最新 N 条、升序返回）、`pruneStreamEvents`（删 seq 小于窗口起点的行）。
- **flush 只写变化**（仍是 400ms 防抖，崩溃丢失窗口与原来相同）：
  - 只追加 `seq > persistedSeq` 的新事件；
  - `records` 里那一行降为元数据（`seq / oldestSeq / run / times / updatedAt`，不再有 `events`），只在 run 开始或结束、第一次记下某条消息的时间时才重写；
  - 滑出窗口的行攒满 200 条删一次，关闭时再补删一次。
- **载入**：并发读元数据行和事件表最新 2000 行，合并后仍走原来的 `normalizeEvents` → `contiguousTail` → `deriveTimes` → 过期 run 检查。元数据行只在 run 起止时写，所以载入时对 `seq` 大于元数据 `seq` 的事件重放一遍 run 状态推进（与 `publish` 共用 `advanceRun`），并用事件时间刷新 `run.updatedAt`。这样，进程在追加事件后、写元数据前崩溃，也能恢复出正确的 run 状态和 10 分钟过期判断。
- **旧数据**：元数据行里还带 `events` 数组的旧快照照常读取（与事件表同 seq 时事件表优先）。只读不触发写入；该线程下一次写入时，把整个窗口搬进事件表、元数据行去掉 `events`，一次性完成。
- **建表并发**：server 与 worker 首次同时启动时，并发 `CREATE TABLE IF NOT EXISTS` 可能撞出 23505 / 42P07。新增 `applySchema()` 忽略这两种错误，`createStore` 与迁移脚本都改用它。迁移脚本不再因为 `records/events` 已存在就跳过建表，并会复制源库的 `conversation_stream_events`。

## 写入量对比（实测）

方法：同一份代码库里用改前（`HEAD` 的 stream.ts）和改后两版 `ConversationStream`，接本地 PGlite，在 `put / appendStreamEvents / pruneStreamEvents` 上计数并累计参数的 JSON 字节。每 10 个事件让 flush 跑一次，模拟 400ms 防抖下 1500 个增量约 60 秒的节奏。事件形状与线上一致（`TEXT_MESSAGE_CHUNK`，36 位 messageId，每条 1～2 个汉字）。

| 场景（每轮对话） | 改前 写入次数 | 改前 写入字节 | 改后 写入次数 | 改后 写入字节 |
|---|---|---|---|---|
| 新线程首轮，1500 个增量 | 151 | 18.86 MiB | 153 | 0.25 MiB |
| 窗口已满（2000 条）后再来一轮，1500 个增量 | 151 | 49.53 MiB | 162 | 0.25 MiB |
| 短回复，300 个增量 | 31 | 0.82 MiB | 33 | 0.05 MiB |

写入次数基本不变（每 400ms 仍是一条 SQL，多出的是 run 起止的元数据行和批量 DELETE），写入字节降了 16～200 倍，并且不再随窗口大小增长，只与本轮事件量成正比（每个事件约 170 字节）。读取侧不变：每个线程每个进程只在第一次访问时载入一次窗口（原来读一行，现在读最多 2000 行，总字节相当）。

说明：这些写入对 Supabase 主要是入站流量、WAL 与 TOAST 重写的 IO。原来的大行每次 UPDATE 都会生成整份新版本（旧版本留给 VACUUM 回收），如果开了读副本、逻辑复制或 Realtime，还会按整份大小向外传输。改后这几项都随之下降。

## 测试

- 新增 [conversation-stream-persistence.test.ts](../tests/conversation-stream-persistence.test.ts)（真实 PGlite）：
  - 旧快照行原样回放（续看后缀、时间表、正文重建），只读不写；下一次写入后元数据行不再带 `events`，事件表 1..N 完整，`ts` 逐字一致，重载后再续看；
  - 回复中途进程死掉（不调 `close`）：重载后 `active=true`，`after` 续看只给缺失后缀，新页面从 run 起点跟上，时间表和重建正文一致，seq 接着往下发；
  - 元数据行最后一次写入丢失：从事件重放出 `finished`；
  - 事件表里的过期 running run 仍被标为 `error`；
  - 窗口外的行按批删除，表行数有界，关闭后只剩窗口内的行，重载可续看；
  - 每次 flush 只写新事件：一轮 602 个事件，元数据行最多写 4 次，追加字节不超过事件字节的 1.05 倍。
- [conversation-stream.test.ts](../tests/conversation-stream.test.ts) 原有 21 个用例不改断言，只让内存假库实现三个新方法；旧格式快照（排序、去重、内部空洞、无时间表）相关的用例继续通过。
- 新增用例在 PGlite 上执行 `0005_conversation_stream_events.sql`，校验列定义与启动建表一致、RLS 已开启。
- 另外在本机 Postgres 16 上手工验证了追加、续看、剪枝、重建正文，以及两个进程同时 `createStore` 不报错（未提交脚本）。
- `pnpm lint`、`pnpm typecheck` 通过；`pnpm test` 1411/1411 通过。

## 上线需要人工做的事

1. **建表（推荐上线前手工执行）**：在 Supabase SQL Editor 执行 `supabase/migrations/0005_conversation_stream_events.sql`。不执行也行，服务启动会自动建表（并发冲突已忽略）；手工建表可以让 RLS 一起生效，自动建表不会开 RLS。编号用 0005，是为了排在安全加固 PR #30 的 `0004_shares_private.sql` 之后；两者互不依赖，执行顺序不影响结果。
2. **确认身份**：服务端 `DATABASE_URL` 用的角色要么是表属主，要么带 BYPASSRLS（Supabase 默认的 `postgres` 角色满足），否则开启 RLS 后读写会被挡。
3. **无需数据迁移**：旧线程的快照在下一次写入时自动搬进新表。
4. **观察**：上线后看 Supabase 的数据库写入 / 磁盘 IO 与 `records` 表膨胀，以及日志里 `conversation.stream.flush` / `conversation.stream.prune` 是否报错。
5. **回滚注意**：回滚到旧版本后，已被新版本改写过的线程，元数据行里没有 `events`，旧代码只会看到空回放窗口（游标取元数据里的 `seq`，可能落后）。影响只限断线续看与 `rebuiltMessages` 兜底；正文归档 `conversation_messages` 不受影响。回滚后可以 `DROP TABLE conversation_stream_events` 清理。

## 可选的后续

- 把 flush 间隔从 400ms 拉长到 1～2 秒，写入次数还能再降 60%～80%，代价是崩溃时最多丢这段时间的增量（续看会触发 reset 重放）。
- 账本可以在入库前合并相邻的小增量（类似 `coalesce-text.ts`），事件数与行数能再降一个量级，但这会改变 SSE 的 seq 粒度，需要单独评估客户端。
