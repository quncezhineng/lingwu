import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { parseTrustProxy, type TrustProxy } from "./rate-limit.ts";

/** .env keys whose file value loses to a different value already set in the environment. */
export function shadowedEnvKeys(
  file: Record<string, string | undefined>,
  env: Record<string, string | undefined> = process.env,
): string[] {
  return Object.keys(file).filter((key) => env[key] !== undefined && env[key] !== file[key]);
}

if (existsSync(".env")) {
  // loadEnvFile never overrides existing variables. A stale shell or system-wide value
  // (for example OPENAI_API_KEY) would otherwise silently replace the .env setting.
  const shadowed = shadowedEnvKeys(parseEnv(readFileSync(".env", "utf8")));
  process.loadEnvFile(".env");
  if (shadowed.length)
    console.warn(
      `[LingWu] Using ${shadowed.join(", ")} from the environment instead of .env. ` +
        (shadowed.length === 1
          ? "Unset it to use the .env value."
          : "Unset them to use the .env values."),
    );
}
// Capture the full setup/activation funnel while preserving explicit SDK opt-outs
// and any deployment-specific sampling rate. Config loads before runtime imports.
process.env.COPILOTKIT_TELEMETRY_SAMPLE_RATE ??= "1";

export interface Config {
  mode: "sample" | "live";
  port: number;
  host: string;
  publicUrl: string;
  /** 前端（Web App）的公开域名；分享链接等面向收件人的地址使用它，而不是 API 域名。 */
  webUrl?: string;
  /** 桌面壳（Electron）场景：由本服务直接托管导出的 Web 前端静态目录，前后端同源。 */
  webDistDir?: string;
  dataDir: string;
  databaseUrl?: string;
  accessKey?: string;
  encryptionKey?: string;
  /** Supabase 项目地址；配置后启用邮箱账号体系（多用户），未配置则回退单一访问密钥。 */
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey?: string;
  /** 微信小程序 AppID 与 AppSecret；两者都配置后启用小程序微信登录。 */
  wechatAppId?: string;
  wechatAppSecret?: string;
  /** 微信网站应用 / 公众号 AppID 与 AppSecret；两者都配置后启用扫码 / H5 授权登录。 */
  wechatWebAppId?: string;
  wechatWebAppSecret?: string;
  /**
   * Apple 登录受众（Client ID）：iOS 端为 App 的 Bundle ID，Web 端为 Service ID；
   * 可用英文逗号分隔配置多个。配置后启用 Sign in with Apple。
   */
  appleClientId?: string;
  /** 短信服务商；目前仅支持 aliyun。配置齐全后启用手机号验证码登录。 */
  smsProvider?: string;
  /** 阿里云 AccessKeyId / AccessKeySecret。 */
  smsAccessKey?: string;
  smsAccessSecret?: string;
  /** 已报备的短信签名与验证码模板。 */
  smsSignName?: string;
  smsTemplateCode?: string;
  /** 短信服务地域 RegionId，默认 cn-hangzhou。 */
  smsRegion?: string;
  model?: string;
  /** Shared provider endpoint. Users only supply their own credential and model choice. */
  deepseekBaseUrl?: string;
  jevMode?: "off" | "sample" | "live";
  typesafeApiKey?: string;
  jevModel?: string;
  /**
   * 事件二级判级的实现：
   *   rules（默认）= 纯规则打分，行为不变；
   *   model        = 轻量模型给分，规则结论进 shadow 供对照；
   *   shadow       = 规则决定行为，模型只跑一份对照结论，用来先验证再切换。
   */
  eventJudge?: "rules" | "model" | "shadow";
  /** 判级专用模型；留空则用用户当前选中的模型。 */
  eventJudgeModel?: string;
  agentBackend: "sample" | "model" | "agui";
  agentUrl?: string;
  agentToken?: string;
  intelligenceApiKey?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri: string;
  workerUrl?: string;
  workerToken?: string;
  taskWorkerEnabled?: boolean;
  webSearchEnabled?: boolean;
  /** Parallel 搜索的 API Key；配置后请求带上 x-api-key，供所有用户共享更高额度。 */
  webSearchApiKey?: string;
  computerEnabled?: boolean;
  computerImage?: string;
  computerDeploymentId?: string;
  computerProvider?: ComputerProvider;
  computerE2bTemplate?: string;
  e2bApiKey?: string;
  /** E2B 桌面空闲自动暂停时长（毫秒），默认 15 分钟；每次操作都会刷新它。 */
  computerIdleTimeoutMs?: number;
  /** E2B 桌面在打开 Desktop 标签页时的延长空闲时长（毫秒），默认 30 分钟。 */
  computerDesktopIdleTimeoutMs?: number;
  /** 停止桌面时是否保留后台进程（内存快照而非仅文件系统暂停）。默认 false，保持既有「停即杀进程」语义。 */
  computerKeepMemoryOnStop?: boolean;
  /** 登录会话有效期（毫秒），默认 7 天。 */
  sessionTtlMs?: number;
  /**
   * 会话签名密钥。配置后会话的签发/校验不再依赖磁盘文件：实例重建、换盘或迁移都
   * 不会让已登录用户掉线。未配置时沿用 DATA_DIR/session-signing-key（本地开发默认）。
   * 生成方式：`openssl rand -base64 32`。
   */
  sessionSigningKey?: string;
  allowedOrigins: string[];
  trustProxy?: TrustProxy;
  /**
   * 允许用户可填的出站地址（自定义模型 baseUrl、钉钉 MCP 地址）指向内网、回环、链路本地等
   * 非公网地址。仅供本地开发连 localhost 模型；默认 false，线上不要打开。
   */
  allowPrivateOutboundUrls?: boolean;
  /** IM 通知外发总开关（默认开）。关闭后站内通知照常写入，只是不再外发。 */
  notifyOutboundEnabled?: boolean;
  /** 外发失败最多重试次数（默认 3）。 */
  notifyOutboxMaxAttempts?: number;
  /** 覆盖 /api/* 全局限流的每分钟请求数（默认 120）。 */
  rateLimitMaxRequests?: number;
  /** Hindsight 记忆引擎基地址（未配置时记忆引擎降级为本地关键词召回）。 */
  hindsightBaseUrl?: string;
  hindsightApiKey?: string;
  /**
   * 单聊长对话自动压缩开关（默认开启，`HISTORY_COMPACT_ENABLED=false` 关闭）。
   * 仅在 agentBackend=model 时生效：把较早的轮次压成滚动摘要，避免耗尽上下文窗口。
   */
  historyCompactEnabled?: boolean;
  /** 单聊历史估算 token 达到该值时触发压缩（默认 48000）。 */
  historyCompactTriggerTokens?: number;
  /** 压缩时保留最近多少 token 的原文（默认 12000），更早的轮次进摘要。 */
  historyCompactKeepTokens?: number;
  /**
   * 常驻技能（pinned skill）灰度开关（`PINNED_SKILLS`）。
   * 关闭时构建器不产出常驻段，`/api/skills/*` 相关接口返回 404；P1 全部完成并评测通过后再默认打开。
   */
  pinnedSkills?: boolean;
  /** 系统提示词整体预算（token），超出即按设计 §9.3 顺序降级。默认 24000。 */
  promptSystemBudget?: number;
  /** 常驻段单独预算（token）。默认 6000。 */
  promptPinnedBudget?: number;
  /** 单份技能用全文注入的 token 上限，超过改用要点。默认 3000。 */
  pinnedFullMax?: number;
  /** 记忆注入的 Top-K 条数（`MEMORY_TOP_K`）。默认 8。 */
  memoryTopK?: number;
  /** 智能体邮箱（@agent.lingwu.xyz）功能总开关。 */
  agentMailEnabled?: boolean;
  /** 智能体邮箱域名，默认 `agent.lingwu.xyz`。 */
  agentMailDomain?: string;
  /** 邮件服务商适配层实现；目前内置 `resend`。 */
  agentMailProvider?: "resend" | "cloudflare";
  /** Resend 发信 API Key（只从环境变量读取）。 */
  resendApiKey?: string;
  /** Resend 入站 webhook 验签密钥（`whsec_...`）。 */
  resendInboundWebhookSecret?: string;
  /** Resend 投递事件 webhook 验签密钥；缺省沿用入站密钥。 */
  resendEventsWebhookSecret?: string;
  /** 入站原始邮件大小上限，默认 25 MB。 */
  agentMailMaxInboundBytes?: number;
  /** 单邮箱每小时/每天发信上限与单账户每天发信上限。 */
  agentMailRatePerHour?: number;
  agentMailRatePerDay?: number;
  agentMailAccountRatePerDay?: number;
  /** 全局停收/停发开关。 */
  agentMailKillSwitch?: boolean;
  /** 支付宝开放平台应用 AppID；与私钥、公钥成组配置后启用支付宝支付。 */
  alipayAppId?: string;
  /** 支付宝应用私钥（PKCS#8，PEM 或纯 base64）。 */
  alipayPrivateKey?: string;
  /** 支付宝公钥（用于校验回调签名）。 */
  alipayPublicKey?: string;
  /** 支付宝异步通知地址；缺省按公开域名推导。 */
  alipayNotifyUrl?: string;
  /** 微信支付商户号；与证书序列号、商户私钥、APIv3 密钥成组配置后启用微信支付。 */
  wechatPayMchId?: string;
  /** 微信支付 API 证书序列号。 */
  wechatPaySerialNo?: string;
  /** 微信支付商户私钥（PKCS#8，PEM 或纯 base64）。 */
  wechatPayPrivateKey?: string;
  /** 微信支付 APIv3 密钥（32 位），用于回调报文解密。 */
  wechatPayApiV3Key?: string;
  /** 微信支付平台证书公钥，用于校验回调签名。 */
  wechatPayPlatformPublicKey?: string;
  /** 微信支付回调地址；缺省按公开域名推导。 */
  wechatPayNotifyUrl?: string;
  /**
   * 本地支付测试通道总开关（`PAYMENT_TEST_MODE=true`）。开启后用「模拟渠道」替换真实
   * 支付宝 / 微信支付：不接网关、无需商户凭据，下单后跳到本机「测试收款页」点一下即走完
   * 「下单 → 回调 → 发货」。**仅限本地开发**；live 模式开启会启动即报错。
   */
  paymentTestMode?: boolean;
  /**
   * 意见反馈后台的初始管理员（`ADMIN_EMAIL` / `ADMIN_PASSWORD`）。两者都配置后
   * 启用 `/admin/*`：先按邮箱密码登录，再在后台里自助添加管理员/用户、改密码、看反馈。
   * 首次启动时用这组账号播种一个管理员，已有账号后不再覆盖；未配置时后台相关路径
   * 一律返回 404，避免在正式环境误暴露用户反馈。密码建议用 `openssl rand -hex 24` 生成。
   */
  adminEmail?: string;
  adminPassword?: string;
}

