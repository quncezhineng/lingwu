import { z } from "zod";
import { backgroundFailure } from "../log.ts";
import type { BuiltinSkill } from "./bot-skills.ts";
import { estimateTokens } from "./token-estimate.ts";

/**
 * 平台技能策略。
 *
 * 锁定（locked）与预装常驻（pinned）不属于用户数据：它们是「运行时叠加」，
 * 只在这里声明，用户在 Agent / 频道里 PUT 什么都删不掉。平台改策略即时生效，
 * 无需给每个账户回写。
 *
 * 默认值随代码发布；运维可写 `("system","settings","skill-policy")` 整份覆盖，
 * 覆盖记录用同一 zod schema 校验，失败回落默认值并打错误日志。
 */

/** 策略条目的生效范围。 */
export type SkillPolicyTarget =
  | { kind: "system-agent" } // agents[].system === true
  | { kind: "agents"; marketSources: string[] } // 按导入来源
  | { kind: "all-agents" }
  | { kind: "all-channels" };

export interface SkillPolicyEntry {
  /** 只允许官方目录技能（skills/**​/SKILL.md），不允许用户技能库 id。 */
  skillId: string;
  /** 策略条目一律锁定；不锁定的预装仍走市场 installedSkills。 */
  locked: true;
  pinned: boolean;
  targets: SkillPolicyTarget[];
  /** 界面「为什么不能移除」的说明，≤80 字。 */
  noteZh: string;
}

export interface SkillPolicy {
  version: number;
  entries: SkillPolicyEntry[];
}

const targetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("system-agent") }).strict(),
  z
    .object({
      kind: z.literal("agents"),
      marketSources: z.array(z.string().min(1).max(120)).min(1),
    })
    .strict(),
  z.object({ kind: z.literal("all-agents") }).strict(),
  z.object({ kind: z.literal("all-channels") }).strict(),
]);

const entrySchema = z
  .object({
    skillId: z.string().trim().min(1).max(128),
    locked: z.literal(true),
    pinned: z.boolean(),
    targets: z.array(targetSchema).min(1).max(20),
    noteZh: z.string().max(80),
  })
  .strict();

export const skillPolicySchema: z.ZodType<SkillPolicy> = z
  .object({
    version: z.number().int().min(1),
    entries: z.array(entrySchema).max(50),
  })
  .strict() as unknown as z.ZodType<SkillPolicy>;

/**
 * 默认平台策略。
 *
 * 默认不带任何平台锁定技能：锁定意味着强制安装、用户无法移除，只在确实需要
 * 「平台保证口径一致」时才启用（运维可写 `("system","settings","skill-policy")` 整份覆盖）。
 *
 * 内置市场 Agent（如「红利策略分析师」）的默认技能改走导入预置：导入时把技能
 * 预装并设为常驻，但归属用户自己，用户可自由取消常驻或卸载。
 */
export const DEFAULT_SKILL_POLICY: SkillPolicy = {
  version: 1,
  entries: [],
};

/** 策略覆盖的读取缓存：60 秒内不重复读库。 */
const CACHE_TTL_MS = 60_000;
let cache: { at: number; policy: SkillPolicy } | undefined;

/** records 行的存储键名（`Store.put` 用它做主键），不是策略字段。 */
const STORAGE_KEY = "id";

/**
 * 摘掉 records 行的存储键 `id`，只留策略正文交给 `.strict()` 校验。
 *
 * 覆盖记录由 `Store.put` 写入（见 `scripts/skill-policy.ts`），写出的 JSON 一定带 `id`；
 * 若整份交给 `.strict()`，合法覆盖会被判为「有多余字段」而静默回落默认策略。
 */
function withoutStorageKey(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const payload = { ...(raw as Record<string, unknown>) };
  delete payload[STORAGE_KEY];
  return payload;
}

/** 只用到 `get` 的最小读取面。 */
interface PolicyReader {
  get: <T = Record<string, unknown>>(owner: string, kind: string, id: string) => Promise<T | null>;
}

