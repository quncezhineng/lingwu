import type { Dictionary } from "../../types";
import agent from "./agent";
import agentMail from "./agentMail";
import app from "./app";
import bot from "./bot";
import channels from "./channels";
import chat from "./chat";
import common from "./common";
import computer from "./computer";
import details from "./details";
import dossier from "./dossier";
import financials from "./financials";
import markets from "./markets";
import notes from "./notes";
import notify from "./notify";
import portfolio from "./portfolio";
import quotes from "./quotes";
import research from "./research";
import screens from "./screens";
import search from "./search";
import status from "./status";
import subscription from "./subscription";
import support from "./support";
import threads from "./threads";
import tools from "./tools";
import ui from "./ui";

/**
 * 英文语言包 —— 全应用文案的唯一事实来源。
 * 新增文案时必须先在此处（或对应命名空间文件）登记 key，再补充其他语言。
 */
export const en = {
  ...common,
  ...app,
  ...ui,
  ...chat,
  ...agent,
  ...screens,
  ...status,
  ...support,
  ...subscription,
  ...details,
  ...markets,
  ...research,
  ...search,
  ...portfolio,
  ...notes,
  ...notify,
  ...quotes,
  ...financials,
  ...dossier,
  ...computer,
  ...threads,
  ...tools,
  ...channels,
  ...agentMail,
  ...bot,
} satisfies Dictionary;

/** 所有合法的文案 key，用于为 `t()` 提供编译期校验。 */
export type TranslationKey = keyof typeof en;

export default en;
