import { useEffect, useState } from "react";
import {
  Linking,
  Platform,
  Pressable,
  type TextStyle,
  useWindowDimensions,
  View,
} from "react-native";
import Markdown, { type MarkdownStyles, type RenderRules } from "react-native-markdown-renderer";
import {
  type AgentMemory,
  AUTO_MEMORY_TAG,
  DEFAULT_MEMORY_CATEGORY,
  MEMORY_CATEGORIES,
  type MemoryCategory,
} from "../../../packages/domain/src/agent";
import { useAgentSpace } from "./agent-space";
import { useAgentWorkspace } from "./agent-workspace";
import { Text } from "./app-text";
import { assistantMarkdown, isSafeAssistantUrl } from "./assistant-markdown";
import { useChannels } from "./channels";
import { activeLocaleTag, type TranslationKey, useTranslation } from "./i18n";
import {
  Activity,
  Brain,
  Check,
  FileText,
  Heart,
  type IconComponent,
  Pencil,
  Plus,
  ShieldCheck,
  Star,
  Target,
  Trash2,
} from "./icons";
import {
  DEFAULT_MEMORY_OWNER,
  groupMemoryOwners,
  memoryAgentId,
  memoryOwnerKey,
  UNASSIGNED_MEMORY_OWNER,
} from "./memory-view";
import { colors, fonts } from "./theme";
import { Toggle } from "./toggle";
import { Button, ErrorNotice, Field, Sheet, s } from "./ui";

const memoryCardMarkdownTextStyle: TextStyle = {
  color: colors.text,
  fontFamily: fonts.serif,
  fontSize: 16,
  lineHeight: 26,
};

const memoryCardMarkdownStyle: Partial<MarkdownStyles> = {
  text: memoryCardMarkdownTextStyle,
  paragraph: { marginTop: 0, marginBottom: 6 },
  list: { marginBottom: 6 },
  listUnorderedItemIcon: { fontFamily: fonts.serif },
  listOrderedItemIcon: { fontFamily: fonts.serif },
  headingContainer: { marginTop: 2, marginBottom: 3 },
  heading: { fontFamily: fonts.serif, color: colors.text },
  heading1: { fontSize: 18, lineHeight: 28, color: colors.text },
  heading2: { fontSize: 17, lineHeight: 27, color: colors.text },
  heading3: { fontSize: 16, lineHeight: 26, color: colors.text },
  blockquote: {
    borderLeftWidth: 3,
    borderLeftColor: colors.line,
    paddingLeft: 10,
    marginTop: 2,
    marginBottom: 6,
  },
  link: { color: colors.primaryStrong, textDecorationLine: "underline" },
  codeInline: {
    backgroundColor: colors.tertiary,
    color: colors.primaryStrong,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 0,
    fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }),
    fontSize: 12,
  },
  codeBlock: {
    borderRadius: 8,
    backgroundColor: colors.tertiary,
    color: colors.text,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
};

const memoryCardMarkdownRules: RenderRules = {
  textgroup: (node, children) => (
    <Text key={node.key} selectable style={memoryCardMarkdownTextStyle}>
      {children}
    </Text>
  ),
};

