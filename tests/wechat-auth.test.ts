import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { AppError } from "../apps/server/src/errors.ts";
import { findIdentity } from "../apps/server/src/identity.ts";
import {
  createWechatAuth,
  WechatAuth,
  type WechatIdentity,
  wechatOwner,
} from "../apps/server/src/wechat-auth.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** 用固定响应队列替换全局 fetch，返回记录到的请求 URL 供断言。 */
function mockJscode2Session(responses: Array<() => Response>) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    const response = responses.shift();
    if (!response) throw new Error("Unexpected fetch in WeChat auth test");
    return response();
  }) as typeof fetch;
  return calls;
}

const baseConfig: Config = {
  mode: "sample",
  port: 8787,
  host: "127.0.0.1",
  publicUrl: "http://localhost:8787",
  dataDir: "",
  agentBackend: "sample",
  intelligenceApiKey: "test-project-key-never-sent",
  googleRedirectUri: "http://localhost:8787/api/google/callback",
  allowedOrigins: ["http://localhost:8081"],
};

let unitDb: Store;
let directory: string;
let server: Awaited<ReturnType<typeof createApp>>;

before(async () => {
  unitDb = await createStore();
  directory = await mkdtemp(join(tmpdir(), "lingwu-wechat-"));
  const db = await createStore();
  server = await createApp(db, {
    ...baseConfig,
    dataDir: directory,
    wechatAppId: "wx-test-app",
    wechatAppSecret: "test-secret",
  });
});

after(async () => {
  await server.conversationStream.close();
  await server.agent.stop();
  await unitDb.close();
  await rm(directory, { recursive: true, force: true });
});

test("wechatOwner 由 openid 稳定派生且不包含明文", () => {
  const owner = wechatOwner("openid-a");
  assert.match(owner, /^wx_[0-9a-f]{24}$/);
  assert.equal(owner, wechatOwner("openid-a"));
  assert.notEqual(owner, wechatOwner("openid-b"));
  assert.ok(!owner.includes("openid-a"));
});

test("createWechatAuth 仅在 AppID 与 AppSecret 都配置时启用", () => {
  assert.ok(createWechatAuth({ wechatAppId: "wx-app", wechatAppSecret: "s" } as Config, unitDb));
  assert.equal(createWechatAuth({ wechatAppId: "wx-app" } as Config, unitDb), undefined);
  assert.equal(createWechatAuth({ wechatAppSecret: "s" } as Config, unitDb), undefined);
  assert.equal(createWechatAuth({} as Config, unitDb), undefined);
});

test("login 首次建档，二次登录复用同一账号并刷新最近登录时间", async () => {
  const wechat = new WechatAuth(
    { appId: "wx-app", appSecret: "secret", publicUrl: baseConfig.publicUrl },
    unitDb,
  );
  mockJscode2Session([
    () => Response.json({ openid: "openid-unit", unionid: "union-1" }),
    () => Response.json({ openid: "openid-unit", unionid: "union-1" }),
  ]);
  const first = await wechat.login("code-1");
  const second = await wechat.login("code-2");
  assert.equal(first.created, true);
  assert.equal(first.identity.provider, "wechat");
  assert.equal(second.owner, first.owner);
  assert.equal(second.created, false);
  assert.ok(second.identity.lastLoginAt >= first.identity.lastLoginAt);

  const stored = await findIdentity(unitDb, "wechat", "union-1");
  assert.equal(stored?.accountId, first.owner);
});

test("owner 优先用 unionid：缺失时退回 openid", async () => {
  const wechat = new WechatAuth(
    { appId: "wx-app", appSecret: "secret", publicUrl: baseConfig.publicUrl },
    unitDb,
  );
  mockJscode2Session([() => Response.json({ openid: "openid-no-union" })]);
  const claimed = await wechat.login("code");
  assert.equal(claimed.identity.accountId, claimed.owner);
  assert.ok(await findIdentity(unitDb, "wechat", "openid-no-union"));
});

test("旧小程序身份表双读兜底：老 owner 被认领而非另建账号", async () => {
  const wechat = new WechatAuth(
    { appId: "wx-app", appSecret: "secret", publicUrl: baseConfig.publicUrl },
    unitDb,
  );
  const legacyOwner = wechatOwner("openid-legacy");
  await unitDb.put<WechatIdentity>("system", "wechat-identities", {
    id: legacyOwner,
    openid: "openid-legacy",
    unionid: "union-legacy",
    createdAt: 1,
    lastLoginAt: 1,
  });
  mockJscode2Session([() => Response.json({ openid: "openid-legacy", unionid: "union-legacy" })]);
  const claimed = await wechat.login("code");
  assert.equal(claimed.owner, legacyOwner);
  assert.equal((await findIdentity(unitDb, "wechat", "union-legacy"))?.accountId, legacyOwner);
});

