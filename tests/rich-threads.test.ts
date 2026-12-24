import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { CopilotKitIntelligence } from "@copilotkit/runtime/v2";
import { createApp } from "../apps/server/src/app.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";

let db: Store, directory: string, token: string;
let app: Awaited<ReturnType<typeof createApp>>["app"];
const headers = () => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-rich-threads-"));
  db = await createStore();
  ({ app } = await createApp(db, {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir: directory,
    agentBackend: "sample",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: ["http://localhost:8081"],
    intelligenceApiKey: "test-project-key-never-sent",
  }));
  const session = await app.request("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  token = (await session.json()).token;
});
after(async () => {
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

test("main chat is provisioned for the authenticated owner before the first run", async (t) => {
  const calls: Parameters<CopilotKitIntelligence["getOrCreateThread"]>[0][] = [];
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getOrCreateThread",
    async (input: Parameters<CopilotKitIntelligence["getOrCreateThread"]>[0]) => {
      calls.push(input);
      return { id: input.threadId };
    },
  );
  const first = await (await app.request("/api/main-thread", { headers: headers() })).json();
  const reopened = await (await app.request("/api/main-thread", { headers: headers() })).json();
  assert.equal(first.existing, true);
  assert.equal(reopened.threadId, first.threadId);
  assert.ok(
    calls.every(
      (call) =>
        call.userId === "local-user" &&
        call.agentId === "default" &&
        call.threadId === first.threadId,
    ),
  );
  assert.equal(calls.length, 2);
});

test("a failed main-thread connection remains an error and does not create another id", async (t) => {
  const before = await db.get("local-user", "conversation-settings", "main");
  t.mock.method(CopilotKitIntelligence.prototype, "getOrCreateThread", async () => {
    throw new Error("Platform unavailable");
  });
  assert.equal((await app.request("/api/main-thread", { headers: headers() })).status, 502);
  assert.deepEqual(await db.get("local-user", "conversation-settings", "main"), before);
});

test("an orphaned main thread is rebuilt with a fresh id when the platform reports 404/409", async (t) => {
  const before = await db.get<{ id: string; threadId: string; existing: boolean }>(
    "local-user",
    "conversation-settings",
    "main",
  );
  assert.ok(before?.threadId);
  const calls: string[] = [];
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getOrCreateThread",
    async (input: Parameters<CopilotKitIntelligence["getOrCreateThread"]>[0]) => {
      calls.push(input.threadId);
      if (input.threadId === before.threadId) {
        throw Object.assign(new Error("Orphaned thread on the platform"), { status: 404 });
      }
      return { id: input.threadId };
    },
  );
  const response = await (await app.request("/api/main-thread", { headers: headers() })).json();
  assert.notEqual(response.threadId, before.threadId);
  assert.equal(response.existing, false);
  assert.equal(calls.at(-1), response.threadId);
  assert.deepEqual(await db.get("local-user", "conversation-settings", "main"), {
    id: "main",
    threadId: response.threadId,
    existing: false,
  });
});

test("an empty uninitialized main thread adopts the newest readable history", async (t) => {
  await db.put("local-user", "conversation-settings", {
    id: "main",
    threadId: "empty-main",
    existing: false,
  });
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getOrCreateThread",
    async (input: Parameters<CopilotKitIntelligence["getOrCreateThread"]>[0]) => ({
      thread: { id: input.threadId },
      created: false,
    }),
  );
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getThreadMessages",
    async (input: Parameters<CopilotKitIntelligence["getThreadMessages"]>[0]) => ({
      messages:
        input.threadId === "history-main"
          ? [{ id: "user-1", role: "user", content: "Restore this research" }]
          : [],
    }),
  );
  t.mock.method(CopilotKitIntelligence.prototype, "listThreads", async () => ({
    threads: [
      { id: "empty-main", archived: false, updatedAt: "2026-10-29T15:04:51.164Z" },
      { id: "history-main", archived: false, updatedAt: "2026-10-28T04:23:55.360Z" },
    ],
    joinCode: "test",
    nextCursor: null,
  }));
  const response = await (await app.request("/api/main-thread", { headers: headers() })).json();
  assert.deepEqual(response, { threadId: "history-main", existing: true });
  assert.deepEqual(await db.get("local-user", "conversation-settings", "main"), {
    id: "main",
    threadId: "history-main",
    existing: true,
    initialized: true,
  });
});

