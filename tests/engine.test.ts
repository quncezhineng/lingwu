import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createStore } from "../apps/server/src/db.ts";
import { analyzeSpending } from "../apps/server/src/engine/finance.ts";
import { summarizeWorkspace } from "../apps/server/src/engine/service.ts";
import { TaskWorker } from "../apps/server/src/engine/worker.ts";
import type { AgentTask } from "../packages/domain/src/agent.ts";

function task(id = "task1"): AgentTask {
  return {
    id,
    title: "Check a source",
    prompt: "Check a source",
    kind: "agent",
    status: "queued",
    plan: [],
    evidence: [],
    input: {},
    state: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    attempts: 0,
    leaseId: null,
    leaseUntil: null,
    artifactIds: [],
  };
}
test("two workers claim one task only once", async () => {
  const db = await createStore();
  try {
    await db.put("owner", "tasks", task());
    let calls = 0;
    const handle = async () => {
      calls++;
      return { status: "succeeded" as const, result: "actual result" };
    };
    await Promise.all([new TaskWorker(db, handle).tick(), new TaskWorker(db, handle).tick()]);
    assert.equal(calls, 1);
    assert.equal((await db.get<AgentTask>("owner", "tasks", "task1"))?.status, "succeeded");
  } finally {
    await db.close();
  }
});
test("cancellation invalidates a stale worker before its next effect", async () => {
  const db = await createStore();
  try {
    await db.put("owner", "tasks", task());
    let effects = 0;
    const worker = new TaskWorker(db, async (owner, value, ctx) => {
      await db.compareAndSwap(
        owner,
        "tasks",
        value.id,
        { status: "running" },
        { status: "cancelled", leaseId: null, leaseUntil: null },
      );
      await ctx.guard();
      effects++;
      return { status: "succeeded" };
    });
    await worker.tick();
    assert.equal(effects, 0);
    assert.equal((await db.get<AgentTask>("owner", "tasks", "task1"))?.status, "cancelled");
  } finally {
    await db.close();
  }
});
test("expired leases recover saved checkpoints after the database restarts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-engine-"));
  try {
    let db = await createStore({ dataDir: join(directory, "db") });
    await db.put("owner", "tasks", {
      ...task(),
      status: "running",
      leaseId: "dead-worker",
      leaseUntil: "2020-01-01T00:00:00Z",
      state: { completedStep: "imported", fileId: "persisted-file" },
    });
    await db.close();
    db = await createStore({ dataDir: join(directory, "db") });
    try {
      let observed: unknown;
      const worker = new TaskWorker(db, async (_owner, value, ctx) => {
        observed = value.state;
        await ctx.event("step", "Resumed at the checkpoint");
        return { status: "succeeded", result: "Recovered" };
      });
      await worker.tick();
      assert.deepEqual(observed, { completedStep: "imported", fileId: "persisted-file" });
      assert.equal((await db.get<AgentTask>("owner", "tasks", "task1"))?.status, "succeeded");
    } finally {
      await db.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("scheduled tasks wait for due time and approvals wait for a recorded outcome", async () => {
  const db = await createStore();
  try {
    let now = 1000,
      calls = 0;
    const worker = new TaskWorker(
      db,
      async () => {
        calls++;
        return { status: "succeeded" };
      },
      { now: () => now },
    );
    await db.put("owner", "tasks", {
      ...task("later"),
      status: "scheduled",
      nextRunAt: new Date(2000).toISOString(),
    });
    await worker.tick();
    assert.equal(calls, 0);
    now = 3000;
    await worker.tick();
    assert.equal(calls, 1);
    await db.put("owner", "tasks", {
      ...task("review"),
      status: "waiting_approval",
      actionId: "a",
    });
    await db.put("owner", "actions", { id: "a", status: "awaiting_review" });
    await worker.tick();
    assert.equal(calls, 1);
    await db.put("owner", "actions", { id: "a", status: "succeeded" });
    await worker.tick();
    assert.equal(calls, 2);
  } finally {
    await db.close();
  }
});
test("finance artifacts compute cents exactly and reject ambiguous CSV", () => {
  const report = analyzeSpending(
    'date,description,amount,category\n2026-09-01,Salary,-1000,Income\n2026-09-02,"Coffee, local",10.10,Food\n2026-09-03,Lunch,20.20,Food',
  );
  assert.equal(report.spending, 30.3);
  assert.equal(report.saved, 969.7);
  assert.equal(report.categories[0].amount, 30.3);
  assert.throws(() =>
    analyzeSpending("date,description,amount,category\n2026-02-31,Purchase,10,Food"),
  );
  assert.throws(() =>
    analyzeSpending("date,description,amount,category\n2026-09-01,Purchase,1.234,Food"),
  );
});

test("pending reviews do not starve queued work", async () => {
  const db = await createStore();
  try {
    for (let i = 0; i < 4; i++) {
      await db.put("owner", "tasks", {
        ...task(`review-${i}`),
        status: "waiting_approval",
        actionId: `action-${i}`,
      });
      await db.put("owner", "actions", { id: `action-${i}`, status: "awaiting_review" });
    }
    await db.put("owner", "tasks", task("ready"));
    await new TaskWorker(db, async () => ({ status: "succeeded" })).tick();
    assert.equal((await db.get<AgentTask>("owner", "tasks", "ready"))?.status, "succeeded");
  } finally {
    await db.close();
  }
});
test("a long-running task does not starve queued work", async () => {
  const db = await createStore();
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let started: () => void = () => {};
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const worker = new TaskWorker(db, async (_owner, current) => {
    if (current.id === "long") {
      started();
      await finished;
    }
    return { status: "succeeded" };
  });
  await db.put("owner", "tasks", task("long"));
  const first = worker.tick();
  try {
    await running;
    await db.put("owner", "tasks", task("ready"));
    await worker.tick();
    assert.equal((await db.get<AgentTask>("owner", "tasks", "ready"))?.status, "succeeded");
    assert.equal((await db.get<AgentTask>("owner", "tasks", "long"))?.status, "running");
  } finally {
    finish();
    await first;
    await db.close();
  }
});
test("run history keeps the time the run started", async () => {
  const db = await createStore();
  try {
    await db.put("owner", "tasks", task());
    let clock = Date.parse("2026-01-01T00:00:00.000Z");
    await new TaskWorker(
      db,
      async () => {
        clock += 60000;
        return { status: "succeeded" };
      },
      { now: () => clock },
    ).tick();
    const [run] = (await db.scan<{ startedAt: string; finishedAt: string }>("runs")).map(
      ({ value }) => value,
    );
    assert.equal(run?.startedAt, "2026-01-01T00:00:00.000Z");
    assert.equal(run?.finishedAt, "2026-01-01T00:01:00.000Z");
  } finally {
    await db.close();
  }
});
test("a failed run record does not leave the task stuck in the worker", async () => {
  const db = await createStore();
  try {
    await db.put("owner", "tasks", task());
    const flaky = Object.create(db) as typeof db;
    flaky.put = (async (owner: string, kind: string, value: { id: string }) => {
      if (kind === "runs") throw new Error("database unavailable");
      return db.put(owner, kind, value);
    }) as typeof db.put;
    const worker = new TaskWorker(flaky, async () => ({ status: "succeeded" }));
    await worker.tick().catch(() => {});
    const stopped = await Promise.race([
      worker.stop().then(() => true),
      new Promise((r) => setTimeout(() => r(false), 500)),
    ]);
    assert.equal(stopped, true);
    assert.equal((await db.get<AgentTask>("owner", "tasks", "task1"))?.status, "failed");
  } finally {
    await db.close();
  }
});

test("agent_status summary clips long text and drops heavy fields", () => {
  // 用一段远超上限的正文，模拟「产物全文 / 记忆正文 / 任务结果」这类会撑爆快照的字段。
  const long = "字".repeat(5000);
  const snapshot = {
    tasks: [
      {
        ...task("t1"),
        result: long,
        prompt: long,
        input: { big: long },
        state: { big: long },
        evidence: [{ id: "e1", kind: "web", title: "来源", excerpt: long }],
        goalId: "g1",
        milestoneId: "ms1",
      },
    ],
    goals: [
      {
        id: "g1",
        title: "目标",
        description: long,
        category: "投资",
        status: "active",
        milestones: [],
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    monitors: [
      {
        id: "m1",
        taskId: "t1",
        title: "盯网页",
        url: "https://example.com",
        condition: "change",
        value: "",
        intervalMinutes: 15,
        status: "active",
        nextCheckAt: "2026-01-01T00:00:00.000Z",
        checks: 0,
        goalId: "g1",
        milestoneId: "ms1",
      },
    ],
    ideas: [
      {
        id: "i1",
        title: "点子",
        reason: long,
        evidence: [],
        prompt: long,
        kind: "agent",
        input: {},
        status: "new",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    memories: [{ id: "mem1", text: long, source: "user", createdAt: "2026-01-01T00:00:00.000Z" }],
    artifacts: [
      {
        id: "a1",
        taskId: "t1",
        kind: "report",
        title: "报告",
        summary: long,
        data: { big: long },
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    notifications: [
      { id: "n1", title: "标题", body: long, createdAt: "2026-01-01T00:00:00.000Z", read: false },
    ],
    identity: { name: "Xiao Wu", tone: "casual" },
    worker: { running: false },
  } as never;

  const summary = summarizeWorkspace(snapshot, false) as unknown as Record<
    string,
    unknown[] | undefined
  >;
  const serialized = JSON.stringify(summary);
  // 核心断言：无论正文多长，工具结果都被压到很小的量级，不再随使用量线性膨胀。
  assert.ok(serialized.length < 4000, `summary too large: ${serialized.length}`);

  const taskSummary = summary.tasks?.[0] as unknown as Record<string, unknown>;
  // 任务只保留轻字段：不再带 evidence / prompt / input / state。
  for (const dropped of ["evidence", "prompt", "input", "state"]) {
    assert.equal(taskSummary[dropped], undefined, `task kept ${dropped}`);
  }
  assert.equal(typeof taskSummary.result, "string");
  assert.ok((taskSummary.result as string).length < 600);
  // 非目标模式不返回 goals，monitors 也不带目标归属字段。
  assert.equal("goals" in summary, false);
  const monitorSummary = summary.monitors?.[0] as unknown as Record<string, unknown>;
  assert.equal(monitorSummary.goalId, undefined);
  assert.equal(monitorSummary.milestoneId, undefined);
  // 产物只留元信息，报告全文与 data 不再下发。
  const artifactSummary = summary.artifacts?.[0] as unknown as Record<string, unknown>;
  assert.equal(artifactSummary.summary, undefined);
  assert.equal(artifactSummary.data, undefined);
  // 目标模式下才带上 goals。
  const withGoals = summarizeWorkspace(snapshot, true) as Record<string, unknown>;
  assert.ok(Array.isArray(withGoals.goals));
});
