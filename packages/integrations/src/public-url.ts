/**
 * 出站地址的 SSRF 校验：服务端代用户请求的地址（自定义模型 baseUrl、用户粘贴的 MCP 地址）
 * 只允许落在公网单播地址上，拦截内网、回环、链路本地（含云元数据 169.254.169.254）、
 * CGNAT（含阿里云元数据 100.100.100.200）、组播与保留网段，并且按 DNS 解析后的每个地址判定，
 * 防止用公网域名指向内网地址绕过。
 *
 * 浏览器 worker 有一份同逻辑的副本（`apps/worker/src/network.ts`）：worker 镜像只以
 * `apps/worker` 为构建上下文，引用不到这里。`tests/public-url.test.ts` 对两份实现做一致性校验。
 */
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// Conservative global-unicast allowlist: transition, documentation, private,
// loopback, multicast and reserved networks are never outbound destinations.
export function isPublicIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const [a = 0, b = 0, c = 0] = address.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  // IPv4-mapped/compatible forms (::ffff:127.0.0.1) and zone ids never pass.
  if (family !== 6 || address.includes(".") || address.includes("%")) return false;
  const halves = address.toLowerCase().split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const words =
    halves.length === 1
      ? left
      : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  const first = Number.parseInt(words[0] ?? "0", 16);
  const second = Number.parseInt(words[1] ?? "0", 16);
  return (
    first >= 0x2000 &&
    first <= 0x3fff &&
    !(first === 0x2001 && (second < 0x200 || second === 0xdb8)) &&
    first !== 0x2002 &&
    !(first === 0x3fff && second < 0x1000)
  );
}

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

export class PublicUrlError extends Error {
  constructor(
    readonly code: "BLOCKED_URL" | "DNS_UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "PublicUrlError";
  }
}

export interface PublicUrlOptions {
  /** 允许的协议，默认 http/https。 */
  protocols?: readonly string[];
  /** 允许显式写出的端口；不传表示不限端口。 */
  ports?: readonly string[];
  /** 显式放开非公网目标（本地开发连 localhost 模型）；协议与凭据检查照旧。 */
  allowPrivate?: boolean;
  resolve?: Resolver;
  dnsTimeoutMs?: number;
}

const defaultResolve: Resolver = (hostname) => lookup(hostname, { all: true, verbatim: true });

function hostnameOf(url: URL): string {
  return url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

/** 主机名本身就指向内网（localhost、*.internal 等），无需解析即可拒绝。 */
function isPrivateHostname(hostname: string): boolean {
  return !hostname || /(^|\.)(localhost|local|internal|home|lan)$/.test(hostname);
}

function blocked(): PublicUrlError {
  return new PublicUrlError("BLOCKED_URL", "Only public destinations are allowed.");
}

function parse(value: string, options: PublicUrlOptions): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw blocked();
  }
  const protocols = options.protocols ?? ["http:", "https:"];
  if (
    !protocols.includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && options.ports && !options.ports.includes(url.port))
  )
    throw blocked();
  return url;
}

/**
 * 不做 DNS 的同步检查：协议、凭据、端口，以及主机名或 IP 字面量是否属于内网。
 * 用在无法异步解析、或目标是代码里写死的可信域名的场合。
 */
export function assertPublicUrlLiteral(value: string, options: PublicUrlOptions = {}): URL {
  const url = parse(value, options);
  if (options.allowPrivate) return url;
  const hostname = hostnameOf(url);
  if (isPrivateHostname(hostname) || (isIP(hostname) && !isPublicIp(hostname))) throw blocked();
  return url;
}

/** 完整校验：在字面量检查之上解析 DNS，任何一个解析结果不是公网地址都拒绝。 */
export async function validatePublicUrl(
  value: string,
  options: PublicUrlOptions = {},
): Promise<{ url: URL; addresses: LookupAddress[] }> {
  const url = assertPublicUrlLiteral(value, options);
  if (options.allowPrivate) return { url, addresses: [] };
  const hostname = hostnameOf(url);
  const family = isIP(hostname);
  if (family) return { url, addresses: [{ address: hostname, family }] };
  let addresses: LookupAddress[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    addresses = await Promise.race([
      (options.resolve ?? defaultResolve)(hostname),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("DNS timeout")), options.dnsTimeoutMs ?? 5000);
      }),
    ]);
  } catch {
    throw new PublicUrlError("DNS_UNAVAILABLE", "The destination could not be resolved.");
  } finally {
    clearTimeout(timer);
  }
  if (addresses.length === 0 || addresses.some((entry) => !isPublicIp(entry.address)))
    throw blocked();
  return { url, addresses };
}
