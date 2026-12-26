import { Platform } from "react-native";
import { readApiPayload } from "./api-response";

// 默认指向本机后端。这里用 127.0.0.1 而不是 localhost，是因为部分环境的 DNS 或系统代理
// 会把 localhost 解析成 ::1（IPv6）或代理虚拟地址，而后端默认只监听 IPv4 的 127.0.0.1，
// 导致浏览器请求时报 "Failed to fetch"。显式用 IPv4 loopback 可稳定连上本机后端。
// 桌面壳（Electron）的端口在启动时动态分配，由 preload 通过 contextBridge 注入。
const desktopBridge = (globalThis as { __LINGWU_DESKTOP__?: { apiUrl?: string } })
  .__LINGWU_DESKTOP__;
export const API_URL = (
  process.env.EXPO_PUBLIC_API_URL ||
  desktopBridge?.apiUrl ||
  (Platform.OS === "android" ? "http://10.0.2.2:8787" : "http://127.0.0.1:8787")
).replace(/\/$/, "");

/**
 * 单次请求的兜底超时（毫秒）。
 *
 * 服务端对云端读已有 10 秒硬超时，正常最坏情况十几秒内必定返回；这里给足余量，
 * 只为防止网络异常时请求永久挂起——那是「一直加载、永远转圈」的直接来源。
 */
const REQUEST_TIMEOUT_MS = 30_000;

/** 上传这类大体积请求给更长余量，避免慢网下被误杀。 */
const UPLOAD_TIMEOUT_MS = 120_000;

export class LingWuApi {
  constructor(readonly token: string) {}
  async request<T>(path: string, body?: unknown, method?: string): Promise<T> {
    // 包一层超时：无论卡在连接、响应头还是读取响应体，到点就中断，让上层走错误分支，
    // 而不是让界面无限停在 loading。
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
    );
    try {
      const response = await fetch(`${API_URL}${path}`, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body === undefined || body instanceof FormData
            ? {}
            : { "Content-Type": "application/json" }),
        },
        body:
          body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
        signal: controller.signal,
      });
      const payload = await readApiPayload<T>(response);
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }
  async text(path: string): Promise<string> {
    const response = await fetch(`${API_URL}${path}`, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    const body = await response.text();
    if (response.ok) return body;
    let message = `Could not open this file (${response.status}).`;
    try {
      const payload = JSON.parse(body) as { error?: unknown };
      if (typeof payload.error === "string") message = payload.error;
    } catch {
      // A proxy or plain-text failure: keep the status-bearing fallback.
    }
    const failure = new Error(message) as Error & { status?: number };
    failure.status = response.status;
    throw failure;
  }
  url(path: string) {
    return path.startsWith("http") ? path : `${API_URL}${path}`;
  }
}

export async function createSession(
  accessKey?: string,
): Promise<{ token: string; mode: "sample" | "live" }> {
  const response = await fetch(`${API_URL}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accessKey }),
  });
  const payload = await readApiPayload<{ token: string; mode: "sample" | "live" }>(
    response,
    "Could not open your workspace.",
  );
  return payload;
}

/**
 * 登录方式：
 * - "supabase"：每个用户用邮箱注册/登录，各自拥有独立工作区；
 * - "access-key"：整个部署共用一个访问密钥（单用户部署）。
 */
export type AuthMode = "supabase" | "access-key";

/** 登录成功后返回的会话：token 标识当前用户的工作区。 */
export interface AccountSession {
  token: string;
  mode: "sample" | "live";
  /** 微信 / Apple 登录时可能没有邮箱，因此允许为 null。 */
  user: { id: string; email: string | null };
}

/** 本部署开放的登录入口；前端据此渲染对应按钮。 */
export interface AuthProviderConfig {
  mode: "sample" | "live";
  authMode: AuthMode;
  /** 微信小程序一键登录（wx.login）。 */
  wechatLogin: boolean;
  /** 微信网站应用扫码 / 公众号 H5 授权登录。 */
  wechatWebLogin: boolean;
  /** 手机号 + 短信验证码登录。 */
  smsLogin: boolean;
  /** Sign in with Apple。 */
  appleLogin: boolean;
}

/** 询问服务端本部署使用哪种登录方式，用于决定展示哪个登录界面。 */
export async function authConfig(): Promise<AuthProviderConfig> {
  const response = await fetch(`${API_URL}/api/auth/config`);
  return await readApiPayload<AuthProviderConfig>(response, "Could not reach your workspace.");
}

/** 微信小程序登录：用 wx.login 的一次性 code 换取会话。 */
export async function wechatMiniLogin(code: string, invite?: string): Promise<AccountSession> {
  const response = await fetch(`${API_URL}/api/auth/wechat/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(invite ? { code, invite } : { code }),
  });
  return await readApiPayload<AccountSession>(response, "Could not sign you in with WeChat.");
}

