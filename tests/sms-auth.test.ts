import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { AppError } from "../apps/server/src/errors.ts";
import { identityKey } from "../apps/server/src/identity.ts";
import { createSmsAuth, normalizePhone, SmsAuth } from "../apps/server/src/sms-auth.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

interface Captured {
  url: string;
  init?: RequestInit;
}

/** 用固定响应队列替换全局 fetch，记录请求（URL + init）供断言。 */
function mockSms(responses: Array<() => Response>) {
  const calls: Captured[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const response = responses.shift();
    if (!response) throw new Error("Unexpected fetch in SMS auth test");
    return response();
  }) as typeof fetch;
  return calls;
}

/** 阿里云 SendSms 成功响应（`Code === "OK"` 表示已受理）。 */
const okResponse = () => Response.json({ Code: "OK", RequestId: "req-1", BizId: "biz-1" });

/** 解析 form-urlencoded 请求体为键值对（阿里云参数走查询串）。 */
function parseForm(body: string): Record<string, string> {
  const params = new URLSearchParams(body);
  const out: Record<string, string> = {};
  for (const [key, value] of params) out[key] = value;
  return out;
}

/** 取出 mock 请求体里下发的验证码（阿里云放在 TemplateParam 的 JSON 里）。 */
function sentCode(call: Captured): string {
  const form = parseForm(String(call.init?.body));
  const param = JSON.parse(form.TemplateParam ?? "{}") as { code?: string };
  return param.code ?? "";
}

const smsOptions = {
  accessKeyId: "AKID-test",
  accessKeySecret: "secret-key",
  signName: "lingwu",
  templateCode: "SMS_1234567",
  region: "cn-hangzhou",
};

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

const smsConfig: Partial<Config> = {
  smsProvider: "aliyun",
  smsAccessKey: smsOptions.accessKeyId,
  smsAccessSecret: smsOptions.accessKeySecret,
  smsSignName: smsOptions.signName,
  smsTemplateCode: smsOptions.templateCode,
  smsRegion: smsOptions.region,
};

const PHONE = "13800138000";
const codeKey = (phone: string) => identityKey("phone", normalizePhone(phone));

/** 直接写入一条已知验证码，绕开随机码与发信频率限制，便于确定性断言。 */
function seedCode(
  db: Store,
  phone: string,
  code: string,
  overrides: { expiresAt?: number; sentAt?: number; history?: number[] } = {},
) {
  const now = Date.now();
  return db.put("system", "sms-codes", {
    id: codeKey(phone),
    code,
    expiresAt: overrides.expiresAt ?? now + 5 * 60 * 1000,
    attempts: 0,
    sentAt: overrides.sentAt ?? now - 120_000,
    history: overrides.history ?? [now - 120_000],
  });
}

let unitDb: Store;
let directory: string;
let serverDb: Store;
let server: Awaited<ReturnType<typeof createApp>>;

before(async () => {
  unitDb = await createStore();
  directory = await mkdtemp(join(tmpdir(), "lingwu-sms-"));
  serverDb = await createStore();
  server = await createApp(serverDb, { ...baseConfig, dataDir: directory, ...smsConfig });
});

after(async () => {
  await server.conversationStream.close();
  await server.agent.stop();
  await unitDb.close();
  await serverDb.close();
  await rm(directory, { recursive: true, force: true });
});

test("normalizePhone 归一为 E.164，非法号码直接拒绝", () => {
  assert.equal(normalizePhone("13800138000"), "+8613800138000");
  assert.equal(normalizePhone("138 0013 8000"), "+8613800138000");
  assert.equal(normalizePhone("8613800138000"), "+8613800138000");
  assert.equal(normalizePhone("+14155550123"), "+14155550123");
  assert.throws(
    () => normalizePhone("12345"),
    (error: unknown) => error instanceof AppError && error.status === 400,
  );
  assert.throws(
    () => normalizePhone("abc"),
    (error: unknown) => error instanceof AppError,
  );
});

