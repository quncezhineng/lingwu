/**
 * 财务明细（研报 `sections.financials.statements`）的解析与格式化。
 *
 * 服务端把 finance-db 的原始查询结果整体塞进研报（见
 * `apps/server/src/engine/research.ts` 的 `statements = { source, asOf, datasets }`），
 * 字段口径随市场不同：
 * - A 股：宽表，一行一个报告期，指标是并列的数值字段（revenue / n_income …）；
 * - 港/美股：长表，一行一个指标（ind_name / ind_value）。
 *
 * 这段结构过去被直接当作一个值渲染成 JSON，既读不懂也占屏；这里统一拆成
 * 「数据集 → 报告期 → 指标」三级视图，并给出数值的展示口径，让详情页与
 * 导出的报告页都能排成人类可读的表格。
 */
import type { TranslationKey } from "./i18n/locales/en";
import { activeLocaleTag } from "./i18n/translate.ts";

/** 指标数值的展示口径，决定格式化方式。 */
export type StatementValueKind = "money" | "percent" | "per_share" | "plain";

/** 一个报告期里的一个指标。 */
export interface StatementItem {
  /** 同一报告期内的唯一键：宽表用字段名，长表用指标名。 */
  key: string;
  /** 长表口径下的指标名；宽表为空，展示时按 `key` 查本地化标题。 */
  indicator?: string;
  value: number | string;
  kind: StatementValueKind;
}

/** 一个数据集下的一期数据。 */
export interface StatementPeriod {
  /** 报告期：`20260930` → `2026-09-30`；解析不出来时保留原始值。 */
  date: string;
  items: StatementItem[];
}

/** 一张财务报表（利润表 / 资产负债表 / 现金流量表 / 财务指标）。 */
export interface StatementDataset {
  /** 数据集名：`income` / `balancesheet` / `cashflow` / `fina_indicator`（港美股带市场前缀）。 */
  dataset: string;
  periods: StatementPeriod[];
}

/** 财务明细视图。 */
export interface StatementView {
  /** 最新报告期，用于「数据截至 …」。 */
  asOf: string;
  datasets: StatementDataset[];
}

/** 行内的元数据字段：不是指标，不进明细。 */
const META_FIELDS = new Set(["ts_code", "ann_date", "end_date", "name", "ind_type", "report_type"]);

/** 按比例展示的字段。 */
const PERCENT_FIELDS = new Set(["roe", "grossprofit_margin", "netprofit_margin", "debt_to_assets"]);

/** 按每股金额展示的字段。 */
const PER_SHARE_FIELDS = new Set(["basic_eps", "diluted_eps", "eps"]);

/** 数据集名（已剥市场前缀）→ 本地化标题 key。 */
export const STATEMENT_DATASET_KEYS: Record<string, TranslationKey> = {
  income: "research.statementIncome",
  balancesheet: "research.statementBalance",
  cashflow: "research.statementCashflow",
  fina_indicator: "research.statementIndicator",
};

/** 宽表指标字段 → 本地化标题 key。 */
export const STATEMENT_METRIC_KEYS: Record<string, TranslationKey> = {
  revenue: "research.metricRevenue",
  n_income: "research.metricNetIncome",
  basic_eps: "research.metricEps",
  total_assets: "research.metricTotalAssets",
  total_liab: "research.metricTotalLiab",
  total_hldr_eqy_exc_min_int: "research.metricEquity",
  n_cashflow_act: "research.metricOperatingCashflow",
  roe: "research.metricRoe",
  grossprofit_margin: "research.metricGrossMargin",
  netprofit_margin: "research.metricNetMargin",
  debt_to_assets: "research.metricDebtRatio",
};

/** 剥掉港美股数据集的市场前缀（`hk_income` → `income`）。 */
export function statementDatasetBase(dataset: string): string {
  return dataset.replace(/^(cn|hk|us)_/, "");
}

/** 数据集本地化标题 key；未登记的数据集返回 undefined，展示时回退原始名。 */
export function statementDatasetKey(dataset: string): TranslationKey | undefined {
  return STATEMENT_DATASET_KEYS[statementDatasetBase(dataset)];
}

