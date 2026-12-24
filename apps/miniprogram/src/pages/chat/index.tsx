import { Button, ScrollView, Text, Textarea, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AccountProfile, me, signOut } from "../../api/auth";
import {
  chatErrorMessage,
  fetchHistoryPage,
  fetchMainThread,
  fetchThreadContext,
  fetchThreads,
  type HistoryPageResponse,
  renameThread,
  startRun,
  type ThreadSummary,
} from "../../api/chat";
import { clearToken } from "../../api/session";
import { useConversationStream } from "../../chat/use-conversation-stream";
import { formatMessageTime, titleFromText } from "../../lib/format";
import { newId } from "../../lib/ids";
import {
  type AguiMessage,
  buildDisplayMessages,
  buildRunMessages,
  type DisplayMessage,
  normalizeThreadMessages,
  prependHistoryPage,
  refreshHistoryWithPersisted,
} from "../../lib/messages";
import type { RunEnded } from "../../lib/stream-state";
import "./index.scss";

interface ActiveThread {
  id: string;
  existing: boolean;
  name: string | null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function MessageBubble({ message }: { message: DisplayMessage }) {
  const isUser = message.role === "user";
  const time = formatMessageTime(message.at);
  const hasText = Boolean(message.text);
  const showThinking = message.streaming && !hasText;
  return (
    <View className={`chat__row ${isUser ? "chat__row--user" : "chat__row--assistant"}`}>
      <View className={`chat__bubble ${isUser ? "chat__bubble--user" : "chat__bubble--assistant"}`}>
        {hasText ? (
          <Text className="chat__bubble-text" userSelect>
            {message.text}
            {message.streaming ? "▍" : ""}
          </Text>
        ) : null}
        {showThinking ? <Text className="chat__typing">正在思考…</Text> : null}
        {time ? (
          <Text className={`chat__time ${isUser ? "chat__time--user" : ""}`}>{time}</Text>
        ) : null}
      </View>
    </View>
  );
}

export default function ChatPage() {
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [thread, setThread] = useState<ActiveThread | null>(null);
  const threadRef = useRef<ActiveThread | null>(null);
  const threadIdRef = useRef<string | null>(null);

  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const threadsRef = useRef<ThreadSummary[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [threadsError, setThreadsError] = useState<string | null>(null);

  const [history, setHistory] = useState<AguiMessage[]>([]);
  const historyRef = useRef<AguiMessage[]>([]);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyNonce, setHistoryNonce] = useState(0);
  const [hasOlder, setHasOlder] = useState(false);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [sendingRunId, setSendingRunId] = useState<string | null>(null);
  const [sendingError, setSendingError] = useState<string | null>(null);
  const handledRunIdRef = useRef<string | null>(null);

  const [scrollSerial, setScrollSerial] = useState(0);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const stream = useConversationStream(thread?.id ?? "", Boolean(thread));
  const streamState = stream.state;
  const retryStream = stream.retry;
  const getStreamState = stream.getState;

  const applyThread = useCallback((next: ActiveThread | null) => {
    threadRef.current = next;
    threadIdRef.current = next?.id ?? null;
    setThread(next);
  }, []);

  const patchThread = useCallback((id: string, patch: Partial<ActiveThread>) => {
    const current = threadRef.current;
    if (!current || current.id !== id) return;
    const next = { ...current, ...patch };
    threadRef.current = next;
    setThread(next);
  }, []);

  const setHistoryValue = useCallback((next: AguiMessage[]) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  const mutateHistory = useCallback((updater: (prev: AguiMessage[]) => AguiMessage[]) => {
    const next = updater(historyRef.current);
    historyRef.current = next;
    setHistory(next);
  }, []);

  const setThreadsValue = useCallback((next: ThreadSummary[]) => {
    threadsRef.current = next;
    setThreads(next);
  }, []);

  const refreshThreads = useCallback(
    async (showLoading = false) => {
      if (!mountedRef.current) return;
      if (showLoading) setThreadsLoading(true);
      setThreadsError(null);
      try {
        const page = await fetchThreads();
        if (!mountedRef.current) return;
        setThreadsValue(Array.isArray(page.threads) ? page.threads : []);
      } catch (error) {
        if (!mountedRef.current) return;
        setThreadsError(chatErrorMessage(error, "加载会话列表失败"));
      } finally {
        if (mountedRef.current && showLoading) setThreadsLoading(false);
      }
    },
    [setThreadsValue],
  );

  const loadProfile = useCallback(async () => {
    try {
      const next = await me();
      if (mountedRef.current) setProfile(next);
    } catch {
      // 账号信息只用于抽屉底部展示；401 已由请求层跳转登录页。
    }
  }, []);

  const boot = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    void refreshThreads(true);
    void loadProfile();
    try {
      const main = await fetchMainThread();
      if (!mountedRef.current) return;
      const known = threadsRef.current.find((item) => item.id === main.threadId);
      applyThread({
        id: main.threadId,
        existing: main.existing,
        name: known?.name?.trim() || null,
      });
    } catch (error) {
      if (mountedRef.current) setBootError(chatErrorMessage(error, "加载对话失败"));
    } finally {
      if (mountedRef.current) setBooting(false);
    }
  }, [applyThread, loadProfile, refreshThreads]);

