-- 0114: Fondasi Master Barang VHP, Artikel POS & Resep, Audit Penjualan/COGS Harian,
--       serta jalur Keluar Otomatis POS (`out_vhp`) beserta rekonsiliasi anti-dobel.
--
-- Ringkasan perubahan:
-- 1. Menambahkan movement_kind = 'out_vhp' pada sheet_hk_movements dan melindungi baris 'out_vhp'
--    sebagai read-only di update_web_stock_movement, delete_web_stock_movement, dan delete_web_stock_item.
-- 2. Memperbarui recalc_web_stock_month agar sum_out mencakup 'out_vhp' serta menyaring
--    reconciled_by_movement_id is null (anti-dobel terhadap input keluar manual outlet).
-- 3. Menambahkan RPC reconcile_manual_out_with_vhp (simetris dengan reconcile_manual_in_with_vhp).
-- 4. Memperluas upsert_web_stock_item dengan parameter opsional p_content & p_last_price
--    (default null, 100% kompatibel dengan pemanggil lama) + guard eksplisit _is_readonly_user.
-- 5. Menambahkan 7 tabel ber-RLS ketat (hanya service_role yang boleh menulis via /api/ingest/vhp-cloud):
--    vhp_stores, vhp_master_items, vhp_pos_articles, vhp_recipes, vhp_recipe_lines,
--    vhp_pos_daily_sales_audit, dan vhp_pos_daily_consumption.

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Perluasan movement_kind ('out_vhp') & sheet_audit_logs action
-- =====================================================================
alter table public.sheet_hk_movements
  drop constraint if exists sheet_hk_movements_movement_kind_check;

alter table public.sheet_hk_movements
  add constraint sheet_hk_movements_movement_kind_check
  check (movement_kind in (
    'legacy',
    'in_vhp',
    'in_manual',
    'transfer_in',
    'out_sales',
    'out_usage',
    'out_vhp',
    'transfer_out'
  ));

alter table public.sheet_audit_logs
  drop constraint if exists sheet_audit_logs_action_check;

alter table public.sheet_audit_logs
  add constraint sheet_audit_logs_action_check check (action in (
    'month_open',
    'item_create',
    'item_update',
    'item_delete',
    'movement_create',
    'movement_update',
    'movement_delete',
    'sheet_carryover',
    'web_rollover',
    'dml_sheet_create',
    'dml_sheet_delete',
    'dml_line_create',
    'dml_line_update',
    'dml_line_delete',
    'transfer_create',
    'transfer_update',
    'transfer_cancel',
    'vhp_receiving_sync',
    'vhp_pos_out_sync',
    'in_reconcile',
    'out_reconcile'
  ));

