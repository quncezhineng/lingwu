/**
 * Authoritative finance database (open.invstbot.com).
 *
 * The origin and key come from the environment so the source can be replaced
 * without a code change. FINANCEDB_API_BASE defaults to the public origin.
 * FINANCEDB_API_KEY is required for a request; when it is absent every read
 * misses immediately and callers keep their existing sources.
 *
 * Dataset map used by analysis:
 * - price / daily bars: daily (A-share), fund_daily (A-share ETF), hk_daily, us_daily, us_etf_daily, index_daily
 * - fund net value: fund_nav
 * - financials: income + balancesheet + cashflow, or hk_income / us_income
 * - news: anns_d for a symbol, news for market headlines
 */

import {
  type HistoryBar,
  type HistoryRange,
  type Market,
  normalizeYahooSymbol,
  type Quote,
  resolveMarket,
} from "./market-data.ts";

/** Used only when FINANCEDB_API_BASE is unset. Callers can replace it via the env var. */
export const DEFAULT_FINANCE_DB_BASE = "https://api.open.invstbot.com";

export type FinanceDbMiss =
  | "no_key"
  | "empty"
  | "stale"
  | "unauthorized"
  | "not_found"
  | "rate_limited"
  | "http"
  | "timeout"
  | "network"
  | "parse";

export type FinanceDbEnv = Record<string, string | undefined>;

export interface FinanceDbConfig {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  now?: () => Date;
}

export function financeDbConfig(env: FinanceDbEnv = process.env): {
  baseUrl: string;
  apiKey?: string;
} {
  const configured = env.FINANCEDB_API_BASE?.trim();
  const baseUrl = (configured && configured.length > 0 ? configured : DEFAULT_FINANCE_DB_BASE)
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "");
  const apiKey = env.FINANCEDB_API_KEY?.trim();
  return apiKey ? { baseUrl, apiKey } : { baseUrl };
}

type Row = Record<string, unknown>;

export interface FinanceRows {
  dataset: string;
  rows: Row[];
}

export interface AnalysisHit {
  source: "financedb";
  topic: AnalysisTopic;
  datasets: FinanceRows[];
  asOf: string;
}

export interface AnalysisMiss {
  source: "fallback";
  reason: FinanceDbMiss;
}

export type AnalysisTopic = "daily" | "financials" | "index" | "fund" | "news";

const CN_INDEXES = new Set([
  "000001.SH",
  "000016.SH",
  "000300.SH",
  "000688.SH",
  "000852.SH",
  "000905.SH",
  "399001.SZ",
  "399005.SZ",
  "399006.SZ",
]);

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

