import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AGENT_SPACE_STORAGE_KEY,
  type AgentAvatarId,
  type AgentDefinition,
  type AgentSkill,
  type AgentSpaceRemoteLoad,
  type AgentSpaceState,
  type AgentTemplateId,
  type AgentUserPreferences,
  agentBotConfig,
  agentSpaceCanPersist,
  agentSpaceRemoteSettled,
  agentSpaceStorageKey,
  applySkillEdits,
  collapseSkillEdits,
  copySkillsIntoLibrary,
  createAgentFromTemplate,
  createCustomSkill,
  DEFAULT_PREFERENCES,
  draftAgentSpace,
  normalizeAgentSpace,
  remapImportedPinnedSkills,
  rememberDeletedAgentId,
  resolveRemoteAgentSpace,
  type SelectionLike,
  type SkillDraft,
  type SkillEdit,
  SYSTEM_AGENT_ID,
} from "./agent-space-model";
import { useTranslation } from "./i18n";
import { readStorage, writeStorage } from "./i18n/storage";
import { type LingwuBotConfig, normalizeLingwuBot } from "./lingwu-bot-model";
import { useLingWuThread } from "./threads";
import { useWorkspace } from "./workspace";

type CreateAgentInput = {
  template: Exclude<AgentTemplateId, "general">;
  name: string;
  role: string;
  persona: string;
  avatar: AgentAvatarId;
  /** 灵悟形象（形状/颜色/星芒/眼睛）；未提供时沿用模板预置形象。 */
  bot?: LingwuBotConfig;
  /** 创建时直接预置到该智能体的技能目录 id（如从市场导入内置智能体）。 */
  installedSkills?: string[];
  /** 创建时直接预置的自建技能快照（如从市场导入时复制发布方技能内容）。 */
  customSkills?: AgentSkill[];
  /** 预置的系统指令（如从市场导入内置智能体的完整 system_message）。 */
  instructions?: string;
  /** 内部能力键，与模板预置合并（如从市场导入时复制发布方的技能）。 */
  skills?: string[];
  /** 预置分配给该智能体的连接器引用 id（如从市场导入时复制发布方的连接器）。 */
  installedConnectors?: string[];
  /**
   * 预置的常驻技能 id（从市场导入时同步发布方的常驻分区）。
   * 自建技能 id 会随导入改号，由 `createAgent` 用改号映射改写后再落到新 Agent 上。
   */
  pinnedSkillIds?: string[];
  /** 从市场导入的来源标记（`builtin:<id>` / `market:<owner>:<agentId>`）。 */
  marketSource?: string;
};

