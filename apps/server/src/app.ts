import "./config.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Message, MessageSchema } from "@ag-ui/core";
import { CopilotKitIntelligence } from "@copilotkit/runtime/v2";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { z } from "zod";
import {
  type Channel,
  type ChannelMessage,
  calendarRangeSchema,
  channelInputSchema,
  channelMessageInputSchema,
  channelUpdateSchema,
  DEFAULT_CHANNEL_AVATAR,
  emailDraftSchema,
  type OrchestrationPlan,
  proposalSchema,
} from "../../../packages/domain/src/index.ts";
import type { MarketDataService } from "../../../packages/integrations/src/market-data.ts";
import { ActionService } from "./actions.ts";
import { AdminAccountService } from "./admin-accounts.ts";
import {
  agentConfigured,
  chatConfigured,
  defaultAgentFactory,
  makeRuntime,
  observeRun,
} from "./agent.ts";
import { type AgentMailProvider, ResendProvider } from "./agent-mail/provider.ts";
import { agentMailRoutes, agentMailWebhookRoutes } from "./agent-mail/routes.ts";
import { AgentMailService } from "./agent-mail/service.ts";
import {
  agentSpaceSchema,
  backfillMarketSource,
  type MarketAgentRecord,
  mergeMissingAgentFields,
  type PersistedAgentSpace,
} from "./agent-space.ts";
import {
  appPermissionsSchema,
  readAppPermissions,
  writeAppPermissions,
} from "./app-permissions.ts";
import { createAppleAuth } from "./apple-auth.ts";
import {
  approvalSettingsSchema,
  readApprovalSettings,
  writeApprovalSettings,
} from "./approval-settings.ts";
import { createAuth } from "./auth.ts";
import { BrowserService } from "./browser.ts";
import { ChannelMirror } from "./channel-mirror.ts";
import { ComputerService, type DockerRunner } from "./computer.ts";
import { computerRoutes } from "./computer-routes.ts";
import { assertApiDeploymentConfig, type Config } from "./config.ts";
import { appConnectorRoutes } from "./connectors/routes.ts";
import { listConnectors } from "./connectors/service.ts";
import { type ArchivedMessage, ConversationArchive } from "./conversation-archive.ts";
import {
  ConversationHistory,
  conversationHistoryPage,
  historyQuery,
  mergeRecoveredMessages,
  type RecoveredMessage,
  withMessageTimes,
} from "./conversation-history.ts";
import { CredentialVaultService } from "./credential-vault.ts";
import { credentialVaultRoutes } from "./credential-vault-routes.ts";
import { BillingService, CreditsService, creditsRoutes } from "./credits.ts";
import type { Store } from "./db.ts";
import { aguiRoutes } from "./engine/agui-routes.ts";
import { announcementRoutes } from "./engine/announcement-routes.ts";
import { auditRoutes } from "./engine/audit-routes.ts";
import { loadBuiltinSkills } from "./engine/bot-skills.ts";
import { briefingRoutes } from "./engine/briefing-routes.ts";
import { listChannelMessages, runChannelChat } from "./engine/channel-chat.ts";
import { dossierRoutes } from "./engine/dossier-routes.ts";
import { financialRoutes } from "./engine/financial-routes.ts";
import { investorRoutes } from "./engine/investor-routes.ts";
import { marketRoutes } from "./engine/market-routes.ts";
import { noteRoutes } from "./engine/notes-routes.ts";
import { sanitizePinned } from "./engine/pinned-skills.ts";
import { portfolioRoutes } from "./engine/portfolio-routes.ts";
import { priceAlertRoutes } from "./engine/price-alert-routes.ts";
import { researchRoutes } from "./engine/research-routes.ts";
import { agentRoutes } from "./engine/routes.ts";
import { AgentService } from "./engine/service.ts";
import { extractSkillPackage } from "./engine/skill-package.ts";
import { DEFAULT_SKILL_POLICY, lintSkillPolicy, loadSkillPolicy } from "./engine/skill-policy.ts";
import { skillRoutes } from "./engine/skill-routes.ts";
import { ConversationStream } from "./engine/stream.ts";
import { conversationStreamRoutes } from "./engine/stream-routes.ts";
import { suggestionRoutes } from "./engine/suggestion-routes.ts";
import { symbolRoutes, watchlistRoutes } from "./engine/watchlist-routes.ts";
import { AppError } from "./errors.ts";
import { FeedbackService, feedbackRoutes } from "./feedback.ts";
import { feedbackAdminRoutes } from "./feedback-admin.ts";
import { Files } from "./files.ts";
import { GoogleAuth } from "./google-auth.ts";
import { InviteService, inviteRoutes } from "./invite.ts";
import { backgroundFailure } from "./log.ts";
import { getMarketDataHealth } from "./market-data-health.ts";
import { applyModel, isOfferedModel } from "./models.ts";
import { resolveTaskNotifications } from "./notifications.ts";
import { NotifyDispatcher } from "./notify/outbox.ts";
import { notifyConnectionRoutes } from "./notify/routes.ts";
import { NotifyService } from "./notify/service.ts";
import { createPaymentProviders, paymentNotifyRoutes } from "./payments.ts";
import { getPdfHealth } from "./pdf-health.ts";
import { clientIp, clientKey, createRateLimitStore, rateLimit } from "./rate-limit.ts";
import type { SearchService } from "./search.ts";
import { shareApiRoutes, sharePageRoutes } from "./share-routes.ts";
import { createShareStore } from "./share-store.ts";
import { createSmsAuth } from "./sms-auth.ts";
import { createSupabaseAuth, type SupabaseAuth } from "./supabase-auth.ts";
import { createSupabaseData } from "./supabase-data.ts";
import { usageRoutes } from "./usage-routes.ts";
import { createWechatAuth } from "./wechat-auth.ts";
import { WorkspaceService } from "./workspace.ts";

/**
 * 首页 / 侧栏预览每个会话时，只回最近这么多条消息。
 *
 * 「最近一条回复」在绝大多数情况下都落在这个窗口内，取整页历史既无必要又让响应体膨胀。
 */
const PREVIEW_SCAN = 30;

/** `If-None-Match` 可能带多个标签与弱校验前缀 `W/`，逐项与当前 ETag 比对。 */
function etagMatches(header: string, etag: string) {
  return header.split(",").some((value) => {
    const tag = value.trim().replace(/^W\//, "");
    return tag === "*" || tag === etag;
  });
}

/**
 * 是否为「常驻技能数量超上限」的 zod 校验失败。
 *
 * `agentSchema.pinnedSkillIds` / `channel*.pinnedSkillIds` 的 `max` 触发时，zod 报
 * `too_big` 且路径含 `pinnedSkillIds`。用显式循环而非 `.some`，避免 zod 判别联合在
 * 泛型推断上产生过深实例化。
 */
function pinnedLimitError(error: z.ZodError): boolean {
  for (const issue of error.issues) {
    if (issue.code !== "too_big") continue;
    for (const segment of issue.path) if (segment === "pinnedSkillIds") return true;
  }
  return false;
}

/** 频道消息裁剪：只留预览文案用得到的字段，工具过程、附件等大字段不回传。 */
function previewChannelMessage(
  message: Pick<ChannelMessage, "id" | "role" | "text" | "createdAt">,
) {
  return { id: message.id, role: message.role, text: message.text, createdAt: message.createdAt };
}

/**
 * 单聊消息裁剪：role/content 足够算出预览；消息自带 createdAt 时一并保留（用于按活跃度排序）。
 *
 * 入参用 `unknown`：会话历史返回的是 Rich Threads 的 ThreadMessage，比 AG-UI 的
 * `Message` 宽（多了 activity 等形态），按字段安全取值即可。
 *
 * 只保留「用户 / 助手」正文：预览文案（latestReplyPreview / latestBotPreview）只读这两种角色，
 * 而工具结果、系统消息可能高达数 MB（例如 agent_status 的整份任务清单、桌面截图），
 * 带进预览会把响应体从几十 KB 撑到数 MB，是打开首页变慢的主因之一。
 */
function previewAgentMessage(message: unknown) {
  const record = (message ?? {}) as {
    id?: unknown;
    role?: unknown;
    content?: unknown;
    createdAt?: unknown;
  };
  const role = typeof record.role === "string" ? record.role : "";
  const keepContent = role === "user" || role === "assistant";
  return {
    id: typeof record.id === "string" ? record.id : "",
    role,
    ...(keepContent ? { content: record.content } : {}),
    ...(typeof record.createdAt === "string" ? { createdAt: record.createdAt } : {}),
  };
}

/**
 * 云端「这条线程读不到」的两类信号：
 *   - 404 `THREAD_NOT_FOUND`：线程从没建过、或已被清理（例如换过 Intelligence 项目）；
 *   - 400 `VALIDATION_ERROR`：线程 id 不是标准 UUID（客户端占位 id，如主线程加载前的 `local`）。
 *
 * 读历史时这两类都按「没有历史」处理——首页预览、打开会话不该因为某条线程缺失而整体报错。
 * SDK 未导出 `PlatformRequestError` 类，只能按 `status` 属性判断（见 docs/timeline.md）。
 */
function isMissingCloudThread(error: unknown): boolean {
  const status =
    error && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
  return status === 404 || status === 400;
}

/**
 * 读 CopilotKit 云端时的硬超时（毫秒）。
 *
 * 该 SDK 内部的 fetch 没有任何超时（见 `@copilotkit/runtime` 的 Intelligence 客户端 `#request`），
 * 跨区网络不畅（国内直连、境外机房抖动）时这些读调用会永久挂起：打开会话就一直停在
 * 「加载对话」，首页预览也一直转圈。实测正常冷读约 2~4 秒，这里给足余量，只在真正挂死时兜底。
 */
const INTELLIGENCE_READ_TIMEOUT_MS = 10_000;

/**
 * 给「读云端」的调用套一层硬超时：宁可快速失败让上层降级，也不要把请求永久挂住。
 *
 * 超时抛 504，`isMissingCloudThread` 只认 404/400，因此不会被误判成「线程不存在」。
 */
function withDeadline<T>(work: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new AppError(`${label} timed out`, 504)),
      INTELLIGENCE_READ_TIMEOUT_MS,
    );
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 把本地留存的两份副本合成一份「云端缺哪些就补哪些」的补充列表。
 *
 * 两份来源各有短板，合起来才稳：
 * - 实时归档：一轮结束时写下的完整正文，最可靠；但本次修复前助手回复从没被归档过。
 * - 回放窗口重建：把窗口里还留着的增量事件拼回正文，能救回「归档当时还没修好」的那条；
 *   但它只保留最近的 2000 条事件，长回复的头部可能已被裁掉，是不完整的副本。
 *
 * 同一 messageId 以归档为准，窗口重建只补归档没有的 id。同一 id 覆盖写不会产生副本。
 */
function recoverThreadMessages(
  archived: readonly ArchivedMessage[],
  rebuilt: readonly { id: string; role: "assistant"; text: string; at?: string }[],
): RecoveredMessage[] {
  const byId = new Map<string, RecoveredMessage>();
  for (const item of rebuilt)
    if (item.text)
      byId.set(item.id, { id: item.id, role: item.role, text: item.text, at: item.at });
  for (const item of archived)
    if (item.text)
      byId.set(item.id, { id: item.id, role: item.role, text: item.text, at: item.at });
  return [...byId.values()];
}

/**
 * 把 agent-space 里「已公开」的智能体同步到跨用户可见的智能体市场。
 *
 * - 公开：写入一条市场快照（含发布者昵称，供市场页显示「@昵称」）；
 * - 撤回公开或删除智能体：同步移除对应快照；
 * - 内容没有变化时不重复写入，保留首次发布时间。
 *
 * 市场记录挂在发布者自己的 owner 下（kind=market-agents），读取端用 `scan`
 * 跨 owner 拉全量，因此这里不需要任何跨用户写权限。
 */
