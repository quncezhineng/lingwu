import { withoutSelectionLines } from "./format";
import { type ConversationDraft, chooseAssistantText } from "./stream-state";

export interface AguiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type AguiMessage =
  | {
      id: string;
      role: "user";
      content: string;
      metadata?: Record<string, unknown>;
    }
  | {
      id: string;
      role: "assistant";
      content: string;
      toolCalls?: AguiToolCall[];
      metadata?: Record<string, unknown>;
    }
  | {
      id: string;
      role: "tool";
      content: string;
      toolCallId: string;
      metadata?: Record<string, unknown>;
    };

export interface DisplayMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at?: string;
  streaming: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 把 AG-UI 的 content（字符串或 content parts 数组）压成可发送 / 可展示的文本。 */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const pieces: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      pieces.push(part);
      continue;
    }
    if (!isRecord(part)) continue;
    if (part.type === "text" && typeof part.text === "string") {
      pieces.push(part.text);
      continue;
    }
    switch (part.type) {
      case "image":
        pieces.push("[图片]");
        break;
      case "audio":
        pieces.push("[音频]");
        break;
      case "video":
        pieces.push("[视频]");
        break;
      case "document":
      case "binary":
        pieces.push("[文件]");
        break;
    }
  }
  return pieces.join("");
}

function normalizeToolCall(value: unknown): AguiToolCall | undefined {
  if (!isRecord(value)) return undefined;
  const fn = isRecord(value.function) ? value.function : undefined;
  const id = typeof value.id === "string" ? value.id : "";
  const name =
    typeof fn?.name === "string" ? fn.name : typeof value.name === "string" ? value.name : "";
  if (!id || !name) return undefined;
  const rawArguments = fn?.arguments ?? value.arguments ?? value.args;
  const serialized =
    rawArguments === undefined
      ? "{}"
      : typeof rawArguments === "string"
        ? rawArguments
        : (JSON.stringify(rawArguments) ?? "{}");
  return { id, type: "function", function: { name, arguments: serialized } };
}

function readMetadata(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  return { ...value };
}

function dropMisplacedToolResults(messages: readonly AguiMessage[]): AguiMessage[] {
  let active = new Set<string>();
  const kept: AguiMessage[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      if (message.toolCallId && active.has(message.toolCallId)) kept.push(message);
      continue;
    }
    if (message.role === "assistant") {
      active = new Set((message.toolCalls ?? []).map((call) => call.id));
    } else {
      active = new Set();
    }
    kept.push(message);
  }
  return kept;
}

/**
 * 把云端历史 / 缓存消息洗成严格的 AG-UI 形状：
 * - 保留 user / assistant / tool 三种角色，丢掉 system 等分支消息；
 * - toolCalls 兼容紧凑的 `{ id, name, args }`，统一成函数调用格式；
 * - 没有对应 assistant toolCalls 的 tool 结果直接丢弃（否则运行时校验失败）。
 */
export function normalizeThreadMessages(messages: readonly unknown[]): AguiMessage[] {
  const normalized: AguiMessage[] = [];
  for (const raw of messages) {
    if (!isRecord(raw)) continue;
    const id = typeof raw.id === "string" ? raw.id : "";
    if (!id) continue;
    const metadata = readMetadata(raw.metadata);
    if (raw.role === "user") {
      if (typeof raw.content !== "string" && !Array.isArray(raw.content)) continue;
      normalized.push({
        id,
        role: "user",
        content: messageText(raw.content),
        ...(metadata ? { metadata } : {}),
      });
      continue;
    }
    if (raw.role === "assistant") {
      const content = typeof raw.content === "string" ? raw.content : messageText(raw.content);
      const toolCalls: AguiToolCall[] = [];
      if (Array.isArray(raw.toolCalls)) {
        for (const candidate of raw.toolCalls) {
          const call = normalizeToolCall(candidate);
          if (call) toolCalls.push(call);
        }
      }
      normalized.push({
        id,
        role: "assistant",
        content,
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(metadata ? { metadata } : {}),
      });
      continue;
    }
    if (raw.role === "tool") {
      if (typeof raw.toolCallId !== "string" || !raw.toolCallId) continue;
      const content = typeof raw.content === "string" ? raw.content : messageText(raw.content);
      normalized.push({
        id,
        role: "tool",
        content,
        toolCallId: raw.toolCallId,
        ...(metadata ? { metadata } : {}),
      });
    }
  }
  return dropMisplacedToolResults(normalized);
}

/** 转成 POST /api/copilotkit/agent/default/run 里的 AG-UI 消息（不带 null 字段）。 */
export function toRunMessage(message: AguiMessage): Record<string, unknown> {
  const metadata =
    message.metadata && Object.keys(message.metadata).length ? { metadata: message.metadata } : {};
  if (message.role === "user") {
    return { id: message.id, role: "user", content: message.content, ...metadata };
  }
  if (message.role === "assistant") {
    const payload: Record<string, unknown> = { id: message.id, role: "assistant", ...metadata };
    if (message.content) payload.content = message.content;
    if (message.toolCalls?.length) payload.toolCalls = message.toolCalls;
    return payload;
  }
  return {
    id: message.id,
    role: "tool",
    content: message.content,
    toolCallId: message.toolCallId,
    ...metadata,
  };
}

/** 组装一次 run 的上下文：沿用已加载历史 + 本轮用户消息（按 id 去重后重新校验）。 */
export function buildRunMessages(
  context: readonly AguiMessage[],
  nextUserMessage: AguiMessage,
): AguiMessage[] {
  const seen = new Set<string>();
  const merged: AguiMessage[] = [];
  for (const message of [...context, nextUserMessage]) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    merged.push(message);
  }
  return normalizeThreadMessages(merged);
}

