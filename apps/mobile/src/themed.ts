/**
 * 让「模块级静态样式」跟随明暗主题切换。
 *
 * 背景：`theme.ts` 里的 `colors` / `semantic` / `statusColors` 等令牌对象在
 * `applyColorScheme()` 时被就地改写，组件体内的内联样式（渲染时读取令牌）
 * 因此会自动跟随重渲染取到新值。但 `StyleSheet.create(...)` 与顶层样式常量
 * 只在模块加载时求值一次，捕获到的是当时的字符串色值，之后再怎么切换都不会变。
 *
 * 解法：把这类静态样式用 `themed()` 包一层。`themed()` 会订阅色彩方案变化，
 * 切换时用同一个工厂函数重建样式，并通过 Proxy 把每次属性访问转发到最新结果，
 * 因此调用点 `styles.card` / `s.text` 无需任何改动即可跟随主题。
 *
 * 用法：
 * ```ts
 * export const styles = themed(() => StyleSheet.create({ card: { backgroundColor: colors.paper } }));
 * ```
 *
 * 注意：工厂函数内不要写与主题无关的一次性副作用，切换时会重新执行。
 */
import { subscribeColorScheme } from "./theme";

/** 用工厂函数包住静态样式；返回的代理对象始终指向「当前配色」下重建的结果。 */
export function themed<T extends object>(factory: () => T): T {
  let current = factory();
  subscribeColorScheme(() => {
    current = factory();
  });
  return new Proxy({} as T, {
    get: (_target, property) => Reflect.get(current, property),
    has: (_target, property) => Reflect.has(current, property),
    ownKeys: () => Reflect.ownKeys(current),
    getOwnPropertyDescriptor: (_target, property) =>
      Reflect.getOwnPropertyDescriptor(current, property),
  });
}
