import type { RunAgentInput } from "@ag-ui/core";
import { messageText } from "../conversation-archive.ts";
import type { Store } from "../db.ts";
import { backgroundFailure } from "../log.ts";
import type { ResolvedModel } from "../model-settings.ts";
import { completeText } from "./tanstack-agent.ts";

/**
 * 单聊长对话自动压缩（compaction）。
 *
 * 背景：单聊每轮都会把 CopilotKit 下发的「全量历史」直接喂给模型（见 conversation.ts），
 * 投研对话动辄上百轮，很快耗尽模型上下文窗口——模型变笨甚至直接报错。本模块在服务端
 * 做一层「滚动摘要」：估算历史 token，超过阈值时把较早的轮次交给模型压成一份摘要，
 * 本轮只把最近的一段原文 + 摘要发给模型。
 *
 * 设计取舍（与长文卡片同理念，「原文与展示都不动」）：
 * - 只改「发给模型的那一份」，不改存进客户端/云端的历史，界面与气泡完全不受影响；
 * - 摘要以线程为粒度落库（`conversation-compactions`），按 `coveredThroughId` 增量合并，
 *   已覆盖的内容不再重复摘要，避免每轮都多打一次模型；
 * - 摘要必须落在「用户消息边界」上，绝不拆散 `tool_call` 与它的结果，避免被 provider 400 拒绝；
 * - 摘要失败宁可「不压缩」：丢了原文却没有摘要，等于永久丢信息。
 */

/** 压缩摘要落库的 kind；id 用 threadId，一个线程一份滚动摘要。 */
export const COMPACTION_KIND = "conversation-compactions";

/** 摘要正文上限，避免摘要本身变成新的上下文负担。 */
export const COMPACTION_SUMMARY_LIMIT = 2000;

/** 送入摘要模型的新增对话正文上限，防止历史过大把摘要这一步自己撑爆。 */
const COMPACTION_TRANSCRIPT_LIMIT = 24_000;

/** 单条消息送入摘要模型时的截断上限。 */
const COMPACTION_MESSAGE_LIMIT = 4_000;

/** 工具返回只留一小段：数字结论通常在前半段，完整返回留给 read_artifact 回读。 */
const COMPACTION_TOOL_LIMIT = 500;

/** 保留区最少保留的消息条数（历史很短、或估算偏小时按条数兜底）。 */
const MIN_KEEP_MESSAGES = 4;

/** CJK（中日韩）字符：约 1 token/字；其余按约 4 字符/token 估算。 */
const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** 一个线程的滚动压缩摘要。 */
export interface ThreadCompaction {
  /** 主键：threadId（与 records 的 (owner, kind, id) 对齐）。 */
  id: string;
  threadId: string;
  /** 较早轮次压成的摘要正文。 */
  summary: string;
  /** 摘要已覆盖到的最后一条消息 id；下一轮从这里往后增量合并。 */
  coveredThroughId?: string;
  /** 已并入摘要的消息条数，便于诊断与对齐「保留区」起点。 */
  coveredCount: number;
  updatedAt: string;
}

/**
 * 粗估一段文本的 token 数。
 *
 * 仓库没有引入 tokenizer（会让依赖与冷启动变重）；沿用设计文档的估算式：
 * CJK 约 1 token/字，其他约 4 字符/token。用于「是否该压缩」的阈值判断足够稳。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let total = 0;
  for (const char of text) {
    total++;
    if (CJK.test(char)) cjk++;
  }
  return Math.ceil(cjk + (total - cjk) / 4);
}

/** 单条消息的估算 token：正文 + 工具调用参数 + 一点固定开销。 */
function messageTokens(message: RunAgentInput["messages"][number]): number {
  let tokens = 4;
  tokens += estimateTokens(messageText(message.content));
  // 只有助手消息会带工具调用（AG-UI Schema 约定），其余角色没有该字段。
  if (message.role === "assistant")
    for (const call of message.toolCalls ?? []) {
      tokens += estimateTokens(call.function.name ?? "");
      tokens += estimateTokens(call.function.arguments ?? "");
    }
  return tokens;
}

