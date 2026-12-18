import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import type {
  AgentMailAttachment,
  AgentMailbox,
  AgentMailboxListResponse,
  AgentMailboxPatch,
  AgentMailDecision,
  AgentMailMessage,
  AgentMailMessageStatus,
  AgentMailReplyInput,
  AgentMailSendInput,
  AgentMailThread,
  AgentMailThreadMessagesResponse,
  AgentMailThreadView,
} from "../../../packages/domain/src";
import { Text, TextInput } from "./app-text";
import { saveAuthenticatedFile } from "./file-export";
import { type TranslationKey, useTranslation } from "./i18n";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from "./icons";
import { copyText } from "./message-share";
import { StatusBadge, type StatusTone } from "./status-badge";
import {
  Button,
  Card,
  CheckRow,
  colors,
  ErrorNotice,
  Field,
  radius,
  SectionHeading,
  s,
  space,
  timeLabel,
} from "./ui";
import { useWorkspace } from "./workspace";

const MESSAGE_STATUS_KEYS: Record<AgentMailMessageStatus, TranslationKey> = {
  received: "agentMail.messageStatusReceived",
  quarantined: "agentMail.messageStatusQuarantined",
  accepted: "agentMail.messageStatusAccepted",
  dispatched: "agentMail.messageStatusDispatched",
  processing: "agentMail.messageStatusProcessing",
  drafted: "agentMail.messageStatusDrafted",
  awaiting_approval: "agentMail.messageStatusAwaitingApproval",
  sent: "agentMail.messageStatusSent",
  failed: "agentMail.messageStatusFailed",
  bounced: "agentMail.messageStatusBounced",
  ignored: "agentMail.messageStatusIgnored",
  rejected: "agentMail.messageStatusRejected",
};

const THREAD_STATE_KEYS: Record<AgentMailThread["state"], TranslationKey> = {
  open: "agentMail.threadOpen",
  quarantined: "agentMail.threadQuarantined",
  archived: "agentMail.threadArchived",
};

function messageStatusTone(status: AgentMailMessageStatus): StatusTone {
  switch (status) {
    case "awaiting_approval":
    case "quarantined":
      return "waiting";
    case "sent":
      return "done";
    case "failed":
    case "bounced":
    case "rejected":
      return "failed";
    case "ignored":
      return "paused";
    default:
      return "running";
  }
}

function threadStateTone(state: AgentMailThread["state"]): StatusTone {
  if (state === "quarantined") return "waiting";
  if (state === "archived") return "paused";
  return "done";
}

