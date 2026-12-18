import { type ReactNode, useState } from "react";
import { Platform, Pressable, type TextStyle, View } from "react-native";
import type { Workspace } from "../../../packages/domain/src";
import type { AgentSkill } from "./agent-space-model";
import type { AppConnectorView } from "./app-connectors";
import { Text, TextInput } from "./app-text";
import { getActiveLocale, useTranslation } from "./i18n";
import { tr } from "./i18n/translate";
import {
  Brain,
  CalendarDays,
  Check,
  FileText,
  FolderOpen,
  Globe2,
  type IconComponent,
  Link2,
  Mail,
  Search as SearchIcon,
  Sparkles,
  Terminal,
  X,
} from "./icons";
import { skillCatalog } from "./skill-catalog";
import {
  Button,
  colors,
  Empty,
  IconButton,
  radius,
  SectionHeading,
  Sheet,
  s,
  serviceBrands,
} from "./ui";

/** 无关键词时目录一次渲染的技能上限，避免把 180+ 条技能全部铺进滚动列表。 */
const SKILL_PAGE_SIZE = 80;

/** 技能网格列间距。 */
const OPTION_GRID_GAP = 8;

/** 列宽达到这个值才在格子里补一行说明；窄格子只留标题，避免被挤成省略号。 */
const OPTION_CELL_DETAIL_MIN_WIDTH = 240;

const noFocusRing =
  Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : undefined;

/** 输入区上方展示的已选技能 / 连接器。 */
export type ComposerSelection = { id: string; name: string };

export type ConnectorOption = {
  id: string;
  name: string;
  detail: string;
  connected: boolean;
  icon: IconComponent;
  /** 品牌色图标：与「所有技能与链接」模块同一套视觉，缺省回落 muted。 */
  iconColor?: string;
  /** 品牌色图标底：与「所有技能与链接」模块同一套视觉，缺省回落 surface。 */
  iconSurface?: string;
};

/**
 * 连接器当前保留展示的名单（内置连接器 id 与账户级应用连接器 slug 混排）。
 *
 * 「能力与市场 · 连接器」、对话底部的「选择连接器」弹层、Agent / 频道详情的「连接库」
 * 共用这一份名单：名单之外的连接器一律隐藏。隐藏只作用于展示层，不改动连接器数据，
 * 已建立的连接也不受影响，日后需要时把 slug 加回名单即可恢复。
 * 保留：Tushare、Tavily、FMP、盈米基金、同花顺、天眼查、企查查、东方财富妙想、
 * 新华财经、新浪财经智研、钉钉办公、钉钉文档、钉钉 AI 表格、用户文件、持仓台账、GitHub。
 *
 * 智能体电脑不是连接器：它由悬浮顶栏的「智能体电脑」入口统一承载，因此不在本名单内，
 * 上述三处连接器入口都不再展示它；其工具集由服务端对话 / 频道对话无条件挂载，功能不受影响。
 */
export const VISIBLE_CONNECTOR_IDS: readonly string[] = [
  "tushare",
  "tavily",
  "fmp",
  "yingmi",
  "hithink",
  "tianyancha",
  "qcc",
  "eastmoney",
  "xinhua-finance",
  "sina-finance",
  "dingtalk",
  "dingdoc",
  "dingtable",
  "files",
  "ledger",
  "github",
];

/**
 * 连接器 id 是否属于保留展示范围。
 * 兼容两种写法：内置连接器（如 `browser`）与账户级应用连接器（如 `pandadata`，
 * 在「能力与市场」的条目里写成 `app:<slug>`）。
 */
export function isVisibleConnectorId(id: string): boolean {
  const slug = id.startsWith("app:") ? id.slice("app:".length) : id;
  return VISIBLE_CONNECTOR_IDS.includes(slug);
}

/** 过滤掉已隐藏的连接器：连接器选择弹层与「连接库」列表统一走这里。 */
export function visibleConnectorOptions(options: readonly ConnectorOption[]): ConnectorOption[] {
  return options.filter((option) => isVisibleConnectorId(option.id));
}

