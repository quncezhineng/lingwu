import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import {
  capturePdfDownload,
  MAX_DOWNLOAD_BYTES,
  type PdfDownload,
  readDownloadFailures,
} from "./downloads.ts";
import { WorkerError } from "./errors.ts";
import { validatePublicUrl } from "./network.ts";
import { startEgressProxy } from "./proxy.ts";

export interface Session {
  id: string;
  title: string;
  url: string;
  status: "active" | "closed" | "error";
  updatedAt: string;
}
type Running = {
  context: BrowserContext;
  page: Page;
  touched: number;
  pending: Set<Promise<void>>;
  downloadError?: boolean;
};
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * 磁盘写满时按数量回收配置目录后保留的会话数上限。必须远小于 maxProfiles：
 * 启动时若会话数本就 ≤ maxProfiles，按上限淘汰一个目录都不会删，回收等于空操作，
 * 磁盘依旧满、恢复重试照样抛 ENOSPC。
 */
export const EMERGENCY_KEEP_PROFILES = 4;

export function validateSessionId(id: unknown): string {
  if (typeof id !== "string" || !SESSION_ID.test(id))
    throw new WorkerError("INVALID_SESSION", "A valid UUID session ID is required.");
  return id.toLowerCase();
}

function isEnospc(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as { code?: unknown }).code === "ENOSPC"
  );
}

/**
 * 选择淘汰的已保存配置：优先淘汰非运行中的配置，其次按最近活跃时间淘汰最旧
 * 的那个。仅当所有配置都在运行时，才允许淘汰最旧的运行中配置。
 */
export function selectEvictionVictim(
  sessions: Map<string, Session>,
  running: ReadonlyMap<string, unknown>,
): string | undefined {
  let victim: string | undefined;
  let score = Number.POSITIVE_INFINITY;
  for (const [id, session] of sessions) {
    const parsed = Date.parse(session.updatedAt);
    const activity = Number.isNaN(parsed) ? 0 : parsed;
    const candidate = (running.has(id) ? 1_000_000_000_000 : 0) + activity;
    if (candidate < score) {
      victim = id;
      score = candidate;
    }
  }
  return victim;
}

/**
 * 磁盘满时的应急空间回收：仅在 ENOSPC 时调用，只做删除操作。
 * 依次清理：半成品 .tmp 传输文件 → 每个会话多余的下载 PDF → 超过保留上限的
 * 最旧配置目录。
 */
export async function reclaimSessionSpace(dataDir: string, keepSessions = 16) {
  const sessionNames = (await readdir(dataDir)).filter((name) => SESSION_ID.test(name));
  const pruneTempFiles = async (folder: string) => {
    for (const file of await readdir(folder).catch(() => []))
      if (file.endsWith(".tmp")) await rm(join(folder, file), { force: true });
  };
  // 半成品传输日志与元数据永远不会成为已发布数据，始终删除。
  await Promise.all(
    sessionNames.map(async (id) => {
      const folder = join(dataDir, id);
      await pruneTempFiles(join(folder, "downloads"));
      await pruneTempFiles(join(folder, "download-outcomes"));
    }),
  );
  // 每个会话仅保留最新的几个已导入 PDF，为容量挤出一档安全空间。
  await Promise.all(
    sessionNames.map(async (id) => {
      const folder = join(dataDir, id, "downloads");
      const pdfs = (await readdir(folder).catch(() => [])).filter((file) => file.endsWith(".pdf"));
      pdfs.sort();
      for (const pdf of pdfs.slice(0, Math.max(0, pdfs.length - 4))) {
        await rm(join(folder, pdf), { force: true });
        await rm(join(folder, pdf.slice(0, -4).concat(".json")), { force: true });
      }
    }),
  );
  // 配置目录是最大的空间消耗者，删除超过保留上限的最旧配置。
  const dated = await Promise.all(
    sessionNames.map(async (id) => {
      const updatedAt = await readFile(join(dataDir, id, "session.json"), "utf8")
        .then((raw) => {
          const parsed: unknown = JSON.parse(raw);
          if (typeof parsed !== "object" || parsed === null) return "";
          const value = (parsed as { updatedAt?: unknown }).updatedAt;
          return typeof value === "string" ? value : "";
        })
        .catch(() => "");
      return { id, updatedAt };
    }),
  );
  dated.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  for (const { id } of dated.slice(0, Math.max(0, dated.length - keepSessions)))
    await rm(join(dataDir, id), { recursive: true, force: true });
}

