-- Migrasi 0127: Perbaikan rollover bulan Barang Setengah Jadi (WIP), guard hapus/ubah item & WIP,
-- perkerasan search_path='', serta penyeragaman format tanggal DD/MM/YYYY di ringkasan log audit stok.
--
-- Temuan audit adversarial atas migrasi 0126:
-- 1. `_ensure_web_stock_month_internal` belum menyalin `item_section` dan `wip_recipe_no` saat membuka bulan baru
--    (mis. Jan 2027 dari Des 2026), sehingga Barang Setengah Jadi (`WIP-*`) hilang dari section WIP dan berhenti
--    terpotong otomatis oleh kasir POS.
-- 2. `delete_web_stock_item` belum melindungi mutasi `out_manual_menu`, `wip_in`, dan `wip_out` dalam cek
--    `v_linked_count`, berisiko meninggalkan baris yatim pada `pos_manual_menu_out_lines`.
-- 3. `update_web_stock_movement` membiarkan baris `wip_in` diubah menjadi `qty_out > 0` atau `wip_out` menjadi
--    `qty_in > 0` sambil mempertahankan `movement_kind`, sehingga diabaikan oleh `recalc_web_stock_month`.
-- 4. Ringkasan log audit (`sheet_audit_logs.summary`) pada RPC 0126 masih mencetak `YYYY-MM-DD`, belum `DD/MM/YYYY`.

-- =====================================================================
-- 1. Perbarui _ensure_web_stock_month_internal & open_web_stock_month
--    (salin item_section & wip_recipe_no saat buka bulan baru + search_path = '')
-- =====================================================================
create or replace function public._ensure_web_stock_month_internal(
  p_property_id uuid,
  p_store text,
  p_target_month date,
  p_change_note text default null::text,
  p_system_actor text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_month date := date_trunc('month', p_target_month)::date;
  v_existing_mode text;
  v_prev_month date;
  v_sheet_label text;
  v_copied int := 0;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_months text[] := array['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
begin
  select input_mode
  into v_existing_mode
  from public.sheet_hk_months
  where property_id = p_property_id and store = p_store and period_month = v_month;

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
  where property_id = p_property_id and store = p_store and period_month < v_month;

  v_sheet_label := v_months[extract(month from v_month)::int] || ' ' || extract(year from v_month)::int::text;

  insert into public.sheet_hk_months (
    property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version
  )
  values (
    p_property_id, p_store, v_month, v_sheet_label, 'web:' || v_month::text || ':1', 0, 0, '[]'::jsonb, 'web', 1
  );

  if v_prev_month is not null then
    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit, content,
      item_section, wip_recipe_no,
      stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
      average_price, last_price, stock_value, version,
      opening_locked, price_locked, metadata_locked
    )
    select
      p_property_id,
      p_store,
      v_month,
      row_no,
      item_code,
      item_name,
      unit,
      content,
      coalesce(item_section, 'standard'),
      wip_recipe_no,
      coalesce(stock_akhir, 0),
      0,
      0,
      0,
      0,
      coalesce(stock_akhir, 0),
      average_price,
      last_price,
      case
        when average_price is not null and average_price >= 0 and coalesce(stock_akhir, 0) >= 0
          then coalesce(stock_akhir, 0) * average_price
        else null
      end,
      1,
      false,
      false,
      false
    from public.sheet_hk_items
    where property_id = p_property_id and store = p_store and period_month = v_prev_month
    order by row_no asc, item_code asc;

    get diagnostics v_copied = row_count;
  end if;

  perform public.recalc_web_stock_month(p_property_id, p_store, v_month);

  perform public._append_sheet_audit_log(
    p_property_id,
    'stock',
    p_store,
    v_month::text,
    'month_open',
    'month',
    v_month::text,
    null,
    v_sheet_label,
    'Membuka bulan stok web ' || v_sheet_label || ' (' || v_copied::text || ' barang disalin dari '
      || coalesce(to_char(v_prev_month, 'DD/MM/YYYY'), 'kosong') || ')',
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
    ),
    p_system_actor
  );

  return jsonb_build_object(
    'period_month', v_month,
    'input_mode', 'web',
    'created', true,
    'source_month', v_prev_month,
    'copied_items', v_copied
  );
end;
$function$;

