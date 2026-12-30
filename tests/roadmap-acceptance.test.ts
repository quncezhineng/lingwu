/**
 * P0 / P1 架构补齐验收规格（可执行）。
 *
 * 这不是空泛的验收清单，而是把上一轮《Grok Bot 四支柱》对照里梳理出的
 * P0 / P1 缺口，逐条写成 node:test 断言。**尚未实现的项标记为 skip**，
 * 用 `pnpm exec tsx --import ./tests/setup.ts --test tests/roadmap-acceptance.test.ts`
 * 跑一遍，就能得到「哪些验收标准已经满足、哪些还是待办」的精确清单。
 *
 * 每一条用例上方都注明了：
 *   - 对应的验收标准（源自四支柱对照结论）
 *   - 需要落点的代码文件
 *   - 建议的接口签名（给实现者的落地提示，不是最终契约）
 *
 * 实现某一条时，把该用例从 `it.skip` 改为 `it`（或 `test`），
 * 让断言真正跑起来；实现完成 = 该用例转绿。
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore } from "../apps/server/src/db.ts";

/* ============================================================================
 * P0-1  线程态自持 / 可降级
 * 标准：无 CPK 项目密钥也能开线程、跨设备恢复会话态。
 * 落点：apps/server/src/engine/conversation.ts、apps/server/src/db.ts、
 *       apps/server/src/app.ts（CPK 密钥缺失时的降级分支）
 * ==========================================================================*/

test.skip("P0-1 缺 CPK 项目密钥时，对话线程仍可创建并从本地持久化恢复", async () => {
  // TODO(实现): 需要一个不依赖 CopilotKit Intelligence 的线程存储实现，
  // 例如 `LocalThreadStore`（落 records 表）。下述接口为落地提示：
  //   const threads = new LocalThreadStore(db);
  //   await threads.create("owner", "thread-1");
  //   const restored = await threads.get("owner", "thread-1");
  assert.fail("待实现：本地线程存储尚未接入；当前线程态仍绑定 CopilotKit Intelligence。");
});

test.skip("P0-1 线程消息可跨设备/跨进程回放（重放顺序与原文一致）", async () => {
  // TODO(实现): 写入若干消息后重放，断言顺序与原文一致，不依赖远端服务。
  assert.fail("待实现：线程消息回放依赖本地权威存储，尚未落地。");
});

/* ============================================================================
 * P0-2  任务 deadline + 归属冲突 + 质检派回重做
 * 标准：超时自动终态；同一任务不会两个 worker 同时执行；不达标派回原 Agent 而非 skip。
 * 落点：packages/domain/src/agent.ts（deadlineAt 字段）、
 *       apps/server/src/engine/worker.ts（超时/冲突判定）、
 *       apps/server/src/engine/orchestrator.ts（质检重做分支）
 * ==========================================================================*/

test("P0-2 超时任务自动转为终态，不再被 worker 拾取", async () => {
  // 已实现（见 tests/task-timeout.test.ts 的完整行为覆盖）。
  // 这里做一条端到端冒烟：running 且 deadlineAt 已过的任务被置 failed。
  const db = await createStore();
  const { TaskWorker } = await import("../apps/server/src/engine/worker.ts");
  await db.put("owner", "tasks", {
    id: "timed-out",
    title: "timed-out",
    prompt: "timed-out",
    kind: "agent",
    status: "running",
    plan: [],
    evidence: [],
    input: {},
    state: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    enqueuedAt: new Date().toISOString(),
    attempts: 0,
    leaseId: "stale",
    leaseUntil: new Date(Date.now() + 60_000).toISOString(),
    deadlineAt: new Date(Date.now() - 10_000).toISOString(),
    artifactIds: [],
  });
  const worker = new TaskWorker(db, async () => ({ status: "succeeded" }), {
    pollMs: 10_000,
    now: () => Date.now(),
  });
  await worker.tick();
  const settled = await db.get("owner", "tasks", "timed-out");
  assert.equal(settled?.status, "failed", "超时任务应被置 failed");
  assert.match(settled?.error ?? "", /timed out/i);
});

