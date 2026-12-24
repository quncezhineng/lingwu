import assert from "node:assert/strict";
import { test } from "node:test";
import { titleFromText } from "../src/lib/format.ts";
import {
  type AguiMessage,
  buildDisplayMessages,
  buildRunMessages,
  normalizeThreadMessages,
  prependHistoryPage,
  refreshHistoryWithPersisted,
} from "../src/lib/messages.ts";
import type { ConversationDraft } from "../src/lib/stream-state.ts";

function draft(
  id: string,
  text: string,
  done = false,
  at = "2026-12-24T02:00:00.000Z",
): ConversationDraft {
  return { id, text, done, runId: "run-1", seq: 1, updatedAt: 1, at };
}

test("normalize keeps user/assistant/tool messages and canonicalizes tool calls", () => {
  const normalized = normalizeThreadMessages([
    { id: "system-1", role: "system", content: "hidden" },
    { id: "user-1", role: "user", content: [{ type: "text", text: "看看" }, { type: "image" }] },
    {
      id: "assistant-1",
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call-1", name: "get_quote", args: { symbol: "600519" } }],
      metadata: { at: "2026-12-24T01:00:00.000Z" },
    },
    { id: "tool-1", role: "tool", toolCallId: "call-1", content: { price: 1 } },
    { id: "tool-orphan", role: "tool", toolCallId: "call-missing", content: "{}" },
    { id: "assistant-2", role: "assistant", content: "收盘价 1500", toolCalls: [] },
  ]);
  assert.deepEqual(normalized, [
    { id: "user-1", role: "user", content: "看看[图片]" },
    {
      id: "assistant-1",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "get_quote", arguments: '{"symbol":"600519"}' },
        },
      ],
      metadata: { at: "2026-12-24T01:00:00.000Z" },
    },
    { id: "tool-1", role: "tool", content: "", toolCallId: "call-1" },
    { id: "assistant-2", role: "assistant", content: "收盘价 1500" },
  ]);
});

test("buildRunMessages dedupes ids and drops orphan tool results", () => {
  const context = normalizeThreadMessages([
    { id: "user-1", role: "user", content: "帮我看下" },
    {
      id: "assistant-1",
      role: "assistant",
      content: "查询中",
      toolCalls: [{ id: "call-1", type: "function", function: { name: "quote", arguments: "{}" } }],
    },
    { id: "tool-1", role: "tool", toolCallId: "call-1", content: '{"ok":true}' },
  ]);
  const next: AguiMessage = { id: "user-2", role: "user", content: "继续" };
  const messages = buildRunMessages([...context, context[0]], next);
  assert.deepEqual(
    messages.map((message) => message.id),
    ["user-1", "assistant-1", "tool-1", "user-2"],
  );
});

test("refreshHistoryWithPersisted merges saved replies and removes persisted pending users", () => {
  const optimistic: AguiMessage = {
    id: "local-user",
    role: "user",
    content: "今天大盘怎么样",
    metadata: { at: "2026-12-24T02:00:00.000Z" },
  };
  const optimisticReply: AguiMessage = {
    id: "draft-1",
    role: "assistant",
    content: "三大指数上涨",
  };
  const current = [optimistic, optimisticReply];
  const persisted = normalizeThreadMessages([
    { id: "server-user", role: "user", content: "今天大盘怎么样" },
    {
      id: "draft-1",
      role: "assistant",
      content: "三大指数上涨",
      metadata: { at: "2026-12-24T02:00:05.000Z" },
    },
  ]);
  const result = refreshHistoryWithPersisted(current, persisted, new Set(["local-user"]));
  assert.deepEqual(result.resolvedPendingIds, ["local-user"]);
  assert.deepEqual(
    result.messages.map((message) => message.id),
    ["server-user", "draft-1"],
  );
  assert.equal(result.messages[0].metadata?.at, "2026-12-24T02:00:00.000Z");
  assert.equal(result.messages[1].metadata?.at, "2026-12-24T02:00:05.000Z");
});

