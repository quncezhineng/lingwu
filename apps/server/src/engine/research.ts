import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ResearchReport } from "../../../../packages/domain/src/agent.ts";
import {
  FinanceDbClient,
  financeDbConfig,
} from "../../../../packages/integrations/src/finance-db.ts";
import {
  type DividendRecord,
  type FinancialHistoryPoint,
  type FinancialStatementPoint,
  type GovernanceEvent,
  type Market,
  MarketDataError,
  type MarketDataService,
  normalizeYahooSymbol,
  type Quote,
  type ValuationPoint,
} from "../../../../packages/integrations/src/market-data.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
import type { SearchService } from "../search.ts";
import {
  analyzeBusinessModel,
  analyzeDecision,
  analyzeFinancialQuality,
  analyzeGovernance,
  analyzeGrowth,
  analyzeMarketSentiment,
  analyzeMoat,
  analyzeNormalizedGrowth,
  analyzeRiskItems,
  analyzeSafetyMargin,
  buildMonitorPlan,
  estimateIntrinsicValue,
  extractFinancialRecords,
  relativeValuation,
} from "./research-analysis.ts";

const REPORT_KIND = "research_reports";

export const researchSymbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[A-Za-z0-9^=.-]+$/, "Invalid symbol");

/** Small P0 peer map; unknown symbols simply return an empty comparison. */
const PEER_GROUPS: Record<string, string[]> = {
  AAPL: ["MSFT", "GOOGL", "AMZN", "META"],
  MSFT: ["AAPL", "GOOGL", "AMZN"],
  GOOGL: ["META", "MSFT", "AMZN"],
  AMZN: ["MSFT", "GOOGL", "AAPL"],
  META: ["GOOGL", "SNAP", "PINS"],
  TSLA: ["GM", "F", "RIVN"],
  NVDA: ["AMD", "INTC", "AVGO"],
  "600519.SS": ["000858.SZ", "000568.SZ", "600809.SS"],
  "000858.SZ": ["600519.SS", "000568.SZ", "600809.SS"],
  "300750.SZ": ["002594.SZ", "601127.SS", "600104.SS"],
};

export interface ResearchNewsItem {
  title: string;
  url: string;
  excerpt?: string;
  publishedAt?: string;
}

export interface PeerQuote {
  symbol: string;
  name?: string;
  price?: number;
  changePercent?: number;
  error?: string;
}

export interface ResearchDeps {
  db: Store;
  market: MarketDataService;
  search?: Pick<SearchService, "search">;
  /** Null skips the finance database. Undefined uses FINANCEDB_API_BASE / FINANCEDB_API_KEY. */
  financeDb?: FinanceDbClient | null;
  now?: () => Date;
}

export type ResearchProgress = (step: string, detail?: string) => Promise<void>;

function resolveProfile(
  deps: ResearchDeps,
  symbol: string,
): Promise<{ name?: string; sector?: string }> {
  return deps.market
    .searchSymbols(symbol, 10)
    .then((matches) => {
      const exact = matches.find((match) => match.symbol.toUpperCase() === symbol.toUpperCase());
      return { name: exact?.name, sector: exact?.sector };
    })
    .catch(() => ({}));
}

function researchFinance(deps: ResearchDeps): FinanceDbClient | null {
  if (deps.financeDb === null) return null;
  if (deps.financeDb) return deps.financeDb;
  const config = financeDbConfig();
  return config.apiKey ? new FinanceDbClient({ ...config, now: deps.now }) : null;
}