function openSafeMemoryLink(url: string): boolean {
  if (!isSafeAssistantUrl(url)) return false;
  void Linking.openURL(url).catch(() => {});
  return false;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

const CATEGORY_META: Record<MemoryCategory, { icon: IconComponent; label: TranslationKey }> = {
  投资目标: { icon: Target, label: "preferences.categoryGoal" },
  风险偏好: { icon: ShieldCheck, label: "preferences.categoryRisk" },
  关注领域: { icon: Activity, label: "preferences.categoryFocus" },
  分析习惯: { icon: FileText, label: "preferences.categoryHabit" },
  关注标的: { icon: Star, label: "preferences.categoryWatch" },
  复盘教训: { icon: Brain, label: "preferences.categoryLesson" },
};

function categoryOf(memory: AgentMemory): MemoryCategory {
  return memory.category && MEMORY_CATEGORIES.includes(memory.category)
    ? memory.category
    : "关注领域";
}

function memoryDate(memory: AgentMemory) {
  const date = new Date(memory.createdAt);
  return Number.isNaN(date.getTime())
    ? memory.createdAt
    : new Intl.DateTimeFormat(activeLocaleTag(), {
        month: "short",
        day: "numeric",
      }).format(date);
}

/** 该记忆是否由自动沉淀写入（带 `AUTO_MEMORY_TAG`），用于在卡片上标注来源。 */
function isAutoMemory(memory: AgentMemory): boolean {
  const tags = (memory as { tags?: unknown }).tags;
  return Array.isArray(tags) && tags.includes(AUTO_MEMORY_TAG);
}

function MemoryCard({
  memory,
  owner,
  onEdit,
  onDelete,
  busy,
  confirming,
  onConfirm,
  onCancelConfirm,
}: {
  memory: AgentMemory;
  /** 记忆归属显示名：智能体名 / 频道名 / 账户级。仅用作卡片右下角标注。 */
  owner: string;
  onEdit: () => void;
  onDelete: () => void;
  busy: boolean;
  confirming: boolean;
  onConfirm: () => void;
  onCancelConfirm: () => void;
}) {
  const { t } = useTranslation();
  const category = categoryOf(memory);
  const meta = CATEGORY_META[category];
  const CategoryIcon = meta.icon;

  return (
    <View
      style={[
        s.card,
        {
          flexGrow: 1,
          minHeight: 166,
          padding: 18,
          gap: 16,
          justifyContent: "space-between",
        },
      ]}
    >
      <View style={{ gap: 13 }}>
        <View style={[s.between, { gap: 12 }]}>
          <View style={[s.row, { gap: 8, flex: 1 }]}>
            <View
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.surface,
              }}
            >
              <CategoryIcon size={16} color={colors.muted} />
            </View>
            <Text style={[s.small, { fontWeight: "600", color: colors.text }]}>
              {t(meta.label)}
            </Text>
          </View>
          {!confirming && (
            <View style={[s.row, { gap: 2 }]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("preferences.editMemory")}
                onPress={onEdit}
                style={({ pressed }) => ({
                  width: 34,
                  height: 34,
                  borderRadius: 7,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: pressed ? colors.overlay1 : "transparent",
                })}
              >
                <Pencil size={14} color={colors.muted} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("preferences.deleteMemory")}
                onPress={onDelete}
                style={({ pressed }) => ({
                  width: 34,
                  height: 34,
                  borderRadius: 7,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: pressed ? colors.errorSoft : "transparent",
                })}
              >
                <Trash2 size={14} color={colors.muted} />
              </Pressable>
            </View>
          )}
        </View>
        <Markdown
          markdownit={assistantMarkdown}
          style={memoryCardMarkdownStyle}
          rules={memoryCardMarkdownRules}
          onLinkPress={openSafeMemoryLink}
        >
          {memory.text}
        </Markdown>
      </View>

      {confirming ? (
        <View
          style={[
            s.between,
            {
              gap: 12,
              paddingTop: 12,
              borderTopWidth: 1,
              borderTopColor: colors.line,
            },
          ]}
        >
          <Text style={[s.small, { flex: 1 }]}>{t("preferences.deleteConfirmDetail")}</Text>
          <View style={[s.row, { gap: 6 }]}>
            <Button small danger busy={busy} onPress={onConfirm}>
              {t("preferences.confirmDelete")}
            </Button>
            <Button small onPress={onCancelConfirm}>
              {t("preferences.cancel")}
            </Button>
          </View>
        </View>
      ) : (
        <View
          style={[
            s.between,
            {
              gap: 12,
              paddingTop: 12,
              borderTopWidth: 1,
              borderTopColor: colors.line,
            },
          ]}
        >
          <Text style={s.small}>{t("preferences.toldOn", { date: memoryDate(memory) })}</Text>
          {/* 卡片右下角标注记忆来源：哪个智能体 / 频道产生的；自动沉淀的记忆额外打标。 */}
          <View style={[s.row, { gap: 6 }]}>
            {isAutoMemory(memory) && (
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 4,
                  backgroundColor: colors.tertiary,
                }}
              >
                <Text style={{ fontSize: 11, color: colors.muted }}>
                  {t("preferences.autoTag")}
                </Text>
              </View>
            )}
            <Text style={[s.small, { color: colors.muted }]}>
              {t("preferences.memoryOwner", { owner })}
            </Text>
          </View>
        </View>
      )}
    </View>
  );
}

