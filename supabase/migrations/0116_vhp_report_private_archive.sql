-- 0116_vhp_report_private_archive.sql
-- Menambahkan tabel arsip privat baca-saja untuk pembuatan Marked VHP Report PDF custom periode
-- khusus akun GM dan Direksi (dengan nama tamu penuh sesuai keputusan pemilik 9 Des 2026):
-- 1. public.vhp_report_daily_archive   : arsip harian Night Audit (18 rf), OOO, dan forecast harian.
-- 2. public.vhp_report_gl_bs_accounts  : master COA (fs 1..11) beserta saldo tutup buku bulanan actual[0..11].
-- 3. public.vhp_report_gl_bs_movements : agregasi debit/kredit GL harian per (entry_date, jtype, fibukonto) untuk bulan terbuka.
-- 4. public.vhp_report_gl_vouchers     : header voucher jurnal General Cashier (jtype=5) untuk R177.
-- 5. public.vhp_report_master_snapshot : metadata hotel, htparam, departemen GL, gudang, pemasok, aset tetap, open bills, forecast 12 bln.
--
-- KEAMANAN KETAT:
-- Seluruh 5 tabel ini mengaktifkan RLS tanpa policy untuk anon/authenticated, menerapkan
-- REVOKE ALL FROM PUBLIC, anon, authenticated (hanya service_role yang berhak membaca/menulis),
-- serta memasang trigger trg_block_readonly_write (defense-in-depth).
-- Akses baca hanya melalui endpoint server-side GET /api/dashboard/export-vhp-pdf setelah
-- verifikasi sesi GM / Direksi / akses penuh.

set local lock_timeout = '5s';

-- Perluas CHECK constraint stream pada vhp_cloud_sync_state agar menerima seluruh stream operasional, katalog, dan 'report-archive'.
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
  check (stream in ('all', 'fo-turnover', 'pos-journal', 'fo-journal', 'receiving', 'occupancy', 'finance', 'pnl', 'inventory-master', 'pos-recipes', 'report-archive'));

-- 1. Arsip harian Night Audit, OOO, dan resplan harian (terkunci privat service_role-only).
create table if not exists public.vhp_report_daily_archive (
  property_id uuid not null references public.properties(id) on delete cascade,
  report_date date not null,
  nitehist_reports jsonb not null default '{}'::jsonb,
  out_of_order jsonb not null default '[]'::jsonb,
  resplan_rows jsonb not null default '[]'::jsonb,
  synced_at timestamptz not null default now(),
  primary key (property_id, report_date)
);

create index if not exists idx_vhp_report_daily_archive_prop_date
  on public.vhp_report_daily_archive (property_id, report_date desc);

-- 2. Master COA GL & saldo kumulatif/bulanan actual[0..11] per tahun fiskal (+ opening_balance dari last-yr[11]).
create table if not exists public.vhp_report_gl_bs_accounts (
  property_id uuid not null references public.properties(id) on delete cascade,
  fiscal_year integer not null check (fiscal_year between 2020 and 2100),
  fibukonto text not null,
  account_name text not null default '',
  fs_type integer not null check (fs_type between 0 and 15),
  dept_no integer not null default 0,
  dept_name text not null default '',
  opening_balance numeric(18,2) not null default 0,
  actual_months jsonb not null default '[]'::jsonb,
  synced_at timestamptz not null default now(),
  primary key (property_id, fiscal_year, fibukonto)
);

alter table public.vhp_report_gl_bs_accounts
  add column if not exists opening_balance numeric(18,2) not null default 0;

create index if not exists idx_vhp_report_gl_bs_accounts_prop_fy_fs
  on public.vhp_report_gl_bs_accounts (property_id, fiscal_year, fs_type);

-- 3. Mutasi debit/kredit GL harian per akun untuk bulan terbuka (memastikan Neraca imbang Rp 0,00 di rentang custom mana pun).
create table if not exists public.vhp_report_gl_bs_movements (
  property_id uuid not null references public.properties(id) on delete cascade,
  period_month text not null check (period_month ~ '^\d{4}-\d{2}$'),
  entry_date date not null,
  jtype integer not null,
  fibukonto text not null,
  debit numeric(18,2) not null default 0,
  credit numeric(18,2) not null default 0,
  synced_at timestamptz not null default now(),
  primary key (property_id, entry_date, jtype, fibukonto)
);

create index if not exists idx_vhp_report_gl_bs_movements_prop_month
  on public.vhp_report_gl_bs_movements (property_id, period_month, entry_date);

-- 4. Header voucher jurnal General Cashier (jtype=5) untuk R177.
create table if not exists public.vhp_report_gl_vouchers (
  property_id uuid not null references public.properties(id) on delete cascade,
  jnr integer not null,
  entry_date date not null,
  jtype integer not null default 5,
  refno text not null default '',
  description text not null default '',
  debit numeric(18,2) not null default 0,
  credit numeric(18,2) not null default 0,
  synced_at timestamptz not null default now(),
  primary key (property_id, jnr)
);

create index if not exists idx_vhp_report_gl_vouchers_prop_date
  on public.vhp_report_gl_vouchers (property_id, entry_date);

-- 5. Snapshot metadata hotel, parameter tutup buku, departemen GL, gudang, pemasok, aset tetap, open bills, & forecast 12 bulan.
create table if not exists public.vhp_report_master_snapshot (
  property_id uuid primary key references public.properties(id) on delete cascade,
  business_date date,
  accounting_close_date date,
  hotel_info jsonb not null default '{}'::jsonb,
  htparams jsonb not null default '{}'::jsonb,
  gl_departments jsonb not null default '[]'::jsonb,
  gl_fstypes jsonb not null default '[]'::jsonb,
  stores jsonb not null default '[]'::jsonb,
  suppliers jsonb not null default '[]'::jsonb,
  fixed_assets jsonb not null default '[]'::jsonb,
  open_bills jsonb not null default '[]'::jsonb,
  resplan_12m jsonb not null default '[]'::jsonb,
  h_rezept_count integer not null default 0,
  inventory_articles_count integer not null default 0,
  version integer not null default 1 check (version >= 1),
  synced_at timestamptz not null default now()
);

-- Kunci RLS penuh (tanpa policy untuk anon/authenticated) + REVOKE ALL + trigger read-only.
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    'vhp_report_daily_archive',
    'vhp_report_gl_bs_accounts',
    'vhp_report_gl_bs_movements',
    'vhp_report_gl_vouchers',
    'vhp_report_master_snapshot'
  ] loop
    execute format('alter table public.%I enable row level security', v_tbl);
    execute format('revoke all on table public.%I from public, anon, authenticated', v_tbl);
    execute format('grant select, insert, update, delete on table public.%I to service_role', v_tbl);
    execute format('drop trigger if exists trg_block_readonly_write on public.%I', v_tbl);
    execute format(
      'create trigger trg_block_readonly_write before insert or update or delete on public.%I for each statement execute function public._block_readonly_user_write()',
      v_tbl
    );
  end loop;
end;
$$;
