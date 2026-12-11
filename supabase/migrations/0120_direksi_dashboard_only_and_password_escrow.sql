-- 0120_direksi_dashboard_only_and_password_escrow.sql
-- 1. Pembatasan penuh akun Direksi (`owner`, `direksi`) khusus ke Dashboard (`/`) & ubah sandi sendiri (`/pengaturan`):
--    - Helper SQL `_is_dashboard_only_user(text)` & sinkronisasi `_is_readonly_user(text)` (`gm`, `owner`, `direksi`).
--    - `_can_access_data_sheet_store` menolak `_is_dashboard_only_user` (otomatis menutup SELECT seluruh tabel `sheet_*` dan `vhp_pos_daily_consumption`).
--    - `_eng_access` mengembalikan `false` untuk `_is_dashboard_only_user` (termasuk `view`), memperketat `eng_set_user_access`,
--      `eng_jobs_read_own_wo`, `eng_job_events_read_own_wo`, dan menyetel baris `eng_user_access` milik `owner`/`direksi` ke `false`.
--    - Memperketat policy SELECT 6 tabel Marketing, 7 tabel katalog/audit VHP, dan `vhp_cloud_sync_state` agar tertutup bagi Direksi
--      (tetap terbuka bagi `gm` baca-saja; `weekly_*` dan `vhp_pnl_*` tetap terbaca oleh Dashboard `/` Direksi).
-- 2. Defense-in-depth baca-saja (`gm`, `owner`, `direksi`):
--    - Guard eksplisit `FORBIDDEN_READONLY` (42501) pada 3 RPC DML (`upsert_web_dml_line`, `delete_web_dml_line`, `delete_web_dml_sheet`).
--    - Trigger `trg_block_readonly_write` pada `sheet_hk_deleted_items`, `sheet_sync_state`, dan `vhp_cloud_sync_state`.
-- 3. Tabel privat terenkripsi AES-256-GCM `public.user_password_escrow` (hanya `service_role`, `ENABLE` + `FORCE ROW LEVEL SECURITY`,
--    `REVOKE ALL FROM public, anon, authenticated`) untuk pemulihan sandi terakhir oleh developer.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Helper peran baca-saja & khusus Dashboard (Direksi)
-- ---------------------------------------------------------------------------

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

