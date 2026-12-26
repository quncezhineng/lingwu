import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { EventType } from "@ag-ui/core";
import { lastValueFrom, toArray } from "rxjs";
import { createApp } from "../apps/server/src/app.ts";
import { Auth } from "../apps/server/src/auth.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { ConversationAgent } from "../apps/server/src/engine/conversation.ts";
import type { AgentService } from "../apps/server/src/engine/service.ts";
import { deterministicFileId, Files } from "../apps/server/src/files.ts";
import type { ActionProposal, Artifact, Workspace } from "../packages/domain/src/index.ts";
import { createSamplePdf } from "../packages/integrations/src/pdf.ts";

let db: Store,
  app: Awaited<ReturnType<typeof createApp>>["app"],
  agent: AgentService,
  config: Config,
  token: string,
  directory: string;
const headers = () => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-api-"));
  db = await createStore();
  config = {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    webUrl: "https://app.example.com",
    dataDir: directory,
    agentBackend: "sample",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: ["http://localhost:8081"],
  };
  ({ app, agent } = await createApp(db, config));
  const response = await app.request("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 200);
  token = (await response.json()).token;
});
after(async () => {
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

test("API protects private data and rejects unrelated web origins", async () => {
  assert.equal((await app.request("/api/workspace")).status, 401);
  assert.equal(
    (
      await app.request("/api/auth/config", {
        headers: { Origin: "https://app.example.com" },
      })
    ).status,
    200,
    "PUBLIC_WEB_URL should be allowed for browser logins on a custom frontend domain",
  );
  assert.equal(
    (
      await app.request("/api/workspace", {
        headers: { ...headers(), Origin: "https://unrelated.example" },
      })
    ).status,
    403,
  );
  // 同源请求（Origin 的 host 与请求自身 Host 一致）必须放行，即便该别名未登记进跨域白名单。
  // 复现后台登录 bug：用户经 127.0.0.1 访问（白名单只登记了 localhost），同源表单 POST 曾被误拦成 403。
  assert.equal(
    (
      await app.request("http://127.0.0.1:8787/api/auth/config", {
        headers: { Origin: "http://127.0.0.1:8787" },
      })
    ).status,
    200,
    "a same-origin request must not be blocked by the cross-origin guard",
  );
});
test("the account endpoint describes the session behind the App's account page", async () => {
  const response = await app.request("/api/auth/me", { headers: headers() });
  assert.equal(response.status, 200);
  const profile = await response.json();
  // 未配置 Supabase 时没有账号体系，owner 是固定的 local-user，也没有邮箱与昵称。
  assert.equal(profile.id, "local-user");
  assert.equal(profile.authMode, "access-key");
  assert.equal(profile.mode, "sample");
  assert.equal(profile.email, null);
  assert.equal(profile.displayName, null);
  assert.ok(profile.expiresAt > Date.now(), "the session has a future expiry");
});
test("file operations recover a published PDF when metadata persistence fails", async (t) => {
  const owner = "file-recovery";
  const bytes = await createSamplePdf();
  const insert = db.insertIfAbsent.bind(db);
  let publishedId = "";
  t.mock.method(db, "insertIfAbsent", async (...args: Parameters<Store["insertIfAbsent"]>) => {
    if (args[0] === owner && args[1] === "files" && !publishedId) {
      publishedId = args[2].id;
      throw new Error("metadata unavailable");
    }
    return insert(...args);
  });
  await assert.rejects(
    agent.files.import(owner, "sample.pdf", bytes, "fixture", undefined, "import-once"),
    /metadata unavailable/,
  );
  assert.ok(publishedId);
  assert.equal((await agent.files.list(owner)).length, 0);
  const restarted = new Files(db, config, new Auth(db, config, "sample-signing-key"));
  const recovered = await restarted.import(
    owner,
    "sample.pdf",
    bytes,
    "fixture",
    undefined,
    "import-once",
  );
  assert.equal(recovered.id, publishedId);
  assert.deepEqual(new Uint8Array(await restarted.bytes(owner, recovered.id)), bytes);
  assert.equal((await restarted.list(owner)).length, 1);
});

test("file operation identity isolates owners, inputs and independent requests", async () => {
  const owner = "file-identities";
  const bytes = await createSamplePdf();
  const source = await agent.files.import(owner, "sample.pdf", bytes, "fixture");
  const fields = { participant_name: "Sample Student", permission_granted: true };
  const [first, concurrent] = await Promise.all([
    agent.files.fill(owner, source.id, fields, "task-fill"),
    agent.files.fill(owner, source.id, fields, "task-fill"),
  ]);
  assert.equal(first.id, concurrent.id);
  assert.equal(first.createdAt, concurrent.createdAt);
  assert.equal((await agent.files.list(owner)).filter((file) => file.parentId).length, 1);
  const reordered = await agent.files.fill(
    owner,
    source.id,
    {
      permission_granted: true,
      participant_name: "Sample Student",
    },
    "task-fill",
  );
  assert.equal(reordered.id, first.id);
  assert.notEqual((await agent.files.fill(owner, source.id, fields, "another-task")).id, first.id);
  assert.notEqual(
    (await agent.files.fill(owner, source.id, { participant_name: "Another Student" }, "task-fill"))
      .id,
    first.id,
  );
  const manual = await agent.files.fill(owner, source.id, fields);
  assert.notEqual((await agent.files.fill(owner, source.id, fields)).id, manual.id);
  const otherOwner = await agent.files.import(
    "other-file-owner",
    "sample.pdf",
    bytes,
    "fixture",
    undefined,
    "owner-scoped",
  );
  assert.notEqual(
    (await agent.files.import(owner, "sample.pdf", bytes, "fixture", undefined, "owner-scoped")).id,
    otherOwner.id,
  );
});

test("file content responses are cacheable and revalidate with their ETag", async () => {
  const owner = "local-user";
  const file = await agent.files.import(owner, "cached.txt", Buffer.from("cached body"), "test");
  const first = await app.request(`/api/files/${file.id}/content`, { headers: headers() });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "private, max-age=86400, immutable");
  const etag = first.headers.get("etag");
  assert.ok(etag, "the response carries an ETag");
  const revalidated = await app.request(`/api/files/${file.id}/content`, {
    headers: { ...headers(), "If-None-Match": etag },
  });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.headers.get("etag"), etag);
  assert.equal(await revalidated.text(), "");
});

