/**
 * 支付渠道接入：支付宝（电脑网站支付）+ 微信支付（Native 扫码）。
 *
 * 设计要点：
 * - 只依赖 `node:crypto` 与全局 `fetch`，不引入第三方 SDK；私钥只从环境变量读取，
 *   绝不落库、不进日志。
 * - 「建单 → 调起支付 → 异步回调」三段式；回调一律先验签、再核对金额与订单号，
 *   最后交由 `BillingService.markPaid` 幂等发放权益。
 * - 回调路由不依赖登录态（渠道服务器不带用户会话），必须挂在 `/api/*` 鉴权中间件之前。
 *
 * 环境变量（成组配置，缺一启动即报错，见 `config.ts`）：
 * - 支付宝：`ALIPAY_APP_ID` / `ALIPAY_PRIVATE_KEY` / `ALIPAY_PUBLIC_KEY`
 * - 微信支付：`WECHAT_PAY_MCH_ID` / `WECHAT_PAY_SERIAL_NO` / `WECHAT_PAY_PRIVATE_KEY` /
 *   `WECHAT_PAY_API_V3_KEY` / `WECHAT_PAY_PLATFORM_PUBLIC_KEY`
 */
import { createDecipheriv, createSign, createVerify, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import type { Config } from "./config.ts";
import type { BillingService, CreditsService, Order, PaymentTicket } from "./credits.ts";
import { backgroundFailure } from "./log.ts";

/** 回调验签通过后的结果。 */
export interface NotifyOutcome {
  ok: boolean;
  outTradeNo?: string;
  amountFen?: number;
}

export interface PaymentProvider {
  readonly id: "alipay" | "wechat";
  /** 为已创建的订单生成调起支付的凭据。 */
  createPayment(order: Order): Promise<PaymentTicket>;
  /** 校验并解析异步回调，返回订单号与实付金额（分）。 */
  parseNotify(input: { body: string; headers: Record<string, string> }): Promise<NotifyOutcome>;
}

/** 把纯 base64 或已带 PEM 头尾的密钥规范化为 PEM。私钥用 PKCS#8，公钥用 SPKI。 */
function toPem(key: string, kind: "PRIVATE" | "PUBLIC"): string {
  const trimmed = key.trim();
  if (trimmed.includes("-----BEGIN")) return trimmed;
  const body = trimmed.replace(/\s+/g, "");
  const lines = body.match(/.{1,64}/g)?.join("\n") ?? body;
  return `-----BEGIN ${kind} KEY-----\n${lines}\n-----END ${kind} KEY-----`;
}

function rsaSign(content: string, privateKey: string): string {
  return createSign("RSA-SHA256")
    .update(content, "utf8")
    .sign(toPem(privateKey, "PRIVATE"), "base64");
}

function rsaVerify(content: string, signature: string, publicKey: string): boolean {
  try {
    return createVerify("RSA-SHA256")
      .update(content, "utf8")
      .verify(toPem(publicKey, "PUBLIC"), signature, "base64");
  } catch {
    return false;
  }
}

/** 支付宝开放平台网关。 */
const ALIPAY_GATEWAY = "https://openapi.alipay.com/gateway.do";

/** 支付宝（电脑网站支付 alipay.trade.page.pay）。 */
export class AlipayProvider implements PaymentProvider {
  readonly id = "alipay" as const;
  constructor(
    private readonly options: {
      appId: string;
      privateKey: string;
      publicKey: string;
      notifyUrl: string;
      returnUrl?: string;
    },
  ) {}

  async createPayment(order: Order): Promise<PaymentTicket> {
    const params: Record<string, string> = {
      app_id: this.options.appId,
      method: "alipay.trade.page.pay",
      format: "JSON",
      charset: "utf-8",
      sign_type: "RSA2",
      timestamp: new Date()
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d+Z$/, ""),
      version: "1.0",
      notify_url: this.options.notifyUrl,
      biz_content: JSON.stringify({
        out_trade_no: order.outTradeNo,
        // 支付宝金额单位为「元」，固定两位小数。
        total_amount: (order.amountFen / 100).toFixed(2),
        subject: order.yearly
          ? `灵悟 ${order.itemId} · 年付`
          : order.itemKind === "plan"
            ? `灵悟 ${order.itemId} 套餐`
            : `灵悟积分加量包`,
        product_code: "FAST_INSTANT_TRADE_PAY",
      }),
    };
    if (this.options.returnUrl) params.return_url = this.options.returnUrl;
    params.sign = rsaSign(canonicalize(params), this.options.privateKey);
    const query = new URLSearchParams(
      Object.keys(params)
        .sort()
        .map((key) => [key, params[key]] as [string, string]),
    );
    return { channel: "alipay", mode: "url", value: `${ALIPAY_GATEWAY}?${query.toString()}` };
  }

  async parseNotify(input: {
    body: string;
    headers: Record<string, string>;
  }): Promise<NotifyOutcome> {
    const params = Object.fromEntries(new URLSearchParams(input.body));
    const signature = params.sign;
    if (!signature) return { ok: false };
    // 验签内容为「除 sign / sign_type 外全部参数」的排序拼接。
    const verified = rsaVerify(canonicalize(params), signature, this.options.publicKey);
    if (!verified) return { ok: false };
    const status = params.trade_status;
    if (status !== "TRADE_SUCCESS" && status !== "TRADE_FINISHED") return { ok: false };
    const amountYuan = Number(params.total_amount);
    return {
      ok: true,
      outTradeNo: params.out_trade_no,
      amountFen: Number.isFinite(amountYuan) ? Math.round(amountYuan * 100) : undefined,
    };
  }
}

