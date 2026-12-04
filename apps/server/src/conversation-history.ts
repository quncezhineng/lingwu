import { z } from "zod";
import { AppError } from "./errors.ts";

/** Share cloud snapshots between pages; a local run invalidates them immediately. */
export class ConversationHistory<T extends { id: string; role: string }> {
  private readonly snapshots = new Map<string, { messages: T[]; version: number; at: number }>();
  private readonly pending = new Map<
    string,
    { request: Promise<T[]>; version: Promise<number>; resolved?: number }
  >();
  constructor(
    private readonly read: (owner: string, threadId: string) => Promise<T[]>,
    private readonly version: (owner: string, threadId: string) => Promise<number>,
    private readonly now = Date.now,
  ) {}
  /**
   * 读取某线程的云端正文快照（30 秒内可复用）。
   *
   * 提速要点：冷读时「版本号」（读本地会话流记录）与「正文」（读云端 Rich Threads）
   * 互不依赖，改为**并发发出**（见 load）——数据库在异地时，这一步就把打开会话多等的
   * 一整次跨区往返（实测约 0.6~1.3 秒）省掉了。命中未过期快照时仍先核对版本号，保证
   * 本地刚跑完的一轮不会被旧快照盖住；版本号变了才另起一笔新的读取。
   */
  async messages(owner: string, threadId: string): Promise<T[]> {
    const key = JSON.stringify([owner, threadId]);
    const snapshot = this.snapshots.get(key);
    if (snapshot && this.now() - snapshot.at < 30_000) {
      const version = await this.version(owner, threadId);
      if (snapshot.version === version) return snapshot.messages;
    }
    // 已有一笔在途读取：版本号没变就复用它，避免重复打云端；变了才另起一笔，避免旧快照盖住新一轮。
    const running = this.pending.get(key);
    if (running) {
      const version = await this.version(owner, threadId);
      if (running.resolved === version) return running.request;
      // 在途读取的版本号还没取到时，等它一起比对再决定，避免误复用旧快照。
      if (running.resolved === undefined)
        return running.version.then((startedAt) =>
          startedAt === version ? running.request : this.load(key, owner, threadId),
        );
    }
    return this.load(key, owner, threadId);
  }
  private load(key: string, owner: string, threadId: string): Promise<T[]> {
    const version = this.version(owner, threadId);
    const request = Promise.all([version, this.read(owner, threadId)])
      .then(([startedAt, messages]) => {
        // A slower read started before a new run must not replace its newer snapshot.
        if ((this.snapshots.get(key)?.version ?? -1) > startedAt) return messages;
        this.snapshots.delete(key);
        this.snapshots.set(key, { messages, version: startedAt, at: this.now() });
        if (this.snapshots.size > 20) {
          const oldest = this.snapshots.keys().next().value;
          if (oldest !== undefined) this.snapshots.delete(oldest);
        }
        return messages;
      })
      .finally(() => {
        if (this.pending.get(key)?.request === request) this.pending.delete(key);
      });
    const entry: { request: Promise<T[]>; version: Promise<number>; resolved?: number } = {
      request,
      version,
    };
    this.pending.set(key, entry);
    // 记住已取到的版本号，供并发请求同步比对（省掉一次额外的跨区往返）。
    void version.then(
      (startedAt) => {
        entry.resolved = startedAt;
      },
      () => {},
    );
    return request;
  }
}

/**
 * 本地留存的一条单聊副本（实时归档或回放窗口重建）。
 *
 * 与云端消息的区别：云端是主副本，这里是「本地也留了一份」的补充——当云端在
 * 「被暂停/中断」的 run 上没落最终正文时，用它把缺的回复补回来。
 */
export interface RecoveredMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at?: string;
}

/** 从副本自带的 `at` 里取时间；拿不到返回 0（排到最前）。 */
function recoveredTime(message: RecoveredMessage): number {
  const at = message.at;
  return typeof at === "string" && Number.isFinite(Date.parse(at)) ? Date.parse(at) : 0;
}

