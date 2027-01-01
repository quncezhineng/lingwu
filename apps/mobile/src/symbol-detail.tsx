/**
 * F3 标的详情 + F4 深度研究交互（全屏 Sheet）。
 *
 * F3：行情概览、近期新闻（来自最新研报）、公告占位、价格提醒入口与列表
 *     （新建统一在「任务 → 定时 → 提醒」完成，这里只列出该标的的提醒任务）、
 *     Agent 异动分析入口。
 * F4：POST /api/research 触发 → 轮询 /api/agent/tasks/:id 展示 4 步进度 →
 *     GET /api/research/:symbol 展示 6 模块研报 → 导出（Web 打印为 PDF）→ 追问。
 *     估值区强制标注「启发式区间估算，非 DCF 模型」；报告底部含来源与免责声明。
 */
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { type ReactNode, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  type TextStyle,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import type { AgentTask, Monitor, RunEvent } from "../../../packages/domain/src/agent";
import { useAgentWorkspace } from "./agent-workspace";
import type { LingWuApi } from "./api";
import { Text, TextInput } from "./app-text";
import { CandleChart, type CandleMode, CandlePeriodBar } from "./candle-chart";
import { type CandlePeriod, useCandles } from "./candles";
import { DossierSection } from "./dossier-view";
import { type FilingList, fetchFilings } from "./filings";
import {
  formatStatementValue,
  parseStatements,
  STATEMENT_DATASET_KEYS,
  STATEMENT_METRIC_KEYS,
  type StatementItem,
  type StatementView,
  statementDatasetKey,
  statementMetricKey,
} from "./financial-statements";
import { FinancialsSection } from "./financials-card";
import { useTranslation } from "./i18n";
import type { TranslationKey } from "./i18n/locales/en";
import {
  Check,
  ChevronRight,
  CircleX,
  FileText,
  MessageCircle,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from "./icons";
import { type Quote, removeSymbol, type SymbolMeta } from "./market";
import {
  currencySymbol,
  defaultCurrency,
  directionOf,
  formatPercent,
  formatPrice,
} from "./market-format";
import { monitorConditionText, monitorScheduleText } from "./monitor-text";
import { SymbolNotesSection } from "./note-ui";
import { setNotesIntent } from "./notes";
import { markNotificationRead } from "./notification-actions";
import {
  checkPriceAlert,
  deletePriceAlert,
  listPriceAlerts,
  type PriceAlertRecord,
  type ThresholdType,
  updatePriceAlert,
} from "./price-alerts";
import {
  availabilityFromQuote,
  formatAsOf,
  formatMarketCap,
  formatVolume,
  type QuoteAvailability,
  useQuotes,
} from "./quotes";
import {
  fetchLatestReport,
  fetchResearchTask,
  isResearchDone,
  type ReportLabels,
  type ResearchReport,
  researchReportDocument,
  startResearch,
} from "./research";
import { monitorsForSymbol } from "./symbol-monitors";
import { localizedPeerName, localizedSymbolName } from "./symbol-names";
import { breakpoints } from "./theme";
import { Toggle } from "./toggle";
import {
  Button,
  Card,
  colors,
  ErrorNotice,
  marketDirectionColor,
  radius,
  SectionHeading,
  Sheet,
  s,
  sizing,
  space,
  textScale,
} from "./ui";
import { useWorkspace } from "./workspace";

const ALERT_TYPES: ReadonlyArray<{ id: ThresholdType; labelKey: TranslationKey }> = [
  { id: "PRICE_ABOVE", labelKey: "research.priceAbove" },
  { id: "PRICE_BELOW", labelKey: "research.priceBelow" },
  { id: "CHANGE_PCT", labelKey: "research.changePct" },
];

/** 详情页 6 个分区标签：与 DetailTabBar 的渲染顺序一一对应。 */
type DetailTab = "quote" | "alerts" | "activity" | "research" | "dossier" | "notes";

const DETAIL_TABS: ReadonlyArray<{ id: DetailTab; labelKey: TranslationKey }> = [
  { id: "quote", labelKey: "research.tabQuote" },
  { id: "alerts", labelKey: "research.tabAlerts" },
  { id: "activity", labelKey: "research.tabActivity" },
  { id: "research", labelKey: "research.tabResearch" },
  { id: "dossier", labelKey: "research.tabDossier" },
  { id: "notes", labelKey: "research.tabNotes" },
];

const _MARKET_CHIP: Record<SymbolMeta["market"], TranslationKey> = {
  US: "markets.marketUS",
  CN: "markets.marketCN",
  HK: "markets.marketHK",
  ETF: "markets.marketETF",
  FUND: "markets.marketFund",
};

const REASON_KEYS: Record<string, TranslationKey> = {
  disabled: "research.checkDisabled",
  deduplicated: "research.checkDedup",
  quote_unavailable: "research.checkQuoteUnavailable",
  not_triggered: "research.checkNotTriggered",
};

/**
 * 财务字段名 → 本地化标题。
 *
 * 既用于「财务概览」的键值列表，也用于下方「本次未取到的字段」清单——
 * 两处都用同一张表，避免同一字段在页面里出现两种叫法。未登记的字段
 * 回退原始字段名（见 `finFieldLabel`）。
 */
const FIN_KEYS: Record<string, TranslationKey> = {
  price: "research.finPrice",
  previousClose: "research.finPreviousClose",
  change: "research.finChange",
  changePercent: "research.finChangePercent",
  dayHigh: "research.finDayHigh",
  dayLow: "research.finDayLow",
  volume: "research.finVolume",
  fiftyTwoWeekHigh: "research.fin52wHigh",
  fiftyTwoWeekLow: "research.fin52wLow",
  currency: "research.finCurrency",
  asOf: "research.finAsOf",
  source: "research.finSource",
  marketCap: "research.finMarketCap",
  peRatio: "research.finPeRatio",
  netIncome: "research.metricNetIncome",
  revenue: "research.metricRevenue",
};

/** 财务字段的展示名：已登记的字段走本地化标题，未登记的回退原始字段名。 */
function finFieldLabel(field: string, t: (key: TranslationKey) => string): string {
  const key = FIN_KEYS[field];
  return key ? t(key) : field;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function displayValue(value: unknown) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number")
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** 财务明细的指标展示名：长表用接口给的指标名，宽表按字段名查本地化标题。 */
function statementItemLabel(item: StatementItem, t: (key: TranslationKey) => string): string {
  if (item.indicator) return item.indicator;
  const key = statementMetricKey(item.key);
  return key ? t(key) : item.key;
}

/**
 * 研报排版令牌：把「标题层级 / 表格 / 面板」收敛成一组共用样式。
 *
 * 深度研究报告各处都用裸值会各写各的，这里统一到一套字号 / 字重 / 颜色，
 * 让「公司概览 → 相关资讯 → 估值参考 → 财务概览 → 同业对比 → 风险提示 → 数据来源」
 * 在同一节奏里呈现，重点一目了然、层级稳定可扫读。
 */
const reportType: Record<
  "title" | "section" | "sectionIndex" | "sub" | "body" | "th" | "tdLabel" | "tdValue",
  TextStyle
> = {
  /** 报告主标题：20/28 w600，正文以上最大一档。 */
  title: {
    fontSize: 20,
    lineHeight: 28,
    fontWeight: "600",
    letterSpacing: 0.2,
    color: colors.text,
  },
  /** 一级章节标题：15/22 w700，靠字号 + 字重压过正文。 */
  section: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
    letterSpacing: 0.2,
    color: colors.text,
  },
  /** 一级章节编号（01 / 02 …）：主色小字，与标题形成主次。 */
  sectionIndex: {
    fontSize: 11,
    lineHeight: 22,
    fontWeight: "700",
    letterSpacing: 0.5,
    color: colors.primaryStrong,
    fontVariant: ["tabular-nums"],
  },
  /** 二级小标题（利润表 / 资产负债表 / 假设 …）：13/20 w600。 */
  sub: { fontSize: 13, lineHeight: 20, fontWeight: "600", letterSpacing: 0.2, color: colors.text },
  /** 正文段落：14/24，长文按松行高换取阅读感。 */
  body: { fontSize: 14, lineHeight: 24, color: colors.text },
  /** 表格表头文字：11/17 w600 中性灰，弱于数据、强于说明。 */
  th: { fontSize: 11, lineHeight: 17, fontWeight: "600", letterSpacing: 0.3, color: colors.muted },
  /** 表格行内字段名：12 中性灰。 */
  tdLabel: { fontSize: 12, lineHeight: 19, color: colors.muted },
  /** 表格行内数值：12 w600 加深 + 等宽数字，便于纵向比对。 */
  tdValue: {
    fontSize: 12,
    lineHeight: 19,
    fontWeight: "600",
    color: colors.text,
    fontVariant: ["tabular-nums"],
  },
};

/** 表格 / 面板统一外框：1px 描边 + 8px 圆角 + 裁切内侧分隔线。 */
const reportFrame: ViewStyle = {
  borderWidth: 1,
  borderColor: colors.line,
  borderRadius: radius.medium,
  overflow: "hidden",
};

/** 表格行使用的细分隔线颜色（与表头的 lineSoft 一致）。 */
const reportRowDivider: ViewStyle = { borderTopWidth: 1, borderTopColor: colors.lineSoft };

/**
 * 财务明细：把研报 `financials.statements` 的原始查询结果排成
 * 「报表 → 报告期 → 指标」三段式，替代过去直接把整段 JSON 打印出来的做法。
 *
 * 每张报表一张带描边的卡片：卡片头是报表名，下面按报告期分组——报告期做二级
 * 小标题，指标一律排成「左字段名 / 右数值」的整行表格，和「财务概览」「同业对比」
 * 共用同一套表格样式，金额按语言量级收敛。
 */
function StatementsView({ view }: { view: StatementView }) {
  const { t } = useTranslation();
  return (
    <View style={{ gap: space.sm }}>
      <Text style={[s.small, { color: colors.faint, fontVariant: ["tabular-nums"] }]}>
        {t("research.statementsAsOf", { date: view.asOf })}
      </Text>
      {view.datasets.map((dataset) => {
        const titleKey = statementDatasetKey(dataset.dataset);
        // 展平成「报告期标题行 + 指标行」以便共用分隔线逻辑（首行不画线）。
        const rows: Array<{
          kind: "date" | "item";
          key: string;
          date?: string;
          item?: StatementItem;
        }> = [];
        for (const period of dataset.periods) {
          if (period.date) {
            rows.push({
              kind: "date",
              key: `${dataset.dataset}-${period.date}`,
              date: period.date,
            });
          }
          for (const item of period.items) {
            rows.push({
              kind: "item",
              key: `${dataset.dataset}-${period.date}-${item.key}`,
              item,
            });
          }
        }
        return (
          <View key={dataset.dataset} style={reportFrame}>
            <View
              style={{
                paddingHorizontal: space.sm,
                paddingVertical: space.compact,
                backgroundColor: colors.surfaceSoft,
                borderBottomWidth: 1,
                borderBottomColor: colors.lineSoft,
              }}
            >
              <Text style={reportType.sub}>{titleKey ? t(titleKey) : dataset.dataset}</Text>
            </View>
            {rows.map((row, index) =>
              row.kind === "date" ? (
                <View
                  key={row.key}
                  style={[
                    { paddingHorizontal: space.sm, paddingVertical: space.compact },
                    index ? reportRowDivider : null,
                  ]}
                >
                  <Text
                    style={[
                      reportType.th,
                      { color: colors.heading, fontVariant: ["tabular-nums"] },
                    ]}
                  >
                    {row.date}
                  </Text>
                </View>
              ) : (
                <View
                  key={row.key}
                  style={[
                    s.between,
                    { paddingHorizontal: space.sm, minHeight: 34, gap: space.xs },
                    index ? reportRowDivider : null,
                  ]}
                >
                  <Text style={[reportType.tdLabel, { flex: 1 }]} numberOfLines={1}>
                    {statementItemLabel(row.item as StatementItem, t)}
                  </Text>
                  <Text style={reportType.tdValue}>
                    {formatStatementValue(row.item as StatementItem)}
                  </Text>
                </View>
              ),
            )}
          </View>
        );
      })}
    </View>
  );
}

/**
 * 研报一级章节标题：`01 公司概览` 的「编号 + 标题」组合。
 *
 * 编号用主色等宽数字（`reportType.sectionIndex`）与标题拉开主次，标题用
 * 15/22 w700（`reportType.section`）稳稳压过正文；除首个章节外，各章节统一
 * 用「大留白 + 1px 分隔线」隔开，让「公司概览 → 相关资讯 → 估值参考 →
 * 财务概览 → 同业对比 → 风险提示 → 数据来源」一眼可扫读、可定位。
 */
function SectionLabel({
  children,
  no,
  first,
}: {
  children: string;
  /** 一级章节序号，渲染成 `01` / `02` …。 */
  no: number;
  first?: boolean;
}) {
  return (
    <View
      style={
        first
          ? { marginTop: space.md }
          : {
              marginTop: space.xl,
              paddingTop: space.md,
              borderTopWidth: 1,
              borderTopColor: colors.line,
            }
      }
    >
      <View style={[s.row, { gap: space.xs, marginBottom: space.sm }]}>
        <Text style={reportType.sectionIndex}>{String(no).padStart(2, "0")}</Text>
        <Text style={reportType.section}>{children}</Text>
      </View>
    </View>
  );
}

/**
 * 详情页分区：统一「16/24 区块标题 + 可选计数 + 右侧操作」的层级。
 *
 * 与「研究报告 / 投研笔记 / 财报解析」等模块共用同一套标题规范（SectionHeading），
 * 让整页的板块标题落在同一档字号与字重上，配合区块级间距形成稳定节奏。
 */
function DetailSection({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View>
      <SectionHeading title={title} count={count} actions={action} />
      {/* 标题自带 16 下留白，这里只负责「面板 + 提示 + 表单」这类多子元素之间的 10px 呼吸 */}
      <View style={{ gap: space.tight }}>{children}</View>
    </View>
  );
}

/**
 * 详情页标的焦点卡：以「身份 + 报价 + 关键元信息」三段建立第一层级。
 * 与自选列表复用的 QuoteCard 不同，这里按详情页宽度重新排布，
 * 让代码、公司名、大号价格与涨跌徽标各有稳定位置，不再挤在一行里。
 */
function SymbolHeroCard({
  symbol,
  availability,
  onRetry,
  actions,
  footerAction,
}: {
  symbol: SymbolMeta;
  availability: QuoteAvailability;
  onRetry?: () => void;
  /** 主操作（深度研究 / 追问）：并入价格区右下角，不再独占一整行挤占正文高度。 */
  actions?: ReactNode;
  /** 卡片底部的次级操作（如从自选移除）：与元信息同一行，靠右收尾。 */
  footerAction?: ReactNode;
}) {
  const { t, locale } = useTranslation();
  const { width: windowWidth } = useWindowDimensions();
  const displayName = localizedSymbolName(symbol);
  const [cardWidth, setCardWidth] = useState(0);
  const measure = (event: { nativeEvent: { layout: { width: number } } }) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setCardWidth((current) => (current === next ? current : next));
  };
  const stacked = cardWidth > 0 ? cardWidth < 620 : windowWidth < breakpoints.mobile;
  const compact = windowWidth >= breakpoints.mobile;

  // 加载 / 不可用态没有价格区可挂，主操作与次级操作统一落到卡片底部收尾。
  const fallbackActions =
    actions || footerAction ? (
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: space.tight,
        }}
      >
        {actions}
        {!!footerAction && <View style={{ marginLeft: "auto" }}>{footerAction}</View>}
      </View>
    ) : null;

  const body = (() => {
    if (availability.status === "loading") {
      return (
        <View style={{ gap: space.md }}>
          <View style={{ gap: space.md, paddingVertical: space.xxs }}>
            <View style={{ gap: space.xs }}>
              <View
                style={{
                  width: 60,
                  height: 18,
                  borderRadius: radius.small,
                  backgroundColor: colors.tertiary,
                }}
              />
              <View
                style={{
                  width: 128,
                  height: 30,
                  borderRadius: radius.small,
                  backgroundColor: colors.tertiary,
                }}
              />
            </View>
            <View
              style={{
                width: 168,
                height: 36,
                borderRadius: radius.small,
                backgroundColor: colors.tertiary,
              }}
            />
          </View>
          {fallbackActions}
        </View>
      );
    }

    const identity = (statusChip?: ReactNode) => (
      <View style={{ gap: space.hairline, maxWidth: stacked ? "100%" : "56%" }}>
        <View style={[s.row, { gap: space.xs, flexWrap: "wrap" }]}>
          <View style={s.chip}>
            <Text style={s.chipText}>{t(_MARKET_CHIP[symbol.market])}</Text>
          </View>
          {statusChip}
        </View>
        {/* 代码与公司名并排一行，省掉原来公司名独占的一行高度 */}
        <View style={[s.row, { alignItems: "baseline", gap: space.xs, flexWrap: "wrap" }]}>
          <Text style={[s.title, compact && { fontSize: 20, lineHeight: 28 }]} numberOfLines={1}>
            {symbol.code}
          </Text>
          <Text style={[textScale.markMedium, { color: colors.muted }]} numberOfLines={1}>
            {displayName}
          </Text>
        </View>
      </View>
    );

    if (availability.status === "unavailable") {
      return (
        <View style={{ gap: space.md }}>
          {identity()}
          <View style={[s.row, { gap: space.sm, flexWrap: "wrap" }]}>
            <Text style={[s.small, { color: colors.muted }]}>{t("quotes.unavailable")}</Text>
            {availability.retryable && onRetry && (
              <Pressable accessibilityRole="button" hitSlop={6} onPress={onRetry}>
                <Text style={[textScale.markMedium, { color: colors.primaryStrong }]}>
                  {t("quotes.retry")}
                </Text>
              </Pressable>
            )}
          </View>
          {fallbackActions}
        </View>
      );
    }

    const quote = availability.quote;
    const currency = quote.currency ?? defaultCurrency(symbol.market);
    const precision = quote.precision ?? (quote.price < 1 ? 4 : 2);
    const direction = directionOf(quote.changePercent ?? 0);
    const dayColor = marketDirectionColor(direction);
    const arrow = direction === "up" ? "▲" : direction === "down" ? "▼" : "—";
    const changeAmount =
      quote.change === undefined
        ? undefined
        : `${quote.change > 0 ? "+" : quote.change < 0 ? "-" : ""}${currencySymbol(currency)}${Math.abs(quote.change).toFixed(precision)}`;
    const time = formatAsOf(quote.asOf, locale);
    const volume = formatVolume(quote.volume, locale);
    const statusLabel = quote.stale
      ? t("quotes.delayed")
      : quote.pricing
        ? t(`quotes.pricing.${quote.pricing}`)
        : undefined;
    const statusChip = statusLabel ? (
      <View
        style={[
          s.chip,
          {
            backgroundColor: quote.stale ? colors.alertVolumeSurface : colors.surfaceSoft,
            borderColor: "transparent",
          },
        ]}
      >
        <Text style={[s.chipText, { color: quote.stale ? colors.alertVolumeText : colors.muted }]}>
          {statusLabel}
        </Text>
      </View>
    ) : undefined;
    const pillSurface =
      direction === "up"
        ? colors.marketUpSurface
        : direction === "down"
          ? colors.marketDownSurface
          : colors.surfaceSoft;
    const meta: Array<{ label: string; value: string }> = [];
    if (volume) meta.push({ label: t("research.finVolume"), value: volume });
    if (time?.label) meta.push({ label: t("research.finAsOf"), value: time.label });
    meta.push({ label: t("research.finCurrency"), value: currency });

    // 三项元信息不再独占带分隔线的底部整行：上移到「身份区」与「价格区」之间，
    // 宽屏时横向居中、窄屏折行后自然夹在两者中间，整体更紧凑。
    const metaGroup = (
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          alignSelf: stacked ? "flex-start" : "center",
          gap: space.sm,
        }}
      >
        {meta.map((item) => (
          <View key={item.label} style={{ gap: 0 }}>
            <Text style={[textScale.markSmall, { color: colors.muted }]}>{item.label}</Text>
            <Text style={[s.metric, textScale.bodySmall, { color: colors.text }]}>
              {item.value}
            </Text>
          </View>
        ))}
      </View>
    );

    // 两行紧凑布局：
    // 第 1 行 = 身份区（左）+「价格 · 涨跌 · 涨跌额」并排（右）；
    // 第 2 行 = 三项元信息（左）+ 主操作与「从自选移除」（右）。
    // 相比原先「价格区三行堆叠 + 底部独立整行」，整卡高度显著压缩。
    return (
      <View style={{ gap: space.xs }}>
        <View
          style={{
            flexDirection: stacked ? "column" : "row",
            alignItems: stacked ? "flex-start" : "flex-end",
            justifyContent: "space-between",
            gap: space.xs,
          }}
        >
          {identity(statusChip)}
          {/* 价格、涨跌徽标、涨跌额并排一行，省掉原本独立的涨跌行 */}
          <View
            style={[
              s.row,
              {
                flexWrap: "wrap",
                alignItems: "baseline",
                justifyContent: stacked ? "flex-start" : "flex-end",
                gap: space.tight,
              },
            ]}
          >
            <Text
              style={[
                s.metric,
                {
                  fontSize: compact ? 28 : 32,
                  lineHeight: compact ? 34 : 40,
                  fontWeight: "600",
                  color: colors.text,
                },
              ]}
            >
              {formatPrice(quote.price, currency, precision)}
            </Text>
            {quote.changePercent !== undefined && (
              <View
                style={[
                  s.row,
                  {
                    gap: space.xxs,
                    paddingHorizontal: space.tight,
                    paddingVertical: space.hairline,
                    borderRadius: radius.small,
                    backgroundColor: pillSurface,
                  },
                ]}
              >
                <Text
                  style={[
                    s.metric,
                    { fontSize: 14, lineHeight: 22, fontWeight: "600", color: dayColor },
                  ]}
                >
                  {arrow} {formatPercent(quote.changePercent)}
                </Text>
              </View>
            )}
            {!!changeAmount && (
              <Text
                style={[
                  s.metric,
                  { fontSize: 13, lineHeight: 20, fontWeight: "600", color: dayColor },
                ]}
              >
                {changeAmount}
              </Text>
            )}
          </View>
        </View>
        {/* 第 2 行：元信息居左，主操作与「从自选移除」居右，共用一行收尾 */}
        <View
          style={{
            flexDirection: stacked ? "column" : "row",
            flexWrap: "wrap",
            alignItems: stacked ? "flex-start" : "center",
            justifyContent: "space-between",
            gap: space.sm,
          }}
        >
          {metaGroup}
          <View
            style={[
              s.row,
              {
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: stacked ? "flex-start" : "flex-end",
                gap: space.xs,
                marginLeft: stacked ? 0 : "auto",
              },
            ]}
          >
            {actions}
            {footerAction}
          </View>
        </View>
      </View>
    );
  })();

  return (
    <View onLayout={measure}>
      {/* 保持与分区内容同宽，仅收紧内距以减少焦点卡高度。 */}
      <Card style={{ padding: compact ? space.sm : space.md, gap: space.xs }}>{body}</Card>
    </View>
  );
}

