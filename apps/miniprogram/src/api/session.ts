import Taro from "@tarojs/taro";

const TOKEN_KEY = "lingwu_token";

export function readToken(): string | null {
  try {
    const token = Taro.getStorageSync<string>(TOKEN_KEY);
    return token || null;
  } catch {
    return null;
  }
}

export function saveToken(token: string): void {
  Taro.setStorageSync(TOKEN_KEY, token);
}

export function clearToken(): void {
  Taro.removeStorageSync(TOKEN_KEY);
}
