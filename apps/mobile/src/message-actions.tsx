import { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { Text } from "./app-text";
import { saveTextFile } from "./csv-file";
import { useTranslation } from "./i18n";
import { ArrowDownToLine, Copy, Share2, ThumbsDown, ThumbsUp } from "./icons";
import { copyText } from "./message-share";
import { formatMessageTime } from "./message-time";
import { colors, radius } from "./theme";
import { themed } from "./themed";

/** 操作完成后给用户一次性提示（复用工作区的 toast）。 */
type Notify = (message: string) => void;

/**
 * 每条助手回复下方的操作栏：点赞、不喜欢、导出、复制为 Markdown、分享。
 *
 * 「分享」不再弹浮层，而是通过 `onStartShare` 上抛给对话页，进入「对话内联勾选」模式：
 * 整段对话的每条提问与回复各带一个左侧勾选框，由页面底部的操作栏统一生成
 * 分享链接或分享长图。
 */
export function MessageActions({
  markdown,
  prompt = "",
  at = 0,
  onNotify,
  onStartShare,
}: {
  markdown: string;
  /** 该条回复对应的用户提问；导出 Markdown 时一并带上。 */
  prompt?: string;
  /** 回复时间（毫秒）。0 表示这条消息没有时间记录，此时不显示时间。 */
  at?: number;
  onNotify?: Notify;
  /** 点「分享」时进入对话内联勾选模式（分享状态由对话页统一管理）。 */
  onStartShare: () => void;
}) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const [rowWidth, setRowWidth] = useState(0);
  const sentAt = formatMessageTime(at);
  const effectiveWidth = rowWidth || width;
  const compact = effectiveWidth < 430;
  // 点赞与点踩互斥：再次点击已选中的一侧取消选择。
  const [feedback, setFeedback] = useState<"like" | "dislike" | null>(null);
  const [copied, setCopied] = useState(false);
  const question = prompt.trim();

  const onToggleFeedback = (value: "like" | "dislike") =>
    setFeedback((current) => (current === value ? null : value));

  const onCopy = async () => {
    try {
      await copyText(markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      onNotify?.(t("chat.copiedMarkdown"));
    } catch {
      onNotify?.(t("chat.copyFailed"));
    }
  };

  /** 导出「提问 + 回复」为 Markdown 文件（Web 触发浏览器下载，原生走系统保存）。 */
  const onExport = async () => {
    try {
      const body = question ? `${question}\n\n---\n\n${markdown}` : markdown;
      const stamp = new Date()
        .toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" })
        .replace(/[: ]/g, "-");
      await saveTextFile(
        `${t("chat.exportMarkdownName")} ${stamp}.md`,
        body,
        "text/markdown;charset=utf-8",
      );
      onNotify?.(t("chat.exportMarkdownDone"));
    } catch {
      onNotify?.(t("chat.exportMarkdownFailed"));
    }
  };

  return (
    <View
      onLayout={(event) => {
        const nextWidth = Math.round(event.nativeEvent.layout.width);
        setRowWidth((current) => (current === nextWidth ? current : nextWidth));
      }}
      style={[styles.row, compact && styles.rowCompact]}
    >
      <ActionButton
        accessibilityLabel={t(feedback === "like" ? "chat.liked" : "chat.like")}
        label={compact ? undefined : t(feedback === "like" ? "chat.liked" : "chat.like")}
        active={feedback === "like"}
        compact={compact}
        onPress={() => onToggleFeedback("like")}
      >
        <ThumbsUp
          size={15}
          color={feedback === "like" ? colors.primary : colors.muted}
          fill={feedback === "like" ? colors.primary : undefined}
        />
      </ActionButton>
      <ActionButton
        accessibilityLabel={t(feedback === "dislike" ? "chat.disliked" : "chat.dislike")}
        label={compact ? undefined : t(feedback === "dislike" ? "chat.disliked" : "chat.dislike")}
        active={feedback === "dislike"}
        compact={compact}
        onPress={() => onToggleFeedback("dislike")}
      >
        <ThumbsDown
          size={15}
          color={feedback === "dislike" ? colors.primary : colors.muted}
          fill={feedback === "dislike" ? colors.primary : undefined}
        />
      </ActionButton>
      <ActionButton
        accessibilityLabel={t("chat.exportMarkdown")}
        label={t(compact ? "chat.exportShort" : "chat.exportMarkdown")}
        compact={compact}
        onPress={onExport}
      >
        <ArrowDownToLine size={15} color={colors.muted} />
      </ActionButton>
      <ActionButton
        accessibilityLabel={t(copied ? "chat.copiedMarkdown" : "chat.copyMarkdown")}
        label={t(copied ? "chat.copiedShort" : compact ? "chat.copyShort" : "chat.copyMarkdown")}
        compact={compact}
        onPress={onCopy}
      >
        <Copy size={15} color={copied ? colors.primary : colors.muted} />
      </ActionButton>
      <ActionButton
        accessibilityLabel={t("chat.share")}
        label={t("chat.share")}
        compact={compact}
        onPress={onStartShare}
      >
        <Share2 size={15} color={colors.muted} />
      </ActionButton>
      {sentAt ? <Text style={[styles.time, compact && styles.timeCompact]}>{sentAt}</Text> : null}
    </View>
  );
}

function ActionButton({
  accessibilityLabel,
  label,
  onPress,
  active = false,
  compact = false,
  children,
}: {
  accessibilityLabel: string;
  label?: string;
  onPress: () => void;
  active?: boolean;
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [
        styles.button,
        compact && styles.buttonCompact,
        (pressed || active) && { backgroundColor: colors.overlay1 },
      ]}
    >
      {children}
      {label ? (
        <Text
          style={[
            styles.label,
            compact && styles.labelCompact,
            active && { color: colors.primaryStrong },
          ]}
        >
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = themed(() =>
  StyleSheet.create({
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      marginTop: 2,
    },
    rowCompact: {
      gap: 2,
    },
    button: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 8,
      paddingVertical: 5,
      borderRadius: radius.control,
    },
    buttonCompact: {
      gap: 4,
      paddingHorizontal: 6,
      paddingVertical: 4,
    },
    label: {
      fontSize: 12,
      lineHeight: 18,
      color: colors.muted,
    },
    labelCompact: {
      fontSize: 11,
      lineHeight: 16,
    },
    time: {
      paddingRight: 8,
      fontSize: 11,
      lineHeight: 18,
      color: colors.faint,
    },
    timeCompact: {
      paddingRight: 0,
      fontSize: 10,
      lineHeight: 16,
    },
  }),
);
