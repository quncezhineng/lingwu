import { randomUUID } from "node:crypto";
import {
  type AgentTask,
  type RunEvent,
  TASK_MAX_REENTRIES,
} from "../../../../packages/domain/src/agent.ts";
import type { Store } from "../db.ts";
import { backgroundFailure } from "../log.ts";

export class LostLeaseError extends Error {
  constructor() {
    super("Task was paused, cancelled or taken over by another worker");
    this.name = "LostLeaseError";
  }
}
/**
 * 轮询只需要的调度字段。
 *
 * 任务正文里 `evidence` 等字段可能接近 1MB；每秒把整行搬回来，单条常驻的
 * scheduled / waiting_approval 任务就能产生约 67GB/天的数据库出网量。轮询阶段
 * 只投影这些字段，真正要执行时才按 id 取完整任务。
 */
type TaskQueueEntry = Pick<
  AgentTask,
  | "id"
  | "status"
  | "enqueuedAt"
  | "createdAt"
  | "nextRunAt"
  | "leaseId"
  | "leaseUntil"
  | "actionId"
  | "attempts"
  | "threadId"
  | "assignedAgent"
  | "deadlineAt"
>;
const QUEUE_FIELDS: (keyof TaskQueueEntry)[] = [
  "id",
  "status",
  "enqueuedAt",
  "createdAt",
  "nextRunAt",
  "leaseId",
  "leaseUntil",
  "actionId",
  "attempts",
  "threadId",
  "assignedAgent",
  "deadlineAt",
];

/** One execution identity per Agent; legacy unassigned tasks retain global FIFO behavior. */
function agentExecutionKey(task: Pick<AgentTask, "threadId" | "assignedAgent">): string {
  if (task.threadId) return `thread:${task.threadId}`;
  if (task.assignedAgent) return `agent:${task.assignedAgent}`;
  return "";
}