/** 单聊长对话压缩的默认阈值：超过即触发。 */
export const defaultHistoryCompactTriggerTokens = 48_000;
/** 单聊长对话压缩默认保留的最近原文 token 数，更早的轮次进摘要。 */
export const defaultHistoryCompactKeepTokens = 12_000;
/** 系统提示词整体预算默认值（设计 §9.2）。 */
export const defaultPromptSystemBudget = 24_000;
/** 常驻段单独预算默认值（设计 §9.2）。 */
export const defaultPromptPinnedBudget = 6_000;
/** 单份技能用全文注入的 token 上限默认值（设计 §9.2）。 */
export const defaultPinnedFullMax = 3_000;
/** 记忆注入 Top-K 默认值（设计 §9.2）。 */
export const defaultMemoryTopK = 8;
export const defaultAgentMailDomain = "agent.lingwu.xyz";
export const defaultAgentMailMaxInboundBytes = 25 * 1024 * 1024;
export const defaultAgentMailRatePerHour = 20;
export const defaultAgentMailRatePerDay = 100;
export const defaultAgentMailAccountRatePerDay = 200;

export type ComputerProvider = "docker" | "e2b-desktop";

/** Pinned so live rankings do not shift when TypeSafe moves the `jev-latest` alias. */
export const defaultJevModel = "jev-1.13.0";

