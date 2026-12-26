/**
 * 意见反馈只读后台的回归测试。
 *
 * 覆盖方案里要求验证的关键点：
 * - `FeedbackService.list` 跨 owner 读取，并按类型 / 时间区间筛选、按提交时间倒序；
 * - 管理员账号密码登录后下发会话 Cookie，`/admin/feedback.json` 才能读到数据；
 * - 未登录 / 密码错误 / 未配置账号时的访问控制；
 * - `/admin/feedback.csv` 导出（含 BOM 与表头）。
 *
 * 只用本地 PGlite 存储，不触碰外部服务。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { createStore } from "../apps/server/src/db.ts";
import { type FeedbackRecord, FeedbackService } from "../apps/server/src/feedback.ts";
import { feedbackAdminRoutes } from "../apps/server/src/feedback-admin.ts";

const ADMIN = { username: "ops", password: "s3cret-pw" };

/** 直接落库，绕过 submit 的时间戳，方便构造确定的时间区间。 */
async function seed(
  db: Awaited<ReturnType<typeof createStore>>,
  owner: string,
  overrides: Partial<FeedbackRecord> & Pick<FeedbackRecord, "category" | "created_at">,
): Promise<void> {
  const record: FeedbackRecord = {
    id: overrides.id ?? `${owner}-${overrides.created_at}`,
    user_id: owner,
    category: overrides.category,
    content: overrides.content ?? "这是一条用于测试的反馈内容，长度足够。",
    images: overrides.images ?? [],
    ...(overrides.contact ? { contact: overrides.contact } : {}),
    created_at: overrides.created_at,
  };
  await db.put(owner, "feedback", record);
}

async function withStore(run: (db: Awaited<ReturnType<typeof createStore>>) => Promise<void>) {
  const db = await createStore();
  try {
    await run(db);
  } finally {
    await db.close();
  }
}

/** 挂上后台路由；`creds` 为空表示未配置管理员账号（后台关闭）。 */
function makeApp(db: Awaited<ReturnType<typeof createStore>>, creds?: typeof ADMIN) {
  const app = new Hono<{ Variables: { owner: string } }>();
  feedbackAdminRoutes(app, {
    service: new FeedbackService(db),
    sign: (owner, path) => `signed:${owner}:${path}`,
    ...(creds ?? {}),
  });
  return app;
}

/** 提交登录表单，返回响应与解析出的会话 Cookie（`name=value` 形式）。 */
async function login(app: ReturnType<typeof makeApp>, username: string, password: string) {
  const response = await app.request("/admin/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password }).toString(),
  });
  const setCookie = response.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0] ?? "";
  return { response, cookie };
}

test("list 跨 owner 聚合，按提交时间倒序", async () => {
  await withStore(async (db) => {
    await seed(db, "alice", { category: "feature", created_at: "2026-12-01T02:00:00.000Z" });
    await seed(db, "bob", { category: "bug", created_at: "2026-12-03T02:00:00.000Z" });
    await seed(db, "carol", { category: "other", created_at: "2026-12-02T02:00:00.000Z" });

    const items = await new FeedbackService(db).list();
    assert.deepEqual(
      items.map((item) => item.user_id),
      ["bob", "carol", "alice"],
      "应包含全部 owner 并按提交时间倒序",
    );
  });
});

test("list 支持按类型与时间区间筛选", async () => {
  await withStore(async (db) => {
    await seed(db, "alice", { category: "feature", created_at: "2026-12-01T02:00:00.000Z" });
    await seed(db, "bob", { category: "bug", created_at: "2026-12-03T02:00:00.000Z" });
    await seed(db, "carol", { category: "bug", created_at: "2026-12-05T02:00:00.000Z" });
    const service = new FeedbackService(db);

    assert.equal((await service.list({ category: "bug" })).length, 2, "按类型筛选");

    const ranged = await service.list({ from: "2026-12-02", to: "2026-12-04" });
    assert.deepEqual(
      ranged.map((item) => item.user_id),
      ["bob"],
      "只保留落在区间内的一条",
    );

    const boundaryTo = await service.list({ to: "2026-12-03" });
    assert.deepEqual(
      boundaryTo.map((item) => item.user_id).sort(),
      ["alice", "bob"],
      "结束日期按当天 23:59:59 处理，含当天",
    );
  });
});

