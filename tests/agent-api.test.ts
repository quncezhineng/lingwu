import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { CopilotKitIntelligence } from "@copilotkit/runtime/v2";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import type {
  AgentMemory,
  AgentNotification,
  AgentTask,
  AgentWorkspace,
  Goal,
  Idea,
  Monitor,
  RunEvent,
} from "../packages/domain/src/agent.ts";
import { defaultAgentName } from "../packages/domain/src/agent.ts";

let db: Store, server: Awaited<ReturnType<typeof createApp>>, directory: string, token: string;
let config: Config;
const headers = () => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });
const request = (path: string, body?: unknown) =>
  server.app.request(`/api/agent${path}`, {
    headers: headers(),
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
async function read<T>(path: string, body?: unknown, status = 200): Promise<T> {
  const response = await request(path, body);
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}
function milestoneState(milestones: Goal["milestones"] = []) {
  return milestones.map(({ completedAt, ...milestone }) => ({
    ...milestone,
    hasCompletedAt: Boolean(completedAt),
  }));
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-agent-api-"));
  db = await createStore({ dataDir: join(directory, "db") });
  config = {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir: directory,
    agentBackend: "model",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: ["http://localhost:8081"],
  };
  server = await createApp(db, config);
  const session = await server.app.request("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(session.status, 200);
  token = (await session.json()).token;
});
beforeEach(async () => {
  // Keep persisted fixtures and the session, but give each independent test its
  // own app middleware state, including the per-connection request budget.
  await server.agent.stop();
  server = await createApp(db, config);
});
after(async () => {
  await server?.agent?.stop();
  await db?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("agent API requires a session and reports the actual worker state", async () => {
  assert.equal((await server.app.request("/api/agent")).status, 401);
  assert.equal(
    (
      await server.app.request("/api/agent/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Plan the week" }),
      })
    ).status,
    401,
  );
  const workspace = await read<AgentWorkspace>("");
  assert.equal(workspace.worker.running, false);
  assert.equal(workspace.identity.name, defaultAgentName);
  assert.equal(workspace.identity.tone, "warm");
});

test("the main Rich Thread survives reopening and concurrent initialization", async (t) => {
  t.mock.method(
    CopilotKitIntelligence.prototype,
    "getOrCreateThread",
    async (input: Parameters<CopilotKitIntelligence["getOrCreateThread"]>[0]) => ({
      id: input.threadId,
    }),
  );
  assert.equal((await server.app.request("/api/main-thread")).status, 401);
  const responses = await Promise.all(
    Array.from({ length: 3 }, () => server.app.request("/api/main-thread", { headers: headers() })),
  );
  const threads = await Promise.all(responses.map((response) => response.json()));
  assert.ok(threads.every((thread) => thread.threadId === threads[0].threadId));
  assert.equal(threads[0].existing, true);
  const reopened = await (
    await server.app.request("/api/main-thread", { headers: headers() })
  ).json();
  assert.equal(reopened.threadId, threads[0].threadId);
  assert.equal(reopened.existing, true);
  assert.equal(await db.get("other-user", "conversation-settings", "main"), null);
});

test("task detail and controls stay scoped to the authenticated owner", async () => {
  const task = await read<AgentTask>(
    "/tasks",
    { prompt: "Plan the week", owner: "other-user" },
    201,
  );
  assert.equal(task.status, "queued");
  assert.ok(task.plan.length > 0);
  const hidden = await server.agent.createTask("other-user", { prompt: "Private task" });
  assert.equal((await request(`/tasks/${hidden.id}`)).status, 404);
  assert.equal((await request(`/tasks/${hidden.id}/control`, { action: "cancel" })).status, 404);
  assert.equal((await request(`/tasks/${hidden.id}/input`, { answer: "Private" })).status, 404);
  const snapshot = await read<AgentWorkspace>("");
  assert.ok(snapshot.tasks.some((item) => item.id === task.id));
  assert.ok(!snapshot.tasks.some((item) => item.id === hidden.id));
  assert.equal((await server.agent.getTask("other-user", hidden.id)).status, "queued");
  await server.agent.control("other-user", hidden.id, "cancel");
  assert.equal(
    (await read<AgentTask>(`/tasks/${task.id}/control`, { action: "pause" })).status,
    "paused",
  );
  assert.equal(
    (await read<AgentTask>(`/tasks/${task.id}/control`, { action: "resume" })).status,
    "queued",
  );
  assert.equal(
    (await read<AgentTask>(`/tasks/${task.id}/control`, { action: "cancel" })).status,
    "cancelled",
  );
  const detail = await read<{ task: AgentTask; events: RunEvent[]; artifacts: unknown[] }>(
    `/tasks/${task.id}`,
  );
  assert.equal(detail.task.status, "cancelled");
  assert.equal(detail.events.length, 3);
  assert.deepEqual(detail.artifacts, []);
});

test("agent request validation rejects malformed input with useful JSON errors", async () => {
  for (const [path, body] of [
    ["/tasks", { prompt: " " }],
    ["/tasks", { prompt: "Plan", kind: "unknown" }],
    ["/tasks/missing/control", { action: "delete" }],
    ["/tasks/missing/input", { answer: " " }],
    ["/goals", { title: " " }],
    ["/goals/missing", { status: "unknown" }],
    ["/goals/missing", { milestones: [{ id: "one", title: "Step", done: "yes" }] }],
    [
      "/monitors",
      { title: "Price", url: "https://example.com", condition: "price_below", value: "bad" },
    ],
    ["/monitors/missing/control", { action: "delete" }],
    ["/ideas/missing", { action: "accept", prompt: " " }],
    ["/memories", { text: " " }],
    ["/identity", { name: "LingWu", tone: "angry" }],
    ["/identity", { name: "LingWu", tone: "warm", communication: "verbose" }],
    ["/sample-page", { text: "a".repeat(100001) }],
  ] satisfies [string, unknown][]) {
    const response = await request(path, body);
    assert.equal(response.status, 422, path);
    assert.equal(typeof (await response.json()).error, "string", path);
  }
  const malformed = await server.app.request("/api/agent/tasks", {
    method: "POST",
    headers: headers(),
    body: "{",
  });
  assert.equal(malformed.status, 400);
});

test("goal updates validate milestones and pausing a goal pauses its task", async () => {
  const goal = await read<Goal>("/goals", { title: "Travel", milestones: ["Choose dates"] }, 201);
  const task = await read<AgentTask>("/tasks", { prompt: "Find dates", goalId: goal.id }, 201);
  const saved = await read<Goal>(`/goals/${goal.id}`, {
    status: "paused",
    milestones: goal.milestones.map((milestone) => ({ ...milestone, done: true })),
  });
  assert.equal(saved.status, "paused");
  assert.equal(saved.milestones[0].done, true);
  assert.equal((await read<{ task: AgentTask }>(`/tasks/${task.id}`)).task.status, "paused");
  const hidden = await server.agent.createGoal("other-user", { title: "Private goal" });
  assert.equal((await request(`/goals/${hidden.id}`, { status: "completed" })).status, 404);
  assert.equal(
    (await request("/tasks", { prompt: "Link private goal", goalId: hidden.id })).status,
    404,
  );
});

test("a reminder can carry goal context into its durable task", async () => {
  const goal = await read<Goal>(
    "/goals",
    { title: "Monitor semiconductors", milestones: ["Review filings"] },
    201,
  );
  const secondGoal = await read<Goal>(
    "/goals",
    { title: "Monitor software", milestones: ["Review pricing"] },
    201,
  );
  const privateGoal = await server.agent.createGoal("other-user", {
    title: "Private goal",
    milestones: ["Private milestone"],
  });
  const input = {
    title: "Semiconductor filing watch",
    url: "sample://availability",
    condition: "change",
    intervalMinutes: 15,
    goalId: goal.id,
    milestoneId: goal.milestones[0].id,
  };
  for (const [bad, status] of [
    [{ ...input, goalId: undefined }, 422],
    [{ ...input, goalId: privateGoal.id, milestoneId: privateGoal.milestones[0].id }, 404],
    [{ ...input, milestoneId: "missing" }, 404],
  ] as const)
    assert.equal((await request("/monitors", bad)).status, status);

  const monitor = await read<Monitor>("/monitors", input, 201);
  assert.equal(monitor.goalId, goal.id);
  assert.equal(monitor.milestoneId, goal.milestones[0].id);
  const task = await server.agent.getTask("local-user", monitor.taskId);
  assert.equal(task.goalId, goal.id);
  assert.equal(task.milestoneId, goal.milestones[0].id);

  assert.equal(
    (
      await request(`/monitors/${monitor.id}`, {
        ...input,
        goalId: privateGoal.id,
        milestoneId: privateGoal.milestones[0].id,
      })
    ).status,
    404,
  );
  const edited = await read<Monitor>(`/monitors/${monitor.id}`, {
    ...input,
    title: "Updated semiconductor filing watch",
  });
  assert.equal(edited.goalId, goal.id);
  assert.equal(edited.milestoneId, goal.milestones[0].id);

  const rebound = await read<Monitor>(`/monitors/${monitor.id}`, {
    ...input,
    title: "Software pricing watch",
    goalId: secondGoal.id,
    milestoneId: secondGoal.milestones[0].id,
  });
  assert.equal(rebound.goalId, secondGoal.id);
  assert.equal(rebound.milestoneId, secondGoal.milestones[0].id);
  const reboundTask = await server.agent.getTask("local-user", monitor.taskId);
  assert.equal(reboundTask.goalId, secondGoal.id);
  assert.equal(reboundTask.milestoneId, secondGoal.milestones[0].id);

  const wholeGoal = await read<Monitor>(`/monitors/${monitor.id}`, {
    ...input,
    title: "Software goal watch",
    goalId: secondGoal.id,
    milestoneId: null,
  });
  assert.equal(wholeGoal.goalId, secondGoal.id);
  assert.equal(wholeGoal.milestoneId, undefined);
  assert.equal((await server.agent.getTask("local-user", monitor.taskId)).milestoneId, null);

  const standalone = await read<Monitor>(`/monitors/${monitor.id}`, {
    ...input,
    title: "Independent watch",
    goalId: null,
    milestoneId: null,
  });
  assert.equal(standalone.goalId, undefined);
  assert.equal(standalone.milestoneId, undefined);
  const standaloneTask = await server.agent.getTask("local-user", monitor.taskId);
  assert.equal(standaloneTask.goalId, null);
  assert.equal(standaloneTask.milestoneId, null);

  await read(`/monitors/${monitor.id}/control`, { action: "stop" });
});

test("memories can be edited and forgotten while identity changes persist", async () => {
  const memory = await read<AgentMemory>(
    "/memories",
    { text: "I prefer morning meetings", source: "You", category: "风险偏好" },
    201,
  );
  assert.equal(memory.category, "风险偏好");
  const updated = await read<AgentMemory>(`/memories/${memory.id}`, {
    text: "I prefer afternoon meetings",
    category: "分析习惯",
  });
  assert.equal(updated.id, memory.id);
  assert.equal(updated.createdAt, memory.createdAt);
  assert.equal(updated.source, "You");
  assert.equal(updated.category, "分析习惯");
  assert.equal(typeof updated.updatedAt, "string");
  assert.equal(
    (
      await request("/memories", {
        text: "Invalid category",
        category: "Unknown",
      })
    ).status,
    422,
  );
  await db.put("local-user", "memories", {
    id: "legacy-memory-without-category",
    text: "Legacy preference",
    source: "You",
    createdAt: "2026-10-01T00:00:00.000Z",
  });
  const legacyMemory = (await read<AgentWorkspace>("")).memories.find(
    (item) => item.id === "legacy-memory-without-category",
  );
  assert.equal(legacyMemory?.category, undefined);
  await db.put("other-user", "memories", { ...memory, id: "private-memory" });
  const privateIdentity = await db.get("other-user", "agent-settings", "identity");
  assert.equal((await request("/memories/private-memory", { text: "Overwrite" })).status, 404);
  assert.equal((await request("/memories/private-memory/forget", {})).status, 404);
  await read("/identity", {
    name: "Nova",
    nameCustomized: true,
    tagline: "Markets, made legible.",
    tone: "concise",
    communication: "bullets",
    style: "Use metric units and avoid emoji.",
    userName: "Mina",
    avatar: "avatar2",
    showChatUpdates: false,
  });
  const snapshot = await read<AgentWorkspace>("");
  assert.equal(snapshot.identity.name, "Nova");
  assert.equal(snapshot.identity.nameCustomized, true);
  assert.equal(snapshot.identity.tagline, "Markets, made legible.");
  assert.equal(snapshot.identity.tone, "concise");
  assert.equal(snapshot.identity.communication, "bullets");
  assert.equal(snapshot.identity.style, "Use metric units and avoid emoji.");
  assert.equal(snapshot.identity.userName, "Mina");
  assert.equal(snapshot.identity.avatar, "avatar2");
  assert.equal(snapshot.identity.showChatUpdates, false);
  assert.equal(
    (await request("/identity", { name: "Nova", tone: "warm", avatar: "invalid" })).status,
    422,
  );
  assert.equal(snapshot.memories.find((item) => item.id === memory.id)?.text, updated.text);
  assert.equal(snapshot.memories.find((item) => item.id === memory.id)?.category, "分析习惯");
  assert.deepEqual(await db.get("other-user", "agent-settings", "identity"), privateIdentity);
  assert.deepEqual(await read(`/memories/${memory.id}/forget`, {}), { ok: true });
  assert.deepEqual(await read("/memories/legacy-memory-without-category/forget", {}), { ok: true });
  assert.ok(!(await read<AgentWorkspace>("")).memories.some((item) => item.id === memory.id));
  assert.ok(await db.get("other-user", "memories", "private-memory"));
});

test("idea dismissal survives refresh and concurrent acceptance creates one task while goals stay hidden", async () => {
  const ideas = await read<Idea[]>("/ideas/refresh", {});
  assert.ok(ideas.length >= 2);
  assert.ok(ideas.every((idea) => idea.evidence.length > 0));
  const dismissed = ideas[0],
    accepted = ideas[1];
  assert.equal(
    (await read<Idea>(`/ideas/${dismissed.id}`, { action: "dismiss" })).status,
    "dismissed",
  );
  assert.equal(
    (await read<Idea[]>("/ideas/refresh", {})).find((idea) => idea.id === dismissed.id)?.status,
    "dismissed",
  );
  const before = await read<AgentWorkspace>("");
  const results = await Promise.all([
    read<Idea>(`/ideas/${accepted.id}`, { action: "accept" }),
    read<Idea>(`/ideas/${accepted.id}`, { action: "accept" }),
  ]);
  assert.equal(results[0].status, "accepted");
  assert.equal(results[0].taskId, results[1].taskId);
  const after = await read<AgentWorkspace>("");
  assert.equal(after.goals.length, before.goals.length);
  assert.equal(after.tasks.length, before.tasks.length + 1);
  assert.ok(results[0].taskId);
  await read(`/tasks/${results[0].taskId}/control`, { action: "cancel" });
});

test("notification reads do not load the full agent workspace", async (t) => {
  t.mock.method(server.agent, "snapshot", async () => {
    throw new Error("notifications route must not call snapshot");
  });
  const response = await request("/notifications");
  assert.equal(response.status, 200, await response.clone().text());
  assert.ok(Array.isArray(await response.json()));
});

test("retired source refresh alerts are hidden from notification surfaces", async () => {
  const owner = "local-user";
  const createdAt = new Date().toISOString();
  const retired: AgentNotification = {
    id: "retired-source-refresh-test",
    title: "Source refresh needs attention",
    body: "Reconnect the source or refresh Ideas to see the error.",
    createdAt,
    read: false,
  };
  const current: AgentNotification = {
    id: "current-notification-test",
    title: "Current notification",
    body: "This notification remains visible",
    createdAt,
    read: false,
  };
  await db.put(owner, "notifications", retired);
  await db.put(owner, "notifications", current);

  try {
    const listed = await read<AgentNotification[]>("/notifications");
    assert.equal(
      listed.some((item) => item.id === retired.id),
      false,
    );
    assert.ok(listed.some((item) => item.id === current.id));

    const snapshot = await read<AgentWorkspace>("");
    assert.equal(
      snapshot.notifications.some((item) => item.id === retired.id),
      false,
    );
    assert.ok(snapshot.notifications.some((item) => item.id === current.id));
  } finally {
    await db.remove(owner, "notifications", retired.id);
    await db.remove(owner, "notifications", current.id);
  }
});

test("mark-all notifications reads every unread item for the owner only", async () => {
  const owner = "local-user";
  const before = await read<AgentNotification[]>("/notifications");
  const previouslyUnread = before.filter((item) => !item.read);
  const createdAt = new Date().toISOString();
  const testNotices: AgentNotification[] = [
    {
      id: "bulk-read-test-1",
      title: "Bulk read test 1",
      body: "First unread notification",
      createdAt,
      read: false,
    },
    {
      id: "bulk-read-test-2",
      title: "Bulk read test 2",
      body: "Second unread notification",
      createdAt,
      read: false,
    },
    {
      id: "bulk-read-already-read",
      title: "Already read",
      body: "This item must not count as updated",
      createdAt,
      read: true,
    },
  ];
  const otherOwnerNotice: AgentNotification = {
    id: "bulk-read-other-owner",
    title: "Another owner's notification",
    body: "This must remain unread",
    createdAt,
    read: false,
  };
  for (const notice of testNotices) await db.put(owner, "notifications", notice);
  await db.put("other-user", "notifications", otherOwnerNotice);

  try {
    assert.deepEqual(await read("/notifications/read-all", {}), {
      updated: previouslyUnread.length + 2,
    });
    const after = await read<AgentNotification[]>("/notifications");
    assert.ok(
      after.filter((item) => item.id.startsWith("bulk-read-test-")).every((item) => item.read),
    );
    assert.deepEqual(await read("/notifications/read-all", {}), { updated: 0 });
    assert.equal(
      (await db.get<AgentNotification>("other-user", "notifications", otherOwnerNotice.id))?.read,
      false,
    );
  } finally {
    for (const notice of testNotices) await db.remove(owner, "notifications", notice.id);
    for (const notice of previouslyUnread) await db.put(owner, "notifications", notice);
    await db.remove("other-user", "notifications", otherOwnerNotice.id);
  }
});

test("handling a task clears the notification that was waiting on the person", async () => {
  const owner = "local-user";
  const task = await read<AgentTask>("/tasks", { prompt: "Book a table" }, 201);
  const notice: AgentNotification = {
    id: "answer-notice",
    taskId: task.id,
    title: "Your details are needed",
    body: "Which day works?",
    createdAt: new Date().toISOString(),
    read: false,
  };
  await db.put(owner, "notifications", notice);
  const waiting = {
    ...(await server.agent.getTask(owner, task.id)),
    status: "waiting_input" as const,
    question: "Which day works?",
  };
  await db.put(owner, "tasks", waiting);

  const answered = await read<AgentTask>(`/tasks/${task.id}/input`, { answer: "Friday" });
  assert.notEqual(answered.status, "waiting_input");
  assert.equal(answered.state.answer, "Friday");
  assert.equal(answered.state.answeredQuestion, "Which day works?");
  assert.equal(typeof answered.state.answeredAt, "string");
  assert.equal((await db.get<AgentNotification>(owner, "notifications", notice.id))?.read, true);

  // Cancelling the task is the same kind of "already handled" and clears its notices too.
  const cancelNotice: AgentNotification = { ...notice, id: "cancel-notice", read: false };
  await db.put(owner, "notifications", cancelNotice);
  await read(`/tasks/${task.id}/control`, { action: "cancel" });
  assert.equal(
    (await db.get<AgentNotification>(owner, "notifications", cancelNotice.id))?.read,
    true,
  );
});

test("sample monitor saves its baseline and deduplicates notifications for repeated changes", async () => {
  await read("/sample-page", { text: "No tables available" });
  const monitor = await read<Monitor>(
    "/monitors",
    {
      title: "Dinner availability",
      url: "sample://availability",
      condition: "change",
      intervalMinutes: 1,
    },
    201,
  );
  const notifications = async () =>
    (await read<AgentNotification[]>("/notifications")).filter(
      (item) => item.taskId === monitor.taskId,
    );
  await server.agent.worker.tick();
  assert.equal(
    (await read<{ task: AgentTask }>(`/tasks/${monitor.taskId}`)).task.status,
    "scheduled",
  );
  assert.equal((await notifications()).length, 0);
  for (const text of [
    "One table at 7 pm",
    "One table at 7 pm",
    "Two tables at 7 pm",
    "One table at 7 pm",
  ]) {
    await read("/sample-page", { text });
    await read(`/monitors/${monitor.id}/control`, { action: "check" });
    await server.agent.worker.tick();
  }
  const found = await notifications();
  // Identical repeats stay quiet; the final flip back to a previously seen
  // page is a new change event and alerts again.
  assert.equal(found.length, 3);
  assert.ok(found.every((item) => !item.read));
  const readNotification = await read<AgentNotification>(`/notifications/${found[0].id}/read`, {});
  assert.equal(readNotification.read, true);
  assert.equal((await notifications()).find((item) => item.id === found[0].id)?.read, true);
  const snapshot = await read<AgentWorkspace>("");
  assert.equal(snapshot.monitors.find((item) => item.id === monitor.id)?.checks, 5);
  assert.equal(
    (await read<Monitor>(`/monitors/${monitor.id}/control`, { action: "pause" })).status,
    "paused",
  );
  assert.equal(
    (await read<Monitor>(`/monitors/${monitor.id}/control`, { action: "stop" })).status,
    "stopped",
  );
  await server.agent.notify(
    "other-user",
    "Private",
    "Private details",
    undefined,
    "private-notice",
  );
  const privateNotification = (await db.list<AgentNotification>("other-user", "notifications"))[0];
  assert.equal((await request(`/notifications/${privateNotification.id}/read`, {})).status, 404);
  assert.equal(
    (await db.get<AgentNotification>("other-user", "notifications", privateNotification.id))?.read,
    false,
  );
});

test("editing a monitor updates its task and clears the previous page baseline", async () => {
  const monitor = await read<Monitor>(
    "/monitors",
    {
      title: "Old availability",
      url: "sample://availability",
      condition: "change",
      intervalMinutes: 15,
    },
    201,
  );
  await db.put("local-user", "monitor-pages", {
    id: monitor.id,
    hash: "old-hash",
    timelessHash: "old-timeless-hash",
    lines: ["Old line"],
  });
  const task = await server.agent.getTask("local-user", monitor.taskId);
  await db.put("local-user", "tasks", {
    ...task,
    state: { ...task.state, lastHash: "old-hash" },
  });

  const updated = await read<Monitor>(`/monitors/${monitor.id}`, {
    title: "Updated availability",
    url: "sample://availability",
    condition: "contains",
    value: "table",
    intervalMinutes: 30,
  });
  assert.equal(updated.title, "Updated availability");
  assert.equal(updated.condition, "contains");
  assert.equal(updated.value, "table");
  assert.equal(updated.intervalMinutes, 30);
  assert.equal(updated.lastHash, "");
  assert.equal(updated.lastValue, "");
  assert.equal(await db.get("local-user", "monitor-pages", monitor.id), null);

  const savedTask = await server.agent.getTask("local-user", monitor.taskId);
  assert.equal(savedTask.title, "Updated availability");
  assert.equal(savedTask.prompt, "Watch sample://availability for contains: table");
  assert.equal(savedTask.state.lastHash, null);
  await read(`/monitors/${monitor.id}/control`, { action: "stop" });
});

test("live mode rejects sample sources and hides the fixture mutation endpoint", async () => {
  const live = await createApp(db, {
    ...config,
    mode: "live",
    accessKey: "a-private-test-key-with-enough-characters",
  });
  try {
    const response = await live.app.request("/api/agent/sample-page", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ text: "Changed" }),
    });
    assert.equal(response.status, 404);
    const monitor = await live.app.request("/api/agent/monitors", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title: "Forbidden fixture", url: "sample://availability" }),
    });
    assert.equal(monitor.status, 422);
    assert.deepEqual(await db.get("local-user", "sample-pages", "availability"), {
      id: "availability",
      text: "One table at 7 pm",
    });
  } finally {
    await live.agent.stop();
  }
});

