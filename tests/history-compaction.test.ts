import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { RunAgentInput } from "@ag-ui/core";
import { createStore, type Store } from "../apps/server/src/db.ts";
import {
  COMPACTION_KIND,
  compactThreadHistory,
  estimateTokens,
  historyNote,
  planCompaction,
  type ThreadCompaction,
} from "../apps/server/src/engine/history-compaction.ts";
import type { ResolvedModel } from "../apps/server/src/model-settings.ts";
import { modelFixture } from "./helpers/model.ts";

const OWNER = "owner-compaction";
type Messages = RunAgentInput["messages"];

/** 一个没有真实凭据的模型解析结果：只用于不该触发模型调用的路径。 */
const UNCONFIGURED: ResolvedModel = {
  model: "openai/unconfigured",
  configured: false,
  source: "none",
};

async function withDb(t: TestContext): Promise<Store> {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-compaction-"));
  const db = await createStore({ dataDir: join(directory, "db") });
  t.after(() => rm(directory, { recursive: true, force: true }));
  return db;
}

/**
 * 造一段「用户提问 + 助手回答」的历史。正文全是 ASCII，单条消息的估算 token 恒为
 * `chars/4 + 4`，便于精确构造触发/保留阈值而不依赖真实模型。
 */
function history(turns: number, chars = 4000): Messages {
  const messages: unknown[] = [];
  for (let index = 0; index < turns; index++) {
    messages.push({ id: `u${index}`, role: "user", content: "x".repeat(chars) });
    messages.push({ id: `a${index}`, role: "assistant", content: "y".repeat(chars) });
  }
  return messages as Messages;
}

test("token 估算：CJK 与 ASCII 分别计价", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("你好世界"), 4);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("你好abcd"), 3);
});

test("压缩切分：未达阈值不动，达阈值时切在用户消息边界", () => {
  const messages = history(10); // 20 条 × 1004 token ≈ 20080

  // 历史 token 低于触发阈值：直接不压缩。
  assert.equal(planCompaction(messages, { triggerTokens: 48_000, keepTokens: 5000 }), null);

  const plan = planCompaction(messages, { triggerTokens: 20_000, keepTokens: 5000 });
  assert.ok(plan);
  // 保留区必须从一条 user 消息开始，压缩区收在它前面一条。
  assert.equal(plan.retained[0]?.role, "user");
  assert.equal(plan.retained[0]?.id, "u7");
  assert.equal(plan.compacted.length, 14);
  assert.equal(plan.compacted.at(-1)?.id, "a6");
});

test("压缩切分：绝不拆散工具调用与它的结果", () => {
  const messages = [
    { id: "u0", role: "user", content: "x".repeat(4000) },
    {
      id: "a0",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "c0",
          type: "function",
          function: { name: "read_calendar", arguments: "{}" },
        },
      ],
    },
    { id: "t0", role: "tool", content: "z".repeat(4000), toolCallId: "c0" },
    { id: "u1", role: "user", content: "x".repeat(4000) },
    { id: "a1", role: "assistant", content: "y".repeat(4000) },
    { id: "u2", role: "user", content: "x".repeat(4000) },
    { id: "a2", role: "assistant", content: "y".repeat(4000) },
    { id: "u3", role: "user", content: "x".repeat(4000) },
    { id: "a3", role: "assistant", content: "y".repeat(4000) },
  ] as unknown as Messages;

  const plan = planCompaction(messages, { triggerTokens: 8000, keepTokens: 3000 });
  assert.ok(plan);
  // 保留区以 user 开头，工具结果不会悬空。
  assert.equal(plan.retained[0]?.role, "user");
  assert.equal(plan.retained[0]?.id, "u2");
  assert.equal(
    plan.retained.some((message) => message.role === "tool"),
    false,
  );
  // 工具调用与结果一起留在压缩区，不会被切开。
  assert.deepEqual(
    plan.compacted.filter((message) => message.role === "tool").map((message) => message.id),
    ["t0"],
  );
  assert.equal(plan.compacted.at(-1)?.id, "a1");
});

test("压缩切分：找不到用户边界时不压缩", () => {
  const assistants = Array.from({ length: 6 }, (_, index) => ({
    id: `a${index}`,
    role: "assistant",
    content: "y".repeat(4000),
  })) as unknown as Messages;
  assert.equal(planCompaction(assistants, { triggerTokens: 8000, keepTokens: 3000 }), null);
});

test("压缩说明：带上覆盖条数并指向长文回读", () => {
  const note = historyNote("毛利率 32.4%。", 14);
  assert.equal(note.includes("毛利率 32.4%。"), true);
  assert.equal(note.includes("14"), true);
  assert.equal(note.includes("read_artifact"), true);
});

test("压缩入口：关闭或未达阈值时原样返回", async (t) => {
  const db = await withDb(t);
  const messages = history(10);

  const disabled = await compactThreadHistory({
    db,
    owner: OWNER,
    threadId: "t-disabled",
    messages,
    model: UNCONFIGURED,
    enabled: false,
    triggerTokens: 20_000,
    keepTokens: 5000,
  });
  assert.equal(disabled.messages, messages);
  assert.equal(disabled.note, "");

  const below = await compactThreadHistory({
    db,
    owner: OWNER,
    threadId: "t-below",
    messages,
    model: UNCONFIGURED,
    enabled: true,
    triggerTokens: 48_000,
    keepTokens: 5000,
  });
  assert.equal(below.messages, messages);
  assert.equal(below.note, "");
});

test("压缩入口：已存摘要覆盖本次区间时复用，不再调用模型", async (t) => {
  const db = await withDb(t);
  const messages = history(10);
  const coveredThroughId = messages.at(-1)?.id;
  assert.ok(coveredThroughId);

  await db.put<ThreadCompaction>(OWNER, COMPACTION_KIND, {
    id: "t-reuse",
    threadId: "t-reuse",
    summary: "更早的结论：毛利率 32.4%，海外订单能见度到明年二季度。",
    coveredThroughId,
    coveredCount: messages.length,
    updatedAt: new Date().toISOString(),
  });

  // 模型未配置：只要走了模型调用就会失败并回退；能拿到保留区说明走的是复用分支。
  const result = await compactThreadHistory({
    db,
    owner: OWNER,
    threadId: "t-reuse",
    messages,
    model: UNCONFIGURED,
    enabled: true,
    triggerTokens: 20_000,
    keepTokens: 5000,
  });
  assert.equal(result.messages[0]?.id, "u7");
  assert.equal(result.messages.length, 6);
  assert.equal(result.note.includes("毛利率 32.4%"), true);
  assert.equal(result.note.includes(String(messages.length)), true);
});

test("压缩入口：摘要失败时降级为不压缩", async (t) => {
  const db = await withDb(t);
  const messages = history(10);
  // 供应商报错：摘要这一步必然失败，压缩必须退回原文而不是丢消息。
  await modelFixture(t, () => undefined, { errorStatus: () => 500 });

  const result = await compactThreadHistory({
    db,
    owner: OWNER,
    threadId: "t-fail",
    messages,
    model: { model: "openai/fixture", configured: true, source: "server" },
    enabled: true,
    triggerTokens: 20_000,
    keepTokens: 5000,
  });
  assert.equal(result.messages, messages);
  assert.equal(result.note, "");
});
