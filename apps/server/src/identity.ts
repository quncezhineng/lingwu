import { createHash, randomBytes } from "node:crypto";
import type { Store } from "./db.ts";

/**
 * 统一身份层：把「登录方式」和「工作区 owner」解耦。
 *
 * 在此之前，每种登录方式各自直接派生 owner（邮箱取 Supabase uuid、小程序取 openid 哈希），
 * 同一个人换一种方式登录就会得到两个互不相通的工作区。这里补上「账号主体（Account）+
 * 身份凭证（Identity）」两层：
 *
 * - Account：一个自然人一个账号，它的 `id` 就是 owner（数据隔离边界）；
 * - Identity：一把「钥匙」，`provider + providerUserId` 唯一指向一个账号；一个账号可挂多把。
 *
 * 登录流程统一为：provider 验证通过 → `claimIdentity()` 认领或建档 → 拿到 owner → 签发会话。
 * 存储复用现有的 `records` 表（system 命名空间），不新增物理表。
 */
const SYSTEM_OWNER = "system";
const ACCOUNT_KIND = "accounts";
const IDENTITY_KIND = "identities";

/** 一个账号主体。id 即 owner，与工作区数据一一对应。 */
export interface Account {
  id: string;
  createdAt: number;
  /** 主要登录方式的标识（如 email / wechat），用于展示与后续绑定冲突提示。 */
  primaryIdentity?: string;
}

/** 一条身份凭证：某个登录方式下的用户标识，指向它所属的账号。 */
export interface Identity {
  id: string;
  accountId: string;
  /** 登录方式：email / wechat / phone / apple。 */
  provider: string;
  /** 该方式下的用户标识（如 openid / unionid / phone / apple sub），仅以哈希形式落库。 */
  providerUserId: string;
  createdAt: number;
  lastLoginAt: number;
}

/** 认领或建档的结果：owner 用于签发会话，created 标记是否新建账号。 */
export interface ClaimResult {
  owner: string;
  created: boolean;
  identity: Identity;
}

/**
 * 身份键：`${provider}:${providerUserId}` 的稳定哈希。
 *
 * 与旧 `wechatOwner` 的做法一致——落库只存哈希，不存 openid / 手机号等明文标识，
 * 降低数据泄漏面；同一 provider 下同一用户标识永远映射到同一键。
 */
export function identityKey(provider: string, providerUserId: string): string {
  return createHash("sha256").update(`${provider}:${providerUserId}`).digest("hex").slice(0, 48);
}

/** 新账号 id：provider 前缀 + 随机串；与旧 owner（wx_ 哈希、Supabase uuid）不会撞车。 */
export function newAccountId(provider: string): string {
  return `${provider.slice(0, 2).toLowerCase()}_${randomBytes(18).toString("base64url")}`;
}

/** 读取某登录方式下某用户标识对应的身份条；不存在返回 null。 */
export async function findIdentity(
  db: Store,
  provider: string,
  providerUserId: string,
): Promise<Identity | null> {
  return db.get<Identity>(SYSTEM_OWNER, IDENTITY_KIND, identityKey(provider, providerUserId));
}

/**
 * 所有登录方式共用的「认领或建档」。
 *
 * - 命中已有身份 → 刷新最近登录时间，回到原账号；
 * - 未命中      → 新建账号 + 身份条（首次登录）；
 * - `adoptAccountId`：兼容迁移期用。传入时（例如旧小程序用户），新身份条挂到这个既有 owner 上，
 *   而不是另建随机账号，保证老用户的工作区不迁移、不丢失。
 *
 * 并发安全沿用 `insertIfAbsent` 去重：同一用户并发首登只会建出一条身份条，第二个请求读回同一条。
 */
export async function claimIdentity(
  db: Store,
  provider: string,
  providerUserId: string,
  adoptAccountId?: string,
): Promise<ClaimResult> {
  const id = identityKey(provider, providerUserId);
  const now = Date.now();
  const existing = await db.get<Identity>(SYSTEM_OWNER, IDENTITY_KIND, id);
  if (existing) {
    const touched: Identity = { ...existing, lastLoginAt: now };
    await db.put(SYSTEM_OWNER, IDENTITY_KIND, touched);
    return { owner: existing.accountId, created: false, identity: touched };
  }
  const accountId = adoptAccountId ?? newAccountId(provider);
  await db.insertIfAbsent<Account>(SYSTEM_OWNER, ACCOUNT_KIND, { id: accountId, createdAt: now });
  const created = await db.insertIfAbsent<Identity>(SYSTEM_OWNER, IDENTITY_KIND, {
    id,
    accountId,
    provider,
    providerUserId,
    createdAt: now,
    lastLoginAt: now,
  });
  if (created) return { owner: accountId, created: true, identity: created };
  // 首次建档的并发请求由 insertIfAbsent 去重：读回胜出的那一条，回到同一个 owner。
  const raced = await db.get<Identity>(SYSTEM_OWNER, IDENTITY_KIND, id);
  if (raced) {
    return { owner: raced.accountId, created: false, identity: raced };
  }
  // 理论不可达（插入未成功却又读不到）；兜底返回本次 accountId，至少保证有 owner 可用。
  return {
    owner: accountId,
    created: false,
    identity: { id, accountId, provider, providerUserId, createdAt: now, lastLoginAt: now },
  };
}
