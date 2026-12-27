/**
 * 积分与会员体系：积分账户、积分流水、套餐订阅、订单。
 *
 * 设计要点（详见 `docs/PRD-灵悟-会员与积分体系.md`）：
 * - 只计量「内置模型」的消耗（模型解析结果为 `source === "server"` 且用户未自配连接），
 *   自配模型不扣积分，保持既有体验。
 * - 换算口径基准为 `1 积分 = 2,000 tokens`，token 数由 `estimateTokens()` 估算
 *   （Provider 侧真实 usage 暂不可得，后续可平滑替换）。
 *   在各模型 API 单价差异较大（如 V4-Pro 约为 V4.1-Flash 的 4 倍）时，再乘一个
 *   「按模型的扣分系数」（`MODEL_CREDIT_MULTIPLIER`），让各模型的每积分成本大致打平。
 * - 全部落在现有 `Store`（`(owner, kind, id)` 三元组隔离）里，新增 kind、无需建表迁移：
 *   `credit-account` / `credit-ledger` / `subscription` / `orders`。
 * - 余额采用「账户字段 + 流水」双写：账户用于快速读取展示，流水用于审计与明细。
 *
 * 并发：账户更新用自增的 `rev` 做乐观锁（`compareAndSwap`），冲突则回读重算；
 * 积分流水为追加式（UUID 主键，天然无冲突）。
 */
import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { z } from "zod";
import { CREDITS_EXHAUSTED_MARKER } from "../../../packages/domain/src/index.ts";
import type { Store } from "./db.ts";
import { backgroundFailure } from "./log.ts";

/** Store 里使用的 kind。 */
export const CREDIT_ACCOUNT_KIND = "credit-account";
export const CREDIT_LEDGER_KIND = "credit-ledger";
export const SUBSCRIPTION_KIND = "subscription";
export const ORDERS_KIND = "orders";

/** 账户 / 订阅这类「一个用户仅一条」的记录，固定 id。 */
const SINGLETON_ID = "default";

/** 换算口径基准：1 积分 = 2,000 tokens（未计模型系数）。 */
export const TOKENS_PER_CREDIT = 2_000;

/**
 * 按模型加权的积分扣分系数（相对基准换算）。
 *
 * - 动机：内置模型的 API 单价差异很大——DeepSeek V4-Pro 的混合单价约为 V4.1-Flash 的
 *   4 倍，而扣分若只看 token 数，用户都切到贵模型时会把平台毛利吃穿。对贵模型按系数
 *   放大扣分，即可让各模型的「每积分成本」大致打平。
 * - 键为模型短名（`provider/` 前缀可省略，`deepseek/deepseek-v4-pro` 亦命中）。
 * - 未命中的模型（含默认的 `deepseek-flash`）一律按 1× 计，保持既有体验不变。
 * - 运营调价只改这里：V4-Pro 取 2.5×，对应 Plus/Pro/Max 三档的成本平衡点。
 */
export const MODEL_CREDIT_MULTIPLIER: Record<string, number> = {
  "deepseek-v4-pro": 2.5,
};

/** 解析模型 id 对应的扣分系数；未配置或未指定模型时返回 1。 */
export function creditMultiplierFor(model?: string): number {
  if (!model) return 1;
  for (const [key, multiplier] of Object.entries(MODEL_CREDIT_MULTIPLIER)) {
    if (model === key || model.endsWith(`/${key}`)) return multiplier;
  }
  return 1;
}

/**
 * 内置模型「积分不足」的两条提示文案（单聊 / 后台任务）。
 *
 * - 前缀固定为 `CREDITS_EXHAUSTED_MARKER`：前端识别到标记后展示「去充值 / 配置自己的
 *   模型」入口，并把标记从展示文案中剔除，实际文案由前端按当前语言渲染。
 * - 这里的英文仅作非 App 客户端（直接用 API）的兜底，不在 App 内直接展示。
 * - 文案刻意避开 `task-presentation.ts` 的内部诊断黑名单（如「model is not configured」
 *   之类），否则后台任务的提问会被前端当作内部报错过滤掉，用户看不到引导。
 */
export const CREDITS_EXHAUSTED_NOTICE = `${CREDITS_EXHAUSTED_MARKER} Your built-in model credits are used up. Top up credits or connect your own model API in My settings, then try again.`;

/** 后台任务版本：任务已暂停，用户处理积分或模型后回复「继续」即可恢复。 */
export const CREDITS_EXHAUSTED_TASK_NOTICE = `${CREDITS_EXHAUSTED_MARKER} Your built-in model credits are used up, so this task is paused. Top up credits or connect your own model API in My settings, then reply "continue".`;

/** 新用户注册一次性赠送的免费积分。 */
export const SIGNUP_BONUS_CREDITS = 1_000;

/** 注册赠送积分的有效期（天）。 */
export const SIGNUP_BONUS_DAYS = 90;

/** 邀请奖励积分的有效期（天）。 */
export const INVITE_BONUS_DAYS = 180;

/** 月付套餐当期积分的有效期（天）。 */
export const PLAN_PERIOD_DAYS = 30;

/** 年付套餐当期积分的有效期（天）。 */
export const PLAN_YEARLY_DAYS = 365;

