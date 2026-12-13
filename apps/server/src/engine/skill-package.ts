/**
 * 技能包（zip）解压与入库（设计 §18.6，T24）。
 *
 * 「我的技能 → 上传技能」接受 `.md`（现状）或 `.zip`（新）。zip 走
 * `POST /api/skill-library/package`：本模块负责解压、校验路径与限额、把每个文件的
 * 字节按 `sha256` 写进 BlobStore（键 `skill-files/<sha256>`，内容寻址天然去重），再用
 * 与前端**同一份** `parseSkillMarkdown` 解析 `SKILL.md`，得到一个可直接加入账户技能库的
 * 技能（含文件清单）。
 *
 * 边界（设计 §18.3 / §18.5）：
 * - 单包 ≤ 5 MB、≤ 50 个文件、单文件 ≤ 1 MB；
 * - 路径规范化后不得含 `..`、绝对路径、反斜杠；
 * - 忽略 `__MACOSX/`、以 `.` 开头的文件与目录（顺带剔除 `.env*`）；
 * - 必须在根目录或某个一级子目录下有 `SKILL.md`；
 * - 只解析与入库，不写 `agent-space`（是否保存由前端决定），也**不执行**任何文件：
 *   脚本只会在用户自己的电脑沙箱里、由模型显式发起时才复制与运行。
 */
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import {
  parseSkillMarkdown,
  SkillMarkdownError,
} from "../../../../packages/domain/src/skill-markdown.ts";
import type { BlobStore } from "../blob-store.ts";
import { AppError } from "../errors.ts";
import {
  describeSkillFile,
  MAX_SKILL_FILES,
  normalizeSkillPath,
  type SkillFileRef,
} from "./skill-files.ts";

/** 单个技能包的字节上限（设计 §18.3）。 */
export const MAX_PACKAGE_BYTES = 5 * 1024 * 1024;
/** 单个文件的字节上限。 */
export const MAX_PACKAGE_FILE_BYTES = 1024 * 1024;
/** 文件数上限，与内置技能扫描口径一致。 */
export const MAX_PACKAGE_FILES = MAX_SKILL_FILES;
/**
 * 解压总量上限。
 *
 * zip 头里的压缩体积很小、解压后却能极大（zip bomb）。这里按每个条目**声明**的
 * 原始大小在解压前累计拦截，避免先分配再发现超限。
 */
const MAX_EXTRACTED_BYTES = 5 * 1024 * 1024;

/** 解析好的技能包：文本四字段 + 文件清单。 */
export interface SkillPackage {
  name: string;
  purpose: string;
  instructions: string;
  outputFormat: string;
  files: SkillFileRef[];
}

/** 忽略项：隐藏文件/目录（含 `.env*`）与 macOS 打包残留。 */
function ignoredEntry(path: string): boolean {
  return path.split("/").some((segment) => segment === "__MACOSX" || segment.startsWith("."));
}

/**
 * 非法路径：含 `..`、绝对路径、反斜杠、空段（与 `read_skill_file` 同一口径）。
 *
 * 注意顺序：`..` 这类越界路径必须以「不允许」中止整个上传（400），
 * 而不是当成隐藏项被静默丢掉——否则用户拿到的技能会少文件而不自知。
 */
function rejectedEntry(path: string): boolean {
  return normalizeSkillPath(path) === null;
}

/**
 * 定位技能根：`SKILL.md` 在根目录时前缀为空；否则必须**恰好**位于一个一级子目录下
 * （如 `my-skill/SKILL.md`）。更深层级或多个候选都无法确定技能根，直接拒绝。
 */
function skillRootPrefix(paths: string[]): string {
  if (paths.includes("SKILL.md")) return "";
  const candidates = new Set<string>();
  for (const path of paths) {
    const slash = path.indexOf("/");
    if (slash < 0) continue;
    if (path.slice(slash + 1) === "SKILL.md") candidates.add(path.slice(0, slash));
  }
  if (candidates.size !== 1)
    throw new AppError("技能包里必须有 SKILL.md（在根目录或一个子目录里）。", 400);
  return `${[...candidates][0]}/`;
}

/**
 * 解压技能包并入库（只写 BlobStore，不写 space）。
 *
 * 失败一律抛 {@link AppError}：体积超限 413，格式/路径/内容不合法 400。
 */
export async function extractSkillPackage(input: {
  bytes: Uint8Array;
  blobs: BlobStore;
  locale?: string;
}): Promise<SkillPackage> {
  const { bytes, blobs } = input;
  if (bytes.length > MAX_PACKAGE_BYTES) throw new AppError("技能包必须小于 5 MB。", 413);

  let entries: Record<string, Uint8Array>;
  try {
    let declared = 0;
    entries = unzipSync(bytes, {
      filter: (entry) => {
        // 目录条目没有内容。
        if (entry.name.endsWith("/")) return false;
        if (rejectedEntry(entry.name))
          throw new AppError(`技能包里包含不允许的路径：${entry.name}`, 400);
        // 隐藏项与 `__MACOSX` 只是丢弃，不影响上传成功。
        if (ignoredEntry(entry.name)) return false;
        if (entry.originalSize > MAX_PACKAGE_FILE_BYTES)
          throw new AppError("技能包里的单个文件不能超过 1 MB。", 413);
        declared += entry.originalSize;
        if (declared > MAX_EXTRACTED_BYTES) throw new AppError("技能包解压后体积过大。", 413);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("无法解压这个技能包，请确认它是有效的 .zip 文件。", 400);
  }

  // 路径规范化：含 `..`、绝对路径、反斜杠一律拒绝（与内置技能同一口径）。
  const normalized = new Map<string, Uint8Array>();
  for (const [raw, content] of Object.entries(entries)) {
    const path = normalizeSkillPath(raw);
    if (!path) throw new AppError(`技能包里包含不允许的路径：${raw}`, 400);
    normalized.set(path, content);
  }
  if (normalized.size > MAX_PACKAGE_FILES)
    throw new AppError(`技能包最多包含 ${MAX_PACKAGE_FILES} 个文件。`, 413);

  const prefix = skillRootPrefix([...normalized.keys()]);
  const files: SkillFileRef[] = [];
  let skillText = "";
  for (const [path, content] of normalized) {
    if (prefix && !path.startsWith(prefix)) continue;
    const relative = prefix ? path.slice(prefix.length) : path;
    if (!relative) continue;
    // 内容寻址：相同内容只落一份字节，重复上传天然不重复写。
    const sha256 = createHash("sha256").update(content).digest("hex");
    await blobs.create(`skill-files/${sha256}`, content);
    const { kind, mime } = describeSkillFile(relative);
    files.push({ path: relative, size: content.length, sha256, kind, mime });
    if (relative === "SKILL.md") skillText = Buffer.from(content).toString("utf8");
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  if (!skillText) throw new AppError("技能包里缺少 SKILL.md。", 400);

  // 子目录形式（`my-skill/SKILL.md`）没有正文标题时，用目录名兜底当技能名。
  const fallbackName = prefix ? (prefix.slice(0, -1).split("/").pop() ?? "") : "";
  let parsed: ReturnType<typeof parseSkillMarkdown>;
  try {
    parsed = parseSkillMarkdown(skillText, {
      ...(input.locale ? { locale: input.locale } : {}),
      ...(fallbackName ? { fallbackName } : {}),
    });
  } catch (error) {
    if (error instanceof SkillMarkdownError) throw new AppError(error.message, 400);
    throw error;
  }
  return { ...parsed, files };
}