test("milestone delegation validates membership and deduplicates only the same request", async () => {
  const goal = await read<Goal>(
    "/goals",
    { title: "Budget", milestones: ["Review spending", "Save"] },
    201,
  );
  const other = await read<Goal>(
    "/goals",
    { title: "Other", milestones: ["Review spending"] },
    201,
  );
  const privateGoal = await server.agent.createGoal("other-user", {
    title: "Private",
    milestones: ["Review spending"],
  });
  const input = {
    prompt: "Review spending",
    goalId: goal.id,
    milestoneId: goal.milestones[0].id,
    requestId: "budget-request",
  };
  for (const [bad, status] of [
    [{ ...input, goalId: undefined }, 422],
    [{ ...input, goalId: privateGoal.id, milestoneId: privateGoal.milestones[0].id }, 404],
    [{ ...input, milestoneId: other.milestones[0].id }, 404],
    [{ ...input, milestoneId: "missing" }, 404],
  ] as const)
    assert.equal((await request("/tasks", bad)).status, status);
  const [first, replay] = await Promise.all([
    read<AgentTask>("/tasks", input, 201),
    read<AgentTask>("/tasks", input, 201),
  ]);
  assert.equal(first.id, replay.id);
  assert.equal(first.milestoneId, input.milestoneId);
  const later = await read<AgentTask>("/tasks", { ...input, requestId: "budget-later" }, 201);
  assert.notEqual(first.id, later.id);
  await read(`/goals/${goal.id}`, { status: "paused" });
  assert.equal((await read<{ task: AgentTask }>(`/tasks/${first.id}`)).task.status, "paused");
  const paused = await read<AgentTask>("/tasks", { ...input, requestId: "budget-paused" }, 201);
  assert.equal(paused.status, "paused");
  // A replay still recovers the original task after the milestone has been removed.
  await read(`/goals/${goal.id}`, { milestones: [] });
  assert.equal((await read<AgentTask>("/tasks", input, 201)).id, first.id);
  assert.equal((await request("/tasks", { ...input, requestId: "budget-deleted" })).status, 404);
  assert.equal(
    (await read<{ task: AgentTask }>(`/tasks/${first.id}`)).task.milestoneId,
    input.milestoneId,
  );
});

