# R9AIHub 对比分析与灵悟借鉴建议

> 更新时间：2026-12-08
> 分析对象：`https://r9aihub.com`（R9 资产配置研习社 · 投资星链；私有工作台 `https://agent.r9aihub.com`）
> 对照项目：LingWu（灵悟）
> 证据来源：公开页面 `r9aihub.com`、`/universe`、`/holder-sense`、`/dushu`、`/licai` 的实时抓取内容；本仓库 `apps/mobile/src/agent-market.ts`、`skill-catalog.ts`。抓取日期 2026-12-08。

## 1. 先说结论

R9AIHub 是个人投资者向的「**读数 + 场景**」型网站，和灵悟「个人投研智能体」的定位高度重叠，但产品形态完全不同：

- R9AIHub 用 **8 个真实投资问题（场景）+ 4 个免登录「星链」工具** 做入口，回答的是「我该关心什么、这些数字和我有什么关系」。
- 灵悟用 **智能体广场（可导入的公开智能体）+ 技能市场 + 对话** 做入口，回答的是「帮我把这件事做完」。

**结论：R9AIHub 的「场景」不适合照搬成功能页，但非常适合做成灵悟智能体广场里的内置智能体。** 它最有价值的不是功能本身，而是三样可复用的东西：

1. **场景即智能体**：8 个场景每一个都边界清晰、只解决一个真实问题，天然就是一个「人设 + 任务」的智能体。
2. **读数型输出契约**：每条读数额外给出「**它不能说明什么**」+ 小白版/专业版双层解释 + 数据来源与截止时间。这是一套很强的信任与合规话术，可直接写进灵悟智能体的 instructions。
3. **三条站规**（见第 3 节），是一份现成的、个人投资者听得懂的「不荐股、说人话、承认不确定」承诺，与灵悟《PRD-灵悟-主动服务与信任架构》方向一致，可作为一整个「R9 读数系列」智能体的统一人设基线。

## 2. R9AIHub 的左侧功能全貌

首页导航为「首页 / 问 R9 / 场景」三段。核心是「全部场景 · 8 个真实投资问题」，另有 4 个免登录星链工具、一个市场情绪温度计，以及登录后给投顾/老用户的「完整工具地图（94 模块）」。

### 2.1 八个场景（`/`，卡片式入口）

| 场景 | 一句话副标题 | 解决的问题 |
| --- | --- | --- |
| 第一笔钱 | 三分钟配置 | 我第一笔钱该怎么放 |
| 市场温度 | 情绪与复盘 | 现在市场什么温度 |
| 选基金 | 诊断与选品 | 帮我选一只基金（诊断 · 对比 · 穿透） |
| 持仓穿透 | 重仓白话地图 | 看看我的持仓（重仓 · 风格 · 风险） |
| 回撤应对 | 先理解，再决定 | 我亏了，要不要割肉 |
| 定投检查 | 真实净值回测 | 我这样定投还继续吗 |
| 期限匹配 | 一年后的用钱计划 | 这笔钱多久不用，该配多久的 |
| 家人沟通 | 把投资讲清楚 | 怎么把投资讲给家人听 |

### 2.2 免登录「星链」工具（4 个，可体验）

| 工具 | 路径 | 形态 |
| --- | --- | --- |
| 平行宇宙 | `/universe` | 输入基金 + 买入时间，基于真实净值做**反事实回放**（「另外三个宇宙里的你」）；可开「宇宙简报」每日盯梢 |
| 持有旅程 | `/holder-sense` | 输入基金 + 买入日期，还原**持有体验**（赚了多少、最难的时候、钱现在在哪） |
| 读数 | `/dushu` | 每日**市场读数**：每张卡只回答一个问题，含「它不能说明什么」、双层解释、来源与日期 |
| 理财星链 | `/licai` | 净值化理财**波动地图**：六格地图定位产品、五个节点讲清「理财为什么会跌」 |

### 2.3 其它组件

- **市场情绪温度计**：0–100°，标注「恐慌 / 狂热」，由分位合成（首页示例显示 47°C · 常温）。
- **问 R9**：对话入口，预设问题如「我亏了，要不要割肉？」「现在市场什么温度？」「帮我选基金」。
- **投资顾问 / 老用户入口**：登录后进入「完整工具地图（94 模块）」——面向投顾/FTA 的专业层。

## 3. 三条站规（最值得借鉴的产品契约）

R9AIHub 在多个页面重复声明同一套承诺，建议灵悟「读数系列」智能体沿用：

