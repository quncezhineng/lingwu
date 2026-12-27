/**
 * 明暗主题运行时入口。
 *
 * - `<ThemeProvider>` 持有当前色彩方案，写入本地偏好，并在切换时触发整树重渲染。
 * - `useTheme()` 是组件内读取 / 切换主题的唯一方式。
 *
 * 令牌本身由 `theme.ts` 的 `applyColorScheme()` 就地改写；本模块只负责
 * 「持久化偏好」和「触发 React 重渲染」两件事，从而让内联样式读到新色值。
 * 与 `i18n` 的 `I18nProvider` 结构保持一致，二者可并列挂载。
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { readStorage, writeStorage } from "./i18n/storage";
import { applyColorScheme, type ColorScheme } from "./theme";

/** 主题偏好写入本地存储时使用的 key。 */
export const THEME_STORAGE_KEY = "lingwu.theme";

/** 可选主题。当前只提供亮色 / 暗色（不跟随系统，避免与设备设置耦合）。 */
export type ThemePreference = ColorScheme;

/** 主题列表，顺序即切换面板中的展示顺序。 */
export const THEME_PREFERENCES: readonly ThemePreference[] = ["light", "dark"];

/** 判断任意字符串是否是受支持的主题。 */
export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "light" || value === "dark";
}

/**
 * Web 端把当前主题同步到 `<html>`：`color-scheme` 让浏览器用暗色滚动条与
 * 表单控件，背景色兜住橡皮筋回弹区域，避免暗色下露出白边。原生端没有
 * document，静默跳过（不抛错、不影响渲染）。
 */
function syncDocumentColorScheme(theme: ThemePreference) {
  try {
    const doc = (globalThis as { document?: Document }).document;
    if (!doc) return;
    doc.documentElement.style.colorScheme = theme;
    doc.documentElement.style.backgroundColor = theme === "dark" ? "#131417" : "#F8F8F8";
  } catch {
    // 受限环境（SSR / 无 document）下忽略。
  }
}

/** 首次进入应用时解析主题：本地偏好 > 亮色兜底。 */
function resolveBootTheme(): ThemePreference {
  const stored = readStorage(THEME_STORAGE_KEY);
  return isThemePreference(stored) ? stored : "light";
}
const bootTheme: ThemePreference = resolveBootTheme();
applyColorScheme(bootTheme);

export type Theme = {
  /** 当前主题。 */
  theme: ThemePreference;
  /** 切换主题：立即生效并写入本地存储。 */
  setTheme: (theme: ThemePreference) => void;
};

const ThemeContext = createContext<Theme | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemePreference>(bootTheme);

  useEffect(() => {
    applyColorScheme(theme);
    syncDocumentColorScheme(theme);
  }, [theme]);

  const setTheme = useCallback((next: ThemePreference) => {
    applyColorScheme(next);
    setThemeState(next);
    writeStorage(THEME_STORAGE_KEY, next);
  }, []);

  const value = useMemo<Theme>(() => ({ theme, setTheme }), [theme, setTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** 读取当前主题上下文；必须在 `<ThemeProvider>` 内部使用。 */
export function useTheme(): Theme {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("useTheme() must be used inside <ThemeProvider>.");
  return value;
}
