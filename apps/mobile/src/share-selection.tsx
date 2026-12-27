/**
 * 对话内联分享：左侧勾选框 + 底部操作栏 + 合成分享长图。
 *
 * 点「分享」后不再弹浮层：整段对话里每一条提问与回复各自带一个左侧勾选框（可只勾某条
 * 回复、不带提问），默认勾选当前点开的那条；底部操作栏提供「分享链接 / 分享成图片 /
 * 复制链接 / 浏览器打开」四个动作，勾选模式下输入框让位给这条操作栏。
 */
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { Text } from "./app-text";
import { AssistantResponse } from "./assistant-response";
import { useTranslation } from "./i18n";
import { Check, Copy, ExternalLink, type IconComponent, Image, Share2, X } from "./icons";
import { captureAndShare } from "./message-share-image";
import type { ShareBlock } from "./share-page";
import { colors, radius, semantic } from "./theme";
import { themed } from "./themed";

/** 勾选框的边长。 */
const checkboxSize = 18;
/** 勾选框与内容块之间的横向间距，消息行（chat / channel-chat）与底部操作栏共用。 */
export const shareCheckboxGap = 10;
/** 勾选框占用的横向总宽度：底部操作栏据此把左右边缘对齐到内容块。 */
const checkboxGutter = checkboxSize + shareCheckboxGap;

/** 每个内容块左侧的勾选框：点击切换它是否参与本次分享。 */
export function ShareCheckbox({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={label}
      onPress={onToggle}
      hitSlop={8}
      style={({ pressed }) => [
        styles.checkbox,
        checked && styles.checkboxOn,
        pressed && styles.pressed,
      ]}
    >
      {checked ? <Check size={13} color={semantic.primaryForeground} strokeWidth={2.5} /> : null}
    </Pressable>
  );
}

/**
 * 勾选模式下占据页面底部的操作栏。
 *
 * 左侧「全选」复选框，中间四个分享动作，右侧关闭。勾选的内容决定分享链接与分享图片
 * 的内容范围：链接把所选内容块发布成公开网页，图片把所选内容块合成一张长图。
 */
export function ShareSelectionBar({
  blocks,
  selected,
  publishing,
  onToggleAll,
  onShareLink,
  onCopyLink,
  onOpenLink,
  onClose,
  onNotify,
}: {
  /** 整段对话里的全部内容块（按对话顺序）。 */
  blocks: ShareBlock[];
  /** 已勾选的内容块 id。 */
  selected: ReadonlySet<string>;
  /** 正在生成分享链接。 */
  publishing: boolean;
  onToggleAll: () => void;
  onShareLink: () => void;
  onCopyLink: () => void;
  onOpenLink: () => void;
  onClose: () => void;
  onNotify?: (message: string) => void;
}) {
  const { t } = useTranslation();
  const selectedBlocks = blocks.filter((block) => selected.has(block.id));
  const allSelected = blocks.length > 0 && selected.size >= blocks.length;
  const empty = selectedBlocks.length === 0;
  // 是否正在把所选内容块渲染成一张长图（挂载离屏卡片 → 截图 → 卸载）。
  const [rendering, setRendering] = useState(false);
  const captureRef = useRef<View>(null);

  useEffect(() => {
    if (!rendering) return;
    let active = true;
    void (async () => {
      // 等离屏长图挂载并完成布局后再截图，避免拿到空尺寸。
      await waitForRef(captureRef);
      const result = await captureAndShare(captureRef);
      if (!active) return;
      if (result === "shared") onNotify?.(t("chat.shareImageShared"));
      else if (result === "downloaded") onNotify?.(t("chat.shareImageSaved"));
      else onNotify?.(t("chat.shareImageFailed"));
      setRendering(false);
    })();
    return () => {
      active = false;
    };
  }, [rendering, onNotify, t]);

  return (
    <View style={styles.wrap}>
      {/* 离屏长图：把所选内容块按对话顺序拼成一张，位置移出可视区但保持真实渲染。 */}
      {rendering && (
        <View
          ref={captureRef}
          collapsable={false}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.captureCard}
        >
          <View style={styles.captureInner}>
            {selectedBlocks.map((block) => (
              <View key={block.id} style={styles.captureBlock}>
                <Text style={styles.captureKind}>
                  {t(
                    block.kind === "question"
                      ? "chat.sharePickerQuestion"
                      : "chat.sharePickerAnswer",
                  )}
                </Text>
                {block.kind === "question" ? (
                  <Text selectable style={styles.captureQuestion}>
                    {block.text}
                  </Text>
                ) : (
                  <AssistantResponse content={block.text} />
                )}
              </View>
            ))}
          </View>
        </View>
      )}

      <View style={styles.bar}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: allSelected }}
          accessibilityLabel={t(
            allSelected ? "modelSettings.clearSelection" : "modelSettings.selectAll",
          )}
          onPress={onToggleAll}
          hitSlop={8}
          style={({ pressed }) => [styles.selectAll, pressed && styles.pressed]}
        >
          <View style={[styles.checkbox, allSelected && styles.checkboxOn]}>
            {allSelected ? (
              <Check size={13} color={semantic.primaryForeground} strokeWidth={2.5} />
            ) : null}
          </View>
          <Text style={styles.selectAllLabel}>
            {t(allSelected ? "modelSettings.clearSelection" : "modelSettings.selectAll")}
          </Text>
        </Pressable>

        <View style={styles.actions}>
          <BarAction
            icon={Share2}
            label={t("chat.shareLink")}
            disabled={empty || publishing}
            onPress={onShareLink}
          />
          <BarAction
            icon={Image}
            label={t("chat.shareImage")}
            disabled={empty || rendering}
            onPress={() => setRendering(true)}
          />
          <BarAction icon={Copy} label={t("chat.copyLink")} disabled={empty} onPress={onCopyLink} />
          <BarAction
            icon={ExternalLink}
            label={t("chat.openInBrowser")}
            disabled={empty}
            onPress={onOpenLink}
          />
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("common.close")}
          onPress={onClose}
          hitSlop={8}
          style={({ pressed }) => [styles.close, pressed && styles.pressed]}
        >
          <X size={18} color={colors.muted} />
        </Pressable>
      </View>
    </View>
  );
}

