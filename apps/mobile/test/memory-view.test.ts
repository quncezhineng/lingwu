import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMemory, AgentMemoryV2 } from "../../../packages/domain/src/agent.ts";
import {
  DEFAULT_MEMORY_OWNER,
  groupMemoryOwners,
  memoryAgentId,
  memoryOwnerKey,
  UNASSIGNED_MEMORY_OWNER,
} from "../src/memory-view.ts";

function memory(id: string, agentId?: string): AgentMemoryV2 {
  const base: AgentMemory = {
    id,
    text: id,
    source: "You",
    category: "关注领域",
    createdAt: "2026-12-08T02:00:00.000Z",
  };
  return { ...base, agentId: agentId ?? "", kind: "fact" };
}

const agents = new Set(["system-agent", "agent-a"]);

test("memoryAgentId falls back to the default owner for legacy memories", () => {
  assert.equal(memoryAgentId(memory("legacy")), DEFAULT_MEMORY_OWNER);
  assert.equal(memoryAgentId(memory("blank", "   ")), DEFAULT_MEMORY_OWNER);
  assert.equal(memoryAgentId(memory("owned", "agent-a")), "agent-a");
});

test("memories of a deleted agent stay in the list and group under 未归属", () => {
  const memories = [
    memory("kept-1", "agent-a"),
    memory("orphan-1", "deleted-agent"),
    memory("account-1"),
    memory("orphan-2", "deleted-agent"),
  ];
  const groups = groupMemoryOwners(memories, agents);

  // 记忆一条都不会丢：分组条数之和等于原始条数。
  assert.equal(
    groups.reduce((total, group) => total + group.count, 0),
    memories.length,
  );
  assert.deepEqual(groups, [
    { id: "agent-a", count: 1 },
    { id: DEFAULT_MEMORY_OWNER, count: 1 },
    { id: UNASSIGNED_MEMORY_OWNER, count: 2 },
  ]);
});

test("multiple deleted agents collapse into a single 未归属 group sorted last", () => {
  const groups = groupMemoryOwners(
    [memory("orphan-1", "deleted-a"), memory("orphan-2", "deleted-b"), memory("kept", "agent-a")],
    agents,
  );
  assert.deepEqual(groups, [
    { id: "agent-a", count: 1 },
    { id: UNASSIGNED_MEMORY_OWNER, count: 2 },
  ]);
});

test("known owners keep their own id so agents and channels stay separated", () => {
  const known = new Set(["agent-a", "channel-1"]);
  assert.equal(memoryOwnerKey("agent-a", known), "agent-a");
  assert.equal(memoryOwnerKey("channel-1", known), "channel-1");
  assert.equal(memoryOwnerKey(DEFAULT_MEMORY_OWNER, known), DEFAULT_MEMORY_OWNER);
  assert.equal(memoryOwnerKey("channel-2", known), UNASSIGNED_MEMORY_OWNER);
});
