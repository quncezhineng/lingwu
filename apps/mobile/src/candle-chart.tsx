/**
 * 详情页 K 线图（蜡烛 + 均线 + 成交量 + 十字光标）。
 *
 * 设计约束：
 * - 纯展示层，所有数值来自 `Candle[]`（即后端返回的真实 OHLCV），缺字段就退回收盘价，
 *   绝不在前端合成行情；
 * - 中国惯例红涨绿跌：阳线（收 >= 开）用 `colors.marketUp`，阴线用 `colors.marketDown`；
 * - 分时（timeline）用收盘折线，其余周期用蜡烛；日/周/月显示 MA5/10/20；
 * - 长按/拖动图表出现十字光标，信息条随之显示该根柱的开高低收与涨跌幅。
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, View } from "react-native";
import Svg, { G, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { Text } from "./app-text";
import { CANDLE_PERIODS, type Candle, type CandlePeriod, movingAverage } from "./candles";
import { useTranslation } from "./i18n";
import type { TranslationKey } from "./i18n/locales/en";
import { directionOf, formatPercent } from "./market-format";
import { formatVolume } from "./quotes";
import { colors, marketDirectionColor, radius, space } from "./ui";

/** 图表形态：line = 分时折线；candle = 蜡烛（无 OHLC 时自动退化为折线）。 */
export type CandleMode = "line" | "candle";

/** 周期 → 本地化文案键。 */
const PERIOD_KEYS: Record<CandlePeriod, TranslationKey> = {
  timeline: "research.candlePeriodTimeline",
  "5d": "research.candlePeriod5d",
  day: "research.candlePeriodDay",
  week: "research.candlePeriodWeek",
  month: "research.candlePeriodMonth",
};

/** 均线配置：窗口 + 线色（黄/蓝/紫三色，统一取自设计令牌）。 */
function maConfig() {
  return [
    { window: 5, color: colors.ma5 },
    { window: 10, color: colors.ma10 },
    { window: 20, color: colors.ma20 },
  ];
}

