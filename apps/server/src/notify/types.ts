/**
 * IM 通知连接（账号级出站通知）的数据模型与平台目录。
 *
 * 这条链路解决的问题：站内通知已经写成之后，再把同一条通知投递到用户自己绑定的
 * IM 目标。它与下面两件事都不同，落地时必须拆开：
 *   - 灵悟的「频道」是多 Agent 群聊（`channels` / `/api/channels`），不能拿来做 IM。
 *   - 「连接」页里的钉钉办公/文档/AI 表格是只读 MCP 连接，不会发消息（`app-connectors`）。
 * 通知连接属于账号，不属于某个 Agent 或频道，第一阶段也不暴露给模型工具调用。
 *
 * 对外只用「连接」这个词，界面上不要把这件事叫成「频道」。
 */

/** 通知连接：同一账号同一平台只保留一条（`id` 就是平台标识）。 */
export const NOTIFY_CONNECTION_KIND = "notify-connections";
/** 通知绑定：需要平台用户/会话标识的平台才写；webhook 类平台没有 binding。 */
export const NOTIFY_BINDING_KIND = "notify-bindings";
/** 投递队列：站内通知写成之后的外发记录，落库以便崩溃后结算与重试。 */
export const NOTIFY_OUTBOX_KIND = "notify-outbox";

/** 支持出站文本通知的平台。 */
export type NotifyPlatform = "dingtalk" | "feishu" | "feishu-app" | "wecom" | "telegram";

/**
 * 单个凭据字段。不同平台要填的东西不一样（webhook 地址、Bot Token、App Secret…），
 * 所以字段不再写死成「webhook + secret」，而是每平台自带一张字段表，前端照着渲染。
 */
export interface NotifyFieldMeta {
  /** 凭据键名，同时是保存接口里 `credentials` 的 key。 */
  key: string;
  /** 界面标签。 */
  label: string;
  /** 是否密文字段：界面用密码框、不回显，值进加密整包。 */
  secret: boolean;
  /** 可选项：允许留空（例如钉钉加签 Secret、飞书应用接收目标类型）。 */
  optional?: boolean;
}

export interface NotifyPlatformMeta {
  platform: NotifyPlatform;
  /** 界面展示名。钉钉通知不叫「钉钉办公」，避免和只读 MCP 连接混淆。 */
  name: string;
  /** 一句话说明：通知发到用户自己的机器人/会话，灵悟不读取该平台的聊天。 */
  summary: string;
  /** 平台官方 host 允许名单。 */
  hosts: readonly string[];
  /**
   * 用户填的地址字段（存的是 URL 的那个 key）。有它才做 host 允许名单 + 公网校验，
   * 拦 SSRF。Telegram / 飞书应用这类地址由代码按常量拼出、用户不填 URL，就没有这一项。
   */
  urlField?: string;
  /** 需要用户填写的字段表。 */
  fields: readonly NotifyFieldMeta[];
}

export const NOTIFY_PLATFORMS: readonly NotifyPlatformMeta[] = [
  {
    platform: "dingtalk",
    name: "钉钉通知",
    summary: "通知会发到你自己的钉钉自定义机器人，灵悟不会读取该钉钉组织里的聊天。",
    hosts: ["oapi.dingtalk.com"],
    urlField: "webhook",
    fields: [
      { key: "webhook", label: "机器人 Webhook 地址", secret: false },
      { key: "secret", label: "加签 Secret（可选）", secret: true, optional: true },
    ],
  },
  {
    platform: "feishu",
    name: "飞书通知",
    summary: "通知会发到你自己的飞书自定义机器人，灵悟不会读取该飞书空间里的聊天。",
    hosts: ["open.feishu.cn", "open.larksuite.com"],
    urlField: "webhook",
    fields: [
      { key: "webhook", label: "机器人 Webhook 地址", secret: false },
      { key: "secret", label: "签名 Secret（可选）", secret: true, optional: true },
    ],
  },
  {
    platform: "feishu-app",
    name: "飞书应用",
    summary: "用你自建的飞书应用发消息，需在飞书开放平台建应用并开通发消息权限。",
    hosts: ["open.feishu.cn"],
    fields: [
      { key: "appId", label: "App ID", secret: false },
      { key: "appSecret", label: "App Secret", secret: true },
      { key: "receiveId", label: "接收目标（会话 chat_id / 用户 open_id / 邮箱）", secret: false },
      {
        key: "receiveIdType",
        label: "目标类型（chat_id / open_id / email，默认 chat_id）",
        secret: false,
        optional: true,
      },
    ],
  },
  {
    platform: "wecom",
    name: "企业微信通知",
    summary: "通知会发到你自己的企业微信群机器人，灵悟不会读取该企业微信里的聊天。",
    hosts: ["qyapi.weixin.qq.com"],
    urlField: "webhook",
    fields: [{ key: "webhook", label: "群机器人 Webhook 地址", secret: false }],
  },
  {
    platform: "telegram",
    name: "Telegram 通知",
    summary: "通知会发到你自己的 Telegram 机器人，灵悟不会读取你的 Telegram 聊天。",
    hosts: ["api.telegram.org"],
    fields: [
      { key: "botToken", label: "Bot Token（来自 @BotFather）", secret: true },
      { key: "chatId", label: "Chat ID（如 -1001234567890 或 @channelname）", secret: false },
    ],
  },
];