function MemoryEditorSheet({
  memory,
  onClose,
  onSubmit,
}: {
  memory?: AgentMemory;
  onClose: () => void;
  onSubmit: (value: { text: string; category: MemoryCategory }) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(memory?.text ?? "");
  const [category, setCategory] = useState<MemoryCategory>(
    memory ? categoryOf(memory) : DEFAULT_MEMORY_CATEGORY,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!text.trim()) return;
    setBusy(true);
    setError("");
    try {
      if (await onSubmit({ text: text.trim(), category })) onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={memory ? t("preferences.editTitle") : t("preferences.addTitle")}
      subtitle={memory ? t("preferences.editSubtitle") : t("preferences.addSubtitle")}
      onClose={onClose}
      narrow
    >
      <View style={{ gap: 18 }}>
        <View style={{ gap: 8 }}>
          <Text style={[s.small, { fontWeight: "600", color: colors.text }]}>
            {t("preferences.categoryLabel")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {MEMORY_CATEGORIES.map((item) => {
              const ItemIcon = CATEGORY_META[item].icon;
              const active = item === category;
              return (
                <Pressable
                  key={item}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setCategory(item)}
                  style={({ pressed }) => ({
                    minHeight: 44,
                    minWidth: 132,
                    flexGrow: 1,
                    paddingHorizontal: 12,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: active ? colors.primary : colors.line,
                    backgroundColor: active ? colors.sky : pressed ? colors.overlay1 : colors.paper,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                  })}
                >
                  <ItemIcon size={16} color={active ? colors.primary : colors.muted} />
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "600",
                      color: active ? colors.primaryStrong : colors.text,
                    }}
                  >
                    {t(CATEGORY_META[item].label)}
                  </Text>
                  {active && <Check size={14} color={colors.primary} />}
                </Pressable>
              );
            })}
          </View>
        </View>

        <Field
          label={t("preferences.whatToRemember")}
          value={text}
          onChangeText={setText}
          placeholder={t("preferences.placeholder")}
          multiline
          maxLength={4000}
          autoFocus
        />
        <Text style={[s.small, { marginTop: -12, textAlign: "right" }]}>
          {t("preferences.characterCount", { count: text.length })}
        </Text>
        <ErrorNotice error={error} />
        <View style={[s.row, { justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }]}>
          <Button onPress={onClose}>{t("preferences.cancel")}</Button>
          <Button primary busy={busy} disabled={!text.trim()} onPress={() => void save()}>
            {t("preferences.save")}
          </Button>
        </View>
      </View>
    </Sheet>
  );
}

