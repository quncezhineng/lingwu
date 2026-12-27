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
  CREDIT_ACCOUNT_KIND,
  CREDIT_LEDGER_KIND,
  CreditsService,
  creditMultiplierFor,
  findPlan,
  findTopup,
  INVITE_BONUS_DAYS,
  MODEL_CREDIT_MULTIPLIER,
  type Order,
  PLANS,
  SIGNUP_BONUS_CREDITS,
  SIGNUP_BONUS_DAYS,
  TOPUP_DAYS,
  TOPUPS,
  tokensToCredits,
  YEARLY_DISCOUNT,
} from "../apps/server/src/credits.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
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

/** 距某个 ISO 时间的天数（四舍五入到整日），用于校验各来源的到期口径。 */
function daysUntil(iso?: string): number {
  assert.ok(iso, "应有到期时间");
  return Math.round((Date.parse(iso) - Date.now()) / (24 * 60 * 60 * 1000));
}

test("tokensToCredits：向上取整，2,000 tokens = 1 积分", () => {
  assert.equal(tokensToCredits(0), 0);
  assert.equal(tokensToCredits(-10), 0);
  assert.equal(tokensToCredits(1), 1);
  assert.equal(tokensToCredits(1_999), 1);
  assert.equal(tokensToCredits(2_000), 1);
  assert.equal(tokensToCredits(2_001), 2);
  assert.equal(tokensToCredits(5_000), 3);
});

test("tokensToCredits：按模型系数放大扣分（V4-Pro 2.5×）", () => {
  // 基准 2,000 tokens = 1 积分；系数 2.5 时 1 积分 ≈ 800 tokens（同为 token 扣分 ×2.5）。
  assert.equal(tokensToCredits(2_000, 2.5), 3);
  assert.equal(tokensToCredits(5_000, 2.5), 7);
  assert.equal(tokensToCredits(5_000, 1), 3);
  assert.equal(tokensToCredits(800, 2.5), 1);
  // 0 / 负数仍为 0，不受系数影响。
  assert.equal(tokensToCredits(0, 2.5), 0);
});

test("creditMultiplierFor：按模型短名匹配，未知 / 缺省一律 1×", () => {
  assert.equal(creditMultiplierFor("deepseek/deepseek-v4-pro"), 2.5);
  assert.equal(creditMultiplierFor("deepseek-v4-pro"), 2.5);
  assert.equal(creditMultiplierFor("deepseek/deepseek-flash"), 1);
  assert.equal(creditMultiplierFor("custom/my-model"), 1);
  assert.equal(creditMultiplierFor(undefined), 1);
  // 目录里的系数均为正数。
  for (const value of Object.values(MODEL_CREDIT_MULTIPLIER)) assert.ok(value > 0);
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

test("发放批次：各来源带对应有效期（注册 90 / 邀请 180 / 加量包 365）", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const signup = await credits.ensureAccount("alice");
    const signupLot = signup.lots?.find((lot) => lot.source === "signup");
    assert.equal(daysUntil(signupLot?.expiresAt), SIGNUP_BONUS_DAYS);
    assert.equal(signupLot?.remaining, SIGNUP_BONUS_CREDITS);

    await credits.grant("alice", {
      type: "invite",
      bucket: "free",
      amount: 500,
      description: "invite",
    });
    const inviteLot = (await credits.summary("alice")).lots?.find((lot) => lot.source === "invite");
    assert.equal(daysUntil(inviteLot?.expiresAt), INVITE_BONUS_DAYS);

    await credits.grant("alice", {
      type: "topup",
      bucket: "bonus",
      amount: 1_000,
      description: "topup",
    });
    const topupLot = (await credits.summary("alice")).lots?.find((lot) => lot.source === "topup");
    assert.equal(daysUntil(topupLot?.expiresAt), TOPUP_DAYS);

    // 展示用派生字段：各分桶「最近将到期」应暴露给前端。
    const derived = await credits.summary("alice");
    assert.ok(derived.freeExpiresAt, "免费桶应有展示用到期时间");
    assert.ok(derived.bonusExpiresAt, "加量包桶应有展示用到期时间");
    assert.equal(daysUntil(derived.bonusExpiresAt), TOPUP_DAYS);
  } finally {
    await db.close();
  }
});

