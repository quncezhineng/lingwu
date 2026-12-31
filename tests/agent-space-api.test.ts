import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";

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

function agentState(name: string, threadId: string, currentAgentId = "system-agent") {
  return {
    version: 1,
    currentAgentId,
    agents: [
      {
        id: "system-agent",
        threadId: "main-thread",
        template: "general",
        name,
        role: "投研助理",
        persona: "先给结论，再说明依据。",
        avatar: "orb",
        system: true,
        threadExists: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        skills: ["research"],
        customSkills: [],
      },
      {
        id: `agent-${name}`,
        threadId,
        template: "custom",
        name: "研究 Agent",
        role: "研究员",
        persona: "只使用可核验的来源。",
        avatar: "moon",
        system: false,
        threadExists: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        skills: ["research", "files"],
        customSkills: [
          {
            id: "cash-flow",
            name: "现金流检查",
            purpose: "比较利润与现金流",
            instructions: "列出利润、经营现金流和应收账款的变化。",
            outputFormat: "结论、数据、疑点",
            enabled: true,
            version: 1,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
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
  directory = await mkdtemp(join(tmpdir(), "lingwu-agent-space-"));
  db = await createStore({ dataDir: join(directory, "db") });
  server = await createApp(db, config(directory));
  alice = (await server.auth.issue("alice")).token;
  bob = (await server.auth.issue("bob")).token;
});

after(async () => {
  await server.agent.stop();
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

test("Agent space endpoints require an authenticated session", async () => {
  assert.equal((await server.app.request("/api/agent-space")).status, 401);
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(agentState("Alice", "alice-thread")),
      })
    ).status,
    401,
  );
});

test("the Agent space contract rejects malformed and ambiguous states", async () => {
  const save = (body: unknown) =>
    server.app.request("/api/agent-space", {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify(body),
    });

  const invalidCurrent = agentState("Alice", "alice-thread", "missing-agent");
  assert.equal((await save(invalidCurrent)).status, 422);

  const duplicateThreads = agentState("Alice", "main-thread");
  assert.equal((await save(duplicateThreads)).status, 422);

  const twoSystems = agentState("Alice", "alice-thread");
  twoSystems.agents[1] = { ...twoSystems.agents[1], system: true };
  assert.equal((await save(twoSystems)).status, 422);

  assert.equal((await save({ ...agentState("Alice", "alice-thread"), version: 2 })).status, 422);
});

test("Agent spaces persist independently for each authenticated owner", async () => {
  const aliceState = agentState("Alice", "alice-thread");
  const bobState = agentState("Bob", "bob-thread");
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(alice),
        body: JSON.stringify(aliceState),
      })
    ).status,
    200,
  );

  const aliceSaved = await (
    await server.app.request("/api/agent-space", { headers: headers(alice) })
  ).json();
  assert.deepEqual(aliceSaved, aliceState);
  assert.equal(
    await (await server.app.request("/api/agent-space", { headers: headers(bob) })).json(),
    null,
  );

  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(bob),
        body: JSON.stringify(bobState),
      })
    ).status,
    200,
  );
  assert.equal(
    (await server.app.request("/api/agent-space", { headers: headers(alice) })).headers.get(
      "content-type",
    ),
    "application/json",
  );
  assert.deepEqual(
    await (await server.app.request("/api/agent-space", { headers: headers(alice) })).json(),
    aliceState,
  );
  assert.deepEqual(
    await (await server.app.request("/api/agent-space", { headers: headers(bob) })).json(),
    bobState,
  );
});

test("the account-level skill library is accepted and persisted", async () => {
  const state = {
    ...agentState("Library", "library-thread"),
    skillLibrary: [
      {
        id: "library-skill",
        name: "估值复核",
        purpose: "复核 DCF 关键假设",
        instructions: "检查 WACC、终值增长率与收入 CAGR。",
        outputFormat: "结论、假设、疑点",
        enabled: true,
        version: 1,
        createdAt: "2026-11-08T00:00:00.000Z",
        updatedAt: "2026-11-08T00:00:00.000Z",
      },
    ],
  };
  const saved = await server.app.request("/api/agent-space", {
    method: "PUT",
    headers: headers(alice),
    body: JSON.stringify(state),
  });
  // 顶层 schema 是 .strict()：漏掉 skillLibrary 时新版客户端的整个状态会被判 422。
  assert.equal(saved.status, 200);
  assert.deepEqual(
    await (await server.app.request("/api/agent-space", { headers: headers(alice) })).json(),
    state,
  );
});