type AgentSpaceContextValue = {
  state: AgentSpaceState;
  current: AgentDefinition;
  agents: AgentDefinition[];
  selection: SelectionLike;
  preferences: AgentUserPreferences;
  loading: boolean;
  needsOnboarding: boolean;
  /** Re-read the authoritative server space after a conversation tool creates an Agent. */
  refresh: () => Promise<void>;
  /** 备份里包含的 Agent 数量：> 当前 Agent 数时说明可能有智能体被覆盖丢失，可提示还原。 */
  backupAgents: number;
  /** 从服务端备份还原整个空间（整份写回并同步市场），还原后直接采用服务端返回的状态。 */
  restoreBackup: () => Promise<void>;
  selectAgent: (id: string) => void;
  createAgent: (input: CreateAgentInput) => AgentDefinition;
  updateAgent: (id: string, patch: Partial<AgentDefinition>) => void;
  deleteAgent: (id: string) => void;
  /** 置顶 / 取消置顶：只影响列表展示顺序，不改动 agents 的存储顺序。 */
  setAgentPinned: (id: string, pinned: boolean) => void;
  /** 公开 / 取消公开：把用户自建的智能体发布到智能体市场，或撤回。 */
  setAgentPublic: (id: string, isPublic: boolean) => void;
  markThreadUsed: (id: string) => void;
  setPreferences: (patch: Partial<AgentUserPreferences>) => void;
  resetPreferences: () => void;
  advanceOnboarding: (step: number) => void;
  completeOnboarding: () => void;
  finishOnboarding: (preferences: Partial<AgentUserPreferences>) => void;
  replayOnboarding: () => void;
  saveSkill: (agentId: string, input: SkillDraft, skillId?: string) => void;
  /** 账户级技能库：创建技能只写入这里，不会自动挂到任何 Agent。 */
  skillLibrary: AgentSkill[];
  /** 新建 / 编辑技能库里的技能（skillId 为空表示新建）。 */
  saveLibrarySkill: (input: SkillDraft, skillId?: string) => void;
  /** 删除技能库里的技能；Agent 上的副本由调用方用 deleteSkillEverywhere 清理。 */
  deleteLibrarySkill: (skillId: string) => void;
  toggleSkill: (agentId: string, skillId: string) => void;
  /** 删除某个 Agent 上的自建技能副本；账户级技能库里的原件不受影响。 */
  deleteSkill: (agentId: string, skillId: string) => void;
  /** 从技能目录安装 / 卸载某个技能到指定 Agent；已安装时不重复写入。 */
  setSkillInstalled: (agentId: string, skillId: string, installed: boolean) => void;
  /** 把账户级技能库里的一份技能挂到 Agent 上，或摘掉。挂的是 id，不是副本。 */
  setSkillRef: (agentId: string, skillId: string, linked: boolean) => void;
  /** 标记 / 取消某个技能为「用户常驻」；已达常驻上限时不变更，界面据此提示「常驻已满」。 */
  setSkillPinned: (agentId: string, skillId: string, pinned: boolean) => void;
  /** 按给定顺序重排用户常驻技能（手机端上移 / 下移）；顺序不变时不写入。 */
  reorderPinnedSkills: (agentId: string, orderedIds: string[]) => void;
};

const AgentSpaceContext = createContext<AgentSpaceContextValue | null>(null);

function loadState(storageKey: string, mainThreadId: string) {
  const raw = readStorage(storageKey);
  // The cache can draft an agent before the server answers. Installed skills are
  // not part of that draft: the sidebar reads them only from the server record.
  const normalize = (value: unknown) => draftAgentSpace(normalizeAgentSpace(value, mainThreadId));
  if (!raw) return normalize(undefined);
  try {
    return normalize(JSON.parse(raw));
  } catch {
    return normalize(undefined);
  }
}

