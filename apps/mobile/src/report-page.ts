/**
 * 研报的 HTML 页面：把 ResearchReport 排成一张可离线打开、可打印为 PDF 的
 * 自包含报告页，版式沿用 agent-html 的 Report 母版（见 agent-html.ts）。
 *
 * 版式取向：
 * - 版头只承担「这是什么、什么时候生成、编号是多少」，标的用徽章承载；
 * - 指标条只展示真实存在的行情字段，缺字段时整块不渲染，不留 0 或「—」占位；
 * - 章节顺序按「公司 → 财务 → 同业 → 估值 → 新闻 → 风险」推进，右侧目录
 *   由实际渲染出的章节生成，空章节不会在目录里留下死链；
 * - 估值区间用内联 SVG 画成一条带当前位置的区间轴，避免用表格硬凑空间关系；
 * - 涨跌按 A 股习惯红涨绿跌（`--up` 为红、`--down` 为绿），与状态语义色分开；
 * - 底部保留数据来源与免责声明，并提供「复制 Markdown」把结论带回 Agent。
 *
 * 页面里的每一句话都来自 ReportLabels，保持中英双语可用；数字只从报告里读，
 * 不推算报告没有给出的口径。
 */
import {
  agentHtmlDocument,
  badge,
  callout,
  card,
  dataTable,
  detailsBlock,
  escapeHtml,
  icons,
  propGrid,
  statCard,
  statRow,
} from "./agent-html.ts";
import {
  formatStatementValue,
  parseStatements,
  statementDatasetBase,
} from "./financial-statements.ts";
import { activeLocaleTag, formatTemplate } from "./i18n/translate.ts";
import type { ResearchReport } from "./research.ts";
import { localizedPeerName } from "./symbol-names.ts";

export interface ReportLabels {
  disclaimer: string;
  sources: string;
  overview: string;
  financials: string;
  news: string;
  peers: string;
  valuation: string;
  risks: string;
  unavailable: string;
  heuristic: string;
  current: string;
  low: string;
  mid: string;
  high: string;
  generatedAt: string;
  noNews: string;
  noPeers: string;
  noValuation: string;

  /* —— agent-html 版式与结论速览需要的文案 —— */
  /** 右侧悬浮目录的标题。 */
  toc: string;
  /** 「打印 / PDF」按钮。 */
  print: string;
  /** 「复制 Markdown」按钮。 */
  copyMarkdown: string;
  /** 复制成功后的按钮回显。 */
  copied: string;
  /** 结论速览的标题。 */
  summary: string;
  /** 「假设」折叠面板的标题。 */
  assumptions: string;
  /** 估值口径说明（caveat）的标题。 */
  caveat: string;
  /** 当前价在估值区间中的分位。 */
  position: string;
  /** 同业对比表的「名称」列。 */
  peerName: string;
  /** 同业对比表的「标的」列。 */
  symbolColumn: string;
  /** Markdown 表格的「项目 / 数值」表头。 */
  fieldColumn: string;
  valueColumn: string;
  /** 页脚落款。 */
  colophon: string;
  /** 结论速览：当前价落在区间内。占位符 price/low/high/mid/position。 */
  summaryInRange: string;
  /** 结论速览：当前价高于上沿。占位符 price/high。 */
  summaryAboveHigh: string;
  /** 结论速览：当前价低于下沿。占位符 price/low。 */
  summaryBelowLow: string;
  /** 结论速览：有区间但无当前价。占位符 low/high/mid。 */
  summaryNoPrice: string;
  /** 结论速览：覆盖范围。占位符 items。 */
  summaryCoverage: string;
  /** 结论速览：风险条数。占位符 count。 */
  summaryRisks: string;
  /** 覆盖范围的片段。占位符 count。 */
  coverageNews: string;
  coveragePeers: string;
  coverageMissing: string;

  /** 财务字段的本地化标题：字段名 → 展示名；缺省回退到原始字段名。 */
  financialLabels?: Record<string, string>;
  /** 财务明细的「数据截至 {date}」文案；缺省时不渲染这行说明。 */
  statementsAsOf?: string;
  /** 「本次未取到的字段」的补充说明；缺省时不渲染这行。 */
  unavailableHint?: string;

  /* —— 移植 EconSwarm 新增分析章节的标题 —— */
  /** 商业模式认知章节标题（M1）。 */
  businessModel?: string;
  /** 财务质量章节标题。 */
  financialQuality?: string;
  /** 护城河章节标题（M5）。 */
  moat?: string;
  /** 成长性章节标题。 */
  growth?: string;
  /** 正常化增速章节标题（M3 长期 CAGR）。 */
  normalizedGrowth?: string;
  /** 治理章节标题（M6）。 */
  governance?: string;
  /** 内在价值估算章节标题（M4）。 */
  intrinsicValue?: string;
  /** 市场情绪分位章节标题（M7）。 */
  marketSentiment?: string;
  /** 安全边际章节标题。 */
  safetyMargin?: string;
  /** 决策结论章节标题（M10）。 */
  decision?: string;
  /** 监控规则章节标题（M11）。 */
  monitor?: string;
  /** 结构化风险清单章节标题。 */
  riskItems?: string;
}

/**
 * 「本次未取到的字段」清单：把字段名换成可读标题（总市值 / 市盈率 …），
 * 未登记的字段回退原始名，避免报告里出现裸字段名。
 */
function missingFieldLabel(report: ResearchReport, labels: ReportLabels): string {
  return report.unavailable.map((field) => labels.financialLabels?.[field] ?? field).join("、");
}