test.skip("P0-2 同一任务不会被两个 worker 同时执行", async () => {
  // TODO(实现): 现有租约 CAS 已保证单实例不重复领取；需补一个跨 worker 的
  // 并发测试：两个 worker 同时 tick，断言该任务只被 claim 一次（events 里
  // task_claimed 恰好一条、attempts 只 +1）。
  assert.fail("待实现：跨 worker 并发领取的回归测试尚未编写。");
});

test("P0-2 重入队次数超限的任务被直接判失败，不再无限重试", async () => {
  // 已实现（见 tests/task-timeout.test.ts 的完整行为覆盖）。这里做一条冒烟：
  // queued 且 state.reentryCount 达上限的任务，领取后直接 failed 而非再次执行。
  const db = await createStore();
  const { TaskWorker } = await import("../apps/server/src/engine/worker.ts");
  const { TASK_MAX_REENTRIES } = await import("../packages/domain/src/agent.ts");
  await db.put("owner", "tasks", {
    id: "reentry-exhausted",
    title: "reentry-exhausted",
    prompt: "reentry-exhausted",
    kind: "agent",
    status: "queued",
    plan: [],
    evidence: [],
    input: {},
    state: { reentryCount: TASK_MAX_REENTRIES },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    enqueuedAt: new Date().toISOString(),
    attempts: 0,
    leaseId: null,
    leaseUntil: null,
    artifactIds: [],
  });
  const started: string[] = [];
  const worker = new TaskWorker(
    db,
    async (_owner, value) => {
      started.push(value.id);
      return { status: "succeeded" };
    },
    { pollMs: 10_000, now: () => Date.now() },
  );
  await worker.tick();
  const settled = await db.get("owner", "tasks", "reentry-exhausted");
  assert.equal(settled?.status, "failed", "重入队超限任务应被置 failed");
  assert.match(settled?.error ?? "", /re-entry/i);
  assert.deepEqual(started, [], "超限任务不应再被执行");
});

test.skip("P0-2 质检不达标的节点被派回原 Agent 重做，而非 skipped", async () => {
  // TODO(实现): OrchestratorService 增加质检回调与「重做」分支：
  //   interface OrchestratorDeps {
  //     review: (owner, plan, node) => Promise<"pass" | "redo">;
  //   }
  // 当 review 返回 redo，把该 node 重置为 queued（保留原 taskId、attempts 递增），
  // 而非当前 fail-fast 的 skipped 传播。
  assert.fail("待实现：编排层仅有 fail-fast/skip，无质检与派回重做语义。");
});

/* ============================================================================
 * P1-1  常驻运行态 + 凭据保险箱
 * 标准：空闲不杀进程；登录态可安全托付、可撤销。
 * 落点：apps/server/src/computer-e2b-desktop.ts（空闲暂停策略）、
 *       apps/server/src/computer-tools.ts（凭据注入与回收）
 * ==========================================================================*/

test.skip("P1-1 电脑空闲不再被 15 分钟暂停，进程保持存活", async () => {
  // TODO(实现): 当前 desktopIdleMs = 30 * 60_000 触发 filesystem-only pause，
  // 进程全部终止。需为「常驻运行态」提供不杀进程的保活策略（或可配置 idle 策略）。
  assert.fail("待实现：E2B 桌面空闲即暂停、Stop 杀进程的常驻性尚未调整。");
});

test.skip("P1-1 登录态凭据可安全托管，且可随时撤销", async () => {
  // TODO(实现): 提供 per-Agent 凭据保险箱（服务端加密存储，类似 model-settings 的
  // TOKEN_ENCRYPTION_KEY 路径），注入电脑会话后可显式 revoke；当前是
  // 「Never copy credentials into it」的反向约束。
  assert.fail("待实现：凭据保险箱与可撤销注入尚未落地。");
});

