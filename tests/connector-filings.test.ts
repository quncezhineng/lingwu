/**
 * 港股公告的连接器来源（P2 港股，P3 扩到全市场兜底）。
 *
 * 覆盖：工具挑选（公告类关键词）、按参数签名拼装入参、JSON / 文本结果解析、
 * 未连接返回 null、已连无数据返回空、优先级顺序。全部使用注入的假连接器，不访问外部站点。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildArgs,
  ConnectorFilings,
  type ConnectorFilingsOptions,
  filingsFromText,
} from "../apps/server/src/engine/connector-filings.ts";

type Invoke = ConnectorFilingsOptions["invoke"];

const ANNOUNCE_TOOL = {
  name: "hk_stock_announcements",
  description: "港股上市公司公告检索",
  params: "symbol:string!,start_date:string,end_date:string,count:number",
};

/** 记录每次调用的假连接器。 */
function fakeInvoke(
  handlers: Record<string, { tools?: unknown[]; result?: string } | undefined>,
  calls: { slug: string; tool?: string; args?: Record<string, unknown> }[],
): Invoke {
  return async (_owner, slug, tool, args) => {
    calls.push({ slug, tool, args });
    const entry = handlers[slug];
    if (!entry) return { error: `${slug} 还没有连接。` };
    if (!tool) return { slug, tools: entry.tools ?? [] };
    return entry.result === undefined ? { error: "空" } : { slug, tool, result: entry.result };
  };
}

test("buildArgs 按参数名映射代码 / 区间 / 条数，并把港股代码补零到 5 位", () => {
  const args = buildArgs(
    "symbol:string!,start_date:string,end_date:string,count:number,keyword:string",
    "0700.HK",
    "HK",
    15,
    new Date("2026-12-17T00:00:00Z"),
  );
  assert.equal(args.symbol, "00700");
  assert.equal(args.start_date, "2025-11-12");
  assert.equal(args.end_date, "2026-12-17");
  assert.equal(args.count, 15);
  assert.equal(args.keyword, "");
});

test("buildArgs 对必填的自然语言检索词拼出查询词（东财 mx_finance_search_notice 实签名）", () => {
  const args = buildArgs(
    "query:string!,size:integer,chunkType:string",
    "0700.HK",
    "HK",
    15,
    new Date("2026-12-17T00:00:00Z"),
  );
  // 必填的 query 不能是空串，否则上游必然取不到数据。
  assert.equal(args.query, "0700.HK 00700 最近公告");
  assert.equal(args.size, 15);
  // 可选的 chunkType 未命中任何语义，留空不传。
  assert.equal(args.chunkType, undefined);
});

test("filingsFromText 解析 JSON 列表，产出统一 Filing 形状", () => {
  const text = JSON.stringify({
    data: {
      list: [
        {
          art_title: "腾讯控股：股份回购公告",
          notice_date: "2026-12-01 00:00:00",
          url: "https://example.com/tx.pdf",
          column_name: "回购",
        },
      ],
    },
  });
  const filings = filingsFromText(text, "0700.HK", "HK", "eastmoney", 20);
  assert.equal(filings.length, 1);
  assert.equal(filings[0]?.title, "腾讯控股：股份回购公告");
  assert.equal(filings[0]?.publishedAt, "2026-12-01");
  assert.equal(filings[0]?.url, "https://example.com/tx.pdf");
  assert.equal(filings[0]?.category, "回购");
  assert.equal(filings[0]?.market, "HK");
  assert.equal(filings[0]?.symbol, "0700.HK");
  assert.equal(filings[0]?.source, "connector:eastmoney");
});

test("filingsFromText 兼容 result 为 JSON 字符串的外壳", () => {
  const inner = JSON.stringify([{ title: "公告 A", ann_date: "20261103", url: "https://e.com/a" }]);
  const text = JSON.stringify({ result: inner, recordCnt: 1 });
  const filings = filingsFromText(text, "0700.HK", "HK", "xinhua-finance", 20);
  assert.equal(filings.length, 1);
  assert.equal(filings[0]?.title, "公告 A");
  assert.equal(filings[0]?.publishedAt, "2026-11-03");
});

test("filingsFromText 在纯文本里按「链接 + 日期」兜底", () => {
  const text = "- [截至2026年11月30日之月报表](https://example.com/m.pdf) 2026-12-02";
  const filings = filingsFromText(text, "0700.HK", "HK", "sina-finance", 20);
  assert.equal(filings.length, 1);
  assert.equal(filings[0]?.url, "https://example.com/m.pdf");
  assert.equal(filings[0]?.publishedAt, "2026-12-02");
});

test("filingsFromText 解析列式表格（东财 columns+items 实返回形态）", () => {
  // 实测东方财富妙想公告接口返回的是列式表格（不是对象数组），只认对象数组会解析出 0 条。
  const text = JSON.stringify({
    data: [
      {
        columns: ["标题", "摘要", "发布时间", "来源", "跳转链接", "代码", "信息类型", "权威度"],
        items: [
          [
            "股份發行人證券變動的月報表2026年11月",
            "Tencent Holdings Limited…",
            "2026-12-04 16:30:00",
            "",
            "https://pdf.dfcfw.com/pdf/H2_AN202612041.pdf",
            "AN202612041",
            "NOTICE",
            "",
          ],
          [
            "翌日披露報表",
            "…",
            "2026-12-04 09:00:00",
            "",
            "https://pdf.dfcfw.com/pdf/H2_AN202612042.pdf",
            "AN202612042",
            "NOTICE",
            "",
          ],
        ],
      },
    ],
  });
  const filings = filingsFromText(text, "0700.HK", "HK", "eastmoney", 20);
  assert.equal(filings.length, 2);
  assert.equal(filings[0]?.title, "股份發行人證券變動的月報表2026年11月");
  assert.equal(filings[0]?.publishedAt, "2026-12-04");
  assert.equal(filings[0]?.url, "https://pdf.dfcfw.com/pdf/H2_AN202612041.pdf");
  assert.equal(filings[0]?.category, "NOTICE");
});

