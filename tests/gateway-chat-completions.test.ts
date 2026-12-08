import assert from "node:assert/strict";
import { test } from "node:test";
import { EventType, type RunAgentInput } from "@ag-ui/core";
import { type BuiltInAgent, defineTool } from "@copilotkit/runtime/v2";
import { z } from "zod";
import { repairToolCallHistory, tanstackAgent } from "../apps/server/src/engine/tanstack-agent.ts";
import { chatCompletionsFixture, modelFixture } from "./helpers/model.ts";

const run = (
  agent: BuiltInAgent,
  input: RunAgentInput = {
    threadId: "gateway-fixture",
    runId: "gateway-fixture-run",
    messages: [{ id: "m1", role: "user", content: "Use the tool once, then finish." }],
    state: {},
    tools: [],
    context: [],
    forwardedProps: {},
  },
) => {
  return new Promise<{ error?: string; finished: boolean; text: string }>((resolve) => {
    let error: string | undefined;
    let finished = false;
    let text = "";
    agent.run(input).subscribe({
      next: (event) => {
        if (
          (event.type === EventType.TEXT_MESSAGE_CHUNK ||
            event.type === EventType.TEXT_MESSAGE_CONTENT) &&
          "delta" in event &&
          typeof event.delta === "string"
        )
          text += event.delta;
        if (event.type === EventType.RUN_ERROR && "message" in event) error = String(event.message);
        if (event.type === EventType.RUN_FINISHED) finished = true;
      },
      error: (cause) => {
        if (error === undefined) error = String(cause);
        resolve({ error, finished: false, text });
      },
      complete: () => resolve({ error, finished, text }),
    });
  });
};

test("OPENAI_CHAT_COMPLETIONS routes a gateway through /chat/completions and keeps the tool loop intact", async (t) => {
  const previous = process.env.OPENAI_CHAT_COMPLETIONS;
  process.env.OPENAI_CHAT_COMPLETIONS = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_CHAT_COMPLETIONS;
    else process.env.OPENAI_CHAT_COMPLETIONS = previous;
  });
  let toolRuns = 0;
  const { requests } = await chatCompletionsFixture(t, (index) =>
    index === 0 ? { name: "note_step", arguments: { note: "step one done" } } : undefined,
  );
  const agent = tanstackAgent({
    model: "openai/fixture",
    maxSteps: 3,
    tools: [
      defineTool({
        name: "note_step",
        description: "Record a step note",
        parameters: z.object({ note: z.string() }),
        execute: async ({ note }) => {
          toolRuns++;
          return { recorded: note };
        },
      }),
    ],
    prompt: "Use the tool once, then finish.",
  });
  const outcome = await run(agent);
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.finished, true);
  assert.ok(outcome.text.includes("Current state: empty."), "the final model reply arrived");
  assert.equal(toolRuns, 1, "the server tool executed exactly once");
  assert.ok(requests.length >= 2, "the tool result was sent back for a second model call");
  for (const request of requests) {
    assert.equal(request.path, "/v1/chat/completions", "gateway traffic uses Chat Completions");
  }
});

