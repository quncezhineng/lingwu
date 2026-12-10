# 2026-12-11 变更说明：对话自动沉淀记忆的可控性

上海时间 2026-12-11。承接 [记忆系统技术架构.md](./记忆系统技术架构.md) §5.5 / §5.6 的「每轮对话结束自动沉淀记忆」。

## 问题

自动沉淀此前是**无条件**的：单聊每轮模型回复结束、频道每轮对话结束，都会把这一轮值得复用的内容写进记忆库。用户侧只有「查看 / 编辑 / 删除」，既没有开关，也分不清哪些记忆是自动写的、哪些是自己手动加的——隐私敏感或只想手动维护记忆的用户无法阻止灵悟自动记事。

## 方案：四层可控

| 层 | 位置 | 作用 |
| --- | --- | --- |
| ① 服务端总闸 | `config.ts`（`MEMORY_SETTLE_ENABLED`，默认开启） | 关闭后单聊与频道都不再自动沉淀，对用户只读 |
| ② 按归属静音名单 | `settings` 表（id=`memory-settle`） | 用户逐个关闭某 Agent / 某频道的自动沉淀 |
| ③ 来源标注 | `AUTO_MEMORY_TAG = "自动沉淀"`（`packages/domain`，前后端共用） | 自动记忆带 `tags`，手动路径不带，用于区分与清理 |
| ④ 一键清理 | `AgentService.purgeAutoMemories` | 只清自动记忆，逐条走 `forgetMemory` 同步删 Hindsight，可按归属限定 |

执行顺序：总闸关闭 → 跳过；归属被静音 → 跳过；否则整理候选并带 `AUTO_MEMORY_TAG` 落库。

## 服务端改动

- [config.ts](../apps/server/src/config.ts)：`Config.memorySettleEnabled?`，`MEMORY_SETTLE_ENABLED !== "false"`。
- [memory-settle.ts](../apps/server/src/engine/memory-settle.ts)：`AUTO_MEMORY_TAG`（从 domain 复出）、`MEMORY_SETTLE_SETTINGS_ID`、`readMutedMemorySettleKeys()`、`isMemorySettleMuted()`。
- [service.ts](../apps/server/src/engine/service.ts)：`purgeAutoMemories(owner, key?)`。
- [routes.ts](../apps/server/src/engine/routes.ts)：`GET/POST /memory-settle`、`POST /memory-settle/purge`。
- [conversation.ts](../apps/server/src/engine/conversation.ts)（单聊）、[channel-chat.ts](../apps/server/src/engine/channel-chat.ts)（频道）：自动沉淀入口加总闸 + 静音判断，落库带 `AUTO_MEMORY_TAG`。

## 前端改动

[preferences-screen.tsx](../apps/mobile/src/preferences-screen.tsx)：记忆页顶部新增「自动沉淀记忆」面板——总闸状态说明、按本页归属的开关（复用自绘 `Toggle`）、带二次确认的「清理自动记忆」；自动沉淀的记忆卡片右下角打「自动沉淀」来源标。Agent 记忆页与频道记忆页（传入 `agentId`）显示开关，账户级全局页只提供「清理全部自动记忆」。

文案见 [zh-Hans/app.ts](../apps/mobile/src/i18n/locales/zh-Hans/app.ts)、[en/app.ts](../apps/mobile/src/i18n/locales/en/app.ts) 的 `preferences.settle*` / `preferences.autoTag`。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MEMORY_SETTLE_ENABLED` | 开启 | 设为 `false` 时关闭全部自动沉淀 |

## 测试

新增 [memory-settle.test.ts](../tests/memory-settle.test.ts)（4 个用例）：静音名单读写与归属判断；`purgeAutoMemories` 只删带标记的、按归属限定、同步删 Hindsight；路由读状态 / 写静音 / 按归属与全量清理；总闸关闭时 `enabled=false`。[config.test.ts](../tests/config.test.ts) 新增 `MEMORY_SETTLE_ENABLED` 解析用例。
