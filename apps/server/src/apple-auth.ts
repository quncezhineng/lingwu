import { createPublicKey, type KeyObject, verify as verifySignature } from "node:crypto";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import { type ClaimResult, claimIdentity } from "./identity.ts";

/**
 * Apple 登录适配（Sign in with Apple）。
 *
 * iOS / Web 通过 SDK 拿到 `identityToken`——一个 Apple 用私钥 RS256 签名的 JWT。
 * 服务端用 Apple 公开的公钥（JWKS）验签，再校验签发方（iss）、受众（aud）与过期时间
 * （exp）；全部通过后取 `sub` 作为该用户在此登录方式下的稳定标识，归一到统一身份层。
 *
 * 两个关键点：
 * - **不能**用邮箱做账号归并键：Apple 只在首次授权时返回邮箱，且用户可以选择隐藏邮箱，
 *   邮箱也可能随账号变更；只有 `sub` 终身不变。
 * - 验签所需的公钥从 Apple 端点拉取并缓存，遇到未知 `kid`（Apple 轮换公钥）时强制刷新。
 */
const APPLE_KEYS_URL = "https://appleid.apple.com/auth/keys";
const APPLE_ISSUER = "https://appleid.apple.com";
const REMOTE_TIMEOUT_MS = 10_000;
/** Apple 公钥轮换很慢；缓存一小时，未知 kid 时再强制刷新一次即可。 */
const KEYS_TTL_MS = 60 * 60 * 1000;

/** Apple JWKS 里的一把 RSA 公钥（JWK 形式）。 */
interface AppleJwk {
  kty: string;
  kid: string;
  n: string;
  e: string;
  use?: string;
  alg?: string;
  // JWK 允许携带其它字段；索引签名让它可以原样交给 node:crypto 解析。
  [key: string]: unknown;
}

/** identityToken 里我们需要的 claims（其余字段忽略）。 */
interface AppleClaims {
  sub?: string;
  aud?: string | string[];
  iss?: string;
  exp?: number;
  email?: string;
}

/** identityToken 的头部。 */
interface AppleHeader {
  alg?: string;
  kid?: string;
}

export interface AppleSignInResult extends ClaimResult {
  /** Apple 首次授权时返回的邮箱（可能为空，或为 Apple 的隐私转发邮箱）。 */
  email?: string;
}

export interface AppleAuthOptions {
  /** 允许的受众：iOS 端为 App 的 Bundle ID，Web 端为 Service ID；可配置多个。 */
  clientIds: string[];
}

export class AppleAuth {
  private keys: AppleJwk[] = [];
  private keysFetchedAt = 0;
  constructor(
    private readonly options: AppleAuthOptions,
    private readonly db: Store,
  ) {}

  /**
   * 校验 Apple identityToken 并归一到统一身份。
   *
   * 任一环节不通过都抛 401（令牌结构、算法、签发方、受众、有效期、签名）；网络或 Apple
   * 服务异常抛 503。校验顺序从「纯本地校验」到「需要拉公钥的验签」，避免无谓的网络请求。
   */
  async verify(identityToken: string): Promise<AppleSignInResult> {
    const parts = identityToken.split(".");
    if (parts.length !== 3) throw new AppError("Apple sign-in token is malformed. Try again.", 401);
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = this.decodeJson<AppleHeader>(encodedHeader);
    if (header.alg !== "RS256" || !header.kid)
      throw new AppError("Apple sign-in token is malformed. Try again.", 401);
    const claims = this.decodeJson<AppleClaims>(encodedPayload);
    if (claims.iss !== APPLE_ISSUER)
      throw new AppError("Apple sign-in token is not issued by Apple.", 401);
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now())
      throw new AppError("Apple sign-in token has expired. Try again.", 401);
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (
      !audience.some((value) => Boolean(value) && this.options.clientIds.includes(value as string))
    )
      throw new AppError("Apple sign-in token is for a different app.", 401);
    if (!claims.sub) throw new AppError("Apple sign-in token has no subject.", 401);
    const key = await this.publicKey(header.kid);
    const valid = verifySignature(
      "RSA-SHA256",
      Buffer.from(`${encodedHeader}.${encodedPayload}`),
      key,
      Buffer.from(encodedSignature, "base64url"),
    );
    if (!valid) throw new AppError("Apple sign-in token signature is invalid.", 401);
    const claimed = await claimIdentity(this.db, "apple", claims.sub);
    return { ...claimed, ...(claims.email ? { email: claims.email } : {}) };
  }

  /** 解析 JWT 的某一段（base64url 编码的 JSON）；结构非法即 401。 */
  private decodeJson<T>(segment: string): T {
    try {
      return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as T;
    } catch {
      throw new AppError("Apple sign-in token is malformed. Try again.", 401);
    }
  }

  /** 按 kid 取公钥：命中缓存直接用；未命中或缓存过期则刷新 JWKS 后再查。 */
  private async publicKey(kid: string): Promise<KeyObject> {
    const cached = this.keys.find((key) => key.kid === kid);
    if (cached && Date.now() - this.keysFetchedAt < KEYS_TTL_MS)
      return createPublicKey({ key: cached, format: "jwk" });
    await this.refreshKeys();
    const key = this.keys.find((entry) => entry.kid === kid);
    if (!key) throw new AppError("Apple sign-in key is unavailable. Try again.", 401);
    return createPublicKey({ key, format: "jwk" });
  }

  /** 拉取 Apple 公钥集合（JWKS），异常统一映射为 503。 */
  private async refreshKeys(): Promise<void> {
    let response: Response;
    try {
      response = await fetch(APPLE_KEYS_URL, { signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
    } catch {
      throw new AppError("Cannot reach Apple sign-in. Try again shortly.", 503);
    }
    if (!response.ok)
      throw new AppError("Apple sign-in is temporarily unavailable. Try again shortly.", 503);
    let body: { keys?: AppleJwk[] } | null = null;
    try {
      body = (await response.json()) as { keys?: AppleJwk[] };
    } catch {
      body = null;
    }
    if (!body?.keys?.length)
      throw new AppError("Apple sign-in is temporarily unavailable. Try again shortly.", 503);
    this.keys = body.keys;
    this.keysFetchedAt = Date.now();
  }
}

/** 配置了 Apple 受众（Client ID）就启用 Apple 登录；否则返回 undefined，入口自动隐藏。 */
export function createAppleAuth(
  config: { appleClientId?: string },
  db: Store,
): AppleAuth | undefined {
  const clientIds = (config.appleClientId ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (clientIds.length === 0) return undefined;
  return new AppleAuth({ clientIds }, db);
}
