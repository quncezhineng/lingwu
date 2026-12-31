/**
 * 灵悟 BOT 形象（移动端渲染）。
 *
 * 识别系统：一个扁平形状 + 一双眼睛。形状与颜色认人，眼睛与动效表状态。
 * 数据与规范来自设计包 `lingwu-bot-design`（shapes.json / LingwuBot.tsx / DESIGN_SPEC.md）：
 * 类型、调色板、形状元数据与校验函数在 `lingwu-bot-model.ts`（纯数据，无 RN 依赖），
 * 本文件只负责用 `react-native-svg` 画形体、用 RN Animated 复刻状态动效
 * （设计包用 CSS keyframes，语义一一对应：呼吸 / 眨眼 / 三点 / 星芒脉动 / 跳跃 / 迸发）。
 *
 * 构造约束（与设计规范一致）：
 * - 画布固定 `0 0 200 200`，`size` 控制像素尺寸；
 * - 形体是单一扁平色块，没有嘴 / 手臂 / 渐变 / 投影，20px 仍可辨认；
 * - `size < 24` 进入 tiny 模式，隐藏星芒与迸发，避免糊成一团；
 * - 眼睛默认白色；本体色太浅时自动改用墨色，保证对比度；
 * - 动效只改 `transform` / `opacity`，系统「减少动态效果」时全部关闭。
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Animated, Easing, type StyleProp, View, type ViewStyle } from "react-native";
import Svg, { Circle, Ellipse, G, Path, Rect } from "react-native-svg";
import type { TranslationKey } from "./i18n/locales/en";
import {
  eyeColorFor,
  LINGWU_SHAPE_META,
  LINGWU_SPARK_COLOR,
  type LingwuBotConfig,
  type LingwuBotState,
  type LingwuEyeStyle,
  type LingwuShapeMeta,
  sparkPath,
} from "./lingwu-bot-model";
import { useReducedMotion } from "./use-reduced-motion";

export * from "./lingwu-bot-model";

/** 状态文案 key（i18n 命名空间 `bot`），供预览与无障碍标签复用。 */
export const LINGWU_STATE_LABELS: Record<LingwuBotState, TranslationKey> = {
  idle: "bot.stateIdle",
  thinking: "bot.stateThinking",
  alert: "bot.stateAlert",
  done: "bot.stateDone",
  sleep: "bot.stateSleep",
};

export const LINGWU_EYE_LABELS: Record<LingwuEyeStyle, TranslationKey> = {
  standard: "bot.eyeStandard",
  round: "bot.eyeRound",
  calm: "bot.eyeCalm",
};

/** 形状 = 静态元数据 + 矢量形体；`color` 已是本体颜色（设计稿里 `{c}` 占位符内联在此）。 */
export interface LingwuShapeDef extends LingwuShapeMeta {
  body: (color: string) => ReactNode;
}

