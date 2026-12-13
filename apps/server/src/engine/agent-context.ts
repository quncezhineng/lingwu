import type { AgentIdentity } from "../../../../packages/domain/src/agent.ts";
import type { Channel } from "../../../../packages/domain/src/channel.ts";
import type { PersistedAgentSpace } from "../agent-space.ts";

/**
 * 提示词构建所需的上下文读取入口。
 *
 * 单聊、频道、后台任务、编排子任务原本各自读 Agent 空间、账户身份和频道，
 * 读法不一致（有的按 threadId，有的按 agentId，有的读了频道却不读身份）。
 * 这里收敛成一个函数：**调用点只声明它知道什么**，由本模块补齐其余上下文。
 */

/** 落库的 Agent 记录（`agentSpaceSchema.agents[]` 的一项）。 */
export type StoredAgent = PersistedAgentSpace["agents"][number];

/** 只用到 `get` 的最小读取面；便于测试注入假库，也兼容真实 `Store`。 */
export interface ContextReader {
  get: <T = Record<string, unknown>>(owner: string, kind: string, id: string) => Promise<T | null>;
}

export interface PromptContext {
  owner: string;
  space: PersistedAgentSpace | null;
  identity: AgentIdentity | null;
  /** 由 threadId 或 agentId 解析出的 Agent。 */
  agent?: StoredAgent;
  /** 由 channelId 解析出的频道；不存在时为 undefined。 */
  channel?: Channel;
}

/** 只依赖 agents 的最小形状，单聊的技能空间与完整 Agent 空间都能传入。 */
type AgentSpaceLike = { agents?: readonly { id?: string; threadId: string }[] };

/**
 * 线程所属 Agent。
 *
 * 对话线程就是 Agent 自己的线程；平台线程 id 还没回写时仍属于系统 Agent，
 * 或者（只有一个 Agent 时）属于那唯一的 Agent。
 */
export function agentForThread<T extends { id?: string; threadId: string }>(
  space: AgentSpaceLike | null | undefined,
  threadId: string | null | undefined,
): T | undefined {
  const agents = (space?.agents ?? []) as readonly T[];
  const id = threadId?.trim();
  if (id) {
    const match = agents.find((item) => item.threadId === id);
    if (match) return match;
  }
  return (
    (agents.find((item) => item.id === "system-agent") as T | undefined) ??
    (agents.length === 1 ? agents[0] : undefined)
  );
}

/** 按 Agent id 精确查找。 */
export function agentById(
  space: AgentSpaceLike | null | undefined,
  agentId: string | null | undefined,
): StoredAgent | undefined {
  const id = agentId?.trim();
  if (!id) return undefined;
  return (space?.agents ?? []).find((agent) => agent.id === id) as StoredAgent | undefined;
}

/**
 * 并发读取 Agent 空间、账户身份、频道，再解析出目标 Agent。
 *
 * - `agentId` 优先（频道成员、按 id 定向）；
 * - 否则按 `threadId` 走 `agentForThread`（单聊、后台任务）。
 */
export async function loadPromptContext(input: {
  db: ContextReader;
  owner: string;
  threadId?: string | null;
  agentId?: string;
  channelId?: string;
}): Promise<PromptContext> {
  const { db, owner } = input;
  const [space, identity, channel] = await Promise.all([
    db.get<PersistedAgentSpace & { id: string }>(owner, "agent-settings", "space"),
    db.get<AgentIdentity>(owner, "agent-settings", "identity"),
    input.channelId
      ? db.get<Channel>(owner, "channels", input.channelId)
      : Promise.resolve<Channel | null>(null),
  ]);
  const agent = input.agentId
    ? agentById(space, input.agentId)
    : agentForThread<StoredAgent>(space, input.threadId);
  return {
    owner,
    space: space ?? null,
    identity: identity ?? null,
    agent,
    channel: channel ?? undefined,
  };
}
