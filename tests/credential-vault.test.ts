import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { CredentialVaultService } from "../apps/server/src/credential-vault.ts";
import { createStore } from "../apps/server/src/db.ts";
import { config as baseConfig } from "./helpers/computer.ts";

const encryptionKey = randomBytes(32).toString("base64");
const config = { ...baseConfig, encryptionKey } as Config;

test("credential vault stores, lists and reveals without leaking secrets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-vault-"));
  const db = await createStore();
  const vault = new CredentialVaultService(db, config);
  try {
    const stored = await vault.store("owner-a", {
      name: "内部后台登录",
      label: "内部运营后台 (admin.example.com)",
      secret: "username:password123",
    });
    assert.equal(stored.hasSecret, true);
    assert.equal("secret" in stored, false, "元数据不返回密文字段");

    const list = await vault.list("owner-a");
    assert.equal(list.length, 1);
    assert.equal(list[0]?.name, "内部后台登录");
    // 列表与元数据都不得包含明文或密文。
    assert.equal(JSON.stringify(list).includes("password123"), false);
    assert.equal(JSON.stringify(list).includes(stored.id), true);

    const revealed = await vault.reveal("owner-a", stored.id);
    assert.equal(revealed, "username:password123");
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("credential vault isolates by owner and revokes permanently", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-vault-"));
  const db = await createStore();
  const vault = new CredentialVaultService(db, config);
  try {
    const a = await vault.store("owner-a", {
      name: "A 的凭据",
      label: "a",
      secret: "secret-A",
    });
    await vault.store("owner-b", { name: "B 的凭据", label: "b", secret: "secret-B" });

    // owner 隔离：B 看不到 A 的凭据，也无法揭示。
    assert.equal((await vault.list("owner-b")).length, 1);
    await assert.rejects(() => vault.reveal("owner-b", a.id), /not found/i);

    // 撤销后无法再揭示。
    await vault.revoke("owner-a", a.id);
    assert.equal((await vault.list("owner-a")).length, 0);
    await assert.rejects(() => vault.reveal("owner-a", a.id), /not found/i);
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("credential vault requires TOKEN_ENCRYPTION_KEY to store", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-vault-"));
  const db = await createStore();
  const vault = new CredentialVaultService(db, { mode: "sample" } as Config);
  try {
    await assert.rejects(
      () => vault.store("owner-a", { name: "x", label: "x", secret: "secret" }),
      /TOKEN_ENCRYPTION_KEY/i,
    );
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("credential vault REST endpoints require ownership and round-trip", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-vault-"));
  const db = await createStore();
  const server = await createApp(db, { ...config, dataDir: directory });
  try {
    // 未登录拒绝。
    assert.equal((await server.app.request("/api/credential-vault")).status, 401);
    const session = await server.auth.session();
    const headers = {
      Authorization: `Bearer ${session.token}`,
      "Content-Type": "application/json",
    };
    const created = await server.app.request("/api/credential-vault", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "站点登录",
        label: "internal.example.com",
        secret: "top-secret",
      }),
    });
    assert.equal(created.status, 200);
    const body = (await created.json()) as { id: string; hasSecret: boolean };
    assert.equal(body.hasSecret, true);
    assert.equal(JSON.stringify(body).includes("top-secret"), false);

    const list = await server.app.request("/api/credential-vault", { headers });
    assert.equal(list.status, 200);
    assert.equal((await list.json()).length, 1);

    const reveal = await server.app.request(`/api/credential-vault/${body.id}/reveal`, {
      method: "POST",
      headers,
    });
    assert.equal(reveal.status, 200);
    assert.equal((await reveal.json()).secret, "top-secret");

    const del = await server.app.request(`/api/credential-vault/${body.id}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(del.status, 200);
    assert.equal((await server.app.request("/api/credential-vault", { headers })).status, 200);
    assert.equal(
      (await (await server.app.request("/api/credential-vault", { headers })).json()).length,
      0,
    );
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
