# PRD：灵悟金融预测板块 —— 预测台（Forecast Desk）· 快慢双系统 · 概率校准 · Point-in-Time 复盘

> 版本：v1.0 ｜ 日期：2026-12-18 ｜ 状态：待评审（本文档所有需求均为「规划中」）
> 输入：① X 帖文与 DMind Kairos 官方文档（`https://dmind.ai/docs/kairos`、回测报告 `https://dmind.ai/kairos/evaluation/backtest`）；② 微信公众号文章《Samaya：金融 Agent 的财报预测能否胜过华尔街？》（AI Engineer 演讲精编，主讲 Ashwin Paranjape）
> 关联文档：[标的底座与四段流转](PRD-灵悟-标的底座与四段流转.md)、[从投研助手到盯盘的同事](PRD-产品优化-从投研助手到盯盘的同事.md)、[个人投研智能体 PRD](PRD-LingWu-个人投研智能体.md)、[主动服务与信任架构](PRD-灵悟-主动服务与信任架构.md)、[任务目标提醒](PRD-任务目标提醒.md)、[8P 进化](PRD-灵悟-个人投研智能体-8P进化.md)

---

## 0. 一页结论

| 问题 | 结论 |
| --- | --- |
| 两个外部项目分别在讲什么 | **Kairos（DMind）** 把「一条新闻值不值得做多/做空」做成一个 **System 1 决策模型**：约 200ms 返回结构化概率分布（choice / score / noul），**不抓新闻、不交易**，用「同一批新闻 + 预先固定的规则」回测，通过 API 交付。**Samaya** 把「预测未来」做成 **可验证的评测**：不预测股价，预测**财报四项指标 vs 分析师一致预期**，用 **Point-in-Time gate + 时间戳新闻流** 杜绝未来函数。 |
| 共同指向什么 | 不是「AI 更聪明」，而是**把判断变成可验证的概率，再把概率变成可复盘的战绩**：有明确题面、有截止时点、有结算规则、有基准对照、有误差与校准度量。 |
| 灵悟现在缺什么 | 有**零件**（公告/新闻管道、论点证据、价格提醒、研报、事件分诊、JEV、底座 `forecast` 字段占位），但**没有「预测单」这个一等对象**：说过的判断不落概率、不到期结算、不校准、不防未来函数。 |
| 一句话方向 | 新增产品板块 **「预测台（Forecast Desk）」**，以 **预测单（Forecast）** 为一等公民：**快评（System 1）+ 深研（System 2，财报预测）+ 自定义题面**；先定规则、到期自动结算、用基准与校准度量；全部回写标的底座的 `forecast` 字段。 |
| 核心取舍 | **只出概率、证据与结算，不下单、不荐股、不承诺收益**；**不绑定单一外部模型**（Kairos API 作可选适配，站内模型可降级）。 |
| 北极星指标建议 | **周度已结算预测单数**，辅以**相对基准的 Brier 改善**；样本不足时不展示「已校准」结论。 |
| 一句话取舍标准 | 任何功能，若不能回答「它怎么被结算、和什么基准比、结果写回哪里」，本轮不做。 |

---

## 1. 外部材料拆解（作为需求依据）

### 1.1 Kairos（DMind）：快系统 + 「不交易」的 API

**是什么**：面向事件交易和预测市场的 System 1 决策模型（Dan Kahneman 的「快思考」）。给定「事实 + 你定义的问题」，**一次前向直接输出可被代码读取的结构化答案**（选项 + 概率 / 0–1 概率 / 分数），不写聊天回复、不做思维链。官方对比：System 1 ≈ 200ms/次 vs System 2（推理 LLM）1,500–5,000ms+；输出是原生类型 `Choice` / `Score` / `noul`；调用成本为「几分之一美分」量级。

**API 形态**（`POST https://minara.cloud/v1/systemone`，`Authorization: Bearer $KAIROS_API_KEY`）：

- 请求：`{ model: "kairos", state, questions, assets? }`；`state` 是**你提供的待判事实**（如 `{ news_text, target_asset }`），**模型不抓新闻**；`questions` 为 1–8 个，每题 `{ type, instructions, criteria }`：
  - `choice`：从 2–20 个带说明的选项中选一个，返回 `choice` + `probabilities` + `confidence`；
  - `noul`：判断一句话真假，返回 0–1 概率；
  - `score`：给有序档位打分（2–10 档），返回 `score` + `levels` 概率 + `confidence`。
- 响应：`answers`（与问题 ID 同名）+ `model` + `usage`；错误 401 / 422；每次最多 8 题。
- 官方「Good practice」：**一次请求放完所有要问的题**；`criteria` 写清每个选项的适用条件；给 `choice` 留一个 `insufficient_evidence` 类选项；**按 `probabilities` 和 `confidence` 分支，而不是只看 `choice`**（0.40 的最高选项是弱答案）；记录每次请求与响应以备追溯；**概率不是命中率**，阈值前先用自己的结果校验。

**他们强调的四段分工**（只有第 2 步属于模型）：

| 步骤 | 谁做 | 内容 |
| --- | --- | --- |
| 1 证据 Evidence | 你的应用 | 提供事实（新闻文本、发布时间、标的） |
| 2 估计 Estimate | Kairos | 对约束问题给概率（如 7 个收益区间） |
| 3 决策 Decision | **你预先固定的规则** | 例如「取最可能的一侧」→ 买 / 卖 / 跳过 |
| 4 结果 Result | 你的执行 | 下单与成本（手续费、点差、滑点）**事后单独核算** |

> 「An estimate is not an instruction to trade.」——Kairos 从不下单，也不抓新闻。

**回测报告（News trading report，所有数字来自同一张表）**：

- 方法：2026-01-01 至今全部 **64,947 条新闻**发给每个模型（同一批新闻、同一规则）；**新闻发布 60 秒后入场**；**固定持有**（不得事后挑最优离场）；**每笔扣 13 bp 往返成本**；基线 **Always buy**（每条新闻都买）与 **Coin flip**（随机买/卖）。
- 主视角（**24h 持有、全仓、$10,000 起**）：

| 模型 | $10K 收益 | 每笔 bp | 胜率 | Sharpe | Sortino | 最大回撤 |
| --- | --- | --- | --- | --- | --- | --- |
| Kairos | +245.2% | +52.3 | 54.6% | +3.24 | +6.46 | −34.9% |
| Jev | +147.0% | +19.5 | 51.0% | +2.03 | +3.17 | −57.5% |
| MS-Decision-1 | +55.4% | +21.3 | 50.7% | +1.46 | +2.39 | −46.1% |
| OpenAI Decisions | +228.8% | +14.9 | 50.6% | +2.61 | +5.23 | −52.4% |
| **Always buy** | **+239.8%** | +8.3 | 49.6% | +2.77 | +5.02 | −42.2% |
| Coin flip | −80.8% | −15.2 | 47.7% | −2.50 | −3.03 | −82.8% |

- 次视角（**4h 持有、每笔固定 $1,000**）：

