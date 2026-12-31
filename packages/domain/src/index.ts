import { z } from "zod";

export type WorkspaceMode = "sample" | "live";
export type Section =
  | "today"
  | "chat"
  | "mail"
  | "calendar"
  | "browser"
  | "computer"
  | "files"
  | "activity"
  | "connections"
  | "ideas"
  | "goals"
  | "memories"
  | "watchlist"
  | "portfolio"
  | "notes"
  | "apps"
  | "settings"
  | "agent"
  | "channel"
  | "channels"
  | "agent-mail"
  | "account";

/**
 * 内置模型「积分不足」的约定标记。
 *
 * 服务端在余额不足、拒绝调用内置模型时，把该标记前置到下发给用户的错误文案
 * （单聊的 RUN_ERROR）或任务提问文案（后台任务的 waiting_input）里。前端识别到
 * 该标记后，展示「去充值 / 配置自己的模型」入口，并把标记从展示文案中剔除。
 * 服务端与前端共用同一常量，避免两端各自硬编码字符串导致口径漂移。
 */
export const CREDITS_EXHAUSTED_MARKER = "[CREDITS_EXHAUSTED]";

export interface Mail {
  id: string;
  threadId: string;
  from: string;
  sender: string;
  to: string[];
  subject: string;
  body: string;
  date: string;
  unread: boolean;
  label: string;
  attachments: string[];
}
export interface CalendarEvent {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  timeZone: string;
  location: string;
  description: string;
  attendees: string[];
}
export const calendarRangeSchema = z
  .object({
    timeMin: z.iso.datetime({ offset: true }),
    timeMax: z.iso.datetime({ offset: true }),
  })
  .refine(({ timeMin, timeMax }) => {
    const duration = Date.parse(timeMax) - Date.parse(timeMin);
    return duration > 0 && duration <= 366 * 86400000;
  }, "Calendar range must end after it starts and span at most 366 days");
export interface Artifact {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  pageCount: number;
  url: string;
  createdAt: string;
  source: string;
  parentId?: string;
  fields?: { name: string; value: string; type: "text" | "checkbox" | "unsupported" }[];
}
export type ResearchSpaceKind = "company" | "industry" | "portfolio" | "briefing" | "general";
export type ResearchSpaceStatus = "active" | "archived";
export interface ResearchSpace {
  id: string;
  title: string;
  summary: string;
  kind: ResearchSpaceKind;
  status: ResearchSpaceStatus;
  fileIds: string[];
  artifactIds: string[];
  deliverableIds: string[];
  createdAt: string;
  updatedAt: string;
}
export type DeliverableKind = "report" | "briefing" | "memo" | "review";
export type DeliverableStatus = "draft" | "approved" | "shareable" | "archived";
export interface Deliverable {
  id: string;
  title: string;
  summary: string;
  body: string;
  kind: DeliverableKind;
  status: DeliverableStatus;
  spaceId?: string;
  threadId?: string;
  fileIds: string[];
  artifactIds: string[];
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
  shareUrl?: string;
}
export const researchSpaceSchema = z.object({
  title: z.string().trim().min(1).max(80),
  summary: z.string().trim().max(280).default(""),
  kind: z.enum(["company", "industry", "portfolio", "briefing", "general"]).default("general"),
  status: z.enum(["active", "archived"]).default("active"),
  fileIds: z.array(z.string()).max(100).default([]),
  artifactIds: z.array(z.string()).max(100).default([]),
  deliverableIds: z.array(z.string()).max(100).default([]),
});
export const deliverableSchema = z.object({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(280).default(""),
  body: z.string().trim().min(1).max(60_000),
  kind: z.enum(["report", "briefing", "memo", "review"]).default("report"),
  status: z.enum(["draft", "approved", "shareable", "archived"]).default("draft"),
  spaceId: z.string().uuid().optional(),
  threadId: z.string().uuid().optional(),
  fileIds: z.array(z.string()).max(100).default([]),
  artifactIds: z.array(z.string()).max(100).default([]),
});
export interface BrowserSession {
  id: string;
  title: string;
  url: string;
  status: "idle" | "active" | "closed" | "error";
  updatedAt: string;
  previewUrl?: string;
  consoleUrl?: string;
}
export const emailDraftSchema = z.object({
  to: z.array(z.email()).min(1).max(50),
  cc: z.array(z.email()).max(50).default([]),
  bcc: z.array(z.email()).max(50).default([]),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(998)
    .refine((s) => !/[\r\n]/.test(s), "Subject must be a single line"),
  body: z.string().min(1).max(100000),
  attachmentIds: z.array(z.string()).max(10).default([]),
  threadId: z.string().optional(),
  replyToMessageId: z.string().optional(),
});
export const eventDraftSchema = z
  .object({
    calendarId: z.string().default("primary"),
    title: z.string().trim().min(1).max(500),
    start: z.string().min(1),
    end: z.string().min(1),
    allDay: z.boolean().default(false),
    timeZone: z.string().default("America/Los_Angeles"),
    location: z.string().max(2000).default(""),
    description: z.string().max(10000).default(""),
    attendees: z.array(z.email()).max(50).default([]),
  })
  .superRefine((value, ctx) => {
    if (
      !Number.isFinite(Date.parse(value.start)) ||
      !Number.isFinite(Date.parse(value.end)) ||
      Date.parse(value.end) <= Date.parse(value.start)
    ) {
      ctx.addIssue({ code: "custom", message: "End must be after a valid start", path: ["end"] });
    }
    const dateOnly = z.iso.date();
    const timed = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/;
    // Validate the calendar date separately so timed values can retain minute precision.
    const validTimestamp = (timestamp: string) =>
      value.allDay
        ? dateOnly.safeParse(timestamp).success
        : timed.test(timestamp) && dateOnly.safeParse(timestamp.slice(0, 10)).success;
    if (!validTimestamp(value.start) || !validTimestamp(value.end)) {
      ctx.addIssue({
        code: "custom",
        message: value.allDay
          ? "All-day events need valid date-only values"
          : "Timed events need valid date-times with an explicit offset",
        path: ["start"],
      });
    }
    try {
      new Intl.DateTimeFormat("en", { timeZone: value.timeZone });
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid time zone", path: ["timeZone"] });
    }
  });