test("keyed file IDs are UUIDs that work through lookup, content reads and attachments", async () => {
  const owner = "local-user";
  const sample = await createSamplePdf();
  const source = await agent.files.import(owner, "form.pdf", sample, "test");
  const fields = { participant_name: "Sample Student", permission_granted: true };
  const filled = await agent.files.fill(owner, source.id, fields, "task-1:fill_pdf");
  const imported = await agent.files.import(
    owner,
    "a.pdf",
    sample,
    "test",
    undefined,
    "attachment:1",
  );
  assert.equal((await agent.files.fill(owner, source.id, fields, "task-1:fill_pdf")).id, filled.id);
  for (const id of [filled.id, imported.id]) {
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal((await agent.files.get(owner, id)).id, id);
    const content = await app.request(`/api/files/${id}/content`, { headers: headers() });
    assert.equal(content.status, 200);
    assert.equal(
      Buffer.from(await content.arrayBuffer())
        .subarray(0, 5)
        .toString(),
      "%PDF-",
    );
    const proposal = await app.request("/api/actions", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        kind: "email.send",
        data: {
          to: ["sample@example.com"],
          subject: "Attached",
          body: "See attached.",
          attachmentIds: [id],
        },
      }),
    });
    assert.equal(proposal.status, 201);
  }
  assert.equal(deterministicFileId(owner, "x"), deterministicFileId(owner, "x"));
  assert.notEqual(deterministicFileId(owner, "x"), deterministicFileId("other", "x"));
});

test("HTML files round-trip through Files and the content route with sandbox headers", async () => {
  const owner = "html-files";
  const html =
    "<!doctype html><html><body><h1>Savings tracker</h1><script>document.title = 'Saved';</script></body></html>";
  const file = await agent.files.import(owner, "savings-tracker.html", Buffer.from(html), "test");
  assert.equal(file.mimeType, "text/html");
  assert.equal(file.pageCount, 0);
  assert.equal(file.name, "savings-tracker.html");
  assert.equal(Buffer.from(await agent.files.bytes(owner, file.id)).toString(), html);

  const response = await app.request(file.url);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-security-policy"), "sandbox");
  assert.match(response.headers.get("content-disposition") ?? "", /savings-tracker\.html/);
  assert.equal(await response.text(), html);
  await assert.rejects(agent.files.fill(owner, file.id, {}), /Only PDF files can be filled/);
});

