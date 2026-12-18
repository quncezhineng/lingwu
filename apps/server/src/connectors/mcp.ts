/** Streamable HTTP MCP. Tokens stay in the request, never in thrown messages. */

import {
  assertPublicUrlLiteral,
  PublicUrlError,
  type Resolver,
  validatePublicUrl,
} from "../../../../packages/integrations/src/public-url.ts";

const PROTOCOL = "2025-03-26";

export type McpAuth = "query" | "bearer" | "header" | "url";

/** `params` 是压缩后的入参签名，`!` 标记必填：`thscode:string!, report:string!`。 */
export type McpTool = { name: string; description: string; params?: string };

export class McpError extends Error {
  constructor(
    message: string,
    readonly code = "upstream",
  ) {
    super(message);
    this.name = "McpError";
  }
}

export type McpFetch = typeof fetch;

/**
 * 抹掉文本里的凭据。**只做脱敏、不做截断**：结果正文可能很长（如公告列式表格），
 * 截断会让 JSON 不完整而无法解析；需要限制长度的调用方（错误提示）自行 `.slice()`。
 */
function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 6) out = out.split(secret).join("***");
  }
  return out.replace(/(token|apikey|api_key|key)=[^&\s"']+/gi, "$1=***");
}

/** 错误提示给模型看即可，控制长度；结果正文用调用方的完整长度。 */
function redactBrief(text: string, secrets: string[]): string {
  return redact(text, secrets).slice(0, 400);
}

export type McpSessionOptions = {
  /** 放开内网目标（ALLOW_PRIVATE_OUTBOUND_URLS），仅供本地开发。 */
  allowPrivate?: boolean;
  /** 用户粘贴的地址要按 DNS 解析结果再校验一次；目录里写死的官方端点只做字面量检查。 */
  verifyDns?: boolean;
  resolve?: Resolver;
  /** `header` 鉴权时 API Key 放在哪个请求头，缺省 `x-api-key`（东方财富妙想用 `em_api_key`）。 */
  headerName?: string;
};

const BLOCKED_ENDPOINT = "连接地址必须是公网 https 地址";

function endpointUrl(
  endpoint: string,
  auth: McpAuth,
  token: string,
  options: McpSessionOptions,
): string {
  let url: URL;
  try {
    url = assertPublicUrlLiteral(endpoint, {
      protocols: ["https:"],
      allowPrivate: options.allowPrivate,
    });
  } catch {
    throw new McpError(BLOCKED_ENDPOINT, "blocked_url");
  }
  if (auth === "query") {
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    url.searchParams.delete("token");
    url.searchParams.set("token", token);
  } else if (auth === "url") {
    if (!url.searchParams.get("key")) throw new McpError("个人 MCP 地址需要带 ?key=");
  } else {
    url.searchParams.delete("token");
    url.searchParams.delete("tavilyApiKey");
    url.searchParams.delete("apiKey");
    url.searchParams.delete("api_key");
  }
  return url.toString();
}

function parseBody(raw: string, contentType: string): Record<string, unknown> | null {
  const text = raw.trim();
  if (!text) return null;
  let blob = text;
  if (
    contentType.includes("text/event-stream") ||
    text.startsWith("data:") ||
    text.startsWith("event:")
  ) {
    blob = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line && line !== "[DONE]")
      .join("\n");
    if (!blob) return null;
  }
  const parsed = JSON.parse(blob) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new McpError("MCP 响应格式不正确");
  return parsed as Record<string, unknown>;
}

/**
 * tools/list 里的 inputSchema 之前被丢掉了，模型只看得到名字和简介，调用时只能猜参数，
 * 上游就会回「Missing required argument: report」。这里把 properties + required 压成一行签名，
 * 让模型在列工具时就知道哪个参数必填。
 */
export function paramSignature(schema: unknown): string {
  if (!schema || typeof schema !== "object") return "";
  const { properties, required } = schema as {
    properties?: unknown;
    required?: unknown;
  };
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return "";
  const need = new Set(
    Array.isArray(required)
      ? required.filter((name): name is string => typeof name === "string")
      : [],
  );
  const parts: string[] = [];
  for (const [name, spec] of Object.entries(properties as Record<string, unknown>)) {
    if (parts.length >= 12) break;
    const type =
      spec && typeof spec === "object" && typeof (spec as { type?: unknown }).type === "string"
        ? String((spec as { type: string }).type)
        : "any";
    parts.push(`${name}:${type}${need.has(name) ? "!" : ""}`);
  }
  return parts.join(", ");
}

export function assertDingUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new McpError("请粘贴完整的 https MCP 地址");
  }
  if (
    url.protocol !== "https:" ||
    !url.pathname.startsWith("/server/") ||
    !url.searchParams.get("key")
  )
    throw new McpError("请从钉钉 MCP 市场复制完整的个人地址，路径以 /server/ 开头，并包含 ?key=");
  return url.toString();
}

