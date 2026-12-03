import assert from "node:assert/strict";
import test from "node:test";
import type { Store } from "../apps/server/src/db.ts";
import { generateResearchReport } from "../apps/server/src/engine/research.ts";
import {
  expectedReportEnd,
  expectedSessionDate,
  FinanceDbClient,
  financeSymbol,
} from "../packages/integrations/src/finance-db.ts";
import {
  type MarketDataProvider,
  MarketDataService,
  type Quote,
} from "../packages/integrations/src/market-data.ts";

const NOW = new Date("2026-12-03T05:00:00.000Z");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function yahooQuote(symbol: string): Quote {
  return {
    symbol,
    market: "US",
    currency: "USD",
    price: 10,
    previousClose: 9,
    change: 1,
    changePercent: 11.11,
    asOf: "2026-12-02T00:00:00.000Z",
    source: "yahoo",
  };
}

test("session and filing dates follow the exchange close and the filing calendar", () => {
  assert.equal(expectedSessionDate("CN", NOW), "20261202");
  assert.equal(expectedSessionDate("CN", new Date("2026-12-03T08:00:00.000Z")), "20261203");
  assert.equal(expectedSessionDate("CN", new Date("2026-12-05T02:00:00.000Z")), "20261204");
  assert.equal(expectedReportEnd(NOW), "20260930");
});

test("symbols map onto the finance-database datasets", () => {
  assert.deepEqual(financeSymbol("600519.SS"), { code: "600519.SH", market: "CN", kind: "equity" });
  assert.equal(financeSymbol("510300.SS").kind, "etf");
  assert.equal(financeSymbol("000001.SS").kind, "index");
  assert.equal(financeSymbol("0700.HK").code, "00700.HK");
  assert.equal(financeSymbol("110022.OF").kind, "fund");
});

test("a custom base is used and a missing key never calls the network", async () => {
  const calls: { url: string; key: string | null }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), key: headers.get("X-API-Key") });
    return jsonResponse({
      rows: [
        {
          ts_code: "AAPL",
          trade_date: "20261202",
          close: "190.5",
          pre_close: "188",
          pct_change: "1.3",
          vol: "10",
        },
      ],
    });
  };
  const missing = new FinanceDbClient({
    baseUrl: "http://finance.example",
    fetch: fetchImpl,
    now: () => NOW,
  });
  const missed = await missing.latestQuote("AAPL");
  assert.equal(missed.ok, false);
  if (!missed.ok) assert.equal(missed.reason, "no_key");
  assert.equal(calls.length, 0);

  const client = new FinanceDbClient({
    baseUrl: "http://finance.example",
    apiKey: "test-key",
    fetch: fetchImpl,
    now: () => NOW,
  });
  const hit = await client.latestQuote("AAPL");
  assert.equal(hit.ok, true);
  if (hit.ok) {
    assert.equal(hit.quote.source, "financedb");
    assert.equal(hit.quote.price, 190.5);
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.key, "test-key");
  assert.ok(calls[0]?.url.startsWith("http://finance.example/v1/datasets/us_daily/rows?"));
  assert.equal(calls[0]?.url.includes("api.open.invstbot.com"), false);
});

test("empty, stale, and failed reads fall through to Yahoo", async () => {
  const cases: { status?: number; rows?: unknown[]; reason: string }[] = [
    { rows: [], reason: "empty" },
    { rows: [{ trade_date: "20261101", close: 1, pre_close: 1 }], reason: "stale" },
    { status: 401, reason: "unauthorized" },
    { status: 503, reason: "http" },
  ];
  for (const item of cases) {
    let yahooCalls = 0;
    const yahoo: MarketDataProvider = {
      id: "yahoo",
      supports: () => true,
      getQuote: async (symbol) => {
        yahooCalls += 1;
        return yahooQuote(symbol);
      },
      searchSymbols: async () => [],
      getIndexData: async () => [],
    };
    const fetchImpl: typeof fetch = async () =>
      jsonResponse(item.rows ? { rows: item.rows } : { error_code: "no" }, item.status ?? 200);
    const service = new MarketDataService({
      yahoo,
      akshare: null,
      onError: () => undefined,
      financeDb: new FinanceDbClient({
        baseUrl: "http://finance.example",
        apiKey: "test-key",
        fetch: fetchImpl,
        now: () => NOW,
      }),
    });
    const quote = await service.getQuote("AAPL");
    assert.equal(quote.source, "yahoo", item.reason);
    assert.equal(yahooCalls, 1, item.reason);
  }
});

