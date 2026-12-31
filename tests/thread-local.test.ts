import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";

/**
 * P0-1 线程态自持 / 可降级验收。
 *
 * 缺 CPK 项目密钥时：
 *   1. 服务仍能启动（不因缺 key 直接 throw）；
 *   2. `/api/main-thread` 返回本地生成的线程 id，不连云端 Rich Threads；
 *   3. 线程重命名落本地 `conversation_threads` 记录，可再次读取。
 */
let db: Store, server: Awaited<ReturnType<typeof createApp>>, directory: string, token: string;
let config: Config;

const headers = () => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-thread-local-"));
  db = await createStore({ dataDir: join(directory, "db") });
  // 刻意不传 intelligenceApiKey，验证「无 CPK 项目密钥也能开线程」。
  config = {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir: directory,
    agentBackend: "model",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: ["http://localhost:8081"],
  };
  server = await createApp(db, config);
  const session = await server.app.request("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(session.status, 200);
  token = (await session.json()).token;
});

after(async () => {
  await server.agent.stop();
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

test("无 CPK 项目密钥时，服务启动并返回本地主线程 id", async () => {
  const response = await server.app.request("/api/main-thread", { headers: headers() });
  assert.equal(response.status, 200, await response.clone().text());
  const body = (await response.json()) as { threadId: string; existing: boolean };
  assert.ok(body.threadId, "应返回本地生成的线程 id");
  assert.equal(body.existing, true);
});

test("无 CPK 项目密钥时，线程消息读接口降级为本地（空历史也不报错）", async () => {
  const main = await server.app.request("/api/main-thread", { headers: headers() });
  const { threadId } = (await main.json()) as { threadId: string };
  const messages = await server.app.request(`/api/conversation/threads/${threadId}/messages`, {
    headers: headers(),
  });
  assert.equal(messages.status, 200, await messages.clone().text());
});

test("无 CPK 项目密钥时，重命名线程落本地并可回读", async () => {
  const main = await server.app.request("/api/main-thread", { headers: headers() });
  const { threadId } = (await main.json()) as { threadId: string };

  const rename = await server.app.request(`/api/conversation/threads/${threadId}/name`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ name: "本地线程重命名" }),
  });
  assert.equal(rename.status, 200, await rename.clone().text());
  const renamed = (await rename.json()) as { name: string };
  assert.equal(renamed.name, "本地线程重命名");

  // 落库校验：本地 conversation_threads 记录存在且 name 一致。
  // sample 模式的 owner 固定为 "local-user"（见 app.ts 的 /api/session）。
  const saved = await db.get<{ name: string }>("local-user", "conversation_threads", threadId);
  assert.equal(saved?.name, "本地线程重命名");
});
