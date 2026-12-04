import assert from "node:assert/strict";
import test from "node:test";
import type { Store } from "../apps/server/src/db.ts";
import {
  listFinanceDatasetsTool,
  queryFinanceDatasetTool,
} from "../apps/server/src/engine/finance-dataset-tool.ts";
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
  // 收盘后结算宽限期（A 股 15:00 + 3h）结束前，期望日仍是上一交易日。
  assert.equal(expectedSessionDate("CN", new Date("2026-12-03T08:00:00.000Z")), "20261202");
  // 宽限期结束后（19:00 CST）才切到当日。
  assert.equal(expectedSessionDate("CN", new Date("2026-12-03T11:00:00.000Z")), "20261203");
  assert.equal(expectedSessionDate("CN", new Date("2026-12-05T02:00:00.000Z")), "20261204");
  // 场外基金净值允许再落后若干交易日（T+1/T+2）。
  assert.equal(expectedSessionDate("CN", new Date("2026-12-03T11:00:00.000Z"), 2), "20261201");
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
    // 权威库的新鲜度以服务端时钟为准，测试须注入固定时钟，否则会随真实日期漂移。
    now: () => NOW.getTime(),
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

/** 用临时环境变量和替身 fetch 跑一段逻辑，结束后还原，避免污染其它测试。 */
async function withFinanceEnv(
  env: { baseUrl: string; apiKey?: string },
  fetchImpl: typeof fetch,
  run: () => Promise<void>,
): Promise<void> {
  const originalBase = process.env.FINANCEDB_API_BASE;
  const originalKey = process.env.FINANCEDB_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.FINANCEDB_API_BASE = env.baseUrl;
  if (env.apiKey) process.env.FINANCEDB_API_KEY = env.apiKey;
  else delete process.env.FINANCEDB_API_KEY;
  globalThis.fetch = fetchImpl;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBase === undefined) delete process.env.FINANCEDB_API_BASE;
    else process.env.FINANCEDB_API_BASE = originalBase;
    if (originalKey === undefined) delete process.env.FINANCEDB_API_KEY;
    else process.env.FINANCEDB_API_KEY = originalKey;
  }
}

/** defineTool 的 execute 在类型上是可选且返回 unknown，测试里收窄成本地结果类型。 */
type DatasetListResult =
  | {
      source: "financedb";
      count: number;
      datasets: { id: string; code_field: string | null }[];
    }
  | { source: "fallback"; reason: string };

type DatasetQueryResult =
  | {
      source: "financedb";
      dataset: string;
      count: number;
      fields: string[];
      rows: Record<string, unknown>[];
    }
  | { source: "fallback"; reason: string };

const listTool = listFinanceDatasetsTool() as {
  execute: (args: { category?: string; query?: string }) => Promise<DatasetListResult>;
};
const queryTool = queryFinanceDatasetTool() as {
  execute: (args: {
    dataset: string;
    code?: string;
    fields?: string;
    limit?: number;
  }) => Promise<DatasetQueryResult>;
};

test("list_finance_datasets returns queryable datasets, filters, and caches the catalog", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return jsonResponse({
      datasets: [
        {
          id: "fut_daily",
          title: "期货日线",
          category: "期货",
          description: "国内期货主力合约日线行情",
          mode: "history",
          code_field: "ts_code",
          date_field: "trade_date",
          row_count: 100000,
          min_date: "20200101",
          max_date: "20261202",
          queryable: true,
        },
        { id: "spot_quote", title: "现货报价", category: "现货", queryable: false },
      ],
    });
  };
  await withFinanceEnv(
    { baseUrl: "http://catalog.example", apiKey: "test-key" },
    fetchImpl,
    async () => {
      const first = await listTool.execute({});
      assert.equal(first.source, "financedb");
      if (first.source !== "financedb") return;
      // 不可查询的快照表被过滤掉。
      assert.equal(first.count, 1);
      assert.equal(first.datasets[0]?.id, "fut_daily");
      assert.equal(first.datasets[0]?.code_field, "ts_code");
      // 第二次调用命中 12 小时缓存，不再打网络。
      await listTool.execute({});
      assert.equal(calls, 1);

      const byKeyword = await listTool.execute({ query: "期货" });
      assert.equal(byKeyword.source, "financedb");
      const byCategory = await listTool.execute({ category: "期货" });
      assert.equal(byCategory.source, "financedb");
      const miss = await listTool.execute({ query: "不存在的主题" });
      assert.equal(miss.source, "financedb");
      if (miss.source === "financedb") assert.equal(miss.count, 0);
    },
  );
});

test("query_finance_dataset reads rows by id and reports the column names", async () => {
  const seen: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    seen.push(String(input));
    return jsonResponse({
      rows: [{ ts_code: "CU2612", trade_date: "20261202", close: 70000 }],
      fields: ["ts_code", "trade_date", "close"],
    });
  };
  await withFinanceEnv(
    { baseUrl: "http://query.example", apiKey: "test-key" },
    fetchImpl,
    async () => {
      const result = await queryTool.execute({ dataset: "fut_daily", code: "CU2612", limit: 5 });
      assert.equal(result.source, "financedb");
      if (result.source !== "financedb") return;
      assert.equal(result.count, 1);
      assert.deepEqual(result.fields, ["ts_code", "trade_date", "close"]);
      assert.equal(result.rows[0]?.close, 70000);
      // 按 id 精确命中，code 透传到查询串。
      assert.ok(seen[0]?.startsWith("http://query.example/v1/datasets/fut_daily/rows?"));
      assert.ok(seen[0]?.includes("code=CU2612"));
    },
  );
});

test("both finance-dataset tools fall back without an API key and never hit the network", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return jsonResponse({});
  };
  await withFinanceEnv({ baseUrl: "http://nokey.example" }, fetchImpl, async () => {
    const list = await listTool.execute({});
    assert.equal(list.source, "fallback");
    if (list.source === "fallback") assert.equal(list.reason, "no_key");
    const query = await queryTool.execute({ dataset: "fut_daily" });
    assert.equal(query.source, "fallback");
    if (query.source === "fallback") assert.equal(query.reason, "no_key");
    assert.equal(calls, 0);
  });
});
