import { randomUUID } from "node:crypto";
import {
  type ActionProposal,
  type EmailDraft,
  type EmailReceipt,
  emailDraftSchema,
} from "../../../packages/domain/src/index.ts";
import {
  CloudflareEmailClient,
  CloudflareEmailError,
  type CloudflareRejectReason,
} from "../../../packages/integrations/src/cloudflare-email.ts";
import { OutcomeUnknownError } from "../../../packages/integrations/src/google.ts";
import { addressForAgent, ownedAgent, viewOf } from "./agent-mail/addresses.ts";
import { AGENT_MAIL_SLUG, agentConnectorAllowed } from "./agent-mail/permissions.ts";
import {
  type QuotaTicket,
  recordContacts,
  releaseQuota,
  suppress,
  suppressedAmong,
  takeQuota,
} from "./agent-mail/quota.ts";
import { agentMailConfig, type Config } from "./config.ts";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import type { Files } from "./files.ts";
import { providerFailure } from "./log.ts";

/** Who asked for the proposal. Bot mailboxes only accept a person's direct request. */
export type ProposalOrigin = "chat" | "client" | "task";
export type ProposalContext = { origin?: ProposalOrigin; agentId?: string };

export type ResolvedSender = {
  provider: "agentmail";
  connectionId: string;
  account: string;
  agentId: string;
};

export type MailAuditEvent =
  | "agentmail_propose"
  | "agentmail_send"
  | "agentmail_denied"
  | "agentmail_claim"
  | "agentmail_retire";

export interface MailSenderRegistry {
  /** Decide the sending identity for a bot-mailbox draft, or refuse it. */
  resolve(owner: string, draft: EmailDraft, context: ProposalContext): Promise<ResolvedSender>;
  /** Re-check, right before approval, that the identity and permission still hold. */
  verify(owner: string, proposal: ActionProposal): Promise<void>;
  /** Reserve today's quota once the approval is claimed and before anything is sent. */
  reserve(owner: string, proposal: ActionProposal): Promise<QuotaTicket>;
  execute(
    owner: string,
    proposal: ActionProposal,
    ticket: QuotaTicket,
  ): Promise<{ text: string; receipt: EmailReceipt }>;
}

type Deps = {
  db: Store;
  config: Config;
  files: Pick<Files, "get" | "bytes">;
  audit?: (owner: string, event: MailAuditEvent, metadata: Record<string, unknown>) => void;
  /** Injected in tests; the live client talks to the Cloudflare REST API. */
  fetch?: typeof fetch;
  now?: () => number;
};

const REJECTIONS: Record<CloudflareRejectReason, string> = {
  invalid: "The email content was not accepted. Check the recipients, subject and attachments.",
  recipient_suppressed: "A recipient is blocked from receiving bot email.",
  unauthorized: "The bot mailbox connection is unavailable right now.",
  unavailable: "The bot mailbox connection is unavailable right now.",
  plan_restricted: "Bot email can only reach verified addresses on the current plan.",
  not_ready: "The sending domain is still being set up. Try again later.",
  throttled: "Bot email is sending too fast right now. Try again later.",
  unknown: "The email was not sent. Try again later.",
};

function recipientsOf(draft: EmailDraft): string[] {
  return [...draft.to, ...draft.cc, ...draft.bcc];
}

