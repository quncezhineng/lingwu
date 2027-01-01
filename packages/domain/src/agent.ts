import { z } from "zod";
import { thesisSignalSchema } from "./investor.ts";
import { CURRENCY_CODES, type MonitorCurrency } from "./monitor-currency.ts";

export { CURRENCY_CODES, type MonitorCurrency } from "./monitor-currency.ts";

export type TaskStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_input"
  | "scheduled"
  | "paused"
  | "succeeded"
  | "failed"
  | "cancelled";

/**
 * 任务级默认超时（毫秒）。AgentTask.deadlineAt 为空时按 kind 兜底。
 * 只对「一次领取 → 执行 → 结束」的一次性任务启用：
 * - 研究/文档/简报等重活给 30 分钟；
 * - agent / finance / plan 等常规任务给 15 分钟。
 * monitor 不在此表内：它是周期性任务，靠 nextRunAt + 自有状态机循环，
 * 任务级 deadline 会误杀其 scheduled 循环（见 monitor-recovery 回归）。
 * 只有正在 running 且已过期的任务才会被 worker 判超时置 failed；
 * 排队（queued/scheduled）期间不计时，deadline 从首次 claim 起算。
 */
export const TASK_DEFAULT_TIMEOUT_MS: Readonly<Partial<Record<AgentTask["kind"], number>>> = {
  market_briefing: 30 * 60_000,
  research: 30 * 60_000,
  document: 30 * 60_000,
  finance: 15 * 60_000,
  plan: 15 * 60_000,
  agent: 15 * 60_000,
};

/**
 * 任务因「租约丢失 / 进程中断」被重新入队的最大次数。
 *
 * 超过后 worker 直接判失败，避免同一任务无限「执行 → 中断 → 重入队」占用调度位。
 *
 * 注意：此计数存放在 `AgentTask.state.reentryCount`，与 `attempts` 字段**解耦**——
 * `attempts` 会被 monitor 等周期性任务的 `scheduled` 循环天然累积（每次 claim +1），
 * 语义是「执行次数」而非「失败重试次数」，不能用于重试上限判定（见 monitor-recovery 回归）。
 * 只有 worker 在 `catch` 分支真正把 running 任务降级回 `queued` 时才递增 `reentryCount`。
 */
