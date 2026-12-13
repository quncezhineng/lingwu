import assert from "node:assert/strict";
import { test } from "node:test";
import { EventType, type RunAgentInput } from "@ag-ui/core";
import type { BuiltInAgent } from "@copilotkit/runtime/v2";
import { tanstackAgent } from "../apps/server/src/engine/tanstack-agent.ts";
import { modelFixture } from "./helpers/model.ts";

/** `tanstackAgent` 的 `trailer` 与 `dropLegacyAgentContext` 验收（实现说明书 T04）。 */

const LEGACY = "The currently selected LingWu Agent";
const TRAILER = "TRAILER_MARKER_常驻正文";

function baseInput(overrides: Partial<RunAgentInput> = {}): RunAgentInput {
  return {
    threadId: "t04-fixture",
    runId: "t04-fixture-run",
    messages: [{ id: "m1", role: "user", content: "Answer." }],
    state: { foo: "bar" },
    tools: [],
    context: [
      { description: LEGACY, value: "旧客户端上送的人设" },
      { description: "Other context", value: "另一条上下文" },
    ],
    forwardedProps: {},
    ...overrides,
  };
}

function drive(agent: BuiltInAgent, input: RunAgentInput) {
  return new Promise<void>((resolve, reject) => {
    agent.run(input).subscribe({
      next: (event) => {
        if (event.type === EventType.RUN_ERROR) reject(new Error(String(event.message ?? event)));
      },
      error: reject,
      complete: () => resolve(),
    });
  });
}

/** 从截获的请求体里取出系统提示词（Responses API 放在 `instructions`，兼容其它形状）。 */
function systemOf(body: string): string {
  const parsed = JSON.parse(body) as { instructions?: unknown };
  return typeof parsed.instructions === "string" ? parsed.instructions : body;
}

test("the trailer is appended after the application context and state sections", async (t) => {
  const { requests } = await modelFixture(t, () => undefined);
  const agent = tanstackAgent({
    model: "openai/fixture",
    maxSteps: 1,
    tools: [],
    prompt: "BASE_PROMPT",
    trailer: TRAILER,
  });
  await drive(agent, baseInput());

  const system = systemOf(requests[0]?.body ?? "{}");
  const contextAt = system.indexOf("## Context from the application");
  const stateAt = system.indexOf("## Application State");
  const trailerAt = system.indexOf(TRAILER);
  assert.ok(system.includes("BASE_PROMPT"), "平台提示词在");
  assert.ok(contextAt >= 0, "context 段在");
  assert.ok(stateAt >= 0, "state 段在");
  assert.ok(trailerAt >= 0, "trailer 在");
  assert.ok(contextAt < stateAt, "context 在 state 之前");
  assert.ok(stateAt < trailerAt, "trailer 在最后一段");
  assert.ok(system.endsWith(TRAILER), "trailer 是系统提示词的结尾");
});

test("dropLegacyAgentContext removes only the legacy persona context", async (t) => {
  const { requests } = await modelFixture(t, () => undefined);
  const agent = tanstackAgent({
    model: "openai/fixture",
    maxSteps: 1,
    tools: [],
    prompt: "BASE_PROMPT",
    dropLegacyAgentContext: true,
  });
  await drive(agent, baseInput());

  const system = systemOf(requests[0]?.body ?? "{}");
  assert.ok(!system.includes(LEGACY), "旧人设 context 被丢弃");
  assert.ok(system.includes("Other context"), "其他 context 保留");
});

test("without the flag the legacy persona context is still forwarded", async (t) => {
  const { requests } = await modelFixture(t, () => undefined);
  const agent = tanstackAgent({
    model: "openai/fixture",
    maxSteps: 1,
    tools: [],
    prompt: "BASE_PROMPT",
  });
  await drive(agent, baseInput());

  const system = systemOf(requests[0]?.body ?? "{}");
  assert.ok(system.includes(LEGACY), "默认行为与现在一致：旧人设照常下发");
  assert.ok(!system.includes(TRAILER), "未传 trailer 时不追加尾部正文");
});
