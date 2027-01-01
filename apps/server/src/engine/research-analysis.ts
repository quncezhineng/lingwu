/**
 * 深度研究分析引擎（移植自 EconSwarm M2/M3/M4/M8/M9 的规则层）。
 *
 * 设计约束（与 EconSwarm 的差异，务必理解）：
 * - LingWu 的财务数据源（finance-db）只提供最近约 4 期的少数字段：
 *   revenue / n_income / basic_eps / roe / grossprofit_margin / netprofit_margin /
 *   debt_to_assets / total_assets / total_liab / total_hldr_eqy / n_cashflow_act。
 * - 因此这里只移植**不依赖 10 年历史 / 分红 / BVPS / 日线中位数**的规则分析：
 *   M2 财务质量、M3 成长性、M8 安全边际、M9 风险与否决，以及 M4 的「相对估值」子集。
 * - 纯规则、零 LLM 依赖，任何数据缺失都降级为 null / 保守值，绝不阻断报告主流程。
 * - 所有数值口径与结论均为启发式，不构成投资建议。
 */
import type {
  DividendRecord,
  FinancialHistoryPoint,
  FinancialStatementPoint,
  GovernanceEvent,
  Quote,
  ValuationPoint,
} from "../../../../packages/integrations/src/market-data.ts";

// ─────────────────────────────────────────────────────────────
// 类型
// ─────────────────────────────────────────────────────────────

export interface FinancialStatements {
  source: "financedb";
  asOf: string;
  datasets: { dataset: string; rows: Record<string, unknown>[] }[];
}

interface FinancialRecord {
  end_date?: string;
  revenue?: number;
  n_income?: number;
  basic_eps?: number;
  roe?: number;
  grossprofit_margin?: number;
  netprofit_margin?: number;
  debt_to_assets?: number;
  total_assets?: number;
  total_liab?: number;
  total_hldr_eqy_exc_min_int?: number;
  n_cashflow_act?: number;
}

/** 从 statements 里抽取字段齐全的财务记录（按 end_date 升序）。 */
export function extractFinancialRecords(
  statements: FinancialStatements | undefined,
  akStatements?: FinancialStatementPoint[],
): FinancialRecord[] {
  // 优先用 AkShare 完整财务历史（A 股，覆盖更长历史且含营收/净利/现金流总量），
  // 缺失或为空时才退回 finance-db 的少字段记录。
  const akRecords = (akStatements ?? [])
    .map((p) => akStatementToRecord(p))
    .filter((r): r is FinancialRecord => r !== null)
    .sort((a, b) => (a.end_date ?? "").localeCompare(b.end_date ?? ""));
  if (akRecords.length > 0) return akRecords;

  if (!statements) return [];
  const byPeriod = new Map<string, FinancialRecord>();
  for (const ds of statements.datasets) {
    for (const row of ds.rows) {
      const period = typeof row.end_date === "string" ? row.end_date : "";
      if (!period) continue;
      const rec = byPeriod.get(period) ?? { end_date: period };
      byPeriod.set(period, mergeRecord(rec, row, ds.dataset));
    }
  }
  return [...byPeriod.values()]
    .sort((a, b) => (a.end_date ?? "").localeCompare(b.end_date ?? ""))
    .filter((r) => hasAnyMetric(r));
}

/** 把 AkShare 年报财务记录归一为 FinancialRecord（end_date = period YYYYMMDD）。 */
function akStatementToRecord(p: FinancialStatementPoint): FinancialRecord | null {
  const hasAny =
    p.revenue !== undefined ||
    p.n_income !== undefined ||
    p.roe !== undefined ||
    p.eps !== undefined ||
    p.n_cashflow_act !== undefined;
  if (!hasAny) return null;
  return {
    end_date: p.period,
    revenue: p.revenue,
    n_income: p.n_income,
    basic_eps: p.eps,
    roe: p.roe,
    grossprofit_margin: p.gross_margin,
    netprofit_margin: p.net_margin,
    debt_to_assets: p.debt_to_assets,
    n_cashflow_act: p.n_cashflow_act,
  };
}

function mergeRecord(
  acc: FinancialRecord,
  row: Record<string, unknown>,
  dataset: string,
): FinancialRecord {
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const out: FinancialRecord = { ...acc };
  for (const [key, value] of Object.entries(row)) {
    const n = num(value);
    if (n === undefined) continue;
    switch (key) {
      case "revenue":
        out.revenue = n;
        break;
      case "n_income":
        out.n_income = n;
        break;
      case "basic_eps":
        out.basic_eps = n;
        break;
      case "roe":
        out.roe = n;
        break;
      case "grossprofit_margin":
        out.grossprofit_margin = n;
        break;
      case "netprofit_margin":
        out.netprofit_margin = n;
        break;
      case "debt_to_assets":
        out.debt_to_assets = n;
        break;
      case "total_assets":
        out.total_assets = n;
        break;
      case "total_liab":
        out.total_liab = n;
        break;
      case "total_hldr_eqy_exc_min_int":
        out.total_hldr_eqy_exc_min_int = n;
        break;
      case "n_cashflow_act":
        out.n_cashflow_act = n;
        break;
      default:
        break;
    }
  }
  void dataset;
  return out;
}

