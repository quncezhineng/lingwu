import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type AgentArtifact,
  type AgentIdentity,
  type AgentMemory,
  type AgentMemoryV2,
  type AgentNotification,
  type AgentTask,
  type AgentWorkspace,
  artifactChatBrief,
  createTaskSchema,
  type DealHabits,
  defaultAgentName,
  type Evidence,
  type FinanceTerms,
  type Goal,
  goalInputSchema,
  type Idea,
  type MemoryKind,
  type Monitor,
  monitorInputSchema,
  type RunEvent,
  TASK_DEFAULT_TIMEOUT_MS,
} from "../../../../packages/domain/src/agent.ts";
import type { AgentActionLogEntry } from "../../../../packages/domain/src/audit.ts";
import { goalsEnabled } from "../../../../packages/domain/src/features.ts";
import type {
  ActionProposal,
  Artifact,
  BrowserSession,
  Mail,
  ProposalInput,
} from "../../../../packages/domain/src/index.ts";
import type { EventCandidateInput } from "../../../../packages/domain/src/investor.ts";
import { isLongformReply } from "../../../../packages/domain/src/longform.ts";
import { resolveMonitorCurrency } from "../../../../packages/domain/src/monitor-currency.ts";
import type {
  OrchestrationNode,
  OrchestrationPlan,
} from "../../../../packages/domain/src/orchestration.ts";
import { MarketDataService } from "../../../../packages/integrations/src/market-data.ts";
import type { ActionService } from "../actions.ts";
import type { AgentMailService } from "../agent-mail/service.ts";
import {
  agentIdForThread,
  agentModelForThread,
  type PersistedAgentSpace,
  resolveAgentForAssignment,
} from "../agent-space.ts";
import { readApprovalSettings, shouldRequireApproval } from "../approval-settings.ts";
import type { BrowserService } from "../browser.ts";
import { ComputerService } from "../computer.ts";
import type { Config } from "../config.ts";
import { invokeConnection } from "../connectors/service.ts";
import type { CredentialVaultService } from "../credential-vault.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
import type { Files } from "../files.ts";
import { backgroundFailure } from "../log.ts";
import { resolveTaskNotifications, visibleNotifications } from "../notifications.ts";
import { SearchService } from "../search.ts";
import type { WorkspaceService } from "../workspace.ts";
import { ActionLogService } from "./action-log.ts";
import { AgentCollaborationService, type SendToAgentInput } from "./agent-collaboration.ts";
import { AnnouncementsService } from "./announcements.ts";
import { createBriefingScheduler } from "./briefing-scheduler.ts";
import { ConnectorFilings } from "./connector-filings.ts";
import { ConversationPriorityService } from "./conversation-priority.ts";
import { detectDealSignals } from "./deal-signal.ts";
import { DossiersService } from "./dossier.ts";
import { EventCalendarService } from "./event-calendar.ts";
import { judgeEventWithModel } from "./event-judge-model.ts";
import {
  EventTriageService,
  isMarketClosed,
  type JudgeHookResult,
  type JudgeResult,
  type TriageContext,
} from "./event-triage.ts";
import { analyzeSpending } from "./finance.ts";
import { FinancialsService } from "./financials.ts";
import { HindsightClient, type RecallMemory } from "./hindsight.ts";
import { saveLongformArtifact } from "./longform.ts";
import { generateMarketBriefing } from "./market-briefing.ts";
import { recallMemories } from "./memory-recall.ts";
import { SHARED_MEMORY_KEY } from "./memory-scope.ts";
import { executeModelTask } from "./model.ts";
import { readMonitoredPrice } from "./monitor-price.ts";
import { NotesService } from "./notes.ts";
import { OrchestratorService } from "./orchestrator.ts";
import {
  countPageDiff,
  describePageDiff,
  diffPage,
  pageLines,
  withoutRelativeTimes,
} from "./page-diff.ts";
import { PortfoliosService } from "./portfolios.ts";
import { type AlertNotifier, type PriceAlertRecord, PriceAlertsService } from "./price-alerts.ts";
import { summarizeReport, synthesizeResearch } from "./report-brief.ts";
import { generateResearchReport, researchSymbolSchema } from "./research.ts";
import { ThesisEvidenceService } from "./thesis-evidence.ts";
import { TrackingPlanService } from "./tracking-plan.ts";
import { WatchlistsService } from "./watchlists.ts";
import { LostLeaseError, type TaskContext, TaskWorker } from "./worker.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
/** A change watch's last saved page: its hash, relative-time-free fingerprint and lines. */
type MonitorPage = { id: string; hash?: string; timelessHash?: string; lines: string[] };
const date = () => new Date().toISOString();
const terminal = new Set(["succeeded", "failed", "cancelled"]);
/** 存量记忆迁移每批处理的条数，控制单次 maintain tick 的耗时与内存。 */
const MIGRATION_BATCH_SIZE = 200;

/**
 * 归一化记忆文本：忽略大小写、空白与标点，用于把 Hindsight 的语义命中
 * 回填到本地记忆记录（Hindsight 抽取的事实可能与原文有出入，需要模糊对齐）。
 */
function normalizeMemoryText(text: string): string {
  return text.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * 计算下一次监控时间。每日/每周提醒按中国市场常用时区 Asia/Shanghai
 * 解释 timeOfDay；旧数据没有 schedule 时继续沿用 intervalMinutes。
 */
export function nextMonitorCheckAt(
  monitor: Pick<Monitor, "schedule" | "timeOfDay" | "weekday" | "intervalMinutes">,
  now = new Date(),
) {
  const schedule = monitor.schedule ?? "interval";
  if (schedule === "interval")
    return new Date(now.getTime() + monitor.intervalMinutes * 60000).toISOString();

  const [hour, minute] = (monitor.timeOfDay ?? "09:00").split(":").map(Number);
  const shanghaiOffset = 8 * 60 * 60000;
  const local = new Date(now.getTime() + shanghaiOffset);
  let dayOffset = 0;
  if (schedule === "weekly") {
    // JS 周日为 0；产品里 1=周一、7=周日。
    const currentWeekday = local.getUTCDay() || 7;
    dayOffset = ((monitor.weekday ?? 5) - currentWeekday + 7) % 7;
  }
  const candidate = new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + dayOffset,
      hour,
      minute,
    ) - shanghaiOffset,
  );
  if (candidate.getTime() <= now.getTime())
    candidate.setUTCDate(candidate.getUTCDate() + (schedule === "weekly" ? 7 : 1));
  return candidate.toISOString();
}

/** 工具结果里每条自由文本保留的最大字符数；超出即截断并标注省略量。 */
const STATUS_TEXT_LIMIT = 500;
/** 工具结果里每类集合保留的最大条数（按 updated_at DESC 取最近的），避免无上限膨胀。 */
const STATUS_LIST_LIMIT = 60;

/** 截断长正文，保留开头；`undefined`/空串原样返回，避免造出 `"undefined…"`。 */
function clip(value: unknown, limit = STATUS_TEXT_LIMIT): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value.length <= limit
    ? value
    : `${value.slice(0, limit)}…(省略 ${value.length - limit} 字)`;
}

/**
 * 把完整的工作区快照压成 `agent_status` 工具能安全下发的精简版。
 *
 * 完整 `snapshot()` 会带上全部任务、产物、记忆、通知连同正文；用户用得越久这份
 * JSON 越大（实测已到 MB 级）。它会被 CopilotKit 作为一条工具结果**原样持久化**进
 * 线程，而云端读线程的 `getThreadMessages` 没有分页——于是这条几 MB 的记录会让
 * 「打开会话」每次都整段下载，前端长时间停在「加载对话」。
 *
 * 模型读 `agent_status` 只为知道「现在有哪些任务/目标/点子、各自什么状态」，并不
 * 需要产物全文或记忆正文。这里只保留判断状态所需的小字段，长正文统一截断，把单次
 * 工具结果从 MB 级压回几十 KB。
 */
export function summarizeWorkspace(snapshot: AgentWorkspace, withGoals: boolean) {
  // 非目标模式沿用旧行为：过滤掉挂在目标下的 plan 点子。
  const ideas = snapshot.ideas.filter(
    (idea) => withGoals || (idea.kind !== "plan" && typeof idea.input.goalId !== "string"),
  );
  return {
    ...(withGoals ? { goals: snapshot.goals } : {}),
    tasks: snapshot.tasks.slice(0, STATUS_LIST_LIMIT).map((task) => ({
      id: task.id,
      title: task.title,
      kind: task.kind,
      status: task.status,
      plan: task.plan.map((step) => ({ title: step.title, status: step.status })),
      result: clip(task.result),
      updatedAt: task.updatedAt,
    })),
    monitors: snapshot.monitors
      .slice(0, STATUS_LIST_LIMIT)
      .map(({ goalId, milestoneId, ...monitor }) =>
        withGoals ? { goalId, milestoneId, ...monitor } : monitor,
      ),
    ideas: ideas.slice(0, STATUS_LIST_LIMIT).map((idea) => ({
      id: idea.id,
      title: idea.title,
      kind: idea.kind,
      status: idea.status,
      reason: clip(idea.reason, 300),
    })),
    memories: snapshot.memories.slice(0, STATUS_LIST_LIMIT).map((memory) => ({
      id: memory.id,
      text: clip(memory.text, 300),
      category: memory.category,
      createdAt: memory.createdAt,
    })),
    artifacts: snapshot.artifacts.slice(0, STATUS_LIST_LIMIT).map((artifact) => ({
      id: artifact.id,
      taskId: artifact.taskId,
      kind: artifact.kind,
      title: artifact.title,
    })),
    notifications: snapshot.notifications.slice(0, STATUS_LIST_LIMIT).map((notification) => ({
      id: notification.id,
      title: clip(notification.title, 200),
      body: clip(notification.body, 300),
      createdAt: notification.createdAt,
      read: notification.read,
    })),
  };
}

