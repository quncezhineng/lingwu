/**
 * 灵悟 Agent 形象选择弹窗。
 *
 * 交互对齐设计包 `lingwu-bot-design/component/AgentPicker.tsx`，改写为移动端浮层：
 * 预览（大图 + 尺寸阶梯 + 五状态）→ 1 选颜色 → 2 选形状 → 3 星芒与眼睛 → 4 完成。
 *
 * 名字不在这里编辑：创建页 / 人设编辑页 / 新用户引导三处都已有名字输入框，
 * 本弹窗只负责形状、颜色、星芒、眼睛这四项「形象」字段，避免同一个名字出现两处输入。
 */
import { useState } from "react";
import { Pressable, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { Text, TextInput } from "./app-text";
import { useTranslation } from "./i18n";
import { Pencil } from "./icons";
import { LINGWU_STATE_LABELS, LingwuBot } from "./lingwu-bot";
import {
  eyeColorFor,
  findLingwuConflict,
  hexToHsv,
  hsvToHex,
  LINGWU_ACCESSORIES,
  LINGWU_EYE_STYLES,
  LINGWU_PALETTE,
  LINGWU_SHAPE_META,
  LINGWU_STATES,
  type LingwuAccessory,
  type LingwuBotConfig,
  type LingwuEyeStyle,
  normalizeLingwuBot,
  whiteContrast,
} from "./lingwu-bot-model";
import { Button, colors, radius, Sheet, s } from "./ui";

/** 取色圆点与形状格子的固定尺寸；形状格按 62 宽排列，窄屏一行放得下 4 个。 */
const SWATCH = 34;
const SHAPE_CELL = 62;
/** 预览尺寸阶梯：从列表到头像栏，逐级确认小尺寸下仍可辨认。 */
const PREVIEW_SIZES = [48, 32, 24, 20] as const;
/** 色相条的高度与滑块直径。 */
const TRACK = 30;
const THUMB = 22;
/** 调色盘方块（横向饱和度、纵向明度）的高度与取点滑块直径。 */
const PANEL_HEIGHT = 190;
const PANEL_THUMB = 18;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * 色相条：一条由多段色标拼成的彩虹轨，点或拖到任意位置即取该处的色相。
 *
 * 用 `onResponder*`（而非 `PanResponder`）是为了让闭包每次渲染都是新的，
 * 避免宽度 / 回调被 `useRef` 冻结成首帧的值。
 */
function ColorBar({
  label,
  stops,
  ratio,
  selected,
  onRatio,
}: {
  label: string;
  /** 从左到右的色标（至少 2 个）。 */
  stops: readonly string[];
  /** 滑块位置，0–1。 */
  ratio: number;
  /** 滑块自身的颜色（即当前选中的色值）。 */
  selected: string;
  onRatio: (next: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const clamped = clamp01(ratio);
  const pick = (x: number) => {
    if (width > 0) onRatio(clamp01(x / width));
  };
  return (
    <View style={{ gap: 5 }}>
      <Text style={[s.small, { color: colors.faint }]}>{label}</Text>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={(event) => pick(event.nativeEvent.locationX)}
        onResponderMove={(event) => pick(event.nativeEvent.locationX)}
        style={{ height: TRACK, justifyContent: "center" }}
      >
        <View
          style={{
            flex: 1,
            flexDirection: "row",
            borderRadius: radius.full,
            overflow: "hidden",
            borderWidth: 1,
            borderColor: colors.lineSoft,
          }}
        >
          {stops.map((hex, index) => (
            // 色标是按位置生成的渐变色，索引即身份，重排序不会发生。
            // biome-ignore lint/suspicious/noArrayIndexKey: 色标位置决定颜色，无稳定业务 id。
            <View key={index} style={{ flex: 1, backgroundColor: hex }} />
          ))}
        </View>
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: clamped * Math.max(0, width - THUMB),
            width: THUMB,
            height: THUMB,
            borderRadius: radius.full,
            backgroundColor: selected,
            borderWidth: 2,
            borderColor: colors.paper,
          }}
        />
      </View>
    </View>
  );
}

/**
 * 调色盘方块：横向是饱和度（左白 → 右纯色），纵向是明度（上亮 → 下黑）。
 *
 * 底色铺满纯色相，再叠两层渐变把饱和度与明度「压」出来：白色（左 → 右）降饱和，
 * 黑色（上 → 下）降明度，正好还原图片里那种取色盘的观感。取点位置每次从当前色值反推，
 * 与色相条、Hex 输入共用唯一真值来源。
 */
function ColorPanel({
  label,
  hue,
  s,
  v,
  onPick,
}: {
  label: string;
  /** 当前色相（0–360），决定方块底色。 */
  hue: number;
  /** 当前饱和度（0–100），决定取点横坐标。 */
  s: number;
  /** 当前明度（0–100），决定取点纵坐标。 */
  v: number;
  onPick: (s: number, v: number) => void;
}) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const pick = (x: number, y: number) => {
    if (box.width <= 0 || box.height <= 0) return;
    onPick(clamp01(x / box.width) * 100, (1 - clamp01(y / box.height)) * 100);
  };
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      onLayout={(event) =>
        setBox({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })
      }
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(event) => pick(event.nativeEvent.locationX, event.nativeEvent.locationY)}
      onResponderMove={(event) => pick(event.nativeEvent.locationX, event.nativeEvent.locationY)}
      style={{
        height: PANEL_HEIGHT,
        borderRadius: radius.control,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        overflow: "hidden",
      }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="lingwuColorPanelWhite" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#ffffff" stopOpacity={1} />
            <Stop offset="1" stopColor="#ffffff" stopOpacity={0} />
          </LinearGradient>
          <LinearGradient id="lingwuColorPanelBlack" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#000000" stopOpacity={0} />
            <Stop offset="1" stopColor="#000000" stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={hsvToHex(hue, 100, 100)} />
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#lingwuColorPanelWhite)" />
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#lingwuColorPanelBlack)" />
      </Svg>
      {box.width > 0 && box.height > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: clamp01(s / 100) * box.width - PANEL_THUMB / 2,
            top: (1 - clamp01(v / 100)) * box.height - PANEL_THUMB / 2,
            width: PANEL_THUMB,
            height: PANEL_THUMB,
            borderRadius: radius.full,
            borderWidth: 2,
            borderColor: colors.paper,
            backgroundColor: hsvToHex(hue, s, v),
          }}
        />
      ) : null}
    </View>
  );
}

