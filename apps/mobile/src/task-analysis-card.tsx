import { ActivityIndicator, View } from "react-native";
import { Text } from "./app-text";
import { Lightbulb } from "./icons";
import { colors, radius, s } from "./ui";

/**
 * 后台任务状态提示卡。
 *
 * 由工作区轮询（agentWorkspace.tasks）驱动，不依赖 SSE 流：
 * 智能体 / 频道把问题交给后台任务后，对话流里持续展示这张卡，
 * 直到任务进入终态（轮询到 succeeded / failed / cancelled 才消失）。
 *
 * 三种形态：
 * - 进行中（queued / running）：转圈 + 「正在进行任务分析…」；
 * - 等待输入（waiting_input）：不转圈，展示「等待你的回复…」并给出要补充的问题；
 * - 等待审批（waiting_approval）：不转圈，展示「等待你的审批…」。
 */
export function TaskAnalysisCard({
  label,
  title,
  progress,
  waiting = false,
  question,
}: {
  /** 主文案，如「正在进行任务分析…」。 */
  label: string;
  /** 任务标题（可空）。 */
  title?: string | null;
  /** 步骤进度文案（可空），如「3/8 步」。 */
  progress?: string | null;
  /** 是否处于等待用户输入 / 审批：为真时不再转圈，改用提示图标与次要色。 */
  waiting?: boolean;
  /** 等待输入时要展示的问题原文（可空）。 */
  question?: string | null;
}) {
  const accent = waiting ? colors.muted : colors.primary;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: radius.card,
        borderWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.paper,
      }}
    >
      {waiting ? (
        <Lightbulb size={16} color={accent} />
      ) : (
        <ActivityIndicator size="small" color={colors.primary} />
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[s.small, { color: accent }]} numberOfLines={1}>
          {label}
        </Text>
        {title ? (
          <Text style={[s.small, { color: colors.muted, marginTop: 2 }]} numberOfLines={1}>
            {title}
          </Text>
        ) : null}
        {question ? (
          <Text style={[s.small, { color: colors.muted, marginTop: 2 }]} numberOfLines={3}>
            {question}
          </Text>
        ) : null}
      </View>
      {progress ? <Text style={[s.small, { color: colors.faint }]}>{progress}</Text> : null}
    </View>
  );
}