| 模型 | 每笔 bp | 笔数 | t | 盈亏比 | 胜率 | $10K 收益 | Sharpe | Sortino | 最大回撤 | beta | 年化 alpha | 最长连亏 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Kairos | +24.1 | 1,196 | 4.20 | 1.48 | 48.8% | +28.8% | +3.05 | +7.36 | **−2.5%** | 0.04 | +13.6% | 14 笔 |
| Jev | +5.7 | 9,069 | 1.66 | 1.06 | 49.5% | +52.0% | +1.66 | +2.63 | −4.2% | 0.03 | +7.1% | 17 笔 |
| MS-Decision-1 | +7.2 | 10,184 | 2.39 | 1.08 | 49.0% | +73.2% | +0.77 | +1.13 | −8.4% | 0.06 | +3.2% | 24 笔 |
| OpenAI Decisions | +3.4 | 4,007 | 0.44 | 1.02 | 48.9% | +13.6% | +0.68 | +0.95 | −6.2% | 0.01 | +3.4% | 15 笔 |
| Always buy | −7.6 | 17,150 | −3.03 | 0.92 | 45.6% | −129.5% | −2.77 | −3.10 | −20.7% | 0.19 | −23.3% | 45 笔 |
| Coin flip | −14.6 | 17,150 | −5.86 | 0.86 | 44.5% | −250.3% | −7.29 | −7.22 | −22.0% | 0.01 | −26.4% | 15 笔 |

- **口径校正（重要）**：流传的三项数「+245.2% / 夏普 3.05 / 最大回撤 −2.5%」其实来自**两个不同视角**——+245.2% 是 24h 全仓视角（该视角 Sharpe 3.24、最大回撤 −34.9%）；夏普 3.05 与最大回撤 −2.5% 是 4h、$1,000/笔视角（该视角收益 +28.8%）。引用时必须写清视角。
- **五个他们自己承认的读法**：
  1. 「**Always buy as the market check**」：24h 视角里 Always buy 也有 +239.8%，几乎与 Kairos 持平——上涨市场会让任何买入显得聪明；4h 视角 Always buy 是 −129.5%，同期 Kairos +28.8%，才是信号价值的体现。
  2. 「**Benchmarks don't predict trading**」：通用决策基准（6 项均值）Kairos 85.6，反而略低于 Jev 的 86.1；但交易新闻时 Kairos 每笔是 Jev 的约 4 倍、交易次数只有 Jev 的约 13%。
  3. **样本内区间**：Kairos 用 1/1–8/31 新闻训练、9/8–10/9 调参，**只有 10 月 9 日之后是样本外**；「1 月 1 日至今」的整张表混有样本内。
  4. **实时记录太短**：live arena 运营时间不足以区分技能与运气，「None of this is a claim of a live trading edge」。
  5. 「**What a backtest can't tell you**」：它只是在重放过去；成本是假设（真实费率/点差/滑点可能更高）；假设新闻发布 60 秒后能动；实时记录短。

**主要用例**：新闻交易（读信号 / 校验规则）、预测市场（市场 YES=0.20¢ 时模型给 0.95，看分歧）、Agent 任务完成度、测试失败判断、请求路由、输出校验、搜索、安全。对灵悟最相关的是前两类。

**渠道与状态**：Minara Cloud（推荐）、OpenRouter（即将上线）；目前候补名单 / 联系销售；不公开参数规模。

### 1.2 Samaya：慢系统 + 可验证的评测

**为什么预测财报而不是股价**：「股价噪声太大，很少能告诉你模型为什么有某种表现，也很难判断推理对不对；很多时候，没有人真正知道股价为什么那样变动。」财报预测满足三个条件：**硬 ground truth**（营收、毛利率、营业利润、调整后 EPS）、**专业基准**（分析师一致预期）、**定性解释**（管理层说明会解释差异来源）。

**Point-in-Time 评测环境**：

- 预测时点：**财报发布前 7 天（约 5 个交易日）**截断上下文；到公布日再比较预测与实际。
- **Harness 五项设计**：
  1. 从 Samaya 生产 harness 出发（公司文件、价格、一致预期、新闻）；
  2. **point-in-time gate**：由程序执行、通过认证令牌强制，agent 无法通过操作方式取得截止后的信息；
  3. **所有检索与结构化数据工具**改造为支持该 gate；
  4. 开放网页难以可靠限时 → 改用**带时间戳的新闻流**；
  5. **专家指导**（expert guidance）：告诉 agent 如何更好地利用上下文。

**实验规模**：**>450 次财报发布**；样本必须晚于所测最新模型（Fable 5.1，知识截止 6 月）的截止日，故从 7 月之后开始；七个前沿模型：Claude Sonnet 5、Kimi K3、Gemini 3.8 Flash、GPT-5.6 Sol、Claude Opus 5.5、Claude Fable 5.1、GPT-6 Astra。

**结果**：

| 指标 | 结果 |
| --- | --- |
| 预测误差（Z-score，公司历史意外波动标准化） | 原始一致预期 **1.57σ**；偏差调整后 **1.18σ**；GPT-6 Astra **1.17σ**（单看营收优势更明显） |
| 方向命中率（四项汇总） | Astra **78%** vs 历史多数方向基准 **75.5%** |
| 「低于预期」判断（更难） | Astra **47%** vs 基准 **41.5%**（基准=过去 8 季多数方向） |
| Surprise correlation | Astra 0.52 / Opus 5.5 0.53 / Fable 5.1 0.54 vs 偏差调整后一致预期 **0.45**（三者差异不显著） |
| 极端预测 | 当模型给出明显高于/低于一致预期的预测时，在实际意外幅度大的情形下表现更好 |
| 成功案例 MACOM | agent 找到其英国小型晶圆供应商发布的信息 → 识别数据中心营收改善 → 沿利润表传导 → 预测明显高于一致预期且接近实际 |
| 失败案例 Ross Stores | agent 发现同行确认的关税退款，但未计入毛利率预测 → 预测仍贴近一致预期 → 实际毛利率明显更高 |
| 数据时效性消融 | 仅凭参数记忆极弱；把数据截止提前到财报前约 11 周（55 个交易日），surprise correlation **下降 0.12–0.15**，约等于 Sonnet→Fable 5.1 的代际差距 |
| 专家指导 | 研究时间与 token 投入增加；Astra 误差 **1.22σ → 1.17σ** |
| 隐藏一致预期 | 移除所有一致预期通路（连新闻中的提及也遮蔽）：Astra 无显著差异（能从其他材料重建市场预期）；旧模型明显依赖一致预期 |

**后续方向**：产品内测、结合客户内部数据、理解模型推理与人类判断互补、post-training 与 continual learning（从过去的错误中学习）、开源 benchmark FrontierFinance。

**对灵悟最值钱的三条**：**可验证目标 + 基准对照 + 时间戳防未来函数**；**证据 → 预测调整的传导**（找到线索还不够，要敢据此偏离共识）；**从错误中学习**（预测追踪与偏差归因）。

### 1.3 两源合起来看

| 维度 | Kairos（DMind） | Samaya | 灵悟预测台（本 PRD） |
| --- | --- | --- | --- |
| 速度 | System 1，约 200ms | System 2，基于研究 harness | 双轨：快评 + 深研（财报） |
| 任务对象 | 新闻 / 事件 → 多空 / 观望 | 财报 → 四项指标 vs 一致预期 | 统一「预测单」：快评 / 财报 / 自定义题面 |
| 输出 | 结构化概率（choice / score / noul） | 点估计 / 误差 / 相关性 | 概率分布 + 置信度 + 证据 + 结算与得分 |
| 谁做决定 | 用户预先固定的规则 | 分析师 / 用户 | 用户定规则；产品只出「信号卡」 |
| 评测 | 同一批新闻 + 固定规则 + 成本 + 双基线 | PIT gate + 450 次财报 + 一致预期基准 | PIT + 自动结算 + 校准（Brier / reliability）+ 模拟规则回测 |
| 不做 | 不抓新闻、不交易 | 不直接给交易建议 | 不抓新闻（用灵悟管道）、不执行交易、不荐股 |
| 交付 | API（Minara Cloud / OpenRouter） | 生产 harness | 灵悟内置板块 + 与底座/提醒/论点打通 |

