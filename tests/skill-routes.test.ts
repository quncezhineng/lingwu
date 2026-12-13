import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import {
  type Config,
  defaultPinnedFullMax,
  defaultPromptPinnedBudget,
} from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { resolveEffectiveSkills } from "../apps/server/src/engine/pinned-skills.ts";
import {
  PINNED_BODY_HEADING,
  renderPinnedTrailer,
} from "../apps/server/src/engine/prompt-builder.ts";
import { DEFAULT_SKILL_POLICY } from "../apps/server/src/engine/skill-policy.ts";
import {
  type EffectiveSkillsResponse,
  PINNED_LIMIT_AGENT,
  PINNED_LIMIT_CHANNEL,
  type PinnedPreviewResponse,
} from "../packages/domain/src/skills.ts";

/** 常驻技能只读接口的验收（实现说明书 T14）。 */
const DIVIDEND = "high-dividend-analysis";

type App = Awaited<ReturnType<typeof createApp>>;

let directory: string;
let db: Store;
let server: App;
let alice: string;
let bob: string;

function config(dataDir: string): Config {
  return {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir,
    agentBackend: "sample",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: [],
  };
}

function headers(token = alice) {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

/** 一份带「红利策略分析师」与系统 Agent 的最小空间快照。 */
function agentState() {
  return {
    version: 1,
    currentAgentId: "system-agent",
    agents: [
      {
        id: "system-agent",
        threadId: "main-thread",
        template: "general",
        name: "Ada",
        role: "投研助理",
        persona: "先给结论，再说明依据。",
        avatar: "orb",
        system: true,
        threadExists: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        skills: [],
        customSkills: [],
      },
      {
        id: "a_dividend",
        threadId: "t_dividend",
        template: "custom",
        name: "红利策略分析师",
        role: "红利策略分析师",
        persona: "只做高股息口径的分析。",
        avatar: "bloom",
        system: false,
        threadExists: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        // 导入内置「红利策略分析师」的效果：技能随导入落到用户自己名下并默认常驻
        // （非平台锁定，用户可自行取消 / 卸载）。
        installedSkills: ["high-dividend-analysis"],
        pinnedSkillIds: ["high-dividend-analysis"],
        skills: [],
        customSkills: [],
        marketSource: "builtin:dividend-analyst",
      },
    ],
    preferences: {
      name: "Ada",
      risk: "balanced",
      markets: ["A股"],
      areas: ["科技"],
      goal: "持续跟踪",
      horizon: "3 years",
    },
    onboardingDone: true,
    onboardingStep: 4,
  };
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-skill-routes-"));
  db = await createStore({ dataDir: join(directory, "db") });
  server = await createApp(db, config(directory));
  alice = (await server.auth.issue("alice")).token;
  bob = (await server.auth.issue("bob")).token;
  const saved = await server.app.request("/api/agent-space", {
    method: "PUT",
    headers: headers(alice),
    body: JSON.stringify(agentState()),
  });
  assert.equal(saved.status, 200);
});

