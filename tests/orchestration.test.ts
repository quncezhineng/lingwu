import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore } from "../apps/server/src/db.ts";
import { OrchestratorService } from "../apps/server/src/engine/orchestrator.ts";
import {
  assertAcyclic,
  NODE_REDO_LIMIT,
  type OrchestrationPlan,
  type OrchestrationPlanInput,
  orchestrationPlanInputSchema,
} from "../packages/domain/src/orchestration.ts";

function planInput(parentTaskId = "parent"): OrchestrationPlanInput {
  return {
    parentTaskId,
    nodes: [
      { id: "a", agentTemplate: "research", title: "研究 A", prompt: "研究 A", dependsOn: [] },
      { id: "b", agentTemplate: "macro", title: "宏观 B", prompt: "宏观 B", dependsOn: [] },
      {
        id: "c",
        agentTemplate: "research",
        title: "汇总 C",
        prompt: "汇总 C",
        dependsOn: ["a", "b"],
      },
    ],
  };
}

test("assertAcyclic accepts a valid DAG and rejects cycles", () => {
  assertAcyclic(planInput());
  assert.throws(() =>
    assertAcyclic({
      parentTaskId: "p",
      nodes: [
        { id: "a", agentTemplate: "x", title: "a", prompt: "a", dependsOn: ["b"] },
        { id: "b", agentTemplate: "x", title: "b", prompt: "b", dependsOn: ["a"] },
      ],
    }),
  );
  assert.throws(() =>
    assertAcyclic({
      parentTaskId: "p",
      nodes: [{ id: "a", agentTemplate: "x", title: "a", prompt: "a", dependsOn: ["missing"] }],
    }),
  );
  assert.throws(() =>
    assertAcyclic({
      parentTaskId: "p",
      nodes: [{ id: "a", agentTemplate: "x", title: "a", prompt: "a", dependsOn: ["a"] }],
    }),
  );
});

test("submit enqueues only zero-indegree nodes", async () => {
  const db = await createStore();
  try {
    const created: string[] = [];
    const svc = new OrchestratorService(db, {
      createSubtask: async (_owner, _plan, node) => {
        created.push(node.id);
        return `task-${node.id}`;
      },
      finalize: async () => undefined,
      review: async () => ({ pass: true }),
      notifyFailed: async () => undefined,
      resolveAgent: async () => undefined,
    });
    const plan = await svc.plan("owner", planInput());
    await svc.submit("owner", plan);

    assert.deepEqual(created.sort(), ["a", "b"]);
    const saved = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    assert.equal(saved?.status, "running");
    const c = saved?.nodes.find((n) => n.id === "c");
    assert.equal(c?.status, "pending");
    const a = saved?.nodes.find((n) => n.id === "a");
    assert.equal(a?.status, "queued");
    assert.equal(a?.taskId, "task-a");
  } finally {
    await db.close();
  }
});

