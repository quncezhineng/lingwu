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
 *   1. 提醒显式写了 `agentId`，且该 Agent 仍存在 → 用它；
 *   2. 未显式声明 → 归到系统默认智能体 —— 这是早期「不指定」入口留下的数据。
 * 找不到系统智能体时返回空串，调用方按「账户级」兜底。
 *
 * 注意：这里只负责「把归属落到哪个智能体」；指向已删除 Agent 的提醒不再回落系统智能体、
 * 而是直接从「任务与自动化」页隐藏，由 `monitorHasDeletedOwner` 判定。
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
 * 任务归属的 Agent / 频道是否已被删除。
 *
 * 「任务与自动化」是全局视图：一个 Agent / 频道被删除后，它名下的任务不应该再作为
 * 「账户级」条目留在列表里。任务的归属散落在线程与 input 上，按可靠性逐个核对现存对象：
 *   1. 带 `input.channelId`（频道投研任务）—— 频道还在才可见；
 *   2. 带 `threadId`（对话里委派的任务 / 频道线程 `${channelId}:...`）—— 线程能回溯到
 *      现存 Agent 或现存频道才可见，回溯不到说明发起它的 Agent / 频道已被删除；
 *   3. 无线程时看 `input.agentId`（独立入口创建的提醒任务）—— 该 Agent 还在才可见。
 * 只有「带归属指向却找不到对象」的任务才判为已删除；完全不带归属信息的账户级任务保持可见。
 */
export function taskHasDeletedOwner(
  task: Pick<AgentTask, "threadId" | "input">,
  agents: readonly { id: string; threadId: string }[],
  channels: readonly { id: string }[],
): boolean {
  const channelId = typeof task.input?.channelId === "string" ? task.input.channelId : "";
  if (channelId) return !channels.some((channel) => channel.id === channelId);
  const threadId = task.threadId ?? "";
  if (threadId) {
    // 线程 id 一般就是 Agent 的 threadId；历史数据里也有直接存 Agent id 的。
    const byThread = agents.some((agent) => agent.threadId === threadId || agent.id === threadId);
    const byChannel = channels.some((channel) => threadId.startsWith(`${channel.id}:`));
    return !byThread && !byChannel;
  }
  const agentId = typeof task.input?.agentId === "string" ? task.input.agentId.trim() : "";
  return Boolean(agentId) && !agents.some((agent) => agent.id === agentId);
}

/**
 * 自动化（提醒）归属的 Agent 是否已被删除。
 *
 * 未声明 `agentId` 的历史数据仍归系统默认智能体（保持可见）；只有 `agentId` 明确指向
 * 一个已不存在的 Agent 时，才判为「随被删除的 Agent 一并隐藏」，不再回落到系统智能体。
 */
export function monitorHasDeletedOwner(
  monitor: Pick<Monitor, "agentId">,
  agents: readonly { id: string }[],
): boolean {
  const declared = typeof monitor.agentId === "string" ? monitor.agentId.trim() : "";
  return Boolean(declared) && !agents.some((agent) => agent.id === declared);
}

/**
 * 从工作区里剔除归属 Agent / 频道已被删除的任务与自动化。
 * 「任务与自动化」页的任务列表与追踪（自动化）列表共用它，保证两处口径一致。
 */
export function pruneDeletedOwners(
  workspace: AgentWorkspace,
  agents: readonly { id: string; threadId: string }[],
  channels: readonly { id: string }[],
): AgentWorkspace {
  return {
    ...workspace,
    tasks: workspace.tasks.filter((task) => !taskHasDeletedOwner(task, agents, channels)),
    monitors: workspace.monitors.filter((monitor) => !monitorHasDeletedOwner(monitor, agents)),
  };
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
