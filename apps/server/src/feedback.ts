/**
 * 意见反馈：`POST /api/feedback`。
 *
 * 用户在设置页提交的建议/问题会真正落库（`Store` 的 `feedback` kind，按 owner 隔离），
 * 不走模型、不外发；附图只保存文件 id 引用，图片本体由统一的文件导入接口托管。
 *
 * 与「通知连接」一样，路由挂在 `/api/*` 鉴权中间件之后，owner 取自现有登录态。
 */
import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { z } from "zod";
import type { Store } from "./db.ts";

const FEEDBACK_KIND = "feedback";

/** 附图上限，与移动端表单保持一致。 */
export const MAX_FEEDBACK_IMAGES = 9;

export const createFeedbackSchema = z.object({
  category: z.enum(["feature", "bug", "other"]),
  // 正文 10-500 字：太短无信息量，太长说明写错了地方。
  content: z.string().trim().min(10).max(500),
  // 已导入工作区的文件 id 列表（图片本体不重复上传）。
  images: z.array(z.string().trim().min(1).max(200)).max(MAX_FEEDBACK_IMAGES).optional(),
  contact: z.string().trim().max(120).optional(),
});

export type CreateFeedbackInput = z.infer<typeof createFeedbackSchema>;

/** 一条反馈的持久化形态。 */
export interface FeedbackRecord {
  id: string;
  user_id: string;
  category: CreateFeedbackInput["category"];
  content: string;
  images: string[];
  contact?: string;
  created_at: string;
}

export class FeedbackService {
  constructor(private readonly db: Store) {}

  /** 写入一条反馈；同一 owner 的反馈按提交时间倒序可由 `list` 读出。 */
  async submit(
    owner: string,
    input: CreateFeedbackInput,
  ): Promise<{ id: string; createdAt: string }> {
    const at = new Date().toISOString();
    const record: FeedbackRecord = {
      id: randomUUID(),
      user_id: owner,
      category: input.category,
      content: input.content,
      images: input.images ?? [],
      ...(input.contact ? { contact: input.contact } : {}),
      created_at: at,
    };
    await this.db.put(owner, FEEDBACK_KIND, record);
    return { id: record.id, createdAt: at };
  }
}

export function feedbackRoutes(
  app: Hono<{ Variables: { owner: string } }>,
  deps: { service: FeedbackService },
) {
  app.post("/api/feedback", async (c) => {
    const input = createFeedbackSchema.parse(await c.req.json());
    const result = await deps.service.submit(c.get("owner"), input);
    return c.json({ feedback: result }, 201);
  });
}