test("Markdown, images and Office files round-trip through Files", async () => {
  const owner = "expanded-files";
  const markdown = "# Research notes\n\n- Revenue\n- Cash flow\n";
  const markdownFile = await agent.files.import(
    owner,
    "research-notes.md",
    Buffer.from(markdown),
    "test",
  );
  assert.equal(markdownFile.mimeType, "text/markdown");
  assert.equal(markdownFile.pageCount, 0);
  assert.equal(Buffer.from(await agent.files.bytes(owner, markdownFile.id)).toString(), markdown);
  const markdownResponse = await app.request(markdownFile.url);
  assert.match(markdownResponse.headers.get("content-type") ?? "", /^text\/markdown/);
  assert.match(markdownResponse.headers.get("content-disposition") ?? "", /^inline/);

  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
  const pngFile = await agent.files.import(owner, "chart.png", pngBytes, "test");
  assert.equal(pngFile.mimeType, "image/png");
  const pngResponse = await app.request(pngFile.url);
  assert.equal(pngResponse.headers.get("content-type"), "image/png");
  assert.match(pngResponse.headers.get("content-disposition") ?? "", /^inline/);
  assert.deepEqual(Buffer.from(await pngResponse.arrayBuffer()), pngBytes);

  const zipSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  const officeFiles = await Promise.all([
    agent.files.import(owner, "memo.docx", zipSignature, "test"),
    agent.files.import(owner, "model.xlsx", zipSignature, "test"),
    agent.files.import(owner, "deck.pptx", zipSignature, "test"),
  ]);
  assert.deepEqual(
    officeFiles.map((file) => file.mimeType),
    [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
  );
  const officeResponse = await app.request(officeFiles[0].url);
  assert.match(officeResponse.headers.get("content-disposition") ?? "", /^attachment/);
});

test("file import rejects unsupported formats and content that does not match its extension", async () => {
  await assert.rejects(
    agent.files.import("file-validation", "archive.zip", Buffer.from("not a document"), "test"),
    /Choose a supported document or image file/,
  );
  await assert.rejects(
    agent.files.import("file-validation", "broken.html", new Uint8Array([0xff, 0xfe]), "test"),
    /HTML files must be UTF-8 text/,
  );
  await assert.rejects(
    agent.files.import("file-validation", "fake.png", Buffer.from("not a png"), "test"),
    /does not match its image format/,
  );
  await assert.rejects(
    agent.files.import("file-validation", "fake.docx", Buffer.from("not office"), "test"),
    /does not match its Office format/,
  );
});

test("sample workspace serves a real PDF and filling creates a new version", async () => {
  const response = await app.request("/api/workspace", { headers: headers() });
  assert.equal(response.status, 200);
  const workspace: Workspace = await response.json();
  assert.equal(workspace.mode, "sample");
  assert.equal(workspace.mail.length, 4);
  const original = workspace.files[0];
  assert.equal(original.pageCount, 2);
  const signed = await app.request(original.url);
  assert.equal(signed.headers.get("content-type"), "application/pdf");
  const bytes = new Uint8Array(await signed.arrayBuffer());
  assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-");
  const fill = await app.request(`/api/files/${original.id}/fill`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      fields: { participant_name: "Sample Student", permission_granted: true },
    }),
  });
  assert.equal(fill.status, 201);
  const output: Artifact = await fill.json();
  assert.notEqual(output.id, original.id);
  assert.equal(output.parentId, original.id);
  assert.equal(output.fields?.find((f) => f.name === "participant_name")?.value, "Sample Student");
  const unchanged = await app.request(original.url);
  assert.deepEqual(new Uint8Array(await unchanged.arrayBuffer()), bytes);
  const forged = new URL(original.url);
  forged.searchParams.set("owner", "another-user");
  assert.equal((await app.request(forged.toString())).status, 403);
});
test("plugins, skills and connectors persist install state and can be removed", async () => {
  const capabilities = [
    { id: "mail", type: "plugins" },
    { id: "skill:dcf-model", type: "skills" },
    { id: "gmail", type: "connectors" },
  ] as const;
  const before = await app.request("/api/workspace", { headers: headers() });
  assert.equal(before.status, 200);
  assert.deepEqual((await before.json()).installedCapabilities, []);

  for (const [index, capability] of capabilities.entries()) {
    const install = await app.request(`/api/capabilities/${encodeURIComponent(capability.id)}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ type: capability.type, installed: true }),
    });
    assert.equal(install.status, 200);
    const installed = (await install.json()).installedCapabilities;
    assert.equal(installed.length, index + 1);
    const entry = installed.find((item: { id: string }) => item.id === capability.id);
    assert.equal(entry?.type, capability.type);
    assert.match(entry?.installedAt, /^\d{4}-\d{2}-\d{2}T/);
  }

  const skillPath = `/api/capabilities/${encodeURIComponent("skill:dcf-model")}`;
  const duplicate = await app.request(skillPath, {
    method: "PUT",
    headers: headers(),
    body: JSON.stringify({ type: "skills", installed: true }),
  });
  assert.equal(duplicate.status, 200);
  const afterDuplicate = (await duplicate.json()).installedCapabilities;
  assert.equal(afterDuplicate.length, capabilities.length);

  const afterInstall = await app.request("/api/workspace", { headers: headers() });
  assert.deepEqual(
    new Set(
      (await afterInstall.json()).installedCapabilities.map((item: { id: string }) => item.id),
    ),
    new Set(capabilities.map((capability) => capability.id)),
  );

  for (const capability of capabilities) {
    const remove = await app.request(`/api/capabilities/${encodeURIComponent(capability.id)}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ type: capability.type, installed: false }),
    });
    assert.equal(remove.status, 200);
  }
  const afterRemove = await app.request("/api/workspace", { headers: headers() });
  assert.deepEqual((await afterRemove.json()).installedCapabilities, []);
});
test("reviewed sample email persists a receipt, then revocation blocks another proposal", async () => {
  const propose = () =>
    app.request("/api/actions", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        kind: "email.send",
        data: {
          to: ["sample@example.com"],
          subject: "Permission slip",
          body: "Here is the sample form.",
        },
      }),
    });
  const proposal: ActionProposal = await (await propose()).json();
  assert.equal(proposal.status, "awaiting_review");
  const denied = await app.request(`/api/actions/${proposal.id}/decide`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ hash: proposal.hash, decision: "deny" }),
  });
  assert.equal((await denied.json()).status, "denied");
  const approved: ActionProposal = await (await propose()).json();
  const result = await app.request(`/api/actions/${approved.id}/decide`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ hash: approved.hash, decision: "approve" }),
  });
  const saved: ActionProposal = await result.json();
  assert.equal(saved.status, "succeeded");
  assert.match(saved.result ?? "", /local sent mail/);
  const pending: ActionProposal = await (await propose()).json();
  await app.request("/api/google/disconnect", { method: "POST", headers: headers(), body: "{}" });
  const revoked = await app.request(`/api/actions/${pending.id}/decide`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ hash: pending.hash, decision: "approve" }),
  });
  assert.equal(revoked.status, 409);
});
test("missing browser setup is explicit rather than a fictional browser session", async () => {
  const response = await app.request("/api/browsers", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ url: "https://example.com" }),
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /not configured/);
});
test("calendar ranges and complete sample mail threads survive navigation", async () => {
  await app.request("/api/google/connect", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ capability: "read" }),
  });
  const calendars = await app.request("/api/calendars", { headers: headers() });
  assert.equal((await calendars.json())[0].id, "primary");
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(0, 0, 0, 0);
  const next = new Date(tomorrow.getTime() + 86400000);
  const range = new URLSearchParams({
    timeMin: tomorrow.toISOString(),
    timeMax: next.toISOString(),
    calendarId: "primary",
  });
  const events = await app.request(`/api/calendar/events?${range}`, { headers: headers() });
  assert.equal(events.status, 200);
  assert.deepEqual(await events.json(), []);
  const thread = await app.request("/api/mail/threads/trip-thread", { headers: headers() });
  assert.equal(thread.status, 200);
  assert.equal((await thread.json())[0].id, "mail-fieldtrip");
  const invalid = await app.request(
    "/api/calendar/events?timeMin=2026-09-20T00:00:00Z&timeMax=2026-09-19T00:00:00Z",
    { headers: headers() },
  );
  assert.equal(invalid.status, 422);
});
function sampleRun(threadId: string, runId: string, messageId: string, content: string) {
  return new ConversationAgent(config, agent, "local-user").run({
    threadId,
    runId,
    messages: [{ id: messageId, role: "user", content }],
    tools: [],
    context: [],
    state: {},
  });
}

