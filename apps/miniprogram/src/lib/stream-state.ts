import type { SseMessage } from "./sse";

export interface StreamRun {
  runId: string;
  status: "running" | "finished" | "error";
  startedAt: string;
  updatedAt: string;
}

export interface StreamEnvelope {
  threadId: string;
  seq: number;
  ts: string;
  runId: string;
  event: {
    type: string;
    messageId?: string;
    delta?: string;
    message?: string;
    code?: string;
    [key: string]: unknown;
  };
}

export interface ReadyPayload {
  protocol: number;
  threadId: string;
  reset: boolean;
  replayFrom: number;
  active: boolean;
  lastEventId: number;
  oldestEventId: number;
  eventCount: number;
  run: StreamRun | null;
}

export interface RunEnded {
  runId: string;
  status: "finished" | "error";
  message?: string;
}

export interface ConversationDraft {
  id: string;
  text: string;
  done: boolean;
  runId: string;
  seq: number;
  updatedAt: number;
  /** 这条回复第一次出现在流里的时间（服务端 ISO 时间），用于显示回复时间。 */
  at?: string;
}

export type StreamPhase = "idle" | "connecting" | "live" | "reconnecting" | "error";

export interface ConversationStreamState {
  phase: StreamPhase;
  lastEventId: number | null;
  activeRunId: string | null;
  drafts: Record<string, ConversationDraft>;
  order: string[];
  error?: string;
  /** A sequence gap was observed; the hook must reconnect and let the server replay. */
  resync: boolean;
  gaps: number;
  applied: number;
  /** 最近一次结束的 run（含运行中/错误），页面据此收尾本条消息。 */
  runEnded?: RunEnded;
}

export function initialStreamState(): ConversationStreamState {
  return {
    phase: "idle",
    lastEventId: null,
    activeRunId: null,
    drafts: {},
    order: [],
    resync: false,
    gaps: 0,
    applied: 0,
  };
}

function addDraft(
  state: ConversationStreamState,
  envelope: StreamEnvelope,
  id: string,
  delta: string,
  done = false,
): ConversationStreamState {
  const previous = state.drafts[id];
  const next: ConversationDraft = {
    id,
    text: (previous?.text ?? "") + delta,
    done: done || previous?.done || false,
    runId: envelope.runId,
    seq: envelope.seq,
    updatedAt: Date.now(),
    // 只认第一条事件的时间：后续增量会把时间一路推到「回复结束」。
    at: previous?.at ?? envelope.ts,
  };
  const order = previous ? state.order : [...state.order, id];
  const drafts = { ...state.drafts, [id]: next };
  // Keep the last 100 message drafts; a very long thread should not grow the hook forever.
  if (order.length > 100) {
    for (const stale of order.slice(0, order.length - 100)) delete drafts[stale];
  }
  return {
    ...state,
    drafts,
    order: order.slice(-100),
    activeRunId: state.activeRunId ?? envelope.runId,
    applied: state.applied + 1,
  };
}

function markRunDone(state: ConversationStreamState, runId: string) {
  let changed = false;
  const drafts = { ...state.drafts };
  for (const [id, draft] of Object.entries(drafts)) {
    if (draft.runId === runId && !draft.done) {
      drafts[id] = { ...draft, done: true };
      changed = true;
    }
  }
  return {
    ...state,
    ...(changed ? { drafts } : {}),
    activeRunId: state.activeRunId === runId ? null : state.activeRunId,
  };
}

/** Apply one `agui` SSE frame. Duplicate sequence numbers are ignored. */
export function applyEnvelope(
  state: ConversationStreamState,
  envelope: StreamEnvelope,
): ConversationStreamState {
  const last = state.lastEventId;
  if (typeof envelope.seq !== "number" || !Number.isFinite(envelope.seq)) return state;
  if (last !== null && envelope.seq <= last) return state;
  if (last !== null && envelope.seq > last + 1) {
    // Do not apply an event after a hole: the server replay from the active run start
    // is the only safe way to rebuild the text without silently dropping a delta.
    return { ...state, resync: true, gaps: state.gaps + 1 };
  }

  const base: ConversationStreamState = {
    ...state,
    lastEventId: envelope.seq,
    phase: "live",
    error: undefined,
    resync: false,
  };
  const event = envelope.event;
  const messageId = typeof event.messageId === "string" ? event.messageId : undefined;
  const delta = typeof event.delta === "string" ? event.delta : "";

  switch (event.type) {
    case "RUN_STARTED":
      return {
        ...base,
        activeRunId: envelope.runId,
        runEnded: undefined,
        applied: base.applied + 1,
      };
    case "TEXT_MESSAGE_START":
      return messageId
        ? { ...addDraft(base, envelope, messageId, "", false), activeRunId: envelope.runId }
        : { ...base, activeRunId: envelope.runId };
    case "TEXT_MESSAGE_CONTENT":
    case "TEXT_MESSAGE_CHUNK":
      return messageId
        ? { ...addDraft(base, envelope, messageId, delta, false), activeRunId: envelope.runId }
        : base;
    case "TEXT_MESSAGE_END":
      if (!messageId) return base;
      return {
        ...addDraft(base, envelope, messageId, "", true),
        activeRunId: state.activeRunId ?? envelope.runId,
      };
    case "RUN_FINISHED":
      return {
        ...markRunDone({ ...base, applied: base.applied + 1 }, envelope.runId),
        runEnded: { runId: envelope.runId, status: "finished" },
      };
    case "RUN_ERROR": {
      const message =
        typeof event.message === "string" && event.message.trim()
          ? event.message.trim()
          : undefined;
      return {
        ...markRunDone({ ...base, applied: base.applied + 1 }, envelope.runId),
        runEnded: { runId: envelope.runId, status: "error", ...(message ? { message } : {}) },
      };
    }
    default:
      return { ...base, applied: base.applied + 1 };
  }
}

