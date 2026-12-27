/**
 * 助手回复下方的追问建议。
 *
 * 由服务端 `/api/suggestions` 结合「用户刚问的问题 + 助手刚答的回复 + 更早的对话」
 * 让模型现想三条「点一下就能接着问」的问题，帮助用户顺着这条回复继续追问。
 *
 * 交互约定：
 * - 只在**最新一条**助手回复下方渲染（页面侧控制），避免每轮回复都触发一次模型调用；
 * - 点击某条建议只把文字**填入输入框**，不直接发送，用户可以改完再发；
 * - 任何失败（模型未配置 / 网络错误 / 解析不出）都静默不展示，绝不影响对话主链路。
 */
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { LingWuApi } from "./api";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { CornerDownRight } from "./icons";
import { colors, radius, space } from "./theme";
import { themed } from "./themed";

/** 一轮对话内容，与服务端 `/api/suggestions` 的入参保持一致。 */
export interface FollowUpTurn {
  role: "user" | "assistant";
  content: string;
}

/** 只把最近若干轮交给模型，够它理解上下文即可，不必整段对话都发过去。 */
const MAX_TURNS = 6;

/** 依据最近几轮内容算一个签名，内容没变就不重复请求（避免每次渲染都打一次模型）。 */
function turnsSignature(turns: readonly FollowUpTurn[]): string {
  return turns
    .slice(-MAX_TURNS)
    .map((turn) => `${turn.role}\u0000${turn.content}`)
    .join("\u0001");
}

export function FollowUpSuggestions({
  api,
  turns,
  onPick,
}: {
  api: LingWuApi;
  /** 截至最新这条回复的对话轮次（含最新的提问与回复）。 */
  turns: readonly FollowUpTurn[];
  /** 点击某条建议：把文字填入输入框，由调用方决定是否发送。 */
  onPick: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const signature = turnsSignature(turns);

  useEffect(() => {
    const messages = turns.slice(-MAX_TURNS);
    if (messages.length === 0) {
      setSuggestions([]);
      return;
    }
    // 换了一轮对话 / 换了线程时先把旧建议清掉，避免展示上一轮的残留。
    setSuggestions([]);
    let cancelled = false;
    api
      .request<{ suggestions?: unknown }>("/api/suggestions", { messages })
      .then((payload) => {
        if (cancelled) return;
        const items = Array.isArray(payload?.suggestions)
          ? payload.suggestions.filter((item): item is string => typeof item === "string")
          : [];
        setSuggestions(items);
      })
      .catch(() => {
        if (!cancelled) setSuggestions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [api, signature]);

  if (suggestions.length === 0) return null;

  return (
    <View
      accessibilityRole="list"
      accessibilityLabel={t("chat.followUpSuggestions")}
      style={styles.list}
    >
      {suggestions.map((text) => (
        <Pressable
          key={text}
          accessibilityRole="button"
          accessibilityLabel={t("chat.followUpAsk", { text })}
          onPress={() => onPick(text)}
          style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        >
          <View style={styles.icon}>
            <CornerDownRight size={15} color={colors.link} />
          </View>
          <Text style={styles.text}>{text}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = themed(() =>
  StyleSheet.create({
    list: {
      marginTop: space.compact,
      gap: space.hairline,
    },
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: space.compact,
      paddingVertical: space.xxs,
      paddingHorizontal: space.xxs,
      borderRadius: radius.control,
    },
    rowPressed: {
      backgroundColor: colors.overlay1,
    },
    icon: {
      // 与文字首行基线对齐：图标 15px、正文行高 25px，向上留一点即可。
      paddingTop: 3,
    },
    text: {
      flex: 1,
      fontSize: 15,
      lineHeight: 25,
      color: colors.link,
    },
  }),
);
