import { useState } from "react";
import { Pressable, View } from "react-native";
import type { AgentArtifact } from "../../../packages/domain/src/agent";
import { goalsEnabled, todayEnabled } from "../../../packages/domain/src/features";
import { AccountScreen } from "./account";
import { AgentOrb } from "./agent-orb";
import { useAgentSpace } from "./agent-space";
import {
  AGENT_CAPABILITY_LABELS,
  AGENT_TEMPLATES,
  type AgentAvatarId,
  type AgentTemplateId,
  heldCustomSkills,
  parsePreferenceFocus,
} from "./agent-space-model";
import { useAgentWorkspace } from "./agent-workspace";
import { Text } from "./app-text";
import { MarketBriefingCard } from "./briefing-card";
import { CapabilityHubScreen, MySkillDetailSheet, SkillDetailSheet } from "./capability-hub";
import { skillDisplayName } from "./capability-picker";
import { CreateChannelSheet } from "./channels-screen";
import type { TranslationKey } from "./i18n";
import { useTranslation } from "./i18n";
import {
  Brain,
  ChevronRight,
  FileText,
  FolderOpen,
  Globe2,
  Heart,
  ListChecks,
  type MessageCircle,
  Newspaper,
  PanelsTopLeft,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Star,
  Target,
} from "./icons";
import { InsightCard } from "./insight-card";
import { PreferencesScreen } from "./preferences-screen";
import { FilesScreen } from "./screens";
import { skillCatalog } from "./skill-catalog";
import { TaskHubScreen } from "./task-hub";
import { Button, colors, Field, HoverPressable, radius, Sheet, s } from "./ui";
import { WatchlistAddSheet } from "./watchlist";
import { WatchlistHubScreen } from "./watchlist-hub";
import { useWorkspace } from "./workspace";

export type AgentPanel =
  | "more"
  | "create"
  | "create-channel"
  | "preferences"
  | "memory"
  | "watchlist"
  | "watchlist-add"
  | "tasks"
  | "files"
  | "insights"
  | "brief"
  | "capabilities"
  | "account";

export function PanelButton({
  icon: Icon,
  title,
  detail,
  badge,
  onPress,
  active,
  compact = false,
}: {
  icon: typeof MessageCircle;
  title: string;
  detail?: string;
  badge?: number;
  onPress: () => void;
  active?: boolean;
  compact?: boolean;
}) {
  return (
    <HoverPressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed, hovered }) => ({
        minHeight: 46,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderRadius: radius.card,
        backgroundColor: active
          ? colors.sky
          : pressed
            ? colors.overlay2
            : hovered
              ? colors.overlay1
              : "transparent",
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
      })}
    >
      <View
        style={{
          width: compact ? 30 : 34,
          height: compact ? 30 : 34,
          borderRadius: radius.control,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: active ? colors.paper : colors.surface,
        }}
      >
        <Icon size={17} color={active ? colors.primary : colors.muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={[s.text, { fontSize: 13, fontWeight: "500" }]}>{title}</Text>
        {!!detail && !compact && (
          <Text numberOfLines={2} style={[s.small, { color: colors.faint }]}>
            {detail}
          </Text>
        )}
      </View>
      {badge !== undefined && badge > 0 ? (
        <View
          style={{
            minWidth: 22,
            height: 22,
            paddingHorizontal: 6,
            borderRadius: radius.full,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.tertiary,
          }}
        >
          <Text style={[s.metric, { fontSize: 10, color: colors.muted }]}>{badge}</Text>
        </View>
      ) : (
        <ChevronRight size={15} color={colors.faint} />
      )}
    </HoverPressable>
  );
}

function SheetSection({ children }: { children: React.ReactNode }) {
  return <View style={{ gap: 4, marginBottom: 16 }}>{children}</View>;
}

/**
 * 「工作区」入口：市场简报 / 自选与组合 / 任务与自动化 / 资料 / 记忆。
 *
 * 这几项都是全局（账户级）资源，与当前 Agent 或频道无关，因此抽成共享组件：
 * Agent 右侧栏与频道右侧栏渲染同一份，两边的顺序、图标、文案天然不会走偏。
 */
