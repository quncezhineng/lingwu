import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import {
  describeFinanceDatasetTool,
  listFinanceDatasetsTool,
  queryFinanceDatasetTool,
  queryFinanceRealtimeTool,
} from "../apps/server/src/engine/finance-dataset-tool.ts";

function mockFinance(t: TestContext, fetchImpl: typeof fetch) {
  const previousBase = process.env.FINANCEDB_API_BASE;
  const previousKey = process.env.FINANCEDB_API_KEY;
  process.env.FINANCEDB_API_BASE = `https://${t.name.split(" ")[0]}.example`;
  process.env.FINANCEDB_API_KEY = "test-key";
  t.mock.method(globalThis, "fetch", fetchImpl);
  t.after(() => {
    if (previousBase === undefined) delete process.env.FINANCEDB_API_BASE;
    else process.env.FINANCEDB_API_BASE = previousBase;
    if (previousKey === undefined) delete process.env.FINANCEDB_API_KEY;
    else process.env.FINANCEDB_API_KEY = previousKey;
  });
}

test("discovery exposes specialty categories and reaches tables beyond the first page", async (t) => {
  let calls = 0;
  const datasets = [
    ...Array.from({ length: 60 }, (_, index) => ({ id: `daily_${index}`, category: "股票数据" })),
    { id: "factor_list", title: "因子列表", category: "量化因子库", mode: "snapshot" },
    { id: "factor_value", title: "因子数据", category: "量化因子库", code_field: "ts_code" },
  ];
  mockFinance(t, async () => {
    calls++;
    return Response.json({ datasets });
  });
  const list = listFinanceDatasetsTool().execute;
  assert.ok(list);
  const first = (await list({ limit: 60 })) as {
    total: number;
    next_offset: number;
    categories: { name: string; count: number }[];
  };
  assert.equal(first.total, 62);
  assert.equal(first.next_offset, 60);
  assert.deepEqual(first.categories, [
    { name: "股票数据", count: 60 },
    { name: "量化因子库", count: 2 },
  ]);
  const second = (await list({ limit: 60, offset: first.next_offset })) as {
    datasets: { id: string }[];
    next_offset: number | null;
  };
  assert.deepEqual(
    second.datasets.map(({ id }) => id),
    ["factor_list", "factor_value"],
  );
  assert.equal(second.next_offset, null);
  const filtered = (await list({ category: "量化因子库", query: "factor_value" })) as {
    total: number;
  };
  assert.equal(filtered.total, 1);
  assert.equal(calls, 1);
});

test("definition preserves units and the next rows request retains its cursor and filters", async (t) => {
  const seen: URL[] = [];
  const cursor = "opaque+cursor=/";
  const fields = [{ name: "vol", unit: "手", type: "float", description: "成交量" }];
  mockFinance(t, async (input) => {
    const url = new URL(String(input));
    seen.push(url);
    if (url.pathname === "/v1/datasets/daily") {
      return Response.json({ id: "daily", fields, key: ["ts_code", "trade_date"] });
    }
    if (url.searchParams.get("fields") === "content") {
      return Response.json({ rows: [{ content: "文".repeat(100_000) }], next_cursor: cursor });
    }
    return Response.json({
      fields: ["vol", "ts_code"],
      rows: [{ vol: "1234.0000", ts_code: "600000.SH" }],
      next_cursor: url.searchParams.has("cursor") ? null : cursor,
    });
  });
  const describe = describeFinanceDatasetTool().execute;
  const query = queryFinanceDatasetTool().execute;
  assert.ok(describe && query);
  const definition = (await describe({ dataset: "daily" })) as { fields: unknown; key: unknown };
  assert.deepEqual(definition.fields, fields);
  assert.deepEqual(definition.key, ["ts_code", "trade_date"]);

  const filters = {
    dataset: "daily",
    code: "600000.SH",
    start: "2026Q1",
    end: "2026-03-31",
    fields: "vol,ts_code",
    limit: 1,
  };
  const first = (await query(filters)) as { next_cursor: string };
  assert.equal(first.next_cursor, cursor);
  const second = (await query({ ...filters, cursor: first.next_cursor })) as {
    rows: unknown;
    next_cursor: string | null;
  };
  assert.equal(second.next_cursor, null);
  assert.deepEqual(second.rows, [{ vol: "1234.0000", ts_code: "600000.SH" }]);
  assert.equal(seen[2]?.pathname, "/v1/datasets/daily/rows");
  assert.deepEqual(Object.fromEntries(seen[2]?.searchParams ?? []), {
    code: "600000.SH",
    start: "2026Q1",
    end: "2026-03-31",
    fields: "vol,ts_code",
    cursor,
    limit: "1",
    format: "json",
  });
  const oversized = await query({ dataset: "news", fields: "content" });
  assert.deepEqual(oversized, { source: "fallback", reason: "result_too_large" });
});

test("realtime tools report the open dataset and keep partial or stale data distinguishable", async (t) => {
  const seen: URL[] = [];
  const row = {
    ts_code: "CU2701.SHF",
    close: 85190,
    source: "platform",
    source_layer: "platform",
    source_time: null,
    collected_at: "2026-12-04T02:04:00Z",
    age_seconds: 260,
    stale: true,
  };
  mockFinance(t, async (input) => {
    const url = new URL(String(input));
    seen.push(url);
    if (url.pathname === "/v1/realtime") {
      return Response.json({
        datasets: [
          { id: "rt_fut_min", title: "期货实时分钟", fields: ["close"], frequency: "1MIN" },
        ],
        platform_refresh_seconds: 120,
      });
    }
    return Response.json({
      dataset_id: "rt_fut_min",
      status: "partial",
      rows: [row],
      missing_codes: ["AU2701.SHF"],
      platform_refresh_seconds: 120,
    });
  });
  const list = listFinanceDatasetsTool().execute;
  const query = queryFinanceRealtimeTool().execute;
  assert.ok(list && query);
  const result = (await list({ scope: "realtime", query: "期货" })) as {
    datasets: { id: string; frequency: string }[];
    platform_refresh_seconds: number;
  };
  assert.equal(result.datasets[0]?.id, "rt_fut_min");
  assert.equal(result.datasets[0]?.frequency, "1MIN");
  assert.equal(result.platform_refresh_seconds, 120);

  const quotes = await query({ dataset: "rt_fut_min", codes: ["cu2701.shf", "AU2701.SHF"] });
  assert.deepEqual(quotes, {
    source: "financedb",
    dataset: "rt_fut_min",
    status: "partial",
    count: 1,
    rows: [row],
    missing_codes: ["AU2701.SHF"],
    platform_refresh_seconds: 120,
  });
  assert.equal(seen[1]?.pathname, "/v1/realtime/rt_fut_min");
  assert.equal(seen[1]?.searchParams.get("codes"), "CU2701.SHF,AU2701.SHF");
});