function formatNumber(value: number | undefined): string {
  return value === undefined
    ? "—"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** 涨跌方向：中文语境红涨绿跌，对应 --up / --down。 */
function direction(value: number | undefined): "up" | "down" | "flat" {
  if (value === undefined || value === 0) return "flat";
  return value > 0 ? "up" : "down";
}

function signedPercent(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function metaItem(icon: string, text: string): string {
  return `<span class="report-meta-item">${icon}<span>${escapeHtml(text)}</span></span>`;
}

/** 财务字段 → 「标签 / 数值」行；跳过 null、内部标记字段与嵌套的财务明细。 */
function financialRows(report: ResearchReport, labels: ReportLabels) {
  return Object.entries(report.financials)
    .filter(
      ([key, value]) =>
        key !== "unavailable" && key !== "statements" && value !== null && value !== undefined,
    )
    .map(([key, value]) => ({
      key,
      label: labels.financialLabels?.[key] ?? key,
      value:
        typeof value === "number"
          ? formatNumber(value)
          : typeof value === "string"
            ? value
            : JSON.stringify(value),
    }));
}

/** 财务明细的归一化表格：指标行 × 报告期列。 */
interface StatementTable {
  title: string;
  periods: string[];
  rows: { label: string; cells: string[] }[];
}

/**
 * 把研报 `financials.statements` 排成可读表格，替代直接渲染原始 JSON。
 *
 * 指标行按首次出现顺序取并集，港美股长表（各期指标不一致）也能对齐到同一张表；
 * 缺值格保留「—」，不补数字。
 */
function statementsView(
  report: ResearchReport,
  labels: ReportLabels,
  locale: string,
): { asOf: string; tables: StatementTable[] } | undefined {
  const view = parseStatements(report.financials);
  if (!view) return undefined;
  const dict = labels.financialLabels;
  const tables = view.datasets.map((dataset) => {
    const metricKeys: string[] = [];
    for (const period of dataset.periods) {
      for (const item of period.items) {
        if (!metricKeys.includes(item.key)) metricKeys.push(item.key);
      }
    }
    return {
      title: dict?.[statementDatasetBase(dataset.dataset)] ?? dataset.dataset,
      periods: dataset.periods.map((period) => period.date || "—"),
      rows: metricKeys.map((metricKey) => {
        const first = dataset.periods
          .flatMap((period) => period.items)
          .find((item) => item.key === metricKey);
        return {
          label: first?.indicator ?? dict?.[metricKey] ?? metricKey,
          cells: dataset.periods.map((period) => {
            const item = period.items.find((entry) => entry.key === metricKey);
            return item ? formatStatementValue(item, locale) : "—";
          }),
        };
      }),
    };
  });
  return { asOf: view.asOf, tables };
}

/** 财务明细的 HTML：每张报表一个「指标 × 报告期」表格。 */
function statementTablesHtml(
  statements: { asOf: string; tables: StatementTable[] },
  labels: ReportLabels,
): string {
  const note = labels.statementsAsOf
    ? `<p class="muted">${escapeHtml(
        formatTemplate(labels.statementsAsOf, { date: statements.asOf }),
      )}</p>`
    : "";
  const tables = statements.tables
    .map((table) =>
      dataTable({
        head: [
          { label: table.title },
          ...table.periods.map((period) => ({ label: period, numeric: true })),
        ],
        rows: table.rows.map((row) => [
          `<span class="mono strong">${escapeHtml(row.label)}</span>`,
          ...row.cells.map((cell) => escapeHtml(cell)),
        ]),
        empty: table.title,
      }),
    )
    .join('<div style="height:10px"></div>');
  return `<div class="statement-block">${note}${tables}</div>`;
}

/** 财务明细的 Markdown：与 HTML 同源，供「复制回 Agent」时带上完整口径。 */
function statementTablesMarkdown(
  statements: { asOf: string; tables: StatementTable[] },
  labels: ReportLabels,
): string {
  const lines: string[] = [];
  if (labels.statementsAsOf) {
    lines.push(`> ${formatTemplate(labels.statementsAsOf, { date: statements.asOf })}`, "");
  }
  for (const table of statements.tables) {
    lines.push(
      `### ${table.title}`,
      "",
      `| ${labels.fieldColumn} | ${table.periods.join(" | ")} |`,
      `| ${Array.from({ length: table.periods.length + 1 }, () => "---").join(" | ")} |`,
    );
    for (const row of table.rows) {
      lines.push(`| ${row.label} | ${row.cells.join(" | ")} |`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

/** 估值区间轴：横向带 + 中值刻度 + 当前价标记；纯 SVG，不引图表库。 */
function valuationChart(report: ResearchReport, labels: ReportLabels): string {
  const valuation = report.valuation;
  if (!valuation) return "";
  const price = num(report.financials.price);
  const bounds = [Math.min(valuation.low, valuation.high), Math.max(valuation.low, valuation.high)];
  const lo = price === undefined ? bounds[0] : Math.min(bounds[0], price);
  const hi = price === undefined ? bounds[1] : Math.max(bounds[1], price);
  const span = hi - lo;
  const pad = span > 0 ? span * 0.08 : Math.max(Math.abs(hi) * 0.08, 1);
  const width = 720;
  const x = (value: number) => 10 + ((value - (lo - pad)) / (hi + pad - (lo - pad))) * (width - 20);
  const bandStart = x(bounds[0]);
  const bandEnd = x(bounds[1]);
  const midX = x(valuation.mid);

  const markerX = price === undefined ? undefined : x(price);
  // 标记贴边时把文字锚点收回页面内，避免标签被裁掉。
  const anchor =
    markerX === undefined
      ? "middle"
      : markerX < 90
        ? "start"
        : markerX > width - 90
          ? "end"
          : "middle";
  const marker =
    markerX === undefined
      ? ""
      : `<line x1="${markerX.toFixed(1)}" y1="22" x2="${markerX.toFixed(1)}" y2="62" stroke="var(--info)" stroke-width="1" stroke-dasharray="3 3" opacity="0.65"/>
         <circle cx="${markerX.toFixed(1)}" cy="50" r="5.5" fill="var(--card)" stroke="var(--info)" stroke-width="2"/>
         <text x="${markerX.toFixed(1)}" y="15" font-size="11.5" font-weight="600" fill="var(--info)" text-anchor="${anchor}">${escapeHtml(
           `${labels.current} ${formatNumber(price)}`,
         )}</text>`;

  const position =
    price === undefined || bounds[1] === bounds[0]
      ? undefined
      : Math.round(((price - bounds[0]) / (bounds[1] - bounds[0])) * 100);

  return `<div class="chart">
  <svg viewBox="0 0 ${width} 92" role="img" aria-label="${escapeHtml(
    `${labels.valuation} ${formatNumber(bounds[0])} - ${formatNumber(bounds[1])}`,
  )}">
    <rect x="10" y="45" width="${width - 20}" height="10" rx="5" fill="var(--secondary)" stroke="var(--border)"/>
    <rect x="${bandStart.toFixed(1)}" y="45" width="${Math.max(bandEnd - bandStart, 1).toFixed(
      1,
    )}" height="10" rx="5" fill="var(--primary)" opacity="0.16" stroke="var(--primary)" stroke-opacity="0.35"/>
    <line x1="${midX.toFixed(1)}" y1="38" x2="${midX.toFixed(
      1,
    )}" y2="62" stroke="var(--primary)" stroke-width="1.5" stroke-dasharray="3 2" opacity="0.5"/>
    ${marker}
    <text x="${bandStart.toFixed(1)}" y="80" font-size="11" fill="var(--muted-fg)" text-anchor="start">${escapeHtml(
      `${labels.low} ${formatNumber(bounds[0])}`,
    )}</text>
    <text x="${bandEnd.toFixed(1)}" y="80" font-size="11" fill="var(--muted-fg)" text-anchor="end">${escapeHtml(
      `${labels.high} ${formatNumber(bounds[1])}`,
    )}</text>
  </svg>
  <div class="chart-legend">
    <span><i class="legend-tick"></i>${escapeHtml(
      `${labels.mid} ${formatNumber(valuation.mid)}`,
    )}</span>
    ${
      position === undefined
        ? ""
        : `<span><i class="legend-swatch" style="background:var(--info)"></i>${escapeHtml(
            `${labels.position} ${position}%`,
          )}</span>`
    }
  </div>
</div>`;
}

/** 结论速览：只用报告里已有的数字下判断，不补外部信息。 */
function summaryCallout(report: ResearchReport, labels: ReportLabels): string {
  const paragraphs: string[] = [];
  const price = num(report.financials.price);
  const currency = str(report.financials.currency) ?? "";
  const valuation = report.valuation;
  let tone: "info" | "warning" = "info";

  if (valuation) {
    const money =
      price === undefined ? "" : `${formatNumber(price)}${currency ? ` ${currency}` : ""}`;
    if (price === undefined) {
      paragraphs.push(
        formatTemplate(labels.summaryNoPrice, {
          low: formatNumber(valuation.low),
          high: formatNumber(valuation.high),
          mid: formatNumber(valuation.mid),
        }),
      );
    } else if (price > valuation.high) {
      tone = "warning";
      paragraphs.push(
        formatTemplate(labels.summaryAboveHigh, {
          price: money,
          high: formatNumber(valuation.high),
        }),
      );
    } else if (price < valuation.low) {
      tone = "warning";
      paragraphs.push(
        formatTemplate(labels.summaryBelowLow, {
          price: money,
          low: formatNumber(valuation.low),
        }),
      );
    } else if (valuation.high !== valuation.low) {
      paragraphs.push(
        formatTemplate(labels.summaryInRange, {
          price: money,
          low: formatNumber(valuation.low),
          high: formatNumber(valuation.high),
          mid: formatNumber(valuation.mid),
          position: Math.round(((price - valuation.low) / (valuation.high - valuation.low)) * 100),
        }),
      );
    }
  }

  const coverage = [
    report.news.length ? formatTemplate(labels.coverageNews, { count: report.news.length }) : "",
    report.peers.length ? formatTemplate(labels.coveragePeers, { count: report.peers.length }) : "",
    report.unavailable.length
      ? formatTemplate(labels.coverageMissing, { count: report.unavailable.length })
      : "",
  ].filter(Boolean);
  if (coverage.length) {
    paragraphs.push(formatTemplate(labels.summaryCoverage, { items: coverage.join(" / ") }));
  }
  if (report.risks.length) {
    paragraphs.push(formatTemplate(labels.summaryRisks, { count: report.risks.length }));
  }
  if (paragraphs.length === 0) return "";

  return callout({
    title: labels.summary,
    tone,
    icon: tone === "warning" ? "warning" : "check",
    body: paragraphs.map((text) => `<p>${escapeHtml(text)}</p>`).join(""),
  });
}

/** 供「复制 Markdown」使用：把结论与表格压成可回传 Agent 的纯文本。 */
function reportMarkdown(report: ResearchReport, labels: ReportLabels, stamp: string): string {
  const lines: string[] = [`# ${report.title}`, ""];
  lines.push(
    `> ${report.symbolCode} · ${labels.generatedAt} ${stamp}${report.id ? ` · ${report.id}` : ""}`,
  );

  if (report.companyOverview) {
    lines.push("", `## ${labels.overview}`, report.companyOverview);
  }

  const financials = financialRows(report, labels);
  const statements = statementsView(report, labels, activeLocaleTag());
  if (financials.length || statements) {
    lines.push("", `## ${labels.financials}`, "");
    if (financials.length) {
      lines.push(`| ${labels.fieldColumn} | ${labels.valueColumn} |`, "| --- | --- |");
      for (const row of financials) lines.push(`| ${row.label} | ${row.value} |`);
      lines.push("");
    }
    if (statements) lines.push(statementTablesMarkdown(statements, labels));
  }
  if (report.unavailable.length) {
    lines.push("", `${labels.unavailable}：${missingFieldLabel(report, labels)}`);
    if (labels.unavailableHint) lines.push(labels.unavailableHint);
  }

  if (report.valuation) {
    const valuation = report.valuation;
    lines.push(
      "",
      `## ${labels.valuation} (${labels.heuristic})`,
      `- ${labels.current}: ${formatNumber(num(report.financials.price))}`,
      `- ${labels.low}: ${formatNumber(valuation.low)}`,
      `- ${labels.mid}: ${formatNumber(valuation.mid)}`,
      `- ${labels.high}: ${formatNumber(valuation.high)}`,
    );
    if (valuation.assumptions.length) {
      lines.push("", `### ${labels.assumptions}`);
      for (const item of valuation.assumptions) lines.push(`- ${item}`);
    }
    if (valuation.caveat) lines.push("", `> ${valuation.caveat}`);
  }

  if (report.peers.length) {
    lines.push(
      "",
      `## ${labels.peers}`,
      "",
      `| ${labels.symbolColumn} | ${labels.peerName} | ${labels.current} | ${
        labels.financialLabels?.changePercent ?? "changePercent"
      } |`,
      "| --- | --- | --- | --- |",
    );
    for (const peer of report.peers) {
      const change =
        peer.changePercent === undefined ? (peer.error ?? "—") : signedPercent(peer.changePercent);
      lines.push(
        `| ${peer.symbol} | ${localizedPeerName(peer)} | ${formatNumber(peer.price)} | ${change} |`,
      );
    }
  }

  if (report.news.length) {
    lines.push("", `## ${labels.news}`);
    for (const item of report.news) {
      lines.push(
        `- [${item.title}](${item.url})${item.publishedAt ? ` · ${item.publishedAt}` : ""}`,
      );
    }
  }

  if (report.risks.length) {
    lines.push("", `## ${labels.risks}`);
    for (const risk of report.risks) lines.push(`- ${risk}`);
  }

  if (report.news.length) {
    lines.push("", `## ${labels.sources}`);
    for (const item of report.news) lines.push(`- ${item.url}`);
  }

  lines.push("", `> ${labels.disclaimer}`);
  return lines.join("\n");
}

/** 生成打印 / 分享 / 存档用的单文件 HTML 报告页。 */
export function researchReportDocument(report: ResearchReport, labels: ReportLabels): string {
  const locale = activeLocaleTag();
  const stamp = (() => {
    const time = new Date(report.generatedAt);
    return Number.isNaN(time.getTime()) ? report.generatedAt : time.toLocaleString(locale);
  })();

  const price = num(report.financials.price);
  const changePercent = num(report.financials.changePercent);
  const previousClose = num(report.financials.previousClose);
  const high52 = num(report.financials.fiftyTwoWeekHigh);
  const low52 = num(report.financials.fiftyTwoWeekLow);
  const currency = str(report.financials.currency);
  const changeLabel = labels.financialLabels?.changePercent ?? "changePercent";

  /* —— 版头与操作区 —— */
  const header = `<h1><span>${escapeHtml(report.title)}</span>${badge(
    report.symbolCode || report.id,
    "info",
    true,
  )}</h1>
<div class="report-meta">
${metaItem(icons.target, report.symbolCode || report.id)}
${metaItem(icons.calendar, `${labels.generatedAt} ${stamp}`)}
${report.id ? metaItem(icons.hash, report.id) : ""}
</div>`;

  const actions = [
    `<button type="button" class="btn" data-action="copy-md" data-copied="${escapeHtml(
      labels.copied,
    )}" title="${escapeHtml(labels.copyMarkdown)}">${icons.copy}<span>${escapeHtml(
      labels.copyMarkdown,
    )}</span></button>`,
    `<button type="button" class="btn" data-action="print" title="${escapeHtml(
      labels.print,
    )}">${icons.printer}<span>${escapeHtml(labels.print)}</span></button>`,
  ].join("");

  /* —— 指标条：只放有值的字段 —— */
  const stats: string[] = [];
  if (price !== undefined) {
    stats.push(statCard({ label: labels.current, value: formatNumber(price), sub: currency }));
  }
  if (changePercent !== undefined) {
    stats.push(
      statCard({
        label: changeLabel,
        value: signedPercent(changePercent),
        sub:
          previousClose === undefined
            ? undefined
            : `${labels.financialLabels?.previousClose ?? "previousClose"} ${formatNumber(
                previousClose,
              )}`,
        tone: direction(changePercent),
      }),
    );
  }
  if (high52 !== undefined) {
    stats.push(
      statCard({
        label: labels.financialLabels?.fiftyTwoWeekHigh ?? "fiftyTwoWeekHigh",
        value: formatNumber(high52),
        sub:
          low52 === undefined
            ? undefined
            : `${labels.financialLabels?.fiftyTwoWeekLow ?? "fiftyTwoWeekLow"} ${formatNumber(
                low52,
              )}`,
      }),
    );
  }
  if (report.valuation) {
    // 中值只做数字呈现：当前价相对中值的高低已经在结论速览里用文字说清楚了，
    // 再染一层红绿会被误读成涨跌。
    stats.push(
      statCard({
        label: labels.mid,
        value: formatNumber(report.valuation.mid),
        sub: `${formatNumber(report.valuation.low)} – ${formatNumber(report.valuation.high)}`,
      }),
    );
  }

  /* —— 章节 —— */
  const toc: { id: string; label: string }[] = [];
  const sections: string[] = [];

  // —— 决策结论（M10 移植）：报告收口，放在最前面 ——
  if (report.decision && labels.decision && !report.decision.degraded) {
    const d = report.decision;
    toc.push({ id: "decision", label: labels.decision });
    const dimRows = Object.entries(d.dimensions)
      .map(([k, v]) => {
        const label =
          k === "business_quality"
            ? "生意质地/财务"
            : k === "growth_prosperity"
              ? "成长景气"
              : k === "valuation_margin"
                ? "估值安全边际"
                : k === "governance_risk"
                  ? "治理"
                  : k;
        return { label, value: `${v} / 100` };
      })
      .filter((r) => r.value !== " / 100");
    const tone =
      d.blocked_by_veto || d.decision_code === "avoid"
        ? "danger"
        : d.decision_code === "buy"
          ? "success"
          : "info";
    sections.push(
      callout({
        id: "decision",
        title: labels.decision,
        tone,
        icon: d.decision_code === "buy" ? "check" : d.blocked_by_veto ? "warning" : "info",
        body: [
          `<div class="table-wrap"><table class="kv"><tbody>`,
          `<tr><th scope="row">结论</th><td class="num">${escapeHtml(d.conclusion)}</td></tr>`,
          `<tr><th scope="row">综合评分</th><td class="num">${d.total} / 100</td></tr>`,
          `<tr><th scope="row">建议仓位</th><td class="num">${(d.position * 100).toFixed(0)}%</td></tr>`,
          ...dimRows.map(
            (r) =>
              `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                r.value,
              )}</td></tr>`,
          ),
          `</tbody></table></div>`,
          ...d.reasons.map((r) => `<p>${escapeHtml(r)}</p>`),
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  toc.push({ id: "overview", label: labels.overview });
  sections.push(
    card({
      id: "overview",
      title: labels.overview,
      body: report.companyOverview
        ? `<p>${escapeHtml(report.companyOverview)}</p>`
        : `<div class="empty">—</div>`,
    }),
  );

  // —— 监控规则（M11 移植）：持有期操作指引，紧跟决策结论之后 ——
  if (report.monitor && labels.monitor && report.monitor.rules.length) {
    const m = report.monitor;
    toc.push({ id: "monitor", label: labels.monitor });
    const ruleLabel: Record<string, string> = {
      price_buy: "买入参考",
      price_sell: "卖出触发",
      valuation_sell: "估值卖出",
      mos_watch: "安全边际",
      sentiment_watch: "情绪观察",
      prosperity_watch: "景气观察",
      fundamental_watch: "财务信号",
      risk_watch: "风险监控",
      decision_watch: "决策跟踪",
    };
    const body = [
      `<p>${escapeHtml(m.summary)}（覆盖评分 ${m.score}）</p>`,
      `<ul class="list">${m.rules
        .map((r) => {
          const label = ruleLabel[r.rule_type] ?? r.rule_type;
          const sevTag =
            r.severity === "critical" ? "严重" : r.severity === "warn" ? "关注" : "提示";
          return `<li><strong>${escapeHtml(label)}</strong>${sevTag ? ` ${badge(sevTag)}` : ""}<br>${escapeHtml(
            r.message,
          )}</li>`;
        })
        .join("")}</ul>`,
    ].join("");
    sections.push(
      callout({
        id: "monitor",
        title: labels.monitor,
        tone: "neutral",
        icon: "info",
        body,
      }),
    );
  }

  const financials = financialRows(report, labels);
  const statements = statementsView(report, labels, locale);
  if (financials.length || statements || report.unavailable.length) {
    toc.push({ id: "financials", label: labels.financials });
    const table = financials.length
      ? `<div class="table-wrap"><table class="kv"><tbody>${financials
          .map(
            (row) =>
              `<tr><th scope="row">${escapeHtml(row.label)}</th><td class="num">${escapeHtml(
                row.value,
              )}</td></tr>`,
          )
          .join("")}</tbody></table></div>`
      : `<div class="empty">—</div>`;
    const details = statements ? statementTablesHtml(statements, labels) : "";
    const missing = report.unavailable.length
      ? `<div class="card-note"><span class="strong">${escapeHtml(
          labels.unavailable,
        )}</span> · ${escapeHtml(missingFieldLabel(report, labels))}${
          labels.unavailableHint
            ? `<div class="muted" style="margin-top:2px">${escapeHtml(labels.unavailableHint)}</div>`
            : ""
        }</div>`
      : "";
    sections.push(
      card({
        id: "financials",
        title: labels.financials,
        badge: `${financials.length}`,
        body: `${table}${details}${missing}`,
      }),
    );
  }

  // —— 商业模式认知（M1 移植） ——
  if (report.businessModel && labels.businessModel) {
    const bm = report.businessModel;
    toc.push({ id: "business-model", label: labels.businessModel });
    const rows: { label: string; value: string }[] = [
      { label: "生意类型", value: bm.label },
      { label: "可理解性", value: bm.understandability },
    ];
    sections.push(
      card({
        id: "business-model",
        title: labels.businessModel,
        badge: bm.business_type,
        body: [
          bm.one_liner ? `<p>${escapeHtml(bm.one_liner)}</p>` : "",
          `<div class="table-wrap"><table class="kv"><tbody>${rows
            .map(
              (r) =>
                `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                  r.value,
                )}</td></tr>`,
            )
            .join("")}</tbody></table></div>`,
          ...bm.evidence.map((e) => `<p>${escapeHtml(e)}</p>`),
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  // —— 护城河财务代理评级（M5 移植） ——
  if (report.moat && labels.moat) {
    const mo = report.moat;
    toc.push({ id: "moat", label: labels.moat });
    const rows: { label: string; value: string }[] = [];
    rows.push({ label: "宽度评级", value: mo.width_label });
    rows.push({ label: "代理评分", value: `${mo.score} / 100` });
    const signals = mo.signals.length
      ? `<ul class="list">${mo.signals.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
      : "";
    const sources = mo.sources.length
      ? `<ul class="list">${mo.sources.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
      : "";
    sections.push(
      card({
        id: "moat",
        title: labels.moat,
        badge: mo.width_label,
        body: [
          `<div class="table-wrap"><table class="kv"><tbody>${rows
            .map(
              (r) =>
                `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                  r.value,
                )}</td></tr>`,
            )
            .join("")}</tbody></table></div>`,
          signals,
          sources,
          mo.summary ? `<p>${escapeHtml(mo.summary)}</p>` : "",
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  // —— 财务质量（M2 移植） ——
  if (report.financialQuality && labels.financialQuality) {
    const q = report.financialQuality;
    toc.push({ id: "quality", label: labels.financialQuality });
    const rows: { label: string; value: string }[] = [];
    if (q.quality_score !== null)
      rows.push({ label: "综合评分", value: `${q.quality_score} / 100` });
    if (q.roe_latest !== null) rows.push({ label: "ROE", value: `${q.roe_latest}%` });
    if (q.net_margin !== null) rows.push({ label: "净利率", value: `${q.net_margin}%` });
    if (q.gross_margin !== null) rows.push({ label: "毛利率", value: `${q.gross_margin}%` });
    if (q.debt_to_assets !== null)
      rows.push({ label: "资产负债率", value: `${q.debt_to_assets}%` });
    if (q.ocf_to_np !== null) rows.push({ label: "经营现金流/净利", value: `${q.ocf_to_np}` });
    const signals = q.signals.length
      ? `<ul class="list">${q.signals.map((s) => `<li>${escapeHtml(s.label)}</li>`).join("")}</ul>`
      : "";
    sections.push(
      card({
        id: "quality",
        title: labels.financialQuality,
        badge: q.tier,
        body: [
          rows.length
            ? `<div class="table-wrap"><table class="kv"><tbody>${rows
                .map(
                  (r) =>
                    `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                      r.value,
                    )}</td></tr>`,
                )
                .join("")}</tbody></table></div>`
            : "",
          q.summary ? `<p>${escapeHtml(q.summary)}</p>` : "",
          signals,
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  // —— 成长性（M3 移植） ——
  if (report.growth && labels.growth) {
    const g = report.growth;
    toc.push({ id: "growth", label: labels.growth });
    const rows: { label: string; value: string }[] = [];
    if (g.growth_estimate !== null)
      rows.push({ label: "营收同比", value: `${g.growth_estimate.toFixed(1)}%` });
    if (g.profit_growth !== null)
      rows.push({ label: "净利同比", value: `${g.profit_growth.toFixed(1)}%` });
    sections.push(
      card({
        id: "growth",
        title: labels.growth,
        body: [
          rows.length
            ? `<div class="table-wrap"><table class="kv"><tbody>${rows
                .map(
                  (r) =>
                    `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                      r.value,
                    )}</td></tr>`,
                )
                .join("")}</tbody></table></div>`
            : "",
          g.summary ? `<p>${escapeHtml(g.summary)}</p>` : "",
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  if (report.normalizedGrowth && labels.normalizedGrowth) {
    const ng = report.normalizedGrowth;
    toc.push({ id: "normalized-growth", label: labels.normalizedGrowth });
    const rows: { label: string; value: string }[] = [];
    if (ng.eps_cagr !== null)
      rows.push({ label: "每股收益 CAGR", value: `${ng.eps_cagr.toFixed(1)}%` });
    if (ng.avg_roe !== null)
      rows.push({ label: "长期 ROE 均值", value: `${ng.avg_roe.toFixed(1)}%` });
    if (ng.periods > 0) rows.push({ label: "年报期数", value: `${ng.periods}` });
    sections.push(
      card({
        id: "normalized-growth",
        title: labels.normalizedGrowth,
        body: [
          rows.length
            ? `<div class="table-wrap"><table class="kv"><tbody>${rows
                .map(
                  (r) =>
                    `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                      r.value,
                    )}</td></tr>`,
                )
                .join("")}</tbody></table></div>`
            : "",
          ng.summary ? `<p>${escapeHtml(ng.summary)}</p>` : "",
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  if (report.governance && labels.governance) {
    const gov = report.governance;
    toc.push({ id: "governance", label: labels.governance });
    const levelLabel =
      gov.level === "high"
        ? "高"
        : gov.level === "medium"
          ? "中"
          : gov.level === "low"
            ? "低"
            : "未知";
    const rows: { label: string; value: string }[] = [];
    if (gov.pledge_ratio !== null)
      rows.push({ label: "股权质押比例", value: `${(gov.pledge_ratio * 100).toFixed(1)}%` });
    if (gov.top10_ratio !== null)
      rows.push({ label: "前十大股东持股", value: `${(gov.top10_ratio * 100).toFixed(1)}%` });
    rows.push({ label: "治理风险等级", value: levelLabel });
    sections.push(
      callout({
        id: "governance",
        title: labels.governance,
        tone: gov.level === "high" ? "warning" : "neutral",
        icon: "info",
        body: [
          rows.length
            ? `<div class="table-wrap"><table class="kv"><tbody>${rows
                .map(
                  (r) =>
                    `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                      r.value,
                    )}</td></tr>`,
                )
                .join("")}</tbody></table></div>`
            : "",
          gov.summary ? `<p>${escapeHtml(gov.summary)}</p>` : "",
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  toc.push({ id: "peers", label: labels.peers });
  sections.push(
    card({
      id: "peers",
      title: labels.peers,
      badge: report.peers.length ? `${report.peers.length}` : undefined,
      body: dataTable({
        head: [
          { label: labels.symbolColumn },
          { label: labels.peerName },
          { label: labels.current, numeric: true },
          { label: changeLabel, numeric: true },
        ],
        rows: report.peers.map((peer) => {
          const change =
            peer.changePercent === undefined
              ? `<span class="muted">${escapeHtml(peer.error ?? "—")}</span>`
              : `<span class="${direction(peer.changePercent)}">${escapeHtml(
                  signedPercent(peer.changePercent),
                )}</span>`;
          return [
            `<span class="mono strong">${escapeHtml(peer.symbol)}</span>`,
            escapeHtml(localizedPeerName(peer)),
            formatNumber(peer.price),
            change,
          ];
        }),
        empty: labels.noPeers,
      }),
    }),
  );

  toc.push({ id: "valuation", label: labels.valuation });
  if (report.valuation) {
    const valuation = report.valuation;
    const assumptions = valuation.assumptions.length
      ? `<ul class="list">${valuation.assumptions
          .map((item) => `<li>${escapeHtml(item)}</li>`)
          .join("")}</ul>`
      : `<p class="muted">—</p>`;
    sections.push(
      card({
        id: "valuation",
        title: labels.valuation,
        body: [
          `<div class="card-note">${escapeHtml(labels.heuristic)}</div>`,
          valuationChart(report, labels),
          propGrid([
            { label: labels.current, value: escapeHtml(formatNumber(price)) },
            { label: labels.low, value: escapeHtml(formatNumber(valuation.low)) },
            { label: labels.mid, value: escapeHtml(formatNumber(valuation.mid)) },
            { label: labels.high, value: escapeHtml(formatNumber(valuation.high)) },
          ]),
          detailsBlock({
            summary: labels.assumptions,
            body: assumptions,
            aside: badge(`${valuation.assumptions.length}`, "neutral"),
          }),
          valuation.caveat
            ? callout({
                title: labels.caveat,
                tone: "info",
                icon: "info",
                body: `<p>${escapeHtml(valuation.caveat)}</p>`,
              })
            : "",
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  } else {
    sections.push(
      card({
        id: "valuation",
        title: labels.valuation,
        body: `<div class="empty">${escapeHtml(labels.noValuation)}</div>`,
      }),
    );
  }

  // —— 内在价值估算（M4 移植） ——
  if (report.intrinsicValue && labels.intrinsicValue) {
    const iv = report.intrinsicValue;
    toc.push({ id: "intrinsic", label: labels.intrinsicValue });
    const rows: { label: string; value: string }[] = [];
    if (iv.dcf !== null) rows.push({ label: "DCF", value: formatNumber(iv.dcf) });
    if (iv.graham_number !== null)
      rows.push({ label: "格雷厄姆数", value: formatNumber(iv.graham_number) });
    if (iv.relative_median_pe !== null)
      rows.push({ label: "相对中位 PE", value: formatNumber(iv.relative_median_pe) });
    if (iv.pb_band !== null) rows.push({ label: "PB 带", value: formatNumber(iv.pb_band) });
    if (iv.ddm !== null) rows.push({ label: "DDM", value: formatNumber(iv.ddm) });
    const fair = iv.fair_value;
    sections.push(
      card({
        id: "intrinsic",
        title: labels.intrinsicValue,
        body: [
          fair
            ? propGrid([
                { label: labels.low, value: escapeHtml(formatNumber(fair.low)) },
                { label: labels.mid, value: escapeHtml(formatNumber(fair.mid)) },
                { label: labels.high, value: escapeHtml(formatNumber(fair.high)) },
              ])
            : "",
          rows.length
            ? `<div class="table-wrap"><table class="kv"><tbody>${rows
                .map(
                  (r) =>
                    `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                      r.value,
                    )}</td></tr>`,
                )
                .join("")}</tbody></table></div>`
            : "",
          iv.note ? `<p>${escapeHtml(iv.note)}</p>` : "",
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  // —— 市场情绪分位（M7 移植） ——
  if (report.marketSentiment && labels.marketSentiment) {
    const ms = report.marketSentiment;
    toc.push({ id: "sentiment", label: labels.marketSentiment });
    const rows: { label: string; value: string }[] = [];
    if (ms.pe_percentile !== null) rows.push({ label: "PE 分位", value: `${ms.pe_percentile}%` });
    if (ms.pb_percentile !== null) rows.push({ label: "PB 分位", value: `${ms.pb_percentile}%` });
    if (ms.pe_median !== null) rows.push({ label: "PE 中位", value: formatNumber(ms.pe_median) });
    if (ms.pb_median !== null) rows.push({ label: "PB 中位", value: formatNumber(ms.pb_median) });
    sections.push(
      card({
        id: "sentiment",
        title: labels.marketSentiment,
        badge: ms.state,
        body: [
          rows.length
            ? `<div class="table-wrap"><table class="kv"><tbody>${rows
                .map(
                  (r) =>
                    `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                      r.value,
                    )}</td></tr>`,
                )
                .join("")}</tbody></table></div>`
            : "",
          ms.note ? `<p>${escapeHtml(ms.note)}</p>` : "",
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  toc.push({ id: "news", label: labels.news });
  sections.push(
    card({
      id: "news",
      title: labels.news,
      badge: report.news.length ? `${report.news.length}` : undefined,
      body: report.news.length
        ? `<ul class="list-plain">${report.news
            .map(
              (item) =>
                `<li><a href="${escapeHtml(item.url)}" rel="noreferrer" target="_blank">${escapeHtml(
                  item.title,
                )}</a>${item.publishedAt ? ` ${badge(item.publishedAt)}` : ""}</li>`,
            )
            .join("")}</ul>`
        : `<div class="empty">${escapeHtml(labels.noNews)}</div>`,
    }),
  );

  // —— 安全边际（M8 移植） ——
  if (report.safetyMargin && labels.safetyMargin) {
    const m = report.safetyMargin;
    toc.push({ id: "safety-margin", label: labels.safetyMargin });
    const rows: { label: string; value: string }[] = [];
    if (m.buy_zone !== null) rows.push({ label: "买点参考", value: formatNumber(m.buy_zone) });
    if (m.sell_zone !== null) rows.push({ label: "卖点参考", value: formatNumber(m.sell_zone) });
    if (m.discount !== null) rows.push({ label: "安全边际折扣", value: `${m.discount}%` });
    sections.push(
      card({
        id: "safety-margin",
        title: labels.safetyMargin,
        badge: m.mos_state,
        body: [
          rows.length
            ? `<div class="table-wrap"><table class="kv"><tbody>${rows
                .map(
                  (r) =>
                    `<tr><th scope="row">${escapeHtml(r.label)}</th><td class="num">${escapeHtml(
                      r.value,
                    )}</td></tr>`,
                )
                .join("")}</tbody></table></div>`
            : "",
          m.note ? `<p>${escapeHtml(m.note)}</p>` : "",
        ]
          .filter(Boolean)
          .join(""),
      }),
    );
  }

  if (report.risks.length) {
    toc.push({ id: "risks", label: labels.risks });
    sections.push(
      callout({
        id: "risks",
        title: labels.risks,
        tone: "warning",
        icon: "warning",
        body: `<ul class="list">${report.risks
          .map((risk) => `<li>${escapeHtml(risk)}</li>`)
          .join("")}</ul>`,
      }),
    );
  }

  // —— 结构化风险清单（M9 移植） ——
  if (report.riskItems?.length && labels.riskItems) {
    toc.push({ id: "risk-items", label: labels.riskItems });
    sections.push(
      card({
        id: "risk-items",
        title: labels.riskItems,
        badge: `${report.riskItems.length}`,
        body: `<ul class="list">${report.riskItems
          .map(
            (r) =>
              `<li>${r.veto ? '<span class="strong">⚠️ 否决项</span> · ' : ""}${escapeHtml(
                r.title,
              )}${r.detail ? ` — ${escapeHtml(r.detail)}` : ""}</li>`,
          )
          .join("")}</ul>`,
      }),
    );
  }

  if (report.news.length) {
    toc.push({ id: "sources", label: labels.sources });
    sections.push(
      card({
        id: "sources",
        title: labels.sources,
        body: `<ul class="list">${report.news
          .map(
            (item) =>
              `<li><a href="${escapeHtml(item.url)}" rel="noreferrer" target="_blank">${escapeHtml(
                item.url,
              )}</a></li>`,
          )
          .join("")}</ul><p class="muted">${escapeHtml(labels.disclaimer)}</p>`,
      }),
    );
  }

  const colophon = `<footer class="colophon"><div>${escapeHtml(
    labels.colophon,
  )}</div><div>${escapeHtml(`${report.symbolCode} · ${stamp}`)}</div></footer>`;

  return agentHtmlDocument({
    title: report.title,
    lang: locale,
    header,
    actions,
    toc,
    tocTitle: labels.toc,
    body: `${statRow(stats)}${summaryCallout(report, labels)}${sections.join("")}${colophon}`,
    markdown: reportMarkdown(report, labels, stamp),
  });
}
