-- 0122_staff_ajo_ridwan_and_data_pull_queue.sql
-- Keputusan pemilik (11 Des 2026):
-- 1. Dua akun departemen baru: ajo (Sunset Beverage, gudang sg_bev) dan ridwan (Sunset Kitchen, gudang sg_food).
--    `_can_access_data_sheet_store`, `_is_data_sheets_only_user`, dan `_can_access_settings` didefinisikan ulang dari
--    0121 dengan dua akun itu saja yang ditambahkan; `staff-access-parity.test.ts` membaca definisi terakhir tiap fungsi.
-- 2. Tombol "Tarik Data Sekarang" terbuka untuk setiap akun yang membuka Daily Inventory. Supaya dua tekanan yang
--    bersamaan tidak menarik data dua kali sekaligus, tarikan dijalankan satu per satu lewat tabel antrean
--    `data_pull_queue`: tekanan saat tarikan lain sedang berjalan dicatat sebagai antrean, lalu tarikan yang sedang
--    berjalan otomatis mengulang sekali lagi untuk melayaninya. Tabel dan fungsinya hanya dipakai server (service_role).

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Gudang Daily Inventory per akun (0121 + ajo, ridwan)
-- ---------------------------------------------------------------------------

create or replace function public._can_access_data_sheet_store(p_username text, p_store text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_u text := lower(trim(coalesce(p_username, '')));
begin
  if v_u = '' then
    return false;
  end if;
  if public._is_dashboard_only_user(v_u) then
    return false;
  end if;
  case v_u
    when 'fadil' then return false;
    when 'farhan' then return p_store in ('eng');
    when 'devita' then return p_store in ('hk', 'laundry', 'eng');
    when 'gita' then return p_store in ('kitchen');
    when 'dian' then return p_store in ('kitchen');
    when 'rahadika' then return p_store in ('sg_food', 'sg_bev');
    when 'ajo' then return p_store in ('sg_bev');
    when 'ridwan' then return p_store in ('sg_food');
    when 'supomo' then return p_store in ('bar');
    when 'vino' then return p_store in ('dbc');
    when 'fadli' then return p_store in ('dbc');
    when 'lantita' then return p_store in ('bistro', 'banquet');
    when 'dewa' then return p_store in ('bistro', 'banquet');
    when 'yudi' then return p_store in ('main');
    when 'meli' then return p_store in ('spa');
    when 'romi' then return p_store in ('spa');
    when 'andri' then return p_store in ('security');
    when 'fo' then return p_store in ('front_office');
    when 'liani' then return p_store in ('hrd');
    when 'friska' then return p_store in ('admin');
    when 'fela' then return p_store in ('sales', 'sport', 'souvenir');
    else
      return p_store in ('hk', 'main', 'bev', 'eng', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro', 'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office', 'dml');
  end case;
end;
$$;

revoke all on function public._can_access_data_sheet_store(text, text) from public, anon;
grant execute on function public._can_access_data_sheet_store(text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Akun tampilan sederhana (0121 + ajo, ridwan)
-- ---------------------------------------------------------------------------

create or replace function public._is_data_sheets_only_user(p_username text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farhan', 'devita', 'gita', 'dian', 'rahadika', 'ajo', 'ridwan', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela');
$$;

revoke all on function public._is_data_sheets_only_user(text) from public, anon;
grant execute on function public._is_data_sheets_only_user(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Pengaturan admin (0121 + ajo, ridwan di daftar tolak)
-- ---------------------------------------------------------------------------

create or replace function public._can_access_settings(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) <> ''
     and lower(trim(coalesce(p_username, ''))) not in ('awi', 'trian', 'fadil', 'farhan', 'devita', 'gita', 'dian', 'rahadika', 'ajo', 'ridwan', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela', 'gm', 'owner', 'direksi')
     and not public._is_data_sheets_only_user(p_username)
     and not public._is_readonly_user(p_username);
$$;

revoke all on function public._can_access_settings(text) from public, anon;
grant execute on function public._can_access_settings(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Antrean "Tarik Data Sekarang"
-- ---------------------------------------------------------------------------

create table if not exists public.data_pull_queue (
  property_id uuid primary key references public.properties(id) on delete cascade,
  running_since timestamptz,
  running_by text,
  pending boolean not null default false,
  pending_by text,
  pending_since timestamptz,
  last_finished_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.data_pull_queue enable row level security;
revoke all on table public.data_pull_queue from public, anon, authenticated;
grant select, insert, update, delete on table public.data_pull_queue to service_role;

-- Mulai tarikan bila tidak ada yang sedang berjalan (atau tarikan sebelumnya macet melewati p_lease_seconds);
-- bila ada, catat permintaan ini sebagai antrean. Baris dikunci FOR UPDATE agar dua tekanan bersamaan tidak sama-sama
-- mendapat 'started'.
create or replace function public.data_pull_begin(p_property uuid, p_username text, p_lease_seconds int default 240)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row public.data_pull_queue%rowtype;
begin
  insert into public.data_pull_queue (property_id) values (p_property) on conflict (property_id) do nothing;
  select * into v_row from public.data_pull_queue where property_id = p_property for update;
  if v_row.running_since is null
     or v_row.running_since < now() - make_interval(secs => greatest(coalesce(p_lease_seconds, 240), 30)) then
    update public.data_pull_queue
       set running_since = now(), running_by = p_username,
           pending = false, pending_by = null, pending_since = null, updated_at = now()
     where property_id = p_property;
    return jsonb_build_object('state', 'started');
  end if;
  update public.data_pull_queue
     set pending = true, pending_by = p_username, pending_since = coalesce(pending_since, now()), updated_at = now()
   where property_id = p_property;
  return jsonb_build_object('state', 'queued', 'running_by', v_row.running_by, 'running_since', v_row.running_since);
end;
$$;

-- Selesai satu putaran tarikan. Bila ada antrean dan p_allow_rerun, kunci tetap dipegang dan pemanggil menarik sekali
-- lagi. Selain itu kunci dilepas; antrean yang belum terlayani (batas putaran habis atau tarikan gagal) dibiarkan
-- tercatat agar akun yang mengantre melihatnya dan menekan ulang sendiri.
create or replace function public.data_pull_finish(p_property uuid, p_allow_rerun boolean default true)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row public.data_pull_queue%rowtype;
begin
  select * into v_row from public.data_pull_queue where property_id = p_property for update;
  if not found then
    return jsonb_build_object('state', 'done');
  end if;
  if v_row.pending and coalesce(p_allow_rerun, true) then
    update public.data_pull_queue
       set running_since = now(), running_by = coalesce(v_row.pending_by, v_row.running_by),
           pending = false, pending_by = null, pending_since = null, updated_at = now()
     where property_id = p_property;
    return jsonb_build_object('state', 'rerun', 'running_by', coalesce(v_row.pending_by, v_row.running_by));
  end if;
  update public.data_pull_queue
     set running_since = null, running_by = null, last_finished_at = now(), updated_at = now()
   where property_id = p_property;
  return jsonb_build_object('state', 'done');
end;
$$;

revoke all on function public.data_pull_begin(uuid, text, int) from public, anon, authenticated;
grant execute on function public.data_pull_begin(uuid, text, int) to service_role;
revoke all on function public.data_pull_finish(uuid, boolean) from public, anon, authenticated;
grant execute on function public.data_pull_finish(uuid, boolean) to service_role;