-- =====================================================================
-- 2. Perbarui recalc_web_stock_month (tambah 'out_vhp' + anti-dobel reconciled_by_movement_id is null)
-- =====================================================================
create or replace function public.recalc_web_stock_month(
  p_property_id uuid,
  p_store text,
  p_period_month date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cur_month date := p_period_month;
  v_next_month date;
  v_next_mode text;
  v_count int;
  v_total numeric;
  v_next_max_row int;
  v_inserted int;
  v_inserted_codes text[];
  v_updated int;
  v_updated_codes text[];
  v_all_codes text[];
  v_total_propagated int;
  v_guard int := 0;
begin
  loop
    v_guard := v_guard + 1;
    if v_guard > 24 then
      exit;
    end if;

    with agg as (
      select
        item_code,
        coalesce(sum(coalesce(qty_in, 0)) filter (
          where movement_kind in ('legacy', 'in_vhp', 'in_manual')
            and reconciled_by_movement_id is null
        ), 0) as sum_in,
        coalesce(sum(coalesce(qty_in, 0)) filter (
          where movement_kind = 'transfer_in'
        ), 0) as sum_transfer_in,
        coalesce(sum(coalesce(qty_out, 0)) filter (
          where movement_kind in ('legacy', 'out_sales', 'out_usage', 'out_vhp')
            and reconciled_by_movement_id is null
        ), 0) as sum_out,
        coalesce(sum(coalesce(qty_out, 0)) filter (
          where movement_kind = 'transfer_out'
        ), 0) as sum_transfer_out
      from public.sheet_hk_movements
      where property_id = p_property_id
        and store = p_store
        and period_month = v_cur_month
      group by item_code
    )
    update public.sheet_hk_items i
    set
      total_in = coalesce(a.sum_in, 0),
      total_transfer_in = coalesce(a.sum_transfer_in, 0),
      total_out = coalesce(a.sum_out, 0),
      total_transfer_out = coalesce(a.sum_transfer_out, 0),
      stock_akhir = coalesce(i.stock_awal, 0)
        + coalesce(a.sum_in, 0)
        + coalesce(a.sum_transfer_in, 0)
        - coalesce(a.sum_out, 0)
        - coalesce(a.sum_transfer_out, 0),
      stock_value = case
        when i.average_price is not null
          and i.average_price >= 0
          and (
            coalesce(i.stock_awal, 0)
            + coalesce(a.sum_in, 0)
            + coalesce(a.sum_transfer_in, 0)
            - coalesce(a.sum_out, 0)
            - coalesce(a.sum_transfer_out, 0)
          ) >= 0
          then (
            coalesce(i.stock_awal, 0)
            + coalesce(a.sum_in, 0)
            + coalesce(a.sum_transfer_in, 0)
            - coalesce(a.sum_out, 0)
            - coalesce(a.sum_transfer_out, 0)
          ) * i.average_price
        else null
      end,
      updated_at = now()
    from (
      select i2.id, ag.sum_in, ag.sum_transfer_in, ag.sum_out, ag.sum_transfer_out
      from public.sheet_hk_items i2
      left join agg ag on ag.item_code = i2.item_code
      where i2.property_id = p_property_id
        and i2.store = p_store
        and i2.period_month = v_cur_month
    ) a
    where i.id = a.id;

    select
      count(*)::int,
      coalesce(sum(stock_value) filter (where stock_value is not null and stock_value >= 0), 0)
    into v_count, v_total
    from public.sheet_hk_items
    where property_id = p_property_id
      and store = p_store
      and period_month = v_cur_month;

    update public.sheet_hk_months
    set
      item_count = v_count,
      total_value = v_total,
      content_hash = 'web:' || v_cur_month::text || ':' || (version + 1)::text,
      version = version + 1,
      updated_at = now()
    where property_id = p_property_id
      and store = p_store
      and period_month = v_cur_month;

    -- Propagasi rollover antarbulan mode web (pertahankan perilaku 0097 & 0112)
    select period_month, input_mode
    into v_next_month, v_next_mode
    from public.sheet_hk_months
    where property_id = p_property_id
      and store = p_store
      and period_month > v_cur_month
    order by period_month asc
    limit 1;

    exit when v_next_month is null or v_next_mode <> 'web';

    select coalesce(max(row_no), 0)
    into v_next_max_row
    from public.sheet_hk_items
    where property_id = p_property_id
      and store = p_store
      and period_month = v_next_month;

    with inserted as (
      insert into public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, content,
        stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
        average_price, last_price, stock_value, version,
        opening_locked, price_locked, metadata_locked
      )
      select
        p_property_id,
        p_store,
        v_next_month,
        v_next_max_row + row_number() over (order by prev.row_no asc, prev.item_code asc)::int,
        prev.item_code,
        prev.item_name,
        prev.unit,
        prev.content,
        coalesce(prev.stock_akhir, 0),
        0,
        0,
        0,
        0,
        coalesce(prev.stock_akhir, 0),
        prev.average_price,
        prev.last_price,
        case
          when prev.average_price is not null and prev.average_price >= 0 and coalesce(prev.stock_akhir, 0) >= 0
            then coalesce(prev.stock_akhir, 0) * prev.average_price
          else null
        end,
        1,
        false,
        false,
        false
      from public.sheet_hk_items prev
      where prev.property_id = p_property_id
        and prev.store = p_store
        and prev.period_month = v_cur_month
        and not exists (
          select 1 from public.sheet_hk_items nxt
          where nxt.property_id = p_property_id
            and nxt.store = p_store
            and nxt.period_month = v_next_month
            and nxt.item_code = prev.item_code
        )
        and not exists (
          select 1 from public.sheet_hk_deleted_items del
          where del.property_id = p_property_id
            and del.store = p_store
            and del.period_month = v_next_month
            and del.item_code = prev.item_code
        )
      returning item_code
    )
    select count(*)::int, coalesce(array_agg(item_code), '{}'::text[])
    into v_inserted, v_inserted_codes
    from inserted;

    with updated as (
      update public.sheet_hk_items nxt
      set
        stock_awal = case when nxt.opening_locked then nxt.stock_awal else coalesce(prev.stock_akhir, 0) end,
        average_price = case when nxt.price_locked then nxt.average_price else prev.average_price end,
        last_price = case when nxt.price_locked then nxt.last_price else prev.last_price end,
        item_name = case when nxt.metadata_locked then nxt.item_name else prev.item_name end,
        unit = case when nxt.metadata_locked then nxt.unit else prev.unit end,
        content = case when nxt.metadata_locked then nxt.content else coalesce(prev.content, nxt.content) end,
        version = nxt.version + 1,
        updated_at = now()
      from public.sheet_hk_items prev
      where prev.property_id = p_property_id
        and prev.store = p_store
        and prev.period_month = v_cur_month
        and nxt.property_id = p_property_id
        and nxt.store = p_store
        and nxt.period_month = v_next_month
        and nxt.item_code = prev.item_code
        and (
          (nxt.opening_locked = false and coalesce(nxt.stock_awal, 0) is distinct from coalesce(prev.stock_akhir, 0))
          or (
            nxt.price_locked = false
            and (
              nxt.average_price is distinct from prev.average_price
              or nxt.last_price is distinct from prev.last_price
            )
          )
          or (
            nxt.metadata_locked = false
            and (
              nxt.item_name is distinct from prev.item_name
              or nxt.unit is distinct from prev.unit
              or (prev.content is not null and nxt.content is distinct from prev.content)
            )
          )
        )
      returning nxt.item_code
    )
    select count(*)::int, coalesce(array_agg(item_code), '{}'::text[])
    into v_updated, v_updated_codes
    from updated;

    v_total_propagated := v_inserted + v_updated;
    exit when v_total_propagated = 0;

    v_all_codes := array_cat(v_updated_codes, v_inserted_codes);

    perform public._append_sheet_audit_log(
      p_property_id,
      'stock',
      p_store,
      v_next_month::text,
      'web_rollover',
      'month',
      v_next_month::text,
      case when v_total_propagated = 1 then v_all_codes[1] else null end,
      'Rollover ' || v_cur_month::text || ' -> ' || v_next_month::text,
      'Sinkron otomatis ' || v_next_month::text || ' dari ' || v_cur_month::text
        || ' (' || v_updated::text || ' barang diperbarui, ' || v_inserted::text || ' barang baru disalin; nilai terkunci & barang terhapus tetap aman)',
      'Rollover otomatis karena perubahan pada bulan ' || v_cur_month::text,
      null,
      jsonb_build_object(
        'source_month', v_cur_month,
        'target_month', v_next_month,
        'updated_count', v_updated,
        'inserted_count', v_inserted,
        'updated_codes', to_jsonb(v_updated_codes[1:50]),
        'inserted_codes', to_jsonb(v_inserted_codes[1:50]),
        'item_codes', to_jsonb(v_all_codes[1:50])
      ),
      'system:web-rollover'
    );

    v_cur_month := v_next_month;
  end loop;
