import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * 智能体邮箱 Provider 抽象。
 *
 * 业务层只认这里定义的中立结构（入站信封 / 投递事件 / 出站入参）；
 * Resend 的 Svix 验签、payload 形态与发信 API 都收敛在 `ResendProvider` 里，
 * 未来换 Cloudflare Email Routing 或 SES 时只新增实现，不改业务流水线。
 */

export type HeaderMap = Record<string, string | undefined>;

export interface OutboundMailInput {
  from: { name: string; address: string };
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  /** 完整 Message-ID，形如 `<uuid@agent.lingwu.xyz>`。 */
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  headers?: Record<string, string>;
}

export interface ProviderSendResult {
  id: string;
}

export interface ProviderInboundEnvelope {
  eventId: string;
  /** 规范化后的收件地址（保留 +tag），一条信封只对应一个收件人。 */
  recipient: string;
  from: string;
  fromName?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html?: string;
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  replyTo?: string;
  autoSubmitted?: boolean;
  headers: HeaderMap;
  auth?: { spf?: string; dkim?: string; dmarc?: string };
  attachments: {
    providerId?: string;
    filename: string;
    mime: string;
    size: number;
    content?: Uint8Array;
  }[];
  receivedAt?: string;
  rawSize: number;
}

export interface ProviderDeliveryEvent {
  type: "delivered" | "bounced" | "complained" | "failed" | string;
  providerMessageId: string;
  recipient?: string;
  reason?: string;
}

export type WebhookScope = "inbound" | "events";

export interface AgentMailProvider {
  readonly name: string;
  readonly inboundWebhookConfigured: boolean;
  readonly eventsWebhookConfigured: boolean;
  /** 是否已具备发信凭据。 */
  readonly sendConfigured: boolean;
  verifyWebhook(rawBody: string, headers: HeaderMap, scope?: WebhookScope, nowMs?: number): boolean;
  parseInbound(rawBody: string, headers: HeaderMap): Promise<ProviderInboundEnvelope[]>;
  parseEvents(rawBody: string): Promise<ProviderDeliveryEvent[]>;
  send(message: OutboundMailInput): Promise<ProviderSendResult>;
  /** 取附件字节（部分 Provider 的 webhook 只带元数据，字节需要回查）。 */
  fetchAttachment?(providerMessageId: string, attachmentId: string): Promise<Uint8Array | null>;
}

/** 从 Headers 或普通对象统一出小写键的 HeaderMap。 */
export function normalizeHeaders(
  input: Headers | Record<string, string | string[] | undefined>,
): HeaderMap {
  const out: HeaderMap = {};
  if (typeof Headers !== "undefined" && input instanceof Headers) {
    // 用 forEach 而非 for...of，避免依赖 DOM.Iterable lib 声明。
    input.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

/** 解析单个地址："Name <a@b.c>" / "a@b.c" → { name, address }。 */
export function parseMailAddress(raw: unknown): { name?: string; address: string } {
  const value = typeof raw === "string" ? raw : "";
  const angle = value.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  if (angle) {
    const name = angle[1].replace(/^["']|["']$/g, "").trim();
    return { ...(name ? { name } : {}), address: angle[2].trim().toLowerCase() };
  }
  return { address: value.trim().toLowerCase() };
}

/** 解析地址列表（数组 / 逗号分隔字符串 / 单个字符串）。 */
export function parseAddressList(raw: unknown): string[] {
  const items: string[] = [];
  const push = (entry: unknown) => {
    if (typeof entry !== "string") return;
    for (const piece of entry.split(",")) {
      const { address } = parseMailAddress(piece);
      if (address.includes("@")) items.push(address);
    }
  };
  if (Array.isArray(raw)) for (const entry of raw) push(entry);
  else push(raw);
  return items;
}

/**
 * Svix 签名（Resend Webhook 使用）：HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`，
 * 密钥是 `whsec_` 后面的 base64。导出给测试构造合法签名。
 */
export function svixSignature(
  secret: string,
  id: string,
  timestamp: number | string,
  rawBody: string,
): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const digest = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
  return `v1,${digest}`;
}

export function verifySvixSignature(
  secret: string | undefined,
  rawBody: string,
  headers: HeaderMap,
  nowMs = Date.now(),
  toleranceSeconds = 300,
): boolean {
  if (!secret) return false;
  const id = headers["svix-id"];
  const timestamp = headers["svix-timestamp"];
  const signature = headers["svix-signature"];
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - ts) > toleranceSeconds) return false;
  let expected: Buffer;
  try {
    const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
    if (key.length === 0) return false;
    expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest();
  } catch {
    return false;
  }
  for (const part of signature.split(/\s+/)) {
    const [version, value] = part.trim().split(",");
    if (version !== "v1" || !value) continue;
    let candidate: Buffer;
    try {
      candidate = Buffer.from(value, "base64");
    } catch {
      continue;
    }
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) return true;
  }
  return false;
}

