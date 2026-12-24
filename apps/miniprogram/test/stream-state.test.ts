import assert from "node:assert/strict";
import { test } from "node:test";
import type { SseMessage } from "../src/lib/sse.ts";
import {
  applyControlMessage,
  applyEnvelope,
  chooseAssistantText,
  initialStreamState,
  type StreamEnvelope,
  type StreamRun,
} from "../src/lib/stream-state.ts";

function envelope(
  seq: number,
  type: string,
  extra: Record<string, unknown> = {},
  runId = "run-1",
): StreamEnvelope {
  return {
    threadId: "thread-1",
    seq,
    ts: `2026-12-24T02:00:0${seq}.000Z`,
    runId,
    event: { type, ...extra },
  };
}

function readyMessage(data: Record<string, unknown>): SseMessage {
  return { event: "ready", data: JSON.stringify(data) };
}

function readyRun(status: StreamRun["status"], runId = "run-1"): StreamRun {
  return {
    runId,
    status,
    startedAt: "2026-12-24T02:00:00.000Z",
    updatedAt: "2026-12-24T02:00:01.000Z",
  };
}

test("text deltas accumulate, duplicates are ignored and RUN_FINISHED ends the run", () => {
  let state = initialStreamState();
  state = applyEnvelope(state, envelope(1, "RUN_STARTED"));
  state = applyEnvelope(state, envelope(2, "TEXT_MESSAGE_START", { messageId: "message-1" }));
  state = applyEnvelope(
    state,
    envelope(3, "TEXT_MESSAGE_CONTENT", { messageId: "message-1", delta: "Hel" }),
  );
  const duplicate = applyEnvelope(
    state,
    envelope(3, "TEXT_MESSAGE_CONTENT", { messageId: "message-1", delta: "XXX" }),
  );
  assert.equal(duplicate, state);
  state = applyEnvelope(
    state,
    envelope(4, "TEXT_MESSAGE_CONTENT", { messageId: "message-1", delta: "lo" }),
  );
  state = applyEnvelope(state, envelope(5, "TEXT_MESSAGE_END", { messageId: "message-1" }));
  state = applyEnvelope(state, envelope(6, "RUN_FINISHED"));

  assert.equal(state.drafts["message-1"].text, "Hello");
  assert.equal(state.drafts["message-1"].done, true);
  assert.equal(state.drafts["message-1"].at, "2026-12-24T02:00:02.000Z");
  assert.equal(state.activeRunId, null);
  assert.equal(state.phase, "live");
  assert.deepEqual(state.runEnded, { runId: "run-1", status: "finished" });
});

test("RUN_ERROR records runEnded and marks drafts done without poisoning the stream phase", () => {
  let state = initialStreamState();
  state = applyEnvelope(state, envelope(1, "RUN_STARTED"));
  state = applyEnvelope(state, envelope(2, "TEXT_MESSAGE_START", { messageId: "m1" }));
  state = applyEnvelope(state, envelope(3, "RUN_ERROR", { message: "模型超时" }));
  assert.equal(state.drafts.m1.done, true);
  assert.equal(state.activeRunId, null);
  assert.equal(state.phase, "live");
  assert.deepEqual(state.runEnded, { runId: "run-1", status: "error", message: "模型超时" });
});

test("a sequence gap flags resync and keeps the last applied cursor", () => {
  let state = initialStreamState();
  state = applyEnvelope(state, envelope(1, "RUN_STARTED"));
  state = applyEnvelope(state, envelope(3, "RUN_FINISHED"));
  assert.equal(state.resync, true);
  assert.equal(state.lastEventId, 1);
  assert.equal(state.gaps, 1);
  assert.equal(state.activeRunId, "run-1");
});