  useEffect(() => {
    void boot();
  }, [boot]);

  // 会话列表可能比主线程晚返回：补上当前会话的标题。
  useEffect(() => {
    if (!thread) return;
    const matched = threads.find((item) => item.id === thread.id);
    const name = matched?.name?.trim();
    if (name && name !== thread.name) patchThread(thread.id, { name });
  }, [thread, threads, patchThread]);

  useEffect(() => {
    const title = thread ? thread.name?.trim() || "新对话" : "对话";
    void Taro.setNavigationBarTitle({ title }).catch(() => undefined);
  }, [thread]);

  // 切换会话或重试加载历史：清空本会话的本地状态后重新拉第一页。
  useEffect(() => {
    if (!thread) return;
    const threadId = thread.id;
    pendingIdsRef.current = new Set();
    handledRunIdRef.current = null;
    setHistoryValue([]);
    setHasOlder(false);
    setOlderCursor(null);
    setHistoryError(null);
    setSendingError(null);
    if (!thread.existing) {
      setHistoryLoading(false);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    fetchHistoryPage(threadId)
      .then((page) => {
        if (cancelled) return;
        setHistoryValue(normalizeThreadMessages(Array.isArray(page.messages) ? page.messages : []));
        setHasOlder(Boolean(page.hasMore));
        setOlderCursor(page.before ?? null);
      })
      .catch((error) => {
        if (!cancelled) setHistoryError(chatErrorMessage(error, "加载历史消息失败"));
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // 只跟随会话切换与手动重试；existing 在首轮回复收尾时会翻转，不应触发重载。
  }, [thread?.id, historyNonce, setHistoryValue]);

  const retryHistory = useCallback(() => setHistoryNonce((value) => value + 1), []);

  const loadOlder = useCallback(async () => {
    const threadId = threadIdRef.current;
    const cursor = olderCursor;
    if (!threadId || !cursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await fetchHistoryPage(threadId, cursor);
      if (!mountedRef.current || threadIdRef.current !== threadId) return;
      const normalized = normalizeThreadMessages(Array.isArray(page.messages) ? page.messages : []);
      mutateHistory((prev) => prependHistoryPage(normalized, prev));
      setHasOlder(Boolean(page.hasMore));
      setOlderCursor(page.before ?? null);
    } catch (error) {
      if (mountedRef.current) {
        void Taro.showToast({ title: chatErrorMessage(error, "加载更早消息失败"), icon: "none" });
      }
    } finally {
      if (mountedRef.current) setLoadingOlder(false);
    }
  }, [loadingOlder, mutateHistory, olderCursor]);

  const autoNameThread = useCallback(
    async (threadId: string, text: string) => {
      const name = titleFromText(text);
      if (!name) return;
      const current = threadRef.current;
      if (current && current.id === threadId && !current.name) {
        patchThread(threadId, { name });
      }
      setThreadsValue(
        threadsRef.current.map((item) =>
          item.id === threadId && !item.name?.trim() ? { ...item, name } : item,
        ),
      );
      try {
        await renameThread(threadId, name);
      } catch {
        // 自动命名失败不阻挡对话；后续可在其他端重命名。
      }
    },
    [patchThread, setThreadsValue],
  );

  const finishRun = useCallback(
    async (ended: RunEnded) => {
      if (ended.status === "error") {
        setSendingError(ended.message ? `回复生成失败：${ended.message}` : "回复生成失败，请重试");
      }
      const threadId = threadIdRef.current;
      // 等运行时把助手消息写进 Rich Threads，再刷新尾页做对账。
      await delay(350);
      let page: HistoryPageResponse | null = null;
      if (threadId) {
        try {
          page = await fetchHistoryPage(threadId);
        } catch {
          try {
            await delay(900);
            page = await fetchHistoryPage(threadId);
          } catch {
            page = null;
          }
        }
      }
      if (!mountedRef.current) return;
      if (threadId && threadIdRef.current === threadId) {
        if (page) {
          const normalized = normalizeThreadMessages(
            Array.isArray(page.messages) ? page.messages : [],
          );
          const refreshed = refreshHistoryWithPersisted(
            historyRef.current,
            normalized,
            pendingIdsRef.current,
          );
          for (const id of refreshed.resolvedPendingIds) pendingIdsRef.current.delete(id);
          setHistoryValue(refreshed.messages);
          if (page.hasMore) setHasOlder(true);
          if (page.before) setOlderCursor((prev) => prev ?? page.before);
          patchThread(threadId, { existing: true });
        } else {
          setSendingError("回复已生成，但刷新会话历史失败，请切换会话后重试");
        }
      }
      sendingRef.current = false;
      setSending(false);
      setSendingRunId(null);
      void refreshThreads();
    },
    [patchThread, refreshThreads, setHistoryValue],
  );

  const runEnded = streamState.runEnded;
  useEffect(() => {
    if (!sending || !sendingRunId || !runEnded || runEnded.runId !== sendingRunId) return;
    if (handledRunIdRef.current === sendingRunId) return;
    handledRunIdRef.current = sendingRunId;
    void finishRun(runEnded);
  }, [finishRun, runEnded, sending, sendingRunId]);

  const handleSend = useCallback(async () => {
    const active = threadRef.current;
    const text = input.trim();
    if (!active || !text || sendingRef.current) return;
    const latest = getStreamState();
    if (latest.phase !== "live") {
      setSendingError("实时通道尚未连接，请稍候再试");
      return;
    }
    if (latest.activeRunId) {
      setSendingError("还有一条回复正在生成，请稍候再试");
      return;
    }
    if (historyLoading || historyError) {
      setSendingError(
        historyError ? "历史消息尚未加载成功，请先重试加载" : "正在加载历史消息，请稍候",
      );
      return;
    }
    const threadId = active.id;
    const existingMessages = historyRef.current;
    const needsContext = existingMessages.length > 0 || hasOlder;
    const runId = newId();
    const userMessage = normalizeThreadMessages([
      { id: newId(), role: "user", content: text, metadata: { at: new Date().toISOString() } },
    ])[0];
    if (!userMessage) return;

    sendingRef.current = true;
    setSending(true);
    setSendingRunId(runId);
    setSendingError(null);
    setInput("");
    pendingIdsRef.current.add(userMessage.id);
    mutateHistory((prev) => [...prev, userMessage]);
    const shouldAutoName = !active.existing;

    try {
      let contextMessages: AguiMessage[] = existingMessages;
      if (needsContext) {
        const context = await fetchThreadContext(threadId);
        if (!mountedRef.current) return;
        if (threadIdRef.current !== threadId) {
          pendingIdsRef.current.delete(userMessage.id);
          sendingRef.current = false;
          setSending(false);
          setSendingRunId(null);
          return;
        }
        const normalizedServer = normalizeThreadMessages(
          Array.isArray(context.messages) ? context.messages : [],
        );
        const serverUserTexts = new Set(
          normalizedServer
            .filter((message) => message.role === "user")
            .map((message) => message.content.trim())
            .filter(Boolean),
        );
        const pendingLocal: AguiMessage[] = [];
        for (const message of existingMessages) {
          if (!pendingIdsRef.current.has(message.id)) continue;
          if (message.role === "user") {
            const textValue = message.content.trim();
            if (textValue && serverUserTexts.has(textValue)) {
              pendingIdsRef.current.delete(message.id);
              continue;
            }
          }
          pendingLocal.push(message);
        }
        contextMessages = normalizeThreadMessages([...normalizedServer, ...pendingLocal]);
      }
      const runMessages = buildRunMessages(contextMessages, userMessage);
      const response = await startRun(threadId, runId, runMessages);
      if (!mountedRef.current) return;
      if (sendingRef.current) {
        const actualRunId =
          typeof response.runId === "string" && response.runId ? response.runId : runId;
        if (actualRunId !== runId) setSendingRunId(actualRunId);
      }
      if (shouldAutoName) void autoNameThread(threadId, text);
    } catch (error) {
      if (!mountedRef.current) return;
      const current = getStreamState();
      const runSeen =
        current.activeRunId === runId ||
        current.runEnded?.runId === runId ||
        Object.values(current.drafts).some((draft) => draft.runId === runId);
      if (runSeen) {
        setSendingError("连接响应异常，但回复仍在生成中…");
        return;
      }
      pendingIdsRef.current.delete(userMessage.id);
      mutateHistory((prev) => prev.filter((message) => message.id !== userMessage.id));
      setInput((prev) => (prev.trim() ? prev : text));
      sendingRef.current = false;
      setSending(false);
      setSendingRunId(null);
      setSendingError(chatErrorMessage(error, "发送失败，请重试"));
    }
  }, [
    autoNameThread,
    getStreamState,
    hasOlder,
    historyError,
    historyLoading,
    input,
    mutateHistory,
  ]);

  const openDrawer = useCallback(() => {
    setDrawerOpen(true);
    void refreshThreads(threadsRef.current.length === 0);
  }, [refreshThreads]);

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const selectThread = useCallback(
    (summary: ThreadSummary) => {
      if (sendingRef.current) return;
      setDrawerOpen(false);
      setInput("");
      setSendingError(null);
      if (threadIdRef.current === summary.id) {
        const name = summary.name?.trim();
        if (name) patchThread(summary.id, { name });
        return;
      }
      applyThread({ id: summary.id, existing: true, name: summary.name?.trim() || null });
    },
    [applyThread, patchThread],
  );

  const startNewThread = useCallback(() => {
    if (sendingRef.current) return;
    setDrawerOpen(false);
    setInput("");
    setSendingError(null);
    const current = threadRef.current;
    if (current && !current.existing && historyRef.current.length === 0) return;
    applyThread({ id: newId(), existing: false, name: null });
  }, [applyThread]);

  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
    } catch {
      // 网络异常也要清掉本地令牌，回到登录页。
    } finally {
      clearToken();
      if (mountedRef.current) setSigningOut(false);
      void Taro.reLaunch({ url: "/pages/login/index" });
    }
  }, [signingOut]);

