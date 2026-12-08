import type { AgentTask, Monitor } from "../../../packages/domain/src/agent";

/** 侧栏里和任务放在一起的，只是仍在运行的自动化。 */
const ACTIVE_AUTOMATION = "active";
/** 监控任务由对应的自动化代表，不在任务行里再出现一次。 */
const TASK_STATUSES = new Set<AgentTask["status"]>(["queued", "running", "succeeded", "failed"]);

export type RailWorkItem = {
  kind: "automation" | "task";
  id: string;
  title: string;
  /** 用来排序和按天分组。任务取自身 createdAt；自动化取背后任务的 createdAt。 */
  at: string;
  /** 自动化行打开它背后的执行记录。 */
  taskId?: string;
};

export function railWorkItems(
  tasks: readonly AgentTask[],
  monitors: readonly Monitor[],
): RailWorkItem[] {
  // 按 id 索引任务，供自动化回查它背后任务的创建时间。
  const taskById = new Map(tasks.map((task) => [task.id, task] as const));
  const automations: RailWorkItem[] = monitors
    .filter((monitor) => monitor.status === ACTIVE_AUTOMATION)
    .map((monitor) => ({
      kind: "automation",
      id: monitor.id,
      title: monitor.title,
      // 排序 / 分组口径与任务一致：用自动化背后任务的创建时间，而不是会随每次轮询
      // 不断刷新的 lastCheckedAt —— 否则刚跑过一次的自动化会一直压在真正更新的任务上面。
      // 回查不到背后任务时（数据不完整）再退回原来轮询时间的口径。
      at: taskById.get(monitor.taskId)?.createdAt || monitor.lastCheckedAt || monitor.nextCheckAt,
      taskId: monitor.taskId,
    }));
  const jobs: RailWorkItem[] = tasks
    .filter((task) => task.kind !== "monitor" && TASK_STATUSES.has(task.status))
    .map((task) => ({
      kind: "task",
      id: task.id,
      title: task.title,
      at: task.createdAt,
    }));
  return [...automations, ...jobs].sort(
    (a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id),
  );
}

export type RailWorkGroup = { day: string; label: string; items: RailWorkItem[] };

/** 先取最近的若干条，再按本地日历日分组，新的一天在上面。 */
export function groupRailWork(
  items: readonly RailWorkItem[],
  options: { limit?: number; locale: string; timeZone?: string; now?: Date },
): RailWorkGroup[] {
  const slice = options.limit === undefined ? items : items.slice(0, options.limit);
  const timeZone = options.timeZone;
  const groups: RailWorkGroup[] = [];
  for (const item of slice) {
    const day = calendarDay(item.at, timeZone);
    const current = groups[groups.length - 1];
    if (current?.day === day) current.items.push(item);
    else
      groups.push({
        day,
        label: dayLabel(day, options.locale, timeZone, options.now),
        items: [item],
      });
  }
  return groups;
}

function calendarDay(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function dayLabel(
  day: string,
  locale: string,
  timeZone: string | undefined,
  now = new Date(),
): string {
  if (!day) return "";
  const today = calendarDay(now.toISOString(), timeZone);
  const yesterday = calendarDay(new Date(now.getTime() - 86_400_000).toISOString(), timeZone);
  if (day === today) return "today";
  if (day === yesterday) return "yesterday";
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  return new Intl.DateTimeFormat(locale, { timeZone, month: "short", day: "numeric" }).format(
    new Date(Date.UTC(year, month - 1, date, 12)),
  );
}
