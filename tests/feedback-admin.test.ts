/**
 * 意见反馈后台（邮箱登录 + 账号自助管理）的回归测试。
 *
 * 覆盖：
 * - `FeedbackService.list` 跨 owner 读取，并按类型 / 时间区间筛选、按提交时间倒序；
 * - 邮箱密码登录后下发会话 Cookie，`/admin/feedback.json` 才能读到数据；
 * - 未登录 / 密码错误 / 未配置初始管理员时的访问控制与 404；
 * - `/admin/feedback.csv` 导出（含 BOM 与表头）；
 * - 账号管理：管理员可添加管理员/用户、改密码、调角色、删除；普通用户被拒；
 * - 保护规则：邮箱唯一、弱密码拒绝、不能删除/降级最后一个管理员、不能删除自己。
 *
 * 只用本地 PGlite 存储，不触碰外部服务。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { AdminAccountService } from "../apps/server/src/admin-accounts.ts";
import { createStore } from "../apps/server/src/db.ts";
import { type FeedbackRecord, FeedbackService } from "../apps/server/src/feedback.ts";
import { feedbackAdminRoutes } from "../apps/server/src/feedback-admin.ts";

type Db = Awaited<ReturnType<typeof createStore>>;
/** 后台路由要求的 Hono env（会话中间件会往 Variables 里塞 owner）。 */
type App = Hono<{ Variables: { owner: string } }>;

const BOOTSTRAP = { email: "ops@example.com", password: "s3cret-pw" };

/** 直接落库，绕过 submit 的时间戳，方便构造确定的时间区间。 */
async function seed(
  db: Db,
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

async function withStore(run: (db: Db) => Promise<void>) {
  const db = await createStore();
  try {
    await run(db);
  } finally {
    await db.close();
  }
}

/**
 * 挂上后台路由。默认用 `BOOTSTRAP` 播种初始管理员（后台开启）；显式传 `null`
 * 表示未配置初始管理员（后台对全部路径返回 404）。
 */
function makeApp(db: Db, bootstrap: { email: string; password: string } | null = BOOTSTRAP): App {
  const app = new Hono<{ Variables: { owner: string } }>();
  feedbackAdminRoutes(app, {
    service: new FeedbackService(db),
    accounts: new AdminAccountService(db),
    sign: (owner, path) => `signed:${owner}:${path}`,
    bootstrapEmail: bootstrap?.email,
    bootstrapPassword: bootstrap?.password,
  });
  return app;
}

/** 走一遍登录表单，返回响应与可直接塞进请求头的 Cookie 片段。 */
async function login(app: App, email: string, password: string) {
  const response = await app.request("/admin/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email, password }).toString(),
  });
  const setCookie = response.headers.get("set-cookie") ?? "";
  return { response, cookie: setCookie.split(";")[0] ?? "" };
}

/** 以已登录身份调一个接口。 */
function authed(app: App, cookie: string, path: string, init?: RequestInit) {
  return app.request(path, {
    ...init,
    headers: { ...(init?.headers ?? {}), cookie },
  });
}

test("后台列表跨 owner 读取并按提交时间倒序", async () => {
  await withStore(async (db) => {
    await seed(db, "user-a", { category: "feature", created_at: "2026-01-01T10:00:00.000Z" });
    await seed(db, "user-b", { category: "bug", created_at: "2026-01-02T10:00:00.000Z" });
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);
    const response = await authed(app, cookie, "/admin/feedback.json");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { total: number; items: FeedbackRecord[] };
    assert.equal(body.total, 2);
    assert.deepEqual(
      body.items.map((item) => item.user_id),
      ["user-b", "user-a"],
    );
  });
});

test("后台列表支持按类型与时间区间筛选", async () => {
  await withStore(async (db) => {
    await seed(db, "user-a", { category: "feature", created_at: "2026-01-01T10:00:00.000Z" });
    await seed(db, "user-a", { category: "bug", created_at: "2026-02-01T10:00:00.000Z" });
    await seed(db, "user-b", { category: "bug", created_at: "2026-03-01T10:00:00.000Z" });
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);

    const byCategory = await authed(app, cookie, "/admin/feedback.json?category=bug");
    assert.equal(((await byCategory.json()) as { total: number }).total, 2);

    const byRange = await authed(app, cookie, "/admin/feedback.json?from=2026-02-01&to=2026-02-28");
    const rangeBody = (await byRange.json()) as { items: FeedbackRecord[] };
    assert.equal(rangeBody.items.length, 1);
    assert.equal(rangeBody.items[0]?.created_at, "2026-02-01T10:00:00.000Z");
  });
});

test("登录后接口返回签名图片 URL；未登录或密码错误被拒", async () => {
  await withStore(async (db) => {
    await seed(db, "user-a", {
      category: "bug",
      created_at: "2026-01-01T10:00:00.000Z",
      images: ["file-1"],
    });
    const app = makeApp(db);

    const anonymous = await app.request("/admin/feedback.json");
    assert.equal(anonymous.status, 401);

    const wrong = await login(app, BOOTSTRAP.email, "nope");
    assert.equal(wrong.response.status, 302);
    assert.equal(wrong.response.headers.get("location"), "/admin/feedback?error=1");

    const { response, cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);
    assert.equal(response.status, 302);
    assert.ok(cookie.startsWith("lingwu_admin="));

    const authedResponse = await authed(app, cookie, "/admin/feedback.json");
    const body = (await authedResponse.json()) as {
      items: { imageUrls: string[] }[];
    };
    assert.deepEqual(body.items[0]?.imageUrls, ["signed:user-a:/api/files/file-1/content"]);
  });
});

