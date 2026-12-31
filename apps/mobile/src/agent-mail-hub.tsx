import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type {
  AgentMailbox,
  AgentMailboxListResponse,
  AgentMailThreadView,
} from "../../../packages/domain/src";
import { AgentMailboxPanel } from "./agent-mail-panel";
import { AgentOrb } from "./agent-orb";
import { useAgentSpace } from "./agent-space";
import { agentBotConfig } from "./agent-space-model";
import { Text } from "./app-text";
import { type TranslationKey, useTranslation } from "./i18n";
import { ChevronLeft, ChevronRight, Copy, Inbox, RefreshCw, ShieldAlert } from "./icons";
import { copyText } from "./message-share";
import { StatusBadge, type StatusTone } from "./status-badge";
import { Button, Card, colors, Empty, ErrorNotice, radius, s, space } from "./ui";
import { useWorkspace } from "./workspace";

/** 邮箱卡栅格：列间距，以及开启两列 / 三列所需的容器宽度。 */
const MAILBOX_GRID_GAP = 10;
const MAILBOX_GRID_2COL = 560;
const MAILBOX_GRID_3COL = 760;

function policyLabelKey(policy: AgentMailbox["inboundPolicy"]): TranslationKey {
  if (policy === "allowlist") return "agentMail.policyAllowlist";
  if (policy === "open") return "agentMail.policyOpen";
  return "agentMail.policyDisabled";
}

function replyModeLabelKey(mode: AgentMailbox["replyMode"]): TranslationKey {
  if (mode === "draft") return "agentMail.replyDraft";
  if (mode === "auto") return "agentMail.replyAuto";
  return "agentMail.replyOff";
}

function mailboxStatusLabelKey(status: AgentMailbox["status"]): TranslationKey {
  if (status === "active") return "agentMail.statusActive";
  if (status === "paused") return "agentMail.statusPaused";
  return "agentMail.statusDisabled";
}

function mailboxStatusTone(status: AgentMailbox["status"]): StatusTone {
  if (status === "active") return "done";
  if (status === "paused") return "paused";
  return "failed";
}