/**
 * 工作区内置的连接器（不来自账户级「应用连接器」目录）。
 *
 * Gmail / Calendar / OpenBot 的状态取自服务端快照；未连接的连接器在选择弹层里
 * 显示为不可勾选并给出「去连接」，保证带进对话的始终是真正可用的能力。
 * 智能体电脑（browser）保留在此仅用于市场详情等处按 id 解析名称与简介；
 * 它不在 VISIBLE_CONNECTOR_IDS 内，因此不会出现在任何连接器选择入口。
 */
export function connectorOptions(workspace: Workspace): ConnectorOption[] {
  const googleConnected = workspace.connections.some(
    (connection) =>
      connection.id === "google" &&
      (connection.status === "connected" || connection.status === "sample"),
  );
  const options: ConnectorOption[] = [
    {
      // 智能体电脑是系统官方默认常开的能力：服务端的对话与频道对话都无条件挂载它的
      // 工具集。它不再作为可选连接器展示，这里保留只为按 id 解析名称 / 简介。
      id: "browser",
      name: tr("threads.agentComputer"),
      detail: tr("agent.hubBrowserDetail"),
      connected: true,
      icon: Globe2,
      iconColor: serviceBrands.browser.fg,
      iconSurface: serviceBrands.browser.surface,
    },
    {
      id: "gmail",
      name: "Gmail",
      detail: tr("agent.hubGmailDetail"),
      connected: googleConnected,
      icon: Mail,
      iconColor: serviceBrands.gmail.fg,
      iconSurface: serviceBrands.gmail.surface,
    },
    {
      id: "calendar",
      name: "Google Calendar",
      detail: tr("agent.hubCalendarDetail"),
      connected: googleConnected,
      icon: CalendarDays,
      iconColor: serviceBrands.googleCalendar.fg,
      iconSurface: serviceBrands.googleCalendar.surface,
    },
    {
      id: "openbot",
      name: "OpenBot",
      detail: tr("agent.hubOpenBotDetail"),
      connected: Boolean(workspace.runtime.openbotConfigured),
      icon: Sparkles,
      iconColor: serviceBrands.openbot.fg,
      iconSurface: serviceBrands.openbot.surface,
    },
  ];
  return options;
}

/**
 * 应用连接器分类 → 选择弹层里的图标。
 * 与「所有技能与链接」模块（capability-hub）的 appConnectorCard 同一套映射，保证视觉一致。
 */
export function appConnectorIcon(category: AppConnectorView["category"]): IconComponent {
  switch (category) {
    case "search":
      return SearchIcon;
    case "documents":
      return FileText;
    case "files":
      return FolderOpen;
    case "development":
      return Terminal;
    case "office":
      return Mail;
    default:
      return Link2;
  }
}

/**
 * 账户级「应用连接器」（技能与连接页那一套）→ 选择弹层选项。
 *
 * 这些连接器用 slug 标识，与后端 `use_connection` 的入参一致，
 * 所以智能体对话与频道对话共用同一份转换。
 */
export function appConnectorOptions(items: readonly AppConnectorView[]): ConnectorOption[] {
  return items.map((item) => ({
    id: item.slug,
    name: item.name,
    detail: item.summary,
    connected: item.connected,
    icon: appConnectorIcon(item.category),
    iconColor: colors.primary,
    iconSurface: colors.sky,
  }));
}

/**
 * 选择弹层里的完整连接器列表：内置连接器（智能体电脑 / Google 系 / OpenBot）
 * 在前，账户级应用连接器在后，按 id 去重。
 *
 * 已连接排在各自分组的靠前位置，让「现在就能用」的能力一眼可见。
 */
export function allConnectorOptions(
  builtin: readonly ConnectorOption[],
  appConnectors: readonly AppConnectorView[],
): ConnectorOption[] {
  const merged: ConnectorOption[] = [];
  const seen = new Set<string>();
  for (const option of [...builtin, ...appConnectorOptions(appConnectors)]) {
    if (seen.has(option.id)) continue;
    seen.add(option.id);
    merged.push(option);
  }
  const rank = (option: ConnectorOption) => (option.connected ? 0 : 1);
  return [
    ...merged.filter((option) => rank(option) === 0),
    ...merged.filter((option) => rank(option) === 1),
  ];
}

