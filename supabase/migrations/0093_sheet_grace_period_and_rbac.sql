-- Masa tenggang (grace period) 3 hari untuk input stok IN/OUT & tutup buku otomatis akhir periode,
-- pembatasan akses divisi Data Sheets (akun `devita` khusus HK & Engineering),
-- serta pembatasan akses edit/hapus data tersimpan khusus akun `trian`, `demon`, dan `farras`
-- (penambahan barang baru dan input harian tetap terbuka bagi admin divisi terkait).

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Helper otorisasi username, ruang lingkup gudang, & masa tenggang 3 hari WIB
-- =====================================================================
create or replace function public._current_app_username()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
begin
  if v_uid is null then
    return null;
  end if;
  select lower(email) into v_email from auth.users where id = v_uid;
  if v_email = 'demon@gmail.com' then
    return 'demon';
  elsif v_email like '%@sanghyang-analytics.local' then
    return split_part(v_email, '@', 1);
  elsif v_email is not null and v_email <> '' then
    return v_email;
  else
    return v_uid::text;
  end if;
end;
$$;

revoke all on function public._current_app_username() from public, anon;
grant execute on function public._current_app_username() to authenticated, service_role;

create or replace function public._can_edit_data_sheets(p_username text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_username, ''))) in ('trian', 'demon', 'farras');
$$;

revoke all on function public._can_edit_data_sheets(text) from public, anon;
grant execute on function public._can_edit_data_sheets(text) to authenticated, service_role;

create or replace function public._can_access_data_sheet_store(p_username text, p_store text)
returns boolean
language plpgsql
immutable
as $$
declare
  v_u text := lower(trim(coalesce(p_username, '')));
begin
  if v_u = '' then
    return false;
  end if;
  if v_u = 'devita' then
    return p_store in ('hk', 'eng');
  end if;
  return p_store in ('hk', 'main', 'eng', 'bev', 'dml');
end;
$$;

revoke all on function public._can_access_data_sheet_store(text, text) from public, anon;
grant execute on function public._can_access_data_sheet_store(text, text) to authenticated, service_role;

create or replace function public._assert_stock_period_open(
  p_period_month date,
  p_grace_days int default 3
)
returns date
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today_wib date := (now() at time zone 'Asia/Jakarta')::date;
  v_month_end date := (date_trunc('month', p_period_month) + interval '1 month - 1 day')::date;
  v_grace_end date := v_month_end + greatest(coalesce(p_grace_days, 3), 0);
begin
  if v_today_wib > v_grace_end then
    raise exception 'PERIOD_LOCKED:%', v_grace_end;
  end if;
  return v_today_wib;
end;
$$;

revoke all on function public._assert_stock_period_open(date, int) from public, anon, authenticated;
grant execute on function public._assert_stock_period_open(date, int) to service_role;

-- =====================================================================
-- 2. Perketat RLS SELECT tabel sheet_* agar akun terbatas (devita) hanya dapat membaca HK & Engineering
-- =====================================================================
drop policy if exists sheet_hk_months_read on public.sheet_hk_months;
create policy sheet_hk_months_read on public.sheet_hk_months
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), store)
  );

drop policy if exists sheet_hk_items_read on public.sheet_hk_items;
create policy sheet_hk_items_read on public.sheet_hk_items
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), store)
  );

drop policy if exists sheet_hk_movements_read on public.sheet_hk_movements;
create policy sheet_hk_movements_read on public.sheet_hk_movements
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), store)
  );

drop policy if exists sheet_hk_deleted_items_read on public.sheet_hk_deleted_items;
create policy sheet_hk_deleted_items_read on public.sheet_hk_deleted_items
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), store)
  );

drop policy if exists sheet_dml_sheets_read on public.sheet_dml_sheets;
create policy sheet_dml_sheets_read on public.sheet_dml_sheets
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), 'dml')
  );

drop policy if exists sheet_dml_lines_read on public.sheet_dml_lines;
create policy sheet_dml_lines_read on public.sheet_dml_lines
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), 'dml')
  );

drop policy if exists sheet_audit_logs_read on public.sheet_audit_logs;
create policy sheet_audit_logs_read on public.sheet_audit_logs
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), store)
  );

