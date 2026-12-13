import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import type { Channel } from "../../../../packages/domain/src/channel";
import { PINNED_LIMIT_AGENT } from "../../../../packages/domain/src/skills";
import { useAgentSpace } from "../agent-space";
import {
  type AgentDefinition,
  type AgentSkill,
  formatSkillTokens,
  heldCustomSkills,
} from "../agent-space-model";
import { Text } from "../app-text";
import { MySkillDetailSheet, SkillDetailSheet, type SkillPinProps } from "../capability-hub";
import { CardGrid } from "../card-grid";
import { useChannels } from "../channels";
import { useTranslation } from "../i18n";
import { Brain, Check, ChevronDown, ChevronUp, FileText, Plus, ShieldCheck } from "../icons";
import { PinnedPreviewSheet } from "../pinned-preview-sheet";
import { type SkillCatalogEntry, skillCatalog } from "../skill-catalog";
import { SkillEditor } from "../skill-editor";
import { SkillLibraryPanel, SkillRemoveButton } from "../skill-library-panel";
import { findSkillCopy, skillHolderAgentIds, toggleSkillShare } from "../skill-sharing";
import { Button, colors, IconButton, s } from "../ui";
import { useEffectiveSkills } from "../use-effective-skills";
import { useWorkspace } from "../workspace";
import { BotInlineBack, BotPage, type BotPageProps } from "./shared";

/** 常驻占用达到预算的多少时开始提醒：80% 起转提醒色，超过 100% 转危险色。 */
const PIN_BUDGET_WARN_RATIO = 0.8;

/**
 * 勾选 / 排序后的清单回填延迟。
 *
 * agent-space 的保存是串行 PUT（先落盘再回到服务端），生效清单接口读的是服务端记录，
 * 所以本地乐观状态生效后要稍等这次 PUT 落地再拉一次，才能拿到新算出的 token 与要点模式。
 */
const PIN_SYNC_DELAY = 700;

/** 单张技能卡的最小数据：本地自建技能、已装目录技能与只在服务端生效的锁定技能都归一到它。 */
type SkillSource = {
  id: string;
  title: string;
  description: string;
  /** 本地自建技能：可编辑、可移除。 */
  custom?: AgentSkill;
  /** 目录技能：详情走与「技能市场」同一版式的弹层。 */
  catalog?: SkillCatalogEntry;
};

/** 渲染常驻分组用的统一技能项：本地信息与 `GET /api/skills/effective` 的判定字段合并后的一行数据。 */
type SkillItem = {
  id: string;
  title: string;
  description: string;
  /** 本地可得时才有，用于详情弹层与「移除」。 */
  source?: SkillSource;
  /** 当前是否常驻（本地乐观状态优先）。 */
  pinned: boolean;
  /** 平台策略锁定：不能取消常驻、不能移除。 */
  locked: boolean;
  /** 常驻时的注入模式；`summary` 表示正文过长、只带要点。 */
  mode?: "full" | "summary";
  /** 常驻时的注入估算 token。 */
  estTokens?: number;
  /** 锁定项平台给出的「为什么不能移除」说明。 */
  noteZh?: string;
};

export type SkillCardProps = {
  title: string;
  description: string;
  pinned: boolean;
  locked: boolean;
  /** 已达常驻上限等其他不可勾选的情形（锁定项的禁用由 `locked` 承担）。 */
  pinDisabled: boolean;
  /** 常驻时的注入模式；`summary` 表示正文过长、只带要点。 */
  mode?: "full" | "summary";
  /** 常驻时的注入估算 token。 */
  estTokens?: number;
  /** 常驻组内可调整先后（锁定项固定在最前，不可排）。 */
  draggable: boolean;
  /** 服务端不支持常驻（灰度关闭）时整组勾选框隐藏，页面回到改动前的样子。 */
  pinVisible?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onTogglePin(next: boolean): void;
  /** 锁定项不传，卡片上就没有「移除」。 */
  onRemove?: () => void;
  /** 缺失时整卡不可点（平台锁定但本地没有对应条目时的兜底）。 */
  onPress?(): void;
  onMove?(direction: -1 | 1): void;
};