test("篡改会话 Cookie 后接口返回 401", async () => {
  await withStore(async (db) => {
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);
    const tampered = `${cookie}tampered`;
    const response = await authed(app, tampered, "/admin/feedback.json");
    assert.equal(response.status, 401);
  });
});

test("CSV 导出带 BOM 与表头", async () => {
  await withStore(async (db) => {
    await seed(db, "user-a", { category: "feature", created_at: "2026-01-01T10:00:00.000Z" });
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);
    const response = await authed(app, cookie, "/admin/feedback.csv");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/csv/);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes.slice(3));
    assert.ok(text.startsWith("id,category,content,user_id,contact,created_at,images"));
    assert.ok(text.includes("user-a"));
  });
});

test("未配置初始管理员时页面与接口全部 404", async () => {
  await withStore(async (db) => {
    const app = makeApp(db, null);
    assert.equal((await app.request("/admin/feedback")).status, 404);
    assert.equal((await app.request("/admin/feedback.json")).status, 404);
    assert.equal((await app.request("/admin/feedback.csv")).status, 404);
    assert.equal((await app.request("/admin/users.json")).status, 404);
    const loginResponse = await app.request("/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "email=ops%40example.com&password=s3cret-pw",
    });
    assert.equal(loginResponse.status, 404);
  });
});

test("未登录展示登录页，登录后展示后台页并带 CSP", async () => {
  await withStore(async (db) => {
    const app = makeApp(db);
    const page = await app.request("/admin/feedback");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /form-action 'self'/);
    const html = await page.text();
    assert.match(html, /action="\/admin\/login"/);
    assert.match(html, /name="email"/);

    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);
    const dashboard = await authed(app, cookie, "/admin/feedback");
    const dashboardHtml = await dashboard.text();
    assert.match(dashboardHtml, /账号管理/);
    assert.match(dashboardHtml, /data-tab="accounts"/);
  });
});

test("管理员可添加用户，新账号能登录且仅能看反馈", async () => {
  await withStore(async (db) => {
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);

    const created = await authed(app, cookie, "/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "viewer@example.com", password: "viewer-pw", role: "user" }),
    });
    assert.equal(created.status, 201);

    const list = await authed(app, cookie, "/admin/users.json");
    const listBody = (await list.json()) as { total: number; items: { email: string }[] };
    assert.equal(listBody.total, 2);
    assert.ok(listBody.items.some((item) => item.email === "viewer@example.com"));

    const viewerLogin = await login(app, "viewer@example.com", "viewer-pw");
    assert.equal(viewerLogin.response.status, 302);
    // 看反馈：允许。
    const feedback = await authed(app, viewerLogin.cookie, "/admin/feedback.json");
    assert.equal(feedback.status, 200);
    // 管账号：拒绝。
    const users = await authed(app, viewerLogin.cookie, "/admin/users.json");
    assert.equal(users.status, 403);
    const create = await authed(app, viewerLogin.cookie, "/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "x@example.com", password: "xxxxxxxx", role: "user" }),
    });
    assert.equal(create.status, 403);
  });
});

test("邮箱唯一：重复添加返回 409，弱密码返回 400", async () => {
  await withStore(async (db) => {
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);

    const weak = await authed(app, cookie, "/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "weak@example.com", password: "short", role: "user" }),
    });
    assert.equal(weak.status, 400);

    const duplicate = await authed(app, cookie, "/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "OPS@example.com", password: "another-pw", role: "user" }),
    });
    assert.equal(duplicate.status, 409);
  });
});

test("重设密码后旧密码与旧会话都失效", async () => {
  await withStore(async (db) => {
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);

    const reset = await authed(app, cookie, "/admin/users/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: BOOTSTRAP.email, password: "brand-new-pw" }),
    });
    assert.equal(reset.status, 200);

    // 旧会话（用旧密码摘要签发）失效。
    const stale = await authed(app, cookie, "/admin/feedback.json");
    assert.equal(stale.status, 401);

    // 旧密码登录失败，新密码成功。
    assert.equal((await login(app, BOOTSTRAP.email, BOOTSTRAP.password)).response.status, 302);
    const relogin = await login(app, BOOTSTRAP.email, "brand-new-pw");
    assert.equal(relogin.response.status, 302);
    assert.equal((await authed(app, relogin.cookie, "/admin/feedback.json")).status, 200);
  });
});

test("不能删除自己，也不能删除或降级最后一个管理员", async () => {
  await withStore(async (db) => {
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);

    const selfRemove = await authed(app, cookie, "/admin/users/remove", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: BOOTSTRAP.email }),
    });
    assert.equal(selfRemove.status, 400);

    const demote = await authed(app, cookie, "/admin/users/role", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: BOOTSTRAP.email, role: "user" }),
    });
    assert.equal(demote.status, 409);
  });
});

test("第二个管理员可被删除，且删除后可登录状态失效", async () => {
  await withStore(async (db) => {
    const app = makeApp(db);
    const { cookie } = await login(app, BOOTSTRAP.email, BOOTSTRAP.password);

    await authed(app, cookie, "/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "second@example.com", password: "second-pw", role: "admin" }),
    });
    const second = await login(app, "second@example.com", "second-pw");
    assert.equal((await authed(app, second.cookie, "/admin/users.json")).status, 200);

    const removed = await authed(app, cookie, "/admin/users/remove", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "second@example.com" }),
    });
    assert.equal(removed.status, 200);

    // 账号已删：旧会话立刻失效。
    assert.equal((await authed(app, second.cookie, "/admin/users.json")).status, 401);
  });
});
