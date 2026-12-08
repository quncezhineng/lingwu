import { useCallback, useEffect, useState } from "react";
import type { LingWuApi } from "./api";

/**
 * 全局使用计数（跨所有用户累计），供市场卡片右上角展示：
 * - skills：技能被模型读取（use_skill）的次数；
 * - connectors：连接器被调用（use_connection）的次数；
 * - agents：智能体被导入（复制）的次数。
 */
export type UsageCounters = {
  skills: Record<string, number>;
  connectors: Record<string, number>;
  agents: Record<string, number>;
};

const EMPTY: UsageCounters = { skills: {}, connectors: {}, agents: {} };

/**
 * 拉取并维护全局使用计数。
 *
 * 拉取失败时保持空表：卡片退化为不显示次数（或显示 0），不影响页面其它内容。
 * `recordAgentImport` 在导入智能体时调用：先本地乐观 +1，再上报服务端。
 */
export function useUsageCounters(api: LingWuApi) {
  const [counters, setCounters] = useState<UsageCounters>(EMPTY);

  const reload = useCallback(() => {
    let cancelled = false;
    void api
      .request<UsageCounters>("/api/usage-counters")
      .then((data) => {
        if (!cancelled) setCounters(data ?? EMPTY);
      })
      .catch(() => {
        // 网络异常时不打断市场页，保留当前（可能为空的）计数。
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => reload(), [reload]);

  /** 记录一次智能体导入：本地乐观累计 + 上报服务端（失败静默，不打断导入）。 */
  const recordAgentImport = useCallback(
    (key: string) => {
      setCounters((prev) => ({
        ...prev,
        agents: { ...prev.agents, [key]: (prev.agents[key] ?? 0) + 1 },
      }));
      void api.request("/api/usage/agent-import", { key }).catch(() => {
        // 统计失败不影响导入主流程。
      });
    },
    [api],
  );

  return { counters, recordAgentImport };
}
