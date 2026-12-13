/**
 * 常驻技能（pinned skill）前后端共享契约。
 *
 * 本文件只放「接口出入参」这类前后端都要用到的类型与常量；服务端内部的
 * `EffectiveSkill`（含正文、tier 等）留在 `apps/server/src/engine/pinned-skills.ts`，
 * 不下发到客户端，避免把技能正文和策略细节暴露给前端。
 *
 * 详见 `docs/技术方案-常驻技能-详细设计.md` §5.7 与 §6。
 */

/** 单个 Agent 可设置的用户常驻技能上限（不含平台锁定常驻项）。 */
export const PINNED_LIMIT_AGENT = 3;
/** 单个频道可设置的用户常驻技能上限（不含平台锁定常驻项）。 */
export const PINNED_LIMIT_CHANNEL = 3;

/** 常驻技能的来源：平台策略锁定、频道安装、Agent 安装。 */
export type SkillOrigin = "platform" | "channel" | "agent";

/** 常驻技能的注入模式：全文或要点（超单份预算时降级）。 */
export type PinnedMode = "full" | "summary";

/** `GET /api/skills/effective` 的单项。 */
export interface EffectiveSkillView {
  id: string;
  name: string;
  /** 清单用的一句话简介，≤180 字。 */
  description: string;
  /** platform = 平台策略锁定；channel/agent = 用户安装。 */
  origin: SkillOrigin;
  /** 锁定项用户不能卸载、不能取消常驻、不能改正文。 */
  locked: boolean;
  pinned: boolean;
  /** pinned 时的注入模式；未 pinned 为 "on-demand"。 */
  mode: PinnedMode | "on-demand";
  /** pinned 时为注入估算 token，否则 0。 */
  estTokens: number;
  /** locked 时平台给出的「为什么不能移除」说明。 */
  noteZh?: string;
  /** 技能是否携带子文件（references/、scripts/ 等，T23 起）。 */
  hasFiles?: boolean;
}

/** `GET /api/skills/effective` 的响应。 */
export interface EffectiveSkillsResponse {
  agentId?: string;
  channelId?: string;
  /** 用户常驻上限（不含锁定常驻）。 */
  limit: number;
  /** 用户常驻数量（不含锁定常驻）。 */
  userPinnedCount: number;
  budget: { pinnedTokens: number; usedTokens: number };
  /** 顺序：锁定常驻 → 用户常驻（按 pinnedSkillIds 顺序）→ 其余。 */
  skills: EffectiveSkillView[];
}

/** 常驻段的分段来源，供预览界面标注与着色。 */
export interface PinnedPreviewSection {
  id: string;
  name: string;
  origin: SkillOrigin;
  locked: boolean;
  mode: PinnedMode;
  tokens: number;
}

/** `GET /api/skills/pinned-preview` 的响应；`text` 与实际注入请求体中的常驻段逐字一致。 */
export interface PinnedPreviewResponse {
  text: string;
  tokens: number;
  sections: PinnedPreviewSection[];
}

/** 技能附带文件的引用（T23/T24）。 */
export interface SkillFileRef {
  path: string;
  size: number;
  sha256: string;
  kind: "reference" | "script" | "asset";
  mime: string;
}
