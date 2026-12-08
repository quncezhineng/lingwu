import type { AgentMemory, AgentMemoryV2 } from "../../../packages/domain/src/agent";

/** 记忆归属缺省键：没有 agentId 的旧数据归到这里，与写入 / 召回口径一致。 */
export const DEFAULT_MEMORY_OWNER = "default";

/**
 * 记忆归属来源（智能体 / 频道）已不存在时的兜底分组键。
 * 删除 Agent 后它积累的记忆仍留在全局记忆里，只是改归到这个分组，不会凭空消失。
 */
export const UNASSIGNED_MEMORY_OWNER = "unassigned";

/** 记忆归属的 owner id：缺省 / 空白统一归到 default。 */
export function memoryAgentId(memory: AgentMemory): string {
  return ((memory as AgentMemoryV2).agentId ?? "").trim() || DEFAULT_MEMORY_OWNER;
}

/**
 * 归属 owner id → 分组键：智能体 / 频道仍存在时保留原 id；
 * 指向已删除智能体（或其它已不存在的来源）的记忆统一并入「未归属」，
 * 这样记忆页的分类里不会出现裸 uuid，删除 Agent 也不会带走它的记忆。
 */
export function memoryOwnerKey(ownerId: string, knownOwnerIds: ReadonlySet<string>): string {
  if (ownerId === DEFAULT_MEMORY_OWNER) return DEFAULT_MEMORY_OWNER;
  return knownOwnerIds.has(ownerId) ? ownerId : UNASSIGNED_MEMORY_OWNER;
}

/** 记忆页顶部的一个归属分类（归属分组键 + 记忆条数）。 */
export interface MemoryOwnerGroup {
  id: string;
  count: number;
}

/**
 * 按归属分组并计数。「未归属」是兜底分组，固定排在最后
 * （与资料库未归属分组的口径一致），其余保持原有出现顺序。
 */
export function groupMemoryOwners(
  memories: readonly AgentMemory[],
  knownOwnerIds: ReadonlySet<string>,
): MemoryOwnerGroup[] {
  const counts = new Map<string, number>();
  for (const memory of memories) {
    const key = memoryOwnerKey(memoryAgentId(memory), knownOwnerIds);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ id, count }))
    .sort(
      (a, b) => Number(a.id === UNASSIGNED_MEMORY_OWNER) - Number(b.id === UNASSIGNED_MEMORY_OWNER),
    );
}
