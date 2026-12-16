-- 0132: Material Request (MR) mandiri semua departemen + daftar departemen WO/MR lengkap.
--
-- Keputusan pemilik 16 Des 2026:
-- 1. Semua departemen (selain akun baca-saja dan Marketing tanpa gudang) bisa membuat MR mandiri tanpa harus
--    membuat WO lebih dulu, dengan penomoran berurutan MR/YYYY/MM/NNNN dan cetakan A4 resmi.
-- 2. Tombol proses lanjutan (ACC / Barang datang) untuk MR mandiri ditahan dulu sampai keputusan pemilik berikutnya;
--    alur MR yang terikat WO/RAB Engineering tetap berjalan seperti sebelumnya.
-- 3. Seluruh MR lintas departemen bisa dilihat oleh akun manajemen/pemantau: trian, awi, gm, hera, demon, farras,
--    dan tim Engineering; pembuat MR departemen dan rekan satu divisinya (_wo_division_group) bisa melihat MR
--    divisinya sendiri.
-- 4. Pilihan departemen WO dan MR diperluas mencakup seluruh departemen aktif resort (20 opsi).

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Perluas daftar departemen valid pada eng_jobs (WO/RAB)
-- ---------------------------------------------------------------------------

do $$
declare
  v_con text;
begin
  alter table public.eng_jobs drop constraint if exists eng_jobs_department_check;
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'eng_jobs'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ~* '\mdepartment\M\s*(=\s*any|in\s*\()'
  loop
    execute format('alter table public.eng_jobs drop constraint if exists %I', v_con);
  end loop;
end;
$$;

alter table public.eng_jobs
  add constraint eng_jobs_department_check
  check (
    department is null
    or department in (
      'SPA', 'BISTRO', 'ROOM', 'SG', 'DBC', 'DBAR', 'HK',
      'KITCHEN', 'BANQUET', 'MAIN_STORE', 'LAUNDRY', 'SECURITY',
      'FRONT_OFFICE', 'HRD', 'ADMIN', 'SALES', 'SPORT', 'SOUVENIR',
      'ENGINEERING', 'OTHER'
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Perluas eng_material_requests agar mendukung MR mandiri (job_id nullable)
-- ---------------------------------------------------------------------------

alter table public.eng_material_requests
  alter column job_id drop not null;

alter table public.eng_material_requests
  add column if not exists department text,
  add column if not exists department_other text,
  add column if not exists location text,
  add column if not exists purpose text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'eng_mr_department_check'
  ) then
    alter table public.eng_material_requests
      add constraint eng_mr_department_check
      check (
        department is null
        or department in (
          'SPA', 'BISTRO', 'ROOM', 'SG', 'DBC', 'DBAR', 'HK',
          'KITCHEN', 'BANQUET', 'MAIN_STORE', 'LAUNDRY', 'SECURITY',
          'FRONT_OFFICE', 'HRD', 'ADMIN', 'SALES', 'SPORT', 'SOUVENIR',
          'ENGINEERING', 'OTHER'
        )
      );
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'eng_mr_department_other_len'
  ) then
    alter table public.eng_material_requests
      add constraint eng_mr_department_other_len
      check (department_other is null or length(trim(department_other)) <= 120);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'eng_mr_location_len'
  ) then
    alter table public.eng_material_requests
      add constraint eng_mr_location_len
      check (location is null or length(location) <= 200);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'eng_mr_purpose_len'
  ) then
    alter table public.eng_material_requests
      add constraint eng_mr_purpose_len
      check (purpose is null or length(purpose) <= 1000);
  end if;
end;
$$;

