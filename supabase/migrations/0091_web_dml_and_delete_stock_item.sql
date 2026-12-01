-- Input web untuk DML (Daily Market List) serta fitur hapus barang aman pada 4 divisi stok mode web.
-- Lembar DML arsip Google Sheet (input_mode = 'sheet') tetap utuh dan tidak pernah tertimpa;
-- lembar DML buatan web (input_mode = 'web') dilindungi agar tarikan Google Sheet tidak pernah menghapus atau menimpanya.

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Hapus barang aman pada bulan mode web (HK, Main Store, Minuman, Engineering)
-- =====================================================================
create or replace function public.delete_web_stock_item(
  p_store text,
  p_period_month date,
  p_item_code text,
  p_force_with_movements boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_month date := date_trunc('month', p_period_month)::date;
  v_code text := trim(coalesce(p_item_code, ''));
  v_mode text;
  v_item_name text;
  v_move_count int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if v_code = '' then
    raise exception 'INVALID_ITEM_CODE';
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

  select item_name into v_item_name
  from public.sheet_hk_items
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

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

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  return jsonb_build_object(
    'deleted', true,
    'item_code', v_code,
    'item_name', v_item_name,
    'deleted_movements', v_move_count
  );
end;
$$;

revoke execute on function public.delete_web_stock_item(text, date, text, boolean) from public, anon;
grant execute on function public.delete_web_stock_item(text, date, text, boolean) to authenticated;

-- =====================================================================
-- 2. Kolom mode web, OCC version, dan kebijakan tulis RLS untuk DML
-- =====================================================================
alter table public.sheet_dml_sheets
  add column if not exists input_mode text not null default 'sheet';
alter table public.sheet_dml_sheets
  drop constraint if exists sheet_dml_sheets_input_mode_check;
alter table public.sheet_dml_sheets
  add constraint sheet_dml_sheets_input_mode_check check (input_mode in ('sheet', 'web'));
alter table public.sheet_dml_sheets
  add column if not exists version int not null default 1;
alter table public.sheet_dml_sheets
  add column if not exists updated_at timestamptz not null default now();

alter table public.sheet_dml_lines
  add column if not exists version int not null default 1;
alter table public.sheet_dml_lines
  add column if not exists created_at timestamptz not null default now();
alter table public.sheet_dml_lines
  add column if not exists updated_at timestamptz not null default now();
alter table public.sheet_dml_lines
  add column if not exists created_by uuid references auth.users(id) on delete set null;

create index if not exists idx_sheet_dml_lines_sheet_outlet
  on public.sheet_dml_lines (property_id, sheet_name, outlet, row_no);

drop policy if exists sheet_dml_sheets_write on public.sheet_dml_sheets;
create policy sheet_dml_sheets_write on public.sheet_dml_sheets
  for all to authenticated
  using (property_id = (select public.auth_property_id()))
  with check (property_id = (select public.auth_property_id()));

drop policy if exists sheet_dml_lines_write on public.sheet_dml_lines;
create policy sheet_dml_lines_write on public.sheet_dml_lines
  for all to authenticated
  using (property_id = (select public.auth_property_id()))
  with check (property_id = (select public.auth_property_id()));

grant select, insert, update, delete on public.sheet_dml_sheets, public.sheet_dml_lines
  to authenticated, service_role;

-- Lindungi lembar DML mode 'web' pada fungsi sinkronisasi Google Sheet.
create or replace function public.apply_dml_sheets(
  p_property_id uuid,
  p_present text[],
  p_sheets jsonb,
  p_lines jsonb
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_web_sheets text[];
begin
  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || p_property_id::text));

  select coalesce(array_agg(sheet_name), '{}'::text[])
  into v_web_sheets
  from public.sheet_dml_sheets
  where property_id = p_property_id
    and input_mode = 'web';

  delete from public.sheet_dml_sheets
  where property_id = p_property_id
    and input_mode <> 'web'
    and not (sheet_name = any (p_present));

  delete from public.sheet_dml_sheets
  where property_id = p_property_id
    and input_mode <> 'web'
    and sheet_name in (select s ->> 'sheet_name' from jsonb_array_elements(p_sheets) as s);

  insert into public.sheet_dml_sheets (
    property_id, sheet_name, list_date, content_hash, total_request, sheet_grand_total, line_count, outlets, warnings, input_mode
  )
  select p_property_id, r.sheet_name, r.list_date, r.content_hash, r.total_request, r.sheet_grand_total,
    r.line_count, r.outlets, r.warnings, 'sheet'
  from jsonb_to_recordset(p_sheets) as r(
    sheet_name text, list_date date, content_hash text, total_request numeric, sheet_grand_total numeric,
    line_count integer, outlets jsonb, warnings jsonb
  )
  where not (r.sheet_name = any (v_web_sheets));

  insert into public.sheet_dml_lines (
    property_id, sheet_name, list_date, row_no, outlet, item_code, item_name, unit, price, soh, qty_req,
    total, purchase_channel, note
  )
  select p_property_id, r.sheet_name, r.list_date, r.row_no, r.outlet, r.item_code, r.item_name, r.unit,
    r.price, r.soh, r.qty_req, r.total, r.purchase_channel, r.note
  from jsonb_to_recordset(p_lines) as r(
    sheet_name text, list_date date, row_no integer, outlet text, item_code text, item_name text, unit text,
    price numeric, soh numeric, qty_req numeric, total numeric, purchase_channel text, note text
  )
  where not (r.sheet_name = any (v_web_sheets));
end;
$$;

