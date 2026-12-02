/**
 * 清理「超重」单聊线程：找出消息体积极大（从而每次冷读都慢）的线程，按需删除并重建主线程指针。
 *
 * 为什么需要它：早先 `agent_status` 工具会把整份工作区快照当作一条工具结果返回，
 * CopilotKit 会把它原样持久化进线程；云端读线程接口 `getThreadMessages` 没有分页/字段选择，
 * 每次冷读都要整段下载。代码已从源头修好（新线程不会再产生这种大消息），但**已落库的存量**
 * 无法改写（平台没有「改单条消息」接口），只能删掉该线程重建。
 *
 * 用法（在仓库根目录执行；默认只体检、不删除）：
 *   pnpm thread:cleanup                          # 列出各线程体积，从大到小，不删任何东西
 *   pnpm thread:cleanup -- --force               # 删除所有超过阈值的线程
 *   pnpm thread:cleanup -- --force --thread <id> # 只处理指定线程
 *   pnpm thread:cleanup -- --threshold 262144    # 自定义阈值（字节），默认 512 KiB
 *
 * 删掉主线程时会同步把该用户的「主线程指针」（conversation-settings/main）换成新 id，
 * 下次打开 App 会自动创建一个干净的主会话（旧历史随之丢失，这正是「删掉重建」的含义）。
 *
 * 注意：未配置 `DATABASE_URL` 时会读写本地嵌入式库（PGlite）。PGlite 是单写者，
 * 请先停掉正在运行的服务再执行，否则两个进程争用同一数据目录。
 */
import { randomUUID } from "node:crypto";
import { CopilotKitIntelligence } from "@copilotkit/runtime/v2";
import { createStore } from "./db.ts";

/** 每次向 Intelligence 要多少条线程；平台按页返回，靠 `nextCursor` 继续。 */
const PAGE_SIZE = 100;

/** 默认阈值：单线程消息总体积超过它就视为「超重」。 */
const DEFAULT_THRESHOLD = 512 * 1024;

/** 记录库地址脱敏后再打印，避免把密码写进终端日志。 */
function mask(value: string): string {
  return value.replace(/\/\/[^@/]*@/, "//***@");
}

/** 人类可读的体积，便于快速判断「这条线程有多重」。 */
function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

type Args = { force: boolean; thread?: string; threshold: number };

function parseArgs(argv: string[]): Args {
  const args: Args = { force: false, threshold: DEFAULT_THRESHOLD };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === "--force") args.force = true;
    else if (item === "--thread") args.thread = argv[++i];
    else if (item === "--threshold") args.threshold = Number(argv[++i]);
  }
  if (!Number.isFinite(args.threshold) || args.threshold <= 0) {
    args.threshold = DEFAULT_THRESHOLD;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apiKey = process.env.CPK_INTELLIGENCE_API_KEY?.trim();
  if (!apiKey) {
    console.error(
      "[线程清理] 缺少 CPK_INTELLIGENCE_API_KEY：消息在 CopilotKit 上，必须用同一个项目密钥才能读写。",
    );
    process.exit(1);
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.warn(
      "[线程清理] 未设置 DATABASE_URL：将读写本地嵌入式库（DATA_DIR）。请确认服务已停止，避免与 PGlite 争用数据目录。",
    );
  } else {
    console.log(`[线程清理] 目标：${mask(databaseUrl)}`);
  }
  console.log(
    `[线程清理] 阈值 ${human(args.threshold)}${args.force ? "（--force：会真的删除）" : "（体检模式：不会删除）"}`,
  );

  const db = await createStore({ databaseUrl, dataDir: process.env.DATA_DIR });
  const intelligence = new CopilotKitIntelligence({ apiKey });

  try {
    const owners = await db.allOwners();
    console.log(`[线程清理] 待检查用户 ${owners.length} 个`);

    let scanned = 0;
    let deleted = 0;
    let rebuilt = 0;
    for (const owner of owners) {
      // 主线程指针：删到它时要把这条记录换成新线程，App 下次打开才会自动重建。
      const main = await db.get<{ id: string; threadId: string }>(
        owner,
        "conversation-settings",
        "main",
      );

      let cursor: string | undefined;
      do {
        let page: Awaited<ReturnType<CopilotKitIntelligence["listThreads"]>>;
        try {
          page = await intelligence.listThreads({
            userId: owner,
            // 本应用的 runtime 只注册了 `default` 这一个 agent（见 agent.ts）。
            agentId: "default",
            includeArchived: true,
            limit: PAGE_SIZE,
            ...(cursor ? { cursor } : {}),
          });
        } catch (error) {
          console.error(
            `[线程清理] 读取用户 ${owner} 的线程列表失败：`,
            error instanceof Error ? error.message : error,
          );
          break;
        }

        for (const thread of page.threads) {
          if (args.thread && thread.id !== args.thread) continue;
          scanned += 1;

          let messages: Awaited<
            ReturnType<CopilotKitIntelligence["getThreadMessages"]>
          >["messages"];
          try {
            messages = (
              await intelligence.getThreadMessages({ threadId: thread.id, userId: owner })
            ).messages;
          } catch (error) {
            console.error(
              `[线程清理] 读取线程 ${thread.id} 的消息失败：`,
              error instanceof Error ? error.message : error,
            );
            continue;
          }

          const total = JSON.stringify(messages).length;
          const largest = messages.reduce(
            (max, message) => Math.max(max, JSON.stringify(message).length),
            0,
          );
          const isMain = main?.threadId === thread.id;
          const oversized = total >= args.threshold;
          if (!oversized && !args.thread) continue;

          console.log(
            `[线程清理] ${oversized ? "超重" : "指定"} | ${thread.id}` +
              `${isMain ? "（主线程）" : ""} | 共 ${messages.length} 条 / ${human(total)}` +
              ` | 最大单条 ${human(largest)} | owner=${owner}`,
          );

          const shouldDelete = args.force && (oversized || args.thread === thread.id);
          if (!shouldDelete) continue;

          try {
            await intelligence.deleteThread({
              threadId: thread.id,
              userId: owner,
              agentId: "default",
            });
            deleted += 1;
            console.log(`[线程清理] 已删除 ${thread.id}`);
          } catch (error) {
            console.error(
              `[线程清理] 删除线程 ${thread.id} 失败：`,
              error instanceof Error ? error.message : error,
            );
            continue;
          }

          if (isMain) {
            // 主线程被删掉后，把指针换成一个全新的 id 并标记 existing:false；
            // 下次 GET /api/main-thread 会经 getOrCreateThread 在云端新建一个空会话。
            await db.put(owner, "conversation-settings", {
              id: "main",
              threadId: randomUUID(),
              existing: false,
            });
            rebuilt += 1;
            console.log(`[线程清理] 已为 ${owner} 重建主线程指针`);
          }
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
    }

    console.log(
      `[线程清理] 完成：检查 ${scanned} 个线程，删除 ${deleted} 个，重建主线程指针 ${rebuilt} 个。`,
    );
  } finally {
    await db.close();
  }
}

await main();