test("存量账户：免费桶按流水还原为注册礼 / 邀请奖各自独立批次", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const now = Date.now();
    // 旧版账户：无 `lots`、免费桶一个笼统的到期时间（5 年）。
    await db.put("legacy", CREDIT_ACCOUNT_KIND, {
      id: "default",
      user_id: "legacy",
      balance: 2_000,
      buckets: { plan: 0, free: 2_000, bonus: 0 },
      planId: "free",
      freeExpiresAt: new Date(now + 365 * 5 * 24 * 60 * 60 * 1000).toISOString(),
      rev: 1,
      updatedAt: new Date(now).toISOString(),
    });
    // 只有流水记录了「注册礼 + 两笔邀请奖」的来源与发放时间。
    const ledgers = [
      { id: "l1", type: "signup", amount: 1_000, days: 10 },
      { id: "l2", type: "invite", amount: 500, days: 5 },
      { id: "l3", type: "invite", amount: 500, days: 2 },
    ] as const;
    for (const entry of ledgers) {
      await db.put("legacy", CREDIT_LEDGER_KIND, {
        id: entry.id,
        user_id: "legacy",
        type: entry.type,
        amount: entry.amount,
        bucket: "free",
        description: entry.type === "invite" ? "Invite reward" : "Sign-up bonus",
        createdAt: new Date(now - entry.days * 24 * 60 * 60 * 1000).toISOString(),
      });
    }

    const account = await credits.summary("legacy");
    const lots = account.lots ?? [];
    const signup = lots.filter((lot) => lot.source === "signup");
    const invite = lots.filter((lot) => lot.source === "invite");
    assert.equal(signup.length, 1, "注册礼应独立成一条批次");
    assert.equal(signup[0]?.remaining, 1_000);
    assert.equal(invite.length, 2, "两笔邀请奖应各自成一条批次");
    assert.equal(
      invite.reduce((sum, lot) => sum + lot.remaining, 0),
      1_000,
    );
    // 到期时间按各自发放时间起算：注册 90 天、邀请 180 天。
    assert.equal(daysUntil(signup[0]?.expiresAt), 80);
    assert.equal(Math.max(...invite.map((lot) => daysUntil(lot.expiresAt))), 178);
    assert.equal(account.buckets.free, 2_000);
    // 幂等：再次读取不应重复还原（已落库）。
    assert.equal((await credits.summary("legacy")).lots?.length, 3);
  } finally {
    await db.close();
  }
});

