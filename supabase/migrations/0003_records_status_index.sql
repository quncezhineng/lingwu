-- 为 records 表的 status 字段建索引，加速 worker 按状态过滤任务的查询。
--
-- 背景：worker 每 1 秒轮询一次任务，原来用全表 scan 把所有 tasks 拉回再在 JS 层过滤，
-- 导致 Supabase Egress 快速耗尽（单天可达数十 GB）。改为 SQL 层按 status 过滤后，
-- 这个复合索引让查询只扫描活跃状态的少量行，进一步降低查询开销和出网流量。

create index if not exists records_kind_status_idx
  on public.records (kind, (data->>'status'));

comment on index public.records_kind_status_idx is
  '加速 worker 按 kind + status 过滤任务的查询，减少全表扫描的 Egress。';
