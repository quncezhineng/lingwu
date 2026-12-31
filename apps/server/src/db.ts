import { mkdir, readdir, rename, rm, statfs } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { backgroundFailure, describeError } from "./log.ts";

/** 统一的行类型：records 的 data 列与 events 的自定义列都走它；字段用 `as`/`as unknown as` 取用。 */
type Row = { data?: unknown };
interface Database {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
  close: () => Promise<void>;
}

export class Store {
  constructor(private readonly db: Database) {}
  /**
   * `jsonb_build_object` 的投影表达式。字段名只接受仓库内写死的标识符，仍做白名单校验，
   * 避免将来误把外部输入拼进 SQL。
   */
  private projection(fields: string[]) {
    for (const field of fields)
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field))
        throw new Error(`Invalid projection field: ${field}`);
    return fields.map((field) => `'${field}', data->'${field}'`).join(",");
  }
  async get<T = Record<string, unknown>>(
    owner: string,
    kind: string,
    id: string,
  ): Promise<T | null> {
    const result = await this.db.query(
      "SELECT data FROM records WHERE owner=$1 AND kind=$2 AND id=$3",
      [owner, kind, id],
    );
    return (result.rows[0]?.data as T | undefined) ?? null;
  }
  async list<T = Record<string, unknown>>(owner: string, kind: string): Promise<T[]> {
    const result = await this.db.query(
      "SELECT data FROM records WHERE owner=$1 AND kind=$2 ORDER BY updated_at DESC,id",
      [owner, kind],
    );
    return result.rows.map((row) => row.data as T);
  }
  /**
   * 一次查询取回同一 owner 下多个 kind 的记录，按 kind 分组返回（每个 kind 内仍按
   * updated_at DESC,id 排序，与 `list` 一致）。
   *
   * 为什么需要它：记录库常托管在异地（如新加坡），每次往返固定要几十到几百毫秒。
   * 首页快照原本要按 kind 依次读七八次，串起来就是几秒；这里合并成一条 SQL
   * （`kind = ANY(...)`），把往返次数从「kind 的个数」降到 1，是首屏提速的关键。
   */
  async listKinds<T = Record<string, unknown>>(
    owner: string,
    kinds: string[],
  ): Promise<Record<string, T[]>> {
    const grouped: Record<string, T[]> = {};
    for (const kind of kinds) grouped[kind] = [];
    if (kinds.length === 0) return grouped;
    const result = await this.db.query(
      "SELECT kind, data FROM records WHERE owner=$1 AND kind = ANY($2::text[]) ORDER BY updated_at DESC,id",
      [owner, kinds],
    );
    for (const row of result.rows) {
      const kind = (row as unknown as { kind?: string }).kind;
      if (typeof kind === "string" && grouped[kind]) grouped[kind].push(row.data as T);
    }
    return grouped;
  }
  /**
   * 一次读取「首页快照」用的多个 kind，并在 SQL 层顺手裁掉体积巨大、界面用不到的字段。
   *
   * 为什么需要它：任务与产物上都挂着研究来源清单 `evidence`（每条含来源正文 `excerpt`），
   * 实测占 `/api/agent` 响应体积的九成以上；而界面只在全局搜索里用到它的 `title`，
   * 正文从不渲染。数据库在异地时，这些字节要跨区传输两遍（库→服务→客户端），
   * 是首页快照几秒不返回的主因。裁剪规则按 kind 区分：
   * - `tasks`：`evidence` 压成 `[{ title }]`，搜索仍能按来源标题命中；
   * - `agent-artifacts`：`data.evidence` 界面完全不读，整段删除；
   * - 其余 kind：原样返回。
   *
   * 另一重收益与 `listKinds` 相同：把「kind 的个数」次往返合并成 1 次。
   * 只用于只读快照；任务详情与 Worker 仍走 `get`/`list` 取完整记录。
   */
  async snapshotKinds<T = Record<string, unknown>>(
    owner: string,
    kinds: string[],
  ): Promise<Record<string, T[]>> {
    const grouped: Record<string, T[]> = {};
    for (const kind of kinds) grouped[kind] = [];
    if (kinds.length === 0) return grouped;
    const result = await this.db.query(
      `SELECT kind,
         CASE kind
           WHEN 'tasks' THEN (data - 'evidence') || jsonb_build_object('evidence',
             CASE WHEN jsonb_typeof(data->'evidence') = 'array'
                  THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('title', entry->>'title'))
                                 FROM jsonb_array_elements(data->'evidence') entry), '[]'::jsonb)
                  ELSE '[]'::jsonb END)
           WHEN 'agent-artifacts' THEN jsonb_set(data, '{data}', COALESCE(data->'data','{}'::jsonb) - 'evidence')
           ELSE data
         END AS data
       FROM records WHERE owner=$1 AND kind = ANY($2::text[]) ORDER BY updated_at DESC,id`,
      [owner, kinds],
    );
    for (const row of result.rows) {
      const kind = (row as unknown as { kind?: string }).kind;
      if (typeof kind === "string" && grouped[kind]) grouped[kind].push(row.data as T);
    }
    return grouped;
  }
  /**
   * 只取回 data 里的指定字段（其余字段在 SQL 层就丢弃，不经过网络）。
   *
   * 异地库下这是「预览类」接口的关键提速点：整条记录可能带着数 MB 的大字段
   * （例如频道消息的 `tools` 工具轨迹），而列表 / 预览只需要其中几个小字段。
   * 全字段拉回再在 JS 层裁剪，会把整表（实测约 6.5 MB）都搬一遍，耗时数秒；
   * 这里用 `jsonb_build_object` 只投影需要的列，出网量降到几十 KB。
   *
   * `fields` 只接受本仓库代码里写死的字段名（不接受外部输入）；仍做一次白名单
   * 校验，避免将来误把用户输入拼进 SQL。
   */
  async listFields<T = Record<string, unknown>>(
    owner: string,
    kind: string,
    fields: string[],
  ): Promise<T[]> {
    if (fields.length === 0) return [];
    for (const field of fields)
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field))
        throw new Error(`Invalid projection field: ${field}`);
    const projection = fields.map((field) => `'${field}', data->>'${field}'`).join(",");
    const result = await this.db.query(
      `SELECT jsonb_build_object(${projection}) AS data FROM records WHERE owner=$1 AND kind=$2 ORDER BY updated_at DESC,id`,
      [owner, kind],
    );
    return result.rows.map((row) => row.data as T);
  }
  /**
   * 分页读取某 owner 下某 kind 的记录，按 data->>'id' 升序，且 id 严格大于游标。
   * 用于存量迁移：游标即上次已处理的最大 id，天然支持断点续传、避免 OFFSET 深翻页。
   */
  async listAfter<T = Record<string, unknown>>(
    owner: string,
    kind: string,
    afterId: string | null,
    limit: number,
  ): Promise<T[]> {
    const result = await this.db.query(
      afterId
        ? `SELECT data FROM records WHERE owner=$1 AND kind=$2 AND data->>'id' > $3::text ORDER BY data->>'id' ASC LIMIT $4::int`
        : `SELECT data FROM records WHERE owner=$1 AND kind=$2 ORDER BY data->>'id' ASC LIMIT $3::int`,
      afterId ? [owner, kind, afterId, limit] : [owner, kind, limit],
    );
    return result.rows.map((row) => row.data as T);
  }
  async listByGoalId<T = Record<string, unknown>>(
    owner: string,
    kind: string,
    goalId: string,
  ): Promise<T[]> {
    const result = await this.db.query(
      "SELECT data FROM records WHERE owner=$1 AND kind=$2 AND data->>'goalId'=$3 ORDER BY updated_at DESC,id",
      [owner, kind, goalId],
    );
    return result.rows.map((row) => row.data as T);
  }
  async listByStatus<T = Record<string, unknown>>(
    owner: string,
    kind: string,
    status: string,
  ): Promise<T[]> {
    const result = await this.db.query(
      "SELECT data FROM records WHERE owner=$1 AND kind=$2 AND data->>'status'=$3 ORDER BY updated_at DESC,id",
      [owner, kind, status],
    );
    return result.rows.map((row) => row.data as T);
  }
  /** 按 data 里某个字符串字段过滤，用于「同一 owner 下按字段聚合」的场景（例如列出某用户的所有会话）。 */
  async listByField<T = Record<string, unknown>>(
    owner: string,
    kind: string,
    field: string,
    value: string,
  ): Promise<T[]> {
    const result = await this.db.query(
      `SELECT data FROM records WHERE owner=$1 AND kind=$2 AND data->>$3=$4 ORDER BY updated_at DESC,id`,
      [owner, kind, field, value],
    );
    return result.rows.map((row) => row.data as T);
  }
  /**
   * 取按某字段过滤的**最近 N 条**记录，并按 `orderBy` 升序返回，字段在 SQL 层投影。
   *
   * 用于模型上下文这类「只要最近几条小字段」的读取。频道每轮对话原本会把该频道
   * 全部消息（含体积很大的 `tools` 轨迹）拉回来再 `slice(-12)`，消息表越长出网量
   * 越大；这里把 LIMIT 与投影都下推到 SQL，单轮读取降到 KB 级。
   */
  async listRecentByField<T = Record<string, unknown>>(
    owner: string,
    kind: string,
    field: string,
    value: string,
    options: { limit: number; fields: string[]; orderBy: string },
  ): Promise<T[]> {
    if (options.limit <= 0) return [];
    for (const name of [field, options.orderBy])
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error(`Invalid field name: ${name}`);
    const projection = this.projection(options.fields);
    const result = await this.db.query(
      `SELECT jsonb_build_object(${projection}) AS data FROM (
         SELECT data FROM records
         WHERE owner=$1 AND kind=$2 AND data->>$3=$4
         ORDER BY data->>$5 DESC, id DESC
         LIMIT $6
       ) recent
       ORDER BY data->>$5 ASC, data->>'id' ASC`,
      [owner, kind, field, value, options.orderBy, options.limit],
    );
    return result.rows.map((row) => row.data as T);
  }
  /**
   * 按字段过滤的倒序分页：取 `before` 之前（不含）的最新一页，返回时恢复升序。
   *
   * 频道历史接口原来先 `listByField` 取回整表再在 JS 里分页，消息越多每次打开越慢
   * 且出网量随表增长；这里把 LIMIT 与游标条件下推到 SQL，单次只取一页。
   */
  async listPageByField<T extends { id?: string }>(
    owner: string,
    kind: string,
    field: string,
    value: string,
    options: { limit: number; before?: string; orderBy: string },
  ): Promise<{ rows: T[]; hasMore: boolean; before: string | null } | { missing: true }> {
    if (options.limit <= 0) return { rows: [], hasMore: false, before: null };
    for (const name of [field, options.orderBy])
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error(`Invalid field name: ${name}`);
    const params: unknown[] = [owner, kind, field, value, options.orderBy];
    let cursor = "";
    if (options.before) {
      const cursorRow = await this.db.query(
        "SELECT data->>$3 AS ord FROM records WHERE owner=$1 AND kind=$2 AND id=$4 AND data->>$5=$6",
        [owner, kind, options.orderBy, options.before, field, value],
      );
      const ord = (cursorRow.rows[0] as { ord?: unknown } | undefined)?.ord;
      if (typeof ord !== "string") return { missing: true };
      cursor = " AND (data->>$5, id) < ($6, $7)";
      params.push(ord, options.before);
    }
    params.push(options.limit + 1);
    const result = await this.db.query(
      `SELECT data FROM records
       WHERE owner=$1 AND kind=$2 AND data->>$3=$4${cursor}
       ORDER BY data->>$5 DESC, id DESC
       LIMIT $${params.length}`,
      params,
    );
    const rows = result.rows.map((row) => row.data as T);
    const hasMore = rows.length > options.limit;
    const kept = rows.slice(0, options.limit).reverse();
    return {
      rows: kept,
      hasMore,
      before: hasMore ? (kept[0]?.id ?? null) : null,
    };
  }
  /**
   * 记录库里出现过的所有 owner（records 主键第一列，跨所有 kind）。
   *
   * 与 `owners(kind)` 的区别：那个只在某个 kind 内去重，适合「按 kind 维护」；
   * 这个不分 kind，用于「必须覆盖所有用户」的一次性任务，例如把 CopilotKit 里的
   * 存量单聊历史回填进归档。只读、去重。
   */
  async allOwners(): Promise<string[]> {
    const result = await this.db.query("SELECT DISTINCT owner FROM records ORDER BY owner");
    return result.rows.map((row) => (row as unknown as { owner: string }).owner);
  }
  async put<T extends { id: string }>(owner: string, kind: string, value: T): Promise<T> {
    await this.db.query(
      "INSERT INTO records(owner,kind,id,data) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(owner,kind,id) DO UPDATE SET data=excluded.data,updated_at=now()",
      [owner, kind, value.id, JSON.stringify(value)],
    );
    return value;
  }
  /**
   * 全局使用计数 +1（跨所有用户共享同一个计数键）。
   *
   * 为什么单独一张表：这是跨账号的全局累计（市场卡片「N 次使用 / N 次导入」），
   * 与 records 的「按 owner 隔离」语义不同。用一条 SQL 的
   * `ON CONFLICT ... count = count + 1` 原子自增，避免「读-改-写」在并发下丢计数。
   * 计数键由调用方按「类别:标识」约定（如 `skill:xxx`），前缀在 usage.ts 里统一拼。
   */
  async bumpCounter(id: string): Promise<number> {
    const result = await this.db.query(
      "INSERT INTO usage_counters(id,count) VALUES($1,1) ON CONFLICT(id) DO UPDATE SET count=usage_counters.count+1,updated_at=now() RETURNING count",
      [id],
    );
    return Number(
      (result.rows[0] as unknown as { count?: number | string } | undefined)?.count ?? 0,
    );
  }
  /** 读取全部使用计数（计数键 → 次数），供市场卡片统一展示。 */
  async readCounters(): Promise<Record<string, number>> {
    const result = await this.db.query("SELECT id,count FROM usage_counters");
    const counters: Record<string, number> = {};
    for (const row of result.rows) {
      const { id, count } = row as unknown as { id: string; count: number | string };
      counters[id] = Number(count);
    }
    return counters;
  }
  async remove(owner: string, kind: string, id: string): Promise<void> {
    await this.db.query("DELETE FROM records WHERE owner=$1 AND kind=$2 AND id=$3", [
      owner,
      kind,
      id,
    ]);
  }
  async compareAndSwap<T>(
    owner: string,
    kind: string,
    id: string,
    expected: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<T | null> {
    const result = await this.db.query(
      "UPDATE records SET data=data || $5::jsonb,updated_at=now() WHERE owner=$1 AND kind=$2 AND id=$3 AND data @> $4::jsonb RETURNING data",
      [owner, kind, id, JSON.stringify(expected), JSON.stringify(patch)],
    );
    return (result.rows[0]?.data as T | undefined) ?? null;
  }
  // Update only the selected checkbox against the current row, preserving concurrent
  // additions, renames, reordering and other milestones' completion state.
  async setMilestoneDone<T>(
    owner: string,
    goalId: string,
    milestoneId: string,
    done: boolean,
    completedAt = new Date().toISOString(),
  ) {
    const result = await this.db.query(
      `UPDATE records SET data=jsonb_set(data, '{milestones}', (
        SELECT jsonb_agg(CASE WHEN item->>'id'=$3 THEN
          CASE WHEN $4::boolean
            THEN (item - 'completedAt') || jsonb_build_object('done', true, 'completedAt', $5::text)
            ELSE (item - 'completedAt') || jsonb_build_object('done', false)
          END
          ELSE item END ORDER BY ordinal)
        FROM jsonb_array_elements(data->'milestones') WITH ORDINALITY AS milestones(item, ordinal)
      )), updated_at=now()
      WHERE owner=$1 AND kind='goals' AND id=$2
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(data->'milestones') item WHERE item->>'id'=$3)
      RETURNING data`,
      [owner, goalId, milestoneId, done, completedAt],
    );
    return (result.rows[0]?.data as T | undefined) ?? null;
  }
  async insertIfAbsent<T extends { id: string }>(
    owner: string,
    kind: string,
    value: T,
  ): Promise<T | null> {
    const result = await this.db.query(
      "INSERT INTO records(owner,kind,id,data) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING RETURNING data",
      [owner, kind, value.id, JSON.stringify(value)],
    );
    return (result.rows[0]?.data as T | undefined) ?? null;
  }
  async scan<T>(kind: string, fields?: string[]): Promise<{ owner: string; value: T }[]> {
    const value = fields ? `jsonb_build_object(${this.projection(fields)})` : "data";
    const result = await this.db.query(
      `SELECT jsonb_build_object('owner',owner,'value',${value}) AS data FROM records WHERE kind=$1 ORDER BY updated_at ASC`,
      [kind],
    );
    return result.rows.map((row) => row.data as { owner: string; value: T });
  }
  /**
   * 跨 owner 按 kind + 状态列表扫描，用于 worker 只拾取「可能需要处理」的任务。
   *
   * 为什么不直接用 scan：worker 每 1 秒轮询一次，若每次都把全量 tasks（含已完成/
   * 失败/暂停的历史记录）从数据库拉回，单条 891KB × 86400 次/天 ≈ 77GB/天的出网流量，
   * 会很快耗尽 Supabase 的 Egress 配额。这里把终态记录过滤在 SQL 层，只返回活跃状态
   * （queued/scheduled/running/waiting_approval）的少量记录，流量降到接近零。
   *
   * 时间相关的二次过滤（scheduled 是否到点、running 租约是否过期）仍由调用方在 JS 层做，
   * 因为那部分逻辑依赖当前时间且需要和 inFlight 集合联动，放 SQL 里反而不直观。
   */
  async scanByStatuses<T>(
    kind: string,
    statuses: string[],
    fields?: string[],
  ): Promise<{ owner: string; value: T }[]> {
    if (statuses.length === 0) return [];
    const placeholders = statuses.map((_, i) => `$${i + 2}`).join(",");
    const value = fields ? `jsonb_build_object(${this.projection(fields)})` : "data";
    const result = await this.db.query(
      `SELECT jsonb_build_object('owner',owner,'value',${value}) AS data
       FROM records
       WHERE kind=$1 AND data->>'status' IN (${placeholders})
       ORDER BY updated_at ASC`,
      [kind, ...statuses],
    );
    return result.rows.map((row) => row.data as { owner: string; value: T });
  }
  /**
   * 扫描「已成功但尚未发布结果」的任务 id（只取 owner/id，不取 data 正文）。
   *
   * 维护任务每 60 秒做一次补偿发布（进程在提交结果后崩溃的重启兜底）。正常运行时应为空：
   * 任务发布后会在 publishOutcome 里打上 publishedAt 标记，这里在 SQL 层把它排除掉。
   * 只取 id 而不取正文，是因为单条任务正文约 28KB，几十条即 ~1MB，慢网下整体传输会
   * 超过 50 秒，既费 Egress 也会触发查询超时；按 id 逐条取用则单条可控、失败也只影响一条。
   */
  async scanPendingOutcomeTaskIds(): Promise<{ owner: string; id: string }[]> {
    const result = await this.db.query(
      `SELECT owner, id FROM records
       WHERE kind='tasks' AND data->>'status'='succeeded' AND data->>'publishedAt' IS NULL
       ORDER BY updated_at ASC`,
    );
    return result.rows.map((row) => {
      const record = row as { owner: string; id: string };
      return { owner: record.owner, id: record.id };
    });
  }
  /**
   * 跨 owner 按 kind + id 取一条记录。
   *
   * 公开分享页访问者不知道记录属于谁，只能凭不可猜的随机 id 反查；
   * id 由服务端生成（高熵随机串），因此不需要再结合 owner 做隔离。
   */
  async getByKindAndId<T = Record<string, unknown>>(
    kind: string,
    id: string,
  ): Promise<{ owner: string; value: T } | null> {
    const result = await this.db.query(
      "SELECT jsonb_build_object('owner',owner,'value',data) AS data FROM records WHERE kind=$1 AND id=$2 LIMIT 1",
      [kind, id],
    );
    return (result.rows[0]?.data as { owner: string; value: T } | undefined) ?? null;
  }
  /** 某 kind 下去重后的 owner 列表（用于「对每个 owner 执行一次维护」的遍历）。 */
  async owners(kind: string): Promise<string[]> {
    // `ORDER BY owner` sorts the plain text column that is already in the DISTINCT
    // output, which works on both PGlite and real PostgreSQL. The previous
    // `ORDER BY data` referenced a jsonb alias that shadowed the table's `data`
    // column; real PostgreSQL rejects it with 42P10 (invalid_column_reference).
    const result = await this.db.query(
      "SELECT DISTINCT owner FROM records WHERE kind=$1 ORDER BY owner",
      [kind],
    );
    return result.rows.map((row) => (row as unknown as { owner: string }).owner);
  }
  async claim<T>(owner: string, id: string, status: string, now: string): Promise<T | null> {
    const result = await this.db.query(
      `UPDATE records AS action SET data=jsonb_set(data,'{status}',$4::jsonb),updated_at=now()
       WHERE owner=$1 AND kind='actions' AND id=$2 AND data->>'status'='awaiting_review'
       AND (data->>'expiresAt')::timestamptz>$3::timestamptz
       AND ($4::jsonb <> '"executing"'::jsonb OR data->>'taskId' IS NULL OR EXISTS (
         SELECT 1 FROM records task WHERE task.owner=action.owner AND task.kind='tasks'
         AND task.id=action.data->>'taskId' AND task.data->>'status' IN ('running','waiting_approval')
       )) RETURNING data`,
      [owner, id, now, JSON.stringify(status)],
    );
    return (result.rows[0]?.data as T | undefined) ?? null;
  }
  async recoverInterruptedActions(): Promise<void> {
    await this.db.query(
      `UPDATE records SET data=data || '{"status":"outcome_unknown","error":"Server restarted during execution. Check the provider before creating another action."}'::jsonb WHERE kind='actions' AND data->>'status'='executing'`,
    );
  }
  /**
   * 复核只在一段时间内等你的答复。过期的复核不再等任何人，交回给调用方收尾，
   * 免得它一直以「待确认」的身份点亮「通知」上的提示。
   */
  async expireStaleActions<T extends { taskId?: string }>(
    now: string,
  ): Promise<{ owner: string; value: T }[]> {
    const result = await this.db.query(
      `UPDATE records SET data=data || '{"status":"expired"}'::jsonb,updated_at=now()
       WHERE kind='actions' AND data->>'status'='awaiting_review'
       AND (data->>'expiresAt')::timestamptz <= $1::timestamptz
       RETURNING jsonb_build_object('owner',owner,'value',data) AS data`,
      [now],
    );
    return result.rows.map((row) => row.data as { owner: string; value: T });
  }
  async take<T>(owner: string, kind: string, id: string): Promise<T | null> {
    const result = await this.db.query(
      "DELETE FROM records WHERE owner=$1 AND kind=$2 AND id=$3 RETURNING data",
      [owner, kind, id],
    );
    return (result.rows[0]?.data as T | undefined) ?? null;
  }
  /**
   * 向事件日志追加一条事件（追加式，只进不出，P0「事件日志」基础设施）。
   *
   * 事件的版本号是该 stream 内从上一位+1 而来，用 `INSERT ... SELECT` 原子算出，
   * 两个并发追加会撞出相同的 version，靠 UNIQUE(stream_kind,stream_id,version)
   * 约束让后到者失败并重试——与 tasks 的 SQL 租约 CAS 同一套乐观并发哲学。
   *
   * 事件日志是旁路审计（append-only），不参与任务主状态的事务，写入失败仅记日志
   * 不影响任务执行——符合 PRD §7「并行双写灰度切换」的第一步。
   */
  async appendEvent(
    owner: string,
    streamKind: string,
    streamId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<{ seq: string; version: number }> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const result = await this.db.query(
          `INSERT INTO events(owner,stream_kind,stream_id,version,event_type,payload)
           SELECT $1,$2,$3,COALESCE(MAX(version),0)+1,$4,$5::jsonb
           FROM events WHERE stream_kind=$2 AND stream_id=$3
           RETURNING seq,version`,
          [owner, streamKind, streamId, eventType, JSON.stringify(payload)],
        );
        const row = result.rows[0] as unknown as { seq?: string; version?: number };
        // 注意：INSERT...SELECT 某些实现里 max 没法拿到？不会——RETURNING 一定带版本号。
        return { seq: String(row.seq ?? ""), version: row.version ?? 0 };
      } catch (error) {
        // 唯一约束冲突（23505）= 并发追加撞了版本号，重算重试；其余错误原样抛出。
        if ((error as { code?: string }).code === "23505") continue;
        throw error;
      }
    }
    throw new Error("Could not append event: version conflicts exhausted");
  }
  /**
   * 按版本升序读回某个 stream 的完整事件流，用于审计与「读投影」重放。
   */
  async readEvents<T = Record<string, unknown>>(
    streamKind: string,
    streamId: string,
  ): Promise<
    {
      owner: string;
      version: number;
      eventType: string;
      payload: T;
      occurredAt: string;
    }[]
  > {
    const result = await this.db.query(
      `SELECT owner,version,event_type as "eventType",payload,occurred_at as "occurredAt"
       FROM events WHERE stream_kind=$1 AND stream_id=$2 ORDER BY version ASC`,
      [streamKind, streamId],
    );
    return result.rows.map(
      (row) =>
        row as unknown as {
          owner: string;
          version: number;
          eventType: string;
          payload: T;
          occurredAt: string;
        },
    );
  }
  /**
   * 「读投影」重建：把任务的事件流按顺序重放，合成当前状态（校验/恢复工具）。
   * records 表仍是任务的主读模型，本方法不写任何东西——用于排查与人工恢复。
   * 未知事件类型被忽略，保证向后兼容。返回 null 表示该任务没有事件。
   */
  async rebuildTask(_owner: string, taskId: string): Promise<Record<string, unknown> | null> {
    const events = await this.readEvents("task", taskId);
    if (events.length === 0) return null;
    const state: Record<string, unknown> = {};
    for (const event of events) {
      const patch = event.payload as Record<string, unknown>;
      switch (event.eventType) {
        case "task_created":
          Object.assign(state, patch);
          break;
        case "task_claimed":
          Object.assign(state, {
            status: "running",
            leaseId: patch.leaseId,
            leaseUntil: patch.leaseUntil,
            attempts: patch.attempts,
          });
          break;
        case "task_checkpointed":
          Object.assign(state, patch);
          break;
        case "task_completed":
          Object.assign(state, { status: "succeeded", leaseId: null, leaseUntil: null }, patch);
          break;
        case "task_failed":
          Object.assign(state, { status: "failed", leaseId: null, leaseUntil: null }, patch);
          break;
        case "task_cancelled":
        case "task_paused":
        case "task_resumed":
        case "task_re_enqueued":
          Object.assign(
            state,
            {
              status: event.eventType === "task_paused" ? "paused" : "queued",
              leaseId: null,
              leaseUntil: null,
            },
            patch,
          );
          break;
        default:
          break;
      }
    }
    return state;
  }
  /**
   * 事件订阅驱动（P1-2）的基础设施：读全局事件序号游标。
   *
   * events 的 seq 是 BIGSERIAL 全局单调递增（跨 stream）。维护补偿用「记住上次消费到
   * 的 seq、下次只读更大 seq 的增量」替代对 records 的全表扫描，把 Egress 从「全量
   * 拉回」降到「只拉新落的事件」。
   */
  async latestEventSeq(): Promise<string> {
    const result = await this.db.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM events");
    const row = result.rows[0] as unknown as { seq?: string | number };
    return String(row.seq ?? "0");
  }
  /**
   * 按全局 seq 增量读事件（跨 stream），按 seq 升序返回，用于事件订阅式维护补偿。
   * `afterSeq` 之后的、至多 `limit` 条；调用方推进游标到返回结果的最后一条 seq。
   */
  async readEventsSince(
    afterSeq: string,
    limit = 500,
  ): Promise<
    {
      seq: string;
      owner: string;
      streamKind: string;
      streamId: string;
      version: number;
      eventType: string;
      payload: Record<string, unknown>;
    }[]
  > {
    const result = await this.db.query(
      `SELECT seq::text AS seq, owner, stream_kind AS "streamKind", stream_id AS "streamId",
              version, event_type AS "eventType", payload
       FROM events WHERE seq > $1::bigint ORDER BY seq ASC LIMIT $2`,
      [afterSeq, limit],
    );
    return result.rows.map(
      (row) =>
        row as unknown as {
          seq: string;
          owner: string;
          streamKind: string;
          streamId: string;
          version: number;
          eventType: string;
          payload: Record<string, unknown>;
        },
    );
  }
  /**
   * 追加（或覆盖同 seq 的）对话流事件，一条 SQL 写完一批。
   *
   * 回放窗口原先每 400ms 把整个事件数组（最多 2000 条 / 8MB）重写成 records 里的一行；
   * 改成按事件追加后，每次只写这一批新事件。同一 seq 以后写为准，与旧快照「重复 seq
   * 保留最后一份」的语义一致。
   */
  async appendStreamEvents(
    owner: string,
    threadId: string,
    events: readonly { seq: number; ts: string; runId: string; event: unknown }[],
  ): Promise<void> {
    if (events.length === 0) return;
    await this.db.query(
      `INSERT INTO conversation_stream_events(owner,thread_id,seq,ts,run_id,event)
       SELECT $1,$2,(item->>'seq')::bigint,item->>'ts',COALESCE(item->>'runId',''),item->'event'
       FROM jsonb_array_elements($3::jsonb) AS item
       ON CONFLICT(owner,thread_id,seq) DO UPDATE SET ts=excluded.ts,run_id=excluded.run_id,event=excluded.event`,
      [owner, threadId, JSON.stringify(events)],
    );
  }
  /** 读回某线程最新的 `limit` 条对话流事件，按 seq 升序返回。 */
  async readStreamEvents<T = Record<string, unknown>>(
    owner: string,
    threadId: string,
    limit: number,
  ): Promise<T[]> {
    if (limit <= 0) return [];
    const result = await this.db.query(
      `SELECT data FROM (
         SELECT seq, jsonb_build_object('seq',seq,'ts',ts,'runId',run_id,'event',event) AS data
         FROM conversation_stream_events WHERE owner=$1 AND thread_id=$2
         ORDER BY seq DESC LIMIT $3
       ) tail ORDER BY seq ASC`,
      [owner, threadId, limit],
    );
    return result.rows.map((row) => row.data as T);
  }
  /** 删掉已滑出回放窗口的事件（seq 小于 `beforeSeq`）。 */
  async pruneStreamEvents(owner: string, threadId: string, beforeSeq: number): Promise<void> {
    await this.db.query(
      "DELETE FROM conversation_stream_events WHERE owner=$1 AND thread_id=$2 AND seq<$3",
      [owner, threadId, beforeSeq],
    );
  }
  close(): Promise<void> {
    return this.db.close();
  }
  async updateCredential(owner: string, connectionId: string, secret: string): Promise<boolean> {
    const result = await this.db.query(
      "UPDATE records SET data=jsonb_set(data,'{secret}',$3::jsonb),updated_at=now() WHERE owner=$1 AND kind='credentials' AND id='google' AND data->>'connectionId'=$2 RETURNING data",
      [owner, connectionId, JSON.stringify(secret)],
    );
    return result.rows.length === 1;
  }
}

