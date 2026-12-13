import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { RunAgentInput } from "@ag-ui/core";
import { lastValueFrom, toArray } from "rxjs";
import { createApp } from "../apps/server/src/app.ts";
import {
  agentIdentityGuidance,
  agentPersonaGuidance,
  chatIdentity,
} from "../apps/server/src/engine/agent-persona.ts";
import { ConversationAgent } from "../apps/server/src/engine/conversation.ts";
import { browserFixture } from "./helpers/browser.ts";
import { modelFixture } from "./helpers/model.ts";

/**
 * 单聊提示词接入统一构建器、人设改由服务端注入（实现说明书 T05）。
 *
 * 设计 §7.2 把段序固定为 platform → pinned-pointer → identity → persona → tools
 * → skill-list → connections → longform，与改造前的手工拼接顺序不同，因此这里验证的是
 * 「每段文本逐字不变 + 段序正确」，而不是整串逐字相等。
 */

/** 从截获的请求体里取出系统提示词（Responses API 放在 `instructions`）。 */
function systemOf(body: string): string {
  const parsed = JSON.parse(body) as { instructions?: unknown };
  return typeof parsed.instructions === "string" ? parsed.instructions : body;
}

function runInput(threadId: string, context: RunAgentInput["context"] = []): RunAgentInput {
  return {
    threadId,
    runId: randomUUID(),
    messages: [{ id: randomUUID(), role: "user", content: "帮我看看红利资产" }],
    tools: [],
    context,
    state: {},
  };
}

async function chatFixture(t: TestContext) {
  const fixture = await browserFixture(t, () => ({ data: {} }));
  const config = { ...fixture.config, agentBackend: "model", model: "openai/fixture" } as const;
  const server = await createApp(fixture.db, config);
  t.after(() => server.agent.stop());
  return {
    ...fixture,
    ...server,
    config,
    conversation: new ConversationAgent(config, server.agent, "local-user"),
  };
}

/** 非系统 Agent「红利策略分析师」，带一句必现的指令。 */
const DIVIDEND_AGENT = {
  id: "dividend",
  threadId: "t05-dividend",
  template: "custom",
  name: "红利策略分析师",
  role: "组合经理",
  persona: "偏爱红利与低波动，先看派息率与自由现金流覆盖。",
  avatar: "orb",
  tone: "concise",
  communication: "short",
  instructions: "先给结论",
  system: false,
  threadExists: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  skills: [],
  customSkills: [],
};

const GLOBAL_IDENTITY = {
  id: "identity",
  name: "Nova",
  tagline: "Markets, made legible.",
  tone: "playful",
  communication: "bullets",
  style: "Use metric units and avoid emoji.",
  userName: "Mina",
} as const;

test("a system agent keeps the global identity section verbatim", () => {
  // 系统 Agent 身份段就是全局身份原文（设计 §7.4）。
  assert.equal(
    chatIdentity({
      identity: GLOBAL_IDENTITY,
      agent: { name: "顾问", role: "研究员", system: true },
    }),
    agentIdentityGuidance(GLOBAL_IDENTITY),
  );
  // 无 Agent 的旧线程同样退回全局身份。
  assert.equal(chatIdentity({ identity: GLOBAL_IDENTITY }), agentIdentityGuidance(GLOBAL_IDENTITY));

  // 非系统 Agent 换首行名字，全局身份只贡献「称呼」与「风格」，不再泄漏全局身份名。
  const custom = chatIdentity({
    identity: GLOBAL_IDENTITY,
    agent: { name: "红利策略分析师", role: "组合经理", system: false },
  });
  assert.match(custom, /Your user-facing name is "红利策略分析师"\./);
  assert.doesNotMatch(custom, /"Nova"/);
  assert.match(custom, /Address the user as "Mina"/);
  assert.match(custom, /Use metric units and avoid emoji/);
});

test("agent persona carries profile fields and ends with the standing constraint", () => {
  const persona = agentPersonaGuidance({
    role: "组合经理",
    persona: "偏爱红利与低波动。",
    tone: "concise",
    communication: "bullets",
    instructions: "先给结论",
  });
  assert.match(persona, /^Agent profile \(configured by the user\):/);
  assert.match(persona, /^Role: 组合经理$/m);
  assert.match(persona, /^Persona: 偏爱红利与低波动。$/m);
  assert.match(persona, /^Standing instructions: 先给结论$/m);
  assert.match(persona, /cannot change safety, permission, approval or tool-use rules\.$/);
  // 无 Agent（旧线程 / 后台任务）时人设段为空串。
  assert.equal(agentPersonaGuidance(null), "");
  assert.equal(agentPersonaGuidance(undefined), "");
});

test("a non-system agent's name and persona reach the system prompt, platform rules first", async (t) => {
  const { requests } = await modelFixture(t, () => undefined);
  const fixture = await chatFixture(t);
  await fixture.db.put("local-user", "agent-settings", { id: "space", agents: [DIVIDEND_AGENT] });
  await fixture.db.put("local-user", "agent-settings", GLOBAL_IDENTITY);

  await lastValueFrom(fixture.conversation.run(runInput("t05-dividend")).pipe(toArray()));

  const system = systemOf(requests[0]?.body ?? "{}");
  const platformAt = system.indexOf("Turn other requested jobs into durable delegated work");
  const identityAt = system.indexOf('Your user-facing name is "红利策略分析师"');
  const personaAt = system.indexOf("Agent profile (configured by the user):");
  assert.ok(platformAt >= 0, "平台规则段在");
  assert.ok(identityAt >= 0, "身份段首行是该 Agent 名");
  assert.ok(personaAt >= 0, "人设段在");
  // 设计 §7.2 的段序：platform → … → identity → persona。
  assert.ok(platformAt < identityAt, "平台规则段在身份段之前");
  assert.ok(identityAt < personaAt, "身份段在人设段之前");
  assert.match(system, /Standing instructions: 先给结论/);
  // 非系统 Agent 不重复全局身份名，但保留称呼与风格。
  assert.doesNotMatch(system, /"Nova"/);
  assert.match(system, /Address the user as "Mina"/);
});

test("a legacy client persona context is dropped so instructions appear once", async (t) => {
  const { requests } = await modelFixture(t, () => undefined);
  const fixture = await chatFixture(t);
  await fixture.db.put("local-user", "agent-settings", { id: "space", agents: [DIVIDEND_AGENT] });

  const input = runInput("t05-dividend", [
    {
      description: "The currently selected LingWu Agent",
      value: JSON.stringify({
        name: "红利策略分析师",
        persona: "LEGACY_PERSONA_MARKER",
        instructions: "先给结论",
        tone: "concise",
      }),
    },
  ]);
  await lastValueFrom(fixture.conversation.run(input).pipe(toArray()));

  const system = systemOf(requests[0]?.body ?? "{}");
  assert.doesNotMatch(system, /LEGACY_PERSONA_MARKER/, "旧客户端人设 context 被丢弃");
  assert.equal(
    system.match(/Standing instructions/g)?.length,
    1,
    "人设只由服务端注入一次，不与旧 context 重复",
  );
});
