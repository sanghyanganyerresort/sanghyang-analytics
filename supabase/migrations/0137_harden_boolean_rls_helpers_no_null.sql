-- 0137: Perkerasan fungsi helper boolean RLS agar tidak pernah mengembalikan NULL (fail-closed)
-- serta mengunci search_path = '' pada helper akses operasional dan validasi numerik.
--
-- Akar masalah:
-- 1. public._can_manage_dept_mr() (0135) memakai `return v_role = 'admin';` yang mengembalikan NULL bila
--    baris public.profiles tidak ditemukan (JWT yatim) atau kolom role bernilai NULL. Di PL/pgSQL,
--    `if not NULL then` bernilai falsy sehingga tidak memicu `FORBIDDEN_ENG`.
-- 2. public._can_read_requester_wo(text) (0128) memakai `v_my_group = public._wo_division_group(v_creator)`
--    yang mengembalikan NULL bila pemanggil masuk grup divisi tetapi pembuat WO tidak masuk grup mana pun,
--    sehingga public._can_read_mr(text) ikut mengembalikan NULL.
-- 3. public._can_access_data_sheet_store(text, text) (0122) mengembalikan NULL ketika p_store IS NULL,
--    yang dapat melewati cek `if not public._can_access_data_sheet_store(...)` di RPC stok bila tidak dijaga.
-- 4. public._eng_access(text) (0121) mengembalikan NULL untuk akun baca-saja ketika p_flag IS NULL.
-- 5. public._eng_valid_photo_path(text, public.eng_jobs) mengembalikan NULL ketika p_path valid
--    secara pola tetapi p_job (atau property_id/id) bernilai NULL.
-- 6. public._can_access_operational_data(text) dan public._is_finite_non_negative(numeric) belum mengunci
--    `set search_path = ''`.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. public._can_manage_dept_mr() + defense-in-depth pada RPC MR mandiri
-- ---------------------------------------------------------------------------

create or replace function public._can_manage_dept_mr()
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
  if v_me = '' or public._is_dashboard_only_user(v_me) or public._is_readonly_user(v_me) or v_me = 'fadil' then
    return false;
  end if;
  if v_me in ('trian', 'awi', 'hera', 'demon', 'farras') then
    return true;
  end if;
  select role into v_role from public.profiles where id = auth.uid();
  return coalesce(v_role, '') = 'admin';
end;
$$;

revoke all on function public._can_manage_dept_mr() from public, anon;
grant execute on function public._can_manage_dept_mr() to authenticated, service_role;