/**
 * 凭据保险箱的「使用需确认」审批（P1）：模型不直接读明文，而是声明要使用某条凭据
 * 并给出用途，等待用户批准后由 `CredentialVaultService.reveal()` 解密注入，明文只在
 * 经审批的调用点短暂存在，不落库、不进工具输入输出。
 */
export const credentialUseSchema = z.object({
  credentialId: z.string().min(1),
  /** 审批界面展示的凭据名（冗余一份，避免审批时还需回查保险箱）。 */
  name: z.string().trim().min(1).max(80),
  /** 模型声明本次使用的目的，供用户判断是否放行。 */
  purpose: z.string().trim().min(1).max(500),
});

export const proposalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("email.send"), data: emailDraftSchema }),
  z.object({ kind: z.literal("calendar.create"), data: eventDraftSchema }),
  z.object({
    kind: z.literal("calendar.update"),
    data: eventDraftSchema.and(z.object({ eventId: z.string().min(1) })),
  }),
  z.object({
    kind: z.literal("calendar.delete"),
    data: z.object({ calendarId: z.string(), eventId: z.string().min(1), title: z.string() }),
  }),
  z.object({ kind: z.literal("credential.use"), data: credentialUseSchema }),
]);
export type EmailDraft = z.infer<typeof emailDraftSchema>;
export type EventDraft = z.infer<typeof eventDraftSchema>;
export type ProposalInput = z.infer<typeof proposalSchema>;
/** Google 专属的 action 输入（排除保险箱审批 `credential.use`）。 */
export type GoogleActionInput = Exclude<ProposalInput, { kind: "credential.use" }>;
export interface ActionProposal {
  target?: CalendarEvent;
  targetVersion?: string;
  taskId?: string;
  account?: string;
  connectionId?: string;
  id: string;
  title: string;
  kind: ProposalInput["kind"];
  data: Record<string, unknown>;
  status:
    | "awaiting_review"
    | "executing"
    | "succeeded"
    | "failed"
    | "outcome_unknown"
    | "denied"
    | "cancelled"
    | "expired";
  hash: string;
  createdAt: string;
  expiresAt: string;
  result?: string;
  error?: string;
}
export interface ActivityEntry {
  id: string;
  title: string;
  detail: string;
  date: string;
  status: string;
  actionId?: string;
}
export interface Connection {
  id: string;
  name: string;
  status: "connected" | "disconnected" | "sample" | "unconfigured" | "unavailable";
  account?: string;
  capabilities: string[];
}
export interface CapabilityInstall {
  id: string;
  type: "plugins" | "skills" | "connectors";
  installedAt: string;
}
export interface Workspace {
  mode: WorkspaceMode;
  profile: { name: string; email: string; avatarUrl?: string };
  mail: Mail[];
  events: CalendarEvent[];
  files: Artifact[];
  researchSpaces: ResearchSpace[];
  deliverables: Deliverable[];
  browsers: BrowserSession[];
  actions: ActionProposal[];
  activity: ActivityEntry[];
  connections: Connection[];
  installedCapabilities: CapabilityInstall[];
  runtime: {
    provider: "sample" | "model" | "openbot";
    configured: boolean;
    openbotConfigured: boolean;
    richThreads?: boolean;
    /** The `provider/model-id` currently in use, when one is set. */
    model?: string;
    modelSource?: "personal" | "server" | "none";
    modelLabels?: Record<string, string>;
    /** Providers the app may switch to, each with its curated model IDs. Empty when switching does not apply. */
    modelOptions?: { provider: string; label: string; models: string[] }[];
  };
}

