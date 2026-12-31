import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { type Channel, normalizeChannelAvatar } from "../../../packages/domain/src/channel";
import { AccountScreen } from "./account";
import { AccountAvatar } from "./account-avatar";
import { AgentFloatingHeader, floatingHeaderClearance } from "./agent-floating-header";
import { agentLayout } from "./agent-layout";
import { AgentMailHubScreen } from "./agent-mail-hub";
import { AgentOnboarding } from "./agent-onboarding";
import { AgentOrb } from "./agent-orb";
import { AgentSettingsScreen, type AgentSettingsTab } from "./agent-settings-screen";
import {
  AgentMoreContent,
  type AgentPanel,
  AgentSheets,
  AgentSkillInspectSheet,
} from "./agent-sheets";
import { AgentSideDrawer } from "./agent-side-drawer";
import { useAgentSpace } from "./agent-space";
import {
  type AgentDefinition,
  onboardingPreferenceContext,
  onboardingSummary,
} from "./agent-space-model";
import { IdeasScreen } from "./agent-ui";
import { AgentWorkList } from "./agent-work-dialog";
import { useAgentWorkspace } from "./agent-workspace";
import { Text } from "./app-text";
import { CapabilityHubScreen } from "./capability-hub";
import { ChannelChatScreen } from "./channel-chat";
import { ChannelRail } from "./channel-rail";
import { ChannelSettingsScreen, type ChannelSettingsTab } from "./channel-settings-screen";
import { useChannels } from "./channels";
import { ChatScreen, WorkspaceTools } from "./chat";
import { ColumnResizeHandle } from "./column-resize-handle";
import { ComputerScreen } from "./computer";
import { columnMaxWidth, desktopColumns } from "./desktop-columns";
import { Details, SettingsScreen } from "./details";
import { useTranslation } from "./i18n";
import { LOCALE_LABELS } from "./i18n/types";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  CircleUserRound,
  Crown,
  Languages,
  LogOut,
  MessageCircle,
  MoreHorizontal,
  Plus,
  Search,
  Settings2,
  Trash2,
  UserPlus,
  X,
} from "./icons";
import { IdeasOverlay } from "./ideas-overlay";
import { IosStack } from "./ios-stack";
import { type BotPreview, type HomePreviews, latestReplyPreview } from "./mobile-bots";
import { MobileBotsHome } from "./mobile-bots-home";
import { ModalOverlay } from "./modal-overlay";
import { unreadCount } from "./notification-actions";
import { PinnedSkillsTag } from "./pinned-skills-tag";
import { delegatedSectionTitle } from "./plan-card";
import { PreferencesScreen } from "./preferences-screen";
import { BrowserScreen, CalendarScreen, FilesScreen, MailScreen, TodayScreen } from "./screens";
import { GlobalSearchSheet } from "./search-sheet";
import { formatCredits, planLabelKey, useCreditSummary } from "./subscription";
import { TaskHubScreen } from "./task-hub";
import { breakpoints } from "./theme";
import { Toast, type ToastState } from "./toast";
import {
  Button,
  colors,
  ErrorNotice,
  fonts,
  HoverPressable,
  IconButton,
  radius,
  Sheet,
  s,
  semantic,
  shadow,
  sizing,
  space,
  typography,
} from "./ui";
import { useDesktopColumns } from "./use-desktop-columns";
import { useViewScroll } from "./use-view-scroll";
import { WatchlistHubScreen } from "./watchlist-hub";
import { type ComposerPrompt, type Detail, useWorkspace } from "./workspace";

/** 行尾「更多」按钮的锚点：用窗口坐标把菜单贴在按钮下方，滚出边界也能正常展示。 */
type AgentMenuAnchor = {
  agent: AgentDefinition;
  x: number;
  y: number;
  width: number;
  height: number;
};

type ChannelMenuAnchor = {
  channel: Channel;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** 菜单行：置顶 / 取消置顶、进入设置、删除。 */
function AgentMenuRow({
  icon: Icon,
  label,
  onPress,
  danger = false,
}: {
  icon: typeof Settings2;
  label: string;
  onPress: () => void;
  danger?: boolean;
}) {
  return (
    <HoverPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed, hovered }) => ({
        minHeight: 36,
        flexDirection: "row",
        alignItems: "center",
        gap: space.xs,
        paddingHorizontal: space.tight,
        paddingVertical: space.compact,
        borderRadius: radius.control,
        backgroundColor: pressed
          ? danger
            ? colors.errorSoft
            : colors.overlay2
          : hovered
            ? danger
              ? colors.errorSoft
              : colors.overlay1
            : "transparent",
      })}
    >
      <Icon size={14} strokeWidth={1.7} color={danger ? colors.danger : colors.muted} />
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          fontSize: 13,
          lineHeight: 20,
          fontWeight: "500",
          color: danger ? colors.danger : colors.text,
        }}
      >
        {label}
      </Text>
    </HoverPressable>
  );
}

/**
 * Agent 行的操作菜单。
 *
 * 用透明 Modal 承载：左侧栏是可滚动的，行内绝对定位的浮层会被裁掉；
 * 也没有整屏遮罩，点空白处即关闭，接近桌面端的下拉菜单手感。
 */