/** 加量包积分的有效期（天）。 */
export const TOPUP_DAYS = 365;

/** 各来源批次的默认有效期（天）；未列出的来源默认不过期。 */
const LOT_EXPIRY_DAYS: Record<CreditLotSource, number> = {
  signup: SIGNUP_BONUS_DAYS,
  invite: INVITE_BONUS_DAYS,
  plan_grant: PLAN_PERIOD_DAYS,
  topup: TOPUP_DAYS,
};

/** 消耗积分时，先从哪个桶扣：套餐 → 免费 → 加量包。 */
const CONSUME_ORDER: readonly CreditBucket[] = ["plan", "free", "bonus"];

export type CreditBucket = "plan" | "free" | "bonus";
export type PlanId = "free" | "plus" | "pro" | "max";
/** 积分批次来源：注册礼 / 邀请奖 / 套餐发放 / 加量包。 */
export type CreditLotSource = "signup" | "invite" | "plan_grant" | "topup";
export type LedgerType = "signup" | "plan_grant" | "topup" | "invite" | "consume" | "expire";

/** 一个积分分桶的余额。 */
export interface CreditBuckets {
  plan: number;
  free: number;
  bonus: number;
}

/**
 * 一个积分批次（lot）：同一来源 / 同一到期时间的一批积分。
 *
 * 引入它的原因：一个分桶可能有多个到期时间——例如免费桶里既有「注册礼（90 天）」
 * 又有「邀请奖（180 天）」，单一 `freeExpiresAt` 装不下，故改为「分桶余额 + 批次列表」。
 * `buckets` 仍是可用余额的事实来源；`lots` 记录它是怎么来的、分别何时到期。
 */
export interface CreditLot {
  id: string;
  bucket: CreditBucket;
  source: CreditLotSource;
  /** 发放总量（展示 / 审计用）。 */
  amount: number;
  /** 剩余可用量。 */
  remaining: number;
  grantedAt: string;
  /** 到期时间（ISO）；缺省表示永不过期。 */
  expiresAt?: string;
}

/** 积分账户：一个用户仅一条（id 固定 `default`）。 */
export interface CreditAccount {
  id: string;
  user_id: string;
  /** 总余额 = 三个分桶之和。 */
  balance: number;
  buckets: CreditBuckets;
  /** 各来源批次，逐批独立到期；存量账户首次读取时按当前余额现场合成。 */
  lots?: CreditLot[];
  /** 当前套餐。 */
  planId: PlanId;
  /** 套餐积分「最近将到期」时间（ISO，由批次派生，供前端展示）。 */
  planExpiresAt?: string;
  /** 免费积分「最近将到期」时间（ISO，由批次派生，供前端展示）。 */
  freeExpiresAt?: string;
  /** 加量包积分「最近将到期」时间（ISO，由批次派生，供前端展示）。 */
  bonusExpiresAt?: string;
  /** 乐观锁版本号，每次写入自增。 */
  rev: number;
  updatedAt: string;
}

/** 一条积分流水。`amount` 为负表示消耗。 */
export interface CreditLedgerEntry {
  id: string;
  user_id: string;
  type: LedgerType;
  /** 变动分值：发放为正、消耗为负。 */
  amount: number;
  bucket: CreditBucket;
  /** 本次消耗估算的 token 数（仅 consume 记录）。 */
  tokens?: number;
  model?: string;
  threadId?: string;
  description: string;
  createdAt: string;
}

/** 追加流水时的入参；`id` / `user_id` / `createdAt` 由服务层补齐。 */
type LedgerInput = Omit<CreditLedgerEntry, "id" | "user_id" | "createdAt">;

/** 当前订阅。 */
export interface Subscription {
  id: string;
  user_id: string;
  planId: PlanId;
  status: "active" | "canceled";
  startedAt: string;
  /** 当前周期结束时间（付费套餐才有）。 */
  currentPeriodEnd?: string;
  autoRenew: boolean;
}

export type OrderStatus = "pending" | "paid" | "failed" | "closed";

/** 调起支付的凭据：由服务端生成（含签名），前端只负责打开链接或渲染二维码。 */
export interface PaymentTicket {
  channel: "alipay" | "wechat";
  /** `url`：跳转外部浏览器 / App；`qrcode`：展示二维码内容供扫码。 */
  mode: "url" | "qrcode";
  value: string;
}

/** 一笔订单。金额一律用「分」存储，避免浮点误差。 */
export interface Order {
  id: string;
  user_id: string;
  itemId: string;
  itemKind: "plan" | "topup";
  /** 套餐是否按年付。 */
  yearly?: boolean;
  amountFen: number;
  currency: "CNY";
  status: OrderStatus;
  channel: "alipay" | "wechat";
  /** 商户订单号（对账用）。 */
  outTradeNo: string;
  paidAt?: string;
  createdAt: string;
}

/** 套餐定义（价格单位：分）。 */
export interface PlanDefinition {
  id: PlanId;
  priceFen: number;
  /** 年付价格（分）；0 表示不支持年付。 */
  yearlyPriceFen: number;
  /** 每期（月）赠送积分。 */
  periodCredits: number;
}

