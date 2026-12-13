import { useCallback, useEffect, useRef, useState } from "react";
import type { EffectiveSkillsResponse } from "../../../packages/domain/src/skills";
import type { LingWuApi } from "./api";
import { useWorkspace } from "./workspace";

/**
 * 生效清单原始请求（`GET /api/skills/effective`）。
 *
 * hook 与频道技能页的「成员自带的常驻」折叠区共用：两边读的是同一份响应，
 * 差别只在要不要做缓存与容错。404 由调用方按「服务端不支持常驻」处理。
 */
export async function fetchEffectiveSkills(
  api: LingWuApi,
  target: { agentId?: string; channelId?: string },
): Promise<EffectiveSkillsResponse> {
  const params = new URLSearchParams();
  const agentId = target.agentId?.trim();
  const channelId = target.channelId?.trim();
  if (agentId) params.set("agentId", agentId);
  if (channelId) params.set("channelId", channelId);
  return api.request<EffectiveSkillsResponse>(`/api/skills/effective?${params.toString()}`);
}

/** 成员常驻清单的缓存时长：折叠区只读展示，30 秒内重复展开不必重打接口。 */
const MEMBER_EFFECTIVE_TTL_MS = 30_000;
const memberEffectiveCache = new Map<
  string,
  { at: number; data?: EffectiveSkillsResponse; supported: boolean }
>();

/**
 * 成员 Agent 的生效清单（带 30 秒缓存）：供频道技能页「成员自带的常驻」折叠区使用。
 *
 * 只按 `agentId` 查询（不含频道），因此同一 Agent 的结果可以安全共用一份缓存。
 * 404（灰度关闭或旧服务端）缓存为「不支持」，非 404 失败不缓存、也不向上抛错——
 * 折叠区是只读的补充信息，失败时静默留空即可。
 */
export async function fetchMemberEffectiveSkills(
  api: LingWuApi,
  agentId: string,
): Promise<{ data?: EffectiveSkillsResponse; supported: boolean }> {
  const key = agentId.trim();
  const cached = memberEffectiveCache.get(key);
  if (cached && Date.now() - cached.at < MEMBER_EFFECTIVE_TTL_MS) {
    return { data: cached.data, supported: cached.supported };
  }
  try {
    const data = await fetchEffectiveSkills(api, { agentId: key });
    memberEffectiveCache.set(key, { at: Date.now(), data, supported: true });
    return { data, supported: true };
  } catch (caught) {
    if ((caught as { status?: number }).status === 404) {
      memberEffectiveCache.set(key, { at: Date.now(), supported: false });
      return { supported: false };
    }
    return { supported: true };
  }
}

/**
 * 常驻技能生效清单（`GET /api/skills/effective`）的读取 hook。
 *
 * 只服务「界面展示」：把平台策略锁定的常驻项、用户常驻项、其余已安装技能一次性拉回，
 * 并带上预算占用（`budget`），供 Agent / 频道技能页渲染常驻开关与进度条。真正注入了
 * 什么由服务端构建器决定，二者共用同一套解析逻辑。
 *
 * 灰度兼容：常驻技能整组接口在灰度关闭或旧服务端上返回 404。首次 404 即把
 * `supported` 置为 false，界面据此隐藏常驻相关控件，而不是把它当成一次错误反复重试。
 */
export interface UseEffectiveSkillsResult {
  /** 生效清单；未加载成功（含不支持的旧服务端）时为 undefined。 */
  data?: EffectiveSkillsResponse;
  loading: boolean;
  /** 非 404 的失败信息；404 归入 `supported=false`，不算错误。 */
  error: string;
  /** 服务端是否支持常驻技能接口。首次请求 404 即置 false。 */
  supported: boolean;
  refresh: () => Promise<void>;
}

export function useEffectiveSkills(target: {
  agentId?: string;
  channelId?: string;
}): UseEffectiveSkillsResult {
  const { api } = useWorkspace();
  const agentId = target.agentId?.trim() || undefined;
  const channelId = target.channelId?.trim() || undefined;
  const [data, setData] = useState<EffectiveSkillsResponse>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [supported, setSupported] = useState(true);
  // 请求序号：切换 Agent / 频道时丢弃迟到的旧响应，避免串台。
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!agentId && !channelId) {
      // 无所指对象（例如还没选中 Agent）：清空展示，等待带 id 的下一次调用。
      setData(undefined);
      setLoading(false);
      setError("");
      return;
    }
    const request = ++requestRef.current;
    setLoading(true);
    setError("");
    try {
      const response = await fetchEffectiveSkills(api, { agentId, channelId });
      if (request !== requestRef.current) return;
      setData(response);
      setSupported(true);
    } catch (caught) {
      if (request !== requestRef.current) return;
      // 404 = 路由不存在（灰度关闭或旧服务端）：视为「不支持」，隐藏控件而非报错。
      if ((caught as { status?: number }).status === 404) {
        setSupported(false);
        setData(undefined);
        return;
      }
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [agentId, channelId, api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, error, supported, refresh };
}