test("a newly created main thread is not replaced by a side-chat history", async (t) => {
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getOrCreateThread",
    async (input: Parameters<CopilotKitIntelligence["getOrCreateThread"]>[0]) => ({
      thread: { id: input.threadId },
      created: true,
    }),
  );
  const getThreadMessages = t.mock.method(
    CopilotKitIntelligence.prototype,
    "getThreadMessages",
    async () => ({ messages: [] }),
  );
  const listThreads = t.mock.method(CopilotKitIntelligence.prototype, "listThreads", async () => ({
    threads: [],
    joinCode: "test",
    nextCursor: null,
  }));
  const current = await db.get<{ threadId: string }>("local-user", "conversation-settings", "main");
  const response = await (await app.request("/api/main-thread", { headers: headers() })).json();
  assert.equal(response.threadId, current?.threadId);
  assert.equal(getThreadMessages.mock.callCount(), 0);
  assert.equal(listThreads.mock.callCount(), 0);
});

test("an empty main thread still recovers history after it was marked initialized", async (t) => {
  // 回归：早期实现把 `initialized` 当一次性开关，且「当次没找到历史」时也会写死它，
  // 于是主线程一旦被标成 initialized 就再也不会自动捞回——这正是线上「Supabase 里有归档、
  // 左侧栏却看不到」的直接成因。修复后仅以「主线程为空」为触发条件，锁死场景也能自愈。
  await db.put("local-user", "conversation-settings", {
    id: "main",
    threadId: "empty-main",
    existing: false,
    initialized: true,
  });
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getOrCreateThread",
    async (input: Parameters<CopilotKitIntelligence["getOrCreateThread"]>[0]) => ({
      thread: { id: input.threadId },
      created: false,
    }),
  );
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getThreadMessages",
    async (input: Parameters<CopilotKitIntelligence["getThreadMessages"]>[0]) => ({
      messages:
        input.threadId === "history-main"
          ? [{ id: "user-1", role: "user", content: "Recovered research" }]
          : [],
    }),
  );
  t.mock.method(CopilotKitIntelligence.prototype, "listThreads", async () => ({
    threads: [
      { id: "empty-main", archived: false, updatedAt: "2026-10-29T15:04:51.164Z" },
      { id: "history-main", archived: false, updatedAt: "2026-10-28T04:23:55.360Z" },
    ],
    joinCode: "test",
    nextCursor: null,
  }));
  const response = await (await app.request("/api/main-thread", { headers: headers() })).json();
  assert.deepEqual(response, { threadId: "history-main", existing: true });
  assert.deepEqual(await db.get("local-user", "conversation-settings", "main"), {
    id: "main",
    threadId: "history-main",
    existing: true,
    initialized: true,
  });
});

test("an empty main thread with no readable history is re-checked on the next open", async (t) => {
  await db.put("local-user", "conversation-settings", {
    id: "main",
    threadId: "empty-main",
    existing: false,
  });
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getOrCreateThread",
    async (input: Parameters<CopilotKitIntelligence["getOrCreateThread"]>[0]) => ({
      thread: { id: input.threadId },
      created: false,
    }),
  );
  t.mock.method(CopilotKitIntelligence.prototype, "getThreadMessages", async () => ({
    messages: [],
  }));
  const listThreads = t.mock.method(CopilotKitIntelligence.prototype, "listThreads", async () => ({
    threads: [{ id: "empty-main", archived: false, updatedAt: "2026-10-29T15:04:51.164Z" }],
    joinCode: "test",
    nextCursor: null,
  }));
  await app.request("/api/main-thread", { headers: headers() });
  await app.request("/api/main-thread", { headers: headers() });
  // 没找到可恢复历史时不得写死 `initialized`，否则会把后续恢复永久锁死。
  assert.equal(listThreads.mock.callCount(), 2);
  const main = await db.get<{ initialized?: boolean }>(
    "local-user",
    "conversation-settings",
    "main",
  );
  assert.equal(main?.initialized, undefined);
});

test("Rich Threads lists through CopilotKit, scopes by authenticated owner and preserves pagination", async (t) => {
  const calls: Parameters<CopilotKitIntelligence["listThreads"]>[0][] = [];
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "listThreads",
    async (input: Parameters<CopilotKitIntelligence["listThreads"]>[0]) => {
      calls.push(input);
      return {
        threads: [{ id: "thread-1", name: "Trip planning" }],
        joinCode: "test",
        nextCursor: "page-2",
      };
    },
  );
  assert.equal((await app.request("/api/copilotkit/threads?agentId=default")).status, 401);
  assert.equal(calls.length, 0);
  const result = await app.request(
    "/api/copilotkit/threads?agentId=default&userId=forged&includeArchived=true&limit=20&cursor=page-1",
    { headers: headers() },
  );
  assert.equal(result.status, 200, await result.clone().text());
  assert.deepEqual(calls, [
    {
      userId: "local-user",
      agentId: "default",
      includeArchived: true,
      limit: 20,
      cursor: "page-1",
    },
  ]);
  assert.equal((await result.json()).nextCursor, "page-2");
});