  const streamPhase = streamState.phase;
  const remoteRunning = streamState.activeRunId !== null;
  const generating = sending || remoteRunning;
  const streamLive = streamPhase === "live";

  const displayMessages = useMemo(
    () => buildDisplayMessages(history, streamState.drafts, streamState.order),
    [history, streamState.drafts, streamState.order],
  );
  const hasStreamingBubble = displayMessages.some(
    (message) => message.role === "assistant" && message.streaming,
  );
  const showTyping = generating && !hasStreamingBubble;
  const lastDisplay = displayMessages[displayMessages.length - 1];
  const tailSignature = `${lastDisplay?.id ?? "none"}:${lastDisplay?.text.length ?? 0}:${
    lastDisplay?.streaming ? 1 : 0
  }:${showTyping ? 1 : 0}:${generating ? 1 : 0}`;

  useEffect(() => {
    setScrollSerial((value) => value + 1);
  }, [tailSignature]);

  const drawerThreads = useMemo(() => {
    if (!thread) return threads;
    if (threads.some((item) => item.id === thread.id)) return threads;
    return [{ id: thread.id, agentId: "default", name: thread.name }, ...threads];
  }, [thread, threads]);

  const sendDisabled =
    !thread ||
    !input.trim() ||
    generating ||
    !streamLive ||
    booting ||
    historyLoading ||
    Boolean(historyError);
  const sendLabel = generating ? "生成中" : "发送";
  const endAnchorId = `chat-end-${scrollSerial}`;
  const profileName = profile?.displayName?.trim() ?? "";
  const accountName = profileName || profile?.email || "微信用户";
  const accountEmail = profileName && profile?.email ? profile.email : null;

