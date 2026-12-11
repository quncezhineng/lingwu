import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ActionService } from "../apps/server/src/actions.ts";
import {
  AGENT_MAIL_SYSTEM_OWNER,
  checkHandle,
  claimAddress,
  retireAddress,
  retireDeletedAgentAddresses,
} from "../apps/server/src/agent-mail/addresses.ts";
import { agentConnectorAllowed } from "../apps/server/src/agent-mail/permissions.ts";
import {
  listSuppressions,
  quotaDay,
  releaseQuota,
  takeQuota,
} from "../apps/server/src/agent-mail/quota.ts";
import {
  type AgentMailConfig,
  type Config,
  defaultAgentMailConfig,
  readAgentMailConfig,
} from "../apps/server/src/config.ts";
import {
  connectConnector,
  invokeConnection,
  listConnectors,
} from "../apps/server/src/connectors/service.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { createMailSenders } from "../apps/server/src/mail-senders.ts";
import { emailDraftSchema } from "../packages/domain/src/index.ts";
import {
  CloudflareEmailClient,
  CloudflareEmailError,
  reasonOf,
} from "../packages/integrations/src/cloudflare-email.ts";
import { OutcomeUnknownError } from "../packages/integrations/src/google.ts";

let db: Store;
before(async () => {
  db = await createStore();
});
after(async () => {
  await db.close();
});

const mail: AgentMailConfig = {
  ...defaultAgentMailConfig,
  enabled: true,
  cfAccountId: "account-id",
  cfToken: "test-token-not-real",
  apiBase: "https://cf.test/client/v4",
};

function config(overrides: Partial<AgentMailConfig> = {}, mode: Config["mode"] = "live"): Config {
  return {
    mode,
    publicUrl: "http://localhost:8787",
    agentMail: { ...mail, ...overrides },
  } as Config;
}

async function saveSpace(
  owner: string,
  agents: { id: string; name?: string; installedConnectors?: string[] }[],
  deletedAgentIds: string[] = [],
) {
  await db.put(owner, "agent-settings", {
    id: "space",
    version: 1,
    currentAgentId: agents[0]?.id ?? "",
    agents: agents.map((agent) => ({
      threadId: `${agent.id}-thread`,
      name: "研究员",
      ...agent,
    })),
    deletedAgentIds,
  });
}

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function cloudflare(
  reply: (call: number) => Response | Promise<Response> = () =>
    Response.json({
      success: true,
      errors: [],
      result: {
        message_id: "msg-1",
        delivered: [],
        queued: ["sam@example.com"],
        permanent_bounces: [],
        suppressed_recipients: [],
      },
    }),
) {
  const sent: Sent[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)),
    });
    return reply(sent.length);
  }) as typeof fetch;
  return { sent, fetcher };
}

const files = {
  get: async () => {
    throw new Error("no files in this test");
  },
  bytes: async () => new Uint8Array(),
} as unknown as Parameters<typeof createMailSenders>[0]["files"];

function emailFrom(agentId: string, to = ["sam@example.com"]) {
  return {
    kind: "email.send" as const,
    data: {
      to,
      cc: [],
      bcc: [],
      subject: "季度复盘",
      body: "附上本季度的复盘要点。",
      attachmentIds: [],
      sender: { type: "agent" as const, agentId },
    },
  };
}

function service(owner: string, cfg: Config, fetcher?: typeof fetch) {
  let gmailCalls = 0;
  const senders = createMailSenders({ db, config: cfg, files, fetch: fetcher });
  const actions = new ActionService(db, {
    execute: async () => {
      gmailCalls++;
      return "sent through gmail";
    },
    connected: async () => false,
    senders,
  });
  return { actions, gmailCalls: () => gmailCalls, owner };
}

