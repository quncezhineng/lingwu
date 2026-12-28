/**
 * 事件日历聚合服务（WK-04，跨市场）。
 *
 * 职责：按市场路由到合适的事件来源 → 内存缓存（新鲜期 15 分钟）→ 上游失败时回退过期缓存
 * → 去重排序后按事件日期升序返回。前端只认 `EventCalendarItem` 一种形状，来源差异收敛在这里。
 *
 * 与公告服务（announcements.ts）同范式：一个 Provider 接口 + 多个实现，按市场逐个尝试，
 * 第一个非空即停；空结果与「无密钥」一律视为无数据，不抛错（错误走 `onError` 观测出口）。
 *
 * 来源现状（见 PRD §WK-04 / §10 风险）：
 * - A 股：内置权威金融库（复用 FINANCEDB_API_KEY + FinanceDbClient），覆盖财报披露（`disclosure_date`
 *   → earnings）、分红除权（`dividend`，仅 `div_proc="实施"` 才有 `ex_date`）、解禁（`share_float`
 *   → unlock）、股东增减持（`stk_holdertrade` → other）、回购（`repurchase` → other）。
 * - 港股 / 美股：暂无内置事件来源，返回空（UI 依 `events_status` / note 标注，不把空列表当「无事件」）。
 *
 * 说明：数据库里没有股东大会（agm）与询价（inquiry）专门数据集，这两类留给后续来源或连接器兜底，
 * 但类型已预留，不影响其它来源落地。
 */
import { randomUUID } from "node:crypto";
import type {
  EventCalendarItem,
  EventCalendarKind,
} from "../../../../packages/domain/src/dossier.ts";
import {
  FinanceDbClient,
  financeDbConfig,
  financeSymbol,
} from "../../../../packages/integrations/src/finance-db.ts";
import {
  type Market,
  normalizeYahooSymbol,
  resolveMarket,
} from "../../../../packages/integrations/src/market-data.ts";
import { providerFailure } from "../log.ts";

/** 新鲜期：命中即直接返回，不发上游请求。 */
const FRESH_TTL_MS = 15 * 60_000;
/** 降级窗口：上游失败时仍可回退这段时间内的旧结果。 */
const STALE_TTL_MS = 2 * 60 * 60_000;
/** 单次上游请求超时，避免上游卡死拖住接口。 */
const REQUEST_TIMEOUT_MS = 8_000;
/** 事件窗口：往前 7 天（刚过去的事件）+ 往后 60 天（临近事件）。 */
const LOOKBACK_DAYS = 7;
const LOOKAHEAD_DAYS = 60;
const MAX_CACHE_ENTRIES = 500;
/** 单次查询最多取多少行，避免上游返回过大。 */
const ROWS_LIMIT = 100;

/** 从来源拿到的一条事件（尚未分配 id / status，由服务层补齐）。 */
export interface EventCalendarDraft {
  symbolCode: string;
  kind: EventCalendarKind;
  /** 事件日期，`YYYY-MM-DD`。 */
  date: string;
  source: string;
}

/** 某标的的事件日历 + 来源与观测时间；`reason` 仅在无数据时出现。 */
export interface EventCalendarResult {
  symbol: string;
  items: EventCalendarItem[];
  source: string | null;
  asOf: string;
  reason?: "empty" | "unavailable";
}

export interface EventCalendarProvider {
  /** 来源标识，写入 `EventCalendarItem.source`。 */
  readonly id: string;
  /** 是否承接该标的（按市场判断）。 */
  supports(symbol: string, market: Market): boolean;
  /** 拉取窗口内的事件草稿；上游失败抛错，由上层降级。 */
  list(symbol: string, now: Date, signal?: AbortSignal): Promise<EventCalendarDraft[]>;
}

export interface EventCalendarServiceOptions {
  providers?: EventCalendarProvider[];
  now?: () => number;
  freshTtlMs?: number;
  staleTtlMs?: number;
  requestTimeoutMs?: number;
  /** 上游失败时的观测出口，默认写一行脱敏日志。 */
  onError?: (phase: string, error: unknown) => void;
}

interface CacheEntry {
  drafts: EventCalendarDraft[];
  source: string | null;
  at: string;
  expiresAt: number;
  staleUntil: number;
}

