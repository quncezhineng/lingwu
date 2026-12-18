/**
 * 标的底座接口（`/api/dossiers`）与底座服务（WK-01）。
 *
 * 覆盖：建档即「已建档（filed）」、自动填候选（档案取自观察列表、观点引用笔记 id）、
 * 只补空字段（`refresh` 与再次打开都不覆盖已确认值）、字段组只合并传入项、删除后重建、
 * 列表返回与路由鉴权；以及公告沉淀（P4：`Filing[]` 写入 `fields.announcements`，用假来源验证）。
 *
 * 接口用例走接口 + 本地 store，公告沉淀用例直接构造服务并注入假公告来源，
 * 全程不访问任何外部站点（测试环境没有权威库 Key，内置公告源返回空，不构成失败）。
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
import { DossiersService } from "../apps/server/src/engine/dossier.ts";
import type { InvestmentNote, Watchlist } from "../packages/domain/src/agent.ts";
import type { SymbolDossier } from "../packages/domain/src/dossier.ts";
import type { Filing } from "../packages/domain/src/filings.ts";
import type { FilingsProvider } from "../packages/integrations/src/filings.ts";
import { MarketDataService } from "../packages/integrations/src/market-data.ts";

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

/** 只断言状态码（用于 204 无正文的响应）。 */
async function callNoContent(path: string, init: RequestInit = {}, status = 204): Promise<void> {
  const response = await server.app.request(`/api${path}`, {
    ...init,
    headers: { ...headers(), ...(init.headers ?? {}) },
  });
  assert.equal(response.status, status, await response.clone().text());
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "lingwu-dossier-"));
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

test("建档：首次打开即 filed，档案候选取自观察列表并标注来源", async () => {
  // 先把标的加进观察列表，并带上名称 / 行业提示（底座档案候选即来自这里）。
  const list = await call<Watchlist>(
    "/watchlists",
    { method: "POST", body: JSON.stringify({ name: "核心票", symbols: [] }) },
    201,
  );
  await call<Watchlist>(`/watchlists/${list.id}/symbols`, {
    method: "POST",
    body: JSON.stringify({ code: "600519.SS", name: "贵州茅台", sector: "白酒", market: "CN" }),
  });

  const dossier = await call<SymbolDossier>("/dossiers/600519.SS");
  assert.equal(dossier.symbolCode, "600519.SS");
  assert.equal(dossier.market, "CN");
  assert.deepEqual(dossier.stage, { pool: "filed", review: "no_event", settle: "unarchived" });
  assert.equal(dossier.fields.profile?.name, "贵州茅台");
  assert.equal(dossier.fields.profile?.sector, "白酒");
  assert.equal(dossier.fields.profile?.sources?.[0]?.label, "观察列表");

  // 再次打开必须返回同一条（不重复建档）。
  const again = await call<SymbolDossier>("/dossiers/600519.SS");
  assert.equal(again.id, dossier.id);
});

test("只补空字段：人工确认过的值不会被 refresh 覆盖", async () => {
  await call<SymbolDossier>("/dossiers/600519.SS/fields", {
    method: "PUT",
    body: JSON.stringify({ profile: { name: "茅台（人工确认）", market: "CN" } }),
  });

  const refreshed = await call<SymbolDossier>("/dossiers/600519.SS/refresh", { method: "POST" });
  assert.equal(refreshed.fields.profile?.name, "茅台（人工确认）");
});

test("字段写入只合并传入的组，其余组原样保留", async () => {
  const before = await call<SymbolDossier>("/dossiers/600519.SS");
  const after = await call<SymbolDossier>("/dossiers/600519.SS/fields", {
    method: "PUT",
    body: JSON.stringify({ valuation: { pe: 30, percentile: 55 } }),
  });
  assert.deepEqual(after.fields.valuation, { pe: 30, percentile: 55 });
  assert.equal(after.fields.profile?.name, before.fields.profile?.name);
});

test("观点字段引用 InvestmentNote.id（不复制正文）", async () => {
  const note = await call<InvestmentNote>(
    "/notes",
    {
      method: "POST",
      body: JSON.stringify({ symbol_code: "000001.SZ", type: "RESEARCH", content: "看好平安银行" }),
    },
    201,
  );

  const dossier = await call<SymbolDossier>("/dossiers/000001.SZ");
  assert.equal(dossier.symbolCode, "000001.SZ");
  assert.equal(dossier.market, "CN");
  assert.deepEqual(dossier.fields.views, [note.id]);
});

test("删除后重新打开会重建；列表包含全部底座", async () => {
  await callNoContent("/dossiers/600519.SS", { method: "DELETE" });
  const recreated = await call<SymbolDossier>("/dossiers/600519.SS");
  assert.equal(recreated.stage.pool, "filed");

  const list = await call<{ dossiers: SymbolDossier[] }>("/dossiers");
  const codes = list.dossiers.map((item) => item.symbolCode);
  assert.ok(codes.includes("600519.SS"));
  assert.ok(codes.includes("000001.SZ"));
});

test("底座接口需要登录", async () => {
  assert.equal((await server.app.request("/api/dossiers")).status, 401);
  assert.equal((await server.app.request("/api/dossiers/600519.SS")).status, 401);
});

/** 一条公告样本（P4 沉淀用例用）。 */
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

test("公告沉淀（P4）：Filing[] 写入底座 announcements 字段，保留可点开的原文与来源", async () => {
  // 用假来源喂一条 CN 公告链，验证 DossiersService 把 Filing[] 原样沉淀进底座字段。
  const provider: FilingsProvider = {
    id: "fake-cn",
    supports: (_symbol, target) => target === "CN",
    // 故意乱序传入，验证服务端归一（按披露时间倒序）。
    list: async () => [
      filing("f-1", "2026-10-01", "三季报"),
      filing("f-2", "2026-11-03", "回购公告"),
    ],
  };
  const dossiers = new DossiersService(db, {
    announcements: new AnnouncementsService({ providers: [provider], onError: () => undefined }),
  });

  const dossier = await dossiers.get("owner-p4", "600519.SS");
  const announcements = dossier.fields.announcements ?? [];
  assert.deepEqual(
    announcements.map((item) => item.id),
    ["f-2", "f-1"],
  );
  // 每条都能点开原文、标注来源，满足「非空字段可点开来源」。
  assert.equal(announcements[0]?.url, "https://example.com/f-2.pdf");
  assert.equal(announcements[0]?.source, "fake");

  // 已有公告时不重复覆盖：再次打开保持同一条底座与同一批公告。
  const again = await dossiers.get("owner-p4", "600519.SS");
  assert.equal(again.id, dossier.id);
  assert.deepEqual(again.fields.announcements, announcements);
});
