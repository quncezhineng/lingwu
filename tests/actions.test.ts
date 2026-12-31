import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ActionService } from "../apps/server/src/actions.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { resolveTaskNotifications } from "../apps/server/src/notifications.ts";
import type { AgentNotification } from "../packages/domain/src/agent.ts";
import { type ActionProposal, eventDraftSchema } from "../packages/domain/src/index.ts";

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error("Promise was not initialized");
  };
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

let db: Store;
before(async () => {
  db = await createStore();
});
after(async () => {
  await db.close();
});
const email = {
  kind: "email.send" as const,
  data: {
    to: ["sam@example.com"],
    subject: "Visit",
    body: "See attached.",
    cc: [],
    bcc: [],
    attachmentIds: [],
  },
};
test("denying a persisted proposal never calls its adapter", async () => {
  let calls = 0;
  const service = new ActionService(db, {
    execute: async () => {
      calls++;
      return "sent";
    },
    connected: async () => true,
  });
  const proposal = await service.propose("deny-user", email);
  assert.equal(proposal.status, "awaiting_review");
  const result = await service.decide("deny-user", proposal.id, proposal.hash, "deny");
  assert.equal(result.status, "denied");
  assert.equal(calls, 0);
});
test("concurrent approval consumes the proposal only once", async () => {
  let calls = 0;
  const service = new ActionService(db, {
    execute: async () => {
      calls++;
      return "provider-receipt";
    },
    connected: async () => true,
  });
  const proposal = await service.propose("once-user", email);
  await Promise.allSettled([
    service.decide("once-user", proposal.id, proposal.hash, "approve"),
    service.decide("once-user", proposal.id, proposal.hash, "approve"),
  ]);
  assert.equal(calls, 1);
  const saved = await db.get("once-user", "actions", proposal.id);
  assert.equal(saved?.status, "succeeded");
  assert.equal(saved?.result, "provider-receipt");
});
test("wrong owner and stale hash cannot approve", async () => {
  const service = new ActionService(db, {
    execute: async () => "sent",
    connected: async () => true,
  });
  const proposal = await service.propose("private-user", email);
  await assert.rejects(
    service.decide("attacker", proposal.id, proposal.hash, "approve"),
    /not found/i,
  );
  await assert.rejects(service.decide("private-user", proposal.id, "stale", "approve"), /changed/i);
});
test("expired and disconnected proposals never reach the provider", async () => {
  let now = Date.now();
  let connected = true;
  let calls = 0;
  const service = new ActionService(db, {
    execute: async () => {
      calls++;
      return "sent";
    },
    connected: async () => connected,
    now: () => now,
  });
  const expired = await service.propose("expired-user", email);
  now += 31 * 60 * 1000;
  await assert.rejects(
    service.decide("expired-user", expired.id, expired.hash, "approve"),
    /expired/i,
  );
  const revoked = await service.propose("revoked-user", email);
  connected = false;
  await assert.rejects(
    service.decide("revoked-user", revoked.id, revoked.hash, "approve"),
    /disconnected/i,
  );
  assert.equal(calls, 0);
});
test("uncertain writes retain uncertainty and cannot be retried", async () => {
  let calls = 0;
  const service = new ActionService(db, {
    execute: async () => {
      calls++;
      throw Object.assign(new Error("Provider response lost"), { outcomeUnknown: true });
    },
    connected: async () => true,
  });
  const proposal = await service.propose("uncertain-user", email);
  const result = await service.decide("uncertain-user", proposal.id, proposal.hash, "approve");
  assert.equal(result.status, "outcome_unknown");
  await service.decide("uncertain-user", proposal.id, proposal.hash, "approve");
  assert.equal(calls, 1);
});
test("another service instance sees persisted proposals", async () => {
  const options = { execute: async () => "created", connected: async () => true };
  const first = new ActionService(db, options);
  const proposal = await first.propose("resume-user", email);
  const second = new ActionService(db, options);
  assert.equal(
    (await second.decide("resume-user", proposal.id, proposal.hash, "approve")).status,
    "succeeded",
  );
});
test("event validation preserves all-day semantics and rejects missing offsets", () => {
  const base = { title: "Visit", start: "2026-10-23", end: "2026-10-24", allDay: true };
  assert.equal(eventDraftSchema.parse(base).start, "2026-10-23");
  assert.equal(eventDraftSchema.safeParse({ ...base, allDay: false }).success, false);
  assert.equal(eventDraftSchema.safeParse({ ...base, end: "2026-10-22" }).success, false);
  assert.equal(eventDraftSchema.safeParse({ ...base, timeZone: "Not/AZone" }).success, false);
});
test("account switching and reconnecting invalidate a prepared action", async () => {
  let connection = { id: "connection-a", account: "a@example.com" };
  let calls = 0;
  const service = new ActionService(db, {
    execute: async () => {
      calls++;
      return "sent";
    },
    connected: async () => true,
    connection: async () => connection,
  });
  const proposal = await service.propose("account-user", email);
  assert.equal(proposal.account, "a@example.com");
  connection = { id: "connection-b", account: "b@example.com" };
  await assert.rejects(
    service.decide("account-user", proposal.id, proposal.hash, "approve"),
    /connection changed/i,
  );
  connection = { id: "connection-new-a", account: "a@example.com" };
  await assert.rejects(
    service.decide("account-user", proposal.id, proposal.hash, "approve"),
    /connection changed/i,
  );
  assert.equal(calls, 0);
});