test("the skill package upload route parses a zip package and returns package files", async () => {
  const form = new FormData();
  form.set(
    "file",
    new File(
      [
        zipSync({
          "SKILL.md": strToU8(
            "---\nname_zh: 分红校验\ndescription_zh: 核对股息数据\n---\n\n# 分红校验\n\n先读 references/dividend.md。\n",
          ),
          "references/dividend.md": strToU8("参考资料"),
          "scripts/check.py": strToU8("print('ok')\n"),
        }),
      ],
      "skill-package.zip",
      { type: "application/zip" },
    ),
  );

  const response = await server.app.request("/api/skill-library/package?locale=zh-Hans", {
    method: "POST",
    headers: { Authorization: `Bearer ${alice}` },
    body: form,
  });
  assert.equal(response.status, 201);
  const body = (await response.json()) as {
    name: string;
    purpose: string;
    instructions: string;
    enabled: boolean;
    version: number;
    files: Array<{ path: string; kind: string; sha256?: string }>;
  };
  assert.equal(body.name, "分红校验");
  assert.equal(body.purpose, "核对股息数据");
  assert.ok(body.instructions.includes("references/dividend.md"));
  assert.equal(body.enabled, true);
  assert.equal(body.version, 1);
  assert.deepEqual(
    body.files.map((file) => file.path),
    ["SKILL.md", "references/dividend.md", "scripts/check.py"],
  );
  assert.equal(body.files.find((file) => file.path === "scripts/check.py")?.kind, "script");
  assert.match(body.files[0]?.sha256 ?? "", /^[a-f0-9]{64}$/);
});

test("market listing repairs stale public Agent snapshots so imports receive customSkills", async () => {
  const state = {
    ...agentState("Public", "public-thread", "public-agent"),
    agents: [
      {
        ...agentState("Public", "public-thread").agents[0],
      },
      {
        ...agentState("Public", "public-thread").agents[1],
        id: "public-agent",
        threadId: "public-thread",
        public: true,
        installedSkills: ["3-statement-model"],
        skillRefs: ["library-skill"],
        customSkills: [],
        // 发布方的常驻技能：随公开快照同步，广场详情页据此展示「常驻技能」。
        // 用真实存在的内置技能 id，写入前才不会被 sanitizePinned 当作未安装剔除。
        pinnedSkillIds: ["3-statement-model"],
      },
    ],
    skillLibrary: [
      {
        id: "library-skill",
        name: "估值复核",
        purpose: "复核 DCF 关键假设",
        instructions: "检查 WACC、终值增长率与收入 CAGR。",
        outputFormat: "结论、假设、疑点",
        enabled: true,
        version: 1,
        createdAt: "2026-11-08T00:00:00.000Z",
        updatedAt: "2026-11-08T00:00:00.000Z",
      },
    ],
  };
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(alice),
        body: JSON.stringify(state),
      })
    ).status,
    200,
  );

  // 模拟修复前的历史广场旧快照：只有基础字段，没有 installedSkills/customSkills。
  await db.put("alice", "market-agents", {
    id: "alice:public-agent",
    owner: "alice",
    agentId: "public-agent",
    name: "研究 Agent",
    role: "研究员",
    persona: "只使用可核验的来源。",
    avatar: "moon",
    skills: ["research"],
    connectors: [],
    instructions: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  const records = (await (
    await server.app.request("/api/market-agents", { headers: headers(bob) })
  ).json()) as Array<{
    id: string;
    installedSkills?: string[];
    customSkills?: Array<{ id: string; name: string }>;
    pinnedSkillIds?: string[];
  }>;
  const repaired = records.find((record) => record.id === "alice:public-agent");
  assert.ok(repaired);
  // 读取市场时会先按当前 agent-space 自愈旧快照：导入方拿到的是修正后的完整技能数据。
  assert.deepEqual(repaired.installedSkills, ["3-statement-model"]);
  // 发布方的常驻技能也随修复后的快照带出，供广场详情页展示。
  assert.deepEqual(repaired.pinnedSkillIds, ["3-statement-model"]);
  assert.deepEqual(
    repaired.customSkills?.map((skill) => skill.id),
    ["library-skill"],
  );
  assert.deepEqual(
    repaired.customSkills?.map((skill) => skill.name),
    ["估值复核"],
  );
});