/**
 * 常驻预算进度条。
 *
 * 只负责「看不见数字的粗细感」：占用比例 <80% 用主色、80–100% 用提醒色、
 * 超预算用危险色。具体数字由页头文案承担，条本身不做任何文本，避免两处口径打架。
 */
export function PinnedBudgetBar({ used, total }: { used: number; total: number }) {
  const ratio = total > 0 ? used / total : 0;
  const over = ratio > 1;
  const near = !over && ratio >= PIN_BUDGET_WARN_RATIO;
  const fill = over ? colors.danger : near ? colors.alertVolume : colors.primary;
  const track = over ? colors.errorSoft : near ? colors.alertVolumeSurface : colors.line;
  return (
    <View
      accessibilityRole="progressbar"
      style={{ height: 4, borderRadius: 2, backgroundColor: track, overflow: "hidden" }}
    >
      <View
        style={{
          width: `${Math.min(100, Math.max(0, Math.round(ratio * 100)))}%`,
          height: "100%",
          backgroundColor: fill,
        }}
      />
    </View>
  );
}

/**
 * 常驻勾选框。
 *
 * 命中区域固定 44×44（视觉仍是 18 号方框），并用负外边距把它对齐到标题左缘，
 * 这样既满足触控目标，又不会把卡片撑高。锁定 / 达上限时整体置灰且不可点。
 */
function PinCheckbox({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={t("agent.skillPinCheckbox")}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      hitSlop={2}
      style={{
        width: 44,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        marginTop: -12,
        marginLeft: -12,
      }}
    >
      <View
        style={{
          width: 18,
          height: 18,
          borderRadius: 5,
          borderWidth: 1.5,
          borderColor: checked ? colors.primary : colors.controlLine,
          backgroundColor: checked ? colors.primary : colors.paper,
          alignItems: "center",
          justifyContent: "center",
          opacity: disabled ? 0.45 : 1,
        }}
      >
        {checked && <Check size={12} color={colors.onPrimary} strokeWidth={2.5} />}
      </View>
    </Pressable>
  );
}

/**
 * 单张技能卡：把原先内联的两段卡片（自建 / 目录）归一成同一个组件，并叠加常驻开关。
 *
 * 标题左侧是常驻勾选框（可选）；标题右侧按需显示平台标签、注入 token、要点标记，
 * 以及常驻组内的「上移 / 下移」与「移除」。锁定项固定显示锁形图标、不渲染移除入口。
 */
export function SkillCard({
  title,
  description,
  pinned,
  locked,
  pinDisabled,
  mode,
  estTokens,
  draggable,
  pinVisible = true,
  canMoveUp,
  canMoveDown,
  onTogglePin,
  onRemove,
  onPress,
  onMove,
}: SkillCardProps) {
  const { t } = useTranslation();
  const meta = [
    locked ? t("agent.skillPlatformBadge") : "",
    pinned && typeof estTokens === "number" && estTokens > 0
      ? t("agent.skillEstTokens", { tokens: formatSkillTokens(estTokens) })
      : "",
    pinned && mode === "summary" ? t("agent.skillSummaryOnly") : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={onPress ? title : undefined}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        padding: 14,
        borderRadius: 15,
        borderWidth: 1,
        borderColor: colors.line,
        backgroundColor: pressed && onPress ? colors.surface : colors.paper,
        gap: 7,
      })}
    >
      <View style={[s.between, { gap: 8 }]}>
        <View style={[s.row, { gap: 6, flex: 1, minWidth: 0 }]}>
          {pinVisible ? (
            <PinCheckbox checked={pinned} disabled={locked || pinDisabled} onChange={onTogglePin} />
          ) : null}
          {locked ? <ShieldCheck size={14} color={colors.muted} /> : null}
          <Text numberOfLines={1} style={[s.text, { flex: 1, minWidth: 0, fontWeight: "600" }]}>
            {title}
          </Text>
        </View>
        <View style={[s.row, { gap: 2 }]}>
          {meta ? <Text style={[s.small, { color: colors.faint }]}>{meta}</Text> : null}
          {draggable && onMove ? (
            <>
              <IconButton
                icon={ChevronUp}
                label={t("agent.skillMoveUp")}
                size={26}
                disabled={!canMoveUp}
                onPress={() => onMove(-1)}
              />
              <IconButton
                icon={ChevronDown}
                label={t("agent.skillMoveDown")}
                size={26}
                disabled={!canMoveDown}
                onPress={() => onMove(1)}
              />
            </>
          ) : null}
          {onRemove ? <SkillRemoveButton skillName={title} onRemove={onRemove} /> : null}
        </View>
      </View>
      <Text numberOfLines={2} style={s.small}>
        {description}
      </Text>
    </Pressable>
  );
}