drop policy if exists sheet_sync_state_read on public.sheet_sync_state;
create policy sheet_sync_state_read on public.sheet_sync_state
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), source)
  );

-- =====================================================================
-- 3. Perbarui RPC stok web dengan penjagaan divisi, masa tenggang 3 hari, & RBAC edit
-- =====================================================================
create or replace function public.open_web_stock_month(
  p_store text,
  p_target_month date,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_target_month)::date;
  v_existing_mode text;
  v_prev_month date;
  v_sheet_label text;
  v_copied int := 0;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_months text[] := array['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if not public._can_access_data_sheet_store(v_username, p_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_target_month is null then
    raise exception 'INVALID_DATE';
  end if;
  perform public._assert_stock_period_open(v_month, 3);
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode
  into v_existing_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_existing_mode is not null then
    return jsonb_build_object(
      'period_month', v_month,
      'input_mode', v_existing_mode,
      'created', false,
      'copied_items', 0
    );
  end if;

  select max(period_month)
  into v_prev_month
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month < v_month;

  v_sheet_label := v_months[extract(month from v_month)::int] || ' ' || extract(year from v_month)::int::text;

  insert into public.sheet_hk_months (
    property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version
  )
  values (
    v_prop, p_store, v_month, v_sheet_label, 'web:' || v_month::text || ':1', 0, 0, '[]'::jsonb, 'web', 1
  );

  if v_prev_month is not null then
    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit, content,
      stock_awal, total_in, total_out, stock_akhir, average_price, last_price, stock_value, version,
      opening_locked, price_locked
    )
    select
      v_prop,
      p_store,
      v_month,
      row_no,
      item_code,
      item_name,
      unit,
      content,
      coalesce(stock_akhir, 0),
      0,
      0,
      coalesce(stock_akhir, 0),
      average_price,
      last_price,
      case when average_price is not null then coalesce(stock_akhir, 0) * average_price else null end,
      1,
      false,
      false
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_prev_month
    order by row_no asc, item_code asc;

    get diagnostics v_copied = row_count;
  end if;

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  perform public._append_sheet_audit_log(
    v_prop,
    'stock',
    p_store,
    v_month::text,
    'month_open',
    'month',
    v_month::text,
    null,
    v_sheet_label,
    'Membuka bulan stok web ' || v_sheet_label || ' (' || v_copied::text || ' barang disalin dari ' || coalesce(v_prev_month::text, 'kosong') || ')',
    left(
      case
        when v_reason is not null and length(v_reason) >= 3 then v_reason
        when v_reason is not null then 'Buka bulan stok web ' || v_sheet_label || ': ' || v_reason
        else 'Pembukaan otomatis bulan stok web ' || v_sheet_label
      end,
      300
    ),
    null,
    jsonb_build_object(
      'period_month', v_month,
      'source_month', v_prev_month,
      'copied_items', v_copied
    )
  );

  return jsonb_build_object(
    'period_month', v_month,
    'input_mode', 'web',
    'created', true,
    'source_month', v_prev_month,
    'copied_items', v_copied
  );
end;
$$;

revoke all on function public.open_web_stock_month(text, date, text) from public, anon;
grant execute on function public.open_web_stock_month(text, date, text) to authenticated;

