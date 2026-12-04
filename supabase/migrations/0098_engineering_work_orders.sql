-- Engineering: WO (work order dari departemen), RAB (anggaran pekerjaan besar), MR, SPK, dan BAPP.
-- Rancangan: docs/plans/specs/2026-12-05-engineering-wo-rab.md (keputusan pemilik 5 Des 2026).
--
-- Semua perubahan lewat fungsi SECURITY DEFINER di bawah supaya penomoran, tahap progres, riwayat, dan pemakaian stok
-- tersimpan dalam satu transaksi. Tabel hanya bisa dibaca langsung oleh akun yang berhak melihat Engineering.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Hak akses per pengguna (diatur admin di Pengaturan)
-- ---------------------------------------------------------------------------

create table if not exists public.eng_user_access (
  property_id uuid not null references public.properties(id) on delete cascade,
  username text not null check (length(trim(username)) > 0),
  can_create_wo boolean not null default false,
  can_engineer boolean not null default false,
  can_view boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (property_id, username)
);

-- Keputusan pemilik 5 Des 2026: input WO memakai akun demon, Engineering memakai devita.
insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_by)
select p.id, v.username, v.can_create_wo, v.can_engineer, true, 'migrasi 0098'
from public.properties p
cross join (values ('demon', true, false), ('devita', false, true), ('farras', true, true)) as v(username, can_create_wo, can_engineer)
on conflict (property_id, username) do nothing;

