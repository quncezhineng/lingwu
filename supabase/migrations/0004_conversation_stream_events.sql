-- 对话流回放窗口改为逐事件存储。
--
-- 背景：ConversationStream 原来每 400ms 把整个回放窗口（最多 2000 条事件、上限 8MB）
-- 作为 records 表里 kind='conversation-streams' 的一行整体重写，一轮长回复要写几十 MB，
-- 是数据库写入量与费用的主要热点。现在每次 flush 只追加新事件，records 里那一行只保留
-- run 状态、消息时间等元数据。旧行里的 events 数组仍能读取，下一次写入时自动搬进本表。
--
-- 服务启动时 SCHEMA_STATEMENTS 也会 `CREATE TABLE IF NOT EXISTS` 同一张表；这里单独给出，
-- 便于上线前在 Supabase SQL Editor 先手工执行，避免 server 与 worker 首次并发建表。
-- 与 apps/server/src/db.ts 的 SCHEMA_STATEMENTS 保持一致。

create table if not exists public.conversation_stream_events (
  owner text not null,
  thread_id text not null,
  seq bigint not null,
  ts text not null,
  run_id text not null default '',
  event jsonb not null,
  primary key (owner, thread_id, seq)
);

comment on table public.conversation_stream_events is
  '单聊流事件回放窗口，每个 AG-UI 事件一行；只保留最近 2000 条 / 8MB，窗口外的行由服务端分批删除。';

-- 事件里是对话正文。服务端用 DATABASE_URL 的表属主身份读写（不受 RLS 限制）；
-- 开启 RLS 且不建任何策略，让 anon / authenticated 经 PostgREST 完全看不到这张表。
alter table public.conversation_stream_events enable row level security;
