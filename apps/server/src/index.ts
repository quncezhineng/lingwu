import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import type { Config } from "./config.ts";
import { readConfig } from "./config.ts";
import type { Store } from "./db.ts";
import { createStore } from "./db.ts";
import { backgroundFailure, describeError, silenceMissingThreadLogs } from "./log.ts";
import { getMarketDataHealth } from "./market-data-health.ts";
import { getPdfHealth } from "./pdf-health.ts";

// 已经在读历史链路里把「云端线程缺失」按空历史处理了（见 app.ts），
// 这里再压掉 SDK 自己那条重复报错，避免打开首页/会话时刷屏。
silenceMissingThreadLogs();

const config = readConfig();
/**
 * PGlite 的 dist 是上万个字符挤在一行的产物。数据库初始化抛错时顶层 await 没人接住，
 * Node 会把那一整行源码打出来，真正的 `Error:` 被推到 100KB 之后，部署日志里等于看不见。
 * 这里把它收成一行，带上 DATA_DIR 与错误码，失败原因才读得出来。
 */
async function openStore(settings: Config): Promise<Store> {
  try {
    return await createStore({
      dataDir: `${settings.dataDir}/postgres`,
      databaseUrl: settings.databaseUrl,
    });
  } catch (error) {
    const detail = describeError(error);
    const code = (error as { code?: unknown } | null)?.code;
    console.error(
      `[LingWu] 数据库初始化失败 · DATA_DIR=${settings.dataDir}${settings.databaseUrl ? " · DATABASE_URL" : ""}` +
        `${code ? ` · code=${String(code)}` : ""} · node=${process.version} · ${detail.slice(0, 400)}`,
    );
    process.exit(1);
  }
}

const db = await openStore(config);
await db.recoverInterruptedActions();
const { app, agent, conversationStream, notifyDispatcher } = await createApp(db, config);
if (config.taskWorkerEnabled) {
  agent.start();
  // 出站通知队列循环跟任务 worker 跑在同一个进程里：CAS 抢占保证多进程也只投一次。
  notifyDispatcher.start();
}
// Startup self-check: log whether python3 + akshare is usable so a deployment that
// silently falls back to Yahoo for A-shares is visible in logs, not only /api/health.
void getMarketDataHealth()
  .refresh(true)
  .catch((error) => backgroundFailure("startup self-check", error));
// Financial-report PDF uploads need poppler's pdftotext; probe at boot so the
// phase=pdf-self-check log and /api/health are populated before the first check.
void getPdfHealth()
  .refresh(true)
  .catch((error) => backgroundFailure("startup self-check", error));
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () =>
  console.log(`LingWu ${config.mode} API ready at ${config.publicUrl}`),
);
// Node 默认 5 秒就关闭空闲的 keep-alive 连接，而浏览器会把连接在池里留更久。
// 复用一条刚被服务端关闭的 socket 发送 POST 时，浏览器不会像 GET 那样静默重试，
// 而是直接抛 “Failed to fetch”（对话里的 run 请求就是这样偶发失败的）。
// 把空闲窗口放到常见代理 60 秒超时之上，socket 复用才安全。
const sockets = server as unknown as { keepAliveTimeout: number; headersTimeout: number };
sockets.keepAliveTimeout = 65_000;
sockets.headersTimeout = 66_000;
const shutdown = () => {
  server.close(() => {
    void agent
      .stop()
      .then(() => notifyDispatcher.stop())
      .then(() => conversationStream.close())
      .then(() => db.close())
      .then(() => process.exit(0));
  });
  // SSE replies stay open by design, so `close()` alone would wait forever.
  (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
