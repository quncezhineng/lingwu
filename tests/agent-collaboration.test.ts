import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { EventType, type RunAgentInput } from "@ag-ui/core";
import { lastValueFrom, toArray } from "rxjs";
import type { PersistedAgentSpace } from "../apps/server/src/agent-space.ts";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import type { AgentMessage } from "../apps/server/src/engine/agent-collaboration.ts";
import { ConversationAgent } from "../apps/server/src/engine/conversation.ts";
import type { AgentTask } from "../packages/domain/src/agent.ts";
import type { OrchestrationPlan } from "../packages/domain/src/orchestration.ts";
import { browserFixture } from "./helpers/browser.ts";
import { modelFixture } from "./helpers/model.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const OWNER = "local-user";

function customAgent(
  id: string,
  name: string,
  role: string,
): PersistedAgentSpace["agents"][number] {
  return {
    id,
    threadId: `${id}-thread`,
    template: "custom",
    name,
    role,
    persona: `${role}，独立完成任务并给出简短报告。`,
    avatar: "moon",
    system: false,
    threadExists: false,
    createdAt: NOW,
    skills: [],
    customSkills: [],
  };
}

function agentSpace(): PersistedAgentSpace {
  return {
    version: 1,
    currentAgentId: "system-agent",
    agents: [
      {
        id: "system-agent",
        threadId: "main-thread",
        template: "general",
        name: "小悟",
        role: "系统智能体",
        persona: "拆解目标、派发任务并汇总简短报告。",
        avatar: "orb",
        system: true,
        threadExists: true,
        createdAt: NOW,
        skills: [],
        customSkills: [],
      },
      customAgent("research", "研究 Agent", "研究员"),
      customAgent("risk", "风控 Agent", "风险官"),
    ],
    preferences: { name: "", risk: "", markets: [], areas: [], goal: "", horizon: "" },
    onboardingDone: true,
    onboardingStep: 4,
  };
}

async function appFixture(t: TestContext, model = false) {
  const browser = await browserFixture(t, () => ({ data: {} }));
  const config: Config = {
    ...browser.config,
    agentBackend: model ? "model" : browser.config.agentBackend,
    ...(model ? { model: "openai/fixture" } : {}),
  };
  const server = await createApp(browser.db, config);
  t.after(() => server.agent.stop());
  await browser.db.put(OWNER, "agent-settings", { id: "space", ...agentSpace() });
  return { ...browser, ...server, config };
}

function conversationInput(threadId: string, content: string): RunAgentInput {
  return {
    threadId,
    runId: randomUUID(),
    messages: [{ id: randomUUID(), role: "user", content }],
    tools: [],
    context: [],
    state: {},
  };
}

function toolNames(body: string): string[] {
  const parsed = JSON.parse(body) as { tools?: { name?: unknown }[] };
  return (parsed.tools ?? [])
    .map((tool) => tool.name)
    .filter((name): name is string => typeof name === "string");
}

test("SendToAgent commits an independent recipient task and idempotently returns acceptance", async (t) => {
  const fixture = await appFixture(t);
  const accepted = await fixture.agent.sendToAgent(
    OWNER,
    { target: "研究 Agent", text: "独立整理比特币风险来源", title: "风险资料" },
    "system-agent",
    "request-1",
    "parent-task-1",
  );

  assert.equal(accepted.asynchronous, true);
  assert.equal(accepted.recipient.id, "research");
  assert.equal(accepted.task.status, "queued");
  assert.equal(accepted.task.threadId, "research-thread");
  assert.equal(accepted.task.assignedAgent, "research");
  assert.equal(accepted.task.delegatedBy, "system-agent");
  assert.equal(accepted.task.parentTaskId, "parent-task-1");
  assert.equal(accepted.task.input.origin, "agent_message");
  assert.match(accepted.task.prompt, /short report|concise report/i);
  assert.match(accepted.task.prompt, /独立整理比特币风险来源/);

  const repeated = await fixture.agent.sendToAgent(
    OWNER,
    { target: "research", text: "独立整理比特币风险来源", title: "风险资料" },
    "system-agent",
    "request-1",
    "parent-task-1",
  );
  assert.equal(repeated.task.id, accepted.task.id);
  assert.equal(repeated.message.id, accepted.message.id);
  assert.equal((await fixture.db.list<AgentTask>(OWNER, "tasks")).length, 1);
  assert.equal((await fixture.db.list<AgentMessage>(OWNER, "agent_messages")).length, 1);

  await assert.rejects(
    fixture.agent.sendToAgent(
      OWNER,
      { target: "system-agent", text: "不能自发" },
      "system-agent",
      "self-1",
    ),
    /不能向自己/,
  );
  await assert.rejects(
    fixture.agent.sendToAgent(
      "another-owner",
      { target: "research", text: "不能跨账户" },
      "system-agent",
      "cross-owner-1",
    ),
    /空间尚未初始化/,
  );
});