export const TASK_MAX_REENTRIES = 3;
export interface Evidence {
  id: string;
  kind: "mail" | "file" | "web" | "user";
  title: string;
  excerpt: string;
  url?: string;
}
export interface TaskStep {
  id: string;
  title: string;
  status: "pending" | "running" | "succeeded" | "failed" | "waiting";
  detail?: string;
}
export interface AgentTask {
  id: string;
  title: string;
  prompt: string;
  kind: "agent" | "document" | "monitor" | "finance" | "plan" | "market_briefing" | "research";
  status: TaskStatus;
  /** 发起该任务的对话 threadId（对话内 delegate_task 创建的任务才有；独立入口创建的任务为空）。 */
  threadId?: string;
  goalId?: string;
  milestoneId?: string;
  plan: TaskStep[];
  evidence: Evidence[];
  input: Record<string, unknown>;
  state: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  /** 任务首次进入队列的时间（不可变，ISO 字符串）。Worker 按它严格 FIFO 拾取；
   *  暂停/恢复不修改它，因此任务恢复后仍保持原队列位置；旧数据缺省回退 createdAt。 */
  enqueuedAt?: string;
  nextRunAt?: string;
  leaseId?: string | null;
  leaseUntil?: string | null;
  /** 任务级超时（ISO 字符串）。Worker 对 running 且已过期的任务直接置 failed，
   *  不再无限占用执行位；空值表示不启用超时（如旧数据、人工复核任务）。 */
  deadlineAt?: string | null;
  attempts: number;
  actionId?: string | null;
  result?: string;
  error?: string | null;
  question?: string;
  artifactIds: string[];
  /** 编排上下文：归属哪个编排计划、由谁委派、派给哪个 Agent（多 Agent 编排 M2）。 */
  orchestrationId?: string;
  parentTaskId?: string;
  delegatedBy?: string;
  assignedAgent?: string;
  /** 终态结果已发布（发过通知、沉淀过记忆）的标记。维护任务据此跳过，避免重复拉取与重发。 */
  publishedAt?: string;
}
export interface RunEvent {
  id: string;
  taskId: string;
  date: string;
  kind: "plan" | "step" | "observation" | "approval" | "result" | "error" | "status";
  title: string;
  detail: string;
}
export interface Goal {
  id: string;
  title: string;
  description: string;
  category: string;
  status: "active" | "paused" | "completed";
  milestones: { id: string; title: string; done: boolean; completedAt?: string }[];
  createdAt: string;
}
export interface Monitor {
  id: string;
  taskId: string;
  /** Optional goal context. A reminder remains a Monitor; this only groups it in the UI. */
  goalId?: string;
  milestoneId?: string;
  /** Optional Agent ownership (= agentSpaceSchema.agents[].id). The reminder shows on that Agent's task board. */
  agentId?: string;
  title: string;
  /** 用户希望关注的内容；为空时回退到触发条件文案。 */
  description?: string;
  url: string;
  condition: "change" | "contains" | "price_below";
  value: string;
  /** Currency of the threshold; no FX conversion is performed. Optional for legacy rules. */
  currency?: MonitorCurrency;
  intervalMinutes: number;
  /** interval 按分钟轮询；daily / weekly 在指定时间运行。 */
  schedule?: "interval" | "daily" | "weekly";
  /** Asia/Shanghai 时区的 HH:mm。 */
  timeOfDay?: string;
  /** 1=周一，7=周日；仅 weekly 使用。 */
  weekday?: number;
  status: "active" | "paused" | "stopped";
  nextCheckAt: string;
  lastCheckedAt?: string;
  lastValue?: string;
  lastHash?: string;
  error?: string;
  checks: number;
}
export interface Idea {
  id: string;
  title: string;
  reason: string;
  evidence: Evidence[];
  prompt: string;
  kind: AgentTask["kind"];
  input: Record<string, unknown>;
  status: "new" | "dismissed" | "accepted";
  taskId?: string;
  createdAt: string;
}
/** Demo 投资偏好页固定使用多类记忆，值直接作为稳定的持久化契约。 */
export const MEMORY_CATEGORIES = [
  "投资目标",
  "风险偏好",
  "关注领域",
  "分析习惯",
  "关注标的",
  "复盘教训",
] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export const DEFAULT_MEMORY_CATEGORY: MemoryCategory = "投资目标";
export interface AgentMemory {
  id: string;
  text: string;
  source: string;
  createdAt: string;
  /** 旧版记忆没有分类；界面读取时回退到默认分类。 */
  category?: MemoryCategory;
  updatedAt?: string;
}

// ─── 多 Agent 记忆系统（M1）───

/** 记忆类型：事实 / 投研论点 / 分析过程 / 投融资决策。 */
export type MemoryKind = "fact" | "thesis" | "analysis" | "decision";

/** 投研术语：结构化字段，供召回 / 筛选 / 分析复用。 */
export interface FinanceTerms {
  assetClass?: "股票" | "债券" | "基金" | "外汇" | "大宗商品" | "数字资产" | "RWA";
  market?: "US" | "CN" | "HK";
  symbol?: string;
  sector?: string;
  strategy?: string;
  timeHorizon?: string;
  valuation?: string;
  riskLevel?: "低" | "中" | "高";
}

/** 个人投融资习惯：针对「投融资决策」记忆的固定术语。 */
export interface DealHabits {
  stage?: "发现" | "尽调" | "谈判" | "决策" | "交割" | "退出";
  counterparty?: string;
  amount?: string;
  terms?: string;
  decision?: string;
  rationale?: string;
}

/**
 * 多 Agent 记忆文件。相比旧 `AgentMemory`，新增：
 *   - agentId：归属 Agent（= agentSpaceSchema.agents[].id），旧数据回退 "default"
 *   - kind：记忆类型（fact/thesis/analysis/decision），旧 category 映射到 fact
 *   - financeTerms / dealHabits：金融投研 / 投融资结构化术语
 * 旧 `AgentMemory` 字段（text/source/category）继续保留以兼容存量数据与现有 UI。
 */
