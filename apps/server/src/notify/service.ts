/**
 * 通知连接的账户级配置：加密保存、脱敏读取、启用/默认/断开。
 *
 * 约束（与方案一致）：
 *   - 同一账号同一平台只保留一条；再次保存是更新，不是第二条。
 *   - 列表只回非密字段和「有没有密钥」，连 webhook 脱敏全文都不回。
 *   - 创建时默认关闭；未配置完成（缺 webhook）不允许启用。
 *   - 同一账号最多一条默认连接；已启用连接中若没有默认且只有一条，可视为默认；
 *     多条已启用却没有默认时，只保留站内通知，不按隐藏优先级偷偷挑一个。
 *   - 断开时同时清掉绑定、接收目标、密钥与未发出的队列。
 */
import type { Resolver } from "../../../../packages/integrations/src/public-url.ts";
import {
  PublicUrlError,
  validatePublicUrl,
} from "../../../../packages/integrations/src/public-url.ts";
import { decryptSecret, encryptSecret } from "../../../../packages/integrations/src/vault.ts";
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
import type { NotifyTarget } from "./adapters.ts";
import {
  isConnectionConfigured,
  NOTIFY_BINDING_KIND,
  NOTIFY_CONNECTION_KIND,
  NOTIFY_OUTBOX_KIND,
  type NotifyBinding,
  type NotifyConnection,
  type NotifyCredentials,
  type NotifyOutbox,
  type NotifyPlatform,
  platformMeta,
} from "./types.ts";

/** 回传界面的脱敏视图：只有非密元数据 + 「是否已配置」。 */
export interface PublicNotifyConnection {
  platform: NotifyPlatform;
  name: string;
  enabled: boolean;
  isDefault: boolean;
  configured: boolean;
  targetName?: string;
  hasSecret: boolean;
  /** 哪些凭据字段填过（只回布尔，不回值），供界面判断「留空 = 保留原值」。 */
  filled?: Record<string, boolean>;
  lastTestAt?: string;
  lastError?: string;
  updatedAt?: string;
}

export interface UpsertInput {
  /** 字段 key → 值；缺省或空串表示保留原值。 */
  credentials?: Record<string, string>;
  targetName?: string;
}

type Deps = { db: Store; config: Config; resolveHost?: Resolver };

function encryptionKey(config: Config): string {
  if (!config.encryptionKey) throw new AppError("TOKEN_ENCRYPTION_KEY is not configured", 503);
  return config.encryptionKey;
}

export class NotifyService {
  constructor(private readonly deps: Deps) {}

  private get db(): Store {
    return this.deps.db;
  }

  /** 列表：当前账号的全部通知连接（脱敏）。 */
  async list(owner: string): Promise<PublicNotifyConnection[]> {
    const rows = await this.db.list<NotifyConnection>(owner, NOTIFY_CONNECTION_KIND);
    return rows.map((row) => this.toPublic(row));
  }

  async get(owner: string, platform: string): Promise<NotifyConnection | null> {
    const meta = platformMeta(platform);
    if (!meta) return null;
    return this.db.get<NotifyConnection>(owner, NOTIFY_CONNECTION_KIND, meta.platform);
  }

  /**
   * 解析当前账号应外发的目标连接。
   * 没有已启用连接 → null；唯一一条已启用 → 视为默认；多条却无默认 → null（只保留站内通知）。
   */
  async defaultTarget(owner: string): Promise<NotifyConnection | null> {
    const rows = await this.db.list<NotifyConnection>(owner, NOTIFY_CONNECTION_KIND);
    const usable = rows.filter((row) => row.enabled && isConnectionConfigured(row));
    if (usable.length === 0) return null;
    const explicit = usable.find((row) => row.isDefault);
    if (explicit) return explicit;
    return usable.length === 1 ? (usable[0] ?? null) : null;
  }

