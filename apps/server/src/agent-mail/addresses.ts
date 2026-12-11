import { randomInt } from "node:crypto";
import { z } from "zod";
import type { PersistedAgentSpace } from "../agent-space.ts";
import type { AgentMailConfig } from "../config.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";

/** Owner of the cross-account address index. It is not a person and owns no workspace. */
export const AGENT_MAIL_SYSTEM_OWNER = "system:agentmail";

const PROFILE = "agentmail-profile";
const ADDRESSES = "agentmail-addresses";
const INDEX = "agentmail-index";

export const RESERVED_HANDLES = new Set([
  "abuse",
  "admin",
  "billing",
  "bot",
  "help",
  "hostmaster",
  "invstbot",
  "lingwu",
  "mail",
  "mailer-daemon",
  "no-reply",
  "noreply",
  "postmaster",
  "root",
  "security",
  "support",
  "system",
  "webmaster",
]);

export const handleSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9-]{1,19}$/, "invalid")
  .refine((value) => !value.endsWith("-") && !value.includes("--"), "invalid")
  .refine((value) => !RESERVED_HANDLES.has(value), "reserved");

export type AgentMailProfile = { id: "me"; userCode: string; createdAt: string };

export type AgentMailAddress = {
  /** The Agent id this address belongs to. */
  id: string;
  handle: string;
  /** `${handle}.${userCode}`, unique across all accounts and never reassigned. */
  key: string;
  status: "active" | "retired";
  createdAt: string;
  retiredAt?: string;
};

type IndexEntry = {
  id: string;
  owner: string;
  agentId: string;
  status: "active" | "retired";
  createdAt: string;
};

export type AgentMailAddressView = AgentMailAddress & {
  address: string;
  from: string;
  replyTo: string;
};

export function addressesFor(config: AgentMailConfig, key: string) {
  const canonical = `${config.inboundLocal}+${key}@${config.domain}`;
  const plain = `${key}@${config.domain}`;
  return {
    canonical,
    from: config.fromMode === "plus" ? canonical : plain,
    replyTo: canonical,
  };
}

export function viewOf(config: AgentMailConfig, row: AgentMailAddress): AgentMailAddressView {
  const { canonical, from, replyTo } = addressesFor(config, row.key);
  return { ...row, address: canonical, from, replyTo };
}

export async function readAgentSpace(db: Store, owner: string) {
  return db.get<PersistedAgentSpace & { id: string }>(owner, "agent-settings", "space");
}

export async function ownedAgent(db: Store, owner: string, agentId: string) {
  const space = await readAgentSpace(db, owner);
  if (space?.deletedAgentIds?.includes(agentId)) return null;
  return space?.agents.find((agent) => agent.id === agentId) ?? null;
}

const CODE_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

