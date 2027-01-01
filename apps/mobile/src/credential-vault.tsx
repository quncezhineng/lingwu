import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { Check, Plus, ShieldCheck, Trash2, X } from "./icons";
import { Button, Card, colors, Empty, Field, IconButton, Sheet, s, space } from "./ui";
import { useWorkspace } from "./workspace";

/** 凭据元数据（后端 /api/credential-vault 返回，不含任何明文/密文）。 */
interface CredentialInfo {
  id: string;
  name: string;
  label: string;
  /** 登录用户名或邮箱（可选）；可见元数据，用来区分同站点的多个账号。 */
  username?: string;
  createdAt: string;
  hasSecret: boolean;
}

/**
 * 凭据保险库：设置页「工作区」区块的入口。
 *
 * 安全边界：这里只做「托管 / 查看元数据 / 撤销」，绝不回显明文；明文只在 Agent
 * 每次使用、经用户单独批准后由服务端解密注入（见 `use_credential` 审批工具）。
 */
export function CredentialsSheet() {
  const { t } = useTranslation();
  const { close, api, notify } = useWorkspace();
  const [items, setItems] = useState<CredentialInfo[]>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [removing, setRemoving] = useState<CredentialInfo>();
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setItems(await api.request<CredentialInfo[]>("/api/credential-vault"));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    void api
      .request<CredentialInfo[]>("/api/credential-vault")
      .then((value) => {
        if (active) setItems(value);
      })
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError.message : String(loadError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api]);

  async function revoke(item: CredentialInfo) {
    setBusy(true);
    setError("");
    try {
      await api.request(`/api/credential-vault/${item.id}`, undefined, "DELETE");
      setItems((prev) => prev?.filter((it) => it.id !== item.id));
      notify(t("details.credentialVaultRevoked"));
      setRemoving(undefined);
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : String(revokeError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={t("details.credentialVaultTitle")}
      subtitle={t("details.credentialVaultDetail")}
      onClose={close}
      narrow
    >
      {loading ? (
        <ActivityIndicator color={colors.primary} />
      ) : formOpen ? (
        <CredentialForm
          onSaved={() => {
            setFormOpen(false);
            void load();
          }}
          onCancel={() => setFormOpen(false)}
        />
      ) : removing ? (
        <View style={{ gap: space.md }}>
          <Text style={s.text}>
            {t("details.credentialVaultConfirmRevoke", { name: removing.name })}
          </Text>
          {!!error && (
            <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>
              {error}
            </Text>
          )}
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <Button danger icon={Check} busy={busy} onPress={() => void revoke(removing)}>
              {t("details.credentialVaultConfirmRevokeButton")}
            </Button>
            <Button icon={X} disabled={busy} onPress={() => setRemoving(undefined)}>
              {t("common.cancel")}
            </Button>
          </View>
        </View>
      ) : (
        <View style={{ gap: space.md }}>
          <View style={{ flexDirection: "row" }}>
            <Button icon={Plus} small onPress={() => setFormOpen(true)}>
              {t("details.credentialVaultAdd")}
            </Button>
          </View>
          {!!error && (
            <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>
              {error}
            </Text>
          )}
          {items && items.length === 0 ? (
            <Empty
              icon={ShieldCheck}
              title={t("details.credentialVaultTitle")}
              detail={t("details.credentialVaultEmpty")}
            />
          ) : (
            items?.map((item) => (
              <Card
                key={item.id}
                style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[s.text, { fontWeight: "500" }]}>{item.name}</Text>
                  <Text style={[s.small, { color: colors.muted }]}>{item.label}</Text>
                  {!!item.username && (
                    <Text style={[s.small, { color: colors.muted }]}>{item.username}</Text>
                  )}
                </View>
                <IconButton
                  icon={Trash2}
                  label={t("details.credentialVaultConfirmRevokeButton")}
                  onPress={() => setRemoving(item)}
                />
              </Card>
            ))
          )}
          <Text style={[s.small, { color: colors.muted }]}>
            {t("details.credentialVaultSecretNote")}
          </Text>
        </View>
      )}
    </Sheet>
  );
}

function CredentialForm({ onSaved, onCancel }: { onSaved: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const { api, notify } = useWorkspace();
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [username, setUsername] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = name.trim().length > 0 && label.trim().length > 0 && secret.length > 0;

  async function submit() {
    setBusy(true);
    setError("");
    try {
      await api.request(
        "/api/credential-vault",
        {
          name: name.trim(),
          label: label.trim(),
          // 用户名可选：空串不发这个字段，避免后端存下无意义的空值。
          ...(username.trim() ? { username: username.trim() } : {}),
          secret,
        },
        "POST",
      );
      notify(t("details.credentialVaultStored"));
      onSaved();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : String(submitError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: space.md }}>
      <Field
        label={t("details.credentialVaultName")}
        value={name}
        onChangeText={setName}
        editable={!busy}
        placeholder={t("details.credentialVaultNamePlaceholder")}
        maxLength={80}
      />
      <Field
        label={t("details.credentialVaultLabel")}
        value={label}
        onChangeText={setLabel}
        editable={!busy}
        placeholder={t("details.credentialVaultLabelPlaceholder")}
        maxLength={200}
      />
      <Field
        label={t("details.credentialVaultUsername")}
        value={username}
        onChangeText={setUsername}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={t("details.credentialVaultUsernamePlaceholder")}
        maxLength={200}
      />
      <Field
        label={t("details.credentialVaultSecret")}
        value={secret}
        onChangeText={setSecret}
        editable={!busy}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="none"
        placeholder={t("details.credentialVaultSecretPlaceholder")}
      />
      <Text style={[s.small, { color: colors.muted }]}>
        {t("details.credentialVaultSecretNote")}
      </Text>
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>
          {error}
        </Text>
      )}
      <View style={{ flexDirection: "row", gap: space.sm }}>
        <Button
          primary
          icon={Check}
          busy={busy}
          disabled={!ready || busy}
          onPress={() => void submit()}
        >
          {t("details.credentialVaultSave")}
        </Button>
        <Button icon={X} disabled={busy} onPress={onCancel}>
          {t("common.cancel")}
        </Button>
      </View>
    </View>
  );
}
