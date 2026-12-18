# PRD：灵悟投研工作流底座 —— 标的底座表 · 四段流转 · 两道卡口

> 版本：v1.0 ｜ 日期：2026-12-15 ｜ 状态：待评审
> 输入：外部文章《投研 AI 工作流：一只标的的四段流转与九类字段底座》（微信公众号，作者「阿枢」）
> 关联文档：[从投研助手到盯盘的同事](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-产品优化-从投研助手到盯盘的同事.md)、[个人投研智能体 PRD](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-LingWu-个人投研智能体.md)、[任务目标提醒](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-任务目标提醒.md)、[UI 规格 D1+D2](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/UI-SPEC-D1-D2-观察列表与市场简报.md)

---

## 0. 一页结论

| 问题 | 结论 |
| --- | --- |
| 这篇文章真正在讲什么 | 不是「AI 更聪明」，而是**给一只标的一条可追踪的研究线**：把散在公告、财报、研报、新闻四处的信息，钉进**同一张底座表**，用**单向状态机**标记它走到哪一步。 |
| 灵悟现在的形态 | 有**零件**（观察列表、简报、监控、论点、笔记、记忆），缺**骨架**——这些零件没有围绕「一只标的」被组织成一条可追踪的线。 |
| 最大的结构性错位 | 我们的数据是**按功能分组**（行情归行情、笔记归笔记、监控归监控），而投研用户的真实动线是**按标的走完一段**。缺一张把九类字段串起来的「标的底座」。 |
| 一句话方向 | 增加一个**一等公民对象「标的底座（Dossier）」**，把已有的观察列表 / 简报 / 监控 / 论点 / 笔记 / 报告收编为它的字段，并给这条线装上**状态机 + 两道卡口 + 事件日历**。 |
| 本 PRD 的核心 | 5 个 P0 需求（底座表、四段状态机、两道卡口、事件日历、口径表）＋ 1 次今日视图内容改造 ＋ 1 套「卡口式」度量。 |
| 一句话取舍标准 | 任何字段/功能，若不能回答「它落进底座表的哪一类」，本轮不做。 |

**北极星指标建议**：**底座完整度**——观察列表中的标的，其底座表**九类字段齐备且状态在正常流转**的比例（周活账户口径）。

---

## 1. 文章拆解（作为需求依据）

文章描述的是一套「投研工作台」的搭法，可拆成 6 块。原汁原味保留如下：

### 1.1 一条研究线的四个阶段

> **入池 → 跟踪 → 点评 → 沉淀**

| 阶段 | AI 做什么 | 人做什么（卡口） |
| --- | --- | --- |
| 入池 | 对齐公司公告、财务底稿、产业链位置，与可比公司列差异 | 把关关键假设 |
| 跟踪 | 按日汇总公告/财报/行情/新闻四类信源，标出异动 | 决定看不看、先看谁 |
| 点评 | 比对数据、列逻辑链、起草初稿 | **写投资结论**（AI 只出数据与逻辑，不出看多看空） |
| 沉淀 | 归档点评+假设+触发条件，季报后自动比对预测与实际 | **确认盈利预测与目标价** |

### 1.2 底座：一张标的表，九类字段

| 字段 | 记什么 | 更新节奏 |
| --- | --- | --- |
| 标的档案 | 公司名称、代码、行业、产业链位置 | 入池时一次 |
| 财务底稿 | 近五期营收、利润、毛利率、关键比率 | 财报期 |
| 估值台账 | PE、PB 分位、历史区间、可比公司 | 每周 |
| 公告记录 | 公告时间、类型、要点、影响字段 | 随公告 |
| 信源台账 | 卖方研报观点、目标价汇总、分歧点 | 每周 |
| 观点记录 | 本方观点、关键假设、触发条件 | 点评段 |
| 预测追踪 | 盈利预测与实际、偏差原因 | 季报后 |
| 事件日历 | 财报日、股东大会、解禁、询价 | 全流程自动 |
| 口径表 | 数据定义、合规边界、禁止表述 | 全团队一份 |

> 文章特别强调「事件日历」是投研行业**多出来的一类**：别的行业错过是返工，投研错过财报日就是漏评。

