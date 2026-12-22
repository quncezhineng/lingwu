import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { TestContext } from "node:test";

type ModelCall = { name: string; arguments: object };

// Serve the provider protocol, leaving tool execution and AG-UI event emission to the real SDK.
export async function modelFixture(
  t: TestContext,
  reply: (index: number) => ModelCall | undefined | Promise<ModelCall | undefined>,
  options: {
    errorStatus?: (index: number) => number | undefined;
    dropAfterStart?: (index: number) => boolean;
    dropAfterText?: (index: number) => boolean;
    errorPart?: (index: number) => boolean;
    /**
     * 纯文本回复：当 `reply` 返回 undefined 时改用这里的文本作为助手正文，
     * 不产生任何 function_call。用来模拟「模型只输出正文、没有调用结束工具」。
     */
    assistantText?: (index: number) => string | undefined;
  } = {},
) {
  const { errorStatus, dropAfterStart, dropAfterText, errorPart, assistantText } = options;
  const requests: { path: string; body: string }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const index = requests.length;
    requests.push({ path: request.url ?? "", body });
    const status = errorStatus?.(index);
    if (status !== undefined) {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          error: { message: "Fixture provider failure", type: "server_error" },
        }),
      );
      return;
    }
    if (dropAfterStart?.(index)) {
      // Deliver a valid stream start, then fail the connection before any
      // assistant output reaches the client.
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({
          type: "response.created",
          response: {
            id: `drop-${index}`,
            created_at: 1000,
            model: "fixture",
            status: "in_progress",
          },
        })}\n\n`,
      );
      setTimeout(() => response.socket?.destroy(), 120);
      return;
    }
    if (dropAfterText?.(index)) {
      // Deliver real assistant output, then fail the connection. A retry
      // must not replay output the client already received.
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({
          type: "response.created",
          response: {
            id: `drop-text-${index}`,
            created_at: 1000,
            model: "fixture",
            status: "in_progress",
          },
        })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({
          type: "response.output_item.added",
          output_index: 0,
          item: {
            id: `msg-${index}`,
            type: "message",
            role: "assistant",
            status: "in_progress",
            content: [],
          },
        })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({
          type: "response.output_text.delta",
          item_id: `msg-${index}`,
          output_index: 0,
          delta: "Hello partial ",
        })}\n\n`,
      );
      setTimeout(() => response.socket?.destroy(), 120);
      return;
    }
    if (errorPart?.(index)) {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({
          type: "response.failed",
          sequence_number: 1,
          response: {
            error: { code: "server_error", message: "Provider reported response.failed" },
          },
        })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
      return;
    }
    const call = await reply(index);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, value: object) =>
      response.write(`data: ${JSON.stringify({ type, ...value })}\n\n`);
    const base = { id: `response-${index}`, created_at: 1000, model: "fixture" };
    emit("response.created", { response: { ...base, status: "in_progress" } });
    const item = call && {
      id: `item-${index}`,
      type: "function_call",
      call_id: `call-${index}`,
      name: call.name,
      arguments: JSON.stringify(call.arguments),
    };
    if (item) {
      emit("response.output_item.added", { output_index: 0, item: { ...item, arguments: "" } });
      emit("response.function_call_arguments.delta", {
        item_id: item.id,
        output_index: 0,
        delta: item.arguments,
      });
      emit("response.output_item.done", {
        output_index: 0,
        item: { ...item, status: "completed" },
      });
    }
    // 纯文本回复：没有工具调用时，用 assistantText 生成一条完整的助手消息。
    const textReply = item ? undefined : assistantText?.(index);
    const messageItem =
      textReply === undefined || textReply === null
        ? undefined
        : {
            id: `msg-${index}`,
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: textReply, annotations: [] }],
          };
    if (messageItem) {
      emit("response.output_item.added", {
        output_index: 0,
        item: { ...messageItem, status: "in_progress", content: [] },
      });
      emit("response.output_text.delta", {
        item_id: messageItem.id,
        output_index: 0,
        content_index: 0,
        delta: textReply,
      });
      emit("response.output_item.done", { output_index: 0, item: messageItem });
    }
    emit("response.completed", {
      response: {
        ...base,
        status: "completed",
        output: item ? [{ ...item, status: "completed" }] : messageItem ? [messageItem] : [],
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    });
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const previousBase = process.env.OPENAI_BASE_URL;
  const previousKey = process.env.OPENAI_API_KEY;
  const previousChatCompletions = process.env.OPENAI_CHAT_COMPLETIONS;
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
  process.env.OPENAI_API_KEY = "local-test-fixture";
  // This fixture serves the Responses protocol; a developer .env flag must
  // not switch the adapter under test to the Chat Completions wire format.
  delete process.env.OPENAI_CHAT_COMPLETIONS;
  t.after(async () => {
    if (previousBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = previousBase;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousChatCompletions === undefined) delete process.env.OPENAI_CHAT_COMPLETIONS;
    else process.env.OPENAI_CHAT_COMPLETIONS = previousChatCompletions;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { requests };
}

// The same fixture protocol served in the OpenAI Chat Completions wire format
// (`/v1/chat/completions` SSE), for the optional gateway adapter path and for
// the OpenAI-compatible providers (DeepSeek, Moonshot) that carry their own env vars.
export async function chatCompletionsFixture(
  t: TestContext,
  reply: (index: number) => ModelCall | undefined | Promise<ModelCall | undefined>,
  env: { baseUrl?: string; apiKey?: string } = {},
  options: {
    reasoning?: (index: number) => string | undefined;
  } = {},
) {
  const baseUrlVar = env.baseUrl ?? "OPENAI_BASE_URL";
  const apiKeyVar = env.apiKey ?? "OPENAI_API_KEY";
  const requests: { path: string; body: string }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const index = requests.length;
    requests.push({ path: request.url ?? "", body });
    const call = await reply(index);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null) =>
      response.write(
        `data: ${JSON.stringify({
          id: `chatcmpl-${index}`,
          object: "chat.completion.chunk",
          created: 1000,
          model: "fixture",
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`,
      );
    const reasoning = options.reasoning?.(index);
    chunk(
      {
        role: "assistant",
        ...(reasoning ? { reasoning_content: reasoning } : {}),
      },
      null,
    );
    if (call) {
      chunk({ content: "I'll check first." }, null);
      chunk(
        {
          tool_calls: [
            {
              index: 0,
              id: `call-${index}`,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            },
          ],
        },
        "tool_calls",
      );
    } else {
      chunk({ content: "Current state: empty." }, null);
    }
    chunk({}, "stop");
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const previousBase = process.env[baseUrlVar];
  const previousKey = process.env[apiKeyVar];
  process.env[baseUrlVar] = `http://127.0.0.1:${address.port}/v1`;
  process.env[apiKeyVar] = "local-test-fixture";
  t.after(async () => {
    if (previousBase === undefined) delete process.env[baseUrlVar];
    else process.env[baseUrlVar] = previousBase;
    if (previousKey === undefined) delete process.env[apiKeyVar];
    else process.env[apiKeyVar] = previousKey;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { requests };
}
