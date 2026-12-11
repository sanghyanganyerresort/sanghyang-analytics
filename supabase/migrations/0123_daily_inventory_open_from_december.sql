-- 0123: Daily Inventory boleh diisi mundur sampai 1 Des 2026 (permintaan pemilik 11 Des 2026).
--
-- Aturan biasa: input masuk/keluar dan transfer paling lama hari ini - 3 hari (WIB). Untuk Desember 2026 pemilik
-- membuka input sejak 1 Des 2026 sampai Desember tutup buku (31 Des + 3 hari = 3 Jan 2027). Sesudah itu fungsi
-- pembantu kembali ke hari ini - 3 hari dengan sendirinya, tanpa migrasi lanjutan.
-- Harus sama dengan earliestStockInputDate / STOCK_INPUT_OPEN_FROM di src/lib/sheets/hk-web-input.ts.
-- Isi kedua fungsi disalin dari definisi yang hidup di produksi; hanya baris batas backdate yang diganti.

create or replace function public._stock_earliest_input_date(p_today date, p_grace int)
returns date
language sql
immutable
set search_path = public
as $$
  select case
    when p_today <= date '2027-01-03' then least(p_today - greatest(p_grace, 0), date '2026-12-01')
    else p_today - greatest(p_grace, 0)
  end;
$$;

revoke all on function public._stock_earliest_input_date(date, int) from public, anon, authenticated;
grant execute on function public._stock_earliest_input_date(date, int) to service_role;

