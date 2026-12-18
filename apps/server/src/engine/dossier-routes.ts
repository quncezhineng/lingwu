import { Hono } from "hono";
import type { DossierFields } from "../../../../packages/domain/src/dossier.ts";
import { dossierFieldsSchema } from "../../../../packages/domain/src/dossier.ts";
import type { AgentService } from "./service.ts";

type Env = { Variables: { owner: string } };

/** 只保留请求里显式给出的字段组，避免用 `undefined` 覆盖已有值。 */
function patchFrom(body: unknown): DossierFields {
  const parsed = dossierFieldsSchema.parse(body);
  const patch: DossierFields = {};
  for (const [key, value] of Object.entries(parsed))
    if (value !== undefined) (patch as Record<string, unknown>)[key] = value;
  return patch;
}

/** 标的底座，挂在 `/api/dossiers`。 */
export function dossierRoutes(service: AgentService): Hono<Env> {
  const app = new Hono<Env>();
  app.get("/", async (c) => c.json({ dossiers: await service.dossiers.list(c.get("owner")) }));
  app.get("/:symbol", async (c) =>
    c.json(await service.dossiers.get(c.get("owner"), c.req.param("symbol"))),
  );
  app.post("/:symbol/refresh", async (c) =>
    c.json(await service.dossiers.refresh(c.get("owner"), c.req.param("symbol"))),
  );
  app.put("/:symbol/fields", async (c) =>
    c.json(
      await service.dossiers.updateFields(
        c.get("owner"),
        c.req.param("symbol"),
        patchFrom(await c.req.json()),
      ),
    ),
  );
  app.delete("/:symbol", async (c) => {
    await service.dossiers.remove(c.get("owner"), c.req.param("symbol"));
    return c.body(null, 204);
  });
  return app;
}
