/**
 * 标的底座（Symbol Dossier）——把散落的功能零件按「一只标的」收口成九类字段。
 *
 * 背景：行情、简报、监控、论点、笔记、报告此前各归各的模块，用户要在四处拼图才能
 * 看全一只标的。底座表是「一等公民对象」，以 `symbolCode` 为键、归属 `ownerId`，
 * 把九类字段收进同一条记录；字段组一律可为空——缺省代表「待补」，不是错误。
 *
 * 方案见 docs/PRD-灵悟-标的底座与四段流转.md §6 WK-01。
 * 说明：`houseRules`（口径表）是引用不是复制，故不在字段组里，另挂 `houseRulesId`。
 */
import { z } from "zod";

/** 「入池」阶段四值（单向，见 WK-02）。 */
export const dossierPoolStageSchema = z.enum(["unpooled", "filed", "materials_ready", "pooled"]);
/** 「点评」阶段四值。 */
export const dossierReviewStageSchema = z.enum([
  "no_event",
  "triggered",
  "draft_pending",
  "published",
]);
/** 「沉淀」阶段四值。 */
export const dossierSettleStageSchema = z.enum([
  "unarchived",
  "archived",
  "assumption_updated",
  "reviewed",
]);

/** 一条标的在四段流转上的当前阶段（三套状态并排）。 */
export const dossierStageSchema = z.object({
  pool: dossierPoolStageSchema,
  review: dossierReviewStageSchema,
  settle: dossierSettleStageSchema,
});

/**
 * 字段来源标注：非空字段应能点开来源；没有来源的字段由前端标「待确认」。
 * 值本身落在字段组里，来源单独记，便于列表页统一渲染「来源 / 待确认」。
 */
export const dossierSourceSchema = z.object({
  /** 展示名，如「观察列表」「SEC EDGAR」「研报」。 */
  label: z.string(),
  /** 原文链接；有则前端可点开（唯一出口，不镜像正文）。 */
  url: z.string().optional(),
  /** 抓取时间，ISO 字符串。 */
  fetchedAt: z.string().datetime().optional(),
});
export type DossierSource = z.infer<typeof dossierSourceSchema>;

/**
 * 事件日历类型（见 WK-04）：财报披露 / 股东大会 / 解禁 / 询价 / 分红除权 / 其他。
 * 是「一只标的未来会发生的确定日程」，与工作区日历事件（`CalendarEvent`）不是一回事。
 */
export const eventCalendarKindSchema = z.enum([
  "earnings",
  "agm",
  "unlock",
  "inquiry",
  "dividend",
  "other",
]);
export type EventCalendarKind = z.infer<typeof eventCalendarKindSchema>;

/**
 * 事件处理状态：`pending` 未到；`passed` 已过且已处理；`missed` 已过但未处理。
 * 判级与复核属 WK-02，本字段只做展示标注。
 */
export const eventCalendarStatusSchema = z.enum(["pending", "passed", "missed"]);
export type EventCalendarStatus = z.infer<typeof eventCalendarStatusSchema>;

/** 底座事件日历条目（见 WK-04）；`source` / 时间留空代表来源未标注。 */
export const eventCalendarItemSchema = z.object({
  id: z.string().uuid(),
  symbolCode: z.string(),
  kind: eventCalendarKindSchema,
  /** 事件日期，`YYYY-MM-DD`。 */
  date: z.string().date(),
  /** 事件时点（可选），如「20:30」。 */
  time: z.string().optional(),
  /** 事件时区（可选），如 `Asia/Shanghai`。 */
  timezone: z.string().optional(),
  /** 来源标识，如「财报日历」「公告摘要」。 */
  source: z.string().optional(),
  status: eventCalendarStatusSchema,
});
export type EventCalendarItem = z.infer<typeof eventCalendarItemSchema>;

/**
 * 底座九类字段（可空字段组）。取值沿用 PRD §6：字段内容形状由各来源决定，
 * 这里只约束容器类型，避免把行业写死。`views` 存 `InvestmentNote.id`（引用，不复制正文）。
 */
export const dossierFieldsSchema = z.object({
  /** 标的档案：公司名称 / 代码 / 行业 / 产业链位置。 */
  profile: z.any().optional(),
  /** 财务底稿：近五期营收、利润、毛利率、关键比率。 */
  financials: z.array(z.any()).optional(),
  /** 估值台账：PE / PB 分位、历史区间、可比公司。 */
  valuation: z.any().optional(),
  /** 公告记录：公告时间、类型、要点、影响字段。 */
  announcements: z.array(z.any()).optional(),
  /** 信源台账：卖方研报观点、目标价汇总、分歧点。 */
  sources: z.array(z.any()).optional(),
  /** 观点记录：引用 `InvestmentNote.id`。 */
  views: z.array(z.string()).optional(),
  /** 预测追踪：盈利预测与实际、偏差原因。 */
  forecast: z.array(z.any()).optional(),
  /** 事件日历：财报日、股东大会、解禁、询价（见 WK-04）。 */
  events: z.array(eventCalendarItemSchema).optional(),
});
export type DossierFields = z.infer<typeof dossierFieldsSchema>;

/** 标的底座：一条记录承载九类字段 + 阶段 + 口径表引用。 */
export const symbolDossierSchema = z.object({
  id: z.string().uuid(),
  ownerId: z.string(),
  /** 应用规范代码，与观察列表 / 详情页口径一致（`normalizeYahooSymbol`）。 */
  symbolCode: z.string(),
  market: z.enum(["US", "CN", "HK"]),
  stage: dossierStageSchema,
  fields: dossierFieldsSchema,
  /** 口径表引用（见 WK-05）。 */
  houseRulesId: z.string().uuid().optional(),
  updatedAt: z.string().datetime(),
});
export type SymbolDossier = z.infer<typeof symbolDossierSchema>;
export type DossierStage = z.infer<typeof dossierStageSchema>;
