import { randomUUID } from "node:crypto";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/core";
import {
  BuiltInAgent,
  convertInputToTanStackAI,
  defineTool,
  type ToolDefinition,
} from "@copilotkit/runtime/v2";
import {
  chat,
  isContentPartArray,
  type ModelMessage,
  maxIterations,
  type SchemaInput,
  toolDefinition,
} from "@tanstack/ai";
import { type AnthropicChatModel, anthropicText } from "@tanstack/ai-anthropic";
import { type GeminiTextModel, geminiText } from "@tanstack/ai-gemini";
import {
  type OpenAIChatCompletionsConfig,
  OpenAIChatCompletionsTextAdapter,
  type OpenAIChatModel,
  openaiText,
} from "@tanstack/ai-openai";
import { map, mergeMap, type Observable } from "rxjs";
import { z } from "zod";
import { MODEL_MAX_RETRIES } from "../config.ts";
import type { ModelConnection } from "../model-settings.ts";

/**
 * DeepSeek thinking mode: any request that carries `tools` must echo the
 * reasoning_content of every prior assistant turn back to the API, including
 * turns that made no tool call. An empty string is accepted, but a missing
 * field is rejected with HTTP 400 ("The reasoning_content in the thinking mode
 * must be passed back to the API"). TanStack keeps the text as `thinking`
 * during a run, but its Chat Completions serializer only emits the
 * OpenAI-standard message fields.
 */
export class ReasoningChatCompletionsAdapter<
  TModel extends OpenAIChatModel,
> extends OpenAIChatCompletionsTextAdapter<TModel> {
  constructor(
    config: OpenAIChatCompletionsConfig,
    model: TModel,
    private readonly sendReasoningContent: boolean,
  ) {
    super(config, model);
  }

  protected override extractReasoning(chunk: unknown): { text: string } | undefined {
    const delta = (
      chunk as {
        choices?: Array<{
          delta?: { reasoning?: unknown; reasoning_content?: unknown };
        }>;
      }
    ).choices?.[0]?.delta;
    const raw = delta?.reasoning_content ?? delta?.reasoning;
    return typeof raw === "string" && raw.length > 0 ? { text: raw } : undefined;
  }

  protected override convertMessage(message: ModelMessage) {
    const converted = super.convertMessage(message);
    // Pass reasoning_content back on every assistant turn, not just tool-call turns:
    // DeepSeek validates the field on any request that carries tools. Fall back to an
    // empty string when the reasoning was not retained (e.g. replayed history), because
    // omitting the field is what triggers the 400.
    if (!this.sendReasoningContent || message.role !== "assistant") return converted;
    const reasoning = message.thinking?.map((part) => part.content).join("") ?? "";
    return { ...converted, reasoning_content: reasoning };
  }
}

function reasoningChatCompletions(
  model: string,
  apiKey: string,
  config: Omit<OpenAIChatCompletionsConfig, "apiKey">,
  sendReasoningContent: boolean,
) {
  return new ReasoningChatCompletionsAdapter(
    { apiKey, ...config },
    model as OpenAIChatModel,
    sendReasoningContent,
  );
}

