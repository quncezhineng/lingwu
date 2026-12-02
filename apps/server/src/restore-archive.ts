/**
 * 把自有库里的单聊归档（`conversation_messages`）一次性「重放」回 CopilotKit，
 * 让被删掉、且只剩归档副本的历史重新出现在 App 左侧栏。
 *
 * 背景：单聊正文由 CopilotKit Rich Threads 托管，本地归档只是补充副本。左侧栏的线程
 * 列表来自 CopilotKit（`useThreads`），本地库没有「反向重建线程」的能力。一旦线程在云端
 * 被删除（例如 `cleanup-thread` 的删掉重建），即使归档还在，界面也看不到它。
 *
 * 为什么用「重放」：CopilotKit 平台**没有写消息的 REST 接口**，消息只能由「某个 agent 经
 * 运行时跑一遍」投递落库（见 `channel-mirror.ts` 的说明）。所以这里复用的就是这条既有通道：
 * 用一个**不调模型**的回放代理，把归档里的每条提问/回复原样转成 AG-UI 事件送进云端，
 * 云端按正常用户/助手消息保存。零模型调用、零费用。
 *
 * 用法（在仓库根目录执行；默认只体检、不投递）：
 *   pnpm thread:restore                           # 体检：列出「云端已缺失」的归档线程，不写
 *   pnpm thread:restore -- --apply                # 真正投递：为缺失线程重建并回放
 *   pnpm thread:restore -- --apply --owner <id>   # 只处理某个用户
 *   pnpm thread:restore -- --apply --thread <id>  # 只处理某个线程
 *   pnpm thread:restore -- --apply --include-existing  # 连云端已存在的线程也补（默认跳过）
 *
 * 幂等：同一个 messageId 反复投递会被云端按 id 去重，跑几次都不会产生重复。默认只补
 * 「云端缺失」的线程，避免往已有线程里灌入可能重复的助手消息。
 *
 * 「缺失线程」不能复用原 id：删除是软删除，原 id 的行还在，再创建会 409 约束冲突
 * （`getOrCreateThread` 的 getThread 404 → createThread 409 → getThread 再 404）。所以脚本
 * 会给缺失线程分配**一个全新 UUID**，把归档内容重放进新线程，它同样会出现在左侧栏
 * （左侧栏按 agentId=default 过滤，不认具体 id）。原 id → 新 id 的映射会打印出来。
 *
 * 注意：未配置 `DATABASE_URL` 时会读写本地嵌入式库（PGlite）。PGlite 是单写者，
 * 请先停掉正在运行的服务再执行，否则两个进程争用同一数据目录。
 */
import { AbstractAgent } from "@ag-ui/client";
import { type BaseEvent, EventType, type Message, type RunAgentInput } from "@ag-ui/core";
import {
  CopilotKitIntelligence,
  CopilotRuntime,
  createCopilotHonoHandler,
} from "@copilotkit/runtime/v2";
import { from, type Observable } from "rxjs";
import { ARCHIVE_KIND, type ArchivedMessage } from "./conversation-archive.ts";
import { createStore } from "./db.ts";

/** 每次向 Intelligence 要多少条线程；平台按页返回，靠 `nextCursor` 继续。 */
const PAGE_SIZE = 100;

/**
 * 恢复记录用的 kind：把「原归档线程 id → 恢复后的云端线程 id」记在自有库。
 *
 * 必需的原因：缺失线程是用**新 id** 重建的（原 id 无法复活），归档里始终是旧 id，
 * 仅看归档无法知道「是否已经恢复过」。没有这张表，重复执行会一遍遍新建线程、越滚越多。
 */
const RESTORE_KIND = "restored-threads";
type RestoreRecord = { id: string; threadId: string; at: string };

/** 只回放「提问 + 助手正文」；这里决定每轮 run 里助手回复的事件形态。 */
type ReplayReply = { id: string; text: string };

/**
 * 只做「回放」的代理：不调用任何模型，把本轮内容原样转成 AG-UI 事件。
 *
 * 与 `ChannelMirrorAgent` 同源：提问放在 `input.messages`（云端按用户消息保存），
 * 助手回复放在 `forwardedProps.replies`，由本代理转成 TEXT_MESSAGE 事件（云端按助手消息保存）。
 * 事件流以 RUN_STARTED 开头、RUN_FINISHED 收尾——AG-UI 的校验要求如此，否则整段会被丢弃。
 */