export class AgentService {
  readonly worker: TaskWorker;
  readonly search: SearchService;
  readonly market: MarketDataService;
  readonly watchlists: WatchlistsService;
  readonly portfolios: PortfoliosService;
  readonly notes: NotesService;
  readonly financials: FinancialsService;
  /** 标的公告（F3 详情页）：按市场路由来源 + 缓存 + 降级。 */
  readonly announcements: AnnouncementsService;
  /** 事件日历（WK-04）：按市场路由来源 + 缓存 + 降级，供底座与简报复用。 */
  readonly eventCalendar: EventCalendarService;
  /** 标的底座（WK-01）：九类字段收口 + 候选自动填充。 */
  readonly dossiers: DossiersService;
  readonly priceAlerts: PriceAlertsService;
  /** 多 Agent 编排（M2）：拆解 DAG、依赖调度、汇总。 */
  readonly orchestrator: OrchestratorService;
  /** 同级 Agent 的持久异步消息与延迟回复。 */
  readonly collaboration: AgentCollaborationService;
  /** 用户私聊优先：暂停并在私聊结束后恢复同 Agent 的后台任务。 */
  readonly conversationPriority: ConversationPriorityService;
  /** 多 Agent 记忆引擎（Hindsight），未配置时降级为本地关键词召回。 */
  readonly memory: HindsightClient;
  /** 事件两级判级 + 信息流（R2）：push 进通知收件箱，其余进信息流。 */
  readonly events: EventTriageService;
  /** 研报 → 跟踪计划（R4）。 */
  readonly trackingPlans: TrackingPlanService;
  /** 论点证据判定（R3）：绑定信号才判定，缺数据明说缺数据。 */
  readonly thesisEvidence: ThesisEvidenceService;
  /** Agent 动作审计（R6）：做过什么、能不能撤。 */
  readonly actionLog: ActionLogService;
  /** 智能体邮箱任务终态回调（app.ts 注入）：把智能体产出的回复落成待批准草稿。 */
  emailTaskSettled?: (owner: string, task: AgentTask) => Promise<void>;
  /** 智能体邮箱服务（app.ts 注入）：供任务与对话工具读写当前智能体邮箱。 */
  agentMail?: AgentMailService;
  /**
   * 通知外发（app.ts 注入）：站内通知写成之后再投递到账号已启用的通知连接。
   * 只对新插入的通知触发；去重命中的通知不再重复外发。
   */
  notifyDispatcher?: (owner: string, notification: AgentNotification) => Promise<void>;
  private readonly briefings: ReturnType<typeof createBriefingScheduler>;
  private maintenance?: ReturnType<typeof setInterval>;
  private refreshing = false;
  private readonly briefInflight = new Map<string, Promise<AgentArtifact>>();
  /** 事件订阅驱动（P1-2）的消费游标：已消费到的最新全局事件 seq，进程内状态。 */
  private eventCursorSeq = "";
  constructor(
    readonly db: Store,
    readonly config: Config,
    readonly workspace: WorkspaceService,
    readonly files: Files,
    readonly actions: ActionService,
    readonly browser: BrowserService,
    readonly computer: ComputerService = new ComputerService(db, config),
    market: MarketDataService = new MarketDataService({ symbolCatalogCacheDir: config.dataDir }),
    search?: SearchService,
    readonly vault?: CredentialVaultService,
  ) {
    this.search = search ?? new SearchService(db, config.webSearchApiKey);
    this.market = market;
    this.watchlists = new WatchlistsService(db, market);
    this.portfolios = new PortfoliosService(db, market);
    this.notes = new NotesService(db);
    this.financials = new FinancialsService(db);
    this.announcements = new AnnouncementsService({
      // 连接器兜底（P3）：内置来源取不到数据或失败时用用户已连的公告类连接器补位；
      // 港股没有内置来源，连接器即唯一来源。
      connector: new ConnectorFilings({
        invoke: (owner, slug, tool, args, options) =>
          invokeConnection({ db, config, files: this.files }, owner, slug, tool, args, options),
      }),
    });
    this.priceAlerts = new PriceAlertsService(db, market);
    this.eventCalendar = new EventCalendarService();
    this.dossiers = new DossiersService(db, {
      announcements: this.announcements,
      events: this.eventCalendar,
      financials: this.financials,
      notes: this.notes,
    });
    this.memory = new HindsightClient({
      baseUrl: config.hindsightBaseUrl,
      apiKey: config.hindsightApiKey,
    });
    this.thesisEvidence = new ThesisEvidenceService({ db, market, search: this.search });
    this.events = new EventTriageService({
      db,
      notify: (owner, title, body, key) => this.notify(owner, title, body, undefined, key),
      quiet: (_owner, now) => isMarketClosed(now),
      judge: (owner, candidate, context, rules) =>
        this.judgeEvent(owner, candidate, context, rules),
    });
    this.actionLog = new ActionLogService({
      db,
      undo: (owner, entry) => this.undoAction(owner, entry),
    });
    this.trackingPlans = new TrackingPlanService({
      db,
      createAlert: (owner, input) => this.priceAlerts.create(owner, { ...input, enabled: true }),
      createThesis: (owner, input) =>
        this.notes.create(owner, {
          symbol_code: input.symbol_code,
          type: "THESIS",
          title: input.title,
          content: input.content,
          status: "ACTIVE",
        }),
      audit: (owner, input) =>
        this.actionLog
          .record(owner, {
            kind: "plan",
            action: `跟踪计划落地：${input.plan.name ?? input.plan.symbol}`,
            target: {
              symbol: input.plan.symbol,
              ...(input.plan.name ? { resource: input.plan.name } : {}),
            },
            refs: {
              planId: input.plan.id,
              ...(input.alertIds[0] ? { alertId: input.alertIds[0] } : {}),
              ...(input.noteIds[0] ? { noteId: input.noteIds[0] } : {}),
            },
            detail: `建了 ${input.alertIds.length} 条价格提醒和 ${input.noteIds.length} 条跟踪论点`,
            key: `plan:${input.plan.id}`,
          })
          .then(() => undefined),
    });
    this.collaboration = new AgentCollaborationService(db, (owner, input, key, held, threadId) =>
      this.createTask(owner, input, key, held, threadId),
    );
    this.worker = new TaskWorker(db, (owner, task, context) => this.execute(owner, task, context), {
      settled: (owner, task) => this.onTaskSettled(owner, task),
    });
    this.conversationPriority = new ConversationPriorityService(db, (taskId) =>
      this.worker.abort(taskId),
    );
    this.orchestrator = new OrchestratorService(db, {
      createSubtask: (owner, plan, node) => this.createSubtask(owner, plan, node),
      resolveAgent: (owner, agentTemplate) =>
        resolveAgentForAssignment(this.db, owner, agentTemplate).then((a) => a?.id),
      review: (owner, plan, node) => this.reviewSubtask(owner, plan, node),
      finalize: (owner, plan) => this.finalizeOrchestration(owner, plan),
      notifyFailed: (owner, plan, reason) => this.notifyOrchestrationFailed(owner, plan, reason),
    });
    // Daily briefing: enqueue one durable task per owner per UTC date. Opt-in via
    // BRIEFING_SCHEDULE_ENABLED so tests and manual demo runs never spawn tasks.
    this.briefings = createBriefingScheduler({
      db,
      enqueue: (owner, date, attempt) =>
        this.createTask(
          owner,
          {
            kind: "market_briefing",
            title: `每日市场简报 · ${date}`,
            prompt:
              "Generate the daily market briefing from overnight indexes and the user's watchlists.",
            input: { date, scheduled_for: `${date}T00:00:00.000Z`, trigger: "schedule", attempt },
          },
          `market-briefing:${owner}:${date}:${attempt}`,
        ),
    });
  }
  start() {
    this.worker.start();
    // Maintenance is independent of the HTTP response and reconciles durable records.
    void this.maintain().catch((error) => backgroundFailure("initial maintenance", error));
    this.maintenance = setInterval(() => {
      void this.maintain().catch((error) => backgroundFailure("maintenance", error));
    }, 60000);
  }
  async stop() {
    if (this.maintenance) clearInterval(this.maintenance);
    this.maintenance = undefined;
    await this.worker.stop();
    while (this.refreshing) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  private async maintain() {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      // 进程在私聊中途退出时，租约到期后恢复被抢占的任务，不留下永久暂停。
      await this.conversationPriority.recoverStale();
      // 子任务已终态、但进程在解锁下游或汇总前退出时，按持久计划补做推进。
      for (const { owner, value } of await this.db.scanByStatuses<Pick<OrchestrationPlan, "id">>(
        "orchestration_plans",
        ["running"],
        ["id"],
      ))
        await this.orchestrator
          .recover(owner, value.id)
          .catch((error) => backgroundFailure("orchestration recovery", error));
      // Agent 接收任务已完成、但回复任务尚未登记时，补建同一条幂等回复任务。
      for (const { owner, value } of await this.db.scan<{
        taskId: string;
        replyTaskId?: string;
      }>("agent_messages", ["taskId", "replyTaskId"])) {
        if (value.replyTaskId) continue;
        const task = await this.db.get<AgentTask>(owner, "tasks", value.taskId);
        if (task)
          await this.collaboration
            .settle(owner, task)
            .catch((error) => backgroundFailure("agent message recovery", error));
      }
      // 过期的复核不再等你的答复：收尾之后，它就不该继续点亮「通知」上的提示。
      for (const { owner, value } of await this.actions.expireStale())
        await resolveTaskNotifications(this.db, owner, value.taskId);
      // Recover publications if the process exited after committing an outcome.
      // 事件订阅驱动（P1-2）：优先按全局 seq 增量消费 task_completed 事件触发发布，
      // 只处理新落的事件；全表扫描保留为进程重启/游标缺失时的兜底（幂等，publishedAt 去重）。
      await this.publishPendingOutcomes();
      for (const { owner, value } of await this.db.scan<Pick<Monitor, "status" | "taskId">>(
        "monitors",
        ["status", "taskId"],
      ))
        await this.activateMonitor(owner, value);
      for (const { owner, value } of await this.db.scan<PriceAlertRecord>("price_alerts")) {
        if (!PriceAlertsService.isDue(value)) continue;
        await this.priceAlerts
          .check(owner, value.id, this.alertNotifier(owner))
          .catch((error) => backgroundFailure("price alert check", error));
      }
      // Daily briefing: durable task creation, idempotent per owner and UTC date.
      await this.briefings
        .runOnce()
        .catch((error) => backgroundFailure("briefing schedule", error));
      // 只取有笔记的 owner（DISTINCT owner），不再每分钟把所有笔记正文搬回来。
      const thesisOwners = await this.db.owners("notes");
      for (const owner of thesisOwners)
        await this.notes
          .runThesisCheck(owner, {
            notify: async (title, body, key) => this.notify(owner, title, body, undefined, key),
            // 绑定了可观测信号的论点走自动判定；没绑定的仍按"待人工确认"处理。
            evaluate: (note) => this.thesisEvidence.evaluateCheck(owner, note),
            // 论点状态变化也由判级层决定要不要打扰。
            onVerdict: async (note, check) => {
              if (check.outcome === "valid") return;
              // R6 审计：论点被自动改判是"agent 自己动了你的结论"，必须留痕。
              // 不可撤销——证据变化是事实，撤销一条审计不会让论点重新成立。
              if (check.outcome === "invalid")
                await this.actionLog
                  .record(owner, {
                    kind: "thesis",
                    action: `论点被判失效：${note.title}`,
                    actor: "worker",
                    target: { symbol: note.symbol_code },
                    refs: { noteId: note.id },
                    detail: check.reasons?.join("；") || check.note || "绑定证据触发失效条件",
                    key: `thesis:${note.id}:${check.checked_at}`,
                  })
                  .catch((error) => backgroundFailure("action log: thesis", error));
              await this.events
                .ingest(owner, {
                  type: "thesis_risk",
                  symbol: note.symbol_code,
                  title:
                    check.outcome === "invalid"
                      ? `${note.symbol_code} 论点不再成立`
                      : `${note.symbol_code} 论点受威胁`,
                  body: check.note ?? "",
                  source: "thesis_check",
                })
                .catch((error) => backgroundFailure("thesis event", error));
            },
          })
          .catch((error) => backgroundFailure("thesis check", error));
      for (const { owner, value } of await this.db.scanByStatuses<
        Pick<Idea, "id" | "taskId" | "status">
      >("ideas", ["accepted"], ["id", "taskId", "status"]))
        if (value.taskId && !(await this.db.get(owner, "tasks", value.taskId)))
          await this.decideIdea(owner, value.id, "accept").catch(async (error) => {
            backgroundFailure("recover accepted idea", error);
            await this.notify(
              owner,
              "Accepted idea needs attention",
              "Open the idea again after making room for another task.",
              undefined,
              `idea-recovery:${value.id}`,
            );
          });
      for (const { owner, value } of await this.db.scan<{ id: string; lastIdeasAt?: string }>(
        "agent-settings",
        ["id", "lastIdeasAt"],
      )) {
        if (value.id !== "identity") continue;
        if (!value.lastIdeasAt || Date.now() - Date.parse(value.lastIdeasAt) > 15 * 60000)
          await this.refreshIdeas(owner).catch((error) =>
            backgroundFailure("idea source refresh", error),
          );
      }
      // 存量记忆迁移到 Hindsight：每 owner 每 tick 推进一小批，分批 + 断点续传。
      if (this.memory.enabled) {
        for (const owner of await this.db.owners("memories")) {
          await this.migrateMemories(owner).catch((error) =>
            backgroundFailure("memory migration", error),
          );
        }
      }
    } finally {
      this.refreshing = false;
    }
  }
  async ensure(owner: string): Promise<boolean> {
    const created = await this.db.insertIfAbsent(owner, "agent-settings", {
      id: "identity",
      name: defaultAgentName,
      tone: "warm",
    });
    // 返回是否为「首次建档」：调用方（openWorkspace）据此判定注册时刻，
    // 只在真正新建工作区时触发一次性副作用（如邀请归因发奖）。
    return created !== null;
  }
  async snapshot(owner: string): Promise<AgentWorkspace> {
    await this.ensure(owner);
    // 首页快照：七八类记录合并成一次查询，并在 SQL 层裁掉界面用不到的巨型 `evidence`
    // 正文（见 `Store.snapshotKinds`）。此前是逐 kind 各发一次 `list`，再串一次心跳查询，
    // 异地库下固定要好几秒；现在往返降到一轮，出网量也大幅下降。
    // 身份与心跳是单条记录，和上面的批量读并行发出，不再串行追加一次往返。
    const [kinds, identity, heartbeat] = await Promise.all([
      this.db.snapshotKinds(owner, [
        "tasks",
        "goals",
        "monitors",
        "ideas",
        "memories",
        "agent-artifacts",
        "notifications",
      ]),
      this.db.get<AgentIdentity>(owner, "agent-settings", "identity"),
      this.db.get<{ lastTickAt: string }>("system", "worker-status", "tasks"),
    ]);
    // 记录按 kind 分组返回，此处按各自的领域类型取用；`tasks` / `agent-artifacts`
    // 的 evidence 正文已被 SQL 裁掉，但类型仍是完整记录（列表层不使用被裁字段）。
    const rows = kinds as unknown as {
      tasks: AgentTask[];
      goals: Goal[];
      monitors: Monitor[];
      ideas: Idea[];
      memories: AgentMemory[];
      "agent-artifacts": AgentArtifact[];
      notifications: AgentNotification[];
    };
    return {
      tasks: rows.tasks,
      goals: rows.goals,
      monitors: rows.monitors,
      ideas: rows.ideas,
      memories: rows.memories,
      artifacts: rows["agent-artifacts"],
      notifications: visibleNotifications(rows.notifications),
      identity: identity ?? { name: defaultAgentName, tone: "warm" },
      worker: {
        running:
          this.worker.running ||
          Boolean(heartbeat && Date.now() - Date.parse(heartbeat.lastTickAt) < 15000),
        lastTickAt: heartbeat?.lastTickAt ?? this.worker.lastTickAt,
      },
    };
  }
  /**
   * `agent_status` 工具专用：返回**精简**的工作区快照（见 `summarizeWorkspace`）。
   *
   * 不再直接把完整 `snapshot()` 交给模型——那份 JSON 会随使用量涨到 MB 级并被
   * CopilotKit 持久化成一条巨型工具结果，拖垮「打开会话」。这里保留状态判断所需
   * 的小字段，长正文截断。
   */
  async agentStatus(owner: string) {
    return summarizeWorkspace(await this.snapshot(owner), goalsEnabled);
  }
  async getTask(owner: string, id: string) {
    const task = await this.db.get<AgentTask>(owner, "tasks", id);
    if (!task) throw new AppError("Task not found", 404);
    return task;
  }
  async detail(owner: string, id: string) {
    const task = await this.getTask(owner, id);
    const files = (await this.db.list<Artifact>(owner, "files")).filter((file) =>
      task.artifactIds.includes(file.id),
    );
    const browsers = (await this.db.list<BrowserSession>(owner, "browsers")).filter((browser) =>
      [task.state.browserId, task.state.sessionId].includes(browser.id),
    );
    return {
      task,
      files: files.map((file) => this.files.signed(owner, file)),
      browsers: browsers.map((browser) => this.browser.decorate(owner, browser)),
      events: (await this.db.list<RunEvent>(owner, "run-events"))
        .filter((e) => e.taskId === id)
        .sort((a, b) => a.date.localeCompare(b.date)),
      artifacts: (await this.db.list<AgentArtifact>(owner, "agent-artifacts")).filter(
        (a) => a.taskId === id,
      ),
    };
  }
  async sendToAgent(
    owner: string,
    input: SendToAgentInput,
    fromAgentId: string,
    idempotencyKey?: string,
    parentTaskId?: string,
  ) {
    return this.collaboration.send(owner, input, fromAgentId, idempotencyKey, parentTaskId);
  }