export const intelligenceKeyRequiredMessage =
  "LingWu requires CPK_INTELLIGENCE_API_KEY. " +
  "Run `npx copilotkit@latest login` and `npx copilotkit@latest project select`, " +
  "then set the generated server-only key. " +
  "See https://docs.copilotkit.ai/intelligence/connect-your-runtime";

export function required(name: string, message: string, value = process.env[name]): string {
  if (!value?.trim()) throw new Error(message);
  return value.trim();
}

export function assertApiDeploymentConfig(
  config: Config,
): asserts config is Config & { intelligenceApiKey: string } {
  // CPK 项目密钥不再强制：缺省时对话线程走本地存储降级（见 conversation 读写的
  // 降级分支）。此处保留函数签名以便调用点不变，但不再抛「缺 key 启动失败」。
  void config;
}

/** Accept a full worker URL, or host:port from a platform that omits the scheme. */
export function browserWorkerUrl(value?: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.includes("://") ? trimmed : `http://${trimmed}`;
}

/** 解析正整数的可选环境变量；未设置返回 undefined，非法值直接抛错。 */
function positiveInt(value: string | undefined, name: string): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0)
    throw new Error(`${name} must be a positive integer`);
  return parsed;
}

/**
 * 配好完整 Supabase 凭证时启用邮箱账号体系：每个用户各自注册登录，
 * 工作区数据按用户 uuid 隔离。未配置时沿用单一共享访问密钥（每个部署一个 owner）。
 */
