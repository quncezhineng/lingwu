/**
 * 全局使用计数：技能「被使用」、连接器「被调用」、智能体「被导入」的次数。
 *
 * 计数是跨账号的全局累计（市场卡片右上角「N 次使用 / N 次导入」），落在
 * `usage_counters` 表里，计数键按「类别:标识」约定，三个类别各自独立命名空间，
 * 避免同名 id 互相覆盖：
 * - `skill:<技能 id>`：模型调用 use_skill 读到该方法时 +1；
 * - `connector:<slug>`：invokeConnection 成功调用某个连接器工具时 +1；
 * - `agent:<市场条目 key>`：用户在智能体市场导入（复制）该智能体时 +1。
 */
import type { Store } from "./db.ts";
import { backgroundFailure } from "./log.ts";

const SKILL = "skill";
const CONNECTOR = "connector";
const AGENT = "agent";

/** 计数失败绝不能影响主流程（技能读取 / 连接器调用 / 智能体导入），只记后台日志。 */
async function bump(db: Store, prefix: string, id: string): Promise<void> {
  const key = id.trim();
  if (!key) return;
  try {
    await db.bumpCounter(`${prefix}:${key}`);
  } catch (error) {
    backgroundFailure("usage-counter", error);
  }
}

/** 记录一次技能使用（模型读取该方法）。 */
export function recordSkillUsage(db: Store, skillId: string): Promise<void> {
  return bump(db, SKILL, skillId);
}

/** 记录一次连接器使用（成功调用其工具）。 */
export function recordConnectorUsage(db: Store, slug: string): Promise<void> {
  return bump(db, CONNECTOR, slug);
}

/** 记录一次智能体导入（用户从市场复制该智能体）。 */
export function recordAgentImport(db: Store, key: string): Promise<void> {
  return bump(db, AGENT, key);
}

export type UsageCounters = {
  /** 技能 id → 使用次数。 */
  skills: Record<string, number>;
  /** 连接器 slug → 使用次数。 */
  connectors: Record<string, number>;
  /** 市场条目 key → 导入次数。 */
  agents: Record<string, number>;
};

/** 读取全部计数，按类别拆好返回给前端（一次的读接口即可覆盖三处卡片）。 */
export async function readUsageCounters(db: Store): Promise<UsageCounters> {
  const rows = await db.readCounters();
  const counters: UsageCounters = { skills: {}, connectors: {}, agents: {} };
  for (const [key, count] of Object.entries(rows)) {
    const separator = key.indexOf(":");
    if (separator < 0) continue;
    const prefix = key.slice(0, separator);
    const id = key.slice(separator + 1);
    if (prefix === SKILL) counters.skills[id] = count;
    else if (prefix === CONNECTOR) counters.connectors[id] = count;
    else if (prefix === AGENT) counters.agents[id] = count;
  }
  return counters;
}
