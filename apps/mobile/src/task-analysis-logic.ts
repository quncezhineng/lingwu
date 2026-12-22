import type { AgentTask } from "../../../packages/domain/src/agent.ts";

/**
 * 任务仍在后台推进（未进入终态）的状态集合。
 * 只把「真的还在跑 / 等待输入」算作分析中；scheduled / paused 不在此列。
 */
export const TASK_ANALYSIS_ACTIVE: ReadonlySet<AgentTask["status"]> = new Set([
  "queued",
  "running",
  "waiting_approval",
  "waiting_input",
]);

/**
 * 未进入终态、但已不再自行推进（在等用户回复 / 等审批）的状态。
 * 这些状态不应再画成「正在分析」的转圈，而应提示用户接下来要做什么。
 */
export const TASK_ANALYSIS_WAITING: ReadonlySet<AgentTask["status"]> = new Set([
  "waiting_input",
  "waiting_approval",
]);

/** 分析卡主文案 key：进行中 / 等待用户输入 / 等待审批。 */
export type TaskAnalysisLabelKey =
  | "chat.taskAnalysisInProgress"
  | "chat.taskAnalysisWaitingInput"
  | "chat.taskAnalysisWaitingApproval";

/** 分析卡的展示模型。 */
export type TaskAnalysisView = {
  task: AgentTask;
  /** 是否处于等待用户输入 / 审批（此时不显示转圈）。 */
  waiting: boolean;
  /** 主文案 key。 */
  labelKey: TaskAnalysisLabelKey;
  /** 等待输入时要补充的问题原文；其它情况为空。 */
  question: string | null;
  /** 仅在步骤真正推进后返回，避免「0/4 步」被误解成卡在第一步。 */
  progress: { done: number; total: number } | null;
};

/** 提取任务步骤里的已完成 / 总数；没有步骤时返回 null（不展示进度）。 */
export function taskStepCount(task: AgentTask): { done: number; total: number } | null {
  if (!task.plan || task.plan.length === 0) return null;
  return {
    done: task.plan.filter((step) => step.status === "succeeded").length,
    total: task.plan.length,
  };
}

/**
 * 把任务映射成分析卡的展示模型。
 *
 * - queued / running：显示「正在进行任务分析…」，有真实进展时附带进度；
 * - waiting_input：显示「等待你的回复…」并给出要补充的问题；
 * - waiting_approval：显示「等待你的审批…」；
 * - 终态（succeeded / failed / cancelled 等）不展示卡片，返回 undefined。
 */
export function taskAnalysisView(task: AgentTask | undefined): TaskAnalysisView | undefined {
  if (!task || !TASK_ANALYSIS_ACTIVE.has(task.status)) return undefined;
  const steps = taskStepCount(task);
  const waitingInput = task.status === "waiting_input";
  return {
    task,
    waiting: TASK_ANALYSIS_WAITING.has(task.status),
    labelKey: waitingInput
      ? "chat.taskAnalysisWaitingInput"
      : task.status === "waiting_approval"
        ? "chat.taskAnalysisWaitingApproval"
        : "chat.taskAnalysisInProgress",
    question: waitingInput ? (task.question ?? null) : null,
    progress: steps && steps.done > 0 ? steps : null,
  };
}