export function createMailSenders(deps: Deps): MailSenderRegistry {
  const settings = () => agentMailConfig(deps.config);
  const audit = (owner: string, event: MailAuditEvent, metadata: Record<string, unknown>) => {
    try {
      deps.audit?.(owner, event, metadata);
    } catch {
      // Audit is a side channel; it never blocks sending.
    }
  };

  async function identity(owner: string, agentId: string) {
    const agent = await ownedAgent(deps.db, owner, agentId);
    if (!agent) throw new AppError("This bot no longer exists.", 404, "agent_not_found");
    if (
      !(await agentConnectorAllowed(
        deps.db,
        owner,
        agentId,
        AGENT_MAIL_SLUG,
        deps.config.connectorAgentScopeEnforced ?? false,
      ))
    )
      throw new AppError(
        "This bot is not assigned the bot mailbox connection. Assign it on the bot's connections page.",
        403,
        "agentmail_not_assigned",
      );
    const row = await addressForAgent(deps.db, owner, agentId);
    if (row?.status !== "active")
      throw new AppError(
        "This bot has no active email address. Claim one on the bot's connections page.",
        403,
        "agentmail_no_address",
      );
    return { agent, address: viewOf(settings(), row) };
  }

  async function checkRecipients(owner: string, draft: EmailDraft) {
    const recipients = recipientsOf(draft);
    if (recipients.length > settings().maxRecipients)
      throw new AppError(
        `Bot email can reach at most ${settings().maxRecipients} recipients at a time.`,
        400,
        "agentmail_too_many_recipients",
      );
    const blocked = await suppressedAmong(deps.db, owner, recipients);
    if (blocked.length)
      throw new AppError(
        `These recipients bounced or blocked earlier bot email: ${blocked.join(", ")}`,
        409,
        "agentmail_recipient_suppressed",
      );
  }

  function refuse(owner: string, code: string, error: AppError): never {
    audit(owner, "agentmail_denied", { code });
    throw error;
  }

  return {
    async resolve(owner, draft, context) {
      const sender = draft.sender;
      if (!sender) throw new AppError("This draft has no bot sender.", 400);
      if (!settings().enabled)
        refuse(
          owner,
          "disabled",
          new AppError("Bot email is not available.", 404, "agentmail_disabled"),
        );
      if (context.origin !== "chat" && context.origin !== "client")
        refuse(
          owner,
          "chat_only",
          new AppError(
            "Bot email can only be drafted when you ask for it in a direct chat.",
            403,
            "agentmail_chat_only",
          ),
        );
      if (context.origin === "chat" && context.agentId !== sender.agentId)
        refuse(
          owner,
          "agent_mismatch",
          new AppError(
            "A bot can only draft from its own address.",
            403,
            "agentmail_agent_mismatch",
          ),
        );
      if (draft.threadId || draft.replyToMessageId)
        throw new AppError(
          "Replies from a bot mailbox are not supported yet.",
          400,
          "reply_not_supported",
        );
      const { address } = await identity(owner, sender.agentId);
      await checkRecipients(owner, draft);
      audit(owner, "agentmail_propose", {
        agentId: sender.agentId,
        from: address.from,
        recipients: recipientsOf(draft).length,
      });
      return {
        provider: "agentmail",
        connectionId: `agentmail:${address.key}`,
        account: address.from,
        agentId: sender.agentId,
      };
    },

    async verify(owner, proposal) {
      if (!settings().enabled)
        throw new AppError("Bot email is not available.", 404, "agentmail_disabled");
      const draft = emailDraftSchema.parse(proposal.data);
      const agentId = draft.sender?.agentId;
      if (!agentId || agentId !== proposal.senderAgentId)
        throw new AppError("This review lost its sender. Prepare a new email.", 409);
      const { address } = await identity(owner, agentId);
      if (`agentmail:${address.key}` !== proposal.connectionId || address.from !== proposal.account)
        throw new AppError(
          "This bot's address changed. Prepare a new email from its current address.",
          409,
          "agentmail_address_changed",
        );
      await checkRecipients(owner, draft);
    },

    async reserve(owner, proposal) {
      const draft = emailDraftSchema.parse(proposal.data);
      return takeQuota(
        deps.db,
        settings(),
        owner,
        proposal.senderAgentId ?? "",
        recipientsOf(draft),
        deps.now?.() ?? Date.now(),
      );
    },

    async execute(owner, proposal, ticket) {
      const draft = emailDraftSchema.parse(proposal.data);
      const { agent, address } = await identity(owner, proposal.senderAgentId ?? "").catch(
        async (error: unknown) => {
          await releaseQuota(deps.db, owner, ticket);
          throw error;
        },
      );
      const config = settings();
      const recipients = recipientsOf(draft);
      if (!config.cfAccountId || !config.cfToken) {
        if (deps.config.mode !== "sample") {
          await releaseQuota(deps.db, owner, ticket);
          throw new Error("The bot mailbox connection is not configured.");
        }
        const id = randomUUID();
        await deps.db.put(owner, "mail", {
          id,
          threadId: id,
          sender: agent.name,
          from: address.from,
          to: draft.to,
          subject: draft.subject,
          body: draft.body,
          date: new Date().toISOString(),
          unread: false,
          label: "Sent · bot · local",
          attachments: draft.attachmentIds,
        });
        await recordContacts(deps.db, owner, recipients);
        const receipt: EmailReceipt = {
          messageId: id,
          delivered: recipients,
          queued: [],
          permanentBounces: [],
          suppressed: [],
        };
        audit(owner, "agentmail_send", { actionId: proposal.id, local: true });
        return { text: `Saved to local sent mail from ${address.from} · ${id}`, receipt };
      }
      const attachments = await Promise.all(
        draft.attachmentIds.map(async (id) => {
          const file = await deps.files.get(owner, id);
          return {
            name: file.name,
            mimeType: file.mimeType,
            bytes: await deps.files.bytes(owner, id),
          };
        }),
      ).catch(async (error: unknown) => {
        await releaseQuota(deps.db, owner, ticket);
        throw error;
      });
      const client = new CloudflareEmailClient({
        apiBase: config.apiBase,
        accountId: config.cfAccountId,
        token: config.cfToken,
        timeoutMs: config.timeoutMs,
        fetch: deps.fetch,
      });
      let result: Awaited<ReturnType<CloudflareEmailClient["send"]>>;
      try {
        result = await client.send({
          from: { address: address.from, name: `${agent.name}（灵悟）` },
          to: draft.to,
          cc: draft.cc,
          bcc: draft.bcc,
          replyTo: address.replyTo,
          subject: draft.subject,
          text: draft.body,
          attachments,
          headers: { "X-Lingwu-Action-Id": proposal.id },
        });
      } catch (error) {
        providerFailure(
          error instanceof CloudflareEmailError &&
            (error.reason === "unauthorized" || error.reason === "unavailable")
            ? "[ALERT] agentmail send"
            : "agentmail send",
          error,
        );
        if (error instanceof CloudflareEmailError) {
          await releaseQuota(deps.db, owner, ticket);
          audit(owner, "agentmail_send", {
            actionId: proposal.id,
            ok: false,
            status: error.status,
            code: error.code,
          });
          throw new Error(REJECTIONS[error.reason]);
        }
        if (!(error instanceof OutcomeUnknownError)) {
          await releaseQuota(deps.db, owner, ticket);
          throw error;
        }
        audit(owner, "agentmail_send", { actionId: proposal.id, ok: false, outcomeUnknown: true });
        throw error;
      }
      const receipt: EmailReceipt = {
        messageId: result.messageId,
        delivered: result.delivered,
        queued: result.queued,
        permanentBounces: result.permanentBounces,
        suppressed: result.suppressed,
      };
      if (receipt.permanentBounces.length)
        await suppress(deps.db, owner, receipt.permanentBounces, "permanent_bounce", proposal.id);
      if (receipt.suppressed.length)
        await suppress(deps.db, owner, receipt.suppressed, "suppressed", proposal.id);
      await recordContacts(deps.db, owner, [...receipt.delivered, ...receipt.queued]);
      audit(owner, "agentmail_send", {
        actionId: proposal.id,
        ok: true,
        messageId: receipt.messageId,
        delivered: receipt.delivered.length,
        queued: receipt.queued.length,
        permanentBounces: receipt.permanentBounces.length,
        suppressed: receipt.suppressed.length,
      });
      const skipped = receipt.permanentBounces.length + receipt.suppressed.length;
      const parts = [`Sent from ${address.from} · ${receipt.messageId}`];
      if (receipt.queued.length) parts.push(`${receipt.queued.length} queued`);
      if (skipped) parts.push(`${skipped} bounced or blocked`);
      return { text: parts.join(" · "), receipt };
    },
  };
}
