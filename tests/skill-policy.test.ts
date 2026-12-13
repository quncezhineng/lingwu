import assert from "node:assert/strict";
import test from "node:test";
import { type BuiltinSkill, loadBuiltinSkills } from "../apps/server/src/engine/bot-skills.ts";
import {
  DEFAULT_SKILL_POLICY,
  lintSkillPolicy,
  loadSkillPolicy,
  policyEntriesFor,
  resetSkillPolicyCache,
  type SkillPolicy,
} from "../apps/server/src/engine/skill-policy.ts";

test("system-agent target matches only the system agent", () => {
  const policy: SkillPolicy = {
    version: 1,
    entries: [
      {
        skillId: "s",
        locked: true,
        pinned: false,
        targets: [{ kind: "system-agent" }],
        noteZh: "",
      },
    ],
  };
  assert.equal(policyEntriesFor(policy, { agent: { system: true } }).length, 1);
  assert.equal(policyEntriesFor(policy, { agent: { system: false } }).length, 0);
  assert.equal(policyEntriesFor(policy, { channel: {} }).length, 0);
});

test("agents target matches by marketSource list", () => {
  const policy: SkillPolicy = {
    version: 1,
    entries: [
      {
        skillId: "s",
        locked: true,
        pinned: true,
        targets: [{ kind: "agents", marketSources: ["builtin:dividend-analyst"] }],
        noteZh: "",
      },
    ],
  };
  assert.equal(
    policyEntriesFor(policy, { agent: { marketSource: "builtin:dividend-analyst" } }).length,
    1,
  );
  assert.equal(policyEntriesFor(policy, { agent: { marketSource: "builtin:other" } }).length, 0);
  assert.equal(policyEntriesFor(policy, { agent: {} }).length, 0);
});

test("all-agents and all-channels match any subject of that kind", () => {
  const policy: SkillPolicy = {
    version: 1,
    entries: [
      { skillId: "a", locked: true, pinned: false, targets: [{ kind: "all-agents" }], noteZh: "" },
      {
        skillId: "c",
        locked: true,
        pinned: false,
        targets: [{ kind: "all-channels" }],
        noteZh: "",
      },
    ],
  };
  assert.deepEqual(
    policyEntriesFor(policy, { agent: {} }).map((entry) => entry.skillId),
    ["a"],
  );
  assert.deepEqual(
    policyEntriesFor(policy, { channel: {} }).map((entry) => entry.skillId),
    ["c"],
  );
});

test("the shipped default policy locks nothing", () => {
  assert.deepEqual(DEFAULT_SKILL_POLICY.entries, []);
  assert.equal(
    policyEntriesFor(DEFAULT_SKILL_POLICY, {
      agent: { marketSource: "builtin:dividend-analyst" },
    }).length,
    0,
    "红利策略分析师不再由平台锁定技能",
  );
  assert.equal(
    policyEntriesFor(DEFAULT_SKILL_POLICY, { agent: { system: true } }).length,
    0,
    "系统 Agent 也不预装任何锁定技能",
  );
});

test("a valid override record takes effect; an invalid one falls back", async () => {
  resetSkillPolicyCache();
  const override: SkillPolicy = {
    version: 2,
    entries: [
      {
        skillId: "custom",
        locked: true,
        pinned: true,
        targets: [{ kind: "all-agents" }],
        noteZh: "",
      },
    ],
  };
  const okDb = { get: async <T>() => override as T };
  assert.deepEqual(await loadSkillPolicy(okDb), override);

  resetSkillPolicyCache();
  const badDb = { get: async <T>() => ({ version: "nope" }) as T };
  assert.deepEqual(await loadSkillPolicy(badDb), DEFAULT_SKILL_POLICY);
});

test("the policy is cached for 60 seconds and does not re-read the store", async () => {
  resetSkillPolicyCache();
  let reads = 0;
  let clock = 0;
  const db = {
    get: async () => {
      reads += 1;
      return null;
    },
  };
  await loadSkillPolicy(db, () => clock);
  clock = 30_000;
  await loadSkillPolicy(db, () => clock);
  assert.equal(reads, 1);
  clock = 61_000;
  await loadSkillPolicy(db, () => clock);
  assert.equal(reads, 2);
  resetSkillPolicyCache();
});

test("lint reports missing skills, oversized bodies and missing pinned_ready", () => {
  const builtins = new Map<string, BuiltinSkill>([
    ["ok", { id: "ok", name: "ok", description: "", body: "短", pinnedReady: true }],
    [
      "big",
      { id: "big", name: "big", description: "", body: "字".repeat(3_001), pinnedReady: true },
    ],
    ["notready", { id: "notready", name: "notready", description: "", body: "短" }],
  ]);
  const policy: SkillPolicy = {
    version: 1,
    entries: [
      {
        skillId: "missing",
        locked: true,
        pinned: true,
        targets: [{ kind: "all-agents" }],
        noteZh: "",
      },
      { skillId: "big", locked: true, pinned: true, targets: [{ kind: "all-agents" }], noteZh: "" },
      {
        skillId: "notready",
        locked: true,
        pinned: true,
        targets: [{ kind: "all-agents" }],
        noteZh: "",
      },
    ],
  };
  const errors = lintSkillPolicy(policy, builtins);
  assert.equal(
    errors.filter((line) => line.includes('"missing"') && line.includes("not in the catalog"))
      .length,
    1,
  );
  assert.equal(
    errors.filter((line) => line.includes('"big"') && line.includes("> 3000")).length,
    1,
  );
  assert.equal(
    errors.filter((line) => line.includes('"notready"') && line.includes("pinned_ready")).length,
    1,
  );
});

test("lint passes for a clean policy", () => {
  const builtins = new Map<string, BuiltinSkill>([
    ["ok", { id: "ok", name: "ok", description: "", body: "很短", pinnedReady: true }],
  ]);
  const policy: SkillPolicy = {
    version: 1,
    entries: [
      { skillId: "ok", locked: true, pinned: true, targets: [{ kind: "all-agents" }], noteZh: "" },
    ],
  };
  assert.deepEqual(lintSkillPolicy(policy, builtins), []);
});

// CI 即 lint：默认策略随代码发布，一旦引用了不存在的技能、正文超长或漏标 pinned_ready，
// 这条用例就失败（服务端启动时的同一处校验见 app.ts）。
test("the shipped default policy passes lint against the built-in catalog", () => {
  assert.deepEqual(lintSkillPolicy(DEFAULT_SKILL_POLICY, loadBuiltinSkills()), []);
});

// `Store.put` 写出的行总带存储键 `id`，读取侧必须先摘掉再交给 `.strict()` 校验，
// 否则运维写入的合法覆盖会被整份拒绝、静默回落默认策略（T21 的 set/get 往返依赖它）。
test("an override record carrying the storage key id still takes effect", async () => {
  resetSkillPolicyCache();
  const override: SkillPolicy = {
    version: 7,
    entries: [
      {
        skillId: "high-dividend-analysis",
        locked: true,
        pinned: true,
        targets: [{ kind: "all-agents" }],
        noteZh: "全平台按这份方法分析。",
      },
    ],
  };
  const db = { get: async <T>() => ({ id: "skill-policy", ...override }) as T };
  assert.deepEqual(await loadSkillPolicy(db), override);
  resetSkillPolicyCache();
});
