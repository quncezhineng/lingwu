import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { Text } from "./app-text";
import { Brain, Plus } from "./icons";
import { Button, colors, s } from "./ui";

type SkillSectionCardProps = {
  description: string;
  countLabel: string;
  emptyTitle: string;
  emptyDetail: string;
  addLabel: string;
  /** 「+ 添加技能」左侧的次要操作（如「预览注入内容」）；不传则不占位。 */
  action?: ReactNode;
  /** 数量行下方的补充信息（如常驻预算进度条与上限提示）；不传则不占位。 */
  status?: ReactNode;
  children?: ReactNode;
  onAdd: () => void;
};

/**
 * 技能区统一外壳：版式向记忆页靠齐。
 *
 * 外层只做间距排版（不画外框），真正的卡片交给内层内容卡：
 * - 顶部：说明文案 + 右侧主按钮
 * - 中间：当前技能数量 + 可选的补充信息（`status`）
 * - 底部：技能网格，或与记忆页一致的空态盒子
 */
export function SkillSectionCard({
  description,
  countLabel,
  emptyTitle,
  emptyDetail,
  addLabel,
  action,
  status,
  children,
  onAdd,
}: SkillSectionCardProps) {
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const hasContent = Boolean(children);

  return (
    // 外层不再套 padding 容器：去掉内边距与圆角，网格直接铺满外层卡片内容区；
    // gap 保留用来分隔说明行 / 数量行 / 技能网格。
    <View style={{ gap: 22 }}>
      <View
        style={{
          flexDirection: wide ? "row" : "column",
          alignItems: wide ? "center" : "flex-start",
          gap: 16,
        }}
      >
        <View style={{ flex: 1, gap: 7 }}>
          <Text style={[s.small, { color: colors.text, lineHeight: 20 }]}>{description}</Text>
        </View>
        <View style={[s.row, { gap: 8 }]}>
          {action}
          <Button primary icon={Plus} onPress={onAdd}>
            {addLabel}
          </Button>
        </View>
      </View>

      <View style={s.between}>
        <Text style={s.small}>{countLabel}</Text>
      </View>

      {status}

      {hasContent ? (
        // 有内容时技能网格不再套卡片样式：每张技能卡自带描边，去掉这层多余的外框线。
        // 不再额外收窄内边距，让 CardGrid 的可用宽度与 Agent 详情技能页一致，保持双列布局。
        <View style={{ gap: 12 }}>{children}</View>
      ) : (
        <View style={[s.card, { alignItems: "center", paddingVertical: 42, gap: 10 }]}>
          <Brain size={26} color={colors.faint} />
          <Text style={s.heading}>{emptyTitle}</Text>
          <Text style={[s.muted, { textAlign: "center", maxWidth: 420 }]}>{emptyDetail}</Text>
        </View>
      )}
    </View>
  );
}
