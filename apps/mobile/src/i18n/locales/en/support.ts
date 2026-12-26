import type { Dictionary } from "../../types";

/**
 * 「关于与支持」文案（命名空间：support）。
 *
 * 覆盖设置页里的三个入口浮层：意见反馈（feedback）、联系我们（contact）、关于我们（about）。
 * 三者的界面文案都集中在这里，便于以后替换品牌名或调整措辞时一处修改、双语同步。
 */
const support = {
  // —— 设置页入口行 ——
  "support.settingsHeading": "Support",
  "support.feedbackRow": "Send feedback",
  "support.feedbackRowDetail": "Report a problem or share a suggestion.",
  "support.contactRow": "Contact us",
  "support.contactRowDetail": "Join the community group and talk to the team.",
  "support.aboutRow": "About us",
  "support.aboutRowDetail": "App info, version and legal terms.",

  // —— 意见反馈浮层 ——
  "support.feedbackTitle": "Send feedback",
  "support.feedbackSubtitle":
    "Found a problem or have a suggestion? Tell us and help LingWu get better.",
  "support.feedbackCategoryFeature": "Feature idea",
  "support.feedbackCategoryBug": "Something broke",
  "support.feedbackCategoryOther": "Other",
  "support.feedbackPlaceholder": "Describe the problem or suggestion (10-500 characters)",
  "support.feedbackImagesLabel": "Images (optional, up to 9)",
  "support.feedbackContactLabel": "Contact (optional)",
  "support.feedbackContactPlaceholder": "Phone / email / WeCom",
  "support.feedbackContactHint": "So we can follow up. Your privacy stays protected.",
  "support.feedbackCancel": "Cancel",
  "support.feedbackSubmit": "Submit feedback",
  "support.feedbackSubmitted": "Thanks! We have received your feedback.",
  "support.feedbackTooShort": "Please write at least 10 characters.",
  "support.feedbackImageLimit": "You can attach up to 9 images.",
  "support.feedbackImageUploading": "Uploading…",
  "support.feedbackImageThumbnail": "Attached image",
  "support.feedbackImageRemove": "Remove image",

  // —— 联系我们浮层 ——
  "support.contactTitle": "Contact us",
  "support.contactSubtitle":
    "Join the LingWu user group to share tips, ask questions and send feedback.",
  "support.contactGroupName": "LingWu · Seed user group",
  "support.contactScanHint": "Scan with WeChat or WeCom to join.",

  // —— 关于我们浮层 ——
  "support.aboutTitle": "About us",
  "support.aboutTagline": "Your personal investment research agent",
  "support.aboutVersion": "Version",
  "support.aboutLegal": "Terms & privacy",
  "support.aboutLegalAction": "View details",
} satisfies Dictionary;

export default support;