create or replace function public.record_web_stock_movements(
  p_store text,
  p_movement_date date,
  p_entries jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_movement_date)::date;
  v_day smallint := extract(day from p_movement_date)::smallint;
  v_today_wib date;
  v_mode text;
  v_entry jsonb;
  v_code text;
  v_item_name text;
  v_in numeric;
  v_out numeric;
  v_loc text;
  v_note text;
  v_mov_id uuid;
  v_inserted int := 0;
  v_parts text[];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if not public._can_access_data_sheet_store(v_username, p_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_movement_date is null then
    raise exception 'INVALID_DATE';
  end if;

  v_today_wib := public._assert_stock_period_open(v_month, 3);
  if p_movement_date > v_today_wib then
    raise exception 'FUTURE_DATE_NOT_ALLOWED:%', v_today_wib;
  end if;
  if p_movement_date < (v_today_wib - 3) then
    raise exception 'BACKDATE_GRACE_EXPIRED:%', (v_today_wib - 3);
  end if;

  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'EMPTY_ENTRIES';
  end if;
  if jsonb_array_length(p_entries) > 300 then
    raise exception 'TOO_MANY_ENTRIES';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode
  into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_mode is null then
    perform public.open_web_stock_month(p_store, v_month, 'Pembukaan otomatis bulan stok saat input harian');
    v_mode := 'web';
  elsif v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries)
  loop
    v_code := trim(coalesce(v_entry ->> 'itemCode', ''));
    v_in := coalesce((v_entry ->> 'qtyIn')::numeric, 0);
    v_out := coalesce((v_entry ->> 'qtyOut')::numeric, 0);
    v_loc := nullif(trim(coalesce(v_entry ->> 'location', '')), '');
    v_note := nullif(trim(coalesce(v_entry ->> 'note', '')), '');

    if v_code = '' then
      raise exception 'INVALID_ITEM_CODE';
    end if;
    if v_in < 0 or v_out < 0 or (v_in = 0 and v_out = 0) then
      raise exception 'INVALID_QTY';
    end if;
    if v_out > 0 and v_loc is null then
      raise exception 'LOCATION_REQUIRED';
    end if;
    if v_note is not null and length(v_note) > 300 then
      raise exception 'CHANGE_NOTE_TOO_LONG';
    end if;

    select item_name into v_item_name
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

    if not found then
      raise exception 'ITEM_NOT_FOUND:%', v_code;
    end if;

    insert into public.sheet_hk_movements (
      property_id, store, period_month, movement_date, item_code, day, qty_in, qty_out, location, note, created_by
    )
    values (
      v_prop,
      p_store,
      v_month,
      p_movement_date,
      v_code,
      v_day,
      case when v_in > 0 then v_in else null end,
      case when v_out > 0 then v_out else null end,
      case when v_out > 0 then v_loc else null end,
      v_note,
      auth.uid()
    )
    returning id into v_mov_id;

    v_parts := array[]::text[];
    if v_in > 0 then
      v_parts := array_append(v_parts, 'Masuk +' || v_in::text);
    end if;
    if v_out > 0 then
      v_parts := array_append(v_parts, 'Keluar -' || v_out::text || ' (' || v_loc || ')');
    end if;

    perform public._append_sheet_audit_log(
      v_prop,
      'stock',
      p_store,
      v_month::text,
      'movement_create',
      'movement',
      v_mov_id::text,
      v_code,
      v_item_name,
      'Input harian ' || p_movement_date::text || ': ' || array_to_string(v_parts, ', '),
      left(
        case
          when v_note is not null and length(v_note) >= 3 then v_note
          when v_note is not null then 'Input harian ' || p_movement_date::text || ': ' || v_note
          else 'Input harian ' || p_movement_date::text
        end,
        300
      ),
      null,
      jsonb_build_object(
        'movement_date', p_movement_date,
        'qty_in', case when v_in > 0 then v_in else null end,
        'qty_out', case when v_out > 0 then v_out else null end,
        'location', case when v_out > 0 then v_loc else null end,
        'note', v_note
      )
    );

    v_inserted := v_inserted + 1;
  end loop;

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  return jsonb_build_object(
    'period_month', v_month,
    'movement_date', p_movement_date,
    'inserted', v_inserted
  );
end;
$$;

revoke all on function public.record_web_stock_movements(text, date, jsonb) from public, anon;
grant execute on function public.record_web_stock_movements(text, date, jsonb) to authenticated;

