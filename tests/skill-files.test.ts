import assert from "node:assert/strict";
import test from "node:test";
import type { BlobStore } from "../apps/server/src/blob-store.ts";
import type { Store } from "../apps/server/src/db.ts";
import { installedSkillViews, readInstalledSkill } from "../apps/server/src/engine/bot-skills.ts";
import {
  builtinSkillFiles,
  MAX_SKILL_FILES,
  normalizeSkillPath,
  readSkillFile,
} from "../apps/server/src/engine/skill-files.ts";

// T23：技能文件清单与 read_skill_file（设计 §18.3、§18.4）。

/** 读官方技能不需要 BlobStore，这里给个不会命中的桩。 */
const noBlobs: BlobStore = {
  put: async () => {},
  create: async () => true,
  get: async () => null,
  remove: async () => {},
};

/** 只需要 get 的最小 db 桩；readSkillFile 的 db 形参仅用于签名一致。 */
const dbStub = { get: async <T>() => null as T };
const db = dbStub as unknown as Store;

const spaceDb = (space: unknown) => ({ get: async <T>() => space as T });

test("a built-in skill lists its reference and script files", () => {
  const files = builtinSkillFiles("ib-check-deck");
  const paths = files.map((file) => file.path);
  assert.ok(paths.includes("references/ib-terminology.md"));
  assert.ok(paths.includes("scripts/extract_numbers.py"));
  assert.equal(files.find((file) => file.path === "scripts/extract_numbers.py")?.kind, "script");
  assert.equal(
    files.find((file) => file.path === "references/ib-terminology.md")?.kind,
    "reference",
  );
  assert.ok(files.length <= MAX_SKILL_FILES);
});

test("a nested skill id maps to a slash folder and marks non-text files as asset", () => {
  const files = builtinSkillFiles("r9hub--fund-active-research");
  const asset = files.find((file) => file.path === "assets/report_template.docx");
  assert.equal(asset?.kind, "asset");
});

test("skill paths are normalized and traversal is rejected", () => {
  assert.equal(normalizeSkillPath("references/ib-terminology.md"), "references/ib-terminology.md");
  assert.equal(normalizeSkillPath("./references/x.md"), "references/x.md");
  assert.equal(normalizeSkillPath("../secrets.md"), null);
  assert.equal(normalizeSkillPath("references/../../etc/passwd"), null);
  assert.equal(normalizeSkillPath("/etc/passwd"), null);
  assert.equal(normalizeSkillPath("references\\x.md"), null);
  assert.equal(normalizeSkillPath(""), null);
});

test("use_skill exposes the file list and truncation flag", async () => {
  const space = { agents: [{ threadId: "t", installedSkills: ["ib-check-deck"] }] };
  const view = installedSkillViews(space, "t");
  const body = view.bodies.get("ib-check-deck");
  assert.ok(body);
  assert.ok(body.files.some((file) => file.path === "scripts/extract_numbers.py"));
  assert.equal(body.truncated, false);

  const found = await readInstalledSkill(spaceDb(space), "owner", "t", "ib-check-deck");
  if ("error" in found) assert.fail("expected the installed skill");
  assert.ok(found.files.some((file) => file.path === "references/ib-terminology.md"));
  assert.equal(found.truncated, false);
});

test("an over-long SKILL.md is truncated and flagged", async () => {
  const space = { agents: [{ threadId: "t", installedSkills: ["dcf-model"] }] };
  const found = await readInstalledSkill(spaceDb(space), "owner", "t", "dcf-model");
  if ("error" in found) assert.fail("expected the installed skill");
  assert.equal(found.truncated, true);
  assert.ok(found.body.length <= 16_000);
});

test("read_skill_file returns the text of a skill file", async () => {
  const result = await readSkillFile({
    db,
    blobs: noBlobs,
    space: null,
    skillId: "ib-check-deck",
    path: "references/ib-terminology.md",
  });
  if ("error" in result) assert.fail("expected file text");
  assert.equal(result.path, "references/ib-terminology.md");
  assert.ok(result.text.length > 0);
});

test("read_skill_file rejects traversal, absolute paths, unknown files, and assets", async () => {
  const base = { db, blobs: noBlobs, space: null, skillId: "ib-check-deck" };
  assert.ok("error" in (await readSkillFile({ ...base, path: "../SKILL.md" })));
  assert.ok("error" in (await readSkillFile({ ...base, path: "/etc/passwd" })));
  assert.ok("error" in (await readSkillFile({ ...base, path: "references/missing.md" })));
  const asset = await readSkillFile({
    ...base,
    skillId: "r9hub--fund-active-research",
    path: "assets/report_template.docx",
  });
  assert.ok("error" in asset);
});

test("read_skill_file continues a long SKILL.md from an offset", async () => {
  const first = await readSkillFile({
    db,
    blobs: noBlobs,
    space: null,
    skillId: "dcf-model",
    path: "SKILL.md",
  });
  if ("error" in first) assert.fail("expected the SKILL.md text");
  assert.equal(first.text.length, 8_000);
  assert.ok(typeof first.nextOffset === "number");
  const next = await readSkillFile({
    db,
    blobs: noBlobs,
    space: null,
    skillId: "dcf-model",
    path: "SKILL.md",
    offset: first.nextOffset,
  });
  if ("error" in next) assert.fail("expected continued text");
  assert.ok(next.text.length > 0);
  assert.notEqual(next.text, first.text);
});

test("an account skill file is read from the blob store by sha", async () => {
  const sha = "test-sha-1";
  const content = "账户技能的参考文件内容";
  const bytes = new TextEncoder().encode(content) as Uint8Array<ArrayBuffer>;
  const blobs: BlobStore = {
    ...noBlobs,
    get: async (key) => (key === `skill-files/${sha}` ? bytes : null),
  };
  const space = {
    skillLibrary: [
      {
        id: "lib-pack",
        name: "包",
        purpose: "p",
        instructions: "i",
        outputFormat: "o",
        files: [
          {
            path: "references/notes.md",
            size: bytes.length,
            kind: "reference" as const,
            mime: "text/markdown",
            sha256: sha,
          },
        ],
      },
    ],
  };
  const result = await readSkillFile({
    db,
    blobs,
    space,
    skillId: "lib-pack",
    path: "references/notes.md",
  });
  if ("error" in result) assert.fail("expected the account skill text");
  assert.equal(result.text, content);
});
