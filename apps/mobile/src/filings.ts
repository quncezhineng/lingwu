/**
 * 标的公告数据层（F3 详情页）。
 *
 * 后端契约：`GET /api/announcements/:symbol?limit=20` → `FilingList`
 * （`symbol` / `filings[{id,title,category?,publishedAt,url,source,stale?}]` / `source` / `asOf` / `reason?`）。
 *
 * 前端不直连任何外部站点：来源差异（A 股权威库 / 美股 SEC / 港股）全部由服务端收敛，
 * 这里只做容错解析，缺字段不抛错、坏行直接丢弃。方案见 docs/技术方案-公告数据接入.md。
 */
import type { LingWuApi } from "./api";

export type FilingMarket = "CN" | "HK" | "US";

export interface Filing {
  id: string;
  symbol: string;
  market: FilingMarket;
  title: string;
  /** 类型标签（定期报告 / 临时公告 / 8-K …），可能缺省。 */
  category?: string;
  /** 披露时间，ISO 字符串。 */
  publishedAt: string;
  url: string;
  source: string;
  /** 来自过期缓存的降级数据。 */
  stale?: boolean;
}

export type FilingsReason = "no_key" | "unavailable" | "empty";

export interface FilingList {
  symbol: string;
  filings: Filing[];
  /** 实际命中的来源；无数据时为 null。 */
  source: string | null;
  asOf: string;
  reason?: FilingsReason;
}

export const FILINGS_PAGE_SIZE = 20;

const MARKETS: ReadonlyArray<FilingMarket> = ["CN", "HK", "US"];
const REASONS: ReadonlyArray<FilingsReason> = ["no_key", "unavailable", "empty"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseFiling(value: unknown, fallbackSymbol: string): Filing | null {
  if (!isRecord(value)) return null;
  const title = str(value.title);
  const publishedAt = str(value.publishedAt);
  const id = str(value.id);
  if (!title || !publishedAt || !id) return null;
  const category = str(value.category);
  const market = MARKETS.includes(value.market as FilingMarket)
    ? (value.market as FilingMarket)
    : "CN";
  return {
    id,
    symbol: str(value.symbol) ?? fallbackSymbol,
    market,
    title,
    ...(category ? { category } : {}),
    publishedAt,
    url: str(value.url) ?? "",
    source: str(value.source) ?? "unknown",
    ...(value.stale === true ? { stale: true } : {}),
  };
}

export function parseFilingList(payload: unknown): FilingList {
  const root = isRecord(payload) ? payload : {};
  const symbol = str(root.symbol) ?? "";
  const filings = Array.isArray(root.filings)
    ? root.filings
        .map((item) => parseFiling(item, symbol))
        .filter((item): item is Filing => item !== null)
    : [];
  return {
    symbol,
    filings,
    source: str(root.source) ?? null,
    asOf: str(root.asOf) ?? "",
    ...(REASONS.includes(root.reason as FilingsReason)
      ? { reason: root.reason as FilingsReason }
      : {}),
  };
}

/** 拉取标的最近公告；服务端不可用时返回空列表 + `reason`，不抛错。 */
export async function fetchFilings(
  api: LingWuApi,
  symbol: string,
  limit = FILINGS_PAGE_SIZE,
): Promise<FilingList> {
  const payload = await api.request<unknown>(
    `/api/announcements/${encodeURIComponent(symbol)}?limit=${limit}`,
  );
  return parseFilingList(payload);
}