/** 年付折扣：按 monthly × 12 打 85 折（立省 15%），金额保留到分。 */
export const YEARLY_DISCOUNT = 0.15;

/** 由月付价推算年付价，保证「立省 15%」口径与展示一致。 */
function yearlyPriceOf(monthlyFen: number): number {
  return Math.round(monthlyFen * 12 * (1 - YEARLY_DISCOUNT));
}

/** 套餐目录。运营调整价格 / 额度改这里即可，前端只渲染服务端下发值。 */
export const PLANS: readonly PlanDefinition[] = [
  { id: "free", priceFen: 0, yearlyPriceFen: 0, periodCredits: 0 },
  { id: "plus", priceFen: 3_900, yearlyPriceFen: yearlyPriceOf(3_900), periodCredits: 4_000 },
  { id: "pro", priceFen: 7_900, yearlyPriceFen: yearlyPriceOf(7_900), periodCredits: 10_000 },
  { id: "max", priceFen: 19_900, yearlyPriceFen: yearlyPriceOf(19_900), periodCredits: 30_000 },
] as const;

/** 加量包定义。 */
export interface TopupDefinition {
  id: string;
  priceFen: number;
  credits: number;
}

export const TOPUPS: readonly TopupDefinition[] = [
  { id: "topup-1k", priceFen: 1_000, credits: 1_000 },
  { id: "topup-3k", priceFen: 3_000, credits: 3_000 },
  { id: "topup-6k", priceFen: 5_000, credits: 6_000 },
  { id: "topup-12k", priceFen: 10_000, credits: 12_000 },
] as const;

export function findPlan(id: string): PlanDefinition | undefined {
  return PLANS.find((plan) => plan.id === id);
}

export function findTopup(id: string): TopupDefinition | undefined {
  return TOPUPS.find((topup) => topup.id === id);
}

/**
 * 把 token 数换算为积分：向上取整，2,000 tokens = 1 积分（基准）。
 * `multiplier` 为按模型的扣分系数（见 `MODEL_CREDIT_MULTIPLIER`），默认 1。
 */
export function tokensToCredits(tokens: number, multiplier = 1): number {
  if (tokens <= 0) return 0;
  return Math.ceil((tokens / TOKENS_PER_CREDIT) * multiplier);
}

function total(buckets: CreditBuckets): number {
  return buckets.plan + buckets.free + buckets.bonus;
}

function daysFromNow(days: number, base = Date.now()): string {
  return new Date(base + days * 24 * 60 * 60 * 1000).toISOString();
}

/** 由发放类型推断批次来源。 */
function sourceForType(type: LedgerType): CreditLotSource {
  switch (type) {
    case "plan_grant":
      return "plan_grant";
    case "topup":
      return "topup";
    case "invite":
      return "invite";
    default:
      return "signup";
  }
}

/** 批次到期排序键：无到期时间视为「永不过期」，排在最后。 */
function expiryRank(lot: CreditLot): number {
  return lot.expiresAt ? Date.parse(lot.expiresAt) : Number.POSITIVE_INFINITY;
}

/** 某分桶内「最近将到期」的时间（ISO）；桶内无带期批次时返回 undefined。 */
function earliestExpiry(lots: CreditLot[], bucket: CreditBucket): string | undefined {
  let best = Number.POSITIVE_INFINITY;
  for (const lot of lots) {
    if (lot.bucket !== bucket || lot.remaining <= 0 || !lot.expiresAt) continue;
    best = Math.min(best, Date.parse(lot.expiresAt));
  }
  return Number.isFinite(best) ? new Date(best).toISOString() : undefined;
}

/**
 * 按消耗顺序扣减批次：桶序 `plan → free → bonus`，桶内按到期时间升序
 * （先扣快过期的，无到期批次排最后）。纯函数，返回扣减后的新批次数组。
 */
function consumeLots(lots: CreditLot[], charged: number): CreditLot[] {
  const next = lots.map((lot) => ({ ...lot }));
  let remaining = charged;
  for (const bucket of CONSUME_ORDER) {
    if (remaining <= 0) break;
    const bucketLots = next
      .filter((lot) => lot.bucket === bucket && lot.remaining > 0)
      .sort((a, b) => expiryRank(a) - expiryRank(b));
    for (const lot of bucketLots) {
      if (remaining <= 0) break;
      const taken = Math.min(lot.remaining, remaining);
      lot.remaining -= taken;
      remaining -= taken;
    }
  }
  return next;
}

/** 把「各桶过期量」转换为待写入的 `expire` 流水（金额为负）。 */
function expireLedgers(
  expired: readonly { bucket: CreditBucket; amount: number }[],
): LedgerInput[] {
  return expired.map((item) => ({
    type: "expire",
    amount: -item.amount,
    bucket: item.bucket,
    description: `Expired · ${item.amount} credits`,
  }));
}

/** 积分账户与流水的读写服务。 */
export class CreditsService {
  constructor(private readonly db: Store) {}

