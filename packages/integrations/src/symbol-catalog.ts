/**
 * 权威金融库的标的名录索引（symbol catalog）。
 *
 * 背景：权威库的 `/v1/datasets/{id}/rows` 只支持 `code=` 精确查询，不支持按名称/拼音
 * 模糊搜索（`q=` / `name=` 会返回 422），所以「搜索全部标的」需要先把各市场的「基础信息」
 * 数据集整体拉回本地建索引，再做本地模糊匹配。
 *
 * 覆盖的清单数据集（都是 snapshot 模式，可用 fields 裁剪列）：
 * - stock_basic   沪深北 A 股
 * - hk_basic      港股
 * - us_basic      美股（只保留普通股）
 * - etf_basic     A 股 ETF
 * - us_etf_basic  美股 ETF
 * - fund_basic    公募基金（含场内 E 与场外 O）
 *
 * 行为约定：
 * - 懒加载 + TTL：首次搜索触发一次后台加载，返回当前已有结果，不阻塞调用方；
 * - 逐表可见：每拉完一张表就更新内存索引，缩短首次可用等待；
 * - 可选落盘：把索引写入 cacheDir/symbol-catalog.json，重启后先读盘再后台刷新；
 * - 失败静默：任何异常只回报 onError，搜索退化为空数组，调用方回退 Yahoo。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Market, SymbolMatch } from "./market-data.ts";

/** 拉取整表所需的最小客户端形状（FinanceDbClient 结构兼容）。 */
export interface CatalogSource {
  list(
    dataset: string,
    query?: { fields?: string; pageSize?: number; maxPages?: number },
  ): Promise<
    { ok: true; rows: Record<string, unknown>[]; complete: boolean } | { ok: false; reason: string }
  >;
}

export interface CatalogEntry {
  /** 应用规范代码：A 股 `.SS`/`.SZ`、港股 4 位 `.HK`、美股裸代码、场外基金 `.OF`。 */
  symbol: string;
  name: string;
  market: Market;
  type?: "ETF" | "FUND";
  exchange?: string;
  /** 拼音缩写，用于缩写搜索（A 股 cnspell / 港股 cn_spell）。 */
  pinyin?: string;
}

/** 内部索引条目：在目录项基础上预计算匹配用字段，避免每次搜索重复转换。 */
interface IndexedEntry extends CatalogEntry {
  /** 去掉市场后缀的小写裸代码，与搜索词统一大小写。 */
  codeLower: string;
  /** 小写名称，用于大小写不敏感匹配。 */
  nameLower: string;
}

export interface SymbolCatalogOptions {
  source: CatalogSource;
  /** 索引落盘目录；缺省只放内存。 */
  cacheDir?: string;
  /** 索引有效期，超过则后台刷新（默认 12 小时）。 */
  ttlMs?: number;
  onError?: (error: unknown) => void;
  now?: () => number;
}

const CATALOG_FILE = "symbol-catalog.json";
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const RETRY_MS = 60_000;
/** 权威库 /rows 单页上限为 1000。 */
const PAGE_SIZE = 1000;

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 只保留上市中的标的（L=上市；缺省也视为可用），忽略退市/暂停。 */
function isListed(row: Record<string, unknown>): boolean {
  const status = text(row.list_status) ?? text(row.status);
  return status === undefined || status === "L";
}

/** 沪深代码统一成应用约定的 `.SS`/`.SZ`。 */
function cnCode(tsCode: string): string {
  return tsCode.toUpperCase().replace(/\.SH$/, ".SS");
}

/** 港股代码统一成 4 位补零 + `.HK`（`01821.HK` → `1821.HK`、`00700.HK` → `0700.HK`）。 */
function hkCode(tsCode: string): string {
  const match = /^(\d+)\.HK$/i.exec(tsCode.trim());
  if (!match) return tsCode.trim().toUpperCase();
  const digits = (match[1] ?? "").replace(/^0+/, "");
  return `${digits.padStart(4, "0")}.HK`;
}

/** 裸代码（去掉市场后缀），用于代码匹配与去重。 */
function bareCode(symbol: string): string {
  return symbol.replace(/\.[A-Z]+$/, "").toUpperCase();
}

interface Spec {
  dataset: string;
  fields: string;
  map: (row: Record<string, unknown>) => CatalogEntry | null;
}

