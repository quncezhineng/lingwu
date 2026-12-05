import type { Artifact } from "../../../packages/domain/src";
import type {
  AgentArtifact,
  AgentTask,
  AgentWorkspace,
  Monitor,
} from "../../../packages/domain/src/agent";
import type { AgentDefinition } from "./agent-space-model";
import { isSystemProducedTask } from "./file-library";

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

/**
 * 把产物归到当前智能体名下。归属口径与全局资料页 `groupArtifactsByAgent` 保持一致，
 * 否则同一份报告会在全局页出现、却在智能体「资料」页消失。
 *
 * 优先级：
 * 1. 产物 taskId 命中本智能体的任务（含独立入口 / 编排子任务写在 input.agentId 的归属）；
 * 2. 对话里折叠的长文产物不属于托管任务（taskId 是合成的 `thread:/channel:`），
 *    任务表里查不到，但产物自带 threadId / channelId：频道产物归频道（不进智能体页），
 *    线程产物回溯到发起它的智能体（`threadId === bot.threadId`）；
 * 3. 无线程、由系统能力产出的任务（定时简报、计划、编排根任务）兜底归系统智能体。
 */
function botArtifact(
  artifact: AgentArtifact,
  task: AgentTask | undefined,
  taskIds: ReadonlySet<string>,
  bot: Pick<AgentDefinition, "system" | "threadId">,
): boolean {
  if (taskIds.has(artifact.taskId)) return true;
  const taskChannelId = typeof task?.input?.channelId === "string" ? task.input.channelId : "";
  if (artifact.channelId || taskChannelId) return false;
  const threadId = artifact.threadId || task?.threadId;
  if (threadId) return threadId === bot.threadId;
  return bot.system && isSystemProducedTask(task);
}

/** Keep the Bot overview and its independent resource pages on the same scope. */
export function selectBotResources(
  bot: Pick<AgentDefinition, "system" | "threadId"> & { id?: string },
  data?: Pick<AgentWorkspace, "tasks" | "artifacts" | "monitors">,
  files: readonly Artifact[] = [],
) {
  const allTasks = data?.tasks ?? [];
  const tasks = allTasks.filter((task) => {
    if (task.threadId === bot.threadId) return true;
    // 独立入口创建的提醒任务不带 threadId，用 input.agentId 显式归属某个 Agent。
    const owner = taskAgentId(task);
    if (owner) return owner === bot.id;
    return !task.threadId && bot.system;
  });
  const taskIds = new Set(tasks.map((task) => task.id));
  const fileIds = new Set(tasks.flatMap((task) => task.artifactIds));
  // 用全部任务建索引：合成 taskId 查不到时回落 undefined，交给 botArtifact 兜底归属。
  const taskById = new Map(allTasks.map((task) => [task.id, task] as const));
  return {
    tasks,
    artifacts: (data?.artifacts ?? []).filter((artifact) =>
      botArtifact(artifact, taskById.get(artifact.taskId), taskIds, bot),
    ),
    monitors: (data?.monitors ?? []).filter(
      (monitor) => monitor.status !== "stopped" && taskIds.has(monitor.taskId),
    ),
    files: files.filter((file) => fileIds.has(file.id)),
  };
}
