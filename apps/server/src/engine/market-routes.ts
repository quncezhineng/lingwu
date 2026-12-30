import { Hono } from "hono";
import { z } from "zod";
import { MarketDataError } from "../../../../packages/integrations/src/market-data.ts";
import type { AgentService } from "./service.ts";

type Env = { Variables: { owner: string } };

const batchSchema = z.object({
  symbols: z.array(z.string().trim().min(1).max(24)).min(1).max(50),
});

/** 详情页 K 线周期：分时 / 五日 / 日K / 周K / 月K。 */
const candleSchema = z.object({
  symbol: z.string().trim().min(1).max(24),
  period: z.enum(["timeline", "5d", "day", "week", "month"]),
});

/** Market data helpers, mounted at `/api/market`. */
export function marketRoutes(service: AgentService): Hono<Env> {
  const app = new Hono<Env>();
  /** Batch quotes: deduplicated, request order preserved, per-symbol errors, overall 10s budget. */
  app.post("/quotes", async (c) => {
    const { symbols } = batchSchema.parse(await c.req.json());
    const quotes = await service.market.getBatchQuotes(symbols, { timeoutMs: 10_000 });
    return c.json({ quotes, generated_at: new Date().toISOString() });
  });
  /**
   * 单标的 K 线：按周期返回 OHLCV 柱。
   * 取数失败（含分时/五日无分钟源、上游超时）时明确回 200 + 空柱 + error 码，
   * 由前端展示「该周期暂无数据」而不是整页报错——与 /quotes 的逐项 error 同风格。
   */
  app.post("/candles", async (c) => {
    const { symbol, period } = candleSchema.parse(await c.req.json());
    try {
      const bars = await service.market.getCandles(symbol, period);
      return c.json({ symbol, period, bars, generated_at: new Date().toISOString() });
    } catch (error) {
      const kind = error instanceof MarketDataError ? error.kind : "provider_error";
      return c.json({
        symbol,
        period,
        bars: [],
        error: kind,
        generated_at: new Date().toISOString(),
      });
    }
  });
  return app;
}
