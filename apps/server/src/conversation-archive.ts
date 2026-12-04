import { type BaseEvent, EventType } from "@ag-ui/core";
import { finalize, type Observable, tap } from "rxjs";
import type { Store } from "./db.ts";
import { backgroundFailure } from "./log.ts";

/**
 * 单聊消息归档的 kind。
 *
 * 单聊正文由 CopilotKit 的 Rich Threads 托管，本服务本地只保留一个会滚动的回放
 * 窗口（见 `ConversationStream`，默认 2000 条 / 8MB），窗口外的历史在本地没有任何
 * 副本，用户提问的正文甚至从不落本地。为了「永久保存」，这里在消息经过本服务时
 * 把完整正文再落一份到自有库——复用 `records` 表，因此会自动进 Supabase。
 *
 * 只想长期保存 / 导出对话时读这张表即可，不依赖 CopilotKit 云是否还在。
 */
export const ARCHIVE_KIND = "conversation_messages";

/** 归档的一条消息：只记录「哪一轮、谁、说了什么、什么时候」，便于长期保存与导出。 */
export interface ArchivedMessage {
  id: string;
  threadId: string;
  role: "user" | "assistant";
  text: string;
  /**
   * 消息时间。实时归档一定有；从 CopilotKit 回填的历史消息本身不带时间戳，
   * 此时留空而不是拿「现在」冒充——宁可空着，也不制造错误的时间。
   */
  at?: string;
  /** 由一次性回填写入的标记，便于与实时归档区分。 */
  backfilled?: true;
}

/**
 * 把 AG-UI 消息的 content 抽成纯文本。
 *
 * content 既可能是字符串，也可能是 text part 数组；两种形态都要能落库，否则
 * 多模态入参下的提问正文会静默丢失。
 */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is Record<string, unknown> => Boolean(part) && typeof part === "object")
    .filter((part) => part.type === "text")
    .map((part) =>
      typeof part.text === "string"
        ? part.text
        : typeof part.content === "string"
          ? part.content
          : "",
    )
    .join("");
}

/**
 * 正在累积的一条助手回复。
 *
 * 真实模型（TanStack 转换器）只发 `TEXT_MESSAGE_CHUNK`，正文分散在成百上千个增量
 * 事件里，既没有 START 也没有 END，所以必须自己攒起来、由「一轮结束」触发落库。
 */
interface Draft {
  messageId: string;
  text: string;
  /** 这条回复第一次出现在流里的时间，用来当归档时间（不是「落库那一刻」）。 */
  at: string;
}

/**
 * 单聊对话的归档旁路。
 *
 * 只读不改：不动事件、顺序或错误语义，也不参与模型上下文装配。任何一次落库失败
 * 都只记日志——归档是补充副本，不能因为它让正在进行的对话失败。
 */
export class ConversationArchive {
  /** 正在累积的助手消息：`owner\0threadId\0messageId` → 草稿。 */
  private readonly drafting = new Map<string, Draft>();

  constructor(
    private readonly db: Store,
    private readonly now = () => new Date().toISOString(),
  ) {}

  /** 草稿按 owner+threadId 隔离：不同线程并发跑 run 时不会互相把内容提前落库。 */
  private key(owner: string, threadId: string, messageId: string) {
    return `${owner}\u0000${threadId}\u0000${messageId}`;
  }

  /**
   * 归档一条用户提问。
   *
   * 用户消息只出现在请求的 `input.messages` 里、不走 AG-UI 事件流，所以必须在请求
   * 入口单独落库，否则提问正文在本地一份都没有。
   */
  async userMessage(
    owner: string,
    threadId: string,
    message: { id?: string; content?: unknown },
  ): Promise<void> {
    if (!owner || !threadId || !message.id) return;
    const text = messageText(message.content);
    if (!text) return;
    await this.persist(owner, threadId, message.id, "user", text);
  }

  /**
   * 包一层 AG-UI 事件流：边转发边把助手正文拼起来，一轮结束时落库。
   *
   * 用 `tap` 而不是再次订阅：底层 observable 只被订阅一次（订阅两次会重跑模型），
   * 归档只是搭在既有管道上的旁路。再用 `finalize` 兜底：无论正常结束、出错还是被
   * 取消（用户点了暂停/后台断开），都把这一轮还没落库的正文写进归档——被中断的 run
   * 的正文正是最容易在别处丢失的一段。
   */
  observe(owner: string, threadId: string, source: Observable<BaseEvent>): Observable<BaseEvent> {
    return source.pipe(
      tap((event) => this.consume(owner, threadId, event)),
      finalize(() => void this.flush(owner, threadId)),
    );
  }

