/**
 * 「通知连接」设置面板：把站内通知同时外发到用户自己绑定的 IM 目标。
 *
 * 与「连接」页的只读工具型连接、多 Agent 群聊的「频道」都不同：这里是账号级出站通知，
 * 一个平台一条连接，密钥只在服务端加密保存，列表只回「有没有配置」，不回 webhook 全文。
 *
 * 交互：一页列出已支持的平台卡片，每张卡片按平台自己的字段表渲染输入框，
 * 可保存凭据、发测试消息、开关「接收消息通知」、设为默认、断开。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import type { LingWuApi } from "./api";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { CircleAlert } from "./icons";
import { Toggle } from "./toggle";
import { Button, Card, Chip, colors, ErrorNotice, Field, Sheet, s, space } from "./ui";
import { useWorkspace } from "./workspace";

/** 卡片宽度达到该值以上时改用双列网格，窄屏（手机）保持单列。 */
const GRID_MIN_WIDTH = 560;
/** 双列网格的卡片间距。 */
const GRID_GAP = 12;

/** 单个平台的通知连接（服务端脱敏视图：没有 webhook 全文，只有「是否已配置」）。 */
export type NotifyConnectionView = {
  platform: string;
  name: string;
  enabled: boolean;
  isDefault: boolean;
  configured: boolean;
  targetName?: string;
  hasSecret: boolean;
  /** 哪些字段填过（只回布尔，不回值），用于判断「留空 = 保留原值」。 */
  filled?: Record<string, boolean>;
  lastTestAt?: string;
  lastError?: string;
  updatedAt?: string;
};

/** 单个凭据字段（由服务端平台字段表给出）。 */
export type NotifyFieldView = {
  key: string;
  label: string;
  /** 密文字段：界面用密码框、不回显。 */
  secret: boolean;
  optional?: boolean;
};

/** 平台目录项：名称、一句话说明与字段表由服务端给出，前端只负责渲染。 */
export type NotifyPlatformView = {
  platform: string;
  name: string;
  summary: string;
  fields: NotifyFieldView[];
};

type ConnectionsResponse = { items: NotifyConnectionView[]; platforms: NotifyPlatformView[] };

/** 未在列表里出现的平台，构造一条「未配置」占位视图。 */
function emptyView(meta: NotifyPlatformView): NotifyConnectionView {
  return {
    platform: meta.platform,
    name: meta.name,
    enabled: false,
    isDefault: false,
    configured: false,
    hasSecret: false,
  };
}

function useNotifyConnections(api: LingWuApi) {
  const [items, setItems] = useState<NotifyConnectionView[]>([]);
  const [platforms, setPlatforms] = useState<NotifyPlatformView[]>([]);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      const payload = await api.request<ConnectionsResponse>("/api/notify-connections");
      setItems(payload.items);
      setPlatforms(payload.platforms);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [api]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { items, platforms, error, refresh };
}

export function NotifyConnectionsSheet() {
  const { t } = useTranslation();
  const { api, close } = useWorkspace();
  const { items, platforms, error, refresh } = useNotifyConnections(api);
  const byPlatform = useMemo(() => new Map(items.map((item) => [item.platform, item])), [items]);
  const enabledCount = items.filter((item) => item.enabled).length;
  const hasDefault = items.some((item) => item.isDefault);
  // 用内容区真实宽度决定单双列：桌面端浮层够宽走双列，手机窄屏仍是单列。
  const [contentWidth, setContentWidth] = useState(0);
  const grid = contentWidth >= GRID_MIN_WIDTH;
  const cellWidth = grid ? (contentWidth - GRID_GAP) / 2 : undefined;
  return (
    <Sheet title={t("notify.sheetTitle")} subtitle={t("notify.sheetSubtitle")} onClose={close}>
      <View
        style={{ gap: 16 }}
        onLayout={(event) => setContentWidth(event.nativeEvent.layout.width)}
      >
        <ErrorNotice error={error} />
        {enabledCount > 1 && !hasDefault && (
          <View style={[s.row, { gap: 8, alignItems: "flex-start" }]}>
            <CircleAlert size={15} color={colors.muted} />
            <Text style={[s.small, { flex: 1 }]}>{t("notify.defaultHint")}</Text>
          </View>
        )}
        <View
          style={
            grid
              ? { flexDirection: "row", flexWrap: "wrap", gap: GRID_GAP, alignItems: "flex-start" }
              : { gap: 16 }
          }
        >
          {platforms.map((meta) => (
            <PlatformCard
              key={meta.platform}
              meta={meta}
              view={byPlatform.get(meta.platform) ?? emptyView(meta)}
              api={api}
              onChanged={refresh}
              width={cellWidth}
            />
          ))}
        </View>
        <Text style={s.small}>{t("notify.unsupported")}</Text>
      </View>
    </Sheet>
  );
}

