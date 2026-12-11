# 变更说明：bot 邮箱第一阶段（2026-12-11）

依据：[技术方案-bot邮箱第一阶段-实现说明书](./技术方案-bot邮箱第一阶段-实现说明书.md)（下称「说明书」）。

一句话：每个 bot 可以申领一个自己的发件地址（`agent.invstbot.com` 下）。用户在和这个 bot 的单聊里要求发信时，bot 只能起草，用户在 App 的复核页确认后，才经 Cloudflare Email Service 发出。**总开关 `AGENT_MAIL_ENABLED` 默认关闭**，关闭时线上行为与改动前完全一致。

## 1. 用户能看到的变化（仅在开关打开后）

- 连接库多了一张「bot 邮箱」卡片。连接后把它分配给某个 bot，这个 bot 的「连接」页会出现「bot 邮箱地址」卡片，可以申领、停用地址。
- 地址格式：`bot+<名字>.<用户码>@agent.invstbot.com`。名字由用户起，2–20 位小写字母、数字或单个连字符，有保留词；用户码是每个用户固定的 6 位随机码。地址停用后永不再分配。
- 单聊里 bot 多了一个工具 `draft_email`，只生成待复核的草稿，对话里显示「打开复核」卡片。
- 复核页显示「发件地址」，确认后显示发送回执（message id、已送达、排队、退回、被拦截）。
- 频道、后台任务、定时任务都不能用 bot 邮箱发信。

## 2. 服务端

| 文件 | 变更 |
|---|---|
| `apps/server/src/config.ts` | 新增 `AgentMailConfig`、`readAgentMailConfig`、`agentMailConfig`；`Config.agentMail`、`Config.connectorAgentScopeEnforced`。live 模式下开了总开关却没有 `CF_ACCOUNT_ID` / `CF_EMAIL_SENDING_TOKEN` 时拒绝启动。 |
| `apps/server/src/agent-mail/addresses.ts`（新） | 地址模型、名字规则和保留词、申领（全局索引 `insertIfAbsent`，并发只成功一个）、停用（留墓碑）、按 `deletedAgentIds` 停用被删 bot 的地址。 |
| `apps/server/src/agent-mail/permissions.ts`（新） | `agentConnectorAllowed`：bot 邮箱永远按 bot 的 `installedConnectors` 判断；其他连接只在 `CONNECTOR_AGENT_SCOPE_ENFORCED=true` 时才按分配判断。 |
| `apps/server/src/agent-mail/quota.ts`（新） | 按北京时间切日的日限额（每用户、每 bot、新收件人数），乐观并发写入；停发名单；已发联系人记录。 |
| `apps/server/src/agent-mail/routes.ts`（新） | `GET/POST /api/agent-mail/addresses`、`POST /api/agent-mail/addresses/:agentId/retire`、`GET /api/agent-mail/handle-check`、`GET /api/agent-mail/suppressions`、`DELETE /api/agent-mail/suppressions/:address`。开关关闭时全部 404。 |
| `apps/server/src/mail-senders.ts`（新） | bot 邮箱发信方：起草时定发件身份（只接受单聊或用户本人从 App 发起），确认前复查身份与分配，确认后占额度，再调用 Cloudflare；退回、被拦截的地址进停发名单；审计。没有 Cloudflare 凭据的示例模式只在本地存为已发送。 |
| `packages/integrations/src/cloudflare-email.ts`（新） | Cloudflare Email Sending REST 客户端：单行字段和 `X-` 头校验、附件 base64、超时；网络异常和 5xx 视为「结果不确定」（`OutcomeUnknownError`，不重试）；4xx 按错误码分类。 |
| `packages/integrations/src/google.ts` | 导出 `singleLine`、`validateAttachments` 供复用，逻辑不变。 |
| `packages/domain/src/index.ts` | `emailDraftSchema` 加可选的 `sender: { type: "agent", agentId }`；`ActionProposal` 加可选的 `provider`、`senderAgentId`、`receipt`；新增 `EmailReceipt`。旧记录没有这些字段，按 Gmail 处理。 |
| `apps/server/src/actions.ts` | `propose` 多一个 `context`（来源和 agentId）；带 `sender` 的草稿走 bot 邮箱分支，hash 里包含发件身份。`decide` 对 bot 邮箱：确认前复查，claim 之后占额度，额度不够时把复核退回「待复核」并返回 429，不调用 Cloudflare。Gmail 和日历分支不变。 |
| `apps/server/src/app.ts` | 组装发信方并传给 `ActionService`；挂载 bot 邮箱路由；保存 Agent 空间时停用被删 bot 的地址；bot 邮件的确认按账号每分钟最多 5 次；`createApp` 新增可选的 `mailFetch`（测试用）。 |
| `apps/server/src/connectors/catalog.ts`、`service.ts` | 新连接「bot 邮箱」（`agentmail`，平台托管，工具 `my_address` 只读地址）；开关关闭时不出现在连接库；`invokeConnection` 按调用方 bot 检查分配；`connectionGuidance` 只列出当前 bot 能用的连接，并改了说明文字。 |
| `apps/server/src/engine/conversation.ts` | 单聊注册 `draft_email`（开关打开时才注册）：只在本轮最后一条消息是用户发的、且当前线程属于某个 bot 时可用；agentId 从线程反查，模型不能指定。系统提示加了一句用法和禁止事项。`use_connection` 带上当前 bot。 |
| `apps/server/src/engine/channel-chat.ts`、`engine/model.ts` | `use_connection` 带上成员 / 任务所属 bot；后台任务的连接说明按 bot 过滤。没有新增发信工具。 |
| `apps/server/src/db.ts` | `allOwners()` 排除 `system:` 开头的平台内部 owner（地址全局索引用的是 `system:agentmail`）。 |

