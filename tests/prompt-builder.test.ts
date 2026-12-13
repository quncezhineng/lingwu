import assert from "node:assert/strict";
import test from "node:test";
import type { EffectiveSkill } from "../apps/server/src/engine/pinned-skills.ts";
import {
  assemble,
  PINNED_BODY_HEADING,
  renderPinnedPointer,
  renderPinnedTrailer,
} from "../apps/server/src/engine/prompt-builder.ts";

test("sections are emitted in SECTION_ORDER regardless of input order", () => {
  const built = assemble([
    { key: "memory", text: "M" },
    { key: "platform", text: "P" },
    { key: "tools", text: "T" },
  ]);
  assert.equal(built.prompt, "PTM");
  assert.deepEqual(
    built.report.map((entry) => entry.key),
    ["platform", "tools", "memory"],
  );
});

test("empty sections are dropped without the caller checking", () => {
  const built = assemble([
    { key: "platform", text: "P" },
    { key: "identity", text: "" },
    { key: "memory", text: "M" },
  ]);
  assert.equal(built.prompt, "PM");
  assert.deepEqual(
    built.report.map((entry) => entry.key),
    ["platform", "memory"],
  );
});

test("report carries per-section char and token counts", () => {
  const built = assemble([
    { key: "platform", text: "abcd" },
    { key: "memory", text: "高股息" },
  ]);
  const platform = built.report.find((entry) => entry.key === "platform");
  const memory = built.report.find((entry) => entry.key === "memory");
  assert.deepEqual(platform, { key: "platform", chars: 4, tokens: 1, degraded: 0 });
  assert.deepEqual(memory, { key: "memory", chars: 3, tokens: 3, degraded: 0 });
});

test("separator joins sections (channel modes pass a blank line)", () => {
  const built = assemble(
    [
      { key: "platform", text: "P" },
      { key: "tools", text: "T" },
    ],
    { separator: "\n\n" },
  );
  assert.equal(built.prompt, "P\n\nT");
});

test("over-budget sections degrade along DEGRADE_ORDER", () => {
  const built = assemble(
    [
      { key: "platform", text: "P".repeat(400) },
      { key: "memory", text: "M".repeat(400), degrade: [() => "M".repeat(20)] },
    ],
    { budget: 110 },
  );
  const memory = built.report.find((entry) => entry.key === "memory");
  // memory 先降级（DEGRADE_ORDER 首位），platform 不降级。
  assert.equal(memory?.degraded, 1);
  assert.equal(memory?.chars, 20);
  assert.equal(built.prompt, `${"P".repeat(400)}${"M".repeat(20)}`);
});

test("required sections never degrade", () => {
  const built = assemble(
    [
      { key: "platform", text: "P".repeat(400), required: true, degrade: [() => ""] },
      { key: "skill-list", text: "S".repeat(400), degrade: [() => ""] },
    ],
    { budget: 10 },
  );
  assert.equal(built.prompt, "P".repeat(400));
});

function skill(overrides: Partial<EffectiveSkill> = {}): EffectiveSkill {
  return {
    id: "high-dividend-analysis",
    name: "高股息分析",
    description: "看红利。",
    body: "## 方法\n先看股息率。",
    pinnedSummary: "先看股息率。",
    source: "catalog",
    origin: "platform",
    locked: true,
    pinned: true,
    tier: 1,
    estTokens: 12,
    ...overrides,
  };
}

test("pinned pointer lists skills and the conflict order; empty when none", () => {
  assert.equal(renderPinnedPointer([]), "");
  const pointer = renderPinnedPointer([
    skill(),
    skill({ id: "skl_7a1", name: "我的选股纪律", origin: "agent", tier: 3, locked: false }),
  ]);
  assert.match(pointer, /高股息分析 \(high-dividend-analysis\)/);
  assert.match(pointer, /我的选股纪律 \(skl_7a1\)/);
  assert.match(pointer, /platform safety and tool rules > platform-locked skills/);
});

