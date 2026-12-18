/**
 * 标的公告聚合服务（跨市场）。
 *
 * 职责：按市场路由到合适的公告来源 → 内存缓存（新鲜期 15 分钟）→ 上游失败时回退过期缓存
 * 并标 `stale` → 去重排序后截断。前端只认 `FilingList` 一种形状，来源差异全部收敛在这里。
 *
 * 来源：
 * - 内置（packages/integrations/src/filings.ts）：A 股 → 权威金融库 `anns_d`；美股 → SEC EDGAR。
 * - 连接器兜底（connector-filings.ts，P3）：用户已连接公告类连接器时，在内置来源**取不到数据或
 *   失败**时补位；港股没有内置来源，连接器即唯一来源。未连接时返回 `unavailable`。
 *
 * 方案见 docs/技术方案-公告数据接入.md。
 */
import type { Filing, FilingList } from "../../../../packages/domain/src/filings.ts";
import {
  defaultFilingsProviders,
  type FilingsProvider,
} from "../../../../packages/integrations/src/filings.ts";
import {
  type Market,
  normalizeYahooSymbol,
  resolveMarket,
} from "../../../../packages/integrations/src/market-data.ts";
import { providerFailure } from "../log.ts";
import type { ConnectorFilingsSource } from "./connector-filings.ts";

/** 新鲜期：命中即直接返回，不发上游请求。 */
const FRESH_TTL_MS = 15 * 60_000;
/** 降级窗口：上游失败时仍可回退这段时间内的旧结果，并标注 `stale`。 */
const STALE_TTL_MS = 2 * 60 * 60_000;
/** 单次上游请求超时，避免上游卡死拖住接口。 */
const REQUEST_TIMEOUT_MS = 8_000;
/** 回源统一取最大条数后缓存，读取时再按 limit 截断，避免同一标的按 limit 存多份。 */
const MAX_LIMIT = 50;
const MAX_CACHE_ENTRIES = 500;

interface CacheEntry {
  filings: Filing[];
  source: string | null;
  /** 数据观测时间（ISO），写回给前端标注。 */
  at: string;
  expiresAt: number;
  staleUntil: number;
}

export interface AnnouncementsServiceOptions {
  /** 公告来源链，按顺序尝试，第一个非空即停。 */
  providers?: FilingsProvider[];
  /** 连接器兜底：内置来源取不到数据或失败时，用用户已连的公告类连接器补位（P3）。 */
  connector?: ConnectorFilingsSource;
  now?: () => number;
  freshTtlMs?: number;
  staleTtlMs?: number;
  requestTimeoutMs?: number;
  /** 上游失败时的观测出口，默认写一行脱敏日志。 */
  onError?: (phase: string, error: unknown) => void;
}