/** 15 个形状的矢量形体，键与 `LINGWU_SHAPE_META` 的 id 一一对应。 */
const SHAPE_BODIES: Record<string, (color: string) => ReactNode> = {
  droplet: (c) => (
    <Path
      d="M126 16 C150 52 172 84 170 118 C168 156 138 184 100 184 C60 184 30 156 30 116 C30 72 78 44 126 16 Z"
      fill={c}
    />
  ),
  page: (c) => (
    <>
      <Rect x={40} y={26} width={120} height={148} rx={26} fill={c} />
      <Path d="M126 26 L160 60 L126 60 Z" fill="#fae7c4" />
    </>
  ),
  peak: (c) => (
    <Path
      d="M28 170 C36 138 54 94 72 60 C78 48 90 50 96 64 C102 78 106 94 112 104 C118 82 124 56 131 39 C135 27 147 29 153 43 C163 74 170 120 174 170 Z"
      fill={c}
    />
  ),
  orbit: (c) => (
    <>
      <Ellipse
        cx={100}
        cy={100}
        rx={92}
        ry={38}
        fill="none"
        stroke={LINGWU_SPARK_COLOR}
        strokeWidth={7}
        transform="rotate(-18 100 100)"
      />
      <Circle cx={100} cy={100} r={58} fill={c} />
      <Path
        d="M187.5 71.6 A92 38 -18 0 1 12.5 128.4"
        fill="none"
        stroke={LINGWU_SPARK_COLOR}
        strokeWidth={7}
        strokeLinecap="round"
      />
    </>
  ),
  shield: (c) => (
    <Path
      d="M100 24 C118 36 142 48 158 56 C166 60 168 68 168 82 L168 118 C168 140 138 160 100 176 C62 160 32 140 32 118 L32 82 C32 68 34 60 42 56 C58 48 82 36 100 24 Z"
      fill={c}
    />
  ),
  cloud: (c) => (
    <G fill={c}>
      <Ellipse cx={100} cy={126} rx={66} ry={42} />
      <Ellipse cx={90} cy={86} rx={38} ry={38} />
      <Ellipse cx={132} cy={98} rx={36} ry={36} />
      <Rect x={34} y={104} width={132} height={64} rx={30} />
    </G>
  ),
  circle: (c) => <Circle cx={100} cy={100} r={70} fill={c} />,
  squircle: (c) => <Rect x={36} y={36} width={128} height={128} rx={38} fill={c} />,
  capsule: (c) => <Rect x={24} y={58} width={152} height={84} rx={42} fill={c} />,
  bead: (c) => (
    <>
      <Path d="M22 100 C52 48 148 48 178 100 C148 152 52 152 22 100 Z" fill={c} />
      <Path
        d="M56 80v40M144 80v40"
        stroke="rgba(0,0,0,0.18)"
        strokeWidth={6}
        strokeLinecap="round"
      />
    </>
  ),
  seal: (c) => (
    <>
      <Rect x={34} y={34} width={132} height={132} rx={26} fill={c} />
      <Rect
        x={48}
        y={48}
        width={104}
        height={104}
        rx={16}
        fill="none"
        stroke="rgba(255,255,255,0.75)"
        strokeWidth={4}
      />
    </>
  ),
  gem: (c) => (
    <>
      <Path
        d="M100 26 C108 26 150 62 160 74 C164 79 162 86 156 96 C140 124 116 156 104 170 C101 174 99 174 96 170 C84 156 60 124 44 96 C38 86 36 79 40 74 C50 62 92 26 100 26 Z"
        fill={c}
      />
      <Path d="M44 76 H156" stroke="rgba(255,255,255,0.35)" strokeWidth={5} strokeLinecap="round" />
    </>
  ),
  leaf: (c) => (
    <>
      <Path
        d="M158 34 C160 96 128 152 66 164 C46 168 32 156 34 136 C38 78 88 38 158 34 Z"
        fill={c}
      />
      <Path
        d="M106 82 C120 66 134 54 146 46"
        fill="none"
        stroke="rgba(255,255,255,0.35)"
        strokeWidth={5}
        strokeLinecap="round"
      />
    </>
  ),
  // 有机块：轮廓刻意做成不对称的多瓣（左上收、右下鼓），与 `circle` 区分开。
  blob: (c) => (
    <Path
      d="M141.9 46.5 C154.4 54.7 164.9 67.3 168.6 81.3 C172.3 95.3 169.2 110.7 162.6 124.4 C156 138.1 145.9 150.1 133.5 157.4 C121.1 164.7 106.4 167.3 91.3 165.4 C76.2 163.5 60.6 157.1 49.8 146.2 C39 135.3 33 119.9 33.6 104.8 C34.2 89.7 41.4 75 52.3 66.4 C63.2 57.8 77.8 55.3 92.1 50.3 C106.4 45.3 121.4 37.8 141.9 46.5 Z"
      fill={c}
    />
  ),
  arch: (c) => (
    <Path d="M36 172 L36 104 C36 62 64 32 100 32 C136 32 164 62 164 104 L164 172 Z" fill={c} />
  ),
};