test("createSmsAuth 仅在 provider=aliyun 且密钥齐全时启用", () => {
  assert.ok(createSmsAuth({ ...smsConfig } as Config, unitDb));
  assert.equal(
    createSmsAuth({ ...smsConfig, smsProvider: "tencent" } as Config, unitDb),
    undefined,
  );
  assert.equal(
    createSmsAuth({ ...smsConfig, smsAccessKey: undefined } as Config, unitDb),
    undefined,
  );
  assert.equal(
    createSmsAuth({ ...smsConfig, smsTemplateCode: undefined } as Config, unitDb),
    undefined,
  );
  assert.equal(createSmsAuth({} as Config, unitDb), undefined);
});

test("request 用阿里云 RPC 签名调用 SendSms，并把验证码落库", async () => {
  const sms = new SmsAuth(smsOptions, unitDb);
  const calls = mockSms([okResponse]);
  await sms.request(PHONE);
  assert.equal(calls.length, 1);

  const call = calls[0];
  assert.equal(call.url, "https://dysmsapi.aliyuncs.com/");
  assert.equal(call.init?.method, "POST");
  const headers = call.init?.headers as Record<string, string>;
  assert.equal(headers["Content-Type"], "application/x-www-form-urlencoded");

  const form = parseForm(String(call.init?.body));
  assert.equal(form.Action, "SendSms");
  assert.equal(form.Version, "2017-05-25");
  assert.equal(form.Format, "JSON");
  assert.equal(form.SignatureMethod, "HMAC-SHA1");
  assert.equal(form.SignatureVersion, "1.0");
  assert.equal(form.RegionId, "cn-hangzhou");
  assert.equal(form.AccessKeyId, smsOptions.accessKeyId);
  assert.equal(form.SignName, smsOptions.signName);
  assert.equal(form.TemplateCode, smsOptions.templateCode);
  // 国内号码去掉 +86 前缀，转成阿里云要求的 11 位纯数字。
  assert.equal(form.PhoneNumbers, "13800138000");
  assert.match(form.SignatureNonce, /^[0-9a-f-]{36}$/);
  assert.match(form.Timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  // 签名为 HMAC-SHA1 的 Base64 输出。
  assert.match(form.Signature, /^[A-Za-z0-9+/]+=*$/);
  const params = JSON.parse(form.TemplateParam) as { code: string };
  assert.match(params.code, /^\d{6}$/);

  const stored = await unitDb.get<{ code: string; expiresAt: number }>(
    "system",
    "sms-codes",
    codeKey(PHONE),
  );
  assert.equal(stored?.code, sentCode(call));
  assert.ok((stored?.expiresAt ?? 0) > Date.now());
});

test("同号 60 秒内重复请求被拒，且不再发信", async () => {
  const sms = new SmsAuth(smsOptions, unitDb);
  const calls = mockSms([okResponse]);
  await sms.request("13900139000");
  assert.equal(calls.length, 1);
  await assert.rejects(
    sms.request("13900139000"),
    (error: unknown) => error instanceof AppError && error.status === 429,
  );
  assert.equal(calls.length, 1);
});

test("同号每小时发送上限到达后拒绝", async () => {
  const now = Date.now();
  await seedCode(unitDb, "13700137000", "111111", {
    sentAt: now - 120_000,
    history: [now - 300_000, now - 240_000, now - 180_000, now - 120_000, now - 90_000],
  });
  const sms = new SmsAuth(smsOptions, unitDb);
  mockSms([okResponse]);
  await assert.rejects(
    sms.request("13700137000"),
    (error: unknown) => error instanceof AppError && error.status === 429,
  );
});

test("verify 校验通过后首次建档，验证码被消费不能重放", async () => {
  const sms = new SmsAuth(smsOptions, unitDb);
  await seedCode(unitDb, "13600136000", "123456");
  const claimed = await sms.verify("13600136000", "123456");
  assert.equal(claimed.created, true);
  assert.equal(claimed.identity.provider, "phone");
  assert.equal(claimed.identity.providerUserId, "+8613600136000");
  // 消费后同一个验证码不能再用。
  await assert.rejects(
    sms.verify("13600136000", "123456"),
    (error: unknown) => error instanceof AppError && error.status === 401,
  );
});

test("verify 拒绝错误、过期与超次数的验证码", async () => {
  const sms = new SmsAuth(smsOptions, unitDb);
  await seedCode(unitDb, "13600136001", "123456");
  await assert.rejects(
    sms.verify("13600136001", "000000"),
    (error: unknown) => error instanceof AppError && error.status === 401,
  );
  await seedCode(unitDb, "13600136002", "123456", { expiresAt: Date.now() - 1000 });
  await assert.rejects(
    sms.verify("13600136002", "123456"),
    (error: unknown) => error instanceof AppError && error.status === 401,
  );
  await assert.rejects(
    sms.verify("13600136003", "123456"),
    (error: unknown) => error instanceof AppError && error.status === 401,
  );
});

test("短信业务错误码映射为带 HTTP 语义的 AppError", async () => {
  const sms = new SmsAuth(smsOptions, unitDb);
  const cases: Array<[string, string, number]> = [
    ["isv.BUSINESS_LIMIT_CONTROL", "13911110001", 429],
    ["isv.MOBILE_NUMBER_ILLEGAL", "13911110002", 400],
    ["isv.SMS_SIGNATURE_ILLEGAL", "13911110003", 502],
    ["isv.SMS_TEMPLATE_ILLEGAL", "13911110004", 502],
    ["SignatureDoesNotMatch", "13911110005", 503],
  ];
  for (const [code, phone, status] of cases) {
    mockSms([() => Response.json({ Code: code, Message: "x", RequestId: "r" })]);
    await assert.rejects(
      sms.request(phone),
      (error: unknown) => error instanceof AppError && error.status === status,
    );
  }
  // 网络异常同样映射为 503。
  globalThis.fetch = (async () => {
    throw new TypeError("network down");
  }) as typeof fetch;
  await assert.rejects(
    sms.request("13922220000"),
    (error: unknown) => error instanceof AppError && error.status === 503,
  );
});

test("登录接口：请求验证码 → 校验 → 签发会话，同一手机号落在同一工作区", async () => {
  const request = () =>
    server.app.request("/api/auth/phone/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: PHONE }),
    });
  const verify = (code: string) =>
    server.app.request("/api/auth/phone/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: PHONE, code }),
    });

  const calls = mockSms([okResponse]);
  assert.equal((await request()).status, 200);
  const code = sentCode(calls[0]);

  const first = await verify(code);
  assert.equal(first.status, 200);
  const session = await first.json();
  assert.match(session.user.id, /^ph_/);
  assert.equal(session.user.email, null);
  assert.ok(session.token);

  const me = await server.app.request("/api/auth/me", {
    headers: { Authorization: `Bearer ${session.token}` },
  });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).id, session.user.id);

  // 同一手机号再次登录（新验证码）应回到同一工作区。
  await seedCode(serverDb, PHONE, "654321");
  const second = await verify("654321");
  assert.equal(second.status, 200);
  assert.equal((await second.json()).user.id, session.user.id);
});

test("登录接口拒绝错误验证码，并在未启用时返回 400", async () => {
  const bad = await server.app.request("/api/auth/phone/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "13500135000", code: "000000" }),
  });
  assert.equal(bad.status, 401);

  const localDir = await mkdtemp(join(tmpdir(), "lingwu-sms-off-"));
  const localDb = await createStore();
  const local = await createApp(localDb, { ...baseConfig, dataDir: localDir });
  try {
    const config = await (await local.app.request("/api/auth/config")).json();
    assert.equal(config.smsLogin, false);
    const response = await local.app.request("/api/auth/phone/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: PHONE }),
    });
    assert.equal(response.status, 400);
  } finally {
    await local.conversationStream.close();
    await local.agent.stop();
    await localDb.close();
    await rm(localDir, { recursive: true, force: true });
  }
});

test("/api/auth/config 暴露手机号登录开关", async () => {
  const config = await (await server.app.request("/api/auth/config")).json();
  assert.equal(config.smsLogin, true);
});
