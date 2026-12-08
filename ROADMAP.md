# LingWu roadmap

LingWu (灵悟) is a personal investment-research agent. It turns "research a stock" from a one-shot question into a reusable workflow — a colleague that carries market data, a browser, files, a task queue, and long-term memory. The [reference inventory](docs/FEATURES.md) is broader than what is fully shipped; this roadmap separates what is implemented from what is still evolving or planned.

## Shipped

**Research loop (observe → remember → analyze → deliver → track)**

- **Observe.** Watchlist quotes, daily changes, and portfolio values, sourced through the authoritative financial database → Yahoo → AKShare chain with fresh/stale cache fallback. Full-market symbol catalog (A-shares, HK, US, ETFs, off-exchange funds).
- **Remember.** Per-account, per-agent, and per-channel memory scopes, double-written to Hindsight.
- **Analyze.** Daily market briefing (16 indexes in 5 groups plus watchlist moves), single-symbol deep research, and portfolio risk metrics by currency.
- **Deliver.** Structured artifacts — research reports, files, share links — with export and web-print PDF.
- **Track.** Price alerts, public-page monitoring, and thesis weekly-checks, scheduled on SQL leases with deduped notifications and retry/backoff.

**Platform**

- CopilotKit React Native chat and rich task/artifact cards on iOS, Android, and web.
- Standard AG-UI server entry (`POST /api/ag-ui`, raw SSE) so any AG-UI-compatible client or harness can drive the runtime, independent of the native app.
- Global usage counters for skill reads, connector tool calls, and agent imports (`/api/usage-counters`).
- Server-owned jobs, plans, checkpoints, leases, retries, cancellation, and action receipts.
- Multi-agent workspace: agent spaces (up to 20 agents), channels (2–10 members), an agent marketplace with cross-user sharing, and 8 built-in agent templates.
- Skill library: 249 read-only built-in skills (including nested skills) plus account-level custom Markdown skills.
- Accounts: Supabase email sign-up/sign-in with OTP, standard JWT sessions, per-account audit logs, IP + account rate limiting, and per-account private workspaces. Falls back to a shared `LINGWU_ACCESS_KEY` when Supabase is unset.
- Storage: records in Supabase Postgres, files in Supabase Storage, permanent conversation archive.
- Computer runtime: optional Linux computer (terminal + filesystem, no networking) and an E2B Desktop provider for hosted sandboxes.
- Persistent Chromium browser sessions with public-page reading, screenshots, and PDF downloads.
- PDF viewing and supported form filling; reviewed Gmail/Calendar adapters.

## In progress

- [ ] **Event-driven research loop.** Backend event triage (two-level), tracking plans, and thesis-evidence binding exist; the front-end surface is still being wired up. See the [8P evolution PRD](docs/PRD-灵悟-个人投研智能体-8P进化.md) and [proactive-service & trust PRD](docs/PRD-灵悟-主动服务与信任架构.md).
- [ ] **Deep research depth.** Full financial statements, announcements, consensus estimates, and a reviewable relative-valuation / DCF model. Current research is a P0 draft: quotes, news, peers, and heuristic range valuation.
- [ ] **Event calendar.** Trading-day calendar and timezone-aware scheduling; price thresholds and event-level push across announcements, earnings, and ratings.
- [ ] **Notification budget.** Do-not-disturb windows, device push (APNs/FCM), and cross-channel dedupe.

## Planned

- [ ] Live Google OAuth, mail, attachment, and calendar acceptance on real test accounts.
- [ ] CopilotKit Intelligence Rich Threads persistence/replay and cross-device acceptance with a project key.
- [ ] Installed Android emulator/device smoke tests. Android bundles already export; the iPhone simulator has been exercised.
- [ ] OpenBot user/session bridge, routines, and computer backend. The disabled HTTP adapter is contract-tested; it is not a live connection.
- [ ] Google Drive/Docs and individually validated social, bank, and health connectors.
- [ ] OCR/scanned PDFs, more form types, and calendar recurrence editing.
- [ ] Voice input/replies and image generation.
- [ ] Roles and third-party OAuth for accounts.

Each item needs its own authentication, capability boundaries, failure behavior, and end-to-end evidence before it becomes a supported feature. No dates or third-party API access are promised.
