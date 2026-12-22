# 邮件任务停在「正在进行任务分析…」检查报告

- 检查日期：2026-12-22（上海时间）
- 仓库：`https://github.com/quncezhineng/lingwu`
- 代码基线：`origin/multi-agnet`，提交 `bb79f8ff8ea98d8e70ea6c983a50ba4fd5557930`（`git fetch origin` 后与本地 `multi-agnet` 一致）
- 截图：`/cursor/stores/bc-6a9ed0f5-8ab5-4b44-960f-a2a43eaf4932/internal/email-task-spinner.png`
- 范围：只读代码，并做本地复现。未改产品代码，未提交、未推送、未开 PR。
- 未使用已关闭未合并的 PR #33，也未使用分支 `cursor/bot-email-phase1-cf00`。

> **修复状态（2026-12-22 更新）**：本报告是当时的只读诊断快照，正文描述的是修复前的行为。第 8 节第 2～6 条已按建议实现，详见 [timeline.md](./timeline.md) 的「2026-12-22 · 修复邮件任务停在『正在进行任务分析…』」。第 1、7 条属线上核对，仍需人工确认。因此正文中提到的 `taskStepCount` 引用现已被 `taskAnalysisView` 取代。

## 1. 截图状态对应哪段界面、哪条任务状态

截图是智能体单聊页，不是邮箱收件箱页。输入框占位是「发消息给 红利策略分析师…」，消息列表底部有一张带转圈的提示卡：

- 主文案「正在进行任务分析…」
- 副标题「邮件回复：分析红利市场」
- 右侧「0/4 步」

这张卡由 `apps/mobile/src/chat.tsx` 渲染 `TaskAnalysisCard`。数据来自工作区轮询 `GET /api/agent` 返回的 `tasks`，按当前对话 `threadId` 过滤后，取第一条状态属于 `queued` / `running` / `waiting_approval` / `waiting_input` 的任务。

对应代码：

- 文案：`apps/mobile/src/i18n/locales/zh-Hans/chat.ts` 的 `chat.taskAnalysisInProgress`、`chat.taskAnalysisSteps`
- 卡片：`apps/mobile/src/task-analysis-card.tsx` 的 `TaskAnalysisCard`
- 是否显示、进度怎么算：`apps/mobile/src/task-analysis-logic.ts` 的 `TASK_ANALYSIS_ACTIVE`、`taskStepCount`
- 单聊接入：`apps/mobile/src/chat.tsx` 中 `threadTasks`、`analysisTask`、`analysisStepProgress`，以及消息列表末尾渲染卡片的位置
- 轮询：`apps/mobile/src/agent-workspace.tsx`。存在活跃任务时约每 3 秒拉一次 `/api/agent`

因此，截图能确定的界面事实是：

1. 当前对话线程上，至少有一条任务仍处于上述四种未终态之一。
2. 这条任务的标题是「邮件回复：分析红利市场」。本地复现确认，入站邮件创建任务时标题就是 `邮件回复：${subject}`，主题为「分析红利市场」时与截图完全一致。
3. 这条任务已有 4 步计划，且已成功步数为 0。

截图**不能**单独区分任务究竟是 `queued`、`running`、`waiting_input` 还是 `waiting_approval`。这四种状态都会显示同一句「正在进行任务分析…」。`failed` / `succeeded` / `cancelled` / `paused` 不会显示这张卡。

另外，`kind: "agent"` 的任务在创建时就会写入 4 步默认计划，且执行过程中不会逐步把某一步标成成功；只有 `finish_task` 走到 `AgentService.finish()` 时，才会一次性把 4 步都标成 `succeeded`。所以「0/4 步」只说明任务还没成功结束，**不能**说明它还停在“分析”这一步。

默认 4 步标题是：

1. Understand the outcome
2. Plan the work
3. Use connected tools
4. Return a result

## 2. 邮件进来后的代码路径

### 2.1 收信并创建任务