async function collectNews(
  deps: ResearchDeps,
  owner: string,
  symbol: string,
  name?: string,
): Promise<{ news: ResearchNewsItem[]; note?: string }> {
  const finance = researchFinance(deps);
  if (finance) {
    try {
      const hit = await finance.queryTopic("news", symbol, deps.now?.() ?? new Date());
      if (hit.source === "financedb") {
        const news = hit.datasets
          .flatMap((dataset) => dataset.rows)
          .map((row) => {
            const url = typeof row.url === "string" ? row.url : "";
            const title = typeof row.title === "string" && row.title ? row.title : "公告";
            const published =
              typeof row.rec_time === "string"
                ? row.rec_time
                : typeof row.ann_date === "string"
                  ? row.ann_date
                  : undefined;
            if (!url) return null;
            return {
              title,
              url,
              ...(published ? { publishedAt: published } : {}),
            };
          })
          .filter((item): item is ResearchNewsItem => item !== null);
        if (news.length > 0) return { news };
      }
    } catch {
      // A finance-database failure falls through to public web search.
    }
  }
  if (!deps.search) return { news: [], note: "新闻检索未配置（缺少搜索服务）。" };
  try {
    const result = await deps.search.search(owner, `research:${symbol}`, {
      objective: `Collect recent news about ${name ?? symbol} (${symbol}) for an investment research report.`,
      search_queries: [`${name ?? symbol} 最新新闻`, `${symbol} 财报 业绩 公告`],
    });
    const news = result.results.slice(0, 5).map((item) => ({
      title: item.title ?? item.url,
      url: item.url,
      ...(item.excerpts[0] ? { excerpt: item.excerpts[0].slice(0, 400) } : {}),
      ...(item.publish_date ? { publishedAt: item.publish_date } : {}),
    }));
    return {
      news,
      ...(news.length === 0 ? { note: "新闻检索未返回结果。" } : {}),
    };
  } catch (error) {
    return {
      news: [],
      note: `新闻检索失败：${error instanceof Error ? error.message.slice(0, 200) : "未知错误"}`,
    };
  }
}

async function collectPeers(
  deps: ResearchDeps,
  symbol: string,
): Promise<{ peers: PeerQuote[]; note?: string }> {
  const peers = PEER_GROUPS[symbol.toUpperCase()] ?? [];
  if (peers.length === 0) return { peers: [], note: "P0 尚未配置该标的的同业对比组。" };
  const settled = await Promise.allSettled(
    peers.map(async (peer) => ({ symbol: peer, quote: await deps.market.getQuote(peer) })),
  );
  return {
    peers: settled.map((result, i) => {
      const peer = peers[i] ?? "";
      if (result.status === "fulfilled")
        return {
          symbol: peer,
          name: result.value.quote.name,
          price: result.value.quote.price,
          changePercent: result.value.quote.changePercent,
        };
      return {
        symbol: peer,
        error: result.reason instanceof MarketDataError ? result.reason.kind : "provider_error",
      };
    }),
  };
}

/** Heuristic price band from the 52-week range; explicitly not a DCF. */
function estimateValuation(quote: Quote): Record<string, unknown> {
  const low = quote.fiftyTwoWeekLow;
  const high = quote.fiftyTwoWeekHigh;
  if (typeof low === "number" && typeof high === "number" && low > 0 && high >= low) {
    return {
      method: "range_heuristic",
      current: quote.price,
      low,
      mid: Number(((low + high) / 2).toFixed(2)),
      high,
      assumptions: [
        "区间取自 52 周最低/最高价，未使用 DCF 或可比公司倍数。",
        `当前价位于区间的 ${(((quote.price - low) / (high - low)) * 100).toFixed(1)}%。`,
      ],
      caveat: "启发式估值区间，仅供研究参考，不构成投资建议。",
    };
  }
  const lowBand = Number((quote.price * 0.9).toFixed(2));
  const highBand = Number((quote.price * 1.1).toFixed(2));
  return {
    method: "price_band_heuristic",
    current: quote.price,
    low: lowBand,
    mid: quote.price,
    high: highBand,
    assumptions: ["缺少 52 周区间，使用当前价 ±10% 作为占位区间。"],
    caveat: "占位估值区间，数据补齐后需重新计算；不构成投资建议。",
  };
}

function companyOverview(input: {
  symbol: string;
  name?: string;
  sector?: string;
  quote: Quote;
}): string {
  const { symbol, name, sector, quote } = input;
  const direction = quote.change >= 0 ? "上涨" : "下跌";
  return [
    `${name ?? symbol}（${symbol}）在 ${quote.market === "CN" ? "A 股" : quote.market === "HK" ? "港股" : "美股"}市场交易${sector ? `，属于 ${sector} 行业` : ""}。`,
    `最新价 ${quote.price}${quote.currency ? ` ${quote.currency}` : ""}，较前收${direction} ${Math.abs(quote.changePercent).toFixed(2)}%。`,
    quote.dayHigh !== undefined && quote.dayLow !== undefined
      ? `日内区间 ${quote.dayLow}–${quote.dayHigh}，成交量 ${quote.volume ?? "未知"}。`
      : "日内高低点与成交量数据暂不可用。",
  ].join("");
}

