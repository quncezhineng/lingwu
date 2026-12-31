/**
 * 灵悟 BOT 形象 —— 纯数据层（不依赖 React / React Native）。
 *
 * 拆成独立模块的原因：Agent 数据模型（`agent-space-model.ts`）与 Node 单元测试都要
 * 校验形象字段，但渲染组件 `lingwu-bot.tsx` 会引入 `react-native-svg`。把类型、
 * 调色板、形状元数据、校验函数放在这里，模型层就能保持零运行时依赖。
 *
 * 数据来源：设计包 `lingwu-bot-design/component/shapes.json`（15 形状 / 6 色 / 6 套团队搭配），
 * 这里只保留几何与文案 key；形体的矢量绘制放在 `lingwu-bot.tsx`。
 */
import type { TranslationKey } from "./i18n/locales/en";

/** BOT 状态：形状与颜色不变，只有眼睛与动效随状态变化。 */
export type LingwuBotState = "idle" | "thinking" | "alert" | "done" | "sleep";
/** 眼睛风格：标准眼 / 圆眼 / 收窄眼。 */
export type LingwuEyeStyle = "standard" | "round" | "calm";
/** 配件：是否带右上角星芒。 */
export type LingwuAccessory = "none" | "spark";

export const LINGWU_STATES: readonly LingwuBotState[] = [
  "idle",
  "thinking",
  "alert",
  "done",
  "sleep",
];
export const LINGWU_EYE_STYLES: readonly LingwuEyeStyle[] = ["standard", "round", "calm"];
export const LINGWU_ACCESSORIES: readonly LingwuAccessory[] = ["spark", "none"];

/** 星芒金：唯一的品牌点缀色，不随本体色变化。 */
export const LINGWU_SPARK_COLOR = "#e8b33d";

/** 形状的静态元数据（不含矢量路径）。 */
export interface LingwuShapeMeta {
  id: string;
  /** 形状名文案 key（`botShape.*`）。 */
  nameKey: TranslationKey;
  /** 形状用途提示文案 key（`botShapeHint.*`）。 */
  hintKey: TranslationKey;
  /** 左眼中心 x（画布 200）。 */
  eyeCx: number;
  /** 双眼中心 y（画布 200）。 */
  eyeCy: number;
  /** 双眼距中心的间距（画布 200）。 */
  eyeGap: number;
  /** 星芒中心与半径（[x, y, r]，画布 200）。 */
  spark: readonly [number, number, number];
}

