import { useCallback, useMemo, useState } from "react";
import type { AgentNotification } from "../../../packages/domain/src/agent";
import { useAgentWorkspace } from "./agent-workspace";
import {
  actionableNotifications,
  markNotificationRead,
  notificationError,
  READ_ALL_PATH,
  unreadNotifications,
} from "./notification-actions";
import { useWorkspace } from "./workspace";

/**
 * Shared read receipts for every notification surface.
 *
 * 打开通知时先写读回执，写成功才导航（保证「点开即已读」）。但整份工作区的重新拉取
 * 不放在这条关键路径上：异地库下单次快照要 0.7~1.6 秒，若点击后干等它返回，用户会
 * 觉得「点了没反应」。这里改为写成功后立即本地乐观置读并后台同步，点击响应降到一次
 * 写请求的时间。
 */
export function useNotificationActions() {
  const { data, refresh, commit, markNotificationReadLocal } = useAgentWorkspace();
  const { open } = useWorkspace();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const notifications = data?.notifications;
  const unread = useMemo(() => unreadNotifications(notifications), [notifications]);
  const updates = useMemo(() => actionableNotifications(notifications), [notifications]);

  const markRead = useCallback(
    async (id: string): Promise<boolean> => {
      setBusy(true);
      try {
        await markNotificationRead(commit, id);
        markNotificationReadLocal(id);
        // 后台对齐服务端真值，不阻塞点击后的导航与视觉反馈。
        void refresh().catch(() => {});
        setError("");
        return true;
      } catch (e) {
        setError(notificationError(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [commit, markNotificationReadLocal, refresh],
  );

  const readAll = useCallback(async (): Promise<void> => {
    if (!unread.length || busy) return;
    setBusy(true);
    try {
      await commit(READ_ALL_PATH, {});
      // 与单条置读同理：先本地全部置读让界面立刻清空红点，再后台同步。
      for (const item of unread) markNotificationReadLocal(item.id);
      void refresh().catch(() => {});
      setError("");
    } catch (e) {
      setError(notificationError(e));
    } finally {
      setBusy(false);
    }
  }, [commit, markNotificationReadLocal, refresh, unread, busy]);

  const openNotification = useCallback(
    async (item: AgentNotification): Promise<void> => {
      if (!(await markRead(item.id))) return;
      if (item.taskId) open({ type: "task", taskId: item.taskId });
    },
    [markRead, open],
  );

  return {
    unreadCount: unread.length,
    updates,
    error,
    busy,
    markRead,
    readAll,
    openNotification,
  };
}