export function BotSkillsPage({ onClose, embedded }: BotPageProps) {
  const { t, locale } = useTranslation();
  const {
    agents: agentList,
    current,
    deleteSkill,
    setSkillRef,
    setSkillInstalled,
    skillLibrary,
    setSkillPinned,
    reorderPinnedSkills,
  } = useAgentSpace();
  const { channels, updateChannel } = useChannels();
  const { notify } = useWorkspace();
  /** 只用于编辑已有自建技能；创建入口统一收在「应用与能力 → 技能」。 */
  const [editingSkill, setEditingSkill] = useState<AgentSkill>();
  const [adding, setAdding] = useState(false);
  /** 自建技能详情：与「应用与能力 → 我的技能」共用同一版式。 */
  const [viewingCustom, setViewingCustom] = useState<AgentSkill>();
  /** 技能库技能详情：与「应用与能力 → 技能市场」共用版式及「添加到智能体」。 */
  const [viewingCatalog, setViewingCatalog] = useState<SkillCatalogEntry>();
  /** 「预览注入内容」底部弹层。 */
  const [previewing, setPreviewing] = useState(false);
  const zh = locale === "zh-Hans";

  /**
   * 生效清单：提供平台锁定项、每卡 token / 要点模式与预算占用。
   * 服务端不支持（404）时 `supported` 置 false，页面退回改动前的无勾选框形态。
   */
  const {
    data: effective,
    supported,
    refresh: refreshEffective,
  } = useEffectiveSkills({
    agentId: current.id,
  });
  const pinEnabled = supported;

  /** 勾选 / 排序后的延迟回填定时器：只保留最后一次，避免连续操作触发多次请求。 */
  const syncTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const scheduleRefresh = useCallback(() => {
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => {
      void refreshEffective();
    }, PIN_SYNC_DELAY);
  }, [refreshEffective]);
  useEffect(
    () => () => {
      if (syncTimer.current) clearTimeout(syncTimer.current);
    },
    [],
  );

  const customSkills = heldCustomSkills(current, skillLibrary);
  const installedEntries = current.installedSkills
    .map((id) => skillCatalog.find((skill) => skill.id === id))
    .filter((skill): skill is (typeof skillCatalog)[number] => Boolean(skill));

  // 本地可得条目：详情弹层、编辑与「移除」都从这里取原始对象。
  const sourceById = new Map<string, SkillSource>();
  for (const skill of customSkills) {
    sourceById.set(skill.id, {
      id: skill.id,
      title: skill.name,
      description: skill.purpose || t("agentSpace.skillInstructions"),
      custom: skill,
    });
  }
  for (const skill of installedEntries) {
    sourceById.set(skill.id, {
      id: skill.id,
      title: zh ? skill.titleZh : skill.titleEn,
      description: zh ? skill.descriptionZh : skill.descriptionEn,
      catalog: skill,
    });
  }

  const pinnedIds = current.pinnedSkillIds ?? [];
  const pinnedSet = new Set(pinnedIds);
  const limit = effective?.limit ?? PINNED_LIMIT_AGENT;

  // 统一技能项：优先用服务端清单（含平台锁定项与每卡 token），否则退回本地清单。
  const items: SkillItem[] = [];
  const seen = new Set<string>();
  const pushItem = (item: SkillItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };
  if (effective) {
    for (const view of effective.skills) {
      const local = sourceById.get(view.id);
      pushItem({
        id: view.id,
        title: view.name || local?.title || view.id,
        description: view.description || local?.description || "",
        source: local,
        pinned: pinnedSet.has(view.id) || (view.locked && view.pinned),
        locked: view.locked,
        mode: view.mode === "on-demand" ? undefined : view.mode,
        estTokens: view.estTokens,
        noteZh: view.noteZh,
      });
    }
  }
  // 服务端清单可能尚未包含刚装上的技能；本地条目按 id 补齐，保证不丢卡片。
  for (const [id, local] of sourceById) {
    pushItem({
      id,
      title: local.title,
      description: local.description,
      source: local,
      pinned: pinnedSet.has(id),
      locked: false,
    });
  }
  /** 详情弹层按 id 回查原始条目（含平台锁定项与每卡 token）。 */
  const itemById = new Map(items.map((item) => [item.id, item]));

  // 分组：平台锁定常驻置顶 → 用户常驻按 pinnedSkillIds 顺序（本地乐观状态，排序即时可见）→ 其余。
  const lockedPinned = items.filter((item) => item.locked && item.pinned);
  const userPinned = pinnedIds
    .map((id) => items.find((item) => item.id === id))
    .filter((item): item is SkillItem => Boolean(item));
  const extraPinned = items.filter(
    (item) => item.pinned && !item.locked && !pinnedSet.has(item.id),
  );
  const pinnedGroup = [...lockedPinned, ...userPinned, ...extraPinned];
  const restGroup = items.filter((item) => !item.pinned);

  const usedTokens = effective?.budget.usedTokens ?? 0;
  const pinnedTokens = effective?.budget.pinnedTokens ?? 0;
  const ratio = pinnedTokens > 0 ? usedTokens / pinnedTokens : 0;
  const overBudget = ratio > 1;
  const nearBudget = !overBudget && ratio >= PIN_BUDGET_WARN_RATIO;

  /**
   * 「添加到智能体」展示全部 Agent，含当前 Agent（技能创建于它，天然已添加）。
   */
  const shareAddedIds = viewingCustom ? skillHolderAgentIds(agentList, viewingCustom) : [];
  const shareAddedChannelIds = viewingCustom
    ? channels
        .filter((channel) => (channel.skillRefs ?? []).includes(viewingCustom.id))
        .map((channel) => channel.id)
    : [];

  /**
   * 「添加到智能体」：与「应用与能力 → 我的技能」共用同一套判定与切换逻辑。
   * 此处不做只读保护，所有智能体（含当前 Agent）都可以自由安装或移除；
   * 删除技能仍走卡片上的删除入口。
   */
  const toggleSkillInAgent = (agent: AgentDefinition) => {
    if (!viewingCustom) return;
    const action = toggleSkillShare({ setSkillRef, deleteSkill }, agent, viewingCustom);
    notify(
      t(action === "added" ? "agent.skillInstalledToast" : "agent.skillUninstalledToast", {
        title: viewingCustom.name,
        agent: agent.name,
      }),
    );
  };

  const toggleSkillInChannel = (channel: Channel) => {
    if (!viewingCustom) return;
    const installed = (channel.skillRefs ?? []).includes(viewingCustom.id);
    void updateChannel(channel.id, {
      skillRefs: installed
        ? (channel.skillRefs ?? []).filter((id) => id !== viewingCustom.id)
        : [...new Set([...(channel.skillRefs ?? []), viewingCustom.id])],
    });
    notify(
      t(installed ? "agent.skillUninstalledToast" : "agent.skillInstalledToast", {
        title: viewingCustom.name,
        agent: channel.name,
      }),
    );
  };

  /**
   * 技能库技能的「添加到智能体」：按智能体逐一开关安装状态，
   * 与「应用与能力 → 技能市场」的详情弹层共用同一套判定与提示。
   */
  const toggleCatalogSkillInstall = (agent: AgentDefinition) => {
    if (!viewingCatalog) return;
    const installed = agent.installedSkills.includes(viewingCatalog.id);
    setSkillInstalled(agent.id, viewingCatalog.id, !installed);
    notify(
      t(installed ? "agent.skillUninstalledToast" : "agent.skillInstalledToast", {
        title: zh ? viewingCatalog.titleZh : viewingCatalog.titleEn,
        agent: agent.name,
      }),
    );
  };

  const toggleCatalogSkillInstallInChannel = (channel: Channel) => {
    if (!viewingCatalog) return;
    const installed = (channel.installedSkills ?? []).includes(viewingCatalog.id);
    void updateChannel(channel.id, {
      installedSkills: installed
        ? (channel.installedSkills ?? []).filter((id) => id !== viewingCatalog.id)
        : [...new Set([...(channel.installedSkills ?? []), viewingCatalog.id])],
    });
    notify(
      t(installed ? "agent.skillUninstalledToast" : "agent.skillInstalledToast", {
        title: zh ? viewingCatalog.titleZh : viewingCatalog.titleEn,
        agent: channel.name,
      }),
    );
  };

  /**
   * 常驻开关。勾上时若已达上限（本地计数 ≥ 上限）则不落盘、只提示；
   * 取消则带「撤销」，撤销时重新勾上并延迟回填。
   */
  const togglePin = (item: SkillItem, next: boolean) => {
    if (item.locked) return;
    if (next) {
      if (pinnedSet.has(item.id)) return;
      if (pinnedIds.length >= limit) {
        notify(t("agent.skillPinLimit", { n: limit }));
        return;
      }
      setSkillPinned(current.id, item.id, true);
    } else {
      setSkillPinned(current.id, item.id, false);
      notify(t("agent.skillPinUndone", { title: item.title }), {
        label: t("common.undo"),
        onPress: () => {
          setSkillPinned(current.id, item.id, true);
          scheduleRefresh();
        },
      });
    }
    scheduleRefresh();
  };

  /** 常驻组内的上移 / 下移：写入新的 `pinnedSkillIds` 顺序。 */
  const movePin = (item: SkillItem, direction: -1 | 1) => {
    const from = pinnedIds.indexOf(item.id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= pinnedIds.length) return;
    const next = [...pinnedIds];
    [next[from], next[to]] = [next[to], next[from]];
    reorderPinnedSkills(current.id, next);
    scheduleRefresh();
  };

  /** 该技能当前是否常驻：本地乐观状态优先，服务端锁定项以清单为准。 */
  const isPinned = (item: SkillItem) =>
    item.pinned || (current.pinnedSkillIds ?? []).includes(item.id);

  /** 详情弹层的常驻开关入参：与卡片共用 `togglePin`；清单里暂无该技能时按已知信息合成最小项。 */
  const detailPinProps = (
    id: string,
    fallbackTitle: string,
    fallbackDescription: string,
  ): SkillPinProps => {
    if (!pinEnabled) return {};
    const item: SkillItem = itemById.get(id) ?? {
      id,
      title: fallbackTitle,
      description: fallbackDescription,
      pinned: pinnedSet.has(id),
      locked: false,
    };
    return {
      pinned: isPinned(item),
      locked: item.locked,
      noteZh: item.noteZh,
      estTokens: item.estTokens,
      onTogglePin: (next) => togglePin(item, next),
    };
  };

  /**
   * 卡片上的「移除」：把这份技能从**当前智能体的能力**里摘掉，点击即生效、不弹确认。
   *
   * 自建技能走 `deleteSkill`（= `detachSkillFromAgent`），只删当前 Agent 的副本；
   * 目录技能只取消当前 Agent 的安装状态。技能库原件与其它智能体都不受影响，
   * 需要时随时可以用「添加技能」挂回来。移除常驻卡片时会同时取消常驻并给出「撤销」。
   */
  const removeSkill = (item: SkillItem) => {
    const source = item.source;
    if (!source) return;
    if (source.custom) {
      setViewingCustom(undefined);
      setSkillRef(current.id, source.custom.id, false);
      if (current.customSkills.some((skill) => skill.id === source.custom?.id))
        deleteSkill(current.id, source.custom.id);
    } else if (source.catalog) {
      setViewingCatalog(undefined);
      setSkillInstalled(current.id, source.catalog.id, false);
    }
    if (isPinned(item)) {
      setSkillPinned(current.id, item.id, false);
      notify(
        `${t("agent.skillUninstalledToast", { title: item.title, agent: current.name })} · ${t(
          "agent.skillRemovePinned",
        )}`,
        {
          label: t("common.undo"),
          onPress: () => {
            if (source.custom) setSkillRef(current.id, source.custom.id, true);
            else if (source.catalog) setSkillInstalled(current.id, source.catalog.id, true);
            setSkillPinned(current.id, item.id, true);
            scheduleRefresh();
          },
        },
      );
      scheduleRefresh();
      return;
    }
    notify(
      t(source.custom ? "agent.skillDetachedToast" : "agent.skillUninstalledToast", {
        title: item.title,
        agent: current.name,
      }),
    );
  };

  /** 打开详情：自建技能与目录技能各走自己的弹层版式；无本地条目（平台锁定）时不可点。 */
  const openDetail = (item: SkillItem) => {
    if (item.source?.custom) setViewingCustom(item.source.custom);
    else if (item.source?.catalog) setViewingCatalog(item.source.catalog);
  };

  const renderCard = (
    item: SkillItem,
    layout: { draggable: boolean; canMoveUp: boolean; canMoveDown: boolean },
  ): { key: string; node: ReactNode } => {
    const pinned = isPinned(item);
    return {
      key: item.id,
      node: (
        <SkillCard
          title={item.title}
          description={item.description}
          pinned={pinned}
          locked={item.locked}
          pinDisabled={!pinned && !item.locked && pinnedIds.length >= limit}
          mode={item.mode}
          estTokens={pinned ? item.estTokens : undefined}
          draggable={layout.draggable}
          pinVisible={pinEnabled}
          canMoveUp={layout.canMoveUp}
          canMoveDown={layout.canMoveDown}
          onTogglePin={(next) => togglePin(item, next)}
          onRemove={item.locked || !item.source ? undefined : () => removeSkill(item)}
          onPress={item.source ? () => openDetail(item) : undefined}
          onMove={pinEnabled ? (direction) => movePin(item, direction) : undefined}
        />
      ),
    };
  };

  const skillCount = items.length;

  if (editingSkill)
    return (
      <BotPage
        title={t("agentSpace.editSkill")}
        onClose={() => setEditingSkill(undefined)}
        embedded={embedded}
      >
        {embedded && (
          <BotInlineBack label={t("common.back")} onPress={() => setEditingSkill(undefined)} />
        )}
        <SkillEditor
          library={skillLibrary.some((skill) => skill.id === editingSkill.id)}
          skill={editingSkill}
          onClose={() => setEditingSkill(undefined)}
        />
      </BotPage>
    );
  if (adding)
    return (
      <BotPage title={t("agentSpace.addSkill")} onClose={onClose} embedded={embedded}>
        {embedded && (
          <BotInlineBack
            label={t("common.back")}
            onPress={() => {
              setViewingCatalog(undefined);
              setViewingCustom(undefined);
              setAdding(false);
            }}
          />
        )}
        <SkillLibraryPanel
          installedCatalogIds={current.installedSkills}
          isCustomInstalled={(skill) =>
            current.skillRefs.includes(skill.id) || Boolean(findSkillCopy(current, skill))
          }
          onToggleCatalog={(skill, installed) => setSkillInstalled(current.id, skill.id, installed)}
          onToggleCustom={(skill) => {
            const action = toggleSkillShare({ setSkillRef, deleteSkill }, current, skill);
            if (action === "blocked") return;
            notify(
              t(action === "added" ? "agent.skillInstalledToast" : "agent.skillUninstalledToast", {
                title: skill.name,
                agent: current.name,
              }),
            );
          }}
          onViewCatalogDetail={setViewingCatalog}
          onViewCustomDetail={setViewingCustom}
        />
        {/* 详情图标 / 长按打开完整说明：内置技能与自建技能各自的详情弹层。 */}
        {viewingCatalog && (
          <SkillDetailSheet
            skill={viewingCatalog}
            agents={agentList}
            channels={channels}
            onToggleInstallAgent={toggleCatalogSkillInstall}
            onToggleInstallChannel={toggleCatalogSkillInstallInChannel}
            {...detailPinProps(
              viewingCatalog.id,
              zh ? viewingCatalog.titleZh : viewingCatalog.titleEn,
              zh ? viewingCatalog.descriptionZh : viewingCatalog.descriptionEn,
            )}
            onClose={() => setViewingCatalog(undefined)}
          />
        )}
        {viewingCustom && (
          <MySkillDetailSheet
            title={viewingCustom.name}
            skill={viewingCustom}
            {...detailPinProps(viewingCustom.id, viewingCustom.name, viewingCustom.purpose)}
            onClose={() => setViewingCustom(undefined)}
          />
        )}
      </BotPage>
    );

  return (
    <BotPage title={t("agentSpace.skills")} onClose={onClose} embedded={embedded}>
      <View style={{ gap: 8 }}>
        <View style={[s.between, { alignItems: "flex-start", marginBottom: 5, gap: 12 }]}>
          <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
            <Text style={s.small}>
              {pinEnabled
                ? t("agent.skillPinStats", {
                    count: skillCount,
                    pinned: pinnedIds.length,
                    limit,
                    used: formatSkillTokens(usedTokens),
                    total: formatSkillTokens(pinnedTokens),
                  })
                : t("agentSpace.skillCount", { count: skillCount })}
            </Text>
            {pinEnabled ? <PinnedBudgetBar used={usedTokens} total={pinnedTokens} /> : null}
            {pinEnabled && (nearBudget || overBudget) ? (
              <Text
                style={[s.small, { color: overBudget ? colors.danger : colors.alertVolumeText }]}
              >
                {t(overBudget ? "agent.skillPinOverBudget" : "agent.skillPinNearLimit")}
              </Text>
            ) : null}
          </View>
          <View style={[s.row, { gap: 8 }]}>
            {pinEnabled ? (
              <Button small variant="outline" icon={FileText} onPress={() => setPreviewing(true)}>
                {t("agent.skillPreview")}
              </Button>
            ) : null}
            <Button primary icon={Plus} onPress={() => setAdding(true)}>
              {t("agentSpace.addSkill")}
            </Button>
          </View>
        </View>

        {/* 支持常驻时按「常驻 / 其他技能 / 频道里还会常驻」分组；否则退回改动前的单列表。 */}
        {!pinEnabled ? (
          items.length ? (
            <CardGrid
              items={items.map((item) =>
                renderCard(item, { draggable: false, canMoveUp: false, canMoveDown: false }),
              )}
              minColumnWidth={300}
              getKey={(card) => card.key}
              render={(card) => card.node}
            />
          ) : (
            <View style={{ gap: 8, alignItems: "center", paddingVertical: 24 }}>
              <Brain size={28} color={colors.faint} />
              <Text style={[s.muted, { textAlign: "center", lineHeight: 22 }]}>
                {t("agentSpace.skillEmpty")}
              </Text>
            </View>
          )
        ) : (
          <View style={{ gap: 18 }}>
            {/* 常驻组：锁定常驻固定在最前，用户常驻可按 `pinnedSkillIds` 顺序上移 / 下移。 */}
            <View style={{ gap: 8 }}>
              <View style={{ gap: 2 }}>
                <Text style={s.heading}>{t("agent.skillPinnedGroup")}</Text>
                <Text style={s.small}>{t("agent.skillPinnedGroupHint")}</Text>
              </View>
              {pinnedGroup.length ? (
                <CardGrid
                  items={pinnedGroup.map((item) => {
                    const index = pinnedIds.indexOf(item.id);
                    return renderCard(item, {
                      draggable: !item.locked && index >= 0,
                      canMoveUp: index > 0,
                      canMoveDown: index >= 0 && index < pinnedIds.length - 1,
                    });
                  })}
                  minColumnWidth={300}
                  getKey={(card) => card.key}
                  render={(card) => card.node}
                />
              ) : (
                <Text style={s.small}>{t("agent.skillPinEmpty")}</Text>
              )}
            </View>

            {/* 其他技能：未常驻的已安装技能（含「锁定安装但不常驻」）。 */}
            {restGroup.length ? (
              <View style={{ gap: 8 }}>
                <Text style={s.heading}>{t("agent.skillOtherGroup")}</Text>
                <CardGrid
                  items={restGroup.map((item) =>
                    renderCard(item, { draggable: false, canMoveUp: false, canMoveDown: false }),
                  )}
                  minColumnWidth={300}
                  getKey={(card) => card.key}
                  render={(card) => card.node}
                />
              </View>
            ) : null}

            {/* 一个技能都没有时的兜底空态。 */}
            {skillCount === 0 ? (
              <View style={{ gap: 8, alignItems: "center", paddingVertical: 24 }}>
                <Brain size={28} color={colors.faint} />
                <Text style={[s.muted, { textAlign: "center", lineHeight: 22 }]}>
                  {t("agentSpace.skillEmpty")}
                </Text>
              </View>
            ) : null}
          </View>
        )}
      </View>

      {viewingCustom && (
        <MySkillDetailSheet
          title={viewingCustom.name}
          skill={viewingCustom}
          agents={agentList}
          channels={channels}
          addedAgentIds={shareAddedIds}
          addedChannelIds={shareAddedChannelIds}
          onToggleAddAgent={toggleSkillInAgent}
          onToggleAddChannel={toggleSkillInChannel}
          {...detailPinProps(viewingCustom.id, viewingCustom.name, viewingCustom.purpose)}
          onClose={() => setViewingCustom(undefined)}
          footer={
            <Button
              primary
              onPress={() => {
                const target = viewingCustom;
                setViewingCustom(undefined);
                setEditingSkill(target);
              }}
            >
              {t("agentSpace.editSkill")}
            </Button>
          }
        />
      )}
      {viewingCatalog && (
        <SkillDetailSheet
          skill={viewingCatalog}
          agents={agentList}
          channels={channels}
          onToggleInstallAgent={toggleCatalogSkillInstall}
          onToggleInstallChannel={toggleCatalogSkillInstallInChannel}
          {...detailPinProps(
            viewingCatalog.id,
            zh ? viewingCatalog.titleZh : viewingCatalog.titleEn,
            zh ? viewingCatalog.descriptionZh : viewingCatalog.descriptionEn,
          )}
          onClose={() => setViewingCatalog(undefined)}
        />
      )}
      {previewing && (
        <PinnedPreviewSheet agentId={current.id} onClose={() => setPreviewing(false)} />
      )}
    </BotPage>
  );
}
