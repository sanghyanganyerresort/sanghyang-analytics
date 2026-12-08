-- 1 RAB bisa memiliki lebih dari satu SPK (maksimal 20 SPK), sementara WO tetap maksimal 1 SPK.
-- BAPP tetap 1 lembar per pekerjaan, menggabungkan seluruh baris biaya dari semua SPK pada pekerjaan tersebut
-- serta memeriksa tanggal selesai tidak boleh sebelum tanggal SPK terakhir (keputusan pemilik 7 Des 2026).

set local lock_timeout = '5s';

-- Lepas batasan unique(job_id) pada eng_spk (baik berupa constraint maupun unique index mandiri).
do $$
declare
  v_con record;
  v_idx record;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'eng_spk'
      and c.contype = 'u'
      and (
        select array_agg(a.attname::text order by u.ord)
        from unnest(c.conkey) with ordinality as u(attnum, ord)
        join pg_attribute a on a.attrelid = t.oid and a.attnum = u.attnum
      ) = array['job_id']
  loop
    execute format('alter table public.eng_spk drop constraint %I', v_con.conname);
  end loop;

  for v_idx in
    select ic.relname as idxname
    from pg_index i
    join pg_class t on t.oid = i.indrelid
    join pg_namespace n on n.oid = t.relnamespace
    join pg_class ic on ic.oid = i.indexrelid
    left join pg_constraint c on c.conindid = i.indexrelid
    where n.nspname = 'public'
      and t.relname = 'eng_spk'
      and i.indisunique
      and c.oid is null
      and (
        select array_agg(a.attname::text order by u.ord)
        from unnest(i.indkey::int2[]) with ordinality as u(attnum, ord)
        join pg_attribute a on a.attrelid = t.oid and a.attnum = u.attnum
      ) = array['job_id']
  loop
    execute format('drop index if exists public.%I', v_idx.idxname);
  end loop;
end $$;

create index if not exists idx_eng_spk_job on public.eng_spk (job_id, created_at, id);

