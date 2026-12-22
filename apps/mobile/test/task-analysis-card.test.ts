import assert from "node:assert/strict";
import test from "node:test";
import type { AgentTask } from "../../../packages/domain/src/agent.ts";
import {
  TASK_ANALYSIS_ACTIVE,
  TASK_ANALYSIS_WAITING,
  taskAnalysisView,
  taskStepCount,
} from "../src/task-analysis-logic.ts";

function makeTask(plan: AgentTask["plan"], overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "task-1",
    title: "筛选高股息标的",
    prompt: "筛选高股息与现金流稳健的标的",
    kind: "research",
    status: "running",
    plan,
    evidence: [],
    input: {},
    state: {},
    createdAt: "2026-11-22T00:00:00.000Z",
    updatedAt: "2026-11-22T00:00:00.000Z",
    attempts: 0,
    actionId: null,
    error: null,
    artifactIds: [],
    ...overrides,
  };
}

test("分析中的状态集合只包含未进入终态的活动状态", () => {
  for (const status of ["queued", "running", "waiting_approval", "waiting_input"]) {
    assert.ok(TASK_ANALYSIS_ACTIVE.has(status as AgentTask["status"]), `${status} 应在分析中`);
  }
  for (const status of ["scheduled", "paused", "succeeded", "failed", "cancelled"]) {
    assert.ok(!TASK_ANALYSIS_ACTIVE.has(status as AgentTask["status"]), `${status} 不应在分析中`);
  }
});

test("等待状态集合只包含等待输入与等待审批", () => {
  for (const status of ["waiting_input", "waiting_approval"]) {
    assert.ok(TASK_ANALYSIS_WAITING.has(status as AgentTask["status"]), `${status} 应为等待态`);
  }
  for (const status of [
    "queued",
    "running",
    "scheduled",
    "paused",
    "succeeded",
    "failed",
    "cancelled",
  ]) {
    assert.ok(!TASK_ANALYSIS_WAITING.has(status as AgentTask["status"]), `${status} 不应为等待态`);
  }
});

test("没有步骤时返回 null", () => {
  assert.equal(taskStepCount(makeTask([])), null);
});

test("统计已完成步骤与总步骤数", () => {
  const count = taskStepCount(
    makeTask([
      { id: "s1", title: "取数", status: "succeeded" },
      { id: "s2", title: "建模", status: "running" },
      { id: "s3", title: "出稿", status: "pending" },
    ]),
  );
  assert.deepEqual(count, { done: 1, total: 3 });
});

test("全部成功时全部计入已完成", () => {
  const count = taskStepCount(
    makeTask([
      { id: "s1", title: "取数", status: "succeeded" },
      { id: "s2", title: "出稿", status: "succeeded" },
    ]),
  );
  assert.deepEqual(count, { done: 2, total: 2 });
});

test("终态与缺失任务不展示分析卡", () => {
  assert.equal(taskAnalysisView(undefined), undefined);
  for (const status of ["succeeded", "failed", "cancelled", "paused", "scheduled"]) {
    assert.equal(
      taskAnalysisView(makeTask([], { status: status as AgentTask["status"] })),
      undefined,
      `${status} 不应展示分析卡`,
    );
  }
});

test("运行中且步骤未推进时不展示进度，避免被误读为卡在第一步", () => {
  const view = taskAnalysisView(
    makeTask([
      { id: "s1", title: "取数", status: "running" },
      { id: "s2", title: "出稿", status: "pending" },
    ]),
  );
  assert.ok(view);
  assert.equal(view.waiting, false);
  assert.equal(view.labelKey, "chat.taskAnalysisInProgress");
  assert.equal(view.progress, null);
  assert.equal(view.question, null);
});

test("运行中且有真实进展时展示进度", () => {
  const view = taskAnalysisView(
    makeTask([
      { id: "s1", title: "取数", status: "succeeded" },
      { id: "s2", title: "出稿", status: "running" },
    ]),
  );
  assert.ok(view);
  assert.deepEqual(view.progress, { done: 1, total: 2 });
});

test("等待输入时给出等待文案与问题原文，而不是分析中", () => {
  const view = taskAnalysisView(
    makeTask([], { status: "waiting_input", question: "请补充目标持有期" }),
  );
  assert.ok(view);
  assert.equal(view.waiting, true);
  assert.equal(view.labelKey, "chat.taskAnalysisWaitingInput");
  assert.equal(view.question, "请补充目标持有期");
});

test("等待审批时给出等待审批文案", () => {
  const view = taskAnalysisView(makeTask([], { status: "waiting_approval" }));
  assert.ok(view);
  assert.equal(view.waiting, true);
  assert.equal(view.labelKey, "chat.taskAnalysisWaitingApproval");
  assert.equal(view.question, null);
});
