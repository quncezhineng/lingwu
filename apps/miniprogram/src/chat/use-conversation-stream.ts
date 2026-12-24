import Taro from "@tarojs/taro";
import { useCallback, useEffect, useRef, useState } from "react";
import { expireSession } from "../api/request";
import { readToken } from "../api/session";
import { API_URL } from "../config";
import { createSseParser } from "../lib/sse";
import {
  applyControlMessage,
  applyEnvelope,
  type ConversationStreamState,
  initialStreamState,
  type StreamEnvelope,
} from "../lib/stream-state";
import { createUtf8Decoder } from "../lib/utf8";

class StreamRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = true,
  ) {
    super(message);
    this.name = "StreamRequestError";
  }
}

interface SseHandlers {
  onOpen(): void;
  onText(text: string): void;
  onError(error: Error): void;
  onClose(): void;
}

interface SseTransport {
  close(): void;
}

function statusError(status: number): StreamRequestError {
  if (status === 401) return new StreamRequestError("登录已失效，请重新登录。", status, false);
  if (status === 403) return new StreamRequestError("没有权限访问该会话。", status, false);
  if (status === 404) return new StreamRequestError("该会话已不存在。", status, false);
  return new StreamRequestError(`实时连接失败（${status}）`);
}

// wx.request 的 timeout 上限没有可靠文档；长连接自己管理心跳和重连，这里给足 10 分钟。
const STREAM_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * 用 wx.request 的分块传输（enableChunked + onChunkReceived）订阅 SSE。
 * 每次连接读取最新令牌；401/403/404 视为不可重试错误。
 */
function openStream(url: string, after: number | null, handlers: SseHandlers): SseTransport {
  let closed = false;
  let opened = false;
  let finished = false;
  let badStatus: number | undefined;

  const failLater = (error: StreamRequestError): SseTransport => {
    const timer = setTimeout(() => {
      if (!closed) handlers.onError(error);
    }, 0);
    return {
      close() {
        closed = true;
        clearTimeout(timer);
      },
    };
  };

  const token = readToken();
  if (!token) {
    return failLater(new StreamRequestError("登录已失效，请重新登录。", 401, false));
  }

  const decoder = createUtf8Decoder();
  const finish = (action: () => void) => {
    if (finished) return;
    finished = true;
    action();
  };
  const markOpen = () => {
    if (opened || closed || finished) return;
    opened = true;
    handlers.onOpen();
  };

  const task = (() => {
    try {
      return Taro.request<unknown, unknown>({
        url,
        method: "GET",
        timeout: STREAM_TIMEOUT_MS,
        enableChunked: true,
        header: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
          ...(after === null ? {} : { "Last-Event-ID": String(after) }),
        },
      });
    } catch {
      return null;
    }
  })();

  if (!task) {
    return failLater(new StreamRequestError("无法建立实时连接，请稍后重试。"));
  }

  if (typeof task.onChunkReceived !== "function") {
    void task.catch(() => undefined);
    try {
      task.abort();
    } catch {
      // Ignore abort failures while reporting the unsupported runtime.
    }
    return failLater(
      new StreamRequestError("当前微信版本不支持流式回复，请升级微信后重试。", undefined, false),
    );
  }

  if (typeof task.onHeadersReceived === "function") {
    task.onHeadersReceived((result) => {
      if (closed || finished || badStatus !== undefined) return;
      const status = (result as unknown as { statusCode?: unknown }).statusCode;
      if (typeof status !== "number") return;
      if (status >= 200 && status < 300) {
        markOpen();
      } else {
        badStatus = status;
      }
    });
  }

  task.onChunkReceived((result) => {
    if (closed || finished || badStatus !== undefined) return;
    markOpen();
    const text = decoder.push(result.data);
    if (text) handlers.onText(text);
  });

  void task
    .then((response) => {
      if (closed) return;
      const status =
        typeof response.statusCode === "number" ? response.statusCode : (badStatus ?? 0);
      const effective = badStatus ?? status;
      if (effective < 200 || effective >= 300) {
        finish(() => handlers.onError(statusError(effective)));
        return;
      }
      if (!opened) markOpen();
      const tail = decoder.flush();
      if (tail) handlers.onText(tail);
      finish(() => handlers.onClose());
    })
    .catch(() => {
      if (closed) return;
      finish(() => handlers.onError(new StreamRequestError("实时连接中断，请检查网络后重试。")));
    });

  return {
    close() {
      closed = true;
      try {
        task.abort();
      } catch {
        // Already finished or aborted.
      }
    },
  };
}

const HEARTBEAT_TIMEOUT_MS = 45_000;
const MAX_RECONNECT_ATTEMPTS = 12;

function reconnectDelay(attempt: number) {
  const base = Math.min(15_000, 500 * 2 ** attempt);
  // Jitter prevents many clients from reconnecting in the same instant after an outage.
  return base + Math.floor(Math.random() * Math.min(400, base / 4));
}

export interface ConversationStreamControl {
  state: ConversationStreamState;
  /** 读取最新状态：异步流程（如发送失败回查）里不能沿用渲染时的快照。 */
  getState(): ConversationStreamState;
  retry(): void;
}

