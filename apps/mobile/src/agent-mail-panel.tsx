import { type ReactNode, useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View, type ViewStyle } from "react-native";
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
import { AgentOrb } from "./agent-orb";
import type { AgentAvatarId } from "./agent-space-model";
import { Text, TextInput } from "./app-text";
import { saveAuthenticatedFile } from "./file-export";
import { type HubTabItem, HubTabs } from "./hub-tabs";
import { type TranslationKey, useTranslation } from "./i18n";
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  type IconComponent,
  Inbox,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Reply,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "./icons";
import type { LingwuBotConfig } from "./lingwu-bot-model";
import { copyText } from "./message-share";
import { StatusBadge, type StatusTone } from "./status-badge";
import { themed } from "./themed";
import {
  Button,
  colors,
  ErrorNotice,
  HoverPressable,
  IconButton,
  radius,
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

type CardTone = "sky" | "green" | "danger" | "neutral";
type MailboxView = "mail" | "settings";
type SenderListKind = "allowlist" | "blocklist" | "autoReplyAllowlist";

const CARD_TONES: Record<CardTone, { background: string; foreground: string }> = themed(() => ({
  sky: { background: colors.sky, foreground: colors.primaryStrong },
  green: { background: colors.green, foreground: colors.success },
  danger: { background: colors.errorSoft, foreground: colors.danger },
  neutral: { background: colors.surfaceSoft, foreground: colors.muted },
}));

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

function mailboxStatusTone(status: AgentMailbox["status"]): StatusTone {
  if (status === "active") return "done";
  if (status === "paused") return "paused";
  return "failed";
}

function mailboxStatusKey(status: AgentMailbox["status"]): TranslationKey {
  if (status === "active") return "agentMail.statusActive";
  if (status === "paused") return "agentMail.statusPaused";
  return "agentMail.statusDisabled";
}

function inboundPolicyKey(policy: AgentMailbox["inboundPolicy"]): TranslationKey {
  if (policy === "allowlist") return "agentMail.policyAllowlist";
  if (policy === "open") return "agentMail.policyOpen";
  return "agentMail.policyDisabled";
}

function replyModeKey(mode: AgentMailbox["replyMode"]): TranslationKey {
  if (mode === "draft") return "agentMail.replyDraft";
  if (mode === "auto") return "agentMail.replyAuto";
  return "agentMail.replyOff";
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

function IconTile({
  icon: Icon,
  tone = "sky",
  size = 32,
}: {
  icon: IconComponent;
  tone?: CardTone;
  size?: number;
}) {
  const palette = CARD_TONES[tone];
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size >= 40 ? radius.large : radius.medium,
        backgroundColor: palette.background,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Icon size={size >= 40 ? 19 : 16} color={palette.foreground} />
    </View>
  );
}

function SectionCard({
  icon,
  tone = "sky",
  title,
  hint,
  right,
  children,
  style,
}: {
  icon: IconComponent;
  tone?: CardTone;
  title: string;
  hint: string;
  right?: ReactNode;
  children: ReactNode;
  style?: ViewStyle;
}) {
  return (
    <View
      style={[
        {
          padding: space.md,
          borderRadius: radius.large,
          borderWidth: 1,
          borderColor: colors.line,
          backgroundColor: colors.paper,
          gap: space.sm,
        },
        style,
      ]}
    >
      <View style={[s.row, { gap: 10, alignItems: "flex-start" }]}>
        <IconTile icon={icon} tone={tone} />
        <View style={{ flex: 1, flexShrink: 1, minWidth: 0, gap: 2 }}>
          <Text
            style={{
              fontSize: 14,
              lineHeight: 22,
              fontWeight: "600",
              color: colors.text,
            }}
          >
            {title}
          </Text>
          <Text style={s.small}>{hint}</Text>
        </View>
        {right ?? null}
      </View>
      {children}
    </View>
  );
}

function SettingBlock({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <View style={{ gap: 8 }}>
      <View style={{ gap: 2 }}>
        <Text
          style={{
            fontSize: 13,
            lineHeight: 20,
            fontWeight: "600",
            color: colors.text,
          }}
        >
          {title}
        </Text>
        <Text style={s.small}>{hint}</Text>
      </View>
      {children}
    </View>
  );
}

function ToggleRow({
  title,
  hint,
  checked,
  disabled,
  onPress,
}: {
  title: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={title}
      accessibilityState={{ checked, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: space.sm,
        padding: space.sm,
        borderRadius: radius.medium,
        backgroundColor: pressed ? colors.overlay1 : colors.surfaceSoft,
        opacity: disabled ? 0.6 : 1,
      })}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          style={{
            fontSize: 13,
            lineHeight: 20,
            fontWeight: "600",
            color: colors.text,
          }}
        >
          {title}
        </Text>
        <Text style={s.small}>{hint}</Text>
      </View>
      <View
        style={{
          width: 38,
          height: 22,
          borderRadius: radius.full,
          backgroundColor: checked ? colors.primary : colors.lineStrong,
          padding: 2,
          alignItems: checked ? "flex-end" : "flex-start",
          justifyContent: "center",
        }}
      >
        <View
          style={{
            width: 18,
            height: 18,
            borderRadius: radius.full,
            backgroundColor: colors.paper,
          }}
        />
      </View>
    </Pressable>
  );
}