end;
$$;

revoke all on function public.recalc_web_stock_month(uuid, text, date) from public, anon, authenticated;
grant execute on function public.recalc_web_stock_month(uuid, text, date) to service_role;

-- =====================================================================
-- 3. Proteksi 'out_vhp' pada update/delete movement & delete item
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
  v_new_kind text;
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

  if v_in > 0 and v_out = 0 then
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
    'Ubah catatan harian tgl ' || v_row.movement_date::text || ' -> ' || p_movement_date::text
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
    count(*) filter (where movement_kind in ('transfer_in', 'transfer_out', 'in_vhp', 'out_vhp'))::int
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
$$;

revoke all on function public.delete_web_stock_item(text, date, text, boolean, text) from public, anon;
grant execute on function public.delete_web_stock_item(text, date, text, boolean, text) to authenticated;

-- =====================================================================
-- 4. RPC baru: reconcile_manual_out_with_vhp (anti-dobel keluar manual vs out_vhp)
-- =====================================================================
create or replace function public.reconcile_manual_out_with_vhp(
  p_store text,
  p_manual_movement_id uuid,
  p_vhp_movement_id uuid,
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
  v_manual public.sheet_hk_movements%rowtype;
  v_vhp public.sheet_hk_movements%rowtype;
  v_item_name text;
  v_mode text;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_effective_reason text;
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
  if p_manual_movement_id is null or p_vhp_movement_id is null or p_manual_movement_id = p_vhp_movement_id then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select * into v_manual
  from public.sheet_hk_movements
  where id = p_manual_movement_id and property_id = v_prop and store = p_store
  for update;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;

  select * into v_vhp
  from public.sheet_hk_movements
  where id = p_vhp_movement_id and property_id = v_prop and store = p_store
  for update;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;

  if v_manual.item_code <> v_vhp.item_code then
    raise exception 'RECONCILE_ITEM_MISMATCH';
  end if;
  if v_manual.period_month <> v_vhp.period_month then
    raise exception 'RECONCILE_MONTH_MISMATCH';
  end if;
  if v_manual.movement_kind not in ('out_sales', 'out_usage', 'legacy')
     or coalesce(v_manual.qty_out, 0) <= 0
     or coalesce(v_manual.qty_in, 0) > 0 then
    raise exception 'RECONCILE_INVALID_MANUAL';
  end if;
  if v_manual.reconciled_by_movement_id is not null then
    raise exception 'ALREADY_RECONCILED';
  end if;
  if v_vhp.movement_kind <> 'out_vhp' then
    raise exception 'RECONCILE_INVALID_VHP';
  end if;

  perform public._assert_stock_period_open(v_manual.period_month, 3);

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_manual.period_month;

  if v_mode is distinct from 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  update public.sheet_hk_movements
  set
    reconciled_by_movement_id = v_vhp.id,
    updated_at = now()
  where id = v_manual.id and property_id = v_prop;

  perform public.recalc_web_stock_month(v_prop, p_store, v_manual.period_month);

  select item_name into v_item_name
  from public.sheet_hk_items
  where property_id = v_prop and store = p_store and period_month = v_manual.period_month and item_code = v_manual.item_code;

  v_effective_reason := left(
    case
      when v_reason is not null and length(v_reason) >= 3 then v_reason
      else 'Cocokkan keluar manual dengan pemakaian resep POS VHP tgl ' || v_vhp.movement_date::text
    end,
    300
  );

  perform public._append_sheet_audit_log(
    v_prop, 'stock', p_store, v_manual.period_month::text, 'out_reconcile', 'movement', v_manual.id::text,
    v_manual.item_code, coalesce(v_item_name, v_manual.item_code),
    'Cocokkan keluar manual tgl ' || v_manual.movement_date::text || ' (-' || coalesce(v_manual.qty_out, 0)::text || ') dengan OUT POS VHP tgl '
      || v_vhp.movement_date::text || ' (-' || coalesce(v_vhp.qty_out, 0)::text || '); pakai data VHP agar tidak dobel',
    v_effective_reason,
    jsonb_build_object('reconciled_by_movement_id', null, 'qty_out', v_manual.qty_out, 'movement_date', v_manual.movement_date),
    jsonb_build_object('reconciled_by_movement_id', v_vhp.id, 'vhp_qty_out', v_vhp.qty_out, 'vhp_date', v_vhp.movement_date)
  );

  return jsonb_build_object(
    'manual_movement_id', v_manual.id,
    'vhp_movement_id', v_vhp.id,
    'period_month', v_manual.period_month,
    'reconciled', true
  );
end;
$$;

revoke all on function public.reconcile_manual_out_with_vhp(text, uuid, uuid, text) from public, anon;
grant execute on function public.reconcile_manual_out_with_vhp(text, uuid, uuid, text) to authenticated;

-- =====================================================================
-- 5. Perluas upsert_web_stock_item dengan p_content & p_last_price opsional
-- =====================================================================
drop function if exists public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, integer, text, text);

