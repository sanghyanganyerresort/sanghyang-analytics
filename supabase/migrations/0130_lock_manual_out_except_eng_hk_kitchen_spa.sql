-- 0130: Kunci input OUT manual untuk seluruh departemen kecuali Engineering (eng), Housekeeping (hk), Kitchen (kitchen), dan Spa (spa).
-- Departemen lain menerima pemotongan stok OUT secara otomatis dari penjualan kasir VHP (out_vhp), pemakaian menu manual
-- Breakfast FIT & Banquet (out_manual_menu), atau produksi Barang Setengah Jadi (wip_out), sementara kirim barang antar
-- departemen wajib lewat Outgoing (create_web_stock_transfer).

-- =====================================================================
-- 1. Perbarui update_web_stock_movement: cegah OUT manual di luar eng/hk/kitchen/spa (kecuali wip_out)
-- =====================================================================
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
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_store text;
  v_row public.sheet_hk_movements%rowtype;
  v_new_month date := date_trunc('month', p_movement_date)::date;
  v_today_wib date;
  v_mode text;
  v_in numeric := coalesce(p_qty_in, 0);
  v_out numeric := coalesce(p_qty_out, 0);
  v_loc text := nullif(trim(coalesce(p_location, '')), '');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_new_kind text;
  v_item_name text;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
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

  if v_row.movement_kind in ('transfer_in', 'transfer_out') then
    raise exception 'USE_TRANSFER_RPC';
  end if;
  if v_row.movement_kind in ('in_vhp', 'out_vhp') then
    raise exception 'VHP_MOVEMENT_READONLY';
  end if;
  if v_row.movement_kind = 'out_manual_menu' then
    raise exception 'USE_MANUAL_MENU_RPC';
  end if;
  if v_row.reconciled_by_movement_id is not null then
    raise exception 'ALREADY_RECONCILED';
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

  if v_mode is distinct from 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  if not public._is_finite_non_negative(v_in)
    or not public._is_finite_non_negative(v_out)
    or (v_in = 0 and v_out = 0)
  then
    raise exception 'INVALID_QTY';
  end if;
  if v_row.movement_kind = 'wip_in' and (v_in <= 0 or v_out > 0) then
    raise exception 'WIP_IN_ONLY_QTY_IN';
  end if;
  if v_row.movement_kind = 'wip_out' and (v_out <= 0 or v_in > 0) then
    raise exception 'WIP_OUT_ONLY_QTY_OUT';
  end if;
  if v_row.store <> 'main' and v_in > 0 and v_row.movement_kind <> 'wip_in' then
    raise exception 'IN_ONLY_MAIN_STORE';
  end if;
  if v_row.store not in ('eng', 'hk', 'kitchen', 'spa') and v_out > 0 and v_row.movement_kind <> 'wip_out' then
    raise exception 'OUT_MANUAL_LOCKED_STORE';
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

  if v_row.movement_kind in ('wip_in', 'wip_out') then
    v_new_kind := v_row.movement_kind;
  elsif v_in > 0 and v_out = 0 then
    v_new_kind := 'in_manual';
  elsif v_out > 0 and v_in = 0 then
    v_new_kind := case when v_row.movement_kind in ('out_sales', 'out_usage') then v_row.movement_kind else 'out_usage' end;
  else
    v_new_kind := 'legacy';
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
    movement_kind = v_new_kind,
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
    'Ubah catatan harian tgl ' || to_char(v_row.movement_date, 'DD/MM/YYYY') || ' -> ' || to_char(p_movement_date, 'DD/MM/YYYY')
      || ': Masuk ' || coalesce(v_row.qty_in, 0)::text || ' -> ' || v_in::text
      || ', Keluar ' || coalesce(v_row.qty_out, 0)::text || ' -> ' || v_out::text,
    v_reason,
    jsonb_build_object(
      'movement_date', v_row.movement_date,
      'movement_kind', v_row.movement_kind,
      'qty_in', v_row.qty_in,
      'qty_out', v_row.qty_out,
      'location', v_row.location,
      'note', v_row.note
    ),
    jsonb_build_object(
      'movement_date', p_movement_date,
      'movement_kind', v_new_kind,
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

-- =====================================================================
-- 2. Perbarui record_web_stock_movements: cegah OUT manual di luar eng/hk/kitchen/spa
-- =====================================================================
create or replace function public.record_web_stock_movements(
  p_store text,
  p_movement_date date,
  p_entries jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_movement_date)::date;
  v_day smallint := extract(day from p_movement_date)::smallint;
  v_today_wib date;
  v_date_id text;
  v_mode text;
  v_entry jsonb;
  v_code text;
  v_item_name text;
  v_in numeric;
  v_out numeric;
  v_loc text;
  v_note text;
  v_raw_kind text;
  v_kind text;
  v_mov_id uuid;
  v_inserted int := 0;
  v_parts text[];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if p_store not in (
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  ) then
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

  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'EMPTY_ENTRIES';
  end if;
  if jsonb_array_length(p_entries) > 300 then
    raise exception 'TOO_MANY_ENTRIES';
  end if;

  v_date_id := to_char(p_movement_date, 'DD/MM/YYYY');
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
    v_raw_kind := nullif(lower(trim(coalesce(v_entry ->> 'movementKind', ''))), '');

    if v_code = '' then
      raise exception 'INVALID_ITEM_CODE';
    end if;
    if not public._is_finite_non_negative(v_in)
      or not public._is_finite_non_negative(v_out)
      or (v_in = 0 and v_out = 0)
    then
      raise exception 'INVALID_QTY';
    end if;
    if p_store <> 'main' and (v_in > 0 or v_raw_kind = 'in_manual') then
      raise exception 'IN_ONLY_MAIN_STORE';
    end if;
    if p_store not in ('eng', 'hk', 'kitchen', 'spa') and (v_out > 0 or v_raw_kind in ('out_sales', 'out_usage')) then
      raise exception 'OUT_MANUAL_LOCKED_STORE';
    end if;
    if v_out > 0 and v_loc is null then
      raise exception 'LOCATION_REQUIRED';
    end if;
    if v_note is not null and length(v_note) > 300 then
      raise exception 'CHANGE_NOTE_TOO_LONG';
    end if;

    if v_raw_kind is not null then
      if v_raw_kind not in ('in_manual', 'out_sales', 'out_usage', 'legacy') then
        raise exception 'INVALID_MOVEMENT_KIND';
      end if;
      if v_raw_kind = 'in_manual' and (v_in <= 0 or v_out > 0) then
        raise exception 'INVALID_MOVEMENT_KIND';
      end if;
      if v_raw_kind in ('out_sales', 'out_usage') and (v_out <= 0 or v_in > 0) then
        raise exception 'INVALID_MOVEMENT_KIND';
      end if;
      v_kind := v_raw_kind;
    else
      if v_in > 0 and v_out = 0 then
        v_kind := 'in_manual';
      elsif v_out > 0 and v_in = 0 then
        v_kind := 'out_usage';
      else
        v_kind := 'legacy';
      end if;
    end if;

    select item_name into v_item_name
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

    if not found then
      raise exception 'ITEM_NOT_FOUND:%', v_code;
    end if;

    insert into public.sheet_hk_movements (
      property_id, store, period_month, movement_date, item_code, day,
      qty_in, qty_out, location, note, created_by, movement_kind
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
      auth.uid(),
      v_kind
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
      'Input harian ' || v_date_id || ': ' || array_to_string(v_parts, ', '),
      left(
        case
          when v_note is not null and length(v_note) >= 3 then v_note
          when v_note is not null then 'Input harian ' || v_date_id || ': ' || v_note
          else 'Input harian ' || v_date_id
        end,
        300
      ),
      null,
      jsonb_build_object(
        'movement_date', p_movement_date,
        'movement_kind', v_kind,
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
$function$;

revoke all on function public.record_web_stock_movements(text, date, jsonb) from public, anon;
grant execute on function public.record_web_stock_movements(text, date, jsonb) to authenticated;