export class AnnouncementsService {
  private readonly providers: FilingsProvider[];
  private readonly connector?: ConnectorFilingsSource;
  private readonly now: () => number;
  private readonly freshTtlMs: number;
  private readonly staleTtlMs: number;
  private readonly requestTimeoutMs: number;
  private readonly onError: (phase: string, error: unknown) => void;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: AnnouncementsServiceOptions = {}) {
    this.providers = options.providers ?? defaultFilingsProviders();
    this.connector = options.connector;
    this.now = options.now ?? Date.now;
    this.freshTtlMs = options.freshTtlMs ?? FRESH_TTL_MS;
    this.staleTtlMs = options.staleTtlMs ?? STALE_TTL_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.onError = options.onError ?? providerFailure;
  }

  /**
   * 取某标的最近公告（时间倒序）。上游不可用时返回空列表 + 原因，不抛错。
   * `options.owner` 用于连接器兜底（按用户连接的账号取数）；未传则只走内置来源。
   */
  async list(symbol: string, limit = 20, options: { owner?: string } = {}): Promise<FilingList> {
    const canonical = normalizeYahooSymbol(symbol);
    const market = resolveMarket(canonical);
    // 连接器结果与用户相关，需按 owner 分桶缓存；只走内置来源时沿用原来的共享缓存。
    const owner = this.connector ? options.owner?.trim() || undefined : undefined;
    const key = owner
      ? `announcements:${owner}:${market}:${canonical}`
      : `announcements:${market}:${canonical}`;
    const cached = this.cache.get(key);
    const at = this.now();

    if (cached && cached.expiresAt > at) return this.view(canonical, cached, limit);

    const result = await this.fetch(canonical, market, owner);
    if ("entry" in result) {
      this.store(key, result.entry);
      return this.view(canonical, result.entry, limit);
    }

    // 上游没拿到新鲜数据：过期缓存仍可用就降级返回，并逐条标 stale。
    if (cached && cached.staleUntil > at) {
      const stale: CacheEntry = {
        ...cached,
        filings: cached.filings.map((filing) => ({ ...filing, stale: true })),
      };
      return this.view(canonical, stale, limit);
    }

    return {
      symbol: canonical,
      filings: [],
      source: null,
      asOf: new Date(at).toISOString(),
      reason: result.reason,
    };
  }

  private view(symbol: string, entry: CacheEntry, limit: number): FilingList {
    return {
      symbol,
      filings: entry.filings.slice(0, limit),
      source: entry.source,
      asOf: entry.at,
    };
  }

  /** 按市场逐个尝试来源；全空返回 empty，全失败（或没有来源）返回 unavailable。 */
  private async fetch(
    symbol: string,
    market: Market,
    owner?: string,
  ): Promise<{ entry: CacheEntry } | { reason: FilingList["reason"] }> {
    const providers = this.providers.filter((provider) => provider.supports(symbol, market));

    let sawError = false;
    let sawEmpty = false;

    // 1. 内置来源优先（A 股巨潮 `anns_d` / 美股 SEC EDGAR）：第一个非空即停。
    for (const provider of providers) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      try {
        const filings = await provider.list(symbol, {
          limit: MAX_LIMIT,
          signal: controller.signal,
        });
        if (filings.length > 0) {
          return { entry: this.entryFrom(filings, provider.id, this.now()) };
        }
        sawEmpty = true;
      } catch (error) {
        sawError = true;
        this.onError(`announcements.${provider.id}`, error);
      } finally {
        clearTimeout(timer);
      }
    }

    // 2. 连接器兜底（P3）：仅在用户连了公告类连接器、且内置来源取不到数据或失败时参与；
    //    港股没有内置来源，连接器即唯一来源。未连相关连接器时返回 null，不改变上面的判定。
    if (owner && this.connector) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      try {
        const hit = await this.connector.list(owner, symbol, market, {
          limit: MAX_LIMIT,
          signal: controller.signal,
        });
        if (hit && hit.filings.length > 0) {
          const at = this.now();
          return { entry: this.entryFrom(hit.filings, hit.source, at) };
        }
        if (hit) sawEmpty = true;
      } catch (error) {
        sawError = true;
        this.onError("announcements.connector", error);
      } finally {
        clearTimeout(timer);
      }
    }

    // 既没有取到任何数据、也没有任何来源参与（如港股未连连接器）→ 明确不可用。
    if (!sawEmpty && !sawError) return { reason: "unavailable" };
    return { reason: sawEmpty && !sawError ? "empty" : "unavailable" };
  }

  /** 组装缓存条目：去重排序 + 记录来源与过期时间。 */
  private entryFrom(filings: Filing[], source: string, at: number): CacheEntry {
    return {
      filings: normalizeFilings(filings),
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

/** 按 id 去重 + 按披露时间倒序，保证多个来源混合时顺序稳定。 */
function normalizeFilings(filings: Filing[]): Filing[] {
  const seen = new Set<string>();
  const out: Filing[] = [];
  for (const filing of filings) {
    if (seen.has(filing.id)) continue;
    seen.add(filing.id);
    out.push(filing);
  }
  return out.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}
