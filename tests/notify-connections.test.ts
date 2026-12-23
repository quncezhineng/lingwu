/**
 * 通知连接（账号级 IM 出站通知）的回归测试。
 *
 * 覆盖方案里要求验证的关键点：账号隔离、列表脱敏、SSRF 拦截、幂等投递、
 * 崩溃结算（delivering → outcome_unknown）、关掉外发开关不外发、连接关闭后不外发，
 * 以及钉钉/飞书/企业微信/Telegram/飞书应用五个适配器的加签与请求体格式回归。
 */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { AppError } from "../apps/server/src/errors.ts";
import { adapterFor, createFakeAdapter } from "../apps/server/src/notify/adapters.ts";
import { NotifyDispatcher } from "../apps/server/src/notify/outbox.ts";
import { NotifyService } from "../apps/server/src/notify/service.ts";
import { NOTIFY_OUTBOX_KIND, type NotifyOutbox } from "../apps/server/src/notify/types.ts";
import type { AgentNotification } from "../packages/domain/src/agent.ts";

const encryptionKey = randomBytes(32).toString("base64");

function makeConfig(overrides: Partial<Config> = {}): Config {
  return { encryptionKey, publicUrl: "https://lingwu.example.com", ...overrides } as Config;
}

/** DNS 解析结果统一指向公网地址，让 SSRF 校验在本机可跑通。 */
const resolveHost = async () => [{ address: "93.184.216.34", family: 4 }];

const DINGTALK_WEBHOOK = "https://oapi.dingtalk.com/robot/send?access_token=abc";
const FEISHU_WEBHOOK = "https://open.feishu.cn/open-apis/bot/v2/hook/xyz";
const WECOM_WEBHOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc";

function notification(id: string): AgentNotification {
  return { id, title: "标题", body: "正文", createdAt: new Date().toISOString(), read: false };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** 投递是 fire-and-forget，测试里轮询等待异步状态落库，避免固定延时抖动。 */
async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("waitFor timed out");
}

async function withStore<T>(run: (db: Store, service: NotifyService) => Promise<T>): Promise<T> {
  const db = await createStore();
  try {
    return await run(db, new NotifyService({ db, config: makeConfig(), resolveHost }));
  } finally {
    await db.close();
  }
}

test("列表只回脱敏字段，且按 owner 隔离", async () => {
  await withStore(async (_db, service) => {
    await service.upsert("alice", "dingtalk", {
      credentials: { webhook: DINGTALK_WEBHOOK, secret: "SEC" },
      targetName: "我的群",
    });

    const alice = await service.list("alice");
    assert.equal(alice.length, 1);
    assert.equal(alice[0]?.name, "钉钉通知");
    assert.equal(alice[0]?.configured, true);
    assert.equal(alice[0]?.hasSecret, true);
    assert.equal(alice[0]?.targetName, "我的群");
    // 明文 webhook 与整包密文都不出现在列表里。
    assert.equal("secret" in (alice[0] as object), false);
    assert.equal("webhook" in (alice[0] as object), false);

    // 另一个账号读不到 alice 的连接。
    assert.deepEqual(await service.list("bob"), []);
    assert.equal(await service.get("bob", "dingtalk"), null);
  });
});

