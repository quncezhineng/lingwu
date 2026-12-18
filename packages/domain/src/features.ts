/**
 * 用户可见的「目标」（Goal）功能。
 * 默认关闭：界面、助手工具和提示词都不再暴露目标。
 * 数据模型、存储和 `/api/agent/goals` 仍然保留。
 * 恢复时把这一处改成 `true`，然后重启网页和 API。
 * 类型写成 boolean，避免字面量 false 把恢复路径标成死代码。
 */
export const goalsEnabled: boolean = false;

/**
 * 「今天」（工作台首页）入口。
 * 默认关闭：右侧栏「工作区」项与手机端首页底部的「今天」按钮都不再渲染。
 * 页面本体、路由与 `navigate("today")` 逻辑保留；桌面侧栏顶部 Logo 回首页、
 * 手机端底部导航的「工作台」不受这里影响。
 * 恢复时把这一处改成 `true`，重启网页即可。
 * 类型写成 boolean，避免字面量 false 把恢复路径标成死代码。
 */
export const todayEnabled: boolean = false;