export function platformMeta(platform: string): NotifyPlatformMeta | null {
  return NOTIFY_PLATFORMS.find((meta) => meta.platform === platform) ?? null;
}

export function isNotifyPlatform(value: string): value is NotifyPlatform {
  return NOTIFY_PLATFORMS.some((meta) => meta.platform === value);
}

/** 必填字段的键名（非 optional）。判定「是否已配置完成」用它。 */
export function requiredFieldKeys(platform: string): string[] {
  const meta = platformMeta(platform);
  return meta ? meta.fields.filter((field) => !field.optional).map((field) => field.key) : [];
}

/**
 * 是否已配置完成：整包密文存在，且所有必填字段都填过。
 * 只看非密的「填过哪些字段」标记，不解密，供列表接口安全调用。
 */
export function isConnectionConfigured(connection: NotifyConnection): boolean {
  if (!connection.secret) return false;
  const filled = connection.config?.credentials ?? {};
  return requiredFieldKeys(connection.platform).every((key) => filled[key] === true);
}

/** 非密配置：可以明文入库、回传界面。凭据值一律走 `secret` 整包加密。 */
export interface NotifyConnectionConfig {
  /** 接收目标的展示名（群名等），仅用于界面展示。 */
  targetName?: string;
  /**
   * 记录每个凭据字段「是否填过」（不含值）。单独存，是为了判断「已配置完成」
   * 时不必解密——列表接口只回「填过哪些字段」，不回任何凭据全文，连脱敏也不回。
   */
  credentials?: Record<string, boolean>;
}

export interface NotifyConnection {
  /** = 平台标识（`dingtalk` / `feishu` / `feishu-app` / `wecom` / `telegram`）。 */
  id: string;
  platform: NotifyPlatform;
  enabled: boolean;
  isDefault: boolean;
  config: NotifyConnectionConfig;
  /** encryptSecret(JSON.stringify(NotifyCredentials)) 后的整包密文。 */
  secret?: string;
  createdAt: string;
  updatedAt: string;
  /** 最近一次测试时间与可读失败原因（不含凭据原文）。 */
  lastTestAt?: string;
  lastError?: string;
}

/**
 * 加密整包里放的凭据：字段 key → 值（如 webhook / secret / botToken / appSecret…）。
 * 键名与对应平台的 `NotifyFieldMeta.key` 一致，只在发送瞬间解密取用。
 */
export type NotifyCredentials = Record<string, string>;

export interface NotifyBinding {
  id: string;
  connectionId: string;
  platform: NotifyPlatform;
  platformUserId: string;
  displayName?: string;
  createdAt: string;
}

export type NotifyOutboxStatus = "pending" | "delivering" | "sent" | "failed" | "outcome_unknown";

export interface NotifyOutbox {
  /** 幂等键：sha256(notificationId + connectionId [+ bindingId])，同一 owner 下唯一。 */
  id: string;
  notificationId: string;
  connectionId: string;
  bindingId?: string;
  kind: "notification" | "test";
  status: NotifyOutboxStatus;
  attemptCount: number;
  maxAttempts: number;
  /** 退避到点时间；未到点前不重试。 */
  nextAttemptAt?: string;
  /** 外发正文（标题 + 摘要）。随队列落库，重试与断线恢复都不依赖站内记录。 */
  title: string;
  body: string;
  /** 脱敏后的失败原因。 */
  lastError?: string;
  createdAt: string;
  sentAt?: string;
}