---

## 2. 值得参考 & 不照搬

### 2.1 值得借鉴（进本 PRD）

| # | 借鉴点 | 来源 | 为什么值钱 | 落到哪条需求 |
| --- | --- | --- | --- | --- |
| 1 | **概率而非结论**：输出结构化分布，动作权留给用户或规则 | Kairos | 可校准、可复盘、可审计 | FC-02 |
| 2 | **三题型 + 明确 criteria + 必留「不确定」选项** | Kairos API | 题面可判定、选项可区分、防过度自信 | FC-01 / FC-02 |
| 3 | **四段分工**（证据 / 估计 / 规则 / 结果）与「模型不交易」 | Kairos | 责任边界清晰，合规底线天然成立 | §4、FC-02 |
| 4 | **先定规则再回测**：固定持有、扣成本、双基线、t 值 | Kairos 回测 | 杜绝「事后挑出口 / 挑样本」 | FC-08 |
| 5 | **可验证任务三条件**：硬 ground truth、专业基准、定性解释 | Samaya | 从「预测股价」转向可验证预测 | §5.1、FC-07 |
| 6 | **PIT gate 强制**（程序 + 工具层）与时间戳新闻流 | Samaya | 防未来函数是可信回测的入场券 | FC-04 |
| 7 | **基准对照**：一致预期、偏差调整、历史多数方向、Always buy、Coin flip | Samaya / Kairos | 不让「命中 70%」自说自话 | FC-04 / FC-07 / FC-05 |
| 8 | **证据 → 预测调整的传导**（MACOM / Ross） | Samaya | 高偏离共识必须有证据；有证据要敢调 | FC-09 |
| 9 | **数据时效性 ≈ 代际差距** | Samaya | 信息新鲜度是核心资产，不是锦上添花 | FC-03 / FC-06 |
| 10 | **从错误中学习**：偏差归因 → 记忆 | Samaya | 校准闭环与留存钩子 | FC-05 / FC-04 |
| 11 | **诚实披露局限**（回测不能告诉你什么） | Kairos | 信任是投研产品的底座，与「主动服务与信任架构」同构 | §8.5、§12 |
| 12 | **预测市场题面 / 盘口概率作参照** | Kairos 用例 + 帖文 | 为「自定义题面」提供选题与对照（只看，不交易） | FC-10（P1） |
| 13 | **置信度 ≠ 概率**，两者分开字段 | Kairos docs | 避免把「模型很确定」当「事情很可能」 | FC-02 / D1 |

### 2.2 不照搬

| 不照搬 | 理由 |
| --- | --- |
| 把「+245.2% / 夏普 3.05 / 回撤 −2.5%」混用口径做宣传 | 来自两个不同视角，且含样本内区间、Anytime 数据待更新；灵悟只用写明视角、写明样本内外、写明基线的口径（§8） |
| 24h 全仓 + 收益叙事 | 灵悟不做收益承诺；收益类数字只允许出现在「模拟规则回测」里，并同屏展示 Always buy |
| 自动下单 / 券商执行 | 合规红线，不做（与 WK-03「AI 不出看多看空」一致） |
| 用通用 benchmark 分数证明能力 | Kairos 自己说「Benchmarks don't predict trading」；灵悟以结算结果校准为准 |
| 绑定 Kairos API 作为唯一模型 | 目前候补名单 / OpenRouter 即将上线；做可插拔 adapter + 站内模型兜底，降级时标注来源 |
| 用开放网页「回测历史」 | 无法可靠限时；回测只用带时间戳的数据与工具层 gate |
| 全盘照搬 Samaya 的高成本深研 | 每次财报都跑全套 harness 成本/时间高；先 T-5 锁定 + 按需触发（自选/持仓优先） |
| 照抄 Kairos 的「7 档收益区间」模板 | 那是加密新闻交易的区间；灵悟按任务自定选项（财报用指标区间，快评用方向/幅度档） |

---

## 3. 现状盘点：零件有，预测没有

| 能力 | 现状 | 证据 |
| --- | --- | --- |
| 标的底座 `forecast` 字段 | **部分**：只有容器 `z.array(z.any()).optional()`，无生产者、无结算、无展示 | [dossier.ts](../packages/domain/src/dossier.ts) `dossierFieldsSchema.forecast` |
| 论点-信号判定 | **已实现**：二元/待确认语义，不产出概率、不到期结算 | [thesis-evidence.ts](../apps/server/src/engine/thesis-evidence.ts)；`noteCheckSchema`（[agent.ts](../packages/domain/src/agent.ts)） |
| 价格提醒 | **已实现**：阈值型机械规则，不是概率判断 | [price-alerts.ts](../apps/server/src/engine/price-alerts.ts) |
| 公告 / 新闻与时间戳 | **部分**：公告落库带时间；事件分诊、简报已有 | [announcements.ts](../apps/server/src/engine/announcements.ts)、[event-triage.ts](../apps/server/src/engine/event-triage.ts)、[market-briefing.ts](../apps/server/src/engine/market-briefing.ts) |
| 深度研究 / 研报 | **部分**：单标的研报，尚无「vs 一致预期」的预测口径 | [research.ts](../apps/server/src/engine/research.ts) |
| 交互选择面板 | **已实现**：多选项面板可复用 | [jev.ts](../packages/domain/src/jev.ts) |
| 预测追踪自动比对 | **规划中**：底座 PRD 的 WK-06 尚未实现 | [标的底座 PRD](PRD-灵悟-标的底座与四段流转.md) §5 |
| 一致预期 / surprise 数据 | **无**：ROADMAP「Deep research depth」未完成 | [ROADMAP.md](../ROADMAP.md) |
| PIT gate / 校准 / 战绩 | **无** | — |

**一句话判断**：灵悟具备**管道**（公告/新闻/行情/模型/提醒/底座/记忆），缺的是把「判断」变成**可结算的预测单**的对象与闭环。

### 缺口诊断

- **G1 缺「预测单」一等对象**：题面、选项、截止时点、结算规则、概率、证据、结果都无处承载；底座 `forecast` 只是空壳。
- **G2 缺概率化表达**：没有「概率 vs 置信度」的区分，没有「不确定/观望/证据不足」的一等选项，模型倾向性表述缺结构化约束。
- **G3 缺自动结算与校准**：说过的话没有「后来对了没」；没有 Brier、没有 reliability、没有连败。
- **G4 缺 PIT gate**：没有时间戳强制，任何历史回测都不可信（也无法防模型训练数据泄漏）。
- **G5 缺基准**：没有一致预期、历史多数方向、Always buy / Coin flip、市场盘口概率作对照。
- **G6 缺快评通道**：公告/新闻进来后只有「异动提示」，没有「这条消息意味着什么、概率多少、有效期多久」。

---

## 4. 产品定位与边界

