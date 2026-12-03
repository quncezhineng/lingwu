import assert from "node:assert/strict";
import test from "node:test";
import { FinanceDbClient } from "../packages/integrations/src/finance-db.ts";
import {
  MarketDataError,
  type MarketDataProvider,
  MarketDataService,
  mergeSymbolMatches,
} from "../packages/integrations/src/market-data.ts";
import { type CatalogSource, SymbolCatalog } from "../packages/integrations/src/symbol-catalog.ts";

const NOW = new Date("2026-12-03T05:00:00.000Z");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** 假的名录源：按数据集返回预置行，模拟权威库基础信息表。 */
function fakeSource(datasets: Record<string, Record<string, unknown>[]>): CatalogSource {
  return {
    list: async (dataset) => ({ ok: true, rows: datasets[dataset] ?? [], complete: true }),
  };
}

const DATASETS: Record<string, Record<string, unknown>[]> = {
  stock_basic: [
    { ts_code: "600519.SH", name: "贵州茅台", cnspell: "GZMT", exchange: "SSE", list_status: "L" },
    { ts_code: "000001.SZ", name: "平安银行", cnspell: "PAYH", list_status: "D" },
  ],
  hk_basic: [{ ts_code: "00700.HK", name: "腾讯控股", cn_spell: "TXKG", list_status: "L" }],
  us_basic: [
    { ts_code: "AAPL", name: "Apple Inc.", classify: "EQ", list_status: "L", exchange: "NASDAQ" },
    { ts_code: "BAC.PF", name: "Bank of America Pfd", classify: "PF", list_status: "L" },
  ],
  etf_basic: [{ ts_code: "510300.SH", csname: "沪深300ETF", exchange: "SH" }],
  us_etf_basic: [
    {
      ts_code: "SPY",
      name: "SPDR S&P 500 ETF",
      exchange: "NYSEARCA",
      type: "ETF",
      list_status: "L",
    },
  ],
  fund_basic: [
    { ts_code: "510300.SH", name: "沪深300ETF联接", market: "E", status: "L" },
    { ts_code: "005827.OF", name: "易方达蓝筹精选", market: "O", status: "L" },
  ],
};

/** 轮询等待懒加载完成，避免依赖固定的定时器时长。 */
async function searchWhenReady(
  catalog: SymbolCatalog,
  query: string,
  limit = 10,
): Promise<ReturnType<SymbolCatalog["search"]>> {
  for (let i = 0; i < 100; i += 1) {
    const hits = catalog.search(query, limit);
    if (hits.length > 0) return hits;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return catalog.search(query, limit);
}

const yahooProvider = (
  matches: { symbol: string; name: string; market: "US" | "CN" | "HK" }[],
): MarketDataProvider => ({
  id: "yahoo",
  supports: () => true,
  getQuote: async () => {
    throw new MarketDataError("not_found", "unused");
  },
  searchSymbols: async (query) =>
    matches.filter((match) => match.symbol.toLowerCase().includes(query.toLowerCase())),
  getIndexData: async () => [],
});

test("list() pages a snapshot dataset through next_cursor", async () => {
  const urls: string[] = [];
  let call = 0;
  const fetchImpl: typeof fetch = async (input) => {
    urls.push(String(input));
    call += 1;
    if (call === 1) return jsonResponse({ rows: [{ ts_code: "A" }], next_cursor: "c1" });
    if (call === 2) return jsonResponse({ rows: [{ ts_code: "B" }], next_cursor: "c2" });
    return jsonResponse({ rows: [{ ts_code: "C" }] });
  };
  const client = new FinanceDbClient({
    baseUrl: "http://finance.example",
    apiKey: "test-key",
    fetch: fetchImpl,
    now: () => NOW,
  });
  const result = await client.list("stock_basic", { fields: "ts_code", pageSize: 1000 });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.rows.map((row) => row.ts_code),
      ["A", "B", "C"],
    );
  }
  assert.equal(urls.length, 3);
  assert.ok(urls[0]?.includes("limit=1000"));
  assert.ok(urls[0]?.includes("fields=ts_code"));
  assert.equal(urls[0]?.includes("cursor="), false);
  assert.ok(urls[1]?.includes("cursor=c1"));
  assert.ok(urls[2]?.includes("cursor=c2"));
});

test("list() without a key never calls the network", async () => {
  let calls = 0;
  const client = new FinanceDbClient({
    baseUrl: "http://finance.example",
    fetch: async () => {
      calls += 1;
      return jsonResponse({ rows: [] });
    },
    now: () => NOW,
  });
  const result = await client.list("stock_basic");
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "no_key");
  assert.equal(calls, 0);
});