/**
 * 把云端正文与本地留存副本合并。
 *
 * 背景：单聊正文由 CopilotKit Rich Threads 托管，但它在「被暂停/中断」的 run 上
 * 不会持久化最终正文，历史接口于是缺一段回复。这里把本地留存的副本（实时归档 +
 * 回放窗口重建）按 messageId 补进云端列表：
 * - 只补云端没有的 id，绝不覆盖云端内容（云端始终是主副本）；
 * - 补进来的按时间排在末尾，避免打乱云端已有顺序；
 * - 同一 id 的多份副本由调用方先去重（见 app.ts 的 recoverThreadMessages）。
 */
export function mergeRecoveredMessages<T extends { id: string; role: string }>(
  cloud: readonly T[],
  recovered: readonly RecoveredMessage[],
): T[] {
  if (recovered.length === 0) return [...cloud];
  const known = new Set(cloud.map((message) => message.id));
  const extras = recovered
    .filter((item) => item.text && !known.has(item.id))
    .sort((a, b) => recoveredTime(a) - recoveredTime(b))
    .map(
      (item) =>
        ({
          id: item.id,
          role: item.role,
          content: item.text,
          ...(item.at ? { metadata: { at: item.at } } : {}),
        }) as unknown as T,
    );
  if (extras.length === 0) return [...cloud];
  return [...cloud, ...extras];
}

export const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.string().min(1).max(500).optional(),
});

/**
 * 把会话流记录的消息时间挂到 `metadata.at` 上。
 *
 * Rich Threads 保存的消息体不带时间戳，而回复下面要显示的时间正好是流里
 * 这条消息第一次出现的时间。挂在 `metadata` 上是 AG-UI 消息模型允许的字段，
 * 回传给模型时会被忽略，不会影响上下文。
 */
export function withMessageTimes<
  T extends { id: string; role: string; metadata?: Record<string, unknown> },
>(messages: readonly T[], times: Readonly<Record<string, string>>): readonly T[] {
  if (!Object.keys(times).length) return messages;
  return messages.map((message) => {
    const at = times[message.id];
    // 已经有时间（例如未来某天由上游写入）就不覆盖。
    if (!at || message.metadata?.at) return message;
    return { ...message, metadata: { ...message.metadata, at } } as T;
  });
}

/**
 * 单条工具结果正文上限。
 *
 * 客户端只展示每条工具结果的前 12K 字符（见 apps/mobile/src/tool-step.tsx 的 RESULT_LIMIT），
 * 但有些工具会一次性产出数 MB 结果：`agent_status` 会带回整份任务清单（含每篇简报全文），
 * 桌面/浏览器工具会带回 base64 截图。这些结果原样下发会让打开会话的请求膨胀到数 MB，
 * 是「加载对话」久等的主因。这里统一截断到展示所需的大小（保留开头，工具任务 id 一般在前部）。
 */
const MESSAGE_CONTENT_LIMIT = 64_000;

/**
 * 截断超大正文，只对工具结果生效（用户/助手正文是真人输入，保持原样）。
 * 截断保留开头，尾注说明省略了多少字符，避免看起来像数据丢失。
 */
export function capMessageContent<T extends { role?: string; content?: unknown }>(
  messages: readonly T[],
): T[] {
  return messages.map((message) => {
    if (message.role !== "tool") return message;
    const content = message.content;
    if (typeof content !== "string" || content.length <= MESSAGE_CONTENT_LIMIT) return message;
    const omitted = content.length - MESSAGE_CONTENT_LIMIT;
    return {
      ...message,
      content: `${content.slice(0, MESSAGE_CONTENT_LIMIT)}\n…(省略 ${omitted} 个字符)`,
    } as T;
  });
}

/** Page visible messages, keeping the tool results attached to their assistant. */
export function conversationHistoryPage<T extends { id: string; role: string }>(
  messages: readonly T[],
  { limit, before }: z.infer<typeof historyQuery>,
) {
  const end = before === undefined ? messages.length : messages.findIndex((m) => m.id === before);
  if (end < 0)
    throw new AppError(
      "The history position is no longer available. Reload the conversation.",
      409,
    );
  let start = end;
  let count = 0;
  while (start > 0) {
    const message = messages[--start];
    if (message.role === "user" || message.role === "assistant") count += 1;
    if (count === limit) break;
  }
  return {
    messages: capMessageContent(messages.slice(start, end)),
    hasMore: start > 0,
    before: start > 0 ? messages[start].id : null,
  };
}