function AgentMenu({
  anchor,
  onClose,
  onSettings,
  onTogglePin,
  onDelete,
}: {
  anchor: AgentMenuAnchor;
  onClose: () => void;
  onSettings: () => void;
  onTogglePin: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const { width, height } = useWindowDimensions();
  const menuWidth = Math.min(160, width - 24);
  const rows = anchor.agent.system ? 1 : 3;
  const menuHeight = 10 + rows * 34 + (anchor.agent.system ? 0 : 7);
  // 默认贴按钮右下方展开；底部空间不够就翻到上方。
  const left = Math.max(12, Math.min(anchor.x + anchor.width - menuWidth, width - menuWidth - 12));
  const below = anchor.y + anchor.height + 6;
  const top = below + menuHeight > height - 12 ? Math.max(12, anchor.y - menuHeight - 6) : below;
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose}>
      <View style={{ flex: 1 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("ui.closeDetails")}
          onPress={onClose}
          style={{ flex: 1 }}
        />
        <View
          style={{
            position: "absolute",
            top,
            left,
            width: menuWidth,
            padding: space.xxs,
            gap: space.hairline,
            borderWidth: 1,
            borderColor: colors.line,
            borderRadius: radius.card,
            backgroundColor: colors.paper,
            ...shadow.sheet,
          }}
        >
          {!anchor.agent.system && (
            <AgentMenuRow
              icon={anchor.agent.pinned ? ArrowDown : ArrowUp}
              label={anchor.agent.pinned ? t("agentSpace.unpinAgent") : t("agentSpace.pinAgent")}
              onPress={onTogglePin}
            />
          )}
          <AgentMenuRow icon={Settings2} label={t("details.settingsTitle")} onPress={onSettings} />
          {!anchor.agent.system && (
            <>
              <View style={{ height: 1, marginVertical: 3, backgroundColor: colors.line }} />
              <AgentMenuRow
                danger
                icon={Trash2}
                label={t("agentSpace.deleteAgent")}
                onPress={onDelete}
              />
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

/**
 * 频道行的操作菜单：置顶 / 取消置顶、进入详情、删除频道。
 * 与 AgentMenu 同款透明 Modal 承载，点空白处即关闭。
 */
function ChannelMenu({
  anchor,
  onClose,
  onTogglePin,
  onSettings,
  onDelete,
}: {
  anchor: ChannelMenuAnchor;
  onClose: () => void;
  onTogglePin: () => void;
  onSettings: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const { width, height } = useWindowDimensions();
  const menuWidth = Math.min(160, width - 24);
  const rows = 3;
  const menuHeight = 10 + rows * 34 + 7;
  const left = Math.max(12, Math.min(anchor.x + anchor.width - menuWidth, width - menuWidth - 12));
  const below = anchor.y + anchor.height + 6;
  const top = below + menuHeight > height - 12 ? Math.max(12, anchor.y - menuHeight - 6) : below;
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose}>
      <View style={{ flex: 1 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("ui.closeDetails")}
          onPress={onClose}
          style={{ flex: 1 }}
        />
        <View
          style={{
            position: "absolute",
            top,
            left,
            width: menuWidth,
            padding: space.xxs,
            gap: space.hairline,
            borderWidth: 1,
            borderColor: colors.line,
            borderRadius: radius.card,
            backgroundColor: colors.paper,
            ...shadow.sheet,
          }}
        >
          <AgentMenuRow
            icon={anchor.channel.pinned ? ArrowDown : ArrowUp}
            label={anchor.channel.pinned ? t("channels.unpinChannel") : t("channels.pinChannel")}
            onPress={onTogglePin}
          />
          <AgentMenuRow icon={Settings2} label={t("channels.openSettings")} onPress={onSettings} />
          <View style={{ height: 1, marginVertical: 3, backgroundColor: colors.line }} />
          <AgentMenuRow danger icon={Trash2} label={t("channels.deleteTitle")} onPress={onDelete} />
        </View>
      </View>
    </Modal>
  );
}

/** 侧栏「新建」入口的锚点：用窗口坐标把选择菜单贴在按钮下方。 */
type CreateEntryAnchor = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * 侧栏底部的「新建」选择菜单：合并了「新建频道」和「创建 Agent」两个入口。
 * 与 AgentMenu 同款透明 Modal 承载，点空白处即关闭。
 */
function CreateEntryMenu({
  anchor,
  onClose,
  onCreateChannel,
  onCreateAgent,
}: {
  anchor: CreateEntryAnchor;
  onClose: () => void;
  onCreateChannel: () => void;
  onCreateAgent: () => void;
}) {
  const { t } = useTranslation();
  const { width, height } = useWindowDimensions();
  const menuWidth = Math.min(180, width - 24);
  // 两行菜单 + 分隔线的高度，和 AgentMenu / ChannelMenu 用同一套估算方式。
  const menuHeight = 10 + 2 * 34 + 7;
  // 「新建」按钮横向占满整个侧栏，菜单对齐按钮左边缘，正好落在「+ 新建」文字下方靠左。
  const left = Math.max(12, Math.min(anchor.x, width - menuWidth - 12));
  // 默认贴在「新建」按钮下方；手机抽屉里按钮靠底部，向下会超出屏幕时翻到上方，
  // 保证「创建 Agent / 新建频道」选择菜单在手机上一定可见（与电脑端一致）。
  const below = anchor.y + anchor.height + 6;
  const top = below + menuHeight > height - 12 ? Math.max(12, anchor.y - menuHeight - 6) : below;
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose}>
      <View style={{ flex: 1 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("ui.closeDetails")}
          onPress={onClose}
          style={{ flex: 1 }}
        />
        <View
          testID="create-entry-menu"
          style={{
            position: "absolute",
            top,
            left,
            width: menuWidth,
            padding: space.xxs,
            gap: space.hairline,
            borderWidth: 1,
            borderColor: colors.line,
            borderRadius: radius.card,
            backgroundColor: colors.paper,
            ...shadow.sheet,
          }}
        >
          <AgentMenuRow icon={Bot} label={t("agentSpace.createAgent")} onPress={onCreateAgent} />
          <View style={{ height: 1, marginVertical: 3, backgroundColor: colors.line }} />
          <AgentMenuRow
            icon={MessageCircle}
            label={t("channels.create")}
            onPress={onCreateChannel}
          />
        </View>
      </View>
    </Modal>
  );
}

function AgentListItem({
  agent,
  active,
  preview,
  detailed = false,
  onPress,
  onOpenMenu,
}: {
  agent: AgentDefinition;
  active: boolean;
  /** 最近一条回复的内容（没有回复时为空），列表第二行小字展示。 */
  preview?: string;
  /** 电脑侧栏用手机首页的两行样式。抽屉里的紧凑列表保持单行。 */
  detailed?: boolean;
  onPress: () => void;
  onOpenMenu: (anchor: AgentMenuAnchor) => void;
}) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const moreRef = useRef<View>(null);
  const openMenu = () => {
    moreRef.current?.measureInWindow((x, y, width, height) => {
      onOpenMenu({ agent, x, y, width, height });
    });
  };
  // 左侧栏列表只显示智能体/频道名字，不再拼接职责后缀。
  const label = agent.name;
  if (detailed) {
    return (
      <View
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={{
          borderRadius: radius.sheet,
          backgroundColor: active ? colors.sky : hovered ? colors.overlay1 : "transparent",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ selected: active }}
          onPress={onPress}
          style={{
            minHeight: 68,
            paddingVertical: space.sm,
            paddingLeft: space.xs,
            paddingRight: space.xl,
            borderRadius: radius.sheet,
            flexDirection: "row",
            alignItems: "center",
            gap: space.sm,
          }}
        >
          {/* 系统内置智能体（蓝色 orb + 光晕）视觉偏重，略缩小一号与下方自建智能体的浅色 logo 观感一致 */}
          <AgentOrb avatar={agent.avatar} size={agent.system ? 40 : 44} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ ...typography.agentName, color: colors.text }}>
              {label}
            </Text>
            {/* 第二行小字：最近一条回复的开头；还没回复过就显示「还没有消息」。 */}
            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 20, color: colors.muted }}>
              {preview || t("agentSpace.noBotMessages")}
            </Text>
          </View>
        </Pressable>
        <Pressable
          ref={moreRef}
          accessibilityRole="button"
          accessibilityLabel={t("ui.moreActions")}
          accessibilityHint={agent.name}
          hitSlop={4}
          pointerEvents={hovered ? "auto" : "none"}
          onPress={openMenu}
          style={({ pressed }) => ({
            position: "absolute",
            top: 10,
            right: space.md,
            width: 26,
            height: 26,
            borderRadius: radius.badge,
            alignItems: "center",
            justifyContent: "center",
            opacity: hovered ? 1 : 0,
            backgroundColor: pressed ? colors.overlay2 : "transparent",
          })}
        >
          <MoreHorizontal
            size={16}
            strokeWidth={1.8}
            color={active || hovered ? colors.muted : colors.faint}
          />
        </Pressable>
      </View>
    );
  }
  return (
    <View
      // 整行悬停底色：让「切换对话」与右侧「更多」读起来是同一行。
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderRadius: radius.control,
        backgroundColor: active ? colors.sky : hovered ? colors.overlay1 : "transparent",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={agent.name}
        accessibilityState={{ selected: active }}
        onPress={onPress}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          minHeight: sizing.touch,
          paddingLeft: space.xs,
          paddingRight: space.xxs,
          paddingVertical: space.xxs,
          borderRadius: radius.control,
          backgroundColor: pressed ? colors.overlay1 : "transparent",
          flexDirection: "row",
          alignItems: "center",
          gap: space.sm,
        })}
      >
        <AgentOrb avatar={agent.avatar} size={agent.system ? 28 : 30} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: 13,
              lineHeight: 17,
              fontWeight: active ? "600" : "500",
              color: active ? colors.primaryStrong : colors.text,
            }}
          >
            {agent.name}
          </Text>
        </View>
      </Pressable>
      <Pressable
        ref={moreRef}
        accessibilityRole="button"
        accessibilityLabel={t("ui.moreActions")}
        accessibilityHint={agent.name}
        hitSlop={4}
        onPress={openMenu}
        style={({ pressed }) => ({
          width: 26,
          height: 26,
          marginRight: 4,
          borderRadius: radius.badge,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? colors.overlay2 : "transparent",
        })}
      >
        <MoreHorizontal
          size={16}
          strokeWidth={1.8}
          color={active || hovered ? colors.muted : colors.faint}
        />
      </Pressable>
    </View>
  );
}

/** 频道列表项（M2）：与 Agent 列表项同级的群聊入口，用群组图标区分。 */
function ChannelListItem({
  channel,
  active,
  preview,
  detailed = false,
  onPress,
  onOpenMenu,
}: {
  channel: Channel;
  active: boolean;
  /** 频道里最近一条成员回复的内容（没有回复时为空）。 */
  preview?: string;
  detailed?: boolean;
  onPress: () => void;
  onOpenMenu: (anchor: ChannelMenuAnchor) => void;
}) {
  const { t } = useTranslation();
  const { agents } = useAgentSpace();
  const [hovered, setHovered] = useState(false);
  const moreRef = useRef<View>(null);
  const members = channel.agentIds
    .map((id) => agents.find((a) => a.id === id))
    .filter((m): m is NonNullable<typeof m> => Boolean(m));
  const openMenu = () => {
    moreRef.current?.measureInWindow((x, y, width, height) => {
      onOpenMenu({ channel, x, y, width, height });
    });
  };
  const avatarView = (size: number) => (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius.full,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.sky,
      }}
    >
      <AgentOrb avatar={normalizeChannelAvatar(channel.avatar)} size={Math.round(size * 0.7)} />
    </View>
  );

  if (detailed) {
    return (
      <View
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={{
          borderRadius: radius.sheet,
          backgroundColor: active ? colors.sky : hovered ? colors.overlay1 : "transparent",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={channel.name}
          accessibilityState={{ selected: active }}
          onPress={onPress}
          style={{
            minHeight: 68,
            paddingVertical: space.sm,
            paddingLeft: space.xs,
            paddingRight: space.xl,
            borderRadius: radius.sheet,
            flexDirection: "row",
            alignItems: "center",
            gap: space.sm,
          }}
        >
          {avatarView(44)}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "baseline" }}>
              <Text
                numberOfLines={1}
                style={{ ...typography.agentName, color: colors.text, flexShrink: 1 }}
              >
                {channel.name}
              </Text>
              <Text
                style={{ fontSize: 14, color: colors.faint, marginLeft: 6 }}
              >{`(${members.length})`}</Text>
            </View>
            {/* 与 Agent 行一致：第二行显示最近一条成员回复，没有回复时提示「还没有消息」。 */}
            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 20, color: colors.muted }}>
              {preview || t("agentSpace.noBotMessages")}
            </Text>
          </View>
        </Pressable>
        <Pressable
          ref={moreRef}
          accessibilityRole="button"
          accessibilityLabel={t("ui.moreActions")}
          accessibilityHint={channel.name}
          hitSlop={4}
          pointerEvents={hovered ? "auto" : "none"}
          onPress={openMenu}
          style={({ pressed }) => ({
            position: "absolute",
            top: 10,
            right: space.md,
            width: 26,
            height: 26,
            borderRadius: radius.badge,
            alignItems: "center",
            justifyContent: "center",
            opacity: hovered ? 1 : 0,
            backgroundColor: pressed ? colors.overlay2 : "transparent",
          })}
        >
          <MoreHorizontal
            size={16}
            strokeWidth={1.8}
            color={active || hovered ? colors.muted : colors.faint}
          />
        </Pressable>
      </View>
    );
  }
  return (
    <View
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderRadius: radius.control,
        backgroundColor: active ? colors.sky : hovered ? colors.overlay1 : "transparent",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={channel.name}
        accessibilityState={{ selected: active }}
        onPress={onPress}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          minHeight: sizing.touch,
          paddingLeft: space.xs,
          paddingRight: space.xxs,
          paddingVertical: space.xxs,
          borderRadius: radius.control,
          backgroundColor: pressed ? colors.overlay1 : "transparent",
          flexDirection: "row",
          alignItems: "center",
          gap: space.sm,
        })}
      >
        {avatarView(30)}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: 13,
              lineHeight: 17,
              fontWeight: active ? "600" : "500",
              color: active ? colors.primaryStrong : colors.text,
            }}
          >
            {channel.name}
            <Text style={{ fontSize: 12, color: colors.faint, fontWeight: "400", marginLeft: 6 }}>
              {`(${members.length})`}
            </Text>
          </Text>
        </View>
      </Pressable>
      <Pressable
        ref={moreRef}
        accessibilityRole="button"
        accessibilityLabel={t("ui.moreActions")}
        accessibilityHint={channel.name}
        hitSlop={4}
        onPress={openMenu}
        style={({ pressed }) => ({
          width: 26,
          height: 26,
          marginRight: 4,
          borderRadius: radius.badge,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? colors.overlay2 : "transparent",
        })}
      >
        <MoreHorizontal
          size={16}
          strokeWidth={1.8}
          color={active || hovered ? colors.muted : colors.faint}
        />
      </Pressable>
    </View>
  );
}

