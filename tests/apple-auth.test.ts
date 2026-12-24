import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, test } from "node:test";
import { AppleAuth, createAppleAuth } from "../apps/server/src/apple-auth.ts";
import { createStore } from "../apps/server/src/db.ts";
import { AppError } from "../apps/server/src/errors.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

// 用临时生成的 RSA 密钥对模拟 Apple 的签名：私钥签 token，公钥当 JWKS 返回。
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" }) as { n: string; e: string };
const CLIENT_ID = "app.lingwu.mobile";

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** 造一个结构合法的 RS256 identityToken（默认用 test-kid 签名）。 */
function identityToken(claims: Record<string, unknown>, kid = "test-kid", alg = "RS256"): string {
  const header = `${encodeJson({ alg, kid })}.${encodeJson(claims)}`;
  const signer = createSign("RSA-SHA256");
  signer.update(header);
  return `${header}.${signer.sign(privateKey).toString("base64url")}`;
}

/** 让 Apple 公钥端点返回只含 test-kid 的 JWKS。 */
function mockAppleKeys() {
  globalThis.fetch = (async () =>
    Response.json({
      keys: [{ kty: "RSA", kid: "test-kid", use: "sig", alg: "RS256", n: jwk.n, e: jwk.e }],
    })) as typeof fetch;
}

const validClaims = () => ({
  iss: "https://appleid.apple.com",
  aud: CLIENT_ID,
  exp: Math.floor(Date.now() / 1000) + 3600,
  sub: "apple-sub-1",
});

test("Apple 验签通过并归一到统一身份，二次登录复用同一账号", async () => {
  mockAppleKeys();
  const db = await createStore();
  const apple = new AppleAuth({ clientIds: [CLIENT_ID] }, db);

  const first = await apple.verify(
    identityToken({ ...validClaims(), email: "user@privaterelay.appleid.com" }),
  );
  assert.equal(first.created, true);
  assert.match(first.owner, /^ap_/);
  assert.equal(first.identity.provider, "apple");
  assert.equal(first.email, "user@privaterelay.appleid.com");

  const second = await apple.verify(identityToken(validClaims()));
  assert.equal(second.owner, first.owner);
  assert.equal(second.created, false);
  assert.equal(second.email, undefined);
});

test("Apple 令牌的签发方 / 受众 / 有效期 / 算法任一不符即拒绝", async () => {
  mockAppleKeys();
  const db = await createStore();
  const apple = new AppleAuth({ clientIds: [CLIENT_ID] }, db);
  const rejects401 = (token: string) =>
    assert.rejects(
      apple.verify(token),
      (error: unknown) => error instanceof AppError && error.status === 401,
    );

  await rejects401(identityToken({ ...validClaims(), iss: "https://evil.example" }));
  await rejects401(identityToken({ ...validClaims(), aud: "someone.else" }));
  await rejects401(identityToken({ ...validClaims(), exp: Math.floor(Date.now() / 1000) - 10 }));
  await rejects401(identityToken(validClaims(), "test-kid", "HS256"));
  await rejects401("not-a-jwt");
  await rejects401(identityToken({ ...validClaims(), sub: undefined }));
});

test("受众支持逗号分隔的多个值", async () => {
  mockAppleKeys();
  const db = await createStore();
  const apple = new AppleAuth({ clientIds: [CLIENT_ID, "app.lingwu.web"] }, db);
  const claimed = await apple.verify(identityToken({ ...validClaims(), aud: ["app.lingwu.web"] }));
  assert.match(claimed.owner, /^ap_/);
});

test("签名被篡改即拒绝", async () => {
  mockAppleKeys();
  const db = await createStore();
  const apple = new AppleAuth({ clientIds: [CLIENT_ID] }, db);
  const token = identityToken(validClaims());
  const tampered = `${token.slice(0, -2)}xy`;
  await assert.rejects(
    apple.verify(tampered),
    (error: unknown) => error instanceof AppError && error.status === 401,
  );
});

test("未知 kid 触发一次公钥刷新后仍无匹配则拒绝", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return Response.json({
      keys: [{ kty: "RSA", kid: "test-kid", use: "sig", alg: "RS256", n: jwk.n, e: jwk.e }],
    });
  }) as typeof fetch;
  const db = await createStore();
  const apple = new AppleAuth({ clientIds: [CLIENT_ID] }, db);
  await assert.rejects(
    apple.verify(identityToken(validClaims(), "rotated-kid")),
    (error: unknown) => error instanceof AppError && error.status === 401,
  );
  assert.equal(calls.length, 1);
});

test("拉取 Apple 公钥失败映射为 503", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("network down");
  }) as typeof fetch;
  const db = await createStore();
  const apple = new AppleAuth({ clientIds: [CLIENT_ID] }, db);
  await assert.rejects(
    apple.verify(identityToken(validClaims())),
    (error: unknown) => error instanceof AppError && error.status === 503,
  );
});

test("createAppleAuth 仅在配置受众时启用", async () => {
  const db = await createStore();
  assert.equal(createAppleAuth({}, db), undefined);
  assert.equal(createAppleAuth({ appleClientId: "  " }, db), undefined);
  assert.ok(createAppleAuth({ appleClientId: CLIENT_ID }, db));
  assert.ok(createAppleAuth({ appleClientId: `${CLIENT_ID}, app.lingwu.web` }, db));
});
