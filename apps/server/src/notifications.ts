import type { AgentNotification } from "../../../packages/domain/src/agent.ts";
import type { Store } from "./db.ts";

const RETIRED_NOTIFICATION_TITLES = new Set(["Source refresh needs attention"]);

/** 已下线的通知不再进入收件箱、工作区快照或未读数；保留存储记录以避免破坏性迁移。 */
export function visibleNotifications(
  notifications: readonly AgentNotification[],
): AgentNotification[] {
  return notifications.filter(
    (notification) => !RETIRED_NOTIFICATION_TITLES.has(notification.title),
  );
}

/**
 * 用户在某个任务里把事情做完了（批准/拒绝复核、补充信息、取消、重试）之后，
 * 这个任务先前留下的未读通知就不该继续点亮「通知」右上角的提示：直接标为已读。
 * 只处理该任务自己的通知，其他任务和工作区级别的通知保持不变。
 */
export async function resolveTaskNotifications(db: Store, owner: string, taskId?: string) {
  if (!taskId) return;
  const notifications = await db.listByField<AgentNotification>(
    owner,
    "notifications",
    "taskId",
    taskId,
  );
  for (const notification of notifications) {
    if (notification.read) continue;
    await db.compareAndSwap<AgentNotification>(
      owner,
      "notifications",
      notification.id,
      { read: false },
      { read: true },
    );
  }
}

/** 「一键已读」：把该工作区的所有未读通知标记为已读，返回实际更新的条数。 */
export async function markAllNotificationsRead(db: Store, owner: string) {
  const notifications = await db.list<AgentNotification>(owner, "notifications");
  let updated = 0;
  for (const notification of visibleNotifications(notifications)) {
    if (notification.read) continue;
    const next = await db.compareAndSwap<AgentNotification>(
      owner,
      "notifications",
      notification.id,
      { read: false },
      { read: true },
    );
    if (next) updated++;
  }
  return updated;
}
