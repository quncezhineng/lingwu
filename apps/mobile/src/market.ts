/**
 * 投研行情数据层（F1 观察列表 / F2 市场简报）。
 *
 * 真实接口（后端 B4，main afc0723）：
 * - GET    /api/watchlists                    → { watchlists: Watchlist[] }（symbols 为代码数组）
 * - POST   /api/watchlists                    → Watchlist
 * - PUT    /api/watchlists/:id                → Watchlist
 * - DELETE /api/watchlists/:id                → 204
 * - POST   /api/watchlists/:id/symbols        → Watchlist
 * - DELETE /api/watchlists/:id/symbols/:code  → Watchlist（code 需 URL 编码）
 * - GET    /api/watchlists/:id/summary        → quotes / movers / unavailable
 * - GET    /api/symbols/search?q=&limit=      → { matches: SymbolMatch[] }
 *
 * 行情（price/change）来自 summary 接口，列表接口只返回代码，
 * 因此在 summary 返回前卡片以「—」占位，而不是编造价格。
 * 接口不可用（后端未启动 / 路由未就绪）时回落 mock 种子，并在 UI 上标注「示例数据」。
 */
import { useSyncExternalStore } from "react";
import type { LingWuApi } from "./api";

export type MarketKind = "US" | "CN" | "HK" | "ETF" | "FUND";
export type QuotePricing = "realtime" | "daily" | "nav";

export function parseQuotePricing(value: unknown): QuotePricing | undefined {
  return value === "realtime" || value === "daily" || value === "nav" ? value : undefined;
}

export interface SymbolMeta {
  code: string;
  name: string;
  market: MarketKind;
}

export interface Quote {
  price: number;
  change?: number;
  changePercent?: number;
  weekChangePercent?: number;
  /** 当日成交量 / 20 日均量，≥2 视为放量（mock 数据提供）。 */
  volumeRatio?: number;
  currency?: string;
  asOf?: string;
  pricing?: QuotePricing;
  stale?: boolean;
  /** 近 12 个采样点的迷你走势；缺省表示无数据，前端不合成。 */
  sparkline?: number[];
  /** 基金净值需要更高精度；普通证券默认两位小数。 */
  precision?: number;
  /** 市盈率 TTM，仅 A 股个股提供（summary 链路透传）；缺省 UI 显示"—"。 */
  peTTM?: number;
  /** 市净率，口径同 peTTM。 */
  pb?: number;
  /** 总市值（单位：元），口径同 peTTM。 */
  marketCap?: number;
}

export type AlertKind = "price_break" | "change_threshold" | "volume_spike" | "news";

export interface SymbolAlert {
  kind: AlertKind;
  /** 价格突破的关键位（例：52 周新高 205.4）。 */
  level?: number;
  /** 涨跌幅阈值（百分数，正负表示方向）。 */
  threshold?: number;
  /** 放量倍数。 */
  multiple?: number;
  /** 关联新闻标题。 */
  headline?: string;
}

export interface WatchlistSymbol {
  symbol: SymbolMeta;
  /** summary 尚未返回或该标的取价失败时为 undefined。 */
  quote?: Quote;
  alerts: SymbolAlert[];
  unavailable?: boolean;
}

export interface Watchlist {
  id: string;
  name: string;
  symbols: WatchlistSymbol[];
  updatedAt: string;
}

/** 简报指数分组：A 股 / 港股 / 全球 / 风险指标 / 大宗商品。 */
export type BriefingIndexGroup = "cn" | "hk" | "global" | "risk" | "commodity";

export interface IndexQuote {
  name: string;
  value: number;
  changePercent: number;
  /** Yahoo 代码（mock 与真实接口均提供），用于识别关键指数与分组。 */
  symbol?: string;
  /** 后端标注的分组；缺省时前端按代码推断。 */
  group?: BriefingIndexGroup;
}

export interface BriefingSymbolUpdate {
  code: string;
  name: string;
  price: number;
  changePercent: number;
  alert?: AlertKind;
}

export type BriefingEventKind =
  | "earnings"
  | "agm"
  | "unlock"
  | "inquiry"
  | "dividend"
  | "other";

/** 底座事件日历条目的客户端形态（WK-04）；`title` 仅旧形态有，新形态按 `kind` 现渲染。 */
export interface BriefingEvent {
  /** 展示用时间列：优先事件时点（如 `20:30`），缺省退回事件日期（`YYYY-MM-DD`）。 */
  time: string;
  title: string;
  /** 事件类型（WK-04）；缺失时按通用事件处理。 */
  kind?: BriefingEventKind;
  /** 事件日期 `YYYY-MM-DD`。 */
  date?: string;
  /** 标的代码。 */
  symbol?: string;
  /** 事件状态：未到 / 已过 / 已错过（呼应「错过财报日=漏评」）。 */
  status?: BriefingEventStatus;
}

export type BriefingEventStatus = "pending" | "passed" | "missed";

function isBriefingEventKind(value: unknown): value is BriefingEventKind {
  return (
    value === "earnings" ||
    value === "agm" ||
    value === "unlock" ||
    value === "inquiry" ||
    value === "dividend" ||
    value === "other"
  );
}

function isBriefingEventStatus(value: unknown): value is BriefingEventStatus {
  return value === "pending" || value === "passed" || value === "missed";
}

export interface MarketBriefing {
  id: string;
  /** 生成日期 YYYY-MM-DD；早于今天时 UI 标记「昨日」。 */
  date: string;
  /** 服务端判断是否为当天简报（避免客户端时区与 UTC 日期不一致）。 */
  isToday?: boolean;
  summary: string[];
  marketData: IndexQuote[];
  symbolUpdates: BriefingSymbolUpdate[];
  events: BriefingEvent[];
  /** 后端标注事件是否已接入；not_implemented 时 events=[] 不代表今日无事件。 */
  eventsStatus?: "not_implemented" | "available";
  eventsNote?: string;
  /** 后端数据完整性标识；partial 时展示「部分数据不可用」并允许强制重建。 */
  dataStatus?: "complete" | "partial";
  unavailable?: string[];
  generatedAt: string;
}

export type DataSource = "mock" | "api";