**一句话定位**：灵悟「预测台」把每一次判断做成一张**可验证、可校准的预测单**——快评给速度，深研给深度，结算给真相。

**目标用户**：灵悟既有个人投资者 / 投研用户（自选与持仓驱动，非高频交易者）。

### 4.1 三类预测单（统一对象，三种来源）

| 类型 `kind` | 对应系统 | 题面示例 | 时点与结算 | 借鉴来源 |
| --- | --- | --- | --- | --- |
| 快评 `news_flash` | System 1 | 「这条公告/新闻发布后 24h，该标的方向（涨/平/跌）与概率？」 | 新闻/公告入库时锁定；到期按行情结算（涨/平/跌可选阈值口径） | Kairos |
| 财报预测 `earnings` | System 2 | 「下次财报营收 / 毛利率 / 营业利润 / 调整后 EPS vs 一致预期？」 | 财报前 **T-5 交易日**锁定；公布日按实际值结算 | Samaya |
| 自定义题面 `custom` | 用户 / Agent | 「Q4 毛利率是否 > 40%？」「某事件是否在 12 月发生？」 | 用户定题面、选项、截止与结算依据；可引用预测市场题面作对照（P1） | Kairos 预测市场用例 |

### 4.2 核心闭环

```
题面 / 事件
  → 锁定时点 dataCutoffAt
  → 概率判断（快评 System 1 ｜ 深研 System 2 ｜ 用户手动）
  → 用户确认/固定规则（阈值、持有期、结算口径）
  → 到期自动结算（asOf ≤ cutoff 的数据）
  → 计入战绩与校准（Brier / 命中 / 基准对比）
  → 回写底座 forecast 字段、论点证据与记忆
```

### 4.3 与既有对象的关系

- **标的底座（Dossier）**：预测单引用写入 `fields.forecast`（引用 id，不复制正文）；结算时更新引用对应的结果摘要。
- **投资笔记 / 论点（InvestmentNote / thesis-evidence）**：「观点」与「预测」分开——观点可以引用预测单；预测单结算后可为论点证据提供一条可验证的输入。
- **口径表（HouseRules）**：预测台生成的任何信号文案、快评卡、战绩页都读取同一份 `forbiddenPhrases` 与 `complianceBoundary`。

### 4.4 明确不做（Anti-scope）

| 不做 | 理由 |
| --- | --- |
| 交易下单、券商连接、自动执行 | 合规红线；Kairos「never places one」、Samaya 也不给交易指令 |
| 「建议买入/卖出」类表述、收益承诺 | 与 HouseRules 和 WK-03 卡口一致；信号只叫「看多/看空/观望/待确认」 |
| 实时行情终端 | 打不过专业终端，且不产生判断 |
| 用开放网页做历史回测 | 无法可靠限制时点，违反 PIT |
| 把外部模型输出直接当结论 | 必须经站内预测单 + 规则 + 结算，且标注模型来源 |
| 公开排行榜 / 社区跟单（P0） | 合规与样本量风险，先观察（P2 再议） |

---

## 5. 需求清单总览

### P0（本期，可独立验证）

| ID | 需求 | 对应缺口 | 优先级理由 |
| --- | --- | --- | --- |
| FC-01 | 预测单对象 Forecast（题面 / 选项 / 截止 / 结算 / 来源） | G1 | 没有它一切都是散点 |
| FC-02 | 概率判定与规则引擎（choice / noul / score + 阈值规则 + 必留「不确定」） | G2 | 决定判断能否被机器结算与校准 |
| FC-03 | 快评通道（公告/新闻 → 概率卡；Kairos 适配器 + 站内模型兜底） | G6 | 感知最强、最贴「预测板块」 |
| FC-04 | PIT 结算与校准（自动结算 + 命中 / Brier / reliability + 数据截止 gate） | G3 / G4 | 可信度的根 |
| FC-05 | 预测战绩页（个人战绩、按类型/市场拆分、样本不足不展示结论） | G3 | 留存与信任的落点 |
| FC-06 | 底座 / 提醒 / 事件日历打通（`forecast` 字段、锁定期与结算提醒、T-5 财报任务） | G1 | 不重复建设，复用现有收口 |

### P1（验证后）

| ID | 需求 | 说明 |
| --- | --- | --- |
| FC-07 | 财报预测工作台 | 四项指标、一致预期对照、标准化误差、surprise correlation、专家指导模板（Samaya 式） |
| FC-08 | 模拟规则回测 | 先定规则、固定持有、13 bp 成本、Always buy / Coin flip 基线、t 值；只输出模拟报告 |
| FC-09 | 证据链与偏离共识检查 | 高偏离共识必须挂证据；无证据只能近共识；记录「证据 → 预测调整」（MACOM / Ross） |
| FC-10 | 预测市场题面只读接入 | Polymarket / Kalshi / Predict.fun 等题面与盘口概率作参照，仅展示不交易 |

### P2（观察）

- FC-11 公开预测与排行榜 / 众包（需先解决裁判与合规）
- FC-12 把多条预测按概率加权打包成「情景组合」（观察）

### 明确不做

见 §4.4。

---

## 6. P0 详细需求

### FC-01 预测单对象 Forecast

**用户故事**

> 作为经常判断错又记不住的投资者，我希望每一条判断都变成一张**写明了题面、概率、截止和结算方式**的单子，到期自动告诉我「对了没」。

**功能行为**

1. **一等公民对象**：`Forecast` 以 `id` 唯一，归属 `ownerId`；`kind` ∈ `news_flash | earnings | custom`；`symbolCode`/`market` 可空（宏观题无标的）；可挂 `dossierId`，创建后把 id 写入 `SymbolDossier.fields.forecast`。
2. **题面与选项**（对齐 Kairos 三题型）：
   - `choice`：2–20 个选项，每个选项带 `criteria` 说明「什么情况选它」；
   - `noul`：是非题，输出 0–1 概率；
   - `score`：2–10 个有序档位（如幅度档）。
   - **必须有「不确定 / 观望 / 证据不足」类选项**（`allow_insufficient` 默认开）；关闭需显式说明。
3. **结算规则**：`resolutionRule = { resolver, params, dueAt }`，`resolver` ∈ `price_threshold | earnings_actual | announcement | manual`；题面必须**可判定、有结算源、有截止**，否则不得锁定。
4. **锁定时点**：`dataCutoffAt`（信息截止）；`lockedAt`（用户确认锁定）；锁定后题面、选项、规则、概率**不可修改**（要改只能作废新建）。
5. **单向状态机**：`draft → locked → resolved → scored`；允许 `voided`（题面歧义 / 数据缺失，须写 `voidReason`，不计入战绩）；更正用新记录（沿用 WK-02 更正语义，不改历史）。
6. **来源标注**：每个 `evidence` 项带 `label / url / fetchedAt`，复用 `dossierSourceSchema`。

**验收标准**

- 任一预测单可看到：题面、选项与 criteria、概率、置信度、证据、锁定时间、结算规则与截止、状态。
- 缺少结算规则或 `dueAt` 的预测单不允许进入 `locked`。
- 锁定后修改题面/规则/概率的请求 100% 被拒（提示作废新建）。
- `voided` 必带原因且不出现在命中率分母里。

**涉及模块**：`packages/domain/src/forecast.ts`（新增）；`apps/server/src/engine/forecast.ts` + `forecast-routes.ts`（新增，挂 `/api/forecasts`）；`apps/mobile/src/forecast-view.tsx`（新增）。

