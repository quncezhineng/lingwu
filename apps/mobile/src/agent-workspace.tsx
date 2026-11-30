import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState, Platform } from "react-native";
import type {
  AgentTask,
  AgentWorkspace,
  CreateTaskInput,
} from "../../../packages/domain/src/agent";
import { useWorkspace } from "./workspace";

const ACTIVE_POLL_MS = 3_000;
const IDLE_POLL_MS = 30_000;
const ERROR_POLL_MS = 10_000;
const ACTIVE_TASK_STATUSES = new Set<AgentTask["status"]>([
  "queued",
  "scheduled",
  "running",
  "waiting_approval",
  "waiting_input",
]);

function nextPollDelay(snapshot?: AgentWorkspace, failed = false) {
  if (failed) return ERROR_POLL_MS;
  return snapshot?.tasks.some((task) => ACTIVE_TASK_STATUSES.has(task.status))
    ? ACTIVE_POLL_MS
    : IDLE_POLL_MS;
}

interface AgentContextValue {
  data?: AgentWorkspace;
  error: string;
  refresh: () => Promise<AgentWorkspace>;
  mutate: <T>(path: string, body: unknown) => Promise<T>;
  delegate: (input: CreateTaskInput, requestId?: string) => Promise<AgentTask>;
}
const AgentContext = createContext<AgentContextValue | null>(null);
export function AgentWorkspaceProvider({ children }: { children: ReactNode }) {
  const { api } = useWorkspace();
  const [data, setData] = useState<AgentWorkspace>();
  const [error, setError] = useState("");
  const requestVersion = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const next = await api.request<AgentWorkspace>("/api/agent");
      if (version === requestVersion.current) {
        setData(next);
        setError("");
      }
      return next;
    } catch (e) {
      if (version === requestVersion.current) setError(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }, [api]);
  useEffect(() => {
    const visible = () =>
      AppState.currentState !== "background" &&
      AppState.currentState !== "inactive" &&
      (Platform.OS !== "web" || typeof document === "undefined" || !document.hidden);
    let polling = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, delay);
    };
    const poll = () => {
      if (!visible() || polling) return;
      polling = true;
      void refresh()
        .then((snapshot) => schedule(nextPollDelay(snapshot)))
        .catch(() => {
          schedule(nextPollDelay(undefined, true));
        })
        .finally(() => {
          polling = false;
        });
    };
    poll();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") poll();
    });
    if (Platform.OS === "web" && typeof document !== "undefined")
      document.addEventListener("visibilitychange", poll);
    return () => {
      if (timer) clearTimeout(timer);
      subscription.remove();
      requestVersion.current++;
      if (Platform.OS === "web" && typeof document !== "undefined")
        document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh]);
  const mutate = useCallback(
    async <T,>(path: string, body: unknown): Promise<T> => {
      const result = await api.request<T>(`/api/agent${path}`, body);
      // The successful mutation stays successful even if the following read fails.
      await refresh().catch(() => {});
      return result;
    },
    [api, refresh],
  );
  const delegate = useCallback(
    (input: CreateTaskInput, requestId?: string) =>
      mutate<AgentTask>("/tasks", { ...input, requestId }),
    [mutate],
  );
  return (
    <AgentContext.Provider value={{ data, error, refresh, mutate, delegate }}>
      {children}
    </AgentContext.Provider>
  );
}
export function useAgentWorkspace() {
  const context = useContext(AgentContext);
  if (!context) throw new Error("Agent workspace is unavailable");
  return context;
}
