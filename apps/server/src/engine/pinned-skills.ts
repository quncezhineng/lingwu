import type { Channel } from "../../../../packages/domain/src/channel.ts";
import type { SkillOrigin } from "../../../../packages/domain/src/skills.ts";
import {
  channelSkillViews,
  installedSkillViews,
  loadBuiltinSkills,
  type SkillSpace,
} from "./bot-skills.ts";
import { policyEntriesFor, type SkillPolicy, type SkillPolicyEntry } from "./skill-policy.ts";
import { estimateTokens } from "./token-estimate.ts";

/**
 * 生效技能解析。
 *
 * 把「用户安装 + 频道安装 + 平台锁定」合成一份运行时结构（不落库）：
 * - `installed`：本次对话可见的全部技能（含只锁定的）；
 * - `pinned`：每轮强制注入正文的技能，按冲突层级 tier 排列。
 *
 * 冲突层级（设计 §8.2）：1 平台锁定常驻 > 2 频道常驻 > 3 Agent 常驻 > 7 仅按需。
 * 同 id 只保留层级最高的一份，避免同一技能被重复注入。
 */

/** 生效技能（服务端内部结构，不下发客户端）。 */
export interface EffectiveSkill {
  id: string;
  name: string;
  /** 清单用一句话简介，≤180 字。 */
  description: string;
  /** 正文，≤16k。 */
  body: string;
  /** 要点模式文本。 */
  pinnedSummary: string;
  source: "catalog" | "library" | "copy";
  origin: SkillOrigin;
  locked: boolean;
  pinned: boolean;
  /** 1 平台锁定常驻；2 频道常驻；3 Agent 常驻；7 仅安装（按需）。 */
  tier: 1 | 2 | 3 | 7;
  estTokens: number;
  /** 锁定项「为什么不能移除」的说明。 */
  noteZh?: string;
}

/** 解析输入里的 Agent：只用到几个数组与策略匹配字段，避免耦合完整类型。 */
interface ResolvableAgent {
  id?: string;
  threadId?: string;
  installedSkills?: readonly string[];
  skillRefs?: readonly string[];
  customSkills?: readonly { id: string }[];
  system?: boolean;
  marketSource?: string;
  /** 用户设置的常驻技能 id（顺序即展示顺序）。 */
  pinnedSkillIds?: readonly string[];
}

export interface ResolveEffectiveSkillsInput {
  space: SkillSpace | null | undefined;
  policy: SkillPolicy;
  agent?: ResolvableAgent;
  channel?: Channel;
}

interface Candidate {
  id: string;
  name: string;
  description: string;
  body: string;
  pinnedSummary: string;
  source: EffectiveSkill["source"];
  origin: SkillOrigin;
  locked: boolean;
  noteZh?: string;
}

const ORIGIN_RANK: Record<SkillOrigin, number> = { platform: 3, channel: 2, agent: 1 };

/**
 * 把用户配置 + 平台策略合成生效技能。
 *
 * `installed` = Agent 视图 ∪ 频道视图 ∪ 策略锁定条目（同 id 去重，`locked` 取或，
 * `origin` 取层级更高者）。
 * `pinned` 依次收集：策略 pinned 条目（tier 1，策略顺序）→ `channel.pinnedSkillIds`
 * （tier 2）→ `agent.pinnedSkillIds`（tier 3）；已收集的 id 跳过，只收 `installed` 中存在的 id。
 */