1. 服务商回调进入 `POST /api/agent-mail/inbound` 或 `POST /api/agent-mail/webhook`。
   - 文件：`apps/server/src/agent-mail/routes.ts` 的 `agentMailWebhookRoutes`
   - 挂载：`apps/server/src/app.ts`
2. `AgentMailService.handleWebhookInbound` 解析信封，再对每个收件人调用 `handleEnvelope`。
   - 文件：`apps/server/src/agent-mail/service.ts`
3. `handleEnvelope` 解析邮箱、做幂等、落库来信。只有判定为 `accepted` 的来信才会继续处理。默认收信策略是 `allowlist`；截图对应的任务已经出现，说明这封信当时被接受了。
4. `dispatchAccepted`：
   - `replyMode === "off"` 时只保存并通知，不创建任务。
   - 否则调用 `buildTaskPrompt` 组装提示词，再调用 `AgentService.createTask`。
   - 任务字段：`kind: "agent"`，`title: "邮件回复：…"`，`input.origin: "email"`，并带上 `mailboxId` / `threadId` / `messageId`。
   - 第 5 个参数把任务挂到该智能体的对话 `threadId` 上，所以卡片会出现在「红利策略分析师」单聊里。
   - 来信状态改为 `dispatched`，并记下 `taskId`。

### 2.2 任务入队

`AgentService.createTask`（`apps/server/src/engine/service.ts`）：

- 新任务状态是 `queued`
- `kind === "agent"` 时写入上面那 4 步，全部 `pending`
- 此时前端如果已经轮询到这条任务，就会显示截图中的「正在进行任务分析…」和「0/4 步」

本地复现（未启动 worker）得到的任务就是：

- 标题 `邮件回复：分析红利市场`
- `status: queued`
- `progress: 0/4`
- 来信 `status: dispatched`

### 2.3 worker 领取并执行

- API 进程在 `apps/server/src/index.ts` 里，当 `TASK_WORKER_ENABLED !== "false"` 时调用 `agent.start()`。
- 独立 worker 入口是 `apps/server/src/worker-entry.ts`。
- `TaskWorker.tick` / `TaskWorker.run`（`apps/server/src/engine/worker.ts`）按入队时间领取 `queued` 任务，把状态改成 `running`，然后调用 `AgentService.execute`。
- `execute` 对 `kind === "agent"` 走到 `executeModelTask`（`apps/server/src/engine/model.ts`）。
- 邮件任务还会注入邮箱工具，见同文件里对 `service.agentMail` 的处理，以及 `apps/server/src/agent-mail/tools.ts`。

`executeModelTask` 的结束条件：

- 没有可用模型：直接返回 `waiting_input`
- 模型调用 `finish_task`：`AgentService.finish()` 把任务标成 `succeeded`，4 步全部成功
- 模型调用 `ask_user`，或跑完却没有 `finish_task`：返回 `waiting_input`
- 模型调用需要审批的准备类工具：返回 `waiting_approval`
- 模型超时（5 分钟）或抛错：worker 把任务标成 `failed`

### 2.4 出结果

worker 每次跑完都会调用 `onTaskSettled`。若任务是邮件来源，会再调用 `AgentMailService.onEmailTaskSettled`：

- 仅当 `task.status === "succeeded"` 且 `task.result` 非空时，才把回复落成待批准草稿，来信改为 `drafted`
- 其他状态一律把来信标成 `failed`，错误文案默认「智能体处理失败」

前端卡片只在任务进入终态后消失。成功后，对话里的分析卡会去掉；回复草稿在智能体邮箱里，不在这张分析卡上展示。

现有测试 `tests/agent-mail.test.ts` 覆盖了收信建任务，但任务完成是手工改库后再调用 `emailTaskSettled`，**没有**真正跑 worker 和模型。

## 3. 卡在「正在进行任务分析」且 0/4 步，最可能停在哪

先排除一种容易误判的情况：正常执行中的邮件任务也会长时间显示「正在进行任务分析…」和「0/4 步」。因为：

- 界面文案不区分排队、执行、等待输入、等待审批
- agent 任务的 4 步在成功前一直是 0/4

