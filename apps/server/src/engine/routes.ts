import { Hono } from "hono";
import { z } from "zod";
import type {
  AgentIdentity,
  AgentMemory,
  AgentNotification,
} from "../../../../packages/domain/src/agent.ts";
import {
  createTaskSchema,
  DEFAULT_MEMORY_CATEGORY,
  MEMORY_CATEGORIES,
} from "../../../../packages/domain/src/agent.ts";
import { AppError } from "../errors.ts";
import { markAllNotificationsRead } from "../notifications.ts";
import { AGENT_COMMUNICATION_VALUES, AGENT_TONE_VALUES } from "./agent-persona.ts";
import { MEMORY_SETTLE_SETTINGS_ID, readMutedMemorySettleKeys } from "./memory-settle.ts";
import type { AgentService } from "./service.ts";

const text = z.string().trim().min(1).max(4000);
const memorySchema = z.object({
  text,
  source: z.string().trim().min(1).max(200).optional(),
  category: z.enum(MEMORY_CATEGORIES).optional(),
  /** 归属 Agent（多 Agent 隔离）；缺省归 "default"。 */
  agentId: z.string().trim().min(1).max(128).optional(),
  /** 记忆类型；缺省 fact。 */
  kind: z.enum(["fact", "thesis", "analysis", "decision"]).optional(),
});
const memorySettleSchema = z.object({
  /** 记忆归属键：单聊为 agentId，频道为 channelId。 */
  key: z.string().trim().min(1).max(200),
  /** true = 关闭该归属的自动沉淀（加入静音名单），false = 重新开启。 */
  muted: z.boolean(),
});
const memorySettlePurgeSchema = z.object({
  /** 只清理该归属的自动记忆；缺省则清理账户下全部自动沉淀记忆。 */
  key: z.string().trim().min(1).max(200).optional(),
});
const goalPatchSchema = z.object({
  status: z.enum(["active", "paused", "completed"]).optional(),
  milestones: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        title: z.string().trim().min(1).max(200),
        done: z.boolean(),
      }),
    )
    .max(100)
    .optional(),
});