/**
 * 详情页分区标签栏：整条分段导航，选中态用蓝字 + 底部 2px 指示线表达，
 * 窄屏可横向滚动而不折行；选中态同时暴露给无障碍树。
 */
function DetailTabBar({
  active,
  onChange,
}: {
  active: DetailTab;
  onChange: (tab: DetailTab) => void;
}) {
  const { t } = useTranslation();
  return (
    <View
      style={{
        backgroundColor: colors.paper,
        borderRadius: radius.medium,
        borderWidth: 1,
        borderColor: colors.line,
        overflow: "hidden",
      }}
    >
      <ScrollView
        horizontal
        accessibilityRole="tablist"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ minWidth: "100%", flexDirection: "row" }}
      >
        {DETAIL_TABS.map((tab, index) => {
          const selected = tab.id === active;
          return (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => onChange(tab.id)}
              style={{
                flex: 1,
                minWidth: 68,
                minHeight: sizing.rowMd,
                paddingHorizontal: space.xs,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: selected ? colors.sky : "transparent",
                borderBottomWidth: 2,
                borderBottomColor: selected ? colors.primary : "transparent",
                borderRightWidth: index === DETAIL_TABS.length - 1 ? 0 : 1,
                borderRightColor: colors.lineSoft,
              }}
            >
              <Text
                style={{
                  fontSize: 13,
                  lineHeight: 20,
                  fontWeight: selected ? "600" : "500",
                  color: selected ? colors.primaryStrong : colors.muted,
                }}
              >
                {t(tab.labelKey)}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** 行情指标格：标签在上、数值在下，等宽对齐，避免长行里标签与数值忽远忽近。 */
function QuoteStat({
  label,
  value,
  color,
  tileWidth,
}: {
  label: string;
  value: string;
  color?: string;
  tileWidth: number;
}) {
  return (
    <View
      style={[
        {
          paddingHorizontal: space.sm,
          paddingVertical: space.tight,
          borderRadius: radius.default,
          backgroundColor: colors.surfaceSoft,
          gap: space.xxs,
        },
        tileWidth > 0 ? { width: tileWidth } : { flexGrow: 1, flexBasis: 140 },
      ]}
    >
      <Text style={[textScale.markMedium, { color: colors.muted }]} numberOfLines={1}>
        {label}
      </Text>
      <Text
        numberOfLines={1}
        style={[
          s.metric,
          { fontSize: 15, lineHeight: 22, fontWeight: "600", color: color ?? colors.text },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

/** 响应式指标网格：宽屏 4 列、中屏 3 列、窄屏 2 列，每格等宽对齐。 */
function QuoteMetricsGrid({
  items,
}: {
  items: Array<{ label: string; value?: string; color?: string }>;
}) {
  const [containerWidth, setContainerWidth] = useState(0);
  const measure = (event: { nativeEvent: { layout: { width: number } } }) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setContainerWidth((current) => (current === next ? current : next));
  };
  const columns = containerWidth >= 880 ? 4 : containerWidth >= 560 ? 3 : 2;
  const gap = space.xs;
  const tileWidth =
    containerWidth > 0 ? Math.floor((containerWidth - gap * (columns - 1)) / columns) : 0;
  const visible = items.filter((item) => item.value !== undefined);

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap }} onLayout={measure}>
      {visible.map((item) => (
        <QuoteStat
          key={item.label}
          label={item.label}
          value={item.value ?? "—"}
          color={item.color}
          tileWidth={tileWidth}
        />
      ))}
    </View>
  );
}

/**
 * 行情标签面板：指标网格与 K 线各自成卡，职责分明。
 * 指标全部直接取自行情源，缺失字段整格不渲染，不合成任何数据。
 */
function QuoteTabPanel({
  api,
  symbolCode,
  availability,
  market,
  onRetry,
}: {
  api: LingWuApi;
  symbolCode: string;
  availability: QuoteAvailability;
  market: SymbolMeta["market"];
  onRetry?: () => void;
}) {
  const { t, locale } = useTranslation();
  // K 线周期：默认日K；分时用折线，日/周/月叠加 MA5/10/20。
  const [period, setPeriod] = useState<CandlePeriod>("day");
  const { state: candleState, retry: retryCandles } = useCandles(api, symbolCode, period);
  const candleMode: CandleMode = period === "timeline" ? "line" : "candle";
  const showMA = period === "day" || period === "week" || period === "month";
  // 走势图按卡片实测宽度绘制，避免固定宽度在窄屏溢出。
  const [chartWidth, setChartWidth] = useState(0);
  const measureChart = (event: { nativeEvent: { layout: { width: number } } }) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setChartWidth((current) => (current === next ? current : next));
  };

  if (availability.status === "loading") {
    return (
      <Card style={{ alignItems: "center", gap: space.xs, paddingVertical: space.xl }}>
        <ActivityIndicator />
        <Text style={[s.small, { color: colors.muted }]}>{t("research.quoteTabEmpty")}</Text>
      </Card>
    );
  }

  if (availability.status === "unavailable") {
    return (
      <Card style={{ gap: space.sm }}>
        <Text style={[s.small, { color: colors.muted }]}>{t("quotes.unavailable")}</Text>
        {availability.retryable && onRetry && (
          <View style={{ flexDirection: "row" }}>
            <Button small icon={RefreshCw} hitSlop={6} onPress={onRetry}>
              {t("quotes.retry")}
            </Button>
          </View>
        )}
      </Card>
    );
  }

  const quote = availability.quote;
  const currency = quote.currency ?? defaultCurrency(market);
  const precision = quote.precision ?? (quote.price < 1 ? 4 : 2);
  const dayColor = marketDirectionColor(directionOf(quote.changePercent ?? 0));
  const weekColor = marketDirectionColor(directionOf(quote.weekChangePercent ?? 0));
  const changeText =
    quote.change === undefined
      ? undefined
      : `${quote.change > 0 ? "+" : quote.change < 0 ? "-" : ""}${currencySymbol(currency)}${Math.abs(quote.change).toFixed(precision)}`;
  const previousClose = quote.change === undefined ? undefined : quote.price - quote.change;

  const stats: Array<{ label: string; value?: string; color?: string }> = [
    {
      label: t("research.finPreviousClose"),
      value:
        previousClose === undefined ? undefined : formatPrice(previousClose, currency, precision),
    },
    { label: t("research.finChange"), value: changeText, color: dayColor },
    {
      label: t("research.finChangePercent"),
      value: quote.changePercent === undefined ? undefined : formatPercent(quote.changePercent),
      color: dayColor,
    },
    {
      label: t("research.finWeekChangePercent"),
      value:
        quote.weekChangePercent === undefined ? undefined : formatPercent(quote.weekChangePercent),
      color: weekColor,
    },
    {
      label: t("research.finVolumeRatio"),
      value: quote.volumeRatio === undefined ? undefined : quote.volumeRatio.toFixed(2),
    },
    { label: t("research.finMarketCap"), value: formatMarketCap(quote.marketCap, locale) },
    {
      label: t("research.finPeRatio"),
      value: quote.peTTM === undefined ? undefined : quote.peTTM.toFixed(2),
    },
    { label: t("research.finPb"), value: quote.pb === undefined ? undefined : quote.pb.toFixed(2) },
  ];

  return (
    <View style={{ gap: space.md }}>
      <Card style={{ gap: space.sm }}>
        <QuoteMetricsGrid items={stats} />
      </Card>

      {/* K 线：标题与周期切换同一行，蜡烛/均线/成交量在下方独立铺开 */}
      <Card style={{ gap: space.sm }}>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: space.xs,
          }}
        >
          <Text style={[textScale.titleSmall, { color: colors.heading }]}>
            {t("research.quoteTrend")}
          </Text>
          <CandlePeriodBar period={period} onChange={setPeriod} />
        </View>
        {candleState.status === "loading" && (
          <View style={{ alignItems: "center", paddingVertical: space.xxl }}>
            <ActivityIndicator />
          </View>
        )}
        {(candleState.status === "unavailable" || candleState.status === "empty") && (
          <View
            style={{
              alignItems: "center",
              gap: space.sm,
              paddingVertical: space.xl,
              borderRadius: radius.default,
              backgroundColor: colors.surfaceSoft,
            }}
          >
            <Text style={[s.small, { color: colors.muted }]}>
              {t(
                candleState.status === "unavailable"
                  ? "research.candleUnavailable"
                  : "research.candleEmpty",
              )}
            </Text>
            {candleState.status === "unavailable" && (
              <Button small icon={RefreshCw} hitSlop={6} onPress={retryCandles}>
                {t("quotes.retry")}
              </Button>
            )}
          </View>
        )}
        {candleState.status === "ready" && (
          <View onLayout={measureChart} style={{ width: "100%" }}>
            {chartWidth > 0 && (
              <CandleChart
                candles={candleState.candles}
                mode={candleMode}
                showMA={showMA}
                precision={precision}
                width={chartWidth}
                height={340}
              />
            )}
          </View>
        )}
      </Card>
    </View>
  );
}

