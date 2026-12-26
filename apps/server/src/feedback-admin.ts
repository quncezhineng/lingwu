/**
 * 意见反馈管理后台（邮箱登录 + 账号自助管理）。
 *
 * 运营/产品同学用「邮箱 + 密码」登进来，既能看全部用户提交的反馈，也能在后台里维护账号：
 *   - `GET  /admin/feedback`        后台页（未登录展示登录页，登录后展示「反馈列表 / 账号管理」两个页签）
 *   - `POST /admin/login`           校验邮箱密码，成功后下发会话 Cookie
 *   - `POST /admin/logout`          退出登录，清除会话 Cookie
 *   - `GET  /admin/feedback.json`   反馈只读接口（含图片签名 URL）
 *   - `GET  /admin/feedback.csv`    反馈 CSV 导出
 *   - `GET  /admin/users.json`      账号列表（仅管理员）
 *   - `POST /admin/users`           新建账号（仅管理员）：可建管理员或普通用户
 *   - `POST /admin/users/password`  重设密码（仅管理员）
 *   - `POST /admin/users/role`      调整角色（仅管理员）
 *   - `POST /admin/users/remove`    删除账号（仅管理员）
 *
 * 角色：`admin` 能管理账号并查看反馈；`user` 只能查看反馈。
 *
 * 为什么挂在 `/admin/*` 而不是 `/api/*`：全局 `/api/*` 中间件要求有效的用户会话，
 * 而后台用的是独立的后台账号体系（持久化在 `records`），走自己的鉴权，天然与用户登录态解耦。
 * 未配置初始管理员账号（`ADMIN_EMAIL` / `ADMIN_PASSWORD`）时页面与接口一律返回 404，
 * 避免在正式环境误暴露用户反馈。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AdminAccount, AdminAccountService, AdminRole } from "./admin-accounts.ts";
import { AppError } from "./errors.ts";
import type { FeedbackQuery, FeedbackRecord, FeedbackService } from "./feedback.ts";

/** 会话 Cookie 名。 */
const COOKIE_NAME = "lingwu_admin";
/** 会话有效期：12 小时，过期需重新登录。 */
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** Cookie 生效路径，限定在后台范围内。 */
const COOKIE_PATH = "/admin";
/** 会话值分段符；邮箱不含 `|`，可安全用作分隔。 */
const SESSION_SEPARATOR = "|";

/**
 * 后台返回的 CSP：只允许内联样式/脚本，脚本不得外连，图片走签名 URL，表单只提交到自身。
 */
const ADMIN_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; " +
  "img-src * data:; connect-src 'self'; form-action 'self'; base-uri 'none'";

export interface FeedbackAdminDeps {
  service: FeedbackService;
  /** 后台账号服务。 */
  accounts: AdminAccountService;
  /** 生成图片签名 URL（`Auth.signCacheable`）。注入以便测试。 */
  sign: (owner: string, path: string) => string;
  /** 初始管理员邮箱（`ADMIN_EMAIL`）；与密码都配置后才启用后台。 */
  bootstrapEmail?: string;
  /** 初始管理员密码（`ADMIN_PASSWORD`）；与邮箱都配置后才启用后台。 */
  bootstrapPassword?: string;
}

/** 一条反馈 + 后端拼好的图片访问地址，直接给后台页面用。 */
export interface FeedbackAdminItem extends FeedbackRecord {
  imageUrls: string[];
}

