import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { AppError } from "./errors.ts";

interface RateLimitEntry {
  count: number;
  expiresAt: number;
}

export interface RateLimitStoreOptions {
  windowMs?: number;
  maxRequests?: number;
  maxEntries?: number;
}

export function createRateLimitStore(options: RateLimitStoreOptions = {}) {
  const windowMs = options.windowMs ?? 60_000;
  const maxRequests = options.maxRequests ?? 120;
  const maxEntries = options.maxEntries ?? 10_000;
  const entries = new Map<string, RateLimitEntry>();

  function cleanupExpired(now: number) {
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(key);
    }
  }

  function take(key: string, now: number): boolean {
    let entry = entries.get(key);
    if (entry && entry.expiresAt <= now) entry = undefined;
    if (!entry) {
      if (entries.size >= maxEntries) {
        cleanupExpired(now);
        if (entries.size >= maxEntries) return false;
      }
      entry = { count: 0, expiresAt: now + windowMs };
      entries.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= maxRequests;
  }

  return { take, size: () => entries.size };
}

/**
 * Which proxy headers carry the real client address:
 * - `false`: none; use the socket address (direct exposure, local development).
 * - `true`: a reverse proxy that overwrites X-Forwarded-For / X-Real-IP (nginx, Caddy).
 * - `"cloudflare"`: Cloudflare's edge (Render web services, Cloudflare Tunnel). The edge
 *   appends to a client-sent X-Forwarded-For, so only CF-Connecting-IP is trustworthy.
 */
export type TrustProxy = boolean | "cloudflare";

export function parseTrustProxy(value: string | undefined): TrustProxy {
  const normalized = value?.trim().toLowerCase() ?? "";
  if (!normalized || normalized === "false") return false;
  if (normalized === "true") return true;
  if (normalized === "cloudflare") return "cloudflare";
  throw new Error('TRUST_PROXY must be "false", "true" or "cloudflare"');
}

interface ClientAddressInput {
  trustProxy: TrustProxy;
  forwardedFor?: string;
  realIp?: string;
  cfConnectingIp?: string;
  connectionAddress?: string;
}

export function resolveClientIp(input: ClientAddressInput): { ip: string; viaProxy: boolean } {
  if (input.trustProxy === "cloudflare") {
    const connecting = input.cfConnectingIp?.trim();
    if (connecting) return { ip: connecting, viaProxy: true };
  } else if (input.trustProxy) {
    const forwarded = input.forwardedFor?.split(",")[0]?.trim();
    if (forwarded) return { ip: forwarded, viaProxy: true };
    const realIp = input.realIp?.trim();
    if (realIp) return { ip: realIp, viaProxy: true };
  }
  return { ip: input.connectionAddress ?? "unknown", viaProxy: false };
}

// This limiter runs before authentication, so the key must never be derived from
// caller-supplied credentials (e.g. Authorization): any string would mint a new bucket.
export function resolveClientKey(input: ClientAddressInput): string {
  const { ip, viaProxy } = resolveClientIp(input);
  return `${viaProxy ? "proxy" : "conn"}:${ip}`;
}

// getConnInfo reads the raw Node socket, which only exists behind a real
// @hono/node-server listener; in-memory `app.request()` calls (as used in
// tests) have no socket, so this must degrade rather than throw.
function connectionAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}

type AddressReader = (c: Context) => string | undefined;

function addressInput(
  c: Context,
  trustProxy: TrustProxy,
  getAddress: AddressReader,
): ClientAddressInput {
  return {
    trustProxy,
    forwardedFor: c.req.header("x-forwarded-for"),
    realIp: c.req.header("x-real-ip"),
    cfConnectingIp: c.req.header("cf-connecting-ip"),
    connectionAddress: getAddress(c),
  };
}

/** The caller's address under the deployment's proxy trust, e.g. for audit logs. */
export function clientIp(
  c: Context,
  trustProxy: TrustProxy,
  getAddress: AddressReader = connectionAddress,
): string {
  return resolveClientIp(addressInput(c, trustProxy, getAddress)).ip;
}

/** The rate-limit bucket key for this request. */
export function clientKey(
  c: Context,
  trustProxy: TrustProxy,
  getAddress: AddressReader = connectionAddress,
): string {
  return resolveClientKey(addressInput(c, trustProxy, getAddress));
}

export function rateLimit(
  trustProxy: TrustProxy,
  options: RateLimitStoreOptions & { getAddress?: AddressReader } = {},
) {
  const store = createRateLimitStore(options);
  const getAddress = options.getAddress ?? connectionAddress;
  return async (c: Context, next: () => Promise<void>) => {
    if (!store.take(clientKey(c, trustProxy, getAddress), Date.now()))
      throw new AppError("Too many requests. Try again in a minute.", 429);
    await next();
  };
}