/** 15 个形状（团队 6 + 通用 9），元数据来自设计包 shapes.json。 */
export const LINGWU_SHAPES: readonly LingwuShapeDef[] = LINGWU_SHAPE_META.map((meta) => ({
  ...meta,
  body: SHAPE_BODIES[meta.id],
}));

export function getLingwuShape(id: string): LingwuShapeDef {
  return LINGWU_SHAPES.find((shape) => shape.id === id) ?? LINGWU_SHAPES[0];
}

/** 眼睛：状态优先于风格——思考/提醒/完成/休眠各有一套固定画法。 */
function eyesElements(
  shape: LingwuShapeDef,
  state: LingwuBotState,
  eyeStyle: LingwuEyeStyle,
  eye: string,
): ReactNode[] {
  const items: ReactNode[] = [];
  for (const sign of [-1, 1]) {
    const cx = shape.eyeCx + sign * shape.eyeGap;
    const cy = shape.eyeCy;
    const key = sign < 0 ? "left" : "right";
    if (state === "thinking") {
      items.push(
        <Rect key={key} x={cx - 5.5} y={cy - 27} width={11} height={21} rx={5.5} fill={eye} />,
      );
    } else if (state === "alert") {
      items.push(<Ellipse key={key} cx={cx} cy={cy} rx={11} ry={13} fill={eye} />);
    } else if (state === "done") {
      items.push(
        <Path
          key={key}
          d={`M${cx - 13} ${cy + 7} A13.5 13.5 0 0 1 ${cx + 13} ${cy + 7}`}
          fill="none"
          stroke={eye}
          strokeWidth={9}
          strokeLinecap="round"
        />,
      );
    } else if (state === "sleep") {
      items.push(<Rect key={key} x={cx - 13} y={cy - 3} width={26} height={6} rx={3} fill={eye} />);
    } else if (eyeStyle === "round") {
      items.push(<Ellipse key={key} cx={cx} cy={cy} rx={9} ry={11} fill={eye} />);
    } else if (eyeStyle === "calm") {
      items.push(<Rect key={key} x={cx - 6} y={cy - 9} width={12} height={18} rx={6} fill={eye} />);
    } else {
      items.push(
        <Rect key={key} x={cx - 6} y={cy - 16} width={12} height={32} rx={6} fill={eye} />,
      );
    }
  }
  return items;
}

/** 思考中的三点（对应设计包 `.lw-dots`）：在头顶依次起跳。 */
function ThinkingDots({ color, size }: { color: string; size: number }) {
  const reduced = useReducedMotion();
  const first = useRef(new Animated.Value(0)).current;
  const second = useRef(new Animated.Value(0)).current;
  const third = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) {
      first.setValue(0);
      second.setValue(0);
      third.setValue(0);
      return;
    }
    const make = (value: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(value, {
            toValue: 1,
            duration: 300,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(value, {
            toValue: 0,
            duration: 300,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.delay(600 - delay),
        ]),
      );
    const loops = [make(first, 0), make(second, 150), make(third, 300)];
    for (const loop of loops) loop.start();
    return () => {
      for (const loop of loops) loop.stop();
    };
  }, [reduced, first, second, third]);
  const dot = Math.min(6, Math.max(3, size * 0.13));
  const items: { value: Animated.Value; key: string }[] = [
    { value: first, key: "1" },
    { value: second, key: "2" },
    { value: third, key: "3" },
  ];
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: -Math.max(4, size * 0.11),
        left: 0,
        right: 0,
        flexDirection: "row",
        justifyContent: "center",
        gap: Math.max(2, dot * 0.7),
        alignItems: "flex-end",
      }}
    >
      {items.map((item, index) => (
        <Animated.View
          key={item.key}
          style={{
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            backgroundColor: color,
            marginBottom: index === 1 ? dot * 0.5 : 0,
            opacity: item.value.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] }),
            transform: [
              {
                translateY: item.value.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, -dot * 0.9],
                }),
              },
              { scale: item.value.interpolate({ inputRange: [0, 1], outputRange: [1, 1.25] }) },
            ],
          }}
        />
      ))}
    </View>
  );
}