test("review stores authoritative calendar details and binds execution to their version", async () => {
  const target = {
    id: "event-1",
    ...eventDraftSchema.parse({
      title: "Provider title",
      start: "2026-10-23",
      end: "2026-10-24",
      allDay: true,
    }),
  };
  let version = '"revision-1"';
  const service = new ActionService(db, {
    connected: async () => true,
    connection: async () => ({ id: "calendar-connection", account: "me@example.com" }),
    prepare: async (_owner, input, connectionId) => {
      assert.equal(connectionId, "calendar-connection");
      assert.equal(input.kind, "calendar.delete");
      return {
        input: {
          kind: "calendar.delete",
          data: { eventId: target.id, calendarId: "primary", title: target.title },
        },
        target,
        targetVersion: version,
      };
    },
    execute: async (_owner, input, connectionId, targetVersion) => {
      assert.ok(input.kind === "calendar.delete");
      assert.equal(input.data.title, "Provider title");
      assert.equal(connectionId, "calendar-connection");
      assert.equal(targetVersion, '"revision-1"');
      return "Deleted";
    },
  });
  const input = {
    kind: "calendar.delete",
    data: { eventId: target.id, calendarId: "primary", title: "Untrusted title" },
  };
  const proposal = await service.propose("review-owner", input);
  assert.equal(proposal.title, "Delete Provider title");
  assert.deepEqual(proposal.target, target);
  assert.equal(proposal.targetVersion, version);
  version = '"revision-2"';
  const newer = await service.propose("review-owner", input);
  assert.notEqual(newer.hash, proposal.hash);
  assert.equal(
    (await service.decide("review-owner", proposal.id, proposal.hash, "approve")).status,
    "succeeded",
  );
});

test("idempotent proposal replay returns a completed action before another provider preparation", async () => {
  let preparations = 0;
  const service = new ActionService(db, {
    connected: async () => true,
    prepare: async (_owner, input) => {
      preparations++;
      return { input };
    },
    execute: async () => "sent",
  });
  const proposal = await service.propose("replay-owner", email, "run/tool-1");
  await service.decide("replay-owner", proposal.id, proposal.hash, "approve");
  const replay = await service.propose("replay-owner", email, "run/tool-1");
  assert.equal(replay.id, proposal.id);
  assert.equal(replay.status, "succeeded");
  assert.equal(preparations, 1);
  const otherOwner = await service.propose("different-owner", email, "run/tool-1");
  assert.equal(otherOwner.status, "awaiting_review");
});