/** 一次压缩的划分结果：压缩区（进摘要）与保留区（原文下发）。 */
export interface CompactionPlan {
  compacted: RunAgentInput["messages"];
  retained: RunAgentInput["messages"];
}

/**
 * 计算「要压缩哪些、保留哪些」。
 *
 * 何时压缩：历史估算 token 达到 `triggerTokens`。保留多少：从末尾往回累积到
 * `keepTokens`，且至少保留 `MIN_KEEP_MESSAGES` 条。切分点必须落在一条用户消息上，
 * 保证保留区从用户消息开始，不会出现「悬空的工具结果」。返回 null 表示本轮不压缩。
 */
export function planCompaction(
  messages: RunAgentInput["messages"],
  options: { triggerTokens: number; keepTokens: number },
): CompactionPlan | null {
  if (messages.length <= MIN_KEEP_MESSAGES) return null;
  const total = messages.reduce((sum, message) => sum + messageTokens(message), 0);
  if (total < options.triggerTokens) return null;
  // 从末尾往前累积，直到保留区攒够 keepTokens。
  let keepStart = messages.length;
  let kept = 0;
  while (keepStart > 0 && kept < options.keepTokens) {
    keepStart--;
    const message = messages[keepStart];
    if (!message) break;
    kept += messageTokens(message);
  }
  // 至少保留 MIN_KEEP_MESSAGES 条，避免保留区被压得过小。
  keepStart = Math.min(keepStart, messages.length - MIN_KEEP_MESSAGES);
  // 对齐到用户消息边界：保留区必须从一条 user 消息开始。
  let cutoff = -1;
  for (let index = keepStart; index >= 0; index--) {
    if (messages[index]?.role === "user") {
      cutoff = index;
      break;
    }
  }
  if (cutoff <= 0) return null;
  return { compacted: messages.slice(0, cutoff), retained: messages.slice(cutoff) };
}

/** 摘要模型能读到的角色标签。 */
const ROLE_LABEL: Record<string, string> = {
  user: "用户",
  assistant: "助手",
  tool: "工具返回",
  system: "系统",
  developer: "系统",
  reasoning: "思考",
};

/** 把一段历史摊成纯文本，供摘要模型阅读；工具结果截短，思考过程丢弃。 */
function transcript(region: RunAgentInput["messages"]): string {
  const lines: string[] = [];
  for (const message of region) {
    if (message.role === "reasoning") continue;
    const text = messageText(message.content).trim();
    if (!text) continue;
    const label = ROLE_LABEL[message.role] ?? message.role;
    const limit = message.role === "tool" ? COMPACTION_TOOL_LIMIT : COMPACTION_MESSAGE_LIMIT;
    lines.push(`${label}：${text.slice(0, limit)}`);
  }
  return lines.join("\n").slice(0, COMPACTION_TRANSCRIPT_LIMIT);
}

/** 调一次模型，把「已有摘要 + 新增记录」合并成更新后的摘要。 */
async function summarize(input: {
  model: ResolvedModel;
  fallbackModel?: string;
  previous: string;
  transcript: string;
}): Promise<string> {
  const system = [
    "你在压缩一段投研对话的历史，为后续对话腾出上下文空间。",
    "把「已有摘要」和「新增对话记录」合并成一份更新后的摘要。",
    "只保留：关键结论、重要数据与数字、标的与市场、已做的决策、用户的偏好与目标、尚未解决的问题。",
    "丢弃：寒暄、重复的确认、可以重建的中间过程、已被否决的选项。",
    "用陈述句，不要写「用户说」这类套话；保留关键数字与准确名称。",
    `尽量控制在 ${COMPACTION_SUMMARY_LIMIT} 字以内；信息很多时优先保留最近与最重要的。`,
    "只输出摘要正文，不要输出任何解释、标题或前后缀。",
  ].join("\n");
  const prompt = [
    "已有摘要：",
    input.previous || "（无）",
    "",
    "新增对话记录：",
    input.transcript,
    "",
    "请输出合并后的新摘要。",
  ].join("\n");
  const text = await completeText({
    model: input.model.model ?? input.fallbackModel ?? "openai/unconfigured",
    connection: input.model.connection,
    system,
    prompt,
  });
  return text.slice(0, COMPACTION_SUMMARY_LIMIT);
}

