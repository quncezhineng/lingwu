/**
 * 公告接口（`/api/announcements`）与聚合服务。
 *
 * 覆盖：按市场路由来源、缓存命中、过期缓存降级（`stale`）、无来源 / 空结果的 `reason`、
 * 去重排序与 limit 截断、路由鉴权与参数校验。
 *
 * 全部使用注入的假来源，不访问任何外部站点（tests/setup.ts 已清空权威库 Key，
 * 因此 CN 走内置库时返回空、港股没有来源）。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { AnnouncementsService } from "../apps/server/src/engine/announcements.ts";
import type { ConnectorFilingsSource } from "../apps/server/src/engine/connector-filings.ts";
import type { Filing } from "../packages/domain/src/filings.ts";
import type { FilingsProvider } from "../packages/integrations/src/filings.ts";
import { MarketDataService } from "../packages/integrations/src/market-data.ts";

function filing(id: string, publishedAt: string, title = `公告 ${id}`): Filing {
  return {
    id,
    symbol: "600519.SS",
    market: "CN",
    title,
    publishedAt,
    url: `https://example.com/${id}.pdf`,
    source: "fake",
  };
}

/** 只承接单一市场的假来源；`list` 由用例决定返回或抛错。 */
function provider(
  id: string,
  market: Filing["market"],
  list: FilingsProvider["list"],
): FilingsProvider {
  return { id, supports: (_symbol, target) => target === market, list };
}

let db: Store;
let server: Awaited<ReturnType<typeof createApp>>;
let directory: string;
let token: string;
let config: Config;

const headers = () => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });
async function call<T>(path: string, init: RequestInit = {}, status = 200): Promise<T> {
  const response = await server.app.request(`/api${path}`, {
    ...init,
    headers: { ...headers(), ...(init.headers ?? {}) },
  });
  assert.equal(response.status, status, await response.clone().text());
  return response.json() as Promise<T>;
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-announcements-"));
  db = await createStore({ dataDir: join(directory, "db") });
  config = {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    dataDir: directory,
    agentBackend: "model",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: ["http://localhost:8081"],
  };
  server = await createApp(db, config, {
    market: new MarketDataService({ akshare: null, onError: () => undefined }),
  });
  const session = await server.app.request("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  token = (await session.json()).token;
});