test("refreshHistoryWithPersisted keeps an optimistic user message and its time until saved", () => {
  const optimistic: AguiMessage = {
    id: "local-user",
    role: "user",
    content: "稍后再答",
    metadata: { at: "2026-12-24T02:00:00.000Z" },
  };
  const pending = new Set(["local-user"]);
  const persisted = normalizeThreadMessages([
    { id: "local-user", role: "user", content: "稍后再答" },
  ]);
  const result = refreshHistoryWithPersisted([optimistic], persisted, pending);
  assert.deepEqual(result.resolvedPendingIds, ["local-user"]);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].metadata?.at, "2026-12-24T02:00:00.000Z");
});

test("prependHistoryPage puts older pages first and refreshes overlapping ids", () => {
  const current: AguiMessage[] = [
    { id: "m3", role: "user", content: "c" },
    { id: "m4", role: "assistant", content: "d" },
  ];
  const earlier: AguiMessage[] = [
    { id: "m1", role: "user", content: "a" },
    { id: "m2", role: "assistant", content: "b" },
    { id: "m3", role: "user", content: "c-updated" },
  ];
  assert.deepEqual(
    prependHistoryPage(earlier, current).map((message) => `${message.id}:${message.content}`),
    ["m1:a", "m2:b", "m3:c-updated", "m4:d"],
  );
  const disjoint = prependHistoryPage(
    [
      { id: "m0", role: "user", content: "older" },
      { id: "m1", role: "user", content: "a" },
    ],
    current,
  );
  assert.deepEqual(
    disjoint.map((message) => message.id),
    ["m0", "m1", "m3", "m4"],
  );
});

test("buildDisplayMessages merges drafts by id, keeps finished unpersisted drafts and hides tool noise", () => {
  const history = normalizeThreadMessages([
    { id: "user-1", role: "user", content: "分析一下\n\nSelected skills: 简报 (skill ID: brief)" },
    {
      id: "assistant-1",
      role: "assistant",
      content: "正在分析",
      toolCalls: [{ id: "call-1", type: "function", function: { name: "quote", arguments: "{}" } }],
    },
    { id: "tool-1", role: "tool", toolCallId: "call-1", content: "{}" },
  ]);
  const drafts: Record<string, ConversationDraft> = {
    "assistant-1": draft("assistant-1", "正在分析中", false),
    "reply-2": draft("reply-2", "完整结论", true),
  };
  const display = buildDisplayMessages(history, drafts, ["assistant-1", "reply-2"]);
  assert.deepEqual(
    display.map((message) => [message.id, message.role, message.text, message.streaming]),
    [
      ["user-1", "user", "分析一下", false],
      ["assistant-1", "assistant", "正在分析中", true],
      ["reply-2", "assistant", "完整结论", false],
    ],
  );
});

test("buildDisplayMessages drops a finished draft already persisted by text", () => {
  const history = normalizeThreadMessages([
    { id: "user-1", role: "user", content: "hi" },
    { id: "server-reply", role: "assistant", content: "你好" },
  ]);
  const display = buildDisplayMessages(
    history,
    { "draft-reply": draft("draft-reply", "你好", true) },
    ["draft-reply"],
  );
  assert.deepEqual(
    display.map((message) => message.id),
    ["user-1", "server-reply"],
  );
});

test("titleFromText strips hidden selection lines and truncates long prompts", () => {
  assert.equal(titleFromText("茅台未来走势\n\nAttached documents:\n- a.pdf"), "茅台未来走势");
  assert.equal(titleFromText("看看这个\n\nSelected skills: 简报 (skill ID: brief)"), "看看这个");
  const long = titleFromText("一二三四五六七八九十一二三四五六七八九十一二三四五六");
  assert.equal(long, "一二三四五六七八九十一二三四五六七八九十一二三四…");
});