function MailField({
  label,
  value,
  onChangeText,
  placeholder,
  multiline,
  autoCapitalize,
  autoCorrect,
  minHeight,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  autoCorrect?: boolean;
  minHeight?: number;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.fieldLabel}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        accessibilityLabel={label}
        multiline={multiline}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          s.input,
          multiline && { minHeight: minHeight ?? 96, textAlignVertical: "top" },
          focused && s.focusRing,
        ]}
      />
    </View>
  );
}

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
        minHeight: 34,
        paddingHorizontal: 12,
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
          textAlign: "center",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function FilterChip({
  label,
  count,
  selected,
  onPress,
}: {
  label: string;
  count: number;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        minHeight: 32,
        paddingHorizontal: 11,
        borderRadius: radius.full,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.line,
        backgroundColor: selected ? colors.sky : colors.paper,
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
      <Text
        style={{
          fontSize: 10,
          lineHeight: 16,
          fontWeight: "600",
          color: selected ? colors.primaryStrong : colors.faint,
        }}
      >
        {count}
      </Text>
    </Pressable>
  );
}

function SenderListCard({
  icon,
  tone,
  title,
  hint,
  count,
  emptyLabel,
  items,
  placeholder,
  addLabel,
  removeLabel,
  onAdd,
  onRemove,
  style,
}: {
  icon: IconComponent;
  tone: CardTone;
  title: string;
  hint: string;
  count: number;
  emptyLabel: string;
  items: string[];
  placeholder: string;
  addLabel: string;
  removeLabel: string;
  onAdd: (raw: string) => boolean;
  onRemove: (email: string) => void;
  style?: ViewStyle;
}) {
  const [value, setValue] = useState("");
  return (
    <SectionCard
      icon={icon}
      tone={tone}
      title={title}
      hint={hint}
      style={style}
      right={
        <View
          style={{
            minWidth: 24,
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: radius.full,
            backgroundColor: colors.surfaceSoft,
            alignItems: "center",
          }}
        >
          <Text
            style={{
              fontSize: 11,
              lineHeight: 17,
              fontWeight: "600",
              color: colors.muted,
            }}
          >
            {count}
          </Text>
        </View>
      }
    >
      {items.length ? (
        <View style={{ gap: 6 }}>
          {items.map((email) => (
            <View
              key={email}
              style={[
                s.between,
                {
                  gap: 6,
                  paddingLeft: 10,
                  paddingRight: 4,
                  paddingVertical: 3,
                  borderRadius: radius.medium,
                  backgroundColor: colors.surfaceSoft,
                },
              ]}
            >
              <Text numberOfLines={1} style={[s.text, { flex: 1, fontSize: 13, lineHeight: 20 }]}>
                {email}
              </Text>
              <Button small variant="ghost" icon={X} hitSlop={6} onPress={() => onRemove(email)}>
                {removeLabel}
              </Button>
            </View>
          ))}
        </View>
      ) : (
        <View
          style={{
            paddingVertical: 8,
            paddingHorizontal: 10,
            borderRadius: radius.medium,
            backgroundColor: colors.surfaceSoft,
          }}
        >
          <Text style={s.small}>{emptyLabel}</Text>
        </View>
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
          style={[s.input, { flex: 1, minWidth: 0 }]}
        />
        <Button
          small
          variant="outline"
          icon={Plus}
          onPress={() => {
            if (onAdd(value)) setValue("");
          }}
        >
          {addLabel}
        </Button>
      </View>
    </SectionCard>
  );
}

function MessageCard({
  message,
  busy,
  draftText,
  onDraftTextChange,
  onDecide,
  onAutoReply,
  onSaveAttachment,
}: {
  message: AgentMailMessage;
  busy: boolean;
  draftText: string;
  onDraftTextChange: (value: string) => void;
  onDecide: (decision: AgentMailDecision["decision"], text?: string) => void;
  onAutoReply?: () => void;
  onSaveAttachment: (attachment: AgentMailAttachment) => void;
}) {
  const { t } = useTranslation();
  const isPendingDraft = message.direction === "draft" && message.status === "awaiting_approval";
  const isQuarantined = message.direction === "inbound" && message.status === "quarantined";
  const edited = draftText.trim() !== message.text.trim();
  const Icon = isQuarantined
    ? ShieldAlert
    : message.direction === "outbound"
      ? Send
      : message.direction === "draft"
        ? Pencil
        : Mail;
  const tone: CardTone = isQuarantined
    ? "danger"
    : isPendingDraft
      ? "sky"
      : message.direction === "outbound"
        ? "green"
        : "neutral";
  return (
    <View
      style={{
        padding: space.md,
        borderRadius: radius.large,
        borderWidth: 1,
        borderColor: isQuarantined
          ? colors.alertVolume
          : isPendingDraft
            ? colors.accentLine
            : colors.line,
        backgroundColor: colors.paper,
        gap: 10,
      }}
    >
      <View style={[s.between, { gap: 8, alignItems: "flex-start" }]}>
        <View style={[s.row, { gap: 8, flex: 1, minWidth: 0, flexWrap: "wrap" }]}>
          <IconTile icon={Icon} tone={tone} size={28} />
          <Text
            style={{
              fontSize: 13,
              lineHeight: 20,
              fontWeight: "600",
              color: colors.text,
            }}
          >
            {t(directionLabelKey(message.direction))}
          </Text>
          <StatusBadge
            tone={messageStatusTone(message.status)}
            label={t(MESSAGE_STATUS_KEYS[message.status])}
          />
        </View>
        <Text style={[s.small, { marginTop: 4 }]}>{timeLabel(message.createdAt)}</Text>
      </View>
      <View style={{ gap: 2 }}>
        <Text style={s.small}>{t("agentMail.fromLine", { from: message.from })}</Text>
        <Text style={s.small}>{t("agentMail.toLine", { to: message.to.join(", ") || "—" })}</Text>
      </View>
      {message.subject && message.direction !== "inbound" ? (
        <Text
          style={{
            fontSize: 14,
            lineHeight: 22,
            fontWeight: "600",
            color: colors.text,
          }}
        >
          {message.subject}
        </Text>
      ) : null}
      {isPendingDraft ? (
        <MailField
          label={t("agentMail.editDraft")}
          value={draftText}
          onChangeText={onDraftTextChange}
          placeholder={t("agentMail.editDraftPlaceholder")}
          multiline
          minHeight={96}
        />
      ) : (
        <Text style={{ fontSize: 14, lineHeight: 25, color: colors.text }}>{message.text}</Text>
      )}
      {message.error ? (
        <Text style={[s.small, { color: colors.danger }]}>{message.error}</Text>
      ) : null}
      {(message.injectionScore ?? 0) >= 40 || (message.injectionFlags?.length ?? 0) > 0 ? (
        <View
          style={[
            s.row,
            {
              gap: 8,
              alignItems: "flex-start",
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: radius.medium,
              backgroundColor: colors.alertVolumeSurface,
            },
          ]}
        >
          <ShieldAlert size={14} color={colors.alertVolumeText} />
          <Text style={[s.small, { flex: 1, color: colors.alertVolumeText, lineHeight: 18 }]}>
            {t("agentMail.injectionWarning", {
              score: message.injectionScore ?? 0,
            })}
          </Text>
        </View>
      ) : null}
      {message.attachments.length > 0 ? (
        <View style={{ gap: 6 }}>
          <Text style={s.label}>{t("agentMail.attachments")}</Text>
          <View style={{ gap: 6 }}>
            {message.attachments.map((attachment) => (
              <View
                key={attachment.id}
                style={[
                  s.between,
                  {
                    gap: 8,
                    paddingLeft: 10,
                    paddingRight: 4,
                    paddingVertical: 4,
                    borderRadius: radius.medium,
                    backgroundColor: colors.surfaceSoft,
                  },
                ]}
              >
                <Text numberOfLines={1} style={[s.small, { flex: 1, color: colors.text }]}>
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
                  hitSlop={6}
                  onPress={() => onSaveAttachment(attachment)}
                >
                  {t("agentMail.downloadAttachment")}
                </Button>
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {isPendingDraft ? (
        <View
          style={[
            s.row,
            {
              gap: 8,
              flexWrap: "wrap",
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: colors.lineSoft,
            },
          ]}
        >
          <Button
            small
            variant="default"
            icon={Send}
            disabled={busy}
            onPress={() => onDecide("approve", edited ? draftText.trim() : undefined)}
          >
            {t(edited ? "agentMail.approveEditedSend" : "agentMail.approveSend")}
          </Button>
          {onAutoReply ? (
            <Button small variant="outline" icon={Reply} disabled={busy} onPress={onAutoReply}>
              {t("agentMail.autoReplyEnableForSender")}
            </Button>
          ) : null}
          <Button small variant="ghost" disabled={busy} onPress={() => onDecide("deny")}>
            {t("agentMail.denyDraft")}
          </Button>
        </View>
      ) : null}
      {isQuarantined ? (
        <View
          style={[
            s.row,
            {
              gap: 8,
              flexWrap: "wrap",
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: colors.lineSoft,
            },
          ]}
        >
          <Button
            small
            variant="default"
            icon={ShieldCheck}
            disabled={busy}
            onPress={() => onDecide("release")}
          >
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

function AlertBanner({ text }: { text: string }) {
  return (
    <View
      style={[
        s.row,
        {
          gap: 8,
          alignItems: "flex-start",
          paddingHorizontal: space.sm,
          paddingVertical: 10,
          borderRadius: radius.medium,
          backgroundColor: colors.errorSoft,
          borderLeftWidth: 2,
          borderLeftColor: colors.danger,
        },
      ]}
    >
      <ShieldAlert size={15} color={colors.danger} />
      <Text style={[s.text, { flex: 1, color: colors.danger, fontSize: 13, lineHeight: 20 }]}>
        {text}
      </Text>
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
  agentName,
  agentAvatar,
  agentBot,
  onMailboxChange,
  onViewModeChange,
}: {
  mailbox: AgentMailbox;
  providerReady?: boolean;
  killSwitch?: boolean;
  /** 汇总页进入时展示所属智能体；智能体详情页本身已有上下文，可不传。 */
  agentName?: string;
  agentAvatar?: AgentAvatarId;
  /** 灵悟形象（形状 / 颜色 / 星芒 / 眼睛），随所属 Agent 一起传入。 */
  agentBot?: LingwuBotConfig;
  onMailboxChange?: (mailbox: AgentMailbox) => void;
  onViewModeChange?: (mode: "detail" | "list") => void;
}) {
  const { t } = useTranslation();
  const { api, notify } = useWorkspace();
  const [local, setLocal] = useState(mailbox);
  const [view, setView] = useState<MailboxView>("mail");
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

  function emailList(kind: SenderListKind): string[] {
    if (kind === "allowlist") return local.allowlist;
    if (kind === "blocklist") return local.blocklist;
    return local.autoReplyAllowlist;
  }

  function updateList(kind: SenderListKind, next: string[]) {
    const patch: AgentMailboxPatch =
      kind === "allowlist"
        ? { allowlist: next }
        : kind === "blocklist"
          ? { blocklist: next }
          : { autoReplyAllowlist: next };
    return patchMailbox(
      patch,
      t(kind === "autoReplyAllowlist" ? "agentMail.autoReplyListUpdated" : "agentMail.listUpdated"),
    );
  }

  function addEmails(kind: SenderListKind, raw: string): boolean {
    const additions = raw
      .split(/[,;\s]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (additions.length === 0) return false;
    if (additions.some((item) => !isEmail(item))) {
      setError(t("agentMail.emailInvalid"));
      return false;
    }
    if (kind === "autoReplyAllowlist" && additions.some((item) => local.blocklist.includes(item))) {
      setError(t("agentMail.autoReplyBlockedSender"));
      return false;
    }
    const next = Array.from(new Set([...emailList(kind), ...additions]));
    void updateList(kind, next);
    return true;
  }

  function removeEmail(kind: SenderListKind, email: string) {
    void updateList(
      kind,
      emailList(kind).filter((item) => item !== email),
    );
  }

  function enableAutoReplyForSender(raw: string) {
    const sender = raw.trim().toLowerCase();
    if (!isEmail(sender)) return;
    if (local.blocklist.includes(sender)) {
      setError(t("agentMail.autoReplyBlockedSender"));
      return;
    }
    const next = Array.from(new Set([...local.autoReplyAllowlist, sender]));
    void patchMailbox(
      { replyMode: "auto", autoReplyAllowlist: next },
      t("agentMail.autoReplyEnabledForSender"),
    );
  }

  function copyAddress() {
    void copyText(local.address)
      .then(() => notify(t("agentMail.addressCopied")))
      .catch(() => setError(t("agentMail.actionFailed")));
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
      const input: AgentMailSendInput = {
        mailboxId: local.id,
        to,
        subject,
        text,
      };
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

  function closeCompose() {
    setComposing(false);
    setComposeError("");
  }

  const visibleThreads =
    filter === "all" ? threads : threads.filter((thread) => thread.state === filter);

  const filterOptions: {
    id: "all" | AgentMailThread["state"];
    label: string;
  }[] = [
    { id: "all", label: t("agentMail.filterAll") },
    { id: "quarantined", label: t("agentMail.filterQuarantined") },
    { id: "open", label: t("agentMail.filterOpen") },
    { id: "archived", label: t("agentMail.filterArchived") },
  ];

  const filterCount = (id: "all" | AgentMailThread["state"]) =>
    id === "all" ? threads.length : threads.filter((thread) => thread.state === id).length;

  const unreadTotal = threads.reduce((sum, thread) => sum + thread.unreadCount, 0);
  const pendingTotal = threads.reduce((sum, thread) => sum + thread.pendingCount, 0);

  if (activeThread) {
    const thread = activeThread.thread;
    return (
      <View style={{ gap: space.sm }}>
        <View style={[s.between, { gap: 8, flexWrap: "wrap" }]}>
          <Button
            small
            variant="ghost"
            icon={ChevronLeft}
            onPress={() => {
              setError("");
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
        <ErrorNotice error={error} />
        <View
          style={{
            padding: space.md,
            borderRadius: radius.large,
            borderWidth: 1,
            borderColor: thread.state === "quarantined" ? colors.alertVolume : colors.line,
            backgroundColor: colors.paper,
            gap: 8,
          }}
        >
          <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
            <StatusBadge
              tone={threadStateTone(thread.state)}
              label={t(THREAD_STATE_KEYS[thread.state])}
            />
            <Text style={s.small}>
              {t("agentMail.messageCount", { count: thread.messageCount })}
            </Text>
          </View>
          <Text
            style={{
              fontSize: 19,
              lineHeight: 28,
              fontWeight: "600",
              color: colors.text,
            }}
          >
            {thread.subject || t("agentMail.threadsTitle")}
          </Text>
          {thread.participants.length > 0 ? (
            <Text numberOfLines={2} style={s.small}>
              {thread.participants.join(" · ")}
            </Text>
          ) : null}
        </View>
        {threadLoading && activeThread.messages.length === 0 ? (
          <View style={{ paddingVertical: space.xl, alignItems: "center" }}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : activeThread.messages.length === 0 ? (
          <View
            style={{
              padding: space.md,
              borderRadius: radius.medium,
              backgroundColor: colors.surfaceSoft,
            }}
          >
            <Text style={s.small}>{t("agentMail.noMessages")}</Text>
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {activeThread.messages.map((message) => {
              const recipient = message.to[0]?.trim().toLowerCase() ?? "";
              const canAutoReply =
                message.direction === "draft" &&
                message.status === "awaiting_approval" &&
                isEmail(recipient) &&
                !local.autoReplyAllowlist.includes(recipient) &&
                !local.blocklist.includes(recipient);
              return (
                <MessageCard
                  key={message.id}
                  message={message}
                  busy={busy !== null}
                  draftText={draftEdits[message.id] ?? message.text}
                  onDraftTextChange={(value) =>
                    setDraftEdits((current) => ({
                      ...current,
                      [message.id]: value,
                    }))
                  }
                  onDecide={(decision, text) => decide(message, decision, text)}
                  onAutoReply={canAutoReply ? () => enableAutoReplyForSender(recipient) : undefined}
                  onSaveAttachment={(attachment) => saveAttachment(message, attachment)}
                />
              );
            })}
          </View>
        )}
        {thread.state === "open" ? (
          <View
            style={{
              padding: space.md,
              borderRadius: radius.large,
              borderWidth: 1,
              borderColor: colors.line,
              backgroundColor: colors.paper,
              gap: 10,
            }}
          >
            <View style={[s.row, { gap: 8, alignItems: "flex-start" }]}>
              <IconTile icon={Reply} tone="sky" size={28} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    fontSize: 14,
                    lineHeight: 22,
                    fontWeight: "600",
                    color: colors.text,
                  }}
                >
                  {t("agentMail.replyTitle")}
                </Text>
                <Text style={s.small}>{t("agentMail.replyHint")}</Text>
              </View>
            </View>
            <MailField
              label={t("agentMail.replyPlaceholder")}
              value={replyText}
              onChangeText={setReplyText}
              placeholder={t("agentMail.replyPlaceholder")}
              multiline
              minHeight={84}
            />
            <View style={[s.row, { gap: 8 }]}>
              <Button
                small
                variant="default"
                icon={Reply}
                disabled={busy !== null || !replyText.trim()}
                onPress={() => createReply(thread.id)}
              >
                {t("agentMail.createReplyDraft")}
              </Button>
            </View>
          </View>
        ) : (
          <View
            style={[
              s.row,
              {
                gap: 8,
                alignItems: "flex-start",
                padding: space.sm,
                borderRadius: radius.medium,
                backgroundColor:
                  thread.state === "quarantined" ? colors.alertVolumeSurface : colors.surfaceSoft,
              },
            ]}
          >
            {thread.state === "quarantined" ? (
              <ShieldAlert size={15} color={colors.alertVolumeText} />
            ) : (
              <Archive size={15} color={colors.muted} />
            )}
            <Text style={[s.small, { flex: 1, lineHeight: 18 }]}>
              {t(
                thread.state === "archived"
                  ? "agentMail.archivedThreadHint"
                  : "agentMail.quarantinedThreadHint",
              )}
            </Text>
          </View>
        )}
      </View>
    );
  }

  const tabs: HubTabItem<MailboxView>[] = [
    { id: "mail", label: t("agentMail.tabInbox"), count: threads.length },
    { id: "settings", label: t("agentMail.tabSettings") },
  ];

  return (
    <View style={{ gap: space.sm }}>
      <ErrorNotice error={error} />
      {providerReady === false ? <AlertBanner text={t("agentMail.providerNotReady")} /> : null}
      {killSwitch ? <AlertBanner text={t("agentMail.killSwitch")} /> : null}

      <View
        style={{
          padding: space.md,
          borderRadius: radius.large,
          borderWidth: 1,
          borderColor: colors.line,
          backgroundColor: colors.paper,
          gap: space.sm,
        }}
      >
        <View style={[s.row, { gap: 10, alignItems: "flex-start" }]}>
          {agentName ? (
            <AgentOrb avatar={agentAvatar ?? "orb"} bot={agentBot} size={40} />
          ) : (
            <IconTile icon={Mail} tone="sky" size={40} />
          )}
          <View style={{ flex: 1, flexShrink: 1, minWidth: 0, gap: 4 }}>
            <Text
              style={{
                fontSize: 15,
                lineHeight: 22,
                fontWeight: "600",
                color: colors.text,
              }}
            >
              {agentName ?? t("agentMail.title")}
            </Text>
            <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
              <StatusBadge
                tone={mailboxStatusTone(local.status)}
                label={t(mailboxStatusKey(local.status))}
              />
              {unreadTotal > 0 ? (
                <StatusBadge
                  tone="running"
                  label={t("agentMail.unreadSummary", { count: unreadTotal })}
                  textColor={colors.primaryStrong}
                  style={{ backgroundColor: colors.sky }}
                />
              ) : null}
              {pendingTotal > 0 ? (
                <StatusBadge
                  tone="waiting"
                  label={t("agentMail.pendingCount", { count: pendingTotal })}
                  textColor={colors.alertVolumeText}
                  style={{ backgroundColor: colors.orange }}
                />
              ) : null}
            </View>
          </View>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={s.label}>{t("agentMail.addressLabel")}</Text>
          <View style={[s.row, { gap: 10, alignItems: "center", flexWrap: "wrap" }]}>
            <Text
              selectable
              style={{
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: 220,
                minWidth: 0,
                fontSize: 18,
                lineHeight: 26,
                fontWeight: "600",
                color: colors.text,
              }}
            >
              {local.address}
            </Text>
            <Button small variant="outline" icon={Copy} onPress={copyAddress}>
              {t("agentMail.copyAddress")}
            </Button>
          </View>
        </View>
        <View
          style={[
            s.row,
            {
              gap: 10,
              flexWrap: "wrap",
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: colors.lineSoft,
            },
          ]}
        >
          <View style={[s.row, { gap: 4 }]}>
            <ShieldCheck size={13} color={colors.muted} />
            <Text style={s.small}>{t(inboundPolicyKey(local.inboundPolicy))}</Text>
          </View>
          <View style={[s.row, { gap: 4 }]}>
            <Reply size={13} color={colors.muted} />
            <Text style={s.small}>
              {local.replyMode === "auto"
                ? t("agentMail.autoReplySummary", { count: local.autoReplyAllowlist.length })
                : t(replyModeKey(local.replyMode))}
            </Text>
          </View>
        </View>
      </View>

      <HubTabs items={tabs} active={view} onChange={setView} />

      {view === "mail" ? (
        <View style={{ gap: 10 }}>
          <View style={[s.between, { gap: 8 }]}>
            <View style={[s.row, { gap: 8 }]}>
              <Text
                style={{
                  fontSize: 14,
                  lineHeight: 22,
                  fontWeight: "600",
                  color: colors.text,
                }}
              >
                {t("agentMail.threadsTitle")}
              </Text>
              <View
                style={{
                  minWidth: 20,
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: radius.full,
                  backgroundColor: colors.surfaceSoft,
                  alignItems: "center",
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    lineHeight: 17,
                    fontWeight: "600",
                    color: colors.muted,
                  }}
                >
                  {threads.length}
                </Text>
              </View>
            </View>
            <View style={[s.row, { gap: 6 }]}>
              <Button
                small
                variant="default"
                icon={Plus}
                onPress={() => {
                  setComposing((value) => !value);
                  setComposeError("");
                }}
              >
                {t("agentMail.compose")}
              </Button>
              <IconButton
                icon={RefreshCw}
                label={t("agentMail.refresh")}
                variant="outline"
                size={28}
                disabled={threadsLoading}
                onPress={() => void loadThreads()}
              />
            </View>
          </View>

          {composing ? (
            <View
              style={{
                padding: space.md,
                borderRadius: radius.large,
                borderWidth: 1,
                borderColor: colors.accentLine,
                backgroundColor: colors.paper,
                gap: 10,
              }}
            >
              <View style={[s.row, { gap: 8, alignItems: "flex-start" }]}>
                <IconTile icon={Pencil} tone="sky" size={28} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text
                    style={{
                      fontSize: 14,
                      lineHeight: 22,
                      fontWeight: "600",
                      color: colors.text,
                    }}
                  >
                    {t("agentMail.compose")}
                  </Text>
                  <Text style={s.small}>{t("agentMail.composeHint")}</Text>
                </View>
              </View>
              <MailField
                label={t("agentMail.composeTo")}
                value={composeTo}
                onChangeText={setComposeTo}
                placeholder={t("agentMail.composeToPlaceholder")}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <MailField
                label={t("agentMail.composeSubject")}
                value={composeSubject}
                onChangeText={setComposeSubject}
                placeholder={t("agentMail.composeSubject")}
              />
              <MailField
                label={t("agentMail.composeText")}
                value={composeText}
                onChangeText={setComposeText}
                placeholder={t("agentMail.composeTextPlaceholder")}
                multiline
                minHeight={104}
              />
              {composeError ? <ErrorNotice error={composeError} /> : null}
              <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
                <Button
                  small
                  variant="default"
                  icon={Send}
                  disabled={busy !== null}
                  onPress={submitCompose}
                >
                  {t("agentMail.createDraft")}
                </Button>
                <Button small variant="ghost" onPress={closeCompose}>
                  {t("agentMail.cancel")}
                </Button>
              </View>
            </View>
          ) : null}

          <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
            {filterOptions.map((option) => (
              <FilterChip
                key={option.id}
                label={option.label}
                count={filterCount(option.id)}
                selected={filter === option.id}
                onPress={() => setFilter(option.id)}
              />
            ))}
          </View>

          {threadError ? <ErrorNotice error={threadError} /> : null}
          {threadsLoading && threads.length === 0 ? (
            <View style={{ paddingVertical: space.xl, alignItems: "center" }}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : visibleThreads.length === 0 ? (
            <View
              style={{
                alignItems: "center",
                gap: 8,
                paddingVertical: space.xl,
                paddingHorizontal: space.md,
                borderRadius: radius.large,
                borderWidth: 1,
                borderStyle: "dashed",
                borderColor: colors.line,
                backgroundColor: colors.surfaceRaised,
              }}
            >
              <IconTile icon={Inbox} tone="neutral" size={36} />
              <Text style={[s.small, { textAlign: "center", lineHeight: 19 }]}>
                {t("agentMail.threadsEmpty")}
              </Text>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              {visibleThreads.map((thread) => {
                const unread = thread.unreadCount > 0;
                const isQuarantined = thread.state === "quarantined";
                const isArchived = thread.state === "archived";
                return (
                  <HoverPressable
                    key={thread.id}
                    accessibilityRole="button"
                    onPress={() => void openThread(thread.id)}
                    style={({ pressed, hovered }) => ({
                      padding: space.sm,
                      borderRadius: radius.large,
                      borderWidth: 1,
                      borderColor: isQuarantined
                        ? colors.alertVolume
                        : unread
                          ? colors.accentLine
                          : colors.line,
                      backgroundColor: isArchived
                        ? colors.surfaceSoft
                        : pressed
                          ? colors.overlay1
                          : hovered
                            ? colors.surfaceRaised
                            : colors.paper,
                      gap: 6,
                    })}
                  >
                    <View style={[s.between, { gap: 8, alignItems: "flex-start" }]}>
                      <View
                        style={[
                          s.row,
                          {
                            gap: 7,
                            flex: 1,
                            minWidth: 0,
                            alignItems: "flex-start",
                          },
                        ]}
                      >
                        {unread ? (
                          <View
                            accessibilityLabel={t("agentMail.unreadLabel")}
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: radius.full,
                              backgroundColor: colors.primary,
                              marginTop: 7,
                            }}
                          />
                        ) : null}
                        <Text
                          numberOfLines={1}
                          style={{
                            flex: 1,
                            fontSize: 14,
                            lineHeight: 22,
                            fontWeight: unread ? "700" : "600",
                            color: colors.text,
                          }}
                        >
                          {thread.subject || t("agentMail.threadsTitle")}
                        </Text>
                      </View>
                      <Text style={[s.small, { marginTop: 2 }]}>
                        {timeLabel(thread.lastMessageAt)}
                      </Text>
                    </View>
                    <Text numberOfLines={1} style={s.small}>
                      {thread.lastMessagePreview ?? thread.participants.join(", ")}
                    </Text>
                    <View style={[s.between, { gap: 8, flexWrap: "wrap" }]}>
                      <View style={[s.row, { gap: 6, flexWrap: "wrap", flexShrink: 1 }]}>
                        {thread.state !== "open" ? (
                          <StatusBadge
                            tone={threadStateTone(thread.state)}
                            label={t(THREAD_STATE_KEYS[thread.state])}
                          />
                        ) : null}
                        {thread.pendingCount > 0 ? (
                          <StatusBadge
                            tone="waiting"
                            label={t("agentMail.pendingCount", {
                              count: thread.pendingCount,
                            })}
                            textColor={colors.alertVolumeText}
                            style={{ backgroundColor: colors.orange }}
                          />
                        ) : null}
                      </View>
                      <View style={[s.row, { gap: 4, flexShrink: 1, marginLeft: "auto" }]}>
                        <Text numberOfLines={1} style={[s.small, { flexShrink: 1 }]}>
                          {thread.participants[0] ?? ""}
                        </Text>
                        <ChevronRight size={14} color={colors.faint} />
                      </View>
                    </View>
                  </HoverPressable>
                );
              })}
            </View>
          )}
        </View>
      ) : (
        <View style={{ gap: space.sm }}>
          <SectionCard
            icon={Settings2}
            tone="sky"
            title={t("agentMail.rulesTitle")}
            hint={t("agentMail.rulesHint")}
          >
            <SettingBlock title={t("agentMail.statusHeading")} hint={t("agentMail.statusHint")}>
              <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
                {(["active", "paused", "disabled"] as const).map((status) => (
                  <OptionChip
                    key={status}
                    label={t(mailboxStatusKey(status))}
                    selected={local.status === status}
                    disabled={busy !== null}
                    onPress={() => {
                      if (local.status === status) return;
                      void patchMailbox({ status }, t("agentMail.statusUpdated"));
                    }}
                  />
                ))}
              </View>
            </SettingBlock>
            <View style={s.divider} />
            <SettingBlock
              title={t("agentMail.inboundPolicyLabel")}
              hint={t("agentMail.inboundPolicyHint")}
            >
              <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
                {(["allowlist", "open", "disabled"] as const).map((policy) => (
                  <OptionChip
                    key={policy}
                    label={t(inboundPolicyKey(policy))}
                    selected={local.inboundPolicy === policy}
                    disabled={busy !== null}
                    onPress={() => {
                      if (local.inboundPolicy === policy) return;
                      void patchMailbox({ inboundPolicy: policy }, t("agentMail.settingsSaved"));
                    }}
                  />
                ))}
              </View>
            </SettingBlock>
            <View style={s.divider} />
            <SettingBlock title={t("agentMail.replyModeLabel")} hint={t("agentMail.replyModeHint")}>
              <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
                {(["draft", "auto", "off"] as const).map((mode) => (
                  <OptionChip
                    key={mode}
                    label={t(replyModeKey(mode))}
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
                <View
                  style={[
                    s.row,
                    {
                      gap: 6,
                      alignItems: "flex-start",
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: radius.medium,
                      backgroundColor:
                        local.autoReplyAllowlist.length === 0 ? colors.errorSoft : colors.sky,
                    },
                  ]}
                >
                  {local.autoReplyAllowlist.length === 0 ? (
                    <ShieldAlert size={14} color={colors.danger} />
                  ) : (
                    <ShieldCheck size={14} color={colors.primaryStrong} />
                  )}
                  <Text
                    style={[
                      s.small,
                      {
                        flex: 1,
                        color:
                          local.autoReplyAllowlist.length === 0
                            ? colors.danger
                            : colors.primaryStrong,
                        lineHeight: 18,
                      },
                    ]}
                  >
                    {t(
                      local.autoReplyAllowlist.length === 0
                        ? "agentMail.autoReplyEmptyNote"
                        : "agentMail.autoReplyNote",
                    )}
                  </Text>
                </View>
              ) : null}
            </SettingBlock>
            <View style={s.divider} />
            <ToggleRow
              title={t("agentMail.notifyLabel")}
              hint={t("agentMail.notifyHint")}
              checked={local.notify}
              disabled={busy !== null}
              onPress={() => {
                void patchMailbox({ notify: !local.notify }, t("agentMail.settingsSaved"));
              }}
            />
          </SectionCard>

          {local.replyMode === "auto" ? (
            <SenderListCard
              icon={Reply}
              tone="sky"
              title={t("agentMail.autoReplyRecipientsLabel")}
              hint={t("agentMail.autoReplyRecipientsHint")}
              count={local.autoReplyAllowlist.length}
              emptyLabel={t("agentMail.autoReplyRecipientsEmpty")}
              items={local.autoReplyAllowlist}
              placeholder={t("agentMail.emailPlaceholder")}
              addLabel={t("agentMail.add")}
              removeLabel={t("agentMail.remove")}
              onAdd={(raw) => addEmails("autoReplyAllowlist", raw)}
              onRemove={(email) => removeEmail("autoReplyAllowlist", email)}
            />
          ) : null}

          <SectionCard
            icon={Mail}
            tone="sky"
            title={t("agentMail.changeAddress")}
            hint={t("agentMail.addressChangeHint")}
          >
            <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
              <TextInput
                value={localPart}
                onChangeText={(value) => setLocalPart(value.toLowerCase())}
                placeholder={t("agentMail.addressPlaceholder")}
                placeholderTextColor={colors.faint}
                autoCapitalize="none"
                autoCorrect={false}
                style={[s.input, { flexGrow: 1, flexBasis: 180, minWidth: 0 }]}
              />
              <Button
                small
                variant="default"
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
          </SectionCard>

          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: space.sm,
              alignItems: "stretch",
            }}
          >
            <SenderListCard
              style={{ flexGrow: 1, flexBasis: 260 }}
              icon={ShieldCheck}
              tone="green"
              title={t("agentMail.allowlistLabel")}
              hint={t("agentMail.allowlistHint")}
              count={local.allowlist.length}
              emptyLabel={t("agentMail.allowlistEmpty")}
              items={local.allowlist}
              placeholder={t("agentMail.emailPlaceholder")}
              addLabel={t("agentMail.add")}
              removeLabel={t("agentMail.remove")}
              onAdd={(raw) => addEmails("allowlist", raw)}
              onRemove={(email) => removeEmail("allowlist", email)}
            />
            <SenderListCard
              style={{ flexGrow: 1, flexBasis: 260 }}
              icon={ShieldAlert}
              tone="danger"
              title={t("agentMail.blocklistLabel")}
              hint={t("agentMail.blocklistHint")}
              count={local.blocklist.length}
              emptyLabel={t("agentMail.blocklistEmpty")}
              items={local.blocklist}
              placeholder={t("agentMail.emailPlaceholder")}
              addLabel={t("agentMail.add")}
              removeLabel={t("agentMail.remove")}
              onAdd={(raw) => addEmails("blocklist", raw)}
              onRemove={(email) => removeEmail("blocklist", email)}
            />
          </View>
        </View>
      )}
    </View>
  );
}