function newUserCode(): string {
  let code = "";
  for (let index = 0; index < 6; index++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

async function userCode(db: Store, owner: string): Promise<string> {
  const existing = await db.get<AgentMailProfile>(owner, PROFILE, "me");
  if (existing) return existing.userCode;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newUserCode();
    // Reserve the code globally first so two accounts can never share one.
    const reserved = await db.insertIfAbsent(AGENT_MAIL_SYSTEM_OWNER, "agentmail-user-codes", {
      id: code,
      owner,
    });
    if (!reserved) continue;
    const saved = await db.insertIfAbsent<AgentMailProfile>(owner, PROFILE, {
      id: "me",
      userCode: code,
      createdAt: new Date().toISOString(),
    });
    if (saved) return saved.userCode;
    await db.remove(AGENT_MAIL_SYSTEM_OWNER, "agentmail-user-codes", code);
    const winner = await db.get<AgentMailProfile>(owner, PROFILE, "me");
    if (winner) return winner.userCode;
  }
  throw new AppError("Could not reserve a mailbox code. Try again.", 409, "address_taken");
}

export async function addressForAgent(
  db: Store,
  owner: string,
  agentId: string,
): Promise<AgentMailAddress | null> {
  return db.get<AgentMailAddress>(owner, ADDRESSES, agentId);
}

export async function listAddresses(db: Store, owner: string): Promise<AgentMailAddress[]> {
  return db.list<AgentMailAddress>(owner, ADDRESSES);
}

export async function checkHandle(
  db: Store,
  owner: string,
  handle: string,
): Promise<{ available: boolean; reason?: "invalid" | "reserved" | "taken"; key?: string }> {
  const parsed = handleSchema.safeParse(handle);
  if (!parsed.success) {
    const reason = parsed.error.issues.some((issue) => issue.message === "reserved")
      ? "reserved"
      : "invalid";
    return { available: false, reason };
  }
  const profile = await db.get<AgentMailProfile>(owner, PROFILE, "me");
  if (!profile) return { available: true };
  const key = `${parsed.data}.${profile.userCode}`;
  const taken = await db.get<IndexEntry>(AGENT_MAIL_SYSTEM_OWNER, INDEX, key);
  return taken ? { available: false, reason: "taken", key } : { available: true, key };
}

export async function claimAddress(
  db: Store,
  owner: string,
  agentId: string,
  handle: string,
): Promise<AgentMailAddress> {
  const parsed = handleSchema.safeParse(handle);
  if (!parsed.success) {
    const reserved = parsed.error.issues.some((issue) => issue.message === "reserved");
    throw new AppError(
      reserved
        ? "This name is reserved. Choose another one."
        : "Use 2–20 lowercase letters, digits or single hyphens, starting with a letter.",
      400,
      reserved ? "handle_reserved" : "handle_invalid",
    );
  }
  if (!(await ownedAgent(db, owner, agentId)))
    throw new AppError("This bot does not exist.", 404, "agent_not_found");
  const current = await addressForAgent(db, owner, agentId);
  if (current?.status === "active") {
    if (current.handle === parsed.data) return current;
    throw new AppError(
      "This bot already has an address. Retire it before choosing a new one.",
      409,
      "address_exists",
    );
  }
  const code = await userCode(db, owner);
  const key = `${parsed.data}.${code}`;
  const createdAt = new Date().toISOString();
  const indexed = await db.insertIfAbsent<IndexEntry>(AGENT_MAIL_SYSTEM_OWNER, INDEX, {
    id: key,
    owner,
    agentId,
    status: "active",
    createdAt,
  });
  if (!indexed)
    throw new AppError("This address is already taken. Choose another name.", 409, "address_taken");
  const row: AgentMailAddress = {
    id: agentId,
    handle: parsed.data,
    key,
    status: "active",
    createdAt,
  };
  return db.put(owner, ADDRESSES, row);
}

/** Retired addresses keep their index entry, so the same address is never handed out again. */
export async function retireAddress(db: Store, owner: string, agentId: string): Promise<boolean> {
  const current = await addressForAgent(db, owner, agentId);
  if (!current || current.status === "retired") return false;
  const retiredAt = new Date().toISOString();
  await db.compareAndSwap(
    AGENT_MAIL_SYSTEM_OWNER,
    INDEX,
    current.key,
    { owner, agentId },
    { status: "retired", retiredAt },
  );
  await db.put(owner, ADDRESSES, { ...current, status: "retired", retiredAt });
  return true;
}

/**
 * Retire the addresses of bots the person deleted (the `deletedAgentIds` tombstones).
 * A bot that merely drops out of `agents` can be healed back, so it keeps its address;
 * sending still requires the bot to exist.
 */
export async function retireDeletedAgentAddresses(
  db: Store,
  owner: string,
  space: Pick<PersistedAgentSpace, "deletedAgentIds">,
): Promise<number> {
  const deleted = new Set(space.deletedAgentIds ?? []);
  if (!deleted.size) return 0;
  let retired = 0;
  for (const row of await listAddresses(db, owner))
    if (row.status === "active" && deleted.has(row.id) && (await retireAddress(db, owner, row.id)))
      retired++;
  return retired;
}
