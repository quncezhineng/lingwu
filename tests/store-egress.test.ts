import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "../apps/server/src/db.ts";
import type { ChannelMessage } from "../packages/domain/src/channel.ts";

test("scanByStatuses projects only the requested scheduling fields", async () => {
  const db = await createStore();
  try {
    await db.put("owner-a", "tasks", {
      id: "task-1",
      status: "scheduled",
      enqueuedAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      attempts: 2,
      // 轮询用不到、但可能接近 1MB 的正文。
      evidence: [{ title: "source", excerpt: "x".repeat(2000) }],
    });
    const rows = await db.scanByStatuses<Record<string, unknown>>(
      "tasks",
      ["scheduled"],
      ["id", "status", "attempts", "enqueuedAt"],
    );
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].value, {
      id: "task-1",
      status: "scheduled",
      attempts: 2,
      enqueuedAt: "2026-01-01T00:00:00.000Z",
    });
  } finally {
    await db.close();
  }
});

test("listRecentByField returns the newest rows projected, in ascending order", async () => {
  const db = await createStore();
  try {
    for (let index = 0; index < 5; index += 1) {
      await db.put<ChannelMessage>("owner-a", "channel_messages", {
        id: `message-${index}`,
        channelId: "channel-1",
        role: "member",
        text: `reply ${index}`,
        title: "Member",
        agentId: "agent-1",
        createdAt: `2026-01-01T00:00:0${index}.000Z`,
        // 上下文用不到、但体积很大的工具轨迹。
        tools: [{ id: "tool-1", name: "search", result: "y".repeat(2000) }],
        artifactIds: [],
      });
    }
    const recent = await db.listRecentByField<ChannelMessage>(
      "owner-a",
      "channel_messages",
      "channelId",
      "channel-1",
      {
        limit: 2,
        fields: ["id", "role", "text", "createdAt"],
        orderBy: "createdAt",
      },
    );
    assert.deepEqual(recent, [
      { id: "message-3", role: "member", text: "reply 3", createdAt: "2026-01-01T00:00:03.000Z" },
      { id: "message-4", role: "member", text: "reply 4", createdAt: "2026-01-01T00:00:04.000Z" },
    ]);
  } finally {
    await db.close();
  }
});

test("listPageByField pages at SQL level and rejects foreign cursors", async () => {
  const db = await createStore();
  try {
    for (let index = 0; index < 35; index += 1) {
      await db.put<ChannelMessage>("owner-a", "channel_messages", {
        id: `message-${String(index).padStart(3, "0")}`,
        channelId: "channel-1",
        role: index % 2 === 0 ? "user" : "member",
        text: `第 ${index} 条`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        tools: [{ id: `tool-${index}`, name: "search", result: "z".repeat(2000) }],
      });
    }
    await db.put<ChannelMessage>("owner-a", "channel_messages", {
      id: "other-message",
      channelId: "channel-2",
      role: "user",
      text: "另一个频道",
      createdAt: "2025-12-31T00:00:00.000Z",
    });
    const page = await db.listPageByField<ChannelMessage>(
      "owner-a",
      "channel_messages",
      "channelId",
      "channel-1",
      { limit: 30, orderBy: "createdAt" },
    );
    assert.ok(!("missing" in page));
    assert.equal(page.rows.length, 30);
    assert.equal(page.rows[0].id, "message-005");
    assert.equal(page.rows.at(-1)?.id, "message-034");
    assert.equal(page.hasMore, true);
    assert.equal(page.before, "message-005");
    // 分页行仍带完整大字段，接口返回内容与原来一致。
    assert.equal(page.rows[0].tools?.[0]?.id, "tool-5");

    const older = await db.listPageByField<ChannelMessage>(
      "owner-a",
      "channel_messages",
      "channelId",
      "channel-1",
      { limit: 30, before: "message-005", orderBy: "createdAt" },
    );
    assert.ok(!("missing" in older));
    assert.deepEqual(
      older.rows.map((row) => row.id),
      ["message-000", "message-001", "message-002", "message-003", "message-004"],
    );
    assert.equal(older.hasMore, false);
    assert.equal(older.before, null);

    const foreign = await db.listPageByField<ChannelMessage>(
      "owner-a",
      "channel_messages",
      "channelId",
      "channel-1",
      { limit: 30, before: "other-message", orderBy: "createdAt" },
    );
    assert.deepEqual(foreign, { missing: true });
  } finally {
    await db.close();
  }
});
