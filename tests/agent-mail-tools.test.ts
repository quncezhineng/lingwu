import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ResendProvider, svixSignature } from "../apps/server/src/agent-mail/provider.ts";
import type { AgentMailService } from "../apps/server/src/agent-mail/service.ts";
import {
  type AgentMailToolsDeps,
  createAgentMailTools,
} from "../apps/server/src/agent-mail/tools.ts";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { loadBuiltinSkills } from "../apps/server/src/engine/bot-skills.ts";
import type { AgentMailbox, AgentMailboxListResponse } from "../packages/domain/src/agent-mail.ts";

type App = Awaited<ReturnType<typeof createApp>>;

type TestTool = {
  name: string;
  description: string;
  run: (input: unknown) => Promise<Record<string, unknown>>;
};

const webhookSecret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
const DOMAIN = "agent.lingwu.xyz";

let directory: string;
let db: Store;
let server: App;
let config: Config;
const sentMails: Record<string, unknown>[] = [];

const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.endsWith("/emails") && init?.method === "POST") {
    const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
    sentMails.push(body);
    return new Response(JSON.stringify({ id: `re_sent_${sentMails.length}` }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
}) as typeof fetch;

function makeConfig(dataDir: string): Config {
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
    agentMailEnabled: true,
    agentMailDomain: DOMAIN,
    agentMailProvider: "resend",
    resendApiKey: "re_test_key",
    resendInboundWebhookSecret: webhookSecret,
    resendEventsWebhookSecret: webhookSecret,
  };
}

function provider() {
  return new ResendProvider({
    apiKey: "re_test_key",
    webhookSecret,
    eventsWebhookSecret: webhookSecret,
    fetch: fakeFetch,
  });
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-agent-mail-tools-"));
  db = await createStore({ dataDir: join(directory, "db") });
  config = makeConfig(directory);
  server = await createApp(db, config, { agentMailProvider: provider() });
});

