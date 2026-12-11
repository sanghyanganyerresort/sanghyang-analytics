-- 0121_staff_store_access.sql
-- Keputusan pemilik (11 Des 2026): peta akses akun staf. Sumber kebenarannya `STAFF_ACCESS` di
-- src/lib/auth/capabilities.ts; `src/lib/auth/staff-access-parity.test.ts` membaca berkas ini dan menolak bila
-- daftar di bawah berbeda dengan peta TypeScript.
-- 1. `_can_access_data_sheet_store`: gudang Daily Inventory per akun. Developer (demon, farras) dan akun "all in"
--    (awi, trian) membuka semua gudang termasuk DML; fadil (Marketing saja) tidak membuka gudang apa pun; akun
--    Engineering dan departemen hanya gudangnya sendiri. Akun lain tetap seperti 0111 (semua gudang termasuk DML).
-- 2. `_is_data_sheets_only_user`: akun Engineering dan departemen berstatus tampilan sederhana seperti devita, jadi
--    tabel operasional non-gudang (0094, 0103, 0114, 0117) tertutup juga bagi mereka.
-- 3. `_can_edit_data_sheets`: awi ikut boleh mengubah/menghapus data tersimpan, sama dengan trian, demon, farras.
-- 4. `_eng_access('create_wo')`: fadil tidak boleh membuat WO. Selain baris itu definisinya sama persis dengan 0120.
-- 5. `eng_user_access`: farhan mendapat Buat WO, langkah Engineering, dan lihat semua WO di setiap properti.
--    Baris devita tidak diubah (tetap seperti 0105).
-- 6. `_can_access_settings`: Pengaturan admin hanya untuk developer (demon, farras) dan akun yang tidak tercantum di
--    STAFF_ACCESS. awi dan trian bisa saja ber-role admin di profiles, jadi RPC Pengaturan (`eng_set_user_access`,
--    `save_outlet_targets`, `save_division_budgets`, `save_property_settings`, `save_room_types`) dan policy tulis
--    tabelnya kini memeriksa helper ini juga, bukan role admin saja.
-- GM dan Direksi tetap baca-saja lewat `_is_readonly_user`, dan Direksi tetap khusus Dashboard lewat
-- `_is_dashboard_only_user` (keduanya dari 0120, tidak disentuh di sini). Setiap fungsi yang didefinisikan ulang di
-- bawah berangkat dari definisi terakhirnya (0120 untuk `_can_access_data_sheet_store`, `_eng_access`, dan
-- `eng_set_user_access`; 0094 untuk `save_*`; 0093/0094 untuk `_can_edit_data_sheets` dan `_is_data_sheets_only_user`).

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Gudang Daily Inventory per akun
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
-- 2. Akun tampilan sederhana (Engineering dan departemen)
-- ---------------------------------------------------------------------------

create or replace function public._is_data_sheets_only_user(p_username text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farhan', 'devita', 'gita', 'dian', 'rahadika', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela');
$$;