test("SSRF：非官方域名、非 https、解析到内网的地址都被拦下", async () => {
  await withStore(async (_db, service) => {
    const isAppError = (error: unknown) => error instanceof AppError;
    // 非平台官方 host。
    await assert.rejects(
      () =>
        service.upsert("alice", "dingtalk", {
          credentials: { webhook: "https://evil.example.com/robot" },
        }),
      isAppError,
    );
    // 非 https。
    await assert.rejects(
      () =>
        service.upsert("alice", "dingtalk", {
          credentials: { webhook: "http://oapi.dingtalk.com/robot" },
        }),
      isAppError,
    );
  });

  // 官方域名但解析到内网：注入一个返回内网地址的解析器。
  const db = await createStore();
  try {
    const blocked = new NotifyService({
      db,
      config: makeConfig(),
      resolveHost: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    await assert.rejects(
      () => blocked.upsert("alice", "dingtalk", { credentials: { webhook: DINGTALK_WEBHOOK } }),
      (error: unknown) => error instanceof AppError,
    );
  } finally {
    await db.close();
  }
});

test("未配置完成不允许启用；第一条启用的连接自动成为默认", async () => {
  await withStore(async (_db, service) => {
    await service.upsert("alice", "feishu", { credentials: { webhook: FEISHU_WEBHOOK } });
    // 创建时默认关闭。
    assert.equal((await service.list("alice"))[0]?.enabled, false);

    const enabled = await service.patch("alice", "feishu", { enabled: true });
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.isDefault, true);

    // 第二条连接启用时不抢默认。
    await service.upsert("alice", "dingtalk", { credentials: { webhook: DINGTALK_WEBHOOK } });
    const second = await service.patch("alice", "dingtalk", { enabled: true });
    assert.equal(second.isDefault, false);

    // 显式设默认会取消其他默认。
    const promoted = await service.patch("alice", "dingtalk", { isDefault: true });
    assert.equal(promoted.isDefault, true);
    assert.equal((await service.get("alice", "feishu"))?.isDefault, false);
  });
});

test("同一站内通知对同一目标只投一次（幂等键去重）", async () => {
  const db = await createStore();
  try {
    const config = makeConfig();
    const service = new NotifyService({ db, config, resolveHost });
    await service.upsert("alice", "dingtalk", { credentials: { webhook: DINGTALK_WEBHOOK } });
    await service.patch("alice", "dingtalk", { enabled: true });

    const fake = createFakeAdapter();
    const dispatcher = new NotifyDispatcher({ db, config, service, adapterOf: () => fake });

    await dispatcher.dispatch("alice", notification("n1"));
    await dispatcher.dispatch("alice", notification("n1"));
    await waitFor(() => fake.sent.length === 1);

    const outbox = await db.list<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND);
    assert.equal(outbox.length, 1);
    assert.equal(fake.sent.length, 1);
    assert.equal(fake.sent[0]?.body, "正文");
  } finally {
    await db.close();
  }
});

test("关掉外发开关后，站内通知不再进队列", async () => {
  const db = await createStore();
  try {
    const config = makeConfig({ notifyOutboundEnabled: false });
    const service = new NotifyService({ db, config, resolveHost });
    await service.upsert("alice", "dingtalk", { credentials: { webhook: DINGTALK_WEBHOOK } });
    await service.patch("alice", "dingtalk", { enabled: true });

    const fake = createFakeAdapter();
    const dispatcher = new NotifyDispatcher({ db, config, service, adapterOf: () => fake });
    await dispatcher.dispatch("alice", notification("n1"));
    await settle();

    assert.deepEqual(await db.list<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND), []);
    assert.equal(fake.sent.length, 0);
  } finally {
    await db.close();
  }
});

test("连接关闭后靠 defaultTarget 拦截，不再产生新的投递", async () => {
  const db = await createStore();
  try {
    const config = makeConfig();
    const service = new NotifyService({ db, config, resolveHost });
    await service.upsert("alice", "dingtalk", { credentials: { webhook: DINGTALK_WEBHOOK } });
    await service.patch("alice", "dingtalk", { enabled: true });

    const fake = createFakeAdapter();
    const dispatcher = new NotifyDispatcher({ db, config, service, adapterOf: () => fake });
    await dispatcher.dispatch("alice", notification("n1"));
    await waitFor(() => fake.sent.length === 1);
    assert.equal(fake.sent.length, 1);

    // 关闭后 defaultTarget 返回 null，n2 不进队列。
    await service.patch("alice", "dingtalk", { enabled: false });
    await dispatcher.dispatch("alice", notification("n2"));
    await settle();
    assert.equal(fake.sent.length, 1);
    assert.equal((await db.list<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND)).length, 1);
  } finally {
    await db.close();
  }
});

test("可重试失败回到 pending 并退避，重试后成功", async () => {
  const db = await createStore();
  try {
    const config = makeConfig();
    const service = new NotifyService({ db, config, resolveHost });
    await service.upsert("alice", "dingtalk", { credentials: { webhook: DINGTALK_WEBHOOK } });
    await service.patch("alice", "dingtalk", { enabled: true });

    const fake = createFakeAdapter({ failTimes: 1, retryable: true, error: "限流" });
    const dispatcher = new NotifyDispatcher({ db, config, service, adapterOf: () => fake });

    await dispatcher.dispatch("alice", notification("n1"));
    await waitFor(async () => {
      const rows = await db.list<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND);
      return rows[0]?.attemptCount === 1 && rows[0]?.status === "pending";
    });

    const first = (await db.list<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND))[0];
    assert.ok(first);
    assert.equal(first.status, "pending");
    assert.equal(first.attemptCount, 1);
    assert.ok(first.nextAttemptAt);

    // 把退避时间调到过去，再跑一次 tick 让它重投。
    await db.put("alice", NOTIFY_OUTBOX_KIND, {
      ...first,
      nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
    });
    await dispatcher.tick();
    await waitFor(async () => {
      const rows = await db.list<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND);
      return rows[0]?.status === "sent";
    });

    const finalRow = (await db.list<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND))[0];
    assert.ok(finalRow);
    assert.equal(finalRow.status, "sent");
    assert.equal(fake.sent.length, 1);
  } finally {
    await db.close();
  }
});

