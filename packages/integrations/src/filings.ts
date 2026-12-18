/**
 * 公告来源 Provider（跨市场）。
 *
 * 与行情 provider（market-data.ts）同范式：一个接口 + 多个实现；服务端按市场逐个尝试，
 * 第一个非空即停，全部失败再降级。只产出标题 / 时间 / 类型 / 链接，不镜像原文。
 *
 * 现有实现：
 * - FinanceDbFilingsProvider：A 股，内置权威金融库数据集 `anns_d`（复用 FINANCEDB_API_KEY）
 * - SecEdgarFilingsProvider：美股，SEC EDGAR 官方公开接口（免费免注册，需合规 User-Agent）
 *
 * 港股没有内置来源（实查确认权威库无港股公告表），改由服务端走用户已连接的公告类连接器
 * （东方财富妙想 / 新华财经 / 新浪财经智研），见 apps/server/src/engine/connector-filings.ts。
 * 方案见 docs/技术方案-公告数据接入.md。
 */
import type { Filing } from "../../domain/src/filings.ts";
import { FinanceDbClient, financeDbConfig, financeSymbol } from "./finance-db.ts";
import { type Market, normalizeYahooSymbol } from "./market-data.ts";

export interface FilingsProvider {
  /** 来源标识，写入 `Filing.source`。 */
  readonly id: string;
  /** 是否承接该标的（按市场判断）。 */
  supports(symbol: string, market: Market): boolean;
  /** 拉取最近 N 条公告，按时间倒序。上游失败抛错，由上层决定降级。 */
  list(symbol: string, options: { limit: number; signal?: AbortSignal }): Promise<Filing[]>;
}

/** 默认公告来源链：美股走 SEC，A 股走内置权威库（按市场自动命中）。 */
export function defaultFilingsProviders(): FilingsProvider[] {
  return [new SecEdgarFilingsProvider(), new FinanceDbFilingsProvider()];
}

