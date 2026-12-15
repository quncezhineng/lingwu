/**
 * 消息操作栏的剪贴板与分享能力。
 *
 * 通过 Platform 判断走两套实现：
 * - Web：`navigator.clipboard` 与 `navigator.share`（不支持系统分享面板时退回复制链接）。
 * - 原生：Sharing 的公开链接走 `expo-clipboard` 写入系统剪贴板；
 *   通用文本分享仍用 `react-native` 的 `Share` API（系统分享面板）。
 *
 * 独立成模块是为了让「复制为 Markdown」这类纯文本能力可被单元测试直接引用。
 */
import * as Clipboard from "expo-clipboard";
import { Platform, Share } from "react-native";

/** 把文本写入剪贴板。Web 走异步 Clipboard API，失败时降级到 execCommand。 */
export async function copyText(text: string): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // 非安全上下文或文档失焦时异步 API 会失败，继续走兜底。
      }
    }
    if (typeof document !== "undefined" && legacyCopy(text)) return;
    throw new Error("clipboard unavailable");
  }
  // 原生端：expo-clipboard 真正写入系统剪贴板，用户可长按粘贴。
  await Clipboard.setStringAsync(text);
}

/**
 * 用隐藏 textarea + execCommand 复制。
 *
 * 旧浏览器或 http 非安全上下文下 `navigator.clipboard` 不可用，
 * 这是唯一可行的兜底路径；必须聚焦并与用户手势在同一任务内执行。
 */
function legacyCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "0";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    const active = document.activeElement as HTMLElement | null;
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    textarea.remove();
    active?.focus?.();
    return ok;
  } catch {
    return false;
  }
}

/**
 * 分享链接：Web 优先调起系统分享面板（`navigator.share`），
 * 不支持或调用失败时把传入的链接降级复制到剪贴板，返回 `"copied"`。
 */
export async function shareText(text: string): Promise<"shared" | "copied"> {
  if (Platform.OS === "web") {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ text });
        return "shared";
      } catch (error) {
        // 用户主动取消不算失败。
        if ((error as { name?: string })?.name === "AbortError") return "shared";
        // 其余错误（如桌面端不支持系统分享面板）降级为复制链接。
      }
    }
    // 降级复制的是调用方传入的分享链接本身，而不是当前页面地址。
    await copyText(text);
    return "copied";
  }
  await Share.share({ message: text });
  return "shared";
}