export function agentRoutes(service: AgentService): Hono<{ Variables: { owner: string } }> {
  const app = new Hono<{ Variables: { owner: string } }>();
  app.get("/", async (c) => c.json(await service.snapshot(c.get("owner"))));
  app.post("/artifacts/:id/brief", async (c) =>
    c.json(await service.ensureChatBrief(c.get("owner"), c.req.param("id"))),
  );
  app.post("/tasks", async (c) => {
    const { requestId, ...input } = createTaskSchema
      .extend({ requestId: z.string().min(1).max(200).optional() })
      .parse(await c.req.json());
    return c.json(await service.createTask(c.get("owner"), input, requestId), 201);
  });
  app.get("/tasks/:id", async (c) =>
    c.json(await service.detail(c.get("owner"), c.req.param("id"))),
  );
  app.post("/tasks/:id/control", async (c) => {
    const { action } = z
      .object({ action: z.enum(["pause", "resume", "cancel", "retry"]) })
      .parse(await c.req.json());
    return c.json(await service.control(c.get("owner"), c.req.param("id"), action));
  });
  app.post("/tasks/:id/input", async (c) => {
    const body = z
      .object({
        answer: z.string().trim().min(1).max(12000),
        fields: z
          .record(z.string().min(1).max(300), z.union([z.string().max(12000), z.boolean()]))
          .optional(),
      })
      .parse(await c.req.json());
    return c.json(
      await service.answer(c.get("owner"), c.req.param("id"), body.answer, body.fields),
    );
  });
  app.post("/goals", async (c) =>
    c.json(await service.createGoal(c.get("owner"), await c.req.json()), 201),
  );
  app.post("/goals/:id", async (c) => {
    const body = goalPatchSchema.parse(await c.req.json());
    return c.json(await service.updateGoal(c.get("owner"), c.req.param("id"), body));
  });
  app.post("/goals/:id/milestones/:milestoneId", async (c) => {
    const { done } = z.object({ done: z.boolean() }).parse(await c.req.json());
    return c.json(
      await service.setMilestoneDone(
        c.get("owner"),
        c.req.param("id"),
        c.req.param("milestoneId"),
        done,
      ),
    );
  });
  app.post("/monitors", async (c) =>
    c.json(await service.createMonitor(c.get("owner"), await c.req.json()), 201),
  );
  app.post("/monitors/:id", async (c) =>
    c.json(await service.updateMonitor(c.get("owner"), c.req.param("id"), await c.req.json())),
  );
  app.post("/monitors/:id/control", async (c) => {
    const { action } = z
      .object({ action: z.enum(["pause", "resume", "stop", "check"]) })
      .parse(await c.req.json());
    return c.json(await service.controlMonitor(c.get("owner"), c.req.param("id"), action));
  });
  app.post("/ideas/refresh", async (c) => c.json(await service.refreshIdeas(c.get("owner"))));
  app.post("/ideas/:id", async (c) => {
    const body = z
      .object({
        action: z.enum(["accept", "dismiss"]),
        prompt: z.string().trim().min(1).max(12000).optional(),
      })
      .parse(await c.req.json());
    return c.json(
      await service.decideIdea(c.get("owner"), c.req.param("id"), body.action, body.prompt),
    );
  });
  app.post("/memories", async (c) => {
    const body = memorySchema.parse(await c.req.json());
    // 统一走 saveMemory：带 agentId / kind，并双写 Hindsight。
    return c.json(
      await service.saveMemory(c.get("owner"), {
        agentId: body.agentId ?? "default",
        kind: body.kind ?? "fact",
        text: body.text,
        source: body.source ?? "You",
        category: body.category ?? DEFAULT_MEMORY_CATEGORY,
        tags: body.category ? [body.category] : [],
      }),
      201,
    );
  });
  app.post("/memories/:id", async (c) => {
    const body = memorySchema.parse(await c.req.json());
    const memory = await service.db.compareAndSwap<AgentMemory>(
      c.get("owner"),
      "memories",
      c.req.param("id"),
      {},
      { ...body, updatedAt: new Date().toISOString() },
    );
    if (!memory) throw new AppError("Memory not found", 404);
    return c.json(memory);
  });
  app.post("/memories/:id/forget", async (c) => {
    if (!(await service.forgetMemory(c.get("owner"), c.req.param("id"))))
      throw new AppError("Memory not found", 404);
    return c.json({ ok: true });
  });
  // 自动沉淀记忆的可控性：全局总闸（只读）+ 账户级静音名单 + 一键清理自动记忆。
  const memorySettleState = async (owner: string) => ({
    // 总闸来自服务端配置（环境变量），用户侧只读；为 false 时任何归属都不再自动沉淀。
    enabled: service.config.memorySettleEnabled !== false,
    muted: [...(await readMutedMemorySettleKeys(service.db, owner))],
  });
  app.get("/memory-settle", async (c) => c.json(await memorySettleState(c.get("owner"))));
  app.post("/memory-settle", async (c) => {
    const owner = c.get("owner");
    const { key, muted } = memorySettleSchema.parse(await c.req.json());
    const current = await readMutedMemorySettleKeys(service.db, owner);
    if (muted) current.add(key);
    else current.delete(key);
    await service.db.put(owner, "settings", {
      id: MEMORY_SETTLE_SETTINGS_ID,
      muted: [...current],
    });
    return c.json(await memorySettleState(owner));
  });
  app.post("/memory-settle/purge", async (c) => {
    const { key } = memorySettlePurgeSchema.parse(await c.req.json().catch(() => ({})));
    return c.json({ removed: await service.purgeAutoMemories(c.get("owner"), key) });
  });
  // 全局记忆中枢（右侧栏）：聚合所有 Agent 的记忆与分布。
  app.get("/memory-hub", async (c) => {
    const owner = c.get("owner");
    const [hub, agents] = await Promise.all([service.memoryHub(owner), service.listAgents(owner)]);
    return c.json({ ...hub, agents });
  });
  // 单 Agent 专属记忆（左侧栏 Agent 详情页）。
  app.get("/agents/:agentId/memories", async (c) => {
    return c.json(await service.agentMemories(c.get("owner"), c.req.param("agentId")));
  });
  app.post("/identity", async (c) => {
    const body = z
      .object({
        name: z.string().trim().min(1).max(80),
        nameCustomized: z.boolean().optional(),
        tagline: z.string().trim().max(60).optional(),
        tone: z.enum(AGENT_TONE_VALUES),
        communication: z.enum(AGENT_COMMUNICATION_VALUES).optional(),
        style: z.string().trim().max(1000).optional(),
        userName: z.string().trim().max(60).optional(),
        avatar: z
          .enum(["avatar1", "avatar2", "avatar3", "avatar4", "avatar5", "avatar6"])
          .optional(),
        showChatUpdates: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const owner = c.get("owner");
    await service.ensure(owner);
    const identity = await service.db.compareAndSwap<AgentIdentity>(
      owner,
      "agent-settings",
      "identity",
      {},
      body,
    );
    if (!identity) throw new AppError("Agent identity changed; refresh and try again", 409);
    return c.json(identity);
  });
  app.get("/notifications", async (c) =>
    c.json(await service.db.list<AgentNotification>(c.get("owner"), "notifications")),
  );
  app.post("/notifications/read-all", async (c) => {
    const updated = await markAllNotificationsRead(service.db, c.get("owner"));
    return c.json({ updated });
  });
  app.post("/notifications/:id/read", async (c) => {
    const notification = await service.db.compareAndSwap<AgentNotification>(
      c.get("owner"),
      "notifications",
      c.req.param("id"),
      {},
      { read: true },
    );
    if (!notification) throw new AppError("Notification not found", 404);
    return c.json(notification);
  });
  app.post("/sample-page", async (c) => {
    if (service.config.mode !== "sample") throw new AppError("Not found", 404);
    const body = z.object({ text: z.string().max(100000) }).parse(await c.req.json());
    await service.db.put(c.get("owner"), "sample-pages", { id: "availability", text: body.text });
    return c.json({ ok: true });
  });
  return app;
}