/** Provider-independent boundary: OpenBot/AG-UI runs never dictate presentation. */
export interface ExecutionBackend {
  readonly kind: "standalone" | "openbot";
  readonly capabilities: readonly string[];
  health(): Promise<{ available: boolean; detail: string }>;
}

export type {
  AgentMailAddressChange,
  AgentMailAttachment,
  AgentMailbox,
  AgentMailboxListResponse,
  AgentMailboxPatch,
  AgentMailDecision,
  AgentMailMessage,
  AgentMailMessageStatus,
  AgentMailReplyInput,
  AgentMailSendInput,
  AgentMailStatusResponse,
  AgentMailThread,
  AgentMailThreadMessagesResponse,
  AgentMailThreadView,
} from "./agent-mail.ts";
export {
  agentMailAddressChangeSchema,
  agentMailboxPatchSchema,
  agentMailDecisionSchema,
  agentMailReplySchema,
  agentMailSendSchema,
  normalizeAgentMailAddress,
} from "./agent-mail.ts";
export type {
  AgentActionActor,
  AgentActionKind,
  AgentActionLogEntry,
  AgentActionOutcome,
  AgentActionQuery,
  AgentActionRefs,
  AgentActionTarget,
} from "./audit.ts";
export { AGENT_ACTION_KINDS, AGENT_ACTION_LABELS, agentActionQuerySchema } from "./audit.ts";
export type { BuiltinAgentKey } from "./builtin-agents.ts";
export { BUILTIN_AGENT_KEYS, builtinMarketSourceFor } from "./builtin-agents.ts";
export type {
  Channel,
  ChannelAvatarId,
  ChannelHistoryPage,
  ChannelInput,
  ChannelMessage,
  ChannelMessageInput,
  ChannelUpdate,
} from "./channel.ts";
export {
  CHANNEL_AVATARS,
  channelHistoryPage,
  channelHistoryPageSize,
  channelInputSchema,
  channelMessageInputSchema,
  channelUpdateSchema,
  DEFAULT_CHANNEL_AVATAR,
  isChannelAvatarId,
  normalizeChannelAvatar,
} from "./channel.ts";
export type { ComputerCommand, ComputerDirectory, ComputerSnapshot } from "./computer.ts";
export type {
  DossierFields,
  DossierSource,
  DossierStage,
  EventCalendarItem,
  EventCalendarKind,
  EventCalendarStatus,
  SymbolDossier,
} from "./dossier.ts";
export {
  dossierFieldsSchema,
  dossierSourceSchema,
  dossierStageSchema,
  eventCalendarItemSchema,
  eventCalendarKindSchema,
  eventCalendarStatusSchema,
  symbolDossierSchema,
} from "./dossier.ts";
export type { Filing, FilingList } from "./filings.ts";
export type {
  EventCandidateInput,
  EventDecision,
  EventFeedItem,
  EventPrefilter,
  EventType,
  FeedFeedbackInput,
  InvestorMutedTopic,
  SignalBreach,
  SuggestedMonitor,
  ThesisEvidenceInput,
  ThesisSignal,
  ThesisSignalResult,
  ThesisSignalState,
  ThesisSnapshot,
  ThesisVerdict,
  TrackingItemKind,
  TrackingPlan,
  TrackingPlanItem,
} from "./investor.ts";
export {
  EVENT_TYPE_LABELS,
  EVENT_TYPES,
  eventCandidateSchema,
  feedFeedbackSchema,
  thesisEvidenceInputSchema,
  thesisSignalSchema,
} from "./investor.ts";
export type { LingwuBotConfig } from "./lingwu-bot.ts";
export { LINGWU_BOT_SHAPES, lingwuBotSchema } from "./lingwu-bot.ts";
export type {
  OrchestrationNode,
  OrchestrationNodeStatus,
  OrchestrationPlan,
  OrchestrationPlanInput,
  OrchestrationPlanStatus,
} from "./orchestration.ts";
export { ORCHESTRATION_REQUIRED_MARKER } from "./orchestration.ts";
export type { ParsedSkill, ParseSkillOptions } from "./skill-markdown.ts";
export {
  parseSkillMarkdown,
  SkillMarkdownError,
  skillNameFromFile,
} from "./skill-markdown.ts";
export type {
  EffectiveSkillsResponse,
  EffectiveSkillView,
  PinnedMode,
  PinnedPreviewResponse,
  PinnedPreviewSection,
  SkillFileRef,
  SkillOrigin,
} from "./skills.ts";
export { PINNED_LIMIT_AGENT, PINNED_LIMIT_CHANNEL } from "./skills.ts";
