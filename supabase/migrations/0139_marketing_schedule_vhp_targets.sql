-- 0139_marketing_schedule_vhp_targets.sql
-- Menambahkan kolom `vhp_targets` (JSONB array) pada `public.marketing_schedule_items`
-- untuk menautkan setiap promo, event, atau program di /jadwal-marketing ke daftar menu POS,
-- jenis kamar (`zimkateg`), paket kamar, rate code, atau layanan FO resmi dari VHP Cloud (100% baca-saja).
--
-- Aman tanpa waktu henti (safe-db-migration):
-- - `ADD COLUMN ... NOT NULL DEFAULT '[]'::jsonb` memakai nilai bawaan non-volatil (metadata-only di PG 11+).
-- - CHECK constraint dipasang `NOT VALID` terlebih dahulu lalu divalidasi terpisah agar tidak menahan lock panjang.
-- - Seluruh kebijakan RLS (`ENABLE` + `FORCE`) dan trigger `_block_readonly_user_write` tetap berlaku penuh.

set local lock_timeout = '5s';

alter table public.marketing_schedule_items
  add column if not exists vhp_targets jsonb not null default '[]'::jsonb;

alter table public.marketing_schedule_items
  drop constraint if exists marketing_schedule_items_vhp_targets_check;

alter table public.marketing_schedule_items
  add constraint marketing_schedule_items_vhp_targets_check check (
    jsonb_typeof(vhp_targets) = 'array'
    and jsonb_array_length(vhp_targets) <= 30
  ) not valid;

alter table public.marketing_schedule_items
  validate constraint marketing_schedule_items_vhp_targets_check;

notify pgrst, 'reload schema';
