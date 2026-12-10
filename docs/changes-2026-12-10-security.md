# 2026-12-10 安全加固变更说明

上海时间 2026-12-10。基于 `multi-agnet`（`2a0ec6f`），修复代码与架构评审里高优先级的三条安全问题：登录限流取到的 IP 可以伪造（H1）、分享表对匿名用户全量可读（H2）、服务端代用户请求的地址没有内网拦截（H3）。

## 1. 客户端 IP 只在声明了代理时才读代理头（H1）

### 问题

[app.ts](../apps/server/src/app.ts) 的登录限流自己实现了一份取 IP 逻辑：没开 `TRUST_PROXY` 时仍然直接读客户端自带的 `X-Real-IP`。每次请求换一个 `X-Real-IP` 就能拿到新的限流桶，按 IP 的登录限流（30 次/分钟）形同虚设。审计日志里的 IP 也来自同一个函数。

### 改法

- [rate-limit.ts](../apps/server/src/rate-limit.ts) 成为取 IP 的唯一入口：`clientKey(c, trustProxy)` 给限流分桶，`clientIp(c, trustProxy)` 给审计日志。全局限流、登录限流、审计日志都用它们，app.ts 里的旧实现删掉了。
- 没开 `TRUST_PROXY` 时，`X-Forwarded-For`、`X-Real-IP`、`CF-Connecting-IP` 一律忽略，只用连接地址。
- `TRUST_PROXY` 由布尔值扩展为三种取值，填其他值启动时直接报错：

| 取值 | 客户端 IP 来源 | 适用部署 |
|---|---|---|
| `false`（默认） | 连接地址 | 本地开发、直接对外 |
| `cloudflare` | 只认 `CF-Connecting-IP`，没有这个头时用连接地址 | Render、Cloudflare 隧道（cloudflared） |
| `true` | `X-Forwarded-For` 最左项，其次 `X-Real-IP` | 会**覆盖**这两个头的反向代理（nginx、Caddy） |

### 为什么 Render 和 Cloudflare 隧道要用 `cloudflare`

- Render 的入口是 Cloudflare。应用看到的连接地址是 Render 内部代理（`10.x`），不是用户。`X-Forwarded-For` 会保留客户端自带的值，只在后面追加真实地址，所以最左项可以伪造。Cloudflare 会把 `CF-Connecting-IP` 设成真实客户端，客户端自己带这个头会被边缘直接拒绝（403，错误码 1000）。
- Cloudflare 隧道把请求转给 `localhost`，连接地址永远是 `127.0.0.1`；`CF-Connecting-IP` 同样由边缘设置。
- 这两种部署如果不设 `TRUST_PROXY`，修复后所有用户会落进同一个限流桶：登录 30 次/分钟就成了全站上限，全局 `/api/*` 限流也是全站共用。所以 [render.yaml](../render.yaml) 已固定 `TRUST_PROXY=cloudflare`。
- 不要在 Render 上用 `TRUST_PROXY=true`：那样会信任可伪造的 `X-Forwarded-For` 最左项。

其他文件：[config.ts](../apps/server/src/config.ts) 解析新取值；[.env.example](../.env.example) 写明三种取值；[render-migrate-checklist.md](render-migrate-checklist.md) 和 [migrate-day-runbook.md](migrate-day-runbook.md) 补上这项配置。

## 2. 分享表不再对 anon 开放（H2）

### 核对结果

- 写入：服务端 [share-store.ts](../apps/server/src/share-store.ts) 用 service_role 密钥 upsert。
- 读取：公开链接 `GET /s/:id`（HTML）和 `GET /s/:id/data`（Web 端 SPA 取 JSON）都由服务端按 id 精确查询（`id=eq.<id>&limit=1`），同样用 service_role。id 是 12 字节随机数。
- 前端（`apps/mobile`、`apps/desktop`）不持有 Supabase key，也不直接读这张表。

所以 `0002_shares.sql` 给 anon / authenticated 开的 `select ... using (true)` 没有任何代码在用，却让持有公开 publishable key 的人可以 `GET /rest/v1/lingwu_shares?select=*` 列出全部分享正文。

### 改法

新增迁移 [0004_shares_private.sql](../supabase/migrations/0004_shares_private.sql)，没有改已经执行过的 0002：