  /**
   * 读取积分账户；不存在时幂等创建并发放注册赠送。
   *
   * 幂等靠 `insertIfAbsent`：并发首次访问只会成功写入一条，其余返回 null 后回读。
   */
  async ensureAccount(owner: string): Promise<CreditAccount> {
    const existing = await this.db.get<CreditAccount>(owner, CREDIT_ACCOUNT_KIND, SINGLETON_ID);
    if (existing) return this.backfillLots(owner, existing);
    const now = new Date().toISOString();
    const signupLot: CreditLot = {
      id: randomUUID(),
      bucket: "free",
      source: "signup",
      amount: SIGNUP_BONUS_CREDITS,
      remaining: SIGNUP_BONUS_CREDITS,
      grantedAt: now,
      expiresAt: daysFromNow(SIGNUP_BONUS_DAYS),
    };
    const account: CreditAccount = {
      id: SINGLETON_ID,
      user_id: owner,
      balance: SIGNUP_BONUS_CREDITS,
      buckets: { plan: 0, free: SIGNUP_BONUS_CREDITS, bonus: 0 },
      lots: [signupLot],
      planId: "free",
      freeExpiresAt: signupLot.expiresAt,
      rev: 1,
      updatedAt: now,
    };
    const created = await this.db.insertIfAbsent(owner, CREDIT_ACCOUNT_KIND, account);
    if (created) {
      await this.appendLedger(owner, {
        type: "signup",
        amount: SIGNUP_BONUS_CREDITS,
        bucket: "free",
        description: "Sign-up bonus",
      }).catch((error) => backgroundFailure("credits.ledger", error));
      return created;
    }
    // 并发下被别的请求先写入，回读即可。
    const raced = await this.db.get<CreditAccount>(owner, CREDIT_ACCOUNT_KIND, SINGLETON_ID);
    return raced ?? account;
  }

  /** 读取当前积分总览（余额、分桶、最近到期时间、更新时间）；读取前顺带清扫过期批次。 */
  async summary(owner: string): Promise<CreditAccount> {
    return this.sweep(owner);
  }

  /**
   * 是否还有可用积分调用内置模型（硬拦截的前置判断）。
   *
   * - 余额 > 0 即放行；余额 <= 0 判定为不足，上层据此拒绝本轮内置模型调用。
   * - 读取失败按「有」处理并记日志：积分是附加能力，宁可退回「照常扣成负余额」的旧行为，
   *   也绝不让积分读取失败成为对话的单点故障。
   */
  async hasAllowance(owner: string): Promise<boolean> {
    try {
      return (await this.summary(owner)).balance > 0;
    } catch (error) {
      backgroundFailure("credits.allowance", error);
      return true;
    }
  }

  /**
   * 补齐 `lots` 并从批次派生展示字段。
   *
   * - 存量账户（旧数据无 `lots`）按当前桶余额现场合成批次，免迁移脚本。
   * - `planExpiresAt` / `freeExpiresAt` / `bonusExpiresAt` 始终由批次实时派生，
   *   保证展示口径与真实批次一致（存量账户也能补上新增的 `bonusExpiresAt`）。
   */
  private normalize(account: CreditAccount): CreditAccount {
    const lots = account.lots ?? this.synthesizeLots(account);
    return {
      ...account,
      lots,
      planExpiresAt: earliestExpiry(lots, "plan"),
      freeExpiresAt: earliestExpiry(lots, "free"),
      bonusExpiresAt: earliestExpiry(lots, "bonus"),
    };
  }

  /**
   * 由桶余额合成批次（仅用于存量账户首读）。
   *
   * 免费桶沿用 `freeExpiresAt`、套餐桶沿用 `planExpiresAt`；加量包旧数据无到期信息，
   * 按「永不过期」处理（老数据少，就近最优，避免误伤）。
   */
  private synthesizeLots(account: CreditAccount): CreditLot[] {
    const now = new Date().toISOString();
    const lots: CreditLot[] = [];
    if (account.buckets.free > 0) {
      lots.push({
        id: randomUUID(),
        bucket: "free",
        source: "signup",
        amount: account.buckets.free,
        remaining: account.buckets.free,
        grantedAt: now,
        ...(account.freeExpiresAt ? { expiresAt: account.freeExpiresAt } : {}),
      });
    }
    if (account.buckets.plan > 0) {
      lots.push({
        id: randomUUID(),
        bucket: "plan",
        source: "plan_grant",
        amount: account.buckets.plan,
        remaining: account.buckets.plan,
        grantedAt: now,
        ...(account.planExpiresAt ? { expiresAt: account.planExpiresAt } : {}),
      });
    }
    if (account.buckets.bonus > 0) {
      lots.push({
        id: randomUUID(),
        bucket: "bonus",
        source: "topup",
        amount: account.buckets.bonus,
        remaining: account.buckets.bonus,
        grantedAt: now,
      });
    }
    return lots;
  }