function AccountMenuRow({
  icon: Icon,
  title,
  detail,
  onPress,
}: {
  icon: typeof Settings2;
  title: string;
  detail?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 40,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderRadius: radius.control,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        backgroundColor: pressed ? colors.overlay1 : "transparent",
      })}
    >
      <View
        style={{
          width: 30,
          height: 30,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 8,
          backgroundColor: colors.surfaceSoft,
        }}
      >
        <Icon size={16} color={colors.text} strokeWidth={1.7} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: 13, fontWeight: "500", color: colors.text }}>{title}</Text>
        {!!detail && (
          <Text numberOfLines={1} style={[s.small, { fontSize: 10, lineHeight: 15 }]}>
            {detail}
          </Text>
        )}
      </View>
      <ChevronRight size={14} color={colors.faint} />
    </Pressable>
  );
}

/**
 * 语言项：点击后在行右侧（抽屉里为下方）浮出语言小窗，选中即刻生效，
 * 不再跳转到设置里的语言子页面；悬停不展开、也不给悬停底色。
 */
function LanguageMenuRow({ compact }: { compact: boolean }) {
  const { locale, locales, setLocale, t } = useTranslation();
  const [open, setOpen] = useState(false);
  const current = LOCALE_LABELS[locale];

  return (
    <View style={{ zIndex: 20 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("common.language")}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={({ pressed }) => ({
          minHeight: 40,
          paddingHorizontal: 8,
          paddingVertical: 6,
          borderRadius: radius.control,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          backgroundColor: pressed ? colors.overlay1 : "transparent",
        })}
      >
        <View
          style={{
            width: 30,
            height: 30,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 8,
            backgroundColor: colors.surfaceSoft,
          }}
        >
          <Languages size={16} color={colors.text} strokeWidth={1.7} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: 13, fontWeight: "500", color: colors.text }}>
            {t("common.language")}
          </Text>
          <Text numberOfLines={1} style={[s.small, { fontSize: 10, lineHeight: 15 }]}>
            {current.native}
          </Text>
        </View>
        <ChevronRight size={14} color={colors.faint} />
      </Pressable>
      {open && (
        <View
          style={{
            position: "absolute",
            // 桌面窄栏时菜单左侧还有横向空间，小窗贴在行右侧浮出，避免遮住下面的设置项；
            // 抽屉里空间不足，改为覆盖在下方选项上。
            ...(compact ? { top: 44, left: 6 } : { top: 0, left: "100%" as const }),
            width: 160,
            padding: space.xxs,
            gap: space.hairline,
            zIndex: 30,
            borderWidth: 1,
            borderColor: colors.line,
            borderRadius: radius.card,
            backgroundColor: colors.paper,
            ...shadow.sheet,
          }}
        >
          {locales.map((item) => {
            const meta = LOCALE_LABELS[item];
            const selected = item === locale;
            return (
              <HoverPressable
                key={item}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={meta.english}
                onPress={() => {
                  setLocale(item);
                  setOpen(false);
                }}
                style={({ pressed, hovered }) => ({
                  minHeight: 32,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 9,
                  paddingVertical: 6,
                  borderRadius: radius.badge,
                  backgroundColor: selected
                    ? colors.sky
                    : pressed
                      ? colors.overlay2
                      : hovered
                        ? colors.overlay1
                        : "transparent",
                })}
              >
                <Text
                  style={{
                    flex: 1,
                    fontSize: 12,
                    fontWeight: selected ? "600" : "500",
                    color: colors.text,
                  }}
                >
                  {meta.native}
                </Text>
                {selected && <Check size={13} color={colors.primary} />}
              </HoverPressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

function AccountMenu({
  name,
  email,
  avatarUrl,
  compact,
  anchor,
  onClose,
  onProfile,
  onSettings,
  onSignOut,
}: {
  name: string;
  email: string;
  avatarUrl?: string;
  compact: boolean;
  /** 手机首页把头像菜单贴在左下角头像上方（坐标随头像行位置传入）。不传时仍贴在底栏头像上方。 */
  anchor?: { bottom: number; left: number };
  onClose: () => void;
  onProfile: () => void;
  onSettings: () => void;
  onSignOut: () => void;
}) {
  const { t } = useTranslation();
  const { open, api } = useWorkspace();
  const credits = useCreditSummary(api);
  const { width } = useWindowDimensions();
  const menuWidth = Math.min(compact ? 300 : 286, width - 32);
  return (
    <ModalOverlay transition="fade" backdrop="subtle" onRequestClose={onClose}>
      <View style={{ flex: 1 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("ui.closeDetails")}
          onPress={onClose}
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
          }}
        />
        <View
          testID="account-menu"
          accessibilityViewIsModal
          style={{
            position: "absolute",
            ...(anchor
              ? { bottom: anchor.bottom, left: anchor.left }
              : { left: compact ? space.md : space.sm, bottom: compact ? 72 : 58 }),
            width: menuWidth,
            padding: space.compact,
            borderWidth: 1,
            borderColor: colors.line,
            borderRadius: radius.card,
            backgroundColor: colors.paper,
            ...shadow.sheet,
          }}
        >
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 9,
              flexDirection: "row",
              alignItems: "center",
              gap: 11,
            }}
          >
            <AccountAvatar avatarUrl={avatarUrl} name={name} size={40} borderRadius={999} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                numberOfLines={1}
                style={{ fontSize: 14, fontWeight: "600", color: colors.text }}
              >
                {name}
              </Text>
              <Text numberOfLines={1} style={[s.small, { fontSize: 10, lineHeight: 15 }]}>
                {email || t("app.profileUnset")}
              </Text>
            </View>
          </View>
          <View style={{ height: 1, marginVertical: 6, backgroundColor: colors.line }} />
          <AccountMenuRow
            icon={CircleUserRound}
            title={t("app.profileDetails")}
            onPress={onProfile}
          />
          <AccountMenuRow
            icon={CircleDollarSign}
            title={t("subscription.creditsRow")}
            detail={
              credits
                ? t("subscription.creditsRowValue", { count: formatCredits(credits.balance) })
                : undefined
            }
            onPress={() => {
              onClose();
              open({ type: "credits" });
            }}
          />
          <AccountMenuRow
            icon={Crown}
            title={t("subscription.planRow")}
            detail={credits ? t(planLabelKey(credits.planId)) : undefined}
            onPress={() => {
              onClose();
              open({ type: "subscription" });
            }}
          />
          <AccountMenuRow
            icon={UserPlus}
            title={t("subscription.inviteRow")}
            detail={t("subscription.inviteRowDetail", { count: 500 })}
            onPress={() => {
              onClose();
              open({ type: "invite" });
            }}
          />
          <LanguageMenuRow compact={compact} />
          <AccountMenuRow
            icon={Settings2}
            title={t("details.settingsTitle")}
            onPress={onSettings}
          />
          <View style={{ height: 1, marginVertical: 6, backgroundColor: colors.line }} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("app.signOutLabel")}
            onPress={onSignOut}
            style={({ pressed }) => ({
              minHeight: 40,
              paddingHorizontal: 8,
              borderRadius: radius.control,
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              backgroundColor: pressed ? colors.errorSoft : "transparent",
            })}
          >
            <LogOut size={16} color={colors.danger} strokeWidth={1.7} />
            <Text style={{ flex: 1, fontSize: 13, fontWeight: "500", color: colors.danger }}>
              {t("app.signOutLabel")}
            </Text>
          </Pressable>
        </View>
      </View>
    </ModalOverlay>
  );
}

function AgentRail({
  onOpen,
  onSearch,
  onSignOut,
  onClose,
  compact = false,
  desktopLikeCompactFooter = false,
}: {
  onOpen: (panel: AgentPanel) => void;
  onSearch: () => void;
  onSignOut: () => void;
  onClose?: () => void;
  compact?: boolean;
  desktopLikeCompactFooter?: boolean;
}) {
  const { t } = useTranslation();
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  /** 待删除的 Agent：菜单里点删除后弹出确认弹窗，确认才真正移除。 */
  const [pendingDelete, setPendingDelete] = useState<AgentDefinition>();
  const [menuAnchor, setMenuAnchor] = useState<AgentMenuAnchor>();
  const [channelMenuAnchor, setChannelMenuAnchor] = useState<ChannelMenuAnchor>();
  /** 侧栏底部「新建」按钮的选择菜单锚点。 */
  const [createEntryAnchor, setCreateEntryAnchor] = useState<CreateEntryAnchor>();
  const createEntryRef = useRef<View>(null);
  /** 待删除的频道：频道菜单里点删除后弹出确认弹窗。 */
  const [pendingDeleteChannel, setPendingDeleteChannel] = useState<Channel>();
  const { agents, current, selectAgent, deleteAgent, setAgentPinned } = useAgentSpace();
  const { channels, currentChannelId, selectChannel, deleteChannel, updateChannel } = useChannels();
  // 排序规则：系统内置默认 Agent 永远置顶 → 用户置顶的 → 其余（同组内保持创建顺序）。
  const orderedAgents = useMemo(
    () =>
      [...agents].sort((a, b) => {
        if (a.system !== b.system) return a.system ? -1 : 1;
        const pinnedDiff = Number(!!b.pinned) - Number(!!a.pinned);
        if (pinnedDiff !== 0) return pinnedDiff;
        return 0;
      }),
    [agents],
  );
  // 列表分块：系统智能体独占最顶部；置顶 Agent 与置顶频道一起构成「置顶区」，
  // 排在自然列表最前面，但永远不会盖过系统智能体。
  const { systemAgents, pinnedAgents, restAgents } = useMemo(() => {
    const system: AgentDefinition[] = [];
    const pinned: AgentDefinition[] = [];
    const rest: AgentDefinition[] = [];
    for (const agent of orderedAgents) {
      if (agent.system) system.push(agent);
      else if (agent.pinned) pinned.push(agent);
      else rest.push(agent);
    }
    return { systemAgents: system, pinnedAgents: pinned, restAgents: rest };
  }, [orderedAgents]);
  // 频道分块：置顶频道进入顶部置顶区，与置顶 Agent 并列；其余频道留在自然列表。
  const { pinnedChannels, restChannels } = useMemo(() => {
    const pinned: Channel[] = [];
    const rest: Channel[] = [];
    for (const channel of channels) {
      (channel.pinned ? pinned : rest).push(channel);
    }
    return { pinnedChannels: pinned, restChannels: rest };
  }, [channels]);
  const { navigate, open, workspace, api } = useWorkspace();
  const { data: agentData } = useAgentWorkspace();
  // 列表第二行的小字：Agent 取最近一条助手回复，频道取最近一条成员回复。
  // 切换会话时重新拉一次，回到列表就能看到刚聊完的那条回复。
  const [previews, setPreviews] = useState<Record<string, BotPreview | null>>({});
  const [channelPreviews, setChannelPreviews] = useState<Record<string, BotPreview | null>>({});
  const agentKey = agents.map((agent) => agent.id).join("|");
  const channelKey = channels.map((channel) => channel.id).join("|");
  useEffect(() => {
    // 侧栏逐个会话请求同样是 N+1（切会话时重拉一次），叠加海外库延迟很慢。
    // 改成一次批量请求，前端继续用同一套纯函数算文案。
    let alive = true;
    void api
      .request<HomePreviews>("/api/home/previews")
      .then((result) => {
        if (!alive) return;
        const nextAgents: Record<string, BotPreview | null> = {};
        for (const agent of agents) {
          nextAgents[agent.id] = latestReplyPreview(result.agents[agent.threadId] ?? []);
        }
        const nextChannels: Record<string, BotPreview | null> = {};
        for (const channel of channels) {
          // 频道里只有成员（member）发言算「回复」，用户自己的话不算。
          nextChannels[channel.id] = latestReplyPreview(result.channels[channel.id] ?? [], [
            "member",
          ]);
        }
        setPreviews(nextAgents);
        setChannelPreviews(nextChannels);
      })
      // 预览只是列表第二行的小字，拉取失败时保持「还没有消息」，不影响列表本身。
      .catch((error) => {
        if (!alive) return;
        console.error("Failed to load home previews", error);
      });
    return () => {
      alive = false;
    };
  }, [api, agentKey, channelKey, current.id, currentChannelId]);
  const unreadNotifications = unreadCount(agentData?.notifications);
  const accountNickname = workspace.profile.name.trim() || t("agentSpace.account");
  const choose = (agent: AgentDefinition) => {
    // 频道与 Agent 的对话互斥：选 Agent 必须退出频道，否则正文还停在群聊。
    selectChannel(null);
    selectAgent(agent.id);
    navigate("chat");
    onClose?.();
  };
  /** 进入某个 Agent 的设置页：先切换 current，设置页才读得到它。 */
  const openAgentSettings = (agent: AgentDefinition) => {
    selectChannel(null);
    selectAgent(agent.id);
    navigate("agent");
    onClose?.();
  };
  /** 进入某个频道的详情页：先选中频道，设置页才读得到它。 */
  const openChannelSettings = (channel: Channel) => {
    selectChannel(channel.id);
    navigate("channel");
    onClose?.();
  };
  /** 频道行：置顶区与普通区复用同一渲染，避免出现三份重复代码。 */
  const renderChannel = (channel: Channel) => (
    <ChannelListItem
      key={channel.id}
      channel={channel}
      active={channel.id === currentChannelId}
      preview={channelPreviews[channel.id]?.text}
      detailed={!compact}
      onPress={() => {
        selectChannel(channel.id);
        navigate("chat");
        onClose?.();
      }}
      onOpenMenu={setChannelMenuAnchor}
    />
  );
  return (
    <View
      style={{
        width: "100%",
        height: "100%",
        paddingHorizontal: compact ? space.lg : space.md,
        paddingTop: compact ? 44 : space.lg,
        paddingBottom: compact ? space.md : space.lg,
        borderRightWidth: compact ? 0 : 1,
        borderRightColor: colors.line,
        backgroundColor: colors.surfaceRaised,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("agentSpace.backToChat")}
          onPress={() => {
            navigate("chat");
            onClose?.();
          }}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10 }}
        >
          <Image
            source={require("../assets/logo.png")}
            resizeMode="contain"
            style={{ width: 28, height: 28, flexShrink: 0 }}
          />
          <View style={{ flex: 1 }}>
            <Text
              style={{
                color: colors.text,
                fontSize: 17,
                lineHeight: 26,
                fontWeight: "600",
                letterSpacing: 1.6,
                fontFamily: fonts.serif,
              }}
            >
              {t("common.agentName")}
            </Text>
          </View>
        </Pressable>
        <HoverPressable
          accessibilityRole="button"
          accessibilityLabel={t("app.notificationsLabel", { count: unreadNotifications })}
          onPress={() => {
            onClose?.();
            open({ type: "notifications" });
          }}
          style={({ pressed, hovered }) => ({
            width: 34,
            height: 34,
            borderRadius: radius.control,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? colors.overlay3 : hovered ? colors.overlay2 : "transparent",
          })}
        >
          <View>
            <Bell size={16} strokeWidth={1.7} color={colors.muted} />
            {unreadNotifications > 0 && (
              <View
                style={{
                  position: "absolute",
                  top: -2,
                  right: -2,
                  width: 7,
                  height: 7,
                  borderRadius: 4,
                  backgroundColor: colors.primary,
                }}
              />
            )}
          </View>
        </HoverPressable>
        <IconButton
          icon={Search}
          label={t("search.title")}
          onPress={() => {
            onClose?.();
            onSearch();
          }}
        />
        {compact && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("ui.closeDetails")}
            onPress={onClose}
            style={{ width: 38, height: 38, alignItems: "center", justifyContent: "center" }}
          >
            <X size={18} color={colors.muted} />
          </Pressable>
        )}
      </View>

      <ScrollView
        style={{ flex: 1, marginTop: space.lg }}
        contentContainerStyle={{ gap: space.xxs, paddingBottom: space.lg }}
        showsVerticalScrollIndicator={false}
      >
        {/* 系统智能体永远在最顶部，不参与置顶，也不会被置顶项盖过。 */}
        {systemAgents.map((agent) => (
          <AgentListItem
            key={agent.id}
            agent={agent}
            active={agent.id === current.id && !currentChannelId}
            preview={previews[agent.id]?.text}
            detailed={!compact}
            onPress={() => choose(agent)}
            onOpenMenu={setMenuAnchor}
          />
        ))}
        {/* 置顶区：置顶 Agent + 置顶频道，排在自然列表最上面（系统智能体之后）。 */}
        {(pinnedAgents.length > 0 || pinnedChannels.length > 0) && (
          <View
            style={{
              gap: 2,
              ...(compact
                ? {
                    padding: 4,
                    borderRadius: radius.control,
                    backgroundColor: colors.overlay1,
                  }
                : null),
            }}
          >
            {pinnedAgents.map((agent) => (
              <AgentListItem
                key={agent.id}
                agent={agent}
                active={agent.id === current.id && !currentChannelId}
                preview={previews[agent.id]?.text}
                detailed={!compact}
                onPress={() => choose(agent)}
                onOpenMenu={setMenuAnchor}
              />
            ))}
            {pinnedChannels.map(renderChannel)}
          </View>
        )}
        {/* 频道与 Agent 的对话互斥，左侧栏也只高亮当前真正打开的那一个。 */}
        {restAgents.map((agent) => (
          <AgentListItem
            key={agent.id}
            agent={agent}
            active={agent.id === current.id && !currentChannelId}
            preview={previews[agent.id]?.text}
            detailed={!compact}
            onPress={() => choose(agent)}
            onOpenMenu={setMenuAnchor}
          />
        ))}
        {restChannels.map(renderChannel)}
        <Pressable
          ref={createEntryRef}
          accessibilityRole="button"
          accessibilityLabel={t("agentSpace.createEntry")}
          onPress={() =>
            createEntryRef.current?.measureInWindow((x, y, width, height) => {
              setCreateEntryAnchor({ x, y, width, height });
            })
          }
          style={({ pressed }) => ({
            minHeight: 44,
            paddingLeft: compact ? 9 : space.xs,
            paddingRight: compact ? 9 : space.sm,
            borderRadius: radius.control,
            backgroundColor: pressed ? colors.overlay1 : "transparent",
            flexDirection: "row",
            alignItems: "center",
            gap: 9,
            marginTop: 2,
          })}
        >
          <Plus size={18} strokeWidth={2} color={colors.primaryStrong} />
          <Text style={{ fontSize: 14, color: colors.primaryStrong, fontWeight: "500" }}>
            {t("agentSpace.createEntry")}
          </Text>
        </Pressable>
      </ScrollView>
      {compact && !desktopLikeCompactFooter ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.line,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
          }}
        >
          <HoverPressable
            accessibilityRole="button"
            accessibilityLabel={t("agentSpace.personalCenter")}
            onPress={() => setAccountMenuOpen(true)}
            style={({ pressed, hovered }) => ({
              flex: 1,
              minWidth: 0,
              paddingVertical: 8,
              paddingLeft: 6,
              paddingRight: 4,
              borderRadius: radius.control,
              backgroundColor: pressed
                ? colors.overlay3
                : hovered
                  ? colors.overlay2
                  : "transparent",
              flexDirection: "row",
              alignItems: "center",
              gap: 9,
            })}
          >
            <AccountAvatar
              avatarUrl={workspace.profile.avatarUrl}
              name={accountNickname}
              size={30}
              borderRadius={8}
            />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[s.text, { fontSize: 12, fontWeight: "500" }]}>{accountNickname}</Text>
              <Text style={[s.small, { fontSize: 9, color: colors.faint }]}>
                {t("agentSpace.account")}
              </Text>
            </View>
          </HoverPressable>
          <HoverPressable
            accessibilityRole="button"
            accessibilityLabel={t("app.settingsLabel")}
            onPress={() => {
              onClose?.();
              navigate("settings");
            }}
            style={({ pressed, hovered }) => ({
              width: 36,
              height: 36,
              borderRadius: radius.control,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed
                ? colors.overlay3
                : hovered
                  ? colors.overlay2
                  : "transparent",
            })}
          >
            <Settings2 size={17} strokeWidth={1.7} color={colors.muted} />
          </HoverPressable>
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <HoverPressable
            testID="account-avatar-button"
            accessibilityRole="button"
            accessibilityLabel={t("agentSpace.personalCenter")}
            onPress={() => setAccountMenuOpen(true)}
            style={({ pressed, hovered }) => ({
              width: 32,
              height: 32,
              borderRadius: radius.full,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed
                ? colors.overlay2
                : hovered
                  ? colors.overlay1
                  : "transparent",
            })}
          >
            <AccountAvatar
              avatarUrl={workspace.profile.avatarUrl}
              name={accountNickname}
              size={32}
              borderRadius={radius.full}
            />
          </HoverPressable>
          <HoverPressable
            testID="skills-connections-entry"
            accessibilityRole="button"
            accessibilityLabel={t("app.navApps")}
            onPress={() => {
              onClose?.();
              navigate("apps");
            }}
            style={({ pressed, hovered }) => ({
              flex: 1,
              minHeight: 32,
              paddingHorizontal: space.sm,
              borderRadius: radius.full,
              borderWidth: 1,
              borderColor: colors.line,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed ? colors.overlay2 : hovered ? colors.overlay1 : colors.paper,
            })}
          >
            <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: "600", color: colors.text }}>
              {t("app.navApps")}
            </Text>
          </HoverPressable>
        </View>
      )}
      {accountMenuOpen && (
        <AccountMenu
          name={accountNickname}
          email={workspace.profile.email}
          avatarUrl={workspace.profile.avatarUrl}
          compact={compact}
          onClose={() => setAccountMenuOpen(false)}
          onProfile={() => {
            setAccountMenuOpen(false);
            onClose?.();
            navigate("account");
          }}
          onSettings={() => {
            setAccountMenuOpen(false);
            onClose?.();
            navigate("settings");
          }}
          onSignOut={() => {
            setAccountMenuOpen(false);
            onClose?.();
            onSignOut();
          }}
        />
      )}
      {menuAnchor && (
        <AgentMenu
          anchor={menuAnchor}
          onClose={() => setMenuAnchor(undefined)}
          onSettings={() => {
            const target = menuAnchor.agent;
            setMenuAnchor(undefined);
            openAgentSettings(target);
          }}
          onTogglePin={() => {
            setAgentPinned(menuAnchor.agent.id, !menuAnchor.agent.pinned);
            setMenuAnchor(undefined);
          }}
          onDelete={() => {
            setPendingDelete(menuAnchor.agent);
            setMenuAnchor(undefined);
          }}
        />
      )}
      {/* 删除 Agent 确认弹窗：不可恢复，需用户显式确认。 */}
      {pendingDelete && (
        <ModalOverlay visible onRequestClose={() => setPendingDelete(undefined)}>
          <Pressable onPress={() => setPendingDelete(undefined)} style={s.modalShade}>
            <Pressable
              accessibilityViewIsModal
              onPress={(event) => event.stopPropagation()}
              style={[s.card, { maxWidth: 360, width: "100%", padding: 22, gap: 10 }]}
            >
              <Text style={s.heading}>{t("agentSpace.deleteConfirmTitle")}</Text>
              <Text style={s.muted}>{t("agentSpace.deleteAgentNote")}</Text>
              <View style={[s.row, { gap: 10, marginTop: 8 }]}>
                <Button
                  style={{ flex: 1, minHeight: 44 }}
                  onPress={() => setPendingDelete(undefined)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  danger
                  style={{ flex: 1, minHeight: 44 }}
                  onPress={() => {
                    deleteAgent(pendingDelete.id);
                    setPendingDelete(undefined);
                  }}
                >
                  {t("agentSpace.deleteConfirmAction")}
                </Button>
              </View>
            </Pressable>
          </Pressable>
        </ModalOverlay>
      )}
      {channelMenuAnchor && (
        <ChannelMenu
          anchor={channelMenuAnchor}
          onClose={() => setChannelMenuAnchor(undefined)}
          onTogglePin={() => {
            const target = channelMenuAnchor.channel;
            setChannelMenuAnchor(undefined);
            void updateChannel(target.id, { pinned: !target.pinned });
          }}
          onSettings={() => {
            const target = channelMenuAnchor.channel;
            setChannelMenuAnchor(undefined);
            openChannelSettings(target);
          }}
          onDelete={() => {
            setPendingDeleteChannel(channelMenuAnchor.channel);
            setChannelMenuAnchor(undefined);
          }}
        />
      )}
      {createEntryAnchor && (
        <CreateEntryMenu
          anchor={createEntryAnchor}
          onClose={() => setCreateEntryAnchor(undefined)}
          onCreateChannel={() => {
            setCreateEntryAnchor(undefined);
            onOpen("create-channel");
          }}
          onCreateAgent={() => {
            setCreateEntryAnchor(undefined);
            onOpen("create");
          }}
        />
      )}
      {/* 删除频道确认弹窗：智能体本身会保留。 */}
      {pendingDeleteChannel && (
        <ModalOverlay visible onRequestClose={() => setPendingDeleteChannel(undefined)}>
          <Pressable onPress={() => setPendingDeleteChannel(undefined)} style={s.modalShade}>
            <Pressable
              accessibilityViewIsModal
              onPress={(event) => event.stopPropagation()}
              style={[s.card, { maxWidth: 360, width: "100%", padding: 22, gap: 10 }]}
            >
              <Text style={s.heading}>{t("channels.deleteTitle")}</Text>
              <Text style={s.muted}>{t("channels.deleteConfirm")}</Text>
              <View style={[s.row, { gap: 10, marginTop: 8 }]}>
                <Button
                  style={{ flex: 1, minHeight: 44 }}
                  onPress={() => setPendingDeleteChannel(undefined)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  danger
                  style={{ flex: 1, minHeight: 44 }}
                  onPress={() => {
                    void deleteChannel(pendingDeleteChannel.id);
                    setPendingDeleteChannel(undefined);
                  }}
                >
                  {t("channels.deleteAction")}
                </Button>
              </View>
            </Pressable>
          </Pressable>
        </ModalOverlay>
      )}
    </View>
  );
}

