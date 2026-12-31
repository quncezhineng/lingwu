import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import {
  appPermissionsSchema,
  isAppEnabled,
  readAppPermissions,
  writeAppPermissions,
} from "../apps/server/src/app-permissions.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore } from "../apps/server/src/db.ts";
import { config as baseConfig } from "./helpers/computer.ts";

const config = { ...baseConfig, encryptionKey: randomBytes(32).toString("base64") } as Config;

test("isAppEnabled defaults to allowed and honours explicit disable", () => {
  assert.equal(isAppEnabled({ disabled: [] }, "github"), true, "未记录的 app 默认授权");
  assert.equal(isAppEnabled({ disabled: ["github"] }, "github"), false, "显式停用即禁用");
  assert.equal(isAppEnabled({ disabled: ["github"] }, "notion"), true, "其它 app 不受影响");
});

test("app permissions round-trip through the store and tolerate dirty data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-appperm-"));
  const db = await createStore();
  try {
    // 未设置时回退默认（全部授权）。
    assert.deepEqual(await readAppPermissions(db, "owner"), { disabled: [] });

    const permissions = appPermissionsSchema.parse({ disabled: ["github", "tushare"] });
    await writeAppPermissions(db, "owner", permissions);
    assert.deepEqual(await readAppPermissions(db, "owner"), permissions);

    // 脏数据安全回退默认。
    await db.put("owner", "agent-settings", { id: "app-permissions", disabled: 123 });
    assert.deepEqual(await readAppPermissions(db, "owner"), { disabled: [] });
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("app permissions REST endpoints require auth and round-trip", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-appperm-"));
  const db = await createStore();
  const server = await createApp(db, { ...config, dataDir: directory });
  try {
    assert.equal((await server.app.request("/api/app-permissions")).status, 401);
    const session = await server.auth.session();
    const headers = {
      Authorization: `Bearer ${session.token}`,
      "Content-Type": "application/json",
    };

    // 初始：无已连接 app，disabled 为空。
    const initial = await server.app.request("/api/app-permissions", { headers });
    assert.equal(initial.status, 200);
    const initialBody = (await initial.json()) as { items: unknown[]; disabled: string[] };
    assert.deepEqual(initialBody.disabled, []);
    assert.deepEqual(initialBody.items, []);

    // 写入停用清单后读回。
    const put = await server.app.request("/api/app-permissions", {
      method: "PUT",
      headers,
      body: JSON.stringify({ disabled: ["github"] }),
    });
    assert.equal(put.status, 200);

    const after = await server.app.request("/api/app-permissions", { headers });
    const afterBody = (await after.json()) as { disabled: string[] };
    assert.deepEqual(afterBody.disabled, ["github"]);
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