interface Civil {
  y: number;
  m: number;
  d: number;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function ymd(parts: Civil): string {
  return `${parts.y}${pad(parts.m)}${pad(parts.d)}`;
}

function shiftDays(parts: Civil, days: number): Civil {
  const date = new Date(Date.UTC(parts.y, parts.m - 1, parts.d));
  date.setUTCDate(date.getUTCDate() + days);
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function weekday(parts: Civil): number {
  return new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay();
}

function previousWeekday(parts: Civil): Civil {
  let cursor = shiftDays(parts, -1);
  while (weekday(cursor) === 0 || weekday(cursor) === 6) cursor = shiftDays(cursor, -1);
  return cursor;
}

function zonedNow(now: Date, timeZone: string): Civil & { weekday: number; minutes: number } {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => formatted.find((item) => item.type === type)?.value ?? "";
  return {
    y: Number(part("year")),
    m: Number(part("month")),
    d: Number(part("day")),
    weekday: WEEKDAYS[part("weekday")] ?? 0,
    minutes: Number(part("hour")) * 60 + Number(part("minute")),
  };
}

/** A 股与美股各自的当地收盘时间（分钟）。 */
const CN_CLOSE_MINUTES = 15 * 60;
const US_CLOSE_MINUTES = 16 * 60;
/**
 * 收盘后行情源（尤其权威库）不会立刻写入当天数据，通常要等到傍晚。
 * 这段「结算宽限期」内仍以「上一交易日」为期望日，避免刚收盘就把全部标的误判为过期。
 */
const SETTLEMENT_GRACE_MINUTES = 180;
/**
 * 场外基金净值按日频发布且常滞后（多为 T+1，部分 QDII 更久）。
 * 判定基金净值新鲜度时允许最多再滞后这么多个交易日。
 */
const FUND_NAV_MAX_LAG_BUSINESS_DAYS = 2;

/** 从 parts 往前推 count 个交易日（自动跳过周末）。 */
function shiftPreviousWeekdays(parts: Civil, count: number): Civil {
  let cursor = parts;
  for (let i = 0; i < count; i += 1) cursor = previousWeekday(cursor);
  return cursor;
}

/**
 * Latest session whose daily bar should already be available.
 * 收盘前（含结算宽限期）是上一交易日；宽限期之后是今日。
 * `lagBusinessDays` 再往前放宽若干个交易日，供场外基金净值等天然滞后的数据使用。
 */
export function expectedSessionDate(market: Market, now: Date, lagBusinessDays = 0): string {
  const zone = market === "US" ? "America/New_York" : "Asia/Shanghai";
  const close = market === "CN" ? CN_CLOSE_MINUTES : US_CLOSE_MINUTES;
  const zoned = zonedNow(now, zone);
  let session: Civil = zoned;
  if (zoned.weekday === 0 || zoned.weekday === 6) session = previousWeekday(zoned);
  else if (zoned.minutes < close + SETTLEMENT_GRACE_MINUTES) session = previousWeekday(zoned);
  if (lagBusinessDays > 0) session = shiftPreviousWeekdays(session, lagBusinessDays);
  return ymd(session);
}

/** Latest report period that should already be published for a quarterly filer. */
export function expectedReportEnd(now: Date): string {
  const { y, m, d } = zonedNow(now, "Asia/Shanghai");
  if (m > 10 || (m === 10 && d >= 31)) return `${y}0930`;
  if (m > 8 || (m === 8 && d >= 31)) return `${y}0630`;
  if (m > 4 || (m === 4 && d >= 30)) return `${y}0331`;
  return `${y - 1}0930`;
}

export function dateKey(value: unknown): string | null {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(value ?? "").trim());
  if (!match) return null;
  return `${match[1]}${match[2]}${match[3]}`;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value)))
    return Number(value);
  return undefined;
}

export interface FinanceSymbol {
  code: string;
  market: Market;
  kind: "index" | "etf" | "fund" | "equity";
}

/** 目录里的一张数据集：模型先读它，再用 id 精确取数。 */
export interface FinanceDataset {
  id: string;
  title: string;
  category: string;
  description: string;
  mode: string;
  codeField: string | null;
  dateField: string | null;
  rowCount: number;
  minDate: string | null;
  maxDate: string | null;
  queryable: boolean;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function toFinanceDataset(value: unknown): FinanceDataset | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const id = asText(row.id);
  if (!id) return null;
  return {
    id,
    title: asText(row.title) ?? id,
    category: asText(row.category) ?? "",
    description: asText(row.description) ?? "",
    mode: asText(row.mode) ?? "history",
    codeField: asText(row.code_field),
    dateField: asText(row.date_field),
    rowCount: asNumber(row.row_count) ?? 0,
    minDate: asText(row.min_date),
    maxDate: asText(row.max_date),
    queryable: row.queryable === true,
  };
}

