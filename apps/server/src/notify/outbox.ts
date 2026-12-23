/**
 * 出站投递：站内通知写成之后再外发，以及投递队列的重试与崩溃结算。
 *
 * 可靠性设计（与方案一致）：
 *   - 幂等键 = sha256(notificationId + connectionId)，用 `insertIfAbsent` 落库，同一通知对同一目标只投一次。
 *   - 先把 outbox 标成 `delivering` 并提交，再调用适配器；进程在发送途中退出后，
 *     启动时把残留 `delivering` 结算成 `outcome_unknown`，**不自动补发**。
 *   - 可重试失败回到 `pending` 并按指数退避；不可重试或超过次数标 `failed`。
 *   - 站内通知的写入结果不依赖投递结果：IM 失败不影响收件箱，也不回滚业务。
 */
import { createHash } from "node:crypto";
import type { AgentNotification } from "../../../../packages/domain/src/agent.ts";
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
import { backgroundFailure } from "../log.ts";
import { adapterFor, type NotifyAdapter, type NotifyFetch } from "./adapters.ts";
import type { NotifyService } from "./service.ts";
import {
  isConnectionConfigured,
  NOTIFY_OUTBOX_KIND,
  type NotifyConnection,
  type NotifyOutbox,
} from "./types.ts";

const POLL_MS = 5000;
const MAX_BACKOFF_MS = 60_000;

type Deps = {
  db: Store;
  config: Config;
  service: NotifyService;
  fetchImpl?: NotifyFetch;
  /** 单测替换适配器；默认按平台取真实适配器。 */
  adapterOf?: (platform: NotifyConnection["platform"]) => NotifyAdapter;
};

