import { useEffect, useState } from "react";
import { AppState, Pressable, View } from "react-native";
import type { ComputerSnapshot } from "../../../packages/domain/src/computer";
import { agentLayout } from "./agent-layout";
import { AgentOrb } from "./agent-orb";
import type { AgentAvatarId } from "./agent-space-model";
import { Text } from "./app-text";
import { computerStatus } from "./computer-status";
import { useTranslation } from "./i18n";
import { ChevronLeft, ChevronRight, Menu, Monitor, Users } from "./icons";
import type { LingwuBotConfig } from "./lingwu-bot-model";
import { MOBILE_CONTROL, mobileGlassStyle } from "./mobile-chrome";
import { colors, elevation, radius, semantic, sizing, space } from "./theme";
import { HoverPressable } from "./ui";
import { useWorkspace } from "./workspace";

/** 悬浮头与内容列的间距、尺寸统一走 TDesign 4px 栅格与控件尺寸刻度。 */
const top = space.sm;
const height = sizing.touch;
/** 桌面圆形控件直径：低于胶囊高度，让中间的 Agent 身份成为唯一焦点。 */
const control = sizing.inputMd;

/** Scroll content starts below the controls, but its viewport extends underneath them. */
export function floatingHeaderClearance() {
  return top + height + space.md;
}

/**
 * 悬浮顶栏：左侧菜单、中间 Agent 身份胶囊。
 *
 * 窄屏不再放右侧展开按钮，整页侧栏只从这颗头像进入。
 * 只有胶囊带一层极淡阴影（表示浮在对话之上）。
 * 常驻技能入口不在这里，改到右侧栏身份区（见 pinned-skills-tag.tsx）。
 */
