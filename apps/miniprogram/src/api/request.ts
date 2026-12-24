import Taro from "@tarojs/taro";
import { API_URL } from "../config";
import { clearToken, readToken } from "./session";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  /** 登录相关接口不因 401 自动跳登录页，由调用方自行处理。 */
  skipAuthRedirect?: boolean;
}

const REQUEST_TIMEOUT_MS = 30_000;

/** 清掉本地令牌并回到登录页（普通请求与流式请求 401 共用）。 */
export function expireSession(): void {
  clearToken();
  void Taro.reLaunch({ url: "/pages/login/index" });
}

/**
 * 统一请求封装：自动带 Bearer 令牌、解析 `{ error }` 错误体，
 * 并在会话失效（401）时清掉本地令牌回到登录页。
 */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = readToken();
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  let response: Taro.request.SuccessCallbackResult<unknown>;
  try {
    response = await Taro.request<unknown, unknown>({
      url: `${API_URL}${path}`,
      method,
      timeout: REQUEST_TIMEOUT_MS,
      header: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      data: options.body,
    });
  } catch {
    throw new ApiError("网络连接失败，请检查网络后重试", 0);
  }

  const payload = response.data;
  if (response.statusCode >= 200 && response.statusCode < 300) {
    return payload as T;
  }

  const message =
    typeof payload === "object" &&
    payload !== null &&
    typeof (payload as { error?: unknown }).error === "string"
      ? (payload as { error: string }).error
      : `请求失败（${response.statusCode}）`;

  if (response.statusCode === 401 && !options.skipAuthRedirect) {
    expireSession();
  }
  throw new ApiError(message, response.statusCode);
}
