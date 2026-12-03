-- Audit log permanen (append-only / immutable) untuk seluruh mutasi /data-sheets (4 gudang stok + DML),
-- perbaikan validasi & integritas data (mode create vs update tanpa timpa diam-diam, kunci opname manual,
-- tombstone barang terhapus agar tidak bangkit saat sinkron Google Sheet, rollover stok web antarbulan,
-- batch harian atomik hingga 300 baris, dan pencabutan tulis tabel langsung bagi role authenticated).

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Kunci opname manual (terpisah untuk stok awal & harga) serta tombstone barang terhapus
-- =====================================================================
alter table public.sheet_hk_items
  add column if not exists opening_locked boolean not null default false;
alter table public.sheet_hk_items
  add column if not exists price_locked boolean not null default false;

create table if not exists public.sheet_hk_deleted_items (
  property_id uuid not null references public.properties(id) on delete cascade,
  store text not null check (store in ('hk', 'main', 'eng', 'bev')),
  period_month date not null check (extract(day from period_month) = 1),
  item_code text not null,
  deleted_by uuid references auth.users(id) on delete set null,
  deleted_at timestamptz not null default now(),
  reason text,
  primary key (property_id, store, period_month, item_code)
);

alter table public.sheet_hk_deleted_items enable row level security;

drop policy if exists sheet_hk_deleted_items_read on public.sheet_hk_deleted_items;
create policy sheet_hk_deleted_items_read on public.sheet_hk_deleted_items
  for select to authenticated
  using (property_id = (select public.auth_property_id()));

revoke all on table public.sheet_hk_deleted_items from public, anon, authenticated;
grant select on table public.sheet_hk_deleted_items to authenticated;
grant select, insert, update, delete on table public.sheet_hk_deleted_items to service_role;

-- =====================================================================
-- 2. Tabel log audit permanen (append-only, dikunci oleh trigger DB)
-- =====================================================================
create table if not exists public.sheet_audit_logs (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  module text not null check (module in ('stock', 'dml')),
  store text not null check (store in ('hk', 'main', 'bev', 'eng', 'dml')),
  period_key text not null,
  action text not null check (action in (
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
    'dml_line_delete'
  )),
  entity_type text not null check (entity_type in ('month', 'item', 'movement', 'dml_sheet', 'dml_line')),
  entity_id text,
  item_code text,
  item_name text,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_username text not null,
  actor_role text not null default 'staff',
  summary text not null,
  change_note text,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);

-- Pastikan constraint action tetap mutakhir saat migrasi dijalankan ulang secara idempoten.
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
  'dml_line_delete'
));

-- Pastikan setiap entri log permanen selalu menyimpan catatan non-kosong (3-300 karakter) di tingkat skema.
alter table public.sheet_audit_logs drop constraint if exists sheet_audit_logs_change_note_check;
alter table public.sheet_audit_logs add constraint sheet_audit_logs_change_note_check
  check (length(trim(coalesce(change_note, ''))) between 3 and 300);

create index if not exists idx_sheet_audit_logs_prop_store_created
  on public.sheet_audit_logs (property_id, store, created_at desc);
create index if not exists idx_sheet_audit_logs_prop_period_created
  on public.sheet_audit_logs (property_id, store, period_key, created_at desc);
create index if not exists idx_sheet_audit_logs_prop_item
  on public.sheet_audit_logs (property_id, store, item_code, created_at desc);

alter table public.sheet_audit_logs enable row level security;

drop policy if exists sheet_audit_logs_read on public.sheet_audit_logs;
create policy sheet_audit_logs_read on public.sheet_audit_logs
  for select to authenticated
  using (property_id = (select public.auth_property_id()));

-- Authenticated hanya boleh membaca; service_role hanya boleh membaca dan menambah (tanpa update/delete).
revoke all on table public.sheet_audit_logs from public, anon, authenticated, service_role;
grant select on table public.sheet_audit_logs to authenticated;
grant select, insert on table public.sheet_audit_logs to service_role;

-- Trigger pengunci permanen: menolak UPDATE, DELETE, dan TRUNCATE kecuali DBA mengatur sesi SQL langsung.
create or replace function public.prevent_sheet_audit_log_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_setting('app.allow_sheet_audit_log_admin_delete', true) = 'I_UNDERSTAND_DIRECT_SQL_ONLY' then
    if tg_op = 'TRUNCATE' then
      return null;
    end if;
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  raise exception 'AUDIT_LOG_IMMUTABLE: Log perubahan stok dan DML bersifat permanen dan tidak dapat diubah atau dihapus lewat aplikasi.';
end;
$$;