export function AgentFloatingHeader({
  name,
  role,
  avatar,
  bot,
  channelName,
  persistentNavigation,
  onMenu,
  onBack,
  onIdentity,
}: {
  name: string;
  role: string;
  avatar: AgentAvatarId;
  /** 灵悟形象（形状 / 颜色 / 星芒 / 眼睛）；不传时按 `avatar` 映射到默认搭配。 */
  bot?: LingwuBotConfig;
  /** 选中频道时显示频道名（群组身份），并覆盖 name/role/avatar。 */
  channelName?: string;
  persistentNavigation: boolean;
  onMenu: () => void;
  /** 手机 bot 页：圆形返回，回到 bots 首页。 */
  onBack?: () => void;
  /** 桌面展开右侧栏；窄屏打开整页侧栏。 */
  onIdentity: () => void;
}) {
  const { t } = useTranslation();
  const { workspace, api, open } = useWorkspace();
  const isChannel = channelName != null;
  const displayName = isChannel ? channelName : name;
  const label = isChannel ? displayName : role ? `${name} · ${role}` : name;
  const [hovered, setHovered] = useState(false);
  // 智能体电脑入口：与「电脑」胶囊共用同一套状态口径（浏览器连接 + 活跃会话）。
  const available = workspace.connections.some(
    (connection) => connection.id === "browser" && connection.status === "connected",
  );
  const activeBrowsers = workspace.browsers.filter((browser) => browser.status === "active").length;
  const computerState = computerStatus(available, activeBrowsers);
  // 连接小点区分「已启动」与「未启动」：worker 可达并不等于电脑已启动，
  // 所以轮询 /api/computer，只有 status === "running" 才点亮绿点。
  const [snapshot, setSnapshot] = useState<ComputerSnapshot>();
  useEffect(() => {
    let alive = true;
    let pending = false;
    const refresh = async () => {
      if (pending || AppState.currentState !== "active") return;
      pending = true;
      try {
        const next = await api.request<ComputerSnapshot>("/api/computer");
        if (alive) setSnapshot(next);
      } catch {
        // 轮询失败保持上一次状态，避免把网络抖动误判成「未启动」。
      } finally {
        pending = false;
      }
    };
    void refresh();
    const interval = setInterval(() => void refresh(), 5000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      alive = false;
      clearInterval(interval);
      subscription.remove();
    };
  }, [api]);
  const running = snapshot?.status === "running";
  return (
    <View
      testID="agent-floating-header"
      pointerEvents="box-none"
      style={{ position: "absolute", top, left: 0, right: 0, alignItems: "center", zIndex: 20 }}
    >
      <View
        pointerEvents="box-none"
        style={{
          width: "100%",
          maxWidth: agentLayout.columnMaxWidth,
          height,
          paddingHorizontal: space.md,
          flexDirection: "row",
          alignItems: "center",
          gap: space.xs,
        }}
      >
        <View
          pointerEvents="box-none"
          style={{ width: onBack ? MOBILE_CONTROL : control, alignItems: "flex-start" }}
        >
          {!persistentNavigation && (
            <Pressable
              testID={onBack ? "mobile-bot-back" : "mobile-agent-menu"}
              accessibilityRole="button"
              accessibilityLabel={t(onBack ? "agentSpace.backToBots" : "agentSpace.chooseAgent")}
              onPress={onBack ?? onMenu}
              style={({ pressed }) =>
                onBack
                  ? [
                      mobileGlassStyle(pressed),
                      {
                        width: MOBILE_CONTROL,
                        height: MOBILE_CONTROL,
                        borderRadius: radius.full,
                        alignItems: "center",
                        justifyContent: "center",
                      },
                    ]
                  : {
                      width: control,
                      height: control,
                      borderRadius: radius.control,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: pressed ? colors.surface : colors.paper,
                      borderWidth: 1,
                      borderColor: semantic.controlBorder,
                    }
              }
            >
              {onBack ? (
                <ChevronLeft size={20} color={colors.text} />
              ) : (
                <Menu size={18} color={colors.muted} />
              )}
            </Pressable>
          )}
        </View>
        <View
          pointerEvents="box-none"
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: space.xs,
          }}
        >
          <View collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
            <HoverPressable
              testID="agent-management-capsule"
              accessibilityRole="button"
              accessibilityLabel={`${label}，${t(persistentNavigation ? "agentSpace.expandRail" : "agentSpace.openSidePage")}`}
              onPress={onIdentity}
              onHoverIn={() => setHovered(true)}
              onHoverOut={() => setHovered(false)}
              style={({ pressed }) => ({
                maxWidth: "100%",
                // 手机返回按钮与悬浮控件同档（MOBILE_CONTROL）。胶囊与它对齐，头像和字号跟着长高。
                height: onBack ? MOBILE_CONTROL : undefined,
                minHeight: onBack ? MOBILE_CONTROL : sizing.controlLg,
                paddingLeft: space.compact,
                paddingRight: hovered ? space.tight : onBack ? space.sm : space.md,
                paddingVertical: onBack ? 0 : space.xxs,
                borderRadius: radius.circle,
                flexDirection: "row",
                alignItems: "center",
                gap: space.xs,
                borderWidth: 1,
                borderColor: semantic.controlBorder,
                backgroundColor: pressed ? colors.surface : colors.paper,
                ...elevation.level1,
              })}
            >
              {isChannel ? (
                <View
                  style={{
                    width: onBack ? 30 : 28,
                    height: onBack ? 30 : 28,
                    borderRadius: radius.full,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: colors.primary,
                  }}
                >
                  <Users size={16} color={colors.onPrimary} />
                </View>
              ) : (
                <AgentOrb avatar={avatar} bot={bot} size={onBack ? 30 : 28} />
              )}
              <Text
                numberOfLines={1}
                style={{
                  flexShrink: 1,
                  fontSize: onBack ? 15 : 13,
                  lineHeight: onBack ? 22 : 20,
                  fontWeight: onBack ? "600" : "500",
                  color: colors.text,
                }}
              >
                {label}
              </Text>
              {hovered && <ChevronRight size={16} color={colors.muted} />}
            </HoverPressable>
          </View>
          <Pressable
            testID="agent-floating-computer"
            accessibilityRole="button"
            accessibilityLabel={t("computer.entryAccessibilityLabel", { status: computerState })}
            onPress={() => open({ type: "computer" })}
            style={({ pressed }) =>
              onBack
                ? [
                    mobileGlassStyle(pressed),
                    {
                      width: MOBILE_CONTROL,
                      height: MOBILE_CONTROL,
                      borderRadius: radius.full,
                      alignItems: "center",
                      justifyContent: "center",
                    },
                  ]
                : {
                    width: control,
                    height: control,
                    borderRadius: radius.full,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: pressed ? colors.surface : colors.paper,
                    borderWidth: 1,
                    borderColor: semantic.controlBorder,
                  }
            }
          >
            <Monitor size={onBack ? 20 : 18} color={colors.muted} />
            {/* 启动状态小点：只有智能体电脑成功启动（status === "running"）才显示绿色，
                未启动 / 已停止为灰色。外圈加一圈纸色描边，让圆点从按钮的灰色描边上
                「浮」出来，两种状态都能一眼看清。 */}
            <View
              style={{
                position: "absolute",
                right: onBack ? 9 : 5,
                top: onBack ? 9 : 5,
                width: 8,
                height: 8,
                borderRadius: radius.full,
                borderWidth: 1,
                borderColor: colors.paper,
                backgroundColor: running ? colors.success : colors.disabled,
              }}
            />
          </Pressable>
        </View>
        {/* 右侧留出与左侧控件等宽的空位，让「胶囊 + 电脑入口」这一组保持水平居中。 */}
        <View pointerEvents="box-none" style={{ width: onBack ? MOBILE_CONTROL : control }} />
      </View>
    </View>
  );
}