/**
 * 上游板块名（Yahoo 英文）→ 本地化行业画像。
 *
 * 命中后用于把「行业特性」写进风险提示：`driver` 是该行业景气的主要驱动变量。
 * 未命中时回退到原始板块名或通用「所处行业」，保证任何标的都有可读的行业表述。
 */
const SECTOR_PROFILES: ReadonlyArray<{ match: RegExp; label: string; driver: string }> = [
  {
    match: /technolog|communication services|semiconductor|software/i,
    label: "科技与通信",
    driver: "终端需求、产品迭代速度与研发投入的回报",
  },
  { match: /financial/i, label: "金融", driver: "利率水平、信用成本与资产质量" },
  { match: /healthcare/i, label: "医药生物", driver: "研发管线进展、集采与医保支付政策" },
  { match: /consumer/i, label: "消费", driver: "居民消费意愿、渠道库存与价格竞争" },
  { match: /energy/i, label: "能源", driver: "油气价格、产能投放与炼化价差" },
  { match: /industrial/i, label: "工业制造", driver: "资本开支周期、订单能见度与原材料成本" },
  {
    match: /basic materials|materials/i,
    label: "基础材料",
    driver: "大宗商品价格、开工率与库存周期",
  },
  { match: /real estate/i, label: "房地产", driver: "销售去化、融资环境与土地储备质量" },
  { match: /utilities/i, label: "公用事业", driver: "价格机制、燃料成本与产能利用率" },
];

const MARKET_LABELS: Record<Market, string> = { US: "美股", CN: "A 股", HK: "港股" };

/** 需求侧市场环境：同一行业在不同市场的景气驱动与敏感度不同。 */
const MARKET_DEMAND_ENV: Record<Market, string> = {
  CN: "国内需求处在宏观与产业政策交替影响的阶段，行业景气对内需与政策节奏较为敏感",
  HK: "行业景气同时受海外需求与离岸资金面影响，估值对流动性变化较敏感",
  US: "行业景气受海外需求与利率路径影响，终端消费与补库存节奏是主要变量",
};

/** 交易侧市场环境：交易制度差异直接决定风险如何兑现到价格与成交上（不含市场名，避免与前缀重复）。 */
const MARKET_TRADING_ENV: Record<Market, string> = {
  CN: "实行 T+1 与 10%/20% 涨跌停制度，个股流动性分化明显，利空可能被涨跌停放大或延迟释放",
  HK: "无涨跌停限制、允许卖空，以港元计价并受汇率与南向资金影响，单日波动可能偏大",
  US: "盘前盘后与隔夜跳空并存，非美元投资者还承担汇率折算风险，报价与前一交易日可能明显脱节",
};

/**
 * 研报「风险提示」生成器。
 *
 * 每条风险按证券研究报告惯例拆成四要素：**风险来源 / 影响机制 / 当前市场环境 / 量化影响范围**，
 * 并结合标的所属行业（`sector`）与上市市场（`quote.market`）给出针对性表述。
 *
 * 量化锚点只使用报告已经取到的真实数据（52 周高低区间、当前价、缺失财务字段数），
 * 与估值模块同为「启发式」口径——不引入无依据的精确数字，缺口径处显式标注为启发式估计。
 */
