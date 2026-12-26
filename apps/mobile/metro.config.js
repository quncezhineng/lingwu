const { getDefaultConfig } = require("expo/metro-config");
const config = getDefaultConfig(__dirname);
const http = require("node:http");
const path = require("node:path");

config.watchFolders = [path.resolve(__dirname, "../..")];

// 本地开发时把前端域名（localhost:8081）下的 `/admin/*` 反向代理到本机 API 服务，
// 这样就能直接用 http://localhost:8081/admin/feedback 打开「意见反馈管理后台」。
// 线上保持同样的访问路径：由 render.yaml 把 app.lingwu.xyz/admin/* 反代到 API 域名。
// 目标地址与前端默认后端一致（见 src/api.ts），可用 EXPO_PUBLIC_API_URL 覆盖。
const adminTarget = new URL(process.env.EXPO_PUBLIC_API_URL?.trim() || "http://127.0.0.1:8787");

/** 把 `/admin` 开头的请求原样转发到 API 服务（含方法、请求体、Cookie 与响应头）。 */
function proxyAdmin(req, res) {
  const upstream = http.request(
    {
      hostname: adminTarget.hostname,
      port: adminTarget.port || 80,
      method: req.method,
      path: req.url,
      // 覆盖 Host，避免 API 侧按前端域名构建绝对地址；其余头（含 Cookie/Origin）原样透传。
      headers: { ...req.headers, host: adminTarget.host },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstream.on("error", (error) => {
    res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Admin proxy error: ${error.message}`);
  });
  req.pipe(upstream);
}

/**
 * Expo 开发服务器（@expo/cli）的 CORS 中间件会对请求头 Origin 直接执行 `new URL(origin)`，
 * 当浏览器 / IDE 内置预览发送非法 Origin（例如 "null"、"file://"）时会抛出
 * `TypeError: Invalid URL`，使 http://localhost:8081/admin/feedback 返回 500。
 *
 * 该 CORS 中间件被 prepend 在整个中间件栈的最前面（甚至早于下面 /admin 代理），
 * 因此无法在 enhanceMiddleware 里拦截。这里在 HTTP 服务创建时（最早时机）剔除非法 Origin：
 * 合法 Origin 原样保留，不影响正常的跨域判断与登录。
 */
function stripInvalidOrigin(req) {
  const origin = req.headers?.origin;
  if (typeof origin !== "string" || origin.length === 0) return;
  try {
    new URL(origin);
  } catch {
    delete req.headers.origin;
  }
}

if (!http.createServer.__lingwuPatched) {
  const originalCreateServer = http.createServer;
  const patchedCreateServer = function patchedCreateServer(...args) {
    const handlerIndex = args.findIndex((arg) => typeof arg === "function");
    if (handlerIndex !== -1) {
      const handler = args[handlerIndex];
      args[handlerIndex] = (req, res) => {
        stripInvalidOrigin(req);
        return handler(req, res);
      };
    }
    return originalCreateServer.apply(this, args);
  };
  patchedCreateServer.__lingwuPatched = true;
  http.createServer = patchedCreateServer;
}

const previousEnhance = config.server?.enhanceMiddleware;
config.server = {
  ...config.server,
  enhanceMiddleware: (middleware, server) => {
    const wrapped = previousEnhance ? previousEnhance(middleware, server) : middleware;
    return (req, res, next) => {
      if (req.url && (req.url === "/admin" || req.url.startsWith("/admin/")))
        return proxyAdmin(req, res);
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.setHeader("Surrogate-Control", "no-store");
      return wrapped(req, res, next);
    };
  },
};
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "jose" || moduleName.startsWith("jose/")) {
    return context.resolveRequest(
      { ...context, unstable_conditionNames: ["browser", "require", "import"] },
      moduleName,
      platform,
    );
  }
  return defaultResolveRequest
    ? defaultResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};
module.exports = config;