test("handles follow the naming rules and an address is never handed out twice", async () => {
  await saveSpace("names-a", [{ id: "a1" }, { id: "a2" }]);
  await saveSpace("names-b", [{ id: "b1" }]);
  assert.equal((await checkHandle(db, "names-a", "Research")).reason, "invalid");
  assert.equal((await checkHandle(db, "names-a", "a--b")).reason, "invalid");
  assert.equal((await checkHandle(db, "names-a", "admin")).reason, "reserved");
  await assert.rejects(claimAddress(db, "names-a", "a1", "postmaster"), {
    code: "handle_reserved",
  });
  await assert.rejects(claimAddress(db, "names-a", "ghost", "research"), {
    code: "agent_not_found",
  });

  const first = await claimAddress(db, "names-a", "a1", "research");
  assert.match(first.key, /^research\.[a-z2-9]{6}$/);
  assert.deepEqual(await claimAddress(db, "names-a", "a1", "research"), first);
  await assert.rejects(claimAddress(db, "names-a", "a1", "other"), { code: "address_exists" });
  // 同一个用户的两个 bot 不能同名；不同用户的用户码不同，可以同名。
  await assert.rejects(claimAddress(db, "names-a", "a2", "research"), { code: "address_taken" });
  const other = await claimAddress(db, "names-b", "b1", "research");
  assert.notEqual(other.key, first.key);

  assert.equal(await retireAddress(db, "names-a", "a1"), true);
  assert.equal(await retireAddress(db, "names-a", "a1"), false);
  const index = await db.get<{ status: string }>(
    AGENT_MAIL_SYSTEM_OWNER,
    "agentmail-index",
    first.key,
  );
  assert.equal(index?.status, "retired");
  // 停用后原地址永久占用，换名才能重新申领。
  await assert.rejects(claimAddress(db, "names-a", "a2", "research"), { code: "address_taken" });
  const renamed = await claimAddress(db, "names-a", "a1", "desk");
  assert.equal(renamed.status, "active");
  assert.equal((await db.allOwners()).includes(AGENT_MAIL_SYSTEM_OWNER), false);
});

test("only deleted bots lose their address when the space is saved", async () => {
  await saveSpace("retire-owner", [{ id: "keep" }, { id: "gone" }]);
  await claimAddress(db, "retire-owner", "keep", "keeper");
  await claimAddress(db, "retire-owner", "gone", "goner");
  assert.equal(await retireDeletedAgentAddresses(db, "retire-owner", { deletedAgentIds: [] }), 0);
  assert.equal(
    await retireDeletedAgentAddresses(db, "retire-owner", { deletedAgentIds: ["gone"] }),
    1,
  );
  const rows = await db.list<{ id: string; status: string }>("retire-owner", "agentmail-addresses");
  assert.deepEqual(rows.map((row) => [row.id, row.status]).sort(), [
    ["gone", "retired"],
    ["keep", "active"],
  ]);
});

test("the bot mailbox connection is scoped to the bots it is assigned to", async () => {
  await saveSpace("scope-owner", [
    { id: "with", installedConnectors: ["agentmail"] },
    { id: "without", installedConnectors: ["tushare"] },
  ]);
  assert.equal(await agentConnectorAllowed(db, "scope-owner", "with", "agentmail", false), true);
  assert.equal(
    await agentConnectorAllowed(db, "scope-owner", "without", "agentmail", false),
    false,
  );
  assert.equal(
    await agentConnectorAllowed(db, "scope-owner", undefined, "agentmail", false),
    false,
  );
  // 其它连接默认不收紧；打开全量开关后同样按分配判断。
  assert.equal(await agentConnectorAllowed(db, "scope-owner", "with", "tushare", false), true);
  assert.equal(await agentConnectorAllowed(db, "scope-owner", "with", "tushare", true), false);
  assert.equal(await agentConnectorAllowed(db, "scope-owner", "without", "tushare", true), true);
});