function buildRisks(input: {
  quote: Quote;
  sector?: string;
  unavailable: string[];
  newsNote?: string;
  peerNote?: string;
}): string[] {
  const { quote, sector, unavailable, newsNote, peerNote } = input;
  const marketLabel = MARKET_LABELS[quote.market];
  const profile = sector ? SECTOR_PROFILES.find((item) => item.match.test(sector)) : undefined;
  const industry = profile?.label ?? sector ?? "所处行业";
  const driver = profile?.driver ?? "供需与价格周期";

  const low = quote.fiftyTwoWeekLow;
  const high = quote.fiftyTwoWeekHigh;
  const hasRange = typeof low === "number" && typeof high === "number" && low > 0 && high >= low;
  // 缺少 52 周区间时退化为估值模块同款占位口径（当前价 ±10%）。
  const amplitude = hasRange ? ((high - low) / low) * 100 : 20;
  const upSpace = hasRange ? ((high - quote.price) / quote.price) * 100 : 10;
  const downSpace = hasRange ? ((quote.price - low) / quote.price) * 100 : 10;
  const bandText = hasRange
    ? `近 52 周价格区间为 ${low}–${high}（振幅约 ${amplitude.toFixed(0)}%）`
    : "缺少 52 周区间，暂以当前价 ±10% 作为占位口径";
  const coverageText =
    unavailable.length > 0
      ? `当前报告仍有 ${unavailable.length} 项财务字段未取到，估值区间为启发式结果`
      : "关键财务字段已取齐，但估值区间仍为启发式结果、未经模型校验";

  const risks = [
    // ① 行业景气与需求周期风险：从行业特性出发，量化到收入/利润增速的敏感度。
    `行业景气与需求周期风险：风险来源为${industry}景气周期波动，核心驱动变量包括${driver}；影响机制是终端需求或产品价格变动直接传导至营业收入与毛利率，并经经营杠杆放大至净利润与估值中枢；当前 ${marketLabel}市场环境下，${MARKET_DEMAND_ENV[quote.market]}；量化影响方面，${bandText}，若行业景气回落一档，预计营业收入与净利润同比增速下修约 ${(amplitude / 4).toFixed(0)}–${(amplitude / 2).toFixed(0)} 个百分点（启发式估计，需以定期报告验证）。`,
    // ② 盈利质量与估值方法风险：缺口径下估值锚不牢，抑制盈利与估值弹性。
    `盈利质量与估值方法风险：风险来源为财务信息披露节奏与本报告采用的启发式估值口径；影响机制是缺口的财务字段使可比口径与盈利预测无法闭环，估值锚仅取自价格区间而未经 DCF 或可比公司倍数校验，一旦盈利下修，估值中枢会同步偏移；${coverageText}；量化影响方面，估值区间相对当前价 ${quote.price} 的上行空间约 ${upSpace.toFixed(1)}%、下行空间约 ${downSpace.toFixed(1)}%，若利润下修 10%，该口径估值中枢约同比例下移。本报告由自动流程生成，不构成投资建议。`,
    // ③ 市场流动性与数据时效风险：交易制度 + 行情延迟共同决定风险如何兑现到成交价。
    `市场流动性与数据时效风险：风险来源为${marketLabel}市场的交易制度与行情数据时效；影响机制是涨跌停安排、汇率折算与流动性差异会放大或延迟价格调整，而本报告行情为延迟数据（约 15 分钟），盘中波动可能使实际成交价偏离报告口径；当前 ${marketLabel}市场${MARKET_TRADING_ENV[quote.market]}；量化影响方面，极端波动日盘中报价相对报告价偏离可达约 ±${(amplitude / 8).toFixed(0)}%，且延迟行情不反映报告生成后的新增消息。`,
  ];
  if (newsNote) risks.push(newsNote);
  if (peerNote) risks.push(peerNote);
  if (quote.stale) risks.push("本次行情来自过期缓存，数据可能不是最新。");
  return risks;
}

/**
 * Build a structured research report from quotes, search results and heuristic valuation.
 * Each data source degrades independently: one failure never blocks the whole report.
 */
