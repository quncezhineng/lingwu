import type { Dictionary } from "../../types";

/** 标的底座视图：一屏九类字段分区（命名空间：dossier）。 */
const dossier = {
  "dossier.title": "标的底座",
  "dossier.refresh": "补齐",
  "dossier.loadError": "底座加载失败",
  /** 字段组缺失：不是错误，只是「待补」。 */
  "dossier.empty": "待补",
  /** 字段非空但没有来源：暂时无法回溯。 */
  "dossier.unconfirmed": "待确认",
  "dossier.profile": "标的档案",
  "dossier.financials": "财务底稿",
  "dossier.valuation": "估值台账",
  "dossier.announcements": "公告记录",
  "dossier.sources": "信源台账",
  "dossier.views": "观点记录",
  "dossier.forecast": "预测追踪",
  "dossier.events": "事件日历",
  "dossier.houseRules": "口径表",
  "dossier.countAnnouncements": "{count} 条公告",
  "dossier.countViews": "{count} 条观点",
  "dossier.countItems": "{count} 条",
  "dossier.countValuation": "{count} 项指标",
  "dossier.sourceNotes": "投资笔记",
  "dossier.refreshError": "补齐失败，请重试",
};

export default dossier satisfies Dictionary;
