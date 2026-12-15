import type { LingWuApi } from "./api";

/** 分享内容块的类型：提问或回复。 */
export type ShareSegmentKind = "question" | "answer";

/** 分享页上的一个内容块，按数组顺序渲染。 */
export interface ShareSegment {
  kind: ShareSegmentKind;
  /** 原始 Markdown；提问按纯文本渲染。 */
  text: string;
}

/**
 * 对话里可勾选的一段内容。
 * `id` 仅用于勾选面板内部定位与去重，发布时不下发。
 */
export interface ShareBlock extends ShareSegment {
  id: string;
}

/**
 * 发布分享所需的内容。
 * - 新的多段流程：用户勾选若干内容块，只传 `segments`；
 * - 旧的单条流程：只传 `question` + `answer`（分享素材卡片等）。
 */
export interface ShareInput {
  /** 用户提问；旧的单条分享使用。 */
  question?: string;
  /** 助手回复的原始 Markdown；旧的单条分享使用。 */
  answer?: string;
  /** 用户勾选的内容块；新的多段分享使用，优先于 question / answer。 */
  segments?: ShareSegment[];
}

/**
 * 把对话内容发布成一张公开网页，返回可分享的绝对链接。
 *
 * 服务端生成不可猜的短 id 并持久化，`GET /s/:id` 无需登录即可阅读。
 */
export async function publishShare(api: LingWuApi, input: ShareInput): Promise<string> {
  const result = await api.request<{ id: string; url: string }>("/api/shares", input);
  if (!result?.url) throw new Error("Share link was not returned.");
  return result.url;
}