- 删除策略 `lingwu_shares_public_read`；
- `revoke all on public.lingwu_shares from anon, authenticated`；
- RLS 保持开启。表上没有策略，anon / authenticated 读写都会被拒；service_role 绕过 RLS，服务端行为不变。

可重复执行。**本次没有对线上 Supabase 执行。**

## 3. 用户可填的出站地址拦截内网（H3）

### 问题

自定义模型的 `baseUrl`（服务端会请求 `/models` 和对话接口）、钉钉个人 MCP 地址（用户粘贴，服务端代为请求）只检查了 `https`。填 `https://169.254.169.254/...` 或一个解析到内网的域名，服务端就会替用户去请求内网或云元数据地址。

### 改法

- 新增共享模块 [packages/integrations/src/public-url.ts](../packages/integrations/src/public-url.ts)，规则与浏览器 worker 的 [network.ts](../apps/worker/src/network.ts) 一致：
  - `isPublicIp`：只放行全球单播地址。拦截 `0/8`、`10/8`、`127/8`、`100.64/10`（含阿里云元数据 `100.100.100.200`）、`169.254/16`（含 AWS/GCP 元数据 `169.254.169.254`）、`172.16/12`、`192.168/16`、文档/基准测试网段、组播与保留段；IPv6 只放行 `2000::/3` 中的全球单播，拦截 `::1`、`fc00::/7`（含 AWS IPv6 元数据 `fd00:ec2::254`）、`fe80::/10`、IPv4 映射地址（`::ffff:127.0.0.1`）等。
  - `assertPublicUrlLiteral`：不做 DNS 的同步检查，覆盖协议、用户名密码、端口、`localhost` / `*.local` / `*.internal` 等主机名，以及 IP 字面量（含 `http://2130706433`、`0x7f000001`、`127.1` 这类写法，由 WHATWG URL 解析规范化后判断）。
  - `validatePublicUrl`：在字面量检查之上做 DNS 解析（5 秒超时），**任何一个**解析结果不是公网地址都拒绝。解析失败单独报 `DNS_UNAVAILABLE`。
- 自定义模型（[model-settings.ts](../apps/server/src/model-settings.ts)）：
  - 「发现模型」「添加/编辑自定义模型」「批量添加」三个入口在发请求前做完整校验；被拦截返回 `422 modelSettings.baseUrlNotAllowed`，DNS 失败返回 `modelSettings.connectionFailed`。
  - 已保存的自定义模型在每次解析（每轮对话选模型）时重新校验：域名后来改指内网，或者这次改动前已经存进去的内网地址，都不会再被使用，回落到默认模型。临时 DNS 失败不改变选择。
  - 自定义端口仍然允许（很多 OpenAI 兼容网关用 `:8443` 之类），只限制目标地址。
- MCP（[mcp.ts](../apps/server/src/connectors/mcp.ts)、[service.ts](../apps/server/src/connectors/service.ts)）：
  - 所有 MCP 会话都做字面量检查（必须是 https，主机不能是内网 IP 或内网主机名）。
  - 用户粘贴的个人地址（`mcp-url` 模式，即钉钉）在连接、调用、补参数签名时都做 DNS 校验；目录里写死的官方端点不做 DNS 解析，避免给每次工具调用加一次解析。
  - 被拦截返回 422「连接地址必须是公网 https 地址」。
- 本地开发的放行开关：`ALLOW_PRIVATE_OUTBOUND_URLS=true`。打开后允许内网目标，也允许 http（例如本地 Ollama `http://127.0.0.1:11434/v1`）；协议白名单和「URL 里不能带用户名密码」的检查照旧。默认关闭，线上不要打开。
- 浏览器 worker 没有改成引用共享模块：worker 镜像只用 `apps/worker` 作为 Docker 构建上下文（见 `render.yaml` 的 `dockerContext`），引用不到 `packages/`。worker 保留自己那份实现，新测试逐个地址比对两份实现的结论，防止以后改漂。

### 已知限制

服务端校验完地址后再用 `fetch` 发请求，`fetch` 会重新解析 DNS。攻击者控制的域名理论上可以在两次解析之间切换结果（DNS rebinding）。现在每轮对话选用自定义模型时、每次调用用户粘贴的 MCP 地址前都会重新校验，`/models` 请求和对话请求都设置了 `redirect: "error"`，MCP 设置了 `redirect: "manual"` 并拒绝 3xx，窗口已经很小。要彻底消除，需要把解析出的 IP 固定到连接上（为 `fetch` 提供自定义 `lookup` 的 dispatcher），这需要新增 `undici` 依赖，这次没有做。