  /**
   * 存量账户（旧数据无 `lots`）首读时补齐批次并落库。
   *
   * 旧版把「免费桶」当成一个整体、只记一个笼统的到期时间，导致注册礼与邀请奖被
   * 混成一条展示。这里按积分流水把免费桶还原为**逐来源批次**（注册礼 / 邀请奖各自
   * 带发放时间与到期时间），套餐 / 加量包桶仍按余额现场合成。
   *
   * 幂等且只做一次：补齐后立刻落库，后续读取直接命中 `lots`；并发下用 `rev` 乐观锁，
   * 输给同时进行的发放 / 消耗时不覆盖对方的写入。
   */
  private async backfillLots(owner: string, account: CreditAccount): Promise<CreditAccount> {
    if (account.lots) return account;
    const synthesized = this.synthesizeLots(account);
    const freeLots = await this.reconstructFreeLots(owner, account);
    const lots = freeLots
      ? [...freeLots, ...synthesized.filter((lot) => lot.bucket !== "free")]
      : synthesized;
    const next: CreditAccount = {
      ...account,
      lots,
      planExpiresAt: earliestExpiry(lots, "plan"),
      freeExpiresAt: earliestExpiry(lots, "free"),
      bonusExpiresAt: earliestExpiry(lots, "bonus"),
      rev: account.rev + 1,
      updatedAt: new Date().toISOString(),
    };
    const swapped = await this.db.compareAndSwap<CreditAccount>(
      owner,
      CREDIT_ACCOUNT_KIND,
      SINGLETON_ID,
      { rev: account.rev },
      {
        lots: next.lots ?? [],
        planExpiresAt: next.planExpiresAt ?? null,
        freeExpiresAt: next.freeExpiresAt ?? null,
        bonusExpiresAt: next.bonusExpiresAt ?? null,
        rev: next.rev,
        updatedAt: next.updatedAt,
      },
    );
    if (swapped) return swapped;
    const latest = await this.db.get<CreditAccount>(owner, CREDIT_ACCOUNT_KIND, SINGLETON_ID);
    return latest ? this.normalize(latest) : account;
  }

  /**
   * 由积分流水还原免费桶的批次（仅用于存量账户）。
   *
   * 免费桶的进项只有两类：注册礼（`signup`）与邀请奖（`invite`），出项只有「消耗」，
   * 故可按流水精确还原：
   * - 每条发放流水生成一个批次，到期时间按现行口径从**发放时间**起算
   *   （注册 90 天、邀请 180 天）；
   * - 「累计发放 − 当前免费桶余额」即已消耗量，按桶内扣减顺序（到期早的先扣，
   *   即注册礼先于邀请奖）从各批次里扣除剩余。
   *
   * 无相关流水时返回 undefined，调用方退回按余额合成。
   */
  private async reconstructFreeLots(
    owner: string,
    account: CreditAccount,
  ): Promise<CreditLot[] | undefined> {
    const ledger = await this.db.list<CreditLedgerEntry>(owner, CREDIT_LEDGER_KIND);
    const grants = ledger
      .filter((entry) => entry.type === "signup" || entry.type === "invite")
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    if (grants.length === 0) return undefined;
    const lots: CreditLot[] = grants.map((entry) => {
      const source: CreditLotSource = entry.type === "invite" ? "invite" : "signup";
      return {
        id: randomUUID(),
        bucket: "free",
        source,
        amount: entry.amount,
        remaining: entry.amount,
        grantedAt: entry.createdAt,
        expiresAt: new Date(
          Date.parse(entry.createdAt) + LOT_EXPIRY_DAYS[source] * 24 * 60 * 60 * 1000,
        ).toISOString(),
      };
    });
    const granted = lots.reduce((sum, lot) => sum + lot.amount, 0);
    // 余额多于流水累计（旧数据可能有未记账的补发）：补一条不过期的兜底批次，保证批次之和等于桶余额。
    if (account.buckets.free > granted) {
      const extra = account.buckets.free - granted;
      lots.push({
        id: randomUUID(),
        bucket: "free",
        source: "signup",
        amount: extra,
        remaining: extra,
        grantedAt: account.updatedAt,
        ...(account.freeExpiresAt ? { expiresAt: account.freeExpiresAt } : {}),
      });
    }
    let consumed = Math.max(0, granted - account.buckets.free);
    for (const lot of [...lots].sort((a, b) => expiryRank(a) - expiryRank(b))) {
      if (consumed <= 0) break;
      const taken = Math.min(lot.remaining, consumed);
      lot.remaining -= taken;
      consumed -= taken;
    }
    return lots.filter((lot) => lot.remaining > 0);
  }

  /**
   * 惰性清扫（纯函数）：把已过期批次的 `remaining` 清零、同步扣减桶余额，并回报各桶过期量。
   *
   * 不落库、不记流水；调用方（sweep / grant / consume）拿到结果后统一持久化。
   * `expired` 为空表示无需写入。
   */
  private computeSweep(account: CreditAccount): {
    account: CreditAccount;
    expired: { bucket: CreditBucket; amount: number }[];
  } {
    const normalized = this.normalize(account);
    const now = Date.now();
    const buckets = { ...normalized.buckets };
    const expiredTotals = new Map<CreditBucket, number>();
    const lots = (normalized.lots ?? []).map((lot) => {
      if (lot.remaining > 0 && lot.expiresAt && Date.parse(lot.expiresAt) <= now) {
        buckets[lot.bucket] -= lot.remaining;
        expiredTotals.set(lot.bucket, (expiredTotals.get(lot.bucket) ?? 0) + lot.remaining);
        return { ...lot, remaining: 0 };
      }
      return lot;
    });
    if (expiredTotals.size === 0) return { account: normalized, expired: [] };
    const next: CreditAccount = {
      ...normalized,
      buckets,
      lots,
      balance: total(buckets),
      planExpiresAt: earliestExpiry(lots, "plan"),
      freeExpiresAt: earliestExpiry(lots, "free"),
      bonusExpiresAt: earliestExpiry(lots, "bonus"),
      rev: normalized.rev + 1,
      updatedAt: new Date().toISOString(),
    };
    return {
      account: next,
      expired: Array.from(expiredTotals, ([bucket, amount]) => ({ bucket, amount })),
    };
  }

