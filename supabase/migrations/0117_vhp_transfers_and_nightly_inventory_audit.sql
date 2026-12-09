-- 0117: Sinkron Transfer Antar-Gudang Otomatis VHP (`inventory-transfers`),
--       Rekonsiliasi Anti-Dobel Transfer Manual vs VHP, dan Audit Malam Stok vs VHP (`inventory-audit`).
--
-- Ringkasan perubahan:
-- 1. Memperluas CHECK constraint `vhp_cloud_sync_state.stream` dengan `'inventory-transfers'` dan `'inventory-audit'`
--    sambil mempertahankan seluruh stream sebelumnya termasuk `'report-archive'` (0116).
-- 2. Menambahkan kolom `vhp_source_hash` (indeks unik parsial) dan `reconciled_by_transfer_id` pada `sheet_stock_transfers`.
-- 3. Memperluas `sheet_audit_logs_action_check` dengan `'vhp_transfer_sync'` dan `'transfer_reconcile'`.
-- 4. Memperbarui `recalc_web_stock_month` agar `sum_transfer_in` dan `sum_transfer_out` juga menyaring
--    `reconciled_by_movement_id is null` (anti-dobel untuk transfer manual yang sudah dicocokkan dengan transfer VHP).
-- 5. Memperkeras `update_or_cancel_web_stock_transfer` agar menolak edit/batal pada transfer otomatis VHP
--    (`VHP_TRANSFER_READONLY`) dan transfer yang sudah dicocokkan (`ALREADY_RECONCILED`).
-- 6. Menambahkan RPC `reconcile_manual_transfer_with_vhp` dengan kunci advisory alfabetis lintas 2 gudang & guard RBAC.
-- 7. Menambahkan tabel ber-RLS ketat `vhp_inventory_audit_alerts` (hanya `service_role` yang menulis lewat `/api/ingest/vhp-cloud`,
--    `authenticated` membaca sesuai hak akses gudang & operasional masing-masing, serta trigger `trg_block_readonly_write`).

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Perluas CHECK constraint stream pada vhp_cloud_sync_state
-- =====================================================================
do $$
declare
  v_con text;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'vhp_cloud_sync_state'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%fo-turnover%'
  loop
    execute format('alter table public.vhp_cloud_sync_state drop constraint %I', v_con);
  end loop;
end;
$$;

alter table public.vhp_cloud_sync_state
  add constraint vhp_cloud_sync_state_stream_check
  check (stream in (
    'all',
    'fo-turnover',
    'pos-journal',
    'fo-journal',
    'receiving',
    'occupancy',
    'finance',
    'pnl',
    'inventory-master',
    'pos-recipes',
    'report-archive',
    'inventory-transfers',
    'inventory-audit'
  ));

-- =====================================================================
-- 2. Kolom hash idempoten VHP & rekonsiliasi anti-dobel pada sheet_stock_transfers
-- =====================================================================
alter table public.sheet_stock_transfers
  add column if not exists vhp_source_hash text,
  add column if not exists reconciled_by_transfer_id uuid references public.sheet_stock_transfers(id) on delete set null;

create unique index if not exists idx_sheet_stock_transfers_vhp_hash
  on public.sheet_stock_transfers (property_id, vhp_source_hash)
  where vhp_source_hash is not null;

create index if not exists idx_sheet_stock_transfers_reconciled
  on public.sheet_stock_transfers (property_id, reconciled_by_transfer_id)
  where reconciled_by_transfer_id is not null;

-- =====================================================================
-- 3. Perluasan sheet_audit_logs_action_check
-- =====================================================================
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
    'transfer_reconcile'
  ));

