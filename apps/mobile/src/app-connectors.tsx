import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import type { LingWuApi } from "./api";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { Button, colors, Field, Sheet, s } from "./ui";

export type AppConnectorView = {
  slug: string;
  name: string;
  summary: string;
  category: "research-data" | "search" | "office" | "documents" | "files" | "development";
  featured: boolean;
  auth: "token" | "api_key" | "url" | "authcode" | "platform" | "oauth";
  hint: string;
  docsUrl?: string;
  connected: boolean;
  toolCount: number;
  /** 已连接的 token / api_key 型连接，服务端回传的脱敏 Key（只留前后几位）。 */
  maskedKey?: string;
  missing: string[];
};

type CatalogResponse = { items: AppConnectorView[]; connectedCount: number };

export function useAppConnectors(api: LingWuApi) {
  const [items, setItems] = useState<AppConnectorView[]>([]);
  const [connectedCount, setConnectedCount] = useState(0);
  const refresh = useCallback(async () => {
    const payload = await api.request<CatalogResponse>("/api/app-connectors");
    setItems(payload.items);
    setConnectedCount(payload.connectedCount);
  }, [api]);
  useEffect(() => {
    void refresh().catch(() => {});
  }, [refresh]);
  return { items, connectedCount, refresh };
}

export function AppConnectorSheet({
  item,
  api,
  onClose,
  onChanged,
}: {
  item: AppConnectorView;
  api: LingWuApi;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const blocked =
    item.auth === "oauth" ||
    (item.auth === "platform" && item.missing.length > 0 && !item.connected);
  const isKeyAuth = item.auth === "token" || item.auth === "api_key";
  /**
   * 已连接且服务端回传了脱敏 Key 时，把它当成输入框的占位提示：既能看到前后几位，
   * 又能直接输入新的 Key 覆盖。未输入新值时 token 仍为空，不会把脱敏串当凭据回传。
   */
  const maskedKey = item.connected ? item.maskedKey : undefined;
  /** 已连接时，只有用户真的在框里敲了新 Key，才允许「更新连接」。 */
  const canUpdate = item.connected && token.trim().length > 0;
  const canConnect = !item.connected && !blocked;
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await api.request(`/api/app-connectors/${item.slug}/connect`, {
        ...(token ? { token } : {}),
        ...(email ? { email } : {}),
        ...(code ? { code } : {}),
        ...(url ? { url } : {}),
      });
      setToken("");
      setCode("");
      setUrl("");
      onChanged();
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.request(`/api/app-connectors/${item.slug}/disconnect`, {});
      onChanged();
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={item.name} subtitle={item.summary} onClose={onClose}>
      <View style={{ gap: 14 }}>
        <Text style={[s.muted, { lineHeight: 20 }]}>{item.hint}</Text>
        {item.missing.map((line) => (
          <Text key={line} style={{ color: colors.muted, fontSize: 13, lineHeight: 20 }}>
            {line}
          </Text>
        ))}
        {isKeyAuth ? (
          <>
            <Field
              label={item.auth === "token" ? "MCP key" : "API key"}
              value={token}
              onChangeText={setToken}
              placeholder={maskedKey}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            {maskedKey ? (
              <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: -6 }}>
                {t("agent.hubConnectorKeyHint")}
              </Text>
            ) : null}
          </>
        ) : null}
        {item.auth === "authcode" ? (
          <>
            <Field
              label={t("agent.hubConnectorEmail")}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
            />
            <Field
              label={t("agent.hubConnectorCode")}
              value={code}
              onChangeText={setCode}
              secureTextEntry
              autoCapitalize="none"
            />
          </>
        ) : null}
        {item.auth === "url" ? (
          <Field
            label={t("agent.hubConnectorUrl")}
            value={url}
            onChangeText={setUrl}
            autoCapitalize="none"
            autoCorrect={false}
          />
        ) : null}
        {!!message && (
          <Text style={{ color: colors.danger, fontSize: 13, lineHeight: 20 }}>{message}</Text>
        )}
        <View style={{ flexDirection: "row", gap: 10 }}>
          {item.connected ? (
            <Button
              variant="outline"
              style={{ flex: 1 }}
              disabled={busy}
              onPress={() => void disconnect()}
            >
              {t("agent.hubConnectorDisconnect")}
            </Button>
          ) : null}
          {canUpdate || canConnect ? (
            <Button style={{ flex: 1 }} disabled={busy} onPress={() => void submit()}>
              {item.connected ? t("agent.hubConnectorUpdate") : t("agent.hubConnectorConnect")}
            </Button>
          ) : null}
        </View>
      </View>
    </Sheet>
  );
}