export function resolveEffectiveSkills(input: ResolveEffectiveSkillsInput): {
  installed: EffectiveSkill[];
  pinned: EffectiveSkill[];
} {
  const { space, policy, agent, channel } = input;
  const builtins = loadBuiltinSkills();

  // id -> 候选，后写者若层级更高则覆盖 origin / locked。
  const candidates = new Map<string, Candidate>();
  const put = (candidate: Candidate) => {
    const existing = candidates.get(candidate.id);
    if (!existing) {
      candidates.set(candidate.id, candidate);
      return;
    }
    const winner =
      ORIGIN_RANK[candidate.origin] >= ORIGIN_RANK[existing.origin] ? candidate : existing;
    const loser = winner === candidate ? existing : candidate;
    candidates.set(candidate.id, {
      ...winner,
      // 锁定是「或」：任一路径锁定即锁定；noteZh 取锁定来源。
      locked: winner.locked || loser.locked,
      noteZh: winner.noteZh ?? loser.noteZh,
    });
  };

  // 1) Agent 视图（用户安装的目录技能 / 技能库 / 快照副本）。
  const agentView = installedSkillViews(space, agent?.threadId);
  for (const summary of agentView.summaries) {
    const body = agentView.bodies.get(summary.id);
    if (!body) continue;
    put({
      id: summary.id,
      name: summary.name,
      description: summary.description,
      body: body.body,
      pinnedSummary: body.pinnedSummary ?? summary.description,
      source: body.source,
      origin: "agent",
      locked: false,
    });
  }

  // 2) 频道视图（频道共享技能）。
  if (channel) {
    const channelView = channelSkillViews(space, channel);
    for (const summary of channelView.summaries) {
      const body = channelView.bodies.get(summary.id);
      if (!body) continue;
      put({
        id: summary.id,
        name: summary.name,
        description: summary.description,
        body: body.body,
        pinnedSummary: body.pinnedSummary ?? summary.description,
        source: body.source,
        origin: "channel",
        locked: false,
      });
    }
  }

  // 3) 平台锁定条目（Agent 与频道各自命中的并集）。
  const lockedEntries: SkillPolicyEntry[] = [];
  if (agent) lockedEntries.push(...policyEntriesFor(policy, { agent }));
  if (channel) lockedEntries.push(...policyEntriesFor(policy, { channel }));
  for (const entry of lockedEntries) {
    const builtin = builtins.get(entry.skillId);
    if (!builtin) continue;
    put({
      id: builtin.id,
      name: builtin.name,
      description: builtin.description,
      body: builtin.body,
      pinnedSummary: builtin.pinnedSummary ?? builtin.description,
      source: "catalog",
      origin: "platform",
      locked: entry.locked,
      noteZh: entry.noteZh,
    });
  }

  // installed：全部候选，按「平台 → 频道 → Agent」再按插入顺序稳定排列。
  const installed: EffectiveSkill[] = [...candidates.values()]
    .sort((a, b) => ORIGIN_RANK[b.origin] - ORIGIN_RANK[a.origin])
    .map((candidate) => materialize(candidate, 7, false));

  const byId = new Map(installed.map((skill) => [skill.id, skill]));
  const pinned: EffectiveSkill[] = [];
  const collected = new Set<string>();
  const collect = (id: string, tier: 1 | 2 | 3) => {
    if (collected.has(id)) return;
    const base = byId.get(id);
    if (!base) return; // 只收 installed 中存在的 id
    collected.add(id);
    pinned.push(materialize(base, tier, true));
  };

  // tier 1：策略 pinned 条目，保持策略声明顺序。
  for (const entry of lockedEntries) {
    if (entry.pinned) collect(entry.skillId, 1);
  }
  // tier 2：频道常驻。
  for (const id of channel?.pinnedSkillIds ?? []) collect(id, 2);
  // tier 3：Agent 常驻。
  for (const id of agent?.pinnedSkillIds ?? []) collect(id, 3);

  return { installed, pinned };
}

function materialize(
  candidate: Candidate,
  tier: EffectiveSkill["tier"],
  pinned: boolean,
): EffectiveSkill {
  return {
    id: candidate.id,
    name: candidate.name,
    description: candidate.description,
    body: candidate.body,
    pinnedSummary: candidate.pinnedSummary,
    source: candidate.source,
    origin: candidate.origin,
    locked: candidate.locked,
    pinned,
    tier,
    estTokens: estimateTokens(candidate.body),
    ...(candidate.noteZh ? { noteZh: candidate.noteZh } : {}),
  };
}

/** 写入前做剔除所需的最小形状：一份 agent-space 快照（含技能库）与可选频道。 */
interface PinnableState {
  agents?: ResolvableAgent[];
  skillLibrary?: SkillSpace["skillLibrary"];
  channel?: Channel;
}

export interface SanitizePinnedResult {
  /** 被剔除的 id（按剔除次数计）。 */
  removed: string[];
  /** 是否发生过剔除，用于响应回传 `sanitized: true`。 */
  sanitized: boolean;
}

/**
 * 写入前剔除越权常驻 id。
 *
 * 规则：Agent / 频道的 `pinnedSkillIds` 只保留「已生效技能」中存在的 id，且不能是
 * 平台锁定常驻（tier 1）的 id——tier 1 由策略决定，用户不该也不能把它写进自己的配置。
 * 已卸载 / 不存在的 id 一并去掉。容忍前端竞态：剔除而非报错。
 *
 * 就地改写 `pinnedSkillIds`，返回剔除结果。
 */
export function sanitizePinned(state: PinnableState, policy: SkillPolicy): SanitizePinnedResult {
  const removed: string[] = [];
  const space = state as unknown as SkillSpace;

  for (const agent of state.agents ?? []) {
    const ids = agent.pinnedSkillIds;
    if (!ids?.length) continue;
    const { installed, pinned } = resolveEffectiveSkills({ space, policy, agent });
    const allowed = allowedPinnedIds(installed, pinned);
    for (const id of ids) if (!allowed.has(id)) removed.push(id);
    agent.pinnedSkillIds = ids.filter((id) => allowed.has(id));
  }

  const channel = state.channel;
  const channelIds = channel?.pinnedSkillIds;
  if (channel && channelIds?.length) {
    const { installed, pinned } = resolveEffectiveSkills({ space, policy, channel });
    const allowed = allowedPinnedIds(installed, pinned);
    for (const id of channelIds) if (!allowed.has(id)) removed.push(id);
    channel.pinnedSkillIds = channelIds.filter((id) => allowed.has(id));
  }

  return { removed, sanitized: removed.length > 0 };
}

/** 可被用户写入 `pinnedSkillIds` 的 id：已安装，且不是平台锁定常驻（tier 1）。 */
function allowedPinnedIds(installed: readonly EffectiveSkill[], pinned: readonly EffectiveSkill[]) {
  const tier1 = new Set(pinned.filter((skill) => skill.tier === 1).map((skill) => skill.id));
  return new Set(installed.filter((skill) => !tier1.has(skill.id)).map((skill) => skill.id));
}