test("a ready frame with reset discards local drafts and adopts the active run", () => {
  let state = initialStreamState();
  state = applyEnvelope(state, envelope(1, "RUN_STARTED"));
  state = applyEnvelope(state, envelope(2, "TEXT_MESSAGE_START", { messageId: "old-draft" }));
  state = applyControlMessage(
    state,
    readyMessage({
      protocol: 1,
      threadId: "thread-1",
      reset: true,
      replayFrom: 10,
      active: true,
      lastEventId: 12,
      oldestEventId: 10,
      eventCount: 20,
      run: readyRun("running", "run-2"),
    }),
  );
  assert.deepEqual(state.drafts, {});
  assert.equal(state.order.length, 0);
  assert.equal(state.lastEventId, null);
  assert.equal(state.activeRunId, "run-2");
  assert.equal(state.phase, "live");
  assert.equal(state.resync, false);
});

test("a ready frame reporting no active run clears stale activeRunId", () => {
  let state = initialStreamState();
  state = applyEnvelope(state, envelope(1, "RUN_STARTED"));
  state = applyControlMessage(
    state,
    readyMessage({
      protocol: 1,
      threadId: "thread-1",
      reset: false,
      replayFrom: 0,
      active: false,
      lastEventId: 1,
      oldestEventId: 1,
      eventCount: 1,
      run: null,
    }),
  );
  assert.equal(state.activeRunId, null);
  assert.equal(state.phase, "live");
});

test("a ready frame reporting a finished run exposes runEnded for the caller", () => {
  let state = initialStreamState();
  state = applyEnvelope(state, envelope(1, "RUN_STARTED"));
  state = applyEnvelope(state, envelope(2, "TEXT_MESSAGE_START", { messageId: "m1" }));
  state = applyControlMessage(
    state,
    readyMessage({
      protocol: 1,
      threadId: "thread-1",
      reset: false,
      replayFrom: 1,
      active: false,
      lastEventId: 3,
      oldestEventId: 1,
      eventCount: 3,
      run: readyRun("finished", "run-1"),
    }),
  );
  assert.equal(state.activeRunId, null);
  assert.equal(state.drafts.m1.done, true);
  assert.deepEqual(state.runEnded, { runId: "run-1", status: "finished" });
  const reset = applyControlMessage(
    initialStreamState(),
    readyMessage({
      protocol: 1,
      threadId: "thread-1",
      reset: true,
      replayFrom: 1,
      active: false,
      lastEventId: 3,
      oldestEventId: 1,
      eventCount: 3,
      run: readyRun("finished", "run-9"),
    }),
  );
  assert.deepEqual(reset.runEnded, { runId: "run-9", status: "finished" });
});

test("a new RUN_STARTED clears the previous runEnded", () => {
  let state = initialStreamState();
  state = applyEnvelope(state, envelope(1, "RUN_STARTED"));
  state = applyEnvelope(state, envelope(2, "RUN_FINISHED"));
  state = applyEnvelope(state, envelope(3, "RUN_STARTED", {}, "run-2"));
  assert.equal(state.runEnded, undefined);
  assert.equal(state.activeRunId, "run-2");
});

test("stream_error falls back to a readable Chinese message when the body is missing", () => {
  const state = applyControlMessage(initialStreamState(), {
    event: "stream_error",
    data: "{}",
  });
  assert.equal(state.phase, "error");
  assert.equal(state.error, "实时回复通道暂时不可用，请稍后重试。");
});

test("chooseAssistantText prefers the intact longer copy when one is a subsequence", () => {
  const saved = "**结论**：继续观察";
  const ledger = "**结论**：继续观察后续量能";
  assert.equal(chooseAssistantText(saved, { text: ledger, done: true }).text, ledger);
  assert.deepEqual(chooseAssistantText(ledger, { text: saved, done: true }), {
    text: ledger,
    savedFallback: true,
  });
  assert.equal(chooseAssistantText("", { text: "流式内容", done: false }).text, "流式内容");
  assert.equal(chooseAssistantText("已保存", undefined).text, "已保存");
});