export interface LingwuBotProps extends LingwuBotConfig {
  state?: LingwuBotState;
  /** 像素尺寸，最小建议 20；< 24 进 tiny 模式。 */
  size?: number;
  /** 无障碍标签；不传时用「名字」自动生成。 */
  label?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * 灵悟 BOT 形象。所有 Agent 头像统一走这里，保证列表与详情页永远一致。
 *
 * @example
 * <LingwuBot shape="leaf" color="#2e7d5b" accessory="spark" eyeStyle="round" state="idle" size={40} />
 */
export function LingwuBot({
  shape,
  color,
  accessory = "none",
  eyeStyle = "standard",
  state = "idle",
  size = 40,
  label,
  name,
  style,
}: LingwuBotProps) {
  const reduced = useReducedMotion();
  const [blink, setBlink] = useState(false);
  const pulse = useRef(new Animated.Value(0)).current;
  const def = getLingwuShape(shape);
  const tiny = size < 24;
  // 星芒：主动开启，或提醒 / 完成状态自动亮起（提醒与完成需要更强的视觉信号）。
  const showSpark = !tiny && (accessory === "spark" || state === "alert" || state === "done");
  const showBurst = !tiny && state === "done";

  // 呼吸 / 跳跃：idle·alert 轻微呼吸，done 跳一下，sleep·thinking 静止。
  useEffect(() => {
    const breathe = state === "idle" || state === "alert";
    const hop = state === "done";
    if (reduced || (!breathe && !hop)) {
      pulse.setValue(0);
      return;
    }
    pulse.setValue(0);
    if (hop) {
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 275,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 275,
          easing: Easing.in(Easing.ease),
          useNativeDriver: true,
        }),
      ]).start();
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 800,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 800,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [state, reduced, pulse]);

  // 眨眼：只在待命状态、约每 4.6s 眨一次，用 JS 切换而非动画，避免 SVG 组动画开销。
  useEffect(() => {
    if (reduced || state !== "idle") {
      setBlink(false);
      return;
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const interval = setInterval(() => {
      setBlink(true);
      timeout = setTimeout(() => setBlink(false), 150);
    }, 4600);
    return () => {
      clearInterval(interval);
      if (timeout) clearTimeout(timeout);
    };
  }, [state, reduced]);

  const transform =
    state === "done"
      ? [
          {
            translateY: pulse.interpolate({
              inputRange: [0, 1],
              outputRange: [0, -Math.max(2, size * 0.12)],
            }),
          },
        ]
      : state === "idle" || state === "alert"
        ? [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.045] }) }]
        : undefined;

  const eye = eyeColorFor(color);
  const ariaLabel = label ?? name;

  return (
    <Animated.View
      accessible={Boolean(ariaLabel)}
      accessibilityRole="image"
      accessibilityLabel={ariaLabel}
      accessibilityState={{ disabled: state === "sleep" }}
      style={[
        {
          width: size,
          height: size,
          opacity: state === "sleep" ? 0.72 : 1,
          transform,
        },
        style,
      ]}
    >
      <Svg width={size} height={size} viewBox="0 0 200 200">
        {def.body(color)}
        {showSpark && (
          <Path d={sparkPath(def.spark[0], def.spark[1], def.spark[2])} fill={LINGWU_SPARK_COLOR} />
        )}
        {showBurst && (
          <>
            <Path d={sparkPath(30, 46, 8)} fill={LINGWU_SPARK_COLOR} />
            <Path d={sparkPath(172, 84, 7)} fill={LINGWU_SPARK_COLOR} />
          </>
        )}
        <G
          transform={
            blink && state === "idle"
              ? `translate(0 ${def.eyeCy}) scale(1 0.16) translate(0 ${-def.eyeCy})`
              : undefined
          }
        >
          {eyesElements(def, state, eyeStyle, eye)}
        </G>
      </Svg>
      {state === "thinking" && <ThinkingDots color={color} size={size} />}
    </Animated.View>
  );
}