  async prioritizeConversation(owner: string, threadId: string) {
    return this.conversationPriority.begin(owner, threadId);
  }

  async createTask(
    owner: string,
    raw: unknown,
    idempotencyKey?: string,
    held = false,
    threadId?: string,
  ) {
    const input = createTaskSchema.parse(raw);
    // Monitoring rules own their execution tasks. Direct delegation would create
    // an orphan task that cannot be checked or resumed without a real rule.
    if (input.kind === "monitor" && !held)
      throw new AppError(
        "Create this reminder through the monitoring setup before starting it.",
        422,
        "TASK_SETUP_REQUIRED",
      );
    const id = idempotencyKey ? hash(`task:${idempotencyKey}`) : randomUUID();
    const existing = await this.db.get<AgentTask>(owner, "tasks", id);
    if (existing) return existing;
    if (input.milestoneId && !input.goalId) throw new AppError("A milestone requires a goal", 422);
    const goal = input.goalId ? await this.db.get<Goal>(owner, "goals", input.goalId) : null;
    if (input.goalId && !goal) throw new AppError("Goal not found", 404);
    if (input.milestoneId && !goal?.milestones.some((m) => m.id === input.milestoneId))
      throw new AppError("Milestone not found in this goal", 404);
    if (
      (await this.db.list<AgentTask>(owner, "tasks")).filter((t) => !terminal.has(t.status))
        .length >= 100
    )
      throw new AppError("Finish or cancel some tasks before adding more", 409);
    const preemptedGeneration =
      !held && goal?.status !== "paused" && threadId
        ? await this.conversationPriority.active(owner, threadId)
        : undefined;
    const titles =
      input.kind === "document"
        ? [
            "Find the source document",
            "Fill a new copy",
            "Prepare a reply",
            "Wait for your decision",
            "Record the outcome",
          ]
        : input.kind === "monitor"
          ? ["Check the source", "Compare with the last observation", "Report a meaningful change"]
          : input.kind === "finance"
            ? ["Validate transactions", "Calculate the summary", "Save your tracker"]
            : input.kind === "market_briefing"
              ? ["Collect overnight market data", "Scan your watchlists", "Write the briefing"]
              : input.kind === "research"
                ? [
                    "Load market data",
                    "Gather news and peer quotes",
                    "Estimate a valuation range",
                    "Write the report",
                  ]
                : [
                    "Understand the outcome",
                    "Plan the work",
                    "Use connected tools",
                    "Return a result",
                  ];
    const task: AgentTask = {
      id,
      title: input.title ?? input.prompt.slice(0, 90),
      prompt: input.prompt,
      kind: input.kind,
      goalId: input.goalId,
      milestoneId: input.milestoneId,
      threadId: threadId || undefined,
      status:
        held || goal?.status === "paused" || preemptedGeneration !== undefined
          ? "paused"
          : "queued",
      plan: titles.map((title, i) => ({ id: String(i), title, status: "pending" })),
      evidence: [],
      input: input.input,
      state: {
        connectionId: (await this.workspace.connection(owner))?.id ?? null,
        ...(held && input.kind === "monitor" ? { initializingMonitor: true } : {}),
        ...(preemptedGeneration !== undefined
          ? {
              conversationPreemption: {
                generation: preemptedGeneration,
                previousStatus: "queued",
              },
            }
          : {}),
      },
      createdAt: date(),
      updatedAt: date(),
      // FIFO 入队时间（不可变）：暂停/恢复不修改它，恢复后的任务仍守原队列位置。
      enqueuedAt: date(),
      // 任务级超时：显式传入优先，否则按 kind 默认兜底（见 TASK_DEFAULT_TIMEOUT_MS）。
      // monitor 是周期性任务，不设任务级 deadline（其 scheduled 循环由规则自身状态机驱动）。
      // 排队期间不计时，worker 只在 running 且已过期时判超时。
      ...(input.deadlineAt || TASK_DEFAULT_TIMEOUT_MS[input.kind]
        ? {
            deadlineAt:
              input.deadlineAt ??
              new Date(Date.now() + (TASK_DEFAULT_TIMEOUT_MS[input.kind] ?? 0)).toISOString(),
          }
        : {}),
      attempts: 0,
      leaseId: null,
      leaseUntil: null,
      artifactIds: [],
      ...(input.orchestrationId ? { orchestrationId: input.orchestrationId } : {}),
      ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
      ...(input.delegatedBy ? { delegatedBy: input.delegatedBy } : {}),
      ...(input.assignedAgent ? { assignedAgent: input.assignedAgent } : {}),
    };
    await this.ensure(owner);
    const inserted = await this.db.insertIfAbsent(owner, "tasks", task);
    // P0 事件日志：任务创建即落一条 task_created（旁路审计，失败只记日志）。
    if (inserted)
      await this.db
        .appendEvent(owner, "task", id, "task_created", {
          id,
          title: task.title,
          kind: task.kind,
          status: task.status,
          threadId: task.threadId,
          goalId: task.goalId,
          milestoneId: task.milestoneId,
          plan: task.plan,
          evidence: task.evidence,
          input: task.input,
          state: task.state,
          createdAt: task.createdAt,
          enqueuedAt: task.enqueuedAt,
          attempts: 0,
          orchestrationId: task.orchestrationId,
          parentTaskId: task.parentTaskId,
          delegatedBy: task.delegatedBy,
          assignedAgent: task.assignedAgent,
        })
        .catch((error) => backgroundFailure("append task event", error));
    // R6 审计：任务派发是 agent 主动替你做的事，必须能在审计日志里看到并撤销。
    if (inserted)
      await this.actionLog
        .record(owner, {
          kind: "task",
          action: `派发${input.kind === "research" ? "个股研究" : "托管任务"}：${task.title}`,
          actor: threadId ? "assistant" : "user",
          outcome: task.status === "paused" ? "pending" : "ok",
          ...(input.input?.symbol && typeof input.input.symbol === "string"
            ? { target: { symbol: input.input.symbol } }
            : {}),
          refs: { taskId: id },
          detail: `执行计划 ${task.plan.length} 步；${task.status === "paused" ? "当前暂停，等你确认后开始" : "已进入队列"}`,
          ...(threadId ? { threadId } : {}),
          key: `task:${id}`,
        })
        .catch((error) => backgroundFailure("action log: task", error));
    return (await this.db.get<AgentTask>(owner, "tasks", id)) ?? task;
  }
  async control(owner: string, id: string, action: "pause" | "resume" | "cancel" | "retry") {
    const task = await this.getTask(owner, id);
    if (action === "cancel" && task.status === "succeeded")
      throw new AppError("This task is already complete", 409);
    if (action === "retry" && task.status !== "failed")
      throw new AppError("Only failed tasks can be retried", 409);
    if (action === "resume" && task.status !== "paused")
      throw new AppError("Only paused tasks can be resumed", 409);
    if (action === "pause" && (terminal.has(task.status) || task.status === "paused")) return task;
    if (task.kind === "monitor" && (action === "resume" || action === "retry")) {
      const monitorId = typeof task.input.monitorId === "string" ? task.input.monitorId : "";
      const monitor = monitorId ? await this.db.get<Monitor>(owner, "monitors", monitorId) : null;
      if (!monitor || monitor.taskId !== task.id)
        throw new AppError(
          "This reminder needs to be set up again before it can continue.",
          409,
          "TASK_SETUP_REQUIRED",
        );
      // Both UI entry points must activate the monitor before a worker can claim its task.
      await this.controlMonitor(owner, monitorId, "resume");
      const resumed = await this.getTask(owner, id);
      await this.db.put(owner, "run-events", {
        id: randomUUID(),
        taskId: id,
        kind: "status",
        date: date(),
        title: `Task ${resumed.status}`,
        detail: "Changed by you",
      });
      await this.db
        .appendEvent(owner, "task", id, "task_resumed", { status: resumed.status })
        .catch((error) => backgroundFailure("append task event", error));
      return resumed;
    }
    const status =
      action === "cancel"
        ? "cancelled"
        : action === "pause"
          ? "paused"
          : task.actionId
            ? "waiting_approval"
            : "queued";
    if (action === "retry" && task.actionId) {
      const a = await this.db.get<ActionProposal>(owner, "actions", task.actionId);
      if (a && a.status !== "succeeded")
        throw new AppError(
          "Check the reviewed action before retrying; its outcome may be uncertain. Start a new task when reconciled.",
          409,
        );
    }
    const updated = await this.db.compareAndSwap<AgentTask>(
      owner,
      "tasks",
      id,
      { status: task.status, leaseId: task.leaseId ?? null },
      {
        status,
        leaseId: null,
        leaseUntil: null,
        error: null,
        updatedAt: date(),
        result:
          action === "cancel"
            ? "Stopped by you."
            : action === "pause"
              ? "Paused. Resume when you're ready."
              : "",
      },
    );
    if (!updated) throw new AppError("Task changed; refresh and try again", 409);
    this.worker.abort(id);
    if (task.kind === "monitor")
      await this.db.compareAndSwap(
        owner,
        "monitors",
        String(task.input.monitorId),
        {},
        {
          status: action === "cancel" ? "stopped" : action === "pause" ? "paused" : "active",
          nextCheckAt: date(),
          // Clearing the error fences out a failure reconcile that read the task before this.
          ...(action === "resume" || action === "retry" ? { error: null } : {}),
        },
      );
    if (action === "cancel" && task.actionId) {
      const proposal = await this.db.get<ActionProposal>(owner, "actions", task.actionId);
      if (proposal?.status === "awaiting_review")
        await this.actions.decide(owner, proposal.id, proposal.hash, "deny");
    }
    // 取消和重试都是「这件事我已经处理过了」：留下的未读通知不再点亮「通知」上的提示。
    if (action === "cancel" || action === "retry")
      await resolveTaskNotifications(this.db, owner, id);
    await this.db.put(owner, "run-events", {
      id: randomUUID(),
      taskId: id,
      kind: "status",
      date: date(),
      title: `Task ${status}`,
      detail: "Changed by you",
    });
    // P0 事件日志：暂停/取消/恢复/重试各落一条对应事件。
    // resume/retry 不改 enqueuedAt（payload 里保留原值），任务恢复后仍按原入队时间排队。
    await this.db
      .appendEvent(
        owner,
        "task",
        id,
        action === "pause"
          ? "task_paused"
          : action === "cancel"
            ? "task_cancelled"
            : "task_resumed",
        { status, ...(task.enqueuedAt ? { enqueuedAt: task.enqueuedAt } : {}) },
      )
      .catch((error) => backgroundFailure("append task event", error));
    return updated;
  }
  /** Stop work the user just cancelled from the chat stop button. */
  async cancelOpenThreadTasks(owner: string, threadId: string) {
    if (!threadId) return;
    const open = new Set<AgentTask["status"]>(["queued", "running", "scheduled"]);
    const tasks = await this.db.list<AgentTask>(owner, "tasks");
    for (const task of tasks) {
      if (task.threadId !== threadId || !open.has(task.status)) continue;
      try {
        await this.control(owner, task.id, "cancel");
      } catch (error) {
        if (error instanceof AppError && error.status === 409) continue;
        throw error;
      }
    }
  }
  async answer(
    owner: string,
    id: string,
    answer: string,
    fields?: Record<string, string | boolean>,
  ) {
    const task = await this.getTask(owner, id);
    if (task.status !== "waiting_input")
      throw new AppError("This task is not waiting for input", 409);
    const next = await this.db.compareAndSwap<AgentTask>(
      owner,
      "tasks",
      id,
      { status: "waiting_input" },
      {
        status: "queued",
        question: null,
        input: { ...task.input, ...(fields ? { fields } : {}) },
        state: {
          ...task.state,
          answer,
          answeredQuestion: task.question ?? null,
          answeredAt: date(),
        },
        updatedAt: date(),
      },
    );
    if (!next) throw new AppError("Task changed; refresh and try again", 409);
    // 用户已经补充了信息，这条任务要你回答的通知就算处理完了。
    await resolveTaskNotifications(this.db, owner, id);
    return next;
  }
  /**
   * 写入一条结构化记忆（多 Agent 记忆系统的统一入口）。
   *
   * 供 `remember_fact` / `write_memory` 工具与投融资决策规则兜底共用：
   *   - 幂等 id = sha256(agentId + kind + text)，insertIfAbsent 去重
   *   - 双写 Hindsight 记忆引擎（retain 失败静默降级，不阻断主流程）
   */
  async saveMemory(
    owner: string,
    input: {
      agentId: string;
      kind: MemoryKind;
      text: string;
      body?: string;
      source: string;
      category?: AgentMemory["category"];
      tags?: string[];
      financeTerms?: FinanceTerms;
      dealHabits?: DealHabits;
      taskId?: string;
      threadId?: string;
      artifactId?: string;
    },
  ): Promise<AgentMemoryV2> {
    const { agentId, kind, text } = input;
    // 自动沉淀 / 对话生成的记忆常不携带 category；按 kind 推断默认类别，
    // 避免记忆页面因缺失分类而全部回退到「关注领域」（前端兜底值）。
    const DEFAULT_CATEGORY_BY_KIND: Partial<Record<MemoryKind, AgentMemory["category"]>> = {
      fact: "关注领域",
      thesis: "关注标的",
      analysis: "分析习惯",
      decision: "投资目标",
    };
    const category = input.category ?? DEFAULT_CATEGORY_BY_KIND[kind];
    const value: AgentMemoryV2 = {
      id: createHash("sha256").update(`${agentId}:${kind}:${text}`).digest("hex"),
      agentId,
      kind,
      text,
      ...(input.body ? { body: input.body } : {}),
      source: input.source,
      ...(category ? { category } : {}),
      ...(input.tags?.length ? { tags: input.tags } : {}),
      ...(input.financeTerms ? { financeTerms: input.financeTerms } : {}),
      ...(input.dealHabits ? { dealHabits: input.dealHabits } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.artifactId ? { artifactId: input.artifactId } : {}),
      createdAt: date(),
    };
    await this.db.insertIfAbsent(owner, "memories", value);
    // 双写 Hindsight：document_id = value.id 让 retain 幂等（同 id 重写覆盖，天然去重）。
    await this.memory.retain(owner, agentId, text, value.id).catch(() => {});
    return value;
  }

