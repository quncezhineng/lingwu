/**
 * 技能包文件清单与按需读取（设计 §18）。
 *
 * 技能可以是一个「包」：除 SKILL.md 之外还带 `references/`、`scripts/` 等子文件。
 * 官方技能的文件直接在仓库 `skills/<id>/…`；账户 / 市场技能包的文件存 BlobStore
 * （键 `skill-files/<sha256>`，内容寻址，T24 起才有数据），元数据在 `skillLibrary[].files`。
 *
 * 本模块只做两件事：
 * - `builtinSkillFiles`：列出官方技能的子文件（缓存），供 `use_skill` 下发给模型；
 * - `readSkillFile`：按需读一份文本子文件（或超长 SKILL.md 的后续片段）。
 *
 * 依赖方向：本模块只依赖 `repo-path`，**不**反向依赖 `bot-skills` 的运行时导出，
 * 避免与 `bot-skills → skill-files` 形成运行时循环。`SkillSpace` 用 `import type` 引入
 * （编译后擦除，不产生运行时边）。
 */
import { type Dirent, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import type { BlobStore } from "../blob-store.ts";
import type { Store } from "../db.ts";
import { findRepoPath, moduleDir } from "../repo-path.ts";
import type { SkillSpace } from "./bot-skills.ts";

/** 允许当作文本读的扩展名（设计 §18.3）；其余一律记为 asset，只列不读。 */
export const TEXT_EXTENSIONS = [
  "md",
  "txt",
  "csv",
  "json",
  "yaml",
  "yml",
  "py",
  "js",
  "ts",
  "html",
  "css",
  "sql",
] as const;

const TEXT = new Set<string>(TEXT_EXTENSIONS);

const SKILLS_ROOT =
  findRepoPath("skills", moduleDir(import.meta.url)) ??
  join(moduleDir(import.meta.url), "../../../../skills");

/** 单次读取的字数上限（设计 §18.4.2）。 */
const MAX_READ_CHARS = 8_000;
/** 单个技能包的文件数上限（设计 §18.3）。 */
export const MAX_SKILL_FILES = 50;

export type SkillFileKind = "reference" | "script" | "asset";

/** 技能包里的一个文件（设计 §18.3）。 */
export type SkillFileRef = {
  /** 相对技能根，如 `references/ib-terminology.md`；禁止 `..`、绝对路径、反斜杠。 */
  path: string;
  /** 字节数。 */
  size: number;
  kind: SkillFileKind;
  mime: string;
  /** 内容寻址键；官方仓库技能直接读文件，此字段为空。 */
  sha256?: string;
};

/** 下发给模型的文件清单项（设计 §18.4.1，丢弃 mime / sha256）。 */
export type SkillFileSummary = Pick<SkillFileRef, "path" | "size" | "kind">;

const MIME_BY_EXTENSION: Record<string, string> = {
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  py: "text/x-python",
  js: "text/javascript",
  ts: "text/typescript",
  html: "text/html",
  css: "text/css",
  sql: "application/sql",
};

function extensionOf(path: string): string {
  return extname(path).slice(1).toLowerCase();
}

/** 目录优先、扩展名兜底：`scripts/` 下算脚本，其余文本算参考文档，其余算资源。 */
function kindOf(path: string): SkillFileKind {
  const top = path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
  if (top === "scripts") return TEXT.has(extensionOf(path)) ? "script" : "asset";
  return TEXT.has(extensionOf(path)) ? "reference" : "asset";
}

function mimeOf(path: string): string {
  return MIME_BY_EXTENSION[extensionOf(path)] ?? "application/octet-stream";
}

/** 技能 id → 仓库目录：嵌套技能用 `parent--child` 表示 `parent/child`。 */
export function folderOf(skillId: string): string {
  return skillId.replace(/--/g, "/");
}

/** 裁成下发给模型的清单项。 */
export function toFileSummary(file: SkillFileRef): SkillFileSummary {
  return { path: file.path, size: file.size, kind: file.kind };
}

/**
 * 按相对路径推断类型与 MIME（T24 上传技能包复用同一口径，避免两处规则漂移）。
 *
 * `scripts/` 下的文本算脚本，其余文本算参考文档，二进制一律算资源；MIME 只用于展示。
 */
export function describeSkillFile(path: string): { kind: SkillFileKind; mime: string } {
  return { kind: kindOf(path), mime: mimeOf(path) };
}

const builtinFilesCache = new Map<string, SkillFileRef[]>();

/**
 * 列出官方技能目录下的子文件（不含根目录 `SKILL.md`）；按 wall 目录递归，结果缓存。
 *
 * 跳过隐藏文件、`__MACOSX` 与符号链接；二进制文件记为 `asset`（只列不读）。
 */
export function builtinSkillFiles(skillId: string, root = SKILLS_ROOT): SkillFileRef[] {
  const cacheKey = `${root}\u0000${skillId}`;
  const cached = builtinFilesCache.get(cacheKey);
  if (cached) return cached;
  const files: SkillFileRef[] = [];
  walkSkillDir(join(root, folderOf(skillId)), "", files);
  const trimmed = files.slice(0, MAX_SKILL_FILES);
  builtinFilesCache.set(cacheKey, trimmed);
  return trimmed;
}

function walkSkillDir(dir: string, prefix: string, out: SkillFileRef[]): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
    if (entry.isSymbolicLink()) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSkillDir(full, path, out);
      continue;
    }
    if (!entry.isFile()) continue;
    // 根 SKILL.md 是正文，走 use_skill；这里只列子文件。
    if (path === "SKILL.md") continue;
    let size = 0;
    try {
      size = statSync(full).size;
    } catch {
      continue;
    }
    out.push({ path, size, kind: kindOf(path), mime: mimeOf(path) });
  }
}

