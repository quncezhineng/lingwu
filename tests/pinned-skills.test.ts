import assert from "node:assert/strict";
import test from "node:test";
import { readInstalledSkill } from "../apps/server/src/engine/bot-skills.ts";
import { resolveEffectiveSkills, sanitizePinned } from "../apps/server/src/engine/pinned-skills.ts";
import { DEFAULT_SKILL_POLICY, type SkillPolicy } from "../apps/server/src/engine/skill-policy.ts";
import type { Channel } from "../packages/domain/src/channel.ts";

/** 生效技能解析的验收（实现说明书 T12）。 */
const DIVIDEND = "high-dividend-analysis";

/**
 * 平台锁定策略夹具（不是默认值）。
 *
 * 默认策略已不含任何锁定条目（`DEFAULT_SKILL_POLICY.entries` 为空），这里用一份
 * 测试策略单独覆盖「平台锁定安装 / 常驻」这条代码路径，避免测试耦合平台默认值。
 */
const LOCK_POLICY: SkillPolicy = {
  version: 1,
  entries: [
    {
      skillId: DIVIDEND,
      locked: true,
      pinned: true,
      targets: [{ kind: "agents", marketSources: ["builtin:dividend-analyst"] }],
      noteZh: "红利策略分析师按这份方法做分析，保证口径一致。",
    },
  ],
};

function channel(partial: Partial<Channel> & Pick<Channel, "id" | "name" | "agentIds">): Channel {
  return {
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  };
}

test("a platform lock policy installs and pins the skill for its target", () => {
  const agent = {
    id: "a_dividend",
    threadId: "t_dividend",
    installedSkills: [] as string[],
    marketSource: "builtin:dividend-analyst",
  };
  const { installed, pinned } = resolveEffectiveSkills({
    space: { agents: [agent] },
    policy: LOCK_POLICY,
    agent,
  });

  const target = installed.find((skill) => skill.id === DIVIDEND);
  assert.ok(target, "installed 应含高股息分析");
  assert.equal(target.locked, true, "平台策略条目一律锁定");
  assert.equal(target.origin, "platform");
  assert.equal(pinned.length, 1);
  assert.equal(pinned[0]?.id, DIVIDEND);
  assert.equal(pinned[0]?.tier, 1, "平台锁定常驻是 tier 1");
  assert.equal(pinned[0]?.locked, true);
});

test("the default policy does not install the dividend skill for the market agent", () => {
  const agent = {
    id: "a_dividend",
    threadId: "t_dividend",
    installedSkills: [] as string[],
    marketSource: "builtin:dividend-analyst",
  };
  const { installed, pinned } = resolveEffectiveSkills({
    space: { agents: [agent] },
    policy: DEFAULT_SKILL_POLICY,
    agent,
  });

  assert.equal(
    installed.some((skill) => skill.id === DIVIDEND),
    false,
    "默认策略不锁定任何技能",
  );
  assert.equal(pinned.length, 0);
});

test("the imported dividend analyst pins the skill as its own, unlocked", () => {
  const agent = {
    id: "a_dividend",
    threadId: "t_dividend",
    installedSkills: [DIVIDEND],
    pinnedSkillIds: [DIVIDEND],
    marketSource: "builtin:dividend-analyst",
  };
  const { installed, pinned } = resolveEffectiveSkills({
    space: { agents: [agent] },
    policy: DEFAULT_SKILL_POLICY,
    agent,
  });

  const target = pinned.find((skill) => skill.id === DIVIDEND);
  assert.ok(target, "导入后默认常驻");
  assert.equal(target.tier, 3, "属于用户常驻，非平台锁定");
  assert.equal(target.locked, false, "用户可自行取消 / 卸载");
  assert.equal(installed.find((skill) => skill.id === DIVIDEND)?.locked, false);
});

test("the system agent does not pre-install the dividend skill", () => {
  const agent = { id: "system-agent", threadId: "t_system", system: true };
  const { installed, pinned } = resolveEffectiveSkills({
    space: { agents: [agent] },
    policy: DEFAULT_SKILL_POLICY,
    agent,
  });

  assert.equal(
    installed.some((skill) => skill.id === DIVIDEND),
    false,
    "系统 Agent 不再默认装高股息分析",
  );
  assert.equal(pinned.length, 0, "系统 Agent 默认没有常驻技能");
});