// Same "provider/model" strings, env vars and base URL formats as the AI SDK resolver in
// @copilotkit/runtime. Each provider SDK retries transient failures up to MODEL_MAX_RETRIES times.
function adapter(spec: string, connection?: ModelConnection) {
  const [, provider = "", model = ""] = spec.trim().match(/^([^/:]*)[/:](.*)$/) ?? [];
  if (!provider || !model.trim())
    throw new Error(
      `Invalid model string "${spec}". Use "openai/gpt-5", "anthropic/claude-sonnet-4.5", "google/gemini-2.5-pro" or "deepseek/deepseek-flash".`,
    );
  const id = model.trim();
  if (connection) {
    return reasoningChatCompletions(
      id,
      connection.apiKey,
      {
        baseURL: connection.baseUrl,
        maxRetries: MODEL_MAX_RETRIES,
        fetch: async (input, init) => {
          try {
            const response = await fetch(input, { ...init, redirect: "error" });
            if (response.ok) return response;
            await response.body?.cancel();
            // Gateways may echo headers or keys in error bodies. Never pass them into transcripts.
            return Response.json(
              {
                error: {
                  message:
                    "Personal model request failed. Check your model connection in My settings.",
                },
              },
              { status: response.status },
            );
          } catch {
            throw new Error(
              "Personal model connection failed. Check your model connection in My settings.",
            );
          }
        },
      },
      true,
    );
  }
  switch (provider.toLowerCase()) {
    case "openai":
      // OpenAI-compatible endpoints that do not implement the Responses API
      // tool loop (e.g. DeepSeek) can opt into the Chat Completions wire format.
      if (process.env.OPENAI_CHAT_COMPLETIONS === "true")
        return reasoningChatCompletions(
          id,
          process.env.OPENAI_API_KEY?.trim() ?? "",
          {
            baseURL: process.env.OPENAI_BASE_URL,
            maxRetries: MODEL_MAX_RETRIES,
          },
          true,
        );
      return openaiText(id as OpenAIChatModel, {
        baseURL: process.env.OPENAI_BASE_URL,
        maxRetries: MODEL_MAX_RETRIES,
      });
    case "anthropic":
      // The AI SDK base URL ends in /v1; the Anthropic SDK adds /v1 itself.
      return anthropicText(id as AnthropicChatModel, {
        baseURL: process.env.ANTHROPIC_BASE_URL?.replace(/\/v1\/?$/, ""),
        maxRetries: MODEL_MAX_RETRIES,
      });
    case "google":
    case "gemini":
    case "google-gemini":
      // The AI SDK base URL ends in /v1beta; @google/genai adds the API version itself.
      return geminiText(id as GeminiTextModel, {
        httpOptions: {
          baseUrl: process.env.GOOGLE_GENERATIVE_AI_BASE_URL?.replace(/\/v1beta\/?$/, ""),
          // @google/genai counts the first call in `attempts`.
          retryOptions: { attempts: MODEL_MAX_RETRIES + 1 },
        },
      });
    case "deepseek":
      return openAiCompatible(id, "deepseek", "https://api.deepseek.com/v1");
    case "moonshot":
      return openAiCompatible(id, "moonshot", "https://api.moonshot.cn/v1");
    default:
      throw unknownProvider(provider, spec);
  }
}

/**
 * DeepSeek and Moonshot expose OpenAI-compatible Chat Completions endpoints rather than
 * the Responses API. Each provider has its own key and base URL env vars, so both can be
 * configured side by side (a single OPENAI_BASE_URL cannot serve two at once).
 */
function openAiCompatible(
  model: string,
  provider: "deepseek" | "moonshot",
  defaultBaseUrl: string,
) {
  const prefix = provider.toUpperCase();
  const apiKey = process.env[`${prefix}_API_KEY`]?.trim();
  if (!apiKey)
    throw new Error(`MODEL uses the ${provider} provider, but ${prefix}_API_KEY is not set.`);
  return reasoningChatCompletions(
    model,
    apiKey,
    {
      baseURL: process.env[`${prefix}_BASE_URL`]?.trim() || defaultBaseUrl,
      maxRetries: MODEL_MAX_RETRIES,
    },
    true,
  );
}

/**
 * CopilotKit's AG-UI converter drops `reasoning` messages and therefore loses
 * the text DeepSeek requires when replaying an earlier tool-call turn. Attach
 * each reasoning block to the assistant turn that follows it.
 */
export function attachReplayReasoning(
  messages: ReturnType<typeof convertInputToTanStackAI>["messages"],
  inputMessages: RunAgentInput["messages"],
) {
  let targetIndex = 0;
  let pending: Array<{ content: string; signature?: string }> = [];
  for (const source of inputMessages) {
    if (source.role === "reasoning") {
      if (source.content || source.encryptedValue) {
        pending.push({
          content: source.content ?? "",
          ...(source.encryptedValue ? { signature: source.encryptedValue } : {}),
        });
      }
      continue;
    }
    if (source.role !== "user" && source.role !== "assistant" && source.role !== "tool") continue;
    const target = messages[targetIndex++] as
      | (ReturnType<typeof convertInputToTanStackAI>["messages"][number] & {
          thinking?: Array<{ content: string; signature?: string }>;
        })
      | undefined;
    if (!target) break;
    if (source.role === "assistant" && pending.length) {
      target.thinking = [...(target.thinking ?? []), ...pending];
    }
    pending = [];
  }
  return messages;
}