/** 展开后的关闭按钮：圆形描边，只有一个关闭图形。 */
function RailCloseButton({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <HoverPressable
      testID="agent-rail-close"
      accessibilityRole="button"
      accessibilityLabel={t("agentSpace.closeRail")}
      onPress={onPress}
      style={({ pressed, hovered }) => ({
        width: 32,
        height: 32,
        borderRadius: radius.full,
        borderWidth: 1,
        borderColor: semantic.controlBorder,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? colors.overlay2 : hovered ? colors.surface : colors.paper,
      })}
    >
      <X size={15} color={colors.muted} />
    </HoverPressable>
  );
}

function RailIdentity({
  onEdit,
  onManagePinned,
}: {
  onEdit: () => void;
  /** 「常驻技能 · n」弹层的「管理」：跳 Agent 技能页。 */
  onManagePinned: () => void;
}) {
  const { t } = useTranslation();
  const { current } = useAgentSpace();
  const [hovered, setHovered] = useState(false);
  const label = current.role ? `${current.name} · ${current.role}` : current.name;
  return (
    <View
      style={{
        width: "100%",
        alignItems: "center",
        paddingTop: space.compact,
        paddingBottom: space.lg,
        gap: space.sm,
      }}
    >
      <View style={{ width: "100%", alignItems: "center" }}>
        <HoverPressable
          testID="agent-rail-avatar"
          accessibilityRole="button"
          accessibilityLabel={t("agentSpace.editAvatar")}
          onPress={onEdit}
          onHoverIn={() => setHovered(true)}
          onHoverOut={() => setHovered(false)}
          style={({ pressed }) => ({
            borderRadius: radius.full,
            opacity: pressed ? 0.88 : 1,
          })}
        >
          <AgentOrb avatar={current.avatar} size={72} editing={hovered} />
        </HoverPressable>
        {hovered && (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 62,
              left: 0,
              right: 0,
              zIndex: 3,
              alignItems: "center",
            }}
          >
            <View
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: radius.control,
                borderWidth: 1,
                borderColor: colors.lineSoft,
                backgroundColor: colors.paper,
                ...shadow.card,
              }}
            >
              <Text style={{ fontSize: 12, lineHeight: 18, color: colors.text }}>
                {t("agentSpace.editAvatar")}
              </Text>
            </View>
          </View>
        )}
      </View>
      <Text
        style={{
          ...typography.agentName,
          textAlign: "center",
          paddingHorizontal: 28,
          color: colors.text,
        }}
      >
        {label}
      </Text>
      {/* 常驻技能入口从悬浮顶栏搬到这里：有常驻时显示，点开只读列表，再由「管理」进技能页。 */}
      <PinnedSkillsTag pinnedIds={current.pinnedSkillIds} onManage={onManagePinned} />
    </View>
  );
}