  return (
    <View className="chat">
      <View className="chat__header">
        <View className="chat__nav-button" onClick={openDrawer}>
          <Text className="chat__nav-button-text">会话</Text>
        </View>
        <View className="chat__header-center">
          {generating ? <Text className="chat__header-status">正在回复…</Text> : null}
        </View>
        <View
          className={`chat__nav-button ${generating || booting ? "chat__nav-button--disabled" : ""}`}
          onClick={startNewThread}
        >
          <Text className="chat__nav-button-text">新对话</Text>
        </View>
      </View>

      {thread && (streamPhase === "connecting" || streamPhase === "reconnecting") ? (
        <View className="chat__notice">
          <Text className="chat__notice-text">
            {streamPhase === "connecting" ? "正在连接实时通道…" : "实时通道重连中…"}
          </Text>
        </View>
      ) : null}
      {thread && streamPhase === "error" ? (
        <View className="chat__notice chat__notice--error">
          <Text className="chat__notice-text">{streamState.error ?? "实时通道连接失败"}</Text>
          <Button className="chat__notice-action" size="mini" onClick={retryStream}>
            重试
          </Button>
        </View>
      ) : null}

      {bootError ? (
        <View className="chat__center">
          <Text className="chat__error-text">{bootError}</Text>
          <Button className="chat__primary-button" onClick={() => void boot()}>
            重试
          </Button>
        </View>
      ) : booting || !thread ? (
        <View className="chat__center">
          <Text className="chat__muted">正在加载对话…</Text>
        </View>
      ) : (
        <View className="chat__body">
          <ScrollView
            className="chat__messages"
            scrollY
            enhanced
            showScrollbar={false}
            scrollIntoView={scrollSerial > 0 ? endAnchorId : undefined}
          >
            <View className="chat__messages-inner">
              {hasOlder ? (
                <View className="chat__older-wrap">
                  <Button
                    className="chat__older-button"
                    size="mini"
                    loading={loadingOlder}
                    disabled={loadingOlder}
                    onClick={() => void loadOlder()}
                  >
                    加载更早的消息
                  </Button>
                </View>
              ) : null}

              {historyLoading ? (
                <View className="chat__messages-state">
                  <Text className="chat__muted">正在加载历史消息…</Text>
                </View>
              ) : historyError ? (
                <View className="chat__messages-state">
                  <Text className="chat__error-text">{historyError}</Text>
                  <Button className="chat__primary-button" onClick={retryHistory}>
                    重试
                  </Button>
                </View>
              ) : displayMessages.length === 0 && !generating ? (
                <View className="chat__empty">
                  <Text className="chat__empty-title">有什么可以帮你？</Text>
                  <Text className="chat__empty-text">
                    提问、查行情、看研报或做分析，灵悟会在这里流式回复。
                  </Text>
                </View>
              ) : (
                <>
                  {displayMessages.map((message) => (
                    <MessageBubble key={message.id} message={message} />
                  ))}
                  {showTyping ? (
                    <View className="chat__row chat__row--assistant">
                      <View className="chat__bubble chat__bubble--assistant">
                        <Text className="chat__typing">正在思考…</Text>
                      </View>
                    </View>
                  ) : null}
                </>
              )}
              <View id={endAnchorId} className="chat__end" />
            </View>
          </ScrollView>

          <View className="chat__composer">
            {sendingError ? (
              <View className="chat__composer-error">
                <Text className="chat__composer-error-text">{sendingError}</Text>
              </View>
            ) : null}
            <View className="chat__composer-row">
              <Textarea
                className="chat__input"
                value={input}
                placeholder={generating ? "回复生成中，可先输入下一条…" : "输入消息…"}
                maxlength={4000}
                autoHeight
                showConfirmBar={false}
                disableDefaultPadding
                cursorSpacing={24}
                onInput={(event) => setInput(event.detail.value)}
              />
              <Button
                className={`chat__send ${sendDisabled ? "chat__send--disabled" : ""}`}
                disabled={sendDisabled}
                onClick={() => void handleSend()}
              >
                {sendLabel}
              </Button>
            </View>
          </View>
        </View>
      )}

      {drawerOpen ? (
        <View className="chat__overlay">
          <View className="chat__mask" onClick={closeDrawer} />
          <View className="chat__drawer">
            <View className="chat__drawer-header">
              <Text className="chat__drawer-title">会话</Text>
              <View className="chat__drawer-close" onClick={closeDrawer}>
                <Text className="chat__drawer-close-text">关闭</Text>
              </View>
            </View>
            <View
              className={`chat__new-thread ${generating ? "chat__new-thread--disabled" : ""}`}
              onClick={startNewThread}
            >
              <Text className="chat__new-thread-text">＋ 新对话</Text>
            </View>
            {threadsError ? (
              <View className="chat__drawer-error">
                <Text className="chat__error-text">{threadsError}</Text>
                <Button
                  className="chat__link-button"
                  size="mini"
                  onClick={() => void refreshThreads(true)}
                >
                  重试
                </Button>
              </View>
            ) : null}
            <ScrollView className="chat__thread-list" scrollY>
              <View className="chat__thread-list-inner">
                {drawerThreads.length === 0 ? (
                  <View className="chat__thread-empty">
                    <Text className="chat__muted">
                      {threadsLoading ? "正在加载会话…" : "还没有历史会话"}
                    </Text>
                  </View>
                ) : (
                  drawerThreads.map((item) => {
                    const active = item.id === thread?.id;
                    const name =
                      item.name?.trim() || (active ? thread?.name?.trim() : "") || "新对话";
                    const time = formatMessageTime(item.updatedAt ?? item.lastRunAt ?? undefined);
                    return (
                      <View
                        key={item.id}
                        className={`chat__thread-item ${
                          active ? "chat__thread-item--active" : ""
                        } ${generating ? "chat__thread-item--disabled" : ""}`}
                        onClick={() => selectThread(item)}
                      >
                        <Text className="chat__thread-name">{name}</Text>
                        <View className="chat__thread-meta">
                          {active ? <Text className="chat__thread-badge">当前</Text> : null}
                          {time ? <Text className="chat__thread-time">{time}</Text> : null}
                        </View>
                      </View>
                    );
                  })
                )}
              </View>
            </ScrollView>
            <View className="chat__drawer-footer">
              <View className="chat__account">
                <Text className="chat__account-name">{accountName}</Text>
                {accountEmail ? <Text className="chat__account-email">{accountEmail}</Text> : null}
              </View>
              <Button
                className="chat__signout"
                size="mini"
                loading={signingOut}
                disabled={signingOut}
                onClick={() => void handleSignOut()}
              >
                退出登录
              </Button>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}
