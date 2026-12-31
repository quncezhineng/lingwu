import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Text } from "./app-text";
import { type TranslationFn, useTranslation } from "./i18n";
import { Check, Plus, ShieldAlert, Trash2, X } from "./icons";
import { Button, Card, CheckRow, colors, Field, IconButton, LinkRow, Sheet, s, space } from "./ui";
import { useWorkspace } from "./workspace";

/** 可审批的动作类型（与后端 APPROVAL_KINDS 对齐）。 */
const KINDS = [
  { value: "email.send", labelKey: "app.titleMail" },
  { value: "calendar.create", labelKey: "app.titleCalendar" },
  { value: "calendar.update", labelKey: "details.permissionsKindCalendarUpdate" },
  { value: "calendar.delete", labelKey: "details.permissionsKindCalendarDelete" },
  { value: "credential.use", labelKey: "details.credentialVaultTitle" },
] as const;

type Kind = (typeof KINDS)[number]["value"];

/** 单条规则（与后端 approvalRuleSchema 对齐）。 */
interface Rule {
  id: string;
  kind: Kind;
  field?: string;
  match?: string;
}

/** 审批设置（与后端 approvalSettingsSchema 对齐）。 */
interface ApprovalSettings {
  mode: "auto" | "run-all";
  alwaysAsk: Rule[];
  autoAllow: Rule[];
}

/**
 * 智能体权限：设置页「权限」区块的入口。
 *
 * 对齐 Grok Bot 的「权限」页：一个全局审批模式（自动审查 / 全部运行），
 * 加上「始终询问」与「无需询问即允许」两条规则清单。改动即时保存。
 */
