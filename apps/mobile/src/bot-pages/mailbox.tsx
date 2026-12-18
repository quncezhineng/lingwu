import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { AgentMailboxListResponse } from "../../../../packages/domain/src";
import { AgentMailboxPanel } from "../agent-mail-panel";
import { useAgentSpace } from "../agent-space";
import { Text } from "../app-text";
import { useTranslation } from "../i18n";
import { Inbox, RefreshCw } from "../icons";
import { Button, colors, Empty, ErrorNotice, s, space } from "../ui";
import { useWorkspace } from "../workspace";
import { BotPage, type BotPageProps } from "./shared";

/**
 * 智能体详情页的「邮箱」分区：展示当前智能体专属的 `@agent.lingwu.xyz` 邮箱。
 *
 * 复用 AgentMailboxPanel，与设置里「智能体邮箱」汇总页是同一套管理能力。
 */
export function BotMailboxPage({
  onClose,
  embedded,
  onViewModeChange,
}: BotPageProps & { onViewModeChange?: (mode: "detail" | "list") => void }) {
  const { t } = useTranslation();
  const { current } = useAgentSpace();
  const { api } = useWorkspace();
  const [listed, setListed] = useState<AgentMailboxListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.request<AgentMailboxListResponse>("/api/agent-mail/mailboxes");
      setListed(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load, current.id]);

  const mailbox = listed?.mailboxes.find((item) => item.agentId === current.id) ?? null;

  return (
    <BotPage
      title={t("agentMail.title")}
      subtitle={current.name}
      onClose={onClose}
      embedded={embedded}
    >
      <View style={{ gap: space.md }}>
        {loading && !listed ? <ActivityIndicator color={colors.primary} /> : null}
        <ErrorNotice error={error} />
        {listed && !listed.enabled ? (
          <Empty
            icon={Inbox}
            title={t("agentMail.disabledTitle")}
            detail={t("agentMail.disabledDetail")}
          />
        ) : listed && mailbox ? (
          <>
            {!embedded ? (
              <Text style={s.small}>{t("agentMail.subtitle", { domain: listed.domain })}</Text>
            ) : null}
            <AgentMailboxPanel
              mailbox={mailbox}
              providerReady={listed.providerReady}
              killSwitch={listed.killSwitch}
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
          </>
        ) : listed && !mailbox ? (
          <Empty icon={Inbox} title={t("agentMail.title")} detail={t("agentMail.notProvisioned")}>
            <Button small icon={RefreshCw} onPress={() => void load()}>
              {t("agentMail.refresh")}
            </Button>
          </Empty>
        ) : !loading && !listed ? (
          <Button small icon={RefreshCw} onPress={() => void load()}>
            {t("agentMail.refresh")}
          </Button>
        ) : null}
      </View>
    </BotPage>
  );
}