export class NotifyDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private stopping = false;

  constructor(private readonly deps: Deps) {}

  private get db(): Store {
    return this.deps.db;
  }

  private adapter(connection: NotifyConnection): NotifyAdapter {
    return this.deps.adapterOf?.(connection.platform) ?? adapterFor(connection.platform);
  }

  /** 站内通知写成之后的入口：解析默认连接 → 写 outbox → 异步投递。 */
  async dispatch(owner: string, notification: AgentNotification): Promise<void> {
    if (this.deps.config.notifyOutboundEnabled === false) return;
    const connection = await this.deps.service.defaultTarget(owner);
    if (!connection) return;
    const idempotencyKey = createHash("sha256")
      .update(`${notification.id}:${connection.id}`)
      .digest("hex");
    const value: NotifyOutbox = {
      id: idempotencyKey,
      notificationId: notification.id,
      connectionId: connection.id,
      kind: "notification",
      status: "pending",
      attemptCount: 0,
      maxAttempts: this.deps.config.notifyOutboxMaxAttempts ?? 3,
      title: notification.title,
      body: notification.body,
      createdAt: new Date().toISOString(),
    };
    // 同一站内通知对同一目标只投一次；去重未插入则不再外发。
    const inserted = await this.db.insertIfAbsent(owner, NOTIFY_OUTBOX_KIND, value);
    if (!inserted) return;
    void this.deliver(owner, idempotencyKey).catch((error) =>
      backgroundFailure("notify deliver", error),
    );
  }

  /** 测试发送：不写站内通知，直接跑一次真实投递并回传结果。 */
  async test(owner: string, platform: string): Promise<{ ok: boolean; error?: string }> {
    const connection = await this.deps.service.get(owner, platform);
    if (!connection || !isConnectionConfigured(connection))
      throw new AppError("请先完成通知连接配置", 422);
    const outcome = await this.adapter(connection).send(
      this.deps.service.openTarget(connection),
      { title: "灵悟测试消息", body: "这是一条来自灵悟的通知连接测试消息。" },
      this.deps.fetchImpl ?? ((url, init) => fetch(url, init)),
    );
    const at = new Date().toISOString();
    await this.deps.service.markTested(owner, platform, outcome.ok ? null : outcome.error, at);
    return outcome.ok ? { ok: true } : { ok: false, error: outcome.error };
  }

  /** 启动时结算：把上次进程残留的 `delivering` 标成 `outcome_unknown`，不自动补发。 */
  async settleInterrupted(): Promise<void> {
    const rows = await this.db.scanByStatuses<NotifyOutbox>(NOTIFY_OUTBOX_KIND, ["delivering"]);
    for (const { owner, value } of rows) {
      await this.db.compareAndSwap(
        owner,
        NOTIFY_OUTBOX_KIND,
        value.id,
        { status: "delivering" },
        {
          status: "outcome_unknown",
          lastError: "进程在发送途中退出，结果未知，不自动补发",
        },
      );
    }
  }

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(
      () => void this.tick().catch((error) => backgroundFailure("notify outbox tick", error)),
      POLL_MS,
    );
    void this.settleInterrupted()
      .then(() => this.tick())
      .catch((error) => backgroundFailure("notify outbox startup", error));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    while (this.ticking) await new Promise((resolve) => setTimeout(resolve, 10));
  }

  /** 重试队列：只拾取 `pending` 且退避到点的记录。 */
  async tick(): Promise<void> {
    if (this.stopping || this.ticking) return;
    this.ticking = true;
    try {
      const rows = await this.db.scanByStatuses<NotifyOutbox>(NOTIFY_OUTBOX_KIND, ["pending"]);
      for (const { owner, value } of rows) {
        if (value.nextAttemptAt && Date.parse(value.nextAttemptAt) > Date.now()) continue;
        await this.deliver(owner, value.id).catch((error) =>
          backgroundFailure("notify outbox deliver", error),
        );
      }
    } finally {
      this.ticking = false;
    }
  }

  /**
   * 投递一条 outbox。先 CAS 到 `delivering` 抢占（多进程只允许一个发送），
   * 再校验连接、解密目标、调用适配器，最后按结果落状态。
   */
  async deliver(owner: string, outboxId: string): Promise<void> {
    const row = await this.db.get<NotifyOutbox>(owner, NOTIFY_OUTBOX_KIND, outboxId);
    if (row?.status !== "pending") return;
    const claimed = await this.db.compareAndSwap<NotifyOutbox>(
      owner,
      NOTIFY_OUTBOX_KIND,
      outboxId,
      { status: "pending" },
      { status: "delivering", attemptCount: row.attemptCount + 1 },
    );
    if (!claimed) return;

    const connection = await this.deps.service.get(owner, claimed.connectionId);
    if (!connection || !isConnectionConfigured(connection)) {
      await this.fail(owner, claimed, "通知连接已断开或未配置");
      return;
    }
    // 业务通知要求连接处于启用状态；测试自行触发，不受开关限制。
    if (claimed.kind === "notification" && !connection.enabled) {
      await this.fail(owner, claimed, "连接已关闭");
      return;
    }

    let outcome: Awaited<ReturnType<NotifyAdapter["send"]>>;
    try {
      outcome = await this.adapter(connection).send(
        this.deps.service.openTarget(connection),
        { title: claimed.title, body: claimed.body },
        this.deps.fetchImpl ?? ((url, init) => fetch(url, init)),
      );
    } catch (error) {
      outcome = {
        ok: false,
        retryable: true,
        error: error instanceof Error ? error.message.slice(0, 200) : "投递失败",
      };
    }

    if (outcome.ok) {
      await this.db.compareAndSwap(
        owner,
        NOTIFY_OUTBOX_KIND,
        outboxId,
        { status: "delivering" },
        {
          status: "sent",
          sentAt: new Date().toISOString(),
        },
      );
      return;
    }

    const attempts = claimed.attemptCount;
    if (outcome.retryable && attempts < claimed.maxAttempts) {
      const backoff = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (attempts - 1));
      await this.db.compareAndSwap(
        owner,
        NOTIFY_OUTBOX_KIND,
        outboxId,
        { status: "delivering" },
        {
          status: "pending",
          nextAttemptAt: new Date(Date.now() + backoff).toISOString(),
          lastError: outcome.error,
        },
      );
      return;
    }
    await this.fail(owner, claimed, outcome.error);
  }

  private async fail(owner: string, row: NotifyOutbox, error: string): Promise<void> {
    await this.db.compareAndSwap(
      owner,
      NOTIFY_OUTBOX_KIND,
      row.id,
      { status: "delivering" },
      {
        status: "failed",
        lastError: error,
      },
    );
    await this.deps.service.recordError(owner, row.connectionId, error);
  }
}
