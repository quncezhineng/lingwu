import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentArtifact } from "../../../packages/domain/src/agent.ts";
import { artifactHasHtmlPreview, renderArtifactHtml } from "../src/artifact-html.ts";
import { getActiveLocale, setActiveLocale, tr } from "../src/i18n/translate.ts";

function artifact(data: Record<string, unknown>, summary = ""): AgentArtifact {
  return {
    id: "artifact-1",
    taskId: "task-1",
    kind: "report",
    title: "Test report",
    summary,
    data,
    createdAt: "2026-10-26T08:00:00.000Z",
  };
}

test("artifact summaries render Markdown instead of literal source", () => {
  const html = renderArtifactHtml(
    artifact({}, "## 结论\n\n**已完成**，详见 `report.html`。\n\n- 第一项\n- 第二项"),
  );
  assert.match(html, /<section class="summary markdown">/);
  assert.match(html, /<h2>结论<\/h2>/);
  assert.match(html, /<strong>已完成<\/strong>/);
  assert.match(html, /<code>report\.html<\/code>/);
  assert.doesNotMatch(html, /## 结论/);
});

test("complete HTML fields render in an isolated live preview", () => {
  const source = "<!DOCTYPE html><html><body><h1>Rendered</h1></body></html>";
  const value = artifact({ html: source });
  const html = renderArtifactHtml(value);
  assert.equal(artifactHasHtmlPreview(value), true);
  assert.match(html, /class="html-preview-frame"/);
  assert.match(html, /sandbox="allow-scripts allow-forms allow-modals allow-popups"/);
  assert.match(html, /srcdoc="&lt;!DOCTYPE html&gt;/);
  assert.match(html, /Content-Security-Policy/);
  assert.ok(html.includes(`<summary>${tr("agent.artifactViewSource")}</summary>`));
});

test("non-HTML artifacts do not enable executable previews", () => {
  const value = artifact({ notes: "# Markdown is handled as content, not an HTML preview" });
  assert.equal(artifactHasHtmlPreview(value), false);
  assert.doesNotMatch(renderArtifactHtml(value), /<iframe/);
});

test("markdown 字段按正文排版渲染，而不是塞进深色代码块", () => {
  const content = [
    "# 每日市场简报",
    "",
    "1. **隔夜指数**数据暂不可用。",
    "2. 自选标的异动：600519.SS -2.27%。",
    "",
    "> 数据不完整：部分指数暂不可用。",
  ].join("\n");
  const html = renderArtifactHtml(artifact({ content }));
  assert.match(html, /<div class="markdown">/);
  assert.match(html, /<h1>每日市场简报<\/h1>/);
  assert.match(html, /<strong>隔夜指数<\/strong>/);
  assert.match(html, /<blockquote>/);
  assert.doesNotMatch(html, /<pre class="code"># 每日市场简报/);
});

test("非 Markdown 的多行文本仍用深色代码块展示", () => {
  const html = renderArtifactHtml(artifact({ raw: "line one\nline two" }));
  assert.match(html, /<pre class="code">line one/);
  assert.doesNotMatch(html, /<div class="markdown">/);
});

test("导出用完整标题，App 内嵌时只保留读屏标题", () => {
  const standalone = renderArtifactHtml(artifact({}));
  assert.match(standalone, /<h1 class="report-title">Test report<\/h1>/);

  const embedded = renderArtifactHtml(artifact({}), { standalone: false });
  assert.match(embedded, /<h1 class="sr-only">Test report<\/h1>/);
  assert.doesNotMatch(embedded, /<h1 class="report-title">/);
});

test("无结构的长摘要拆成可读段落，并给出要点速览", () => {
  const summary = [
    "截至2026-11-11，以7.02元计，总市值251.90亿元，PE(TTM)211.5倍、PB1.16倍。",
    "收购后归母净利润计算无影响，权益比例静态增厚为0；真实增厚来自降费，年化降费1.07-1.12亿元。",
    "跌破理论预警价区间，建议关注质押压力与复核进度。",
    "不给目标价、不给买卖建议。",
  ].join("");
  const html = renderArtifactHtml(artifact({ pb: 1.16 }, summary));
  assert.match(html, /<section class="summary markdown">/);
  assert.match(html, /class="takeaways"/);
  assert.ok(html.includes(tr("agent.artifactHighlights")));
  assert.ok((html.match(/<p>/g) ?? []).length >= 2, "长摘要应拆成多个段落");
});

test("顶层标量收敛为关键指标卡，标量对象收成键值表", () => {
  const html = renderArtifactHtml(
    artifact({
      pb: 1.16,
      itc: {
        "1441 final": "2026-08-06 violation",
        "Tgv mass production": "2028-2029",
      },
    }),
  );
  assert.match(html, /class="metrics"/);
  assert.match(html, /<div class="metric-value numeric">1\.16<\/div>/);
  assert.match(html, /class="kv"/);
  assert.doesNotMatch(html, /<h2>Pb<\/h2>/);
  assert.match(html, /class="disclaimer"/);
});

test("记录自身的技术字段不会冒充业务指标", () => {
  const html = renderArtifactHtml(
    artifact({
      id: "6f1c2b9e-8a44-4d0e-9c3f-1f0a2b7d5e11",
      user_id: "local-user",
      kind: "research_report",
      generated_at: "2026-11-13T08:00:00.000Z",
      pb: 1.16,
    }),
  );
  assert.doesNotMatch(html, /6f1c2b9e/);
  assert.doesNotMatch(html, /local-user/);
  assert.doesNotMatch(html, /class="metric-label">Id</);
  assert.match(html, /<div class="metric-value numeric">1\.16<\/div>/);
});

test("嵌套的命名空间拆成独立章节，表格不会被压进键值列", () => {
  const html = renderArtifactHtml(
    artifact({
      sections: {
        peer_comparison: [
          { name: "贵州茅台", pe: 22.4 },
          { name: "五粮液", pe: 15.8 },
        ],
        risks: ["需求复苏不及预期。"],
      },
    }),
  );
  // 章节标题来自子键，父级 sections 不再单独成节
  assert.ok(html.includes(tr("agent.artifactDetailsHeading")) === false);
  assert.match(html, /class="typeset-scroll"/);
  assert.match(html, /<ul class="bullet-list">/);
  assert.doesNotMatch(html, /<dd><div class="typeset-scroll"/);
});

test("混合对象里的零散标量收成一行元信息，并格式化时间", () => {
  const html = renderArtifactHtml(
    artifact({
      market_data: {
        as_of: "2026-11-13T00:10:00.000Z",
        indices: [{ symbol: "^IXIC", change: 0.42 }],
      },
    }),
  );
  assert.match(html, /class="meta-row"/);
  assert.match(html, /<time datetime="2026-11-13T00:10:00\.000Z">/);
  assert.match(html, /class="typeset-scroll"/);
});

test("章节数达到三个时给出本页目录", () => {
  const html = renderArtifactHtml(
    artifact({ news: [{ title: "一" }], risks: ["二"], valuation: { low: 1, high: 2 } }),
  );
  assert.match(html, /class="toc"/);
  assert.ok(html.includes(tr("agent.artifactToc")));
});

test("正文里与产物同名的 H1 不再重复出现", () => {
  const html = renderArtifactHtml(artifact({ content: "# Test report\n\n正文第一段。" }, ""));
  assert.doesNotMatch(html, /<div class="markdown"><h1>Test report<\/h1>/);
  assert.match(html, /<div class="markdown"><p>正文第一段。<\/p>/);
});

test("对象数组渲染为带表头、数值列右对齐的规范表格", () => {
  const html = renderArtifactHtml(
    artifact({
      peers: [
        { name: "东旭光电", pe: 12 },
        { name: "TCL科技", pe: 15 },
      ],
    }),
  );
  assert.match(html, /class="typeset-scroll"/);
  assert.match(html, /<th>Name<\/th>/);
  assert.match(html, /<th class="numeric">P\/E<\/th>/);
});

test("长文折叠卡片的章节名随当前语言切换", () => {
  const original = getActiveLocale();
  // 与 saveLongformArtifact 落库的字段一致：这些键曾被 humanize() 兜底成英文标题。
  const value = artifact(
    {
      longform: true,
      chars: 3000,
      outline: ["一、光伏主链", "二、锂电材料"],
      chatBrief: "先说结论：这个板块明显分成三类，彼此几乎完全割裂，需要分开判断。",
      fallbackBrief: "备用摘要，模型摘要不可用时顶上，保证卡片始终有一段可读文字。",
    },
    "正文",
  );
  try {
    setActiveLocale("en");
    const en = renderArtifactHtml(value);
    assert.match(en, /<span class="toc-text">Outline<\/span>/);
    assert.match(en, /<span class="toc-text">Long-form<\/span>/);
    assert.match(en, /<span class="toc-text">Chat brief<\/span>/);
    assert.match(en, /<span class="toc-text">Fallback brief<\/span>/);

    setActiveLocale("zh-Hans");
    const zh = renderArtifactHtml(value);
    assert.match(zh, /<span class="toc-text">章节大纲<\/span>/);
    assert.match(zh, /<span class="toc-text">长文<\/span>/);
    assert.match(zh, /<span class="toc-text">对话摘要<\/span>/);
    assert.match(zh, /<span class="toc-text">备用摘要<\/span>/);
    assert.doesNotMatch(zh, /<span class="toc-text">Outline<\/span>/);
    assert.doesNotMatch(zh, /<span class="toc-text">Long-form<\/span>/);
  } finally {
    setActiveLocale(original);
  }
});

test("行情新鲜度标记 stale 是内部状态位，不进表格与键值表", () => {
  const html = renderArtifactHtml(
    artifact({
      market_data: {
        as_of: "2026-12-17T00:10:00.000Z",
        indexes: [
          { name: "上证指数", price: 3200.1, changePercent: 0.42, stale: false },
          { name: "纳斯达克", price: 18000.5, changePercent: -0.31, stale: true },
        ],
      },
      snapshot: { pe: 22.4, stale: true },
    }),
  );
  assert.doesNotMatch(html, /stale/i);
  assert.doesNotMatch(html, /<th[^>]*>Stale<\/th>/);
  assert.match(html, /<th>Name<\/th>/);
});

test("深度研究产物按「公司概览 → 相关资讯 → 估值参考 → 财务概览 → 同业对比 → 风险提示」重排", () => {
  const original = getActiveLocale();
  const value: AgentArtifact = {
    id: "artifact-2",
    taskId: "task-2",
    kind: "research_report",
    title: "Apple Inc. 深度研究",
    summary: "AAPL · 5 news · 4 peers",
    // 故意用与目标顺序相反的键序，验证渲染时会重排。
    data: {
      sections: {
        risks: ["内存涨价压制毛利率。"],
        peer_comparison: [{ name: "MSFT", pe: 30 }],
        financials: { revenue: 114_500_000_000 },
        valuation: { low: 300, high: 380 },
        news: [
          {
            title: "Apple reports fourth quarter results",
            url: "https://www.apple.com/newsroom/2026/11/apple-reports-fourth-quarter-results",
            excerpt: "# Apple reports fourth quarter results\nSeptember quarter records.",
            publishedAt: "2026-11-02",
          },
        ],
        company_overview: "苹果公司是一家设计、制造与销售消费电子产品的公司。",
      },
    },
    createdAt: "2026-12-30T08:00:00.000Z",
  };
  try {
    setActiveLocale("zh-Hans");
    const html = renderArtifactHtml(value);
    const titles = [...html.matchAll(/<span class="toc-text">(.+?)<\/span>/g)].map((m) => m[1]);
    assert.deepEqual(titles, [
      "公司概览",
      "相关资讯",
      "估值参考",
      "财务概览",
      "同业对比",
      "风险提示",
    ]);
    // 资讯排成卡片列表，而不是把长摘要挤进宽表。
    assert.match(html, /class="news-list"/);
    assert.doesNotMatch(html, /<th>Excerpt<\/th>/);
  } finally {
    setActiveLocale(original);
  }
});

test("深度研究降级数据：空章节被剔除，扩展章节并入估值/财务分组", () => {
  const original = getActiveLocale();
  const value: AgentArtifact = {
    id: "artifact-3",
    taskId: "task-3",
    kind: "research_report",
    title: "Apple Inc. 深度研究",
    summary: "AAPL · 3 news · 4 peers",
    data: {
      sections: {
        company_overview: "苹果公司是一家设计、制造与销售消费电子产品的公司。",
        financials: { price: 337.33, asOf: "2026-12-30T15:00:00.000Z", unavailable: [] },
        // 美股无报表 → 降级为空，不应留下只有占位符的章节。
        financial_quality: null,
        growth: null,
        risk_items: [],
        news: [
          {
            title: "Apple reports results",
            url: "https://www.apple.com/newsroom/",
            excerpt: "Records.",
          },
        ],
        peer_comparison: [{ symbol: "MSFT", price: 512.3 }],
        valuation: { current: 337.33, low: 303.6, high: 371.06 },
        intrinsic_value: { fair_value: 341.2, method: "dcf_lite" },
        safety_margin: { current_price: 337.33, mos_state: "fair" },
        market_sentiment: { state: "neutral", percentile: 0.58 },
        risks: ["存储芯片价格上行压制毛利率。"],
      },
    },
    createdAt: "2026-12-30T08:00:00.000Z",
  };
  try {
    setActiveLocale("zh-Hans");
    const html = renderArtifactHtml(value);
    const titles = [...html.matchAll(/<span class="toc-text">(.+?)<\/span>/g)].map((m) => m[1]);
    assert.deepEqual(titles, [
      "公司概览",
      "相关资讯",
      "估值参考",
      "内在价值",
      "安全边际",
      "市场情绪",
      "财务概览",
      "同业对比",
      "风险提示",
    ]);
    // 空章节（盈利质量 / 成长性 / 风险条目）不再出现，也不留空占位符。
    assert.doesNotMatch(html, /盈利质量|成长性|风险条目/);
    assert.doesNotMatch(html, /class="empty"/);
    // 扩展章节的字段用中文标签，不漏英文。
    assert.match(html, /<dt>安全边际<\/dt>/);
    assert.match(html, /<dt>合理价值<\/dt>/);
    assert.doesNotMatch(html, /<dt>Mos State<\/dt>|<dt>Fair Value<\/dt>/);
  } finally {
    setActiveLocale(original);
  }
});
