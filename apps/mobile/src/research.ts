/**
 * 深度研究（F4）数据层。
 *
 * 后端 B5 契约：
 * - POST /api/research { symbol } → 201 AgentTask（kind=research，4 步 plan）
 * - GET  /api/agent/tasks/:id → { task, events, artifacts, files, browsers }
 * - GET  /api/research/:symbol → { report: ResearchReport | null }
 *
 * 报告字段为 snake_case；这里统一转换为驼峰视图模型，并对缺失字段做容错。
 */
import type { AgentArtifact, AgentTask, RunEvent } from "../../../packages/domain/src/agent";
import type { LingWuApi } from "./api";

export type ResearchMethod = "range_heuristic" | "price_band_heuristic";

export interface ResearchNews {
  title: string;
  url: string;
  excerpt?: string;
  publishedAt?: string;
}

export interface ResearchPeer {
  symbol: string;
  name?: string;
  price?: number;
  changePercent?: number;
  error?: string;
}

export interface ResearchValuation {
  method: ResearchMethod;
  current: number;
  low: number;
  mid: number;
  high: number;
  assumptions: string[];
  caveat: string;
}

export interface ResearchReport {
  id: string;
  symbolCode: string;
  title: string;
  companyOverview: string;
  financials: Record<string, unknown>;
  /** financials.unavailable：缺失字段名列表。 */
  unavailable: string[];
  /** 财务质量分析（M2 移植）。 */
  financialQuality?: FinancialQuality | null;
  /** 商业模式认知（M1 移植）。 */
  businessModel?: BusinessModelAnalysis | null;
  /** 护城河财务代理评级（M5 移植）。 */
  moat?: MoatAnalysis | null;
  /** 成长性分析（M3 移植）。 */
  growth?: GrowthAnalysis | null;
  /** 正常化增速（M3 移植，10 年财务 CAGR）。 */
  normalizedGrowth?: NormalizedGrowth | null;
  /** 治理分析（M6 移植）。 */
  governance?: GovernanceAnalysis | null;
  news: ResearchNews[];
  peers: ResearchPeer[];
  valuation?: ResearchValuation;
  /** 内在价值估算（M4 移植）。 */
  intrinsicValue?: IntrinsicValue | null;
  /** 市场情绪分位（M7 移植）。 */
  marketSentiment?: MarketSentiment | null;
  /** 安全边际（M8 移植）。 */
  safetyMargin?: SafetyMargin | null;
  /** 决策结论（M10 移植）。 */
  decision?: DecisionAnalysis | null;
  /** 监控规则（M11 移植）。 */
  monitor?: MonitorPlan | null;
  risks: string[];
  /** 结构化风险清单（M9 移植）。 */
  riskItems?: ResearchRiskItem[];
  generatedAt: string;
}

