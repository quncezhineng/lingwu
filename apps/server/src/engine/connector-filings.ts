/**
 * 公告的「连接器补强」来源（P2 港股 → P3 扩到全市场兜底）。
 *
 * 背景（实查结论）：
 * - 内置权威金融库没有港股公告数据集（351 个数据集里与港股相关的 13 个全是行情/财务表）；
 * - 港交所披露易（HKEXnews）的检索页是 JSF 应用，实测 `titleSearchServlet.do` 对真实 stockId
 *   返回空数组，对服务端不是稳定来源；
 * 因此港股公告改走**用户已连接的公告类连接器**（东方财富妙想 / 新华财经 / 新浪财经智研）。
 *
 * 定位（P3 口径：内置权威源优先、连接器兜底）：服务端顺序是「内置来源 → 连接器」。A 股（巨潮
 * `anns_d`）、美股（SEC EDGAR）已有权威内置源，只有在内置源**取不到数据或失败**时才会用到连接器；
 * 港股没有内置源，连接器即唯一来源。用户没连相关连接器时本模块返回 `null`（不参与判定）。
 *
 * 设计要点：
 * - 只依赖一个 `invoke` 函数（等价于 `invokeConnection` 绑定 owner 后的形态），不直接 import
 *   连接器模块，便于单测注入假连接器、完全不访问外部站点。
 * - 上游工具名与参数随时会变：这里按关键词在「已连接工具清单」里挑公告工具，再按工具参数
 *   签名拼装入参；任何一步拿不到结果都安全退回 `null` / 空数组，绝不抛错打断内置来源。
 * - 只产出标题 / 时间 / 类型 / 链接，不镜像原文。
 *
 * 方案见 docs/技术方案-公告数据接入.md（第 3.4 节、第 9 节 P3）。
 */
import type { Filing } from "../../../../packages/domain/src/filings.ts";
import { toIsoDate } from "../../../../packages/integrations/src/filings.ts";
import {
  type Market,
  normalizeYahooSymbol,
} from "../../../../packages/integrations/src/market-data.ts";

/** 一次命中：来源标识 + 公告列表。 */
export interface ConnectorFilingsHit {
  /** 写入 `FilingList.source`，形如 `connector:eastmoney`。 */
  source: string;
  filings: Filing[];
}

/** 服务端聚合依赖的最小接口（便于注入假实现）。 */
export interface ConnectorFilingsSource {
  /**
   * 取该用户连接器给出的公告：
   * - 命中数据 → `{ source, filings }`；
   * - 用户没连相关连接器 → `null`（不参与判定）；
   * - 已连但没取到数据 → `{ source, filings: [] }`。
   */
  list(
    owner: string,
    symbol: string,
    market: Market,
    options: { limit: number; signal?: AbortSignal },
  ): Promise<ConnectorFilingsHit | null>;
}

export interface ConnectorFilingsOptions {
  /** 调用连接器工具；省略 tool 时返回该连接的工具清单。等价于 invokeConnection 的绑定形态。 */
  invoke: (
    owner: string,
    slug: string,
    tool?: string,
    args?: Record<string, unknown>,
    options?: { maxChars?: number },
  ) => Promise<unknown>;
  /** 按优先级排列的公告类连接器 slug。 */
  slugs?: string[];
  /** 承接的市场；默认全部（CN/US/HK），仅作收窄用途。 */
  markets?: Market[];
  now?: () => Date;
}

/** 默认优先级：东方财富妙想 → 新华财经 → 新浪财经智研。 */
const DEFAULT_SLUGS = ["eastmoney", "xinhua-finance", "sina-finance"];
/** 公告工具识别：工具名或描述命中即视为公告工具。 */
const ANNOUNCEMENT_TOOL = /公告|announce|notice|disclos|circular|filing/i;
/** 默认承接全部市场；连接器作为兜底，由上层决定何时调用。 */
const DEFAULT_MARKETS: Market[] = ["CN", "US", "HK"];
/** 回看窗口：一年多足够覆盖最近披露。 */
const LOOKBACK_DAYS = 400;
/**
 * 单次工具结果的长度上限。公告接口（实测东方财富妙想）返回的是列式表格
 * `{columns, items}`，默认的 6000 字符上限会把 JSON 截断成非法结构、解析出 0 条；这里放宽。
 */
const FILINGS_MAX_CHARS = 200_000;