/**
 * 连接串是否需要补一个「加密」默认值。
 *
 * 托管 Postgres（Supabase、Render Postgres）一律要求 TLS，但控制台给出的连接串默认
 * **不带** `sslmode`；node-postgres 在这种情况下走明文，会被服务端直接拒绝。本机
 * （localhost/127.0.0.1/::1）通常没有 TLS，保持原样以不影响本地开发。若连接串里已显式
 * 写了 `sslmode`/`ssl`，一律以它为准（`parse()` 的结果会覆盖传入的 ssl 选项）。
 */
function needsDefaultTls(connectionString: string): boolean {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    // 不是标准 URL（如 libpq 的 key=value 形式），交给 pg 自行解析，不做假设。
    return false;
  }
  const host = url.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return false;
  return !url.searchParams.has("sslmode") && !url.searchParams.has("ssl");
}

/** Idle clients can be disconnected by a database restart; without a listener pg's `error` event crashes the process. */
export function createPool(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    // 上限从 5 提到 10：打开页面时前端会并发请求多个接口，每个接口内部又会并发发多条
    // 查询；上限太低会让这些查询互相排队，把异地往返的延迟成倍放大。
    // 托管 Postgres（Supabase Supavisor 6543）在服务端做连接复用，客户端 10 条连接负担很小。
    max: 10,
    // 保留 2 条常驻连接：异地库（本机→新加坡、Render→新加坡）首次建连要先做 TCP+TLS
    // 握手，实测冷启动一次要 1 秒以上；只留「上限」不留「下限」时，空闲 30 秒后连接被
    // 回收，下一次打开页面又从头付这笔握手钱。至少留 2 条后，打开会话/刷新的首包不再等它。
    min: 2,
    // 连接池超时策略：长跑的服务（如本机 dev 连续跑数小时）里，池中的连接可能被
    // 代理（Stash/Clash 的 TUN 模式）或 NAT 静默掐断，表现为连接还在但发出去没有回音。
    // 没有超时的话，请求会一直挂在等连接/等结果上，前端就停在「正在打开你的工作区…」。
    // 下面四项让坏连接被主动发现并回收，而不是无限等待：
    // · connectionTimeoutMillis：等不到空闲连接就报错，别把请求永远挂起。
    // · idleTimeoutMillis：空闲超过 30s 的连接主动关闭，下次用时重建（回收被掐断的旧连接）。
    // · keepAlive：开 TCP keepalive，让内核帮我们探测对端是否已经失联。
    // · query_timeout / statement_timeout：单条查询的上限，避免慢查询占死连接。
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    query_timeout: 15_000,
    statement_timeout: 15_000,
    // 远程库默认启用 TLS，粘贴 Supabase 连接串即可跑通；想改成严格校验 CA，
    // 在连接串里显式加 `?sslmode=verify-full` 覆盖此默认值即可。
    ...(needsDefaultTls(connectionString) ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  pool.on("error", (error) => backgroundFailure("postgres pool", error));
  return pool;
}

/**
 * 远端记录库（Supabase/Render Postgres）启动建连的重试上限与退避基数。
 *
 * 为什么要重试：记录库在异地，且本机常经代理（Clash/Stash 的 TUN 模式）转发。代理切换、
 * NAT 超时、Supabase pooler 在握手瞬间断开 TCP，都会让 `pool.query` 抛
 * `Error: Connection terminated unexpectedly`（对端发 FIN，客户端还没发完就断了）。
 * 这类抖动重试一次通常就过；而 `index.ts` 拿到异常会直接 `process.exit(1)`，
 * 于是「一次网络抖动 = 服务起不来」——本地 PGlite 分支有自愈，远端分支此前没有。
 *
 * 次数与退避在 2026-12-31 调整过一次：本地实测代理（Clash/Stash TUN）节点切换时，
 * 故障窗口能持续半分钟以上，3 次重试（1s/2s，每次还要先耗掉 10s 建连超时）全部落进窗口内，
 * 服务照旧起不来。改成 5 次 + 分级退避（1s/2s/4s/8s）后，约 1 分钟内的抖动都能自愈。
 */
const REMOTE_CONNECT_ATTEMPTS = 5;
const REMOTE_CONNECT_BACKOFF_MS = 1_000;

/**
 * 判断错误是否属于「重试有意义」的网络层瞬时故障。
 *
 * 只认网络类错误码与固定文案：鉴权失败（28P01）、库不存在（3D000）、连接数超限等
 * 重试无用甚至有害（配错的连接串会让启动白白多等好几秒），一律原样抛出、立即失败。
 */
const TRANSIENT_PG_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "08000",
  "08003",
  "08006",
  "08P01",
  "57P01",
  "57P02",
  "57P03",
]);
function isTransientConnectionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && TRANSIENT_PG_CODES.has(code)) return true;
  const message = error instanceof Error ? error.message : "";
  return /Connection terminated|connection timeout|timeout expired|socket hang up/i.test(message);
}

