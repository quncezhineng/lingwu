import type { Hono } from "hono";
import { z } from "zod";
import type { Store } from "./db.ts";
import { readUsageCounters, recordAgentImport } from "./usage.ts";

const importSchema = z.object({ key: z.string().trim().min(1).max(256) });

/**
 * 使用计数接口。
 * - `GET /api/usage-counters`：读全部计数（技能 / 连接器 / 智能体），一次供给三处市场卡片；
 * - `POST /api/usage/agent-import`：上报一次「智能体导入」。技能与连接器的计数在服务端
 *   调用点（use_skill / invokeConnection）就地累加，无需前端上报。
 */
export function usageRoutes(app: Hono<{ Variables: { owner: string } }>, deps: { db: Store }) {
  app.get("/api/usage-counters", async (c) => {
    c.get("owner");
    return c.json(await readUsageCounters(deps.db));
  });
  app.post("/api/usage/agent-import", async (c) => {
    c.get("owner");
    const { key } = importSchema.parse(await c.req.json().catch(() => ({})));
    await recordAgentImport(deps.db, key);
    return c.json({ ok: true });
  });
}
