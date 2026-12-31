import { z } from "zod";
import type { Store } from "./db.ts";

/**
 * 账户级「应用权限」：按 app（连接器 slug）开关，控制该 app 的工具是否可被 Agent 调用。
 *
 * 语义（保守，向后兼容）：
 *   - 默认「连接即授权」：清单里没记录的 slug 视为「已授权」，不影响存量行为。
 *   - 显式 `false` 才是「停用」：用户在权限页关掉某个 app 后，Agent 再调 `use_connection`
 *     会拿到「该应用已被停用」的错误，而不是继续读数据。
 *
 * 存于 `agent-settings` 表的 `app-permissions` 键，与 `space`/`approval` 同级，独立读写。
 */

export const appPermissionsSchema = z
  .object({
    /** slug → 是否授权（false 即停用）。只存「被改动过」的条目，缺省即视为 true。 */
    disabled: z.array(z.string().trim().min(1).max(40)).max(100).default([]),
  })
  .strict();

export type AppPermissions = z.infer<typeof appPermissionsSchema>;

export const DEFAULT_APP_PERMISSIONS: AppPermissions = { disabled: [] };

const APP_PERMISSIONS_ID = "app-permissions";

/** 读取账户级应用权限；从未设置时回退默认（全部授权）。 */
export async function readAppPermissions(
  db: { get: <T>(owner: string, kind: string, id: string) => Promise<T | null> },
  owner: string,
): Promise<AppPermissions> {
  const saved = await db.get<AppPermissions & { id: string }>(
    owner,
    "agent-settings",
    APP_PERMISSIONS_ID,
  );
  if (!saved) return DEFAULT_APP_PERMISSIONS;
  const { id: _id, ...rest } = saved;
  const parsed = appPermissionsSchema.safeParse(rest);
  if (!parsed.success) return DEFAULT_APP_PERMISSIONS;
  return parsed.data;
}

/** 写入账户级应用权限。 */
export async function writeAppPermissions(
  db: Store,
  owner: string,
  permissions: AppPermissions,
): Promise<void> {
  await db.put(owner, "agent-settings", { id: APP_PERMISSIONS_ID, ...permissions });
}

/** 某 app（slug）当前是否被授权（未被停用）。 */
export function isAppEnabled(permissions: AppPermissions, slug: string): boolean {
  return !permissions.disabled.includes(slug);
}