class ReplayAgent extends AbstractAgent {
  constructor() {
    // agentId 会被运行时按路由参数覆盖（见 handle-run.mjs），这里给个占位即可。
    super({ agentId: "default" });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    const replies =
      (input.forwardedProps as { replies?: ReplayReply[] } | undefined)?.replies ?? [];
    const events: BaseEvent[] = [
      { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
    ];
    for (const reply of replies) {
      if (!reply.text) continue;
      events.push({ type: EventType.TEXT_MESSAGE_START, messageId: reply.id, role: "assistant" });
      events.push({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: reply.id, delta: reply.text });
      events.push({ type: EventType.TEXT_MESSAGE_END, messageId: reply.id });
    }
    events.push({
      type: EventType.RUN_FINISHED,
      threadId: input.threadId,
      runId: input.runId,
      outcome: { type: "success" },
    });
    return from(events);
  }
}

/** 一轮对话：一条提问（可选）+ 紧随其后的若干助手回复，按其原始 messageId 回放。 */
type Turn = { question?: ArchivedMessage; replies: ArchivedMessage[] };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Args = {
  apply: boolean;
  includeExisting: boolean;
  owner?: string;
  thread?: string;
};

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, includeExisting: false };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === "--apply") args.apply = true;
    else if (item === "--include-existing") args.includeExisting = true;
    else if (item === "--owner") args.owner = argv[++i];
    else if (item === "--thread") args.thread = argv[++i];
  }
  return args;
}

/** 记录库地址脱敏后再打印，避免把密码写进终端日志。 */
function mask(value: string): string {
  return value.replace(/\/\/[^@/]*@/, "//***@");
}

/**
 * 把某线程的归档消息还原成「按时间先后排好序的若干轮」。
 *
 * 排序依据：归档是 upsert，`updated_at` 单调递增，`list()` 按 `updated_at DESC` 返回，
 * 因此把列表**反转**即得写入先后（≈ 对话先后）。不额外依赖 `at`（回填的历史没有 `at`）。
 */