revoke all on function public._is_data_sheets_only_user(text) from public, anon;
grant execute on function public._is_data_sheets_only_user(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Ubah/hapus data tersimpan Daily Inventory
-- ---------------------------------------------------------------------------

create or replace function public._can_edit_data_sheets(p_username text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farras', 'demon', 'awi', 'trian');
$$;

revoke all on function public._can_edit_data_sheets(text) from public, anon;
grant execute on function public._can_edit_data_sheets(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Hak Engineering: Buat WO untuk semua akun non-baca-saja kecuali akun Marketing
-- ---------------------------------------------------------------------------

create or replace function public._eng_access(p_flag text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_role text;
  v_row public.eng_user_access%rowtype;
begin
  if v_prop is null then
    return false;
  end if;
  if public._is_dashboard_only_user(v_username) then
    return false;
  end if;
  if public._is_readonly_user(v_username) then
    return p_flag = 'view';
  end if;
  -- Permintaan WO terbuka untuk setiap akun aplikasi yang masuk (pemilik, 10 Des 2026) kecuali akun khusus Marketing
  -- (pemilik, 11 Des 2026); langkah Engineering dan hak lihat semua WO/RAB tetap mengikuti eng_user_access di bawah.
  if p_flag = 'create_wo' then
    return auth.uid() is not null and coalesce(v_username, '') <> ''
      and v_username not in ('fadil');
  end if;
  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') = 'admin' and p_flag = 'view' then
    return true;
  end if;
  select * into v_row
  from public.eng_user_access
  where property_id = v_prop and username = v_username;
  if not found then
    return false;
  end if;
  return case p_flag
    when 'engineer' then v_row.can_engineer
    when 'view' then v_row.can_view or v_row.can_create_wo or v_row.can_engineer
    else false
  end;
end;
$$;

revoke all on function public._eng_access(text) from public;
grant execute on function public._eng_access(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. farhan: akun Engineering kedua (Terima WO, RAB, MR, BAPP)
-- ---------------------------------------------------------------------------

insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
select p.id, 'farhan', true, true, true, now(), 'migration:0121'
from public.properties p
on conflict (property_id, username) do update
set can_create_wo = true,
    can_engineer = true,
    can_view = true,
    updated_at = now(),
    updated_by = 'migration:0121';

-- ---------------------------------------------------------------------------
-- 6. Pengaturan admin hanya untuk developer dan akun yang tidak tercantum di STAFF_ACCESS
-- ---------------------------------------------------------------------------

create or replace function public._can_access_settings(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) <> ''
     and lower(trim(coalesce(p_username, ''))) not in ('awi', 'trian', 'fadil', 'farhan', 'devita', 'gita', 'dian', 'rahadika', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela', 'gm', 'owner', 'direksi')
     and not public._is_data_sheets_only_user(p_username)
     and not public._is_readonly_user(p_username);
$$;

revoke all on function public._can_access_settings(text) from public, anon;
grant execute on function public._can_access_settings(text) to authenticated, service_role;

create or replace function public.eng_set_user_access(
  p_username text,
  p_can_create_wo boolean,
  p_can_engineer boolean,
  p_can_view boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_actor text := public._current_app_username();
  v_target text := lower(trim(coalesce(p_username, '')));
  v_wo boolean := coalesce(p_can_create_wo, false);
  v_eng boolean := coalesce(p_can_engineer, false);
  v_view boolean := coalesce(p_can_view, false) or v_wo or v_eng;
begin
  if v_prop is null
     or public._is_readonly_user(v_actor)
     or not public._can_access_settings(v_actor)
     or coalesce((select role from public.profiles where id = auth.uid()), '') <> 'admin' then
    raise exception 'FORBIDDEN_ENG' using errcode = '42501';
  end if;
  if v_target = '' or length(p_username) > 120 then
    raise exception 'INVALID_USERNAME';
  end if;
  if public._is_dashboard_only_user(v_target) then
    v_wo := false;
    v_eng := false;
    v_view := false;
  elsif public._is_readonly_user(v_target) then
    v_wo := false;
    v_eng := false;
    v_view := true;
  end if;
  insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
  values (v_prop, v_target, v_wo, v_eng, v_view, now(), v_actor)
  on conflict (property_id, username) do update
  set can_create_wo = excluded.can_create_wo,
      can_engineer = excluded.can_engineer,
      can_view = excluded.can_view,
      updated_at = now(),
      updated_by = excluded.updated_by;
end;
$$;

revoke all on function public.eng_set_user_access(text, boolean, boolean, boolean) from public;
grant execute on function public.eng_set_user_access(text, boolean, boolean, boolean) to authenticated, service_role;

-- The four save_* RPCs run as the caller (no security definer), so the table policies below are what really stops a
-- direct PostgREST write; the check inside each RPC gives the app a clear error first. Service-role calls have no
-- app username and keep working, as in 0094.
create or replace function public.save_division_budgets(p_property uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  r jsonb;
  n int;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
  end if;
  if v_username is not null and not public._can_access_settings(v_username) then
    raise exception 'FORBIDDEN_SETTINGS' using errcode = '42501';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce((r->>'version')::int, 0) = 0 then
      insert into public.division_budgets (property_id, division, monthly_budget, updated_by)
      values (p_property, r->>'division', (r->>'budget')::numeric, auth.uid())
      on conflict (property_id, division) do nothing;
    else
      update public.division_budgets
         set monthly_budget = (r->>'budget')::numeric, version = version + 1, updated_at = now(), updated_by = auth.uid()
       where property_id = p_property and division = r->>'division' and version = (r->>'version')::int;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'SETTINGS_CONFLICT: %', r->>'division';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_division_budgets(uuid, jsonb) from public, anon;
grant execute on function public.save_division_budgets(uuid, jsonb) to authenticated, service_role;

create or replace function public.save_outlet_targets(p_property uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  r jsonb;
  n int;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
  end if;
  if v_username is not null and not public._can_access_settings(v_username) then
    raise exception 'FORBIDDEN_SETTINGS' using errcode = '42501';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce((r->>'version')::int, 0) = 0 then
      insert into public.outlet_targets (property_id, outlet, monthly_target, updated_by)
      values (p_property, r->>'outlet', (r->>'target')::numeric, auth.uid())
      on conflict (property_id, outlet) do nothing;
    else
      update public.outlet_targets
         set monthly_target = (r->>'target')::numeric,
             version = version + 1,
             updated_at = now(),
             updated_by = auth.uid()
       where property_id = p_property
         and outlet = r->>'outlet'
         and version = (r->>'version')::int;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'OUTLET_TARGETS_CONFLICT: %', r->>'outlet';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_outlet_targets(uuid, jsonb) from public, anon;
grant execute on function public.save_outlet_targets(uuid, jsonb) to authenticated, service_role;

create or replace function public.save_property_settings(p_property uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  r jsonb;
  n int;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
  end if;
  if v_username is not null and not public._can_access_settings(v_username) then
    raise exception 'FORBIDDEN_SETTINGS' using errcode = '42501';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce((r->>'version')::int, 0) = 0 then
      insert into public.property_settings (property_id, key, value, updated_by)
      values (p_property, r->>'key', (r->>'value')::numeric, auth.uid())
      on conflict (property_id, key) do nothing;
    else
      update public.property_settings
         set value = (r->>'value')::numeric, version = version + 1, updated_at = now(), updated_by = auth.uid()
       where property_id = p_property and key = r->>'key' and version = (r->>'version')::int;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'SETTINGS_CONFLICT: %', r->>'key';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_property_settings(uuid, jsonb) from public, anon;
grant execute on function public.save_property_settings(uuid, jsonb) to authenticated, service_role;

create or replace function public.save_room_types(p_property uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  r jsonb;
  n int;
  v int;
  t text;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
  end if;
  if v_username is not null and not public._can_access_settings(v_username) then
    raise exception 'FORBIDDEN_SETTINGS' using errcode = '42501';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v := coalesce((r->>'version')::int, 0);
    t := nullif(r->>'type', '');
    if v = 0 and t is null then
      continue;
    elsif v = 0 then
      insert into public.room_types (property_id, room_no, room_type, updated_by)
      values (p_property, r->>'room', t, auth.uid())
      on conflict (property_id, room_no) do nothing;
    elsif t is null then
      delete from public.room_types where property_id = p_property and room_no = r->>'room' and version = v;
    else
      update public.room_types
         set room_type = t, version = version + 1, updated_at = now(), updated_by = auth.uid()
       where property_id = p_property and room_no = r->>'room' and version = v;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'SETTINGS_CONFLICT: %', r->>'room';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_room_types(uuid, jsonb) from public, anon;
grant execute on function public.save_room_types(uuid, jsonb) to authenticated, service_role;

-- Restrictive policies AND with the existing *_admin_write policies (0094), so writes still need role admin and now
-- also an account allowed into Pengaturan admin. Reads are untouched.
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array['division_budgets', 'outlet_targets', 'property_settings', 'room_types'] loop
    execute format('drop policy if exists %I on public.%I', v_tbl || '_settings_insert', v_tbl);
    execute format(
      'create policy %I on public.%I as restrictive for insert to authenticated with check (public._can_access_settings((select public._current_app_username())))',
      v_tbl || '_settings_insert', v_tbl
    );
    execute format('drop policy if exists %I on public.%I', v_tbl || '_settings_update', v_tbl);
    execute format(
      'create policy %I on public.%I as restrictive for update to authenticated using (public._can_access_settings((select public._current_app_username()))) with check (public._can_access_settings((select public._current_app_username())))',
      v_tbl || '_settings_update', v_tbl
    );
    execute format('drop policy if exists %I on public.%I', v_tbl || '_settings_delete', v_tbl);
    execute format(
      'create policy %I on public.%I as restrictive for delete to authenticated using (public._can_access_settings((select public._current_app_username())))',
      v_tbl || '_settings_delete', v_tbl
    );
  end loop;
end;
$$;