test("publishing an Agent carries its custom lingwu bot into the market snapshot", async () => {
  const carol = (await server.auth.issue("carol")).token;
  // 发布方自定义的灵悟形象（形状 / 颜色 / 星芒 / 眼睛）：应随公开快照同步给其他用户。
  const bot = { shape: "gem", color: "#4f8ef7", accessory: "spark", eyeStyle: "round" };
  const base = agentState("Carol", "carol-thread");
  const state = {
    ...base,
    agents: [
      base.agents[0],
      {
        ...base.agents[1],
        id: "carol-public",
        threadId: "carol-thread",
        public: true,
        bot,
      },
    ],
  };
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(carol),
        body: JSON.stringify(state),
      })
    ).status,
    200,
  );

  const records = (await (
    await server.app.request("/api/market-agents", { headers: headers(bob) })
  ).json()) as Array<{
    id: string;
    bot?: { shape: string; color: string; accessory: string; eyeStyle: string };
  }>;
  const published = records.find((record) => record.id === "carol:carol-public");
  assert.ok(published);
  assert.deepEqual(published.bot, bot);
});

test("reading an Agent space revives Agents that still own memories but were dropped", async () => {
  const token = (await server.auth.issue("orphan-user")).token;
  // 先把一个合法空间存进去（此空间不含下面这些孤儿 id）。
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(token),
        body: JSON.stringify(agentState("Orphan", "orphan-main-thread")),
      })
    ).status,
    200,
  );
  const now = new Date().toISOString();
  // 归属某个已从 agents 丢失的智能体的记忆：应据此补回该 Agent（并沿用记忆里的线程）。
  await db.put("orphan-user", "memories", {
    id: "mem-orphan",
    agentId: "orphan-agent",
    threadId: "orphan-thread",
    kind: "fact",
    text: "这是一条孤儿记忆",
    source: "you",
    createdAt: now,
  });
  // 账户级记忆（default）不该被当成智能体补回。
  await db.put("orphan-user", "memories", {
    id: "mem-account",
    agentId: "default",
    kind: "fact",
    text: "账户级记忆",
    source: "you",
    createdAt: now,
  });
  // 频道记忆以频道 id 为作用域键：已有该频道时不能被误判成智能体。
  await db.put("orphan-user", "channels", { id: "channel-1" });
  await db.put("orphan-user", "memories", {
    id: "mem-channel",
    agentId: "channel-1",
    kind: "fact",
    text: "频道记忆",
    source: "you",
    createdAt: now,
  });

  const healed = (await (
    await server.app.request("/api/agent-space", { headers: headers(token) })
  ).json()) as {
    agents: Array<{ id: string; name: string; threadId: string; system: boolean }>;
    currentAgentId: string;
  };
  const revived = healed.agents.find((agent) => agent.id === "orphan-agent");
  assert.ok(revived, "orphan Agent should be revived");
  assert.equal(revived.name, "已恢复的智能体");
  assert.equal(revived.threadId, "orphan-thread");
  assert.equal(revived.system, false);
  assert.equal(
    healed.agents.some((agent) => agent.id === "default"),
    false,
  );
  assert.equal(
    healed.agents.some((agent) => agent.id === "channel-1"),
    false,
  );
  // 补回后系统 Agent 仍在，且 currentAgentId 未被打乱。
  assert.equal(healed.currentAgentId, "system-agent");

  // 自愈结果已持久化：再次读取仍在，且不会重复补回。
  const again = (await (
    await server.app.request("/api/agent-space", { headers: headers(token) })
  ).json()) as { agents: Array<{ id: string }> };
  assert.equal(again.agents.filter((agent) => agent.id === "orphan-agent").length, 1);

  // 自愈后的状态必须仍能通过服务端校验（客户端会照常把它保存回来）。
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(token),
        body: JSON.stringify(healed),
      })
    ).status,
    200,
  );
});