test("trailer injects full bodies under the pinned heading", () => {
  const { text, entries, tokens, degraded } = renderPinnedTrailer([skill()], {
    mode: "chat",
    perSkillFullMax: 3000,
    budget: 6000,
  });
  assert.ok(text.startsWith(PINNED_BODY_HEADING));
  assert.match(text, /先看股息率|## 方法/);
  assert.deepEqual(entries, [
    { id: "high-dividend-analysis", mode: "full", locked: true, origin: "platform" },
  ]);
  assert.ok(tokens > 0);
  assert.equal(degraded, 0, "预算内不该降级");
});

test("channel-assign always uses summary and omits the use_skill hint", () => {
  const { text, entries } = renderPinnedTrailer([skill()], {
    mode: "channel-assign",
    perSkillFullMax: 3000,
    budget: 6000,
  });
  assert.equal(entries[0]?.mode, "summary");
  assert.match(text, /先看股息率/);
  assert.doesNotMatch(text, /use_skill/);
});

test("oversized skills fall back to summary with a use_skill hint", () => {
  const { entries } = renderPinnedTrailer([skill({ estTokens: 5000 })], {
    mode: "chat",
    perSkillFullMax: 3000,
    budget: 6000,
  });
  assert.equal(entries[0]?.mode, "summary");
});

test("empty pinned list produces no trailer", () => {
  const { text, entries, tokens } = renderPinnedTrailer([], {
    mode: "chat",
    perSkillFullMax: 3000,
    budget: 6000,
  });
  assert.equal(text, "");
  assert.deepEqual(entries, []);
  assert.equal(tokens, 0);
});

/** 用来撑爆常驻段预算的长正文：ASCII 每 4 字符约 1 token。 */
const longBody = (letter: string) => letter.repeat(4000);
const looseOptions = {
  mode: "chat",
  perSkillFullMax: 3000,
  budget: Number.MAX_SAFE_INTEGER,
} as const;

// T20：常驻段超预算时按设计 §9.3 第 6 步降级——同档内列表靠后的先，且每降一份
// 就重算 token，刚够就停；否则会一次把同档技能全部降成要点。
test("pinned trailer degrades the last skill of a tier and stops once it fits", () => {
  const first = skill({
    id: "skl_first",
    name: "甲纪律",
    origin: "agent",
    tier: 3,
    locked: false,
    body: "A".repeat(40),
    pinnedSummary: "甲要点。",
    estTokens: 10,
  });
  const second = skill({
    id: "skl_second",
    name: "乙纪律",
    origin: "agent",
    tier: 3,
    locked: false,
    body: longBody("B"),
    pinnedSummary: "乙要点。",
    estTokens: 10,
  });
  // 把乙标成「超单份上限」即可量出「甲全文 + 乙要点」的 token 数，作为预算下界。
  const fitsAfterOne = renderPinnedTrailer([first, { ...second, estTokens: 5000 }], looseOptions);
  const degraded = renderPinnedTrailer([first, second], {
    ...looseOptions,
    budget: fitsAfterOne.tokens,
  });
  assert.deepEqual(
    degraded.entries.map((entry) => entry.mode),
    ["full", "summary"],
    "只降列表靠后的那一份，靠前的保持全文",
  );
  assert.equal(degraded.entries[1]?.id, "skl_second");
  assert.equal(degraded.degraded, 1);
  assert.ok(degraded.tokens <= fitsAfterOne.tokens, "降到预算内就停手");
});

// T20：降级优先动用户常驻（tier 3），频道常驻（tier 2）后于它，平台锁定（tier 1）最后。
test("pinned trailer drops tier 3 before tier 2", () => {
  const channel = skill({
    id: "ch-1",
    name: "频道纪律",
    origin: "channel",
    tier: 2,
    locked: false,
    body: "C".repeat(40),
    pinnedSummary: "频道要点。",
    estTokens: 10,
  });
  const agent = skill({
    id: "skl_agent",
    name: "我的纪律",
    origin: "agent",
    tier: 3,
    locked: false,
    body: longBody("D"),
    pinnedSummary: "我的要点。",
    estTokens: 10,
  });
  const fitsAfterOne = renderPinnedTrailer([channel, { ...agent, estTokens: 5000 }], looseOptions);
  const degraded = renderPinnedTrailer([channel, agent], {
    ...looseOptions,
    budget: fitsAfterOne.tokens,
  });
  assert.deepEqual(
    degraded.entries.map((entry) => entry.mode),
    ["full", "summary"],
  );
  assert.equal(degraded.entries[0]?.id, "ch-1", "频道常驻保持全文，先降 Agent 常驻");
});

// T20：连平台锁定常驻都被迫降级时报 2 档并打 `prompt.pinned-over-budget` 告警
// （设计 §9.3 第 7 步，正常由 lint 挡住，走到这里说明预算配置有问题）。
test("pinned trailer reports level 2 and warns when a locked skill is forced down", () => {
  const original = console.error;
  const logged: unknown[] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args[0]);
  };
  try {
    const forced = renderPinnedTrailer([skill({ body: longBody("L"), estTokens: 10 })], {
      mode: "chat",
      perSkillFullMax: 3000,
      budget: 10,
    });
    assert.equal(forced.entries[0]?.mode, "summary", "锁定常驻被迫降为要点");
    assert.equal(forced.degraded, 2);
  } finally {
    console.error = original;
  }
  assert.ok(
    logged.some(
      (entry) =>
        (entry as { context?: { phase?: string } })?.context?.phase === "prompt.pinned-over-budget",
    ),
    "降级锁定常驻必须留一条运维可见的告警",
  );
});