create or replace function public.upsert_web_stock_item(
  p_store text,
  p_period_month date,
  p_item_code text,
  p_item_name text,
  p_unit text,
  p_stock_awal numeric,
  p_average_price numeric,
  p_expected_version integer default null::integer,
  p_mode text default 'upsert'::text,
  p_change_note text default null::text,
  p_content numeric default null::numeric,
  p_last_price numeric default null::numeric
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
  v_next_content numeric;
  v_next_last_price numeric;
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
  if p_last_price is not null and not public._is_finite_non_negative(p_last_price) then
    raise exception 'INVALID_PRICE';
  end if;
  if p_content is not null and (not public._is_finite_non_negative(p_content) or p_content <= 0) then
    raise exception 'INVALID_CONTENT';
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

    v_next_content := coalesce(p_content, v_existing.content);
    v_next_last_price := coalesce(p_last_price, v_existing.last_price);

    if v_existing.item_name is distinct from v_name then
      v_diffs := array_append(v_diffs, 'Nama "' || v_existing.item_name || '" -> "' || v_name || '"');
    end if;
    if v_existing.unit is distinct from v_unit then
      v_diffs := array_append(v_diffs, 'Satuan "' || coalesce(v_existing.unit, '-') || '" -> "' || coalesce(v_unit, '-') || '"');
    end if;
    if v_existing.content is distinct from v_next_content then
      v_diffs := array_append(v_diffs, 'Isi Kemasan ' || coalesce(v_existing.content::text, '-') || ' -> ' || coalesce(v_next_content::text, '-'));
    end if;
    if coalesce(v_existing.stock_awal, 0) is distinct from p_stock_awal then
      v_diffs := array_append(v_diffs, 'Stok Awal ' || coalesce(v_existing.stock_awal, 0)::text || ' -> ' || p_stock_awal::text);
    end if;
    if v_existing.average_price is distinct from p_average_price then
      v_diffs := array_append(v_diffs, 'Harga ' || coalesce(v_existing.average_price::text, '-') || ' -> ' || coalesce(p_average_price::text, '-'));
    end if;
    if v_existing.last_price is distinct from v_next_last_price then
      v_diffs := array_append(v_diffs, 'Harga Terakhir ' || coalesce(v_existing.last_price::text, '-') || ' -> ' || coalesce(v_next_last_price::text, '-'));
    end if;

    if coalesce(array_length(v_diffs, 1), 0) = 0 then
      raise exception 'NO_CHANGES';
    end if;

    update public.sheet_hk_items
    set
      item_name = v_name,
      unit = v_unit,
      content = v_next_content,
      stock_awal = p_stock_awal,
      average_price = p_average_price,
      last_price = v_next_last_price,
      opening_locked = opening_locked or (coalesce(v_existing.stock_awal, 0) is distinct from p_stock_awal),
      price_locked = price_locked or (v_existing.average_price is distinct from p_average_price) or (v_existing.last_price is distinct from v_next_last_price),
      metadata_locked = metadata_locked or (v_existing.item_name is distinct from v_name) or (v_existing.unit is distinct from v_unit) or (v_existing.content is distinct from v_next_content),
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
        'content', v_existing.content,
        'stock_awal', v_existing.stock_awal,
        'average_price', v_existing.average_price,
        'last_price', v_existing.last_price,
        'stock_akhir', v_existing.stock_akhir,
        'version', v_existing.version
      ),
      jsonb_build_object(
        'item_code', v_code,
        'item_name', v_name,
        'unit', v_unit,
        'content', v_next_content,
        'stock_awal', p_stock_awal,
        'average_price', p_average_price,
        'last_price', v_next_last_price,
        'stock_akhir', v_after_closing,
        'version', v_existing.version + 1
      )
    );
  else
    select coalesce(max(row_no), 0) + 1
    into v_next_row
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month;

    v_next_last_price := coalesce(p_last_price, p_average_price);

    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit, content,
      stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
      average_price, last_price, stock_value, version,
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
      p_content,
      p_stock_awal,
      0,
      0,
      0,
      0,
      p_stock_awal,
      p_average_price,
      v_next_last_price,
      case when p_average_price is not null and p_average_price >= 0 and p_stock_awal >= 0 then p_stock_awal * p_average_price else null end,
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
        'content', p_content,
        'stock_awal', p_stock_awal,
        'average_price', p_average_price,
        'last_price', v_next_last_price,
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

