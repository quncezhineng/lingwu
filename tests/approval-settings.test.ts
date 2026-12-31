import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import {
  approvalSettingsSchema,
  readApprovalSettings,
  shouldRequireApproval,
  writeApprovalSettings,
} from "../apps/server/src/approval-settings.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore } from "../apps/server/src/db.ts";
import { config as baseConfig } from "./helpers/computer.ts";

const config = { ...baseConfig, encryptionKey: randomBytes(32).toString("base64") } as Config;

test("shouldRequireApproval honours mode, auto-allow and defaults", () => {
  const email = { kind: "email.send" as const, data: { subject: "hi" } };

  // 默认 auto：无规则时停下问。
  assert.equal(
    shouldRequireApproval({ mode: "auto", alwaysAsk: [], autoAllow: [] }, "email.send", {}),
    true,
  );

  // run-all：一律放行。
  assert.equal(
    shouldRequireApproval({ mode: "run-all", alwaysAsk: [], autoAllow: [] }, "credential.use", {}),
    false,
  );

  // auto-allow 命中即放行。
  assert.equal(
    shouldRequireApproval(
      {
        mode: "auto",
        alwaysAsk: [],
        autoAllow: [{ id: "1", kind: "email.send" }],
      },
      "email.send",
      email.data,
    ),
    false,
  );

  // auto-allow 不命中其它 kind。
  assert.equal(
    shouldRequireApproval(
      { mode: "auto", alwaysAsk: [], autoAllow: [{ id: "1", kind: "email.send" }] },
      "calendar.create",
      {},
    ),
    true,
  );

  // 字段匹配：收件人含指定子串才放行。
  const allowGmail = {
    mode: "auto" as const,
    alwaysAsk: [],
    autoAllow: [{ id: "1", kind: "email.send" as const, field: "to", match: "gmail.com" }],
  };
  assert.equal(shouldRequireApproval(allowGmail, "email.send", { to: "boss@gmail.com" }), false);
  assert.equal(shouldRequireApproval(allowGmail, "email.send", { to: "boss@corp.com" }), true);
});

test("approval settings schema validates and round-trips through the store", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-approval-"));
  const db = await createStore();
  try {
    // 未设置时回退默认。
    assert.deepEqual(await readApprovalSettings(db, "owner"), {
      mode: "auto",
      alwaysAsk: [],
      autoAllow: [],
    });

    const settings = approvalSettingsSchema.parse({
      mode: "run-all",
      alwaysAsk: [{ id: "r1", kind: "credential.use" }],
      autoAllow: [{ id: "r2", kind: "email.send", field: "to", match: "gmail.com" }],
    });
    await writeApprovalSettings(db, "owner", settings);
    assert.deepEqual(await readApprovalSettings(db, "owner"), settings);

    // 脏数据（缺 mode）安全回退默认，不让读崩。
    await db.put("owner", "agent-settings", { id: "approval", alwaysAsk: "nonsense" });
    assert.deepEqual(await readApprovalSettings(db, "owner"), {
      mode: "auto",
      alwaysAsk: [],
      autoAllow: [],
    });
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("approval settings REST endpoints round-trip", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-approval-"));
  const db = await createStore();
  const server = await createApp(db, { ...config, dataDir: directory });
  try {
    assert.equal((await server.app.request("/api/approval-settings")).status, 401);
    const session = await server.auth.session();
    const headers = {
      Authorization: `Bearer ${session.token}`,
      "Content-Type": "application/json",
    };

    // 初始读取回退默认。
    const initial = await server.app.request("/api/approval-settings", { headers });
    assert.equal(initial.status, 200);
    assert.equal((await initial.json()).mode, "auto");

    // 写入后读回。
    const payload = {
      mode: "auto",
      alwaysAsk: [{ id: "r1", kind: "credential.use" }],
      autoAllow: [],
    };
    const put = await server.app.request("/api/approval-settings", {
      method: "PUT",
      headers,
      body: JSON.stringify(payload),
    });
    assert.equal(put.status, 200);

    const after = await server.app.request("/api/approval-settings", { headers });
    const afterBody = (await after.json()) as {
      mode: string;
      alwaysAsk: { id: string; kind: string }[];
    };
    assert.equal(afterBody.alwaysAsk.length, 1);
    assert.equal(afterBody.alwaysAsk[0].kind, "credential.use");
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
