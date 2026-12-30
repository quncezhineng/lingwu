import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { EventType, type RunAgentInput } from "@ag-ui/core";
import { lastValueFrom, toArray } from "rxjs";
import {
  createAgentInSpace,
  createTeamChannelInSpace,
  listAgentsInSpace,
} from "../apps/server/src/agent-management.ts";
import { agentSpaceSchema, type PersistedAgentSpace } from "../apps/server/src/agent-space.ts";
import { createApp } from "../apps/server/src/app.ts";
import { ConversationAgent } from "../apps/server/src/engine/conversation.ts";
import type { Channel } from "../packages/domain/src/channel.ts";
import { browserFixture } from "./helpers/browser.ts";
import { modelFixture } from "./helpers/model.ts";

const NOW = "2026-01-01T00:00:00.000Z";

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
    persona: `${role}，说明依据和不确定性。`,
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
        persona: "帮助用户创建和编排智能体。",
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

test("create_agent initializes a missing space and retries return the same Agent", async (t) => {
  const fixture = await browserFixture(t, () => ({ data: {} }));
  const input = {
    name: "比特币交易 Agent",
    role: "数字资产策略研究员",
    instructions: "区分研究、模拟交易和真实交易，不承诺收益。",
  };
  const created = await createAgentInSpace(fixture.db, "local-user", input, "main-thread");
  assert.equal(created.created, true);
  assert.equal(created.agent.name, input.name);
  assert.equal(created.agent.system, false);
  assert.notEqual(created.agent.threadId, "main-thread");

  const saved = await fixture.db.get<PersistedAgentSpace & { id: string }>(
    "local-user",
    "agent-settings",
    "space",
  );
  assert.ok(saved);
  const { id: _id, ...state } = saved;
  assert.doesNotThrow(() => agentSpaceSchema.parse(state));
  assert.equal(saved.currentAgentId, "system-agent");
  assert.equal(saved.agents.length, 2);
  assert.equal(saved.agents[1]?.instructions, input.instructions);

  const repeated = await createAgentInSpace(fixture.db, "local-user", input, "main-thread");
  assert.equal(repeated.created, false);
  assert.equal(repeated.agent.id, created.agent.id);
  assert.equal(
    (await fixture.db.get<PersistedAgentSpace>("local-user", "agent-settings", "space"))?.agents
      .length,
    2,
  );
  assert.deepEqual(
    (await listAgentsInSpace(fixture.db, "local-user")).agents.map((a) => a.name),
    ["小悟", "比特币交易 Agent"],
  );
});

test("create_agent reports the space limit and reserves the system Agent name", async (t) => {
  const fixture = await browserFixture(t, () => ({ data: {} }));
  // Build an explicit valid 20-Agent state: one system Agent plus 19 custom Agents.
  const base = agentSpace();
  const system = base.agents[0];
  assert.ok(system);
  base.agents = [
    system,
    ...Array.from({ length: 19 }, (_, index) =>
      customAgent(`custom-${index}`, `自定义 ${index}`, "助理"),
    ),
  ];
  await fixture.db.put("local-user", "agent-settings", { id: "space", ...base });
  await assert.rejects(
    createAgentInSpace(fixture.db, "local-user", { name: "超额 Agent" }, "main-thread"),
    /20 个上限/,
  );
  await assert.rejects(
    createAgentInSpace(fixture.db, "local-user", { name: "小悟" }, "main-thread"),
    /系统智能体/,
  );
});

test("team channels resolve names and IDs, keep the leader, and are idempotent", async (t) => {
  const fixture = await browserFixture(t, () => ({ data: {} }));
  await fixture.db.put("local-user", "agent-settings", { id: "space", ...agentSpace() });
  const input = {
    name: "数字资产研究团队",
    members: ["研究 Agent", "risk"],
    description: "研究与风控协作",
    leader: "风控 Agent",
  };
  const created = await createTeamChannelInSpace(fixture.db, "local-user", input);
  assert.equal(created.created, true);
  assert.deepEqual(created.channel.agentIds, ["research", "risk"]);
  assert.equal(created.channel.leaderId, "risk");
  assert.deepEqual(
    created.members.map((member) => member.name),
    ["研究 Agent", "风控 Agent"],
  );

  const repeated = await createTeamChannelInSpace(fixture.db, "local-user", input);
  assert.equal(repeated.created, false);
  assert.equal(repeated.channel.id, created.channel.id);
  assert.deepEqual(await fixture.db.list<Channel>("local-user", "channels"), [created.channel]);
});