  /** 创建或更新某平台配置。字段缺省或空串表示保持原值。 */
  async upsert(
    owner: string,
    platform: string,
    input: UpsertInput,
  ): Promise<PublicNotifyConnection> {
    const meta = platformMeta(platform);
    if (!meta) throw new AppError("不支持的通知平台", 404);
    encryptionKey(this.deps.config);
    const existing = await this.get(owner, meta.platform);

    // 先解密已有凭据作为底稿，再把本次提交的非空字段覆盖上去。
    const credentials: NotifyCredentials = existing ? this.open(existing) : {};
    const incoming = input.credentials ?? {};
    for (const field of meta.fields) {
      const raw = incoming[field.key];
      if (raw === undefined) continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      credentials[field.key] =
        field.key === meta.urlField ? await this.validateWebhook(meta.hosts, trimmed) : trimmed;
    }

    const missing = meta.fields.filter((field) => !field.optional && !credentials[field.key]);
    if (missing.length > 0) throw new AppError(`请填写${missing[0]?.label ?? "必填项"}`, 422);

    const filled: Record<string, boolean> = {};
    for (const field of meta.fields) if (credentials[field.key]) filled[field.key] = true;

    const now = new Date().toISOString();
    const value: NotifyConnection = {
      id: meta.platform,
      platform: meta.platform,
      enabled: existing?.enabled ?? false,
      isDefault: existing?.isDefault ?? false,
      config: {
        ...(input.targetName !== undefined
          ? { targetName: input.targetName.trim() || undefined }
          : existing?.config?.targetName
            ? { targetName: existing.config.targetName }
            : {}),
        credentials: filled,
      },
      secret: this.seal(credentials),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(existing?.lastTestAt ? { lastTestAt: existing.lastTestAt } : {}),
      ...(existing?.lastError ? { lastError: existing.lastError } : {}),
    };
    await this.db.put(owner, NOTIFY_CONNECTION_KIND, value);
    return this.toPublic(value);
  }

  /** 更新 `enabled` / `isDefault`。 */
  async patch(
    owner: string,
    platform: string,
    input: { enabled?: boolean; isDefault?: boolean },
  ): Promise<PublicNotifyConnection> {
    const existing = await this.get(owner, platform);
    if (!existing) throw new AppError("通知连接不存在", 404);
    const enabled = input.enabled ?? existing.enabled;
    if (enabled && !isConnectionConfigured(existing))
      throw new AppError("请先完成配置，再打开接收开关", 422);

    // 只有「显式要求成为默认」但不启用时才拒绝；关闭连接只是顺带清掉默认，不算冲突。
    if (input.isDefault === true && !enabled) throw new AppError("默认连接需要先启用", 422);
    let isDefault = enabled ? (input.isDefault ?? existing.isDefault) : false;

    const rows = await this.db.list<NotifyConnection>(owner, NOTIFY_CONNECTION_KIND);
    const others = rows.filter((row) => row.id !== existing.id);
    if (isDefault) {
      // 显式设为默认：取消其他默认，保证同一账号最多一条。
      await this.clearDefaults(owner, others);
    } else if (enabled) {
      // 第一条启用的连接自动成为默认；多条已启用却没有默认时只保留站内通知，不偷挑一个。
      const enabledOthers = others.filter((row) => row.enabled);
      if (enabledOthers.length === 0 && !others.some((row) => row.isDefault)) isDefault = true;
    }

    const value: NotifyConnection = {
      ...existing,
      enabled,
      isDefault,
      updatedAt: new Date().toISOString(),
    };
    await this.db.put(owner, NOTIFY_CONNECTION_KIND, value);
    return this.toPublic(value);
  }