-- =====================================================================
-- 4. Perbarui recalc_web_stock_month (anti-dobel transfer rekonsiliasi)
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
            and reconciled_by_movement_id is null
        ), 0) as sum_transfer_in,
        coalesce(sum(coalesce(qty_out, 0)) filter (
          where movement_kind in ('legacy', 'out_sales', 'out_usage', 'out_vhp')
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

    -- Propagasi rollover antarbulan mode web (pertahankan perilaku 0114)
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
-- 5. Perkeras update_or_cancel_web_stock_transfer (tolak vhp_sync & reconciled)
-- =====================================================================
create or replace function public.update_or_cancel_web_stock_transfer(
  p_transfer_id uuid,
  p_expected_version int,
  p_action text,
  p_qty numeric default null,
  p_doc_no text default null,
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
  v_action text := lower(trim(coalesce(p_action, '')));
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_doc_no text := nullif(trim(coalesce(p_doc_no, '')), '');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_combined_note text;
  v_from_store text;
  v_to_store text;
  v_lock_a text;
  v_lock_b text;
  v_tr public.sheet_stock_transfers%rowtype;
  v_from_mode text;
  v_to_mode text;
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
  if v_action not in ('update', 'cancel') then
    raise exception 'INVALID_ACTION';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'TRANSFER_CONFLICT';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'CHANGE_NOTE_REQUIRED';
  end if;
  if length(v_reason) > 300
     or (v_doc_no is not null and length(v_doc_no) > 80)
     or (v_note is not null and length(v_note) > 300) then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  select from_store, to_store into v_from_store, v_to_store
  from public.sheet_stock_transfers
  where id = p_transfer_id and property_id = v_prop;

  if not found then
    raise exception 'TRANSFER_NOT_FOUND';
  end if;
  if not public._can_access_data_sheet_store(v_username, v_from_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;

  v_lock_a := least(v_from_store, v_to_store);
  v_lock_b := greatest(v_from_store, v_to_store);
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_lock_a || ':' || v_prop::text));
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_lock_b || ':' || v_prop::text));

  select * into v_tr
  from public.sheet_stock_transfers
  where id = p_transfer_id and property_id = v_prop
  for update;

  if not found then
    raise exception 'TRANSFER_NOT_FOUND';
  end if;
  if v_tr.source = 'vhp_sync' then
    raise exception 'VHP_TRANSFER_READONLY';
  end if;
  if v_tr.reconciled_by_transfer_id is not null then
    raise exception 'ALREADY_RECONCILED';
  end if;
  if v_tr.status <> 'posted' then
    raise exception 'TRANSFER_NOT_ACTIVE';
  end if;
  if v_tr.version <> p_expected_version then
    raise exception 'TRANSFER_CONFLICT';
  end if;

  perform public._assert_stock_period_open(v_tr.period_month, 3);

  select input_mode into v_from_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_tr.from_store and period_month = v_tr.period_month;
  select input_mode into v_to_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_tr.to_store and period_month = v_tr.period_month;

  if v_from_mode is distinct from 'web' or v_to_mode is distinct from 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  if v_action = 'cancel' then
    delete from public.sheet_hk_movements
    where property_id = v_prop and transfer_id = v_tr.id;

    update public.sheet_stock_transfers
    set
      status = 'cancelled',
      version = version + 1,
      updated_at = now()
    where id = v_tr.id and property_id = v_prop;

    perform public.recalc_web_stock_month(v_prop, v_tr.from_store, v_tr.period_month);
    perform public.recalc_web_stock_month(v_prop, v_tr.to_store, v_tr.period_month);

    perform public._append_sheet_audit_log(
      v_prop, 'stock', v_tr.from_store, v_tr.period_month::text, 'transfer_cancel', 'transfer', v_tr.id::text,
      v_tr.item_code, v_tr.item_name,
      'Batalkan kirim transfer tgl ' || v_tr.transfer_date::text || ': ' || v_tr.qty::text || coalesce(' ' || v_tr.unit, '') || ' ke ' || v_tr.to_store,
      v_reason,
      jsonb_build_object('qty', v_tr.qty, 'doc_no', v_tr.doc_no, 'note', v_tr.note, 'status', v_tr.status, 'version', v_tr.version),
      jsonb_build_object('qty', v_tr.qty, 'doc_no', v_tr.doc_no, 'note', v_tr.note, 'status', 'cancelled', 'version', v_tr.version + 1)
    );

    perform public._append_sheet_audit_log(
      v_prop, 'stock', v_tr.to_store, v_tr.period_month::text, 'transfer_cancel', 'transfer', v_tr.id::text,
      v_tr.item_code, v_tr.item_name,
      'Pembatalan terima transfer tgl ' || v_tr.transfer_date::text || ': ' || v_tr.qty::text || coalesce(' ' || v_tr.unit, '') || ' dari ' || v_tr.from_store,
      v_reason,
      jsonb_build_object('qty', v_tr.qty, 'doc_no', v_tr.doc_no, 'note', v_tr.note, 'status', v_tr.status, 'version', v_tr.version),
      jsonb_build_object('qty', v_tr.qty, 'doc_no', v_tr.doc_no, 'note', v_tr.note, 'status', 'cancelled', 'version', v_tr.version + 1)
    );

    return jsonb_build_object(
      'id', v_tr.id,
      'action', 'cancel',
      'status', 'cancelled',
      'version', v_tr.version + 1
    );
  end if;

  if not public._is_finite_non_negative(p_qty) or p_qty <= 0 then
    raise exception 'INVALID_QTY';
  end if;

  if v_tr.qty = p_qty
     and v_tr.doc_no is not distinct from v_doc_no
     and v_tr.note is not distinct from v_note then
    raise exception 'NO_CHANGES';
  end if;

  v_combined_note := nullif(trim(
    coalesce('No Bon: ' || v_doc_no, '')
    || case when v_doc_no is not null and v_note is not null then ' | ' else '' end
    || coalesce(v_note, '')
  ), '');
  if v_combined_note is not null then
    v_combined_note := left(v_combined_note, 300);
  end if;

  update public.sheet_stock_transfers
  set
    qty = p_qty,
    doc_no = v_doc_no,
    note = v_note,
    version = version + 1,
    updated_at = now()
  where id = v_tr.id and property_id = v_prop;

  update public.sheet_hk_movements
  set
    qty_out = p_qty,
    note = v_combined_note,
    updated_at = now()
  where property_id = v_prop and transfer_id = v_tr.id and movement_kind = 'transfer_out';

  update public.sheet_hk_movements
  set
    qty_in = p_qty,
    note = v_combined_note,
    updated_at = now()
  where property_id = v_prop and transfer_id = v_tr.id and movement_kind = 'transfer_in';

  perform public.recalc_web_stock_month(v_prop, v_tr.from_store, v_tr.period_month);
  perform public.recalc_web_stock_month(v_prop, v_tr.to_store, v_tr.period_month);

  perform public._append_sheet_audit_log(
    v_prop, 'stock', v_tr.from_store, v_tr.period_month::text, 'transfer_update', 'transfer', v_tr.id::text,
    v_tr.item_code, v_tr.item_name,
    'Koreksi kirim transfer tgl ' || v_tr.transfer_date::text || ' ke ' || v_tr.to_store || ': ' || v_tr.qty::text || ' -> ' || p_qty::text,
    v_reason,
    jsonb_build_object('qty', v_tr.qty, 'doc_no', v_tr.doc_no, 'note', v_tr.note, 'version', v_tr.version),
    jsonb_build_object('qty', p_qty, 'doc_no', v_doc_no, 'note', v_note, 'version', v_tr.version + 1)
  );

  perform public._append_sheet_audit_log(
    v_prop, 'stock', v_tr.to_store, v_tr.period_month::text, 'transfer_update', 'transfer', v_tr.id::text,
    v_tr.item_code, v_tr.item_name,
    'Koreksi terima transfer tgl ' || v_tr.transfer_date::text || ' dari ' || v_tr.from_store || ': ' || v_tr.qty::text || ' -> ' || p_qty::text,
    v_reason,
    jsonb_build_object('qty', v_tr.qty, 'doc_no', v_tr.doc_no, 'note', v_tr.note, 'version', v_tr.version),
    jsonb_build_object('qty', p_qty, 'doc_no', v_doc_no, 'note', v_note, 'version', v_tr.version + 1)
  );

  return jsonb_build_object(
    'id', v_tr.id,
    'action', 'update',
    'qty', p_qty,
    'version', v_tr.version + 1
  );