export function PermissionsSheet() {
  const { t } = useTranslation();
  const { close, api, notify, open } = useWorkspace();
  const [settings, setSettings] = useState<ApprovalSettings>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState<{ list: "alwaysAsk" | "autoAllow"; rule?: Rule }>();

  useEffect(() => {
    let active = true;
    void api
      .request<ApprovalSettings>("/api/approval-settings")
      .then((value) => {
        if (active) setSettings(value);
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

  async function save(next: ApprovalSettings) {
    setError("");
    try {
      await api.request("/api/approval-settings", next, "PUT");
      setSettings(next);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  }

  function setMode(mode: "auto" | "run-all") {
    if (!settings) return;
    void save({ ...settings, mode });
  }

  function upsertRule(list: "alwaysAsk" | "autoAllow", rule: Rule) {
    if (!settings) return;
    const others = settings[list].filter((item) => item.id !== rule.id);
    void save({ ...settings, [list]: [...others, rule] });
  }

  function removeRule(list: "alwaysAsk" | "autoAllow", id: string) {
    if (!settings) return;
    void save({ ...settings, [list]: settings[list].filter((item) => item.id !== id) });
  }

  if (loading) {
    return (
      <Sheet title={t("details.settingsPermissionsTitle")} onClose={close} narrow>
        <ActivityIndicator color={colors.primary} />
      </Sheet>
    );
  }
  if (!settings) return null;

  return (
    <Sheet
      title={t("details.settingsPermissionsTitle")}
      subtitle={t("details.settingsPermissionsDetail")}
      onClose={close}
      narrow
    >
      {form ? (
        <RuleForm
          initial={form.rule}
          onSaved={(rule) => {
            upsertRule(form.list, rule);
            setForm(undefined);
            notify(t("details.permissionsRuleSaved"));
          }}
          onCancel={() => setForm(undefined)}
        />
      ) : (
        <View style={{ gap: space.md }}>
          {!!error && (
            <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>
              {error}
            </Text>
          )}
          <View style={{ gap: space.tight }}>
            <Text style={s.label}>{t("details.permissionsModeAutoDetail")}</Text>
            <Card style={{ paddingVertical: 4 }}>
              <CheckRow
                label={t("details.permissionsModeAuto")}
                checked={settings.mode === "auto"}
                onPress={() => setMode("auto")}
              />
              <CheckRow
                label={t("details.permissionsModeRunAll")}
                checked={settings.mode === "run-all"}
                onPress={() => setMode("run-all")}
              />
            </Card>
          </View>

          <RuleSection
            heading={t("details.permissionsAlwaysAskHeading")}
            subtitle={t("details.permissionsAlwaysAskSubtitle")}
            rules={settings.alwaysAsk}
            onAdd={() => setForm({ list: "alwaysAsk" })}
            onRemove={(id) => removeRule("alwaysAsk", id)}
          />
          <RuleSection
            heading={t("details.permissionsAutoAllowHeading")}
            subtitle={t("details.permissionsAutoAllowSubtitle")}
            rules={settings.autoAllow}
            onAdd={() => setForm({ list: "autoAllow" })}
            onRemove={(id) => removeRule("autoAllow", id)}
          />
          <Text style={[s.small, { color: colors.muted }]}>
            {t("details.permissionsAlwaysAskNote")}
          </Text>
          <Card style={{ paddingVertical: 4 }}>
            <LinkRow
              icon={ShieldAlert}
              title={t("details.permissionsAppsTitle")}
              detail={t("details.permissionsAppsDetail")}
              onPress={() => open({ type: "app-permissions" })}
            />
          </Card>
        </View>
      )}
    </Sheet>
  );
}

function RuleSection({
  heading,
  subtitle,
  rules,
  onAdd,
  onRemove,
}: {
  heading: string;
  subtitle: string;
  rules: Rule[];
  onAdd: () => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={{ gap: space.tight }}>
      <View style={[s.row, { justifyContent: "space-between" }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[s.text, { fontWeight: "600" }]}>{heading}</Text>
          <Text style={[s.small, { color: colors.muted }]}>{subtitle}</Text>
        </View>
        <Button icon={Plus} small onPress={onAdd}>
          {t("details.permissionsAddRule")}
        </Button>
      </View>
      {rules.length === 0 ? (
        <Text style={[s.small, { color: colors.muted }]}>{t("details.permissionsNoRules")}</Text>
      ) : (
        rules.map((rule) => (
          <Card key={rule.id} style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[s.text, { fontWeight: "500" }]}>{ruleLabel(rule, t)}</Text>
            </View>
            <IconButton
              icon={Trash2}
              label={t("details.permissionsAddRule")}
              onPress={() => onRemove(rule.id)}
            />
          </Card>
        ))
      )}
    </View>
  );
}

function ruleLabel(rule: Rule, t: TranslationFn): string {
  const kind = KINDS.find((item) => item.value === rule.kind);
  const base = kind ? t(kind.labelKey) : rule.kind;
  if (rule.field && rule.match) return `${base} · ${rule.field} 包含 “${rule.match}”`;
  return base;
}

function RuleForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial?: Rule;
  onSaved: (rule: Rule) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Kind>(initial?.kind ?? "email.send");
  const [field, setField] = useState(initial?.field ?? "");
  const [match, setMatch] = useState(initial?.match ?? "");
  const [error, setError] = useState("");
  const valid = (field.trim() && match.trim()) || (!field.trim() && !match.trim());

  function submit() {
    if (!valid) {
      setError(t("details.permissionsSavedFailed"));
      return;
    }
    onSaved({
      id: initial?.id ?? `${kind}-${Date.now()}`,
      kind,
      field: field.trim() || undefined,
      match: match.trim() || undefined,
    });
  }

  return (
    <View style={{ gap: space.md }}>
      <Text style={s.label}>{t("details.permissionsRuleKind")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.tight }}>
        {KINDS.map((item) => (
          <Button
            key={item.value}
            small
            primary={kind === item.value}
            onPress={() => setKind(item.value)}
          >
            {t(item.labelKey)}
          </Button>
        ))}
      </View>
      <Field
        label={t("details.permissionsRuleField")}
        value={field}
        onChangeText={setField}
        placeholder={t("details.permissionsRuleFieldPlaceholder")}
        maxLength={80}
      />
      <Field
        label={t("details.permissionsRuleMatch")}
        value={match}
        onChangeText={setMatch}
        placeholder={t("details.permissionsRuleMatchPlaceholder")}
        maxLength={200}
      />
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>
          {error}
        </Text>
      )}
      <View style={{ flexDirection: "row", gap: space.sm }}>
        <Button primary icon={Check} onPress={submit}>
          {t("details.permissionsRuleSave")}
        </Button>
        <Button icon={X} onPress={onCancel}>
          {t("common.cancel")}
        </Button>
      </View>
    </View>
  );
}

/** 应用权限子页里的一条 app。 */
interface AppPermissionItem {
  slug: string;
  name: string;
  toolCount: number;
  enabled: boolean;
}

/**
 * 应用权限子页：列出所有已连接的 app，逐个开关是否允许 Agent 调用其工具。
 *
 * 只展示「已连接」的 app（未连接的 app 本就没有工具可调，无需在此授权）。
 * 改动即时 PUT 保存；`disabled` 是显式停用清单，缺省即授权（向后兼容）。
 */
export function AppPermissionsSheet() {
  const { t } = useTranslation();
  const { close, api } = useWorkspace();
  const [items, setItems] = useState<AppPermissionItem[]>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api
      .request<{ items: AppPermissionItem[]; disabled: string[] }>("/api/app-permissions")
      .then((value) => {
        if (active) setItems(value.items);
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

  async function toggle(item: AppPermissionItem, enabled: boolean) {
    if (!items) return;
    const disabled = items.filter((it) => !it.enabled).map((it) => it.slug);
    const nextDisabled = enabled
      ? disabled.filter((slug) => slug !== item.slug)
      : [...new Set([...disabled, item.slug])];
    setError("");
    try {
      await api.request("/api/app-permissions", { disabled: nextDisabled }, "PUT");
      setItems((prev) => prev?.map((it) => (it.slug === item.slug ? { ...it, enabled } : it)));
    } catch (toggleError) {
      setError(toggleError instanceof Error ? toggleError.message : String(toggleError));
    }
  }

  if (loading) {
    return (
      <Sheet title={t("details.permissionsAppsTitle")} onClose={close} narrow>
        <ActivityIndicator color={colors.primary} />
      </Sheet>
    );
  }

  return (
    <Sheet
      title={t("details.permissionsAppsTitle")}
      subtitle={t("details.permissionsAppsDetail")}
      onClose={close}
      narrow
    >
      <View style={{ gap: space.md }}>
        {!!error && (
          <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>
            {error}
          </Text>
        )}
        {items && items.length === 0 ? (
          <View style={{ gap: space.sm, paddingVertical: space.xl }}>
            <ShieldAlert size={22} color={colors.muted} />
            <Text style={[s.small, { color: colors.muted }]}>
              {t("details.permissionsAppsEmpty")}
            </Text>
          </View>
        ) : (
          items?.map((item) => (
            <Card
              key={item.slug}
              style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[s.text, { fontWeight: "500" }]}>{item.name}</Text>
                <Text style={[s.small, { color: colors.muted }]}>
                  {t("details.permissionsAppsToolCount", { count: String(item.toolCount) })}
                </Text>
              </View>
              <CheckRow
                label={
                  item.enabled ? t("details.permissionsAppsOn") : t("details.permissionsAppsOff")
                }
                checked={item.enabled}
                onPress={() => void toggle(item, !item.enabled)}
              />
            </Card>
          ))
        )}
        <Text style={[s.small, { color: colors.muted }]}>{t("details.permissionsAppsNote")}</Text>
      </View>
    </Sheet>
  );
}