revoke all on function public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, integer, text, text, numeric, numeric) from public, anon;
grant execute on function public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, integer, text, text, numeric, numeric) to authenticated;

-- =====================================================================
-- 6. Tabel Master Gudang & Master Barang VHP (l-lager, l-artikel)
-- =====================================================================
create table if not exists public.vhp_stores (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  store_no text not null,
  store_name text not null,
  daily_store text check (
    daily_store is null
    or daily_store in (
      'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
      'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
    )
  ),
  vhp_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, store_no)
);

alter table public.vhp_stores enable row level security;

drop policy if exists vhp_stores_read on public.vhp_stores;
create policy vhp_stores_read on public.vhp_stores
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and length(trim(coalesce((select public._current_app_username()), ''))) > 0
  );

revoke all on table public.vhp_stores from public, anon, authenticated;
grant select on table public.vhp_stores to authenticated;
grant select, insert, update, delete on table public.vhp_stores to service_role;

create table if not exists public.vhp_master_items (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  item_code text not null,
  item_name text not null,
  main_group_no int not null default 0,
  main_group_name text,
  subgroup_no int not null default 0,
  subgroup_name text,
  unit text,
  delivery_unit text,
  content numeric not null default 1 check (content > 0),
  delivery_factor numeric,
  vk_preis numeric not null default 0,
  ek_aktuell numeric not null default 0,
  ek_letzter numeric not null default 0,
  min_stock numeric,
  is_active boolean not null default true,
  vhp_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, item_code)
);