  /**
   * 清扫过期积分（幂等）。无过期批次时只做内存归一、不落库；有则落库并写 `expire` 流水。
   *
   * 项目没有调度器，故用「惰性清扫」：在读取总览与每次发放 / 消耗前顺带执行，效果等价于
   * 「到期即失效」，且并发下按最新状态重算，不会重复记账。
   */
  async sweep(owner: string): Promise<CreditAccount> {
    const account = await this.ensureAccount(owner);
    if (this.computeSweep(account).expired.length === 0) return this.normalize(account);
    return this.applyChange(owner, (current) => {
      const { account: next, expired } = this.computeSweep(current);
      return { account: next, ledgers: expireLedgers(expired) };
    });
  }

  /** 追加一条积分流水（追加式）。 */
  private async appendLedger(
    owner: string,
    entry: Omit<CreditLedgerEntry, "id" | "user_id" | "createdAt">,
  ): Promise<void> {
    const record: CreditLedgerEntry = {
      id: randomUUID(),
      user_id: owner,
      createdAt: new Date().toISOString(),
      ...entry,
    };
    await this.db.put(owner, CREDIT_LEDGER_KIND, record);
  }

  /**
   * 以乐观锁更新账户（先改余额、再记流水）。
   *
   * `apply` 必须是一个「纯增量」映射：拿到最新账户后重新应用，因此并发冲突时
   * 回读最新值再算一遍即可，不会丢更新。**待写流水也由 `apply` 一并返回**，
   * 这样在重算时（如过期清扫）能与最新余额保持一致，避免重复记账。
   * 账户是余额的事实来源，流水是审计；两者无法在一个事务里完成，故先落账户、
   * 再落流水，流水失败只记后台日志。
   */
  private async applyChange(
    owner: string,
    apply: (account: CreditAccount) => { account: CreditAccount; ledgers: LedgerInput[] },
  ): Promise<CreditAccount> {
    let account = await this.ensureAccount(owner);
    for (let attempt = 0; attempt < 5; attempt++) {
      const { account: next, ledgers } = apply(account);
      const swapped = await this.db.compareAndSwap<CreditAccount>(
        owner,
        CREDIT_ACCOUNT_KIND,
        SINGLETON_ID,
        { rev: account.rev },
        {
          balance: next.balance,
          buckets: next.buckets,
          lots: next.lots ?? [],
          planId: next.planId,
          planExpiresAt: next.planExpiresAt ?? null,
          freeExpiresAt: next.freeExpiresAt ?? null,
          bonusExpiresAt: next.bonusExpiresAt ?? null,
          rev: next.rev,
          updatedAt: next.updatedAt,
        },
      );
      if (swapped) {
        await this.writeLedgers(owner, ledgers);
        return swapped;
      }
      const latest = await this.db.get<CreditAccount>(owner, CREDIT_ACCOUNT_KIND, SINGLETON_ID);
      if (!latest) break;
      account = latest;
    }
    // 重试耗尽（极端并发）：以最新账户再算一次直接覆盖，保证最终一致。
    const { account: fallback, ledgers } = apply(account);
    await this.db.put(owner, CREDIT_ACCOUNT_KIND, fallback);
    await this.writeLedgers(owner, ledgers);
    return fallback;
  }

  /** 批量追加流水；失败只记后台日志，不阻断主流程。 */
  private async writeLedgers(owner: string, ledgers: readonly LedgerInput[]): Promise<void> {
    for (const ledger of ledgers) {
      await this.appendLedger(owner, ledger).catch((error) =>
        backgroundFailure("credits.ledger", error),
      );
    }
  }