test("a fresh finance-database quote or history does not call Yahoo", async () => {
  let quoteCalls = 0;
  let historyCalls = 0;
  const yahoo: MarketDataProvider = {
    id: "yahoo",
    supports: () => true,
    getQuote: async (symbol) => {
      quoteCalls += 1;
      return yahooQuote(symbol);
    },
    searchSymbols: async () => [],
    getIndexData: async () => [],
    getHistory: async () => {
      historyCalls += 1;
      return [{ date: "2026-12-02", close: 1 }];
    },
  };
  let financeCalls = 0;
  const fetchImpl: typeof fetch = async (input) => {
    financeCalls += 1;
    const url = String(input);
    if (url.includes("/us_daily/"))
      return jsonResponse({
        rows: [
          { trade_date: "20261202", close: "11", pre_close: "10" },
          { trade_date: "20261201", close: "10", pre_close: "9" },
        ],
      });
    return jsonResponse({ rows: [] });
  };
  const service = new MarketDataService({
    yahoo,
    akshare: null,
    onError: () => undefined,
    financeDb: new FinanceDbClient({
      baseUrl: "http://finance.example/v1",
      apiKey: "test-key",
      fetch: fetchImpl,
      now: () => NOW,
    }),
  });
  const quote = await service.getQuote("AAPL");
  assert.equal(quote.source, "financedb");
  assert.equal(quote.price, 11);
  assert.equal(quoteCalls, 0);
  const again = await service.getQuote("AAPL");
  assert.equal(again.source, "financedb");
  assert.equal(again.price, 11);
  const bars = await service.getHistory("AAPL", "1y");
  assert.equal(bars.at(-1)?.close, 11);
  assert.equal(historyCalls, 0);
  assert.equal(quoteCalls, 0);
  assert.equal(financeCalls, 2);
  await service.getQuote("AAPL");
  await service.getHistory("AAPL", "1y");
  assert.equal(financeCalls, 2);
});

test("research news uses a fresh announcement and skips web search", async () => {
  let searched = false;
  const yahoo: MarketDataProvider = {
    id: "yahoo",
    supports: () => true,
    getQuote: async (symbol) => ({ ...yahooQuote(symbol), symbol, name: "Apple" }),
    searchSymbols: async () => [],
    getIndexData: async () => [],
  };
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/anns_d/"))
      return jsonResponse({
        rows: [
          {
            ann_date: "20261202",
            title: "业绩说明",
            url: "https://example.com/ann",
            ts_code: "AAPL",
          },
        ],
      });
    return jsonResponse({ rows: [] });
  };
  const report = await generateResearchReport("owner", "AAPL", {
    db: { async put() {} } as unknown as Store,
    market: new MarketDataService({
      yahoo,
      akshare: null,
      onError: () => undefined,
      financeDb: null,
    }),
    financeDb: new FinanceDbClient({
      baseUrl: "http://finance.example",
      apiKey: "test-key",
      fetch: fetchImpl,
      now: () => NOW,
    }),
    search: {
      async search() {
        searched = true;
        throw new Error("search should not run");
      },
    },
    now: () => NOW,
  });
  assert.equal(searched, false);
  assert.equal(report.sections.news[0]?.title, "业绩说明");
  assert.equal(report.sections.news[0]?.url, "https://example.com/ann");
});