/** 定长比较，避免按字符早退泄漏被比较的内容。 */
function secretMatches(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** 后台是否启用：初始管理员邮箱与密码都配置了才算开启。 */
function enabled(deps: FeedbackAdminDeps): boolean {
  return Boolean(deps.bootstrapEmail && deps.bootstrapPassword);
}

/** 用账号的密码摘要做 HMAC 密钥签发会话值（`邮箱|过期时间|HMAC`）；改密码即让旧会话全部失效。 */
function signSession(email: string, expiresAt: number, key: string): string {
  const payload = `${email}${SESSION_SEPARATOR}${expiresAt}`;
  const mac = createHmac("sha256", key).update(payload).digest("hex");
  return `${payload}${SESSION_SEPARATOR}${mac}`;
}

/** 从会话值里取出邮箱（只做格式解析，不校验签名）。 */
function sessionEmail(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parts = value.split(SESSION_SEPARATOR);
  if (parts.length !== 3) return undefined;
  return parts[0] || undefined;
}

/** 校验会话 Cookie：格式、过期时间、邮箱与签名都要对。 */
function sessionValid(value: string | undefined, account: AdminAccount): boolean {
  if (!value) return false;
  const parts = value.split(SESSION_SEPARATOR);
  if (parts.length !== 3) return false;
  const email = parts[0] ?? "";
  const expiresAt = Number(parts[1] ?? "");
  const mac = parts[2] ?? "";
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  if (email !== account.email) return false;
  const expected =
    signSession(email, expiresAt, account.password).split(SESSION_SEPARATOR)[2] ?? "";
  return secretMatches(mac, expected);
}

/** 仅当请求确实走 https 时才给 Cookie 加 Secure，兼容本地 http 调试与反向代理。 */
function isSecureRequest(c: Context): boolean {
  const forwarded = c.req.header("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0]?.trim() === "https";
  return new URL(c.req.url).protocol === "https:";
}

/** 登录成功后下发会话 Cookie。 */
function startSession(c: Context, account: AdminAccount): void {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  setCookie(c, COOKIE_NAME, signSession(account.email, expiresAt, account.password), {
    path: COOKIE_PATH,
    httpOnly: true,
    sameSite: "Lax",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
    secure: isSecureRequest(c),
  });
}

/** 读取当前登录账号；Cookie 无效 / 过期 / 账号已删都返回 null。 */
async function currentAccount(c: Context, deps: FeedbackAdminDeps): Promise<AdminAccount | null> {
  const value = getCookie(c, COOKIE_NAME);
  const email = sessionEmail(value);
  if (!email) return null;
  const account = await deps.accounts.findAccount(email);
  if (!account) return null;
  return sessionValid(value, account) ? account : null;
}

/** 鉴权结果：要么拿到账号，要么是应当直接返回的响应（401/403）。 */
type Guarded = { account: AdminAccount } | { response: Response };

async function requireSession(c: Context, deps: FeedbackAdminDeps): Promise<Guarded> {
  const account = await currentAccount(c, deps);
  if (!account) return { response: c.json({ error: "Unauthorized" }, 401) };
  return { account };
}

async function requireAdmin(c: Context, deps: FeedbackAdminDeps): Promise<Guarded> {
  const result = await requireSession(c, deps);
  if ("response" in result) return result;
  if (result.account.role !== "admin") return { response: c.json({ error: "Forbidden" }, 403) };
  return result;
}

/** 统一的异常兜底：把 `AppError` 转成对应状态码的 JSON，其余错误记日志后回 500。 */
async function handle(c: Context, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AppError) {
      return c.json(
        { error: error.message, ...(error.code ? { code: error.code } : {}) },
        error.status,
      );
    }
    console.error("[admin] unexpected error", error);
    return c.json({ error: "服务器内部错误。" }, 500);
  }
}