/** 指标本地化标题 key；未登记的字段返回 undefined，展示时回退字段名。 */
export function statementMetricKey(field: string): TranslationKey | undefined {
  return STATEMENT_METRIC_KEYS[field];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 非空字符串；其余（含空串）返回 undefined。 */
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** 宽容地把接口里的数值字段（多数以字符串下发）转成 number。 */
function toNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** 报告期：`20260930` → `2026-09-30`；解析不出来时返回原始值。 */
function statementDate(value: unknown): string {
  if (typeof value !== "string") return "";
  const digits = value.replace(/\D/g, "");
  if (digits.length === 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  return value;
}

/** 一行数据 → 指标列表；长表（ind_name/ind_value）与宽表（并列数值字段）都覆盖。 */
function statementItems(row: Record<string, unknown>): StatementItem[] {
  const indicator = text(row.ind_name) ?? text(row.indicator);
  const indicatorValue = row.ind_value ?? row.indicator_value;
  if (indicator && indicatorValue !== undefined && indicatorValue !== null) {
    const parsed = toNumber(indicatorValue);
    if (parsed !== undefined) {
      return [{ key: indicator, indicator, value: parsed, kind: "plain" }];
    }
    const raw = text(indicatorValue);
    if (raw) return [{ key: indicator, indicator, value: raw, kind: "plain" }];
  }

  const items: StatementItem[] = [];
  for (const [field, value] of Object.entries(row)) {
    if (META_FIELDS.has(field)) continue;
    const parsed = toNumber(value);
    if (parsed === undefined) continue;
    items.push({
      key: field,
      value: parsed,
      kind: PERCENT_FIELDS.has(field)
        ? "percent"
        : PER_SHARE_FIELDS.has(field)
          ? "per_share"
          : "money",
    });
  }
  return items;
}

/**
 * 把 `financials.statements` 解析成「数据集 → 报告期 → 指标」。
 * 结构不符或没有任何可展示指标时返回 undefined（界面据此整块不渲染）。
 */
export function parseStatements(
  financials: Record<string, unknown> | undefined,
): StatementView | undefined {
  const statements =
    financials && isRecord(financials.statements) ? financials.statements : undefined;
  if (!statements) return undefined;

  const datasets: StatementDataset[] = [];
  const entries = Array.isArray(statements.datasets) ? statements.datasets : [];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.dataset !== "string") continue;
    const rows = Array.isArray(entry.rows) ? entry.rows : [];
    // 同一报告期的多行合并成一期：宽表一行一期，港美股长表一行一指标。
    const periods: StatementPeriod[] = [];
    const byDate = new Map<string, StatementPeriod>();
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const items = statementItems(row);
      if (items.length === 0) continue;
      const date = statementDate(row.end_date);
      let period = byDate.get(date);
      if (!period) {
        period = { date, items: [] };
        byDate.set(date, period);
        periods.push(period);
      }
      for (const item of items) {
        if (!period.items.some((existing) => existing.key === item.key)) period.items.push(item);
      }
    }
    if (periods.length > 0) datasets.push({ dataset: entry.dataset, periods });
  }
  if (datasets.length === 0) return undefined;
  return { asOf: statementDate(statements.asOf), datasets };
}

/**
 * 明细数值格式化：比例 / 每股固定两位小数；金额按语言量级收敛
 * （中文用「亿 / 万亿」，英文用「M / B」），避免出现 12 位数字。
 */
export function formatStatementValue(
  item: StatementItem,
  locale: string = activeLocaleTag(),
): string {
  if (typeof item.value === "string") return item.value;
  const value = item.value;
  if (item.kind === "percent") return `${value.toFixed(2)}%`;
  if (item.kind === "per_share") return value.toFixed(2);
  if (item.kind === "plain") {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  }

  const magnitude = Math.abs(value);
  if (locale.toLowerCase().startsWith("zh")) {
    if (magnitude >= 1e12) return `${(value / 1e12).toFixed(2)} 万亿`;
    if (magnitude >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`;
  } else {
    if (magnitude >= 1e9) return `${(value / 1e9).toFixed(2)} B`;
    if (magnitude >= 1e6) return `${(value / 1e6).toFixed(2)} M`;
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}