export interface AgentMemoryV2 extends AgentMemory {
  agentId: string;
  kind: MemoryKind;
  /** 正文（分析过程 / 投融资详情，Markdown）。 */
  body?: string;
  financeTerms?: FinanceTerms;
  dealHabits?: DealHabits;
  tags?: string[];
  privacy?: "user_only" | "agent";
  taskId?: string;
  threadId?: string;
  artifactId?: string;
}
export interface AgentArtifact {
  id: string;
  taskId: string;
  kind: "plan" | "comparison" | "finance" | "report" | "market_briefing" | "research_report";
  title: string;
  /** 报告全文。对话里的短摘要在 data.chatBrief，不从这里截取。 */
  summary: string;
  data: Record<string, unknown>;
  createdAt: string;
  /** 长文折叠产物：产生它的对话线程（单聊 threadId / 频道成员 threadId）。 */
  threadId?: string;
  /** 长文折叠产物：对应那条助手消息，前端据此把卡片挂回原消息下。 */
  messageId?: string;
  /** 长文折叠产物：产生它的频道 id（频道折叠时才有）。 */
  channelId?: string;
}

/** 模型为对话写的短摘要。没有这份字段时，界面应去请求生成，而不是截取 summary。 */
export function artifactChatBrief(data: Record<string, unknown> | undefined): string {
  const value = data?.chatBrief;
  return typeof value === "string" ? value.trim() : "";
}
export interface AgentNotification {
  id: string;
  taskId?: string;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
}
export type AgentTone = "formal" | "casual" | "playful" | "concise" | "warm" | "thoughtful";
export type AgentCommunication = "short" | "detailed" | "bullets";
export interface AgentIdentity {
  name: string;
  /** Set after the user explicitly edits the name so default-name aliases remain verbatim. */
  nameCustomized?: boolean;
  tagline?: string;
  tone: AgentTone;
  communication?: AgentCommunication;
  style?: string;
  userName?: string;
  avatar?: "avatar1" | "avatar2" | "avatar3" | "avatar4" | "avatar5" | "avatar6";
  showChatUpdates?: boolean;
}
export const defaultAgentName = "Xiao Wu";
export interface AgentWorkspace {
  tasks: AgentTask[];
  goals: Goal[];
  monitors: Monitor[];
  ideas: Idea[];
  memories: AgentMemory[];
  artifacts: AgentArtifact[];
  notifications: AgentNotification[];
  identity: AgentIdentity;
  worker: { running: boolean; lastTickAt?: string };
}
export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  prompt: z.string().trim().min(1).max(12000),
  kind: z
    .enum(["agent", "document", "monitor", "finance", "plan", "market_briefing", "research"])
    .default("agent"),
  goalId: z.string().optional(),
  milestoneId: z.string().min(1).max(200).optional(),
  input: z.record(z.string(), z.unknown()).default({}),
  /** 任务级超时（ISO 字符串）。缺省按 kind 的默认超时兜底，见 TASK_DEFAULT_TIMEOUT_MS。 */
  deadlineAt: z.string().optional(),
  /** 多 Agent 编排：子任务归属。 */
  orchestrationId: z.string().optional(),
  parentTaskId: z.string().optional(),
  delegatedBy: z.string().optional(),
  assignedAgent: z.string().optional(),
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export const monitorInputSchema = z
  .object({
    title: z.string().min(1).max(160),
    description: z.string().trim().max(1000).default(""),
    url: z.url().max(4096),
    condition: z.enum(["change", "contains", "price_below"]).default("change"),
    value: z.string().max(300).default(""),
    currency: z.enum(CURRENCY_CODES).optional(),
    intervalMinutes: z.number().int().min(1).max(10080).default(15),
    schedule: z.enum(["interval", "daily", "weekly"]).default("interval"),
    timeOfDay: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    weekday: z.number().int().min(1).max(7).optional(),
    goalId: z.string().min(1).max(200).nullable().optional(),
    milestoneId: z.string().min(1).max(200).nullable().optional(),
    /** 归属智能体（AgentDefinition.id）；为空表示跟随系统默认智能体。 */
    agentId: z.string().min(1).max(200).nullable().optional(),
  })
  .superRefine((v, c) => {
    if (v.goalId === null && v.milestoneId)
      c.addIssue({ code: "custom", message: "A milestone requires a goal", path: ["milestoneId"] });
    if (v.milestoneId && !v.goalId)
      c.addIssue({ code: "custom", message: "A milestone requires a goal", path: ["milestoneId"] });
    if (v.condition !== "change" && !v.value.trim())
      c.addIssue({ code: "custom", message: "Enter a condition value" });
    if (
      v.condition === "price_below" &&
      (!Number.isFinite(Number(v.value)) || Number(v.value) <= 0)
    )
      c.addIssue({ code: "custom", message: "Enter a positive price" });
    if (v.schedule !== "interval" && !v.timeOfDay)
      c.addIssue({ code: "custom", message: "Choose a reminder time" });
    if (v.schedule === "weekly" && !v.weekday)
      c.addIssue({ code: "custom", message: "Choose a weekday" });
  });
