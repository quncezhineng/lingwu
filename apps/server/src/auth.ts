import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import { signJwt, verifyJwt } from "./jwt.ts";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * 签名链接的稳定窗口。
 *
 * 同一窗口内对同一路径重复签名会得到完全相同的 URL，浏览器与 RN Image 才能按 URL
 * 命中缓存；窗口末尾再往后留一个窗口，保证任何时刻签出的链接至少还有 7 天有效期。
 */
const SIGNED_URL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** 一条登录会话。id 即 JWT 的 jti，与令牌一一对应。 */
export interface SessionRecord {
  id: string;
  owner: string;
  email?: string;
  /** 登录设备的可读标识（User-Agent 摘要），用于多端管理页展示。 */
  device?: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  /** 被远程下线或主动退出后写入时间戳，该会话立即失效。 */
  revokedAt?: number;
}
export class Auth {
  /**
   * 同一会话在同一瞬间可能被多个并发请求校验（刷新页面时前端会并发发起一批请求）。
   *
   * 这里按 jti 复用「正在途中的那一次查询」，把这一批重复查询合成一次；查询一结束即释放，
   * 不做缓存，因此会话被远程下线后，下一个请求仍然会立刻读到最新状态。
   */
  private readonly inflightSessions = new Map<string, Promise<SessionRecord | null>>();
  constructor(
    private readonly db: Store,
    private readonly config: Config,
    private readonly signingKey: string,
  ) {}
  /** 会话有效期（毫秒），默认 7 天。 */
  private ttl() {
    return this.config.sessionTtlMs ?? 7 * 24 * 60 * 60 * 1000;
  }
  /**
   * 为指定 owner 签发登录会话。
   *
   * 返回一个标准 JWT（含 sub=owner、jti=会话 id、exp=过期时间），同时在
   * system/sessions 里落一条会话记录用于「多端列表」和「远程下线」。
   * owner 即工作区标识：账号体系下是 Supabase 用户 uuid，访问密钥模式下是固定的 local-user。
   */
  async issue(owner: string, email?: string, device?: string) {
    const jti = randomBytes(16).toString("base64url");
    const now = Date.now();
    const expiresAt = now + this.ttl();
    const record: SessionRecord = {
      id: jti,
      owner,
      email,
      device,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
    };
    await this.db.put("system", "sessions", record);
    const token = signJwt(
      {
        sub: owner,
        email,
        jti,
        iat: Math.floor(now / 1000),
        exp: Math.floor(expiresAt / 1000),
      },
      this.signingKey,
    );
    return { token, mode: this.config.mode, expiresAt, sessionId: jti };
  }
  /** 单一共享访问密钥模式：校验密钥后为固定 owner 签发会话。 */
  async session(accessKey?: string, device?: string) {
    if (
      this.config.mode === "live" &&
      (!accessKey ||
        !this.config.accessKey ||
        !timingSafeEqual(digest(accessKey), digest(this.config.accessKey)))
    )
      throw new AppError("Access key is incorrect", 401);
    return this.issue("local-user", undefined, device);
  }
  /** 读取会话记录：同一瞬间的并发请求共用同一次在途查询（见 inflightSessions）。 */
  private sessionRecord(jti: string): Promise<SessionRecord | null> {
    const existing = this.inflightSessions.get(jti);
    if (existing) return existing;
    const pending = this.db.get<SessionRecord>("system", "sessions", jti).finally(() => {
      this.inflightSessions.delete(jti);
    });
    this.inflightSessions.set(jti, pending);
    return pending;
  }
  /** 读取会话详情：先验 JWT 签名/过期，再查库确认会话未被撤销。 */
  async profile(authorization?: string) {
    if (!authorization?.startsWith("Bearer ")) throw new AppError("Sign in to LingWu", 401);
    const claims = verifyJwt(authorization.slice(7), this.signingKey);
    if (!claims) throw new AppError("Session expired. Sign in again.", 401);
    const session = await this.sessionRecord(claims.jti);
    if (!session || session.revokedAt || session.expiresAt < Date.now())
      throw new AppError("Session expired. Sign in again.", 401);
    return {
      owner: session.owner,
      email: session.email,
      expiresAt: session.expiresAt,
      sessionId: session.id,
    };
  }
  async owner(authorization?: string) {
    return (await this.profile(authorization)).owner;
  }
  /** 列出某个用户当前所有活跃会话，用于多端登录管理。 */
  async sessions(owner: string): Promise<SessionRecord[]> {
    const records = await this.db.listByField<SessionRecord>("system", "sessions", "owner", owner);
    return records.filter((s) => !s.revokedAt && s.expiresAt >= Date.now());
  }
  /** 远程下线某个会话；只能下线属于当前登录用户的会话。 */
  async revokeSession(owner: string, sessionId: string): Promise<boolean> {
    const session = await this.db.get<SessionRecord>("system", "sessions", sessionId);
    if (!session || session.owner !== owner) return false;
    await this.db.put("system", "sessions", { ...session, revokedAt: Date.now() });
    return true;
  }
  /** 退出登录：作废当前会话令牌。 */
  async revoke(authorization?: string) {
    if (!authorization?.startsWith("Bearer ")) return;
    const claims = verifyJwt(authorization.slice(7), this.signingKey);
    if (!claims) return;
    const session = await this.db.get<SessionRecord>("system", "sessions", claims.jti);
    if (session) await this.db.put("system", "sessions", { ...session, revokedAt: Date.now() });
  }
  /** 短链：浏览器控制台这类能操作会话的入口，泄漏风险高，保持 15 分钟。 */
  sign(owner: string, path: string) {
    return this.signUntil(owner, path, Date.now() + 15 * 60 * 1000);
  }
  /**
   * 稳定链接：同一窗口内对同一路径重复签名得到完全相同的 URL，文件内容才能按 URL
   * 命中浏览器 / RN Image 缓存；签名结果至少保留 7 天。
   */
  signCacheable(owner: string, path: string) {
    return this.signUntil(
      owner,
      path,
      (Math.floor(Date.now() / SIGNED_URL_WINDOW_MS) + 2) * SIGNED_URL_WINDOW_MS,
    );
  }
  private signUntil(owner: string, path: string, expiresAt: number) {
    const expires = String(expiresAt);
    const signature = createHmac("sha256", this.signingKey)
      .update(`${owner}\n${path}\n${expires}`)
      .digest("hex");
    return `${this.config.publicUrl}${path}?owner=${encodeURIComponent(owner)}&expires=${expires}&signature=${signature}`;
  }
  verify(url: URL) {
    const owner = url.searchParams.get("owner") ?? "";
    const expires = url.searchParams.get("expires") ?? "";
    const signature = url.searchParams.get("signature") ?? "";
    if (
      !owner ||
      !/^\d+$/.test(expires) ||
      Number(expires) < Date.now() ||
      !/^\w{64}$/.test(signature)
    )
      throw new AppError("Document link expired; refresh the workspace", 401);
    const expected = createHmac("sha256", this.signingKey)
      .update(`${owner}\n${url.pathname}\n${expires}`)
      .digest("hex");
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature)))
      throw new AppError("Invalid access link", 403);
    return owner;
  }
}
export async function createAuth(db: Store, config: Config) {
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  // 部署环境注入了密钥就直接用：会话不再绑定容器磁盘，实例重建、换盘或迁移都
  // 不会让已登录用户掉线（旧部署把密钥落在持久盘上，盘一重建所有人都被登出）。
  if (config.sessionSigningKey) return new Auth(db, config, config.sessionSigningKey);
  // 未注入时退回磁盘：首次启动生成一次，之后并发启动共用同一份，保证签名一致。
  const path = join(config.dataDir, "session-signing-key");
  let key: string;
  try {
    key = await readFile(path, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    key = randomBytes(32).toString("base64");
    const temporary = `${path}.${randomBytes(16).toString("hex")}.tmp`;
    await writeFile(temporary, key, { mode: 0o600, flag: "wx" });
    try {
      // Publish only complete bytes, without replacing another process's key.
      await link(temporary, path);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      key = await readFile(path, "utf8");
    } finally {
      await unlink(temporary);
    }
  }
  return new Auth(db, config, key);
}
