/**
 * 积分与会员体系（积分账户 / 积分流水 / 套餐订阅 / 订单 / 支付回调）的回归测试。
 *
 * 覆盖方案里要求验证的关键点：换算取整、注册赠送幂等、消耗分桶顺序与透支、
 * 支付回调幂等发放与分桶归属、按配置装配支付渠道，以及支付宝 / 微信的
 * 建单凭据、回调验签、金额与渠道校验、微信回调时间戳 5 分钟窗口。
 *
 * 支付渠道的密钥在本测试内用 `node:crypto` 现场生成，不依赖任何外部环境变量。
 */
import assert from "node:assert/strict";
import { createCipheriv, createSign, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { Hono } from "hono";
import type { Config } from "../apps/server/src/config.ts";
import {
  BillingService,
  CreditsService,
  findPlan,
  findTopup,
  type Order,
  PLANS,
  SIGNUP_BONUS_CREDITS,
  TOPUPS,
  tokensToCredits,
} from "../apps/server/src/credits.ts";
import { createStore } from "../apps/server/src/db.ts";
import {
  AlipayProvider,
  createPaymentProviders,
  paymentNotifyRoutes,
  WechatProvider,
} from "../apps/server/src/payments.ts";

/** 生成一对 RSA 密钥（PEM），用于签名与验签。 */
function rsaKeyPair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

const platformKeys = rsaKeyPair();
const merchantKeys = rsaKeyPair();

/** 支付宝验签内容：除 sign/sign_type 外全部参数按 key 升序拼接。 */
function alipayCanonical(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((key) => key !== "sign" && key !== "sign_type" && params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
}

/** 构造一段带合法签名的支付宝异步回调报文。 */
function alipayNotifyBody(params: Record<string, string>): string {
  const sign = createSign("RSA-SHA256")
    .update(alipayCanonical(params), "utf8")
    .sign(platformKeys.privateKey, "base64");
  const all: Record<string, string> = { ...params, sign };
  return new URLSearchParams(
    Object.keys(all)
      .sort()
      .map((key) => [key, all[key]] as [string, string]),
  ).toString();
}

/** APIv3 回调报文加密：AES-256-GCM，密文尾部追加 16 字节认证标签。 */
function encryptResource(plaintext: string, apiV3Key: string, nonce: string, aad: string): string {
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(apiV3Key, "utf8"),
    Buffer.from(nonce, "utf8"),
  );
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([body, cipher.getAuthTag()]).toString("base64");
}

const API_V3_KEY = "0123456789abcdef0123456789abcdef"; // 恰好 32 字节
const WECHAT_NONCE = "abcdef123456";

/** 构造一段带合法签名与密文 envelope 的微信回调。 */
function wechatNotify(tsOffsetSec = 0): {
  body: string;
  headers: Record<string, string>;
} {
  const payload = JSON.stringify({
    out_trade_no: "lw-test",
    trade_state: "SUCCESS",
    amount: { total: 1000 },
  });
  const ciphertext = encryptResource(payload, API_V3_KEY, WECHAT_NONCE, "transaction");
  const body = JSON.stringify({
    resource: { ciphertext, nonce: WECHAT_NONCE, associated_data: "transaction" },
  });
  const timestamp = Math.floor(Date.now() / 1000 + tsOffsetSec).toString();
  const nonce = "nonce-abc";
  const signature = createSign("RSA-SHA256")
    .update(`${timestamp}\n${nonce}\n${body}\n`, "utf8")
    .sign(platformKeys.privateKey, "base64");
  return {
    body,
    headers: {
      "wechatpay-timestamp": timestamp,
      "wechatpay-nonce": nonce,
      "wechatpay-signature": signature,
    },
  };
}

const emptyConfig = {
  encryptionKey: "x",
  publicUrl: "https://lingwu.example.com",
  webUrl: "https://lingwu.example.com",
} as Config;

test("tokensToCredits：向上取整，2,000 tokens = 1 积分", () => {
  assert.equal(tokensToCredits(0), 0);
  assert.equal(tokensToCredits(-10), 0);
  assert.equal(tokensToCredits(1), 1);
  assert.equal(tokensToCredits(1_999), 1);
  assert.equal(tokensToCredits(2_000), 1);
  assert.equal(tokensToCredits(2_001), 2);
  assert.equal(tokensToCredits(5_000), 3);
});

test("ensureAccount：首次访问发放注册赠送，重复调用幂等", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const first = await credits.summary("alice");
    assert.equal(first.balance, SIGNUP_BONUS_CREDITS);
    assert.equal(first.buckets.free, SIGNUP_BONUS_CREDITS);
    assert.equal(first.buckets.plan, 0);
    assert.equal(first.buckets.bonus, 0);
    assert.equal(first.planId, "free");
    assert.ok(first.freeExpiresAt, "免费积分应有有效期");

    // 再次读取不应重复赠送。
    const second = await credits.summary("alice");
    assert.equal(second.balance, SIGNUP_BONUS_CREDITS);

    const ledger = await credits.listLedger("alice");
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0]?.type, "signup");
    assert.equal(ledger[0]?.amount, SIGNUP_BONUS_CREDITS);

    // 另一账号独立建档，互不影响。
    assert.equal((await credits.summary("bob")).balance, SIGNUP_BONUS_CREDITS);
  } finally {
    await db.close();
  }
});

