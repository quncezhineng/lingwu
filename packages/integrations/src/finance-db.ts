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
 * - financials: statements and indicators for mainland China, Hong Kong and the US
 * - news: anns_d for a symbol, news for market headlines
 */

import {
  FINANCE_REALTIME_MAX_AGE_MS,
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
  | "invalid_cursor"
  | "invalid_query"
  | "unavailable"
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
type FinanceResult<T> = ({ ok: true } & T) | { ok: false; reason: FinanceDbMiss };

interface FinanceRowsQuery {
  code?: string;
  start?: string;
  end?: string;
  fields?: string;
  limit?: number;
  cursor?: string;
}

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

export interface FinanceDatasetField {
  name: string;
  type: string | null;
  unit: string | null;
  description: string | null;
}

export interface FinanceRealtimeDataset {
  id: string;
  title: string;
  fields: string[];
  frequency: string | null;
  docUrl: string | null;
}

function asRecord(value: unknown): Row | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : null;
}

function asList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : undefined;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function toFinanceDataset(value: unknown): FinanceDataset | null {
  const row = asRecord(value);
  if (!row) return null;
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
    queryable: row.queryable !== false,
  };
}

function toDatasetField(value: unknown): FinanceDatasetField | null {
  const row = asRecord(value);
  const name = asText(row?.name);
  if (!row || !name) return null;
  return {
    name,
    type: asText(row.type),
    unit: asText(row.unit),
    description: asText(row.description),
  };
}