create index if not exists idx_eng_mr_property_created
  on public.eng_material_requests (property_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 3. Perbarui eng_create_job agar menerima seluruh 20 kode departemen
--    (isi fungsi persis 0119 kecuali daftar kode departemen)
-- ---------------------------------------------------------------------------

create or replace function public.eng_create_job(p_kind text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_normal_days int := 3;
  v_prop uuid := public.auth_property_id();
  v_user text := public._current_app_username();
  v_today date := public._eng_today();
  v_date date;
  v_class text;
  v_dept text;
  v_dept_other text;
  v_number text;
  v_id uuid;
  v_line jsonb;
  v_no int := 0;
  v_due date;
  v_qty numeric;
  v_price numeric;
  v_valid_depts constant text[] := array[
    'SPA', 'BISTRO', 'ROOM', 'SG', 'DBC', 'DBAR', 'HK',
    'KITCHEN', 'BANQUET', 'MAIN_STORE', 'LAUNDRY', 'SECURITY',
    'FRONT_OFFICE', 'HRD', 'ADMIN', 'SALES', 'SPORT', 'SOUVENIR',
    'ENGINEERING', 'OTHER'
  ];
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
    v_date := coalesce(nullif(trim(coalesce(p_payload ->> 'jobDate', '')), '')::date, v_today);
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
    v_dept := upper(trim(coalesce(p_payload ->> 'department', '')));
    if not (v_dept = any(v_valid_depts)) then
      raise exception 'DEPARTMENT_REQUIRED';
    end if;
    v_class := lower(trim(coalesce(p_payload ->> 'classification', '')));
    if v_class not in ('urgent', 'normal') then
      raise exception 'CLASSIFICATION_REQUIRED';
    end if;
    begin
      v_normal_days := coalesce(nullif(trim(coalesce(p_payload ->> 'normalDays', '')), '')::int, 3);
    exception when others then
      raise exception 'INVALID_NORMAL_DAYS';
    end;
    if v_normal_days < 1 or v_normal_days > 14 then
      raise exception 'INVALID_NORMAL_DAYS';
    end if;
    v_due := case when v_class = 'urgent' then v_date else v_date + v_normal_days end;
  else
    v_dept := upper(nullif(trim(coalesce(p_payload ->> 'department', '')), ''));
    if v_dept is not null and not (v_dept = any(v_valid_depts)) then
      raise exception 'DEPARTMENT_REQUIRED';
    end if;
    begin
      v_due := nullif(trim(coalesce(p_payload ->> 'dueDate', '')), '')::date;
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

  if v_dept = 'OTHER' then
    v_dept_other := public._eng_text(p_payload, 'departmentOther', 120);
    if v_dept_other is null then
      raise exception 'DEPARTMENT_OTHER_REQUIRED';
    end if;
  else
    v_dept_other := null;
  end if;

  if p_kind = 'wo' and p_payload -> 'lines' is not null and jsonb_typeof(p_payload -> 'lines') <> 'null' then
    if jsonb_typeof(p_payload -> 'lines') <> 'array' then
      raise exception 'LINES_REQUIRED';
    end if;
    if jsonb_array_length(p_payload -> 'lines') > 100 then
      raise exception 'TOO_MANY_LINES';
    end if;
  end if;

  v_number := public._eng_next_number(v_prop, upper(p_kind));

  insert into public.eng_jobs (
    property_id, kind, number, job_date, department, department_other, location, title, details, classification, requested_by,
    drawing_code, dimension, status, due_date, created_by
  ) values (
    v_prop, p_kind, v_number, v_date, nullif(v_dept, ''), v_dept_other,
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
      if public._eng_num(v_line, 'volume') <= 0 or public._eng_num(v_line, 'unitPrice') < 0 then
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
  elsif p_kind = 'wo' and p_payload -> 'lines' is not null and jsonb_typeof(p_payload -> 'lines') = 'array' then
    for v_line in select value from jsonb_array_elements(p_payload -> 'lines')
    loop
      v_no := v_no + 1;
      if public._eng_text(v_line, 'description', 200) is null or public._eng_text(v_line, 'unit', 30) is null then
        raise exception 'LINE_INCOMPLETE:%', v_no;
      end if;
      v_qty := public._eng_num(v_line, 'quantity');
      if nullif(trim(coalesce(v_line ->> 'unitPrice', '')), '') is null then
        v_price := 0;
      else
        v_price := public._eng_num(v_line, 'unitPrice');
      end if;
      if v_qty <= 0 or v_price < 0 then
        raise exception 'LINE_NEGATIVE:%', v_no;
      end if;
      insert into public.eng_wo_lines (job_id, property_id, line_no, description, quantity, unit, unit_price)
      values (
        v_id, v_prop, v_no,
        public._eng_text(v_line, 'description', 200),
        v_qty,
        public._eng_text(v_line, 'unit', 30),
        v_price
      );
    end loop;
  end if;

  insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
  values (v_prop, v_id, null, 'masuk', case when p_kind = 'wo' then 'WO dibuat' else 'RAB dibuat' end, coalesce(v_user, 'sistem'));

  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

revoke all on function public.eng_create_job(text, jsonb) from public, anon;
grant execute on function public.eng_create_job(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Jaga eng_mr_approved dan eng_mr_arrived agar tidak menyentuh MR mandiri
--    (status aksi lanjutan MR mandiri ditahan sesuai keputusan pemilik 16 Des 2026)
-- ---------------------------------------------------------------------------

create or replace function public.eng_mr_approved(p_mr uuid, p_photo_path text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mr public.eng_material_requests%rowtype;
  v_job public.eng_jobs%rowtype;
  v_photo text := nullif(trim(coalesce(p_photo_path, '')), '');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  select * into v_mr from public.eng_material_requests
  where id = p_mr and property_id = public.auth_property_id() for update;
  if not found then
    raise exception 'MR_NOT_FOUND';
  end if;
  if v_mr.job_id is null or v_mr.status <> 'menunggu_acc' then
    raise exception 'INVALID_STEP';
  end if;
  v_job := public._eng_lock_job(v_mr.job_id, null);
  if v_job.status <> 'menunggu_acc_mr' then
    raise exception 'INVALID_STEP';
  end if;
  if v_photo is not null and not public._eng_valid_photo_path(v_photo, v_job) then
    raise exception 'INVALID_PHOTO_PATH';
  end if;
  update public.eng_material_requests
  set status = 'acc', approval_photo_path = v_photo, approved_at = now()
  where id = v_mr.id;
  perform public._eng_set_status(v_job, 'menunggu_barang', 'MR ' || v_mr.number || ' sudah di-ACC GM dan direksi, barang dibelikan');
end;
$$;

revoke all on function public.eng_mr_approved(uuid, text) from public, anon;
grant execute on function public.eng_mr_approved(uuid, text) to authenticated;

create or replace function public.eng_mr_arrived(p_mr uuid)
returns void
language plpgsql
security definer
set search_path = ''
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
  if v_mr.job_id is null or v_mr.status <> 'acc' then
    raise exception 'INVALID_STEP';
  end if;
  v_job := public._eng_lock_job(v_mr.job_id, null);
  if v_job.status <> 'menunggu_barang' then
    raise exception 'INVALID_STEP';
  end if;
  v_wait := greatest(public._eng_today() - (v_mr.created_at at time zone 'Asia/Jakarta')::date, 0);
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

revoke all on function public.eng_mr_arrived(uuid) from public, anon;
grant execute on function public.eng_mr_arrived(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Hak baca MR (semua MR untuk trian, awi, gm, hera, demon, farras, Engineering;
--    MR sendiri & rekan sedivisi untuk staf departemen)
-- ---------------------------------------------------------------------------

create or replace function public._can_read_all_mr()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me text := lower(trim(coalesce(public._current_app_username(), '')));
  v_role text;
begin
  if v_me = '' or public._is_dashboard_only_user(v_me) or v_me = 'fadil' then
    return false;
  end if;
  if v_me in ('trian', 'awi', 'gm', 'hera', 'demon', 'farras') then
    return true;
  end if;
  select role into v_role from public.profiles where id = auth.uid();
  if v_role = 'admin' then
    return true;
  end if;
  return public._eng_access('view');
end;
$$;

revoke all on function public._can_read_all_mr() from public, anon;
grant execute on function public._can_read_all_mr() to authenticated, service_role;

create or replace function public._can_read_mr(p_created_by text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public._can_read_all_mr() or public._can_read_requester_wo(p_created_by);
$$;

revoke all on function public._can_read_mr(text) from public, anon;
grant execute on function public._can_read_mr(text) to authenticated, service_role;

drop policy if exists eng_material_requests_read_dept on public.eng_material_requests;
create policy eng_material_requests_read_dept on public.eng_material_requests for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_read_mr(created_by)
  );

drop policy if exists eng_mr_lines_read_dept on public.eng_mr_lines;
create policy eng_mr_lines_read_dept on public.eng_mr_lines for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and exists (
      select 1
      from public.eng_material_requests mr
      where mr.id = eng_mr_lines.mr_id
        and mr.property_id = eng_mr_lines.property_id
        and public._can_read_mr(mr.created_by)
    )
  );

-- ---------------------------------------------------------------------------
-- 6. RPC membuat MR mandiri semua departemen (tanpa WO)
-- ---------------------------------------------------------------------------

create or replace function public.eng_create_dept_mr(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_user text := coalesce(nullif(trim(public._current_app_username()), ''), 'sistem');
  v_today date := public._eng_today();
  v_date date;
  v_dept text;
  v_dept_other text;
  v_requested_by text;
  v_checked_by text;
  v_location text;
  v_purpose text;
  v_number text;
  v_id uuid;
  v_line jsonb;
  v_no int := 0;
  v_valid_depts constant text[] := array[
    'SPA', 'BISTRO', 'ROOM', 'SG', 'DBC', 'DBAR', 'HK',
    'KITCHEN', 'BANQUET', 'MAIN_STORE', 'LAUNDRY', 'SECURITY',
    'FRONT_OFFICE', 'HRD', 'ADMIN', 'SALES', 'SPORT', 'SOUVENIR',
    'ENGINEERING', 'OTHER'
  ];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if not public._eng_access('create_wo') then
    raise exception 'FORBIDDEN_ENG';
  end if;

  v_dept := upper(trim(coalesce(p_payload ->> 'department', '')));
  if not (v_dept = any(v_valid_depts)) then
    raise exception 'DEPARTMENT_REQUIRED';
  end if;
  if v_dept = 'OTHER' then
    v_dept_other := public._eng_text(p_payload, 'departmentOther', 120);
    if v_dept_other is null then
      raise exception 'DEPARTMENT_OTHER_REQUIRED';
    end if;
  else
    v_dept_other := null;
  end if;

  v_requested_by := public._eng_text(p_payload, 'requestedBy', 120);
  if v_requested_by is null then
    raise exception 'REQUESTED_BY_REQUIRED';
  end if;
  v_checked_by := public._eng_text(p_payload, 'checkedBy', 120);
  v_location := public._eng_text(p_payload, 'location', 200);
  v_purpose := public._eng_text(p_payload, 'purpose', 1000);

  begin
    v_date := coalesce(nullif(trim(coalesce(p_payload ->> 'mrDate', '')), '')::date, v_today);
  exception when others then
    raise exception 'INVALID_DATE';
  end;
  if v_date > v_today then
    raise exception 'FUTURE_DATE_NOT_ALLOWED';
  end if;

  if p_payload -> 'lines' is null or jsonb_typeof(p_payload -> 'lines') <> 'array' or jsonb_array_length(p_payload -> 'lines') = 0 then
    raise exception 'LINES_REQUIRED';
  end if;
  if jsonb_array_length(p_payload -> 'lines') > 50 then
    raise exception 'TOO_MANY_LINES';
  end if;

  v_number := public._eng_next_number(v_prop, 'MR');

  insert into public.eng_material_requests (
    property_id, job_id, number, mr_date, requested_by, checked_by,
    department, department_other, location, purpose, status, created_by
  ) values (
    v_prop, null, v_number, v_date, v_requested_by, v_checked_by,
    v_dept, v_dept_other, v_location, v_purpose, 'menunggu_acc', v_user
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
      v_id, v_prop, v_no,
      public._eng_text(v_line, 'description', 300),
      public._eng_text(v_line, 'artNo', 40),
      public._eng_num(v_line, 'quantity'),
      public._eng_text(v_line, 'unit', 30)
    );
  end loop;

  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

revoke all on function public.eng_create_dept_mr(jsonb) from public, anon;
grant execute on function public.eng_create_dept_mr(jsonb) to authenticated;
