-- 0113_executive_pnl_and_direksi_readonly.sql
-- 1. Menambahkan dukungan nama akun 'direksi' pada helper baca-saja `_is_readonly_user` dan `eng_user_access`
--    (tetap menjaga kompatibilitas akun 'gm' dan 'owner' tanpa mencabut guard read-only).
-- 2. Memperluas daftar stream `vhp_cloud_sync_state` agar mencakup stream 'pnl' (P&L tutup buku + live harian).
-- 3. Menambah tabel fakta P&L baca-saja (`vhp_pnl_entries` & `vhp_pnl_month_status`) dengan RLS ketat,
--    REVOKE ALL FROM anon, authenticated, dan trigger `_block_readonly_user_write` (defense-in-depth).
-- Diterapkan ke DB lokal terlebih dahulu; rollout produksi dicatat di docs/plans/ROLLOUT_PRODUKSI.md.

set local lock_timeout = '5s';

create or replace function public._is_readonly_user(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('gm', 'owner', 'direksi');
$$;

revoke all on function public._is_readonly_user(text) from public;
grant execute on function public._is_readonly_user(text) to authenticated, service_role;

insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
select p.id, 'direksi', false, false, true, now(), 'migration:0113'
from public.properties p
on conflict (property_id, username) do update
set can_create_wo = false,
    can_engineer = false,
    can_view = true,
    updated_at = now(),
    updated_by = 'migration:0113';

-- Perluas check constraint stream pada vhp_cloud_sync_state agar menerima 'pnl'.
do $$
declare
  v_con text;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'vhp_cloud_sync_state'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%fo-turnover%'
  loop
    execute format('alter table public.vhp_cloud_sync_state drop constraint %I', v_con);
  end loop;
end;
$$;

alter table public.vhp_cloud_sync_state
  add constraint vhp_cloud_sync_state_stream_check
  check (stream in ('all', 'fo-turnover', 'pos-journal', 'fo-journal', 'receiving', 'occupancy', 'finance', 'pnl'));

-- Tabel fakta P&L VHP (bebas PII; menggabungkan Closed GL bulanan, jurnal GL harian, stock-out live, dan transfer gudang).
create table if not exists public.vhp_pnl_entries (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  period_month text not null check (period_month ~ '^\d{4}-\d{2}$'),
  entry_date date not null,
  source_kind text not null check (source_kind in ('closed_gl', 'gl_journal', 'stock_out', 'store_transfer')),
  jtype integer not null default -1,
  dept_no integer not null default 0,
  dept_name text not null default '',
  fs_type integer not null check (fs_type in (7, 8, 9, 10)),
  fibukonto text not null default '',
  account_name text not null default '',
  outlet_hint text,
  amount numeric(18,2) not null default 0,
  synced_at timestamptz not null default now()
);

create index if not exists idx_vhp_pnl_entries_prop_month_kind
  on public.vhp_pnl_entries (property_id, period_month, source_kind);

create index if not exists idx_vhp_pnl_entries_prop_date
  on public.vhp_pnl_entries (property_id, entry_date);

-- Status tutup buku & kesiapan jurnal bulanan per periode (memandu rekonsiliasi otomatis live -> final GL).
create table if not exists public.vhp_pnl_month_status (
  property_id uuid not null references public.properties(id) on delete cascade,
  period_month text not null check (period_month ~ '^\d{4}-\d{2}$'),
  status text not null check (status in ('closed_gl', 'gl_with_inv', 'live_provisional')),
  has_close_month boolean not null default false,
  has_out_to_gl boolean not null default false,
  has_jv_inv boolean not null default false,
  has_rcv_to_gl boolean not null default false,
  has_payroll boolean not null default false,
  accounting_close_date date,
  inventory_gl_date date,
  rcv_gl_date date,
  data_through date,
  version integer not null default 1 check (version >= 1),
  synced_at timestamptz not null default now(),
  primary key (property_id, period_month)
);

alter table public.vhp_pnl_entries enable row level security;
alter table public.vhp_pnl_month_status enable row level security;

drop policy if exists vhp_pnl_entries_read on public.vhp_pnl_entries;
create policy vhp_pnl_entries_read on public.vhp_pnl_entries
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists vhp_pnl_month_status_read on public.vhp_pnl_month_status;
create policy vhp_pnl_month_status_read on public.vhp_pnl_month_status
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

revoke all on table public.vhp_pnl_entries from public, anon, authenticated;
grant select on table public.vhp_pnl_entries to authenticated;
grant select, insert, update, delete on table public.vhp_pnl_entries to service_role;

revoke all on table public.vhp_pnl_month_status from public, anon, authenticated;
grant select on table public.vhp_pnl_month_status to authenticated;
grant select, insert, update, delete on table public.vhp_pnl_month_status to service_role;

drop trigger if exists trg_block_readonly_write on public.vhp_pnl_entries;
create trigger trg_block_readonly_write
  before insert or update or delete on public.vhp_pnl_entries
  for each statement execute function public._block_readonly_user_write();

drop trigger if exists trg_block_readonly_write on public.vhp_pnl_month_status;
create trigger trg_block_readonly_write
  before insert or update or delete on public.vhp_pnl_month_status
  for each statement execute function public._block_readonly_user_write();