/** 内存缓存 + 来源链的事件日历服务。 */
export class EventCalendarService {
  private readonly providers: EventCalendarProvider[];
  private readonly now: () => number;
  private readonly freshTtlMs: number;
  private readonly staleTtlMs: number;
  private readonly requestTimeoutMs: number;
  private readonly onError: (phase: string, error: unknown) => void;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: EventCalendarServiceOptions = {}) {
    this.providers = options.providers ?? defaultEventCalendarProviders();
    this.now = options.now ?? Date.now;
    this.freshTtlMs = options.freshTtlMs ?? FRESH_TTL_MS;
    this.staleTtlMs = options.staleTtlMs ?? STALE_TTL_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.onError = options.onError ?? providerFailure;
  }

  /**
   * 取某标的的事件日历（按事件日期升序）。上游不可用时返回空列表 + 原因，不抛错。
   */
  async list(symbol: string): Promise<EventCalendarResult> {
    const canonical = normalizeYahooSymbol(symbol);
    const market = resolveMarket(canonical);
    const key = `events:${market}:${canonical}`;
    const cached = this.cache.get(key);
    const at = this.now();

    if (cached && cached.expiresAt > at) return this.view(canonical, cached, at);

    const result = await this.fetch(canonical, market);
    if ("entry" in result) {
      this.store(key, result.entry);
      return this.view(canonical, result.entry, at);
    }

    // 上游没拿到新鲜数据：过期缓存仍可用就降级返回。
    if (cached && cached.staleUntil > at) return this.view(canonical, cached, at);

    return {
      symbol: canonical,
      items: [],
      source: null,
      asOf: new Date(at).toISOString(),
      reason: result.reason,
    };
  }

  private view(symbol: string, entry: CacheEntry, at: number): EventCalendarResult {
    return {
      symbol,
      items: entry.drafts.map((draft) => toItem(draft, at)),
      source: entry.source,
      asOf: entry.at,
    };
  }

  /** 按市场逐个尝试来源；全空返回 empty，全失败（或没有来源）返回 unavailable。 */
  private async fetch(
    symbol: string,
    market: Market,
  ): Promise<{ entry: CacheEntry } | { reason: "empty" | "unavailable" }> {
    const providers = this.providers.filter((provider) => provider.supports(symbol, market));
    const now = new Date(this.now());

    let sawEmpty = false;
    let sawError = false;

    for (const provider of providers) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      try {
        const drafts = dedupeDrafts(await provider.list(symbol, now, controller.signal));
        if (drafts.length > 0) return { entry: this.entryFrom(drafts, provider.id, this.now()) };
        sawEmpty = true;
      } catch (error) {
        sawError = true;
        this.onError(`event-calendar.${provider.id}`, error);
      } finally {
        clearTimeout(timer);
      }
    }

    if (!sawEmpty && !sawError) return { reason: "unavailable" };
    return { reason: sawEmpty && !sawError ? "empty" : "unavailable" };
  }

  private entryFrom(drafts: EventCalendarDraft[], source: string, at: number): CacheEntry {
    return {
      drafts: normalizeDrafts(drafts),
      source,
      at: new Date(at).toISOString(),
      expiresAt: at + this.freshTtlMs,
      staleUntil: at + this.staleTtlMs,
    };
  }

  private store(key: string, entry: CacheEntry) {
    this.cache.delete(key);
    this.cache.set(key, entry);
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}

/** 默认事件来源链：当前只有 A 股的内置权威库实现。 */
export function defaultEventCalendarProviders(): EventCalendarProvider[] {
  return [new FinanceDbEventCalendarProvider()];
}

export interface FinanceDbEventCalendarProviderOptions {
  /** 显式注入客户端（测试用）；为 undefined 时按 env 懒建。 */
  client?: FinanceDbClient | null;
  env?: Record<string, string | undefined>;
  now?: () => Date;
}

/** A 股事件：内置权威金融库，零新增账号。 */
export class FinanceDbEventCalendarProvider implements EventCalendarProvider {
  readonly id = "financedb-events";
  private readonly injected: FinanceDbClient | null | undefined;
  private readonly env: Record<string, string | undefined>;

  constructor(options: FinanceDbEventCalendarProviderOptions = {}) {
    this.injected = options.client;
    this.env = options.env ?? process.env;
  }

  supports(_symbol: string, market: Market): boolean {
    return market === "CN";
  }

  private resolveClient(): FinanceDbClient | null {
    if (this.injected !== undefined) return this.injected;
    const config = financeDbConfig(this.env);
    return config.apiKey ? new FinanceDbClient(config) : null;
  }