export function mergePersistedThreadMessages(
  persisted: readonly AguiMessage[],
  live: readonly AguiMessage[],
): AguiMessage[] {
  const seen = new Set<string>();
  const merged: AguiMessage[] = [];
  for (const message of [...persisted, ...live]) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    merged.push(message);
  }
  return merged;
}

export function prependHistoryPage(
  earlier: readonly AguiMessage[],
  current: readonly AguiMessage[],
): AguiMessage[] {
  if (earlier.length && current.some((message) => message.id === earlier[0].id)) {
    const byId = new Map(earlier.map((message) => [message.id, message]));
    return current.map((message) => byId.get(message.id) ?? message);
  }
  return mergePersistedThreadMessages(earlier, current);
}

function mergeWithPersisted(current: AguiMessage, persisted: AguiMessage): AguiMessage {
  const currentAt = current.metadata?.at;
  if (typeof currentAt === "string" && currentAt && typeof persisted.metadata?.at !== "string") {
    return { ...persisted, metadata: { ...(persisted.metadata ?? {}), at: currentAt } };
  }
  return persisted;
}

export interface HistoryRefreshResult {
  messages: AguiMessage[];
  resolvedPendingIds: string[];
}

/**
 * 用最新尾页刷新本地历史：
 * - 服务端已有的消息以服务端为准（保留本地乐观时间戳）；
 * - 本地乐观用户消息若已被服务端换 id 保存（文本相同），去掉本地副本；
 * - 尚未落库的本地消息（含正在展示的回复）保留在尾部，不闪没。
 */
export function refreshHistoryWithPersisted(
  current: readonly AguiMessage[],
  persisted: readonly AguiMessage[],
  pendingUserIds: ReadonlySet<string>,
): HistoryRefreshResult {
  const persistedById = new Map(persisted.map((message) => [message.id, message]));
  const currentIds = new Set(current.map((message) => message.id));
  const claimedPersistedIds = new Set<string>();
  const replacedByLocalId = new Map<string, AguiMessage>();
  const resolvedPendingIds: string[] = [];
  for (const id of pendingUserIds) {
    const currentMessage = current.find((message) => message.id === id);
    if (persistedById.has(id)) {
      resolvedPendingIds.push(id);
      continue;
    }
    if (currentMessage?.role !== "user") continue;
    const text = currentMessage.content.trim();
    if (!text) continue;
    const match = persisted.find(
      (message) =>
        message.role === "user" &&
        message.content.trim() === text &&
        !currentIds.has(message.id) &&
        !claimedPersistedIds.has(message.id),
    );
    if (!match) continue;
    claimedPersistedIds.add(match.id);
    replacedByLocalId.set(id, mergeWithPersisted(currentMessage, match));
    resolvedPendingIds.push(id);
  }
  const seen = new Set<string>();
  const merged: AguiMessage[] = [];
  for (const message of current) {
    const replacement = replacedByLocalId.get(message.id);
    if (replacement) {
      if (seen.has(replacement.id)) continue;
      seen.add(replacement.id);
      merged.push(replacement);
      continue;
    }
    const saved = persistedById.get(message.id);
    const next = saved ? mergeWithPersisted(message, saved) : message;
    if (seen.has(next.id)) continue;
    seen.add(next.id);
    merged.push(next);
  }
  for (const message of persisted) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    merged.push(message);
  }
  return { messages: merged, resolvedPendingIds };
}

function messageTime(message: AguiMessage): string | undefined {
  const at = message.metadata?.at;
  return typeof at === "string" && at ? at : undefined;
}

/**
 * 合并已保存历史与实时草稿，生成气泡列表：
 * - 同 id 的草稿接在历史消息上，未落库的新回复按流里的顺序追加；
 * - 隐藏工具消息、空内容消息，以及已被历史认领的草稿；
 * - 刚刚完成但历史还没刷到的草稿保持展示，避免回复「闪没」。
 */
export function buildDisplayMessages(
  history: readonly AguiMessage[],
  drafts: Readonly<Record<string, ConversationDraft>>,
  order: readonly string[],
): DisplayMessage[] {
  const display: DisplayMessage[] = [];
  const historyIds = new Set(history.map((message) => message.id));
  const attachedDrafts = new Set<string>();
  for (const message of history) {
    if (message.role === "user") {
      const text = withoutSelectionLines(message.content);
      if (!text.trim()) continue;
      display.push({
        id: message.id,
        role: "user",
        text,
        at: messageTime(message),
        streaming: false,
      });
      continue;
    }
    if (message.role !== "assistant") continue;
    const draft = drafts[message.id];
    if (draft) attachedDrafts.add(message.id);
    const choice = chooseAssistantText(message.content, draft);
    const streaming = Boolean(draft && !draft.done);
    if (!choice.text.trim() && !streaming) continue;
    display.push({
      id: message.id,
      role: "assistant",
      text: choice.text,
      at: messageTime(message) ?? draft?.at,
      streaming,
    });
  }
  for (const id of order) {
    if (attachedDrafts.has(id) || historyIds.has(id)) continue;
    const draft = drafts[id];
    if (!draft) continue;
    if (!draft.text.trim() && draft.done) continue;
    const trimmed = draft.text.trim();
    if (
      trimmed &&
      history.some((message) => message.role === "assistant" && message.content.trim() === trimmed)
    ) {
      continue;
    }
    display.push({
      id,
      role: "assistant",
      text: draft.text,
      at: draft.at,
      streaming: !draft.done,
    });
  }
  return display;
}
