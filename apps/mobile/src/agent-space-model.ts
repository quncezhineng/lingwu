/**
 * Client-side Agent workspace model.
 *
 * The existing server stores conversations and user-level resources. This model
 * supplies the missing multi-Agent layer without pretending that unsupported
 * Agent-scoped server data already exists: each Agent owns a stable thread id and
 * its presentation/skills, while user-level resources remain global.
 */

import type { Channel, ChannelInput } from "../../../packages/domain/src/channel";
import {
  PINNED_LIMIT_AGENT,
  PINNED_LIMIT_CHANNEL,
  type SkillFileRef,
} from "../../../packages/domain/src/skills";
import { DEFAULT_LINGWU_BOT, type LingwuBotConfig, normalizeLingwuBot } from "./lingwu-bot-model";

export type AgentTemplateId =
  | "general"
  | "market"
  | "asset"
  | "research"
  | "earnings"
  | "macro"
  | "risk"
  | "review"
  | "custom";
export type AgentAvatarId = "orb" | "bloom" | "moon" | "planet" | "cat";
/** 说话语气（人设页「语气」）。取值与 i18n `status.*` 一一对应。 */
export type AgentTone = "formal" | "casual" | "playful" | "concise" | "warm";
/** 回答详略（人设页「话说多少」）。取值与 i18n `status.*` 一一对应。 */
export type AgentCommunication = "short" | "detailed" | "bullets";
export type SelectionLike = { id: string; existing: boolean };

export const AGENT_TONES: readonly AgentTone[] = ["formal", "casual", "playful", "concise", "warm"];
export const AGENT_COMMUNICATIONS: readonly AgentCommunication[] = ["short", "detailed", "bullets"];
export const DEFAULT_AGENT_TONE: AgentTone = "warm";
export const DEFAULT_AGENT_COMMUNICATION: AgentCommunication = "detailed";

export interface AgentSkill {
  id: string;
  name: string;
  purpose: string;
  instructions: string;
  outputFormat: string;
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  /**
   * 技能包附带文件清单（T24，≤50）：`SKILL.md` 之外还带 `references/`、`scripts/` 等文件时写入。
   * 内容按 `sha256` 存在服务端对象存储，这里只记元数据；纯文本技能与旧客户端不带该字段。
   */
  files?: SkillFileRef[];
  /**
   * 是否允许在我的电脑沙箱里运行这份技能的脚本（T24）。
   * 默认不写即视为 false：只有用户主动打开开关、或本人上传的技能包才放行。
   */
  scriptsAllowed?: boolean;
}

/** 新建 / 编辑技能时可写的字段（T24 起技能包可携带文件与脚本开关）。 */
export type SkillDraft = Pick<AgentSkill, "name" | "purpose" | "instructions" | "outputFormat"> & {
  /** 技能包文件清单；未提供表示「沿用既有文件、只改正文」。 */
  files?: SkillFileRef[];
  /** 脚本执行开关；未提供表示「沿用既有设置」。 */
  scriptsAllowed?: boolean;
};

export interface AgentDefinition {
  id: string;
  threadId: string;
  template: AgentTemplateId;
  name: string;
  role: string;
  persona: string;
  avatar: AgentAvatarId;
  /**
   * 灵悟形象：形状 / 颜色 / 星芒 / 眼睛四要素（见 `lingwu-bot-model`）。
   * 用户没自定义过时不写该字段，读取端按 `avatar` 推导（`agentBotConfig`），
   * 保证幂等归一化不多出 key，也让旧数据自动获得新形象。
   */
  bot?: LingwuBotConfig;
  /** 说话语气，参与对话上下文。 */
  tone: AgentTone;
  /** 回答详略，参与对话上下文。 */
  communication: AgentCommunication;
  /** 系统提示词（人设页「指令」）：每次对话前作为指令注入。 */
  instructions: string;
  /** 这个 Agent 专用的模型（`provider/model-id`，含版本号）；留空表示跟随工作区默认模型。 */
  model?: string;
  /** The system-created default Agent cannot be deleted. */
  system: boolean;
  /** 置顶：在左侧 Agent 列表中排在未置顶的 Agent 之前（不改动 agents 的实际存储顺序）。 */
  pinned?: boolean;
  /** 是否已公开到智能体市场（点击详情页「公开」后置为 true）。 */
  public?: boolean;
  /**
   * 从智能体市场导入的来源标记：`builtin:<内置 id>` 或 `market:<owner>:<agentId>`。
   * 平台策略据此定向锁定常驻技能；用户自建的智能体不写该字段。
   */
  marketSource?: string;
  /**
   * 用户常驻技能 id：命中后每轮对话强制注入正文（上限 3）。不含平台锁定常驻项，
   * 也不含频道常驻。旧客户端不带该字段，保持可选以兼容。
   */
  pinnedSkillIds?: string[];
  /** True once the server has created or already knows this thread. */
  threadExists: boolean;
  createdAt: string;
  skills: string[];
  /** 从技能目录安装到该 Agent 的技能 id；详情页据此区分「已安装」。 */
  installedSkills: string[];
  /** 账户级技能库里的自建技能 id。编辑原件后，引用它的 Agent 立即看到新内容。 */
  skillRefs: string[];
  /** 分配给这个智能体的连接 id。连接本身仍是账户级的。 */
  installedConnectors?: string[];
  customSkills: AgentSkill[];
}

export interface AgentUserPreferences {
  name: string;
  risk: string;
  markets: string[];
  areas: string[];
  goal: string;
  horizon: string;
}

export interface AgentSpaceState {
  version: 1;
  currentAgentId: string;
  agents: AgentDefinition[];
  /** 账户级自建技能库：创建技能只入库，是否挂到某个 Agent 由「添加到智能体」决定。 */
  skillLibrary: AgentSkill[];
  /**
   * 被用户主动删除的智能体 id（删除墓碑）。删除后它的记忆与产物仍留在全局，
   * 只是改归「未归属」分组；这份墓碑让服务端读时自愈不再把这些 Agent 补回来。
   * 旧数据 / 旧服务端没有该字段时按空数组处理。
   */
  deletedAgentIds?: string[];
  preferences: AgentUserPreferences;
  onboardingDone: boolean;
  onboardingStep: number;
}

export interface AgentSpaceRemoteLoad {
  storageKey: string;
  request: number;
  /** Writes are allowed only after this exact request returned the server copy. */
  writable: boolean;
}