for (const provider of [
  { name: "deepseek", env: { baseUrl: "DEEPSEEK_BASE_URL", apiKey: "DEEPSEEK_API_KEY" } },
  { name: "moonshot", env: { baseUrl: "MOONSHOT_BASE_URL", apiKey: "MOONSHOT_API_KEY" } },
] as const) {
  test(`${provider.name}/model traffic uses Chat Completions on its own base URL and key`, async (t) => {
    let toolRuns = 0;
    const { requests } = await chatCompletionsFixture(
      t,
      (index) =>
        index === 0 ? { name: "note_step", arguments: { note: "step one done" } } : undefined,
      provider.env,
    );
    const agent = tanstackAgent({
      model: `${provider.name}/fixture`,
      maxSteps: 3,
      tools: [
        defineTool({
          name: "note_step",
          description: "Record a step note",
          parameters: z.object({ note: z.string() }),
          execute: async ({ note }) => {
            toolRuns++;
            return { recorded: note };
          },
        }),
      ],
      prompt: "Use the tool once, then finish.",
    });
    const outcome = await run(agent);
    assert.equal(outcome.error, undefined);
    assert.equal(outcome.finished, true);
    assert.ok(outcome.text.includes("Current state: empty."), "the final model reply arrived");
    assert.equal(toolRuns, 1, "the server tool executed exactly once");
    assert.ok(requests.length >= 2, "the tool result was sent back for a second model call");
    for (const request of requests)
      assert.equal(
        request.path,
        "/v1/chat/completions",
        "compatible providers use Chat Completions",
      );
  });

  test(`${provider.name}/model without ${provider.env.apiKey} reports a clear error`, async () => {
    const previousKey = process.env[provider.env.apiKey];
    delete process.env[provider.env.apiKey];
    try {
      const agent = tanstackAgent({
        model: `${provider.name}/fixture`,
        maxSteps: 1,
        tools: [],
        prompt: "Say hello.",
      });
      const outcome = await run(agent);
      assert.match(String(outcome.error), new RegExp(`${provider.env.apiKey} is not set`));
    } finally {
      if (previousKey !== undefined) process.env[provider.env.apiKey] = previousKey;
    }
  });
}

test("deepseek replays reasoning_content when a tool call continues the same run", async (t) => {
  const { requests } = await chatCompletionsFixture(
    t,
    (index) =>
      index === 0 ? { name: "note_step", arguments: { note: "step one done" } } : undefined,
    { baseUrl: "DEEPSEEK_BASE_URL", apiKey: "DEEPSEEK_API_KEY" },
    {
      reasoning: (index) => (index === 0 ? "I need to check the current state first." : undefined),
    },
  );
  const agent = tanstackAgent({
    model: "deepseek/fixture",
    maxSteps: 3,
    tools: [
      defineTool({
        name: "note_step",
        description: "Record a step note",
        parameters: z.object({ note: z.string() }),
        execute: async ({ note }) => ({ recorded: note }),
      }),
    ],
    prompt: "Use the tool once, then finish.",
  });

  const outcome = await run(agent);

  assert.equal(outcome.error, undefined);
  assert.equal(requests.length, 2);
  const second = JSON.parse(requests[1]?.body ?? "{}") as {
    messages?: Array<Record<string, unknown>>;
  };
  const toolCallTurn = second.messages?.find(
    (message) => message.role === "assistant" && Array.isArray(message.tool_calls),
  );
  assert.equal(toolCallTurn?.reasoning_content, "I need to check the current state first.");
});

test("deepseek replays persisted AG-UI reasoning before a tool-call assistant turn", async (t) => {
  const { requests } = await chatCompletionsFixture(t, () => undefined, {
    baseUrl: "DEEPSEEK_BASE_URL",
    apiKey: "DEEPSEEK_API_KEY",
  });
  const agent = tanstackAgent({
    model: "deepseek/fixture",
    maxSteps: 1,
    tools: [],
    prompt: "Answer the latest question.",
  });
  const outcome = await run(agent, {
    threadId: "replayed-reasoning",
    runId: "replayed-reasoning-run",
    messages: [
      { id: "u1", role: "user", content: "Check something first." },
      {
        id: "r1",
        role: "reasoning",
        content: "The earlier turn needed a tool before I could answer.",
      },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-history",
            type: "function",
            function: { name: "note_step", arguments: '{"note":"old"}' },
          },
        ],
      },
      {
        id: "t1",
        role: "tool",
        toolCallId: "call-history",
        content: '{"recorded":"old"}',
      },
      { id: "u2", role: "user", content: "Now answer the latest question." },
    ],
    state: {},
    tools: [],
    context: [],
    forwardedProps: {},
  });

  assert.equal(outcome.error, undefined);
  const body = JSON.parse(requests[0]?.body ?? "{}") as {
    messages?: Array<Record<string, unknown>>;
  };
  const historicalToolCall = body.messages?.find(
    (message) => message.role === "assistant" && Array.isArray(message.tool_calls),
  );
  assert.equal(
    historicalToolCall?.reasoning_content,
    "The earlier turn needed a tool before I could answer.",
  );
});