/** Apply `ready` / `stream_error` control frames emitted by the app's SSE route. */
export function applyControlMessage(
  state: ConversationStreamState,
  message: SseMessage,
): ConversationStreamState {
  if (message.event === "ready") {
    let ready: ReadyPayload;
    try {
      ready = JSON.parse(message.data) as ReadyPayload;
    } catch {
      return state;
    }
    if (!ready || typeof ready !== "object") return state;
    const run = ready.run;
    let runEnded: RunEnded | undefined;
    let nextState = state;
    if (run && run.status !== "running") {
      const status: RunEnded["status"] = run.status;
      runEnded =
        state.runEnded?.runId === run.runId && state.runEnded.status === status
          ? state.runEnded
          : { runId: run.runId, status };
      nextState = markRunDone(state, run.runId);
    }
    if (ready.reset) {
      return {
        ...initialStreamState(),
        phase: "live",
        activeRunId: run?.status === "running" ? run.runId : null,
        // Replay frames that follow carry their own ids; starting from null avoids
        // treating the replay's first seq as a duplicate of a pre-reset cursor.
        lastEventId: null,
        ...(runEnded ? { runEnded } : {}),
      };
    }
    return {
      ...nextState,
      phase: "live",
      activeRunId: run?.status === "running" ? run.runId : null,
      ...(runEnded ? { runEnded } : {}),
      error: undefined,
      resync: false,
    };
  }
  if (message.event === "stream_error") {
    let detail = "实时回复通道暂时不可用，请稍后重试。";
    try {
      const parsed = JSON.parse(message.data) as { message?: unknown };
      if (typeof parsed.message === "string" && /[\u4e00-\u9fff]/.test(parsed.message)) {
        detail = parsed.message;
      }
    } catch {
      // Keep the generic sentence for malformed control frames.
    }
    return { ...state, phase: "error", error: detail };
  }
  return state;
}

export interface AssistantTextChoice {
  text: string;
  /** 已保存的消息比流式草稿多出内容时，气泡展示已保存版本。 */
  savedFallback: boolean;
}

/** Every character of `needle` appears in `haystack` in the same order. */
function containsInOrder(needle: string, haystack: string) {
  if (needle.length === 0) return true;
  let index = 0;
  for (const char of haystack) {
    if (char !== needle[index]) continue;
    index += 1;
    if (index === needle.length) return true;
  }
  return false;
}

/**
 * Pick the assistant bubble text.
 *
 * The ledger draft is the concatenation of model deltas. The saved message is
 * the CopilotKit runtime copy. Prefer the intact copy: the longer text when one
 * is a subsequence of the other; fall back to the saved message when the
 * finished ledger is the one with a hole.
 */
export function chooseAssistantText(
  content: string,
  live: { text: string; done: boolean } | undefined,
): AssistantTextChoice {
  if (!live) return { text: content, savedFallback: false };
  if (live.text.trim() === content.trim()) return { text: content, savedFallback: false };
  if (!live.done)
    return { text: live.text.length > content.length ? live.text : content, savedFallback: false };
  const ledgerHoldsSaved =
    containsInOrder(content, live.text) && live.text.length >= content.length;
  if (ledgerHoldsSaved) return { text: live.text, savedFallback: false };
  const savedHoldsLedger = containsInOrder(live.text, content) && content.length > live.text.length;
  if (savedHoldsLedger) return { text: content, savedFallback: true };
  if (live.text.length >= content.length) return { text: live.text, savedFallback: false };
  return { text: content, savedFallback: true };
}