test("the Cloudflare client sends the documented body and classifies every answer", async () => {
  const { sent, fetcher } = cloudflare();
  const client = new CloudflareEmailClient({
    apiBase: "https://cf.test/client/v4",
    accountId: "acc",
    token: "tok",
    timeoutMs: 1000,
    fetch: fetcher,
  });
  const input = {
    from: { address: "bot+desk.abc234@agent.invstbot.com", name: "研究员（灵悟）" },
    to: ["sam@example.com"],
    cc: [],
    bcc: [],
    replyTo: "bot+desk.abc234@agent.invstbot.com",
    subject: "Hello",
    text: "Body",
    headers: { "X-Lingwu-Action-Id": "act-1" },
  };
  const result = await client.send(input);
  assert.equal(result.messageId, "msg-1");
  assert.deepEqual(result.queued, ["sam@example.com"]);
  assert.equal(sent[0].url, "https://cf.test/client/v4/accounts/acc/email/sending/send");
  assert.equal(sent[0].headers.authorization, "Bearer tok");
  assert.deepEqual(sent[0].body, {
    from: { address: input.from.address, name: input.from.name },
    to: ["sam@example.com"],
    reply_to: input.replyTo,
    subject: "Hello",
    text: "Body",
    headers: { "X-Lingwu-Action-Id": "act-1" },
  });

  await assert.rejects(client.send({ ...input, subject: "a\r\nBcc: x@y.z" }));
  await assert.rejects(client.send({ ...input, headers: { From: "evil@example.com" } }));

  const answer = (status: number, body: unknown) =>
    new CloudflareEmailClient({
      apiBase: "https://cf.test",
      accountId: "acc",
      token: "tok",
      timeoutMs: 1000,
      fetch: (async () =>
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
        })) as unknown as typeof fetch,
    }).send(input);
  const rejection = (code: number) => ({ success: false, errors: [{ code, message: "no" }] });
  await assert.rejects(answer(400, rejection(10205)), (error: unknown) => {
    assert.ok(error instanceof CloudflareEmailError);
    assert.equal(error.reason, "recipient_suppressed");
    return true;
  });
  await assert.rejects(answer(403, rejection(10208)), { reason: "plan_restricted" });
  await assert.rejects(answer(429, rejection(10004)), { reason: "throttled" });
  await assert.rejects(answer(500, rejection(10002)), OutcomeUnknownError);
  await assert.rejects(answer(200, "not json"), OutcomeUnknownError);
  await assert.rejects(
    new CloudflareEmailClient({
      apiBase: "https://cf.test",
      accountId: "acc",
      token: "tok",
      timeoutMs: 1000,
      fetch: (async () => {
        throw new TypeError("socket hang up");
      }) as unknown as typeof fetch,
    }).send(input),
    OutcomeUnknownError,
  );
  assert.equal(reasonOf(401, 10101), "unauthorized");
  assert.equal(reasonOf(409, 10206), "not_ready");
  assert.equal(reasonOf(403, 10203), "unavailable");
});

test("daily quotas count per user, per bot and per new recipient, and can be released", async () => {
  const limits = { ...mail, dailyPerUser: 3, dailyPerAgent: 2, newRecipientsPerDay: 2 };
  const now = Date.parse("2026-12-11T10:00:00+08:00");
  assert.equal(quotaDay(Date.parse("2026-12-11T17:00:00Z")), "2026-12-12");
  const first = await takeQuota(db, limits, "quota-owner", "a", ["x@example.com"], now);
  assert.deepEqual(first.fresh, ["x@example.com"]);
  await takeQuota(db, limits, "quota-owner", "a", ["x@example.com"], now);
  await assert.rejects(takeQuota(db, limits, "quota-owner", "a", ["x@example.com"], now), {
    code: "agentmail_quota_agent",
  });
  await takeQuota(db, limits, "quota-owner", "b", ["y@example.com"], now);
  await assert.rejects(takeQuota(db, limits, "quota-owner", "c", ["x@example.com"], now), {
    code: "agentmail_quota_user",
  });
  await releaseQuota(db, "quota-owner", first);
  await assert.rejects(
    takeQuota(db, limits, "quota-owner", "c", ["z@example.com", "w@example.com"], now),
    {
      code: "agentmail_quota_new_recipients",
    },
  );
  const again = await takeQuota(db, limits, "quota-owner", "c", ["y@example.com"], now);
  assert.deepEqual(again.fresh, []);
});

test("a bot can draft only from its own direct chat, never from a task", async () => {
  const owner = "origin-owner";
  await saveSpace(owner, [{ id: "desk", installedConnectors: ["agentmail"] }, { id: "plain-bot" }]);
  await claimAddress(db, owner, "desk", "desk");
  await claimAddress(db, owner, "plain-bot", "plainbot");
  const { actions } = service(owner, config());

  await assert.rejects(actions.propose(owner, emailFrom("desk"), "t-1", "task-1"), {
    code: "agentmail_chat_only",
  });
  await assert.rejects(
    actions.propose(owner, emailFrom("desk"), undefined, undefined, {
      origin: "chat",
      agentId: "plain-bot",
    }),
    { code: "agentmail_agent_mismatch" },
  );
  await assert.rejects(
    actions.propose(owner, emailFrom("plain-bot"), undefined, undefined, {
      origin: "chat",
      agentId: "plain-bot",
    }),
    { code: "agentmail_not_assigned" },
  );
  await assert.rejects(
    actions.propose(
      owner,
      emailFrom("desk", ["a@x.com", "b@x.com", "c@x.com", "d@x.com", "e@x.com", "f@x.com"]),
      undefined,
      undefined,
      { origin: "chat", agentId: "desk" },
    ),
    { code: "agentmail_too_many_recipients" },
  );
  const proposal = await actions.propose(owner, emailFrom("desk"), undefined, undefined, {
    origin: "chat",
    agentId: "desk",
  });
  assert.equal(proposal.status, "awaiting_review");
  assert.equal(proposal.provider, "agentmail");
  assert.match(proposal.account ?? "", /^bot\+desk\.[a-z2-9]{6}@agent\.invstbot\.com$/);

  const disabled = service(owner, config({ enabled: false }));
  await assert.rejects(
    disabled.actions.propose(owner, emailFrom("desk"), undefined, undefined, {
      origin: "chat",
      agentId: "desk",
    }),
    { code: "agentmail_disabled" },
  );
});

