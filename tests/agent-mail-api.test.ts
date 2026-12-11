import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import { type Config, defaultAgentMailConfig } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";

type App = Awaited<ReturnType<typeof createApp>>;

let directory: string;
let db: Store;
let enabled: App;
let disabled: App;
let token: string;
let offToken: string;
const sent: Record<string, unknown>[] = [];

function config(dataDir: string, on: boolean): Config {
  return {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir,
    agentBackend: "sample",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: [],
    agentMail: {
      ...defaultAgentMailConfig,
      enabled: on,
      cfAccountId: "account-id",
      cfToken: "test-token-not-real",
      apiBase: "https://cf.test/client/v4",
    },
  };
}

const mailFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
  sent.push(JSON.parse(String(init?.body)));
  return Response.json({
    success: true,
    errors: [],
    result: {
      message_id: `msg-${sent.length}`,
      delivered: [],
      queued: ["sam@example.com"],
      permanent_bounces: [],
      suppressed_recipients: [],
    },
  });
}) as typeof fetch;

function headers(value = token) {
  return { Authorization: `Bearer ${value}`, "Content-Type": "application/json" };
}

function agent(id: string, installedConnectors: string[] = []) {
  return {
    id,
    threadId: `${id}-thread`,
    template: "custom",
    name: "研究员",
    role: "研究员",
    persona: "只使用可核验的来源。",
    avatar: "moon",
    system: false,
    threadExists: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    skills: [],
    customSkills: [],
    installedConnectors,
  };
}

function space(agents: ReturnType<typeof agent>[], deletedAgentIds: string[] = []) {
  return {
    version: 1,
    currentAgentId: agents[0]?.id ?? "system-agent",
    agents: [
      {
        ...agent("system-agent"),
        threadId: "main-thread",
        template: "general",
        name: "灵悟",
        system: true,
        threadExists: true,
      },
      ...agents,
    ],
    deletedAgentIds,
    preferences: {
      name: "Ada",
      risk: "balanced",
      markets: ["A股"],
      areas: ["科技"],
      goal: "持续跟踪",
      horizon: "3 years",
    },
    onboardingDone: true,
    onboardingStep: 4,
  };
}

async function call(app: App, path: string, body?: unknown, auth = token) {
  return app.app.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: headers(auth),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-agent-mail-"));
  db = await createStore({ dataDir: join(directory, "db") });
  enabled = await createApp(db, config(join(directory, "on"), true), { mailFetch });
  disabled = await createApp(db, config(join(directory, "off"), false), { mailFetch });
  token = (await enabled.auth.issue("mail-alice")).token;
  offToken = (await disabled.auth.issue("mail-bob")).token;
});

after(async () => {
  await enabled.agent.stop();
  await disabled.agent.stop();
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

test("every bot mailbox route is hidden while the switch is off", async () => {
  for (const path of ["/api/agent-mail/addresses", "/api/agent-mail/handle-check?handle=desk"])
    assert.equal((await call(disabled, path, undefined, offToken)).status, 404);
  assert.equal(
    (await call(disabled, "/api/agent-mail/addresses", { agentId: "x", handle: "desk" }, offToken))
      .status,
    404,
  );
  const draft = await call(
    disabled,
    "/api/actions",
    {
      kind: "email.send",
      data: {
        to: ["sam@example.com"],
        subject: "Hi",
        body: "Hello",
        sender: { type: "agent", agentId: "x" },
      },
    },
    offToken,
  );
  assert.equal(draft.status, 404);
});

test("a person claims an address, approves bot email, and deleting the bot retires it", async () => {
  const saved = await enabled.app.request("/api/agent-space", {
    method: "PUT",
    headers: headers(),
    body: JSON.stringify(space([agent("desk", ["agentmail"])])),
  });
  assert.equal(saved.status, 200);
  assert.equal(
    (await call(enabled, "/api/agent-mail/addresses", { agentId: "desk", handle: "Admin" })).status,
    400,
  );
  const claimed = await call(enabled, "/api/agent-mail/addresses", {
    agentId: "desk",
    handle: "desk",
  });
  assert.equal(claimed.status, 201);
  const view = (await claimed.json()) as { address: string; from: string; status: string };
  assert.match(view.address, /^bot\+desk\.[a-z2-9]{6}@agent\.invstbot\.com$/);
  const check = (await (
    await call(enabled, "/api/agent-mail/handle-check?handle=desk")
  ).json()) as {
    available: boolean;
  };
  assert.equal(check.available, false);

  const approvals: number[] = [];
  for (let i = 0; i < 6; i++) {
    const proposed = await call(enabled, "/api/actions", {
      kind: "email.send",
      data: {
        to: ["sam@example.com"],
        subject: `复盘 ${i}`,
        body: "要点如下。",
        sender: { type: "agent", agentId: "desk" },
      },
    });
    assert.equal(proposed.status, 201);
    const action = (await proposed.json()) as { id: string; hash: string; account: string };
    assert.equal(action.account, view.from);
    const decided = await call(enabled, `/api/actions/${action.id}/decide`, {
      hash: action.hash,
      decision: "approve",
    });
    approvals.push(decided.status);
  }
  // 每分钟最多确认 5 封 bot 邮件，第 6 次被限流且没有发出。
  assert.deepEqual(approvals, [200, 200, 200, 200, 200, 429]);
  assert.equal(sent.length, 5);
  assert.deepEqual(sent[0].from, { address: view.from, name: "研究员（灵悟）" });

  const removed = await enabled.app.request("/api/agent-space", {
    method: "PUT",
    headers: headers(),
    body: JSON.stringify(space([], ["desk"])),
  });
  assert.equal(removed.status, 200);
  const listed = (await (await call(enabled, "/api/agent-mail/addresses")).json()) as {
    items: { id: string; status: string }[];
  };
  assert.deepEqual(
    listed.items.map((item) => [item.id, item.status]),
    [["desk", "retired"]],
  );
});
