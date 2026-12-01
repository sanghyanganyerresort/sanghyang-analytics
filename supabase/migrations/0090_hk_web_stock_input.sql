-- Input stok gudang langsung dari aplikasi web (dimulai dari Housekeeping / HK, siap untuk gudang lain).
-- Bulan November 2026 (input_mode = 'sheet') tetap utuh sebagai arsip Google Sheet;
-- bulan Desember 2026 dst. dibuka dengan input_mode = 'web' membawa stok akhir bulan sebelumnya sebagai stok awal,
-- dan dilindungi agar tarikan Google Sheet tidak pernah menimpa atau menghapus bulan yang dikelola di web.

set local lock_timeout = '5s';

alter table public.sheet_hk_months
  add column if not exists input_mode text not null default 'sheet';
alter table public.sheet_hk_months
  drop constraint if exists sheet_hk_months_input_mode_check;
alter table public.sheet_hk_months
  add constraint sheet_hk_months_input_mode_check check (input_mode in ('sheet', 'web'));
alter table public.sheet_hk_months
  add column if not exists version int not null default 1;
alter table public.sheet_hk_months
  add column if not exists updated_at timestamptz not null default now();

alter table public.sheet_hk_items
  add column if not exists version int not null default 1;
alter table public.sheet_hk_items
  add column if not exists updated_at timestamptz not null default now();

alter table public.sheet_hk_movements
  add column if not exists note text;
alter table public.sheet_hk_movements
  add column if not exists created_at timestamptz not null default now();
alter table public.sheet_hk_movements
  add column if not exists updated_at timestamptz not null default now();
alter table public.sheet_hk_movements
  add column if not exists created_by uuid references auth.users(id) on delete set null;

create unique index if not exists idx_sheet_hk_items_unique_code
  on public.sheet_hk_items (property_id, store, period_month, item_code);
create index if not exists idx_sheet_hk_movements_item_date
  on public.sheet_hk_movements (property_id, store, period_month, item_code, movement_date);

-- Kebijakan tulis RLS per properti agar admin/staf properti hanya bisa mengubah stok propertinya sendiri.
drop policy if exists sheet_hk_months_write on public.sheet_hk_months;
create policy sheet_hk_months_write on public.sheet_hk_months
  for all to authenticated
  using (property_id = (select public.auth_property_id()))
  with check (property_id = (select public.auth_property_id()));

drop policy if exists sheet_hk_items_write on public.sheet_hk_items;
create policy sheet_hk_items_write on public.sheet_hk_items
  for all to authenticated
  using (property_id = (select public.auth_property_id()))
  with check (property_id = (select public.auth_property_id()));

drop policy if exists sheet_hk_movements_write on public.sheet_hk_movements;
create policy sheet_hk_movements_write on public.sheet_hk_movements
  for all to authenticated
  using (property_id = (select public.auth_property_id()))
  with check (property_id = (select public.auth_property_id()));

grant select, insert, update, delete on public.sheet_hk_months, public.sheet_hk_items, public.sheet_hk_movements
  to authenticated, service_role;

-- Lindungi bulan mode 'web' pada fungsi sinkronisasi Google Sheet agar tidak pernah tertimpa atau terhapus.
create or replace function public.apply_store_months(
  p_property_id uuid,
  p_store text,
  p_present date[],
  p_months jsonb,
  p_items jsonb,
  p_movements jsonb
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_web_months date[];
begin
  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || p_property_id::text));

  select coalesce(array_agg(period_month), '{}'::date[])
  into v_web_months
  from public.sheet_hk_months
  where property_id = p_property_id
    and store = p_store
    and input_mode = 'web';

  delete from public.sheet_hk_months
  where property_id = p_property_id
    and store = p_store
    and input_mode <> 'web'
    and not (period_month = any (p_present));

  delete from public.sheet_hk_months
  where property_id = p_property_id
    and store = p_store
    and input_mode <> 'web'
    and period_month in (select (m ->> 'period_month')::date from jsonb_array_elements(p_months) as m);

  insert into public.sheet_hk_months (property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode)
  select p_property_id, p_store, r.period_month, r.sheet_name, r.content_hash, r.item_count, r.total_value, r.warnings, 'sheet'
  from jsonb_to_recordset(p_months) as r(
    period_month date, sheet_name text, content_hash text, item_count integer, total_value numeric, warnings jsonb
  )
  where not (r.period_month = any (v_web_months));

  insert into public.sheet_hk_items (
    property_id, store, period_month, row_no, item_code, item_name, unit, content, stock_awal, total_in, total_out,
    stock_akhir, average_price, last_price, stock_value
  )
  select p_property_id, p_store, r.period_month, r.row_no, r.item_code, r.item_name, r.unit, r.content, r.stock_awal,
    r.total_in, r.total_out, r.stock_akhir, r.average_price, r.last_price, r.stock_value
  from jsonb_to_recordset(p_items) as r(
    period_month date, row_no integer, item_code text, item_name text, unit text, content numeric,
    stock_awal numeric, total_in numeric, total_out numeric, stock_akhir numeric, average_price numeric,
    last_price numeric, stock_value numeric
  )
  where not (r.period_month = any (v_web_months));

  insert into public.sheet_hk_movements (property_id, store, period_month, movement_date, item_code, day, qty_in, qty_out, location)
  select p_property_id, p_store, r.period_month, r.movement_date, r.item_code, r.day, r.qty_in, r.qty_out, r.location
  from jsonb_to_recordset(p_movements) as r(
    period_month date, movement_date date, item_code text, day smallint, qty_in numeric, qty_out numeric, location text
  )
  where not (r.period_month = any (v_web_months));
