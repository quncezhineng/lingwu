import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { URL } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const migration = (name: string) =>
  readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8");

// Mirrors Supabase's API roles: anon/authenticated are subject to RLS and table grants,
// service_role bypasses RLS and holds table privileges by default.
async function supabaseLike() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  `);
  await db.exec(await migration("0002_shares.sql"));
  await db.exec(`
    grant all on public.lingwu_shares to service_role;
    insert into public.lingwu_shares (id, owner, question, answer)
    values ('shareAAAAAAAAAA1', 'owner-a', 'q1', 'a1'), ('shareBBBBBBBBBB2', 'owner-b', 'q2', 'a2');
  `);
  return db;
}

async function rowsAs(db: PGlite, role: string, sql: string) {
  await db.exec(`set role ${role}`);
  try {
    return (await db.query<{ id: string }>(sql)).rows;
  } finally {
    await db.exec("reset role");
  }
}

test("0002 alone lets the public anon role list every share", async () => {
  const db = await supabaseLike();
  try {
    assert.equal((await rowsAs(db, "anon", "select id from public.lingwu_shares")).length, 2);
  } finally {
    await db.close();
  }
});

test("0004 stops anon and authenticated from reading shares; service_role still reads by id", async () => {
  const db = await supabaseLike();
  try {
    await db.exec(await migration("0004_shares_private.sql"));
    for (const role of ["anon", "authenticated"]) {
      await assert.rejects(
        rowsAs(db, role, "select id from public.lingwu_shares"),
        /permission denied/,
        role,
      );
      await assert.rejects(
        rowsAs(db, role, "select id from public.lingwu_shares where id = 'shareAAAAAAAAAA1'"),
        /permission denied/,
        role,
      );
      await assert.rejects(
        rowsAs(
          db,
          role,
          "insert into public.lingwu_shares (id, owner, answer) values ('x', 'y', 'z') returning id",
        ),
        /permission denied/,
        role,
      );
    }
    assert.deepEqual(
      await rowsAs(
        db,
        "service_role",
        "select id from public.lingwu_shares where id = 'shareAAAAAAAAAA1'",
      ),
      [{ id: "shareAAAAAAAAAA1" }],
    );
    const policies = await db.query("select 1 from pg_policies where tablename = 'lingwu_shares'");
    assert.equal(policies.rows.length, 0);
    // Re-running the migration must be safe.
    await db.exec(await migration("0004_shares_private.sql"));
  } finally {
    await db.close();
  }
});

test("0006 adds a segments column with an empty-array default and stays re-runnable", async () => {
  const db = await supabaseLike();
  try {
    await db.exec(await migration("0004_shares_private.sql"));
    await db.exec(await migration("0006_share_segments.sql"));
    // `add column if not exists` makes re-running safe.
    await db.exec(await migration("0006_share_segments.sql"));

    // Rows written before the migration default to an empty array.
    const defaults = await db.query<{ segments: unknown }>(
      "select segments from public.lingwu_shares where id = 'shareAAAAAAAAAA1'",
    );
    assert.deepEqual(defaults.rows[0]?.segments, []);

    // service_role persists the selected blocks as jsonb.
    await db.exec(`
      insert into public.lingwu_shares (id, owner, answer, segments)
      values ('shareCCCCCCCCCC3', 'owner-c', 'a3',
        '[{"kind":"question","text":"q"},{"kind":"answer","text":"a"}]'::jsonb)
    `);
    const stored = await db.query<{ segments: Array<{ kind: string; text: string }> }>(
      "select segments from public.lingwu_shares where id = 'shareCCCCCCCCCC3'",
    );
    assert.deepEqual(stored.rows[0]?.segments, [
      { kind: "question", text: "q" },
      { kind: "answer", text: "a" },
    ]);

    // 0006 must not loosen the 0004 lockdown.
    await assert.rejects(
      rowsAs(db, "anon", "select id from public.lingwu_shares"),
      /permission denied/,
    );
  } finally {
    await db.close();
  }
});
