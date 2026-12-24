import type { AguiMessage } from "../lib/messages";
import { toRunMessage } from "../lib/messages";
import { ApiError, request } from "./request";

export const HISTORY_PAGE_SIZE = 30;

export interface MainThread {
  threadId: string;
  existing: boolean;
}

export interface ThreadSummary {
  id: string;
  agentId?: string;
  name?: string | null;
  archived?: boolean;
  createdAt?: string;
  updatedAt?: string;
  lastRunAt?: string | null;
}

export interface ThreadListResponse {
  threads: ThreadSummary[];
  nextCursor?: string | null;
}

export interface HistoryPageResponse {
  messages: unknown[];
  hasMore: boolean;
  before: string | null;
}

export interface ThreadContextResponse {
  messages: unknown[];
}

export interface RunAgentResponse {
  threadId?: string;
  runId?: string;
  joinToken?: string;
}

export function fetchMainThread(): Promise<MainThread> {
  return request<MainThread>("/api/main-thread");
}

export function fetchThreads(limit = 20): Promise<ThreadListResponse> {
  return request<ThreadListResponse>(`/api/copilotkit/threads?agentId=default&limit=${limit}`);
}

/** 重命名走服务端 POST 代理（小程序 wx.request 不支持 PATCH）。 */
export function renameThread(threadId: string, name: string): Promise<ThreadSummary> {
  return request<ThreadSummary>(`/api/conversation/threads/${encodeURIComponent(threadId)}/name`, {
    method: "POST",
    body: { name },
  });
}

export function fetchHistoryPage(
  threadId: string,
  before?: string | null,
): Promise<HistoryPageResponse> {
  const query = `limit=${HISTORY_PAGE_SIZE}${before ? `&before=${encodeURIComponent(before)}` : ""}`;
  return request<HistoryPageResponse>(
    `/api/conversation/threads/${encodeURIComponent(threadId)}/messages?${query}`,
  );
}

export function fetchThreadContext(threadId: string): Promise<ThreadContextResponse> {
  return request<ThreadContextResponse>(
    `/api/conversation/threads/${encodeURIComponent(threadId)}/context`,
  );
}

export function startRun(
  threadId: string,
  runId: string,
  messages: readonly AguiMessage[],
): Promise<RunAgentResponse> {
  return request<RunAgentResponse>("/api/copilotkit/agent/default/run", {
    method: "POST",
    body: {
      threadId,
      runId,
      state: null,
      messages: messages.map(toRunMessage),
      tools: [],
      context: [],
      forwardedProps: {},
    },
  });
}

/** 把接口错误翻译成用户能看懂的中文提示。 */
export function chatErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    switch (error.status) {
      case 401:
        return "登录已失效，请重新登录";
      case 403:
        return "没有权限访问该会话";
      case 404:
        return "会话不存在或已被删除";
      case 409:
        return "上一条回复还在生成中，请稍候再试";
      case 429:
        return "操作过于频繁，请稍候再试";
      case 502:
      case 504:
        return "云端服务暂时不可用，请稍后重试";
      case 503:
        return "尚未配置可用的模型，请先在桌面端完成配置后再试";
      case 0:
        return error.message || fallback;
      default:
        return error.message || fallback;
    }
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