function toRealtimeDataset(value: unknown): FinanceRealtimeDataset | null {
  const row = asRecord(value);
  const id = asText(row?.id);
  if (!row || !id) return null;
  return {
    id,
    title: asText(row.title) ?? id,
    fields: asList(row.fields) ?? [],
    frequency: asText(row.frequency),
    docUrl: asText(row.doc_url),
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
  if (/^(000\d{3}\.SH|399\d{3}\.SZ|\d{6}\.SI)$/.test(code))
    return { code, market: "CN", kind: "index" };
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
      dataset: mapped.code.endsWith(".SI") ? "sw_daily" : "index_daily",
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

function realtimeRoute(symbol: string): Pick<QuoteRoute, "dataset" | "code" | "market"> | null {
  const { code, market, kind } = financeSymbol(symbol);
  if (/^\d{6}\.SI$/.test(code)) return { dataset: "rt_sw_k", code, market };
  if (/^\d{5}\.HK$/.test(code)) return { dataset: "rt_hk_k", code, market };
  if (!/^\d{6}\.(SH|SZ|BJ)$/.test(code)) return null;
  if (kind === "index") return { dataset: "rt_idx_k", code, market };
  if (/^(11\d{4}\.SH|12[378]\d{3}\.SZ)$/.test(code)) return { dataset: "rt_cb_k", code, market };
  if (kind === "etf" && !/^16\d{4}\.SZ$/.test(code)) return { dataset: "rt_etf_k", code, market };
  if (/^(6\d{5}\.SH|[03]\d{5}\.SZ|\d{6}\.BJ)$/.test(code))
    return { dataset: "rt_k", code, market: "CN" };
  return null;
}

function timestamp(value: unknown): number {
  // The API sends UTC ISO timestamps. Reject ambiguous local dates and times.
  return typeof value === "string" && /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
    ? Date.parse(value)
    : Number.NaN;
}

function toRealtimeQuote(symbol: string, market: Market, row: Row, now: Date): Quote | null {
  const observed = timestamp(row.source_time ?? row.collected_at);
  const age = now.getTime() - observed;
  const reportedAge = asNumber(row.age_seconds);
  if (
    row.stale !== false ||
    !Number.isFinite(age) ||
    age < 0 ||
    age > FINANCE_REALTIME_MAX_AGE_MS ||
    reportedAge === undefined ||
    reportedAge < 0 ||
    reportedAge * 1000 > FINANCE_REALTIME_MAX_AGE_MS
  )
    return null;
  const price = asNumber(row.close);
  if (price === undefined || price <= 0) return null;
  const change = asNumber(row.change);
  const pct = asNumber(row.pct_chg) ?? asNumber(row.pct_change);
  const previous =
    asNumber(row.pre_close) ??
    (change !== undefined ? price - change : undefined) ??
    (pct !== undefined && pct > -100 ? price / (1 + pct / 100) : undefined);
  if (previous === undefined || previous <= 0) return null;
  return {
    symbol,
    name: asText(row.name) ?? undefined,
    market,
    currency: market === "HK" ? "HKD" : "CNY",
    price,
    previousClose: previous,
    change: change ?? price - previous,
    changePercent: pct ?? ((price - previous) / previous) * 100,
    dayOpen: asNumber(row.open),
    dayHigh: asNumber(row.high),
    dayLow: asNumber(row.low),
    volume: asNumber(row.vol),
    amount: asNumber(row.amount),
    asOf: new Date(observed).toISOString(),
    source: "financedb",
    pricing: "realtime",
    upstreamSource: asText(row.source) ?? undefined,
    marketState: "unknown",
  };
}

function statusReason(status: number): FinanceDbMiss {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409) return "invalid_cursor";
  if (status === 422) return "invalid_query";
  if (status === 429) return "rate_limited";
  if (status === 503) return "unavailable";
  return "http";
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function quoteFields(route: QuoteRoute): string {
  if (route.dataset === "fund_nav") return "ts_code,nav_date,unit_nav,ann_date";
  if (route.dataset === "sw_daily")
    return "ts_code,trade_date,open,high,low,close,change,pct_change,vol";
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
  const reportedChange = asNumber(row.change);
  const previous =
    asNumber(row.pre_close) ??
    (route.dataset === "fund_nav" ? asNumber(rows[1]?.unit_nav) : undefined) ??
    (route.dataset === "sw_daily" && reportedChange !== undefined
      ? price - reportedChange
      : undefined) ??
    price;
  const change = reportedChange ?? price - previous;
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
    dayOpen: asNumber(row.open),
    dayHigh: asNumber(row.high),
    dayLow: asNumber(row.low),
    volume: asNumber(row.vol),
    asOf: new Date(`${year}-${month}-${day}T00:00:00.000Z`).toISOString(),
    source: "financedb",
    pricing: route.dataset === "fund_nav" ? "nav" : "daily",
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
    this.baseUrl = config.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
    this.apiKey = config.apiKey;
    this.fetchImpl = config.fetch ?? fetch;
    this.timeoutMs = config.timeoutMs ?? 2500;
    this.now = config.now ?? (() => new Date());
  }

  private async request(
    path: string,
    query: Record<string, string | number | undefined> = {},
    signal?: AbortSignal,
  ): Promise<FinanceResult<{ body: Row }>> {
    if (!this.apiKey) return { ok: false, reason: "no_key" };
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      requestSignal.throwIfAborted();
      const url = new URL(`${this.baseUrl}${path}`);
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
      const response = await this.fetchImpl(url, {
        headers: { "X-API-Key": this.apiKey, Accept: "application/json" },
        redirect: "error",
        signal: requestSignal,
      });
      if (!response.ok) return { ok: false, reason: statusReason(response.status) };
      const body = asRecord(await response.json());
      return body ? { ok: true, body } : { ok: false, reason: "parse" };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timeout.aborted || isTimeout(error)) return { ok: false, reason: "timeout" };
      return { ok: false, reason: error instanceof SyntaxError ? "parse" : "network" };
    }
  }

  private async rowsPage(
    dataset: string,
    query: FinanceRowsQuery,
    signal?: AbortSignal,
  ): Promise<FinanceResult<{ rows: Row[]; fields?: string[]; nextCursor?: string }>> {
    if (!/^[a-z0-9_]+$/i.test(dataset)) return { ok: false, reason: "invalid_query" };
    const result = await this.request(
      `/v1/datasets/${dataset}/rows`,
      { ...query, limit: query.limit ?? 20, format: "json" },
      signal,
    );
    if (!result.ok) return result;
    const { body } = result;
    if (!Array.isArray(body.rows) || !body.rows.every(asRecord))
      return { ok: false, reason: "parse" };
    const fields = asList(body.fields);
    const nextCursor = asText(body.next_cursor);
    return {
      ok: true,
      rows: body.rows as Row[],
      ...(fields && { fields }),
      ...(nextCursor && { nextCursor }),
    };
  }

  async rows(dataset: string, query: FinanceRowsQuery = {}, signal?: AbortSignal) {
    const result = await this.rowsPage(dataset, query, signal);
    if (result.ok && result.rows.length === 0 && !result.nextCursor)
      return { ok: false, reason: "empty" } as const;
    return result;
  }

  async catalog(signal?: AbortSignal): Promise<FinanceResult<{ datasets: FinanceDataset[] }>> {
    const result = await this.request("/v1/datasets", {}, signal);
    if (!result.ok) return result;
    if (!Array.isArray(result.body.datasets)) return { ok: false, reason: "parse" };
    const datasets = result.body.datasets
      .map(toFinanceDataset)
      .filter((item): item is FinanceDataset => item !== null);
    return datasets.length ? { ok: true, datasets } : { ok: false, reason: "empty" };
  }

  async dataset(
    id: string,
    signal?: AbortSignal,
  ): Promise<
    FinanceResult<{ dataset: FinanceDataset; fields: FinanceDatasetField[]; key: string[] }>
  > {
    if (!/^[a-z0-9_]+$/i.test(id)) return { ok: false, reason: "invalid_query" };
    const result = await this.request(`/v1/datasets/${id}`, {}, signal);
    if (!result.ok) return result;
    const dataset = toFinanceDataset(result.body);
    if (!dataset || !Array.isArray(result.body.fields)) return { ok: false, reason: "parse" };
    const fields = result.body.fields
      .map(toDatasetField)
      .filter((item): item is FinanceDatasetField => item !== null);
    return { ok: true, dataset, fields, key: asList(result.body.key) ?? [] };
  }

  async realtimeCatalog(
    signal?: AbortSignal,
  ): Promise<FinanceResult<{ datasets: FinanceRealtimeDataset[]; refreshSeconds?: number }>> {
    const result = await this.request("/v1/realtime", {}, signal);
    if (!result.ok) return result;
    if (!Array.isArray(result.body.datasets)) return { ok: false, reason: "parse" };
    const datasets = result.body.datasets
      .map(toRealtimeDataset)
      .filter((item): item is FinanceRealtimeDataset => item !== null);
    return { ok: true, datasets, refreshSeconds: asNumber(result.body.platform_refresh_seconds) };
  }

  async realtimeRows(
    dataset: string,
    symbols: readonly string[],
    signal?: AbortSignal,
  ): Promise<
    FinanceResult<{
      rows: Row[];
      status: "complete" | "partial";
      missingCodes: string[];
      refreshSeconds?: number;
    }>
  > {
    const codes = [...new Set(symbols.map((code) => code.trim().toUpperCase()))];
    if (
      !/^[a-z0-9_]+$/i.test(dataset) ||
      codes.length === 0 ||
      codes.length > 20 ||
      codes.some((code) => !/^[A-Z0-9][A-Z0-9_-]*\.[A-Z0-9]+$/.test(code)) ||
      codes.join(",").length > 720
    )
      return { ok: false, reason: "invalid_query" };
    const result = await this.request(
      `/v1/realtime/${dataset}`,
      { codes: codes.join(",") },
      signal,
    );
    if (!result.ok) return result;
    const { body } = result;
    const missingCodes = asList(body.missing_codes);
    if (
      body.dataset_id !== dataset ||
      (body.status !== "complete" && body.status !== "partial") ||
      !Array.isArray(body.rows) ||
      !body.rows.every(asRecord) ||
      !missingCodes
    )
      return { ok: false, reason: "parse" };
    return {
      ok: true,
      status: body.status,
      rows: body.rows as Row[],
      missingCodes,
      refreshSeconds: asNumber(body.platform_refresh_seconds),
    };
  }

  supportsRealtimeQuote(symbol: string): boolean {
    return Boolean(this.apiKey && realtimeRoute(symbol));
  }

  /** Group concrete symbols by endpoint, with at most 20 distinct codes per call. */
  async latestRealtimeQuotes(symbols: readonly string[], now?: Date): Promise<Map<string, Quote>> {
    const quotes = new Map<string, Quote>();
    if (!this.apiKey) return quotes;
    const started = performance.now();
    const batches = new Map<string, Map<string, { symbol: string; market: Market }>>();
    for (const input of symbols) {
      const route = realtimeRoute(input);
      if (!route) continue;
      const group = batches.get(route.dataset) ?? new Map();
      group.set(route.code, { symbol: normalizeYahooSymbol(input), market: route.market });
      batches.set(route.dataset, group);
    }
    // Leave time for other providers, and retain hits from healthy batches
    // when another endpoint takes longer to respond.
    const deadline = AbortSignal.timeout(Math.min(this.timeoutMs, 2_000));
    const requests = [...batches].flatMap(([dataset, group]) => {
      const codes = [...group.keys()];
      const chunks = [];
      for (let offset = 0; offset < codes.length; offset += 20) {
        chunks.push({ dataset, group, codes: codes.slice(offset, offset + 20) });
      }
      return chunks;
    });
    await Promise.all(
      requests.map(async ({ dataset, group, codes }) => {
        const result = await this.realtimeRows(dataset, codes, deadline).catch((error: unknown) => {
          if (deadline.aborted) return null;
          throw error;
        });
        if (!result?.ok) return;
        const receivedAt = now ? new Date(now.getTime() + performance.now() - started) : this.now();
        for (const row of result.rows) {
          const code = asText(row.ts_code)?.toUpperCase();
          if (!code || !codes.includes(code)) continue;
          const entry = group.get(code);
          if (!entry) continue;
          const quote = toRealtimeQuote(entry.symbol, entry.market, row, receivedAt);
          if (quote) quotes.set(entry.symbol, quote);
        }
      }),
    );
    return quotes;
  }

  /** Pull one bounded snapshot, keeping the query unchanged while following cursors. */
  async list(
    dataset: string,
    query: { fields?: string; pageSize?: number; maxPages?: number; signal?: AbortSignal } = {},
  ): Promise<FinanceResult<{ rows: Row[]; complete: boolean }>> {
    if (!this.apiKey) return { ok: false, reason: "no_key" };
    const limit = Math.min(Math.max(Math.trunc(query.pageSize ?? 1000), 1), 1000);
    const maxPages = Math.max(Math.trunc(query.maxPages ?? 80), 1);
    const rows: Row[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page += 1) {
      const result = await this.rowsPage(
        dataset,
        { fields: query.fields, limit, cursor },
        query.signal,
      );
      if (!result.ok) return result;
      rows.push(...result.rows);
      cursor = result.nextCursor;
      if (!cursor) return { ok: true, rows, complete: true };
      if (cursors.has(cursor)) return { ok: false, reason: "invalid_cursor" };
      cursors.add(cursor);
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
    const lag = route.dataset === "fund_nav" ? FUND_NAV_MAX_LAG_BUSINESS_DAYS : 0;
    if (!dated || dated < expectedSessionDate(route.market, now, lag))
      return { ok: false, reason: "stale" };
    const bars = rows
      .map((row) => {
        const date = dateKey(row[route.dateField]);
        const close = asNumber(row[route.priceField]);
        if (!date || close === undefined) return null;
        const bar: HistoryBar = {
          date: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
          close,
        };
        // 尽量保留 OHLCV：指数/ETF 等数据集只有收盘价，缺失字段不补造。
        const open = asNumber(row.open);
        const high = asNumber(row.high);
        const low = asNumber(row.low);
        const volume = asNumber(row.vol);
        if (open !== undefined) bar.open = open;
        if (high !== undefined) bar.high = high;
        if (low !== undefined) bar.low = low;
        if (volume !== undefined) bar.volume = volume;
        return bar;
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
    signal?: AbortSignal,
  ): Promise<AnalysisHit | AnalysisMiss> {
    if (topic === "news" && !symbol) return this.marketNews(now, signal);
    if (!symbol) return { source: "fallback", reason: "empty" };
    if (topic === "daily") return this.dailyTopic(symbol, now, signal);
    if (topic === "index") return this.indexTopic(symbol, now, signal);
    if (topic === "fund") return this.fundTopic(symbol, now, signal);
    if (topic === "news") return this.symbolNews(symbol, now, signal);
    return this.financialsTopic(symbol, now, signal);
  }

  private async dailyTopic(
    symbol: string,
    now: Date,
    signal?: AbortSignal,
  ): Promise<AnalysisHit | AnalysisMiss> {
    const route = quoteRoute(symbol);
    const loaded = await this.routedRows(route, 20, signal);
    if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
    const dated = dateKey(loaded.rows[0]?.[loaded.route.dateField]);
    const lag = loaded.route.dataset === "fund_nav" ? FUND_NAV_MAX_LAG_BUSINESS_DAYS : 0;
    if (!dated || dated < expectedSessionDate(loaded.route.market, now, lag))
      return { source: "fallback", reason: "stale" };
    return {
      source: "financedb",
      topic: "daily",
      datasets: [{ dataset: loaded.route.dataset, rows: loaded.rows.slice(0, 20) }],
      asOf: dated,
    };
  }

  private async indexTopic(
    symbol: string,
    now: Date,
    signal?: AbortSignal,
  ): Promise<AnalysisHit | AnalysisMiss> {
    const route = quoteRoute(symbol);
    if (route.dataset !== "index_daily" && route.dataset !== "sw_daily")
      return { source: "fallback", reason: "empty" };
    const loaded = await this.rows(
      route.dataset,
      {
        code: route.code,
        limit: 5,
        fields: quoteFields(route),
      },
      signal,
    );
    if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
    const dated = dateKey(loaded.rows[0]?.trade_date);
    if (!dated || dated < expectedSessionDate(route.market, now))
      return { source: "fallback", reason: "stale" };
    return {
      source: "financedb",
      topic: "index",
      datasets: [{ dataset: route.dataset, rows: loaded.rows }],
      asOf: dated,
    };
  }

  private async fundTopic(
    symbol: string,
    now: Date,
    signal?: AbortSignal,
  ): Promise<AnalysisHit | AnalysisMiss> {
    const mapped = financeSymbol(symbol);
    if (mapped.market === "HK" || mapped.kind === "index")
      return { source: "fallback", reason: "empty" };
    const route = quoteRoute(symbol);
    const dataset =
      mapped.kind === "fund" ? "fund_nav" : mapped.market === "US" ? "us_etf_daily" : "fund_daily";
    const fields =
      dataset === "fund_nav"
        ? "ts_code,ann_date,nav_date,unit_nav,accum_nav"
        : quoteFields({ ...route, dataset });
    const loaded = await this.rows(dataset, { code: mapped.code, limit: 5, fields }, signal);
    if (!loaded.ok) return { source: "fallback", reason: loaded.reason };
    const dated = dateKey(loaded.rows[0]?.[route.dateField]);
    const lag = dataset === "fund_nav" ? FUND_NAV_MAX_LAG_BUSINESS_DAYS : 0;
    if (!dated || dated < expectedSessionDate(mapped.market, now, lag))
      return { source: "fallback", reason: "stale" };
    return {
      source: "financedb",
      topic: "fund",
      datasets: [{ dataset, rows: loaded.rows }],
      asOf: dated,
    };
  }

  private async symbolNews(
    symbol: string,
    now: Date,
    signal?: AbortSignal,
  ): Promise<AnalysisHit | AnalysisMiss> {
    const mapped = financeSymbol(symbol);
    const loaded = await this.rows(
      "anns_d",
      {
        code: mapped.code,
        limit: 5,
        fields: "ann_date,ts_code,name,title,url,rec_time",
      },
      signal,
    );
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

  private async marketNews(now: Date, signal?: AbortSignal): Promise<AnalysisHit | AnalysisMiss> {
    const loaded = await this.rows(
      "news",
      {
        limit: 10,
        fields: "datetime,title,content,channels,src",
      },
      signal,
    );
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

  private async financialsTopic(
    symbol: string,
    now: Date,
    signal?: AbortSignal,
  ): Promise<AnalysisHit | AnalysisMiss> {
    const { code, market } = financeSymbol(symbol);
    // A-share filings follow a common disclosure schedule. HK issuers can report
    // semiannually, and overseas fiscal periods do not all follow the calendar.
    const oldest =
      market === "CN"
        ? expectedReportEnd(now)
        : ymd(shiftDays(zonedNow(now, "Asia/Shanghai"), market === "HK" ? -365 : -183));
    const coreFields = "ts_code,end_date,name,ind_name,ind_value";
    const statementFields = market === "US" ? `${coreFields},ind_type,report_type` : coreFields;
    const specs =
      market === "CN"
        ? ([
            ["income", "ts_code,ann_date,end_date,revenue,n_income,basic_eps", 4],
            [
              "balancesheet",
              "ts_code,ann_date,end_date,total_assets,total_liab,total_hldr_eqy_exc_min_int",
              4,
            ],
            ["cashflow", "ts_code,ann_date,end_date,n_cashflow_act", 4],
            [
              "fina_indicator",
              "ts_code,ann_date,end_date,roe,grossprofit_margin,netprofit_margin,debt_to_assets",
              4,
            ],
          ] as const)
        : ([
            [`${market.toLowerCase()}_income`, statementFields, 40],
            [`${market.toLowerCase()}_balancesheet`, statementFields, 40],
            [`${market.toLowerCase()}_cashflow`, statementFields, 40],
            [`${market.toLowerCase()}_fina_indicator`, undefined, 2],
          ] as const);
    const results = await Promise.all(
      specs.map(async ([dataset, fields, limit]) => ({
        dataset,
        result: await this.rows(dataset, { code, fields, limit }, signal),
      })),
    );
    const datasets: FinanceRows[] = [];
    let asOf = "";
    let reason: FinanceDbMiss = "empty";
    for (const { dataset, result } of results) {
      if (!result.ok) {
        if (reason === "empty" || reason === "not_found") reason = result.reason;
        continue;
      }
      const date = newestDate(result.rows, "end_date");
      if (date && date >= oldest) {
        datasets.push({ dataset, rows: result.rows });
        if (date > asOf) asOf = date;
      } else if (reason === "empty" || reason === "not_found") {
        reason = "stale";
      }
    }
    return datasets.length
      ? { source: "financedb", topic: "financials", datasets, asOf }
      : { source: "fallback", reason };
  }
}
