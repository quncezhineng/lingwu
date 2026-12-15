/**
 * 公开分享页的正文模型。
 *
 * 分享内容来自服务端的 `GET /s/:id/data`，字段可能因历史数据缺失，
 * 所以统一在这里做一次防御式解析：前端只渲染解析成功的记录。
 */

/** 分享页上的一个内容块。 */
export interface SharedSegment {
  kind: "question" | "answer";
  text: string;
}

/** 一条公开分享的对话内容。 */
export interface SharedConversation {
  id: string;
  /** 用户提问；可能为空（例如会话首条就是助手消息）。 */
  question: string;
  /** 助手回复的原始 Markdown。 */
  answer: string;
  /** 按对话顺序排列的内容块；分享页按它渲染。 */
  segments: SharedSegment[];
  createdAt: string;
}

/** 校验并收拢任意值里的内容块数组；形状不对的项直接丢弃。 */
function parseSegments(value: unknown): SharedSegment[] {
  if (!Array.isArray(value)) return [];
  const segments: SharedSegment[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { kind, text } = item as Record<string, unknown>;
    if (kind !== "question" && kind !== "answer") continue;
    if (typeof text !== "string" || !text.trim()) continue;
    segments.push({ kind, text });
  }
  return segments;
}

/** 把接口返回值收成模型；没有任何内容或结构不对时返回 null，由调用方兜错误态。 */
export function parseSharedConversation(value: unknown): SharedConversation | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (typeof input.id !== "string" || !input.id) return null;
  const question = typeof input.question === "string" ? input.question : "";
  const answer = typeof input.answer === "string" ? input.answer : "";
  // 内容块优先；改造前的单条分享没有这个字段，退回「提问 + 回复」两块。
  const parsed = parseSegments(input.segments);
  const segments: SharedSegment[] = parsed.length
    ? parsed
    : [
        ...(question.trim() ? [{ kind: "question" as const, text: question }] : []),
        ...(answer.trim() ? [{ kind: "answer" as const, text: answer }] : []),
      ];
  // 既没有正文、也没有内容块：这不是一条有效分享，别渲染空白页。
  if (!segments.length) return null;
  return {
    id: input.id,
    question,
    answer,
    segments,
    createdAt: typeof input.createdAt === "string" ? input.createdAt : "",
  };
}

/** 页脚日期：与服务端分享页一致，用 `YYYY-MM-DD`。时间不可解析时返回空串。 */
export function formatShareDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