/** 读取当前平台策略：存在合法覆盖则用它，否则用默认值；60 s 内存缓存。 */
export async function loadSkillPolicy(
  db: PolicyReader,
  now: () => number = Date.now,
): Promise<SkillPolicy> {
  const at = now();
  if (cache && at - cache.at < CACHE_TTL_MS) return cache.policy;

  let policy = DEFAULT_SKILL_POLICY;
  const raw = await db.get<unknown>("system", "settings", "skill-policy");
  if (raw) {
    const parsed = skillPolicySchema.safeParse(withoutStorageKey(raw));
    if (parsed.success) policy = parsed.data;
    else backgroundFailure("skill-policy.override", parsed.error);
  }
  cache = { at, policy };
  return policy;
}

/** 测试用：清空缓存。 */
export function resetSkillPolicyCache() {
  cache = undefined;
}

/** 策略匹配只关心这两个字段，避免把整个 Agent 类型耦合进来。 */
type PolicyAgent = { system?: boolean; marketSource?: string };

/** 策略作用对象：一个 Agent 或一个频道（频道只需存在即视为命中 `all-channels`）。 */
export type SkillPolicySubject = { agent: PolicyAgent } | { channel: object };

function targetMatches(target: SkillPolicyTarget, subject: SkillPolicySubject): boolean {
  if ("channel" in subject) return target.kind === "all-channels";
  const agent = subject.agent;
  switch (target.kind) {
    case "system-agent":
      return agent.system === true;
    case "agents":
      return (
        typeof agent.marketSource === "string" && target.marketSources.includes(agent.marketSource)
      );
    case "all-agents":
      return true;
    default:
      return false;
  }
}

/** 某个 Agent 或频道命中的策略条目，保持 entries 声明顺序。 */
export function policyEntriesFor(
  policy: SkillPolicy,
  subject: SkillPolicySubject,
): SkillPolicyEntry[] {
  return policy.entries.filter((entry) =>
    entry.targets.some((target) => targetMatches(target, subject)),
  );
}

/**
 * 启动与 CI 调用：检查策略引用的技能是否齐全、正文是否适合常驻。
 *
 * 返回人类可读的错误列表（空数组表示通过）：
 * - 技能不存在；
 * - `pinned` 条目的技能缺 `pinned_ready`；
 * - `pinned` 条目正文估算 > 3,000 token；
 * - 同一目标下锁定常驻合计 > 4,000 token。
 */
export function lintSkillPolicy(
  policy: SkillPolicy,
  builtins: Map<string, BuiltinSkill>,
): string[] {
  const errors: string[] = [];
  const bodyTokens = new Map<string, number>();
  for (const entry of policy.entries) {
    const skill = builtins.get(entry.skillId);
    if (!skill) {
      errors.push(`skill-policy: skill "${entry.skillId}" is not in the catalog`);
      continue;
    }
    if (!entry.pinned) continue;
    if (skill.pinnedReady !== true)
      errors.push(`skill-policy: pinned skill "${entry.skillId}" is missing pinned_ready: true`);
    const tokens = bodyTokens.get(skill.id) ?? estimateTokens(skill.body);
    bodyTokens.set(skill.id, tokens);
    if (tokens > 3_000)
      errors.push(
        `skill-policy: pinned skill "${entry.skillId}" body is ${tokens} tokens (> 3000)`,
      );
  }

  // 每个目标各自累计锁定常驻总量，避免单次注入叠加超预算。
  const perTarget = new Map<string, { tokens: number; ids: Set<string> }>();
  for (const entry of policy.entries) {
    if (!entry.pinned) continue;
    const tokens = bodyTokens.get(entry.skillId);
    if (tokens === undefined) continue;
    for (const target of entry.targets) {
      const key = JSON.stringify(target);
      const bucket = perTarget.get(key) ?? { tokens: 0, ids: new Set<string>() };
      bucket.tokens += tokens;
      bucket.ids.add(entry.skillId);
      perTarget.set(key, bucket);
    }
  }
  for (const [key, bucket] of perTarget) {
    if (bucket.tokens > 4_000)
      errors.push(
        `skill-policy: target ${key} pins ${bucket.tokens} tokens (> 4000) via ${[...bucket.ids].join(", ")}`,
      );
  }
  return errors;
}