## 测试

新增或扩充的单元测试：

- [tests/rate-limit.test.ts](../tests/rate-limit.test.ts)：未信任代理时三种代理头都被忽略；`cloudflare` 模式只认 `CF-Connecting-IP`，按 Render 实测的 `X-Forwarded-For` 形态验证伪造的最左项无效；`TRUST_PROXY` 取值解析。另有两条走真实路由的登录限流测试：未开 `TRUST_PROXY` 时每次轮换 `X-Real-IP` / `X-Forwarded-For` / `CF-Connecting-IP`，第 31 次仍然 429；`cloudflare` 模式下同一个 `CF-Connecting-IP` 配不同的伪造 XFF，第 31 次 429，换一个 `CF-Connecting-IP` 不受影响。
- [tests/supabase-shares-migration.test.ts](../tests/supabase-shares-migration.test.ts)：在 PGlite 里建出 anon / authenticated / service_role（bypassrls）三个角色，依次执行真实的 0002 和 0004。只执行 0002 时 anon 能列出全部分享（复现问题）；执行 0004 后 anon / authenticated 的列表、按 id 查询、插入都是 `permission denied`，service_role 按 id 能读到；表上没有剩余策略；0004 可重复执行。
- [tests/public-url.test.ts](../tests/public-url.test.ts)：私网、回环、链路本地、元数据、IPv4 映射、各种 IP 写法、内网主机名被拒且不触发 DNS；解析结果里混入任何一个内网地址即拒绝；DNS 失败单独报错；协议、端口限制；`allowPrivate` 放行内网但不放行凭据和非 http(s) 协议；worker 与共享模块逐地址一致。
- [tests/model-settings.test.ts](../tests/model-settings.test.ts)：默认配置下三个入口对 9 个内网/元数据地址都返回 422 且没有发出任何请求；域名解析到内网时被拒；已保存的内网地址在关闭放行后不再被使用。原有用例的网关监听在 `127.0.0.1`，测试配置显式打开了 `allowPrivateOutboundUrls`。
- [tests/app-connectors.test.ts](../tests/app-connectors.test.ts)：粘贴内网/回环/元数据/内网主机名的钉钉地址返回 422，没有发出请求、没有保存；域名解析到内网同样被拒；已保存的地址在域名改指内网后，调用时被拦截且不发请求；`ALLOW_PRIVATE_OUTBOUND_URLS` 打开时可以连本地地址。

`pnpm lint`、`pnpm typecheck`、`pnpm test` 全部通过。

## 上线前需要人工做的事

1. **在 Supabase 执行迁移** [0004_shares_private.sql](../supabase/migrations/0004_shares_private.sql)（SQL Editor 粘贴执行，或 `supabase db push`）。执行后可以用 publishable key 验证：`GET <SUPABASE_URL>/rest/v1/lingwu_shares?select=id&limit=1` 应返回 401 或 403（permission denied），不应返回数据；再打开一个已有的分享链接 `/s/<id>`，确认仍能正常显示。
2. **Render**：蓝图同步后 `TRUST_PROXY=cloudflare` 会自动生效。如果不走蓝图同步，要在控制台 Environment 手动加上。上线后用登录接口验证：连续伪造不同的 `X-Forwarded-For` 不应拿到新的限流桶；正常用户之间不应互相触发 429。
3. **Cloudflare 隧道部署**（云电脑上 cloudflared 转发到本机 8787 的那套）：在 API 进程的环境变量（`.env` 或 `deploy.env`）里加 `TRUST_PROXY=cloudflare` 后重启 API。不加的话，所有用户共用 `127.0.0.1` 这一个限流桶。
4. **Zeabur / CloudBase 等其他平台**：先核实入口代理。在接口里临时打印或用回显服务查看 `CF-Connecting-IP` 是否存在、`X-Forwarded-For` 是否会被覆盖。有 Cloudflare 就填 `cloudflare`；代理会覆盖 XFF 才填 `true`；都不是就保持默认。
5. **确认线上没有打开** `ALLOW_PRIVATE_OUTBOUND_URLS`。如果有用户此前保存过指向内网的自定义模型，改动上线后这些模型会被跳过、回落到默认模型，需要用户改成公网地址。