test("onNodeSettled unlocks downstream and finalizes when all succeed", async () => {
  const db = await createStore();
  try {
    const finalized: string[] = [];
    // createSubtask 直接落一个 succeeded 任务（带产物），便于模拟已完成的子任务。
    const svc = new OrchestratorService(db, {
      createSubtask: async (owner, _plan, node) => {
        await db.put(owner, "tasks", {
          id: `task-${node.id}`,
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
          artifactIds: [`artifact-${node.id}`],
          result: `result-${node.id}`,
        });
        return `task-${node.id}`;
      },
      finalize: async (_owner, plan) => {
        finalized.push("done");
        // 共享工作区：断言每个成功节点的产物已回填到 plan。
        const a = plan.nodes.find((n) => n.id === "a");
        const b = plan.nodes.find((n) => n.id === "b");
        const c = plan.nodes.find((n) => n.id === "c");
        assert.deepEqual(a?.artifactIds, ["artifact-a"]);
        assert.deepEqual(b?.artifactIds, ["artifact-b"]);
        assert.deepEqual(c?.artifactIds, ["artifact-c"]);
        return "merged";
      },
      review: async () => ({ pass: true }),
      notifyFailed: async () => undefined,
      resolveAgent: async () => undefined,
    });

    const plan = await svc.plan("owner", planInput());
    await svc.submit("owner", plan);
    // a、b 已被 enqueue（并落成 succeeded 任务），c 仍 pending。
    // 模拟 a、b 终态回调，解锁 c。
    await svc.onNodeSettled("owner", plan.id, "a");
    await svc.onNodeSettled("owner", plan.id, "b");

    const after = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    const c = after?.nodes.find((n) => n.id === "c");
    assert.equal(c?.status, "queued");
    assert.equal(c?.taskId, "task-c");

    // c 终态回调 → 全部成功 → finalize。
    await svc.onNodeSettled("owner", plan.id, "c");
    const done = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    assert.equal(done?.status, "succeeded");
    assert.equal(done?.result, "merged");
    assert.deepEqual(finalized, ["done"]);
  } finally {
    await db.close();
  }
});

test("a failed node skips its downstream and marks the plan failed", async () => {
  const db = await createStore();
  try {
    const failedNotifications: string[] = [];
    const svc = new OrchestratorService(db, {
      createSubtask: async (owner, _plan, node) => {
        // a 失败，b 成功，c 依赖 a、b。
        await db.put(owner, "tasks", {
          id: `task-${node.id}`,
          title: node.title,
          prompt: node.prompt,
          kind: "agent",
          status: node.id === "a" ? "failed" : "succeeded",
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
          error: node.id === "a" ? "boom" : undefined,
        });
        return `task-${node.id}`;
      },
      finalize: async () => "should-not-run",
      review: async () => ({ pass: true }),
      notifyFailed: async (_owner, _plan, reason) => {
        failedNotifications.push(reason);
      },
      resolveAgent: async () => undefined,
    });
    const plan = await svc.plan("owner", planInput());
    await svc.submit("owner", plan);
    await svc.onNodeSettled("owner", plan.id, "a");
    await svc.onNodeSettled("owner", plan.id, "b");

    const after = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    const c = after?.nodes.find((n) => n.id === "c");
    assert.equal(c?.status, "skipped");
    assert.equal(after?.status, "failed");
    // 编排失败应触发一次失败通知（而非逐条子任务通知）。
    assert.deepEqual(failedNotifications, ["One or more subtasks failed"]);
  } finally {
    await db.close();
  }
});

test("submit_orchestration schema (parentTaskId omitted) parses model DAG output", () => {
  // 模型调用 submit_orchestration 时传 nodes（不含 parentTaskId，由服务端回填）。
  const schema = orchestrationPlanInputSchema.omit({ parentTaskId: true });
  const parsed = schema.parse({
    nodes: [
      { id: "a", agentTemplate: "research", title: "研究 A", prompt: "研究 A", dependsOn: [] },
      { id: "c", agentTemplate: "macro", title: "汇总 C", prompt: "汇总 C", dependsOn: ["a"] },
    ],
  });
  assert.equal(parsed.nodes.length, 2);
  assert.deepEqual(parsed.nodes[1].dependsOn, ["a"]);
  // dependsOn 有默认值：缺失时回退为空数组。
  const defaulted = schema.parse({
    nodes: [{ id: "a", agentTemplate: "research", title: "a", prompt: "a" }],
  });
  assert.deepEqual(defaulted.nodes[0].dependsOn, []);
  // 空节点数组 / 缺 title 应拒绝。
  assert.throws(() => schema.parse({ nodes: [] }));
  assert.throws(() =>
    schema.parse({
      nodes: [{ id: "a", agentTemplate: "research", title: "", prompt: "a" }],
    }),
  );
});