create or replace function public.eng_create_spk(p_job uuid, p_version int, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
  v_spk_count int;
  v_number text;
  v_id uuid;
  v_line jsonb;
  v_no int := 0;
  v_date date;
  v_work_days_num numeric;
  v_payment_days_num numeric;
  v_work_days int;
  v_payment_days int;
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if p_version is null or p_version < 1 then
    raise exception 'JOB_CONFLICT';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  -- SPK hanya boleh terbit setelah WO diterima (bukan saat menunggu ACC MR), atau setelah MR RAB di-ACC.
  if not (
    (v_job.kind = 'wo' and v_job.status = 'diterima')
    or v_job.status in ('menunggu_barang', 'dikerjakan')
  ) then
    raise exception 'INVALID_STEP';
  end if;

  select count(*) into v_spk_count from public.eng_spk where job_id = v_job.id;
  if v_job.kind = 'wo' and v_spk_count >= 1 then
    raise exception 'SPK_EXISTS';
  end if;
  if v_job.kind = 'rab' and v_spk_count >= 20 then
    raise exception 'TOO_MANY_SPK';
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
    v_date := coalesce(nullif(trim(coalesce(p_payload ->> 'spkDate', '')), '')::date, public._eng_today());
  exception when others then
    raise exception 'INVALID_DATE';
  end;
  if v_date > public._eng_today() then
    raise exception 'FUTURE_DATE_NOT_ALLOWED';
  end if;
  if v_date < v_job.job_date then
    raise exception 'SPK_BEFORE_JOB';
  end if;

  v_work_days_num := public._eng_num(p_payload, 'workDays');
  if v_work_days_num <> trunc(v_work_days_num) or v_work_days_num < 1 or v_work_days_num > 365 then
    raise exception 'INVALID_WORK_DAYS';
  end if;
  v_work_days := v_work_days_num::int;
  v_payment_days_num := public._eng_num(p_payload, 'paymentDays');
  if v_payment_days_num <> trunc(v_payment_days_num) or v_payment_days_num < 0 or v_payment_days_num > 365 then
    raise exception 'INVALID_PAYMENT_DAYS';
  end if;
  v_payment_days := v_payment_days_num::int;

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
    v_work_days,
    v_payment_days,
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

  if v_job.kind = 'wo' and v_job.status = 'diterima' then
    update public.eng_jobs set executor = 'vendor' where id = v_job.id;
    perform public._eng_set_status(
      v_job, 'dikerjakan',
      'SPK ' || v_number || ' terbit untuk vendor ' || public._eng_text(p_payload, 'vendorName', 120)
    );
  else
    update public.eng_jobs set executor = 'vendor', updated_at = now(), version = version + 1 where id = v_job.id;
    insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
    values (v_job.property_id, v_job.id, v_job.status, v_job.status, left('SPK ' || v_number || ' terbit untuk vendor ' || public._eng_text(p_payload, 'vendorName', 120), 500), v_user);
  end if;
  return jsonb_build_object('id', v_id, 'number', v_number);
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
  v_spk_date date;
  v_latest_mr_date date;
  v_executor text;
  v_date date;
  v_total numeric := 0;
  v_line jsonb;
  v_no int := 0;
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if p_version is null or p_version < 1 then
    raise exception 'JOB_CONFLICT';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if v_job.status <> 'dikerjakan' then
    raise exception 'INVALID_STEP';
  end if;
  if exists (select 1 from public.eng_material_requests where job_id = v_job.id and status <> 'barang_datang') then
    raise exception 'MR_STILL_OPEN';
  end if;

  -- Ambil SPK pertama (untuk referensi spk_id) dan tanggal SPK terakhir untuk validasi urutan waktu.
  select
    (array_agg(id order by created_at asc, id asc))[1],
    max(spk_date)
  into v_spk, v_spk_date
  from public.eng_spk
  where job_id = v_job.id;

  if coalesce(v_job.executor, 'sendiri') = 'vendor' and v_spk is null then
    raise exception 'SPK_REQUIRED';
  end if;
  v_executor := case when v_spk is not null then 'vendor' else coalesce(v_job.executor, 'sendiri') end;
  if public._eng_text(p_payload, 'workDone', 2000) is null or length(public._eng_text(p_payload, 'workDone', 2000)) < 3 then
    raise exception 'WORK_DONE_REQUIRED';
  end if;
  if public._eng_text(p_payload, 'workerName', 120) is null then
    raise exception 'WORKER_REQUIRED';
  end if;
  begin
    v_date := coalesce(nullif(trim(coalesce(p_payload ->> 'completedDate', '')), '')::date, public._eng_today());
  exception when others then
    raise exception 'INVALID_DATE';
  end;
  if v_date > public._eng_today() then
    raise exception 'FUTURE_DATE_NOT_ALLOWED';
  end if;
  if v_date < v_job.job_date then
    raise exception 'BAPP_BEFORE_JOB';
  end if;
  if v_spk_date is not null and v_date < v_spk_date then
    raise exception 'BAPP_BEFORE_SPK';
  end if;
  select max(mr_date) into v_latest_mr_date from public.eng_material_requests where job_id = v_job.id;
  if v_latest_mr_date is not null and v_date < v_latest_mr_date then
    raise exception 'BAPP_BEFORE_MR';
  end if;
  if not public._eng_valid_photo_path(public._eng_text(p_payload, 'photoBeforePath', 300), v_job)
    or not public._eng_valid_photo_path(public._eng_text(p_payload, 'photoAfterPath', 300), v_job) then
    raise exception 'INVALID_PHOTO_PATH';
  end if;

  if v_spk is not null then
    select coalesce(sum(round(l.quantity * l.unit_price)), 0) into v_total
    from public.eng_spk_lines l
    join public.eng_spk s on s.id = l.spk_id
    where s.job_id = v_job.id;
  elsif p_payload -> 'lines' is not null then
    if jsonb_typeof(p_payload -> 'lines') <> 'array' then
      raise exception 'LINES_REQUIRED';
    end if;
    if jsonb_array_length(p_payload -> 'lines') > 100 then
      raise exception 'TOO_MANY_LINES';
    end if;
    for v_line in select value from jsonb_array_elements(p_payload -> 'lines')
    loop
      v_no := v_no + 1;
      if public._eng_text(v_line, 'scope', 200) is null or public._eng_text(v_line, 'unit', 30) is null then
        raise exception 'LINE_INCOMPLETE:%', v_no;
      end if;
      if public._eng_num(v_line, 'quantity') <= 0 or public._eng_num(v_line, 'unitPrice') < 0 then
        raise exception 'LINE_NEGATIVE:%', v_no;
      end if;
      v_total := v_total + round(public._eng_num(v_line, 'quantity') * public._eng_num(v_line, 'unitPrice'));
    end loop;
    v_no := 0;
  end if;

  v_number := public._eng_next_number(v_job.property_id, 'BAPP');
  insert into public.eng_bapp (
    property_id, job_id, number, completed_date, work_done, executor, spk_id, worker_name, requester_signer,
    engineering_signer, photo_before_path, photo_after_path, created_by,
    pph23, maker_name, maker_title, checker_name, checker_title, manager_name, manager_title
  ) values (
    v_job.property_id, v_job.id, v_number, v_date,
    public._eng_text(p_payload, 'workDone', 2000),
    v_executor,
    v_spk,
    public._eng_text(p_payload, 'workerName', 120),
    public._eng_text(p_payload, 'managerName', 120),
    public._eng_text(p_payload, 'makerName', 120),
    public._eng_text(p_payload, 'photoBeforePath', 300),
    public._eng_text(p_payload, 'photoAfterPath', 300),
    v_user,
    case when v_total > 0 then coalesce(p_payload -> 'pph23' = 'true'::jsonb, false) else false end,
    public._eng_text(p_payload, 'makerName', 120),
    public._eng_text(p_payload, 'makerTitle', 80),
    public._eng_text(p_payload, 'checkerName', 120),
    public._eng_text(p_payload, 'checkerTitle', 80),
    public._eng_text(p_payload, 'managerName', 120),
    public._eng_text(p_payload, 'managerTitle', 80)
  )
  returning id into v_id;

  if v_spk is not null then
    insert into public.eng_bapp_lines (bapp_id, property_id, line_no, scope, quantity, unit, unit_price)
    select
      v_id,
      v_job.property_id,
      row_number() over (order by s.created_at asc, s.id asc, l.line_no asc),
      l.scope,
      l.quantity,
      l.unit,
      l.unit_price
    from public.eng_spk_lines l
    join public.eng_spk s on s.id = l.spk_id
    where s.job_id = v_job.id;
  elsif p_payload -> 'lines' is not null then
    for v_line in select value from jsonb_array_elements(p_payload -> 'lines')
    loop
      v_no := v_no + 1;
      insert into public.eng_bapp_lines (bapp_id, property_id, line_no, scope, quantity, unit, unit_price)
      values (
        v_id, v_job.property_id, v_no,
        public._eng_text(v_line, 'scope', 200),
        public._eng_num(v_line, 'quantity'),
        public._eng_text(v_line, 'unit', 30),
        public._eng_num(v_line, 'unitPrice')
      );
    end loop;
  end if;

  if v_spk is not null and v_job.executor is distinct from 'vendor' then
    update public.eng_jobs set executor = 'vendor' where id = v_job.id;
  end if;

  perform public._eng_set_status(v_job, 'selesai', 'BAPP ' || v_number || ' dibuat, pekerjaan selesai');
  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

revoke all on function public.eng_create_spk(uuid, int, jsonb) from public, anon;
revoke all on function public.eng_create_bapp(uuid, int, jsonb) from public, anon;
grant execute on function public.eng_create_spk(uuid, int, jsonb) to authenticated;
grant execute on function public.eng_create_bapp(uuid, int, jsonb) to authenticated;
