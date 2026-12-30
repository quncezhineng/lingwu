import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { type Channel, DEFAULT_CHANNEL_AVATAR } from "../../../packages/domain/src/channel.ts";
import { agentSpaceSchema, type PersistedAgentSpace, type StoredAgent } from "./agent-space.ts";
import type { Store } from "./db.ts";

const normalizedName = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();

export const createAgentToolInputSchema = z.object({
  name: z.string().trim().min(1).max(20).describe("Display name of the new Agent"),
  role: z
    .string()
    .trim()
    .min(1)
    .max(50)
    .optional()
    .describe("Short professional role; infer a useful default when omitted"),
  persona: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .optional()
    .describe("Working style and responsibilities"),
  instructions: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe("Standing instructions supplied by the user"),
});

export const createTeamChannelToolInputSchema = z.object({
  name: z.string().trim().min(1).max(60).describe("Name of the new team channel"),
  members: z
    .array(z.string().trim().min(1).max(128))
    .min(2)
    .max(10)
    .describe("Existing Agent names or IDs. Duplicate names must be resolved with IDs."),
  description: z.string().trim().max(500).optional(),
  instructions: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe("Shared collaboration instructions for the channel"),
  leader: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe("Optional leader name or ID; defaults to the first member"),
});

export type CreateAgentToolInput = z.infer<typeof createAgentToolInputSchema>;
export type CreateTeamChannelToolInput = z.infer<typeof createTeamChannelToolInputSchema>;

export type AgentSummary = Pick<StoredAgent, "id" | "threadId" | "name" | "role" | "system">;

const summarize = (agent: StoredAgent): AgentSummary => ({
  id: agent.id,
  threadId: agent.threadId,
  name: agent.name,
  role: agent.role,
  system: agent.system,
});

function initialSpace(threadId: string, now: string): PersistedAgentSpace {
  return {
    version: 1,
    currentAgentId: "system-agent",
    agents: [
      {
        id: "system-agent",
        threadId,
        template: "general",
        name: "小悟",
        role: "系统智能体",
        persona: "帮助用户创建和编排智能体，并把其他工作交给合适的工具完成。",
        avatar: "orb",
        system: true,
        threadExists: true,
        createdAt: now,
        skills: [],
        customSkills: [],
      },
    ],
    preferences: { name: "", risk: "", markets: [], areas: [], goal: "", horizon: "" },
    onboardingDone: false,
    onboardingStep: 0,
  };
}

function newAgent(input: CreateAgentToolInput, now: string): StoredAgent {
  const role = input.role?.trim() || "自定义专业助理";
  const persona =
    input.persona?.trim() ||
    `你是${input.name}，一名${role}。围绕用户目标完成专业分析与协作，清晰说明依据、不确定性和下一步。`;
  const avatars = ["orb", "bloom", "moon", "planet", "cat"] as const;
  const score = [...input.name].reduce((total, char) => total + (char.codePointAt(0) ?? 0), 0);
  return {
    id: `agent-${randomUUID()}`,
    threadId: randomUUID(),
    template: "custom",
    name: input.name,
    role,
    persona,
    avatar: avatars[score % avatars.length],
    ...(input.instructions?.trim() ? { instructions: input.instructions.trim() } : {}),
    system: false,
    threadExists: false,
    createdAt: now,
    skills: [],
    customSkills: [],
  };
}

function existingNamedAgent(space: PersistedAgentSpace, name: string): StoredAgent | undefined {
  const key = normalizedName(name);
  if (space.agents.some((agent) => agent.system && normalizedName(agent.name) === key)) {
    throw new Error(`“${name}”是系统智能体的名称，请为新智能体换一个名称。`);
  }
  const matches = space.agents.filter(
    (agent) => !agent.system && normalizedName(agent.name) === key,
  );
  if (matches.length > 1) {
    throw new Error(`已有多个名为“${name}”的智能体，请先整理重名成员。`);
  }
  return matches[0];
}

/**
 * Create a durable custom Agent for the system Agent's conversation tool.
 * Name matching makes model retries idempotent. CAS retries preserve unrelated
 * edits that land in the same agent-space record while this call is running.
 */