async function syncAgentMarket(
  db: Store,
  owner: string,
  state: PersistedAgentSpace,
  accounts: SupabaseAuth | undefined,
) {
  const published = state.agents.filter((agent) => !agent.system && agent.public === true);
  const existing = await db.list<MarketAgentRecord>(owner, "market-agents");
  const existingById = new Map(existing.map((record) => [record.id, record]));
  const wantedIds = new Set<string>();
  let ownerName: string | undefined;
  if (published.length > 0 && accounts) {
    const profile = await accounts.readProfile(owner);
    ownerName = profile.displayName;
  }
  // 账户级自建技能库按 id 建索引，供下面解析 Agent 的 skillRefs 引用。
  const libraryById = new Map((state.skillLibrary ?? []).map((skill) => [skill.id, skill]));
  // 技能内容键与移动端 heldCustomSkills 的去重键保持一致（name/purpose/instructions/outputFormat
  // + 技能包文件 sha 列表）：同一份内容的不同 id 算重复；内容可变而 id 不变，因此比较时不能只比 id。
  // 带上 sha 列表，避免「同名同文但附带文件不同」的技能被误判为同一份（T24）。
  const skillContentKey = (skill: {
    name: string;
    purpose: string;
    instructions: string;
    outputFormat: string;
    files?: { sha256?: string }[];
  }) =>
    [
      skill.name,
      skill.purpose,
      skill.instructions,
      skill.outputFormat,
      (skill.files ?? [])
        .map((file) => file.sha256 ?? "")
        .sort()
        .join(","),
    ].join("\u0000");
  // 完整签名再带上 enabled，用于判断某条技能记录相对于市场快照是否真的变了。
  const skillSignature = (skill: { enabled: boolean } & Parameters<typeof skillContentKey>[0]) =>
    `${skill.enabled ? "1" : "0"}\u0000${skillContentKey(skill)}`;
  // 灵悟形象的稳定签名：对象按固定字段顺序拼字符串，便于前后快照做「是否变了」的比较。
  const botSignature = (bot: MarketAgentRecord["bot"]) =>
    bot ? [bot.shape, bot.color, bot.accessory, bot.eyeStyle, bot.name ?? ""].join("\u0000") : "";
  const now = new Date().toISOString();
  for (const agent of published) {
    const id = `${owner}:${agent.id}`;
    wantedIds.add(id);
    const previous = existingById.get(id);
    // 自建技能快照：先按 skillRefs 顺序从账户级技能库解析引用，再追加 agent.customSkills
    // 里不在引用中的残留副本，最后按内容去重并截断到市场记录 schema 的上限（60）。
    const customSkills: NonNullable<MarketAgentRecord["customSkills"]> = [];
    const referencedIds = new Set(agent.skillRefs ?? []);
    const seenKeys = new Set<string>();
    const maxCustomSkills = 60;
    const pushSkill = (skill: (typeof customSkills)[number]) => {
      if (customSkills.length >= maxCustomSkills) return;
      const key = skillContentKey(skill);
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      customSkills.push(skill);
    };
    for (const skillId of agent.skillRefs ?? []) {
      const skill = libraryById.get(skillId);
      if (skill) pushSkill(skill);
    }
    for (const skill of agent.customSkills ?? []) {
      if (referencedIds.has(skill.id)) continue;
      pushSkill(skill);
    }
    const next: MarketAgentRecord = {
      id,
      owner,
      ownerName,
      agentId: agent.id,
      name: agent.name,
      role: agent.role,
      persona: agent.persona,
      avatar: agent.avatar,
      // 灵悟形象随公开快照同步（旧客户端不带该键时为 undefined，前端回退旧 avatar 映射）。
      bot: agent.bot,
      // 公开的技能只含「从技能库添加的技能」：目录技能 id + 自建技能快照，
      // 模板预置的内部能力键（skills）不进入公开数据。
      installedSkills: [...(agent.installedSkills ?? [])],
      // 公开时同步自建技能完整快照（跨用户时对方看不到发布方的技能库，必须复制元数据）。
      customSkills,
      connectors: [...(agent.installedConnectors ?? [])],
      // 发布方的常驻技能随快照同步：广场详情页据此展示「常驻技能」，
      // 导入方仍只得到安装、不因此常驻（导入逻辑不消费该字段）。
      pinnedSkillIds: [...(agent.pinnedSkillIds ?? [])],
      instructions: agent.instructions,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    const unchanged =
      previous &&
      previous.ownerName === next.ownerName &&
      previous.name === next.name &&
      previous.role === next.role &&
      previous.persona === next.persona &&
      previous.avatar === next.avatar &&
      botSignature(previous.bot) === botSignature(next.bot) &&
      previous.instructions === next.instructions &&
      (previous.installedSkills ?? []).length === (next.installedSkills ?? []).length &&
      (previous.installedSkills ?? []).every(
        (skillId, index) => skillId === (next.installedSkills ?? [])[index],
      ) &&
      (previous.customSkills ?? []).length === (next.customSkills ?? []).length &&
      (previous.customSkills ?? []).every(
        (skill, index) =>
          skillSignature(skill) === skillSignature((next.customSkills ?? [])[index]),
      ) &&
      (previous.connectors ?? []).length === (next.connectors ?? []).length &&
      (previous.connectors ?? []).every((id, index) => id === (next.connectors ?? [])[index]) &&
      (previous.pinnedSkillIds ?? []).length === (next.pinnedSkillIds ?? []).length &&
      (previous.pinnedSkillIds ?? []).every(
        (id, index) => id === (next.pinnedSkillIds ?? [])[index],
      );
    if (!unchanged) await db.put(owner, "market-agents", next);
  }
  for (const record of existingById.values()) {
    if (!wantedIds.has(record.id)) await db.remove(owner, "market-agents", record.id);
  }
}

/**
 * 广场读取前的自愈同步：
 *
 * 早期公开记录可能只带内部能力键 `skills`，缺少后来补上的
 * `installedSkills` / `customSkills` 快照。若只修「保存时同步」，历史上已经公开、
 * 但发布者没有再次编辑/公开过的智能体会继续挂着旧快照，导入方仍然拿不到自建技能。
 *
 * 这里按 owner 读取当前 `agent-space`，用现有 `syncAgentMarket` 规则重建/修正广场快照。
 * 这样市场列表天然具备“读时修复”能力：
 * - 已公开但快照陈旧：补齐目录技能 / 自建技能 / 连接器；
 * - 已公开但快照缺失：重新创建；
 * - 已撤回公开但旧快照残留：顺手移除。
 */
async function repairAgentMarketOnRead(db: Store, accounts: SupabaseAuth | undefined) {
  for (const owner of await db.owners("agent-settings")) {
    const saved = await db.get<(PersistedAgentSpace & { id: string }) | null>(
      owner,
      "agent-settings",
      "space",
    );
    if (!saved) continue;
    const { id: _id, ...state } = saved;
    await syncAgentMarket(db, owner, state, accounts);
  }
}

/** 读时自愈补回智能体时的占位文案（需满足 agentSchema 的 name ≤20 / role ≤50 / persona ≤1000）。 */
const RECOVERED_AGENT_NAME = "已恢复的智能体";
const RECOVERED_AGENT_ROLE = "已恢复的智能体";
const RECOVERED_AGENT_PERSONA =
  "该智能体曾一度离线，已按历史记忆自动恢复。你可以在人设页补充它的名称、角色与指令。";

/**
 * 智能体空间「读时自愈」：把仍有记忆、却已不在 agents 里的智能体补回来。
 *
 * 记忆（kind=memories）与 Agent 空间是两套独立记录：记忆按 `agentId` 单条归属，
 * 空间则每次保存被整体覆盖。当某次保存用的 agents 列表漏掉了某个已有记忆的智能体
 * （例如保存时 agents 超过服务端上限导致整次 PUT 被拒、或客户端状态被重建），
 * 该 Agent 会从左侧栏消失，但它的记忆仍留在库里——表现为「记忆页能看到归属该
 * Agent 的记忆，左侧栏却找不到它」。
 *
 * 这里在读取空间时按记忆反查：凡「出现在某条记忆的 agentId、又不在 agents、
 * 不在频道（频道记忆以频道 id 为作用域键）、也不是账户级 default」的 id，就补回
 * 一条最小可用的 Agent 记录，让它重新出现在左侧栏。判定口径与前端 `memoryOwnerName`
 * （记忆归属 id → 显示名）严格一致，因此补回后记忆页的裸 id 也会解析回该 Agent。
 *
 * 返回自愈后的状态；无需修复时返回 null（调用方照常返回原状态）。
 */
async function recoverOrphanAgents(
  db: Store,
  owner: string,
  saved: PersistedAgentSpace,
): Promise<PersistedAgentSpace | null> {
  const [memories, channels] = await Promise.all([
    db.list<{ agentId?: string; threadId?: string }>(owner, "memories"),
    db.list<{ id: string }>(owner, "channels"),
  ]);
  if (memories.length === 0) return null;
  const knownIds = new Set(saved.agents.map((agent) => agent.id));
  const channelIds = new Set(channels.map((channel) => channel.id));
  // 用户主动删除的智能体留有墓碑：不补回，让它留下的记忆与产物改归「未归属」分组。
  const deletedIds = new Set(saved.deletedAgentIds ?? []);
  // 每个孤儿 id 只补一条，优先沿用记忆里记录过的对话线程，恢复后能接上原有对话与记忆归属。
  const orphans = new Map<string, string | undefined>();
  for (const memory of memories) {
    const id = memory.agentId?.trim() || "default";
    if (id === "default" || knownIds.has(id) || channelIds.has(id) || deletedIds.has(id)) continue;
    const threadId = memory.threadId?.trim() || undefined;
    if (!orphans.has(id) || (!orphans.get(id) && threadId)) orphans.set(id, threadId);
  }
  if (orphans.size === 0) return null;
  const threadIds = new Set(saved.agents.map((agent) => agent.threadId));
  const now = new Date().toISOString();
  const recovered: PersistedAgentSpace["agents"] = [];
  for (const [id, threadId] of orphans) {
    // agents 上限 20：只在还有余量时补回，避免自愈后反过来撑爆客户端下一次保存。
    if (saved.agents.length + recovered.length >= 20) break;
    // threadId 必须全局唯一：记忆里记录过的线程若已被别的 Agent 占用，就另起一个。
    const uniqueThreadId = threadId && !threadIds.has(threadId) ? threadId : randomUUID();
    threadIds.add(uniqueThreadId);
    recovered.push({
      id,
      threadId: uniqueThreadId,
      template: "custom",
      name: RECOVERED_AGENT_NAME,
      role: RECOVERED_AGENT_ROLE,
      persona: RECOVERED_AGENT_PERSONA,
      avatar: "orb",
      system: false,
      threadExists: true,
      createdAt: now,
      skills: [],
      customSkills: [],
    });
  }
  if (recovered.length === 0) return null;
  return { ...saved, agents: [...saved.agents, ...recovered] };
}

/** 智能体空间「备份」记录 id：与主记录 `space` 同 owner、同 kind，独立一行，互不影响。 */
const AGENT_SPACE_BACKUP_ID = "space-backup";

/**
 * 保存前给当前空间留一份备份（「保留最有价值的一版」）。
 *
 * 为什么要备份：主记录 `space` 每次保存都是**整行覆盖**，一旦某次保存的 agents 列表
 * 漏掉了某个智能体（保存时超过上限被拒后回滚、客户端状态被重建等），这一行就被覆盖
 * 成残版，库里再无历史可言，只能靠记忆反推恢复（见 recoverOrphanAgents）。
 *
 * 为什么不是「无脑存上一版」：那样紧接着的下一次保存（很可能仍是同一个残版）会立刻
 * 把好版本冲掉，备份形同虚设。这里只在**当前版本比备份拥有更多 Agent**时才刷新备份——
 * 「丢 Agent」正是要防的事故，而 Agent 变多说明这一版更完整，值得作为还原点；数量
 * 持平或更少时保留旧备份，事故窗口内始终可还原。
 */
async function snapshotAgentSpace(
  db: Store,
  owner: string,
  current: PersistedAgentSpace,
): Promise<void> {
  const existing = await db.get<{ agents?: unknown[] }>(
    owner,
    "agent-settings",
    AGENT_SPACE_BACKUP_ID,
  );
  const existingCount = existing?.agents?.length ?? -1;
  if (existingCount >= 0 && current.agents.length <= existingCount) return;
  await db.put(owner, "agent-settings", {
    id: AGENT_SPACE_BACKUP_ID,
    savedAt: new Date().toISOString(),
    ...current,
  });
}

export async function createApp(
  db: Store,
  config: Config,
  options: {
    docker?: DockerRunner;
    market?: MarketDataService;
    search?: SearchService;
    agentMailProvider?: AgentMailProvider;
    now?: () => Date;
  } = {},
) {
  assertApiDeploymentConfig(config);
  // 启动即校验平台常驻策略：技能缺失、未标 pinned_ready 或超出常驻预算时直接失败，
  // 避免坏策略在运行期静默降级（见 skill-policy.ts 的 lintSkillPolicy）。
  const policyErrors = lintSkillPolicy(DEFAULT_SKILL_POLICY, loadBuiltinSkills());
  if (policyErrors.length > 0) {
    throw new Error(`平台技能策略校验失败：\n${policyErrors.join("\n")}`);
  }
  const auth = await createAuth(db, config),
    files = new Files(db, config, auth),
    google = new GoogleAuth(db, config),
    workspace = new WorkspaceService(db, config, files, google),
    // 配置了 Supabase 项目就有账号体系；否则回退到单一共享访问密钥。
    accounts = createSupabaseAuth(config),
    // 配置了微信小程序 AppID/AppSecret 就启用微信登录；否则不暴露该入口。
    wechat = createWechatAuth(config, db),
    // 配置了 Apple 受众（Client ID）就启用 Sign in with Apple；否则不暴露该入口。
    apple = createAppleAuth(config, db),
    // 配置了阿里云短信（SMS_PROVIDER=aliyun）就启用手机号验证码登录；否则不暴露该入口。
    sms = createSmsAuth(config, db),
    // 操作行为日志与业务资源索引写入 Supabase（旁路，失败不影响主流程）。
    supabaseData = createSupabaseData(config);
  // 分享是「对外承诺长期有效」的链接，单独一套持久化：本地库 + Supabase 双写，
  // 避免数据目录重建后已发出去的链接集体失效（见 share-store.ts）。
  const shares = createShareStore({ db, config });
  const vault = new CredentialVaultService(db, config);
  const actions = new ActionService(db, {
    execute: (owner, input, connectionId, targetVersion) =>
      workspace.execute(owner, input, connectionId, targetVersion),
    prepare: (owner, input, connectionId) => workspace.prepare(owner, input, connectionId),
    connected: (owner) => workspace.connected(owner),
    connection: (owner) => workspace.connection(owner),
    decided: (owner, action) => resolveTaskNotifications(db, owner, action.taskId),
    // 「使用需确认」审批（P1）：批准后解密保险箱凭据并注入任务态，明文只在这一调用点短暂存在。
    executeCredential: (owner, input) => vault.reveal(owner, input.data.credentialId),
  });
  const browser = new BrowserService(db, config, auth, files);
  const computer = new ComputerService(db, config, options.docker);
  const agent = new AgentService(
    db,
    config,
    workspace,
    files,
    actions,
    browser,
    computer,
    options.market,
    options.search,
    vault,
  );
  // 智能体邮箱：Provider 走可替换抽象；未配置 Resend 密钥时仍可查看地址与策略，只是不能收发。
  const agentMailProvider =
    options.agentMailProvider ??
    (config.agentMailProvider === "resend"
      ? new ResendProvider({
          apiKey: config.resendApiKey,
          webhookSecret: config.resendInboundWebhookSecret,
          eventsWebhookSecret: config.resendEventsWebhookSecret,
        })
      : null);
  const agentMail = new AgentMailService({
    db,
    config,
    files,
    agent,
    provider: agentMailProvider,
    now: options.now,
  });
  agent.emailTaskSettled = (owner, task) => agentMail.onEmailTaskSettled(owner, task);
  agent.agentMail = agentMail;
  // 账号级 IM 通知连接：站内通知写成之后，再外发到用户自己绑定的钉钉/飞书机器人。
  // 与「连接」页的只读 MCP 连接分开，也不暴露给模型工具调用。
  const notify = new NotifyService({ db, config });
  const notifyDispatcher = new NotifyDispatcher({ db, config, service: notify });
  agent.notifyDispatcher = (owner, notification) => notifyDispatcher.dispatch(owner, notification);
  const intelligence = config.intelligenceApiKey
    ? new CopilotKitIntelligence({ apiKey: config.intelligenceApiKey })
    : undefined;
  const conversationStream = new ConversationStream(db);
  // 单聊消息的永久归档：CopilotKit 只管运行与回放窗口，正文副本落在自有库（自动进 Supabase）。
  const conversationArchive = new ConversationArchive(db);
  const conversationHistory = new ConversationHistory(
    async (owner, threadId) => {
      // 三处读取互不依赖，并发发出：云端正文是主副本，本地归档与回放窗口只用来补
      // 云端缺失的那一段（见 `mergeRecoveredMessages` / `recoverThreadMessages`）。
      // 缺 CPK 项目密钥（本地线程态）时跳过云端读取，完全由本地归档 + 回放窗口承载。
      const [cloud, archived, rebuilt] = await Promise.all([
        intelligence
          ? withDeadline(
              intelligence.getThreadMessages({ userId: owner, threadId }),
              "Loading conversation",
            )
              .then((result) => result.messages)
              // 线程在云端不存在（孤儿数据）或 id 非法（客户端占位 id，如 `local`）时按空
              // 历史处理，交给下面的本地副本兜底；否则打开会话会整体 502。
              .catch((error) => {
                if (isMissingCloudThread(error)) return [];
                throw error;
              })
          : Promise.resolve([]),
        // 本地副本自身失败不该连累正文：降级成「没有可补的」，别让打开会话整体失败。
        conversationArchive.forThread(owner, threadId).catch((error) => {
          backgroundFailure("conversation.history.archive", error);
          return [];
        }),
        conversationStream.rebuiltMessages(owner, threadId).catch((error) => {
          backgroundFailure("conversation.history.stream", error);
          return [];
        }),
      ]);
      return mergeRecoveredMessages(cloud, recoverThreadMessages(archived, rebuilt));
    },
    async (owner, threadId) => (await conversationStream.status(owner, threadId)).lastEventId,
  );
  const runtime = makeRuntime(
    config,
    agent,
    auth,
    intelligence,
    conversationStream,
    conversationArchive,
  );
  /**
   * 频道对话的旁路镜像：每轮结束后，把提问和成员回复额外复制一份送进 CopilotKit 云。
   *
   * 直接调用运行时自带的处理入口（与真实对话走同一条落库通道），不经过网络、也不新建会话；
   * 云端按传入的登录凭证识别用户。纯旁路：即发即忘、失败只记日志，频道照旧本地回复。
   */
  const channelMirror = new ChannelMirror(async (input, authorization) => {
    for (let attempt = 1; ; attempt += 1) {
      const response = await runtime.fetch(
        new Request("http://localhost/api/copilotkit/agent/channel-mirror/run", {
          method: "POST",
          headers: { "content-type": "application/json", authorization },
          body: JSON.stringify(input),
        }),
      );
      const detail = await response.text().catch(() => "");
      if (response.ok) return;
      // 同一线程同一时刻只允许一个 run；上一轮镜像可能还没跑完，稍后重试。
      if (attempt >= 3) throw new Error(`Channel mirror failed: ${response.status} ${detail}`);
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  });
  /**
   * 读取线程正文，并补上会话流记录的发送时间。
   *
   * 正文主副本由 Rich Threads 持久化、本身不带时间戳；当云端在被暂停/中断的 run 上
   * 没落最终正文时，`conversationHistory` 会用本地留存副本补齐（见其 `read` 回调）。
   * 每条回复下面的时间来自本服务转发流事件时记下的第一次出现时间
   * （见 `ConversationStream.messageTimes`）。
   */
  const threadMessages = async (owner: string, threadId: string) => {
    // 时间表（读本地会话流）与正文（读云端 + 本地副本）互不依赖，并发发出即可：
    // 串行会把一次跨区往返白加在「打开会话」的关键路径上（异地库实测 0.15~1.2 秒）。
    const times = conversationStream.messageTimes(owner, threadId);
    // 时间表只用于给回复补时间，失败不该连累正文；这里先挂一个兜底，避免未处理的 rejection。
    void times.catch(() => {});
    const messages = await conversationHistory.messages(owner, threadId);
    return withMessageTimes(messages, await times);
  };
  // 启动时恢复上一次在 App 里选中的模型，让选择跨重启保留。
  // 若该厂商的密钥已被移除，则回退到 .env 的 MODEL，避免指向不可用的模型。
  const savedModel = await db.get<{ model?: string }>("system", "settings", "model");
  if (savedModel?.model && isOfferedModel(config, savedModel.model))
    applyModel(config, savedModel.model);
  const app = new Hono<{ Variables: { owner: string } }>();
  // 响应压缩（gzip）：首屏有若干接口会返回数 MB 的 JSON（完整任务清单、报告、工具结果）。
  // 数据库在异地时，未压缩的明文传输会让打开页面长时间停在「加载对话」。
  // 放在最外层，对 JSON/文本统一压缩；内置过滤器已排除 text/event-stream，不会影响对话流。
  app.use(compress());
  // 除显式白名单外，正式前端域名（PUBLIC_WEB_URL）与 API 域名也始终允许跨域。
  // 这样 Render 绑定自定义前端域名后，只要 PUBLIC_WEB_URL 已同步到该域名，
  // 登录等浏览器请求就不会因为漏配 ALLOWED_ORIGINS 而被拦成 “Failed to fetch”。
  const origins = new Set([
    ...config.allowedOrigins,
    new URL(config.publicUrl).origin,
    new URL(config.webUrl ?? config.publicUrl).origin,
  ]);
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    // 真实 HTTP 必带 Host；测试里 `app.request` 只给 URL，故回退到请求 URL 的 host。
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    // 同源请求始终放行：浏览器提交同站表单或调用同站接口时也会带 `Origin` 头，
    // 其值等于当前访问的站点地址。白名单只登记了配置里的规范域名（如 PUBLIC_API_URL），
    // 用户若通过 `127.0.0.1`、内网 IP 或 IDE 预览代理等别名访问，就会因「origin 未登记」被误拦成 403。
    // 判断标准：`Origin` 的 host 与请求自身 `Host` 一致即为同源，与跨域白名单互不影响。
    let sameOrigin = false;
    if (origin && host) {
      try {
        sameOrigin = new URL(origin).host === host;
      } catch {
        sameOrigin = false;
      }
    }
    if (origin && !origins.has(origin) && !sameOrigin)
      return c.json({ error: "Origin is not allowed" }, 403);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use(
    "*",
    cors({
      origin: (origin) => (origins.has(origin) ? origin : undefined),
      allowHeaders: ["Content-Type", "Authorization", "Accept", "Last-Event-ID", "Cache-Control"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      credentials: true,
    }),
  );
  app.use(
    "*",
    bodyLimit({
      // 入站邮件原始体上限默认 25 MB（含附件）；开启智能体邮箱时整体放宽，由各接口自行校验。
      maxSize: config.agentMailEnabled
        ? Math.max(12 * 1024 * 1024, config.agentMailMaxInboundBytes ?? 25 * 1024 * 1024)
        : 12 * 1024 * 1024,
      onError: (c) =>
        c.json({ error: "Request is too large; files must be 10 MB or smaller" }, 413),
    }),
  );
  app.use(
    "/api/*",
    rateLimit(config.trustProxy ?? false, { maxRequests: config.rateLimitMaxRequests }),
  );
  app.onError((error, c) => {
    if (error instanceof z.ZodError) {
      // 常驻技能数量超上限：zod 的 `too_big` 落在 `pinnedSkillIds` 路径上，
      // 单独回 400 + `PINNED_LIMIT`，前端据此给出专属提示；其余校验失败统一 422。
      if (pinnedLimitError(error))
        return c.json({ error: "常驻技能数量超过上限", code: "PINNED_LIMIT" }, 400);
      return c.json({ error: error.issues.map((i) => i.message).join("; ") }, 422);
    }
    if (error instanceof AppError)
      return c.json(
        { error: error.message, ...(error.code ? { code: error.code } : {}) },
        error.status,
      );
    if (error.name === "PdfError" || error.name === "RecurringEventError")
      return c.json({ error: error.message }, 422);
    if (error instanceof SyntaxError) return c.json({ error: "Invalid request data" }, 400);
    // Provider and document errors are useful, but raw stack traces and token-bearing responses are not.
    console.error(`[LingWu] ${error.name}`);
    return c.json(
      {
        error:
          error.name === "PdfError" || error.name === "GoogleApiError"
            ? error.message
            : "Request failed. Check the server setup and try again.",
      },
      502,
    );
  });
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      mode: config.mode,
      // 每个用户是否各自注册登录（多用户），还是共用一个访问密钥（单用户）。
      authMode: accounts ? "supabase" : "access-key",
      agentConfigured: agentConfigured(config),
      browserConfigured: Boolean(config.workerUrl && config.workerToken),
      // 行情数据源自检：A 股缺 AKShare 时会静默回落到 Yahoo（延迟约 15 分钟），
      // 所以在健康检查里显式暴露状态，部署后据此判定 A 股链路是否完整。
      market_data: getMarketDataHealth().snapshot(),
      // 财报 PDF 解析依赖 pdftotext：缺失时解析接口返回 422，部署核对时看这个字段。
      pdf: getPdfHealth().snapshot(),
    }),
  );
  /** 登录风控：按客户端 IP 与邮箱账号两个维度限流，防暴力破解与撞库。 */
  const signInByIp = createRateLimitStore({
    windowMs: 60_000,
    maxRequests: 30,
    maxEntries: 100_000,
  });
  const signInByAccount = createRateLimitStore({
    windowMs: 60_000,
    maxRequests: 10,
    maxEntries: 100_000,
  });
  const trustProxy = config.trustProxy ?? false;
  const device = (c: { req: { header: (name: string) => string | undefined } }) =>
    c.req.header("user-agent")?.slice(0, 200) || undefined;
  const guardSignIn = (c: Context, email?: string) => {
    if (!signInByIp.take(clientKey(c, trustProxy), Date.now()))
      throw new AppError("Too many sign-in attempts. Try again in a minute.", 429);
    if (email && !signInByAccount.take(email, Date.now()))
      throw new AppError("Too many attempts for this account. Try again in a minute.", 429);
  };
  /** 旁路写入操作行为日志；未配置 Supabase 时静默跳过。 */
  const audit = (userId: string, action: string, c: Context) => {
    if (!supabaseData) return;
    void supabaseData.writeAuditLog({
      user_id: userId,
      action,
      ip: clientIp(c, trustProxy),
      user_agent: c.req.header("user-agent"),
    });
  };
  /**
   * 首次进入工作区时准备示例数据与智能体状态。
   * 所有数据都挂在 owner 名下，因此每个用户的对话完全独立。
   *
   * `inviteCode` 可选：注册请求携带邀请码时，仅在「确实是首次建档」（`agent.ensure`
   * 真正写入了身份记录）才归因给邀请人发奖；老用户重新登录时 `created=false`，不会误发。
   */
  const openWorkspace = async (owner: string, inviteCode?: string) => {
    await workspace.ensureSample(owner, actions);
    const created = await agent.ensure(owner);
    if (config.mode === "sample") await agent.refreshIdeas(owner);
    if (created && inviteCode?.trim()) {
      await inviteService
        .claimInvite(owner, inviteCode)
        .catch((error) => backgroundFailure("invite.claim", error));
    }
  };
  /** 前端据此决定展示邮箱登录还是访问密钥输入框，以及开放哪些第三方登录入口。 */
  app.get("/api/auth/config", (c) =>
    c.json({
      mode: config.mode,
      authMode: accounts ? "supabase" : "access-key",
      /** 小程序一键登录（App 内 wx.login）。 */
      wechatLogin: Boolean(wechat?.miniProgramEnabled()),
      /** 网站应用扫码 / 公众号 H5 授权登录。 */
      wechatWebLogin: Boolean(wechat?.webEnabled()),
      /** 手机号 + 短信验证码登录。 */
      smsLogin: Boolean(sms),
      /** Sign in with Apple。 */
      appleLogin: Boolean(apple),
    }),
  );
  /** 可选邀请码：各注册入口共用同一校验（长度与字符集宽松，实际有效性由 InviteService 判定）。 */
  const inviteCodeField = z.string().trim().min(1).max(32).optional();
  const accountSchema = z.object({
    email: z.email(),
    password: z.string().min(8, "Use a password with at least 8 characters").max(128),
    displayName: z.string().trim().min(1).max(80).optional(),
    /** 可选邀请码：注册时携带，用于给邀请人发奖（见 invite.ts）。 */
    invite: inviteCodeField,
  });
  app.post("/api/auth/signup", async (c) => {
    if (!accounts) throw new AppError("This deployment does not enable user accounts", 400);
    const body = accountSchema.parse(await c.req.json());
    const email = body.email.trim().toLowerCase();
    guardSignIn(c, email);
    const user = await accounts.signUp({
      email,
      password: body.password,
      displayName: body.displayName,
    });
    await openWorkspace(user.id, body.invite);
    const session = await auth.issue(user.id, user.email, device(c));
    audit(user.id, "signup", c);
    return c.json({ ...session, user: { id: user.id, email: user.email } }, 201);
  });
  app.post("/api/auth/signin", async (c) => {
    if (!accounts) throw new AppError("This deployment does not enable user accounts", 400);
    const body = accountSchema.omit({ displayName: true }).parse(await c.req.json());
    const email = body.email.trim().toLowerCase();
    guardSignIn(c, email);
    const user = await accounts.signIn({
      email,
      password: body.password,
    });
    await openWorkspace(user.id);
    const session = await auth.issue(user.id, user.email, device(c));
    audit(user.id, "signin", c);
    return c.json({ ...session, user: { id: user.id, email: user.email } });
  });
  app.post("/api/session", async (c) => {
    guardSignIn(c);
    const body = z.object({ accessKey: z.string().optional() }).parse(await c.req.json());
    const session = await auth.session(body.accessKey, device(c));
    await openWorkspace("local-user");
    return c.json(session);
  });
  /** 请求邮箱验证码（使用 Supabase Auth 的 Email OTP）。 */
  app.post("/api/auth/otp/request", async (c) => {
    if (!accounts) throw new AppError("This deployment does not enable email verification", 400);
    const body = z.object({ email: z.email() }).parse(await c.req.json());
    const email = body.email.trim().toLowerCase();
    guardSignIn(c, email);
    await accounts.sendOtp(email);
    return c.json({ ok: true });
  });
  /** 验证码登录：验证通过后返回会话（未注册邮箱自动建档）。 */
  app.post("/api/auth/otp/verify", async (c) => {
    if (!accounts) throw new AppError("This deployment does not enable email verification", 400);
    const body = z
      .object({ email: z.email(), code: z.string().regex(/^\d{6}$/), invite: inviteCodeField })
      .parse(await c.req.json());
    const email = body.email.trim().toLowerCase();
    guardSignIn(c, email);
    const user = await accounts.verifyOtp(email, body.code);
    await openWorkspace(user.id, body.invite);
    const session = await auth.issue(user.id, user.email ?? email, device(c));
    audit(user.id, "signin_otp", c);
    return c.json({ ...session, user: { id: user.id, email: user.email ?? email } });
  });
  /** 微信小程序登录：用 wx.login 的一次性 code 换取所属工作区的会话。 */
  app.post("/api/auth/wechat/login", async (c) => {
    if (!wechat?.miniProgramEnabled())
      throw new AppError("WeChat mini program sign-in is not enabled", 400);
    const body = z
      .object({ code: z.string().trim().min(1).max(128), invite: inviteCodeField })
      .parse(await c.req.json());
    guardSignIn(c);
    const claimed = await wechat.login(body.code);
    await openWorkspace(claimed.owner, body.invite);
    const session = await auth.issue(claimed.owner, undefined, device(c));
    audit(claimed.owner, "signin_wechat", c);
    return c.json({ ...session, user: { id: claimed.owner, email: null } });
  });
  /**
   * 微信网站应用扫码 / 公众号 H5 授权：返回一个跳转地址供前端打开。
   * `redirect` 为授权完成后的前端回跳地址，必须是本站允许的来源，挡掉开放重定向。
   */
  app.get("/api/auth/wechat/authorize", async (c) => {
    if (!wechat?.webEnabled()) throw new AppError("WeChat web sign-in is not enabled", 400);
    const mode = c.req.query("mode") === "h5" ? "h5" : "web";
    const rawRedirect = c.req.query("redirect");
    let redirect: string | undefined;
    if (rawRedirect) {
      try {
        const parsed = new URL(rawRedirect);
        const allowed = new Set([...config.allowedOrigins, config.webUrl]);
        const webScheme = parsed.protocol === "https:" || parsed.protocol === "http:";
        if (webScheme && allowed.has(parsed.origin)) redirect = parsed.toString();
      } catch {
        redirect = undefined;
      }
      if (!redirect) throw new AppError("Redirect target is not allowed.", 400);
    }
    // 邀请码经 state 落库，回调时随授权结果带回，用于给邀请人发奖。
    const invite = c.req.query("invite")?.trim() || undefined;
    return c.json({ url: await wechat.authorizeUrl(mode, redirect, invite) });
  });
  /**
   * 微信授权回调：WeChat 会带着 state 与 code 跳回这里。
   * 消费 state → 换身份 → 签发会话，再把会话令牌放进 URL 片段回跳前端
   * （片段不会随请求发往服务器，降低令牌在链路日志中泄漏的风险）。
   */
  app.get("/api/auth/wechat/callback", async (c) => {
    if (!wechat?.webEnabled()) throw new AppError("WeChat web sign-in is not enabled", 400);
    const state = c.req.query("state"),
      code = c.req.query("code");
    if (!state || !code) throw new AppError("WeChat callback is incomplete");
    guardSignIn(c);
    const result = await wechat.callback(state, code);
    await openWorkspace(result.owner, result.inviteCode);
    const session = await auth.issue(result.owner, undefined, device(c));
    audit(result.owner, "signin_wechat_web", c);
    if (!result.redirect) return c.html("<h1>Signed in</h1><p>Return to LingWu.</p>");
    const target = new URL(result.redirect);
    target.hash = new URLSearchParams({
      token: session.token,
      expiresAt: String(session.expiresAt),
    }).toString();
    return c.redirect(target.toString());
  });
  /** Sign in with Apple：校验客户端取得的 identityToken，通过后签发会话。 */
  app.post("/api/auth/apple/verify", async (c) => {
    if (!apple) throw new AppError("Apple sign-in is not enabled", 400);
    const body = z
      .object({ identityToken: z.string().trim().min(1).max(4096), invite: inviteCodeField })
      .parse(await c.req.json());
    guardSignIn(c);
    const result = await apple.verify(body.identityToken);
    await openWorkspace(result.owner, body.invite);
    const session = await auth.issue(result.owner, result.email, device(c));
    audit(result.owner, "signin_apple", c);
    return c.json({ ...session, user: { id: result.owner, email: result.email ?? null } });
  });
  /** 请求手机验证码（阿里云短信）；同号 60 秒一次、每小时上限在 SmsAuth 内控制。 */
  app.post("/api/auth/phone/request", async (c) => {
    if (!sms) throw new AppError("Phone sign-in is not enabled", 400);
    const body = z.object({ phone: z.string().trim().min(5).max(20) }).parse(await c.req.json());
    guardSignIn(c, body.phone);
    await sms.request(body.phone);
    return c.json({ ok: true });
  });
  /** 手机验证码登录：校验通过后返回会话（未注册手机号自动建档）。 */
  app.post("/api/auth/phone/verify", async (c) => {
    if (!sms) throw new AppError("Phone sign-in is not enabled", 400);
    const body = z
      .object({
        phone: z.string().trim().min(5).max(20),
        code: z.string().regex(/^\d{6}$/),
        invite: inviteCodeField,
      })
      .parse(await c.req.json());
    guardSignIn(c, body.phone);
    const claimed = await sms.verify(body.phone, body.code);
    await openWorkspace(claimed.owner, body.invite);
    const session = await auth.issue(claimed.owner, undefined, device(c));
    audit(claimed.owner, "signin_phone", c);
    return c.json({ ...session, user: { id: claimed.owner, email: null } });
  });
  app.get("/api/google/callback", async (c) => {
    if (c.req.query("error"))
      return c.html("<h1>Google connection cancelled</h1><p>You can return to LingWu.</p>", 400);
    const state = c.req.query("state"),
      code = c.req.query("code");
    if (!state || !code) throw new AppError("Google callback is incomplete");
    await google.callback(state, code);
    return c.html(
      "<h1>Google is connected</h1><p>Return to LingWu and refresh your workspace.</p>",
    );
  });
  app.get("/api/app-connectors/oauth/callback", (c) =>
    c.html(
      "<h1>登录还没有完成</h1><p>这个连接的登录回调还没有登记。回到灵悟，按卡片上的说明使用密钥或个人地址。</p>",
      501,
    ),
  );
  // 支付渠道与积分 / 订阅服务：渠道未配置时对应入口自动隐藏（下单接口返回 503）。
  const paymentProviders = createPaymentProviders(config);
  const creditsService = new CreditsService(db);
  const billingService = new BillingService(db);
  // 邀请奖励：每人一个邀请码，好友经邀请链接注册后给邀请人发 500 积分。
  // 邀请链接指向前端首页（分享类链接用 webUrl，未配置时回退 API 域名，见 config.ts）。
  const inviteService = new InviteService(db, creditsService, {
    baseUrl: config.webUrl ?? config.publicUrl,
  });
  // 支付异步回调：靠渠道验签，不带用户会话，同样必须挂在鉴权中间件之前。
  paymentNotifyRoutes(app, {
    providers: paymentProviders,
    billing: billingService,
    credits: creditsService,
    testMode: config.paymentTestMode,
  });
  // 智能体邮箱 Webhook：靠 Provider 验签，不走用户登录态，必须挂在鉴权中间件之前。
  agentMailWebhookRoutes(app, agentMail);
  app.use("/api/*", async (c, next) => {
    const signedRoute =
      /^\/api\/files\/[^/]+\/content$|^\/api\/browsers\/[^/]+\/(?:preview|console)$/.test(
        c.req.path,
      );
    const owner =
      signedRoute && c.req.query("signature")
        ? auth.verify(new URL(c.req.url))
        : await auth.owner(c.req.header("authorization"));
    c.set("owner", owner);
    await next();
  });
  appConnectorRoutes(app, { db, config, files });
  // 应用权限：账户级 app（连接器）授权清单。GET 返回已连接 app + 授权状态，
  // PUT 保存停用清单（只存显式停用的 slug，缺省即授权）。
  app.get("/api/app-permissions", async (c) => {
    const owner = c.get("owner");
    const [connectors, permissions] = await Promise.all([
      listConnectors({ db, config, files }, owner),
      readAppPermissions(db, owner),
    ]);
    const connected = connectors.filter((item) => item.connected);
    return c.json({
      items: connected.map((item) => ({
        slug: item.slug,
        name: item.name,
        toolCount: item.toolCount,
        enabled: !permissions.disabled.includes(item.slug),
      })),
      disabled: permissions.disabled,
    });
  });
  app.put("/api/app-permissions", async (c) => {
    const owner = c.get("owner");
    const permissions = appPermissionsSchema.parse(await c.req.json());
    await writeAppPermissions(db, owner, permissions);
    return c.json({ ok: true });
  });
  // 账号级 IM 通知连接：与「连接」页的只读 MCP 连接、多 Agent 群聊的「频道」都不同。
  notifyConnectionRoutes(app, { service: notify, dispatcher: notifyDispatcher });
  // 设置页「意见反馈」：用户提交的建议/问题落库保存，按 owner 隔离。
  feedbackRoutes(app, { service: new FeedbackService(db) });
  // 意见反馈后台：运营/产品同学用「邮箱 + 密码」登录，可自助添加管理员/用户、改密码并查看
  // 全部反馈。挂在 /admin/* 而非 /api/*，与用户登录态解耦；未配置初始管理员时相关路径返回 404。
  feedbackAdminRoutes(app, {
    service: new FeedbackService(db),
    accounts: new AdminAccountService(db),
    sign: (owner, path) => auth.signCacheable(owner, path),
    bootstrapEmail: config.adminEmail,
    bootstrapPassword: config.adminPassword,
  });
  usageRoutes(app, { db });
  // 设置页「订阅」：积分账户 / 流水、套餐目录、订阅与订单。
  creditsRoutes(app, {
    credits: creditsService,
    billing: billingService,
    providers: paymentProviders,
  });
  // 邀请：当前用户的邀请码 / 邀请链接 / 邀请统计。
  inviteRoutes(app, { invites: inviteService });
  /**
   * 当前登录用户；账号模式下 owner 就是 Supabase 用户 uuid。
   * 供 App 的「我的」页面展示昵称、邮箱等个人信息。
   */
  app.get("/api/auth/me", async (c) => {
    const session = await auth.profile(c.req.header("authorization"));
    // 头像、昵称从 user_profiles 读取，邮箱来自会话；取不到就回退 null，不影响登录本身。
    const profile = accounts ? await accounts.readProfile(session.owner) : {};
    return c.json({
      id: session.owner,
      email: session.email ?? null,
      displayName: profile.displayName ?? null,
      bio: profile.bio ?? null,
      avatarUrl: profile.avatarUrl ?? null,
      // 登录方式：每个用户各自注册登录，还是整站共用一个访问密钥。
      authMode: accounts ? "supabase" : "access-key",
      mode: config.mode,
      expiresAt: session.expiresAt,
    });
  });
  /** 更新头像、昵称与个人简介。 */
  app.put("/api/auth/profile", async (c) => {
    const session = await auth.profile(c.req.header("authorization"));
    if (!accounts) throw new AppError("Profile editing requires an email account.", 400);
    const body = await c.req.parseBody();
    const nicknameRaw = body.nickname;
    const nickname =
      typeof nicknameRaw === "string" ? z.string().max(40).parse(nicknameRaw.trim()) : undefined;
    if (nickname !== undefined && !nickname)
      throw new AppError("Enter a nickname before saving.", 422);
    const bioRaw = body.bio;
    const bio = typeof bioRaw === "string" ? z.string().max(240).parse(bioRaw.trim()) : undefined;
    const avatarFile = body.avatar;
    const avatar = avatarFile instanceof File ? avatarFile : undefined;
    const removeAvatar = body.removeAvatar === "true";
    if (nickname === undefined && bio === undefined && !avatar && !removeAvatar)
      throw new AppError("Change your profile before saving.", 422);
    if (avatar) {
      if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(avatar.type))
        throw new AppError("Choose a JPG, PNG, WebP or GIF image.", 422);
      if (avatar.size > 5 * 1024 * 1024)
        throw new AppError("Avatar images must be 5 MB or smaller.", 413);
    }
    const profile = await accounts.updateProfile(session.owner, {
      nickname,
      bio,
      removeAvatar,
      avatar: avatar
        ? { bytes: new Uint8Array(await avatar.arrayBuffer()), mimeType: avatar.type }
        : undefined,
    });
    audit(session.owner, "profile_updated", c);
    return c.json({
      id: session.owner,
      email: session.email ?? null,
      displayName: profile.displayName ?? null,
      bio: profile.bio ?? null,
      avatarUrl: profile.avatarUrl ?? null,
      authMode: "supabase",
      mode: config.mode,
      expiresAt: session.expiresAt,
    });
  });
  /** 退出登录：作废当前会话令牌（Supabase 侧账号不受影响）。 */
  app.post("/api/auth/signout", async (c) => {
    const profile = await auth.profile(c.req.header("authorization")).catch(() => undefined);
    await auth.revoke(c.req.header("authorization"));
    if (profile) audit(profile.owner, "signout", c);
    return c.json({ ok: true });
  });
  /** 多端登录管理：列出当前用户的所有活跃会话。 */
  app.get("/api/auth/sessions", async (c) => {
    const session = await auth.profile(c.req.header("authorization"));
    const sessions = await auth.sessions(session.owner);
    return c.json({
      sessions: sessions.map((s) => ({
        id: s.id,
        device: s.device ?? null,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        expiresAt: s.expiresAt,
        current: s.id === session.sessionId,
      })),
    });
  });
  /** 远程下线：撤销指定会话（只能操作属于当前登录用户的会话）。 */
  app.post("/api/auth/sessions/:id/revoke", async (c) => {
    const session = await auth.profile(c.req.header("authorization"));
    const id = c.req.param("id");
    if (!(await auth.revokeSession(session.owner, id)))
      throw new AppError("Session not found", 404);
    audit(session.owner, "session_revoked", c);
    return c.json({ ok: true });
  });
  app.get("/api/workspace", async (c) => {
    const [snapshot, reachable] = await Promise.all([
      workspace.snapshot(c.get("owner"), c.req.query("q")),
      browser.reachable(),
    ]);
    snapshot.browsers = snapshot.browsers.map((s) => browser.decorate(c.get("owner"), s));
    // A configured worker that does not answer is offline, not ready.
    snapshot.connections = snapshot.connections.map((connection) =>
      connection.id === "browser" && connection.status === "connected" && !reachable
        ? { ...connection, status: "unavailable" }
        : connection,
    );
    return c.json(snapshot);
  });
  app.get("/api/agent-space", async (c) => {
    const owner = c.get("owner");
    const saved = await db.get<PersistedAgentSpace & { id: string }>(
      owner,
      "agent-settings",
      "space",
    );
    if (!saved) return c.json(null);
    const { id: _id, ...state } = saved;
    // 读时自愈：把仍有记忆、却已从 agents 丢失的智能体补回来，避免它从左侧栏消失。
    const healed = await recoverOrphanAgents(db, owner, state);
    const next = healed ?? state;
    // 读时回填：存量 Agent 缺 marketSource 时，按 name+role 与内置条目比对补上 `builtin:<id>`，
    // 让平台策略能定向锁定常驻技能。名字或角色被用户改过的匹配不上，保持原样。
    const backfilled = backfillMarketSource(next);
    if (!healed && !backfilled) return c.json(next);
    // 只补 agents 字段（其余字段保持库中现值），避免覆盖并发的保存。
    await db.compareAndSwap(owner, "agent-settings", "space", {}, { agents: next.agents });
    return c.json(next);
  });
  app.put("/api/agent-space", async (c) => {
    const owner = c.get("owner");
    const state = agentSpaceSchema.parse(await c.req.json());
    // 覆盖前先给当前版本留一份备份，避免整行覆盖后无从还原（方案 A 的写侧）。
    const previous = await db.get<PersistedAgentSpace & { id: string }>(
      owner,
      "agent-settings",
      "space",
    );
    if (previous) {
      const { id: _id, ...previousState } = previous;
      await snapshotAgentSpace(db, owner, previousState);
    }
    // 旧客户端不认识 `pinnedSkillIds` / `marketSource`：缺键表示「未修改」，沿用库里的值。
    mergeMissingAgentFields(state, previous);
    // 写入前剔除越权 / 已卸载的常驻 id（容忍前端竞态，剔除而非报错）。
    const policy = await loadSkillPolicy(db);
    const { sanitized } = sanitizePinned(state, policy);
    await db.put(owner, "agent-settings", { id: "space", ...state });
    // 已公开到市场的智能体会随空间一并同步（公开/撤回/改名/删除都走这里）。
    await syncAgentMarket(db, owner, state, accounts);
    // 智能体邮箱按当前成员幂等补齐/回收（地址全局唯一、删除即墓碑）。
    await agentMail
      .reconcile(owner)
      .catch((error) => backgroundFailure("agent mail reconcile", error));
    return c.json({ ok: true, ...(sanitized ? { sanitized: true } : {}) });
  });
  // 备份状态：前端据此决定是否展示「恢复」入口（只在确有一份更完整的备份时有意义）。
  app.get("/api/agent-space/backup", async (c) => {
    const backup = await db.get<{ agents?: unknown[]; savedAt?: string }>(
      c.get("owner"),
      "agent-settings",
      AGENT_SPACE_BACKUP_ID,
    );
    return c.json({
      available: Boolean(backup),
      agentCount: Array.isArray(backup?.agents) ? backup.agents.length : 0,
      savedAt: backup?.savedAt ?? null,
    });
  });
  // 从备份还原空间：把备份整份写回主记录，并同步市场。返回还原后的状态供前端直接采用。
  app.post("/api/agent-space/backup/restore", async (c) => {
    const owner = c.get("owner");
    const backup = await db.get<Record<string, unknown> & { id: string }>(
      owner,
      "agent-settings",
      AGENT_SPACE_BACKUP_ID,
    );
    if (!backup) return c.json({ error: "没有可还原的备份" }, 404);
    const { id: _id, savedAt: _savedAt, ...state } = backup;
    // 备份写入时必是合法空间，这里再校验一次，防止历史遗留结构被写回主记录。
    const restored = agentSpaceSchema.parse(state);
    await db.put(owner, "agent-settings", { id: "space", ...restored });
    await syncAgentMarket(db, owner, restored, accounts);
    await agentMail
      .reconcile(owner)
      .catch((error) => backgroundFailure("agent mail reconcile", error));
    return c.json(restored);
  });
  // 智能体市场：任何登录用户都能读到所有人已公开的智能体（跨用户共享）。
  app.get("/api/market-agents", async (c) => {
    c.get("owner");
    await repairAgentMarketOnRead(db, accounts);
    const records = await db.scan<MarketAgentRecord>("market-agents");
    return c.json(records.map(({ value }) => value));
  });
  // ─── 多 Agent 群聊频道（M2）───
  app.get("/api/channels", async (c) => {
    const owner = c.get("owner");
    const channels = await db.list<Channel>(owner, "channels");
    return c.json(channels);
  });
  app.post("/api/channels", async (c) => {
    const owner = c.get("owner");
    const input = channelInputSchema.parse(await c.req.json());
    const now = new Date().toISOString();
    const installed = new Set([...(input.installedSkills ?? []), ...(input.skillRefs ?? [])]);
    // 频道常驻 id 必须是频道已安装的技能；未安装的直接剔除（P1 不支持频道锁定安装）。
    const pinnedSkillIds = (input.pinnedSkillIds ?? []).filter((id) => installed.has(id));
    const channel: Channel = {
      id: randomUUID(),
      name: input.name,
      agentIds: input.agentIds,
      description: input.description,
      avatar: input.avatar ?? DEFAULT_CHANNEL_AVATAR,
      // 频道形象（灵悟形象）：不传时渲染端按 `avatar` 推导默认搭配。
      bot: input.bot,
      instructions: input.instructions ?? "",
      installedSkills: input.installedSkills ?? [],
      skillRefs: input.skillRefs ?? [],
      ...(pinnedSkillIds.length ? { pinnedSkillIds } : {}),
      leaderId: input.agentIds.includes(input.leaderId ?? "") ? input.leaderId : input.agentIds[0],
      createdAt: now,
      updatedAt: now,
    };
    await db.put(owner, "channels", channel);
    return c.json(channel, 201);
  });
  app.patch("/api/channels/:id", async (c) => {
    const owner = c.get("owner");
    const id = c.req.param("id");
    const existing = await db.get<Channel>(owner, "channels", id);
    if (!existing) throw new AppError("Channel not found", 404);
    const patch = channelUpdateSchema.parse(await c.req.json());
    const next: Channel = { ...existing, ...patch, updatedAt: new Date().toISOString() };
    if (next.leaderId && !next.agentIds.includes(next.leaderId)) next.leaderId = next.agentIds[0];
    // 卸载 `installedSkills` / `skillRefs` 中的常驻项时，频道常驻同步剔除，避免悬空 id。
    if (next.pinnedSkillIds) {
      const installed = new Set([...(next.installedSkills ?? []), ...(next.skillRefs ?? [])]);
      next.pinnedSkillIds = next.pinnedSkillIds.filter((id) => installed.has(id));
      if (!next.pinnedSkillIds.length) delete next.pinnedSkillIds;
    }
    await db.put(owner, "channels", next);
    return c.json(next);
  });
  app.delete("/api/channels/:id", async (c) => {
    const owner = c.get("owner");
    const id = c.req.param("id");
    const existing = await db.get<Channel>(owner, "channels", id);
    if (!existing) throw new AppError("Channel not found", 404);
    await db.remove(owner, "channels", id);
    return c.json({ ok: true });
  });
  /**
   * 频道群聊历史，按时间升序。
   * 不带 limit 时返回全部（设置页要汇总附件）。带 limit 时只返回最新一页，before 再往上翻。
   */
  app.get("/api/channels/:id/messages", async (c) => {
    const owner = c.get("owner");
    const id = c.req.param("id");
    if (!(await db.get<Channel>(owner, "channels", id)))
      throw new AppError("Channel not found", 404);
    const limit = c.req.query("limit");
    const before = c.req.query("before");
    // 不带分页参数时才需要整表（设置页汇总附件）；正常打开频道带 limit，走 SQL 分页，
    // 避免每翻一页都把整张频道消息表（含大字段 tools）搬回来。
    if (limit === undefined && before === undefined)
      return c.json(await listChannelMessages(db, owner, id));
    const query = historyQuery.parse({
      ...(limit === undefined ? {} : { limit }),
      ...(before === undefined ? {} : { before }),
    });
    const page = await db.listPageByField<ChannelMessage>(
      owner,
      "channel_messages",
      "channelId",
      id,
      {
        limit: query.limit,
        ...(query.before === undefined ? {} : { before: query.before }),
        orderBy: "createdAt",
      },
    );
    if ("missing" in page)
      throw new AppError(
        "The history position is no longer available. Reload the conversation.",
        409,
      );
    return c.json({ messages: page.rows, hasMore: page.hasMore, before: page.before });
  });
  /**
   * 首页 / 侧栏的「最近消息」预览素材，一次请求返回所有频道与智能体。
   *
   * 列表页原先为每个频道、每个智能体各发一次请求（N+1）。每多一次请求就多一次登录
   * 会话校验和一次数据查询；数据库在海外时，刷新页面并发的大量请求会让这些跨区往返
   * 互相排队，明显变慢。这里把 N+1 收成一次：会话只校验一次、频道消息只查一次（再按
   * 频道分组）、智能体线程并发读取。返回的是裁剪过的消息，最终文案仍由客户端用既有
   * 纯函数计算，保证预览逻辑只有一份。
   */
  app.get("/api/home/previews", async (c) => {
    const owner = c.get("owner");
    const [space, channels, channelMessages] = await Promise.all([
      db.get<PersistedAgentSpace & { id: string }>(owner, "agent-settings", "space"),
      db.list<Channel>(owner, "channels"),
      // 预览只用到这几个小字段。频道消息整条可能带 `tools` 工具轨迹等大字段
      // （实测该表整表约 6.5 MB），全字段拉回再裁剪会把首页预览拖慢到数秒；
      // 这里在 SQL 层只投影所需字段，出网量降到几十 KB。
      db.listFields<Pick<ChannelMessage, "id" | "channelId" | "role" | "text" | "createdAt">>(
        owner,
        "channel_messages",
        ["id", "channelId", "role", "text", "createdAt"],
      ),
    ]);

    // 一条 SQL 取回全部频道消息（仅投影所需字段），在内存里按 channelId 分组，避免每个频道查一次库。
    const grouped = new Map<string, Pick<ChannelMessage, "id" | "role" | "text" | "createdAt">[]>();
    for (const message of channelMessages) {
      const list = grouped.get(message.channelId);
      if (list) list.push(message);
      else grouped.set(message.channelId, [message]);
    }
    const channelPreviews: Record<string, ReturnType<typeof previewChannelMessage>[]> = {};
    for (const channel of channels) {
      const ordered = (grouped.get(channel.id) ?? [])
        .slice()
        .sort((left, right) =>
          left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
        );
      channelPreviews[channel.id] = ordered.slice(-PREVIEW_SCAN).map(previewChannelMessage);
    }

    // 智能体线程并发读取；单个线程读不到（云端暂时不可达 / 尚无会话）按「没有消息」处理，
    // 不能让一个线程的失败拖垮整页预览。
    const agentPreviews: Record<string, ReturnType<typeof previewAgentMessage>[]> = {};
    await Promise.all(
      (space?.agents ?? []).map(async (agent) => {
        try {
          const messages = await conversationHistory.messages(owner, agent.threadId);
          agentPreviews[agent.threadId] = messages.slice(-PREVIEW_SCAN).map(previewAgentMessage);
        } catch (error) {
          agentPreviews[agent.threadId] = [];
          // 线程缺失/非法（404/400）属于正常情况——Agent 还没聊过、或本地库重建后留下孤儿 threadId。
          // 这类不记日志，否则每次进首页都会刷一片 PlatformRequestError。
          if (isMissingCloudThread(error)) return;
          console.error({
            timestamp: new Date().toISOString(),
            context: { phase: "home previews", threadId: agent.threadId },
            error: error instanceof Error ? error.name : "Thread preview failed",
          });
        }
      }),
    );

    return c.json({ channels: channelPreviews, agents: agentPreviews });
  });
  /**
   * 频道群聊流式对话：用户消息落库后，各成员依次以对话方式回复（SSE）。
   * 事件：member_start / delta / tool / member_done / leader / done / error。
   */
  app.post("/api/channels/:id/chat", async (c) => {
    const owner = c.get("owner");
    const id = c.req.param("id");
    const channel = await db.get<Channel>(owner, "channels", id);
    if (!channel) throw new AppError("Channel not found", 404);
    const input = channelMessageInputSchema.parse(await c.req.json());
    const encoder = new TextEncoder();
    const abort = new AbortController();
    c.req.raw.signal.addEventListener("abort", () => abort.abort(), { once: true });
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          let closed = false;
          const send = (event: string, data: unknown) => {
            if (closed) return;
            try {
              controller.enqueue(
                encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
              );
            } catch {
              closed = true;
            }
          };
          try {
            await runChannelChat(
              {
                db,
                config,
                files,
                models: workspace.models,
                market: agent.market,
                search: agent.search,
                browser,
                computer,
                workspace,
                service: agent,
                // 每轮结束后镜像进 CopilotKit 云；凭证沿用本次请求的登录态。
                mirror: (turn) => channelMirror.turn(turn, c.req.header("authorization") ?? ""),
              },
              owner,
              channel,
              input,
              (event) => send(event.type, event),
              abort.signal,
            );
          } catch (error) {
            send("error", {
              message: error instanceof Error ? error.message : String(error),
            });
          } finally {
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                // consumer already cancelled
              }
            }
          }
        },
        cancel() {
          abort.abort();
        },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      },
    );
  });
  /** 列出当前用户最近的编排计划（含节点状态与汇总结果），供前端呈现多 Agent 协作进度。 */
  app.get("/api/orchestrations", async (c) => {
    const owner = c.get("owner");
    const plans = await db.list<OrchestrationPlan>(owner, "orchestration_plans");
    // 按创建时间倒序，最近的在前。
    plans.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return c.json(plans);
  });
  /** 查询单个编排计划的实时状态（节点 DAG + 汇总结果）。 */
  app.get("/api/orchestrations/:id", async (c) => {
    const owner = c.get("owner");
    const id = c.req.param("id");
    const plan = await db.get<OrchestrationPlan>(owner, "orchestration_plans", id);
    if (!plan) throw new AppError("Orchestration not found", 404);
    return c.json(plan);
  });
  /** Persist the user's marketplace install choice for a plugin, skill or connector. */
  app.put("/api/capabilities/:id", async (c) => {
    const id = z
      .string()
      .trim()
      .min(1)
      .max(240)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/, "Invalid capability id")
      .parse(c.req.param("id"));
    const body = z
      .object({
        type: z.enum(["plugins", "skills", "connectors"]),
        installed: z.boolean(),
      })
      .parse(await c.req.json());
    return c.json({
      installedCapabilities: await workspace.setCapabilityInstalled(
        c.get("owner"),
        id,
        body.type,
        body.installed,
      ),
    });
  });
  /** 可选模型目录：只列出服务端已配置密钥的厂商，密钥本身永不下发到 App。 */
  app.get("/api/models", async (c) => {
    const owner = c.get("owner");
    return c.json({
      model: (await workspace.models.resolve(owner)).model ?? null,
      options: await workspace.models.choices(owner),
    });
  });
  app.get("/api/model/settings", async (c) =>
    c.json(await workspace.models.read(c.get("owner"), c.req.query("provider"))),
  );
  app.post("/api/model/settings/test", async (c) =>
    c.json(await workspace.models.test(c.get("owner"), await c.req.json())),
  );
  app.put("/api/model/settings", async (c) =>
    c.json(await workspace.models.save(c.get("owner"), await c.req.json())),
  );
  app.delete("/api/model/settings", async (c) =>
    c.json(await workspace.models.remove(c.get("owner"), c.req.query("provider"))),
  );
  /**
   * 切换当前模型。
   *
   * 仅保存当前用户的选择。每次新对话/任务执行按 owner 解析，不修改共享进程配置。
   */
  app.post("/api/model", async (c) => {
    const body = z.object({ model: z.string().trim().min(1).max(200) }).parse(await c.req.json());
    if (config.agentBackend !== "model")
      throw new AppError("This deployment does not run a switchable model backend", 400);
    return c.json(await workspace.models.select(c.get("owner"), body.model));
  });
  /** 「模型管理」：内置模型目录 + 用户自定义模型。 */
  app.get("/api/model/library", async (c) =>
    c.json(await workspace.models.library(c.get("owner"))),
  );
  app.put("/api/model/library", async (c) =>
    c.json(await workspace.models.saveCustom(c.get("owner"), await c.req.json())),
  );
  app.post("/api/model/library/discover", async (c) =>
    c.json(await workspace.models.discover(c.get("owner"), await c.req.json())),
  );
  app.post("/api/model/library/batch", async (c) =>
    c.json(await workspace.models.saveCustomBatch(c.get("owner"), await c.req.json())),
  );
  app.patch("/api/model/library", async (c) => {
    const body = z
      .object({
        model: z.string().trim().min(1).max(150),
        enabled: z.boolean(),
      })
      .parse(await c.req.json());
    return c.json(
      await workspace.models.setCustomEnabled(c.get("owner"), body.model, body.enabled),
    );
  });
  app.delete("/api/model/library", async (c) => {
    const model = z.string().trim().min(1).max(150).parse(c.req.query("model"));
    return c.json(await workspace.models.removeCustom(c.get("owner"), model));
  });
  app.route("/api/agent", agentRoutes(agent));
  app.route("/api/agent-mail", agentMailRoutes(agentMail));
  app.route("/api/watchlists", watchlistRoutes(agent));
  app.route("/api/symbols", symbolRoutes(agent));
  app.route("/api/briefings", briefingRoutes(agent));
  app.route("/api/research", researchRoutes(agent));
  app.route("/api/price-alerts", priceAlertRoutes(agent));
  app.route("/api/portfolios", portfolioRoutes(agent));
  app.route("/api/notes", noteRoutes(agent));
  app.route("/api/investor", investorRoutes(agent));
  app.route("/api/audit", auditRoutes(agent));
  app.route("/api/financials", financialRoutes(agent));
  app.route("/api/announcements", announcementRoutes(agent));
  app.route("/api/dossiers", dossierRoutes(agent));
  app.route("/api/market", marketRoutes(agent));
  app.route("/api/suggestions", suggestionRoutes(agent));
  // 常驻技能只读接口：生效清单、平台策略、常驻段预览（灰度关闭时整组 404）。
  app.route("/api", skillRoutes({ db, config }));
  /**
   * 上传技能包（zip）创建账户技能（T24）。
   *
   * 服务端解压、按 sha256 把文件写进 BlobStore，并解析 SKILL.md 生成文本字段；这里只把
   * 结果返回给前端（**不**写 space），由前端走现有「加入技能库」路径决定是否保存。
   */
  app.post("/api/skill-library/package", async (c) => {
    const data = await c.req.parseBody();
    const file = data.file;
    if (!(file instanceof File)) throw new AppError("请选择 .zip 技能包", 400);
    const locale = c.req.query("locale")?.trim() || undefined;
    const pkg = await extractSkillPackage({
      bytes: new Uint8Array(await file.arrayBuffer()),
      blobs: files.blobStore,
      ...(locale ? { locale } : {}),
    });
    const now = new Date().toISOString();
    return c.json(
      {
        id: randomUUID(),
        name: pkg.name,
        purpose: pkg.purpose,
        instructions: pkg.instructions,
        outputFormat: pkg.outputFormat,
        enabled: true,
        version: 1,
        createdAt: now,
        updatedAt: now,
        files: pkg.files,
      },
      201,
    );
  });
  app.route("/api/conversation/stream", conversationStreamRoutes(conversationStream));
  app.route("/api/computer", computerRoutes(computer, files));
  app.route("/api/credential-vault", credentialVaultRoutes(vault));
  // 智能体权限（审批）设置：读取/保存审批模式与「始终询问 / 无需询问即允许」规则。
  app.get("/api/approval-settings", async (c) =>
    c.json(await readApprovalSettings(db, c.get("owner"))),
  );
  app.put("/api/approval-settings", async (c) => {
    const owner = c.get("owner");
    const settings = approvalSettingsSchema.parse(await c.req.json());
    await writeApprovalSettings(db, owner, settings);
    return c.json({ ok: true });
  });
  // 对话分享：`POST /api/shares` 需登录，`GET /s/:id` 是给收件人看的公开页面。
  app.route("/api/shares", shareApiRoutes({ shares, config }));
  app.route("/s", sharePageRoutes({ shares, config }));
  app.get("/api/calendars", async (c) => c.json(await workspace.calendars(c.get("owner"))));
  app.get("/api/calendar/events", async (c) => {
    const query = z
      .object({
        calendarId: z.string().min(1).max(1024).optional(),
        timeMin: z.iso.datetime({ offset: true }).optional(),
        timeMax: z.iso.datetime({ offset: true }).optional(),
      })
      .parse(c.req.query());
    if (query.timeMin && query.timeMax) calendarRangeSchema.parse(query);
    return c.json(await workspace.events(c.get("owner"), query));
  });
  app.get("/api/mail/threads/:id", async (c) =>
    c.json(await workspace.thread(c.get("owner"), c.req.param("id"))),
  );
  app.post("/api/actions", async (c) => {
    const input = proposalSchema.parse(await c.req.json());
    if (input.kind === "email.send")
      for (const id of input.data.attachmentIds) await files.get(c.get("owner"), id);
    return c.json(await actions.propose(c.get("owner"), input), 201);
  });
  app.post("/api/actions/:id/decide", async (c) => {
    const body = z
      .object({ hash: z.string(), decision: z.enum(["approve", "deny"]) })
      .parse(await c.req.json());
    return c.json(
      await actions.decide(c.get("owner"), c.req.param("id"), body.hash, body.decision),
    );
  });
  app.get("/api/drafts", async (c) => c.json(await db.list(c.get("owner"), "drafts")));
  app.post("/api/drafts", async (c) => {
    const body = emailDraftSchema
      .extend({ id: z.string().uuid().optional() })
      .parse(await c.req.json());
    const existing = body.id
      ? await db.get<{ createdAt: string }>(c.get("owner"), "drafts", body.id)
      : null;
    if (body.id && !existing) throw new AppError("Draft not found", 404);
    return c.json(
      await db.put(c.get("owner"), "drafts", {
        ...body,
        id: body.id ?? randomUUID(),
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      }),
      201,
    );
  });
  app.get("/api/main-thread", async (c) => {
    const owner = c.get("owner");
    await db.insertIfAbsent(owner, "conversation-settings", {
      id: "main",
      threadId: randomUUID(),
      existing: false,
    });
    const main = await db.get<{
      id: string;
      threadId: string;
      existing?: boolean;
      initialized?: boolean;
    }>(owner, "conversation-settings", "main");
    if (!main) throw new AppError("Main conversation could not be loaded", 503);
    // 本地线程态（缺 CPK 项目密钥）：不连云端 Rich Threads，主线程 id 即本地生成的
    // UUID，正文由 conversation_messages 归档 + 回放窗口承载，直接返回即可跨设备恢复。
    if (!intelligence) {
      return c.json({ threadId: main.threadId, existing: true });
    }
    try {
      const current = await withDeadline(
        intelligence.getOrCreateThread({
          threadId: main.threadId,
          userId: owner,
          agentId: "default",
        }),
        "Connecting to Rich Threads",
      );
      // 主线程「自动捞回」：只要当前主线程还是空的，就尝试把最近有内容的历史线程挂回来。
      //
      // 早期实现用 `initialized` 当一次性开关，问题在于**当次没找到历史时它也会被置为 true**，
      // 于是把恢复永久锁死：之后即便历史线程变得可读，主线程也不会再被挂回去——这正是
      // 「Supabase 里有归档、左侧栏却看不到」的直接成因。现在改为仅以「主线程为空」为触发条件：
      // 恢复成功后主线程不再为空，扫描自然停止；`initialized` 只作「已恢复过」的标记保留，不再参与判断。
      if (!current.created) {
        const streamStatus = await conversationStream.status(owner, main.threadId);
        if (!streamStatus.active) {
          try {
            const currentMessages = await withDeadline(
              intelligence.getThreadMessages({
                threadId: main.threadId,
                userId: owner,
              }),
              "Checking the main conversation",
            );
            if (currentMessages.messages.length === 0) {
              const { threads } = await withDeadline(
                intelligence.listThreads({
                  userId: owner,
                  agentId: "default",
                  limit: 20,
                }),
                "Listing conversations",
              );
              const candidates = threads
                .filter((thread) => thread.id !== main.threadId && !thread.archived)
                .sort(
                  (left, right) =>
                    Date.parse(right.updatedAt ?? "") - Date.parse(left.updatedAt ?? ""),
                )
                .slice(0, 3);
              for (const candidate of candidates) {
                try {
                  const history = await withDeadline(
                    intelligence.getThreadMessages({
                      threadId: candidate.id,
                      userId: owner,
                    }),
                    "Checking a conversation",
                  );
                  if (history.messages.length === 0) continue;
                  await db.put(owner, "conversation-settings", {
                    ...main,
                    threadId: candidate.id,
                    existing: true,
                    initialized: true,
                  });
                  console.info({
                    timestamp: new Date().toISOString(),
                    context: {
                      phase: "main-thread history recovery",
                      from: main.threadId,
                      to: candidate.id,
                      messages: history.messages.length,
                    },
                  });
                  return c.json({ threadId: candidate.id, existing: true });
                } catch {
                  // A single inaccessible thread must not block the remaining candidates.
                }
              }
            }
          } catch (error) {
            // 单次云端读取失败不影响本次会话；下次打开会再试（不再写死 `initialized` 导致锁死）。
            console.error({
              timestamp: new Date().toISOString(),
              context: { phase: "main-thread history check" },
              error: error instanceof Error ? error.name : "History check failed",
            });
          }
        }
      }
    } catch (error) {
      // getOrCreateThread 只在异常时抛错：线程不存在时会走创建成功路径。
      // 若平台返回 404/409，说明该 threadId 在云端存在但当前 userId 查不到
      // （孤儿/约束冲突数据），此时为该 owner 重建新主线程 id，避免永久 502；
      // 其余情况（平台故障或普通错误）保持原行为返回 502，不产生新 id。
      const status =
        error && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
      if (status === 404 || status === 409) {
        const replacement = randomUUID();
        try {
          await withDeadline(
            intelligence.getOrCreateThread({
              threadId: replacement,
              userId: owner,
              agentId: "default",
            }),
            "Rebuilding the main conversation",
          );
          await db.put(owner, "conversation-settings", {
            id: "main",
            threadId: replacement,
            existing: false,
          });
          return c.json({ threadId: replacement, existing: false });
        } catch (rebuildError) {
          console.error({
            timestamp: new Date().toISOString(),
            context: { phase: "main-thread rebuild", replacedThread: main.threadId },
            error: rebuildError instanceof Error ? rebuildError.name : "Thread rebuild failed",
          });
        }
      } else {
        console.error({
          timestamp: new Date().toISOString(),
          context: {
            phase: "main-thread connect",
            ...(typeof status === "number" ? { status } : {}),
          },
          error: error instanceof Error ? error.name : "Main thread unavailable",
        });
      }
      throw new AppError(
        "Main conversation is unavailable. Check the Rich Threads connection and try again.",
        502,
      );
    }
    return c.json({ threadId: main.threadId, existing: true });
  });
  app.get("/api/conversation/threads/:threadId/messages", async (c) => {
    const query = historyQuery.parse(c.req.query());
    return c.json(
      conversationHistoryPage(await threadMessages(c.get("owner"), c.req.param("threadId")), query),
    );
  });
  app.get("/api/conversation/threads/:threadId/context", async (c) =>
    c.json({
      messages: await threadMessages(c.get("owner"), c.req.param("threadId")),
    }),
  );
  // 小程序 wx.request 不支持 PATCH，重命名走 POST 代理到 Rich Threads。
  app.post("/api/conversation/threads/:threadId/name", async (c) => {
    const body = await c.req.json().catch(() => null);
    const rawName =
      body && typeof body === "object" && typeof (body as { name?: unknown }).name === "string"
        ? (body as { name: string }).name
        : "";
    const name = rawName.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!name) throw new AppError("Conversation name is required", 400);
    // 本地线程态：重命名落本地（conversation_threads 记录），不依赖云端 Rich Threads。
    if (!intelligence) {
      await db.put(c.get("owner"), "conversation_threads", {
        id: c.req.param("threadId"),
        name,
        updatedAt: new Date().toISOString(),
      });
      return c.json({ id: c.req.param("threadId"), name });
    }
    try {
      return c.json(
        await withDeadline(
          intelligence.updateThread({
            threadId: c.req.param("threadId"),
            userId: c.get("owner"),
            agentId: "default",
            updates: { name },
          }),
          "Renaming conversation",
        ),
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (isMissingCloudThread(error)) throw new AppError("Conversation not found", 404);
      throw new AppError("Renaming the conversation failed", 502);
    }
  });
  app.get("/api/conversation", async (c) => {
    const saved = (await db.get<{ messages: Message[] }>(
      c.get("owner"),
      "conversations",
      "default",
    )) ?? { messages: [] };
    return c.json(
      c.req.query("limit") !== undefined || c.req.query("before") !== undefined
        ? conversationHistoryPage(saved.messages, historyQuery.parse(c.req.query()))
        : saved,
    );
  });
  app.put("/api/conversation", async (c) => {
    const body = await c.req.json();
    const messages = z.array(z.unknown()).max(1000).parse(body.messages);
    for (const message of messages) MessageSchema.parse(message);
    await db.put(c.get("owner"), "conversations", { id: "default", messages });
    return c.json({ ok: true });
  });
  app.post("/api/files", async (c) => {
    const data = await c.req.parseBody();
    const file = data.file;
    if (!(file instanceof File)) throw new AppError("Choose a supported document or image file");
    return c.json(
      await files.import(
        c.get("owner"),
        file.name,
        new Uint8Array(await file.arrayBuffer()),
        "Uploaded by you",
      ),
      201,
    );
  });
  app.get("/api/files/:id/content", async (c) => {
    const file = await files.get(c.get("owner"), c.req.param("id"));
    // 文件内容按 id 不可变：配合稳定签名 URL 允许浏览器缓存一天，重复打开不再回源。
    const etag = `"${file.id}-${file.size}"`;
    c.header("Cache-Control", "private, max-age=86400, immutable");
    c.header("ETag", etag);
    const ifNoneMatch = c.req.header("if-none-match");
    if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) return c.body(null, 304);
    c.header("Content-Type", file.mimeType);
    c.header("X-Content-Type-Options", "nosniff");
    if (file.mimeType === "text/html") c.header("Content-Security-Policy", "sandbox");
    const inline =
      file.mimeType === "application/pdf" ||
      file.mimeType === "text/html" ||
      file.mimeType === "text/markdown" ||
      file.mimeType === "text/plain" ||
      file.mimeType === "text/csv" ||
      file.mimeType === "application/json" ||
      file.mimeType.startsWith("image/");
    c.header(
      "Content-Disposition",
      `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    );
    return c.body(await files.bytes(c.get("owner"), file.id));
  });
  app.post("/api/files/:id/fill", async (c) => {
    const body = z
      .object({ fields: z.record(z.string(), z.union([z.string(), z.boolean()])) })
      .parse(await c.req.json());
    return c.json(await files.fill(c.get("owner"), c.req.param("id"), body.fields), 201);
  });
  app.delete("/api/files/:id", async (c) => {
    await files.remove(c.get("owner"), c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/mail/import-attachment", async (c) => {
    const body = z.object({ reference: z.string() }).parse(await c.req.json());
    return c.json(await workspace.importAttachment(c.get("owner"), body.reference), 201);
  });
  app.post("/api/google/connect", async (c) => {
    const body = z.object({ capability: z.enum(["read", "write"]) }).parse(await c.req.json());
    if (config.mode === "sample") {
      await db.put(c.get("owner"), "settings", {
        id: "google",
        enabled: true,
        connectionId: randomUUID(),
      });
      return c.json({ url: null, connected: true });
    }
    return c.json(await google.connect(c.get("owner"), body.capability === "write"));
  });
  app.post("/api/google/disconnect", async (c) => {
    if (config.mode === "sample")
      await db.put(c.get("owner"), "settings", { id: "google", enabled: false });
    else await google.disconnect(c.get("owner"));
    return c.json({ ok: true });
  });
  app.post("/api/browsers", async (c) => {
    const body = z.object({ url: z.url().max(4096) }).parse(await c.req.json());
    return c.json(await browser.create(c.get("owner"), body.url), 201);
  });
  app.get("/api/browsers/:id", async (c) => {
    const owner = c.get("owner");
    return c.json(browser.decorate(owner, await browser.get(owner, c.req.param("id"))));
  });
  app.post("/api/browsers/:id/navigate", async (c) => {
    const body = z.object({ url: z.url().max(4096) }).parse(await c.req.json());
    return c.json(await browser.navigate(c.get("owner"), c.req.param("id"), body.url));
  });
  app.post("/api/browsers/:id/close", async (c) =>
    c.json(await browser.close(c.get("owner"), c.req.param("id"))),
  );
  app.get("/api/browsers/:id/read", async (c) =>
    c.json(await browser.read(c.get("owner"), c.req.param("id"))),
  );
  app.post("/api/browsers/:id/reopen", async (c) => {
    const raw = await c.req.text();
    const body = z.object({ url: z.url().max(4096).optional() }).parse(raw ? JSON.parse(raw) : {});
    return c.json(await browser.reopen(c.get("owner"), c.req.param("id"), body.url));
  });
  app.post("/api/browsers/:id/import-downloads", async (c) =>
    c.json(await browser.imports(c.get("owner"), c.req.param("id"))),
  );
  app.get("/api/browsers/:id/preview", async (c) => {
    const response = await browser.preview(c.get("owner"), c.req.param("id"));
    c.header("Content-Type", "image/png");
    return c.body(await response.arrayBuffer());
  });
  app.get("/api/browsers/:id/console", async (c) => {
    await browser.get(c.get("owner"), c.req.param("id"));
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' blob:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
    );
    return c.html(browser.console(c.get("owner"), c.req.param("id")));
  });
  app.post("/api/browsers/:id/console", async (c) => {
    await browser.input(c.get("owner"), c.req.param("id"), await c.req.json());
    return c.json({ ok: true });
  });
  app.all("/api/copilotkit/*", async (c) => {
    const configured =
      config.agentBackend === "model"
        ? (await workspace.models.resolve(c.get("owner"))).configured
        : agentConfigured(config);
    if (!configured)
      throw new AppError(
        "Configure a model and provider API key, or a valid AG-UI endpoint, to start chat",
        503,
      );
    const response = await runtime.fetch(c.req.raw);
    // Runtime 1.70 emits SSE strings; a WHATWG Response body requires byte chunks.
    const encoder = new TextEncoder();
    const body = response.body?.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
        },
      }),
    );
    return new Response(body, { status: response.status, headers: response.headers });
  });
  /**
   * 标准 AG-UI 服务端入口：让任意 AG-UI 客户端直连灵悟。与 `/api/copilotkit/*` 共用
   * 同一套 Agent 执行链与两条旁路（账本镜像 + 正文归档），只是出口是裸 AG-UI SSE。
   * 详见 docs/技术方案-AG-UI进一步集成.md。
   */
  app.route(
    "/api/ag-ui",
    aguiRoutes({
      configured: (owner) => chatConfigured(config, agent, owner),
      createAgent: defaultAgentFactory(config, agent, conversationStream),
      observeRun: (owner, input, source) =>
        observeRun(input, owner, source, {
          stream: conversationStream,
          archive: conversationArchive,
        }),
    }),
  );
  if (config.webDistDir) {
    // 桌面壳场景：同一端口托管导出的 Web 前端，窗口页面与 API 同源，省掉 CORS 与
    // file:// 下的资源绝对路径问题。未匹配的 GET 回退到 index.html（SPA 路由）。
    const webIndex = readFileSync(resolve(config.webDistDir, "index.html"), "utf8");
    app.use("/*", serveStatic({ root: config.webDistDir }));
    app.get("*", (c) => (c.req.path.startsWith("/api/") ? c.notFound() : c.html(webIndex)));
  } else {
    app.get("/", (c) =>
      c.json({ name: "LingWu", app: "http://localhost:8081", health: "/api/health" }),
    );
  }
  return {
    app,
    auth,
    files,
    actions,
    workspace,
    agent,
    computer,
    conversationStream,
    agentMail,
    notifyDispatcher,
  };
}
