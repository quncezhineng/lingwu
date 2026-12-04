import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { CopilotKitIntelligence } from "@copilotkit/runtime/v2";
import { createApp } from "../apps/server/src/app.ts";
import { ARCHIVE_KIND } from "../apps/server/src/conversation-archive.ts";
import {
  ConversationHistory,
  conversationHistoryPage,
  mergeRecoveredMessages,
  withMessageTimes,
} from "../apps/server/src/conversation-history.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";

const messages = Array.from({ length: 45 }, (_, i) => [
  { id: `user-${i}`, role: "user", content: `Question ${i}` },
  {
    id: `assistant-${i}`,
    role: "assistant",
    content: `Answer ${i}`,
    toolCalls: [
      { id: `call-${i}`, type: "function", function: { name: "browse_web", arguments: "{}" } },
    ],
  },
  { id: `tool-${i}`, role: "tool", toolCallId: `call-${i}`, content: `Result ${i}` },
]).flat();

test("latest page includes 30 visible messages with complete tool results", () => {
  const page = conversationHistoryPage(messages, { limit: 30 });
  assert.deepEqual(page.messages, messages.slice(90));
  assert.equal(page.before, "user-30");
  assert.equal(page.hasMore, true);
});

test("exclusive cursors reach the beginning without holes or duplicate messages", () => {
  const newest = conversationHistoryPage(messages, { limit: 30 });
  assert.ok(newest.before);
  const middle = conversationHistoryPage(messages, { limit: 30, before: newest.before });
  assert.ok(middle.before);
  const oldest = conversationHistoryPage(messages, { limit: 30, before: middle.before });
  assert.deepEqual([...oldest.messages, ...middle.messages, ...newest.messages], messages);
  assert.equal(oldest.hasMore, false);
  assert.equal(oldest.before, null);
});

test("appending live messages does not move an older history cursor", () => {
  const page = conversationHistoryPage(messages, { limit: 30 });
  const appended = [...messages, { id: "live", role: "user", content: "New question" }];
  assert.ok(page.before);
  assert.deepEqual(
    conversationHistoryPage(appended, { limit: 30, before: page.before }).messages,
    messages.slice(45, 90),
  );
  assert.throws(() => conversationHistoryPage(messages, { limit: 30, before: "missing" }), {
    status: 409,
  });
});

test("empty, short and tool-only transcripts terminate pagination", () => {
  for (const input of [[], messages.slice(0, 3), messages.filter((m) => m.role === "tool")]) {
    const page = conversationHistoryPage(input, { limit: 30 });
    assert.deepEqual(page.messages, input);
    assert.equal(page.hasMore, false);
  }
});

test("reply times ride along on message metadata without disturbing stored messages", () => {
  const transcript = [
    { id: "user-1", role: "user", content: "How is NVDA?" },
    { id: "assistant-1", role: "assistant", content: "Up 2% today" },
    { id: "tool-1", role: "tool", toolCallId: "call-1", content: "quote" },
  ];
  const stamped = withMessageTimes(transcript, {
    "assistant-1": "2026-03-05T06:32:00.000Z",
  });
  assert.deepEqual(stamped[1], {
    id: "assistant-1",
    role: "assistant",
    content: "Up 2% today",
    metadata: { at: "2026-03-05T06:32:00.000Z" },
  });
  // 没有时间记录的消息保持原样，前端据此不显示时间，而不是编一个出来。
  assert.equal(stamped[0], transcript[0]);
  assert.equal(stamped[2], transcript[2]);
  assert.equal((transcript[1] as { metadata?: unknown }).metadata, undefined);
  // 上游已经带了时间就不要覆盖。
  const existing = [{ id: "assistant-2", role: "assistant", metadata: { at: "earlier" } }];
  assert.equal(withMessageTimes(existing, { "assistant-2": "later" })[0], existing[0]);
});