test("ensureAccount：并发首次访问只发放一次注册赠送", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const accounts = await Promise.all(
      Array.from({ length: 8 }, () => credits.ensureAccount("carol")),
    );
    for (const account of accounts) assert.equal(account.balance, SIGNUP_BONUS_CREDITS);
    // 无论并发多少路，最终只有一条账户记录、一条注册流水。
    const ledger = await credits.listLedger("carol");
    assert.equal(ledger.filter((entry) => entry.type === "signup").length, 1);
    assert.equal((await credits.summary("carol")).balance, SIGNUP_BONUS_CREDITS);
  } finally {
    await db.close();
  }
});

test("consume：按「套餐 → 免费 → 加量包」顺序扣减", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    // 初始免费桶 1,000；再给套餐桶 5、加量包桶 3。
    await credits.grant("alice", {
      type: "plan_grant",
      bucket: "plan",
      amount: 5,
      description: "plan",
    });
    await credits.grant("alice", {
      type: "topup",
      bucket: "bonus",
      amount: 3,
      description: "topup",
    });

    // 消耗 6 积分（12,000 tokens）：套餐桶 5 全扣，剩余 1 从免费桶扣。
    const { charged } = await credits.consume("alice", { tokens: 12_000, model: "builtin" });
    assert.equal(charged, 6);
    const after = await credits.summary("alice");
    assert.equal(after.buckets.plan, 0);
    assert.equal(after.buckets.free, 999);
    assert.equal(after.buckets.bonus, 3);
    assert.equal(after.balance, 1_002);

    // 消耗流水为负，且记录 token 数与模型。
    const consumed = (await credits.listLedger("alice")).find((entry) => entry.type === "consume");
    assert.equal(consumed?.amount, -6);
    assert.equal(consumed?.tokens, 12_000);
    assert.equal(consumed?.model, "builtin");
  } finally {
    await db.close();
  }
});

test("consume：余额不足时透支为负，如实记账", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    // 免费桶 1,000，直接消耗 1,500 积分（3,000,000 tokens）。
    const { charged } = await credits.consume("alice", { tokens: 3_000_000 });
    assert.equal(charged, 1_500);
    const after = await credits.summary("alice");
    assert.equal(after.buckets.free, 0);
    assert.equal(after.buckets.plan, -500);
    assert.equal(after.balance, -500);
  } finally {
    await db.close();
  }
});

test("consume：0 token 不记流水、不改余额", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const { charged } = await credits.consume("alice", { tokens: 0 });
    assert.equal(charged, 0);
    const entries = (await credits.listLedger("alice")).filter((e) => e.type === "consume");
    assert.equal(entries.length, 0);
  } finally {
    await db.close();
  }
});