interface ResendInboundData {
  id?: string;
  email_id?: string;
  from?: unknown;
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  subject?: unknown;
  text?: unknown;
  html?: unknown;
  headers?: unknown;
  attachments?: unknown;
  auth?: { spf?: string; dkim?: string; dmarc?: string };
  spf?: string;
  dkim?: string;
  dmarc?: string;
  message_id?: string;
  messageId?: string;
  in_reply_to?: string;
  inReplyTo?: string;
  references?: unknown;
  reply_to?: unknown;
  replyTo?: unknown;
  created_at?: string;
}

export interface ResendProviderOptions {
  apiKey?: string;
  webhookSecret?: string;
  eventsWebhookSecret?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** Resend（收+发）实现。密钥只从调用方传入（最终来自环境变量），不落日志。 */
export class ResendProvider implements AgentMailProvider {
  readonly name = "resend";
  private readonly apiKey?: string;
  private readonly webhookSecret?: string;
  private readonly eventsWebhookSecret?: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ResendProviderOptions = {}) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.webhookSecret = options.webhookSecret?.trim() || undefined;
    this.eventsWebhookSecret = options.eventsWebhookSecret?.trim() || this.webhookSecret;
    this.baseUrl = (options.baseUrl ?? "https://api.resend.com").replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
  }

  get inboundWebhookConfigured(): boolean {
    return Boolean(this.webhookSecret);
  }

  get eventsWebhookConfigured(): boolean {
    return Boolean(this.eventsWebhookSecret);
  }

  get sendConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  verifyWebhook(
    rawBody: string,
    headers: HeaderMap,
    scope: WebhookScope = "inbound",
    nowMs: number = Date.now(),
  ): boolean {
    const secret = scope === "events" ? this.eventsWebhookSecret : this.webhookSecret;
    return verifySvixSignature(secret, rawBody, headers, nowMs);
  }

  private normalizeHeaderList(raw: unknown): HeaderMap {
    const out: HeaderMap = {};
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const entry = item as { name?: unknown; value?: unknown };
        if (typeof entry.name === "string" && typeof entry.value === "string")
          out[entry.name.toLowerCase()] = entry.value;
      }
    } else if (raw && typeof raw === "object") {
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value === "string") out[key.toLowerCase()] = value;
      }
    }
    return out;
  }

  private authFrom(data: ResendInboundData, headers: HeaderMap) {
    const results = headers["authentication-results"] ?? "";
    const pick = (pattern: RegExp) => results.match(pattern)?.[1]?.toLowerCase();
    const spf = data.auth?.spf ?? data.spf ?? pick(/spf=(\w+)/i);
    const dkim = data.auth?.dkim ?? data.dkim ?? pick(/dkim=(\w+)/i);
    const dmarc = data.auth?.dmarc ?? data.dmarc ?? pick(/dmarc=(\w+)/i);
    if (!spf && !dkim && !dmarc) return undefined;
    return {
      ...(spf ? { spf } : {}),
      ...(dkim ? { dkim } : {}),
      ...(dmarc ? { dmarc } : {}),
    };
  }

  private referencesOf(data: ResendInboundData, headers: HeaderMap): string[] {
    const fromHeader = (headers.references ?? "").split(/\s+/).filter(Boolean);
    const raw = data.references;
    const fromData = Array.isArray(raw)
      ? raw.filter((item): item is string => typeof item === "string")
      : typeof raw === "string"
        ? raw.split(/\s+/).filter(Boolean)
        : [];
    const merged = fromHeader.length > 0 ? fromHeader : fromData;
    return merged.map((item) => item.trim()).filter(Boolean);
  }

  private async fetchReceivingEmail(id: string): Promise<ResendInboundData | null> {
    if (!this.apiKey) return null;
    try {
      const response = await this.fetchImpl(
        `${this.baseUrl}/emails/receiving/${encodeURIComponent(id)}`,
        { headers: { Authorization: `Bearer ${this.apiKey}` } },
      );
      if (!response.ok) return null;
      const json = (await response.json()) as { data?: ResendInboundData } & ResendInboundData;
      return json.data ?? json;
    } catch {
      return null;
    }
  }

  private async fetchReceivingAttachment(
    id: string,
    attachmentId: string,
  ): Promise<Uint8Array | null> {
    if (!this.apiKey) return null;
    try {
      const response = await this.fetchImpl(
        `${this.baseUrl}/emails/receiving/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
        { headers: { Authorization: `Bearer ${this.apiKey}` } },
      );
      if (!response.ok) return null;
      return new Uint8Array(await response.arrayBuffer());
    } catch {
      return null;
    }
  }

  async parseInbound(rawBody: string, _headers: HeaderMap): Promise<ProviderInboundEnvelope[]> {
    const payload = JSON.parse(rawBody) as {
      type?: string;
      created_at?: string;
      data?: ResendInboundData;
    };
    const type = payload.type ?? "";
    if (type && !/received/i.test(type)) return [];
    let data = payload.data ?? {};
    const providerId = data.email_id ?? data.id;
    const subject = typeof data.subject === "string" ? data.subject : "";
    const hasBody = typeof data.text === "string" || typeof data.html === "string";
    if (!hasBody && providerId) {
      const full = await this.fetchReceivingEmail(providerId);
      if (full) {
        data = {
          ...data,
          ...full,
          headers: full.headers ?? data.headers,
          attachments: full.attachments ?? data.attachments,
        };
      }
    }
    const mailHeaders = this.normalizeHeaderList(data.headers);
    const parsedFrom = parseMailAddress(data.from);
    const to = parseAddressList(data.to);
    const cc = parseAddressList(data.cc);
    const bcc = parseAddressList(data.bcc);
    const replyTo = parseAddressList(data.reply_to ?? data.replyTo)[0];
    const autoSubmittedHeader = mailHeaders["auto-submitted"]?.toLowerCase();
    const autoSubmitted = Boolean(autoSubmittedHeader && autoSubmittedHeader !== "no");
    const attachments: ProviderInboundEnvelope["attachments"] = [];
    if (Array.isArray(data.attachments)) {
      for (const item of data.attachments) {
        if (!item || typeof item !== "object") continue;
        const entry = item as {
          id?: unknown;
          filename?: unknown;
          content_type?: unknown;
          mime?: unknown;
          size?: unknown;
          content?: unknown;
        };
        let content: Uint8Array | undefined;
        if (typeof entry.content === "string" && entry.content.length > 0) {
          try {
            content = new Uint8Array(Buffer.from(entry.content, "base64"));
          } catch {
            content = undefined;
          }
        }
        const size = typeof entry.size === "number" ? entry.size : (content?.byteLength ?? 0);
        attachments.push({
          ...(typeof (entry as { id?: unknown }).id === "string"
            ? { providerId: (entry as { id: string }).id }
            : {}),
          filename: typeof entry.filename === "string" ? entry.filename : "attachment",
          mime:
            typeof entry.content_type === "string"
              ? entry.content_type
              : typeof entry.mime === "string"
                ? entry.mime
                : "application/octet-stream",
          size,
          ...(content ? { content } : {}),
        });
      }
    }
    const messageId = mailHeaders["message-id"] ?? data.message_id ?? data.messageId ?? undefined;
    const inReplyTo = mailHeaders["in-reply-to"] ?? data.in_reply_to ?? data.inReplyTo ?? undefined;
    const eventId = providerId ?? messageId ?? "";
    const base = {
      eventId,
      from: parsedFrom.address,
      ...(parsedFrom.name ? { fromName: parsedFrom.name } : {}),
      to,
      cc,
      bcc,
      subject,
      text: typeof data.text === "string" ? data.text : "",
      ...(typeof data.html === "string" ? { html: data.html } : {}),
      ...(messageId ? { messageId } : {}),
      ...(inReplyTo ? { inReplyTo } : {}),
      references: this.referencesOf(data, mailHeaders),
      ...(replyTo ? { replyTo } : {}),
      ...(autoSubmitted ? { autoSubmitted: true } : {}),
      headers: mailHeaders,
      ...(this.authFrom(data, mailHeaders) ? { auth: this.authFrom(data, mailHeaders) } : {}),
      attachments,
      ...((data.created_at ?? payload.created_at)
        ? { receivedAt: data.created_at ?? payload.created_at }
        : {}),
      rawSize: Buffer.byteLength(rawBody, "utf8"),
    };
    // 一封邮件可能有多个收件人：拆成一条信封一个收件人，便于各自寻址与去重。
    const recipients = to.length > 0 ? to : [""];
    return recipients.map((recipient) => ({ ...base, recipient }));
  }

  async parseEvents(rawBody: string): Promise<ProviderDeliveryEvent[]> {
    const payload = JSON.parse(rawBody) as {
      type?: string;
      data?: {
        email_id?: string;
        id?: string;
        to?: unknown;
        bounce?: { message?: string };
        reason?: string;
      };
    };
    const type = payload.type ?? "";
    const data = payload.data ?? {};
    const providerMessageId = data.email_id ?? data.id ?? "";
    if (!providerMessageId) return [];
    const recipient = parseAddressList(data.to)[0];
    const reason = data.bounce?.message ?? data.reason;
    let kind: string;
    if (/delivered/i.test(type)) kind = "delivered";
    else if (/bounced/i.test(type)) kind = "bounced";
    else if (/complained/i.test(type)) kind = "complained";
    else if (/failed/i.test(type)) kind = "failed";
    else return [];
    return [
      {
        type: kind,
        providerMessageId,
        ...(recipient ? { recipient } : {}),
        ...(reason ? { reason } : {}),
      },
    ];
  }

  async send(message: OutboundMailInput): Promise<ProviderSendResult> {
    if (!this.apiKey) throw new Error("Resend API key is not configured");
    const fromName = message.from.name.replace(/[<>\r\n"]/g, "").trim();
    const headers: Record<string, string> = {
      ...(message.headers ?? {}),
      "Message-ID": message.messageId,
      ...(message.inReplyTo ? { "In-Reply-To": message.inReplyTo } : {}),
      ...(message.references?.length ? { References: message.references.join(" ") } : {}),
    };
    const body = {
      from: fromName ? `${fromName} <${message.from.address}>` : message.from.address,
      to: message.to,
      ...(message.cc?.length ? { cc: message.cc } : {}),
      ...(message.bcc?.length ? { bcc: message.bcc } : {}),
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
      headers,
    };
    const response = await this.fetchImpl(`${this.baseUrl}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const detail = await response.text().catch(() => "");
    if (!response.ok)
      throw new Error(`Resend send failed (${response.status}): ${detail.slice(0, 300)}`);
    let parsed: { id?: string } = {};
    try {
      parsed = JSON.parse(detail) as { id?: string };
    } catch {
      parsed = {};
    }
    if (!parsed.id) throw new Error("Resend send did not return a message id");
    return { id: parsed.id };
  }

  fetchAttachment(providerMessageId: string, attachmentId: string): Promise<Uint8Array | null> {
    return this.fetchReceivingAttachment(providerMessageId, attachmentId);
  }
}
