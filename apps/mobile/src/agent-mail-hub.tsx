import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type {
  AgentMailbox,
  AgentMailboxListResponse,
  AgentMailThreadView,
} from "../../../packages/domain/src";
import { AgentMailboxPanel } from "./agent-mail-panel";
import { useAgentSpace } from "./agent-space";
import { Text } from "./app-text";
import { type TranslationKey, useTranslation } from "./i18n";
import { ChevronLeft, ChevronRight, Copy, Inbox, RefreshCw } from "./icons";
import { copyText } from "./message-share";
import { StatusBadge } from "./status-badge";
import { Button, Card, Chip, colors, Empty, ErrorNotice, s, space, typography } from "./ui";
import { useWorkspace } from "./workspace";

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
  const agentName = (mailbox: AgentMailbox) =>
    agents.find((agent) => agent.id === mailbox.agentId)?.name ?? mailbox.displayName;

  if (selected) {
    return (
      <View style={{ gap: space.md }}>
        <Button
          small
          variant="ghost"
          icon={ChevronLeft}
          onPress={() => {
            setSelectedId(null);
            onViewModeChange?.("list");
            void load();
          }}
        >
          {t("agentMail.backToHub")}
        </Button>
        <View style={{ gap: 3 }}>
          <Text style={[typography.heading, { fontSize: 19 }]}>{agentName(selected)}</Text>
          <Text style={s.small}>{selected.address}</Text>
        </View>
        <AgentMailboxPanel
          key={selected.id}
          mailbox={selected}
          providerReady={listed?.providerReady}
          killSwitch={listed?.killSwitch}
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

  return (
    <View style={{ gap: space.md }}>
      <View style={[s.between, { alignItems: "flex-start", gap: 12 }]}>
        <View style={{ gap: 4, flex: 1 }}>
          <Text style={[typography.heading, { fontSize: 19 }]}>{t("agentMail.hubTitle")}</Text>
          <Text style={s.muted}>
            {listed ? t("agentMail.subtitle", { domain: listed.domain }) : t("agentMail.hubDetail")}
          </Text>
        </View>
        <Button
          small
          variant="ghost"
          icon={RefreshCw}
          disabled={loading}
          onPress={() => void load()}
        >
          {t("agentMail.refresh")}
        </Button>
      </View>
      <ErrorNotice error={error} />
      {loading && !listed ? (
        <ActivityIndicator color={colors.primary} />
      ) : listed && !listed.enabled ? (
        <Empty
          icon={Inbox}
          title={t("agentMail.disabledTitle")}
          detail={t("agentMail.disabledDetail")}
        />
      ) : listed ? (
        <>
          {!listed.providerReady ? (
            <View style={[s.error, { marginVertical: 0 }]}>
              <Text style={[s.text, { flex: 1, color: colors.danger, fontSize: 13 }]}>
                {t("agentMail.providerNotReady")}
              </Text>
            </View>
          ) : null}
          {listed.killSwitch ? (
            <View style={[s.error, { marginVertical: 0 }]}>
              <Text style={[s.text, { flex: 1, color: colors.danger, fontSize: 13 }]}>
                {t("agentMail.killSwitch")}
              </Text>
            </View>
          ) : null}
          <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
            <Chip variant="secondary">
              {t("agentMail.mailboxCount", { count: listed.mailboxes.length })}
            </Chip>
            <Chip variant="secondary">{t("agentMail.activeCount", { count: activeCount })}</Chip>
            {unreadTotal > 0 ? (
              <Chip tint={colors.sky}>{t("agentMail.unreadSummary", { count: unreadTotal })}</Chip>
            ) : null}
            {pendingTotal > 0 ? (
              <Chip tint={colors.orange}>
                {t("agentMail.pendingSummary", { count: pendingTotal })}
              </Chip>
            ) : null}
          </View>
          {listed.mailboxes.length === 0 ? (
            <Empty
              icon={Inbox}
              title={t("agentMail.hubTitle")}
              detail={t("agentMail.notProvisioned")}
            />
          ) : (
            <View style={{ gap: 10 }}>
              {listed.mailboxes.map((mailbox) => {
                const mailboxThreads = threads.filter((thread) => thread.mailboxId === mailbox.id);
                const pending = mailboxThreads.reduce(
                  (sum, thread) => sum + thread.pendingCount,
                  0,
                );
                const unread = mailboxThreads.reduce((sum, thread) => sum + thread.unreadCount, 0);
                return (
                  <Card key={mailbox.id} style={{ gap: 10 }}>
                    <View style={[s.between, { alignItems: "flex-start", gap: 8 }]}>
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={[s.text, { fontWeight: "600" }]}>{agentName(mailbox)}</Text>
                        <Text selectable style={s.small}>
                          {mailbox.address}
                        </Text>
                      </View>
                      <StatusBadge
                        tone={
                          mailbox.status === "active"
                            ? "done"
                            : mailbox.status === "paused"
                              ? "paused"
                              : "failed"
                        }
                        label={t(mailboxStatusLabelKey(mailbox.status))}
                      />
                    </View>
                    <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
                      <Chip variant="outline">{t(policyLabelKey(mailbox.inboundPolicy))}</Chip>
                      <Chip variant="outline">{t(replyModeLabelKey(mailbox.replyMode))}</Chip>
                      {unread > 0 ? (
                        <Chip tint={colors.sky}>
                          {t("agentMail.unreadSummary", { count: unread })}
                        </Chip>
                      ) : null}
                      {pending > 0 ? (
                        <Chip tint={colors.orange}>
                          {t("agentMail.pendingSummary", { count: pending })}
                        </Chip>
                      ) : (
                        <Text style={s.small}>{t("agentMail.pendingSummary", { count: 0 })}</Text>
                      )}
                    </View>
                    <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
                      <Button
                        small
                        icon={Copy}
                        onPress={() => {
                          void copyText(mailbox.address)
                            .then(() => notify(t("agentMail.addressCopied")))
                            .catch(() => undefined);
                        }}
                      >
                        {t("agentMail.copyAddress")}
                      </Button>
                      <Button
                        small
                        variant="outline"
                        icon={ChevronRight}
                        onPress={() => {
                          setSelectedId(mailbox.id);
                          onViewModeChange?.("detail");
                        }}
                      >
                        {t("agentMail.openMailbox")}
                      </Button>
                    </View>
                  </Card>
                );
              })}
            </View>
          )}
        </>
      ) : !loading ? (
        <Button small icon={RefreshCw} onPress={() => void load()}>
          {t("agentMail.refresh")}
        </Button>
      ) : null}
    </View>
  );
}