end;
$$;

revoke execute on function public.apply_store_months(uuid, text, date[], jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.apply_store_months(uuid, text, date[], jsonb, jsonb, jsonb) to service_role;

-- Hitung ulang total_in, total_out, stock_akhir, stock_value, dan ringkasan bulan secara atomik dari sheet_hk_movements.
create or replace function public.recalc_web_stock_month(
  p_property_id uuid,
  p_store text,
  p_period_month date
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count int;
  v_total numeric;
begin
  with agg as (
    select
      item_code,
      coalesce(sum(coalesce(qty_in, 0)), 0) as sum_in,
      coalesce(sum(coalesce(qty_out, 0)), 0) as sum_out
    from public.sheet_hk_movements
    where property_id = p_property_id
      and store = p_store
      and period_month = p_period_month
    group by item_code
  )
  update public.sheet_hk_items i
  set
    total_in = coalesce(a.sum_in, 0),
    total_out = coalesce(a.sum_out, 0),
    stock_akhir = coalesce(i.stock_awal, 0) + coalesce(a.sum_in, 0) - coalesce(a.sum_out, 0),
    stock_value = case
      when i.average_price is not null
        then (coalesce(i.stock_awal, 0) + coalesce(a.sum_in, 0) - coalesce(a.sum_out, 0)) * i.average_price
      else null
    end,
    updated_at = now()
  from (
    select i2.id, ag.sum_in, ag.sum_out
    from public.sheet_hk_items i2
    left join agg ag on ag.item_code = i2.item_code
    where i2.property_id = p_property_id
      and i2.store = p_store
      and i2.period_month = p_period_month
  ) a
  where i.id = a.id;

  select
    count(*)::int,
    coalesce(sum(stock_value) filter (where stock_value is not null), 0)
  into v_count, v_total
  from public.sheet_hk_items
  where property_id = p_property_id
    and store = p_store
    and period_month = p_period_month;

  update public.sheet_hk_months
  set
    item_count = v_count,
    total_value = v_total,
    content_hash = 'web:' || p_period_month::text || ':' || (version + 1)::text,
    version = version + 1,
    updated_at = now()
  where property_id = p_property_id
    and store = p_store
    and period_month = p_period_month;
end;
$$;

revoke execute on function public.recalc_web_stock_month(uuid, text, date) from public, anon;
grant execute on function public.recalc_web_stock_month(uuid, text, date) to authenticated, service_role;

-- Buka bulan baru mode 'web' (idempoten): membawa stok akhir bulan terakhir sebelumnya sebagai stok awal bulan target.
create or replace function public.open_web_stock_month(
  p_store text,
  p_target_month date
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_month date := date_trunc('month', p_target_month)::date;
  v_existing_mode text;
  v_prev_month date;
  v_sheet_label text;
  v_copied int := 0;
  v_months text[] := array['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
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
      stock_awal, total_in, total_out, stock_akhir, average_price, last_price, stock_value, version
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
      1
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_prev_month
    order by row_no asc, item_code asc;

    get diagnostics v_copied = row_count;
  end if;

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  return jsonb_build_object(
    'period_month', v_month,
    'input_mode', 'web',
    'created', true,
    'source_month', v_prev_month,
    'copied_items', v_copied
  );
end;
$$;

revoke execute on function public.open_web_stock_month(text, date) from public, anon;
grant execute on function public.open_web_stock_month(text, date) to authenticated;

-- Simpan 1 atau beberapa catatan masuk/keluar harian sekaligus dalam 1 transaksi atomik.
create or replace function public.record_web_stock_movements(
  p_store text,
  p_movement_date date,
  p_entries jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_month date := date_trunc('month', p_movement_date)::date;
  v_day smallint := extract(day from p_movement_date)::smallint;
  v_mode text;
  v_entry jsonb;
  v_code text;
  v_in numeric;
  v_out numeric;
  v_loc text;
  v_note text;
  v_inserted int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'EMPTY_ENTRIES';
  end if;
  if jsonb_array_length(p_entries) > 100 then
    raise exception 'TOO_MANY_ENTRIES';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode
  into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_mode is null then
    perform public.open_web_stock_month(p_store, v_month);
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
    if not exists (
      select 1 from public.sheet_hk_items
      where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code
    ) then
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

revoke execute on function public.record_web_stock_movements(text, date, jsonb) from public, anon;
grant execute on function public.record_web_stock_movements(text, date, jsonb) to authenticated;

-- Ubah 1 baris catatan harian pada bulan mode 'web'.
create or replace function public.update_web_stock_movement(
  p_movement_id uuid,
  p_movement_date date,
  p_qty_in numeric,
  p_qty_out numeric,
  p_location text,
  p_note text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_row public.sheet_hk_movements%rowtype;
  v_new_month date := date_trunc('month', p_movement_date)::date;
  v_mode text;
  v_in numeric := coalesce(p_qty_in, 0);
  v_out numeric := coalesce(p_qty_out, 0);
  v_loc text := nullif(trim(coalesce(p_location, '')), '');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;

  select * into v_row
  from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_row.store || ':' || v_prop::text));

  if v_new_month <> v_row.period_month then
    raise exception 'CROSS_MONTH_EDIT_NOT_ALLOWED';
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

  return jsonb_build_object('id', p_movement_id, 'period_month', v_row.period_month, 'updated', true);
end;
$$;

revoke execute on function public.update_web_stock_movement(uuid, date, numeric, numeric, text, text) from public, anon;
grant execute on function public.update_web_stock_movement(uuid, date, numeric, numeric, text, text) to authenticated;

-- Hapus 1 baris catatan harian pada bulan mode 'web' lalu hitung ulang stok akhir otomatis.
create or replace function public.delete_web_stock_movement(
  p_movement_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_row public.sheet_hk_movements%rowtype;
  v_mode text;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;

  select * into v_row
  from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_row.store || ':' || v_prop::text));

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_row.store and period_month = v_row.period_month;

  if v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  delete from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop;

  perform public.recalc_web_stock_month(v_prop, v_row.store, v_row.period_month);

  return jsonb_build_object('id', p_movement_id, 'period_month', v_row.period_month, 'deleted', true);
end;
$$;

revoke execute on function public.delete_web_stock_movement(uuid) from public, anon;
grant execute on function public.delete_web_stock_movement(uuid) to authenticated;

-- Tambah barang baru atau koreksi stok awal / satuan / harga rata-rata pada bulan mode 'web' (dengan OCC version).
create or replace function public.upsert_web_stock_item(
  p_store text,
  p_period_month date,
  p_item_code text,
  p_item_name text,
  p_unit text,
  p_stock_awal numeric,
  p_average_price numeric,
  p_expected_version int default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_month date := date_trunc('month', p_period_month)::date;
  v_mode text;
  v_code text := trim(coalesce(p_item_code, ''));
  v_name text := trim(coalesce(p_item_name, ''));
  v_unit text := nullif(trim(coalesce(p_unit, '')), '');
  v_existing public.sheet_hk_items%rowtype;
  v_is_new boolean := false;
  v_next_row int;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if v_code = '' or v_name = '' then
    raise exception 'INVALID_ITEM_FIELDS';
  end if;
  if p_average_price is not null and p_average_price < 0 then
    raise exception 'INVALID_PRICE';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_mode is null then
    perform public.open_web_stock_month(p_store, v_month);
    v_mode := 'web';
  elsif v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  select * into v_existing
  from public.sheet_hk_items
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

  v_is_new := not found;

  if not v_is_new then
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      raise exception 'STOCK_ITEM_CONFLICT';
    end if;
    update public.sheet_hk_items
    set
      item_name = v_name,
      unit = v_unit,
      stock_awal = coalesce(p_stock_awal, 0),
      average_price = p_average_price,
      version = version + 1,
      updated_at = now()
    where id = v_existing.id;
  else
    select coalesce(max(row_no), 0) + 1
    into v_next_row
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month;

    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit,
      stock_awal, total_in, total_out, stock_akhir, average_price, stock_value, version
    )
    values (
      v_prop,
      p_store,
      v_month,
      v_next_row,
      v_code,
      v_name,
      v_unit,
      coalesce(p_stock_awal, 0),
      0,
      0,
      coalesce(p_stock_awal, 0),
      p_average_price,
      case when p_average_price is not null then coalesce(p_stock_awal, 0) * p_average_price else null end,
      1
    );
  end if;

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  return jsonb_build_object(
    'period_month', v_month,
    'item_code', v_code,
    'created', v_is_new
  );
end;
$$;

revoke execute on function public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, int) from public, anon;
grant execute on function public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, int) to authenticated;
