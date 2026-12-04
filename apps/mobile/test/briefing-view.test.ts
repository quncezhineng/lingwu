import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentArtifact } from "../../../packages/domain/src/agent.ts";
import {
  briefingHeadlineIndices,
  briefingIndices,
  briefingInsightView,
  briefingLead,
  briefingRelationDetail,
  briefingRelationStats,
  briefingSuggestions,
  briefingWatchlistRows,
  briefingWatchlistStats,
  groupBriefingIndices,
  latestBriefingInsights,
} from "../src/briefing-view.ts";
import type { BriefingIndexGroup, BriefingSymbolUpdate, IndexQuote } from "../src/market.ts";

/** 构造一条指数报价，未显式给分组时由代码推断。 */
function index(symbol: string, changePercent: number, group?: BriefingIndexGroup): IndexQuote {
  return { symbol, name: symbol, value: 100, changePercent, ...(group ? { group } : {}) };
}

function update(
  code: string,
  changePercent: number,
  alert?: BriefingSymbolUpdate["alert"],
): BriefingSymbolUpdate {
  return { code, name: code, price: 1, changePercent, ...(alert ? { alert } : {}) };
}

function artifact(
  id: string,
  createdAt: string,
  data: Record<string, unknown> = {},
  summary = "",
): AgentArtifact {
  return {
    id,
    taskId: `task-${id}`,
    kind: "report",
    title: `Report ${id}`,
    summary,
    data,
    createdAt,
  };
}

test("briefing reading clues use the three newest artifacts", () => {
  const selected = latestBriefingInsights([
    artifact("old", "2026-10-24T08:00:00.000Z"),
    artifact("new", "2026-10-27T08:00:00.000Z"),
    artifact("middle", "2026-10-26T08:00:00.000Z"),
    artifact("latest", "2026-10-28T08:00:00.000Z"),
  ]);

  assert.deepEqual(
    selected.map((item) => item.id),
    ["latest", "new", "middle"],
  );
});

test("briefing lead skips blank summary entries and index blocks stay bounded", () => {
  assert.equal(briefingLead(["  ", "主要指数表现分化。"]), "主要指数表现分化。");
  assert.equal(briefingLead([" ", ""]), "");
  assert.deepEqual(
    briefingIndices([
      { name: "A", value: 1, changePercent: 0.1 },
      { name: "B", value: 2, changePercent: 0.2 },
      { name: "C", value: 3, changePercent: -0.3 },
      { name: "D", value: 4, changePercent: 0.4 },
    ]).map((item) => item.name),
    ["A", "B", "C"],
  );
});

test("briefing insight view reads real artifact fields and strips Markdown", () => {
  const view = briefingInsightView(
    artifact(
      "insight",
      "2026-10-28T08:00:00.000Z",
      { category: "财报理解", symbolName: "贵州茅台", code: "600519.SS" },
      "## 利润增长\n\n**还要看看现金有没有跟上。**",
    ),
  );

  assert.deepEqual(view, {
    title: "利润增长 还要看看现金有没有跟上。",
    category: "财报理解",
    symbolName: "贵州茅台",
    code: "600519.SS",
  });
});

test("briefing relation counts only rows backed by a real alert", () => {
  assert.deepEqual(
    briefingRelationStats([
      { code: "AAPL", name: "Apple", price: 1, changePercent: 2, alert: "news" },
      { code: "MSFT", name: "Microsoft", price: 1, changePercent: 0.4 },
      { code: "TSLA", name: "Tesla", price: 1, changePercent: -3, alert: "change_threshold" },
    ]),
    { total: 3, moved: 2 },
  );
});

test("headline indices keep A-shares visible and follow the fixed priority", () => {
  const rows = [
    index("^VIX", 9.9),
    index("^GSPC", 0.1),
    index("000001.SS", 0.2),
    index("^HSI", 0.3),
    index("000300.SS", 5),
    index("^IXIC", 0.4),
    index("^DJI", 0.5),
  ];
  assert.deepEqual(
    briefingHeadlineIndices(rows).map((item) => item.symbol),
    ["000001.SS", "000300.SS", "^HSI", "^GSPC", "^IXIC", "^DJI"],
  );
});

test("index grouping buckets rows, infers missing groups and drops empty groups", () => {
  const buckets = groupBriefingIndices([
    index("000001.SS", 0.1),
    index("^GSPC", 0.2),
    index("^VIX", -1),
    index("CL=F", 0.6),
  ]);
  assert.deepEqual(
    buckets.map((bucket) => bucket.group),
    ["cn", "global", "risk", "commodity"],
  );
  assert.deepEqual(
    buckets.map((bucket) => bucket.rows.map((row) => row.symbol)),
    [["000001.SS"], ["^GSPC"], ["^VIX"], ["CL=F"]],
  );
});

test("watchlist stats and ordering prioritise the biggest moves", () => {
  const rows = [update("A", 0.1), update("B", -3), update("C", 2, "news"), update("D", 0)];
  assert.deepEqual(briefingWatchlistStats(rows), { total: 4, up: 2, down: 1, flat: 1 });
  assert.deepEqual(
    briefingWatchlistRows(rows).map((row) => row.code),
    ["B", "C", "A", "D"],
  );
});

test("relation detail compares the watchlist with the market and detects alignment", () => {
  const rows = [update("A", 2, "change_threshold"), update("B", 1)];
  const detail = briefingRelationDetail(rows, [
    index("000001.SS", 0.5, "cn"),
    index("^GSPC", 0.3, "global"),
  ]);
  assert.equal(detail.total, 2);
  assert.equal(detail.moved, 1);
  assert.equal(detail.up, 2);
  assert.equal(detail.aligned, true);
  assert.ok(Math.abs(detail.averageChange - 1.5) < 1e-9);
  assert.ok(Math.abs(detail.marketAverage - 0.4) < 1e-9);
});

test("relation detail omits alignment when the market barely moves", () => {
  const detail = briefingRelationDetail([update("A", 2)], [index("000001.SS", 0.01, "cn")]);
  assert.equal(detail.aligned, undefined);
});

test("next-step suggestions surface the biggest watchlist, index and risk moves", () => {
  const suggestions = briefingSuggestions(
    [update("AAPL", 3, "change_threshold")],
    [index("000001.SS", -1.5, "cn"), index("^VIX", 12, "risk")],
  );
  assert.deepEqual(
    suggestions.map((item) => item.kind),
    ["watchlist", "index", "risk"],
  );
  assert.equal(suggestions[0]?.code, "AAPL");
  assert.equal(suggestions[1]?.name, "000001.SS");
  assert.equal(suggestions[2]?.name, "^VIX");
});

test("next-step suggestions stay empty when nothing stands out", () => {
  const suggestions = briefingSuggestions([update("AAPL", 0.2)], [index("000001.SS", 0.3, "cn")]);
  assert.deepEqual(suggestions, []);
});