  private consume(owner: string, threadId: string, event: BaseEvent) {
    const type = event.type;
    // RUN_FINISHED / RUN_ERROR 不带 messageId，但它们标志着一轮结束：先把这一轮
    // 已累积的正文落库，避免「回复只活在内存里」。被暂停的 run 也会发 RUN_FINISHED。
    if (type === EventType.RUN_FINISHED || type === EventType.RUN_ERROR) {
      void this.flush(owner, threadId);
      return;
    }
    // `EventType` 是枚举，`event.type` 比较不会窄化联合类型；AG-UI 事件字段按项目
    // 惯例用可选断言取用（见 `ConversationStream.rememberTime`）。
    const messageId = (event as { messageId?: unknown }).messageId;
    if (typeof messageId !== "string" || !messageId) return;
    const key = this.key(owner, threadId, messageId);
    if (type === EventType.TEXT_MESSAGE_START) {
      this.drafting.set(key, { messageId, text: "", at: this.now() });
      return;
    }
    if (type === EventType.TEXT_MESSAGE_CONTENT || type === EventType.TEXT_MESSAGE_CHUNK) {
      const delta = (event as { delta?: unknown }).delta;
      // 真实模型只发 CHUNK，没有 START/END；个别提供方会先发 CONTENT 再发 START，
      // 所以缺 START 时按空串起头，避免丢正文。两种增量事件一视同仁地累积。
      const draft = this.drafting.get(key) ?? { messageId, text: "", at: this.now() };
      draft.text += typeof delta === "string" ? delta : "";
      this.drafting.set(key, draft);
      return;
    }
    if (type === EventType.TEXT_MESSAGE_END) {
      const draft = this.drafting.get(key);
      this.drafting.delete(key);
      if (draft?.text)
        void this.persist(owner, threadId, messageId, "assistant", draft.text, { at: draft.at });
    }
  }

  /**
   * 把某个线程还没落库的助手正文写入归档。
   *
   * 在一轮结束时调用（RUN_FINISHED / RUN_ERROR，以及流关闭的兜底）。按线程过滤，
   * 避免一条线程收尾时把另一条线程正在写的草稿提前落库。同一 messageId 覆盖写，
   * 重复调用不会产生副本。
   */
  private async flush(owner: string, threadId: string): Promise<void> {
    const prefix = `${owner}\u0000${threadId}\u0000`;
    const jobs: Promise<boolean>[] = [];
    for (const [key, draft] of [...this.drafting]) {
      if (!key.startsWith(prefix)) continue;
      this.drafting.delete(key);
      if (draft.text)
        jobs.push(
          this.persist(owner, threadId, draft.messageId, "assistant", draft.text, { at: draft.at }),
        );
    }
    await Promise.all(jobs);
  }

  /**
   * 读某线程已归档的消息（按写入时间倒序）。
   *
   * 历史接口在云端 Rich Threads 缺正文时用它补齐——归档是本地永久副本，
   * 比云端更早、更完整地留下过不少被中断 run 的正文。
   */
  async forThread(owner: string, threadId: string): Promise<ArchivedMessage[]> {
    if (!owner || !threadId) return [];
    return this.db.listByField<ArchivedMessage>(owner, ARCHIVE_KIND, "threadId", threadId);
  }

  /**
   * 回填一条历史消息（不经事件流）。
   *
   * 供一次性回填脚本使用：把 CopilotKit 里已存在的单聊历史直接写入归档。
   * 只收用户与助手的正文消息，工具消息等一律跳过；返回是否真的写入。
   * 同一 messageId 覆盖写，重复执行不会产生副本。
   */
  async backfill(
    owner: string,
    threadId: string,
    message: { id?: string; role?: string; content?: unknown },
  ): Promise<boolean> {
    if (!owner || !threadId || !message.id) return false;
    if (message.role !== "user" && message.role !== "assistant") return false;
    const text = messageText(message.content);
    if (!text) return false;
    return this.persist(owner, threadId, message.id, message.role, text, { backfilled: true });
  }

  /** 同一 messageId 覆盖写（records 是 upsert），重试不会产生重复副本。 */
  private async persist(
    owner: string,
    threadId: string,
    id: string,
    role: ArchivedMessage["role"],
    text: string,
    extra?: { backfilled?: true; at?: string },
  ): Promise<boolean> {
    try {
      // 回填的历史消息没有可靠时间，就不写 at（见 ArchivedMessage.at 的说明）。
      // 实时归档优先用「正文第一次出现在流里的时间」，拿不到才退回当前时间。
      const record: ArchivedMessage = extra?.backfilled
        ? { id, threadId, role, text, backfilled: true }
        : { id, threadId, role, text, at: extra?.at ?? this.now() };
      await this.db.put<ArchivedMessage>(owner, ARCHIVE_KIND, record);
      return true;
    } catch (error) {
      backgroundFailure("conversation.archive", error);
      return false;
    }
  }
}
