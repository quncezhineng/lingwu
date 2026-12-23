/**
 * 出站文本适配器：钉钉 / 飞书自定义机器人 webhook、企业微信群机器人、Telegram、飞书应用。
 *
 * 只发纯文本：`标题\n摘要`。不承诺图片、文件、卡片、Markdown 富文本，也不承诺已读回执。
 * 正文里不会出现密钥或内部诊断信息。
 *
 * 加签 / 取 token 是「证明灵悟持有该目标凭据」，与入站验签无关；不接收任何平台回调。
 */
import { createHmac } from "node:crypto";
import type { NotifyCredentials, NotifyPlatform } from "./types.ts";

/** 解密后的投递目标（只在这一层短暂存在明文，不外发、不落日志）。 */
export interface NotifyTarget {
  platform: NotifyPlatform;
  /** 字段 key → 值，键名与平台 `NotifyFieldMeta.key` 一致。 */
  credentials: NotifyCredentials;
  targetName?: string;
}

export interface NotifyMessage {
  title: string;
  body: string;
}

export type DeliveryOutcome =
  | { ok: true }
  /** retryable=true：超时/5xx/限流等可重试；false：配置错误（密钥错、目标不存在），直接判失败。 */
  | { ok: false; retryable: boolean; error: string };

/** 可注入的 fetch，便于单测替换；默认用全局 fetch。 */
export type NotifyFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<{ status: number; text(): Promise<string> }>;

export interface NotifyAdapter {
  platform: NotifyPlatform;
  send(
    target: NotifyTarget,
    message: NotifyMessage,
    fetchImpl: NotifyFetch,
  ): Promise<DeliveryOutcome>;
}

/** 单条出站文本的字符上限；各平台官方上限更高，这里统一按最短的保守截断并保留标题。 */
const MAX_TEXT_CHARS = 4000;
const TIMEOUT_MS = 8000;

const FEISHU_API = "https://open.feishu.cn";
const TELEGRAM_API = "https://api.telegram.org";

const defaultFetch: NotifyFetch = (url, init) => fetch(url, init);

/** 把标题和摘要拼成外发文本，超长时保留标题、截断摘要。 */
export function composeText(message: NotifyMessage): string {
  const title = message.title.trim();
  const body = message.body.trim();
  const text = body ? `${title}\n${body}` : title;
  if (text.length <= MAX_TEXT_CHARS) return text;
  const head = title.slice(0, Math.min(title.length, MAX_TEXT_CHARS - 1));
  const remain = MAX_TEXT_CHARS - head.length - 2;
  return remain > 0 ? `${head}\n${body.slice(0, remain)}…` : `${head}…`;
}

/**
 * 钉钉加签：`timestamp\nsecret` 作为待签串，secret 作为 HMAC-SHA256 的密钥，
 * 结果 base64 后再 URL 编码，连同毫秒时间戳拼到 webhook 查询串上。
 */
function dingtalkSignedUrl(webhook: string, secret: string, timestampMs: number): string {
  const stringToSign = `${timestampMs}\n${secret}`;
  const sign = encodeURIComponent(
    createHmac("sha256", secret).update(stringToSign, "utf8").digest("base64"),
  );
  const separator = webhook.includes("?") ? "&" : "?";
  return `${webhook}${separator}timestamp=${timestampMs}&sign=${sign}`;
}

/**
 * 飞书加签：`timestamp\nsecret` 作为待签串（注意这里它是 HMAC 的**密钥**），
 * 对空串做 HMAC-SHA256 后 base64，随秒级时间戳放进请求体。
 */
function feishuSignature(secret: string, timestampSec: number): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return createHmac("sha256", stringToSign).update("").digest("base64");
}

/** 统一发出 JSON 请求，并把网络错误归到「可重试」。 */
async function postJson(
  fetchImpl: NotifyFetch,
  url: string,
  payload: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; text: string } | { error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...extraHeaders },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return { status: response.status, text: await response.text() };
  } catch (error) {
    return { error: error instanceof Error ? error.name : "request failed" };
  } finally {
    clearTimeout(timer);
  }
}