export function financeSymbol(symbol: string): FinanceSymbol {
  const yahoo = normalizeYahooSymbol(symbol);
  if (yahoo.startsWith("^")) return { code: yahoo, market: "US", kind: "index" };
  const market = resolveMarket(yahoo);
  let code = yahoo;
  if (market === "CN" && yahoo.endsWith(".SS")) code = `${yahoo.slice(0, -3)}.SH`;
  if (market === "HK") {
    const digits = /^(\d+)\.HK$/.exec(yahoo);
    if (digits?.[1]) code = `${digits[1].padStart(5, "0")}.HK`;
  }
  if (CN_INDEXES.has(code) || yahoo.startsWith("^")) return { code, market, kind: "index" };
  if (/\.OF$/i.test(code)) return { code, market: "CN", kind: "fund" };
  if (market === "CN" && (/^(51|56|58)\d{4}\.SH$/.test(code) || /^(15|16)\d{4}\.SZ$/.test(code)))
    return { code, market, kind: "etf" };
  return { code, market, kind: "equity" };
}

interface QuoteRoute {
  dataset: string;
  code: string;
  market: Market;
  dateField: string;
  priceField: string;
  altDataset?: string;
}

function quoteRoute(symbol: string): QuoteRoute {
  const mapped = financeSymbol(symbol);
  if (mapped.kind === "index")
    return {
      dataset: "index_daily",
      code: mapped.code,
      market: mapped.market,
      dateField: "trade_date",
      priceField: "close",
    };
  if (mapped.kind === "fund")
    return {
      dataset: "fund_nav",
      code: mapped.code,
      market: "CN",
      dateField: "nav_date",
      priceField: "unit_nav",
    };
  if (mapped.kind === "etf")
    return {
      dataset: "fund_daily",
      code: mapped.code,
      market: "CN",
      dateField: "trade_date",
      priceField: "close",
    };
  if (mapped.market === "HK")
    return {
      dataset: "hk_daily",
      code: mapped.code,
      market: "HK",
      dateField: "trade_date",
      priceField: "close",
    };
  if (mapped.market === "US")
    return {
      dataset: "us_daily",
      altDataset: "us_etf_daily",
      code: mapped.code,
      market: "US",
      dateField: "trade_date",
      priceField: "close",
    };
  return {
    dataset: "daily",
    code: mapped.code,
    market: "CN",
    dateField: "trade_date",
    priceField: "close",
  };
}