export function AgentSpaceProvider({
  children,
  accountScope,
}: {
  children: ReactNode;
  /** Stable authenticated-session identity; unlike profile data it cannot lag behind login. */
  accountScope?: string;
}) {
  const { api, notify, workspace } = useWorkspace();
  const { t } = useTranslation();
  const { mainId } = useLingWuThread();
  const storageKey =
    agentSpaceStorageKey(accountScope ?? workspace.profile.email) ??
    `${AGENT_SPACE_STORAGE_KEY}.anonymous`;
  const [state, setState] = useState<AgentSpaceState>(() => loadState(storageKey, mainId));
  const [stateStorageKey, setStateStorageKey] = useState(storageKey);
  const [remoteLoad, setRemoteLoad] = useState<AgentSpaceRemoteLoad>();
  const [backupAgents, setBackupAgents] = useState(0);
  const remoteRequest = useRef(0);
  const previousStorageKey = useRef(storageKey);
  const stateRef = useRef(state);
  const pendingSkills = useRef<SkillEdit[]>([]);
  const putChain = useRef(Promise.resolve());
  const commitGeneration = useRef(0);
  const persistEpoch = useRef(0);
  stateRef.current = state;

  // The server is the source of truth for the default thread id. Existing local
  // Agent data is normalized rather than discarded when that id becomes available.
  useEffect(() => {
    setState((value) => normalizeAgentSpace(value, mainId));
  }, [mainId]);

  useEffect(() => {
    if (previousStorageKey.current === storageKey) return;
    previousStorageKey.current = storageKey;
    setStateStorageKey(storageKey);
    setState(loadState(storageKey, mainId));
  }, [mainId, storageKey]);

  useEffect(() => {
    // A key change starts a new render before the effect above installs the new
    // cache. Never write the previous account's in-memory state to the new key.
    if (stateStorageKey !== storageKey) return;
    writeStorage(storageKey, JSON.stringify(state));
  }, [state, stateStorageKey, storageKey]);

  // One writer at a time, always in the order the edits were made, so an older
  // snapshot cannot land after a newer install or uninstall.
  const enqueuePut = useCallback(
    (next: AgentSpaceState) => {
      const epoch = persistEpoch.current;
      const run = putChain.current.then(async () => {
        if (epoch !== persistEpoch.current) return undefined;
        try {
          await api.request("/api/agent-space", next, "PUT");
        } catch (error) {
          // Drop snapshots already queued behind this failure. They still carry
          // the install that the server rejected, and a later read puts the
          // server record back on screen.
          persistEpoch.current += 1;
          throw error;
        }
      });
      putChain.current = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    [api],
  );

  const restoreServerSkills = useCallback(
    async (generation: number) => {
      try {
        const remote = await api.request<AgentSpaceState | null>("/api/agent-space");
        if (generation !== commitGeneration.current) return;
        const resolved = resolveRemoteAgentSpace(remote, mainId);
        stateRef.current = resolved;
        setState(resolved);
      } catch {
        // The next successful read replaces this draft. It is not an install fact.
      }
    },
    [api, mainId],
  );

  // Prefer the account's server copy so changing from mobile to web keeps the
  // same Agents. Writes stay disabled until this exact request succeeds, so a
  // slow or failed new-account load cannot upload stale cached Agents.
  useEffect(() => {
    const request = ++remoteRequest.current;
    setRemoteLoad(undefined);
    void api
      .request<AgentSpaceState | null>("/api/agent-space")
      .then((remote) => {
        if (request !== remoteRequest.current) return;
        // A successful null is authoritative for a first-time account. Do not
        // import a stale local cache from another account into a new workspace.
        const base = resolveRemoteAgentSpace(remote, mainId);
        const edits = pendingSkills.current;
        pendingSkills.current = [];
        const next = edits.length ? applySkillEdits(base, edits) : base;
        stateRef.current = next;
        setState(next);
        setRemoteLoad({ storageKey, request, writable: true });
        if (!edits.length) return;
        const generation = ++commitGeneration.current;
        void enqueuePut(next).catch((error: unknown) => {
          console.error(
            "agent-space save failed",
            error instanceof Error ? error.message : "save failed",
          );
          if (generation !== commitGeneration.current) return;
          notify(t("agent.skillSaveFailed"));
          stateRef.current = base;
          setState(base);
        });
      })
      .catch(() => {
        if (request !== remoteRequest.current) return;
        // Keep the local workspace usable offline, but never PUT over a server
        // state that has not been read successfully. Cached installs stay hidden.
        setRemoteLoad({ storageKey, request, writable: false });
      });
  }, [api, enqueuePut, mainId, notify, storageKey, t]);

  useEffect(() => {
    if (!agentSpaceCanPersist(remoteLoad, storageKey, remoteRequest.current)) return;
    const epoch = persistEpoch.current;
    const timer = setTimeout(() => {
      if (epoch !== persistEpoch.current) return;
      const snapshot = stateRef.current;
      void enqueuePut(snapshot).catch((error: unknown) => {
        console.error(
          "agent-space save failed",
          error instanceof Error ? error.message : "save failed",
        );
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [enqueuePut, remoteLoad, state, storageKey]);

  // 读一次备份状态：前端只在「备份比当前更完整」时提示还原，平时不打扰用户。
  useEffect(() => {
    let active = true;
    void api
      .request<{ available?: boolean; agentCount?: number }>("/api/agent-space/backup")
      .then((info) => {
        if (active) setBackupAgents(info?.available ? (info.agentCount ?? 0) : 0);
      })
      .catch(() => {
        if (active) setBackupAgents(0);
      });
    return () => {
      active = false;
    };
  }, [api, storageKey]);

  const refresh = useCallback(async () => {
    // Invalidate an older initial read and cancel snapshots that have not started
    // writing. Waiting for the current write chain prevents its response from
    // arriving after the authoritative re-read below.
    const request = ++remoteRequest.current;
    commitGeneration.current += 1;
    persistEpoch.current += 1;
    await putChain.current;
    const remote = await api.request<AgentSpaceState | null>("/api/agent-space");
    if (request !== remoteRequest.current) return;
    const resolved = resolveRemoteAgentSpace(remote, mainId);
    stateRef.current = resolved;
    setState(resolved);
    setRemoteLoad({ storageKey, request, writable: true });
  }, [api, mainId, storageKey]);

  const restoreBackup = useCallback(async () => {
    // 还原会把备份整份写回主记录；服务端返回还原后的状态，直接用同一套归一化逻辑采纳。
    const restored = await api.request<AgentSpaceState>(
      "/api/agent-space/backup/restore",
      undefined,
      "POST",
    );
    const resolved = resolveRemoteAgentSpace(restored, mainId);
    stateRef.current = resolved;
    setState(resolved);
  }, [api, mainId]);

  const current = useMemo(
    () =>
      state.agents.find(
        (agent) => agent.id === (state.onboardingDone ? state.currentAgentId : SYSTEM_AGENT_ID),
      ) ?? state.agents[0],
    [state.agents, state.currentAgentId, state.onboardingDone],
  );

  const selectAgent = useCallback((id: string) => {
    setState((value) =>
      value.agents.some((agent) => agent.id === id) ? { ...value, currentAgentId: id } : value,
    );
  }, []);

  const createAgent = useCallback((input: CreateAgentInput) => {
    const agent = createAgentFromTemplate(input.template, input);
    const preset = input.installedSkills?.length
      ? { ...agent, installedSkills: [...new Set(input.installedSkills)].slice(0, 60) }
      : agent;
    if (input.instructions?.trim()) preset.instructions = input.instructions.trim().slice(0, 4000);
    setState((value) => {
      // 从市场导入的自建技能：复制成导入用户账户级技能库里的独立记录（新 id / 新时间戳），
      // 新 Agent 用 skillRefs 引用这些记录而不是持有孤儿副本——这样导入用户能在
      // 「我的技能」里看到、独立编辑和管理它们，改原件时导入的智能体同步生效。
      const imported = copySkillsIntoLibrary(input.customSkills ?? [], value.skillLibrary);
      const base: AgentDefinition =
        imported.refs.length > 0
          ? { ...preset, skillRefs: imported.refs.slice(0, 60), customSkills: [] }
          : preset;
      // 常驻分区随导入一起同步：自建技能的常驻 id 改写成技能库里的新 id（改号映射），
      // 目录技能 / 平台锁定 id 原样保留；只留本 Agent 实际生效（已安装 / 已引用）的项。
      const pinnedSkillIds = remapImportedPinnedSkills(input.pinnedSkillIds, imported.idMap, [
        ...(base.installedSkills ?? []),
        ...(base.skillRefs ?? []),
      ]);
      const nextAgent: AgentDefinition = pinnedSkillIds ? { ...base, pinnedSkillIds } : base;
      const next: AgentSpaceState = {
        ...value,
        currentAgentId: nextAgent.id,
        agents: [...value.agents, nextAgent],
      };
      // 只在确实有技能写入技能库时替换引用：没有自建技能导入时保持原状，避免无谓的引用变化。
      return imported.refs.length > 0 ? { ...next, skillLibrary: imported.skillLibrary } : next;
    });
    return preset;
  }, []);

  const updateAgent = useCallback((id: string, patch: Partial<AgentDefinition>) => {
    setState((value) => ({
      ...value,
      agents: value.agents.map((agent) => {
        if (agent.id !== id) return agent;
        const next: AgentDefinition = {
          ...agent,
          ...patch,
          id: agent.id,
          threadId: agent.threadId,
          system: agent.system,
          name: (patch.name ?? agent.name).trim().slice(0, 20) || agent.name,
          // role ≤ 50，与服务端 agentSchema 对齐（内置智能体导入时 role 会是市场简介）。
          role: (patch.role ?? agent.role).trim().slice(0, 50) || agent.role,
          persona: (patch.persona ?? agent.persona).trim().slice(0, 1000) || agent.persona,
        };
        // 没有专属模型时不写字段：留空代表跟随工作区默认模型，服务端 schema 也不接受空字符串。
        if (!next.model?.trim()) delete next.model;
        // 灵悟形象：按当前形象兜底归一化，脏值不会落盘；读取端另有 `agentBotConfig` 兜底。
        if (patch.bot) next.bot = normalizeLingwuBot(patch.bot, agentBotConfig(agent));
        return next;
      }),
    }));
  }, []);

  const deleteAgent = useCallback((id: string) => {
    if (id === SYSTEM_AGENT_ID) return;
    setState((value) => {
      const agents = value.agents.filter((agent) => agent.id !== id);
      return {
        ...value,
        agents,
        // 记一条删除墓碑：服务端读时自愈据此不再把它补回来，它留下的记忆与
        // 分析产物改归「未归属」分组（数据仍留在全局，不会丢）。
        deletedAgentIds: rememberDeletedAgentId(value.deletedAgentIds, id),
        currentAgentId:
          value.currentAgentId === id ? (agents[0]?.id ?? SYSTEM_AGENT_ID) : value.currentAgentId,
      };
    });
  }, []);

  const setAgentPinned = useCallback((id: string, pinned: boolean) => {
    setState((value) => {
      const target = value.agents.find((agent) => agent.id === id);
      if (!target || target.system === true) return value;
      if (!!target.pinned === pinned) return value;
      return {
        ...value,
        agents: value.agents.map((agent) => {
          if (agent.id !== id) return agent;
          // 取消置顶时删掉字段，与归一化后的持久化形态保持一致。
          const next = { ...agent };
          if (pinned) next.pinned = true;
          else delete next.pinned;
          return next;
        }),
      };
    });
  }, []);

  const setAgentPublic = useCallback((id: string, isPublic: boolean) => {
    setState((value) => {
      const target = value.agents.find((agent) => agent.id === id);
      if (!target || target.system === true) return value;
      if (!!target.public === isPublic) return value;
      return {
        ...value,
        agents: value.agents.map((agent) => {
          if (agent.id !== id) return agent;
          // 取消公开时删掉字段，与归一化后的持久化形态保持一致。
          const next = { ...agent };
          if (isPublic) next.public = true;
          else delete next.public;
          return next;
        }),
      };
    });
  }, []);

  const markThreadUsed = useCallback((id: string) => {
    setState((value) => ({
      ...value,
      agents: value.agents.map((agent) =>
        agent.id === id && !agent.threadExists ? { ...agent, threadExists: true } : agent,
      ),
    }));
  }, []);

  const setPreferences = useCallback((patch: Partial<AgentUserPreferences>) => {
    setState((value) => ({
      ...value,
      preferences: { ...value.preferences, ...patch },
    }));
  }, []);

  const resetPreferences = useCallback(() => {
    setState((value) => ({ ...value, preferences: { ...DEFAULT_PREFERENCES } }));
  }, []);

  const advanceOnboarding = useCallback((step: number) => {
    setState((value) => ({
      ...value,
      onboardingStep: Math.max(0, Math.min(4, Math.trunc(step))),
    }));
  }, []);

  const completeOnboarding = useCallback(() => {
    setState((value) => ({ ...value, onboardingDone: true, onboardingStep: 4 }));
  }, []);

  const finishOnboarding = useCallback((preferences: Partial<AgentUserPreferences>) => {
    setState((value) => ({
      ...value,
      preferences: { ...value.preferences, ...preferences },
      onboardingDone: true,
      onboardingStep: 4,
    }));
  }, []);

  const replayOnboarding = useCallback(() => {
    setState((value) => ({ ...value, onboardingDone: false, onboardingStep: 0 }));
  }, []);

  const saveSkill = useCallback<AgentSpaceContextValue["saveSkill"]>((agentId, input, skillId) => {
    setState((value) => {
      const target = value.agents.find((agent) => agent.id === agentId);
      const existing = target?.customSkills.find((skill) => skill.id === skillId);
      const skill = createCustomSkill(input, existing);
      return {
        ...value,
        agents: value.agents.map((agent) => {
          if (agent.id !== agentId) return agent;
          return {
            ...agent,
            customSkills: existing
              ? agent.customSkills.map((candidate) =>
                  candidate.id === existing.id ? skill : candidate,
                )
              : [...agent.customSkills, skill],
          };
        }),
      };
    });
  }, []);

  const saveLibrarySkill = useCallback<AgentSpaceContextValue["saveLibrarySkill"]>(
    (input, skillId) => {
      setState((value) => {
        const existing = value.skillLibrary.find((skill) => skill.id === skillId);
        const skill = createCustomSkill(input, existing);
        return {
          ...value,
          skillLibrary: existing
            ? value.skillLibrary.map((candidate) =>
                candidate.id === existing.id ? skill : candidate,
              )
            : [...value.skillLibrary, skill],
        };
      });
    },
    [],
  );

  const deleteLibrarySkill = useCallback<AgentSpaceContextValue["deleteLibrarySkill"]>(
    (skillId) => {
      setState((value) => ({
        ...value,
        skillLibrary: value.skillLibrary.filter((skill) => skill.id !== skillId),
      }));
    },
    [],
  );

  const toggleSkill = useCallback((agentId: string, skillId: string) => {
    setState((value) => ({
      ...value,
      agents: value.agents.map((agent) =>
        agent.id === agentId
          ? {
              ...agent,
              customSkills: agent.customSkills.map((skill) =>
                skill.id === skillId
                  ? {
                      ...skill,
                      enabled: !skill.enabled,
                      version: skill.version + 1,
                      updatedAt: new Date().toISOString(),
                    }
                  : skill,
              ),
            }
          : agent,
      ),
    }));
  }, []);

  // The visible install is a draft until this PUT lands. A failure puts the
  // server record back, which is what refresh and use_skill also read.
  const commitSpace = useCallback(
    (next: AgentSpaceState) => {
      if (next === stateRef.current) return;
      const generation = ++commitGeneration.current;
      stateRef.current = next;
      setState(next);
      void enqueuePut(next).catch((error: unknown) => {
        console.error(
          "agent-space save failed",
          error instanceof Error ? error.message : "save failed",
        );
        if (generation !== commitGeneration.current) return;
        notify(t("agent.skillSaveFailed"));
        void restoreServerSkills(generation);
      });
    },
    [enqueuePut, notify, restoreServerSkills, t],
  );

  const saveSkillEdit = useCallback(
    (edit: SkillEdit) => {
      if (!agentSpaceCanPersist(remoteLoad, storageKey, remoteRequest.current)) {
        pendingSkills.current = collapseSkillEdits([...pendingSkills.current, edit]);
        const drafted = applySkillEdits(stateRef.current, [edit]);
        stateRef.current = drafted;
        setState(drafted);
        return;
      }
      commitSpace(applySkillEdits(stateRef.current, [edit]));
    },
    [commitSpace, remoteLoad, storageKey],
  );

  // 只摘掉该 Agent 的引用和旧副本：账户级技能库（「我的技能」）的原件一字不动。
  const deleteSkill = useCallback<AgentSpaceContextValue["deleteSkill"]>(
    (agentId, skillId) => {
      const id = skillId.trim();
      if (!id) return;
      saveSkillEdit({ kind: "ref", agentId, skillId: id, linked: false });
    },
    [saveSkillEdit],
  );

  const setSkillRef = useCallback<AgentSpaceContextValue["setSkillRef"]>(
    (agentId, skillId, linked) => {
      const id = skillId.trim();
      if (!id) return;
      saveSkillEdit({ kind: "ref", agentId, skillId: id, linked });
    },
    [saveSkillEdit],
  );

  const setSkillInstalled = useCallback<AgentSpaceContextValue["setSkillInstalled"]>(
    (agentId, skillId, installed) => {
      const id = skillId.trim();
      if (!id) return;
      saveSkillEdit({ kind: "catalog", agentId, skillId: id, installed });
    },
    [saveSkillEdit],
  );

  const setSkillPinned = useCallback<AgentSpaceContextValue["setSkillPinned"]>(
    (agentId, skillId, pinned) => {
      const id = skillId.trim();
      if (!id) return;
      saveSkillEdit({ kind: "pin", agentId, skillId: id, pinned });
    },
    [saveSkillEdit],
  );

  const reorderPinnedSkills = useCallback<AgentSpaceContextValue["reorderPinnedSkills"]>(
    (agentId, orderedIds) => {
      saveSkillEdit({ kind: "reorder", agentId, orderedIds: [...orderedIds] });
    },
    [saveSkillEdit],
  );

  const selection = useMemo<SelectionLike>(
    () => ({
      id: current.threadId || mainId,
      existing: current.system || current.threadExists,
    }),
    [current, mainId],
  );

  const value = useMemo<AgentSpaceContextValue>(
    () => ({
      state,
      current,
      agents: state.agents,
      selection,
      preferences: state.preferences,
      loading: !agentSpaceRemoteSettled(remoteLoad, storageKey, remoteRequest.current),
      refresh,
      needsOnboarding: !state.onboardingDone,
      backupAgents,
      restoreBackup,
      selectAgent,
      createAgent,
      updateAgent,
      deleteAgent,
      setAgentPinned,
      setAgentPublic,
      markThreadUsed,
      setPreferences,
      resetPreferences,
      advanceOnboarding,
      completeOnboarding,
      finishOnboarding,
      replayOnboarding,
      saveSkill,
      skillLibrary: state.skillLibrary,
      saveLibrarySkill,
      deleteLibrarySkill,
      toggleSkill,
      deleteSkill,
      setSkillInstalled,
      setSkillRef,
      setSkillPinned,
      reorderPinnedSkills,
    }),
    [
      state,
      current,
      selection,
      remoteLoad,
      refresh,
      backupAgents,
      restoreBackup,
      selectAgent,
      createAgent,
      updateAgent,
      deleteAgent,
      setAgentPinned,
      setAgentPublic,
      markThreadUsed,
      setPreferences,
      resetPreferences,
      advanceOnboarding,
      completeOnboarding,
      finishOnboarding,
      replayOnboarding,
      saveSkill,
      saveLibrarySkill,
      deleteLibrarySkill,
      toggleSkill,
      deleteSkill,
      setSkillInstalled,
      setSkillRef,
      setSkillPinned,
      reorderPinnedSkills,
    ],
  );

  return <AgentSpaceContext.Provider value={value}>{children}</AgentSpaceContext.Provider>;
}

export function useAgentSpace() {
  const context = useContext(AgentSpaceContext);
  if (!context) throw new Error("Agent space is unavailable");
  return context;
}
