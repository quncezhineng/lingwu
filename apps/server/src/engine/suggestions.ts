import type { ModelConnection } from "../model-settings.ts";
import { completeText } from "./tanstack-agent.ts";

/**
 * 对话追问建议：看完助手一条回复后，替用户想好接下来最可能想问的三个问题。
 *
 * 出题依据三份材料：① 助手刚才的回复；② 用户刚才的提问；③ 用户的长期记忆
 * （持仓 / 关注标的 / 偏好等，见 `memories`）——让问题既贴着这一轮的具体对象，
 * 又能落到用户真正关心的仓位上。
 *
 * 这是纯「锦上添花」的活：模型不可用、超时或输出不合规时返回空数组，前端不展示
 * 建议即可，绝不阻塞对话本身。所以这里不需要兜底文案，只需要把话说清楚——
 * 要贴着这一轮的具体对象出题，不要泛泛而问。
 */
const SYSTEM = [
  "你在帮一个投研助手想「用户接下来最想问什么」。用户刚看完助手的一条回复，",
  "你要给出 3 个他会想继续追问的问题，点一下就能直接发给助手。",
  "要求：",
  "  · 必须抓住这一轮里出现过的具体对象：公司名 / 股票代码 / 财务指标 / 数字 / 事件。不要问通用问题；",
  "  · 参考用户长期记忆里的持仓、关注标的与偏好：当这一轮与用户自己关注的标的或仓位相关时，优先顺着他的仓位与关注点出题；",
  "  · 三条之间角度要岔开，例如：追一个数字或原因、问一个影响或后续、问一个横向对比或历史规律；",
  "  · 用用户的口吻提问，主语可省略；每句不超过 20 个字，以问号结尾；",
  "  · 使用对话本身的语言；不要复述助手已经答过的内容，不要写「我可以帮你」这种助手口吻，不要编号、不要前缀。",
  '只输出一个 JSON 字符串数组，形如 ["...", "...", "..."]，不要任何解释或 Markdown。',
].join("\n");

/** 解析层保留一点余量：太长的显然不是用户可以一键发出的追问，直接丢掉。 */
const MAX_SUGGESTION_CHARS = 60;
/** 前端固定展示三条，这里也按三条收敛。 */
export const SUGGESTION_COUNT = 3;
/** 后台小任务，慢过这个时间就放弃，别让请求悬挂。 */
export const SUGGESTION_TIMEOUT_MS = 12_000;
/** 单条记忆注入时的裁剪长度：记忆正文可能很长，只取摘要部分当背景即可。 */
const MAX_MEMORY_CHARS = 120;
/** 记忆条数上限：按新→旧只带最近这批，兼顾「用上用户的记忆」与提示词预算。 */
const MAX_MEMORY_ITEMS = 15;

export interface FollowUpTurn {
  role: "user" | "assistant";
  content: string;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/**
 * 把最近若干轮对话排成提示词：明确的「用户刚才的提问 + 助手刚才的回复」为主，
 * 用户的长期记忆与更早的轮次只作背景，避免模型拿上一轮的对象来出题。
 *
 * `memories` 期望按新→旧排好（调用方负责排序），这里只取最近 `MAX_MEMORY_ITEMS` 条。
 */
export function suggestionPrompt(
  turns: readonly FollowUpTurn[],
  memories: readonly string[] = [],
): string {
  const recent = turns
    .map((turn) => ({ role: turn.role, content: turn.content.trim() }))
    .filter((turn) => turn.content.length > 0)
    .slice(-6);
  const lastUser = [...recent].reverse().find((turn) => turn.role === "user");
  const lastAssistant = [...recent].reverse().find((turn) => turn.role === "assistant");
  const lines: string[] = [];
  const known = memories
    .map((memory) => memory.trim())
    .filter((memory) => memory.length > 0)
    .slice(0, MAX_MEMORY_ITEMS);
  if (known.length > 0) {
    lines.push("## 用户的长期记忆（帮助理解他关注什么，出题时可结合这些背景）");
    for (const memory of known) lines.push(`- ${clip(memory, MAX_MEMORY_CHARS)}`);
    lines.push("");
  }
  const earlier = recent.filter((turn) => turn !== lastUser && turn !== lastAssistant);
  if (earlier.length > 0) {
    lines.push("## 更早的对话（仅供理解背景，不必针对它出题）");
    for (const turn of earlier)
      lines.push(`${turn.role === "user" ? "用户" : "助手"}：${clip(turn.content, 300)}`);
    lines.push("");
  }
  lines.push("## 用户刚才的提问");
  lines.push(lastUser ? clip(lastUser.content, 800) : "（无）");
  lines.push("");
  lines.push("## 助手刚才的回复");
  lines.push(lastAssistant ? clip(lastAssistant.content, 1600) : "（无）");
  return lines.join("\n");
}

/**
 * 解析模型输出，容忍 ```json 包裹、前后废话和多余的键。
 *
 * 抠不出合规字符串就返回空数组由调用方降级——宁可不展示建议，也不要给用户
 * 一条答非所问的假追问。
 */
export function parseSuggestionReply(raw: string): string[] {
  const text = raw.trim();
  if (!text) return [];
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const items: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string") continue;
    const value = entry.trim().replace(/\s+/g, " ");
    if (!value || value.length > MAX_SUGGESTION_CHARS || seen.has(value)) continue;
    seen.add(value);
    items.push(value);
    if (items.length === SUGGESTION_COUNT) break;
  }
  return items;
}

export interface SuggestFollowUpsInput {
  model: string;
  connection?: ModelConnection;
  /** 按时间正序排列的对话消息（用户 / 助手）。 */
  turns: readonly FollowUpTurn[];
  /** 用户的长期记忆正文，按新→旧排列，作为出题背景。 */
  memories?: readonly string[];
  signal?: AbortSignal;
}

/** 生成追问建议。模型不可用、超时或输出不合规时抛出，由路由降级为空数组。 */
export async function suggestFollowUps(input: SuggestFollowUpsInput): Promise<string[]> {
  const raw = await completeText({
    model: input.model,
    connection: input.connection,
    system: SYSTEM,
    prompt: suggestionPrompt(input.turns, input.memories ?? []),
    // 建议是后台小任务：没给 signal 就自己兜个短超时，超时即降级不展示。
    signal: input.signal ?? AbortSignal.timeout(SUGGESTION_TIMEOUT_MS),
  });
  return parseSuggestionReply(raw);
}
