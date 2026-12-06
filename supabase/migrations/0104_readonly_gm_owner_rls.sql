-- 0104_readonly_gm_owner_rls.sql
-- Memperkenalkan akun baca-saja (read-only) `gm` dan `owner` pada tingkat basis data (defense-in-depth):
-- 1. Helper SQL `_is_readonly_user` & `_can_mutate_operational_data` (search_path = '', REVOKE PUBLIC).
-- 2. `_eng_access` memberi `view = true` dan memaksa `create_wo = false, engineer = false` untuk `gm`/`owner`,
--    serta menyemai baris `eng_user_access` (can_view = true) secara idempoten.
-- 3. Memisahkan policy RLS `SELECT` vs `INSERT/UPDATE/DELETE` pada 6 tabel marketing dan 8 tabel operasional VHP
--    agar `gm` & `owner` tetap bebas membaca seluruh data properti tetapi ditolak melakukan mutasi.
-- 4. Memasang statement-level trigger `_block_readonly_user_write` pada seluruh tabel operasional, Daily Inventory
--    (termasuk melindungi 5 RPC SECURITY DEFINER), Engineering, Marketing, dan Pengaturan agar setiap mutasi
--    dari sesi JWT `gm`/`owner` gagal cepat dengan SQLSTATE 42501 tanpa memengaruhi cron/service_role.