revoke all on function public.prevent_sheet_audit_log_mutation() from public, anon, authenticated;

drop trigger if exists trg_sheet_audit_logs_immutable on public.sheet_audit_logs;
create trigger trg_sheet_audit_logs_immutable
  before update or delete on public.sheet_audit_logs
  for each row
  execute function public.prevent_sheet_audit_log_mutation();

drop trigger if exists trg_sheet_audit_logs_no_truncate on public.sheet_audit_logs;
create trigger trg_sheet_audit_logs_no_truncate
  before truncate on public.sheet_audit_logs
  for each statement
  execute function public.prevent_sheet_audit_log_mutation();

-- =====================================================================
-- 3. Pencabutan izin tulis tabel langsung bagi authenticated
--    Seluruh mutasi aplikasi wajib lewat RPC teraudit di bawah ini.
-- =====================================================================
drop policy if exists sheet_hk_months_write on public.sheet_hk_months;
drop policy if exists sheet_hk_items_write on public.sheet_hk_items;
drop policy if exists sheet_hk_movements_write on public.sheet_hk_movements;
drop policy if exists sheet_dml_sheets_write on public.sheet_dml_sheets;
drop policy if exists sheet_dml_lines_write on public.sheet_dml_lines;

revoke all on table public.sheet_hk_months, public.sheet_hk_items, public.sheet_hk_movements,
  public.sheet_dml_sheets, public.sheet_dml_lines from public, anon, authenticated;

grant select on public.sheet_hk_months, public.sheet_hk_items, public.sheet_hk_movements,
  public.sheet_dml_sheets, public.sheet_dml_lines to authenticated;