test("deepseek passes reasoning_content back on a replayed tool-call turn without reasoning text", async (t) => {
  // DeepSeek rejects any tools-carrying request whose assistant turn omits reasoning_content.
  // Replayed history can lose the reasoning block, so the adapter must send an empty string.
  const { requests } = await chatCompletionsFixture(t, () => undefined, {
    baseUrl: "DEEPSEEK_BASE_URL",
    apiKey: "DEEPSEEK_API_KEY",
  });
  const agent = tanstackAgent({
    model: "deepseek/fixture",
    maxSteps: 1,
    tools: [],
    prompt: "Answer the latest question.",
  });
  const outcome = await run(agent, {
    threadId: "missing-reasoning",
    runId: "missing-reasoning-run",
    messages: [
      { id: "u1", role: "user", content: "Check something first." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-history",
            type: "function",
            function: { name: "note_step", arguments: '{"note":"old"}' },
          },
        ],
      },
      { id: "t1", role: "tool", toolCallId: "call-history", content: '{"recorded":"old"}' },
      { id: "u2", role: "user", content: "Now answer the latest question." },
    ],
    state: {},
    tools: [],
    context: [],
    forwardedProps: {},
  });

  assert.equal(outcome.error, undefined);
  const body = JSON.parse(requests[0]?.body ?? "{}") as {
    messages?: Array<Record<string, unknown>>;
  };
  const historicalToolCall = body.messages?.find(
    (message) => message.role === "assistant" && Array.isArray(message.tool_calls),
  );
  assert.ok(historicalToolCall, "the replayed tool-call turn reached the provider");
  assert.equal(historicalToolCall.reasoning_content, "");
});

test("deepseek passes reasoning_content back on a replayed assistant turn that made no tool call", async (t) => {
  const { requests } = await chatCompletionsFixture(t, () => undefined, {
    baseUrl: "DEEPSEEK_BASE_URL",
    apiKey: "DEEPSEEK_API_KEY",
  });
  const agent = tanstackAgent({
    model: "deepseek/fixture",
    maxSteps: 1,
    tools: [],
    prompt: "Answer the latest question.",
  });
  const outcome = await run(agent, {
    threadId: "no-tool-reasoning",
    runId: "no-tool-reasoning-run",
    messages: [
      { id: "u1", role: "user", content: "Explain the tradeoff." },
      { id: "r1", role: "reasoning", content: "I weighed two options." },
      { id: "a1", role: "assistant", content: "Option A wins." },
      { id: "u2", role: "user", content: "Now answer the latest question." },
    ],
    state: {},
    tools: [],
    context: [],
    forwardedProps: {},
  });

  assert.equal(outcome.error, undefined);
  const body = JSON.parse(requests[0]?.body ?? "{}") as {
    messages?: Array<Record<string, unknown>>;
  };
  const assistant = body.messages?.find((message) => message.role === "assistant");
  assert.ok(assistant, "the replayed assistant turn reached the provider");
  assert.equal(assistant.reasoning_content, "I weighed two options.");
});

test("without the flag the OpenAI adapter keeps using the Responses API", async (t) => {
  const previous = process.env.OPENAI_CHAT_COMPLETIONS;
  delete process.env.OPENAI_CHAT_COMPLETIONS;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_CHAT_COMPLETIONS;
    else process.env.OPENAI_CHAT_COMPLETIONS = previous;
  });
  const { requests } = await modelFixture(t, (index) =>
    index === 0 ? { name: "note_step", arguments: { note: "step one done" } } : undefined,
  );
  const agent = tanstackAgent({
    model: "openai/fixture",
    maxSteps: 3,
    tools: [
      defineTool({
        name: "note_step",
        description: "Record a step note",
        parameters: z.object({ note: z.string() }),
        execute: async () => ({ recorded: true }),
      }),
    ],
    prompt: "Use the tool once, then finish.",
  });
  const outcome = await run(agent);
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.finished, true);
  for (const request of requests) {
    assert.equal(request.path, "/v1/responses", "the default wire format stays Responses");
  }
});