/** 悬空工具调用的占位结果：如实说明这一轮被中断，真实结果并不存在。 */
const MISSING_TOOL_RESULT =
  "[Tool result unavailable: the run was interrupted before this tool returned. Do not assume it ran.]";

/**
 * 修复下发历史里的工具调用序列。
 *
 * 一轮 run 被用户中断（或历史分页恰好缺了结果）时，正文里会留下「助手消息带 toolCalls、
 * 后面却没有对应 tool 结果」的残缺结构。Chat Completions 要求每条 tool_call 后面必须
 * 紧跟同 id 的 tool 结果，否则整轮被拒：
 * `400 An assistant message with 'tool_calls' must be followed by tool messages responding
 * to each 'tool_call_id'`。这就是「继续上一个未完成的会话」直接报错的根因。
 *
 * 只修「要发给模型的那一份」：
 * - 每条 tool_call 都保证有一条结果，缺的补一条「结果不可用」的占位；
 * - 没有对应调用的孤立结果一并丢弃（错位结果同样会被拒）。
 * 已存的会话正文不改，历史卡片与气泡展示不受影响。没有需要修的地方时原样返回，
 * 避免无谓的数组重建。
 */
export function repairToolCallHistory(
  messages: RunAgentInput["messages"],
): RunAgentInput["messages"] {
  let changed = false;
  const repaired: RunAgentInput["messages"] = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (
      message.role === "assistant" &&
      Array.isArray(message.toolCalls) &&
      message.toolCalls.length
    ) {
      // 丢掉 id 不完整、无法配对的调用，避免发出一份必然被拒的结构。
      const calls = message.toolCalls.filter(
        (call) => typeof call?.id === "string" && call.id.length > 0,
      );
      if (!calls.length) {
        const { toolCalls: _dropped, ...rest } = message;
        changed = true;
        if (typeof message.content === "string" && message.content.trim()) repaired.push(rest);
        continue;
      }
      if (calls.length !== message.toolCalls.length) changed = true;
      repaired.push(
        calls.length === message.toolCalls.length ? message : { ...message, toolCalls: calls },
      );
      const pending = new Set(calls.map((call) => call.id));
      let cursor = index + 1;
      // 紧跟其后的 tool 结果按 id 认领；认不到的是错位/孤立结果，留着会被拒。
      for (let result = messages[cursor]; result?.role === "tool"; result = messages[cursor]) {
        const id = typeof result.toolCallId === "string" ? result.toolCallId : "";
        if (id && pending.delete(id)) repaired.push(result);
        else changed = true;
        cursor++;
      }
      for (const id of pending) {
        changed = true;
        repaired.push({
          id: `repaired-tool-result:${id}`,
          role: "tool",
          toolCallId: id,
          content: MISSING_TOOL_RESULT,
        });
      }
      index = cursor - 1;
      continue;
    }
    // 没有前置调用的孤立结果同样会被拒，丢弃。
    if (message.role === "tool") {
      changed = true;
      continue;
    }
    repaired.push(message);
  }
  return changed ? repaired : messages;
}

/** With OPENAI_BASE_URL set, a gateway model ID most likely needs the openai/ prefix. */
export function unknownProvider(
  provider: string,
  spec: string,
  baseUrl = process.env.OPENAI_BASE_URL,
) {
  const hint = baseUrl?.trim()
    ? ` For a model on your OPENAI_BASE_URL gateway, use "openai/${spec.trim()}".`
    : "";
  return new Error(
    `Unknown provider "${provider}" in "${spec}". Supported: openai, anthropic, google (gemini), deepseek, moonshot.${hint}`,
  );
}

