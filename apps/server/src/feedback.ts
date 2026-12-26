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

/** 只读后台的筛选条件：按类型、按提交时间区间（两端都含）。 */
export interface FeedbackQuery {
  category?: CreateFeedbackInput["category"];
  /** 起始时间；`YYYY-MM-DD` 视为当天 00:00:00.000（UTC）。 */
  from?: string;
  /** 结束时间；`YYYY-MM-DD` 视为当天 23:59:59.999（UTC）。 */
  to?: string;
}

/**
 * 把筛选输入解析为时间戳毫秒；非法输入返回 undefined，表示该端不加限制。
 * 只给日期（`YYYY-MM-DD`）时补上当天边界，让「今天到明天」这类筛选更符合直觉。
 */
function parseRange(value: string, edge: "start" | "end"): number | undefined {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const suffix = edge === "start" ? "T00:00:00.000Z" : "T23:59:59.999Z";
  const ms = Date.parse(dateOnly ? `${value}${suffix}` : value);
  return Number.isNaN(ms) ? undefined : ms;
}

export class FeedbackService {
  constructor(private readonly db: Store) {}

  /**
   * 跨 owner 读取反馈，供只读后台使用（运营/产品同学不看数据库、也不需登录具体账号）。
   *
   * 复用 `Store.scan`（跨 owner 扫描）：反馈是人工提交量级、数据量小，一次性取回后在内存里
   * 按类型/时间过滤并按提交时间倒序，避免为每种筛选组合各写一条 SQL。`user_id` 即记录
   * owner，后台据此展示「这条反馈来自哪个账号」。
   */
  async list(query: FeedbackQuery = {}): Promise<FeedbackRecord[]> {
    const rows = await this.db.scan<FeedbackRecord>(FEEDBACK_KIND);
    const from = query.from ? parseRange(query.from, "start") : undefined;
    const to = query.to ? parseRange(query.to, "end") : undefined;
    return rows
      .map((row) => row.value)
      .filter((record) => {
        if (query.category && record.category !== query.category) return false;
        const at = Date.parse(record.created_at);
        if (Number.isNaN(at)) return from === undefined && to === undefined;
        if (from !== undefined && at < from) return false;
        if (to !== undefined && at > to) return false;
        return true;
      })
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  }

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