test("markPaid（套餐）：幂等发放，plan 桶入账并写入订阅", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const billing = new BillingService(db);
    const order = await billing.createOrder("alice", { itemId: "pro", channel: "alipay" });
    assert.equal(order.itemKind, "plan");
    assert.equal(order.status, "pending");

    const first = await billing.markPaid("alice", order, credits);
    assert.equal(first.changed, true);
    const pro = findPlan("pro");
    assert.ok(pro);
    const after = await credits.summary("alice");
    assert.equal(after.buckets.plan, pro?.periodCredits);
    assert.equal(after.planId, "pro");
    assert.ok(after.planExpiresAt);

    const subscription = await billing.getSubscription("alice");
    assert.equal(subscription.planId, "pro");
    assert.equal(subscription.status, "active");

    // 重复回调：按真实回调路径，用库中最新订单（已 paid）再调一次，不应重复发放。
    const latest = await billing.findOrderByTradeNo(order.outTradeNo);
    assert.ok(latest);
    const second = await billing.markPaid("alice", latest, credits);
    assert.equal(second.changed, false);
    assert.equal((await credits.summary("alice")).buckets.plan, pro?.periodCredits);
  } finally {
    await db.close();
  }
});

test("markPaid（加量包）：入账到 bonus 桶，不改订阅", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const billing = new BillingService(db);
    const order = await billing.createOrder("alice", { itemId: "topup-1k", channel: "wechat" });
    assert.equal(order.itemKind, "topup");

    await billing.markPaid("alice", order, credits);
    const topup = findTopup("topup-1k");
    const after = await credits.summary("alice");
    assert.equal(after.buckets.bonus, topup?.credits);
    assert.equal(after.planId, "free");
    assert.equal((await billing.getSubscription("alice")).planId, "free");
  } finally {
    await db.close();
  }
});

test("订单：商户订单号即主键，可跨 owner 反查；年付取年价", async () => {
  const db = await createStore();
  try {
    const billing = new BillingService(db);
    const monthly = await billing.createOrder("alice", { itemId: "pro", channel: "alipay" });
    const yearly = await billing.createOrder("alice", {
      itemId: "pro",
      channel: "alipay",
      yearly: true,
    });
    const pro = findPlan("pro");
    assert.equal(monthly.amountFen, pro?.priceFen);
    assert.equal(yearly.amountFen, pro?.yearlyPriceFen);
    assert.equal(yearly.yearly, true);

    const found = await billing.findOrderByTradeNo(monthly.outTradeNo);
    assert.equal(found?.id, monthly.outTradeNo);
    assert.equal(found?.user_id, "alice");
  } finally {
    await db.close();
  }
});

test("PLANS / TOPUPS：档位自洽（自由档免费、付费档含额度）", () => {
  assert.deepEqual(
    PLANS.map((plan) => plan.id),
    ["free", "pro", "max"],
  );
  const free = findPlan("free");
  assert.equal(free?.priceFen, 0);
  assert.equal(free?.periodCredits, 0);
  for (const plan of PLANS) {
    if (plan.id === "free") continue;
    assert.ok(plan.priceFen > 0, `${plan.id} 应有价格`);
    assert.ok(plan.yearlyPriceFen > 0, `${plan.id} 应支持年付`);
    assert.ok(plan.periodCredits > 0, `${plan.id} 应有赠送额度`);
    // 年付应比 12 个月月付便宜。
    assert.ok(plan.yearlyPriceFen < plan.priceFen * 12, `${plan.id} 年付应更优惠`);
  }
  for (const topup of TOPUPS) {
    assert.ok(topup.priceFen > 0 && topup.credits > 0);
  }
  assert.equal(findPlan("nope"), undefined);
  assert.equal(findTopup("nope"), undefined);
});

test("createPaymentProviders：按配置成组装配，缺一不装", () => {
  assert.equal(createPaymentProviders(emptyConfig).size, 0);

  const alipayOnly = createPaymentProviders({
    ...emptyConfig,
    alipayAppId: "app",
    alipayPrivateKey: merchantKeys.privateKey,
    alipayPublicKey: platformKeys.publicKey,
  } as Config);
  assert.deepEqual([...alipayOnly.keys()], ["alipay"]);

  const wechatOnly = createPaymentProviders({
    ...emptyConfig,
    wechatPayMchId: "mch",
    wechatPaySerialNo: "serial",
    wechatPayPrivateKey: merchantKeys.privateKey,
    wechatPayApiV3Key: API_V3_KEY,
    wechatPayPlatformPublicKey: platformKeys.publicKey,
  } as Config);
  assert.deepEqual([...wechatOnly.keys()], ["wechat"]);
});

function sampleOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "lw1",
    user_id: "alice",
    itemId: "pro",
    itemKind: "plan",
    yearly: false,
    amountFen: 3_900,
    currency: "CNY",
    status: "pending",
    channel: "alipay",
    outTradeNo: "lw1",
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