export class ConnectorFilings implements ConnectorFilingsSource {
  private readonly invoke: ConnectorFilingsOptions["invoke"];
  private readonly slugs: string[];
  private readonly markets: Market[];
  private readonly now: () => Date;

  constructor(options: ConnectorFilingsOptions) {
    this.invoke = options.invoke;
    this.slugs = options.slugs ?? DEFAULT_SLUGS;
    this.markets = options.markets ?? DEFAULT_MARKETS;
    this.now = options.now ?? (() => new Date());
  }

  async list(
    owner: string,
    symbol: string,
    market: Market,
    options: { limit: number; signal?: AbortSignal },
  ): Promise<ConnectorFilingsHit | null> {
    if (!this.markets.includes(market)) return null;
    // 找到公告工具才算「参与」；否则视为没有可用连接器（上层继续走内置来源）。
    let applicable = false;
    let failure: string | null = null;
    for (const slug of this.slugs) {
      const tool = pickAnnouncementTool(await this.tools(owner, slug));
      if (!tool) continue;
      applicable = true;
      const args = buildArgs(tool.params, symbol, market, options.limit, this.now());
      const text = await this.call(owner, slug, tool.name, args);
      if (!text) continue;
      const error = upstreamError(text);
      if (error) {
        failure ??= `${slug}: ${error}`;
        continue;
      }
      const filings = filingsFromText(text, symbol, market, slug, options.limit);
      if (filings.length > 0) return { source: `connector:${slug}`, filings };
    }
    // 上游明确报错（如实测东财「积分已用完」）不能伪装成「没有公告」：抛出交给上层标
    // `unavailable`，否则界面会把配额/鉴权问题显示成「暂无公告」，误导用户。
    if (failure) throw new Error(`connector filings failed: ${failure}`);
    return applicable ? { source: "connector", filings: [] } : null;
  }

  /** 列连接器工具；未连接 / 出错都当作「没有工具」。 */
  private async tools(
    owner: string,
    slug: string,
  ): Promise<{ name: string; description: string; params?: string }[]> {
    try {
      const listed = await this.invoke(owner, slug);
      if (!isRecord(listed) || !Array.isArray(listed.tools)) return [];
      return listed.tools.filter(isTool);
    } catch {
      return [];
    }
  }

