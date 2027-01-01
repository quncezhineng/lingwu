/**
 * 设置页「订阅」分区的两个浮层：积分管理（Credits）与套餐订阅（Billing）。
 *
 * 会员体系的两条主线都收敛在这里：
 * - 积分：灵悟内置模型按 token 用量消耗积分（1 积分 = 2,000 tokens），
 *   新用户注册即赠 1,000 免费积分；自配模型密钥不扣分。
 * - 套餐：Free / Plus / Pro / Max 四档 + 加量包，付费后由支付回调发放积分。
 *
 * 所有目录（套餐、加量包、已开通渠道）与余额都由服务端下发，前端只负责渲染，
 * 运营调价时无需改动这里。两个浮层都遵循同一套 `busy / error / notice` 状态机
 * （与「通知连接」保持一致），进行中的操作直接忽略重复触发。
 */
import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import type { LingWuApi } from "./api";
import { Text } from "./app-text";
import type { TranslationKey } from "./i18n";
import { activeLocaleTag, type TranslationFn, useTranslation } from "./i18n";
import { tr, translate } from "./i18n/translate";
import {
  ChevronRight,
  CircleDollarSign,
  Crown,
  FileText,
  Inbox,
  RotateCw,
  ShieldCheck,
} from "./icons";
import { paginate } from "./market";
import { Button, Card, Chip, colors, Empty, ErrorNotice, radius, Sheet, s, semantic } from "./ui";
import { useWorkspace } from "./workspace";

/** —— 与服务端 `credits.ts` 对齐的前端视图 —— */

export type PlanId = "free" | "plus" | "pro" | "max";
export type CreditBucket = "plan" | "free" | "bonus";
export type OrderStatus = "pending" | "paid" | "failed" | "closed";
export type PaymentChannel = "alipay" | "wechat";

/** 积分批次来源，与服务端 `CreditLotSource` 对齐。 */
export type CreditLotSource = "signup" | "invite" | "plan_grant" | "topup";

/** 一批积分：同一来源、同一到期时间。`remaining` 为该批剩余可用额。 */
export type CreditLot = {
  id: string;
  bucket: CreditBucket;
  source: CreditLotSource;
  amount: number;
  remaining: number;
  grantedAt: string;
  expiresAt?: string;
};

/**
 * 批次来源 → 文案 key：复用流水里的类型标签（注册赠送 / 邀请奖励 / 套餐发放 / 加量包），
 * 让「余额明细」和「流水」用同一套措辞。
 */
const LOT_SOURCE_LABELS: Record<CreditLotSource, TranslationKey> = {
  signup: "subscription.ledgerSignup",
  invite: "subscription.ledgerInvite",
  plan_grant: "subscription.ledgerPlanGrant",
  topup: "subscription.ledgerTopup",
};

/** 积分账户：一个用户仅一条。 */
export type CreditAccount = {
  id: string;
  user_id: string;
  balance: number;
  buckets: { plan: number; free: number; bonus: number };
  planId: PlanId;
  planExpiresAt?: string;
  freeExpiresAt?: string;
  bonusExpiresAt?: string;
  /** 各来源批次（含剩余与到期），用于在积分页展示每批明细。 */
  lots?: CreditLot[];
  rev: number;
  updatedAt: string;
};

/** 一条积分流水；`amount` 为负表示消耗。 */
export type CreditLedgerEntry = {
  id: string;
  type: "signup" | "plan_grant" | "topup" | "invite" | "consume" | "expire";
  amount: number;
  bucket: CreditBucket;
  tokens?: number;
  model?: string;
  description: string;
  createdAt: string;
};

/** 套餐定义（价格单位：分）。 */
export type PlanDefinition = {
  id: PlanId;
  priceFen: number;
  yearlyPriceFen: number;
  periodCredits: number;
};

/** 加量包定义（价格单位：分）。 */
export type TopupDefinition = { id: string; priceFen: number; credits: number };

/** 当前订阅。 */
export type Subscription = {
  id: string;
  planId: PlanId;
  status: "active" | "canceled";
  startedAt: string;
  currentPeriodEnd?: string;
  autoRenew: boolean;
};

/** 一笔订单。 */
export type Order = {
  id: string;
  itemId: string;
  itemKind: "plan" | "topup";
  yearly?: boolean;
  amountFen: number;
  status: OrderStatus;
  channel: PaymentChannel;
  outTradeNo: string;
  paidAt?: string;
  createdAt: string;
};

/** 调起支付的凭据：`url` 直接打开，`qrcode` 展示内容供扫码。 */
export type PaymentTicket = { channel: PaymentChannel; mode: "url" | "qrcode"; value: string };