test("登录后 /admin/feedback.json 返回图片签名 URL；未登录或密码错误被拒", async () => {
  await withStore(async (db) => {
    await seed(db, "alice", {
      category: "feature",
      created_at: "2026-12-01T02:00:00.000Z",
      images: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
      contact: "alice@example.com",
    });
    const app = makeApp(db, ADMIN);

    const denied = await app.request("/admin/feedback.json");
    assert.equal(denied.status, 401, "未登录应被拒绝");

    const wrong = await login(app, ADMIN.username, "wrong-password");
    assert.equal(wrong.response.status, 302, "密码错误应重定向回登录页");
    assert.match(wrong.response.headers.get("location") ?? "", /error=1/);

    const { cookie } = await login(app, ADMIN.username, ADMIN.password);
    assert.match(cookie, /^lingwu_admin=/, "登录成功应下发会话 Cookie");

    const ok = await app.request("/admin/feedback.json", { headers: { cookie } });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { total: number; items: { imageUrls: string[] }[] };
    assert.equal(body.total, 1);
    assert.deepEqual(body.items[0].imageUrls, [
      "signed:alice:/api/files/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/content",
    ]);
  });
});

test("篡改的会话 Cookie 无法通过校验", async () => {
  await withStore(async (db) => {
    await seed(db, "alice", { category: "bug", created_at: "2026-12-01T02:00:00.000Z" });
    const app = makeApp(db, ADMIN);

    const { cookie } = await login(app, ADMIN.username, ADMIN.password);
    const tampered = `${cookie}tampered`;
    const response = await app.request("/admin/feedback.json", { headers: { cookie: tampered } });
    assert.equal(response.status, 401, "签名不符应被拒绝");
  });
});

test("/admin/feedback.csv 导出带 BOM 与表头", async () => {
  await withStore(async (db) => {
    await seed(db, "alice", {
      category: "bug",
      content: '含逗号, 和引号"的内容',
      created_at: "2026-12-01T02:00:00.000Z",
    });
    const app = makeApp(db, ADMIN);
    const { cookie } = await login(app, ADMIN.username, ADMIN.password);

    const response = await app.request("/admin/feedback.csv", { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/csv/);
    // `Response.text()` 会按规范吞掉前导 BOM，这里直接看原始字节。
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "开头应有 UTF-8 BOM");
    const csv = new TextDecoder().decode(bytes);
    assert.ok(csv.includes("id,category,content,user_id,contact,created_at,images"), "应含表头");
    assert.ok(csv.includes('"含逗号, 和引号""的内容"'), "逗号/引号应按 CSV 规则转义");
  });
});

test("未配置管理员账号时页面与接口都返回 404", async () => {
  await withStore(async (db) => {
    const app = makeApp(db);

    assert.equal((await app.request("/admin/feedback")).status, 404, "页面关闭");
    assert.equal((await app.request("/admin/feedback.json")).status, 404, "接口关闭");
    assert.equal((await app.request("/admin/feedback.csv")).status, 404, "导出关闭");
    const noLogin = await app.request("/admin/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "username=ops&password=x",
    });
    assert.equal(noLogin.status, 404, "登录接口关闭");
  });
});

test("未登录展示登录页，登录后展示后台页并带 CSP", async () => {
  await withStore(async (db) => {
    const app = makeApp(db, ADMIN);

    const loginPage = await app.request("/admin/feedback");
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.headers.get("content-type") ?? "", /text\/html/);
    assert.match(loginPage.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    const loginHtml = await loginPage.text();
    assert.match(loginHtml, /action="\/admin\/login"/, "应含登录表单");

    const { cookie } = await login(app, ADMIN.username, ADMIN.password);
    const page = await app.request("/admin/feedback", { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /意见反馈管理后台/, "登录后应展示后台页");
  });
});