export async function createBrowserManager(
  options: {
    dataDir: string;
    maxSessions?: number;
    maxProfiles?: number;
    idleTimeoutMs?: number;
  },
  createProxy = startEgressProxy,
) {
  const { dataDir, maxSessions = 3, maxProfiles = 20, idleTimeoutMs = 30 * 60_000 } = options;
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const sessions = new Map<string, Session>();
  const running = new Map<string, Running>();
  const queues = new Map<string, Promise<unknown>>();
  const proxy = await createProxy();
  const restoreSessions = async () => {
    for (const id of await readdir(dataDir)) {
      if (!SESSION_ID.test(id)) continue;
      try {
        const stored = JSON.parse(
          await readFile(join(dataDir, id, "session.json"), "utf8"),
        ) as Session;
        sessions.set(id, { ...stored, id, status: "closed" });
      } catch {
        /* An incomplete first launch has no session metadata to restore. */
      }
      if (sessions.has(id)) await readDownloadFailures(join(dataDir, id), true);
    }
  };
  try {
    await restoreSessions();
  } catch (error) {
    // 磁盘写满时绝不能让 worker 陷入反复崩溃的循环：先回收空间再重试恢复。
    if (!isEnospc(error)) throw error;
    // 第一档：清理半成品、修剪旧 PDF，并把配置目录淘汰到远低于上限的数量
    // （此前沿用 maxProfiles，会话数本就 ≤ 上限时一个目录都不会删，回收空转）。
    await reclaimSessionSpace(dataDir, Math.min(maxProfiles, EMERGENCY_KEEP_PROFILES));
    try {
      await restoreSessions();
    } catch (retryError) {
      if (!isEnospc(retryError)) throw retryError;
      // 第二档：第一档释放的仍不够（例如少数超大配置）时，丢弃全部已保存配置做
      // 最后一次抢救——用户需重新登录网站，但远好过 worker 启动即崩。
      await reclaimSessionSpace(dataDir, 0);
      await restoreSessions();
    }
  }
  const directory = (id: string) => join(dataDir, validateSessionId(id));
  async function persist(session: Session) {
    const path = join(directory(session.id), "session.json");
    await writeFile(`${path}.tmp`, JSON.stringify(session), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }
  async function serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = queues.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    queues.set(id, next);
    try {
      return await next;
    } finally {
      if (queues.get(id) === next) queues.delete(id);
    }
  }
  function active(id: string) {
    const value = running.get(id);
    if (!value || value.page.isClosed())
      throw new WorkerError(
        "SESSION_CLOSED",
        "Open this browser session before using its console.",
        409,
      );
    value.touched = Date.now();
    return value;
  }
  async function refresh(id: string) {
    const instance = active(id);
    if (instance.page.url() !== "about:blank") await validatePublicUrl(instance.page.url());
    const session: Session = {
      id,
      title: (await instance.page.title()).slice(0, 300),
      url: instance.page.url(),
      status: "active",
      updatedAt: new Date().toISOString(),
    };
    sessions.set(id, session);
    await persist(session);
    return session;
  }
  async function downloads(id: string): Promise<PdfDownload[]> {
    if (!sessions.has(id))
      throw new WorkerError("SESSION_NOT_FOUND", "Browser session not found.", 404);
    const folder = join(directory(id), "downloads");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const list: PdfDownload[] = [];
    for (const name of await readdir(folder)) {
      if (!name.endsWith(".json")) continue;
      const item = JSON.parse(await readFile(join(folder, name), "utf8")) as PdfDownload;
      list.push(item);
    }
    return list;
  }
  async function navigate(id: string, url: string) {
    const target = await validatePublicUrl(url);
    const { page } = active(id);
    try {
      await page.goto(target.url.href, { waitUntil: "domcontentloaded", timeout: 20_000 });
      // Chromium can follow redirects outside Playwright's initial route hook.
      // The proxy blocks those sockets, but its 403 is still an HTTP response:
      // validate the final location so the API does not report it as success.
      await validatePublicUrl(page.url());
    } catch (error) {
      if (error instanceof WorkerError && error.code === "BLOCKED_URL") {
        await page.goto("about:blank", { timeout: 5000 });
      }
      // A successful attachment intentionally aborts page navigation.
      if (!(error instanceof Error && /Download is starting/.test(error.message))) {
        throw new WorkerError(
          "NAVIGATION_FAILED",
          "The page could not be loaded. It may be unreachable or contain a blocked destination.",
          502,
        );
      }
    }
    return refresh(id);
  }
  async function closeSession(id: string) {
    const instance = running.get(id);
    const stored = sessions.get(id);
    if (!stored) throw new WorkerError("SESSION_NOT_FOUND", "Browser session not found.", 404);
    if (instance) {
      try {
        await instance.context.storageState({ path: join(directory(id), "storage.json") });
      } catch {
        // Cookie persistence is best-effort during teardown. A crashed or
        // unreachable browser must still release its context and session slot.
      }
      await instance.context.close().catch(() => {});
      await Promise.allSettled(instance.pending);
      running.delete(id);
    }
    const result: Session = { ...stored, status: "closed", updatedAt: new Date().toISOString() };
    sessions.set(id, result);
    await persist(result);
    return result;
  }
  async function createSession(id: string, url: string) {
    await validatePublicUrl(url);
    if (running.has(id)) return navigate(id, url);
    if (running.size >= maxSessions)
      throw new WorkerError(
        "SESSION_LIMIT",
        `Close an active session before opening another (limit ${maxSessions}).`,
        409,
      );
    if (!sessions.has(id) && sessions.size >= maxProfiles) {
      // 达到配置上限时不再拒绝新用户：淘汰最近最少使用的已保存配置，让磁盘
      // 占用始终有界，避免配置目录无限增长把持久盘写满。
      const victim = selectEvictionVictim(sessions, running);
      if (victim) {
        const instance = running.get(victim);
        if (instance) {
          await instance.context.close().catch(() => {});
          await Promise.allSettled(instance.pending);
          running.delete(victim);
        }
        sessions.delete(victim);
        await rm(directory(victim), { recursive: true, force: true });
      }
      if (!sessions.has(id) && sessions.size >= maxProfiles)
        throw new WorkerError(
          "PROFILE_LIMIT",
          `The worker has reached its ${maxProfiles} saved-profile limit.`,
          409,
        );
    }
    const previous = sessions.get(id);
    const profileDir = join(directory(id), "profile");
    const tempDirectory = join("/tmp", `lingwu-downloads-${id}`);
    await mkdir(profileDir, { recursive: true, mode: 0o700 });
    await mkdir(tempDirectory, { recursive: true, mode: 0o700 });
    let context: BrowserContext;
    try {
      const { chromium } = await import("playwright");
      context = await chromium.launchPersistentContext(profileDir, {
        // Chromium does not need the worker API credential in its environment.
        env: {
          HOME: process.env.HOME ?? "/tmp",
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          LANG: "C.UTF-8",
        },
        headless: true,
        viewport: { width: 1280, height: 800 },
        proxy: { server: proxy.url, bypass: "<-loopback>" },
        serviceWorkers: "block",
        acceptDownloads: true,
        downloadsPath: tempDirectory,
        timeout: 25_000,
        args: [
          // 禁用 Chromium 磁盘缓存：持久化配置目录的体积主要是缓存造成的，
          // 关闭后可让单个配置保持在几十 MB 以内，大幅缓解持久盘容量压力。
          "--disk-cache-size=1",
          "--disable-quic",
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          "--disable-extensions",
          "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        ],
      });
    } catch {
      if (!previous) await rm(directory(id), { recursive: true, force: true });
      await rm(tempDirectory, { recursive: true, force: true });
      throw new WorkerError(
        "BROWSER_UNAVAILABLE",
        "Chromium could not start. Rebuild the browser-worker image and check its resource limits.",
        503,
      );
    }
    try {
      const statePath = join(directory(id), "storage.json");
      try {
        const state = JSON.parse(await readFile(statePath, "utf8")) as Awaited<
          ReturnType<BrowserContext["storageState"]>
        >;
        await context.addCookies(state.cookies);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
      await context.route("**/*", async (route) => {
        try {
          await validatePublicUrl(route.request().url());
          await route.continue();
        } catch {
          await route.abort("blockedbyclient").catch(() => {});
        }
      });
      await context.routeWebSocket("**/*", (socket) => socket.close());
      for (const old of context.pages()) await old.close();
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const instance: Running = { context, page, touched: Date.now(), pending: new Set() };
      running.set(id, instance);
      context.on("page", (popup) => {
        void popup.close();
      });
      page.on("dialog", (dialog) => {
        void dialog.dismiss();
      });
      page.on("download", (download) => {
        const pending = downloads(id).then((saved) =>
          capturePdfDownload({
            directory: directory(id),
            tempDirectory,
            download,
            limitReached: saved.length + instance.pending.size > 20,
          }),
        );
        instance.pending.add(pending);
        void pending.then(
          () => instance.pending.delete(pending),
          () => {
            instance.downloadError = true;
            instance.pending.delete(pending);
          },
        );
      });
      const initial: Session = {
        id,
        title: previous?.title ?? "New session",
        url,
        status: "active",
        updatedAt: new Date().toISOString(),
      };
      sessions.set(id, initial);
      await persist(initial);
      return await navigate(id, url);
    } catch (error) {
      await context.close().catch(() => {});
      await Promise.allSettled(running.get(id)?.pending ?? []);
      running.delete(id);
      if (previous) {
        const failed: Session = {
          ...previous,
          url,
          status: "error",
          updatedAt: new Date().toISOString(),
        };
        sessions.set(id, failed);
        await persist(failed);
      } else {
        sessions.delete(id);
        await rm(directory(id), { recursive: true, force: true });
      }
      await rm(tempDirectory, { recursive: true, force: true });
      throw error;
    }
  }
  // 类型断言：DOM lib 把全局 setInterval 的返回推断为 number，Node 运行时实为带 unref 的 Timeout。
  const sweeper = setInterval(() => {
    for (const [id, instance] of running)
      if (Date.now() - instance.touched > idleTimeoutMs) {
        void serial(id, () => closeSession(id)).catch(() => {});
      }
  }, 60_000) as unknown as NodeJS.Timeout;
  sweeper.unref();
  return {
    list: () => [...sessions.values()],
    create: (id: string, url: string) =>
      serial("create", () => serial(id, () => createSession(id, url))),
    navigate: (id: string, url: string) => serial(id, () => navigate(id, url)),
    closeSession: (id: string) => serial(id, () => closeSession(id)),
    screenshot: (id: string) =>
      serial(id, () => active(id).page.screenshot({ type: "png", timeout: 10_000 })),
    read: (id: string) =>
      serial(id, async () => {
        const { page } = active(id);
        await validatePublicUrl(page.url());
        // Evaluation is fixed by the worker; callers cannot inject JavaScript.
        const result = await page.evaluate(() => {
          const text = document.body?.innerText ?? "";
          return {
            url: location.href,
            title: document.title.slice(0, 300),
            text: text.slice(0, 100_000),
            truncated: text.length > 100_000,
          };
        });
        await validatePublicUrl(result.url);
        const session: Session = {
          id,
          url: result.url,
          title: result.title,
          status: "active",
          updatedAt: new Date().toISOString(),
        };
        sessions.set(id, session);
        await persist(session);
        return result;
      }),
    input: (id: string, input: Record<string, unknown>) =>
      serial(id, async () => {
        const { page } = active(id);
        const { type, x, y, key, text, deltaY } = input;
        if (
          type === "click" &&
          typeof x === "number" &&
          typeof y === "number" &&
          Number.isFinite(x) &&
          Number.isFinite(y) &&
          x >= 0 &&
          x < 1280 &&
          y >= 0 &&
          y < 800
        )
          await page.mouse.click(x, y);
        else if (type === "text" && typeof text === "string" && text.length <= 10_000)
          await page.keyboard.insertText(text);
        else if (
          type === "key" &&
          typeof key === "string" &&
          /^(Enter|Tab|Escape|Backspace|Delete|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Control\+a|Meta\+a|Shift\+Tab)$/.test(
            key,
          )
        )
          await page.keyboard.press(key);
        else if (
          type === "scroll" &&
          typeof deltaY === "number" &&
          Number.isFinite(deltaY) &&
          Math.abs(deltaY) <= 5000
        )
          await page.mouse.wheel(0, deltaY);
        else throw new WorkerError("INVALID_INPUT", "Unsupported browser input or coordinates.");
        return refresh(id);
      }),
    downloads: async (id: string) => {
      const saved = await downloads(id);
      if (running.get(id)?.downloadError)
        throw new WorkerError(
          "DOWNLOAD_STORE_FAILED",
          "A download outcome could not be saved. Check worker storage and try again.",
          500,
        );
      return { downloads: saved, failures: await readDownloadFailures(directory(id)) };
    },
    download: async (id: string, downloadId: string) => {
      validateSessionId(downloadId);
      const metadata = (await downloads(id)).find((item) => item.id === downloadId);
      if (!metadata) throw new WorkerError("DOWNLOAD_NOT_FOUND", "PDF download not found.", 404);
      const path = join(directory(id), "downloads", `${downloadId}.pdf`);
      const info = await stat(path);
      if (info.size > MAX_DOWNLOAD_BYTES)
        throw new WorkerError("DOWNLOAD_TOO_LARGE", "The PDF exceeds 10 MiB.", 413);
      return { metadata, bytes: await readFile(path) };
    },
    close: async () => {
      clearInterval(sweeper);
      await Promise.allSettled([...queues.values()]);
      await Promise.allSettled([...running.keys()].map(closeSession));
      await proxy.close();
    },
  };
}