export function PreferencesScreen({
  embedded = false,
  agentId,
  channel = false,
  canAdd = true,
  emptyAdd = true,
}: {
  embedded?: boolean;
  /** 传入时只展示该 Agent 专属记忆（多 Agent 隔离）；不传则展示账户级全部记忆。 */
  agentId?: string;
  /** 传入表示当前为频道记忆页，简介使用频道专属文案；Agent 记忆页保持原文案不变。 */
  channel?: boolean;
  /** 设为 false 隐藏右上角「添加记忆」主按钮；编辑 / 删除已有记忆不受影响。默认展示。 */
  canAdd?: boolean;
  /** 设为 false 隐藏空态里的「添加记忆」按钮，避免与右上角主按钮重复。默认展示。 */
  emptyAdd?: boolean;
}) {
  const { data, mutate, commit, error: workspaceError } = useAgentWorkspace();
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const [editor, setEditor] = useState<{ memory?: AgentMemory }>();
  const [confirmId, setConfirmId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** 自动沉淀控制状态：服务端总闸 + 被关闭的归属键列表。 */
  const [settle, setSettle] = useState<{ enabled: boolean; muted: string[] }>();
  /** 一键清理自动记忆的二次确认。 */
  const [settleConfirm, setSettleConfirm] = useState(false);
  /** 卡片网格实际宽度：浮层/页面容器宽度不同，按它决定列数。 */
  const [gridWidth, setGridWidth] = useState(0);
  /** 全局模式下当前选中的 Agent 分类；null 表示「全部」。 */
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);

  // 自动沉淀的归属键：Agent 记忆页 / 频道记忆页传入 agentId（频道为 channel.id）；
  // 账户级全局页没有归属键，只提供「清理全部自动记忆」。
  const settleKey = agentId;

  // 进入记忆页时读取一次自动沉淀状态（总闸 + 本页是否被静音）。
  useEffect(() => {
    let active = true;
    void commit<{ enabled: boolean; muted: string[] }>("/memory-settle", undefined)
      .then((state) => {
        if (active) setSettle(state);
      })
      .catch((cause) => {
        if (active) setError(errorText(cause));
      });
    return () => {
      active = false;
    };
  }, [commit]);

  const settleMuted = settleKey ? (settle?.muted.includes(settleKey) ?? false) : false;

  /** 切换某归属的自动沉淀开关（写入服务端静音名单）。 */
  const toggleSettle = (next: boolean) => {
    if (!settleKey) return;
    void (async () => {
      setBusy(true);
      setError("");
      try {
        const state = await commit<{ enabled: boolean; muted: string[] }>("/memory-settle", {
          key: settleKey,
          muted: !next,
        });
        setSettle(state);
        setNotice(next ? t("preferences.settleOnNotice") : t("preferences.settleOffNotice"));
        setTimeout(() => setNotice(""), 1800);
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(false);
      }
    })();
  };

  /** 一键清理自动沉淀记忆：只删带自动标记的，手动添加的记忆不受影响。 */
  const purgeAutoMemories = () => {
    setSettleConfirm(false);
    void (async () => {
      setBusy(true);
      setError("");
      try {
        const result = await mutate<{ removed: number }>("/memory-settle/purge", {
          ...(settleKey ? { key: settleKey } : {}),
        });
        setNotice(
          result.removed > 0
            ? t("preferences.settlePurgedNotice", { count: result.removed })
            : t("preferences.settlePurgedNone"),
        );
        setTimeout(() => setNotice(""), 2200);
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(false);
      }
    })();
  };

  const run = async (action: () => Promise<unknown>, success: string, rethrow = false) => {
    setBusy(true);
    setError("");
    try {
      await action();
      setNotice(success);
      setTimeout(() => setNotice(""), 1800);
      return true;
    } catch (cause) {
      setError(errorText(cause));
      if (rethrow) throw cause;
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveMemory = async (
    memory: AgentMemory | undefined,
    value: { text: string; category: MemoryCategory },
  ) =>
    run(
      () =>
        mutate(
          memory ? `/memories/${memory.id}` : "/memories",
          memory
            ? value
            : {
                ...value,
                source: t("preferences.addedByYou"),
                ...(agentId ? { agentId } : {}),
              },
        ),
      t("preferences.savedNotice"),
      true,
    );

  const deleteMemory = (memory: AgentMemory) => {
    void run(
      () => mutate(`/memories/${memory.id}/forget`, {}),
      t("preferences.deletedNotice"),
    ).then((deleted) => {
      if (deleted) setConfirmId(undefined);
    });
  };

  const memories = agentId
    ? (data?.memories ?? []).filter((m) => memoryAgentId(m) === agentId)
    : (data?.memories ?? []);
  // 全局模式下按 Agent / 频道聚合，作为可点击的分类筛选（每个分类带记忆条数）。
  const { agents } = useAgentSpace();
  const { channels } = useChannels();
  // 现存归属来源（智能体 / 频道）id 集合：记忆归属不在其中说明来源已被删除，
  // 归入「未归属」分组，记忆本身照旧留在全局记忆里。
  const knownOwners = new Set<string>([
    ...agents.map((agent) => agent.id),
    ...channels.map((channel) => channel.id),
  ]);
  // 归属分组键 → 显示名：智能体名、频道名（频道记忆以频道 id 为作用域键）、
  // 「账户级」、「未归属」。筛选与卡片标注共用。
  const memoryOwnerName = (key: string): string => {
    if (key === DEFAULT_MEMORY_OWNER) return t("preferences.scopeAccount");
    if (key === UNASSIGNED_MEMORY_OWNER) return t("preferences.scopeUnassigned");
    return (
      agents.find((agent) => agent.id === key)?.name ??
      channels.find((channel) => channel.id === key)?.name ??
      key
    );
  };
  const byAgent = agentId
    ? null
    : groupMemoryOwners(memories, knownOwners).map((group) => ({
        ...group,
        name: memoryOwnerName(group.id),
      }));
  // 选中的分类若因删除记忆已不存在，自动退回「全部」，避免停在空列表上。
  const activeFilter =
    activeAgentId !== null && byAgent?.some((entry) => entry.id === activeAgentId)
      ? activeAgentId
      : null;
  // 卡片列表与计数都基于筛选结果；详情模式（传入 agentId）天然只有该 Agent 的记忆。
  const visibleMemories =
    activeFilter === null
      ? memories
      : memories.filter(
          (memory) => memoryOwnerKey(memoryAgentId(memory), knownOwners) === activeFilter,
        );
  // 记忆卡片：按容器实际宽度分列（宽浮层三列、页面两列、手机单列）。
  const layoutWidth = gridWidth || width;
  const columns = layoutWidth >= 860 ? 3 : layoutWidth >= 560 ? 2 : 1;
  const cardWidth = columns === 3 ? "32%" : columns === 2 ? "48.8%" : "100%";

  return (
    <View style={{ gap: 22 }}>
      <View
        style={{
          flexDirection: width >= 760 ? "row" : "column",
          alignItems: width >= 760 ? "center" : "flex-start",
          gap: 20,
        }}
      >
        <View style={{ flex: 1, gap: 7 }}>
          {/* 嵌入浮层时只保留简介，标题由浮层提供，避免重复。
              传入 agentId 为专属记忆页；简介区分三种场景：频道（channel）、Agent、账户级全局。 */}
          {embedded ? (
            <Text style={[s.small, { lineHeight: 20 }]}>
              {t(
                channel
                  ? "preferences.contextDetailChannel"
                  : agentId
                    ? "preferences.contextDetail"
                    : "preferences.contextDetailGlobal",
              )}
            </Text>
          ) : (
            <>
              <Text
                style={{
                  fontSize: width >= 760 ? 28 : 24,
                  lineHeight: width >= 760 ? 39 : 34,
                  color: colors.heading,
                  fontFamily: fonts.serif,
                  fontWeight: "600",
                }}
              >
                {t("preferences.heroTitle")}
              </Text>
              <Text style={[s.muted, { lineHeight: 22 }]}>{t("preferences.heroDetail")}</Text>
            </>
          )}
        </View>
        {canAdd && (
          <Button
            primary
            icon={Plus}
            onPress={() => {
              setConfirmId(undefined);
              setEditor({});
            }}
          >
            {t("preferences.addPreference")}
          </Button>
        )}
      </View>

      {/* 自动沉淀可控性：服务端总闸状态 + 本页开关 + 一键清理（只清理自动沉淀的记忆）。 */}
      <View style={[s.card, { gap: 14, padding: 18 }]}>
        <View style={[s.between, { gap: 12, alignItems: "flex-start" }]}>
          <View style={{ flex: 1, gap: 6 }}>
            <Text style={[s.small, { fontWeight: "600", color: colors.text }]}>
              {t("preferences.settleTitle")}
            </Text>
            <Text style={[s.muted, { lineHeight: 20 }]}>
              {t(channel ? "preferences.settleDetailChannel" : "preferences.settleDetail")}
            </Text>
            {settle?.enabled === false && (
              <Text style={[s.small, { color: colors.muted }]}>
                {t("preferences.settleDisabled")}
              </Text>
            )}
          </View>
          {!!settleKey && (
            <Toggle
              value={!settleMuted}
              disabled={settle?.enabled === false || busy}
              label={t("preferences.settleToggleLabel")}
              onValueChange={toggleSettle}
            />
          )}
        </View>
        {settleConfirm ? (
          <View style={[s.between, { gap: 12, flexWrap: "wrap" }]}>
            <Text style={[s.small, { flex: 1, minWidth: 220 }]}>
              {t(
                settleKey ? "preferences.settlePurgeConfirm" : "preferences.settlePurgeAllConfirm",
              )}
            </Text>
            <View style={[s.row, { gap: 6 }]}>
              <Button small danger busy={busy} onPress={purgeAutoMemories}>
                {t("preferences.confirmDelete")}
              </Button>
              <Button small onPress={() => setSettleConfirm(false)}>
                {t("preferences.cancel")}
              </Button>
            </View>
          </View>
        ) : (
          <View style={[s.row, { flexWrap: "wrap" }]}>
            <Button small icon={Trash2} disabled={busy} onPress={() => setSettleConfirm(true)}>
              {t(settleKey ? "preferences.settlePurge" : "preferences.settlePurgeAll")}
            </Button>
          </View>
        )}
      </View>

      <View style={s.between}>
        <Text style={s.small}>{t("preferences.count", { count: visibleMemories.length })}</Text>
      </View>

      {byAgent && byAgent.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {[{ id: null, name: t("agent.filterAll"), count: memories.length }, ...byAgent].map(
            (entry) => {
              const active = activeFilter === entry.id;
              return (
                <Pressable
                  key={entry.id ?? "all"}
                  accessibilityRole="button"
                  accessibilityLabel={`${entry.name} · ${entry.count}`}
                  accessibilityState={{ selected: active }}
                  // 再点一次已选中的分类回到「全部」。
                  onPress={() => setActiveAgentId(active ? null : entry.id)}
                  style={({ pressed }) => [
                    s.card,
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      paddingHorizontal: 11,
                      paddingVertical: 7,
                      borderColor: active ? colors.primary : colors.line,
                      backgroundColor: active
                        ? colors.sky
                        : pressed
                          ? colors.surface
                          : colors.paper,
                    },
                  ]}
                >
                  <Text
                    style={[
                      s.small,
                      { fontWeight: "600", color: active ? colors.primary : colors.text },
                    ]}
                  >
                    {entry.name}
                  </Text>
                  <Text style={[s.small, { color: colors.muted }]}>{entry.count}</Text>
                </Pressable>
              );
            },
          )}
        </View>
      )}

      {visibleMemories.length ? (
        <View
          onLayout={(event) => {
            const next = Math.round(event.nativeEvent.layout.width);
            setGridWidth((current) => (current === next ? current : next));
          }}
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}
        >
          {visibleMemories.map((memory) => (
            <View key={memory.id} style={{ width: cardWidth }}>
              <MemoryCard
                memory={memory}
                owner={memoryOwnerName(memoryOwnerKey(memoryAgentId(memory), knownOwners))}
                onEdit={() => {
                  setConfirmId(undefined);
                  setEditor({ memory });
                }}
                onDelete={() => setConfirmId(memory.id)}
                busy={busy}
                confirming={confirmId === memory.id}
                onConfirm={() => deleteMemory(memory)}
                onCancelConfirm={() => setConfirmId(undefined)}
              />
            </View>
          ))}
        </View>
      ) : (
        <View style={[s.card, { alignItems: "center", paddingVertical: 42, gap: 10 }]}>
          <Heart size={26} color={colors.faint} />
          <Text style={s.heading}>{t("preferences.emptyTitle")}</Text>
          <Text style={[s.muted, { textAlign: "center", maxWidth: 420 }]}>
            {t("preferences.emptyDetail")}
          </Text>
          {canAdd && emptyAdd && (
            <Button primary icon={Plus} onPress={() => setEditor({})}>
              {t("preferences.addPreference")}
            </Button>
          )}
        </View>
      )}

      <ErrorNotice error={error || workspaceError} />
      {!!notice && (
        <View
          style={[
            s.row,
            {
              alignSelf: "flex-start",
              gap: 7,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 7,
              backgroundColor: colors.green,
            },
          ]}
        >
          <Check size={14} color={colors.success} />
          <Text style={{ fontSize: 12, color: colors.success }}>{notice}</Text>
        </View>
      )}

      {editor && (
        <MemoryEditorSheet
          memory={editor.memory}
          onClose={() => setEditor(undefined)}
          onSubmit={(value) => saveMemory(editor.memory, value)}
        />
      )}
    </View>
  );
}
