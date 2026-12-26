import { createHash, randomBytes } from "node:crypto";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import { type ClaimResult, claimIdentity, findIdentity } from "./identity.ts";

/**
 * 微信登录适配：小程序、网站应用扫码、公众号 H5 三种入口共用一套身份。
 *
 * - 小程序端 `wx.login()` 拿到的 code → `jscode2session` 换 openid/unionid；
 * - 网站应用扫码 / 公众号 H5 → OAuth2 授权码换 openid/unionid；
 * 三条路最终都调用 `claimFromWechat()` 归一到同一套「账号 + 身份」模型，
 * owner 归属键优先 `unionid`（绑定同一开放平台账号后多端才共享），缺失才退回 `openid`。
 * AppSecret 只留在服务端，后续请求不再访问微信。
 */
const CODE2SESSION_URL = "https://api.weixin.qq.com/sns/jscode2session";
const ACCESS_TOKEN_URL = "https://api.weixin.qq.com/sns/oauth2/access_token";
const QR_CONNECT_URL = "https://open.weixin.qq.com/connect/qrconnect";
const OAUTH_AUTHORIZE_URL = "https://open.weixin.qq.com/connect/oauth2/authorize";
const REMOTE_TIMEOUT_MS = 10_000;
/** 授权 state 的有效期：够用户完成扫码/授权即可，过期即拒绝。 */
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** 身份映射与授权 state 记录和 sessions 一样挂在 system 命名空间下。 */
const SYSTEM_OWNER = "system";
/** 旧版小程序身份表；升级到通用 identity 后仅用于双读兜底。 */
const LEGACY_KIND = "wechat-identities";
const OAUTH_KIND = "wechat-oauth";

/** 旧版身份映射：id 即工作区 owner，等于 openid 的哈希而非 openid 本身。 */
export interface WechatIdentity {
  id: string;
  openid: string;
  unionid?: string;
  createdAt: number;
  lastLoginAt: number;
}

/** 一次微信授权流程的临时状态（web 扫码 / H5 授权）。 */
interface WechatOAuthState {
  id: string;
  mode: "web" | "h5";
  /** 授权完成后跳回的前端地址（已由调用方校验为可信来源）。 */
  redirect?: string;
  /** 携带的邀请码：授权回调完成后用于给邀请人发奖（见 invite.ts）。 */
  inviteCode?: string;
  expiresAt: number;
}

interface Code2SessionBody {
  openid?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

interface AccessTokenBody {
  access_token?: string;
  openid?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

export interface WechatAuthOptions {
  /** 小程序 AppID / AppSecret；配齐才启用小程序登录。 */
  appId?: string;
  appSecret?: string;
  /** 网站应用（或公众号）AppID / AppSecret；配齐才启用扫码 / H5 授权。 */
  webAppId?: string;
  webAppSecret?: string;
  /** 回调地址基址：授权回调固定为 `${publicUrl}/api/auth/wechat/callback`。 */
  publicUrl: string;
}

/** 旧版小程序 owner 派生：兼容历史用户，仍以它作为既有工作区标识。 */
export function wechatOwner(openid: string): string {
  return `wx_${createHash("sha256").update(openid).digest("hex").slice(0, 24)}`;
}

export class WechatAuth {
  constructor(
    private readonly options: WechatAuthOptions,
    private readonly db: Store,
  ) {}

  /** 小程序登录是否可用。 */
  miniProgramEnabled(): boolean {
    return Boolean(this.options.appId && this.options.appSecret);
  }

  /** 网站应用扫码 / 公众号 H5 授权是否可用。 */
  webEnabled(): boolean {
    return Boolean(this.options.webAppId && this.options.webAppSecret);
  }

  /** 微信小程序 code2session：用一次性 code 换 openid / unionid。 */
  private async code2Session(code: string): Promise<{ openid: string; unionid?: string }> {
    if (!this.options.appId || !this.options.appSecret)
      throw new AppError("WeChat mini program sign-in is not enabled", 400);
    const url = new URL(CODE2SESSION_URL);
    url.searchParams.set("appid", this.options.appId);
    url.searchParams.set("secret", this.options.appSecret);
    url.searchParams.set("js_code", code);
    url.searchParams.set("grant_type", "authorization_code");
    const body = await this.requestJson<Code2SessionBody>(url);
    if (body.errcode) throw this.apiError(body.errcode);
    if (!body.openid) throw new AppError("WeChat sign-in failed. Try again.", 502);
    return { openid: body.openid, ...(body.unionid ? { unionid: body.unionid } : {}) };
  }

  /** 微信 OAuth2 授权码换 openid / unionid（网站应用与公众号共用同一接口）。 */
  private async exchangeCode(code: string): Promise<{ openid: string; unionid?: string }> {
    if (!this.options.webAppId || !this.options.webAppSecret)
      throw new AppError("WeChat web sign-in is not enabled", 400);
    const url = new URL(ACCESS_TOKEN_URL);
    url.searchParams.set("appid", this.options.webAppId);
    url.searchParams.set("secret", this.options.webAppSecret);
    url.searchParams.set("code", code);
    url.searchParams.set("grant_type", "authorization_code");
    const body = await this.requestJson<AccessTokenBody>(url);
    if (body.errcode) throw this.apiError(body.errcode);
    if (!body.openid) throw new AppError("WeChat sign-in failed. Try again.", 502);
    return { openid: body.openid, ...(body.unionid ? { unionid: body.unionid } : {}) };
  }

  /** 统一的微信 HTTP 调用：超时、非 2xx、非法 JSON 都映射为带 HTTP 语义的 AppError。 */
  private async requestJson<T>(url: URL): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
    } catch {
      throw new AppError("Cannot reach WeChat sign-in. Try again shortly.", 503);
    }
    if (!response.ok) throw new AppError("WeChat sign-in failed. Try again.", 502);
    try {
      return (await response.json()) as T;
    } catch {
      throw new AppError("WeChat sign-in failed. Try again.", 502);
    }
  }