/**
 * 取微信授权跳转地址：
 * - `web`：网站应用扫码（PC 浏览器打开一个二维码页）；
 * - `h5`：公众号网页授权（移动浏览器 / 微信内打开）。
 * `redirect` 为授权完成后前端回跳地址，必须是服务端允许的来源。
 * `invite` 为可选邀请码：随授权 state 落库，注册成功后给邀请人发奖。
 */
export async function wechatAuthorizeUrl(
  mode: "web" | "h5",
  redirect: string,
  invite?: string,
): Promise<{ url: string }> {
  const query = new URLSearchParams({ mode, redirect, ...(invite ? { invite } : {}) });
  const response = await fetch(`${API_URL}/api/auth/wechat/authorize?${query}`);
  return await readApiPayload<{ url: string }>(response, "Could not start WeChat sign-in.");
}

/** Sign in with Apple：把客户端拿到的 identityToken 交给服务端验签并换取会话。 */
export async function appleVerify(identityToken: string, invite?: string): Promise<AccountSession> {
  const response = await fetch(`${API_URL}/api/auth/apple/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(invite ? { identityToken, invite } : { identityToken }),
  });
  return await readApiPayload<AccountSession>(response, "Could not sign you in with Apple.");
}

/** 请求向邮箱发送验证码（Supabase 内置 Email OTP）。 */
export async function requestOtp(email: string): Promise<void> {
  const response = await fetch(`${API_URL}/api/auth/otp/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  await readApiPayload<{ ok: boolean }>(response, "Could not send the verification code.");
}

/** 用邮箱与验证码登录；未注册邮箱会自动建档，成功后进入该用户工作区。 */
export async function verifyOtp(input: {
  email: string;
  code: string;
  invite?: string;
}): Promise<AccountSession> {
  const response = await fetch(`${API_URL}/api/auth/otp/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return await readApiPayload<AccountSession>(response, "Could not sign you in.");
}

/** 请求向手机号发送短信验证码（阿里云短信）。 */
export async function phoneRequest(phone: string): Promise<void> {
  const response = await fetch(`${API_URL}/api/auth/phone/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone }),
  });
  await readApiPayload<{ ok: boolean }>(response, "Could not send the verification code.");
}

/** 用手机号与验证码登录；未注册手机号会自动建档，成功后进入该用户工作区。 */
export async function phoneVerify(input: {
  phone: string;
  code: string;
  invite?: string;
}): Promise<AccountSession> {
  const response = await fetch(`${API_URL}/api/auth/phone/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return await readApiPayload<AccountSession>(response, "Could not sign you in.");
}

/**
 * 当前登录用户的档案：供「我的」页面展示个人信息。
 *
 * displayName / avatarUrl 来自 Supabase 侧 user_profiles 表，
 * email 来自登录会话；取不到时对应字段为 null。
 */
export interface AccountProfile {
  id: string;
  email: string | null;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  authMode: AuthMode;
  mode: "sample" | "live";
  /** 会话到期时间戳（毫秒）。 */
  expiresAt: number;
}