create index if not exists idx_vhp_master_items_prop_group
  on public.vhp_master_items (property_id, main_group_no, subgroup_no, item_code);

create index if not exists idx_vhp_master_items_prop_name_lower
  on public.vhp_master_items (property_id, lower(item_name) text_pattern_ops);

alter table public.vhp_master_items enable row level security;

drop policy if exists vhp_master_items_read on public.vhp_master_items;
create policy vhp_master_items_read on public.vhp_master_items
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and length(trim(coalesce((select public._current_app_username()), ''))) > 0
  );

revoke all on table public.vhp_master_items from public, anon, authenticated;
grant select on table public.vhp_master_items to authenticated;
grant select, insert, update, delete on table public.vhp_master_items to service_role;

-- =====================================================================
-- 7. Tabel Artikel POS & Resep VHP (h-artikel, h-rezept, h-rezlin)
-- =====================================================================
create table if not exists public.vhp_pos_articles (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  dept_no int not null,
  dept_name text,
  art_no int not null,
  item_name text not null,
  subgroup_no int not null default 0,
  subgroup_name text,
  main_group_no int not null default 0,
  unit_price numeric not null default 0,
  art_type int not null default 0,
  recipe_no int not null default 0,
  stock_art_no int not null default 0,
  vhp_store_no text,
  is_open_item boolean not null default false,
  is_package_header boolean not null default false,
  is_active boolean not null default true,
  vhp_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, dept_no, art_no)
);

