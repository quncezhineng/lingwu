import { type ReactNode, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "./app-text";
import { type TranslationFn, useTranslation } from "./i18n";
import {
  Activity,
  Bell,
  Bot,
  Brain,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDollarSign,
  Globe2,
  type IconComponent,
  Inbox,
  ListChecks,
  Mail,
  Monitor,
  Search,
  Send,
  Target,
  Trash2,
  Users,
  X,
} from "./icons";
import { themed } from "./themed";
import { colors } from "./ui";

export type ToolStepStatus = "inProgress" | "executing" | "complete";

type ToolArguments = Readonly<Record<string, unknown>>;

const RESULT_LIMIT = 12_000;

const toolIcons: Record<string, IconComponent> = {
  search_web: Search,
  search_mail: Mail,
  read_mail_thread: Mail,
  mail_list: Inbox,
  mail_read: Mail,
  mail_search: Search,
  mail_draft_reply: Mail,
  mail_send: Send,
  mail_forward: Send,
  mail_move_to_trash: Trash2,
  browse_web: Globe2,
  use_desktop: Monitor,
  present_choices: ListChecks,
  delegate_task: Send,
  list_agents: Bot,
  create_agent: Bot,
  create_team_channel: Users,
  orchestrate_task: Users,
  submit_orchestration: Users,
  SendToAgent: Send,
  agent_status: Activity,
  create_goal: Target,
  watch_page: Bell,
  remember_fact: Brain,
  recall_memory: Brain,
  recall: Brain,
  read_calendar: CalendarDays,
  get_quote: CircleDollarSign,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseToolArguments(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseResult(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
}

function clip(value: string, limit = 80): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > limit ? `${compact.slice(0, limit - 1)}…` : compact;
}

function textArgument(args: ToolArguments, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function firstQuery(args: ToolArguments): string {
  const queries = args.search_queries;
  if (Array.isArray(queries)) {
    const first = queries.find(
      (value): value is string => typeof value === "string" && !!value.trim(),
    );
    if (first) return first;
  }
  return textArgument(args, "query") || textArgument(args, "objective");
}

function siteFromUrl(value: string): string {
  if (!value) return "";
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return clip(value, 48);
  }
}

function resultTitle(value: unknown): string {
  const parsed = parseResult(value);
  return isRecord(parsed) && typeof parsed.title === "string" ? parsed.title : "";
}

function mailSubject(value: unknown): string {
  const parsed = parseResult(value);
  if (!isRecord(parsed) || !Array.isArray(parsed.messages)) return "";
  const message = parsed.messages.at(-1);
  return isRecord(message) && typeof message.subject === "string" ? message.subject : "";
}

function agentMailSubject(value: unknown): string {
  const parsed = parseResult(value);
  if (!isRecord(parsed)) return "";
  if (typeof parsed.subject === "string") return parsed.subject;
  if (isRecord(parsed.thread) && typeof parsed.thread.subject === "string") {
    return parsed.thread.subject;
  }
  return "";
}

function resultError(value: unknown): string {
  const parsed = parseResult(value);
  return isRecord(parsed) && typeof parsed.error === "string" ? parsed.error : "";
}

function toolTitle(tool: string, args: ToolArguments, result: unknown, t: TranslationFn): string {
  const query = firstQuery(args);
  switch (tool) {
    case "search_web":
      return query
        ? t("tools.toolStepWebSearchFor", { query: clip(query) })
        : t("tools.toolStepWebSearch");
    case "search_mail":
      return query
        ? t("tools.toolStepMailSearchFor", { query: clip(query) })
        : t("tools.toolStepMailSearch");
    case "read_mail_thread": {
      const subject = mailSubject(result);
      return subject
        ? t("tools.toolStepReadEmailSubject", { subject: clip(subject) })
        : t("tools.toolStepReadEmail");
    }
    case "mail_list":
      return t("tools.toolStepAgentMailList");
    case "mail_read": {
      const subject = agentMailSubject(result);
      return subject
        ? t("tools.toolStepAgentMailReadSubject", { subject: clip(subject) })
        : t("tools.toolStepAgentMailRead");
    }
    case "mail_search":
      return query
        ? t("tools.toolStepAgentMailSearchFor", { query: clip(query) })
        : t("tools.toolStepAgentMailSearch");
    case "mail_draft_reply": {
      const subject = agentMailSubject(result);
      return subject
        ? t("tools.toolStepAgentMailDraftReplySubject", { subject: clip(subject) })
        : t("tools.toolStepAgentMailDraftReply");
    }
    case "mail_send": {
      const subject = textArgument(args, "subject") || agentMailSubject(result);
      return subject
        ? t("tools.toolStepAgentMailSendSubject", { subject: clip(subject) })
        : t("tools.toolStepAgentMailSend");
    }
    case "mail_forward": {
      const subject = agentMailSubject(result);
      return subject
        ? t("tools.toolStepAgentMailForwardSubject", { subject: clip(subject) })
        : t("tools.toolStepAgentMailForward");
    }
    case "mail_move_to_trash":
      return t("tools.toolStepAgentMailTrash");
    case "browse_web": {
      const title = resultTitle(result);
      if (title) return t("tools.toolStepBrowsePage", { title: clip(title) });
      const site = siteFromUrl(textArgument(args, "url"));
      return site ? t("tools.toolStepBrowseSite", { site }) : t("tools.toolStepBrowseWeb");
    }
    case "use_desktop": {
      const action = textArgument(args, "action");
      const text = textArgument(args, "text");
      if (action === "screenshot") return t("tools.toolStepDesktopScreenshot");
      if (action === "left_click" || action === "double_click" || action === "right_click") {
        return t("tools.toolStepDesktopClick");
      }
      if (action === "type" && text) {
        return t("tools.toolStepDesktopType", { text: clip(text, 48) });
      }
      if (action === "key" && text) return t("tools.toolStepDesktopKey", { key: clip(text, 32) });
      if (action === "scroll") return t("tools.toolStepDesktopScroll");
      if (action === "wait") return t("tools.toolStepDesktopWait");
      return t("tools.toolStepDesktop");
    }
    case "present_choices":
      return t("tools.toolStepChoices");
    case "delegate_task": {
      const title = textArgument(args, "title") || textArgument(args, "prompt");
      return title
        ? t("tools.toolStepDelegateTitle", { title: clip(title) })
        : t("tools.toolStepDelegate");
    }
    case "list_agents":
      return t("tools.toolStepListAgents");
    case "create_agent": {
      const title = textArgument(args, "name");
      return title
        ? t("tools.toolStepCreateAgentTitle", { title: clip(title) })
        : t("tools.toolStepCreateAgent");
    }
    case "create_team_channel": {
      const title = textArgument(args, "name");
      return title
        ? t("tools.toolStepCreateTeamTitle", { title: clip(title) })
        : t("tools.toolStepCreateTeam");
    }
    case "orchestrate_task":
    case "submit_orchestration": {
      const title = textArgument(args, "title") || textArgument(args, "prompt");
      return title
        ? t("tools.toolStepOrchestrateTitle", { title: clip(title) })
        : t("tools.toolStepOrchestrate");
    }
    case "SendToAgent": {
      const title = textArgument(args, "title") || textArgument(args, "target");
      return title
        ? t("tools.toolStepSendToAgentTitle", { title: clip(title) })
        : t("tools.toolStepSendToAgent");
    }
    case "agent_status":
      return t("tools.toolStepAgentStatus");
    case "list_reminders":
    case "reminders":
      return t("tools.toolStepReminders");
    case "recall_memory":
    case "recall":
      return t("tools.toolStepRecallMemory");
    case "use_skill": {
      const title = textArgument(args, "skillId");
      return title
        ? t("tools.toolStepUseSkillTitle", { title: clip(title) })
        : t("tools.toolStepUseSkill");
    }
    case "create_goal": {
      const title = textArgument(args, "title");
      return title ? t("tools.toolStepGoalTitle", { title: clip(title) }) : t("tools.toolStepGoal");
    }
    case "watch_page": {
      const title = textArgument(args, "title");
      return title
        ? t("tools.toolStepWatchTitle", { title: clip(title) })
        : t("tools.toolStepWatch");
    }
    case "remember_fact": {
      const text = textArgument(args, "text");
      return text ? t("tools.toolStepMemoryText", { text: clip(text) }) : t("tools.toolStepMemory");
    }
    case "read_calendar":
      return t("tools.toolStepCalendar");
    case "get_quote": {
      const symbols = Array.isArray(args.symbols)
        ? args.symbols
            .filter((value): value is string => typeof value === "string" && !!value.trim())
            .slice(0, 3)
            .join("、")
        : "";
      return symbols
        ? t("tools.toolStepQuoteFor", { symbols: clip(symbols, 48) })
        : t("tools.toolStepQuote");
    }
    default:
      return t("tools.toolStepUnknown", {
        tool: tool.replace(/[_-]+/g, " ").replace(/^./, (letter) => letter.toUpperCase()),
      });
  }
}

function printable(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function argumentValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function ToolStep({
  tool,
  args: rawArgs,
  result,
  status,
  defaultOpen = false,
  children,
}: {
  tool: string;
  args?: ToolArguments;
  result?: unknown;
  status: ToolStepStatus;
  defaultOpen?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [toggledOpen, setToggledOpen] = useState<boolean | null>(null);
  const args = rawArgs ?? {};
  const title = toolTitle(tool, args, result, t);
  const error = resultError(result);
  const running = status !== "complete";
  const failed = !running && !!error;
  const canExpand = !!children || Object.keys(args).length > 0 || result !== undefined;
  // 默认折叠：成功与失败都保持收起，交由用户手动展开查看明细。
  const expanded = toggledOpen ?? defaultOpen;
  const Icon = toolIcons[tool] ?? Bot;
  const statusText = failed
    ? t("tools.toolStepFailed")
    : running
      ? t("tools.toolStepRunning")
      : t("tools.toolStepComplete");
  const output = error || (result === undefined ? "" : printable(parseResult(result)));
  const truncated = output.length > RESULT_LIMIT;
  const shownOutput = truncated ? output.slice(0, RESULT_LIMIT) : output;
  const entries = Object.entries(args).filter(
    ([, value]) => value !== undefined && value !== null && value !== "",
  );

  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title} · ${statusText}`}
        accessibilityHint={
          canExpand
            ? t(expanded ? "tools.toolStepHideDetails" : "tools.toolStepShowDetails")
            : undefined
        }
        accessibilityState={canExpand ? { expanded } : undefined}
        disabled={!canExpand}
        onPress={() => setToggledOpen(!expanded)}
        style={({ pressed }) => [
          styles.header,
          pressed && canExpand && styles.headerPressed,
          !canExpand && styles.headerStatic,
        ]}
      >
        <Icon size={15} color={colors.muted} />
        <Text numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        {failed ? (
          <X size={14} color={colors.danger} />
        ) : running ? (
          <ActivityIndicator size="small" color={colors.primary} style={styles.spinner} />
        ) : (
          <Check size={14} color={colors.success} />
        )}
        {canExpand &&
          (expanded ? (
            <ChevronDown size={14} color={colors.muted} />
          ) : (
            <ChevronRight size={14} color={colors.muted} />
          ))}
      </Pressable>
      {expanded && canExpand && (
        <View style={styles.details}>
          {children ?? (
            <View style={styles.rawDetails}>
              {entries.length > 0 && (
                <View style={styles.section}>
                  <Text style={styles.sectionLabel}>{t("tools.toolStepArguments")}</Text>
                  {entries.map(([key, value]) => (
                    <View key={key} style={styles.argumentRow}>
                      <Text selectable style={styles.argumentKey}>
                        {key}
                      </Text>
                      <Text selectable style={styles.argumentValue}>
                        {argumentValue(value)}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
              {!!output && (
                <View style={styles.section}>
                  <Text style={styles.sectionLabel}>{t("tools.toolStepResult")}</Text>
                  <ScrollView
                    nestedScrollEnabled
                    style={styles.outputScroll}
                    contentContainerStyle={styles.outputContent}
                  >
                    <Text selectable style={styles.output}>
                      {shownOutput}
                    </Text>
                  </ScrollView>
                  {truncated && (
                    <Text style={styles.truncated}>{t("tools.toolStepOutputTruncated")}</Text>
                  )}
                </View>
              )}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const styles = themed(() =>
  StyleSheet.create({
    wrap: {
      width: "100%",
      // 与对话回复卡片同宽，避免工具卡片比正文窄一截。
      maxWidth: 860,
      alignSelf: "flex-start",
    },
    header: {
      alignSelf: "flex-start",
      maxWidth: "100%",
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.surface,
    },
    headerPressed: {
      backgroundColor: colors.overlay2,
    },
    headerStatic: {
      opacity: 0.92,
    },
    title: {
      flexShrink: 1,
      color: colors.muted,
      fontSize: 13,
      lineHeight: 18,
    },
    spinner: {
      width: 14,
      height: 14,
      transform: [{ scale: 0.72 }],
    },
    details: {
      marginTop: 7,
    },
    rawDetails: {
      gap: 13,
      paddingHorizontal: 13,
      paddingVertical: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.surface,
    },
    section: {
      gap: 6,
    },
    sectionLabel: {
      color: colors.muted,
      fontSize: 10,
      fontWeight: "700",
      letterSpacing: 1,
      textTransform: "uppercase",
    },
    argumentRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 10,
    },
    argumentKey: {
      width: 92,
      flexShrink: 0,
      color: colors.muted,
      fontSize: 11,
      lineHeight: 16,
    },
    argumentValue: {
      flex: 1,
      color: colors.text,
      fontSize: 12,
      lineHeight: 17,
    },
    outputScroll: {
      maxHeight: 260,
      borderRadius: 9,
      backgroundColor: colors.paper,
    },
    outputContent: {
      padding: 10,
    },
    output: {
      color: colors.text,
      fontSize: 12,
      lineHeight: 17,
      fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }),
    },
    truncated: {
      color: colors.muted,
      fontSize: 11,
      lineHeight: 16,
    },
  }),
);