/** 15 个形状的元数据，顺序即选择器里的排列顺序（团队 6 个在前，通用 9 个在后）。 */
export const LINGWU_SHAPE_META: readonly LingwuShapeMeta[] = [
  {
    id: "droplet",
    nameKey: "botShape.droplet",
    hintKey: "botShapeHint.droplet",
    eyeCx: 100,
    eyeCy: 112,
    eyeGap: 19,
    spark: [152, 30, 17],
  },
  {
    id: "page",
    nameKey: "botShape.page",
    hintKey: "botShapeHint.page",
    eyeCx: 100,
    eyeCy: 112,
    eyeGap: 19,
    spark: [164, 32, 13],
  },
  {
    id: "peak",
    nameKey: "botShape.peak",
    hintKey: "botShapeHint.peak",
    eyeCx: 100,
    eyeCy: 126,
    eyeGap: 17,
    spark: [160, 34, 12],
  },
  {
    id: "orbit",
    nameKey: "botShape.orbit",
    hintKey: "botShapeHint.orbit",
    eyeCx: 100,
    eyeCy: 102,
    eyeGap: 19,
    spark: [164, 32, 13],
  },
  {
    id: "shield",
    nameKey: "botShape.shield",
    hintKey: "botShapeHint.shield",
    eyeCx: 100,
    eyeCy: 96,
    eyeGap: 19,
    spark: [100, 140, 11],
  },
  {
    id: "cloud",
    nameKey: "botShape.cloud",
    hintKey: "botShapeHint.cloud",
    eyeCx: 100,
    eyeCy: 116,
    eyeGap: 19,
    spark: [164, 32, 13],
  },
  {
    id: "circle",
    nameKey: "botShape.circle",
    hintKey: "botShapeHint.circle",
    eyeCx: 100,
    eyeCy: 106,
    eyeGap: 19,
    spark: [158, 40, 13],
  },
  {
    id: "squircle",
    nameKey: "botShape.squircle",
    hintKey: "botShapeHint.squircle",
    eyeCx: 100,
    eyeCy: 106,
    eyeGap: 19,
    spark: [164, 32, 13],
  },
  {
    id: "capsule",
    nameKey: "botShape.capsule",
    hintKey: "botShapeHint.capsule",
    eyeCx: 100,
    eyeCy: 100,
    eyeGap: 19,
    spark: [166, 40, 12],
  },
  {
    id: "bead",
    nameKey: "botShape.bead",
    hintKey: "botShapeHint.bead",
    eyeCx: 100,
    eyeCy: 100,
    eyeGap: 19,
    spark: [166, 40, 12],
  },
  {
    id: "seal",
    nameKey: "botShape.seal",
    hintKey: "botShapeHint.seal",
    eyeCx: 100,
    eyeCy: 102,
    eyeGap: 19,
    spark: [164, 32, 13],
  },
  {
    id: "gem",
    nameKey: "botShape.gem",
    hintKey: "botShapeHint.gem",
    eyeCx: 100,
    eyeCy: 102,
    eyeGap: 18,
    spark: [164, 32, 13],
  },
  {
    id: "leaf",
    nameKey: "botShape.leaf",
    hintKey: "botShapeHint.leaf",
    eyeCx: 90,
    eyeCy: 114,
    eyeGap: 18,
    spark: [164, 32, 13],
  },
  {
    id: "blob",
    nameKey: "botShape.blob",
    hintKey: "botShapeHint.blob",
    eyeCx: 100,
    eyeCy: 108,
    eyeGap: 19,
    spark: [160, 38, 13],
  },
  {
    id: "arch",
    nameKey: "botShape.arch",
    hintKey: "botShapeHint.arch",
    eyeCx: 100,
    eyeCy: 118,
    eyeGap: 19,
    spark: [164, 32, 13],
  },
];

/** 全部合法形状 id，顺序与 `LINGWU_SHAPE_META` 一致。 */
export const LINGWU_SHAPE_IDS: readonly string[] = LINGWU_SHAPE_META.map((shape) => shape.id);

/** 6 色盘；第一项为品牌蓝默认值。 */
export const LINGWU_PALETTE: readonly { key: TranslationKey; hex: string }[] = [
  { key: "botColor.brand", hex: "#3a83f7" },
  { key: "botColor.teal", hex: "#0e7c86" },
  { key: "botColor.amber", hex: "#d98e2b" },
  { key: "botColor.vermilion", hex: "#d95336" },
  { key: "botColor.mist", hex: "#a9c6f5" },
  { key: "botColor.mint", hex: "#93dcc0" },
];

/** 团队固定搭配：选择时据此提示「和某个团队 Agent 撞车」（只提醒，不拦截）。 */
export const LINGWU_TEAM_COMBOS: readonly { agent: string; shape: string; color: string }[] = [
  { agent: "小悟", shape: "droplet", color: "#0e7c86" },
  { agent: "财报 Agent", shape: "page", color: "#d98e2b" },
  { agent: "行情 Agent", shape: "peak", color: "#d95336" },
  { agent: "宏观 Agent", shape: "orbit", color: "#4661b0" },
  { agent: "风险 Agent", shape: "shield", color: "#546e7a" },
  { agent: "记忆 Agent", shape: "cloud", color: "#7c5cbf" },
];

/** 形状 / 颜色 / 星芒 / 眼睛四要素，加上名字即一个完整的 Agent 形象。 */
export interface LingwuBotConfig {
  shape: string;
  color: string;
  accessory: LingwuAccessory;
  eyeStyle: LingwuEyeStyle;
  /** 展示名（不参与识别，仅用于无障碍与预览）。 */
  name?: string;
}

/** 默认形象：品牌蓝灵光水滴 + 星芒 + 标准眼。 */
export const DEFAULT_LINGWU_BOT: LingwuBotConfig = {
  shape: "droplet",
  color: "#3a83f7",
  accessory: "spark",
  eyeStyle: "standard",
};