test("AlipayProvider：建单返回跳转 URL，回调校验签名、状态与金额", async () => {
  const provider = new AlipayProvider({
    appId: "2021000000000000",
    privateKey: merchantKeys.privateKey,
    publicKey: platformKeys.publicKey,
    notifyUrl: "https://lingwu.example.com/api/billing/alipay/notify",
  });

  const ticket = await provider.createPayment(sampleOrder());
  assert.equal(ticket.channel, "alipay");
  assert.equal(ticket.mode, "url");
  assert.ok(ticket.value.startsWith("https://openapi.alipay.com/gateway.do?"));
  assert.ok(ticket.value.includes("sign="));
  // 金额以「元」为单位，两位小数。
  assert.ok(decodeURIComponent(ticket.value).includes("39.00"));

  const okBody = alipayNotifyBody({
    out_trade_no: "lw1",
    trade_status: "TRADE_SUCCESS",
    total_amount: "39.00",
  });
  const ok = await provider.parseNotify({ body: okBody, headers: {} });
  assert.deepEqual(ok, { ok: true, outTradeNo: "lw1", amountFen: 3_900 });

  // 签名被篡改 → 验签失败。
  const tampered = await provider.parseNotify({
    body: `${okBody}&total_amount=0.01`,
    headers: {},
  });
  assert.equal(tampered.ok, false);

  // 交易未成功 → 不通过。
  const notSuccess = await provider.parseNotify({
    body: alipayNotifyBody({
      out_trade_no: "lw1",
      trade_status: "WAIT_BUYER_PAY",
      total_amount: "39.00",
    }),
    headers: {},
  });
  assert.equal(notSuccess.ok, false);

  // 无 sign → 直接拒绝。
  assert.equal((await provider.parseNotify({ body: "out_trade_no=lw1", headers: {} })).ok, false);
});

test("WechatProvider：建单返回二维码内容，回调校验签名与时间戳窗口", async () => {
  let seenAuth = "";
  const provider = new WechatProvider({
    mchId: "1900000001",
    serialNo: "SERIAL",
    privateKey: merchantKeys.privateKey,
    apiV3Key: API_V3_KEY,
    platformPublicKey: platformKeys.publicKey,
    notifyUrl: "https://lingwu.example.com/api/billing/wechat/notify",
    appId: "wx123",
    fetchImpl: (async (_url: string, init: { headers: Record<string, string> }) => {
      seenAuth = init.headers.Authorization ?? "";
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code_url: "weixin://wxpay/bizpayurl?pr=abc" }),
      };
    }) as never,
  });

  const ticket = await provider.createPayment(sampleOrder({ channel: "wechat" }));
  assert.equal(ticket.channel, "wechat");
  assert.equal(ticket.mode, "qrcode");
  assert.equal(ticket.value, "weixin://wxpay/bizpayurl?pr=abc");
  assert.ok(seenAuth.startsWith("WECHATPAY2-SHA256-RSA2048 "));

  const fresh = wechatNotify();
  assert.deepEqual(await provider.parseNotify(fresh), {
    ok: true,
    outTradeNo: "lw-test",
    amountFen: 1_000,
  });

  // 时间戳偏差超过 5 分钟 → 视为重放，拒绝。
  assert.equal((await provider.parseNotify(wechatNotify(-400))).ok, false);
  // 缺授权头 → 拒绝。
  assert.equal((await provider.parseNotify({ body: fresh.body, headers: {} })).ok, false);
});