/** 各清单数据集的字段与行 → 目录项映射。顺序决定了同名去重时的优先级（ETF 先于基金）。 */
const SPECS: Spec[] = [
  {
    dataset: "stock_basic",
    fields: "ts_code,name,cnspell,exchange,market,list_status",
    map: (row) => {
      if (!isListed(row)) return null;
      const tsCode = text(row.ts_code);
      const name = text(row.name);
      if (!tsCode || !name) return null;
      return {
        symbol: cnCode(tsCode),
        name,
        market: "CN",
        exchange: text(row.exchange),
        pinyin: text(row.cnspell),
      };
    },
  },
  {
    dataset: "hk_basic",
    fields: "ts_code,name,fullname,enname,cn_spell,market,list_status",
    map: (row) => {
      if (!isListed(row)) return null;
      const tsCode = text(row.ts_code);
      const name = text(row.name) ?? text(row.fullname) ?? text(row.enname);
      if (!tsCode || !name) return null;
      return { symbol: hkCode(tsCode), name, market: "HK", pinyin: text(row.cn_spell) };
    },
  },
  {
    dataset: "us_basic",
    fields: "ts_code,name,enname,classify,list_status,exchange",
    map: (row) => {
      if (!isListed(row)) return null;
      const classify = text(row.classify);
      // 只保留普通股（EQ），排除优先股/权证/单位等非常规证券。
      if (classify && classify !== "EQ") return null;
      const tsCode = text(row.ts_code);
      const name = text(row.name) ?? text(row.enname);
      if (!tsCode || !name) return null;
      return { symbol: tsCode.toUpperCase(), name, market: "US", exchange: text(row.exchange) };
    },
  },
  {
    dataset: "etf_basic",
    fields: "ts_code,csname,extname,cname,index_name,exchange",
    map: (row) => {
      const tsCode = text(row.ts_code);
      const name = text(row.csname) ?? text(row.cname);
      if (!tsCode || !name) return null;
      return {
        symbol: cnCode(tsCode),
        name,
        market: "CN",
        type: "ETF",
        exchange: text(row.exchange),
      };
    },
  },
  {
    dataset: "us_etf_basic",
    fields: "ts_code,name,enname,exchange,type,list_status",
    map: (row) => {
      if (!isListed(row)) return null;
      const tsCode = text(row.ts_code);
      const name = text(row.name) ?? text(row.enname);
      if (!tsCode || !name) return null;
      return {
        symbol: tsCode.toUpperCase(),
        name,
        market: "US",
        type: "ETF",
        exchange: text(row.exchange),
      };
    },
  },
  {
    dataset: "fund_basic",
    fields: "ts_code,name,management,fund_type,market,status",
    map: (row) => {
      const status = text(row.status);
      if (status && status !== "L") return null;
      const tsCode = text(row.ts_code);
      const name = text(row.name);
      if (!tsCode || !name) return null;
      return { symbol: cnCode(tsCode), name, market: "CN", type: "FUND" };
    },
  },
];

function index(entry: CatalogEntry): IndexedEntry {
  return {
    ...entry,
    codeLower: bareCode(entry.symbol).toLowerCase(),
    nameLower: entry.name.toLowerCase(),
  };
}

function dedupe(entries: IndexedEntry[]): IndexedEntry[] {
  const bySymbol = new Map<string, IndexedEntry>();
  for (const entry of entries) {
    const key = entry.symbol.toUpperCase();
    if (!bySymbol.has(key)) bySymbol.set(key, entry);
  }
  return [...bySymbol.values()];
}

/** 打分：代码/拼音精确或前缀优先，其次名称包含。返回 0 表示不匹配。 */
function matchScore(entry: IndexedEntry, needle: string): number {
  let score = 0;
  if (entry.codeLower === needle) score = 100;
  else if (entry.codeLower.startsWith(needle)) score = 85;
  else if (entry.codeLower.includes(needle)) score = 55;
  if (entry.pinyin) {
    const pinyin = entry.pinyin.toLowerCase();
    if (pinyin === needle) score = Math.max(score, 95);
    else if (pinyin.startsWith(needle)) score = Math.max(score, 70);
  }
  if (entry.nameLower.startsWith(needle)) score = Math.max(score, 65);
  else if (entry.nameLower.includes(needle)) score = Math.max(score, 40);
  return score;
}

function toMatch(entry: IndexedEntry): SymbolMatch {
  return {
    symbol: entry.symbol,
    name: entry.name,
    market: entry.market,
    ...(entry.exchange ? { exchange: entry.exchange } : {}),
    ...(entry.type ? { type: entry.type } : {}),
  };
}

function reviveEntry(value: unknown): IndexedEntry | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const symbol = text(record.symbol);
  const name = text(record.name);
  const market = record.market;
  if (!symbol || !name) return null;
  if (market !== "US" && market !== "CN" && market !== "HK") return null;
  const type = record.type === "ETF" || record.type === "FUND" ? record.type : undefined;
  return index({
    symbol,
    name,
    market,
    ...(type ? { type } : {}),
    ...(text(record.exchange) ? { exchange: text(record.exchange) } : {}),
    ...(text(record.pinyin) ? { pinyin: text(record.pinyin) } : {}),
  });
}