test("sample agent streams actual AG-UI events without a model key", async () => {
  const info = await app.request("/api/copilotkit/info", { headers: headers() });
  assert.equal(info.status, 200);
  const stream = JSON.stringify(
    await lastValueFrom(
      sampleRun("sample-test", "sample-run", "message1", "Show my calendar").pipe(toArray()),
    ),
  );
  assert.match(stream, /RUN_STARTED/);
  assert.match(stream, /TEXT_MESSAGE_CONTENT/);
  assert.match(stream, /RUN_FINISHED/);
  assert.match(stream, /Your local calendar has/);
});

test("guided document delegation streams a rich tool result bound to its saved task", async () => {
  const events = await lastValueFrom(
    sampleRun(
      "document-thread",
      "document-run",
      "document-request",
      "Complete the permission slip",
    ).pipe(toArray()),
  );
  const start = events.find((event) => event.type === EventType.TOOL_CALL_START);
  const result = events.find((event) => event.type === EventType.TOOL_CALL_RESULT);
  assert.equal(start?.toolCallName, "delegate_task");
  assert.equal(result?.toolCallId, start?.toolCallId);
  assert.ok(result && typeof result.content === "string");
  const { id } = JSON.parse(result.content);
  const task = await db.get<{ input: { messageId: string }; kind: string }>(
    "local-user",
    "tasks",
    id,
  );
  assert.equal(task?.kind, "document");
  assert.equal(task?.input.messageId, "mail-fieldtrip");
});
