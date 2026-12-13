import { Hono } from "hono";
import {
  type EffectiveSkillsResponse,
  type EffectiveSkillView,
  PINNED_LIMIT_AGENT,
  PINNED_LIMIT_CHANNEL,
  type PinnedPreviewResponse,
  type PinnedPreviewSection,
} from "../../../../packages/domain/src/skills.ts";
import { type Config, defaultPinnedFullMax, defaultPromptPinnedBudget } from "../config.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
import { agentById, loadPromptContext } from "./agent-context.ts";
import { type EffectiveSkill, resolveEffectiveSkills } from "./pinned-skills.ts";
import { type PromptMode, pinnedSection, renderPinnedTrailer } from "./prompt-builder.ts";
import { loadSkillPolicy } from "./skill-policy.ts";
import { estimateTokens } from "./token-estimate.ts";

/**
 * 常驻技能的只读接口（设计 §6）。
 *
 * 三条路由都只服务「界面展示」：生效技能清单、平台策略、常驻段预览。真正的注入在
 * `conversation.ts` / `channel-chat.ts` / `model.ts` 的构建器里完成，这里通过复用
 * `resolveEffectiveSkills` 与 `renderPinnedTrailer` 保证「看到的」与「注进去的」一致。
 *
 * 灰度关闭（`config.pinnedSkills === false`）时整组接口返回 404，前端据此隐藏入口。
 */
