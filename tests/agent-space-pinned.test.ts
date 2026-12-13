import assert from "node:assert/strict";
import test from "node:test";
import {
  applySkillEdits,
  channelPinnedPatch,
  collapseSkillEdits,
  normalizeAgentSpace,
  reorderPinnedSkills,
  setCatalogSkillInstalled,
  setLibrarySkillRef,
  setSkillPinned,
} from "../apps/mobile/src/agent-space-model.ts";
import type { Channel } from "../packages/domain/src/channel.ts";
import { PINNED_LIMIT_AGENT, PINNED_LIMIT_CHANNEL } from "../packages/domain/src/skills.ts";

const MAIN_THREAD = "main-thread";
const AGENT_ID = "agent-1";

/** 造一个只含单个非系统 Agent 的空间，作为常驻纯函数的输入。 */
function space(pinnedSkillIds?: string[], installedSkills: string[] = []) {
  return normalizeAgentSpace(
    {
      agents: [
        {
          id: AGENT_ID,
          name: "红利研究员",
          installedSkills,
          ...(pinnedSkillIds ? { pinnedSkillIds } : {}),
        },
      ],
    },
    MAIN_THREAD,
  );
}

function pinnedOf(state: ReturnType<typeof space>) {
  return state.agents.find((agent) => agent.id === AGENT_ID)?.pinnedSkillIds;
}

test("setSkillPinned adds, removes and is idempotent", () => {
  const base = space(undefined, ["skill-a", "skill-b"]);

  const added = setSkillPinned(base, AGENT_ID, "skill-a", true);
  assert.deepEqual(pinnedOf(added), ["skill-a"]);

  // 幂等：重复加入不产生变化，返回原 state（引用相等）。
  assert.equal(setSkillPinned(added, AGENT_ID, "skill-a", true), added);

  const removed = setSkillPinned(added, AGENT_ID, "skill-a", false);
  assert.deepEqual(pinnedOf(removed), []);
  // 幂等：再次取消同样返回原 state。
  assert.equal(setSkillPinned(removed, AGENT_ID, "skill-a", false), removed);
});

test("setSkillPinned refuses to exceed the per-agent limit", () => {
  const full = ["skill-1", "skill-2", "skill-3"];
  assert.equal(full.length, PINNED_LIMIT_AGENT);
  const base = space(full, full);

  // 已达上限：加入第 4 个不生效，原样返回。
  const overflow = setSkillPinned(base, AGENT_ID, "skill-4", true);
  assert.equal(overflow, base);
  assert.deepEqual(pinnedOf(overflow), full);

  // 取消一个后又能加入。
  const freed = setSkillPinned(overflow, AGENT_ID, "skill-1", false);
  const readded = setSkillPinned(freed, AGENT_ID, "skill-4", true);
  assert.deepEqual(pinnedOf(readded), ["skill-2", "skill-3", "skill-4"]);
});

test("setSkillPinned ignores blank skill ids and unknown agents", () => {
  const base = space();
  assert.equal(setSkillPinned(base, AGENT_ID, "   ", true), base);
  assert.equal(setSkillPinned(base, "missing-agent", "skill-a", true), base);
});

test("uninstalling a catalog skill drops it from the pinned list", () => {
  const base = space(["skill-a", "skill-b"], ["skill-a", "skill-b"]);
  const next = setCatalogSkillInstalled(base, AGENT_ID, "skill-a", false);
  const agent = next.agents.find((item) => item.id === AGENT_ID);
  assert.deepEqual(agent?.installedSkills, ["skill-b"]);
  assert.deepEqual(agent?.pinnedSkillIds, ["skill-b"]);
});

test("unlinking a library skill drops it from the pinned list", () => {
  const base = normalizeAgentSpace(
    {
      agents: [{ id: AGENT_ID, name: "红利研究员", skillRefs: ["lib-1", "lib-2"] }],
      skillLibrary: [
        { id: "lib-1", name: "一", purpose: "", instructions: "x", outputFormat: "" },
        { id: "lib-2", name: "二", purpose: "", instructions: "y", outputFormat: "" },
      ],
    },
    MAIN_THREAD,
  );
  const pinned = setSkillPinned(base, AGENT_ID, "lib-1", true);
  assert.deepEqual(pinnedOf(pinned), ["lib-1"]);

  const unlinked = setLibrarySkillRef(pinned, AGENT_ID, "lib-1", false);
  const agent = unlinked.agents.find((item) => item.id === AGENT_ID);
  assert.deepEqual(agent?.skillRefs, ["lib-2"]);
  assert.deepEqual(agent?.pinnedSkillIds, []);
});