test("未连接任何公告连接器：返回 null（不参与判定）", async () => {
  const calls: { slug: string; tool?: string }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke({}, calls),
  });
  const hit = await connector.list("owner-1", "0700.HK", "HK", { limit: 20 });
  assert.equal(hit, null);
});

test("已连接：优先取到公告并回传 connector 来源", async () => {
  const calls: { slug: string; tool?: string; args?: Record<string, unknown> }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke(
      {
        eastmoney: {
          tools: [{ name: "company_profile", description: "公司资料" }, ANNOUNCE_TOOL],
          result: JSON.stringify([
            { title: "公告 1", notice_date: "2026-11-01" },
            { title: "公告 2", notice_date: "2026-12-01" },
          ]),
        },
      },
      calls,
    ),
  });
  const hit = await connector.list("owner-1", "0700.HK", "HK", { limit: 20 });
  assert.ok(hit);
  assert.equal(hit.source, "connector:eastmoney");
  // 只调了一次公告工具，参数带上了补零后的港股代码。
  const withTool = calls.filter((call) => call.tool);
  assert.equal(withTool.length, 1);
  assert.equal(withTool[0]?.tool, "hk_stock_announcements");
  assert.equal(withTool[0]?.args?.symbol, "00700");
});

test("已连但无数据：返回空列表（参与判定，不算「没有来源」）", async () => {
  const calls: { slug: string; tool?: string }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke({ eastmoney: { tools: [ANNOUNCE_TOOL], result: "暂无公告" } }, calls),
  });
  const hit = await connector.list("owner-1", "0700.HK", "HK", { limit: 20 });
  assert.ok(hit);
  assert.deepEqual(hit.filings, []);
});

test("上游报错（如积分用完）不再伪装成「没有公告」，而是抛出交给上层标 unavailable", async () => {
  const calls: { slug: string; tool?: string }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke(
      {
        eastmoney: {
          tools: [ANNOUNCE_TOOL],
          result: JSON.stringify({
            message: "你的积分已用完～请前往 https://ai.eastmoney.com/work 购买套餐包补充积分。",
          }),
        },
      },
      calls,
    ),
  });
  await assert.rejects(
    () => connector.list("owner-1", "0700.HK", "HK", { limit: 20 }),
    /积分已用完/,
  );
});

test("上游返回「未找到」这类文本仍算 empty，不误判为错误", async () => {
  const calls: { slug: string; tool?: string }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke(
      {
        eastmoney: {
          tools: [ANNOUNCE_TOOL],
          result: JSON.stringify({ message: "未找到相关公告" }),
        },
      },
      calls,
    ),
  });
  const hit = await connector.list("owner-1", "0700.HK", "HK", { limit: 20 });
  assert.deepEqual(hit?.filings, []);
});

test("连了但没有公告工具：视为没有来源，返回 null", async () => {
  const calls: { slug: string; tool?: string }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke(
      { eastmoney: { tools: [{ name: "company_profile", description: "公司资料" }] } },
      calls,
    ),
  });
  const hit = await connector.list("owner-1", "0700.HK", "HK", { limit: 20 });
  assert.equal(hit, null);
});

test("按优先级顺延：东财没连时用新华财经", async () => {
  const calls: { slug: string; tool?: string }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke(
      {
        "xinhua-finance": {
          tools: [ANNOUNCE_TOOL],
          result: JSON.stringify([{ title: "公告 X", notice_date: "2026-12-05" }]),
        },
      },
      calls,
    ),
  });
  const hit = await connector.list("owner-1", "0700.HK", "HK", { limit: 20 });
  assert.equal(hit?.source, "connector:xinhua-finance");
});

test("收窄 markets 后不承接的市场直接返回 null，且不调连接器", async () => {
  const calls: { slug: string; tool?: string }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke({ eastmoney: { tools: [ANNOUNCE_TOOL], result: "[]" } }, calls),
    markets: ["HK"],
  });
  const hit = await connector.list("owner-1", "600519.SS", "CN", { limit: 20 });
  assert.equal(hit, null);
  assert.equal(calls.length, 0);
});

test("默认承接全部市场：A 股 / 美股同样可经连接器兜底", async () => {
  const calls: { slug: string; tool?: string; args?: Record<string, unknown> }[] = [];
  const connector = new ConnectorFilings({
    invoke: fakeInvoke(
      {
        eastmoney: {
          tools: [ANNOUNCE_TOOL],
          result: JSON.stringify([{ title: "公告 A", notice_date: "2026-12-01" }]),
        },
      },
      calls,
    ),
  });

  const cn = await connector.list("owner-1", "600519.SS", "CN", { limit: 20 });
  assert.equal(cn?.source, "connector:eastmoney");
  // A 股代码原样传入，不补零。
  assert.equal(calls.filter((call) => call.tool)[0]?.args?.symbol, "600519");

  calls.length = 0;
  const us = await connector.list("owner-1", "AAPL", "US", { limit: 20 });
  assert.equal(us?.source, "connector:eastmoney");
  assert.equal(calls.filter((call) => call.tool)[0]?.args?.symbol, "AAPL");
});