/** 把上游返回包解析成结果：状态码 5xx / 429 视为可重试，其余按平台业务码判定。 */
function interpret(
  result: { status: number; text: string } | { error: string },
  platform: string,
  codeField: "errcode" | "code",
  retryableCodes: readonly number[],
): DeliveryOutcome {
  if ("error" in result)
    return { ok: false, retryable: true, error: `${platform} 请求失败（${result.error}）` };
  if (result.status === 429 || result.status >= 500)
    return { ok: false, retryable: true, error: `${platform} 暂时不可用（HTTP ${result.status}）` };
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(result.text) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      retryable: false,
      error: `${platform} 返回无法识别（HTTP ${result.status}）`,
    };
  }
  const code = Number(parsed[codeField] ?? 0);
  if (code === 0) return { ok: true };
  const message =
    typeof parsed.errmsg === "string"
      ? parsed.errmsg
      : typeof parsed.msg === "string"
        ? parsed.msg
        : "";
  return {
    ok: false,
    retryable: retryableCodes.includes(code),
    error: `${platform} 拒绝了这条消息（${code}${message ? ` · ${message.slice(0, 120)}` : ""}）`,
  };
}

const dingtalkAdapter: NotifyAdapter = {
  platform: "dingtalk",
  async send(target, message, fetchImpl = defaultFetch) {
    const webhook = target.credentials.webhook ?? "";
    const secret = target.credentials.secret;
    const url = secret ? dingtalkSignedUrl(webhook, secret, Date.now()) : webhook;
    const result = await postJson(fetchImpl, url, {
      msgtype: "text",
      text: { content: composeText(message) },
    });
    // 410100：发送过快（限流）；130101：系统繁忙。其余多为密钥/关键字/被踢等配置问题。
    return interpret(result, "钉钉", "errcode", [410100, 130101]);
  },
};

const feishuAdapter: NotifyAdapter = {
  platform: "feishu",
  async send(target, message, fetchImpl = defaultFetch) {
    const payload: Record<string, unknown> = {
      msg_type: "text",
      content: { text: composeText(message) },
    };
    const secret = target.credentials.secret;
    if (secret) {
      payload.timestamp = String(Math.floor(Date.now() / 1000));
      payload.sign = feishuSignature(secret, Number(payload.timestamp));
    }
    const result = await postJson(fetchImpl, target.credentials.webhook ?? "", payload);
    // 9499：请求过于频繁。其余按配置错误处理。
    return interpret(result, "飞书", "code", [9499]);
  },
};

const wecomAdapter: NotifyAdapter = {
  platform: "wecom",
  async send(target, message, fetchImpl = defaultFetch) {
    // 企业微信群机器人：请求体与钉钉同构，但无加签，webhook 里已带 key。
    const result = await postJson(fetchImpl, target.credentials.webhook ?? "", {
      msgtype: "text",
      text: { content: composeText(message) },
    });
    // 45009：接口调用超过限制；45047：客服接口调用超限。其余按配置错误处理。
    return interpret(result, "企业微信", "errcode", [45009, 45047]);
  },
};

const telegramAdapter: NotifyAdapter = {
  platform: "telegram",
  async send(target, message, fetchImpl = defaultFetch) {
    const token = target.credentials.botToken ?? "";
    const result = await postJson(fetchImpl, `${TELEGRAM_API}/bot${token}/sendMessage`, {
      chat_id: target.credentials.chatId ?? "",
      text: composeText(message),
      disable_web_page_preview: true,
    });
    if ("error" in result)
      return { ok: false, retryable: true, error: `Telegram 请求失败（${result.error}）` };
    // 429：被限流，可重试；5xx：上游故障，可重试。
    if (result.status === 429)
      return { ok: false, retryable: true, error: "Telegram 暂时限流（HTTP 429）" };
    if (result.status >= 500)
      return { ok: false, retryable: true, error: `Telegram 暂时不可用（HTTP ${result.status}）` };
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(result.text) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        retryable: false,
        error: `Telegram 返回无法识别（HTTP ${result.status}）`,
      };
    }
    if (parsed.ok === true) return { ok: true };
    const description =
      typeof parsed.description === "string" ? parsed.description.slice(0, 120) : "";
    return {
      ok: false,
      retryable: false,
      error: `Telegram 拒绝了这条消息${description ? `（${description}）` : ""}`,
    };
  },
};

