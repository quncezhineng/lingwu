import { randomUUID } from "node:crypto";
import type { MarketBriefing } from "../../../../packages/domain/src/agent.ts";
import type { EventCalendarItem } from "../../../../packages/domain/src/dossier.ts";
import {
  BRIEFING_INDEXES,
  type BriefingIndexGroup,
  type MarketDataService,
  type Quote,
  resolveMarket,
  withTimeout,
} from "../../../../packages/integrations/src/market-data.ts";
import type { Store } from "../db.ts";
import type { EventCalendarService } from "./event-calendar.ts";

const BRIEFING_KIND = "market_briefings";
const WATCHLIST_KIND = "watchlists";
const MAX_WATCHLIST_SYMBOLS = 50;
/** Briefing pulls events for at most this many watchlist symbols to bound latency. */
const MAX_EVENT_SYMBOLS = 6;
/** Briefing surfaces at most this many nearest events. */
const MAX_BRIEFING_EVENTS = 8;
/** Product threshold: POST /api/briefings/generate must return within 20s. */
export const DEFAULT_BRIEFING_TIMEOUT_MS = 20_000;
/** Market-data phase gets at most 10s of the total budget. */
export const DEFAULT_BRIEFING_MARKET_TIMEOUT_MS = 10_000;

interface WatchlistRecord {
  id: string;
  name: string;
  symbols: string[];
}

export interface BriefingDeps {
  db: Store;
  market: MarketDataService;
  /** 事件日历来源（WK-04）：注入即把 `events_status` 推进到 `available`。 */
  events?: EventCalendarService;
  /** Injectable clock for tests. */
  now?: () => Date;
  briefingTimeoutMs?: number;
  marketPhaseTimeoutMs?: number;
}