export interface TaskContext {
  signal: AbortSignal;
  guard(): Promise<void>;
  checkpoint(patch: Partial<AgentTask>): Promise<AgentTask>;
  event(kind: RunEvent["kind"], title: string, detail?: string): Promise<void>;
}
export type TaskHandler = (
  owner: string,
  task: AgentTask,
  context: TaskContext,
) => Promise<Partial<AgentTask>>;
export class TaskWorker {
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private stopping = false;
  private active = new Map<string, AbortController>();
  // Tasks this worker has started and not yet settled, including ones still being claimed.
  private inFlight = new Set<string>();
  // A single Agent never executes two tasks at once; other Agents can still use free slots.
  private activeAgentKeys = new Set<string>();
  lastTickAt?: string;
  /**
   * worker 只关心处于活跃状态的任务：
   * - queued：等待执行
   * - scheduled：到点后需要执行
   * - running：租约过期需要重新拾取
   * - waiting_approval：等待用户审批
   * 终态任务（succeeded/failed/cancelled/paused）永远不会被 worker 拾取，
   * 不需要每次轮询都拉回——这是避免 Supabase Egress 超标的关键优化。
   */
  private static readonly ACTIVE_STATUSES = [
    "queued",
    "scheduled",
    "running",
    "waiting_approval",
  ] as const;
  constructor(
    private readonly db: Store,
    private readonly execute: TaskHandler,
    private readonly options: {
      now?: () => number;
      leaseMs?: number;
      pollMs?: number;
      settled?: (owner: string, task: AgentTask) => Promise<void>;
    } = {},
  ) {}
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  get running() {
    return Boolean(this.timer);
  }
  start() {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => {
      // Timer callbacks cannot await runs; each run owns its durable error state.
      void this.tick().catch((error) => backgroundFailure("task worker tick", error));
    }, this.options.pollMs ?? 1000);
    void this.tick().catch((error) => backgroundFailure("initial task worker tick", error));
  }
  async stop() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const controller of this.active.values()) controller.abort();
    while (this.inFlight.size || this.ticking) await new Promise((r) => setTimeout(r, 10));
  }
  abort(taskId: string) {
    this.active.get(taskId)?.abort();
  }
  async tick() {
    if (this.stopping) return;
    if (this.running)
      await this.db.put("system", "worker-status", {
        id: "tasks",
        lastTickAt: new Date(this.now()).toISOString(),
      });
    if (this.ticking) return;
    this.ticking = true;
    this.lastTickAt = new Date(this.now()).toISOString();
    const started: Promise<void>[] = [];
    try {
      // 只拉取活跃状态的任务，避免每次轮询都把全量历史任务（含已完成/失败/暂停）
      // 从数据库传回——这是控制 Supabase Egress 的核心优化。
      const records = await this.db.scanByStatuses<TaskQueueEntry>(
        "tasks",
        [...TaskWorker.ACTIVE_STATUSES],
        QUEUE_FIELDS,
      );
      // 严格 FIFO：按入队时间（enqueuedAt，缺省回退 createdAt）升序拾取。
      // 稳定排序保证入队时间相同的任务（老数据无 enqueuedAt）仍按 scan 的
      // updated_at ASC 保持原有相对顺序；暂停/恢复不修改 enqueuedAt，
      // 因此恢复后的任务仍守在原来的队列位置，不会被后来的任务插队。
      const entryKey = (t: TaskQueueEntry) => t.enqueuedAt ?? t.createdAt;
      records.sort((a, b) => {
        const ka = entryKey(a.value),
          kb = entryKey(b.value);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });
      const due = records.filter(
        ({ value: t }) =>
          !this.inFlight.has(t.id) &&
          (t.status === "queued" ||
            (t.status === "scheduled" && Date.parse(t.nextRunAt ?? "") <= this.now()) ||
            (t.status === "running" && Date.parse(t.leaseUntil ?? "") <= this.now()) ||
            t.status === "waiting_approval"),
      );
      // 任务级超时（P0-2）：running 且 deadlineAt 已过的任务直接判 failed，
      // 释放执行位与租约，不再无限占用；排队期间不计时。
      for (const record of records) {
        const t = record.value;
        if (t.status !== "running" || !t.deadlineAt) continue;
        if (Date.parse(t.deadlineAt) > this.now()) continue;
        const latest = await this.db.get<AgentTask>(record.owner, "tasks", t.id);
        if (latest?.status !== "running") continue;
        await this.db.compareAndSwap(
          record.owner,
          "tasks",
          t.id,
          { leaseId: latest.leaseId, status: "running" },
          {
            status: "failed",
            error: "Task timed out",
            leaseId: null,
            leaseUntil: null,
            updatedAt: new Date(this.now()).toISOString(),
          },
        );
        await this.db
          .appendEvent(record.owner, "task", t.id, "task_failed", {
            error: "Task timed out",
          })
          .catch((error) => backgroundFailure("append task timeout event", error));
      }
      const eligible = [];
      const eligibleAgentKeys = new Set(this.activeAgentKeys);
      for (const record of due) {
        if (this.inFlight.size + eligible.length >= 3) break;
        const agentKey = agentExecutionKey(record.value);
        if (agentKey && eligibleAgentKeys.has(agentKey)) continue;
        if (record.value.status === "waiting_approval") {
          const action = record.value.actionId
            ? await this.db.get<{ status: string; expiresAt?: string }>(
                record.owner,
                "actions",
                record.value.actionId,
              )
            : null;
          if (
            record.value.actionId &&
            action?.status === "awaiting_review" &&
            Date.parse(action.expiresAt ?? "") <= this.now()
          )
            await this.db.compareAndSwap(
              record.owner,
              "actions",
              record.value.actionId,
              { status: "awaiting_review", expiresAt: action.expiresAt },
              { status: "expired" },
            );
          else if (action && ["awaiting_review", "executing"].includes(action.status)) continue;
        }
        eligible.push(record);
        if (agentKey) eligibleAgentKeys.add(agentKey);
      }
      // Runs outlive the tick, so a long task does not stop later ticks from starting queued work.
      for (const { owner, value } of eligible) {
        // 轮询只带了调度字段，领取前再取一次完整任务；同时用租约校验排除扫描之后
        // 已被其他 worker 领走或改状态的任务，避免把终态任务重新拉起。
        const task = await this.db.get<AgentTask>(owner, "tasks", value.id);
        if (!task) continue;
        if (
          task.status !== value.status ||
          (task.leaseId ?? null) !== (value.leaseId ?? null) ||
          (task.leaseUntil ?? null) !== (value.leaseUntil ?? null)
        )
          continue;
        const agentKey = agentExecutionKey(task);
        if (agentKey && this.activeAgentKeys.has(agentKey)) continue;
        if (agentKey) this.activeAgentKeys.add(agentKey);
        this.inFlight.add(task.id);
        started.push(
          this.run(owner, task).finally(() => {
            this.inFlight.delete(task.id);
            if (agentKey) this.activeAgentKeys.delete(agentKey);
          }),
        );
      }
    } finally {
      this.ticking = false;
    }
    await Promise.all(started);
  }
  private async run(owner: string, previous: AgentTask) {
    if (this.stopping) return;
    const leaseId = randomUUID(),
      leaseMs = this.options.leaseMs ?? 60000;
    const expected: Record<string, unknown> = {
      status: previous.status,
      leaseId: previous.leaseId ?? null,
    };
    if (previous.status === "running") expected.leaseUntil = previous.leaseUntil;
    let task = await this.db.compareAndSwap<AgentTask>(owner, "tasks", previous.id, expected, {
      status: "running",
      leaseId,
      leaseUntil: new Date(this.now() + leaseMs).toISOString(),
      updatedAt: new Date(this.now()).toISOString(),
      attempts: previous.attempts + 1,
    });
    if (!task) return;
    // 最大重入队保护（P0-2）：任务反复「执行 → 中断 → 重入队」超过上限时直接判失败，
    // 避免同一任务无限重入队占用调度位。计数用 state.reentryCount（仅重入队分支递增），
    // 与 attempts 解耦——monitor 的 scheduled 周期循环会无限累积 attempts，但不会触发此分支。
    if (
      previous.status === "queued" &&
      Number(task.state.reentryCount ?? 0) >= TASK_MAX_REENTRIES
    ) {
      const detail = `Task exceeded ${TASK_MAX_REENTRIES} re-entry attempts`;
      await this.db.compareAndSwap(
        owner,
        "tasks",
        task.id,
        { leaseId, status: "running" },
        {
          status: "failed",
          error: detail,
          leaseId: null,
          leaseUntil: null,
          updatedAt: new Date(this.now()).toISOString(),
        },
      );
      await this.db
        .appendEvent(owner, "task", task.id, "task_failed", { error: detail })
        .catch((error) => backgroundFailure("append task reentry event", error));
      return;
    }
    // 事件日志埋点（P0）：任务的生命周期以追加式事件落库，供审计与「读投影」重放。
    // 事件是旁路记录，写入失败只记日志，绝不拖垮或中断任务的正常执行。
    const appendEvent = async (eventType: string, payload: Record<string, unknown>) => {
      try {
        await this.db.appendEvent(owner, "task", taskId, eventType, payload);
      } catch (error) {
        backgroundFailure("append task event", error);
      }
    };
    const controller = new AbortController();
    this.active.set(task.id, controller);
    const taskId = task.id;
    await appendEvent("task_claimed", {
      leaseId,
      attempts: task.attempts,
      leaseUntil: task.leaseUntil,
    });
    const guard = async () => {
      const latest = await this.db.get<AgentTask>(owner, "tasks", taskId);
      if (controller.signal.aborted || latest?.leaseId !== leaseId || latest.status !== "running")
        throw new LostLeaseError();
    };
    const checkpoint = async (patch: Partial<AgentTask>) => {
      if (controller.signal.aborted) throw new LostLeaseError();
      const next = await this.db.compareAndSwap<AgentTask>(
        owner,
        "tasks",
        taskId,
        { leaseId, status: "running" },
        { ...patch, updatedAt: new Date(this.now()).toISOString() },
      );
      if (!next) throw new LostLeaseError();
      task = next;
      await appendEvent("task_checkpointed", { ...patch });
      return next;
    };
    const event = async (kind: RunEvent["kind"], title: string, detail = "") => {
      await guard();
      await this.db.put(owner, "run-events", {
        id: randomUUID(),
        taskId,
        date: new Date(this.now()).toISOString(),
        kind,
        title,
        detail,
      });
    };
    const startedAt = new Date(this.now()).toISOString();
    const heartbeat = setInterval(
      () => {
        void this.db
          .compareAndSwap(
            owner,
            "tasks",
            taskId,
            { leaseId, status: "running" },
            { leaseUntil: new Date(this.now() + leaseMs).toISOString() },
          )
          .then((value) => {
            if (!value) controller.abort();
          })
          .catch(() => controller.abort());
      },
      Math.max(10, Math.floor(leaseMs / 3)),
    );
    try {
      await this.db.put(owner, "runs", {
        id: leaseId,
        taskId,
        startedAt,
        status: "running",
      });
      const result = await this.execute(owner, task, {
        signal: controller.signal,
        guard,
        checkpoint,
        event,
      });
      await checkpoint({ ...result, leaseId: null, leaseUntil: null });
      await appendEvent("task_completed", {
        status: result.status ?? task.status,
        ...(result.result ? { result: result.result } : {}),
      });
      await this.db.put(owner, "runs", {
        id: leaseId,
        taskId,
        startedAt,
        finishedAt: new Date(this.now()).toISOString(),
        status: result.status ?? task.status,
      });
    } catch (error) {
      if (error instanceof LostLeaseError || controller.signal.aborted) {
        await appendEvent("task_re_enqueued", {
          reason: controller.signal.aborted ? "aborted" : "lease lost",
        });
        // 重入队次数（独立于 attempts）：每降级回 queued 一次递增一次，供最大重入队保护使用。
        const reentryCount = Number(task.state.reentryCount ?? 0) + 1;
        await this.db.compareAndSwap(
          owner,
          "tasks",
          taskId,
          { leaseId, status: "running" },
          {
            status: "queued",
            leaseId: null,
            leaseUntil: null,
            state: { ...task.state, reentryCount },
          },
        );
      } else {
        const detail = error instanceof Error ? error.message : "Task execution failed";
        await event("error", "Task needs attention", detail).catch((error) =>
          backgroundFailure("record task error", error),
        );
        await appendEvent("task_failed", { error: detail });
        await this.db.compareAndSwap(
          owner,
          "tasks",
          taskId,
          { leaseId, status: "running" },
          {
            status: "failed",
            error: detail,
            leaseId: null,
            leaseUntil: null,
            updatedAt: new Date(this.now()).toISOString(),
          },
        );
      }
      await this.db.compareAndSwap(
        owner,
        "runs",
        leaseId,
        { status: "running" },
        {
          status: controller.signal.aborted ? "interrupted" : "failed",
          finishedAt: new Date(this.now()).toISOString(),
        },
      );
    } finally {
      clearInterval(heartbeat);
      this.active.delete(taskId);
    }
    const settled = await this.db.get<AgentTask>(owner, "tasks", taskId);
    if (settled && this.options.settled) await this.options.settled(owner, settled);
  }
}