/**
 * 订阅一个会话的 SSE 镜像流（自动带游标续传）。
 *
 * 断线后按指数退避重连并从最后应用的序号续传；心跳看门狗兜底半开连接；
 * 切换会话 / 卸载时中断请求并清理全部定时器。
 */
export function useConversationStream(
  threadId: string,
  enabled: boolean,
): ConversationStreamControl {
  const [state, setState] = useState<ConversationStreamState>(initialStreamState);
  const stateRef = useRef(state);
  const [nonce, setNonce] = useState(0);

  const commit = useCallback((next: ConversationStreamState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  // Switching threads must never show the previous thread's in-flight text.
  useEffect(() => {
    const fresh = initialStreamState();
    stateRef.current = fresh;
    setState(fresh);
  }, [threadId]);

  useEffect(() => {
    if (!enabled || !threadId) {
      const idle = { ...stateRef.current, phase: "idle" as const, activeRunId: null };
      stateRef.current = idle;
      setState(idle);
      return;
    }

    let disposed = false;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let transport: SseTransport | undefined;
    let gaveUp = false;
    // Every transport gets a generation. A late callback from a connection we
    // already replaced must never apply text to the new connection's state.
    let generation = 0;

    const parser = createSseParser((message) => {
      if (disposed) return;
      if (message.event === "ready" || message.event === "stream_error") {
        commit(applyControlMessage(stateRef.current, message));
        return;
      }
      if (message.event !== "agui") return;
      let envelope: StreamEnvelope;
      try {
        envelope = JSON.parse(message.data) as StreamEnvelope;
      } catch {
        return;
      }
      if (!envelope || typeof envelope !== "object" || !envelope.event) return;
      const next = applyEnvelope(stateRef.current, envelope);
      commit(next);
      if (next.resync && !disposed) {
        // A hole means the current connection lost at least one frame. Reconnect
        // immediately with the last applied id; the server replays the missing
        // suffix from its ledger. Do not wait for the 45-second watchdog.
        attempt = 0;
        reconnectNow();
      }
    });

    const clearTimers = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      if (watchdog) clearTimeout(watchdog);
      watchdog = undefined;
    };

    const detach = () => {
      generation += 1;
      transport?.close();
      transport = undefined;
      parser.reset();
    };

    const reconnectNow = () => {
      if (disposed || gaveUp) return;
      clearTimers();
      detach();
      commit({
        ...stateRef.current,
        phase: stateRef.current.applied ? "live" : "reconnecting",
      });
      reconnectTimer = setTimeout(connect, 25);
    };

    const schedule = (error?: Error) => {
      if (disposed || gaveUp) return;
      detach();
      // A transport can report both an error and a close. Keep one pending retry.
      if (reconnectTimer) return;
      const retryable = !(error instanceof StreamRequestError) || error.retryable;
      if (!retryable) {
        gaveUp = true;
        clearTimers();
        if (error instanceof StreamRequestError && error.status === 401) expireSession();
        commit({ ...stateRef.current, phase: "error", error: error?.message });
        return;
      }
      if (attempt >= MAX_RECONNECT_ATTEMPTS) {
        gaveUp = true;
        clearTimers();
        commit({
          ...stateRef.current,
          phase: "error",
          error: error?.message || "实时通道重连失败，请稍后重试。",
        });
        return;
      }
      const delay = reconnectDelay(attempt++);
      commit({
        ...stateRef.current,
        phase: "reconnecting",
        ...(error ? { error: error.message } : {}),
      });
      reconnectTimer = setTimeout(connect, delay);
    };

    const armWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        schedule(new StreamRequestError("实时通道长时间无响应，正在重连。"));
      }, HEARTBEAT_TIMEOUT_MS);
    };

    function connect() {
      if (disposed || gaveUp) return;
      reconnectTimer = undefined;
      if (watchdog) clearTimeout(watchdog);
      watchdog = undefined;
      if (attempt === 0)
        commit({
          ...stateRef.current,
          phase: stateRef.current.applied ? "live" : "connecting",
        });
      const after = stateRef.current.lastEventId;
      parser.reset();
      armWatchdog();
      const connection = ++generation;
      const current = () => !disposed && connection === generation;
      const query = after === null ? "" : `?after=${after}`;
      transport = openStream(
        `${API_URL}/api/conversation/stream/${encodeURIComponent(threadId)}${query}`,
        after,
        {
          onOpen() {
            if (!current()) return;
            armWatchdog();
            commit({ ...stateRef.current, phase: "live", error: undefined });
          },
          onText(text) {
            if (!current()) return;
            // Only a connection that actually delivers bytes proves the transport is
            // healthy. Resetting in onOpen would let an open-then-close loop retry
            // forever at the base delay.
            attempt = 0;
            armWatchdog();
            parser.push(text);
          },
          onError(error) {
            if (!current()) return;
            schedule(error);
          },
          onClose() {
            if (!current()) return;
            // Some proxies close a complete frame without the trailing blank line.
            parser.end();
            schedule();
          },
        },
      );
    }

    connect();
    return () => {
      disposed = true;
      clearTimers();
      detach();
    };
  }, [commit, enabled, nonce, threadId]);

  const retry = useCallback(() => setNonce((value) => value + 1), []);
  const getState = useCallback(() => stateRef.current, []);
  return { state, retry, getState };
}