type SubscriptionResponse = {
  subscription: Subscription;
  plans: PlanDefinition[];
  topups: TopupDefinition[];
  orders: Order[];
  channels: PaymentChannel[];
  /** 新用户注册赠送额度，用于免费版卡片文案。 */
  signupCredits: number;
};

/** 流水条目的时间范围：今天 / 近 7 天 / 近 30 天。 */
type LedgerRange = "today" | "7d" | "30d";

const LEDGER_RANGES: readonly { id: LedgerRange; labelKey: TranslationKey; days: number }[] = [
  { id: "today", labelKey: "subscription.rangeToday", days: 1 },
  { id: "7d", labelKey: "subscription.range7", days: 7 },
  { id: "30d", labelKey: "subscription.range30", days: 30 },
];

/**
 * 消耗明细分页条数：明细单行很短，一页 10 条刚好铺满浮层一屏；
 * 更长的区间（如 30 天）通过页码标签切换查看，避免一次性渲染几十行。
 */
const LEDGER_PAGE_SIZE = 10;

/** 套餐名（Free / Plus / Pro / Max）的文案 key。 */
export function planLabelKey(planId: PlanId): TranslationKey {
  if (planId === "plus") return "subscription.planPlus";
  if (planId === "pro") return "subscription.planPro";
  if (planId === "max") return "subscription.planMax";
  return "subscription.planFree";
}