-- =====================================================================
-- 4. Helper internal audit log & generator kode unik (private)
-- =====================================================================
create or replace function public._append_sheet_audit_log(
  p_property_id uuid,
  p_module text,
  p_store text,
  p_period_key text,
  p_action text,
  p_entity_type text,
  p_entity_id text,
  p_item_code text,
  p_item_name text,
  p_summary text,
  p_change_note text,
  p_before_data jsonb,
  p_after_data jsonb,
  p_system_actor text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_role text;
  v_username text;
  v_log_id uuid;
begin
  if v_uid is not null then
    select lower(email) into v_email from auth.users where id = v_uid;
    select role into v_role from public.profiles where id = v_uid;

    if v_email = 'demon@gmail.com' then
      v_username := 'demon';
    elsif v_email like '%@sanghyang-analytics.local' then
      v_username := split_part(v_email, '@', 1);
    elsif v_email is not null and v_email <> '' then
      v_username := v_email;
    else
      v_username := v_uid::text;
    end if;
    v_role := coalesce(v_role, 'staff');
  else
    v_username := coalesce(nullif(trim(coalesce(p_system_actor, '')), ''), 'system');
    v_role := 'system';
  end if;

  insert into public.sheet_audit_logs (
    property_id, module, store, period_key, action, entity_type, entity_id,
    item_code, item_name, actor_user_id, actor_username, actor_role,
    summary, change_note, before_data, after_data
  )
  values (
    p_property_id, p_module, p_store, p_period_key, p_action, p_entity_type, p_entity_id,
    p_item_code, p_item_name, v_uid, v_username, v_role,
    p_summary, nullif(trim(coalesce(p_change_note, '')), ''), p_before_data, p_after_data
  )
  returning id into v_log_id;

  return v_log_id;
end;
$$;

revoke all on function public._append_sheet_audit_log(
  uuid, text, text, text, text, text, text, text, text, text, text, jsonb, jsonb, text
) from public, anon, authenticated;
grant execute on function public._append_sheet_audit_log(
  uuid, text, text, text, text, text, text, text, text, text, text, jsonb, jsonb, text
) to service_role;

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
      and period_month = p_period_month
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
-- 5. Hitung ulang stok bulan & propagasi rollover antarbulan mode web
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
  v_propagated int;
  v_propagated_codes text[];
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
        coalesce(sum(coalesce(qty_in, 0)), 0) as sum_in,
        coalesce(sum(coalesce(qty_out, 0)), 0) as sum_out
      from public.sheet_hk_movements
      where property_id = p_property_id
        and store = p_store
        and period_month = v_cur_month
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
        and i2.period_month = v_cur_month
    ) a
    where i.id = a.id;

    select
      count(*)::int,
      coalesce(sum(stock_value) filter (where stock_value is not null), 0)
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

    -- Periksa apakah ada bulan web berikutnya secara langsung agar Stok Awal(M+1) = Stok Akhir(M)
    -- bagi barang yang stok awalnya belum dikunci opname manual (opening_locked = false).
    select period_month, input_mode
    into v_next_month, v_next_mode
    from public.sheet_hk_months
    where property_id = p_property_id
      and store = p_store
      and period_month > v_cur_month
    order by period_month asc
    limit 1;

    exit when v_next_month is null or v_next_mode <> 'web';

    with updated as (
      update public.sheet_hk_items nxt
      set
        stock_awal = coalesce(prev.stock_akhir, 0),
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
        and nxt.opening_locked = false
        and coalesce(nxt.stock_awal, 0) is distinct from coalesce(prev.stock_akhir, 0)
      returning nxt.item_code
    )
    select count(*)::int, coalesce(array_agg(item_code), '{}'::text[])
    into v_propagated, v_propagated_codes
    from updated;

    exit when v_propagated = 0;

    perform public._append_sheet_audit_log(
      p_property_id,
      'stock',
      p_store,
      v_next_month::text,
      'web_rollover',
      'month',
      v_next_month::text,
      case when v_propagated = 1 then v_propagated_codes[1] else null end,
      'Rollover ' || v_cur_month::text || ' -> ' || v_next_month::text,
      'Sinkron otomatis stok awal ' || v_next_month::text || ' dari stok akhir ' || v_cur_month::text
        || ' (' || v_propagated::text || ' barang diperbarui; barang terkunci opname tetap aman)',
      'Rollover otomatis karena perubahan pada bulan ' || v_cur_month::text,
      null,
      jsonb_build_object(
        'source_month', v_cur_month,
        'target_month', v_next_month,
        'updated_count', v_propagated,
        'item_codes', to_jsonb(v_propagated_codes[1:50])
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
-- 6. RPC stok web (SECURITY DEFINER + audit permanen + wajib catatan)
-- =====================================================================
drop function if exists public.open_web_stock_month(text, date);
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
  v_month date := date_trunc('month', p_target_month)::date;
  v_existing_mode text;
  v_prev_month date;
  v_sheet_label text;
  v_copied int := 0;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_months text[] := array['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if p_target_month is null then
    raise exception 'INVALID_DATE';
  end if;
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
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
      stock_awal, total_in, total_out, stock_akhir, average_price, last_price, stock_value, version,
      opening_locked, price_locked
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
      1,
      false,
      false
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_prev_month
    order by row_no asc, item_code asc;

    get diagnostics v_copied = row_count;
  end if;

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  perform public._append_sheet_audit_log(
    v_prop,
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
    )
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

revoke all on function public.open_web_stock_month(text, date, text) from public, anon;
grant execute on function public.open_web_stock_month(text, date, text) to authenticated;

-- Batch input harian atomik (hingga 300 baris dalam 1 transaksi; setiap baris tercatat di log audit permanen)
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
  v_month date := date_trunc('month', p_movement_date)::date;
  v_day smallint := extract(day from p_movement_date)::smallint;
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
  if p_movement_date is null then
    raise exception 'INVALID_DATE';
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
    if v_in < 0 or v_out < 0 or (v_in = 0 and v_out = 0) then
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

-- Ganti tanda tangan lama agar tidak ambigu di PostgREST
drop function if exists public.update_web_stock_movement(uuid, date, numeric, numeric, text, text);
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

drop function if exists public.delete_web_stock_movement(uuid);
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
  v_store text;
  v_row public.sheet_hk_movements%rowtype;
  v_item_name text;
  v_mode text;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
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

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_store || ':' || v_prop::text));

  select * into v_row
  from public.sheet_hk_movements
  where id = p_movement_id and property_id = v_prop
  for update;

  if not found then
    raise exception 'MOVEMENT_NOT_FOUND';
  end if;

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = v_row.store and period_month = v_row.period_month;

  if v_mode <> 'web' then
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

drop function if exists public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, int);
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
  if p_period_month is null then
    raise exception 'INVALID_DATE';
  end if;
  if v_req_mode not in ('create', 'update', 'upsert') then
    raise exception 'INVALID_MODE';
  end if;
  if v_name = '' or length(v_name) < 2 then
    raise exception 'INVALID_ITEM_FIELDS';
  end if;
  if p_stock_awal is null or p_stock_awal < 0 then
    raise exception 'INVALID_STOCK_AWAL';
  end if;
  if p_average_price is not null and p_average_price < 0 then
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
      opening_locked, price_locked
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

