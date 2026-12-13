/**
 * 内置智能体的身份三元组（供服务端做 `marketSource` 懒回填）。
 *
 * 从智能体市场导入内置智能体时（`capability-hub` → `createAgentFromTemplate`），
 * 会把该智能体面向市场的简介（`BuiltinMarketAgent.detail`）写进用户 Agent 的
 * `role` 字段。因此这里的 `role` 保存的正是**用户数据里 `AgentDefinition.role`
 * 的实际取值**，服务端据此在 `GET /api/agent-space` 时按「name + role」精确匹配
 * 存量 Agent，回填它们缺失的 `marketSource`。
 *
 * 该清单必须与 `apps/mobile/src/agent-market.ts` 的 `BUILTIN_MARKET_AGENTS`
 * 保持一致：`id` / `name` 逐项相同，`role` 取该条目的 `detail`（而非卡片上展示的
 * 简短角色名）。服务端无法直接读取移动端的模块，故在此显式列出。
 */
export interface BuiltinAgentKey {
  id: string;
  name: string;
  /** 与导入后 `AgentDefinition.role` 一致（即 `BUILTIN_MARKET_AGENTS[].detail`）。 */
  role: string;
}

export const BUILTIN_AGENT_KEYS: readonly BuiltinAgentKey[] = [
  {
    id: "market-analyst",
    name: "技术分析师",
    role: "用均线、MACD、RSI 等技术指标拆解 A 股走势，识别支撑阻力与量价信号。",
  },
  {
    id: "fundamentals-analyst",
    name: "基本面分析师",
    role: "拆解财务三表与盈利质量，评估公司基本面与估值合理性。",
  },
  {
    id: "news-analyst",
    name: "新闻与政策分析师",
    role: "追踪新闻与政策动态，评估事件对标的与市场的实际影响。",
  },
  {
    id: "social-media-analyst",
    name: "市场情绪分析师",
    role: "捕捉市场情绪与舆论热度，识别情绪拐点与一致性风险。",
  },
  {
    id: "policy-analyst",
    name: "政策分析师",
    role: "解读产业与监管政策，评估政策对标的与行业的潜在影响。",
  },
  {
    id: "hot-money-tracker",
    name: "游资与资金流追踪师",
    role: "追踪游资与主力资金动向，判断短期资金博弈与题材持续性。",
  },
  {
    id: "lockup-watcher",
    name: "解禁与减持监控师",
    role: "监控限售解禁与大股东减持，评估供给端压力对股价的影响。",
  },
  {
    id: "earnings-reviewer",
    name: "业绩点评分析师",
    role: "财报发布后第一时间做差异分析，解读超预期或低于预期的原因。",
  },
  {
    id: "market-researcher",
    name: "行业研究员",
    role: "梳理行业竞争格局与产业链，输出可比分析与标的短名单。",
  },
  {
    id: "model-builder",
    name: "财务建模师",
    role: "构建 DCF/LBO/三表联动模型，输出带敏感性分析的估值区间。",
  },
  {
    id: "china-finance-analyst",
    name: "中国金融分析师",
    role: "覆盖 A 股金融数据、估值建模与特色指标的全能金融分析。",
  },
  {
    id: "fund-admin",
    name: "基金行政分析师",
    role: "处理基金净值核算、估值与财务对账的行政管理。",
  },
  {
    id: "investment-banking",
    name: "投资银行分析师",
    role: "承接 A 股并购重组与资本市场交易的估值与结构设计。",
  },
  {
    id: "operations-analyst",
    name: "运营合规分析师",
    role: "负责客户尽职调查、身份验证与反洗钱合规审查。",
  },
  {
    id: "private-equity",
    name: "私募股权分析师",
    role: "覆盖私募股权投资标的筛选、尽调、估值与退出路径。",
  },
  {
    id: "wealth-management",
    name: "财富管理分析师",
    role: "为高净值客户提供资产配置、组合与财富规划建议。",
  },
  {
    id: "valuation-reviewer",
    name: "估值审核分析师",
    role: "审核被投公司估值方法与参数，编制 LP 估值报告。",
  },
  {
    id: "statement-auditor",
    name: "对账单审计师",
    role: "把关 LP 对账单的余额、现金流与分配准确性。",
  },
  {
    id: "month-end-closer",
    name: "月末结账分析师",
    role: "处理月末应计、滚存与差异分析，确保结账准确完整。",
  },
  {
    id: "gl-reconciler",
    name: "总账对账分析师",
    role: "核对总账与子账，识别差异并输出调节建议。",
  },
  {
    id: "kyc-screener",
    name: "KYC 合规审查师",
    role: "执行客户尽调、制裁筛查与反洗钱风险评级。",
  },
  {
    id: "meeting-prep",
    name: "客户会议预备分析师",
    role: "为客户会议准备持仓、市场与待办事项的简报包。",
  },
  {
    id: "pitch-agent",
    name: "投标书分析师",
    role: "制作并购推介材料，含估值、买方建议与交易时间表。",
  },
  {
    id: "lseg-analyst",
    name: "LSEG 市场分析师",
    role: "基于 LSEG 平台数据做跨资产类别的金融市场分析。",
  },
  {
    id: "spglobal-analyst",
    name: "S&P Global 分析师",
    role: "基于 S&P Capital IQ 平台数据提供权威金融分析。",
  },
  {
    id: "bull-researcher",
    name: "牛市研究员",
    role: "构建看多论点，强调增长与催化，反驳空方担忧。",
  },
  {
    id: "bear-researcher",
    name: "熊市研究员",
    role: "构建看空论点，强调风险与负面指标，反驳多方乐观。",
  },
  {
    id: "aggressive-debator",
    name: "激进风险分析师",
    role: "主张高回报机会，用涨停、游资与情绪催化反驳保守派。",
  },
  {
    id: "conservative-debator",
    name: "保守风险分析师",
    role: "以资产保护为先，审视集中度、回撤与安全边际。",
  },
  {
    id: "neutral-debator",
    name: "中立风险分析师",
    role: "以平衡视角权衡收益与风险，调和激进与保守分歧。",
  },
  {
    id: "research-manager",
    name: "研究经理",
    role: "统筹多空辩论，输出明确评级与可执行的投资计划。",
  },
  {
    id: "portfolio-manager",
    name: "组合经理",
    role: "综合风险辩论，输出最终评级与含仓位管理的组合决策。",
  },
  {
    id: "trader",
    name: "交易员",
    role: "把投资计划转化为含入场价、止损与仓位的交易方案。",
  },
  {
    id: "quality-gate",
    name: "数据质量审核员",
    role: "审核分析师报告的完整性与数据时效，给出可信度评级。",
  },
  {
    id: "investor-profile",
    name: "投资者画像智能体",
    role: "按学历/风格/能力圈评估可理解性，生成个性化风险与仓位参数。",
  },
  {
    id: "business-model",
    name: "商业模式认知智能体",
    role: "排他性生意类型分类 + 能力圈可理解性评级，为估值路由定调。",
  },
  {
    id: "financial-quality",
    name: "财务质量智能体",
    role: "ROE+杜邦/稳定性/现金流/杠杆/造假信号五维财务质量评估。",
  },
  {
    id: "growth-reinvestment",
    name: "成长与再投资智能体",
    role: "历史增速 + 再投资质量（ROE vs WACC）+ 景气度评级。",
  },
  {
    id: "valuation-engine",
    name: "估值引擎智能体",
    role: "按生意类型路由多估值方法，交叉验证并产出内在价值区间。",
  },
  {
    id: "moat",
    name: "护城河智能体",
    role: "护城河来源/宽度/持久性/侵蚀五类定性+财务代理评级。",
  },
  {
    id: "governance",
    name: "治理与资本配置智能体",
    role: "分红代理 + 治理事件 + 资本配置质量的定性治理评估。",
  },
  {
    id: "price-sentiment",
    name: "价格与情绪智能体",
    role: "估值历史分位 + 股债性价比 + 情绪叠加的市场位置评估。",
  },
  {
    id: "safety-margin",
    name: "安全边际智能体",
    role: "格雷厄姆式要求折扣与买卖区间，按确定性分级计算。",
  },
  {
    id: "risk-veto",
    name: "风险与否决智能体",
    role: "红队批判：三个关键假设 + 永久损失路径 + 一票否决。",
  },
  {
    id: "decision-output",
    name: "决策输出智能体",
    role: "五维评分卡 + 结论档位 + 仓位建议的最终投资决策。",
  },
  {
    id: "tracking-monitor",
    name: "跟踪监控智能体",
    role: "生成卖出触发/验证点/风险项的持有期监控规则清单。",
  },
  {
    id: "dividend-analyst",
    name: "红利策略分析师",
    role: "分析高股息与红利资产的可持续派息，识别分红陷阱与估值分位。",
  },
];

/**
 * 按「名称 + role」精确匹配内置智能体，返回 `builtin:<id>` 形式的来源标记。
 *
 * 用于存量数据的 `marketSource` 懒回填：用户改过名字（或 role）的存量 Agent
 * 匹配不上，保持原样（不受定向锁定影响，可接受）。匹配不到时返回 `undefined`。
 */
export function builtinMarketSourceFor(name: string, role: string): string | undefined {
  const match = BUILTIN_AGENT_KEYS.find((key) => key.name === name && key.role === role);
  return match ? `builtin:${match.id}` : undefined;
}