/** 支付宝签名/验签的规范化字符串：按 key 升序、跳过空值与 sign/sign_type。 */
function canonicalize(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((key) => key !== "sign" && key !== "sign_type" && params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
}

/** 微信支付（Native 扫码支付，APIv3）。 */
export class WechatProvider implements PaymentProvider {
  readonly id = "wechat" as const;
  constructor(
    private readonly options: {
      mchId: string;
      serialNo: string;
      privateKey: string;
      apiV3Key: string;
      platformPublicKey: string;
      notifyUrl: string;
      /** 公众号 / 小程序 AppID：Native 支付需要与商户号绑定。 */
      appId?: string;
      /** 测试注入点：默认走全局 fetch。 */
      fetchImpl?: typeof fetch;
    },
  ) {}

  async createPayment(order: Order): Promise<PaymentTicket> {
    const body = JSON.stringify({
      appid: this.options.appId,
      mchid: this.options.mchId,
      description: order.itemKind === "plan" ? `灵悟 ${order.itemId} 套餐` : "灵悟积分加量包",
      out_trade_no: order.outTradeNo,
      notify_url: this.options.notifyUrl,
      amount: { total: order.amountFen, currency: "CNY" },
    });
    const url = "https://api.mch.weixin.qq.com/v3/pay/transactions/native";
    const doFetch = this.options.fetchImpl ?? fetch;
    const response = await doFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: this.authorization("POST", "/v3/pay/transactions/native", body),
      },
      body,
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`wechat.pay.create_failed: ${response.status} ${text}`);
    const parsed = JSON.parse(text) as { code_url?: string };
    if (!parsed.code_url) throw new Error("wechat.pay.missing_code_url");
    return { channel: "wechat", mode: "qrcode", value: parsed.code_url };
  }

  /** 生成 `WECHATPAY2-SHA256-RSA2048` 授权头。 */
  private authorization(method: string, path: string, body: string): string {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = randomUUID().replace(/-/g, "");
    const message = `${method}\n${path}\n${timestamp}\n${nonce}\n${body}\n`;
    const signature = rsaSign(message, this.options.privateKey);
    return (
      `WECHATPAY2-SHA256-RSA2048 mchid="${this.options.mchId}",` +
      `nonce_str="${nonce}",signature="${signature}",` +
      `timestamp="${timestamp}",serial_no="${this.options.serialNo}"`
    );
  }

  async parseNotify(input: {
    body: string;
    headers: Record<string, string>;
  }): Promise<NotifyOutcome> {
    const timestamp = input.headers["wechatpay-timestamp"];
    const nonce = input.headers["wechatpay-nonce"];
    const signature = input.headers["wechatpay-signature"];
    if (!timestamp || !nonce || !signature) return { ok: false };
    // 回调时间戳与本机时间相差超过 5 分钟视为重放。
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return { ok: false };
    const message = `${timestamp}\n${nonce}\n${input.body}\n`;
    if (!rsaVerify(message, signature, this.options.platformPublicKey)) return { ok: false };
    const envelope = JSON.parse(input.body) as {
      resource?: { ciphertext: string; nonce: string; associated_data?: string };
    };
    const resource = envelope.resource;
    if (!resource) return { ok: false };
    const plaintext = decryptResource(resource, this.options.apiV3Key);
    const payload = JSON.parse(plaintext) as {
      out_trade_no?: string;
      trade_state?: string;
      amount?: { total?: number };
    };
    if (payload.trade_state !== "SUCCESS") return { ok: false };
    return { ok: true, outTradeNo: payload.out_trade_no, amountFen: payload.amount?.total };
  }
}