/**
 * 打开远端 Postgres 记录库：建池 → 建表，遇到瞬时网络故障按次数退避重试。
 *
 * 每次失败都先把当次的连接池 `end()` 掉再重试，避免坏连接留在池里；成功即返回。
 */
async function openRemote(databaseUrl: string): Promise<Store> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= REMOTE_CONNECT_ATTEMPTS; attempt++) {
    const pool = createPool(databaseUrl);
    const database: Database = {
      query: async (sql, params) => pool.query(sql, params),
      close: () => pool.end(),
    };
    try {
      await applySchema((sql) => database.query(sql));
      return new Store(database);
    } catch (error) {
      lastError = error;
      await database.close().catch(() => undefined);
      if (attempt === REMOTE_CONNECT_ATTEMPTS || !isTransientConnectionError(error))
        throw decorateConnectFailure(error);
      const backoffMs = REMOTE_CONNECT_BACKOFF_MS * 2 ** (attempt - 1);
      console.error(
        `[LingWu] 远端记录库建连失败（第 ${attempt}/${REMOTE_CONNECT_ATTEMPTS} 次），${backoffMs}ms 后重试 · ${describeError(error).slice(0, 200)}`,
      );
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw decorateConnectFailure(lastError);
}

/**
 * 给「重试耗尽仍连不上」的错误补一句人话提示。
 *
 * 这条路径的错误通常是 pg 连接池自己抛的 `Connection terminated due to connection timeout`
 * （没有任何 `code`），看到的人很容易误以为是连接串配错了。日志里点明「网络/代理」这个
 * 唯一可能的方向，并给出排查动作，避免每次都靠翻代码猜。
 */
function decorateConnectFailure(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (!/connection timeout|Connection terminated|socket hang up|timeout expired/i.test(message))
    return error;
  const hint =
    "记录库在超时时间内没握上手（多为本机网络/代理抖动，不是连接串配错）。" +
    "排查顺序：① 切换代理节点或临时关闭 TUN 模式后重跑；② 确认 Supabase 项目未被暂停；" +
    "③ 若改过库地址，核对 .env 里的 DATABASE_URL。";
  return error instanceof Error ? new Error(`${message} · ${hint}`, { cause: error }) : error;
}

/** 归档目录命名：`<postgres 目录名>.corrupt-<时间戳>`，与历史人工归档（`postgres.corrupt-20261028`）保持一致。 */
const CORRUPT_SUFFIX = ".corrupt-";
/** 重建所需的余量下限：低于它 PGlite 初始化写不进去，只能继续腾空间。 */
const REBUILD_FREE_BYTES = 64 * 1024 * 1024;

/** 目录所在卷的剩余字节数；读不到返回 null。 */
async function freeBytes(path: string): Promise<number | null> {
  try {
    const stats = await statfs(path);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

/** 剩余空间的人类可读文本。磁盘写满时 WASM Postgres 只会抛不透明的 Aborted()，把余量补进日志才分得清原因。 */
async function freeSpace(path: string): Promise<string> {
  const bytes = await freeBytes(path);
  return bytes === null ? "未知" : `${Math.round(bytes / 1024 / 1024)} MiB`;
}

/**
 * 清理更早的损坏归档，只保留 `keep`（未指定时保留最新一份）。
 *
 * 归档是整份 WASM Postgres 数据目录的副本。历史上每次损坏都靠人工 `mv` 归档、
 * 从不清理，多份累积正是持久盘被写满的主要来源；磁盘写满又会反过来让 PGlite 写不
 * 进去、再次损坏，形成「损坏 → 归档 → 更满 → 再损坏」的循环。
 */
async function pruneArchives(parent: string, prefix: string, keep: string | null) {
  const names = (await readdir(parent).catch(() => [])).filter(
    (name) => name.startsWith(prefix) && name !== keep,
  );
  names.sort();
  const keepName = keep ?? names.pop();
  await Promise.all(
    names
      .filter((name) => name !== keepName)
      .map((name) =>
        rm(join(parent, name), { recursive: true, force: true }).catch(() => undefined),
      ),
  );
}

/**
 * 打开嵌入式 PGlite 数据目录，打不开时自愈。
 *
 * PGlite 把 Postgres 编译成 WASM 直接跑在数据目录上。**持久盘写满**（Render 上
 * 1 GB 的 `lingwu-data`）是首要诱因：写入中途失败会让 `global/pg_control` 残留成
 * 半截文件，此后每次启动都只抛不透明的
 * `RuntimeError: Aborted(). Build with -sASSERTIONS for more info.`
 * ——Emscripten 不告诉我们原因（本地复现：截断控制文件就是这个报错）。数据目录在
 * 持久盘上重启不会自愈，服务会一直起不来。
 *
 * 自愈步骤：把损坏目录改名归档（不删除，留作取证）→ 清理更早的归档腾出空间
 * （改名本身不释放空间，所以腾地方靠删旧归档）→ 换全新空目录重建。重建后仍打不开
 * 说明磁盘真的满了，此时连本次归档一并删除，优先保证服务能起来；再失败才抛错。
 */
async function openEmbedded(dataDir: string | undefined): Promise<PGlite> {
  if (!dataDir) {
    const embedded = new PGlite(dataDir);
    await embedded.waitReady;
    return embedded;
  }
  const parent = dirname(dataDir);
  const name = basename(dataDir);
  const prefix = `${name}${CORRUPT_SUFFIX}`;
  await mkdir(parent, { recursive: true, mode: 0o700 });
  // 每次启动先清理陈旧归档，只留最新一份；顺带把此前遗留的归档空间收回来。
  await pruneArchives(parent, prefix, null);
  try {
    const embedded = new PGlite(dataDir);
    await embedded.waitReady;
    return embedded;
  } catch (error) {
    const backup = `${prefix}${new Date().toISOString().replace(/[:.]/g, "-")}`;
    console.error(
      `[LingWu] 本地数据库打不开（磁盘可用 ${await freeSpace(parent)}），已把损坏目录归档为 ${backup} 并重建 · ${describeError(error).slice(0, 200)}`,
    );
    // 归档 = 改名，不占新空间；真正的空间来自清理更早的归档。
    await rename(dataDir, join(parent, backup)).catch(() => undefined);
    await pruneArchives(parent, prefix, backup);
    const remaining = await freeBytes(parent);
    if (remaining !== null && remaining < REBUILD_FREE_BYTES) {
      console.error(
        `[LingWu] 磁盘仅剩 ${Math.round(remaining / 1024 / 1024)} MiB，连本次损坏归档一并删除以腾出空间`,
      );
      await rm(join(parent, backup), { recursive: true, force: true }).catch(() => undefined);
    }
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    try {
      const embedded = new PGlite(dataDir);
      await embedded.waitReady;
      return embedded;
    } catch (retryError) {
      console.error(
        `[LingWu] 重建后的空目录依然打不开，通常是磁盘写满或只读 · ${dataDir} · 磁盘可用 ${await freeSpace(parent)} · ${describeError(retryError).slice(0, 200)}`,
      );
      throw retryError;
    }
  }
}

/**
 * 建表语句（records / events / usage_counters / conversation_stream_events），幂等（IF NOT EXISTS）。
 *
 * 独立抽出来是为了让「建库」只有一个来源：`createStore` 启动时执行它，
 * 数据迁移脚本（`migrate-to-postgres.ts`）也执行它，避免两处 DDL 各写一份而漂移。
 * events 的 UNIQUE(stream_kind,stream_id,version) 兜住并发追加，和 records 的 CAS 同一哲学。
 */
export const SCHEMA_STATEMENTS = [
  "CREATE TABLE IF NOT EXISTS records(owner text NOT NULL,kind text NOT NULL,id text NOT NULL,data jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(owner,kind,id))",
  "CREATE TABLE IF NOT EXISTS events(seq BIGSERIAL PRIMARY KEY,owner text NOT NULL,stream_kind text NOT NULL,stream_id text NOT NULL,version integer NOT NULL,event_type text NOT NULL,payload jsonb NOT NULL,occurred_at timestamptz NOT NULL DEFAULT now(),UNIQUE(stream_kind,stream_id,version))",
  "CREATE TABLE IF NOT EXISTS usage_counters(id text PRIMARY KEY,count bigint NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now())",
  // 对话流回放窗口的逐事件存储；`ts` 存原始 ISO 文本，回放时与写入时逐字一致。
  "CREATE TABLE IF NOT EXISTS conversation_stream_events(owner text NOT NULL,thread_id text NOT NULL,seq bigint NOT NULL,ts text NOT NULL,run_id text NOT NULL DEFAULT '',event jsonb NOT NULL,PRIMARY KEY(owner,thread_id,seq))",
] as const;

/**
 * 依次执行建表语句。
 *
 * 托管 Postgres 上 server 与 worker 同时首次启动时，并发的 `CREATE TABLE IF NOT EXISTS`
 * 仍可能撞出 pg_type 唯一键（23505）或「表已存在」（42P07）。对方已经建好了表，
 * 这两种错误可以安全忽略，不该让进程启动失败。
 */
export async function applySchema(query: (sql: string) => Promise<unknown>): Promise<void> {
  for (const statement of SCHEMA_STATEMENTS) {
    try {
      await query(statement);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "23505" || code === "42P07") continue;
      throw error;
    }
  }
}

export async function createStore(
  options: { dataDir?: string; databaseUrl?: string } = {},
): Promise<Store> {
  if (options.databaseUrl) return openRemote(options.databaseUrl);
  const embedded = await openEmbedded(options.dataDir);
  const database: Database = {
    query: (sql, params) => embedded.query<Row>(sql, params),
    close: () => embedded.close(),
  };
  await applySchema((sql) => database.query(sql));
  return new Store(database);
}