after(async () => {
  await server?.agent?.stop();
  await db?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("按市场路由来源：CN 走 CN 来源、US 走 US 来源，并回报实际来源", async () => {
  const service = new AnnouncementsService({
    providers: [
      provider("cn-source", "CN", async () => [filing("cn-1", "2026-11-03")]),
      provider("us-source", "US", async () => [
        { ...filing("us-1", "2026-11-01"), symbol: "AAPL", market: "US" },
      ]),
    ],
    onError: () => undefined,
  });

  const cn = await service.list("600519.SS");
  assert.equal(cn.symbol, "600519.SS");
  assert.equal(cn.source, "cn-source");
  assert.equal(cn.filings[0]?.id, "cn-1");
  assert.equal(cn.reason, undefined);

  const us = await service.list("AAPL");
  assert.equal(us.source, "us-source");
  assert.equal(us.filings[0]?.id, "us-1");
});

test("港股没有来源：返回空列表与 unavailable，而不是报错", async () => {
  const service = new AnnouncementsService({
    providers: [provider("cn-source", "CN", async () => [filing("cn-1", "2026-11-03")])],
    onError: () => undefined,
  });
  const list = await service.list("0700.HK");
  assert.deepEqual(list.filings, []);
  assert.equal(list.source, null);
  assert.equal(list.reason, "unavailable");
});

test("空结果回报 empty；去重后按披露时间倒序并截断 limit", async () => {
  const service = new AnnouncementsService({
    providers: [
      provider("cn-source", "CN", async () => [
        filing("b", "2026-10-01"),
        filing("a", "2026-11-03"),
        filing("b", "2026-10-01"),
        filing("c", "2026-12-01"),
      ]),
    ],
    onError: () => undefined,
  });
  const list = await service.list("600519.SS", 2);
  assert.deepEqual(
    list.filings.map((item) => item.id),
    ["c", "a"],
  );

  const empty = new AnnouncementsService({
    providers: [provider("cn-source", "CN", async () => [])],
    onError: () => undefined,
  });
  const nothing = await empty.list("600519.SS");
  assert.deepEqual(nothing.filings, []);
  assert.equal(nothing.reason, "empty");
});

test("新鲜期内命中缓存，不再请求上游", async () => {
  let clock = 1_000_000;
  let calls = 0;
  const service = new AnnouncementsService({
    providers: [
      provider("cn-source", "CN", async () => {
        calls += 1;
        return [filing("cn-1", "2026-11-03")];
      }),
    ],
    now: () => clock,
    onError: () => undefined,
  });

  await service.list("600519.SS");
  clock += 5 * 60_000;
  const cached = await service.list("600519.SS");
  assert.equal(calls, 1);
  assert.equal(cached.filings[0]?.id, "cn-1");
  assert.equal(cached.filings[0]?.stale, undefined);
});

test("上游失败时回退过期缓存并标 stale，超过降级窗口才回报 unavailable", async () => {
  let clock = 1_000_000;
  let failing = false;
  const service = new AnnouncementsService({
    providers: [
      provider("cn-source", "CN", async () => {
        if (failing) throw new Error("upstream down");
        return [filing("cn-1", "2026-11-03")];
      }),
    ],
    now: () => clock,
    freshTtlMs: 60_000,
    staleTtlMs: 120_000,
    onError: () => undefined,
  });

  await service.list("600519.SS");
  failing = true;

  // 超过新鲜期但仍在降级窗口内：返回旧数据并逐条标 stale。
  clock += 90_000;
  const degraded = await service.list("600519.SS");
  assert.equal(degraded.source, "cn-source");
  assert.equal(degraded.filings[0]?.stale, true);

  // 超过降级窗口：不再返回旧数据。
  clock += 120_000;
  const gone = await service.list("600519.SS");
  assert.deepEqual(gone.filings, []);
  assert.equal(gone.reason, "unavailable");
});

test("公告接口需要登录，且对不支持的市场与未配置来源给出明确 reason", async () => {
  assert.equal((await server.app.request("/api/announcements/600519.SS")).status, 401);

  // 港股：本轮没有来源。
  const hk = await call<{ filings: Filing[]; source: null; reason: string }>(
    "/announcements/0700.HK",
  );
  assert.deepEqual(hk.filings, []);
  assert.equal(hk.source, null);
  assert.equal(hk.reason, "unavailable");

  // A 股：测试环境没有权威库 Key（tests/setup.ts 置空），来源不可用但不算故障。
  const cn = await call<{ filings: Filing[]; reason: string }>("/announcements/600519.SS");
  assert.deepEqual(cn.filings, []);
  assert.equal(cn.reason, "empty");

  // 非法 limit 由 zod 拦下。
  await call("/announcements/600519.SS?limit=0", {}, 422);
  await call("/announcements/600519.SS?limit=99", {}, 422);
});

test("港股经连接器兜底：带 owner 时取到连接器结果，不带 owner 仍回报 unavailable", async () => {
  const calls: { symbol: string; market: string; limit: number }[] = [];
  const connector: ConnectorFilingsSource = {
    list: async (_owner, symbol, market, options) => {
      calls.push({ symbol, market, limit: options.limit });
      return {
        source: "connector:fake",
        filings: [{ ...filing("hk-1", "2026-11-20", "腾讯控股：月报表"), symbol, market }],
      };
    },
  };
  const service = new AnnouncementsService({
    providers: [],
    connector,
    onError: () => undefined,
  });

  // 带 owner：港股没有内置来源，连接器即唯一来源；回源统一取最大条数后缓存。
  const hit = await service.list("0700.HK", 20, { owner: "owner-1" });
  assert.equal(hit.source, "connector:fake");
  assert.equal(hit.filings[0]?.id, "hk-1");
  assert.equal(hit.reason, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.limit, 50);

  // 不带 owner：不启用连接器，港股仍回到「没有来源」。
  const bare = await service.list("0700.HK");
  assert.deepEqual(bare.filings, []);
  assert.equal(bare.source, null);
  assert.equal(bare.reason, "unavailable");
  assert.equal(calls.length, 1);
});

test("A 股：内置权威源有数据时连接器不参与，内置为空或失败时才兜底", async () => {
  const calls: string[] = [];
  const connector: ConnectorFilingsSource = {
    list: async (_owner, symbol, market) => {
      calls.push(symbol);
      return {
        source: "connector:fake",
        filings: [{ ...filing("cn-x", "2026-11-01"), symbol, market }],
      };
    },
  };

  // 内置源有数据 → 直接返回内置来源，连接器一次都不调。
  const withData = new AnnouncementsService({
    providers: [provider("cn-source", "CN", async () => [filing("cn-1", "2026-11-03")])],
    connector,
    onError: () => undefined,
  });
  const hit = await withData.list("600519.SS", 20, { owner: "owner-1" });
  assert.equal(hit.source, "cn-source");
  assert.equal(hit.filings[0]?.id, "cn-1");
  assert.equal(calls.length, 0);

  // 内置源为空 → 连接器兜底。
  const emptyBuiltin = new AnnouncementsService({
    providers: [provider("cn-source", "CN", async () => [])],
    connector,
    onError: () => undefined,
  });
  const fallback = await emptyBuiltin.list("600519.SS", 20, { owner: "owner-1" });
  assert.equal(fallback.source, "connector:fake");
  assert.equal(calls.length, 1);

  // 内置源失败 → 同样兜底。
  const failingBuiltin = new AnnouncementsService({
    providers: [
      provider("cn-source", "CN", async () => {
        throw new Error("upstream down");
      }),
    ],
    connector,
    onError: () => undefined,
  });
  const degraded = await failingBuiltin.list("600519.SS", 20, { owner: "owner-1" });
  assert.equal(degraded.source, "connector:fake");
  assert.equal(calls.length, 2);
});
