import type { AgentArtifact } from "../../../packages/domain/src/agent";
import { markdownExcerpt } from "./file-library";
import type { TranslationKey } from "./i18n/locales/en";
import type { TranslationFn } from "./i18n/types";
import type {
  AlertKind,
  BriefingEvent,
  BriefingEventKind,
  BriefingIndexGroup,
  BriefingSymbolUpdate,
  IndexQuote,
} from "./market";
import { inferIndexGroup } from "./market";

export const BRIEFING_INSIGHT_LIMIT = 3;

/** 顶部关键指数条的固定优先级：A 股 → 港股 → 美股大盘。 */
const HEADLINE_SYMBOLS = ["000001.SS", "000300.SS", "^HSI", "^GSPC", "^IXIC", "^DJI"] as const;
/** 顶部关键指数条最多展示的个数。 */
export const BRIEFING_HEADLINE_LIMIT = HEADLINE_SYMBOLS.length;

/** 指数分组在 UI / 导出中的稳定顺序。 */
export const BRIEFING_GROUP_ORDER: readonly BriefingIndexGroup[] = [
  "cn",
  "hk",
  "global",
  "risk",
  "commodity",
];

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The briefing uses the newest research output as its reading clues. */
export function latestBriefingInsights(
  artifacts: readonly AgentArtifact[],
  limit = BRIEFING_INSIGHT_LIMIT,
): AgentArtifact[] {
  return [...artifacts]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, Math.max(0, limit));
}

/** Keep the lead deterministic and avoid rendering an empty paragraph. */
export function briefingLead(summary: readonly string[]): string {
  return summary.map((item) => item.trim()).find(Boolean) ?? "";
}

export function briefingIndices(
  rows: readonly IndexQuote[],
  limit = BRIEFING_INSIGHT_LIMIT,
): IndexQuote[] {
  return rows.slice(0, Math.max(0, limit));
}

/** 解析一条指数的分组：后端已标注则用标注，否则按代码推断，缺代码时归入全球。 */
export function indexGroupOf(row: IndexQuote): BriefingIndexGroup {
  if (row.group) return row.group;
  return row.symbol ? inferIndexGroup(row.symbol) : "global";
}

export interface BriefingIndexBucket {
  group: BriefingIndexGroup;
  rows: IndexQuote[];
}

/** 按 A股/港股/全球/风险/大宗 分组，供展开区分类展示；空分组不返回。 */
export function groupBriefingIndices(rows: readonly IndexQuote[]): BriefingIndexBucket[] {
  return BRIEFING_GROUP_ORDER.map((group) => ({
    group,
    rows: rows.filter((row) => indexGroupOf(row) === group),
  })).filter((bucket) => bucket.rows.length > 0);
}

/**
 * 顶部关键指数条：先按固定优先级挑选核心指数（含 A 股），
 * 不足时用波动最大的其余成分补足，保证顶部始终能看到 A 股。
 */
export function briefingHeadlineIndices(
  rows: readonly IndexQuote[],
  limit = BRIEFING_HEADLINE_LIMIT,
): IndexQuote[] {
  const picked: IndexQuote[] = [];
  for (const symbol of HEADLINE_SYMBOLS) {
    if (picked.length >= limit) break;
    const match = rows.find((row) => row.symbol === symbol);
    if (match) picked.push(match);
  }
  if (picked.length < limit) {
    const rest = [...rows]
      .filter((row) => !picked.includes(row))
      .sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));
    for (const row of rest) {
      if (picked.length >= limit) break;
      picked.push(row);
    }
  }
  return picked;
}

export function briefingRelationStats(rows: readonly BriefingSymbolUpdate[]): {
  total: number;
  moved: number;
} {
  return {
    total: rows.length,
    moved: rows.filter((row) => !!row.alert).length,
  };
}

export interface BriefingWatchlistStats {
  total: number;
  up: number;
  down: number;
  flat: number;
}

