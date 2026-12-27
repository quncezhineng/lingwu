# PRD：灵悟 · 会员与积分体系

> 状态：待评审（v1.0 草案）
> 涉及端：移动端（`apps/mobile`）、后端（`apps/server`）
> 入口：设置页「模型」与「工作区」之间的新增「订阅」板块

---

## 1. 背景与目标

### 1.1 背景

灵悟内置了由平台承担成本的模型（DeepSeek 等），用户无需自己准备 API Key 即可使用。
随着用户量与使用深度上升，内置模型的调用成本需要被合理计量与约束。为此引入一套
**会员 + 积分**体系：把模型消耗折算为「积分」，用套餐规定每期可用额度，用积分余额
控制实际消耗。

### 1.2 目标

1. **成本可度量**：把内置模型的 token 消耗换算成积分，用户可感知、平台可核算。
2. **转化与留存**：用免费额度完成首次体验，用套餐与加量包承接付费需求。
3. **不影响自配模型用户**：用户自己配置的模型（自带 Key）不消耗积分，保持原有体验。
4. **闭环可运营**：订单、订阅、积分流水全部落库，可查询、可对账、可人工干预。

### 1.3 非目标（本期不做）

- 复杂的多档阶梯、按量后付费、发票/开票系统。
- 团队/企业席位与子账号分摊。
- 积分的转赠、退换、跨账号合并。

---

## 2. 核心概念

| 概念 | 说明 |
| --- | --- |
| 积分（Credit） | 平台计价单位，**1 积分 = 2,000 tokens**（内置模型输入 + 输出合并估算）。 |
| 内置模型 | 平台提供、用户无需自带密钥的模型。判定标准：模型解析结果 `source === "server"` 且无用户连接配置。 |
| 自配模型 | 用户在「模型连接」里填入自己的 Key/BaseURL 的模型，**不扣积分**。 |
| 套餐（Plan） | Free / Pro / Max，决定每期赠送的积分与有效期。 |
| 加量包（Top-up） | 单独购买的积分包，长期有效，不受订阅周期影响。 |
| 订阅周期 | 付费套餐的一个计费周期（月/年），每期开始时发放当期积分。 |
| 积分账户 | 一个用户的积分总账：当前余额 + 分类明细（套餐积分 / 免费积分 / 加量包积分）。 |
| 积分流水 | 每一次积分变动（发放 / 消耗 / 过期）的明细记录。 |

---

## 3. 套餐体系（已采纳）

### 3.1 档位设计

| 套餐 | 价格 | 每期积分 | 折合可用 token | 定位 |
| --- | --- | --- | --- | --- |
| **Free 免费版** | ¥0 | 注册一次性赠送 1,000 | 约 200 万 tokens | 体验内置模型 |
| **Pro 专业版** | ¥39 / 月（¥390 / 年，约 8.3 折） | 5,000 / 月 | 约 1,000 万 tokens / 月 | 个人投研日常使用 |
| **Max 旗舰版** | ¥99 / 月（¥990 / 年，约 8.3 折） | 15,000 / 月 | 约 3,000 万 tokens / 月 | 高频研究、多 Agent 并行 |

### 3.2 加量包

| 加量包 | 价格 | 积分 | 有效期 |
| --- | --- | --- | --- |
| 小包 | ¥10 | 1,000 | 长期有效（自购买起 5 年） |
| 大包 | ¥50 | 6,000（约 8.3 折） | 长期有效 |

### 3.3 规则说明

- **免费版**：注册后一次性获得 1,000 免费积分，长期有效（示例中默认 5 年）。
- **付费套餐**：订阅成功即发放当期积分；续费时按新周期再次发放。
- **积分消耗顺序**：先消耗「套餐积分」（当期有效），再消耗「免费积分」，最后消耗「加量包积分」。
  - 依据：套餐积分有周期限制，先用临期资源更符合用户利益（与竞品 `Rena 览财` 的展示口径一致）。
