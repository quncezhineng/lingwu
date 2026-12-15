import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import type { Config } from "../apps/server/src/config.ts";
import { createStore, type Store } from "../apps/server/src/db.ts";
import { shareApiRoutes, sharePageRoutes } from "../apps/server/src/share-routes.ts";
import { createShareStore, type ShareStore } from "../apps/server/src/share-store.ts";

/** 分享链接的域名配置：前端域名与 API 域名分开，验证链接指向的是前者。 */
const SHARE_CONFIG = { webUrl: "https://lingwu.test", publicUrl: "https://api.lingwu.test" };

let db: Store;
let shares: ShareStore;
let app: Hono<{ Variables: { owner: string } }>;

before(async () => {
  db = await createStore();
  // 测试不配 Supabase：分享只落内存库，不发网络请求。
  shares = createShareStore({ db, config: {} as Config });
  app = new Hono<{ Variables: { owner: string } }>();
  // 测试里用固定 owner 代替鉴权中间件。
  app.use("/api/*", async (c, next) => {
    c.set("owner", "owner-1");
    await next();
  });
  // 与生产 app.ts 一致：校验失败返回 422，而不是 500。
  app.onError((error, c) =>
    error instanceof z.ZodError
      ? c.json({ error: error.issues.map((issue) => issue.message).join("; ") }, 422)
      : c.json({ error: "Request failed." }, 500),
  );
  app.route("/api/shares", shareApiRoutes({ shares, config: SHARE_CONFIG }));
  app.route("/s", sharePageRoutes({ shares, config: SHARE_CONFIG }));
});

after(async () => {
  await db.close();
});

async function createShare(question: string, answer: string) {
  const response = await app.request("/api/shares", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question, answer }),
  });
  assert.equal(response.status, 201);
  return (await response.json()) as { id: string; url: string };
}