test("recover replays terminal children and finishes a plan after missed callbacks", async () => {
  const db = await createStore();
  try {
    const created: string[] = [];
    let finalized = 0;
    const svc = new OrchestratorService(db, {
      createSubtask: async (owner, _plan, node) => {
        created.push(node.id);
        await db.put(owner, "tasks", {
          id: `task-${node.id}`,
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
          result: `result-${node.id}`,
        });
        return `task-${node.id}`;
      },
      finalize: async () => {
        finalized += 1;
        return "recovered-summary";
      },
      review: async () => ({ pass: true }),
      notifyFailed: async () => undefined,
      resolveAgent: async () => undefined,
    });
    const plan = await svc.plan("owner", planInput());
    await svc.submit("owner", plan);
    // 模拟进程在 a/b 已终态、回调尚未推进计划时退出。
    await svc.recover("owner", plan.id);
    const unlocked = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    assert.deepEqual(
      unlocked?.nodes.filter((node) => node.status === "succeeded").map((node) => node.id),
      ["a", "b"],
    );
    assert.equal(unlocked?.nodes.find((node) => node.id === "c")?.status, "queued");

    // 下一轮维护补偿处理刚刚发现的终态 c，并完成汇总；不会重复创建 a/b。
    await svc.recover("owner", plan.id);
    const recovered = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    assert.equal(recovered?.status, "succeeded");
    assert.equal(recovered?.result, "recovered-summary");
    assert.equal(finalized, 1);
    assert.deepEqual(created, ["a", "b", "c"]);
  } finally {
    await db.close();
  }
});

test("review rejects an empty result and re-enqueues the node for redo", async () => {
  const db = await createStore();
  try {
    const created: { nodeId: string; redoCount?: number }[] = [];
    // 第一次返回空结果 → 质检不达标；重做后返回非空 → 通过。
    const svc = new OrchestratorService(db, {
      createSubtask: async (owner, _plan, node) => {
        created.push({ nodeId: node.id, redoCount: node.redoCount });
        await db.put(owner, "tasks", {
          id: `task-${node.id}-${node.redoCount ?? 0}`,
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
          // 首次重做（redoCount 0）给空结果，触发质检 redo；之后给非空结果通过。
          result: node.redoCount ? `result-${node.id}` : "",
        });
        return `task-${node.id}-${node.redoCount ?? 0}`;
      },
      // 质检规则：result 非空即 pass（与 service.reviewSubtask 一致）。
      review: async (_owner, _plan, node) =>
        node.result?.trim() ? { pass: true } : { pass: false, feedback: "no result" },
      finalize: async () => "merged-after-redo",
      notifyFailed: async () => undefined,
      resolveAgent: async () => undefined,
    });

    const plan = await svc.plan("owner", planInput());
    await svc.submit("owner", plan);
    // a、b 首轮提交即返回空结果；触发 a 的终态回调 → 质检 redo → 重置 queued 并重做。
    await svc.onNodeSettled("owner", plan.id, "a");

    const afterRedo = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    const a = afterRedo?.nodes.find((n) => n.id === "a");
    assert.equal(a?.status, "queued", "质检不达标后节点应重置为 queued 等待重做");
    assert.equal(a?.redoCount, 1, "重做后 redoCount 应 +1");
    assert.equal(a?.reviewFeedback, "no result", "应记录质检反馈供重做提示词注入");
    assert.equal(
      created.some((c) => c.nodeId === "a" && c.redoCount === 1),
      true,
      "重做应创建带 redoCount=1 的新子任务",
    );
  } finally {
    await db.close();
  }
});

