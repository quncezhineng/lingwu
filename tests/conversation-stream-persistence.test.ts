import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { URL } from "node:url";
import type { BaseEvent } from "@ag-ui/core";
import { EventType } from "@ag-ui/core";
import { PGlite } from "@electric-sql/pglite";
import { applySchema, createStore, type Store } from "../apps/server/src/db.ts";
import { ConversationStream, type StreamEnvelope } from "../apps/server/src/engine/stream.ts";

const OWNER = "owner-1";
const THREAD = "thread-1";

function runStarted(runId = "run-1"): BaseEvent {
  return { type: EventType.RUN_STARTED, threadId: THREAD, runId } as BaseEvent;
}

function chunk(delta: string, messageId = "message-1"): BaseEvent {
  return { type: EventType.TEXT_MESSAGE_CHUNK, messageId, delta } as BaseEvent;
}

function runFinished(runId = "run-1"): BaseEvent {
  return { type: EventType.RUN_FINISHED, threadId: THREAD, runId } as BaseEvent;
}

async function publishAll(stream: ConversationStream, events: BaseEvent[], runId = "run-1") {
  for (const event of events) await stream.publish(OWNER, THREAD, runId, event);
}

async function replay(stream: ConversationStream, after: number | null) {
  const events: StreamEnvelope[] = [];
  let reset = false;
  const attachment = await stream.attach(OWNER, THREAD, after, {
    onReady(_status, nextReset) {
      reset = nextReset;
    },
    onEvent(envelope) {
      events.push(envelope);
    },
  });
  attachment.unsubscribe();
  return { seqs: events.map((item) => item.seq), events, reset };
}

