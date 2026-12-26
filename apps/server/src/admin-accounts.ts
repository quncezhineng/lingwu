/**
 * 后台账号体系：邮箱 + 密码 + 角色。
 *
 * 让运营/产品同学用「邮箱」登录意见反馈后台，并在后台里自助维护账号：
 * 添加管理员、添加普通用户、给任意账号重设密码、调整角色、删除账号。
 *
 * 为什么需要它：早先的后台只认部署时写死在环境变量里的单组账号密码，无法多人协作，
 * 也无法在不重启服务的情况下加人/改密。这里把账号持久化到统一的 `records` 表
 * （固定的 owner + kind，与真实用户命名空间隔离），账号数量与增删改都即时生效。
 *
 * 安全约定：
 *   - 密码只存 `scrypt` 派生值（`scrypt$<salt>$<hash>`），任何地方都不落明文、不外发；
 *   - 校验密码用定长比较，避免时序侧信道；
 *   - 邮箱统一小写去空白，天然去重（邮箱即主键）。
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";

/** 后台账号统一挂在这个 owner 下，避免与真实用户（Supabase uuid）命名空间冲突。 */
const ACCOUNTS_OWNER = "__admin__";
/** 后台账号记录的 kind。 */
const ACCOUNTS_KIND = "admin-user";

/** 角色：`admin` 能管理账号并查看反馈；`user` 只能查看反馈。 */
export type AdminRole = "admin" | "user";

/** 账号的持久化形态（含密码哈希，仅在服务端内部流转）。 */
export interface AdminAccount {
  /** 邮箱（小写），同时作为 records 主键。 */
  id: string;
  email: string;
  /** 展示用昵称，可空。 */
  name?: string;
  role: AdminRole;
  /** `scrypt$<saltHex>$<hashHex>`，绝不外发。 */
  password: string;
  created_at: string;
  updated_at: string;
}

/** 对外展示的账号视图：去掉密码。 */
export interface AdminAccountView {
  email: string;
  name?: string;
  role: AdminRole;
  created_at: string;
  updated_at: string;
}

/** 密码长度下限：太短容易被猜。 */
export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 200;
/** scrypt 派生长度。 */
const SCRYPT_KEYLEN = 64;

/** 邮箱格式校验：够用的宽松版（本地@域名.后缀），不求穷尽 RFC。 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

/** 邮箱规范化：去首尾空白 + 转小写。 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** 校验邮箱，非法时抛 400。 */
function assertEmail(email: string): void {
  if (!EMAIL_PATTERN.test(email))
    throw new AppError("请输入有效的邮箱地址。", 400, "invalid_email");
}

/** 校验密码长度，非法时抛 400。 */
function assertPassword(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH)
    throw new AppError(`密码至少 ${MIN_PASSWORD_LENGTH} 位。`, 400, "weak_password");
  if (password.length > MAX_PASSWORD_LENGTH) throw new AppError("密码过长。", 400, "weak_password");
}

/** 生成 `scrypt$<salt>$<hash>` 形式的密码摘要。 */
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

/** 定长比较校验密码；格式不符或长度不符一律视为不通过。 */
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  if (expected.length === 0) return false;
  const derived = await scrypt(password, salt, expected.length);
  return expected.length === derived.length && timingSafeEqual(expected, derived);
}

/** 把持久化账号转成对外视图（去掉密码）。 */
function toView(account: AdminAccount): AdminAccountView {
  return {
    email: account.email,
    ...(account.name ? { name: account.name } : {}),
    role: account.role,
    created_at: account.created_at,
    updated_at: account.updated_at,
  };
}

export interface CreateAccountInput {
  email: string;
  password: string;
  role: AdminRole;
  name?: string;
}

export class AdminAccountService {
  /** 初始管理员播种只跑一次后缓存，避免每个请求都去查库。 */
  private bootstrap?: Promise<void>;

  constructor(private readonly db: Store) {}

  /** 读取账号（含密码哈希），供会话校验内部使用。 */
  async findAccount(email: string): Promise<AdminAccount | null> {
    return this.db.get<AdminAccount>(ACCOUNTS_OWNER, ACCOUNTS_KIND, normalizeEmail(email));
  }

  /** 按邮箱取对外视图。 */
  async find(email: string): Promise<AdminAccountView | null> {
    const account = await this.findAccount(email);
    return account ? toView(account) : null;
  }

  /** 全部账号（不含密码），按创建时间倒序。 */
  async list(): Promise<AdminAccountView[]> {
    const accounts = await this.db.list<AdminAccount>(ACCOUNTS_OWNER, ACCOUNTS_KIND);
    return accounts.map(toView).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }

  /** 管理员数量，用于「不能删除/降级最后一个管理员」的保护。 */
  async adminCount(): Promise<number> {
    const accounts = await this.db.list<AdminAccount>(ACCOUNTS_OWNER, ACCOUNTS_KIND);
    return accounts.filter((account) => account.role === "admin").length;
  }

  /** 校验邮箱密码；成功返回账号（含哈希，供签发会话），失败返回 null。 */
  async verify(email: string, password: string): Promise<AdminAccount | null> {
    const account = await this.findAccount(email);
    if (!account) {
      // 账号不存在时也走一次哈希，抹平「存在 / 不存在」的耗时差。
      await hashPassword(password);
      return null;
    }
    return (await verifyPassword(password, account.password)) ? account : null;
  }

  /** 新建账号；邮箱已存在时抛 409。 */
  async create(input: CreateAccountInput): Promise<AdminAccountView> {
    const email = normalizeEmail(input.email);
    assertEmail(email);
    assertPassword(input.password);
    const at = new Date().toISOString();
    const name = input.name?.trim();
    const account: AdminAccount = {
      id: email,
      email,
      ...(name ? { name } : {}),
      role: input.role,
      password: await hashPassword(input.password),
      created_at: at,
      updated_at: at,
    };
    // `insertIfAbsent` 靠主键 (owner,kind,id) 冲突实现邮箱唯一性，并发下也安全。
    const created = await this.db.insertIfAbsent(ACCOUNTS_OWNER, ACCOUNTS_KIND, account);
    if (!created) throw new AppError("该邮箱已被使用。", 409, "email_taken");
    return toView(created);
  }

  /** 重设密码；改完旧会话全部失效（会话签名以密码摘要为密钥）。 */
  async setPassword(email: string, password: string): Promise<void> {
    assertPassword(password);
    const account = await this.findAccount(email);
    if (!account) throw new AppError("账号不存在。", 404, "not_found");
    account.password = await hashPassword(password);
    account.updated_at = new Date().toISOString();
    await this.db.put(ACCOUNTS_OWNER, ACCOUNTS_KIND, account);
  }

  /** 调整角色；把最后一个管理员降级为普通用户会被拒绝。 */
  async setRole(email: string, role: AdminRole): Promise<void> {
    if (role !== "admin" && role !== "user")
      throw new AppError("角色不合法。", 400, "invalid_role");
    const account = await this.findAccount(email);
    if (!account) throw new AppError("账号不存在。", 404, "not_found");
    if (account.role === role) return;
    if (account.role === "admin" && role === "user" && (await this.adminCount()) <= 1) {
      throw new AppError("至少要保留一个管理员。", 409, "last_admin");
    }
    account.role = role;
    account.updated_at = new Date().toISOString();
    await this.db.put(ACCOUNTS_OWNER, ACCOUNTS_KIND, account);
  }

  /** 删除账号；删除最后一个管理员会被拒绝。 */
  async remove(email: string): Promise<void> {
    const account = await this.findAccount(email);
    if (!account) throw new AppError("账号不存在。", 404, "not_found");
    if (account.role === "admin" && (await this.adminCount()) <= 1) {
      throw new AppError("至少要保留一个管理员。", 409, "last_admin");
    }
    await this.db.remove(ACCOUNTS_OWNER, ACCOUNTS_KIND, account.id);
  }

  /**
   * 用环境变量里的初始管理员播种：仅当库里一个账号都没有时创建。
   *
   * 这是「第一个管理员从哪来」的答案——部署时配置一次即可，之后所有账号都在后台里自助管理；
   * 已有账号时不做任何覆盖，避免把后台里改过的密码重置回环境变量值。
   */
  async ensureBootstrap(email?: string, password?: string): Promise<void> {
    if (!email || !password) return;
    this.bootstrap ??= this.bootstrapOnce(email, password);
    await this.bootstrap;
  }

  private async bootstrapOnce(email: string, password: string): Promise<void> {
    const existing = await this.db.list<AdminAccount>(ACCOUNTS_OWNER, ACCOUNTS_KIND);
    if (existing.length > 0) return;
    try {
      await this.create({ email, password, role: "admin", name: "初始管理员" });
    } catch (error) {
      // 并发下另一个请求已抢先创建：忽略「已存在」，其余错误照常抛出。
      if (!(error instanceof AppError) || error.code !== "email_taken") throw error;
    }
  }
}