test("a node that keeps failing review is demoted to failed after the redo limit", async () => {
  const db = await createStore();
  try {
    const failedNotifications: string[] = [];
    // 质检永远 redo：每次重做都返回空结果，直到 redoCount 达上限后降级 failed。
    const svc = new OrchestratorService(db, {
      createSubtask: async (owner, _plan, node) => {
        await db.put(owner, "tasks", {
          id: `task-${node.id}-${node.redoCount ?? 0}`,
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
          result: "", // 永远空，质检永远 redo
        });
        return `task-${node.id}-${node.redoCount ?? 0}`;
      },
      review: async () => ({ pass: false, feedback: "still empty" }),
      finalize: async () => "should-not-run",
      notifyFailed: async (_owner, _plan, reason) => {
        failedNotifications.push(reason);
      },
      resolveAgent: async () => undefined,
    });

    const plan = await svc.plan("owner", planInput());
    await svc.submit("owner", plan);

    // 反复触发 a 的终态回调，模拟每一轮重做后质检仍不达标，直到超限。
    for (let i = 0; i <= NODE_REDO_LIMIT; i++) {
      await svc.onNodeSettled("owner", plan.id, "a");
    }

    const after = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    const a = after?.nodes.find((n) => n.id === "a");
    assert.equal(a?.status, "failed", "重做次数达上限后应降级为 failed");
    assert.equal(a?.redoCount, NODE_REDO_LIMIT, "redoCount 应停在重做上限");
  } finally {
    await db.close();
  }
});

test("submit rejects two independent nodes assigned to the same Agent", async () => {
  const db = await createStore();
  try {
    const created: string[] = [];
    const failedNotifications: string[] = [];
    // resolveAgent 把 research 和 macro 都解析到同一个 Agent "agent-x"，
    // 且 a、b 之间没有 dependsOn 边 → 归属冲突。
    const svc = new OrchestratorService(db, {
      createSubtask: async (_owner, _plan, node) => {
        created.push(node.id);
        return `task-${node.id}`;
      },
      resolveAgent: async (_owner, template) =>
        template === "research" || template === "macro" ? "agent-x" : undefined,
      finalize: async () => undefined,
      review: async () => ({ pass: true }),
      notifyFailed: async (_owner, _plan, reason) => {
        failedNotifications.push(reason);
      },
    });
    const plan = await svc.plan("owner", planInput());
    await svc.submit("owner", plan);

    // 冲突被拦截：没有生成任何子任务，计划置 failed，并通知父任务失败。
    assert.deepEqual(created, [], "归属冲突时不应生成任何子任务");
    const saved = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    assert.equal(saved?.status, "failed");
    assert.equal(failedNotifications.length, 1);
    assert.match(failedNotifications[0] ?? "", /same Agent/);
  } finally {
    await db.close();
  }
});

test("submit allows two dependent nodes assigned to the same Agent", async () => {
  const db = await createStore();
  try {
    const created: string[] = [];
    // a、b 撞同一 Agent，但 b dependsOn a（显式串行）→ 不算冲突，正常提交。
    const svc = new OrchestratorService(db, {
      createSubtask: async (_owner, _plan, node) => {
        created.push(node.id);
        return `task-${node.id}`;
      },
      resolveAgent: async () => "agent-x",
      finalize: async () => undefined,
      review: async () => ({ pass: true }),
      notifyFailed: async () => undefined,
    });
    const input: OrchestrationPlanInput = {
      parentTaskId: "parent",
      nodes: [
        { id: "a", agentTemplate: "research", title: "a", prompt: "a", dependsOn: [] },
        { id: "b", agentTemplate: "macro", title: "b", prompt: "b", dependsOn: ["a"] },
      ],
    };
    const plan = await svc.plan("owner", input);
    await svc.submit("owner", plan);

    // 只有入度 0 的 a 立即入队；b 依赖 a，保持 pending（与既有 submit 语义一致）。
    assert.deepEqual(created, ["a"], "有显式依赖时同 Agent 复用不拦截");
    const saved = await db.get<OrchestrationPlan>("owner", "orchestration_plans", plan.id);
    assert.equal(saved?.status, "running");
    assert.equal(saved?.nodes.find((n) => n.id === "b")?.status, "pending");
  } finally {
    await db.close();
  }
});