const toolCall = (id: string, name = "note_step") => ({
  id,
  type: "function" as const,
  function: { name, arguments: "{}" },
});

test("a dangling tool call gets a placeholder result before it is sent to the provider", () => {
  const history = [
    { id: "u1", role: "user", content: "Open the dashboard page." },
    {
      id: "a1",
      role: "assistant",
      content: "",
      toolCalls: [toolCall("call-1", "browse_web"), toolCall("call-2")],
    },
    { id: "t1", role: "tool", toolCallId: "call-1", content: "page text" },
    { id: "u2", role: "user", content: "Continue the interrupted session." },
  ] as unknown as RunAgentInput["messages"];

  const repaired = repairToolCallHistory(history);

  assert.deepEqual(
    repaired.map((message) => [message.role, "toolCallId" in message ? message.toolCallId : null]),
    [
      ["user", null],
      ["assistant", null],
      ["tool", "call-1"],
      ["tool", "call-2"],
      ["user", null],
    ],
  );
  assert.match(String((repaired[3] as { content?: unknown }).content), /interrupted/);
});

test("an orphan tool result is dropped instead of being sent alone", () => {
  const history = [
    { id: "u1", role: "user", content: "Hello" },
    { id: "t1", role: "tool", toolCallId: "call-ghost", content: "stray result" },
    { id: "u2", role: "user", content: "Continue" },
  ] as unknown as RunAgentInput["messages"];

  assert.deepEqual(
    repairToolCallHistory(history).map((message) => message.id),
    ["u1", "u2"],
  );
});

test("a complete tool exchange is left untouched", () => {
  const history = [
    { id: "u1", role: "user", content: "Check the page." },
    { id: "a1", role: "assistant", content: "", toolCalls: [toolCall("call-1")] },
    { id: "t1", role: "tool", toolCallId: "call-1", content: "{}" },
  ] as unknown as RunAgentInput["messages"];

  assert.equal(repairToolCallHistory(history), history);
});

test("deepseek receives a matching tool result when the replayed history has a dangling call", async (t) => {
  const { requests } = await chatCompletionsFixture(t, () => undefined, {
    baseUrl: "DEEPSEEK_BASE_URL",
    apiKey: "DEEPSEEK_API_KEY",
  });
  const agent = tanstackAgent({
    model: "deepseek/fixture",
    maxSteps: 1,
    tools: [],
    prompt: "Answer the latest question.",
  });
  const outcome = await run(agent, {
    threadId: "dangling-tool-call",
    runId: "dangling-tool-call-run",
    messages: [
      { id: "u1", role: "user", content: "Open the dashboard page." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [toolCall("call-interrupted", "browse_web")],
      },
      { id: "u2", role: "user", content: "Continue the interrupted session." },
    ],
    state: {},
    tools: [],
    context: [],
    forwardedProps: {},
  });

  assert.equal(outcome.error, undefined);
  const body = JSON.parse(requests[0]?.body ?? "{}") as {
    messages?: Array<Record<string, unknown>>;
  };
  const callIndex = body.messages?.findIndex(
    (message) => message.role === "assistant" && Array.isArray(message.tool_calls),
  );
  assert.ok(typeof callIndex === "number" && callIndex >= 0, "the tool-call turn arrived");
  const calls = body.messages?.[callIndex]?.tool_calls as Array<{ id: string }> | undefined;
  const result = body.messages?.[callIndex + 1];
  assert.equal(result?.role, "tool", "the tool result immediately follows the call");
  assert.equal(result?.tool_call_id, calls?.[0]?.id);
});