test("code2session 错误码映射为带 HTTP 语义的 AppError", async () => {
  const wechat = new WechatAuth(
    { appId: "wx-app", appSecret: "secret", publicUrl: baseConfig.publicUrl },
    unitDb,
  );
  mockJscode2Session([() => Response.json({ errcode: 40029, errmsg: "invalid code" })]);
  await assert.rejects(
    wechat.login("bad-code"),
    (error: unknown) => error instanceof AppError && error.status === 401,
  );
  mockJscode2Session([() => Response.json({ errcode: 45011, errmsg: "frequency limit" })]);
  await assert.rejects(
    wechat.login("too-fast"),
    (error: unknown) => error instanceof AppError && error.status === 429,
  );
  mockJscode2Session([() => Response.json({ errcode: -1, errmsg: "system busy" })]);
  await assert.rejects(
    wechat.login("busy"),
    (error: unknown) => error instanceof AppError && error.status === 503,
  );
  mockJscode2Session([() => Response.json({ session_key: "no-openid" })]);
  await assert.rejects(wechat.login("missing"), (error: unknown) => error instanceof AppError);
  globalThis.fetch = (async () => {
    throw new TypeError("network down");
  }) as typeof fetch;
  await assert.rejects(
    wechat.login("offline"),
    (error: unknown) => error instanceof AppError && error.status === 503,
  );
});

test("登录接口签发会话，同一微信用户两次登录落在同一工作区", async () => {
  const calls = mockJscode2Session([
    () => Response.json({ openid: "openid-route", session_key: "sk" }),
    () => Response.json({ openid: "openid-route", session_key: "sk" }),
  ]);
  const login = (code: string) =>
    server.app.request("/api/auth/wechat/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });

  const first = await login("code-1");
  assert.equal(first.status, 200);
  const session = await first.json();
  assert.match(session.user.id, /^we_/);
  assert.equal(session.user.email, null);
  assert.ok(session.token);

  const me = await server.app.request("/api/auth/me", {
    headers: { Authorization: `Bearer ${session.token}` },
  });
  assert.equal(me.status, 200);
  const profile = await me.json();
  assert.equal(profile.id, session.user.id);
  assert.equal(profile.email, null);

  const second = await login("code-2");
  assert.equal(second.status, 200);
  assert.equal((await second.json()).user.id, session.user.id);

  assert.equal(calls.length, 2);
  const url = new URL(calls[0]);
  assert.equal(url.origin + url.pathname, "https://api.weixin.qq.com/sns/jscode2session");
  assert.equal(url.searchParams.get("appid"), "wx-test-app");
  assert.equal(url.searchParams.get("secret"), "test-secret");
  assert.equal(url.searchParams.get("js_code"), "code-1");
  assert.equal(url.searchParams.get("grant_type"), "authorization_code");
});

test("登录接口拒绝微信侧判无效的 code", async () => {
  mockJscode2Session([() => Response.json({ errcode: 40029, errmsg: "invalid code" })]);
  const response = await server.app.request("/api/auth/wechat/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "expired-code" }),
  });
  assert.equal(response.status, 401);
});

test("/api/auth/config 暴露微信登录开关", async () => {
  const enabled = await server.app.request("/api/auth/config");
  const config = await enabled.json();
  assert.equal(config.wechatLogin, true);
  // 未配置网站应用 / Apple 受众时，对应入口和开关都不出现。
  assert.equal(config.wechatWebLogin, false);
  assert.equal(config.appleLogin, false);

  const localDir = await mkdtemp(join(tmpdir(), "lingwu-wechat-off-"));
  const localDb = await createStore();
  const local = await createApp(localDb, { ...baseConfig, dataDir: localDir });
  try {
    const disabled = await local.app.request("/api/auth/config");
    assert.equal((await disabled.json()).wechatLogin, false);
    const response = await local.app.request("/api/auth/wechat/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "code" }),
    });
    assert.equal(response.status, 400);
  } finally {
    await local.conversationStream.close();
    await local.agent.stop();
    await localDb.close();
    await rm(localDir, { recursive: true, force: true });
  }
});

test("网站应用授权：只放行白名单回跳地址，挡住开放重定向", async () => {
  const localDir = await mkdtemp(join(tmpdir(), "lingwu-wechat-web-"));
  const localDb = await createStore();
  const local = await createApp(localDb, {
    ...baseConfig,
    dataDir: localDir,
    wechatWebAppId: "wxweb-app",
    wechatWebAppSecret: "web-secret",
  });
  try {
    assert.equal((await (await local.app.request("/api/auth/config")).json()).wechatWebLogin, true);

    const allowed = await local.app.request(
      `/api/auth/wechat/authorize?mode=web&redirect=${encodeURIComponent("http://localhost:8081/")}`,
    );
    assert.equal(allowed.status, 200);
    const url = new URL((await allowed.json()).url);
    assert.equal(url.origin + url.pathname, "https://open.weixin.qq.com/connect/qrconnect");
    assert.equal(url.searchParams.get("appid"), "wxweb-app");
    assert.ok(url.searchParams.get("state"));

    const blocked = await local.app.request(
      `/api/auth/wechat/authorize?mode=web&redirect=${encodeURIComponent("https://evil.example/steal")}`,
    );
    assert.equal(blocked.status, 400);

    // 回调必须消费一个真实存在、未过期的 state；伪造的 state 直接拒。
    const badState = await local.app.request("/api/auth/wechat/callback?state=unknown&code=code");
    assert.equal(badState.status, 401);
  } finally {
    await local.conversationStream.close();
    await local.agent.stop();
    await localDb.close();
    await rm(localDir, { recursive: true, force: true });
  }
});