CREATE OR REPLACE FUNCTION public.create_web_stock_transfer(p_from_store text, p_to_store text, p_transfer_date date, p_item_code text, p_qty numeric, p_doc_no text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_transfer_date)::date;
  v_day smallint := extract(day from p_transfer_date)::smallint;
  v_today_wib date;
  v_code text := trim(coalesce(p_item_code, ''));
  v_doc_no text := nullif(trim(coalesce(p_doc_no, '')), '');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_combined_note text;
  v_audit_note text;
  v_lock_a text;
  v_lock_b text;
  v_from_mode text;
  v_to_mode text;
  v_src_item public.sheet_hk_items%rowtype;
  v_dst_exists boolean := false;
  v_dst_next_row int;
  v_transfer_id uuid;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if p_from_store not in (
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  ) then
    raise exception 'INVALID_STORE';
  end if;
  if p_to_store not in (
    'hk', 'main', 'eng', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  ) then
    raise exception 'INVALID_DESTINATION_STORE';
  end if;
  if p_from_store = p_to_store then
    raise exception 'SAME_STORE_TRANSFER';
  end if;
  if not public._can_access_data_sheet_store(v_username, p_from_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_transfer_date is null then
    raise exception 'INVALID_DATE';
  end if;
  v_today_wib := public._assert_stock_period_open(v_month, 3);
  if p_transfer_date > v_today_wib then
    raise exception 'FUTURE_DATE_NOT_ALLOWED:%', v_today_wib;
  end if;
  if p_transfer_date < public._stock_earliest_input_date(v_today_wib, 3) then
    raise exception 'BACKDATE_GRACE_EXPIRED:%', public._stock_earliest_input_date(v_today_wib, 3);
  end if;
  if v_code = '' then
    raise exception 'INVALID_ITEM_CODE';
  end if;
  if not public._is_finite_non_negative(p_qty) or p_qty <= 0 then
    raise exception 'INVALID_QTY';
  end if;
  if v_doc_no is not null and length(v_doc_no) > 80 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;
  if v_note is not null and length(v_note) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  -- Kunci dua gudang secara berurutan (LEAST -> GREATEST) untuk mencegah deadlock saat transfer bolak-balik bersamaan.
  v_lock_a := least(p_from_store, p_to_store);
  v_lock_b := greatest(p_from_store, p_to_store);
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_lock_a || ':' || v_prop::text));
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_lock_b || ':' || v_prop::text));

  -- Pastikan bulan divisi pengirim terbuka dalam mode web
  select input_mode into v_from_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_from_store and period_month = v_month;

  if v_from_mode is null then
    perform public._ensure_web_stock_month_internal(v_prop, p_from_store, v_month, 'Pembukaan otomatis bulan stok saat kirim transfer', null);
    v_from_mode := 'web';
  elsif v_from_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  select * into v_src_item
  from public.sheet_hk_items
  where property_id = v_prop and store = p_from_store and period_month = v_month and item_code = v_code
  for update;

  if not found then
    raise exception 'ITEM_NOT_FOUND:%', v_code;
  end if;

  -- Pastikan bulan divisi tujuan terbuka dalam mode web (aman untuk akun terbatas seperti devita)
  select input_mode into v_to_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_to_store and period_month = v_month;

  if v_to_mode is null then
    perform public._ensure_web_stock_month_internal(v_prop, p_to_store, v_month, 'Pembukaan otomatis bulan stok saat terima transfer dari ' || p_from_store, null);
    v_to_mode := 'web';
  elsif v_to_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  -- Buat otomatis barang di divisi tujuan (stock_awal = 0) bila belum ada pada bulan berjalan
  select exists (
    select 1 from public.sheet_hk_items
    where property_id = v_prop and store = p_to_store and period_month = v_month and item_code = v_src_item.item_code
  ) into v_dst_exists;

  if not v_dst_exists then
    select coalesce(max(row_no), 0) + 1
    into v_dst_next_row
    from public.sheet_hk_items
    where property_id = v_prop and store = p_to_store and period_month = v_month;

    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit, content,
      stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
      average_price, last_price, stock_value, version,
      opening_locked, price_locked, metadata_locked
    )
    values (
      v_prop,
      p_to_store,
      v_month,
      v_dst_next_row,
      v_src_item.item_code,
      v_src_item.item_name,
      v_src_item.unit,
      v_src_item.content,
      0,
      0,
      0,
      0,
      0,
      0,
      v_src_item.average_price,
      v_src_item.last_price,
      null,
      1,
      false,
      false,
      false
    );

    delete from public.sheet_hk_deleted_items
    where property_id = v_prop and store = p_to_store and period_month = v_month and item_code = v_src_item.item_code;
  end if;

  v_combined_note := nullif(trim(
    coalesce('No Bon: ' || v_doc_no, '')
    || case when v_doc_no is not null and v_note is not null then ' | ' else '' end
    || coalesce(v_note, '')
  ), '');
  if v_combined_note is not null then
    v_combined_note := left(v_combined_note, 300);
  end if;

  v_audit_note := left(
    case
      when v_combined_note is not null and length(v_combined_note) >= 3 then v_combined_note
      else 'Transfer stok ' || p_from_store || ' -> ' || p_to_store || ' tgl ' || p_transfer_date::text
    end,
    300
  );

  insert into public.sheet_stock_transfers (
    property_id, period_month, transfer_date, from_store, to_store,
    item_code, item_name, unit, content, qty, unit_price,
    doc_no, note, status, source, version,
    created_by, created_by_username, confirmed_by
  )
  values (
    v_prop, v_month, p_transfer_date, p_from_store, p_to_store,
    v_src_item.item_code, v_src_item.item_name, v_src_item.unit, v_src_item.content, p_qty, v_src_item.average_price,
    v_doc_no, v_note, 'posted', 'web_manual', 1,
    auth.uid(), v_username, auth.uid()
  )
  returning id into v_transfer_id;

  -- Sisi pengirim: transfer_out (mengurangi stok asal)
  insert into public.sheet_hk_movements (
    property_id, store, period_month, movement_date, item_code, day,
    qty_in, qty_out, location, note, created_by,
    movement_kind, transfer_id, counterparty_store
  )
  values (
    v_prop, p_from_store, v_month, p_transfer_date, v_src_item.item_code, v_day,
    null, p_qty, 'Transfer ke ' || p_to_store, v_combined_note, auth.uid(),
    'transfer_out', v_transfer_id, p_to_store
  );

  -- Sisi penerima: transfer_in (langsung menambah stok tujuan)
  insert into public.sheet_hk_movements (
    property_id, store, period_month, movement_date, item_code, day,
    qty_in, qty_out, location, note, created_by,
    movement_kind, transfer_id, counterparty_store
  )
  values (
    v_prop, p_to_store, v_month, p_transfer_date, v_src_item.item_code, v_day,
    p_qty, null, null, v_combined_note, auth.uid(),
    'transfer_in', v_transfer_id, p_from_store
  );

  perform public.recalc_web_stock_month(v_prop, p_from_store, v_month);
  perform public.recalc_web_stock_month(v_prop, p_to_store, v_month);

  perform public._append_sheet_audit_log(
    v_prop, 'stock', p_from_store, v_month::text, 'transfer_create', 'transfer', v_transfer_id::text,
    v_src_item.item_code, v_src_item.item_name,
    'Kirim transfer ' || p_transfer_date::text || ': -' || p_qty::text || coalesce(' ' || v_src_item.unit, '') || ' ke ' || p_to_store,
    v_audit_note,
    null,
    jsonb_build_object(
      'transfer_id', v_transfer_id,
      'transfer_date', p_transfer_date,
      'from_store', p_from_store,
      'to_store', p_to_store,
      'qty', p_qty,
      'doc_no', v_doc_no,
      'note', v_note,
      'status', 'posted'
    )
  );

  perform public._append_sheet_audit_log(
    v_prop, 'stock', p_to_store, v_month::text, 'transfer_create', 'transfer', v_transfer_id::text,
    v_src_item.item_code, v_src_item.item_name,
    'Terima transfer otomatis ' || p_transfer_date::text || ': +' || p_qty::text || coalesce(' ' || v_src_item.unit, '') || ' dari ' || p_from_store,
    v_audit_note,
    null,
    jsonb_build_object(
      'transfer_id', v_transfer_id,
      'transfer_date', p_transfer_date,
      'from_store', p_from_store,
      'to_store', p_to_store,
      'qty', p_qty,
      'doc_no', v_doc_no,
      'note', v_note,
      'status', 'posted',
      'auto_created_item', not v_dst_exists
    )
  );

  return jsonb_build_object(
    'id', v_transfer_id,
    'period_month', v_month,
    'from_store', p_from_store,
    'to_store', p_to_store,
    'item_code', v_src_item.item_code,
    'item_name', v_src_item.item_name,
    'qty', p_qty,
    'version', 1,
    'auto_created_dest_item', not v_dst_exists
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.record_web_stock_movements(p_store text, p_movement_date date, p_entries jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if p_movement_date < public._stock_earliest_input_date(v_today_wib, 3) then
    raise exception 'BACKDATE_GRACE_EXPIRED:%', public._stock_earliest_input_date(v_today_wib, 3);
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