/* ------------------------------------------------------------------ *
 * 行情目录（mock 种子 + 搜索兜底 + 离线报价）
 * ------------------------------------------------------------------ */

const CATALOG: SymbolMeta[] = [
  // 美股 · 代表性个股
  { code: "AAPL", name: "Apple Inc.", market: "US" },
  { code: "MSFT", name: "Microsoft Corp.", market: "US" },
  { code: "NVDA", name: "NVIDIA Corp.", market: "US" },
  { code: "TSLA", name: "Tesla Inc.", market: "US" },
  { code: "GOOGL", name: "Alphabet Inc.", market: "US" },
  { code: "AMZN", name: "Amazon.com Inc.", market: "US" },
  { code: "META", name: "Meta Platforms Inc.", market: "US" },
  { code: "AVGO", name: "Broadcom Inc.", market: "US" },
  { code: "AMD", name: "Advanced Micro Devices", market: "US" },
  { code: "NFLX", name: "Netflix Inc.", market: "US" },
  { code: "JPM", name: "JPMorgan Chase & Co.", market: "US" },
  { code: "V", name: "Visa Inc.", market: "US" },
  { code: "LLY", name: "Eli Lilly and Co.", market: "US" },
  { code: "ORCL", name: "Oracle Corp.", market: "US" },
  // A 股 · 代表性个股
  { code: "600519.SS", name: "贵州茅台", market: "CN" },
  { code: "300750.SZ", name: "宁德时代", market: "CN" },
  { code: "601318.SS", name: "中国平安", market: "CN" },
  { code: "000858.SZ", name: "五粮液", market: "CN" },
  { code: "600036.SS", name: "招商银行", market: "CN" },
  { code: "000001.SZ", name: "平安银行", market: "CN" },
  { code: "601899.SS", name: "紫金矿业", market: "CN" },
  { code: "002594.SZ", name: "比亚迪", market: "CN" },
  { code: "600900.SS", name: "长江电力", market: "CN" },
  { code: "601012.SS", name: "隆基绿能", market: "CN" },
  { code: "000333.SZ", name: "美的集团", market: "CN" },
  { code: "601988.SS", name: "中国银行", market: "CN" },
  { code: "600030.SS", name: "中信证券", market: "CN" },
  { code: "300059.SZ", name: "东方财富", market: "CN" },
  { code: "601857.SS", name: "中国石油", market: "CN" },
  { code: "600276.SS", name: "恒瑞医药", market: "CN" },
  // 港股 · 代表性个股
  { code: "0700.HK", name: "腾讯控股", market: "HK" },
  { code: "9988.HK", name: "阿里巴巴-W", market: "HK" },
  { code: "3690.HK", name: "美团-W", market: "HK" },
  { code: "0941.HK", name: "中国移动", market: "HK" },
  { code: "1810.HK", name: "小米集团-W", market: "HK" },
  { code: "9888.HK", name: "百度集团-SW", market: "HK" },
  { code: "9618.HK", name: "京东集团-SW", market: "HK" },
  { code: "2318.HK", name: "中国平安", market: "HK" },
  { code: "1299.HK", name: "友邦保险", market: "HK" },
  { code: "0005.HK", name: "汇丰控股", market: "HK" },
  { code: "0981.HK", name: "中芯国际", market: "HK" },
  { code: "2015.HK", name: "理想汽车-W", market: "HK" },
  // ETF（美股 / A 股）
  { code: "SPY", name: "SPDR S&P 500 ETF", market: "ETF" },
  { code: "QQQ", name: "Invesco QQQ Trust", market: "ETF" },
  { code: "VOO", name: "Vanguard S&P 500 ETF", market: "ETF" },
  { code: "IWM", name: "iShares Russell 2000 ETF", market: "ETF" },
  { code: "DIA", name: "SPDR Dow Jones Industrial Average ETF", market: "ETF" },
  { code: "TLT", name: "iShares 20+ Year Treasury Bond ETF", market: "ETF" },
  { code: "GLD", name: "SPDR Gold Shares", market: "ETF" },
  { code: "ARKK", name: "ARK Innovation ETF", market: "ETF" },
  { code: "510300.SS", name: "沪深300ETF", market: "ETF" },
  { code: "510050.SS", name: "上证50ETF", market: "ETF" },
  { code: "159915.SZ", name: "创业板ETF", market: "ETF" },
  { code: "588000.SS", name: "科创50ETF", market: "ETF" },
  { code: "512880.SS", name: "证券ETF", market: "ETF" },
  // 公募基金
  { code: "005827", name: "易方达蓝筹精选混合", market: "FUND" },
  { code: "161725", name: "招商中证白酒指数(LOF)A", market: "FUND" },
  { code: "003096", name: "中欧医疗健康混合A", market: "FUND" },
  { code: "000961", name: "天弘沪深300指数A", market: "FUND" },
  { code: "110022", name: "易方达消费行业股票", market: "FUND" },
  { code: "260108", name: "景顺长城新兴成长混合A", market: "FUND" },
  { code: "519674", name: "银河创新成长混合A", market: "FUND" },
  { code: "163402", name: "兴全趋势投资混合(LOF)", market: "FUND" },
];