revoke all on function public._ensure_web_stock_month_internal(uuid, text, date, text, text) from public, anon, authenticated;
grant execute on function public._ensure_web_stock_month_internal(uuid, text, date, text, text) to service_role;

create or replace function public.open_web_stock_month(
  p_store text,
  p_target_month date,
  p_change_note text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_target_month)::date;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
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
  if p_target_month is null then
    raise exception 'INVALID_DATE';
  end if;
  perform public._assert_stock_period_open(v_month, 3);
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  return public._ensure_web_stock_month_internal(v_prop, p_store, v_month, v_reason, null);
end;
$function$;

revoke all on function public.open_web_stock_month(text, date, text) from public, anon;
grant execute on function public.open_web_stock_month(text, date, text) to authenticated;

-- =====================================================================
-- 2. Perbarui delete_web_stock_item (lindungi out_manual_menu, wip_in, wip_out + search_path = '')
-- =====================================================================
create or replace function public.delete_web_stock_item(
  p_store text,
  p_period_month date,
  p_item_code text,
  p_force_with_movements boolean default false,
  p_change_note text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_period_month)::date;
  v_code text := trim(coalesce(p_item_code, ''));
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_mode text;
  v_item public.sheet_hk_items%rowtype;
  v_move_count int := 0;
  v_linked_count int := 0;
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
  if p_store not in (
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  ) then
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

  select
    count(*)::int,
    count(*) filter (
      where movement_kind in (
        'transfer_in', 'transfer_out', 'in_vhp', 'out_vhp', 'out_manual_menu', 'wip_in', 'wip_out'
      )
    )::int
  into v_move_count, v_linked_count
  from public.sheet_hk_movements
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

  if v_linked_count > 0 then
    raise exception 'ITEM_HAS_LINKED_TRANSFERS';
  end if;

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
      'total_transfer_in', v_item.total_transfer_in,
      'total_out', v_item.total_out,
      'total_transfer_out', v_item.total_transfer_out,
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
$function$;

revoke all on function public.delete_web_stock_item(text, date, text, boolean, text) from public, anon;
grant execute on function public.delete_web_stock_item(text, date, text, boolean, text) to authenticated;

