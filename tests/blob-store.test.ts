import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalBlobStore, SupabaseBlobStore } from "../apps/server/src/blob-store.ts";

test("uploads store a long cache lifetime unless the object is overwritten", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lingwu-blobs-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls: { url: string; init?: RequestInit }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  const store = new SupabaseBlobStore(
    "https://example.supabase.co",
    "service-role-key",
    new LocalBlobStore(directory),
  );
  await store.put("files/example.pdf", new Uint8Array([1, 2, 3]));
  await store.put("desktop-screens/latest.jpg", new Uint8Array([4]), { cacheControl: "no-store" });

  const uploads = calls.filter((call) => call.url.includes("/storage/v1/object/"));
  assert.equal(uploads.length, 2);
  assert.equal(
    new Headers(uploads[0]?.init?.headers).get("cache-control"),
    "max-age=31536000",
    "immutable file ids get a long cache lifetime",
  );
  assert.equal(
    new Headers(uploads[1]?.init?.headers).get("cache-control"),
    "no-store",
    "callers can keep overwritten objects out of caches",
  );
});