drop function if exists public.delete_web_stock_item(text, date, text, boolean);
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
  v_month date := date_trunc('month', p_period_month)::date;
  v_code text := trim(coalesce(p_item_code, ''));
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_mode text;
  v_item public.sheet_hk_items%rowtype;
  v_move_count int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if p_period_month is null then
    raise exception 'INVALID_DATE';
  end if;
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
      'total_out', v_item.total_out,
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
-- 7. RPC DML web (SECURITY DEFINER + audit permanen + wajib catatan + proteksi list_date)
-- =====================================================================
-- Lindungi lembar DML mode 'web' berdasarkan sheet_name MAUPUN list_date agar sinkron Google Sheet
-- dengan format nama tab berbeda (misal "DML 02-12-26" vs "02-12-26") tidak menciptakan tanggal ganda.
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
  v_web_dates date[];
begin
  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || p_property_id::text));

  select
    coalesce(array_agg(sheet_name), '{}'::text[]),
    coalesce(array_agg(list_date), '{}'::date[])
  into v_web_sheets, v_web_dates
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
  where not (r.sheet_name = any (v_web_sheets))
    and not (r.list_date = any (v_web_dates));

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
  where not (r.sheet_name = any (v_web_sheets))
    and not (r.list_date = any (v_web_dates));
end;
$$;