/**
 * 旧客户端会把人设作为 application context 传给模型。服务端改注入人设（T05）后，
 * 这条 context 会与人设重复，用 `dropLegacyAgentContext` 时按前缀过滤掉。
 */
const LEGACY_AGENT_CONTEXT = "The currently selected LingWu Agent";

// The classic BuiltInAgent always offers these two state tools. The converter turns their
// results into STATE_SNAPSHOT / STATE_DELTA events.
const stateTools = [
  defineTool({
    name: "AGUISendStateSnapshot",
    description: "Replace the entire application state with a new snapshot",
    parameters: z.object({ snapshot: z.any().describe("The complete new state object") }),
    execute: async ({ snapshot }) => ({ success: true, snapshot }),
  }),
  defineTool({
    name: "AGUISendStateDelta",
    description: "Apply incremental updates to application state using JSON Patch operations",
    parameters: z.object({
      delta: z
        .array(
          z.object({
            op: z.enum(["add", "replace", "remove"]).describe("The operation to perform"),
            path: z.string().describe("JSON Pointer path (e.g., '/foo/bar')"),
            value: z
              .any()
              .optional()
              .describe(
                "The value to set. Required for 'add' and 'replace' operations, ignored for 'remove'.",
              ),
          }),
        )
        .describe("Array of JSON Patch operations"),
    }),
    execute: async ({ delta }) => ({ success: true, delta }),
  }),
];

/** A BuiltInAgent in TanStack factory mode with the options of the classic AI SDK mode. */
export function tanstackAgent(options: {
  model: string;
  connection?: ModelConnection;
  maxSteps: number;
  tools: ToolDefinition[];
  prompt: string;
  /**
   * 系统提示词的最后一段（第 15 段）。常驻技能正文放在所有 context 与 state 之后，
   * 保证它离「当前这一轮」最近，且不会被 application context 冲淡。无内容时不追加。
   */
  trailer?: string;
  /**
   * 只由单聊（T05）打开：丢弃旧客户端塞进 context 的人设项，人设改由服务端注入，
   * 避免同一份人设出现两次。
   */
  dropLegacyAgentContext?: boolean;
  /** Checked between model turns, after the current turn's tools have settled. */
  shouldContinue?: () => boolean;
  /** Said when the step limit, not the model, ends a run; otherwise the reply just stops. */
  stepLimitNote?: string;
}) {
  const agent = new BuiltInAgent({
    type: "tanstack",
    factory: ({ input, abortController }) => {
      // 中断的 run 会在历史里留下「只有调用、没有结果」的助手消息，直接下发会被
      // provider 以 400 拒绝；先修好下发用的这一份，已存正文保持不变。
      const messages = repairToolCallHistory(input.messages);
      const converted = convertInputToTanStackAI({ ...input, messages });
      attachReplayReasoning(converted.messages, messages);
      // Build the system prompt like the classic mode. It does not forward system messages.
      let system = options.prompt;
      const contexts = options.dropLegacyAgentContext
        ? input.context.filter((ctx) => !ctx.description?.startsWith(LEGACY_AGENT_CONTEXT))
        : input.context;
      if (contexts.length) {
        system += "\n## Context from the application\n";
        for (const ctx of contexts) system += `${ctx.description}:\n${ctx.value}\n`;
      }
      if (
        input.state !== undefined &&
        input.state !== null &&
        !(typeof input.state === "object" && Object.keys(input.state).length === 0)
      )
        system += `\n## Application State\nThis is state from the application that you can edit by calling AGUISendStateSnapshot or AGUISendStateDelta.\n\`\`\`json\n${JSON.stringify(input.state, null, 2)}\n\`\`\`\n`;
      if (options.trailer) system += `\n${options.trailer}`;
      return chat({
        adapter: adapter(options.model, options.connection),
        messages: converted.messages,
        systemPrompts: system ? [system] : [],
        tools: [
          ...converted.tools,
          ...[...options.tools, ...stateTools].map((tool) =>
            toolDefinition({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.parameters as SchemaInput,
            }).server((args) => (tool.execute as (args: unknown) => Promise<unknown>)(args)),
          ),
        ],
        agentLoopStrategy: (state) =>
          maxIterations(options.maxSteps)(state) && (options.shouldContinue?.() ?? true),
        abortController,
      });
    },
  });
  const run = agent.run.bind(agent);
  agent.run = (input: RunAgentInput) => {
    const events = splitTextAtToolCalls(run(input)).pipe(map(textOnlyToolResult));
    return options.stepLimitNote
      ? reportStepLimit(events, options.maxSteps, options.stepLimitNote)
      : events;
  };
  return agent;
}