  /**
   * 发放积分（注册赠送 / 套餐发放 / 加量包 / 邀请奖励）。`bucket` 指定进哪个分桶。
   *
   * - `source` 缺省由 `type` 推断；`expiresAt` 缺省按 `source` 的默认有效期计算
   *   （注册 90 天、邀请 180 天、套餐月付 30 天、加量包 1 年）。
   * - 每次发放追加一个独立批次，逐批到期；发放前先清扫，保证过期积分不会与新积分混算。
   */
  async grant(
    owner: string,
    params: {
      type: Extract<LedgerType, "plan_grant" | "topup" | "invite">;
      bucket: CreditBucket;
      amount: number;
      description: string;
      source?: CreditLotSource;
      expiresAt?: string;
      planId?: PlanId;
    },
  ): Promise<CreditAccount> {
    if (params.amount <= 0) return this.ensureAccount(owner);
    const source = params.source ?? sourceForType(params.type);
    const expiresAt = params.expiresAt ?? daysFromNow(LOT_EXPIRY_DAYS[source]);
    return this.applyChange(owner, (raw) => {
      const sweepResult = this.computeSweep(raw);
      const swept = sweepResult.account;
      const buckets = { ...swept.buckets };
      buckets[params.bucket] += params.amount;
      const now = new Date().toISOString();
      const lots: CreditLot[] = [
        ...(swept.lots ?? []),
        {
          id: randomUUID(),
          bucket: params.bucket,
          source,
          amount: params.amount,
          remaining: params.amount,
          grantedAt: now,
          expiresAt,
        },
      ];
      const account: CreditAccount = {
        ...swept,
        buckets,
        lots,
        balance: total(buckets),
        planId: params.planId ?? swept.planId,
        planExpiresAt: earliestExpiry(lots, "plan"),
        freeExpiresAt: earliestExpiry(lots, "free"),
        bonusExpiresAt: earliestExpiry(lots, "bonus"),
        rev: swept.rev + 1,
        updatedAt: now,
      };
      return {
        account,
        ledgers: [
          ...expireLedgers(sweepResult.expired),
          {
            type: params.type,
            amount: params.amount,
            bucket: params.bucket,
            description: params.description,
          },
        ],
      };
    });
  }

  /**
   * 消耗积分（内置模型一轮对话）。
   *
   * - token 数换算成积分（基准向上取整，再乘按模型的扣分系数）；为 0 时直接返回，不记流水。
   * - 依次从「套餐 → 免费 → 加量包」扣减；桶内先扣快过期的批次。余额不足时允许透支为负，如实记账。
   * - 消耗前先清扫过期批次。任何异常都不得打断对话，调用方负责兜底。
   */
  async consume(
    owner: string,
    params: { tokens: number; model?: string; threadId?: string },
  ): Promise<{ charged: number }> {
    const multiplier = creditMultiplierFor(params.model);
    const charged = tokensToCredits(params.tokens, multiplier);
    if (charged <= 0) return { charged: 0 };
    await this.applyChange(owner, (raw) => {
      const sweepResult = this.computeSweep(raw);
      const swept = sweepResult.account;
      const buckets = { ...swept.buckets };
      let remaining = charged;
      for (const bucket of CONSUME_ORDER) {
        if (remaining <= 0) break;
        const taken = Math.min(buckets[bucket], remaining);
        buckets[bucket] -= taken;
        remaining -= taken;
      }
      // 余额不足：透支记在套餐桶（可与「升级提示」联动），余额如实为负。
      if (remaining > 0) buckets.plan -= remaining;
      const lots = consumeLots(swept.lots ?? [], charged);
      const account: CreditAccount = {
        ...swept,
        buckets,
        lots,
        balance: total(buckets),
        planExpiresAt: earliestExpiry(lots, "plan"),
        freeExpiresAt: earliestExpiry(lots, "free"),
        bonusExpiresAt: earliestExpiry(lots, "bonus"),
        rev: swept.rev + 1,
        updatedAt: new Date().toISOString(),
      };
      return {
        account,
        ledgers: [
          ...expireLedgers(sweepResult.expired),
          {
            type: "consume",
            amount: -charged,
            bucket: "plan",
            tokens: params.tokens,
            ...(params.model ? { model: params.model } : {}),
            ...(params.threadId ? { threadId: params.threadId } : {}),
            description: params.model
              ? `Model usage · ${params.model}${multiplier !== 1 ? ` ×${multiplier}` : ""}`
              : "Model usage",
          },
        ],
      };
    });
    return { charged };
  }