- **套餐积分按周期滚动**：当期未用完的套餐积分，到期后可保留至约定宽限期（本期实现为「到期即失效」的简化模型，宽限期留待后续）。
- **积分不与现金等价**，不可提现、不可退款（依法依规另行处理的除外）。

### 3.4 默认值与可配置

- 所有档位、价格、赠送积分、加量包定义集中在服务端 `apps/server/src/credits.ts`
  的 `PLANS` 常量中，便于运营调整；前端只渲染服务端下发的目录，不写死价格。

---

## 4. 功能需求

### 4.1 设置页「订阅」板块（入口）

- 位置：设置页「模型」与「工作区」之间。
- 包含两个入口：
  1. **积分**：进入「积分管理」（`CreditsSheet`）。入口副标题显示当前剩余积分。
  2. **套餐订阅**：进入「套餐订阅」（`SubscriptionSheet`）。入口副标题显示当前套餐名。
- 点击后以浮层（`Sheet`）形式打开，与「模型连接」「通知连接」一致。

### 4.2 积分管理页

参照竞品「积分管理」页布局：

1. **余额卡**：顶部大数字展示「剩余研究积分」，右下角「充值」按钮，卡片下方一行「更新于 … 时间」。
2. **分类明细**（三项）：
   - 套餐积分：当期有效积分；有可用/无可用分别展示。
   - 免费积分：显示剩余与 **过期时间**（如「剩余积分将于 2031-12-25 过期」）。
   - 加量包积分：长期有效积分。
3. **说明文字**：解释积分口径（套餐积分仅当前周期展示、按复杂度与时长消耗、更新可能延迟）。
4. **时间筛选**：今天 / 7 天 / 30 天 + 自定义日期范围。
5. **流水表格**：列「明细 / 类型 / 日期 / 积分」，空态显示「暂无已入账消耗」。

### 4.3 套餐订阅页

参照竞品「套餐订阅」页布局：

1. **当前套餐卡**：`当前套餐：Free 免费版` + 一句话说明 + 右上角「升级」按钮。
2. **我的订单**：表格列「日期 / 状态 / 描述 / 金额」，空态显示「暂无内容」。

### 4.4 升级 / 充值流程

- 点击「升级」→ 弹出套餐选择（Free / Pro / Max + 加量包）→ 选择后创建订单 →
  调起支付（**支付宝 / 微信支付**）→ 支付成功后回调 → 发放积分 / 开通订阅 → 刷新页面。
- 点击「充值」→ 直接进入加量包选择 → 同上流程。

### 4.5 积分计算（扣分）

- **触发点**：每轮内置模型的对话完成时（服务端 `conversation.ts` 的 `complete()` 回调）。
- **口径**：`消耗积分 = ceil(估算 tokens / 1000)`，其中 tokens 由 `estimateTokens()` 估算
  （输入消息 + 本轮回复的文本合计）。
- **判定**：仅当本轮使用内置模型（`source === "server"` 且无用户连接）时扣分；自配模型不扣。
- **失败不影响对话**：扣分失败只记后台日志，绝不打断用户这一轮回复（与现有「使用计数」的容错哲学一致）。
- **余额不足**：本期先「如实记录负余额」并照常返回回复，前端在积分页与提示中给出告警；
  「硬拦截」留待后续版本（需要有明确的用户提示与降级策略）。

### 4.6 新用户赠送

- 用户首次访问工作区时，若尚无积分账户，则**幂等**创建账户并发放 1,000 免费积分，
  同时写入一条流水。幂等通过 `insertIfAbsent`（唯一约束）保证，重复访问不会重复赠送。

### 4.7 邀请奖励

- **入口**：头像菜单（`account-menu`）在「套餐订阅」与「语言」之间新增「邀请」一行，
  点击进入「邀请好友」浮层（`InviteSheet`）。
- **邀请码**：每个用户首次进入该浮层时**惰性生成**唯一邀请码，此后固定不变。
  - 码为 8 位，字母表去掉易混字符（`0/O/1/I`），约 40 bit 熵，短、好读、难猜。
  - 生成幂等：以「邀请人 → 码」反向索引保证同一用户永远拿到同一个码，并发下回读对方已建码。