test("支付回调路由：验签后幂等发放权益，金额/渠道不符则忽略", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const billing = new BillingService(db);
    const providers = new Map<"alipay" | "wechat", AlipayProvider | WechatProvider>();
    providers.set(
      "alipay",
      new AlipayProvider({
        appId: "app",
        privateKey: merchantKeys.privateKey,
        publicKey: platformKeys.publicKey,
        notifyUrl: "https://lingwu.example.com/api/billing/alipay/notify",
      }),
    );
    const app = new Hono<{ Variables: { owner: string } }>();
    paymentNotifyRoutes(app, { providers: providers as never, billing, credits });

    const order = await billing.createOrder("alice", { itemId: "pro", channel: "alipay" });
    const pro = findPlan("pro");

    // 金额不符的回调：忽略，订单保持 pending。
    const wrongAmount = alipayNotifyBody({
      out_trade_no: order.outTradeNo,
      trade_status: "TRADE_SUCCESS",
      total_amount: "0.01",
    });
    await app.request("/api/billing/alipay/notify", { method: "POST", body: wrongAmount });
    assert.equal((await billing.findOrderByTradeNo(order.outTradeNo))?.status, "pending");

    // 正确金额的回调：置为 paid 并发放套餐积分。
    const correct = alipayNotifyBody({
      out_trade_no: order.outTradeNo,
      trade_status: "TRADE_SUCCESS",
      total_amount: (order.amountFen / 100).toFixed(2),
    });
    const response = await app.request("/api/billing/alipay/notify", {
      method: "POST",
      body: correct,
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "success");
    assert.equal((await billing.findOrderByTradeNo(order.outTradeNo))?.status, "paid");
    assert.equal((await credits.summary("alice")).buckets.plan, pro?.periodCredits);

    // 二次回调幂等：额度不再翻倍。
    await app.request("/api/billing/alipay/notify", { method: "POST", body: correct });
    assert.equal((await credits.summary("alice")).buckets.plan, pro?.periodCredits);
  } finally {
    await db.close();
  }
});

test("支付回调路由：渠道未装配时返回 503", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const billing = new BillingService(db);
    const app = new Hono<{ Variables: { owner: string } }>();
    paymentNotifyRoutes(app, {
      providers: new Map(),
      billing,
      credits,
    });
    const alipay = await app.request("/api/billing/alipay/notify", { method: "POST", body: "" });
    assert.equal(alipay.status, 503);
    const wechat = await app.request("/api/billing/wechat/notify", { method: "POST", body: "" });
    assert.equal(wechat.status, 503);
  } finally {
    await db.close();
  }
});

test("本地测试通道：PAYMENT_TEST_MODE 下建单 → 测试页 → 回调发货，且幂等", async () => {
  // 测试模式无需任何商户凭据，两个渠道都用模拟实现。
  const providers = createPaymentProviders({
    ...emptyConfig,
    paymentTestMode: true,
  } as Config);
  assert.deepEqual([...providers.keys()].sort(), ["alipay", "wechat"]);

  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const billing = new BillingService(db);
    const app = new Hono<{ Variables: { owner: string } }>();
    paymentNotifyRoutes(app, { providers, billing, credits, testMode: true });

    const order = await billing.createOrder("alice", { itemId: "pro", channel: "alipay" });
    const pro = findPlan("pro");

    // 建单返回指向本机测试收款页的地址。
    const ticket = await providers.get("alipay")?.createPayment(order);
    assert.equal(ticket?.mode, "url");
    assert.ok(ticket?.value.includes(`/api/billing/test/pay?outTradeNo=${order.outTradeNo}`));

    // 测试收款页：订单存在返回 HTML，订单不存在返回 404。
    const page = await app.request(
      `/api/billing/test/pay?outTradeNo=${encodeURIComponent(order.outTradeNo)}`,
    );
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes(order.outTradeNo));
    const missing = await app.request("/api/billing/test/pay?outTradeNo=nope");
    assert.equal(missing.status, 404);

    // 模拟渠道回调：走真实结算逻辑，置为 paid 并发放套餐积分。
    const notify = await app.request("/api/billing/test/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ outTradeNo: order.outTradeNo }),
    });
    assert.equal(notify.status, 200);
    assert.deepEqual(await notify.json(), { ok: true });
    assert.equal((await billing.findOrderByTradeNo(order.outTradeNo))?.status, "paid");
    assert.equal((await credits.summary("alice")).buckets.plan, pro?.periodCredits);

    // 重复回调幂等：额度不再翻倍。
    await app.request("/api/billing/test/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ outTradeNo: order.outTradeNo }),
    });
    assert.equal((await credits.summary("alice")).buckets.plan, pro?.periodCredits);

    // 非测试模式不注册测试路由（返回 404）。
    const plainApp = new Hono<{ Variables: { owner: string } }>();
    paymentNotifyRoutes(plainApp, { providers, billing, credits });
    const blocked = await plainApp.request("/api/billing/test/notify", {
      method: "POST",
      body: JSON.stringify({ outTradeNo: order.outTradeNo }),
    });
    assert.equal(blocked.status, 404);
  } finally {
    await db.close();
  }
});