  /**
   * 召回记忆：语义优先（Hindsight recall），关键词兜底。
   *
   * 「作用域」始终由调用方传入的 candidates 决定（本地 DB 是权威，不跨 Agent、
   * 不跨频道串味）；Hindsight 只在这个候选集内做语义排序，因此不会把别的
   * Agent / 频道的记忆串进来。bankIds 与 candidates 同源（都用 memoryScopeKeys），
   * 保证「查哪个 bank」和「本地筛哪些记忆」严格一致。
   *
   * 命中回填：写入时用了 document_id = 本地记忆 id，所以优先按 id 对齐；抽取过
   * 的事实可能与原文有出入，再退一步按归一化文本对齐。模型最终拿到的仍是本地
   * 那批带完整元数据（kind/source/category）的权威记忆。
   *
   * Hindsight 未配置、超时、失败或没有命中时，直接返回本地关键词结果，行为与
   * 接入前完全一致。
   */
  async recallMemories(
    owner: string,
    options: {
      /** 本次要查询的 Hindsight bank，通常来自 memoryScopeKeys(scope)。 */
      bankIds: readonly string[];
      query: string;
      /** 已按作用域过滤好的本地候选记忆（权威存储）。 */
      candidates: readonly AgentMemoryV2[];
      limit?: number;
    },
  ): Promise<AgentMemoryV2[]> {
    const limit = Math.max(1, Math.min(20, Math.trunc(options.limit ?? 10)));
    // 关键词召回既是最兜底结果，也是语义命中不足时的补齐来源。
    const fallback = recallMemories(options.candidates, options.query, limit);
    if (!this.memory.enabled) return fallback;

    const banks = [...new Set(options.bankIds.map((id) => id.trim() || SHARED_MEMORY_KEY))];
    if (!banks.length) return fallback;

    let hits: RecallMemory[];
    try {
      const results = await Promise.all(
        banks.map((bank) => this.memory.recall(owner, bank, options.query)),
      );
      hits = results.flatMap((result) => result.memories);
    } catch {
      // Hindsight 不可用（超时 / 报错）：静默降级为关键词召回，不影响这一轮对话。
      return fallback;
    }
    if (!hits.length) return fallback;

    const byId = new Map(options.candidates.map((memory) => [memory.id, memory]));
    const byText = new Map(
      options.candidates.map((memory) => [normalizeMemoryText(memory.text), memory]),
    );
    const picked: AgentMemoryV2[] = [];
    const seen = new Set<string>();
    for (const hit of hits) {
      const match =
        (hit.id ? byId.get(hit.id) : undefined) ?? byText.get(normalizeMemoryText(hit.text ?? ""));
      if (!match || seen.has(match.id)) continue;
      seen.add(match.id);
      picked.push(match);
    }
    for (const memory of fallback) {
      if (seen.has(memory.id)) continue;
      seen.add(memory.id);
      picked.push(memory);
    }
    return picked.slice(0, limit);
  }

  /**
   * 删除一条记忆：先同步删除 Hindsight 侧 document，成功后再从 records 移除本地记录。
   * Hindsight 删除失败则整个操作失败、本地记录保留，避免「本地删了、Hindsight 残留」的
   * 双库不一致（孤儿）。未启用 Hindsight 时直接删本地。
   */
  async forgetMemory(owner: string, id: string): Promise<boolean> {
    const memory = await this.db.get<AgentMemoryV2>(owner, "memories", id);
    if (!memory) return false;
    const agentId = (memory.agentId ?? "").trim() || "default";
    await this.memory.deleteDocument(owner, agentId, id);
    await this.db.take<AgentMemoryV2>(owner, "memories", id);
    return true;
  }

