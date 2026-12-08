-- 0112: Alur 4 tabel Daily Inventory (Keluar / OUT, Kirim Transfer / Outgoing, Terima Transfer / Ingoing otomatis,
-- dan Masuk / IN dari Receiving VHP + manual lengkap dengan rekonsiliasi anti-dobel).
-- Opsi A (disetujui pemilik, 8 Des 2026):
-- 1. Transfer langsung memotong stok asal (`transfer_out`) dan menambah stok tujuan (`transfer_in`) dalam 1 transaksi atomik.
-- 2. Jika barang / bulan belum ada di divisi tujuan, otomatis buka bulan mode 'web' dan buat baris barang dengan stock_awal = 0.
-- 3. Koreksi atau pembatalan transfer hanya oleh editor (`trian`, `demon`, `farras`) via RPC ber-OCC `update_or_cancel_web_stock_transfer`.
-- 4. Rekonsiliasi masuk manual terhadap Receiving VHP (`in_vhp`) menandai `reconciled_by_movement_id` agar tidak terhitung ganda
--    namun tetap menjaga jejak audit permanen.
-- 5. Rumus saldo: stock_akhir = coalesce(stock_awal, 0) + total_in + total_transfer_in - total_out - total_transfer_out,
--    dengan penjagaan nilai rupiah negatif dari migrasi 0097 tetap utuh.

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Perluasan kolom transfer pada sheet_hk_items
-- =====================================================================
alter table public.sheet_hk_items
  add column if not exists total_transfer_in numeric not null default 0;

alter table public.sheet_hk_items
  add column if not exists total_transfer_out numeric not null default 0;

-- =====================================================================
-- 2. Tabel transfer stok antar-divisi (sheet_stock_transfers) + RLS ketat
-- =====================================================================
create table if not exists public.sheet_stock_transfers (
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
  content numeric,
  qty numeric not null check (qty > 0),
  unit_price numeric,
  doc_no text,
  note text,
  status text not null default 'posted' check (status in ('pending', 'posted', 'rejected', 'cancelled')),
  source text not null default 'web_manual' check (source in ('web_manual', 'vhp_sync')),
  version int not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  created_by_username text,
  confirmed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sheet_stock_transfers_prop_from_month
  on public.sheet_stock_transfers (property_id, from_store, period_month, transfer_date desc);

create index if not exists idx_sheet_stock_transfers_prop_to_month
  on public.sheet_stock_transfers (property_id, to_store, period_month, transfer_date desc);

alter table public.sheet_stock_transfers enable row level security;

drop policy if exists sheet_stock_transfers_read on public.sheet_stock_transfers;
create policy sheet_stock_transfers_read on public.sheet_stock_transfers
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and (
      public._can_access_data_sheet_store((select public._current_app_username()), from_store)
      or public._can_access_data_sheet_store((select public._current_app_username()), to_store)
    )
  );

revoke all on table public.sheet_stock_transfers from public, anon, authenticated;
grant select on table public.sheet_stock_transfers to authenticated;
grant select, insert, update, delete on table public.sheet_stock_transfers to service_role;

do $$
begin
  if to_regprocedure('public._block_readonly_user_write()') is not null then
    execute 'drop trigger if exists trg_block_readonly_write on public.sheet_stock_transfers';
    execute 'create trigger trg_block_readonly_write before insert or update or delete on public.sheet_stock_transfers for each statement execute function public._block_readonly_user_write()';
  end if;
end;
$$;

-- =====================================================================
-- 3. Perluasan sheet_hk_movements (jenis pergerakan, tautan transfer, VHP, & rekonsiliasi)
-- =====================================================================
alter table public.sheet_hk_movements
  add column if not exists movement_kind text not null default 'legacy';

alter table public.sheet_hk_movements
  drop constraint if exists sheet_hk_movements_movement_kind_check;
alter table public.sheet_hk_movements
  add constraint sheet_hk_movements_movement_kind_check
  check (movement_kind in ('legacy', 'in_vhp', 'in_manual', 'transfer_in', 'out_sales', 'out_usage', 'transfer_out'));

alter table public.sheet_hk_movements
  add column if not exists transfer_id uuid references public.sheet_stock_transfers(id) on delete restrict;

alter table public.sheet_hk_movements
  add column if not exists counterparty_store text;

alter table public.sheet_hk_movements
  drop constraint if exists sheet_hk_movements_counterparty_store_check;
alter table public.sheet_hk_movements
  add constraint sheet_hk_movements_counterparty_store_check
  check (
    counterparty_store is null
    or counterparty_store in (
      'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
      'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
    )
  );

alter table public.sheet_hk_movements
  add column if not exists vhp_doc_no text;

alter table public.sheet_hk_movements
  add column if not exists vhp_delivery_note text;

alter table public.sheet_hk_movements
  add column if not exists vhp_supplier text;

alter table public.sheet_hk_movements
  add column if not exists vhp_source_hash text;

alter table public.sheet_hk_movements
  add column if not exists reconciled_by_movement_id uuid references public.sheet_hk_movements(id) on delete set null;

create unique index if not exists idx_sheet_hk_movements_vhp_hash
  on public.sheet_hk_movements (property_id, store, vhp_source_hash)
  where vhp_source_hash is not null;

create index if not exists idx_sheet_hk_movements_transfer_id
  on public.sheet_hk_movements (property_id, transfer_id)
  where transfer_id is not null;

