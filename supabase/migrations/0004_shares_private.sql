-- 收紧分享表 lingwu_shares 的访问权限：不再允许匿名/登录用户直接读表。
--
-- 问题：0002_shares.sql 给 anon / authenticated 开了 `select ... using (true)`。
--   Supabase 的 publishable（anon）key 本来就是公开的，拿到它就能通过 PostgREST
--   `GET /rest/v1/lingwu_shares?select=*` 一次列出全部分享正文，「id 不可枚举」的前提失效。
--
-- 现状核对（2026-12-10）：没有任何客户端直接读这张表。
--   - 写入：服务端 `apps/server/src/share-store.ts` 用 service_role 密钥 upsert；
--   - 读取：公开链接 `/s/:id`（HTML）与 `/s/:id/data`（Web 端 JSON）都由服务端
--     按 id 精确查询（`id=eq.<id>&limit=1`），同样用 service_role；
--   - 前端（apps/mobile、apps/desktop）不持有也不使用 Supabase key 访问此表。
--   因此撤掉 anon / authenticated 的读权限不影响任何现有功能。
--
-- 做法：删除公开读策略并回收表权限。RLS 保持开启且没有任何策略，
--   anon / authenticated 读写一律被拒；service_role 绕过 RLS，服务端行为不变。
--
-- 使用：在 Supabase 控制台 SQL Editor 粘贴执行，或 `supabase db push`。
--   可重复执行（drop ... if exists / revoke 幂等）。

drop policy if exists lingwu_shares_public_read on public.lingwu_shares;

revoke all on public.lingwu_shares from anon, authenticated;

alter table public.lingwu_shares enable row level security;

comment on table public.lingwu_shares is
  '灵悟对话分享：仅服务端 service_role 读写；公开链接由服务端按 id 取数，不对 anon 开放。';
