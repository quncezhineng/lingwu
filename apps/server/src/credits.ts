/**
 * 积分与会员体系：积分账户、积分流水、套餐订阅、订单。
 *
 * 设计要点（详见 `docs/PRD-灵悟-会员与积分体系.md`）：
 * - 只计量「内置模型」的消耗（模型解析结果为 `source === "server"` 且用户未自配连接），
 *   自配模型不扣积分，保持既有体验。
 * - 换算口径固定为 `1 积分 = 1,000 tokens`，token 数由 `estimateTokens()` 估算
 *   （Provider 侧真实 usage 暂不可得，后续可平滑替换）。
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
import type { Store } from "./db.ts";
import { backgroundFailure } from "./log.ts";

/** Store 里使用的 kind。 */
export const CREDIT_ACCOUNT_KIND = "credit-account";
export const CREDIT_LEDGER_KIND = "credit-ledger";
export const SUBSCRIPTION_KIND = "subscription";
export const ORDERS_KIND = "orders";

/** 账户 / 订阅这类「一个用户仅一条」的记录，固定 id。 */
const SINGLETON_ID = "default";

/** 换算口径：1 积分 = 1,000 tokens。 */
export const TOKENS_PER_CREDIT = 1_000;

/** 新用户注册一次性赠送的免费积分。 */
export const SIGNUP_BONUS_CREDITS = 1_000;

/** 免费积分的有效期（天）。参考竞品展示口径，默认 5 年。 */
const FREE_BONUS_DAYS = 365 * 5;

/** 消耗积分时，先从哪个桶扣：套餐 → 免费 → 加量包。 */
const CONSUME_ORDER: readonly CreditBucket[] = ["plan", "free", "bonus"];

export type CreditBucket = "plan" | "free" | "bonus";
export type PlanId = "free" | "pro" | "max";
export type LedgerType = "signup" | "plan_grant" | "topup" | "invite" | "consume" | "expire";

/** 一个积分分桶的余额。 */
export interface CreditBuckets {
  plan: number;
  free: number;
  bonus: number;
}