test("启动结算：残留 delivering 标为 outcome_unknown，不自动补发", async () => {
  const db = await createStore();
  try {
    const config = makeConfig();
    const service = new NotifyService({ db, config, resolveHost });
    const fake = createFakeAdapter();
    const dispatcher = new NotifyDispatcher({ db, config, service, adapterOf: () => fake });

    await db.put<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND, {
      id: "stuck",
      notificationId: "n1",
      connectionId: "dingtalk",
      kind: "notification",
      status: "delivering",
      attemptCount: 1,
      maxAttempts: 3,
      title: "标题",
      body: "正文",
      createdAt: new Date().toISOString(),
    });

    await dispatcher.settleInterrupted();

    const row = (await db.list<NotifyOutbox>("alice", NOTIFY_OUTBOX_KIND))[0];
    assert.ok(row);
    assert.equal(row.status, "outcome_unknown");
    assert.equal(fake.sent.length, 0);

    // 结算后不会被 tick 重新拾取（只拾取 pending）。
    await dispatcher.tick();
    assert.equal(fake.sent.length, 0);
  } finally {
    await db.close();
  }
});

test("钉钉适配器：加签参数与请求体格式", async () => {
  let seenUrl = "";
  let seenBody = "";
  const fetchImpl = async (url: string, init: { body: string }) => {
    seenUrl = url;
    seenBody = init.body;
    return { status: 200, text: async () => JSON.stringify({ errcode: 0, errmsg: "ok" }) };
  };

  const outcome = await adapterFor("dingtalk").send(
    { platform: "dingtalk", credentials: { webhook: DINGTALK_WEBHOOK, secret: "SEC" } },
    { title: "标题", body: "正文" },
    fetchImpl as never,
  );
  assert.equal(outcome.ok, true);

  const parsed = new URL(seenUrl);
  const timestamp = parsed.searchParams.get("timestamp");
  assert.ok(timestamp);
  const expected = createHmac("sha256", "SEC").update(`${timestamp}\nSEC`, "utf8").digest("base64");
  assert.equal(parsed.searchParams.get("sign"), expected);

  const payload = JSON.parse(seenBody) as { msgtype: string; text: { content: string } };
  assert.equal(payload.msgtype, "text");
  assert.equal(payload.text.content, "标题\n正文");
});

test("飞书适配器：签名放进请求体，格式正确", async () => {
  let seenBody = "";
  const fetchImpl = async (_url: string, init: { body: string }) => {
    seenBody = init.body;
    return { status: 200, text: async () => JSON.stringify({ code: 0, msg: "ok" }) };
  };

  const outcome = await adapterFor("feishu").send(
    { platform: "feishu", credentials: { webhook: FEISHU_WEBHOOK, secret: "SEC" } },
    { title: "标题", body: "正文" },
    fetchImpl as never,
  );
  assert.equal(outcome.ok, true);

  const payload = JSON.parse(seenBody) as {
    msg_type: string;
    content: { text: string };
    timestamp: string;
    sign: string;
  };
  assert.equal(payload.msg_type, "text");
  assert.equal(payload.content.text, "标题\n正文");
  const expected = createHmac("sha256", `${payload.timestamp}\nSEC`).update("").digest("base64");
  assert.equal(payload.sign, expected);
});