test("recovered copies fill only the cloud's missing ids, appended in time order", () => {
  const cloud = [
    { id: "user-1", role: "user", content: "盯住宏观数据" },
    { id: "assistant-1", role: "assistant", content: "云端已有的回复" },
  ];
  const merged = mergeRecoveredMessages(cloud, [
    // 云端已有此 id：本地副本绝不能覆盖云端内容。
    {
      id: "assistant-1",
      role: "assistant",
      text: "本地副本不得覆盖云端",
      at: "2026-03-05T09:00:00.000Z",
    },
    // 云端缺失的两条：按时间排序追加到末尾；空正文不入列。
    {
      id: "assistant-3",
      role: "assistant",
      text: "较晚的最终正文",
      at: "2026-03-05T10:00:00.000Z",
    },
    {
      id: "assistant-2",
      role: "assistant",
      text: "较早的最终正文",
      at: "2026-03-05T08:00:00.000Z",
    },
    { id: "assistant-empty", role: "assistant", text: "", at: "2026-03-05T11:00:00.000Z" },
  ]);
  assert.deepEqual(merged, [
    cloud[0],
    cloud[1],
    {
      id: "assistant-2",
      role: "assistant",
      content: "较早的最终正文",
      metadata: { at: "2026-03-05T08:00:00.000Z" },
    },
    {
      id: "assistant-3",
      role: "assistant",
      content: "较晚的最终正文",
      metadata: { at: "2026-03-05T10:00:00.000Z" },
    },
  ]);
  // 没有可补的（id 已被云端覆盖、正文为空）时原样返回，不打乱顺序。
  assert.deepEqual(
    mergeRecoveredMessages(cloud, [
      { id: "assistant-1", role: "assistant", text: "x" },
      { id: "assistant-empty", role: "assistant", text: "" },
    ]),
    cloud,
  );
});

test("pages share one cloud snapshot, scoped by owner and invalidated by new events or expiry", async () => {
  let reads = 0,
    version = 0,
    now = 0;
  const history = new ConversationHistory(
    async () => {
      reads += 1;
      return messages;
    },
    async () => version,
    () => now,
  );
  await Promise.all([history.messages("owner", "thread"), history.messages("owner", "thread")]);
  await history.messages("owner", "thread");
  assert.equal(reads, 1);
  await history.messages("another-owner", "thread");
  assert.equal(reads, 2);
  version += 1;
  await history.messages("owner", "thread");
  assert.equal(reads, 3);
  now = 30_001;
  await history.messages("owner", "thread");
  assert.equal(reads, 4);
});

test("failed cloud snapshots can be retried instead of caching an empty transcript", async () => {
  let reads = 0;
  const history = new ConversationHistory(
    async () => {
      if (++reads === 1) throw new Error("Unavailable");
      return messages;
    },
    async () => 0,
  );
  await assert.rejects(history.messages("owner", "thread"));
  assert.deepEqual(await history.messages("owner", "thread"), messages);
  assert.equal(reads, 2);
});

test("an in-flight old snapshot cannot hide a reply that just completed", async () => {
  let version = 0;
  const resolvers: ((value: typeof messages) => void)[] = [];
  const history = new ConversationHistory(
    () => new Promise<typeof messages>((resolve) => resolvers.push(resolve)),
    async () => version,
  );
  const old = history.messages("owner", "thread");
  await Promise.resolve();
  version = 1;
  const fresh = history.messages("owner", "thread");
  await Promise.resolve();
  assert.equal(resolvers.length, 2);
  const latest = [...messages, { id: "new", role: "user", content: "Latest" }];
  resolvers[1](latest);
  assert.deepEqual(await fresh, latest);
  resolvers[0](messages);
  await old;
  assert.deepEqual(await history.messages("owner", "thread"), latest);
});