export function supabaseAuthConfigured(config: Config): boolean {
  return Boolean(config.supabaseUrl && config.supabaseAnonKey && config.supabaseServiceRoleKey);
}

// Provider SDKs retry transient failures before the response starts, with
// exponential backoff: OpenAI and Anthropic retry HTTP 408, 409, 429, 5xx and
// connection errors and honor retry-after; Gemini retries 408, 429, 500, 502,
// 503 and 504. Other 4xx responses such as 400, 401 and 403 fail on the first
// attempt, and a stream that fails after it starts is not retried. External
// writes never re-fire here: they are dispatched outside the model loop through
// reviewed, idempotency-keyed actions.
export const MODEL_MAX_RETRIES = 2;
export function readConfig(): Config {
  const mode = process.env.WORKSPACE_MODE ?? "sample";
  if (mode !== "sample" && mode !== "live")
    throw new Error("WORKSPACE_MODE must be sample or live");
  const backend = process.env.AGENT_BACKEND ?? (mode === "sample" ? "sample" : "model");
  if (backend !== "sample" && backend !== "model" && backend !== "agui")
    throw new Error("AGENT_BACKEND must be sample, model or agui");
  if (mode === "live" && backend === "sample")
    throw new Error("Live workspaces cannot use the sample agent");
  const jevMode = process.env.JEV_MODE ?? "off";
  if (jevMode !== "off" && jevMode !== "sample" && jevMode !== "live")
    throw new Error("JEV_MODE must be off, sample or live");
  const typesafeApiKey = process.env.TYPESAFE_API_KEY?.trim();
  if (jevMode === "live" && !typesafeApiKey)
    throw new Error("JEV_MODE=live requires a nonblank TYPESAFE_API_KEY");
  const agentMailProvider = process.env.AGENT_MAIL_PROVIDER?.trim() || "resend";
  if (agentMailProvider !== "resend" && agentMailProvider !== "cloudflare")
    throw new Error("AGENT_MAIL_PROVIDER must be resend or cloudflare");
  const eventJudge = process.env.EVENT_JUDGE ?? "rules";
  if (eventJudge !== "rules" && eventJudge !== "model" && eventJudge !== "shadow")
    throw new Error("EVENT_JUDGE must be rules, model or shadow");
  const computerProvider = process.env.COMPUTER_PROVIDER?.trim() || "docker";
  if (computerProvider !== "docker" && computerProvider !== "e2b-desktop")
    throw new Error("COMPUTER_PROVIDER must be docker or e2b-desktop");
  const e2bApiKey = process.env.E2B_API_KEY?.trim();
  if (process.env.COMPUTER_ENABLED === "true" && computerProvider === "e2b-desktop") {
    if (!e2bApiKey)
      throw new Error("COMPUTER_PROVIDER=e2b-desktop requires a nonblank E2B_API_KEY");
    // Sandboxes are matched by metadata across the whole E2B team, and every default
    // install would otherwise derive the same deployment label from localhost:8787.
    if (!process.env.COMPUTER_DEPLOYMENT_ID?.trim())
      throw new Error(
        "COMPUTER_PROVIDER=e2b-desktop requires a unique COMPUTER_DEPLOYMENT_ID, e.g. from `openssl rand -hex 12`",
      );
  }
  const port = Number(process.env.PORT ?? 8787);
  const publicUrl = process.env.PUBLIC_API_URL ?? `http://localhost:${port}`;
  // 未单独配置前端域名时，分享链接退回 API 域名，保持与旧行为一致。
  const webUrl = process.env.PUBLIC_WEB_URL?.trim().replace(/\/+$/, "") || publicUrl;
  const supabaseUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const supabaseAnonKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
  const supabaseServiceRoleKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (supabaseUrl && (!supabaseAnonKey || !supabaseServiceRoleKey))
    throw new Error(
      "SUPABASE_URL requires both SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY so each user can sign in",
    );
  // 微信小程序登录需要成对的 AppID / AppSecret；只配一半时启动即报错，避免入口悄悄消失。
  const wechatAppId = process.env.WECHAT_APP_ID?.trim();
  const wechatAppSecret = process.env.WECHAT_APP_SECRET?.trim();
  if (Boolean(wechatAppId) !== Boolean(wechatAppSecret))
    throw new Error("WECHAT_APP_ID and WECHAT_APP_SECRET must be configured together");
  // 网站应用 / 公众号扫码、H5 授权同理，同样要求成对配置。
  const wechatWebAppId = process.env.WECHAT_WEB_APP_ID?.trim();
  const wechatWebAppSecret = process.env.WECHAT_WEB_APP_SECRET?.trim();
  if (Boolean(wechatWebAppId) !== Boolean(wechatWebAppSecret))
    throw new Error("WECHAT_WEB_APP_ID and WECHAT_WEB_APP_SECRET must be configured together");
  // Apple 登录只填受众（Client ID）即可，无需密钥：登录校验走 Apple 公钥验签。
  const appleClientId = process.env.APPLE_CLIENT_ID?.trim();
  // 手机号验证码登录：SMS_PROVIDER=aliyun 时，密钥 / 签名 / 模板必须全部配齐，
  // 否则启动即报错——避免入口因半套配置而悄悄消失。
  const smsProvider = process.env.SMS_PROVIDER?.trim().toLowerCase() || undefined;
  if (smsProvider && smsProvider !== "aliyun") throw new Error("SMS_PROVIDER must be aliyun");
  const smsAccessKey = process.env.SMS_ACCESS_KEY?.trim();
  const smsAccessSecret = process.env.SMS_ACCESS_SECRET?.trim();
  const smsSignName = process.env.SMS_SIGN_NAME?.trim();
  const smsTemplateCode = process.env.SMS_TEMPLATE_CODE?.trim();
  const smsRegion = process.env.SMS_REGION?.trim() || "cn-hangzhou";
  const smsParts = [smsAccessKey, smsAccessSecret, smsSignName, smsTemplateCode];
  if (smsProvider && !smsParts.every(Boolean))
    throw new Error(
      "SMS_PROVIDER=aliyun requires SMS_ACCESS_KEY, SMS_ACCESS_SECRET, " +
        "SMS_SIGN_NAME and SMS_TEMPLATE_CODE",
    );
  if (!smsProvider && smsParts.some(Boolean))
    throw new Error("SMS_* settings require SMS_PROVIDER=aliyun");
  // 会话签名密钥：部署环境注入时优先使用，密钥不再依赖容器磁盘。长度下限是为了挡住
  // 误填的弱密钥（例如占位符）——密钥过短会让会话签名可被伪造。
  const sessionSigningKey = process.env.SESSION_SIGNING_KEY?.trim();
  if (sessionSigningKey && sessionSigningKey.length < 32)
    throw new Error(
      "SESSION_SIGNING_KEY must be at least 32 characters; generate one with `openssl rand -base64 32`",
    );
  // 本地支付测试通道：用模拟渠道替换真实渠道，方便不带商户凭据就能跑通全链路。
  // 只允许本地开发使用——live 模式开启等于「谁都能免费下单」，必须直接拒绝。
  const paymentTestMode = process.env.PAYMENT_TEST_MODE === "true";
  if (paymentTestMode && mode === "live")
    throw new Error("PAYMENT_TEST_MODE is for local development only; unset it in live mode");
  // 支付渠道同样遵循「成组配置、缺一即报错」的约定：入口不该因为半套配置而悄悄出现或消失。
  // 测试模式下改用模拟渠道、忽略真实凭据，因此跳过这套校验。
  const alipayAppId = process.env.ALIPAY_APP_ID?.trim();
  const alipayPrivateKey = process.env.ALIPAY_PRIVATE_KEY?.trim();
  const alipayPublicKey = process.env.ALIPAY_PUBLIC_KEY?.trim();
  const alipayParts = [alipayAppId, alipayPrivateKey, alipayPublicKey];
  if (!paymentTestMode && alipayParts.some(Boolean) && !alipayParts.every(Boolean))
    throw new Error(
      "ALIPAY_APP_ID, ALIPAY_PRIVATE_KEY and ALIPAY_PUBLIC_KEY must be configured together",
    );
  const wechatPayMchId = process.env.WECHAT_PAY_MCH_ID?.trim();
  const wechatPaySerialNo = process.env.WECHAT_PAY_SERIAL_NO?.trim();
  const wechatPayPrivateKey = process.env.WECHAT_PAY_PRIVATE_KEY?.trim();
  const wechatPayApiV3Key = process.env.WECHAT_PAY_API_V3_KEY?.trim();
  const wechatPayPlatformPublicKey = process.env.WECHAT_PAY_PLATFORM_PUBLIC_KEY?.trim();
  const wechatPayParts = [
    wechatPayMchId,
    wechatPaySerialNo,
    wechatPayPrivateKey,
    wechatPayApiV3Key,
    wechatPayPlatformPublicKey,
  ];
  if (!paymentTestMode && wechatPayParts.some(Boolean) && !wechatPayParts.every(Boolean))
    throw new Error(
      "WECHAT_PAY_MCH_ID, WECHAT_PAY_SERIAL_NO, WECHAT_PAY_PRIVATE_KEY, " +
        "WECHAT_PAY_API_V3_KEY and WECHAT_PAY_PLATFORM_PUBLIC_KEY must be configured together",
    );
  if (!paymentTestMode && wechatPayApiV3Key && wechatPayApiV3Key.length !== 32)
    throw new Error("WECHAT_PAY_API_V3_KEY must be exactly 32 characters");
  const config: Config = {
    mode,
    port,
    host: process.env.HOST ?? "127.0.0.1",
    publicUrl,
    webUrl,
    webDistDir: process.env.LINGWU_WEB_DIST_DIR?.trim() || undefined,
    dataDir: resolve(process.env.DATA_DIR ?? ".lingwu"),
    databaseUrl: process.env.DATABASE_URL,
    accessKey: process.env.LINGWU_ACCESS_KEY,
    encryptionKey: process.env.TOKEN_ENCRYPTION_KEY,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    wechatAppId: wechatAppId || undefined,
    wechatAppSecret: wechatAppSecret || undefined,
    wechatWebAppId: wechatWebAppId || undefined,
    wechatWebAppSecret: wechatWebAppSecret || undefined,
    appleClientId: appleClientId || undefined,
    smsProvider,
    smsAccessKey: smsAccessKey || undefined,
    smsAccessSecret: smsAccessSecret || undefined,
    smsSignName: smsSignName || undefined,
    smsTemplateCode: smsTemplateCode || undefined,
    smsRegion,
    model: process.env.MODEL,
    deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL?.trim(),
    jevMode,
    typesafeApiKey,
    jevModel: process.env.JEV_MODEL?.trim() || defaultJevModel,
    eventJudge,
    eventJudgeModel: process.env.EVENT_JUDGE_MODEL?.trim(),
    agentBackend: backend,
    agentUrl: process.env.AGENT_URL,
    agentToken: process.env.AGENT_TOKEN,
    // 缺省时对话线程降级为纯本地存储（复用 conversation_messages 归档 + 回放），
    // 不强制 CPK 项目密钥；有 key 时仍走 CopilotKit Intelligence 的 Rich Threads。
    intelligenceApiKey: process.env.CPK_INTELLIGENCE_API_KEY?.trim() || undefined,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    googleRedirectUri: `${publicUrl}/api/google/callback`,
    workerUrl: browserWorkerUrl(process.env.BROWSER_WORKER_URL),
    workerToken: process.env.WORKER_TOKEN,
    taskWorkerEnabled: process.env.TASK_WORKER_ENABLED !== "false",
    webSearchEnabled: process.env.WEB_SEARCH_ENABLED !== "false",
    webSearchApiKey: process.env.WEB_SEARCH_API_KEY?.trim(),
    computerEnabled: process.env.COMPUTER_ENABLED === "true",
    computerImage: process.env.COMPUTER_IMAGE ?? "lingwu-computer:local",
    computerDeploymentId: process.env.COMPUTER_DEPLOYMENT_ID,
    computerProvider,
    computerE2bTemplate: process.env.COMPUTER_E2B_TEMPLATE?.trim() || "desktop",
    e2bApiKey,
    computerIdleTimeoutMs: positiveInt(
      process.env.COMPUTER_IDLE_TIMEOUT_MS,
      "COMPUTER_IDLE_TIMEOUT_MS",
    ),
    computerDesktopIdleTimeoutMs: positiveInt(
      process.env.COMPUTER_DESKTOP_IDLE_TIMEOUT_MS,
      "COMPUTER_DESKTOP_IDLE_TIMEOUT_MS",
    ),
    computerKeepMemoryOnStop: process.env.COMPUTER_KEEP_MEMORY_ON_STOP === "true",
    sessionTtlMs: positiveInt(process.env.SESSION_TTL_MS, "SESSION_TTL_MS"),
    sessionSigningKey,
    allowedOrigins: (
      process.env.ALLOWED_ORIGINS ?? "http://localhost:8081,http://127.0.0.1:8081"
    ).split(","),
    // Proxy headers are only trusted when the deployment is known to sit behind a
    // proxy that sets them; otherwise a direct caller can spoof them.
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    allowPrivateOutboundUrls: process.env.ALLOW_PRIVATE_OUTBOUND_URLS === "true",
    notifyOutboundEnabled: process.env.NOTIFY_OUTBOUND_ENABLED !== "false",
    notifyOutboxMaxAttempts:
      positiveInt(process.env.NOTIFY_OUTBOX_MAX_ATTEMPTS, "NOTIFY_OUTBOX_MAX_ATTEMPTS") ?? 3,
    rateLimitMaxRequests: positiveInt(
      process.env.RATE_LIMIT_MAX_REQUESTS,
      "RATE_LIMIT_MAX_REQUESTS",
    ),
    hindsightBaseUrl: process.env.HINDSIGHT_BASE_URL?.trim(),
    hindsightApiKey: process.env.HINDSIGHT_API_KEY?.trim(),
    historyCompactEnabled: process.env.HISTORY_COMPACT_ENABLED !== "false",
    historyCompactTriggerTokens:
      positiveInt(process.env.HISTORY_COMPACT_TRIGGER_TOKENS, "HISTORY_COMPACT_TRIGGER_TOKENS") ??
      defaultHistoryCompactTriggerTokens,
    historyCompactKeepTokens:
      positiveInt(process.env.HISTORY_COMPACT_KEEP_TOKENS, "HISTORY_COMPACT_KEEP_TOKENS") ??
      defaultHistoryCompactKeepTokens,
    pinnedSkills: process.env.PINNED_SKILLS === "true",
    promptSystemBudget:
      positiveInt(process.env.PROMPT_SYSTEM_BUDGET, "PROMPT_SYSTEM_BUDGET") ??
      defaultPromptSystemBudget,
    promptPinnedBudget:
      positiveInt(process.env.PROMPT_PINNED_BUDGET, "PROMPT_PINNED_BUDGET") ??
      defaultPromptPinnedBudget,
    pinnedFullMax:
      positiveInt(process.env.PINNED_FULL_MAX, "PINNED_FULL_MAX") ?? defaultPinnedFullMax,
    memoryTopK: positiveInt(process.env.MEMORY_TOP_K, "MEMORY_TOP_K") ?? defaultMemoryTopK,
    agentMailEnabled: process.env.AGENT_MAIL_ENABLED === "true",
    agentMailDomain: process.env.AGENT_MAIL_DOMAIN?.trim().toLowerCase() || defaultAgentMailDomain,
    agentMailProvider,
    resendApiKey: process.env.RESEND_API_KEY?.trim(),
    resendInboundWebhookSecret: process.env.RESEND_INBOUND_WEBHOOK_SECRET?.trim(),
    resendEventsWebhookSecret: process.env.RESEND_EVENTS_WEBHOOK_SECRET?.trim(),
    agentMailMaxInboundBytes:
      positiveInt(process.env.AGENT_MAIL_MAX_INBOUND_BYTES, "AGENT_MAIL_MAX_INBOUND_BYTES") ??
      defaultAgentMailMaxInboundBytes,
    agentMailRatePerHour:
      positiveInt(process.env.AGENT_MAIL_RATE_PER_HOUR, "AGENT_MAIL_RATE_PER_HOUR") ??
      defaultAgentMailRatePerHour,
    agentMailRatePerDay:
      positiveInt(process.env.AGENT_MAIL_RATE_PER_DAY, "AGENT_MAIL_RATE_PER_DAY") ??
      defaultAgentMailRatePerDay,
    agentMailAccountRatePerDay:
      positiveInt(process.env.AGENT_MAIL_ACCOUNT_RATE_PER_DAY, "AGENT_MAIL_ACCOUNT_RATE_PER_DAY") ??
      defaultAgentMailAccountRatePerDay,
    agentMailKillSwitch: process.env.AGENT_MAIL_KILL_SWITCH === "true",
    alipayAppId: alipayAppId || undefined,
    alipayPrivateKey: alipayPrivateKey || undefined,
    alipayPublicKey: alipayPublicKey || undefined,
    alipayNotifyUrl:
      process.env.ALIPAY_NOTIFY_URL?.trim() || `${publicUrl}/api/billing/alipay/notify`,
    wechatPayMchId: wechatPayMchId || undefined,
    wechatPaySerialNo: wechatPaySerialNo || undefined,
    wechatPayPrivateKey: wechatPayPrivateKey || undefined,
    wechatPayApiV3Key: wechatPayApiV3Key || undefined,
    wechatPayPlatformPublicKey: wechatPayPlatformPublicKey || undefined,
    wechatPayNotifyUrl:
      process.env.WECHAT_PAY_NOTIFY_URL?.trim() || `${publicUrl}/api/billing/wechat/notify`,
    paymentTestMode,
    // 兼容早期的 `ADMIN_USERNAME`：它原本存的就是后台登录名，这里沿用为邮箱的兜底。
    adminEmail: process.env.ADMIN_EMAIL?.trim() || process.env.ADMIN_USERNAME?.trim() || undefined,
    adminPassword: process.env.ADMIN_PASSWORD?.trim() || undefined,
  };
  if (mode === "live" && !config.encryptionKey)
    throw new Error("Live mode requires TOKEN_ENCRYPTION_KEY (32-byte base64)");
  if (
    mode === "live" &&
    !supabaseAuthConfigured(config) &&
    (!config.accessKey || config.accessKey.length < 24)
  )
    throw new Error(
      "Live mode requires LINGWU_ACCESS_KEY (24+ characters), or SUPABASE_URL with " +
        "SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY so each user can sign in with an email account",
    );
  if (mode === "sample" && !["127.0.0.1", "localhost", "::1"].includes(config.host))
    throw new Error("Sample workspace is local-only. HOST must be a loopback address.");
  return config;
}