export async function mcpSession(
  endpoint: string,
  token: string,
  auth: McpAuth,
  fetcher: McpFetch = fetch,
  options: McpSessionOptions = {},
): Promise<{
  tools: () => Promise<McpTool[]>;
  /** 调用工具；`maxChars` 用于放宽结果长度上限（如公告列式表格会被截断成无效 JSON）。 */
  call: (
    name: string,
    args: Record<string, unknown>,
    options?: { maxChars?: number },
  ) => Promise<string>;
}> {
  const url = endpointUrl(endpoint, auth, token, options);
  if (options.verifyDns) {
    try {
      await validatePublicUrl(url, {
        protocols: ["https:"],
        allowPrivate: options.allowPrivate,
        resolve: options.resolve,
      });
    } catch (error) {
      if (error instanceof PublicUrlError && error.code === "DNS_UNAVAILABLE")
        throw new McpError("MCP 地址无法解析", "network");
      throw new McpError(BLOCKED_ENDPOINT, "blocked_url");
    }
  }
  const secrets = [token, url];
  let sessionId = "";
  let nextId = 0;
  const headers = (): Record<string, string> => {
    const value: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL,
    };
    if (sessionId) value["Mcp-Session-Id"] = sessionId;
    if (auth === "bearer" && token) value.Authorization = `Bearer ${token}`;
    if (auth === "header" && token) value[options.headerName ?? "x-api-key"] = token;
    return value;
  };
  const post = async (payload: unknown): Promise<Record<string, unknown> | null> => {
    let response: Response;
    try {
      response = await fetcher(url, {
        method: "POST",
        headers: headers(),
        body: payload === undefined ? undefined : JSON.stringify(payload),
        redirect: "manual",
      });
    } catch {
      throw new McpError("MCP 网络请求失败", "network");
    }
    if (response.status >= 300 && response.status < 400)
      throw new McpError("MCP 拒绝跳转到其他地址", "network");
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const raw = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = parseBody(raw, response.headers.get("content-type") ?? "");
    } catch {
      if (response.status >= 400) throw new McpError(redactBrief(raw || "凭证被拒绝", secrets));
      throw new McpError("MCP 响应不是 JSON");
    }
    if (response.status >= 400) {
      const message =
        typeof parsed?.error === "string"
          ? parsed.error
          : parsed?.error && typeof parsed.error === "object"
            ? String((parsed.error as { message?: string }).message ?? "凭证被拒绝")
            : raw || "凭证被拒绝";
      throw new McpError(
        redactBrief(message, secrets),
        response.status === 401 ? "invalid_token" : "upstream",
      );
    }
    return parsed;
  };
  const rpc = async (method: string, params: Record<string, unknown>) => {
    nextId += 1;
    const parsed = await post({ jsonrpc: "2.0", id: nextId, method, params });
    if (!parsed) throw new McpError("MCP 响应为空");
    if (parsed.error) {
      const message =
        typeof parsed.error === "string"
          ? parsed.error
          : String((parsed.error as { message?: string }).message ?? "MCP 调用失败");
      throw new McpError(redact(message, secrets));
    }
    const result = parsed.result;
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new McpError("MCP 响应缺少 result");
    return result as Record<string, unknown>;
  };
  await rpc("initialize", {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: "lingwu", version: "1" },
  });
  await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  return {
    tools: async () => {
      const result = await rpc("tools/list", {});
      const batch = Array.isArray(result.tools) ? result.tools : [];
      return batch
        .filter(
          (item): item is { name?: string; description?: string; inputSchema?: unknown } =>
            !!item && typeof item === "object",
        )
        .map((item) => {
          const params = paramSignature(item.inputSchema);
          return {
            name: String(item.name ?? "").slice(0, 80),
            description: String(item.description ?? "").slice(0, 240),
            ...(params ? { params } : {}),
          };
        })
        .filter((item) => item.name)
        .slice(0, 24);
    },
    call: async (name, args, callOptions) => {
      const result = await rpc("tools/call", { name, arguments: args });
      if (result.isError) throw new McpError(redactBrief(contentText(result), secrets));
      return redact(contentText(result), secrets).slice(0, callOptions?.maxChars ?? 6000);
    },
  };
}

function contentText(result: Record<string, unknown>): string {
  const content = result.content;
  if (!Array.isArray(content)) return JSON.stringify(result).slice(0, 4000);
  const parts = content.map((item) => {
    if (typeof item === "string") return item;
    if (item && typeof item === "object" && "text" in item) return String(item.text ?? "");
    return "";
  });
  const text = parts.filter(Boolean).join("\n").trim();
  return text || JSON.stringify(result).slice(0, 4000);
}
