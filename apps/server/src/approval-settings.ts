import { z } from "zod";
import type { Store } from "./db.ts";

/**
 * 智能体权限（审批）设置。
 *
 * 与 Grok Bot 的「权限」页对齐：一个全局审批模式，加上两条规则清单——
 *   - `alwaysAsk`：命中即停下问用户（默认行为，用于把危险动作显式收紧）
 *   - `autoAllow`：命中即自动放行（用于把高频安全动作从每次询问中解放）
 *
 * 存于 `agent-settings` 表的 `approval` 键（与 `space` 同级），是账户级设置，
 * 独立于 agent-space 的整行覆盖，读写互不影响。
 */

export const APPROVAL_KINDS = [
  "email.send",
  "calendar.create",
  "calendar.update",
  "calendar.delete",
  "credential.use",
] as const;

export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

/** 规则命中维度：按动作类型，可选再按某个字段做子串匹配（如 credential 名、收件人）。 */
export const approvalRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    kind: z.enum(APPROVAL_KINDS),
    field: z.string().trim().min(1).max(80).optional(),
    match: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((rule, context) => {
    // field 与 match 必须成对出现：给了 field 就得给 match，反之亦然。
    if ((rule.field && !rule.match) || (!rule.field && rule.match)) {
      context.addIssue({
        code: "custom",
        message: "field and match must be provided together",
        path: ["match"],
      });
    }
  });

export const approvalSettingsSchema = z
  .object({
    mode: z.enum(["auto", "run-all"]).default("auto"),
    alwaysAsk: z.array(approvalRuleSchema).max(50).default([]),
    autoAllow: z.array(approvalRuleSchema).max(50).default([]),
  })
  .strict();

export type ApprovalSettings = z.infer<typeof approvalSettingsSchema>;
export type ApprovalRule = z.infer<typeof approvalRuleSchema>;

export const DEFAULT_APPROVAL_SETTINGS: ApprovalSettings = {
  mode: "auto",
  alwaysAsk: [],
  autoAllow: [],
};

const APPROVAL_SETTINGS_ID = "approval";

/** 读取某账户的审批设置；从未设置过时回退到默认值。 */
export async function readApprovalSettings(
  db: { get: <T>(owner: string, kind: string, id: string) => Promise<T | null> },
  owner: string,
): Promise<ApprovalSettings> {
  const saved = await db.get<ApprovalSettings & { id: string }>(
    owner,
    "agent-settings",
    APPROVAL_SETTINGS_ID,
  );
  if (!saved) return DEFAULT_APPROVAL_SETTINGS;
  // 解析失败（历史脏数据）时安全回退到默认，而不是让任务链崩溃。
  const { id: _id, ...rest } = saved;
  const parsed = approvalSettingsSchema.safeParse(rest);
  if (!parsed.success) return DEFAULT_APPROVAL_SETTINGS;
  return parsed.data;
}

/** 写入某账户的审批设置。 */
export async function writeApprovalSettings(
  db: Store,
  owner: string,
  settings: ApprovalSettings,
): Promise<void> {
  await db.put(owner, "agent-settings", { id: APPROVAL_SETTINGS_ID, ...settings });
}

/**
 * 判定一个动作是否需要停下等用户批准。
 *
 * 决策优先级（从高到低）：
 *   1. `mode === "run-all"` → 全部放行，不问
 *   2. 命中 `autoAllow` → 放行，不问
 *   3. `mode === "auto"`（默认）→ 停下问（命中 `alwaysAsk` 也一样是问，规则用于显式表达意图）
 *
 * 返回 `false` 表示「放行，无需批准」，`true` 表示「停下等批准」。
 */
export function shouldRequireApproval(
  settings: ApprovalSettings,
  kind: ApprovalKind,
  data: Record<string, unknown>,
): boolean {
  if (settings.mode === "run-all") return false;
  for (const rule of settings.autoAllow) {
    if (ruleMatches(rule, kind, data)) return false;
  }
  return true;
}

/** 规则是否命中：kind 相同，且（若声明了 field/match）对应字段值包含 match 子串。 */
function ruleMatches(
  rule: ApprovalRule,
  kind: ApprovalKind,
  data: Record<string, unknown>,
): boolean {
  if (rule.kind !== kind) return false;
  if (!rule.field || !rule.match) return true;
  const raw = data[rule.field];
  if (raw === undefined || raw === null) return false;
  return String(raw).toLowerCase().includes(rule.match.toLowerCase());
}