-- =====================================================================
-- 3. Perbarui update_web_stock_movement (cegah pembalikan arah wip_in/wip_out + DD/MM/YYYY di log)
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
-- 4. Seragamkan format DD/MM/YYYY pada ringkasan audit log RPC 0126
--    (create_web_stock_transfer, record_web_stock_movements, delete_web_stock_movement,
--     record_wip_production, save_pos_manual_menu_out)
-- =====================================================================
create or replace function public.create_web_stock_transfer(
  p_from_store text,
  p_to_store text,
  p_transfer_date date,
  p_item_code text,
  p_qty numeric,
  p_doc_no text default null::text,
  p_note text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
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
  v_master_unit text;
  v_master_content numeric;
  v_master_avg numeric;
  v_master_last numeric;
  v_dst_exists boolean := false;
  v_dst_next_row int;
  v_dst_section text;
  v_dst_wip_recipe int;
  v_transfer_id uuid;
  v_date_id text;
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

  v_date_id := to_char(p_transfer_date, 'DD/MM/YYYY');
  v_lock_a := least(p_from_store, p_to_store);
  v_lock_b := greatest(p_from_store, p_to_store);
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_lock_a || ':' || v_prop::text));
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_lock_b || ':' || v_prop::text));

  select input_mode into v_from_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_from_store and period_month = v_month;

  if v_from_mode is null then
    perform public._ensure_web_stock_month_internal(v_prop, p_from_store, v_month, 'Pembukaan otomatis bulan stok saat Outgoing', null);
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

  select input_mode into v_to_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_to_store and period_month = v_month;

  if v_to_mode is null then
    perform public._ensure_web_stock_month_internal(v_prop, p_to_store, v_month, 'Pembukaan otomatis bulan stok saat terima Outgoing dari ' || p_from_store, null);
    v_to_mode := 'web';
  elsif v_to_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  select exists (
    select 1 from public.sheet_hk_items
    where property_id = v_prop and store = p_to_store and period_month = v_month and item_code = v_src_item.item_code
  ) into v_dst_exists;

  if not v_dst_exists then
    select m.unit, m.content, nullif(m.vk_preis, 0), nullif(m.ek_letzter, 0)
    into v_master_unit, v_master_content, v_master_avg, v_master_last
    from public.vhp_master_items m
    where m.property_id = v_prop and m.item_code = v_src_item.item_code
    limit 1;

    v_dst_section := case
      when v_src_item.item_section = 'semi_finished' and p_to_store in ('kitchen', 'bistro', 'sg_food', 'sg_bev')
        then 'semi_finished'
      else 'standard'
    end;
    v_dst_wip_recipe := case when v_dst_section = 'semi_finished' then v_src_item.wip_recipe_no else null end;

    select coalesce(max(row_no), 0) + 1
    into v_dst_next_row
    from public.sheet_hk_items
    where property_id = v_prop and store = p_to_store and period_month = v_month;

    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit, content,
      item_section, wip_recipe_no,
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
      coalesce(v_src_item.unit, v_master_unit),
      coalesce(v_src_item.content, v_master_content),
      v_dst_section,
      v_dst_wip_recipe,
      0,
      0,
      0,
      0,
      0,
      0,
      coalesce(v_src_item.average_price, v_master_avg),
      coalesce(v_src_item.last_price, v_master_last),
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
      else 'Outgoing stok ' || p_from_store || ' -> ' || p_to_store || ' tgl ' || v_date_id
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

  insert into public.sheet_hk_movements (
    property_id, store, period_month, movement_date, item_code, day,
    qty_in, qty_out, location, note, created_by,
    movement_kind, transfer_id, counterparty_store
  )
  values (
    v_prop, p_from_store, v_month, p_transfer_date, v_src_item.item_code, v_day,
    null, p_qty, 'Outgoing ke ' || p_to_store, v_combined_note, auth.uid(),
    'transfer_out', v_transfer_id, p_to_store
  );

  insert into public.sheet_hk_movements (
    property_id, store, period_month, movement_date, item_code, day,
    qty_in, qty_out, location, note, created_by,
    movement_kind, transfer_id, counterparty_store
  )
  values (
    v_prop, p_to_store, v_month, p_transfer_date, v_src_item.item_code, v_day,
    p_qty, null, 'Ingoing dari ' || p_from_store, v_combined_note, auth.uid(),
    'transfer_in', v_transfer_id, p_from_store
  );

  perform public.recalc_web_stock_month(v_prop, p_from_store, v_month);
  perform public.recalc_web_stock_month(v_prop, p_to_store, v_month);

  perform public._append_sheet_audit_log(
    v_prop, 'stock', p_from_store, v_month::text, 'transfer_create', 'transfer', v_transfer_id::text,
    v_src_item.item_code, v_src_item.item_name,
    'Outgoing ' || v_date_id || ': -' || p_qty::text || coalesce(' ' || v_src_item.unit, '') || ' ke ' || p_to_store,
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
    'Ingoing otomatis ' || v_date_id || ': +' || p_qty::text || coalesce(' ' || v_src_item.unit, '') || ' dari ' || p_from_store,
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

revoke all on function public.create_web_stock_transfer(text, text, date, text, numeric, text, text) from public, anon;
grant execute on function public.create_web_stock_transfer(text, text, date, text, numeric, text, text) to authenticated;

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

create or replace function public.delete_web_stock_movement(
  p_movement_id uuid,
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
  v_item_name text;
  v_mode text;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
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

  perform public._assert_stock_period_open(v_row.period_month, 3);

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_row.store and period_month = v_row.period_month;

  if v_mode is distinct from 'web' then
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
    'Hapus catatan harian tgl ' || to_char(v_row.movement_date, 'DD/MM/YYYY')
      || ' (Masuk ' || coalesce(v_row.qty_in, 0)::text || ', Keluar ' || coalesce(v_row.qty_out, 0)::text
      || coalesce(', Lokasi ' || v_row.location, '') || ')',
    v_reason,
    jsonb_build_object(
      'movement_date', v_row.movement_date,
      'movement_kind', v_row.movement_kind,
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
grant execute on function public.delete_web_stock_movement(uuid, text) to authenticated, service_role;

create or replace function public.record_wip_production(
  p_store text,
  p_movement_date date,
  p_recipe_no int,
  p_item_name text,
  p_unit text,
  p_qty_produced numeric,
  p_ingredients jsonb,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_movement_date)::date;
  v_day smallint := extract(day from p_movement_date)::smallint;
  v_today_wib date;
  v_wip_code text;
  v_wip_name text := trim(coalesce(p_item_name, ''));
  v_wip_unit text := coalesce(nullif(trim(coalesce(p_unit, '')), ''), 'Porsi');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_stores text[];
  v_s text;
  v_mode text;
  v_next_row int;
  v_ing jsonb;
  v_ing_store text;
  v_ing_code text;
  v_ing_qty numeric;
  v_ing_name text;
  v_ing_unit text;
  v_master_name text;
  v_master_unit text;
  v_master_content numeric;
  v_master_avg numeric;
  v_master_last numeric;
  v_wip_mov_id uuid;
  v_ing_count int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if p_store not in ('kitchen', 'bistro', 'sg_food', 'sg_bev') then
    raise exception 'WIP_FNB_STORE_ONLY';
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
  if p_recipe_no is null or p_recipe_no <= 0 then
    raise exception 'INVALID_RECIPE_NO';
  end if;
  if v_wip_name = '' then
    raise exception 'INVALID_ITEM_NAME';
  end if;
  if not public._is_finite_non_negative(p_qty_produced) or p_qty_produced <= 0 then
    raise exception 'INVALID_QTY';
  end if;
  if p_ingredients is null or jsonb_typeof(p_ingredients) <> 'array' or jsonb_array_length(p_ingredients) = 0 then
    raise exception 'EMPTY_INGREDIENTS';
  end if;
  if v_note is not null and length(v_note) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  select array_agg(distinct s order by s)
  into v_stores
  from (
    select p_store as s
    union all
    select coalesce(nullif(trim(elem ->> 'store'), ''), p_store) as s
    from jsonb_array_elements(p_ingredients) elem
  ) q;

  foreach v_s in array v_stores loop
    if v_s not in ('kitchen', 'bistro', 'sg_food', 'sg_bev', 'main', 'bar', 'dbc', 'banquet') then
      raise exception 'INVALID_STORE';
    end if;
    if not public._can_access_data_sheet_store(v_username, v_s) then
      raise exception 'FORBIDDEN_STORE_ACCESS';
    end if;
    perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_s || ':' || v_prop::text));
    select input_mode into v_mode
    from public.sheet_hk_months
    where property_id = v_prop and store = v_s and period_month = v_month;
    if v_mode is null then
      perform public._ensure_web_stock_month_internal(v_prop, v_s, v_month, 'Pembukaan otomatis bulan stok saat produksi Barang Setengah Jadi', null);
    elsif v_mode <> 'web' then
      raise exception 'MONTH_READONLY_SHEET';
    end if;
  end loop;

  v_wip_code := 'WIP-' || p_recipe_no::text;

  if not exists (
    select 1 from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_wip_code
  ) then
    select coalesce(max(row_no), 0) + 1
    into v_next_row
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month;

    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit, content,
      item_section, wip_recipe_no,
      stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
      version, opening_locked, price_locked, metadata_locked
    )
    values (
      v_prop, p_store, v_month, v_next_row, v_wip_code, v_wip_name, v_wip_unit, 1,
      'semi_finished', p_recipe_no,
      0, 0, 0, 0, 0, 0,
      1, false, false, false
    );
  else
    update public.sheet_hk_items
    set item_section = 'semi_finished', wip_recipe_no = p_recipe_no, updated_at = now()
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_wip_code;
  end if;

  delete from public.sheet_hk_deleted_items
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_wip_code;

  insert into public.sheet_hk_movements (
    property_id, store, period_month, movement_date, item_code, day,
    qty_in, qty_out, location, note, created_by, movement_kind
  )
  values (
    v_prop, p_store, v_month, p_movement_date, v_wip_code, v_day,
    p_qty_produced, null, 'Produksi Setengah Jadi',
    coalesce(v_note, 'Produksi ' || v_wip_name || ' (+' || p_qty_produced::text || ' ' || v_wip_unit || ')'),
    auth.uid(), 'wip_in'
  )
  returning id into v_wip_mov_id;

  for v_ing in select value from jsonb_array_elements(p_ingredients) loop
    v_ing_store := coalesce(nullif(trim(v_ing ->> 'store'), ''), p_store);
    v_ing_code := trim(coalesce(v_ing ->> 'itemCode', ''));
    v_ing_qty := coalesce((v_ing ->> 'qtyOut')::numeric, 0);
    v_ing_name := nullif(trim(coalesce(v_ing ->> 'itemName', '')), '');
    v_ing_unit := nullif(trim(coalesce(v_ing ->> 'unit', '')), '');

    if v_ing_code = '' then
      raise exception 'INVALID_ITEM_CODE';
    end if;
    if not public._is_finite_non_negative(v_ing_qty) or v_ing_qty <= 0 then
      raise exception 'INVALID_QTY';
    end if;

    if not exists (
      select 1 from public.sheet_hk_items
      where property_id = v_prop and store = v_ing_store and period_month = v_month and item_code = v_ing_code
    ) then
      select m.item_name, m.unit, m.content, nullif(m.vk_preis, 0), nullif(m.ek_letzter, 0)
      into v_master_name, v_master_unit, v_master_content, v_master_avg, v_master_last
      from public.vhp_master_items m
      where m.property_id = v_prop and m.item_code = v_ing_code
      limit 1;

      select coalesce(max(row_no), 0) + 1
      into v_next_row
      from public.sheet_hk_items
      where property_id = v_prop and store = v_ing_store and period_month = v_month;

      insert into public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, content,
        item_section,
        stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
        average_price, last_price, stock_value, version,
        opening_locked, price_locked, metadata_locked
      )
      values (
        v_prop, v_ing_store, v_month, v_next_row, v_ing_code,
        coalesce(v_master_name, v_ing_name, v_ing_code),
        coalesce(v_master_unit, v_ing_unit),
        v_master_content,
        'standard',
        0, 0, 0, 0, 0, 0,
        v_master_avg, v_master_last, null, 1,
        false, false, false
      );

      delete from public.sheet_hk_deleted_items
      where property_id = v_prop and store = v_ing_store and period_month = v_month and item_code = v_ing_code;
    end if;

    insert into public.sheet_hk_movements (
      property_id, store, period_month, movement_date, item_code, day,
      qty_in, qty_out, location, note, created_by, movement_kind
    )
    values (
      v_prop, v_ing_store, v_month, p_movement_date, v_ing_code, v_day,
      null, v_ing_qty, 'Produksi ' || v_wip_name,
      left(coalesce(v_note, 'Bahan untuk produksi ' || p_qty_produced::text || ' ' || v_wip_unit || ' ' || v_wip_name), 300),
      auth.uid(), 'wip_out'
    );

    v_ing_count := v_ing_count + 1;
  end loop;

  foreach v_s in array v_stores loop
    perform public.recalc_web_stock_month(v_prop, v_s, v_month);
  end loop;

  perform public._append_sheet_audit_log(
    v_prop, 'stock', p_store, v_month::text, 'wip_production', 'wip_batch', v_wip_mov_id::text,
    v_wip_code, v_wip_name,
    'Produksi Barang Setengah Jadi ' || to_char(p_movement_date, 'DD/MM/YYYY') || ': +' || p_qty_produced::text || ' ' || v_wip_unit
      || ' (' || v_ing_count::text || ' bahan baku dipotong)',
    coalesce(v_note, 'Produksi ' || v_wip_name),
    null,
    jsonb_build_object(
      'movement_id', v_wip_mov_id,
      'movement_date', p_movement_date,
      'wip_code', v_wip_code,
      'wip_recipe_no', p_recipe_no,
      'qty_produced', p_qty_produced,
      'ingredients_count', v_ing_count
    )
  );

  return jsonb_build_object(
    'movement_id', v_wip_mov_id,
    'item_code', v_wip_code,
    'qty_produced', p_qty_produced,
    'ingredients_deducted', v_ing_count
  );