create or replace function public.update_web_stock_movement(
  p_movement_id uuid,
  p_movement_date date,
  p_qty_in numeric,
  p_qty_out numeric,
  p_location text,
  p_note text default null,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_today_wib date;
  v_store text;
  v_row public.sheet_hk_movements%rowtype;
  v_item_name text;
  v_new_month date := date_trunc('month', p_movement_date)::date;
  v_mode text;
  v_in numeric := coalesce(p_qty_in, 0);
  v_out numeric := coalesce(p_qty_out, 0);
  v_loc text := nullif(trim(coalesce(p_location, '')), '');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if not public._can_edit_data_sheets(v_username) then
    raise exception 'FORBIDDEN_EDIT_ACCESS';
  end if;
  if p_movement_date is null then
    raise exception 'INVALID_DATE';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'CHANGE_NOTE_REQUIRED';
  end if;
  if length(v_reason) > 300 or (v_note is not null and length(v_note) > 300) then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  select store into v_store
  from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;
  if not public._can_access_data_sheet_store(v_username, v_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_store || ':' || v_prop::text));

  select * into v_row
  from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop
  for update;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;

  if v_new_month <> v_row.period_month then
    raise exception 'CROSS_MONTH_EDIT_NOT_ALLOWED';
  end if;

  v_today_wib := public._assert_stock_period_open(v_row.period_month, 3);
  if p_movement_date > v_today_wib then
    raise exception 'FUTURE_DATE_NOT_ALLOWED:%', v_today_wib;
  end if;

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_row.store and period_month = v_row.period_month;

  if v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  if v_in < 0 or v_out < 0 or (v_in = 0 and v_out = 0) then
    raise exception 'INVALID_QTY';
  end if;
  if v_out > 0 and v_loc is null then
    raise exception 'LOCATION_REQUIRED';
  end if;

  if v_row.movement_date = p_movement_date
    and coalesce(v_row.qty_in, 0) = v_in
    and coalesce(v_row.qty_out, 0) = v_out
    and v_row.location is not distinct from (case when v_out > 0 then v_loc else null end)
    and v_row.note is not distinct from v_note
  then
    raise exception 'NO_CHANGES';
  end if;

  select item_name into v_item_name
  from public.sheet_hk_items
  where property_id = v_prop and store = v_row.store and period_month = v_row.period_month and item_code = v_row.item_code;

  update public.sheet_hk_movements
  set
    movement_date = p_movement_date,
    day = extract(day from p_movement_date)::smallint,
    qty_in = case when v_in > 0 then v_in else null end,
    qty_out = case when v_out > 0 then v_out else null end,
    location = case when v_out > 0 then v_loc else null end,
    note = v_note,
    updated_at = now()
  where id = p_movement_id and property_id = v_prop;

  perform public.recalc_web_stock_month(v_prop, v_row.store, v_row.period_month);

  perform public._append_sheet_audit_log(
    v_prop,
    'stock',
    v_row.store,
    v_row.period_month::text,
    'movement_update',
    'movement',
    p_movement_id::text,
    v_row.item_code,
    coalesce(v_item_name, v_row.item_code),
    'Ubah catatan harian tgl ' || v_row.movement_date::text || ' -> ' || p_movement_date::text
      || ': Masuk ' || coalesce(v_row.qty_in, 0)::text || ' -> ' || v_in::text
      || ', Keluar ' || coalesce(v_row.qty_out, 0)::text || ' -> ' || v_out::text,
    v_reason,
    jsonb_build_object(
      'movement_date', v_row.movement_date,
      'qty_in', v_row.qty_in,
      'qty_out', v_row.qty_out,
      'location', v_row.location,
      'note', v_row.note
    ),
    jsonb_build_object(
      'movement_date', p_movement_date,
      'qty_in', case when v_in > 0 then v_in else null end,
      'qty_out', case when v_out > 0 then v_out else null end,
      'location', case when v_out > 0 then v_loc else null end,
      'note', v_note
    )
  );

  return jsonb_build_object('id', p_movement_id, 'period_month', v_row.period_month, 'updated', true);
end;
$$;

revoke all on function public.update_web_stock_movement(uuid, date, numeric, numeric, text, text, text) from public, anon;
grant execute on function public.update_web_stock_movement(uuid, date, numeric, numeric, text, text, text) to authenticated;

