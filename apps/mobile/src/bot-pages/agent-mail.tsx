import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import type { LingWuApi } from "../api";
import { Text } from "../app-text";
import { useTranslation } from "../i18n";
import { Mail } from "../icons";
import { Button, colors, Field, s } from "../ui";

export const AGENT_MAIL_CONNECTOR = "agentmail";

type AddressView = {
  id: string;
  handle: string;
  status: "active" | "retired";
  address: string;
  from: string;
};

/**
 * bot 邮箱地址：申领后不可改名，停用后不会再分配给任何人。
 * 服务端没开放 bot 邮箱时接口回 404，这张卡片整体不显示。
 */
export function AgentMailAddressCard({ api, agentId }: { api: LingWuApi; agentId: string }) {
  const { t } = useTranslation();
  const [available, setAvailable] = useState(false);
  const [domain, setDomain] = useState("");
  const [row, setRow] = useState<AddressView | null>(null);
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const result = await api.request<{ domain: string; items: AddressView[] }>(
        "/api/agent-mail/addresses",
      );
      setDomain(result.domain);
      setRow(result.items.find((item) => item.id === agentId) ?? null);
      setAvailable(true);
    } catch {
      setAvailable(false);
    }
  }, [api, agentId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!available) return null;

  async function claim() {
    setBusy(true);
    setError("");
    try {
      const created = await api.request<AddressView>("/api/agent-mail/addresses", {
        agentId,
        handle: handle.trim().toLowerCase(),
      });
      setRow(created);
      setHandle("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function retire() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.request(`/api/agent-mail/addresses/${encodeURIComponent(agentId)}/retire`, {});
      setConfirming(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const active = row?.status === "active" ? row : null;
  return (
    <View
      style={{
        padding: 14,
        borderRadius: 15,
        borderWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.paper,
        gap: 9,
        marginBottom: 8,
      }}
    >
      <View style={[s.row, { gap: 8 }]}>
        <Mail size={16} color={colors.muted} />
        <Text style={[s.text, { fontWeight: "600" }]}>{t("agentSpace.agentMailTitle")}</Text>
      </View>
      {active ? (
        <>
          <Text selectable style={s.text}>
            {active.address}
          </Text>
          {active.from !== active.address && (
            <Text selectable style={s.small}>
              {t("agentSpace.agentMailShownAs", { address: active.from })}
            </Text>
          )}
          <Text style={s.small}>{t("agentSpace.agentMailActiveHint")}</Text>
          <View style={[s.row, { gap: 8 }]}>
            <Button small danger={confirming} busy={busy} onPress={() => void retire()}>
              {confirming
                ? t("agentSpace.agentMailRetireConfirm")
                : t("agentSpace.agentMailRetire")}
            </Button>
            {confirming && (
              <Button small disabled={busy} onPress={() => setConfirming(false)}>
                {t("common.cancel")}
              </Button>
            )}
          </View>
        </>
      ) : (
        <>
          <Text style={s.small}>
            {row
              ? t("agentSpace.agentMailRetiredHint", { address: row.address })
              : t("agentSpace.agentMailClaimHint", { domain })}
          </Text>
          <Field
            label={t("agentSpace.agentMailHandle")}
            value={handle}
            onChangeText={setHandle}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="research"
          />
          <Button
            small
            primary
            busy={busy}
            disabled={handle.trim().length < 2}
            onPress={() => void claim()}
          >
            {t("agentSpace.agentMailClaim")}
          </Button>
        </>
      )}
      {!!error && <Text style={[s.small, { color: colors.danger }]}>{error}</Text>}
    </View>
  );
}