**数据模型**

```ts
// packages/domain/src/forecast.ts
export const forecastKindSchema = z.enum(["news_flash", "earnings", "custom"]);
export const forecastQuestionTypeSchema = z.enum(["choice", "noul", "score"]);
export const forecastStatusSchema = z.enum(["draft", "locked", "resolved", "scored", "voided"]);

export const forecastOptionSchema = z.object({
  key: z.string(),
  criteria: z.string(),
});

export const forecastSourceSchema = z.object({
  label: z.string(),
  url: z.string().optional(),
  fetchedAt: z.string().datetime().optional(),
});

export const forecastResolutionRuleSchema = z.object({
  resolver: z.enum(["price_threshold", "earnings_actual", "announcement", "manual"]),
  params: z.record(z.unknown()).optional(),
  dueAt: z.string().datetime(),
});

export const forecastPredictionSchema = z.object({
  type: forecastQuestionTypeSchema,
  probabilities: z.record(z.number()).optional(), // choice / score：各选项概率，和为 1
  value: z.number().min(0).max(1).optional(),     // noul：为真的概率
  point: z.number().optional(),                   // score：期望档位
  confidence: z.number().min(0).max(1).optional(),// 与概率分开（见 D1）
  model: z.string(),
  track: z.enum(["system1_external", "system1_inhouse", "system2", "manual"]),
  raw: z.unknown().optional(),                    // 原始响应，便于追溯
  createdAt: z.string().datetime(),
});

export const forecastSchema = z.object({
  id: z.string().uuid(),
  ownerId: z.string(),
  kind: forecastKindSchema,
  symbolCode: z.string().optional(),
  market: z.enum(["US", "CN", "HK"]).optional(),
  dossierId: z.string().uuid().optional(),
  question: z.string(),
  questionType: forecastQuestionTypeSchema,
  options: z.array(forecastOptionSchema).optional(),
  allowInsufficient: z.boolean().default(true),
  resolutionRule: forecastResolutionRuleSchema,
  dataCutoffAt: z.string().datetime(),
  lockedAt: z.string().datetime().optional(),
  status: forecastStatusSchema,
  prediction: forecastPredictionSchema.optional(),
  ruleId: z.string().uuid().optional(),
  signal: z.string().optional(),                  // 看多/看空/观望/待确认——不是交易指令
  evidence: z.array(forecastSourceSchema).default([]),
  resolution: z.object({
    outcome: z.string(),
    actualValue: z.number().optional(),
    consensusValue: z.number().optional(),
    surprise: z.number().optional(),
    resolvedAt: z.string().datetime(),
    sourceLabel: z.string(),
    sourceUrl: z.string().optional(),
    voidReason: z.string().optional(),
  }).optional(),
  score: z.object({
    brier: z.number().optional(),
    hit: z.boolean().optional(),
    bucket: z.string().optional(),
  }).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
```

---

### FC-02 概率判定与规则引擎

**用户故事**

> 作为被「必涨」「稳了」这类话伤害过的用户，我希望看到的是「偏多 0.58、偏空 0.27、中性 0.15，模型置信度 0.41」，而且系统不会替我做「买入」的决定。

**功能行为**

1. **概率与置信度分开存**：`probabilities` 各选项和为 1；`confidence` 单独字段（借鉴 Kairos：`confidence` ≠ 某选项概率，不互换）。
2. **三题型对齐**：`choice / noul / score`；`insufficient_evidence`/「观望」为默认一等选项；低置信度（默认 `< 0.4`，可配）一律落到「观望 / 待确认」。
3. **阈值规则（先定、锁定后不可改）**：规则存 `expression`（如 `P(up) >= 0.60 && P(flat) <= 0.20`）+ 输出 `signalLabel`（看多 / 看空 / 观望 / 待确认）。规则产出的是**信号**不是交易指令；信号文案禁止「买入/卖出/加仓/清仓」等措辞（走 HouseRules `forbiddenPhrases`）。
4. **完整留痕**：记录 `state`、问题、原始响应、模型标识与用量（`usage`），供复盘与审计；同一输入多次评估的差集可量化。
5. **缺数据不伪造**：证据不足时只能输出「不确定 / 观望」或返回 `pending` 待人工，不得编造概率。

**验收标准**

- 任一概率分布的选项概率和为 1（误差 < 1e-6）；`confidence` 缺失或越界被拒。
- 低置信度 / 命中 `insufficient_evidence` 的判断 100% 落入「观望 / 待确认」，不出「看多/看空」信号。
- 锁定后的规则修改必须新建版本；旧版本仍可查。
- 文档/接口无「买入/卖出」类信号文案（命中禁止词表即拦截）。

**涉及模块**：`packages/domain/src/forecast.ts`（规则与预测 schema）；`apps/server/src/engine/forecast.ts`（规则求值、信号映射）；HouseRules 校验接入。

```ts
export const forecastRuleSchema = z.object({
  id: z.string().uuid(),
  ownerId: z.string(),
  version: z.number().int().nonnegative(),
  expression: z.string().optional(),   // 如 "P(up) >= 0.60 && P(flat) <= 0.20"
  signalLabel: z.string().optional(),  // 看多 / 看空 / 观望 / 待确认
  lockedAt: z.string().datetime().optional(),
});
```

---

### FC-03 快评通道（新闻 / 公告 → 概率卡）

**用户故事**

> 作为盯自选股的用户，我希望公告出来几十秒内，在「预测台」看到一张概率卡：这条消息对这只票偏多还是偏空、各多少概率、有效期多久、依据是什么。

**功能行为**

1. **触发链路**：公告/新闻入库（`announcements.ts`，带发布时间）→ 事件分诊（`event-triage.ts`）→ 命中自选 / 持仓 / 底座标的 → 生成 `draft` 预测单 → 自动调用快评评估器 → 出概率卡。
2. **评估器可插拔**：`system1.adapter = external_kairos | inhouse_llm`。
   - 外部 Kairos（配置 `KAIROS_API_KEY` 后启用）：`POST https://minara.cloud/v1/systemone`，`state = { news_text, target_asset, source_url, published_at, event_type? }`（**灵悟供给事实，不依赖对方抓新闻**），`questions` 一次放完方向 + 幅度档；
   - 站内模型（默认兜底）：Zod 约束的结构化输出 + 一次重试；
   - 均失败：状态置 `pending` 并可见原因，**不伪造概率**。
3. **概率卡字段**：方向分布（涨 / 平 / 跌，或按题型自定义）、幅度档（可选 `score`）、`confidence`、有效期（默认 24h 或 1 个交易日，可配）、一句话依据 + 证据链接、模型轨道标注。
4. **不是指令**：卡片常驻「模型估计 · 非投资建议」；没有「买入 / 卖出」按钮；不跳下单。
5. **去重与预算**：同一公告同一标的不重复出卡；每日快评条数上限可配；失败重试与降级在卡上可见。

**验收标准**

- 公告入库 → 快评卡可见：站内模型 P95 ≤ 30 秒；外部 adapter 成功时 ≤ 3 秒（含重试）。
- 外部 Kairos 不可用 / 无 key / 超时，站内链路照常出卡，且卡片标注轨道不同。
- 未命中自选/持仓/底座的公告不生成快评；无证据时可长按标「观望」而非猜。
- 所有快评卡常驻「非投资建议」与有效期。

