  <div align="center">

# LingWu

**Your personal investment research agent — working continuously with a browser, terminal, and files. Compatible with any agent harness.**

Ask for an outcome. Follow the plan, review actions, and come back to the result.
Built with CopilotKit React Native for iOS, Android, and web.

[Quick start](#quick-start) · [What it is](#what-it-is) ·  [Features](#features) · [Architecture](#architecture) · [Wiki](docs/WIKI.md) · [Docs](docs/README.md) · [中文文档](README-zh.md) · [Contributing](CONTRIBUTING.md)

[![CI](https://github.com/quncezhineng/lingwu/actions/workflows/ci.yml/badge.svg)](https://github.com/quncezhineng/lingwu/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<a href="https://trendshift.io/repositories/254992?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-254992" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/254992/daily?language=TypeScript" alt="CopilotKit%2Flingwu | Trendshift" width="250" height="55"/></a>

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/quncezhineng/lingwu)

</div>

> **Alpha, for self-hosting and building on.** Open-ended reasoning, live Google accounts, and CopilotKit Rich Threads require their own configuration. See [what is verified](docs/VERIFICATION.md) and the [roadmap](ROADMAP.md).

## What it is

LingWu is a **personal investment research agent** built on a general-purpose agent runtime. It turns "research a stock" from a one-shot question into a reusable workflow: observe, remember, analyze, deliver, and track. It combines market data, portfolio tracking, research reports, long-term memory, durable jobs, persistent Chromium, and an optional Linux workspace in one application. It runs its own server, task worker, and browser worker; the source is inspectable and modifiable under the MIT license. Its runtime is also reachable through a standard AG-UI server entry (`POST /api/ag-ui`), so any AG-UI-compatible client or agent harness can drive the same workflow.

LingWu turns "research a stock" from a one-shot question into a workflow you can review, continue, and reuse. It is not a chat-only stock bot, but a research assistant that carries market data, a browser, files, a task queue, and long-term memory. Ask it to generate a daily market briefing, research a symbol, import and analyze a portfolio, alert you when a price or public page changes, or have several specialist agents divide a complex question, wait on each other's dependencies, and consolidate a full report.

### Investment research loop

| Stage        | What you see                                           | What the system does                                                                                               |
| ------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| **Observe**  | Watchlist quotes, changes, portfolio value             | Pulls quotes through the authoritative financial database → Yahoo → AKShare chain, merges caches, flags stale data |
| **Remember** | Preferences, theses, analyses, decisions               | Stores by account, agent, and channel scope, double-written to Hindsight                                           |
| **Analyze**  | Daily briefing, single-symbol research, portfolio risk | Runs briefing generation, research tasks, and portfolio metrics                                                    |
| **Deliver**  | Chat cards, reports, files, share links                | Saves structured artifacts, supports export and web-print PDF                                                      |
| **Track**    | Price alerts, page monitoring, thesis weekly-checks    | Schedules background tasks on SQL leases, dedupes notifications, backs off on failure                              |

### Investment capabilities in place

| Capability                    | Current experience                                                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Daily market briefing**     | 16 indexes across A-shares, HK, US, risk indicators, and commodities, plus watchlist movers; scheduled, manual, backfill, and retry |
| **Watchlist**                 | Multiple lists; full-market symbol search (A-shares, HK, US, ETFs, off-exchange funds); batch quote summaries; moves ≥ 2% flagged   |
| **Deep research**             | Generates quotes, news, peer, and heuristic-valuation reports per symbol; artifacts are viewable, shareable, exportable             |
| **Portfolio**                 | CSV import or manual entry; cost, market value, unrealized P\&L, allocation, and risk metrics per currency                          |
| **Notes & theses**            | Records buy/sell reasons, research notes, and theses; weekly idempotent check records and reminders                                 |
| **Price & page monitoring**   | Price above/below and change thresholds; public-page content changes, text appearance, and price thresholds                         |
| **Multi-agent collaboration** | 8 specialist templates; 2–10 agents per channel; DAG orchestration, dependency unlocking, failure propagation, and consolidation    |
| **Long-term memory**          | Account-shared, agent-private, and channel-shared scopes; finance-term and funding-stage fields                                     |
| **Trusted delivery**          | Email/calendar writes require human review; share links; traceable reports and files                                                |

### Important boundaries

- Research is an **investment-research draft**, not a full sell-side report: it does not yet include complete financial statements, consensus estimates, or DCF.
- Thesis weekly-checks flag "pending human confirmation"; the model never fabricates validation.
- Portfolios summarize separately by CNY, USD, and HKD; no unconfirmed FX conversion.
- The briefing's "today's events" is not yet wired; an empty list does not mean no events today.
- Notifications are in-app today; device push, announcement event streams, and trading calendars are still planned.
- The product offers no buy/sell advice, return promises, or trade execution.

For the full product definition, workflows, data model, API, and implementation boundaries, see **[Personal Investment Agent: Product & Architecture](docs/个人投研智能体.md)**; for engineering and deployment, see the **[project Wiki](docs/WIKI.md)**.

## Features

| Surface              | What runs in this alpha                                                                                                                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chat**             | CopilotKit headless chat with streamed AG-UI events, mailbox search and reading, send/stop in one input pill, a visible follow-up queue, retained drafts, delegated tasks, and inline email, browser, PDF, plan, and finance cards. |
| **Agent computer**   | Persistent browser profiles and takeover console; optional isolated Linux terminal, saved command receipts, editable workspace files, and PDF transfer.                                                                             |
| **Activity**         | Durable task plans, progress, input requests, pause/resume/cancel/retry, approvals, and saved receipts. SQL leases recover interrupted work.                                                                                        |
| **Ideas**            | Suggestions with source evidence; edit, accept, or dismiss. Sent replies and completed matching work are excluded.                                                                                                                  |
| **Goals & Tracking** | Goals and milestones; recurring public-page checks for changes, text availability, or CNY/HKD/USD price thresholds, with deduplicated alerts and failure backoff.                                                                   |
| **Documents**        | Email attachment → PDF → requested form values → filled copy → reviewed reply → receipt. Native/web PDF viewing, paging, zoom, supported fields, and sharing.                                                                       |
| **Finance**          | Import transaction CSV to create a spending summary with categories, transactions, and a savings-goal action.                                                                                                                       |
| **Gmail & Calendar** | Google OAuth adapters, complete mail threads, drafts/attachments, calendar discovery, and reviewed event creation/update/deletion. Live credentials required.                                                                       |
| **Personal context** | Editable name, tone, avatar, and memories. Background-update preferences and durable in-app notifications.                                                                                                                          |
| **Rich Threads**     | CopilotKit Intelligence persistence in every mode, with a stable main conversation, side chats, renaming, archiving, restoring, and replay. A server-only project key is required.                                                  |

The investment capabilities above are the primary product surface. The [feature inventory](docs/FEATURES.md) describes the underlying general-agent capabilities and planned extensions; [personal investment agent](docs/个人投研智能体.md) is the authoritative status map for research, portfolio, monitoring, memory, and multi-agent workflows. Health/bank/social connectors, device push, voice, generated executable tools, and automatic reservations/payments are on the [roadmap](ROADMAP.md).

## Quick start

**Requirements:** Node 22+, pnpm 11.19.0, and a CopilotKit Intelligence project key. The local sample app needs no model, Google account, or Docker.

```sh
git clone https://github.com/quncezhineng/lingwu.git lingwu
cd lingwu
pnpm install --frozen-lockfile
cp .env.example .env
npx copilotkit@latest login
npx copilotkit@latest project select
# Set CPK_INTELLIGENCE_API_KEY in .env to the generated server-only project key.
# Keep the CLI-generated CPK_TELEMETRY_ID too, including in deployed server environments.
pnpm dev
```

In another terminal:

```sh
pnpm dev:web
```

Open [localhost:8081](http://localhost:8081). The API runs at [localhost:8787/api/health](http://localhost:8787/api/health).

### Try it

1. Open **Watchlist** and add `AAPL`, `600519`, or `0700.HK`. Load the quote summary and open the symbol page.
2. Generate today's **market briefing** and inspect the index table, watchlist movers, and partial-data notice.
3. Ask **“Research AAPL”** and open the saved research-report artifact.
4. Create a **portfolio**, import a small holdings CSV, and compare allocation, P\&L, and risk across currency buckets.
5. Create a **price alert** and use **Check now** to verify trigger and notification deduplication.
6. Ask **“Complete the permission slip”** to inspect a durable document task, supply fictional form values, and review the prepared reply.
7. Start the [browser worker](#browser-worker) and configure a model, then ask **“Check out Hacker News for cool stuff”** or **“Summarize copilotkit.ai”**. Follow the browser inline and use **Take control** to open its session.

For a model-free version of the browser flow, follow the [AI Mock demo setup](docs/DEMO.md#run-the-agent-browser-demo).

For iOS or Android, use `pnpm --dir apps/mobile ios` or `pnpm --dir apps/mobile android`. Xcode or Android tooling is required. The PDF reader needs an Expo development build; use [native setup](apps/mobile/README.md).

## Deploy on Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/quncezhineng/lingwu)

[render.yaml](render.yaml) deploys three services: the API, the web app, and a private browser. The API answers `/` with JSON, so the UI is its own static site.

### First run

1. Click **Deploy to Render**. Wait until `lingwu-api`, `lingwu-web`, and `lingwu-browser` are live.
2. On `lingwu-api`, open **Environment** and copy `LINGWU_ACCESS_KEY`.
3. Open the `lingwu-web` URL and sign in with that key.
4. Send a message.

The deploy form asks for three values you provide. Render generates the other two.

| Variable                                                          | Set by                                                                                                                                                                              | If it is missing                                                       |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `CPK_INTELLIGENCE_API_KEY`                                        | You. Run `npx copilotkit@latest login`, then `npx copilotkit@latest project select`. Keep it on the server.                                                                         | Chat cannot open a thread.                                             |
| `CPK_TELEMETRY_ID`                                                | You. Keep the identity generated by the same project selection.                                                                                                                     | Runtime usage cannot be attributed to the Intelligence signup account. |
| `OPENAI_API_KEY`                                                  | You. Used by the default `openai/gpt-5`. Change `MODEL` and supply the matching provider key for Anthropic, Google, DeepSeek (`DEEPSEEK_API_KEY`) or Moonshot (`MOONSHOT_API_KEY`). | The model call fails.                                                  |
| `LINGWU_ACCESS_KEY`                                               | Render                                                                                                                                                                              | You cannot sign in. Only used when the Supabase variables are unset.   |
| `TOKEN_ENCRYPTION_KEY`                                            | Render                                                                                                                                                                              | The API refuses to start in live mode.                                 |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | You                                                                                                                                                                                 | Optional. Unset means one shared key and one owner per deployment.     |

Health check: `https://<lingwu-api>/api/health`.

### User accounts

Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` to turn the deployment into a multi-user workspace:

1. Create a Supabase project (or reuse one) and copy **Project URL**, **anon public**, and **service\_role** from **Project Settings → API**.
2. Set the three variables on `lingwu-api` and restart it. `/api/health` then reports `"authMode": "supabase"`, and the app shows an email sign-in screen instead of the access-key field.
3. Run [supabase/migrations/0001\_accounts.sql](supabase/migrations/0001_accounts.sql) in the Supabase SQL Editor (or `supabase db push`). It creates the profile, audit-log, and resource-index tables, the private avatar bucket, and a trigger that seeds a profile row for every new sign-up.
4. Each visitor registers with an email and password, or a verification code (Supabase email OTP). The account lives in Supabase Auth (`auth.users`), with a matching row in `public.user_profiles`.
5. Every workspace record is stored under that account's id, so conversations, files, drafts, and Google connections are private to whoever signed in.
6. Keep `SUPABASE_SECRET_KEY` on the server only. It is never sent to the app.

Leaving the three variables unset keeps the original single-owner behaviour, so one deployment can still be a personal workspace.

### Services

| Service          | Plan                                            | What it runs                                                                   |
| ---------------- | ----------------------------------------------- | ------------------------------------------------------------------------------ |
| `lingwu-api`     | Standard, with a 1 GB disk at `/var/data`       | The Hono API and the in-process task worker. `DATA_DIR` is `/var/data/lingwu`. |
| `lingwu-web`     | Static site                                     | The Expo web export. `EXPO_PUBLIC_API_URL` is baked in at build time.          |
| `lingwu-browser` | Private service, Standard, 1 GB disk at `/data` | Playwright and Chromium. The API calls it on the private network.              |

**Standard** is the smallest plan that stays up. At 512 MB the process runs out of memory before it binds a port, because PGlite loads an embedded Postgres build.

**Storage.** By default, records live in the embedded PGlite database, PDFs and the signing key live on the disk, and files land in Supabase Storage. Setting `DATABASE_URL` moves the record store to an external Postgres (recommended for production), and the Supabase trio moves files to a private Supabase Storage bucket. A redeploy without the disk wipes any disk-local data. Chat threads are stored by CopilotKit Intelligence, so a thread can still load after you sign back in even when the disk was never attached.

**Live mode** is required. Render binds `0.0.0.0`, and sample mode rejects any host that is not loopback. The Blueprint sets `WORKSPACE_MODE=live`.

**Browsing is included, and you can take it out.** `lingwu-browser` is a private service, so it has no public URL. The API reaches it at `http://lingwu-browser:8790` with a token Render generates. If the private hostname is not `lingwu-browser`, set `BROWSER_WORKER_URL` to `http://<that-host>:8790`. To deploy without it, delete the `lingwu-browser` service and the `BROWSER_WORKER_URL` and `WORKER_TOKEN` entries on `lingwu-api`. Chat, drafts, and tasks still run. Page reads, screenshots, and **Take control** do not.

The Docker computer and Google mail or calendar need the setup in the sections below. This Blueprint does not start them.

## Configure the agent and Google

Copy the commented settings in [.env.example](.env.example) into your private `.env`:

1. Set `AGENT_BACKEND=model`, `MODEL=provider/model-id`, and the matching provider key for a deployment default. Supported providers are OpenAI, Anthropic, Google, DeepSeek and Moonshot. With `TOKEN_ENCRYPTION_KEY` configured, users can select a provider and model from dropdowns and enter their own API Key in **My → Settings → Model connection** (DeepSeek first). Provider endpoints and model parameters are shared server configuration. Keys are encrypted on the server and never returned to the app. Personal connections and **Apps → Model** selections are isolated by account and survive restarts. See [personal model connections](docs/USER-MODEL-CONNECTION.md).
2. Create or select a CopilotKit Intelligence project with `npx copilotkit@latest login` and `npx copilotkit@latest project select`. Keep the generated `CPK_INTELLIGENCE_API_KEY` on the server.
3. For personal mail/calendar, set `WORKSPACE_MODE=live`, the generated `CPK_INTELLIGENCE_API_KEY`, and `TOKEN_ENCRYPTION_KEY` containing 32 random bytes encoded as base64. Then pick one sign-in model: the three [Supabase variables](#user-accounts) for one account per person, or a random `LINGWU_ACCESS_KEY` of at least 24 characters for a single shared key. Restart the API.
4. Configure a Google OAuth web client with Gmail and Calendar APIs enabled. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; register `${PUBLIC_API_URL}/api/google/callback` as its redirect URI. Configure consent/test-user access in your Google project.
5. Open **Apps → Gmail** (or **Google Calendar**), connect read access, and grant write access when needed. Every send or calendar change still requires its own stored review. Changing/disconnecting the account invalidates pending connection-bound work.

Google credentials are encrypted at rest. File URLs and browser consoles use short-lived signatures. This deployment uses one owner protected by a shared access key; it is not a multi-tenant authentication system. Use HTTPS and restricted network access for a remote host. Keep the default local-data mode on loopback.

## Public web search

Web search is enabled by default. Set `WEB_SEARCH_ENABLED=false` on the API and any separate task worker to disable it. With a configured model, delegated tasks and built-in model chat (`AGENT_BACKEND=model`) use [Parallel's free, keyless Search MCP](https://docs.parallel.ai/integrations/mcp/search-mcp) as their built-in search provider. Ask, for example, “Find the official CopilotKit React Native setup instructions and cite the sources.” Results include source URLs and excerpts; delegated tasks save them as evidence. Scripted sample chat and external AG-UI conversations keep their existing tools.

Search sends model-generated queries and context, which may include information from your conversation or task, plus a random per-chat/task session identifier to Parallel. See [Parallel's privacy policy](https://parallel.ai/privacy-policy). Free access is rate limited; failures are reported without a paid fallback. Stopping chat or interrupting a task cancels its search.

## Browser worker

Set `BROWSER_WORKER_URL=http://127.0.0.1:8790` and a random `WORKER_TOKEN` of at least 32 characters in `.env`.

```sh
pnpm --dir apps/worker exec playwright install chromium
pnpm dev:browser
```

Or use `docker compose --env-file .env -f infra/compose.yaml up --build -d`. The same token must reach the API and worker. Sessions have persistent Chromium profiles; the app can open a live screenshot console and import PDF downloads. Agent tools can read public pages and hand interactive work to the person. [Worker setup and boundaries](apps/worker/README.md).

## Persistence and operation

### Linux terminal and workspace

Build the computer image, enable it on the API, then open **Computer → Terminal → Start computer**:

```sh
docker build -t lingwu-computer:local apps/computer
COMPUTER_ENABLED=true pnpm dev
```

The API needs access to the Docker CLI and engine. Commands run in a nonroot container with no host-directory mounts or credentials. A named `/workspace` volume retains files when stopped. Terminal networking is disabled; public web access uses the browser worker. Commands have a 30-second limit and saved output/exit receipts. **Files** supports folders, text editing, and PDF transfer to/from Documents. This is a Linux container, not a full operating-system VM. [Setup, Colima option, and boundaries](docs/COMPUTER.md).

For hosted deployments where Docker is unavailable (such as Render), set `COMPUTER_PROVIDER=e2b-desktop` with `E2B_API_KEY` and `COMPUTER_DEPLOYMENT_ID` to run each owner's computer as an isolated E2B Desktop VM instead. See [the E2B desktop section](docs/COMPUTER.md#run-the-computer-on-an-e2b-desktop-optional).

### Application storage

By default, embedded PGlite, documents and the signing key live in `.lingwu/`; browser profiles live in `.lingwu/browser-profiles/`. Keep that directory private and back it up. The API hosts the task worker. The host must remain running for background work.

For a separate task worker, configure the same `DATABASE_URL`, secrets and shared `DATA_DIR` for both processes, then set `TASK_WORKER_ENABLED=false` on the API and run `pnpm dev:worker`. PGlite cannot be opened by separate processes. Production commands are `pnpm build:server`, `pnpm start` and `pnpm start:worker`. Run one API instance; task workers coordinate through SQL leases.

No hidden retry occurs after an uncertain external write. Review its provider outcome before creating a replacement. Pausing/cancelling prevents subsequent task steps; an already approved in-flight provider request may finish.

## CopilotKit Rich Threads

Every deployment requires `CPK_INTELLIGENCE_API_KEY` on the API server for CopilotKit Intelligence conversation persistence and replay. Create or select a project with `npx copilotkit@latest login` and `npx copilotkit@latest project select`, set the generated server-only key, and restart the API. The native menu uses `useThreads`; rich tool results link back to saved tasks, documents, and browser sessions.

Intelligence is a separate service and is not included in this repository's MIT license. No project key is shipped. [Configuration and validation boundaries](docs/RICH-THREADS.md).

## Signup and runtime tracking

The CopilotKit SDK sends runtime telemetry through the shared CopilotKit sink to PostHog with `accessibility_title: "LingWu"`. Telemetry defaults to full capture; explicit SDK opt-outs and sampling settings take precedence. Keep the CLI-generated `CPK_TELEMETRY_ID` alongside the server-only project key when deploying. Intelligence records completed account signups separately; LingWu runtime usage can be joined to those accounts after the sink resolves the identity. [Setup, opt-out and PostHog validation](docs/TELEMETRY.md).

## Architecture

```mermaid
flowchart TD
  Client[Expo / React Native / Web] -->|AG-UI and authenticated API| API[Hono + CopilotKit runtime]
  AGUI[Any AG-UI-compatible client] -->|POST /api/ag-ui| API
  API --> Tasks[Durable task worker]
  API --> Threads[CopilotKit Intelligence required in every mode]
  API --> Store[(PGlite or PostgreSQL)]
  Tasks --> Store
  Tasks --> Review[Stored action review]
  Review --> Google[Gmail / Calendar adapters]
  Tasks --> Browser[Chromium worker + persistent profiles]
  API --> Browser
  API --> Computer[Optional Docker Linux computer]
  Tasks --> Computer
  Computer --> Volume[(Persistent workspace volume)]
  Tasks --> Files[PDF files + structured artifacts]
  API -. future adapter .-> OpenBot[OpenBot]
```

| Directory               | Purpose                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `apps/mobile`           | Shared iOS, Android, and web UI with CopilotKit headless hooks.                           |
| `apps/server`           | API, CopilotKit runtime, identity boundary, task engine, reviews, files, and persistence. |
| `apps/worker`           | Token-protected Playwright browser service with persistent profiles.                      |
| `apps/computer`         | Nonroot Linux image, bounded filesystem helper, and real container verification.          |
| `packages/domain`       | Shared types and request validation.                                                      |
| `packages/integrations` | Market data, Google, PDF, and browser protocol adapters.                                  |
| `packages/backends`     | Optional OpenBot HTTP adapter and its identity boundary.                                  |
| `tests`                 | Workflow, runtime, persistence, provider-contract, and authorization tests.               |

### OpenBot compatibility

LingWu's native client and personal-agent workflows are independent of OpenBot. The disabled OpenBot adapter is pinned and contract-tested against upstream interfaces. Live user/session bridging, routine mapping, and computer backend wiring remain future work. OpenBot's Intelligence runtime is not a raw AG-UI endpoint. [Integration contract](docs/OPENBOT-INTEGRATION.md).

## Development

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build:server
pnpm build:web
pnpm build:ios
pnpm build:android
pnpm --dir apps/worker typecheck
pnpm test:browser
pnpm test:computer
```

Platform build scripts export JavaScript/Hermes bundles; they do not produce signed app binaries. Installable iOS and Android builds go through EAS Build — see the [mobile release guide](docs/MOBILE-打包与上架手册.md). Browser checks use controlled HTTP fixtures; the local check requires installed Chromium, and the container check requires Docker and registry access to build its image. CI also exercises the browser and Linux computer containers. See [contribution guidance](CONTRIBUTING.md) and [verification results](docs/VERIFICATION.md).

## Contributing and license

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), [ROADMAP.md](ROADMAP.md), and the [security policy](SECURITY.md).

MIT licensed. Built by CopilotKit. Its original interface and fictional assets are included. Website, email, and document content supplies evidence, not permission to act.