test("manual milestone completion preserves current titles, ordering and concurrent progress", async () => {
  const goal = await read<Goal>(
    "/goals",
    { title: "Travel", milestones: ["Dates", "Tickets"] },
    201,
  );
  const [dates, tickets] = goal.milestones;
  const renamed = { ...dates, title: "Confirm dates" };
  await read(`/goals/${goal.id}`, {
    milestones: [tickets, renamed, { id: "new", title: "Pack", done: true }],
  });
  await Promise.all([
    read(`/goals/${goal.id}/milestones/${dates.id}`, { done: true }),
    read(`/goals/${goal.id}/milestones/${tickets.id}`, { done: true }),
    read(`/goals/${goal.id}`, { status: "paused" }),
  ]);
  const saved = (await read<AgentWorkspace>("")).goals.find((item) => item.id === goal.id);
  assert.deepEqual(milestoneState(saved?.milestones), [
    { ...tickets, done: true, hasCompletedAt: true },
    { ...renamed, done: true, hasCompletedAt: true },
    { id: "new", title: "Pack", done: true, hasCompletedAt: true },
  ]);
  assert.equal(saved?.status, "paused");
  await read(`/goals/${goal.id}/milestones/${dates.id}`, { done: false });
  assert.equal(
    (await request(`/goals/${goal.id}/milestones/${dates.id}`, { done: "yes" })).status,
    422,
  );
  await read(`/goals/${goal.id}`, { milestones: [tickets] });
  assert.equal(
    (await request(`/goals/${goal.id}/milestones/${dates.id}`, { done: true })).status,
    404,
  );
  const hidden = await server.agent.createGoal("other-user", {
    title: "Private",
    milestones: ["Private step"],
  });
  assert.equal(
    (await request(`/goals/${hidden.id}/milestones/${hidden.milestones[0].id}`, { done: true }))
      .status,
    404,
  );
});

