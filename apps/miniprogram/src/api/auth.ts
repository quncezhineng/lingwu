import Taro from "@tarojs/taro";
import { ApiError, request } from "./request";
import { saveToken } from "./session";

export interface AuthConfig {
  mode: "sample" | "live";
  authMode: "supabase" | "access-key";
  wechatLogin: boolean;
}

export interface AccountSession {
  token: string;
  mode: "sample" | "live";
  expiresAt: number;
  user: { id: string; email: string | null };
}

export interface AccountProfile {
  id: string;
  email: string | null;
  displayName: string | null;
  authMode: "supabase" | "access-key";
  mode: "sample" | "live";
  expiresAt: number;
}

export function authConfig(): Promise<AuthConfig> {
  return request<AuthConfig>("/api/auth/config", { skipAuthRedirect: true });
}

/** 微信一键登录：wx.login 拿一次性 code，由服务端换 openid 并签发灵悟会话。 */
export async function wechatLogin(): Promise<AccountSession> {
  const { code } = await Taro.login();
  if (!code) throw new ApiError("未获取到微信登录凭证，请重试", 0);
  const session = await request<AccountSession>("/api/auth/wechat/login", {
    method: "POST",
    body: { code },
    skipAuthRedirect: true,
  });
  saveToken(session.token);
  return session;
}

export function me(options: { skipAuthRedirect?: boolean } = {}): Promise<AccountProfile> {
  return request<AccountProfile>("/api/auth/me", {
    skipAuthRedirect: options.skipAuthRedirect,
  });
}

export function signOut(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>("/api/auth/signout", {
    method: "POST",
    body: {},
    skipAuthRedirect: true,
  });
}

/** 把登录链路的错误翻译成适合展示的中文提示。 */
export function loginErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return "尝试过于频繁，请一分钟后再试";
    if (error.status === 503) return "微信登录服务暂时不可用，请稍后重试";
    if (error.status === 401) return "微信登录凭证已失效，请重试";
  }
  if (error instanceof Error && error.message) return error.message;
  return "登录失败，请稍后重试";
}