/** 单张平台卡片：保存凭据、发测试、开关启用、设默认、断开。 */
function PlatformCard({
  meta,
  view,
  api,
  onChanged,
  width,
}: {
  meta: NotifyPlatformView;
  view: NotifyConnectionView;
  api: LingWuApi;
  onChanged: () => Promise<void>;
  /** 双列网格下的固定列宽；单列时为 undefined（由父容器撑满）。 */
  width?: number;
}) {
  const { t } = useTranslation();
  // 字段 key → 本次输入的值。空串表示不改动该字段（保留服务端已存值）。
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const path = `/api/notify-connections/${meta.platform}`;

  /** 统一包一层：置忙、清提示、执行、刷新列表、收错误；进行中的操作直接忽略重复触发。 */
  const run = async (kind: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setError("");
    setNotice("");
    try {
      await action();
      await onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy("");
    }
  };

  // 每个必填字段要么本次填了，要么此前已保存过；否则不允许保存。
  const canSave = meta.fields.every(
    (field) =>
      field.optional ||
      (values[field.key]?.trim().length ?? 0) > 0 ||
      view.filled?.[field.key] === true,
  );
  const canEnable = view.configured;

  const status = !view.configured
    ? t("notify.statusNotConfigured")
    : view.enabled
      ? t("notify.statusEnabled")
      : t("notify.statusConfiguredOff");

  const save = () =>
    run("save", async () => {
      // 只提交本次真正填了的字段；留空表示保留服务端已存值。
      const credentials: Record<string, string> = {};
      for (const field of meta.fields) {
        const raw = values[field.key]?.trim() ?? "";
        if (raw) credentials[field.key] = raw;
      }
      await api.request(path, { credentials }, "PUT");
      setValues({});
    });

  const test = () =>
    run("test", async () => {
      const result = await api.request<{ ok: boolean; error?: string }>(`${path}/test`, {});
      if (!result.ok) throw new Error(result.error ?? "");
      setNotice(t("notify.testSent"));
    });

  const setEnabled = (enabled: boolean) =>
    run("toggle", async () => {
      await api.request(path, { enabled }, "PATCH");
    });

  const toggleDefault = () =>
    run("default", async () => {
      await api.request(path, { isDefault: !view.isDefault }, "PATCH");
    });

  const disconnect = () =>
    run("disconnect", async () => {
      await api.request(`${path}/disconnect`, {});
      setValues({});
    });

  return (
    <Card
      style={{
        // 双列网格下收紧内距与组间距，单列（手机）保持原样。
        gap: width === undefined ? 12 : 10,
        width,
        ...(width === undefined ? null : { padding: space.md }),
      }}
    >
      <View style={[s.between, { gap: 10, alignItems: "flex-start" }]}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={s.heading}>{meta.name}</Text>
          <Text style={[s.small, s.muted]}>{status}</Text>
        </View>
        {view.isDefault && <Chip variant="secondary">{t("notify.defaultChip")}</Chip>}
      </View>
      <Text style={s.small}>{meta.summary}</Text>
      {meta.fields.map((field) => (
        <Field
          key={field.key}
          label={field.label}
          value={values[field.key] ?? ""}
          onChangeText={(next) => setValues((current) => ({ ...current, [field.key]: next }))}
          secureTextEntry={field.secret}
          autoCapitalize="none"
          autoCorrect={false}
        />
      ))}
      {view.hasSecret && <Text style={s.small}>{t("notify.secretKept")}</Text>}
      {!!view.lastError && (
        <Text style={[s.small, { color: colors.danger }]}>
          {t("notify.lastError", { message: view.lastError })}
        </Text>
      )}
      {!!error && <Text style={[s.small, { color: colors.danger }]}>{error}</Text>}
      {!!notice && <Text style={s.small}>{notice}</Text>}
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Button
          style={{ flex: 1 }}
          disabled={busy !== "" || !canSave}
          busy={busy === "save"}
          onPress={() => void save()}
        >
          {view.configured ? t("notify.update") : t("notify.save")}
        </Button>
        <Button
          variant="outline"
          style={{ flex: 1 }}
          disabled={busy !== "" || !view.configured}
          busy={busy === "test"}
          onPress={() => void test()}
        >
          {t("notify.test")}
        </Button>
      </View>
      <View style={[s.between, { gap: 12 }]}>
        <Text style={[s.text, { flex: 1 }]}>{t("notify.enableLabel")}</Text>
        <Toggle
          value={view.enabled}
          disabled={busy !== "" || !canEnable}
          label={t("notify.enableLabel")}
          onValueChange={(next) => void setEnabled(next)}
        />
      </View>
      {view.enabled && (
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Button
            variant="outline"
            style={{ flex: 1 }}
            disabled={busy !== ""}
            busy={busy === "default"}
            onPress={() => void toggleDefault()}
          >
            {view.isDefault ? t("notify.unsetDefault") : t("notify.setDefault")}
          </Button>
          <Button
            variant="outline"
            style={{ flex: 1 }}
            disabled={busy !== ""}
            busy={busy === "disconnect"}
            onPress={() => void disconnect()}
          >
            {t("notify.disconnect")}
          </Button>
        </View>
      )}
    </Card>
  );
}