create index if not exists idx_sheet_hk_movements_kind_month
  on public.sheet_hk_movements (property_id, store, period_month, movement_kind);

-- =====================================================================
-- 4. Perluasan CHECK constraint pada sheet_audit_logs
-- =====================================================================
alter table public.sheet_audit_logs drop constraint if exists sheet_audit_logs_action_check;
alter table public.sheet_audit_logs add constraint sheet_audit_logs_action_check check (action in (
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
  'in_reconcile'
));

alter table public.sheet_audit_logs drop constraint if exists sheet_audit_logs_entity_type_check;
alter table public.sheet_audit_logs add constraint sheet_audit_logs_entity_type_check check (entity_type in (
  'month',
  'item',
  'movement',
  'dml_sheet',
  'dml_line',
  'transfer'
));

-- =====================================================================
-- 5. Hitung ulang stok bulan & rollover (memisahkan IN/OUT vs Ingoing/Outgoing + anti-dobel + guard negatif 0097)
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
          where movement_kind in ('legacy', 'out_sales', 'out_usage')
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

    -- Propagasi rollover antarbulan mode web (pertahankan perilaku 0097)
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
-- 6. Helper internal pembukaan bulan mode web (untuk transfer lintas divisi & sinkron VHP)
-- =====================================================================
create or replace function public._ensure_web_stock_month_internal(
  p_property_id uuid,
  p_store text,
  p_target_month date,
  p_change_note text default null,
  p_system_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
$$;

revoke all on function public._ensure_web_stock_month_internal(uuid, text, date, text, text) from public, anon, authenticated;
grant execute on function public._ensure_web_stock_month_internal(uuid, text, date, text, text) to service_role;

-- Perbarui open_web_stock_month agar menyetel total_transfer_in = 0, total_transfer_out = 0 & memblokir akun baca-saja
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
$$;

revoke all on function public.open_web_stock_month(text, date, text) from public, anon;
grant execute on function public.open_web_stock_month(text, date, text) to authenticated;

-- =====================================================================
-- 7. RPC baru: Transfer Antar-Divisi (Opsi A - Langsung Masuk) + Koreksi/Batal + Rekonsiliasi Anti-Dobel
-- =====================================================================
create or replace function public.create_web_stock_transfer(
  p_from_store text,
  p_to_store text,
  p_transfer_date date,
  p_item_code text,
  p_qty numeric,
  p_doc_no text default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  if p_transfer_date < (v_today_wib - 3) then
    raise exception 'BACKDATE_GRACE_EXPIRED:%', (v_today_wib - 3);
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
$$;

revoke all on function public.create_web_stock_transfer(text, text, date, text, numeric, text, text) from public, anon;
grant execute on function public.create_web_stock_transfer(text, text, date, text, numeric, text, text) to authenticated;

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

  -- Action = 'update'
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

create or replace function public.reconcile_manual_in_with_vhp(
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
  if v_manual.movement_kind not in ('in_manual', 'legacy') or coalesce(v_manual.qty_in, 0) <= 0 or coalesce(v_manual.qty_out, 0) > 0 then
    raise exception 'RECONCILE_INVALID_MANUAL';
  end if;
  if v_manual.reconciled_by_movement_id is not null then
    raise exception 'ALREADY_RECONCILED';
  end if;
  if v_vhp.movement_kind <> 'in_vhp' then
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
      else 'Cocokkan masuk manual dengan data Receiving VHP' || coalesce(' (' || v_vhp.vhp_doc_no || ')', '')
    end,
    300
  );

  perform public._append_sheet_audit_log(
    v_prop, 'stock', p_store, v_manual.period_month::text, 'in_reconcile', 'movement', v_manual.id::text,
    v_manual.item_code, coalesce(v_item_name, v_manual.item_code),
    'Cocokkan masuk manual tgl ' || v_manual.movement_date::text || ' (+' || coalesce(v_manual.qty_in, 0)::text || ') dengan Receiving VHP tgl '
      || v_vhp.movement_date::text || ' (+' || coalesce(v_vhp.qty_in, 0)::text || '); pakai data VHP agar tidak dobel',
    v_effective_reason,
    jsonb_build_object('reconciled_by_movement_id', null, 'qty_in', v_manual.qty_in, 'movement_date', v_manual.movement_date),
    jsonb_build_object('reconciled_by_movement_id', v_vhp.id, 'vhp_qty_in', v_vhp.qty_in, 'vhp_doc_no', v_vhp.vhp_doc_no)
  );

  return jsonb_build_object(
    'manual_movement_id', v_manual.id,
    'vhp_movement_id', v_vhp.id,
    'period_month', v_manual.period_month,
    'reconciled', true
  );
end;
$$;

revoke all on function public.reconcile_manual_in_with_vhp(text, uuid, uuid, text) from public, anon;
grant execute on function public.reconcile_manual_in_with_vhp(text, uuid, uuid, text) to authenticated;

-- =====================================================================
-- 8. Perbarui & lindungi RPC eksisting (kompatibel 100% dengan Engineering WO 0102)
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
  if v_row.movement_kind = 'in_vhp' then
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
  if v_row.movement_kind = 'in_vhp' then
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
    count(*) filter (where movement_kind in ('transfer_in', 'transfer_out', 'in_vhp'))::int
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