/** 积分账户：一个用户仅一条（id 固定 `default`）。 */
export interface CreditAccount {
  id: string;
  user_id: string;
  /** 总余额 = 三个分桶之和。 */
  balance: number;
  buckets: CreditBuckets;
  /** 当前套餐。 */
  planId: PlanId;
  /** 套餐积分有效期（ISO）。 */
  planExpiresAt?: string;
  /** 免费积分有效期（ISO）。 */
  freeExpiresAt?: string;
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

/** 套餐目录。运营调整价格 / 额度改这里即可，前端只渲染服务端下发值。 */
export const PLANS: readonly PlanDefinition[] = [
  { id: "free", priceFen: 0, yearlyPriceFen: 0, periodCredits: 0 },
  { id: "pro", priceFen: 3_900, yearlyPriceFen: 39_000, periodCredits: 20_000 },
  { id: "max", priceFen: 9_900, yearlyPriceFen: 99_000, periodCredits: 60_000 },
] as const;

/** 加量包定义。 */
export interface TopupDefinition {
  id: string;
  priceFen: number;
  credits: number;
}

export const TOPUPS: readonly TopupDefinition[] = [
  { id: "topup-5k", priceFen: 1_000, credits: 5_000 },
  { id: "topup-28k", priceFen: 5_000, credits: 28_000 },
] as const;

export function findPlan(id: string): PlanDefinition | undefined {
  return PLANS.find((plan) => plan.id === id);
}

export function findTopup(id: string): TopupDefinition | undefined {
  return TOPUPS.find((topup) => topup.id === id);
}

/** 把 token 数换算为积分：向上取整，1,000 tokens = 1 积分。 */
export function tokensToCredits(tokens: number): number {
  if (tokens <= 0) return 0;
  return Math.ceil(tokens / TOKENS_PER_CREDIT);
}

function total(buckets: CreditBuckets): number {
  return buckets.plan + buckets.free + buckets.bonus;
}

function daysFromNow(days: number, base = Date.now()): string {
  return new Date(base + days * 24 * 60 * 60 * 1000).toISOString();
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
    if (existing) return existing;
    const now = new Date().toISOString();
    const account: CreditAccount = {
      id: SINGLETON_ID,
      user_id: owner,
      balance: SIGNUP_BONUS_CREDITS,
      buckets: { plan: 0, free: SIGNUP_BONUS_CREDITS, bonus: 0 },
      planId: "free",
      freeExpiresAt: daysFromNow(FREE_BONUS_DAYS),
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

  /** 读取当前积分总览（余额、分桶、有效期、更新时间）。 */
  async summary(owner: string): Promise<CreditAccount> {
    return this.ensureAccount(owner);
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
   * 回读最新值再算一遍即可，不会丢更新。账户是余额的事实来源，流水是审计；
   * 两者无法在一个事务里完成，故先落账户、再落流水，流水失败只记后台日志。
   */
  private async applyChange(
    owner: string,
    apply: (account: CreditAccount) => CreditAccount,
    ledger: Omit<CreditLedgerEntry, "id" | "user_id" | "createdAt">,
  ): Promise<CreditAccount> {
    let account = await this.ensureAccount(owner);
    for (let attempt = 0; attempt < 5; attempt++) {
      const next = apply(account);
      const swapped = await this.db.compareAndSwap<CreditAccount>(
        owner,
        CREDIT_ACCOUNT_KIND,
        SINGLETON_ID,
        { rev: account.rev },
        {
          balance: next.balance,
          buckets: next.buckets,
          planId: next.planId,
          planExpiresAt: next.planExpiresAt ?? null,
          freeExpiresAt: next.freeExpiresAt ?? null,
          rev: next.rev,
          updatedAt: next.updatedAt,
        },
      );
      if (swapped) {
        await this.appendLedger(owner, ledger).catch((error) =>
          backgroundFailure("credits.ledger", error),
        );
        return swapped;
      }
      const latest = await this.db.get<CreditAccount>(owner, CREDIT_ACCOUNT_KIND, SINGLETON_ID);
      if (!latest) break;
      account = latest;
    }
    // 重试耗尽（极端并发）：以最新账户再算一次直接覆盖，保证最终一致。
    const fallback = apply(account);
    await this.db.put(owner, CREDIT_ACCOUNT_KIND, fallback);
    await this.appendLedger(owner, ledger).catch((error) =>
      backgroundFailure("credits.ledger", error),
    );
    return fallback;
  }

  /** 发放积分（注册赠送 / 套餐发放 / 加量包 / 邀请奖励）。`bucket` 指定进哪个分桶。 */
  async grant(
    owner: string,
    params: {
      type: Extract<LedgerType, "plan_grant" | "topup" | "invite">;
      bucket: CreditBucket;
      amount: number;
      description: string;
      planId?: PlanId;
      planExpiresAt?: string;
    },
  ): Promise<CreditAccount> {
    if (params.amount <= 0) return this.ensureAccount(owner);
    return this.applyChange(
      owner,
      (account) => {
        const buckets = { ...account.buckets };
        buckets[params.bucket] += params.amount;
        return {
          ...account,
          buckets,
          balance: total(buckets),
          planId: params.planId ?? account.planId,
          ...(params.planExpiresAt ? { planExpiresAt: params.planExpiresAt } : {}),
          rev: account.rev + 1,
          updatedAt: new Date().toISOString(),
        };
      },
      {
        type: params.type,
        amount: params.amount,
        bucket: params.bucket,
        description: params.description,
      },
    );
  }

  /**
   * 消耗积分（内置模型一轮对话）。
   *
   * - token 数换算成积分（向上取整）；为 0 时直接返回，不记流水。
   * - 依次从「套餐 → 免费 → 加量包」扣减；余额不足时允许透支为负，如实记账。
   * - 任何异常都不得打断对话，调用方负责兜底。
   */
  async consume(
    owner: string,
    params: { tokens: number; model?: string; threadId?: string },
  ): Promise<{ charged: number }> {
    const charged = tokensToCredits(params.tokens);
    if (charged <= 0) return { charged: 0 };
    await this.applyChange(
      owner,
      (account) => {
        const buckets = { ...account.buckets };
        let remaining = charged;
        for (const bucket of CONSUME_ORDER) {
          if (remaining <= 0) break;
          const taken = Math.min(buckets[bucket], remaining);
          buckets[bucket] -= taken;
          remaining -= taken;
        }
        // 余额不足：透支记在套餐桶（可与「升级提示」联动），余额如实为负。
        if (remaining > 0) buckets.plan -= remaining;
        return {
          ...account,
          buckets,
          balance: total(buckets),
          rev: account.rev + 1,
          updatedAt: new Date().toISOString(),
        };
      },
      {
        type: "consume",
        amount: -charged,
        bucket: "plan",
        tokens: params.tokens,
        ...(params.model ? { model: params.model } : {}),
        ...(params.threadId ? { threadId: params.threadId } : {}),
        description: params.model ? `Model usage · ${params.model}` : "Model usage",
      },
    );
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
      const periodEnd = daysFromNow(30);
      await credits.grant(owner, {
        type: "plan_grant",
        bucket: "plan",
        amount: plan.periodCredits,
        planId: plan.id,
        planExpiresAt: periodEnd,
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
