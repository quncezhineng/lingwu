/** 原生端选择技能：支持纯文本 `SKILL.md` 与 `.zip` 技能包。 */
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import type { SkillDraft } from "./agent-space-model";
import { API_URL } from "./api";

export type PickedSkillFile =
  | {
      kind: "text";
      name: string;
      text: string;
      size: number;
    }
  | {
      kind: "package";
      name: string;
      uri: string;
      mimeType: string;
      size: number;
    };

/** 纯文本技能上限：超过 512 KB 往往不是正常 SKILL.md。 */
export const MAX_SKILL_TEXT_BYTES = 512 * 1024;
/** zip 技能包上限与服务端 T24 契约保持一致。 */
export const MAX_SKILL_PACKAGE_BYTES = 5 * 1024 * 1024;

function isZipFile(name: string, mimeType?: string | null) {
  return (
    /\.zip$/i.test(name) ||
    mimeType === "application/zip" ||
    mimeType === "application/x-zip-compressed"
  );
}

export async function uploadSkillPackage(
  api: { token: string },
  picked: Extract<PickedSkillFile, { kind: "package" }>,
  locale?: string,
): Promise<SkillDraft> {
  const uploaded = await FileSystem.uploadAsync(
    `${API_URL}/api/skill-library/package${locale ? `?locale=${encodeURIComponent(locale)}` : ""}`,
    picked.uri,
    {
      httpMethod: "POST",
      uploadType: FileSystem.FileSystemUploadType.MULTIPART,
      fieldName: "file",
      mimeType: picked.mimeType,
      headers: { Authorization: `Bearer ${api.token}` },
    },
  );
  const payload = JSON.parse(uploaded.body) as SkillDraft & { error?: string };
  if (uploaded.status < 200 || uploaded.status >= 300)
    throw new Error(payload.error || "无法上传这个技能包。");
  return payload;
}

/** 仅 Web 使用：原生端没有文件拖拽，这里保留同名导出给 TypeScript 对齐。 */
export async function readPickedSkillFile(_file: unknown): Promise<never> {
  throw new Error("文件拖拽仅支持 Web 端。");
}

export async function pickSkillFile(): Promise<PickedSkillFile | undefined> {
  const result = await DocumentPicker.getDocumentAsync({
    // 部分 Android 文件管理器会把 .md 报成 octet-stream，放宽一项避免选不到文件。
    type: [
      "text/markdown",
      "text/x-markdown",
      "text/plain",
      "application/zip",
      "application/x-zip-compressed",
      "application/octet-stream",
    ],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return undefined;
  const asset = result.assets[0];
  if (!asset) return undefined;
  const size = asset.size ?? 0;
  if (isZipFile(asset.name, asset.mimeType)) {
    if (size > MAX_SKILL_PACKAGE_BYTES) throw new Error("技能包不能超过 5 MB。");
    return {
      kind: "package",
      name: asset.name,
      uri: asset.uri,
      mimeType: asset.mimeType || "application/zip",
      size,
    };
  }
  if (size > MAX_SKILL_TEXT_BYTES) throw new Error("技能文件不能超过 512 KB。");
  const text = await FileSystem.readAsStringAsync(asset.uri, {
    encoding: FileSystem.EncodingType.UTF8,
  });
  if (text.length > MAX_SKILL_TEXT_BYTES) throw new Error("技能文件不能超过 512 KB。");
  return { kind: "text", name: asset.name, text, size: text.length };
}