test("team creation fails clearly for unknown, duplicate or ambiguous members", async (t) => {
  const fixture = await browserFixture(t, () => ({ data: {} }));
  await fixture.db.put("local-user", "agent-settings", { id: "space", ...agentSpace() });
  await assert.rejects(
    createTeamChannelInSpace(fixture.db, "local-user", {
      name: "缺少成员",
      members: ["研究 Agent", "不存在的 Agent"],
    }),
    /未找到智能体“不存在的 Agent”/,
  );
  await assert.rejects(
    createTeamChannelInSpace(fixture.db, "local-user", {
      name: "重复成员",
      members: ["研究 Agent", "research"],
    }),
    { message: "团队频道至少需要两名不同的智能体成员。" },
  );

  const ambiguous = agentSpace();
  ambiguous.agents.push(customAgent("research-copy", "研究 Agent", "另一位研究员"));
  await fixture.db.put("local-user", "agent-settings", { id: "space", ...ambiguous });
  await assert.rejects(
    createTeamChannelInSpace(fixture.db, "local-user", {
      name: "重名成员",
      members: ["研究 Agent", "风控 Agent"],
    }),
    /有多个智能体名为“研究 Agent”/,
  );
  assert.deepEqual(await fixture.db.list("local-user", "channels"), []);
});

async function conversationFixture(t: TestContext) {
  const browser = await browserFixture(t, () => ({ data: {} }));
  const config = { ...browser.config, agentBackend: "model", model: "openai/fixture" } as const;
  const server = await createApp(browser.db, config);
  t.after(() => server.agent.stop());
  await browser.db.put("local-user", "agent-settings", { id: "space", ...agentSpace() });
  return {
    ...browser,
    ...server,
    conversation: new ConversationAgent(config, server.agent, "local-user"),
  };
}

function input(threadId: string, content: string): RunAgentInput {
  return {
    threadId,
    runId: randomUUID(),
    messages: [{ id: randomUUID(), role: "user", content }],
    tools: [],
    context: [],
    state: {},
  };
}

function requestTools(body: string): string[] {
  const parsed = JSON.parse(body) as { tools?: { name?: unknown }[] };
  return (parsed.tools ?? [])
    .map((tool) => tool.name)
    .filter((name): name is string => typeof name === "string");
}

test("system chat really creates an Agent and then its team channel", async (t) => {
  const { requests } = await modelFixture(
    t,
    (index) => {
      if (index === 0)
        return {
          name: "create_agent",
          arguments: { name: "比特币交易 Agent", role: "数字资产策略研究员" },
        };
      if (index === 1)
        return {
          name: "create_team_channel",
          arguments: {
            name: "比特币策略团队",
            members: ["比特币交易 Agent", "研究 Agent", "风控 Agent"],
            description: "策略、研究与风控协作",
          },
        };
      return undefined;
    },
    { assistantText: () => "已创建。" },
  );
  const fixture = await conversationFixture(t);
  const events = await lastValueFrom(
    fixture.conversation
      .run(input("main-thread", "创建比特币交易 Agent，再和研究、风控 Agent 组成团队"))
      .pipe(toArray()),
  );
  assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
  const results = events.flatMap((event) =>
    event.type === EventType.TOOL_CALL_RESULT &&
    "content" in event &&
    typeof event.content === "string"
      ? [JSON.parse(event.content)]
      : [],
  );
  assert.equal(results[0].created, true);
  assert.equal(results[0].agent.name, "比特币交易 Agent");
  assert.equal(results[1].created, true);
  assert.equal(results[1].channel.name, "比特币策略团队");
  assert.equal(results[1].members.length, 3);

  const saved = await fixture.db.get<PersistedAgentSpace>("local-user", "agent-settings", "space");
  assert.equal(saved?.currentAgentId, "system-agent");
  assert.equal(saved?.agents.length, 4);
  const channels = await fixture.db.list<Channel>("local-user", "channels");
  assert.equal(channels.length, 1);
  assert.equal(channels[0]?.agentIds.length, 3);
  assert.ok(channels[0]?.agentIds.includes(results[0].agent.id));

  const tools = requestTools(requests[0]?.body ?? "{}");
  assert.ok(tools.includes("list_agents"));
  assert.ok(tools.includes("create_agent"));
  assert.ok(tools.includes("create_team_channel"));
  assert.match(requests[0]?.body ?? "", /call create_agent immediately/);
  assert.equal(requests.length, 3);
});

test("ordinary business Agents do not receive Agent or channel management tools", async (t) => {
  const { requests } = await modelFixture(t, () => undefined, {
    assistantText: () => "我会继续处理研究任务。",
  });
  const fixture = await conversationFixture(t);
  await lastValueFrom(
    fixture.conversation.run(input("risk-thread", "帮我创建另一个 Agent")).pipe(toArray()),
  );
  const tools = requestTools(requests[0]?.body ?? "{}");
  assert.ok(!tools.includes("list_agents"));
  assert.ok(!tools.includes("create_agent"));
  assert.ok(!tools.includes("create_team_channel"));
  assert.doesNotMatch(requests[0]?.body ?? "", /call create_agent immediately/);
  assert.equal((await fixture.db.list("local-user", "channels")).length, 0);
});