/** 自选标的涨跌分布，供 02 区块顶部概览使用。 */
export function briefingWatchlistStats(
  rows: readonly BriefingSymbolUpdate[],
): BriefingWatchlistStats {
  let up = 0;
  let down = 0;
  let flat = 0;
  for (const row of rows) {
    if (row.changePercent > 0.005) up += 1;
    else if (row.changePercent < -0.005) down += 1;
    else flat += 1;
  }
  return { total: rows.length, up, down, flat };
}

/** 自选标的按波动幅度降序，波动大（含异动）的排前面。 */
export function briefingWatchlistRows(
  rows: readonly BriefingSymbolUpdate[],
): BriefingSymbolUpdate[] {
  return [...rows].sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));
}

/** 带异动标记的简报标的（alert 必有值），用于首页「有异动的标的」分组。 */
export type BriefingMover = BriefingSymbolUpdate & { alert: AlertKind };

/**
 * 有异动的标的：只保留带 alert 的简报标的，并按波动幅度降序。
 * 无 alert 的（无显著变化）不属于「异动」，交给完整简报承载。
 */
export function briefingMovers(rows: readonly BriefingSymbolUpdate[]): BriefingMover[] {
  return briefingWatchlistRows(rows).filter((row): row is BriefingMover => !!row.alert);
}

/* ------------------------------------------------------------------ *
 * 今日聚焦（WK-00）：把首页内容从「拥挤的卡片」改为按标的/事件分组的三段
 * ------------------------------------------------------------------ */

/** 事件类型 → 文案 key（WK-04）。 */
export const BRIEFING_EVENT_KIND_KEY: Record<BriefingEventKind, TranslationKey> = {
  earnings: "markets.briefingEventEarnings",
  agm: "markets.briefingEventAgm",
  unlock: "markets.briefingEventUnlock",
  inquiry: "markets.briefingEventInquiry",
  dividend: "markets.briefingEventDividend",
  other: "markets.briefingEventOther",
};

/**
 * 事件展示标题（WK-04）：来源给了标题就用它，否则用「标的 · 类型」，再退回类型。
 * 这样底座条目（只有 kind/date/symbol）也能在客户端渲染出可读文案。
 */
export function briefingEventTitle(row: BriefingEvent, t: TranslationFn): string {
  if (row.title) return row.title;
  const label = row.kind ? t(BRIEFING_EVENT_KIND_KEY[row.kind]) : t("markets.briefingEventOther");
  return row.symbol ? `${row.symbol} · ${label}` : label;
}

/** 事件展示时间列：优先事件时点，缺省退回事件日期（旧形态只有时点）。 */
export function briefingEventTime(row: BriefingEvent): string {
  return row.time || row.date || "";
}

/** 临近事件（WK-04）：只保留今天及以后（无日期的旧行保留），按日期升序，最多 limit 条。 */
export function briefingUpcomingEvents(
  rows: readonly BriefingEvent[],
  today: string,
  limit = 3,
): BriefingEvent[] {
  return [...rows]
    .filter((row) => !row.date || row.date >= today)
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))
    .slice(0, Math.max(0, limit));
}

/** 今日聚焦的三段：① 有异动的标的 ② 待我审批 ③ 临近事件日。 */
export type TodayFocusKind = "movers" | "review" | "events";

/** 三段在首页的固定顺序（与 PRD 一致）。 */
export const TODAY_FOCUS_ORDER: readonly TodayFocusKind[] = ["movers", "review", "events"];

export interface TodayFocusSection {
  kind: TodayFocusKind;
  count: number;
}

/**
 * 按固定顺序返回非空的今日聚焦分组；空分组不返回。
 * 这样「无异动时不渲染空分组」，WK-03/WK-04 到位后补上入参即可自动接上。
 */
export function todayFocusSections(counts: Record<TodayFocusKind, number>): TodayFocusSection[] {
  return TODAY_FOCUS_ORDER.map((kind) => ({ kind, count: counts[kind] })).filter(
    (section) => section.count > 0,
  );
}

