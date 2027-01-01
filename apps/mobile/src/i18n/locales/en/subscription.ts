import type { Dictionary } from "../../types";

/**
 * 订阅与积分文案（命名空间：subscription）。
 *
 * 覆盖设置页「订阅」分区里的两个入口浮层：积分管理（credits）与套餐订阅（billing）。
 * 套餐目录、价格、积分额度都由服务端下发，这里只登记界面文案，
 * 运营调整价格时不必改动前端。
 */
const subscription = {
  // —— 设置页入口行 ——
  "subscription.settingsHeading": "Subscription",
  "subscription.creditsRow": "Credits",
  "subscription.creditsRowDetail": "Balance, buckets and usage history.",
  "subscription.creditsRowValue": "{count} credits left",
  "subscription.planRow": "Plan & billing",
  "subscription.planRowDetail": "Manage your plan, top-up packs and orders.",
  "subscription.planRowValue": "{plan}",

  // —— 套餐名称 ——
  "subscription.planFree": "Free",
  "subscription.planPlus": "Plus",
  "subscription.planPro": "Pro",
  "subscription.planMax": "Max",

  // —— 积分管理 ——
  "subscription.creditsTitle": "Credits",
  "subscription.creditsSubtitle":
    "LingWu's built-in models use credits, measured by token usage. Your own model keys are not charged.",
  "subscription.balanceLabel": "Credits available",
  "subscription.topupAction": "Top up",
  "subscription.updatedAt": "Updated {time}",
  "subscription.bucketPlan": "Plan credits",
  "subscription.bucketFree": "Free credits",
  "subscription.bucketBonus": "Top-up credits",
  "subscription.noCredits": "No credits available",
  "subscription.expiresOn": "Expires on {date}",
  "subscription.bucketDetailAvailable": "{count} available",
  "subscription.bucketDetailEmpty": "No available credits in this category yet.",
  "subscription.lotGrantedOn": "Granted {date}",
  "subscription.lotNoExpiry": "No expiry",
  "subscription.lotCountOne": "1 batch",
  "subscription.lotCount": "{count} batches",
  "subscription.creditsNote":
    "Plan credits only show for the current period. Credits are shared across features and used as tasks run, so updates may lag slightly.",
  "subscription.rangeToday": "Today",
  "subscription.range7": "7 days",
  "subscription.range30": "30 days",
  "subscription.showingRange": "{from} to {to}",
  "subscription.ledgerDetail": "Detail",
  "subscription.ledgerType": "Type",
  "subscription.ledgerDate": "Date",
  "subscription.ledgerAmount": "Credits",
  "subscription.ledgerEmptyTitle": "No entries yet",
  "subscription.ledgerEmptyDetail": "Grants and usage will show up here once they happen.",
  "subscription.ledgerSignup": "Sign-up bonus",
  "subscription.ledgerPlanGrant": "Plan credits",
  "subscription.ledgerTopup": "Top-up",
  "subscription.ledgerConsume": "Model usage",
  "subscription.ledgerExpire": "Expired",
  "subscription.ledgerInvite": "Invite reward",
  "subscription.ledgerPageLabel": "Go to page {page}",

  // —— 套餐订阅 ——
  "subscription.title": "Plan & billing",
  "subscription.subtitle": "Manage your plan, top-up packs and orders.",
  "subscription.currentPlan": "Current plan: {plan}",
  "subscription.currentPlanFree": "Free trial",
  "subscription.currentPlanActive": "Active",
  "subscription.planRenewsOn": "Current period ends {date}",
  "subscription.upgrade": "Upgrade",
  "subscription.hidePlans": "Hide plans",
  "subscription.myOrders": "My orders",
  "subscription.orderDate": "Date",
  "subscription.orderStatus": "Status",
  "subscription.orderDescription": "Description",
  "subscription.orderAmount": "Amount",
  "subscription.ordersEmptyTitle": "No orders yet",
  "subscription.ordersEmptyDetail": "Your plan and top-up orders will appear here.",
  "subscription.orderPending": "Pending",
  "subscription.orderPaid": "Paid",
  "subscription.orderFailed": "Failed",
  "subscription.orderClosed": "Closed",
  "subscription.orderPlan": "{plan} plan · {cycle}",
  "subscription.orderTopup": "{count}-credit pack",
  "subscription.cycleMonthly": "monthly",
  "subscription.cycleYearly": "yearly",
  "subscription.refresh": "Refresh",

  // —— 选择套餐与支付 ——
  "subscription.choosePlan": "Choose a plan",
  "subscription.monthly": "Monthly",
  "subscription.yearly": "Yearly",
  "subscription.yearlyHint": "Save 15% with yearly billing.",
  "subscription.perMonth": "per month",
  "subscription.perYear": "per year",
  "subscription.planCredits": "{count} credits / month",
  "subscription.planFreeCredits": "Includes {count} credits at sign-up",
  "subscription.freePrice": "Free",
  "subscription.currentBadge": "Current",
  "subscription.payWith": "Pay with",
  "subscription.payAlipay": "Alipay",
  "subscription.payWechat": "WeChat Pay",
  "subscription.payNow": "Pay now",
  "subscription.scanToPay": "Scan the QR code or open the link to finish paying.",
  "subscription.openPayLink": "Open payment link",
  "subscription.orderCreated": "Order created. Finish the payment to activate it.",
  "subscription.channelUnavailable": "Payment is not available yet. Please try again later.",
  "subscription.topupTitle": "Top-up packs",
  "subscription.buy": "Buy",
  "subscription.topupCredits": "{count} credits",
  "subscription.topupValidity": "Valid for 1 year from purchase",

  // —— 邀请好友 ——
  "subscription.inviteRow": "Invite friends",
  "subscription.inviteRowDetail": "Earn {count} credits when a friend signs up",
  "subscription.inviteTitle": "Invite friends",
  "subscription.inviteSubtitle":
    "Share your invite link. Once a friend signs up and joins LingWu, you earn {count} credits.",
  "subscription.inviteCodeLabel": "Invite code",
  "subscription.inviteLinkLabel": "Invite link",
  "subscription.inviteCopyCode": "Copy code",
  "subscription.inviteCopyLink": "Copy link",
  "subscription.inviteShare": "Share link",
  "subscription.inviteCopied": "Copied",
  "subscription.inviteCopyFailed": "Couldn't copy. Please copy it manually.",
  "subscription.inviteStatInvited": "Friends invited",
  "subscription.inviteStatCredits": "Credits earned",
  "subscription.inviteStatsEmpty": "No invites yet. Share your link to get started.",
  "subscription.inviteRule":
    "The friend must be a new user signing up for the first time. Inviting yourself doesn't count.",
  "subscription.inviteError": "Couldn't load your invite info. Please try again later.",
} satisfies Dictionary;

export default subscription;
