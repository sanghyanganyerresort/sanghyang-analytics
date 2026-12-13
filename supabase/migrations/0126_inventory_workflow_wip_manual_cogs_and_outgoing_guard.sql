-- 0126_inventory_workflow_wip_manual_cogs_and_outgoing_guard.sql
-- Pembaruan menyeluruh alur Daily Inventory & COGS sesuai arahan pemilik (13 Des 2026):
-- 1. Membuka backdate tanpa batas 3 hari di seluruh /data-sheets (hanya menolak tanggal/bulan masa depan).
-- 2. Membatasi input IN manual khusus General Store (Main); departemen lain menerima barang lewat Outgoing/Ingoing.
-- 3. Memperkuat auto-create artikel tujuan saat Outgoing (fallback metadata vhp_master_items + label Outgoing).
-- 4. Menambahkan seksi Barang Setengah Jadi (WIP) khusus departemen F&B (kitchen, bistro, sg_food, sg_bev)
--    beserta RPC register_wip_item dan record_wip_production (otomatis potong bahan baku wip_out & tambah wip_in).
-- 5. Menambahkan fitur khusus Manual Menu OUT untuk Breakfast FIT & Banquet (pos_manual_menu_out_lines +
--    movement_kind = 'out_manual_menu' + RPC save_pos_manual_menu_out) yang kebal timpa sinkronisasi VHP.
-- 6. Menambahkan tabel staging vhp_transfer_staging untuk rekonsiliasi Outgoing tanggal 1-8 vs VHP dan
--    notifikasi lonceng kondisional mulai tanggal 9.

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Buka backdate tanpa batas hari di _stock_earliest_input_date & _assert_stock_period_open
-- =====================================================================
create or replace function public._stock_earliest_input_date(p_today date, p_grace int)
returns date
language sql
immutable
set search_path = ''
as $$
  select date '2000-01-01';
$$;

revoke all on function public._stock_earliest_input_date(date, int) from public, anon, authenticated;
grant execute on function public._stock_earliest_input_date(date, int) to service_role;

create or replace function public._assert_stock_period_open(
  p_period_month date,
  p_grace_days int default 3
)
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today_wib date := (now() at time zone 'Asia/Jakarta')::date;
  v_month_start date := date_trunc('month', p_period_month)::date;
  v_current_month date := date_trunc('month', v_today_wib)::date;
begin
  if v_month_start > v_current_month then
    raise exception 'FUTURE_MONTH_NOT_ALLOWED:%', v_current_month;
  end if;
  return v_today_wib;
end;
$$;

revoke all on function public._assert_stock_period_open(date, int) from public, anon, authenticated;
grant execute on function public._assert_stock_period_open(date, int) to service_role;

-- =====================================================================
-- 2. Kolom Barang Setengah Jadi (WIP) pada sheet_hk_items + perluasan CHECK constraints
-- =====================================================================
alter table public.sheet_hk_items
  add column if not exists item_section text not null default 'standard';

alter table public.sheet_hk_items
  drop constraint if exists sheet_hk_items_item_section_check;
alter table public.sheet_hk_items
  add constraint sheet_hk_items_item_section_check
  check (item_section in ('standard', 'semi_finished'));

alter table public.sheet_hk_items
  add column if not exists wip_recipe_no integer;

create index if not exists idx_sheet_hk_items_wip_section
  on public.sheet_hk_items (property_id, store, period_month, item_section)
  where item_section = 'semi_finished';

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
    'transfer_out',
    'wip_in',
    'wip_out',
    'out_manual_menu'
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
    'out_reconcile',
    'vhp_transfer_sync',
    'transfer_reconcile',
    'wip_register',
    'wip_production',
    'manual_menu_out'
  ));

alter table public.sheet_audit_logs
  drop constraint if exists sheet_audit_logs_entity_type_check;

alter table public.sheet_audit_logs
  add constraint sheet_audit_logs_entity_type_check check (entity_type in (
    'month',
    'item',
    'movement',
    'dml_sheet',
    'dml_line',
    'transfer',
    'wip_batch',
    'manual_menu_out'
  ));