create index if not exists idx_vhp_pos_articles_prop_recipe
  on public.vhp_pos_articles (property_id, recipe_no)
  where recipe_no > 0;

alter table public.vhp_pos_articles enable row level security;

drop policy if exists vhp_pos_articles_read on public.vhp_pos_articles;
create policy vhp_pos_articles_read on public.vhp_pos_articles
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

revoke all on table public.vhp_pos_articles from public, anon, authenticated;
grant select on table public.vhp_pos_articles to authenticated;
grant select, insert, update, delete on table public.vhp_pos_articles to service_role;

create table if not exists public.vhp_recipes (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  recipe_no int not null,
  recipe_name text not null,
  category_no int not null default 0,
  portion int not null default 1 check (portion >= 1),
  raw_portion int not null default 1,
  batch_cost_vhp numeric not null default 0,
  unit_cost_vhp numeric not null default 0,
  computed_unit_cost numeric not null default 0,
  cost_delta_vhp numeric not null default 0,
  max_nesting_depth int not null default 1,
  line_count int not null default 0,
  has_zero_cost_ingredient boolean not null default false,
  vhp_created_date date,
  vhp_modified_date date,
  vhp_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, recipe_no)
);

alter table public.vhp_recipes enable row level security;

drop policy if exists vhp_recipes_read on public.vhp_recipes;
create policy vhp_recipes_read on public.vhp_recipes
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

revoke all on table public.vhp_recipes from public, anon, authenticated;
grant select on table public.vhp_recipes to authenticated;
grant select, insert, update, delete on table public.vhp_recipes to service_role;

create table if not exists public.vhp_recipe_lines (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  recipe_no int not null,
  line_no int not null,
  component_code text not null,
  qty numeric not null default 0,
  is_subrecipe boolean not null default false,
  lost_pct numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, recipe_no, line_no)
);

create index if not exists idx_vhp_recipe_lines_prop_comp
  on public.vhp_recipe_lines (property_id, component_code, is_subrecipe);

alter table public.vhp_recipe_lines enable row level security;

drop policy if exists vhp_recipe_lines_read on public.vhp_recipe_lines;
create policy vhp_recipe_lines_read on public.vhp_recipe_lines
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

revoke all on table public.vhp_recipe_lines from public, anon, authenticated;
grant select on table public.vhp_recipe_lines to authenticated;
grant select, insert, update, delete on table public.vhp_recipe_lines to service_role;

-- =====================================================================
-- 8. Tabel Audit Harian Penjualan POS/COGS & Rekap Konsumsi Bahan (OUT Preview/Posted)
-- =====================================================================
create table if not exists public.vhp_pos_daily_sales_audit (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  sale_date date not null,
  dept_no int not null,
  outlet_name text not null,
  art_no int not null,
  item_name text not null,
  subgroup_no int,
  subgroup_name text,
  qty_sold numeric not null default 0,
  qty_cancelled numeric not null default 0,
  sales_amount numeric not null default 0,
  is_complimentary_or_zero boolean not null default false,
  is_package_header boolean not null default false,
  is_open_item boolean not null default false,
  recipe_no_snapshot int not null default 0,
  unit_cost_snapshot numeric,
  total_cogs numeric,
  cost_status text not null check (cost_status in (
    'costed',
    'package_header_excluded',
    'missing_recipe',
    'open_item_no_recipe',
    'zero_cost_recipe',
    'discount_or_voucher',
    'non_fnb_excluded'
  )),
  target_store text check (
    target_store is null
    or target_store in (
      'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
      'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
    )
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, sale_date, dept_no, art_no)
);

