/**
 * 标的底座视图（WK-01）：把散落的九类字段按「一只标的」收口到一屏。
 *
 * 对应 PRD §6 WK-01 验收：
 * - 九类字段分区，缺失分区显示「待补」（不是错误）；
 * - 非空字段显示来源，可点开的走链接；没有来源的标「待确认」。
 *
 * 数据来自 `GET /api/dossiers/:symbol`（服务端已由 Agent 填好候选值），
 * 这里只负责展示，以及「补齐」按钮触发 `POST /api/dossiers/:symbol/refresh`
 * 再次补齐仍为空的字段；已确认的字段不受影响。
 */
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, View } from "react-native";
import type {
  DossierFields,
  DossierSource,
  SymbolDossier,
} from "../../../packages/domain/src/dossier";
import type { LingWuApi } from "./api";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import type { TranslationKey } from "./i18n/locales/en";
import {
  CalendarDays,
  CircleDollarSign,
  ExternalLink,
  FileText,
  type IconComponent,
  IdCard,
  Lightbulb,
  Link2,
  Newspaper,
  RefreshCw,
  ShieldCheck,
  Target,
} from "./icons";
import { colors, radius, space } from "./theme";
import { Button, Card, Chip, ErrorNotice, SectionHeading, s } from "./ui";

/** 八类字段组（口径表是引用，另起一行）。 */
const FIELD_META: ReadonlyArray<{
  key: keyof DossierFields;
  label: TranslationKey;
  icon: IconComponent;
}> = [
  { key: "profile", label: "dossier.profile", icon: IdCard },
  { key: "financials", label: "dossier.financials", icon: FileText },
  { key: "valuation", label: "dossier.valuation", icon: CircleDollarSign },
  { key: "announcements", label: "dossier.announcements", icon: Newspaper },
  { key: "sources", label: "dossier.sources", icon: Link2 },
  { key: "views", label: "dossier.views", icon: Lightbulb },
  { key: "forecast", label: "dossier.forecast", icon: Target },
  { key: "events", label: "dossier.events", icon: CalendarDays },
];

/** 内容区宽度达到该值以上时启用多列网格；不足则退回单列（如手机）。 */
const GRID_MIN_WIDTH = 520;
/**
 * 三列网格下限：桌面浮层内容区约 1060px，窗口缩小或「预览面板」偏窄时也常有 700px 上下，
 * 定 640 让这些宽度都保持三列，避免九类字段回落成两列、把滚动拉长。
 */
const GRID_THREE_MIN_WIDTH = 640;
/** 网格的格子间距。 */
const GRID_GAP = space.sm;
/** 末行占位块的稳定 key：列数上限为三，最多补两个空位。 */
const GRID_SPACER_KEYS = ["grid-spacer-1", "grid-spacer-2"] as const;

/** 值是否为「非空」字段组（数组看长度，对象看键数）。 */
function isFilled(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** 来源标注的形状判定。 */
function isSource(value: unknown): value is DossierSource {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as DossierSource).label === "string"
  );
}

/** 公告自带 `source` / `url`，映射成统一来源标注。 */
function filingSource(item: unknown): DossierSource | null {
  if (typeof item !== "object" || item === null) return null;
  const record = item as { source?: unknown; url?: unknown };
  if (typeof record.source !== "string" || !record.source) return null;
  return { label: record.source, ...(typeof record.url === "string" ? { url: record.url } : {}) };
}

/**
 * 单个对象节点上标注的来源。
 * 优先级：对象**自带**的显式 `sources`（Agent 标注，如 `研报`）> 公告式的 `source`/`url`。
 * 显式来源优先，避免公告形状的 `source`（如财务底稿里的 `yahoo`）抢先覆盖真正的来源。
 */
function nodeSources(value: unknown): DossierSource[] {
  if (typeof value !== "object" || value === null) return [];
  const explicit = (value as { sources?: unknown }).sources;
  if (Array.isArray(explicit)) {
    const list = explicit.filter(isSource);
    if (list.length) return list;
  }
  if (isSource(value)) return [value];
  const filing = filingSource(value);
  if (filing) return [filing];
  return [];
}

/** 从一个字段组里捞出所有来源（数组逐项、对象自带 `sources`、公告 `source`/`url`）。 */
function rawSources(value: unknown): DossierSource[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => nodeSources(item));
  return nodeSources(value);
}