function CapabilityRail({
  onOpen,
  onCollapse,
  onOpenAgentSkills,
  onOpenAgentTasks,
  onOpenChannelSettings,
  onManagePinned,
  onNavigateAway,
  page = false,
}: {
  onOpen: (panel: AgentPanel) => void;
  onCollapse?: () => void;
  onOpenAgentSkills: () => void;
  /** 右侧栏「更多」：进入当前 Agent 详情的「任务」分区，而非全局任务面板。 */
  onOpenAgentTasks: () => void;
  /** 频道模式下点头像 / 分区：带分区意图进频道设置。 */
  onOpenChannelSettings: (tab: ChannelSettingsTab) => void;
  /** 身份区「常驻技能 · n」弹层的「管理」：跳对应技能页。 */
  onManagePinned: () => void;
  /** 从全屏页跳走之前先把它收起来。 */
  onNavigateAway?: () => void;
  /** 手机全屏页：去掉左描边，关闭交给页眉的返回。 */
  page?: boolean;
}) {
  const { t } = useTranslation();
  const { navigate } = useWorkspace();
  const { channels, currentChannelId } = useChannels();
  const [inspectSkillId, setInspectSkillId] = useState<string | null>(null);
  const leave = () => onNavigateAway?.();
  const editAgent = () => {
    leave();
    navigate("agent");
  };
  // 选中频道时右侧栏切换为频道详情；与 Agent 共用一个位置，身份/任务/能力都来自频道。
  const activeChannel = currentChannelId
    ? channels.find((channel) => channel.id === currentChannelId)
    : undefined;
  if (activeChannel)
    return (
      <ChannelRail
        channel={activeChannel}
        onOpenSettings={onOpenChannelSettings}
        onOpenPanel={onOpen}
        // 「今天」是页面：收起全屏页（手机）后切到 today。
        onOpenToday={() => {
          leave();
          navigate("today");
        }}
        onCollapse={onCollapse}
        page={page}
      />
    );
  return (
    <>
      <View
        testID="agent-rail"
        style={{
          flex: 1,
          minHeight: 0,
          backgroundColor: colors.surfaceRaised,
          borderLeftWidth: page ? 0 : 1,
          borderLeftColor: colors.line,
        }}
      >
        {onCollapse && (
          <View style={{ position: "absolute", top: 12, right: 12, zIndex: 2 }}>
            <RailCloseButton onPress={onCollapse} />
          </View>
        )}
        <ScrollView
          style={{ flex: 1, minHeight: 0 }}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: page ? 20 : 14,
            paddingTop: 20,
            paddingBottom: 24,
          }}
        >
          <RailIdentity onEdit={editAgent} onManagePinned={onManagePinned} />
          <Text
            style={{
              ...delegatedSectionTitle,
              paddingHorizontal: 6,
            }}
          >
            {t("agentSpace.delegatedWork")}
          </Text>
          <View testID="agent-rail-tasks" style={{ marginTop: 10 }}>
            <AgentWorkList />
          </View>
          <View testID="agent-rail-more-tasks" style={{ marginTop: 12 }}>
            <Button
              variant="outline"
              style={{ alignSelf: "stretch" }}
              onPress={() => {
                leave();
                onOpenAgentTasks();
              }}
            >
              {t("agentSpace.moreDelegated")}
            </Button>
          </View>
          <Text
            style={{
              ...typography.heading,
              marginTop: space.xl,
              marginBottom: space.md,
              paddingHorizontal: space.compact,
              fontFamily: fonts.serif,
              color: colors.text,
            }}
          >
            {t("agentSpace.more")}
          </Text>
          {/* 右侧栏不展示「{name} 的技能」区块：传 showCapabilities={false} 隐藏渲染，
              技能数据、详情弹层与跳转逻辑都保留，需要恢复时删掉该 prop 即可。 */}
          <AgentMoreContent
            onPanel={onOpen}
            compact={false}
            showCapabilities={false}
            onInspectSkill={setInspectSkillId}
            // 「今天」是页面：收起全屏页（手机）后切到 today。
            onOpenToday={() => {
              leave();
              navigate("today");
            }}
            onOpenAgentSkills={() => {
              leave();
              onOpenAgentSkills();
            }}
          />
        </ScrollView>
      </View>
      {inspectSkillId && (
        <AgentSkillInspectSheet skillId={inspectSkillId} onClose={() => setInspectSkillId(null)} />
      )}
    </>
  );
}

