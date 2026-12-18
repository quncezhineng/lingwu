import { Hono } from "hono";
import { z } from "zod";
import type { AgentService } from "./service.ts";

type Env = { Variables: { owner: string } };

/** 标的公告，挂在 `/api/announcements`。 */
export function announcementRoutes(service: AgentService): Hono<Env> {
  const app = new Hono<Env>();
  app.get("/:symbol", async (c) => {
    const limit = z.coerce.number().int().min(1).max(50).default(20).parse(c.req.query("limit"));
    return c.json(
      await service.announcements.list(c.req.param("symbol"), limit, { owner: c.get("owner") }),
    );
  });
  return app;
}