/** 技能展示名：先找 Agent 自定义技能，再找技能目录，最后回退到 id。 */
export function skillDisplayName(id: string, customSkills: readonly AgentSkill[]): string {
  const custom = customSkills.find((skill) => skill.id === id);
  if (custom) return custom.name;
  const entry = skillCatalog.find((skill) => skill.id === id);
  if (!entry) return id;
  return getActiveLocale() === "zh-Hans" ? entry.titleZh : entry.titleEn;
}

/** 输入区上方的已选能力 chips，与附件 chips 同排展示。 */
export function ComposerSelectionChips({
  items,
  icon: Icon,
  removeLabel,
  onRemove,
}: {
  items: readonly ComposerSelection[];
  icon: IconComponent;
  removeLabel: (name: string) => string;
  onRemove: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <View style={[s.row, { gap: 6, flexWrap: "wrap", padding: 4, paddingBottom: 8 }]}>
      {items.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={removeLabel(item.name)}
          onPress={() => onRemove(item.id)}
          style={({ pressed }) => [
            s.row,
            {
              gap: 7,
              maxWidth: "100%",
              backgroundColor: pressed ? colors.overlay1 : colors.sky,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: 10,
              paddingHorizontal: 10,
              paddingVertical: 7,
            },
          ]}
        >
          <Icon size={14} color={colors.primary} />
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, color: colors.text }}>
            {item.name}
          </Text>
          <Text style={{ fontSize: 13, color: colors.muted }}>×</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** 提问气泡上方回看的能力标签：只读展示这一轮用过的技能 / 文件 / 连接器。 */
export type UsedCapability = {
  kind: "skill" | "file" | "connector";
  id: string;
  name: string;
};

export function UsedCapabilityChips({ items }: { items: readonly UsedCapability[] }) {
  if (!items.length) return null;
  return (
    <View style={[s.row, { gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }]}>
      {items.map((item) => {
        const Icon = item.kind === "skill" ? Brain : item.kind === "connector" ? Link2 : FileText;
        return (
          <View
            key={`${item.kind}:${item.id}`}
            style={[
              s.row,
              {
                gap: 7,
                maxWidth: "100%",
                backgroundColor: colors.paper,
                borderWidth: 1,
                borderColor: colors.line,
                borderRadius: 10,
                paddingHorizontal: 9,
                paddingVertical: 6,
              },
            ]}
          >
            <Icon size={13} color={colors.primary} />
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, color: colors.text }}>
              {item.name}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function SelectionBox({ checked }: { checked: boolean }) {
  return (
    <View
      style={{
        width: 20,
        height: 20,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: checked ? colors.primary : colors.paper,
        borderWidth: 1,
        borderColor: checked ? colors.primary : colors.lineStrong,
      }}
    >
      {checked && <Check size={13} strokeWidth={2.2} color={colors.onPrimary} />}
    </View>
  );
}

/**
 * 网格单元：与 OptionCard 同款卡片样式，但为连接器保留「去连接」引导。
 * 两列时把原来的「整行 + 分隔线」压成独立小卡片，
 * 勾选态用底色 + 描边表达；未连接时整卡交给上层引导连接。
 */
function OptionRow({
  checked,
  disabled,
  icon: Icon,
  title,
  detail,
  status,
  cellWidth,
  accessibilityLabel,
  onPress,
  onConnect,
  connectLabel,
  iconColor,
  iconSurface,
}: {
  checked: boolean;
  disabled?: boolean;
  icon: IconComponent;
  title: string;
  detail?: string;
  status?: string;
  /** 由 OptionGrid 实测出的列宽，卡片据此撑满半栏。 */
  cellWidth: number;
  accessibilityLabel: string;
  onPress: () => void;
  /** 未连接的连接器行提供「去连接」引导：整卡可点击并交给外层进入连接流程。 */
  onConnect?: () => void;
  /** 「去连接」引导文字，仅在 disabled 且提供了 onConnect 时展示。 */
  connectLabel?: string;
  /** 图标品牌色：与「所有技能与链接」模块一致；不传回落 muted。 */
  iconColor?: string;
  /** 图标品牌色底：与「所有技能与链接」模块一致；不传回落 surface。 */
  iconSurface?: string;
}) {
  // 仅当既未连接、又没有连接引导时才真正屏蔽点击；
  // 提供 onConnect 的卡片保留整卡点击，交给上层引导用户去完成连接。
  const blocked = disabled && !onConnect;
  // 状态（如「未连接」）比描述更重要，窄格子也要保留；描述只在宽格子补一行。
  const sub = status ?? (cellWidth >= OPTION_CELL_DETAIL_MIN_WIDTH ? detail : undefined);
  return (
    <Pressable
      accessibilityRole={blocked ? "checkbox" : "button"}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked, disabled: blocked }}
      disabled={blocked}
      onPress={() => (disabled && onConnect ? onConnect() : onPress())}
      style={({ pressed }) => [
        s.row,
        {
          width: cellWidth || "48%",
          gap: 9,
          minHeight: 52,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderWidth: 1,
          borderColor: checked ? colors.primary : colors.line,
          borderRadius: radius.field,
          backgroundColor: checked || (pressed && !blocked) ? colors.sky : colors.paper,
          // 已勾选的锁定项（已添加的连接器）保持醒目，普通禁用（未连接）才减淡。
          opacity: disabled && !checked ? 0.5 : 1,
        },
      ]}
    >
      <View
        style={{
          width: 26,
          height: 26,
          borderRadius: 8,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: iconSurface ?? colors.surface,
          borderWidth: 1,
          borderColor: colors.line,
        }}
      >
        <Icon size={14} color={iconColor ?? colors.muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: "600", color: colors.text }}>
          {title}
        </Text>
        {!!sub && (
          <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, color: colors.faint }}>
            {sub}
          </Text>
        )}
      </View>
      {disabled ? (
        // 「去连接」优先（未连接要引导去连）；已添加的连接器锁定但不取消勾选，
        // 显示勾选态；其余 disabled（如已停用）才显示「—」。
        onConnect && connectLabel ? (
          <Text style={{ fontSize: 11, fontWeight: "700", color: colors.primary }}>
            {connectLabel}
          </Text>
        ) : checked ? (
          <SelectionBox checked />
        ) : (
          <Text style={{ fontSize: 11, color: colors.faint }}>—</Text>
        )
      ) : (
        <SelectionBox checked={checked} />
      )}
    </Pressable>
  );
}