test("a deleted Agent with a tombstone is not revived though it still owns memories", async () => {
  const token = (await server.auth.issue("tombstone-user")).token;
  // 保存一个合法空间，并在删除墓碑里登记用户主动删掉的智能体 id。
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(token),
        body: JSON.stringify({
          ...agentState("Tombstone", "tombstone-main-thread"),
          deletedAgentIds: ["deleted-agent"],
        }),
      })
    ).status,
    200,
  );
  const now = new Date().toISOString();
  // 被删的 Agent 仍留有记忆：正常情况下读时自愈会把它补回，但墓碑让服务端跳过它，
  // 使它留下的记忆与产物改归「未归属」分组。
  await db.put("tombstone-user", "memories", {
    id: "mem-deleted",
    agentId: "deleted-agent",
    threadId: "deleted-thread",
    kind: "fact",
    text: "被删智能体留下的记忆",
    source: "you",
    createdAt: now,
  });
  // 对照：没有墓碑的孤儿记忆仍应被补回，证明墓碑只拦被删的那一个。
  await db.put("tombstone-user", "memories", {
    id: "mem-orphan",
    agentId: "orphan-agent",
    threadId: "orphan-thread",
    kind: "fact",
    text: "没有墓碑的孤儿记忆",
    source: "you",
    createdAt: now,
  });

  const healed = (await (
    await server.app.request("/api/agent-space", { headers: headers(token) })
  ).json()) as { agents: Array<{ id: string }>; deletedAgentIds?: string[] };
  assert.equal(
    healed.agents.some((agent) => agent.id === "deleted-agent"),
    false,
    "a tombstoned Agent must not be revived",
  );
  assert.ok(
    healed.agents.some((agent) => agent.id === "orphan-agent"),
    "an Agent without a tombstone is still revived",
  );
  // 墓碑随空间一起持久化：再次读取仍不补回，且墓碑原样返回给客户端。
  const again = (await (
    await server.app.request("/api/agent-space", { headers: headers(token) })
  ).json()) as { agents: Array<{ id: string }>; deletedAgentIds?: string[] };
  assert.equal(
    again.agents.some((agent) => agent.id === "deleted-agent"),
    false,
  );
  assert.deepEqual(again.deletedAgentIds, ["deleted-agent"]);
  // 自愈后的状态仍能通过服务端校验（客户端会照常把它保存回来）。
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(token),
        body: JSON.stringify(again),
      })
    ).status,
    200,
  );
});

