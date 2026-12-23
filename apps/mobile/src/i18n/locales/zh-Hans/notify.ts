import type { Dictionary } from "../../types";

/** 通知连接（账号级 IM 出站通知）文案（命名空间：notify）。 */
const notify = {
  "notify.settingsHeading": "通知",
  "notify.settingsDetail":
    "把站内通知同时发到你自己的钉钉、飞书、企业微信、Telegram 或飞书应用机器人。",
  "notify.sheetTitle": "通知连接",
  "notify.sheetSubtitle": "站内通知仍是正式记录；已启用的连接会把它们同时发到你自己的机器人。",
  "notify.manage": "管理通知连接",
  "notify.statusNotConfigured": "未配置",
  "notify.statusConfiguredOff": "已保存，未启用",
  "notify.statusEnabled": "已启用",
  "notify.defaultChip": "默认",
  "notify.save": "保存",
  "notify.update": "更新",
  "notify.test": "发送测试消息",
  "notify.testSent": "测试消息已发送，请到目标里确认是否收到。",
  "notify.enableLabel": "接收消息通知",
  "notify.setDefault": "设为默认",
  "notify.unsetDefault": "取消默认",
  "notify.disconnect": "断开",
  "notify.secretKept": "留空表示保留已保存的密钥。",
  "notify.lastError": "最近一次失败：{message}",
  "notify.unsupported": "其他平台尚未开放。",
  "notify.defaultHint": "有多条连接已启用但都没有设为默认，通知只会留在站内。请选择一条作为默认。",
} satisfies Dictionary;

export default notify;
