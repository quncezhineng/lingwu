import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore } from "../apps/server/src/db.ts";
import {
  createRateLimitStore,
  parseTrustProxy,
  resolveClientIp,
  resolveClientKey,
  type TrustProxy,
} from "../apps/server/src/rate-limit.ts";

test("限流器在窗口内按 maxRequests 放行并拒绝超出部分", () => {
  const store = createRateLimitStore({ windowMs: 1000, maxRequests: 2, maxEntries: 10 });
  assert.equal(store.take("a", 0), true);
  assert.equal(store.take("a", 0), true);
  assert.equal(store.take("a", 0), false);
});

test("窗口过期后计数重置", () => {
  const store = createRateLimitStore({ windowMs: 1000, maxRequests: 2, maxEntries: 10 });
  store.take("a", 0);
  store.take("a", 0);
  assert.equal(store.take("a", 0), false);
  // now 达到窗口边界，旧条目被清理，重新计数。
  assert.equal(store.take("a", 1000), true);
});

test("达到 maxEntries 后拒绝新键，过期清理后恢复", () => {
  const store = createRateLimitStore({ windowMs: 1000, maxRequests: 5, maxEntries: 2 });
  assert.equal(store.take("k1", 0), true);
  assert.equal(store.take("k2", 0), true);
  assert.equal(store.take("k3", 0), false);
  // 越过窗口后，k1/k2 过期被清理，k3 可重新进入。
  assert.equal(store.take("k3", 1000), true);
});

test("resolveClientKey 仅在信任代理时读取转发头", () => {
  assert.equal(
    resolveClientKey({ trustProxy: true, forwardedFor: "1.2.3.4, 5.6.7.8" }),
    "proxy:1.2.3.4",
  );
  assert.equal(resolveClientKey({ trustProxy: true, realIp: "9.9.9.9" }), "proxy:9.9.9.9");
  assert.equal(
    resolveClientKey({ trustProxy: false, connectionAddress: "10.0.0.1" }),
    "conn:10.0.0.1",
  );
  assert.equal(resolveClientKey({ trustProxy: false }), "conn:unknown");
});

test("未信任代理时 X-Real-IP / X-Forwarded-For / CF-Connecting-IP 一律忽略", () => {
  assert.deepEqual(
    resolveClientIp({
      trustProxy: false,
      forwardedFor: "1.1.1.1",
      realIp: "2.2.2.2",
      cfConnectingIp: "3.3.3.3",
      connectionAddress: "10.0.0.9",
    }),
    { ip: "10.0.0.9", viaProxy: false },
  );
});

test("cloudflare 模式只认 CF-Connecting-IP，不认客户端可伪造的 XFF 最左项", () => {
  // Render / Cloudflare 边缘会保留客户端自带的 XFF 并在后面追加真实地址。
  const behindRender = {
    trustProxy: "cloudflare" as const,
    forwardedFor: "203.0.113.61,198.51.100.10, 104.23.160.178",
    realIp: "203.0.113.62",
    cfConnectingIp: "198.51.100.10",
    connectionAddress: "10.201.3.4",
  };
  assert.equal(resolveClientKey(behindRender), "proxy:198.51.100.10");
  assert.equal(resolveClientKey({ ...behindRender, cfConnectingIp: undefined }), "conn:10.201.3.4");
});

test("TRUST_PROXY 只接受 false / true / cloudflare", () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(""), false);
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy("true"), true);
  assert.equal(parseTrustProxy(" Cloudflare "), "cloudflare");
  assert.throws(() => parseTrustProxy("yes"), /TRUST_PROXY/);
});

async function signInApp(trustProxy: TrustProxy) {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-sign-in-limit-"));
  const db = await createStore({ dataDir: join(directory, "postgres") });
  const config: Config = {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir: directory,
    agentBackend: "sample",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: [],
    trustProxy,
  };
  const server = await createApp(db, config);
  // An invalid body fails validation right after the sign-in guard, so no session is issued.
  const attempt = (headers: Record<string, string>) =>
    server.app.request("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ accessKey: 1 }),
    });
  return {
    attempt,
    async close() {
      await server.agent.stop();
      await db.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("登录限流：未开 TRUST_PROXY 时轮换 X-Real-IP / X-Forwarded-For 绕不过按 IP 限流", async () => {
  const app = await signInApp(false);
  try {
    for (let index = 0; index < 30; index += 1) {
      const response = await app.attempt({
        "X-Real-IP": `198.51.100.${index}`,
        "X-Forwarded-For": `203.0.113.${index}`,
        "CF-Connecting-IP": `192.0.2.${index}`,
      });
      assert.notEqual(response.status, 429, `attempt ${index}`);
    }
    const blocked = await app.attempt({ "X-Real-IP": "198.51.100.250" });
    assert.equal(blocked.status, 429);
  } finally {
    await app.close();
  }
});

test("登录限流：cloudflare 模式按 CF-Connecting-IP 分桶，伪造的 XFF 不产生新桶", async () => {
  const app = await signInApp("cloudflare");
  try {
    for (let index = 0; index < 30; index += 1) {
      const response = await app.attempt({
        "CF-Connecting-IP": "198.51.100.7",
        "X-Forwarded-For": `203.0.113.${index}`,
      });
      assert.notEqual(response.status, 429, `attempt ${index}`);
    }
    assert.equal(
      (await app.attempt({ "CF-Connecting-IP": "198.51.100.7", "X-Forwarded-For": "1.2.3.4" }))
        .status,
      429,
    );
    assert.notEqual((await app.attempt({ "CF-Connecting-IP": "198.51.100.8" })).status, 429);
  } finally {
    await app.close();
  }
});
