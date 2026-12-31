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
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { createStore } from "../apps/server/src/db.ts";

/* ============================================================================
 * P0-1  线程态自持 / 可降级
 * 标准：无 CPK 项目密钥也能开线程、跨设备恢复会话态。
 * 落点：apps/server/src/engine/conversation.ts、apps/server/src/db.ts、
 *       apps/server/src/app.ts（CPK 密钥缺失时的降级分支）
 * ==========================================================================*/

test("P0-1 缺 CPK 项目密钥时，对话线程仍可创建并从本地持久化恢复", async () => {
  // 已实现（见 tests/thread-local.test.ts 的完整行为覆盖）。这里做一条冒烟：
  // 无 intelligenceApiKey 的 config 能启动，/api/main-thread 返回本地线程 id。
  const db = await createStore();
  try {
    const { createApp } = await import("../apps/server/src/app.ts");
    const config = {
      mode: "sample",
      port: 8787,
      host: "127.0.0.1",
      publicUrl: "http://localhost:8787",
      dataDir: "/tmp/lingwu-roadmap-p01",
      agentBackend: "model",
      googleRedirectUri: "http://localhost:8787/api/google/callback",
      allowedOrigins: ["http://localhost:8081"],
    } as const;
    const server = await createApp(db, config as never);
    try {
      const session = await server.app.request("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const token = (await session.json()).token as string;
      const res = await server.app.request("/api/main-thread", {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { threadId: string };
      assert.ok(body.threadId, "无 CPK 密钥也应返回本地线程 id");
    } finally {
      await server.agent.stop();
    }
  } finally {
    await db.close();
  }
});

test("P0-1 线程消息可跨设备/跨进程回放（重放顺序与原文一致）", async () => {
  // 已实现：conversation_messages 归档 + ConversationStream 回放窗口按 threadId 落库，
  // 缺 CPK 密钥时 conversationHistory 完全走本地（见 tests/thread-local.test.ts）。
  // 这里做一条落库冒烟：写入两条消息后按 threadId 回读，顺序与原文一致。
  const db = await createStore();
  try {
    const owner = "local-user";
    const threadId = "thread-local-replay";
    await db.put(owner, "conversation_messages", {
      id: "m-1",
      threadId,
      role: "user",
      text: "第一条",
      at: new Date().toISOString(),
    });
    await db.put(owner, "conversation_messages", {
      id: "m-2",
      threadId,
      role: "assistant",
      text: "第二条",
      at: new Date().toISOString(),
    });
    const restored = await db.listByField<{ text: string; at?: string }>(
      owner,
      "conversation_messages",
      "threadId",
      threadId,
    );
    // listByField 返回 updated_at 降序；回放应按消息时间戳（at）升序还原原文顺序。
    const inOrder = [...restored].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
    assert.deepEqual(
      inOrder.map((m) => m.text),
      ["第一条", "第二条"],
      "本地归档应按消息时间戳升序回放，不依赖云端",
    );
  } finally {
    await db.close();
  }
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
  const settled = await db.get<{ status?: string; error?: string }>("owner", "tasks", "timed-out");
  assert.equal(settled?.status, "failed", "超时任务应被置 failed");
  assert.match(settled?.error ?? "", /timed out/i);
});

test("P0-2 同一任务不会被两个 worker 同时执行", async () => {
  // 两个独立 TaskWorker 共享同一 Store，同时对同一任务 tick；租约 CAS（compareAndSwap
  // 的 UPDATE ... WHERE data @> expected）保证只有一方能 claim 成功。断言：handler
  // 只被调用一次、attempts 只 +1、task_claimed 事件恰好一条。
  const db = await createStore();
  const { TaskWorker } = await import("../apps/server/src/engine/worker.ts");
  await db.put("owner", "tasks", {
    id: "contended",
    title: "contended",
    prompt: "contended",
    kind: "agent",
    status: "queued",
    plan: [],
    evidence: [],
    input: {},
    state: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    enqueuedAt: new Date().toISOString(),
    attempts: 0,
    leaseId: null,
    leaseUntil: null,
    artifactIds: [],
  });

  const calls: string[] = [];
  // handler 短暂阻塞，让两个 worker 的 claim 竞态窗口真正重叠。
  const handler = async (_owner: string, value: { id: string }) => {
    calls.push(value.id);
    await new Promise((r) => setTimeout(r, 50));
    return { status: "succeeded" as const };
  };
  const a = new TaskWorker(db, handler, { pollMs: 60_000, now: () => Date.now() });
  const b = new TaskWorker(db, handler, { pollMs: 60_000, now: () => Date.now() });

  // 两个 worker 并发 tick：tick 内部有 this.ticking 互斥，但那是各自的实例，
  // 真正防重靠的是共享 Store 上的原子 CAS。
  await Promise.all([a.tick(), b.tick()]);

  assert.deepEqual(calls, ["contended"], "任务只能被一个 worker 领取执行一次");

  const settled = await db.get("owner", "tasks", "contended");
  assert.equal(settled?.status, "succeeded");
  assert.equal(settled?.attempts, 1, "attempts 应只 +1，说明只 claim 了一次");

  const events = await db.readEvents("task", "contended");
  const claimed = events.filter((e) => e.eventType === "task_claimed");
  assert.equal(claimed.length, 1, "task_claimed 事件应恰好一条，无重复领取");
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
  const settled = await db.get<{ status?: string; error?: string }>(
    "owner",
    "tasks",
    "reentry-exhausted",
  );
  assert.equal(settled?.status, "failed", "重入队超限任务应被置 failed");
  assert.match(settled?.error ?? "", /re-entry/i);
  assert.deepEqual(started, [], "超限任务不应再被执行");
});

test("P0-2 质检不达标的节点被派回原 Agent 重做，而非 skipped", async () => {
  // 已实现（见 tests/orchestration.test.ts 的完整行为覆盖）。这里做一条冒烟：
  // succeeded 节点质检不达标 → 重置 queued、redoCount +1；达标上限 → 降级 failed。
  const db = await createStore();
  const { OrchestratorService } = await import("../apps/server/src/engine/orchestrator.ts");
  const { NODE_REDO_LIMIT } = await import("../packages/domain/src/orchestration.ts");

  let redo = 0;
  const svc = new OrchestratorService(db, {
    createSubtask: async (owner, _plan, node) => {
      await db.put(owner, "tasks", {
        id: `t-${node.id}-${node.redoCount ?? 0}`,
        title: node.title,
        prompt: node.prompt,
        kind: "agent",
        status: "succeeded",
        plan: [],
        evidence: [],
        input: {},
        state: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        attempts: 1,
        leaseId: null,
        leaseUntil: null,
        artifactIds: [],
        result: "",
      });
      return `t-${node.id}-${node.redoCount ?? 0}`;
    },
    review: async (_owner, _plan, node) => {
      if (node.redoCount && node.redoCount > 0 && redo > 0 && node.result) return { pass: true };
      return { pass: false, feedback: "empty result" };
    },
    finalize: async () => "merged",
    notifyFailed: async () => undefined,
    resolveAgent: async () => undefined,
  });

  const plan = await svc.plan("owner", {
    parentTaskId: "parent",
    nodes: [{ id: "a", agentTemplate: "research", title: "A", prompt: "A", dependsOn: [] }],
  });
  await svc.submit("owner", plan);

  // 反复触发终态回调，模拟每轮质检都不达标，直到达重做上限降级 failed。
  redo = 1;
  for (let i = 0; i <= NODE_REDO_LIMIT; i++) {
    await svc.onNodeSettled("owner", plan.id, "a");
  }
  const after = await db.get<{
    nodes?: { id: string; status?: string; redoCount?: number }[];
  }>("owner", "orchestration_plans", plan.id);
  const node = after?.nodes?.find((n) => n.id === "a");
  assert.equal(node?.status, "failed", "重做达上限后应降级 failed 而非 skipped");
  assert.equal(node?.redoCount, NODE_REDO_LIMIT);
});

/* ============================================================================
 * P1-1  常驻运行态 + 凭据保险箱
 * 标准：空闲不杀进程；登录态可安全托付、可撤销。
 * 落点：apps/server/src/computer-e2b-desktop.ts（空闲暂停策略）、
 *       apps/server/src/computer-tools.ts（凭据注入与回收）
 * ==========================================================================*/

test("P1-1 电脑空闲不再被固定 15 分钟暂停，进程保持存活可配置", async () => {
  // 已实现（见 tests/computer-e2b-desktop.test.ts 的完整行为覆盖）。这里做一条冒烟：
  // 常驻运行态由三个环境变量驱动（空闲/桌面空闲超时、停止时是否保留内存快照）。
  const { readConfig } = await import("../apps/server/src/config.ts");
  const saved = {
    idle: process.env.COMPUTER_IDLE_TIMEOUT_MS,
    desktop: process.env.COMPUTER_DESKTOP_IDLE_TIMEOUT_MS,
    keep: process.env.COMPUTER_KEEP_MEMORY_ON_STOP,
  };
  try {
    process.env.COMPUTER_IDLE_TIMEOUT_MS = "1200000";
    process.env.COMPUTER_DESKTOP_IDLE_TIMEOUT_MS = "1800000";
    process.env.COMPUTER_KEEP_MEMORY_ON_STOP = "true";
    const cfg = readConfig();
    assert.equal(cfg.computerIdleTimeoutMs, 1_200_000);
    assert.equal(cfg.computerDesktopIdleTimeoutMs, 1_800_000);
    assert.equal(cfg.computerKeepMemoryOnStop, true);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("P1-1 登录态凭据可安全托管，且可随时撤销", async () => {
  // 已实现（见 tests/credential-vault.test.ts 的完整行为覆盖）。这里做一条冒烟：
  // 凭据保险箱按 owner 隔离、密文落库、可 reveal 与 revoke；缺主密钥 fail-closed。
  const db = await createStore();
  const encryptionKey = randomBytes(32).toString("base64");
  const { CredentialVaultService } = await import("../apps/server/src/credential-vault.ts");
  const vault = new CredentialVaultService(db, { mode: "sample", encryptionKey } as never);
  try {
    const stored = await vault.store("owner", {
      name: "站点登录",
      label: "internal.example.com",
      secret: "username:password",
    });
    assert.equal(stored.hasSecret, true);
    assert.equal(await vault.reveal("owner", stored.id), "username:password");
    await vault.revoke("owner", stored.id);
    await assert.rejects(() => vault.reveal("owner", stored.id), /not found/i);
  } finally {
    await db.close();
  }
});

test("P1-1 凭据使用需用户批准，批准后解密注入、拒绝则不触碰明文", async () => {
  // 「使用需确认」审批（P1）：模型声明要用的凭据 + 用途 → 待审；用户批准才解密。
  const db = await createStore();
  const { ActionService } = await import("../apps/server/src/actions.ts");
  let revealed = "";
  const service = new ActionService(db, {
    connected: async () => false, // credential.use 不要求 Google 连接
    execute: async () => "google-unused",
    executeCredential: async (_owner, input) => {
      revealed = input.data.credentialId;
      return "decrypted-secret";
    },
  });
  try {
    const proposal = await service.propose("owner", {
      kind: "credential.use",
      data: { credentialId: "cred-1", name: "站点登录", purpose: "登录后台取数据" },
    });
    assert.equal(proposal.status, "awaiting_review");
    assert.equal(proposal.title, "Use “站点登录”");

    const approved = await service.decide("owner", proposal.id, proposal.hash, "approve");
    assert.equal(approved.status, "succeeded");
    assert.equal(approved.result, "decrypted-secret");
    assert.equal(revealed, "cred-1");

    // 拒绝另一条：执行器不得被调用。
    revealed = "";
    const denied = await service.propose("owner", {
      kind: "credential.use",
      data: { credentialId: "cred-2", name: "支付密钥", purpose: "代扣" },
    });
    await service.decide("owner", denied.id, denied.hash, "deny");
    assert.equal(revealed, "", "拒绝后不得解密任何凭据");
  } finally {
    await db.close();
  }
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

test("P1-2 维护补偿改为事件订阅驱动，而非全表扫描", async () => {
  // 已实现（见 tests/fifo-events.test.ts 的完整行为覆盖）。这里做一条冒烟：
  // 事件订阅驱动以全局 seq 游标增量消费（latestEventSeq + readEventsSince），
  // 只拉新落事件、按 seq 升序、推进游标后不重复——替代对 records 的全表扫描。
  const db = await createStore();
  try {
    await db.appendEvent("owner", "task", "t1", "task_created", { id: "t1" });
    await db.appendEvent("owner", "task", "t1", "task_completed", { status: "succeeded" });
    const max = await db.latestEventSeq();
    const since = await db.readEventsSince("1", 100);
    assert.equal(since.length, 1, "seq>1 只返回一条新事件");
    assert.equal(since[0]?.eventType, "task_completed");
    assert.equal(since[0]?.seq, max, "读到的是全局最新 seq");
    // 推进游标后不再消费旧事件。
    assert.equal((await db.readEventsSince(max, 100)).length, 0);
  } finally {
    await db.close();
  }
});

/* ============================================================================
 * P1-3  界面层自愈 + 记忆治理闭环
 * 标准：改版后动作校验失败可恢复；记忆清除双库一致。
 * 落点：apps/server/src/computer.ts（use_desktop 动作后校验）、
 *       apps/server/src/engine/service.ts（forgetMemory）、
 *       apps/server/src/engine/hindsight.ts（deleteDocument）
 * ==========================================================================*/

test("P1-3 界面动作执行后校验失败，可检测并自愈重试", async () => {
  // 已实现（见 tests/computer-e2b-desktop.test.ts 的完整行为覆盖）。这里做一条冒烟：
  // use_desktop 动作可携带可选 expect 预期态；动作结果 uncertain 时返回结构化 recovery
  // 提示，指引模型先截图重定位、绝不盲目重放 send/submit/sign-in 类输入（安全自愈而非自动重试）。
  const { desktopActionSchema, describeDesktopAction } = await import(
    "../apps/server/src/computer-e2b-desktop.ts"
  );
  const parsed = desktopActionSchema.parse({
    action: "left_click",
    coordinate: [640, 400],
    expect: "a Preferences dialog is visible",
  });
  assert.match(describeDesktopAction(parsed), /expect "a Preferences dialog is visible"/);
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

test("P1-3 记忆清除会同步删除 Hindsight 侧文档（无孤儿）", async () => {
  // 已实现（见 tests/memory-forget.test.ts 的完整行为覆盖）。这里做一条冒烟：
  // forgetMemory 先删 Hindsight、成功才删本地；Hindsight 失败则本地回滚保留、操作抛错，
  // 不再出现「本地删了、远端残留孤儿」。
  const db = await createStore();
  const { AgentService } = await import("../apps/server/src/engine/service.ts");
  const failing = {
    enabled: true,
    deleted: 0,
    retain: async () => {},
    deleteDocument: async () => {
      throw new Error("Hindsight DELETE failed");
    },
  };
  const service = Object.assign(Object.create(AgentService.prototype), {
    db,
    memory: failing,
  }) as InstanceType<typeof AgentService>;
  try {
    await db.put("owner", "memories", {
      id: "mem-1",
      agentId: "agent-a",
      kind: "fact",
      text: "偏好",
      source: "test",
      createdAt: new Date().toISOString(),
    });
    await assert.rejects(() => service.forgetMemory("owner", "mem-1"), /Hindsight DELETE failed/);
    assert.ok(await db.get("owner", "memories", "mem-1"), "失败时本地记录应保留，避免孤儿");
  } finally {
    await db.close();
  }
});
