import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import { type ClaimResult, claimIdentity, identityKey } from "./identity.ts";

/**
 * 手机号验证码登录：自建短信通道（阿里云短信 SendSms），对齐 WechatAuth 的范式。
 *
 * 设计上刻意不走 Supabase Phone——它默认经 Twilio 海外网关，国内到达率不稳定；
 * 这里直接调阿里云短信，签名走官方的 RPC 签名（SignatureVersion 1.0 / HMAC-SHA1），
 * 不引入 SDK 依赖。
 *
 * 流程：`request(phone)` 生成 6 位验证码 → 调阿里云发短信 → 验证码落 `records`
 * （5 分钟过期、同号 60 秒一次 / 每小时上限）；`verify(phone, code)` 校验通过后
 * 调用统一的 `claimIdentity(db, "phone", phone)` 认领或建档，返回 owner 供签发会话。
 * 手机号只以哈希形式落库（复用 identityKey），不存明文号码。
 */
const SMS_ENDPOINT = "https://dysmsapi.aliyuncs.com/";
const SMS_ACTION = "SendSms";
const SMS_VERSION = "2017-05-25";
const SMS_FORMAT = "JSON";
const SMS_SIGNATURE_METHOD = "HMAC-SHA1";
const SMS_SIGNATURE_VERSION = "1.0";
const REMOTE_TIMEOUT_MS = 10_000;
/** 验证码有效期：5 分钟。 */
const CODE_TTL_MS = 5 * 60 * 1000;
/** 同一手机号两次发送的最小间隔：60 秒。 */
const RESEND_INTERVAL_MS = 60 * 1000;
/** 同一手机号每小时最多发送次数。 */
const MAX_SENDS_PER_HOUR = 5;
/** 同一验证码最多允许校验失败的次数，超过后作废、需重新获取。 */
const MAX_VERIFY_ATTEMPTS = 5;
/** 验证码记录挂在 system 命名空间，和会话、身份表一致。 */
const SYSTEM_OWNER = "system";
const CODE_KIND = "sms-codes";

/** 一条手机验证码记录：id 是手机号的哈希键，不落明文号码。 */
interface SmsCodeRecord {
  id: string;
  /** 6 位数字验证码；验证成功或作废后置空。 */
  code: string;
  expiresAt: number;
  /** 已失败的校验次数。 */
  attempts: number;
  /** 最近一次发送时间，用于 60 秒重发间隔。 */
  sentAt: number;
  /** 最近 1 小时的发送时间戳，用于每小时上限。 */
  history: number[];
}

/** 阿里云 SendSms 的响应结构（只取用得到的字段；`Code === "OK"` 表示成功）。 */
interface AliyunSmsResponse {
  Code?: string;
  Message?: string;
  RequestId?: string;
  BizId?: string;
}

export interface SmsAuthOptions {
  /** 阿里云 AccessKeyId。 */
  accessKeyId: string;
  /** 阿里云 AccessKeySecret。 */
  accessKeySecret: string;
  /** 已报备的短信签名名称。 */
  signName: string;
  /** 已报备的验证码模板 Code（形如 SMS_1234567）。 */
  templateCode: string;
  /** 短信服务地域 RegionId，默认 cn-hangzhou。 */
  region: string;
}

/** 把用户输入的手机号归一为 E.164（国内默认补 +86）；非法号码直接拒绝。 */
export function normalizePhone(input: string): string {
  const compact = input.replace(/[\s-]/g, "");
  if (/^\+\d{6,15}$/.test(compact)) return compact;
  if (/^1\d{10}$/.test(compact)) return `+86${compact}`;
  if (/^86\d{11}$/.test(compact)) return `+${compact}`;
  throw new AppError("Enter a valid phone number.", 400);
}

/** 阿里云国内短信要求 11 位纯数字；国际/港澳台号码保留 `+` 前缀。 */
function toAliyunNumber(normalized: string): string {
  return normalized.startsWith("+86") ? normalized.slice(3) : normalized;
}

