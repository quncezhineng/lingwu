import { randomUUID } from "node:crypto";
import type { AgentTask } from "../../../../packages/domain/src/agent.ts";
import type { Store } from "../db.ts";

const PREEMPTION_KIND = "agent_thread_preemptions";
const PREEMPTION_TTL_MS = 15 * 60_000;

type PreemptionRecord = {
  id: string;
  runIds: string[];
  generation: number;
  updatedAt: string;
  expiresAt: string;
};

type PreemptionMarker = {
  generation: number;
  previousStatus: "queued" | "running";
};

function markerOf(task: AgentTask): PreemptionMarker | undefined {
  const value = task.state.conversationPreemption;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const marker = value as Record<string, unknown>;
  if (
    typeof marker.generation !== "number" ||
    (marker.previousStatus !== "queued" && marker.previousStatus !== "running")
  )
    return undefined;
  return { generation: marker.generation, previousStatus: marker.previousStatus };
}

/**
 * Gives a direct user conversation priority over durable work on the same Agent thread.
 * The lease and each interrupted task's prior state are durable, so a restart can safely
 * resume interrupted work instead of losing it or leaving it paused forever.
 */
export class ConversationPriorityService {
  constructor(
    private readonly db: Store,
    private readonly abort: (taskId: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  private timestamp(offset = 0) {
    return new Date(this.now() + offset).toISOString();
  }

  /** Return the active generation that newly created background tasks must join. */
  async active(owner: string, threadId: string): Promise<number | undefined> {
    if (!threadId) return undefined;
    const record = await this.db.get<PreemptionRecord>(owner, PREEMPTION_KIND, threadId);
    if (
      !record?.runIds.length ||
      !Number.isFinite(record.generation) ||
      Date.parse(record.expiresAt) <= this.now()
    )
      return undefined;
    return record.generation;
  }

  /** Pause running and queued background tasks, then let the user conversation run. */
  async begin(owner: string, threadId: string): Promise<() => Promise<void>> {
    const runId = randomUUID();
    let generation: number | undefined;
    for (let attempt = 0; attempt < 10 && generation === undefined; attempt++) {
      const current = await this.db.get<PreemptionRecord>(owner, PREEMPTION_KIND, threadId);
      const active =
        current && current.runIds.length > 0 && Date.parse(current.expiresAt) > this.now();
      const next: PreemptionRecord = {
        id: threadId,
        runIds: active ? [...new Set([...current.runIds, runId])] : [runId],
        generation: active ? current.generation : (current?.generation ?? 0) + 1,
        updatedAt: this.timestamp(),
        expiresAt: this.timestamp(PREEMPTION_TTL_MS),
      };
      const saved = current
        ? await this.db.compareAndSwap<PreemptionRecord>(
            owner,
            PREEMPTION_KIND,
            threadId,
            { updatedAt: current.updatedAt },
            next,
          )
        : await this.db.insertIfAbsent(owner, PREEMPTION_KIND, next);
      if (saved) generation = next.generation;
    }
    if (generation === undefined)
      throw new Error("Could not prioritize this conversation; please retry.");

    const tasks = await this.db.list<AgentTask>(owner, "tasks");
    for (const task of tasks) {
      if (task.threadId !== threadId || (task.status !== "queued" && task.status !== "running"))
        continue;
      const marker: PreemptionMarker = { generation, previousStatus: task.status };
      const paused = await this.db.compareAndSwap<AgentTask>(
        owner,
        "tasks",
        task.id,
        { status: task.status, leaseId: task.leaseId ?? null },
        {
          status: "paused",
          leaseId: null,
          leaseUntil: null,
          state: { ...task.state, conversationPreemption: marker },
          updatedAt: this.timestamp(),
        },
      );
      if (paused && task.status === "running") this.abort(task.id);
    }

    let released = false;
    return async () => {
      if (released) return;
      released = true;
      await this.end(owner, threadId, runId);
    };
  }

  private async end(owner: string, threadId: string, runId: string): Promise<void> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const current = await this.db.get<PreemptionRecord>(owner, PREEMPTION_KIND, threadId);
      if (!current?.runIds.includes(runId)) return;
      const runIds = current.runIds.filter((id) => id !== runId);
      const saved = await this.db.compareAndSwap<PreemptionRecord>(
        owner,
        PREEMPTION_KIND,
        threadId,
        { updatedAt: current.updatedAt },
        { runIds, updatedAt: this.timestamp() },
      );
      if (!saved) continue;
      if (!runIds.length) await this.resume(owner, threadId, current.generation);
      return;
    }
    throw new Error("Could not restore background tasks after this conversation.");
  }

  /** Restore only tasks interrupted by this exact conversation generation. */
  private async resume(owner: string, threadId: string, generation: number): Promise<void> {
    const tasks = await this.db.list<AgentTask>(owner, "tasks");
    for (const task of tasks) {
      if (task.threadId !== threadId || task.status !== "paused") continue;
      const marker = markerOf(task);
      if (marker?.generation !== generation) continue;
      const { conversationPreemption: _marker, ...state } = task.state;
      await this.db.compareAndSwap<AgentTask>(
        owner,
        "tasks",
        task.id,
        { status: "paused", state: task.state },
        {
          status: marker.previousStatus === "running" ? "queued" : marker.previousStatus,
          leaseId: null,
          leaseUntil: null,
          state,
          updatedAt: this.timestamp(),
        },
      );
    }
  }

  /** Recovery for a process that exited while a direct user conversation was active. */
  async recoverStale(): Promise<void> {
    const records = await this.db.scan<PreemptionRecord>(PREEMPTION_KIND, [
      "id",
      "runIds",
      "generation",
      "updatedAt",
      "expiresAt",
    ]);
    for (const { owner, value } of records) {
      if (!value.runIds.length || Date.parse(value.expiresAt) > this.now()) continue;
      const saved = await this.db.compareAndSwap<PreemptionRecord>(
        owner,
        PREEMPTION_KIND,
        value.id,
        { updatedAt: value.updatedAt },
        { runIds: [], updatedAt: this.timestamp() },
      );
      if (saved) await this.resume(owner, value.id, value.generation);
    }
  }
}