/**
 * 标的名录索引。线程内单例使用，首次搜索自动预热。
 */
export class SymbolCatalog {
  private readonly source: CatalogSource;
  private readonly cacheFile?: string;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly report: (error: unknown) => void;
  private entries: IndexedEntry[] = [];
  private loadedAt = 0;
  /** 负无穷保证首次 ensure() 一定尝试加载（即使 now() 返回 0）。 */
  private attemptedAt = Number.NEGATIVE_INFINITY;
  private task?: Promise<void>;

  constructor(options: SymbolCatalogOptions) {
    this.source = options.source;
    this.cacheFile = options.cacheDir ? join(options.cacheDir, CATALOG_FILE) : undefined;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.now = options.now ?? Date.now;
    this.report = options.onError ?? (() => undefined);
  }

  /** 预热：触发一次异步加载/刷新，不阻塞调用方。 */
  warm(): void {
    void this.ensure();
  }

  /**
   * 本地模糊搜索。首次加载完成前可能返回空数组，调用方应自行回退其它数据源。
   */
  search(query: string, limit: number): SymbolMatch[] {
    const needle = query.trim().toLowerCase();
    if (!needle || limit <= 0) return [];
    this.warm();
    const scored: { score: number; entry: IndexedEntry }[] = [];
    for (const entry of this.entries) {
      const score = matchScore(entry, needle);
      if (score > 0) scored.push({ score, entry });
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        a.entry.name.length - b.entry.name.length ||
        (a.entry.symbol < b.entry.symbol ? -1 : a.entry.symbol > b.entry.symbol ? 1 : 0),
    );
    return scored.slice(0, limit).map(({ entry }) => toMatch(entry));
  }

  private stale(): boolean {
    return this.entries.length === 0 || this.now() - this.loadedAt >= this.ttlMs;
  }

  private ensure(): Promise<void> {
    if (this.task) return this.task;
    if (!this.stale() || this.now() - this.attemptedAt < RETRY_MS) return Promise.resolve();
    this.attemptedAt = this.now();
    this.task = this.load().finally(() => {
      this.task = undefined;
    });
    return this.task;
  }

  private async load(): Promise<void> {
    try {
      if (this.entries.length === 0) await this.hydrate();
      if (!this.stale()) return;
      await this.refresh();
    } catch (error) {
      this.report(error);
    }
  }

  private async hydrate(): Promise<void> {
    if (!this.cacheFile) return;
    try {
      const raw = await readFile(this.cacheFile, "utf8");
      const parsed = JSON.parse(raw) as { savedAt?: unknown; entries?: unknown };
      if (typeof parsed.savedAt !== "number" || !Array.isArray(parsed.entries)) return;
      const entries: IndexedEntry[] = [];
      for (const item of parsed.entries) {
        const entry = reviveEntry(item);
        if (entry) entries.push(entry);
      }
      if (entries.length === 0) return;
      this.entries = entries;
      this.loadedAt = parsed.savedAt;
    } catch {
      // 首次运行没有缓存文件属正常情况。
    }
  }

  private async refresh(): Promise<void> {
    const collected: IndexedEntry[] = [];
    for (const spec of SPECS) {
      const result = await this.source.list(spec.dataset, {
        fields: spec.fields,
        pageSize: PAGE_SIZE,
      });
      if (!result.ok) {
        this.report(new Error(`symbol catalog: ${spec.dataset} -> ${result.reason}`));
        continue;
      }
      for (const row of result.rows) {
        const entry = spec.map(row);
        if (entry) collected.push(index(entry));
      }
      // 逐表可见：缩短首次可用等待。
      this.entries = dedupe(collected);
    }
    if (this.entries.length > 0) {
      this.loadedAt = this.now();
      await this.persist();
    }
  }

  private async persist(): Promise<void> {
    if (!this.cacheFile) return;
    try {
      await mkdir(dirname(this.cacheFile), { recursive: true });
      const entries = this.entries.map(({ symbol, name, market, type, exchange, pinyin }) => ({
        symbol,
        name,
        market,
        ...(type ? { type } : {}),
        ...(exchange ? { exchange } : {}),
        ...(pinyin ? { pinyin } : {}),
      }));
      await writeFile(this.cacheFile, JSON.stringify({ savedAt: this.loadedAt, entries }), "utf8");
    } catch (error) {
      this.report(error);
    }
  }
}
