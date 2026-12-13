/** Web 端选择技能：支持纯文本 `SKILL.md` 与 `.zip` 技能包。 */

import type { SkillDraft } from "./agent-space-model";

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
      file: File;
      size: number;
    };

/** 纯文本技能上限：超过 512 KB 往往不是正常 SKILL.md。 */
export const MAX_SKILL_TEXT_BYTES = 512 * 1024;
/** zip 技能包上限与服务端 T24 契约保持一致。 */
export const MAX_SKILL_PACKAGE_BYTES = 5 * 1024 * 1024;

function isZipFile(file: File) {
  return (
    /\.zip$/i.test(file.name) ||
    file.type === "application/zip" ||
    file.type === "application/x-zip-compressed"
  );
}

export async function readPickedSkillFile(file: File): Promise<PickedSkillFile> {
  if (isZipFile(file)) {
    if (file.size > MAX_SKILL_PACKAGE_BYTES) throw new Error("技能包不能超过 5 MB。");
    return { kind: "package", name: file.name, file, size: file.size };
  }
  if (file.size > MAX_SKILL_TEXT_BYTES) throw new Error("技能文件不能超过 512 KB。");
  return {
    kind: "text",
    name: file.name,
    text: await file.text(),
    size: file.size,
  };
}

export async function uploadSkillPackage(
  api: { request<T>(path: string, body?: unknown, method?: string): Promise<T> },
  picked: Extract<PickedSkillFile, { kind: "package" }>,
  locale?: string,
): Promise<SkillDraft> {
  const form = new FormData();
  form.append("file", picked.file, picked.name);
  return api.request<SkillDraft>(
    `/api/skill-library/package${locale ? `?locale=${encodeURIComponent(locale)}` : ""}`,
    form,
  );
}

export function pickSkillFile(): Promise<PickedSkillFile | undefined> {
  if (typeof document === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept =
      ".md,.markdown,.txt,.zip,text/markdown,text/plain,application/zip,application/x-zip-compressed";
    input.style.display = "none";
    input.onchange = async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) {
        resolve(undefined);
        return;
      }
      try {
        resolve(await readPickedSkillFile(file));
      } catch (error) {
        reject(error);
      }
    };
    document.body.appendChild(input);
    input.click();
  });
}