function envNumber(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function dateOf(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function percent(value: number): string {
  const sign = value >= 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function indexSentence(quote: Quote): string {
  const name = quote.name ?? quote.symbol;
  return `${name} ${percent(quote.changePercent)}（${quote.price.toLocaleString("en-US")}）`;
}

function moverSentence(symbol: string, quote: Quote): string {
  return `${symbol} ${percent(quote.changePercent)}（${quote.price.toLocaleString("en-US")}）`;
}

async function collectWatchlistSymbols(db: Store, owner: string): Promise<string[]> {
  const watchlists = await db.list<WatchlistRecord>(owner, WATCHLIST_KIND);
  const symbols = new Set<string>();
  for (const watchlist of watchlists)
    for (const symbol of watchlist.symbols ?? []) {
      if (symbols.size >= MAX_WATCHLIST_SYMBOLS) break;
      symbols.add(symbol);
    }
  return [...symbols];
}

/**
 * 取观察列表里临近的事件（WK-04）：只挑前几个标的（限流），按事件日期升序，
 * 只保留「今天及以后」，最多 `MAX_BRIEFING_EVENTS` 条。任一标的失败都不影响其它。
 */
async function collectBriefingEvents(
  service: EventCalendarService,
  symbols: string[],
  today: string,
): Promise<EventCalendarItem[]> {
  const targets = symbols.slice(0, MAX_EVENT_SYMBOLS);
  const results = await Promise.allSettled(targets.map((symbol) => service.list(symbol)));
  const items: EventCalendarItem[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") items.push(...result.value.items);
  }
  return items
    .filter((item) => item.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.symbolCode.localeCompare(b.symbolCode))
    .slice(0, MAX_BRIEFING_EVENTS);
}

/** 事件区文案：已接入时说明来源与刷新节奏；未接入时明确「空列表不代表无事件」。 */
function eventsNote(wired: boolean): string {
  return wired
    ? "事件来自财报日历与公告摘要（A 股），每 15 分钟刷新；列表为空代表近期暂无已排期事件。"
    : "今日事件依赖日历/公告数据源，暂未接入；events 为空不代表今日无事件。";
}

/** Maps each briefing index symbol to its display bucket. */
const INDEX_GROUP_BY_SYMBOL = new Map<string, BriefingIndexGroup>(
  BRIEFING_INDEXES.map((index) => [index.symbol, index.group]),
);

/** Resolve a quote's bucket, falling back to its market when the symbol is unknown. */
function groupOf(quote: Quote): BriefingIndexGroup {
  const known = INDEX_GROUP_BY_SYMBOL.get(quote.symbol);
  if (known) return known;
  if (quote.market === "CN") return "cn";
  if (quote.market === "HK") return "hk";
  return "global";
}

/** The average of a set of quotes decides the "走强 / 走弱 / 涨跌互现" tone. */
function toneOf(quotes: Quote[]): string {
  if (!quotes.length) return "涨跌互现";
  const average = quotes.reduce((sum, quote) => sum + quote.changePercent, 0) / quotes.length;
  return average >= 0.5 ? "整体走强" : average <= -0.5 ? "整体走弱" : "涨跌互现";
}

/** Sort by absolute move and describe the strongest few indexes on one line. */
function indexLine(quotes: Quote[], max = 3): string {
  return [...quotes]
    .sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent))
    .slice(0, max)
    .map(indexSentence)
    .join("，");
}

/**
 * Build 3-5 Chinese bullet points from index moves, watchlist moves and data gaps.
 * Indexes are bucketed (A 股 / 海外 / 风险与大宗) so the summary reads market by market
 * while still respecting the 3-5 bullet contract of the persisted schema.
 */
export function buildBriefingSummary(input: {
  indexes: Quote[];
  movers: { symbol: string; quote: Quote }[];
  watchlistCount: number;
  unavailable: string[];
}): string[] {
  const { indexes, movers, watchlistCount, unavailable } = input;

  const cnIndexes = indexes.filter((quote) => groupOf(quote) === "cn");
  const abroadIndexes = indexes.filter((quote) => {
    const group = groupOf(quote);
    return group === "hk" || group === "global";
  });
  const riskQuotes = indexes.filter((quote) => {
    const group = groupOf(quote);
    return group === "risk" || group === "commodity";
  });

  // body 只保留最多 4 条，最后固定追加免责声明，始终落在 3-5 条契约内。
  const body: string[] = [];
  if (cnIndexes.length) body.push(`A 股主要指数${toneOf(cnIndexes)}：${indexLine(cnIndexes)}。`);
  if (abroadIndexes.length)
    body.push(`海外市场${toneOf(abroadIndexes)}：${indexLine(abroadIndexes)}。`);
  if (!body.length) body.push("隔夜指数数据暂不可用，本简报仅包含观察列表信息。");

  if (movers.length > 0) {
    const top = movers.slice(0, 3);
    body.push(
      `自选标的异动：${top.map(({ symbol, quote }) => moverSentence(symbol, quote)).join("，")}。`,
    );
  } else if (watchlistCount > 0) {
    body.push(`观察列表共 ${watchlistCount} 个标的，暂无明显异动（单日幅度均小于 2%）。`);
  } else {
    body.push("你还没有观察列表，添加标的后简报会包含自选股异动。");
  }

  for (const extra of buildExtras(riskQuotes, unavailable)) {
    if (body.length >= 4) break;
    body.push(extra);
  }

  const bullets = body.slice(0, 4);
  bullets.push("以上内容由行情数据自动汇总，不构成投资建议。");
  return bullets;
}

/** Secondary bullets (risk/commodity highlights, data gaps), lowest priority first-out. */
function buildExtras(riskQuotes: Quote[], unavailable: string[]): string[] {
  const extras: string[] = [];
  if (riskQuotes.length) extras.push(`风险与大宗商品：${indexLine(riskQuotes, 3)}。`);
  if (unavailable.length)
    extras.push(
      `有 ${unavailable.length} 项行情数据暂不可用（${unavailable.slice(0, 3).join("、")}），已跳过相关分析。`,
    );
  return extras;
}

/** Group label used in the exported Markdown, mirroring the client buckets. */
const CONTENT_GROUP_LABELS: Record<BriefingIndexGroup, string> = {
  cn: "A 股",
  hk: "港股",
  global: "全球市场",
  risk: "风险指标",
  commodity: "大宗商品",
};
const CONTENT_GROUP_ORDER: BriefingIndexGroup[] = ["cn", "hk", "global", "risk", "commodity"];

function renderContent(
  summary: string[],
  marketData: Record<string, unknown>,
  unavailable: string[] = [],
): string {
  const lines = ["# 每日市场简报", ""];
  for (let i = 0; i < summary.length; i++) lines.push(`${i + 1}. ${summary[i]}`);
  const indexes = marketData.indexes as
    | {
        name?: string;
        symbol: string;
        group?: BriefingIndexGroup;
        price: number;
        changePercent: number;
      }[]
    | undefined;
  if (indexes && indexes.length > 0) {
    lines.push("", "## 指数行情");
    for (const group of CONTENT_GROUP_ORDER) {
      const rows = indexes.filter((index) => (index.group ?? "global") === group);
      if (!rows.length) continue;
      lines.push(
        "",
        `### ${CONTENT_GROUP_LABELS[group]}`,
        "",
        "| 名称 | 点位 | 涨跌幅 |",
        "| --- | --- | --- |",
      );
      for (const index of rows)
        lines.push(
          `| ${index.name ?? index.symbol} | ${index.price.toLocaleString("en-US")} | ${percent(index.changePercent)} |`,
        );
    }
  }
  if (unavailable.length > 0)
    lines.push("", `> 数据不完整：${unavailable.join("、")} 暂不可用，可在稍后重新生成。`);
  lines.push("", "> 数据来源：Yahoo Finance / AKShare，延迟约 15 分钟。不构成投资建议。");
  return lines.join("\n");
}

/** Return today's briefing for an owner, or null when it has not been generated yet. */
export async function findBriefing(
  db: Store,
  owner: string,
  date: string,
): Promise<MarketBriefing | null> {
  const today = await db.listByField<MarketBriefing>(owner, BRIEFING_KIND, "date", date);
  return today[0] ?? null;
}

export async function findLatestBriefing(db: Store, owner: string): Promise<MarketBriefing | null> {
  const all = await db.list<MarketBriefing>(owner, BRIEFING_KIND);
  return all[0] ?? null;
}

/**
 * Generate (or reuse) the daily briefing for an owner.
 * Idempotent per calendar date: an existing briefing is returned unchanged.
 */
export async function generateMarketBriefing(
  owner: string,
  deps: BriefingDeps,
  options: { date?: string; force?: boolean; timeoutMs?: number } = {},
): Promise<MarketBriefing> {
  const now = deps.now?.() ?? new Date();
  const date = options.date ?? dateOf(now);
  if (!options.force) {
    const existing = await findBriefing(deps.db, owner, date);
    if (existing) return existing;
  }

  const startedAt = Date.now();
  const totalBudget =
    options.timeoutMs ??
    deps.briefingTimeoutMs ??
    envNumber("MARKET_DATA_BRIEFING_TIMEOUT_MS", DEFAULT_BRIEFING_TIMEOUT_MS);
  const marketBudget = Math.max(
    1,
    Math.min(
      deps.marketPhaseTimeoutMs ??
        envNumber("MARKET_DATA_BRIEFING_MARKET_TIMEOUT_MS", DEFAULT_BRIEFING_MARKET_TIMEOUT_MS),
      totalBudget - (Date.now() - startedAt),
    ),
  );

  const symbols = await collectWatchlistSymbols(deps.db, owner);
  // 事件日历与行情并行取，互不阻塞；任一失败都降级为空，不拖垮简报。
  const eventsRequest = deps.events
    ? collectBriefingEvents(deps.events, symbols, date).catch(() => [] as EventCalendarItem[])
    : Promise.resolve([] as EventCalendarItem[]);
  const indexRequest = withTimeout(
    deps.market.getIndexData(),
    marketBudget,
    "Timed out loading market indexes",
  ).catch(() => [] as Quote[]);
  const [indexes, watchlistQuotes, events] = await Promise.all([
    indexRequest,
    Promise.allSettled(
      symbols.map(async (symbol) => {
        const remaining = Math.max(1, startedAt + marketBudget - Date.now());
        return {
          symbol,
          quote: await withTimeout(
            deps.market.getQuote(symbol),
            remaining,
            `Timed out loading ${symbol}`,
          ),
        };
      }),
    ),
    eventsRequest,
  ]);

  const quotes: { symbol: string; quote: Quote }[] = [];
  for (const result of watchlistQuotes) {
    if (result.status === "fulfilled") quotes.push(result.value);
  }
  const unavailableSymbols = symbols.filter((_, i) => watchlistQuotes[i]?.status === "rejected");
  const loadedIndexSymbols = new Set(indexes.map((quote) => quote.symbol));
  const unavailableIndexes = BRIEFING_INDEXES.filter(
    (index) => !loadedIndexSymbols.has(index.symbol),
  ).map((index) => index.symbol);
  const unavailable = [...unavailableIndexes, ...unavailableSymbols];

  // 只有核心指数缺失才判定「部分数据不可用」；自选标的（尤其滞后的场外基金净值）
  // 缺失降级为温和提示，避免因个别标的停更甚至停牌就把整份简报标成不完整。
  const dataStatus: MarketBriefing["data_status"] =
    unavailableIndexes.length === 0 ? "complete" : "partial";

  const movers = quotes
    .filter(({ quote }) => Math.abs(quote.changePercent) >= 2)
    .sort((a, b) => Math.abs(b.quote.changePercent) - Math.abs(a.quote.changePercent));

  const summary = buildBriefingSummary({
    indexes,
    movers,
    watchlistCount: symbols.length,
    unavailable,
  });

  const marketData = {
    indexes: indexes.map((quote) => ({
      symbol: quote.symbol,
      name: quote.name,
      market: quote.market,
      group: groupOf(quote),
      price: quote.price,
      previousClose: quote.previousClose,
      change: quote.change,
      changePercent: quote.changePercent,
      asOf: quote.asOf,
      source: quote.source,
      pricing: quote.pricing,
      upstreamSource: quote.upstreamSource,
      stale: quote.stale ?? false,
    })),
  };
  const symbolUpdates: Record<string, unknown> = {};
  for (const { symbol, quote } of quotes)
    symbolUpdates[symbol] = {
      name: quote.name,
      market: quote.market ?? resolveMarket(symbol),
      price: quote.price,
      previousClose: quote.previousClose,
      change: quote.change,
      changePercent: quote.changePercent,
      asOf: quote.asOf,
      source: quote.source,
      pricing: quote.pricing,
      upstreamSource: quote.upstreamSource,
      stale: quote.stale ?? false,
    };

  const briefing: MarketBriefing = {
    id: randomUUID(),
    user_id: owner,
    date,
    summary,
    content: renderContent(summary, marketData, unavailable),
    market_data: marketData,
    symbol_updates: symbolUpdates,
    events,
    events_status: deps.events ? "available" : "not_implemented",
    events_note: eventsNote(!!deps.events),
    data_status: dataStatus,
    unavailable,
    generated_at: now.toISOString(),
  };
  await deps.db.put(owner, BRIEFING_KIND, briefing);
  return briefing;
}