/** 渲染用的稳定 key：来源标签经收敛后唯一。 */
function sourceKey(source: DossierSource): string {
  return source.label;
}

/**
 * 捞出字段组里的来源，并**按标签收敛**：同一来源标签只出一个 chip。
 * 公告等数组字段往往每条各带一个不同 `url`，若按键 + 链接去重会刷出十几条同名 chip；
 * 收敛时优先保留带链接的那条，保证「可点开来源」不丢。
 */
function collectSources(value: unknown): DossierSource[] {
  const byLabel = new Map<string, DossierSource>();
  for (const source of rawSources(value)) {
    const existing = byLabel.get(source.label);
    if (!existing) byLabel.set(source.label, source);
    else if (!existing.url && source.url) byLabel.set(source.label, source);
  }
  return [...byLabel.values()];
}

/** 字段组的一行摘要（尽量短，明细留在来源里）。 */
function summaryOf(
  key: keyof DossierFields,
  value: unknown,
  t: (k: TranslationKey, p?: Record<string, string | number>) => string,
): string {
  if (Array.isArray(value)) {
    if (key === "announcements") return t("dossier.countAnnouncements", { count: value.length });
    if (key === "views") return t("dossier.countViews", { count: value.length });
    return t("dossier.countItems", { count: value.length });
  }
  if (key === "profile" && typeof value === "object" && value !== null) {
    const profile = value as { name?: string; sector?: string; market?: string };
    return [profile.name, profile.sector].filter(Boolean).join(" · ") || profile.market || "";
  }
  if (key === "valuation" && typeof value === "object" && value !== null)
    return t("dossier.countValuation", { count: Object.keys(value as object).length });
  return "";
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** 来源标签：有链接可点开，没有则纯展示。 */
function SourceChip({ source }: { source: DossierSource }) {
  if (!source.url) return <Chip variant="outline">{source.label}</Chip>;
  const url = source.url;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={source.label}
      onPress={() => void Linking.openURL(url)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: radius.full,
        borderWidth: 1,
        borderColor: colors.accentLine,
        backgroundColor: pressed ? colors.overlay1 : colors.sky,
      })}
    >
      <ExternalLink size={12} color={colors.link} />
      <Text style={[s.small, { color: colors.link }]}>{source.label}</Text>
    </Pressable>
  );
}

/** 九宫格里的一格：图标 + 名称 + 摘要 + 来源，供切行渲染复用。 */
type CellSpec = {
  key: string;
  icon: IconComponent;
  label: string;
  filled: boolean;
  summary: string;
  sources: DossierSource[];
};

