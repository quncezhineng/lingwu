import assert from "node:assert/strict";
import test from "node:test";
import {
  briefingMovers,
  TODAY_FOCUS_ORDER,
  todayFocusSections,
} from "../apps/mobile/src/briefing-view.ts";
import type { BriefingSymbolUpdate } from "../apps/mobile/src/market.ts";

/** 造一条简报标的；alert 缺省表示「无显著变化」。 */
function symbol(
  code: string,
  changePercent: number,
  alert?: BriefingSymbolUpdate["alert"],
): BriefingSymbolUpdate {
  return { code, name: code, price: 10, changePercent, ...(alert ? { alert } : {}) };
}

test("briefingMovers keeps only alerted symbols and orders by move size", () => {
  const rows = [
    symbol("AAPL", -1.2),
    symbol("600519.SS", 3.04, "change_threshold"),
    symbol("300750.SZ", -2.6, "volume_spike"),
    symbol("000001.SZ", 0.1),
  ];
  // 只保留带 alert 的两条，并按波动幅度降序（3.04 在 -2.6 前）。
  assert.deepEqual(
    briefingMovers(rows).map((row) => row.code),
    ["600519.SS", "300750.SZ"],
  );
});

test("briefingMovers returns nothing when no symbol has an alert", () => {
  assert.deepEqual(briefingMovers([symbol("AAPL", 1.5), symbol("MSFT", -0.4)]), []);
});

test("todayFocusSections drops empty groups and keeps the fixed order", () => {
  // 只有异动、没有待审与事件：只返回 movers 一段。
  assert.deepEqual(todayFocusSections({ movers: 2, review: 0, events: 0 }), [
    { kind: "movers", count: 2 },
  ]);
  // 三段齐全时按 ① ② ③ 顺序返回。
  assert.deepEqual(
    todayFocusSections({ movers: 1, review: 3, events: 2 }).map((section) => section.kind),
    [...TODAY_FOCUS_ORDER],
  );
});

test("todayFocusSections returns nothing when every group is empty", () => {
  assert.deepEqual(todayFocusSections({ movers: 0, review: 0, events: 0 }), []);
});
