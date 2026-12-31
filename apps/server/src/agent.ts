import "./config.ts";
import { type AbstractAgent, HttpAgent } from "@ag-ui/client";
import type { BaseEvent, RunAgentInput } from "@ag-ui/core";
import {
  type AgentsFactory,
  type CopilotKitIntelligence,
  CopilotRuntime,
  createCopilotHonoHandler,
} from "@copilotkit/runtime/v2";
import type { Observable } from "rxjs";
import type { Auth } from "./auth.ts";
import { CHANNEL_MIRROR_AGENT_ID, ChannelMirrorAgent } from "./channel-mirror.ts";
import type { Config } from "./config.ts";
import type { ConversationArchive } from "./conversation-archive.ts";
import { ConversationAgent } from "./engine/conversation.ts";
import type { AgentService } from "./engine/service.ts";
import type { ConversationStream } from "./engine/stream.ts";
import { createJevAdapter, type JevAdapter } from "./jev/adapter.ts";
import { backgroundFailure } from "./log.ts";

export function agentConfigured(config: Config) {
  return (
    config.agentBackend === "sample" ||
    (config.agentBackend === "agui"
      ? Boolean(config.agentUrl)
      : Boolean(
          config.model &&
            (process.env.OPENAI_API_KEY ||
              process.env.ANTHROPIC_API_KEY ||
              process.env.GOOGLE_API_KEY ||
              process.env.DEEPSEEK_API_KEY ||
              process.env.MOONSHOT_API_KEY),
        ))
  );
}
/**
 * 按配置为一个所有者构造默认对话 Agent（未接旁路，返回的 Agent 已可直接 `run`）。
 *
 * 供 CopilotKit runtime 与标准 AG-UI 服务端入口（`/api/ag-ui`）共用，确保两条通道
 * 在后端选择上完全一致：`sample`（示例）、`agui`（转发到外部 AG-UI 端点）、
 * `model`（内置模型后端）。
 */
export function createDefaultAgent(
  config: Config,
  service: AgentService,
  owner: string,
  jevAdapter: JevAdapter | undefined,
  stream?: ConversationStream,
): AbstractAgent {
  if (config.agentBackend === "sample")
    return new ConversationAgent(config, service, owner, jevAdapter);
  if (config.agentBackend === "agui")
    return new HttpAgent({
      url: config.agentUrl ?? "http://127.0.0.1:1/unconfigured",
      headers: config.agentToken ? { Authorization: `Bearer ${config.agentToken}` } : {},
    });
  return new ConversationAgent(config, service, owner, jevAdapter, stream);
}

/**
 * 构造「默认后端 Agent 工厂」：懒加载并共享 JEV 适配器（live 模式下只建一个客户端），
 * 供 runtime 与标准 AG-UI 入口共用。
 */
export function defaultAgentFactory(
  config: Config,
  service: AgentService,
  stream?: ConversationStream,
): (owner: string) => AbstractAgent {
  // Built on first use, then shared so live mode reuses one TypeSafe client across requests.
  let jevAdapter: JevAdapter | undefined;
  const sharedJevAdapter = () => (jevAdapter ??= createJevAdapter(config));
  return (owner: string) => createDefaultAgent(config, service, owner, sharedJevAdapter(), stream);
}

/**
 * 给一次运行的事件流接上灵悟自有的两条旁路。
 *
 * - 用户提问打点 + 归档：提问只存在于请求体、不走事件流，必须在这里单独处理。
 * - 事件流镜像进账本（`stream.observe`）+ 助手正文归档（`archive.observe`）：都是 tap，
 *   底层 observable 只订阅一次，不会重复跑模型。
 *
 * 抽成独立函数的原因：CopilotKit 的 `use()` middleware 只在 `runAgent()` 内部生效，
 * 标准 AG-UI 入口直接调 `agent.run()` 拿不到 middleware，必须显式调用同一套旁路。
 */
export function observeRun(
  input: RunAgentInput,
  owner: string,
  source: Observable<BaseEvent>,
  deps: { stream: ConversationStream; archive: ConversationArchive },
): Observable<BaseEvent> {
  // 用户提问不走事件流（事件流只承载助手输出），时间只能在这里打点。
  // 只认本次输入的最后一条：`input.messages` 带着整段上下文，历史提问不能重新计时。
  const question = input.messages.at(-1);
  if (question?.role === "user") {
    void deps.stream
      .noteMessage(owner, input.threadId, question.id)
      .catch((error) => backgroundFailure("conversation.stream.note", error));
    // 提问正文同样只在请求入口可见，顺手归档一份——不 await，绝不阻塞对话。
    void deps.archive.userMessage(owner, input.threadId, {
      id: question.id,
      content: question.content,
    });
  }
  // 先镜像事件流，再在管道上搭归档旁路：底层 observable 只订阅一次，不会重复跑模型。
  return deps.archive.observe(
    owner,
    input.threadId,
    deps.stream.observe(owner, input.threadId, input.runId, source),
  );
}

/** 后端是否具备开始对话的条件（模型已配置或外部 AG-UI 端点有效）。 */
export async function chatConfigured(
  config: Config,
  service: AgentService,
  owner: string,
): Promise<boolean> {
  return config.agentBackend === "model"
    ? (await service.workspace.models.resolve(owner)).configured
    : agentConfigured(config);
}

export function makeRuntime(
  config: Config,
  service: AgentService,
  auth: Auth,
  intelligence: CopilotKitIntelligence | undefined,
  stream: ConversationStream,
  archive: ConversationArchive,
) {
  const createAgent = defaultAgentFactory(config, service, stream);
  const agents: AgentsFactory = async ({ request }) => {
    const owner = await auth.owner(request.headers.get("authorization") ?? undefined);
    const agent = createAgent(owner);
    // Mirror the exact events the runtime is about to transport into the app-owned
    // ledger. This is a tap, not a second model call: ordering and errors are preserved.
    agent.use((input, next) => observeRun(input, owner, next.run(input), { stream, archive }));
    return {
      default: agent,
      // 频道对话的旁路镜像代理：不调模型，只把本轮内容回放成事件写进云端。
      // 独立 agentId 让它走 `agent/<agentId>/run` 路由，又不会混进单聊线程列表。
      [CHANNEL_MIRROR_AGENT_ID]: new ChannelMirrorAgent(),
    };
  };
  const identifyUser = async (request: Request) => ({
    id: await auth.owner(request.headers.get("authorization") ?? undefined),
    name: "LingWu user",
  });
  // 缺 CPK 项目密钥时走 SDK 的 SSE/本地线程模式（无云端 Rich Threads），对话正文仍由
  // 本服务的 conversation_messages 归档 + 回放窗口承载（见 app.ts 的降级分支）。
  // SSE 模式不接受 intelligence 专属的 identifyUser / generateThreadNames 字段。
  const runtime = intelligence
    ? new CopilotRuntime({
        agents,
        intelligence,
        telemetryProperties: { accessibility_title: "LingWu" },
        identifyUser,
        generateThreadNames: false,
      })
    : new CopilotRuntime({
        agents,
        telemetryProperties: { accessibility_title: "LingWu" },
      });
  return createCopilotHonoHandler({ runtime, basePath: "/api/copilotkit" });
}
