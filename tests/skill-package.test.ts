import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import type { BlobStore } from "../apps/server/src/blob-store.ts";
import type { Store } from "../apps/server/src/db.ts";
import { readSkillFile } from "../apps/server/src/engine/skill-files.ts";
import { extractSkillPackage } from "../apps/server/src/engine/skill-package.ts";
import { AppError } from "../apps/server/src/errors.ts";

// T24：技能包（zip）解压、入库与文件可读（设计 §18.3、§18.6）。

/** 读技能文件只需要 db 里能取到 space；这里给个返回 null 的桩。 */
const db = { get: async <T>() => null as T } as unknown as Store;

/** 内存 BlobStore：`create` 去重语义与真实实现一致（已存在返回 false）。 */
function memoryBlobs() {
  const objects = new Map<string, Uint8Array>();
  const blobs: BlobStore = {
    put: async (key, bytes) => {
      objects.set(key, bytes);
    },
    create: async (key, bytes) => {
      if (objects.has(key)) return false;
      objects.set(key, bytes);
      return true;
    },
    get: async (key) => (objects.get(key) as Uint8Array<ArrayBuffer> | undefined) ?? null,
    remove: async (key) => {
      objects.delete(key);
    },
  };
  return { blobs, objects };
}

const SKILL_MD =
  "---\nname_zh: 分红校验\ndescription_zh: 核对分红数据\n---\n\n# 分红校验\n\n第一步，读 references/a.md。\n";

function packageBytes(entries: Record<string, Uint8Array>): Uint8Array {
  return zipSync(entries);
}

/** 断言抛出的是带指定 HTTP 状态码的 AppError。 */
async function assertStatus(action: () => Promise<unknown>, status: number): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof AppError, `expected AppError, got ${String(error)}`);
    assert.equal(error.status, status);
    return true;
  });
}

test("a skill package is unzipped, stored by sha, and parsed", async () => {
  const { blobs, objects } = memoryBlobs();
  const bytes = packageBytes({
    "SKILL.md": strToU8(SKILL_MD),
    "references/a.md": strToU8("# 参考\n内容"),
    "scripts/b.py": strToU8("print('hi')"),
  });

  const first = await extractSkillPackage({ bytes, blobs });
  assert.equal(first.name, "分红校验");
  assert.equal(first.purpose, "核对分红数据");
  assert.ok(first.instructions.includes("第一步"));
  assert.deepEqual(
    first.files.map((file) => file.path),
    ["SKILL.md", "references/a.md", "scripts/b.py"],
  );
  assert.equal(first.files.find((file) => file.path === "scripts/b.py")?.kind, "script");
  assert.equal(first.files.find((file) => file.path === "references/a.md")?.kind, "reference");
  for (const file of first.files) assert.match(file.sha256 ?? "", /^[a-f0-9]{64}$/);
  assert.equal(objects.size, 3);

  // 相同内容再传一次：内容寻址，不重复写字节。
  const writes = objects.size;
  const second = await extractSkillPackage({ bytes, blobs });
  assert.equal(objects.size, writes);
  assert.deepEqual(second.files, first.files);
});

test("a package file is readable through read_skill_file afterwards", async () => {
  const { blobs } = memoryBlobs();
  const bytes = packageBytes({
    "SKILL.md": strToU8(SKILL_MD),
    "references/a.md": strToU8("参考全文"),
  });
  const pkg = await extractSkillPackage({ bytes, blobs });
  const space = {
    skillLibrary: [
      {
        id: "pkg-1",
        name: pkg.name,
        purpose: pkg.purpose,
        instructions: pkg.instructions,
        outputFormat: pkg.outputFormat,
        files: pkg.files,
      },
    ],
  };
  const result = await readSkillFile({
    db,
    blobs,
    space,
    skillId: "pkg-1",
    path: "references/a.md",
  });
  if ("error" in result) assert.fail("expected the packaged file text");
  assert.equal(result.text, "参考全文");
});

test("a nested skill folder is accepted and paths are made relative", async () => {
  const { blobs } = memoryBlobs();
  const bytes = packageBytes({
    "my-skill/SKILL.md": strToU8("# 我的技能\n\n做点事。"),
    "my-skill/references/a.md": strToU8("参考"),
  });
  const pkg = await extractSkillPackage({ bytes, blobs });
  assert.equal(pkg.name, "我的技能");
  assert.deepEqual(
    pkg.files.map((file) => file.path),
    ["SKILL.md", "references/a.md"],
  );
});

test("hidden files, .env files, and __MACOSX are ignored", async () => {
  const { blobs } = memoryBlobs();
  const bytes = packageBytes({
    "SKILL.md": strToU8(SKILL_MD),
    ".env": strToU8("SECRET=1"),
    ".hidden/references.md": strToU8("x"),
    "__MACOSX/._SKILL.md": strToU8("junk"),
    "references/ok.md": strToU8("ok"),
  });
  const pkg = await extractSkillPackage({ bytes, blobs });
  assert.deepEqual(
    pkg.files.map((file) => file.path),
    ["SKILL.md", "references/ok.md"],
  );
});

test("a traversal, absolute, or backslash path is rejected", async () => {
  for (const path of ["../evil.md", "/etc/passwd", "references\\a.md"]) {
    const { blobs } = memoryBlobs();
    const bytes = packageBytes({ "SKILL.md": strToU8(SKILL_MD), [path]: strToU8("bad") });
    await assertStatus(() => extractSkillPackage({ bytes, blobs }), 400);
  }
});

test("a package without SKILL.md is rejected", async () => {
  const { blobs } = memoryBlobs();
  const bytes = packageBytes({ "references/a.md": strToU8("no skill") });
  await assertStatus(() => extractSkillPackage({ bytes, blobs }), 400);
});

test("more than one candidate SKILL.md is rejected", async () => {
  const { blobs } = memoryBlobs();
  const bytes = packageBytes({
    "one/SKILL.md": strToU8(SKILL_MD),
    "two/SKILL.md": strToU8(SKILL_MD),
  });
  await assertStatus(() => extractSkillPackage({ bytes, blobs }), 400);
});

test("an oversized single file is rejected", async () => {
  const { blobs } = memoryBlobs();
  const bytes = packageBytes({
    "SKILL.md": strToU8(SKILL_MD),
    "references/big.md": new Uint8Array(1024 * 1024 + 1),
  });
  await assertStatus(() => extractSkillPackage({ bytes, blobs }), 413);
});

test("a non-zip payload is rejected", async () => {
  const { blobs } = memoryBlobs();
  await assertStatus(
    () => extractSkillPackage({ bytes: new TextEncoder().encode("not a zip"), blobs }),
    400,
  );
});