test("a no-op unlink still returns the original state", () => {
  const base = space(undefined, []);
  // skillRefs 与 pinnedSkillIds 都没变：保持引用相等，避免多余写入。
  assert.equal(setLibrarySkillRef(base, AGENT_ID, "lib-1", false), base);
});

test("reorderPinnedSkills reorders, dedupes and no-ops when unchanged", () => {
  const base = space(["a", "b", "c"]);
  const reordered = reorderPinnedSkills(base, AGENT_ID, ["c", "a", "b"]);
  assert.deepEqual(pinnedOf(reordered), ["c", "a", "b"]);

  // 顺序不变：返回原 state。
  assert.equal(reorderPinnedSkills(reordered, AGENT_ID, ["c", "a", "b"]), reordered);

  // 列表里出现未知 / 重复 id 时被忽略，且不会丢项（未列出的项按原序补回）。
  const tolerant = reorderPinnedSkills(base, AGENT_ID, ["b", "b", "unknown"]);
  assert.deepEqual(pinnedOf(tolerant), ["b", "a", "c"]);
});

test("normalizeAgent does not emit a pinnedSkillIds key when unset", () => {
  const state = space();
  const agent = state.agents.find((item) => item.id === AGENT_ID);
  assert.ok(agent);
  assert.equal("pinnedSkillIds" in agent, false);
});

test("normalizeAgent dedupes and trims user pinned ids to the limit", () => {
  const state = space(["a", "a", "b", "c", "d"]);
  assert.deepEqual(pinnedOf(state), ["a", "b", "c"]);
});

test("skill edits apply pin and reorder through the shared pipeline", () => {
  const base = space(["a", "b"]);
  const next = applySkillEdits(base, [
    { kind: "pin", agentId: AGENT_ID, skillId: "c", pinned: true },
    { kind: "reorder", agentId: AGENT_ID, orderedIds: ["c", "a", "b"] },
  ]);
  assert.deepEqual(pinnedOf(next), ["c", "a", "b"]);
});

test("collapseSkillEdits keeps only the latest edit per target", () => {
  const collapsed = collapseSkillEdits([
    { kind: "pin", agentId: AGENT_ID, skillId: "a", pinned: true },
    { kind: "pin", agentId: AGENT_ID, skillId: "a", pinned: false },
    { kind: "reorder", agentId: AGENT_ID, orderedIds: ["a"] },
    { kind: "reorder", agentId: AGENT_ID, orderedIds: ["b", "a"] },
  ]);
  assert.deepEqual(collapsed, [
    { kind: "pin", agentId: AGENT_ID, skillId: "a", pinned: false },
    { kind: "reorder", agentId: AGENT_ID, orderedIds: ["b", "a"] },
  ]);
});

test("channelPinnedPatch adds, removes and respects the channel limit", () => {
  const make = (ids?: string[]): Channel => ({
    id: "c1",
    name: "频道",
    agentIds: [],
    ...(ids ? { pinnedSkillIds: ids } : {}),
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  assert.deepEqual(channelPinnedPatch(make(), "skill-a", true).pinnedSkillIds, ["skill-a"]);
  // 幂等：已常驻再加不变。
  assert.deepEqual(channelPinnedPatch(make(["skill-a"]), "skill-a", true).pinnedSkillIds, [
    "skill-a",
  ]);
  // 取消。
  assert.deepEqual(
    channelPinnedPatch(make(["skill-a", "skill-b"]), "skill-a", false).pinnedSkillIds,
    ["skill-b"],
  );
  // 已达上限：不生效。
  const full = Array.from({ length: PINNED_LIMIT_CHANNEL }, (_, index) => `s${index}`);
  assert.deepEqual(channelPinnedPatch(make(full), "overflow", true).pinnedSkillIds, full);
  // 空 id：原样返回。
  assert.deepEqual(channelPinnedPatch(make(["skill-a"]), "  ", true).pinnedSkillIds, ["skill-a"]);
});
