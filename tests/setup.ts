// Unit/API fixtures must never emit production SDK telemetry.
// Telemetry tests exercise enabled behavior in isolated child processes.
process.env.DO_NOT_TRACK = "1";
process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";

// Tests inject fake market providers for deterministic quotes. config.ts later calls
// process.loadEnvFile(".env"), which does not override existing variables, so marking the
// authoritative finance keys as already-set stops a developer's real credentials from
// reaching the live API. Tests that need the client pass an explicit FinanceDbClient.
process.env.FINANCEDB_API_KEY = "";
process.env.FINANCEDB_API_BASE = "";
