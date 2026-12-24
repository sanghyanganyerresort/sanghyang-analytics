-- 0136_remove_kukuh_auditor_access.sql
-- Permintaan direksi (24 Des 2026): hapus akun `kukuh` dan departemen `AUDITOR`
-- yang sebelumnya ditambahkan pada migrasi `0134_add_kukuh_auditor_access.sql`.
-- Sumber kebenaran: `STAFF_ACCESS` di `src/lib/auth/capabilities.ts` dan `DEPARTMENTS` di `src/lib/engineering/model.ts`;
-- diuji otomatis oleh `src/lib/auth/staff-access-parity.test.ts` dan `tests/unit/remove-kukuh-auditor-rls.test.ts`.
-- Catatan:
-- - Migrasi bersifat forward & idempoten; `0134_add_kukuh_auditor_access.sql` tidak diubah karena sudah terpasang di produksi.
-- - Bila ada WO atau MR historis berdepartemen `AUDITOR`, baris dinormalisasi aman ke `OTHER` (`department_other = 'Auditor'`)
--   sebelum constraint departemen dikembalikan ke 20 opsi (0132) agar migrasi tidak gagal dan jejak historis tetap terbaca.
-- - Penghapusan `kukuh@sanghyang-analytics.local` dari `auth.users` otomatis menghapus `public.profiles` dan sesi auth (ON DELETE CASCADE),
--   setelah `weekly_meetings.created_by` (ON DELETE NO ACTION) dibersihkan bila ada.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Ubah/hapus data tersimpan Daily Inventory (kembali ke 0133 tanpa kukuh)
-- ---------------------------------------------------------------------------

create or replace function public._can_edit_data_sheets(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farras', 'demon', 'awi', 'trian', 'hera');
$$;

revoke all on function public._can_edit_data_sheets(text) from public, anon;
grant execute on function public._can_edit_data_sheets(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Pengaturan admin: tolak akun non-developer (kembali ke 0133 tanpa kukuh)
-- ---------------------------------------------------------------------------

create or replace function public._can_access_settings(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) <> ''
     and lower(trim(coalesce(p_username, ''))) not in ('awi', 'trian', 'hera', 'fadil', 'farhan', 'devita', 'gita', 'dian', 'rahadika', 'ajo', 'ridwan', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela', 'gm', 'owner', 'direksi')
     and not public._is_data_sheets_only_user(p_username)
     and not public._is_readonly_user(p_username);
$$;

revoke all on function public._can_access_settings(text) from public, anon;
grant execute on function public._can_access_settings(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Hak baca semua MR lintas departemen (kembali ke 0132 tanpa kukuh)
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

-- ---------------------------------------------------------------------------
-- 4. Hapus hak Engineering, arsip sandi, profil, dan akun auth milik kukuh
-- ---------------------------------------------------------------------------

delete from public.eng_user_access
where lower(trim(username)) = 'kukuh';

delete from public.user_password_escrow
where lower(trim(username)) = 'kukuh';

update public.weekly_meetings
set created_by = null
where created_by in (
  select id
  from auth.users
  where lower(trim(email)) = 'kukuh@sanghyang-analytics.local'
);

delete from auth.users
where lower(trim(email)) = 'kukuh@sanghyang-analytics.local';

-- ---------------------------------------------------------------------------
-- 5. Hapus kode departemen AUDITOR pada eng_jobs, eng_material_requests,
--    eng_create_job, dan eng_create_dept_mr (kembali ke 20 opsi 0132)
-- ---------------------------------------------------------------------------

update public.eng_jobs
set department = 'OTHER',
    department_other = coalesce(nullif(trim(department_other), ''), 'Auditor'),
    version = version + 1,
    updated_at = now()
where department = 'AUDITOR';

update public.eng_material_requests
set department = 'OTHER',
    department_other = coalesce(nullif(trim(department_other), ''), 'Auditor')
where department = 'AUDITOR';

alter table public.eng_jobs drop constraint if exists eng_jobs_department_check;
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

alter table public.eng_material_requests drop constraint if exists eng_mr_department_check;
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

notify pgrst, 'reload schema';
