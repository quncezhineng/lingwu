import { z } from "zod";
import {
  type MailAttachment,
  OutcomeUnknownError,
  singleLine,
  validateAttachments,
} from "./google.ts";

export interface CloudflareSendInput {
  from: { address: string; name?: string };
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  text: string;
  attachments?: MailAttachment[];
  /** Only `X-` headers; Cloudflare rejects other names in the `headers` field. */
  headers?: Record<string, string>;
}

export interface CloudflareSendResult {
  messageId: string;
  delivered: string[];
  queued: string[];
  permanentBounces: string[];
  suppressed: string[];
}

/** A definite rejection: Cloudflare answered, and nothing was sent. */
export class CloudflareEmailError extends Error {
  constructor(
    readonly status: number,
    readonly code: number,
    readonly reason: CloudflareRejectReason,
    message: string,
  ) {
    super(message);
    this.name = "CloudflareEmailError";
  }
}

const addressList = z.array(z.string()).default([]);
const responseSchema = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ code: z.number(), message: z.string() })).default([]),
  result: z
    .object({
      message_id: z.string().default(""),
      delivered: addressList,
      queued: addressList,
      permanent_bounces: addressList,
      suppressed_recipients: addressList,
    })
    .nullable()
    .optional(),
});

const MAX_RESPONSE_BYTES = 256 * 1024;

export class CloudflareEmailClient {
  private readonly fetcher: typeof fetch;
  constructor(
    private readonly options: {
      apiBase: string;
      accountId: string;
      token: string;
      timeoutMs: number;
      fetch?: typeof fetch;
    },
  ) {
    this.fetcher = options.fetch ?? fetch;
  }

  async send(input: CloudflareSendInput): Promise<CloudflareSendResult> {
    singleLine(input.subject, "subject");
    singleLine(input.from.address, "sender");
    if (input.from.name) singleLine(input.from.name, "sender name");
    if (input.replyTo) singleLine(input.replyTo, "reply-to");
    for (const address of [...input.to, ...input.cc, ...input.bcc])
      singleLine(address, "recipient");
    const attachments = input.attachments ?? [];
    validateAttachments(attachments);
    for (const [name, value] of Object.entries(input.headers ?? {})) {
      if (!/^X-[A-Za-z0-9_-]{1,98}$/.test(name)) throw new Error(`Header ${name} is not allowed`);
      singleLine(value, name);
    }
    const body = {
      from: input.from.name
        ? { address: input.from.address, name: input.from.name }
        : input.from.address,
      to: input.to,
      ...(input.cc.length ? { cc: input.cc } : {}),
      ...(input.bcc.length ? { bcc: input.bcc } : {}),
      ...(input.replyTo ? { reply_to: input.replyTo } : {}),
      subject: input.subject,
      text: input.text,
      ...(attachments.length
        ? {
            attachments: attachments.map((file) => ({
              content: Buffer.from(file.bytes).toString("base64"),
              filename: file.name,
              type: file.mimeType,
              disposition: "attachment",
            })),
          }
        : {}),
      ...(input.headers && Object.keys(input.headers).length ? { headers: input.headers } : {}),
    };
    const url = `${this.options.apiBase}/accounts/${encodeURIComponent(this.options.accountId)}/email/sending/send`;
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch {
      // The request may have reached Cloudflare. The REST API has no idempotency key,
      // so a retry could send the email twice.
      throw new OutcomeUnknownError(
        "Cloudflare may have sent this email. Check before sending it again.",
      );
    }
    if (response.status >= 500)
      throw new OutcomeUnknownError(
        "Cloudflare may have sent this email. Check before sending it again.",
      );
    const parsed = responseSchema.safeParse(await readJson(response));
    if (!parsed.success) {
      if (response.ok)
        throw new OutcomeUnknownError(
          "Cloudflare returned an unreadable response. Check before sending it again.",
        );
      throw new CloudflareEmailError(
        response.status,
        0,
        "unknown",
        "Cloudflare rejected the email",
      );
    }
    const payload = parsed.data;
    if (!response.ok || !payload.success || !payload.result) {
      const first = payload.errors[0];
      throw new CloudflareEmailError(
        response.status,
        first?.code ?? 0,
        reasonOf(response.status, first?.code ?? 0),
        first?.message ?? `Cloudflare rejected the email (${response.status})`,
      );
    }
    return {
      messageId: payload.result.message_id,
      delivered: payload.result.delivered,
      queued: payload.result.queued,
      permanentBounces: payload.result.permanent_bounces,
      suppressed: payload.result.suppressed_recipients,
    };
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export type CloudflareRejectReason =
  | "invalid"
  | "recipient_suppressed"
  | "unauthorized"
  | "unavailable"
  | "plan_restricted"
  | "not_ready"
  | "throttled"
  | "unknown";

export function reasonOf(status: number, code: number): CloudflareRejectReason {
  if (code === 10205) return "recipient_suppressed";
  if (code === 10208) return "plan_restricted";
  if (code === 10206) return "not_ready";
  if (status === 429 || code === 10004) return "throttled";
  if (code === 10101 || code === 10103 || code === 10102) return "unauthorized";
  if ([10105, 10203, 10204, 10207].includes(code)) return "unavailable";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 400) return "invalid";
  return "unknown";
}
