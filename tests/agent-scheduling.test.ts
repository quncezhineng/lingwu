import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import { createStore } from "../apps/server/src/db.ts";
import { ConversationPriorityService } from "../apps/server/src/engine/conversation-priority.ts";
import { TaskWorker } from "../apps/server/src/engine/worker.ts";
import type { AgentTask } from "../packages/domain/src/agent.ts";
import { browserFixture } from "./helpers/browser.ts";

function task(
  id: string,
  enqueuedAt: string,
  threadId?: string,
  status: AgentTask["status"] = "queued",
): AgentTask {
  return {
    id,
    title: id,
    prompt: id,
    kind: "agent",
    ...(threadId ? { threadId } : {}),
    status,
    plan: [],
    evidence: [],
    input: {},
    state: {},
    createdAt: enqueuedAt,
    updatedAt: enqueuedAt,
    enqueuedAt,
    attempts: 0,
    leaseId: status === "running" ? "old-lease" : null,
    leaseUntil: status === "running" ? "2026-01-01T01:00:00.000Z" : null,
    artifactIds: [],
  };
}

test("one Agent runs serially while different Agents use the global parallel slots", async () => {
  const db = await createStore();
  try {
    await db.put("owner", "tasks", task("a1", "2026-01-01T00:00:01.000Z", "agent-a"));
    await db.put("owner", "tasks", task("a2", "2026-01-01T00:00:02.000Z", "agent-a"));
    await db.put("owner", "tasks", task("b1", "2026-01-01T00:00:03.000Z", "agent-b"));
    const starts: string[] = [];
    const activeByAgent = new Map<string, number>();
    const maxByAgent = new Map<string, number>();
    let globalActive = 0;
    let maxGlobal = 0;
    const worker = new TaskWorker(db, async (_owner, value) => {
      starts.push(value.id);
      const agent = value.threadId ?? "legacy";
      const active = (activeByAgent.get(agent) ?? 0) + 1;
      activeByAgent.set(agent, active);
      maxByAgent.set(agent, Math.max(maxByAgent.get(agent) ?? 0, active));
      globalActive += 1;
      maxGlobal = Math.max(maxGlobal, globalActive);
      await new Promise((resolve) => setTimeout(resolve, 25));
      globalActive -= 1;
      activeByAgent.set(agent, active - 1);
      return { status: "succeeded" };
    });

    await worker.tick();
    assert.deepEqual(starts, ["a1", "b1"]);
    assert.equal((await db.get<AgentTask>("owner", "tasks", "a2"))?.status, "queued");
    await worker.tick();
    assert.deepEqual(starts, ["a1", "b1", "a2"]);
    assert.equal(maxByAgent.get("agent-a"), 1);
    assert.equal(maxByAgent.get("agent-b"), 1);
    assert.equal(maxGlobal, 2);
  } finally {
    await db.close();
  }
});

test("a private conversation pauses current and newly assigned work, then restores FIFO state", async (t) => {
  const fixture = await browserFixture(t, () => ({ data: {} }));
  const app = await createApp(fixture.db, fixture.config);
  t.after(() => app.agent.stop());
  const running = await app.agent.createTask(
    "owner",
    { prompt: "正在执行的后台任务" },
    undefined,
    false,
    "main-thread",
  );
  await fixture.db.put("owner", "tasks", {
    ...running,
    status: "running",
    leaseId: "active-lease",
    leaseUntil: new Date(Date.now() + 60_000).toISOString(),
  });
  const other = await app.agent.createTask(
    "owner",
    { prompt: "另一个 Agent 的任务" },
    undefined,
    false,
    "other-thread",
  );

  const release = await app.agent.prioritizeConversation("owner", "main-thread");
  assert.equal((await app.agent.getTask("owner", running.id)).status, "paused");
  const during = await app.agent.createTask(
    "owner",
    { prompt: "私聊期间新派发的任务" },
    undefined,
    false,
    "main-thread",
  );
  assert.equal(during.status, "paused");
  assert.equal(
    (during.state.conversationPreemption as { previousStatus?: string }).previousStatus,
    "queued",
  );
  assert.equal((await app.agent.getTask("owner", other.id)).status, "queued");

  await release();
  const restored = await app.agent.getTask("owner", running.id);
  const restoredDuring = await app.agent.getTask("owner", during.id);
  assert.equal(restored.status, "queued");
  assert.equal(restored.enqueuedAt, running.enqueuedAt);
  assert.equal(restored.state.conversationPreemption, undefined);
  assert.equal(restoredDuring.status, "queued");
  assert.equal(restoredDuring.state.conversationPreemption, undefined);
  await release();
});

test("an expired conversation lease recovers interrupted tasks after a restart", async () => {
  const db = await createStore();
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  try {
    await db.put(
      "owner",
      "tasks",
      task("background", "2026-01-01T00:00:00.000Z", "main-thread", "running"),
    );
    const aborted: string[] = [];
    const priority = new ConversationPriorityService(
      db,
      (id) => aborted.push(id),
      () => now,
    );
    await priority.begin("owner", "main-thread");
    assert.equal((await db.get<AgentTask>("owner", "tasks", "background"))?.status, "paused");
    assert.deepEqual(aborted, ["background"]);

    now += 16 * 60_000;
    await priority.recoverStale();
    const recovered = await db.get<AgentTask>("owner", "tasks", "background");
    assert.equal(recovered?.status, "queued");
    assert.equal(recovered?.state.conversationPreemption, undefined);
    assert.equal(recovered?.leaseId, null);
  } finally {
    await db.close();
  }
});
