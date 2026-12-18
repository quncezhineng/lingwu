import { ActivityIndicator, View } from "react-native";
import { z } from "zod";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { Inbox, Mail, Search, Send, Trash2 } from "./icons";
import { Button, Card, colors, ErrorNotice, s } from "./ui";
import { useWorkspace } from "./workspace";

const errorSchema = z.object({ error: z.string() });

const listSchema = z.object({
  mailboxes: z
    .array(
      z.object({
        id: z.string(),
        address: z.string(),
        displayName: z.string().optional(),
        status: z.string().optional(),
      }),
    )
    .default([]),
  threads: z
    .array(
      z.object({
        id: z.string(),
        mailboxId: z.string().optional(),
        mailboxAddress: z.string().optional(),
        subject: z.string().default(""),
        participants: z.array(z.string()).default([]),
        state: z.string().default("open"),
        messageCount: z.number().optional(),
        lastMessageAt: z.string().optional(),
        lastMessagePreview: z.string().optional(),
        pendingCount: z.number().optional(),
      }),
    )
    .default([]),
  truncated: z.boolean().optional(),
});

const readSchema = z.object({
  mailbox: z.object({ id: z.string(), address: z.string() }),
  thread: z.object({
    id: z.string(),
    subject: z.string().default(""),
    state: z.string().optional(),
    participants: z.array(z.string()).default([]),
    messageCount: z.number().optional(),
  }),
  messages: z
    .array(
      z.object({
        id: z.string(),
        direction: z.string(),
        status: z.string().optional(),
        from: z.string(),
        to: z.array(z.string()).default([]),
        cc: z.array(z.string()).default([]),
        subject: z.string().default(""),
        date: z.string().optional(),
        text: z.string().default(""),
        attachments: z
          .array(
            z.object({
              id: z.string(),
              filename: z.string(),
              mime: z.string().optional(),
              size: z.number().optional(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
  truncated: z.boolean().optional(),
});

const searchSchema = z.object({
  query: z.string().optional(),
  matches: z
    .array(
      z.object({
        threadId: z.string(),
        messageId: z.string().optional(),
        direction: z.string().optional(),
        status: z.string().optional(),
        from: z.string().default(""),
        to: z.array(z.string()).default([]),
        subject: z.string().default(""),
        date: z.string().optional(),
        snippet: z.string().default(""),
      }),
    )
    .default([]),
  truncated: z.boolean().optional(),
});

const draftSchema = z.object({
  status: z.string(),
  approvalRequired: z.boolean().optional(),
  draftId: z.string(),
  threadId: z.string(),
  mailboxId: z.string(),
  from: z.string(),
  to: z.array(z.string()).default([]),
  cc: z.array(z.string()).default([]),
  bcc: z.array(z.string()).optional(),
  subject: z.string().default(""),
  notice: z.string().optional(),
  forwardedFrom: z.string().optional(),
});

const trashSchema = z.object({
  threadId: z.string(),
  mailboxId: z.string().optional(),
  state: z.string().optional(),
  archived: z.boolean(),
  notice: z.string().optional(),
});

const draftTools = new Set(["mail_draft_reply", "mail_send", "mail_forward"]);

function parseResult(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function directionLabel(direction: string, t: ReturnType<typeof useTranslation>["t"]): string {
  if (direction === "inbound") return t("agentMail.directionInbound");
  if (direction === "draft") return t("agentMail.directionDraft");
  return t("agentMail.directionOutbound");
}

/**
 * 智能体邮箱工具（mail_*）在对话里的结果卡片。
 *
 * 只展示工具返回的摘要与草稿待批准状态；所有外发邮件仍需用户到「智能体邮箱」批准。
 */
export function AgentMailToolCard({
  tool,
  result,
  loading,
}: {
  tool: string;
  result: unknown;
  loading: boolean;
}) {
  const { t } = useTranslation();
  const { navigate } = useWorkspace();
  const cardStyle = { padding: 16, gap: 12, maxWidth: 440, width: "100%" as const };
  const value = parseResult(result);
  const error = errorSchema.safeParse(value);
  if (error.success) return <ErrorNotice error={error.data.error} />;
  if (loading) {
    return (
      <View style={[s.row, { gap: 10, padding: 14 }]}>
        <ActivityIndicator size="small" color={colors.primary} />
        <Text style={s.muted}>{t("tools.agentMailLoading")}</Text>
      </View>
    );
  }
  const openInbox = (
    <Button small icon={Inbox} onPress={() => navigate("agent-mail")}>
      {t("tools.agentMailOpenInbox")}
    </Button>
  );
  if (tool === "mail_list") {
    const parsed = listSchema.safeParse(value);
    if (!parsed.success) return <ErrorNotice error={t("tools.agentMailUndisplayable")} />;
    const { mailboxes, threads, truncated } = parsed.data;
    return (
      <Card style={cardStyle}>
        <View style={[s.row, { gap: 10 }]}>
          <View style={[s.iconBox, { width: 36, height: 36, borderRadius: 10 }]}>
            <Mail size={20} color={colors.primary} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[s.text, { fontWeight: "600" }]} numberOfLines={1}>
              {mailboxes.map((mailbox) => mailbox.address).join(", ") || t("agentMail.title")}
            </Text>
            <Text style={s.small}>{t("agentMail.messageCount", { count: threads.length })}</Text>
          </View>
        </View>
        {threads.length === 0 ? (
          <Text style={s.muted}>{t("tools.agentMailListEmpty")}</Text>
        ) : (
          <View style={{ gap: 10 }}>
            {threads.slice(0, 5).map((thread) => (
              <View key={thread.id} style={{ gap: 2 }}>
                <View style={[s.between, { gap: 8 }]}>
                  <Text style={[s.text, { fontWeight: "600", flex: 1 }]} numberOfLines={1}>
                    {thread.subject || t("tools.agentMailNoSubject")}
                  </Text>
                  {thread.pendingCount && thread.pendingCount > 0 ? (
                    <Text style={[s.small, { color: colors.orange }]}>
                      {t("agentMail.pendingCount", { count: thread.pendingCount })}
                    </Text>
                  ) : null}
                </View>
                <Text style={s.small} numberOfLines={1}>
                  {thread.participants.join(", ")}
                  {thread.state === "archived" ? ` · ${t("agentMail.threadArchived")}` : ""}
                </Text>
                {thread.lastMessagePreview ? (
                  <Text style={s.muted} numberOfLines={2}>
                    {thread.lastMessagePreview}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        )}
        {truncated ? <Text style={s.small}>{t("tools.agentMailTruncated")}</Text> : null}
        {openInbox}
      </Card>
    );
  }
  if (tool === "mail_read") {
    const parsed = readSchema.safeParse(value);
    if (!parsed.success) return <ErrorNotice error={t("tools.agentMailUndisplayable")} />;
    const { thread, messages, truncated } = parsed.data;
    const shown = messages.slice(-3);
    return (
      <Card style={cardStyle}>
        <View style={[s.row, { gap: 10 }]}>
          <View style={[s.iconBox, { width: 36, height: 36, borderRadius: 10 }]}>
            <Mail size={20} color={colors.primary} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[s.text, { fontWeight: "600" }]} numberOfLines={2}>
              {thread.subject || t("tools.agentMailNoSubject")}
            </Text>
            <Text style={s.small}>
              {t("agentMail.messageCount", {
                count: thread.messageCount ?? messages.length,
              })}
            </Text>
          </View>
        </View>
        {shown.length === 0 ? (
          <Text style={s.muted}>{t("tools.noMessagesInThread")}</Text>
        ) : (
          shown.map((message) => (
            <View key={message.id} style={{ gap: 3 }}>
              <View style={[s.between, { gap: 8 }]}>
                <Text style={[s.text, { fontWeight: "600", flex: 1 }]} numberOfLines={1}>
                  {message.from}
                </Text>
                <Text style={s.small}>{directionLabel(message.direction, t)}</Text>
              </View>
              <Text style={s.muted} numberOfLines={3}>
                {message.text}
              </Text>
              {message.attachments.length > 0 ? (
                <Text style={s.small}>
                  {t("tools.agentMailAttachments", {
                    names: message.attachments.map((item) => item.filename).join(", "),
                  })}
                </Text>
              ) : null}
            </View>
          ))
        )}
        {truncated ? <Text style={s.small}>{t("tools.showingExcerpt")}</Text> : null}
        {openInbox}
      </Card>
    );
  }
  if (tool === "mail_search") {
    const parsed = searchSchema.safeParse(value);
    if (!parsed.success) return <ErrorNotice error={t("tools.agentMailUndisplayable")} />;
    const { matches, truncated } = parsed.data;
    return (
      <Card style={cardStyle}>
        <View style={[s.row, { gap: 10 }]}>
          <View style={[s.iconBox, { width: 36, height: 36, borderRadius: 10 }]}>
            <Search size={20} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[s.text, { fontWeight: "600" }]}>
              {matches.length === 0
                ? t("tools.mailSearchNone")
                : t(
                    truncated
                      ? matches.length === 1
                        ? "tools.mailSearchFoundAtLeastOne"
                        : "tools.mailSearchFoundAtLeast"
                      : matches.length === 1
                        ? "tools.mailSearchFoundOne"
                        : "tools.mailSearchFound",
                    { count: matches.length },
                  )}
            </Text>
          </View>
        </View>
        {matches.slice(0, 5).map((match) => (
          <View
            key={`${match.threadId}:${match.messageId ?? match.date ?? match.subject}`}
            style={{ gap: 2 }}
          >
            <Text style={[s.text, { fontWeight: "600" }]} numberOfLines={1}>
              {match.subject || t("tools.agentMailNoSubject")}
            </Text>
            <Text style={s.small} numberOfLines={1}>
              {match.from}
            </Text>
            {match.snippet ? (
              <Text style={s.muted} numberOfLines={2}>
                {match.snippet}
              </Text>
            ) : null}
          </View>
        ))}
        {truncated ? <Text style={s.small}>{t("tools.agentMailTruncated")}</Text> : null}
        {openInbox}
      </Card>
    );
  }
  if (draftTools.has(tool)) {
    const parsed = draftSchema.safeParse(value);
    if (!parsed.success) return <ErrorNotice error={t("tools.agentMailUndisplayable")} />;
    const draft = parsed.data;
    const awaiting = draft.status === "awaiting_approval" || draft.approvalRequired === true;
    const Icon = tool === "mail_forward" ? Send : Mail;
    return (
      <Card style={cardStyle}>
        <View style={[s.row, { gap: 10 }]}>
          <View style={[s.iconBox, { width: 36, height: 36, borderRadius: 10 }]}>
            <Icon size={20} color={colors.primary} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[s.text, { fontWeight: "600" }]} numberOfLines={2}>
              {draft.subject || t("tools.agentMailNoSubject")}
            </Text>
            <Text style={s.small} numberOfLines={1}>
              {t("tools.agentMailRecipients", { recipients: draft.to.join(", ") })}
            </Text>
          </View>
        </View>
        {draft.forwardedFrom ? (
          <Text style={s.small}>
            {t("tools.agentMailForwardedFrom", { from: draft.forwardedFrom })}
          </Text>
        ) : null}
        <Text style={s.muted}>
          {awaiting
            ? t("tools.agentMailDraftNotice")
            : draft.status === "sent"
              ? t("agentMail.messageStatusSent")
              : draft.notice}
        </Text>
        {openInbox}
      </Card>
    );
  }
  if (tool === "mail_move_to_trash") {
    const parsed = trashSchema.safeParse(value);
    if (!parsed.success) return <ErrorNotice error={t("tools.agentMailUndisplayable")} />;
    return (
      <Card style={cardStyle}>
        <View style={[s.row, { gap: 10 }]}>
          <View style={[s.iconBox, { width: 36, height: 36, borderRadius: 10 }]}>
            <Trash2 size={20} color={colors.muted} />
          </View>
          <Text style={[s.muted, { flex: 1 }]}>{t("tools.agentMailTrashed")}</Text>
        </View>
        {openInbox}
      </Card>
    );
  }
  return <ErrorNotice error={t("tools.agentMailUndisplayable")} />;
}