create index if not exists idx_vhp_pos_daily_sales_audit_prop_date
  on public.vhp_pos_daily_sales_audit (property_id, sale_date desc, dept_no, cost_status);

alter table public.vhp_pos_daily_sales_audit enable row level security;

drop policy if exists vhp_pos_daily_sales_audit_read on public.vhp_pos_daily_sales_audit;
create policy vhp_pos_daily_sales_audit_read on public.vhp_pos_daily_sales_audit
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

revoke all on table public.vhp_pos_daily_sales_audit from public, anon, authenticated;
grant select on table public.vhp_pos_daily_sales_audit to authenticated;
grant select, insert, update, delete on table public.vhp_pos_daily_sales_audit to service_role;

create table if not exists public.vhp_pos_daily_consumption (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  sale_date date not null,
  period_month date not null check (extract(day from period_month) = 1),
  dept_no int not null,
  outlet_name text not null,
  target_store text not null check (target_store in (
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  )),
  item_code text not null,
  item_name text not null,
  unit text,
  content_snapshot numeric not null default 1 check (content_snapshot > 0),
  qty_consumed numeric not null,
  unit_cost_snapshot numeric not null default 0,
  total_cogs numeric not null default 0,
  menu_breakdown jsonb not null default '[]'::jsonb,
  posted_movement_id uuid references public.sheet_hk_movements(id) on delete set null,
  posted_status text not null default 'preview' check (posted_status in (
    'preview',
    'posted',
    'skipped_store_unmapped',
    'skipped_month_readonly'
  )),
  source_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, sale_date, dept_no, target_store, item_code)
);

create index if not exists idx_vhp_pos_daily_consumption_prop_store_date
  on public.vhp_pos_daily_consumption (property_id, target_store, sale_date desc);

create index if not exists idx_vhp_pos_daily_consumption_prop_month
  on public.vhp_pos_daily_consumption (property_id, period_month, posted_status);

alter table public.vhp_pos_daily_consumption enable row level security;

drop policy if exists vhp_pos_daily_consumption_read on public.vhp_pos_daily_consumption;
create policy vhp_pos_daily_consumption_read on public.vhp_pos_daily_consumption
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), target_store)
  );

revoke all on table public.vhp_pos_daily_consumption from public, anon, authenticated;
grant select on table public.vhp_pos_daily_consumption to authenticated;
grant select, insert, update, delete on table public.vhp_pos_daily_consumption to service_role;

-- =====================================================================
-- 9. Pasang trigger blokir tulis akun baca-saja (gm/owner) pada seluruh tabel baru
-- =====================================================================
do $$
declare
  v_tbl text;
begin
  if to_regprocedure('public._block_readonly_user_write()') is not null then
    foreach v_tbl in array array[
      'vhp_stores',
      'vhp_master_items',
      'vhp_pos_articles',
      'vhp_recipes',
      'vhp_recipe_lines',
      'vhp_pos_daily_sales_audit',
      'vhp_pos_daily_consumption'
    ]
    loop
      execute format('drop trigger if exists trg_block_readonly_write on public.%I', v_tbl);
      execute format(
        'create trigger trg_block_readonly_write before insert or update or delete on public.%I for each statement execute function public._block_readonly_user_write()',
        v_tbl
      );
    end loop;
  end if;
end;
$$;