function buildTurns(messages: ArchivedMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of [...messages].reverse()) {
    if (!message.text) continue;
    if (message.role === "user") {
      turns.push({ question: message, replies: [] });
      continue;
    }
    if (turns.length === 0) turns.push({ replies: [message] });
    else turns[turns.length - 1].replies.push(message);
  }
  return turns;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apiKey = process.env.CPK_INTELLIGENCE_API_KEY?.trim();
  if (!apiKey) {
    console.error(
      "[历史恢复] 缺少 CPK_INTELLIGENCE_API_KEY：消息在 CopilotKit 上，必须用同一个项目密钥才能写入。",
    );
    process.exit(1);
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.warn(
      "[历史恢复] 未设置 DATABASE_URL：将读写本地嵌入式库（DATA_DIR）。请确认服务已停止，避免与 PGlite 争用数据目录。",
    );
  } else {
    console.log(`[历史恢复] 目标：${mask(databaseUrl)}`);
  }
  console.log(
    `[历史恢复] ${args.apply ? "投递模式（会真的写入云端）" : "体检模式（不会写入）"}` +
      `${args.includeExisting ? " | 含已有线程" : " | 只补缺失线程"}`,
  );

  const db = await createStore({ databaseUrl, dataDir: process.env.DATA_DIR });
  const intelligence = new CopilotKitIntelligence({ apiKey });
  // 只含回放代理的迷你运行时：identifyUser 从请求头取 owner，线程归属 agentId=default，
  // 因而重建出来的线程会进入 App 左侧栏（左侧栏固定按 agentId=default 过滤）。
  const runtime = new CopilotRuntime({
    agents: async () => ({ default: new ReplayAgent() }),
    intelligence,
    identifyUser: async (request) => ({
      id: request.headers.get("x-lingwu-owner") ?? "",
      name: "LingWu restore",
    }),
    generateThreadNames: false,
  });
  const handler = createCopilotHonoHandler({ runtime, basePath: "/api/copilotkit" });
  const deliver = async (owner: string, input: RunAgentInput) => {
    for (let attempt = 1; ; attempt += 1) {
      const response = await handler.fetch(
        new Request("http://localhost/api/copilotkit/agent/default/run", {
          method: "POST",
          headers: { "content-type": "application/json", "x-lingwu-owner": owner },
          body: JSON.stringify(input),
        }),
      );
      const detail = await response.text().catch(() => "");
      if (response.ok) return;
      if (attempt >= 3) throw new Error(`回放失败：${response.status} ${detail}`);
      // 同一线程同一时刻只允许一个 run；上一轮还没跑完时稍后重试。
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  };

  try {
    const owners = args.owner ? [args.owner] : await db.allOwners();
    console.log(`[历史恢复] 待处理用户 ${owners.length} 个`);

    let scannedThreads = 0;
    let missingThreads = 0;
    let restoredThreads = 0;
    let restoredMessages = 0;
    for (const owner of owners) {
      // 云端当前已有的线程 id。即使 `--include-existing` 也要收集：已存在的线程沿用原 id
      // 回放，缺失的线程才分配新 id（见文件头说明），两者都依赖这张表。
      const existing = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await intelligence.listThreads({
          userId: owner,
          agentId: "default",
          includeArchived: true,
          limit: PAGE_SIZE,
          ...(cursor ? { cursor } : {}),
        });
        for (const thread of page.threads) existing.add(thread.id);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);

      // 已经恢复过的「原归档线程 id → 云端线程 id」。恢复会写新 id，归档里仍是旧 id，
      // 所以必须靠这张表判断是否处理过，否则重复执行会不断新建线程。
      const restored = new Map<string, string>();
      for (const rec of await db.list<RestoreRecord>(owner, RESTORE_KIND)) {
        restored.set(rec.id, rec.threadId);
      }

      const records = await db.list<ArchivedMessage>(owner, ARCHIVE_KIND);
      const byThread = new Map<string, ArchivedMessage[]>();
      for (const record of records) {
        if (args.thread && record.threadId !== args.thread) continue;
        if (!record.threadId || !record.text) continue;
        const bucket = byThread.get(record.threadId);
        if (bucket) bucket.push(record);
        else byThread.set(record.threadId, [record]);
      }

      for (const [threadId, messages] of byThread) {
        scannedThreads += 1;
        if (!UUID_RE.test(threadId)) {
          console.log(`[历史恢复] 跳过非 UUID 线程 id：${threadId}（owner=${owner}）`);
          continue;
        }
        const exists = existing.has(threadId);
        if (!args.includeExisting && exists) continue;
        const already = restored.get(threadId);
        if (already) {
          console.log(`[历史恢复] 跳过（已恢复过）：${threadId} → ${already}（owner=${owner}）`);
          continue;
        }
        missingThreads += 1;
        const turns = buildTurns(messages);
        // 已存在的线程沿用原 id；缺失的线程分配新 id（原 id 已被软删除占用，无法复活）。
        const targetId = exists ? threadId : crypto.randomUUID();
        console.log(
          `[历史恢复] ${args.apply ? "回放" : "待回放"} | ${threadId}` +
            `${exists ? "" : ` → 新线程 ${targetId}`} | owner=${owner}` +
            ` | ${messages.length} 条消息 / ${turns.length} 轮`,
        );
        if (!args.apply) continue;
        try {
          for (const turn of turns) {
            const input: RunAgentInput = {
              threadId: targetId,
              runId: crypto.randomUUID(),
              messages: turn.question
                ? [{ id: turn.question.id, role: "user", content: turn.question.text } as Message]
                : [],
              tools: [],
              context: [],
              state: {},
              forwardedProps: {
                replies: turn.replies.map((reply) => ({ id: reply.id, text: reply.text })),
              },
            };
            await deliver(owner, input);
          }
          // 记下映射，重复执行时跳过（否则会一次次新建线程）。
          await db.put<RestoreRecord>(owner, RESTORE_KIND, {
            id: threadId,
            threadId: targetId,
            at: new Date().toISOString(),
          });
          restoredThreads += 1;
          restoredMessages += messages.length;
          console.log(`[历史恢复] 已恢复 ${threadId}${exists ? "" : ` → ${targetId}`}`);
        } catch (error) {
          console.error(
            `[历史恢复] 恢复线程 ${threadId} 失败：`,
            error instanceof Error ? error.message : error,
          );
        }
      }
    }

    console.log(
      `[历史恢复] 完成：检查 ${scannedThreads} 个归档线程，其中云端缺失 ${missingThreads} 个，` +
        `实际恢复 ${restoredThreads} 个 / ${restoredMessages} 条消息。`,
    );
    if (!args.apply && missingThreads > 0) {
      console.log("[历史恢复] 这是体检模式。确认无误后加 --apply 真正写回。");
    }
  } finally {
    await db.close();
  }
}

await main();