function AgentHeader({
  onMenu,
  onIdentity,
  onBack,
  persistentNavigation = false,
  railCollapsed = false,
  onExpandRail,
}: {
  onMenu: () => void;
  onIdentity: () => void;
  /** 手机 bot 页返回 bots 首页。电脑版不传。 */
  onBack?: () => void;
  persistentNavigation?: boolean;
  /** 右侧栏收起后，非对话页没有悬浮头像，用同一颗头像把栏展开。 */
  railCollapsed?: boolean;
  onExpandRail?: () => void;
}) {
  const { t } = useTranslation();
  const { current } = useAgentSpace();
  const { channels, currentChannelId } = useChannels();
  const { section, back } = useWorkspace();
  const { width } = useWindowDimensions();
  // 与页面正文同一条判定：< mobile 用窄边距，其余用桌面边距。
  const stacked = width < breakpoints.mobile;
  const activeChannel = currentChannelId
    ? channels.find((channel) => channel.id === currentChannelId)
    : undefined;
  if (section === "chat")
    return (
      <AgentFloatingHeader
        name={current.name}
        role={current.role}
        avatar={current.avatar}
        channelName={activeChannel?.name}
        persistentNavigation={persistentNavigation}
        onMenu={onMenu}
        onBack={onBack}
        onIdentity={onIdentity}
      />
    );
  const sectionTitle =
    section === "today"
      ? t("agentSpace.today")
      : section === "agent"
        ? t("agentSpace.agentDetails")
        : section === "channel"
          ? t("channels.settingsTitle")
          : section === "account"
            ? t("app.titleAccount")
            : section === "memories"
              ? t("app.titleMemories")
              : section === "files"
                ? t("app.navFiles")
                : section === "notes"
                  ? t("app.titleNotes")
                  : section === "watchlist" || section === "portfolio"
                    ? t("app.navWatchlist")
                    : section === "ideas"
                      ? t("agentSpace.openIdeasPage")
                      : section === "activity" || section === "goals"
                        ? t("app.navActivity")
                        : section === "mail"
                          ? t("app.titleMail")
                          : section === "agent-mail"
                            ? t("agentMail.hubTitle")
                            : section === "calendar"
                              ? t("app.titleCalendar")
                              : section === "browser"
                                ? t("app.titleBrowser")
                                : section === "computer"
                                  ? t("threads.agentComputer")
                                  : section === "apps" || section === "connections"
                                    ? t("app.titleApps")
                                    : section === "settings"
                                      ? t("details.settingsTitle")
                                      : section === "channels"
                                        ? t("app.navChannels")
                                        : t("app.navChat");
  return (
    <View
      style={{
        height: stacked ? agentLayout.headerHeight : 64,
        width: "100%",
        // 与二级页正文共用同一列宽与内距：主列变宽/变窄时两者同步，
        // 返回按钮始终贴住正文左边缘，标题也始终居中在正文列上。
        maxWidth: agentLayout.pageMaxWidth,
        alignSelf: "center",
        paddingHorizontal: stacked ? space.pageMobile : space.page,
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: colors.canvas,
      }}
    >
      <View style={{ width: 40 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("common.back")}
          onPress={onBack ?? back}
          style={({ pressed }) => ({
            width: 36,
            height: 36,
            borderRadius: radius.control,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? colors.overlay1 : "transparent",
          })}
        >
          <ChevronLeft size={18} color={colors.muted} />
        </Pressable>
      </View>
      <View style={{ flex: 1, alignItems: "center" }}>
        <Text numberOfLines={1} style={typography.heading}>
          {sectionTitle}
        </Text>
      </View>
      <View style={{ width: 40, alignItems: "flex-end" }}>
        {railCollapsed && onExpandRail && (
          <Pressable
            testID="agent-rail-expand-avatar"
            accessibilityRole="button"
            accessibilityLabel={t("agentSpace.expandRail")}
            onPress={onExpandRail}
            style={({ pressed }) => ({
              width: 36,
              height: 36,
              borderRadius: radius.full,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed ? colors.overlay1 : "transparent",
            })}
          >
            <AgentOrb avatar={current.avatar} size={28} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

function SecondarySection({
  onOpen,
  onSignOut,
}: {
  onOpen: (panel: AgentPanel) => void;
  onSignOut: () => void;
}) {
  const { section } = useWorkspace();
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const stacked = width < breakpoints.mobile;
  const { scrollRef, onScroll, onViewModeChange, reset } = useViewScroll();
  useEffect(() => {
    reset();
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [section, reset, scrollRef]);
  const content = (() => {
    switch (section) {
      case "today":
        // WK-00 今日视图：右侧栏「今天」入口进入，按标的分组展示异动 / 待审 / 临近事件。
        return <TodayScreen />;
      case "account":
        // 「称呼与投资偏好」= PreferencesSheet（称呼 / 投资风格 / 投资时间 / 关注方向），
        // 不是 memories 分区的记忆页；入口挂在 onOpenPreferences 上，不传整块不渲染。
        return (
          <AccountScreen onSignOut={onSignOut} onOpenPreferences={() => onOpen("preferences")} />
        );
      case "memories":
        return <PreferencesScreen />;
      case "watchlist":
      case "portfolio":
        return <WatchlistHubScreen />;
      case "files":
      case "notes":
        return <FilesScreen initialSection={section === "notes" ? "notes" : "files"} />;
      case "activity":
      case "goals":
        return <TaskHubScreen />;
      case "apps":
      case "connections":
        return <CapabilityHubScreen />;
      case "settings":
        return <SettingsScreen />;
      case "mail":
        return <MailScreen />;
      case "agent-mail":
        return <AgentMailHubScreen onViewModeChange={onViewModeChange} />;
      case "calendar":
        return <CalendarScreen />;
      case "browser":
        return <BrowserScreen />;
      case "computer":
        return <ComputerScreen />;
      case "ideas":
        return <IdeasScreen />;
      default:
        return (
          <View style={{ alignItems: "center", padding: 40, gap: 14 }}>
            <Text style={s.muted}>{t("agentSpace.noTasks")}</Text>
            <Button onPress={() => onOpen("tasks")}>{t("agentSpace.tasks")}</Button>
          </View>
        );
    }
  })();
  return (
    <ScrollView
      ref={scrollRef}
      onScroll={onScroll}
      scrollEventThrottle={16}
      contentContainerStyle={{
        width: "100%",
        // 与 AgentHeader 共用 agentLayout.pageMaxWidth 与同一套横向内距，
        // 顶栏的返回按钮才会与正文左边缘对齐。
        maxWidth: agentLayout.pageMaxWidth,
        alignSelf: "center",
        paddingHorizontal: stacked ? space.pageMobile : space.page,
        paddingTop: 20,
        paddingBottom: 48,
      }}
    >
      {content}
    </ScrollView>
  );
}

export function AgentProductShell({
  detail,
  toast,
  clearToast,
  error,
  prompt,
  onSignOut,
}: {
  detail?: Detail;
  toast?: ToastState;
  clearToast: () => void;
  error: string;
  prompt?: ComposerPrompt;
  onSignOut: () => void;
}) {
  const { width } = useWindowDimensions();
  const desktop = width >= breakpoints.desktop;
  const [containerWidth, setContainerWidth] = useState(width);
  const availableWidth = Math.floor(Math.min(width, containerWidth));
  const threeColumns = Platform.OS === "web" && availableWidth >= desktopColumns.breakpoint;
  const {
    widths: columnWidths,
    resize: resizeColumn,
    railCollapsed,
    toggleRail,
    expandRail,
  } = useDesktopColumns(availableWidth);
  const { t } = useTranslation();
  const { section, close, back, reminderIntent, navigate, open, workspace } = useWorkspace();
  const insets = useSafeAreaInsets();
  const [mobileAccountMenu, setMobileAccountMenu] = useState(false);
  const {
    agents,
    current,
    selectAgent,
    preferences,
    selection,
    loading,
    needsOnboarding,
    markThreadUsed,
  } = useAgentSpace();
  const { channels, currentChannelId, selectChannel } = useChannels();
  const [panelStack, setPanelStack] = useState<AgentPanel[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [appsSheet, setAppsSheet] = useState(false);
  const [ideasOpen, setIdeasOpen] = useState(false);
  const panel = panelStack.at(-1);
  const closePanel = useCallback(() => setPanelStack((stack) => stack.slice(0, -1)), []);
  const dismissPanels = useCallback(() => setPanelStack([]), []);
  const pushPanel = useCallback(
    (next: AgentPanel) =>
      setPanelStack((stack) => (stack.at(-1) === next ? stack : [...stack, next])),
    [],
  );
  const [drawer, setDrawer] = useState<"agents" | null>(null);
  const [sidePage, setSidePage] = useState(false);
  const phone = width < breakpoints.mobile;
  const [botOpen, setBotOpen] = useState(false);
  // 「解锁更多的能力」跳转到 Agent 详情时携带的分区意图：让详情页直接定位到「技能」。
  // 需要在页面可能已挂载的情况下响应，因此交给 AgentSettingsScreen 用 effect 消费后清除。
  const [agentTabIntent, setAgentTabIntent] = useState<AgentSettingsTab | null>(null);
  // 频道右侧栏 / 菜单跳进频道详情时指定分区，交给 ChannelSettingsScreen 用 effect 消费。
  const [channelTabIntent, setChannelTabIntent] = useState<ChannelSettingsTab | null>(null);
  const [mountedIds, setMountedIds] = useState<string[]>([current.id]);

  useEffect(() => {
    setMountedIds((ids) => (ids.includes(current.id) ? ids : [...ids, current.id]));
  }, [current.id]);

  useEffect(() => {
    if (threeColumns) {
      setDrawer(null);
      setSidePage(false);
    }
  }, [threeColumns]);

  useEffect(() => {
    if (!reminderIntent) return;
    setPanelStack([]);
    setDrawer(null);
  }, [reminderIntent]);

  // 预填意图代表「回到对话框」：先收起 Agent 弹层、抽屉和浮层，
  // 否则资料/自选等面板会继续盖在对话页上，看起来像没有跳转。
  useEffect(() => {
    if (!prompt?.draft) return;
    setPanelStack([]);
    setDrawer(null);
    setSidePage(false);
    setSearchOpen(false);
    setIdeasOpen(false);
    setAppsSheet(false);
  }, [prompt]);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Each Modal owns Escape, including nested resource editors.
      if (panel) return;
      else if (sidePage) setSidePage(false);
      else if (drawer) setDrawer(null);
      else if (detail) close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, detail, drawer, panel, sidePage]);

  const mounted = useMemo(
    () =>
      mountedIds
        .map((id) => agents.find((agent) => agent.id === id))
        .filter((agent): agent is AgentDefinition => Boolean(agent)),
    [agents, mountedIds],
  );

  const firstRunWelcome = useMemo(() => {
    if (!current.system || !preferences.goal) return undefined;
    const summary = onboardingSummary(preferences);
    const primary =
      preferences.goal === "持续跟踪重点标的"
        ? {
            label: t("agentSpace.firstRunTrackLabel"),
            prompt: t("agentSpace.firstRunTrackPrompt", { focus: summary.focus }),
          }
        : preferences.goal === "为长期积累做准备"
          ? {
              label: t("agentSpace.firstRunLongTermLabel"),
              prompt: t("agentSpace.firstRunLongTermPrompt", { focus: summary.focus }),
            }
          : preferences.goal === "建立投资习惯"
            ? {
                label: t("agentSpace.firstRunHabitLabel"),
                prompt: t("agentSpace.firstRunHabitPrompt", { focus: summary.focus }),
              }
            : preferences.goal === "先学习，再做判断"
              ? {
                  label: t("agentSpace.firstRunLearnLabel"),
                  prompt: t("agentSpace.firstRunLearnPrompt", { focus: summary.focus }),
                }
              : {
                  label: t("agentSpace.firstRunFollowLabel"),
                  prompt: t("agentSpace.firstRunFollowPrompt", { focus: summary.focus }),
                };
    return {
      greeting: t("agentSpace.firstRunGreeting", {
        name: summary.name,
        agent: current.name,
      }),
      summary: t("agentSpace.firstRunMemory", {
        risk: summary.risk,
        focus: summary.focus,
        goal: summary.goal,
      }),
      horizon: summary.horizon
        ? t("agentSpace.firstRunHorizon", { horizon: summary.horizon })
        : undefined,
      closing: t("agentSpace.firstRunClosing"),
      actions: [
        primary,
        {
          label: t("agentSpace.firstRunBriefLabel"),
          prompt: t("agentSpace.firstRunBriefPrompt", { focus: summary.focus }),
        },
      ],
    };
  }, [current.name, current.system, preferences, t]);

  const openPanel = (next: AgentPanel) => {
    setDrawer(null);
    setPanelStack([next]);
  };

  // 「解锁更多的能力」：收起浮层/抽屉，进入当前 Agent 详情设置的「技能」分区。
  // navigate 对相同 Section 是无操作的，桌面端已停留在详情页时只更新分区意图。
  const popTop = useCallback(() => {
    if (sidePage) {
      setSidePage(false);
      return true;
    }
    if (section !== "chat") {
      back();
      return true;
    }
    if (botOpen) {
      setBotOpen(false);
      return true;
    }
    return false;
  }, [back, botOpen, section, sidePage]);
  const requestPop = useCallback(() => {
    if (
      Platform.OS === "web" &&
      typeof history !== "undefined" &&
      (history.state as { lingwuMobile?: number } | null)?.lingwuMobile &&
      ((history.state as { lingwuMobile?: number }).lingwuMobile ?? 1) > 1
    ) {
      history.back();
      return;
    }
    popTop();
  }, [popTop]);
  const mobileDepth = 1 + (botOpen ? 1 : 0) + (section !== "chat" ? 1 : 0) + (sidePage ? 1 : 0);
  const depthRef = useRef(mobileDepth);
  const historyPop = useRef(false);
  useEffect(() => {
    if (!phone || Platform.OS !== "web") return;
    const state = history.state as { lingwuMobile?: number } | null;
    if (!state?.lingwuMobile) history.replaceState({ lingwuMobile: 1 }, "");
    const onPopState = () => {
      historyPop.current = true;
      if (!popTop()) historyPop.current = false;
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [phone, popTop]);
  useEffect(() => {
    if (!phone || Platform.OS !== "web") return;
    if (historyPop.current) {
      historyPop.current = false;
      depthRef.current = mobileDepth;
      return;
    }
    if (mobileDepth > depthRef.current) history.pushState({ lingwuMobile: mobileDepth }, "");
    depthRef.current = mobileDepth;
  }, [mobileDepth, phone]);
  const openAgentSkills = useCallback(() => {
    setDrawer(null);
    setPanelStack([]);
    setAgentTabIntent("skills");
    navigate("agent");
  }, [navigate]);
  // 右侧栏「更多」：进入当前 Agent 详情设置的「任务」分区（渲染 BotHistoryPage），
  // 而不是打开全局任务与自动化面板。
  const openAgentTasks = useCallback(() => {
    setDrawer(null);
    setPanelStack([]);
    setAgentTabIntent("history");
    navigate("agent");
  }, [navigate]);
  // 右侧栏点头像 / 分区：带着分区意图进频道设置（频道此时已选中）。
  const openChannelSettingsTab = useCallback(
    (tab: ChannelSettingsTab) => {
      setDrawer(null);
      setSidePage(false);
      setChannelTabIntent(tab);
      navigate("channel");
    },
    [navigate],
  );

  /** 头部「常驻技能 · n」弹层的「管理」：选中频道时进频道技能分区，否则进 Agent 技能页。 */
  const openPinnedManager = useCallback(() => {
    if (currentChannelId) openChannelSettingsTab("skills");
    else openAgentSkills();
  }, [currentChannelId, openChannelSettingsTab, openAgentSkills]);

  // Account initialization is a separate screen: no navigation, chat or task controls
  // mount until the first Agent is ready. Wait for saved progress before choosing a screen.
  if (loading || needsOnboarding) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.canvas }} edges={["top", "bottom"]}>
        {loading ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
            <ActivityIndicator color={colors.primary} />
            <Text style={s.muted}>{t("common.loading")}</Text>
          </View>
        ) : (
          <AgentOnboarding />
        )}
      </SafeAreaView>
    );
  }

  const activeChannel = currentChannelId
    ? channels.find((channel) => channel.id === currentChannelId)
    : undefined;
  const chatPane = activeChannel ? (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        // 与悬浮顶栏同一条边距：三栏与手机都是 16，桌面独立时 24。
        paddingHorizontal: threeColumns ? space.md : desktop ? space.xl : space.md,
      }}
    >
      <ChannelChatScreen channel={activeChannel} contentTopInset={floatingHeaderClearance()} />
    </View>
  ) : (
    <>
      <ErrorNotice error={error} />
      {mounted.map((agent) => {
        const active = agent.id === current.id;
        return (
          <View
            key={agent.id}
            style={{
              display: active ? "flex" : "none",
              flex: 1,
              minHeight: 0,
              paddingHorizontal: threeColumns ? space.md : desktop ? space.xl : space.md,
            }}
          >
            <ChatScreen
              thread={
                active
                  ? selection
                  : {
                      id: agent.threadId,
                      existing: agent.system || agent.threadExists,
                    }
              }
              active={active && section === "chat"}
              prompt={active ? prompt : undefined}
              hideHeader
              contentTopInset={floatingHeaderClearance()}
              agentContext={{
                name: agent.name,
                role: agent.role,
                persona: agent.persona,
                avatar: agent.avatar,
                tone: agent.tone,
                communication: agent.communication,
                instructions: agent.instructions,
                userPreferences: onboardingPreferenceContext(preferences),
              }}
              firstRunWelcome={agent.system ? firstRunWelcome : undefined}
              emptyEyebrow={t("agentSpace.welcomeEyebrow")}
              emptyTitleLead={t("agentSpace.welcomeTitle")}
              emptyTitleTail={t("agentSpace.welcomeTail")}
              emptySubtitle={null}
              composerPlaceholder={t("agentSpace.composer", {
                name: agent.name,
              })}
              showIdeasShortcut
              onOpenIdeas={() => setIdeasOpen(true)}
              onThreadUsed={() => markThreadUsed(agent.id)}
            />
          </View>
        );
      })}
    </>
  );
  const sectionPane =
    section === "agent" ? (
      // key 绑定当前智能体：在详情页内切换到另一个智能体时强制重挂载，
      // 否则各分区子页面的本地编辑状态（useState(current.xxx)）会停留在上一个智能体。
      <AgentSettingsScreen
        key={current.id}
        tabIntent={agentTabIntent}
        onTabIntentConsumed={() => setAgentTabIntent(null)}
      />
    ) : section === "channel" && activeChannel ? (
      // key 绑定当前频道：与智能体详情页同理，切换频道时强制重挂载，
      // 否则本地编辑状态（useState(channel.xxx)）会停留在上一个频道。
      <ChannelSettingsScreen
        key={activeChannel.id}
        channel={activeChannel}
        tabIntent={channelTabIntent}
        onTabIntentConsumed={() => setChannelTabIntent(null)}
      />
    ) : (
      <SecondarySection onOpen={openPanel} onSignOut={onSignOut} />
    );
  const framedPage = (pane: React.ReactNode) => (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.canvas }}>
      <AgentHeader
        onMenu={() => setDrawer("agents")}
        onBack={phone ? requestPop : undefined}
        onIdentity={() => (threeColumns ? toggleRail() : setSidePage(true))}
        persistentNavigation={threeColumns}
        railCollapsed={threeColumns && railCollapsed}
        onExpandRail={expandRail}
      />
      <View style={{ flex: 1, minHeight: 0 }}>{pane}</View>
    </View>
  );

  return (
    <>
      <WorkspaceTools />
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.canvas }} edges={["top", "bottom"]}>
        <View
          onLayout={(event) => setContainerWidth(event.nativeEvent.layout.width)}
          style={{ flex: 1, flexDirection: "row", minHeight: 0 }}
        >
          {threeColumns && (
            <>
              <View style={{ width: columnWidths.left, flexShrink: 0, minHeight: 0 }}>
                <AgentRail
                  onOpen={openPanel}
                  onSearch={() => setSearchOpen(true)}
                  onSignOut={onSignOut}
                />
              </View>
              <ColumnResizeHandle
                side="left"
                width={columnWidths.left}
                min={desktopColumns.left.min}
                max={columnMaxWidth(availableWidth, columnWidths, "left")}
                label={t("agentSpace.resizeAgentList")}
                hint={t("agentSpace.resizeColumnHint")}
                onResize={(value, finished) => resizeColumn("left", value, finished)}
              />
            </>
          )}
          <View testID="agent-main-column" style={{ flex: 1, minWidth: 0, position: "relative" }}>
            {phone ? (
              <IosStack
                onPop={requestPop}
                screens={[
                  {
                    id: "bots",
                    node: (
                      <MobileBotsHome
                        onOpenBot={(agent) => {
                          selectChannel(null);
                          selectAgent(agent.id);
                          setBotOpen(true);
                        }}
                        onOpenChannel={(channel) => {
                          selectChannel(channel.id);
                          setBotOpen(true);
                        }}
                        onCreateAgent={() => openPanel("create")}
                        onCreateChannel={() => openPanel("create-channel")}
                        onAccount={() => setMobileAccountMenu(true)}
                        onNotifications={() => open({ type: "notifications" })}
                        onConnections={() => setAppsSheet(true)}
                      />
                    ),
                  },
                  ...(botOpen ? [{ id: "bot", node: framedPage(chatPane) }] : []),
                  ...(section !== "chat"
                    ? [{ id: `section-${section}`, node: framedPage(sectionPane) }]
                    : []),
                  ...(sidePage
                    ? [
                        {
                          id: "side",
                          node: (
                            <View
                              testID="agent-side-page"
                              style={{ flex: 1, backgroundColor: colors.canvas }}
                            >
                              <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom"]}>
                                <View
                                  style={{
                                    height: sizing.rowLg,
                                    paddingHorizontal: space.sm,
                                    flexDirection: "row",
                                    alignItems: "center",
                                  }}
                                >
                                  <Pressable
                                    testID="agent-side-back"
                                    accessibilityRole="button"
                                    accessibilityLabel={t("common.back")}
                                    onPress={requestPop}
                                    style={({ pressed }) => ({
                                      width: sizing.inputMd,
                                      height: sizing.inputMd,
                                      borderRadius: radius.circle,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      backgroundColor: pressed ? colors.overlay1 : "transparent",
                                    })}
                                  >
                                    <ChevronLeft size={18} color={colors.muted} />
                                  </Pressable>
                                </View>
                                <CapabilityRail
                                  page
                                  onOpen={openPanel}
                                  onNavigateAway={() => setSidePage(false)}
                                  onOpenAgentSkills={openAgentSkills}
                                  onOpenAgentTasks={openAgentTasks}
                                  onOpenChannelSettings={openChannelSettingsTab}
                                  onManagePinned={openPinnedManager}
                                />
                              </SafeAreaView>
                            </View>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            ) : (
              <>
                <AgentHeader
                  onMenu={() => setDrawer("agents")}
                  onIdentity={() => (threeColumns ? toggleRail() : setSidePage(true))}
                  persistentNavigation={threeColumns}
                  railCollapsed={threeColumns && railCollapsed}
                  onExpandRail={expandRail}
                />
                <View style={{ flex: 1, minHeight: 0 }}>
                  {section === "chat" ? chatPane : sectionPane}
                </View>
              </>
            )}
          </View>
          {threeColumns && !railCollapsed && (
            <>
              <ColumnResizeHandle
                side="right"
                width={columnWidths.right}
                min={desktopColumns.right.min}
                max={columnMaxWidth(availableWidth, columnWidths, "right")}
                label={t("agentSpace.resizeCapabilities")}
                hint={t("agentSpace.resizeColumnHint")}
                onResize={(value, finished) => resizeColumn("right", value, finished)}
              />
              <View style={{ width: columnWidths.right, flexShrink: 0, minHeight: 0 }}>
                <CapabilityRail
                  onOpen={openPanel}
                  onCollapse={toggleRail}
                  onOpenAgentSkills={openAgentSkills}
                  onOpenAgentTasks={openAgentTasks}
                  onOpenChannelSettings={openChannelSettingsTab}
                  onManagePinned={openPinnedManager}
                />
              </View>
            </>
          )}
        </View>
        <Toast toast={toast} onDismiss={clearToast} />
        {!threeColumns && drawer === "agents" && (
          <AgentSideDrawer
            side="left"
            onClose={() => setDrawer(null)}
            closeLabel={t("ui.closeDetails")}
          >
            <AgentRail
              compact
              desktopLikeCompactFooter={!phone}
              onOpen={openPanel}
              onSearch={() => setSearchOpen(true)}
              onSignOut={onSignOut}
              onClose={() => setDrawer(null)}
            />
          </AgentSideDrawer>
        )}
        {sidePage && !threeColumns && !phone && (
          <View
            testID="agent-side-page"
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              bottom: 0,
              left: 0,
              zIndex: 40,
              backgroundColor: colors.canvas,
            }}
          >
            <SafeAreaView
              style={{ flex: 1, backgroundColor: colors.canvas }}
              edges={["top", "bottom"]}
            >
              <View
                style={{
                  height: 52,
                  paddingHorizontal: 12,
                  flexDirection: "row",
                  alignItems: "center",
                }}
              >
                <Pressable
                  testID="agent-side-back"
                  accessibilityRole="button"
                  accessibilityLabel={t("common.back")}
                  onPress={() => setSidePage(false)}
                  style={({ pressed }) => ({
                    width: 36,
                    height: 36,
                    borderRadius: radius.full,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: pressed ? colors.overlay1 : "transparent",
                  })}
                >
                  <ChevronLeft size={18} color={colors.muted} />
                </Pressable>
              </View>
              <CapabilityRail
                page
                onOpen={openPanel}
                onNavigateAway={() => setSidePage(false)}
                onOpenAgentSkills={openAgentSkills}
                onOpenAgentTasks={openAgentTasks}
                onOpenChannelSettings={openChannelSettingsTab}
                onManagePinned={openPinnedManager}
              />
            </SafeAreaView>
          </View>
        )}
        {/* 头像已移到手机首页左下角，弹窗贴着它向上展开：
            16 = 悬浮控件外边距（edge），44 = 头像直径（MOBILE_CONTROL），10 = 与头像的间距。 */}
        {phone && mobileAccountMenu && (
          <AccountMenu
            name={workspace.profile.name.trim() || t("agentSpace.account")}
            email={workspace.profile.email}
            avatarUrl={workspace.profile.avatarUrl}
            compact
            anchor={{ bottom: insets.bottom + 16 + 44 + 10, left: 16 }}
            onClose={() => setMobileAccountMenu(false)}
            onProfile={() => {
              setMobileAccountMenu(false);
              openPanel("account");
            }}
            onSettings={() => {
              setMobileAccountMenu(false);
              navigate("settings");
            }}
            onSignOut={() => {
              setMobileAccountMenu(false);
              onSignOut();
            }}
          />
        )}
        <AgentSheets
          key={`${current.id}:${panel}`}
          panel={panel}
          onClose={closePanel}
          onDismiss={dismissPanels}
          onPanel={pushPanel}
          onSignOut={onSignOut}
          onOpenAgentSkills={openAgentSkills}
        />
        {searchOpen && <GlobalSearchSheet onClose={() => setSearchOpen(false)} />}
        {appsSheet && (
          <Sheet botLayout title={t("app.titleApps")} onClose={() => setAppsSheet(false)}>
            <CapabilityHubScreen />
          </Sheet>
        )}
        {ideasOpen && <IdeasOverlay onClose={() => setIdeasOpen(false)} />}
        {detail && <Details detail={detail} />}
      </SafeAreaView>
    </>
  );
}