const SEED_QUOTES: Record<string, Quote> = {
  AAPL: {
    price: 198.5,
    change: 4.52,
    changePercent: 2.34,
    weekChangePercent: 5.12,
    volumeRatio: 1.4,
  },
  TSLA: {
    price: 245.8,
    change: 10.72,
    changePercent: 4.56,
    weekChangePercent: 8.91,
    volumeRatio: 2.3,
  },
  NVDA: {
    price: 142.3,
    change: -0.64,
    changePercent: -0.45,
    weekChangePercent: 2.18,
    volumeRatio: 0.9,
  },
  MSFT: {
    price: 431.2,
    change: 2.18,
    changePercent: 0.51,
    weekChangePercent: 1.32,
    volumeRatio: 1.1,
  },
  GOOGL: {
    price: 172.4,
    change: -1.05,
    changePercent: -0.61,
    weekChangePercent: 0.44,
    volumeRatio: 0.8,
  },
  "600519.SS": {
    price: 1856,
    change: -23,
    changePercent: -1.23,
    weekChangePercent: -2.87,
    volumeRatio: 1.2,
  },
  "300750.SZ": {
    price: 268.4,
    change: 9.12,
    changePercent: 5.24,
    weekChangePercent: 6.9,
    volumeRatio: 2.6,
  },
  "601318.SS": {
    price: 51.26,
    change: 0.38,
    changePercent: 0.75,
    weekChangePercent: -0.9,
    volumeRatio: 1,
  },
  "000858.SZ": {
    price: 138.9,
    change: -2.1,
    changePercent: -1.49,
    weekChangePercent: -3.31,
    volumeRatio: 1.3,
  },
  "0700.HK": {
    price: 412.6,
    change: 6.4,
    changePercent: 1.58,
    weekChangePercent: 3.42,
    volumeRatio: 1.5,
  },
  "9988.HK": {
    price: 98.55,
    change: -1.15,
    changePercent: -1.15,
    weekChangePercent: 0.62,
    volumeRatio: 0.95,
  },
  SPY: {
    price: 584.15,
    change: 4.42,
    changePercent: 0.78,
    weekChangePercent: 1.64,
    volumeRatio: 1.05,
  },
  QQQ: {
    price: 498.32,
    change: 5.91,
    changePercent: 1.2,
    weekChangePercent: 2.46,
    volumeRatio: 1.15,
  },
  "510300.SS": {
    price: 3.92,
    change: 0.03,
    changePercent: 0.85,
    weekChangePercent: 1.12,
    volumeRatio: 1.25,
  },
  "005827": {
    price: 2.3412,
    change: -0.0082,
    changePercent: -0.35,
    weekChangePercent: -0.92,
    volumeRatio: 0.7,
    precision: 4,
  },
};

const SEED_ALERTS: Record<string, SymbolAlert[]> = {
  AAPL: [{ kind: "price_break", level: 198.5 }],
  TSLA: [{ kind: "volume_spike", multiple: 2.3 }],
  "300750.SZ": [
    { kind: "change_threshold", threshold: 5.24 },
    { kind: "news", headline: "宁德时代发布新一代神行电池，机构上调全年出货预期" },
  ],
  "0700.HK": [{ kind: "news", headline: "腾讯第三季度广告收入超预期" }],
};

/** 后端把 `.SH` 规范化成 `.SS`，这里同步做一次，避免 mock/live 代码不一致。 */
/**
 * 与后端一致的代码归一化：
 * - `.SH` → `.SS`；
 * - 港股去前导零到 4 位（`00700.HK` → `0700.HK`，`09988.HK` → `9988.HK`）。
 */
export function normalizeCode(code: string): string {
  const trimmed = code.trim();
  const upper = /\.SH$/i.test(trimmed)
    ? `${trimmed.slice(0, -3).toUpperCase()}.SS`
    : trimmed.toUpperCase();
  const hk = upper.match(/^0*(\d{1,5})\.HK$/);
  return hk ? `${hk[1]?.padStart(4, "0")}.HK` : upper;
}

export function catalogEntry(code: string): SymbolMeta | undefined {
  const normalized = normalizeCode(code);
  return CATALOG.find((item) => item.code === normalized);
}

function hashSeed(code: string) {
  let hash = 0;
  for (let i = 0; i < code.length; i += 1) hash = (hash * 31 + code.charCodeAt(i)) % 100000;
  return hash;
}

function syntheticQuote(symbol: SymbolMeta): Quote {
  const seed = hashSeed(symbol.code);
  const precision = symbol.market === "FUND" ? 4 : 2;
  const price = Number(
    (symbol.market === "FUND" ? 0.8 + (seed % 500) / 100 : 20 + (seed % 48000) / 100).toFixed(
      precision,
    ),
  );
  const changePercent = Number((((seed % 900) - 400) / 100).toFixed(2));
  return {
    price,
    change: Number(((price * changePercent) / 100).toFixed(2)),
    changePercent,
    weekChangePercent: Number((changePercent * 1.7).toFixed(2)),
    volumeRatio: Number((0.7 + (seed % 220) / 100).toFixed(1)),
    ...(precision === 4 ? { precision } : {}),
  };
}

export function quoteFor(symbol: SymbolMeta): Quote {
  const seed = SEED_QUOTES[symbol.code];
  return seed ? { ...seed } : syntheticQuote(symbol);
}

export function alertsFor(code: string): SymbolAlert[] {
  return (SEED_ALERTS[code] ?? []).map((alert) => ({ ...alert }));
}

export function metaFor(code: string): SymbolMeta {
  const normalized = normalizeCode(code);
  return (
    catalogEntry(normalized) ?? {
      code: normalized,
      name: normalized,
      market: guessMarket(normalized),
    }
  );
}

function guessMarket(code: string): MarketKind {
  if (/\.HK$/.test(code)) return "HK";
  if (/\.(SS|SZ|BJ|SI)$|^[603]/.test(code)) return "CN";
  return "US";
}

/** 内置标的目录：用于添加自选的初始列表和离线搜索。不传 limit 时返回全部条目。 */
export function catalogSymbols(limit?: number): SymbolMeta[] {
  const items = limit === undefined ? CATALOG : CATALOG.slice(0, limit);
  return items.map((item) => ({ ...item }));
}

/**
 * 客户端分页：按每页条数切片，页码越界时收敛到有效范围。
 * 总页数至少为 1（空列表也返回 1 页），供「添加自选」等长列表分页展示使用。
 */
export function paginate<T>(
  items: readonly T[],
  page: number,
  pageSize: number,
): { pageItems: T[]; page: number; totalPages: number } {
  const size = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, Math.floor(page)), totalPages);
  return {
    pageItems: items.slice((current - 1) * size, current * size),
    page: current,
    totalPages,
  };
}

export function todayISO(): string {
  const now = new Date();
  return `${now.getFullYear()}-${`${now.getMonth() + 1}`.padStart(2, "0")}-${`${now.getDate()}`.padStart(2, "0")}`;
}

/* ------------------------------------------------------------------ *
 * mock 种子（随语言切换重建）
 * ------------------------------------------------------------------ */

