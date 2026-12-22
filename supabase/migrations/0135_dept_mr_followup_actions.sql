-- 0135: Tombol lanjutan Material Request (MR) mandiri semua departemen (Sudah di-ACC -> Barang datang).
--
-- Keputusan pemilik 22 Des 2026:
-- 1. MR mandiri semua departemen (job_id is null) kini dapat dilanjutkan dari Menunggu ACC -> Sudah di-ACC -> Barang datang
--    tanpa menyentuh alur MR yang terikat WO/RAB Engineering (eng_mr_approved / eng_mr_arrived tetap utuh).
-- 2. Hak menekan tombol lanjutan MR mandiri khusus untuk akun pengelola pembelian & manajemen yang disetujui pemilik:
--    trian, awi, hera, demon, farras (serta role admin DB non-baca-saja). Akun baca-saja (gm), Direksi (owner/direksi),
--    Marketing (fadil), serta staf departemen/Engineering biasa ditolak di server dan database.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Helper hak proses lanjutan MR mandiri (selaras ALL_MR_APPROVER_USERNAMES)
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
  return v_role = 'admin';
end;
$$;

revoke all on function public._can_manage_dept_mr() from public, anon;
grant execute on function public._can_manage_dept_mr() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. RPC tandai MR mandiri sudah di-ACC (menunggu_acc -> acc)
-- ---------------------------------------------------------------------------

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
  if not public._can_manage_dept_mr() then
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

-- ---------------------------------------------------------------------------
-- 3. RPC tandai barang MR mandiri sudah datang (acc -> barang_datang)
-- ---------------------------------------------------------------------------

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
  if not public._can_manage_dept_mr() then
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
