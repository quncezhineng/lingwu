type RunError = { error: unknown; code?: string; context?: { agentId?: string } };

/** A RUN_ERROR event from the thread's saved history, not a failure of this call. */
export const replayedRunError = "agent_run_error_event";

/** The thread is busy with another run, so the server refused this one before starting it. */
export const threadLocked = "agent_thread_locked";

/** CopilotKit reports a lock as agent_thread_locked, then again as agent_run_failed. */
export function isThreadLocked(event: Pick<RunError, "error" | "code">) {
  return (
    event.code === threadLocked ||
    (event.error instanceof Error && event.error.name === "AgentThreadLockedError")
  );
}

/** A failed turn, carrying the CopilotKit error code that reported it. */
export class ConversationTurnError extends Error {
  constructor(
    readonly cause: Error,
    readonly code?: string,
  ) {
    super(cause.message);
    this.name = cause.name;
  }
}

/**
 * 浏览器的 `fetch` 在拿不到任何 HTTP 响应时只抛出笼统的 TypeError（如
 * `Failed to fetch`、`Network request failed`、`Load failed`）——连接被拒、
 * 被重置、网络切换、服务重启都会这样。它与「服务端返回了错误状态码」不同：
 * 后者一定带着服务端自己的文案，可以据原文判断业务原因。
 */
const transportFailureText = [
  "failed to fetch",
  "network request failed",
  "networkerror",
  "load failed",
  "fetch failed",
  "connection reset",
  "err_connection",
  "err_network",
  "internet connection appears to be offline",
];

/** 该错误是否表示「请求根本没拿到响应」的传输层失败（可安全重试）。 */
export function isTransportFailure(error: unknown) {
  for (let item: unknown = error; item instanceof Error; item = item.cause) {
    const text = item.message.toLowerCase();
    // CopilotKit 会在原始 fetch 错误前加一层 `REST run request failed: `，
    // 这里按子串匹配，包装过与没包装过的错误都能识别。
    if (transportFailureText.some((pattern) => text.includes(pattern))) return true;
  }
  return false;
}

/** Whether the chat's error banner shows an error reported while these are in progress. */
export function showsRunError(
  event: Pick<RunError, "error" | "code">,
  during: { replaying: boolean; queuedTurn: boolean },
) {
  // A failed turn saved in history is already over; it is not a failure of this session.
  if (during.replaying && event.code === replayedRunError) return false;
  // A queued message refused by a lock goes back on hold. Retry is not a queued turn, so it shows.
  if (during.queuedTurn && isThreadLocked(event)) return false;
  return true;
}

/** CopilotKit emits run failures through onError even when runAgent resolves. */
export async function runConversationTurn(
  agentId: string,
  execute: () => Promise<unknown>,
  subscribe: (listener: (event: RunError) => void) => { unsubscribe: () => void },
  ignore: readonly string[] = [],
) {
  let failure: ConversationTurnError | undefined;
  const subscription = subscribe((event) => {
    if (event.context?.agentId && event.context.agentId !== agentId) return;
    if (event.code && ignore.includes(event.code)) return;
    const error = event.error instanceof Error ? event.error : new Error(String(event.error));
    // The first report is the specific one; CopilotKit follows it with a generic agent_run_failed.
    failure ??= new ConversationTurnError(error, isThreadLocked(event) ? threadLocked : event.code);
  });
  try {
    await execute();
    if (failure) throw failure;
  } finally {
    subscription.unsubscribe();
  }
}
