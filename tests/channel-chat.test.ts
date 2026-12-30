import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, type TestContext, test } from "node:test";
import { URL } from "node:url";
import { appendMemberDelta } from "../apps/mobile/src/channel-live-text.ts";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import {
  channelLeader,
  channelMemberTools,
  circledMembers,
  parseLeaderChange,
  parseMentionIntent,
  parseRelevance,
} from "../apps/server/src/engine/channel-chat.ts";
import { PINNED_BODY_HEADING } from "../apps/server/src/engine/prompt-builder.ts";
import { resetSkillPolicyCache } from "../apps/server/src/engine/skill-policy.ts";
import type { Channel, ChannelMessage } from "../packages/domain/src/channel.ts";
import { appointedLeaderId, channelHistoryPage } from "../packages/domain/src/channel.ts";
import type { PinnedPreviewResponse } from "../packages/domain/src/skills.ts";

/** 频道对话结束后的「沉淀记忆」整理请求，用它给 fixture 一个只回 JSON 的开关。 */
const MEMORY_TURN_MARK = "你在维护一个多人协作频道";
/** fixture 假装整理出的这条记忆，供断言「自动沉淀真的落进了频道」。 */
const AUTO_MEMORY_TEXT = "继续跟踪 AI 芯片需求，风险偏好保持中等";

/** 递归收集请求体里所有文本（Responses API 的 input 是嵌套 content 数组）。 */
function collectRequestText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(collectRequestText).join("\n");
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.text === "string") return record.text;
    return Object.values(record).map(collectRequestText).join("\n");
  }
  return "";
}

/** 频道成员共用的 agent-space 固定数据：系统 Agent + 指定数量的业务成员。 */
function agentSpace(memberCount = 3) {
  const agent = (id: string, name: string, system: boolean) => ({
    id,
    threadId: `${id}-thread`,
    template: system ? "general" : "custom",
    name,
    role: name,
    persona: "给出可核验的分析。",
    avatar: "orb",
    system,
    threadExists: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    skills: [],
    customSkills: [],
  });
  return {
    version: 1,
    currentAgentId: "system-agent",
    agents: [
      agent("system-agent", "系统", true),
      ...["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"]
        .slice(0, memberCount)
        .map((name, index) => agent(`agent-${String.fromCharCode(97 + index)}`, name, false)),
    ],
    preferences: { name: "", risk: "", markets: [], areas: [], goal: "", horizon: "" },
    onboardingDone: true,
    onboardingStep: 4,
  };
}