/** 空态：浅底面板承载说明文字，与内容面板同一档圆角，避免整页只有几行裸文本。 */
function EmptyPanel({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <View
      style={{
        gap: space.sm,
        padding: space.md,
        borderRadius: radius.medium,
        borderWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.surface,
      }}
    >
      <Text style={[s.small, { lineHeight: 20 }]}>{text}</Text>
      {action}
    </View>
  );
}

/** 公告来源展示名：只认已知来源，未知来源原样展示来源标识。 */
const FILING_SOURCE_KEYS: Record<string, TranslationKey> = {
  financedb: "research.filingsSourceFinancedb",
  "sec-edgar": "research.filingsSourceSecEdgar",
};

/** 公告默认预览条数：超过即折叠，由「显示全部 / 收起」切换。 */
const FILINGS_PREVIEW = 6;

/** 公告加载骨架：三条浅灰占位条，避免空白面板在首屏闪一下。 */
function FilingsSkeleton() {
  return (
    <Card style={{ gap: space.xs }}>
      {[0, 1, 2].map((index) => (
        <View
          key={`filings-skeleton-${index}`}
          style={{
            width: index === 1 ? "72%" : "88%",
            height: 12,
            borderRadius: radius.small,
            backgroundColor: colors.tertiary,
            opacity: index === 1 ? 0.7 : 1,
          }}
        />
      ))}
    </Card>
  );
}