  /** 断开：关闭启用、删绑定、清目标与密钥、取消默认、取消未发出的队列。 */
  async disconnect(owner: string, platform: string): Promise<PublicNotifyConnection> {
    const existing = await this.get(owner, platform);
    if (!existing) throw new AppError("通知连接不存在", 404);

    const bindings = await this.db.listByField<NotifyBinding>(
      owner,
      NOTIFY_BINDING_KIND,
      "connectionId",
      existing.id,
    );
    for (const binding of bindings) await this.db.remove(owner, NOTIFY_BINDING_KIND, binding.id);

    const outbox = await this.db
      .list<NotifyOutbox>(owner, NOTIFY_OUTBOX_KIND)
      .then((rows) => rows.filter((row) => row.connectionId === existing.id));
    for (const row of outbox) {
      if (row.status !== "pending" && row.status !== "delivering") continue;
      await this.db.compareAndSwap(
        owner,
        NOTIFY_OUTBOX_KIND,
        row.id,
        { status: row.status },
        {
          status: "failed",
          lastError: "连接已断开",
        },
      );
    }

    const value: NotifyConnection = {
      id: existing.id,
      platform: existing.platform,
      enabled: false,
      isDefault: false,
      config: {},
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    await this.db.put(owner, NOTIFY_CONNECTION_KIND, value);
    return this.toPublic(value);
  }

  /** 记录一次测试结果（可读原因，不含密钥、不含 webhook 全文）。 */
  async markTested(
    owner: string,
    platform: string,
    error: string | null,
    at: string,
  ): Promise<void> {
    const existing = await this.get(owner, platform);
    if (!existing) return;
    const value: NotifyConnection = {
      ...existing,
      updatedAt: existing.updatedAt,
      lastTestAt: at,
      lastError: error ?? undefined,
    };
    await this.db.put(owner, NOTIFY_CONNECTION_KIND, value);
  }

  /** 记录最近一次投递失败原因。 */
  async recordError(owner: string, platform: string, error: string): Promise<void> {
    const existing = await this.get(owner, platform);
    if (!existing) return;
    await this.db.put(owner, NOTIFY_CONNECTION_KIND, { ...existing, lastError: error });
  }

  /** 解密出投递目标；仅在发送瞬间调用。 */
  openTarget(connection: NotifyConnection): NotifyTarget {
    const credentials = this.open(connection);
    const meta = platformMeta(connection.platform);
    const missing = (meta?.fields ?? []).filter(
      (field) => !field.optional && !credentials[field.key],
    );
    if (missing.length > 0) throw new AppError("通知连接缺少必填配置", 422);
    return {
      platform: connection.platform,
      credentials,
      ...(connection.config?.targetName ? { targetName: connection.config.targetName } : {}),
    };
  }

  private clearDefaults(owner: string, rows: NotifyConnection[]): Promise<unknown> {
    return Promise.all(
      rows
        .filter((row) => row.isDefault)
        .map((row) => this.db.put(owner, NOTIFY_CONNECTION_KIND, { ...row, isDefault: false })),
    );
  }

  private toPublic(row: NotifyConnection): PublicNotifyConnection {
    const meta = platformMeta(row.platform);
    return {
      platform: row.platform,
      name: meta?.name ?? row.platform,
      enabled: row.enabled,
      isDefault: row.isDefault,
      configured: isConnectionConfigured(row),
      targetName: row.config?.targetName,
      hasSecret: Boolean(row.secret),
      filled: row.config?.credentials,
      lastTestAt: row.lastTestAt,
      lastError: row.lastError,
      updatedAt: row.updatedAt,
    };
  }

  private seal(credentials: NotifyCredentials): string {
    return encryptSecret(JSON.stringify(credentials), encryptionKey(this.deps.config));
  }

  private open(connection: NotifyConnection): NotifyCredentials {
    if (!connection.secret) return {};
    try {
      return JSON.parse(
        decryptSecret(connection.secret, encryptionKey(this.deps.config)),
      ) as NotifyCredentials;
    } catch {
      // 密钥轮换或数据损坏：按「未配置」处理，界面提示重新填写，不抛给列表接口。
      return {};
    }
  }

  /** 保存与发送前都做平台 host 允许名单 + 公网地址校验，拦 SSRF。 */
  private async validateWebhook(hosts: readonly string[], value: string): Promise<string> {
    let url: URL;
    try {
      const checked = await validatePublicUrl(value, {
        protocols: ["https:"],
        ports: ["443"],
        allowPrivate: this.deps.config.allowPrivateOutboundUrls,
        ...(this.deps.resolveHost ? { resolve: this.deps.resolveHost } : {}),
      });
      url = checked.url;
    } catch (error) {
      if (error instanceof PublicUrlError)
        throw new AppError("Webhook 必须是可以从公网访问的 https 地址", 422);
      throw error;
    }
    const host = url.hostname.replace(/\.$/, "").toLowerCase();
    if (!hosts.includes(host)) throw new AppError("Webhook 域名不是该平台官方地址", 422);
    return url.toString();
  }
}
