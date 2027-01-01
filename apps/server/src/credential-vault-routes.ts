import { Hono } from "hono";
import { z } from "zod";
import type { CredentialVaultService } from "./credential-vault.ts";

const storeSchema = z.object({
  name: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(200),
  // 用户名/邮箱可选，留空即不存。
  username: z.string().trim().max(200).optional(),
  secret: z.string().min(1).max(16_000),
});

export function credentialVaultRoutes(vault: CredentialVaultService) {
  const app = new Hono<{ Variables: { owner: string } }>();
  app.get("/", async (c) => c.json(await vault.list(c.get("owner"))));
  app.post("/", async (c) =>
    c.json(await vault.store(c.get("owner"), storeSchema.parse(await c.req.json()))),
  );
  // 揭示明文仅供审批后的注入调用点使用；该路由本身要求调用方已通过审批（见 use_credential 工具）。
  app.post("/:id/reveal", async (c) =>
    c.json({ secret: await vault.reveal(c.get("owner"), c.req.param("id")) }),
  );
  app.delete("/:id", async (c) => {
    await vault.revoke(c.get("owner"), c.req.param("id"));
    return c.json({ ok: true });
  });
  return app;
}
