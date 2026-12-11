import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { EventSchemas, EventType, type RunAgentInput } from "@ag-ui/core";
import { lastValueFrom, toArray } from "rxjs";
import { claimAddress } from "../apps/server/src/agent-mail/addresses.ts";
import { createApp } from "../apps/server/src/app.ts";
import { defaultAgentMailConfig } from "../apps/server/src/config.ts";
import { ConversationAgent } from "../apps/server/src/engine/conversation.ts";
import type { ActionProposal } from "../packages/domain/src/index.ts";
import { browserFixture } from "./helpers/browser.ts";
import { modelFixture } from "./helpers/model.ts";

const draft = { to: ["sam@example.com"], subject: "季度复盘", body: "要点如下。" };

async function fixture(t: TestContext, enabled: boolean) {
  const browser = await browserFixture(t, () => {
    throw new Error("Drafting email must not use the browser");
  });
  const config = {
    ...browser.config,
    agentBackend: "model" as const,
    model: "openai/fixture",
    agentMail: { ...defaultAgentMailConfig, enabled },
  };
  let cloudflareCalls = 0;
  const server = await createApp(browser.db, config, {
    mailFetch: (async () => {
      cloudflareCalls++;
      throw new Error("Drafting must not send");
    }) as unknown as typeof fetch,
  });
  t.after(() => server.agent.stop());
  await browser.db.put("local-user", "agent-settings", {
    id: "space",
    version: 1,
    currentAgentId: "desk",
    agents: [
      { id: "desk", threadId: "desk-thread", name: "研究员", installedConnectors: ["agentmail"] },
    ],
  });
  return {
    ...browser,
    ...server,
    cloudflareCalls: () => cloudflareCalls,
    conversation: new ConversationAgent(config, server.agent, "local-user"),
  };
}

async function run(conversation: ConversationAgent, threadId: string) {
  const input: RunAgentInput = {
    threadId,
    runId: randomUUID(),
    messages: [{ id: randomUUID(), role: "user", content: "给 sam 发一封季度复盘邮件" }],
    tools: [],
    context: [],
    state: {},
  };
  const events = (await lastValueFrom(conversation.run(input).pipe(toArray()))).map((event) =>
    EventSchemas.parse(event),
  );
  assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
  const result = events.find((event) => event.type === EventType.TOOL_CALL_RESULT);
  return result && result.type === EventType.TOOL_CALL_RESULT
    ? JSON.parse(result.content)
    : undefined;
}

test("draft_email in a bot's direct chat only creates a review from its own address", async (t) => {
  const { requests } = await modelFixture(t, (index) =>
    index === 0 ? { name: "draft_email", arguments: draft } : undefined,
  );
  const f = await fixture(t, true);
  const address = await claimAddress(f.db, "local-user", "desk", "desk");
  const result = await run(f.conversation, "desk-thread");
  assert.equal(result.status, "awaiting_review");
  assert.equal(result.from, `bot+${address.key}@agent.invstbot.com`);
  assert.ok(requests[0].body.includes('"name":"draft_email"'));
  assert.match(requests[0].body, /never say it was sent/);
  const actions = await f.db.list<ActionProposal>("local-user", "actions");
  assert.equal(actions.length, 1);
  assert.equal(actions[0].provider, "agentmail");
  assert.equal(actions[0].status, "awaiting_review");
  assert.equal(f.cloudflareCalls(), 0);
});

test("draft_email refuses outside a bot's own chat", async (t) => {
  await modelFixture(t, (index) =>
    index === 0 ? { name: "draft_email", arguments: draft } : undefined,
  );
  const f = await fixture(t, true);
  await claimAddress(f.db, "local-user", "desk", "desk");
  const result = await run(f.conversation, "some-other-thread");
  assert.match(result.error, /direct chat/);
  assert.equal((await f.db.list("local-user", "actions")).length, 0);
});

test("the draft_email tool is not offered while bot email is off", async (t) => {
  const { requests } = await modelFixture(t, () => undefined);
  const f = await fixture(t, false);
  await run(f.conversation, "desk-thread");
  assert.equal(requests[0].body.includes('"name":"draft_email"'), false);
});
