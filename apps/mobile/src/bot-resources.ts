import type { Artifact } from "../../../packages/domain/src";
import type { AgentTask, AgentWorkspace, Monitor } from "../../../packages/domain/src/agent";
import type { AgentDefinition } from "./agent-space-model";

/** 任务显式声明的归属智能体 id（独立入口 / 编排子任务写在 input.agentId）。 */
export function taskAgentId(task: Pick<AgentTask, "input">): string {
  const value = task.input?.agentId;
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 自动化（提醒）归属的智能体 id。
 *
 * 规则与历史数据兼容保持一致（创建表单已下线「不指定」入口，新数据总会带 `agentId`）：
 *   1. 提醒显式写了 `agentId`，且该 Agent 仍存在 → 用它（历史脏数据指向已删除的 Agent 时忽略）；
 *   2. 未显式声明 → 归到系统默认智能体 —— 这是早期「不指定」入口留下的数据。
 * 找不到系统智能体时返回空串，调用方按「账户级」兜底。
 */
export function monitorOwnerId(
  monitor: Pick<Monitor, "agentId">,
  agents: readonly { id: string; system: boolean }[],
): string {
  const declared = typeof monitor.agentId === "string" ? monitor.agentId.trim() : "";
  if (declared && agents.some((agent) => agent.id === declared)) return declared;
  return agents.find((agent) => agent.system)?.id ?? "";
}

/** Keep the Bot overview and its independent resource pages on the same scope. */
export function selectBotResources(
  bot: Pick<AgentDefinition, "system" | "threadId"> & { id?: string },
  data?: Pick<AgentWorkspace, "tasks" | "artifacts" | "monitors">,
  files: readonly Artifact[] = [],
) {
  const tasks = (data?.tasks ?? []).filter((task) => {
    if (task.threadId === bot.threadId) return true;
    // 独立入口创建的提醒任务不带 threadId，用 input.agentId 显式归属某个 Agent。
    const owner = taskAgentId(task);
    if (owner) return owner === bot.id;
    return !task.threadId && bot.system;
  });
  const taskIds = new Set(tasks.map((task) => task.id));
  const fileIds = new Set(tasks.flatMap((task) => task.artifactIds));
  return {
    tasks,
    artifacts: (data?.artifacts ?? []).filter((artifact) => taskIds.has(artifact.taskId)),
    monitors: (data?.monitors ?? []).filter(
      (monitor) => monitor.status !== "stopped" && taskIds.has(monitor.taskId),
    ),
    files: files.filter((file) => fileIds.has(file.id)),
  };
}