### 1.3 状态四值：单向流转，不许跳

| 阶段 | 四个值（单向） |
| --- | --- |
| 入池状态 | 未入池 → 已建档 → 底稿齐 → 已入池 |
| 点评状态 | 无事件 → 事件触发 → 草稿待审 → 已发布 |
| 沉淀状态 | 未归档 → 已归档 → 假设更新 → 已复盘 |

三条铁律：**只准往前、不许回退**；填错了**另开一条更正记录、不改历史**；同一时刻只有**一个「当前阶段」**。

### 1.4 两道卡口（AI 会闯祸的两处）

- **投资结论**：AI 只输出「数据比对 + 逻辑梳理」，结论栏**留空**；倾向性表述一律标「待确认」。
- **盈利预测**：AI 只给**区间与敏感性表**，预测值与目标价**留空**；「区间可以给，数字不能给」。
- 卡口之外还有**话术边界**：AI 不输出「建议买入/卖出」，合规稿只出草稿、发出前人审。

### 1.5 今日视图

每天自动汇总四类信源，**异动单独标出**；今日视图**按标的分组，只显示「有异动的 / 待审的 / 临近事件日的」**。

### 1.6 验收与失败信号

- 验收五条：底座在 / 状态转 / 卡口停 / 日历响 / 一周后还在用。
- 三个失败信号：每次点评都要重新找数据（底座没建）、点评状态永远停在「事件触发」（草稿没人审）、AI 直接写出了目标价（卡口没设）。

---

## 2. 现状盘点：零件齐全，骨架缺失

灵悟的投研能力**零件**已经不少，问题在于它们没有被「一只标的」串起来。逐条对照文章：