**涉及模块**：`apps/server/src/engine/announcements.ts`、`event-triage.ts`、新增 `forecast-quick.ts` + `kairos-client.ts`（外部 adapter，key 服务端加密、不下发客户端）；`apps/mobile/src/forecast-card.tsx`。

---

### FC-04 PIT 结算与校准

**用户故事**

> 作为想复盘的用户，我希望每条预测单到期后**自动**按规则结算；同时我做任何历史回测时，系统只用当时能看到的数据。

**功能行为**

1. **自动结算**：到达 `dueAt` → 按 `resolutionRule` 取实际值（行情 / 财报实际 / 公告实际 / 人工确认）→ 写 `resolution`（`outcome`、`actualValue`、`surprise`、来源与时间）；查不到或有歧义 → `voided` 且必须写原因，不计分。
2. **计分**：
   - `hit`：是否命中；
   - `brier`：二元 `(p − o)²`；多分类 `Σ(p_i − o_i)²`（归一或按选项数说明）；
   - `bucket`：预测概率落在哪个 0.1 校准桶（用于 reliability）。
3. **Point-in-Time gate（借鉴 Samaya）**：
   - 每条预测单带 `dataCutoffAt`；评估与结算只能使用**截止时刻之前发布**的数据；
   - 服务端在数据工具层强制：检索接口接受 `asOf`，返回记录须满足 `publishedAt / filedAt ≤ asOf`，越界记录被过滤并记审计；
   - 回测 / 复盘模式**禁用开放网页浏览**（browser 工具），只允许时间戳新闻流、公告与结构化财务数据；无法保证时点的题不得进入回测口径；
   - 样本须晚于所测模型的知识截止日，否则标 `contaminated`，不计入对外展示的准确度。
4. **诚实聚合**：战绩聚合仅在样本 ≥ N（默认 30）时展示「校准结论」；否则只显示样本数与原始点，不写「已校准 / 有效」。
5. **更正**：结算错误以 `correction` 新记录替代，不改历史。

**验收标准**

- P0 结算 100% 带来源与 `asOf`；越界数据 0 条进入结算（可构造用例验证）。
- 任一条目的 `hit / brier / bucket` 可重算并一致。
- `voided` 必带原因，不出现在命中率分母。
- 样本 < 30 时聚合接口返回 `insufficient_sample`，前端不渲染「已校准」。

**涉及模块**：`apps/server/src/engine/forecast.ts`（结算与计分）；`announcements.ts` / `financials.ts` / 行情查询加 `asOf` 过滤；`audit.ts` 记录越界拦截；`apps/server/src/engine/finance-data-tool.ts` 支持 `asOf`。

**数据模型（节选）**

```ts
export const calibrationBucketSchema = z.object({
  bucket: z.string(),          // 如 "0.6-0.7"
  predictedMean: z.number(),
  observedRate: z.number(),
  count: z.number(),
});
export const forecastStatsSchema = z.object({
  total: z.number(),
  resolved: z.number(),
  voided: z.number(),
  hitRate: z.number().optional(),
  meanBrier: z.number().optional(),
  byKind: z.record(z.string()).optional(),
  buckets: z.array(calibrationBucketSchema).default([]),
  sufficientSample: z.boolean(),
});
```

---

### FC-05 预测战绩页

**用户故事**

> 作为用户，我希望一眼看到「我说过什么，后来对不对，哪类题我老错」——这是校准，不是排行榜。

**功能行为**

1. **个人战绩总览**：已结算数、命中率（与基准并列）、平均 Brier、最近 30 天 reliability 曲线、按 `kind`（快评 / 财报 / 自定义）与市场（US / CN / HK）拆分。
2. **预测单详情**：题面、选项、当时概率、置信度、证据、锁定时间、结果、得分、是否偏离共识及理由。
3. **基准对照**：Coin flip（0.5）、历史多数方向、Always buy（模拟口径）、一致预期（如可得）、市场盘口概率（如接入）——每个基准标明样本与口径。
4. **弱点画像**：「哪类题容易错」按 `kind` × 方向（上涨/下跌/中性） × 是否低置信度聚合；用于校准与提醒，不做公开排名。
5. **常驻披露**：「历史回测不代表未来；所有概率为模型估计，非投资建议」。
6. **样本不足降级**：N < 30 的拆分显示「—（样本 N）」而不是百分比结论。

**验收标准**

- 战绩页每个数字与底层已结算记录抽检 100% 一致。
- 页面不出现承诺性措辞；禁止词走 HouseRules。
- 样本不足自动降级；不出现「已校准」字样。
- 按 `kind` / 市场 / 时间窗可筛选。

**涉及模块**：`forecast-routes.ts`（`GET /api/forecasts/stats`）；`apps/mobile/src/forecast-stats.tsx`。

---

### FC-06 与底座 / 提醒 / 事件日历打通

**用户故事**

> 作为已经在用底座和提醒的用户，我希望预测单是底座的一部分、到期会提醒我结算，而且财报前会提前提醒我锁定预测。

**功能行为**

1. **写入底座**：预测单创建 / 结算时写 `SymbolDossier.fields.forecast`（引用 id，不复制正文）；无底座的标的只在已有观察列表/持仓时提示创建，不自动建底座。
2. **提醒**（复用提醒/任务体系）：
   - 锁定期：财报预测 T-5 生成提醒（「今天锁定对 XXX 的预测」）；
   - 到期：「你有 N 条预测待结算」；
   - 结算完成：「昨天的快评已结算：命中 / 未中」；
   - 去重、限频，遵守通知预算（见[主动服务与信任架构](PRD-灵悟-主动服务与信任架构.md)）。
3. **事件日历**：`earnings` 事件（WK-04）命中自选/持仓 → 自动建 `earnings` 预测单草稿并提醒锁定。
4. **今日视图**：快评卡出现在「今天」页现有「有异动」分组旁（复用 `TodayScreen` 内容模型，不新增路由）。

**验收标准**

- 预测单创建后底座 `forecast` 字段可查到该 id；结算后详情不同步旧值。
- 提醒仅在有新结果/临近截止时发出，同一预测单同一事件不重复提醒。
- 有财报事件（且日历可用）的自选/持仓标的，T-5 生成对应草稿与提醒。
- 今日视图空分组不渲染（沿用 WK-00 约定）。

**涉及模块**：`packages/domain/src/dossier.ts`、`apps/server/src/engine/dossier.ts` / `dossier-routes.ts`；`event-calendar.ts`（WK-04）、`reminder-list.ts`、`tracking-plan.ts`；`apps/mobile/src/screens.tsx`、`forecast-card.tsx`。

---

## 7. 关键设计决策（需要拍板）

