import { createHash, randomUUID } from "node:crypto";
import {
  type ActionProposal,
  type CalendarEvent,
  type ProposalInput,
  proposalSchema,
} from "../../../packages/domain/src/index.ts";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import { backgroundFailure } from "./log.ts";
import type { MailSenderRegistry, ProposalContext, ResolvedSender } from "./mail-senders.ts";

interface Options {
  execute: (
    owner: string,
    input: ProposalInput,
    connectionId?: string,
    targetVersion?: string,
  ) => Promise<string>;
  prepare?: (
    owner: string,
    input: ProposalInput,
    connectionId?: string,
  ) => Promise<{
    input: ProposalInput;
    target?: CalendarEvent;
    targetVersion?: string;
  }>;
  connected: (owner: string) => Promise<boolean>;
  connection?: (owner: string) => Promise<{ id: string; account: string } | null>;
  /**
   * 复核有结果后回调（已批准、已拒绝、已过期）。通知清理失败不能影响复核本身。
   */
  decided?: (owner: string, action: ActionProposal) => Promise<void>;
  /** Senders other than the connected Google account, chosen by the draft's `sender`. */
  senders?: MailSenderRegistry;
  now?: () => number;
}

function botSender(input: ProposalInput): boolean {
  return input.kind === "email.send" && Boolean(input.data.sender);
}
export class ActionService {
  private readonly now: () => number;
  constructor(
    private readonly db: Store,
    private readonly options: Options,
  ) {
    this.now = options.now ?? Date.now;
  }
  async propose(
    owner: string,
    raw: unknown,
    idempotencyKey?: string,
    taskId?: string,
    context: ProposalContext = {},
  ): Promise<ActionProposal> {
    const id =
      idempotencyKey === undefined
        ? randomUUID()
        : createHash("sha256").update(idempotencyKey).digest("hex");
    if (idempotencyKey !== undefined) {
      const existing = await this.db.get<ActionProposal>(owner, "actions", id);
      if (existing) return existing;
    }
    const parsed = proposalSchema.parse(raw);
    if (botSender(parsed))
      return this.proposeFromBot(owner, parsed, id, idempotencyKey, taskId, context);
    const connection = await this.options.connection?.(owner);
    if (this.options.connection && !connection)
      throw new AppError("Connect Google before preparing an action", 409);
    const prepared = await this.options.prepare?.(owner, parsed, connection?.id);
    const input = proposalSchema.parse(prepared?.input ?? parsed);
    const title =
      input.kind === "email.send"
        ? `Send “${input.data.subject}”`
        : input.kind === "calendar.delete"
          ? `Delete ${input.data.title}`
          : `${input.kind === "calendar.create" ? "Create" : "Update"} ${input.data.title}`;
    const createdAt = new Date(this.now()).toISOString();
    const proposal: ActionProposal = {
      id,
      taskId,
      title,
      kind: input.kind,
      data: input.data,
      account: connection?.account,
      connectionId: connection?.id,
      target: prepared?.target,
      targetVersion: prepared?.targetVersion,
      status: "awaiting_review",
      hash: createHash("sha256")
        .update(
          JSON.stringify({
            input,
            connection,
            target: prepared?.target,
            targetVersion: prepared?.targetVersion,
          }),
        )
        .digest("hex"),
      createdAt,
      expiresAt: new Date(this.now() + 30 * 60 * 1000).toISOString(),
    };
    const saved =
      idempotencyKey === undefined
        ? await this.db.put(owner, "actions", proposal)
        : await this.db.insertIfAbsent(owner, "actions", proposal);
    if (!saved) {
      const existing = await this.db.get<ActionProposal>(owner, "actions", id);
      if (!existing) throw new AppError("Prepared action could not be loaded", 409);
      return existing;
    }
    await this.record(owner, saved, "Ready for your review");
    return saved;
  }
  /** A bot-mailbox draft: the sender registry decides the identity instead of Google. */
  private async proposeFromBot(
    owner: string,
    input: ProposalInput,
    id: string,
    idempotencyKey: string | undefined,
    taskId: string | undefined,
    context: ProposalContext,
  ): Promise<ActionProposal> {
    if (input.kind !== "email.send") throw new AppError("Only email can use a bot sender", 400);
    if (!this.options.senders) throw new AppError("Bot email is not available.", 404);
    const origin = context.origin ?? (taskId ? "task" : "client");
    const sender: ResolvedSender = await this.options.senders.resolve(owner, input.data, {
      ...context,
      origin,
    });
    const createdAt = new Date(this.now()).toISOString();
    const proposal: ActionProposal = {
      id,
      taskId,
      title: `Send “${input.data.subject}”`,
      kind: input.kind,
      data: input.data,
      account: sender.account,
      connectionId: sender.connectionId,
      provider: sender.provider,
      senderAgentId: sender.agentId,
      status: "awaiting_review",
      hash: createHash("sha256")
        .update(JSON.stringify({ input, provider: sender.provider, connection: sender }))
        .digest("hex"),
      createdAt,
      expiresAt: new Date(this.now() + 30 * 60 * 1000).toISOString(),
    };
    const saved =
      idempotencyKey === undefined
        ? await this.db.put(owner, "actions", proposal)
        : await this.db.insertIfAbsent(owner, "actions", proposal);
    if (!saved) {
      const existing = await this.db.get<ActionProposal>(owner, "actions", id);
      if (!existing) throw new AppError("Prepared action could not be loaded", 409);
      return existing;
    }
    await this.record(owner, saved, `Ready for your review · from ${sender.account}`);
    return saved;
  }
  async decide(
    owner: string,
    id: string,
    hash: string,
    decision: "approve" | "deny",
  ): Promise<ActionProposal> {
    const proposal = await this.db.get<ActionProposal>(owner, "actions", id);
    if (!proposal) throw new AppError("Action not found", 404);
    if (proposal.hash !== hash)
      throw new AppError("This proposal changed. Open its latest review before deciding.", 409);
    if (proposal.status !== "awaiting_review") return proposal;
    if (decision === "approve" && proposal.taskId) {
      const task = await this.db.get<{ status: string }>(owner, "tasks", proposal.taskId);
      if (!task || !["running", "waiting_approval"].includes(task.status))
        throw new AppError(
          "Resume the task before approving this action. Cancelled tasks cannot execute.",
          409,
        );
    }
    if (Date.parse(proposal.expiresAt) <= this.now()) {
      const expired = await this.db.compareAndSwap<ActionProposal>(
        owner,
        "actions",
        id,
        { status: "awaiting_review", hash, expiresAt: proposal.expiresAt },
        { status: "expired" },
      );
      if (!expired) {
        const current = await this.db.get<ActionProposal>(owner, "actions", id);
        if (!current) throw new AppError("Action not found", 404);
        return current;
      }
      await this.resolveReview(owner, expired);
      throw new AppError("This review expired. Create a fresh proposal.", 409);
    }
    const fromBot = proposal.provider === "agentmail";
    if (decision === "approve" && fromBot) {
      if (!this.options.senders) throw new AppError("Bot email is not available.", 404);
      await this.options.senders.verify(owner, proposal);
    }
    if (decision === "approve" && !fromBot && !(await this.options.connected(owner)))
      throw new AppError("Google is disconnected. Reconnect before approving this action.", 409);
    if (decision === "approve" && !fromBot && this.options.connection) {
      const connection = await this.options.connection(owner);
      if (
        !connection ||
        connection.id !== proposal.connectionId ||
        connection.account !== proposal.account
      )
        throw new AppError(
          "Google account or connection changed. Prepare a new action for the connected account.",
          409,
        );
    }
    const claimed = await this.db.claim<ActionProposal>(
      owner,
      id,
      decision === "deny" ? "denied" : "executing",
      new Date(this.now()).toISOString(),
    );
    if (!claimed) {
      const current = await this.db.get<ActionProposal>(owner, "actions", id);
      if (!current) throw new AppError("Action not found", 404);
      return current;
    }
    await this.record(
      owner,
      claimed,
      decision === "deny" ? "Declined; no changes made" : "Approved; execution started",
    );
    await this.resolveReview(owner, claimed);
    if (decision === "deny") return claimed;
    if (claimed.taskId) {
      const task = await this.db.get<{ status: string }>(owner, "tasks", claimed.taskId);
      if (!task || !["running", "waiting_approval"].includes(task.status)) {
        await this.db.compareAndSwap<ActionProposal>(
          owner,
          "actions",
          id,
          { status: "executing" },
          { status: "awaiting_review" },
        );
        throw new AppError(
          "Resume the task before approving this action. Cancelled tasks cannot execute.",
          409,
        );
      }
    }
    let ticket: Awaited<ReturnType<MailSenderRegistry["reserve"]>> | undefined;
    if (fromBot && this.options.senders) {
      try {
        ticket = await this.options.senders.reserve(owner, claimed);
      } catch (error) {
        // Nothing was sent: hand the review back so it can still be approved later.
        await this.db.compareAndSwap<ActionProposal>(
          owner,
          "actions",
          id,
          { status: "executing" },
          { status: "awaiting_review" },
        );
        throw error;
      }
    }
    let finished: ActionProposal;
    try {
      if (fromBot && this.options.senders && ticket) {
        const sent = await this.options.senders.execute(owner, claimed, ticket);
        finished = { ...claimed, status: "succeeded", result: sent.text, receipt: sent.receipt };
      } else {
        const input = proposalSchema.parse({ kind: claimed.kind, data: claimed.data });
        const result = await this.options.execute(
          owner,
          input,
          claimed.connectionId,
          claimed.targetVersion,
        );
        finished = { ...claimed, status: "succeeded", result };
      }
    } catch (error) {
      const unknown =
        error instanceof Error &&
        (("outcomeUnknown" in error && error.outcomeUnknown === true) ||
          ("code" in error && error.code === "outcome_unknown"));
      finished = {
        ...claimed,
        status: unknown ? "outcome_unknown" : "failed",
        error: error instanceof Error ? error.message : "Execution failed",
      };
    }
    await this.db.put(owner, "actions", finished);
    await this.record(owner, finished, finished.result ?? finished.error ?? finished.status);
    return finished;
  }
  private async record(owner: string, action: ActionProposal, detail: string) {
    await this.db.put(owner, "activity", {
      id: randomUUID(),
      actionId: action.id,
      title: action.title,
      detail,
      date: new Date(this.now()).toISOString(),
      status: action.status,
    });
  }
  /**
   * 过期的复核不再等你的答复：主动收尾，而不是等下次点击时才报错。
   * 返回被收尾的复核，方便调用方一起处理它留下的通知。
   */
  async expireStale(): Promise<{ owner: string; value: ActionProposal }[]> {
    return this.db.expireStaleActions<ActionProposal>(new Date(this.now()).toISOString());
  }
  /** 复核已经不再是「等你处理」，它点亮的未读通知要一起收起。 */
  private async resolveReview(owner: string, action: ActionProposal) {
    if (!this.options.decided) return;
    try {
      await this.options.decided(owner, action);
    } catch (error) {
      backgroundFailure("resolve review notifications", error);
    }
  }
}