所以，如果用户只看了很短一会儿，截图本身甚至可能只是任务还在跑。用户反馈是「一直转圈」「没有推进到结果」，这更像任务没有进入成功终态。

在看不到线上任务记录的前提下，按代码和本地复现，更可疑的停留点有三个。下面按“和截图吻合程度”排列，**都还不是已证实的线上根因**。

### 3.1 任务已创建，但仍是 `queued`，worker 没有领取

依据：

- 入站成功后任务立刻是 `queued` + 0/4，标题就是截图标题。本地已复现。
- `createApp()` 本身不启动 worker；要靠 `index.ts` 的 `agent.start()`，或独立 `worker-entry.ts`。
- worker 每个进程同时最多跑 3 个任务。若已有 3 个长时间 `running` 任务占满名额，新邮件任务会继续排队。
- 排队期间前端就会显示这张卡。

若线上 `/api/agent` 里该任务一直是 `queued`、`attempts` 为 0，就可以确认是这一类。

### 3.2 任务已被领取，但执行结束时没有 `finish_task`，停在 `waiting_input`

这是和邮件任务提示词特别相关的一条路径，本地已复现，但**尚未证明线上这次就是它**。

邮件任务提示词 `buildTaskPrompt` 要求模型：

> 如果需要回复，请直接输出给发件人的回复正文……如果不需要回复，只输出“无需回复”。

后台任务执行器却要求必须调用 `finish_task` 才算完成。模型如果按邮件提示词只输出正文、不调 `finish_task`，`executeModelTask` 会把任务设为：

- `status: waiting_input`
- `question: "The agent reached the end of this run without confirming completion..."`
- 计划仍是 0/4

本地用假模型复现：模型请求 1 次、不调用任何工具时，任务变成 `waiting_input`，进度仍是 0/4。

同一状态下还有两个会让界面继续转圈的问题：

1. `waiting_input` 被算进「分析中」，卡片继续显示「正在进行任务分析…」。
2. 邮件任务不是对话里的 `delegate_task` 工具结果，单聊消息列表不会渲染 `TaskThreadCard` / `QuestionCard`。用户在截图这个位置看不到“需要补充信息”，只能看到转圈。

另外，worker 在 `waiting_input` 时也会调用 `onEmailTaskSettled`。因为状态不是 `succeeded`，来信会被标成 `failed`。本地复现看到来信错误是「智能体处理失败」。如果线上邮箱里这封来信已经失败，而对话卡还在转，就和这条路径一致。

没有模型时也会立刻进入 `waiting_input`，本地同样复现到 0/4。线上若已能正常对话，这一条的可能性较低，但仍需用任务记录排除。

### 3.3 任务正在 `running`，模型还没结束

依据：领取后状态是 `running`，计划仍是 0/4，界面不变。

不太像“一直停住”的唯一解释：单次模型运行有 5 分钟超时，超时后任务应变成 `failed`，卡片应消失。若用户等待明显超过 5 分钟仍转圈，更应回头查 `queued` 或 `waiting_input`，或者查 worker 是否反复重试。这一点没有线上日志，不能排除短暂的 running。

## 4. 是前端没刷新、worker 没领取、分析失败但状态没更新，还是别的原因

| 判断 | 结论 | 依据 |
| --- | --- | --- |
| 前端完全没刷新 | 不太像唯一原因 | 卡片标题已经是邮件任务标题，说明前端至少成功拉到过这条任务。活跃任务存在时，工作区会约 3 秒轮询一次。 |
| 前端把未终态一直显示成“分析中” | 已确认的界面行为 | `queued` / `running` / `waiting_input` / `waiting_approval` 共用同一张卡。即使后端已停在等待输入，界面仍转圈。 |
| 任务没被 worker 领取 | 可能，未证实 | 代码允许任务停在 `queued`；本地在不启动 worker 时就是这个状态。缺少线上任务 `status` / `attempts` / worker 心跳。 |
| 分析或执行失败，但状态没更新 | 对“失败”本身不成立；对“没完成”成立 | 真正抛错时 worker 会把任务标成 `failed`，卡片应消失。更吻合的是：执行结束但没 `finish_task`，状态停在 `waiting_input`，界面却仍显示分析中。本地已复现这种状态组合。 |
| 其他 | 可能 | 任务停在 `waiting_approval`；或前端轮询中断后卡片留在旧数据上。都需要线上任务快照才能判断。 |