/** APIv3 回调报文解密：AES-256-GCM，密文尾部 16 字节是认证标签。 */
function decryptResource(
  resource: { ciphertext: string; nonce: string; associated_data?: string },
  apiV3Key: string,
): string {
  const key = Buffer.from(apiV3Key, "utf8");
  const data = Buffer.from(resource.ciphertext, "base64");
  const authTag = data.subarray(data.length - 16);
  const ciphertext = data.subarray(0, data.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(resource.nonce, "utf8"));
  decipher.setAuthTag(authTag);
  decipher.setAAD(Buffer.from(resource.associated_data ?? "", "utf8"), {
    plaintextLength: ciphertext.length,
  });
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/**
 * 本地测试用的模拟渠道（仅 `PAYMENT_TEST_MODE=true` 启用，绝不用于生产）：
 * `createPayment` 返回指向本机「测试收款页」的地址；在页面上点一下，即向
 * `POST /api/billing/test/notify` 发起一次「渠道回调」，走真实渠道同一套结算逻辑。
 */
function testProvider(id: "alipay" | "wechat", publicUrl: string): PaymentProvider {
  return {
    id,
    async createPayment(order) {
      const url = `${publicUrl}/api/billing/test/pay?outTradeNo=${encodeURIComponent(order.outTradeNo)}`;
      return { channel: id, mode: "url", value: url };
    },
    async parseNotify(input) {
      try {
        const payload = JSON.parse(input.body) as { outTradeNo?: string };
        if (!payload.outTradeNo) return { ok: false };
        return { ok: true, outTradeNo: payload.outTradeNo };
      } catch {
        return { ok: false };
      }
    },
  };
}

/** 本地测试收款页（服务端渲染）：展示订单并提供「模拟支付成功」按钮。不接触真实资金。 */
function renderTestPayPage(order: Order): string {
  const amount = (order.amountFen / 100).toFixed(2);
  const kind =
    order.itemKind === "plan" ? (order.yearly ? "套餐（年付）" : "套餐（月付）") : "积分加量包";
  const label = escapeHtml(order.itemId);
  const tradeNo = escapeHtml(order.outTradeNo);
  const tradeNoJs = JSON.stringify(order.outTradeNo);
  const channelLabel = order.channel === "alipay" ? "支付宝" : "微信支付";
  return `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>灵悟 · 测试收款</title>
<style>
  :root { color-scheme: light; }
  body { font-family: -apple-system, "PingFang SC", system-ui, sans-serif; margin: 0; display: flex; min-height: 100vh; align-items: center; justify-content: center; background: #f5f6f8; }
  .card { width: 320px; background: #fff; border-radius: 16px; padding: 24px; box-shadow: 0 8px 30px rgba(0,0,0,.08); }
  .badge { display: inline-block; font-size: 12px; color: #8a6d3b; background: #fff4e0; border-radius: 999px; padding: 2px 10px; }
  h1 { font-size: 18px; margin: 12px 0 4px; }
  .price { font-size: 24px; font-weight: 600; color: #111; }
  .rows { margin: 16px 0; font-size: 14px; color: #333; }
  .row { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid #f0f0f0; }
  .row span:first-child { color: #888; }
  button { width: 100%; margin-top: 8px; padding: 12px; font-size: 15px; border: 0; border-radius: 10px; background: #1677ff; color: #fff; cursor: pointer; }
  button:disabled { opacity: .6; cursor: default; }
  .result { margin-top: 12px; font-size: 13px; color: #1677ff; min-height: 18px; text-align: center; }
  .note { margin-top: 12px; font-size: 12px; color: #999; line-height: 1.5; }
</style>
</head>
<body>
  <div class="card">
    <span class="badge">测试通道 · 不产生真实扣款</span>
    <h1>${label}</h1>
    <div class="price">¥${amount}</div>
    <div class="rows">
      <div class="row"><span>类型</span><span>${kind}</span></div>
      <div class="row"><span>渠道</span><span>${channelLabel}</span></div>
      <div class="row"><span>订单号</span><span>${tradeNo}</span></div>
    </div>
    <button id="pay">模拟支付成功</button>
    <div class="result" id="result"></div>
    <div class="note">点按钮即模拟渠道回调，服务端按同一套逻辑核验并发放积分。完成后可关闭本页回到灵悟。</div>
  </div>
  <script>
    var btn = document.getElementById("pay");
    var result = document.getElementById("result");
    btn.addEventListener("click", async function () {
      btn.disabled = true;
      result.textContent = "处理中…";
      try {
        var res = await fetch("/api/billing/test/notify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ outTradeNo: ${tradeNoJs} })
        });
        var data = await res.json();
        result.textContent = data && data.ok ? "支付成功，积分已到账，可以关闭本页。" : "处理失败，请稍后重试。";
        if (!data || !data.ok) btn.disabled = false;
      } catch (e) {
        result.textContent = "网络错误，请稍后重试。";
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

/** HTML 转义，避免订单字段破坏测试收款页结构。 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 依据配置装配可用的支付渠道。 */
export function createPaymentProviders(config: Config): Map<"alipay" | "wechat", PaymentProvider> {
  const providers = new Map<"alipay" | "wechat", PaymentProvider>();
  // 本地测试通道：不接网关、不需商户凭据，两个渠道都用模拟实现，方便跑通全链路。
  if (config.paymentTestMode) {
    for (const id of ["alipay", "wechat"] as const)
      providers.set(id, testProvider(id, config.publicUrl));
    return providers;
  }
  if (config.alipayAppId && config.alipayPrivateKey && config.alipayPublicKey) {
    providers.set(
      "alipay",
      new AlipayProvider({
        appId: config.alipayAppId,
        privateKey: config.alipayPrivateKey,
        publicKey: config.alipayPublicKey,
        notifyUrl: config.alipayNotifyUrl ?? `${config.publicUrl}/api/billing/alipay/notify`,
        returnUrl: config.webUrl,
      }),
    );
  }
  if (
    config.wechatPayMchId &&
    config.wechatPaySerialNo &&
    config.wechatPayPrivateKey &&
    config.wechatPayApiV3Key &&
    config.wechatPayPlatformPublicKey
  ) {
    providers.set(
      "wechat",
      new WechatProvider({
        mchId: config.wechatPayMchId,
        serialNo: config.wechatPaySerialNo,
        privateKey: config.wechatPayPrivateKey,
        apiV3Key: config.wechatPayApiV3Key,
        platformPublicKey: config.wechatPayPlatformPublicKey,
        notifyUrl: config.wechatPayNotifyUrl ?? `${config.publicUrl}/api/billing/wechat/notify`,
        appId: config.wechatAppId ?? config.wechatWebAppId,
      }),
    );
  }
  return providers;
}

/**
 * 支付异步回调路由。**必须挂在 `/api/*` 鉴权中间件之前**：渠道服务器不带用户会话，
 * 可信性完全由验签保证。
 */
export function paymentNotifyRoutes(
  app: Hono<{ Variables: { owner: string } }>,
  deps: {
    providers: Map<"alipay" | "wechat", PaymentProvider>;
    billing: BillingService;
    credits: CreditsService;
    /** 本地测试通道开关（`PAYMENT_TEST_MODE`）：开启后才注册下面的测试路由。 */
    testMode?: boolean;
  },
) {
  // 本地测试通道：用「测试收款页」替代真实网关，把「下单 → 回调 → 发货」整条链路
  // 在本地跑通。只在测试模式注册，生产环境不存在这两个路径。
  if (deps.testMode) {
    app.get("/api/billing/test/pay", async (c) => {
      const outTradeNo = c.req.query("outTradeNo");
      if (!outTradeNo) return c.text("missing outTradeNo", 400);
      const order = await deps.billing.findOrderByTradeNo(outTradeNo);
      if (!order) return c.text("order not found", 404);
      return c.html(renderTestPayPage(order));
    });
    app.post("/api/billing/test/notify", async (c) => {
      const provider = deps.providers.values().next().value;
      if (!provider) return c.json({ ok: false }, 503);
      const outcome = await provider.parseNotify({ body: await c.req.text(), headers: {} });
      if (!outcome.ok || !outcome.outTradeNo) return c.json({ ok: false }, 400);
      const order = await deps.billing.findOrderByTradeNo(outcome.outTradeNo);
      if (!order) return c.json({ ok: false }, 404);
      // 与真实渠道回调走同一套结算逻辑：核对渠道、金额，再幂等发放权益。
      await settle(deps, outcome, order.channel);
      return c.json({ ok: true });
    });
  }

  app.post("/api/billing/alipay/notify", async (c) => {
    const provider = deps.providers.get("alipay");
    if (!provider) return c.text("fail", 503);
    const outcome = await provider.parseNotify({
      body: await c.req.text(),
      headers: flattenHeaders(c.req.raw.headers),
    });
    if (!outcome.ok || !outcome.outTradeNo) return c.text("fail", 400);
    await settle(deps, outcome, "alipay");
    return c.text("success");
  });

  app.post("/api/billing/wechat/notify", async (c) => {
    const provider = deps.providers.get("wechat");
    if (!provider) return c.json({ code: "FAIL", message: "channel unavailable" }, 503);
    const outcome = await provider.parseNotify({
      body: await c.req.text(),
      headers: flattenHeaders(c.req.raw.headers),
    });
    if (!outcome.ok || !outcome.outTradeNo)
      return c.json({ code: "FAIL", message: "invalid notification" }, 400);
    await settle(deps, outcome, "wechat");
    return c.json({ code: "SUCCESS", message: "ok" });
  });
}

/** 校验订单号与金额，幂等发放权益。失败只记日志，回调仍返回成功避免渠道重试风暴。 */
async function settle(
  deps: { billing: BillingService; credits: CreditsService },
  outcome: NotifyOutcome,
  channel: "alipay" | "wechat",
): Promise<void> {
  try {
    const order = await deps.billing.findOrderByTradeNo(outcome.outTradeNo as string);
    if (!order) return;
    if (order.channel !== channel) return;
    if (outcome.amountFen !== undefined && outcome.amountFen !== order.amountFen) return;
    await deps.billing.markPaid(order.user_id, order, deps.credits);
  } catch (error) {
    backgroundFailure("billing.notify", error);
  }
}

function flattenHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    result[key.toLowerCase()] = value;
  });
  return result;
}