function StatTile({ label, value, accent }: { label: string; value: number; accent?: string }) {
  return (
    <View
      style={{
        flexGrow: 1,
        flexBasis: 118,
        minWidth: 0,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: radius.medium,
        backgroundColor: colors.surfaceSoft,
        gap: 2,
      }}
    >
      <Text
        style={[
          s.metric,
          {
            fontSize: 22,
            lineHeight: 28,
            fontWeight: "600",
            color: accent ?? colors.text,
          },
        ]}
      >
        {value}
      </Text>
      <Text style={s.small}>{label}</Text>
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
 * 设置 → 工作区 → 「智能体邮箱」汇总页。
 *
 * 汇总展示工作区内所有智能体的邮箱地址、状态与待处理数量，
 * 点击后进入单个邮箱的完整管理面板（与智能体详情页的邮箱分区同一套组件）。
 */
export function AgentMailHubScreen({
  onViewModeChange,
}: {
  onViewModeChange?: (mode: "detail" | "list") => void;
} = {}) {
  const { t } = useTranslation();
  const { api, notify } = useWorkspace();
  const { agents } = useAgentSpace();
  const [listed, setListed] = useState<AgentMailboxListResponse | null>(null);
  const [threads, setThreads] = useState<AgentMailThreadView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // 用列表容器的真实宽度（而不是窗口宽度）决定列数：本页嵌在设置页里，
  // 窗口很宽时容器仍可能偏窄，用窗口宽度会算出过窄的卡片。
  const [gridWidth, setGridWidth] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.request<AgentMailboxListResponse>("/api/agent-mail/mailboxes");
      setListed(result);
      if (result.enabled) {
        const data = await api.request<{ threads: AgentMailThreadView[] }>(
          "/api/agent-mail/threads",
        );
        setThreads(data.threads);
      } else {
        setThreads([]);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = listed?.mailboxes.find((item) => item.id === selectedId) ?? null;
  const agentFor = (mailbox: AgentMailbox) => agents.find((agent) => agent.id === mailbox.agentId);
  const agentName = (mailbox: AgentMailbox) => agentFor(mailbox)?.name ?? mailbox.displayName;

  if (selected) {
    const selectedAgent = agentFor(selected);
    return (
      <View style={{ gap: space.sm }}>
        <Button
          small
          variant="ghost"
          icon={ChevronLeft}
          style={{ alignSelf: "flex-start" }}
          onPress={() => {
            setSelectedId(null);
            onViewModeChange?.("list");
            void load();
          }}
        >
          {t("agentMail.backToHub")}
        </Button>
        <AgentMailboxPanel
          key={selected.id}
          mailbox={selected}
          providerReady={listed?.providerReady}
          killSwitch={listed?.killSwitch}
          agentName={agentName(selected)}
          agentAvatar={selectedAgent?.avatar}
          agentBot={selectedAgent ? agentBotConfig(selectedAgent) : undefined}
          onViewModeChange={onViewModeChange}
          onMailboxChange={(next) =>
            setListed((previous) =>
              previous
                ? {
                    ...previous,
                    mailboxes: previous.mailboxes.map((item) =>
                      item.id === next.id ? next : item,
                    ),
                  }
                : previous,
            )
          }
        />
      </View>
    );
  }

  const activeCount = listed?.mailboxes.filter((item) => item.status === "active").length ?? 0;
  const pendingTotal = threads.reduce((sum, item) => sum + item.pendingCount, 0);
  const unreadTotal = threads.reduce((sum, item) => sum + item.unreadCount, 0);
  // 宽栏三列、中栏两列、窄栏单列；容器太窄时退回单列，避免卡片内容被压扁。
  const mailboxColumns =
    gridWidth >= MAILBOX_GRID_3COL ? 3 : gridWidth >= MAILBOX_GRID_2COL ? 2 : 1;
  const mailboxCellWidth =
    mailboxColumns > 1
      ? (gridWidth - MAILBOX_GRID_GAP * (mailboxColumns - 1)) / mailboxColumns
      : undefined;

  return (
    <View style={{ gap: space.md }}>
      <View style={[s.between, { alignItems: "flex-start", gap: 12, flexWrap: "wrap" }]}>
        <View style={[s.row, { gap: 12, alignItems: "flex-start", flex: 1, minWidth: 220 }]}>
          <View
            style={{
              width: 42,
              height: 42,
              borderRadius: radius.large,
              backgroundColor: colors.sky,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Inbox size={20} color={colors.primaryStrong} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text
              style={{
                fontSize: 20,
                lineHeight: 28,
                fontWeight: "600",
                color: colors.heading,
              }}
            >
              {t("agentMail.hubTitle")}
            </Text>
            <Text style={s.small}>
              {listed
                ? t("agentMail.subtitle", { domain: listed.domain })
                : t("agentMail.hubDetail")}
            </Text>
          </View>
        </View>
        <Button
          small
          variant="outline"
          icon={RefreshCw}
          disabled={loading}
          onPress={() => void load()}
        >
          {t("agentMail.refresh")}
        </Button>
      </View>
      <ErrorNotice error={error} />
      {loading && !listed ? (
        <View style={{ paddingVertical: space.xl, alignItems: "center" }}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : listed && !listed.enabled ? (
        <Empty
          icon={Inbox}
          title={t("agentMail.disabledTitle")}
          detail={t("agentMail.disabledDetail")}
        />
      ) : listed ? (
        <>
          {!listed.providerReady ? <AlertBanner text={t("agentMail.providerNotReady")} /> : null}
          {listed.killSwitch ? <AlertBanner text={t("agentMail.killSwitch")} /> : null}
          <View
            style={{
              padding: space.md,
              borderRadius: radius.large,
              borderWidth: 1,
              borderColor: colors.line,
              backgroundColor: colors.paper,
            }}
          >
            <View style={[s.row, { gap: 10, flexWrap: "wrap" }]}>
              <StatTile label={t("agentMail.metricMailboxes")} value={listed.mailboxes.length} />
              <StatTile
                label={t("agentMail.metricActive")}
                value={activeCount}
                accent={activeCount > 0 ? colors.success : undefined}
              />
              <StatTile
                label={t("agentMail.metricUnread")}
                value={unreadTotal}
                accent={unreadTotal > 0 ? colors.primaryStrong : undefined}
              />
              <StatTile
                label={t("agentMail.metricPending")}
                value={pendingTotal}
                accent={pendingTotal > 0 ? colors.alertVolumeText : undefined}
              />
            </View>
          </View>
          {listed.mailboxes.length === 0 ? (
            <Empty
              icon={Inbox}
              title={t("agentMail.hubTitle")}
              detail={t("agentMail.notProvisioned")}
            />
          ) : (
            <View
              style={{ gap: 10 }}
              onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)}
            >
              <View style={[s.between, { gap: 8 }]}>
                <Text
                  style={{
                    fontSize: 14,
                    lineHeight: 22,
                    fontWeight: "600",
                    color: colors.text,
                  }}
                >
                  {t("agentMail.allMailboxes")}
                </Text>
                <Text style={s.small}>
                  {t("agentMail.mailboxCount", {
                    count: listed.mailboxes.length,
                  })}
                </Text>
              </View>
              <View
                style={
                  mailboxColumns > 1
                    ? { flexDirection: "row", flexWrap: "wrap", gap: MAILBOX_GRID_GAP }
                    : { gap: 10 }
                }
              >
                {listed.mailboxes.map((mailbox) => {
                  const mailboxAgent = agentFor(mailbox);
                  const mailboxThreads = threads.filter(
                    (thread) => thread.mailboxId === mailbox.id,
                  );
                  const pending = mailboxThreads.reduce(
                    (sum, thread) => sum + thread.pendingCount,
                    0,
                  );
                  const unread = mailboxThreads.reduce(
                    (sum, thread) => sum + thread.unreadCount,
                    0,
                  );
                  const needsAttention = unread > 0 || pending > 0;
                  return (
                    <Card
                      key={mailbox.id}
                      style={{
                        gap: 12,
                        padding: space.md,
                        borderColor: needsAttention ? colors.accentLine : colors.line,
                        ...(mailboxCellWidth === undefined ? null : { width: mailboxCellWidth }),
                      }}
                    >
                      <View style={[s.row, { gap: 10, alignItems: "flex-start" }]}>
                        <AgentOrb
                          avatar={mailboxAgent?.avatar ?? "orb"}
                          bot={mailboxAgent ? agentBotConfig(mailboxAgent) : undefined}
                          size={38}
                        />
                        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                          <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
                            <Text
                              style={{
                                fontSize: 15,
                                lineHeight: 22,
                                fontWeight: "600",
                                color: colors.text,
                              }}
                            >
                              {agentName(mailbox)}
                            </Text>
                            <StatusBadge
                              tone={mailboxStatusTone(mailbox.status)}
                              label={t(mailboxStatusLabelKey(mailbox.status))}
                            />
                          </View>
                          <Text selectable style={[s.small, { fontSize: 12, lineHeight: 19 }]}>
                            {mailbox.address}
                          </Text>
                        </View>
                      </View>
                      <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
                        {unread > 0 ? (
                          <StatusBadge
                            tone="running"
                            label={t("agentMail.unreadSummary", {
                              count: unread,
                            })}
                            textColor={colors.primaryStrong}
                            style={{ backgroundColor: colors.sky }}
                          />
                        ) : null}
                        {pending > 0 ? (
                          <StatusBadge
                            tone="waiting"
                            label={t("agentMail.pendingCount", {
                              count: pending,
                            })}
                            textColor={colors.alertVolumeText}
                            style={{ backgroundColor: colors.orange }}
                          />
                        ) : null}
                        <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
                          <Text style={s.small}>{t(policyLabelKey(mailbox.inboundPolicy))}</Text>
                          <Text style={[s.small, { color: colors.faint }]}>·</Text>
                          <Text style={s.small}>
                            {mailbox.replyMode === "auto"
                              ? t("agentMail.autoReplySummary", {
                                  count: mailbox.autoReplyAllowlist?.length ?? 0,
                                })
                              : t(replyModeLabelKey(mailbox.replyMode))}
                          </Text>
                        </View>
                      </View>
                      <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
                        <Button
                          small
                          variant="default"
                          icon={ChevronRight}
                          onPress={() => {
                            setSelectedId(mailbox.id);
                            onViewModeChange?.("detail");
                          }}
                        >
                          {t("agentMail.openMailbox")}
                        </Button>
                        <Button
                          small
                          variant="outline"
                          icon={Copy}
                          onPress={() => {
                            void copyText(mailbox.address)
                              .then(() => notify(t("agentMail.addressCopied")))
                              .catch(() => undefined);
                          }}
                        >
                          {t("agentMail.copyAddress")}
                        </Button>
                      </View>
                    </Card>
                  );
                })}
              </View>
            </View>
          )}
        </>
      ) : !loading ? (
        <Button small variant="outline" icon={RefreshCw} onPress={() => void load()}>
          {t("agentMail.refresh")}
        </Button>
      ) : null}
    </View>
  );
}