test("a change watch alert lists the new and updated lines of the page", async () => {
  await read("/sample-page", {
    text: "AI jobs in Munich\nSiemens · Werkstudent AI · 2 openings\nBCG · Intern",
  });
  const monitor = await read<Monitor>(
    "/monitors",
    {
      title: "Munich AI jobs",
      url: "sample://availability",
      condition: "change",
      intervalMinutes: 1,
    },
    201,
  );
  await server.agent.worker.tick();
  await read("/sample-page", {
    text: "AI jobs in Munich\nSAP · Working Student AI Engineer\nSiemens · Werkstudent AI · 3 openings\nBCG · Intern",
  });
  await read(`/monitors/${monitor.id}/control`, { action: "check" });
  await server.agent.worker.tick();
  const [alert] = (await read<AgentNotification[]>("/notifications")).filter(
    (item) => item.taskId === monitor.taskId,
  );
  assert.equal(
    alert?.body,
    "Changed at sample://availability\nNew:\n• SAP · Working Student AI Engineer\nUpdated:\n• Siemens · Werkstudent AI · 3 openings",
  );
  const { task } = await read<{ task: AgentTask }>(`/tasks/${monitor.taskId}`);
  assert.equal(
    task.result,
    "Change found: 2 lines changed (1 new, 1 updated). A notification is ready.",
  );
  await read(`/monitors/${monitor.id}/control`, { action: "stop" });
});

