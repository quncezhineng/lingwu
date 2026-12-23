/**
 * 通知连接接口：`/api/notify-connections`。
 *
 * 挂在 `channels` 之外是刻意的：灵悟的「频道」是多 Agent 群聊，通知连接是账号级出站通知。
 * 全部接口都要求登录，owner 取自现有鉴权；别人的连接按 owner 隔离，读不到改不了。
 * 没有「模型代填任意 webhook」的接口：保存与测试都只作用于当前登录账号。
 */
import type { Hono } from "hono";
import { z } from "zod";
import type { NotifyDispatcher } from "./outbox.ts";
import type { NotifyService } from "./service.ts";
import { NOTIFY_PLATFORMS } from "./types.ts";

const putSchema = z.object({
  // 字段 key → 值，键名由各平台字段表定义（webhook / secret / botToken / appSecret…）。
  credentials: z.record(z.string().max(40), z.string().max(2000)).optional(),
  targetName: z.string().max(80).optional(),
});

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

export function notifyConnectionRoutes(
  app: Hono<{ Variables: { owner: string } }>,
  deps: { service: NotifyService; dispatcher: NotifyDispatcher },
) {
  app.get("/api/notify-connections", async (c) => {
    const items = await deps.service.list(c.get("owner"));
    return c.json({
      items,
      platforms: NOTIFY_PLATFORMS.map((meta) => ({
        platform: meta.platform,
        name: meta.name,
        summary: meta.summary,
        fields: meta.fields,
      })),
    });
  });
  app.put("/api/notify-connections/:platform", async (c) => {
    const input = putSchema.parse(await c.req.json().catch(() => ({})));
    return c.json(await deps.service.upsert(c.get("owner"), c.req.param("platform"), input));
  });
  app.patch("/api/notify-connections/:platform", async (c) => {
    const input = patchSchema.parse(await c.req.json().catch(() => ({})));
    return c.json(await deps.service.patch(c.get("owner"), c.req.param("platform"), input));
  });
  app.post("/api/notify-connections/:platform/test", async (c) =>
    c.json(await deps.dispatcher.test(c.get("owner"), c.req.param("platform"))),
  );
  app.post("/api/notify-connections/:platform/disconnect", async (c) =>
    c.json(await deps.service.disconnect(c.get("owner"), c.req.param("platform"))),
  );
}
