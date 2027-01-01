import { randomUUID } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "../../../packages/integrations/src/vault.ts";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";

/**
 * 凭据保险箱：面向电脑/桌面登录态的机密托管。
 *
 * 设计要点（对齐 COMPUTER.md 与既有的 Google/connectors/notify 凭据模式）：
 * - 底层复用 `packages/integrations/src/vault.ts` 的 AES-256-GCM 版本化信封，
 *   主密钥为 `TOKEN_ENCRYPTION_KEY`（32 字节 base64），与 Google OAuth 等一致。
 * - 按 owner 隔离，存到通用 `records` 的 `credential-vault` kind，明文只以加密信封落库。
 * - 列表与读取元数据不返回明文；`reveal()` 只在「已经过用户审批的使用」调用点解密，
 *   且该调用点必须由调用方先完成审批（见 `use_credential` 审核工具）。
 * - 所有写入/撤销/揭示都落 `activity` 审计，可追溯。
 */

/** 单条托管凭据的公开元数据（不含任何明文/密文）。 */
export interface CredentialInfo {
  id: string;
  name: string;
  /** 描述用途或目标站点，供审批时展示。 */
  label: string;
  /** 登录用户名或邮箱（可选）；同为可见元数据，用来区分同一站点的多个账号。 */
  username?: string;
  createdAt: string;
  /** 密文存在但只读元数据不暴露它。 */
  hasSecret: boolean;
}

/** 落库记录：密文信封 + 元数据。 */
interface CredentialRecord {
  id: string;
  name: string;
  label: string;
  /** 登录用户名/邮箱（可选），与 name/label 一样是明文元数据，不是机密。 */
  username?: string;
  /** 加密信封（encryptSecret 输出），绝不落明文。 */
  secret: string;
  createdAt: string;
  updatedAt: string;
}

const nameSchema = z.string().trim().min(1).max(80);
const labelSchema = z.string().trim().min(1).max(200);
/** 用户名/邮箱可选：留空即不存，不强制填写。 */
const usernameSchema = z.string().trim().max(200).optional();
const secretSchema = z.string().min(1).max(16_000);

export class CredentialVaultService {
  private readonly kind = "credential-vault";
  constructor(
    private readonly db: Store,
    private readonly config: Config,
  ) {}

  private key(): string {
    if (!this.config.encryptionKey)
      throw new AppError(
        "TOKEN_ENCRYPTION_KEY is not configured; credentials cannot be stored securely",
        503,
      );
    return this.config.encryptionKey;
  }

  private async audit(owner: string, detail: string, status: string) {
    await this.db.put(owner, "activity", {
      id: randomUUID(),
      title: "Credential vault",
      detail,
      date: new Date().toISOString(),
      status,
    });
  }

  /** 加密存入一条凭据，返回不含明文的元数据。 */
  async store(
    owner: string,
    raw: { name: string; label: string; secret: string; username?: string },
  ): Promise<CredentialInfo> {
    const name = nameSchema.parse(raw.name);
    const label = labelSchema.parse(raw.label);
    const username = usernameSchema.parse(raw.username);
    const secret = secretSchema.parse(raw.secret);
    const key = this.key();
    const id = randomUUID();
    const now = new Date().toISOString();
    const record: CredentialRecord = {
      id,
      name,
      label,
      // 用户名留空就不写这个键，避免落库出现空字符串。
      ...(username ? { username } : {}),
      secret: encryptSecret(secret, key),
      createdAt: now,
      updatedAt: now,
    };
    await this.db.put(owner, this.kind, record);
    await this.audit(owner, `Stored credential “${name}”`, "succeeded");
    return toInfo(record);
  }

  /** 列出该 owner 的全部凭据元数据（不含明文/密文）。 */
  async list(owner: string): Promise<CredentialInfo[]> {
    const records = await this.db.list<CredentialRecord>(owner, this.kind);
    return records.map(toInfo);
  }

  /** 揭示明文。仅供「已经过审批」的调用点使用；调用方必须先完成审批。 */
  async reveal(owner: string, id: string): Promise<string> {
    const record = await this.db.get<CredentialRecord>(owner, this.kind, id);
    if (!record) throw new AppError("Credential not found", 404);
    await this.audit(
      owner,
      `Revealed credential “${record.name}” for an approved use`,
      "succeeded",
    );
    return decryptSecret(record.secret, this.key());
  }

  /** 撤销（删除）一条凭据并审计。 */
  async revoke(owner: string, id: string): Promise<void> {
    const record = await this.db.get<CredentialRecord>(owner, this.kind, id);
    if (!record) throw new AppError("Credential not found", 404);
    await this.db.remove(owner, this.kind, id);
    await this.audit(owner, `Revoked credential “${record.name}”`, "succeeded");
  }
}

function toInfo(record: CredentialRecord): CredentialInfo {
  return {
    id: record.id,
    name: record.name,
    label: record.label,
    ...(record.username ? { username: record.username } : {}),
    createdAt: record.createdAt,
    hasSecret: Boolean(record.secret),
  };
}