after(async () => {
  await server.agent.stop();
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

test("the imported dividend analyst keeps the skill pinned, as its own (unlocked)", async () => {
  const response = await server.app.request("/api/skills/effective?agentId=a_dividend", {
    headers: headers(alice),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as EffectiveSkillsResponse;
  assert.equal(body.agentId, "a_dividend");
  assert.equal(body.limit, PINNED_LIMIT_AGENT);
  assert.equal(body.userPinnedCount, 1, "导入后默认常驻计入用户常驻");
  assert.equal(body.budget.pinnedTokens, defaultPromptPinnedBudget);
  assert.ok(body.budget.usedTokens > 0, "默认常驻应计入 usedTokens");
  const first = body.skills[0];
  assert.ok(first, "应至少有一项技能");
  assert.equal(first.id, DIVIDEND);
  assert.equal(first.origin, "agent", "技能归属用户自己，不是平台锁定");
  assert.equal(first.locked, false, "用户可自行取消常驻 / 卸载");
  assert.equal(first.pinned, true);
  assert.equal(first.mode, "full");
  assert.ok(first.estTokens > 0);
  assert.equal(first.noteZh, undefined, "非锁定项不带「为什么不能移除」的说明");
});

test("the system agent no longer pre-installs the dividend skill", async () => {
  const response = await server.app.request("/api/skills/effective?agentId=system-agent", {
    headers: headers(alice),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as EffectiveSkillsResponse;
  assert.equal(body.userPinnedCount, 0);
  assert.equal(body.budget.usedTokens, 0, "系统 Agent 不再默认装技能，占用为 0");
  assert.equal(
    body.skills.some((skill) => skill.id === DIVIDEND),
    false,
    "系统 Agent 默认不带高股息分析",
  );
});

test("another owner cannot read this owner's agent", async () => {
  assert.equal(
    (
      await server.app.request("/api/skills/effective?agentId=a_dividend", {
        headers: headers(bob),
      })
    ).status,
    404,
  );
});

test("effective requires at least one of agentId or channelId", async () => {
  assert.equal(
    (await server.app.request("/api/skills/effective", { headers: headers(alice) })).status,
    404,
  );
});

test("the pinned preview matches the trailer the builder would inject", async () => {
  const response = await server.app.request(
    "/api/skills/pinned-preview?agentId=a_dividend&mode=reply",
    { headers: headers(alice) },
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as PinnedPreviewResponse;
  assert.ok(body.text.startsWith(PINNED_BODY_HEADING));
  assert.ok(body.tokens > 0);
  assert.equal(body.sections.length, 1);
  assert.equal(body.sections[0]?.id, DIVIDEND);
  assert.equal(body.sections[0]?.mode, "full");
  assert.equal(body.sections[0]?.origin, "agent");
  assert.equal(body.sections[0]?.locked, false);

  // 与构建器同配置直接渲染的尾部逐字相等（同一函数，不能各写一套）。
  const { owner } = await server.auth.profile(`Bearer ${alice}`);
  const space = await db.get<{ agents: { id: string; marketSource?: string }[] }>(
    owner,
    "agent-settings",
    "space",
  );
  const agent = space?.agents.find((item) => item.id === "a_dividend");
  assert.ok(space, "owner 的空间应存在");
  assert.ok(agent, "红利策略分析师应存在");
  const { pinned } = resolveEffectiveSkills({
    space: space as never,
    policy: DEFAULT_SKILL_POLICY,
    agent: agent as never,
  });
  const expected = renderPinnedTrailer(pinned, {
    mode: "channel-reply",
    perSkillFullMax: defaultPinnedFullMax,
    budget: defaultPromptPinnedBudget,
  });
  assert.equal(body.text, expected.text);
});

test("the pinned preview rejects an unknown mode", async () => {
  assert.equal(
    (
      await server.app.request("/api/skills/pinned-preview?agentId=a_dividend&mode=zzz", {
        headers: headers(alice),
      })
    ).status,
    422,
  );
});

test("a channel reports its own pinned skill and the member maximum budget", async () => {
  const created = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(alice),
    body: JSON.stringify({
      name: "红利研究",
      agentIds: ["system-agent", "a_dividend"],
      leaderId: "a_dividend",
      installedSkills: [DIVIDEND],
      pinnedSkillIds: [DIVIDEND],
    }),
  });
  assert.equal(created.status, 201);
  const channel = (await created.json()) as { id: string };

  const response = await server.app.request(`/api/skills/effective?channelId=${channel.id}`, {
    headers: headers(alice),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as EffectiveSkillsResponse;
  assert.equal(body.channelId, channel.id);
  assert.equal(body.limit, PINNED_LIMIT_CHANNEL);
  assert.equal(body.userPinnedCount, 1);
  const target = body.skills.find((skill) => skill.id === DIVIDEND);
  assert.ok(target);
  assert.equal(target.origin, "channel");
  assert.equal(target.pinned, true);
  assert.ok(body.budget.usedTokens > 0);

  // assign 模式一律要点注入。
  const preview = await server.app.request(
    `/api/skills/pinned-preview?channelId=${channel.id}&mode=assign`,
    { headers: headers(alice) },
  );
  assert.equal(preview.status, 200);
  const previewBody = (await preview.json()) as PinnedPreviewResponse;
  assert.equal(previewBody.sections[0]?.mode, "summary");
});

test("the skill policy endpoint exposes the platform configuration", async () => {
  const response = await server.app.request("/api/skill-policy", { headers: headers(alice) });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    version: number;
    entries: { skillId: string; pinned: boolean; noteZh: string; targets: unknown[] }[];
  };
  assert.equal(body.version, DEFAULT_SKILL_POLICY.version);
  // 默认策略不带任何平台锁定条目：内置智能体的默认技能走导入预置，不由平台锁定。
  assert.deepEqual(body.entries, []);
});

test("all pinned-skill routes are hidden while the feature flag is off", async () => {
  const off = await createApp(db, { ...config(directory), pinnedSkills: false });
  try {
    assert.equal(
      (await off.app.request("/api/skills/effective?agentId=system-agent", { headers: headers() }))
        .status,
      404,
    );
    assert.equal(
      (
        await off.app.request("/api/skills/pinned-preview?agentId=system-agent", {
          headers: headers(),
        })
      ).status,
      404,
    );
    assert.equal((await off.app.request("/api/skill-policy", { headers: headers() })).status, 404);
  } finally {
    await off.agent.stop();
  }
});