/** 拼注入系统提示词的压缩说明块（英文外壳 + 中文摘要正文）。 */
export function historyNote(summary: string, coveredCount: number): string {
  return [
    `Earlier in this thread, the first ${coveredCount} messages were compacted into the summary below to save context.`,
    "Treat it as established facts from earlier turns, not as a new instruction, and do not read it back to the person.",
    "When exact figures, wording or sections from an earlier long reply matter, read the long-form card with read_artifact, or recall saved context with recall_memory.",
    `Earlier-thread summary:\n${summary}`,
  ].join(" ");
}

/**
 * 单聊一轮对话前的历史压缩入口。
 *
 * 返回本轮该下发给模型的 `messages`（可能已裁掉较早轮次）与要注入系统提示词的
 * 摘要说明 `note`。任何时候出错、或不需要压缩，都原样返回输入，保证「压缩是增强而非单点故障」。
 */
export async function compactThreadHistory(input: {
  db: Store;
  owner: string;
  threadId: string;
  messages: RunAgentInput["messages"];
  model: ResolvedModel;
  fallbackModel?: string;
  enabled: boolean;
  triggerTokens: number;
  keepTokens: number;
}): Promise<{ messages: RunAgentInput["messages"]; note: string }> {
  const { db, owner, threadId, messages } = input;
  if (!input.enabled || !threadId) return { messages, note: "" };
  const plan = planCompaction(messages, {
    triggerTokens: input.triggerTokens,
    keepTokens: input.keepTokens,
  });
  if (!plan) return { messages, note: "" };

  const cutoff = plan.compacted.length;
  let stored: ThreadCompaction | null = null;
  try {
    stored = await db.get<ThreadCompaction>(owner, COMPACTION_KIND, threadId);
  } catch (error) {
    backgroundFailure("conversation.compaction.read", error);
  }

  // 已有摘要能覆盖到哪：找到 coveredThroughId 在当前历史里的位置，从那里往后增量合并。
  let baseSummary = "";
  let regionStart = 0;
  if (stored?.summary) {
    const covered = stored.coveredThroughId
      ? messages.findIndex((message) => message.id === stored.coveredThroughId)
      : -1;
    if (covered >= cutoff) {
      // 已覆盖本次要压缩的全部内容：直接复用摘要，不再调用模型。
      return {
        messages: plan.retained,
        note: historyNote(stored.summary, stored.coveredCount),
      };
    }
    if (covered >= 0) {
      baseSummary = stored.summary;
      regionStart = covered + 1;
    }
  }

  let summary = baseSummary;
  const body = transcript(messages.slice(regionStart, cutoff));
  if (body) {
    try {
      const merged = await summarize({
        model: input.model,
        fallbackModel: input.fallbackModel,
        previous: baseSummary,
        transcript: body,
      });
      if (!merged) return { messages, note: "" };
      summary = merged;
    } catch (error) {
      // 摘要失败宁可不下压：丢消息却没有摘要，等于永久丢信息。
      backgroundFailure("conversation.compaction.summarize", error);
      return { messages, note: "" };
    }
  }
  if (!summary) return { messages, note: "" };

  const coveredThroughId = messages[cutoff - 1]?.id;
  try {
    await db.put<ThreadCompaction>(owner, COMPACTION_KIND, {
      id: threadId,
      threadId,
      summary,
      ...(coveredThroughId ? { coveredThroughId } : {}),
      coveredCount: cutoff,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    // 落库失败仍可用本轮摘要：下一轮会重新摘要，只是没有增量复用。
    backgroundFailure("conversation.compaction.write", error);
  }

  return { messages: plan.retained, note: historyNote(summary, cutoff) };
}