/** 星芒与眼睛的文字胶囊，形状与文案对齐人设页的 `PersonaChip`。 */
function ChoiceChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      hitSlop={4}
      style={{
        minHeight: 36,
        paddingHorizontal: 13,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: radius.full,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.line,
        backgroundColor: selected ? colors.primary : colors.paper,
      }}
    >
      <Text
        style={{
          fontSize: 12,
          lineHeight: 18,
          fontWeight: selected ? "600" : "500",
          color: selected ? colors.onPrimary : colors.muted,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function ColorSwatch({
  hex,
  label,
  selected,
  onPress,
}: {
  hex: string;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      hitSlop={4}
      style={{
        padding: 3,
        borderRadius: radius.full,
        borderWidth: selected ? 2 : 1,
        borderColor: selected ? colors.primary : colors.line,
      }}
    >
      <View
        style={{
          width: SWATCH,
          height: SWATCH,
          borderRadius: radius.full,
          backgroundColor: hex,
          borderWidth: 1,
          borderColor: colors.lineSoft,
        }}
      />
    </Pressable>
  );
}

export interface LingwuAgentPickerProps {
  /** 打开弹窗时的初始形象，通常来自 `agentBotConfig(agent)`。 */
  value: LingwuBotConfig;
  /** 点「完成」时回传归一化后的形象。 */
  onConfirm: (next: LingwuBotConfig) => void;
  onClose: () => void;
  /** 预览处显示的名字（取表单里正在编辑的名字）；不传则不显示。 */
  name?: string;
}

export function LingwuAgentPicker({ value, onConfirm, onClose, name }: LingwuAgentPickerProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<LingwuBotConfig>(() => normalizeLingwuBot(value));
  /** 自定义取色面板是否展开（点最后一个「自定义」色块切换）。 */
  const [customOpen, setCustomOpen] = useState(false);
  /** Hex 输入框正在编辑时的文本；为 null 表示直接显示当前色值。 */
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const update = (patch: Partial<LingwuBotConfig>) => setDraft((prev) => ({ ...prev, ...patch }));

  const lowContrast = whiteContrast(draft.color) < 2.4;

  // 取色盘不单独存状态：每次从当前色值反推 HSV，点方块 / 拖色相条 / 填 Hex 共用同一个真值。
  const hsv = hexToHsv(draft.color);
  const inPalette = LINGWU_PALETTE.some((item) => item.hex === draft.color.toLowerCase());
  const applyHue = (ratio: number) => update({ color: hsvToHex(ratio * 360, hsv.s, hsv.v) });
  const applySv = (nextSat: number, nextVal: number) =>
    update({ color: hsvToHex(hsv.h, nextSat, nextVal) });
  // 色相条底色：整圈铺满纯色相，拖动时所见即所得。
  const hueStops = Array.from({ length: 13 }, (_, i) => hsvToHex(i * 30, 100, 100));

  /** Hex 输入：只保留十六进制字符，满 6 位（不带 `#`）即写回色值。 */
  const commitHex = (text: string) => {
    const clean = text
      .replace(/[^0-9a-fA-F]/g, "")
      .slice(0, 6)
      .toUpperCase();
    setHexDraft(clean);
    if (clean.length === 6) update({ color: `#${clean.toLowerCase()}` });
  };

  /** 随机一个：最多试 40 次，尽量避开与团队固定形象撞车。 */
  const randomize = () => {
    for (let i = 0; i < 40; i += 1) {
      const shape = LINGWU_SHAPE_META[Math.floor(Math.random() * LINGWU_SHAPE_META.length)].id;
      const color = LINGWU_PALETTE[Math.floor(Math.random() * LINGWU_PALETTE.length)].hex;
      if (findLingwuConflict(shape, color)) continue;
      update({
        shape,
        color,
        accessory: Math.random() < 0.5 ? "spark" : "none",
        eyeStyle: LINGWU_EYE_STYLES[Math.floor(Math.random() * LINGWU_EYE_STYLES.length)],
      });
      return;
    }
  };

  const displayName = name?.trim();

  return (
    <Sheet
      botLayout
      narrow
      title={t("bot.pickerTitle")}
      subtitle={t("bot.pickerSubtitle")}
      onClose={onClose}
    >
      {/* —— 预览：大图定形，尺寸阶梯确认小尺寸仍可辨认，五状态确认动效 —— */}
      <View style={{ alignItems: "center", gap: 10, marginBottom: 14 }}>
        <LingwuBot {...draft} size={88} label={displayName} />
        <View style={{ alignItems: "center", gap: 5 }}>
          <Text style={[s.small, { color: colors.faint }]}>{t("bot.pickerPreviewSize")}</Text>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10 }}>
            {PREVIEW_SIZES.map((size) => (
              <LingwuBot key={size} {...draft} size={size} />
            ))}
          </View>
        </View>
        <View style={{ alignItems: "center", gap: 5 }}>
          <Text style={[s.small, { color: colors.faint }]}>{t("bot.pickerPreviewState")}</Text>
          <View
            style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 }}
          >
            {LINGWU_STATES.map((state) => (
              <View key={state} style={{ alignItems: "center", gap: 2, width: 54 }}>
                <LingwuBot {...draft} state={state} size={38} />
                <Text style={{ fontSize: 10, lineHeight: 14, color: colors.faint }}>
                  {t(LINGWU_STATE_LABELS[state])}
                </Text>
              </View>
            ))}
          </View>
        </View>
        {lowContrast ? (
          <Text style={[s.small, { color: colors.muted, textAlign: "center" }]}>
            {t("bot.pickerContrast")}
          </Text>
        ) : null}
      </View>

      {/* —— 1 · 选颜色 —— */}
      <Text style={[s.small, { fontWeight: "600", color: colors.text, marginBottom: 8 }]}>
        {t("bot.pickerColor")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {LINGWU_PALETTE.map((item) => (
          <ColorSwatch
            key={item.hex}
            hex={item.hex}
            label={t(item.key)}
            selected={item.hex === draft.color.toLowerCase()}
            onPress={() => update({ color: item.hex })}
          />
        ))}
        {/* 自定义色：默认显示当前色，点开在下方展开调色盘（饱和/明度方块 + 色相条 + Hex）。 */}
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel={t("bot.pickerCustom")}
          accessibilityState={{ checked: customOpen || !inPalette, expanded: customOpen }}
          onPress={() => setCustomOpen((open) => !open)}
          hitSlop={4}
          style={{
            padding: 3,
            borderRadius: radius.full,
            borderWidth: customOpen || !inPalette ? 2 : 1,
            borderColor: customOpen || !inPalette ? colors.primary : colors.line,
          }}
        >
          <View
            style={{
              width: SWATCH,
              height: SWATCH,
              borderRadius: radius.full,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: inPalette ? colors.paper : draft.color,
              borderWidth: 1,
              borderColor: colors.lineSoft,
            }}
          >
            <Pencil
              size={14}
              color={inPalette ? colors.muted : eyeColorFor(draft.color)}
              strokeWidth={2}
            />
          </View>
        </Pressable>
      </View>

      {customOpen ? (
        <View
          style={{
            gap: 10,
            padding: 12,
            marginTop: -8,
            marginBottom: 16,
            borderRadius: radius.control,
            borderWidth: 1,
            borderColor: colors.line,
            backgroundColor: colors.paper,
          }}
        >
          <Text style={[s.small, { fontWeight: "600", color: colors.text }]}>
            {t("bot.pickerCustom")}
          </Text>
          <ColorPanel
            label={t("bot.pickerCustomPanel")}
            hue={hsv.h}
            s={hsv.s}
            v={hsv.v}
            onPick={applySv}
          />
          <ColorBar
            label={t("bot.pickerCustomHue")}
            stops={hueStops}
            ratio={hsv.h / 360}
            selected={draft.color}
            onRatio={applyHue}
          />
          {/* Hex 输入：左「HEX」标签 + 六位输入框，右侧色块实时预览当前色值。 */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              style={{
                height: 36,
                paddingHorizontal: 10,
                justifyContent: "center",
                borderRadius: radius.control,
                borderWidth: 1,
                borderColor: colors.line,
                backgroundColor: colors.paper,
              }}
            >
              <Text style={[s.small, { color: colors.muted }]}>HEX</Text>
            </View>
            <TextInput
              value={hexDraft ?? draft.color.slice(1).toUpperCase()}
              onChangeText={commitHex}
              onBlur={() => setHexDraft(null)}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={6}
              accessibilityLabel={t("bot.pickerCustomHex")}
              style={{
                flex: 1,
                height: 36,
                paddingHorizontal: 12,
                borderRadius: radius.control,
                borderWidth: 1,
                borderColor: colors.line,
                backgroundColor: colors.paper,
                color: colors.text,
                fontSize: 13,
                letterSpacing: 1,
              }}
            />
            <View
              style={{
                width: 36,
                height: 36,
                borderRadius: radius.control,
                backgroundColor: draft.color,
                borderWidth: 1,
                borderColor: colors.lineSoft,
              }}
            />
          </View>
        </View>
      ) : null}

      {/* —— 2 · 选形状 —— */}
      <Text style={[s.small, { fontWeight: "600", color: colors.text, marginBottom: 8 }]}>
        {t("bot.pickerShape")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {LINGWU_SHAPE_META.map((meta) => {
          const selected = meta.id === draft.shape;
          return (
            <Pressable
              key={meta.id}
              accessibilityRole="radio"
              accessibilityLabel={t(meta.nameKey)}
              accessibilityHint={t(meta.hintKey)}
              accessibilityState={{ checked: selected }}
              onPress={() => update({ shape: meta.id })}
              style={{
                width: SHAPE_CELL,
                paddingVertical: 6,
                gap: 3,
                alignItems: "center",
                borderRadius: radius.control,
                borderWidth: 1,
                borderColor: selected ? colors.primary : colors.line,
                backgroundColor: selected ? colors.sky : colors.paper,
              }}
            >
              <LingwuBot
                shape={meta.id}
                color={draft.color}
                accessory={draft.accessory}
                eyeStyle={draft.eyeStyle}
                size={36}
              />
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 10,
                  lineHeight: 14,
                  color: selected ? colors.primaryStrong : colors.muted,
                }}
              >
                {t(meta.nameKey)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* —— 3 · 星芒与眼睛 —— */}
      <Text style={[s.small, { fontWeight: "600", color: colors.text, marginBottom: 8 }]}>
        {t("bot.pickerAccessory")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        {LINGWU_ACCESSORIES.map((item: LingwuAccessory) => (
          <ChoiceChip
            key={item}
            label={t(item === "spark" ? "bot.accessorySpark" : "bot.accessoryNone")}
            selected={draft.accessory === item}
            onPress={() => update({ accessory: item })}
          />
        ))}
      </View>
      <Text style={[s.small, { fontWeight: "600", color: colors.text, marginBottom: 8 }]}>
        {t("bot.pickerEyes")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {LINGWU_EYE_STYLES.map((item: LingwuEyeStyle) => (
          <ChoiceChip
            key={item}
            label={t(
              item === "standard"
                ? "bot.eyeStandard"
                : item === "round"
                  ? "bot.eyeRound"
                  : "bot.eyeCalm",
            )}
            selected={draft.eyeStyle === item}
            onPress={() => update({ eyeStyle: item })}
          />
        ))}
        <ChoiceChip label={t("bot.pickerRandom")} selected={false} onPress={randomize} />
      </View>

      <Button primary onPress={() => onConfirm(normalizeLingwuBot(draft))}>
        {t("bot.pickerDone")}
      </Button>
    </Sheet>
  );
}