create or replace function public._is_readonly_user(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('gm', 'owner');
$$;

revoke all on function public._is_readonly_user(text) from public;
grant execute on function public._is_readonly_user(text) to authenticated, service_role;

create or replace function public._can_mutate_operational_data(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select public._can_access_operational_data(p_username)
     and not public._is_readonly_user(p_username);
$$;

revoke all on function public._can_mutate_operational_data(text) from public;
grant execute on function public._can_mutate_operational_data(text) to authenticated, service_role;

-- Engineering: akun baca-saja (`gm`, `owner`) selalu dapat melihat (`view = true`)
-- dan tidak pernah mendapat hak tulis (`create_wo = false`, `engineer = false`).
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
  if public._is_readonly_user(v_username) then
    return p_flag = 'view';
  end if;
  select role into v_role from public.profiles where id = auth.uid();
  if v_role = 'admin' then
    return true;
  end if;
  select * into v_row
  from public.eng_user_access
  where property_id = v_prop and username = v_username;
  if not found then
    return false;
  end if;
  return case p_flag
    when 'create_wo' then v_row.can_create_wo
    when 'engineer' then v_row.can_engineer
    when 'view' then v_row.can_view or v_row.can_create_wo or v_row.can_engineer
    else false
  end;
end;
$$;

revoke all on function public._eng_access(text) from public;
grant execute on function public._eng_access(text) to authenticated, service_role;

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
     or coalesce((select role from public.profiles where id = auth.uid()), '') <> 'admin' then
    raise exception 'FORBIDDEN_ENG' using errcode = '42501';
  end if;
  if v_target = '' or length(p_username) > 120 then
    raise exception 'INVALID_USERNAME';
  end if;
  -- Akun baca-saja tetap terkunci pada can_view = true tanpa hak buat WO/Engineering.
  if public._is_readonly_user(v_target) then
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

-- Seed hak lihat Engineering untuk `gm` dan `owner` pada setiap properti secara idempoten.
insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
select p.id, u.username, false, false, true, now(), 'migration:0104'
from public.properties p
cross join (values ('gm'), ('owner')) as u(username)
on conflict (property_id, username) do update
set can_create_wo = false,
    can_engineer = false,
    can_view = true,
    updated_at = now(),
    updated_by = 'migration:0104';

-- Statement-level trigger defense-in-depth: memblokir seluruh INSERT/UPDATE/DELETE dari sesi JWT
-- akun baca-saja (termasuk yang lewat RPC SECURITY DEFINER Daily Inventory), tanpa menghalangi
-- cron/service_role/postgres (di mana auth.uid() adalah NULL).
-- Memakai auth.uid() (bukan request.jwt.claim.sub saja) agar kompatibel dengan PostgREST v12+ (request.jwt.claims JSON).
create or replace function public._block_readonly_user_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_username text;
begin
  if v_uid is null then
    return null;
  end if;
  v_username := public._current_app_username();
  if public._is_readonly_user(v_username) then
    raise exception 'Akun baca-saja (%) tidak diperbolehkan mengubah data.', v_username
      using errcode = '42501';
  end if;
  return null;
end;
$$;

revoke all on function public._block_readonly_user_write() from public;
grant execute on function public._block_readonly_user_write() to authenticated, service_role;

do $$
declare
  v_tbl text;
  v_tables text[] := array[
    'sheet_hk_months',
    'sheet_hk_items',
    'sheet_hk_movements',
    'sheet_dml_sheets',
    'sheet_dml_lines',
    'social_promo_events',
    'tiktok_ads_account_state',
    'tiktok_ads_campaigns',
    'tiktok_ads_daily',
    'wa_bookings',
    'whatsapp_chat_counts',
    'weekly_meetings',
    'weekly_sales_lines',
    'weekly_purchase_lines',
    'weekly_inventory_items',
    'weekly_outlet_items',
    'weekly_outlet_metrics',
    'weekly_purchase_items',
    'weekly_purchase_suppliers',
    'division_budgets',
    'outlet_targets',
    'property_settings',
    'room_types',
    'eng_jobs',
    'eng_job_events',
    'eng_rab_lines',
    'eng_material_requests',
    'eng_mr_lines',
    'eng_spk',
    'eng_spk_lines',
    'eng_bapp',
    'eng_bapp_lines',
    'eng_stock_usage',
    'eng_user_access'
  ];
begin
  foreach v_tbl in array v_tables loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop trigger if exists trg_block_readonly_write on public.%I', v_tbl);
      execute format(
        'create trigger trg_block_readonly_write before insert or update or delete on public.%I for each statement execute function public._block_readonly_user_write()',
        v_tbl
      );
    end if;
  end loop;
end;
$$;

-- Perketat 6 policy RLS tulis pada tabel Marketing/WA/TikTok: pisah SELECT (semua operasional) vs tulis (non-readonly).
do $$
declare
  v_tbl text;
  v_mkt_tables text[] := array[
    'social_promo_events',
    'tiktok_ads_account_state',
    'tiktok_ads_campaigns',
    'tiktok_ads_daily',
    'wa_bookings',
    'whatsapp_chat_counts'
  ];
begin
  foreach v_tbl in array v_mkt_tables loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop policy if exists %I on public.%I', v_tbl || '_write', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_insert', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_update', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_delete', v_tbl);
      execute format(
        'create policy %I on public.%I for insert to authenticated with check (property_id = (select public.auth_property_id()) and public._can_mutate_operational_data((select public._current_app_username())))',
        v_tbl || '_insert', v_tbl
      );
      execute format(
        'create policy %I on public.%I for update to authenticated using (property_id = (select public.auth_property_id()) and public._can_mutate_operational_data((select public._current_app_username()))) with check (property_id = (select public.auth_property_id()) and public._can_mutate_operational_data((select public._current_app_username())))',
        v_tbl || '_update', v_tbl
      );
      execute format(
        'create policy %I on public.%I for delete to authenticated using (property_id = (select public.auth_property_id()) and public._can_mutate_operational_data((select public._current_app_username())))',
        v_tbl || '_delete', v_tbl
      );
    end if;
  end loop;
end;
$$;

-- Perketat 3 tabel weekly_* berkolom property_id langsung: SELECT semua operasional, tulis non-readonly.
do $$
declare
  v_tbl text;
  v_direct_weekly text[] := array[
    'weekly_meetings',
    'weekly_sales_lines',
    'weekly_purchase_lines'
  ];
begin
  foreach v_tbl in array v_direct_weekly loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop policy if exists %I on public.%I', v_tbl || '_tenant', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_read', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_insert', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_update', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_delete', v_tbl);
      execute format(
        'create policy %I on public.%I for select to authenticated using (property_id = (select public.auth_property_id()) and public._can_access_operational_data((select public._current_app_username())))',
        v_tbl || '_read', v_tbl
      );
      execute format(
        'create policy %I on public.%I for insert to authenticated with check (property_id = (select public.auth_property_id()) and public._can_mutate_operational_data((select public._current_app_username())))',
        v_tbl || '_insert', v_tbl
      );
      execute format(
        'create policy %I on public.%I for update to authenticated using (property_id = (select public.auth_property_id()) and public._can_mutate_operational_data((select public._current_app_username()))) with check (property_id = (select public.auth_property_id()) and public._can_mutate_operational_data((select public._current_app_username())))',
        v_tbl || '_update', v_tbl
      );
      execute format(
        'create policy %I on public.%I for delete to authenticated using (property_id = (select public.auth_property_id()) and public._can_mutate_operational_data((select public._current_app_username())))',
        v_tbl || '_delete', v_tbl
      );
    end if;
  end loop;
end;
$$;

-- Perketat 5 tabel anak weekly_* (terhubung lewat meeting_id): SELECT semua operasional, tulis non-readonly.
do $$
declare
  v_tbl text;
  v_child_weekly text[] := array[
    'weekly_inventory_items',
    'weekly_outlet_items',
    'weekly_outlet_metrics',
    'weekly_purchase_items',
    'weekly_purchase_suppliers'
  ];
begin
  foreach v_tbl in array v_child_weekly loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop policy if exists %I on public.%I', v_tbl || '_tenant', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_read', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_insert', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_update', v_tbl);
      execute format('drop policy if exists %I on public.%I', v_tbl || '_delete', v_tbl);
      execute format(
        'create policy %I on public.%I for select to authenticated using (public._can_access_operational_data((select public._current_app_username())) and exists (select 1 from public.weekly_meetings m where m.id = %I.meeting_id and m.property_id = (select public.auth_property_id())))',
        v_tbl || '_read', v_tbl, v_tbl
      );
      execute format(
        'create policy %I on public.%I for insert to authenticated with check (public._can_mutate_operational_data((select public._current_app_username())) and exists (select 1 from public.weekly_meetings m where m.id = %I.meeting_id and m.property_id = (select public.auth_property_id())))',
        v_tbl || '_insert', v_tbl, v_tbl
      );
      execute format(
        'create policy %I on public.%I for update to authenticated using (public._can_mutate_operational_data((select public._current_app_username())) and exists (select 1 from public.weekly_meetings m where m.id = %I.meeting_id and m.property_id = (select public.auth_property_id()))) with check (public._can_mutate_operational_data((select public._current_app_username())) and exists (select 1 from public.weekly_meetings m where m.id = %I.meeting_id and m.property_id = (select public.auth_property_id())))',
        v_tbl || '_update', v_tbl, v_tbl, v_tbl
      );
      execute format(
        'create policy %I on public.%I for delete to authenticated using (public._can_mutate_operational_data((select public._current_app_username())) and exists (select 1 from public.weekly_meetings m where m.id = %I.meeting_id and m.property_id = (select public.auth_property_id())))',
        v_tbl || '_delete', v_tbl, v_tbl
      );
    end if;
  end loop;
end;
$$;
