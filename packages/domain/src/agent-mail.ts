import { z } from "zod";

/** 智能体邮箱（每个智能体至多一个活跃邮箱）。 */
export interface AgentMailbox {
  id: string;
  owner: string;
  /** = agent-space agents[].id */
  agentId: string;
  /** local@domain，全局唯一 */
  address: string;
  localPart: string;
  /** 默认 = 智能体名；发信 From 显示名 */
  displayName: string;
  status: "active" | "paused" | "disabled" | "deleted";
  inboundPolicy: "allowlist" | "open" | "disabled";
  replyMode: "draft" | "auto" | "off";
  /** replyMode=auto 时，仅对这些发件人自动发送回复。 */
  autoReplyAllowlist: string[];
  notify: boolean;
  allowlist: string[];
  blocklist: string[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

/** 邮件线程。 */
export interface AgentMailThread {
  id: string;
  mailboxId: string;
  agentId: string;
  subject: string;
  participants: string[];
  state: "open" | "quarantined" | "archived";
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
  /** 用户最近一次打开会话阅读的时间；用于计算未读来信。 */
  lastReadAt?: string;
  /** 软删除（回收站）时间；仅 state=archived 时存在。 */
  archivedAt?: string;
}

export type AgentMailMessageStatus =
  | "received"
  | "quarantined"
  | "accepted"
  | "dispatched"
  | "processing"
  | "drafted"
  | "awaiting_approval"
  | "sent"
  | "failed"
  | "bounced"
  | "ignored"
  | "rejected";

export interface AgentMailAttachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  blobKey: string;
}

/** 单封邮件（inbound / outbound / draft）。 */
export interface AgentMailMessage {
  id: string;
  threadId: string;
  mailboxId: string;
  direction: "inbound" | "outbound" | "draft";
  status: AgentMailMessageStatus;
  providerMessageId?: string;
  rfcMessageId?: string;
  inReplyTo?: string;
  references: string[];
  from: string;
  to: string[];
  cc: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  attachments: AgentMailAttachment[];
  /** 入站认证结果（SPF/DKIM/DMARC）。 */
  auth?: { spf?: string; dkim?: string; dmarc?: string };
  /** Prompt Injection 风险分（0–100）。 */
  injectionScore?: number;
  injectionFlags?: string[];
  /** 触发/关联的 AgentTask。 */
  taskId?: string;
  actionId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
}

/** 线程列表附带的摘要（服务端计算，不落库）。 */
export interface AgentMailThreadView extends AgentMailThread {
  lastMessageDirection?: AgentMailMessage["direction"];
  lastMessageStatus?: AgentMailMessageStatus;
  lastMessagePreview?: string;
  /** 待批准草稿数 + 待处理的隔离邮件数。 */
  pendingCount: number;
  /** 用户尚未阅读的入站邮件数（回收站线程恒为 0）。 */
  unreadCount: number;
}

export interface AgentMailboxListResponse {
  enabled: boolean;
  domain: string;
  providerReady: boolean;
  killSwitch: boolean;
  mailboxes: AgentMailbox[];
}

export interface AgentMailThreadMessagesResponse {
  thread: AgentMailThread;
  messages: AgentMailMessage[];
}

export interface AgentMailStatusResponse {
  enabled: boolean;
  domain: string;
  provider: string;
  providerReady: boolean;
  killSwitch: boolean;
}

export const agentMailboxPatchSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  status: z.enum(["active", "paused", "disabled"]).optional(),
  inboundPolicy: z.enum(["allowlist", "open", "disabled"]).optional(),
  replyMode: z.enum(["draft", "auto", "off"]).optional(),
  autoReplyAllowlist: z.array(z.email()).max(100).optional(),
  notify: z.boolean().optional(),
  allowlist: z.array(z.email()).max(100).optional(),
  blocklist: z.array(z.email()).max(100).optional(),
});
export type AgentMailboxPatch = z.infer<typeof agentMailboxPatchSchema>;

export const agentMailAddressChangeSchema = z.object({
  localPart: z.string().trim().min(3, "地址至少 3 个字符").max(32, "地址最多 32 个字符"),
});
export type AgentMailAddressChange = z.infer<typeof agentMailAddressChangeSchema>;

export const agentMailReplySchema = z.object({
  text: z.string().trim().min(1).max(100_000),
  html: z.string().max(400_000).optional(),
  subject: z.string().trim().min(1).max(300).optional(),
});
export type AgentMailReplyInput = z.infer<typeof agentMailReplySchema>;

export const agentMailSendSchema = z.object({
  mailboxId: z.string().min(1).max(128),
  to: z.array(z.email()).min(1).max(20),
  cc: z.array(z.email()).max(20).optional(),
  bcc: z.array(z.email()).max(20).optional(),
  subject: z.string().trim().min(1).max(300),
  text: z.string().trim().min(1).max(100_000),
  html: z.string().max(400_000).optional(),
});
export type AgentMailSendInput = z.infer<typeof agentMailSendSchema>;

export const agentMailDecisionSchema = z.object({
  decision: z.enum(["approve", "deny", "release", "block", "ignore"]),
  /** approve 时可选：先在服务端改草稿正文再发送。 */
  text: z.string().trim().min(1).max(100_000).optional(),
});
export type AgentMailDecision = z.infer<typeof agentMailDecisionSchema>;

/** 正常邮件地址（大小写规范化）。 */
export function normalizeAgentMailAddress(raw: string): string {
  return raw.trim().toLowerCase();
}
