# Changelog

LingWu (灵悟) is a personal investment-research agent. This changelog summarizes milestone releases. The fine-grained, day-by-day record lives in [`docs/timeline.md`](docs/timeline.md); see [`docs/VERIFICATION.md`](docs/VERIFICATION.md) for what is actually tested and [`ROADMAP.md`](ROADMAP.md) for what is not yet shipped.

## 0.1.0-alpha — 2026-12-09

The release has evolved from a general personal agent into an investment-research assistant with a full research loop: observe → remember → analyze → deliver → track. Highlights since the initial alpha:

- **Market data chain.** A new authoritative financial database (FinanceDB) sits between the cache and Yahoo, with fallback to AKShare for A-shares; the full-market symbol catalog covers A-shares, HK, US, ETFs, and off-exchange funds (name / code / pinyin search).
- **Daily market briefing.** Expanded from a few indexes to 16 indexes in 5 groups (A-shares, HK, US/global, risk indicators, commodities) plus off-exchange fund NAVs; idempotent per day, backfill, and bounded retries.
- **Investment workflow.** Deep research on a single symbol, portfolio import/analysis with per-currency risk metrics, watchlists (up to 200 symbols per list), price/网页 monitoring, and thesis weekly-checks.
- **Multi-agent workspace.** Agent spaces (up to 20 agents), channels (2–10 members) with mirrored conversation history, an agent marketplace with cross-user sharing, and 8 built-in agent templates.
- **Standard AG-UI entry.** A standard AG-UI server endpoint (`POST /api/ag-ui`, raw SSE) lets any AG-UI-compatible client or agent harness drive the runtime, independently of the native app.
- **Skill library.** 249 read-only built-in skills (including nested skills) plus account-level custom Markdown skills; the server reads Markdown methods only and never executes skill scripts.
- **Usage counters.** Global counters for skill reads, connector tool calls, and agent imports (`/api/usage-counters`), surfaced as "N uses / N imports" on marketplace cards.
- **Storage migration.** Records moved to Supabase Postgres (`DATABASE_URL`), file bodies to Supabase Storage, and a permanent archive for conversations; session signing key moved to `SESSION_SIGNING_KEY`.
- **Accounts & security.** Supabase email sign-up/sign-in with OTP, standard JWT sessions with configurable TTL, per-account audit logs, IP + account rate limiting, and per-account private workspaces.
- **Computer runtime.** Optional Linux computer with a terminal and filesystem, plus an E2B Desktop provider (`COMPUTER_PROVIDER=docker|e2b-desktop`) for hosted sandboxes.
- **Event-driven research loop (early).** Backend event triage, tracking plans, and thesis-evidence binding are in place; the front-end surface is still evolving.

## 0.1.0-alpha — 2026-09-15

Initial public LingWu alpha.

- Native/web interface using CopilotKit React Native and AG-UI.
- Persistent browser computer, inline PDFs, structured artifacts, and optional Rich Threads integration.
- Durable delegated tasks, reviews/receipts, Ideas, Goals, Tracking, and editable memory.
- Google adapters, supported PDF workflows, and CSV spending summaries.
- Disabled, contract-tested OpenBot adapter for future backend integration.
- Native walkthrough recording, contributor docs, and CI for tests, builds, and real Chromium.
- Fixed Ideas suggesting sent replies or already completed matching work; restored task delegation in the persistent menu.

See [verification](docs/VERIFICATION.md) for actual coverage and [roadmap](ROADMAP.md) for incomplete integrations.