test("native and web thread rename reaches the SDK without accepting a forged owner", async (t) => {
  const calls: Parameters<CopilotKitIntelligence["updateThread"]>[0][] = [];
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "updateThread",
    async (input: Parameters<CopilotKitIntelligence["updateThread"]>[0]) => {
      calls.push(input);
      return { id: input.threadId, name: input.updates.name ?? null };
    },
  );
  const preflight = await app.request("/api/copilotkit/threads/thread-1", {
    method: "OPTIONS",
    headers: {
      Origin: "http://localhost:8081",
      "Access-Control-Request-Method": "PATCH",
      "Access-Control-Request-Headers": "authorization,content-type",
    },
  });
  assert.match(preflight.headers.get("Access-Control-Allow-Methods") || "", /PATCH/);
  const response = await app.request("/api/copilotkit/threads/thread-1", {
    method: "PATCH",
    headers: headers(),
    body: JSON.stringify({ agentId: "default", userId: "forged", name: "Weekend plans" }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(calls, [
    {
      threadId: "thread-1",
      userId: "local-user",
      agentId: "default",
      updates: { name: "Weekend plans" },
    },
  ]);
});

test("conversation rename is available over POST for clients without PATCH support", async (t) => {
  const calls: Parameters<CopilotKitIntelligence["updateThread"]>[0][] = [];
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "updateThread",
    async (input: Parameters<CopilotKitIntelligence["updateThread"]>[0]) => {
      calls.push(input);
      return { id: input.threadId, name: input.updates.name ?? null };
    },
  );
  assert.equal(
    (
      await app.request("/api/conversation/threads/thread-9/name", {
        method: "POST",
        body: JSON.stringify({ name: "No auth" }),
      })
    ).status,
    401,
  );
  const response = await app.request("/api/conversation/threads/thread-9/name", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ name: "  茅台   走势  ", userId: "forged" }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(calls, [
    {
      threadId: "thread-9",
      userId: "local-user",
      agentId: "default",
      updates: { name: "茅台 走势" },
    },
  ]);
  const blank = await app.request("/api/conversation/threads/thread-9/name", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ name: "   " }),
  });
  assert.equal(blank.status, 400);
  assert.equal(calls.length, 1);
});

test("archive is authenticated and routed to CopilotKit", async (t) => {
  const calls: Parameters<CopilotKitIntelligence["archiveThread"]>[0][] = [];
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "archiveThread",
    async (input: Parameters<CopilotKitIntelligence["archiveThread"]>[0]) => {
      calls.push(input);
    },
  );
  const response = await app.request("/api/copilotkit/threads/thread-1/archive", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ agentId: "default" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ threadId: "thread-1", userId: "local-user", agentId: "default" }]);
});

test("history retains rich tool messages and provider failures remain errors", async (t) => {
  const messages = [
    {
      id: "assistant-1",
      role: "assistant",
      content: "Working on the form",
      toolCalls: [
        { id: "call-1", type: "function", function: { name: "delegate_task", arguments: "{}" } },
      ],
    },
    { id: "tool-1", role: "tool", toolCallId: "call-1", content: '{"taskId":"task-1"}' },
  ];
  const calls: Parameters<CopilotKitIntelligence["getThreadMessages"]>[0][] = [];
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getThreadMessages",
    async (input: Parameters<CopilotKitIntelligence["getThreadMessages"]>[0]) => {
      calls.push(input);
      return { messages };
    },
  );
  const history = await app.request("/api/copilotkit/threads/thread-1/messages?userId=forged", {
    headers: headers(),
  });
  assert.equal(history.status, 200);
  assert.deepEqual((await history.json()).messages, messages);
  assert.deepEqual(calls, [{ threadId: "thread-1", userId: "local-user" }]);
  t.mock.method(CopilotKitIntelligence.prototype, "listThreads", async () => {
    throw new Error("Platform unavailable");
  });
  assert.equal(
    (await app.request("/api/copilotkit/threads?agentId=default", { headers: headers() })).status,
    500,
  );
});

test("workspace reports Rich Threads configuration without disclosing the project key", async () => {
  const response = await app.request("/api/workspace", { headers: headers() });
  const body = await response.text();
  assert.equal(JSON.parse(body).runtime.richThreads, true);
  assert.ok(!body.includes("test-project-key-never-sent"));
});