/** 解析 JSON 请求体；非法或非对象一律返回空对象，交由各字段校验兜底。 */
async function readJson(c: Context): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 解析查询串里的筛选条件；非法类型忽略，非法时间在 service 里降级为不过滤。 */
function readQuery(c: Context): FeedbackQuery {
  const category = c.req.query("category");
  const from = c.req.query("from");
  const to = c.req.query("to");
  return {
    ...(category === "feature" || category === "bug" || category === "other" ? { category } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

async function listItems(
  deps: FeedbackAdminDeps,
  query: FeedbackQuery,
): Promise<FeedbackAdminItem[]> {
  const records = await deps.service.list(query);
  return records.map((record) => ({
    ...record,
    // 图片本体存文件服务，后台按记录 owner 现签一遍 URL（与 App 内查看附件走同一路由）。
    imageUrls: record.images.map((id) => deps.sign(record.user_id, `/api/files/${id}/content`)),
  }));
}

const CSV_HEADERS = ["id", "category", "content", "user_id", "contact", "created_at", "images"];

/** 仅在被逗号、引号或换行包住时才加引号，并按 RFC 4180 把内部引号翻倍。 */
function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function toCsv(items: FeedbackAdminItem[]): string {
  const rows = items.map((item) =>
    [
      item.id,
      item.category,
      item.content,
      item.user_id,
      item.contact ?? "",
      item.created_at,
      item.imageUrls.join(" "),
    ]
      .map(csvCell)
      .join(","),
  );
  // 前置 BOM：让 Excel 以 UTF-8 打开中文内容不乱码。
  return `\uFEFF${[CSV_HEADERS.join(","), ...rows].join("\r\n")}\r\n`;
}

export function feedbackAdminRoutes(
  app: Hono<{ Variables: { owner: string } }>,
  deps: FeedbackAdminDeps,
) {
  app.get("/admin/feedback", async (c) => {
    if (!enabled(deps)) return c.notFound();
    await deps.accounts.ensureBootstrap(deps.bootstrapEmail, deps.bootstrapPassword);
    c.header("Content-Security-Policy", ADMIN_CSP);
    const account = await currentAccount(c, deps);
    if (!account) return c.html(renderLoginPage(c.req.query("error") === "1"));
    return c.html(
      renderAdminPage({ email: account.email, name: account.name, role: account.role }),
    );
  });

  app.post("/admin/login", async (c) => {
    if (!enabled(deps)) return c.notFound();
    await deps.accounts.ensureBootstrap(deps.bootstrapEmail, deps.bootstrapPassword);
    const form = await c.req.parseBody();
    const email = typeof form.email === "string" ? form.email : "";
    const password = typeof form.password === "string" ? form.password : "";
    const account = await deps.accounts.verify(email, password);
    if (!account) return c.redirect("/admin/feedback?error=1");
    startSession(c, account);
    return c.redirect("/admin/feedback");
  });

  app.post("/admin/logout", (c) => {
    deleteCookie(c, COOKIE_NAME, { path: COOKIE_PATH });
    return c.redirect("/admin/feedback");
  });

  app.get("/admin/feedback.json", async (c) => {
    if (!enabled(deps)) return c.notFound();
    const guard = await requireSession(c, deps);
    if ("response" in guard) return guard.response;
    const items = await listItems(deps, readQuery(c));
    return c.json({ total: items.length, items });
  });

  app.get("/admin/feedback.csv", async (c) => {
    if (!enabled(deps)) return c.notFound();
    const guard = await requireSession(c, deps);
    if ("response" in guard) return guard.response;
    const items = await listItems(deps, readQuery(c));
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", 'attachment; filename="lingwu-feedback.csv"');
    return c.body(toCsv(items));
  });

  app.get("/admin/users.json", async (c) => {
    if (!enabled(deps)) return c.notFound();
    const guard = await requireAdmin(c, deps);
    if ("response" in guard) return guard.response;
    const items = await deps.accounts.list();
    return c.json({ total: items.length, items });
  });

  app.post("/admin/users", async (c) => {
    if (!enabled(deps)) return c.notFound();
    const guard = await requireAdmin(c, deps);
    if ("response" in guard) return guard.response;
    return handle(c, async () => {
      const body = await readJson(c);
      const account = await deps.accounts.create({
        email: typeof body.email === "string" ? body.email : "",
        password: typeof body.password === "string" ? body.password : "",
        role: readRole(body.role) ?? "user",
        ...(typeof body.name === "string" && body.name.trim() ? { name: body.name } : {}),
      });
      return c.json({ account }, 201);
    });
  });

  app.post("/admin/users/password", async (c) => {
    if (!enabled(deps)) return c.notFound();
    const guard = await requireAdmin(c, deps);
    if ("response" in guard) return guard.response;
    return handle(c, async () => {
      const body = await readJson(c);
      await deps.accounts.setPassword(
        typeof body.email === "string" ? body.email : "",
        typeof body.password === "string" ? body.password : "",
      );
      return c.json({ ok: true });
    });
  });

  app.post("/admin/users/role", async (c) => {
    if (!enabled(deps)) return c.notFound();
    const guard = await requireAdmin(c, deps);
    if ("response" in guard) return guard.response;
    return handle(c, async () => {
      const body = await readJson(c);
      const role = readRole(body.role);
      if (!role) throw new AppError("角色不合法。", 400, "invalid_role");
      await deps.accounts.setRole(typeof body.email === "string" ? body.email : "", role);
      return c.json({ ok: true });
    });
  });

  app.post("/admin/users/remove", async (c) => {
    if (!enabled(deps)) return c.notFound();
    const guard = await requireAdmin(c, deps);
    if ("response" in guard) return guard.response;
    return handle(c, async () => {
      const body = await readJson(c);
      const email = typeof body.email === "string" ? body.email : "";
      if (email.trim().toLowerCase() === guard.account.email) {
        throw new AppError("不能删除当前登录的账号。", 400, "self_remove");
      }
      await deps.accounts.remove(email);
      return c.json({ ok: true });
    });
  });
}

/** 读取角色字段，只认 `admin` / `user`，其余返回 undefined。 */
function readRole(value: unknown): AdminRole | undefined {
  return value === "admin" || value === "user" ? value : undefined;
}

/** 后台页面的内联样式，登录页与列表页共用。 */
const ADMIN_STYLE = [
  ":root{color-scheme:light}",
  "*{box-sizing:border-box}",
  "body{margin:0;font:15px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1f2328;background:#f5f6f8}",
  "header{background:#fff;border-bottom:1px solid #e6e8eb;padding:16px 24px}",
  ".head-row{display:flex;align-items:flex-start;gap:16px}",
  ".head-row h1{margin:0;font-size:17px}",
  ".head-row .sub{color:#6b7280;font-size:13px;margin-top:2px}",
  ".who{margin-left:auto;display:flex;align-items:center;gap:12px}",
  ".who .email{font-size:13px;color:#4b5563;word-break:break-all}",
  "nav.tabs{display:flex;gap:6px;margin-top:14px}",
  "nav.tabs .tab{padding:6px 14px;border:1px solid transparent;border-radius:8px;background:transparent;color:#4b5563}",
  "nav.tabs .tab.active{background:#eef2f7;border-color:#dbe2ea;color:#1f2328;font-weight:600}",
  "main{max-width:960px;margin:0 auto;padding:20px 24px 64px}",
  ".toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:#fff;border:1px solid #e6e8eb;border-radius:12px;padding:12px 14px;margin-bottom:16px}",
  ".toolbar label{display:flex;align-items:center;gap:6px;font-size:13px;color:#4b5563}",
  "select,input[type=date],input[type=text],input[type=password],input[type=email]{font:inherit;font-size:13px;padding:6px 8px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#1f2328}",
  "button{font:inherit;font-size:13px;padding:7px 14px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#1f2328;cursor:pointer}",
  "button:hover{background:#f3f4f6}",
  "button.primary{background:#1f6feb;border-color:#1f6feb;color:#fff}",
  "button.primary:hover{background:#1a5fd0}",
  "button.danger{color:#c0392b;border-color:#f0c9c3}",
  "button.danger:hover{background:#fdeaea}",
  ".spacer{flex:1}",
  ".count{font-size:13px;color:#6b7280}",
  ".card{background:#fff;border:1px solid #e6e8eb;border-radius:12px;padding:14px 16px;margin-bottom:12px}",
  ".card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}",
  ".badge{font-size:12px;padding:2px 9px;border-radius:999px;font-weight:600;white-space:nowrap}",
  ".badge.feature{background:#e7f0ff;color:#1f6feb}",
  ".badge.bug{background:#fdeaea;color:#c0392b}",
  ".badge.other{background:#eef0f3;color:#4b5563}",
  ".badge.role-admin{background:#e7f0ff;color:#1f6feb}",
  ".badge.role-user{background:#eef0f3;color:#4b5563}",
  ".time{font-size:12px;color:#6b7280}",
  ".user{font-size:12px;color:#9aa1ab;word-break:break-all}",
  ".content{white-space:pre-wrap;word-break:break-word;margin:0 0 8px}",
  ".contact{font-size:13px;color:#4b5563}",
  ".thumbs{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}",
  ".thumbs a{display:block;width:96px;height:96px;border:1px solid #e6e8eb;border-radius:8px;overflow:hidden;background:#fafafa}",
  ".thumbs img{width:100%;height:100%;object-fit:cover;display:block}",
  ".empty,.notice{color:#6b7280;text-align:center;padding:48px 0}",
  ".login-wrap{max-width:360px;margin:12vh auto 0;background:#fff;border:1px solid #e6e8eb;border-radius:14px;padding:28px}",
  ".login-wrap h2{margin:0 0 6px;font-size:17px}",
  ".login-wrap .muted{color:#6b7280;font-size:13px;margin:0 0 16px}",
  ".login-wrap input{width:100%;margin-bottom:12px}",
  ".login-wrap button{width:100%;justify-content:center}",
  ".error{color:#c0392b;font-size:13px;margin:0 0 12px}",
  ".muted{color:#6b7280;font-size:13px}",
  ".form-card h3{margin:0 0 12px;font-size:15px}",
  ".form-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}",
  ".form-row input[type=email]{flex:1 1 200px}",
  ".form-row input[type=password]{flex:1 1 200px}",
  ".form-row input[type=text]{flex:1 1 140px}",
  ".user-table{width:100%;border-collapse:collapse}",
  ".user-table th{text-align:left;font-size:12px;color:#6b7280;font-weight:600;padding:6px 8px;border-bottom:1px solid #e6e8eb}",
  ".user-table td{padding:10px 8px;border-bottom:1px solid #f0f2f5;vertical-align:middle;font-size:13px}",
  ".user-table tr:last-child td{border-bottom:0}",
  ".actions{display:flex;gap:6px;flex-wrap:wrap}",
  ".actions button{padding:4px 10px;font-size:12px}",
].join("\n");

/** 拼一个自包含 HTML 文档（内联样式，可选内联脚本），登录页与列表页共用骨架。 */
function documentHtml(title: string, body: string, script?: string): string {
  const parts = [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width,initial-scale=1" />',
    `<title>${title}</title>`,
    "<style>",
    ADMIN_STYLE,
    "</style>",
    "</head>",
    "<body>",
    body,
  ];
  if (script !== undefined) parts.push("<script>", script, "</script>");
  parts.push("</body>", "</html>");
  return parts.join("\n");
}

/** 未登录时展示的登录页；`showError` 为真时提示邮箱或密码不正确。 */
export function renderLoginPage(showError = false): string {
  const body = [
    "<header>",
    "<h1>意见反馈管理后台</h1>",
    '<div class="sub">请使用邮箱登录</div>',
    "</header>",
    "<main>",
    '<form class="login-wrap" method="post" action="/admin/login">',
    "<h2>登录</h2>",
    '<p class="muted">输入你的邮箱与密码以查看反馈。</p>',
    '<input type="email" name="email" placeholder="邮箱" autocomplete="email" autofocus required />',
    '<input type="password" name="password" placeholder="密码" autocomplete="current-password" required />',
    showError ? '<p class="error">邮箱或密码不正确。</p>' : "",
    '<button class="primary" type="submit">登录</button>',
    "</form>",
    "</main>",
  ].join("\n");
  return documentHtml("登录 · 意见反馈管理后台", body);
}

/**
 * 登录后的后台页。
 *
 * 自包含（内联样式 + 原生 JS），不引入任何外部资源；反馈正文一律用 `textContent`
 * 写入 DOM，避免用户提交的内容被当作 HTML 执行。会话靠 Cookie 携带，前端不接触凭据。
 * 「账号管理」页签只对管理员渲染。
 */
export function renderAdminPage(account: {
  email: string;
  name?: string;
  role: AdminRole;
}): string {
  const sub = account.name ? `${account.name} · ${account.email}` : account.email;
  const accountsTab =
    account.role === "admin" ? '<button class="tab" data-tab="accounts">账号管理</button>' : "";
  const body = [
    "<header>",
    '<div class="head-row">',
    "<div>",
    "<h1>意见反馈管理后台</h1>",
    `<div class="sub">登录账号：${escapeHtml(sub)}</div>`,
    "</div>",
    '<div class="who"><button id="logout">退出登录</button></div>',
    "</div>",
    '<nav class="tabs" id="tabs">',
    '<button class="tab active" data-tab="feedback">反馈列表</button>',
    accountsTab,
    "</nav>",
    "</header>",
    '<main><div id="root"></div></main>',
  ].join("\n");
  return documentHtml("意见反馈 · 管理后台", body, pageScript(account.role));
}

/** 转义会拼进 HTML 的属性/文本（仅用于服务端已知值的展示，避免意外破坏结构）。 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 页面脚本。刻意只用单引号字符串拼接、不用模板字符串与 `${}`（`ROLE` 除外），
 * 避免与外层模板冲突，也便于内联进 HTML 时无需转义。
 */
function pageScript(role: AdminRole): string {
  return `
'use strict';
var ROLE = '${role}';
var LABELS = { feature: '功能建议', bug: '使用异常', other: '其他' };
var root = document.getElementById('root');
var state = { tab: 'feedback', items: [], category: '', from: '', to: '', users: [] };

function h(tag, props, children) {
  var node = document.createElement(tag);
  props = props || {};
  Object.keys(props).forEach(function (key) {
    var value = props[key];
    if (value == null) return;
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  });
  (children || []).forEach(function (child) {
    if (child == null) return;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  });
  return node;
}

function clear() { while (root.firstChild) root.removeChild(root.firstChild); }
function toast(message) { window.alert(message); }
function valueOf(id) { var el = document.getElementById(id); return el ? el.value : ''; }
function setValue(id, value) { var el = document.getElementById(id); if (el) el.value = value; }
function message(text) { var el = document.getElementById('account-msg'); if (el) el.textContent = text; }
function redirectToLogin() { window.location.href = '/admin/feedback'; }

function api(url, options) {
  options = options || {};
  var init = { method: options.method || 'GET' };
  if (options.body != null) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = options.body;
  }
  return fetch(url, init).then(function (response) {
    return response.json().catch(function () { return {}; }).then(function (body) {
      return { ok: response.ok, status: response.status, body: body || {} };
    });
  });
}

function logout() {
  fetch('/admin/logout', { method: 'POST' }).then(redirectToLogin).catch(redirectToLogin);
}

/* ---- 反馈列表 ---- */

function query() {
  var parts = [];
  if (state.category) parts.push('category=' + encodeURIComponent(state.category));
  if (state.from) parts.push('from=' + encodeURIComponent(state.from));
  if (state.to) parts.push('to=' + encodeURIComponent(state.to));
  return parts.length ? '?' + parts.join('&') : '';
}

function renderNotice(message) { clear(); root.appendChild(h('div', { class: 'notice', text: message })); }

function renderFeedback() {
  var category = h('select', { onchange: function () { state.category = category.value; load(); } }, [
    h('option', { value: '', text: '全部类型' }),
    h('option', { value: 'feature', text: '功能建议' }),
    h('option', { value: 'bug', text: '使用异常' }),
    h('option', { value: 'other', text: '其他' })
  ]);
  category.value = state.category;
  var from = h('input', { type: 'date', value: state.from, onchange: function () { state.from = from.value; load(); } });
  var to = h('input', { type: 'date', value: state.to, onchange: function () { state.to = to.value; load(); } });
  var count = h('span', { class: 'count', id: 'count', text: '' });
  var toolbar = h('div', { class: 'toolbar' }, [
    h('label', null, ['类型', category]),
    h('label', null, ['从', from]),
    h('label', null, ['到', to]),
    h('button', { text: '刷新', onclick: load }),
    h('span', { class: 'spacer' }),
    count,
    h('button', { text: '导出 CSV', onclick: function () { download('csv'); } }),
    h('button', { text: '导出 JSON', onclick: function () { download('json'); } })
  ]);
  var list = h('div', { id: 'list' });
  clear();
  root.appendChild(toolbar);
  root.appendChild(list);
}

function load() {
  var count = document.getElementById('count');
  if (count) count.textContent = '加载中…';
  fetch('/admin/feedback.json' + query())
    .then(function (response) {
      if (response.status === 404) { renderNotice('后台未启用：部署时未配置初始管理员账号。'); return null; }
      if (response.status === 401) { redirectToLogin(); return null; }
      if (!response.ok) { renderNotice('加载失败（HTTP ' + response.status + '）。'); return null; }
      return response.json();
    })
    .then(function (data) {
      if (!data) return;
      state.items = data.items || [];
      renderList();
    })
    .catch(function () { renderNotice('网络错误，请稍后重试。'); });
}

function renderList() {
  var list = document.getElementById('list');
  var count = document.getElementById('count');
  if (count) count.textContent = '共 ' + state.items.length + ' 条';
  if (!list) return;
  list.textContent = '';
  if (!state.items.length) {
    list.appendChild(h('div', { class: 'empty', text: '没有符合条件的反馈。' }));
    return;
  }
  state.items.forEach(function (item) { list.appendChild(renderItem(item)); });
}

function renderItem(item) {
  var head = h('div', { class: 'card-head' }, [
    h('span', { class: 'badge ' + item.category, text: LABELS[item.category] || item.category }),
    h('span', { class: 'time', text: formatTime(item.created_at) }),
    h('span', { class: 'user', text: item.user_id || '' })
  ]);
  var card = h('div', { class: 'card' }, [head, h('p', { class: 'content', text: item.content || '' })]);
  if (item.contact) card.appendChild(h('div', { class: 'contact', text: '联系方式：' + item.contact }));
  var urls = item.imageUrls || [];
  if (urls.length) {
    var thumbs = h('div', { class: 'thumbs' }, urls.map(function (url) {
      var img = h('img', { src: url, alt: '反馈附图', loading: 'lazy' });
      return h('a', { href: url, target: '_blank', rel: 'noreferrer' }, [img]);
    }));
    card.appendChild(thumbs);
  }
  return card;
}

function formatTime(value) {
  var date = new Date(value);
  if (isNaN(date.getTime())) return String(value || '');
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
    pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function download(format) {
  fetch('/admin/feedback.' + format + query())
    .then(function (response) {
      if (response.status === 401) { redirectToLogin(); return null; }
      if (!response.ok) { toast('导出失败（HTTP ' + response.status + '）。'); return null; }
      return response.blob();
    })
    .then(function (blob) {
      if (!blob) return;
      var link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'lingwu-feedback-' + new Date().toISOString().slice(0, 10) + '.' + format;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(link.href);
    })
    .catch(function () { toast('导出失败，请稍后重试。'); });
}

/* ---- 账号管理（仅管理员） ---- */

function renderAccounts() {
  var addCard = h('div', { class: 'card form-card' }, [
    h('h3', { text: '添加账号' }),
    h('div', { class: 'form-row' }, [
      h('input', { type: 'email', id: 'new-email', placeholder: '邮箱', autocomplete: 'off' }),
      h('input', { type: 'password', id: 'new-password', placeholder: '初始密码（至少 8 位）', autocomplete: 'new-password' }),
      h('select', { id: 'new-role' }, [
        h('option', { value: 'user', text: '普通用户（仅查看反馈）' }),
        h('option', { value: 'admin', text: '管理员（可管理账号）' })
      ]),
      h('input', { type: 'text', id: 'new-name', placeholder: '昵称（可选）' }),
      h('button', { class: 'primary', text: '添加', onclick: addAccount })
    ]),
    h('p', { class: 'muted', id: 'account-msg', text: '' })
  ]);
  var list = h('div', { id: 'account-list', class: 'card' });
  clear();
  root.appendChild(addCard);
  root.appendChild(list);
}

function loadAccounts() {
  message('加载中…');
  api('/admin/users.json').then(function (res) {
    if (res.status === 401) { redirectToLogin(); return; }
    if (!res.ok) { message(res.body.error || ('加载失败（HTTP ' + res.status + '）。')); return; }
    message('');
    state.users = res.body.items || [];
    renderAccountTable();
  }).catch(function () { message('网络错误，请稍后重试。'); });
}

function renderAccountTable() {
  var box = document.getElementById('account-list');
  if (!box) return;
  box.textContent = '';
  if (!state.users.length) {
    box.appendChild(h('div', { class: 'empty', text: '暂无账号。' }));
    return;
  }
  var rows = state.users.map(function (user) {
    var emailCell = h('td', null, [h('div', { text: user.email })]);
    if (user.name) emailCell.appendChild(h('div', { class: 'user', text: user.name }));
    return h('tr', null, [
      emailCell,
      h('td', null, [
        h('span', {
          class: 'badge ' + (user.role === 'admin' ? 'role-admin' : 'role-user'),
          text: user.role === 'admin' ? '管理员' : '普通用户'
        })
      ]),
      h('td', { class: 'time', text: formatTime(user.created_at) }),
      h('td', null, [
        h('div', { class: 'actions' }, [
          h('button', { text: '改密码', onclick: function () { resetPassword(user.email); } }),
          h('button', {
            text: user.role === 'admin' ? '降为用户' : '升为管理员',
            onclick: function () { toggleRole(user); }
          }),
          h('button', { class: 'danger', text: '删除', onclick: function () { removeAccount(user.email); } })
        ])
      ])
    ]);
  });
  var table = h('table', { class: 'user-table' }, [
    h('thead', null, [
      h('tr', null, [
        h('th', { text: '邮箱 / 昵称' }),
        h('th', { text: '角色' }),
        h('th', { text: '创建时间' }),
        h('th', { text: '操作' })
      ])
    ]),
    h('tbody', null, rows)
  ]);
  box.appendChild(table);
}

function addAccount() {
  var email = valueOf('new-email');
  var password = valueOf('new-password');
  var role = valueOf('new-role');
  var name = valueOf('new-name');
  message('');
  api('/admin/users', {
    method: 'POST',
    body: JSON.stringify({ email: email, password: password, role: role, name: name })
  }).then(function (res) {
    if (res.status === 401) { redirectToLogin(); return; }
    if (!res.ok) { message(res.body.error || '添加失败。'); return; }
    setValue('new-email', '');
    setValue('new-password', '');
    setValue('new-name', '');
    message('已添加账号：' + (res.body.account && res.body.account.email ? res.body.account.email : email));
    loadAccounts();
  }).catch(function () { message('网络错误，请稍后重试。'); });
}

function resetPassword(email) {
  var password = window.prompt('为 ' + email + ' 设置新密码（至少 8 位）：');
  if (!password) return;
  api('/admin/users/password', { method: 'POST', body: JSON.stringify({ email: email, password: password }) })
    .then(function (res) {
      if (res.status === 401) { redirectToLogin(); return; }
      if (!res.ok) { toast(res.body.error || '修改失败。'); return; }
      toast('已更新 ' + email + ' 的密码。');
    })
    .catch(function () { toast('网络错误，请稍后重试。'); });
}

function toggleRole(user) {
  var role = user.role === 'admin' ? 'user' : 'admin';
  api('/admin/users/role', { method: 'POST', body: JSON.stringify({ email: user.email, role: role }) })
    .then(function (res) {
      if (res.status === 401) { redirectToLogin(); return; }
      if (!res.ok) { toast(res.body.error || '修改失败。'); return; }
      loadAccounts();
    })
    .catch(function () { toast('网络错误，请稍后重试。'); });
}

function removeAccount(email) {
  if (!window.confirm('确定删除账号 ' + email + ' 吗？此操作不可撤销。')) return;
  api('/admin/users/remove', { method: 'POST', body: JSON.stringify({ email: email }) })
    .then(function (res) {
      if (res.status === 401) { redirectToLogin(); return; }
      if (!res.ok) { toast(res.body.error || '删除失败。'); return; }
      loadAccounts();
    })
    .catch(function () { toast('网络错误，请稍后重试。'); });
}

/* ---- 页签切换 ---- */

function selectTab(tab) {
  state.tab = tab;
  var nav = document.getElementById('tabs');
  if (nav) {
    Array.prototype.forEach.call(nav.querySelectorAll('button'), function (btn) {
      btn.className = btn.getAttribute('data-tab') === tab ? 'tab active' : 'tab';
    });
  }
  if (tab === 'accounts') { renderAccounts(); loadAccounts(); }
  else { renderFeedback(); load(); }
}

function init() {
  var logoutBtn = document.getElementById('logout');
  if (logoutBtn) logoutBtn.addEventListener('click', logout);
  var nav = document.getElementById('tabs');
  if (nav) {
    Array.prototype.forEach.call(nav.querySelectorAll('button'), function (btn) {
      btn.addEventListener('click', function () { selectTab(btn.getAttribute('data-tab')); });
    });
  }
  selectTab('feedback');
}

init();
`;
}
