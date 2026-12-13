import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  findSkillsRoot,
  installedSkillViews,
  loadBuiltinSkills,
  parseSkillMarkdown,
  readInstalledSkill,
  selectedSkillsFromRun,
  skillGuidanceForThread,
  skillPrompt,
  skillPromptDegrades,
} from "../apps/server/src/engine/bot-skills.ts";
import { findRepoPath } from "../apps/server/src/repo-path.ts";

test("the built server finds the repo skills folder from dist", () => {
  const repo = mkdtempSync(join(tmpdir(), "lingwu-skills-"));
  try {
    mkdirSync(join(repo, "skills", "earnings-analysis"), { recursive: true });
    for (const engine of ["apps/server/src/engine", "dist/apps/server/src/engine"]) {
      mkdirSync(join(repo, engine), { recursive: true });
      assert.equal(findSkillsRoot(join(repo, engine)), join(repo, "skills"));
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("repository scripts resolve from source and from dist", () => {
  const repo = mkdtempSync(join(tmpdir(), "lingwu-repo-"));
  try {
    mkdirSync(join(repo, "apps", "computer"), { recursive: true });
    writeFileSync(join(repo, "apps", "computer", "files.py"), "");
    for (const src of ["apps/server/src", "dist/apps/server/src"]) {
      mkdirSync(join(repo, src), { recursive: true });
      assert.equal(
        findRepoPath("apps/computer/files.py", join(repo, src)),
        join(repo, "apps", "computer", "files.py"),
      );
    }
    assert.equal(findRepoPath("apps/computer/missing.py", join(repo, "apps")), undefined);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the real catalog includes earnings-analysis", () => {
  assert.ok(loadBuiltinSkills().has("earnings-analysis"));
});

test("nested skills are loaded with their parent--child id", () => {
  const skills = loadBuiltinSkills();
  const nested = skills.get("social-readers--opencli-reader");
  assert.ok(nested, "嵌套技能应可被服务端加载");
  assert.equal(nested.id, "social-readers--opencli-reader");
  assert.ok(nested.body.length > 0);
});

test("a skill file splits into a short summary and the method", () => {
  const skill = parseSkillMarkdown(
    "earnings-analysis",
    "---\nname_zh: 财报分析\ndescription_zh: 看一季业绩。\n---\n\n# 步骤\n先看营收。\n",
  );
  assert.equal(skill.name, "财报分析");
  assert.equal(skill.description, "看一季业绩。");
  assert.match(skill.body, /先看营收/);
  assert.doesNotMatch(skill.body, /name_zh/);
});

test("a folded/literal description block scalar becomes readable text", () => {
  // 技能库大量用 `description_zh: >` 折叠写法；过去只取到指示符 `>` 本身，
  // 卡片简介与模型目录都会显示一个符号（回归：简介显示为「>」）。
  const folded = parseSkillMarkdown(
    "alphagbm-health-check",
    "---\nname_zh: 持仓体检\ndescription_zh: >\n  每周诊断报告，标记过期档案、\n  论据偏离与孤立页面。\n---\n正文。\n",
  );
  assert.equal(folded.description, "每周诊断报告，标记过期档案、 论据偏离与孤立页面。");

  const literal = parseSkillMarkdown(
    "alphagbm-vix",
    "---\nname_zh: VIX\ndescription_zh: |\n  第一行。\n  第二行。\n---\n正文。\n",
  );
  assert.equal(literal.description, "第一行。\n第二行。");
});

test("installed skills are summarized, and use_skill returns only those bodies", async () => {
  const builtin = parseSkillMarkdown(
    "earnings-analysis",
    "---\nname_zh: 财报分析\ndescription_zh: 看业绩。\n---\n先看营收。",
  );
  const originals = loadBuiltinSkills();
  originals.set(builtin.id, builtin);
  const space = {
    skillLibrary: [
      {
        id: "lib-1",
        name: "现金流",
        purpose: "核对利润和现金",
        instructions: "先提取营业收入。",
        outputFormat: "结论先行。",
      },
    ],
    agents: [
      {
        threadId: "thread-a",
        installedSkills: ["earnings-analysis", "missing-skill"],
        skillRefs: ["lib-1"],
        customSkills: [
          {
            id: "old-copy",
            name: "旧副本",
            purpose: "还没迁走",
            instructions: "按旧步骤。",
            outputFormat: "",
          },
        ],
      },
    ],
  };
  const view = installedSkillViews(space, "thread-a");
  assert.deepEqual(
    view.summaries.map((skill) => skill.id),
    ["earnings-analysis", "lib-1", "old-copy"],
  );
  assert.match(skillPrompt(view.summaries), /use_skill/);
  assert.match(view.bodies.get("lib-1")?.body ?? "", /先提取营业收入/);
  const db = {
    get: async <T>() => space as T,
  };
  const found = await readInstalledSkill(db, "owner", "thread-a", "lib-1");
  assert.match("body" in found && found.body ? found.body : "", /营业收入/);
  const missing = await readInstalledSkill(db, "owner", "thread-a", "not-installed");
  assert.deepEqual(missing, { error: "That skill is not installed on this agent." });
  const byName = await readInstalledSkill(db, "owner", "thread-a", "财报分析");
  assert.equal("id" in byName && byName.id, "earnings-analysis");
});

test("a platform thread still sees the only agent's installed skills", () => {
  const builtin = parseSkillMarkdown(
    "earnings-analysis",
    "---\nname_zh: 财报分析\ndescription_zh: 看业绩。\n---\n先看营收。",
  );
  loadBuiltinSkills().set(builtin.id, builtin);
  const view = installedSkillViews(
    { agents: [{ threadId: "thread-a", installedSkills: ["earnings-analysis"] }] },
    "local",
  );
  assert.equal(view.bodies.has("earnings-analysis"), true);
});

test("an unknown thread on a multi-agent space uses the system agent only", () => {
  const earnings = parseSkillMarkdown(
    "earnings-analysis",
    "---\nname_zh: 财报分析\ndescription_zh: 看业绩。\n---\n先看营收。",
  );
  const notes = parseSkillMarkdown("notes-skill", "---\nname_zh: 笔记\n---\n记下来。");
  const builtins = loadBuiltinSkills();
  builtins.set(earnings.id, earnings);
  builtins.set(notes.id, notes);
  const view = installedSkillViews(
    {
      agents: [
        { id: "system-agent", threadId: "main", installedSkills: ["earnings-analysis"] },
        { id: "other", threadId: "side", installedSkills: ["notes-skill"] },
      ],
    },
    "platform-thread",
  );
  assert.deepEqual(
    view.summaries.map((skill) => skill.id),
    ["earnings-analysis"],
  );
});

test("a skill that is only selected in the browser is not installed", async () => {
  const builtin = parseSkillMarkdown(
    "earnings-analysis",
    "---\nname_zh: 财报分析\ndescription_zh: 看业绩。\n---\n先看营收。",
  );
  loadBuiltinSkills().set(builtin.id, builtin);
  const space = {
    skillLibrary: [
      {
        id: "lib-1",
        name: "现金流",
        purpose: "核对利润和现金",
        instructions: "先提取营业收入。",
        outputFormat: "",
      },
    ],
    agents: [
      {
        id: "system-agent",
        threadId: "main",
        installedSkills: [] as string[],
        skillRefs: [] as string[],
        customSkills: [],
      },
    ],
  };
  const db = { get: async <T>() => space as T };
  const selected = selectedSkillsFromRun({
    context: [
      { value: JSON.stringify({ skills: [{ id: "earnings-analysis", name: "财报分析" }] }) },
    ],
    messages: [
      {
        role: "user",
        content: "看一下\n\nSelected skills: 财报分析 (skill ID: earnings-analysis)",
      },
    ],
  });
  assert.deepEqual(selected, [{ id: "earnings-analysis", name: "财报分析" }]);
  assert.deepEqual(await readInstalledSkill(db, "owner", "main", "earnings-analysis"), {
    error: "That skill is not installed on this agent.",
  });
  assert.deepEqual(await readInstalledSkill(db, "owner", "main", "财报分析"), {
    error: "That skill is not installed on this agent.",
  });
  assert.equal(await skillGuidanceForThread(db, "owner", "main"), "");
});

// T20：技能清单的降级梯度（设计 §9.3 第 5 步）——简介 180 → 60 字 → 只留 id 与名称。
test("skill prompt shortens descriptions across degrade levels", () => {
  const summary = {
    id: "earnings-analysis",
    name: "财报分析",
    description: "甲".repeat(200),
  };
  const full = skillPrompt([summary]);
  assert.ok(full.includes(`— ${"甲".repeat(180)}`), "基线保留 180 字简介");
  assert.equal(full.includes("甲".repeat(181)), false);

  const [mid, minimal] = skillPromptDegrades([summary]);
  const midText = mid?.() ?? "";
  assert.ok(midText.includes(`— ${"甲".repeat(60)}`), "第二档保留 60 字简介");
  assert.equal(midText.includes("甲".repeat(61)), false);

  const minimalText = minimal?.() ?? "";
  assert.ok(minimalText.includes("- earnings-analysis: 财报分析"), "末档只留 id 与名称");
  assert.equal(minimalText.includes("—"), false, "末档不再带简介");
});

test("skill prompt drops pinned skills from the list at every degrade level", () => {
  const a = { id: "a", name: "甲技能", description: "甲".repeat(200) };
  const b = { id: "b", name: "乙技能", description: "乙".repeat(200) };
  const exclude = new Set(["a"]);
  assert.equal(skillPrompt([a, b], "this agent", exclude).includes("- a:"), false);
  const levels = skillPromptDegrades([a, b], "this agent", exclude).map((step) => step());
  for (const text of levels) {
    assert.equal(text.includes("- a:"), false);
    assert.ok(text.includes("- b:"), "未常驻的技能在各档都保留");
  }
});