export interface FinancialQuality {
  quality_score: number | null;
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

/** 商业模式认知（M1 移植）。 */
export interface BusinessModelAnalysis {
  business_type: string;
  label: string;
  one_liner: string;
  understandability: string;
  industry: string;
  financial_subtype: "bank" | "broker" | "insurance" | "other";
  score: number;
  evidence: string[];
}

/** 护城河财务代理评级（M5 移植）。 */
export interface MoatAnalysis {
  width: "wide" | "medium" | "narrow" | "none";
  width_label: string;
  score: number;
  signals: string[];
  sources: string[];
  erosion_signals: string[];
  cycle_notes: string[];
  summary: string;
  degraded: boolean;
}

export interface GrowthAnalysis {
  growth_estimate: number | null;
  profit_growth: number | null;
  trend: "accelerating" | "stable" | "decelerating" | "unknown";
  prosperity: "boom" | "flat" | "decline" | "unknown";
  periods: number;
  summary: string;
  degraded: boolean;
}

/** 正常化增速（M3 移植）。 */
export interface NormalizedGrowth {
  revenue_cagr: number | null;
  eps_cagr: number | null;
  periods: number;
  avg_roe: number | null;
  degraded: boolean;
  summary: string;
}

/** 治理分析（M6 移植）。 */
export interface GovernanceAnalysis {
  pledge_ratio: number | null;
  top10_ratio: number | null;
  level: "low" | "medium" | "high" | "unknown";
  signals: string[];
  summary: string;
}

/** 决策结论（M10 移植）。 */
export interface DecisionAnalysis {
  dimensions: Record<string, number>;
  total: number;
  conclusion: string;
  position: number;
  decision_code: "buy" | "watch" | "avoid";
  blocked_by_veto: boolean;
  vetoed: string[];
  reasons: string[];
  degraded: boolean;
}

export interface SafetyMargin {
  current_price: number;
  intrinsic_low: number | null;
  intrinsic_mid: number | null;
  intrinsic_high: number | null;
  discount: number | null;
  mos_state: "attractive" | "fair" | "expensive" | "unavailable";
  buy_zone: number | null;
  sell_zone: number | null;
  note: string;
}

/** 内在价值估算（M4 移植）。 */
export interface IntrinsicValue {
  dcf: number | null;
  graham_number: number | null;
  relative_median_pe: number | null;
  pb_band: number | null;
  ddm: number | null;
  fair_value: { low: number; mid: number; high: number } | null;
  note: string;
}

/** 市场情绪分位（M7 移植）。 */
export interface MarketSentiment {
  pe_percentile: number | null;
  pb_percentile: number | null;
  pe_median: number | null;
  pb_median: number | null;
  samples: number;
  state: "undervalued" | "fair" | "overvalued" | "insufficient";
  note: string;
}

export interface ResearchRiskItem {
  source: string;
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  veto: boolean;
}

/** 监控规则（M11 移植）。 */
export interface MonitorRule {
  rule_type: string;
  trigger: string;
  message: string;
  severity: "info" | "warn" | "critical";
  source_module: string;
  action: "watch" | "alert" | "action";
}

/** 监控计划（M11 移植）。 */
export interface MonitorPlan {
  rules: MonitorRule[];
  score: number;
  dimensions: string[];
  summary: string;
}

export interface ResearchProgress {
  task: AgentTask;
  events: RunEvent[];
}

export const RESEARCH_TERMINAL: ReadonlyArray<AgentTask["status"]> = [
  "succeeded",
  "failed",
  "paused",
];

export function isResearchDone(task: AgentTask) {
  return RESEARCH_TERMINAL.includes(task.status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function strList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function parseValuation(value: unknown): ResearchValuation | undefined {
  if (!isRecord(value)) return undefined;
  const current = num(value.current);
  const low = num(value.low);
  const mid = num(value.mid);
  const high = num(value.high);
  if (current === undefined || low === undefined || mid === undefined || high === undefined)
    return undefined;
  return {
    method: value.method === "price_band_heuristic" ? "price_band_heuristic" : "range_heuristic",
    current,
    low,
    mid,
    high,
    assumptions: strList(value.assumptions),
    caveat: str(value.caveat) ?? "",
  };
}

export function parseResearchReport(payload: unknown): ResearchReport | undefined {
  if (!isRecord(payload)) return undefined;
  const record = isRecord(payload.report) ? payload.report : payload;
  if (!isRecord(record.sections)) return undefined;
  const sections = record.sections;
  const financials = isRecord(sections.financials) ? sections.financials : {};
  const news = Array.isArray(sections.news)
    ? sections.news.flatMap((item) =>
        isRecord(item) && typeof item.title === "string" && typeof item.url === "string"
          ? [
              {
                title: item.title,
                url: item.url,
                excerpt: str(item.excerpt),
                publishedAt: str(item.publishedAt) ?? str(item.published_at),
              },
            ]
          : [],
      )
    : [];
  const peers = Array.isArray(sections.peer_comparison)
    ? sections.peer_comparison.flatMap((item) => {
        if (!isRecord(item) || typeof item.symbol !== "string") return [];
        return [
          {
            symbol: item.symbol,
            name: str(item.name),
            price: num(item.price),
            changePercent: num(item.changePercent),
            error: str(item.error),
          },
        ];
      })
    : [];
  const symbolCode = str(record.symbol_code) ?? str(record.symbolCode) ?? "";
  return {
    id: str(record.id) ?? `research-${symbolCode}`,
    symbolCode,
    title: str(record.title) ?? symbolCode,
    companyOverview: str(sections.company_overview) ?? "",
    financials,
    unavailable: strList(financials.unavailable),
    financialQuality: parseFinancialQuality(sections.financial_quality),
    businessModel: parseBusinessModel(sections.business_model),
    moat: parseMoat(sections.moat),
    growth: parseGrowth(sections.growth),
    normalizedGrowth: parseNormalizedGrowth(sections.normalized_growth),
    governance: parseGovernance(sections.governance),
    news,
    peers,
    valuation: parseValuation(sections.valuation),
    intrinsicValue: parseIntrinsicValue(sections.intrinsic_value),
    marketSentiment: parseMarketSentiment(sections.market_sentiment),
    safetyMargin: parseSafetyMargin(sections.safety_margin),
    decision: parseDecision(sections.decision),
    monitor: parseMonitor(sections.monitor),
    risks: strList(sections.risks),
    riskItems: parseRiskItems(sections.risk_items),
    generatedAt: str(record.generated_at) ?? str(record.generatedAt) ?? new Date().toISOString(),
  };
}

function parseFinancialQuality(value: unknown): FinancialQuality | undefined {
  if (!isRecord(value)) return undefined;
  const tier = str(value.tier);
  return {
    quality_score: num(value.quality_score) ?? null,
    tier:
      tier === "high" || tier === "medium" || tier === "low" || tier === "unknown"
        ? tier
        : "unknown",
    roe_latest: num(value.roe_latest) ?? null,
    net_margin: num(value.net_margin) ?? null,
    gross_margin: num(value.gross_margin) ?? null,
    debt_to_assets: num(value.debt_to_assets) ?? null,
    ocf_to_np: num(value.ocf_to_np) ?? null,
    signals: Array.isArray(value.signals)
      ? value.signals.flatMap((s) =>
          isRecord(s) && typeof s.code === "string" && typeof s.label === "string"
            ? [
                {
                  code: s.code,
                  severity: (str(s.severity) as "high" | "medium" | "low") ?? "low",
                  label: s.label,
                },
              ]
            : [],
        )
      : [],
    summary: str(value.summary) ?? "",
    degraded: value.degraded === true,
  };
}

function parseBusinessModel(value: unknown): BusinessModelAnalysis | undefined {
  if (!isRecord(value)) return undefined;
  const subtype = str(value.financial_subtype);
  return {
    business_type: str(value.business_type) ?? "",
    label: str(value.label) ?? "",
    one_liner: str(value.one_liner) ?? "",
    understandability: str(value.understandability) ?? "",
    industry: str(value.industry) ?? "",
    financial_subtype:
      subtype === "bank" || subtype === "broker" || subtype === "insurance" || subtype === "other"
        ? subtype
        : "other",
    score: num(value.score) ?? 0,
    evidence: strList(value.evidence),
  };
}

function parseMoat(value: unknown): MoatAnalysis | undefined {
  if (!isRecord(value)) return undefined;
  const width = str(value.width);
  return {
    width:
      width === "wide" || width === "medium" || width === "narrow" || width === "none"
        ? width
        : "none",
    width_label: str(value.width_label) ?? "",
    score: num(value.score) ?? 0,
    signals: strList(value.signals),
    sources: strList(value.sources),
    erosion_signals: strList(value.erosion_signals),
    cycle_notes: strList(value.cycle_notes),
    summary: str(value.summary) ?? "",
    degraded: value.degraded === true,
  };
}

function parseGrowth(value: unknown): GrowthAnalysis | undefined {
  if (!isRecord(value)) return undefined;
  const trend = str(value.trend);
  const prosperity = str(value.prosperity);
  return {
    growth_estimate: num(value.growth_estimate) ?? null,
    profit_growth: num(value.profit_growth) ?? null,
    trend:
      trend === "accelerating" ||
      trend === "stable" ||
      trend === "decelerating" ||
      trend === "unknown"
        ? trend
        : "unknown",
    prosperity:
      prosperity === "boom" ||
      prosperity === "flat" ||
      prosperity === "decline" ||
      prosperity === "unknown"
        ? prosperity
        : "unknown",
    periods: num(value.periods) ?? 0,
    summary: str(value.summary) ?? "",
    degraded: value.degraded === true,
  };
}

function parseNormalizedGrowth(value: unknown): NormalizedGrowth | undefined {
  if (!isRecord(value)) return undefined;
  return {
    revenue_cagr: num(value.revenue_cagr) ?? null,
    eps_cagr: num(value.eps_cagr) ?? null,
    periods: num(value.periods) ?? 0,
    avg_roe: num(value.avg_roe) ?? null,
    degraded: value.degraded === true,
    summary: str(value.summary) ?? "",
  };
}

function parseGovernance(value: unknown): GovernanceAnalysis | undefined {
  if (!isRecord(value)) return undefined;
  const level = str(value.level);
  return {
    pledge_ratio: num(value.pledge_ratio) ?? null,
    top10_ratio: num(value.top10_ratio) ?? null,
    level:
      level === "low" || level === "medium" || level === "high" || level === "unknown"
        ? level
        : "unknown",
    signals: strList(value.signals),
    summary: str(value.summary) ?? "",
  };
}

function parseDecision(value: unknown): DecisionAnalysis | undefined {
  if (!isRecord(value)) return undefined;
  const code = str(value.decision_code);
  const dimensions: Record<string, number> = {};
  if (isRecord(value.dimensions)) {
    for (const [k, v] of Object.entries(value.dimensions)) {
      const n = num(v);
      if (n !== undefined) dimensions[k] = n;
    }
  }
  return {
    dimensions,
    total: num(value.total) ?? 0,
    conclusion: str(value.conclusion) ?? "",
    position: num(value.position) ?? 0,
    decision_code: code === "buy" || code === "watch" || code === "avoid" ? code : "avoid",
    blocked_by_veto: value.blocked_by_veto === true,
    vetoed: strList(value.vetoed),
    reasons: strList(value.reasons),
    degraded: value.degraded === true,
  };
}

function parseMonitor(value: unknown): MonitorPlan | undefined {
  if (!isRecord(value)) return undefined;
  const rules: MonitorRule[] = Array.isArray(value.rules)
    ? value.rules.flatMap((r) => {
        if (!isRecord(r)) return [];
        const severity = str(r.severity);
        const action = str(r.action);
        return [
          {
            rule_type: str(r.rule_type) ?? "",
            trigger: str(r.trigger) ?? "",
            message: str(r.message) ?? "",
            severity:
              severity === "info" || severity === "warn" || severity === "critical"
                ? severity
                : "info",
            source_module: str(r.source_module) ?? "",
            action:
              action === "alert" || action === "action" || action === "watch" ? action : "watch",
          },
        ];
      })
    : [];
  return {
    rules,
    score: num(value.score) ?? 0,
    dimensions: strList(value.dimensions),
    summary: str(value.summary) ?? "",
  };
}

function parseIntrinsicValue(value: unknown): IntrinsicValue | undefined {
  if (!isRecord(value)) return undefined;
  const fv = isRecord(value.fair_value)
    ? {
        low: num(value.fair_value.low),
        mid: num(value.fair_value.mid),
        high: num(value.fair_value.high),
      }
    : null;
  const fair =
    fv && fv.low !== undefined && fv.mid !== undefined && fv.high !== undefined
      ? { low: fv.low, mid: fv.mid, high: fv.high }
      : null;
  return {
    dcf: num(value.dcf) ?? null,
    graham_number: num(value.graham_number) ?? null,
    relative_median_pe: num(value.relative_median_pe) ?? null,
    pb_band: num(value.pb_band) ?? null,
    ddm: num(value.ddm) ?? null,
    fair_value: fair,
    note: str(value.note) ?? "",
  };
}

function parseMarketSentiment(value: unknown): MarketSentiment | undefined {
  if (!isRecord(value)) return undefined;
  const state = str(value.state);
  return {
    pe_percentile: num(value.pe_percentile) ?? null,
    pb_percentile: num(value.pb_percentile) ?? null,
    pe_median: num(value.pe_median) ?? null,
    pb_median: num(value.pb_median) ?? null,
    samples: num(value.samples) ?? 0,
    state:
      state === "undervalued" ||
      state === "fair" ||
      state === "overvalued" ||
      state === "insufficient"
        ? state
        : "insufficient",
    note: str(value.note) ?? "",
  };
}

function parseSafetyMargin(value: unknown): SafetyMargin | undefined {
  if (!isRecord(value)) return undefined;
  const mos = str(value.mos_state);
  return {
    current_price: num(value.current_price) ?? 0,
    intrinsic_low: num(value.intrinsic_low) ?? null,
    intrinsic_mid: num(value.intrinsic_mid) ?? null,
    intrinsic_high: num(value.intrinsic_high) ?? null,
    discount: num(value.discount) ?? null,
    mos_state:
      mos === "attractive" || mos === "fair" || mos === "expensive" || mos === "unavailable"
        ? mos
        : "unavailable",
    buy_zone: num(value.buy_zone) ?? null,
    sell_zone: num(value.sell_zone) ?? null,
    note: str(value.note) ?? "",
  };
}

function parseRiskItems(value: unknown): ResearchRiskItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.title !== "string") return [];
    return [
      {
        source: str(item.source) ?? "",
        severity: (str(item.severity) as "high" | "medium" | "low") ?? "low",
        title: item.title,
        detail: str(item.detail) ?? "",
        veto: item.veto === true,
      },
    ];
  });
}

/** POST /api/research：创建任务并立即返回（后台由耐久任务引擎执行）。 */
export function startResearch(api: LingWuApi, symbol: string): Promise<AgentTask> {
  return api.request<AgentTask>("/api/research", { symbol });
}

export function fetchResearchTask(
  api: LingWuApi,
  taskId: string,
): Promise<{ task: AgentTask; events: RunEvent[]; artifacts: AgentArtifact[] }> {
  return api.request(`/api/agent/tasks/${encodeURIComponent(taskId)}`);
}

/** GET /api/research/:symbol：最新一份已生成的研报（可能为 null）。 */
export async function fetchLatestReport(
  api: LingWuApi,
  symbol: string,
): Promise<ResearchReport | undefined> {
  const payload = await api.request<unknown>(`/api/research/${encodeURIComponent(symbol)}`);
  return parseResearchReport(payload);
}

/* 报告 HTML 页面的渲染放在 report-page.ts（agent-html 版式），这里只做数据层。 */
export { type ReportLabels, researchReportDocument } from "./report-page.ts";