function PickerSearch({
  value,
  onChangeText,
  placeholder,
}: {
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
}) {
  const { t } = useTranslation();
  return (
    <View
      style={[
        s.row,
        {
          gap: 8,
          minHeight: 44,
          paddingHorizontal: 12,
          borderWidth: 1,
          borderColor: colors.line,
          borderRadius: radius.field,
          backgroundColor: colors.paper,
        },
      ]}
    >
      <SearchIcon size={18} color={colors.muted} />
      <TextInput
        autoFocus
        value={value}
        onChangeText={onChangeText}
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        style={[{ flex: 1, minHeight: 42, color: colors.text, fontSize: 14 }, noFocusRing]}
      />
      {value.length > 0 && (
        <IconButton icon={X} label={t("search.clear")} onPress={() => onChangeText("")} />
      )}
    </View>
  );
}

function PickerFooter({
  summary,
  confirmLabel,
  confirmDisabled,
  onConfirm,
}: {
  summary: string;
  confirmLabel: string;
  confirmDisabled?: boolean;
  onConfirm: () => void;
}) {
  return (
    <View style={[s.row, { gap: 8, justifyContent: "flex-end", flexWrap: "wrap", marginTop: 16 }]}>
      <Text style={[s.small, { flex: 1, minWidth: 100 }]}>{summary}</Text>
      <Button primary disabled={confirmDisabled} onPress={onConfirm}>
        {confirmLabel}
      </Button>
    </View>
  );
}

/**
 * 技能两列网格：用 onLayout 实测容器宽度换算列宽——弹层在桌面端最宽 760、
 * 手机上接近满宽，用窗口宽度估算会让格子在首帧错位。
 * 实测到之前用 48% 兜底，保证一开始就是两列。
 */
function OptionGrid({ children }: { children: (cellWidth: number) => ReactNode }) {
  const [width, setWidth] = useState(0);
  const cellWidth = width > 0 ? (width - OPTION_GRID_GAP) / 2 : 0;
  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ flexDirection: "row", flexWrap: "wrap", gap: OPTION_GRID_GAP }}
    >
      {children(cellWidth)}
    </View>
  );
}