/**
 * 公告区块（F3）：加载骨架 / 列表 / 空态 / 失败 / 降级五种状态。
 *
 * 数据来自 `GET /api/announcements/:symbol`，A 股 / 美股 / 港股的来源差异由服务端收敛；
 * 这里只做展示，点击整行用系统浏览器打开原文链接（唯一出口，不镜像正文）。
 */
function FilingsSection({ api, symbolCode }: { api: LingWuApi; symbolCode: string }) {
  const { t } = useTranslation();
  const [data, setData] = useState<FilingList>();
  const [error, setError] = useState("");
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let active = true;
    setData(undefined);
    setError("");
    setShowAll(false);
    void fetchFilings(api, symbolCode)
      .then((list) => {
        if (active) setData(list);
      })
      .catch((err) => {
        if (active) setError(errorText(err));
      });
    return () => {
      active = false;
    };
  }, [api, symbolCode]);

  const filings = data?.filings ?? [];
  // 服务端回退过期缓存时会逐条标 stale；有任意一条即提示「可能延迟」。
  const degraded = filings.some((filing) => filing.stale);
  const sourceKey = data?.source ? FILING_SOURCE_KEYS[data.source] : undefined;
  // 默认只展示前若干条，避免长列表把页面撑高；超过预览条数才出现折叠按钮。
  const visibleFilings = showAll ? filings : filings.slice(0, FILINGS_PREVIEW);

  let body: ReactNode;
  if (error && !data) {
    body = <ErrorNotice error={t("research.filingsLoadFailed")} />;
  } else if (!data) {
    body = <FilingsSkeleton />;
  } else if (filings.length === 0) {
    body = (
      <EmptyPanel
        text={
          data.reason === "unavailable"
            ? t("research.filingsUnavailable")
            : t("research.filingsEmpty")
        }
      />
    );
  } else {
    body = (
      <>
        {degraded && (
          <View
            style={{
              paddingVertical: space.xs,
              paddingHorizontal: space.sm,
              borderRadius: radius.small,
              backgroundColor: colors.surface,
            }}
          >
            <Text style={s.small}>{t("research.filingsDegraded")}</Text>
          </View>
        )}
        <Card style={{ paddingVertical: space.hairline }}>
          {visibleFilings.map((filing, index) => (
            <Pressable
              key={filing.id}
              accessibilityRole="link"
              disabled={!filing.url}
              onPress={() => void Linking.openURL(filing.url)}
              style={({ pressed }) => [
                {
                  paddingVertical: space.sm,
                  gap: space.xxs,
                  borderTopWidth: index ? 1 : 0,
                  borderTopColor: colors.lineSoft,
                },
                pressed && { opacity: 0.7 },
              ]}
            >
              <Text
                style={[s.text, { fontSize: 13, lineHeight: 20, color: colors.primaryStrong }]}
                numberOfLines={2}
              >
                {filing.title}
              </Text>
              <Text style={s.small}>
                {filing.publishedAt}
                {filing.category ? ` · ${filing.category}` : ""}
              </Text>
            </Pressable>
          ))}
        </Card>
        {filings.length > FILINGS_PREVIEW && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowAll((current) => !current)}
            style={{ paddingVertical: 6 }}
          >
            <Text style={[s.small, { color: colors.primaryStrong, fontWeight: "600" }]}>
              {showAll
                ? t("research.filingsShowLess")
                : t("research.filingsShowAll", { count: filings.length })}
            </Text>
          </Pressable>
        )}
        {!!data.source && (
          <Text style={s.small}>
            {t("research.filingsSourceLabel", {
              source: sourceKey ? t(sourceKey) : data.source,
            })}
          </Text>
        )}
      </>
    );
  }

  return (
    <DetailSection title={t("research.filingsSection")} count={filings.length || undefined}>
      {body}
    </DetailSection>
  );
}

