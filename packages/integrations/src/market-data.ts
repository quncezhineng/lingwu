import { execFile } from "node:child_process";
import type { FinanceDbClient } from "./finance-db.ts";
import { SymbolCatalog } from "./symbol-catalog.ts";

/** Markets supported by the P0 investment research features. */
export type Market = "US" | "CN" | "HK";

export type MarketState = "pre" | "regular" | "post" | "closed" | "unknown";
export type QuotePricing = "realtime" | "daily" | "nav";

export interface Quote {
  symbol: string;
  name?: string;
  market: Market;
  currency?: string;
  price: number;
  previousClose: number;
  change: number;
  changePercent: number;
  dayOpen?: number;
  dayHigh?: number;
  dayLow?: number;
  volume?: number;
  amount?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  /** Time the upstream quote was produced. */
  asOf: string;
  source: "yahoo" | "akshare" | "cache" | "financedb";
  /** Pricing period when the source explicitly provides one. */
  pricing?: QuotePricing;
  /** Provider named by the finance database, e.g. tencent or platform. */
  upstreamSource?: string;
  /** True when the data came from a stale cache after an upstream failure. */
  stale?: boolean;
  /** Session state from the upstream; "unknown" when it cannot be determined. */
  marketState?: MarketState;
  /** 市盈率 TTM（滚动），仅 A 股个股提供，来自 AkShare stock_value_em；ETF/基金/美股无此数据。 */
  peTTM?: number;
  /** 市净率 PB，数据口径同 peTTM。 */
  pb?: number;
  /** 总市值（单位：元），数据口径同 peTTM。 */
  marketCap?: number;
}

export interface SymbolMatch {
  symbol: string;
  name: string;
  market: Market;
  exchange?: string;
  type?: string;
  sector?: string;
}

export type MarketDataErrorKind =
  | "network"
  | "timeout"
  | "http"
  | "parse"
  | "not_found"
  | "unsupported";

export class MarketDataError extends Error {
  constructor(
    readonly kind: MarketDataErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "MarketDataError";
  }
}

export interface BatchQuoteItem {
  symbol: string;
  name?: string;
  market: Market;
  currency?: string;
  price?: number;
  previousClose?: number;
  change?: number;
  changePercent?: number;
  dayOpen?: number;
  dayHigh?: number;
  dayLow?: number;
  volume?: number;
  amount?: number;
  asOf?: string;
  stale?: boolean;
  source?: string;
  pricing?: QuotePricing;
  upstreamSource?: string;
  marketState?: MarketState;
  /** 估值字段口径同 Quote 接口注释：仅 A 股个股提供。 */
  peTTM?: number;
  pb?: number;
  marketCap?: number;
  error?: MarketDataErrorKind | "provider_error";
}

export interface HistoryBar {
  /** Trading date in YYYY-MM-DD (exchange local). */
  date: string;
  close: number;
  /**
   * 开/高/低/量：日线及以上由历史源提供，盘中分钟线同样提供。
   * 旧的历史源（只给收盘价）可省略这些字段，前端据 close 退回折线。
   */
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  /** 盘中分钟线的成交时刻（HH:mm，交易所本地时间）；日线及以上省略。 */
  time?: string;
}

export type HistoryRange = "1y" | "2y";

/** 详情页 K 线可切换的周期：分时 / 五日 / 日K / 周K / 月K。 */
export type CandlePeriod = "timeline" | "5d" | "day" | "week" | "month";

export interface MarketDataProvider {
  readonly id: "yahoo" | "akshare";
  supports(market: Market): boolean;
  getQuote(symbol: string): Promise<Quote>;
  searchSymbols(query: string, limit: number): Promise<SymbolMatch[]>;
  getIndexData(): Promise<Quote[]>;
  /** Optional: providers that cannot serve daily history simply omit it. */
  getHistory?(symbol: string, range?: HistoryRange): Promise<HistoryBar[]>;
  /**
   * Optional: 盘中分钟线（分时 / 五日）。
   * - range "1d" 取最近一个交易日、interval "1m"（分时）；
   * - range "5d" 取最近五个交易日、interval "5m"（五日）。
   * 无法提供分钟线的源直接省略此方法。
   */
  getIntraday?(symbol: string, range: "1d" | "5d", interval: "1m" | "5m"): Promise<HistoryBar[]>;
}

export type PythonRunner = (script: string, timeoutMs: number) => Promise<string>;

export interface MarketDataLogContext {
  phase: string;
  provider: string;
  kind: MarketDataErrorKind | "provider_error";
  symbol?: string;
  status?: number;
}

const YAHOO_BASE = "https://query1.finance.yahoo.com";
const REQUEST_TIMEOUT_MS = 5_000;
/** Deadline for one symbol across the whole provider chain (Yahoo + AKShare). */
export const DEFAULT_QUOTE_TIMEOUT_MS = 5_000;
export const DEFAULT_AKSHARE_TIMEOUT_MS = 5_000;
/** Published by the finance API for intraday snapshots. */
export const FINANCE_REALTIME_MAX_AGE_MS = 240_000;

/**
 * Reject a promise once `ms` elapses, even when the underlying work ignores its abort signal.
 * Prevents a hanging provider from blocking a whole summary request.
 */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message = `Timed out after ${ms}ms`,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new MarketDataError("timeout", message));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 合并两路搜索结果：按「代码+市场」去重，主源优先，副源补齐，最终截断到 limit。
 * 主源通常是权威库名录（覆盖更全、类别更准），副源是 Yahoo。
 */
