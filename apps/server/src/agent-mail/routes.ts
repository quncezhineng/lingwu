import { Hono } from "hono";
import { z } from "zod";
import {
  agentMailAddressChangeSchema,
  agentMailboxPatchSchema,
  agentMailDecisionSchema,
  agentMailReplySchema,
  agentMailSendSchema,
} from "../../../../packages/domain/src/agent-mail.ts";
import { AppError } from "../errors.ts";
import { normalizeHeaders } from "./provider.ts";
import type { AgentMailService } from "./service.ts";

type Env = { Variables: { owner: string } };

const threadQuerySchema = z.object({
  mailboxId: z.string().trim().min(1).max(128).optional(),
  state: z.enum(["open", "quarantined", "archived"]).optional(),
});

/**
 * 邮件服务商 Webhook（不走用户登录态，靠 Provider 验签）。
 * 必须在 `/api/*` 鉴权中间件之前注册；同时全局 bodyLimit 会放宽到入站上限。
 */
function webhookEventType(rawBody: string): string | undefined {
  try {
    const payload = JSON.parse(rawBody) as { type?: unknown };
    return typeof payload.type === "string" ? payload.type : undefined;
  } catch {
    return undefined;
  }
}

export function agentMailWebhookRoutes(app: Hono<Env>, service: AgentMailService): void {
  // 单 Webhook 套餐（当前 Resend 套餐只允许一个端点）用同一个签名密钥接收全部事件。
  app.post("/api/agent-mail/webhook", async (c) => {
    const raw = await c.req.text();
    const headers = normalizeHeaders(c.req.raw.headers);
    const result =
      webhookEventType(raw) === "email.received"
        ? await service.handleWebhookInbound(raw, headers)
        : await service.handleWebhookEvents(raw, headers);
    return c.json(result.body, result.status as 200);
  });
  app.post("/api/agent-mail/inbound", async (c) => {
    const raw = await c.req.text();
    const headers = normalizeHeaders(c.req.raw.headers);
    const result = await service.handleWebhookInbound(raw, headers);
    return c.json(result.body, result.status as 200);
  });
  app.post("/api/agent-mail/events", async (c) => {
    const raw = await c.req.text();
    const headers = normalizeHeaders(c.req.raw.headers);
    const result = await service.handleWebhookEvents(raw, headers);
    return c.json(result.body, result.status as 200);
  });
}

/** 用户登录态接口，挂载在 `/api/agent-mail`，挂载点在 `/api/*` 鉴权中间件之后。 */
export function agentMailRoutes(service: AgentMailService): Hono<Env> {
  const app = new Hono<Env>();
  const requireEnabled = () => {
    if (!service.enabled) throw new AppError("Agent mail is disabled", 404, "AGENT_MAIL_DISABLED");
  };

  app.get("/status", (c) => c.json(service.status()));

  app.get("/mailboxes", async (c) => {
    const status = service.status();
    if (!status.enabled)
      return c.json({
        enabled: false,
        domain: status.domain,
        providerReady: status.providerReady,
        killSwitch: status.killSwitch,
        mailboxes: [],
      });
    const mailboxes = await service.listMailboxes(c.get("owner"));
    return c.json({
      enabled: true,
      domain: status.domain,
      providerReady: status.providerReady,
      killSwitch: status.killSwitch,
      mailboxes,
    });
  });

  app.patch("/mailboxes/:id", async (c) => {
    requireEnabled();
    const patch = agentMailboxPatchSchema.parse(await c.req.json());
    return c.json(await service.patchMailbox(c.get("owner"), c.req.param("id"), patch));
  });

  app.post("/mailboxes/:id/address", async (c) => {
    requireEnabled();
    const input = agentMailAddressChangeSchema.parse(await c.req.json());
    return c.json(await service.changeAddress(c.get("owner"), c.req.param("id"), input.localPart));
  });

  app.get("/threads", async (c) => {
    requireEnabled();
    const query = threadQuerySchema.parse({
      mailboxId: c.req.query("mailboxId"),
      state: c.req.query("state"),
    });
    return c.json({ threads: await service.listThreads(c.get("owner"), query) });
  });

  app.get("/threads/:id/messages", async (c) => {
    requireEnabled();
    return c.json(await service.getThreadMessages(c.get("owner"), c.req.param("id")));
  });

  app.post("/threads/:id/read", async (c) => {
    requireEnabled();
    return c.json(await service.markThreadRead(c.get("owner"), c.req.param("id")));
  });

  app.post("/threads/:id/archive", async (c) => {
    requireEnabled();
    return c.json(await service.archiveThread(c.get("owner"), c.req.param("id")));
  });

  app.post("/threads/:id/reply", async (c) => {
    requireEnabled();
    const input = agentMailReplySchema.parse(await c.req.json());
    const draft = await service.replyDraft(c.get("owner"), c.req.param("id"), input);
    return c.json(draft, 201);
  });

  app.post("/messages/:id/decide", async (c) => {
    requireEnabled();
    const input = agentMailDecisionSchema.parse(await c.req.json());
    return c.json(await service.decideMessage(c.get("owner"), c.req.param("id"), input));
  });

  app.post("/send", async (c) => {
    requireEnabled();
    const input = agentMailSendSchema.parse(await c.req.json());
    const draft = await service.sendNew(c.get("owner"), input);
    return c.json(draft, 201);
  });

  app.get("/attachments/:messageId/:attachmentId", async (c) => {
    requireEnabled();
    const { attachment, bytes } = await service.readAttachment(
      c.get("owner"),
      c.req.param("messageId"),
      c.req.param("attachmentId"),
    );
    c.header("Content-Type", attachment.mime || "application/octet-stream");
    c.header("X-Content-Type-Options", "nosniff");
    c.header(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`,
    );
    return c.body(bytes);
  });

  return app;
}