export async function generateResearchReport(
  owner: string,
  rawSymbol: string,
  deps: ResearchDeps,
  progress: ResearchProgress = async () => {},
): Promise<ResearchReport> {
  const symbol = normalizeYahooSymbol(researchSymbolSchema.parse(rawSymbol));
  const now = deps.now?.() ?? new Date();

  await progress("get_quote", `Loading the latest quote for ${symbol}`);
  let quote: Quote;
  try {
    quote = await deps.market.getQuote(symbol);
  } catch (error) {
    throw new AppError(
      `Unable to load a quote for ${symbol}: ${error instanceof MarketDataError ? error.kind : "provider error"}`,
      502,
    );
  }
  const profile = await resolveProfile(deps, symbol);

  await progress("search_news", `Loading recent news for ${profile.name ?? symbol}`);
  const { news, note: newsNote } = await collectNews(deps, owner, symbol, profile.name);

  await progress("get_financials", "Deriving available financial fields");
  const finance = researchFinance(deps);
  let statements:
    | {
        source: "financedb";
        asOf: string;
        datasets: { dataset: string; rows: Record<string, unknown>[] }[];
      }
    | undefined;
  if (finance) {
    try {
      const hit = await finance.queryTopic("financials", symbol, now);
      if (hit.source === "financedb")
        statements = { source: "financedb", asOf: hit.asOf, datasets: hit.datasets };
    } catch {
      statements = undefined;
    }
  }
  const incomeRow = statements?.datasets.find((item) => item.dataset === "income")?.rows[0];
  const unavailable = [
    quote.dayHigh === undefined ? "dayHigh" : null,
    quote.dayLow === undefined ? "dayLow" : null,
    quote.volume === undefined ? "volume" : null,
    "marketCap",
    "peRatio",
    incomeRow?.revenue == null ? "revenue" : null,
    incomeRow?.n_income == null ? "netIncome" : null,
  ].filter((field): field is string => field !== null);
  const financials: Record<string, unknown> = {
    price: quote.price,
    previousClose: quote.previousClose,
    change: quote.change,
    changePercent: quote.changePercent,
    dayHigh: quote.dayHigh ?? null,
    dayLow: quote.dayLow ?? null,
    volume: quote.volume ?? null,
    fiftyTwoWeekHigh: quote.fiftyTwoWeekHigh ?? null,
    fiftyTwoWeekLow: quote.fiftyTwoWeekLow ?? null,
    currency: quote.currency ?? null,
    asOf: quote.asOf,
    source: quote.source,
    pricing: quote.pricing ?? null,
    upstreamSource: quote.upstreamSource ?? null,
    ...(incomeRow?.revenue != null ? { revenue: incomeRow.revenue } : {}),
    ...(incomeRow?.n_income != null ? { netIncome: incomeRow.n_income } : {}),
    ...(statements ? { statements } : {}),
    unavailable,
  };

  await progress("compare_peers", "Comparing peers");
  const { peers, note: peerNote } = await collectPeers(deps, symbol);

  await progress("estimate_valuation", "Estimating a valuation range");
  const valuation = estimateValuation(quote);

  // —— 扩展数据源（AkShare 历史估值/分红/10年财务/治理），点亮 M4 完整估值 + M7 情绪分位 + M3 正常化增速 + M6 治理 ——
  // 仅 A 股能取到，其他市场或源缺失时返回空，分析模块自动降级。
  let valuationHistory: ValuationPoint[] = [];
  let dividends: DividendRecord[] = [];
  let financialHistory: FinancialHistoryPoint[] = [];
  let governanceEvents: GovernanceEvent[] = [];
  let akFinancialStatements: FinancialStatementPoint[] = [];
  if (symbol.endsWith(".SS") || symbol.endsWith(".SZ") || symbol.endsWith(".SH")) {
    const [vh, dv, fh, gv, fs] = await Promise.all([
      deps.market.getValuationHistory(symbol).catch(() => []),
      deps.market.getDividends(symbol).catch(() => []),
      deps.market.getFinancialHistory(symbol).catch(() => []),
      deps.market.getGovernanceEvents(symbol).catch(() => []),
      deps.market.getFinancialStatements(symbol).catch(() => []),
    ]);
    valuationHistory = vh;
    dividends = dv;
    financialHistory = fh;
    governanceEvents = gv;
    akFinancialStatements = fs;
  }

  // —— 移植 EconSwarm 规则层分析（M2/M3/M4/M6/M7/M8/M9），全部可选、降级不阻断 ——
  // 财务记录优先取 AkShare 完整历史（A 股，覆盖更长历史且含总量字段），缺失时退回 finance-db。
  const records = extractFinancialRecords(statements, akFinancialStatements);
  const quality = records.length > 0 ? analyzeFinancialQuality(records) : null;
  const growth = records.length > 0 ? analyzeGrowth(records) : null;
  const normalizedGrowth = analyzeNormalizedGrowth(financialHistory);
  const governance = analyzeGovernance(governanceEvents);

  // —— M1 商业模式认知：生意类型分类 + 能力圈（用公司名 + 行业 + 财务启发式）——
  const businessModel = analyzeBusinessModel({
    name: profile.name,
    sector: profile.sector,
    roe: quality?.roe_latest ?? null,
    gross_margin: quality?.gross_margin ?? null,
    debt_to_assets: quality?.debt_to_assets ?? null,
  });

  // —— M5 护城河：财务代理评级（相对行业基准），消费 10 年 ROE 序列（最新在前）——
  const roeHistory = records
    .map((r) => r.roe)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    .reverse();
  const moat = analyzeMoat({
    businessType: businessModel.business_type,
    roe: quality?.roe_latest ?? null,
    gross_margin: quality?.gross_margin ?? null,
    net_margin: quality?.net_margin ?? null,
    debt_to_assets: quality?.debt_to_assets ?? null,
    roeHistory,
  });

  const relVal = relativeValuation(quote, records);
  const marketSentiment = analyzeMarketSentiment(quote, valuationHistory);
  const intrinsicValue = estimateIntrinsicValue({
    records,
    valuationHistory,
    dividends,
  });
  const valuationLow = typeof valuation.low === "number" ? valuation.low : null;
  const valuationHigh = typeof valuation.high === "number" ? valuation.high : null;
  const valuationMid = typeof valuation.mid === "number" ? valuation.mid : null;
  // 若已有内在价值估算，优先用它作为安全边际的估值区间锚。
  const safetyValuation =
    intrinsicValue.fair_value ??
    (valuationLow !== null && valuationMid !== null && valuationHigh !== null
      ? { low: valuationLow, mid: valuationMid, high: valuationHigh }
      : null);
  const safetyMargin = analyzeSafetyMargin(quote, safetyValuation);
  const riskItems = analyzeRiskItems(quality, growth);

  // 高估情绪 + 相对估值偏高 → 追加风险提示
  if (marketSentiment.state === "overvalued")
    riskItems.push({
      source: "M7 市场情绪",
      severity: "medium",
      title: "估值处于历史高位",
      detail: marketSentiment.note,
      veto: false,
    });

  // 治理风险信号 → 追加到风险清单
  for (const sig of governance.signals) {
    riskItems.push({
      source: "M6 治理",
      severity: governance.level === "high" ? "high" : "medium",
      title: sig,
      detail: governance.summary,
      veto: false,
    });
  }

  // 护城河侵蚀信号 → 追加到风险清单（喂 M9）
  for (const sig of moat.erosion_signals) {
    riskItems.push({
      source: "M5 护城河",
      severity: "medium",
      title: sig,
      detail: moat.summary,
      veto: false,
    });
  }

  // —— M10 决策：汇聚各模块产出 → 五维评分 + 结论 + 仓位建议 ——
  const decision = analyzeDecision({
    quality,
    growth,
    safetyMargin,
    marketSentiment,
    governance,
    riskItems,
  });

  // —— M11 监控：从各模块产出生成持有期监控规则 ——
  const monitor = buildMonitorPlan({
    quality,
    growth,
    safetyMargin,
    marketSentiment,
    riskItems,
    decision,
  });

  const risks = buildRisks({
    quote,
    sector: profile.sector,
    unavailable,
    newsNote,
    peerNote,
  });
  if (!profile.name) risks.push("公司资料未完整解析，标题为代码兜底。");
  if (relVal.relative_position === "expensive")
    risks.push("相对估值偏高（PE 处于较高水平），估值回归风险需关注。");

  const report: ResearchReport = {
    id: randomUUID(),
    user_id: owner,
    symbol_code: symbol,
    title: `${profile.name ?? symbol} 深度研究`,
    sections: {
      company_overview: companyOverview({ symbol, ...profile, quote }),
      financials,
      business_model: businessModel,
      financial_quality: quality,
      moat,
      growth,
      normalized_growth: normalizedGrowth,
      governance,
      news,
      peer_comparison: peers,
      valuation: { ...valuation, relative: relVal },
      intrinsic_value: intrinsicValue,
      market_sentiment: marketSentiment,
      safety_margin: safetyMargin,
      decision,
      monitor,
      risks,
      risk_items: riskItems,
    },
    generated_at: now.toISOString(),
  };
  await deps.db.put(owner, REPORT_KIND, report);
  return report;
}

function sortReports(reports: ResearchReport[]): ResearchReport[] {
  return [...reports].sort((a, b) => b.generated_at.localeCompare(a.generated_at));
}

export async function listResearchReports(
  db: Store,
  owner: string,
  symbol: string,
  limit = 10,
): Promise<ResearchReport[]> {
  const normalized = normalizeYahooSymbol(researchSymbolSchema.parse(symbol));
  const reports = await db.listByField<ResearchReport>(
    owner,
    REPORT_KIND,
    "symbol_code",
    normalized,
  );
  return sortReports(reports).slice(0, limit);
}

export async function findLatestResearchReport(
  db: Store,
  owner: string,
  symbol: string,
): Promise<ResearchReport | null> {
  const reports = await listResearchReports(db, owner, symbol, 1);
  return reports[0] ?? null;
}