test("a change watch stays quiet when only relative times change", async () => {
  await read("/sample-page", { text: "Jobs\nSiemens · Werkstudent AI · 3 minutes ago" });
  const monitor = await read<Monitor>(
    "/monitors",
    { title: "Quiet jobs", url: "sample://availability", condition: "change", intervalMinutes: 1 },
    201,
  );
  const alerts = async () =>
    (await read<AgentNotification[]>("/notifications")).filter(
      (item) => item.taskId === monitor.taskId,
    );
  await server.agent.worker.tick();
  for (const text of [
    "Jobs\nSiemens · Werkstudent AI · 58 minutes ago",
    "Jobs\nSiemens · Werkstudent AI · 1 hour ago",
  ]) {
    await read("/sample-page", { text });
    await read(`/monitors/${monitor.id}/control`, { action: "check" });
    await server.agent.worker.tick();
  }
  assert.equal((await alerts()).length, 0, "ticking timestamps are not news");
  await read("/sample-page", {
    text: "Jobs\nSAP · Working Student AI\nSiemens · Werkstudent AI · 2 hours ago",
  });
  await read(`/monitors/${monitor.id}/control`, { action: "check" });
  await server.agent.worker.tick();
  const [alert] = await alerts();
  assert.match(alert?.body ?? "", /New:\n• SAP · Working Student AI/);
  await read(`/monitors/${monitor.id}/control`, { action: "stop" });
});