after(async () => {
  await server?.agent?.stop();
  await db?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

function headers(token: string) {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

async function api(token: string, method: string, path: string, body?: unknown): Promise<Response> {
  return server.app.request(`/api${path}`, {
    method,
    headers: headers(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function read<T>(
  token: string,
  method: string,
  path: string,
  body?: unknown,
  status = 200,
): Promise<T> {
  const response = await api(token, method, path, body);
  assert.equal(response.status, status, await response.clone().text());
  return response.json() as Promise<T>;
}

function agentFixture(id: string, name: string, system = false) {
  return {
    id,
    threadId: `thread-${id}`,
    template: "general",
    name,
    role: "投研助手",
    persona: "理性、审慎的投研助手",
    avatar: "orb",
    system,
    threadExists: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    skills: [],
    customSkills: [],
  };
}

async function setupOwner(agentNames: string[] = ["投研分析师", "另一位分析师"]) {
  const owner = `user-${randomUUID().slice(0, 8)}`;
  const token = (await server.auth.issue(owner)).token;
  const agents = [
    agentFixture("system-agent", "灵悟", true),
    ...agentNames.map((name, i) => agentFixture(`agent-${i}-${owner}`, name)),
  ];
  const saved = await api(token, "PUT", "/agent-space", {
    version: 1,
    currentAgentId: "system-agent",
    agents,
    preferences: { name: "Luffy", risk: "balanced", markets: [], areas: [], goal: "", horizon: "" },
    onboardingDone: true,
    onboardingStep: 0,
  });
  assert.equal(saved.status, 200, await saved.clone().text());
  const listed = await read<AgentMailboxListResponse>(token, "GET", "/agent-mail/mailboxes");
  const agentId = agents[1].id;
  const mailbox = listed.mailboxes.find((item) => item.agentId === agentId);
  assert.ok(mailbox, "agent mailbox should exist");
  const otherMailbox = listed.mailboxes.find(
    (item) => item.agentId !== agentId && item.agentId !== "system-agent",
  );
  assert.ok(otherMailbox, "second agent mailbox should exist");
  return { owner, token, agentId, mailboxes: listed.mailboxes, mailbox, otherMailbox };
}

function inboundPayload(options: {
  to: string;
  from: string;
  subject: string;
  text: string;
  messageId?: string;
  attachments?: unknown[];
}) {
  return {
    type: "email.received",
    created_at: new Date().toISOString(),
    data: {
      email_id: `re_in_${randomUUID()}`,
      from: options.from,
      to: [options.to],
      subject: options.subject,
      text: options.text,
      headers: [
        { name: "Message-ID", value: options.messageId ?? `<${randomUUID()}@example.com>` },
      ],
      ...(options.attachments ? { attachments: options.attachments } : {}),
    },
  };
}

async function postSigned(payload: unknown): Promise<Response> {
  const body = JSON.stringify(payload);
  const svixId = `msg_${randomUUID()}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = svixSignature(webhookSecret, svixId, timestamp, body);
  return server.app.request("/api/agent-mail/inbound", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "svix-id": svixId,
      "svix-timestamp": String(timestamp),
      "svix-signature": signature,
    },
    body,
  });
}

async function inbound(options: Parameters<typeof inboundPayload>[0]) {
  const response = await postSigned(inboundPayload(options));
  assert.equal(response.status, 200, await response.clone().text());
  const payload = (await response.json()) as {
    results: {
      status: string;
      messageId?: string;
      threadId?: string;
    }[];
  };
  const result = payload.results[0];
  assert.ok(result, "inbound should return a result");
  return result;
}

function toolsFor(
  service: AgentMailService,
  owner: string,
  agentId?: string,
): Record<string, TestTool> {
  const deps: AgentMailToolsDeps = {
    service,
    owner,
    ...(agentId ? { agentId } : {}),
  };
  const tools = createAgentMailTools<TestTool>(deps, (name, description, parameters, execute) => ({
    name,
    description,
    run: async (input: unknown) => {
      try {
        return (await execute(parameters.parse(input))) as Record<string, unknown>;
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
  }));
  return Object.fromEntries(tools.map((tool) => [tool.name, tool]));
}

test("agent-email builtin skill is catalogued", () => {
  const skill = loadBuiltinSkills().get("agent-email");
  assert.ok(skill, "agent-email skill should load");
  assert.equal(skill.name, "智能体邮箱");
  assert.match(skill.description, /邮箱/);
  assert.match(skill.body, /mail_draft_reply/);
  assert.match(skill.body, /审批/);
});

test("agent mail tools inspect mail, keep drafts awaiting approval and enforce isolation", async () => {
  const fixture = await setupOwner();
  const service = server.agentMail;
  assert.ok(service, "agentMail service should be exposed");
  const mailbox = await read<AgentMailbox>(
    fixture.token,
    "PATCH",
    `/agent-mail/mailboxes/${fixture.mailbox.id}`,
    {
      allowlist: ["boss@example.com"],
      blocklist: [],
      inboundPolicy: "allowlist",
      replyMode: "off",
      notify: false,
    },
  );

  const main = await inbound({
    to: mailbox.address,
    from: "Boss <boss@example.com>",
    subject: "Q1 outlook",
    text: "Please review AI compute budget.",
    messageId: "<tools-main@example.com>",
    attachments: [
      {
        id: "att-1",
        filename: "report.txt",
        content_type: "text/plain",
        size: 5,
        content: Buffer.from("hello").toString("base64"),
      },
    ],
  });
  assert.equal(main.status, "accepted");
  assert.ok(main.threadId);
  const mainThreadId = main.threadId;

  const travel = await inbound({
    to: mailbox.address,
    from: "Boss <boss@example.com>",
    subject: "Travel plan",
    text: "Delta schedule changed to Friday.",
    messageId: "<tools-travel@example.com>",
  });
  assert.equal(travel.status, "accepted");
  assert.ok(travel.threadId);
  const travelThreadId = travel.threadId;

  const stranger = await inbound({
    to: mailbox.address,
    from: "stranger@example.com",
    subject: "合作机会",
    text: "你好，想聊聊合作。",
    messageId: "<tools-stranger@example.com>",
  });
  assert.equal(stranger.status, "quarantined");
  assert.ok(stranger.threadId);
  const quarantineThreadId = stranger.threadId;

  const tools = toolsFor(service, fixture.owner, fixture.agentId);
  assert.deepEqual(Object.keys(tools).sort(), [
    "mail_draft_reply",
    "mail_forward",
    "mail_list",
    "mail_move_to_trash",
    "mail_read",
    "mail_search",
    "mail_send",
  ]);

  // list: exposes own mailbox and open threads, never quarantined mail.
  const listed = await tools.mail_list.run({});
  const listMailboxes = listed.mailboxes as Array<{ address: string }>;
  assert.ok(listMailboxes.some((item) => item.address === mailbox.address));
  const threads = listed.threads as Array<{
    id: string;
    subject: string;
    state: string;
    pendingCount: number;
  }>;
  assert.deepEqual(threads.map((item) => item.id).sort(), [mainThreadId, travelThreadId].sort());
  assert.ok(threads.some((item) => item.id === mainThreadId && item.subject === "Q1 outlook"));
  assert.ok(threads.every((item) => item.state === "open"));
  assert.equal(
    threads.some((item) => item.id === quarantineThreadId),
    false,
  );

  // read: bounded text and attachment metadata.
  const readMain = await tools.mail_read.run({ threadId: mainThreadId });
  assert.equal(readMain.error, undefined);
  const readThread = readMain.thread as { id: string; subject: string };
  assert.equal(readThread.subject, "Q1 outlook");
  const messages = readMain.messages as Array<{
    direction: string;
    from: string;
    text: string;
    attachments: Array<{ filename: string; mime: string; size: number }>;
  }>;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].direction, "inbound");
  assert.equal(messages[0].from, "boss@example.com");
  assert.match(messages[0].text, /AI compute budget/);
  assert.equal(messages[0].attachments[0]?.filename, "report.txt");
  assert.equal(messages[0].attachments[0]?.mime, "text/plain");
  assert.equal(messages[0].attachments[0]?.size, 5);
  assert.ok(messages[0].text.length <= 12_000);

  const readQuarantine = await tools.mail_read.run({ threadId: quarantineThreadId });
  assert.match(String(readQuarantine.error), /隔离/);

  // search: matches open mail, excludes quarantined mail.
  const searchMain = await tools.mail_search.run({ query: "AI compute" });
  const mainMatches = searchMain.matches as Array<{ threadId: string; snippet: string }>;
  assert.ok(mainMatches.some((item) => item.threadId === mainThreadId));
  assert.match(mainMatches[0]?.snippet ?? "", /AI compute budget/);
  const searchQuarantine = await tools.mail_search.run({ query: "合作" });
  assert.deepEqual(searchQuarantine.matches, []);
  const searchTravel = await tools.mail_search.run({ query: "Delta" });
  assert.ok(
    (searchTravel.matches as Array<{ threadId: string }>).some(
      (item) => item.threadId === travelThreadId,
    ),
  );

  // draft reply: only saved for approval, never sent.
  const sentBefore = sentMails.length;
  const reply = await tools.mail_draft_reply.run({
    threadId: mainThreadId,
    text: "Thanks, I will review the budget.",
  });
  assert.equal(reply.error, undefined);
  assert.equal(reply.status, "awaiting_approval");
  assert.equal(reply.approvalRequired, true);
  assert.equal(reply.threadId, mainThreadId);
  assert.equal(reply.from, mailbox.address);
  assert.deepEqual(reply.to, ["boss@example.com"]);
  assert.ok(reply.draftId);
  assert.equal(sentMails.length, sentBefore);

  const replyQuarantine = await tools.mail_draft_reply.run({
    threadId: quarantineThreadId,
    text: "Should not be allowed.",
  });
  assert.match(String(replyQuarantine.error), /隔离/);

  // send: recipients restricted, drafts still await approval.
  const denied = await tools.mail_send.run({
    to: ["nobody@example.com"],
    subject: "Hello",
    text: "Not allowed.",
  });
  assert.match(String(denied.error), /收件人仅限/);
  const sent = await tools.mail_send.run({
    to: ["boss@example.com"],
    subject: "Follow-up",
    text: "Sharing an update.",
  });
  assert.equal(sent.error, undefined);
  assert.equal(sent.status, "awaiting_approval");
  assert.equal(sent.from, mailbox.address);
  assert.equal(sent.subject, "Follow-up");
  assert.ok(sent.threadId);
  assert.equal(sentMails.length, sentBefore);

  // forward: builds a draft with the original message and optional note.
  const forwardDenied = await tools.mail_forward.run({
    threadId: mainThreadId,
    to: ["nobody@example.com"],
  });
  assert.match(String(forwardDenied.error), /收件人仅限/);
  const forward = await tools.mail_forward.run({
    threadId: mainThreadId,
    to: ["boss@example.com"],
    note: "FYI for the meeting.",
  });
  assert.equal(forward.error, undefined);
  assert.equal(forward.status, "awaiting_approval");
  assert.match(String(forward.subject), /^Fwd: Q1 outlook$/);
  assert.equal(forward.forwardedFrom, "boss@example.com");
  assert.ok(forward.threadId);
  const forwardedThread = await tools.mail_read.run({ threadId: forward.threadId });
  const forwardedMessages = forwardedThread.messages as Array<{ text: string }>;
  assert.match(forwardedMessages[0]?.text ?? "", /FYI for the meeting\./);
  assert.match(forwardedMessages[0]?.text ?? "", /Forwarded message/);
  assert.match(forwardedMessages[0]?.text ?? "", /Please review AI compute budget\./);
  assert.equal(sentMails.length, sentBefore);

  // trash: hides thread from default list/search, blocks replies, keeps mail readable.
  const trashed = await tools.mail_move_to_trash.run({ threadId: travelThreadId });
  assert.equal(trashed.error, undefined);
  assert.equal(trashed.archived, true);
  assert.equal(trashed.state, "archived");
  const afterTrashList = await tools.mail_list.run({});
  assert.equal(
    (afterTrashList.threads as Array<{ id: string }>).some((item) => item.id === travelThreadId),
    false,
  );
  const archivedList = await tools.mail_list.run({ state: "archived" });
  assert.ok(
    (archivedList.threads as Array<{ id: string; state: string }>).some(
      (item) => item.id === travelThreadId && item.state === "archived",
    ),
  );
  const afterTrashSearch = await tools.mail_search.run({ query: "Delta" });
  assert.deepEqual(afterTrashSearch.matches, []);
  const replyArchived = await tools.mail_draft_reply.run({
    threadId: travelThreadId,
    text: "Too late.",
  });
  assert.match(String(replyArchived.error), /回收站/);
  const readArchived = await tools.mail_read.run({ threadId: travelThreadId });
  assert.equal(readArchived.error, undefined);

  // isolation: another agent cannot touch this mailbox or its threads.
  const otherTools = toolsFor(service, fixture.owner, fixture.otherMailbox.agentId);
  const otherList = await otherTools.mail_list.run({});
  assert.deepEqual(
    (otherList.mailboxes as Array<{ address: string }>).map((item) => item.address),
    [fixture.otherMailbox.address],
  );
  assert.deepEqual(otherList.threads, []);
  const otherRead = await otherTools.mail_read.run({ threadId: mainThreadId });
  assert.match(String(otherRead.error), /不属于/);
  const otherReply = await otherTools.mail_draft_reply.run({
    threadId: mainThreadId,
    text: "Cross-agent reply.",
  });
  assert.match(String(otherReply.error), /不属于/);
  const otherExplicit = await otherTools.mail_list.run({ mailboxId: fixture.mailbox.id });
  assert.match(String(otherExplicit.error), /未找到该邮箱/);
  const otherSend = await otherTools.mail_send.run({
    to: ["boss@example.com"],
    subject: "Cross-agent send",
    text: "Not allowed.",
  });
  assert.match(String(otherSend.error), /收件人仅限/);
  const mainExplicit = await tools.mail_list.run({ mailboxId: fixture.otherMailbox.id });
  assert.match(String(mainExplicit.error), /未找到该邮箱/);

  // trash the main thread too: replying is rejected afterwards.
  const trashMain = await tools.mail_move_to_trash.run({ threadId: mainThreadId });
  assert.equal(trashMain.archived, true);
  const replyMainArchived = await tools.mail_draft_reply.run({
    threadId: mainThreadId,
    text: "Should be rejected.",
  });
  assert.match(String(replyMainArchived.error), /回收站/);
  assert.equal(sentMails.length, sentBefore);
});
