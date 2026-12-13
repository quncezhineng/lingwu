import assert from "node:assert/strict";
import test from "node:test";
import {
  agentById,
  agentForThread,
  loadPromptContext,
} from "../apps/server/src/engine/agent-context.ts";

const space = {
  agents: [
    { id: "system-agent", threadId: "main" },
    { id: "side", threadId: "side-thread" },
  ],
};

test("a thread id selects its own agent", () => {
  assert.equal(agentForThread(space, "side-thread")?.id, "side");
});

test("an unknown thread falls back to the system agent", () => {
  assert.equal(agentForThread(space, "platform-thread")?.id, "system-agent");
});

test("a single-agent space falls back to that agent", () => {
  const single = { agents: [{ id: "only", threadId: "t" }] };
  assert.equal(agentForThread(single, "unknown")?.id, "only");
});

test("an agent id resolves directly", () => {
  assert.equal(agentById(space, "side")?.id, "side");
  assert.equal(agentById(space, "missing"), undefined);
  assert.equal(agentById(space, "  "), undefined);
});

test("loadPromptContext reads space, identity and channel once each", async () => {
  const calls: string[] = [];
  const db = {
    get: async <T>(_owner: string, kind: string, id: string) => {
      calls.push(`${kind}/${id}`);
      if (kind === "agent-settings" && id === "space") return space as T;
      if (kind === "agent-settings" && id === "identity") return { name: "灵悟" } as T;
      if (kind === "channels" && id === "ch-1")
        return { id: "ch-1", name: "红利组合", agentIds: [] } as T;
      return null;
    },
  };
  const ctx = await loadPromptContext({
    db,
    owner: "u1",
    threadId: "side-thread",
    channelId: "ch-1",
  });
  assert.equal(calls.length, 3);
  assert.equal(ctx.owner, "u1");
  assert.equal(ctx.agent?.id, "side");
  assert.equal(ctx.channel?.id, "ch-1");
  assert.equal(ctx.identity?.name, "灵悟");
});

test("a missing channel resolves to undefined", async () => {
  const db = {
    get: async <T>(_owner: string, kind: string, id: string) =>
      (kind === "agent-settings" && id === "space" ? space : null) as T | null,
  };
  const ctx = await loadPromptContext({ db, owner: "u1", channelId: "nope" });
  assert.equal(ctx.channel, undefined);
});

test("agentId wins over threadId when both are given", async () => {
  const db = {
    get: async <T>(_owner: string, kind: string, id: string) =>
      (kind === "agent-settings" && id === "space" ? space : null) as T | null,
  };
  const ctx = await loadPromptContext({
    db,
    owner: "u1",
    threadId: "side-thread",
    agentId: "system-agent",
  });
  assert.equal(ctx.agent?.id, "system-agent");
});