const feishuAppAdapter: NotifyAdapter = {
  platform: "feishu-app",
  async send(target, message, fetchImpl = defaultFetch) {
    // 自建应用要两步：先换 tenant_access_token，再按接收目标发消息。
    const tokenResult = await postJson(
      fetchImpl,
      `${FEISHU_API}/open-apis/auth/v3/tenant_access_token/internal`,
      { app_id: target.credentials.appId ?? "", app_secret: target.credentials.appSecret ?? "" },
    );
    if ("error" in tokenResult)
      return { ok: false, retryable: true, error: `飞书应用取 token 失败（${tokenResult.error}）` };
    if (tokenResult.status === 429 || tokenResult.status >= 500)
      return {
        ok: false,
        retryable: true,
        error: `飞书应用暂时不可用（HTTP ${tokenResult.status}）`,
      };
    let tokenParsed: Record<string, unknown>;
    try {
      tokenParsed = JSON.parse(tokenResult.text) as Record<string, unknown>;
    } catch {
      return { ok: false, retryable: false, error: "飞书应用取 token 返回无法识别" };
    }
    const token = tokenParsed.tenant_access_token;
    if (Number(tokenParsed.code ?? 0) !== 0 || typeof token !== "string")
      return {
        ok: false,
        retryable: false,
        error: `飞书应用凭据被拒绝（${String(tokenParsed.code ?? "?")}${
          typeof tokenParsed.msg === "string" ? ` · ${tokenParsed.msg.slice(0, 120)}` : ""
        }）`,
      };

    const type = target.credentials.receiveIdType?.trim() || "chat_id";
    const result = await postJson(
      fetchImpl,
      `${FEISHU_API}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(type)}`,
      {
        receive_id: target.credentials.receiveId ?? "",
        msg_type: "text",
        content: JSON.stringify({ text: composeText(message) }),
      },
      { authorization: `Bearer ${token}` },
    );
    // 9499：请求过于频繁。其余按配置错误处理。
    return interpret(result, "飞书应用", "code", [9499]);
  },
};

const ADAPTERS: Record<NotifyPlatform, NotifyAdapter> = {
  dingtalk: dingtalkAdapter,
  feishu: feishuAdapter,
  "feishu-app": feishuAppAdapter,
  wecom: wecomAdapter,
  telegram: telegramAdapter,
};

export function adapterFor(platform: NotifyPlatform): NotifyAdapter {
  return ADAPTERS[platform];
}

/**
 * 假适配器：阶段 A 与单测用，不接真实 IM。
 * 结果由构造时的行为决定，用来验证幂等、重试、崩溃结算与「关闭后不外发」。
 */
export function createFakeAdapter(
  behavior: { failTimes?: number; retryable?: boolean; error?: string } = {},
): NotifyAdapter & { sent: NotifyMessage[] } {
  let remaining = behavior.failTimes ?? 0;
  const sent: NotifyMessage[] = [];
  return {
    platform: "dingtalk",
    sent,
    async send(_target, message) {
      if (remaining > 0) {
        remaining -= 1;
        return {
          ok: false,
          retryable: behavior.retryable ?? true,
          error: behavior.error ?? "假适配器失败",
        };
      }
      sent.push(message);
      return { ok: true };
    },
  };
}

export { defaultFetch };
