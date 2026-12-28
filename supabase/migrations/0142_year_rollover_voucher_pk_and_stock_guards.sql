-- 0142_year_rollover_voucher_pk_and_stock_guards.sql
-- Pengamanan perpindahan tahun (2026 -> 2027 dan seterusnya) pada arsip voucher GL VHP dan Daily Inventory:
-- 1. `public.vhp_report_gl_vouchers`: ubah primary key secara idempoten dari `(property_id, jnr)` menjadi
--    `(property_id, entry_date, jnr)` agar reset nomor `jnr` saat Close Year VHP tidak menimpa voucher tahun lalu.
-- 2. `public.recalc_web_stock_month`: hapus batas kaku `v_guard > 24` yang keluar diam-diam (silent exit);
--    naikkan batas aman menjadi 600 bulan (50 tahun) dan lempar exception eksplisit `'ROLLOVER_GUARD_EXCEEDED'`
--    bila terlampaui (Zero Fallback), sambil mempertahankan seluruh fitur migrasi `0126`.
-- 3. `public.upsert_web_stock_item`: pertahankan seluruh fitur migrasi `0114` (termasuk `p_content` & `p_last_price`),
--    kunci `set search_path = ''`, dan izinkan sunting item eksisting dengan `stock_awal` negatif warisan carry-over
--    bulan sebelumnya bila `p_stock_awal = v_existing.stock_awal` (tetap tolak input negatif baru yang berbeda).
-- 4. Tambah RPC `public.open_web_stock_months_batch(p_stores text[], p_target_month date) returns text[]`
--    untuk membuka bulan baru lintas gudang secara atomik, urut alfabetis (anti-deadlock advisory lock),
--    tervalidasi RBAC & batas bulan berjalan WIB, serta idempoten.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. public.vhp_report_gl_vouchers: PK idempoten (property_id, entry_date, jnr)
-- ---------------------------------------------------------------------------

do $$
declare
  v_pk_name text;
  v_pk_cols text[];
begin
  if to_regclass('public.vhp_report_gl_vouchers') is null then
    return;
  end if;

  select
    c.conname,
    array_agg(a.attname order by k.ord)
  into v_pk_name, v_pk_cols
  from pg_constraint c
  join unnest(c.conkey) with ordinality as k(attnum, ord) on true
  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
  where c.conrelid = 'public.vhp_report_gl_vouchers'::regclass
    and c.contype = 'p'
  group by c.conname;

  if v_pk_cols is distinct from array['property_id', 'entry_date', 'jnr']::text[] then
    if v_pk_name is not null then
      execute format('alter table public.vhp_report_gl_vouchers drop constraint %I', v_pk_name);
    end if;
    -- PostgreSQL tidak mendukung klausa NOT VALID pada PRIMARY KEY; operasi ini
    -- dilindungi `set local lock_timeout = '5s'` di awal migrasi.
    alter table public.vhp_report_gl_vouchers
      add constraint vhp_report_gl_vouchers_pkey primary key (property_id, entry_date, jnr);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1b. public._can_access_data_sheet_store: perkeras fail-closed terhadap email eksternal,
--     UUID fallback, dan username pensiun ('owner') sambil mempertahankan
--     seluruh matriks akun dari 0137 / STAFF_ACCESS
-- ---------------------------------------------------------------------------