function statusReason(status: number): FinanceDbMiss {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  return "http";
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function quoteFields(route: QuoteRoute): string {
  if (route.dataset === "fund_nav") return "ts_code,nav_date,unit_nav,ann_date";
  if (route.market === "US")
    return "ts_code,trade_date,open,high,low,close,pre_close,change,pct_change,vol";
  return "ts_code,trade_date,open,high,low,close,pre_close,change,pct_chg,vol";
}

function toQuote(symbol: string, route: QuoteRoute, rows: Row[]): Quote | null {
  const row = rows[0];
  if (!row) return null;
  const price = asNumber(row[route.priceField]);
  const dated = dateKey(row[route.dateField]);
  if (price === undefined || !dated) return null;
  const previous =
    asNumber(row.pre_close) ??
    (route.dataset === "fund_nav" ? asNumber(rows[1]?.unit_nav) : undefined) ??
    price;
  const change = asNumber(row.change) ?? price - previous;
  const pct = asNumber(row.pct_chg) ?? asNumber(row.pct_change);
  const changePercent = pct ?? (previous === 0 ? 0 : (change / previous) * 100);
  const [year, month, day] = [dated.slice(0, 4), dated.slice(4, 6), dated.slice(6, 8)];
  return {
    symbol: normalizeYahooSymbol(symbol),
    market: route.market,
    currency: route.market === "CN" ? "CNY" : route.market === "HK" ? "HKD" : "USD",
    price,
    previousClose: previous,
    change,
    changePercent,
    dayHigh: asNumber(row.high),
    dayLow: asNumber(row.low),
    volume: asNumber(row.vol),
    asOf: new Date(`${year}-${month}-${day}T00:00:00.000Z`).toISOString(),
    source: "financedb",
    marketState: "unknown",
  };
}

function newestDate(rows: Row[], field: string): string | null {
  let newest: string | null = null;
  for (const row of rows) {
    const key = dateKey(row[field]);
    if (key && (newest === null || key > newest)) newest = key;
  }
  return newest;
}

export class FinanceDbClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(config: FinanceDbConfig = financeDbConfig()) {
    this.baseUrl = config.baseUrl;
    this.apiKey = config.apiKey;
    this.fetchImpl = config.fetch ?? fetch;
    this.timeoutMs = config.timeoutMs ?? 2500;
    this.now = config.now ?? (() => new Date());
  }

  async rows(
    dataset: string,
    query: { code?: string; start?: string; end?: string; fields?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<{ ok: true; rows: Row[]; fields?: string[] } | { ok: false; reason: FinanceDbMiss }> {
    if (!this.apiKey) return { ok: false, reason: "no_key" };
    const url = new URL(`${this.baseUrl}/v1/datasets/${encodeURIComponent(dataset)}/rows`);
    if (query.code) url.searchParams.set("code", query.code);
    if (query.start) url.searchParams.set("start", query.start);
    if (query.end) url.searchParams.set("end", query.end);
    if (query.fields) url.searchParams.set("fields", query.fields);
    url.searchParams.set("limit", String(query.limit ?? 20));
    url.searchParams.set("format", "json");
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await this.fetchImpl(url, {
        headers: { "X-API-Key": this.apiKey, Accept: "application/json" },
        signal: requestSignal,
      });
      if (!response.ok) return { ok: false, reason: statusReason(response.status) };
      const body = (await response.json()) as { rows?: unknown; fields?: unknown };
      if (!Array.isArray(body.rows)) return { ok: false, reason: "parse" };
      if (body.rows.length === 0) return { ok: false, reason: "empty" };
      const fields = Array.isArray(body.fields)
        ? body.fields.filter((item): item is string => typeof item === "string")
        : undefined;
      return { ok: true, rows: body.rows as Row[], ...(fields ? { fields } : {}) };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, reason: isTimeout(error) ? "timeout" : "network" };
    }
  }

  /**
   * 拉取数据集目录（/v1/datasets），让模型先知道有哪些表、代码字段、日期字段和日期范围。
   * 目录约 90KB 且变化很慢，调用方应自行做短期缓存；这里保持实例无状态。
   */
  async catalog(
    signal?: AbortSignal,
  ): Promise<{ ok: true; datasets: FinanceDataset[] } | { ok: false; reason: FinanceDbMiss }> {
    if (!this.apiKey) return { ok: false, reason: "no_key" };
    const url = new URL(`${this.baseUrl}/v1/datasets`);
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await this.fetchImpl(url, {
        headers: { "X-API-Key": this.apiKey, Accept: "application/json" },
        signal: requestSignal,
      });
      if (!response.ok) return { ok: false, reason: statusReason(response.status) };
      const body = (await response.json()) as { datasets?: unknown };
      if (!Array.isArray(body.datasets)) return { ok: false, reason: "parse" };
      const datasets = body.datasets
        .map(toFinanceDataset)
        .filter((item): item is FinanceDataset => item !== null);
      if (datasets.length === 0) return { ok: false, reason: "empty" };
      return { ok: true, datasets };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, reason: isTimeout(error) ? "timeout" : "network" };
    }
  }

  /**
   * 拉取整张快照数据集（snapshot 类），用响应里的 `next_cursor` 翻页直到取完。
   *
   * 权威库的 /rows 不支持按名称/关键词模糊搜索，只能按 code 精确查；因此「搜索全部标的」
   * 需要先把基础信息数据集（股票/基金名录）整体拉回本地建索引。翻页要求每页的
   * limit/fields 完全一致，否则服务端返回 `422 invalid_cursor`；单页上限 1000。
   *
   * 返回值里 `complete=false` 表示达到 maxPages 仍未取完（避免异常大表无限拉取）。
   */
  async list(
    dataset: string,
    query: { fields?: string; pageSize?: number; maxPages?: number; signal?: AbortSignal } = {},
  ): Promise<{ ok: true; rows: Row[]; complete: boolean } | { ok: false; reason: FinanceDbMiss }> {
    if (!this.apiKey) return { ok: false, reason: "no_key" };
    const pageSize = Math.min(Math.max(Math.trunc(query.pageSize ?? 1000), 1), 1000);
    const maxPages = Math.max(Math.trunc(query.maxPages ?? 80), 1);
    const rows: Row[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page += 1) {
      const request = new URL(`${this.baseUrl}/v1/datasets/${encodeURIComponent(dataset)}/rows`);
      if (query.fields) request.searchParams.set("fields", query.fields);
      request.searchParams.set("limit", String(pageSize));
      request.searchParams.set("format", "json");
      if (cursor) request.searchParams.set("cursor", cursor);
      const timeout = AbortSignal.timeout(this.timeoutMs);
      const requestSignal = query.signal ? AbortSignal.any([query.signal, timeout]) : timeout;
      try {
        const response = await this.fetchImpl(request, {
          headers: { "X-API-Key": this.apiKey, Accept: "application/json" },
          signal: requestSignal,
        });
        if (!response.ok) return { ok: false, reason: statusReason(response.status) };
        const body = (await response.json()) as { rows?: unknown; next_cursor?: unknown };
        const batch = Array.isArray(body.rows) ? (body.rows as Row[]) : [];
        rows.push(...batch);
        const next =
          typeof body.next_cursor === "string" && body.next_cursor.length > 0
            ? body.next_cursor
            : undefined;
        if (!next || batch.length === 0) return { ok: true, rows, complete: true };
        cursor = next;
      } catch (error) {
        if (query.signal?.aborted) throw error;
        return { ok: false, reason: isTimeout(error) ? "timeout" : "network" };
      }
    }
    return { ok: true, rows, complete: false };
  }

  private async routedRows(
    route: QuoteRoute,
    limit: number,
    signal?: AbortSignal,
  ): Promise<{ ok: true; route: QuoteRoute; rows: Row[] } | { ok: false; reason: FinanceDbMiss }> {
    const first = await this.rows(
      route.dataset,
      { code: route.code, limit, fields: quoteFields(route) },
      signal,
    );
    if (first.ok) return { ok: true, route, rows: first.rows };
    if (first.reason === "empty" && route.altDataset) {
      const alt = { ...route, dataset: route.altDataset, altDataset: undefined };
      const second = await this.rows(
        alt.dataset,
        { code: alt.code, limit, fields: quoteFields(alt) },
        signal,
      );
      if (!second.ok) return second;
      return { ok: true, route: alt, rows: second.rows };
    }
    return first;
  }

  async latestQuote(
    symbol: string,
    now = this.now(),
  ): Promise<{ ok: true; quote: Quote } | { ok: false; reason: FinanceDbMiss }> {
    const route = quoteRoute(symbol);
    const loaded = await this.routedRows(route, route.dataset === "fund_nav" ? 2 : 1);
    if (!loaded.ok) return loaded;
    // 场外基金净值天然滞后（多为 T+1），判定新鲜度时允许再落后若干个交易日。
    const lag = loaded.route.dataset === "fund_nav" ? FUND_NAV_MAX_LAG_BUSINESS_DAYS : 0;
    const dated = dateKey(loaded.rows[0]?.[loaded.route.dateField]);
    if (!dated || dated < expectedSessionDate(loaded.route.market, now, lag))
      return { ok: false, reason: "stale" };
    const quote = toQuote(symbol, loaded.route, loaded.rows);
    if (!quote) return { ok: false, reason: "parse" };
    return { ok: true, quote };
  }

  async latestHistory(
    symbol: string,
    range: HistoryRange,
    now = this.now(),
  ): Promise<{ ok: true; bars: HistoryBar[] } | { ok: false; reason: FinanceDbMiss }> {
    const route = quoteRoute(symbol);
    const start = ymd(shiftDays(zonedNow(now, "Asia/Shanghai"), range === "2y" ? -800 : -400));
    const loaded = await this.rows(route.dataset, {
      code: route.code,
      start,
      limit: 1000,
      fields: quoteFields(route),
    });
    if (!loaded.ok) {
      if (loaded.reason === "empty" && route.altDataset) {
        const alt = await this.rows(route.altDataset, {
          code: route.code,
          start,
          limit: 1000,
          fields: quoteFields({ ...route, dataset: route.altDataset }),
        });
        if (!alt.ok) return alt;
        return this.barsFrom(route, alt.rows, now);
      }
      return loaded;
    }
    return this.barsFrom(route, loaded.rows, now);
  }

  private barsFrom(
    route: QuoteRoute,
    rows: Row[],
    now: Date,
  ): { ok: true; bars: HistoryBar[] } | { ok: false; reason: FinanceDbMiss } {
    const dated = newestDate(rows, route.dateField);
    if (!dated || dated < expectedSessionDate(route.market, now))
      return { ok: false, reason: "stale" };
    const bars = rows
      .map((row) => {
        const date = dateKey(row[route.dateField]);
        const close = asNumber(row[route.priceField]);
        if (!date || close === undefined) return null;
        return { date: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`, close };
      })
      .filter((bar): bar is HistoryBar => bar !== null)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (bars.length === 0) return { ok: false, reason: "empty" };
    return { ok: true, bars };
  }

  async queryTopic(
    topic: AnalysisTopic,
    symbol?: string,
    now = this.now(),
  ): Promise<AnalysisHit | AnalysisMiss> {
    if (topic === "news" && !symbol) return this.marketNews(now);
    if (!symbol) return { source: "fallback", reason: "empty" };
    if (topic === "daily") return this.dailyTopic(symbol, now);
    if (topic === "index") return this.indexTopic(symbol, now);
    if (topic === "fund") return this.fundTopic(symbol, now);
    if (topic === "news") return this.symbolNews(symbol, now);
    return this.financialsTopic(symbol, now);
  }

  private async dailyTopic(symbol: string, now: Date): Promise<AnalysisHit | AnalysisMiss> {
    const route = quoteRoute(symbol);
    const loaded = await this.routedRows(route, 20);
    if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
    const dated = dateKey(loaded.rows[0]?.[loaded.route.dateField]);
    if (!dated || dated < expectedSessionDate(loaded.route.market, now))
      return { source: "fallback", reason: "stale" };
    return {
      source: "financedb",
      topic: "daily",
      datasets: [{ dataset: loaded.route.dataset, rows: loaded.rows.slice(0, 20) }],
      asOf: dated,
    };
  }

  private async indexTopic(symbol: string, now: Date): Promise<AnalysisHit | AnalysisMiss> {
    const mapped = financeSymbol(symbol);
    const loaded = await this.rows("index_daily", {
      code: mapped.code,
      limit: 5,
      fields: "ts_code,trade_date,open,high,low,close,pre_close,change,pct_chg,vol",
    });
    if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
    const dated = dateKey(loaded.rows[0]?.trade_date);
    if (!dated || dated < expectedSessionDate(mapped.market, now))
      return { source: "fallback", reason: "stale" };
    return {
      source: "financedb",
      topic: "index",
      datasets: [{ dataset: "index_daily", rows: loaded.rows }],
      asOf: dated,
    };
  }

  private async fundTopic(symbol: string, now: Date): Promise<AnalysisHit | AnalysisMiss> {
    const mapped = financeSymbol(symbol);
    const dataset = mapped.kind === "fund" ? "fund_nav" : "fund_daily";
    const fields =
      dataset === "fund_nav"
        ? "ts_code,ann_date,nav_date,unit_nav,accum_nav"
        : "ts_code,trade_date,open,high,low,close,pre_close,pct_chg,vol";
    const dateField = dataset === "fund_nav" ? "nav_date" : "trade_date";
    const loaded = await this.rows(dataset, { code: mapped.code, limit: 5, fields });
    if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
    const dated = dateKey(loaded.rows[0]?.[dateField]);
    if (!dated || dated < expectedSessionDate("CN", now))
      return { source: "fallback", reason: "stale" };
    return {
      source: "financedb",
      topic: "fund",
      datasets: [{ dataset, rows: loaded.rows }],
      asOf: dated,
    };
  }

  private async symbolNews(symbol: string, now: Date): Promise<AnalysisHit | AnalysisMiss> {
    const mapped = financeSymbol(symbol);
    const loaded = await this.rows("anns_d", {
      code: mapped.code,
      limit: 5,
      fields: "ann_date,ts_code,name,title,url,rec_time",
    });
    if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
    const dated = newestDate(loaded.rows, "ann_date") ?? newestDate(loaded.rows, "rec_time");
    if (!dated || dated < expectedSessionDate(mapped.market, now))
      return { source: "fallback", reason: "stale" };
    return {
      source: "financedb",
      topic: "news",
      datasets: [{ dataset: "anns_d", rows: loaded.rows }],
      asOf: dated,
    };
  }

  private async marketNews(now: Date): Promise<AnalysisHit | AnalysisMiss> {
    const loaded = await this.rows("news", {
      limit: 10,
      fields: "datetime,title,content,channels,src",
    });
    if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
    const dated = newestDate(loaded.rows, "datetime");
    if (!dated || dated < expectedSessionDate("CN", now))
      return { source: "fallback", reason: "stale" };
    return {
      source: "financedb",
      topic: "news",
      datasets: [{ dataset: "news", rows: loaded.rows }],
      asOf: dated,
    };
  }

  private async financialsTopic(symbol: string, now: Date): Promise<AnalysisHit | AnalysisMiss> {
    const mapped = financeSymbol(symbol);
    const expected = expectedReportEnd(now);
    if (mapped.market === "HK" || mapped.market === "US") {
      const dataset = mapped.market === "HK" ? "hk_income" : "us_income";
      const fields =
        mapped.market === "HK"
          ? "ts_code,end_date,name,ind_name,ind_value"
          : "ts_code,end_date,ind_type,name,ind_name,ind_value,report_type";
      const loaded = await this.rows(dataset, { code: mapped.code, limit: 40, fields });
      if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
      const dated = newestDate(loaded.rows, "end_date");
      if (!dated || dated < expected) return { source: "fallback", reason: "stale" };
      return {
        source: "financedb",
        topic: "financials",
        datasets: [{ dataset, rows: loaded.rows }],
        asOf: dated,
      };
    }
    const specs = [
      {
        dataset: "income",
        fields: "ts_code,ann_date,end_date,revenue,n_income,basic_eps",
      },
      {
        dataset: "balancesheet",
        fields: "ts_code,ann_date,end_date,total_assets,total_liab,total_hldr_eqy_exc_min_int",
      },
      { dataset: "cashflow", fields: "ts_code,ann_date,end_date,n_cashflow_act" },
    ];
    const income = await this.rows(specs[0].dataset, {
      code: mapped.code,
      limit: 4,
      fields: specs[0].fields,
    });
    if (!income.ok) return { source: "fallback", reason: income.reason };
    const dated = newestDate(income.rows, "end_date");
    if (!dated || dated < expected) return { source: "fallback", reason: "stale" };
    const rest = await Promise.all(
      specs.slice(1).map(async (spec) => {
        const loaded = await this.rows(spec.dataset, {
          code: mapped.code,
          limit: 4,
          fields: spec.fields,
        });
        return loaded.ok ? { dataset: spec.dataset, rows: loaded.rows } : null;
      }),
    );
    return {
      source: "financedb",
      topic: "financials",
      datasets: [
        { dataset: "income", rows: income.rows },
        ...rest.filter((item): item is FinanceRows => item !== null),
      ],
      asOf: dated,
    };
  }
}