create or replace function public.delete_web_stock_movement(
  p_movement_id uuid,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_store text;
  v_row public.sheet_hk_movements%rowtype;
  v_item_name text;
  v_mode text;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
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

  select store into v_store
  from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;
  if not public._can_access_data_sheet_store(v_username, v_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_store || ':' || v_prop::text));

  select * into v_row
  from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop
  for update;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;

  perform public._assert_stock_period_open(v_row.period_month, 3);

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_row.store and period_month = v_row.period_month;

  if v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  select item_name into v_item_name
  from public.sheet_hk_items
  where property_id = v_prop and store = v_row.store and period_month = v_row.period_month and item_code = v_row.item_code;

  delete from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop;

  perform public.recalc_web_stock_month(v_prop, v_row.store, v_row.period_month);

  perform public._append_sheet_audit_log(
    v_prop,
    'stock',
    v_row.store,
    v_row.period_month::text,
    'movement_delete',
    'movement',
    p_movement_id::text,
    v_row.item_code,
    coalesce(v_item_name, v_row.item_code),
    'Hapus catatan harian tgl ' || v_row.movement_date::text
      || ' (Masuk ' || coalesce(v_row.qty_in, 0)::text || ', Keluar ' || coalesce(v_row.qty_out, 0)::text
      || coalesce(', Lokasi ' || v_row.location, '') || ')',
    v_reason,
    jsonb_build_object(
      'movement_date', v_row.movement_date,
      'qty_in', v_row.qty_in,
      'qty_out', v_row.qty_out,
      'location', v_row.location,
      'note', v_row.note
    ),
    null
  );

  return jsonb_build_object('id', p_movement_id, 'period_month', v_row.period_month, 'deleted', true);
end;
$$;

revoke all on function public.delete_web_stock_movement(uuid, text) from public, anon;
grant execute on function public.delete_web_stock_movement(uuid, text) to authenticated;