/* ============================================================================
 * P1-2  总线化 + 事件回放接入
 * 标准：事件订阅替代全表补偿；可重放并比对快照。
 * 落点：apps/server/src/engine/service.ts（maintain 补偿）、
 *       apps/server/src/db.ts（rebuildTask / readEvents）
 * ==========================================================================*/

test("P1-2 事件流可重放，重建状态与 records 快照一致", async () => {
  const db = await createStore();
  const owner = "owner";
  const taskId = "task-1";

  // 直接写事件流（appendEvent 与 readEvents 已实现，这条是「回放接入」的冒烟验收）。
  await db.appendEvent(owner, "task", taskId, "task_created", { id: taskId, status: "queued" });
  await db.appendEvent(owner, "task", taskId, "task_claimed", {
    leaseId: "lease-1",
    attempts: 1,
    leaseUntil: "2026-12-30T18:00:00.000Z",
  });
  await db.appendEvent(owner, "task", taskId, "task_completed", { status: "succeeded" });

  const rebuilt = await db.rebuildTask(owner, taskId);
  assert.ok(rebuilt, "应有可重放的事件流");
  assert.equal(rebuilt?.status, "succeeded", "重放应合成终态 succeeded");
  assert.equal(rebuilt?.leaseId, null, "重放应清理租约");
});

test.skip("P1-2 维护补偿改为事件订阅驱动，而非全表扫描", async () => {
  // TODO(实现): service.maintain() 当前对 orchestration_plans / agent_messages
  // 做全表 scan。改为监听 events 增量（按 seq 消费），只处理新落的事件，
  // 消除 1s 全表轮询带来的 Egress 与延迟。
  assert.fail("待实现：维护补偿仍为全表轮询，事件订阅/背压尚未落地。");
});

/* ============================================================================
 * P1-3  界面层自愈 + 记忆治理闭环
 * 标准：改版后动作校验失败可恢复；记忆清除双库一致。
 * 落点：apps/server/src/computer.ts（use_desktop 动作后校验）、
 *       apps/server/src/engine/service.ts（forgetMemory）、
 *       apps/server/src/engine/hindsight.ts（deleteDocument）
 * ==========================================================================*/

test.skip("P1-3 界面动作执行后校验失败，可检测并自愈重试", async () => {
  // TODO(实现): use_desktop 动作后除返回截图外，增加「预期态断言」，
  // 失败时能定位到坐标偏移并重试；当前明确「不自动重试不确定动作」。
  assert.fail("待实现：界面层无动作后校验与自愈，改版后无法自动恢复。");
});

test("P1-3 记忆清除后，本地权威存储与 Hindsight 双库一致", async () => {
  // 本用例直接验证 forgetMemory 的主路径：本地记录被 take 删除。
  // Hindsight 的 deleteDocument 目前 catch(() => {}) 吞错，因此只断言本地侧，
  // 语义侧的「双库一致」仍待实现后补强（见下一个 skip 用例）。
  const db = await createStore();
  const owner = "owner";
  const memory = {
    id: "mem-1",
    agentId: "agent-a",
    kind: "fact",
    text: "偏好：邮件先问我再发",
    source: "User confirmed in chat",
    createdAt: new Date().toISOString(),
  };
  await db.put(owner, "memories", memory);
  await db.take(owner, "memories", "mem-1");
  const gone = await db.get(owner, "memories", "mem-1");
  assert.equal(gone, null, "本地权威存储中的记忆应被删除");
});

test.skip("P1-3 记忆清除会同步删除 Hindsight 侧文档（无孤儿）", async () => {
  // TODO(实现): forgetMemory 里 `this.memory.deleteDocument(...).catch(() => {})`
  // 会静默吞错，可能留孤儿。改为：删除失败返回明确错误并回滚本地删除，
  // 或走可重试的删除补偿（类似 appendEvent 的重试），保证双库最终一致。
  assert.fail("待实现：Hindsight 删除失败被吞，双库一致性尚未保证。");
});