test("a user can install and pin the dividend skill on the system agent as tier 3", () => {
  const agent = {
    id: "system-agent",
    threadId: "t_system",
    system: true,
    installedSkills: [DIVIDEND],
    pinnedSkillIds: [DIVIDEND],
  };
  const { installed, pinned } = resolveEffectiveSkills({
    space: { agents: [agent] },
    policy: DEFAULT_SKILL_POLICY,
    agent,
  });

  const target = pinned.find((skill) => skill.id === DIVIDEND);
  assert.ok(target, "用户常驻应生效");
  assert.equal(target.tier, 3);
  assert.equal(target.locked, false, "用户自行安装的技能不再被平台锁定");
  assert.equal(installed.find((skill) => skill.id === DIVIDEND)?.locked, false);
});

test("a skill pinned on both a channel and an agent is injected once at the higher tier", () => {
  const agent = { id: "a1", threadId: "t1", pinnedSkillIds: [DIVIDEND] };
  const targetChannel = channel({
    id: "c1",
    name: "红利组合",
    agentIds: ["a1", "a2"],
    installedSkills: [DIVIDEND],
    pinnedSkillIds: [DIVIDEND],
  });
  const { pinned } = resolveEffectiveSkills({
    space: { agents: [agent] },
    policy: DEFAULT_SKILL_POLICY,
    agent,
    channel: targetChannel,
  });

  const matches = pinned.filter((skill) => skill.id === DIVIDEND);
  assert.equal(matches.length, 1, "同一技能只注入一次");
  assert.equal(matches[0]?.tier, 2, "频道层级高于 Agent");
});

test("use_skill reads a locked skill even when the agent never installed it", async () => {
  const space = {
    agents: [
      {
        id: "a_dividend",
        threadId: "t_dividend",
        installedSkills: [] as string[],
        marketSource: "builtin:dividend-analyst",
      },
    ],
  };
  const db = { get: async <T>() => space as T };

  const found = await readInstalledSkill(db, "owner", "t_dividend", DIVIDEND, LOCK_POLICY);
  assert.ok(
    "body" in found && typeof found.body === "string" && found.body.length > 0,
    "锁定技能应能读到正文",
  );
  assert.equal("id" in found && found.id, DIVIDEND);

  // 同一 Agent 未命中的其他技能仍报未安装，避免越权读取。
  const missing = await readInstalledSkill(db, "owner", "t_dividend", "not-locked", LOCK_POLICY);
  assert.deepEqual(missing, { error: "That skill is not installed on this agent." });
});

test("sanitizePinned drops ids that are not effective or are platform-locked", () => {
  // 用平台锁定策略夹具覆盖「tier 1 id 不可写进用户配置」这条路径：此时 DIVIDEND 被
  // 平台锁定常驻，用户不能把它写进 pinnedSkillIds；unknown-skill 未安装也一并剔除。
  const state = {
    agents: [
      {
        id: "a_dividend",
        threadId: "t_dividend",
        installedSkills: ["3-statement-model"],
        marketSource: "builtin:dividend-analyst",
        pinnedSkillIds: [DIVIDEND, "3-statement-model", "unknown-skill"],
      },
    ],
  };
  const result = sanitizePinned(state, LOCK_POLICY);
  assert.equal(result.sanitized, true);
  assert.deepEqual(state.agents[0]?.pinnedSkillIds, ["3-statement-model"]);
  assert.deepEqual(result.removed.sort(), [DIVIDEND, "unknown-skill"].sort());
});

test("sanitizePinned leaves a clean config untouched", () => {
  const state = {
    agents: [
      {
        id: "a1",
        threadId: "t1",
        installedSkills: ["3-statement-model"],
        pinnedSkillIds: ["3-statement-model"],
      },
    ],
  };
  const result = sanitizePinned(state, DEFAULT_SKILL_POLICY);
  assert.equal(result.sanitized, false);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(state.agents[0]?.pinnedSkillIds, ["3-statement-model"]);
});
