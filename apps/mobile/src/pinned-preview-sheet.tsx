import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import type { PinnedPreviewResponse, SkillOrigin } from "../../../packages/domain/src/skills";
import { useAgentSpace } from "./agent-space";
import { formatSkillTokens } from "./agent-space-model";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { colors, radius, semantic, space } from "./theme";
import { themed } from "./themed";
import { HoverPressable, Sheet, s } from "./ui";
import { useWorkspace } from "./workspace";

/** 分段着色：平台配置 / 频道 / 本 Agent 各一档、很淡的左侧色条。 */
const ORIGIN_ACCENT: Record<SkillOrigin, string> = themed(() => ({
  platform: colors.primaryStrong,
  channel: colors.success,
  agent: colors.faint,
}));

/**
 * 预览正文用等宽字体：与「智能体电脑」控制台、工具步骤同一套字体栈，
 * 让注入的 Markdown 原文（缩进、编号、表格）读起来跟实际请求体一致。
 */
const mono = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

/** 选择器药丸：成员切换与「组长分工时」共用一个选中态样式。 */
function SelectPill({
  active,
  label,
  onPress,
}: {
  active: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <HoverPressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: space.sm,
        paddingVertical: space.xxs,
        borderRadius: radius.circle,
        borderWidth: 1,
        borderColor: active ? colors.primary : semantic.controlBorder,
        backgroundColor: active ? colors.primary : pressed ? colors.surface : colors.paper,
      })}
    >
      <Text style={[s.small, { color: active ? colors.onPrimary : colors.text }]}>{label}</Text>
    </HoverPressable>
  );
}

/**
 * 「预览注入内容」底部弹层：直接展示服务端构建器生成的常驻段原文。
 *
 * 只读取、不拼接：文本来自 `GET /api/skills/pinned-preview`，与实际注入请求体逐字一致，
 * 保证「所见即所注」。段列表按来源着色，每段标注注入模式与 token；正文过长时降级为要点。
 *
 * 频道场景额外提供两个维度：
 * - 成员切换：同一频道里不同成员「平台 + 频道 + 该成员自带」合并去重后的实际注入文本不同；
 * - 「组长分工时」：切到 assign 模式，正文本就只带要点（服务端强制降级为 summary）。
 *
 * 灰度兼容：接口在旧服务端上返回 404，这里退化为一行说明，不当作错误。
 */
export function PinnedPreviewSheet({
  agentId,
  channelId,
  memberIds,
  onClose,
}: {
  /** 目标 Agent；频道页只传 `channelId` + `memberIds`。 */
  agentId?: string;
  channelId?: string;
  /** 频道成员 id 列表：顶部提供成员切换。为空则不显示切换器。 */
  memberIds?: readonly string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useWorkspace();
  const { agents } = useAgentSpace();
  const [data, setData] = useState<PinnedPreviewResponse>();
  const [error, setError] = useState("");
  /** 频道场景：当前预览的成员与注入模式。 */
  const [memberId, setMemberId] = useState<string | undefined>(() => memberIds?.[0]);
  const [assign, setAssign] = useState(false);
  const requestRef = useRef(0);

  // 成员列表变化（切换频道）时回到第一位成员，避免残留上一位成员的预览。
  const memberKey = (memberIds ?? []).join(",");
  useEffect(() => {
    setMemberId(memberIds?.[0]);
  }, [memberKey]);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    setError("");
    try {
      const params = new URLSearchParams();
      // 频道场景以「选中成员」为观察对象：同时带上 channelId 与 agentId，
      // 服务端合并「平台 + 频道 + 该成员」后去重，得到该成员一次发言的真实注入文本。
      if (channelId) {
        params.set("channelId", channelId);
        if (memberId) params.set("agentId", memberId);
      } else if (agentId) {
        params.set("agentId", agentId);
      }
      if (assign) params.set("mode", "assign");
      const response = await api.request<PinnedPreviewResponse>(
        `/api/skills/pinned-preview?${params.toString()}`,
      );
      if (request !== requestRef.current) return;
      setData(response);
    } catch (caught) {
      if (request !== requestRef.current) return;
      // 404 = 灰度关闭或旧服务端：没有可预览的常驻段，不算错误。
      if ((caught as { status?: number }).status === 404) {
        setData({ text: "", tokens: 0, sections: [] });
        return;
      }
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, [agentId, channelId, memberId, assign, api]);

  useEffect(() => {
    void load();
  }, [load]);

  const nameOf = (id: string) => agents.find((agent) => agent.id === id)?.name ?? id;
  const showSelectors = Boolean(channelId);

  return (
    <Sheet title={t("agent.skillPreview")} onClose={onClose} narrow>
      <View style={{ gap: 14 }}>
        {/* 频道场景：成员切换 + 「组长分工时」。 */}
        {showSelectors ? (
          <View style={{ gap: 8 }}>
            {memberIds?.length ? (
              <View style={[s.row, { flexWrap: "wrap", gap: 6 }]}>
                {memberIds.map((id) => (
                  <SelectPill
                    key={id}
                    active={id === memberId}
                    label={nameOf(id)}
                    onPress={() => setMemberId(id)}
                  />
                ))}
              </View>
            ) : null}
            <View style={[s.row, { flexWrap: "wrap", gap: 6 }]}>
              <SelectPill
                active={assign}
                label={t("channels.skillPreviewAssign")}
                onPress={() => setAssign((value) => !value)}
              />
            </View>
          </View>
        ) : null}

        {data && data.sections.length > 0 && (
          <View style={{ gap: 6 }}>
            {data.sections.map((section) => (
              <View key={section.id} style={[s.row, { gap: 8, alignItems: "center" }]}>
                <View
                  style={{
                    width: 3,
                    height: 16,
                    borderRadius: 2,
                    backgroundColor: ORIGIN_ACCENT[section.origin],
                  }}
                />
                <Text numberOfLines={1} style={[s.text, { flex: 1, minWidth: 0 }]}>
                  {section.name}
                </Text>
                {section.mode === "summary" && (
                  <Text style={[s.small, { color: colors.muted }]}>
                    {t("agent.skillSummaryOnly")}
                  </Text>
                )}
                <Text style={[s.small, { color: colors.faint }]}>
                  {formatSkillTokens(section.tokens)}
                </Text>
              </View>
            ))}
          </View>
        )}

        {error ? (
          <Text style={s.small}>{error}</Text>
        ) : data?.text ? (
          <ScrollView
            style={{ maxHeight: 360 }}
            contentContainerStyle={{
              padding: 12,
              borderRadius: radius.field,
              backgroundColor: colors.surfaceSoft,
            }}
          >
            <Text selectable style={[s.small, { fontFamily: mono, lineHeight: 20 }]}>
              {data.text}
            </Text>
          </ScrollView>
        ) : (
          <Text style={s.small}>{t("agent.skillPinEmpty")}</Text>
        )}

        <Text style={[s.small, { color: colors.faint }]}>{t("agent.skillPreviewFooter")}</Text>
      </View>
    </Sheet>
  );
}
