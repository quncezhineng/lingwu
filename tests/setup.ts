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
// 记忆引擎同理：把 .env 里真实 Hindsight 地址清空，避免 forgetMemory 等路径在测试里
// 误发真实 HTTP 请求（双库一致语义要求删除失败不吞错，测试环境必须让 Hindsight 关闭）。
process.env.HINDSIGHT_BASE_URL = "";
