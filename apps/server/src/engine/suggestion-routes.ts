import { Hono } from "hono";
import { z } from "zod";
import { backgroundFailure } from "../log.ts";
import type { AgentService } from "./service.ts";
import { suggestFollowUps } from "./suggestions.ts";

type Env = { Variables: { owner: string } };

/**
 * 对话追问建议，挂载在 `/api/suggestions`。
 *
 * 前端在助手「最新一条回复」稳定后调用一次，传回最近几轮消息；模型不可用或调用
 * 失败时一律返回空数组，前端不展示建议即可，绝不影响对话主链路。
 */
export function suggestionRoutes(service: AgentService): Hono<Env> {
  const app = new Hono<Env>();
  app.post("/", async (c) => {
    const body = z
      .object({
        messages: z
          .array(
            z.object({
              role: z.enum(["user", "assistant"]),
              content: z.string().max(8000),
            }),
          )
          .max(12)
          .default([]),
      })
      .parse(await c.req.json().catch(() => ({})));
    const turns = body.messages.filter((message) => message.content.trim().length > 0);
    if (turns.length === 0) return c.json({ suggestions: [] });
    const resolved = await service.workspace.models.resolve(c.get("owner"));
    if (!resolved.configured || !resolved.model) return c.json({ suggestions: [] });
    try {
      const suggestions = await suggestFollowUps({
        model: resolved.model,
        connection: resolved.connection,
        turns,
      });
      return c.json({ suggestions });
    } catch (error) {
      backgroundFailure("suggestions.followUps", error);
      return c.json({ suggestions: [] });
    }
  });
  return app;
}