/** 周期切换分段控件（分时 / 五日 / 日K / 周K / 月K）。 */
export function CandlePeriodBar({
  period,
  onChange,
}: {
  period: CandlePeriod;
  onChange: (period: CandlePeriod) => void;
}) {
  const { t } = useTranslation();
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: space.hairline,
        padding: space.hairline,
        borderRadius: radius.default,
        backgroundColor: colors.surfaceSoft,
        alignSelf: "flex-start",
      }}
    >
      {CANDLE_PERIODS.map((id) => {
        const selected = id === period;
        return (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(id)}
            style={{
              paddingHorizontal: space.tight,
              minHeight: 28,
              justifyContent: "center",
              borderRadius: radius.small,
              borderWidth: 1,
              borderColor: selected ? colors.line : "transparent",
              backgroundColor: selected ? colors.paper : "transparent",
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: selected ? "600" : "500",
                color: selected ? colors.primaryStrong : colors.muted,
              }}
            >
              {t(PERIOD_KEYS[id])}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

interface GeometryBar {
  key: string;
  x: number;
  color: string;
  yHigh: number;
  yLow: number;
  bodyY: number;
  bodyH: number;
  bodyW: number;
  volH: number;
}

interface Geometry {
  n: number;
  leftPad: number;
  plotW: number;
  axisW: number;
  priceH: number;
  volTop: number;
  volH: number;
  yOf: (value: number) => number;
  xOf: (index: number) => number;
  bars: GeometryBar[];
  maLines: Array<{ window: number; color: string; d: string; last?: number }>;
  closePath?: string;
  gridLines: Array<{ y: number; label: string }>;
  /** 底部时间刻度：最多四档，首尾贴边、中间居中。 */
  xTicks: Array<{ x: number; label: string; anchor: "start" | "middle" | "end" }>;
  useCandle: boolean;
}

function axisLabel(value: number, precision: number) {
  return value.toFixed(Math.min(precision, 2));
}

/**
 * 把 K 线柱折算成画布坐标：价格区在上、成交量区在下，右侧留出价格轴。
 * 返回 undefined 表示「没有可绘制的内容」（空数据或宽度未测量），由调用方展示空态。
 */
function buildGeometry(options: {
  candles: Candle[];
  width: number;
  height: number;
  mode: CandleMode;
  showMA: boolean;
  precision: number;
}): Geometry | undefined {
  const { candles, width, height, mode, showMA, precision } = options;
  const n = candles.length;
  if (n === 0 || width <= 0 || height <= 0) return undefined;

  const axisW = 46;
  const leftPad = 4;
  const rightPad = 2;
  const plotW = Math.max(1, width - axisW - leftPad - rightPad);
  const gap = 18;
  const priceH = Math.max(40, Math.round((height - gap) * 0.74));
  const volTop = priceH + gap;
  const volH = Math.max(0, height - volTop);
  const cw = plotW / n;

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const candle of candles) {
    max = Math.max(max, candle.high ?? candle.close);
    min = Math.min(min, candle.low ?? candle.close);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
    const mid = Number.isFinite(max) ? max : 0;
    min = mid - 1;
    max = mid + 1;
  }
  const pad = (max - min) * 0.06;
  const scaleMin = min - pad;
  const scaleMax = max + pad;
  const span = scaleMax - scaleMin || 1;
  const yOf = (value: number) => (1 - (value - scaleMin) / span) * priceH;
  const xOf = (index: number) => leftPad + index * cw + cw / 2;

  const volMax = candles.reduce((acc, candle) => Math.max(acc, candle.volume ?? 0), 0);

  // 半数以上柱子带 OHLC 时才画蜡烛，否则退化为收盘折线（缺数据不造蜡烛）。
  const ohlcCount = candles.filter(
    (candle) => candle.open !== undefined && candle.high !== undefined && candle.low !== undefined,
  ).length;
  const useCandle = mode === "candle" && ohlcCount >= Math.max(2, Math.ceil(n * 0.5));

  const bars: GeometryBar[] = candles.map((candle, index) => {
    const open = candle.open ?? candle.close;
    const close = candle.close;
    const high = candle.high ?? Math.max(open, close);
    const low = candle.low ?? Math.min(open, close);
    const up = close >= open;
    return {
      key: candle.time ? `${candle.date} ${candle.time}` : candle.date,
      x: xOf(index),
      color: up ? colors.marketUp : colors.marketDown,
      yHigh: yOf(high),
      yLow: yOf(low),
      bodyY: Math.min(yOf(open), yOf(close)),
      bodyH: Math.max(1, Math.abs(yOf(close) - yOf(open))),
      bodyW: Math.max(1, Math.min(cw * 0.66, 14)),
      volH: volMax > 0 ? ((candle.volume ?? 0) / volMax) * volH : 0,
    };
  });

  const maLines: Geometry["maLines"] = [];
  if (showMA && useCandle) {
    const closes = candles.map((candle) => candle.close);
    for (const config of maConfig()) {
      const average = movingAverage(closes, config.window);
      let d = "";
      let started = false;
      let last: number | undefined;
      let points = 0;
      average.forEach((value, index) => {
        if (value === undefined) return;
        d += `${started ? "L" : "M"}${xOf(index).toFixed(1)} ${yOf(value).toFixed(1)} `;
        started = true;
        last = value;
        points += 1;
      });
      if (points >= 2)
        maLines.push({ window: config.window, color: config.color, d: d.trim(), last });
    }
  }

  const closePath = useCandle
    ? undefined
    : candles
        .map(
          (candle, index) =>
            `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)} ${yOf(candle.close).toFixed(1)}`,
        )
        .join(" ");

  const gridLines = [scaleMax, (scaleMax + scaleMin) / 2, scaleMin].map((value) => ({
    y: yOf(value),
    label: axisLabel(value, precision),
  }));

  // 时间刻度取首尾与两个三等分点，去掉重复下标（柱子很少时会重合）。
  const tickIndexes = Array.from(
    new Set([0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1]),
  );
  const xTicks: Geometry["xTicks"] = tickIndexes.map((index) => ({
    x: index === 0 ? leftPad : index === n - 1 ? leftPad + plotW : xOf(index),
    anchor: index === 0 ? "start" : index === n - 1 ? "end" : "middle",
    label: candles[index].time ?? candles[index].date,
  }));

  return {
    n,
    leftPad,
    plotW,
    axisW,
    priceH,
    volTop,
    volH,
    yOf,
    xOf,
    bars,
    maLines,
    closePath,
    gridLines,
    xTicks,
    useCandle,
  };
}

/**
 * K 线图主体：蜡烛/折线 + 均线 + 成交量 + 十字光标信息条。
 *
 * 交互：在图上按下或拖动即出现十字光标（选中最近的柱子），松手隐藏；
 * 无操作时默认展示最新一根，信息条与参考行情终端一致（日期 开 收 高 低 幅 量）。
 */
export function CandleChart({
  candles,
  mode,
  showMA,
  precision,
  width,
  height = 236,
}: {
  candles: Candle[];
  mode: CandleMode;
  showMA: boolean;
  precision: number;
  width: number;
  height?: number;
}) {
  const { t, locale } = useTranslation();
  const [active, setActive] = useState<number | undefined>(undefined);

  // 切周期换数据后重新开始，避免旧的选中下标越界。
  useEffect(() => {
    setActive(undefined);
  }, [candles]);

  const geometry = useMemo(
    () => buildGeometry({ candles, width, height, mode, showMA, precision }),
    [candles, width, height, mode, showMA, precision],
  );
  const geometryRef = useRef(geometry);
  geometryRef.current = geometry;

  const indexAtX = (x: number) => {
    const geom = geometryRef.current;
    if (!geom || geom.n === 0) return undefined;
    const raw = Math.floor((x - geom.leftPad) / (geom.plotW / geom.n));
    return Math.max(0, Math.min(geom.n - 1, raw));
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (event) => setActive(indexAtX(event.nativeEvent.locationX)),
      onPanResponderMove: (event) => setActive(indexAtX(event.nativeEvent.locationX)),
      onPanResponderRelease: () => setActive(undefined),
      onPanResponderTerminate: () => setActive(undefined),
    }),
  ).current;

  if (!geometry) {
    return (
      <View style={{ width, height, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontSize: 12, color: colors.muted }}>{t("research.candleEmpty")}</Text>
      </View>
    );
  }

  const activeIndex = Math.min(candles.length - 1, active ?? candles.length - 1);
  const shown = candles[activeIndex];
  const previous = activeIndex > 0 ? candles[activeIndex - 1] : undefined;
  const changePercent =
    previous && previous.close !== 0
      ? ((shown.close - previous.close) / previous.close) * 100
      : undefined;
  const barDirection = directionOf(shown.close - (shown.open ?? shown.close));
  const changeDirection = changePercent === undefined ? "flat" : directionOf(changePercent);

  const formatPriceValue = (value: number | undefined) =>
    value === undefined ? "—" : value.toFixed(precision);
  const shownDate = shown.time ? `${shown.date} ${shown.time}` : shown.date;

  const fields: Array<{ label: string; value: string; color?: string }> = [
    {
      label: t("research.candleOpen"),
      value: formatPriceValue(shown.open),
      color: marketDirectionColor(barDirection),
    },
    {
      label: t("research.candleClose"),
      value: formatPriceValue(shown.close),
      color: marketDirectionColor(barDirection),
    },
    { label: t("research.candleHigh"), value: formatPriceValue(shown.high) },
    { label: t("research.candleLow"), value: formatPriceValue(shown.low) },
    {
      label: t("research.candleChangePercent"),
      value: changePercent === undefined ? "—" : formatPercent(changePercent),
      color: marketDirectionColor(changeDirection),
    },
    {
      label: t("research.candleVolume"),
      value: formatVolume(shown.volume, locale) ?? "—",
    },
  ];

  return (
    <View style={{ gap: space.xs }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "baseline",
          columnGap: space.sm,
          rowGap: space.hairline,
        }}
      >
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.text }}>{shownDate}</Text>
        {fields.map((field) => (
          <View key={field.label} style={{ flexDirection: "row", gap: space.xxs }}>
            <Text style={{ fontSize: 11, color: colors.muted }}>{field.label}</Text>
            <Text style={{ fontSize: 11, fontWeight: "600", color: field.color ?? colors.text }}>
              {field.value}
            </Text>
          </View>
        ))}
      </View>

      {geometry.maLines.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space.sm }}>
          {geometry.maLines.map((line) => (
            <Text key={line.window} style={{ fontSize: 10, color: line.color }}>
              {`MA${line.window} ${line.last === undefined ? "—" : line.last.toFixed(precision)}`}
            </Text>
          ))}
        </View>
      )}

      <View
        {...panResponder.panHandlers}
        style={{ width, height }}
        accessibilityRole="image"
        accessibilityLabel={t("research.candleHint")}
      >
        <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
          {geometry.gridLines.map((grid) => (
            <Fragment key={`grid-${grid.label}-${grid.y}`}>
              <Line
                x1={geometry.leftPad}
                x2={geometry.leftPad + geometry.plotW}
                y1={grid.y}
                y2={grid.y}
                stroke={colors.lineSoft}
                strokeWidth={1}
              />
              <SvgText
                x={geometry.leftPad + geometry.plotW + 4}
                y={grid.y + 3}
                fontSize={10}
                fill={colors.faint}
              >
                {grid.label}
              </SvgText>
            </Fragment>
          ))}

          {geometry.xTicks.map((tick) => (
            <SvgText
              key={`tick-${tick.x}`}
              x={tick.x}
              y={geometry.volTop - 6}
              fontSize={9}
              fill={colors.faint}
              textAnchor={tick.anchor}
            >
              {tick.label}
            </SvgText>
          ))}

          {geometry.volH > 0 && (
            <Line
              x1={geometry.leftPad}
              x2={geometry.leftPad + geometry.plotW}
              y1={geometry.volTop}
              y2={geometry.volTop}
              stroke={colors.lineSoft}
              strokeWidth={1}
            />
          )}

          {geometry.useCandle
            ? geometry.bars.map((bar) => (
                <G key={`bar-${bar.key}`}>
                  <Line
                    x1={bar.x}
                    x2={bar.x}
                    y1={bar.yHigh}
                    y2={bar.yLow}
                    stroke={bar.color}
                    strokeWidth={1}
                  />
                  <Rect
                    x={bar.x - bar.bodyW / 2}
                    y={bar.bodyY}
                    width={bar.bodyW}
                    height={bar.bodyH}
                    fill={bar.color}
                  />
                </G>
              ))
            : geometry.closePath && (
                <Path
                  d={geometry.closePath}
                  fill="none"
                  stroke={colors.primary}
                  strokeWidth={1.2}
                />
              )}

          {geometry.bars.map((bar) =>
            bar.volH > 0 ? (
              <Rect
                key={`vol-${bar.key}`}
                x={bar.x - bar.bodyW / 2}
                y={geometry.volTop + geometry.volH - bar.volH}
                width={bar.bodyW}
                height={bar.volH}
                fill={bar.color}
                opacity={0.55}
              />
            ) : null,
          )}

          {geometry.maLines.map((line) => (
            <Path
              key={`ma-${line.window}`}
              d={line.d}
              fill="none"
              stroke={line.color}
              strokeWidth={1}
            />
          ))}

          {active !== undefined && geometry.bars[activeIndex] && (
            <G>
              <Line
                x1={geometry.bars[activeIndex].x}
                x2={geometry.bars[activeIndex].x}
                y1={0}
                y2={geometry.priceH + (height - geometry.priceH)}
                stroke={colors.muted}
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              <Line
                x1={geometry.leftPad}
                x2={geometry.leftPad + geometry.plotW}
                y1={geometry.yOf(shown.close)}
                y2={geometry.yOf(shown.close)}
                stroke={colors.muted}
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              <Rect
                x={geometry.leftPad + geometry.plotW + 1}
                y={geometry.yOf(shown.close) - 8}
                width={geometry.axisW - 3}
                height={16}
                rx={2}
                fill={colors.text}
              />
              <SvgText
                x={geometry.leftPad + geometry.plotW + 5}
                y={geometry.yOf(shown.close) + 3}
                fontSize={10}
                fill={colors.paper}
              >
                {shown.close.toFixed(precision)}
              </SvgText>
            </G>
          )}
        </Svg>
      </View>

      <Text style={{ fontSize: 10, color: colors.faint }}>{t("research.candleHint")}</Text>
    </View>
  );
}
