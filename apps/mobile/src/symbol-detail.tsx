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
import { ActivityIndicator, Linking, Platform, Pressable, View } from "react-native";
import type { AgentTask, Monitor, RunEvent } from "../../../packages/domain/src/agent";
import { useAgentWorkspace } from "./agent-workspace";
import type { LingWuApi } from "./api";
import { Text, TextInput } from "./app-text";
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
import { directionOf, formatPercent } from "./market-format";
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
import { QuoteCard } from "./quote-card";
import { availabilityFromQuote, useQuotes } from "./quotes";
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
import { localizedSymbolName } from "./symbol-names";
import { Toggle } from "./toggle";
import {
  Button,
  Card,
  colors,
  DisclaimerNote,
  ErrorNotice,
  marketDirectionColor,
  radius,
  SectionHeading,
  Sheet,
  s,
  space,
} from "./ui";
import { useWorkspace } from "./workspace";

const ALERT_TYPES: ReadonlyArray<{ id: ThresholdType; labelKey: TranslationKey }> = [
  { id: "PRICE_ABOVE", labelKey: "research.priceAbove" },
  { id: "PRICE_BELOW", labelKey: "research.priceBelow" },
  { id: "CHANGE_PCT", labelKey: "research.changePct" },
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
 * 财务明细：把研报 `financials.statements` 的原始查询结果排成
 * 「报表 → 报告期 → 指标」三段式，替代过去直接把整段 JSON 打印出来的做法。
 *
 * 每张报表一张带描边的卡片：卡片头是报表名，下面一期一行（左侧报告期，
 * 右侧指标按「名称 + 数值」的短标签横向换行排列），金额按语言量级收敛。
 */
function StatementsView({ view }: { view: StatementView }) {
  const { t } = useTranslation();
  return (
    <View style={{ gap: space.xs }}>
      <Text style={[s.small, { fontSize: 11, color: colors.faint }]}>
        {t("research.statementsAsOf", { date: view.asOf })}
      </Text>
      {view.datasets.map((dataset) => {
        const titleKey = statementDatasetKey(dataset.dataset);
        return (
          <View
            key={dataset.dataset}
            style={{
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.medium,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                paddingHorizontal: space.sm,
                paddingVertical: space.compact,
                backgroundColor: colors.surfaceSoft,
                borderBottomWidth: 1,
                borderBottomColor: colors.lineSoft,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 20,
                  fontWeight: "600",
                  color: colors.heading,
                }}
              >
                {titleKey ? t(titleKey) : dataset.dataset}
              </Text>
            </View>
            {dataset.periods.map((period, index) => (
              <View
                key={`${dataset.dataset}-${period.date}`}
                style={{
                  flexDirection: "row",
                  gap: space.sm,
                  paddingHorizontal: space.sm,
                  paddingVertical: space.xs,
                  borderTopWidth: index ? 1 : 0,
                  borderTopColor: colors.lineSoft,
                }}
              >
                <Text style={[s.small, s.metric, { width: 62, fontSize: 11 }]}>
                  {period.date || "—"}
                </Text>
                <View
                  style={{
                    flex: 1,
                    flexDirection: "row",
                    flexWrap: "wrap",
                    columnGap: space.sm,
                    rowGap: space.hairline,
                  }}
                >
                  {period.items.map((item) => (
                    <View key={item.key} style={{ flexDirection: "row", gap: space.xxs }}>
                      <Text style={[s.muted, { fontSize: 11 }]}>{statementItemLabel(item, t)}</Text>
                      <Text style={[s.metric, { fontSize: 11, color: colors.text }]}>
                        {formatStatementValue(item)}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}

/**
 * 研报内的二级小标题（概览 / 财务 / 同业对比 / 估值区间 …）。
 *
 * 用 12/20 w600 的深灰标题 + 一条细分隔线，把长报告切成可扫读的小节；
 * 首个条目不加分隔线，避免和报告抬头挤在一起。
 */
function SectionLabel({ children, first }: { children: string; first?: boolean }) {
  return (
    <View
      style={
        first
          ? { marginTop: space.sm }
          : {
              marginTop: space.xl,
              paddingTop: space.md,
              borderTopWidth: 1,
              borderTopColor: colors.lineSoft,
            }
      }
    >
      <Text
        style={{
          fontSize: 12,
          lineHeight: 20,
          fontWeight: "600",
          letterSpacing: 0.3,
          color: colors.heading,
          marginBottom: space.xs,
        }}
      >
        {children}
      </Text>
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
      <View style={[s.between, { gap: space.tight, marginBottom: space.xxs }]}>
        <Text style={[s.heading, { flex: 1 }]}>{report.title}</Text>
        <Text style={s.small}>{new Date(report.generatedAt).toLocaleDateString()}</Text>
      </View>
      <Text style={s.small}>
        {report.symbolCode} · {new Date(report.generatedAt).toLocaleString()}
      </Text>

      <SectionLabel first>{t("research.overview")}</SectionLabel>
      <Text style={s.text}>{report.companyOverview || "—"}</Text>

      <SectionLabel>{t("research.financials")}</SectionLabel>
      <View
        style={{
          borderWidth: 1,
          borderColor: colors.line,
          borderRadius: radius.medium,
          overflow: "hidden",
        }}
      >
        {visibleEntries.map(([key, value], index) => (
          <View
            key={key}
            style={[
              s.between,
              {
                paddingHorizontal: space.sm,
                minHeight: 34,
                borderTopWidth: index ? 1 : 0,
                borderTopColor: colors.lineSoft,
              },
            ]}
          >
            <Text style={[s.muted, { fontSize: 12 }]}>
              {FIN_KEYS[key] ? t(FIN_KEYS[key]) : key}
            </Text>
            <Text style={[s.metric, { fontSize: 12, color: colors.text }]}>
              {displayValue(value)}
            </Text>
          </View>
        ))}
      </View>
      {financialEntries.length > 6 && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowAllFields((current) => !current)}
          style={{ paddingVertical: 6 }}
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
        <View style={{ marginTop: 6, gap: space.xxs }}>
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

      <SectionLabel>{t("research.news")}</SectionLabel>
      {report.news.length ? (
        report.news.map((item) => (
          <Pressable
            key={item.url}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(item.url)}
            style={({ pressed }) => [
              {
                paddingVertical: space.xs,
                borderTopWidth: 1,
                borderTopColor: colors.lineSoft,
                gap: space.hairline,
              },
              pressed && { backgroundColor: colors.overlay1 },
            ]}
          >
            <Text style={[s.text, { fontSize: 13, color: colors.primaryStrong }]} numberOfLines={2}>
              {item.title}
            </Text>
            {!!item.publishedAt && <Text style={s.small}>{item.publishedAt}</Text>}
          </Pressable>
        ))
      ) : (
        <Text style={s.muted}>{t("research.noNews")}</Text>
      )}

      <SectionLabel>{t("research.peers")}</SectionLabel>
      {report.peers.length ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.line,
            borderRadius: radius.medium,
            overflow: "hidden",
          }}
        >
          <View
            style={[
              s.row,
              {
                paddingHorizontal: space.sm,
                minHeight: 32,
                backgroundColor: colors.surface,
              },
            ]}
          >
            <Text style={[s.small, { width: 86 }]}>{t("research.reportSymbol")}</Text>
            <Text style={[s.small, { flex: 1 }]}>{t("research.reportPeerName")}</Text>
            <Text style={[s.small, { width: 70, textAlign: "right" }]}>
              {t("research.finPrice")}
            </Text>
            <Text style={[s.small, { width: 64, textAlign: "right" }]}>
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
              <Text style={[s.text, { width: 86, fontSize: 12, fontWeight: "600" }]}>
                {peer.symbol}
              </Text>
              <Text style={[s.muted, { flex: 1, fontSize: 12 }]} numberOfLines={1}>
                {peer.name ?? "—"}
              </Text>
              <Text style={[s.metric, { width: 70, textAlign: "right", fontSize: 12 }]}>
                {displayValue(peer.price)}
              </Text>
              <Text
                style={[
                  s.metric,
                  {
                    width: 64,
                    textAlign: "right",
                    fontSize: 12,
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

      <SectionLabel>{t("research.valuation")}</SectionLabel>
      {valuation ? (
        <View style={{ gap: space.xs }}>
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
                  s.card,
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
                <Text style={s.small}>{item.label}</Text>
                {/* 估值是研报里最该被一眼抓住的数据：给到 18/26 数据字阶 */}
                <Text
                  style={[
                    s.metric,
                    { fontSize: 18, lineHeight: 26, fontWeight: "600", color: colors.text },
                  ]}
                >
                  {displayValue(item.value)}
                </Text>
              </View>
            ))}
          </View>
          {valuation.assumptions.length > 0 && (
            <View style={{ gap: space.xxs }}>
              <Text style={[s.small, { fontWeight: "600", color: colors.text }]}>
                {t("research.assumptions")}
              </Text>
              {valuation.assumptions.map((item) => (
                <Text key={item} style={s.small}>
                  · {item}
                </Text>
              ))}
            </View>
          )}
          {!!valuation.caveat && <Text style={s.small}>{valuation.caveat}</Text>}
        </View>
      ) : (
        <Text style={s.muted}>{t("research.noValuation")}</Text>
      )}

      <SectionLabel>{t("research.risks")}</SectionLabel>
      {report.risks.length ? (
        report.risks.map((risk) => (
          <Text key={risk} style={[s.text, { fontSize: 13 }]}>
            · {risk}
          </Text>
        ))
      ) : (
        <Text style={s.muted}>—</Text>
      )}

      <SectionLabel>{t("research.sources")}</SectionLabel>
      {report.news.length ? (
        report.news.map((item) => (
          <Pressable
            key={`src-${item.url}`}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(item.url)}
          >
            <Text style={[s.small, { color: colors.primaryStrong }]} numberOfLines={1}>
              {item.url}
            </Text>
          </Pressable>
        ))
      ) : (
        <Text style={s.muted}>{t("research.noNews")}</Text>
      )}

      {/* 报告底部动作组：与正文章节用 16px 拉开，避免和「来源」列表贴在一起 */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: space.tight,
          marginTop: space.md,
          paddingTop: space.md,
          borderTopWidth: 1,
          borderTopColor: colors.lineSoft,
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

  return (
    <Sheet title={`${symbol.code} · ${localizedSymbolName(symbol)}`} onClose={close} fullscreen>
      {/* 阅读型版面：桌面端限制栏宽并居中，避免整页被拉得过宽、行距拥挤 */}
      <View style={{ gap: space.xl, width: "100%", maxWidth: 840, alignSelf: "center" }}>
        {/* 标的焦点区：行情卡 + 主操作同属一组，组内 12、组外 24，确立页面第一层级 */}
        <View style={{ gap: space.sm }}>
          <QuoteCard
            symbol={{
              code: symbol.code,
              name: localizedSymbolName(symbol),
              market: symbol.market,
            }}
            availability={availability}
            size="standard"
            onRetry={retry}
          />

          {/* 主操作：研究 / 追问是一等动作；移除列表是破坏性操作，用自动左边距推到行尾与主操作拉开 */}
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              gap: space.tight,
            }}
          >
            <Button primary icon={Sparkles} busy={starting} onPress={() => void runResearch()}>
              {starting ? t("research.starting") : t("research.start")}
            </Button>
            <Button
              icon={MessageCircle}
              onPress={() => {
                close();
                // 只预填提问，用户确认后再发送。
                prefillPrompt(t("research.askPrompt", { code: symbol.code }));
              }}
            >
              {t("research.askAgent")}
            </Button>
            {!!watchlist?.id && (
              <Button
                small
                danger
                icon={Trash2}
                hitSlop={6}
                style={{ marginLeft: "auto" }}
                onPress={() => {
                  removeSymbol(api, watchlist.id, symbol.code);
                  notify(t("research.removedFromList", { name: watchlist.name }));
                  close();
                }}
              >
                {t("research.removeFromList", { name: watchlist.name })}
              </Button>
            )}
          </View>
        </View>

        {!!researchError && <ErrorNotice error={t("research.startFailed")} />}
        {failed && <ErrorNotice error={t("research.taskFailed")} />}

        {(running || (task && task.status === "succeeded" && !report)) && task && (
          <Card>
            <SectionHeading title={t("research.progressTitle")} />
            <ResearchProgress task={task} events={events} />
          </Card>
        )}

        {/* 价格提醒：新建统一走「任务 → 定时 → 提醒」，这里列出该标的已设置的提醒任务 */}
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

        {/* 标的底座（WK-01）：一屏九类字段分区，缺失显示「待补」 */}
        <DossierSection api={api} symbolCode={symbol.code} />

        {/* 投资笔记（位于价格提醒之后、新闻之前） */}
        <SymbolNotesSection
          api={api}
          symbolCode={symbol.code}
          onOpenTheses={() => {
            setNotesIntent({ tab: "theses", symbol: symbol.code });
            close();
            navigate("notes");
          }}
        />
        {/* 财报解析（固定「对比上一期、未接一致预期」横幅） */}
        <FinancialsSection api={api} symbolCode={symbol.code} />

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
                    style={[s.text, { fontSize: 13, lineHeight: 20, color: colors.primaryStrong }]}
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
                  onPress={() => void runResearch()}
                >
                  {t("research.runResearch")}
                </Button>
              }
            />
          )}
        </DetailSection>

        {/* 公告（来自 /api/announcements，跨市场由服务端收敛来源） */}
        <FilingsSection api={api} symbolCode={symbol.code} />

        {/* 研报（F4）：放在 F3 内容之后，避免长表把提醒/新闻挤到折叠线下 */}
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

        <DisclaimerNote />
      </View>
    </Sheet>
  );
}