test("a recipient result creates one delayed reply task and repeated settlement is idempotent", async (t) => {
  const fixture = await appFixture(t);
  const accepted = await fixture.agent.sendToAgent(
    OWNER,
    { target: "risk", text: "检查杠杆与流动性风险" },
    "system-agent",
    "request-settle-1",
  );
  assert.equal(accepted.message.replyTaskId, undefined);

  await fixture.db.put(OWNER, "tasks", {
    ...accepted.task,
    status: "succeeded",
    result: "简报：主要风险是杠杆、深度不足与极端行情滑点。",
    updatedAt: new Date().toISOString(),
  });
  const terminal = await fixture.agent.getTask(OWNER, accepted.task.id);
  await fixture.agent.collaboration.settle(OWNER, terminal);

  const message = await fixture.db.get<AgentMessage>(OWNER, "agent_messages", accepted.message.id);
  assert.equal(message?.status, "succeeded");
  assert.ok(message?.replyTaskId);
  const reply = await fixture.agent.getTask(OWNER, message.replyTaskId);
  assert.equal(reply.input.origin, "agent_reply");
  assert.equal(reply.threadId, "main-thread");
  assert.equal(reply.assignedAgent, "system-agent");
  assert.match(reply.prompt, /杠杆、深度不足/);
  assert.match(reply.prompt, /Do not send another reply/);

  await fixture.agent.collaboration.settle(OWNER, terminal);
  assert.equal((await fixture.db.list<AgentTask>(OWNER, "tasks")).length, 2);
  assert.equal((await fixture.db.list<AgentMessage>(OWNER, "agent_messages")).length, 1);
});

test("the main Agent creates a durable DAG whose specialist children use independent contexts", async (t) => {
  const { requests } = await modelFixture(t, (index) => {
    if (index === 0)
      return {
        name: "submit_orchestration",
        arguments: {
          nodes: [
            {
              id: "fundamentals",
              agentTemplate: "research",
              title: "研究基本面",
              prompt: "只分析基本面并返回简报",
              dependsOn: [],
            },
            {
              id: "risks",
              agentTemplate: "risk",
              title: "检查风险",
              prompt: "只检查风险并返回简报",
              dependsOn: [],
            },
          ],
        },
      };
    if (index === 1) return { name: "finish_task", arguments: { summary: "基本面简报" } };
    if (index === 2) return { name: "finish_task", arguments: { summary: "风险简报" } };
    return undefined;
  });
  const fixture = await appFixture(t, true);
  const parent = await fixture.agent.createTask(
    OWNER,
    {
      kind: "agent",
      title: "完整研究比特币",
      prompt: "拆分基本面与风险，完成后汇总",
      input: { forceOrchestration: true },
    },
    undefined,
    false,
    "main-thread",
  );

  await fixture.agent.worker.tick();
  const waiting = await fixture.agent.getTask(OWNER, parent.id);
  assert.equal(waiting.status, "waiting_input");
  assert.ok(waiting.orchestrationId);
  assert.ok(requests[0]);
  assert.ok(toolNames(requests[0].body).includes("SendToAgent"));
  assert.ok(toolNames(requests[0].body).includes("submit_orchestration"));
  assert.match(requests[0].body, /Available Agent roster/);
  assert.match(requests[0].body, /research-thread/);

  const plan = await fixture.db.get<OrchestrationPlan>(
    OWNER,
    "orchestration_plans",
    waiting.orchestrationId,
  );
  assert.equal(plan?.status, "running");
  assert.equal(plan?.nodes.length, 2);
  const childIds =
    plan?.nodes.map((node) => node.taskId).filter((id): id is string => Boolean(id)) ?? [];
  assert.equal(new Set(childIds).size, 2);

  await fixture.agent.worker.tick();
  const completedParent = await fixture.agent.getTask(OWNER, parent.id);
  assert.equal(
    completedParent.status,
    "succeeded",
    completedParent.error ?? completedParent.question,
  );
  assert.match(completedParent.result ?? "", /基本面简报|风险简报/);
  const children = await Promise.all(childIds.map((id) => fixture.agent.getTask(OWNER, id)));
  assert.deepEqual(
    children.map((child) => child.status),
    ["succeeded", "succeeded"],
  );
  assert.deepEqual(
    new Set(children.map((child) => child.threadId)),
    new Set(["research-thread", "risk-thread"]),
  );
  for (const request of requests.slice(1, 3)) {
    assert.ok(!toolNames(request.body).includes("submit_orchestration"));
    assert.ok(toolNames(request.body).includes("SendToAgent"));
    assert.match(request.body, /short report/i);
  }
});

test("system chat orchestrate_task starts a forced durable parent after the user turn", async (t) => {
  const { requests } = await modelFixture(
    t,
    (index) =>
      index === 0
        ? {
            name: "orchestrate_task",
            arguments: { title: "研究团队", prompt: "让研究和风控分别完成分析" },
          }
        : undefined,
    { assistantText: () => "已受理，结果稍后汇总。" },
  );
  const fixture = await appFixture(t, true);
  const conversation = new ConversationAgent(fixture.config, fixture.agent, OWNER);
  const events = await lastValueFrom(
    conversation.run(conversationInput("main-thread", "拆任务派给研究和风控")).pipe(toArray()),
  );
  assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
  assert.ok(toolNames(requests[0]?.body ?? "{}").includes("orchestrate_task"));
  assert.ok(toolNames(requests[0]?.body ?? "{}").includes("SendToAgent"));

  const tasks = await fixture.db.list<AgentTask>(OWNER, "tasks");
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]?.title, "研究团队");
  assert.equal(tasks[0]?.input.forceOrchestration, true);
  assert.equal(tasks[0]?.status, "queued", "私聊结束后父任务恢复排队");
  assert.equal(tasks[0]?.state.conversationPreemption, undefined);
});