create or replace function public._can_access_data_sheet_store(p_username text, p_store text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_u text := lower(trim(coalesce(p_username, '')));
begin
  if v_u = ''
     or p_store is null
     or position('@' in v_u) > 0
     or v_u ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or v_u = 'owner' then
    return false;
  end if;
  if public._is_dashboard_only_user(v_u) then
    return false;
  end if;
  case v_u
    when 'fadil' then return false;
    when 'farhan' then return p_store in ('eng');
    when 'devita' then return p_store in ('hk', 'laundry', 'eng');
    when 'gita' then return p_store in ('kitchen');
    when 'dian' then return p_store in ('kitchen');
    when 'rahadika' then return p_store in ('sg_food', 'sg_bev');
    when 'ajo' then return p_store in ('sg_bev');
    when 'ridwan' then return p_store in ('sg_food');
    when 'supomo' then return p_store in ('bar');
    when 'vino' then return p_store in ('dbc');
    when 'fadli' then return p_store in ('dbc');
    when 'lantita' then return p_store in ('bistro', 'banquet');
    when 'dewa' then return p_store in ('bistro', 'banquet');
    when 'yudi' then return p_store in ('main');
    when 'meli' then return p_store in ('spa');
    when 'romi' then return p_store in ('spa');
    when 'andri' then return p_store in ('security');
    when 'fo' then return p_store in ('front_office');
    when 'liani' then return p_store in ('hrd');
    when 'friska' then return p_store in ('admin');
    when 'fela' then return p_store in ('sales', 'sport', 'souvenir');
    else
      return p_store in ('hk', 'main', 'bev', 'eng', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro', 'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office', 'dml');
  end case;
end;
$$;

revoke all on function public._can_access_data_sheet_store(text, text) from public, anon;
grant execute on function public._can_access_data_sheet_store(text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. public.recalc_web_stock_month: batas aman 600 bulan + exception eksplisit
--    (mempertahankan seluruh logika 0126: wip_in, wip_out, out_manual_menu,
--    reconciled_by_movement_id, item_section, wip_recipe_no, dan lock flags)
-- ---------------------------------------------------------------------------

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
  v_max_months constant int := 600;
  v_guard int := 0;
begin
  loop
    v_guard := v_guard + 1;
    if v_guard > v_max_months then
      raise exception 'ROLLOVER_GUARD_EXCEEDED';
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

revoke all on function public.recalc_web_stock_month(uuid, text, date) from public, anon, authenticated;
grant execute on function public.recalc_web_stock_month(uuid, text, date) to service_role;

-- ---------------------------------------------------------------------------
-- 3. public.upsert_web_stock_item: izinkan sunting item dengan stock_awal negatif
--    warisan carry-over bulan sebelumnya selama p_stock_awal = v_existing.stock_awal
--    (mempertahankan seluruh fitur 0114 + kunci set search_path = '')
-- ---------------------------------------------------------------------------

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
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_actor text := lower(trim(coalesce(v_username, '')));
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
  if auth.uid() is null or v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if v_actor = ''
     or position('@' in v_actor) > 0
     or v_actor ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or v_actor = 'owner' then
    raise exception 'FORBIDDEN_STORE_ACCESS' using errcode = '42501';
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
    raise exception 'FORBIDDEN_STORE_ACCESS' using errcode = '42501';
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
  -- Pastikan p_stock_awal terisi dan berhingga (tolak NULL, NaN, +/-Infinity);
  -- nilai negatif untuk item baru langsung ditolak, sedangkan untuk item eksisting diverifikasi terhadap v_existing.stock_awal di bawah.
  if p_stock_awal is null
     or not (p_stock_awal > '-Infinity'::numeric and p_stock_awal < 'Infinity'::numeric) then
    raise exception 'INVALID_STOCK_AWAL';
  end if;
  if v_req_mode = 'create' and not public._is_finite_non_negative(p_stock_awal) then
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
    -- Izinkan mempertahankan nilai stock_awal negatif warisan carry-over dari bulan lalu;
    -- tolak setiap nilai negatif baru yang tidak persis sama dengan stock_awal lama.
    if not public._is_finite_non_negative(p_stock_awal) then
      if v_existing.stock_awal is null
         or v_existing.stock_awal >= 0
         or p_stock_awal is distinct from v_existing.stock_awal then
        raise exception 'INVALID_STOCK_AWAL';
      end if;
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
    if not public._is_finite_non_negative(p_stock_awal) then
      raise exception 'INVALID_STOCK_AWAL';
    end if;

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

-- ---------------------------------------------------------------------------
-- 4. public.open_web_stock_months_batch(p_stores text[], p_target_month date)
--    Buka bulan stok web secara batch dengan urutan lock alfabetis (anti-deadlock)
-- ---------------------------------------------------------------------------

create or replace function public.open_web_stock_months_batch(
  p_stores text[],
  p_target_month date
)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_actor text := lower(trim(coalesce(v_username, '')));
  v_month date;
  v_current_month date := date_trunc('month', (now() at time zone 'Asia/Jakarta')::date)::date;
  v_store text;
  v_res jsonb;
  v_opened text[] := '{}'::text[];
  v_valid_stores constant text[] := array[
    'hk', 'main', 'eng', 'bev', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro',
    'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office'
  ];
begin
  if auth.uid() is null or v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if v_actor = ''
     or position('@' in v_actor) > 0
     or v_actor ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or v_actor = 'owner' then
    raise exception 'FORBIDDEN_STORE_ACCESS' using errcode = '42501';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if p_target_month is null then
    raise exception 'INVALID_DATE';
  end if;

  v_month := date_trunc('month', p_target_month)::date;
  if v_month > v_current_month then
    raise exception 'FUTURE_MONTH_NOT_ALLOWED:%', v_current_month;
  end if;

  if p_stores is null or cardinality(p_stores) = 0 then
    return v_opened;
  end if;
  if array_ndims(p_stores) <> 1 or array_length(p_stores, 1) > 40 then
    raise exception 'INVALID_STORES_BATCH';
  end if;

  for v_store in
    select distinct lower(trim(s)) as st
    from unnest(p_stores) as s
    where s is not null and trim(s) <> ''
    order by 1 asc
  loop
    if not (v_store = any(v_valid_stores)) then
      continue;
    end if;
    if not public._can_access_data_sheet_store(v_username, v_store) then
      continue;
    end if;

    -- Kunci advisory dalam urutan alfabetis ketat untuk mencegah deadlock antar transaksi paralel.
    perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_store || ':' || v_prop::text));

    -- Lewati bila bulan target sudah terbuka (web maupun arsip sheet).
    if exists (
      select 1
      from public.sheet_hk_months
      where property_id = v_prop
        and store = v_store
        and period_month = v_month
    ) then
      continue;
    end if;

    -- Hanya buka otomatis store yang sudah memiliki minimal satu bulan sebelumnya.
    if not exists (
      select 1
      from public.sheet_hk_months
      where property_id = v_prop
        and store = v_store
        and period_month < v_month
    ) then
      continue;
    end if;

    v_res := public._ensure_web_stock_month_internal(
      v_prop,
      v_store,
      v_month,
      'Pembukaan otomatis bulan stok batch (' || to_char(v_month, 'YYYY-MM') || ')',
      null
    );

    if coalesce((v_res ->> 'created')::boolean, false) then
      v_opened := array_append(v_opened, v_store);
    end if;
  end loop;

  return v_opened;
end;
$$;

revoke all on function public.open_web_stock_months_batch(text[], date) from public, anon, service_role;
grant execute on function public.open_web_stock_months_batch(text[], date) to authenticated;

notify pgrst, 'reload schema';