create or replace function public.upsert_web_stock_item(
  p_store text,
  p_period_month date,
  p_item_code text,
  p_item_name text,
  p_unit text,
  p_stock_awal numeric,
  p_average_price numeric,
  p_expected_version int default null,
  p_mode text default 'upsert',
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_period_month)::date;
  v_mode text;
  v_req_mode text := lower(trim(coalesce(p_mode, 'upsert')));
  v_code text;
  v_name text := trim(regexp_replace(coalesce(p_item_name, ''), '\s+', ' ', 'g'));
  v_unit text := nullif(trim(coalesce(p_unit, '')), '');
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_existing public.sheet_hk_items%rowtype;
  v_is_new boolean := false;
  v_next_row int;
  v_item_id uuid;
  v_after_closing numeric;
  v_diffs text[] := array[]::text[];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if not public._can_access_data_sheet_store(v_username, p_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_period_month is null then
    raise exception 'INVALID_DATE';
  end if;
  if v_req_mode not in ('create', 'update', 'upsert') then
    raise exception 'INVALID_MODE';
  end if;
  if v_req_mode = 'update' and not public._can_edit_data_sheets(v_username) then
    raise exception 'FORBIDDEN_EDIT_ACCESS';
  end if;
  perform public._assert_stock_period_open(v_month, 3);
  if v_name = '' or length(v_name) < 2 then
    raise exception 'INVALID_ITEM_FIELDS';
  end if;
  if p_stock_awal is null or p_stock_awal < 0 then
    raise exception 'INVALID_STOCK_AWAL';
  end if;
  if p_average_price is not null and p_average_price < 0 then
    raise exception 'INVALID_PRICE';
  end if;
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  if v_req_mode = 'update' then
    v_code := trim(coalesce(p_item_code, ''));
  else
    v_code := upper(regexp_replace(trim(coalesce(p_item_code, '')), '\s+', '-', 'g'));
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_mode is null then
    perform public.open_web_stock_month(p_store, v_month, 'Pembukaan otomatis bulan stok saat kelola barang');
    v_mode := 'web';
  elsif v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  if v_req_mode in ('create', 'upsert') and v_code = '' then
    v_code := public._generate_unique_web_item_code(v_prop, p_store, v_month, v_name);
  end if;

  if v_code = '' or length(v_code) > 40 then
    raise exception 'INVALID_ITEM_FIELDS';
  end if;

  select * into v_existing
  from public.sheet_hk_items
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code
  for update;

  if v_req_mode = 'create' and found then
    raise exception 'ITEM_CODE_EXISTS:%', v_code;
  end if;
  if v_req_mode = 'update' and not found then
    raise exception 'ITEM_NOT_FOUND:%', v_code;
  end if;

  v_is_new := not found;

  if not v_is_new then
    if not public._can_edit_data_sheets(v_username) then
      raise exception 'FORBIDDEN_EDIT_ACCESS';
    end if;
    if v_reason is null or length(v_reason) < 3 then
      raise exception 'CHANGE_NOTE_REQUIRED';
    end if;
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      raise exception 'STOCK_ITEM_CONFLICT';
    end if;

    if v_existing.item_name is distinct from v_name then
      v_diffs := array_append(v_diffs, 'Nama "' || v_existing.item_name || '" -> "' || v_name || '"');
    end if;
    if v_existing.unit is distinct from v_unit then
      v_diffs := array_append(v_diffs, 'Satuan "' || coalesce(v_existing.unit, '-') || '" -> "' || coalesce(v_unit, '-') || '"');
    end if;
    if coalesce(v_existing.stock_awal, 0) is distinct from p_stock_awal then
      v_diffs := array_append(v_diffs, 'Stok Awal ' || coalesce(v_existing.stock_awal, 0)::text || ' -> ' || p_stock_awal::text);
    end if;
    if v_existing.average_price is distinct from p_average_price then
      v_diffs := array_append(v_diffs, 'Harga ' || coalesce(v_existing.average_price::text, '-') || ' -> ' || coalesce(p_average_price::text, '-'));
    end if;

    if coalesce(array_length(v_diffs, 1), 0) = 0 then
      raise exception 'NO_CHANGES';
    end if;

    update public.sheet_hk_items
    set
      item_name = v_name,
      unit = v_unit,
      stock_awal = p_stock_awal,
      average_price = p_average_price,
      opening_locked = opening_locked or (coalesce(v_existing.stock_awal, 0) is distinct from p_stock_awal),
      price_locked = price_locked or (v_existing.average_price is distinct from p_average_price),
      version = version + 1,
      updated_at = now()
    where id = v_existing.id;

    v_item_id := v_existing.id;

    perform public.recalc_web_stock_month(v_prop, p_store, v_month);

    select stock_akhir into v_after_closing
    from public.sheet_hk_items
    where id = v_item_id;

    perform public._append_sheet_audit_log(
      v_prop,
      'stock',
      p_store,
      v_month::text,
      'item_update',
      'item',
      v_item_id::text,
      v_code,
      v_name,
      'Koreksi / Opname barang: ' || array_to_string(v_diffs, '; '),
      v_reason,
      jsonb_build_object(
        'item_code', v_existing.item_code,
        'item_name', v_existing.item_name,
        'unit', v_existing.unit,
        'stock_awal', v_existing.stock_awal,
        'average_price', v_existing.average_price,
        'stock_akhir', v_existing.stock_akhir,
        'version', v_existing.version
      ),
      jsonb_build_object(
        'item_code', v_code,
        'item_name', v_name,
        'unit', v_unit,
        'stock_awal', p_stock_awal,
        'average_price', p_average_price,
        'stock_akhir', v_after_closing,
        'version', v_existing.version + 1
      )
    );
  else
    select coalesce(max(row_no), 0) + 1
    into v_next_row
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month;

    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit,
      stock_awal, total_in, total_out, stock_akhir, average_price, stock_value, version,
      opening_locked, price_locked
    )
    values (
      v_prop,
      p_store,
      v_month,
      v_next_row,
      v_code,
      v_name,
      v_unit,
      p_stock_awal,
      0,
      0,
      p_stock_awal,
      p_average_price,
      case when p_average_price is not null then p_stock_awal * p_average_price else null end,
      1,
      true,
      true
    )
    returning id into v_item_id;

    delete from public.sheet_hk_deleted_items
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

    perform public.recalc_web_stock_month(v_prop, p_store, v_month);

    perform public._append_sheet_audit_log(
      v_prop,
      'stock',
      p_store,
      v_month::text,
      'item_create',
      'item',
      v_item_id::text,
      v_code,
      v_name,
      'Tambah barang baru: ' || v_name || ' (' || v_code || '), Stok Awal ' || p_stock_awal::text
        || coalesce(' ' || v_unit, '')
        || coalesce(', Harga Rp ' || p_average_price::text, ''),
      left(
        case
          when v_reason is not null and length(v_reason) >= 3 then v_reason
          when v_reason is not null then 'Tambah barang baru: ' || v_reason
          else 'Tambah barang baru di web'
        end,
        300
      ),
      null,
      jsonb_build_object(
        'item_code', v_code,
        'item_name', v_name,
        'unit', v_unit,
        'stock_awal', p_stock_awal,
        'average_price', p_average_price,
        'stock_akhir', p_stock_awal
      )
    );
  end if;

  return jsonb_build_object(
    'period_month', v_month,
    'item_code', v_code,
    'created', v_is_new
  );
