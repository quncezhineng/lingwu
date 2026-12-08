import assert from "node:assert/strict";
import test from "node:test";
import type {
  AgentArtifact,
  AgentTask,
  AgentWorkspace,
  Monitor,
} from "../../../packages/domain/src/agent.ts";
import type { Artifact } from "../../../packages/domain/src/index.ts";
import {
  monitorHasDeletedOwner,
  monitorOwnerId,
  pruneDeletedOwners,
  selectBotResources,
  taskHasDeletedOwner,
} from "../src/bot-resources.ts";

const createdAt = "2026-11-02T10:00:00.000Z";
function task(
  id: string,
  threadId?: string,
  artifactIds: string[] = [],
  input: Record<string, unknown> = {},
): AgentTask {
  return {
    id,
    threadId,
    artifactIds,
    title: id,
    prompt: "",
    kind: "agent",
    status: "succeeded",
    plan: [],
    evidence: [],
    input,
    state: {},
    createdAt,
    updatedAt: createdAt,
    attempts: 1,
  };
}
function artifact(
  id: string,
  taskId: string,
  scope: Pick<AgentArtifact, "threadId" | "channelId"> = {},
): AgentArtifact {
  return { id, taskId, title: id, summary: "", kind: "report", data: {}, createdAt, ...scope };
}
function monitor(id: string, taskId: string, status: Monitor["status"] = "active"): Monitor {
  return {
    id,
    taskId,
    title: id,
    url: "https://example.com",
    condition: "change",
    value: "",
    intervalMinutes: 15,
    status,
    nextCheckAt: createdAt,
    checks: 0,
  };
}
function file(id: string): Artifact {
  return {
    id,
    name: id,
    mimeType: "text/plain",
    size: 1,
    pageCount: 0,
    url: `/api/files/${id}`,
    createdAt,
    source: "agent",
  };
}

test("Bot resource pages exclude other Bots and share the same counts as management", () => {
  const data = {
    tasks: [
      task("own", "own-thread", ["own-file"]),
      task("other", "other-thread", ["other-file"]),
      task("legacy"),
    ],
    artifacts: [
      artifact("own-report", "own"),
      artifact("other-report", "other"),
      artifact("orphan-report", "missing"),
    ],
    monitors: [
      monitor("own-watch", "own"),
      monitor("paused-watch", "own", "paused"),
      monitor("stopped-watch", "own", "stopped"),
      monitor("other-watch", "other"),
    ],
  };
  const resources = selectBotResources({ threadId: "own-thread", system: false }, data, [
    file("own-file"),
    file("other-file"),
    file("unlinked-file"),
  ]);
  assert.deepEqual(
    resources.tasks.map((item) => item.id),
    ["own"],
  );
  assert.deepEqual(
    resources.artifacts.map((item) => item.id),
    ["own-report"],
  );
  assert.deepEqual(
    resources.files.map((item) => item.id),
    ["own-file"],
  );
  assert.deepEqual(
    resources.monitors.map((item) => item.id),
    ["own-watch", "paused-watch"],
  );
});

test("the system Bot keeps legacy resources without claiming another Bot's tasks", () => {
  const resources = selectBotResources(
    { threadId: "main-thread", system: true },
    {
      tasks: [
        task("main", "main-thread"),
        task("legacy", undefined, ["legacy-file"]),
        task("custom", "custom-thread"),
      ],
      artifacts: [artifact("legacy-report", "legacy"), artifact("custom-report", "custom")],
      monitors: [monitor("legacy-watch", "legacy"), monitor("custom-watch", "custom")],
    },
    [file("legacy-file")],
  );
  assert.deepEqual(
    resources.tasks.map((item) => item.id),
    ["main", "legacy"],
  );
  assert.deepEqual(
    resources.artifacts.map((item) => item.id),
    ["legacy-report"],
  );
  assert.deepEqual(
    resources.files.map((item) => item.id),
    ["legacy-file"],
  );
  assert.deepEqual(
    resources.monitors.map((item) => item.id),
    ["legacy-watch"],
  );
});

test("long-form thread artifacts stay visible on the owning Agent's resource page", () => {
  // 对话里折叠的长文报告：taskId 是合成 id（thread:<threadId>），任务表里查不到，
  // 但产物自带 threadId。全局资料页按 threadId 归到「小悟」；详情页也必须能看到，
  // 否则同一份报告会在全局页出现、却在智能体「资料」页消失。
  const data = {
    tasks: [task("main", "main-thread")],
    artifacts: [
      artifact("main-longform", "thread:main-thread", { threadId: "main-thread" }),
      artifact("custom-longform", "thread:custom-thread", { threadId: "custom-thread" }),
      artifact("channel-longform", "channel:channel-1", { channelId: "channel-1" }),
    ],
    monitors: [],
  };
  const system = selectBotResources(
    { id: "system-agent", threadId: "main-thread", system: true },
    data,
  );
  assert.deepEqual(
    system.artifacts.map((item) => item.id),
    ["main-longform"],
  );
});

test("a channel's long-form artifact never falls onto an Agent's resource page", () => {
  // 频道产物归属频道；即使它没有对应任务（合成 taskId），也不能划到某个成员智能体名下。
  const data = {
    tasks: [task("member", "member-thread")],
    artifacts: [artifact("member-longform", "channel:channel-1", { channelId: "channel-1" })],
    monitors: [],
  };
  const member = selectBotResources(
    { id: "member-1", threadId: "member-thread", system: false },
    data,
  );
  assert.deepEqual(member.artifacts, []);
});

test("resource pages can render before the workspace data arrives", () => {
  assert.deepEqual(selectBotResources({ threadId: "pending", system: false }), {
    tasks: [],
    artifacts: [],
    monitors: [],
    files: [],
  });
});

