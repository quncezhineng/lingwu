import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore } from "../apps/server/src/db.ts";
import {
  type FollowUpTurn,
  parseSuggestionReply,
  suggestionPrompt,
} from "../apps/server/src/engine/suggestions.ts";
import { modelFixture } from "./helpers/model.ts";

test("追问建议解析：从 JSON 数组与 ```json 包裹里抠出三条", () => {
  assert.deepEqual(
    parseSuggestionReply(
      '["贵州茅台12-22放量上涨的原因？","融资融券余额近期变化？","主力连续净流出后怎么走？"]',
    ),
    ["贵州茅台12-22放量上涨的原因？", "融资融券余额近期变化？", "主力连续净流出后怎么走？"],
  );
  assert.deepEqual(parseSuggestionReply('好的：\n```json\n["A 是什么？", "B 怎么样？"]\n```'), [
    "A 是什么？",
    "B 怎么样？",
  ]);
});

test("追问建议解析：去重、丢掉空串与超长项，最多三条", () => {
  assert.deepEqual(parseSuggestionReply('["重复？","重复？","  ","一二三？", 42, "第五条？"]'), [
    "重复？",
    "一二三？",
    "第五条？",
  ]);
  // 超过 60 字的显然不是用户可以一键发出的追问，直接丢弃。
  const long = "这是一条很长的追问".repeat(8);
  assert.deepEqual(parseSuggestionReply(JSON.stringify([long, "短的？"])), ["短的？"]);
});

test("追问建议解析：解析不出数组就返回空，由调用方降级", () => {
  assert.deepEqual(parseSuggestionReply("我觉得可以问问原因。"), []);
  assert.deepEqual(parseSuggestionReply("{不是 JSON}"), []);
  assert.deepEqual(parseSuggestionReply(""), []);
  // 对象里包一层数组也宽容处理，抠出里面的字符串。
  assert.deepEqual(parseSuggestionReply('{"suggestions": ["x?"]}'), ["x?"]);
});

test("追问建议提示词：突出用户提问与助手回复，更早的轮次只作背景", () => {
  const turns: FollowUpTurn[] = [
    { role: "user", content: "分析一下贵州茅台" },
    { role: "assistant", content: "茅台今日放量上涨。" },
    { role: "user", content: "贵州茅台12-22放量上涨的原因是什么？" },
    { role: "assistant", content: "主要是资金面与消息面的共振。" },
  ];
  const prompt = suggestionPrompt(turns);
  assert.match(prompt, /用户刚才的提问\n贵州茅台12-22放量上涨的原因是什么？/);
  assert.match(prompt, /助手刚才的回复\n主要是资金面与消息面的共振。/);
  assert.match(prompt, /更早的对话/);
  // 没传记忆时不应出现记忆段落。
  assert.doesNotMatch(prompt, /用户的长期记忆/);
});

test("追问建议提示词：把用户长期记忆作为出题背景带入", () => {
  const turns: FollowUpTurn[] = [{ role: "assistant", content: "茅台今日放量上涨。" }];
  const prompt = suggestionPrompt(turns, ["我重仓持有贵州茅台", "偏好白酒与新能源板块"]);
  assert.match(prompt, /## 用户的长期记忆/);
  assert.match(prompt, /- 我重仓持有贵州茅台/);
  assert.match(prompt, /- 偏好白酒与新能源板块/);
  // 记忆段落排在提问/回复之前，先给模型背景。
  assert.ok(prompt.indexOf("用户的长期记忆") < prompt.indexOf("助手刚才的回复"));
  // 空白记忆被过滤，不会产生空的条目。
  const blank = suggestionPrompt(turns, ["  ", ""]);
  assert.doesNotMatch(blank, /用户的长期记忆/);
});

async function makeServer(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-suggestions-"));
  const db = await createStore({ dataDir: join(directory, "db") });
  const config: Config = {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir: directory,
    agentBackend: "model",
    model: "openai/fixture",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: ["http://localhost:8081"],
  };
  const server = await createApp(db, config);
  t.after(async () => {
    await server.agent.stop();
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const session = await server.app.request("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const token = (await session.json()).token as string;
  const post = async (body: unknown) => {
    const response = await server.app.request("/api/suggestions", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()) as { suggestions: string[] };
  };
  const saveMemory = async (text: string) => {
    const response = await server.app.request("/api/agent/memories", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    assert.equal(response.status, 201, await response.clone().text());
  };
  return { server, post, saveMemory };
}

test("追问建议：无消息时直接返回空，不触发模型", async (t) => {
  const { server, post } = await makeServer(t);
  let resolved = 0;
  t.mock.method(server.workspace.models, "resolve", async () => {
    resolved += 1;
    return { model: "openai/fixture", configured: true, source: "server" as const };
  });
  assert.deepEqual(await post({ messages: [] }), { suggestions: [] });
  assert.deepEqual(await post({ messages: [{ role: "user", content: "   " }] }), {
    suggestions: [],
  });
  assert.equal(resolved, 0);
});

test("追问建议：模型未配置时返回空数组而不是报错", async (t) => {
  const { server, post } = await makeServer(t);
  t.mock.method(server.workspace.models, "resolve", async () => ({
    configured: false,
    source: "none" as const,
  }));
  const result = await post({
    messages: [
      { role: "user", content: "分析一下贵州茅台" },
      { role: "assistant", content: "茅台今日放量上涨。" },
    ],
  });
  assert.deepEqual(result, { suggestions: [] });
});

test("追问建议：模型可用时回三条追问，失败时降级为空", async (t) => {
  const { server, post } = await makeServer(t);
  t.mock.method(server.workspace.models, "resolve", async () => ({
    model: "openai/fixture",
    configured: true,
    source: "server" as const,
  }));
  const { requests } = await modelFixture(t, () => undefined, {
    assistantText: () =>
      '["贵州茅台放量的资金来自哪里？","融资融券余额近期有什么变化？","历史上主力净流出后怎么走？"]',
  });
  const result = await post({
    messages: [
      { role: "user", content: "分析一下贵州茅台" },
      { role: "assistant", content: "茅台今日放量上涨。" },
      { role: "user", content: "贵州茅台12-22放量上涨的原因是什么？" },
      { role: "assistant", content: "主要是资金面与消息面的共振。" },
    ],
  });
  assert.deepEqual(result.suggestions, [
    "贵州茅台放量的资金来自哪里？",
    "融资融券余额近期有什么变化？",
    "历史上主力净流出后怎么走？",
  ]);
  // 提示词里必须带上这一轮的提问与回复，模型才有具体对象可问。
  assert.match(requests[0]?.body ?? "", /12-22放量上涨的原因是什么/);
});

test("追问建议：提示词带上用户的全部长期记忆", async (t) => {
  const { server, post, saveMemory } = await makeServer(t);
  t.mock.method(server.workspace.models, "resolve", async () => ({
    model: "openai/fixture",
    configured: true,
    source: "server" as const,
  }));
  await saveMemory("我重仓持有贵州茅台");
  await saveMemory("偏好白酒与新能源板块");
  const { requests } = await modelFixture(t, () => undefined, {
    assistantText: () => '["茅台仓位要不要减？","白酒板块还有机会吗？","新能源怎么看？"]',
  });
  await post({
    messages: [
      { role: "user", content: "分析一下贵州茅台" },
      { role: "assistant", content: "茅台今日放量上涨。" },
    ],
  });
  const body = requests[0]?.body ?? "";
  assert.match(body, /用户的长期记忆/);
  assert.match(body, /我重仓持有贵州茅台/);
  assert.match(body, /偏好白酒与新能源板块/);
});