end;
$$;

revoke all on function public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, int, text, text) from public, anon;
grant execute on function public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, int, text, text) to authenticated;

create or replace function public.delete_web_stock_item(
  p_store text,
  p_period_month date,
  p_item_code text,
  p_force_with_movements boolean default false,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_period_month)::date;
  v_code text := trim(coalesce(p_item_code, ''));
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_mode text;
  v_item public.sheet_hk_items%rowtype;
  v_move_count int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if not public._can_edit_data_sheets(v_username) then
    raise exception 'FORBIDDEN_EDIT_ACCESS';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if not public._can_access_data_sheet_store(v_username, p_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_period_month is null then
    raise exception 'INVALID_DATE';
  end if;
  perform public._assert_stock_period_open(v_month, 3);
  if v_code = '' then
    raise exception 'INVALID_ITEM_CODE';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'CHANGE_NOTE_REQUIRED';
  end if;
  if length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_mode is null then
    raise exception 'MONTH_NOT_FOUND';
  elsif v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  select * into v_item
  from public.sheet_hk_items
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code
  for update;

  if not found then
    raise exception 'ITEM_NOT_FOUND';
  end if;

  select count(*)::int into v_move_count
  from public.sheet_hk_movements
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

  if v_move_count > 0 and not coalesce(p_force_with_movements, false) then
    raise exception 'ITEM_HAS_MOVEMENTS:%', v_move_count;
  end if;

  if v_move_count > 0 then
    delete from public.sheet_hk_movements
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;
  end if;

  delete from public.sheet_hk_items
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

  insert into public.sheet_hk_deleted_items (property_id, store, period_month, item_code, deleted_by, deleted_at, reason)
  values (v_prop, p_store, v_month, v_code, auth.uid(), now(), v_reason)
  on conflict (property_id, store, period_month, item_code)
  do update set deleted_by = excluded.deleted_by, deleted_at = excluded.deleted_at, reason = excluded.reason;

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  perform public._append_sheet_audit_log(
    v_prop,
    'stock',
    p_store,
    v_month::text,
    'item_delete',
    'item',
    v_item.id::text,
    v_code,
    v_item.item_name,
    'Hapus barang "' || v_item.item_name || '" (' || v_code || ')'
      || case when v_move_count > 0 then ' beserta ' || v_move_count::text || ' catatan harian' else '' end,
    v_reason,
    jsonb_build_object(
      'item_code', v_item.item_code,
      'item_name', v_item.item_name,
      'unit', v_item.unit,
      'stock_awal', v_item.stock_awal,
      'total_in', v_item.total_in,
      'total_out', v_item.total_out,
      'stock_akhir', v_item.stock_akhir,
      'average_price', v_item.average_price,
      'deleted_movements', v_move_count
    ),
    null
  );

  return jsonb_build_object(
    'deleted', true,
    'item_code', v_code,
    'item_name', v_item.item_name,
    'deleted_movements', v_move_count
  );
end;
$$;

revoke all on function public.delete_web_stock_item(text, date, text, boolean, text) from public, anon;
grant execute on function public.delete_web_stock_item(text, date, text, boolean, text) to authenticated;

-- =====================================================================
-- 4. Perbarui RPC DML web dengan penjagaan akses DML & RBAC edit/hapus
-- =====================================================================
create or replace function public.create_web_dml_sheet(
  p_list_date date,
  p_copy_from_sheet text default null,
  p_copy_qty boolean default false,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_name text := to_char(p_list_date, 'DD-MM-YY');
  v_existing_name text;
  v_existing_mode text;
  v_source text := nullif(trim(coalesce(p_copy_from_sheet, '')), '');
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_copied int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if not public._can_access_data_sheet_store(v_username, 'dml') then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_list_date is null then
    raise exception 'INVALID_DATE';
  end if;
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select sheet_name, input_mode into v_existing_name, v_existing_mode
  from public.sheet_dml_sheets
  where property_id = v_prop and (sheet_name = v_name or list_date = p_list_date)
  order by case when input_mode = 'web' then 0 else 1 end
  limit 1;

  if v_existing_mode is not null then
    return jsonb_build_object(
      'sheet_name', v_existing_name,
      'list_date', p_list_date,
      'input_mode', v_existing_mode,
      'created', false,
      'copied_lines', 0
    );
  end if;

  insert into public.sheet_dml_sheets (
    property_id, sheet_name, list_date, content_hash, total_request, sheet_grand_total,
    line_count, outlets, warnings, input_mode, version
  )
  values (
    v_prop, v_name, p_list_date, 'web:' || v_name || ':1', 0, 0,
    0, '[]'::jsonb, '[]'::jsonb, 'web', 1
  );

  if v_source is not null then
    insert into public.sheet_dml_lines (
      property_id, sheet_name, list_date, row_no, outlet, item_code, item_name, unit,
      price, soh, qty_req, total, purchase_channel, note, version, created_by
    )
    select
      v_prop,
      v_name,
      p_list_date,
      row_number() over (order by row_no asc, id asc)::int,
      outlet,
      item_code,
      item_name,
      unit,
      price,
      null,
      case when coalesce(p_copy_qty, false) then qty_req else 0 end,
      case
        when coalesce(p_copy_qty, false) and price is not null and qty_req is not null
          then round(price * qty_req, 2)
        else 0
      end,
      purchase_channel,
      note,
      1,
      auth.uid()
    from public.sheet_dml_lines
    where property_id = v_prop and sheet_name = v_source;

    get diagnostics v_copied = row_count;
  end if;

  perform public.recalc_web_dml_sheet(v_prop, v_name);

  perform public._append_sheet_audit_log(
    v_prop,
    'dml',
    'dml',
    v_name,
    'dml_sheet_create',
    'dml_sheet',
    v_name,
    null,
    'DML ' || v_name,
    'Membuka lembar DML web ' || v_name || ' (' || p_list_date::text || ')'
      || case when v_copied > 0 then ' dengan ' || v_copied::text || ' baris disalin' else '' end,
    left(
      case
        when v_reason is not null and length(v_reason) >= 3 then v_reason
        when v_reason is not null then 'Buka lembar DML ' || v_name || ': ' || v_reason
        else 'Pembukaan lembar DML web ' || v_name
      end,
      300
    ),
    null,
    jsonb_build_object(
      'sheet_name', v_name,
      'list_date', p_list_date,
      'copied_lines', v_copied
    )
  );

  return jsonb_build_object(
    'sheet_name', v_name,
    'list_date', p_list_date,
    'input_mode', 'web',
    'created', true,
    'copied_lines', v_copied
  );
end;
$$;

revoke all on function public.create_web_dml_sheet(date, text, boolean, text) from public, anon;
grant execute on function public.create_web_dml_sheet(date, text, boolean, text) to authenticated;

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
  p_expected_version int default null,
  p_change_note text default null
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
  if p_price is not null and p_price < 0 then
    raise exception 'INVALID_PRICE';
  end if;
  if p_soh is not null and p_soh < 0 then
    raise exception 'INVALID_SOH';
  end if;
  if p_qty_req is not null and p_qty_req < 0 then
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

revoke all on function public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, int, text) from public, anon;
grant execute on function public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, int, text) to authenticated;

create or replace function public.delete_web_dml_line(
  p_line_id uuid,
  p_change_note text default null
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
  p_change_note text default null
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