test("a dropped Agent can be restored from the space backup", async () => {
  const token = (await server.auth.issue("backup-user")).token;
  const save = (body: unknown) =>
    server.app.request("/api/agent-space", {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  // 按给定 id 拼一个合法空间（第一个为系统 Agent）。
  const withAgents = (...ids: string[]) => ({
    ...agentState("Backup", "backup-main-thread"),
    agents: ids.map((id, index) => ({
      id,
      threadId: `${id}-thread`,
      template: index === 0 ? "general" : "custom",
      name: index === 0 ? "Backup" : id,
      role: "投研助理",
      persona: "先给结论，再说明依据。",
      avatar: "orb",
      system: index === 0,
      threadExists: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      skills: [],
      customSkills: [],
    })),
  });
  const backupInfo = async () =>
    (await (
      await server.app.request("/api/agent-space/backup", { headers: headers(token) })
    ).json()) as { available: boolean; agentCount: number };

  // 首次保存没有上一版，因此此时还没有备份。
  assert.equal((await save(withAgents("system-agent", "agent-a"))).status, 200);
  assert.equal((await backupInfo()).available, false);
  // 保存一个三 Agent 的空间：上一版（两个 Agent）会被留成备份。
  assert.equal((await save(withAgents("system-agent", "agent-a", "agent-b"))).status, 200);
  // 模拟一次「丢 Agent」的覆盖：只剩系统 Agent 与 agent-a。
  assert.equal((await save(withAgents("system-agent", "agent-a"))).status, 200);

  const backup = await backupInfo();
  assert.equal(backup.available, true);
  assert.equal(backup.agentCount, 3);

  const restored = (await (
    await server.app.request("/api/agent-space/backup/restore", {
      method: "POST",
      headers: headers(token),
    })
  ).json()) as { agents: Array<{ id: string }> };
  assert.deepEqual(
    restored.agents.map((agent) => agent.id),
    ["system-agent", "agent-a", "agent-b"],
  );
  // 还原结果已整份写回主记录。
  const current = (await (
    await server.app.request("/api/agent-space", { headers: headers(token) })
  ).json()) as { agents: Array<{ id: string }> };
  assert.deepEqual(
    current.agents.map((agent) => agent.id),
    ["system-agent", "agent-a", "agent-b"],
  );
});

test("the saved Agent space survives an application restart", async () => {
  const restartRoot = await mkdtemp(join(tmpdir(), "lingwu-agent-space-restart-"));
  try {
    const dataDir = join(restartRoot, "db");
    let firstDb = await createStore({ dataDir });
    let firstServer = await createApp(firstDb, config(restartRoot));
    const token = (await firstServer.auth.issue("persistent-user")).token;
    const saved = agentState("Persistent", "persistent-thread");
    const response = await firstServer.app.request("/api/agent-space", {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(saved),
    });
    assert.equal(response.status, 200);
    await firstServer.agent.stop();
    await firstDb.close();

    firstDb = await createStore({ dataDir });
    firstServer = await createApp(firstDb, config(restartRoot));
    const reopened = await firstServer.app.request("/api/agent-space", {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(reopened.status, 200);
    assert.deepEqual(await reopened.json(), saved);
    await firstServer.agent.stop();
    await firstDb.close();
  } finally {
    await rm(restartRoot, { recursive: true, force: true });
  }
});

/**
 * 常驻技能（pinned skill）写侧验收。
 *
 * 覆盖 T10：读回一致 / 缺键沿用 / 显式清空 / 超上限 400 / 未安装剔除。
 */
test("pinned skill ids round-trip, survive missing keys, and are trimmed to installed ones", async () => {
  const token = (await server.auth.issue("pinned-user")).token;
  const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const stateWith = (pinned?: string[]) => {
    const base = agentState("Pinned", "pinned-thread");
    return {
      ...base,
      agents: [
        { ...base.agents[0] },
        {
          ...base.agents[1],
          id: "agent-pinned",
          threadId: "pinned-thread",
          // 目录技能必须是真实存在的 id，否则会被当作「未安装」剔除。
          installedSkills: ["3-statement-model", "high-dividend-analysis"],
          customSkills: [],
          ...(pinned ? { pinnedSkillIds: pinned } : {}),
        },
      ],
    };
  };
  const save = (body: unknown) =>
    server.app.request("/api/agent-space", {
      method: "PUT",
      headers: auth,
      body: JSON.stringify(body),
    });
  const readPinned = async () => {
    const state = (await (
      await server.app.request("/api/agent-space", { headers: auth })
    ).json()) as { agents: Array<{ id: string; pinnedSkillIds?: string[] }> };
    return state.agents.find((agent) => agent.id === "agent-pinned")?.pinnedSkillIds;
  };

  // 已安装的技能可设为常驻，读回一致。
  assert.equal((await save(stateWith(["3-statement-model"]))).status, 200);
  assert.deepEqual(await readPinned(), ["3-statement-model"]);

  // 旧客户端不带该键：不应清空，沿用库里的值。
  assert.equal((await save(stateWith())).status, 200);
  assert.deepEqual(await readPinned(), ["3-statement-model"]);

  // 显式空数组表示清空。
  assert.equal((await save(stateWith([]))).status, 200);
  assert.deepEqual(await readPinned(), []);

  // 超过上限：zod `max` 触发，映射为 400 + PINNED_LIMIT。
  const overLimit = await save(
    stateWith(["3-statement-model", "high-dividend-analysis", "dcf-model", "comps-analysis"]),
  );
  assert.equal(overLimit.status, 400);
  assert.equal(((await overLimit.json()) as { code?: string }).code, "PINNED_LIMIT");

  // 未安装 / 不存在的 id：200 且回传 sanitized，读回已剔除。
  const trimmed = await save(stateWith(["not-a-real-skill"]));
  assert.equal(trimmed.status, 200);
  assert.equal(((await trimmed.json()) as { sanitized?: boolean }).sanitized, true);
  assert.deepEqual(await readPinned(), []);
});

/**
 * 常驻技能「导入来源」懒回填验收（T15）。
 *
 * 存量 Agent 缺少 `marketSource` 时，读时按 `name + role` 与内置条目精确比对回填
 * `builtin:<id>`；名字被用户改过的匹配不上，保持原样。已带该字段的 Agent 不被改写。
 */
test("reading an Agent space backfills marketSource for legacy builtin imports", async () => {
  const token = (await server.auth.issue("market-source-user")).token;
  const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const base = agentState("MarketSource", "ms-main-thread");
  // 与内置「基本面分析师」的 name + role 完全一致，但缺 marketSource（模拟存量数据）。
  const legacyBuiltin = {
    ...base.agents[1],
    id: "legacy-builtin",
    threadId: "ms-builtin-thread",
    name: "基本面分析师",
    role: "拆解财务三表与盈利质量，评估公司基本面与估值合理性。",
    skills: [],
    customSkills: [],
  };
  // 名字被用户改过：name 不再与内置条目相等，不应回填。
  const renamedLegacy = {
    ...base.agents[1],
    id: "legacy-renamed",
    threadId: "ms-renamed-thread",
    name: "我的基本面助手",
    role: "拆解财务三表与盈利质量，评估公司基本面与估值合理性。",
    skills: [],
    customSkills: [],
  };
  // 已显式带 marketSource 的 Agent：读时回填不应覆盖它。
  const alreadyTagged = {
    ...base.agents[1],
    id: "already-tagged",
    threadId: "ms-tagged-thread",
    name: "红利策略分析师",
    role: "分析高股息与红利资产的可持续派息，识别分红陷阱与估值分位。",
    skills: [],
    customSkills: [],
    marketSource: "builtin:dividend-analyst",
  };
  const state = {
    ...base,
    agents: [base.agents[0], legacyBuiltin, renamedLegacy, alreadyTagged],
  };
  const save = (body: unknown) =>
    server.app.request("/api/agent-space", {
      method: "PUT",
      headers: auth,
      body: JSON.stringify(body),
    });
  const read = async () =>
    (await (await server.app.request("/api/agent-space", { headers: auth })).json()) as {
      agents: Array<{ id: string; marketSource?: string }>;
    };
  const source = (agents: Array<{ id: string; marketSource?: string }>, id: string) =>
    agents.find((agent) => agent.id === id)?.marketSource;

  assert.equal((await save(state)).status, 200);

  const first = await read();
  // 命中内置条目：回填 `builtin:<id>`。
  assert.equal(source(first.agents, "legacy-builtin"), "builtin:fundamentals-analyst");
  // 名字被改过：匹配不上，保持无来源。
  assert.equal(source(first.agents, "legacy-renamed"), undefined);
  // 已带来源：原样保留。
  assert.equal(source(first.agents, "already-tagged"), "builtin:dividend-analyst");

  // 回填结果已持久化：再次读取仍然命中，且值稳定。
  const again = await read();
  assert.equal(source(again.agents, "legacy-builtin"), "builtin:fundamentals-analyst");
  assert.equal(source(again.agents, "legacy-renamed"), undefined);

  // 回填后的状态必须仍能通过服务端校验（客户端会照常把它保存回来）。
  assert.equal((await save(again)).status, 200);
});