  /** 读取积分流水，按时间倒序；`from`/`to` 为 ISO 时间（可选）。 */
  async listLedger(
    owner: string,
    range: { from?: string; to?: string } = {},
  ): Promise<CreditLedgerEntry[]> {
    const all = await this.db.list<CreditLedgerEntry>(owner, CREDIT_LEDGER_KIND);
    const from = range.from ? Date.parse(range.from) : Number.NEGATIVE_INFINITY;
    const to = range.to ? Date.parse(range.to) : Number.POSITIVE_INFINITY;
    return all
      .filter((entry) => {
        const at = Date.parse(entry.createdAt);
        return at >= from && at <= to;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }
}

/** 订阅与订单服务。 */
export class BillingService {
  constructor(private readonly db: Store) {}

  /** 读取当前订阅；不存在时返回隐含的 Free 订阅（不落库）。 */
  async getSubscription(owner: string): Promise<Subscription> {
    const existing = await this.db.get<Subscription>(owner, SUBSCRIPTION_KIND, SINGLETON_ID);
    if (existing) return existing;
    return {
      id: SINGLETON_ID,
      user_id: owner,
      planId: "free",
      status: "active",
      startedAt: new Date().toISOString(),
      autoRenew: false,
    };
  }

  /** 列出订单，按创建时间倒序。 */
  async listOrders(owner: string): Promise<Order[]> {
    const orders = await this.db.list<Order>(owner, ORDERS_KIND);
    return orders.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  /** 创建一笔待支付订单。 */
  async createOrder(
    owner: string,
    params: { itemId: string; channel: "alipay" | "wechat"; yearly?: boolean },
  ): Promise<Order> {
    const plan = findPlan(params.itemId);
    const topup = findTopup(params.itemId);
    if (!plan && !topup) throw new Error("billing.unknownItem");
    // 商户订单号同时用作记录主键：回调只拿得到订单号，用主键反查可做到 O(1) 且跨 owner 可见。
    const outTradeNo = `lw${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;
    const order: Order = {
      id: outTradeNo,
      user_id: owner,
      itemId: params.itemId,
      itemKind: plan ? "plan" : "topup",
      yearly: plan ? Boolean(params.yearly) : false,
      amountFen: plan
        ? params.yearly
          ? plan.yearlyPriceFen
          : plan.priceFen
        : (topup?.priceFen ?? 0),
      currency: "CNY",
      status: "pending",
      channel: params.channel,
      outTradeNo,
      createdAt: new Date().toISOString(),
    };
    await this.db.put(owner, ORDERS_KIND, order);
    return order;
  }

  /** 按商户订单号反查订单（支付回调使用，跨 owner）。 */
  async findOrderByTradeNo(outTradeNo: string): Promise<Order | undefined> {
    const found = await this.db.getByKindAndId<Order>(ORDERS_KIND, outTradeNo);
    return found?.value;
  }

  /**
   * 把订单标记为已支付，并发放对应权益（幂等：仅 `pending → paid` 生效一次）。
   *
   * 由支付回调调用；重复回调会因订单已是 `paid` 而直接返回，不会重复发放。
   */
  async markPaid(
    owner: string,
    order: Order,
    credits: CreditsService,
  ): Promise<{ changed: boolean }> {
    if (order.status !== "pending") return { changed: false };
    await this.db.put(owner, ORDERS_KIND, {
      ...order,
      status: "paid",
      paidAt: new Date().toISOString(),
    } satisfies Order);
    if (order.itemKind === "topup") {
      const topup = findTopup(order.itemId);
      if (topup) {
        await credits.grant(owner, {
          type: "topup",
          bucket: "bonus",
          amount: topup.credits,
          description: `Top-up +${topup.credits}`,
        });
      }
      return { changed: true };
    }
    const plan = findPlan(order.itemId);
    if (plan) {
      const periodEnd = daysFromNow(order.yearly ? PLAN_YEARLY_DAYS : PLAN_PERIOD_DAYS);
      await credits.grant(owner, {
        type: "plan_grant",
        bucket: "plan",
        amount: plan.periodCredits,
        planId: plan.id,
        source: "plan_grant",
        expiresAt: periodEnd,
        description: `Plan ${plan.id} · ${plan.periodCredits} credits`,
      });
      await this.db.put(owner, SUBSCRIPTION_KIND, {
        id: SINGLETON_ID,
        user_id: owner,
        planId: plan.id,
        status: "active",
        startedAt: new Date().toISOString(),
        currentPeriodEnd: periodEnd,
        autoRenew: false,
      } satisfies Subscription);
    }
    return { changed: true };
  }
}

const ledgerQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

const createOrderSchema = z.object({
  itemId: z.string().trim().min(1).max(64),
  channel: z.enum(["alipay", "wechat"]),
  yearly: z.boolean().optional(),
});

/** 积分 / 订阅 / 订单的路由（挂在 `/api/*` 鉴权中间件之后）。 */
export function creditsRoutes(
  app: Hono<{ Variables: { owner: string } }>,
  deps: {
    credits: CreditsService;
    billing: BillingService;
    /** 已装配的支付渠道；未配置的渠道创建订单时返回 503。 */
    providers: Map<"alipay" | "wechat", { createPayment(order: Order): Promise<PaymentTicket> }>;
  },
) {
  const availableChannels = [...deps.providers.keys()];

  app.get("/api/credits", async (c) => {
    const account = await deps.credits.summary(c.get("owner"));
    return c.json({ account });
  });

  app.get("/api/credits/ledger", async (c) => {
    const range = ledgerQuerySchema.parse({
      from: c.req.query("from") || undefined,
      to: c.req.query("to") || undefined,
    });
    const entries = await deps.credits.listLedger(c.get("owner"), range);
    return c.json({ entries });
  });

  app.get("/api/subscription", async (c) => {
    const owner = c.get("owner");
    const [subscription, orders] = await Promise.all([
      deps.billing.getSubscription(owner),
      deps.billing.listOrders(owner),
    ]);
    return c.json({
      subscription,
      plans: PLANS,
      topups: TOPUPS,
      orders,
      channels: availableChannels,
      /** 新用户注册赠送额度，供前端免费版卡片展示。 */
      signupCredits: SIGNUP_BONUS_CREDITS,
    });
  });

  app.get("/api/orders", async (c) => {
    return c.json({ orders: await deps.billing.listOrders(c.get("owner")) });
  });

  app.post("/api/orders", async (c) => {
    const input = createOrderSchema.parse(await c.req.json());
    const provider = deps.providers.get(input.channel);
    if (!provider) return c.json({ error: "billing.channelUnavailable" }, 503);
    const order = await deps.billing.createOrder(c.get("owner"), input);
    // 调起支付的凭据在服务端生成（含签名），前端只负责打开链接或渲染二维码。
    const payment = await provider.createPayment(order);
    return c.json({ order, payment }, 201);
  });
}
