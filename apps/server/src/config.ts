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
  /** bot 邮箱（Cloudflare Email Service）。缺省视为关闭，见 `agentMailConfig`。 */
  agentMail?: AgentMailConfig;
  /**
   * 其他连接也按 bot 的分配（installedConnectors）放行。默认 false：只有 bot 邮箱强制按 bot 检查，
   * 老用户已在用的连接不受影响。
   */
  connectorAgentScopeEnforced?: boolean;
}

export interface AgentMailConfig {
  enabled: boolean;
  domain: string;
  /** 收信规则地址的本地部分；正式地址形如 `bot+<bot>.<用户码>@domain`。 */
  inboundLocal: string;
  /** plus：发件人用带「+」的正式地址；plain：发件人去掉「+」，reply_to 仍是正式地址。 */
  fromMode: "plus" | "plain";
  cfAccountId?: string;
  cfToken?: string;
  apiBase: string;
  dailyPerUser: number;
  dailyPerAgent: number;
  newRecipientsPerDay: number;
  maxRecipients: number;
  timeoutMs: number;
}

export const defaultAgentMailConfig: AgentMailConfig = {
  enabled: false,
  domain: "agent.invstbot.com",
  inboundLocal: "bot",
  fromMode: "plus",
  apiBase: "https://api.cloudflare.com/client/v4",
  dailyPerUser: 20,
  dailyPerAgent: 10,
  newRecipientsPerDay: 5,
  maxRecipients: 5,
  timeoutMs: 15_000,
};

export function agentMailConfig(config: Pick<Config, "agentMail">): AgentMailConfig {
  return config.agentMail ?? defaultAgentMailConfig;
}

export function readAgentMailConfig(env: NodeJS.ProcessEnv = process.env): AgentMailConfig {
  const fromMode = env.AGENT_MAIL_FROM_MODE?.trim() || defaultAgentMailConfig.fromMode;
  if (fromMode !== "plus" && fromMode !== "plain")
    throw new Error("AGENT_MAIL_FROM_MODE must be plus or plain");
  const domain = (env.AGENT_MAIL_DOMAIN?.trim() || defaultAgentMailConfig.domain).toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain))
    throw new Error("AGENT_MAIL_DOMAIN must be a domain name such as agent.example.com");
  const inboundLocal = (
    env.AGENT_MAIL_INBOUND_LOCAL?.trim() || defaultAgentMailConfig.inboundLocal
  ).toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(inboundLocal))
    throw new Error("AGENT_MAIL_INBOUND_LOCAL must be a short lowercase local part");
  const maxRecipients =
    positiveInt(env.AGENT_MAIL_MAX_RECIPIENTS, "AGENT_MAIL_MAX_RECIPIENTS") ??
    defaultAgentMailConfig.maxRecipients;
  if (maxRecipients > 50) throw new Error("AGENT_MAIL_MAX_RECIPIENTS cannot exceed 50");
  const value: AgentMailConfig = {
    enabled: env.AGENT_MAIL_ENABLED === "true",
    domain,
    inboundLocal,
    fromMode,
    cfAccountId: env.CF_ACCOUNT_ID?.trim() || undefined,
    cfToken: env.CF_EMAIL_SENDING_TOKEN?.trim() || undefined,
    apiBase: (env.CF_API_BASE?.trim() || defaultAgentMailConfig.apiBase).replace(/\/+$/, ""),
    dailyPerUser:
      positiveInt(env.AGENT_MAIL_DAILY_PER_USER, "AGENT_MAIL_DAILY_PER_USER") ??
      defaultAgentMailConfig.dailyPerUser,
    dailyPerAgent:
      positiveInt(env.AGENT_MAIL_DAILY_PER_AGENT, "AGENT_MAIL_DAILY_PER_AGENT") ??
      defaultAgentMailConfig.dailyPerAgent,
    newRecipientsPerDay:
      positiveInt(env.AGENT_MAIL_NEW_RECIPIENTS_PER_DAY, "AGENT_MAIL_NEW_RECIPIENTS_PER_DAY") ??
      defaultAgentMailConfig.newRecipientsPerDay,
    maxRecipients,
    timeoutMs:
      positiveInt(env.AGENT_MAIL_TIMEOUT_MS, "AGENT_MAIL_TIMEOUT_MS") ??
      defaultAgentMailConfig.timeoutMs,
  };
  return value;
}

/** 单聊长对话压缩的默认阈值：超过即触发。 */
export const defaultHistoryCompactTriggerTokens = 48_000;
/** 单聊长对话压缩默认保留的最近原文 token 数，更早的轮次进摘要。 */
export const defaultHistoryCompactKeepTokens = 12_000;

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
  required(
    "CPK_INTELLIGENCE_API_KEY",
    intelligenceKeyRequiredMessage,
    config.intelligenceApiKey ?? "",
  );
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
  // 会话签名密钥：部署环境注入时优先使用，密钥不再依赖容器磁盘。长度下限是为了挡住
  // 误填的弱密钥（例如占位符）——密钥过短会让会话签名可被伪造。
  const sessionSigningKey = process.env.SESSION_SIGNING_KEY?.trim();
  if (sessionSigningKey && sessionSigningKey.length < 32)
    throw new Error(
      "SESSION_SIGNING_KEY must be at least 32 characters; generate one with `openssl rand -base64 32`",
    );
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
    intelligenceApiKey: required("CPK_INTELLIGENCE_API_KEY", intelligenceKeyRequiredMessage),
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
    sessionTtlMs: positiveInt(process.env.SESSION_TTL_MS, "SESSION_TTL_MS"),
    sessionSigningKey,
    allowedOrigins: (
      process.env.ALLOWED_ORIGINS ?? "http://localhost:8081,http://127.0.0.1:8081"
    ).split(","),
    // Proxy headers are only trusted when the deployment is known to sit behind a
    // proxy that sets them; otherwise a direct caller can spoof them.
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    allowPrivateOutboundUrls: process.env.ALLOW_PRIVATE_OUTBOUND_URLS === "true",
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
    agentMail: readAgentMailConfig(),
    connectorAgentScopeEnforced: process.env.CONNECTOR_AGENT_SCOPE_ENFORCED === "true",
  };
  if (
    mode === "live" &&
    config.agentMail?.enabled &&
    (!config.agentMail.cfAccountId || !config.agentMail.cfToken)
  )
    throw new Error("AGENT_MAIL_ENABLED=true requires CF_ACCOUNT_ID and CF_EMAIL_SENDING_TOKEN");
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