end;
$$;

revoke all on function public.update_or_cancel_web_stock_transfer(uuid, int, text, numeric, text, text, text) from public, anon;
grant execute on function public.update_or_cancel_web_stock_transfer(uuid, int, text, numeric, text, text, text) to authenticated;

-- =====================================================================
-- 6. RPC baru: reconcile_manual_transfer_with_vhp (Anti-Dobel Transfer)
-- =====================================================================
create or replace function public.reconcile_manual_transfer_with_vhp(
  p_manual_transfer_id uuid,
  p_vhp_transfer_id uuid,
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
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_effective_reason text;
  v_from_store text;
  v_to_store text;
  v_lock_a text;
  v_lock_b text;
  v_manual public.sheet_stock_transfers%rowtype;
  v_vhp public.sheet_stock_transfers%rowtype;
  v_from_mode text;
  v_to_mode text;
  v_vhp_out_mov_id uuid;
  v_vhp_in_mov_id uuid;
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
  if p_manual_transfer_id is null or p_vhp_transfer_id is null or p_manual_transfer_id = p_vhp_transfer_id then
    raise exception 'TRANSFER_NOT_FOUND';
  end if;
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  select from_store, to_store
  into v_from_store, v_to_store
  from public.sheet_stock_transfers
  where id = p_manual_transfer_id and property_id = v_prop;

  if not found then
    raise exception 'TRANSFER_NOT_FOUND';
  end if;
  if not public._can_access_data_sheet_store(v_username, v_from_store)
     or not public._can_access_data_sheet_store(v_username, v_to_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;

  v_lock_a := least(v_from_store, v_to_store);
  v_lock_b := greatest(v_from_store, v_to_store);
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_lock_a || ':' || v_prop::text));
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_lock_b || ':' || v_prop::text));

  -- Kunci kedua baris transfer secara berurutan menurut ID agar bebas deadlock
  perform 1
  from public.sheet_stock_transfers
  where property_id = v_prop
    and id in (p_manual_transfer_id, p_vhp_transfer_id)
  order by id asc
  for update;

  select * into v_manual
  from public.sheet_stock_transfers
  where id = p_manual_transfer_id and property_id = v_prop;

  if not found then
    raise exception 'TRANSFER_NOT_FOUND';
  end if;

  select * into v_vhp
  from public.sheet_stock_transfers
  where id = p_vhp_transfer_id and property_id = v_prop;

  if not found then
    raise exception 'TRANSFER_NOT_FOUND';
  end if;

  if v_manual.source <> 'web_manual' or v_manual.status <> 'posted' then
    raise exception 'RECONCILE_INVALID_MANUAL';
  end if;
  if v_manual.reconciled_by_transfer_id is not null then
    raise exception 'ALREADY_RECONCILED';
  end if;
  if v_vhp.source <> 'vhp_sync' or v_vhp.status <> 'posted' then
    raise exception 'RECONCILE_INVALID_VHP';
  end if;
  if v_manual.period_month <> v_vhp.period_month then
    raise exception 'RECONCILE_MONTH_MISMATCH';
  end if;
  if v_manual.from_store <> v_vhp.from_store or v_manual.to_store <> v_vhp.to_store then
    raise exception 'RECONCILE_STORE_MISMATCH';
  end if;
  if v_manual.item_code <> v_vhp.item_code then
    raise exception 'RECONCILE_ITEM_MISMATCH';
  end if;

  if exists (
    select 1
    from public.sheet_stock_transfers
    where property_id = v_prop
      and reconciled_by_transfer_id = v_vhp.id
  ) then
    raise exception 'VHP_TRANSFER_ALREADY_CLAIMED';
  end if;

  perform public._assert_stock_period_open(v_manual.period_month, 3);

  select input_mode into v_from_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_manual.from_store and period_month = v_manual.period_month;
  select input_mode into v_to_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_manual.to_store and period_month = v_manual.period_month;

  if v_from_mode is distinct from 'web' or v_to_mode is distinct from 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  select id into v_vhp_out_mov_id
  from public.sheet_hk_movements
  where property_id = v_prop
    and transfer_id = v_vhp.id
    and movement_kind = 'transfer_out'
  limit 1;

  select id into v_vhp_in_mov_id
  from public.sheet_hk_movements
  where property_id = v_prop
    and transfer_id = v_vhp.id
    and movement_kind = 'transfer_in'
  limit 1;

  if v_vhp_out_mov_id is null or v_vhp_in_mov_id is null then
    raise exception 'RECONCILE_INVALID_VHP';
  end if;

  v_effective_reason := left(
    case
      when v_reason is not null and length(v_reason) >= 3 then v_reason
      when v_reason is not null then 'Cocokkan transfer manual dengan VHP: ' || v_reason
      else 'Cocokkan transfer manual dengan transfer otomatis VHP'
    end,
    300
  );

  update public.sheet_stock_transfers
  set
    reconciled_by_transfer_id = v_vhp.id,
    version = version + 1,
    updated_at = now()
  where id = v_manual.id and property_id = v_prop;

  update public.sheet_hk_movements
  set
    reconciled_by_movement_id = v_vhp_out_mov_id,
    updated_at = now()
  where property_id = v_prop
    and transfer_id = v_manual.id
    and movement_kind = 'transfer_out';

  update public.sheet_hk_movements
  set
    reconciled_by_movement_id = v_vhp_in_mov_id,
    updated_at = now()
  where property_id = v_prop
    and transfer_id = v_manual.id
    and movement_kind = 'transfer_in';

  perform public.recalc_web_stock_month(v_prop, v_manual.from_store, v_manual.period_month);
  perform public.recalc_web_stock_month(v_prop, v_manual.to_store, v_manual.period_month);

  perform public._append_sheet_audit_log(
    v_prop, 'stock', v_manual.from_store, v_manual.period_month::text, 'transfer_reconcile', 'transfer', v_manual.id::text,
    v_manual.item_code, v_manual.item_name,
    'Cocokkan transfer keluar manual tgl ' || v_manual.transfer_date::text || ' (' || v_manual.qty::text || ') dengan transfer VHP ' || coalesce(v_vhp.doc_no, v_vhp.id::text),
    v_effective_reason,
    jsonb_build_object('manual_transfer_id', v_manual.id, 'manual_qty', v_manual.qty, 'reconciled_by_transfer_id', null),
    jsonb_build_object('manual_transfer_id', v_manual.id, 'vhp_transfer_id', v_vhp.id, 'vhp_doc_no', v_vhp.doc_no, 'vhp_qty', v_vhp.qty)
  );

  perform public._append_sheet_audit_log(
    v_prop, 'stock', v_manual.to_store, v_manual.period_month::text, 'transfer_reconcile', 'transfer', v_manual.id::text,
    v_manual.item_code, v_manual.item_name,
    'Cocokkan transfer masuk manual tgl ' || v_manual.transfer_date::text || ' (' || v_manual.qty::text || ') dengan transfer VHP ' || coalesce(v_vhp.doc_no, v_vhp.id::text),
    v_effective_reason,
    jsonb_build_object('manual_transfer_id', v_manual.id, 'manual_qty', v_manual.qty, 'reconciled_by_transfer_id', null),
    jsonb_build_object('manual_transfer_id', v_manual.id, 'vhp_transfer_id', v_vhp.id, 'vhp_doc_no', v_vhp.doc_no, 'vhp_qty', v_vhp.qty)
  );

  return jsonb_build_object(
    'manual_transfer_id', v_manual.id,
    'vhp_transfer_id', v_vhp.id,
    'from_store', v_manual.from_store,
    'to_store', v_manual.to_store,
    'period_month', v_manual.period_month,
    'reconciled', true
  );