/** 单轮文本补全，不注册工具，也不进入对话线程。 */
export async function completeText(options: {
  model: string;
  connection?: ModelConnection;
  system: string;
  prompt: string;
  signal?: AbortSignal;
}): Promise<string> {
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const text = await chat({
      adapter: adapter(options.model, options.connection),
      systemPrompts: [options.system],
      messages: [{ role: "user", content: options.prompt }],
      stream: false,
      abortController,
    });
    return typeof text === "string" ? text.trim() : "";
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * A tool can return TanStack content parts, e.g. text plus a screenshot. Inside the run
 * the adapters send them to the model as multimodal tool results. The AG-UI result event
 * would carry the same parts JSON-encoded, image data included, into the stored thread,
 * and later turns replay that history as plain text. Keep only the text parts there.
 */
export function textOnlyToolResult(event: BaseEvent): BaseEvent {
  if (event.type !== EventType.TOOL_CALL_RESULT) return event;
  const content = (event as { content?: unknown }).content;
  if (typeof content !== "string" || !content.startsWith("[")) return event;
  let parts: unknown;
  try {
    parts = JSON.parse(content);
  } catch {
    return event;
  }
  if (!isContentPartArray(parts)) return event;
  const text = parts.flatMap((part) => (part.type === "text" ? [part.content] : []));
  return { ...event, content: text.join("\n") } as BaseEvent;
}

/**
 * maxIterations ends the loop after the last allowed tool step without a final model reply.
 * When a run ends that way, add a short assistant message so it does not stop silently.
 */
export function reportStepLimit(events: Observable<BaseEvent>, maxSteps: number, note: string) {
  let steps = 0;
  let phase: "text" | "calling" | "results" = "text";
  return events.pipe(
    mergeMap((event): BaseEvent[] => {
      if (event.type === EventType.TOOL_CALL_START) {
        // Parallel calls of one model step arrive together; results end the step.
        if (phase !== "calling") steps++;
        phase = "calling";
      } else if (event.type === EventType.TOOL_CALL_RESULT) phase = "results";
      else if (event.type === EventType.TEXT_MESSAGE_CHUNK) phase = "text";
      else if (event.type === EventType.RUN_FINISHED && phase === "results" && steps >= maxSteps)
        return [
          {
            type: EventType.TEXT_MESSAGE_CHUNK,
            messageId: randomUUID(),
            role: "assistant",
            delta: note,
          } as BaseEvent,
          event,
        ];
      return [event];
    }),
  );
}

// ponytail: the TanStack converter in @copilotkit/runtime 1.70.1 uses one message ID for the
// whole run. Remove this when it starts a new ID for each step, like the classic mode does.
// Text after a tool call gets a new message ID, so each step's text is a separate message.
function splitTextAtToolCalls(events: Observable<BaseEvent>) {
  let messageId: string | undefined;
  let afterToolCall = false;
  return events.pipe(
    map((event) => {
      if (event.type === EventType.TEXT_MESSAGE_CHUNK) {
        if (!messageId || afterToolCall) messageId = randomUUID();
        afterToolCall = false;
        return { ...event, messageId };
      }
      if (event.type === EventType.TOOL_CALL_START) {
        afterToolCall = true;
        return messageId ? { ...event, parentMessageId: messageId } : event;
      }
      if (event.type === EventType.TOOL_CALL_RESULT) afterToolCall = true;
      return event;
    }),
  );
}