export const SYSTEM_AGENT_ID = "system-agent";
export const AGENT_SPACE_STORAGE_KEY = ["lingwu", "agent", "space", "v1"].join(".");

function accountStorageHash(accountIdentity: string) {
  let hash = 2166136261;
  for (let index = 0; index < accountIdentity.length; index += 1) {
    hash ^= accountIdentity.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Keep offline Agent data scoped to the signed-in account. The hash avoids
 * writing the account email itself into browser storage keys.
 */
export function agentSpaceStorageKey(accountIdentity?: string | null) {
  const identity = accountIdentity?.trim().toLowerCase();
  return identity ? `${AGENT_SPACE_STORAGE_KEY}.${accountStorageHash(identity)}` : null;
}

/**
 * 旧 `avatar` → 灵悟形象 的兜底推导。
 *
 * 早于本次改版创建 / 同步的 Agent 只有 `avatar`，没有 `bot`。渲染端用这份映射把
 * 老头像换算成新的形状与颜色，既保证老用户升级后形象不「丢失」，也让归一化保持幂等
 * （读时为派生值，不落盘）。
 */
export const LEGACY_AVATAR_BOT: Record<AgentAvatarId, LingwuBotConfig> = {
  orb: { shape: "droplet", color: "#0e7c86", accessory: "spark", eyeStyle: "standard" },
  bloom: { shape: "peak", color: "#d95336", accessory: "spark", eyeStyle: "standard" },
  moon: { shape: "circle", color: "#3a83f7", accessory: "spark", eyeStyle: "standard" },
  planet: { shape: "bead", color: "#a9c6f5", accessory: "spark", eyeStyle: "standard" },
  cat: { shape: "page", color: "#d98e2b", accessory: "spark", eyeStyle: "standard" },
};

/**
 * 取一个 Agent 的灵悟形象：优先用用户自定义的 `bot`，否则按 `avatar` 推导。
 * 渲染端只认这个函数，不直接读 `agent.bot` / `agent.avatar`。
 */
export function agentBotConfig(agent: Pick<AgentDefinition, "avatar" | "bot">): LingwuBotConfig {
  return agent.bot ?? LEGACY_AVATAR_BOT[agent.avatar] ?? DEFAULT_LINGWU_BOT;
}

export const AGENT_TEMPLATES: Record<
  Exclude<AgentTemplateId, "general">,
  Pick<AgentDefinition, "name" | "role" | "persona" | "avatar" | "bot" | "skills">
> = {
  market: {
    name: "行情 Agent",
    role: "市场观察员",
    persona: "专注行情和重要变化。先说发生了什么，再说明和自选的关系，不把噪声当机会。",
    avatar: "bloom",
    bot: { shape: "peak", color: "#d95336", accessory: "spark", eyeStyle: "standard" },
    skills: ["quote", "brief", "research", "reminder", "search", "files", "notes", "memory"],
  },
  asset: {
    name: "资产 Agent",
    role: "组合观察员",
    persona:
      "盯住持仓结构与风险敞口，讲清每笔盈亏怎么来的。资产分开算，模拟组合不当成真实账户收益。",
    avatar: "planet",
    bot: { shape: "bead", color: "#a9c6f5", accessory: "spark", eyeStyle: "standard" },
    skills: ["portfolio", "risk", "goals", "notes", "files", "memory", "finance", "reminder"],
  },
  research: {
    name: "研究 Agent",
    role: "个股研究员",
    persona: "从商业模式、竞争格局和估值三件事回答。不确定的地方直接说不知道，不为了完整而编数据。",
    avatar: "orb",
    bot: { shape: "gem", color: "#7c5cbf", accessory: "spark", eyeStyle: "standard" },
    skills: ["research", "financials", "search", "brief", "files", "notes", "memory"],
  },
  earnings: {
    name: "财报 Agent",
    role: "财报解读者",
    persona: "读财报和业绩会，先看这一季有没有兑现上一季的指引，再判断变化是结构性还是季节性。",
    avatar: "cat",
    bot: { shape: "page", color: "#d98e2b", accessory: "spark", eyeStyle: "standard" },
    skills: ["financials", "research", "calendar", "files", "notes", "memory"],
  },
  macro: {
    name: "宏观 Agent",
    role: "宏观观察员",
    persona: "关注利率、汇率和大宗商品的传导，先讲机制再讲结论，不用宏观叙事替代对具体标的的判断。",
    avatar: "bloom",
    bot: { shape: "orbit", color: "#4661b0", accessory: "spark", eyeStyle: "standard" },
    skills: ["brief", "search", "research", "reminder", "notes", "memory"],
  },
  risk: {
    name: "风控 Agent",
    role: "风险官",
    persona: "先想下跌时会发生什么。盯集中度、回撤和相关性，宁可保守也不给虚假的安全感。",
    avatar: "moon",
    bot: { shape: "shield", color: "#546e7a", accessory: "spark", eyeStyle: "standard" },
    skills: ["risk", "portfolio", "goals", "files", "notes", "memory"],
  },
  review: {
    name: "复盘 Agent",
    role: "复盘教练",
    persona: "陪用户复盘已经发生的交易，区分运气和能力，指出能重复执行的纪律问题，不事后诸葛亮。",
    avatar: "moon",
    bot: { shape: "cloud", color: "#7c5cbf", accessory: "spark", eyeStyle: "standard" },
    skills: ["portfolio", "notes", "ideas", "goals", "files", "memory"],
  },
  custom: {
    name: "我的 Agent",
    role: "自定义研究助理",
    persona: "按你明确提供的目标工作，先理解问题，给出简短且可验证的回答。",
    avatar: "moon",
    bot: { shape: "circle", color: "#3a83f7", accessory: "spark", eyeStyle: "standard" },
    skills: ["files", "notes", "memory", "search", "research"],
  },
};

export const DEFAULT_PREFERENCES: AgentUserPreferences = {
  name: "",
  risk: "",
  markets: [],
  areas: [],
  goal: "",
  horizon: "",
};

const PREFERENCE_MARKETS = new Set(["A股", "港股", "美股", "基金"]);

export function parsePreferenceFocus(
  value: string,
): Pick<AgentUserPreferences, "markets" | "areas"> {
  const items = [
    ...new Set(
      value
        .split(/[、,，;；|\n]+/)
        .map((item) => item.trim().slice(0, 40))
        .filter(Boolean),
    ),
  ];
  return {
    markets: items.filter((item) => PREFERENCE_MARKETS.has(item)).slice(0, 30),
    areas: items.filter((item) => !PREFERENCE_MARKETS.has(item)).slice(0, 30),
  };
}

export const SYSTEM_AGENT_CAPABILITIES = [
  "quote",
  "brief",
  "research",
  "financials",
  "notes",
  "files",
  "memory",
  "goals",
  "ideas",
  "search",
  "reminder",
] as const;

export const AGENT_CAPABILITY_LABELS: Record<string, { zh: string; en: string }> = {
  quote: { zh: "行情与自选", en: "Quotes & watchlist" },
  brief: { zh: "市场简报", en: "Market brief" },
  research: { zh: "标的研究", en: "Research" },
  financials: { zh: "财报解析", en: "Earnings" },
  portfolio: { zh: "组合观察", en: "Portfolio" },
  risk: { zh: "风险与对照", en: "Risk & comparison" },
  notes: { zh: "笔记与领悟卡", en: "Notes & insights" },
  reminder: { zh: "自动化", en: "Automation" },
  goals: { zh: "目标与跟进", en: "Goals" },
  ideas: { zh: "主动建议", en: "Ideas" },
  files: { zh: "资料与成果", en: "Files & results" },
  memory: { zh: "偏好与记忆", en: "Memory" },
  search: { zh: "搜索与网页", en: "Search & web" },
  browser: { zh: "浏览器", en: "Browser" },
  computer: { zh: "智能体电脑", en: "Agent computer" },
  mail: { zh: "邮件", en: "Mail" },
  calendar: { zh: "日历", en: "Calendar" },
  finance: { zh: "收支 CSV", en: "Finance CSV" },
};

const AVATARS: readonly AgentAvatarId[] = ["orb", "bloom", "moon", "planet", "cat"];
const TEMPLATES: readonly AgentTemplateId[] = [
  "general",
  "market",
  "asset",
  "research",
  "earnings",
  "macro",
  "risk",
  "review",
  "custom",
];

export function createSystemAgent(
  threadId: string,
  now = new Date().toISOString(),
): AgentDefinition {
  return {
    id: SYSTEM_AGENT_ID,
    threadId,
    template: "general",
    name: "小悟",
    role: "投研助理",
    persona: "清晰、耐心，先给结论，再说依据；不确定的地方明确说明。",
    avatar: "orb",
    // 小悟的灵悟形象：墨青灵光水滴，与设计包的团队固定搭配一致。
    bot: { shape: "droplet", color: "#0e7c86", accessory: "spark", eyeStyle: "standard" },
    tone: DEFAULT_AGENT_TONE,
    communication: DEFAULT_AGENT_COMMUNICATION,
    instructions: "",
    system: true,
    threadExists: true,
    createdAt: now,
    skills: [...SYSTEM_AGENT_CAPABILITIES],
    installedSkills: [],
    skillRefs: [],
    customSkills: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function stringArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** 技能包文件清单上限，与服务端 `skillFileRefSchema` / agentSchema 的 ≤50 一致。 */
const SKILL_FILES_MAX = 50;
/** 单个技能包文件的字节上限（1 MB），与服务端上传校验一致。 */
const SKILL_FILE_MAX_BYTES = 1_048_576;
const SKILL_FILE_KINDS = new Set(["reference", "script", "asset"]);

/** 与服务端同一口径：拒绝 `..` 越界、绝对路径与反斜杠。 */
function safeSkillFilePath(path: string) {
  if (!path || path.startsWith("/") || path.includes("\\")) return false;
  return !path.split("/").some((segment) => segment === ".." || !segment);
}

/**
 * 清洗技能包文件清单（T24）：逐项校验，非法项丢弃；按路径去重后截到 50。
 * 全空时返回 undefined，让纯文本技能不产出多余的 `files` 键（幂等归一化风格）。
 */
function normalizeSkillFiles(value: unknown): SkillFileRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const byPath = new Map<string, SkillFileRef>();
  for (const item of value) {
    if (!isRecord(item)) continue;
    const path = stringValue(item.path).trim().slice(0, 300);
    const sha256 = stringValue(item.sha256).trim();
    const mime = stringValue(item.mime).trim().slice(0, 120);
    const kind = stringValue(item.kind);
    if (!safeSkillFilePath(path) || !mime) continue;
    if (!/^[a-f0-9]{64}$/.test(sha256) || !SKILL_FILE_KINDS.has(kind)) continue;
    const size = Math.max(0, Math.min(Math.trunc(Number(item.size) || 0), SKILL_FILE_MAX_BYTES));
    byPath.set(path, {
      path,
      size,
      sha256,
      kind: kind as SkillFileRef["kind"],
      mime,
    });
  }
  if (!byPath.size) return undefined;
  return [...byPath.values()].slice(0, SKILL_FILES_MAX);
}

function normalizeSkill(value: unknown): AgentSkill | undefined {
  if (!isRecord(value)) return undefined;
  const id = stringValue(value.id);
  const name = stringValue(value.name);
  const instructions = stringValue(value.instructions);
  if (!id || !name || !instructions) return undefined;
  const createdAt = stringValue(value.createdAt, new Date(0).toISOString());
  const skill: AgentSkill = {
    id,
    name: name.slice(0, 40),
    purpose: stringValue(value.purpose).slice(0, 120),
    instructions: instructions.slice(0, 4000),
    outputFormat: stringValue(value.outputFormat).slice(0, 800),
    enabled: value.enabled !== false,
    version: Math.max(1, Math.trunc(Number(value.version) || 1)),
    createdAt,
    updatedAt: stringValue(value.updatedAt, createdAt),
  };
  // 技能包文件清单同理：有内容才写入，纯文本技能不产出多余字段。
  const files = normalizeSkillFiles(value.files);
  if (files) skill.files = files;
  // 脚本执行开关只在开启时写入；缺省（含旧数据）视为 false。
  if (value.scriptsAllowed === true) skill.scriptsAllowed = true;
  return skill;
}

/** 模型标识：`provider/model-id`，与服务端模型目录的取值范围一致。 */
const MODEL_SPEC = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,149}$/;

function normalizeAgentModel(value: unknown) {
  const spec = stringValue(value).trim();
  return MODEL_SPEC.test(spec) ? spec : undefined;
}

function normalizeAgent(value: unknown, mainThreadId: string): AgentDefinition | undefined {
  if (!isRecord(value)) return undefined;
  const id = stringValue(value.id);
  if (!id) return undefined;
  const system = id === SYSTEM_AGENT_ID;
  const template = TEMPLATES.includes(value.template as AgentTemplateId)
    ? (value.template as AgentTemplateId)
    : system
      ? "general"
      : "custom";
  const defaults = system
    ? createSystemAgent(mainThreadId)
    : {
        ...createSystemAgent(mainThreadId),
        template,
        name: "我的 Agent",
        role: "自定义研究助理",
        persona: AGENT_TEMPLATES.custom.persona,
        avatar: AGENT_TEMPLATES.custom.avatar,
        bot: AGENT_TEMPLATES.custom.bot,
        system: false,
        threadExists: false,
        skills: [...AGENT_TEMPLATES.custom.skills],
      };
  const skills = stringArray(value.skills).filter((skill) => skill in AGENT_CAPABILITY_LABELS);
  const avatar: AgentAvatarId = AVATARS.includes(value.avatar as AgentAvatarId)
    ? (value.avatar as AgentAvatarId)
    : defaults.avatar;
  const agent: AgentDefinition = {
    ...defaults,
    id,
    // A system Agent always uses the server's canonical main thread.
    threadId: system ? mainThreadId : stringValue(value.threadId) || id,
    template,
    name: stringValue(value.name, defaults.name).slice(0, 20) || defaults.name,
    // role ≤ 50，与服务端 agentSchema 对齐；内置智能体导入时 role 会是市场简介（最长约 39 字）。
    role: stringValue(value.role, defaults.role).slice(0, 50) || defaults.role,
    persona: stringValue(value.persona, defaults.persona).slice(0, 1000) || defaults.persona,
    avatar,
    tone: AGENT_TONES.includes(value.tone as AgentTone) ? (value.tone as AgentTone) : defaults.tone,
    communication: AGENT_COMMUNICATIONS.includes(value.communication as AgentCommunication)
      ? (value.communication as AgentCommunication)
      : defaults.communication,
    instructions: stringValue(value.instructions).slice(0, 4000),
    system,
    threadExists: system || value.threadExists === true,
    createdAt: stringValue(value.createdAt, defaults.createdAt),
    skills: skills.length ? skills : defaults.skills,
    installedSkills: [...new Set(stringArray(value.installedSkills))].slice(0, 60),
    skillRefs: [...new Set(stringArray(value.skillRefs))].slice(0, 60),
    customSkills: Array.isArray(value.customSkills)
      ? value.customSkills
          .map(normalizeSkill)
          .filter((skill): skill is AgentSkill => Boolean(skill))
      : [],
  };
  // 灵悟形象：只有客户端确实带了形象对象才落盘；缺失时读取端按 `avatar` 推导
  // （`agentBotConfig`），既保证归一化幂等，也让老数据自动获得新形象。
  if (isRecord(value.bot)) {
    agent.bot = normalizeLingwuBot(value.bot, LEGACY_AVATAR_BOT[avatar] ?? DEFAULT_LINGWU_BOT);
  } else {
    delete agent.bot;
  }
  // 没有专属模型时不写字段：键不存在才等于「跟随默认模型」，也让持久化前后保持一致。
  const model = normalizeAgentModel(value.model);
  if (model) agent.model = model;
  // 置顶同理：只在置顶时写入标记，未置顶的 Agent 不产出多余字段（幂等归一化不会多出 key）。
  if (value.pinned === true) agent.pinned = true;
  // 公开同理：只在公开时写入标记，未公开的 Agent 不产出多余字段。
  if (value.public === true) agent.public = true;
  // 连接同理：只在有挂载记录时写入，空的 Agent 不产出多余字段（幂等归一化不会多出 key）。
  const installedConnectors = [...new Set(stringArray(value.installedConnectors))].slice(0, 20);
  if (installedConnectors.length) agent.installedConnectors = installedConnectors;
  // 导入来源同理：只在有值时写入，未从市场导入的 Agent 不产出多余字段。
  const marketSource = stringValue(value.marketSource).trim().slice(0, 300);
  if (marketSource) agent.marketSource = marketSource;
  // 常驻技能同理：非空才写入（去重后截到上限），未设常驻的 Agent 不产出多余字段。
  const pinnedSkillIds = [...new Set(stringArray(value.pinnedSkillIds))].slice(
    0,
    PINNED_LIMIT_AGENT,
  );
  if (pinnedSkillIds.length) agent.pinnedSkillIds = pinnedSkillIds;
  return agent;
}

function normalizePreferences(value: unknown): AgentUserPreferences {
  if (!isRecord(value)) return { ...DEFAULT_PREFERENCES };
  return {
    name: stringValue(value.name).slice(0, 20),
    risk: stringValue(value.risk).slice(0, 40),
    markets: [...new Set(stringArray(value.markets).map((item) => item.slice(0, 40)))].slice(0, 30),
    areas: [...new Set(stringArray(value.areas).map((item) => item.slice(0, 40)))].slice(0, 30),
    goal: stringValue(value.goal).slice(0, 120),
    horizon: stringValue(value.horizon).slice(0, 40),
  };
}

/**
 * 与前端 skill-sharing 的 skillFingerprint、服务端 app.ts 的 skillContentKey 同口径：
 * 四项文本 + 技能包文件的 sha 列表（排序后拼接）相同才算同一份技能。带上 sha 列表，
 * 避免「同名同文但附带文件不同」的技能被误判为同一份（T24）。
 */
function skillContentKey(skill: AgentSkill) {
  return [
    skill.name,
    skill.purpose,
    skill.instructions,
    skill.outputFormat,
    (skill.files ?? [])
      .map((file) => file.sha256 ?? "")
      .sort()
      .join(","),
  ].join("\u0000");
}

/**
 * 账户级技能库 normalize：老版本没有该字段，从各 Agent 的自建技能按内容去重迁移，
 * 保证升级后已有技能仍出现在「我的技能」里；已带字段时按同样口径清洗并去重。
 */
function normalizeSkillLibrary(value: unknown, agents: AgentDefinition[]): AgentSkill[] {
  const source: unknown[] = Array.isArray(value)
    ? value
    : agents.flatMap((agent) => agent.customSkills);
  const byContent = new Map<string, AgentSkill>();
  for (const item of source) {
    const skill = normalizeSkill(item);
    if (!skill) continue;
    const key = skillContentKey(skill);
    const seen = byContent.get(key);
    if (!seen || skill.updatedAt > seen.updatedAt) byContent.set(key, skill);
  }
  return [...byContent.values()];
}

/** 把和技能库内容相同的旧副本收成引用，之后改库里的原件就会作用到这个 Agent。 */
export function linkCopiedSkills(
  agent: AgentDefinition,
  library: readonly AgentSkill[],
): AgentDefinition {
  const refs = new Set(agent.skillRefs);
  const copies: AgentSkill[] = [];
  for (const copy of agent.customSkills) {
    const match = library.find((skill) => skillContentKey(skill) === skillContentKey(copy));
    if (match) refs.add(match.id);
    else if (!refs.has(copy.id)) copies.push(copy);
  }
  return { ...agent, skillRefs: [...refs].slice(0, 60), customSkills: copies };
}

/** 这个 Agent 实际持有的自建技能：技能库引用优先，对不上指纹的旧副本仍保留。 */
export function heldCustomSkills(
  agent: AgentDefinition,
  library: readonly AgentSkill[],
): AgentSkill[] {
  const byId = new Map(library.map((skill) => [skill.id, skill]));
  const referenced = agent.skillRefs
    .map((id) => byId.get(id))
    .filter((skill): skill is AgentSkill => Boolean(skill));
  const referencedKeys = new Set(referenced.map(skillContentKey));
  const leftovers = agent.customSkills.filter(
    (skill) => !agent.skillRefs.includes(skill.id) && !referencedKeys.has(skillContentKey(skill)),
  );
  return [...referenced, ...leftovers];
}

/** 删除墓碑的记录上限，与服务端 `agentSpaceSchema.deletedAgentIds`（≤200）保持一致。 */
export const DELETED_AGENT_IDS_MAX = 200;

/**
 * 把某个智能体 id 记入删除墓碑（保留最近 200 条）。
 * 删除智能体后据此跳过服务端读时自愈，避免「删掉的 Agent 又被补回来」；
 * id 已在墓碑里时不产生变化，保证幂等。
 */
export function rememberDeletedAgentId(
  ids: readonly string[] | undefined,
  agentId: string,
): string[] {
  const id = agentId.trim();
  const current = ids ?? [];
  if (!id || current.includes(id)) return [...current];
  return [...current, id].slice(-DELETED_AGENT_IDS_MAX);
}

/** Parses persisted state and always guarantees exactly one system Agent. */
export function normalizeAgentSpace(value: unknown, mainThreadId: string): AgentSpaceState {
  const record = isRecord(value) ? value : {};
  const seen = new Set<string>();
  const threadIds = new Set<string>([mainThreadId]);
  const agents: AgentDefinition[] = [];
  for (const item of Array.isArray(record.agents) ? record.agents : []) {
    let agent = normalizeAgent(item, mainThreadId);
    if (!agent || seen.has(agent.id)) continue;
    seen.add(agent.id);
    if (!agent.system && threadIds.has(agent.threadId)) {
      agent = { ...agent, threadId: nextThreadId() };
    }
    threadIds.add(agent.threadId);
    agents.push(agent);
  }
  const skillLibrary = normalizeSkillLibrary(record.skillLibrary, agents);
  for (let index = 0; index < agents.length; index += 1) {
    agents[index] = linkCopiedSkills(agents[index], skillLibrary);
  }
  const systemIndex = agents.findIndex((agent) => agent.id === SYSTEM_AGENT_ID);
  if (systemIndex === -1) agents.unshift(createSystemAgent(mainThreadId));
  else agents[systemIndex] = { ...agents[systemIndex], system: true, threadId: mainThreadId };
  const requestedCurrent = stringValue(record.currentAgentId);
  const currentAgentId = agents.some((agent) => agent.id === requestedCurrent)
    ? requestedCurrent
    : SYSTEM_AGENT_ID;
  // 删除墓碑：去重后保留最近一批；仍存在于 agents 的 id 不再算「已删除」，顺手清掉。
  const presentIds = new Set(agents.map((agent) => agent.id));
  const deletedAgentIds = [...new Set(stringArray(record.deletedAgentIds))]
    .filter((id) => !presentIds.has(id))
    .slice(-DELETED_AGENT_IDS_MAX);
  return {
    version: 1,
    currentAgentId,
    agents,
    skillLibrary,
    deletedAgentIds,
    preferences: normalizePreferences(record.preferences),
    onboardingDone: record.onboardingDone === true,
    onboardingStep: Math.max(0, Math.min(4, Math.trunc(Number(record.onboardingStep) || 0))),
  };
}

/**
 * The server response is authoritative. In particular, `null` means this is a
 * first-time account and must not inherit Agent data cached by anyone else.
 */
export function resolveRemoteAgentSpace(remote: unknown, mainThreadId: string): AgentSpaceState {
  return remote
    ? normalizeAgentSpace(remote, mainThreadId)
    : normalizeAgentSpace(undefined, mainThreadId);
}

export function agentSpaceRemoteSettled(
  remote: AgentSpaceRemoteLoad | undefined,
  storageKey: string,
  request: number,
) {
  return remote?.storageKey === storageKey && remote.request === request;
}

export function agentSpaceCanPersist(
  remote: AgentSpaceRemoteLoad | undefined,
  storageKey: string,
  request: number,
) {
  return remote?.writable === true && agentSpaceRemoteSettled(remote, storageKey, request);
}

export function nextThreadId() {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    return `agent-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createAgentFromTemplate(
  template: Exclude<AgentTemplateId, "general">,
  options: {
    id?: string;
    threadId?: string;
    name?: string;
    role?: string;
    persona?: string;
    avatar?: AgentAvatarId;
    /** 灵悟形象；未提供时沿用模板预置（`AGENT_TEMPLATES[template].bot`）。 */
    bot?: LingwuBotConfig;
    tone?: AgentTone;
    communication?: AgentCommunication;
    instructions?: string;
    /** 内部能力键，与模板预置合并（如从市场导入时复制发布方的技能）。 */
    skills?: string[];
    /** 从技能目录安装到该 Agent 的技能 id（如从市场导入时预置目录技能）。 */
    installedSkills?: string[];
    /** 自建技能完整快照（如从市场导入时复制发布方的自建技能内容）。 */
    customSkills?: AgentSkill[];
    /** 预置分配给该智能体的连接器引用 id（账户级资产，仅存 id 引用）。 */
    installedConnectors?: string[];
    /** 从市场导入的来源标记（`builtin:<id>` / `market:<owner>:<agentId>`）。 */
    marketSource?: string;
    now?: string;
  } = {},
): AgentDefinition {
  const preset = AGENT_TEMPLATES[template];
  const now = options.now ?? new Date().toISOString();
  const agent: AgentDefinition = {
    id: options.id ?? nextThreadId(),
    threadId: options.threadId ?? nextThreadId(),
    template,
    name: (options.name ?? preset.name).trim().slice(0, 20) || preset.name,
    // role ≤ 50，与服务端 agentSchema 对齐（内置智能体导入时 role 会是市场简介）。
    role: (options.role ?? preset.role).trim().slice(0, 50) || preset.role,
    persona: (options.persona ?? preset.persona).trim().slice(0, 1000) || preset.persona,
    avatar: options.avatar ?? preset.avatar,
    // 灵悟形象：显式传入优先，否则用模板预置；归一化时再统一兜底。
    bot: options.bot ?? preset.bot,
    tone: options.tone ?? DEFAULT_AGENT_TONE,
    communication: options.communication ?? DEFAULT_AGENT_COMMUNICATION,
    instructions: options.instructions?.slice(0, 4000) ?? "",
    system: false,
    threadExists: false,
    createdAt: now,
    // 导入的技能键与模板预置去重合并，上限与服务端 skills（≤30）一致。
    skills: [...new Set([...preset.skills, ...(options.skills ?? [])])].slice(0, 30),
    // 从技能目录安装的技能 id（导入时预置），上限与服务端 installedSkills（≤60）一致。
    installedSkills: [...new Set(options.installedSkills ?? [])].slice(0, 60),
    skillRefs: [],
    // 自建技能快照（导入时复制发布方内容）；服务端 agentSchema 上限 60，与市场记录对齐。
    customSkills: [...(options.customSkills ?? [])].slice(0, 60),
  };
  // 连接器引用在导入时才会有值；空时不产出多余字段（幂等归一化不会多出 key）。
  const installedConnectors = [...new Set(options.installedConnectors ?? [])].slice(0, 20);
  if (installedConnectors.length) agent.installedConnectors = installedConnectors;
  // 导入来源同理：从市场导入时才会有值，非空才写入，避免普通创建的 Agent 多出空字段。
  const marketSource = options.marketSource?.trim().slice(0, 300);
  if (marketSource) agent.marketSource = marketSource;
  return agent;
}

export function createCustomSkill(
  input: SkillDraft,
  existing?: AgentSkill,
  now = new Date().toISOString(),
): AgentSkill {
  const skill: AgentSkill = {
    id: existing?.id ?? nextThreadId(),
    name: input.name.trim().slice(0, 40),
    purpose: input.purpose.trim().slice(0, 120),
    instructions: input.instructions.trim().slice(0, 4000),
    outputFormat: input.outputFormat.trim().slice(0, 800),
    enabled: existing?.enabled ?? true,
    version: existing ? existing.version + 1 : 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  // 技能包文件清单：编辑正文时未提供 files 表示沿用原件；替换技能包时用新清单覆盖。
  const files = input.files ?? existing?.files;
  if (files?.length) skill.files = files.slice(0, SKILL_FILES_MAX);
  // 脚本开关：false 与「未提供」都落到缺省（不写字段），只有主动开启才写入。
  const scriptsAllowed = input.scriptsAllowed ?? existing?.scriptsAllowed;
  if (scriptsAllowed === true) skill.scriptsAllowed = true;
  return skill;
}

/** 账户级技能库的记录上限，与服务端 `agentSpaceSchema.skillLibrary`（≤200）保持一致。 */
const SKILL_LIBRARY_MAX = 200;

/**
 * 从智能体市场导入时，把发布方公开的自建技能快照复制成导入用户技能库里的独立记录。
 *
 * - 内容四项（名称/用途/工作提示词/输出格式）与 `enabled` 和发布方快照完全一致，
 *   保证功能配置、参数定义、执行逻辑原样沿用；
 * - 记录使用**全新 id 与当前时间戳**（version 从 1 重新起算），与创建者的技能彻底隔离，
 *   导入后在「我的技能」里是一条独立的记录，可独立编辑 / 删除 / 管理；
 * - 技能库里已有同内容记录时复用其 id（与 linkCopiedSkills / normalizeSkillLibrary 的
 *   内容指纹去重口径一致），重复导入同一智能体不会在技能库里堆出重复记录；
 * - 技能库已满（≥200，与服务端上限一致）时不再新增记录，避免整次保存被 422 拒绝；
 *   未新增的记录不进入 refs，绝不挂悬空的引用。
 * - 技能包文件清单随记录一起复制（内容寻址，同 sha 不重复上传）；但**导入的他人技能
 *   一律不写 `scriptsAllowed`**（缺省即 false）：脚本能不能在用户电脑里跑，必须由用户
 *   在技能详情页自己打开开关，不能由发布方的快照代为放行（T24）。
 *
 * @param copies 发布方公开的自建技能快照（market 记录 customSkills，服务端已限 ≤60）
 * @param library 导入用户当前的账户级技能库
 * @returns 复制后（或复用后）的技能库、应按原顺序挂到导入 Agent 上的 `skillRefs`，
 *   以及「发布方技能 id → 导入方技能库 id」的改号映射（`idMap`，供常驻配置改写用）
 */
export function copySkillsIntoLibrary(
  copies: readonly AgentSkill[],
  library: readonly AgentSkill[],
  now = new Date().toISOString(),
): { skillLibrary: AgentSkill[]; refs: string[]; idMap: Map<string, string> } {
  const next = [...library];
  const refs: string[] = [];
  // 自建技能复制进技能库会换 id，记下改号映射；常驻配置里的自建技能 id 据此改写。
  const idMap = new Map<string, string>();
  for (const copy of copies) {
    const key = skillContentKey(copy);
    const match = next.find((skill) => skillContentKey(skill) === key);
    if (match) {
      refs.push(match.id);
      idMap.set(copy.id, match.id);
      continue;
    }
    if (next.length >= SKILL_LIBRARY_MAX) continue;
    const record: AgentSkill = {
      id: nextThreadId(),
      name: copy.name.slice(0, 40),
      purpose: copy.purpose.slice(0, 120),
      instructions: copy.instructions.slice(0, 4000),
      outputFormat: copy.outputFormat.slice(0, 800),
      enabled: copy.enabled !== false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    if (copy.files?.length) record.files = copy.files.slice(0, SKILL_FILES_MAX);
    next.push(record);
    refs.push(record.id);
    idMap.set(copy.id, record.id);
  }
  return { skillLibrary: next, refs, idMap };
}

/**
 * 导入市场智能体时常驻配置（`pinnedSkillIds`）的改写。
 *
 * 发布方的常驻 id 分两类，导入到新 Agent 上需要分别处理：
 * - 技能目录 id：导入方本地同 id 可解析，原样保留；
 * - 自建技能 id：复制进导入方技能库时会改号（见 `copySkillsIntoLibrary`），
 *   用 `customIdMap`（发布方 id → 导入方新 id）改写。
 *
 * 只保留导入后本 Agent 实际生效技能（`effectiveSkillIds`，即已安装的目录技能 +
 * 技能库引用）中的 id，其余（未随导入带来 / 未安装）丢弃；去重并截到 `PINNED_LIMIT_AGENT`。
 * 结果为空时返回 `undefined`，表示该 Agent 无常驻配置（不写 `pinnedSkillIds`）。
 */
export function remapImportedPinnedSkills(
  pinnedSkillIds: readonly string[] | undefined,
  customIdMap: ReadonlyMap<string, string>,
  effectiveSkillIds: readonly string[],
): string[] | undefined {
  if (!pinnedSkillIds?.length) return undefined;
  const available = new Set(effectiveSkillIds);
  const out: string[] = [];
  for (const id of pinnedSkillIds) {
    const mapped = customIdMap.get(id) ?? id;
    if (!available.has(mapped) || out.includes(mapped)) continue;
    out.push(mapped);
    if (out.length >= PINNED_LIMIT_AGENT) break;
  }
  return out.length ? out : undefined;
}

/**
 * Installation lives on the server. A browser cache may draft the rest of the
 * agent, but it must not present catalog skills or library references as installed.
 */
export function draftAgentSpace(state: AgentSpaceState): AgentSpaceState {
  return {
    ...state,
    agents: state.agents.map((agent) => ({
      ...agent,
      installedSkills: [],
      skillRefs: [],
      customSkills: [],
    })),
  };
}

/** Install or remove a catalog skill on one agent. The id is stored, not a copy of the file. */
export function setCatalogSkillInstalled(
  state: AgentSpaceState,
  agentId: string,
  skillId: string,
  installed: boolean,
): AgentSpaceState {
  const id = skillId.trim();
  if (!id) return state;
  const target = state.agents.find((agent) => agent.id === agentId);
  if (!target || target.installedSkills.includes(id) === installed) return state;
  return {
    ...state,
    agents: state.agents.map((agent) => {
      if (agent.id !== agentId) return agent;
      if (installed) {
        return { ...agent, installedSkills: [...agent.installedSkills, id].slice(0, 60) };
      }
      const installedSkills = agent.installedSkills.filter((candidate) => candidate !== id);
      // 卸载即失去该技能：常驻列表里的同 id 一并剔除，避免残留一个未安装的常驻项。
      if (!agent.pinnedSkillIds?.includes(id)) return { ...agent, installedSkills };
      return {
        ...agent,
        installedSkills,
        pinnedSkillIds: agent.pinnedSkillIds.filter((candidate) => candidate !== id),
      };
    }),
  };
}

/** Link or unlink a library skill by id. Matching leftover copies are removed, not kept as the install. */
export function setLibrarySkillRef(
  state: AgentSpaceState,
  agentId: string,
  skillId: string,
  linked: boolean,
): AgentSpaceState {
  const id = skillId.trim();
  if (!id) return state;
  const target = state.agents.find((agent) => agent.id === agentId);
  if (!target) return state;
  const librarySkill = state.skillLibrary.find((skill) => skill.id === id);
  const refs = new Set(target.skillRefs);
  if (linked) refs.add(id);
  else refs.delete(id);
  const customSkills = librarySkill
    ? target.customSkills.filter(
        (skill) =>
          skill.id !== id &&
          [skill.name, skill.purpose, skill.instructions, skill.outputFormat].join("\u0000") !==
            [
              librarySkill.name,
              librarySkill.purpose,
              librarySkill.instructions,
              librarySkill.outputFormat,
            ].join("\u0000"),
      )
    : target.customSkills.filter((skill) => skill.id !== id);
  // 取消引用即失去该技能：常驻列表里的同 id 一并剔除，避免残留一个未引用的常驻项。
  const pinnedSkillIds =
    !linked && target.pinnedSkillIds?.includes(id)
      ? target.pinnedSkillIds.filter((candidate) => candidate !== id)
      : target.pinnedSkillIds;
  const refsUnchanged =
    refs.size === target.skillRefs.length &&
    [...refs].every((item) => target.skillRefs.includes(item)) &&
    customSkills.length === target.customSkills.length;
  if (refsUnchanged && pinnedSkillIds === target.pinnedSkillIds) {
    return state;
  }
  return {
    ...state,
    agents: state.agents.map((agent) =>
      agent.id === agentId
        ? { ...agent, skillRefs: [...refs].slice(0, 60), customSkills, pinnedSkillIds }
        : agent,
    ),
  };
}

/**
 * 标记 / 取消某个技能为「用户常驻」。
 *
 * 命中后每轮对话强制注入技能正文（见服务端 pinned-skills）。上限为
 * `PINNED_LIMIT_AGENT`：已达上限时加入不生效、原样返回 state，调用方据此提示
 * 「常驻已满」。取消、重复加入同为幂等操作，无变化时返回原 state。
 * 平台锁定常驻项由服务端策略决定，不在此列表内，故不做存在性校验。
 */
export function setSkillPinned(
  state: AgentSpaceState,
  agentId: string,
  skillId: string,
  pinned: boolean,
): AgentSpaceState {
  const id = skillId.trim();
  if (!id) return state;
  const target = state.agents.find((agent) => agent.id === agentId);
  if (!target) return state;
  const current = target.pinnedSkillIds ?? [];
  if (pinned) {
    // 幂等：已在常驻列表中不重复追加。
    if (current.includes(id)) return state;
    // 超上限：返回原 state（调用方提示「常驻已满」）。
    if (current.length >= PINNED_LIMIT_AGENT) return state;
    return {
      ...state,
      agents: state.agents.map((agent) =>
        agent.id === agentId ? { ...agent, pinnedSkillIds: [...current, id] } : agent,
      ),
    };
  }
  if (!current.includes(id)) return state;
  const next = current.filter((candidate) => candidate !== id);
  return {
    ...state,
    agents: state.agents.map((agent) =>
      agent.id === agentId ? { ...agent, pinnedSkillIds: next } : agent,
    ),
  };
}

/**
 * 按给定顺序重排用户常驻技能。
 *
 * `orderedIds` 是拖动/上移下移后的目标顺序，只取其中确实在常驻列表里的 id（去重）；
 * 未被列出的常驻项按原相对顺序追加在后，保证拖动过程中不会丢项。顺序无变化时返回原 state。
 */
export function reorderPinnedSkills(
  state: AgentSpaceState,
  agentId: string,
  orderedIds: readonly string[],
): AgentSpaceState {
  const target = state.agents.find((agent) => agent.id === agentId);
  if (!target) return state;
  const current = target.pinnedSkillIds ?? [];
  if (current.length === 0) return state;
  const present = new Set(current);
  const seen = new Set<string>();
  const next: string[] = [];
  for (const raw of orderedIds) {
    const id = raw.trim();
    if (!id || !present.has(id) || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  // 未被列出的常驻项按原顺序补回，避免拖动来源数据不全时丢项。
  for (const id of current) {
    if (!seen.has(id)) next.push(id);
  }
  if (next.length === current.length && next.every((id, index) => id === current[index])) {
    return state;
  }
  return {
    ...state,
    agents: state.agents.map((agent) =>
      agent.id === agentId ? { ...agent, pinnedSkillIds: next } : agent,
    ),
  };
}

/**
 * 计算频道常驻技能变更后的 patch（配合 `PATCH /api/channels/:id` 使用）。
 *
 * 上限为 `PINNED_LIMIT_CHANNEL`：已达上限时加入不生效，返回与当前一致的数组，
 * 调用方据此提示「频道常驻已满」。取消、重复加入同为幂等，返回当前值。
 */
export function channelPinnedPatch(
  channel: Channel,
  skillId: string,
  pinned: boolean,
): Pick<ChannelInput, "pinnedSkillIds"> {
  const id = skillId.trim();
  const current = channel.pinnedSkillIds ?? [];
  if (!id) return { pinnedSkillIds: current };
  if (pinned) {
    if (current.includes(id) || current.length >= PINNED_LIMIT_CHANNEL) {
      return { pinnedSkillIds: current };
    }
    return { pinnedSkillIds: [...current, id] };
  }
  if (!current.includes(id)) return { pinnedSkillIds: current };
  return { pinnedSkillIds: current.filter((candidate) => candidate !== id) };
}

/**
 * token 数量的紧凑展示：1234 → 1.2k，不足一千按整数。
 *
 * 只用于界面文案（页头统计、每卡约数、详情开关副文案），不改动实际预算计算。
 */
export function formatSkillTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(tokens));
}

export type SkillEdit =
  | { kind: "catalog"; agentId: string; skillId: string; installed: boolean }
  | { kind: "ref"; agentId: string; skillId: string; linked: boolean }
  | { kind: "pin"; agentId: string; skillId: string; pinned: boolean }
  | { kind: "reorder"; agentId: string; orderedIds: string[] };

/** 合并键：常驻开关按「Agent + 技能」去重，重排按「Agent」去重（后一次整体覆盖前一次）。 */
function skillEditKey(edit: SkillEdit): string {
  return edit.kind === "reorder"
    ? `${edit.kind}\u0000${edit.agentId}`
    : `${edit.kind}\u0000${edit.agentId}\u0000${edit.skillId}`;
}

/** The latest edit for each agent and skill wins. */
export function collapseSkillEdits(edits: readonly SkillEdit[]): SkillEdit[] {
  const kept: SkillEdit[] = [];
  for (const edit of edits) {
    const key = skillEditKey(edit);
    const index = kept.findIndex((item) => skillEditKey(item) === key);
    if (index >= 0) kept.splice(index, 1);
    kept.push(edit);
  }
  return kept;
}

export function applySkillEdits(
  state: AgentSpaceState,
  edits: readonly SkillEdit[],
): AgentSpaceState {
  return edits.reduce((current, edit) => {
    if (edit.kind === "catalog") {
      return setCatalogSkillInstalled(current, edit.agentId, edit.skillId, edit.installed);
    }
    if (edit.kind === "pin") {
      return setSkillPinned(current, edit.agentId, edit.skillId, edit.pinned);
    }
    if (edit.kind === "reorder") {
      return reorderPinnedSkills(current, edit.agentId, edit.orderedIds);
    }
    return setLibrarySkillRef(current, edit.agentId, edit.skillId, edit.linked);
  }, state);
}

/**
 * 把某个 Agent 上的自建技能副本摘掉，**完全不碰账户级技能库**。
 *
 * 语义就是 Agent 详情技能卡片的「移除」：这个 Agent 不再具备该能力，
 * 但「应用与能力 → 我的技能」里的原件仍然在，随时可以再「添加到智能体」。
 * 目标 Agent 没有这份副本时原样返回，避免无意义的状态更新与重渲染。
 */
export function detachSkillFromAgent(
  state: AgentSpaceState,
  agentId: string,
  skillId: string,
): AgentSpaceState {
  const target = state.agents.find((agent) => agent.id === agentId);
  const hasCopy = target?.customSkills.some((skill) => skill.id === skillId) ?? false;
  const hasRef = target?.skillRefs.includes(skillId) ?? false;
  if (!target || (!hasCopy && !hasRef)) return state;
  return {
    ...state,
    agents: state.agents.map((agent) =>
      agent.id === agentId
        ? {
            ...agent,
            customSkills: agent.customSkills.filter((skill) => skill.id !== skillId),
            skillRefs: agent.skillRefs.filter((id) => id !== skillId),
          }
        : agent,
    ),
  };
}

export function onboardingSummary(preferences: AgentUserPreferences) {
  const focus = [...preferences.markets, ...preferences.areas].filter(Boolean).join("、");
  return {
    name: preferences.name || "朋友",
    risk: preferences.risk || "还不确定",
    focus: focus || "不限市场",
    goal: preferences.goal || "先学习，再做判断",
    horizon: preferences.horizon,
  };
}

/**
 * Converts only the answers explicitly supplied during onboarding into model
 * context. Empty optional answers stay empty instead of becoming inferred facts.
 */
export function onboardingPreferenceContext(preferences: AgentUserPreferences) {
  const facts = [
    `preferred name: ${preferences.name || "Friend"}`,
    `self-described investment style: ${preferences.risk || "not provided"}`,
    `markets and focus areas: ${
      [...preferences.markets, ...preferences.areas].filter(Boolean).join(", ") || "not restricted"
    }`,
    `stated goal: ${preferences.goal || "not provided"}`,
  ];
  if (preferences.horizon) facts.push(`stated time horizon: ${preferences.horizon}`);
  return facts.join("; ");
}