export function getLingwuShapeMeta(id: string): LingwuShapeMeta {
  return LINGWU_SHAPE_META.find((shape) => shape.id === id) ?? LINGWU_SHAPE_META[0];
}

/** `#RRGGBB`：用于反序列化兜底与取色器输入校验。 */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isLingwuColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR.test(value.trim());
}

export function isLingwuShapeId(value: unknown): value is string {
  return typeof value === "string" && LINGWU_SHAPE_IDS.includes(value);
}

export function isLingwuAccessory(value: unknown): value is LingwuAccessory {
  return value === "none" || value === "spark";
}

export function isLingwuEyeStyle(value: unknown): value is LingwuEyeStyle {
  return value === "standard" || value === "round" || value === "calm";
}

/** 8 角星形路径（偶点半径 r，奇点 r*0.32，起点正上方）。 */
export function sparkPath(cx: number, cy: number, r: number): string {
  const points: string[] = [];
  for (let i = 0; i < 8; i++) {
    const angle = Math.PI / 2 + (i * Math.PI) / 4;
    const radius = i % 2 === 0 ? r : r * 0.32;
    points.push(
      `${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy - radius * Math.sin(angle)).toFixed(1)}`,
    );
  }
  return `M${points.join(" L")} Z`;
}

/** 白眼睛与本体色的 WCAG 对比度；低于 2.4 说明白眼睛会糊。 */
export function whiteContrast(color: string): number {
  const hex = color.replace("#", "");
  if (hex.length !== 6) return 21;
  const channel = (index: number) => {
    const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  return 1.05 / (luminance + 0.05);
}

/** 对比度不足时自动把白眼睛换成墨色（与设计包同口径）。 */
export function eyeColorFor(color: string): string {
  return whiteContrast(color) < 2.4 ? "#17202a" : "#fff";
}

/**
 * `#rrggbb` → HSV（`h` 0–360，`s` / `v` 0–100）。
 *
 * 自定义取色盘（饱和度 / 明度方块 + 色相条 + Hex 输入）不单独存状态，
 * 每次都从当前色值反推坐标，三个输入口共用唯一的真值来源（`LingwuBotConfig.color`）。
 */
export function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const value = hex.trim().replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return { h: 0, s: 0, v: 0 };
  const r = Number.parseInt(value.slice(0, 2), 16) / 255;
  const g = Number.parseInt(value.slice(2, 4), 16) / 255;
  const b = Number.parseInt(value.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta !== 0) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
  }
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : (delta / max) * 100, v: max * 100 };
}

/** HSV → `#rrggbb`（小写）；入参越界会被收敛到合法区间。 */
export function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.min(100, Math.max(0, s)) / 100;
  const val = Math.min(100, Math.max(0, v)) / 100;
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  const [r, g, b] =
    hue < 60
      ? [c, x, 0]
      : hue < 120
        ? [x, c, 0]
        : hue < 180
          ? [0, c, x]
          : hue < 240
            ? [0, x, c]
            : hue < 300
              ? [x, 0, c]
              : [c, 0, x];
  const channel = (value: number) =>
    Math.round((value + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/** 撞车检测：形状与颜色同时命中团队固定搭配时返回那个 Agent 名。 */
export function findLingwuConflict(shape: string, color: string): string | null {
  const hit = LINGWU_TEAM_COMBOS.find(
    (combo) => combo.shape === shape && combo.color === color.toLowerCase(),
  );
  return hit ? hit.agent : null;
}

/**
 * 反序列化兜底：任一字段非法就退回该字段的默认值（绝不整体丢弃），
 * 这样旧数据缺字段、或服务端传来脏值时，形象仍然能画出来。
 */
export function normalizeLingwuBot(
  value: unknown,
  fallback: LingwuBotConfig = DEFAULT_LINGWU_BOT,
): LingwuBotConfig {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    shape: isLingwuShapeId(source.shape) ? source.shape : fallback.shape,
    color: isLingwuColor(source.color) ? source.color.toLowerCase() : fallback.color,
    accessory: isLingwuAccessory(source.accessory) ? source.accessory : fallback.accessory,
    eyeStyle: isLingwuEyeStyle(source.eyeStyle) ? source.eyeStyle : fallback.eyeStyle,
  };
}