create or replace function public._is_dashboard_only_user(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('owner', 'direksi');
$$;

revoke all on function public._is_dashboard_only_user(text) from public;
grant execute on function public._is_dashboard_only_user(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Daily Inventory: blokir akses baca/tulis Direksi di seluruh divisi & DML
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
  if v_u = 'devita' then
    return p_store in ('hk', 'eng');
  end if;
  return p_store in (
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office', 'dml'
  );
end;
$$;

revoke all on function public._can_access_data_sheet_store(text, text) from public;
grant execute on function public._can_access_data_sheet_store(text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Engineering: blokir penuh Direksi (`owner`/`direksi`), pertahankan `gm` baca-saja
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
  if p_flag = 'create_wo' then
    return auth.uid() is not null and coalesce(v_username, '') <> '';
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

update public.eng_user_access
set can_create_wo = false,
    can_engineer = false,
    can_view = false,
    updated_at = now(),
    updated_by = 'migration:0120'
where username in ('owner', 'direksi');

drop policy if exists eng_jobs_read_own_wo on public.eng_jobs;
create policy eng_jobs_read_own_wo on public.eng_jobs for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and kind = 'wo'
    and created_by = (select public._current_app_username())
    and not public._is_dashboard_only_user((select public._current_app_username()))
  );

drop policy if exists eng_job_events_read_own_wo on public.eng_job_events;
create policy eng_job_events_read_own_wo on public.eng_job_events for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and not public._is_dashboard_only_user((select public._current_app_username()))
    and exists (
      select 1
      from public.eng_jobs j
      where j.id = eng_job_events.job_id
        and j.property_id = eng_job_events.property_id
        and j.kind = 'wo'
        and j.created_by = (select public._current_app_username())
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Policy SELECT Marketing, Katalog/Audit VHP, dan VHP Sync State: blokir Direksi
-- ---------------------------------------------------------------------------

do $$
declare
  v_tbl text;
  v_op_read_tables text[] := array[
    'social_promo_events',
    'tiktok_ads_account_state',
    'tiktok_ads_campaigns',
    'tiktok_ads_daily',
    'wa_bookings',
    'whatsapp_chat_counts',
    'vhp_pos_articles',
    'vhp_recipes',
    'vhp_recipe_lines',
    'vhp_pos_daily_sales_audit',
    'vhp_cloud_sync_state'
  ];
  v_catalog_tables text[] := array[
    'vhp_stores',
    'vhp_master_items'
  ];
begin
  foreach v_tbl in array v_op_read_tables loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop policy if exists %I on public.%I', v_tbl || '_read', v_tbl);
      execute format(
        'create policy %I on public.%I for select to authenticated using (property_id = (select public.auth_property_id()) and public._can_access_operational_data((select public._current_app_username())) and not public._is_dashboard_only_user((select public._current_app_username())))',
        v_tbl || '_read', v_tbl
      );
    end if;
  end loop;

  foreach v_tbl in array v_catalog_tables loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop policy if exists %I on public.%I', v_tbl || '_read', v_tbl);
      execute format(
        'create policy %I on public.%I for select to authenticated using (property_id = (select public.auth_property_id()) and length(trim(coalesce((select public._current_app_username()), ''''))) > 0 and not public._is_dashboard_only_user((select public._current_app_username())))',
        v_tbl || '_read', v_tbl
      );
    end if;
  end loop;
end;
$$;

do $$
begin
  if to_regclass('public.vhp_inventory_audit_alerts') is not null then
    drop policy if exists vhp_inventory_audit_alerts_read on public.vhp_inventory_audit_alerts;
    create policy vhp_inventory_audit_alerts_read on public.vhp_inventory_audit_alerts
      for select to authenticated
      using (
        property_id = (select public.auth_property_id())
        and not public._is_dashboard_only_user((select public._current_app_username()))
        and (
          (store is not null and public._can_access_data_sheet_store((select public._current_app_username()), store))
          or (store is null and public._can_access_operational_data((select public._current_app_username())))
        )
      );
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Guard eksplisit FORBIDDEN_READONLY pada 3 RPC DML & trigger pada 3 tabel tersisa
-- ---------------------------------------------------------------------------

create or replace function public.upsert_web_dml_line(
  p_sheet_name text,
  p_line_id uuid,
  p_outlet text,
  p_item_code text,
  p_item_name text,
  p_unit text,
  p_price numeric,
  p_soh numeric,
  p_qty_req numeric,
  p_purchase_channel text,
  p_note text,
  p_expected_version integer default null::integer,
  p_change_note text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_sheet public.sheet_dml_sheets%rowtype;
  v_outlet text := upper(trim(regexp_replace(coalesce(p_outlet, ''), '\s+', ' ', 'g')));
  v_name text := trim(regexp_replace(coalesce(p_item_name, ''), '\s+', ' ', 'g'));
  v_code text := nullif(trim(coalesce(p_item_code, '')), '');
  v_unit text := nullif(trim(coalesce(p_unit, '')), '');
  v_channel text := nullif(trim(coalesce(p_purchase_channel, '')), '');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_total numeric;
  v_existing public.sheet_dml_lines%rowtype;
  v_next_row int;
  v_id uuid;
  v_created boolean := false;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if not public._can_access_data_sheet_store(v_username, 'dml') then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_line_id is not null and not public._can_edit_data_sheets(v_username) then
    raise exception 'FORBIDDEN_EDIT_ACCESS';
  end if;
  if v_outlet = '' or length(v_outlet) > 48
    or v_name = '' or length(v_name) < 2 or length(v_name) > 160
    or (v_code is not null and length(v_code) > 40)
  then
    raise exception 'INVALID_DML_FIELDS';
  end if;
  if p_price is not null and not public._is_finite_non_negative(p_price) then
    raise exception 'INVALID_PRICE';
  end if;
  if p_soh is not null and not public._is_finite_non_negative(p_soh) then
    raise exception 'INVALID_SOH';
  end if;
  if p_qty_req is not null and not public._is_finite_non_negative(p_qty_req) then
    raise exception 'INVALID_QTY';
  end if;
  if (v_reason is not null and length(v_reason) > 300) or (v_note is not null and length(v_note) > 300) then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;
  if p_line_id is not null and (v_reason is null or length(v_reason) < 3) then
    raise exception 'CHANGE_NOTE_REQUIRED';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select * into v_sheet
  from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = p_sheet_name;

  if not found then
    raise exception 'DML_SHEET_NOT_FOUND';
  end if;
  if v_sheet.input_mode <> 'web' then
    raise exception 'DML_READONLY_SHEET';
  end if;

  v_total := case
    when p_price is not null and p_qty_req is not null then round(p_price * p_qty_req, 2)
    else null
  end;

  if p_line_id is not null then
    select * into v_existing
    from public.sheet_dml_lines
    where id = p_line_id and property_id = v_prop and sheet_name = p_sheet_name
    for update;

    if not found then
      raise exception 'DML_LINE_NOT_FOUND';
    end if;
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      raise exception 'DML_LINE_CONFLICT';
    end if;

    if v_existing.outlet = v_outlet
      and v_existing.item_code is not distinct from v_code
      and v_existing.item_name = v_name
      and v_existing.unit is not distinct from v_unit
      and v_existing.price is not distinct from p_price
      and v_existing.soh is not distinct from p_soh
      and v_existing.qty_req is not distinct from p_qty_req
      and v_existing.purchase_channel is not distinct from v_channel
      and v_existing.note is not distinct from v_note
    then
      raise exception 'NO_CHANGES';
    end if;

    update public.sheet_dml_lines
    set
      outlet = v_outlet,
      item_code = v_code,
      item_name = v_name,
      unit = v_unit,
      price = p_price,
      soh = p_soh,
      qty_req = p_qty_req,
      total = v_total,
      purchase_channel = v_channel,
      note = v_note,
      version = version + 1,
      updated_at = now()
    where id = v_existing.id;

    v_id := v_existing.id;
    perform public.recalc_web_dml_sheet(v_prop, p_sheet_name);

    perform public._append_sheet_audit_log(
      v_prop,
      'dml',
      'dml',
      p_sheet_name,
      'dml_line_update',
      'dml_line',
      v_id::text,
      v_code,
      v_name,
      'Ubah baris DML (' || v_outlet || '): ' || v_name
        || ', Diminta ' || coalesce(v_existing.qty_req::text, '-') || ' -> ' || coalesce(p_qty_req::text, '-')
        || ', Harga ' || coalesce(v_existing.price::text, '-') || ' -> ' || coalesce(p_price::text, '-'),
      v_reason,
      jsonb_build_object(
        'outlet', v_existing.outlet,
        'item_code', v_existing.item_code,
        'item_name', v_existing.item_name,
        'unit', v_existing.unit,
        'price', v_existing.price,
        'soh', v_existing.soh,
        'qty_req', v_existing.qty_req,
        'total', v_existing.total,
        'purchase_channel', v_existing.purchase_channel,
        'note', v_existing.note
      ),
      jsonb_build_object(
        'outlet', v_outlet,
        'item_code', v_code,
        'item_name', v_name,
        'unit', v_unit,
        'price', p_price,
        'soh', p_soh,
        'qty_req', p_qty_req,
        'total', v_total,
        'purchase_channel', v_channel,
        'note', v_note
      )
    );
  else
    select coalesce(max(row_no), 0) + 1
    into v_next_row
    from public.sheet_dml_lines
    where property_id = v_prop and sheet_name = p_sheet_name;

    insert into public.sheet_dml_lines (
      property_id, sheet_name, list_date, row_no, outlet, item_code, item_name, unit,
      price, soh, qty_req, total, purchase_channel, note, version, created_by
    )
    values (
      v_prop, p_sheet_name, v_sheet.list_date, v_next_row, v_outlet, v_code, v_name, v_unit,
      p_price, p_soh, p_qty_req, v_total, v_channel, v_note, 1, auth.uid()
    )
    returning id into v_id;

    v_created := true;
    perform public.recalc_web_dml_sheet(v_prop, p_sheet_name);

    perform public._append_sheet_audit_log(
      v_prop,
      'dml',
      'dml',
      p_sheet_name,
      'dml_line_create',
      'dml_line',
      v_id::text,
      v_code,
      v_name,
      'Tambah baris DML (' || v_outlet || '): ' || v_name
        || coalesce(', Qty ' || p_qty_req::text, '')
        || coalesce(' ' || v_unit, '')
        || coalesce(', Total Rp ' || v_total::text, ''),
      left(
        case
          when v_reason is not null and length(v_reason) >= 3 then v_reason
          when v_reason is not null then 'Tambah baris DML: ' || v_reason
          when v_note is not null and length(v_note) >= 3 then v_note
          when v_note is not null then 'Tambah baris DML: ' || v_note
          else 'Tambah baris DML di web'
        end,
        300
      ),
      null,
      jsonb_build_object(
        'outlet', v_outlet,
        'item_code', v_code,
        'item_name', v_name,
        'unit', v_unit,
        'price', p_price,
        'soh', p_soh,
        'qty_req', p_qty_req,
        'total', v_total,
        'purchase_channel', v_channel,
        'note', v_note
      )
    );
  end if;

  return jsonb_build_object(
    'id', v_id,
    'sheet_name', p_sheet_name,
    'created', v_created
  );
end;
$$;

revoke all on function public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, integer, text) from public, anon;
grant execute on function public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, integer, text) to authenticated;

create or replace function public.delete_web_dml_line(
  p_line_id uuid,
  p_change_note text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_row public.sheet_dml_lines%rowtype;
  v_mode text;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if not public._can_access_data_sheet_store(v_username, 'dml') then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if not public._can_edit_data_sheets(v_username) then
    raise exception 'FORBIDDEN_EDIT_ACCESS';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'CHANGE_NOTE_REQUIRED';
  end if;
  if length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select * into v_row
  from public.sheet_dml_lines
  where id = p_line_id and property_id = v_prop
  for update;

  if not found then
    raise exception 'DML_LINE_NOT_FOUND';
  end if;

  select input_mode into v_mode
  from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = v_row.sheet_name;

  if v_mode <> 'web' then
    raise exception 'DML_READONLY_SHEET';
  end if;

  delete from public.sheet_dml_lines
  where id = p_line_id and property_id = v_prop;

  perform public.recalc_web_dml_sheet(v_prop, v_row.sheet_name);

  perform public._append_sheet_audit_log(
    v_prop,
    'dml',
    'dml',
    v_row.sheet_name,
    'dml_line_delete',
    'dml_line',
    p_line_id::text,
    v_row.item_code,
    v_row.item_name,
    'Hapus baris DML (' || v_row.outlet || '): ' || v_row.item_name
      || coalesce(', Total Rp ' || v_row.total::text, ''),
    v_reason,
    jsonb_build_object(
      'outlet', v_row.outlet,
      'item_code', v_row.item_code,
      'item_name', v_row.item_name,
      'unit', v_row.unit,
      'price', v_row.price,
      'soh', v_row.soh,
      'qty_req', v_row.qty_req,
      'total', v_row.total,
      'purchase_channel', v_row.purchase_channel,
      'note', v_row.note
    ),
    null
  );

  return jsonb_build_object('id', p_line_id, 'sheet_name', v_row.sheet_name, 'deleted', true);
end;
$$;

revoke all on function public.delete_web_dml_line(uuid, text) from public, anon;
grant execute on function public.delete_web_dml_line(uuid, text) to authenticated;

create or replace function public.delete_web_dml_sheet(
  p_sheet_name text,
  p_change_note text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_sheet public.sheet_dml_sheets%rowtype;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if not public._can_access_data_sheet_store(v_username, 'dml') then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if not public._can_edit_data_sheets(v_username) then
    raise exception 'FORBIDDEN_EDIT_ACCESS';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'CHANGE_NOTE_REQUIRED';
  end if;
  if length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select * into v_sheet
  from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = p_sheet_name
  for update;

  if not found then
    raise exception 'DML_SHEET_NOT_FOUND';
  end if;
  if v_sheet.input_mode <> 'web' then
    raise exception 'DML_READONLY_SHEET';
  end if;

  delete from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = p_sheet_name;

  perform public._append_sheet_audit_log(
    v_prop,
    'dml',
    'dml',
    p_sheet_name,
    'dml_sheet_delete',
    'dml_sheet',
    p_sheet_name,
    null,
    'DML ' || p_sheet_name,
    'Hapus lembar DML web ' || p_sheet_name || ' (' || v_sheet.line_count::text || ' baris, total Rp ' || coalesce(v_sheet.total_request, 0)::text || ')',
    v_reason,
    jsonb_build_object(
      'sheet_name', v_sheet.sheet_name,
      'list_date', v_sheet.list_date,
      'line_count', v_sheet.line_count,
      'total_request', v_sheet.total_request,
      'outlets', v_sheet.outlets
    ),
    null
  );

  return jsonb_build_object('sheet_name', p_sheet_name, 'deleted', true);
end;
$$;

revoke all on function public.delete_web_dml_sheet(text, text) from public, anon;
grant execute on function public.delete_web_dml_sheet(text, text) to authenticated;

do $$
declare
  v_tbl text;
  v_extra_tables text[] := array[
    'sheet_hk_deleted_items',
    'sheet_sync_state',
    'vhp_cloud_sync_state'
  ];
begin
  foreach v_tbl in array v_extra_tables loop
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

-- ---------------------------------------------------------------------------
-- 6. Tabel privat service_role-only untuk arsip sandi terenkripsi AES-256-GCM
-- ---------------------------------------------------------------------------

create table if not exists public.user_password_escrow (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (
    username = lower(trim(username))
    and length(username) between 1 and 120
  ),
  password_ciphertext text not null check (length(password_ciphertext) > 0),
  iv text not null check (length(iv) > 0),
  auth_tag text not null check (length(auth_tag) > 0),
  key_version integer not null default 1 check (key_version >= 1),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now(),
  updated_by text not null check (length(trim(updated_by)) > 0),
  created_at timestamptz not null default now()
);

comment on table public.user_password_escrow is
  'Arsip sandi pengguna terenkripsi AES-256-GCM (AAD: user_id:user_password_escrow:password_ciphertext). Terkunci ketat service_role-only untuk pemulihan oleh developer.';

alter table public.user_password_escrow enable row level security;
alter table public.user_password_escrow force row level security;

revoke all on table public.user_password_escrow from public, anon, authenticated;
grant select, insert, update, delete on table public.user_password_escrow to service_role;