-- =====================================================================
-- 3. Perbarui recalc_web_stock_month (wip_in, wip_out, out_manual_menu + rollover item_section)
-- =====================================================================
create or replace function public.recalc_web_stock_month(
  p_property_id uuid,
  p_store text,
  p_period_month date
)
returns void
language plpgsql
security definer
set search_path = ''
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
          where movement_kind in ('legacy', 'in_vhp', 'in_manual', 'wip_in')
            and reconciled_by_movement_id is null
        ), 0) as sum_in,
        coalesce(sum(coalesce(qty_in, 0)) filter (
          where movement_kind = 'transfer_in'
            and reconciled_by_movement_id is null
        ), 0) as sum_transfer_in,
        coalesce(sum(coalesce(qty_out, 0)) filter (
          where movement_kind in ('legacy', 'out_sales', 'out_usage', 'out_vhp', 'wip_out', 'out_manual_menu')
            and reconciled_by_movement_id is null
        ), 0) as sum_out,
        coalesce(sum(coalesce(qty_out, 0)) filter (
          where movement_kind = 'transfer_out'
            and reconciled_by_movement_id is null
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
        item_section, wip_recipe_no,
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
        prev.item_section,
        prev.wip_recipe_no,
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
        item_section = prev.item_section,
        wip_recipe_no = coalesce(prev.wip_recipe_no, nxt.wip_recipe_no),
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
          or nxt.item_section is distinct from prev.item_section
          or (prev.wip_recipe_no is not null and nxt.wip_recipe_no is distinct from prev.wip_recipe_no)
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

-- =====================================================================
-- 4. Perbarui create_web_stock_transfer (tanpa batas 3 hari, auto-create lengkap + fallback VHP master)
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

  -- Buat otomatis barang di divisi tujuan (stock_awal = 0) bila nomor artikel belum ada pada tujuan Outgoing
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
      else 'Outgoing stok ' || p_from_store || ' -> ' || p_to_store || ' tgl ' || p_transfer_date::text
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

  -- Sisi pengirim: Outgoing (transfer_out, mengurangi stok asal)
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

  -- Sisi penerima: Ingoing otomatis (transfer_in, menambah stok tujuan)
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
    'Outgoing ' || p_transfer_date::text || ': -' || p_qty::text || coalesce(' ' || v_src_item.unit, '') || ' ke ' || p_to_store,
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
    'Ingoing otomatis ' || p_transfer_date::text || ': +' || p_qty::text || coalesce(' ' || v_src_item.unit, '') || ' dari ' || p_from_store,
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

-- =====================================================================
-- 5. Perbarui record_web_stock_movements & update_web_stock_movement
--    (hapus batas backdate 3 hari + larang IN manual di luar General Store Main)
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
    'Hapus catatan harian tgl ' || v_row.movement_date::text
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

-- =====================================================================
-- 6. RPC Barang Setengah Jadi (WIP): register_wip_item & record_wip_production
-- =====================================================================
create or replace function public.register_wip_item(
  p_store text,
  p_period_month date,
  p_recipe_no int,
  p_item_name text,
  p_unit text default 'Porsi',
  p_stock_awal numeric default 0,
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
  v_month date := date_trunc('month', p_period_month)::date;
  v_code text;
  v_name text := trim(coalesce(p_item_name, ''));
  v_unit text := coalesce(nullif(trim(coalesce(p_unit, '')), ''), 'Porsi');
  v_awal numeric := coalesce(p_stock_awal, 0);
  v_note text := nullif(trim(coalesce(p_change_note, '')), '');
  v_mode text;
  v_next_row int;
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
  if p_recipe_no is null or p_recipe_no <= 0 then
    raise exception 'INVALID_RECIPE_NO';
  end if;
  if v_name = '' then
    raise exception 'INVALID_ITEM_NAME';
  end if;
  if not public._is_finite_non_negative(v_awal) then
    raise exception 'INVALID_QTY';
  end if;

  perform public._assert_stock_period_open(v_month, 3);
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_mode is null then
    perform public._ensure_web_stock_month_internal(v_prop, p_store, v_month, 'Pembukaan otomatis bulan stok untuk Barang Setengah Jadi', null);
  elsif v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  v_code := 'WIP-' || p_recipe_no::text;

  if exists (
    select 1 from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code
  ) then
    update public.sheet_hk_items
    set
      item_name = v_name,
      unit = v_unit,
      item_section = 'semi_finished',
      wip_recipe_no = p_recipe_no,
      stock_awal = v_awal,
      opening_locked = (v_awal > 0),
      version = version + 1,
      updated_at = now()
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;
  else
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
      v_prop, p_store, v_month, v_next_row, v_code, v_name, v_unit, 1,
      'semi_finished', p_recipe_no,
      v_awal, 0, 0, 0, 0, v_awal,
      1, (v_awal > 0), false, false
    );
  end if;

  delete from public.sheet_hk_deleted_items
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  perform public._append_sheet_audit_log(
    v_prop, 'stock', p_store, v_month::text, 'wip_register', 'item', v_code,
    v_code, v_name,
    'Daftar Barang Setengah Jadi ' || v_name || ' (resep #' || p_recipe_no::text || ', stok awal ' || v_awal::text || ' ' || v_unit || ')',
    coalesce(v_note, 'Pendaftaran opname Barang Setengah Jadi'),
    null,
    jsonb_build_object('item_code', v_code, 'wip_recipe_no', p_recipe_no, 'stock_awal', v_awal, 'unit', v_unit)
  );

  return jsonb_build_object(
    'item_code', v_code,
    'item_name', v_name,
    'wip_recipe_no', p_recipe_no,
    'stock_awal', v_awal
  );
end;
$$;

revoke all on function public.register_wip_item(text, date, int, text, text, numeric, text) from public, anon;
grant execute on function public.register_wip_item(text, date, int, text, text, numeric, text) to authenticated, service_role;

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

  -- Kumpulkan seluruh gudang terlibat secara terurut untuk advisory lock anti-deadlock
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

  -- Tambah stok barang setengah jadi (wip_in)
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

  -- Potong bahan baku penyusun (wip_out)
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
    'Produksi Barang Setengah Jadi ' || p_movement_date::text || ': +' || p_qty_produced::text || ' ' || v_wip_unit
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

-- =====================================================================
-- 7. Tabel & RPC Khusus Breakfast FIT & Banquet Manual Menu OUT
-- =====================================================================
create table if not exists public.pos_manual_menu_out_lines (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  sale_date date not null,
  period_month date not null check (extract(day from period_month) = 1),
  dept_no int not null,
  art_no int not null,
  menu_name text not null,
  qty_sold_snapshot numeric not null check (qty_sold_snapshot > 0),
  target_store text not null check (target_store in (
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  )),
  item_code text not null,
  item_name text not null,
  unit text,
  qty_per_portion numeric not null check (qty_per_portion > 0),
  total_qty_out numeric not null check (total_qty_out > 0),
  movement_id uuid references public.sheet_hk_movements(id) on delete set null,
  note text,
  version int not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  created_by_username text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_pos_manual_menu_out_prop_date
  on public.pos_manual_menu_out_lines (property_id, sale_date, dept_no, art_no);

alter table public.pos_manual_menu_out_lines enable row level security;
alter table public.pos_manual_menu_out_lines force row level security;

drop policy if exists pos_manual_menu_out_lines_read on public.pos_manual_menu_out_lines;
create policy pos_manual_menu_out_lines_read on public.pos_manual_menu_out_lines
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_data_sheet_store((select public._current_app_username()), target_store)
  );

revoke all on table public.pos_manual_menu_out_lines from public, anon, authenticated;
grant select on table public.pos_manual_menu_out_lines to authenticated;
grant select, insert, update, delete on table public.pos_manual_menu_out_lines to service_role;

do $$
begin
  if to_regprocedure('public._block_readonly_user_write()') is not null then
    execute 'drop trigger if exists trg_block_readonly_write on public.pos_manual_menu_out_lines';
    execute 'create trigger trg_block_readonly_write before insert or update or delete on public.pos_manual_menu_out_lines for each statement execute function public._block_readonly_user_write()';
  end if;
end;
$$;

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

  -- Kumpulkan semua gudang lama (dalam cakupan akses pengguna) + baru secara terurut untuk kunci advisory anti-deadlock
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

  -- Hapus movement lama dari menu & tanggal yang sama pada gudang yang diakses pengguna agar idempoten & tidak menimpa divisi lain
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
      'Simpan pemakaian manual ' || v_menu || ' tgl ' || p_sale_date::text || ' (' || p_qty_sold::text || ' porsi, ' || v_saved::text || ' bahan)',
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

-- =====================================================================
-- 8. Tabel Staging VHP Transfers untuk Perlindungan Outgoing Tgl 1-8 & Lonceng Tgl 9+
-- =====================================================================
create table if not exists public.vhp_transfer_staging (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  period_month date not null check (extract(day from period_month) = 1),
  transfer_date date not null,
  from_store text not null check (from_store in (
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  )),
  to_store text not null check (to_store in (
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  )),
  check (from_store <> to_store),
  item_code text not null,
  item_name text not null,
  unit text,
  qty numeric not null check (qty > 0),
  unit_price numeric,
  doc_no text,
  vhp_source_hash text not null,
  vhp_synced_at timestamptz not null default now(),
  unique (property_id, vhp_source_hash)
);

create index if not exists idx_vhp_transfer_staging_prop_month_date
  on public.vhp_transfer_staging (property_id, period_month, transfer_date);

alter table public.vhp_transfer_staging enable row level security;
alter table public.vhp_transfer_staging force row level security;

drop policy if exists vhp_transfer_staging_read on public.vhp_transfer_staging;
create policy vhp_transfer_staging_read on public.vhp_transfer_staging
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and (
      public._can_access_data_sheet_store((select public._current_app_username()), from_store)
      or public._can_access_data_sheet_store((select public._current_app_username()), to_store)
    )
  );

revoke all on table public.vhp_transfer_staging from public, anon, authenticated;
grant select on table public.vhp_transfer_staging to authenticated;
grant select, insert, update, delete on table public.vhp_transfer_staging to service_role;

do $$
begin
  if to_regprocedure('public._block_readonly_user_write()') is not null then
    execute 'drop trigger if exists trg_block_readonly_write on public.vhp_transfer_staging';
    execute 'create trigger trg_block_readonly_write before insert or update or delete on public.vhp_transfer_staging for each statement execute function public._block_readonly_user_write()';
  end if;
end;
$$;
