import type { Store } from "../db.ts";
import { readAgentSpace } from "./addresses.ts";

export const AGENT_MAIL_SLUG = "agentmail";

/**
 * Whether a bot may use an account connection.
 *
 * Connections are account-level assets; a bot uses one only when it is assigned in
 * `installedConnectors`. The bot mailbox is always checked. Other connections are checked
 * only when `enforceAll` is on, so existing setups keep working until the switch is flipped.
 */
export async function agentConnectorAllowed(
  db: Store,
  owner: string,
  agentId: string | undefined,
  slug: string,
  enforceAll: boolean,
): Promise<boolean> {
  if (slug !== AGENT_MAIL_SLUG && !enforceAll) return true;
  if (!agentId) return false;
  const space = await readAgentSpace(db, owner);
  if (space?.deletedAgentIds?.includes(agentId)) return false;
  const agent = space?.agents.find((item) => item.id === agentId);
  if (!agent) return false;
  return (agent.installedConnectors ?? []).includes(slug);
}