test("approval sends exactly once through Cloudflare and keeps the receipt", async () => {
  const owner = "send-owner";
  await saveSpace(owner, [{ id: "desk", name: "研究员", installedConnectors: ["agentmail"] }]);
  const address = await claimAddress(db, owner, "desk", "desk");
  const { sent, fetcher } = cloudflare(() =>
    Response.json({
      success: true,
      errors: [],
      result: {
        message_id: "msg-42",
        delivered: [],
        queued: ["sam@example.com"],
        permanent_bounces: ["gone@example.com"],
        suppressed_recipients: [],
      },
    }),
  );
  const { actions, gmailCalls } = service(owner, config({ fromMode: "plain" }), fetcher);
  const proposal = await actions.propose(
    owner,
    emailFrom("desk", ["sam@example.com", "gone@example.com"]),
    undefined,
    undefined,
    { origin: "chat", agentId: "desk" },
  );
  assert.equal(proposal.account, `${address.key}@agent.invstbot.com`);
  const done = await actions.decide(owner, proposal.id, proposal.hash, "approve");
  assert.equal(done.status, "succeeded");
  assert.equal(done.receipt?.messageId, "msg-42");
  assert.match(done.result ?? "", /msg-42/);
  assert.equal(sent.length, 1);
  assert.equal(gmailCalls(), 0);
  assert.deepEqual(sent[0].body.from, {
    address: `${address.key}@agent.invstbot.com`,
    name: "研究员（灵悟）",
  });
  assert.equal(sent[0].body.reply_to, `bot+${address.key}@agent.invstbot.com`);
  assert.deepEqual(sent[0].body.headers, { "X-Lingwu-Action-Id": proposal.id });

  await actions.decide(owner, proposal.id, proposal.hash, "approve").catch(() => null);
  assert.equal(sent.length, 1);
  assert.deepEqual(
    (await listSuppressions(db, owner)).map((row) => row.id),
    ["gone@example.com"],
  );
  await assert.rejects(
    actions.propose(owner, emailFrom("desk", ["gone@example.com"]), undefined, undefined, {
      origin: "chat",
      agentId: "desk",
    }),
    { code: "agentmail_recipient_suppressed" },
  );
});

test("an uncertain Cloudflare outcome is never retried, a rejection gives the quota back", async () => {
  const owner = "unknown-owner";
  await saveSpace(owner, [{ id: "desk", installedConnectors: ["agentmail"] }]);
  await claimAddress(db, owner, "desk", "desk");
  const down = cloudflare(() => new Response("upstream", { status: 502 }));
  const flaky = service(owner, config({ dailyPerAgent: 1 }), down.fetcher);
  const draft = await flaky.actions.propose(owner, emailFrom("desk"), undefined, undefined, {
    origin: "client",
  });
  const unknown = await flaky.actions.decide(owner, draft.id, draft.hash, "approve");
  assert.equal(unknown.status, "outcome_unknown");
  assert.equal(down.sent.length, 1);
  // 结果不确定时额度照算，避免重复发出。
  const next = await flaky.actions.propose(owner, emailFrom("desk"), undefined, undefined, {
    origin: "client",
  });
  await assert.rejects(flaky.actions.decide(owner, next.id, next.hash, "approve"), {
    code: "agentmail_quota_agent",
  });
  const stillPending = await db.get<{ status: string }>(owner, "actions", next.id);
  assert.equal(stillPending?.status, "awaiting_review");
  assert.equal(down.sent.length, 1);

  const owner2 = "reject-owner";
  await saveSpace(owner2, [{ id: "desk", installedConnectors: ["agentmail"] }]);
  await claimAddress(db, owner2, "desk", "desk");
  const refused = cloudflare(() =>
    Response.json({ success: false, errors: [{ code: 10208, message: "plan" }] }, { status: 403 }),
  );
  const strict = service(owner2, config({ dailyPerAgent: 1 }), refused.fetcher);
  const one = await strict.actions.propose(owner2, emailFrom("desk"), undefined, undefined, {
    origin: "client",
  });
  const failed = await strict.actions.decide(owner2, one.id, one.hash, "approve");
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /verified addresses/);
  const two = await strict.actions.propose(owner2, emailFrom("desk"), undefined, undefined, {
    origin: "client",
  });
  assert.equal((await strict.actions.decide(owner2, two.id, two.hash, "approve")).status, "failed");
  assert.equal(refused.sent.length, 2);
});