1. **纯读数，无建议。** 只呈现事实与历史，不出现「买 / 卖 / 推荐」字样，主意你自己拿。
2. **人话优先，专业兜底。** 每条读数先给一句人话，专业口径永远可查、可核对（小白版 / 专业版双层解释）。
3. **承认不确定性。** 市场像天气，不预报暴雨，只教你带伞（每条读数都带「**它不能说明什么**」）。

## 4. 灵悟现状（对照基准）

- **智能体广场**：`BUILTIN_MARKET_AGENTS`（[agent-market.ts](../apps/mobile/src/agent-market.ts)）是官方内置的公开智能体，以「可导入卡片」展示，导入后克隆为用户自己的智能体；分类为「市场分析 / 估值建模 / 投行与交易 / 运营与合规 / 研究与辩论 / 决策 / 伙伴」。现有内置智能体以**分析师人格**为主（技术面、基本面、新闻政策、情绪、游资、解禁、业绩点评、研究员、风险辩手、决策者、跟踪监控等）。
- **技能市场**：`skill-catalog.ts`（[skill-catalog.ts](../apps/mobile/src/skill-catalog.ts)）已接入 `skills/r9hub` 全部 64 个技能，作者统一署名 `@R9Hub`，`homepage: https://r9aihub.com`。
- **入口**：功能页集中在「能力与市场」（`agentSpace.connectApps`），技能与智能体同页分区展示。

**关键差异**：灵悟内置智能体偏「专业分析师」，R9AIHub 的场景偏「个人投资者向导」。两者互补——新增一批**面向个人投资者的向导型智能体**，正好补上灵悟内置市场里缺的一环。

## 5. 借鉴建议：把 8 个场景 + 4 个星链工具做成内置智能体

建议在 `BUILTIN_MARKET_AGENTS` 中新增 **12 个内置智能体**（一场景一智能体），全部沿用 R9 三条站规作为人设基线，技能优先引用已接入的 `skills/r9hub/*`（目录 id 即文件夹名）。

| # | R9 场景 / 工具 | 建议智能体（id / 名称） | 分类 | 建议技能（`skills/r9hub/*`，可补充根技能） |
| --- | --- | --- | --- | --- |
| 1 | 第一笔钱 | `first-money-planner` · 第一笔钱配置师 | decision | china-financial-plan、fund-advisor-assistant |
| 2 | 市场温度 | `market-temperature-reader` · 市场温度读数员 | market-analysis | wind-index-dashboard、daily-market-hotspot、fund-market-volatility-script |
| 3 | 选基金 | `fund-picker` · 基金选品官 | market-analysis | fund-diagnosis-3.10、fund-active-research、private-fund-evaluation |
| 4 | 持仓穿透 | `portfolio-lookthrough` · 持仓穿透师 | market-analysis | post-investment-companion、r9-opc-research-portfolio |
| 5 | 回撤应对 | `drawdown-companion` · 回撤陪跑员 | research-debate | drawdown-client-playbook |
| 6 | 定投检查 | `dca-checker` · 定投体检师 | valuation-modeling | fund-market-volatility-script、active-fund-rebalancing-validation、alphagbm-bps-backtest |
| 7 | 期限匹配 | `horizon-matcher` · 期限匹配规划师 | decision | china-financial-plan、financial-plan |
| 8 | 家人沟通 | `investing-translator` · 投资翻译官 | partners | human-writing、r9-wm-assistant、fund-advisor-strategy |
| 9 | 平行宇宙 | `whatif-replayer` · 平行宇宙回放师 | research-debate | active-fund-rebalancing-validation、alphagbm-bps-backtest、fund-market-volatility-script |
| 10 | 持有旅程 | `holder-journey` · 持有旅程还原师 | market-analysis | post-investment-companion、fund-manager-deep-research |
| 11 | 读数 | `market-reading` · 市场读数员 | market-analysis | daily-market-hotspot、wind-index-dashboard、macro-rates-monitor |
| 12 | 理财星链 | `wealth-product-reader` · 理财产品解读师 | market-analysis | bond-plus-fund-evaluation、private-fund-evaluation、bond-plus-tracker |

> 技能 id 以 `skill-catalog.ts` 中已存在的 id 为准；上表为建议映射，实施前需逐一核对是否存在、是否需要补充未接入的技能。

### 5.1 instructions 建议统一采用「读数型输出契约」

每个新智能体的 `instructions` 建议包含：