| # | 决策 | 建议 | 理由 |
| --- | --- | --- | --- |
| D1 | 概率与置信度是否同一字段 | **分开存**，不互换 | Kairos 明确 `confidence` ≠ 选项概率；避免把「模型确定」当「事件可能」 |
| D2 | 是否强制「不确定/观望」选项 | **默认强制** | 防过度自信；证据不足时唯一诚实答案 |
| D3 | 规则由谁定、能否改 | **用户预先定；锁定后不可改，改则新建版本** | 防止事后挑阈值；与回测「先定规则」一致 |
| D4 | 「预测」与「观点」是否同一对象 | **分开**：`Forecast`（可结算）vs `InvestmentNote`（观点），互链 | 观点不该被强行概率化；预测必须可判定 |
| D5 | 模型策略 | **站内模型默认 + Kairos 外部 adapter 可选；失败标 pending 不伪造** | 外部处于候补/未稳定；合规上不绑定单一供应商 |
| D6 | 什么题能进预测台 | **可判定、有结算源、有截止**三条不满足则不许锁定 | 对应 Samaya 的「可验证任务」 |
| D7 | PIT 怎么强制 | **数据工具层参数 + 服务端过滤 + 审计；回测禁开放网页** | 模型自觉不可靠，必须机制化（同 D3 思路） |
| D8 | 战绩如何展示 | **样本 < 30 不展示结论；每个数字带基准/口径/样本数** | 避免小样本误判与过度宣传 |
| D9 | 收益类指标 | **只允许出现在「模拟规则回测」；同屏 Always buy + 成本 + 持有期 + 视角** | 直接回应 Kairos 回测的五个口径陷阱 |
| D10 | 结算后知识去哪 | **写一条「偏差归因」进记忆**，供后续预测召回 | Samaya「从错误中学习」的落地方式 |
| D11 | 外部 API key 管理 | **服务端加密存储，按账户可选，不下发客户端** | 与既有模型连接/连接器密钥策略一致 |
| D12 | 快评是否默认开启 | **仅对自选/持仓/底座标的默认开启，可按账户关闭** | 控制噪音与成本 |

---

## 8. 评测与回测方法论（本板块的可信度底座）

### 8.1 任务三条件（Samaya）

一道题只有同时满足才能进入预测台与对外展示的评测口径：

1. **硬 ground truth**：到期有确定的实际值/结果可对照；
2. **专业基准**：有可比基准（一致预期 / 历史多数方向 / 随机 / Always buy / 盘口概率）；
3. **定性解释**：结果出来后能看清「为什么对/为什么错」（证据链 + 偏差归因）。

### 8.2 指标口径

| 指标 | 定义 | 适用 | 备注 |
| --- | --- | --- | --- |
| 命中率 Hit rate | 命中数 / 已结算数（不含 voided） | choice / noul | **必须与基准并列**展示 |
| Brier | 二元 `(p − o)²`；多分类 `Σ(p_i − o_i)²` | 全部 | 主指标，越小越好 |
| Reliability | 预测约 0.7 的事件实际发生频率 | 分桶 | 每桶 N ≥ 30 才展示 |
| 标准化误差 | 用各公司历史意外波动归一 | 财报 | 对照原始 / 偏差调整一致预期（Samaya 口径） |
| Surprise correlation | `corr(预测 surprise, 实际 surprise)` | 财报 | 需要一致预期数据；P1 |
| 模拟收益类 | 固定持有 + 往返成本 + 入场延迟 | 模拟回测（P1） | **仅模拟**；同屏展示 Always buy / Coin flip |

### 8.3 基线（缺一不可）

- **Coin flip**：50/50 随机；
- **Always buy**：每条新闻都买（市场检查，防「上涨市场让所有买入显得聪明」）；
- **历史多数方向**：过去 8 个季度多数超预期 / 不及预期的方向（Samaya 口径，基准 75.5% / 41.5%）；
- **一致预期**：可得时使用，并同时给出原始与偏差调整两个版本；
- **市场盘口概率**（P1）：预测市场题面的 YES 价格。

### 8.4 Point-in-Time 检查清单（完成定义）

- [ ] 数据源均有 `publishedAt` / `filedAt` 类时间字段；
- [ ] 所有检索工具接受 `asOf`，服务端过滤且留审计；
- [ ] 回测模式禁用 browser / 开放网页；
- [ ] 样本晚于所测模型知识截止日，否则标 `contaminated`；
- [ ] 预测锁定时间严格早于结果公布时间，并记录两者时差；
- [ ] 成本、延迟、持有期在回测输出中写死并披露；
- [ ] 一致预期在回测中只在「当时可得」时出现（不能拿事后一致预期）。

### 8.5 回测「不能告诉你什么」（照搬 Kairos 诚实清单）

1. **它只是在重放过去**——市场会变，上一季有效的规则下一季可能失效；
2. **成本是假设**——真实费率、点差、滑点可能更高；
3. **新闻延迟**——假设发布后 60 秒能行动，慢的信息源价格更差；
4. **实时记录太短**——不足以区分技能与运气；不构成「实时交易优势」的主张。

### 8.6 成本、延迟与持有期假设（模拟回测默认，可配置）

- 往返成本：**13 bp**（对标 Kairos 回测口径）；
- 入场延迟：新闻发布后 **60 秒**；
- 持有期：**4h**（$1,000/笔视角）与 **24h 全仓**（主视角）两套，与 Kairos 报告同构，便于对照；
- 不使用杠杆、不计做空成本（除后续明确接入）；
- 任何模拟收益数字必须同屏写明以上假设与 Always buy 基线。

### 8.7 不做的事

- 不对外发布「模型能力排行榜」或把外部论文中的数字当灵悟的产品战绩；
- 不在 UI 中用「胜率」单独替代「Brier / 校准」；
- 不用通用 benchmark 分数证明预测能力（「Benchmarks don't predict trading」）。

---