/** Let the `flushMs: 0` timers and their writes settle without calling `close()`. */
async function settle() {
  for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

test("a legacy snapshot row replays unchanged and moves into the event table on the next write", async () => {
  const db = await createStore();
  const at = (second: number) => new Date(Date.UTC(2026, 11, 1, 8, 0, second)).toISOString();
  const legacyEvents = [
    { seq: 1, ts: at(1), runId: "run-1", event: runStarted() },
    { seq: 2, ts: at(2), runId: "run-1", event: chunk("旧") },
    { seq: 3, ts: at(3), runId: "run-1", event: chunk("快照") },
    { seq: 4, ts: at(4), runId: "run-1", event: runFinished() },
  ];
  await db.put(OWNER, "conversation-streams", {
    id: THREAD,
    seq: 4,
    oldestSeq: 1,
    events: legacyEvents,
    run: { runId: "run-1", status: "finished", startedAt: at(1), updatedAt: at(4) },
    times: { "question-1": at(0) },
    updatedAt: at(4),
  });

  const first = new ConversationStream(db, { flushMs: 0 });
  const status = await first.status(OWNER, THREAD);
  assert.equal(status.lastEventId, 4);
  assert.equal(status.run?.status, "finished");
  assert.deepEqual((await replay(first, 2)).seqs, [3, 4]);
  assert.deepEqual(await first.messageTimes(OWNER, THREAD), {
    "question-1": at(0),
    "message-1": at(2),
  });
  assert.equal((await first.rebuiltMessages(OWNER, THREAD))[0]?.text, "旧快照");
  // Reading alone must not rewrite anything.
  assert.equal((await db.readStreamEvents(OWNER, THREAD, 100)).length, 0);

  await publishAll(first, [runStarted("run-2"), chunk("新", "message-2")], "run-2");
  await first.close();

  const meta = await db.get<Record<string, unknown>>(OWNER, "conversation-streams", THREAD);
  assert.equal(meta?.events, undefined, "the metadata row no longer carries the event array");
  assert.equal(meta?.seq, 6);
  const rows = await db.readStreamEvents<{ seq: number; ts: string }>(OWNER, THREAD, 100);
  assert.deepEqual(
    rows.map((row) => row.seq),
    [1, 2, 3, 4, 5, 6],
  );
  assert.equal(rows[1]?.ts, at(2), "timestamps round-trip as the original ISO text");

  const second = new ConversationStream(db, { flushMs: 0 });
  const reloaded = await replay(second, 0);
  assert.deepEqual(reloaded.seqs, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(reloaded.events[2]?.event, chunk("快照"));
  assert.equal((await second.status(OWNER, THREAD)).run?.runId, "run-2");
  assert.equal((await second.messageTimes(OWNER, THREAD))["question-1"], at(0));
  await second.close();
  await db.close();
});

test("a process that dies mid-turn resumes the missing suffix and rebuilds the reply", async () => {
  const db = await createStore();
  const first = new ConversationStream(db, { flushMs: 0 });
  await first.noteMessage(OWNER, THREAD, "question-1");
  await publishAll(first, [runStarted(), chunk("断线"), chunk("续看")]);
  await settle();
  const times = await first.messageTimes(OWNER, THREAD);
  // No close(): simulate a crash after the last debounced flush.

  const second = new ConversationStream(db, { flushMs: 0 });
  const status = await second.status(OWNER, THREAD);
  assert.equal(status.active, true);
  assert.equal(status.lastEventId, 3);
  const resumed = await replay(second, 1);
  assert.equal(resumed.reset, false);
  assert.deepEqual(resumed.seqs, [2, 3]);
  // A fresh page follows the active run from its first event.
  assert.deepEqual((await replay(second, null)).seqs, [1, 2, 3]);
  assert.deepEqual(await second.messageTimes(OWNER, THREAD), times);
  assert.equal((await second.rebuiltMessages(OWNER, THREAD))[0]?.text, "断线续看");

  const next = await second.publish(OWNER, THREAD, "run-1", runFinished());
  assert.equal(next.seq, 4);
  await second.close();

  const third = new ConversationStream(db, { flushMs: 0 });
  assert.equal((await third.status(OWNER, THREAD)).run?.status, "finished");
  assert.deepEqual((await replay(third, 0)).seqs, [1, 2, 3, 4]);
  await third.close();
  await db.close();
});

test("a run that finished after the last metadata write is recovered from its events", async () => {
  const db = await createStore();
  let failMeta = false;
  const flaky = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "put")
        return async (...args: Parameters<Store["put"]>) => {
          if (failMeta) throw new Error("metadata write lost");
          return target.put(...args);
        };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Store;
  const first = new ConversationStream(flaky, { flushMs: 0 });
  await publishAll(first, [runStarted(), chunk("a")]);
  await settle();
  failMeta = true;
  await publishAll(first, [chunk("b"), runFinished()]);
  await settle();

  const meta = await db.get<{ run: { status: string } }>(OWNER, "conversation-streams", THREAD);
  assert.equal(meta?.run.status, "running", "the metadata row is stale on purpose");

  const second = new ConversationStream(db, { flushMs: 0 });
  const status = await second.status(OWNER, THREAD);
  assert.equal(status.active, false);
  assert.equal(status.run?.status, "finished");
  assert.equal(status.lastEventId, 4);
  await second.close();
  await db.close();
});

test("a stale running run is still marked failed after a reload from event rows", async () => {
  const db = await createStore();
  const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await db.put(OWNER, "conversation-streams", {
    id: THREAD,
    seq: 1,
    oldestSeq: 1,
    run: { runId: "run-1", status: "running", startedAt: old, updatedAt: old },
    times: {},
    updatedAt: old,
  });
  await db.appendStreamEvents(OWNER, THREAD, [
    { seq: 1, ts: old, runId: "run-1", event: runStarted() },
    { seq: 2, ts: old, runId: "run-1", event: chunk("x") },
  ]);
  const stream = new ConversationStream(db, { flushMs: 0 });
  const status = await stream.status(OWNER, THREAD);
  assert.equal(status.run?.status, "error");
  assert.equal(status.active, false);
  assert.equal(status.lastEventId, 2);
  await stream.close();
  await db.close();
});

test("rows that slide out of the retained window are deleted in batches", async () => {
  const db = await createStore();
  const stream = new ConversationStream(db, { flushMs: 0, maxEvents: 10 });
  for (let index = 0; index < 450; index += 1) {
    await stream.publish(OWNER, THREAD, "run-1", chunk(String(index)));
    if (index % 25 === 0) await settle();
  }
  await settle();
  const live = (await db.readStreamEvents(OWNER, THREAD, 10_000)).length;
  assert.ok(live <= 10 + 200 + 25, `expected a bounded table, saw ${live} rows`);
  await stream.close();
  const rows = await db.readStreamEvents<{ seq: number }>(OWNER, THREAD, 10_000);
  assert.deepEqual(
    rows.map((row) => row.seq),
    Array.from({ length: 10 }, (_, index) => 441 + index),
  );

  const reloaded = new ConversationStream(db, { flushMs: 0, maxEvents: 10 });
  assert.deepEqual((await replay(reloaded, 445)).seqs, [446, 447, 448, 449, 450]);
  await reloaded.close();
  await db.close();
});

test("each flush writes only the new events and the metadata row only on run or message changes", async () => {
  const db = await createStore();
  let putCalls = 0;
  let putBytes = 0;
  let appendBytes = 0;
  const counting = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "put")
        return async (...args: Parameters<Store["put"]>) => {
          putCalls += 1;
          putBytes += Buffer.byteLength(JSON.stringify(args[2]));
          return target.put(...args);
        };
      if (property === "appendStreamEvents")
        return async (...args: Parameters<Store["appendStreamEvents"]>) => {
          appendBytes += Buffer.byteLength(JSON.stringify(args[2]));
          return target.appendStreamEvents(...args);
        };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Store;
  const stream = new ConversationStream(counting, { flushMs: 0 });
  const events = [runStarted(), ...Array.from({ length: 600 }, () => chunk("字")), runFinished()];
  let eventBytes = 0;
  for (const [index, event] of events.entries()) {
    const envelope = await stream.publish(OWNER, THREAD, "run-1", event);
    const { threadId: _threadId, ...stored } = envelope;
    eventBytes += Buffer.byteLength(JSON.stringify(stored));
    if (index % 10 === 0) await settle();
  }
  await stream.close();
  // RUN_STARTED, the first sight of message-1 and RUN_FINISHED: a handful of rows.
  assert.ok(putCalls <= 4, `metadata row rewritten ${putCalls} times`);
  assert.ok(putBytes < 2_000);
  // Every event is written once (plus the JSON array punctuation).
  assert.ok(appendBytes < eventBytes * 1.05, `${appendBytes} bytes for ${eventBytes}`);
  await db.close();
});

test("the 0005 Supabase migration matches the startup schema and enables RLS", async () => {
  const sql = await readFile(
    new URL("../supabase/migrations/0005_conversation_stream_events.sql", import.meta.url),
    "utf8",
  );
  const db = new PGlite();
  try {
    await db.exec(sql);
    // The server's own CREATE TABLE IF NOT EXISTS must be a no-op on a migrated database.
    await applySchema((statement) => db.query(statement));
    const columns = await db.query<{ column_name: string; data_type: string }>(
      "SELECT column_name, data_type FROM information_schema.columns WHERE table_name='conversation_stream_events' ORDER BY ordinal_position",
    );
    assert.deepEqual(
      columns.rows.map((row) => `${row.column_name}:${row.data_type}`),
      ["owner:text", "thread_id:text", "seq:bigint", "ts:text", "run_id:text", "event:jsonb"],
    );
    const rls = await db.query<{ relrowsecurity: boolean }>(
      "SELECT relrowsecurity FROM pg_class WHERE relname='conversation_stream_events'",
    );
    assert.equal(rls.rows[0]?.relrowsecurity, true);
  } finally {
    await db.close();
  }
});