test("企业微信适配器：请求体与钉钉同构，但地址原样不加签", async () => {
  let seenUrl = "";
  let seenBody = "";
  const fetchImpl = async (url: string, init: { body: string }) => {
    seenUrl = url;
    seenBody = init.body;
    return { status: 200, text: async () => JSON.stringify({ errcode: 0, errmsg: "ok" }) };
  };

  const outcome = await adapterFor("wecom").send(
    { platform: "wecom", credentials: { webhook: WECOM_WEBHOOK } },
    { title: "标题", body: "正文" },
    fetchImpl as never,
  );
  assert.equal(outcome.ok, true);
  // 企业微信 webhook 自带 key，不加签：地址原样、不带 timestamp/sign。
  assert.equal(seenUrl, WECOM_WEBHOOK);
  const payload = JSON.parse(seenBody) as { msgtype: string; text: { content: string } };
  assert.equal(payload.msgtype, "text");
  assert.equal(payload.text.content, "标题\n正文");
});

test("企业微信 SSRF：非官方域名被拦下", async () => {
  await withStore(async (_db, service) => {
    await assert.rejects(
      () =>
        service.upsert("alice", "wecom", {
          credentials: { webhook: "https://evil.example.com/cgi-bin/webhook/send?key=abc" },
        }),
      (error: unknown) => error instanceof AppError,
    );
  });
});

test("Telegram 适配器：地址拼 bot token，请求体带 chat_id", async () => {
  let seenUrl = "";
  let seenBody = "";
  const fetchImpl = async (url: string, init: { body: string }) => {
    seenUrl = url;
    seenBody = init.body;
    return { status: 200, text: async () => JSON.stringify({ ok: true, result: {} }) };
  };

  const outcome = await adapterFor("telegram").send(
    { platform: "telegram", credentials: { botToken: "123:ABC", chatId: "-100123" } },
    { title: "标题", body: "正文" },
    fetchImpl as never,
  );
  assert.equal(outcome.ok, true);
  assert.equal(seenUrl, "https://api.telegram.org/bot123:ABC/sendMessage");
  const payload = JSON.parse(seenBody) as {
    chat_id: string;
    text: string;
    disable_web_page_preview: boolean;
  };
  assert.equal(payload.chat_id, "-100123");
  assert.equal(payload.text, "标题\n正文");
  assert.equal(payload.disable_web_page_preview, true);
});

test("Telegram 适配器：ok=false 判为配置错误不可重试", async () => {
  const fetchImpl = async () => ({
    status: 400,
    text: async () => JSON.stringify({ ok: false, description: "chat not found" }),
  });
  const outcome = await adapterFor("telegram").send(
    { platform: "telegram", credentials: { botToken: "123:ABC", chatId: "-1" } },
    { title: "标题", body: "正文" },
    fetchImpl as never,
  );
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false && outcome.retryable, false);
});

test("飞书应用适配器：先取 tenant_access_token，再按接收目标发消息", async () => {
  const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
  const fetchImpl = async (
    url: string,
    init: { body: string; headers: Record<string, string> },
  ) => {
    calls.push({ url, body: init.body, headers: init.headers });
    if (url.includes("tenant_access_token")) {
      return {
        status: 200,
        text: async () => JSON.stringify({ code: 0, tenant_access_token: "t-123" }),
      };
    }
    return { status: 200, text: async () => JSON.stringify({ code: 0, msg: "ok" }) };
  };

  const outcome = await adapterFor("feishu-app").send(
    {
      platform: "feishu-app",
      credentials: {
        appId: "cli_a",
        appSecret: "sec",
        receiveId: "oc_1",
        receiveIdType: "chat_id",
      },
    },
    { title: "标题", body: "正文" },
    fetchImpl as never,
  );
  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 2);

  // 第一步取 token：不带 Authorization，body 是 app 凭据。
  assert.match(calls[0]?.url ?? "", /tenant_access_token/);
  assert.equal(calls[0]?.headers.authorization, undefined);
  const tokenBody = JSON.parse(calls[0]?.body ?? "{}") as { app_id: string; app_secret: string };
  assert.equal(tokenBody.app_id, "cli_a");
  assert.equal(tokenBody.app_secret, "sec");

  // 第二步发消息：带 Bearer token，receive_id_type 进查询串。
  assert.match(calls[1]?.url ?? "", /receive_id_type=chat_id/);
  assert.equal(calls[1]?.headers.authorization, "Bearer t-123");
  const sendBody = JSON.parse(calls[1]?.body ?? "{}") as {
    receive_id: string;
    msg_type: string;
    content: string;
  };
  assert.equal(sendBody.receive_id, "oc_1");
  assert.equal(sendBody.msg_type, "text");
  assert.equal((JSON.parse(sendBody.content) as { text: string }).text, "标题\n正文");
});