- **邀请链接**：`{webUrl}/?invite={code}`；好友经该链接进入，地址栏带邀请码。
- **奖励规则**：好友**首次注册**成为灵悟用户后，邀请人获得 **500 积分**。
  - 生效范围：**全部注册方式**（邮箱验证码 / 手机 / 微信 / Apple）；只要携带邀请码且为首次建档即生效。
  - 归因时机：以「首次建档」为信号（服务端 `openWorkspace` 内 `agent.ensure` 判定），
    避免把「老用户再次登录」误判为新注册。
  - **不设上限**：邀请人数不限，多邀多得。
  - **禁止自己邀请自己**：邀请人与被邀请人相同则跳过，不发奖。
  - **幂等**：同一被邀请人重复回调（如刷新/重放）只发一次奖。
- **浮层内容**：邀请码（可复制）、邀请链接（可复制 / 分享）、邀请战绩
  （已邀请 N 位好友 / 累计获得 N 积分，无记录时给出引导文案），以及规则说明。
- **发奖记账**：复用 `CreditsService.grant`，`type: "invite"`，进免费分桶；
  发奖失败只记后台日志，不阻断注册主流程。

---

## 5. 数据模型

沿用现有 `Store`（`(owner, kind, id)` 三元组隔离，无需建表迁移），新增以下 `kind`：

| kind | id | 结构（要点） | 说明 |
| --- | --- | --- | --- |
| `credit-account` | 固定 `default` | `{ id, user_id, balance, buckets: { plan, free, bonus }, planId, planExpiresAt, freeExpiresAt, updatedAt }` | 账户总账与分类余额，读取快、单条。 |
| `credit-ledger` | UUID | `{ id, user_id, type, amount, bucket, tokens?, model?, threadId?, description, createdAt }` | 积分流水，追加式；`type ∈ {signup, plan_grant, topup, invite, consume, expire}`，`bucket ∈ {plan, free, bonus}`。 |
| `subscription` | 固定 `default` | `{ id, user_id, planId, status, startedAt, currentPeriodEnd, autoRenew }` | 当前订阅。 |
| `orders` | 订单号（= `outTradeNo`） | `{ id, user_id, itemId, itemKind: plan\|topup, yearly?, amountFen, currency, status, channel, outTradeNo, paidAt, createdAt }` | 订单；`status ∈ {pending, paid, failed, closed}`。 |
| `invite-codes` | 邀请码 | `{ id, inviterId, createdAt }` | system 命名空间；码 → 邀请人（正向索引）。 |
| `invite-owners` | 邀请人 owner | `{ id, code, createdAt }` | system 命名空间；邀请人 → 码（反向索引，保证幂等）。 |
| `invite-claims` | 被邀请人 owner | `{ id, inviterId, code, reward, createdAt }` | system 命名空间；一次归因记录，id 取被邀请人 owner 天然去重。 |

> `orders` 的 `id` 直接取 `outTradeNo`：支付回调只拿得到 `out_trade_no`，以它为主键即可
> 用 `getByKindAndId` 跨 owner 做 O(1) 反查，无需额外索引。

> 设计取舍：余额「既存账户字段又记流水」。账户字段用于快速读取与展示；流水用于审计与
> 明细列表。二者在同一事务序列中更新（先写流水、再更新账户），读多写少时以账户为准。

---

## 6. 接口清单（后端）

