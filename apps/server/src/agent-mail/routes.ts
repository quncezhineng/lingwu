import type { Hono } from "hono";
import { z } from "zod";
import { agentMailConfig, type Config } from "../config.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
import { checkHandle, claimAddress, listAddresses, retireAddress, viewOf } from "./addresses.ts";
import { listSuppressions, removeSuppression } from "./quota.ts";

const claimSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
  handle: z.string().trim().min(1).max(40),
});

export function agentMailRoutes(
  app: Hono<{ Variables: { owner: string } }>,
  deps: {
    db: Store;
    config: Config;
    audit?: (owner: string, action: string, metadata: Record<string, unknown>) => void;
  },
) {
  const settings = () => agentMailConfig(deps.config);
  const enabled = () => {
    if (!settings().enabled) throw new AppError("Not found", 404, "agentmail_disabled");
  };
  app.get("/api/agent-mail/addresses", async (c) => {
    enabled();
    const rows = await listAddresses(deps.db, c.get("owner"));
    return c.json({
      domain: settings().domain,
      items: rows.map((row) => viewOf(settings(), row)),
    });
  });
  app.get("/api/agent-mail/handle-check", async (c) => {
    enabled();
    return c.json(await checkHandle(deps.db, c.get("owner"), c.req.query("handle") ?? ""));
  });
  app.post("/api/agent-mail/addresses", async (c) => {
    enabled();
    const input = claimSchema.parse(await c.req.json().catch(() => ({})));
    const owner = c.get("owner");
    const row = await claimAddress(deps.db, owner, input.agentId, input.handle.toLowerCase());
    const view = viewOf(settings(), row);
    deps.audit?.(owner, "agentmail_claim", { agentId: row.id, address: view.address });
    return c.json(view, 201);
  });
  app.post("/api/agent-mail/addresses/:agentId/retire", async (c) => {
    enabled();
    const owner = c.get("owner");
    const agentId = c.req.param("agentId");
    const retired = await retireAddress(deps.db, owner, agentId);
    if (retired) deps.audit?.(owner, "agentmail_retire", { agentId });
    return c.json({ retired });
  });
  app.get("/api/agent-mail/suppressions", async (c) => {
    enabled();
    return c.json({ items: await listSuppressions(deps.db, c.get("owner")) });
  });
  app.delete("/api/agent-mail/suppressions/:address", async (c) => {
    enabled();
    await removeSuppression(deps.db, c.get("owner"), decodeURIComponent(c.req.param("address")));
    return c.json({ ok: true });
  });
}