export function WorkspacePanelButtons({
  onPanel,
  onOpenToday,
  compact = true,
}: {
  onPanel: (panel: AgentPanel) => void;
  /** 「今天」首页入口：由调用方以页面形式打开（navigate("today")），不占用面板栈。 */
  onOpenToday?: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <SheetSection>
      {/* 「今天」入口由 features.ts 的 todayEnabled 开关控制：默认隐藏渲染，
          today 页面与 navigate("today") 逻辑保留，恢复时把开关改成 true 即可。 */}
      {todayEnabled && onOpenToday && (
        <PanelButton
          compact={compact}
          icon={PanelsTopLeft}
          title={t("agentSpace.today")}
          detail={t("agentSpace.todayDetail")}
          onPress={onOpenToday}
        />
      )}
      <PanelButton
        compact={compact}
        icon={Newspaper}
        title={t("agentSpace.marketBrief")}
        detail={t("agentSpace.marketBriefDetail")}
        onPress={() => onPanel("brief")}
      />
      <PanelButton
        compact={compact}
        icon={Star}
        title={t("agentSpace.watchlistAndPortfolio")}
        detail={t("agentSpace.watchlistDetail")}
        onPress={() => onPanel("watchlist")}
      />
      {/* 全局任务入口：与「任务与自动化」分区里那个「更多」同一目的地（tasks 面板）。 */}
      <PanelButton
        compact={compact}
        icon={ListChecks}
        title={t("agentSpace.addTask")}
        detail={t("agentSpace.tasksDetail")}
        onPress={() => onPanel("tasks")}
      />
      <PanelButton
        compact={compact}
        icon={FolderOpen}
        title={t("app.navFiles")}
        detail={t("app.destFilesDetail")}
        onPress={() => onPanel("files")}
      />
      <PanelButton
        compact={compact}
        icon={Heart}
        title={t("app.navPreferences")}
        detail={t("details.settingsPreferencesDetail")}
        onPress={() => onPanel("memory")}
      />
    </SheetSection>
  );
}

