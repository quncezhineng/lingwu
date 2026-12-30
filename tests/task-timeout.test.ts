/**
 * P0-2 任务级超时与最大重入队保护的行为测试。
 *
 * 超时覆盖：
 *  1. running 且 deadlineAt 已过的任务，被 worker 判超时置 failed，不再占用执行位；
 *  2. deadline 尚未到期的 running 任务不被误判超时；
 *  3. 排队（queued）期间不计时，deadline 只在首次 claim 后生效。
 *
 * 最大重入队保护覆盖：
 *  4. state.reentryCount 达上限的 queued 任务被直接判失败，不再重入队；
 *  5. 执行中 LostLeaseError / 中断会递增 reentryCount 并重入队（而非用 attempts 计数）。
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore } from "../apps/server/src/db.ts";
import { LostLeaseError, TaskWorker } from "../apps/server/src/engine/worker.ts";
import { type AgentTask, TASK_MAX_REENTRIES } from "../packages/domain/src/agent.ts";

function task(overrides: Partial<AgentTask> & Pick<AgentTask, "id" | "status">): AgentTask {
  const now = new Date().toISOString();
  return {
    title: overrides.id,
    prompt: overrides.id,
    kind: "agent",
    plan: [],
    evidence: [],
    input: {},
    state: {},
    createdAt: now,
    updatedAt: now,
    enqueuedAt: now,
    attempts: 0,
    leaseId: null,
    leaseUntil: null,
    artifactIds: [],
    ...overrides,
  };
}

test("running 且已过 deadline 的任务被置 failed，不再被拾取", async () => {
  const db = await createStore();
  try {
    const started: string[] = [];
    // 一个已过期、仍在 running 的任务（模拟租约未正常释放的僵死任务）。
    await db.put(
      "owner",
      "tasks",
      task({
        id: "stale",
        status: "running",
        deadlineAt: new Date(Date.now() - 10_000).toISOString(),
        leaseId: "stale-lease",
        leaseUntil: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    const worker = new TaskWorker(
      db,
      async (_owner, value) => {
        started.push(value.id);
        return { status: "succeeded" };
      },
      { pollMs: 10_000, now: () => Date.now() },
    );
    await worker.tick();
    const settled = await db.get<AgentTask>("owner", "tasks", "stale");
    assert.equal(settled?.status, "failed", "超时任务应被置 failed");
    assert.match(settled?.error ?? "", /timed out/i, "失败原因应标注超时");
    assert.equal(settled?.leaseId, null, "租约应被清理");
    assert.deepEqual(started, [], "超时任务不应再被执行");
  } finally {
    // createStore 打开的嵌入式 PGlite 无显式 close 接口时无需处理；保持与其他测试一致。
  }
});

test("deadline 尚未到期的 running 任务不会被误判超时", async () => {
  const db = await createStore();
  try {
    const started: string[] = [];
    await db.put(
      "owner",
      "tasks",
      task({
        id: "fresh",
        status: "running",
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        leaseId: "fresh-lease",
        leaseUntil: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    const worker = new TaskWorker(
      db,
      async (_owner, value) => {
        started.push(value.id);
        return { status: "succeeded" };
      },
      { pollMs: 10_000, now: () => Date.now() },
    );
    await worker.tick();
    const settled = await db.get<AgentTask>("owner", "tasks", "fresh");
    assert.equal(settled?.status, "running", "未到期任务不应被超时误杀");
  } finally {
    // noop
  }
});

test("排队期间不计时：deadline 已过但仍在 queued 的任务不判超时", async () => {
  const db = await createStore();
  try {
    // deadlineAt 在「过去」，但任务从未 running，只是还在排队（依赖未满足/被抢占）。
    // 按设计，deadline 只在首次 claim 后生效；排队期间过期不应被判失败。
    await db.put(
      "owner",
      "tasks",
      task({
        id: "queued-stale",
        status: "queued",
        deadlineAt: new Date(Date.now() - 10_000).toISOString(),
      }),
    );
    const worker = new TaskWorker(
      db,
      async (_owner, value) => ({ status: "succeeded", _id: value.id }),
      { pollMs: 10_000, now: () => Date.now() },
    );
    await worker.tick();
    const settled = await db.get<AgentTask>("owner", "tasks", "queued-stale");
    assert.notEqual(settled?.status, "failed", "排队任务不应因 deadline 过期被判失败");
  } finally {
    // noop
  }
});

test(`重入队次数达上限（${TASK_MAX_REENTRIES}）的 queued 任务直接判失败`, async () => {
  const db = await createStore();
  try {
    const started: string[] = [];
    await db.put(
      "owner",
      "tasks",
      task({
        id: "looping",
        status: "queued",
        attempts: TASK_MAX_REENTRIES + 5, // attempts 即使更高也不影响判定，只用 reentryCount
        state: { reentryCount: TASK_MAX_REENTRIES },
      }),
    );
    const worker = new TaskWorker(
      db,
      async (_owner, value) => {
        started.push(value.id);
        return { status: "succeeded" };
      },
      { pollMs: 10_000, now: () => Date.now() },
    );
    await worker.tick();
    const settled = await db.get<AgentTask>("owner", "tasks", "looping");
    assert.equal(settled?.status, "failed", "重入队超限任务应被置 failed");
    assert.match(settled?.error ?? "", /re-entry/i, "失败原因应标注重入队超限");
    assert.deepEqual(started, [], "超限任务不应再被执行");
  } finally {
    // noop
  }
});

test("执行中断会递增 reentryCount 并重入队，而非用 attempts 计数", async () => {
  const db = await createStore();
  try {
    await db.put(
      "owner",
      "tasks",
      task({
        id: "interruptible",
        status: "queued",
        attempts: 7, // 模拟已有大量执行次数（如 monitor 周期循环或多次正常完成），不应触发上限
        state: {},
      }),
    );
    const worker = new TaskWorker(
      db,
      async () => {
        // 模拟执行中被抢占/中断：抛 LostLeaseError 走重入队分支。
        throw new LostLeaseError();
      },
      { pollMs: 10_000, now: () => Date.now() },
    );
    await worker.tick();
    const settled = await db.get<AgentTask>("owner", "tasks", "interruptible");
    assert.equal(settled?.status, "queued", "中断任务应重入队而非直接失败");
    assert.equal(settled?.state?.reentryCount, 1, "重入队后 reentryCount 应递增到 1");
  } finally {
    // noop
  }
});