export function mergeSymbolMatches(
  primary: SymbolMatch[],
  secondary: SymbolMatch[],
  limit: number,
): SymbolMatch[] {
  const merged: SymbolMatch[] = [];
  const seen = new Set<string>();
  for (const match of [...primary, ...secondary]) {
    if (merged.length >= limit) break;
    const key = `${match.symbol.toUpperCase()}|${match.market}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(match);
  }
  return merged;
}

/**
 * Index buckets used by the daily briefing so the client can group quotes
 * (A 股 / 港股 / 全球 / 风险指标 / 大宗商品) instead of rendering one flat list.
 */
export type BriefingIndexGroup = "cn" | "hk" | "global" | "risk" | "commodity";

/** Indexes shown in the daily market briefing. */
export const BRIEFING_INDEXES: {
  symbol: string;
  name: string;
  market: Market;
  group: BriefingIndexGroup;
}[] = [
  // A 股
  { symbol: "000001.SS", name: "上证指数", market: "CN", group: "cn" },
  { symbol: "399001.SZ", name: "深证成指", market: "CN", group: "cn" },
  { symbol: "399006.SZ", name: "创业板指", market: "CN", group: "cn" },
  { symbol: "000300.SS", name: "沪深300", market: "CN", group: "cn" },
  // 港股
  { symbol: "^HSI", name: "恒生指数", market: "HK", group: "hk" },
  { symbol: "^HSCE", name: "恒生国企指数", market: "HK", group: "hk" },
  // 美股
  { symbol: "^GSPC", name: "标普 500", market: "US", group: "global" },
  { symbol: "^IXIC", name: "纳斯达克综合", market: "US", group: "global" },
  { symbol: "^DJI", name: "道琼斯工业", market: "US", group: "global" },
  // 全球其他市场
  { symbol: "^N225", name: "日经225", market: "US", group: "global" },
  { symbol: "^GDAXI", name: "德国DAX", market: "US", group: "global" },
  // 风险指标
  { symbol: "^VIX", name: "VIX 波动率", market: "US", group: "risk" },
  { symbol: "^TNX", name: "10年期美债收益率", market: "US", group: "risk" },
  { symbol: "DX-Y.NYB", name: "美元指数", market: "US", group: "risk" },
  // 大宗商品
  { symbol: "CL=F", name: "WTI 原油", market: "US", group: "commodity" },
  { symbol: "GC=F", name: "COMEX 黄金", market: "US", group: "commodity" },
];

const CODE_PATTERN = /^[A-Za-z0-9^=.-]{1,24}$/;
const SYMBOL_PATTERN = /^[A-Za-z0-9^=.-]{1,24}$/;

/** Map a symbol to its market based on the suffix Yahoo Finance uses. */
export function resolveMarket(symbol: string): Market {
  const upper = symbol.toUpperCase();
  if (/\.(SS|SZ|SH|BJ|SI)$/.test(upper)) return "CN";
  // `.OF` 是场外基金（open fund）的中国基金代码，走 CN 市场（AKShare 基金净值兜底）。
  if (upper.endsWith(".OF")) return "CN";
  if (upper.endsWith(".HK")) return "HK";
  return "US";
}

/**
 * Yahoo uses `.SS` for Shanghai and 4-digit HK codes.
 * Accept `.SH` from callers and normalize 5-digit broker codes (00700.HK → 0700.HK).
 */
export function normalizeYahooSymbol(symbol: string): string {
  const trimmed = symbol.trim();
  if (/\.SH$/i.test(trimmed)) return `${trimmed.slice(0, -3).toUpperCase()}.SS`;
  const hk = /^(\d{4,5})\.HK$/i.exec(trimmed);
  if (hk?.[1]) return `${hk[1].replace(/^0+/, "").padStart(4, "0")}.HK`;
  return trimmed.toUpperCase();
}

function classifyStatus(status: number): MarketDataErrorKind {
  if (status === 404) return "not_found";
  if (status === 429) return "http";
  return "http";
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MarketDataError("parse", "Upstream returned malformed JSON", response.status);
  }
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 同上，但接受 Yahoo 分钟线里可能出现的 null。 */
function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * 把毫秒时间戳格式化为交易所本地的 { date: "YYYY-MM-DD", time: "HH:mm" }。
 * 时区名来自 Yahoo 的 exchangeTimezoneName；无效时退回 UTC，绝不按本机时区推断。
 */
function exchangeTime(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const pick = (type: string) => parts.find((item) => item.type === type)?.value ?? "00";
  return {
    date: `${pick("year")}-${pick("month")}-${pick("day")}`,
    time: `${pick("hour")}:${pick("minute")}`,
  };
}

/** 分钟线缓存 TTL：盘中重取的间隔上限。 */
const INTRADAY_CACHE_TTL_MS = 60_000;

/** 求某个交易日所属自然周（周一）的日期键，用于周线聚合。 */
function weekKey(date: string): string {
  const cursor = new Date(`${date}T00:00:00Z`);
  const offset = (cursor.getUTCDay() + 6) % 7; // 周一 = 0
  cursor.setUTCDate(cursor.getUTCDate() - offset);
  return cursor.toISOString().slice(0, 10);
}

/**
 * 把日线聚合为周线/月线：同一桶内首开、最高、最低、末收，成交量求和。
 * 只用输入里已有的数值，缺失（未提供开高低量）时退回收盘价，不引入任何新数据点。
 */
function aggregateBars(bars: HistoryBar[], unit: "week" | "month"): HistoryBar[] {
  const buckets = new Map<string, HistoryBar>();
  const order: string[] = [];
  for (const bar of bars) {
    const key = unit === "week" ? weekKey(bar.date) : bar.date.slice(0, 7);
    const open = bar.open ?? bar.close;
    const high = bar.high ?? bar.close;
    const low = bar.low ?? bar.close;
    const existing = buckets.get(key);
    if (!existing) {
      const created: HistoryBar = { date: bar.date, open, high, low, close: bar.close };
      if (bar.volume !== undefined) created.volume = bar.volume;
      buckets.set(key, created);
      order.push(key);
      continue;
    }
    existing.high = Math.max(existing.high ?? high, high);
    existing.low = Math.min(existing.low ?? low, low);
    existing.close = bar.close;
    existing.date = bar.date;
    if (bar.volume !== undefined) existing.volume = (existing.volume ?? 0) + bar.volume;
  }
  return order.map((key) => buckets.get(key)).filter((bar): bar is HistoryBar => bar !== undefined);
}

/**
 * Normalize Yahoo's marketState. When the upstream value is missing, derive it from
 * the regular trading period; never guess beyond that (returns "unknown").
 */
export function normalizeMarketState(
  raw?: string,
  period?: { start?: number; end?: number },
  nowMs: number = Date.now(),
): MarketState {
  const value = raw?.trim().toUpperCase();
  switch (value) {
    case "PRE":
    case "PREPRE":
      return "pre";
    case "REGULAR":
      return "regular";
    case "POST":
    case "POSTPOST":
      return "post";
    case "CLOSED":
      return "closed";
    default:
      break;
  }
  if (typeof period?.start === "number" && typeof period?.end === "number") {
    const nowSeconds = Math.floor(nowMs / 1000);
    if (nowSeconds < period.start) return "pre";
    if (nowSeconds <= period.end) return "regular";
    return "post";
  }
  return "unknown";
}

interface YahooChartMeta {
  currency?: string;
  symbol?: string;
  longName?: string;
  shortName?: string;
  regularMarketPrice?: number;
  chartPreviousClose?: number;
  previousClose?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  regularMarketTime?: number;
  marketState?: string;
  currentTradingPeriod?: { regular?: { start?: number; end?: number } };
}

function yahooQuoteFromMeta(meta: YahooChartMeta, symbol: string): Quote {
  const price = numberOrUndefined(meta.regularMarketPrice);
  if (price === undefined)
    throw new MarketDataError("parse", `Yahoo chart for ${symbol} has no market price`);
  const previousClose =
    numberOrUndefined(meta.chartPreviousClose) ?? numberOrUndefined(meta.previousClose) ?? price;
  const change = price - previousClose;
  const changePercent = previousClose === 0 ? 0 : (change / previousClose) * 100;
  return {
    symbol: meta.symbol ?? symbol,
    name: meta.longName ?? meta.shortName,
    market: resolveMarket(symbol),
    currency: meta.currency,
    price,
    previousClose,
    change,
    changePercent,
    dayHigh: numberOrUndefined(meta.regularMarketDayHigh),
    dayLow: numberOrUndefined(meta.regularMarketDayLow),
    volume: numberOrUndefined(meta.regularMarketVolume),
    fiftyTwoWeekHigh: numberOrUndefined(meta.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: numberOrUndefined(meta.fiftyTwoWeekLow),
    asOf: new Date((meta.regularMarketTime ?? Math.floor(Date.now() / 1000)) * 1000).toISOString(),
    source: "yahoo",
    marketState: normalizeMarketState(meta.marketState, meta.currentTradingPeriod?.regular),
  };
}

export interface YahooProviderOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

/** US/HK primary source and A-share fallback. Uses public chart/search endpoints. */
export class YahooFinanceProvider implements MarketDataProvider {
  readonly id = "yahoo" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(options: YahooProviderOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.baseUrl = options.baseUrl ?? YAHOO_BASE;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  supports(): boolean {
    return true;
  }

  private async request(url: string): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "Mozilla/5.0 (compatible; LingWu/1.0)",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (error instanceof MarketDataError) throw error;
      const detail = error instanceof Error ? error.message : "network request failed";
      throw new MarketDataError("network", `Yahoo Finance request failed: ${detail}`);
    }
    if (!response.ok)
      throw new MarketDataError(
        classifyStatus(response.status),
        `Yahoo Finance responded ${response.status}`,
        response.status,
      );
    return response;
  }

  async getQuote(symbol: string): Promise<Quote> {
    const normalized = normalizeYahooSymbol(symbol);
    if (!SYMBOL_PATTERN.test(normalized))
      throw new MarketDataError("unsupported", `Invalid symbol: ${symbol}`);
    const url = `${this.baseUrl}/v8/finance/chart/${encodeURIComponent(normalized)}?range=1d&interval=1d&includePrePost=false`;
    const response = await this.request(url);
    const payload = (await readJson(response)) as {
      chart?: {
        result?: { meta?: YahooChartMeta }[];
        error?: { code?: string; description?: string } | null;
      };
    };
    const chartError = payload.chart?.error;
    if (chartError)
      throw new MarketDataError(
        chartError.code === "Not Found" ? "not_found" : "parse",
        chartError.description ?? "Yahoo Finance chart error",
      );
    const meta = payload.chart?.result?.[0]?.meta;
    if (!meta) throw new MarketDataError("not_found", `No quote found for ${symbol}`);
    return yahooQuoteFromMeta(meta, normalized);
  }

  async searchSymbols(query: string, limit = 10): Promise<SymbolMatch[]> {
    const term = query.trim();
    if (!term || term.length > 64) return [];
    const url = `${this.baseUrl}/v1/finance/search?q=${encodeURIComponent(term)}&quotesCount=${Math.min(Math.max(limit, 1), 50)}&newsCount=0`;
    const response = await this.request(url);
    const payload = (await readJson(response)) as {
      quotes?: {
        symbol?: string;
        shortname?: string;
        longname?: string;
        exchange?: string;
        exchDisp?: string;
        quoteType?: string;
        sector?: string;
      }[];
    };
    const matches: SymbolMatch[] = [];
    for (const quote of payload.quotes ?? []) {
      if (!quote.symbol || !SYMBOL_PATTERN.test(quote.symbol)) continue;
      if (
        !["EQUITY", "ETF", "INDEX", "MUTUALFUND", "CRYPTOCURRENCY"].includes(
          quote.quoteType ?? "EQUITY",
        )
      )
        continue;
      matches.push({
        symbol: quote.symbol,
        name: quote.longname ?? quote.shortname ?? quote.symbol,
        market: resolveMarket(quote.symbol),
        exchange: quote.exchDisp ?? quote.exchange,
        type: quote.quoteType,
        sector: quote.sector,
      });
      if (matches.length >= limit) break;
    }
    return matches;
  }

  async getIndexData(): Promise<Quote[]> {
    const quotes = await Promise.all(
      BRIEFING_INDEXES.map(async (index) => {
        const quote = await this.getQuote(index.symbol);
        return { ...quote, name: index.name };
      }),
    );
    return quotes;
  }

  async getHistory(symbol: string, range: HistoryRange = "1y"): Promise<HistoryBar[]> {
    return this.chart(symbol, range, "1d");
  }

  /** 盘中分钟线：range 1d/5d 对应 interval 1m/5m，供「分时 / 五日」使用。 */
  async getIntraday(
    symbol: string,
    range: "1d" | "5d",
    interval: "1m" | "5m",
  ): Promise<HistoryBar[]> {
    return this.chart(symbol, range, interval);
  }

  /**
   * 拉取 Yahoo chart 并归一化为 OHLCV 柱。
   * includePrePost=false 只保留常规交易时段；分钟线按时区拆出 date/time 两个字段。
   */
  private async chart(symbol: string, range: string, interval: string): Promise<HistoryBar[]> {
    const normalized = normalizeYahooSymbol(symbol);
    if (!SYMBOL_PATTERN.test(normalized))
      throw new MarketDataError("unsupported", `Invalid symbol: ${symbol}`);
    const url = `${this.baseUrl}/v8/finance/chart/${encodeURIComponent(normalized)}?range=${range}&interval=${interval}&includePrePost=false`;
    const response = await this.request(url);
    const payload = (await readJson(response)) as {
      chart?: {
        result?: {
          timestamp?: number[];
          meta?: { exchangeTimezoneName?: string };
          indicators?: {
            quote?: {
              open?: (number | null)[];
              high?: (number | null)[];
              low?: (number | null)[];
              close?: (number | null)[];
              volume?: (number | null)[];
            }[];
          };
        }[];
        error?: { code?: string; description?: string } | null;
      };
    };
    const chartError = payload.chart?.error;
    if (chartError)
      throw new MarketDataError(
        chartError.code === "Not Found" ? "not_found" : "parse",
        chartError.description ?? "Yahoo Finance chart error",
      );
    const result = payload.chart?.result?.[0];
    const timestamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0] ?? {};
    const timeZone = result?.meta?.exchangeTimezoneName;
    const intraday = interval !== "1d" && interval !== "1wk" && interval !== "1mo";
    const bars: HistoryBar[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const timestamp = timestamps[i];
      const close = quote.close?.[i];
      if (typeof timestamp !== "number" || typeof close !== "number" || !Number.isFinite(close))
        continue;
      const bar: HistoryBar = {
        date: new Date(timestamp * 1000).toISOString().slice(0, 10),
        close,
      };
      const open = finite(quote.open?.[i]);
      const high = finite(quote.high?.[i]);
      const low = finite(quote.low?.[i]);
      const volume = finite(quote.volume?.[i]);
      if (open !== undefined) bar.open = open;
      if (high !== undefined) bar.high = high;
      if (low !== undefined) bar.low = low;
      if (volume !== undefined) bar.volume = volume;
      if (intraday) {
        const parts = exchangeTime(timestamp * 1000, timeZone ?? "UTC");
        bar.date = parts.date;
        bar.time = parts.time;
      }
      bars.push(bar);
    }
    if (bars.length === 0) throw new MarketDataError("not_found", `No history found for ${symbol}`);
    return bars;
  }
}

export interface AkshareProviderOptions {
  pythonRunner?: PythonRunner;
  timeoutMs?: number;
}

const AKSHARE_SCRIPT = (code: string) => `
import json
import akshare as ak
df = ak.stock_bid_ask_em(symbol="${code}")
data = {str(row["item"]): row["value"] for _, row in df.iterrows()}
print(json.dumps(data, ensure_ascii=False))
`;

/**
 * 场外基金净值脚本：取最新一日的单位净值与日增长率。
 * 列名来自 AKShare `fund_open_fund_info_em`（净值日期 / 单位净值 / 日增长率）。
 */
const AKSHARE_FUND_SCRIPT = (code: string) => `
import json
import akshare as ak
df = ak.fund_open_fund_info_em(symbol="${code}", indicator="单位净值走势")
if df is None or len(df) == 0:
    print("{}")
else:
    row = df.iloc[-1]
    print(json.dumps({"净值日期": str(row["净值日期"]), "单位净值": row["单位净值"], "日增长率": row["日增长率"]}, ensure_ascii=False, default=str))
`;

/**
 * A 股估值脚本：取最新交易日的 PE(TTM) / 市净率 / 总市值。
 * 列名来自 AKShare `stock_value_em`（数据日期 / 当日收盘价 / ... / PE(TTM) / 市净率 / 总市值）。
 * 仅支持 A 股个股，ETF 与场外基金无此数据。
 */
const AKSHARE_VALUE_SCRIPT = (code: string) => `
import json
import akshare as ak
df = ak.stock_value_em(symbol="${code}")
if df is None or len(df) == 0:
    print("{}")
else:
    row = df.iloc[-1]
    print(json.dumps({"PE(TTM)": row["PE(TTM)"], "市净率": row["市净率"], "总市值": row["总市值"]}, ensure_ascii=False, default=str))
`;

/**
 * 估值历史脚本：拉取近十年 PE(TTM) 与 PB 序列（百度股市通口径）。
 * 用于 M4 相对中位 PE/PB 估值带与 M7 情绪分位。
 * 返回 {"records": [{date, pe_ttm, pb}, ...]}，接口失败输出空 records。
 */
const AKSHARE_VALUATION_HISTORY_SCRIPT = (code: string) => `
import json
import akshare as ak
out = {"records": []}
try:
    merged = {}
    for key, ind in (("pe_ttm", "市盈率(TTM)"), ("pb", "市净率")):
        try:
            df = ak.stock_zh_valuation_baidu(symbol="${code}", indicator=ind, period="近十年")
            for _, r in df.iterrows():
                d = str(r.get("date") or "").replace("-", "")
                if not d or d in ("nan", "NaT"):
                    continue
                v = r.get("value")
                try:
                    v = float(v)
                except (TypeError, ValueError):
                    v = None
                merged.setdefault(d, {})[key] = v
        except Exception:
            pass
    out["records"] = [
        {"date": d, "pe_ttm": v.get("pe_ttm"), "pb": v.get("pb")}
        for d, v in sorted(merged.items())
    ]
except Exception:
    pass
print(json.dumps(out, ensure_ascii=False, default=str))
`;

/**
 * 分红历史脚本：东财分红明细，仅保留「已实施」现金分红。
 * 返回 {"records": [{period, cash_div_tax}, ...]}，按报告期倒序。
 * 用于 M4 DDM 估值；接口失败输出空 records。
 */
const AKSHARE_DIVIDENDS_SCRIPT = (code: string) => `
import json
import akshare as ak
out = {"records": []}
try:
    df = ak.stock_fhps_detail_em(symbol="${code}")
    recs = []
    for _, r in df.iterrows():
        period = str(r.get("报告期", "") or "").replace("-", "")
        proc = str(r.get("方案进度", "") or "")
        per10 = r.get("现金分红-现金分红比例")
        try:
            per10 = float(per10)
        except (TypeError, ValueError):
            per10 = None
        if not period or "实施" not in proc or per10 is None or not (per10 > 0):
            continue
        recs.append({"period": period, "cash_div_tax": round(per10 / 10.0, 4)})
    recs.sort(key=lambda x: x["period"], reverse=True)
    out["records"] = recs
except Exception:
    pass
print(json.dumps(out, ensure_ascii=False, default=str))
`;

/**
 * 10 年财务指标历史脚本：新浪 stock_financial_analysis_indicator（按日期升序）。
 * 只保留年报口径（period 以 1231 结尾），返回 revenue/n_income 总量与每股口径，
 * 用于 M3 正常化增速。接口失败输出空 records。
 */
const AKSHARE_FINANCIALS_SCRIPT = (code: string) => `
import json
import akshare as ak
out = {"records": []}
try:
    df = ak.stock_financial_analysis_indicator(symbol="${code}")
    recs = []
    for _, r in df.iterrows():
        period = str(r.get("日期", "") or "").replace("-", "")
        # 新浪按日期升序返回，含季报/中报；只用年报（YYYY1231）做正常化增速
        if len(period) != 8 or not period.endswith("1231"):
            continue
        def f(v):
            try:
                return float(v)
            except (TypeError, ValueError):
                return None
        eps = f(r.get("摊薄每股收益(元)")) or f(r.get("加权每股收益(元)")) or f(r.get("每股收益"))
        roe = f(r.get("净资产收益率(%)"))
        recs.append({
            "period": period,
            "roe": roe,
            "eps": eps,
            "ocfps": f(r.get("每股经营性现金流(元)")) or f(r.get("每股经营现金流")),
        })
    out["records"] = recs
except Exception:
    pass
print(json.dumps(out, ensure_ascii=False, default=str))
`;

/**
 * 完整财务历史脚本：合并利润表 + 现金流量表 + 财务指标，输出 M2/M3/M5 所需全字段。
 *
 * 数据源（新浪，`stock_financial_report_sina` + `stock_financial_analysis_indicator`）：
 * - 利润表：营业收入、净利润（总量，用于 M3 营收/净利同比、M2 现金流对净利）
 * - 现金流量表：经营活动产生的现金流量净额（M2 现金流质量）
 * - 财务指标：ROE、销售毛利率、销售净利率、资产负债率、摊薄每股收益（M2/M5/相对估值）
 *
 * 只保留年报口径（报告日 YYYY1231），按报告日升序。返回 {"records": [{period, revenue,
 * n_income, n_cashflow_act, roe, gross_margin, net_margin, debt_to_assets, eps}, ...]}。
 * 任一子接口失败都整体降级输出空 records（不臆造部分数据）。
 */
const AKSHARE_FINANCIALS_FULL_SCRIPT = (code: string) => `
import json
import akshare as ak
out = {"records": []}

def tof(v):
    try:
        if v is None:
            return None
        f = float(v)
        return f if f == f else None  # NaN -> None
    except (TypeError, ValueError):
        return None

def period8(rep_date):
    s = str(rep_date or "")
    s = s.replace("-", "").strip()
    return s if len(s) == 8 and s.endswith("1231") else None

try:
    prefix = "sh" if "${code}".startswith("6") else "sz"
    # 利润表：营业收入 / 净利润 / 营业成本（毛利率由 (营收-营业成本)/营收 计算）
    income = {}
    try:
        di = ak.stock_financial_report_sina(stock=prefix + "${code}", symbol="利润表")
        for _, r in di.iterrows():
            p = period8(r.get("报告日"))
            if p is None:
                continue
            rev = tof(r.get("营业收入"))
            cost = tof(r.get("营业成本"))
            gm = None
            if rev is not None and cost is not None and rev > 0:
                gm = round((rev - cost) / rev * 100, 4)
            income[p] = {
                "revenue": rev,
                "n_income": tof(r.get("净利润")),
                "gross_margin": gm,
            }
    except Exception:
        pass
    # 现金流量表：经营活动产生的现金流量净额
    cashflow = {}
    try:
        dc = ak.stock_financial_report_sina(stock=prefix + "${code}", symbol="现金流量表")
        for _, r in dc.iterrows():
            p = period8(r.get("报告日"))
            if p is None:
                continue
            cashflow[p] = tof(r.get("经营活动产生的现金流量净额"))
    except Exception:
        pass
    # 财务指标：ROE / 毛利率 / 净利率 / 资产负债率 / EPS
    ind = {}
    try:
        df = ak.stock_financial_analysis_indicator(symbol="${code}")
        for _, r in df.iterrows():
            p = period8(r.get("日期"))
            if p is None:
                continue
            eps = tof(r.get("摊薄每股收益(元)")) or tof(r.get("加权每股收益(元)")) or tof(r.get("每股收益"))
            ind[p] = {
                "roe": tof(r.get("净资产收益率(%)")),
                "net_margin": tof(r.get("销售净利率(%)")),
                "debt_to_assets": tof(r.get("资产负债率(%)")),
                "eps": eps,
            }
    except Exception:
        pass
    # 合并：以利润表 + 财务指标的年报期为并集，按报告日升序
    periods = sorted(set(income) | set(ind))
    recs = []
    for p in periods:
        rec = {"period": p}
        inc = income.get(p) or {}
        di = ind.get(p) or {}
        rec["revenue"] = inc.get("revenue")
        rec["n_income"] = inc.get("n_income")
        rec["n_cashflow_act"] = cashflow.get(p)
        rec["roe"] = di.get("roe")
        rec["gross_margin"] = inc.get("gross_margin")
        rec["net_margin"] = di.get("net_margin")
        rec["debt_to_assets"] = di.get("debt_to_assets")
        rec["eps"] = di.get("eps")
        recs.append(rec)
    out["records"] = recs
except Exception:
    pass
print(json.dumps(out, ensure_ascii=False, default=str))
`;

/**
 * 治理事件脚本：股权质押比例 + 前十大股东集中度（东财，best-effort）。
 * 返回 {"records": [{kind, date, ratio, description}, ...]}；任一接口失败只缺对应项，
 * 全部失败输出空 records（中性计，不臆测）。
 */
const AKSHARE_GOVERNANCE_SCRIPT = (code: string) => `
import json
import datetime
import akshare as ak
out = {"records": []}
recs = []
# 股权质押比例：接口只接受 date（YYYYMMDD，需有效交易日），返回全市场，按股票代码过滤。
# 从近 10 个交易日里从后往前尝试，取第一个能取到数据的交易日。
try:
    for offset in range(10):
        d = (datetime.datetime.now() - datetime.timedelta(days=offset)).strftime("%Y%m%d")
        try:
            df = ak.stock_gpzy_pledge_ratio_em(date=d)
        except Exception:
            continue
        if df is None or df.empty or "股票代码" not in df.columns:
            continue
        hit = df[df["股票代码"].astype(str).str.zfill(6) == "${code}"]
        if hit.empty:
            continue
        row = hit.iloc[-1]
        ratio = None
        try:
            ratio = float(str(row.get("质押比例") or "").replace("%", "")) / 100.0
        except (TypeError, ValueError):
            pass
        if ratio is not None and ratio > 0:
            recs.append({
                "kind": "pledges",
                "date": d,
                "ratio": ratio,
                "description": "股权质押比例 %.0f%%" % (ratio * 100),
            })
        break
except Exception:
    pass
# 前十大股东集中度：symbol 需带交易所前缀（sh/sz），返回最近一期十大股东。
try:
    prefix = "sh" if "${code}".startswith("6") else "sz"
    df10 = ak.stock_gdfx_top_10_em(symbol=prefix + "${code}")
    if df10 is not None and not df10.empty:
        ratio_col = next((c for c in ("占总股本持股比例", "占总股本比例", "持股比例", "占总股本比例(%)") if c in df10.columns), None)
        if ratio_col is not None:
            ratios = []
            for _, r in df10.iterrows():
                try:
                    v = float(r.get(ratio_col))
                except (TypeError, ValueError):
                    continue
                # 东财该列整列都是「百分数」形式（如 54.0、7.63、0.86），统一除以 100 归一为小数。
                ratios.append(v / 100.0)
            if ratios:
                top10 = round(sum(ratios[:10]), 4)
                recs.append({
                    "kind": "control",
                    "date": datetime.datetime.now().strftime("%Y%m%d"),
                    "ratio": top10,
                    "description": "前十大股东合计持股 %.0f%%" % (top10 * 100),
                })
except Exception:
    pass
out["records"] = recs
print(json.dumps(out, ensure_ascii=False, default=str))
`;

const defaultPythonRunner: PythonRunner = (script, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      process.env.AKSHARE_PYTHON ?? "python3",
      ["-c", script],
      {
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        env: process.env,
      },
      (error, stdout) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          const timedOut = code === "ETIMEDOUT" || (error as { killed?: boolean }).killed;
          reject(
            new MarketDataError(
              timedOut ? "timeout" : "network",
              timedOut ? "AKShare helper timed out" : "AKShare helper failed to run",
            ),
          );
          return;
        }
        resolve(stdout);
      },
    );
  });

/** A-share fallback that shells out to an AKShare helper. Keep it opt-in via configuration. */
export class AkshareProvider implements MarketDataProvider {
  readonly id = "akshare" as const;
  private readonly pythonRunner: PythonRunner;
  private readonly timeoutMs: number;

  constructor(options: AkshareProviderOptions = {}) {
    this.pythonRunner = options.pythonRunner ?? defaultPythonRunner;
    this.timeoutMs =
      options.timeoutMs ??
      Number(process.env.MARKET_DATA_AKSHARE_TIMEOUT_MS ?? DEFAULT_AKSHARE_TIMEOUT_MS);
  }

  supports(market: Market): boolean {
    return market === "CN";
  }

  private static bareCode(symbol: string): string {
    return symbol
      .toUpperCase()
      .replace(/\.(SS|SZ|SH|BJ|OF)$/i, "")
      .trim();
  }

  /** 场外基金代码以 `.OF` 结尾（如 000930.OF），走基金净值接口而非股票行情。 */
  private static isOpenFund(symbol: string): boolean {
    return /\.OF$/i.test(symbol.trim());
  }

  async getQuote(symbol: string): Promise<Quote> {
    return AkshareProvider.isOpenFund(symbol)
      ? this.getFundQuote(symbol)
      : this.getStockQuote(symbol);
  }

  /** 股票行情：AKShare 实时买卖盘（现价 / 昨收 / 涨跌）。 */
  private async getStockQuote(symbol: string): Promise<Quote> {
    const code = AkshareProvider.bareCode(symbol);
    if (!CODE_PATTERN.test(code))
      throw new MarketDataError("unsupported", `Invalid A-share code: ${symbol}`);
    let stdout: string;
    try {
      stdout = await this.pythonRunner(AKSHARE_SCRIPT(code), this.timeoutMs);
    } catch (error) {
      if (error instanceof MarketDataError) throw error;
      throw new MarketDataError("network", "AKShare helper failed");
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      throw new MarketDataError("parse", "AKShare helper returned malformed JSON");
    }
    const price = Number(parsed.最新);
    const previousClose = Number(parsed.昨收);
    if (!Number.isFinite(price) || !Number.isFinite(previousClose))
      throw new MarketDataError("parse", `AKShare has no quote for ${symbol}`);
    const change = price - previousClose;
    // 估值数据（PE/PB/市值）为增强信息：获取失败时静默忽略，不影响主报价返回。
    const valuation = await this.fetchValuation(code);
    return {
      symbol: symbol.toUpperCase(),
      name: typeof parsed.名称 === "string" ? (parsed.名称 as string) : undefined,
      market: "CN",
      currency: "CNY",
      price,
      previousClose,
      change,
      changePercent: previousClose === 0 ? 0 : (change / previousClose) * 100,
      dayHigh: Number.isFinite(Number(parsed.最高)) ? Number(parsed.最高) : undefined,
      dayLow: Number.isFinite(Number(parsed.最低)) ? Number(parsed.最低) : undefined,
      volume: Number.isFinite(Number(parsed.总手)) ? Number(parsed.总手) : undefined,
      ...(valuation?.peTTM !== undefined ? { peTTM: valuation.peTTM } : {}),
      ...(valuation?.pb !== undefined ? { pb: valuation.pb } : {}),
      ...(valuation?.marketCap !== undefined ? { marketCap: valuation.marketCap } : {}),
      asOf: new Date().toISOString(),
      source: "akshare",
    };
  }

  /**
   * 拉取 A 股估值（PE TTM / PB / 总市值）。
   * 任何失败（脚本异常、JSON 损坏、字段缺失）都返回 undefined，由调用方静默降级为无估值。
   */
  private async fetchValuation(
    code: string,
  ): Promise<{ peTTM?: number; pb?: number; marketCap?: number } | undefined> {
    try {
      const stdout = await this.pythonRunner(AKSHARE_VALUE_SCRIPT(code), this.timeoutMs);
      const parsed = JSON.parse(stdout) as Record<string, unknown>;
      const pe = Number(parsed["PE(TTM)"]);
      const pb = Number(parsed.市净率);
      const cap = Number(parsed.总市值);
      const result: { peTTM?: number; pb?: number; marketCap?: number } = {};
      if (Number.isFinite(pe) && pe > 0) result.peTTM = pe;
      if (Number.isFinite(pb) && pb > 0) result.pb = pb;
      if (Number.isFinite(cap) && cap > 0) result.marketCap = cap;
      return Object.keys(result).length > 0 ? result : undefined;
    } catch {
      // 估值属增强数据，失败不抛错，避免拖垮主行情。
      return undefined;
    }
  }

  /** 场外基金净值：AKShare 单位净值走势，取最新一日。 */
  private async getFundQuote(symbol: string): Promise<Quote> {
    const code = AkshareProvider.bareCode(symbol);
    if (!CODE_PATTERN.test(code))
      throw new MarketDataError("unsupported", `Invalid fund code: ${symbol}`);
    let stdout: string;
    try {
      stdout = await this.pythonRunner(AKSHARE_FUND_SCRIPT(code), this.timeoutMs);
    } catch (error) {
      if (error instanceof MarketDataError) throw error;
      throw new MarketDataError("network", "AKShare helper failed");
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      throw new MarketDataError("parse", "AKShare helper returned malformed JSON");
    }
    const price = Number(parsed.单位净值);
    if (!Number.isFinite(price))
      throw new MarketDataError("parse", `AKShare has no fund nav for ${symbol}`);
    // 日增长率已是百分数；据此反推上一交易日净值，便于与股票口径统一。
    const growth = Number(parsed.日增长率);
    const changePercent = Number.isFinite(growth) ? growth : 0;
    const previousClose = changePercent === -100 ? price : price / (1 + changePercent / 100);
    const change = price - previousClose;
    const navDate = typeof parsed.净值日期 === "string" ? parsed.净值日期 : "";
    const asOf = /^\d{4}-\d{2}-\d{2}/.test(navDate)
      ? `${navDate.slice(0, 10)}T00:00:00.000Z`
      : new Date().toISOString();
    return {
      symbol: symbol.toUpperCase(),
      market: "CN",
      currency: "CNY",
      price,
      previousClose,
      change,
      changePercent,
      asOf,
      source: "akshare",
      pricing: "nav",
    };
  }

  async searchSymbols(): Promise<SymbolMatch[]> {
    throw new MarketDataError("unsupported", "AKShare symbol search is not implemented");
  }

  async getIndexData(): Promise<Quote[]> {
    throw new MarketDataError("unsupported", "AKShare index data is not implemented");
  }

  async getHistory(): Promise<HistoryBar[]> {
    throw new MarketDataError("unsupported", "AKShare history is not implemented");
  }

  /**
   * 近十年 PE(TTM) / PB 估值历史序列（升序），供相对估值与情绪分位使用。
   * 任何失败返回空数组（降级，不阻断）。
   */
  async getValuationHistory(symbol: string): Promise<ValuationPoint[]> {
    const code = AkshareProvider.bareCode(symbol);
    if (!CODE_PATTERN.test(code)) return [];
    try {
      const stdout = await this.pythonRunner(
        AKSHARE_VALUATION_HISTORY_SCRIPT(code),
        this.timeoutMs,
      );
      const parsed = JSON.parse(stdout) as { records?: unknown };
      if (!Array.isArray(parsed.records)) return [];
      const points: ValuationPoint[] = [];
      for (const item of parsed.records) {
        const row = item as Record<string, unknown>;
        const date = typeof row.date === "string" ? row.date : "";
        const num = (v: unknown) => {
          const n = Number(v);
          return Number.isFinite(n) && n > 0 ? n : undefined;
        };
        if (!date) continue;
        points.push({
          date,
          pe_ttm: num(row.pe_ttm),
          pb: num(row.pb),
        });
      }
      return points;
    } catch {
      return [];
    }
  }

  /** 分红历史（已实施现金分红，按报告期倒序），供 DDM 估值使用。任何失败返回空数组。 */
  async getDividends(symbol: string): Promise<DividendRecord[]> {
    const code = AkshareProvider.bareCode(symbol);
    if (!CODE_PATTERN.test(code)) return [];
    try {
      const stdout = await this.pythonRunner(AKSHARE_DIVIDENDS_SCRIPT(code), this.timeoutMs);
      const parsed = JSON.parse(stdout) as { records?: unknown };
      if (!Array.isArray(parsed.records)) return [];
      const records: DividendRecord[] = [];
      for (const item of parsed.records) {
        const row = item as Record<string, unknown>;
        const period = typeof row.period === "string" ? row.period : "";
        const cash = Number(row.cash_div_tax);
        if (!period || !Number.isFinite(cash) || cash <= 0) continue;
        records.push({ period, cash_div_tax: cash });
      }
      return records;
    } catch {
      return [];
    }
  }

  /** 10 年财务指标历史（年报口径，升序），供 M3 正常化增速。任何失败返回空数组。 */
  async getFinancialHistory(symbol: string): Promise<FinancialHistoryPoint[]> {
    const code = AkshareProvider.bareCode(symbol);
    if (!CODE_PATTERN.test(code)) return [];
    try {
      const stdout = await this.pythonRunner(AKSHARE_FINANCIALS_SCRIPT(code), this.timeoutMs);
      const parsed = JSON.parse(stdout) as { records?: unknown };
      if (!Array.isArray(parsed.records)) return [];
      const points: FinancialHistoryPoint[] = [];
      for (const item of parsed.records) {
        const row = item as Record<string, unknown>;
        const period = typeof row.period === "string" ? row.period : "";
        if (!period) continue;
        const num = (v: unknown) => {
          const n = Number(v);
          return Number.isFinite(n) ? n : undefined;
        };
        points.push({ period, roe: num(row.roe), eps: num(row.eps), ocfps: num(row.ocfps) });
      }
      return points;
    } catch {
      return [];
    }
  }

  /**
   * 完整财务历史（年报口径，升序），供 M2 财务质量 / M3 成长性 / M5 护城河使用。
   * 任何失败返回空数组（降级，不阻断）。
   */
  async getFinancialStatements(symbol: string): Promise<FinancialStatementPoint[]> {
    const code = AkshareProvider.bareCode(symbol);
    if (!CODE_PATTERN.test(code)) return [];
    try {
      const stdout = await this.pythonRunner(AKSHARE_FINANCIALS_FULL_SCRIPT(code), this.timeoutMs);
      const parsed = JSON.parse(stdout) as { records?: unknown };
      if (!Array.isArray(parsed.records)) return [];
      const points: FinancialStatementPoint[] = [];
      for (const item of parsed.records) {
        const row = item as Record<string, unknown>;
        const period = typeof row.period === "string" ? row.period : "";
        if (!period) continue;
        const num = (v: unknown) => {
          const n = Number(v);
          return Number.isFinite(n) ? n : undefined;
        };
        points.push({
          period,
          revenue: num(row.revenue),
          n_income: num(row.n_income),
          n_cashflow_act: num(row.n_cashflow_act),
          roe: num(row.roe),
          gross_margin: num(row.gross_margin),
          net_margin: num(row.net_margin),
          debt_to_assets: num(row.debt_to_assets),
          eps: num(row.eps),
        });
      }
      return points;
    } catch {
      return [];
    }
  }

  /** 治理事件（股权质押 / 前十大股东集中度），供 M6 治理分析。任何失败返回空数组。 */
  async getGovernanceEvents(symbol: string): Promise<GovernanceEvent[]> {
    const code = AkshareProvider.bareCode(symbol);
    if (!CODE_PATTERN.test(code)) return [];
    try {
      const stdout = await this.pythonRunner(AKSHARE_GOVERNANCE_SCRIPT(code), this.timeoutMs);
      const parsed = JSON.parse(stdout) as { records?: unknown };
      if (!Array.isArray(parsed.records)) return [];
      const records: GovernanceEvent[] = [];
      for (const item of parsed.records) {
        const row = item as Record<string, unknown>;
        const kind = typeof row.kind === "string" ? row.kind : "";
        const ratio = Number(row.ratio);
        records.push({
          kind,
          date: typeof row.date === "string" ? row.date : "",
          ratio: Number.isFinite(ratio) ? ratio : undefined,
          description: typeof row.description === "string" ? row.description : "",
        });
      }
      return records;
    } catch {
      return [];
    }
  }
}

/** 单点估值历史：PE(TTM) 与 PB。 */
export interface ValuationPoint {
  date: string;
  pe_ttm?: number;
  pb?: number;
}

/** 单条已实施现金分红（每股，元）。 */
export interface DividendRecord {
  period: string;
  cash_div_tax: number;
}

/** 单期财务指标历史（年报口径，升序）。 */
export interface FinancialHistoryPoint {
  period: string;
  roe?: number;
  eps?: number;
  ocfps?: number;
}

/**
 * 单期完整财务记录（年报口径，升序）。字段口径与 finance-db 的 FinancialRecord 对齐，
 * 由 AkShare 利润表 + 现金流量表 + 财务指标合并而成，用于点亮 M2/M3/M5。
 * 单位：revenue/n_income/n_cashflow_act 为元；roe/gross_margin/net_margin/debt_to_assets 为百分数（如 15.2 表示 15.2%）。
 */
export interface FinancialStatementPoint {
  period: string;
  revenue?: number;
  n_income?: number;
  n_cashflow_act?: number;
  roe?: number;
  gross_margin?: number;
  net_margin?: number;
  debt_to_assets?: number;
  eps?: number;
}

/** 单条治理事件（股权质押 / 前十大股东集中度）。 */
export interface GovernanceEvent {
  kind: string;
  date: string;
  ratio?: number;
  description: string;
}

interface CacheEntry {
  value: Quote;
  expiresAt: number;
  staleUntil: number;
}

export interface AuthoritativeSource {
  supportsRealtimeQuote?(symbol: string): boolean;
  latestRealtimeQuotes?(symbols: readonly string[], now?: Date): Promise<Map<string, Quote>>;
  latestQuote(
    symbol: string,
    now?: Date,
  ): Promise<{ ok: true; quote: Quote } | { ok: false; reason: string }>;
  latestHistory(
    symbol: string,
    range: HistoryRange,
    now?: Date,
  ): Promise<{ ok: true; bars: HistoryBar[] } | { ok: false; reason: string }>;
}

export interface MarketDataServiceOptions {
  fetch?: typeof fetch;
  yahoo?: MarketDataProvider;
  akshare?: MarketDataProvider | null;
  cacheTtlMs?: number;
  staleTtlMs?: number;
  maxCacheEntries?: number;
  /** Deadline for one symbol across the whole provider chain. */
  quoteTimeoutMs?: number;
  /** Deadline for one symbol search (product threshold: 5s). */
  searchTimeoutMs?: number;
  /** Deadline for one daily-history request. */
  historyTimeoutMs?: number;
  /** Daily-history cache TTL (default 30 minutes). */
  historyCacheTtlMs?: number;
  /** Set false to skip the AKShare fallback entirely. */
  akshareEnabled?: boolean;
  /** Set false to skip returning an expired cache when providers fail. */
  staleFallbackEnabled?: boolean;
  /**
   * Authoritative finance database. Undefined uses FINANCEDB_API_BASE / FINANCEDB_API_KEY.
   * Null skips it and keeps the cache → Yahoo → AKShare chain.
   */
  financeDb?: AuthoritativeSource | null;
  /**
   * 市场名录（全部 A 股/港股/美股/ETF/基金）搜索源。缺省时若有 FINANCEDB_API_KEY 会自动构建；
   * 显式传 null 可关闭（保持仅 Yahoo 的搜索）。
   */
  symbolCatalog?: SymbolCatalog | null;
  /** 名录索引落盘目录；缺省只放内存（进程内复用，重启后重拉）。 */
  symbolCatalogCacheDir?: string;
  now?: () => number;
  onError?: (context: MarketDataLogContext, error: unknown) => void;
}

function envNumber(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function defaultErrorLogger(context: MarketDataLogContext, error: unknown) {
  console.error({
    timestamp: new Date().toISOString(),
    context,
    error: error instanceof Error ? error.name : "Market data request failed",
  });
}

/**
 * Cached facade over market data providers.
 * For supported instruments, use the finance database's intraday snapshot first,
 * followed by Yahoo and AKShare, then the finance database's official close.
 * For other instruments, retain the official-close or NAV lookup before Yahoo/AKShare.
 * Every symbol may fall back to a labeled cached quote if providers fail.
 */
export class MarketDataService {
  private readonly yahoo: MarketDataProvider;
  private readonly akshare: MarketDataProvider | null;
  private readonly cacheTtlMs: number;
  private readonly staleTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly quoteTimeoutMs: number;
  private readonly searchTimeoutMs: number;
  private readonly historyTimeoutMs: number;
  private readonly historyCacheTtlMs: number;
  private readonly staleFallbackEnabled: boolean;
  private readonly financeDb: AuthoritativeSource | null | undefined;
  private readonly symbolCatalog: SymbolCatalog | null | undefined;
  private readonly symbolCatalogCacheDir?: string;
  private clientPromise?: Promise<FinanceDbClient | null>;
  private symbolCatalogPromise?: Promise<SymbolCatalog | null>;
  private readonly now: () => number;
  private readonly onError: (context: MarketDataLogContext, error: unknown) => void;
  private readonly cache = new Map<string, CacheEntry>();
  private realtimeBatch?: { symbols: Set<string>; quotes: Promise<Map<string, Quote> | undefined> };
  private readonly historyCache = new Map<
    string,
    { value: HistoryBar[]; expiresAt: number; staleUntil: number }
  >();
  /** 分钟线短缓存：盘中数据变化快，TTL 固定 60s，过期即重取。 */
  private readonly intradayCache = new Map<string, { value: HistoryBar[]; expiresAt: number }>();

  constructor(options: MarketDataServiceOptions = {}) {
    this.yahoo = options.yahoo ?? new YahooFinanceProvider({ fetch: options.fetch });
    const akshareEnabled =
      options.akshareEnabled ?? process.env.MARKET_DATA_AKSHARE_ENABLED !== "false";
    this.akshare =
      options.akshare === null
        ? null
        : akshareEnabled
          ? (options.akshare ?? new AkshareProvider())
          : null;
    this.cacheTtlMs = options.cacheTtlMs ?? envNumber("MARKET_DATA_CACHE_TTL_MS", 60_000);
    this.staleTtlMs = options.staleTtlMs ?? envNumber("MARKET_DATA_STALE_CACHE_TTL_MS", 300_000);
    this.maxCacheEntries =
      options.maxCacheEntries ?? envNumber("MARKET_DATA_CACHE_MAX_SIZE", 10_000);
    this.quoteTimeoutMs =
      options.quoteTimeoutMs ?? envNumber("MARKET_DATA_QUOTE_TIMEOUT_MS", DEFAULT_QUOTE_TIMEOUT_MS);
    this.searchTimeoutMs =
      options.searchTimeoutMs ?? envNumber("MARKET_DATA_SEARCH_TIMEOUT_MS", REQUEST_TIMEOUT_MS);
    this.historyTimeoutMs =
      options.historyTimeoutMs ?? envNumber("MARKET_DATA_HISTORY_TIMEOUT_MS", 10_000);
    this.historyCacheTtlMs =
      options.historyCacheTtlMs ?? envNumber("MARKET_DATA_HISTORY_CACHE_TTL_MS", 30 * 60_000);
    this.staleFallbackEnabled =
      options.staleFallbackEnabled ?? process.env.MARKET_DATA_STALE_CACHE_ENABLED !== "false";
    this.financeDb = options.financeDb;
    this.symbolCatalog = options.symbolCatalog;
    this.symbolCatalogCacheDir = options.symbolCatalogCacheDir;
    this.now = options.now ?? Date.now;
    this.onError = options.onError ?? defaultErrorLogger;
  }

  private cacheKey(symbol: string): string {
    return `quote:${normalizeYahooSymbol(symbol)}`;
  }

  private store(key: string, value: Quote) {
    const at = this.now();
    const validUntil =
      value.pricing === "realtime"
        ? Date.parse(value.asOf) + FINANCE_REALTIME_MAX_AGE_MS
        : Infinity;
    this.cache.delete(key);
    this.cache.set(key, {
      value,
      expiresAt: Math.min(at + this.cacheTtlMs, validUntil),
      staleUntil: Math.min(at + this.staleTtlMs, validUntil),
    });
    while (this.cache.size > this.maxCacheEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private readFresh(key: string): Quote | null {
    const entry = this.cache.get(key);
    return entry && entry.expiresAt > this.now() ? entry.value : null;
  }

  private readStale(key: string): Quote | null {
    const entry = this.cache.get(key);
    return entry && entry.staleUntil > this.now() ? entry.value : null;
  }

  private report(context: MarketDataLogContext, error: unknown) {
    this.onError(context, error);
  }

  private resolveFinanceDb(): Promise<AuthoritativeSource | null> {
    if (this.financeDb === null) return Promise.resolve(null);
    if (this.financeDb) return Promise.resolve(this.financeDb);
    return this.resolveClient();
  }

  /** 懒加载权威库客户端（有 key 才创建）；行情与名录共用同一实例。 */
  private resolveClient(): Promise<FinanceDbClient | null> {
    this.clientPromise ??= import("./finance-db.ts")
      .then((mod) => {
        const config = mod.financeDbConfig();
        return config.apiKey ? new mod.FinanceDbClient(config) : null;
      })
      .catch((error: unknown) => {
        this.report({ phase: "getQuote", provider: "financedb", kind: "provider_error" }, error);
        return null;
      });
    return this.clientPromise;
  }

  /**
   * 解析市场名录。显式注入优先；缺省时仅当权威库为自动构建（未显式注入 financeDb）才创建，
   * 因为只有自动构建的客户端才具备整表 list() 能力。
   */
  private resolveSymbolCatalog(): Promise<SymbolCatalog | null> {
    if (this.symbolCatalog === null) return Promise.resolve(null);
    if (this.symbolCatalog) return Promise.resolve(this.symbolCatalog);
    if (this.financeDb !== undefined) return Promise.resolve(null);
    this.symbolCatalogPromise ??= this.resolveClient().then((client) =>
      client
        ? new SymbolCatalog({
            source: client,
            ...(this.symbolCatalogCacheDir ? { cacheDir: this.symbolCatalogCacheDir } : {}),
            onError: (error) =>
              this.report(
                { phase: "searchSymbols", provider: "financedb", kind: "provider_error" },
                error,
              ),
          })
        : null,
    );
    return this.symbolCatalogPromise;
  }

  /** Batch requests made together by quote cards, watchlists, and the market briefing. */
  private realtimeQuote(source: AuthoritativeSource, symbol: string): Promise<Quote | undefined> {
    if (!this.realtimeBatch) {
      const symbols = new Set<string>();
      const quotes = Promise.resolve()
        .then(() => {
          this.realtimeBatch = undefined;
          return source.latestRealtimeQuotes?.([...symbols], new Date(this.now()));
        })
        .catch((error: unknown) => {
          this.report(
            { phase: "getRealtimeQuotes", provider: "financedb", kind: "provider_error" },
            error,
          );
          return undefined;
        });
      this.realtimeBatch = { symbols, quotes };
    }
    const normalized = normalizeYahooSymbol(symbol);
    this.realtimeBatch.symbols.add(normalized);
    return this.realtimeBatch.quotes.then((quotes) => quotes?.get(normalized));
  }

  private async authoritativeQuote(
    source: AuthoritativeSource,
    symbol: string,
    timeoutMs: number,
  ): Promise<Quote | null> {
    try {
      const hit = await withTimeout(source.latestQuote(symbol, new Date(this.now())), timeoutMs);
      return hit.ok ? hit.quote : null;
    } catch (error) {
      this.report(
        { phase: "getQuote", provider: "financedb", kind: "provider_error", symbol },
        error,
      );
      return null;
    }
  }

  private async externalQuote(symbol: string): Promise<Quote> {
    let lastError: unknown;
    try {
      return await this.yahoo.getQuote(symbol);
    } catch (error) {
      lastError = error;
      this.report({ phase: "getQuote", provider: "yahoo", kind: "provider_error", symbol }, error);
    }
    const market = resolveMarket(symbol);
    if (market === "CN" && !/\.SI$/i.test(symbol) && this.akshare?.supports(market)) {
      try {
        return await this.akshare.getQuote(symbol);
      } catch (error) {
        lastError = error;
        this.report(
          { phase: "getQuote", provider: "akshare", kind: "provider_error", symbol },
          error,
        );
      }
    }
    throw lastError instanceof MarketDataError
      ? lastError
      : new MarketDataError("network", `Unable to load a quote for ${symbol}`);
  }

  private async loadQuote(symbol: string): Promise<Quote> {
    const deadline = performance.now() + this.quoteTimeoutMs;
    const remaining = () => Math.max(1, deadline - performance.now());
    const source = await this.resolveFinanceDb();
    const realtime = source?.latestRealtimeQuotes && source.supportsRealtimeQuote?.(symbol);
    const dailyBudget = Math.min(2_500, this.quoteTimeoutMs / 3);

    if (source && realtime) {
      const quote = await withTimeout(
        this.realtimeQuote(source, symbol),
        Math.max(1, Math.min(remaining(), this.quoteTimeoutMs / 2, 2_500)),
      ).catch(() => undefined);
      if (quote) return quote;
    } else if (source) {
      const quote = await this.authoritativeQuote(
        source,
        symbol,
        Math.min(remaining(), dailyBudget),
      );
      if (quote) return quote;
    }

    try {
      // Leave time to obtain the official close when every intraday source fails.
      return await withTimeout(
        this.externalQuote(symbol),
        Math.max(1, remaining() - (realtime ? dailyBudget : 0)),
        `Timed out loading a quote for ${symbol}`,
      );
    } catch (error) {
      if (source && realtime) {
        const quote = await this.authoritativeQuote(
          source,
          symbol,
          Math.min(remaining(), dailyBudget),
        );
        if (quote) return quote;
      }
      throw error;
    }
  }

  async getQuote(symbol: string, options: { forceRefresh?: boolean } = {}): Promise<Quote> {
    const key = this.cacheKey(symbol);
    if (!options.forceRefresh) {
      const fresh = this.readFresh(key);
      if (fresh) return fresh;
    }
    try {
      const quote = await withTimeout(
        this.loadQuote(symbol),
        this.quoteTimeoutMs,
        `Timed out loading a quote for ${symbol}`,
      );
      this.store(key, quote);
      return quote;
    } catch (error) {
      if (error instanceof MarketDataError && error.kind === "timeout")
        this.report({ phase: "getQuote", provider: "chain", kind: "timeout", symbol }, error);
      if (this.staleFallbackEnabled) {
        const stale = this.readStale(key);
        if (stale) return { ...stale, source: "cache", stale: true };
      }
      throw error instanceof MarketDataError
        ? error
        : new MarketDataError("network", `Unable to load a quote for ${symbol}`);
    }
  }

  async getQuotes(symbols: string[]): Promise<Quote[]> {
    const unique = [...new Set(symbols.map((symbol) => symbol.trim()).filter(Boolean))];
    return Promise.all(unique.map((symbol) => this.getQuote(symbol)));
  }

  /**
   * Batch quotes for cards: deduplicates, preserves first-seen order and never throws.
   * Per-symbol failures land in `error`; the whole batch is bounded by `timeoutMs`.
   */
  async getBatchQuotes(
    symbols: string[],
    options: { timeoutMs?: number } = {},
  ): Promise<BatchQuoteItem[]> {
    const unique = [
      ...new Set(
        symbols
          .map((symbol) => symbol.trim())
          .filter(Boolean)
          .map((symbol) => normalizeYahooSymbol(symbol)),
      ),
    ];
    const deadline = this.now() + (options.timeoutMs ?? 10_000);
    const settled = await Promise.allSettled(
      unique.map((symbol) => {
        const remaining = Math.max(1, deadline - this.now());
        return withTimeout(
          this.getQuote(symbol),
          remaining,
          `Timed out loading a quote for ${symbol}`,
        );
      }),
    );
    return unique.map((symbol, i) => {
      const result = settled[i];
      if (result?.status === "fulfilled") {
        const quote = result.value;
        return {
          symbol,
          name: quote.name,
          market: quote.market,
          currency: quote.currency,
          price: quote.price,
          previousClose: quote.previousClose,
          change: quote.change,
          changePercent: quote.changePercent,
          ...(quote.dayOpen !== undefined ? { dayOpen: quote.dayOpen } : {}),
          ...(quote.dayHigh !== undefined ? { dayHigh: quote.dayHigh } : {}),
          ...(quote.dayLow !== undefined ? { dayLow: quote.dayLow } : {}),
          volume: quote.volume,
          ...(quote.amount !== undefined ? { amount: quote.amount } : {}),
          ...(quote.peTTM !== undefined ? { peTTM: quote.peTTM } : {}),
          ...(quote.pb !== undefined ? { pb: quote.pb } : {}),
          ...(quote.marketCap !== undefined ? { marketCap: quote.marketCap } : {}),
          asOf: quote.asOf,
          stale: quote.stale ?? false,
          source: quote.source,
          ...(quote.pricing ? { pricing: quote.pricing } : {}),
          ...(quote.upstreamSource ? { upstreamSource: quote.upstreamSource } : {}),
          ...(quote.marketState ? { marketState: quote.marketState } : {}),
        };
      }
      const error =
        result?.status === "rejected" && result.reason instanceof MarketDataError
          ? result.reason.kind
          : "provider_error";
      return { symbol, market: resolveMarket(symbol), error };
    });
  }

  /**
   * 标的全市场搜索：并行查询权威库名录（全部 A 股/港股/美股/ETF/基金）与 Yahoo。
   * 名录结果优先（覆盖全、类别/交易所准确），Yahoo 结果补齐未命中的裸代码。
   * 名录缺失或失败时静默回退 Yahoo；仅当两边都没有结果且 Yahoo 报错时，才向上抛出。
   */
  async searchSymbols(query: string, limit = 10): Promise<SymbolMatch[]> {
    if (!query.trim()) return [];
    const [catalogMatches, yahooResult] = await Promise.all([
      this.searchCatalogSymbols(query, limit),
      this.searchYahooSymbols(query, limit).then(
        (matches) => ({ matches }),
        (error: unknown) => ({ error }),
      ),
    ]);
    if ("error" in yahooResult) {
      this.report(
        { phase: "searchSymbols", provider: "yahoo", kind: "provider_error" },
        yahooResult.error,
      );
      if (catalogMatches.length === 0) {
        throw yahooResult.error instanceof MarketDataError
          ? yahooResult.error
          : new MarketDataError("network", "Symbol search failed");
      }
      return catalogMatches.slice(0, limit);
    }
    return mergeSymbolMatches(catalogMatches, yahooResult.matches, limit);
  }

  /** 权威库名录搜索；任何失败都只回报并退化为空数组，不影响 Yahoo。 */
  private async searchCatalogSymbols(query: string, limit: number): Promise<SymbolMatch[]> {
    try {
      const catalog = await this.resolveSymbolCatalog();
      return catalog ? catalog.search(query, limit) : [];
    } catch (error) {
      this.report({ phase: "searchSymbols", provider: "financedb", kind: "provider_error" }, error);
      return [];
    }
  }

  private searchYahooSymbols(query: string, limit: number): Promise<SymbolMatch[]> {
    return withTimeout(
      this.yahoo.searchSymbols(query, limit),
      this.searchTimeoutMs,
      "Timed out searching symbols",
    );
  }

  /** Daily closes with a long-lived cache; stale history is acceptable for risk metrics. */
  async getHistory(symbol: string, range: HistoryRange = "1y"): Promise<HistoryBar[]> {
    const key = `history:${normalizeYahooSymbol(symbol)}:${range}`;
    const at = this.now();
    const cached = this.historyCache.get(key);
    if (cached && cached.expiresAt > at) return cached.value;
    const source = await this.resolveFinanceDb();
    if (source) {
      try {
        const hit = await source.latestHistory(symbol, range, new Date(at));
        if (hit.ok) {
          this.historyCache.set(key, {
            value: hit.bars,
            expiresAt: at + this.historyCacheTtlMs,
            staleUntil: at + this.historyCacheTtlMs * 4,
          });
          return hit.bars;
        }
      } catch (error) {
        this.report(
          { phase: "getHistory", provider: "financedb", kind: "provider_error", symbol },
          error,
        );
      }
    }
    if (!this.yahoo.getHistory)
      throw new MarketDataError("unsupported", "History is not supported by this provider");
    try {
      const bars = await withTimeout(
        this.yahoo.getHistory(symbol, range),
        this.historyTimeoutMs,
        `Timed out loading history for ${symbol}`,
      );
      this.historyCache.set(key, {
        value: bars,
        expiresAt: at + this.historyCacheTtlMs,
        staleUntil: at + this.historyCacheTtlMs * 4,
      });
      return bars;
    } catch (error) {
      this.report(
        { phase: "getHistory", provider: "yahoo", kind: "provider_error", symbol },
        error,
      );
      if (cached && cached.staleUntil > at) return cached.value;
      throw error instanceof MarketDataError
        ? error
        : new MarketDataError("network", `Unable to load history for ${symbol}`);
    }
  }

  /**
   * 近十年 PE(TTM)/PB 估值历史序列（升序）。
   * 仅 A 股的 AkShare 源能提供；其他市场或源缺失时返回空数组（降级，不阻断）。
   */
  async getValuationHistory(symbol: string): Promise<ValuationPoint[]> {
    if (this.akshare instanceof AkshareProvider) {
      try {
        return await this.akshare.getValuationHistory(symbol);
      } catch (error) {
        this.report(
          { phase: "getValuationHistory", provider: "akshare", kind: "provider_error", symbol },
          error,
        );
      }
    }
    return [];
  }

  /** 分红历史（已实施现金分红，报告期倒序）。仅 A 股 AkShare 源能提供，否则空数组。 */
  async getDividends(symbol: string): Promise<DividendRecord[]> {
    if (this.akshare instanceof AkshareProvider) {
      try {
        return await this.akshare.getDividends(symbol);
      } catch (error) {
        this.report(
          { phase: "getDividends", provider: "akshare", kind: "provider_error", symbol },
          error,
        );
      }
    }
    return [];
  }

  /** 10 年财务指标历史（年报口径，升序）。仅 A 股 AkShare 源能提供，否则空数组。 */
  async getFinancialHistory(symbol: string): Promise<FinancialHistoryPoint[]> {
    if (this.akshare instanceof AkshareProvider) {
      try {
        return await this.akshare.getFinancialHistory(symbol);
      } catch (error) {
        this.report(
          { phase: "getFinancialHistory", provider: "akshare", kind: "provider_error", symbol },
          error,
        );
      }
    }
    return [];
  }

  /** 完整财务历史（年报口径，升序），供 M2/M3/M5。仅 A 股 AkShare 源能提供，否则空数组。 */
  async getFinancialStatements(symbol: string): Promise<FinancialStatementPoint[]> {
    if (this.akshare instanceof AkshareProvider) {
      try {
        return await this.akshare.getFinancialStatements(symbol);
      } catch (error) {
        this.report(
          { phase: "getFinancialStatements", provider: "akshare", kind: "provider_error", symbol },
          error,
        );
      }
    }
    return [];
  }

  /** 治理事件（股权质押 / 前十大股东集中度）。仅 A 股 AkShare 源能提供，否则空数组。 */
  async getGovernanceEvents(symbol: string): Promise<GovernanceEvent[]> {
    if (this.akshare instanceof AkshareProvider) {
      try {
        return await this.akshare.getGovernanceEvents(symbol);
      } catch (error) {
        this.report(
          { phase: "getGovernanceEvents", provider: "akshare", kind: "provider_error", symbol },
          error,
        );
      }
    }
    return [];
  }

  /**
   * K 线序列：按周期返回 OHLCV 柱。
   * - timeline / 5d：Yahoo 分钟线（1d×1m / 5d×5m），60s 短缓存，失败即抛错交前端显示空态；
   * - day：日线（权威库优先、Yahoo 兜底），复用 getHistory 的缓存；
   * - week / month：取两年日线后按自然周/月聚合（真实 OHLCV 聚合，不补造任何数据）。
   * 注意：周/月聚合只对同一来源的日线做首开、最高、最低、末收与量求和，不引入新数据点。
   */
  async getCandles(symbol: string, period: CandlePeriod): Promise<HistoryBar[]> {
    if (period === "timeline") return this.getIntradayBars(symbol, "1d", "1m");
    if (period === "5d") return this.getIntradayBars(symbol, "5d", "5m");
    const daily = await this.getHistory(symbol, period === "day" ? "1y" : "2y");
    if (period === "day") return daily;
    return aggregateBars(daily, period === "week" ? "week" : "month");
  }

  /** 分钟线取数：无 provider 能力时直接抛 unsupported，不做任何近似。 */
  private async getIntradayBars(
    symbol: string,
    range: "1d" | "5d",
    interval: "1m" | "5m",
  ): Promise<HistoryBar[]> {
    const load = this.yahoo.getIntraday?.bind(this.yahoo);
    if (!load)
      throw new MarketDataError("unsupported", "Intraday bars are not supported by this provider");
    const key = `intraday:${normalizeYahooSymbol(symbol)}:${range}:${interval}`;
    const at = this.now();
    const cached = this.intradayCache.get(key);
    if (cached && cached.expiresAt > at) return cached.value;
    try {
      const bars = await withTimeout(
        load(symbol, range, interval),
        this.historyTimeoutMs,
        `Timed out loading intraday bars for ${symbol}`,
      );
      this.intradayCache.set(key, { value: bars, expiresAt: at + INTRADAY_CACHE_TTL_MS });
      return bars;
    } catch (error) {
      this.report(
        { phase: "getCandles", provider: "yahoo", kind: "provider_error", symbol },
        error,
      );
      if (cached) return cached.value;
      throw error instanceof MarketDataError
        ? error
        : new MarketDataError("network", `Unable to load intraday bars for ${symbol}`);
    }
  }

  async getIndexData(): Promise<Quote[]> {
    const settled = await Promise.allSettled(
      BRIEFING_INDEXES.map((index) =>
        this.getQuote(index.symbol).then((quote) => ({ ...quote, name: index.name })),
      ),
    );
    const quotes: Quote[] = [];
    settled.forEach((result, i) => {
      if (result.status === "fulfilled") quotes.push(result.value);
      else
        this.report(
          {
            phase: "getIndexData",
            provider: "yahoo",
            kind: "provider_error",
            symbol: BRIEFING_INDEXES[i]?.symbol,
          },
          result.reason,
        );
    });
    return quotes;
  }

  /** Drop a cached quote, e.g. after a manual refresh signal. */
  invalidate(symbol: string) {
    this.cache.delete(this.cacheKey(symbol));
  }
}
