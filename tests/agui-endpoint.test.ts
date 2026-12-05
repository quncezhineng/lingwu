import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { BaseEvent } from "@ag-ui/core";
import { EventType } from "@ag-ui/core";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import type { StreamEnvelope } from "../apps/server/src/engine/stream.ts";

let db: Store;
let server: Awaited<ReturnType<typeof createApp>>;
let config: Config;
let token: string;
let directory: string;

const headers = () => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });

/** 标准 AG-UI 请求体：`state` 为空、只带本轮提问，与外部客户端一致。 */
function runInput(threadId: string, runId: string, content: string) {
  return JSON.stringify({
    threadId,
    runId,
    state: null,
    messages: [{ id: `${runId}-user`, role: "user", content }],
    tools: [],
    context: [],
    forwardedProps: {},
  });
}

/**
 * 解析裸 AG-UI SSE 正文。
 *
 * 出口是「裸」事件流：每帧一行 `data:`、无灵悟 `seq/ts` 信封，客户端按 `\n\n` 分块。
 * 这里照同样规则拆帧，验证契约本身而不是某个内部实现。
 */
function parseAguiSse(text: string): BaseEvent[] {
  const events: BaseEvent[] = [];
  for (const frame of text.split("\n\n")) {
    const line = frame.split("\n").find((entry) => entry.startsWith("data:"));
    if (!line) continue;
    events.push(JSON.parse(line.slice("data:".length).trim()) as BaseEvent);
  }
  return events;
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-agui-"));
  db = await createStore({ dataDir: join(directory, "db") });
  config = {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir: directory,
    agentBackend: "sample",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: ["http://localhost:8081"],
  };
  server = await createApp(db, config);
  const response = await server.app.request("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 200);
  token = (await response.json()).token;
});

after(async () => {
  await server.conversationStream.close();
  await server.agent.stop();
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

test("POST /api/ag-ui streams a bare AG-UI run and mirrors it into the ledger", async () => {
  const response = await server.app.request("/api/ag-ui", {
    method: "POST",
    headers: headers(),
    body: runInput("agui-thread", "agui-run", "Show my calendar"),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);

  const events = parseAguiSse(await response.text());
  // 协议约束：首帧 RUN_STARTED、末帧 RUN_FINISHED，正文经 TEXT_MESSAGE_CONTENT 下发。
  assert.equal(events[0]?.type, EventType.RUN_STARTED);
  assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
  const text = events
    .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((event) => String((event as { delta?: unknown }).delta ?? ""))
    .join("");
  assert.match(text, /Your local calendar has/);

  // 账本镜像与出口逐条一致：证明新入口复用了同一执行链，没有另跑一次模型。
  const ledger: StreamEnvelope[] = [];
  const attachment = await server.conversationStream.attach("local-user", "agui-thread", 0, {
    onReady() {},
    onEvent(envelope) {
      ledger.push(envelope);
    },
  });
  attachment.unsubscribe();
  assert.deepEqual(
    ledger.map((item) => item.event.type),
    events.map((event) => event.type),
  );
  const status = await server.conversationStream.status("local-user", "agui-thread");
  assert.equal(status.active, false);
  assert.equal(status.run?.status, "finished");
});

test("POST /api/ag-ui requires a session", async () => {
  const response = await server.app.request("/api/ag-ui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: runInput("no-auth-thread", "no-auth-run", "hello"),
  });
  assert.equal(response.status, 401);
});

test("POST /api/ag-ui rejects a malformed RunAgentInput", async () => {
  const response = await server.app.request("/api/ag-ui", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ threadId: "missing-everything-else" }),
  });
  assert.equal(response.status, 422);
  assert.match((await response.json()).error, /./);
});

test("POST /api/ag-ui returns 503 when no chat backend is configured", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lingwu-agui-unset-"));
  const unsetDb = await createStore({ dataDir: join(dir, "db") });
  const unset = await createApp(unsetDb, { ...config, agentBackend: "agui", agentUrl: undefined });
  try {
    const session = await unset.app.request("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const unsetToken = (await session.json()).token;
    const response = await unset.app.request("/api/ag-ui", {
      method: "POST",
      headers: { Authorization: `Bearer ${unsetToken}`, "Content-Type": "application/json" },
      body: runInput("unset-thread", "unset-run", "hello"),
    });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /Configure a model/);
  } finally {
    await unset.conversationStream.close();
    await unset.agent.stop();
    await unsetDb.close();
    await rm(dir, { recursive: true, force: true });
  }
});