test("concurrent idempotent proposals retain a single persisted review and activity entry", async () => {
  const service = new ActionService(db, {
    connected: async () => true,
    execute: async () => "sent",
  });
  const results = await Promise.all([
    service.propose("concurrent-replay", email, "run/tool-1"),
    service.propose("concurrent-replay", email, "run/tool-1"),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal((await db.list("concurrent-replay", "actions")).length, 1);
  assert.equal((await db.list("concurrent-replay", "activity")).length, 1);
});

test("an expired stale review cannot overwrite a concurrently executing action", async (t) => {
  let now = Date.now();
  const read = deferred<void>();
  const resumeRead = deferred<void>();
  const executing = deferred<void>();
  const finishExecution = deferred<string>();
  const service = new ActionService(db, {
    connected: async () => true,
    now: () => now,
    execute: async () => {
      executing.resolve();
      return finishExecution.promise;
    },
  });
  const proposal = await service.propose("expiry-race", email);
  const originalGet = db.get.bind(db);
  let intercept = true;
  t.mock.method(db, "get", async (...args: Parameters<Store["get"]>) => {
    const result = await originalGet(...args);
    if (intercept && args[0] === "expiry-race" && args[1] === "actions") {
      intercept = false;
      read.resolve();
      await resumeRead.promise;
    }
    return result;
  });
  const stale = service.decide("expiry-race", proposal.id, proposal.hash, "approve");
  await read.promise;
  const approval = service.decide("expiry-race", proposal.id, proposal.hash, "approve");
  await executing.promise;
  now += 31 * 60 * 1000;
  resumeRead.resolve();
  await stale.catch((error) => assert.match(error.message, /expired/i));
  const saved = await db.get<ActionProposal>("expiry-race", "actions", proposal.id);
  finishExecution.resolve("sent");
  await approval;
  assert.equal(saved?.status, "executing");
});

test("a task cancelled between claim and execution never reaches the provider", async (t) => {
  let calls = 0;
  const service = new ActionService(db, {
    execute: async () => {
      calls++;
      return "sent";
    },
    connected: async () => true,
  });
  const proposal = await service.propose("cancel-race", email, undefined, "task-1");
  await db.put("cancel-race", "tasks", { id: "task-1", status: "running" });
  const originalClaim = db.claim.bind(db);
  let intercept = true;
  t.mock.method(db, "claim", async (...args: Parameters<Store["claim"]>) => {
    const result = await originalClaim(...args);
    if (intercept && args[0] === "cancel-race") {
      intercept = false;
      // Inject the race: the task is cancelled after the claim commits, before execute runs.
      await db.compareAndSwap(
        "cancel-race",
        "tasks",
        "task-1",
        { status: "running" },
        { status: "cancelled" },
      );
    }
    return result;
  });
  await assert.rejects(
    service.decide("cancel-race", proposal.id, proposal.hash, "approve"),
    /resume the task/i,
  );
  assert.equal(calls, 0);
  const saved = await db.get<ActionProposal>("cancel-race", "actions", proposal.id);
  assert.equal(saved?.status, "awaiting_review");
});

test("a decided review clears the unread notification it raised", async () => {
  const owner = "notice-user";
  const service = new ActionService(db, {
    execute: async () => "sent",
    connected: async () => true,
    decided: (actionOwner, action) => resolveTaskNotifications(db, actionOwner, action.taskId),
  });
  const notice: AgentNotification = {
    id: "review-notice",
    taskId: "review-task",
    title: "Ready for your review",
    body: "Send “Visit”",
    createdAt: new Date().toISOString(),
    read: false,
  };
  const otherTaskNotice: AgentNotification = {
    ...notice,
    id: "other-task-notice",
    taskId: "other",
  };
  const workspaceNotice: AgentNotification = { ...notice, id: "workspace-notice" };
  delete workspaceNotice.taskId;
  await db.put(owner, "notifications", notice);
  await db.put(owner, "notifications", otherTaskNotice);
  await db.put(owner, "notifications", workspaceNotice);

  const proposal = await service.propose(owner, email, "review-notice-key", notice.taskId);
  await service.decide(owner, proposal.id, proposal.hash, "deny");

  assert.equal((await db.get<AgentNotification>(owner, "notifications", notice.id))?.read, true);
  assert.equal(
    (await db.get<AgentNotification>(owner, "notifications", otherTaskNotice.id))?.read,
    false,
    "another task's notice stays unread",
  );
  assert.equal(
    (await db.get<AgentNotification>(owner, "notifications", workspaceNotice.id))?.read,
    false,
    "a notice without a task stays unread",
  );
});

test("a review past its expiry stops waiting for the person", async () => {
  const owner = "stale-review";
  let now = Date.now();
  const opened = new ActionService(db, {
    execute: async () => "sent",
    connected: async () => true,
    now: () => now,
  });
  const stale = await opened.propose(owner, email, "stale-review-key", "stale-task");
  now += 31 * 60 * 1000;
  const fresh = await opened.propose(owner, email, "fresh-review-key");

  const swept = (await opened.expireStale()).filter((entry) => entry.owner === owner);
  assert.deepEqual(
    swept.map((entry) => entry.value.id),
    [stale.id],
    "only the review past its expiry is retired",
  );
  assert.equal(swept[0].value.taskId, "stale-task");
  assert.equal((await db.get<ActionProposal>(owner, "actions", stale.id))?.status, "expired");
  assert.equal(
    (await db.get<ActionProposal>(owner, "actions", fresh.id))?.status,
    "awaiting_review",
    "a review still inside its window keeps waiting",
  );
});

test("credential.use approval decrypts via the vault executor, not the Google path", async () => {
  // 「使用需确认」审批（P1）：credential.use 走独立的 executeCredential 执行器，
  // 不要求 Google 连接，也不走 execute（Google）回调。
  let googleCalls = 0;
  let revealed: string | undefined;
  const service = new ActionService(db, {
    // 故意让 connected 恒 false 且 connection 恒 null，验证 credential.use 不受影响。
    connected: async () => false,
    connection: async () => null,
    execute: async () => {
      googleCalls++;
      return "google-sent";
    },
    executeCredential: async (_owner, input) => {
      revealed = input.data.credentialId;
      return "secret-value";
    },
  });
  const proposal = await service.propose("credential-user", {
    kind: "credential.use",
    data: { credentialId: "cred-1", name: "站点登录", purpose: "登录内部后台拉取数据" },
  });
  assert.equal(proposal.status, "awaiting_review");
  assert.equal(proposal.title, "Use “站点登录”");
  assert.equal(proposal.account, undefined, "credential.use 不绑定 Google 账户");

  const decided = await service.decide("credential-user", proposal.id, proposal.hash, "approve");
  assert.equal(decided.status, "succeeded");
  assert.equal(decided.result, "secret-value");
  assert.equal(revealed, "cred-1");
  assert.equal(googleCalls, 0, "credential.use 不得触发 Google 执行器");
});

test("credential.use without an executor fails closed on approval", async () => {
  const service = new ActionService(db, {
    connected: async () => false,
    execute: async () => "unused",
  });
  const proposal = await service.propose("no-vault-user", {
    kind: "credential.use",
    data: { credentialId: "cred-1", name: "站点登录", purpose: "登录" },
  });
  const decided = await service.decide("no-vault-user", proposal.id, proposal.hash, "approve");
  assert.equal(decided.status, "failed");
  assert.match(decided.error ?? "", /executor/i);
});