export function skillRoutes(deps: {
  db: Store;
  config: Config;
}): Hono<{ Variables: { owner: string } }> {
  const { db, config } = deps;
  const app = new Hono<{ Variables: { owner: string } }>();

  // 关闭态直接 404：与「路由不存在」对外不可区分，避免暴露灰度状态。
  const assertEnabled = () => {
    if (config.pinnedSkills === false) throw new AppError("Pinned skills are disabled", 404);
  };

  const perSkillFullMax = config.pinnedFullMax ?? defaultPinnedFullMax;
  const pinnedBudget = config.promptPinnedBudget ?? defaultPromptPinnedBudget;

  /**
   * 解析 `agentId` / `channelId`：至少一个、且都属于当前 owner，否则 404。
   *
   * owner 由登录态决定，越权 id（别的账户的 Agent / 频道）在这里读不到，自然 404。
   * 只传 `channelId` 时不隐式回退到系统 Agent——频道视角只看频道自身，避免把系统
   * Agent 的平台锁定条目算进频道。
   */
  const resolveTargets = async (owner: string, agentId?: string, channelId?: string) => {
    if (!agentId && !channelId) throw new AppError("agentId or channelId is required", 404);
    const ctx = await loadPromptContext({
      db,
      owner,
      ...(agentId ? { agentId } : {}),
      ...(channelId ? { channelId } : {}),
    });
    if (agentId && !ctx.agent) throw new AppError("Agent not found", 404);
    if (channelId && !ctx.channel) throw new AppError("Channel not found", 404);
    // `loadPromptContext` 在没给 agentId 时会回退到系统 Agent，这里只在显式请求时采信。
    return { space: ctx.space, channel: ctx.channel, agent: agentId ? ctx.agent : undefined };
  };

  /** 一份常驻集合实际占用的 token（与实际注入同一函数与预算）。 */
  const usageTokens = (pinned: readonly EffectiveSkill[]) =>
    renderPinnedTrailer(pinned, {
      mode: "channel-reply",
      perSkillFullMax,
      budget: pinnedBudget,
    }).tokens;

  /** 服务端内部结构 → 前端视图：隐藏正文与 tier，只留展示所需字段。 */
  const toView = (skill: EffectiveSkill): EffectiveSkillView => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    origin: skill.origin,
    locked: skill.locked,
    pinned: skill.pinned,
    // 常驻项按「单份预算」定注入模式；未常驻为按需。
    mode: skill.pinned ? (skill.estTokens <= perSkillFullMax ? "full" : "summary") : "on-demand",
    estTokens: skill.pinned ? skill.estTokens : 0,
    ...(skill.locked && skill.noteZh ? { noteZh: skill.noteZh } : {}),
  });

  app.get("/skills/effective", async (c) => {
    assertEnabled();
    const owner = c.get("owner");
    const agentId = c.req.query("agentId")?.trim() || undefined;
    const channelId = c.req.query("channelId")?.trim() || undefined;
    const ctx = await resolveTargets(owner, agentId, channelId);
    const policy = await loadSkillPolicy(db);
    const { installed, pinned } = resolveEffectiveSkills({
      space: ctx.space,
      policy,
      ...(ctx.agent ? { agent: ctx.agent } : {}),
      ...(ctx.channel ? { channel: ctx.channel } : {}),
    });

    // 展示顺序：锁定常驻（tier 1，策略声明顺序）→ 用户常驻（tier 2/3，pinnedSkillIds 顺序）→ 其余。
    const pinnedIds = new Set(pinned.map((skill) => skill.id));
    const pinnedUser = pinned.filter((skill) => skill.tier !== 1);
    const ordered = [
      ...pinned.filter((skill) => skill.tier === 1),
      ...pinnedUser,
      ...installed.filter((skill) => !pinnedIds.has(skill.id)),
    ];

    // 频道的实际占用取「平台 + 频道 + 各成员自带」合并后最大的一位成员：
    // 频道里每人一轮注入量不同，界面按最坏情况给出预算占用。
    let usedTokens = usageTokens(pinned);
    if (ctx.channel) {
      for (const memberId of ctx.channel.agentIds ?? []) {
        const member = agentById(ctx.space, memberId);
        if (!member) continue;
        const merged = resolveEffectiveSkills({
          space: ctx.space,
          policy,
          agent: member,
          channel: ctx.channel,
        }).pinned;
        usedTokens = Math.max(usedTokens, usageTokens(merged));
      }
    }

    const response: EffectiveSkillsResponse = {
      ...(agentId ? { agentId } : {}),
      ...(channelId ? { channelId } : {}),
      limit: channelId ? PINNED_LIMIT_CHANNEL : PINNED_LIMIT_AGENT,
      userPinnedCount: pinnedUser.length,
      budget: { pinnedTokens: pinnedBudget, usedTokens },
      skills: ordered.map(toView),
    };
    return c.json(response);
  });

  app.get("/skills/pinned-preview", async (c) => {
    assertEnabled();
    const owner = c.get("owner");
    const agentId = c.req.query("agentId")?.trim() || undefined;
    const channelId = c.req.query("channelId")?.trim() || undefined;
    const rawMode = c.req.query("mode")?.trim() || "reply";
    if (rawMode !== "reply" && rawMode !== "assign") throw new AppError("Invalid mode", 422);
    const ctx = await resolveTargets(owner, agentId, channelId);
    const policy = await loadSkillPolicy(db);
    const { pinned } = resolveEffectiveSkills({
      space: ctx.space,
      policy,
      ...(ctx.agent ? { agent: ctx.agent } : {}),
      ...(ctx.channel ? { channel: ctx.channel } : {}),
    });

    const mode: PromptMode = rawMode === "assign" ? "channel-assign" : "channel-reply";
    const trailer = renderPinnedTrailer(pinned, { mode, perSkillFullMax, budget: pinnedBudget });
    const byId = new Map(pinned.map((skill) => [skill.id, skill]));
    const withHint = mode !== "channel-assign";
    const sections: PinnedPreviewSection[] = [];
    for (const entry of trailer.entries) {
      const skill = byId.get(entry.id);
      if (!skill) continue;
      sections.push({
        id: skill.id,
        name: skill.name,
        origin: skill.origin,
        locked: skill.locked,
        mode: entry.mode,
        // 与注入同一函数渲染单份分段，token 才和总账对得上。
        tokens: estimateTokens(pinnedSection(skill, entry.mode, withHint)),
      });
    }
    const response: PinnedPreviewResponse = {
      text: trailer.text,
      tokens: trailer.tokens,
      sections,
    };
    return c.json(response);
  });

  app.get("/skill-policy", async (c) => {
    assertEnabled();
    const policy = await loadSkillPolicy(db);
    return c.json({
      version: policy.version,
      // 去掉服务端内部字段，只留界面展示「平台配置」所需的内容。
      entries: policy.entries.map((entry) => ({
        skillId: entry.skillId,
        pinned: entry.pinned,
        noteZh: entry.noteZh,
        targets: entry.targets,
      })),
    });
  });

  return app;
}