1. **角色**：只做一件事（对应场景），先反问缺的参数（如基金代码、买入日期、金额）。
2. **取值**：先取数再结论（净值/指数/利率等），标注**数据来源与截止时间**。
3. **输出结构**：一句人话结论 → 关键读数（含分位/变化）→ **它不能说明什么** → 小白版 / 专业版双层解释。
4. **红线**：不出现「买 / 卖 / 推荐」，不预测涨跌；不确定处明确标注缺失。

这套结构既解决合规，又天然对上了灵悟已有的「主动服务与信任架构」方向。

## 6. 其它可借鉴的产品功能

1. **免登录体验**（4 个星链工具）→ 灵悟已有分享页（share-page），可把「平行宇宙 / 读数」等做成**免登录可看的分享页**，降低拉新门槛。
2. **温度计 / 分位读数**→ 灵悟已有市场简报与行情能力，可在首页/市场简报里补一个「市场温度（0–100°）」读数卡，复用现有数据。
3. **反事实回放**（平行宇宙）→ 灵悟有行情与组合数据，可实现「如果没卖 / 换成另一种配法会怎样」的净值回放，作为高传播性功能。
4. **「它不能说明什么」的双面说明**→ 建议作为所有行情/简报类产物的统一模板，克制、可核对。
5. **投顾 / 老用户「工具地图（94 模块）」**→ 对应灵悟可做**分层能力**：普通用户看场景智能体，进阶用户开放更专业的模块化能力。
6. **统一署名** → 新智能体如源于 R9 方法论，建议沿用 `@R9Hub` 署名与 `homepage`，与技能市场保持一致。

## 7. 实施建议与风险

- **去重**：灵悟已有模板智能体（如「复盘组合收益与风险暴露」「给公司列一份风险清单」）与部分场景重叠，新增前先核对 [agent-market.ts](../apps/mobile/src/agent-market.ts) 与模板清单，避免重复。
- **粒度**：一场景一智能体，不合并；每个智能体只回答一个真实问题（沿用 R9 的卡片原则）。
- **合规**：统一「纯读数、不荐股、承认不确定」话术，输出留存来源与时间。
- **数量上限**：服务端对用户自建智能体有 20 个上限，但**内置智能体不占用户额度**（导入才计入），新增内置条目不受该限制。
- **工作量评估**：以「新增 BUILTIN_MARKET_AGENTS 条目 + 对应 instructions + i18n」为主，无需改动市场机制本身。

## 8. 落地范围（已确认 2026-12-08）

经与用户确认，本轮范围如下：

**A. 智能体广场新增 6 个内置智能体（署名 `@灵悟`）——只取「与现有供给零重叠」的场景**

| # | 智能体（建议 id / 名称） | 分类 | 参考技能（`skills/r9hub/*`） |
| --- | --- | --- | --- |
| 1 | `first-money-planner` · 第一笔钱配置师 | decision | china-financial-plan、fund-advisor-assistant |
| 2 | `dca-checker` · 定投体检师 | valuation-modeling | fund-market-volatility-script、active-fund-rebalancing-validation |
| 3 | `horizon-matcher` · 期限匹配规划师 | decision | china-financial-plan、financial-plan |
| 4 | `investing-translator` · 投资翻译官（家人沟通） | partners | human-writing、r9-wm-assistant |
| 5 | `wealth-product-reader` · 理财产品解读师（理财星链） | market-analysis | bond-plus-fund-evaluation、private-fund-evaluation、bond-plus-tracker |
| 6 | `holder-journey` · 持有旅程还原师 | market-analysis | post-investment-companion、fund-manager-deep-research |

**B. 高传播功能走免登录分享页（不做成智能体）**

- 平行宇宙（反事实回放）→ 免登录分享页（复用 share-page）。

**C. 本轮跳过**

- 与现有供给重叠的 5 项：市场温度、选基金、持仓穿透、回撤应对、读数。
  - 其中「读数」与灵悟已有「市场简报」重叠，本轮不做；如后续仍需要，可改走分享页形态。

**D. 署名与合规**

- 新智能体统一署名 `@灵悟`。
- 统一沿用 R9 三条站规与「读数型输出契约」作为 instructions 基线。

## 9. 变更记录

- 2026-12-08：新建本文档，完成对 `r9aihub.com` 左侧功能（8 场景 + 4 星链工具）的抓取与灵悟智能体广场机制的对照，给出「场景 → 内置智能体」映射建议。
- 2026-12-08：与用户确认落地范围——新增 6 个无重叠内置智能体（署名 @灵悟）、平行宇宙走分享页、重叠 5 项本轮跳过。
- 2026-12-08：按用户要求把确认范围收敛为可执行 PRD → [PRD-R9AIHub场景智能体.md](./PRD-R9AIHub场景智能体.md)。