/**
 * 网格单元：两列时把原来的「整行 + 分隔线」压成独立小卡片，
 * 勾选态用底色 + 描边表达（不再依赖行间分隔线）。
 */
function OptionCard({
  checked,
  disabled,
  icon: Icon,
  title,
  detail,
  status,
  cellWidth,
  accessibilityLabel,
  onPress,
  onViewDetail,
  detailLabel,
}: {
  checked: boolean;
  disabled?: boolean;
  icon: IconComponent;
  title: string;
  detail?: string;
  status?: string;
  /** 由 OptionGrid 实测出的列宽，格子据此撑满半栏。 */
  cellWidth: number;
  accessibilityLabel: string;
  onPress: () => void;
  /** 传入即在复选框左侧显示详情按钮；stopPropagation 保证点击不会顺带切换勾选。 */
  onViewDetail?: () => void;
  detailLabel?: string;
}) {
  // 状态（如「已停用」）比描述更重要，窄格子也要保留；描述只在宽格子补一行。
  const sub = status ?? (cellWidth >= OPTION_CELL_DETAIL_MIN_WIDTH ? detail : undefined);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.row,
        {
          width: cellWidth || "48%",
          gap: 9,
          minHeight: 52,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderWidth: 1,
          borderColor: checked ? colors.primary : colors.line,
          borderRadius: radius.field,
          backgroundColor: checked || (pressed && !disabled) ? colors.sky : colors.paper,
          // 已勾选的锁定项（已添加的技能）保持醒目，普通禁用（不可用）才减淡。
          opacity: disabled && !checked ? 0.5 : 1,
        },
      ]}
    >
      <View
        style={{
          width: 26,
          height: 26,
          borderRadius: 8,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.surface,
          borderWidth: 1,
          borderColor: colors.line,
        }}
      >
        <Icon size={14} color={colors.muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: "600", color: colors.text }}>
          {title}
        </Text>
        {!!sub && (
          <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, color: colors.faint }}>
            {sub}
          </Text>
        )}
      </View>
      <View style={[s.row, { gap: 6, flexShrink: 0 }]}>
        {onViewDetail && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={detailLabel}
            hitSlop={6}
            onPress={(event) => {
              event.stopPropagation();
              onViewDetail();
            }}
            style={({ pressed }) => ({
              width: 24,
              height: 24,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.line,
              backgroundColor: pressed ? colors.surface : colors.paper,
            })}
          >
            <FileText size={13} color={colors.muted} />
          </Pressable>
        )}
        {disabled ? (
          // checked 的 disabled 是「已添加、锁定不可取消」，仍然显示勾选态；
          // 其余 disabled（如已停用）才显示「—」。
          checked ? (
            <SelectionBox checked />
          ) : (
            <Text style={{ fontSize: 11, color: colors.faint }}>—</Text>
          )
        ) : (
          <SelectionBox checked={checked} />
        )}
      </View>
    </Pressable>
  );
}

/**
 * 选择技能弹层：把持有的自定义技能与技能目录合并成一个可搜索的多选列表，
 * 勾选即时写入对话选择，关闭或点「应用」收起弹层。
 * 每张卡片另有详情按钮，通过 onInspectSkill 交给调用方挂载只读详情弹层，避免嵌套 Modal。
 * Agent 对话直接使用；频道对话传入频道专属标题/分区文案（title/subtitle/mineHeading/emptyDetail）。
 */
