import { useMemo } from "react";
import { View } from "react-native";
import type { Channel } from "../../../packages/domain/src/channel";
import { OrbEditingOverlay } from "./agent-orb";
import { useAgentSpace } from "./agent-space";
import { agentBotConfig } from "./agent-space-model";
import { channelBotConfig } from "./channels";
import { LingwuBot } from "./lingwu-bot";
import type { LingwuBotConfig } from "./lingwu-bot-model";

/** 频道头像最多叠加的成员数：再多在小尺寸下就糊成一团，认不出形状了。 */
const MAX_STACKED_MEMBERS = 3;
/** 相邻两个形象的重叠比例（相对单个形象宽度）：越大越紧凑、遮挡越多。 */
const MEMBER_OVERLAP = 0.24;

/** 参与叠加的一位成员：`key` 用 Agent id，`bot` 是它自己的灵悟形象。 */
type StackedMember = { key: string; bot: LingwuBotConfig };

/**
 * 频道头像：由「频道包含的成员 Agent 形象」按顺序重叠（叠加）自动生成。
 *
 * 频道本身没有可编辑的形象——用户在设置页里也改不了它，形象永远跟着成员走：
 * 成员换形象，频道头像立刻跟着变。最多取前 3 位成员（`channel.agentIds` 的顺序即
 * 展示顺序，组长通常排在前面），按固定比例做横向重叠，整组正好落进 `size` 见方的
 * 框里，因此各处调用点只需要给一个 `size`。
 *
 * 成员还没载入（或成员 Agent 已被删除）时，回退成频道自己的形象
 * （`channelBotConfig`，含老 `avatar` 兜底），避免头像整块消失。
 */
export function ChannelOrb({
  channel,
  size = 32,
  editing = false,
}: {
  /** 只需要频道身份与成员 id 列表：`agentIds` 决定叠加哪几位。 */
  channel: Pick<Channel, "id" | "avatar" | "bot" | "agentIds">;
  size?: number;
  /** 悬停编辑态：深色底 + 铅笔，与 `AgentOrb` 的反馈一致。 */
  editing?: boolean;
}) {
  const { agents } = useAgentSpace();

  const members = useMemo<StackedMember[]>(() => {
    const resolved = channel.agentIds
      .map((id) => agents.find((agent) => agent.id === id))
      .filter((agent): agent is NonNullable<typeof agent> => Boolean(agent))
      .slice(0, MAX_STACKED_MEMBERS)
      .map((agent) => ({ key: agent.id, bot: agentBotConfig(agent) }));
    return resolved.length > 0
      ? resolved
      : [{ key: `channel:${channel.id}`, bot: channelBotConfig(channel) }];
  }, [agents, channel]);

  // 单个形象宽度：按重叠比例反推，保证 n 个形象的横向总宽恰好等于 size。
  const unit = size / (1 + (members.length - 1) * (1 - MEMBER_OVERLAP));
  const offset = unit * MEMBER_OVERLAP;

  return (
    <View
      style={{
        width: size,
        height: size,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {members.map((member, index) => (
        <LingwuBot
          key={member.key}
          {...member.bot}
          size={unit}
          style={index ? { marginLeft: -offset } : undefined}
        />
      ))}
      {editing && <OrbEditingOverlay size={size} />}
    </View>
  );
}