  /** 调一次工具，取回文本结果；失败返回 null，不向外抛。 */
  private async call(
    owner: string,
    slug: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<string | null> {
    try {
      const out = await this.invoke(owner, slug, tool, args, { maxChars: FILINGS_MAX_CHARS });
      return isRecord(out) && typeof out.result === "string" ? out.result : null;
    } catch {
      return null;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTool(value: unknown): value is { name: string; description: string; params?: string } {
  return isRecord(value) && typeof value.name === "string";
}

/** 在工具清单里挑一个公告工具：优先名字命中，其次描述命中。 */
function pickAnnouncementTool(
  tools: { name: string; description: string; params?: string }[],
): { name: string; description: string; params?: string } | undefined {
  return (
    tools.find((tool) => ANNOUNCEMENT_TOOL.test(tool.name)) ??
    tools.find((tool) => ANNOUNCEMENT_TOOL.test(tool.description))
  );
}

interface ParamSpec {
  name: string;
  type: string;
  required: boolean;
}

/** 解析工具参数签名（`symbol:string!, start:string`）为结构化参数表。 */
function parseParams(signature?: string): ParamSpec[] {
  if (!signature) return [];
  const specs: ParamSpec[] = [];
  for (const part of signature.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const required = token.endsWith("!");
    const body = required ? token.slice(0, -1) : token;
    const [rawName, rawType] = body.split(":");
    const name = (rawName ?? "").trim();
    if (!name) continue;
    specs.push({ name, type: (rawType ?? "string").trim() || "string", required });
  }
  return specs;
}

function coerce(type: string, value: string | number): unknown {
  if (/int|number|float|double|long/i.test(type)) {
    const num = Number(value);
    return Number.isFinite(num) ? num : value;
  }
  if (/bool/i.test(type)) return true;
  return String(value);
}

/** 把应用规范代码转成连接器常用的纯代码（港股补零到 5 位）。 */
function connectorCode(symbol: string, market: Market): string {
  const canonical = normalizeYahooSymbol(symbol);
  const bare = canonical.replace(/\..*$/, "");
  if (market === "HK" && /^\d+$/.test(bare)) return bare.padStart(5, "0");
  return bare;
}

/**
 * 自然语言「公告」检索词。
 *
 * 连接器的公告工具多是自然语言检索（如实测东方财富妙想 `mx_finance_search_notice` 的必填
 * `query:string!`），检索词给空串必然取不到数据；这里按标的代码拼一个「代码 + 最近公告」的
 * 查询词，同时带上应用规范代码与连接器常用代码两种写法，便于上游消歧。
 */
function noticeQuery(symbol: string, code: string): string {
  const canonical = normalizeYahooSymbol(symbol);
  const codes = code && code !== canonical ? [canonical, code] : [canonical];
  return `${codes.join(" ")} 最近公告`;
}

/** 距今 daysBack 天的 `YYYY-MM-DD`。 */
function dateStr(daysBack: number, now: Date): string {
  const at = new Date(now.getTime() - daysBack * 86_400_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
}

/** 按参数名猜语义拼装入参：代码 / 区间 / 关键词 / 条数，其余必填给空串。 */
export function buildArgs(
  signature: string | undefined,
  symbol: string,
  market: Market,
  limit: number,
  now: Date,
): Record<string, unknown> {
  const code = connectorCode(symbol, market);
  const args: Record<string, unknown> = {};
  for (const spec of parseParams(signature)) {
    const name = spec.name.toLowerCase();
    if (/(sym|code|stock|secu|ticker)/.test(name)) args[spec.name] = coerce(spec.type, code);
    else if (/(start|begin|from|since)/.test(name))
      args[spec.name] = coerce(spec.type, dateStr(LOOKBACK_DAYS, now));
    else if (/(end|until|to$)/.test(name)) args[spec.name] = coerce(spec.type, dateStr(0, now));
    else if (/(date|day)/.test(name)) args[spec.name] = coerce(spec.type, dateStr(0, now));
    else if (/(limit|count|rows|size|num|top|page)/.test(name))
      args[spec.name] = coerce(spec.type, limit);
    else if (/(title|key|query|keyword|word|search|name)/.test(name))
      // 检索词类参数多为自然语言检索的必填项（给空串必定取不到数据）；可选的过滤词留空即可。
      args[spec.name] = coerce(spec.type, spec.required ? noticeQuery(symbol, code) : "");
    else if (spec.required) args[spec.name] = coerce(spec.type, "");
  }
  return args;
}

/** 从工具返回的文本里提取公告记录：先按 JSON 解，解不出再按「链接 + 日期」行兜底。 */
export function filingsFromText(
  text: string,
  symbol: string,
  market: Market,
  slug: string,
  limit: number,
): Filing[] {
  const canonical = normalizeYahooSymbol(symbol);
  const source = `connector:${slug}`;
  const out: Filing[] = [];
  const seen = new Set<string>();

  for (const record of extractRecords(text)) {
    if (out.length >= limit) break;
    const title = pickString(record, [
      "title",
      "title_ch",
      "ann_title",
      "notice_title",
      "art_title",
      "name",
      "标题",
      "公告标题",
    ]);
    const publishedAt = toIsoDate(
      pickValue(record, [
        "notice_date",
        "ann_date",
        "publish_time",
        "display_time",
        "date",
        "datetime",
        "公告日期",
        "发布日期",
        "发布时间",
      ]),
    );
    if (!title || !publishedAt) continue;
    const url = pickString(record, [
      "url",
      "url_ch",
      "attach_url",
      "art_url",
      "link",
      "链接",
      "跳转链接",
    ]);
    const id = url || `${source}|${canonical}|${publishedAt}|${title}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const category =
      pickString(record, ["column_name", "type", "category", "ann_type", "类型", "信息类型"]) ||
      undefined;
    out.push({ id, symbol: canonical, market, title, category, publishedAt, url, source });
  }
  if (out.length > 0) return out;
  return linksFromText(text, canonical, market, source, limit);
}

/** 在文本里递归找「对象数组」：兼容 `{data:{list:[…]}}`、`{result:"[…]"}` 等常见外壳。 */
function extractRecords(text: string): Record<string, unknown>[] {
  const parsed = parseJson(text);
  const found = collectRecords(parsed);
  if (found.length > 0) return found;
  const start = text.search(/[[{]/);
  if (start >= 0) {
    const nested = collectRecords(parseJson(text.slice(start)));
    if (nested.length > 0) return nested;
  }
  return [];
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const LIST_KEYS = [
  "list",
  "data",
  "items",
  "result",
  "records",
  "rows",
  "announcements",
  "content",
];

function collectRecords(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 5 || value == null) return [];
  if (typeof value === "string") {
    const parsed = parseJson(value);
    return parsed == null ? [] : collectRecords(parsed, depth + 1);
  }
  if (Array.isArray(value)) {
    // 数组元素多为「对象记录」，但也可能是列式表格容器 `{columns, items}`，需要按列展开。
    const rows: Record<string, unknown>[] = [];
    for (const item of value) {
      if (!isRecord(item)) continue;
      const zipped = zipColumns(item);
      if (zipped.length > 0) rows.push(...zipped);
      else rows.push(item);
    }
    if (rows.length > 0) return rows;
    for (const item of value) {
      const found = collectRecords(item, depth + 1);
      if (found.length > 0) return found;
    }
    return [];
  }
  if (!isRecord(value)) return [];
  const zipped = zipColumns(value);
  if (zipped.length > 0) return zipped;
  for (const key of LIST_KEYS) {
    const found = collectRecords(value[key], depth + 1);
    if (found.length > 0) return found;
  }
  return [];
}

/**
 * 列式表格 → 对象数组。
 *
 * 东方财富妙想的公告工具返回的是列式表格（不是对象数组）：
 * `{columns:["标题","发布时间","跳转链接",…], items:[["…","2026-12-18 00:34:38","https://…",…], …]}`；
 * 只认对象数组会解析出 0 条。这里按 `columns[i]` 把每行 zip 成对象，交给上层按字段名挑选。
 */
function zipColumns(value: Record<string, unknown>): Record<string, unknown>[] {
  const { columns, items } = value;
  if (!Array.isArray(columns) || !Array.isArray(items)) return [];
  if (!columns.every((column) => typeof column === "string")) return [];
  const names = columns as string[];
  const rows: Record<string, unknown>[] = [];
  for (const row of items) {
    if (!Array.isArray(row)) continue;
    const record: Record<string, unknown> = {};
    for (let i = 0; i < names.length && i < row.length; i += 1) record[names[i]] = row[i];
    rows.push(record);
  }
  return rows;
}

/**
 * 识别「上游业务报错」的返回文本。
 *
 * 连接器工具出错时不一定抛异常，可能回一段 200 + `{"message":"你的积分已用完…"}`
 * （实测东方财富妙想）。这类文本既不含公告记录、也不是「真的没有公告」，若不区分就会
 * 被当成 `empty`，界面显示「暂无公告」。这里只在「无记录 + 带错误关键词的 message」时判定为错误。
 */
const UPSTREAM_ERROR_RE =
  /积分|余额|额度|欠费|充值|未开通|quota|credit|insufficient|unauthorized|forbidden|invalid|expired|权限|认证|鉴权|限流|频繁|超时|timeout|unavailable/i;

function upstreamError(text: string): string | null {
  const parsed = parseJson(text);
  if (!isRecord(parsed)) return null;
  // 有记录内容就不是错误（正常返回也可能带 message 字段）。
  if (collectRecords(parsed).length > 0) return null;
  const raw = parsed.message ?? parsed.error ?? parsed.msg ?? parsed.detail;
  const message = typeof raw === "string" ? raw.trim() : "";
  if (!message || !UPSTREAM_ERROR_RE.test(message)) return null;
  return message;
}

function pickValue(record: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "number") return value;
  }
  return undefined;
}

function pickString(record: Record<string, unknown>, keys: string[]): string {
  const value = pickValue(record, keys);
  return value == null ? "" : String(value).trim();
}

/** 兜底：从「markdown 链接 + 同行日期」的行里抠公告。 */
function linksFromText(
  text: string,
  symbol: string,
  market: Market,
  source: string,
  limit: number,
): Filing[] {
  const out: Filing[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const link = /\[([^\]]{2,200})\]\((https?:[^)\s]+)\)/.exec(line);
    if (!link) continue;
    const publishedAt = toIsoDate(/(\d{4}-\d{2}-\d{2})/.exec(line)?.[1]);
    if (!publishedAt) continue;
    const url = link[2].trim();
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({
      id: url,
      symbol,
      market,
      title: link[1].trim(),
      publishedAt,
      url,
      source,
    });
    if (out.length >= limit) break;
  }
  return out;
}