/** ISO 日期（去掉时间部分）：`20261103` / `2026-11-03 00:00:00` → `2026-11-03`。 */
export function toIsoDate(value: unknown): string | null {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(value ?? "").trim());
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** 距今 daysBack 天的紧凑日期（`YYYYMMDD`），用于权威库的 start 区间。 */
function compactDate(daysBack: number, now: Date): string {
  const at = new Date(now.getTime() - daysBack * 86_400_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}`;
}

const ANNS_FIELDS = "ann_date,ts_code,name,title,url,rec_time";
/** A 股公告的回看窗口：一年多的区间足够覆盖最近披露（查询必须带区间，否则上游易超时）。 */
const ANNS_LOOKBACK_DAYS = 400;

export interface FinanceDbFilingsProviderOptions {
  /** 显式注入客户端（测试用）；为 undefined 时按 env 懒建。 */
  client?: FinanceDbClient | null;
  env?: Record<string, string | undefined>;
  now?: () => Date;
}

/** A 股公告：内置权威金融库 `anns_d`，零新增账号。 */
export class FinanceDbFilingsProvider implements FilingsProvider {
  readonly id = "financedb";
  private readonly injected: FinanceDbClient | null | undefined;
  private readonly env: Record<string, string | undefined>;
  private readonly now: () => Date;

  constructor(options: FinanceDbFilingsProviderOptions = {}) {
    this.injected = options.client;
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
  }

  supports(_symbol: string, market: Market): boolean {
    return market === "CN";
  }

  private resolveClient(): FinanceDbClient | null {
    if (this.injected !== undefined) return this.injected;
    const config = financeDbConfig(this.env);
    return config.apiKey ? new FinanceDbClient(config) : null;
  }

  async list(symbol: string, options: { limit: number; signal?: AbortSignal }): Promise<Filing[]> {
    const client = this.resolveClient();
    if (!client) return [];
    const mapped = financeSymbol(symbol);
    const result = await client.rows(
      "anns_d",
      {
        code: mapped.code,
        start: compactDate(ANNS_LOOKBACK_DAYS, this.now()),
        limit: options.limit,
        fields: ANNS_FIELDS,
      },
      options.signal,
    );
    // 空结果 / 未配置密钥视为「无数据」，交给下一个来源；其余原因视为上游故障。
    if (!result.ok) {
      if (result.reason === "empty" || result.reason === "no_key") return [];
      throw new Error(`anns_d unavailable: ${result.reason}`);
    }
    return entriesFromRows(symbol, result.rows);
  }
}

function entriesFromRows(symbol: string, rows: Record<string, unknown>[]): Filing[] {
  const canonical = normalizeYahooSymbol(symbol);
  const filings: Filing[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const title = typeof row.title === "string" ? row.title.trim() : "";
    const url = typeof row.url === "string" ? row.url.trim() : "";
    const publishedAt = toIsoDate(row.ann_date) ?? toIsoDate(row.rec_time);
    if (!title || !publishedAt) continue;
    const id = url || `${canonical}|${publishedAt}|${title}`;
    if (seen.has(id)) continue;
    seen.add(id);
    filings.push({
      id,
      symbol: canonical,
      market: "CN",
      title,
      publishedAt,
      url,
      source: "financedb",
    });
  }
  return filings;
}

const SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const SEC_SUBMISSIONS_URL = "https://data.sec.gov/submissions";
/** SEC 要求可识别来源；可用 SEC_EDGAR_USER_AGENT 覆盖。 */
const SEC_DEFAULT_USER_AGENT = "LingWu/1.0 (contact@example.com)";
const SEC_TICKER_TTL_MS = 24 * 60 * 60 * 1000;

export interface SecEdgarFilingsProviderOptions {
  fetch?: typeof fetch;
  now?: () => number;
  userAgent?: string;
  /** 两次请求之间的最小间隔（毫秒），遵守 SEC 的限速要求。 */
  minIntervalMs?: number;
  tickerMapTtlMs?: number;
}

/** 美股公告：SEC EDGAR 官方公开接口（免费免注册）。 */
export class SecEdgarFilingsProvider implements FilingsProvider {
  readonly id = "sec-edgar";
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly userAgent: string;
  private readonly minIntervalMs: number;
  private readonly tickerMapTtlMs: number;
  private tickerMap?: { at: number; byTicker: Map<string, string> };
  private lastRequestAt = Number.NEGATIVE_INFINITY;

  constructor(options: SecEdgarFilingsProviderOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.userAgent =
      options.userAgent ?? process.env.SEC_EDGAR_USER_AGENT?.trim() ?? SEC_DEFAULT_USER_AGENT;
    this.minIntervalMs = options.minIntervalMs ?? 1000;
    this.tickerMapTtlMs = options.tickerMapTtlMs ?? SEC_TICKER_TTL_MS;
  }

  supports(symbol: string, market: Market): boolean {
    if (market !== "US") return false;
    const upper = symbol.trim().toUpperCase();
    // 指数（^）、期货（=）、汇率等非公司标的没有 SEC 申报。
    return /^[A-Z][A-Z0-9.-]{0,9}$/.test(upper);
  }

  private async throttle(): Promise<void> {
    const wait = this.lastRequestAt + this.minIntervalMs - this.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastRequestAt = this.now();
  }

  private async getJson(url: string, signal?: AbortSignal): Promise<unknown> {
    await this.throttle();
    const response = await this.fetchImpl(url, {
      headers: { "User-Agent": this.userAgent, Accept: "application/json" },
      signal,
    });
    if (!response.ok) throw new Error(`SEC EDGAR ${response.status} for ${url}`);
    return (await response.json()) as unknown;
  }

  /** ticker → CIK 映射，本地缓存 24h。 */
  private async resolveCik(ticker: string, signal?: AbortSignal): Promise<string | null> {
    let cached = this.tickerMap;
    if (!cached || this.now() - cached.at > this.tickerMapTtlMs) {
      const payload = await this.getJson(SEC_TICKERS_URL, signal);
      const byTicker = new Map<string, string>();
      if (payload && typeof payload === "object") {
        for (const entry of Object.values(payload as Record<string, unknown>)) {
          if (!entry || typeof entry !== "object") continue;
          const record = entry as Record<string, unknown>;
          const key = typeof record.ticker === "string" ? record.ticker.toUpperCase() : null;
          const cik = record.cik_str;
          if (key && (typeof cik === "number" || typeof cik === "string"))
            byTicker.set(key, String(cik));
        }
      }
      cached = { at: this.now(), byTicker };
      this.tickerMap = cached;
    }
    const map = cached.byTicker;
    return map.get(ticker) ?? map.get(ticker.replace(/\./g, "-")) ?? null;
  }

  async list(symbol: string, options: { limit: number; signal?: AbortSignal }): Promise<Filing[]> {
    const ticker = normalizeYahooSymbol(symbol).replace(/\..*$/, "").toUpperCase();
    if (!ticker) return [];
    const cik = await this.resolveCik(ticker, options.signal);
    if (!cik) return [];
    const padded = cik.padStart(10, "0");
    const payload = await this.getJson(`${SEC_SUBMISSIONS_URL}/CIK${padded}.json`, options.signal);
    return filingsFromSubmissions(ticker, cik, payload, options.limit);
  }
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : "")) : [];
}

function filingsFromSubmissions(
  ticker: string,
  cik: string,
  payload: unknown,
  limit: number,
): Filing[] {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const filings = root.filings && typeof root.filings === "object" ? root.filings : null;
  const recent =
    filings && typeof filings === "object" ? (filings as Record<string, unknown>).recent : null;
  if (!recent || typeof recent !== "object") return [];
  const table = recent as Record<string, unknown>;
  const forms = asStringList(table.form);
  const dates = asStringList(table.filingDate);
  const accessions = asStringList(table.accessionNumber);
  const documents = asStringList(table.primaryDocument);
  const descriptions = asStringList(table.primaryDocDescription);

  const out: Filing[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < accessions.length && out.length < limit; index += 1) {
    const accession = accessions[index];
    const publishedAt = toIsoDate(dates[index]);
    const form = forms[index] || "";
    if (!accession || !publishedAt) continue;
    const id = accessionId(accession);
    if (seen.has(id)) continue;
    seen.add(id);
    const description = (descriptions[index] || "").trim();
    out.push({
      id,
      symbol: ticker,
      market: "US",
      title: description || `${form || "SEC"} filing`,
      category: form || undefined,
      publishedAt,
      url: edgarUrl(cik, accession, documents[index]),
      source: "sec-edgar",
    });
  }
  return out;
}

function accessionId(accession: string): string {
  return `sec-edgar:${accession}`;
}

/** 原文链接：优先指向申报主文档，缺失时退回申报目录。 */
function edgarUrl(cik: string, accession: string, document: string | undefined): string {
  const bare = accession.replace(/-/g, "");
  const base = `https://www.sec.gov/Archives/edgar/data/${cik}/${bare}`;
  return document ? `${base}/${document}` : `${base}/`;
}