let db: Store, directory: string, token: string;
let server: Awaited<ReturnType<typeof createApp>>;
const headers = () => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-history-"));
  db = await createStore();
  server = await createApp(db, {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir: directory,
    agentBackend: "sample",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: ["http://localhost:8081"],
  });
  const session = await server.app.request("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  token = (await session.json()).token;
});
after(async () => {
  await server.agent.stop();
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

test("paginated cloud history always uses the authenticated owner", async (t) => {
  const calls: unknown[] = [];
  t.mock.method(CopilotKitIntelligence.prototype, "getThreadMessages", async (input: unknown) => {
    calls.push(input);
    return { messages };
  });
  const response = await server.app.request(
    "/api/conversation/threads/thread-1/messages?userId=forged",
    { headers: headers() },
  );
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).messages, messages.slice(90));
  assert.deepEqual(calls, [{ threadId: "thread-1", userId: "local-user" }]);
  const older = await server.app.request(
    "/api/conversation/threads/thread-1/messages?before=user-30",
    { headers: headers() },
  );
  assert.deepEqual((await older.json()).messages, messages.slice(45, 90));
  for (const query of ["limit=0", "limit=101", "limit=no", "before="]) {
    assert.equal(
      (
        await server.app.request(`/api/conversation/threads/thread-1/messages?${query}`, {
          headers: headers(),
        })
      ).status,
      422,
    );
  }
});

test("history failures are not mistaken for an empty conversation", async (t) => {
  t.mock.method(CopilotKitIntelligence.prototype, "getThreadMessages", async () => {
    throw new Error("Unavailable");
  });
  assert.equal(
    (
      await server.app.request("/api/conversation/threads/unavailable/messages", {
        headers: headers(),
      })
    ).status,
    502,
  );
  assert.equal(
    (await server.app.request("/api/conversation/threads/thread-1/messages")).status,
    401,
  );
});

test("legacy pagination preserves the full transcript for subsequent saves", async () => {
  await db.put("local-user", "conversations", { id: "default", messages });
  const latest = await server.app.request("/api/conversation?limit=30", { headers: headers() });
  assert.deepEqual((await latest.json()).messages, messages.slice(90));
  const full = await server.app.request("/api/conversation", { headers: headers() });
  assert.deepEqual((await full.json()).messages, messages);
  assert.deepEqual(
    (await db.get<{ messages: unknown[] }>("local-user", "conversations", "default"))?.messages,
    messages,
  );
});

test("a reply the cloud dropped is recovered from the local archive", async (t) => {
  const threadId = "recovered-thread";
  const cloud = [
    { id: "u-cloud", role: "user", content: "盯住未来一段时间的宏观数据" },
    { id: "a-cloud", role: "assistant", content: "好的，我先查清公布日历和最新预期" },
    { id: "tool-cloud", role: "tool", toolCallId: "call-cloud", content: "搜索结果" },
  ];
  t.mock.method(CopilotKitIntelligence.prototype, "getThreadMessages", async () => ({
    messages: cloud,
  }));
  // 云端在被暂停/中断的 run 上不会落最终正文；本地归档留了一份（这正是修复的落点）。
  await db.put("local-user", ARCHIVE_KIND, {
    id: "a-dropped",
    threadId,
    role: "assistant",
    text: "CPI 与 PPI 公布日历已整理，预期差可能推高利率与汇率波动。",
    at: "2026-03-05T08:00:00.000Z",
  });

  const response = await server.app.request(`/api/conversation/threads/${threadId}/messages`, {
    headers: headers(),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    messages: Array<{ id: string; role: string; content?: unknown; metadata?: { at?: string } }>;
  };
  // 云端已有的消息原样保留、顺序不变；补进来的正文追加到末尾，并带上归档时间。
  assert.deepEqual(body.messages.slice(0, 3), cloud);
  const recovered = body.messages.at(-1);
  assert.equal(recovered?.id, "a-dropped");
  assert.equal(recovered?.role, "assistant");
  assert.equal(recovered?.content, "CPI 与 PPI 公布日历已整理，预期差可能推高利率与汇率波动。");
  assert.equal(recovered?.metadata?.at, "2026-03-05T08:00:00.000Z");
});