revoke execute on function public.apply_dml_sheets(uuid, text[], jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.apply_dml_sheets(uuid, text[], jsonb, jsonb) to service_role;

-- =====================================================================
-- 3. Fungsi atomik hitung ulang, buat lembar, tambah/ubah/hapus baris DML
-- =====================================================================
create or replace function public.recalc_web_dml_sheet(
  p_property_id uuid,
  p_sheet_name text
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_outlets jsonb;
  v_total numeric := 0;
  v_count int := 0;
begin
  with by_outlet as (
    select
      outlet,
      coalesce(sum(coalesce(total, 0)), 0) as outlet_total,
      count(*)::int as line_count,
      min(row_no) as first_row
    from public.sheet_dml_lines
    where property_id = p_property_id
      and sheet_name = p_sheet_name
    group by outlet
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'outlet', outlet,
          'total', outlet_total,
          'lineCount', line_count,
          'sheetSubtotal', outlet_total
        )
        order by first_row asc, outlet asc
      ),
      '[]'::jsonb
    ),
    coalesce(sum(outlet_total), 0),
    coalesce(sum(line_count), 0)::int
  into v_outlets, v_total, v_count
  from by_outlet;

  update public.sheet_dml_sheets
  set
    outlets = v_outlets,
    total_request = v_total,
    sheet_grand_total = v_total,
    line_count = v_count,
    content_hash = 'web:' || p_sheet_name || ':' || (version + 1)::text,
    version = version + 1,
    updated_at = now(),
    synced_at = now()
  where property_id = p_property_id
    and sheet_name = p_sheet_name;
end;
$$;

revoke execute on function public.recalc_web_dml_sheet(uuid, text) from public, anon;
grant execute on function public.recalc_web_dml_sheet(uuid, text) to authenticated, service_role;

create or replace function public.create_web_dml_sheet(
  p_list_date date,
  p_copy_from_sheet text default null,
  p_copy_qty boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_name text := to_char(p_list_date, 'DD-MM-YY');
  v_existing_mode text;
  v_source text := nullif(trim(coalesce(p_copy_from_sheet, '')), '');
  v_copied int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_list_date is null then
    raise exception 'INVALID_DATE';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select input_mode into v_existing_mode
  from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = v_name;

  if v_existing_mode is not null then
    return jsonb_build_object(
      'sheet_name', v_name,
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

  return jsonb_build_object(
    'sheet_name', v_name,
    'list_date', p_list_date,
    'input_mode', 'web',
    'created', true,
    'copied_lines', v_copied
  );
end;
$$;

revoke execute on function public.create_web_dml_sheet(date, text, boolean) from public, anon;
grant execute on function public.create_web_dml_sheet(date, text, boolean) to authenticated;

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
  p_expected_version int default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_sheet public.sheet_dml_sheets%rowtype;
  v_outlet text := upper(trim(coalesce(p_outlet, '')));
  v_name text := trim(coalesce(p_item_name, ''));
  v_code text := nullif(trim(coalesce(p_item_code, '')), '');
  v_unit text := nullif(trim(coalesce(p_unit, '')), '');
  v_channel text := nullif(trim(coalesce(p_purchase_channel, '')), '');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_total numeric;
  v_existing public.sheet_dml_lines%rowtype;
  v_next_row int;
  v_id uuid;
  v_created boolean := false;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if v_outlet = '' or v_name = '' then
    raise exception 'INVALID_DML_FIELDS';
  end if;
  if p_price is not null and p_price < 0 then
    raise exception 'INVALID_PRICE';
  end if;
  if p_qty_req is not null and p_qty_req < 0 then
    raise exception 'INVALID_QTY';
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
    where id = p_line_id and property_id = v_prop and sheet_name = p_sheet_name;

    if not found then
      raise exception 'DML_LINE_NOT_FOUND';
    end if;
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      raise exception 'DML_LINE_CONFLICT';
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
  end if;

  perform public.recalc_web_dml_sheet(v_prop, p_sheet_name);

  return jsonb_build_object(
    'id', v_id,
    'sheet_name', p_sheet_name,
    'created', v_created
  );
end;
$$;

revoke execute on function public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, int) from public, anon;
grant execute on function public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, int) to authenticated;

create or replace function public.delete_web_dml_line(
  p_line_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_row public.sheet_dml_lines%rowtype;
  v_mode text;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;

  select * into v_row
  from public.sheet_dml_lines
  where id = p_line_id and property_id = v_prop;

  if not found then
    raise exception 'DML_LINE_NOT_FOUND';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select input_mode into v_mode
  from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = v_row.sheet_name;

  if v_mode <> 'web' then
    raise exception 'DML_READONLY_SHEET';
  end if;

  delete from public.sheet_dml_lines
  where id = p_line_id and property_id = v_prop;

  perform public.recalc_web_dml_sheet(v_prop, v_row.sheet_name);

  return jsonb_build_object('id', p_line_id, 'sheet_name', v_row.sheet_name, 'deleted', true);
end;
$$;

revoke execute on function public.delete_web_dml_line(uuid) from public, anon;
grant execute on function public.delete_web_dml_line(uuid) to authenticated;

create or replace function public.delete_web_dml_sheet(
  p_sheet_name text
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_mode text;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select input_mode into v_mode
  from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = p_sheet_name;

  if not found then
    raise exception 'DML_SHEET_NOT_FOUND';
  end if;
  if v_mode <> 'web' then
    raise exception 'DML_READONLY_SHEET';
  end if;

  delete from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = p_sheet_name;

  return jsonb_build_object('sheet_name', p_sheet_name, 'deleted', true);
end;
$$;

revoke execute on function public.delete_web_dml_sheet(text) from public, anon;
grant execute on function public.delete_web_dml_sheet(text) to authenticated;
