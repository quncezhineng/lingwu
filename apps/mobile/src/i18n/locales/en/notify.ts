import type { Dictionary } from "../../types";

/**
 * 通知连接（账号级 IM 出站通知）文案（命名空间：notify）。
 *
 * 对外统一用「连接」这个词：这里的连接是账号级的 IM 通知目标，
 * 与「频道」（多 Agent 群聊）和连接页的只读工具型连接都不是一回事。
 */
const notify = {
  "notify.settingsHeading": "Notifications",
  "notify.settingsDetail":
    "Send in-app notifications to your own DingTalk, Feishu, WeCom, Telegram or Feishu app bot.",
  "notify.sheetTitle": "Notification connections",
  "notify.sheetSubtitle":
    "In-app notifications stay the source of truth. Enabled connections also deliver them to your own bot.",
  "notify.manage": "Manage notification connections",
  "notify.statusNotConfigured": "Not configured",
  "notify.statusConfiguredOff": "Saved, off",
  "notify.statusEnabled": "On",
  "notify.defaultChip": "Default",
  "notify.save": "Save",
  "notify.update": "Update",
  "notify.test": "Send test message",
  "notify.testSent": "Test message sent. Check the target to confirm it arrived.",
  "notify.enableLabel": "Receive message notifications",
  "notify.setDefault": "Set as default",
  "notify.unsetDefault": "Remove as default",
  "notify.disconnect": "Disconnect",
  "notify.secretKept": "Leave the secret blank to keep the one already saved.",
  "notify.lastError": "Last failure: {message}",
  "notify.unsupported": "Other platforms are not available yet.",
  "notify.defaultHint":
    "Several connections are on but none is the default, so notifications stay in-app only. Pick one as default.",
} satisfies Dictionary;

export default notify;