export const goalInputSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().max(4000).default(""),
  category: z.string().max(80).default("Personal"),
  milestones: z.array(z.string().min(1).max(200)).max(20).default([]),
});

// ─── 投研智能体数据模型 ───

/** 观察列表 */
export const watchlistSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  name: z.string().min(1).max(100),
  symbols: z.array(z.string()),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Watchlist = z.infer<typeof watchlistSchema>;

/** 标的元数据 */
export const symbolSchema = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["US", "CN", "HK"]),
  sector: z.string().optional(),
  metadata: z.record(z.string(), z.any()).optional(),
});
export type Symbol = z.infer<typeof symbolSchema>;

/** 市场简报 */
export const marketBriefingSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  date: z.string().date(),
  summary: z.array(z.string()).min(3).max(5),
  content: z.string(),
  market_data: z.record(z.string(), z.any()),
  symbol_updates: z.record(z.string(), z.any()),
  events: z.array(z.any()),
  /** P0 does not yet ingest calendar/announcement events; clients must not treat [] as "no events today". */
  events_status: z.enum(["not_implemented", "available"]).default("not_implemented"),
  events_note: z.string().optional(),
  /** "partial" means at least one index or watchlist symbol was unavailable when the briefing was generated. */
  data_status: z.enum(["complete", "partial"]).default("complete"),
  unavailable: z.array(z.string()).default([]),
  generated_at: z.string().datetime(),
});
export type MarketBriefing = z.infer<typeof marketBriefingSchema>;

/** 研究报告 */
export const researchReportSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  symbol_code: z.string(),
  title: z.string(),
  sections: z.object({
    company_overview: z.string(),
    financials: z.record(z.string(), z.any()),
    /** 财务质量分析（移植 EconSwarm M2：杜邦/现金流/杠杆/造假信号）。可选，缺数据时为 null。 */
    financial_quality: z.record(z.string(), z.any()).nullable().optional(),
    /** 商业模式认知（移植 EconSwarm M1：生意类型分类 + 能力圈）。可选。 */
    business_model: z.record(z.string(), z.any()).nullable().optional(),
    /** 护城河财务代理评级（移植 EconSwarm M5：相对行业基准）。可选。 */
    moat: z.record(z.string(), z.any()).nullable().optional(),
    /** 成长与再投资分析（移植 EconSwarm M3：历史增速/趋势/景气度）。可选。 */
    growth: z.record(z.string(), z.any()).nullable().optional(),
    /** 正常化增速（移植 EconSwarm M3：10 年财务 CAGR/长期 ROE）。可选。 */
    normalized_growth: z.record(z.string(), z.any()).nullable().optional(),
    /** 治理分析（移植 EconSwarm M6：股权质押/前十大股东集中度）。可选。 */
    governance: z.record(z.string(), z.any()).nullable().optional(),
    news: z.array(z.any()),
    peer_comparison: z.array(z.any()),
    valuation: z.record(z.string(), z.any()),
    /** 内在价值估算（移植 EconSwarm M4：DCF/格雷厄姆数/相对中位PE/PB带/DDM）。可选。 */
    intrinsic_value: z.record(z.string(), z.any()).nullable().optional(),
    /** 市场情绪分位（移植 EconSwarm M7：历史 PE/PB 分位）。可选。 */
    market_sentiment: z.record(z.string(), z.any()).nullable().optional(),
    /** 安全边际（移植 EconSwarm M8：买卖区间/折扣率）。可选。 */
    safety_margin: z.record(z.string(), z.any()).nullable().optional(),
    /** 决策结论（移植 EconSwarm M10：五维评分 + 结论档位 + 仓位建议）。可选。 */
    decision: z.record(z.string(), z.any()).nullable().optional(),
    /** 监控规则（移植 EconSwarm M11：持有期监控规则清单）。可选。 */
    monitor: z.record(z.string(), z.any()).nullable().optional(),
    risks: z.array(z.string()),
    /** 风险清单与一票否决（移植 EconSwarm M9：结构化风险项）。可选。 */
    risk_items: z.array(z.any()).optional(),
  }),
  pdf_url: z.string().optional(),
  generated_at: z.string().datetime(),
});
export type ResearchReport = z.infer<typeof researchReportSchema>;

