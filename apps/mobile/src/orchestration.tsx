import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { AppState, Platform } from "react-native";
import type { OrchestrationPlan } from "../../../packages/domain/src/orchestration";
import { useWorkspace } from "./workspace";

/**
 * 多 Agent 编排进度数据层（M2）。
 *
 * 后端在对话内由编排者 Agent 调用 submit_orchestration 后，把 DAG 计划落盘到
 * orchestration_plans。本 hook 轮询 GET /api/orchestrations，供前端呈现
 * 「拆解 → 各专家并行执行 → 汇总」的实时进度。
 */
interface OrchestrationContextValue {
  /** 按创建时间倒序的编排计划。 */
  plans: OrchestrationPlan[];
  loading: boolean;
  error: string;
  refresh: () => Promise<OrchestrationPlan[]>;
  /** 找到 parentTaskId 对应的最新编排计划。 */
  byParentTask: (parentTaskId: string) => OrchestrationPlan | undefined;
}

const OrchestrationContext = createContext<OrchestrationContextValue | null>(null);

const ACTIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 30_000;
const ERROR_POLL_MS = 10_000;

function nextPollDelay(plans: readonly OrchestrationPlan[], failed = false) {
  if (failed) return ERROR_POLL_MS;
  return plans.some((plan) => plan.status === "running") ? ACTIVE_POLL_MS : IDLE_POLL_MS;
}

export function OrchestrationProvider({ children }: { children: ReactNode }) {
  const { api } = useWorkspace();
  const [plans, setPlans] = useState<OrchestrationPlan[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const list = await api.request<OrchestrationPlan[]>("/api/orchestrations");
      setPlans(list);
      setError("");
      return list;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      setLoading(false);
    }
  }, [api]);

  // 编排进行中时高频轮询；空闲后自动退到低频，避免整个应用持续每 2 秒打一次接口。
  useEffect(() => {
    const visible = () =>
      AppState.currentState !== "background" &&
      AppState.currentState !== "inactive" &&
      (Platform.OS !== "web" || typeof document === "undefined" || !document.hidden);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let polling = false;
    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, delay);
    };
    const poll = () => {
      if (!visible() || polling) return;
      polling = true;
      void refresh()
        .then((next) => schedule(nextPollDelay(next)))
        .catch(() => {
          schedule(ERROR_POLL_MS);
        })
        .finally(() => {
          polling = false;
        });
    };
    setLoading(true);
    poll();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") poll();
    });
    if (Platform.OS === "web" && typeof document !== "undefined")
      document.addEventListener("visibilitychange", poll);
    return () => {
      if (timer) clearTimeout(timer);
      subscription.remove();
      if (Platform.OS === "web" && typeof document !== "undefined")
        document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh]);

  const byParentTask = useCallback(
    (parentTaskId: string) =>
      plans.find((plan) => plan.parentTaskId === parentTaskId && plan.status === "running"),
    [plans],
  );

  const value = useMemo(
    () => ({ plans, loading, error, refresh, byParentTask }),
    [plans, loading, error, refresh, byParentTask],
  );

  return <OrchestrationContext.Provider value={value}>{children}</OrchestrationContext.Provider>;
}

export function useOrchestrations() {
  const context = useContext(OrchestrationContext);
  if (!context) throw new Error("Orchestration provider is unavailable");
  return context;
}