| 文章的块 | 灵悟现状 | 证据 |
| --- | --- | --- |
| 标的档案 / 底座表 | 🟡 **只有 `symbols: string[]` 的扁平列表**，没有 per-symbol 的字段对象 | [agent.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/packages/domain/src/agent.ts#L313-L331) `watchlistSchema` / `symbolSchema` |
| 财务底稿 / 估值台账 | 🟡 研报里现算，不落库、不跨次复用 | [agent.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/packages/domain/src/agent.ts#L354-L370) `researchReportSchema` |
| 公告记录 / 信源台账 | 🟡 简报里汇总，随简报过期即散 | [market-briefing.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/server/src/engine/market-briefing.ts) |
| 观点记录 | ✅ 有 `InvestmentNote`（含 THESIS 类型、假设、绑定信号） | [agent.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/packages/domain/src/agent.ts#L428-L447) |
| 预测追踪 | 🟡 有「论点自动回检」，但不追踪「盈利预测 vs 实际」 | [thesis-evidence.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/server/src/engine/thesis-evidence.ts) |
| 事件日历 | ❌ 明确未接入 | [agent.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/packages/domain/src/agent.ts#L342-L345) `events_status: "not_implemented"` |
| 口径表 | ❌ 只有零散的术语字段，无集中「数据定义/合规边界/禁止表述」 | [agent.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/packages/domain/src/agent.ts#L152-L172) `FinanceTerms` / `DealHabits` |
| 四段状态机 | ❌ 无标的级状态；任务有状态但和「标的走到哪一步」无关 | `Monitor.status`、任务状态机均为执行态 |
| 两道卡口 | 🟡 有雏形：论点判定缺数据时返回 `pending_confirmation`，绝不伪造；Google 写入走 action review | [agent.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/packages/domain/src/agent.ts#L418-L426) `noteCheckSchema` |
| 今日视图 | 🟡 有壳、装错内容 | [UI 规格 §3.1](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/UI-SPEC-D1-D2-观察列表与市场简报.md) 首页仍是「邮件 / 日历 / 待办」 |

**一句话判断**：文章讲的「底座、状态、卡口、日历」四样里，我们**只有零散的一半**，而且散落各处、没被同一只标的收口。

---

## 3. 缺口诊断

### G1 缺「标的底座」这个收口对象

现在数据**按功能分表**：`Watchlist.symbols` 存代码、`InvestmentNote` 存观点、`MarketBriefing` 存当日快照、`Monitor` 存监控规则。用户想看「600519 这家公司我到底掌握了什么」，需要在四个模块之间来回跳，且**没有任何一处能完整回答**。文章的价值正在于：**九类字段必须挂在同一只标的上**。

### G2 缺标的级状态机，动线不可见

我们有一堆执行态（`queued/running/paused/failed`），但**没有「这只标的走到研究线的第几步」**。结果是用户无法一眼回答文章里那个关键问题——「今天它到底卡在哪一段」。

### G3 卡口是散点，不是显式门

`noteCheckSchema` 的 `pending_confirmation` 是**好雏形**，但它只在「论点周检」这一条路径上出现。文章要的是**两处显式卡门**：投资结论、盈利预测——AI 到这两处必须**停下留空**，界面上要能看见「这里等一个人」。

### G4 事件日历完全空缺（已知硬缺口）

`marketBriefingSchema.events_status` 恒为 `not_implemented`；`FEATURES.md` 也写明监控「不是交易日历」。而文章把「事件日历」列为投研多出来的**第九类字段**，并给了失败信号「错过财报日=漏评」。

### G5 口径表没有承载体

任何基金/投顾团队都有一份「数据怎么算、什么不能说」的口径表。灵悟现在**没有地方放它**，导致：AI 每轮重新解释口径、合规禁止表述无法在生成时强制拦截。

### G6 「今日」装的是日程，不是投研

[UI 规格](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/UI-SPEC-D1-D2-观察列表与市场简报.md) 已在首页插入了简报卡片，但首页主体仍是邮件/日历/待办。文章要的今日视图是**按标的分组、只显示异动/待审/临近事件**。

---

## 4. 借鉴取舍

### 4.1 值得借鉴（进本 PRD）

| 借鉴点 | 为什么值钱 |
| --- | --- |
| **标的底座表（九类字段，挂同一标的）** | 把散件收口成可复用资产，直击留存 |
| **四段状态机 + 单向流转 + 更正记录** | 「卡在哪一段」可一屏看完，且审计友好 |
| **两道显式卡口（结论 / 预测留空）** | 与灵悟「绝不伪造结论」的既有原则同构，易落地 |
| **事件日历作为一等字段** | 补齐已知硬缺口，且是投研特有的「不可错过」项 |
| **口径表集中化** | 合规边界的唯一承载体，可注入生成链路 |
| **今日视图按标的分组** | 把「问答」拉到「事件驱动」，与既有方向一致 |

### 4.2 不照搬

| 不照搬 | 理由 |
| --- | --- |
| 「WorkBuddy 十条指令一次搭出来」 | 那是**提示词搭建法**，灵悟是**产品**，应把这些约束做进数据模型与界面，而不是让用户背指令 |
| 「全团队一份口径表」的团队协作 | 涉及多租户与权限，本期只做**账户级单份**，团队化放 P1 |
| 特定行业字段硬编码 | 九类字段应做成**可扩展的字段组**，不写死行业 |
| 让用户手工维护底座表 | 与灵悟自动化的定位冲突；底座字段应由 Agent **自动填充候选值，人只做确认** |

---

## 5. 需求清单总览

### P0（本期，可独立验证）

| ID | 需求 | 对应缺口 | 优先级理由 |
| --- | --- | --- | --- |
| WK-01 | 标的底座表 Dossier（九类字段收口） | G1 | 一切的基础，没它其余都是浮萍 |
| WK-02 | 四段状态机（单向 + 更正记录） | G2 | 决定「动线是否可见」 |
| WK-03 | 两道卡口（投资结论门 / 盈利预测门） | G3 | 决定「AI 会不会闯祸」 |
| WK-04 | 事件日历接入（打通 `events_status`） | G4 | 补齐已知硬缺口 |
| WK-05 | 口径表 HouseRules（数据定义 / 合规边界 / 禁止表述） | G5 | 合规准入条件 |
| WK-00 | 今日视图按标的分组（改造，不新增页） | G6 | 改动小、感知强 |

### P1（验证后）

| ID | 需求 | 对应缺口 |
| --- | --- | --- |
| WK-06 | 预测追踪自动比对（季报后预测 vs 实际、偏差归因） | 预测追踪字段闭环 |
| WK-07 | 团队级口径表与共享底座 | 多租户 |
| WK-08 | 底座字段的模板化（不同行业用不同字段组） | 行业扩展 |
| WK-09 | 判断胜率回测（基于 WK-02 状态留痕） | 留存钩子 |

### P2（观察）

- 底座表导出为团队标准表格（Excel/飞书）
- 多标的横向对比视图（同字段拉平）

### 明确不做（Anti-scope）

| 不做 | 理由 |
| --- | --- |
| 交易下单 / 荐股结论 | 合规红线，与文章「AI 不出看多看空」一致 |
| 让用户手抄九类字段 | 与「Agent 自动填充候选、人只确认」冲突 |
| 把九类字段做成固定表 | 会锁死行业，改为可扩展字段组 |
| 实时行情终端 | 打不过专业终端，且不产生判断 |

---

## 6. P0 详细需求

### WK-01 标的底座表（Symbol Dossier）

**用户故事**

> 作为盯 20 只票的研究员，我希望打开任意一只标的，一屏看到我对它**已经掌握的全部**——档案、财务、估值、公告、信源、观点、预测、事件——而不是在四个模块之间拼图。

**功能行为**

1. **一等公民对象**：`SymbolDossier` 以 `symbolCode` 为键，归属 `ownerId`，**代码口径复用观察列表**（`Watchlist.symbols` / `symbolSchema.code`，避免两套代码体系）。
2. **九类字段**（对应文章底座表，落库为**可空字段组**，缺失显示「待补」而非报错）：

   | 字段组 | 映射到的现有能力 |
   | --- | --- |
   | `profile` 标的档案 | `symbolSchema`（name/sector/market）+ 盘面信息 |
   | `financials` 财务底稿 | 研报 `researchReportSchema.sections.financials` 沉淀 |
   | `valuation` 估值台账 | 研报 `sections.valuation` + 可比公司 |
   | `announcements` 公告记录 | 简报信源沉淀 |
   | `sources` 信源台账 | 简报/搜索证据沉淀（卖方观点、目标价、分歧） |
   | `views` 观点记录 | `InvestmentNote`（THESIS / BUY_REASON / SELL_REASON / RESEARCH） |
   | `forecast` 预测追踪 | 新增（见 WK-06） |
   | `events` 事件日历 | 见 WK-04 |
   | `houseRules` 口径表 | 见 WK-05（引用，不复制） |

3. **自动填充**：底座字段由 Agent 在入池 / 跟踪 / 点评时**自动写入候选值**并标注来源；**用户只做确认或修正**，不手抄。
4. **来源标注**：每个字段值带 `source`（URL + 抓取时间），无来源标「待确认」。

**验收标准**

- 打开任一底座可一屏看到九类字段分区（缺失分区显示「待补」）
- 每个非空字段 100% 可点开来源；无来源字段标「待确认」
- 入池一只新标的 ≤ 3 步，档案与财务底稿有候选值

**涉及模块**

`packages/domain/src/`（新增 `dossier.ts`）、`apps/server/src/engine/`（新增 `dossier.ts` + `dossier-routes.ts`）、`apps/mobile/src/`（新增 `dossier-view.tsx`）、与 [watchlists.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/server/src/engine/watchlists.ts)、[notes.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/server/src/engine/notes.ts)、[research 报告](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/packages/domain/src/agent.ts#L354-L370) 打通。

**数据模型**

```ts
// packages/domain/src/dossier.ts
export const dossierStageSchema = z.object({
  pool:   z.enum(["unpooled", "filed", "materials_ready", "pooled"]),
  review: z.enum(["no_event", "triggered", "draft_pending", "published"]),
  settle: z.enum(["unarchived", "archived", "assumption_updated", "reviewed"]),
});

export const symbolDossierSchema = z.object({
  id: z.string().uuid(),
  ownerId: z.string(),
  symbolCode: z.string(),                 // 复用观察列表代码口径
  market: z.enum(["US", "CN", "HK"]),
  stage: dossierStageSchema,              // 见 WK-02
  fields: z.object({
    profile:       z.any().optional(),
    financials:    z.array(z.any()).optional(),
    valuation:     z.any().optional(),
    announcements: z.array(z.any()).optional(),
    sources:       z.array(z.any()).optional(),
    views:         z.array(z.string()).optional(),   // 引用 InvestmentNote.id
    forecast:      z.array(z.any()).optional(),
    events:        z.array(z.any()).optional(),      // 见 WK-04
  }),
  houseRulesId: z.string().uuid().optional(),        // 见 WK-05
  updatedAt: z.string().datetime(),
});
```

---

### WK-02 四段状态机（单向流转 + 更正记录）

**用户故事**

> 作为组长，我希望一眼看出每只标的卡在研究线的哪一步，且状态**只会往前**、**改了也有痕迹**。

**功能行为**

1. **三套状态，每套四值**（严格采用文章取值）：
   - `pool`：`unpooled` → `filed` → `materials_ready` → `pooled`
   - `review`：`no_event` → `triggered` → `draft_pending` → `published`
   - `settle`：`unarchived` → `archived` → `assumption_updated` → `reviewed`
2. **单向流转**：任何回退请求被服务端拒绝（返回明确的「需更正记录」错误）。
3. **更正记录**：填错时新增一条 `correction` 转换（不修改历史转换），历史留痕用于审计。
4. **当前阶段汇总**：底座列表与今日视图按 `stage` 分组，一屏看完「卡在哪一段」。

**验收标准**

- 状态回退请求 100% 被拒，且提示「请新建更正记录」
- 更正记录可查，历史转换不被覆盖
- 同一标的任一时刻三个字段各只有一个当前值

**涉及模块**

`apps/server/src/engine/dossier.ts`（状态转换校验）、`dossier-routes.ts`、前端底座列表分组。

**数据模型**

```ts
export const stageTransitionSchema = z.object({
  id: z.string().uuid(),
  dossierId: z.string().uuid(),
  field: z.enum(["pool", "review", "settle"]),
  from: z.string(),
  to: z.string(),
  actor: z.enum(["user", "agent"]),
  at: z.string().datetime(),
  correctionOf: z.string().uuid().optional(),   // 更正记录指向被更正的转换
});
```

---

### WK-03 两道卡口（投资结论门 / 盈利预测门）

**用户故事**

> 作为合规敏感的研究员，我希望 AI 到「下结论」「给数字」这两处**必须停下**，把决定权交还给我。

**功能行为**

1. **两道显式门**：
   - `investment_conclusion`：AI 只填 `dataComparison`（数据比对）与 `logic`（逻辑链），**`conclusion` 留空**。
   - `forecast_target`：AI 只填 `range`（区间）与 `sensitivity`（敏感性表），**`targetPrice`/预测值留空**。
2. **待确认标注**：AI 的任何倾向性表述自动标「待确认」。
3. **人审后才放行**：`status` 由 `awaiting_human` 变为 `confirmed` **只能由人触发**，复用现有 action review 机制；未确认的门不得进入 `published` / `reviewed` 状态。
4. **与既有原则对齐**：沿用 `noteCheckSchema` 的 `pending_confirmation` 语义——**缺依据宁可留空，绝不伪造**。

**验收标准**

- 未确认的门存在时，标的无法流转到 `published`（点评）/`reviewed`（沉淀）
- AI 输出中不出现目标价数字；出现则被拦截
- 每道门的确认动作 ≤ 2 次点击，审计日志可查

**涉及模块**

`apps/server/src/engine/dossier.ts`（门校验）、与 [thesis-evidence.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/server/src/engine/thesis-evidence.ts) 的判定语义复用、[action review](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/FEATURES.md) 机制。

**数据模型**

```ts
export const gateItemSchema = z.object({
  id: z.string().uuid(),
  dossierId: z.string().uuid(),
  kind: z.enum(["investment_conclusion", "forecast_target"]),
  aiDraft: z.object({
    dataComparison: z.string().optional(),
    logic: z.string().optional(),
    range: z.object({ low: z.number(), high: z.number() }).optional(),
    sensitivity: z.any().optional(),
  }),
  humanDecision: z.object({
    conclusion: z.string().optional(),
    targetPrice: z.number().optional(),
    decidedBy: z.string(),
    decidedAt: z.string().datetime(),
  }).optional(),
  status: z.enum(["awaiting_human", "confirmed"]),
});
```

---

### WK-04 事件日历接入

**用户故事**

> 作为盯一只临近财报的标的的用户，我希望**今天第一屏**就看到「它三天后发财报」，而不是自己记。

**功能行为**

1. **打通 `events_status`**：把 [marketBriefingSchema](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/packages/domain/src/agent.ts#L342-L345) 的 `events` 从 `not_implemented` 推进到 `available`（数据源见 §10 风险）。
2. **事件类型**：`earnings` 财报 / `agm` 股东大会 / `unlock` 解禁 / `inquiry` 询价 / `dividend` 分红除权 / `other`。
3. **按市场取日历**：A 股 / 港股 / 美股各自交易日历，按标的所属市场判断（不承诺「实时」）。
4. **写入底座 `events` 字段**，并在**今日视图**中「临近事件日」分组置顶；事件过期未处理标 `missed`（呼应文章「错过财报日=漏评」）。
5. **来源标注**：事件带 `source` 与抓取时间；数据未接入时**明确标注**，不把空列表当作「今天没有事件」。

**验收标准**

- 任一临近财报日的标的，今日视图第一屏可见
- `events_status` 为 `not_implemented` 时客户端**不得**把空列表渲染为「无事件」
- 事件过期未处理会被标记并可提醒

**涉及模块**

`packages/domain/src/dossier.ts`（事件字段）、`apps/server/src/engine/market-briefing.ts`、新增 `event-calendar.ts`、[briefing-view.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/mobile/src/briefing-view.ts)（`briefingSuggestions` 复用）。

**数据模型**

```ts
export const eventCalendarItemSchema = z.object({
  id: z.string().uuid(),
  symbolCode: z.string(),
  kind: z.enum(["earnings", "agm", "unlock", "inquiry", "dividend", "other"]),
  date: z.string().date(),
  time: z.string().optional(),
  timezone: z.string().optional(),
  source: z.string().optional(),
  status: z.enum(["pending", "passed", "missed"]),
});
```

---

### WK-05 口径表 HouseRules（数据定义 / 合规边界 / 禁止表述）

**用户故事**

> 作为要对合规负责的人，我希望「数据怎么算、什么不能说」有**唯一一份**，且生成时被强制执行。

**功能行为**

1. **一个账户一份**（本期）：`dataDefinitions`（数据口径）、`complianceBoundary`（合规边界）、`forbiddenPhrases`（禁止表述）。
2. **默认禁止表述**：内置基础词表（收益承诺、保本、「稳赚」等），用户可增删；生成内容命中即拦截或改写。
3. **注入生成链路**：底座表的字段汇总、点评起草、交付物生成时**读取同一份口径表**，保证「全团队一份、不乱改」（本期为账户级）。
4. **可被底座引用**：`SymbolDossier.houseRulesId` 指向它，改一处、全局生效。

**验收标准**

- 命中禁止表述的内容 100% 被拦截或标注，不允许直接进 `published`
- 修改口径表后，新生成内容在下一次生成即生效
- 口径表为**单一来源**，不存在多份并存

**涉及模块**

`apps/server/src/engine/`（新增 `house-rules.ts` + 路由）、`apps/mobile/src/`（口径表编辑页）、生成链路注入点（点评/交付物）。

**数据模型**

```ts
export const houseRulesSchema = z.object({
  id: z.string().uuid(),
  ownerId: z.string(),
  scope: z.enum(["account", "team"]).default("account"),
  dataDefinitions: z.array(z.object({ key: z.string(), definition: z.string() })),
  complianceBoundary: z.array(z.string()),
  forbiddenPhrases: z.array(z.string()),
  updatedAt: z.string().datetime(),
  updatedBy: z.string(),
});
```

---

### WK-00 今日视图按标的分组（改造，不新增页）

**用户故事**

> 我每天打开灵悟，只想看到「今天必须看得那一屏」——有异动的、等我审的、临近事件的。

**功能行为**

1. **三段式**：`① 有异动的标的` / `② 待我审批（卡口的门）` / `③ 临近事件日`，全部**按标的分组**。
2. **不新增页面**：复用首页与 [briefing-card.tsx](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/mobile/src/briefing-card.tsx)；[UI 规格](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/UI-SPEC-D1-D2-观察列表与市场简报.md) 已定义好卡片、分组表格与语义色。
3. **降级通用卡片**：邮件 / 日历 / 待办卡片**不删除**，降级到「我的 → 连接器」（与既有 `HIDDEN_TODAY_SECTIONS` 开关一致）。
4. **与既有 PRD 对齐**：本条是 [从投研助手到盯盘的同事](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-产品优化-从投研助手到盯盘的同事.md) 中 OPT-00 的延续，本期把分组维度从「拥挤的卡片」改为**按标的**。

**验收标准**

- 首页第一屏可见三个调研分组；无异动时不渲染空分组
- 临近财报的标的必在前两屏
- 通用卡片降级后，仍可从「我的」进入

**涉及模块**

`apps/mobile/src/screens.tsx`（TodayScreen 内容模型）、[briefing-view.ts](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/mobile/src/briefing-view.ts)、[briefing-card.tsx](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/mobile/src/briefing-card.tsx)。

**落地状态（2026-12-18 · 已完成）**

- **承载方式修正**：浏览器级验证发现线上 Shell（[agent-product.tsx](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/apps/mobile/src/agent-product.tsx) 的 `AgentProductShell`）没有 `today` 分支，`TodayScreen` 不可达。经拍板，改为在现有 Shell 内**接入一个「今天」页**（不新增路由库，仅新增一个 `Section` + 右栏/手机底栏入口），`TodayScreen` 即该页正文。
- **本期范围**：做实 `① 有异动的标的`（真实简报数据）与 `③ 临近事件日`（现有日历事件）；`② 待我审批` 仅在有待审数据时出现。**空分组一律不渲染**（「不发明数据」）。
- 验收对照：首页第一屏可见分组（三段通用、按数据出现）✅；空分组不渲染 ✅；通用卡片降级后仍可从「我的 → 工作区」进入 ✅。详见 [timeline.md](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/timeline.md) 2026-12-18 条目。

---

## 7. 关键设计决策（需要拍板）

| # | 决策 | 建议 | 理由 |
| --- | --- | --- | --- |
| D1 | 底座表是「新表」还是「聚合视图」 | **新对象 + 引用现有实体** | 避免数据重复；`views`/`events` 引用而非复制 |
| D2 | 状态机「单向」是否允许人工强制回退 | **不允许，只能更正记录** | 文章铁律，且审计友好 |
| D3 | 卡口是「模型自觉」还是「结构留空 + 服务端拦截」 | **结构留空 + 服务端拦截** | 模型自觉不可靠，必须机制化 |
| D4 | 九类字段是固定还是可扩展 | **可扩展字段组** | 不锁死行业 |
| D5 | 口径表账户级还是团队级 | **本期账户级，团队级 P1** | 避开多租户复杂度 |
| D6 | 底座字段谁来填 | **Agent 填候选、人确认** | 与自动化定位一致，降用户负担 |
| D7 | 事件日历数据源 | **先「公告/日历源 + 浏览器兜底」并标注延迟** | 不承诺实时，先可用 |

---

## 8. 度量体系

### 北极星

**底座完整度** = 观察列表中的标的，其底座表**九类字段齐备且状态正常流转**的比例（周活账户口径）。

### 核心指标

| 指标 | 目标 | 反面指标（同时看） |
| --- | --- | --- |
| 底座字段自动填充率 | ≥ 70% | 用户手改率 ≤ 30% |
| 状态流转「卡住」标的占比（`triggered` 超 3 天未审） | ≤ 15% | — |
| 卡口拦截有效性（未确认门进入 published 的次数） | 0 | 卡口误拦截率 ≤ 5% |
| 临近事件召回率（有财报的标的被今日视图展示比例） | ≥ 95% | 误报（无事件却显示） ≤ 2% |
| D7 留存 | ≥ 30% | — |

> `docs/PRD-LingWu-个人投研智能体.md` §3.2 的旧指标保留为**健康度指标**。

---

## 9. 里程碑

| 阶段 | 内容 | 验证什么 |
| --- | --- | --- |
| **M1（2 周）** | WK-01 底座表 + WK-00 今日视图分组 | 用户会不会每天打开「今日」 |
| **M2（2 周）** | WK-02 状态机 + WK-03 两道卡口 | AI 会不会在卡口处停下 |
| **M3（2 周）** | WK-04 事件日历 + WK-05 口径表 | 会不会漏评 / 会不会说错话 |
| **M4** | P1 按数据决定：WK-06 vs WK-07 | — |

**取舍原则**：任何需求若不能回答「它落进底座表的哪一类、让用户少盯了多久」，本轮不做。

---

## 10. 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 事件/公告数据源不稳定 | 高 | 先「源清单 + 浏览器抓取」兜底，UI 标注延迟；不做「实时」承诺 |
| 底座表用不起来（用户懒得确认） | 高 | Agent 自动填候选 + 入池 ≤ 3 步；缺失显示「待补」不阻塞 |
| 状态机被用户觉得繁琐 | 中 | 只暴露「当前阶段」一屏，不暴露内部转换细节 |
| 卡口拖慢体验 | 中 | 卡口仅 2 处，确认 ≤ 2 次点击 |
| 口径表禁止词表误伤 | 中 | 命中先标注后拦截，允许一键放行并留痕 |
| 与既有 PRD 重叠导致重复建设 | 中 | 底座表**收编**既有零件，不新建并行模块（见附录 B） |

---

## 11. 开放问题

- [ ] 底座是否对**非持仓、非自选**标的也开放？（建议开放，搜索到即可建底座）
- [ ] 三套状态是否都需要暴露给用户，还是只暴露「当前阶段」合成值？（建议只暴露合成值）
- [ ] 事件日历的数据源优先级：交易所日历 vs 第三方公告源 vs 浏览器兜底？
- [ ] 口径表的 `forbiddenPhrases` 是否允许按标的/行业差异化？
- [ ] 底座表是否需要「导出为团队标准表」？（P2）

---

## 附录 A：文章观点 → 需求映射速查

| 文章观点 | 对应需求 | 覆盖状态 |
| --- | --- | --- |
| 底座表九类字段 | WK-01 | 本期 |
| 四段状态单向流转 | WK-02 | 本期 |
| 两道卡口（结论 / 预测） | WK-03 | 本期 |
| 事件日历（投研多一类） | WK-04 | 本期 |
| 口径表（全团队一份） | WK-05 | 本期（账户级） |
| 今日视图按标的分组 | WK-00 | 本期 |
| 预测与实际比对 | WK-06 | P1 |
| 十条搭建指令 | — | 不照搬（做进产品） |
| 团队协作 | WK-07 | P1 |
| 验收五条 / 失败信号 | §6 各需求验收标准 | 本期 |

## 附录 B：与现有文档的关系

| 文档 | 关系 |
| --- | --- |
| [从投研助手到盯盘的同事](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-产品优化-从投研助手到盯盘的同事.md) | **互补**：该文解决「盯 / 论点 / 模板 / 交付物 / 合规」的能力面；本 PRD 解决「一只标的研究线的骨架」。事件日历（OPT-01 L2）、今日视图（OPT-00）、合规门（OPT-05）两文需**合并去重** |
| [个人投研智能体 PRD](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-LingWu-个人投研智能体.md) | 功能面不变；本 PRD 在其之上加「底座 + 状态机」的组织层 |
| [任务目标提醒](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-任务目标提醒.md) | 复用其目标/提醒体系；底座事件日历挂到同一提醒通道 |
| [多 Agent 记忆系统](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-多Agent记忆系统.md) | 互补：记忆解决「怎么记」，底座解决「一只标的记什么」；`views` 字段复用 `InvestmentNote` |
| [UI 规格 D1+D2](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/UI-SPEC-D1-D2-观察列表与市场简报.md) | 设计系统与卡片规范继续复用；今日视图分组沿用其分组表格与语义色 |

---

**文档结束**

> 下一步建议：先评审 §7 的 7 个决策与 §9 里程碑，并与 [从投研助手到盯盘的同事](file:///Users/luffy/Code/QunCeZhiNeng/lingwu/docs/PRD-产品优化-从投研助手到盯盘的同事.md) 做一次需求合并去重，再进入拆分。