export async function createAgentInSpace(
  db: Store,
  owner: string,
  rawInput: CreateAgentToolInput,
  systemThreadId: string,
): Promise<{ created: boolean; agent: AgentSummary }> {
  const input = createAgentToolInputSchema.parse(rawInput);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const saved = await db.get<PersistedAgentSpace & { id: string }>(
      owner,
      "agent-settings",
      "space",
    );
    const now = new Date().toISOString();
    if (!saved) {
      const base = initialSpace(systemThreadId, now);
      const agent = newAgent(input, now);
      const state = agentSpaceSchema.parse({ ...base, agents: [...base.agents, agent] });
      const inserted = await db.insertIfAbsent(owner, "agent-settings", {
        id: "space",
        ...state,
      });
      if (inserted) return { created: true, agent: summarize(agent) };
      continue;
    }

    const { id: _id, ...state } = saved;
    const existing = existingNamedAgent(state, input.name);
    if (existing) return { created: false, agent: summarize(existing) };
    if (state.agents.length >= 20) {
      throw new Error("智能体数量已达到 20 个上限，请先删除不再需要的智能体。");
    }
    const agent = newAgent(input, now);
    const agents = [...state.agents, agent];
    agentSpaceSchema.parse({ ...state, agents });
    const updated = await db.compareAndSwap(
      owner,
      "agent-settings",
      "space",
      { agents: state.agents },
      { agents },
    );
    if (updated) return { created: true, agent: summarize(agent) };
  }
  throw new Error("智能体空间正在被其他操作更新，请重试创建。");
}

export async function listAgentsInSpace(
  db: Store,
  owner: string,
): Promise<{ agents: AgentSummary[]; count: number; limit: number }> {
  const space = await db.get<PersistedAgentSpace>(owner, "agent-settings", "space");
  const agents = (space?.agents ?? []).map(summarize);
  return { agents, count: agents.length, limit: 20 };
}

function resolveMember(space: PersistedAgentSpace, reference: string): StoredAgent {
  const target = reference.trim();
  const byId = space.agents.find((agent) => agent.id === target || agent.threadId === target);
  if (byId) return byId;
  const key = normalizedName(target);
  const matches = space.agents.filter((agent) => normalizedName(agent.name) === key);
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length > 1) {
    throw new Error(`有多个智能体名为“${target}”，请改用 list_agents 返回的 ID 指定成员。`);
  }
  throw new Error(`未找到智能体“${target}”。请先创建它，或使用 list_agents 查看现有成员。`);
}

function teamChannelId(owner: string, name: string, agentIds: readonly string[]) {
  const digest = createHash("sha256")
    .update(JSON.stringify([owner, normalizedName(name), [...agentIds].sort()]))
    .digest("hex")
    .slice(0, 32);
  return `team-${digest}`;
}

/** Create the persistent Channel that the existing multi-Agent chat already uses. */
export async function createTeamChannelInSpace(
  db: Store,
  owner: string,
  rawInput: CreateTeamChannelToolInput,
): Promise<{ created: boolean; channel: Channel; members: AgentSummary[] }> {
  const input = createTeamChannelToolInputSchema.parse(rawInput);
  const space = await db.get<PersistedAgentSpace>(owner, "agent-settings", "space");
  if (!space) throw new Error("智能体空间尚未初始化，请先创建至少两名智能体。");

  const members: StoredAgent[] = [];
  for (const reference of input.members) {
    const member = resolveMember(space, reference);
    if (!members.some((candidate) => candidate.id === member.id)) members.push(member);
  }
  if (members.length < 2) throw new Error("团队频道至少需要两名不同的智能体成员。");

  let leader = members[0];
  if (input.leader) {
    const resolved = resolveMember(space, input.leader);
    leader = members.find((member) => member.id === resolved.id) ?? leader;
    if (leader.id !== resolved.id) throw new Error("组长必须是团队频道的成员之一。");
  }

  const agentIds = members.map((member) => member.id);
  const id = teamChannelId(owner, input.name, agentIds);
  const previous = await db.get<Channel>(owner, "channels", id);
  if (previous) return { created: false, channel: previous, members: members.map(summarize) };

  const now = new Date().toISOString();
  const channel: Channel = {
    id,
    name: input.name,
    agentIds,
    ...(input.description ? { description: input.description } : {}),
    avatar: DEFAULT_CHANNEL_AVATAR,
    instructions:
      input.instructions ||
      "根据成员各自的角色分工协作，相互补充并减少重复；结论应说明依据与不确定性。",
    installedSkills: [],
    skillRefs: [],
    leaderId: leader?.id,
    createdAt: now,
    updatedAt: now,
  };
  const inserted = await db.insertIfAbsent(owner, "channels", channel);
  if (inserted) return { created: true, channel, members: members.map(summarize) };
  const existing = await db.get<Channel>(owner, "channels", id);
  if (!existing) throw new Error("团队频道创建后无法读取，请重试。");
  return { created: false, channel: existing, members: members.map(summarize) };
}