  async list(symbol: string, now: Date, signal?: AbortSignal): Promise<EventCalendarDraft[]> {
    const client = this.resolveClient();
    if (!client) return [];
    const mapped = financeSymbol(symbol);
    // 指数 / ETF / 基金没有这类日历。
    if (mapped.kind !== "equity") return [];
    const code = mapped.code;
    const start = compactDate(now, -LOOKBACK_DAYS);
    const end = compactDate(now, LOOKAHEAD_DAYS);
    const canonical = normalizeYahooSymbol(symbol);

    // 各数据集独立取数：任一失败不影响其它（事件源本身就不稳定，见 PRD §10）。
    const [disclosures, dividends, floats, holdertrades, repurchases] = await Promise.all([
      this.rows(client, "disclosure_date", code, start, end, signal),
      this.rows(client, "dividend", code, start, end, signal),
      this.rows(client, "share_float", code, start, end, signal),
      this.rows(client, "stk_holdertrade", code, start, end, signal),
      this.rows(client, "repurchase", code, start, end, signal),
    ]);

    const drafts: EventCalendarDraft[] = [];
    const push = (kind: EventCalendarKind, date: string | null) => {
      if (!date || !inWindow(date, now)) return;
      drafts.push({ symbolCode: canonical, kind, date, source: this.id });
    };

    // 财报披露日优先取实际披露日，缺省回退预约披露日。
    for (const row of disclosures)
      push("earnings", isoDate(row.actual_date) ?? isoDate(row.pre_date));
    for (const row of dividends) {
      // 只有「实施」阶段的行才有除权除息日（`ex_date`）。
      if (text(row.div_proc) !== "实施") continue;
      push("dividend", isoDate(row.ex_date));
    }
    for (const row of floats) push("unlock", isoDate(row.float_date));
    for (const row of holdertrades) push("other", isoDate(row.ann_date));
    // 回购：公告日优先，缺省用结束日。
    for (const row of repurchases) push("other", isoDate(row.ann_date) ?? isoDate(row.end_date));

    return drafts;
  }

  /** 单数据集取数：任何失败 / 空结果都当「无数据」，不抛错。 */
  private async rows(
    client: FinanceDbClient,
    dataset: string,
    code: string,
    start: string,
    end: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>[]> {
    try {
      const result = await client.rows(dataset, { code, start, end, limit: ROWS_LIMIT }, signal);
      return result.ok ? result.rows : [];
    } catch {
      return [];
    }
  }
}

/** 事件日期是否落在观测窗口内（避免把报告期映射出的远期日程也算作「临近」）。 */
function inWindow(date: string, now: Date): boolean {
  const start = compactIso(now, -LOOKBACK_DAYS);
  const end = compactIso(now, LOOKAHEAD_DAYS);
  return date >= start && date <= end;
}

/** `YYYYMMDD`（可带符号偏移天数）。 */
function compactDate(now: Date, offsetDays: number): string {
  return compactIso(now, offsetDays).replace(/-/g, "");
}

/** `YYYY-MM-DD`（UTC 口径，带偏移天数）。 */
function compactIso(now: Date, offsetDays: number): string {
  const at = new Date(now.getTime() + offsetDays * 86_400_000);
  return at.toISOString().slice(0, 10);
}

/** `20261103` / `2026-11-03 00:00:00` → `2026-11-03`；空值返回 null。 */
function isoDate(value: unknown): string | null {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(value ?? "").trim());
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 草稿 → 条目：补 id 与 status（按事件日期与「今天」比较；当天算未到）。 */
function toItem(draft: EventCalendarDraft, at: number): EventCalendarItem {
  const today = new Date(at).toISOString().slice(0, 10);
  return {
    id: randomUUID(),
    symbolCode: draft.symbolCode,
    kind: draft.kind,
    date: draft.date,
    ...(draft.source ? { source: draft.source } : {}),
    status: draft.date < today ? "passed" : "pending",
  };
}

/** 去重：同一标的同类型同日只留一条（不同数据集可能重复）。 */
function dedupeDrafts(drafts: EventCalendarDraft[]): EventCalendarDraft[] {
  const seen = new Set<string>();
  const out: EventCalendarDraft[] = [];
  for (const draft of drafts) {
    const key = `${draft.symbolCode}|${draft.kind}|${draft.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(draft);
  }
  return out;
}

/** 去重 + 按事件日期升序，保证多个数据集混合时顺序稳定。 */
function normalizeDrafts(drafts: EventCalendarDraft[]): EventCalendarDraft[] {
  return dedupeDrafts(drafts).sort((a, b) => a.date.localeCompare(b.date));
}