export function AgentMoreContent({
  onPanel,
  onOpenAgentSkills,
  onOpenToday,
  onInspectSkill,
  compact = true,
  showCapabilities = true,
}: {
  onPanel: (panel: AgentPanel) => void;
  /** 解锁更多的能力：进入当前 Agent 详情设置的「技能」分区，由调用方负责跳转。 */
  onOpenAgentSkills: () => void;
  /** 「今天」首页入口：透传给工作区列表，由最外层以页面形式打开。 */
  onOpenToday?: () => void;
  /** 点击能力卡片展示该技能的只读详情，由调用方作为兄弟节点挂载弹层，避免嵌套 Modal。 */
  onInspectSkill?: (skillId: string) => void;
  compact?: boolean;
  /**
   * 是否渲染「{name} 的技能」这一块（标题 + 技能卡 + 底部「添加技能」）。
   * 右侧栏不需要展示智能体技能，由调用方传 false 隐藏；技能数据与跳转逻辑保留，
   * 只是不渲染，需要恢复时把调用处的 false 去掉即可。
   */
  showCapabilities?: boolean;
}) {
  const { t, locale } = useTranslation();
  const { current, skillLibrary } = useAgentSpace();
  const heldSkills = heldCustomSkills(current, skillLibrary);
  // 「{name} 的能力」只展示这个 Agent 真正配置的技能：自建技能 + 从技能库安装的技能。
  // 不再回退到模板自带的 current.skills —— 没配置技能时这一栏就应该完全为空，
  // 与 Agent 详情 → 技能页的空态一致；底部按钮引导去技能页添加。
  const capabilities = [...heldSkills.map((skill) => skill.id), ...current.installedSkills]
    .filter((id) => goalsEnabled || id !== "goals")
    .slice(0, 4);
  return (
    <View style={{ gap: 6 }}>
      {/* 工作区四项与频道右侧栏共用同一组件，保证两边内容一致。 */}
      <WorkspacePanelButtons onPanel={onPanel} onOpenToday={onOpenToday} compact={compact} />

      {/* 智能体技能区：由 showCapabilities 控制显隐，代码与数据保留。 */}
      {showCapabilities && !!capabilities.length && (
        <Text
          style={{
            marginTop: 16,
            marginBottom: 8,
            paddingHorizontal: 8,
            fontSize: 12,
            fontWeight: "600",
            color: colors.muted,
          }}
        >
          {t("agentSpace.agentCapabilities", { name: current.name })}
        </Text>
      )}
      {showCapabilities && !!capabilities.length && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {capabilities.map((capability) => {
            // 展示名优先查固定标签表（兼容历史系统能力 id），否则按技能目录 / 自建技能取名。
            const displayName =
              AGENT_CAPABILITY_LABELS[capability]?.[locale === "zh-Hans" ? "zh" : "en"] ||
              skillDisplayName(capability, heldSkills);
            // 配置过的技能都能点开只读详情；兜底仍可打开「技能中心」面板。
            const inspectable =
              heldSkills.some((skill) => skill.id === capability) ||
              skillCatalog.some((skill) => skill.id === capability);
            return (
              <Pressable
                key={capability}
                accessibilityRole="button"
                onPress={() =>
                  inspectable ? onInspectSkill?.(capability) : onPanel("capabilities")
                }
                style={({ pressed }) => ({
                  width: "47%",
                  minHeight: 60,
                  padding: 10,
                  borderRadius: radius.card,
                  borderWidth: 1,
                  borderColor: colors.line,
                  backgroundColor: pressed ? colors.surface : colors.paper,
                  gap: 8,
                })}
              >
                <Brain size={15} color={colors.primary} />
                <Text style={[s.text, { fontSize: 13, fontWeight: "600" }]} numberOfLines={2}>
                  {displayName}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {/* 底部「添加技能」入口同属技能区，随 showCapabilities 一起隐藏。 */}
      {showCapabilities && (
        <Pressable
          accessibilityRole="button"
          onPress={onOpenAgentSkills}
          style={({ pressed }) => ({
            minHeight: 43,
            marginTop: 8,
            borderWidth: 1,
            borderStyle: "dashed",
            borderColor: colors.lineStrong,
            borderRadius: 12,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 9,
            backgroundColor: pressed ? colors.overlay1 : "transparent",
          })}
        >
          <Plus size={17} color={colors.faint} />
          <Text style={{ fontSize: 13, color: colors.faint }}>
            {t("agentSpace.unlockMoreFeatures")}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

function AgentMoreSheet({
  onClose,
  onPanel,
  onOpenAgentSkills,
  onOpenToday,
  onInspectSkill,
}: {
  onClose: () => void;
  onPanel: (panel: AgentPanel) => void;
  onOpenAgentSkills: () => void;
  onOpenToday?: () => void;
  onInspectSkill?: (skillId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Sheet botLayout title={t("agentSpace.more")} onClose={onClose} wide>
      <AgentMoreContent
        onPanel={onPanel}
        onOpenToday={onOpenToday}
        onInspectSkill={onInspectSkill}
        onOpenAgentSkills={() => {
          onClose();
          onOpenAgentSkills();
        }}
      />
    </Sheet>
  );
}

/**
 * 创建 Agent 的模板入口列表。
 *
 * 名称 / 角色 / 人设正文的默认值放在 `AGENT_TEMPLATES`（模型侧），这里只管
 * 入口卡片的图标与文案。数组顺序即展示顺序：先放日常用得上的观察类，
 * 再放专题类，「自定义」固定留在最后作为兜底出口。
 */
const CREATE_TEMPLATE_ENTRIES: readonly {
  id: Exclude<AgentTemplateId, "general">;
  icon: typeof MessageCircle;
  titleKey: TranslationKey;
  detailKey: TranslationKey;
}[] = [
  {
    id: "market",
    icon: Star,
    titleKey: "agentSpace.templateMarket",
    detailKey: "agentSpace.templateMarketDetail",
  },
  {
    id: "asset",
    icon: Target,
    titleKey: "agentSpace.templateAsset",
    detailKey: "agentSpace.templateAssetDetail",
  },
  {
    id: "research",
    icon: Search,
    titleKey: "agentSpace.templateResearch",
    detailKey: "agentSpace.templateResearchDetail",
  },
  {
    id: "earnings",
    icon: FileText,
    titleKey: "agentSpace.templateEarnings",
    detailKey: "agentSpace.templateEarningsDetail",
  },
  {
    id: "macro",
    icon: Globe2,
    titleKey: "agentSpace.templateMacro",
    detailKey: "agentSpace.templateMacroDetail",
  },
  {
    id: "risk",
    icon: ShieldAlert,
    titleKey: "agentSpace.templateRisk",
    detailKey: "agentSpace.templateRiskDetail",
  },
  {
    id: "review",
    icon: RotateCcw,
    titleKey: "agentSpace.templateReview",
    detailKey: "agentSpace.templateReviewDetail",
  },
  {
    id: "custom",
    icon: Sparkles,
    titleKey: "agentSpace.templateCustom",
    detailKey: "agentSpace.templateCustomDetail",
  },
];

function CreateAgentSheet({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { t } = useTranslation();
  const { createAgent } = useAgentSpace();
  const [template, setTemplate] = useState<Exclude<AgentTemplateId, "general">>();
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [persona, setPersona] = useState("");
  const [avatar, setAvatar] = useState<AgentAvatarId>("moon");
  const templateInfo = template ? AGENT_TEMPLATES[template] : undefined;

  const choose = (next: Exclude<AgentTemplateId, "general">) => {
    const info = AGENT_TEMPLATES[next];
    setTemplate(next);
    setName(info.name);
    setRole(info.role);
    setPersona(info.persona);
    setAvatar(info.avatar);
  };

  if (!template) {
    return (
      <Sheet
        botLayout
        title={t("agentSpace.createTitle")}
        subtitle={t("agentSpace.createSubtitle")}
        onClose={onClose}
        small
      >
        <View style={{ gap: 7 }}>
          {CREATE_TEMPLATE_ENTRIES.map((entry) => (
            <PanelButton
              key={entry.id}
              icon={entry.icon}
              title={t(entry.titleKey)}
              detail={t(entry.detailKey)}
              onPress={() => choose(entry.id)}
            />
          ))}
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet botLayout title={t("agentSpace.customizeTitle")} onClose={onClose} narrow>
      <View style={{ alignItems: "center", marginBottom: 8 }}>
        <AgentOrb avatar={avatar} size={68} />
      </View>
      <Field label={t("agentSpace.agentName")} value={name} onChangeText={setName} maxLength={20} />
      <Field label={t("agentSpace.agentRole")} value={role} onChangeText={setRole} maxLength={50} />
      <Field
        label={t("agentSpace.agentPersona")}
        value={persona}
        onChangeText={setPersona}
        maxLength={1000}
        multiline
      />
      <Text style={[s.small, { color: colors.faint, marginBottom: 8 }]}>
        {t("agentSpace.agentAvatar")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {(["orb", "bloom", "moon", "planet", "cat"] as AgentAvatarId[]).map((item) => (
          <Pressable
            key={item}
            accessibilityRole="radio"
            accessibilityState={{ checked: avatar === item }}
            onPress={() => setAvatar(item)}
            style={{
              width: 45,
              height: 45,
              borderRadius: radius.full,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
              borderColor: avatar === item ? colors.primary : colors.line,
              backgroundColor: avatar === item ? colors.sky : colors.paper,
            }}
          >
            <AgentOrb avatar={item} size={31} />
          </Pressable>
        ))}
      </View>
      <Button
        primary
        disabled={!name.trim() || !persona.trim()}
        onPress={() => {
          createAgent({ template, name, role, persona, avatar });
          onCreated();
        }}
      >
        {t("agentSpace.createAction", { name: name.trim() || templateInfo?.name || "" })}
      </Button>
    </Sheet>
  );
}

function PreferencesSheet({ onClose }: { onClose: () => void }) {
  const { t, locale } = useTranslation();
  const { preferences, setPreferences, resetPreferences } = useAgentSpace();
  const [name, setName] = useState(preferences.name);
  const [risk, setRisk] = useState(preferences.risk);
  const [horizon, setHorizon] = useState(preferences.horizon);
  const [goal, setGoal] = useState(preferences.goal);
  const [following, setFollowing] = useState(() =>
    [...preferences.markets, ...preferences.areas].join(locale === "zh-Hans" ? "、" : ", "),
  );
  const [confirmingClear, setConfirmingClear] = useState(false);
  const options = [
    ["稳健一些", "riskSteady"],
    ["均衡一些", "riskBalanced"],
    ["更积极一些", "riskActive"],
    ["还不确定", "riskUnsure"],
  ] as const;
  const horizons = ["1—2年", "3年以上", "还不确定"] as const;
  return (
    <Sheet
      botLayout
      title={t("agentSpace.preferences")}
      subtitle={t("agentSpace.preferencesDetail")}
      onClose={onClose}
      narrow
    >
      <Field label={t("agentSpace.userName")} value={name} onChangeText={setName} maxLength={20} />
      <Field label={t("agentSpace.risk")} value={risk} onChangeText={setRisk} maxLength={20} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 7, marginBottom: 14 }}>
        {options.map(([value, labelKey]) => (
          <Pressable
            key={value}
            onPress={() => setRisk(value)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: radius.control,
              borderWidth: 1,
              borderColor: risk === value ? colors.primary : colors.line,
              backgroundColor: risk === value ? colors.sky : colors.paper,
            }}
          >
            <Text
              style={{
                fontSize: 12,
                color: risk === value ? colors.primaryStrong : colors.muted,
              }}
            >
              {t(`agentSpace.${labelKey}` as "agentSpace.riskSteady")}
            </Text>
          </Pressable>
        ))}
      </View>
      <Text style={[s.small, { fontWeight: "600", color: colors.text, marginBottom: 8 }]}>
        {t("agentSpace.horizonPreference")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 7, marginBottom: 14 }}>
        {horizons.map((value) => {
          const selected = horizon === value;
          return (
            <Pressable
              key={value}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => setHorizon(selected ? "" : value)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: radius.control,
                borderWidth: 1,
                borderColor: selected ? colors.primary : colors.line,
                backgroundColor: selected ? colors.sky : colors.paper,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  color: selected ? colors.primaryStrong : colors.muted,
                }}
              >
                {value}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Field
        label={t("agentSpace.goal")}
        value={goal}
        onChangeText={setGoal}
        maxLength={120}
        multiline
      />
      <Field
        label={t("agentSpace.following")}
        value={following}
        onChangeText={setFollowing}
        placeholder={t("agentSpace.followingPlaceholder")}
        maxLength={600}
      />
      {confirmingClear && (
        <Text style={[s.small, { textAlign: "center", marginBottom: 8 }]}>
          {t("agentSpace.clearPreferencesConfirm")}
        </Text>
      )}
      {/*
        底部双列：左「保存偏好」、右「清空偏好」。
        进入确认态时整行换成「取消 / 确认清空」—— 只在右列做替换会留下半列空位，
        放到下面另起一行又会把确认文案挤到按钮之外；整行替换既保持等宽，
        也把不可恢复的操作固定在最右端。
      */}
      <View style={[s.row, { gap: 10, alignItems: "stretch" }]}>
        {confirmingClear ? (
          <>
            <View style={{ flex: 1 }}>
              <Button onPress={() => setConfirmingClear(false)}>{t("common.cancel")}</Button>
            </View>
            <View style={{ flex: 1 }}>
              <Button
                danger
                onPress={() => {
                  resetPreferences();
                  onClose();
                }}
              >
                {t("agentSpace.clearPreferencesAction")}
              </Button>
            </View>
          </>
        ) : (
          <>
            <View style={{ flex: 1 }}>
              <Button
                primary
                onPress={() => {
                  setPreferences({
                    name: name.trim(),
                    risk,
                    horizon,
                    goal,
                    ...parsePreferenceFocus(following),
                  });
                  onClose();
                }}
              >
                {t("agentSpace.savePreferences")}
              </Button>
            </View>
            <View style={{ flex: 1 }}>
              <Button onPress={() => setConfirmingClear(true)}>
                {t("agentSpace.clearPreferences")}
              </Button>
            </View>
          </>
        )}
      </View>
    </Sheet>
  );
}

function InsightsSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { data } = useAgentWorkspace();
  const { open } = useWorkspace();
  const insights = (data?.artifacts ?? []).filter(
    (artifact) => artifact.kind === "research_report" || artifact.kind === "report",
  );
  return (
    <Sheet botLayout title={t("agentSpace.insights")} onClose={onClose} wide>
      <View style={{ gap: 12 }}>
        <Text style={[s.muted, { lineHeight: 20 }]}>{t("agentSpace.insightsDetail")}</Text>
        {insights.length ? (
          insights.map((artifact: AgentArtifact) => (
            <InsightCard
              key={artifact.id}
              eyebrow={artifact.kind === "report" ? "Report" : "Research"}
              title={artifact.summary || artifact.title}
              meta={artifact.title}
              artifact={artifact}
              actionLabel={t("agent.artifactOpenDetail")}
              onPress={() => open({ type: "artifact", artifact })}
            />
          ))
        ) : (
          <Text style={[s.muted, { paddingVertical: 30, textAlign: "center" }]}>
            {t("agentSpace.noInsights")}
          </Text>
        )}
      </View>
    </Sheet>
  );
}

/**
 * 基于 skillId 渲染技能的只读详情：
 * 自建技能 → MySkillDetailSheet；目录技能 → SkillDetailSheet（不传 agents/onToggleInstall，
 * 右上角无「添加到智能体」按钮）；均查不到（系统能力）返回 null，由调用方保持原行为。
 */
export function AgentSkillInspectSheet({
  skillId,
  onClose,
}: {
  skillId: string;
  onClose: () => void;
}) {
  const { current, skillLibrary } = useAgentSpace();
  const custom = heldCustomSkills(current, skillLibrary).find((skill) => skill.id === skillId);
  if (custom) {
    return <MySkillDetailSheet title={custom.name} skill={custom} onClose={onClose} />;
  }
  const entry = skillCatalog.find((skill) => skill.id === skillId);
  if (!entry) return null;
  return <SkillDetailSheet skill={entry} onClose={onClose} />;
}

export function AgentSheets({
  panel,
  onClose,
  onPanel,
  onSignOut,
  onDismiss,
  onOpenAgentSkills,
}: {
  panel?: AgentPanel;
  onDismiss: () => void;
  onClose: () => void;
  onPanel: (panel: AgentPanel) => void;
  onSignOut: () => void;
  /** 解锁更多的能力：进入当前 Agent 详情设置的「技能」分区，由 AgentProductShell 持有实现。 */
  onOpenAgentSkills: () => void;
}) {
  const { t } = useTranslation();
  const { current } = useAgentSpace();
  const { navigate } = useWorkspace();
  // 能力卡片点击后展示的技能详情 id；作为兄弟节点挂载，避免与 AgentMoreSheet 嵌套 Modal。
  const [inspectSkillId, setInspectSkillId] = useState<string | null>(null);
  if (!panel) return null;
  if (panel === "more")
    return (
      <>
        <AgentMoreSheet
          onClose={onClose}
          onPanel={onPanel}
          onOpenAgentSkills={onOpenAgentSkills}
          // 「今天」是页面而非面板：先关掉当前弹层，再切到 today 页。
          onOpenToday={() => {
            onClose();
            navigate("today");
          }}
          onInspectSkill={setInspectSkillId}
        />
        {inspectSkillId && (
          <AgentSkillInspectSheet
            skillId={inspectSkillId}
            onClose={() => setInspectSkillId(null)}
          />
        )}
      </>
    );
  if (panel === "create") return <CreateAgentSheet onClose={onClose} onCreated={onClose} />;
  if (panel === "create-channel")
    return <CreateChannelSheet onClose={onClose} onCreated={onClose} />;
  if (panel === "preferences") return <PreferencesSheet onClose={onClose} />;
  if (panel === "memory")
    return (
      <Sheet botLayout title={t("agent.memory")} onClose={onClose} wide>
        <PreferencesScreen embedded />
      </Sheet>
    );
  if (panel === "watchlist-add") return <WatchlistAddSheet onClose={onDismiss} />;
  if (panel === "watchlist")
    return (
      <Sheet botLayout title={t("agentSpace.watchlistAndPortfolio")} onClose={onClose} wide>
        <WatchlistHubScreen mode="embedded" onOpenChat={onClose} />
      </Sheet>
    );
  if (panel === "tasks")
    return (
      <Sheet botLayout title={t("agentSpace.tasks")} onClose={onDismiss} wide>
        {/* 任务为全局视图：汇总所有 Agent 的全部任务，不按当前 Agent 过滤。 */}
        <TaskHubScreen initialTab="tasks" />
      </Sheet>
    );
  if (panel === "files")
    return (
      <Sheet botLayout title={t("agentSpace.library")} onClose={onClose} wide>
        {/* 投入分析会把提示词预填进对话，这里先关掉弹层让用户看到输入框。 */}
        <FilesScreen embedded onOpenChat={onClose} />
      </Sheet>
    );
  if (panel === "insights") return <InsightsSheet onClose={onClose} />;
  if (panel === "brief")
    return (
      <Sheet botLayout title={t("agentSpace.marketBrief")} onClose={onClose} wide>
        <MarketBriefingCard plain onRequestClose={onClose} />
      </Sheet>
    );
  if (panel === "capabilities")
    return (
      <Sheet
        botLayout
        title={`${t("agentSpace.skillCenter")} · ${current.name}`}
        onClose={onClose}
        wide
      >
        <CapabilityHubScreen />
      </Sheet>
    );
  if (panel === "account")
    return (
      <Sheet botLayout title={t("agentSpace.account")} onClose={onClose} wide>
        <AccountScreen onSignOut={onSignOut} onOpenPreferences={() => onPanel("preferences")} />
      </Sheet>
    );
  return null;
}