create or replace function public.eng_dept_mr_approved(p_mr uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_mr public.eng_material_requests%rowtype;
  v_updated int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if not coalesce(public._can_manage_dept_mr(), false) then
    raise exception 'FORBIDDEN_ENG';
  end if;

  select * into v_mr
  from public.eng_material_requests
  where id = p_mr and property_id = v_prop
  for update;

  if not found then
    raise exception 'MR_NOT_FOUND';
  end if;
  if v_mr.job_id is not null or v_mr.status <> 'menunggu_acc' then
    raise exception 'INVALID_STEP';
  end if;

  update public.eng_material_requests
  set status = 'acc', approved_at = now()
  where id = v_mr.id and property_id = v_prop and job_id is null and status = 'menunggu_acc';

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'INVALID_STEP';
  end if;

  return jsonb_build_object('id', v_mr.id, 'number', v_mr.number, 'status', 'acc');
end;
$$;

revoke all on function public.eng_dept_mr_approved(uuid) from public, anon;
grant execute on function public.eng_dept_mr_approved(uuid) to authenticated;

create or replace function public.eng_dept_mr_arrived(p_mr uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_mr public.eng_material_requests%rowtype;
  v_updated int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if not coalesce(public._can_manage_dept_mr(), false) then
    raise exception 'FORBIDDEN_ENG';
  end if;

  select * into v_mr
  from public.eng_material_requests
  where id = p_mr and property_id = v_prop
  for update;

  if not found then
    raise exception 'MR_NOT_FOUND';
  end if;
  if v_mr.job_id is not null or v_mr.status <> 'acc' then
    raise exception 'INVALID_STEP';
  end if;

  update public.eng_material_requests
  set status = 'barang_datang', arrived_at = now()
  where id = v_mr.id and property_id = v_prop and job_id is null and status = 'acc';

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'INVALID_STEP';
  end if;

  return jsonb_build_object('id', v_mr.id, 'number', v_mr.number, 'status', 'barang_datang');
end;
$$;

revoke all on function public.eng_dept_mr_arrived(uuid) from public, anon;
grant execute on function public.eng_dept_mr_arrived(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. public._can_read_requester_wo(text) dan public._can_read_mr(text)
-- ---------------------------------------------------------------------------

create or replace function public._can_read_requester_wo(p_created_by text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me text := public._current_app_username();
  v_creator text := lower(trim(coalesce(p_created_by, '')));
  v_my_group text;
begin
  if coalesce(v_me, '') = '' or v_creator = '' then
    return false;
  end if;
  if public._is_dashboard_only_user(v_me) or v_me = 'fadil' then
    return false;
  end if;
  if v_creator = v_me then
    return true;
  end if;
  v_my_group := public._wo_division_group(v_me);
  return coalesce(v_my_group = public._wo_division_group(v_creator), false);
end;
$$;

revoke all on function public._can_read_requester_wo(text) from public, anon;
grant execute on function public._can_read_requester_wo(text) to authenticated, service_role;

create or replace function public._can_read_mr(p_created_by text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public._can_read_all_mr(), false)
      or coalesce(public._can_read_requester_wo(p_created_by), false);
$$;

revoke all on function public._can_read_mr(text) from public, anon;
grant execute on function public._can_read_mr(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. public._can_access_data_sheet_store(text, text)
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
  if v_u = '' or p_store is null then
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
-- 4. public._eng_access(text)
-- ---------------------------------------------------------------------------

create or replace function public._eng_access(p_flag text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_role text;
  v_row public.eng_user_access%rowtype;
begin
  if v_prop is null then
    return false;
  end if;
  if public._is_dashboard_only_user(v_username) then
    return false;
  end if;
  if public._is_readonly_user(v_username) then
    return coalesce(p_flag, '') = 'view';
  end if;
  -- Permintaan WO terbuka untuk setiap akun aplikasi yang masuk (pemilik, 10 Des 2026) kecuali akun khusus Marketing
  -- (pemilik, 11 Des 2026); langkah Engineering dan hak lihat semua WO/RAB tetap mengikuti eng_user_access di bawah.
  if p_flag = 'create_wo' then
    return auth.uid() is not null and coalesce(v_username, '') <> ''
      and v_username not in ('fadil');
  end if;
  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') = 'admin' and p_flag = 'view' then
    return true;
  end if;
  select * into v_row
  from public.eng_user_access
  where property_id = v_prop and username = v_username;
  if not found then
    return false;
  end if;
  return case p_flag
    when 'engineer' then coalesce(v_row.can_engineer, false)
    when 'view' then coalesce(v_row.can_view, false) or coalesce(v_row.can_create_wo, false) or coalesce(v_row.can_engineer, false)
    else false
  end;
end;
$$;

revoke all on function public._eng_access(text) from public, anon;
grant execute on function public._eng_access(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Kunci search_path = '' pada helper boolean tersisa
-- ---------------------------------------------------------------------------

create or replace function public._can_access_operational_data(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) <> ''
     and not public._is_data_sheets_only_user(p_username);
$$;

revoke all on function public._can_access_operational_data(text) from public, anon;
grant execute on function public._can_access_operational_data(text) to authenticated, service_role;

create or replace function public._is_finite_non_negative(p_val numeric)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_val is not null and p_val >= 0 and p_val < 'Infinity'::numeric;
$$;

revoke all on function public._is_finite_non_negative(numeric) from public, anon, authenticated;
grant execute on function public._is_finite_non_negative(numeric) to service_role;

-- ---------------------------------------------------------------------------
-- 6. public._eng_valid_photo_path(text, public.eng_jobs) anti-NULL
-- ---------------------------------------------------------------------------

create or replace function public._eng_valid_photo_path(p_path text, p_job public.eng_jobs)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_path is null then
    return true;
  end if;
  if p_job is null or p_job.property_id is null or p_job.id is null then
    return false;
  end if;
  if position('..' in p_path) > 0 then
    return false;
  end if;
  return coalesce((
    p_path like (p_job.property_id::text || '/' || p_job.id::text || '/%')
    and p_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[a-z-]+-[0-9a-f-]{36}\.(jpg|png|webp)$'
  ) or (
    p_path like ('gdrive:' || p_job.property_id::text || '/' || p_job.id::text || '/%')
    and p_path ~ '^gdrive:[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9_-]{10,128}$'
  ), false);
end;
$$;

revoke all on function public._eng_valid_photo_path(text, public.eng_jobs) from public, anon;
grant execute on function public._eng_valid_photo_path(text, public.eng_jobs) to authenticated, service_role;

notify pgrst, 'reload schema';