create or replace function public._eng_access(p_flag text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_role text;
  v_row public.eng_user_access%rowtype;
begin
  if v_prop is null then
    return false;
  end if;
  select role into v_role from public.profiles where id = auth.uid();
  if v_role = 'admin' then
    return true;
  end if;
  select * into v_row
  from public.eng_user_access
  where property_id = v_prop and username = public._current_app_username();
  if not found then
    return false;
  end if;
  return case p_flag
    when 'create_wo' then v_row.can_create_wo
    when 'engineer' then v_row.can_engineer
    when 'view' then v_row.can_view or v_row.can_create_wo or v_row.can_engineer
    else false
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Penomoran: PREFIX/YYYY/MM/NNNN per properti, mulai 0001 tiap bulan (WIB)
-- ---------------------------------------------------------------------------

create table if not exists public.eng_counters (
  property_id uuid not null references public.properties(id) on delete cascade,
  prefix text not null check (prefix in ('WO', 'RAB', 'MR', 'SPK', 'BAPP')),
  period text not null check (period ~ '^\d{4}/\d{2}$'),
  last_seq int not null default 0 check (last_seq >= 0),
  primary key (property_id, prefix, period)
);

create or replace function public._eng_today()
returns date
language sql
stable
as $$
  select (now() at time zone 'Asia/Jakarta')::date;
$$;

create or replace function public._eng_next_number(p_prop uuid, p_prefix text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_period text := to_char(public._eng_today(), 'YYYY/MM');
  v_seq int;
begin
  insert into public.eng_counters (property_id, prefix, period, last_seq)
  values (p_prop, p_prefix, v_period, 1)
  on conflict (property_id, prefix, period) do update set last_seq = public.eng_counters.last_seq + 1
  returning last_seq into v_seq;
  return p_prefix || '/' || v_period || '/' || lpad(v_seq::text, 4, '0');
end;
$$;

-- ---------------------------------------------------------------------------
-- Pekerjaan (WO dan RAB) beserta riwayat
-- ---------------------------------------------------------------------------

create table if not exists public.eng_jobs (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  kind text not null check (kind in ('wo', 'rab')),
  number text not null,
  job_date date not null,
  department text check (department in ('SPA', 'BISTRO', 'ROOM', 'SG', 'DBC', 'DBAR', 'HK', 'OTHER')),
  location text not null check (length(trim(location)) between 1 and 200),
  title text not null check (length(trim(title)) between 1 and 200),
  details text check (details is null or length(details) <= 4000),
  classification text check (classification in ('urgent', 'normal')),
  requested_by text check (requested_by is null or length(requested_by) <= 120),
  drawing_code text check (drawing_code is null or length(drawing_code) <= 60),
  dimension text check (dimension is null or length(dimension) <= 120),
  status text not null default 'masuk'
    check (status in ('masuk', 'diterima', 'menunggu_acc_mr', 'menunggu_barang', 'dikerjakan', 'selesai')),
  executor text check (executor in ('sendiri', 'vendor')),
  due_date date,
  completed_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (property_id, number),
  constraint eng_jobs_wo_fields check (kind <> 'wo' or (department is not null and classification is not null))
);

create index if not exists idx_eng_jobs_property_status on public.eng_jobs (property_id, status, due_date);
create index if not exists idx_eng_jobs_property_created on public.eng_jobs (property_id, created_at desc);

create table if not exists public.eng_job_events (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  job_id uuid not null references public.eng_jobs(id) on delete cascade,
  from_status text,
  to_status text,
  message text not null check (length(message) <= 500),
  username text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_eng_job_events_job on public.eng_job_events (job_id, created_at);

create table if not exists public.eng_rab_lines (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.eng_jobs(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  line_no int not null check (line_no > 0),
  section text not null check (length(trim(section)) between 1 and 120),
  description text not null check (length(trim(description)) between 1 and 200),
  specification text check (specification is null or length(specification) <= 200),
  volume numeric not null check (volume >= 0),
  unit text not null check (length(trim(unit)) between 1 and 30),
  unit_price numeric not null check (unit_price >= 0),
  unique (job_id, line_no)
);

-- ---------------------------------------------------------------------------
-- MR, SPK, BAPP, pemakaian stok
-- ---------------------------------------------------------------------------

create table if not exists public.eng_material_requests (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  job_id uuid not null references public.eng_jobs(id) on delete cascade,
  number text not null,
  mr_date date not null,
  requested_by text not null check (length(trim(requested_by)) between 1 and 120),
  checked_by text check (checked_by is null or length(checked_by) <= 120),
  status text not null default 'menunggu_acc' check (status in ('menunggu_acc', 'acc', 'barang_datang')),
  approval_photo_path text,
  approved_at timestamptz,
  arrived_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (property_id, number)
);

create index if not exists idx_eng_mr_job on public.eng_material_requests (job_id, created_at);

create table if not exists public.eng_mr_lines (
  id uuid primary key default gen_random_uuid(),
  mr_id uuid not null references public.eng_material_requests(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  line_no int not null check (line_no > 0),
  description text not null check (length(trim(description)) between 1 and 300),
  art_no text check (art_no is null or length(art_no) <= 40),
  quantity numeric not null check (quantity > 0),
  unit text not null check (length(trim(unit)) between 1 and 30),
  unique (mr_id, line_no)
);

create table if not exists public.eng_spk (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  job_id uuid not null unique references public.eng_jobs(id) on delete cascade,
  number text not null,
  spk_date date not null,
  vendor_name text not null check (length(trim(vendor_name)) between 1 and 120),
  vendor_phone text check (vendor_phone is null or length(vendor_phone) <= 40),
  vendor_address text check (vendor_address is null or length(vendor_address) <= 300),
  work_title text not null check (length(trim(work_title)) between 1 and 200),
  work_days int not null check (work_days between 1 and 365),
  payment_days int not null check (payment_days between 0 and 365),
  bank_name text check (bank_name is null or length(bank_name) <= 60),
  bank_account text check (bank_account is null or length(bank_account) <= 40),
  bank_holder text check (bank_holder is null or length(bank_holder) <= 120),
  contact_person text check (contact_person is null or length(contact_person) <= 120),
  giver_name text check (giver_name is null or length(giver_name) <= 120),
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (property_id, number)
);

create table if not exists public.eng_spk_lines (
  id uuid primary key default gen_random_uuid(),
  spk_id uuid not null references public.eng_spk(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  line_no int not null check (line_no > 0),
  scope text not null check (length(trim(scope)) between 1 and 200),
  quantity numeric not null check (quantity > 0),
  unit text not null check (length(trim(unit)) between 1 and 30),
  unit_price numeric not null check (unit_price >= 0),
  unique (spk_id, line_no)
);

create table if not exists public.eng_bapp (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  job_id uuid not null unique references public.eng_jobs(id) on delete cascade,
  number text not null,
  completed_date date not null,
  work_done text not null check (length(trim(work_done)) between 3 and 2000),
  executor text not null check (executor in ('sendiri', 'vendor')),
  spk_id uuid references public.eng_spk(id),
  worker_name text not null check (length(trim(worker_name)) between 1 and 120),
  requester_signer text check (requester_signer is null or length(requester_signer) <= 120),
  engineering_signer text check (engineering_signer is null or length(engineering_signer) <= 120),
  photo_before_path text,
  photo_after_path text,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (property_id, number)
);

create table if not exists public.eng_stock_usage (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  job_id uuid not null references public.eng_jobs(id) on delete cascade,
  item_code text not null,
  item_name text not null,
  unit text,
  quantity numeric not null check (quantity > 0),
  movement_date date not null,
  created_by text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_eng_stock_usage_job on public.eng_stock_usage (job_id);

-- ---------------------------------------------------------------------------
-- RLS: baca langsung hanya bila berhak melihat; tulis hanya lewat fungsi di bawah
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'eng_user_access', 'eng_counters', 'eng_jobs', 'eng_job_events', 'eng_rab_lines', 'eng_material_requests',
    'eng_mr_lines', 'eng_spk', 'eng_spk_lines', 'eng_bapp', 'eng_stock_usage'
  ]
  loop
    -- Sama dengan tabel lain proyek ini: tanpa FORCE, supaya fungsi SECURITY DEFINER (pemilik tabel) tetap bisa menulis.
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    if t = 'eng_counters' then
      continue;
    end if;
    execute format(
      'create policy %I on public.%I for select to authenticated using (property_id = (select public.auth_property_id()) and (select public._eng_access(''view'')))',
      t || '_read', t
    );
  end loop;
end;
$$;

-- Setiap pengguna boleh membaca hak aksesnya sendiri (untuk menu kiri), admin membaca semuanya.
drop policy if exists eng_user_access_read on public.eng_user_access;
create policy eng_user_access_read on public.eng_user_access for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and (username = (select public._current_app_username()) or (select role from public.profiles where id = auth.uid()) = 'admin')
  );

-- ---------------------------------------------------------------------------
-- Fungsi pembantu
-- ---------------------------------------------------------------------------

create or replace function public._eng_lock_job(p_job uuid, p_version int)
returns public.eng_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
begin
  select * into v_job from public.eng_jobs
  where id = p_job and property_id = public.auth_property_id()
  for update;
  if not found then
    raise exception 'JOB_NOT_FOUND';
  end if;
  if p_version is not null and v_job.version <> p_version then
    raise exception 'JOB_CONFLICT';
  end if;
  return v_job;
end;
$$;

create or replace function public._eng_set_status(p_job public.eng_jobs, p_to text, p_message text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.eng_jobs
  set status = p_to,
      updated_at = now(),
      version = version + 1,
      completed_at = case when p_to = 'selesai' then now() else completed_at end
  where id = p_job.id;
  insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
  values (p_job.property_id, p_job.id, p_job.status, p_to, left(p_message, 500), coalesce(public._current_app_username(), 'sistem'));
end;
$$;

create or replace function public._eng_text(p jsonb, k text, max_len int)
returns text
language plpgsql
immutable
as $$
declare
  v text := nullif(trim(coalesce(p ->> k, '')), '');
begin
  if v is not null and length(v) > max_len then
    raise exception 'TEXT_TOO_LONG:%', k;
  end if;
  return v;
end;
$$;

create or replace function public._eng_num(p jsonb, k text)
returns numeric
language plpgsql
immutable
as $$
declare
  v numeric;
begin
  begin
    v := (p ->> k)::numeric;
  exception when others then
    raise exception 'INVALID_NUMBER:%', k;
  end;
  if v is null or v = 'NaN'::numeric or v = 'Infinity'::numeric or v = '-Infinity'::numeric then
    raise exception 'INVALID_NUMBER:%', k;
  end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Membuat WO atau RAB
-- ---------------------------------------------------------------------------

create or replace function public.eng_create_job(p_kind text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_user text := public._current_app_username();
  v_today date := public._eng_today();
  v_date date;
  v_class text;
  v_dept text;
  v_number text;
  v_id uuid;
  v_line jsonb;
  v_no int := 0;
  v_due date;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_kind = 'wo' then
    if not public._eng_access('create_wo') then
      raise exception 'FORBIDDEN_ENG';
    end if;
  elsif p_kind = 'rab' then
    if not public._eng_access('engineer') then
      raise exception 'FORBIDDEN_ENG';
    end if;
  else
    raise exception 'INVALID_KIND';
  end if;

  begin
    v_date := coalesce((p_payload ->> 'jobDate')::date, v_today);
  exception when others then
    raise exception 'INVALID_DATE';
  end;
  if v_date > v_today then
    raise exception 'FUTURE_DATE_NOT_ALLOWED';
  end if;

  if public._eng_text(p_payload, 'location', 200) is null then
    raise exception 'LOCATION_REQUIRED';
  end if;
  if public._eng_text(p_payload, 'title', 200) is null then
    raise exception 'TITLE_REQUIRED';
  end if;

  if p_kind = 'wo' then
    v_dept := upper(coalesce(p_payload ->> 'department', ''));
    if v_dept not in ('SPA', 'BISTRO', 'ROOM', 'SG', 'DBC', 'DBAR', 'HK', 'OTHER') then
      raise exception 'DEPARTMENT_REQUIRED';
    end if;
    v_class := lower(coalesce(p_payload ->> 'classification', ''));
    if v_class not in ('urgent', 'normal') then
      raise exception 'CLASSIFICATION_REQUIRED';
    end if;
    -- Keputusan pemilik 5 Des 2026: URGENT selesai di hari WO masuk, NORMAL paling lambat 3 hari.
    v_due := case when v_class = 'urgent' then v_date else v_date + 3 end;
  else
    begin
      v_due := nullif(p_payload ->> 'dueDate', '')::date;
    exception when others then
      raise exception 'INVALID_DATE';
    end;
    if v_due is not null and v_due < v_date then
      raise exception 'DUE_BEFORE_START';
    end if;
    if p_payload -> 'lines' is null or jsonb_typeof(p_payload -> 'lines') <> 'array' or jsonb_array_length(p_payload -> 'lines') = 0 then
      raise exception 'LINES_REQUIRED';
    end if;
    if jsonb_array_length(p_payload -> 'lines') > 200 then
      raise exception 'TOO_MANY_LINES';
    end if;
  end if;

  v_number := public._eng_next_number(v_prop, upper(p_kind));

  insert into public.eng_jobs (
    property_id, kind, number, job_date, department, location, title, details, classification, requested_by,
    drawing_code, dimension, status, due_date, created_by
  ) values (
    v_prop, p_kind, v_number, v_date, nullif(v_dept, ''),
    public._eng_text(p_payload, 'location', 200),
    public._eng_text(p_payload, 'title', 200),
    public._eng_text(p_payload, 'details', 4000),
    nullif(v_class, ''),
    public._eng_text(p_payload, 'requestedBy', 120),
    public._eng_text(p_payload, 'drawingCode', 60),
    public._eng_text(p_payload, 'dimension', 120),
    'masuk', v_due, coalesce(v_user, 'sistem')
  )
  returning id into v_id;

  if p_kind = 'rab' then
    for v_line in select value from jsonb_array_elements(p_payload -> 'lines')
    loop
      v_no := v_no + 1;
      if public._eng_text(v_line, 'section', 120) is null or public._eng_text(v_line, 'description', 200) is null
        or public._eng_text(v_line, 'unit', 30) is null then
        raise exception 'LINE_INCOMPLETE:%', v_no;
      end if;
      if public._eng_num(v_line, 'volume') < 0 or public._eng_num(v_line, 'unitPrice') < 0 then
        raise exception 'LINE_NEGATIVE:%', v_no;
      end if;
      insert into public.eng_rab_lines (job_id, property_id, line_no, section, description, specification, volume, unit, unit_price)
      values (
        v_id, v_prop, v_no,
        public._eng_text(v_line, 'section', 120),
        public._eng_text(v_line, 'description', 200),
        public._eng_text(v_line, 'specification', 200),
        public._eng_num(v_line, 'volume'),
        public._eng_text(v_line, 'unit', 30),
        public._eng_num(v_line, 'unitPrice')
      );
    end loop;
  end if;

  insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
  values (v_prop, v_id, null, 'masuk', case when p_kind = 'wo' then 'WO dibuat' else 'RAB dibuat' end, coalesce(v_user, 'sistem'));

  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

-- WO diterima Engineering (lanjut cek stok).
create or replace function public.eng_receive_job(p_job uuid, p_version int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if v_job.kind <> 'wo' or v_job.status <> 'masuk' then
    raise exception 'INVALID_STEP';
  end if;
  perform public._eng_set_status(v_job, 'diterima', 'Diterima Engineering, cek stok');
end;
$$;

-- Mulai dikerjakan tanpa MR (barang tidak diperlukan atau stok sudah dipakai lewat eng_use_stock).
create or replace function public.eng_start_work(p_job uuid, p_version int, p_executor text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if p_executor not in ('sendiri', 'vendor') then
    raise exception 'INVALID_EXECUTOR';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if v_job.kind <> 'wo' or v_job.status <> 'diterima' then
    raise exception 'INVALID_STEP';
  end if;
  update public.eng_jobs set executor = p_executor where id = v_job.id;
  perform public._eng_set_status(
    v_job, 'dikerjakan',
    case when p_executor = 'vendor' then 'Mulai dikerjakan oleh vendor' else 'Mulai dikerjakan sendiri' end
  );
end;
$$;

-- Memakai barang dari gudang Engineering untuk WO: stok Daily Inventory Engineering berkurang di transaksi yang sama.
create or replace function public.eng_use_stock(p_job uuid, p_version int, p_entries jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
  v_today date := public._eng_today();
  v_month date := date_trunc('month', public._eng_today())::date;
  v_entry jsonb;
  v_code text;
  v_qty numeric;
  v_item record;
  v_movements jsonb := '[]'::jsonb;
  v_names text[] := array[]::text[];
  v_count int := 0;
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if v_job.kind <> 'wo' then
    raise exception 'RAB_STOCK_NOT_ALLOWED';
  end if;
  if v_job.status not in ('diterima', 'dikerjakan') then
    raise exception 'INVALID_STEP';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'EMPTY_ENTRIES';
  end if;
  if jsonb_array_length(p_entries) > 50 then
    raise exception 'TOO_MANY_ENTRIES';
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries)
  loop
    v_code := trim(coalesce(v_entry ->> 'itemCode', ''));
    v_qty := public._eng_num(v_entry, 'qty');
    if v_code = '' or v_qty <= 0 then
      raise exception 'INVALID_QTY';
    end if;
    select item_name, unit into v_item
    from public.sheet_hk_items
    where property_id = v_job.property_id and store = 'eng' and period_month = v_month and item_code = v_code;
    if not found then
      raise exception 'ITEM_NOT_FOUND:%', v_code;
    end if;
    v_movements := v_movements || jsonb_build_array(jsonb_build_object(
      'itemCode', v_code, 'qtyIn', 0, 'qtyOut', v_qty,
      'location', coalesce(v_job.department, 'OTHER'),
      'note', v_job.number
    ));
    insert into public.eng_stock_usage (property_id, job_id, item_code, item_name, unit, quantity, movement_date, created_by)
    values (v_job.property_id, v_job.id, v_code, v_item.item_name, v_item.unit, v_qty, v_today, v_user);
    v_names := array_append(v_names, v_item.item_name || ' ' || v_qty::text || coalesce(' ' || v_item.unit, ''));
    v_count := v_count + 1;
  end loop;

  -- Jalur yang sama dengan Input Harian Daily Inventory: hak gudang, kunci periode, audit log, dan hitung ulang stok.
  perform public.record_web_stock_movements('eng', v_today, v_movements);

  if v_job.status = 'diterima' then
    update public.eng_jobs set executor = coalesce(executor, 'sendiri') where id = v_job.id;
    perform public._eng_set_status(v_job, 'dikerjakan', 'Pakai stok gudang: ' || array_to_string(v_names, ', '));
  else
    update public.eng_jobs set updated_at = now(), version = version + 1 where id = v_job.id;
    insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
    values (v_job.property_id, v_job.id, v_job.status, v_job.status, left('Tambah stok gudang: ' || array_to_string(v_names, ', '), 500), v_user);
  end if;

  return jsonb_build_object('used', v_count);
end;
$$;

-- Membuat MR (barang tidak ada di gudang, atau RAB). Tahap menjadi Menunggu ACC MR.
create or replace function public.eng_create_mr(p_job uuid, p_version int, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
  v_number text;
  v_id uuid;
  v_line jsonb;
  v_no int := 0;
  v_date date;
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if not (
    (v_job.kind = 'wo' and v_job.status in ('diterima', 'dikerjakan'))
    or (v_job.kind = 'rab' and v_job.status in ('masuk', 'dikerjakan'))
  ) then
    raise exception 'INVALID_STEP';
  end if;
  if exists (select 1 from public.eng_material_requests where job_id = v_job.id and status <> 'barang_datang') then
    raise exception 'MR_STILL_OPEN';
  end if;
  if public._eng_text(p_payload, 'requestedBy', 120) is null then
    raise exception 'REQUESTED_BY_REQUIRED';
  end if;
  if p_payload -> 'lines' is null or jsonb_typeof(p_payload -> 'lines') <> 'array' or jsonb_array_length(p_payload -> 'lines') = 0 then
    raise exception 'LINES_REQUIRED';
  end if;
  if jsonb_array_length(p_payload -> 'lines') > 50 then
    raise exception 'TOO_MANY_LINES';
  end if;
  begin
    v_date := coalesce((p_payload ->> 'mrDate')::date, public._eng_today());
  exception when others then
    raise exception 'INVALID_DATE';
  end;

  v_number := public._eng_next_number(v_job.property_id, 'MR');
  insert into public.eng_material_requests (property_id, job_id, number, mr_date, requested_by, checked_by, created_by)
  values (
    v_job.property_id, v_job.id, v_number, v_date,
    public._eng_text(p_payload, 'requestedBy', 120),
    public._eng_text(p_payload, 'checkedBy', 120),
    v_user
  )
  returning id into v_id;

  for v_line in select value from jsonb_array_elements(p_payload -> 'lines')
  loop
    v_no := v_no + 1;
    if public._eng_text(v_line, 'description', 300) is null or public._eng_text(v_line, 'unit', 30) is null then
      raise exception 'LINE_INCOMPLETE:%', v_no;
    end if;
    if public._eng_num(v_line, 'quantity') <= 0 then
      raise exception 'LINE_NEGATIVE:%', v_no;
    end if;
    insert into public.eng_mr_lines (mr_id, property_id, line_no, description, art_no, quantity, unit)
    values (
      v_id, v_job.property_id, v_no,
      public._eng_text(v_line, 'description', 300),
      public._eng_text(v_line, 'artNo', 40),
      public._eng_num(v_line, 'quantity'),
      public._eng_text(v_line, 'unit', 30)
    );
  end loop;

  perform public._eng_set_status(v_job, 'menunggu_acc_mr', 'MR ' || v_number || ' dibuat, dicetak untuk tanda tangan GM dan direksi');
  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

-- MR sudah ditandatangani GM dan direksi di kertas; foto lembarnya wajib disimpan.
create or replace function public.eng_mr_approved(p_mr uuid, p_photo_path text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mr public.eng_material_requests%rowtype;
  v_job public.eng_jobs%rowtype;
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if nullif(trim(coalesce(p_photo_path, '')), '') is null then
    raise exception 'PHOTO_REQUIRED';
  end if;
  select * into v_mr from public.eng_material_requests
  where id = p_mr and property_id = public.auth_property_id() for update;
  if not found then
    raise exception 'MR_NOT_FOUND';
  end if;
  if v_mr.status <> 'menunggu_acc' then
    raise exception 'INVALID_STEP';
  end if;
  v_job := public._eng_lock_job(v_mr.job_id, null);
  update public.eng_material_requests
  set status = 'acc', approval_photo_path = p_photo_path, approved_at = now()
  where id = v_mr.id;
  perform public._eng_set_status(v_job, 'menunggu_barang', 'MR ' || v_mr.number || ' sudah di-ACC GM dan direksi, barang dibelikan');
end;
$$;

-- Barang MR sudah datang: pekerjaan dilanjutkan. Batas waktu WO digeser sebanyak hari menunggu MR.
create or replace function public.eng_mr_arrived(p_mr uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mr public.eng_material_requests%rowtype;
  v_job public.eng_jobs%rowtype;
  v_wait int;
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  select * into v_mr from public.eng_material_requests
  where id = p_mr and property_id = public.auth_property_id() for update;
  if not found then
    raise exception 'MR_NOT_FOUND';
  end if;
  if v_mr.status <> 'acc' then
    raise exception 'INVALID_STEP';
  end if;
  v_job := public._eng_lock_job(v_mr.job_id, null);
  v_wait := greatest(public._eng_today() - v_mr.mr_date, 0);
  update public.eng_material_requests set status = 'barang_datang', arrived_at = now() where id = v_mr.id;
  update public.eng_jobs
  set due_date = case when due_date is null then null else due_date + v_wait end,
      executor = coalesce(executor, 'sendiri')
  where id = v_job.id;
  perform public._eng_set_status(
    v_job, 'dikerjakan',
    'Barang MR ' || v_mr.number || ' datang, pekerjaan dilanjutkan'
      || case when v_job.due_date is not null and v_wait > 0 then ' (batas waktu mundur ' || v_wait || ' hari)' else '' end
  );
end;
$$;

-- SPK untuk pekerjaan oleh vendor; wajib ada sebelum BAPP bila pelaksananya vendor.
create or replace function public.eng_create_spk(p_job uuid, p_version int, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
  v_number text;
  v_id uuid;
  v_line jsonb;
  v_no int := 0;
  v_date date;
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if v_job.status = 'selesai' then
    raise exception 'INVALID_STEP';
  end if;
  if exists (select 1 from public.eng_spk where job_id = v_job.id) then
    raise exception 'SPK_EXISTS';
  end if;
  if public._eng_text(p_payload, 'vendorName', 120) is null then
    raise exception 'VENDOR_REQUIRED';
  end if;
  if public._eng_text(p_payload, 'workTitle', 200) is null then
    raise exception 'TITLE_REQUIRED';
  end if;
  if p_payload -> 'lines' is null or jsonb_typeof(p_payload -> 'lines') <> 'array' or jsonb_array_length(p_payload -> 'lines') = 0 then
    raise exception 'LINES_REQUIRED';
  end if;
  if jsonb_array_length(p_payload -> 'lines') > 100 then
    raise exception 'TOO_MANY_LINES';
  end if;
  begin
    v_date := coalesce((p_payload ->> 'spkDate')::date, public._eng_today());
  exception when others then
    raise exception 'INVALID_DATE';
  end;

  v_number := public._eng_next_number(v_job.property_id, 'SPK');
  insert into public.eng_spk (
    property_id, job_id, number, spk_date, vendor_name, vendor_phone, vendor_address, work_title, work_days, payment_days,
    bank_name, bank_account, bank_holder, contact_person, giver_name, created_by
  ) values (
    v_job.property_id, v_job.id, v_number, v_date,
    public._eng_text(p_payload, 'vendorName', 120),
    public._eng_text(p_payload, 'vendorPhone', 40),
    public._eng_text(p_payload, 'vendorAddress', 300),
    public._eng_text(p_payload, 'workTitle', 200),
    public._eng_num(p_payload, 'workDays')::int,
    public._eng_num(p_payload, 'paymentDays')::int,
    public._eng_text(p_payload, 'bankName', 60),
    public._eng_text(p_payload, 'bankAccount', 40),
    public._eng_text(p_payload, 'bankHolder', 120),
    public._eng_text(p_payload, 'contactPerson', 120),
    public._eng_text(p_payload, 'giverName', 120),
    v_user
  )
  returning id into v_id;

  for v_line in select value from jsonb_array_elements(p_payload -> 'lines')
  loop
    v_no := v_no + 1;
    if public._eng_text(v_line, 'scope', 200) is null or public._eng_text(v_line, 'unit', 30) is null then
      raise exception 'LINE_INCOMPLETE:%', v_no;
    end if;
    if public._eng_num(v_line, 'quantity') <= 0 or public._eng_num(v_line, 'unitPrice') < 0 then
      raise exception 'LINE_NEGATIVE:%', v_no;
    end if;
    insert into public.eng_spk_lines (spk_id, property_id, line_no, scope, quantity, unit, unit_price)
    values (
      v_id, v_job.property_id, v_no,
      public._eng_text(v_line, 'scope', 200),
      public._eng_num(v_line, 'quantity'),
      public._eng_text(v_line, 'unit', 30),
      public._eng_num(v_line, 'unitPrice')
    );
  end loop;

  update public.eng_jobs set executor = 'vendor', updated_at = now(), version = version + 1 where id = v_job.id;
  insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
  values (v_job.property_id, v_job.id, v_job.status, v_job.status, left('SPK ' || v_number || ' terbit untuk vendor ' || public._eng_text(p_payload, 'vendorName', 120), 500), v_user);
  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

-- BAPP: penanda pekerjaan selesai. Vendor wajib punya SPK lebih dulu.
create or replace function public.eng_create_bapp(p_job uuid, p_version int, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
  v_number text;
  v_id uuid;
  v_spk uuid;
  v_date date;
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if v_job.status <> 'dikerjakan' then
    raise exception 'INVALID_STEP';
  end if;
  select id into v_spk from public.eng_spk where job_id = v_job.id;
  if coalesce(v_job.executor, 'sendiri') = 'vendor' and v_spk is null then
    raise exception 'SPK_REQUIRED';
  end if;
  if public._eng_text(p_payload, 'workDone', 2000) is null or length(public._eng_text(p_payload, 'workDone', 2000)) < 3 then
    raise exception 'WORK_DONE_REQUIRED';
  end if;
  if public._eng_text(p_payload, 'workerName', 120) is null then
    raise exception 'WORKER_REQUIRED';
  end if;
  begin
    v_date := coalesce((p_payload ->> 'completedDate')::date, public._eng_today());
  exception when others then
    raise exception 'INVALID_DATE';
  end;
  if v_date > public._eng_today() then
    raise exception 'FUTURE_DATE_NOT_ALLOWED';
  end if;

  v_number := public._eng_next_number(v_job.property_id, 'BAPP');
  insert into public.eng_bapp (
    property_id, job_id, number, completed_date, work_done, executor, spk_id, worker_name, requester_signer,
    engineering_signer, photo_before_path, photo_after_path, created_by
  ) values (
    v_job.property_id, v_job.id, v_number, v_date,
    public._eng_text(p_payload, 'workDone', 2000),
    coalesce(v_job.executor, 'sendiri'),
    v_spk,
    public._eng_text(p_payload, 'workerName', 120),
    public._eng_text(p_payload, 'requesterSigner', 120),
    public._eng_text(p_payload, 'engineeringSigner', 120),
    public._eng_text(p_payload, 'photoBeforePath', 300),
    public._eng_text(p_payload, 'photoAfterPath', 300),
    v_user
  )
  returning id into v_id;

  perform public._eng_set_status(v_job, 'selesai', 'BAPP ' || v_number || ' dibuat, pekerjaan selesai');
  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

-- Admin mengatur hak Engineering per pengguna (halaman Pengaturan).
create or replace function public.eng_set_user_access(
  p_username text,
  p_can_create_wo boolean,
  p_can_engineer boolean,
  p_can_view boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
begin
  if v_prop is null or coalesce((select role from public.profiles where id = auth.uid()), '') <> 'admin' then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if nullif(trim(coalesce(p_username, '')), '') is null or length(p_username) > 120 then
    raise exception 'INVALID_USERNAME';
  end if;
  insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
  values (v_prop, lower(trim(p_username)), p_can_create_wo, p_can_engineer, p_can_view, now(), public._current_app_username())
  on conflict (property_id, username) do update
  set can_create_wo = excluded.can_create_wo,
      can_engineer = excluded.can_engineer,
      can_view = excluded.can_view,
      updated_at = now(),
      updated_by = excluded.updated_by;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public._eng_access(text)',
    'public._eng_next_number(uuid, text)',
    'public._eng_lock_job(uuid, int)',
    'public._eng_set_status(public.eng_jobs, text, text)',
    'public.eng_create_job(text, jsonb)',
    'public.eng_receive_job(uuid, int)',
    'public.eng_start_work(uuid, int, text)',
    'public.eng_use_stock(uuid, int, jsonb)',
    'public.eng_create_mr(uuid, int, jsonb)',
    'public.eng_mr_approved(uuid, text)',
    'public.eng_mr_arrived(uuid)',
    'public.eng_create_spk(uuid, int, jsonb)',
    'public.eng_create_bapp(uuid, int, jsonb)',
    'public.eng_set_user_access(text, boolean, boolean, boolean)'
  ]
  loop
    execute format('revoke all on function %s from public, anon', f);
  end loop;
end;
$$;

grant execute on function public._eng_access(text) to authenticated;
grant execute on function public.eng_create_job(text, jsonb) to authenticated;
grant execute on function public.eng_receive_job(uuid, int) to authenticated;
grant execute on function public.eng_start_work(uuid, int, text) to authenticated;
grant execute on function public.eng_use_stock(uuid, int, jsonb) to authenticated;
grant execute on function public.eng_create_mr(uuid, int, jsonb) to authenticated;
grant execute on function public.eng_mr_approved(uuid, text) to authenticated;
grant execute on function public.eng_mr_arrived(uuid) to authenticated;
grant execute on function public.eng_create_spk(uuid, int, jsonb) to authenticated;
grant execute on function public.eng_create_bapp(uuid, int, jsonb) to authenticated;
grant execute on function public.eng_set_user_access(text, boolean, boolean, boolean) to authenticated;

-- Foto lembar MR bertanda tangan dan foto BAPP (privat; dibaca lewat tautan bertanda tangan dari server).
insert into storage.buckets (id, name, public)
values ('engineering-files', 'engineering-files', false)
on conflict (id) do update set public = excluded.public;