test("存量账户：还原时按「先扣早到期」把已消耗量从注册礼扣起", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const now = Date.now();
    // 免费桶只剩 1,200（累计发放 1,500 → 已消耗 300）。
    await db.put("legacy", CREDIT_ACCOUNT_KIND, {
      id: "default",
      user_id: "legacy",
      balance: 1_200,
      buckets: { plan: 0, free: 1_200, bonus: 0 },
      planId: "free",
      freeExpiresAt: new Date(now + 365 * 5 * 24 * 60 * 60 * 1000).toISOString(),
      rev: 1,
      updatedAt: new Date(now).toISOString(),
    });
    await db.put("legacy", CREDIT_LEDGER_KIND, {
      id: "l1",
      user_id: "legacy",
      type: "signup",
      amount: 1_000,
      bucket: "free",
      description: "Sign-up bonus",
      createdAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await db.put("legacy", CREDIT_LEDGER_KIND, {
      id: "l2",
      user_id: "legacy",
      type: "invite",
      amount: 500,
      bucket: "free",
      description: "Invite reward",
      createdAt: new Date(now - 5 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const lots = (await credits.summary("legacy")).lots ?? [];
    // 注册礼先到期，300 的消耗全部从它身上扣；邀请奖原封不动。
    assert.equal(lots.find((lot) => lot.source === "signup")?.remaining, 700);
    assert.equal(lots.find((lot) => lot.source === "invite")?.remaining, 500);
  } finally {
    await db.close();
  }
});

test("到期清扫：过期批次清零并记 expire 流水，重复读取不再记账", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const account = await credits.ensureAccount("alice");
    // 手动把注册礼批次改为「已过期」，同步展示字段后触发惰性清扫。
    const past = new Date(Date.now() - 1_000).toISOString();
    await db.put("alice", CREDIT_ACCOUNT_KIND, {
      ...account,
      lots: (account.lots ?? []).map((lot) => ({ ...lot, expiresAt: past })),
      freeExpiresAt: past,
    });

    const after = await credits.summary("alice");
    assert.equal(after.buckets.free, 0);
    assert.equal(after.balance, 0);

    const expires = (await credits.listLedger("alice")).filter((entry) => entry.type === "expire");
    assert.equal(expires.length, 1);
    assert.equal(expires[0]?.amount, -SIGNUP_BONUS_CREDITS);
    assert.equal(expires[0]?.bucket, "free");

    // 幂等：已清扫过，再次读取不重复记流水。
    assert.equal((await credits.summary("alice")).balance, 0);
    assert.equal(
      (await credits.listLedger("alice")).filter((entry) => entry.type === "expire").length,
      1,
    );
  } finally {
    await db.close();
  }
});

test("消耗批次：免费桶内先扣快过期的积分（邀请 500 先于注册礼）", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    await credits.ensureAccount("alice");
    // 追加一个「30 天后到期」的邀请批次，比注册礼（90 天）更早到期。
    await credits.grant("alice", {
      type: "invite",
      bucket: "free",
      amount: 500,
      description: "invite",
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });

    // 消耗 200 积分（400,000 tokens）：应从邀请批次扣，注册礼原封不动。
    await credits.consume("alice", { tokens: 400_000 });
    const lots = (await credits.summary("alice")).lots ?? [];
    assert.equal(lots.find((lot) => lot.source === "invite")?.remaining, 300);
    assert.equal(lots.find((lot) => lot.source === "signup")?.remaining, SIGNUP_BONUS_CREDITS);
    assert.equal((await credits.summary("alice")).buckets.free, SIGNUP_BONUS_CREDITS + 300);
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

test("consume：贵模型（V4-Pro）按 2.5× 放大扣分，流水标注系数", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    // 同一 2,000 tokens：Flash 扣 1 积分，V4-Pro 扣 ceil(2.5) = 3 积分。
    const flash = await credits.consume("alice", {
      tokens: 2_000,
      model: "deepseek/deepseek-flash",
    });
    assert.equal(flash.charged, 1);
    const pro = await credits.consume("alice", {
      tokens: 2_000,
      model: "deepseek/deepseek-v4-pro",
    });
    assert.equal(pro.charged, 3);

    const after = await credits.summary("alice");
    assert.equal(after.buckets.free, SIGNUP_BONUS_CREDITS - 4);
    const entries = (await credits.listLedger("alice")).filter((e) => e.type === "consume");
    const proEntry = entries.find((e) => e.model === "deepseek/deepseek-v4-pro");
    assert.ok(proEntry?.description.includes("×2.5"), "贵模型流水应标注系数");
  } finally {
    await db.close();
  }
});

test("hasAllowance：余额充足放行，用尽或透支后拦截", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    // 新账号带注册赠送，余额充足，放行。
    assert.equal(await credits.hasAllowance("alice"), true);

    // 恰好用尽（1,000 积分 = 2,000,000 tokens）：余额归零即判为不足。
    await credits.consume("alice", { tokens: SIGNUP_BONUS_CREDITS * 2_000 });
    assert.equal((await credits.summary("alice")).balance, 0);
    assert.equal(await credits.hasAllowance("alice"), false);

    // 继续透支（沿旧行为允许记负余额）：仍判为不足。
    await credits.consume("alice", { tokens: 2_000 });
    assert.equal((await credits.summary("alice")).balance, -1);
    assert.equal(await credits.hasAllowance("alice"), false);
  } finally {
    await db.close();
  }
});

test("hasAllowance：读取余额异常时保守放行", async () => {
  // 记账库故障时，宁可退回「照常扣成负余额」的旧行为，也不误伤正常对话。
  const broken = {
    get: async () => {
      throw new Error("db down");
    },
  } as unknown as Store;
  const credits = new CreditsService(broken);
  assert.equal(await credits.hasAllowance("alice"), true);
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
    ["free", "plus", "pro", "max"],
  );
  const free = findPlan("free");
  assert.equal(free?.priceFen, 0);
  assert.equal(free?.periodCredits, 0);
  for (const plan of PLANS) {
    if (plan.id === "free") continue;
    assert.ok(plan.priceFen > 0, `${plan.id} 应有价格`);
    assert.ok(plan.yearlyPriceFen > 0, `${plan.id} 应支持年付`);
    assert.ok(plan.periodCredits > 0, `${plan.id} 应有赠送额度`);
    // 年付 = 月付 × 12 打 85 折（立省 15%），保留到分。
    assert.equal(
      plan.yearlyPriceFen,
      Math.round(plan.priceFen * 12 * (1 - YEARLY_DISCOUNT)),
      `${plan.id} 年付应为 85 折`,
    );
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