  /** 微信接口出错也返回 200，错误码在正文 errcode 里；这里映射为对应状态码。 */
  private apiError(errcode: number): AppError {
    if (errcode === 45011)
      return new AppError("Too many sign-in attempts. Try again in a minute.", 429);
    if (errcode === -1)
      return new AppError("WeChat sign-in is temporarily unavailable. Try again shortly.", 503);
    return new AppError("WeChat sign-in failed. Try again.", 401);
  }

  /** 小程序一键登录：一次性 code → 工作区会话。 */
  async login(code: string): Promise<ClaimResult> {
    const { openid, unionid } = await this.code2Session(code);
    return this.claimFromWechat(openid, unionid);
  }

  /**
   * 生成网站应用扫码 / 公众号 H5 的授权跳转地址，并把本次 state 落库。
   *
   * 回调地址固定为 `${publicUrl}/api/auth/wechat/callback`，需在微信开放平台/公众号后台登记。
   */
  async authorizeUrl(mode: "web" | "h5", redirect?: string, inviteCode?: string): Promise<string> {
    if (!this.webEnabled()) throw new AppError("WeChat web sign-in is not enabled", 400);
    const state = randomBytes(24).toString("base64url");
    const record: WechatOAuthState = {
      id: state,
      mode,
      ...(redirect ? { redirect } : {}),
      ...(inviteCode ? { inviteCode } : {}),
      expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
    };
    await this.db.put(SYSTEM_OWNER, OAUTH_KIND, record);
    const callback = `${this.options.publicUrl}/api/auth/wechat/callback`;
    const url = new URL(mode === "web" ? QR_CONNECT_URL : OAUTH_AUTHORIZE_URL);
    url.searchParams.set("appid", this.options.webAppId as string);
    url.searchParams.set("redirect_uri", callback);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", mode === "web" ? "snsapi_login" : "snsapi_base");
    url.searchParams.set("state", state);
    // 微信要求 URL 以 #wechat_redirect 结尾，否则在微信内打开会二次确认。
    return `${url.toString()}#wechat_redirect`;
  }

  /**
   * 处理微信授权回调：消费 state → 换身份 → 返回 owner。
   *
   * 不在这里签发会话：会话统一由 app.ts 用 `Auth.issue()` 签发，本方法只负责把
   * 授权结果翻译成 owner 与回跳地址。
   */
  async callback(
    stateId: string,
    code: string,
  ): Promise<{ owner: string; redirect?: string; inviteCode?: string }> {
    const state = await this.db.take<WechatOAuthState>(SYSTEM_OWNER, OAUTH_KIND, stateId);
    if (!state || state.expiresAt < Date.now())
      throw new AppError("WeChat sign-in expired. Try again from the login page.", 401);
    const { openid, unionid } = await this.exchangeCode(code);
    const claimed = await this.claimFromWechat(openid, unionid);
    return {
      owner: claimed.owner,
      ...(state.redirect ? { redirect: state.redirect } : {}),
      ...(state.inviteCode ? { inviteCode: state.inviteCode } : {}),
    };
  }

  /**
   * 归一到统一身份：owner 归属键优先 unionid，兼容迁移旧小程序身份表。
   *
   * 旧表双读兜底：升级前的小程序用户 owner 是 `wechatOwner(openid)`；这里若在新身份表里
   * 找不到，就按 unionid（再按 openid）查旧表，把老 owner 作为本账号 id 认领下来，
   * 保证升级后老用户仍进入原工作区、不搬数据。
   */
  private async claimFromWechat(openid: string, unionid?: string): Promise<ClaimResult> {
    const providerUserId = unionid ?? openid;
    const existing = await findIdentity(this.db, "wechat", providerUserId);
    if (existing) return claimIdentity(this.db, "wechat", providerUserId);
    const adopt = await this.legacyOwnerOf(openid, unionid);
    return claimIdentity(this.db, "wechat", providerUserId, adopt);
  }

  /** 在旧 `wechat-identities` 表里查历史 owner；按 unionid 优先，其次 openid。 */
  private async legacyOwnerOf(openid?: string, unionid?: string): Promise<string | undefined> {
    if (unionid) {
      const rows = await this.db.listByField<WechatIdentity>(
        SYSTEM_OWNER,
        LEGACY_KIND,
        "unionid",
        unionid,
      );
      if (rows[0]) return rows[0].id;
    }
    if (openid) {
      const legacy = await this.db.get<WechatIdentity>(
        SYSTEM_OWNER,
        LEGACY_KIND,
        wechatOwner(openid),
      );
      if (legacy) return legacy.id;
    }
    return undefined;
  }
}

/** 小程序或网站应用任一配齐即启用微信登录；都没配则返回 undefined，入口自动隐藏。 */
export function createWechatAuth(
  config: {
    wechatAppId?: string;
    wechatAppSecret?: string;
    wechatWebAppId?: string;
    wechatWebAppSecret?: string;
    publicUrl: string;
  },
  db: Store,
): WechatAuth | undefined {
  const mini = Boolean(config.wechatAppId && config.wechatAppSecret);
  const web = Boolean(config.wechatWebAppId && config.wechatWebAppSecret);
  if (!mini && !web) return undefined;
  return new WechatAuth(
    {
      appId: config.wechatAppId,
      appSecret: config.wechatAppSecret,
      webAppId: config.wechatWebAppId,
      webAppSecret: config.wechatWebAppSecret,
      publicUrl: config.publicUrl,
    },
    db,
  );
}