end;
$$;

revoke all on function public.reconcile_manual_transfer_with_vhp(uuid, uuid, text) from public, anon;
grant execute on function public.reconcile_manual_transfer_with_vhp(uuid, uuid, text) to authenticated;

-- =====================================================================
-- 7. Tabel Audit Malam Stok vs VHP (public.vhp_inventory_audit_alerts)
-- =====================================================================
create table if not exists public.vhp_inventory_audit_alerts (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  audit_date date not null,
  period_month date not null check (extract(day from period_month) = 1),
  store text check (
    store is null
    or store in (
      'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
      'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
    )
  ),
  category text not null check (category in (
    'opening_mismatch',
    'balance_drift',
    'receiving_mismatch',
    'transfer_mismatch',
    'unmatched_code',
    'master_name_mismatch',
    'obsolete_recipe_ingredient'
  )),
  severity text not null check (severity in ('warning', 'error')),
  item_code text,
  item_name text,
  sheet_qty numeric,
  vhp_qty numeric,
  delta_qty numeric,
  summary_text text not null,
  details jsonb not null default '{}'::jsonb,
  vhp_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_vhp_inventory_audit_alerts_prop_month_date_store
  on public.vhp_inventory_audit_alerts (property_id, period_month, audit_date desc, store);

alter table public.vhp_inventory_audit_alerts enable row level security;

drop policy if exists vhp_inventory_audit_alerts_read on public.vhp_inventory_audit_alerts;
create policy vhp_inventory_audit_alerts_read on public.vhp_inventory_audit_alerts
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and (
      (store is not null and public._can_access_data_sheet_store((select public._current_app_username()), store))
      or (store is null and public._can_access_operational_data((select public._current_app_username())))
    )
  );

revoke all on table public.vhp_inventory_audit_alerts from public, anon, authenticated;
grant select on table public.vhp_inventory_audit_alerts to authenticated;
grant select, insert, update, delete on table public.vhp_inventory_audit_alerts to service_role;

do $$
begin
  if to_regprocedure('public._block_readonly_user_write()') is not null then
    drop trigger if exists trg_block_readonly_write on public.vhp_inventory_audit_alerts;
    create trigger trg_block_readonly_write
      before insert or update or delete on public.vhp_inventory_audit_alerts
      for each statement execute function public._block_readonly_user_write();
  end if;
end;
$$;
