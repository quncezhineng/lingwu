-- 分享表 lingwu_shares 增加「内容块」列：一次分享可以包含多段提问与回复。
--
-- 背景：改造前一条分享只存一条 question + answer。新的分享流程让用户在对话里
--   勾选任意多个「提问」和「回复」块，再生成链接，因此需要按顺序保存这些块。
--
-- 做法：新增 segments jsonb 列，形如
--   [{"kind":"question","text":"..."},{"kind":"answer","text":"..."}, ...]
--   缺省空数组，表示这是一条改造前的单条分享（渲染时由服务端退回
--   「提问 + 回复」两块，见 apps/server/src/share-store.ts 的 shareSegments）。
--   question / answer 两列保留：服务端仍用它们做标题、meta description 与
--   纯文本摘要兜底，历史记录也不受影响。
--
-- 权限：不改动 0004_shares_private.sql 收紧后的访问控制——不加策略、不 grant
--   anon / authenticated，RLS 保持开启，仅服务端 service_role 读写。
--
-- 使用：在 Supabase 控制台 SQL Editor 粘贴执行，或 `supabase db push`。
--   可重复执行（add column if not exists）。

alter table public.lingwu_shares
  add column if not exists segments jsonb not null default '[]'::jsonb;

comment on column public.lingwu_shares.segments is
  '用户勾选的内容块，按对话顺序排列：[{"kind":"question"|"answer","text":"..."}]；空数组表示改造前的单条分享。';
