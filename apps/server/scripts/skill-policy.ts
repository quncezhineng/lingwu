/**
 * 平台技能策略的运维入口（设计 §5.4、实现说明书 T21）。
 *
 * 策略默认值随代码发布（`engine/skill-policy.ts` 的 `DEFAULT_SKILL_POLICY`）；本脚本只操作
 * `("system","settings","skill-policy")` 这一条**整份覆盖**记录：写入后 60 秒内服务端
 * 生效，删除后回落默认策略。用户数据里没有锁定项，所以这里是改平台策略的唯一入口。
 *
 * 用法（在仓库根目录执行）：
 *   pnpm skill-policy get                 # 打印当前覆盖记录，并 lint 生效策略
 *   pnpm skill-policy set ./policy.json   # 校验 + lint 通过后写入覆盖
 *   pnpm skill-policy clear               # 删除覆盖，回到代码内置默认策略
 *
 * 写入前一律跑 `lintSkillPolicy`：引用了目录里没有的技能、`pinned` 技能未标
 * `pinned_ready: true`、正文估算超 3000 token、或同一目标的锁定常驻合计超 4000 token，
 * 都会拒绝写入——避免把坏策略带到线上（服务端启动时的同一处校验见 `app.ts`）。
 *
 * 未配置 `DATABASE_URL` 时操作本地嵌入式库（PGlite）；它是单写者，请先停掉正在运行的服务。
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createStore, type Store } from "../src/db.ts";
import { loadBuiltinSkills } from "../src/engine/bot-skills.ts";
import { lintSkillPolicy, loadSkillPolicy, skillPolicySchema } from "../src/engine/skill-policy.ts";

/** 覆盖记录的固定坐标。 */
const OWNER = "system";
const KIND = "settings";
const ID = "skill-policy";

const USAGE = [
  "用法：",
  "  pnpm skill-policy get                 打印当前覆盖记录并 lint 生效策略",
  "  pnpm skill-policy set <file.json>     校验 + lint 通过后写入覆盖",
  "  pnpm skill-policy clear               删除覆盖，回落内置默认策略",
].join("\n");

/** 打印用法并以失败退出（子命令缺参数或拼错时）。 */
function usage(message: string): never {
  console.error(`[技能策略] ${message}`);
  console.error(USAGE);
  process.exit(1);
}

/** 连接串脱敏后再打印，避免把密码写进终端日志。 */
function mask(connectionString: string): string {
  return connectionString.replace(/\/\/[^@/]*@/, "//***@");
}

/** 打印某份策略的 lint 结果；有错误时以失败退出。 */
function reportLint(policyLabel: string, errors: string[]): void {
  if (errors.length === 0) {
    console.log(`[技能策略] ${policyLabel} lint 通过。`);
    return;
  }
  console.error(`[技能策略] ${policyLabel} lint 未通过：`);
  for (const line of errors) console.error(`  - ${line}`);
  process.exit(1);
}

/** `get`：列出覆盖记录 + 校验当前生效策略。只读。 */
async function runGet(db: Store): Promise<void> {
  const raw = await db.get<unknown>(OWNER, KIND, ID);
  if (raw) {
    console.log("[技能策略] 当前覆盖记录：");
    console.log(JSON.stringify(raw, null, 2));
  } else {
    console.log("[技能策略] 没有覆盖记录，生效的是代码内置默认策略。");
  }
  const policy = await loadSkillPolicy(db);
  reportLint(
    `生效策略（version ${policy.version}，${policy.entries.length} 条）`,
    lintSkillPolicy(policy, loadBuiltinSkills()),
  );
}

/** `set <file.json>`：校验 JSON 与 schema、lint 通过后整份覆盖写入。 */
async function runSet(db: Store, file: string | undefined): Promise<void> {
  if (!file) usage("set 需要一个 JSON 文件路径。");
  const path = resolve(file);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    console.error(`[技能策略] 读不到 ${path}：${(error as Error).message}`);
    process.exit(1);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    console.error(`[技能策略] ${path} 不是合法 JSON：${(error as Error).message}`);
    process.exit(1);
  }

  const parsed = skillPolicySchema.safeParse(payload);
  if (!parsed.success) {
    console.error(`[技能策略] 文件内容不符合策略 schema：${parsed.error.message}`);
    process.exit(1);
  }

  reportLint(
    `待写入策略（version ${parsed.data.version}）`,
    lintSkillPolicy(parsed.data, loadBuiltinSkills()),
  );

  // 存储键 `id` 与策略正文同写一行；读取侧会先摘掉它再校验（见 skill-policy.ts）。
  await db.put(OWNER, KIND, { id: ID, ...parsed.data });
  console.log(
    `[技能策略] 已写入覆盖记录：version ${parsed.data.version}，${parsed.data.entries.length} 条，60 秒内生效。`,
  );
}

/** `clear`：删除覆盖记录，回落内置默认策略。 */
async function runClear(db: Store): Promise<void> {
  await db.remove(OWNER, KIND, ID);
  console.log("[技能策略] 覆盖记录已删除，回落代码内置默认策略。");
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command) usage("缺少子命令。");

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    console.log(`[技能策略] 目标：${mask(databaseUrl)}`);
  } else {
    console.warn(
      "[技能策略] 未设置 DATABASE_URL：将操作本地嵌入式库（DATA_DIR）。请确认服务已停止，避免与 PGlite 争用数据目录。",
    );
  }

  const db = await createStore({ databaseUrl, dataDir: process.env.DATA_DIR });
  try {
    switch (command) {
      case "get":
        await runGet(db);
        break;
      case "set":
        await runSet(db, rest[0]);
        break;
      case "clear":
        await runClear(db);
        break;
      default:
        usage(`未知子命令 ${command}。`);
    }
  } finally {
    await db.close();
  }
}

await main();
