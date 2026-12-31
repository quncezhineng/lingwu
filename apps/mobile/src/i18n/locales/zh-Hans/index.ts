import type { TranslationKey } from "../en";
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
 * 简体中文语言包。
 * `satisfies Record<TranslationKey, string>` 保证不会遗漏任何英文 key；
 * 专有名词 LingWu 统一译为「灵悟」。
 */
export const zhHans = {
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
} satisfies Record<TranslationKey, string>;

export default zhHans;