/** 价格提醒 */
export const priceAlertSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  symbol_code: z.string(),
  threshold_type: z.enum(["PRICE_ABOVE", "PRICE_BELOW", "CHANGE_PCT"]),
  threshold_value: z.number(),
  enabled: z.boolean().default(true),
  created_at: z.string().datetime(),
});
export type PriceAlert = z.infer<typeof priceAlertSchema>;

// ─── P1 组合、持仓、笔记 ───

/** 投资组合。base_currency 只用于展示口径；P1 不做汇率折算。 */
export const portfolioSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string(),
  name: z.string().min(1).max(100),
  base_currency: z.enum(CURRENCY_CODES).default("CNY"),
  /** 基准：CSI300 / SPX 等，缺省按 base_currency 推导。 */
  benchmark: z.string().max(32).optional(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Portfolio = z.infer<typeof portfolioSchema>;

/** 持仓。quantity/avg_cost 均为原币数值。 */
export const holdingSchema = z.object({
  id: z.string().uuid(),
  portfolio_id: z.string().uuid(),
  symbol_code: z.string(),
  name: z.string().max(200).optional(),
  market: z.enum(["US", "CN", "HK"]),
  sector: z.string().max(100).optional(),
  currency: z.enum(CURRENCY_CODES),
  quantity: z.number().finite().positive(),
  avg_cost: z.number().finite().nonnegative(),
  /** 建仓日期 YYYY-MM-DD。手工录入可省略（默认当天），CSV 导入必填。 */
  buy_date: z.string().date().optional(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Holding = z.infer<typeof holdingSchema>;

/** 论点检验结果。source=manual 表示用户确认，自动周检不得覆盖。 */
export const noteCheckSchema = z.object({
  outcome: z.enum(["valid", "invalid", "inconclusive", "pending_confirmation"]),
  source: z.enum(["automated", "manual"]),
  checked_at: z.string().datetime(),
  note: z.string().max(500).optional(),
  /** 自动判定的逐条依据（绑定的信号 + 观测值），界面标注"自动判定，可修正"。 */
  reasons: z.array(z.string().max(300)).max(6).optional(),
});
export type NoteCheck = z.infer<typeof noteCheckSchema>;

/** 投资笔记 / 论点 */
export const investmentNoteSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string(),
  symbol_code: z.string(),
  type: z.enum(["BUY_REASON", "SELL_REASON", "RESEARCH", "THESIS"]),
  /** Optional short title (≤80 chars); lists fall back to the content's first line. */
  title: z.string().max(80).optional(),
  content: z.string().min(1).max(20000),
  /** 论点状态；仅 THESIS 类型使用。 */
  status: z.enum(["ACTIVE", "VALIDATED", "INVALIDATED", "EXPIRED"]).optional(),
  /** 最近一次检验；无模型时 outcome=pending_confirmation，绝不伪造结论。 */
  check: noteCheckSchema.optional(),
  /** 绑定的可观测信号（PRD R3）：周检据此自动判定，缺数据时明说缺数据。 */
  evidence: z.array(thesisSignalSchema).max(6).optional(),
  last_checked_at: z.string().datetime().optional(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type InvestmentNote = z.infer<typeof investmentNoteSchema>;
