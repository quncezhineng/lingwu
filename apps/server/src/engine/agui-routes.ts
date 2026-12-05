import type { AbstractAgent } from "@ag-ui/client";
import { type BaseEvent, EventType, type RunAgentInput, RunAgentInputSchema } from "@ag-ui/core";
import { Hono } from "hono";
import type { Observable } from "rxjs";
import { AppError } from "../errors.ts";
import { backgroundFailure } from "../log.ts";

/**
 * `/api/ag-ui` 的依赖：把灵悟已有的 Agent 执行链注入进来，路由本身不关心后端细节。
 *
 * 这样路由与 runtime 共用同一套 Agent 构造与旁路，既保证两条通道行为一致，又让本文件
 * 只负责「协议转换」这一件事（收标准请求、吐裸事件流）。
 */
export interface AguiRouteDeps {
  /** 后端是否具备开始对话的条件；未配置时返回 503，与 `/api/copilotkit/*` 行为一致。 */
  configured(owner: string): Promise<boolean>;
  /** 按 owner 构造默认对话 Agent（已可 `run`）。 */
  createAgent(owner: string): AbstractAgent;
  /** 给一次运行接上灵悟自有旁路（提问打点/归档 + 账本镜像 + 正文归档）。 */
  observeRun(
    owner: string,
    input: RunAgentInput,
    source: Observable<BaseEvent>,
  ): Observable<BaseEvent>;
}

/**
 * 把可观察的事件流编码成「裸」AG-UI SSE 字节流。
 *
 * 每个事件一帧 `data: <json>\n\n`，不套灵悟的 `seq/ts` 信封，符合 AG-UI 客户端
 * 的解析要求（客户端按 `\n\n` 分块、只认 `data:` 行）。
 *
 * 兜底规则：底层流报错时补一帧 `RUN_ERROR` 再关闭——协议要求事件流以结束事件收尾，
 * 否则客户端会一直等结束事件。客户端断开（`signal`）时退订，及时停掉正在跑的模型。
 */
function encodeAguiSse(
  events: Observable<BaseEvent>,
  signal: AbortSignal,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let subscription: { unsubscribe(): void } | undefined;
  let closed = false;
  const close = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (closed) return;
    closed = true;
    subscription?.unsubscribe();
    try {
      controller.close();
    } catch {
      // 消费者可能已经取消，关闭失败无需处理。
    }
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch (error) {
          closed = true;
          backgroundFailure("agui.stream.write", error);
        }
      };
      subscription = events.subscribe({
        next: send,
        error: (error) => {
          send({
            type: EventType.RUN_ERROR,
            message: error instanceof Error ? error.message : "The run failed",
          });
          close(controller);
        },
        complete: () => close(controller),
      });
      signal.addEventListener("abort", () => close(controller), { once: true });
    },
    cancel() {
      closed = true;
      subscription?.unsubscribe();
    },
  });
}

/**
 * 标准 AG-UI 服务端入口：`POST /api/ag-ui`。
 *
 * 收一个标准 `RunAgentInput`，返回**裸** AG-UI 事件流，因此任意 AG-UI 客户端
 * （OpenBot、Slack/Teams 频道、终端、其它 Agent）都能直连灵悟。事件同时照旧镜像进
 * 灵悟账本与正文归档（复用同一执行链，不重复跑模型）。
 *
 * 鉴权复用 `/api/*` 中间件注入的 `owner`（见 app.ts），天然按用户隔离。断线续传仍走
 * 灵悟自有的 `GET /api/conversation/stream/:threadId`，本入口保持协议纯净、不带
 * `Last-Event-ID`。详见 docs/技术方案-AG-UI进一步集成.md。
 */
export function aguiRoutes(deps: AguiRouteDeps) {
  const app = new Hono<{ Variables: { owner: string } }>();

  app.post("/", async (c) => {
    const owner = c.get("owner");
    if (!(await deps.configured(owner)))
      throw new AppError(
        "Configure a model and provider API key, or a valid AG-UI endpoint, to start chat",
        503,
      );
    // 请求体是 AG-UI 标准结构。这里用 safeParse 而非 parse：`RunAgentInputSchema`
    // 来自 `@ag-ui/core` 自带的 zod v3，与本服务依赖的 zod v4 不是同一个 ZodError 类，
    // 直接抛出不会被全局 onError 识别成校验错误（会误判成 502）。显式转 422 保持与
    // 其它接口一致的「非法输入 → 422」语义。
    const parsed = RunAgentInputSchema.safeParse(await c.req.json());
    if (!parsed.success)
      throw new AppError(
        parsed.error.issues.map((issue) => issue.message).join("; ") || "Invalid RunAgentInput",
        422,
      );
    const input = parsed.data;
    const agent = deps.createAgent(owner);
    const events = deps.observeRun(owner, input, agent.run(input));
    return new Response(encodeAguiSse(events, c.req.raw.signal), {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        // Nginx 等反代默认缓冲；此头保持分块实时下发。
        "X-Accel-Buffering": "no",
      },
    });
  });

  return app;
}