/** 操作栏里的单个动作：图标在上、文案在下，与参考图一致。 */
function BarAction({
  icon: Icon,
  label,
  disabled = false,
  onPress,
}: {
  icon: IconComponent;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Icon size={20} color={colors.text} />
      <Text style={styles.actionLabel}>{label}</Text>
    </Pressable>
  );
}

/**
 * 轮询等待离屏长图的 ref 就绪。
 *
 * 卡片是「点分享成图片时才挂载」的，setState 之后到 ref 赋值之间有一段时间；
 * 这里最多等约 500ms，避免直接截图拿到 null。
 */
async function waitForRef<T>(ref: { current: T | null }): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (ref.current) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const styles = themed(() =>
  StyleSheet.create({
    wrap: {
      marginBottom: 12,
    },
    bar: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radius.composer,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.paper,
      // 让出左侧勾选框那一栏，使操作栏的左右边缘与上方的内容块完全对齐。
      marginLeft: checkboxGutter,
    },
    pressed: {
      opacity: 0.75,
    },
    disabled: {
      opacity: 0.4,
    },
    checkbox: {
      width: checkboxSize,
      height: checkboxSize,
      borderRadius: radius.badge,
      borderWidth: 1.5,
      borderColor: colors.lineStrong,
      backgroundColor: colors.paper,
      alignItems: "center",
      justifyContent: "center",
    },
    checkboxOn: {
      borderColor: colors.primary,
      backgroundColor: colors.primary,
    },
    selectAll: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 4,
      paddingVertical: 4,
    },
    selectAllLabel: {
      fontSize: 13,
      lineHeight: 18,
      color: colors.text,
    },
    actions: {
      flex: 1,
      flexDirection: "row",
      justifyContent: "center",
      gap: 6,
    },
    action: {
      alignItems: "center",
      gap: 4,
      minWidth: 64,
      paddingHorizontal: 8,
      paddingVertical: 6,
      borderRadius: radius.control,
    },
    actionLabel: {
      fontSize: 11,
      lineHeight: 15,
      color: colors.muted,
    },
    close: {
      padding: 6,
      borderRadius: radius.control,
    },
    captureCard: {
      // Web 用 fixed 让离屏卡片脱离聊天滚动容器的 overflow 裁剪，
      // 否则 html2canvas 克隆 DOM 时会把卡片裁掉，截出空白图。
      // RN 的 ViewStyle 类型未收录 "fixed"，但 react-native-web 运行时支持。
      ...(Platform.OS === "web"
        ? { position: "fixed" as "absolute" }
        : { position: "absolute" as const }),
      left: -10000,
      top: 0,
      width: 600,
    },
    captureInner: {
      paddingHorizontal: 16,
      paddingVertical: 14,
      gap: 14,
      borderRadius: radius.card,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.paper,
    },
    captureBlock: {
      gap: 6,
    },
    captureKind: {
      fontSize: 11,
      lineHeight: 16,
      letterSpacing: 0.3,
      color: colors.muted,
    },
    captureQuestion: {
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: radius.field,
      backgroundColor: colors.surfaceSoft,
      fontSize: 14,
      lineHeight: 22,
      color: colors.text,
    },
  }),
);