/** 价格提醒行：类型/阈值 + 开关 + 检查 + 删除。 */
function AlertRow({
  alert,
  first,
  busy,
  confirming,
  onToggle,
  onCheck,
  onEdit,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  alert: PriceAlertRecord;
  first?: boolean;
  busy: boolean;
  confirming: boolean;
  onToggle: (enabled: boolean) => void;
  onCheck: () => void;
  onEdit: () => void;
  onRequestDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  const { t } = useTranslation();
  const label =
    alert.threshold_type === "CHANGE_PCT"
      ? `${t("research.changePct")} ${alert.threshold_value}%`
      : `${t(alert.threshold_type === "PRICE_ABOVE" ? "research.priceAbove" : "research.priceBelow")} ${alert.threshold_value}`;
  return (
    <View
      style={{
        borderTopWidth: first ? 0 : 1,
        borderTopColor: colors.lineSoft,
        paddingVertical: space.sm,
        gap: space.compact,
      }}
    >
      <View style={[s.row, { gap: space.xs }]}>
        <Pressable accessibilityRole="button" onPress={onEdit} style={{ flex: 1, minWidth: 0 }}>
          <Text style={[s.text, { fontSize: 14, fontWeight: "600" }]}>{label}</Text>
          <Text style={s.small}>
            {t("research.intervalLabel")} {alert.interval_minutes}
            {alert.last_checked_at
              ? ` · ${t("research.lastChecked", {
                  time: new Date(alert.last_checked_at).toLocaleTimeString(),
                })}`
              : ""}
          </Text>
        </Pressable>
        <Toggle
          value={alert.enabled}
          disabled={busy}
          onValueChange={onToggle}
          label={t("research.enabled")}
        />
      </View>
      {confirming ? (
        <View style={{ gap: space.xs }}>
          <Text style={[s.small, { color: colors.danger, fontWeight: "600" }]}>
            {t("research.deleteConfirm")}
          </Text>
          <View style={[s.row, { gap: space.xs }]}>
            <Button small danger busy={busy} hitSlop={6} icon={Trash2} onPress={onConfirmDelete}>
              {t("research.deleteConfirmAction")}
            </Button>
            <Button small hitSlop={6} onPress={onCancelDelete}>
              {t("research.cancel")}
            </Button>
          </View>
        </View>
      ) : (
        <View style={[s.row, { gap: space.xs }]}>
          <Button small busy={busy} hitSlop={6} onPress={onCheck} icon={RefreshCw}>
            {t("research.checkNow")}
          </Button>
          <Button small danger hitSlop={6} icon={Trash2} onPress={onRequestDelete}>
            {t("research.deleteAlert")}
          </Button>
        </View>
      )}
    </View>
  );
}

/** 提醒任务行：标题 + 触发条件与频率，点击打开对应任务。 */
function ReminderRow({ monitor, onOpen }: { monitor: Monitor; onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={monitor.title}
      onPress={onOpen}
      style={({ pressed }) => [
        s.row,
        {
          minHeight: 44,
          gap: space.tight,
          paddingVertical: space.tight,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <View style={{ flex: 1, minWidth: 0, gap: space.xxs }}>
        <Text numberOfLines={1} style={[s.text, { fontSize: 14, fontWeight: "600" }]}>
          {monitor.title}
        </Text>
        <Text numberOfLines={1} style={s.small}>
          {monitorConditionText(monitor, t)} · {monitorScheduleText(monitor, t)}
        </Text>
      </View>
      <ChevronRight size={14} color={colors.faint} />
    </Pressable>
  );
}

function ReportView({
  report,
  onExport,
  onFollowUp,
  onRerun,
  rerunBusy,
}: {
  report: ResearchReport;
  onExport: () => void;
  onFollowUp: () => void;
  onRerun: () => void;
  rerunBusy: boolean;
}) {
  const { t } = useTranslation();
  const [showAllFields, setShowAllFields] = useState(false);
  // 财务明细是嵌套结构，单独排版；键值列表只留行情类标量字段。
  const statements = parseStatements(report.financials);
  const financialEntries = Object.entries(report.financials).filter(
    ([key, value]) =>
      key !== "unavailable" && key !== "statements" && value !== null && value !== undefined,
  );
  const visibleEntries = showAllFields ? financialEntries : financialEntries.slice(0, 6);
  const valuation = report.valuation;
  const heuristic =
    valuation?.method === "range_heuristic" || valuation?.method === "price_band_heuristic";
  return (
    <View style={{ gap: space.xxs }}>
      {/* 报告抬头：主标题独占一行（20/28 w600），代码与生成时间作为一行淡色元信息，
          底部用 1px 分隔线与正文切分，确立「报告头 → 正文章节」的第一层结构。 */}
      <View
        style={{
          gap: space.xs,
          paddingBottom: space.md,
          borderBottomWidth: 1,
          borderBottomColor: colors.line,
        }}
      >
        <View style={[s.between, { gap: space.tight, alignItems: "baseline" }]}>
          <Text style={[reportType.title, { flex: 1 }]}>{report.title}</Text>
          <Text style={[s.small, { color: colors.faint, fontVariant: ["tabular-nums"] }]}>
            {new Date(report.generatedAt).toLocaleDateString()}
          </Text>
        </View>
        <Text style={[s.small, { color: colors.faint, fontVariant: ["tabular-nums"] }]}>
          {report.symbolCode} · {new Date(report.generatedAt).toLocaleString()}
        </Text>
      </View>

      <SectionLabel no={1} first>
        {t("research.overview")}
      </SectionLabel>
      <Text style={reportType.body}>{report.companyOverview || "—"}</Text>

      <SectionLabel no={2}>{t("research.news")}</SectionLabel>
      {report.news.length ? (
        <View style={reportFrame}>
          {report.news.map((item, index) => (
            <Pressable
              key={item.url}
              accessibilityRole="link"
              onPress={() => void Linking.openURL(item.url)}
              style={({ pressed }) => [
                { paddingHorizontal: space.sm, paddingVertical: space.tight, gap: space.xxs },
                index ? reportRowDivider : null,
                pressed && { backgroundColor: colors.overlay1 },
              ]}
            >
              <Text
                style={[
                  reportType.body,
                  { fontSize: 13, lineHeight: 20, color: colors.primaryStrong },
                ]}
                numberOfLines={2}
              >
                {item.title}
              </Text>
              {!!item.publishedAt && (
                <Text style={[reportType.th, { fontVariant: ["tabular-nums"] }]}>
                  {item.publishedAt}
                </Text>
              )}
            </Pressable>
          ))}
        </View>
      ) : (
        <Text style={s.muted}>{t("research.noNews")}</Text>
      )}

      <SectionLabel no={3}>{t("research.valuation")}</SectionLabel>
      {valuation ? (
        <View style={{ gap: space.sm }}>
          {heuristic && (
            <View
              style={[
                s.row,
                {
                  gap: space.compact,
                  alignSelf: "flex-start",
                  paddingHorizontal: space.tight,
                  paddingVertical: space.xxs,
                  borderRadius: radius.full,
                  backgroundColor: colors.alertVolumeSurface,
                },
              ]}
            >
              <Text style={{ fontSize: 11, fontWeight: "600", color: colors.alertVolumeText }}>
                {t("research.heuristic")}
              </Text>
            </View>
          )}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.tight }}>
            {[
              { label: t("research.current"), value: valuation.current },
              { label: t("research.low"), value: valuation.low },
              { label: t("research.mid"), value: valuation.mid },
              { label: t("research.high"), value: valuation.high },
            ].map((item) => (
              <View
                key={item.label}
                style={[
                  reportFrame,
                  {
                    flexGrow: 1,
                    minWidth: 132,
                    padding: space.sm,
                    gap: space.xxs,
                    backgroundColor: colors.surface,
                    borderColor: colors.line,
                  },
                ]}
              >
                <Text style={reportType.th}>{item.label}</Text>
                {/* 估值是研报里最该被一眼抓住的数据：给到 18/26 w700 数据字阶 */}
                <Text
                  style={[
                    s.metric,
                    { fontSize: 18, lineHeight: 26, fontWeight: "700", color: colors.text },
                  ]}
                >
                  {displayValue(item.value)}
                </Text>
              </View>
            ))}
          </View>
          {valuation.assumptions.length > 0 && (
            <View style={{ gap: space.xs, paddingTop: space.xxs }}>
              <Text style={reportType.sub}>{t("research.assumptions")}</Text>
              {valuation.assumptions.map((item) => (
                <Text key={item} style={[reportType.body, { fontSize: 13, lineHeight: 21 }]}>
                  · {item}
                </Text>
              ))}
            </View>
          )}
          {!!valuation.caveat && (
            <Text style={[s.small, { color: colors.faint, lineHeight: 19 }]}>
              {valuation.caveat}
            </Text>
          )}
        </View>
      ) : (
        <Text style={s.muted}>{t("research.noValuation")}</Text>
      )}

      <SectionLabel no={4}>{t("research.financials")}</SectionLabel>
      <View style={reportFrame}>
        {visibleEntries.map(([key, value], index) => (
          <View
            key={key}
            style={[
              s.between,
              {
                paddingHorizontal: space.sm,
                minHeight: 34,
                gap: space.xs,
                borderTopWidth: index ? 1 : 0,
                borderTopColor: colors.lineSoft,
              },
            ]}
          >
            <Text style={[reportType.tdLabel, { flex: 1 }]} numberOfLines={1}>
              {FIN_KEYS[key] ? t(FIN_KEYS[key]) : key}
            </Text>
            <Text style={reportType.tdValue}>{displayValue(value)}</Text>
          </View>
        ))}
      </View>
      {financialEntries.length > 6 && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowAllFields((current) => !current)}
          style={{ paddingVertical: space.compact }}
        >
          <Text style={[s.small, { color: colors.primaryStrong, fontWeight: "600" }]}>
            {showAllFields
              ? t("research.showLess")
              : t("research.showAll", { count: financialEntries.length })}
          </Text>
        </Pressable>
      )}
      {statements && <StatementsView view={statements} />}
      {report.unavailable.length > 0 && (
        <View style={{ marginTop: space.xxs, gap: space.xxs }}>
          {/* 字段名换成可读标题（总市值 / 市盈率 …），并在下一行说明含义：
              这是数据源未覆盖、本次没取到的指标，不代表报告出错。 */}
          <Text style={[s.small, { color: colors.muted }]}>
            {`${t("research.unavailable")} · ${report.unavailable
              .map((field) => finFieldLabel(field, t))
              .join("、")}`}
          </Text>
          <Text style={[s.small, { color: colors.faint }]}>{t("research.unavailableHint")}</Text>
        </View>
      )}

      <SectionLabel no={5}>{t("research.peers")}</SectionLabel>
      {report.peers.length ? (
        <View style={reportFrame}>
          <View
            style={[
              s.row,
              {
                paddingHorizontal: space.sm,
                minHeight: 32,
                backgroundColor: colors.surfaceSoft,
                borderBottomWidth: 1,
                borderBottomColor: colors.lineSoft,
              },
            ]}
          >
            <Text style={[reportType.th, { width: 86 }]}>{t("research.reportSymbol")}</Text>
            <Text style={[reportType.th, { flex: 1 }]}>{t("research.reportPeerName")}</Text>
            <Text style={[reportType.th, { width: 70, textAlign: "right" }]}>
              {t("research.finPrice")}
            </Text>
            <Text style={[reportType.th, { width: 64, textAlign: "right" }]}>
              {t("research.finChangePercent")}
            </Text>
          </View>
          {report.peers.map((peer, index) => (
            <View
              key={peer.symbol}
              style={[
                s.row,
                {
                  paddingHorizontal: space.sm,
                  minHeight: 34,
                  borderTopWidth: index ? 1 : 0,
                  borderTopColor: colors.lineSoft,
                },
              ]}
            >
              <Text style={[reportType.tdValue, { width: 86 }]}>{peer.symbol}</Text>
              <Text style={[reportType.tdLabel, { flex: 1 }]} numberOfLines={1}>
                {localizedPeerName(peer)}
              </Text>
              <Text style={[reportType.tdValue, { width: 70, textAlign: "right" }]}>
                {displayValue(peer.price)}
              </Text>
              <Text
                style={[
                  reportType.tdValue,
                  {
                    width: 64,
                    textAlign: "right",
                    color:
                      peer.changePercent === undefined
                        ? colors.faint
                        : marketDirectionColor(directionOf(peer.changePercent)),
                  },
                ]}
              >
                {peer.changePercent === undefined
                  ? (peer.error ?? "—")
                  : formatPercent(peer.changePercent)}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <Text style={s.muted}>{t("research.noPeers")}</Text>
      )}

      <SectionLabel no={6}>{t("research.risks")}</SectionLabel>
      {report.risks.length ? (
        <View style={[reportFrame, { paddingHorizontal: space.sm }]}>
          {report.risks.map((risk, index) => (
            <View
              key={risk}
              style={[
                s.row,
                {
                  alignItems: "flex-start",
                  gap: space.xs,
                  paddingVertical: space.tight,
                },
                index ? reportRowDivider : null,
              ]}
            >
              <Text
                style={[reportType.body, { fontSize: 13, lineHeight: 21, color: colors.muted }]}
              >
                ·
              </Text>
              <Text style={[reportType.body, { flex: 1, fontSize: 13, lineHeight: 21 }]}>
                {risk}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <Text style={s.muted}>—</Text>
      )}

      <SectionLabel no={7}>{t("research.sources")}</SectionLabel>
      {report.news.length ? (
        <View style={reportFrame}>
          {report.news.map((item, index) => (
            <Pressable
              key={`src-${item.url}`}
              accessibilityRole="link"
              onPress={() => void Linking.openURL(item.url)}
              style={({ pressed }) => [
                { paddingHorizontal: space.sm, paddingVertical: space.tight },
                index ? reportRowDivider : null,
                pressed && { backgroundColor: colors.overlay1 },
              ]}
            >
              <Text style={[reportType.tdLabel, { color: colors.primaryStrong }]} numberOfLines={1}>
                {item.url}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : (
        <Text style={s.muted}>{t("research.noNews")}</Text>
      )}

      {/* 报告底部动作组：与正文章节用 1px 分隔线 + 大留白拉开，避免和「来源」列表贴在一起 */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: space.tight,
          marginTop: space.xl,
          paddingTop: space.md,
          borderTopWidth: 1,
          borderTopColor: colors.line,
        }}
      >
        <Button icon={FileText} onPress={onExport}>
          {t("research.exportPdf")}
        </Button>
        <Button primary icon={MessageCircle} onPress={onFollowUp}>
          {t("research.followUp")}
        </Button>
        <Button icon={RefreshCw} busy={rerunBusy} onPress={onRerun}>
          {t("research.rerun")}
        </Button>
      </View>
    </View>
  );
}

function planTitle(title: string, t: (key: TranslationKey) => string) {
  const known: Record<string, TranslationKey> = {
    "Load market data": "research.stepLoadQuote",
    "Gather news and peer quotes": "research.stepGather",
    "Estimate a valuation range": "research.stepValuation",
    "Write the report": "research.stepWrite",
  };
  const key = known[title];
  return key ? t(key) : title;
}

function ResearchProgress({ task, events }: { task: AgentTask; events: RunEvent[] }) {
  const { t } = useTranslation();
  const stepEvents = events.filter((event) => event.kind === "step").slice(-3);
  return (
    <View style={{ gap: space.tight }}>
      {task.plan.map((step) => {
        const color =
          step.status === "succeeded"
            ? colors.success
            : step.status === "failed"
              ? colors.danger
              : step.status === "running"
                ? colors.primary
                : colors.faint;
        return (
          <View key={step.id} style={[s.row, { gap: 10, alignItems: "flex-start" }]}>
            <View style={{ width: 16, alignItems: "center", paddingTop: 3 }}>
              {step.status === "running" ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : step.status === "succeeded" ? (
                <Check size={14} strokeWidth={1.9} color={color} />
              ) : step.status === "failed" ? (
                <CircleX size={14} strokeWidth={1.9} color={color} />
              ) : (
                <View
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: 999,
                    borderWidth: 1.5,
                    borderColor: colors.lineStrong,
                  }}
                />
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[s.text, { fontSize: 13, color: colors.text }]}>
                {planTitle(step.title, t)}
              </Text>
              {!!step.detail && <Text style={s.small}>{step.detail}</Text>}
              <Text style={s.small}>
                {step.status === "running"
                  ? t("research.statusRunning")
                  : step.status === "succeeded"
                    ? t("research.statusSucceeded")
                    : step.status === "failed"
                      ? t("research.statusFailed")
                      : t("research.statusPending")}
              </Text>
            </View>
          </View>
        );
      })}
      {stepEvents.map((event) => (
        <Text key={event.id} style={s.small} numberOfLines={2}>
          · {event.title}
        </Text>
      ))}
    </View>
  );
}

export function SymbolDetailSheet({
  symbol,
  quote,
  watchlist,
}: {
  symbol: SymbolMeta;
  quote?: Quote;
  watchlist?: { id: string; name: string };
}) {
  const { api, close, prefillPrompt, navigate, notify, open, refresh, requestPriceReminder } =
    useWorkspace();
  const { t } = useTranslation();
  const { width: windowWidth } = useWindowDimensions();
  const { data: agentData, mutate } = useAgentWorkspace();
  const [alerts, setAlerts] = useState<PriceAlertRecord[]>();
  const [alertsError, setAlertsError] = useState("");
  const [alertBusyId, setAlertBusyId] = useState<string>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  // 仅用于编辑已有价格提醒；新建统一走「任务 → 定时 → 提醒」。
  const [form, setForm] = useState<{
    id: string;
    type: ThresholdType;
    threshold: string;
    interval: string;
    enabled: boolean;
  } | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  // 该标的的提醒任务：在「任务 → 定时 → 提醒」里创建，这里只负责列出。
  const reminders = monitorsForSymbol(agentData?.monitors ?? [], symbol);
  const [report, setReport] = useState<ResearchReport>();
  const [reportError, setReportError] = useState("");
  const [task, setTask] = useState<AgentTask>();
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [researchError, setResearchError] = useState("");
  const [starting, setStarting] = useState(false);
  // 详情页分区标签：默认落在行情页，深度研究等动作会主动切走。
  const [activeTab, setActiveTab] = useState<DetailTab>("quote");

  const { quotes, retry } = useQuotes(api, [symbol.code], { refreshMs: 60_000 });
  const fetched = quotes[symbol.code];
  const availability =
    fetched?.status === "ready"
      ? fetched
      : quote
        ? availabilityFromQuote(quote)
        : (fetched ?? { status: "loading" as const });

  async function loadAlerts(target = symbol.code) {
    setAlertsError("");
    try {
      const all = await listPriceAlerts(api);
      setAlerts(all.filter((alert) => alert.symbol_code === target));
      setConfirmDeleteId(undefined);
    } catch (error) {
      setAlertsError(errorText(error));
      setAlerts([]);
    }
  }

  useEffect(() => {
    void loadAlerts();
    void fetchLatestReport(api, symbol.code)
      .then((latest) => {
        setReport(latest);
        setReportError("");
      })
      .catch((error) => setReportError(errorText(error)));
  }, [api, symbol.code]);

  // 轮询研究任务直到终态。
  const taskId = task?.id;
  const taskStatus = task?.status;
  useEffect(() => {
    if (!taskId || !taskStatus || isResearchDone(task)) return;
    let active = true;
    const tick = async () => {
      try {
        const payload = await fetchResearchTask(api, taskId);
        if (!active) return;
        setTask(payload.task);
        setEvents(payload.events);
      } catch {
        // 轮询失败视为瞬时错误，下一轮继续。
      }
    };
    void tick();
    const timer = setInterval(tick, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, taskId, taskStatus]);

  // 任务成功后单独拉取研报，避免与轮询 effect 的清理竞争。
  useEffect(() => {
    if (task?.status !== "succeeded") return;
    let active = true;
    void fetchLatestReport(api, symbol.code)
      .then((latest) => {
        if (!active || !latest) return;
        setReport(latest);
        setReportError("");
        notify(t("research.reportReady"));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, task?.status, symbol.code]);

  async function runResearch() {
    setStarting(true);
    setResearchError("");
    try {
      const created = await startResearch(api, symbol.code);
      setTask(created);
      setEvents([]);
    } catch (error) {
      setResearchError(errorText(error));
    } finally {
      setStarting(false);
    }
  }

  function labelsForReport(): ReportLabels {
    return {
      disclaimer: t("ui.disclaimer"),
      sources: t("research.sources"),
      overview: t("research.overview"),
      financials: t("research.financials"),
      news: t("research.news"),
      peers: t("research.peers"),
      valuation: t("research.valuation"),
      risks: t("research.risks"),
      unavailable: t("research.unavailable"),
      heuristic: t("research.heuristic"),
      current: t("research.current"),
      low: t("research.low"),
      mid: t("research.mid"),
      high: t("research.high"),
      generatedAt: t("research.generatedAt"),
      noNews: t("research.noNews"),
      noPeers: t("research.noPeers"),
      noValuation: t("research.noValuation"),
      toc: t("research.reportToc"),
      print: t("research.reportPrint"),
      copyMarkdown: t("research.reportCopy"),
      copied: t("research.reportCopied"),
      summary: t("research.summary"),
      assumptions: t("research.assumptions"),
      caveat: t("research.reportCaveat"),
      position: t("research.position"),
      peerName: t("research.reportPeerName"),
      symbolColumn: t("research.reportSymbol"),
      fieldColumn: t("research.reportField"),
      valueColumn: t("research.reportValue"),
      colophon: t("research.reportColophon"),
      summaryInRange: t("research.summaryInRange"),
      summaryAboveHigh: t("research.summaryAboveHigh"),
      summaryBelowLow: t("research.summaryBelowLow"),
      summaryNoPrice: t("research.summaryNoPrice"),
      summaryCoverage: t("research.summaryCoverage"),
      summaryRisks: t("research.summaryRisks"),
      coverageNews: t("research.coverageNews"),
      coveragePeers: t("research.coveragePeers"),
      coverageMissing: t("research.coverageMissing"),
      // 财务字段、财务明细的报表名与指标名共用一张本地化标题表，
      // 避免报告与 App 里叫法不一致；HTML 侧按字段名直接查这张表。
      financialLabels: Object.fromEntries([
        ...Object.entries(FIN_KEYS).map(([key, translationKey]) => [key, t(translationKey)]),
        ...Object.entries(STATEMENT_DATASET_KEYS).map(([key, translationKey]) => [
          key,
          t(translationKey),
        ]),
        ...Object.entries(STATEMENT_METRIC_KEYS).map(([key, translationKey]) => [
          key,
          t(translationKey),
        ]),
      ]),
      statementsAsOf: t("research.statementsAsOf"),
      unavailableHint: t("research.unavailableHint"),
      // 移植 EconSwarm 的新增章节标题（暂用内联中文，后续可迁入 i18n）。
      financialQuality: "财务质量",
      businessModel: "商业模式",
      moat: "护城河",
      growth: "成长性",
      normalizedGrowth: "正常化增速",
      governance: "公司治理",
      intrinsicValue: "内在价值估算",
      marketSentiment: "市场情绪",
      safetyMargin: "安全边际",
      decision: "决策结论",
      monitor: "监控规则",
      riskItems: "风险清单",
    };
  }

  async function exportReport() {
    if (!report) return;
    const doc = researchReportDocument(report, labelsForReport());
    try {
      if (Platform.OS === "web") {
        const opened = (
          globalThis as unknown as {
            open?: (url: string, target: string) => Window | null;
          }
        ).open?.(
          URL.createObjectURL(new Blob([doc], { type: "text/html;charset=utf-8" })),
          "_blank",
        );
        if (!opened) {
          notify(t("research.exportUnsupported"));
          return;
        }
        const trigger = () => {
          try {
            opened.focus();
            opened.print();
          } catch {
            // 浏览器可能拦截自动打印；用户仍可手动打印。
          }
        };
        opened.addEventListener?.("load", trigger);
        setTimeout(trigger, 1200);
        notify(t("research.exportedPrint"));
        return;
      }
      const target = `${FileSystem.cacheDirectory}research-${report.symbolCode}-${Date.now()}.html`;
      await FileSystem.writeAsStringAsync(target, doc);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(target, { mimeType: "text/html", UTI: "public.html" });
        notify(t("research.exportedShare"));
      } else {
        notify(t("research.exportUnsupported"));
      }
    } catch {
      notify(t("research.exportUnsupported"));
    }
  }

  async function toggleAlert(alert: PriceAlertRecord, enabled: boolean) {
    setAlertBusyId(alert.id);
    try {
      await updatePriceAlert(api, alert.id, { enabled });
      await loadAlerts();
    } catch {
      notify(t("research.alertSaveError"));
    } finally {
      setAlertBusyId(undefined);
    }
  }

  async function removeAlert(alert: PriceAlertRecord) {
    setAlertBusyId(alert.id);
    try {
      await deletePriceAlert(api, alert.id);
      notify(t("research.alertDeleted"));
      await loadAlerts();
    } catch {
      notify(t("research.alertDeleteError"));
    } finally {
      setAlertBusyId(undefined);
    }
  }

  async function checkAlert(alert: PriceAlertRecord) {
    setAlertBusyId(alert.id);
    try {
      const result = await checkPriceAlert(api, alert.id);
      const key = result.triggered
        ? "research.checkTriggered"
        : (REASON_KEYS[result.reason ?? "not_triggered"] ?? "research.checkNotTriggered");
      notify(t(key));
      // 触发后后端已写入通知：用真实通知主键标记已读，并刷新未读角标。
      if (result.notificationId) {
        await markNotificationRead(mutate, result.notificationId).catch(() => undefined);
        void refresh().catch(() => undefined);
      }
      await loadAlerts();
    } catch {
      notify(t("research.alertSaveError"));
    } finally {
      setAlertBusyId(undefined);
    }
  }

  async function submitForm() {
    if (!form) return;
    const threshold = Number(form.threshold);
    const interval = Number(form.interval);
    if (!Number.isFinite(threshold) || threshold <= 0) {
      notify(t("research.thresholdInvalid"));
      return;
    }
    if (!Number.isInteger(interval) || interval < 1 || interval > 1440) {
      notify(t("research.intervalInvalid"));
      return;
    }
    setFormBusy(true);
    try {
      await updatePriceAlert(api, form.id, {
        threshold_type: form.type,
        threshold_value: threshold,
        interval_minutes: interval,
        enabled: form.enabled,
      });
      notify(t("research.alertSaved"));
      setForm(null);
      await loadAlerts();
    } catch {
      notify(t("research.alertSaveError"));
    } finally {
      setFormBusy(false);
    }
  }

  const running = !!task && !isResearchDone(task);
  const failed = task?.status === "failed";

  // 主操作：研究与追问是一等动作，直接挂在行情卡价格区的右下角；
  // 「从自选移除」降为卡片底部的文字型破坏性操作，避免另起一行挤压正文高度。
  const heroActions = (
    <>
      <Button
        primary
        size={windowWidth >= breakpoints.mobile ? "sm" : "default"}
        hitSlop={windowWidth >= breakpoints.mobile ? 8 : undefined}
        icon={Sparkles}
        busy={starting}
        onPress={() => {
          // 研究产物落在「研究」标签里，先切过去再发起，用户才能看到进度。
          setActiveTab("research");
          void runResearch();
        }}
      >
        {starting ? t("research.starting") : t("research.start")}
      </Button>
      <Button
        size={windowWidth >= breakpoints.mobile ? "sm" : "default"}
        hitSlop={windowWidth >= breakpoints.mobile ? 8 : undefined}
        icon={MessageCircle}
        onPress={() => {
          close();
          // 只预填提问，用户确认后再发送。
          prefillPrompt(t("research.askPrompt", { code: symbol.code }));
        }}
      >
        {t("research.askAgent")}
      </Button>
    </>
  );

  const heroFooter = watchlist?.id ? (
    <Pressable
      accessibilityRole="button"
      hitSlop={6}
      onPress={() => {
        removeSymbol(api, watchlist.id, symbol.code);
        notify(t("research.removedFromList", { name: watchlist.name }));
        close();
      }}
      style={({ pressed }) => [
        s.row,
        {
          gap: space.xxs,
          minHeight: windowWidth >= breakpoints.mobile ? sizing.controlSm : sizing.controlMd,
          paddingHorizontal: space.xs,
          borderRadius: radius.default,
          backgroundColor: pressed ? colors.errorSoft : "transparent",
        },
      ]}
    >
      <Trash2 size={13} color={colors.danger} />
      <Text style={[textScale.bodySmall, { color: colors.danger }]}>
        {t("research.removeFromList", { name: watchlist.name })}
      </Text>
    </Pressable>
  ) : undefined;

  return (
    <Sheet
      title={`${symbol.code} · ${localizedSymbolName(symbol)}`}
      onClose={close}
      fullscreen
      // 头部与标签栏常驻，由本组件自己管理分区内容的滚动区。
      scroll={false}
      // 详情页信息密度高：收紧内距和弹窗上下留白，把高度让给下方分区内容。
      dense
      tall
    >
      {/* 版面：桌面端占满外层浮层宽度的 90% 以上并居中，手机端铺满整屏 */}
      <View
        style={{
          flex: 1,
          width: "100%",
          maxWidth: windowWidth >= breakpoints.mobile ? "94%" : undefined,
          alignSelf: "center",
          gap: space.sm,
        }}
      >
        {/* 标的焦点卡：行情与主操作合成一块，不再让按钮独占一行 */}
        <SymbolHeroCard
          symbol={symbol}
          availability={availability}
          onRetry={retry}
          actions={heroActions}
          footerAction={heroFooter}
        />

        {/* 分区标签栏：常驻在头部之下，切换分区不丢失标的与行情上下文 */}
        <DetailTabBar active={activeTab} onChange={setActiveTab} />

        {/* 分区内容：只有这一层滚动，头部行情卡与标签栏保持可见 */}
        <ScrollView
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ gap: space.xl, paddingBottom: 0 }}
          showsVerticalScrollIndicator={false}
        >
          {/* 行情：行情源字段的信息网格，缺失字段整格不渲染 */}
          {activeTab === "quote" && (
            <DetailSection title={t("research.quoteTabTitle")}>
              <QuoteTabPanel
                api={api}
                symbolCode={symbol.code}
                availability={availability}
                market={symbol.market}
                onRetry={retry}
              />
            </DetailSection>
          )}

          {/* 研究：任务失败提示 + 研究进度 + 研报全文 */}
          {activeTab === "research" && (
            <>
              {!!researchError && <ErrorNotice error={t("research.startFailed")} />}
              {failed && <ErrorNotice error={t("research.taskFailed")} />}

              {(running || (task && task.status === "succeeded" && !report)) && task && (
                <Card>
                  <SectionHeading title={t("research.progressTitle")} />
                  <ResearchProgress task={task} events={events} />
                </Card>
              )}
            </>
          )}

          {/* 提醒：新建统一走「任务 → 定时 → 提醒」，这里列出该标的已设置的提醒任务 */}
          {activeTab === "alerts" && (
            <DetailSection
              title={t("research.alertsSection")}
              action={
                <Button
                  small
                  icon={Plus}
                  hitSlop={6}
                  onPress={() => requestPriceReminder(symbol, quote)}
                >
                  {t("research.addAlert")}
                </Button>
              }
            >
              {reminders.length ? (
                <Card style={{ paddingVertical: space.hairline }}>
                  {reminders.map((monitor) => (
                    <ReminderRow
                      key={monitor.id}
                      monitor={monitor}
                      onOpen={() => open({ type: "task", taskId: monitor.taskId })}
                    />
                  ))}
                </Card>
              ) : (
                <EmptyPanel text={t("research.noAlerts")} />
              )}
              {alertsError ? (
                <View style={{ gap: space.xs }}>
                  <ErrorNotice error={t("research.alertsError")} />
                  <Button small icon={RefreshCw} hitSlop={6} onPress={() => void loadAlerts()}>
                    {t("research.alertsRetry")}
                  </Button>
                </View>
              ) : alerts?.length ? (
                <Card style={{ paddingVertical: space.hairline }}>
                  {alerts.map((alert, index) => (
                    <AlertRow
                      key={alert.id}
                      alert={alert}
                      first={index === 0}
                      busy={alertBusyId === alert.id}
                      confirming={confirmDeleteId === alert.id}
                      onToggle={(enabled) => void toggleAlert(alert, enabled)}
                      onCheck={() => void checkAlert(alert)}
                      onRequestDelete={() => setConfirmDeleteId(alert.id)}
                      onConfirmDelete={() => {
                        setConfirmDeleteId(undefined);
                        void removeAlert(alert);
                      }}
                      onCancelDelete={() => setConfirmDeleteId(undefined)}
                      onEdit={() =>
                        setForm({
                          id: alert.id,
                          type: alert.threshold_type,
                          threshold: String(alert.threshold_value),
                          interval: String(alert.interval_minutes),
                          enabled: alert.enabled,
                        })
                      }
                    />
                  ))}
                </Card>
              ) : null}

              {form && (
                <Card style={{ gap: space.sm }}>
                  <Text style={s.heading}>{t("research.editAlert")}</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                    {ALERT_TYPES.map((option) => {
                      const selected = form.type === option.id;
                      return (
                        <Pressable
                          key={option.id}
                          accessibilityRole="radio"
                          accessibilityState={{ selected }}
                          onPress={() => setForm({ ...form, type: option.id })}
                          style={{
                            paddingHorizontal: space.sm,
                            minHeight: 34,
                            justifyContent: "center",
                            borderRadius: radius.full,
                            borderWidth: 1,
                            borderColor: selected ? colors.primary : colors.line,
                            backgroundColor: selected ? colors.sky : colors.paper,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: "600",
                              color: selected ? colors.primary : colors.muted,
                            }}
                          >
                            {t(option.labelKey)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View style={{ flexDirection: "row", gap: space.tight }}>
                    <View style={{ flex: 1, gap: space.compact }}>
                      <Text style={[s.small, { fontWeight: "600", color: colors.text }]}>
                        {t("research.thresholdLabel")}
                      </Text>
                      <TextInput
                        value={form.threshold}
                        onChangeText={(text) => setForm({ ...form, threshold: text })}
                        keyboardType="decimal-pad"
                        placeholder={form.type === "CHANGE_PCT" ? "5" : "200"}
                        placeholderTextColor={colors.faint}
                        accessibilityLabel={t("research.thresholdLabel")}
                        style={s.input}
                      />
                    </View>
                    <View style={{ flex: 1, gap: space.compact }}>
                      <Text style={[s.small, { fontWeight: "600", color: colors.text }]}>
                        {t("research.intervalLabel")}
                      </Text>
                      <TextInput
                        value={form.interval}
                        onChangeText={(text) => setForm({ ...form, interval: text })}
                        keyboardType="number-pad"
                        placeholder="15"
                        placeholderTextColor={colors.faint}
                        accessibilityLabel={t("research.intervalLabel")}
                        style={s.input}
                      />
                    </View>
                  </View>
                  <View style={[s.between, { minHeight: 40 }]}>
                    <Text style={[s.text, { fontSize: 14 }]}>{t("research.enabled")}</Text>
                    <Toggle
                      value={form.enabled}
                      onValueChange={(enabled) => setForm({ ...form, enabled })}
                      label={t("research.enabled")}
                    />
                  </View>
                  <View style={[s.row, { gap: space.tight }]}>
                    <Button primary busy={formBusy} onPress={() => void submitForm()}>
                      {t("research.save")}
                    </Button>
                    <Button onPress={() => setForm(null)}>{t("research.cancel")}</Button>
                  </View>
                </Card>
              )}
            </DetailSection>
          )}

          {/* 档案：标的底座（一屏九类字段分区，缺失显示「待补」）+ 财报解析 */}
          {activeTab === "dossier" && (
            <>
              <DossierSection api={api} symbolCode={symbol.code} />
              <FinancialsSection api={api} symbolCode={symbol.code} />
            </>
          )}

          {/* 笔记：投资笔记与观点记录 */}
          {activeTab === "notes" && (
            <SymbolNotesSection
              api={api}
              symbolCode={symbol.code}
              onOpenTheses={() => {
                setNotesIntent({ tab: "theses", symbol: symbol.code });
                close();
                navigate("notes");
              }}
            />
          )}

          {/* 动态：近期新闻（来自最新研报）+ 公告 */}
          {activeTab === "activity" && (
            <>
              {/* 近期新闻（来自最新研报） */}
              <DetailSection title={t("research.newsSection")}>
                {report?.news.length ? (
                  <Card style={{ paddingVertical: space.hairline }}>
                    {report.news.slice(0, 5).map((item, index) => (
                      <Pressable
                        key={`detail-news-${item.url}`}
                        accessibilityRole="link"
                        onPress={() => void Linking.openURL(item.url)}
                        style={({ pressed }) => [
                          {
                            paddingVertical: space.sm,
                            gap: space.xxs,
                            borderTopWidth: index ? 1 : 0,
                            borderTopColor: colors.lineSoft,
                          },
                          pressed && { opacity: 0.7 },
                        ]}
                      >
                        <Text
                          style={[
                            s.text,
                            { fontSize: 13, lineHeight: 20, color: colors.primaryStrong },
                          ]}
                          numberOfLines={2}
                        >
                          {item.title}
                        </Text>
                        {!!item.publishedAt && <Text style={s.small}>{item.publishedAt}</Text>}
                      </Pressable>
                    ))}
                  </Card>
                ) : (
                  <EmptyPanel
                    text={t("research.newsEmpty")}
                    action={
                      <Button
                        small
                        icon={Sparkles}
                        busy={starting}
                        hitSlop={6}
                        onPress={() => {
                          // 新闻依赖研报产物，发起研究后切到「研究」分区看进度。
                          setActiveTab("research");
                          void runResearch();
                        }}
                      >
                        {t("research.runResearch")}
                      </Button>
                    }
                  />
                )}
              </DetailSection>

              {/* 公告（来自 /api/announcements，跨市场由服务端收敛来源） */}
              <FilingsSection api={api} symbolCode={symbol.code} />
            </>
          )}

          {/* 研报全文（F4）：与研究进度同属「研究」分区 */}
          {activeTab === "research" && (
            <>
              {report && (
                <Card>
                  <SectionHeading title={t("research.reportTitle")} />
                  <ReportView
                    report={report}
                    onExport={() => void exportReport()}
                    onFollowUp={() => {
                      close();
                      prefillPrompt(t("research.followUpPrompt", { code: symbol.code }));
                    }}
                    onRerun={() => void runResearch()}
                    rerunBusy={starting}
                  />
                </Card>
              )}

              {!!reportError && !report && <ErrorNotice error={t("research.loadFailed")} />}
            </>
          )}
        </ScrollView>
      </View>
    </Sheet>
  );
}