function hasAnyMetric(r: FinancialRecord): boolean {
  return (
    r.revenue !== undefined ||
    r.n_income !== undefined ||
    r.roe !== undefined ||
    r.basic_eps !== undefined
  );
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function pct(value: number | undefined): number | null {
  return value === undefined ? null : Number(value.toFixed(2));
}

// ─────────────────────────────────────────────────────────────
// M2 财务质量（杜邦 / 现金流 / 杠杆 / 造假信号）
// ─────────────────────────────────────────────────────────────

export interface FinancialQuality {
  quality_score: number | null; // 0–100，越高越好
  tier: "high" | "medium" | "low" | "unknown";
  roe_latest: number | null;
  net_margin: number | null;
  gross_margin: number | null;
  debt_to_assets: number | null;
  ocf_to_np: number | null;
  signals: { code: string; severity: "high" | "medium" | "low"; label: string }[];
  summary: string;
  degraded: boolean;
}

export function analyzeFinancialQuality(records: FinancialRecord[]): FinancialQuality {
  const latest = records[records.length - 1];
  if (!latest) {
    return {
      quality_score: null,
      tier: "unknown",
      roe_latest: null,
      net_margin: null,
      gross_margin: null,
      debt_to_assets: null,
      ocf_to_np: null,
      signals: [],
      summary: "财务数据不可用，无法评估财务质量。",
      degraded: true,
    };
  }

  const roe = num(latest.roe);
  const netMargin = num(latest.netprofit_margin);
  const grossMargin = num(latest.grossprofit_margin);
  const debt = num(latest.debt_to_assets);
  const ocf = num(latest.n_cashflow_act);
  const np = num(latest.n_income);
  const ocfToNp = ocf !== undefined && np !== undefined && np !== 0 ? ocf / np : null;

  const signals: FinancialQuality["signals"] = [];
  let score = 50; // 中性起点

  // ① 盈利能力：ROE 越高越好（杜邦核心）
  if (roe !== undefined) {
    if (roe >= 15) score += 20;
    else if (roe >= 10) score += 12;
    else if (roe >= 5) score += 4;
    else {
      score -= 12;
      signals.push({ code: "low_roe", severity: "high", label: `ROE 偏低（${roe.toFixed(1)}%）` });
    }
  } else {
    signals.push({ code: "missing_roe", severity: "low", label: "缺少 ROE 数据" });
  }

  // ② 净利率
  if (netMargin !== undefined) {
    if (netMargin >= 15) score += 10;
    else if (netMargin >= 8) score += 5;
    else if (netMargin < 0) {
      score -= 15;
      signals.push({ code: "loss", severity: "high", label: "当期净利润率为负（亏损）" });
    }
  }

  // ③ 现金流质量：经营现金流 / 净利润
  if (ocfToNp !== null) {
    if (ocfToNp >= 0.8) score += 15;
    else if (ocfToNp >= 0) score += 5;
    else {
      score -= 18;
      signals.push({
        code: "negative_ocf",
        severity: "high",
        label: `经营现金流为负（OCF/NP=${ocfToNp.toFixed(2)}），利润含金量存疑`,
      });
    }
  } else {
    signals.push({ code: "missing_ocf", severity: "low", label: "缺少经营现金流数据" });
  }

  // ④ 杠杆
  if (debt !== undefined) {
    if (debt > 70) {
      score -= 15;
      signals.push({
        code: "high_leverage",
        severity: "high",
        label: `资产负债率偏高（${debt.toFixed(1)}%）`,
      });
    } else if (debt > 60) {
      score -= 8;
      signals.push({
        code: "elevated_leverage",
        severity: "medium",
        label: `资产负债率偏高（${debt.toFixed(1)}%）`,
      });
    } else if (debt < 30) {
      score += 5;
    }
  }

  score = Math.max(0, Math.min(100, score));
  const tier: FinancialQuality["tier"] = score >= 70 ? "high" : score >= 40 ? "medium" : "low";

  const summary = buildQualitySummary({ roe, netMargin, grossMargin, debt, ocfToNp, tier, score });

  return {
    quality_score: score,
    tier,
    roe_latest: pct(roe),
    net_margin: pct(netMargin),
    gross_margin: pct(grossMargin),
    debt_to_assets: pct(debt),
    ocf_to_np: ocfToNp === null ? null : Number(ocfToNp.toFixed(2)),
    signals,
    summary,
    degraded: false,
  };
}

function buildQualitySummary(f: {
  roe: number | undefined;
  netMargin: number | undefined;
  grossMargin: number | undefined;
  debt: number | undefined;
  ocfToNp: number | null;
  tier: string;
  score: number;
}): string {
  const parts: string[] = [];
  parts.push(`财务质量综合 ${f.score} 分（${tierLabel(f.tier)}）。`);
  if (f.roe !== undefined) parts.push(`ROE ${f.roe.toFixed(1)}%`);
  if (f.netMargin !== undefined) parts.push(`净利率 ${f.netMargin.toFixed(1)}%`);
  if (f.grossMargin !== undefined) parts.push(`毛利率 ${f.grossMargin.toFixed(1)}%`);
  if (f.debt !== undefined) parts.push(`资产负债率 ${f.debt.toFixed(1)}%`);
  if (f.ocfToNp !== null) parts.push(`经营现金流/净利 ${f.ocfToNp.toFixed(2)}`);
  return `${parts.join("，")}。`;
}

function tierLabel(tier: string): string {
  return tier === "high" ? "优质" : tier === "medium" ? "一般" : "偏弱";
}

// ─────────────────────────────────────────────────────────────
// M3 成长性（历史增速 / 趋势 / 景气度）
// ─────────────────────────────────────────────────────────────

export interface GrowthAnalysis {
  growth_estimate: number | null; // 收入同比增速（%）
  profit_growth: number | null; // 净利同比增速（%）
  trend: "accelerating" | "stable" | "decelerating" | "unknown";
  prosperity: "boom" | "flat" | "decline" | "unknown";
  periods: number;
  summary: string;
  degraded: boolean;
}

export function analyzeGrowth(records: FinancialRecord[]): GrowthAnalysis {
  // 需要至少两个可比期（优先年度，退化为任意期）
  const annual = records.filter((r) => (r.end_date ?? "").endsWith("1231"));
  const pool = annual.length >= 2 ? annual : records;
  if (pool.length < 2) {
    return {
      growth_estimate: null,
      profit_growth: null,
      trend: "unknown",
      prosperity: "unknown",
      periods: pool.length,
      summary: "财务期数不足，无法评估成长性。",
      degraded: true,
    };
  }

  const latest = pool[pool.length - 1];
  const prev = pool[pool.length - 2];
  const revGrowth = yoy(latest.revenue, prev.revenue);
  const profitGrowth = yoy(latest.n_income, prev.n_income);

  // 趋势：看最近三期（若有）的收入增速方向
  let trend: GrowthAnalysis["trend"] = "unknown";
  if (pool.length >= 3) {
    const g1 = yoy(pool[pool.length - 1].revenue, pool[pool.length - 2].revenue);
    const g2 = yoy(pool[pool.length - 2].revenue, pool[pool.length - 3].revenue);
    if (g1 !== null && g2 !== null) {
      trend = g1 > g2 + 3 ? "accelerating" : g1 < g2 - 3 ? "decelerating" : "stable";
    }
  }

  let prosperity: GrowthAnalysis["prosperity"] = "unknown";
  if (revGrowth !== null) {
    prosperity = revGrowth > 20 ? "boom" : revGrowth >= 0 ? "flat" : "decline";
  }

  const summary = `${[
    `历史营收同比 ${revGrowth === null ? "—" : `${revGrowth.toFixed(1)}%`}`,
    `净利同比 ${profitGrowth === null ? "—" : `${profitGrowth.toFixed(1)}%`}`,
    `趋势 ${trendLabel(trend)}，景气 ${prosperityLabel(prosperity)}`,
  ].join("，")}。`;

  return {
    growth_estimate: revGrowth,
    profit_growth: profitGrowth,
    trend,
    prosperity,
    periods: pool.length,
    summary,
    degraded: false,
  };
}

function yoy(latest: number | undefined, prev: number | undefined): number | null {
  if (latest === undefined || prev === undefined || prev === 0) return null;
  return ((latest - prev) / Math.abs(prev)) * 100;
}

function trendLabel(t: GrowthAnalysis["trend"]): string {
  return t === "accelerating"
    ? "加速"
    : t === "decelerating"
      ? "放缓"
      : t === "stable"
        ? "平稳"
        : "未知";
}

function prosperityLabel(p: GrowthAnalysis["prosperity"]): string {
  return p === "boom" ? "高景气" : p === "flat" ? "平稳" : p === "decline" ? "下行" : "未知";
}

// ─────────────────────────────────────────────────────────────
// M4 相对估值（PE/PB 子集）+ M8 安全边际
// ─────────────────────────────────────────────────────────────

export interface RelativeValuation {
  pe: number | null;
  pb: number | null;
  /** 相对估值结论（基于 PE 的粗略分位判断）。 */
  relative_position: "cheap" | "fair" | "expensive" | "unknown";
  note: string;
}

export function relativeValuation(quote: Quote, records: FinancialRecord[]): RelativeValuation {
  const latest = records[records.length - 1];
  const eps = num(latest?.basic_eps);
  const equity = num(latest?.total_hldr_eqy_exc_min_int);
  const netIncome = num(latest?.n_income);
  const shares =
    eps !== undefined && eps !== 0 && netIncome !== undefined && netIncome !== 0
      ? netIncome / eps
      : undefined;
  const pe = eps !== undefined && eps > 0 ? quote.price / eps : null;
  const bvps = equity !== undefined && shares !== undefined && shares > 0 ? equity / shares : null;
  const pb = bvps !== undefined && bvps !== null && bvps > 0 ? quote.price / bvps : null;

  let relative_position: RelativeValuation["relative_position"] = "unknown";
  let note = "缺少 EPS/净资产数据，无法做相对估值。";
  if (pe !== null) {
    if (pe < 10) {
      relative_position = "cheap";
      note = `PE 约 ${pe.toFixed(1)} 倍，处于历史较低分位（相对便宜）。`;
    } else if (pe <= 25) {
      relative_position = "fair";
      note = `PE 约 ${pe.toFixed(1)} 倍，处于合理区间。`;
    } else {
      relative_position = "expensive";
      note = `PE 约 ${pe.toFixed(1)} 倍，估值偏高。`;
    }
  }

  return {
    pe: pe === null ? null : Number(pe.toFixed(2)),
    pb: pb === null ? null : Number(pb.toFixed(2)),
    relative_position,
    note,
  };
}

export interface SafetyMargin {
  current_price: number;
  intrinsic_low: number | null;
  intrinsic_mid: number | null;
  intrinsic_high: number | null;
  /** 现价相对估值区间的位置（%）。 */
  discount: number | null; // 正=有安全边际，负=溢价
  mos_state: "attractive" | "fair" | "expensive" | "unavailable";
  buy_zone: number | null;
  sell_zone: number | null;
  note: string;
}

/**
 * 安全边际：基于现有 52 周区间 + 可选 PE 参考，给出买卖参考区间。
 * 与 EconSwarm M8 的「格雷厄姆要求折扣」理念一致，但用启发式区间代理内在价值。
 */
export function analyzeSafetyMargin(
  quote: Quote,
  valuation: { low: number; mid: number; high: number } | null,
): SafetyMargin {
  if (!valuation) {
    return {
      current_price: quote.price,
      intrinsic_low: null,
      intrinsic_mid: null,
      intrinsic_high: null,
      discount: null,
      mos_state: "unavailable",
      buy_zone: null,
      sell_zone: null,
      note: "缺少估值区间，安全边际不可用。",
    };
  }

  const { low, mid, high } = valuation;
  const price = quote.price;
  const discount = mid > 0 ? ((mid - price) / mid) * 100 : null;

  let mos_state: SafetyMargin["mos_state"];
  if (discount === null) mos_state = "unavailable";
  else if (discount >= 15) mos_state = "attractive";
  else if (discount >= 0) mos_state = "fair";
  else mos_state = "expensive";

  // 买点 = 内在价值下沿再留安全边际；卖点 = 上沿
  const buy_zone = low;
  const sell_zone = high;

  const note = `${[
    `现价 ${price} 相对估值中枢 ${mid} 的折扣约 ${discount === null ? "—" : `${discount.toFixed(1)}%`}`,
    mos_state === "attractive"
      ? "当前价格具备一定安全边际。"
      : mos_state === "fair"
        ? "当前价格处于合理区间，安全边际有限。"
        : "当前价格高于估值中枢，安全边际为负。",
  ].join("，")}。`;

  return {
    current_price: price,
    intrinsic_low: low,
    intrinsic_mid: mid,
    intrinsic_high: high,
    discount: discount === null ? null : Number(discount.toFixed(1)),
    mos_state,
    buy_zone,
    sell_zone,
    note,
  };
}

// ─────────────────────────────────────────────────────────────
// M9 风险清单 + 一票否决
// ─────────────────────────────────────────────────────────────

export interface RiskItem {
  source: string;
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  veto: boolean;
}

export function analyzeRiskItems(
  quality: FinancialQuality | null,
  growth: GrowthAnalysis | null,
): RiskItem[] {
  const items: RiskItem[] = [];

  if (quality) {
    for (const s of quality.signals) {
      const veto = s.code === "negative_ocf" || s.code === "loss";
      items.push({
        source: "M2 财务质量",
        severity: s.severity,
        title: s.label,
        detail: veto ? "该信号可能指向盈利质量恶化，建议重点核实。" : "财务质量风险信号。",
        veto,
      });
    }
  }

  if (growth && growth.prosperity === "decline") {
    items.push({
      source: "M3 成长性",
      severity: "high",
      title: "营收同比下滑",
      detail: "历史营收增速为负，成长性承压。",
      veto: false,
    });
  }

  return items;
}

// ─────────────────────────────────────────────────────────────
// M7 市场情绪：历史 PE/PB 分位（移植自 EconSwarm market/valuation 分位）
// ─────────────────────────────────────────────────────────────

export interface MarketSentiment {
  /** 当前 PE(TTM) 在近十年历史中的分位（0–100）。 */
  pe_percentile: number | null;
  /** 当前 PB 在近十年历史中的分位（0–100）。 */
  pb_percentile: number | null;
  /** 历史 PE(TTM) 中位数（估值中枢参考）。 */
  pe_median: number | null;
  /** 历史 PB 中位数。 */
  pb_median: number | null;
  /** 有效样本数。 */
  samples: number;
  /** 情绪结论：低估 / 合理 / 高估 / 数据不足。 */
  state: "undervalued" | "fair" | "overvalued" | "insufficient";
  note: string;
}

/** 计算数组的分位值（线性插值，ratio ∈ [0,1]）。 */
function percentile(sorted: number[], ratio: number): number | null {
  if (sorted.length === 0) return null;
  const idx = (sorted.length - 1) * ratio;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function median(sorted: number[]): number | null {
  return percentile(sorted, 0.5);
}

/**
 * 市场情绪：把当前 PE/PB 放到近十年历史序列里算分位。
 * 分位越低越便宜（<30 低估，>70 高估）。数据不足时降级为 insufficient。
 */
export function analyzeMarketSentiment(quote: Quote, history: ValuationPoint[]): MarketSentiment {
  const currentPe = quote.peTTM ?? null;
  const currentPb = quote.pb ?? null;
  const pes = history
    .map((p) => p.pe_ttm)
    .filter((v): v is number => v !== undefined && v > 0)
    .sort((a, b) => a - b);
  const pbs = history
    .map((p) => p.pb)
    .filter((v): v is number => v !== undefined && v > 0)
    .sort((a, b) => a - b);

  const pe_percentile =
    currentPe !== null && pes.length >= 20
      ? Math.round(((pes.filter((v) => v <= currentPe).length / pes.length) * 100 * 100) / 100)
      : null;
  const pb_percentile =
    currentPb !== null && pbs.length >= 20
      ? Math.round(((pbs.filter((v) => v <= currentPb).length / pbs.length) * 100 * 100) / 100)
      : null;

  const pe_median = pes.length > 0 ? median(pes) : null;
  const pb_median = pbs.length > 0 ? median(pbs) : null;
  const samples = Math.max(pes.length, pbs.length);

  // 优先用 PE 分位，缺失时用 PB 分位，两者都缺则数据不足。
  const primary = pe_percentile ?? pb_percentile;
  let state: MarketSentiment["state"] = "insufficient";
  let note: string;
  if (primary === null) {
    note = "历史估值序列不足（样本 <20），无法判断当前估值分位。";
  } else {
    state = primary < 30 ? "undervalued" : primary <= 70 ? "fair" : "overvalued";
    const label = state === "undervalued" ? "低估" : state === "fair" ? "合理" : "高估";
    const parts = [
      currentPe !== null && pe_percentile !== null
        ? `当前 PE(TTM) ${currentPe.toFixed(1)} 处于近十年 ${pe_percentile}% 分位`
        : null,
      currentPb !== null && pb_percentile !== null
        ? `PB ${currentPb.toFixed(2)} 处于近十年 ${pb_percentile}% 分位`
        : null,
    ].filter((p): p is string => p !== null);
    note = `${parts.join("，")}，整体估值${label}。`;
  }

  return {
    pe_percentile: pe_percentile === null ? null : Number(pe_percentile.toFixed(1)),
    pb_percentile: pb_percentile === null ? null : Number(pb_percentile.toFixed(1)),
    pe_median: pe_median === null ? null : Number(pe_median.toFixed(2)),
    pb_median: pb_median === null ? null : Number(pb_median.toFixed(3)),
    samples,
    state,
    note,
  };
}

// ─────────────────────────────────────────────────────────────
// M4 完整估值：DCF / 格雷厄姆数 / 相对中位 PE / PB 带 / DDM
// （移植自 EconSwarm valuation/methods.py，参数保守化）
// ─────────────────────────────────────────────────────────────

export interface IntrinsicValue {
  /** 各估值方法输出的每股内在价值（元），null=不适用。 */
  dcf: number | null;
  graham_number: number | null;
  relative_median_pe: number | null;
  pb_band: number | null;
  ddm: number | null;
  /** 综合估值区间（取可用方法的中位数与上下沿）。 */
  fair_value: { low: number; mid: number; high: number } | null;
  /** 各方法的说明。 */
  method_notes: { method: string; note: string }[];
  note: string;
}

/** 计算数组的中位数。 */
function arrayMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 完整内在价值估算（M4）。
 *
 * 输入：最新财务记录（含 EPS/BVPS 派生）、历史 PE/PB 序列、分红历史、当前报价。
 * 每个方法独立降级：缺数据即 null，绝不臆造。综合区间取各可用方法的
 * 中位数（mid）与 min/max（low/high），并夹逼到合理范围。
 */
export function estimateIntrinsicValue(input: {
  records: FinancialRecord[];
  valuationHistory: ValuationPoint[];
  dividends: DividendRecord[];
}): IntrinsicValue {
  const { records, valuationHistory, dividends } = input;
  const latest = records[records.length - 1];
  const eps = num(latest?.basic_eps);
  const equity = num(latest?.total_hldr_eqy_exc_min_int);
  const netIncome = num(latest?.n_income);
  const shares =
    eps !== undefined && eps !== 0 && netIncome !== undefined && netIncome !== 0
      ? netIncome / eps
      : undefined;
  const bvps = equity !== undefined && shares !== undefined && shares > 0 ? equity / shares : null;
  const ocf = num(latest?.n_cashflow_act);
  // 现金化利润代理：OCF/净利 夹逼到 [0.6, 1.3]，再乘 EPS。
  const ocfToNp =
    ocf !== undefined && netIncome !== undefined && netIncome !== 0 ? ocf / netIncome : null;
  const cashEps =
    eps !== undefined && eps > 0 && ocfToNp !== null
      ? eps * Math.min(Math.max(ocfToNp, 0.6), 1.3)
      : undefined;

  const notes: IntrinsicValue["method_notes"] = [];

  // 增速 g：取最近两期净利同比，缺失则 0，夹逼到 [0, 0.2]。
  let g = 0;
  if (records.length >= 2) {
    const prevNet = num(records[records.length - 2]?.n_income);
    const curNet = num(records[records.length - 1]?.n_income);
    if (prevNet !== undefined && prevNet !== 0 && curNet !== undefined && curNet !== 0) {
      g = Math.min(Math.max(curNet / prevNet - 1, 0), 0.2);
    }
  }
  // 折现率 r=0.10，永续增速 terminal_g=0.03（保守）。
  const r = 0.1;
  const terminalG = 0.03;

  // 1) DCF（两阶段，现金化利润基数）
  const dcfVal = (() => {
    if (cashEps === undefined || cashEps <= 0) return null;
    const base = cashEps;
    const mid = dcfValue(base, g, r, terminalG, 10);
    if (mid === null) return null;
    const low = dcfValue(base, Math.max(g - 0.02, 0), r + 0.01, terminalG, 10);
    const high = dcfValue(base, g + 0.02, Math.max(r - 0.01, terminalG + 0.01), terminalG, 10);
    notes.push({
      method: "DCF",
      note: `两阶段现金流折现（现金化利润基数 ${base.toFixed(2)}，g=${(g * 100).toFixed(1)}%，r=10%，永续 3%）。`,
    });
    return { mid, low, high };
  })();

  // 2) 格雷厄姆数 = √(22.5 × EPS × BVPS)
  const graham =
    eps !== undefined && bvps !== null && eps > 0 && bvps > 0 ? Math.sqrt(22.5 * eps * bvps) : null;
  if (graham !== null) {
    notes.push({
      method: "格雷厄姆数",
      note: `√(22.5 × EPS ${eps?.toFixed(2)} × BVPS ${bvps?.toFixed(2)})。`,
    });
  }

  // 3) 相对中位 PE：历史 PE 中位 × EPS
  const pes = valuationHistory
    .map((p) => p.pe_ttm)
    .filter((v): v is number => v !== undefined && v > 0);
  const relativeMedianPe =
    eps !== undefined && eps > 0 && pes.length >= 20 ? (median(pes) ?? 0) * eps : null;
  if (relativeMedianPe !== null) {
    notes.push({
      method: "相对中位 PE",
      note: `历史 PE 中位 ${median(pes)?.toFixed(1)} × EPS ${eps?.toFixed(2)}。`,
    });
  }

  // 4) PB 带：历史 PB 中位 × BVPS
  const pbs = valuationHistory
    .map((p) => p.pb)
    .filter((v): v is number => v !== undefined && v > 0);
  const pbBand = bvps !== null && bvps > 0 && pbs.length >= 20 ? (median(pbs) ?? 0) * bvps : null;
  if (pbBand !== null) {
    notes.push({
      method: "PB 带",
      note: `历史 PB 中位 ${median(pbs)?.toFixed(2)} × 每股净资产 ${bvps?.toFixed(2)}。`,
    });
  }

  // 5) DDM：P = D₁/(r−g)，取最新已实施分红。
  //    需要 EPS 支撑（验证分红可持续性 + 提供增速 g）；缺财务数据时 g 无依据，
  //    单靠 DDM 会严重失真（如把分红率当 0 增长），故一并降级为 null。
  const ddmVal = (() => {
    const div = dividends[0]?.cash_div_tax ?? null;
    if (div === null || div <= 0) return null;
    if (eps === undefined || eps <= 0) return null;
    if (r - g < 0.02) return null;
    const payout = div / eps;
    notes.push({
      method: "DDM",
      note: `每股分红 ${div.toFixed(2)} × (1+g)/(r−g)${
        payout > 1 ? "，分红率>100% 可持续性存疑（仅参考）。" : ""
      }`,
    });
    return (div * (1 + g)) / (r - g);
  })();

  // 汇总可用方法的中位值
  const values: number[] = [];
  if (dcfVal !== null) values.push(dcfVal.mid);
  if (graham !== null) values.push(graham);
  if (relativeMedianPe !== null) values.push(relativeMedianPe);
  if (pbBand !== null) values.push(pbBand);
  if (ddmVal !== null) values.push(ddmVal);

  let fairValue: IntrinsicValue["fair_value"] = null;
  if (values.length > 0) {
    const mid = arrayMedian(values) ?? 0;
    const low = Math.min(...values);
    const high = Math.max(...values);
    // 夹逼：区间上下沿不超过中位 ±50%，避免单个极端方法带偏。
    const clampedLow = Math.max(low, mid * 0.5);
    const clampedHigh = Math.min(high, mid * 1.5);
    fairValue = {
      low: Number(clampedLow.toFixed(2)),
      mid: Number(mid.toFixed(2)),
      high: Number(clampedHigh.toFixed(2)),
    };
  }

  const note =
    values.length > 0
      ? `综合 ${values.length} 种估值方法，中枢约 ${fairValue?.mid} 元。`
      : "数据不足，无法进行内在价值估算（缺 EPS/BVPS/历史估值/分红）。";

  return {
    dcf: dcfVal === null ? null : Number(dcfVal.mid.toFixed(2)),
    graham_number: graham === null ? null : Number(graham.toFixed(2)),
    relative_median_pe: relativeMedianPe === null ? null : Number(relativeMedianPe.toFixed(2)),
    pb_band: pbBand === null ? null : Number(pbBand.toFixed(2)),
    ddm: ddmVal === null ? null : Number(ddmVal.toFixed(2)),
    fair_value: fairValue,
    method_notes: notes,
    note,
  };
}

/** 两阶段 DCF 纯值计算。 */
function dcfValue(
  base: number,
  g: number,
  r: number,
  terminalG: number,
  years: number,
): number | null {
  if (base <= 0 || r <= terminalG) return null;
  let pv = 0;
  for (let t = 1; t <= years; t += 1) {
    const fcf = base * (1 + g) ** t;
    pv += fcf / (1 + r) ** t;
  }
  const fcfTerminal = base * (1 + g) ** years;
  const tv = (fcfTerminal * (1 + terminalG)) / (r - terminalG);
  return pv + tv / (1 + r) ** years;
}

// ─────────────────────────────────────────────────────────────
// M3 正常化增速（基于 10 年财务历史）
// ─────────────────────────────────────────────────────────────

export interface NormalizedGrowth {
  /** 长期正常化营收增速（%），用对数线性回归的斜率。 */
  revenue_cagr: number | null;
  /** 长期正常化净利/每股收益增速（%）。 */
  eps_cagr: number | null;
  /** 用于回归的年报期数。 */
  periods: number;
  /** ROE 长期均值（%）。 */
  avg_roe: number | null;
  /** 是否因数据不足而降级。 */
  degraded: boolean;
  summary: string;
}

/** CAGR：末期 / 期初 开 n 次方 − 1，n 为期数间隔。 */
function cagr(first: number | undefined, last: number | undefined, n: number): number | null {
  if (first === undefined || last === undefined || n <= 0 || first <= 0 || last <= 0) {
    return null;
  }
  return ((last / first) ** (1 / n) - 1) * 100;
}

/**
 * M3 正常化增速：用 10 年财务历史（AkShare 年报口径）算长期 CAGR，
 * 消除单期波动对「成长性」判断的干扰，作为 analyzeGrowth（短期同比）的补充。
 */
export function analyzeNormalizedGrowth(history: FinancialHistoryPoint[]): NormalizedGrowth {
  const annual = history
    .map((p) => ({
      period: p.period,
      roe: num(p.roe),
      eps: num(p.eps),
    }))
    .filter((p) => (p.eps ?? p.roe) !== undefined)
    .sort((a, b) => a.period.localeCompare(b.period));

  if (annual.length < 3) {
    return {
      revenue_cagr: null,
      eps_cagr: null,
      periods: annual.length,
      avg_roe: null,
      degraded: true,
      summary: "长期财务历史不足，无法估算正常化增速。",
    };
  }

  const last = annual[annual.length - 1];
  // 首期 eps 可能缺失（如上市初期无摊薄 EPS），退而取第一个 eps 非空的期作为起点，
  // 避免 cagr 因起点空值整体失效。
  let epsCagr: number | null = null;
  for (let i = 0; i < annual.length; i++) {
    const start = annual[i];
    if (start.eps === undefined || start.eps <= 0) continue;
    const span = annual.length - 1 - i;
    if (span <= 0) break;
    epsCagr = cagr(start.eps, last.eps, span);
    break;
  }

  const roeValues = annual.map((p) => p.roe).filter((v): v is number => v !== undefined);
  const avgRoe =
    roeValues.length > 0 ? roeValues.reduce((s, v) => s + v, 0) / roeValues.length : null;

  const summary = `近 ${annual.length} 个年报期每股收益 CAGR ${epsCagr === null ? "—" : `${epsCagr.toFixed(1)}%`}，长期 ROE 均值 ${avgRoe === null ? "—" : `${avgRoe.toFixed(1)}%`}。`;

  return {
    revenue_cagr: null,
    eps_cagr: epsCagr,
    periods: annual.length,
    avg_roe: avgRoe,
    degraded: false,
    summary,
  };
}

// ─────────────────────────────────────────────────────────────
// M6 治理（股权质押 / 前十大股东集中度）
// ─────────────────────────────────────────────────────────────

export interface GovernanceAnalysis {
  /** 质押比例（小数，0.3 = 30%）。 */
  pledge_ratio: number | null;
  /** 前十大股东合计持股（小数）。 */
  top10_ratio: number | null;
  /** 治理风险等级。 */
  level: "low" | "medium" | "high" | "unknown";
  /** 触发的治理风险信号清单。 */
  signals: string[];
  summary: string;
}

/**
 * M6 治理：把治理事件转成风险等级与信号。
 * 质押比例高、股权高度集中都会抬高治理风险（但高度集中也可能利于长期经营，故仅提示不否决）。
 */
export function analyzeGovernance(events: GovernanceEvent[]): GovernanceAnalysis {
  let pledgeRatio: number | null = null;
  let top10Ratio: number | null = null;
  const signals: string[] = [];

  for (const ev of events) {
    if (ev.kind === "pledges" && ev.ratio !== undefined && ev.ratio > 0) {
      pledgeRatio = ev.ratio;
      if (ev.ratio >= 0.5) {
        signals.push(
          `股权质押比例高达 ${(ev.ratio * 100).toFixed(0)}%，大股东资金链压力值得警惕。`,
        );
      } else if (ev.ratio >= 0.3) {
        signals.push(`股权质押比例 ${(ev.ratio * 100).toFixed(0)}%，处于偏高区间。`);
      }
    }
    if (ev.kind === "control" && ev.ratio !== undefined && ev.ratio > 0) {
      top10Ratio = ev.ratio;
      if (ev.ratio >= 0.8) {
        signals.push(
          `前十大股东合计持股 ${(ev.ratio * 100).toFixed(0)}%，股权高度集中，需关注治理制衡。`,
        );
      }
    }
  }

  let level: GovernanceAnalysis["level"] = "unknown";
  if (pledgeRatio !== null || top10Ratio !== null) {
    if (pledgeRatio !== null && pledgeRatio >= 0.5) {
      level = "high";
    } else if (
      (pledgeRatio !== null && pledgeRatio >= 0.3) ||
      (top10Ratio !== null && top10Ratio >= 0.8)
    ) {
      level = "medium";
    } else {
      level = "low";
    }
  }

  const summary =
    signals.length > 0
      ? signals.join("")
      : events.length === 0
        ? "未获取到治理事件数据（质押/股权集中度），按中性处理。"
        : "治理事件整体温和，未发现显著风险信号。";

  return { pledge_ratio: pledgeRatio, top10_ratio: top10Ratio, level, signals, summary };
}

// ─────────────────────────────────────────────────────────────
// M10 决策：五维评分卡 + 结论档位 + 一票否决 + 安全边际门禁
// ─────────────────────────────────────────────────────────────

export interface DecisionAnalysis {
  /** 五维评分（0–100，越高越好）。 */
  dimensions: Record<string, number>;
  /** 加权总分（0–100）。 */
  total: number;
  /** 结论档位标签。 */
  conclusion: string;
  /** 建议仓位（小数，0–0.25）。 */
  position: number;
  /** 决策码：buy | watch | avoid。 */
  decision_code: "buy" | "watch" | "avoid";
  /** 是否触发一票否决。 */
  blocked_by_veto: boolean;
  /** 触发的否决项理由。 */
  vetoed: string[];
  /** 决策理由（规则层，无 LLM）。 */
  reasons: string[];
  /** 是否因数据不足降级（无法给出结论）。 */
  degraded: boolean;
}

/**
 * M10 决策引擎（规则层移植，零 LLM）。
 *
 * 五维权重（EconSwarm 原版：生意+护城河 25 / 财务质量 20 / 成长 20 / 估值+安全边际 25 / 治理 10）。
 * LingWu 未移植 M1 商业模式与 M5 护城河，故将「生意+护城河」权重并入财务质量，
 * 由 M2 财务质量分同时代理「生意质地」；其余维度用已落地的 M3/M6/M7/M8 产出映射。
 * 权重合计仍为 100。
 */
export function analyzeDecision(input: {
  quality: FinancialQuality | null;
  growth: GrowthAnalysis | null;
  safetyMargin: SafetyMargin | null;
  marketSentiment: MarketSentiment | null;
  governance: GovernanceAnalysis | null;
  riskItems: RiskItem[];
}): DecisionAnalysis {
  const { quality, growth, safetyMargin, marketSentiment, governance, riskItems } = input;

  // —— 一票否决：优先从 M9 riskItems 里取 veto 项 ——
  const vetoed = riskItems.filter((r) => r.veto).map((r) => r.title);
  const blocked = vetoed.length > 0;

  // —— 各维度打分（0–100）——
  // 财务质量（权重 45 = 原 20 财务 + 25 生意/护城河，用 M2 分数代理生意质地）
  const financialScore = quality?.quality_score ?? null;

  // 成长（权重 20）：M3 景气度映射
  let growthScore: number | null = null;
  if (growth && !growth.degraded) {
    growthScore =
      growth.prosperity === "boom"
        ? 85
        : growth.prosperity === "flat"
          ? 60
          : growth.prosperity === "decline"
            ? 25
            : null;
  }

  // 估值 + 安全边际（权重 25）：M8 安全边际状态 + M7 情绪分位
  let valuationScore: number | null = null;
  if (safetyMargin && safetyMargin.mos_state !== "unavailable") {
    valuationScore =
      safetyMargin.mos_state === "attractive"
        ? 85
        : safetyMargin.mos_state === "fair"
          ? 65
          : safetyMargin.mos_state === "expensive"
            ? 35
            : null;
  }
  // M7 情绪分位微调：低估加分、高估减分（与 M8 取平均）
  if (valuationScore !== null && marketSentiment) {
    if (marketSentiment.state === "undervalued") valuationScore = Math.min(100, valuationScore + 8);
    else if (marketSentiment.state === "overvalued")
      valuationScore = Math.max(0, valuationScore - 10);
  }

  // 治理（权重 10）：M6 风险等级映射
  let governanceScore: number | null = null;
  if (governance) {
    governanceScore =
      governance.level === "low"
        ? 80
        : governance.level === "medium"
          ? 55
          : governance.level === "high"
            ? 30
            : null;
  }

  // —— 加权总分 ——
  const dims: { key: string; label: string; score: number | null; weight: number }[] = [
    { key: "business_quality", label: "生意质地/财务", score: financialScore, weight: 45 },
    { key: "growth_prosperity", label: "成长景气", score: growthScore, weight: 20 },
    { key: "valuation_margin", label: "估值安全边际", score: valuationScore, weight: 25 },
    { key: "governance_risk", label: "治理", score: governanceScore, weight: 10 },
  ];

  const scored = dims.filter((d) => d.score !== null);
  const totalWeight = scored.reduce((s, d) => s + d.weight, 0);
  const total =
    totalWeight > 0
      ? Number((scored.reduce((s, d) => s + (d.score ?? 0) * d.weight, 0) / totalWeight).toFixed(1))
      : 0;
  const degraded = scored.length === 0;

  const dimensions: Record<string, number> = {};
  for (const d of dims) {
    if (d.score !== null) dimensions[d.key] = d.score;
  }

  // —— 结论档位 ——
  let decision_code: DecisionAnalysis["decision_code"];
  let conclusion: string;
  let basePosition: number;
  if (blocked) {
    decision_code = "avoid";
    conclusion = "回避（触发一票否决）";
    basePosition = 0;
  } else if (total >= 80) {
    decision_code = "buy";
    conclusion = "强烈关注 / 可建仓";
    basePosition = 0.1;
  } else if (total >= 65) {
    decision_code = "watch";
    conclusion = "关注";
    basePosition = 0.05;
  } else if (total >= 50) {
    decision_code = "watch";
    conclusion = "中性 / 观察";
    basePosition = 0;
  } else {
    decision_code = "avoid";
    conclusion = "回避";
    basePosition = 0;
  }

  // —— M8 安全边际门禁：expensive → 禁止 buy（格雷厄姆纪律）——
  if (!blocked && decision_code === "buy" && safetyMargin?.mos_state === "expensive") {
    decision_code = "watch";
    conclusion = "关注（安全边际不足，暂不买入）";
    basePosition = 0.05;
  }

  // —— 仓位联动修正：M8 discount × M9 最高风险等级 ——
  let position = basePosition;
  if (!blocked && basePosition > 0) {
    let marginFactor = 1.0;
    if (safetyMargin?.discount != null) {
      const d = safetyMargin.discount;
      marginFactor = d >= 40 ? 1.0 : d >= 25 ? 0.9 : d >= 10 ? 0.8 : 0.6;
    }
    const maxSev = riskItems.reduce<"low" | "medium" | "high" | null>(
      (acc, r) =>
        acc === "high" || r.severity === "high"
          ? "high"
          : acc === "medium" || r.severity === "medium"
            ? "medium"
            : acc === "low"
              ? "low"
              : r.severity === "low"
                ? "low"
                : acc,
      null,
    );
    const riskFactor = maxSev === "high" ? 0.7 : maxSev === "medium" ? 0.9 : 1.0;
    position = Math.min(0.25, Math.max(0, basePosition * marginFactor * riskFactor));
    position = Number(position.toFixed(4));
  }

  // —— 决策理由 ——
  const reasons: string[] = [];
  if (degraded) {
    reasons.push("上游分析模块数据不足，无法给出有效决策。");
  } else {
    reasons.push(`五维加权总分 ${total}。`);
    reasons.push(`结论：${conclusion}（建议仓位 ${(position * 100).toFixed(0)}%）。`);
    if (blocked) reasons.push(`触发一票否决：${vetoed.join("、")}。`);
    if (safetyMargin?.mos_state === "expensive" && !blocked) {
      reasons.push("M8 安全边际不足（现价高于内在价值），按格雷厄姆纪律禁止买入，降为关注。");
    }
  }

  return {
    dimensions,
    total,
    conclusion,
    position,
    decision_code,
    blocked_by_veto: blocked,
    vetoed,
    reasons,
    degraded,
  };
}

// ─────────────────────────────────────────────────────────────
// M11 监控：从各模块结构化输出生成持有期监控规则（卖出触发 + 验证点 + 风险项）
// ─────────────────────────────────────────────────────────────

export interface MonitorRule {
  /** price_buy / price_sell / valuation_sell / prosperity_watch / fundamental_watch / risk_watch / decision_watch / sentiment_watch / mos_watch */
  rule_type: string;
  /** 触发条件描述（如「现价 ≤ 42.5 元」）。 */
  trigger: string;
  /** 监控规则说明。 */
  message: string;
  /** info / warn / critical。 */
  severity: "info" | "warn" | "critical";
  /** 规则来源模块。 */
  source_module: string;
  /** watch / alert / action 分层。 */
  action: "watch" | "alert" | "action";
}

export interface MonitorPlan {
  rules: MonitorRule[];
  /** 质量加权评分：覆盖维度数 × 10 + severity 加成，封顶 100。 */
  score: number;
  /** 覆盖的维度列表。 */
  dimensions: string[];
  summary: string;
}

// rule_type → 覆盖维度（与 EconSwarm M11 一致）
const MONITOR_DIMENSION_BY_TYPE: Record<string, string> = {
  price_buy: "price",
  price_sell: "price",
  valuation_sell: "price",
  mos_watch: "price",
  prosperity_watch: "prosperity",
  fundamental_watch: "fundamental",
  risk_watch: "risk",
  decision_watch: "decision",
  sentiment_watch: "sentiment",
};

const SEVERITY_TO_MONITOR: Record<string, MonitorRule["severity"]> = {
  low: "info",
  medium: "warn",
  high: "warn",
  critical: "critical",
};

/**
 * M11 监控计划引擎（规则层移植，零 LLM）。
 *
 * 消费 M2/M3/M7/M8/M9/M10 的结构化输出，生成持有期监控规则：
 * 买入档位（price_buy）、卖出触发（price_sell/valuation_sell）、景气/财务/风险/决策/情绪 watch，
 * 并按覆盖维度 + severity 做质量加权评分（与 EconSwarm _rule_score 对齐）。
 */
export function buildMonitorPlan(input: {
  quality: FinancialQuality | null;
  growth: GrowthAnalysis | null;
  safetyMargin: SafetyMargin | null;
  marketSentiment: MarketSentiment | null;
  riskItems: RiskItem[];
  decision: DecisionAnalysis | null;
}): MonitorPlan {
  const { quality, growth, safetyMargin, marketSentiment, riskItems, decision } = input;
  const rules: MonitorRule[] = [];

  // —— M8 安全边际：买入区间 / 卖出区间 / 估值偏高暂停 ——
  if (safetyMargin) {
    if (safetyMargin.buy_zone !== null) {
      rules.push({
        rule_type: "price_buy",
        trigger: `现价 ≤ ${safetyMargin.buy_zone} 元`,
        message: `跌破买入参考区间（${safetyMargin.buy_zone} 元），可分批建仓。`,
        severity: "info",
        source_module: "M8_safety_margin",
        action: "action",
      });
    }
    if (safetyMargin.sell_zone !== null) {
      rules.push({
        rule_type: "price_sell",
        trigger: `现价 ≥ ${safetyMargin.sell_zone} 元`,
        message: `达到卖出参考区间（${safetyMargin.sell_zone} 元），考虑兑现。`,
        severity: "warn",
        source_module: "M8_safety_margin",
        action: "action",
      });
    }
    if (safetyMargin.mos_state === "expensive") {
      rules.push({
        rule_type: "mos_watch",
        trigger: "M8 安全边际 = expensive",
        message: "估值偏高（现价高于内在价值），暂停买入。",
        severity: "warn",
        source_module: "M8_safety_margin",
        action: "watch",
      });
    }
  }

  // —— M7 市场情绪：估值过热卖出参考 + 情绪热度 ——
  if (marketSentiment) {
    if (marketSentiment.state === "overvalued") {
      rules.push({
        rule_type: "valuation_sell",
        trigger: `估值分位偏高（PE 分位 ${marketSentiment.pe_percentile ?? "-"}%）`,
        message: "估值处于历史高位，卖出参考。",
        severity: "warn",
        source_module: "M7_market",
        action: "action",
      });
    } else if (marketSentiment.state === "undervalued") {
      rules.push({
        rule_type: "sentiment_watch",
        trigger: "估值分位偏低",
        message: "估值处于历史低位，关注错杀机会。",
        severity: "info",
        source_module: "M7_market",
        action: "watch",
      });
    }
  }

  // —— M3 成长：景气下行财报季复查 ——
  if (growth && !growth.degraded && growth.prosperity === "decline") {
    rules.push({
      rule_type: "prosperity_watch",
      trigger: "景气评级 = 下行",
      message: "成长性承压（营收同比下滑），财报季重点复查。",
      severity: "warn",
      source_module: "M3_growth",
      action: "watch",
    });
  }

  // —— M2 财务质量：信号转 fundamental_watch ——
  if (quality) {
    for (const sig of quality.signals) {
      rules.push({
        rule_type: "fundamental_watch",
        trigger: sig.label,
        message: sig.label,
        severity: SEVERITY_TO_MONITOR[sig.severity] ?? "warn",
        source_module: "M2_financial_quality",
        action: "alert",
      });
    }
  }

  // —— M9 风险：否决项/高风险转 risk_watch（跳过 M2 来源，避免双份）——
  for (const item of riskItems) {
    if (item.source === "M2 财务质量") continue;
    rules.push({
      rule_type: "risk_watch",
      trigger: item.title,
      message: item.detail || item.title,
      severity: item.veto ? "critical" : (SEVERITY_TO_MONITOR[item.severity] ?? "info"),
      source_module: item.source || "M9_risk",
      action: item.veto ? "alert" : "watch",
    });
  }

  // —— M10 决策：决策结论转 decision_watch ——
  if (decision && !decision.degraded) {
    if (decision.decision_code === "avoid" || decision.blocked_by_veto) {
      rules.push({
        rule_type: "decision_watch",
        trigger: "M10 决策 = avoid",
        message: decision.blocked_by_veto
          ? "一票否决生效，解除前不建仓。"
          : "决策回避：基本面/估值/风险不满足，暂不建仓。",
        severity: "warn",
        source_module: "M10_decision",
        action: "watch",
      });
    } else if (decision.decision_code === "buy") {
      rules.push({
        rule_type: "decision_watch",
        trigger: "M10 决策 = buy",
        message: `决策买入（评分 ${decision.total}），跟踪基本面验证买入逻辑与卖点触发。`,
        severity: "info",
        source_module: "M10_decision",
        action: "watch",
      });
    } else {
      rules.push({
        rule_type: "decision_watch",
        trigger: "M10 决策 = watch",
        message: "决策观察：等待安全边际/风险改善后再评估。",
        severity: "info",
        source_module: "M10_decision",
        action: "watch",
      });
    }
  }

  // —— 质量加权评分：覆盖维度 × 10 + severity 加成（封顶 100）——
  const dims = new Set(
    rules.map((r) => MONITOR_DIMENSION_BY_TYPE[r.rule_type]).filter((d): d is string => !!d),
  );
  let bonus = 0;
  for (const r of rules) {
    if (r.severity === "critical") bonus += 5;
    else if (r.severity === "warn") bonus += 2;
  }
  const score = Math.round(Math.min(100, 40 + 10 * dims.size + Math.min(bonus, 20)));

  const summary =
    rules.length > 0
      ? `生成 ${rules.length} 条持有期监控规则，覆盖维度：${[...dims].join("、") || "无"}。`
      : "未生成监控规则（上游分析数据不足）。";

  return {
    rules,
    score,
    dimensions: [...dims],
    summary,
  };
}

// ─────────────────────────────────────────────────────────────
// M1 商业模式认知：生意类型分类 + 能力圈评级（规则层，零 LLM）
// ─────────────────────────────────────────────────────────────

export type BusinessType =
  | "consumer_monopoly"
  | "growth"
  | "cyclical"
  | "financial"
  | "asset_based"
  | "stable_dividend";

export interface BusinessModelAnalysis {
  business_type: BusinessType;
  label: string;
  one_liner: string;
  understandability: string;
  industry: string;
  financial_subtype: "bank" | "broker" | "insurance" | "other";
  score: number;
  evidence: string[];
}

const BUSINESS_TYPE_LABEL: Record<BusinessType, string> = {
  consumer_monopoly: "消费垄断（高毛利/高ROE/低杠杆）",
  growth: "成长",
  cyclical: "周期",
  financial: "金融",
  asset_based: "资产型",
  stable_dividend: "高分红稳定",
};

const BUSINESS_TYPE_UNDERSTAND: Record<BusinessType, string> = {
  consumer_monopoly: "能力圈内（模式直观）",
  growth: "能力圈内（看增长与赛道）",
  cyclical: "边缘（需行业周期专识）",
  financial: "边缘（需专业会计与监管知识）",
  asset_based: "边缘（需资产质量判断）",
  stable_dividend: "能力圈内（看分红与现金流）",
};

// 中文行业关键词 → (行业细分, 生意类型)。用于从公司名/行业名做分类（EconSwarm 同源词表）。
const INDUSTRY_KEYWORDS: { keys: string[]; type: BusinessType; industry: string }[] = [
  { keys: ["银行", "农商", "村镇银行"], type: "financial", industry: "银行" },
  { keys: ["保险", "人寿", "财险", "再保险"], type: "financial", industry: "保险" },
  { keys: ["证券", "券商", "投行"], type: "financial", industry: "证券" },
  { keys: ["信托", "金融"], type: "financial", industry: "金融" },
  { keys: ["白酒", "酒"], type: "consumer_monopoly", industry: "白酒" },
  { keys: ["调味", "酱油"], type: "consumer_monopoly", industry: "调味品" },
  { keys: ["家电", "电器"], type: "consumer_monopoly", industry: "家电" },
  { keys: ["乳品", "乳业", "乳制品"], type: "consumer_monopoly", industry: "乳制品" },
  {
    keys: ["医药", "制药", "生物", "医疗", "中药", "疫苗"],
    type: "consumer_monopoly",
    industry: "医药",
  },
  { keys: ["食品", "饮料", "啤酒"], type: "consumer_monopoly", industry: "食品饮料" },
  { keys: ["光伏", "太阳能"], type: "cyclical", industry: "光伏" },
  {
    keys: ["电池", "锂电", "风电", "储能", "新能源", "电力设备"],
    type: "growth",
    industry: "新能源",
  },
  { keys: ["半导体", "芯片", "集成电路", "封测"], type: "growth", industry: "半导体" },
  {
    keys: ["软件", "计算机", "互联网", "云计算", "人工智能", "大数据"],
    type: "growth",
    industry: "软件/IT",
  },
  { keys: ["通信", "通讯"], type: "growth", industry: "通信" },
  { keys: ["电子"], type: "growth", industry: "电子" },
  { keys: ["煤炭", "焦煤", "煤业"], type: "cyclical", industry: "煤炭" },
  { keys: ["钢铁", "特钢", "钢材"], type: "cyclical", industry: "钢铁" },
  { keys: ["有色", "金属", "黄金", "铜业", "铝业", "稀土"], type: "cyclical", industry: "有色" },
  {
    keys: ["化工", "化学", "石化", "石油", "塑料", "橡胶", "农药", "化肥"],
    type: "cyclical",
    industry: "化工",
  },
  {
    keys: ["水泥", "建材", "玻璃", "玻纤", "建筑", "基建"],
    type: "cyclical",
    industry: "建材/水泥",
  },
  { keys: ["航运", "港口", "海运", "水运"], type: "cyclical", industry: "航运/港口" },
  { keys: ["房地产", "地产", "置业", "物业"], type: "cyclical", industry: "房地产" },
  { keys: ["机械", "重工", "机床", "工程机械"], type: "cyclical", industry: "机械" },
  { keys: ["船舶", "造船"], type: "cyclical", industry: "船舶" },
  { keys: ["汽车", "整车", "零部件", "汽配"], type: "cyclical", industry: "汽车" },
  { keys: ["高速", "公路"], type: "asset_based", industry: "高速公路" },
  {
    keys: ["公用", "电力", "燃气", "水务", "热电", "水电", "火电"],
    type: "stable_dividend",
    industry: "公用事业",
  },
];

// 英文 sector（Yahoo）→ 生意类型兜底（无法命中中文关键词时用）。
const SECTOR_KEYWORDS: { keys: string[]; type: BusinessType }[] = [
  { keys: ["financial", "bank", "insurance"], type: "financial" },
  { keys: ["technology", "software", "semiconductor", "communication"], type: "growth" },
  { keys: ["energy", "materials", "industrial", "real estate"], type: "cyclical" },
  { keys: ["utilities"], type: "stable_dividend" },
  { keys: ["consumer defensive", "consumer staples", "healthcare"], type: "consumer_monopoly" },
];

function financialSubtypeOf(industry: string): BusinessModelAnalysis["financial_subtype"] {
  if (industry.includes("银行")) return "bank";
  if (industry.includes("证券")) return "broker";
  if (industry.includes("保险")) return "insurance";
  return "other";
}

/** 用公司名 + 英文 sector 识别行业细分与生意类型。 */
function resolveIndustry(
  name: string | undefined,
  sector: string | undefined,
): { industry: string; type: BusinessType | null } {
  const nameStr = name ?? "";
  for (const seg of INDUSTRY_KEYWORDS) {
    if (seg.keys.some((k) => nameStr.includes(k))) {
      return { industry: seg.industry, type: seg.type };
    }
  }
  const sectorStr = (sector ?? "").toLowerCase();
  for (const seg of SECTOR_KEYWORDS) {
    if (seg.keys.some((k) => sectorStr.includes(k))) {
      return { industry: sector ?? "未知行业", type: seg.type };
    }
  }
  return { industry: sector ?? "", type: null };
}

/**
 * M1 商业模式认知（规则层移植，零 LLM）。
 *
 * 输入公司名/行业（中文名关键词 + 英文 sector）+ 财务指标（ROE/毛利率/负债率），
 * 分类为 6 类生意类型并给出能力圈判断。生意类型同时路由 M5 护城河的行业基准。
 */
export function analyzeBusinessModel(input: {
  name?: string;
  sector?: string;
  roe: number | null;
  gross_margin: number | null;
  debt_to_assets: number | null;
}): BusinessModelAnalysis {
  const { name, sector, roe, gross_margin, debt_to_assets } = input;
  const { industry, type: keywordType } = resolveIndustry(name, sector);

  // 规则分类（关键词未命中时用财务启发式兜底，与 EconSwarm classify_business_type 对齐）
  let businessType: BusinessType;
  if (keywordType) {
    businessType = keywordType;
  } else if (
    roe !== null &&
    roe >= 15 &&
    gross_margin !== null &&
    gross_margin >= 40 &&
    (debt_to_assets === null || debt_to_assets <= 0.5)
  ) {
    businessType = "consumer_monopoly";
  } else if (roe !== null && roe >= 10) {
    businessType = "growth";
  } else {
    businessType = "cyclical";
  }

  const financialSubtype = financialSubtypeOf(industry);
  const label = BUSINESS_TYPE_LABEL[businessType];
  const oneLiner = `${name ?? "该公司"}：${industry || "未知行业"}，${label}型生意`;
  const understandability = BUSINESS_TYPE_UNDERSTAND[businessType];

  // 评分：数据完整度 + 模式简单性（与 EconSwarm 一致）
  let score = 60;
  if (industry) score += 15;
  if (roe !== null && gross_margin !== null) score += 15;
  if (
    businessType === "consumer_monopoly" ||
    businessType === "growth" ||
    businessType === "stable_dividend"
  ) {
    score += 10;
  }
  score = Math.min(100, score);

  const evidence = [
    `行业：${industry || "未知"}；ROE ${roe ?? "-"}%；毛利率 ${gross_margin ?? "-"}%；资产负债率 ${debt_to_assets ?? "-"}`,
    `生意类型：${label} —— M4 估值方法将按此路由`,
    `可理解性：${understandability}`,
  ];

  return {
    business_type: businessType,
    label,
    one_liner: oneLiner,
    understandability,
    industry,
    financial_subtype: financialSubtype,
    score,
    evidence,
  };
}

// ─────────────────────────────────────────────────────────────
// M5 护城河：财务代理评级（规则层，零 LLM）
// ─────────────────────────────────────────────────────────────

export interface MoatAnalysis {
  /** 护城河宽度档位：wide | medium | narrow | none。 */
  width: "wide" | "medium" | "narrow" | "none";
  width_label: string;
  /** 财务代理评分（0–100）。 */
  score: number;
  /** 相对同行基准的优势信号。 */
  signals: string[];
  /** 识别到的护城河来源代理。 */
  sources: string[];
  /** 结构性侵蚀信号（喂 M9 风险）。 */
  erosion_signals: string[];
  /** 周期属性备注（不喂 M9）。 */
  cycle_notes: string[];
  summary: string;
  degraded: boolean;
}

// 静态行业基准（行业中位数代理），与 EconSwarm PEER_BENCHMARKS 对齐。
const MOAT_BENCHMARKS: Record<
  BusinessType,
  {
    label: string;
    roe_median: number;
    margin_median: number | null;
    debt_median: number | null;
    margin_key: "gross" | "net";
  }
> = {
  consumer_monopoly: {
    label: "消费垄断",
    roe_median: 18,
    margin_median: 45,
    debt_median: 0.4,
    margin_key: "gross",
  },
  growth: {
    label: "成长",
    roe_median: 12,
    margin_median: 30,
    debt_median: 0.45,
    margin_key: "gross",
  },
  cyclical: {
    label: "周期",
    roe_median: 8,
    margin_median: 20,
    debt_median: 0.55,
    margin_key: "gross",
  },
  financial: {
    label: "金融",
    roe_median: 10,
    margin_median: 30,
    debt_median: null,
    margin_key: "net",
  },
  asset_based: {
    label: "资产型",
    roe_median: 6,
    margin_median: 25,
    debt_median: 0.5,
    margin_key: "gross",
  },
  stable_dividend: {
    label: "高分红稳定",
    roe_median: 12,
    margin_median: 30,
    debt_median: 0.4,
    margin_key: "gross",
  },
};

const MOAT_TIER_BANDS: [number, MoatAnalysis["width"], string][] = [
  [70, "wide", "宽"],
  [50, "medium", "中"],
  [30, "narrow", "窄"],
];

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
}

/**
 * M5 护城河财务代理评级（规则层移植，零 LLM）。
 *
 * 相对行业基准的 ROE/利润率/杠杆相对评分 + ROE 稳定性加成 + 侵蚀趋势扣分 → 宽度档位。
 * 注意：这是「财务代理评级」，非最终护城河结论（品牌/网络效应等定性来源需 LLM，LingWu 暂不做）。
 */
export function analyzeMoat(input: {
  businessType: BusinessType;
  roe: number | null;
  gross_margin: number | null;
  net_margin: number | null;
  debt_to_assets: number | null;
  /** 近 10 年 ROE 序列（年报，倒序：最新在前）。 */
  roeHistory: number[];
}): MoatAnalysis {
  const { businessType, roe, gross_margin, net_margin, debt_to_assets, roeHistory } = input;
  const bench = MOAT_BENCHMARKS[businessType];
  const marginKey = bench.margin_key;
  const marginValue = marginKey === "net" ? net_margin : gross_margin;

  // 数据完全缺失 → 降级
  if (roe === null && marginValue === null && debt_to_assets === null) {
    return {
      width: "none",
      width_label: "无",
      score: 0,
      signals: [],
      sources: [],
      erosion_signals: [],
      cycle_notes: [],
      summary: "财务数据缺失，无法进行护城河代理评级。",
      degraded: true,
    };
  }

  let score = 0;
  const signals: string[] = [];

  // 1) ROE 相对同行
  if (roe !== null) {
    const diff = roe - bench.roe_median;
    if (diff >= 8) score += 35;
    else if (diff >= 3) score += 28;
    else if (diff >= -3) score += 18;
    else if (diff >= -8) score += 8;
    signals.push(
      `ROE ${roe.toFixed(1)}% vs ${bench.label}行业中位 ${bench.roe_median}%（${diff >= 0 ? "+" : ""}${diff.toFixed(1)}pct）`,
    );
    // ROE 稳定性加成（只给不弱于同行的公司）
    if (roeHistory.length >= 3 && diff >= 0) {
      const m = mean(roeHistory);
      const cv = m !== 0 ? stdev(roeHistory) / Math.abs(m) : 0;
      if (cv <= 0.15) {
        score += 10;
        signals.push("ROE 稳定（变异系数 ≤0.15）");
      } else if (cv <= 0.3) {
        score += 5;
        signals.push("ROE 波动可控");
      }
    }
  }

  // 2) 利润率相对同行（金融用净利率口径）
  if (marginValue !== null && bench.margin_median !== null) {
    const diff = marginValue - bench.margin_median;
    if (diff >= 15) score += 30;
    else if (diff >= 5) score += 22;
    else if (diff >= -5) score += 12;
    signals.push(
      `利润率 ${marginValue.toFixed(1)}% vs ${bench.label}行业中位 ${bench.margin_median}%（${diff >= 0 ? "+" : ""}${diff.toFixed(1)}pct）`,
    );
  }

  // 3) 杠杆相对同行（金融杠杆天然高，跳过）
  if (debt_to_assets !== null && bench.debt_median !== null) {
    const ratio = debt_to_assets / bench.debt_median;
    if (ratio <= 0.6) score += 15;
    else if (ratio <= 0.9) score += 10;
    else if (ratio <= 1.1) score += 5;
    signals.push(
      `杠杆 ${debt_to_assets.toFixed(2)} vs ${bench.label}行业中位 ${bench.debt_median}（比值 ${ratio.toFixed(2)}）`,
    );
  }

  // 4) 侵蚀趋势扣分
  const erosionSignals: string[] = [];
  const cycleNotes: string[] = [];
  const isCyclical = businessType === "cyclical";
  if (roeHistory.length >= 2) {
    const m = mean(roeHistory);
    if (roeHistory[0] < m - 5) {
      const msg = `ROE 下滑：最新 ${roeHistory[0].toFixed(1)}% vs ${roeHistory.length} 期均值 ${m.toFixed(1)}%`;
      if (isCyclical) cycleNotes.push(msg);
      else erosionSignals.push(msg);
    }
  }
  if (roeHistory.length >= 3) {
    const m = mean(roeHistory);
    const cv = m !== 0 ? stdev(roeHistory) / Math.abs(m) : 0;
    if (cv > 0.5) {
      const msg = `盈利波动大（ROE 变异系数 ${cv.toFixed(2)}）`;
      if (isCyclical) cycleNotes.push(msg);
      else erosionSignals.push(msg);
    }
  }
  score -= Math.min(15, 8 * erosionSignals.length);

  score = Math.max(0, Math.min(100, score));
  const tier = MOAT_TIER_BANDS.find(([thr]) => score >= thr);
  const width = tier ? tier[1] : "none";
  const widthLabel = tier ? tier[2] : "无";

  // 识别护城河来源代理
  const sources: string[] = [];
  if (
    marginValue !== null &&
    bench.margin_median !== null &&
    marginValue >= bench.margin_median + 5
  ) {
    sources.push(
      `无形资产/定价权（利润率高于行业基准 ${(marginValue - bench.margin_median).toFixed(1)}pct）`,
    );
  }
  if (
    debt_to_assets !== null &&
    bench.debt_median !== null &&
    debt_to_assets <= bench.debt_median * 0.9 &&
    roe !== null &&
    roe >= bench.roe_median - 3
  ) {
    sources.push(`成本/规模优势（杠杆低于行业基准且 ROE 不弱于同行）`);
  }

  const summary = `护城河财务代理评级：${widthLabel}（${score.toFixed(0)}/100），基准=${bench.label}行业。此为相对行业基准的财务代理评级，非最终护城河结论。`;

  return {
    width,
    width_label: widthLabel,
    score: Number(score.toFixed(1)),
    signals,
    sources,
    erosion_signals: erosionSignals,
    cycle_notes: cycleNotes,
    summary,
    degraded: false,
  };
}