test("a reminder handed to an Agent shows on that Agent's board, not the system Bot", () => {
  const data = {
    tasks: [task("system"), task("handed", undefined, [], { agentId: "watcher-1" })],
    artifacts: [],
    monitors: [monitor("handed-watch", "handed"), monitor("system-watch", "system")],
  };
  const watcher = selectBotResources(
    { id: "watcher-1", threadId: "thread-watcher", system: false },
    data,
  );
  assert.deepEqual(
    watcher.tasks.map((item) => item.id),
    ["handed"],
  );
  assert.deepEqual(
    watcher.monitors.map((item) => item.id),
    ["handed-watch"],
  );
  // 归属明确的提醒不再回落到系统默认智能体，避免同一条提醒在两处重复出现。
  const system = selectBotResources(
    { id: "system-agent", threadId: "main-thread", system: true },
    data,
  );
  assert.deepEqual(
    system.tasks.map((item) => item.id),
    ["system"],
  );
  assert.deepEqual(
    system.monitors.map((item) => item.id),
    ["system-watch"],
  );
});

test("monitorOwnerId resolves an automation's owning Agent, defaulting to the system Agent", () => {
  const agents = [
    { id: "system-agent", system: true },
    { id: "watcher-1", system: false },
  ];
  // 显式归属且 Agent 仍在 → 用该 Agent。
  assert.equal(monitorOwnerId({ ...monitor("m", "t"), agentId: "watcher-1" }, agents), "watcher-1");
  // 历史遗留的未指定归属数据 → 跟随系统默认智能体。
  assert.equal(monitorOwnerId(monitor("m", "t"), agents), "system-agent");
  // 指向已被删除的 Agent → 忽略脏数据，回落到系统默认智能体。
  assert.equal(monitorOwnerId({ ...monitor("m", "t"), agentId: "gone" }, agents), "system-agent");
  // 没有系统智能体时返回空串，由调用方按「账户级」兜底。
  assert.equal(monitorOwnerId(monitor("m", "t"), []), "");
});

test("taskHasDeletedOwner keeps tasks whose Agent / channel still exists", () => {
  const agents = [
    { id: "agent-1", threadId: "thread-1" },
    { id: "agent-2", threadId: "thread-2" },
  ];
  const channels = [{ id: "channel-1" }];
  // 频道投研任务：频道还在 → 可见；频道已删除 → 隐藏。
  assert.equal(
    taskHasDeletedOwner(task("t", undefined, [], { channelId: "channel-1" }), agents, channels),
    false,
  );
  assert.equal(
    taskHasDeletedOwner(task("t", undefined, [], { channelId: "gone" }), agents, channels),
    true,
  );
  // 线程能回溯到现存 Agent（threadId 或 agent id 两种历史写法都算命中）。
  assert.equal(taskHasDeletedOwner(task("t", "thread-1"), agents, channels), false);
  assert.equal(taskHasDeletedOwner(task("t", "agent-2"), agents, channels), false);
  // 频道线程 `${channelId}:...` 能回溯到现存频道。
  assert.equal(taskHasDeletedOwner(task("t", "channel-1:abc"), agents, channels), false);
  // 线程回溯不到任何现存 Agent / 频道 → 发起它的对象已被删除。
  assert.equal(taskHasDeletedOwner(task("t", "deleted-thread"), agents, channels), true);
  // 无线程时看显式归属：Agent 还在 → 可见；已删除 → 隐藏。
  assert.equal(
    taskHasDeletedOwner(task("t", undefined, [], { agentId: "agent-1" }), agents, channels),
    false,
  );
  assert.equal(
    taskHasDeletedOwner(task("t", undefined, [], { agentId: "gone" }), agents, channels),
    true,
  );
  // 完全不带归属信息的账户级任务保持可见。
  assert.equal(taskHasDeletedOwner(task("t"), agents, channels), false);
});

test("monitorHasDeletedOwner only hides automations pinned to a missing Agent", () => {
  const agents = [{ id: "agent-1" }];
  // 指向现存 Agent → 可见。
  assert.equal(monitorHasDeletedOwner({ ...monitor("m", "t"), agentId: "agent-1" }, agents), false);
  // 指向已删除的 Agent → 隐藏，不再回落系统智能体。
  assert.equal(monitorHasDeletedOwner({ ...monitor("m", "t"), agentId: "gone" }, agents), true);
  // 未声明归属的历史数据仍跟随系统智能体，保持可见。
  assert.equal(monitorHasDeletedOwner(monitor("m", "t"), agents), false);
});

test("pruneDeletedOwners drops tasks and automations owned by deleted objects", () => {
  const agents = [{ id: "agent-1", threadId: "thread-1" }];
  const channels: { id: string }[] = [];
  const data: AgentWorkspace = {
    tasks: [
      task("kept-account", undefined, [], {}),
      task("kept-agent", "thread-1"),
      task("dropped-channel", undefined, [], { channelId: "gone" }),
      task("dropped-thread", "deleted-thread"),
    ],
    goals: [],
    monitors: [
      monitor("kept-system", "kept-account"),
      { ...monitor("dropped-agent", "t"), agentId: "gone" },
    ],
    ideas: [],
    memories: [],
    artifacts: [],
    notifications: [],
    identity: {} as AgentWorkspace["identity"],
    worker: { running: false },
  };
  const pruned = pruneDeletedOwners(data, agents, channels);
  assert.deepEqual(
    pruned.tasks.map((item) => item.id),
    ["kept-account", "kept-agent"],
  );
  assert.deepEqual(
    pruned.monitors.map((item) => item.id),
    ["kept-system"],
  );
});