export function SkillPickerSheet({
  customSkills,
  installedCatalogIds,
  installedCustomIds,
  pinnedIds,
  selectedIds,
  onToggle,
  onConfirm,
  onClose,
  onInspectSkill,
  title,
  subtitle,
  mineHeading,
  emptyDetail,
}: {
  /** 账户全部自建技能（技能库），不只是当前 Agent/频道已归属的那部分。 */
  customSkills: readonly AgentSkill[];
  /** 当前 Agent/频道已添加的内置（目录）技能 id。目录据此显示默认已勾选 + 锁定。 */
  installedCatalogIds?: readonly string[];
  /** 当前 Agent/频道已引用的自建技能 id（skillRefs）。「我的技能」据此显示默认已勾选 + 锁定。 */
  installedCustomIds?: readonly string[];
  /** 已常驻的技能 id：显示「常驻」标记且不可再勾选，避免重复注入。 */
  pinnedIds?: readonly string[];
  selectedIds: readonly string[];
  onToggle: (id: string) => void;
  onConfirm: () => void;
  onClose: () => void;
  /** 点卡片上的详情按钮：由调用方作为兄弟节点挂载技能详情弹层。 */
  onInspectSkill?: (id: string) => void;
  /** 覆盖弹层标题等文案（频道对话场景用频道专属文案）；不传用 Agent 默认文案。 */
  title?: string;
  subtitle?: string;
  mineHeading?: string;
  emptyDetail?: string;
}) {
  const { t, locale } = useTranslation();
  const [query, setQuery] = useState("");
  const zh = locale === "zh-Hans";
  const keyword = query.trim().toLowerCase();
  const matches = (...values: string[]) =>
    !keyword || values.some((value) => value.toLowerCase().includes(keyword));

  // 已添加的技能默认勾选且锁定（不能在这里取消，移除要去 Agent/频道设置页）。
  const installedCatalog = installedCatalogIds ? new Set(installedCatalogIds) : new Set<string>();
  const installedCustom = installedCustomIds ? new Set(installedCustomIds) : new Set<string>();
  // 已常驻的技能同样锁定：它们每次回答前都会注入，这里再勾选只会重复。
  const pinnedSet = pinnedIds ? new Set(pinnedIds) : new Set<string>();
  const custom = customSkills.filter((skill) => matches(skill.name, skill.purpose));
  // 目录展示技能库全量技能；已添加的并入勾选态并锁定。
  const filtered = skillCatalog.filter((skill) =>
    matches(skill.titleZh, skill.titleEn, skill.descriptionZh, skill.descriptionEn, skill.id),
  );
  const visible = filtered.slice(0, SKILL_PAGE_SIZE);
  const hidden = filtered.length - visible.length;
  // 底部计数 = 本轮临时勾选 + 已添加（默认勾选且锁定）的技能，与可见勾选态一致。
  const selectedCount = new Set([...selectedIds, ...installedCatalog, ...installedCustom]).size;

  return (
    <Sheet
      title={title ?? t("chat.skillPickerTitle")}
      subtitle={subtitle ?? t("chat.skillPickerSubtitle")}
      onClose={onClose}
    >
      <View style={{ gap: 14 }}>
        <PickerSearch
          value={query}
          onChangeText={setQuery}
          placeholder={t("chat.skillPickerSearch")}
        />
        {custom.length > 0 && (
          <View style={{ gap: 8 }}>
            <SectionHeading
              title={mineHeading ?? t("chat.skillPickerMineHeading")}
              count={custom.length}
            />
            <OptionGrid>
              {(cellWidth) =>
                custom.map((skill) => {
                  const locked = installedCustom.has(skill.id);
                  const pinned = pinnedSet.has(skill.id);
                  const checked = selectedIds.includes(skill.id) || locked || pinned;
                  return (
                    <OptionCard
                      key={skill.id}
                      cellWidth={cellWidth}
                      checked={checked}
                      disabled={locked || pinned}
                      icon={Brain}
                      title={skill.name}
                      detail={skill.purpose}
                      status={
                        pinned
                          ? t("agent.skillPinnedGroup")
                          : skill.enabled
                            ? undefined
                            : t("agentSpace.skillDisabled")
                      }
                      accessibilityLabel={skill.name}
                      onPress={() => onToggle(skill.id)}
                      onViewDetail={onInspectSkill ? () => onInspectSkill(skill.id) : undefined}
                      detailLabel={t("chat.skillPickerDetail")}
                    />
                  );
                })
              }
            </OptionGrid>
          </View>
        )}
        {visible.length > 0 && (
          <View style={{ gap: 8 }}>
            <SectionHeading title={t("chat.skillPickerCatalogHeading")} count={filtered.length} />
            <OptionGrid>
              {(cellWidth) =>
                visible.map((skill) => {
                  const locked = installedCatalog.has(skill.id);
                  const pinned = pinnedSet.has(skill.id);
                  const checked = selectedIds.includes(skill.id) || locked || pinned;
                  const title = zh ? skill.titleZh : skill.titleEn;
                  return (
                    <OptionCard
                      key={skill.id}
                      cellWidth={cellWidth}
                      checked={checked}
                      disabled={locked || pinned}
                      icon={Brain}
                      title={title}
                      detail={zh ? skill.descriptionZh : skill.descriptionEn}
                      status={pinned ? t("agent.skillPinnedGroup") : undefined}
                      accessibilityLabel={title}
                      onPress={() => onToggle(skill.id)}
                      onViewDetail={onInspectSkill ? () => onInspectSkill(skill.id) : undefined}
                      detailLabel={t("chat.skillPickerDetail")}
                    />
                  );
                })
              }
            </OptionGrid>
            {hidden > 0 && (
              <Text style={s.small}>{t("chat.skillPickerMore", { count: hidden })}</Text>
            )}
          </View>
        )}
        {custom.length === 0 && visible.length === 0 && (
          <Empty
            icon={Brain}
            title={t("chat.skillPickerEmptyTitle")}
            detail={emptyDetail ?? t("chat.skillPickerEmptyDetail")}
          />
        )}
        <PickerFooter
          summary={t("chat.skillPickerSelected", { count: selectedCount })}
          confirmLabel={t("chat.skillPickerConfirm")}
          onConfirm={onConfirm}
        />
      </View>
    </Sheet>
  );
}