/** 阿里云 RPC 签名要求的百分号编码：空格转 %20、`*` 转 %2A、`~` 保持原样。 */
function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/\+/g, "%20").replace(/\*/g, "%2A").replace(/%7E/g, "~");
}

/** 定长比较验证码，避免逐字符短路比较带来的时序差异。 */
function sameCode(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** 阿里云短信错误码映射为带 HTTP 语义的 AppError。 */
function smsApiError(code: string): AppError {
  if (code.startsWith("isv.BUSINESS_LIMIT_CONTROL"))
    return new AppError("Too many verification codes requested for this number.", 429);
  if (code === "isv.DAY_LIMIT_CONTROL" || code === "isv.MONTH_LIMIT_CONTROL")
    return new AppError("Too many verification codes requested for this number.", 429);
  if (code === "isv.MOBILE_NUMBER_ILLEGAL")
    return new AppError("This phone number cannot receive verification codes.", 400);
  if (
    code === "isv.SMS_SIGNATURE_ILLEGAL" ||
    code === "isv.SIGN_NAME_ILLEGAL" ||
    code === "isv.SMS_TEMPLATE_ILLEGAL" ||
    code === "isv.TEMPLATE_MISSING_PARAMETERS"
  )
    return new AppError("SMS sign-in is not configured correctly. Contact the administrator.", 502);
  if (
    code === "isv.OUT_OF_SERVICE" ||
    code === "isv.AMOUNT_NOT_ENOUGH" ||
    code === "isv.ACCOUNT_ABNORMAL" ||
    code.startsWith("isp.") ||
    code.startsWith("InvalidAccessKeyId") ||
    code.startsWith("SignatureDoesNotMatch") ||
    code.startsWith("InvalidTimeStamp") ||
    code.startsWith("Forbidden")
  )
    return new AppError("SMS sign-in is temporarily unavailable. Try again shortly.", 503);
  return new AppError("Could not send the verification code. Try again.", 502);
}

export class SmsAuth {
  constructor(
    private readonly options: SmsAuthOptions,
    private readonly db: Store,
  ) {}

  /** 生成 6 位数字验证码（不足补前导零）。 */
  private newCode(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, "0");
  }

  /**
   * 计算阿里云 RPC 签名（SignatureVersion 1.0 / HMAC-SHA1）。
   *
   * 步骤与官方文档一致：请求参数（除 Signature 外）按 key 字典序排序 → 构造规范化
   * 查询串（`percentEncode(key)=percentEncode(value)` 以 `&` 连接）→ 拼 StringToSign
   * （`POST&%2F&<规范化查询串>`）→ 以 `AccessKeySecret&` 为密钥做 HMAC-SHA1 再 Base64。
   */
  private sign(params: Record<string, string>): string {
    const canonicalizedQuery = Object.keys(params)
      .sort()
      .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
      .join("&");
    const stringToSign = `POST&${percentEncode("/")}&${percentEncode(canonicalizedQuery)}`;
    return createHmac("sha1", `${this.options.accessKeySecret}&`)
      .update(stringToSign)
      .digest("base64");
  }

  /** 调用阿里云 SendSms 发送验证码；网络或业务错误统一映射为 AppError。 */
  private async sendCode(phone: string, code: string): Promise<void> {
    const params: Record<string, string> = {
      AccessKeyId: this.options.accessKeyId,
      Action: SMS_ACTION,
      Format: SMS_FORMAT,
      PhoneNumbers: toAliyunNumber(phone),
      RegionId: this.options.region,
      SignName: this.options.signName,
      SignatureMethod: SMS_SIGNATURE_METHOD,
      SignatureNonce: randomUUID(),
      SignatureVersion: SMS_SIGNATURE_VERSION,
      TemplateCode: this.options.templateCode,
      TemplateParam: JSON.stringify({ code }),
      Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      Version: SMS_VERSION,
    };
    params.Signature = this.sign(params);
    const body = Object.keys(params)
      .sort()
      .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
      .join("&");
    let response: Response;
    try {
      response = await fetch(SMS_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      });
    } catch {
      throw new AppError("Cannot reach SMS sign-in. Try again shortly.", 503);
    }
    let payload: AliyunSmsResponse;
    try {
      payload = (await response.json()) as AliyunSmsResponse;
    } catch {
      throw new AppError("Could not send the verification code. Try again.", 502);
    }
    // 阿里云成功返回 `Code === "OK"`；其余（含签名 / 鉴权类错误）一律按错误码映射。
    if (payload.Code && payload.Code !== "OK") throw smsApiError(payload.Code);
    if (!response.ok) throw new AppError("Could not send the verification code. Try again.", 502);
  }

  /** 请求发送验证码：先过频率限制，发送成功后才落库，避免短信未发出却占用有效期。 */
  async request(phone: string): Promise<void> {
    const normalized = normalizePhone(phone);
    const key = identityKey("phone", normalized);
    const now = Date.now();
    const existing = await this.db.get<SmsCodeRecord>(SYSTEM_OWNER, CODE_KIND, key);
    if (existing && now - existing.sentAt < RESEND_INTERVAL_MS)
      throw new AppError("Please wait a minute before requesting another code.", 429);
    const history = (existing?.history ?? []).filter((at) => now - at < 60 * 60 * 1000);
    if (history.length >= MAX_SENDS_PER_HOUR)
      throw new AppError("Too many verification codes for this number. Try again later.", 429);
    const code = this.newCode();
    await this.sendCode(normalized, code);
    const record: SmsCodeRecord = {
      id: key,
      code,
      expiresAt: now + CODE_TTL_MS,
      attempts: 0,
      sentAt: now,
      history: [...history, now],
    };
    await this.db.put(SYSTEM_OWNER, CODE_KIND, record);
  }

  /**
   * 校验验证码并登录：通过后立即消费验证码（防重放），再归一到统一身份。
   * 未注册手机号首次登录会自动建档，返回的 owner 用于签发会话。
   */
  async verify(phone: string, code: string): Promise<ClaimResult> {
    const normalized = normalizePhone(phone);
    const key = identityKey("phone", normalized);
    const now = Date.now();
    const record = await this.db.get<SmsCodeRecord>(SYSTEM_OWNER, CODE_KIND, key);
    if (!record?.code || record.expiresAt < now)
      throw new AppError("The verification code has expired. Request a new one.", 401);
    if (!sameCode(record.code, code)) {
      const attempts = record.attempts + 1;
      const spent = attempts >= MAX_VERIFY_ATTEMPTS;
      await this.db.put(SYSTEM_OWNER, CODE_KIND, {
        ...record,
        code: spent ? "" : record.code,
        expiresAt: spent ? 0 : record.expiresAt,
        attempts,
      });
      throw new AppError(
        spent
          ? "Too many incorrect codes. Request a new one."
          : "That verification code is incorrect.",
        401,
      );
    }
    await this.db.put(SYSTEM_OWNER, CODE_KIND, { ...record, code: "", expiresAt: 0, attempts: 0 });
    return claimIdentity(this.db, "phone", normalized);
  }
}

/** 配置为 aliyun 且密钥齐全才启用手机号登录；否则返回 undefined，入口自动隐藏。 */
export function createSmsAuth(
  config: {
    smsProvider?: string;
    smsAccessKey?: string;
    smsAccessSecret?: string;
    smsSignName?: string;
    smsTemplateCode?: string;
    smsRegion?: string;
  },
  db: Store,
): SmsAuth | undefined {
  if (config.smsProvider !== "aliyun") return undefined;
  const { smsAccessKey, smsAccessSecret, smsSignName, smsTemplateCode } = config;
  if (!smsAccessKey || !smsAccessSecret || !smsSignName || !smsTemplateCode) return undefined;
  return new SmsAuth(
    {
      accessKeyId: smsAccessKey,
      accessKeySecret: smsAccessSecret,
      signName: smsSignName,
      templateCode: smsTemplateCode,
      region: config.smsRegion ?? "cn-hangzhou",
    },
    db,
  );
}
