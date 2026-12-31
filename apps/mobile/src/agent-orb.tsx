import { View } from "react-native";
import { type AgentAvatarId, LEGACY_AVATAR_BOT } from "./agent-space-model";
import { Pencil } from "./icons";
import { LingwuBot } from "./lingwu-bot";
import { DEFAULT_LINGWU_BOT, type LingwuBotConfig } from "./lingwu-bot-model";
import { colors, radius } from "./theme";

/**
 * 头像悬停「可点击」遮罩：深色底 + 一支铅笔，盖满 `size` 见方的整块区域。
 *
 * Agent（`AgentOrb`）与频道（`ChannelOrb`）共用，保证两处的 hover 反馈一致。
 */
export function OrbEditingOverlay({ size }: { size: number }) {
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        borderRadius: radius.full,
        backgroundColor: colors.toast,
        opacity: 0.82,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Pencil
        size={Math.max(11, Math.round(size * 0.2))}
        color={colors.onToast}
        strokeWidth={1.8}
      />
    </View>
  );
}

/**
 * 智能体 / 频道头像。
 *
 * 「灵悟形象」是唯一渲染路径：形状 + 颜色认人，眼睛 + 动效表状态。频道走
 * `ChannelOrb`（成员形象叠加），Agent 走这里；`avatar` 只作为老 Agent 数据的
 * 兜底（`LEGACY_AVATAR_BOT`）。
 */
export function AgentOrb({
  avatar = "orb",
  bot,
  size = 32,
  editing = false,
}: {
  /** 老 Agent 单符号头像；频道请改用 `bot`（见 `channelBotConfig`）。 */
  avatar?: AgentAvatarId;
  /** 灵悟形象（形状 / 颜色 / 星芒 / 眼睛）；不传时按 `avatar` 映射到默认搭配。 */
  bot?: LingwuBotConfig;
  size?: number;
  /** 悬停编辑态：深色底，眼睛保留，中间叠一支铅笔。 */
  editing?: boolean;
}) {
  const config = bot ?? LEGACY_AVATAR_BOT[avatar] ?? DEFAULT_LINGWU_BOT;
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <LingwuBot {...config} size={size} />
      {editing && <OrbEditingOverlay size={size} />}
    </View>
  );
}