## 9. 接口与集成总览

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/api/forecasts` | 创建预测单草稿（题面 / 选项 / 结算规则） |
| `GET` | `/api/forecasts?status=&kind=&symbol=` | 列表 |
| `GET` | `/api/forecasts/:id` | 详情 |
| `POST` | `/api/forecasts/:id/assess` | 触发概率判断（指定 track：system1_external / system1_inhouse / system2） |
| `POST` | `/api/forecasts/:id/lock` | 锁定（固定规则、写入 `lockedAt` / `dataCutoffAt`） |
| `POST` | `/api/forecasts/:id/resolve` | 手动结算 / 确认结算结果 |
| `POST` | `/api/forecasts/:id/void` | 作废（须 `voidReason`） |
| `GET` | `/api/forecasts/stats` | 战绩、校准与基准对比 |
| `POST` | `/api/forecasts/backtests` | 模拟规则回测（P1） |
| `POST` | `/api/forecasts/quick-assess` | 内部/工具调用：公告/新闻触发快评 |

- 服务端挂载：`app.route("/api/forecasts", forecastRoutes(agent))`（与 `/api/dossiers` 同层，见 [app.ts](../apps/server/src/app.ts)）。
- Domain：`packages/domain/src/forecast.ts`，从 `packages/domain/src/index.ts` 导出；`dossierFieldsSchema.forecast` 改为引用 `forecastId` 数组（迁移兼容旧 `any[]`）。
- 技能/提示：P0 先用固定 harness 提示（专家指导清单：先列证据 → 对照基准 → 给概率 → 留不确定）；P1 可沉淀为内置技能「预测复盘」。

---

## 10. 度量体系

### 北极星

**周度已结算预测单数**（用户真正回来看结果的预测单），辅以**相对基线的 Brier 改善**。

### 核心指标

| 指标 | 目标方向 | 反面指标（同时看） |
| --- | --- | --- |
| 快评覆盖率（自选/持仓公告生成快评的比例） | 高 | 噪音投诉率 / 每日条数上限触发率 |
| 预测单结算率（resolved / locked） | ≥ 80% | voided 率 ≤ 10% |
| 相对基准 Brier 改善（ vs Coin flip / 历史多数 / 一致预期） | 正向且可解释 | 过度自信比例（低置信度却给出高概率） |
| 锁定期遵守率（数据锁定时间 < 公布时间） | 100% | — |
| 战绩页回访（W1 / W4 留存） | 提升 | 仅看一次就走比例 |
| 用户主动新建「自定义题面」数 | 增长（验证需求） | 创建后不解算比例 |
| 快评出卡时延（P95，站内） | ≤ 30s | 超时率 |
| 外部 adapter 可用性（启用后） | ≥ 99%（有降级） | 降级时未标注比例 = 0 |

---

## 11. 里程碑

| 阶段 | 内容 | 验证什么 |
| --- | --- | --- |
| **M1（2 周）** | FC-01 预测单 + FC-02 概率与规则 + FC-04 最小结算与 Brier | 「题面 → 概率 → 锁定 → 结算 → 得分」能跑通吗 |
| **M2（2 周）** | FC-03 快评通道（站内模型）+ FC-06 底座 / 提醒 / 事件日历 | 公告进来几十秒有人看吗、会不会太吵 |
| **M3（2 周）** | FC-05 战绩页 + FC-07 财报预测工作台（先无一致预期版本） | 用户会不会回来看「对了没」 |
| **M4** | FC-08 模拟规则回测 / FC-09 证据链 / FC-10 预测市场只读（按数据决定） | 回测口径是否经得起检查 |
| **后续** | 一致预期数据源接入 → surprise correlation → 内部「模型战绩」对照 | — |

**取舍原则**：任何需求若不能回答「它怎么被结算、和什么基准比、结果写回哪里」，本轮不做。

---

## 12. 风险与合规

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 预测被当成投资建议 | 高 | 全站措辞边界 + HouseRules 禁止词拦截 + 无买卖按钮 + 常驻披露 |
| 概率看起来准其实没校准（过度自信） | 高 | Brier / reliability / 基准并列；N < 30 不展示结论；置信度 ≠ 概率 |
| 未来函数渗入回测 | 高 | PIT gate 工具层强制 + 回测禁开放网页 + 样本晚于知识截止 + 审计 |
| 外部 Kairos API 候补 / 不稳定 / 变更 | 中 | 可插拔 adapter + 站内模型降级 + 标注 track；不对外宣称使用某模型 |
| 一致预期数据缺失 | 中 | P1 财报预测先做「无共识版」；无共识时只展示点/区间并标注，不伪造共识 |
| 成本 / 延迟假设被忽略 | 中 | 模拟回测同屏披露；收益数字只出现在模拟区并同屏 Always buy |
| 样本内外混用 / 用外部数字宣传 | 中 | 每个数字标 sample 区间；禁止用外部论文数字做产品宣传 |
| 预测市场题面的地区合规差异 | 中 | 只读、不交易、不推荐参与；地区提示 |
| 深研模型成本高 | 中 | 按需触发、自选/持仓优先、预算上限、缓存 |
| 只记对的、删掉错的 | 中 | 预测单不可删（只能 void 并写原因）；voided 可在战绩页查看 |
| 快评噪音 | 中 | 仅自选/持仓/底座默认开启；去重、限频、可关闭 |

---

## 13. 开放问题

- [ ] 快评的「有效期 / 持有期」由谁定？默认 24h 还是 1 个交易日？A 股 T+1 与美股如何对齐口径？
- [ ] 一致预期数据源选谁（授权、成本、A 股 / 美股 / 港股覆盖）？
- [ ] Kairos API 候补期间，站内模型快评的效果是否足够？是否值得申请额度做 A/B？
- [ ] 自动生成快评的范围：全部自选公告 vs 仅「重大事件分诊命中」？
- [ ] 自定义题面是否允许公开给其他用户（社区）与谁做裁判？（P2）
- [ ] 战绩页是否把「灵悟的建议」与「用户自己的判断」分账展示？（建议分开）
- [ ] 模拟回测是否复刻 Kairos 的 64,947 条新闻 + 4h/24h 双视角？（成本高，先小样本验证口径）
- [ ] 快评卡放在「今天」页还是「预测台」页为主入口？

---

## 附录 A：外部观点 → 需求映射速查

| 外部观点 | 来源 | 对应需求 | 本期覆盖 |
| --- | --- | --- | --- |
| 概率输出、三题型、criteria、不确定选项 | Kairos API | FC-01 / FC-02 | P0 |
| 证据 / 估计 / 规则 / 结果四段分工；模型不交易 | Kairos concepts | §4.4、FC-02 | P0 |
| 新闻发布 60s 入场、固定持有、13bp 成本、Always buy / Coin flip | Kairos 回测 | FC-08（§8.6） | P1 |
| 视角/样本内外/实时记录短的诚实披露 | Kairos 回测 | §8.5、§12 | P0（披露） |
| Benchmarks don't predict trading | Kairos 回测 | §8.7 | 约束 |
| 预测市场题面作为分歧对照（YES=20¢ vs 0.95） | Kairos 用例 + 帖文 | FC-10 | P1 |
| 财报三条件（ground truth / 基准 / 定性解释） | Samaya | §5、FC-07 | P0（原则）/ P1（工作台） |
| PIT gate + 时间戳新闻流 + 样本晚于知识截止 | Samaya | FC-04 | P0 |
| 一致预期 / 偏差调整 / 历史多数方向 / surprise correlation | Samaya | FC-04 / FC-07 | P0（原则）/ P1（指标） |
| 证据 → 预测调整（MACOM / Ross） | Samaya | FC-09 | P1 |
| 数据时效性 ≈ 代际差距 | Samaya | FC-03 / FC-06 | P0 |
| 专家指导作为 harness | Samaya | FC-07 / §9 | P1 |
| 隐藏一致预期（顶级模型能重建预期） | Samaya | FC-07 备注 | P1 |
| 从错误中学习 / continual learning | Samaya | FC-05 / D10 | P1 |

## 附录 B：与现有文档的关系

| 文档 | 关系 |
| --- | --- |
| [标的底座与四段流转](PRD-灵悟-标的底座与四段流转.md) | **承接**：底座 `forecast` 字段（WK-01 占位）由本 PRD 填实；WK-06「预测追踪自动比对」与 WK-09「判断胜率回测」在此提前为 FC-04 / FC-07 / FC-05 |
| [从投研助手到盯盘的同事](PRD-产品优化-从投研助手到盯盘的同事.md) | **互补**：事件驱动、合规门与「AI 不出结论」的卡口继续适用；快评卡进入「今天」页 |
| [主动服务与信任架构](PRD-灵悟-主动服务与信任架构.md) | 复用通知预算、限频与「诚实披露」原则 |
| [任务目标提醒](PRD-任务目标提醒.md) | 复用提醒 / 调度通道（锁定期、到期、结算完成） |
| [个人投研智能体 PRD](PRD-LingWu-个人投研智能体.md) | 在其数据模型与 API 地图上新增 `Forecast` 对象与 `/api/forecasts` |
| [8P 进化](PRD-灵悟-个人投研智能体-8P进化.md) | 事件分诊与跟踪计划的延伸；预测单可作为跟踪计划的一类可验证目标 |

---

**文档结束**

> 下一步建议：先评审 §7 的 12 个决策（尤其 D5 模型策略、D7 PIT 强制、D9 收益类口径）与 §11 里程碑，再进入 M1 的接口与数据结构拆分。
