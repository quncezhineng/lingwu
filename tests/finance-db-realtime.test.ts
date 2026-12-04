import assert from "node:assert/strict";
import test from "node:test";
import { FinanceDbClient } from "../packages/integrations/src/finance-db.ts";

const now = new Date("2026-12-03T02:30:00.000Z");
const config = {
  baseUrl: "https://finance.example/v1/",
  apiKey: "test-key",
  now: () => now,
};

function snapshot(code: string) {
  return {
    ts_code: code,
    close: "10.25",
    pre_close: "10",
    open: 10.1,
    high: 10.5,
    low: 10,
    vol: 100,
    amount: 1025,
    source: "tencent",
    source_layer: "internet",
    source_time: "2026-12-03T02:29:00Z",
    collected_at: "2026-12-03T02:29:30Z",
    age_seconds: 60,
    stale: false,
  };
}

test("live requests route concrete securities and split at the documented 20-code limit", async () => {
  const calls: { dataset: string; codes: string[] }[] = [];
  const client = new FinanceDbClient({
    ...config,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(new Headers(init?.headers).get("X-API-Key"), "test-key");
      assert.match(url.pathname, /^\/v1\/realtime\//);
      const dataset = url.pathname.split("/").at(-1) ?? "";
      const codes = url.searchParams.get("codes")?.split(",") ?? [];
      assert.deepEqual([...url.searchParams.keys()], ["codes"]);
      calls.push({ dataset, codes });
      return Response.json({
        dataset_id: dataset,
        status: "complete",
        rows: codes.map(snapshot),
        missing_codes: [],
        platform_refresh_seconds: 120,
      });
    },
  });
  const stocks = Array.from({ length: 21 }, (_, i) => `6001${String(i).padStart(2, "0")}.SS`);
  const quotes = await client.latestRealtimeQuotes([
    ...stocks,
    "600100.SH",
    "510300.SS",
    "000300.SS",
    "801053.SI",
    "0700.HK",
    "110101.SH",
    "AAPL",
    "110022.OF",
  ]);
  assert.equal(quotes.size, 26);
  assert.deepEqual(
    calls.filter((call) => call.dataset === "rt_k").map((call) => call.codes.length),
    [20, 1],
  );
  for (const [dataset, code] of [
    ["rt_etf_k", "510300.SH"],
    ["rt_idx_k", "000300.SH"],
    ["rt_sw_k", "801053.SI"],
    ["rt_hk_k", "00700.HK"],
    ["rt_cb_k", "110101.SH"],
  ]) {
    assert.deepEqual(calls.find((call) => call.dataset === dataset)?.codes, [code]);
  }
  const quote = quotes.get("0700.HK");
  assert.equal(quote?.currency, "HKD");
  assert.equal(quote?.asOf, "2026-12-03T02:29:00.000Z");
  assert.equal(quote?.changePercent, 2.5);
  assert.equal(quote?.dayOpen, 10.1);
  assert.equal(quote?.upstreamSource, "tencent");
  assert.equal(quote?.pricing, "realtime");
});

test("a partial snapshot keeps valid rows and drops old, future and unrequested quotes", async () => {
  const client = new FinanceDbClient({
    ...config,
    fetch: async () =>
      Response.json({
        dataset_id: "rt_k",
        status: "partial",
        rows: [
          { ...snapshot("600100.SH"), source_time: null },
          { ...snapshot("600101.SH"), stale: true },
          { ...snapshot("600102.SH"), source_time: "2026-12-03T02:00:00Z" },
          { ...snapshot("600103.SH"), source_time: "2026-12-03T02:31:00Z" },
          snapshot("600999.SH"),
        ],
        missing_codes: ["600104.SH"],
        platform_refresh_seconds: 120,
      }),
  });
  const quotes = await client.latestRealtimeQuotes([
    "600100.SS",
    "600101.SS",
    "600102.SS",
    "600103.SS",
    "600104.SS",
  ]);
  assert.deepEqual([...quotes.keys()], ["600100.SS"]);
  assert.equal(quotes.get("600100.SS")?.asOf, "2026-12-03T02:29:30.000Z");
});

test("HK financials keep available statements for semiannual issuers", async () => {
  const client = new FinanceDbClient({
    ...config,
    fetch: async (input) => {
      const url = new URL(String(input));
      assert.equal(url.searchParams.get("code"), "00700.HK");
      if (url.pathname.includes("hk_cashflow")) return Response.json({}, { status: 404 });
      return Response.json({ rows: [{ end_date: "20260630", ind_value: "100.25" }] });
    },
  });
  const result = await client.queryTopic("financials", "0700.HK");
  assert.equal(result.source, "financedb");
  if (result.source !== "financedb") return;
  assert.equal(result.asOf, "20260630");
  assert.deepEqual(
    result.datasets.map(({ dataset }) => dataset),
    ["hk_income", "hk_balancesheet", "hk_fina_indicator"],
  );
});