/** 字段格：图标 + 名称 + 摘要 / 「待补」 + 来源 / 「待确认」。 */
function FieldCell({
  icon: Icon,
  label,
  filled,
  summary,
  sources,
}: {
  icon: IconComponent;
  label: string;
  filled: boolean;
  summary: string;
  sources: DossierSource[];
}) {
  const { t } = useTranslation();
  return (
    <View
      style={{
        flex: 1,
        flexDirection: "row",
        alignItems: "flex-start",
        gap: space.xs,
        paddingHorizontal: space.xs,
        paddingVertical: space.xxs,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        borderRadius: radius.default,
        minWidth: 0,
      }}
    >
      <View
        style={[
          s.iconBox,
          {
            width: 24,
            height: 24,
            borderRadius: radius.default,
            backgroundColor: colors.sky,
            flexShrink: 0,
          },
        ]}
      >
        <Icon size={13} color={colors.primary} />
      </View>
      <View style={{ flex: 1, gap: space.xxs, minWidth: 0 }}>
        <View style={[s.between, { gap: space.xs }]}>
          <Text style={[s.text, { fontWeight: "500" }]} numberOfLines={1}>
            {label}
          </Text>
          {filled ? (
            !!summary && <Text style={s.small}>{summary}</Text>
          ) : (
            <Chip variant="secondary">{t("dossier.empty")}</Chip>
          )}
        </View>
        {filled && (
          <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
            {sources.length ? (
              sources.map((source) => <SourceChip key={sourceKey(source)} source={source} />)
            ) : (
              <Chip variant="secondary">{t("dossier.unconfirmed")}</Chip>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

/**
 * 标的底座区块：嵌在标的详情里，一屏看完九类字段。
 * 打开即自动建档并填候选（服务端行为），用户只需确认或点「补齐」。
 */
export function DossierSection({ api, symbolCode }: { api: LingWuApi; symbolCode: string }) {
  const { t } = useTranslation();
  const [dossier, setDossier] = useState<SymbolDossier>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // 用内容区真实宽度决定列数：宽屏三列、中屏双列，窄屏（手机）保持单列。
  const [contentWidth, setContentWidth] = useState(0);

  const load = useCallback(async () => {
    setError("");
    try {
      const payload = await api.request<SymbolDossier>(
        `/api/dossiers/${encodeURIComponent(symbolCode)}`,
      );
      setDossier(payload);
    } catch (loadError) {
      setError(messageOf(loadError, t("dossier.loadError")));
    } finally {
      setLoading(false);
    }
  }, [api, symbolCode, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      const payload = await api.request<SymbolDossier>(
        `/api/dossiers/${encodeURIComponent(symbolCode)}/refresh`,
        {},
      );
      setDossier(payload);
    } catch (refreshError) {
      setError(messageOf(refreshError, t("dossier.refreshError")));
    } finally {
      setRefreshing(false);
    }
  }

  const columns = contentWidth >= GRID_THREE_MIN_WIDTH ? 3 : contentWidth >= GRID_MIN_WIDTH ? 2 : 1;
  /**
   * 九类字段（八类 + 口径表）。
   * 先摊平成一维列表，再按列数手动切行——不用 `flexWrap` 是因为「固定像素列宽 + wrap」
   * 在容器宽度刚好整除时会被浏览器的亚像素舍入挤出第三格，看起来只剩两列。
   */
  const cells: CellSpec[] = dossier
    ? [
        ...FIELD_META.map((meta) => {
          const value = dossier.fields[meta.key];
          const filled = isFilled(value);
          return {
            key: meta.key,
            icon: meta.icon,
            label: t(meta.label),
            filled,
            summary: filled ? summaryOf(meta.key, value, t) : "",
            sources:
              filled && meta.key === "views"
                ? [{ label: t("dossier.sourceNotes") }]
                : collectSources(value),
          };
        }),
        // 口径表：引用（`houseRulesId`）而非复制，见 WK-05。
        {
          key: "houseRules",
          icon: ShieldCheck,
          label: t("dossier.houseRules"),
          filled: !!dossier.houseRulesId,
          summary: "",
          sources: [],
        },
      ]
    : [];
  // 按列数切行：每行固定 `columns` 格，最后一行的空格用占位撑住，保证列宽与上方一致。
  const rows: CellSpec[][] = [];
  for (let index = 0; index < cells.length; index += columns) {
    rows.push(cells.slice(index, index + columns));
  }

  return (
    <Card style={{ gap: space.sm }}>
      <SectionHeading
        title={t("dossier.title")}
        actions={
          <Button small icon={RefreshCw} busy={refreshing} onPress={() => void refresh()}>
            {t("dossier.refresh")}
          </Button>
        }
      />
      {loading ? (
        <ActivityIndicator color={colors.primary} />
      ) : !dossier ? (
        <ErrorNotice error={error || t("dossier.loadError")} />
      ) : (
        <View
          style={{ gap: space.sm }}
          onLayout={(event) => setContentWidth(event.nativeEvent.layout.width)}
        >
          {!!error && <ErrorNotice error={error} />}
          <View style={{ gap: columns > 1 ? GRID_GAP : space.xs }}>
            {rows.map((row) => (
              <View
                key={row[0].key}
                style={{ flexDirection: "row", alignItems: "stretch", gap: GRID_GAP }}
              >
                {row.map((cell) => (
                  <FieldCell
                    key={cell.key}
                    icon={cell.icon}
                    label={cell.label}
                    filled={cell.filled}
                    summary={cell.summary}
                    sources={cell.sources}
                  />
                ))}
                {GRID_SPACER_KEYS.slice(0, columns - row.length).map((key) => (
                  <View key={key} style={{ flex: 1 }} />
                ))}
              </View>
            ))}
          </View>
        </View>
      )}
    </Card>
  );
}