/** 最小 OpenAI Responses 协议 fixture：每个请求回一段逐字文本，验证流式链路。 */
async function textModelFixture(t: TestContext) {
  const prompts: string[] & { maxWorkOverlap: number } = Object.assign([], { maxWorkOverlap: 0 });
  let parallelWorkInFlight = 0;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    // 记录发给模型的指令 / 消息，验证成员人设与「接话」注入。
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(body) as Record<string, unknown>;
      // 沉淀记忆是每轮对话结束后的额外整理请求，不参与 prompts 的下标断言。
      if (!body.includes(MEMORY_TURN_MARK)) prompts.push(collectRequestText(parsed));
    } catch {
      // ignore non-JSON bodies
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (type: string, value: object) =>
      response.write(`data: ${JSON.stringify({ type, ...value })}\n\n`);
    const base = { id: "response-fixture", created_at: 1000, model: "fixture" };
    // T07 兜底验收用的假模型：请求带标记、且这一轮给了工具（即成员的发言请求）时，
    // 只回一次工具调用、不产出任何文本，逼出 channel-fallback 兜底补答。
    // 兜底补答走 completeText（不带工具），不会再次命中这个分支。
    const toolOnly =
      body.includes("FORCE_TOOLONLY") && Array.isArray(parsed.tools) && parsed.tools.length > 0;
    const memoryTurn = body.includes(MEMORY_TURN_MARK);
    const leaderChange = body.includes("LEADER_ONLY");
    const mentionTurn = body.includes("MENTION_TURN");
    const relevance = body.includes("RELEVANCE_ONLY");
    const isJia = body.includes("You are 甲");
    const replyText = memoryTurn
      ? JSON.stringify([{ text: AUTO_MEMORY_TEXT, category: "关注领域" }])
      : leaderChange
        ? body.includes("FORCE_LEAD")
          ? "LEAD"
          : "NO"
        : mentionTurn
          ? body.includes("FORCE_MENTION_ASSIGN")
            ? "ASSIGN"
            : "ANSWER"
          : relevance
            ? body.includes("FORCE_NONE")
              ? "NO"
              : body.includes("FORCE_ASSIGN")
                ? isJia
                  ? "ASSIGN"
                  : "NO"
                : body.includes("FORCE_BOTH")
                  ? "ANSWER"
                  : body.includes("FORCE_SPECIALIST")
                    ? isJia
                      ? "NO"
                      : "ANSWER"
                    : isJia
                      ? "ANSWER"
                      : "NO"
            : body.includes("SUMMARIZE_ONLY")
              ? "两边都看完了。"
              : body.includes("WORK_PART")
                ? "@甲 这一份做完了。"
                : body.includes("ASSIGN_ONLY")
                  ? body.includes("FORCE_ALL")
                    ? ["乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"]
                        .map((name) => `@${name} 分头分析。`)
                        .join("\n")
                    : body.includes("FORCE_PARALLEL")
                      ? "@乙 看港股。\n@丙 看美股。"
                      : "@乙 看港股。"
                  : "先看需求，再给结论。";
    if (toolOnly) {
      // 只调工具、不出字：output 里只有一个 function_call，没有任何 output_text。
      const call = {
        id: "call-fixture",
        type: "function_call",
        call_id: "call-fixture",
        name: "list_files",
        arguments: "{}",
        status: "completed",
      };
      emit("response.created", { response: { ...base, status: "in_progress" } });
      emit("response.completed", {
        response: {
          ...base,
          status: "completed",
          output: [call],
          usage: {
            input_tokens: 10,
            output_tokens: 8,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          },
        },
      });
      response.end("data: [DONE]\n\n");
      return;
    }
    if (body.includes("WORK_PART") && body.includes("FORCE_PARALLEL")) {
      parallelWorkInFlight += 1;
      prompts.maxWorkOverlap = Math.max(prompts.maxWorkOverlap, parallelWorkInFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    emit("response.created", { response: { ...base, status: "in_progress" } });
    emit("response.output_item.added", {
      output_index: 0,
      item: {
        id: "msg-fixture",
        type: "message",
        role: "assistant",
        status: "in_progress",
        content: [],
      },
    });
    for (const delta of replyText === "先看需求，再给结论。"
      ? ["先看需求，", "再给结论。"]
      : [replyText]) {
      emit("response.output_text.delta", {
        item_id: "msg-fixture",
        output_index: 0,
        delta,
      });
    }
    emit("response.output_item.done", {
      output_index: 0,
      item: {
        id: "msg-fixture",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: replyText }],
      },
    });
    emit("response.completed", {
      response: {
        ...base,
        status: "completed",
        output: [
          {
            id: "msg-fixture",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: replyText }],
          },
        ],
        usage: {
          input_tokens: 10,
          output_tokens: 8,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    });
    if (body.includes("WORK_PART") && body.includes("FORCE_PARALLEL")) parallelWorkInFlight -= 1;
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const previous = {
    base: process.env.OPENAI_BASE_URL,
    key: process.env.OPENAI_API_KEY,
    chat: process.env.OPENAI_CHAT_COMPLETIONS,
  };
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
  process.env.OPENAI_API_KEY = "local-test-fixture";
  delete process.env.OPENAI_CHAT_COMPLETIONS;
  t.after(async () => {
    if (previous.base === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = previous.base;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous.key;
    if (previous.chat === undefined) delete process.env.OPENAI_CHAT_COMPLETIONS;
    else process.env.OPENAI_CHAT_COMPLETIONS = previous.chat;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return prompts;
}

/**
 * 假 Hindsight 服务：记录每个请求，让测试验证频道记忆真的走了 retain / recall。
 * recall 返回 `hits()`（默认空数组 = 「Hindsight 里没有记忆」，走关键词兜底）。
 */
async function startHindsight() {
  const requests: { method: string; path: string; body: Record<string, unknown> }[] = [];
  let hits: unknown[] = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    requests.push({ method: request.method ?? "", path: request.url ?? "", body });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify(request.url?.includes("/recall") ? { memories: hits } : { ok: true }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    /** 设定 recall 返回的语义命中（模拟 Hindsight 里已有的记忆）。 */
    setHits(value: unknown[]) {
      hits = value;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type App = Awaited<ReturnType<typeof createApp>>;

let directory: string;
let db: Store;
let server: App;
let token: string;
let hindsight: Awaited<ReturnType<typeof startHindsight>>;

function config(dataDir: string, hindsightBaseUrl?: string): Config {
  return {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir,
    agentBackend: "model",
    model: "openai/fixture",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: [],
    // 打开常驻技能灰度：默认策略只命中「红利分析师 / 系统 Agent」，本文件既有的
    // 甲乙丙成员与频道都不命中，因此不会改变其它用例的提示词，只让 T18/T19 验收可用。
    pinnedSkills: true,
    ...(hindsightBaseUrl ? { hindsightBaseUrl } : {}),
  };
}
function headers() {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}
/** 读一个频道的消息列表（测试里多处使用，供轮询等待落库）。 */
async function listMessages(channelId: string): Promise<ChannelMessage[]> {
  const response = await server.app.request(`/api/channels/${channelId}/messages`, {
    headers: headers(),
  });
  assert.equal(response.status, 200, "读取频道消息要成功");
  return (await response.json()) as ChannelMessage[];
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-channel-chat-"));
  // 频道记忆要真的接入 Hindsight：这里起一个假 Hindsight，让 retain / recall 都发真实请求。
  hindsight = await startHindsight();
  db = await createStore({ dataDir: join(directory, "db") });
  server = await createApp(db, config(directory, hindsight.baseUrl));
  token = (await server.auth.issue("alice")).token;
});
after(async () => {
  await server.agent.stop();
  await db.close();
  await hindsight.close();
  await rm(directory, { recursive: true, force: true });
});

/** 读完整 SSE 响应，返回 (event, data) 序列。 */
async function readSse(response: Response) {
  const text = await response.text();
  const events: { event: string; data: Record<string, unknown> }[] = [];
  for (const frame of text.split("\n\n")) {
    let event = "message";
    const dataLines: string[] = [];
    for (const line of frame.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length)
      events.push({ event, data: JSON.parse(dataLines.join("\n")) as Record<string, unknown> });
  }
  return events;
}

test("channel chat replies with one member, keeps history, and a mention selects who speaks", async (t) => {
  // 两个成员各回一轮文本。
  const prompts = await textModelFixture(t);
  // 先写入 agent-space，否则成员 threadId 无法解析（members 为空）。
  const space = agentSpace();
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify(space),
      })
    ).status,
    200,
  );
  const created = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      name: "双成员",
      agentIds: ["agent-a", "agent-b"],
      description: "测试频道",
      installedSkills: ["earnings-analysis"],
    }),
  });
  assert.equal(created.status, 201);
  const channel = (await created.json()) as Channel;
  assert.equal(channel.leaderId, "agent-a", "没指定时组长是成员列表的第一位");

  // 空历史
  const empty = await server.app.request(`/api/channels/${channel.id}/messages`, {
    headers: headers(),
  });
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), []);

  const streamed = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "分析一下 AI 芯片需求" }),
  });
  assert.equal(streamed.status, 200);
  const events = await readSse(streamed);
  const starts = events.filter((e) => e.event === "member_start");
  assert.deepEqual(
    starts.map((e) => e.data.agentId),
    ["agent-a"],
    "没点名时，只有模型判断有关的成员回复",
  );
  assert.ok(events.some((e) => e.event === "delta"));
  assert.equal(events.at(-1)?.event, "done");
  assert.ok(prompts[0]?.includes("RELEVANCE_ONLY"), "每个成员先做一次是否有关的判断");
  assert.ok(prompts[0]?.includes("You are 甲"));
  assert.ok(prompts[1]?.includes("RELEVANCE_ONLY"));
  assert.ok(prompts[1]?.includes("You are 乙"));
  const answer = prompts[2] ?? "";
  assert.ok(answer.includes("earnings-analysis"), "频道技能只以清单进入提示词");
  assert.equal(answer.includes("# Equity Research"), false);
  assert.ok(answer.includes("use_connection"), "提示词列出账号已连接的连接");
  assert.ok(answer.includes("get_quote"), "频道成员和单聊一样能要行情");
  assert.equal(answer.includes("这条频道现在没有行情工具"), false);
  // T07：频道 reply 的提示词改由统一构建器按设计 §7.2 的段序拼装。各段文本与改造前逐字一致，
  // 但 `mode-format`（群聊规范）现在排在 `channel` 之后、`longform` 排在 `history` 之前，
  // 与旧的手工拼接顺序不同，因此这里按「每段都在 + 段序符合设计」验收，不做整串快照比对。
  assert.ok(answer.includes('You are 甲, acting as "甲" in a multi-agent group chat.'), "人设段");
  assert.ok(answer.includes("Channel note: 测试频道"), "频道段");
  assert.ok(answer.includes("You are replying inside a group discussion."), "群聊规范段");
  assert.ok(answer.includes("Long-form rule:"), "长文规则段");
  // 首轮这条频道还没有历史，`history` 段为空会被构建器丢弃，所以这里只断言确实存在的段；
  // 历史段的出现与段序留到有历史的轮次再验证。
  const replyOrder = [
    'You are 甲, acting as "甲" in a multi-agent group chat.',
    "Channel note: 测试频道",
    "You are replying inside a group discussion.",
    "Installed skills for this channel.",
    "Long-form rule:",
    "Your long-term memory for this turn",
  ].map((marker) => answer.indexOf(marker));
  assert.ok(
    replyOrder.every((index) => index >= 0),
    "reply 提示词要包含人设 / 频道 / 规范 / 技能清单 / 长文规则 / 记忆六段",
  );
  assert.deepEqual(
    [...replyOrder].sort((left, right) => left - right),
    replyOrder,
    "段序符合设计 §7.2",
  );
  assert.equal(
    events.some((e) => e.data && JSON.stringify(e.data).includes("RELEVANCE_ONLY")),
    false,
    "是否有关的判断不推给界面",
  );

  const historyRes = await server.app.request(`/api/channels/${channel.id}/messages`, {
    headers: headers(),
  });
  const history = (await historyRes.json()) as ChannelMessage[];
  assert.equal(history.length, 2);
  assert.equal(history[0].role, "user");
  assert.equal(history[1].agentId, "agent-a");
  const latestPage = (await (
    await server.app.request(`/api/channels/${channel.id}/messages?limit=1`, { headers: headers() })
  ).json()) as { messages: ChannelMessage[]; hasMore: boolean; before: string | null };
  assert.equal(latestPage.messages.length, 1);
  assert.equal(latestPage.messages[0]?.id, history[1]?.id, "打开时只取最新一条，不从最早开始");
  assert.equal(latestPage.hasMore, true);
  const earlierPage = (await (
    await server.app.request(
      `/api/channels/${channel.id}/messages?limit=1&before=${encodeURIComponent(latestPage.before ?? "")}`,
      { headers: headers() },
    )
  ).json()) as { messages: ChannelMessage[]; hasMore: boolean };
  assert.equal(earlierPage.messages[0]?.id, history[0]?.id);
  assert.equal(earlierPage.hasMore, false);

  const named = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@乙 接着说需求" }),
  });
  assert.equal(named.status, 200);
  const namedEvents = await readSse(named);
  assert.deepEqual(
    namedEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    ["agent-b"],
  );
  const afterMention = (await (
    await server.app.request("/api/channels", { headers: headers() })
  ).json()) as Channel[];
  assert.equal(
    afterMention.find((item) => item.id === channel.id)?.leaderId,
    "agent-a",
    "只 @ 一个人问话，组长不变",
  );
  assert.equal(
    namedEvents.some((event) => event.event === "leader"),
    false,
  );
  const pcb = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@乙 分析一下 PCB板块还能延续吗" }),
  });
  assert.equal(pcb.status, 200);
  const pcbEvents = await readSse(pcb);
  assert.deepEqual(
    pcbEvents.filter((event) => event.event === "member_start").map((event) => event.data.agentId),
    ["agent-b"],
  );
  assert.equal(
    pcbEvents.some((event) => event.event === "leader"),
    false,
  );
  assert.ok(prompts.some((prompt) => prompt.includes("LEADER_ONLY") && prompt.includes("PCB")));
  assert.equal(
    pcbEvents.some((event) => JSON.stringify(event.data).includes("LEADER_ONLY")),
    false,
  );
  const afterPcb = (await (
    await server.app.request("/api/channels", { headers: headers() })
  ).json()) as Channel[];
  assert.equal(afterPcb.find((item) => item.id === channel.id)?.leaderId, "agent-a");
  const keyword = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@乙 你来当组长，分析一下" }),
  });
  assert.equal(keyword.status, 200);
  await readSse(keyword);
  const afterKeyword = (await (
    await server.app.request("/api/channels", { headers: headers() })
  ).json()) as Channel[];
  assert.equal(
    afterKeyword.find((item) => item.id === channel.id)?.leaderId,
    "agent-a",
    "句子里写了当组长，模型没确认就不换",
  );
  const promote = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@乙 FORCE_LEAD 继续看" }),
  });
  assert.equal(promote.status, 200);
  const promoteEvents = await readSse(promote);
  assert.equal(
    promoteEvents.some((event) => event.event === "leader" && event.data.leaderId === "agent-b"),
    true,
  );
  const afterPromote = (await (
    await server.app.request("/api/channels", { headers: headers() })
  ).json()) as Channel[];
  assert.equal(
    afterPromote.find((item) => item.id === channel.id)?.leaderId,
    "agent-b",
    "模型确认要换组长时才换",
  );
  const followUp = prompts.at(-1) ?? "";
  assert.ok(followUp.includes("分析一下 AI 芯片需求"), "追问要带上这个频道最近的消息");
  assert.ok(followUp.includes("先看需求，再给结论。"));
  // 有了历史之后，`history` 段才真正出现，并按设计 §7.2 排在 `longform` 与 `memory` 之间。
  const historyIndex = followUp.indexOf("Recent channel messages");
  assert.ok(historyIndex >= 0, "有历史的轮次要带上这个频道最近的消息");
  assert.ok(
    followUp.indexOf("Long-form rule:") < historyIndex,
    "长文规则排在历史之前（§7.2 段序）",
  );
  assert.ok(
    followUp.indexOf("Your long-term memory for this turn") > historyIndex,
    "记忆排在历史之后（§7.2 段序）",
  );

  const remembered = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "记住：茅台按消费股来看" }),
  });
  assert.equal(remembered.status, 200);
  await readSse(remembered);
  const memories = await db.list<{ agentId?: string; text: string }>("alice", "memories");
  assert.ok(
    memories.some((memory) => memory.agentId === channel.id && memory.text.includes("茅台")),
  );
  const forgotten = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "不要记住：这句不该留下" }),
  });
  assert.equal(forgotten.status, 200);
  await readSse(forgotten);
  const afterForget = await db.list<{ text: string }>("alice", "memories");
  assert.equal(
    afterForget.some((memory) => memory.text.includes("这句不该留下")),
    false,
  );

  // 每轮对话结束后会自动把这一轮值得长期复用的内容沉淀进频道记忆（agentId = channel.id）。
  const settled = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      text: "把今天这轮讨论的长期结论记下来：我们继续跟踪 AI 芯片需求，风险偏好保持中等，遇到回撤再评估是否加仓，任何时候都不要追高杀跌；另外把港股互联网龙头也放进观察名单，每周固定复盘一次，仓位变化及时同步。",
    }),
  });
  assert.equal(settled.status, 200);
  await readSse(settled);
  const autoMemories = await db.list<{ agentId?: string; source?: string; text: string }>(
    "alice",
    "memories",
  );
  assert.ok(
    autoMemories.some(
      (memory) =>
        memory.agentId === channel.id &&
        memory.source === "Channel chat" &&
        memory.text.includes("继续跟踪 AI 芯片需求"),
    ),
    "频道对话结束后自动沉淀的记忆要落在频道里",
  );

  // 频道记忆的两条写入路径（手动「记住……」与每轮自动沉淀）都要双写 Hindsight，
  // bank 是 alice:<channel.id>，document_id 用本地幂等 id，保证跨库一一对应。
  const channelBank = `/v1/default/banks/alice:${channel.id}`;
  const retains = hindsight.requests.filter(
    (request) => request.path === `${channelBank}/memories/retain`,
  );
  assert.ok(
    retains.some((request) => request.body.content === "茅台按消费股来看"),
    "手动「记住……」要 retain 到频道的 Hindsight bank",
  );
  assert.ok(
    retains.some((request) => request.body.content === AUTO_MEMORY_TEXT),
    "每轮自动沉淀也要 retain 到频道的 Hindsight bank",
  );

  // 频道召回：语义命中考前、关键词兜底，作用域仍由本地权威存储保证。
  const recallTool = channelMemberTools(
    { db, config: { webSearchEnabled: false }, service: server.agent } as never,
    "alice",
    "agent-a-thread",
    new AbortController().signal,
    channel.id,
  ).find((tool) => tool.name === "recall_memory") as
    | {
        execute: (args: {
          query: string;
          limit: number;
        }) => Promise<{ memories: { text: string }[] }>;
      }
    | undefined;
  assert.ok(recallTool);
  const semanticText = "房东是李先生，每月一号收租";
  await server.agent.saveMemory("alice", {
    agentId: channel.id,
    kind: "fact",
    text: semanticText,
    source: "Channel chat",
    category: "关注领域",
  });
  // Hindsight 只按语义命中返回这条记忆：问句和记忆没有共同关键词。
  hindsight.setHits([{ id: "semantic-hit", text: semanticText }]);
  const semantic = await recallTool.execute({ query: "who collects my payment", limit: 5 });
  assert.ok(
    semantic.memories.some((memory) => memory.text === semanticText),
    "频道召回要用上 Hindsight 的语义命中（关键词召回对这句话命中不了）",
  );
  assert.ok(
    hindsight.requests.some((request) => request.path === `${channelBank}/memories/recall`),
    "频道召回要打到频道的 Hindsight bank",
  );
  hindsight.setHits([]);

  const form = new FormData();
  form.set("file", new File(["营收同比增长百分之十二"], "note.txt", { type: "text/plain" }));
  const uploaded = await server.app.request("/api/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  assert.equal(uploaded.status, 201);
  const file = (await uploaded.json()) as { id: string };
  const attached = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@甲 看这份资料", attachmentIds: [file.id] }),
  });
  assert.equal(attached.status, 200);
  await readSse(attached);
  assert.ok(prompts.at(-1)?.includes("营收同比增长百分之十二"), "附件要带上正文");

  const together = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "你们几个一起分析需求" }),
  });
  assert.equal(together.status, 200);
  const togetherEvents = await readSse(together);
  assert.deepEqual(
    togetherEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    ["agent-a"],
    "「你们几个一起」本身不让所有人发言",
  );
  const both = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "今天看两眼 FORCE_BOTH" }),
  });
  assert.equal(both.status, 200);
  const bothEvents = await readSse(both);
  assert.deepEqual(
    bothEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    ["agent-a", "agent-b"],
    "模型判断两边都有关时，两边都回复",
  );
  const silent = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "你们几个一起 FORCE_NONE" }),
  });
  assert.equal(silent.status, 200);
  const silentEvents = await readSse(silent);
  assert.deepEqual(
    silentEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    [],
    "模型判断都无关时，即使写了你们几个，也没有人发言",
  );
  const namedGroup = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@乙 你们几个一起看" }),
  });
  assert.equal(namedGroup.status, 200);
  const namedGroupEvents = await readSse(namedGroup);
  assert.deepEqual(
    namedGroupEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    ["agent-b"],
    "点名某一个时，即使带着一起说，也只让那一个回复",
  );

  const led = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      name: "乙来圈",
      agentIds: ["agent-a", "agent-b"],
      leaderId: "agent-b",
    }),
  });
  assert.equal(led.status, 201);
  const ledChannel = (await led.json()) as Channel;
  assert.equal(ledChannel.leaderId, "agent-b");
  const ledChat = await server.app.request(`/api/channels/${ledChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "看一下现金" }),
  });
  assert.equal(ledChat.status, 200);
  const ledEvents = await readSse(ledChat);
  assert.deepEqual(
    ledEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    ["agent-a"],
    "模型判断有关的成员回复，组长不会因为身份自动发言",
  );
  const ledJudgments = prompts.filter(
    (prompt) => prompt.includes("看一下现金") && prompt.includes("RELEVANCE_ONLY"),
  );
  assert.equal(ledJudgments.length, 2);
  assert.ok(ledJudgments.some((prompt) => prompt.includes("You are 乙")));
  assert.ok(ledJudgments.some((prompt) => prompt.includes("The lead is 乙")));

  const splitting = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ name: "分工", agentIds: ["agent-a", "agent-b"] }),
  });
  assert.equal(splitting.status, 201);
  const splitChannel = (await splitting.json()) as Channel;
  const beforeSplit = prompts.length;
  const splitChat = await server.app.request(`/api/channels/${splitChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "今天看看盘面 FORCE_ASSIGN" }),
  });
  assert.equal(splitChat.status, 200);
  const splitEvents = await readSse(splitChat);
  assert.deepEqual(
    splitEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    ["agent-a", "agent-b", "agent-a"],
    "模型让组长安排时，即使句子里没有安排、分工，也先安排再做再总结",
  );
  const splitDone = splitEvents.filter((e) => e.event === "member_done");
  assert.ok(String(splitDone[0]?.data.text).includes("@乙"));
  assert.ok(String(splitDone[1]?.data.text).includes("@甲"), "成员做完要 @ 回组长");
  assert.ok(String(splitDone[2]?.data.text).includes("两边都看完了"));
  const splitPrompts = prompts.slice(beforeSplit);
  assert.ok(splitPrompts.some((prompt) => prompt.includes("RELEVANCE_ONLY")));
  const assignPrompt = splitPrompts.find((prompt) => prompt.includes("ASSIGN_ONLY")) ?? "";
  assert.ok(assignPrompt.includes("no tools"));
  assert.ok(splitPrompts.some((prompt) => prompt.includes("WORK_PART")));
  assert.ok(splitPrompts.at(-1)?.includes("SUMMARIZE_ONLY"));
  const namedAssign = await server.app.request(`/api/channels/${splitChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@乙 组长分配下任务" }),
  });
  assert.equal(namedAssign.status, 200);
  const namedAssignEvents = await readSse(namedAssign);
  assert.deepEqual(
    namedAssignEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    ["agent-b"],
    "点名后模型判断自己回答时，不走四拍",
  );
  const beforeMentionAssign = prompts.length;
  const mentionAssign = await server.app.request(`/api/channels/${splitChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@甲 FORCE_MENTION_ASSIGN 全面看一下" }),
  });
  assert.equal(mentionAssign.status, 200);
  const mentionAssignEvents = await readSse(mentionAssign);
  assert.deepEqual(
    mentionAssignEvents
      .filter((event) => event.event === "member_start")
      .map((event) => event.data.agentId),
    ["agent-a", "agent-b", "agent-a"],
    "圈了甲且模型返回 ASSIGN 时走四拍",
  );
  assert.equal(
    mentionAssignEvents.some((event) => event.event === "leader"),
    false,
  );
  const mentionAssignPrompts = prompts.slice(beforeMentionAssign);
  assert.ok(mentionAssignPrompts.some((prompt) => prompt.includes("MENTION_TURN")));
  const mentionAssignOnly =
    mentionAssignPrompts.find((prompt) => prompt.includes("ASSIGN_ONLY")) ?? "";
  assert.ok(mentionAssignOnly.includes("no tools"));
  const afterMentionAssign = (await (
    await server.app.request("/api/channels", { headers: headers() })
  ).json()) as Channel[];
  assert.equal(afterMentionAssign.find((item) => item.id === splitChannel.id)?.leaderId, "agent-a");
  const beforeMentionAnswer = prompts.length;
  const mentionAnswer = await server.app.request(`/api/channels/${splitChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@乙 只分析黄金" }),
  });
  assert.equal(mentionAnswer.status, 200);
  const mentionAnswerEvents = await readSse(mentionAnswer);
  assert.deepEqual(
    mentionAnswerEvents
      .filter((event) => event.event === "member_start")
      .map((event) => event.data.agentId),
    ["agent-b"],
    "圈了乙且模型返回 ANSWER 时只有乙说话",
  );
  assert.equal(
    mentionAnswerEvents.some((event) => event.event === "leader"),
    false,
  );
  const mentionAnswerPrompts = prompts.slice(beforeMentionAnswer);
  assert.ok(mentionAnswerPrompts.some((prompt) => prompt.includes("MENTION_TURN")));
  assert.equal(
    mentionAnswerPrompts.some((prompt) => prompt.includes("ASSIGN_ONLY")),
    false,
  );
  const afterMentionAnswer = (await (
    await server.app.request("/api/channels", { headers: headers() })
  ).json()) as Channel[];
  assert.equal(
    afterMentionAnswer.find((item) => item.id === splitChannel.id)?.leaderId,
    "agent-a",
    "只让被圈的人分析时，组长不变",
  );

  const arranged = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ name: "安排", agentIds: ["agent-a", "agent-b"] }),
  });
  assert.equal(arranged.status, 201);
  const arrangedChannel = (await arranged.json()) as Channel;
  const beforeArrange = prompts.length;
  const arrangeChat = await server.app.request(`/api/channels/${arrangedChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      text: "腾讯出财报了，组长安排下做个详细分析。 FORCE_SPECIALIST",
    }),
  });
  assert.equal(arrangeChat.status, 200);
  const arrangeEvents = await readSse(arrangeChat);
  assert.deepEqual(
    arrangeEvents.filter((e) => e.event === "member_start").map((e) => e.data.agentId),
    ["agent-b"],
    "句子里有安排，模型说只有组员有关时，不走四拍",
  );
  const arrangePrompts = prompts.slice(beforeArrange);
  assert.equal(
    arrangePrompts.some((prompt) => prompt.includes("ASSIGN_ONLY")),
    false,
  );

  const parallel = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      name: "并行",
      agentIds: ["agent-a", "agent-b", "agent-c"],
    }),
  });
  assert.equal(parallel.status, 201);
  const parallelChannel = (await parallel.json()) as Channel;
  const beforeParallel = prompts.length;
  const parallelChat = await server.app.request(`/api/channels/${parallelChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "今天看两个市场 FORCE_ASSIGN FORCE_PARALLEL" }),
  });
  assert.equal(parallelChat.status, 200);
  const parallelEvents = await readSse(parallelChat);
  assert.deepEqual(
    parallelEvents
      .filter((event) => event.event === "member_start")
      .map((event) => event.data.agentId),
    ["agent-a", "agent-b", "agent-c", "agent-a"],
    "分工后两个组员按频道顺序逐一发言，汇总仍在最后",
  );
  assert.equal(prompts.maxWorkOverlap, 1, "同一频道不并行唤醒两个组员");
  const parallelPrompts = prompts.slice(beforeParallel);
  const workPrompts = parallelPrompts.filter((prompt) => prompt.includes("WORK_PART"));
  assert.equal(workPrompts.length, 2);
  assert.ok(!workPrompts[0]?.includes("这一份做完了"));
  assert.ok(workPrompts[1]?.includes("这一份做完了"), "后发言者能看到前一位的公开回复");
  const summaryAt = parallelPrompts.findIndex((prompt) => prompt.includes("SUMMARIZE_ONLY"));
  const firstWork = parallelPrompts.findIndex((prompt) => prompt.includes("WORK_PART"));
  const secondWork = parallelPrompts.findIndex(
    (prompt, index) => index > firstWork && prompt.includes("WORK_PART"),
  );
  assert.ok(summaryAt > secondWork, "两个组员都开口之后才汇总");
  assert.ok(parallelPrompts[summaryAt]?.includes("乙"));
  assert.ok(parallelPrompts[summaryAt]?.includes("丙"));

  // T07：频道各模式接入统一构建器后，分工 / 执行 / 汇总三档的段集合符合设计 §7.2 表格。
  // 先给成员和频道都补上「标准指令」并装一个频道技能，让 persona / channel / skill-list
  // 三段都有可断言的内容；名字与角色只由 persona 段提供一次。
  const withInstructions = {
    ...space,
    agents: space.agents.map((item) =>
      item.id === "agent-a" || item.id === "agent-b"
        ? { ...item, instructions: `STANDING-${item.id}` }
        : item,
    ),
  };
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify(withInstructions),
      })
    ).status,
    200,
  );
  const designed = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      name: "接构建器",
      agentIds: ["agent-a", "agent-b"],
      description: "频道备注",
      instructions: "CHANNEL-RULE",
      installedSkills: ["earnings-analysis"],
    }),
  });
  assert.equal(designed.status, 201);
  const designedChannel = (await designed.json()) as Channel;
  // 历史是在每轮开始前一次性快照的：同一条四拍（分工→执行→汇总）里组长刚写的分工不会
  // 出现在后面的执行轮里。要按设计 §7.2 验收「执行轮带 Recent channel messages」，
  // 先在频道里跑一轮普通提问，让历史里真的有一条消息。
  const warmUp = await server.app.request(`/api/channels/${designedChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@甲 先热身一下" }),
  });
  assert.equal(warmUp.status, 200);
  await readSse(warmUp);
  const beforeDesigned = prompts.length;
  const designedChat = await server.app.request(`/api/channels/${designedChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "今天看盘 FORCE_ASSIGN" }),
  });
  assert.equal(designedChat.status, 200);
  const designedEvents = await readSse(designedChat);
  assert.deepEqual(
    designedEvents
      .filter((event) => event.event === "member_start")
      .map((event) => event.data.agentId),
    ["agent-a", "agent-b", "agent-a"],
    "分工 → 执行 → 汇总三拍",
  );
  const designedPrompts = prompts.slice(beforeDesigned);
  const assignDesigned = designedPrompts.find((prompt) => prompt.includes("ASSIGN_ONLY")) ?? "";
  assert.ok(assignDesigned.includes('You are 甲, acting as "甲" in a multi-agent group chat.'));
  assert.ok(assignDesigned.includes("You are the lead."), "分工格式只留「你是组长」，不再重复名字");
  assert.equal(assignDesigned.includes("You are 甲, the lead."), false);
  assert.equal(assignDesigned.includes("Installed skills"), false, "分工轮不带技能清单");
  assert.equal(assignDesigned.includes("Recent channel messages"), false, "分工轮不带历史");
  const workDesigned = designedPrompts.find((prompt) => prompt.includes("WORK_PART")) ?? "";
  assert.ok(workDesigned.includes('You are 乙, acting as "乙" in a multi-agent group chat.'));
  assert.ok(
    workDesigned.includes("Your standing instructions: STANDING-agent-b"),
    "执行轮带成员指令",
  );
  assert.ok(
    workDesigned.includes("Channel standing instructions: CHANNEL-RULE"),
    "执行轮带频道指令",
  );
  assert.ok(workDesigned.includes("Installed skills for this channel."), "执行轮带频道技能清单");
  assert.ok(workDesigned.includes("Recent channel messages"), "执行轮带历史");
  assert.ok(workDesigned.includes("earnings-analysis"));
  const summaryDesigned = designedPrompts.find((prompt) => prompt.includes("SUMMARIZE_ONLY")) ?? "";
  assert.ok(summaryDesigned.includes('You are 甲, acting as "甲" in a multi-agent group chat.'));
  assert.ok(
    summaryDesigned.includes("Your standing instructions: STANDING-agent-a"),
    "汇总轮带组长指令",
  );
  assert.ok(summaryDesigned.includes("Channel standing instructions: CHANNEL-RULE"));
  assert.equal(summaryDesigned.includes("Installed skills"), false, "汇总轮不带技能清单");
  assert.equal(summaryDesigned.includes("get_quote"), false, "汇总轮不带工具");

  // T07 兜底：模型只调工具不出字时，speak() 会退到 channel-fallback 补答。兜底走
  // completeText（不带工具），system 由统一构建器按 fallback 段集合拼装，
  // 必须带上群聊规范与频道共享指令，补出来的话也要真的落到界面。
  const beforeFallback = prompts.length;
  const fallbackChat = await server.app.request(`/api/channels/${designedChannel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@甲 只看工具 FORCE_TOOLONLY" }),
  });
  assert.equal(fallbackChat.status, 200);
  const fallbackEvents = await readSse(fallbackChat);
  assert.deepEqual(
    fallbackEvents
      .filter((event) => event.event === "member_start")
      .map((event) => event.data.agentId),
    ["agent-a"],
  );
  const fallbackPrompts = prompts.slice(beforeFallback);
  // 兜底补答是这一轮里唯一「不带工具」的补全请求，用它的追加要求把它挑出来。
  const fallbackPrompt =
    fallbackPrompts.find((prompt) => prompt.includes("Answer the user now in their language.")) ??
    "";
  assert.ok(
    fallbackPrompt.includes("You are replying inside a group discussion."),
    "兜底补答带群聊规范",
  );
  assert.ok(
    fallbackPrompt.includes("Channel standing instructions: CHANNEL-RULE"),
    "兜底补答要带频道共享指令",
  );
  assert.ok(fallbackPrompt.includes('You are 甲, acting as "甲"'), "兜底补答带成员人设");
  assert.ok(
    fallbackEvents.some(
      (event) => event.event === "member_done" && String(event.data.text).includes("先看需求"),
    ),
    "兜底补答的结果要作为成员回复发出",
  );

  const slow = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(
      `data: ${JSON.stringify({
        type: "response.output_text.delta",
        item_id: "msg-slow",
        output_index: 0,
        delta: "已经说到这里",
      })}\n\n`,
    );
    const timer = setTimeout(() => {
      if (!response.writableEnded) response.end();
    }, 8_000);
    request.on("close", () => clearTimeout(timer));
  });
  slow.listen(0, "127.0.0.1");
  await once(slow, "listening");
  const slowAddress = slow.address();
  assert.ok(slowAddress && typeof slowAddress !== "string");
  const fixtureUrl = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${slowAddress.port}/v1`;
  t.after(async () => {
    process.env.OPENAI_BASE_URL = fixtureUrl;
    slow.closeAllConnections();
    await new Promise<void>((resolve) => slow.close(() => resolve()));
  });
  const interrupted = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "@甲 说到一半" }),
  });
  assert.equal(interrupted.status, 200);
  const reader = interrupted.body?.getReader();
  assert.ok(reader);
  const decoder = new TextDecoder();
  let seen = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    seen += decoder.decode(chunk.value, { stream: true });
    if (seen.includes("已经说到这里")) break;
  }
  assert.ok(seen.includes("已经说到这里"), "成员说出的第一段先到了界面");
  // 用户中途离开页面 = 客户端不再读响应体。取消读取会走到响应流的 cancel()，
  // 服务端据此中止这一轮（在 app 的 request 里 abort 不保证送达，取消响应体才是可靠路径）。
  await reader.cancel();
  // 落库是在取消之后才走 catch 完成的，这里做有上限的低频轮询等它（别打太快，服务端限流是 120 次/分钟）。
  const deadline = Date.now() + 5_000;
  let kept = await listMessages(channel.id);
  while (
    Date.now() < deadline &&
    !kept.some((message) => message.role === "member" && message.text.includes("已经说到这里"))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    kept = await listMessages(channel.id);
  }
  assert.ok(
    kept.some((message) => message.role === "member" && message.text.includes("已经说到这里")),
    "断开后已经说出的内容要留下",
  );
});

test("a full channel stops at three stages and ten public member messages", async (t) => {
  const prompts = await textModelFixture(t);
  const space = agentSpace(10);
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify(space),
      })
    ).status,
    200,
  );
  const agentIds = space.agents.filter((agent) => !agent.system).map((agent) => agent.id);
  const created = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ name: "十人讨论上限", agentIds }),
  });
  assert.equal(created.status, 201);
  const channel = (await created.json()) as Channel;
  const before = prompts.length;
  const response = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "全组分工 FORCE_ASSIGN FORCE_ALL FORCE_PARALLEL" }),
  });
  assert.equal(response.status, 200);
  const events = await readSse(response);
  const speakers = events
    .filter((event) => event.event === "member_start")
    .map((event) => event.data.agentId);
  assert.deepEqual(
    speakers,
    ["agent-a", ...agentIds.slice(1, 9), "agent-a"],
    "分工、8 名成员依次执行、汇总共三阶段十条公开消息",
  );
  assert.equal(speakers.includes("agent-j"), false, "达到名额后不再唤醒最后一名成员");
  assert.equal(prompts.maxWorkOverlap, 1, "满员频道仍严格串行发言");
  const turn = prompts.slice(before);
  assert.equal(turn.filter((prompt) => prompt.includes("WORK_PART")).length, 8);
  assert.equal(turn.filter((prompt) => prompt.includes("SUMMARIZE_ONLY")).length, 1);
  const messages = await listMessages(channel.id);
  assert.equal(messages.filter((message) => message.role === "member").length, 10);
});

test("channel live deltas stay on the speaker's own bubble", () => {
  const current = [
    {
      id: "live:agent-b:1",
      channelId: "c",
      role: "member" as const,
      agentId: "agent-b",
      text: "乙",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "live:agent-c:1",
      channelId: "c",
      role: "member" as const,
      agentId: "agent-c",
      text: "丙",
      createdAt: "2026-01-01T00:00:01.000Z",
    },
  ];
  const next = appendMemberDelta(current, "c", "agent-b", "继续");
  assert.equal(next[0]?.text, "乙继续");
  assert.equal(next[1]?.text, "丙");
  assert.equal(next.length, 2);
});

test("channel members can call the quote tool instead of a connector", async () => {
  const tools = channelMemberTools(
    {
      config: { webSearchEnabled: true, jevMode: "off" },
      computer: { provider: "docker" },
      market: {
        async getBatchQuotes(symbols: string[]) {
          return symbols.map((symbol) => ({ symbol, price: 1402.5, currency: "CNY" }));
        },
      },
      search: {
        async search() {
          return { results: [] };
        },
      },
      files: {
        async list() {
          return [{ id: "f1", name: "note.txt", mimeType: "text/plain" }];
        },
        async bytes() {
          return Buffer.from("营收");
        },
      },
      browser: {
        async observeForThread() {
          return { url: "https://example.com", title: "", text: "" };
        },
      },
    } as never,
    "alice",
    "thread",
    new AbortController().signal,
  );
  const names = tools.map((tool) => tool.name);
  assert.ok(names.includes("get_quote"));
  assert.ok(names.includes("get_market_data"));
  assert.ok(names.includes("list_finance_datasets"));
  assert.ok(names.includes("describe_finance_dataset"));
  assert.ok(names.includes("query_finance_dataset"));
  assert.ok(names.includes("query_finance_realtime"));
  assert.ok(names.includes("search_web"));
  assert.ok(names.includes("list_files"));
  assert.ok(names.includes("read_file"));
  for (const name of [
    "read_calendar",
    "search_mail",
    "read_mail_thread",
    "delegate_task",
    "research_stock",
    "agent_status",
    "remember_fact",
    "write_memory",
    "recall_memory",
    "computer_status",
  ])
    assert.ok(names.includes(name), name);
  assert.equal(names.includes("list_reminders"), false);
  assert.equal(names.includes("watch_page"), false);
  assert.equal(names.includes("create_goal"), false);
  assert.equal(
    tools.find((tool) => tool.name === "delegate_task")?.description?.includes("watch_page"),
    false,
  );
  const quote = tools.find((tool) => tool.name === "get_quote");
  assert.ok(quote);
  const executed = quote as { execute?: (args: { symbols: string[] }) => Promise<unknown> };
  assert.equal(typeof executed.execute, "function");
  const result = (await executed.execute?.({ symbols: ["600519.SS"] })) as {
    quotes?: { price?: number }[];
  };
  assert.equal(result.quotes?.[0]?.price, 1402.5);
});

test("channel leader and circled ids stay inside the roster", () => {
  const members = [
    { id: "a", name: "甲", role: "甲" },
    { id: "b", name: "乙", role: "乙" },
  ];
  assert.equal(parseRelevance("ASSIGN"), "assign");
  assert.equal(parseRelevance("ANSWER"), "answer");
  assert.equal(parseRelevance("NO"), "no");
  assert.equal(parseRelevance("腾讯出财报了，组长安排下做个详细分析。"), "no");
  assert.equal(parseRelevance("你们几个一起分析需求"), "no");
  assert.equal(parseRelevance("组长分工、分配、布置一下"), "no");
  assert.equal(parseLeaderChange("LEAD"), true);
  assert.equal(parseLeaderChange("NO"), false);
  assert.equal(parseLeaderChange("@乙 分析一下 PCB板块还能延续吗"), false);
  assert.equal(parseLeaderChange("@乙 你来当组长"), false);
  assert.equal(parseMentionIntent("ASSIGN"), "assign");
  assert.equal(parseMentionIntent("ANSWER"), "answer");
  assert.equal(parseMentionIntent("请安排组员进行一轮详细分析"), "answer");
  assert.equal(parseMentionIntent("LEAD"), "answer");
  const many = Array.from({ length: 45 }, (_, index) => ({
    id: `m${index}`,
    channelId: "c",
    role: "user" as const,
    text: String(index),
    createdAt: new Date(index).toISOString(),
  }));
  const latest = channelHistoryPage(many, { limit: 30 });
  assert.equal("missing" in latest, false);
  if ("missing" in latest) return;
  assert.equal(latest.messages[0]?.id, "m15");
  assert.equal(latest.messages.at(-1)?.id, "m44");
  assert.equal(latest.hasMore, true);
  assert.equal(
    latest.messages.some((message) => message.id === "m0"),
    false,
  );
  const older = channelHistoryPage(many, { limit: 30, before: latest.before ?? "" });
  assert.equal("missing" in older, false);
  if ("missing" in older) return;
  assert.equal(older.messages[0]?.id, "m0");
  assert.equal(older.messages.at(-1)?.id, "m14");
  assert.equal(older.hasMore, false);
  assert.equal("missing" in channelHistoryPage(many, { before: "gone" }), true);
  const source = readFileSync(
    new URL("../apps/server/src/engine/channel-chat.ts", import.meta.url),
    "utf8",
  );
  assert.equal(source.includes("asksLeaderToAssign"), false);
  assert.equal(source.includes("asksEveryone"), false);
  assert.equal(source.includes("chooseSpeakers"), false);
  assert.equal(source.includes("CIRCLE_ONLY"), false);
  assert.equal(appointedLeaderId(members, "@乙 你们几个一起"), "b");
  assert.equal(
    appointedLeaderId([{ id: "mkt-1", name: "观市" }], "@观市（市场观察员） 看指数"),
    "mkt-1",
  );
  assert.equal(appointedLeaderId(members, "@甲 @乙 一起看"), undefined);
  assert.equal(channelLeader(members, "missing")?.id, "a");
  assert.equal(channelLeader(members, "b")?.id, "b");
  assert.deepEqual(
    circledMembers(members, '先这样 ["b","没有这个人"]').map((member) => member.id),
    ["b"],
  );
  assert.deepEqual(circledMembers(members, "没有名单"), []);
});

test("channel chat requires auth and rejects unknown channels", async () => {
  assert.equal((await server.app.request("/api/channels/nope/messages")).status, 401);
  assert.equal(
    (
      await server.app.request("/api/channels/nope/chat", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ text: "hi" }),
      })
    ).status,
    404,
  );
});

// T18 / T19 端到端验收：常驻技能正文真的进了频道 work 请求体，且预览接口与它逐字一致。
test("pinned skills are injected into channel work prompts and the preview matches", async (t) => {
  const prompts = await textModelFixture(t);

  // 两位成员带不同的「自带常驻」：甲多带一份三表模型，乙没有任何自带技能。
  // 频道再常驻一份财报分析——这样频道预览换成员时，合并结果会随之变化。
  const base = agentSpace();
  const space = {
    ...base,
    agents: base.agents.map((agent) =>
      agent.id === "agent-a"
        ? {
            ...agent,
            installedSkills: ["3-statement-model"],
            pinnedSkillIds: ["3-statement-model"],
          }
        : agent,
    ),
  };
  assert.equal(
    (
      await server.app.request("/api/agent-space", {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify(space),
      })
    ).status,
    200,
  );

  const created = await server.app.request("/api/channels", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      name: "常驻频道",
      agentIds: ["agent-a", "agent-b"],
      description: "测试常驻注入",
      installedSkills: ["earnings-analysis"],
      pinnedSkillIds: ["earnings-analysis"],
    }),
  });
  assert.equal(created.status, 201);
  const channel = (await created.json()) as Channel;
  // T18 验收：勾选常驻后，频道记录里带上 pinnedSkillIds。
  assert.deepEqual(channel.pinnedSkillIds, ["earnings-analysis"], "频道常驻要落库");

  // T19：乙（无自带技能）的预览 = 频道常驻的一份财报分析，正文即注入内容。
  const previewRes = await server.app.request(
    `/api/skills/pinned-preview?channelId=${channel.id}&agentId=agent-b`,
    { headers: headers() },
  );
  assert.equal(previewRes.status, 200);
  const preview = (await previewRes.json()) as PinnedPreviewResponse;
  assert.ok(preview.text.startsWith(PINNED_BODY_HEADING), "预览要以常驻段标题开头");
  assert.ok(
    preview.text.includes("### [频道] 财报分析（earnings-analysis）"),
    "预览要标出来源与技能 id",
  );
  assert.ok(preview.tokens > 0);
  assert.deepEqual(
    preview.sections.map((section) => section.id),
    ["earnings-analysis"],
  );

  // T18 验收：触发四拍分工，工作中那一条请求体里要带回同一段常驻正文。
  const before = prompts.length;
  const chat = await server.app.request(`/api/channels/${channel.id}/chat`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "今天看看盘面 FORCE_ASSIGN" }),
  });
  assert.equal(chat.status, 200);
  const events = await readSse(chat);
  assert.deepEqual(
    events.filter((event) => event.event === "member_start").map((event) => event.data.agentId),
    ["agent-a", "agent-b", "agent-a"],
    "组长安排、组员工作、组长汇总",
  );
  const turn = prompts.slice(before);
  const workPrompt = turn.find((prompt) => prompt.includes("WORK_PART")) ?? "";
  assert.ok(workPrompt.includes(PINNED_BODY_HEADING), "work 请求体要含常驻段标题");
  assert.ok(
    workPrompt.includes("### [频道] 财报分析（earnings-analysis）"),
    "work 请求体要含该技能的正文分段",
  );
  // T19 验收 1：预览文本与截获的请求体里的常驻段逐字一致。
  assert.ok(workPrompt.includes(preview.text), "预览文本要与 work 请求体里的常驻段逐字一致");

  // T19 验收 2：换成员 → 甲多带一份 Agent 常驻，合并后的文本随之变化。
  const jiaRes = await server.app.request(
    `/api/skills/pinned-preview?channelId=${channel.id}&agentId=agent-a`,
    { headers: headers() },
  );
  const jia = (await jiaRes.json()) as PinnedPreviewResponse;
  assert.notEqual(jia.text, preview.text, "不同成员的常驻合并结果不同");
  assert.ok(jia.text.includes("（3-statement-model）"), "甲自己的常驻也要出现");
  assert.deepEqual(
    jia.sections.map((section) => section.id),
    ["earnings-analysis", "3-statement-model"],
    "频道常驻在前、Agent 常驻在后",
  );

  // T19 验收 2：切到「组长分工时」只显示要点，且不再提示 use_skill（分工请求没有工具）。
  const assignRes = await server.app.request(
    `/api/skills/pinned-preview?channelId=${channel.id}&agentId=agent-a&mode=assign`,
    { headers: headers() },
  );
  const assign = (await assignRes.json()) as PinnedPreviewResponse;
  assert.ok(assign.sections.length >= 1);
  assert.ok(
    assign.sections.every((section) => section.mode === "summary"),
    "分工模式一律要点",
  );
  assert.equal(
    assign.text.includes("（要点模式：回答前先调用 use_skill 读取全文）"),
    false,
    "分工请求没有工具，不该提示 use_skill",
  );
});

test("channel reply degrades budget sections before locked pinned skills and stays deterministic", async (t) => {
  const userPinnedIds = ["budget-pinned-1", "budget-pinned-2", "budget-pinned-3"] as const;
  const fileNames = ["budget-1.txt", "budget-2.txt", "budget-3.txt", "budget-4.txt"] as const;
  const attachmentMarkers = ["附件一正文", "附件二正文", "附件三正文", "附件四正文"] as const;

  const normalizePrompt = (prompt: string) =>
    prompt.replace(/File ([^(]+) \([^)]+\)/g, "File $1 (ID)");

  const customSkill = (id: string, name: string, token: string, createdAt: string) => ({
    id,
    name,
    purpose: `${name}要点`,
    instructions: `先列范围，再列证据。${token.repeat(2_300)}`,
    outputFormat: `${name}输出格式：${token.repeat(300)}`,
    enabled: true,
    version: 1,
    createdAt,
    updatedAt: createdAt,
  });

  async function runScenario() {
    const prompts = await textModelFixture(t);
    const localDirectory = await mkdtemp(join(tmpdir(), "lingwu-channel-budget-"));
    const localDb = await createStore({ dataDir: join(localDirectory, "db") });
    const localServer = await createApp(localDb, {
      ...config(localDirectory, hindsight.baseUrl),
      promptSystemBudget: 24_000,
      promptPinnedBudget: 6_000,
      pinnedFullMax: 3_000,
      memoryTopK: 8,
    });
    // 本场景要覆盖 tier 1「平台锁定常驻不降级」：默认策略已不含锁定条目，这里显式写入
    // 一份覆盖记录（对导入来源 `builtin:dividend-analyst` 锁定 + 常驻高股息分析）。
    await localDb.put("system", "settings", {
      id: "skill-policy",
      version: 1,
      entries: [
        {
          skillId: "high-dividend-analysis",
          locked: true,
          pinned: true,
          targets: [{ kind: "agents", marketSources: ["builtin:dividend-analyst"] }],
          noteZh: "红利策略分析师按这份方法做分析，保证口径一致。",
        },
      ],
    });
    resetSkillPolicyCache();
    const localToken = (await localServer.auth.issue("alice")).token;
    const localHeaders = () => ({
      Authorization: `Bearer ${localToken}`,
      "Content-Type": "application/json",
    });
    const infoLines: string[] = [];
    const errorLines: unknown[] = [];
    const originalInfo = console.info;
    const originalError = console.error;
    console.info = (...args: unknown[]) => {
      const first = args[0];
      infoLines.push(typeof first === "string" ? first : JSON.stringify(first));
    };
    console.error = (...args: unknown[]) => {
      errorLines.push(args[0]);
    };

    try {
      const base = agentSpace();
      const createdAt = "2026-01-01T00:00:00.000Z";
      const space = {
        ...base,
        agents: base.agents
          .filter((agent) => ["system-agent", "agent-a", "agent-b"].includes(agent.id))
          .map((agent) =>
            agent.id === "agent-b"
              ? {
                  ...agent,
                  marketSource: "builtin:dividend-analyst",
                  skillRefs: [...userPinnedIds],
                  pinnedSkillIds: [...userPinnedIds],
                }
              : agent,
          ),
        skillLibrary: [
          customSkill(userPinnedIds[0], "预算常驻一", "甲", createdAt),
          customSkill(userPinnedIds[1], "预算常驻二", "乙", createdAt),
          customSkill(userPinnedIds[2], "预算常驻三", "丙", createdAt),
        ],
      };

      assert.equal(
        (
          await localServer.app.request("/api/agent-space", {
            method: "PUT",
            headers: localHeaders(),
            body: JSON.stringify(space),
          })
        ).status,
        200,
      );

      const created = await localServer.app.request("/api/channels", {
        method: "POST",
        headers: localHeaders(),
        body: JSON.stringify({
          name: "预算降级频道",
          agentIds: ["agent-a", "agent-b"],
          description: "测试预算降级顺序",
          installedSkills: ["earnings-analysis"],
          pinnedSkillIds: ["earnings-analysis"],
        }),
      });
      assert.equal(created.status, 201);
      const channel = (await created.json()) as Channel;

      for (let index = 0; index < 50; index++) {
        await localDb.put("alice", "memories", {
          id: `budget-memory-${index}`,
          agentId: channel.id,
          kind: "fact",
          source: "Channel chat",
          text: `频道记忆${index}-${"研".repeat(140)}`,
          createdAt: `2026-01-01T00:${String(index).padStart(2, "0")}:00.000Z`,
        });
      }

      for (let index = 0; index < 12; index++) {
        const text = `历史${index}-${"盘".repeat(2_000)}`;
        await localDb.put("alice", "channel_messages", {
          id: `budget-history-${index}`,
          channelId: channel.id,
          role: index % 2 === 0 ? ("user" as const) : ("member" as const),
          ...(index % 2 === 0 ? {} : { agentId: "agent-a", title: "甲" }),
          text,
          createdAt: `2026-01-01T01:${String(index).padStart(2, "0")}:00.000Z`,
        });
      }

      const attachmentIds: string[] = [];
      for (const [index, name] of fileNames.entries()) {
        const form = new FormData();
        form.set(
          "file",
          new File([`${attachmentMarkers[index]}${"财".repeat(6_000)}`], name, {
            type: "text/plain",
          }),
        );
        const uploaded = await localServer.app.request("/api/files", {
          method: "POST",
          headers: { Authorization: `Bearer ${localToken}` },
          body: form,
        });
        assert.equal(uploaded.status, 201);
        attachmentIds.push(((await uploaded.json()) as { id: string }).id);
      }

      const previewRes = await localServer.app.request(
        `/api/skills/pinned-preview?channelId=${channel.id}&agentId=agent-b`,
        { headers: localHeaders() },
      );
      assert.equal(previewRes.status, 200);
      const preview = (await previewRes.json()) as PinnedPreviewResponse;

      const before = prompts.length;
      const response = await localServer.app.request(`/api/channels/${channel.id}/chat`, {
        method: "POST",
        headers: localHeaders(),
        body: JSON.stringify({
          text: "@乙 请结合附件、历史和记忆直接给我结论",
          attachmentIds,
        }),
      });
      assert.equal(response.status, 200);
      const events = await readSse(response);
      assert.deepEqual(
        events.filter((event) => event.event === "member_start").map((event) => event.data.agentId),
        ["agent-b"],
      );
      const replyPrompt =
        prompts
          .slice(before)
          .find((prompt) =>
            prompt.includes('You are 乙, acting as "乙" in a multi-agent group chat.'),
          ) ?? "";
      assert.ok(replyPrompt, "要能截到乙的 reply 请求体");

      const reports = infoLines
        .map((line) => {
          try {
            return JSON.parse(line) as {
              event?: string;
              mode?: string;
              agentId?: string;
              channelId?: string;
              sections?: { key: string; degraded: number }[];
              pinned?: { id: string; mode: string; locked: boolean; origin: string }[];
            };
          } catch {
            return null;
          }
        })
        .filter(
          (entry): entry is NonNullable<typeof entry> =>
            Boolean(entry) &&
            entry?.event === "prompt.report" &&
            entry.mode === "channel-reply" &&
            entry.agentId === "agent-b" &&
            entry.channelId === channel.id,
        );
      const report = reports.at(-1);
      assert.ok(report, "reply 请求要打 prompt.report");

      return {
        preview,
        replyPrompt: normalizePrompt(replyPrompt),
        report,
        errorLines,
      };
    } finally {
      console.info = originalInfo;
      console.error = originalError;
      resetSkillPolicyCache();
      await localServer.agent.stop();
      await localDb.close();
      await rm(localDirectory, { recursive: true, force: true });
    }
  }

  const first = await runScenario();
  assert.ok(first.preview.text.startsWith(PINNED_BODY_HEADING), "常驻预览要带标题");
  assert.deepEqual(
    first.preview.sections.map((section) => section.id),
    ["high-dividend-analysis", "earnings-analysis", ...userPinnedIds],
    "顺序要是平台锁定 -> 频道 -> 用户常驻",
  );
  assert.deepEqual(
    first.preview.sections.slice(0, 2).map((section) => section.mode),
    ["full", "full"],
    "锁定常驻与频道常驻在这个场景下都应保持全文",
  );
  const userModes = first.preview.sections.slice(2).map((section) => section.mode);
  assert.ok(userModes.includes("summary"), "至少要有用户常驻被降成要点");
  const firstSummary = userModes.indexOf("summary");
  assert.ok(
    userModes.slice(firstSummary).every((mode) => mode === "summary"),
    "同档用户常驻要从靠后的开始降级",
  );
  assert.ok(first.replyPrompt.includes(PINNED_BODY_HEADING), "reply 请求体要带常驻正文标题");
  assert.ok(
    first.replyPrompt.includes(
      "No long-term memory was preloaded this turn to save context. Call recall_memory when earlier saved context may matter.",
    ),
    "记忆要降到 0 档",
  );
  assert.ok(
    first.replyPrompt.includes(
      "Attached files (contents omitted to save context; call read_file with the id when needed):",
    ),
    "附件要降到仅文件名档",
  );
  assert.ok(first.replyPrompt.includes("Recent channel messages, oldest first."), "历史段要保留");
  assert.ok(first.replyPrompt.includes("历史11-"), "较新的历史要还在");
  assert.ok(!first.replyPrompt.includes("历史0-"), "历史降级后只保留最近几条");
  assert.ok(first.replyPrompt.includes("### [平台锁定] 高股息分析（high-dividend-analysis）"));
  assert.ok(!first.replyPrompt.includes(attachmentMarkers[0]), "附件正文不该继续留在提示词里");
  assert.ok(first.replyPrompt.includes("File budget-1.txt (ID)"), "附件名要保留");
  assert.equal(
    first.errorLines.some(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        "context" in entry &&
        (entry as { context?: { phase?: string } }).context?.phase === "prompt.pinned-over-budget",
    ),
    false,
    "锁定常驻保持全文时不该触发 over-budget 告警",
  );

  const degraded = new Map(
    (first.report?.sections ?? []).map((section) => [section.key, section.degraded]),
  );
  assert.equal(degraded.get("memory"), 2, "记忆应走 8 -> 4 -> 0 两档降级");
  assert.equal(degraded.get("attachments"), 2, "附件应走 6000 -> 2000 -> 文件名 两档降级");
  assert.equal(degraded.get("history"), 1, "历史应降到 6 条裁剪档");
  assert.equal(degraded.get("pinned-body"), 1, "常驻正文应只降级非锁定项");
  assert.deepEqual(
    first.report?.pinned?.map((entry) => entry.mode),
    first.preview.sections.map((section) => section.mode),
    "日志里的常驻模式要与预览一致",
  );

  const second = await runScenario();
  assert.equal(first.preview.text, second.preview.text, "相同输入下常驻预览要稳定");
  assert.equal(first.replyPrompt, second.replyPrompt, "相同输入下降级后的 reply 提示词要稳定");
  assert.deepEqual(second.report?.sections, first.report?.sections, "相同输入下 report 要稳定");
  assert.deepEqual(second.report?.pinned, first.report?.pinned, "常驻分段模式要稳定");
});
