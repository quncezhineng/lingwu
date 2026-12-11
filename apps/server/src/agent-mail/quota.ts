import type { AgentMailConfig } from "../config.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";

const QUOTA = "agentmail-quota";
const SUPPRESSIONS = "agentmail-suppressions";
const CONTACTS = "agentmail-contacts";

type QuotaDay = {
  id: string;
  version: number;
  total: number;
  perAgent: Record<string, number>;
  /** Recipients first contacted today. */
  fresh: string[];
};

export type Suppression = {
  id: string;
  reason: "permanent_bounce" | "suppressed" | "recipient_suppressed";
  at: string;
  actionId?: string;
};

type Contact = { id: string; firstSentAt: string; lastSentAt: string; count: number };

/** Sending days follow Beijing time, the zone LingWu's people work in. */
export function quotaDay(now: number): string {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

export async function suppressedAmong(
  db: Store,
  owner: string,
  recipients: readonly string[],
): Promise<string[]> {
  const found: string[] = [];
  for (const address of new Set(recipients.map(normalizeAddress)))
    if (await db.get<Suppression>(owner, SUPPRESSIONS, address)) found.push(address);
  return found;
}

export async function suppress(
  db: Store,
  owner: string,
  addresses: readonly string[],
  reason: Suppression["reason"],
  actionId?: string,
): Promise<void> {
  const at = new Date().toISOString();
  for (const address of new Set(addresses.map(normalizeAddress)))
    await db.put<Suppression>(owner, SUPPRESSIONS, { id: address, reason, at, actionId });
}

export async function listSuppressions(db: Store, owner: string): Promise<Suppression[]> {
  return db.list<Suppression>(owner, SUPPRESSIONS);
}

export async function removeSuppression(db: Store, owner: string, address: string) {
  await db.remove(owner, SUPPRESSIONS, normalizeAddress(address));
}

async function knownContact(db: Store, owner: string, address: string): Promise<boolean> {
  return Boolean(await db.get<Contact>(owner, CONTACTS, address));
}

export async function recordContacts(db: Store, owner: string, addresses: readonly string[]) {
  const now = new Date().toISOString();
  for (const address of new Set(addresses.map(normalizeAddress))) {
    const current = await db.get<Contact>(owner, CONTACTS, address);
    await db.put<Contact>(owner, CONTACTS, {
      id: address,
      firstSentAt: current?.firstSentAt ?? now,
      lastSentAt: now,
      count: (current?.count ?? 0) + 1,
    });
  }
}

export type QuotaTicket = { day: string; agentId: string; fresh: string[] };

/**
 * Reserve one send for this person and bot before Cloudflare is called.
 * Uses optimistic concurrency on a per-day record, so parallel approvals cannot overshoot.
 */
export async function takeQuota(
  db: Store,
  config: AgentMailConfig,
  owner: string,
  agentId: string,
  recipients: readonly string[],
  now = Date.now(),
): Promise<QuotaTicket> {
  const day = quotaDay(now);
  const unique = [...new Set(recipients.map(normalizeAddress))];
  const unknown: string[] = [];
  for (const address of unique)
    if (!(await knownContact(db, owner, address))) unknown.push(address);
  for (let attempt = 0; attempt < 5; attempt++) {
    const current =
      (await db.get<QuotaDay>(owner, QUOTA, day)) ??
      (await db.insertIfAbsent<QuotaDay>(owner, QUOTA, {
        id: day,
        version: 0,
        total: 0,
        perAgent: {},
        fresh: [],
      })) ??
      (await db.get<QuotaDay>(owner, QUOTA, day));
    if (!current) continue;
    const fresh = unknown.filter((address) => !current.fresh.includes(address));
    if (current.total + 1 > config.dailyPerUser)
      throw new AppError(
        "Today's bot email limit for your account is used up. Try again tomorrow.",
        429,
        "agentmail_quota_user",
      );
    if ((current.perAgent[agentId] ?? 0) + 1 > config.dailyPerAgent)
      throw new AppError(
        "Today's email limit for this bot is used up. Try again tomorrow.",
        429,
        "agentmail_quota_agent",
      );
    if (current.fresh.length + fresh.length > config.newRecipientsPerDay)
      throw new AppError(
        "Too many new recipients today. Send to people you have emailed before, or try again tomorrow.",
        429,
        "agentmail_quota_new_recipients",
      );
    const saved = await db.compareAndSwap<QuotaDay>(
      owner,
      QUOTA,
      day,
      { version: current.version },
      {
        version: current.version + 1,
        total: current.total + 1,
        perAgent: { ...current.perAgent, [agentId]: (current.perAgent[agentId] ?? 0) + 1 },
        fresh: [...current.fresh, ...fresh],
      },
    );
    if (saved) return { day, agentId, fresh };
  }
  throw new AppError("Too many sends at once. Try again in a moment.", 429, "agentmail_busy");
}

/** Give back a reservation when Cloudflare definitely sent nothing. */
export async function releaseQuota(db: Store, owner: string, ticket: QuotaTicket): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await db.get<QuotaDay>(owner, QUOTA, ticket.day);
    if (!current) return;
    const saved = await db.compareAndSwap<QuotaDay>(
      owner,
      QUOTA,
      ticket.day,
      { version: current.version },
      {
        version: current.version + 1,
        total: Math.max(0, current.total - 1),
        perAgent: {
          ...current.perAgent,
          [ticket.agentId]: Math.max(0, (current.perAgent[ticket.agentId] ?? 0) - 1),
        },
        fresh: current.fresh.filter((address) => !ticket.fresh.includes(address)),
      },
    );
    if (saved) return;
  }
}