当前能确认的是：**截图对应的是一条已创建、尚未成功结束的邮件任务；界面把多种未完成状态都画成了“正在进行任务分析… 0/4 步”。**  
当前不能确认的是：线上这条任务此刻的真实 `status`。

## 5. 相关文件和函数

| 环节 | 文件 | 函数 / 符号 |
| --- | --- | --- |
| 入站路由 | `apps/server/src/agent-mail/routes.ts` | `agentMailWebhookRoutes` |
| 收信、建任务 | `apps/server/src/agent-mail/service.ts` | `handleWebhookInbound`、`handleEnvelope`、`dispatchAccepted`、`buildTaskPrompt` |
| 创建任务 | `apps/server/src/engine/service.ts` | `createTask` |
| 启动 worker | `apps/server/src/index.ts`、`apps/server/src/worker-entry.ts` | `agent.start()` |
| 领取与执行 | `apps/server/src/engine/worker.ts` | `TaskWorker.tick`、`TaskWorker.run` |
| 分发执行 | `apps/server/src/engine/service.ts` | `execute`、`finish`、`onTaskSettled` |
| 模型任务 | `apps/server/src/engine/model.ts` | `executeModelTask`、`set_plan`、`finish_task`、`ask_user` |
| 邮箱工具提示 | `apps/server/src/agent-mail/tools.ts` | `agentMailInstructions`、`createAgentMailTools` |
| 任务结束后写草稿 | `apps/server/src/agent-mail/service.ts` | `onEmailTaskSettled` |
| 注入回调 | `apps/server/src/app.ts` | `agent.emailTaskSettled = ...` |
| 工作区快照 | `apps/server/src/engine/service.ts` | `snapshot` |
| 前端轮询 | `apps/mobile/src/agent-workspace.tsx` | `AgentWorkspaceProvider`、`nextPollDelay` |
| 分析卡逻辑 | `apps/mobile/src/task-analysis-logic.ts` | `TASK_ANALYSIS_ACTIVE`、`taskStepCount` |
| 分析卡 UI | `apps/mobile/src/task-analysis-card.tsx`、`apps/mobile/src/chat.tsx` | `TaskAnalysisCard` |
| 现有测试 | `tests/agent-mail.test.ts` | 收信建任务；完成路径是手工 `completeEmailTask` |

## 6. 本地复现记录

环境：本机 sample 模式 + 临时库，不连线上数据。现有 `tests/agent-mail.test.ts` 7 条全部通过。

另外跑了 4 个对照场景，主题都用「分析红利市场」：

1. **只收信、不启动 worker**  
   任务标题 `邮件回复：分析红利市场`，`queued`，`0/4`，来信 `dispatched`。与截图标题和进度一致。

2. **启动 worker，但不配置模型**  
   任务变成 `waiting_input`，进度仍 `0/4`，问题是需要先配置模型。来信被标成 `failed` / 「智能体处理失败」。

3. **假模型只结束本轮、不调用 `finish_task`**  
   任务变成 `waiting_input`，进度仍 `0/4`，问题是 “without confirming completion”。来信同样被标成 `failed`。

4. **假模型调用 `finish_task`**  
   任务 `succeeded`，进度 `4/4`，来信 `drafted`，并生成 `awaiting_approval` 草稿。说明后半段出结果的代码在“模型正确结束任务”时是通的。

这些复现证明代码里存在上述停留状态，**不能**代替线上这条任务的真实状态。

## 7. 已确认与未确认

### 已确认