test("the catalog maps every dataset and searches codes, names and pinyin", async () => {
  const catalog = new SymbolCatalog({ source: fakeSource(DATASETS), now: () => 0 });

  const maotai = await searchWhenReady(catalog, "600519");
  assert.equal(maotai[0]?.symbol, "600519.SS");
  assert.equal(maotai[0]?.market, "CN");

  assert.equal((await searchWhenReady(catalog, "茅台"))[0]?.symbol, "600519.SS");
  assert.equal((await searchWhenReady(catalog, "gzmt"))[0]?.symbol, "600519.SS");

  assert.equal((await searchWhenReady(catalog, "0700"))[0]?.symbol, "0700.HK");
  assert.equal((await searchWhenReady(catalog, "腾讯"))[0]?.symbol, "0700.HK");

  const apple = await searchWhenReady(catalog, "aapl");
  assert.equal(apple[0]?.symbol, "AAPL");
  assert.equal(apple[0]?.exchange, "NASDAQ");
  assert.equal(apple[0]?.type, undefined);

  const spy = await searchWhenReady(catalog, "spy");
  assert.equal(spy[0]?.type, "ETF");

  const fund = await searchWhenReady(catalog, "005827");
  assert.equal(fund[0]?.symbol, "005827.OF");
  assert.equal(fund[0]?.type, "FUND");
});

test("the catalog filters delisted symbols and preferred shares, and keeps ETF over fund", async () => {
  const catalog = new SymbolCatalog({ source: fakeSource(DATASETS), now: () => 0 });
  // 预热以便对内层索引做断言。
  await searchWhenReady(catalog, "600519");

  assert.deepEqual(catalog.search("000001", 10), []); // 退市（list_status=D）
  assert.deepEqual(catalog.search("bac", 10), []); // 优先股（classify=PF）

  const etf = catalog.search("510300", 10);
  assert.equal(etf[0]?.type, "ETF"); // ETF 优先于同名场外基金
});

test("mergeSymbolMatches keeps the primary order and dedupes on code + market", () => {
  const primary = [
    { symbol: "AAPL", name: "Apple", market: "US" as const },
    { symbol: "600519.SS", name: "贵州茅台", market: "CN" as const },
  ];
  const secondary = [
    { symbol: "aapl", name: "Apple (dup)", market: "US" as const },
    { symbol: "0700.HK", name: "腾讯控股", market: "HK" as const },
  ];
  assert.deepEqual(
    mergeSymbolMatches(primary, secondary, 10).map((match) => match.symbol),
    ["AAPL", "600519.SS", "0700.HK"],
  );
  assert.deepEqual(
    mergeSymbolMatches(primary, secondary, 2).map((match) => match.symbol),
    ["AAPL", "600519.SS"],
  );
});

test("searchSymbols merges the authoritative catalog ahead of Yahoo", async () => {
  const catalog = new SymbolCatalog({ source: fakeSource(DATASETS), now: () => 0 });
  await searchWhenReady(catalog, "600519"); // 预热名录
  const service = new MarketDataService({
    yahoo: yahooProvider([{ symbol: "TSLA", name: "Tesla", market: "US" }]),
    akshare: null,
    symbolCatalog: catalog,
    onError: () => undefined,
  });

  const merged = await service.searchSymbols("a", 10);
  const symbols = merged.map((match) => match.symbol);
  assert.ok(symbols.includes("AAPL"), "名录结果应出现");
  assert.ok(symbols.includes("TSLA"), "Yahoo 结果应补齐");
  assert.equal(new Set(symbols).size, symbols.length, "不应出现重复代码");

  const cn = await service.searchSymbols("贵州", 10);
  assert.deepEqual(
    cn.map((match) => match.symbol),
    ["600519.SS"],
  );
});

test("searchSymbols falls back to Yahoo when the catalog is unavailable", async () => {
  const service = new MarketDataService({
    yahoo: yahooProvider([{ symbol: "AAPL", name: "Apple", market: "US" }]),
    akshare: null,
    symbolCatalog: null,
    onError: () => undefined,
  });
  const matches = await service.searchSymbols("aapl", 10);
  assert.deepEqual(
    matches.map((match) => match.symbol),
    ["AAPL"],
  );
});

test("searchSymbols still rejects when Yahoo fails and the catalog is empty", async () => {
  const failing: MarketDataProvider = {
    id: "yahoo",
    supports: () => true,
    getQuote: async () => {
      throw new MarketDataError("not_found", "unused");
    },
    searchSymbols: async () => {
      throw new MarketDataError("network", "offline");
    },
    getIndexData: async () => [],
  };
  const service = new MarketDataService({
    yahoo: failing,
    akshare: null,
    symbolCatalog: null,
    onError: () => undefined,
  });
  await assert.rejects(
    () => service.searchSymbols("aapl"),
    (error: unknown) => error instanceof MarketDataError && error.kind === "network",
  );
});

test("searchSymbols returns catalog hits when Yahoo fails", async () => {
  const catalog = new SymbolCatalog({ source: fakeSource(DATASETS), now: () => 0 });
  await searchWhenReady(catalog, "600519");
  const failing: MarketDataProvider = {
    id: "yahoo",
    supports: () => true,
    getQuote: async () => {
      throw new MarketDataError("not_found", "unused");
    },
    searchSymbols: async () => {
      throw new MarketDataError("network", "offline");
    },
    getIndexData: async () => [],
  };
  const service = new MarketDataService({
    yahoo: failing,
    akshare: null,
    symbolCatalog: catalog,
    onError: () => undefined,
  });
  const matches = await service.searchSymbols("茅台", 10);
  assert.equal(matches[0]?.symbol, "600519.SS");
});
