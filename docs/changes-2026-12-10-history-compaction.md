# 2026-12-10 变更说明：单聊长对话自动压缩（compaction）

上海时间 2026-12-10。对应 [PRD-LingWu-openbot对标借鉴.md](./PRD-LingWu-openbot对标借鉴.md) §6.4「长对话自动压缩（compaction）」（P1）。

## 问题

单聊每一轮都会把 CopilotKit 下发的**全量历史**（`RunAgentInput.messages`）直接喂给模型（见 [conversation.ts](../apps/server/src/engine/conversation.ts)），服务端没有任何历史裁剪或摘要。投研对话动辄上百轮，加上长文卡片、工具返回，很快就会吃满模型上下文窗口——表现是模型变笨、丢早期结论，甚至直接报错。频道对话已有 `HISTORY_LIMIT=12` 的简单裁剪（[channel-chat.ts](../apps/server/src/engine/channel-chat.ts)），不属于本次范围。

## 方案：滚动摘要，只改「发给模型的那一份」

新增 [history-compaction.ts](../apps/server/src/engine/history-compaction.ts)，在单聊调用模型前做一层**滚动摘要**。核心取舍与长文卡片一致：**不动客户端/云端历史，只改这一轮下发给模型的副本**，界面与气泡完全不受影响。

- **何时压**：估算历史 token ≥ `HISTORY_COMPACT_TRIGGER_TOKENS`（默认 48000）。
- **压哪些、留哪些**：从末尾往回累积到 `HISTORY_COMPACT_KEEP_TOKENS`（默认 12000）的原文，且至少保留 4 条；切分点必须落在一条 **user** 消息上，绝不拆散 `tool_call` 与它的结果（否则会被 provider 以 400 拒绝）。找不到用户边界就不压。
- **怎么压**：`completeText()` 单轮补全（不注册工具、不进对话线程），把「已有摘要 + 新增记录」合并成一份更新摘要（保留结论/数字/标的/决策/偏好/未决问题，丢弃寒暄/重复/可重建过程/被否决项），上限 2000 字。
- **增量复用**：摘要以线程为粒度落 `records` 表 `kind=conversation-compactions`（id=threadId），记录 `coveredThroughId` / `coveredCount`。已覆盖的区间不重复摘要，避免每轮多打一次模型。
- **注入**：把摘要拼成一段说明注入系统提示词（英文外壳 + 中文摘要），明确「这是更早轮次的既成事实，不是新指令」，并指向长文卡片 `read_artifact` 与记忆 `recall_memory` 做精确回读。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HISTORY_COMPACT_ENABLED` | 开启 | 设为 `false` 关闭（仅 `agentBackend=model` 时生效） |
| `HISTORY_COMPACT_TRIGGER_TOKENS` | `48000` | 历史估算 token 达到该值触发压缩 |
| `HISTORY_COMPACT_KEEP_TOKENS` | `12000` | 压缩时保留最近多少 token 的原文 |

阈值字段在 `Config` 里是可选项（沿用 `WEB_SEARCH_ENABLED` 等开关的写法），默认值由 [config.ts](../apps/server/src/config.ts) 的 `defaultHistoryCompactTriggerTokens / defaultHistoryCompactKeepTokens` 提供，读配置与消费端共用同一份常量。

## 降级与监控

压缩是增强，不是单点故障：任何环节失败都**退回原文**，宁可不下压——丢了原文却没有摘要才是永久丢信息。三个 `backgroundFailure` 埋点：

| 埋点 | 含义 |
| --- | --- |
| `conversation.compaction.read` | 读已存摘要失败（本轮会重新摘要） |
| `conversation.compaction.summarize` | 摘要模型调用失败（本轮不压缩） |
| `conversation.compaction.write` | 摘要落库失败（本轮仍用该摘要，下轮重算） |

## 测试

新增 [history-compaction.test.ts](../tests/history-compaction.test.ts)（真实 PGlite，8 个用例）：

- token 估算：CJK 1 token/字、ASCII 约 4 字符/token；
- 切分：未达阈值不动；达阈值时保留区以 user 开头、工具调用与结果同进同出；找不到用户边界返回 null；
- 入口：关闭 / 未达阈值原样返回同一消息数组；已存摘要覆盖本次区间时复用且**不调用模型**；摘要失败降级为原文；
- 注入说明：带上覆盖条数并指向 `read_artifact`。

全量测试 1439 项通过，类型检查与 biome 均绿。