export interface BriefingRelationDetail {
  total: number;
  moved: number;
  up: number;
  down: number;
  /** 自选平均涨跌幅（%）。 */
  averageChange: number;
  /** 大盘平均涨跌幅（%，仅统计 A股/港股/全球指数）。 */
  marketAverage: number;
  /** 自选与大盘是否同向；大盘近乎持平或缺失时为 undefined。 */
  aligned?: boolean;
}

/** 把自选异动与大盘涨跌放在一起，判断「与你的自选有什么关系」。 */
export function briefingRelationDetail(
  rows: readonly BriefingSymbolUpdate[],
  indices: readonly IndexQuote[],
): BriefingRelationDetail {
  const stats = briefingWatchlistStats(rows);
  const averageChange = rows.length
    ? rows.reduce((sum, row) => sum + row.changePercent, 0) / rows.length
    : 0;
  const marketRows = indices.filter((row) => {
    const group = indexGroupOf(row);
    return group === "cn" || group === "hk" || group === "global";
  });
  const marketAverage = marketRows.length
    ? marketRows.reduce((sum, row) => sum + row.changePercent, 0) / marketRows.length
    : 0;
  const aligned =
    !rows.length || !marketRows.length || Math.abs(marketAverage) < 0.05
      ? undefined
      : averageChange >= 0 === marketAverage >= 0;
  return {
    total: stats.total,
    moved: rows.filter((row) => !!row.alert).length,
    up: stats.up,
    down: stats.down,
    averageChange,
    marketAverage,
    aligned,
  };
}

export type BriefingSuggestionKind = "watchlist" | "index" | "risk" | "commodity";

export interface BriefingSuggestion {
  kind: BriefingSuggestionKind;
  name: string;
  code?: string;
  changePercent: number;
}

/**
 * 数据驱动的「下一步关注什么」：
 * 依次挑出波动最大的自选标的、主要指数、风险指标与大宗商品，最多返回 limit 条。
 */
export function briefingSuggestions(
  rows: readonly BriefingSymbolUpdate[],
  indices: readonly IndexQuote[],
  limit = 3,
): BriefingSuggestion[] {
  const suggestions: BriefingSuggestion[] = [];
  const topMover = briefingWatchlistRows(rows).find(
    (row) => !!row.alert || Math.abs(row.changePercent) >= 2,
  );
  if (topMover)
    suggestions.push({
      kind: "watchlist",
      name: topMover.name || topMover.code,
      code: topMover.code,
      changePercent: topMover.changePercent,
    });

  const biggest = (group: BriefingIndexGroup) =>
    indices
      .filter((row) => indexGroupOf(row) === group)
      .sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent))[0];

  const market = biggest("cn") ?? biggest("global");
  if (market && Math.abs(market.changePercent) >= 1)
    suggestions.push({
      kind: "index",
      name: market.name,
      changePercent: market.changePercent,
    });

  const risk = indices
    .filter((row) => {
      const group = indexGroupOf(row);
      return group === "risk" || group === "commodity";
    })
    .sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent))[0];
  if (risk)
    suggestions.push({
      kind: indexGroupOf(risk) === "commodity" ? "commodity" : "risk",
      name: risk.name,
      changePercent: risk.changePercent,
    });

  return suggestions.slice(0, Math.max(0, limit));
}

export interface BriefingInsightView {
  title: string;
  category?: string;
  symbolName?: string;
  code?: string;
}

/**
 * Agent artifacts are structured research outputs, not the Demo's static insight
 * cards. Read only fields the server actually supplied and fall back to the
 * artifact title when no summary is available.
 */
export function briefingInsightView(artifact: AgentArtifact): BriefingInsightView {
  const data =
    artifact.data && typeof artifact.data === "object"
      ? (artifact.data as Record<string, unknown>)
      : {};
  return {
    title: markdownExcerpt(artifact.summary || artifact.title, 180),
    category: text(data.category),
    symbolName: text(data.symbolName) ?? text(data.name),
    code: text(data.code) ?? text(data.symbol),
  };
}