/**
 * 规范化技能内相对路径；含 `..`、绝对路径、反斜杠或空段时返回 null。
 *
 * 任何一段是 `..` 就整体拒绝，杜绝越出技能目录。
 */
export function normalizeSkillPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\\") || trimmed.includes("\0") || trimmed.startsWith("/"))
    return null;
  const segments: string[] = [];
  for (const segment of trimmed.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") return null;
    segments.push(segment);
  }
  if (!segments.length) return null;
  return segments.join("/");
}

export type SkillFileReadResult =
  | { path: string; text: string; nextOffset?: number }
  | { error: string };

/**
 * 读一份技能文本文件（设计 §18.4.2）。
 *
 * 可见性由调用方（工具 execute）先判好：此处只负责按 id + 相对路径定位字节并切片。
 * - 官方技能：路径必须是该技能的子文件，或 `SKILL.md`（用于续读超长正文）；
 * - 账户 / 市场技能：从 `space.skillLibrary[].files` 找到 sha，再读 BlobStore。
 *
 * 每次最多 {@link MAX_READ_CHARS} 字；还有剩余时返回 `nextOffset`，供下一次带 offset 续读。
 * `asset` 与不在清单内的路径一律拒绝。
 */
export async function readSkillFile(input: {
  db: Store;
  blobs: BlobStore;
  space: SkillSpace | null;
  skillId: string;
  path: string;
  offset?: number;
}): Promise<SkillFileReadResult> {
  const { blobs, space, skillId, offset } = input;
  const normalized = normalizeSkillPath(input.path);
  if (!normalized) return { error: "That file path is not allowed." };

  const builtinDir = join(SKILLS_ROOT, folderOf(skillId));
  if (existsSync(join(builtinDir, "SKILL.md"))) {
    // 官方技能：正文续读与子文件都直接读仓库文件。
    if (normalized === "SKILL.md")
      return sliceText(normalized, readTextFile(join(builtinDir, "SKILL.md")), offset);
    const ref = builtinSkillFiles(skillId).find((file) => file.path === normalized);
    if (!ref) return { error: "That file is not part of this skill." };
    if (ref.kind === "asset") return { error: "That file is not a text file." };
    return sliceText(normalized, readTextFile(join(builtinDir, ...normalized.split("/"))), offset);
  }

  // 账户 / 市场技能包：文件在 BlobStore，元数据在 skillLibrary[].files。
  const entry = space?.skillLibrary?.find((skill) => skill.id === skillId);
  const ref = (entry?.files ?? []).find((file) => file.path === normalized);
  if (!ref) return { error: "That file is not part of this skill." };
  if (ref.kind === "asset") return { error: "That file is not a text file." };
  if (!ref.sha256) return { error: "That file has no stored content." };
  const bytes = await blobs.get(`skill-files/${ref.sha256}`);
  if (!bytes) return { error: "That file's content is missing." };
  return sliceText(normalized, Buffer.from(bytes).toString("utf8"), offset);
}

/**
 * 读技能文件的原始字节（T24 §18.5）——`prepare_skill_workspace` 复制进用户电脑沙箱时用。
 *
 * 与 {@link readSkillFile} 的区别：这里不受 8,000 字读取上限约束，也不解码文本，
 * 只把原始字节交给调用方；官方技能读仓库文件，账户 / 市场技能按内容寻址键读 BlobStore。
 * 路径越界、内容缺失或读取失败统一返回 null，由调用方决定跳过并在返回里说明。
 */
export async function readSkillFileBytes(input: {
  blobs?: BlobStore;
  skillId: string;
  ref: SkillFileRef;
}): Promise<Uint8Array | null> {
  const { blobs, skillId, ref } = input;
  // 有内容寻址键就是账户 / 市场技能包；没有则是仓库里的官方技能文件。
  if (ref.sha256) {
    if (!blobs) return null;
    try {
      return await blobs.get(`skill-files/${ref.sha256}`);
    } catch {
      return null;
    }
  }
  const path = normalizeSkillPath(ref.path);
  if (!path || path === "SKILL.md") return null;
  if (!builtinSkillFiles(skillId).some((file) => file.path === path)) return null;
  try {
    return readFileSync(join(SKILLS_ROOT, folderOf(skillId), ...path.split("/")));
  } catch {
    return null;
  }
}

function readTextFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** 从 `offset` 起取最多 {@link MAX_READ_CHARS} 字；还有剩余时带上 `nextOffset`。 */
function sliceText(
  path: string,
  content: string | undefined,
  offset?: number,
): SkillFileReadResult {
  if (content === undefined) return { error: "That file could not be read." };
  const start = Math.max(0, offset ?? 0);
  const text = content.slice(start, start + MAX_READ_CHARS);
  const end = start + text.length;
  return end < content.length ? { path, text, nextOffset: end } : { path, text };
}