/** 积分格式化：两位小数 + 千分位（与竞品「1,000.00」口径一致）。 */
export function formatCredits(value: number): string {
  return value.toLocaleString(activeLocaleTag(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** 金额（分）转「¥xx.xx」。 */
function formatMoney(fen: number): string {
  return `¥${(fen / 100).toFixed(2)}`;
}

/** 仅取日期（本地时区，YYYY/MM/DD）。 */
function formatDate(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(activeLocaleTag(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/** 完整日期时间（到秒）。 */
function formatDateTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(activeLocaleTag(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** 时间范围的起止 ISO。`from` 落在 days 天前的本地零点，`to` 取当前时刻。 */
function rangeBounds(range: LedgerRange): { from: string; to: string } {
  const days = LEDGER_RANGES.find((item) => item.id === range)?.days ?? 30;
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (days - 1));
  return { from: start.toISOString(), to: now.toISOString() };
}

/** 把无法识别的服务端错误码翻成用户能读懂的文案。 */
function friendlyError(t: (key: TranslationKey) => string, failure: unknown): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  if (message.includes("channelUnavailable")) return t("subscription.channelUnavailable");
  return message;
}

/** 设置页需要的一行摘要（余额 + 当前套餐）。 */
export type CreditSummary = { balance: number; planId: PlanId };

/**
 * 读取积分摘要供设置页入口行展示。
 *
 * `GET /api/credits` 同时返回余额与当前套餐，故一次请求即可填满两行，
 * 失败时静默降级（入口行退回静态说明文案，不阻塞设置页）。
 */
export function useCreditSummary(api: LingWuApi): CreditSummary | undefined {
  const [summary, setSummary] = useState<CreditSummary>();
  useEffect(() => {
    let alive = true;
    api
      .request<{ account: CreditAccount }>("/api/credits")
      .then((payload) => {
        if (alive) setSummary({ balance: payload.account.balance, planId: payload.account.planId });
      })
      .catch(() => {
        // 摘要只影响入口行文案，失败就不显示，避免在设置页弹出无意义的错误。
      });
    return () => {
      alive = false;
    };
  }, [api]);
  return summary;
}

/** —— 积分管理 —— */

export function CreditsSheet() {
  const { t } = useTranslation();
  const { api, close, open } = useWorkspace();
  const [account, setAccount] = useState<CreditAccount>();
  const [entries, setEntries] = useState<CreditLedgerEntry[]>([]);
  const [range, setRange] = useState<LedgerRange>("30d");
  /** 消耗明细当前页码（从 1 开始）；切换时间范围后回到第 1 页。 */
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  /** 当前打开明细的分桶；undefined 表示未打开任一积分明细浮层。 */
  const [bucketDetail, setBucketDetail] = useState<CreditBucket>();

  const refresh = useCallback(
    async (next: LedgerRange) => {
      try {
        const bounds = rangeBounds(next);
        const [credits, ledger] = await Promise.all([
          api.request<{ account: CreditAccount }>("/api/credits"),
          api.request<{ entries: CreditLedgerEntry[] }>(
            `/api/credits/ledger?from=${encodeURIComponent(bounds.from)}&to=${encodeURIComponent(bounds.to)}`,
          ),
        ]);
        setAccount(credits.account);
        setEntries(ledger.entries);
        setError("");
      } catch (failure) {
        setError(friendlyError(t, failure));
      }
    },
    [api, t],
  );

  useEffect(() => {
    void refresh(range);
  }, [refresh, range]);

  // 切换时间范围后明细整批替换，回到第 1 页，避免停留在上一范围的页码上。
  useEffect(() => {
    setPage(1);
  }, [range]);

  // 明细分页：按每页条数切片，页码越界时由 paginate 收敛到有效范围。
  const { pageItems, page: currentPage, totalPages } = paginate(entries, page, LEDGER_PAGE_SIZE);

  const buckets: { id: CreditBucket; labelKey: TranslationKey }[] = [
    { id: "plan", labelKey: "subscription.bucketPlan" },
    { id: "free", labelKey: "subscription.bucketFree" },
    { id: "bonus", labelKey: "subscription.bucketBonus" },
  ];

  // 详情浮层用的数据：命中分桶 + 该桶内仍有剩余的各批积分（按发放时间倒序，最新发放在最前）。
  const detailBucket = buckets.find((item) => item.id === bucketDetail);
  const detailLots = (account?.lots ?? [])
    .filter((lot) => lot.bucket === bucketDetail && lot.remaining > 0)
    .sort((a, b) => b.grantedAt.localeCompare(a.grantedAt));

  return (
    <>
      <Sheet
        title={t("subscription.creditsTitle")}
        subtitle={t("subscription.creditsSubtitle")}
        onClose={close}
      >
        <View style={{ gap: 16 }}>
          <ErrorNotice error={error} />

          {/* 余额主卡：大号数字 + 充值 + 更新时间 */}
          <Card style={{ gap: 10 }}>
            <View style={[s.between, { gap: 12, alignItems: "flex-start" }]}>
              <View style={{ gap: 4 }}>
                <Text style={s.label}>{t("subscription.balanceLabel")}</Text>
                <View style={[s.row, { gap: 8 }]}>
                  <CircleDollarSign size={20} color={colors.link} />
                  <Text
                    style={[s.metric, { fontSize: 26, fontWeight: "600", color: colors.heading }]}
                  >
                    {account ? formatCredits(account.balance) : "—"}
                  </Text>
                </View>
              </View>
              <Button variant="default" onPress={() => open({ type: "subscription" })}>
                {t("subscription.topupAction")}
              </Button>
            </View>
            {!!account?.updatedAt && (
              <Text style={s.small}>
                {t("subscription.updatedAt", { time: formatDateTime(account.updatedAt) })}
              </Text>
            )}
          </Card>

          {/* 三个积分分桶：套餐 / 免费 / 加量包；每桶下列出各来源批次明细 */}
          <Card style={{ gap: 14 }}>
            {buckets.map((bucket) => {
              const amount = account?.buckets[bucket.id] ?? 0;
              const lots = (account?.lots ?? []).filter(
                (lot) => lot.bucket === bucket.id && lot.remaining > 0,
              );
              return (
                <Pressable
                  key={bucket.id}
                  accessibilityRole="button"
                  onPress={() => setBucketDetail(bucket.id)}
                  style={{ gap: 4 }}
                >
                  <View style={[s.between, { gap: 12 }]}>
                    <Text style={[s.text, { fontWeight: "500" }]}>{t(bucket.labelKey)}</Text>
                    <View style={[s.row, { gap: 4 }]}>
                      <Text style={[s.metric, s.text, { fontSize: 16, fontWeight: "600" }]}>
                        {formatCredits(amount)}
                      </Text>
                      <ChevronRight size={14} color={colors.muted} />
                    </View>
                  </View>
                  {amount <= 0 ? (
                    <Text style={s.small}>{t("subscription.noCredits")}</Text>
                  ) : (
                    // 副标题只展示该分桶的来源构成（来源 + 笔数），逐批明细点进详情浮层再看。
                    <Text style={s.small}>{bucketSourceBreakdown(lots, t)}</Text>
                  )}
                </Pressable>
              );
            })}
          </Card>

          <Text style={s.small}>{t("subscription.creditsNote")}</Text>

          {/* 时间筛选 + 当前区间 */}
          <View style={[s.between, { gap: 12, flexWrap: "wrap" }]}>
            <View style={[s.row, { gap: 16 }]}>
              {LEDGER_RANGES.map((item) => {
                const active = item.id === range;
                return (
                  <Text
                    key={item.id}
                    accessibilityRole="button"
                    onPress={() => setRange(item.id)}
                    style={[
                      s.text,
                      {
                        fontSize: 13,
                        color: active ? colors.text : colors.muted,
                        fontWeight: active ? "600" : "400",
                      },
                    ]}
                  >
                    {t(item.labelKey)}
                  </Text>
                );
              })}
            </View>
            {(() => {
              const bounds = rangeBounds(range);
              return (
                <Text style={s.small}>
                  {t("subscription.showingRange", {
                    from: formatDate(bounds.from),
                    to: formatDate(bounds.to),
                  })}
                </Text>
              );
            })()}
          </View>

          {/* 明细表 */}
          <View
            style={{
              borderWidth: 1,
              borderColor: semantic.border,
              borderRadius: 10,
              overflow: "hidden",
            }}
          >
            <View
              style={[
                s.row,
                {
                  gap: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  backgroundColor: semantic.muted,
                },
              ]}
            >
              <Text style={[s.small, { flex: 7 }]}>{t("subscription.ledgerDetail")}</Text>
              <Text style={[s.small, { flex: 2, textAlign: "center", paddingRight: 32 }]}>
                {t("subscription.ledgerType")}
              </Text>
              <Text style={[s.small, { flex: 2, textAlign: "center" }]}>
                {t("subscription.ledgerDate")}
              </Text>
              <Text style={[s.small, { flex: 2, textAlign: "right" }]}>
                {t("subscription.ledgerAmount")}
              </Text>
            </View>
            {entries.length === 0 ? (
              <Empty
                icon={FileText}
                title={t("subscription.ledgerEmptyTitle")}
                detail={t("subscription.ledgerEmptyDetail")}
              />
            ) : (
              pageItems.map((entry) => (
                <View
                  key={entry.id}
                  style={[
                    s.row,
                    {
                      gap: 8,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      borderTopWidth: 1,
                      borderTopColor: semantic.border,
                    },
                  ]}
                >
                  <Text style={[s.text, { flex: 7 }]} numberOfLines={1}>
                    {ledgerDescription(entry)}
                  </Text>
                  <View style={{ flex: 2, alignItems: "center", paddingRight: 32 }}>
                    <Chip variant="outline" style={{ alignSelf: "center" }}>
                      {t(ledgerTypeKey(entry.type))}
                    </Chip>
                  </View>
                  <Text style={[s.small, { flex: 2, textAlign: "center" }]}>
                    {formatDate(entry.createdAt)}
                  </Text>
                  <Text
                    style={[
                      s.metric,
                      s.text,
                      {
                        flex: 2,
                        textAlign: "right",
                        color: entry.amount < 0 ? colors.danger : colors.success,
                      },
                    ]}
                  >
                    {`${entry.amount > 0 ? "+" : ""}${formatCredits(entry.amount)}`}
                  </Text>
                </View>
              ))
            )}
            {/* 分页标签：每页只渲染 LEDGER_PAGE_SIZE 条，切换页码查看其余明细 */}
            {totalPages > 1 && (
              <View
                style={[
                  s.row,
                  {
                    justifyContent: "center",
                    flexWrap: "wrap",
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderTopWidth: 1,
                    borderTopColor: semantic.border,
                  },
                ]}
              >
                {ledgerPageTabs(currentPage, totalPages).map((item, index) =>
                  item === "gap" ? (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 省略号位置随页码移动，无稳定业务 id
                    <Text key={`gap-${index}`} style={[s.small, { paddingHorizontal: 2 }]}>
                      …
                    </Text>
                  ) : (
                    <Pressable
                      key={item}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: item === currentPage }}
                      accessibilityLabel={t("subscription.ledgerPageLabel", { page: item })}
                      onPress={() => setPage(item)}
                      style={({ pressed }) => ({
                        minWidth: 32,
                        height: 32,
                        paddingHorizontal: 8,
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: radius.full,
                        borderWidth: 1,
                        borderColor: item === currentPage ? colors.primary : colors.line,
                        backgroundColor: item === currentPage ? colors.sky : colors.paper,
                        opacity: pressed ? 0.75 : 1,
                      })}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: item === currentPage ? "600" : "500",
                          color: item === currentPage ? colors.primaryStrong : colors.text,
                        }}
                      >
                        {item}
                      </Text>
                    </Pressable>
                  ),
                )}
              </View>
            )}
          </View>
        </View>
      </Sheet>

      {/* 分桶明细浮层：点击某个分桶行后打开，逐批列出该桶内每批积分的剩余数量与到期时间 */}
      {detailBucket && (
        <Sheet
          title={t(detailBucket.labelKey)}
          subtitle={t("subscription.bucketDetailAvailable", {
            count: formatCredits(account?.buckets[detailBucket.id] ?? 0),
          })}
          onClose={() => setBucketDetail(undefined)}
          small
        >
          {detailLots.length === 0 ? (
            <Text style={s.small}>{t("subscription.bucketDetailEmpty")}</Text>
          ) : (
            <Card style={{ gap: 14 }}>
              {detailLots.map((lot) => (
                <View key={lot.id} style={{ gap: 2 }}>
                  <View style={[s.between, { gap: 12 }]}>
                    <Text style={[s.text, { fontWeight: "500" }]}>
                      {t(LOT_SOURCE_LABELS[lot.source])}
                    </Text>
                    <Text style={[s.metric, s.text, { fontSize: 14, fontWeight: "600" }]}>
                      {formatCredits(lot.remaining)}
                    </Text>
                  </View>
                  <Text style={s.small}>
                    {t("subscription.lotGrantedOn", { date: formatDate(lot.grantedAt) })}
                    {lot.expiresAt
                      ? ` · ${t("subscription.expiresOn", { date: formatDate(lot.expiresAt) })}`
                      : ` · ${t("subscription.lotNoExpiry")}`}
                  </Text>
                </View>
              ))}
            </Card>
          )}
        </Sheet>
      )}
    </>
  );
}

/** 来源展示顺序：与 `LOT_SOURCE_LABELS` 的声明顺序一致（注册 → 邀请 → 套餐 → 加量包）。 */
const LOT_SOURCE_ORDER: readonly CreditLotSource[] = ["signup", "invite", "plan_grant", "topup"];

/**
 * 分桶行的一行副标题：只给出该分桶内积分的**来源构成**（如「注册赠送 1 笔 · 邀请奖励 2 笔」）。
 *
 * 逐批的数量、获得与到期时间都在「点击分桶打开的详情浮层」里看，这里只做来源归类，
 * 避免三个分桶在卡片里堆叠出十几行。按固定来源顺序输出，保证同一分桶每次渲染顺序稳定。
 */
function bucketSourceBreakdown(lots: CreditLot[], t: TranslationFn): string {
  const counts = new Map<CreditLotSource, number>();
  for (const lot of lots) counts.set(lot.source, (counts.get(lot.source) ?? 0) + 1);
  return LOT_SOURCE_ORDER.filter((source) => counts.has(source))
    .map((source) => {
      const count = counts.get(source) ?? 0;
      const amount =
        count === 1 ? t("subscription.lotCountOne") : t("subscription.lotCount", { count });
      return `${t(LOT_SOURCE_LABELS[source])} ${amount}`;
    })
    .join(" · ");
}

/** 流水类型 → 文案 key。 */
function ledgerTypeKey(type: CreditLedgerEntry["type"]): TranslationKey {
  if (type === "signup") return "subscription.ledgerSignup";
  if (type === "plan_grant") return "subscription.ledgerPlanGrant";
  if (type === "topup") return "subscription.ledgerTopup";
  if (type === "invite") return "subscription.ledgerInvite";
  if (type === "expire") return "subscription.ledgerExpire";
  return "subscription.ledgerConsume";
}

/**
 * 明细列描述：跟随界面语言，只显示中文或只显示英文。
 *
 * 服务端写入的 `description` 固定为英文（如 `Sign-up bonus`、`Model usage · deepseek-flash`），
 * 不随界面语言切换。这里把开头的英文类型标签替换为当前语言标签，保留其后的细节
 * （模型名、倍数、数量等）：英文界面下替换结果与原描述一致，中文界面下即为中文。
 * 无法识别前缀时（如套餐发放的 `Plan pro · …`）原样返回，保证永远有内容可渲染。
 */
function ledgerDescription(entry: CreditLedgerEntry): string {
  const label = tr(ledgerTypeKey(entry.type));
  const enLabel = translate("en", ledgerTypeKey(entry.type));
  const description = entry.description?.trim();
  if (!description || description === enLabel) return label;
  if (description.startsWith(`${enLabel} · `)) {
    return `${label} · ${description.slice(enLabel.length + 3)}`;
  }
  return description;
}

/**
 * 明细分页标签要显示的页码：始终保留首页、末页，当前页左右各展开 1 页，
 * 中间被跳过的页用 `"gap"` 占位（渲染成省略号），避免页数很多时标签铺满整行。
 * 例如当前第 5 页共 12 页时返回 `[1, "gap", 4, 5, 6, "gap", 12]`。
 */
function ledgerPageTabs(page: number, totalPages: number): (number | "gap")[] {
  const shown = new Set<number>([1, totalPages]);
  for (let candidate = page - 1; candidate <= page + 1; candidate += 1) {
    if (candidate >= 1 && candidate <= totalPages) shown.add(candidate);
  }
  const sorted = [...shown].sort((a, b) => a - b);
  const result: (number | "gap")[] = [];
  let previous = 0;
  for (const item of sorted) {
    if (previous > 0 && item - previous > 1) result.push("gap");
    result.push(item);
    previous = item;
  }
  return result;
}

/** —— 套餐订阅 —— */

type PendingItem = { itemId: string; itemKind: "plan" | "topup"; yearly: boolean };

export function SubscriptionSheet() {
  const { t } = useTranslation();
  const { api, close, notify } = useWorkspace();
  const [data, setData] = useState<SubscriptionResponse>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [showPlans, setShowPlans] = useState(false);
  const [cycle, setCycle] = useState<"monthly" | "yearly">("monthly");
  const [pending, setPending] = useState<PendingItem>();
  const [ticket, setTicket] = useState<PaymentTicket>();

  const refresh = useCallback(async () => {
    try {
      const payload = await api.request<SubscriptionResponse>("/api/subscription");
      setData(payload);
      setError("");
    } catch (failure) {
      setError(friendlyError(t, failure));
    }
  }, [api, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** 统一包一层：置忙、清提示、执行、刷新、收错误。 */
  const run = async (kind: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (failure) {
      setError(friendlyError(t, failure));
    } finally {
      setBusy("");
    }
  };

  const subscription = data?.subscription;
  // 全量档位（含免费版），顺序由服务端 PLANS 决定；免费版只展示、不可下单。
  const plans = data?.plans ?? [];
  const signupCredits = data?.signupCredits ?? 0;
  const channels = data?.channels ?? [];
  const canPay = channels.length > 0;

  /** 创建订单并拿到支付凭据；`url` 模式直接打开外部支付页。 */
  const startPayment = (channel: PaymentChannel) =>
    run("pay", async () => {
      if (!pending) return;
      const result = await api.request<{ order: Order; payment: PaymentTicket }>(
        "/api/orders",
        { itemId: pending.itemId, channel, yearly: pending.yearly },
        "POST",
      );
      setTicket(result.payment);
      setNotice(t("subscription.orderCreated"));
      notify(t("subscription.orderCreated"));
      await refresh();
      if (result.payment.mode === "url") void Linking.openURL(result.payment.value);
    });

  /** 打开二维码支付链接：移动端没有二维码库，直接走系统打开（微信/支付宝 App 可接管）。 */
  const openTicket = () => {
    if (ticket) void Linking.openURL(ticket.value);
  };

  const header = (
    <View style={{ gap: 8 }}>
      <ErrorNotice error={error} />
      {!!notice && <Text style={s.small}>{notice}</Text>}
    </View>
  );

  // 支付步骤：聚焦「选择的项目 + 支付方式 + 结果」，避免与套餐列表互相干扰。
  if (pending) {
    const plan = data?.plans.find((item) => item.id === pending.itemId);
    const topup = data?.topups.find((item) => item.id === pending.itemId);
    const amountFen = plan
      ? pending.yearly
        ? plan.yearlyPriceFen
        : plan.priceFen
      : (topup?.priceFen ?? 0);
    return (
      <Sheet
        title={t("subscription.choosePlan")}
        subtitle={t("subscription.subtitle")}
        onClose={close}
      >
        <View style={{ gap: 16 }}>
          {header}
          <Card style={{ gap: 8 }}>
            <Text style={[s.text, { fontWeight: "500" }]}>
              {plan
                ? t("subscription.orderPlan", {
                    plan: t(planLabelKey(plan.id)),
                    cycle: t(
                      pending.yearly ? "subscription.cycleYearly" : "subscription.cycleMonthly",
                    ),
                  })
                : t("subscription.orderTopup", { count: formatCredits(topup?.credits ?? 0) })}
            </Text>
            <Text style={[s.metric, { fontSize: 22, fontWeight: "600", color: colors.heading }]}>
              {formatMoney(amountFen)}
            </Text>
          </Card>

          <View style={{ gap: 10 }}>
            <Text style={s.label}>{t("subscription.payWith")}</Text>
            {!canPay ? (
              <Text style={s.small}>{t("subscription.channelUnavailable")}</Text>
            ) : (
              <View style={{ flexDirection: "row", gap: 10 }}>
                {channels.map((channel) => (
                  <Button
                    key={channel}
                    style={{ flex: 1 }}
                    disabled={busy !== ""}
                    busy={busy === "pay"}
                    onPress={() => void startPayment(channel)}
                  >
                    {channel === "alipay"
                      ? t("subscription.payAlipay")
                      : t("subscription.payWechat")}
                    {` · ${t("subscription.payNow")}`}
                  </Button>
                ))}
              </View>
            )}
          </View>

          {ticket && (
            <Card style={{ gap: 10 }}>
              <Text style={s.small}>{t("subscription.scanToPay")}</Text>
              <Button variant="outline" onPress={openTicket}>
                {t("subscription.openPayLink")}
              </Button>
              <View style={[s.row, { gap: 6 }]}>
                <ShieldCheck size={14} color={colors.muted} />
                <Text style={[s.small, { flex: 1 }]} numberOfLines={2}>
                  {ticket.value}
                </Text>
              </View>
            </Card>
          )}

          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button
              variant="outline"
              style={{ flex: 1 }}
              disabled={busy !== ""}
              onPress={() => {
                setPending(undefined);
                setTicket(undefined);
                setNotice("");
              }}
            >
              {t("common.back")}
            </Button>
            <Button
              variant="outline"
              style={{ flex: 1 }}
              icon={RotateCw}
              busy={busy === "refresh"}
              onPress={() => void run("refresh", refresh)}
            >
              {t("subscription.refresh")}
            </Button>
          </View>
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet title={t("subscription.title")} subtitle={t("subscription.subtitle")} onClose={close}>
      <View style={{ gap: 16 }}>
        {header}

        {/* 当前套餐卡 */}
        <Card style={{ gap: 4 }}>
          <View style={[s.between, { gap: 12, alignItems: "flex-start" }]}>
            <View style={{ gap: 4, flexShrink: 1 }}>
              <Text style={[s.text, { fontWeight: "600", fontSize: 16 }]}>
                {t("subscription.currentPlan", {
                  plan: t(planLabelKey(subscription?.planId ?? "free")),
                })}
              </Text>
              <Text style={s.small}>
                {!subscription || subscription.planId === "free"
                  ? t("subscription.currentPlanFree")
                  : subscription.currentPeriodEnd
                    ? t("subscription.planRenewsOn", {
                        date: formatDate(subscription.currentPeriodEnd),
                      })
                    : t("subscription.currentPlanActive")}
              </Text>
            </View>
            <Button
              variant={showPlans ? "outline" : "default"}
              onPress={() => setShowPlans((next) => !next)}
            >
              {showPlans ? t("subscription.hidePlans") : t("subscription.upgrade")}
            </Button>
          </View>
        </Card>

        {/* 套餐选择：月付 / 年付 + 各档套餐 */}
        {showPlans && (
          <View style={{ gap: 12 }}>
            <View style={[s.row, { gap: 10 }]}>
              {(["monthly", "yearly"] as const).map((item) => (
                <Button
                  key={item}
                  variant={item === cycle ? "default" : "outline"}
                  size="sm"
                  onPress={() => setCycle(item)}
                >
                  {t(item === "monthly" ? "subscription.monthly" : "subscription.yearly")}
                </Button>
              ))}
            </View>
            <Text style={s.small}>{t("subscription.yearlyHint")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {plans.map((plan) => {
                const yearly = cycle === "yearly";
                const isFree = plan.priceFen === 0;
                const priceFen = yearly ? plan.yearlyPriceFen : plan.priceFen;
                const current = plan.id === subscription?.planId;
                return (
                  <Card key={plan.id} style={{ flexBasis: "48%", flexGrow: 0, gap: 8 }}>
                    <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
                      <Crown size={16} color={colors.link} />
                      <Text style={[s.text, { fontWeight: "600" }]}>
                        {t(planLabelKey(plan.id))}
                      </Text>
                      {current && <Chip variant="secondary">{t("subscription.currentBadge")}</Chip>}
                    </View>
                    <Text style={s.small}>
                      {isFree
                        ? t("subscription.planFreeCredits", {
                            count: formatCredits(signupCredits),
                          })
                        : t("subscription.planCredits", {
                            count: formatCredits(plan.periodCredits),
                          })}
                    </Text>
                    <View style={[s.row, { gap: 6, alignItems: "baseline" }]}>
                      <Text style={[s.metric, s.text, { fontWeight: "600" }]}>
                        {isFree ? t("subscription.freePrice") : formatMoney(priceFen)}
                      </Text>
                      {!isFree && (
                        <Text style={s.small}>
                          {t(yearly ? "subscription.perYear" : "subscription.perMonth")}
                        </Text>
                      )}
                    </View>
                    {isFree ? (
                      // 免费版无需下单：当前套餐显示「当前套餐」，否则显示档位名（禁用）。
                      <Button disabled onPress={() => {}}>
                        {t(current ? "subscription.currentBadge" : "subscription.planFree")}
                      </Button>
                    ) : (
                      <Button
                        disabled={busy !== ""}
                        onPress={() => {
                          setPending({ itemId: plan.id, itemKind: "plan", yearly });
                          setTicket(undefined);
                          setNotice("");
                        }}
                      >
                        {t("subscription.upgrade")}
                      </Button>
                    )}
                  </Card>
                );
              })}
            </View>
          </View>
        )}

        {/* 加量包：仅在套餐订阅主页面展示，进入「升级」流程（展开套餐选择）时隐藏 */}
        {!showPlans && (
          <View style={{ gap: 10 }}>
            <Text style={s.label}>{t("subscription.topupTitle")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {(data?.topups ?? []).map((topup) => (
                <Card
                  key={topup.id}
                  style={{
                    flexBasis: "48%",
                    flexGrow: 0,
                    gap: 8,
                  }}
                >
                  <Text style={[s.text, { fontWeight: "500" }]}>
                    {t("subscription.topupCredits", { count: formatCredits(topup.credits) })}
                  </Text>
                  <Text style={[s.metric, s.text, { fontWeight: "600" }]}>
                    {formatMoney(topup.priceFen)}
                  </Text>
                  {/* 加量包积分自购买起 1 年有效（服务端 TOPUP_DAYS=365） */}
                  <Text style={s.small}>{t("subscription.topupValidity")}</Text>
                  <Button
                    size="sm"
                    disabled={busy !== ""}
                    onPress={() => {
                      setPending({ itemId: topup.id, itemKind: "topup", yearly: false });
                      setTicket(undefined);
                      setNotice("");
                    }}
                  >
                    {t("subscription.buy")}
                  </Button>
                </Card>
              ))}
            </View>
          </View>
        )}

        {/* 我的订单 */}
        <View style={{ gap: 10 }}>
          <View style={[s.between, { gap: 12 }]}>
            <Text style={s.label}>{t("subscription.myOrders")}</Text>
            <Button
              variant="ghost"
              size="sm"
              icon={RotateCw}
              busy={busy === "refresh"}
              onPress={() => void run("refresh", refresh)}
            >
              {t("subscription.refresh")}
            </Button>
          </View>
          <View
            style={{
              borderWidth: 1,
              borderColor: semantic.border,
              borderRadius: 10,
              overflow: "hidden",
            }}
          >
            <View
              style={[
                s.row,
                {
                  gap: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  backgroundColor: semantic.muted,
                },
              ]}
            >
              <Text style={[s.small, { flex: 2 }]}>{t("subscription.orderDate")}</Text>
              <Text style={[s.small, { flex: 2 }]}>{t("subscription.orderStatus")}</Text>
              <Text style={[s.small, { flex: 3 }]}>{t("subscription.orderDescription")}</Text>
              <Text style={[s.small, { flex: 2, textAlign: "right" }]}>
                {t("subscription.orderAmount")}
              </Text>
            </View>
            {(data?.orders ?? []).length === 0 ? (
              <Empty
                icon={Inbox}
                title={t("subscription.ordersEmptyTitle")}
                detail={t("subscription.ordersEmptyDetail")}
              />
            ) : (
              (data?.orders ?? []).map((order) => (
                <View
                  key={order.id}
                  style={[
                    s.row,
                    {
                      gap: 8,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      borderTopWidth: 1,
                      borderTopColor: semantic.border,
                    },
                  ]}
                >
                  <Text style={[s.small, { flex: 2 }]}>{formatDate(order.createdAt)}</Text>
                  <View style={{ flex: 2 }}>
                    <Chip variant="outline">{t(orderStatusKey(order.status))}</Chip>
                  </View>
                  <Text style={[s.text, { flex: 3 }]} numberOfLines={1}>
                    {orderDescription(t, data, order)}
                  </Text>
                  <Text style={[s.metric, s.text, { flex: 2, textAlign: "right" }]}>
                    {formatMoney(order.amountFen)}
                  </Text>
                </View>
              ))
            )}
          </View>
        </View>

        {!canPay && (
          <View style={[s.row, { gap: 6 }]}>
            <ChevronRight size={14} color={colors.muted} />
            <Text style={[s.small, { flex: 1 }]}>{t("subscription.channelUnavailable")}</Text>
          </View>
        )}
      </View>
    </Sheet>
  );
}

/** 订单状态 → 文案 key。 */
function orderStatusKey(status: OrderStatus): TranslationKey {
  if (status === "paid") return "subscription.orderPaid";
  if (status === "failed") return "subscription.orderFailed";
  if (status === "closed") return "subscription.orderClosed";
  return "subscription.orderPending";
}

/** 订单描述：套餐（含周期）或加量包积分数。 */
function orderDescription(
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
  data: SubscriptionResponse | undefined,
  order: Order,
): string {
  if (order.itemKind === "topup") {
    const topup = data?.topups.find((item) => item.id === order.itemId);
    return t("subscription.orderTopup", { count: formatCredits(topup?.credits ?? 0) });
  }
  return t("subscription.orderPlan", {
    plan: t(planLabelKey(order.itemId as PlanId)),
    cycle: t(order.yearly ? "subscription.cycleYearly" : "subscription.cycleMonthly"),
  });
}