function mockWatchlists(locale: string): Watchlist[] {
  const zh = locale.startsWith("zh");
  const build = (code: string): WatchlistSymbol | undefined => {
    const symbol = catalogEntry(code);
    return symbol ? { symbol, quote: quoteFor(symbol), alerts: alertsFor(code) } : undefined;
  };
  const first = ["AAPL", "600519.SS", "TSLA", "NVDA", "005827"]
    .map(build)
    .filter(Boolean) as WatchlistSymbol[];
  const second = ["SPY", "QQQ", "510300.SS"].map(build).filter(Boolean) as WatchlistSymbol[];
  return [
    {
      id: "wl-core",
      name: zh ? "核心持仓" : "Core holdings",
      symbols: first,
      updatedAt: new Date().toISOString(),
    },
    {
      id: "wl-etf",
      name: zh ? "ETF 观察" : "ETF watch",
      symbols: second,
      updatedAt: new Date().toISOString(),
    },
  ];
}

function mockBriefing(locale: string): MarketBriefing {
  const zh = locale.startsWith("zh");
  return {
    id: `briefing-${todayISO()}`,
    date: todayISO(),
    isToday: true,
    summary: zh
      ? [
          "A 股主要指数整体走强：创业板指 +1.86%（2,108.40），深证成指 +1.12%（10,432.15）。",
          "海外市场整体走强：恒生指数 +1.20%（18,956.32），纳斯达克综合 +1.20%（18,956.32）。",
          "自选标的异动：TSLA +4.56%（245.80），AAPL +2.34%（198.50）。",
          "风险与大宗商品：VIX 波动率 +4.20%（14.80），WTI 原油 +1.85%（78.40）。",
          "以上内容由行情数据自动汇总，不构成投资建议。",
        ]
      : [
          "A-shares advanced: ChiNext +1.86% (2,108.40), Shenzhen Component +1.12% (10,432.15).",
          "Overseas markets advanced: Hang Seng +1.20% (18,956.32), Nasdaq Composite +1.20% (18,956.32).",
          "Watchlist movers: TSLA +4.56% (245.80), AAPL +2.34% (198.50).",
          "Risk and commodities: VIX +4.20% (14.80), WTI crude +1.85% (78.40).",
          "This summary is generated from market data and is not investment advice.",
        ],
    marketData: [
      {
        symbol: "000001.SS",
        name: zh ? "上证指数" : "Shanghai Composite",
        value: 3256.78,
        changePercent: 0.85,
        group: "cn",
      },
      {
        symbol: "399001.SZ",
        name: zh ? "深证成指" : "Shenzhen Component",
        value: 10432.15,
        changePercent: 1.12,
        group: "cn",
      },
      {
        symbol: "399006.SZ",
        name: zh ? "创业板指" : "ChiNext",
        value: 2108.4,
        changePercent: 1.86,
        group: "cn",
      },
      {
        symbol: "000300.SS",
        name: zh ? "沪深300" : "CSI 300",
        value: 3821.5,
        changePercent: 0.94,
        group: "cn",
      },
      {
        symbol: "^HSI",
        name: zh ? "恒生指数" : "Hang Seng",
        value: 18956.32,
        changePercent: 1.2,
        group: "hk",
      },
      {
        symbol: "^GSPC",
        name: zh ? "标普 500" : "S&P 500",
        value: 5842.15,
        changePercent: 0.78,
        group: "global",
      },
      {
        symbol: "^IXIC",
        name: zh ? "纳斯达克综合" : "Nasdaq Composite",
        value: 17956.32,
        changePercent: 1.2,
        group: "global",
      },
      {
        symbol: "^DJI",
        name: zh ? "道琼斯工业" : "Dow Jones",
        value: 42150.6,
        changePercent: 0.42,
        group: "global",
      },
      {
        symbol: "^N225",
        name: zh ? "日经225" : "Nikkei 225",
        value: 39210.4,
        changePercent: -0.36,
        group: "global",
      },
      {
        symbol: "^GDAXI",
        name: zh ? "德国DAX" : "DAX",
        value: 18425.7,
        changePercent: 0.55,
        group: "global",
      },
      {
        symbol: "^VIX",
        name: zh ? "VIX 波动率" : "VIX",
        value: 14.8,
        changePercent: 4.2,
        group: "risk",
      },
      {
        symbol: "^TNX",
        name: zh ? "10年期美债收益率" : "US 10Y Yield",
        value: 4.12,
        changePercent: -1.1,
        group: "risk",
      },
      {
        symbol: "DX-Y.NYB",
        name: zh ? "美元指数" : "US Dollar Index",
        value: 104.3,
        changePercent: 0.25,
        group: "risk",
      },
      {
        symbol: "CL=F",
        name: zh ? "WTI 原油" : "WTI Crude",
        value: 78.4,
        changePercent: 1.85,
        group: "commodity",
      },
      {
        symbol: "GC=F",
        name: zh ? "COMEX 黄金" : "Gold",
        value: 2458.6,
        changePercent: -0.42,
        group: "commodity",
      },
    ],
    symbolUpdates: [
      { code: "AAPL", name: "Apple Inc.", price: 198.5, changePercent: 2.34, alert: "price_break" },
      {
        code: "TSLA",
        name: "Tesla Inc.",
        price: 245.8,
        changePercent: 4.56,
        alert: "volume_spike",
      },
      { code: "NVDA", name: "NVIDIA Corp.", price: 142.3, changePercent: -0.45 },
    ],
    events: [
      { time: "20:30", title: zh ? "美国 10 月非农就业数据公布" : "US October nonfarm payrolls" },
      { time: "22:00", title: zh ? "美联储主席鲍威尔发表讲话" : "Fed Chair Powell speech" },
      {
        time: "04:00",
        title: zh ? "苹果、微软发布季度财报" : "Apple and Microsoft report earnings",
      },
    ],
    generatedAt: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ *
 * store：观察列表
 * ------------------------------------------------------------------ */

interface WatchlistState {
  status: "loading" | "ready";
  lists: Watchlist[];
  activeId?: string;
  source: DataSource;
  /** 接口失败但已回落 mock 时的原因，UI 用于解释「示例数据」。 */
  degraded?: string;
  /** summary 正在拉取（行情可能暂时为空）。 */
  refreshing: boolean;
}

let watchlistState: WatchlistState = {
  status: "loading",
  lists: [],
  source: "mock",
  refreshing: false,
};
const watchlistListeners = new Set<() => void>();

function setWatchlistState(next: Partial<WatchlistState>) {
  watchlistState = { ...watchlistState, ...next };
  for (const listener of watchlistListeners) listener();
}

function subscribeWatchlists(listener: () => void) {
  watchlistListeners.add(listener);
  return () => watchlistListeners.delete(listener);
}

export function useWatchlistState() {
  return useSyncExternalStore(subscribeWatchlists, () => watchlistState);
}

export function activeWatchlist(): Watchlist | undefined {
  return watchlistState.lists.find((list) => list.id === watchlistState.activeId);
}

let watchlistLocale = "";
let loadedFor = "";
let watchlistRequest: Promise<void> | undefined;
const summaryRequests = new Map<string, Promise<void>>();

function seedWatchlists(locale: string) {
  const lists = mockWatchlists(locale);
  watchlistLocale = locale;
  setWatchlistState({
    status: "ready",
    lists,
    activeId: watchlistState.activeId ?? lists[0]?.id,
    source: "mock",
    refreshing: false,
  });
}

function seedWatchlistsIfNeeded(locale: string) {
  if (watchlistLocale !== locale || !watchlistState.lists.length) seedWatchlists(locale);
}

/** 首次加载：GET /api/watchlists；失败回落 mock。 */
export function loadWatchlists(api: LingWuApi, locale: string, force = false): Promise<void> {
  const key = `${locale}:${api.token}`;
  if (!force) {
    if (watchlistRequest) return watchlistRequest;
    if (watchlistState.status === "ready" && watchlistLocale === locale && loadedFor === key)
      return Promise.resolve();
  }
  // 先不铺 mock 报价：真实接口成功时直接展示实时数据，
  // 只有接口失败才回落到 mock（避免短暂显示假价格）。
  if (!watchlistState.lists.length) {
    watchlistLocale = locale;
    setWatchlistState({ status: "loading", source: "api", degraded: undefined });
  }
  const request = (async () => {
    try {
      const payload = await api.request<unknown>("/api/watchlists");
      const lists = parseWatchlists(payload);
      if (!lists) throw new Error("Unexpected watchlist payload");
      loadedFor = key;
      const activeId = lists.some((list) => list.id === watchlistState.activeId)
        ? watchlistState.activeId
        : lists[0]?.id;
      setWatchlistState({
        status: "ready",
        lists,
        activeId,
        source: "api",
        degraded: undefined,
        refreshing: !!activeId,
      });
      if (activeId) await loadSummary(api, activeId);
    } catch (error) {
      seedWatchlistsIfNeeded(locale);
      setWatchlistState({
        status: "ready",
        source: "mock",
        refreshing: false,
        degraded: error instanceof Error ? error.message : String(error),
      });
    } finally {
      watchlistRequest = undefined;
    }
  })();
  watchlistRequest = request;
  return request;
}

/** GET /api/watchlists/:id/summary：把 quotes / movers 合并进当前列表。 */
export function loadSummary(api: LingWuApi, id: string): Promise<void> {
  const inFlight = summaryRequests.get(id);
  if (inFlight) return inFlight;
  setWatchlistState({ refreshing: true });
  const request = (async () => {
    try {
      const payload = await api.request<unknown>(
        `/api/watchlists/${encodeURIComponent(id)}/summary`,
      );
      const summary = parseSummary(payload);
      if (!summary) return;
      const lists = watchlistState.lists.map((list) =>
        list.id === id ? mergeSummary(list, summary) : list,
      );
      setWatchlistState({ lists, degraded: undefined });
    } catch (error) {
      setWatchlistState({ degraded: error instanceof Error ? error.message : String(error) });
    } finally {
      summaryRequests.delete(id);
      setWatchlistState({ refreshing: false });
    }
  })();
  summaryRequests.set(id, request);
  return request;
}

export function selectWatchlist(api: LingWuApi, id: string) {
  if (!watchlistState.lists.some((list) => list.id === id)) return;
  setWatchlistState({ activeId: id });
  const list = watchlistState.lists.find((item) => item.id === id);
  if (watchlistState.source === "api" && list?.symbols.some((item) => !item.quote)) {
    void loadSummary(api, id);
  }
}

/** 60s 轮询：真实接口模式刷新 summary；mock 模式让报价小幅波动，便于观察刷新效果。 */
export function refreshWatchlists(api: LingWuApi, locale: string) {
  if (watchlistState.source === "api") {
    if (watchlistState.activeId) void loadSummary(api, watchlistState.activeId);
    return;
  }
  const lists = watchlistState.lists.map((list) => ({
    ...list,
    symbols: list.symbols.map((item) => {
      if (!item.quote) return item;
      const drift = Number(((Math.random() - 0.5) * 0.6).toFixed(3));
      const price = Number(Math.max(0.01, item.quote.price * (1 + drift / 100)).toFixed(2));
      const change = Number(((item.quote.change ?? 0) + price - item.quote.price).toFixed(2));
      return {
        ...item,
        quote: {
          ...item.quote,
          price,
          change,
          changePercent: Number((((item.quote.changePercent ?? 0) + drift) as number).toFixed(2)),
        },
      };
    }),
    updatedAt: new Date().toISOString(),
  }));
  seedWatchlistsIfNeeded(locale);
  setWatchlistState({ lists });
}

let localIdSeed = 0;
function localId(prefix: string) {
  localIdSeed += 1;
  return `${prefix}-${Date.now().toString(36)}-${localIdSeed}`;
}

function makeSymbolEntry(symbol: SymbolMeta): WatchlistSymbol {
  return { symbol, quote: quoteFor(symbol), alerts: alertsFor(symbol.code) };
}

export function createWatchlist(api: LingWuApi, input: { name: string; symbols: SymbolMeta[] }) {
  const list: Watchlist = {
    id: localId("wl"),
    name: input.name.trim(),
    symbols: input.symbols.map(makeSymbolEntry),
    updatedAt: new Date().toISOString(),
  };
  setWatchlistState({ lists: [...watchlistState.lists, list], activeId: list.id });
  if (watchlistState.source === "api") {
    void api
      .request("/api/watchlists", {
        name: list.name,
        symbols: list.symbols.map((item) => item.symbol.code),
      })
      .then(() => loadWatchlists(api, watchlistLocale, true))
      .catch(() => undefined);
  }
}

export function updateWatchlist(
  api: LingWuApi,
  id: string,
  patch: { name?: string; symbols?: SymbolMeta[] },
) {
  const lists = watchlistState.lists.map((list) => {
    if (list.id !== id) return list;
    const symbols =
      patch.symbols === undefined
        ? list.symbols
        : patch.symbols.map(
            (symbol) =>
              list.symbols.find((item) => item.symbol.code === symbol.code) ??
              makeSymbolEntry(symbol),
          );
    return {
      ...list,
      name: patch.name?.trim() || list.name,
      symbols,
      updatedAt: new Date().toISOString(),
    };
  });
  setWatchlistState({ lists });
  if (watchlistState.source === "api") {
    void api
      .request(
        `/api/watchlists/${encodeURIComponent(id)}`,
        {
          ...(patch.name === undefined ? {} : { name: patch.name }),
          ...(patch.symbols === undefined
            ? {}
            : { symbols: patch.symbols.map((symbol) => symbol.code) }),
        },
        "PUT",
      )
      .then(() => loadSummary(api, id))
      .catch(() => undefined);
  }
}

/**
 * 删除观察列表：先乐观移除，接口失败时回滚并抛出，由 UI 提示错误。
 * 不吞错——否则用户会以为列表已删除（与 F-08 同类问题）。
 */
export async function deleteWatchlist(api: LingWuApi, id: string): Promise<void> {
  const previousLists = watchlistState.lists;
  const previousActiveId = watchlistState.activeId;
  const lists = previousLists.filter((list) => list.id !== id);
  setWatchlistState({
    lists,
    activeId: previousActiveId === id ? lists[0]?.id : previousActiveId,
  });
  if (watchlistState.source !== "api") return;
  try {
    await api.request(`/api/watchlists/${encodeURIComponent(id)}`, undefined, "DELETE");
  } catch (error) {
    setWatchlistState({ lists: previousLists, activeId: previousActiveId });
    throw error;
  }
}

export function addSymbols(api: LingWuApi, id: string, symbols: SymbolMeta[]) {
  const list = watchlistState.lists.find((item) => item.id === id);
  if (!list) return;
  const additions = symbols.filter(
    (symbol) => !list.symbols.some((item) => item.symbol.code === symbol.code),
  );
  if (!additions.length) return;
  updateWatchlist(api, id, { symbols: [...list.symbols.map((item) => item.symbol), ...additions] });
  if (watchlistState.source === "api") {
    for (const symbol of additions) {
      void api
        .request(`/api/watchlists/${encodeURIComponent(id)}/symbols`, {
          code: symbol.code,
          name: symbol.name,
          ...(symbol.market === "ETF" || symbol.market === "FUND" ? {} : { market: symbol.market }),
        })
        .then(() => loadSummary(api, id))
        .catch(() => undefined);
    }
  }
}

export function removeSymbol(api: LingWuApi, id: string, code: string) {
  const list = watchlistState.lists.find((item) => item.id === id);
  if (!list) return;
  updateWatchlist(api, id, {
    symbols: list.symbols.filter((item) => item.symbol.code !== code).map((item) => item.symbol),
  });
  if (watchlistState.source === "api") {
    void api
      .request(
        `/api/watchlists/${encodeURIComponent(id)}/symbols/${encodeURIComponent(code)}`,
        undefined,
        "DELETE",
      )
      .catch(() => undefined);
  }
}

/* ------------------------------------------------------------------ *
 * 标的搜索
 * ------------------------------------------------------------------ */

function localSearch(query: string, limit = 6): SymbolMeta[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return CATALOG.filter(
    (item) => item.code.toLowerCase().includes(needle) || item.name.toLowerCase().includes(needle),
  ).slice(0, limit);
}

/** GET /api/symbols/search?q=；接口不可用时退回内置目录。 */
export async function searchSymbols(
  api: LingWuApi,
  query: string,
  limit = 6,
): Promise<SymbolMeta[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  try {
    const payload = await api.request<unknown>(
      `/api/symbols/search?q=${encodeURIComponent(trimmed)}&limit=${limit}`,
    );
    const matches = isRecord(payload) && Array.isArray(payload.matches) ? payload.matches : null;
    if (matches) {
      const parsed = matches.map(parseSymbolMatch).filter((item): item is SymbolMeta => !!item);
      if (parsed.length || watchlistState.source === "api") return parsed;
    }
  } catch {
    // 搜索接口未就绪：用内置目录兜底，保证离线也能添加标的。
  }
  return localSearch(trimmed, limit);
}

/* ------------------------------------------------------------------ *
 * store：市场简报
 * ------------------------------------------------------------------ */

interface BriefingState {
  status: "loading" | "ready" | "generating";
  briefing?: MarketBriefing;
  source: DataSource;
  error?: string;
}

let briefingState: BriefingState = { status: "loading", source: "api" };
const briefingListeners = new Set<() => void>();
let briefingLocale = "";
let briefingLoadedAt = 0;
let briefingRequest: Promise<void> | undefined;
const BRIEFING_TTL = 60 * 60 * 1000;

function setBriefingState(next: Partial<BriefingState>) {
  briefingState = { ...briefingState, ...next };
  for (const listener of briefingListeners) listener();
}

function subscribeBriefing(listener: () => void) {
  briefingListeners.add(listener);
  return () => briefingListeners.delete(listener);
}

export function useBriefingState() {
  return useSyncExternalStore(subscribeBriefing, () => briefingState);
}

/**
 * GET /api/briefings/latest → `{ briefing, is_today, today }`。
 * briefing 为 null 时是「尚未生成」的空态；请求失败（网络/服务异常）才回落 mock。
 */
export function loadBriefing(api: LingWuApi, locale: string, force = false): Promise<void> {
  if (!force && briefingState.status === "ready" && briefingLocale === locale) {
    if (Date.now() - briefingLoadedAt < BRIEFING_TTL) return Promise.resolve();
  }
  if (briefingRequest) return briefingRequest;
  const request = (async () => {
    try {
      const payload = await api.request<unknown>("/api/briefings/latest");
      const envelope = isRecord(payload) ? payload : undefined;
      const raw = envelope && "briefing" in envelope ? envelope.briefing : payload;
      briefingLocale = locale;
      briefingLoadedAt = Date.now();
      if (raw === null || raw === undefined) {
        setBriefingState({
          status: "ready",
          briefing: undefined,
          source: "api",
          error: undefined,
        });
        return;
      }
      const parsed = parseBriefing(raw);
      if (!parsed) throw new Error("Unexpected briefing payload");
      if (envelope && typeof envelope.is_today === "boolean") parsed.isToday = envelope.is_today;
      setBriefingState({ status: "ready", briefing: parsed, source: "api", error: undefined });
    } catch (error) {
      briefingLocale = locale;
      briefingLoadedAt = Date.now();
      setBriefingState({
        status: "ready",
        briefing: mockBriefing(locale),
        source: "mock",
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      briefingRequest = undefined;
    }
  })();
  briefingRequest = request;
  return request;
}

/** POST /api/briefings/generate：生成当天简报（已存在则直接返回，force 才重建）。 */
export async function generateBriefing(
  api: LingWuApi,
  locale: string,
  options?: { force?: boolean },
): Promise<void> {
  setBriefingState({ status: "generating", error: undefined });
  try {
    const payload = await api.request<unknown>("/api/briefings/generate", {
      force: !!options?.force,
    });
    const parsed = parseBriefing(payload);
    if (!parsed) throw new Error("Unexpected briefing payload");
    parsed.isToday = payload && isRecord(payload) ? true : parsed.isToday;
    briefingLocale = locale;
    briefingLoadedAt = Date.now();
    setBriefingState({ status: "ready", briefing: parsed, source: "api", error: undefined });
  } catch (error) {
    setBriefingState({
      status: "ready",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/* ------------------------------------------------------------------ *
 * 宽容解析：后端字段 snake_case / camelCase 均可
 * ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function marketOf(value: unknown, code: string): MarketKind {
  if (value === "US" || value === "CN" || value === "HK" || value === "FUND") return value;
  const known = catalogEntry(code);
  return known?.market ?? guessMarket(code);
}

function parseSymbolMatch(value: unknown): SymbolMeta | undefined {
  if (!isRecord(value)) return undefined;
  const code = str(value.symbol) ?? str(value.code);
  if (!code) return undefined;
  const known = catalogEntry(code);
  const type = (str(value.type) ?? "").toUpperCase();
  const market: MarketKind =
    type === "ETF" || known?.market === "ETF"
      ? "ETF"
      : type === "FUND" || known?.market === "FUND"
        ? "FUND"
        : marketOf(value.market, code);
  return {
    code: normalizeCode(code),
    name: str(value.name) ?? str(value.longname) ?? known?.name ?? code,
    market,
  };
}

export function parseWatchlists(payload: unknown): Watchlist[] | undefined {
  const raw = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.watchlists)
      ? payload.watchlists
      : undefined;
  if (!raw) return undefined;
  const lists: Watchlist[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) return;
    const symbolsRaw = Array.isArray(item.symbols) ? item.symbols : [];
    const symbols: WatchlistSymbol[] = [];
    for (const entry of symbolsRaw) {
      const code =
        typeof entry === "string" ? entry : isRecord(entry) ? str(entry.code) : undefined;
      if (!code) continue;
      const normalized = normalizeCode(code);
      // 异动只来自真实 summary（movers），不沿用 mock 种子。
      symbols.push({ symbol: metaFor(normalized), alerts: [] });
    }
    lists.push({
      id: str(item.id) ?? `remote-${index}`,
      name: str(item.name) ?? `Watchlist ${index + 1}`,
      symbols,
      updatedAt: str(item.updated_at) ?? str(item.updatedAt) ?? new Date().toISOString(),
    });
  });
  return lists;
}

export interface SummaryQuote {
  symbol: string;
  name?: string;
  market: MarketKind;
  quote?: Quote;
  unavailable: boolean;
  changePercent?: number;
}

export interface Summary {
  quotes: SummaryQuote[];
  generatedAt: string;
}

export function parseSummary(payload: unknown): Summary | undefined {
  if (!isRecord(payload) || !Array.isArray(payload.quotes)) return undefined;
  const quotes: SummaryQuote[] = payload.quotes.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const symbol = str(entry.symbol);
    if (!symbol) return [];
    const price = num(entry.price);
    const code = normalizeCode(symbol);
    return [
      {
        symbol: code,
        name: str(entry.name),
        market: marketOf(entry.market, code),
        quote:
          price === undefined
            ? undefined
            : {
                price,
                change: num(entry.change),
                changePercent: num(entry.changePercent),
                currency: str(entry.currency),
                asOf: str(entry.asOf) ?? str(entry.as_of),
                pricing: parseQuotePricing(entry.pricing),
                stale: entry.stale === true,
                peTTM: num(entry.peTTM),
                pb: num(entry.pb),
                marketCap: num(entry.marketCap),
              },
        unavailable: !!str(entry.error) || price === undefined,
        changePercent: num(entry.changePercent),
      },
    ];
  });
  return {
    quotes,
    generatedAt: str(payload.generated_at) ?? str(payload.generatedAt) ?? new Date().toISOString(),
  };
}

export function mergeSummary(list: Watchlist, summary: Summary): Watchlist {
  const byCode = new Map(summary.quotes.map((quote) => [quote.symbol, quote]));
  return {
    ...list,
    updatedAt: summary.generatedAt,
    symbols: list.symbols.map((item) => {
      const remote = byCode.get(item.symbol.code);
      if (!remote) return item;
      const symbol: SymbolMeta = {
        code: item.symbol.code,
        name: remote.name ?? item.symbol.name,
        // ETF / 基金是前端的分组维度，后端只返回 US/CN/HK：保留本地判定。
        market:
          item.symbol.market === "ETF" || item.symbol.market === "FUND"
            ? item.symbol.market
            : remote.market,
      };
      const alerts =
        remote.changePercent !== undefined && Math.abs(remote.changePercent) >= 2
          ? [{ kind: "change_threshold" as const, threshold: remote.changePercent }]
          : [];
      return { symbol, quote: remote.quote, alerts, unavailable: remote.unavailable };
    }),
  };
}

const BRIEFING_GROUPS: readonly BriefingIndexGroup[] = ["cn", "hk", "global", "risk", "commodity"];

/** 代码 → 分组推断；后端未标注 group 时使用（例如旧数据或本地 mock）。 */
export function inferIndexGroup(symbol: string): BriefingIndexGroup {
  const upper = symbol.toUpperCase();
  if (/\.(SS|SZ|SH|BJ|SI)$/.test(upper)) return "cn";
  if (upper.endsWith(".HK")) return "hk";
  if (upper === "^VIX" || upper === "^TNX" || upper.startsWith("DX-")) return "risk";
  if (upper.endsWith("=F")) return "commodity";
  return "global";
}

function parseIndexRows(value: unknown): IndexQuote[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const price = num(entry.value) ?? num(entry.price);
    const symbol = str(entry.symbol);
    const name = str(entry.name) ?? symbol;
    if (price === undefined || !name) return [];
    const rawGroup = str(entry.group);
    const group =
      rawGroup && (BRIEFING_GROUPS as readonly string[]).includes(rawGroup)
        ? (rawGroup as BriefingIndexGroup)
        : symbol
          ? inferIndexGroup(symbol)
          : undefined;
    return [
      {
        name,
        value: price,
        changePercent: num(entry.changePercent) ?? 0,
        ...(symbol ? { symbol } : {}),
        ...(group ? { group } : {}),
      },
    ];
  });
}

function parseUpdateRows(value: unknown): BriefingSymbolUpdate[] {
  const rows: BriefingSymbolUpdate[] = [];
  if (Array.isArray(value)) {
    // 兼容旧形态 / mock：数组元素自带 code。
    for (const entry of value) {
      if (!isRecord(entry) || typeof entry.price !== "number") continue;
      const code = str(entry.code);
      if (!code) continue;
      const changePercent = num(entry.changePercent) ?? 0;
      rows.push({
        code: normalizeCode(code),
        name: str(entry.name) ?? code,
        price: entry.price,
        changePercent,
        alert:
          entry.alert === "price_break" ||
          entry.alert === "change_threshold" ||
          entry.alert === "volume_spike" ||
          entry.alert === "news"
            ? entry.alert
            : undefined,
      });
    }
    return rows;
  }
  // B3 契约：Record<code, quote>；|涨跌幅| ≥ 2% 视为异动。
  if (isRecord(value)) {
    for (const [code, entry] of Object.entries(value)) {
      if (!isRecord(entry) || typeof entry.price !== "number") continue;
      const changePercent = num(entry.changePercent) ?? 0;
      rows.push({
        code: normalizeCode(code),
        name: str(entry.name) ?? code,
        price: entry.price,
        changePercent,
        alert: Math.abs(changePercent) >= 2 ? "change_threshold" : undefined,
      });
    }
  }
  return rows.sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));
}

/**
 * 解析事件日历条目（WK-04）：兼容底座条目（`symbolCode`/`kind`/`date`/`status`，
 * 无 `title`）与旧的展示行（`time`/`title`）。空行或既无 `title` 又无 `kind`/`date` 的丢弃。
 */
export function parseBriefingEvents(value: unknown): BriefingEvent[] {
  if (!Array.isArray(value)) return [];
  const rows: BriefingEvent[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const title = str(entry.title);
    const kind = entry.kind;
    const date = str(entry.date);
    if (!title && !isBriefingEventKind(kind) && !date) continue;
    const symbol = str(entry.symbolCode) ?? str(entry.symbol) ?? str(entry.code);
    rows.push({
      time: str(entry.time) ?? date ?? "",
      title: title ?? "",
      ...(isBriefingEventKind(kind) ? { kind } : {}),
      ...(date ? { date } : {}),
      ...(symbol ? { symbol: normalizeCode(symbol) } : {}),
      ...(isBriefingEventStatus(entry.status) ? { status: entry.status } : {}),
    });
  }
  return rows;
}

export function parseBriefing(payload: unknown): MarketBriefing | undefined {
  if (!isRecord(payload)) return undefined;
  const record = isRecord(payload.briefing) ? payload.briefing : payload;
  const summary = record.summary;
  if (!Array.isArray(summary) || !summary.length) return undefined;
  const marketData = record.marketData ?? record.market_data;
  // B3 契约：market_data = { indexes: [...] }；旧形态/mock 直接是数组。
  const indexes = Array.isArray(marketData)
    ? marketData
    : isRecord(marketData)
      ? marketData.indexes
      : undefined;
  const symbolUpdates = record.symbolUpdates ?? record.symbol_updates;
  const date = str(record.date) ?? todayISO();
  const unavailable = Array.isArray(record.unavailable)
    ? record.unavailable.filter((item): item is string => typeof item === "string")
    : [];
  const dataStatusRaw = str(record.data_status) ?? str(record.dataStatus);
  const dataStatus =
    dataStatusRaw === "partial" || dataStatusRaw === "complete"
      ? dataStatusRaw
      : unavailable.length
        ? "partial"
        : undefined;
  const eventsStatusRaw = str(record.events_status) ?? str(record.eventsStatus);
  return {
    id: str(record.id) ?? `briefing-${date}`,
    date,
    isToday: date === todayISO(),
    summary: summary.filter((line): line is string => typeof line === "string"),
    marketData: parseIndexRows(indexes),
    symbolUpdates: parseUpdateRows(symbolUpdates),
    events: parseBriefingEvents(record.events),
    eventsStatus:
      eventsStatusRaw === "not_implemented" || eventsStatusRaw === "available"
        ? eventsStatusRaw
        : undefined,
    eventsNote: str(record.events_note) ?? str(record.eventsNote),
    dataStatus,
    unavailable,
    generatedAt: str(record.generated_at) ?? str(record.generatedAt) ?? new Date().toISOString(),
  };
}