- 截图卡片是单聊里的后台任务分析卡，不是邮箱页自己的进度条。
- 「邮件回复：分析红利市场」就是入站邮件任务标题。
- 邮件任务创建后立刻是 `queued` + 默认 4 步全未完成，所以截图可以在 worker 尚未执行时出现。
- 「正在进行任务分析…」会覆盖 `queued`、`running`、`waiting_input`、`waiting_approval`。
- agent 任务在 `finish_task` 之前会一直显示 0/4。
- 模型不调用 `finish_task` 时，任务会停在 `waiting_input`，本地可复现。
- `onEmailTaskSettled` 会把非成功状态（含 `waiting_input`）的来信标成失败。本地可复现。
- 模型调用 `finish_task` 后，可以成功落草稿。本地可复现。
- 现有邮箱测试没有覆盖“收信后由 worker 真正跑完任务”。

### 未确认

- 线上这条任务的 `id`、`status`、`attempts`、`question`、`error`、`leaseUntil`。
- 线上 API 进程或独立 worker 当时是否在跑，`/api/agent` 里的 `worker.running` / `lastTickAt` 是什么。
- 当时是否已有其他任务占满 worker 的 3 个并发名额。
- 线上模型是否调用了 `finish_task`，还是只输出了正文。
- 用户等待了多久。若不足一次模型执行时间，截图也可能只是正常 running。
- 邮箱页里这封来信后来是 `dispatched`、`failed` 还是 `drafted`。
- 前端是否在卡片出现后停止了轮询。

要一锤定音，最少需要当时这条任务的服务端记录，以及来信状态。只看这张截图不够。

## 8. 如果要修，建议改哪里

这次不改代码。若后续要修，建议按这个顺序：

1. **先查线上任务状态，再改代码。** 看该用户工作区里标题为「邮件回复：分析红利市场」的任务：`status`、`attempts`、`question`、`error`，以及 worker 心跳。同时看来信是 `dispatched` 还是 `failed`。
2. **邮件任务提示词与结束条件对齐。** 改 `buildTaskPrompt`，明确要求用 `finish_task` 提交回复正文；不要再要求“直接输出正文”却不调用结束工具。也可在 `executeModelTask` 里对 `input.origin === "email"` 做兜底：本轮已有完整文本且未调用结束工具时，把该文本当作任务结果，而不是打成 `waiting_input`。
3. **`onEmailTaskSettled` 只处理终态。** `waiting_input` / `waiting_approval` 不应把来信标成失败。现在 worker 每次跑完都会调用它，函数注释里的“终态”和实际行为不一致。
4. **前端不要把等待输入画成分析中。** `chat.tsx` 的分析卡应区分 `queued` / `running` / `waiting_input` / `waiting_approval`。邮件任务停在等待输入时，应在对话里给出问题或失败原因，而不是一直转圈。
5. **进度展示不要暗示 agent 任务正在逐步完成。** 在步骤真正推进之前，0/4 容易被理解成卡在第一步。
6. **补测试。** 在 `tests/agent-mail.test.ts` 增加：收信后 worker 执行；模型不调用 `finish_task`；无 worker；无模型。不要再用手工改库代替整条执行链。
7. **部署核对。** 确认线上 `TASK_WORKER_ENABLED` 与实际 worker 进程。`render.yaml` 里这项是 `"true"`，但这不能证明事发时进程一定在领取任务。

## 9. 建议的线上核对清单

1. 打开该用户 `/api/agent`，找到 `title = 邮件回复：分析红利市场` 的任务，记录 `status`、`attempts`、`question`、`error`、`updatedAt`。
2. 看同一响应里的 `worker.running` 和 `worker.lastTickAt`。
3. 打开对应智能体邮箱会话，看来信状态和错误信息。
4. 若任务是 `queued` 且 `attempts = 0`，先查 worker 是否在跑、是否被其他任务占满。
5. 若任务是 `waiting_input`，看 `question` 是缺模型，还是 “without confirming completion”。
6. 若任务是 `failed`，截图就不该继续转圈；若仍转圈，再查前端是否拿到了新快照。