/**
 * 选择连接器弹层：只允许勾选已连接的连接器；未连接时给出跳转连接管理的入口。
 */
export function ConnectorPickerSheet({
  options,
  installedIds,
  selectedIds,
  onToggle,
  onConfirm,
  onClose,
  onManage,
  onConnect,
}: {
  options: readonly ConnectorOption[];
  /** 当前 Agent/频道已挂载的连接器 id。列表据此显示默认已勾选 + 锁定。 */
  installedIds?: readonly string[];
  selectedIds: readonly string[];
  onToggle: (id: string) => void;
  onConfirm: () => void;
  onClose: () => void;
  onManage?: () => void;
  /** 点击未连接的连接器行时触发的「去连接」引导（如进入连接管理页）。 */
  onConnect?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const installed = installedIds ? new Set(installedIds) : new Set<string>();
  // 底部计数 = 本轮临时勾选 + 已添加（默认勾选且锁定）的连接器，与可见勾选态一致。
  const selectedCount = new Set([...selectedIds, ...installed]).size;
  return (
    <Sheet
      title={t("chat.connectorPickerTitle")}
      subtitle={t("chat.connectorPickerSubtitle")}
      onClose={onClose}
    >
      <View style={{ gap: 14 }}>
        {options.length > 0 ? (
          <OptionGrid>
            {(cellWidth) =>
              options.map((option) => {
                // 已添加的连接器默认勾选且锁定（不能在这里取消，移除要去 Agent/频道设置页）。
                const locked = installed.has(option.id);
                const checked = selectedIds.includes(option.id) || locked;
                return (
                  <OptionRow
                    key={option.id}
                    cellWidth={cellWidth}
                    checked={checked}
                    disabled={!option.connected || locked}
                    icon={option.icon}
                    iconColor={option.iconColor}
                    iconSurface={option.iconSurface}
                    title={option.name}
                    detail={option.detail}
                    status={t(
                      option.connected
                        ? "chat.connectorPickerConnected"
                        : "chat.connectorPickerDisconnected",
                    )}
                    accessibilityLabel={option.name}
                    onPress={() => onToggle(option.id)}
                    onConnect={option.connected ? undefined : () => onConnect?.(option.id)}
                    connectLabel={option.connected ? undefined : t("chat.connectorPickerConnect")}
                  />
                );
              })
            }
          </OptionGrid>
        ) : (
          <Empty
            icon={Link2}
            title={t("chat.connectorPickerEmptyTitle")}
            detail={t("chat.connectorPickerEmptyDetail")}
          />
        )}
        <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
          {onManage && (
            <Button small onPress={onManage}>
              {t("chat.connectorPickerManage")}
            </Button>
          )}
        </View>
        <PickerFooter
          summary={t("chat.connectorPickerSelected", { count: selectedCount })}
          confirmLabel={t("chat.connectorPickerConfirm")}
          onConfirm={onConfirm}
        />
      </View>
    </Sheet>
  );
}