## 3. 移动端

| 文件 | 变更 |
|---|---|
| `apps/mobile/src/bot-pages/agent-mail.tsx`（新） | bot 的「bot 邮箱地址」卡片：申领、显示收件人看到的地址、二次确认后停用。服务端 404 时整张卡片不显示。 |
| `apps/mobile/src/bot-pages/connectors.tsx` | 分配了「bot 邮箱」连接时显示上面的卡片。 |
| `apps/mobile/src/chat.tsx`、`tool-step.tsx` | `draft_email` 的步骤卡片和「打开复核」按钮。 |
| `apps/mobile/src/details.tsx` | 复核页对 bot 邮件显示「发件地址」，并显示发送回执；从复核页「修改」再提交时保留 `sender`。 |
| `apps/mobile/src/approval-card.tsx` | bot 邮件的提示文案和发件地址行。 |
| `apps/mobile/src/i18n/locales/{zh-Hans,en}/*.ts` | 新增文案键。 |

## 4. 配置（只写变量名，不含任何值）

`.env.example` 和 `render.yaml`（`lingwu-api`，全部 `sync: false`）新增：

- `AGENT_MAIL_ENABLED`（默认 false）
- `AGENT_MAIL_DOMAIN`（默认 `agent.invstbot.com`）
- `AGENT_MAIL_FROM_MODE`（`plus` 或 `plain`，默认 `plus`）
- `CF_ACCOUNT_ID`、`CF_EMAIL_SENDING_TOKEN`
- `CONNECTOR_AGENT_SCOPE_ENFORCED`（默认 false）

只在 `.env.example` 里列出、需要时再配：`AGENT_MAIL_INBOUND_LOCAL`、`CF_API_BASE`、`AGENT_MAIL_DAILY_PER_USER`（20）、`AGENT_MAIL_DAILY_PER_AGENT`（10）、`AGENT_MAIL_NEW_RECIPIENTS_PER_DAY`（5）、`AGENT_MAIL_MAX_RECIPIENTS`（5，上限 50）、`AGENT_MAIL_TIMEOUT_MS`（15000）。

## 5. 存储

全部沿用 `records` 表，没有表结构变更，也不需要迁移。新增 kind：`agentmail-profile`、`agentmail-addresses`、`agentmail-index`（owner 为 `system:agentmail`）、`agentmail-user-codes`（同上）、`agentmail-quota`、`agentmail-suppressions`、`agentmail-contacts`。`actions` 记录多了可选字段 `provider`、`senderAgentId`、`receipt`。

## 6. 测试

Cloudflare 一律用注入的 fetch 桩，测试不发出任何真实邮件。

- `tests/agent-mail.test.ts`（新）：名字规则、保留词、地址不复用、按删除墓碑停用；连接按 bot 分配；Cloudflare 请求体与各类返回的分类；日限额与回滚；只能从单聊或 App 起草、任务来源被拒、bot 不匹配被拒、未分配被拒、收件人过多被拒；确认后只发一次、回执、停发名单；结果不确定不重试且额度照算、明确拒绝时归还额度；地址变更或取消分配后确认被拒；示例模式本地保存；开关关闭时连接库不显示；`my_address`；配置默认值与非法值；`edit()` 依赖的重新解析保留 `sender`。
- `tests/agent-mail-api.test.ts`（新）：开关关闭时所有路由和带 `sender` 的起草都是 404；经 HTTP 申领、起草、确认，发件人正确；每分钟第 6 次确认被限流且没有发出；删除 bot 后地址停用。
- `tests/conversation-draft-email.test.ts`（新）：单聊里 `draft_email` 只生成待复核记录、不发信；不属于 bot 的线程被拒；开关关闭时不提供这个工具。
- `tests/config.test.ts`：默认关闭；live 模式打开开关但缺凭据时拒绝启动。

## 7. 与说明书的差异

1. **Gmail 发信代码没有搬家**。说明书 T6 计划把 `workspace.ts` 里的 Gmail 执行逻辑抽到统一的发信方注册表；实际只把 bot 邮箱做成独立的发信方（`mail-senders.ts`），`ActionService` 按 `provider === "agentmail"` 分流，Gmail 仍走原来的 `workspace.execute`。这样 Gmail 和日历的代码一行没动，回归风险最小；以后加第三种发信方时再统一。
2. 说明书计划拆成 `agent-mail-addresses`、`cloudflare-email`、`agent-mail-quota` 等多个测试文件，并扩展 `actions.test.ts`、`app-connectors.test.ts`；实际合并进 `tests/agent-mail.test.ts`，覆盖面相同，现有测试文件除 `config.test.ts` 外没有改动。
3. `invokeConnection` 没有加新参数，而是在它已有的 `deps` 里加了可选的 `agentId`。
4. 审计没有新增 `auditEvent` 函数，而是在 `app.ts` 里组装一个只需要 `userId` 的闭包，传给发信方和路由。
5. 额外加了停发名单的查询和移除接口（`/api/agent-mail/suppressions`），移动端暂时没有界面。
6. 申领名字的实时可用性检查接口已提供（`handle-check`），移动端暂时只在提交后显示服务端的错误。
7. 附件沿用现有上限（最多 10 个，每个 10 MB，总共 20 MB），没有另设 5 个的上限。
8. `agentmail-quota` 30 天清理（说明书标为可选）没有做。

## 8. 上线前需要用户做的事

见 PR 描述，以及说明书第 6 节「发布步骤」。代码合并后开关保持关闭，不影响线上。