function directionLabelKey(direction: AgentMailMessage["direction"]): TranslationKey {
  if (direction === "outbound") return "agentMail.directionOutbound";
  if (direction === "draft") return "agentMail.directionDraft";
  return "agentMail.directionInbound";
}

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function formatKb(size: number): string {
  return (size / 1024).toFixed(size >= 10 * 1024 ? 0 : 1);
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

const LOCAL_PART_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

function OptionChip({
  label,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 32,
        paddingHorizontal: 11,
        borderRadius: radius.full,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.line,
        backgroundColor: selected ? colors.sky : colors.paper,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 12,
          lineHeight: 18,
          fontWeight: selected ? "600" : "500",
          color: selected ? colors.primaryStrong : colors.muted,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SenderListEditor({
  label,
  emptyLabel,
  items,
  placeholder,
  addLabel,
  removeLabel,
  onAdd,
  onRemove,
}: {
  label: string;
  emptyLabel: string;
  items: string[];
  placeholder: string;
  addLabel: string;
  removeLabel: string;
  onAdd: (raw: string) => boolean;
  onRemove: (email: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <View style={{ gap: 8 }}>
      <Text style={s.label}>{label}</Text>
      {items.length ? (
        items.map((email) => (
          <View key={email} style={[s.between, { gap: 8 }]}>
            <Text numberOfLines={1} style={[s.text, { flex: 1 }]}>
              {email}
            </Text>
            <Button small variant="ghost" icon={X} onPress={() => onRemove(email)}>
              {removeLabel}
            </Button>
          </View>
        ))
      ) : (
        <Text style={s.small}>{emptyLabel}</Text>
      )}
      <View style={[s.row, { gap: 8 }]}>
        <TextInput
          value={value}
          onChangeText={setValue}
          placeholder={placeholder}
          placeholderTextColor={colors.faint}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          style={[s.input, { flex: 1 }]}
        />
        <Button
          small
          icon={Plus}
          onPress={() => {
            if (onAdd(value)) setValue("");
          }}
        >
          {addLabel}
        </Button>
      </View>
    </View>
  );
}

function MessageCard({
  message,
  busy,
  draftText,
  onDraftTextChange,
  onDecide,
  onSaveAttachment,
}: {
  message: AgentMailMessage;
  busy: boolean;
  draftText: string;
  onDraftTextChange: (value: string) => void;
  onDecide: (decision: AgentMailDecision["decision"], text?: string) => void;
  onSaveAttachment: (attachment: AgentMailAttachment) => void;
}) {
  const { t } = useTranslation();
  const isPendingDraft = message.direction === "draft" && message.status === "awaiting_approval";
  const isQuarantined = message.direction === "inbound" && message.status === "quarantined";
  const edited = draftText.trim() !== message.text.trim();
  return (
    <View
      style={{
        padding: space.sm,
        borderRadius: radius.medium,
        borderWidth: 1,
        borderColor: isQuarantined ? colors.alertVolume : colors.line,
        backgroundColor: colors.paper,
        gap: 8,
      }}
    >
      <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
        <Text style={[s.small, { fontWeight: "600", color: colors.text }]}>
          {t(directionLabelKey(message.direction))}
        </Text>
        <StatusBadge
          tone={messageStatusTone(message.status)}
          label={t(MESSAGE_STATUS_KEYS[message.status])}
        />
        <Text style={[s.small, { marginLeft: "auto" }]}>{timeLabel(message.createdAt)}</Text>
      </View>
      <View style={{ gap: 2 }}>
        <Text style={s.small}>{t("agentMail.fromLine", { from: message.from })}</Text>
        <Text style={s.small}>{t("agentMail.toLine", { to: message.to.join(", ") || "—" })}</Text>
      </View>
      {message.subject && message.direction !== "inbound" ? (
        <Text style={[s.text, { fontWeight: "600" }]}>{message.subject}</Text>
      ) : null}
      {isPendingDraft ? (
        <Field
          label={t("agentMail.editDraft")}
          value={draftText}
          onChangeText={onDraftTextChange}
          placeholder={t("agentMail.editDraftPlaceholder")}
          multiline
          style={{ minHeight: 96 }}
        />
      ) : (
        <Text style={[s.text, { lineHeight: 22 }]}>{message.text}</Text>
      )}
      {message.error ? (
        <Text style={[s.small, { color: colors.danger }]}>{message.error}</Text>
      ) : null}
      {(message.injectionScore ?? 0) >= 40 || (message.injectionFlags?.length ?? 0) > 0 ? (
        <View style={[s.row, { gap: 6, alignItems: "flex-start" }]}>
          <ShieldAlert size={14} color={colors.alertVolumeText} />
          <Text style={[s.small, { flex: 1, color: colors.alertVolumeText }]}>
            {t("agentMail.injectionWarning", { score: message.injectionScore ?? 0 })}
          </Text>
        </View>
      ) : null}
      {message.attachments.length > 0 ? (
        <View style={{ gap: 6 }}>
          <Text style={s.label}>{t("agentMail.attachments")}</Text>
          {message.attachments.map((attachment) => (
            <View key={attachment.id} style={[s.between, { gap: 8 }]}>
              <Text style={[s.small, { flex: 1 }]}>
                {t("agentMail.attachmentItem", {
                  name: attachment.filename,
                  size: formatKb(attachment.size),
                })}
              </Text>
              <Button
                small
                variant="ghost"
                icon={Download}
                disabled={busy}
                onPress={() => onSaveAttachment(attachment)}
              >
                {t("agentMail.downloadAttachment")}
              </Button>
            </View>
          ))}
        </View>
      ) : null}
      {isPendingDraft ? (
        <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
          <Button
            small
            icon={ChevronRight}
            disabled={busy}
            onPress={() => onDecide("approve", edited ? draftText.trim() : undefined)}
          >
            {t(edited ? "agentMail.approveEditedSend" : "agentMail.approveSend")}
          </Button>
          <Button small variant="ghost" disabled={busy} onPress={() => onDecide("deny")}>
            {t("agentMail.denyDraft")}
          </Button>
        </View>
      ) : null}
      {isQuarantined ? (
        <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
          <Button small disabled={busy} onPress={() => onDecide("release")}>
            {t("agentMail.releaseMail")}
          </Button>
          <Button small variant="ghost" disabled={busy} onPress={() => onDecide("block")}>
            {t("agentMail.blockSender")}
          </Button>
          <Button small variant="ghost" disabled={busy} onPress={() => onDecide("ignore")}>
            {t("agentMail.ignoreMail")}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

/**
 * 单个智能体邮箱的完整管理面板。
 *
 * 智能体详情页的「邮箱」分区与设置里的「智能体邮箱」汇总页共用同一块面板，
 * 因此地址、策略、黑白名单、线程与草稿审批只有一套交互实现。
 */
export function AgentMailboxPanel({
  mailbox,
  providerReady,
  killSwitch,
  onMailboxChange,
  onViewModeChange,
}: {
  mailbox: AgentMailbox;
  providerReady?: boolean;
  killSwitch?: boolean;
  onMailboxChange?: (mailbox: AgentMailbox) => void;
  onViewModeChange?: (mode: "detail" | "list") => void;
}) {
  const { t } = useTranslation();
  const { api, notify } = useWorkspace();
  const [local, setLocal] = useState(mailbox);
  const [threads, setThreads] = useState<AgentMailThreadView[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [threadError, setThreadError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | AgentMailThread["state"]>("all");
  const [activeThread, setActiveThread] = useState<AgentMailThreadMessagesResponse | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [localPart, setLocalPart] = useState(mailbox.localPart);
  const [replyText, setReplyText] = useState("");
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [composing, setComposing] = useState(false);
  const [composeError, setComposeError] = useState("");
  const [composeTo, setComposeTo] = useState("");
  const [composeSubject, setComposeSubject] = useState("");
  const [composeText, setComposeText] = useState("");

  useEffect(() => {
    setLocal(mailbox);
    setLocalPart(mailbox.localPart);
  }, [mailbox]);

  const applyMailbox = useCallback(
    (next: AgentMailbox) => {
      setLocal(next);
      setLocalPart(next.localPart);
      onMailboxChange?.(next);
    },
    [onMailboxChange],
  );

  const loadThreads = useCallback(async () => {
    setThreadsLoading(true);
    setThreadError("");
    try {
      const result = await api.request<{ threads: AgentMailThreadView[] }>(
        `/api/agent-mail/threads?mailboxId=${encodeURIComponent(local.id)}`,
      );
      setThreads(result.threads);
    } catch (cause) {
      setThreadError(describeError(cause, t("agentMail.actionFailed")));
    } finally {
      setThreadsLoading(false);
    }
  }, [api, local.id, t]);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const reloadThread = useCallback(
    async (threadId: string) => {
      setThreadLoading(true);
      try {
        const result = await api.request<AgentMailThreadMessagesResponse>(
          `/api/agent-mail/threads/${encodeURIComponent(threadId)}/messages`,
        );
        setActiveThread(result);
      } catch (cause) {
        setError(describeError(cause, t("agentMail.actionFailed")));
      } finally {
        setThreadLoading(false);
      }
    },
    [api, t],
  );

  const reloadMailbox = useCallback(async () => {
    const listed = await api.request<AgentMailboxListResponse>("/api/agent-mail/mailboxes");
    const next = listed.mailboxes.find((item) => item.id === local.id);
    if (next) applyMailbox(next);
  }, [api, applyMailbox, local.id]);

  async function runAction(key: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(describeError(cause, t("agentMail.actionFailed")));
    } finally {
      setBusy(null);
    }
  }

  function patchMailbox(patch: AgentMailboxPatch, successMessage: string) {
    return runAction("patch", async () => {
      const updated = await api.request<AgentMailbox>(
        `/api/agent-mail/mailboxes/${encodeURIComponent(local.id)}`,
        patch,
        "PATCH",
      );
      applyMailbox(updated);
      notify(successMessage);
    });
  }

  function updateList(kind: "allowlist" | "blocklist", next: string[]) {
    const patch: AgentMailboxPatch =
      kind === "allowlist" ? { allowlist: next } : { blocklist: next };
    return patchMailbox(patch, t("agentMail.listUpdated"));
  }

  function addEmails(kind: "allowlist" | "blocklist", raw: string): boolean {
    const additions = raw
      .split(/[,;\s]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (additions.length === 0) return false;
    if (additions.some((item) => !isEmail(item))) {
      setError(t("agentMail.emailInvalid"));
      return false;
    }
    const current = kind === "allowlist" ? local.allowlist : local.blocklist;
    const next = Array.from(new Set([...current, ...additions]));
    void updateList(kind, next);
    return true;
  }

  function removeEmail(kind: "allowlist" | "blocklist", email: string) {
    const current = kind === "allowlist" ? local.allowlist : local.blocklist;
    void updateList(
      kind,
      current.filter((item) => item !== email),
    );
  }

  async function openThread(threadId: string) {
    const unread = threads.some((thread) => thread.id === threadId && thread.unreadCount > 0);
    setError("");
    setActiveThread(null);
    onViewModeChange?.("detail");
    await reloadThread(threadId);
    if (unread) {
      try {
        await api.request<AgentMailThread>(
          `/api/agent-mail/threads/${encodeURIComponent(threadId)}/read`,
          {},
        );
        await loadThreads();
      } catch {
        // 标记已读失败不应挡住阅读邮件。
      }
    }
  }

  function saveAttachment(message: AgentMailMessage, attachment: AgentMailAttachment) {
    void runAction(`attachment:${message.id}:${attachment.id}`, async () => {
      await saveAuthenticatedFile(api, {
        path: `/api/agent-mail/attachments/${encodeURIComponent(message.id)}/${encodeURIComponent(attachment.id)}`,
        name: attachment.filename,
        mime: attachment.mime,
      });
      notify(t("agentMail.attachmentSaved"));
    });
  }

  function archiveThread(thread: AgentMailThread) {
    void runAction("archive", async () => {
      const updated = await api.request<AgentMailThread>(
        `/api/agent-mail/threads/${encodeURIComponent(thread.id)}/archive`,
        {},
      );
      setActiveThread((current) =>
        current && current.thread.id === updated.id ? { ...current, thread: updated } : current,
      );
      notify(t("agentMail.threadTrashed"));
      await loadThreads();
    });
  }

  function decide(
    message: AgentMailMessage,
    decision: AgentMailDecision["decision"],
    text?: string,
  ) {
    void runAction(`decide:${message.id}:${decision}`, async () => {
      await api.request<AgentMailMessage>(
        `/api/agent-mail/messages/${encodeURIComponent(message.id)}/decide`,
        { decision, ...(text ? { text } : {}) },
      );
      if (decision === "release") {
        notify(t("agentMail.mailReleased"));
        await reloadMailbox();
      } else if (decision === "block") {
        notify(t("agentMail.senderBlocked"));
        await reloadMailbox();
      } else if (decision === "ignore") {
        notify(t("agentMail.mailIgnored"));
      } else if (decision === "deny") {
        notify(t("agentMail.draftRejected"));
      } else {
        notify(t("agentMail.messageStatusSent"));
      }
      await loadThreads();
      if (activeThread) await reloadThread(activeThread.thread.id);
    });
  }

  function createReply(threadId: string) {
    const text = replyText.trim();
    if (!text) return;
    void runAction("reply", async () => {
      const input: AgentMailReplyInput = { text };
      await api.request<AgentMailMessage>(
        `/api/agent-mail/threads/${encodeURIComponent(threadId)}/reply`,
        input,
      );
      setReplyText("");
      notify(t("agentMail.replyDraftCreated"));
      await loadThreads();
      await reloadThread(threadId);
    });
  }

  function submitCompose() {
    const to = composeTo
      .split(/[,;\s]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    const subject = composeSubject.trim();
    const text = composeText.trim();
    if (to.length === 0 || to.some((item) => !isEmail(item))) {
      setComposeError(t("agentMail.emailInvalid"));
      return;
    }
    if (!subject || !text) {
      setComposeError(t("agentMail.composeRequired"));
      return;
    }
    setComposeError("");
    void runAction("compose", async () => {
      const input: AgentMailSendInput = { mailboxId: local.id, to, subject, text };
      let draft: AgentMailMessage;
      try {
        draft = await api.request<AgentMailMessage>("/api/agent-mail/send", input);
      } catch (cause) {
        setComposeError(describeError(cause, t("agentMail.actionFailed")));
        throw cause;
      }
      setComposing(false);
      setComposeTo("");
      setComposeSubject("");
      setComposeText("");
      notify(t("agentMail.draftCreated"));
      await loadThreads();
      await openThread(draft.threadId);
    });
  }

  const visibleThreads =
    filter === "all" ? threads : threads.filter((thread) => thread.state === filter);

  const filterOptions: { id: "all" | AgentMailThread["state"]; label: string }[] = [
    { id: "all", label: t("agentMail.filterAll") },
    { id: "quarantined", label: t("agentMail.filterQuarantined") },
    { id: "open", label: t("agentMail.filterOpen") },
    { id: "archived", label: t("agentMail.filterArchived") },
  ];

  if (activeThread) {
    const thread = activeThread.thread;
    return (
      <View style={{ gap: space.md }}>
        <View style={[s.between, { gap: 8, flexWrap: "wrap" }]}>
          <Button
            small
            variant="ghost"
            icon={ChevronLeft}
            onPress={() => {
              setActiveThread(null);
              onViewModeChange?.("list");
            }}
          >
            {t("agentMail.backToThreads")}
          </Button>
          <View style={[s.row, { gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }]}>
            {thread.state !== "archived" ? (
              <Button
                small
                variant="ghost"
                icon={Trash2}
                disabled={busy !== null}
                onPress={() => archiveThread(thread)}
              >
                {t("agentMail.moveToTrash")}
              </Button>
            ) : null}
            <Button
              small
              variant="ghost"
              icon={RefreshCw}
              disabled={threadLoading}
              onPress={() => void reloadThread(thread.id)}
            >
              {t("agentMail.reloadThread")}
            </Button>
          </View>
        </View>
        <View style={{ gap: 4 }}>
          <Text style={[s.heading, { fontSize: 17 }]}>
            {thread.subject || t("agentMail.threadsTitle")}
          </Text>
          <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
            <StatusBadge
              tone={threadStateTone(thread.state)}
              label={t(THREAD_STATE_KEYS[thread.state])}
            />
            <Text style={s.small}>
              {t("agentMail.messageCount", { count: thread.messageCount })}
            </Text>
          </View>
        </View>
        <ErrorNotice error={error} />
        {threadLoading && activeThread.messages.length === 0 ? (
          <ActivityIndicator color={colors.primary} />
        ) : activeThread.messages.length === 0 ? (
          <Text style={s.small}>{t("agentMail.noMessages")}</Text>
        ) : (
          <View style={{ gap: space.sm }}>
            {activeThread.messages.map((message) => (
              <MessageCard
                key={message.id}
                message={message}
                busy={busy !== null}
                draftText={draftEdits[message.id] ?? message.text}
                onDraftTextChange={(value) =>
                  setDraftEdits((current) => ({ ...current, [message.id]: value }))
                }
                onDecide={(decision, text) => decide(message, decision, text)}
                onSaveAttachment={(attachment) => saveAttachment(message, attachment)}
              />
            ))}
          </View>
        )}
        {thread.state === "open" ? (
          <Card style={{ gap: 8 }}>
            <Field
              label={t("agentMail.replyPlaceholder")}
              value={replyText}
              onChangeText={setReplyText}
              placeholder={t("agentMail.replyPlaceholder")}
              multiline
              style={{ minHeight: 84 }}
            />
            <View style={[s.row, { gap: 8 }]}>
              <Button
                small
                icon={Plus}
                disabled={busy !== null || !replyText.trim()}
                onPress={() => createReply(thread.id)}
              >
                {t("agentMail.createReplyDraft")}
              </Button>
            </View>
          </Card>
        ) : (
          <Text style={s.small}>
            {t(
              thread.state === "archived"
                ? "agentMail.archivedThreadHint"
                : "agentMail.quarantinedThreadHint",
            )}
          </Text>
        )}
      </View>
    );
  }

  return (
    <View style={{ gap: space.md }}>
      <ErrorNotice error={error} />
      {providerReady === false ? (
        <View style={[s.error, { marginVertical: 0 }]}>
          <ShieldAlert size={15} color={colors.danger} />
          <Text style={[s.text, { flex: 1, color: colors.danger, fontSize: 13 }]}>
            {t("agentMail.providerNotReady")}
          </Text>
        </View>
      ) : null}
      {killSwitch ? (
        <View style={[s.error, { marginVertical: 0 }]}>
          <ShieldAlert size={15} color={colors.danger} />
          <Text style={[s.text, { flex: 1, color: colors.danger, fontSize: 13 }]}>
            {t("agentMail.killSwitch")}
          </Text>
        </View>
      ) : null}

      <Card style={{ gap: 10 }}>
        <View style={[s.between, { gap: 10, alignItems: "flex-start", flexWrap: "wrap" }]}>
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, gap: 2 }}>
            <Text style={s.label}>{t("agentMail.addressLabel")}</Text>
            <Text selectable style={[s.text, { fontWeight: "600" }]}>
              {local.address}
            </Text>
          </View>
          <Button
            small
            icon={Copy}
            onPress={() => {
              void copyText(local.address)
                .then(() => notify(t("agentMail.addressCopied")))
                .catch(() => setError(t("agentMail.actionFailed")));
            }}
          >
            {t("agentMail.copyAddress")}
          </Button>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={s.label}>{t("agentMail.changeAddress")}</Text>
          <View style={[s.row, { gap: 8 }]}>
            <TextInput
              value={localPart}
              onChangeText={(value) => setLocalPart(value.toLowerCase())}
              placeholder={t("agentMail.addressPlaceholder")}
              placeholderTextColor={colors.faint}
              autoCapitalize="none"
              autoCorrect={false}
              style={[s.input, { flex: 1 }]}
            />
            <Button
              small
              disabled={busy !== null || localPart.trim().toLowerCase() === local.localPart}
              onPress={() => {
                const next = localPart.trim().toLowerCase();
                if (!LOCAL_PART_PATTERN.test(next)) {
                  setError(t("agentMail.addressInvalid"));
                  return;
                }
                void runAction("address", async () => {
                  const updated = await api.request<AgentMailbox>(
                    `/api/agent-mail/mailboxes/${encodeURIComponent(local.id)}/address`,
                    { localPart: next },
                    "POST",
                  );
                  applyMailbox(updated);
                  notify(t("agentMail.addressUpdated"));
                });
              }}
            >
              {t("agentMail.changeAddress")}
            </Button>
          </View>
          <Text style={s.small}>{t("agentMail.addressChangeHint")}</Text>
        </View>
      </Card>

      <Card style={{ gap: 12 }}>
        <View style={{ gap: 6 }}>
          <Text style={s.label}>{t("agentMail.statusHeading")}</Text>
          <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
            {(["active", "paused", "disabled"] as const).map((status) => (
              <OptionChip
                key={status}
                label={t(
                  status === "active"
                    ? "agentMail.statusActive"
                    : status === "paused"
                      ? "agentMail.statusPaused"
                      : "agentMail.statusDisabled",
                )}
                selected={local.status === status}
                disabled={busy !== null}
                onPress={() => {
                  if (local.status === status) return;
                  void patchMailbox({ status }, t("agentMail.statusUpdated"));
                }}
              />
            ))}
          </View>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={s.label}>{t("agentMail.inboundPolicyLabel")}</Text>
          <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
            {(["allowlist", "open", "disabled"] as const).map((policy) => (
              <OptionChip
                key={policy}
                label={t(
                  policy === "allowlist"
                    ? "agentMail.policyAllowlist"
                    : policy === "open"
                      ? "agentMail.policyOpen"
                      : "agentMail.policyDisabled",
                )}
                selected={local.inboundPolicy === policy}
                disabled={busy !== null}
                onPress={() => {
                  if (local.inboundPolicy === policy) return;
                  void patchMailbox({ inboundPolicy: policy }, t("agentMail.settingsSaved"));
                }}
              />
            ))}
          </View>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={s.label}>{t("agentMail.replyModeLabel")}</Text>
          <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
            {(["draft", "auto", "off"] as const).map((mode) => (
              <OptionChip
                key={mode}
                label={t(
                  mode === "draft"
                    ? "agentMail.replyDraft"
                    : mode === "auto"
                      ? "agentMail.replyAuto"
                      : "agentMail.replyOff",
                )}
                selected={local.replyMode === mode}
                disabled={busy !== null}
                onPress={() => {
                  if (local.replyMode === mode) return;
                  void patchMailbox({ replyMode: mode }, t("agentMail.settingsSaved"));
                }}
              />
            ))}
          </View>
          {local.replyMode === "auto" ? (
            <Text style={s.small}>{t("agentMail.autoReplyNote")}</Text>
          ) : null}
        </View>
        <CheckRow
          label={t("agentMail.notifyLabel")}
          checked={local.notify}
          onPress={() => {
            if (busy !== null) return;
            void patchMailbox({ notify: !local.notify }, t("agentMail.settingsSaved"));
          }}
        />
      </Card>

      <Card style={{ gap: 14 }}>
        <SenderListEditor
          label={t("agentMail.allowlistLabel")}
          emptyLabel={t("agentMail.allowlistEmpty")}
          items={local.allowlist}
          placeholder={t("agentMail.emailPlaceholder")}
          addLabel={t("agentMail.add")}
          removeLabel={t("agentMail.remove")}
          onAdd={(raw) => addEmails("allowlist", raw)}
          onRemove={(email) => removeEmail("allowlist", email)}
        />
        <View style={s.divider} />
        <SenderListEditor
          label={t("agentMail.blocklistLabel")}
          emptyLabel={t("agentMail.blocklistEmpty")}
          items={local.blocklist}
          placeholder={t("agentMail.emailPlaceholder")}
          addLabel={t("agentMail.add")}
          removeLabel={t("agentMail.remove")}
          onAdd={(raw) => addEmails("blocklist", raw)}
          onRemove={(email) => removeEmail("blocklist", email)}
        />
      </Card>

      <View style={{ gap: 10 }}>
        <SectionHeading
          title={t("agentMail.threadsTitle")}
          count={threads.length}
          actions={
            <View style={[s.row, { gap: 6 }]}>
              <Button
                small
                variant="outline"
                icon={Plus}
                onPress={() => {
                  setComposing((value) => !value);
                  setComposeError("");
                }}
              >
                {t("agentMail.compose")}
              </Button>
              <Button
                small
                variant="ghost"
                icon={RefreshCw}
                disabled={threadsLoading}
                onPress={() => void loadThreads()}
              >
                {t("agentMail.refresh")}
              </Button>
            </View>
          }
        />
        {composing ? (
          <Card style={{ gap: 10 }}>
            <Text style={s.small}>{t("agentMail.composeHint")}</Text>
            <Field
              label={t("agentMail.composeTo")}
              value={composeTo}
              onChangeText={setComposeTo}
              placeholder={t("agentMail.composeToPlaceholder")}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Field
              label={t("agentMail.composeSubject")}
              value={composeSubject}
              onChangeText={setComposeSubject}
              placeholder={t("agentMail.composeSubject")}
            />
            <Field
              label={t("agentMail.composeText")}
              value={composeText}
              onChangeText={setComposeText}
              placeholder={t("agentMail.composeTextPlaceholder")}
              multiline
            />
            {composeError ? <ErrorNotice error={composeError} /> : null}
            <View style={[s.row, { gap: 8 }]}>
              <Button small icon={ChevronRight} disabled={busy !== null} onPress={submitCompose}>
                {t("agentMail.createDraft")}
              </Button>
              <Button
                small
                variant="ghost"
                onPress={() => {
                  setComposing(false);
                  setComposeError("");
                }}
              >
                {t("agentMail.denyDraft")}
              </Button>
            </View>
          </Card>
        ) : null}
        <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
          {filterOptions.map((option) => (
            <OptionChip
              key={option.id}
              label={option.label}
              selected={filter === option.id}
              onPress={() => setFilter(option.id)}
            />
          ))}
        </View>
        {threadError ? <ErrorNotice error={threadError} /> : null}
        {threadsLoading && threads.length === 0 ? (
          <ActivityIndicator color={colors.primary} />
        ) : visibleThreads.length === 0 ? (
          <Text style={[s.small, { paddingVertical: 8 }]}>{t("agentMail.threadsEmpty")}</Text>
        ) : (
          <View style={{ gap: 8 }}>
            {visibleThreads.map((thread) => (
              <Pressable
                key={thread.id}
                accessibilityRole="button"
                onPress={() => void openThread(thread.id)}
                style={({ pressed }) => ({
                  padding: space.sm,
                  borderRadius: radius.medium,
                  borderWidth: 1,
                  borderColor: thread.state === "quarantined" ? colors.alertVolume : colors.line,
                  backgroundColor: pressed ? colors.overlay1 : colors.paper,
                  gap: 5,
                })}
              >
                <View style={[s.between, { gap: 8 }]}>
                  <View style={[s.row, { gap: 6, flex: 1, minWidth: 0 }]}>
                    {thread.unreadCount > 0 ? (
                      <View
                        accessibilityLabel={t("agentMail.unreadLabel")}
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 4,
                          backgroundColor: colors.primary,
                        }}
                      />
                    ) : null}
                    <Text
                      numberOfLines={1}
                      style={[
                        s.text,
                        { flex: 1, fontWeight: thread.unreadCount > 0 ? "700" : "600" },
                      ]}
                    >
                      {thread.subject || t("agentMail.threadsTitle")}
                    </Text>
                  </View>
                  <Text style={s.small}>{timeLabel(thread.lastMessageAt)}</Text>
                </View>
                <Text numberOfLines={1} style={s.small}>
                  {thread.lastMessagePreview ?? thread.participants.join(", ")}
                </Text>
                <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
                  <StatusBadge
                    tone={threadStateTone(thread.state)}
                    label={t(THREAD_STATE_KEYS[thread.state])}
                  />
                  {thread.pendingCount > 0 ? (
                    <StatusBadge
                      tone="waiting"
                      label={t("agentMail.pendingCount", { count: thread.pendingCount })}
                    />
                  ) : null}
                  <Text style={[s.small, { marginLeft: "auto" }]}>
                    {thread.participants[0] ?? ""}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}