revoke execute on function public.apply_dml_sheets(uuid, text[], jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.apply_dml_sheets(uuid, text[], jsonb, jsonb) to service_role;

create or replace function public.recalc_web_dml_sheet(
  p_property_id uuid,
  p_sheet_name text
)
returns void
language plpgsql
security definer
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

revoke all on function public.recalc_web_dml_sheet(uuid, text) from public, anon, authenticated;
grant execute on function public.recalc_web_dml_sheet(uuid, text) to service_role;

drop function if exists public.create_web_dml_sheet(date, text, boolean);
create or replace function public.create_web_dml_sheet(
  p_list_date date,
  p_copy_from_sheet text default null,
  p_copy_qty boolean default false,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_name text := to_char(p_list_date, 'DD-MM-YY');
  v_existing_name text;
  v_existing_mode text;
  v_source text := nullif(trim(coalesce(p_copy_from_sheet, '')), '');
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_copied int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_list_date is null then
    raise exception 'INVALID_DATE';
  end if;
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select sheet_name, input_mode into v_existing_name, v_existing_mode
  from public.sheet_dml_sheets
  where property_id = v_prop and (sheet_name = v_name or list_date = p_list_date)
  order by case when input_mode = 'web' then 0 else 1 end
  limit 1;

  if v_existing_mode is not null then
    return jsonb_build_object(
      'sheet_name', v_existing_name,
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

  perform public._append_sheet_audit_log(
    v_prop,
    'dml',
    'dml',
    v_name,
    'dml_sheet_create',
    'dml_sheet',
    v_name,
    null,
    'DML ' || v_name,
    'Membuka lembar DML web ' || v_name || ' (' || p_list_date::text || ')'
      || case when v_copied > 0 then ' dengan ' || v_copied::text || ' baris disalin' else '' end,
    left(
      case
        when v_reason is not null and length(v_reason) >= 3 then v_reason
        when v_reason is not null then 'Buka lembar DML ' || v_name || ': ' || v_reason
        else 'Pembukaan lembar DML web ' || v_name
      end,
      300
    ),
    null,
    jsonb_build_object(
      'sheet_name', v_name,
      'list_date', p_list_date,
      'copied_lines', v_copied
    )
  );

  return jsonb_build_object(
    'sheet_name', v_name,
    'list_date', p_list_date,
    'input_mode', 'web',
    'created', true,
    'copied_lines', v_copied
  );
end;
$$;

revoke all on function public.create_web_dml_sheet(date, text, boolean, text) from public, anon;
grant execute on function public.create_web_dml_sheet(date, text, boolean, text) to authenticated;

drop function if exists public.upsert_web_dml_line(text, uuid, text, text, text, text, numeric, numeric, numeric, text, text, int);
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
  if v_outlet = '' or length(v_outlet) > 48
    or v_name = '' or length(v_name) < 2 or length(v_name) > 160
    or (v_code is not null and length(v_code) > 40)
  then
    raise exception 'INVALID_DML_FIELDS';
  end if;
  if p_price is not null and p_price < 0 then
    raise exception 'INVALID_PRICE';
  end if;
  if p_soh is not null and p_soh < 0 then
    raise exception 'INVALID_SOH';
  end if;
  if p_qty_req is not null and p_qty_req < 0 then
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

drop function if exists public.delete_web_dml_line(uuid);
create or replace function public.delete_web_dml_line(
  p_line_id uuid,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_row public.sheet_dml_lines%rowtype;
  v_mode text;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'CHANGE_NOTE_REQUIRED';
  end if;
  if length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select * into v_row
  from public.sheet_dml_lines
  where id = p_line_id and property_id = v_prop
  for update;

  if not found then
    raise exception 'DML_LINE_NOT_FOUND';
  end if;

  select input_mode into v_mode
  from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = v_row.sheet_name;

  if v_mode <> 'web' then
    raise exception 'DML_READONLY_SHEET';
  end if;

  delete from public.sheet_dml_lines
  where id = p_line_id and property_id = v_prop;

  perform public.recalc_web_dml_sheet(v_prop, v_row.sheet_name);

  perform public._append_sheet_audit_log(
    v_prop,
    'dml',
    'dml',
    v_row.sheet_name,
    'dml_line_delete',
    'dml_line',
    p_line_id::text,
    v_row.item_code,
    v_row.item_name,
    'Hapus baris DML (' || v_row.outlet || '): ' || v_row.item_name
      || coalesce(', Total Rp ' || v_row.total::text, ''),
    v_reason,
    jsonb_build_object(
      'outlet', v_row.outlet,
      'item_code', v_row.item_code,
      'item_name', v_row.item_name,
      'unit', v_row.unit,
      'price', v_row.price,
      'soh', v_row.soh,
      'qty_req', v_row.qty_req,
      'total', v_row.total,
      'purchase_channel', v_row.purchase_channel,
      'note', v_row.note
    ),
    null
  );

  return jsonb_build_object('id', p_line_id, 'sheet_name', v_row.sheet_name, 'deleted', true);
end;
$$;

revoke all on function public.delete_web_dml_line(uuid, text) from public, anon;
grant execute on function public.delete_web_dml_line(uuid, text) to authenticated;

drop function if exists public.delete_web_dml_sheet(text);
create or replace function public.delete_web_dml_sheet(
  p_sheet_name text,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_sheet public.sheet_dml_sheets%rowtype;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'CHANGE_NOTE_REQUIRED';
  end if;
  if length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select * into v_sheet
  from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = p_sheet_name
  for update;

  if not found then
    raise exception 'DML_SHEET_NOT_FOUND';
  end if;
  if v_sheet.input_mode <> 'web' then
    raise exception 'DML_READONLY_SHEET';
  end if;

  delete from public.sheet_dml_sheets
  where property_id = v_prop and sheet_name = p_sheet_name;

  perform public._append_sheet_audit_log(
    v_prop,
    'dml',
    'dml',
    p_sheet_name,
    'dml_sheet_delete',
    'dml_sheet',
    p_sheet_name,
    null,
    'DML ' || p_sheet_name,
    'Hapus lembar DML web ' || p_sheet_name || ' (' || v_sheet.line_count::text || ' baris, total Rp ' || coalesce(v_sheet.total_request, 0)::text || ')',
    v_reason,
    jsonb_build_object(
      'sheet_name', v_sheet.sheet_name,
      'list_date', v_sheet.list_date,
      'line_count', v_sheet.line_count,
      'total_request', v_sheet.total_request,
      'outlets', v_sheet.outlets
    ),
    null
  );

  return jsonb_build_object('sheet_name', p_sheet_name, 'deleted', true);
end;
$$;

revoke all on function public.delete_web_dml_sheet(text, text) from public, anon;
grant execute on function public.delete_web_dml_sheet(text, text) to authenticated;