  /**
   * 全局记忆中枢（右侧栏）：聚合所有 Agent 的记忆，附按 Agent / 类型分布。
   */
  async memoryHub(owner: string): Promise<{
    total: number;
    byAgent: Record<string, number>;
    byKind: Record<string, number>;
    recent: AgentMemoryV2[];
    memories: AgentMemoryV2[];
  }> {
    const memories = await this.db.list<AgentMemoryV2>(owner, "memories");
    const byAgent: Record<string, number> = {};
    const byKind: Record<string, number> = {};
    for (const memory of memories) {
      const agentId = memory.agentId?.trim() || "default";
      byAgent[agentId] = (byAgent[agentId] ?? 0) + 1;
      byKind[memory.kind ?? "fact"] = (byKind[memory.kind ?? "fact"] ?? 0) + 1;
    }
    // recent 按 createdAt 降序取前 10 条（list 已按 updated_at 降序，这里再按 createdAt 兜底）。
    const sorted = [...memories].sort((a, b) =>
      (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
    );
    return {
      total: memories.length,
      byAgent,
      byKind,
      recent: sorted.slice(0, 10),
      memories: sorted,
    };
  }

  /**
   * 单 Agent 专属记忆（左侧栏 Agent 详情页）。
   * 旧数据无 agentId 时归到 "default"，与写入/召回的回退口径一致。
   */
  async agentMemories(owner: string, agentId: string): Promise<AgentMemoryV2[]> {
    const memories = await this.db.list<AgentMemoryV2>(owner, "memories");
    const normalized = (m: AgentMemoryV2) => m.agentId?.trim() || "default";
    return memories
      .filter((m) => normalized(m) === agentId)
      .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  }

  /** Agent 空间里的 Agent 列表（供记忆中枢按名称展示归属）。 */
  async listAgents(owner: string): Promise<{ id: string; name: string }[]> {
    const saved = await this.db.get<PersistedAgentSpace & { id: string }>(
      owner,
      "agent-settings",
      "space",
    );
    return (
      saved?.agents.map((agent) => ({ id: agent.id, name: agent.name })) ?? [
        { id: "default", name: "Default" },
      ]
    );
  }

  /**
   * 存量记忆迁移到 Hindsight（M4）。
   *
   * 每次调用迁移一小批（MIGRATION_BATCH_SIZE 条），游标持久化到
   * kind="memory-migration"、id=owner 的记录里，支持断点续传与分批推进。
   *
   * 约束：
   *   - 仅在 Hindsight 已配置（memory.enabled）时执行，否则无意义直接返回。
   *   - 按 data->>'id' 升序推进游标，每条 retain 到 `owner:agentId` bank。
   *   - 单条 retain 失败不中断整批，累计 failedCount 供监控；游标仍推进，
   *     避免单条坏数据永久卡死迁移。
   *   - 返回值标识本批是否已完成全部存量（供调用方决定是否停止轮询）。
   */
  private async migrateMemories(owner: string): Promise<{ migrated: number; done: boolean }> {
    if (!this.memory.enabled) return { migrated: 0, done: true };
    const progress = await this.db.get<{ lastMigratedId?: string | null; failed?: number }>(
      owner,
      "memory-migration",
      "cursor",
    );
    const cursor = progress?.lastMigratedId ?? null;
    const batch = await this.db.listAfter<AgentMemoryV2>(
      owner,
      "memories",
      cursor,
      MIGRATION_BATCH_SIZE,
    );
    let migrated = 0;
    let failed = progress?.failed ?? 0;
    let lastId = cursor;
    for (const memory of batch) {
      const agentId = (memory.agentId ?? "").trim() || "default";
      try {
        // document_id = memory.id 让迁移幂等：重复迁移同一记忆会覆盖而非重复。
        await this.memory.retain(owner, agentId, memory.text, memory.id);
        migrated++;
      } catch (error) {
        failed++;
        backgroundFailure("memory migration retain", error);
      }
      lastId = memory.id;
    }
    // 推进游标：即使有失败也推进，坏数据不阻塞后续迁移。
    await this.db.put(owner, "memory-migration", {
      id: "cursor",
      lastMigratedId: lastId,
      failed,
      updatedAt: date(),
    });
    return { migrated, done: batch.length < MIGRATION_BATCH_SIZE };
  }

  async createGoal(owner: string, raw: unknown, id?: string) {
    const input = goalInputSchema.parse(raw);
    const goal: Goal = {
      id: id ?? randomUUID(),
      title: input.title,
      description: input.description,
      category: input.category,
      status: "active",
      milestones: input.milestones.map((title) => ({ id: randomUUID(), title, done: false })),
      createdAt: date(),
    };
    await this.db.insertIfAbsent(owner, "goals", goal);
    return (await this.db.get<Goal>(owner, "goals", goal.id)) ?? goal;
  }
  async updateGoal(
    owner: string,
    id: string,
    patch: { status?: Goal["status"]; milestones?: Goal["milestones"] },
  ) {
    const current = await this.db.get<Goal>(owner, "goals", id);
    if (!current) throw new AppError("Goal not found", 404);
    const milestones = patch.milestones?.map((milestone) => {
      const previous = current.milestones.find((item) => item.id === milestone.id);
      if (!milestone.done) return { id: milestone.id, title: milestone.title, done: false };
      if (milestone.completedAt) return milestone;
      return {
        ...milestone,
        completedAt: previous?.done && previous.completedAt ? previous.completedAt : date(),
      };
    });
    const saved = await this.db.compareAndSwap<Goal>(
      owner,
      "goals",
      id,
      {},
      {
        ...patch,
        ...(milestones ? { milestones } : {}),
      },
    );
    if (!saved) throw new AppError("Goal not found", 404);
    if (patch.status === "paused")
      for (const task of await this.db.listByGoalId<AgentTask>(owner, "tasks", id))
        if (!terminal.has(task.status) && task.status !== "paused")
          await this.control(owner, task.id, "pause");
    return saved;
  }
  async setMilestoneDone(owner: string, goalId: string, milestoneId: string, done: boolean) {
    const saved = await this.db.setMilestoneDone<Goal>(owner, goalId, milestoneId, done, date());
    if (!saved) throw new AppError("Goal or milestone not found", 404);
    return saved;
  }
  private async validateMonitorGoal(
    owner: string,
    goalId?: string,
    milestoneId?: string,
  ): Promise<Goal | null> {
    if (!goalId) return null;
    const goal = await this.db.get<Goal>(owner, "goals", goalId);
    if (!goal) throw new AppError("Goal not found", 404);
    if (milestoneId && !goal.milestones.some((milestone) => milestone.id === milestoneId))
      throw new AppError("Milestone not found in this goal", 404);
    return goal;
  }
  async createMonitor(owner: string, raw: unknown, idempotencyKey?: string) {
    const input = monitorInputSchema.parse(raw);
    const goalId = input.goalId ?? undefined;
    const milestoneId = input.milestoneId ?? undefined;
    const agentId = input.agentId ?? undefined;
    await this.validateMonitorGoal(owner, goalId, milestoneId);
    if (agentId && !(await resolveAgentForAssignment(this.db, owner, agentId)))
      throw new AppError("Agent not found", 404);
    if (input.condition === "price_below") {
      input.currency = resolveMonitorCurrency(input);
      if (!input.currency) throw new AppError("Choose CNY, HKD or USD for this price watch", 422);
    }
    const url = new URL(input.url);
    if (url.protocol === "sample:" && this.config.mode !== "sample")
      throw new AppError("Sample sources are unavailable in live workspaces", 422);
    if (!["https:", "http:", "sample:"].includes(url.protocol) || url.username || url.password)
      throw new AppError("Use a public HTTP(S) page", 422);
    if (url.protocol === "sample:" && input.url !== "sample://availability")
      throw new AppError("Unknown sample source", 422);
    const id = idempotencyKey ? hash(`monitor:${idempotencyKey}`) : randomUUID();
    const existing = await this.db.get<Monitor>(owner, "monitors", id);
    if (existing) {
      await this.activateMonitor(owner, existing);
      return existing;
    }
    const task = await this.createTask(
      owner,
      {
        kind: "monitor",
        title: input.title,
        prompt: `Watch ${input.url} for ${input.condition}${input.value ? `: ${input.value}` : ""}${input.description ? `. Context: ${input.description}` : ""}`,
        input: { monitorId: id, ...(agentId ? { agentId } : {}) },
        ...(goalId ? { goalId } : {}),
        ...(milestoneId ? { milestoneId } : {}),
      },
      `monitor:${id}`,
      true,
    );
    const {
      goalId: _goalId,
      milestoneId: _milestoneId,
      agentId: _agentId,
      ...monitorInput
    } = input;
    const monitor: Monitor = {
      id,
      taskId: task.id,
      ...monitorInput,
      ...(goalId ? { goalId } : {}),
      ...(milestoneId ? { milestoneId } : {}),
      ...(agentId ? { agentId } : {}),
      status: "active",
      nextCheckAt: date(),
      checks: 0,
    };
    await this.db.insertIfAbsent(owner, "monitors", monitor);
    await this.activateMonitor(owner, monitor);
    return monitor;
  }

  async updateMonitor(owner: string, id: string, raw: unknown) {
    const monitor = await this.db.get<Monitor>(owner, "monitors", id);
    if (!monitor) throw new AppError("Monitor not found", 404);
    if (monitor.status === "stopped")
      throw new AppError("Create a new watch to restart this stopped monitor", 409);
    const input = monitorInputSchema.parse(raw);
    const goalId = input.goalId === undefined ? monitor.goalId : (input.goalId ?? undefined);
    const milestoneId =
      input.goalId === undefined
        ? input.milestoneId === undefined
          ? monitor.milestoneId
          : (input.milestoneId ?? undefined)
        : goalId
          ? (input.milestoneId ?? undefined)
          : undefined;
    if (milestoneId && !goalId) throw new AppError("A milestone requires a goal", 422);
    await this.validateMonitorGoal(owner, goalId, milestoneId);
    const agentId = input.agentId === undefined ? monitor.agentId : (input.agentId ?? undefined);
    if (agentId && !(await resolveAgentForAssignment(this.db, owner, agentId)))
      throw new AppError("Agent not found", 404);
    if (input.condition === "price_below") {
      input.currency = resolveMonitorCurrency({
        ...input,
        currency: input.currency ?? monitor.currency,
      });
      if (!input.currency) throw new AppError("Choose CNY, HKD or USD for this price watch", 422);
    }
    const url = new URL(input.url);
    if (url.protocol === "sample:" && this.config.mode !== "sample")
      throw new AppError("Sample sources are unavailable in live workspaces", 422);
    if (!["https:", "http:", "sample:"].includes(url.protocol) || url.username || url.password)
      throw new AppError("Use a public HTTP(S) page", 422);
    if (url.protocol === "sample:" && input.url !== "sample://availability")
      throw new AppError("Unknown sample source", 422);

    // A changed target or condition invalidates the old baseline. Reset it before the
    // worker can compare the next response, otherwise the first check could be skipped.
    const {
      goalId: _previousGoalId,
      milestoneId: _previousMilestoneId,
      agentId: _previousAgentId,
      ...previous
    } = monitor;
    const {
      goalId: _inputGoalId,
      milestoneId: _inputMilestoneId,
      agentId: _inputAgentId,
      ...monitorInput
    } = input;
    const saved = await this.db.put<Monitor>(owner, "monitors", {
      ...previous,
      ...monitorInput,
      ...(goalId ? { goalId } : {}),
      ...(milestoneId ? { milestoneId } : {}),
      ...(agentId ? { agentId } : {}),
      lastValue: "",
      lastHash: "",
      error: undefined,
      nextCheckAt: date(),
    });
    await this.db.remove(owner, "monitor-pages", monitor.id);
    const task = await this.getTask(owner, monitor.taskId);
    if (task) {
      const nextInput: Record<string, unknown> = { ...task.input };
      if (agentId) nextInput.agentId = agentId;
      else delete nextInput.agentId;
      await this.db.compareAndSwap(
        owner,
        "tasks",
        task.id,
        { updatedAt: task.updatedAt },
        {
          title: input.title,
          prompt: `Watch ${input.url} for ${input.condition}${input.value ? `: ${input.value}` : ""}${input.description ? `. Context: ${input.description}` : ""}`,
          goalId: goalId ?? null,
          milestoneId: milestoneId ?? null,
          input: nextInput,
          state: { ...task.state, lastHash: null, matched: false, failures: 0, notice: null },
        },
      );
    }
    return saved;
  }

  private async activateMonitor(owner: string, monitor: Pick<Monitor, "status" | "taskId">) {
    if (monitor.status !== "active") return null;
    const task = await this.getTask(owner, monitor.taskId);
    if (task.status !== "paused") return null;
    if (task.state.resumingMonitor)
      return this.db.compareAndSwap(
        owner,
        "tasks",
        task.id,
        { status: "paused", state: { resumingMonitor: true } },
        {
          status: "queued",
          nextRunAt: date(),
          leaseId: null,
          leaseUntil: null,
          error: null,
          state: { ...task.state, resumingMonitor: false, failures: 0, notice: null },
        },
      );
    if (!task.state.initializingMonitor) return null;
    return this.db.compareAndSwap(
      owner,
      "tasks",
      task.id,
      { status: "paused", attempts: 0, state: { initializingMonitor: true } },
      {
        status: "queued",
        state: { ...task.state, initializingMonitor: false },
      },
    );
  }
  async controlMonitor(owner: string, id: string, action: "pause" | "resume" | "stop" | "check") {
    const monitor = await this.db.get<Monitor>(owner, "monitors", id);
    if (!monitor) throw new AppError("Monitor not found", 404);
    if (monitor.status === "stopped" && action !== "stop")
      throw new AppError("Create a new watch to restart this stopped monitor", 409);
    if (action === "pause" || action === "stop") {
      const status = action === "pause" ? "paused" : "stopped";
      const saved = await this.db.compareAndSwap<Monitor>(
        owner,
        "monitors",
        id,
        {},
        { status, nextCheckAt: date() },
      );
      const task = await this.getTask(owner, monitor.taskId);
      await this.control(owner, task.id, action === "pause" ? "pause" : "cancel");
      return saved ?? monitor;
    }
    let monitorStatus = monitor.status;
    for (let attempt = 0; attempt < 2; attempt++) {
      const task = await this.getTask(owner, monitor.taskId);
      if (task.status === "cancelled") break;
      if (task.status === "paused") {
        // Mark the paused task before activating the monitor so no worker can claim it in between.
        const marked = await this.db.compareAndSwap(
          owner,
          "tasks",
          task.id,
          { status: "paused", leaseId: task.leaseId ?? null },
          { state: { ...task.state, resumingMonitor: true } },
        );
        if (!marked) break;
        const activated = await this.db.compareAndSwap<Monitor>(
          owner,
          "monitors",
          id,
          { status: monitor.status },
          { status: "active", nextCheckAt: date(), error: null },
        );
        const saved = activated ?? (await this.db.get<Monitor>(owner, "monitors", id));
        if (saved?.status === "active" && (await this.activateMonitor(owner, saved))) return saved;
        const unmarked = await this.db.compareAndSwap(
          owner,
          "tasks",
          task.id,
          { status: "paused", state: { resumingMonitor: true } },
          { state: { ...task.state, resumingMonitor: false } },
        );
        // Another request or maintenance may have finished this resume first.
        if (!unmarked && saved?.status === "active") {
          const latest = await this.getTask(owner, task.id);
          if (["queued", "running", "scheduled"].includes(latest.status)) return saved;
        }
        if (activated)
          await this.db.compareAndSwap(
            owner,
            "monitors",
            id,
            { status: "active" },
            { status: monitor.status, error: monitor.error ?? null },
          );
        break;
      }
      // Only activate the monitor we read, so a concurrent stop is never undone.
      const saved = await this.db.compareAndSwap<Monitor>(
        owner,
        "monitors",
        id,
        { status: monitorStatus },
        { status: "active", nextCheckAt: date() },
      );
      if (!saved) break;
      monitorStatus = "active";
      this.worker.abort(task.id);
      const queued = await this.db.compareAndSwap(
        owner,
        "tasks",
        task.id,
        // updatedAt fences out a whole run finishing in between, which would move the baseline.
        { status: task.status, leaseId: task.leaseId ?? null, updatedAt: task.updatedAt },
        {
          status: "queued",
          nextRunAt: date(),
          leaseId: null,
          leaseUntil: null,
          error: null,
          state: { ...task.state, failures: 0, notice: null },
        },
      );
      if (queued) return saved;
    }
    throw new AppError("The watch changed while updating. Try again.", 409);
  }
  async refreshIdeas(owner: string) {
    const w = await this.workspace.snapshot(owner);
    const sentIds = new Set(
      w.mail.filter((mail) => /^Sent\b/i.test(mail.label)).map((mail) => mail.id),
    );
    const completedSources = new Set(
      (await this.db.listByStatus<AgentTask>(owner, "tasks", "succeeded"))
        .filter((task) => typeof task.input.messageId === "string")
        .map((task) => `${task.kind}:${task.input.messageId}`),
    );
    const obsolete = (kind: AgentTask["kind"], messageId: unknown) =>
      typeof messageId === "string" &&
      (sentIds.has(messageId) || completedSources.has(`${kind}:${messageId}`));
    // Retire earlier suggestions as well as preventing new duplicates. A concurrent
    // acceptance wins its own compare-and-swap and is never overwritten here.
    for (const idea of await this.db.listByStatus<Idea>(owner, "ideas", "new"))
      if (obsolete(idea.kind, idea.input.messageId))
        await this.db.compareAndSwap(
          owner,
          "ideas",
          idea.id,
          { status: "new" },
          { status: "dismissed" },
        );
    for (const mail of w.mail
      .filter(
        (m) =>
          !obsolete("document", m.id) &&
          m.attachments.length &&
          /form|permission|complete|fill|sign/i.test(`${m.subject} ${m.body}`),
      )
      .slice(0, 5)) {
      const id = hash(`document:${mail.id}:${mail.body}`);
      const idea: Idea = {
        id,
        title: `I can help with ${mail.subject}`,
        reason: `${mail.sender} sent a document that may need your attention. I can prepare it and a reply for your review.`,
        evidence: [this.mailEvidence(mail)],
        prompt: `Help complete the PDF from “${mail.subject}” and prepare a reply for review.`,
        kind: "document",
        input: { messageId: mail.id },
        status: "new",
        createdAt: date(),
      };
      await this.db.insertIfAbsent(owner, "ideas", idea);
    }
    for (const mail of w.mail
      .filter(
        (m) =>
          !obsolete("agent", m.id) &&
          /coffee|meet|available|schedule/i.test(`${m.subject} ${m.body}`),
      )
      .slice(0, 5)) {
      await this.db.insertIfAbsent(owner, "ideas", {
        id: hash(`coordination:${mail.id}`),
        title: `I can help coordinate ${mail.subject}`,
        reason: `${mail.sender} mentioned getting together. I can check your calendar and prepare a response for review.`,
        evidence: [this.mailEvidence(mail)],
        prompt: `Review the email “${mail.subject}”, check my calendar, and propose a next step. Ask me about missing preferences before preparing a reply.`,
        kind: "agent",
        input: { messageId: mail.id },
        status: "new",
        createdAt: date(),
      } satisfies Idea);
    }
    if (goalsEnabled)
      for (const goal of await this.db.listByStatus<Goal>(owner, "goals", "active"))
        if (!goal.milestones.length) {
          const id = hash(`goal:${goal.id}:${goal.description}`);
          await this.db.insertIfAbsent(owner, "ideas", {
            id,
            title: `Let's make a plan for ${goal.title}`,
            reason: "This goal has no milestones yet. A concrete plan will give it a next step.",
            evidence: [{ id: goal.id, kind: "user", title: goal.title, excerpt: goal.description }],
            prompt: `Create an actionable plan for ${goal.title}. ${goal.description}`,
            kind: "plan",
            input: { goalId: goal.id },
            status: "new",
            createdAt: date(),
          } satisfies Idea);
        }
    await this.ensure(owner);
    await this.db.compareAndSwap(owner, "agent-settings", "identity", {}, { lastIdeasAt: date() });
    return this.db.list<Idea>(owner, "ideas");
  }
  async decideIdea(owner: string, id: string, action: "accept" | "dismiss", prompt?: string) {
    let idea = await this.db.get<Idea>(owner, "ideas", id);
    if (!idea) throw new AppError("Idea not found", 404);
    if (idea.status === "dismissed" || (idea.status === "accepted" && action === "dismiss"))
      return idea;
    if (action === "dismiss")
      return this.db.compareAndSwap<Idea>(
        owner,
        "ideas",
        id,
        { status: "new" },
        { status: "dismissed" },
      );
    if (idea.status === "new") {
      // A task already working on (or done with) the same email is opened instead of copied.
      const { kind, input } = idea;
      const handling =
        typeof input.messageId === "string"
          ? (await this.db.list<AgentTask>(owner, "tasks")).find(
              (task) =>
                task.kind === kind &&
                task.input.messageId === input.messageId &&
                task.status !== "failed" &&
                task.status !== "cancelled",
            )
          : undefined;
      if (handling)
        return (
          (await this.db.compareAndSwap<Idea>(
            owner,
            "ideas",
            id,
            { status: "new" },
            { status: "accepted", taskId: handling.id },
          )) ?? this.db.get<Idea>(owner, "ideas", id)
        );
      const claimed = await this.db.compareAndSwap<Idea>(
        owner,
        "ideas",
        id,
        { status: "new" },
        {
          status: "accepted",
          taskId: hash(`task:idea:${id}`),
          prompt: prompt ?? idea.prompt,
        },
      );
      idea = claimed ?? (await this.db.get<Idea>(owner, "ideas", id));
      if (idea?.status !== "accepted") return idea;
    }
    if (idea.taskId && (await this.db.get(owner, "tasks", idea.taskId))) return idea;
    const linkedGoalId = typeof idea.input.goalId === "string" ? idea.input.goalId : undefined;
    const goalId =
      linkedGoalId ??
      (goalsEnabled
        ? (
            await this.createGoal(
              owner,
              { title: idea.title, description: idea.reason },
              hash(`idea-goal:${id}`),
            )
          ).id
        : undefined);
    const task = await this.createTask(
      owner,
      {
        title: idea.title,
        prompt: idea.prompt,
        kind: idea.kind,
        input: idea.input,
        ...(goalId ? { goalId } : {}),
      },
      `idea:${id}`,
    );
    await this.db.compareAndSwap(
      owner,
      "ideas",
      id,
      { status: "new" },
      { status: "accepted", taskId: task.id },
    );
    return this.db.get<Idea>(owner, "ideas", id);
  }
  /**
   * 价格提醒不再直接写通知：先过两级判级，只有判为"重要"才进通知收件箱，
   * 其余落到信息流（PRD R2）。用户为该标的显式设过提醒时判级会尊重这个意图。
   */
  /**
   * 撤销一条审计记录背后的真实动作（R6）。
   *
   * 原则：能撤的撤干净（取消任务、删提醒、删论点），撤不了的说清原因。
   * 任务只在还没结束时可撤——已经跑完的任务，"撤销"应当表述为"结果留在那里，
   * 你自己删"，不能假装抹掉。
   */
  private async undoAction(
    owner: string,
    entry: AgentActionLogEntry,
  ): Promise<{ undone: boolean; note: string }> {
    const refs = entry.refs ?? {};
    const done: string[] = [];
    if (refs.taskId) {
      const task = await this.db.get<AgentTask>(owner, "tasks", refs.taskId);
      if (!task) return { undone: false, note: "这条任务已经不存在了。" };
      if (terminal.has(task.status))
        return {
          undone: false,
          note:
            task.status === "succeeded"
              ? "任务已经完成，结果留在这儿，可以直接删。"
              : "任务已经结束，撤不回来了。",
        };
      await this.control(owner, refs.taskId, "cancel");
      done.push("任务已取消");
    }
    if (refs.alertId) {
      await this.priceAlerts.remove(owner, refs.alertId);
      done.push("价格提醒已删除");
    }
    if (refs.noteId) {
      await this.notes.remove(owner, refs.noteId);
      done.push("论点已删除");
    }
    if (done.length === 0) return { undone: false, note: "这条动作没有可撤销的对象。" };
    return { undone: true, note: done.join("，") };
  }
  /**
   * 二级判级的可替换实现：EVENT_JUDGE=rules 时直接交回规则结论。
   *
   * model 模式：模型给分，规则结论塞进 shadow 留痕；
   * shadow 模式：行为仍由规则决定，模型结论塞进 shadow，用来先验证再切换；
   * 模型未配置 / 超时 / 输出不合规：返回 null，事件服务自动降级并标记 rules_fallback。
   */
  private async judgeEvent(
    owner: string,
    candidate: EventCandidateInput,
    context: TriageContext,
    rules: JudgeResult,
  ): Promise<JudgeHookResult | null> {
    const mode = this.config.eventJudge ?? "rules";
    if (mode === "rules") return null;
    const resolved = await this.workspace.models.resolve(owner, this.config.eventJudgeModel);
    if (!resolved.configured || !resolved.model) return null;
    const judged = await judgeEventWithModel({
      model: resolved.model,
      connection: resolved.connection,
      candidate,
      context,
      rules,
    });
    if (!judged) return null;
    const rulesShadow = {
      source: "rules" as const,
      decision: rules.decision,
      score: rules.score,
    };
    const modelShadow = {
      source: "model" as const,
      decision: judged.decision,
      score: judged.score,
    };
    // shadow 模式：先让模型空跑一段时间，攒够对照样本再切 model，避免直接上线掉接收率。
    return mode === "shadow"
      ? { result: rules, source: "rules", shadow: modelShadow, model: resolved.model }
      : { result: judged, source: "model", shadow: rulesShadow, model: resolved.model };
  }
  private alertNotifier(owner: string): AlertNotifier {
    return async (title, body, key, context) => {
      if (!context?.symbol) {
        const notification = await this.notify(owner, title, body, undefined, key);
        return { id: notification.id, title, body, notified: true };
      }
      const item = await this.events.ingest(owner, {
        type: "price_level",
        symbol: context.symbol,
        title,
        body,
        thresholdValue: context.thresholdValue,
        magnitudePercent: Math.abs(context.changePercent),
        source: "price_alert",
      });
      return {
        id: item.notificationId ?? item.id,
        title,
        body,
        notified: Boolean(item.notificationId),
      };
    };
  }
  async notify(
    owner: string,
    title: string,
    body: string,
    taskId?: string,
    key?: string,
  ): Promise<AgentNotification> {
    const value: AgentNotification = {
      id: key ? hash(key) : randomUUID(),
      taskId,
      title,
      body,
      createdAt: date(),
      read: false,
    };
    const inserted = await this.db.insertIfAbsent(owner, "notifications", value);
    const saved =
      inserted ?? (await this.db.get<AgentNotification>(owner, "notifications", value.id)) ?? value;
    // 只有真正新插入的站内通知才外发；去重命中的通知不再重复投递。
    if (inserted && this.notifyDispatcher)
      void this.notifyDispatcher(owner, saved).catch((error) =>
        backgroundFailure("notify dispatch", error),
      );
    return saved;
  }
  mailEvidence(mail: Mail): Evidence {
    return { id: mail.id, kind: "mail", title: mail.subject, excerpt: mail.body.slice(0, 400) };
  }
  async artifact(
    owner: string,
    task: AgentTask,
    kind: AgentArtifact["kind"],
    title: string,
    summary: string,
    data: Record<string, unknown>,
    key: string = kind,
  ) {
    const value: AgentArtifact = {
      id: hash(`${task.id}:${key}`),
      taskId: task.id,
      kind,
      title,
      summary,
      data,
      createdAt: date(),
    };
    await this.db.put(owner, "agent-artifacts", value);
    return value;
  }
  /**
   * 单聊里的长回复：落成卡片，供后续对话引用与按需回读。
   *
   * 正文已经流式发出去了，服务端不回改历史消息，所以这里只保证「全文有据可查」：
   * 下一轮把卡片摘要与 id 拼进上下文，模型需要细节时用 read_artifact 读原文。
   * 摘要异步补（`ensureChatBrief`），不拖慢这一轮回复的收尾。
   */
  async foldThreadLongform(
    owner: string,
    threadId: string,
    messageId: string,
    text: string,
  ): Promise<AgentArtifact | null> {
    if (!threadId || !isLongformReply(text)) return null;
    const artifact = await saveLongformArtifact({
      db: this.db,
      owner,
      text,
      scope: { threadId, messageId: messageId || undefined },
      fallbackTitle: "长文",
    });
    if (!artifact) return null;
    void this.ensureChatBrief(owner, artifact.id).catch((error) => {
      backgroundFailure("longform.brief", error);
    });
    return artifact;
  }
  /** 用当前模型为报告写一段对话摘要，并写回产物。已有摘要时直接返回。 */
  async ensureChatBrief(owner: string, artifactId: string): Promise<AgentArtifact> {
    const key = `${owner}:${artifactId}`;
    const pending = this.briefInflight.get(key);
    if (pending) return pending;
    const run = this.writeChatBrief(owner, artifactId).finally(() => {
      this.briefInflight.delete(key);
    });
    this.briefInflight.set(key, run);
    return run;
  }
  /** 测试可替换，避免摘要测试打到真实模型。 */
  summarizeForChat = summarizeReport;
  private async writeChatBrief(owner: string, artifactId: string): Promise<AgentArtifact> {
    const current = await this.db.get<AgentArtifact>(owner, "agent-artifacts", artifactId);
    if (!current) throw new AppError("Report not found", 404);
    if (current.kind !== "report" && current.kind !== "research_report")
      throw new AppError("Only a finished report can be summarized", 422);
    if (artifactChatBrief(current.data)) return current;
    const task = await this.db.get<AgentTask>(owner, "tasks", current.taskId);
    // 折叠出来的长文卡片没有托管任务，模型要按产物所属线程解析。
    const threadId = task?.threadId ?? current.threadId;
    const model = await this.workspace.models.resolve(
      owner,
      await agentModelForThread(this.db, owner, threadId ?? ""),
    );
    if (!model.configured || !model.model)
      throw new AppError("Configure a model before summarizing a report", 503);
    const brief = await this.summarizeForChat({
      model: model.model,
      connection: model.connection,
      title: current.title,
      body: current.summary,
      signal: AbortSignal.timeout(45_000),
    });
    const saved = await this.db.get<AgentArtifact>(owner, "agent-artifacts", artifactId);
    const next: AgentArtifact = {
      ...(saved ?? current),
      data: { ...(saved ?? current).data, chatBrief: brief },
    };
    await this.db.put(owner, "agent-artifacts", next);
    return next;
  }
  async prepare(
    owner: string,
    task: AgentTask,
    input: ProposalInput,
    key: string,
    context: TaskContext,
  ) {
    await context.guard();
    // credential.use 是保险箱审批，与 Google 连接无关，跳过连接一致性校验。
    if (input.kind !== "credential.use") {
      const connection = await this.workspace.connection(owner);
      if (connection?.id !== task.state.connectionId)
        throw new AppError(
          "Google connection changed during this task. Start a new task using the current account.",
          409,
        );
    }
    const proposal = await this.actions.propose(owner, input, `${task.id}:${key}`, task.id);
    if (proposal.status === "succeeded") return proposal;
    if (proposal.status !== "awaiting_review" && proposal.status !== "executing")
      throw new AppError(
        `Reviewed action ${proposal.status}: ${proposal.error ?? "No further action was taken"}`,
        409,
      );
    // 智能体权限（审批）决策：命中「全部运行」或「无需询问即允许」规则时，跳过人工复核，
    // 直接自动批准并执行。凭据使用默认仍每次询问，除非用户显式放行对应规则。
    if (proposal.status === "awaiting_review") {
      const settings = await readApprovalSettings(this.db, owner);
      if (!shouldRequireApproval(settings, input.kind, input.data as Record<string, unknown>)) {
        const auto = await this.actions.decide(owner, proposal.id, proposal.hash, "approve");
        if (auto.status === "succeeded") return auto;
      }
    }
    try {
      await context.checkpoint({ actionId: proposal.id });
    } catch (error) {
      const current = await this.db.get<AgentTask>(owner, "tasks", task.id);
      if (
        proposal.status === "awaiting_review" &&
        (current?.status === "paused" || current?.status === "cancelled")
      )
        await this.actions.decide(owner, proposal.id, proposal.hash, "deny");
      throw error;
    }
    if (proposal.status === "awaiting_review")
      await context.event(
        "approval",
        proposal.title,
        input.kind === "credential.use"
          ? `Review prepared for using credential “${input.data.name}”`
          : `Review prepared for ${proposal.account ?? "the connected account"}`,
      );
    return proposal;
  }
  private async execute(
    owner: string,
    task: AgentTask,
    context: TaskContext,
  ): Promise<Partial<AgentTask>> {
    await context.event(
      "status",
      task.attempts === 1 ? "Started working" : "Resumed work",
      task.prompt,
    );
    if (task.actionId) {
      const action = await this.db.get<ActionProposal>(owner, "actions", task.actionId);
      if (!action) throw new Error("The linked review could not be found");
      if (action.status === "succeeded") {
        await context.event("result", "Approved action completed", action.result);
        if (task.kind === "document")
          return this.finish(task, context, action.result ?? "Reply completed");
        task = await context.checkpoint({
          state: { ...task.state, approvalResult: action.result },
          actionId: null,
        });
      } else if (action.status !== "awaiting_review" && action.status !== "executing")
        throw new Error(
          `Reviewed action ${action.status}: ${action.error ?? "No further action was taken"}`,
        );
      else return { status: "waiting_approval" };
    }
    if (task.kind === "document") return this.document(owner, task, context);
    if (task.kind === "monitor") {
      try {
        return await this.observe(owner, task, context);
      } catch (error) {
        if (error instanceof LostLeaseError || context.signal.aborted) throw error;
        await context.guard();
        const failures = Number(task.state.failures ?? 0) + 1;
        // Each streak of failures (after a success or a resume) gets its own alerts.
        const failureStreak = Number(task.state.failureStreak ?? 0) + (failures === 1 ? 1 : 0);
        const detail = error instanceof Error ? error.message : "Page check failed";
        const nextCheckAt = new Date(
          Date.now() + Math.min(60, 2 ** failures) * 60000,
        ).toISOString();
        await this.db.compareAndSwap(
          owner,
          "monitors",
          String(task.input.monitorId),
          { status: "active" },
          { error: detail, nextCheckAt },
        );
        await context.event(
          "error",
          failures >= 5 ? "Watch paused after repeated failures" : "Check failed; retry scheduled",
          detail,
        );
        return {
          status: failures >= 5 ? "paused" : "scheduled",
          error: detail,
          nextRunAt: nextCheckAt,
          state: {
            ...task.state,
            failures,
            resumingMonitor: false,
            failureStreak,
            notice: {
              title: "Watch needs attention",
              body: detail,
              key: `watch-error:${task.id}:${failureStreak}:${failures >= 5 ? "paused" : "retry"}`,
            },
          },
        };
      }
    }
    if (task.kind === "research") {
      // 模型经 delegate_task 创建 research 任务时并不强制携带 symbol（createTaskSchema.input
      // 是自由对象）。缺 symbol 时直接 parse 抛错会让任务反复 failed；此时降级为通用模型执行，
      // 让模型按 prompt 用知识/工具完成开放式研究，而不是卡死在股票数据管道上。
      const symbol = researchSymbolSchema.safeParse(String(task.input.symbol ?? ""));
      if (!symbol.success) {
        await context.event("step", "Researching with available knowledge and tools");
        return executeModelTask(this, owner, task, context);
      }
      const report = await generateResearchReport(
        owner,
        symbol.data,
        { db: this.db, market: this.market, search: this.search },
        (step, detail) => context.event("step", step, detail),
      );
      const artifact = await this.artifact(
        owner,
        task,
        "research_report",
        report.title,
        `${report.symbol_code} · ${report.sections.news.length} news · ${report.sections.peer_comparison.length} peers`,
        report as unknown as Record<string, unknown>,
      );
      task = await context.checkpoint({ artifactIds: [artifact.id] });
      // 研报不是一次性交付：立刻派生跟踪计划草稿（R4），用户确认后落地为提醒与论点。
      const plan = await this.trackingPlans
        .derive(owner, report, { name: report.title.replace(/\s*深度研究\s*$/, "").trim() })
        .catch((error) => {
          backgroundFailure("tracking plan", error);
          return null;
        });
      const planLine = plan
        ? `已派生跟踪计划（${plan.items.length} 条、建议 ${plan.suggestedMonitors.length} 个价格提醒），在跟踪计划里确认后生效。`
        : "";
      return this.finish(
        task,
        context,
        [report.title, "", report.sections.company_overview, "", planLine]
          .filter(Boolean)
          .join("\n"),
      );
    }
    if (task.kind === "market_briefing") {
      await context.event("step", "Collecting overnight market data and watchlist moves");
      const briefing = await generateMarketBriefing(owner, {
        db: this.db,
        market: this.market,
        events: this.eventCalendar,
      });
      const artifact = await this.artifact(
        owner,
        task,
        "market_briefing",
        `Daily market briefing · ${briefing.date}`,
        briefing.summary.join(" · "),
        {
          date: briefing.date,
          summary: briefing.summary,
          content: briefing.content,
          market_data: briefing.market_data,
          symbol_updates: briefing.symbol_updates,
          events: briefing.events,
          events_status: briefing.events_status,
          events_note: briefing.events_note,
        },
      );
      task = await context.checkpoint({ artifactIds: [artifact.id] });
      return this.finish(task, context, briefing.summary.join("\n"));
    }
    if (task.kind === "finance") {
      await context.event("step", "Analyzing the imported transactions");
      const csv = z.string().parse(task.input.csv);
      const data = analyzeSpending(csv);
      const artifact = await this.artifact(
        owner,
        task,
        "finance",
        "Spending tracker",
        `${data.count} transactions · ${data.spending.toFixed(2)} spent`,
        data,
      );
      task = await context.checkpoint({
        artifactIds: [artifact.id],
        evidence: [
          {
            id: task.id,
            kind: "user",
            title: "Your transaction CSV",
            excerpt: `${data.count} rows; ${data.period.from} through ${data.period.to}`,
          },
        ],
      });
      return this.finish(task, context, artifact.summary);
    }
    return executeModelTask(this, owner, task, context);
  }
  async finish(task: AgentTask, context: TaskContext, result: string) {
    await context.guard();
    await context.event("result", "Work completed", result);
    return {
      status: "succeeded" as const,
      result,
      plan: task.plan.map((s) => ({ ...s, status: "succeeded" as const })),
    };
  }
  /**
   * 事件订阅驱动（P1-2）：按全局 seq 增量消费 task_completed 事件触发结果发布，
   * 替代对 records 的 scanPendingOutcomeTaskIds 全表扫描。
   *
   * - 游标为进程内字段 `eventCursorSeq`：每个 maintain tick 推进到消费到的最大 seq。
   * - 只处理 `stream_kind = 'task'` 且 `event_type = 'task_completed'` 的事件；其余事件
   *   只推进游标不处理，保证不重复、不遗漏。
   * - 进程重启后游标归零，首次 tick 走全表扫描兜底补发积压（publishOutcome 幂等），
   *   再以当前最大 seq 起跑——双轨保证不丢。
   */
  private async publishPendingOutcomes() {
    if (!this.eventCursorSeq) {
      // 首跑/重启：全表扫描兜底补发积压，再以当前最大 seq 起跑增量消费。
      for (const { owner, id } of await this.db.scanPendingOutcomeTaskIds())
        await this.publishOutcome(owner, { id });
      this.eventCursorSeq = await this.db.latestEventSeq();
      return;
    }
    // 增量消费：只拉 seq 更大（新落）的事件，逐条推进游标。
    let batch = await this.db.readEventsSince(this.eventCursorSeq, 500);
    while (batch.length) {
      for (const event of batch) {
        this.eventCursorSeq = event.seq;
        if (event.streamKind === "task" && event.eventType === "task_completed") {
          const id = event.streamId;
          await this.publishOutcome(event.owner, { id }).catch((error) =>
            backgroundFailure("event-driven outcome publish", error),
          );
        }
      }
      if (batch.length < 500) break;
      batch = await this.db.readEventsSince(this.eventCursorSeq, 500);
    }
  }
  private async publishOutcome(owner: string, saved: { id: string }) {
    const task = await this.getTask(owner, saved.id);
    // 编排子任务/父任务是中间产物：不逐条发通知，由父任务 finalize 后统一通知。
    // 父任务停在 waiting_input 等待子任务时，也不发「需要输入」的误导通知。
    if (task.orchestrationId) {
      await this.markOutcomePublished(owner, task);
      return;
    }
    if (task.status === "succeeded") {
      await this.notify(
        owner,
        task.title,
        task.result ?? "Work completed",
        task.id,
        `task-done:${task.id}`,
      );
      // 投融资决策规则兜底：模型未主动 write_memory 时，从任务结果捕捉决策信号落一条 decision 记忆。
      if (task.result) {
        const signals = detectDealSignals(task.result);
        if (signals.length > 0) {
          const stage = signals[0]?.stage ?? "决策";
          // 频道投研的结论沉淀到「频道记忆」——与频道详情页的记忆分区是同一份数据，
          // 下一轮成员执行时会被当作共享上下文读回；其余任务沿用发起线程所属 Agent。
          const channelId =
            typeof task.input?.channelId === "string" ? task.input.channelId.trim() : "";
          const agentId =
            channelId ||
            (task.threadId
              ? ((await agentIdForThread(this.db, owner, task.threadId)) ?? "default")
              : "default");
          await this.saveMemory(owner, {
            agentId,
            kind: "decision",
            text: `${task.title}: ${task.result.slice(0, 160)}`,
            body: task.result,
            source: "Task result (deal signal)",
            dealHabits: { stage },
            taskId: task.id,
            threadId: task.threadId,
          });
        }
      }
      if (goalsEnabled && task.goalId && !task.milestoneId) {
        for (let attempt = 0; attempt < 8; attempt++) {
          const goal = await this.db.get<Goal>(owner, "goals", task.goalId);
          if (!goal || goal.milestones.some((m) => m.id === task.id)) break;
          if (
            await this.db.compareAndSwap(
              owner,
              "goals",
              goal.id,
              { milestones: goal.milestones },
              {
                milestones: [
                  ...goal.milestones,
                  { id: task.id, title: task.title, done: true, completedAt: date() },
                ],
              },
            )
          )
            break;
        }
      }
    } else if (task.status === "failed") {
      await this.notify(
        owner,
        "Task needs attention",
        task.error ?? task.title,
        task.id,
        `task-error:${task.id}:${task.attempts}`,
      );
    } else if (task.status === "waiting_input") {
      await this.notify(
        owner,
        "Your details are needed",
        task.question ?? task.title,
        task.id,
        `input:${task.id}:${hash(task.question ?? "")}`,
      );
    } else if (task.status === "waiting_approval") {
      await this.notify(
        owner,
        "Ready for your review",
        task.title,
        task.id,
        `review:${task.actionId}`,
      );
    }
    const notice = z
      .object({ title: z.string(), body: z.string(), key: z.string() })
      .safeParse(task.state.notice);
    if ((task.status === "scheduled" || (task.status === "paused" && task.error)) && notice.success)
      await this.notify(owner, notice.data.title, notice.data.body, task.id, notice.data.key);
    // A watch pauses after repeated failures only once that task outcome has committed.
    if (task.kind === "monitor" && task.status === "paused" && task.error)
      await this.db.compareAndSwap(
        owner,
        "monitors",
        String(task.input.monitorId),
        { status: "active", error: task.error },
        { status: "paused" },
      );
    // 发布成功后再打标记，避免维护任务每 60 秒把历史成功任务整体拉回重发。
    await this.markOutcomePublished(owner, task);
  }

  /**
   * 给已发布的任务打上 publishedAt 标记。
   *
   * 维护任务每 60 秒扫描一次「已成功且无标记」的任务做补偿发布；不标记的话，就会把几十条
   * 历史成功任务（每条约 28KB、合计 ~1MB）反复拉回重发——虽然幂等但很费 Egress，慢网下还会
   * 因单次传输超过查询超时而持续报错。标记失败不影响本次发布结果，因此吞掉错误。
   */
  private async markOutcomePublished(owner: string, task: AgentTask): Promise<void> {
    await this.db
      .compareAndSwap(
        owner,
        "tasks",
        task.id,
        { status: task.status },
        { publishedAt: new Date().toISOString() },
      )
      .catch(() => undefined);
  }

  // ─── 多 Agent 编排（M2）───

  /** 任务终态统一入口：先走原有 outcome 发布，再驱动编排依赖解锁。 */
  private async onTaskSettled(owner: string, task: AgentTask): Promise<void> {
    await this.publishOutcome(owner, task);
    await this.collaboration
      .settle(owner, task)
      .catch((error) => backgroundFailure("agent message settled", error));
    if (task.kind === "agent" && task.input?.origin === "email" && this.emailTaskSettled) {
      await this.emailTaskSettled(owner, task).catch((error) =>
        backgroundFailure("agent mail task settled", error),
      );
    }
    if (!task.orchestrationId) return;
    const plan = await this.db.get<{ id: string; nodes: { id: string; taskId?: string }[] }>(
      owner,
      "orchestration_plans",
      task.orchestrationId,
    );
    if (!plan) return;
    const node = plan.nodes.find((n) => n.taskId === task.id);
    if (!node) return;
    await this.orchestrator
      .onNodeSettled(owner, task.orchestrationId, node.id)
      .catch((error) => backgroundFailure("orchestration onNodeSettled", error));
  }

  /** 把编排节点落成一个子任务（复用 createTask，带编排字段与幂等 key）。 */
  private async createSubtask(
    owner: string,
    plan: { id: string; parentTaskId: string; nodes: { id: string }[] },
    node: {
      id: string;
      agentTemplate: string;
      title: string;
      prompt: string;
      redoCount?: number;
      reviewFeedback?: string;
    },
  ): Promise<string> {
    // 按「执行方」解析具体成员 Agent：模板值匹配首个非系统 Agent，频道成员 id/threadId
    // 精确匹配。命中后：子任务用该成员的 threadId（走其专属模型）。成员的 role/persona/
    // instructions 不再拼进 user 消息——`executeModelTask` 会按该 threadId 解析出成员，
    // 经构建器把「身份 + 人设」作为系统提示词段注入（T08），避免 user 消息被当作可信指令。
    const assigned = await resolveAgentForAssignment(this.db, owner, node.agentTemplate);
    // 频道投研：顶层任务在 input 里带了频道选定的连接器 slug 清单。把它们下传给每个
    // 成员子任务，既写进 prompt（让成员知道该用哪些连接器取真实数据），也写进 input
    // （供 executeModelTask 在工具引导里强约束），保证「频道里选的连接器」真的被调用。
    const parent = await this.db.get<AgentTask>(owner, "tasks", plan.parentTaskId);
    const channelConnectorSlugs = Array.isArray(parent?.input?.channelConnectorSlugs)
      ? (parent.input.channelConnectorSlugs as unknown[])
          .filter((slug): slug is string => typeof slug === "string" && slug.trim().length > 0)
          .map((slug) => slug.trim())
      : [];
    // 频道 id 一并下传：记忆作用域要按「本频道共享记忆 + 成员私有记忆」解析（memory-scope.ts），
    // 不下传的话成员只能看到账户级与自己的记忆，读不到频道共享上下文。
    const channelId =
      typeof parent?.input?.channelId === "string" ? parent.input.channelId.trim() : "";
    const connectorGuidance = channelConnectorSlugs.length
      ? `This task is part of a channel research run. The user selected these connectors for the run: ${channelConnectorSlugs.join(", ")}. Use use_connection with these slugs to fetch real data (omit the tool argument to list a connector's tools first) instead of inventing data.`
      : "";
    const guidance = [connectorGuidance].filter(Boolean).join("\n");
    // 质检重做反馈：把上一轮不达标的原因拼进任务提示词，指导成员针对性修正。
    const redoGuidance = node.reviewFeedback
      ? `Your previous attempt did not pass review. Please address this feedback and redo the task:\n${node.reviewFeedback}`
      : "";
    const prompt = [guidance, redoGuidance, node.prompt].filter(Boolean).join("\n\n");
    const task = await this.createTask(
      owner,
      {
        kind: "agent",
        title: node.title,
        prompt,
        orchestrationId: plan.id,
        parentTaskId: plan.parentTaskId,
        delegatedBy: plan.parentTaskId,
        assignedAgent: assigned?.id ?? node.agentTemplate,
        input: {
          orchestrationNodeId: node.id,
          ...(channelId ? { channelId } : {}),
          ...(channelConnectorSlugs.length ? { channelConnectorSlugs } : {}),
        },
      },
      // 幂等键带上 redoCount：同一节点的重做会创建不同的子任务，不能用同一把键，
      // 否则重做会被幂等键拦截而无法落盘第二次子任务。
      `orchestration:${plan.id}:${node.id}:redo${node.redoCount ?? 0}`,
      false,
      assigned?.threadId,
    );
    return task.id;
  }

  /**
   * 质检派回重做的纯规则判定（方案 A）。
   *
   * 不引入 LLM，只做确定性检查：子任务 result 非空（trim 后仍有内容）即 pass；
   * 否则 redo，反馈固定文案指导成员补全结果。
   *
   * 后续若要升级为语义质检（方案 B/C），只需替换本方法内部实现，签名不变。
   */
  private async reviewSubtask(
    _owner: string,
    _plan: OrchestrationPlan,
    node: OrchestrationNode,
  ): Promise<{ pass: boolean; feedback?: string }> {
    const result = node.result?.trim();
    if (result) return { pass: true };
    return {
      pass: false,
      feedback:
        "The subtask produced no result text. Redo it and return a concrete, non-empty conclusion via finish_task.",
    };
  }

  /** 全部子任务终态后，汇总生成最终成果并聚合共享工作区产物。 */
  private async finalizeOrchestration(
    owner: string,
    plan: OrchestrationPlan,
  ): Promise<string | undefined> {
    const sections: { title: string; body: string }[] = [];
    const artifactIds: string[] = [];
    for (const node of plan.nodes) {
      if (node.status !== "succeeded") continue;
      // 共享工作区产物：聚合每个成功子任务产出的 artifact。
      for (const id of node.artifactIds ?? []) if (!artifactIds.includes(id)) artifactIds.push(id);
      if (!node.taskId) continue;
      const subtask = await this.db.get<AgentTask>(owner, "tasks", node.taskId);
      const result = subtask?.result?.trim();
      if (!result) continue;
      sections.push({ title: node.title, body: result });
    }
    // 降级拼接：无模型或综合失败时回退。
    const merged = sections.map((s) => `### ${s.title}\n\n${s.body}`).join("\n\n---\n\n");
    if (!merged && artifactIds.length === 0) return undefined;

    const parent = await this.db.get<AgentTask>(owner, "tasks", plan.parentTaskId);
    if (!parent) return merged;

    // 用汇总 Agent 综合各子任务产物，生成一篇完整研报；失败或无模型时降级为拼接文本。
    let finalResult = merged;
    try {
      const model = await this.workspace.models.resolve(
        owner,
        await agentModelForThread(this.db, owner, parent.threadId),
      );
      if (model.configured && model.model && sections.length > 0) {
        const synthesized = await synthesizeResearch({
          model: model.model,
          connection: model.connection,
          title: parent.title,
          sections,
          signal: AbortSignal.timeout(120_000),
        });
        if (synthesized) finalResult = synthesized;
      }
    } catch (error) {
      backgroundFailure("synthesize orchestration result", error);
    }

    // 把子任务产物并入父任务 artifactIds，形成共享工作区的可追溯清单。
    const mergedArtifactIds = [...new Set([...parent.artifactIds, ...artifactIds])];
    await this.db.put(owner, "tasks", {
      ...parent,
      result: finalResult,
      status: "succeeded",
      artifactIds: mergedArtifactIds,
      updatedAt: date(),
    });
    // 生成一份汇总产物，关联所有子任务产物，供对话内查看与下载。
    if (mergedArtifactIds.length > 0) {
      await this.artifact(
        owner,
        parent,
        "research_report",
        parent.title,
        finalResult || "Multi-agent research completed",
        { subtaskArtifactIds: artifactIds, sections: sections.length },
        "orchestration-summary",
      );
    }
    // 父任务经编排路径直接成功，不走 worker settled，需补发完成通知。
    await this.notify(
      owner,
      parent.title,
      "Multi-agent research complete",
      parent.id,
      `task-done:${parent.id}`,
    );
    return finalResult;
  }

  /** 编排失败时，只给父任务发一条失败通知（子任务已静默，避免逐条轰炸）。 */
  private async notifyOrchestrationFailed(
    owner: string,
    plan: OrchestrationPlan,
    reason: string,
  ): Promise<void> {
    const parent = await this.db.get<AgentTask>(owner, "tasks", plan.parentTaskId);
    if (!parent) return;
    await this.db.put(owner, "tasks", {
      ...parent,
      status: "failed",
      error: reason,
      updatedAt: date(),
    });
    await this.notify(owner, "Task needs attention", reason, parent.id, `task-error:${parent.id}`);
  }
  private async document(
    owner: string,
    task: AgentTask,
    ctx: TaskContext,
  ): Promise<Partial<AgentTask>> {
    let source = task.state.source as { mail: Mail; fileId: string } | undefined;
    if (!source) {
      const w = await this.workspace.snapshot(owner);
      const mail = w.mail.find((m) => m.id === task.input.messageId);
      if (!mail) throw new Error("Choose a current email with a PDF attachment to start this task");
      const ref = mail.attachments[0];
      if (!ref) throw new Error("This email has no PDF attachment");
      await ctx.guard();
      let file: Artifact;
      try {
        file = await this.files.get(owner, ref);
      } catch (error) {
        if (!(error instanceof AppError && error.status === 404)) throw error;
        file = await this.workspace.importAttachment(owner, ref);
      }
      source = { mail, fileId: file.id };
      task = await ctx.checkpoint({
        state: { ...task.state, source },
        evidence: [this.mailEvidence(mail)],
        plan: task.plan.map((s, i) => ({ ...s, status: i === 0 ? "succeeded" : "pending" })),
      });
      await ctx.event("step", "Found the document", file.name);
    }
    const fields = z
      .record(z.string(), z.union([z.string(), z.boolean()]))
      .optional()
      .parse(task.input.fields);
    if (!fields || !Object.keys(fields).length) {
      const file = await this.files.get(owner, source.fileId);
      const names = file.fields
        ?.filter((f) => f.type !== "unsupported")
        .map((f) => f.name)
        .join(", ");
      if (!names)
        throw new Error(
          "This PDF has no supported fillable fields. Open it in Files to review it.",
        );
      return {
        status: "waiting_input",
        question: `Enter the form values you want to use. Supported fields: ${names}. The original PDF will stay intact.`,
        state: {
          ...task.state,
          source,
          missingFields: file.fields?.filter((f) => f.type !== "unsupported"),
        },
      };
    }
    let filledId = typeof task.state.filledId === "string" ? task.state.filledId : undefined;
    if (!filledId) {
      await ctx.guard();
      const filled = await this.files.fill(owner, source.fileId, fields, `document:${task.id}`);
      filledId = filled.id;
      task = await ctx.checkpoint({
        state: { ...task.state, source, filledId },
        artifactIds: [filledId],
        plan: task.plan.map((s, i) => ({ ...s, status: i <= 1 ? "succeeded" : "pending" })),
      });
      await ctx.event("step", "Saved a filled copy", filled.name);
    }
    const input: ProposalInput = {
      kind: "email.send",
      data: {
        to: [source.mail.from],
        cc: [],
        bcc: [],
        subject: /^re:/i.test(source.mail.subject)
          ? source.mail.subject
          : `Re: ${source.mail.subject}`,
        body:
          typeof task.input.reply === "string"
            ? task.input.reply
            : "Hello,\n\nPlease find the completed form attached.\n\nThank you.",
        attachmentIds: [filledId],
        threadId: source.mail.threadId,
        replyToMessageId: source.mail.id,
      },
    };
    const proposal = await this.prepare(owner, task, input, "document-reply", ctx);
    return {
      status: "waiting_approval",
      actionId: proposal.id,
      plan: task.plan.map((s, i) => ({
        ...s,
        status: i < 3 ? "succeeded" : i === 3 ? "waiting" : "pending",
      })),
    };
  }
  private async observe(
    owner: string,
    task: AgentTask,
    ctx: TaskContext,
  ): Promise<Partial<AgentTask>> {
    const monitor = await this.db.get<Monitor>(owner, "monitors", String(task.input.monitorId));
    if (!monitor) throw new Error("Monitor not found");
    if (monitor.status !== "active")
      return { status: monitor.status === "paused" ? "paused" : "cancelled" };
    let observation: { url: string; title: string; text: string; sessionId?: string };
    if (monitor.url === "sample://availability") {
      if (this.config.mode !== "sample") throw new Error("Sample source unavailable");
      const page = await this.db.get<{ text: string }>(owner, "sample-pages", "availability");
      observation = {
        url: monitor.url,
        title: "Sample dinner availability",
        text: page?.text ?? "No tables available. Check again later.",
      };
    } else {
      await ctx.guard();
      observation = await this.browser.observe(
        owner,
        monitor.url,
        typeof task.state.sessionId === "string" ? task.state.sessionId : undefined,
        ctx.signal,
      );
    }
    const text = observation.text.replace(/\s+/g, " ").trim();
    // 证据摘要保留原始换行结构（折叠空白但不折叠整行），
    // 让来源卡片中的 Markdown 块级语法（标题/列表/引用）能正常渲染。
    const excerpt = observation.text
      .replace(/[ \t]+/g, " ")
      .replace(/ +\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const currentHash = hash(text);
    const currency =
      monitor.condition === "price_below" ? resolveMonitorCurrency(monitor) : undefined;
    if (monitor.condition === "price_below" && !currency)
      throw new Error("Choose a currency before this price watch can continue");
    const observedPrice = currency ? readMonitoredPrice(observation.text, currency) : undefined;
    const previousHash =
      typeof task.state.lastHash === "string" ? task.state.lastHash : monitor.lastHash;
    const matched =
      monitor.condition === "change"
        ? Boolean(previousHash && previousHash !== currentHash)
        : monitor.condition === "contains"
          ? text.toLowerCase().includes(monitor.value.toLowerCase())
          : observedPrice !== undefined && observedPrice < Number(monitor.value);
    const previouslyMatched = Boolean(task.state.matched);
    // For change watches, keep the page lines and a relative-time-free fingerprint of the whole text.
    const change = monitor.condition === "change";
    const lines = change ? pageLines(observation.text) : [];
    const timelessHash = change ? hash(withoutRelativeTimes(text)) : undefined;
    const savedPage =
      matched && change
        ? await this.db.get<MonitorPage>(owner, "monitor-pages", monitor.id)
        : undefined;
    // Saved lines can run ahead of a lost task outcome; use them only for the committed baseline.
    const baseline = savedPage?.hash === previousHash ? savedPage : undefined;
    // Only relative times changed anywhere on the page ("3 minutes ago"): keep watching quietly.
    const quiet = Boolean(baseline?.timelessHash && baseline.timelessHash === timelessHash);
    const shouldNotify =
      matched && !quiet && (monitor.condition === "change" || !previouslyMatched);
    const diff = baseline && shouldNotify ? diffPage(baseline.lines, lines) : undefined;
    // Empty when the change is past the saved lines; the alert then quotes the page instead.
    const changes = diff ? describePageDiff(diff) : "";
    // A notification-worthy observation is a new event, even when the page text is
    // identical to an earlier one (a change back to a seen state, or a condition that
    // cleared and reappeared). Commit its sequence with the outcome so publication
    // retries still deduplicate on the same saved notice key.
    const alertSequence = Number(task.state.alertSequence ?? 0) + (shouldNotify ? 1 : 0);
    const nextCheckAt = nextMonitorCheckAt(monitor);
    await ctx.guard();
    // Worker lease is checked before each publication; monitor control also invalidates that lease.
    const savedMonitor = await this.db.compareAndSwap(
      owner,
      "monitors",
      monitor.id,
      {
        status: "active",
        checks: monitor.checks,
        nextCheckAt: monitor.nextCheckAt,
        url: monitor.url,
        condition: monitor.condition,
        value: monitor.value,
      },
      {
        checks: monitor.checks + 1,
        lastCheckedAt: date(),
        lastHash: currentHash,
        lastValue: text.slice(0, 1000),
        nextCheckAt,
        error: null,
      },
    );
    if (!savedMonitor) throw new LostLeaseError();
    if (change)
      await this.db.put(owner, "monitor-pages", {
        id: monitor.id,
        hash: currentHash,
        timelessHash,
        lines,
      });
    await ctx.event(
      "observation",
      previousHash ? "Checked for changes" : "Saved the first observation",
      text.slice(0, 1000),
    );
    if (shouldNotify) {
      await ctx.guard();
      await ctx.event("result", "A meaningful change was found", changes || text.slice(0, 500));
    }
    const count = diff ? countPageDiff(diff) : "";
    return {
      status: "scheduled",
      nextRunAt: nextCheckAt,
      result: shouldNotify
        ? count
          ? `Change found: ${count}. A notification is ready.`
          : "Change found. A notification is ready."
        : "Watching. I'll check again on schedule.",
      state: {
        ...task.state,
        sessionId: observation.sessionId,
        lastHash: currentHash,
        resumingMonitor: false,
        matched,
        alertSequence,
        failures: 0,
        notice: shouldNotify
          ? {
              title: monitor.title,
              body: changes
                ? `Changed at ${observation.url}\n${changes}`
                : `Condition met at ${observation.url}: ${text.slice(0, 240)}`,
              key: `monitor:${monitor.id}:${alertSequence}:${currentHash}`,
            }
          : null,
      },
      error: null,
      evidence: [
        {
          id: monitor.id,
          kind: "web",
          title: observation.title,
          url: observation.url,
          excerpt: excerpt.slice(0, 600),
        },
      ],
      plan: task.plan.map((s) => ({ ...s, status: "succeeded" })),
    };
  }
}