均挂在 `/api/*` 鉴权中间件之后（owner 取自登录态）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/credits` | 积分总览，返回 `{ account }`。首次访问会发放注册赠送。 |
| GET | `/api/credits/ledger?from=&to=` | 积分流水（按时间过滤，倒序），返回 `{ entries }`。 |
| GET | `/api/subscription` | 返回 `{ subscription, plans, topups, orders, channels }`（目录与已开通渠道由服务端下发）。 |
| GET | `/api/orders` | 返回 `{ orders }`。 |
| POST | `/api/orders` | 创建订单：请求 `{ itemId, channel, yearly? }`，成功 `201 { order, payment }`；渠道未装配返回 `503 { error: "billing.channelUnavailable" }`。 |
| GET | `/api/invite` | 当前用户的邀请码 / 邀请链接 / 邀请统计，返回 `{ code, link, reward, invited, credits }`；首次访问会惰性生成邀请码。 |
| POST | `/api/billing/alipay/notify` | 支付宝异步回调（验签，非登录态）。 |
| POST | `/api/billing/wechat/notify` | 微信支付 v3 回调（验签，非登录态）。 |

> 邀请归因复用各注册入口：`POST /api/auth/signup`、`/api/auth/otp/verify`、`/api/auth/wechat/login`、
> `/api/auth/apple/verify`、`/api/auth/phone/verify` 均接受可选 `invite` 字段；
> 微信网页授权由 `GET /api/auth/wechat/authorize?invite=` 透传，回调时回传邀请码归因。

> 回调路由需在鉴权中间件**之前**注册，靠渠道验签保证可信（与智能体邮箱 Webhook 同样的处理）。

---

## 7. 支付接入

- 渠道：**支付宝（电脑网站支付 `alipay.trade.page.pay`）+ 微信支付（Native 扫码）**。
- 抽象：`PaymentProvider` 接口，`AlipayProvider` / `WechatProvider` 两个实现；
  由环境变量决定启用哪些渠道（未配置的渠道在创建订单时返回明确错误，前端灰掉入口）。
- 返回凭据：支付宝返回 `{ mode: "url", value }`（直接打开外部支付页）；
  微信返回 `{ mode: "qrcode", value: code_url }`（供前端渲染/打开扫码链接）。
- 实现零第三方依赖：只用 `node:crypto` + 全局 `fetch` 手写 RSA2 签名/验签与
  APIv3 `AES-256-GCM` 回调解密。
- 需要配置的环境变量（逐步开通与填写见 [支付开通操作指引.md](支付开通操作指引.md)）：
  - 支付宝：`ALIPAY_APP_ID`、`ALIPAY_PRIVATE_KEY`、`ALIPAY_PUBLIC_KEY`、`ALIPAY_NOTIFY_URL`。
  - 微信支付：`WECHAT_PAY_MCH_ID`、`WECHAT_PAY_SERIAL_NO`、`WECHAT_PAY_PRIVATE_KEY`、
    `WECHAT_PAY_API_V3_KEY`、`WECHAT_PAY_PLATFORM_PUBLIC_KEY`（平台证书公钥，回调验签用）、
    `WECHAT_PAY_NOTIFY_URL`。
- **幂等**：回调按 `outTradeNo` 查订单，仅 `pending → paid` 一次性发放积分；重复回调直接幂等返回。
- **安全**：私钥只从环境变量读取，绝不入库、不进日志；回调必须验签，且校验回调金额与订单
  金额一致、回调渠道与订单渠道一致；微信回调时间戳偏差超过 300s 直接拒绝。
- **前端降级**：移动端未引入二维码库，`mode === "qrcode"` 时展示 `code_url` 文本 +
  「打开支付链接」按钮（`Linking.openURL`，可被微信/支付宝 App 接管）。

---

## 8. 前端设计

### 8.1 新增/修改文件

| 文件 | 变更 |
| --- | --- |
| `apps/mobile/src/subscription.tsx` | 新增：`CreditsSheet`、`SubscriptionSheet` 及数据 hook；流水类型新增 `invite`。 |
| `apps/mobile/src/invite.tsx` | 新增：`InviteSheet`（邀请码 / 邀请链接 / 邀请战绩 / 复制 / 分享）。 |
| `apps/server/src/invite.ts` | 新增：`InviteService`（幂等生成邀请码、反查邀请人、归因发奖、统计）与 `inviteRoutes`。 |
| `apps/mobile/src/workspace.tsx` | `Detail` 联合新增 `{ type: "credits" }`、`{ type: "subscription" }`、`{ type: "invite" }`。 |
| `apps/mobile/src/details.tsx` | 设置页插入「订阅」板块；分发器新增三个分支。 |
| `apps/mobile/src/agent-product.tsx` | 头像菜单（`account-menu`）新增「积分余量」「套餐订阅」「邀请」三个快捷入口。 |
| `apps/mobile/App.tsx`、`apps/mobile/src/api.ts` | 读取地址栏 `?invite=`，在各注册入口透传邀请码；`wechatAuthorizeUrl` 支持邀请码参数。 |
| `apps/server/src/app.ts`、`wechat-auth.ts`、`engine/service.ts` | 各注册入口接受并归因邀请码；`agent.ensure` 返回是否首次建档作为归因信号。 |
| `apps/mobile/src/i18n/locales/{en,zh-Hans}/subscription.ts` | 新增文案命名空间（含邀请）。 |
| `apps/mobile/src/i18n/locales/*/index.ts` | 注册新命名空间。 |
| `apps/mobile/src/icons/keys.ts`、`project.ts`、`index.tsx` | 新增 `Crown`（套餐订阅）、`UserPlus`（邀请）图标。 |

### 8.2 交互与状态

- 复用 `notify-connections.tsx` 的「数据驱动 + 乐观刷新 + busy/error/notice 状态机」范式。
- 复用的原子组件：`Sheet`、`Card`、`Button`、`Chip`、`Empty`、`ErrorNotice`、`LinkRow`。

---

## 9. 边界与异常

| 场景 | 处理 |
| --- | --- |
| 首次访问并发 | `insertIfAbsent` 保证注册赠送只发一次。 |
| 扣分时无账户 | 先补发注册赠送，再扣分。 |
| 支付回调重复 | 按订单号幂等，只发放一次。 |
| 支付渠道未配置 | 创建订单返回 503 + 明确文案，前端提示「该支付方式暂不可用」。 |
| 金额单位 | 一律用「分」存储，避免浮点误差。 |
| 时区 | 时间一律 ISO 8601（UTC）存储，前端按本地时区展示。 |

---

## 10. 验收标准

1. 新用户在积分页看到「剩余研究积分 1,000.00」，且刷新不会重复赠送。
2. 使用内置模型对话后，积分按 `ceil(tokens/1000)` 减少，流水出现「消耗」记录。
3. 使用自配模型对话，积分不变。
4. 「套餐订阅」页正确显示当前套餐与订单列表。
5. 升级/充值能创建订单；未配置支付渠道时给出明确错误而非白屏。
6. 中英文双语 key 完全一致，`pnpm test` 通过，`pnpm --dir apps/mobile typecheck` 通过。
7. 后端单测 [credits.test.ts](../tests/credits.test.ts) 覆盖：换算取整、注册赠送幂等（含并发）、消耗分桶顺序与透支、`markPaid` 幂等与分桶归属、支付回调（支付宝/微信）验签与金额/渠道校验、渠道装配；共 15 tests 全绿。
8. 邀请功能单测 [invite.test.ts](../tests/invite.test.ts) 覆盖：邀请码幂等与跨用户不重复、按码反查（大小写/空格容错）、首次归因发 500 积分并记 `invite` 流水、重复回调不重复发奖、自己邀请自己拒绝、无效码拒绝、多好友统计累加；共 10 tests 全绿。
9. 好友经邀请链接注册后，邀请人在「邀请」浮层看到「已邀请 1 位好友 / 累计获得 500.00 积分」，
   且积分余额同步增加 500。

---

## 11. 后续迭代（Backlog）

- 余额不足硬拦截 + 引导升级弹窗。
- 套餐积分跨期宽限期与「过期提醒」。
- 自动续费、优惠券、发票。
- 团队席位与积分共享。
- 真实 token usage 接入（待 Provider 暴露 usage 后替换估算）。