end;
$$;

revoke all on function public.record_wip_production(text, date, int, text, text, numeric, jsonb, text) from public, anon;
grant execute on function public.record_wip_production(text, date, int, text, text, numeric, jsonb, text) to authenticated, service_role;

create or replace function public.save_pos_manual_menu_out(
  p_sale_date date,
  p_dept_no int,
  p_art_no int,
  p_menu_name text,
  p_qty_sold numeric,
  p_lines jsonb,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_month date := date_trunc('month', p_sale_date)::date;
  v_day smallint := extract(day from p_sale_date)::smallint;
  v_today_wib date;
  v_menu text := trim(coalesce(p_menu_name, ''));
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_stores text[];
  v_s text;
  v_mode text;
  v_line jsonb;
  v_store text;
  v_code text;
  v_name text;
  v_unit text;
  v_per_portion numeric;
  v_total_out numeric;
  v_master_name text;
  v_master_unit text;
  v_master_content numeric;
  v_master_avg numeric;
  v_master_last numeric;
  v_next_row int;
  v_mov_id uuid;
  v_saved int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if public._is_dashboard_only_user(v_username)
    or not (
      public._can_access_data_sheet_store(v_username, 'kitchen')
      or public._can_access_data_sheet_store(v_username, 'bistro')
      or public._can_access_data_sheet_store(v_username, 'banquet')
    ) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_sale_date is null then
    raise exception 'INVALID_DATE';
  end if;
  v_today_wib := public._assert_stock_period_open(v_month, 3);
  if p_sale_date > v_today_wib then
    raise exception 'FUTURE_DATE_NOT_ALLOWED:%', v_today_wib;
  end if;
  if v_menu = '' or not (v_menu ~* '\mbreakfast\M.*\mfit\M' or v_menu ~* '\mbanquet\M') then
    raise exception 'MENU_NOT_MANUAL_BREAKFAST_BANQUET';
  end if;
  if not public._is_finite_non_negative(p_qty_sold) or p_qty_sold <= 0 then
    raise exception 'INVALID_QTY';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'INVALID_LINES';
  end if;
  if v_note is not null and length(v_note) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  select coalesce(array_agg(distinct s order by s), '{}'::text[])
  into v_stores
  from (
    select target_store as s
    from public.pos_manual_menu_out_lines
    where property_id = v_prop and sale_date = p_sale_date and dept_no = p_dept_no and art_no = p_art_no
      and public._can_access_data_sheet_store(v_username, target_store)
    union all
    select trim(coalesce(elem ->> 'targetStore', '')) as s
    from jsonb_array_elements(p_lines) elem
    where trim(coalesce(elem ->> 'targetStore', '')) <> ''
  ) q;

  foreach v_s in array v_stores loop
    if v_s not in (
      'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
      'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
    ) then
      raise exception 'INVALID_STORE';
    end if;
    if not public._can_access_data_sheet_store(v_username, v_s) then
      raise exception 'FORBIDDEN_STORE_ACCESS';
    end if;
    perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_s || ':' || v_prop::text));
    select input_mode into v_mode
    from public.sheet_hk_months
    where property_id = v_prop and store = v_s and period_month = v_month;
    if v_mode is null then
      perform public._ensure_web_stock_month_internal(v_prop, v_s, v_month, 'Pembukaan otomatis bulan stok untuk pemakaian ' || v_menu, null);
    elsif v_mode <> 'web' then
      raise exception 'MONTH_READONLY_SHEET';
    end if;
  end loop;

  delete from public.sheet_hk_movements m
  where m.property_id = v_prop
    and m.movement_kind = 'out_manual_menu'
    and m.id in (
      select l.movement_id
      from public.pos_manual_menu_out_lines l
      where l.property_id = v_prop
        and l.sale_date = p_sale_date
        and l.dept_no = p_dept_no
        and l.art_no = p_art_no
        and l.movement_id is not null
        and public._can_access_data_sheet_store(v_username, l.target_store)
    );

  delete from public.pos_manual_menu_out_lines
  where property_id = v_prop
    and sale_date = p_sale_date
    and dept_no = p_dept_no
    and art_no = p_art_no
    and public._can_access_data_sheet_store(v_username, target_store);

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_store := trim(coalesce(v_line ->> 'targetStore', ''));
    v_code := trim(coalesce(v_line ->> 'itemCode', ''));
    v_name := nullif(trim(coalesce(v_line ->> 'itemName', '')), '');
    v_unit := nullif(trim(coalesce(v_line ->> 'unit', '')), '');
    v_per_portion := coalesce((v_line ->> 'qtyPerPortion')::numeric, 0);

    if v_store = '' or v_code = '' then
      raise exception 'INVALID_ITEM_CODE';
    end if;
    if not public._is_finite_non_negative(v_per_portion) or v_per_portion <= 0 then
      raise exception 'INVALID_QTY';
    end if;

    select m.item_name, m.unit, m.content, nullif(m.vk_preis, 0), nullif(m.ek_letzter, 0)
    into v_master_name, v_master_unit, v_master_content, v_master_avg, v_master_last
    from public.vhp_master_items m
    where m.property_id = v_prop and m.item_code = v_code
    limit 1;

    if v_master_name is null then
      raise exception 'VHP_ITEM_NOT_REGISTERED:%', v_code;
    end if;

    v_name := coalesce(v_master_name, v_name, v_code);
    v_unit := coalesce(v_master_unit, v_unit);
    v_total_out := round(p_qty_sold * v_per_portion, 6);
    if v_total_out <= 0 then
      raise exception 'INVALID_QTY';
    end if;

    if not exists (
      select 1 from public.sheet_hk_items
      where property_id = v_prop and store = v_store and period_month = v_month and item_code = v_code
    ) then
      select coalesce(max(row_no), 0) + 1
      into v_next_row
      from public.sheet_hk_items
      where property_id = v_prop and store = v_store and period_month = v_month;

      insert into public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, content,
        item_section,
        stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
        average_price, last_price, stock_value, version,
        opening_locked, price_locked, metadata_locked
      )
      values (
        v_prop, v_store, v_month, v_next_row, v_code, v_name, v_unit, v_master_content,
        'standard',
        0, 0, 0, 0, 0, 0,
        v_master_avg, v_master_last, null, 1,
        false, false, false
      );

      delete from public.sheet_hk_deleted_items
      where property_id = v_prop and store = v_store and period_month = v_month and item_code = v_code;
    end if;

    insert into public.sheet_hk_movements (
      property_id, store, period_month, movement_date, item_code, day,
      qty_in, qty_out, location, note, created_by, movement_kind
    )
    values (
      v_prop, v_store, v_month, p_sale_date, v_code, v_day,
      null, v_total_out, v_menu,
      left(
        coalesce(
          v_note,
          'Pemakaian ' || v_menu || ' (' || p_qty_sold::text || ' porsi x ' || v_per_portion::text || coalesce(' ' || v_unit, '') || ')'
        ),
        300
      ),
      auth.uid(), 'out_manual_menu'
    )
    returning id into v_mov_id;

    insert into public.pos_manual_menu_out_lines (
      property_id, sale_date, period_month, dept_no, art_no, menu_name,
      qty_sold_snapshot, target_store, item_code, item_name, unit,
      qty_per_portion, total_qty_out, movement_id, note,
      version, created_by, created_by_username
    )
    values (
      v_prop, p_sale_date, v_month, p_dept_no, p_art_no, v_menu,
      p_qty_sold, v_store, v_code, v_name, v_unit,
      v_per_portion, v_total_out, v_mov_id, v_note,
      1, auth.uid(), v_username
    );

    v_saved := v_saved + 1;
  end loop;

  foreach v_s in array v_stores loop
    perform public.recalc_web_stock_month(v_prop, v_s, v_month);
    perform public._append_sheet_audit_log(
      v_prop, 'stock', v_s, v_month::text, 'manual_menu_out', 'manual_menu_out',
      p_sale_date::text || ':' || p_dept_no::text || ':' || p_art_no::text,
      p_art_no::text, v_menu,
      'Simpan pemakaian manual ' || v_menu || ' tgl ' || to_char(p_sale_date, 'DD/MM/YYYY') || ' (' || p_qty_sold::text || ' porsi, ' || v_saved::text || ' bahan)',
      coalesce(v_note, 'Input pemakaian Breakfast FIT / Banquet'),
      null,
      jsonb_build_object(
        'sale_date', p_sale_date,
        'dept_no', p_dept_no,
        'art_no', p_art_no,
        'menu_name', v_menu,
        'qty_sold', p_qty_sold,
        'lines_saved', v_saved
      )
    );
  end loop;

  return jsonb_build_object(
    'sale_date', p_sale_date,
    'dept_no', p_dept_no,
    'art_no', p_art_no,
    'menu_name', v_menu,
    'lines_saved', v_saved
  );
end;
$$;

revoke all on function public.save_pos_manual_menu_out(date, int, int, text, numeric, jsonb, text) from public, anon;
grant execute on function public.save_pos_manual_menu_out(date, int, int, text, numeric, jsonb, text) to authenticated, service_role;
