import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import {
  AUTO_MEMORY_TAG,
  isMemorySettleMuted,
  MEMORY_SETTLE_SETTINGS_ID,
  readMutedMemorySettleKeys,
} from "../apps/server/src/engine/memory-settle.ts";
import { AgentService } from "../apps/server/src/engine/service.ts";
import type { AgentMemoryV2 } from "../packages/domain/src/agent.ts";

/** 最小可用的 AgentService：注入 db 与 Hindsight 打桩，复用原型上的记忆方法。 */
function makeService(db: Store) {
  const deleted: string[] = [];
  const service = Object.assign(Object.create(AgentService.prototype), {
    db,
    memory: {
      enabled: true,
      retain: async () => {},
      deleteDocument: async (_owner: string, _agentId: string, documentId: string) => {
        deleted.push(documentId);
      },
    },
  }) as AgentService;
  return { service, deleted };
}

function memory(id: string, agentId: string, text: string, tags?: string[]): AgentMemoryV2 {
  return {
    id,
    agentId,
    kind: "fact",
    text,
    source: "test",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...(tags ? { tags } : {}),
  };
}

test("静音名单：未设置时为空，写入后可读回且按归属键判断", async () => {
  const db = await createStore();
  try {
    assert.deepEqual([...(await readMutedMemorySettleKeys(db, "owner"))], []);
    assert.equal(await isMemorySettleMuted(db, "owner", "agent-a"), false);

    await db.put("owner", "settings", {
      id: MEMORY_SETTLE_SETTINGS_ID,
      muted: ["agent-a", "chan-1"],
    });
    const muted = await readMutedMemorySettleKeys(db, "owner");
    assert.equal(muted.has("agent-a"), true);
    assert.equal(muted.has("chan-1"), true);
    assert.equal(await isMemorySettleMuted(db, "owner", "agent-b"), false);
    // 首尾空白会被去掉再比对。
    assert.equal(await isMemorySettleMuted(db, "owner", "  agent-a  "), true);
    // 空 key 永远不算被静音。
    assert.equal(await isMemorySettleMuted(db, "owner", "   "), false);
  } finally {
    await db.close();
  }
});

test("purgeAutoMemories 只删带自动标记的记忆，且可按归属键限定", async () => {
  const db = await createStore();
  try {
    const { service, deleted } = makeService(db);
    await db.put("owner", "memories", memory("1", "agent-a", "自动 A", [AUTO_MEMORY_TAG]));
    await db.put("owner", "memories", memory("2", "agent-a", "手动 A"));
    await db.put("owner", "memories", memory("3", "chan-1", "自动频道", [AUTO_MEMORY_TAG]));

    // 限定归属键：只清理 agent-a 的自动记忆。
    assert.equal(await service.purgeAutoMemories("owner", "agent-a"), 1);
    let rows = await db.list<AgentMemoryV2>("owner", "memories");
    assert.deepEqual(
      rows.map((row) => row.id).sort(),
      ["2", "3"],
      "手动记忆与其它归属的自动记忆都要保留",
    );
    assert.deepEqual(deleted, ["1"], "Hindsight 侧同步删除对应 document");

    // 不传归属键：清理账户下全部自动记忆，手动记忆照旧保留。
    assert.equal(await service.purgeAutoMemories("owner"), 1);
    rows = await db.list<AgentMemoryV2>("owner", "memories");
    assert.deepEqual(
      rows.map((row) => row.id),
      ["2"],
    );
  } finally {
    await db.close();
  }
});

test("自动沉淀可控性路由：读状态、写静音、按归属清理", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-settle-"));
  const db = await createStore();
  try {
    const config = {
      mode: "sample",
      port: 8787,
      host: "127.0.0.1",
      publicUrl: "http://localhost:8787",
      webUrl: "https://app.example.com",
      dataDir: directory,
      agentBackend: "sample",
      intelligenceApiKey: "test-project-key-never-sent",
      googleRedirectUri: "http://localhost:8787/api/google/callback",
      allowedOrigins: ["http://localhost:8081"],
    } satisfies Config;
    const { app } = await createApp(db, config);
    const session = await app.request("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const token = (await session.json()).token as string;
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const owner = (
      (await (await app.request("/api/auth/me", { headers })).json()) as { id: string }
    ).id;

    await db.put(owner, "memories", memory("a1", "agent-a", "自动 A", [AUTO_MEMORY_TAG]));
    await db.put(owner, "memories", memory("a2", "agent-a", "手动 A"));
    await db.put(owner, "memories", memory("c1", "chan-1", "自动频道", [AUTO_MEMORY_TAG]));

    // 初始：总闸开启、静音名单为空。
    let state = await (await app.request("/api/agent/memory-settle", { headers })).json();
    assert.deepEqual(state, { enabled: true, muted: [] });

    // 关闭 agent-a 的自动沉淀。
    state = await (
      await app.request("/api/agent/memory-settle", {
        method: "POST",
        headers,
        body: JSON.stringify({ key: "agent-a", muted: true }),
      })
    ).json();
    assert.deepEqual(state, { enabled: true, muted: ["agent-a"] });

    // 重新开启。
    state = await (
      await app.request("/api/agent/memory-settle", {
        method: "POST",
        headers,
        body: JSON.stringify({ key: "agent-a", muted: false }),
      })
    ).json();
    assert.deepEqual(state, { enabled: true, muted: [] });

    // 按归属清理：只删 agent-a 的自动记忆。
    const purged = await (
      await app.request("/api/agent/memory-settle/purge", {
        method: "POST",
        headers,
        body: JSON.stringify({ key: "agent-a" }),
      })
    ).json();
    assert.equal(purged.removed, 1);
    let rows = await db.list<AgentMemoryV2>(owner, "memories");
    assert.deepEqual(rows.map((row) => row.id).sort(), ["a2", "c1"]);

    // 清理全部自动记忆。
    const purgedAll = await (
      await app.request("/api/agent/memory-settle/purge", {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      })
    ).json();
    assert.equal(purgedAll.removed, 1);
    rows = await db.list<AgentMemoryV2>(owner, "memories");
    assert.deepEqual(
      rows.map((row) => row.id),
      ["a2"],
    );
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("服务端总闸关闭时路由回报 enabled=false", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-settle-off-"));
  const db = await createStore();
  try {
    const config = {
      mode: "sample",
      port: 8787,
      host: "127.0.0.1",
      publicUrl: "http://localhost:8787",
      webUrl: "https://app.example.com",
      dataDir: directory,
      agentBackend: "sample",
      intelligenceApiKey: "test-project-key-never-sent",
      googleRedirectUri: "http://localhost:8787/api/google/callback",
      allowedOrigins: ["http://localhost:8081"],
      memorySettleEnabled: false,
    } satisfies Config;
    const { app } = await createApp(db, config);
    const token = (
      await (
        await app.request("/api/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        })
      ).json()
    ).token as string;
    const state = await (
      await app.request("/api/agent/memory-settle", {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json();
    assert.deepEqual(state, { enabled: false, muted: [] });
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