test("创建分享返回指向前端域名的公开链接", async () => {
  const share = await createShare("这只股票怎么样？", "## 结论\n\n**估值偏高**。");
  assert.match(share.id, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(share.url, `https://lingwu.test/s/${share.id}`);
});

test("公开页面渲染提问与 Markdown 回复，且无需登录", async () => {
  const share = await createShare("这只股票怎么样？", "## 结论\n\n**估值偏高**，建议观望。");
  const response = await app.request(`/s/${share.id}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/html/);
  const html = await response.text();
  assert.match(html, /这只股票怎么样？/);
  assert.match(html, /<h2>结论<\/h2>/);
  assert.match(html, /<strong>估值偏高<\/strong>/);
  assert.match(html, /由灵悟生成/);
  assert.match(html, /<a class="brand-home"/);
  assert.match(html, /href="https:\/\/lingwu\.test"/);
  assert.match(html, /target="_top"/);
  assert.match(html, /<img class="brand-logo" src="data:image\/svg\+xml,/);
});

test("提问里的 HTML 被转义，Markdown 里的原始 HTML 不生效", async () => {
  const share = await createShare(
    '<script>alert("x")</script>',
    "正文 <img src=x onerror=alert(1)> 结束",
  );
  const html = await (await app.request(`/s/${share.id}`)).text();
  assert.ok(!html.includes('<script>alert("x")</script>'));
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.ok(!html.includes("onerror=alert(1)>"));
});

test("不存在的 id 返回 404 页面", async () => {
  const response = await app.request("/s/doesnotexist1234");
  assert.equal(response.status, 404);
  assert.match(await response.text(), /这个分享不存在/);
});

test("JSON 形态返回提问与原始 Markdown，供前端原生渲染", async () => {
  const share = await createShare("这只股票怎么样？", "## 结论\n\n**估值偏高**。");
  const response = await app.request(`/s/${share.id}/data`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  const payload = (await response.json()) as Record<string, unknown>;
  assert.equal(payload.id, share.id);
  assert.equal(payload.question, "这只股票怎么样？");
  // 正文保持原始 Markdown：渲染由前端完成，服务端不再二次加工。
  assert.equal(payload.answer, "## 结论\n\n**估值偏高**。");
  assert.equal(typeof payload.createdAt, "string");
});

test("JSON 形态对不存在的分享与非法 id 都返回 404", async () => {
  for (const id of ["doesnotexist1234", "%20%20"]) {
    const response = await app.request(`/s/${id}/data`);
    assert.equal(response.status, 404);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  }
});

test("JSON 形态在没有提问时返回空串而不是缺字段", async () => {
  const share = await createShare("", "只有回答。");
  const payload = (await (await app.request(`/s/${share.id}/data`)).json()) as Record<
    string,
    unknown
  >;
  assert.equal(payload.question, "");
  assert.equal(payload.answer, "只有回答。");
});

test("非法 id 形状直接 404", async () => {
  const response = await app.request("/s/%20%20");
  assert.equal(response.status, 404);
});

test("缺少回复正文时拒绝创建", async () => {
  const response = await app.request("/api/shares", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question: "只有提问" }),
  });
  assert.equal(response.status, 422);
});

test("提问为空时仍可分享（不渲染提问区块）", async () => {
  const share = await createShare("", "只有回答。");
  const html = await (await app.request(`/s/${share.id}`)).text();
  assert.ok(!html.includes('class="ask"'));
  assert.match(html, /只有回答。/);
});

async function createSegmentShare(segments: Array<{ kind: "question" | "answer"; text: string }>) {
  const response = await app.request("/api/shares", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ segments }),
  });
  assert.equal(response.status, 201);
  return (await response.json()) as { id: string; url: string };
}

test("多内容块分享：只传 segments 也能创建，页面按顺序汇集所选内容", async () => {
  const share = await createSegmentShare([
    { kind: "question", text: "第一个问题？" },
    { kind: "answer", text: "## 第一个回复\n\n**重点**。" },
    { kind: "answer", text: "第二条回复。" },
  ]);
  const html = await (await app.request(`/s/${share.id}`)).text();
  assert.match(html, /第一个问题？/);
  assert.match(html, /<h2>第一个回复<\/h2>/);
  assert.match(html, /第二条回复。/);
  // 顺序与勾选一致：提问块排在第一条回复之前。
  assert.ok(html.indexOf("第一个问题？") < html.indexOf("第一个回复"));
});

test("JSON 形态返回 segments，供前端逐块渲染", async () => {
  const share = await createSegmentShare([{ kind: "answer", text: "只有一条回复。" }]);
  const payload = (await (await app.request(`/s/${share.id}/data`)).json()) as Record<
    string,
    unknown
  >;
  assert.deepEqual(payload.segments, [{ kind: "answer", text: "只有一条回复。" }]);
});

test("只勾选回复、不带提问时也能分享", async () => {
  const share = await createSegmentShare([{ kind: "answer", text: "只分享这条回复。" }]);
  const payload = (await (await app.request(`/s/${share.id}/data`)).json()) as Record<
    string,
    unknown
  >;
  assert.equal(payload.question, "");
  assert.equal(payload.answer, "只分享这条回复。");
  assert.deepEqual(payload.segments, [{ kind: "answer", text: "只分享这条回复。" }]);
});

test("没有任何内容块的分享被拒绝", async () => {
  const response = await app.request("/api/shares", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ segments: [] }),
  });
  assert.equal(response.status, 422);
});

test("历史单条分享在 JSON 里退化成提问 + 回复两块", async () => {
  const share = await createShare("旧问题？", "旧回复。");
  const payload = (await (await app.request(`/s/${share.id}/data`)).json()) as Record<
    string,
    unknown
  >;
  assert.deepEqual(payload.segments, [
    { kind: "question", text: "旧问题？" },
    { kind: "answer", text: "旧回复。" },
  ]);
});