test("a changed address or a removed assignment stops a pending approval", async () => {
  const owner = "verify-owner";
  await saveSpace(owner, [{ id: "desk", installedConnectors: ["agentmail"] }]);
  await claimAddress(db, owner, "desk", "desk");
  const { sent, fetcher } = cloudflare();
  const { actions } = service(owner, config(), fetcher);
  const draft = await actions.propose(owner, emailFrom("desk"), undefined, undefined, {
    origin: "client",
  });
  await retireAddress(db, owner, "desk");
  await claimAddress(db, owner, "desk", "desk2");
  await assert.rejects(actions.decide(owner, draft.id, draft.hash, "approve"), {
    code: "agentmail_address_changed",
  });
  const fresh = await actions.propose(owner, emailFrom("desk"), undefined, undefined, {
    origin: "client",
  });
  await saveSpace(owner, [{ id: "desk", installedConnectors: [] }]);
  await assert.rejects(actions.decide(owner, fresh.id, fresh.hash, "approve"), {
    code: "agentmail_not_assigned",
  });
  assert.equal(sent.length, 0);
});

test("sample mode without Cloudflare keys keeps the email local", async () => {
  const owner = "sample-owner";
  await saveSpace(owner, [{ id: "desk", installedConnectors: ["agentmail"] }]);
  await claimAddress(db, owner, "desk", "desk");
  const { actions } = service(
    owner,
    config({ cfAccountId: undefined, cfToken: undefined }, "sample"),
  );
  const draft = await actions.propose(owner, emailFrom("desk"), undefined, undefined, {
    origin: "client",
  });
  const done = await actions.decide(owner, draft.id, draft.hash, "approve");
  assert.equal(done.status, "succeeded");
  const saved = await db.list<{ label: string }>(owner, "mail");
  assert.equal(saved.at(-1)?.label, "Sent · bot · local");
});

test("the bot mailbox card is hidden while the switch is off and answers my_address", async () => {
  const owner = "connector-owner";
  await saveSpace(owner, [
    { id: "desk", installedConnectors: ["agentmail"] },
    { id: "other", installedConnectors: [] },
  ]);
  const address = await claimAddress(db, owner, "desk", "desk");
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");
  const on = { ...config(), encryptionKey } as Config;
  const off = { ...config({ enabled: false }), encryptionKey } as Config;
  assert.equal(
    (await listConnectors({ db, config: off }, owner)).some((item) => item.slug === "agentmail"),
    false,
  );
  assert.equal(
    (await listConnectors({ db, config: on }, owner)).some((item) => item.slug === "agentmail"),
    true,
  );
  await assert.rejects(connectConnector({ db, config: off }, owner, "agentmail", {}), {
    code: "agentmail_disabled",
  });
  await connectConnector({ db, config: on }, owner, "agentmail", {});
  const denied = await invokeConnection(
    { db, config: on, agentId: "other" },
    owner,
    "agentmail",
    "my_address",
    {},
  );
  assert.match(JSON.stringify(denied), /没有分配/);
  const result = await invokeConnection(
    { db, config: on, agentId: "desk" },
    owner,
    "agentmail",
    "my_address",
    {},
  );
  assert.match(JSON.stringify(result), new RegExp(`bot\\+${address.key.replace(".", "\\.")}`));
});

test("the mail settings default to off and reject unsafe values", () => {
  const defaults = readAgentMailConfig({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.domain, "agent.invstbot.com");
  assert.equal(defaults.fromMode, "plus");
  assert.equal(readAgentMailConfig({ AGENT_MAIL_ENABLED: "true" }).enabled, true);
  assert.throws(() => readAgentMailConfig({ AGENT_MAIL_FROM_MODE: "fancy" }));
  assert.throws(() => readAgentMailConfig({ AGENT_MAIL_MAX_RECIPIENTS: "51" }));
  assert.throws(() => readAgentMailConfig({ AGENT_MAIL_DOMAIN: "not a domain" }));
});

test("re-parsing a bot draft for editing keeps its sender", () => {
  const parsed = emailDraftSchema.parse(emailFrom("desk").data);
  assert.deepEqual(parsed.sender, { type: "agent", agentId: "desk" });
  assert.equal(emailDraftSchema.safeParse({ ...parsed, sender: { type: "gmail" } }).success, false);
});
