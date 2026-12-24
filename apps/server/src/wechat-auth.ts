import { createHash } from "node:crypto";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";

/**
 * 微信小程序登录适配。
 *
 * 小程序端 `wx.login()` 拿到的一次性 code 在服务端换 openid（jscode2session），
 * 以 openid 的哈希作为工作区 owner 签发灵悟自己的会话令牌。AppSecret 只留在服务端，
 * 后续请求不再访问微信。
 */
const CODE2SESSION_URL = "https://api.weixin.qq.com/sns/jscode2session";
const REMOTE_TIMEOUT_MS = 10_000;
/** 身份映射记录与 sessions / oauth 等全局记录一样挂在 system 命名空间下。 */
const SYSTEM_OWNER = "system";
const IDENTITY_KIND = "wechat-identities";

/** 一条微信身份映射：id 即工作区 owner，等于 openid 的哈希而非 openid 本身。 */
export interface WechatIdentity {
  id: string;
  openid: string;
  unionid?: string;
  createdAt: number;
  lastLoginAt: number;
}

interface Code2SessionBody {
  openid?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

/** 同一微信用户永远映射到同一工作区，又不把 openid 暴露为数据记录的 owner 键。 */
export function wechatOwner(openid: string): string {
  return `wx_${createHash("sha256").update(openid).digest("hex").slice(0, 24)}`;
}

export class WechatAuth {
  constructor(
    private readonly appId: string,
    private readonly appSecret: string,
    private readonly db: Store,
  ) {}

  private async code2Session(code: string): Promise<{ openid: string; unionid?: string }> {
    const url = new URL(CODE2SESSION_URL);
    url.searchParams.set("appid", this.appId);
    url.searchParams.set("secret", this.appSecret);
    url.searchParams.set("js_code", code);
    url.searchParams.set("grant_type", "authorization_code");
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
    } catch {
      throw new AppError("Cannot reach WeChat sign-in. Try again shortly.", 503);
    }
    if (!response.ok) throw new AppError("WeChat sign-in failed. Try again.", 502);
    let body: Code2SessionBody;
    try {
      body = (await response.json()) as Code2SessionBody;
    } catch {
      throw new AppError("WeChat sign-in failed. Try again.", 502);
    }
    // 微信接口出错也返回 200，错误码在正文 errcode 里。
    if (body.errcode) {
      if (body.errcode === 45011)
        throw new AppError("Too many sign-in attempts. Try again in a minute.", 429);
      if (body.errcode === -1)
        throw new AppError("WeChat sign-in is temporarily unavailable. Try again shortly.", 503);
      throw new AppError("WeChat sign-in failed. Try again.", 401);
    }
    if (!body.openid) throw new AppError("WeChat sign-in failed. Try again.", 502);
    return { openid: body.openid, ...(body.unionid ? { unionid: body.unionid } : {}) };
  }

  /** 一次性 code 登录：首次建档，之后复用同一工作区并刷新最近登录时间。 */
  async login(code: string): Promise<WechatIdentity> {
    const { openid, unionid } = await this.code2Session(code);
    const id = wechatOwner(openid);
    const now = Date.now();
    const created = await this.db.insertIfAbsent<WechatIdentity>(SYSTEM_OWNER, IDENTITY_KIND, {
      id,
      openid,
      ...(unionid ? { unionid } : {}),
      createdAt: now,
      lastLoginAt: now,
    });
    if (created) return created;
    // 首次建档的并发请求由 insertIfAbsent 去重；命中已有记录时只刷新最近登录时间。
    const existing = await this.db.get<WechatIdentity>(SYSTEM_OWNER, IDENTITY_KIND, id);
    const next: WechatIdentity = {
      ...(existing ?? { id, openid, ...(unionid ? { unionid } : {}), createdAt: now }),
      lastLoginAt: now,
    };
    await this.db.put(SYSTEM_OWNER, IDENTITY_KIND, next);
    return next;
  }
}

/** 配齐 WECHAT_APP_ID / WECHAT_APP_SECRET 时启用微信登录；否则返回 undefined。 */
export function createWechatAuth(config: Config, db: Store): WechatAuth | undefined {
  const { wechatAppId, wechatAppSecret } = config;
  if (!wechatAppId || !wechatAppSecret) return undefined;
  return new WechatAuth(wechatAppId, wechatAppSecret, db);
}
