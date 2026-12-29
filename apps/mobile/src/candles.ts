/**
 * 详情页 K 线数据层。
 *
 * - POST /api/market/candles { symbol, period } → { symbol, period, bars, error? }；
 * - 周期：timeline 分时 / 5d 五日 / day 日K / week 周K / month 月K；
 * - 后端以 200 + 空柱 + error 表示「该周期暂无数据」（如分时/五日无分钟源），
 *   前端据此显示空态文案而不是整页错误；
 * - 数值全部来自数据源，缺失字段保持 undefined，绝不在前端合成行情。
 */
import { useEffect, useState } from "react";
import type { LingWuApi } from "./api";

export type CandlePeriod = "timeline" | "5d" | "day" | "week" | "month";

/** K 线切换周期的展示顺序。 */
export const CANDLE_PERIODS: ReadonlyArray<CandlePeriod> = [
  "timeline",
  "5d",
  "day",
  "week",
  "month",
];

export interface Candle {
  /** 交易日 YYYY-MM-DD（交易所本地时间）。 */
  date: string;
  /** 盘中分钟线的成交时刻 HH:mm；日线及以上省略。 */
  time?: string;
  open?: number;
  high?: number;
  low?: number;
  close: number;
  volume?: number;
}

export type CandlesAvailability =
  | { status: "loading" }
  | { status: "ready"; candles: Candle[] }
  | { status: "empty"; reason?: string }
  | { status: "unavailable"; reason?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** 只保留有合法收盘价的一根柱；开高低量缺失时保持 undefined。 */
function parseBar(value: unknown): Candle | undefined {
  if (!isRecord(value)) return undefined;
  const date = str(value.date);
  const close = num(value.close);
  if (!date || close === undefined) return undefined;
  const bar: Candle = { date, close };
  const time = str(value.time);
  if (time) bar.time = time;
  const open = num(value.open);
  const high = num(value.high);
  const low = num(value.low);
  const volume = num(value.volume);
  if (open !== undefined) bar.open = open;
  if (high !== undefined) bar.high = high;
  if (low !== undefined) bar.low = low;
  if (volume !== undefined) bar.volume = volume;
  return bar;
}

export function parseCandles(payload: unknown): { bars: Candle[]; error?: string } {
  if (!isRecord(payload)) return { bars: [] };
  const raw = Array.isArray(payload.bars) ? payload.bars : [];
  const bars = raw
    .map(parseBar)
    .filter((bar): bar is Candle => bar !== undefined)
    .sort((a, b) =>
      a.date === b.date ? (a.time ?? "").localeCompare(b.time ?? "") : a.date.localeCompare(b.date),
    );
  const error = str(payload.error);
  return error ? { bars, error } : { bars };
}

/** 单次 K 线请求；10s 客户端超时（后端单标的取数预算更短，这里留足余量）。 */
export async function fetchCandles(
  api: LingWuApi,
  symbol: string,
  period: CandlePeriod,
  timeoutMs = 10_000,
): Promise<{ bars: Candle[]; error?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const payload = await Promise.race([
      api.request<unknown>("/api/market/candles", { symbol, period }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    return parseCandles(payload);
  } catch (error) {
    // 网络/超时统一归为不可用，由调用方展示重试入口。
    throw error instanceof Error && error.message === "timeout" ? new Error("timeout") : error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 简单移动平均；样本不足时对应位置为 undefined，不提前给值。 */
export function movingAverage(values: number[], window: number): (number | undefined)[] {
  const result: (number | undefined)[] = new Array(values.length).fill(undefined);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= window) sum -= values[i - window];
    if (i >= window - 1) result[i] = sum / window;
  }
  return result;
}

/**
 * 按需拉取单个周期的 K 线：切周期才请求，请求中显示 loading；
 * 返回的 availability 区分「有数据 / 该周期无数据 / 请求失败」三态。
 */
export function useCandles(api: LingWuApi, symbol: string, period: CandlePeriod, enabled = true) {
  const [state, setState] = useState<CandlesAvailability>({ status: "loading" });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled || !symbol) return;
    let active = true;
    setState({ status: "loading" });
    void fetchCandles(api, symbol, period)
      .then(({ bars, error }) => {
        if (!active) return;
        if (bars.length === 0) setState({ status: "empty", reason: error });
        else setState({ status: "ready", candles: bars });
      })
      .catch(() => {
        if (active) setState({ status: "unavailable", reason: "network" });
      });
    return () => {
      active = false;
    };
  }, [api, symbol, period, version, enabled]);

  const retry = () => setVersion((value) => value + 1);
  return { state, retry };
}
