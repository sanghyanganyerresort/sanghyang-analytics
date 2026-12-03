-- Penguatan validasi numerik (tolak NaN/Infinity pada stok web & DML),
-- pencegahan tabrakan kode otomatis lintas bulan selama masa tenggang 3 hari WIB,
-- serta pencabutan sisa hak EXECUTE fungsi trigger & RPC operasional untuk anon.

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Helper validasi angka terbatas non-negatif (tolak NULL, negatif, NaN, +/-Infinity)
-- =====================================================================
create or replace function public._is_finite_non_negative(p_val numeric)
returns boolean
language sql
immutable
as $$
  select p_val is not null and p_val >= 0 and p_val < 'Infinity'::numeric;
$$;

revoke all on function public._is_finite_non_negative(numeric) from public, anon, authenticated;
grant execute on function public._is_finite_non_negative(numeric) to service_role;

-- =====================================================================
-- 2. Kode barang otomatis anti-tabrakan lintas bulan aktif/berikutnya & tombstone
-- =====================================================================
create or replace function public._generate_unique_web_item_code(
  p_property_id uuid,
  p_store text,
  p_period_month date,
  p_item_name text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prefix text;
  v_base text;
  v_candidate text;
  v_seq int := 2;
begin
  v_prefix := case p_store
    when 'hk' then 'HKW'
    when 'main' then 'MSW'
    when 'bev' then 'BVW'
    when 'eng' then 'ENW'
    else 'STW'
  end;

  v_base := trim(both '-' from left(regexp_replace(upper(coalesce(p_item_name, '')), '[^A-Z0-9]+', '-', 'g'), 14));
  if v_base = '' then
    v_base := 'ITEM';
  end if;

  v_candidate := v_prefix || '-' || v_base;
  while exists (
    select 1 from public.sheet_hk_items
    where property_id = p_property_id
      and store = p_store
      and period_month >= p_period_month
      and item_code = v_candidate
  ) or exists (
    select 1 from public.sheet_hk_deleted_items
    where property_id = p_property_id
      and store = p_store
      and period_month >= p_period_month
      and item_code = v_candidate
  ) loop
    v_candidate := v_prefix || '-' || v_base || '-' || v_seq::text;
    v_seq := v_seq + 1;
  end loop;

  return v_candidate;
end;
$$;

revoke all on function public._generate_unique_web_item_code(uuid, text, date, text) from public, anon, authenticated;
grant execute on function public._generate_unique_web_item_code(uuid, text, date, text) to service_role;

-- =====================================================================
-- 3. Penguatan RPC stok web terhadap input numerik NaN / Infinity
-- =====================================================================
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
    if not public._is_finite_non_negative(v_in)
      or not public._is_finite_non_negative(v_out)
      or (v_in = 0 and v_out = 0)
    then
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

  if not public._is_finite_non_negative(v_in)
    or not public._is_finite_non_negative(v_out)
    or (v_in = 0 and v_out = 0)
  then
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
  if not public._is_finite_non_negative(p_stock_awal) then
    raise exception 'INVALID_STOCK_AWAL';
  end if;
  if p_average_price is not null and not public._is_finite_non_negative(p_average_price) then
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
      metadata_locked = metadata_locked or (v_existing.item_name is distinct from v_name) or (v_existing.unit is distinct from v_unit),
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
      opening_locked, price_locked, metadata_locked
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

-- =====================================================================
-- 4. Penguatan RPC DML terhadap input numerik NaN / Infinity
-- =====================================================================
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

revoke all on function public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, int, text) from public, anon;
grant execute on function public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, int, text) to authenticated;

-- =====================================================================
-- 5. Pencabutan sisa hak EXECUTE fungsi trigger & RPC operasional
-- =====================================================================
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

revoke all on function public.dbar_parts(uuid, date, date) from public, anon;
grant execute on function public.dbar_parts(uuid, date, date) to authenticated, service_role;

revoke all on function public.wa_booking_nights(uuid, date, date) from public, anon;
grant execute on function public.wa_booking_nights(uuid, date, date) to authenticated, service_role;
