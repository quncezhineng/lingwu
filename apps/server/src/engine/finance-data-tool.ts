import { defineTool } from "@copilotkit/runtime/v2";
import { z } from "zod";
import {
  FinanceDbClient,
  financeDbConfig,
} from "../../../../packages/integrations/src/finance-db.ts";

const topics = ["daily", "financials", "index", "fund", "news"] as const;

/**
 * Shared by direct chat and channel chat. Reads the authoritative finance
 * database. A miss tells the model to use the existing quote, web, or connector sources.
 */
export function financeDataTool(signal?: AbortSignal) {
  return defineTool({
    name: "get_market_data",
    description:
      "Read daily bars, financial statements, index levels, fund net values, or news from the internal finance database. Use this before search_web or use_connection for those topics. Returns source financedb when the rows are present and current. Returns source fallback when the key is missing, the request fails, rows are empty, or the latest date is older than the expected session or filing date; then use get_quote's other sources, search_web, or a connected data account. Does not read uploaded files or memory.",
    parameters: z.object({
      topic: z.enum(topics),
      symbol: z.string().trim().min(1).max(32).optional(),
    }),
    execute: async ({ topic, symbol }) => {
      signal?.throwIfAborted();
      const config = financeDbConfig();
      if (!config.apiKey) return { source: "fallback" as const, reason: "no_key" as const };
      const client = new FinanceDbClient(config);
      return client.queryTopic(topic, symbol);
    },
  });
}
