import { Hono } from "hono";
import { z } from "zod";
import { backgroundFailure } from "../log.ts";
import type { AgentService } from "./service.ts";
import { suggestFollowUps } from "./suggestions.ts";

type Env = { Variables: { owner: string } };

/**
 * 对话追问建议，挂载在 `/api/suggestions`。
 *
 * 前端在助手「最新一条回复」稳定后调用一次，传回最近几轮消息；服务端结合「用户
 * 刚才的提问 + 助手刚才的回复 + 用户的全部长期记忆」让模型现想三条追问。模型不可用
 * 或调用失败时一律返回空数组，前端不展示建议即可，绝不影响对话主链路。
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
    const owner = c.get("owner");
    const resolved = await service.workspace.models.resolve(owner);
    if (!resolved.configured || !resolved.model) return c.json({ suggestions: [] });
    // 用户的全部长期记忆：按新→旧排列后交给模型当出题背景（条数/字符裁剪在提示词侧兜底）。
    const memories = await service.db
      .list<{ text?: string; createdAt?: string }>(owner, "memories")
      .then((rows) =>
        rows
          .filter((row) => typeof row.text === "string" && row.text.trim().length > 0)
          .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
          .map((row) => (row.text ?? "").trim()),
      );
    try {
      const suggestions = await suggestFollowUps({
        model: resolved.model,
        connection: resolved.connection,
        turns,
        memories,
      });
      return c.json({ suggestions });
    } catch (error) {
      backgroundFailure("suggestions.followUps", error);
      return c.json({ suggestions: [] });
    }
  });
  return app;
}
