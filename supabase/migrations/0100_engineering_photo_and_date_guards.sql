-- Pengetatan Engineering setelah tinjauan keamanan 5 Des 2026:
-- 1. Jalur foto (MR ACC, BAPP) wajib berada di folder pekerjaan itu sendiri: <property_id>/<job_id>/<nama>.<jpg|png|webp>,
--    supaya tautan foto tidak bisa diarahkan ke berkas pekerjaan atau properti lain.
-- 2. Tanggal MR tidak boleh di masa depan atau sebelum WO/RAB-nya, dan lama menunggu barang dihitung dari waktu MR dibuat
--    di server, sehingga batas waktu WO tidak bisa digeser dengan tanggal mundur.

set local lock_timeout = '5s';

create or replace function public._eng_valid_photo_path(p_path text, p_job public.eng_jobs)
returns boolean
language plpgsql
immutable
as $$
begin
  if p_path is null then
    return true;
  end if;
  return p_path like (p_job.property_id::text || '/' || p_job.id::text || '/%')
    and position('..' in p_path) = 0
    and p_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[a-z-]+-[0-9a-f-]{36}\.(jpg|png|webp)$';
end;
$$;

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
  -- Tanggal MR tidak boleh di masa depan atau sebelum WO/RAB-nya; batas waktu dihitung dari waktu server (eng_mr_arrived).
  if v_date > public._eng_today() then
    raise exception 'FUTURE_DATE_NOT_ALLOWED';
  end if;
  if v_date < v_job.job_date then
    raise exception 'MR_BEFORE_JOB';
  end if;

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
  if not public._eng_valid_photo_path(p_photo_path, v_job) then
    raise exception 'INVALID_PHOTO_PATH';
  end if;
  update public.eng_material_requests
  set status = 'acc', approval_photo_path = p_photo_path, approved_at = now()
  where id = v_mr.id;
  perform public._eng_set_status(v_job, 'menunggu_barang', 'MR ' || v_mr.number || ' sudah di-ACC GM dan direksi, barang dibelikan');
end;
$$;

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
  -- Lama menunggu dari waktu MR dibuat (server), bukan tanggal yang diketik.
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

  if not public._eng_valid_photo_path(public._eng_text(p_payload, 'photoBeforePath', 300), v_job)
    or not public._eng_valid_photo_path(public._eng_text(p_payload, 'photoAfterPath', 300), v_job) then
    raise exception 'INVALID_PHOTO_PATH';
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

revoke all on function public._eng_valid_photo_path(text, public.eng_jobs) from public, anon, authenticated;