test("a change watch alerts when only a price changes", async () => {
  await read("/sample-page", { text: "Headphones\nPrice: $399.99\nOnly 3 left" });
  const monitor = await read<Monitor>(
    "/monitors",
    { title: "Headphones", url: "sample://availability", condition: "change", intervalMinutes: 1 },
    201,
  );
  await server.agent.worker.tick();
  await read("/sample-page", { text: "Headphones\nPrice: $279.99\nOnly 3 left" });
  await read(`/monitors/${monitor.id}/control`, { action: "check" });
  await server.agent.worker.tick();
  const alerts = (await read<AgentNotification[]>("/notifications")).filter(
    (item) => item.taskId === monitor.taskId,
  );
  assert.equal(alerts.length, 1, "a price change is news");
  assert.equal(alerts[0]?.body, "Changed at sample://availability\nUpdated:\n• Price: $279.99");
  await read(`/monitors/${monitor.id}/control`, { action: "stop" });
});

test("a change watch alerts when a numbered listing is removed", async () => {
  await read("/sample-page", { text: "Rentals\nListing 101 · 2 bed\nListing 102 · 2 bed" });
  const monitor = await read<Monitor>(
    "/monitors",
    { title: "Rentals", url: "sample://availability", condition: "change", intervalMinutes: 1 },
    201,
  );
  await server.agent.worker.tick();
  await read("/sample-page", { text: "Rentals\nListing 102 · 2 bed" });
  await read(`/monitors/${monitor.id}/control`, { action: "check" });
  await server.agent.worker.tick();
  const alerts = (await read<AgentNotification[]>("/notifications")).filter(
    (item) => item.taskId === monitor.taskId,
  );
  assert.equal(alerts.length, 1, "a removed listing is news");
  assert.equal(
    alerts[0]?.body,
    "Changed at sample://availability\nRemoved:\n• Listing 101 · 2 bed",
  );
  await read(`/monitors/${monitor.id}/control`, { action: "stop" });
});

test("a change watch alerts on a change past the saved lines", async () => {
  const long = "x".repeat(300);
  const many = Array.from({ length: 2000 }, (_, i) => `Row ${i}`).join("\n");
  for (const [before, after] of [
    [`Terms\n${long} version 1`, `Terms\n${long} version 2`],
    [`${many}\nLast row: open`, `${many}\nLast row: closed`],
  ]) {
    await read("/sample-page", { text: before });
    const monitor = await read<Monitor>(
      "/monitors",
      { title: "Long page", url: "sample://availability", condition: "change", intervalMinutes: 1 },
      201,
    );
    await server.agent.worker.tick();
    await read("/sample-page", { text: after });
    await read(`/monitors/${monitor.id}/control`, { action: "check" });
    await server.agent.worker.tick();
    const alerts = (await read<AgentNotification[]>("/notifications")).filter(
      (item) => item.taskId === monitor.taskId,
    );
    assert.equal(alerts.length, 1, "a change past the saved lines is still news");
    assert.match(alerts[0]?.body ?? "", /^Condition met at sample:\/\/availability: /);
    await read(`/monitors/${monitor.id}/control`, { action: "stop" });
  }
});
