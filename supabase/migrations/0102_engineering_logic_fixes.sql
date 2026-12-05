-- Perbaikan konsistensi logika Engineering (WO, RAB, MR, SPK, BAPP) pasca audit 5 Des 2026:
-- 1. Penegakan OCC ketat: p_version wajib diisi (>= 1) pada seluruh RPC berversi (tidak bisa dilewati dengan NULL).
-- 2. Konsistensi status dan pelaksana:
--    - SPK tidak boleh terbit pada WO/RAB berstatus masuk maupun saat menunggu ACC MR (hanya WO diterima, menunggu_barang, dikerjakan).
--    - Pekerjaan yang sudah memiliki SPK tidak boleh diubah pelaksananya menjadi sendiri (SPK_EXISTS).
--    - Pekerjaan vendor pada tahap dikerjakan yang belum memiliki SPK dapat dibatalkan kembali ke sendiri agar tidak buntu.
--    - eng_mr_approved / eng_mr_arrived memeriksa status pekerjaan yang sesuai; eng_create_bapp memastikan tidak ada MR terbuka.
-- 3. Pencegahan stok gudang Engineering minus: eng_use_stock mengunci gudang, membuka bulan web bila belum terbuka,
--    menggabungkan item duplikat, dan menolak pemakaian melebihi stock_akhir (INSUFFICIENT_STOCK).
-- 4. Kronologi tanggal dan rentang angka: SPK/BAPP menolak tanggal sebelum WO/RAB (dan BAPP sebelum SPK/MR) serta tanggal
--    masa depan; workDays (1..365 bulat), paymentDays (0..365 bulat), volume RAB > 0, dan departemen opsional pada RAB.
-- 5. Konsistensi status SPK pada WO diterima (langsung dikerjakan), PPh 23 hanya aktif saat total BAPP > 0, normalisasi
--    can_view di eng_set_user_access, dan penguatan helper internal (_eng_set_status khusus engineer; _eng_valid_photo_path).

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
  return starts_with(p_path, p_job.property_id::text || '/' || p_job.id::text || '/')
    and position('..' in p_path) = 0
    and p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-z-]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$';
end;
$$;

create or replace function public._eng_set_status(p_job public.eng_jobs, p_to text, p_message text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_job.property_id is distinct from public.auth_property_id() then
    raise exception 'JOB_NOT_FOUND';
  end if;
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  update public.eng_jobs
  set status = p_to,
      updated_at = now(),
      version = version + 1,
      completed_at = case when p_to = 'selesai' then now() else completed_at end
  where id = p_job.id and property_id = p_job.property_id;
  insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
  values (p_job.property_id, p_job.id, p_job.status, p_to, left(p_message, 500), coalesce(public._current_app_username(), 'sistem'));
end;
$$;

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
    if v_dept not in ('SPA', 'BISTRO', 'ROOM', 'SG', 'DBC', 'DBAR', 'HK', 'OTHER') then
      raise exception 'DEPARTMENT_REQUIRED';
    end if;
    v_class := lower(trim(coalesce(p_payload ->> 'classification', '')));
    if v_class not in ('urgent', 'normal') then
      raise exception 'CLASSIFICATION_REQUIRED';
    end if;
    v_due := case when v_class = 'urgent' then v_date else v_date + 3 end;
  else
    v_dept := upper(nullif(trim(coalesce(p_payload ->> 'department', '')), ''));
    if v_dept is not null and v_dept not in ('SPA', 'BISTRO', 'ROOM', 'SG', 'DBC', 'DBAR', 'HK', 'OTHER') then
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
  end if;

  insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
  values (v_prop, v_id, null, 'masuk', case when p_kind = 'wo' then 'WO dibuat' else 'RAB dibuat' end, coalesce(v_user, 'sistem'));

  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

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
  if p_version is null or p_version < 1 then
    raise exception 'JOB_CONFLICT';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if v_job.kind <> 'wo' or v_job.status <> 'masuk' then
    raise exception 'INVALID_STEP';
  end if;
  perform public._eng_set_status(v_job, 'diterima', 'Diterima Engineering, cek stok');
end;
$$;

create or replace function public.eng_start_work(p_job uuid, p_version int, p_executor text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
  v_has_spk boolean;
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if p_version is null or p_version < 1 then
    raise exception 'JOB_CONFLICT';
  end if;
  if p_executor not in ('sendiri', 'vendor') then
    raise exception 'INVALID_EXECUTOR';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  v_has_spk := exists (select 1 from public.eng_spk where job_id = v_job.id);
  if p_executor = 'sendiri' and v_has_spk then
    raise exception 'SPK_EXISTS';
  end if;

  if v_job.kind = 'wo' and v_job.status = 'diterima' then
    update public.eng_jobs set executor = p_executor where id = v_job.id;
    perform public._eng_set_status(
      v_job, 'dikerjakan',
      case when p_executor = 'vendor' then 'Mulai dikerjakan oleh vendor' else 'Mulai dikerjakan sendiri' end
    );
    return;
  end if;

  -- Mengizinkan pembatalan pilihan vendor sebelum SPK terbit agar pekerjaan tidak buntu.
  if v_job.status = 'dikerjakan' and not v_has_spk and v_job.executor is distinct from p_executor then
    update public.eng_jobs
    set executor = p_executor, updated_at = now(), version = version + 1
    where id = v_job.id;
    insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
    values (
      v_job.property_id, v_job.id, v_job.status, v_job.status,
      case when p_executor = 'vendor' then 'Pelaksana diubah ke vendor (wajib buat SPK sebelum BAPP)' else 'Pelaksana diubah menjadi dikerjakan sendiri' end,
      v_user
    );
    return;
  end if;

  raise exception 'INVALID_STEP';
end;
$$;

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
  v_mode text;
  v_entry jsonb;
  v_code text;
  v_qty numeric;
  v_agg record;
  v_item record;
  v_movements jsonb := '[]'::jsonb;
  v_names text[] := array[]::text[];
  v_count int := 0;
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if p_version is null or p_version < 1 then
    raise exception 'JOB_CONFLICT';
  end if;
  if not public._can_access_data_sheet_store(v_user, 'eng') then
    raise exception 'FORBIDDEN_STORE_ACCESS';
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

  -- Validasi dasar tiap baris sebelum mengunci gudang.
  for v_entry in select value from jsonb_array_elements(p_entries)
  loop
    v_code := trim(coalesce(v_entry ->> 'itemCode', ''));
    v_qty := public._eng_num(v_entry, 'qty');
    if v_code = '' or v_qty <= 0 then
      raise exception 'INVALID_QTY';
    end if;
  end loop;

  perform public._assert_stock_period_open(v_month, 3);
  perform pg_advisory_xact_lock(hashtext('sheet_sync:eng:' || v_job.property_id::text));

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_job.property_id and store = 'eng' and period_month = v_month;

  if v_mode is null then
    perform public.open_web_stock_month('eng', v_month, 'Pembukaan otomatis bulan stok saat pemakaian WO Engineering');
  elsif v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  -- Gabungkan itemCode yang sama agar batas stok tidak bisa dilewati oleh entri ganda.
  for v_agg in
    select trim(e ->> 'itemCode') as item_code, sum(public._eng_num(e, 'qty')) as total_qty
    from jsonb_array_elements(p_entries) as e
    group by trim(e ->> 'itemCode')
    order by trim(e ->> 'itemCode')
  loop
    select item_name, unit, stock_akhir into v_item
    from public.sheet_hk_items
    where property_id = v_job.property_id and store = 'eng' and period_month = v_month and item_code = v_agg.item_code;
    if not found then
      raise exception 'ITEM_NOT_FOUND:%', v_agg.item_code;
    end if;
    if coalesce(v_item.stock_akhir, 0) < v_agg.total_qty then
      raise exception 'INSUFFICIENT_STOCK:%:%', v_item.item_name, coalesce(v_item.stock_akhir, 0);
    end if;

    v_movements := v_movements || jsonb_build_array(jsonb_build_object(
      'itemCode', v_agg.item_code, 'qtyIn', 0, 'qtyOut', v_agg.total_qty,
      'location', coalesce(v_job.department, 'OTHER'),
      'note', v_job.number
    ));
    insert into public.eng_stock_usage (property_id, job_id, item_code, item_name, unit, quantity, movement_date, created_by)
    values (v_job.property_id, v_job.id, v_agg.item_code, v_item.item_name, v_item.unit, v_agg.total_qty, v_today, v_user);
    v_names := array_append(v_names, v_item.item_name || ' ' || v_agg.total_qty::text || coalesce(' ' || v_item.unit, ''));
    v_count := v_count + 1;
  end loop;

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
  if p_version is null or p_version < 1 then
    raise exception 'JOB_CONFLICT';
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
    v_date := coalesce(nullif(trim(coalesce(p_payload ->> 'mrDate', '')), '')::date, public._eng_today());
  exception when others then
    raise exception 'INVALID_DATE';
  end;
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
  if v_job.status <> 'menunggu_acc_mr' then
    raise exception 'INVALID_STEP';
  end if;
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
  select id, spk_date into v_spk, v_spk_date from public.eng_spk where job_id = v_job.id;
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
    select coalesce(sum(round(quantity * unit_price)), 0) into v_total
    from public.eng_spk_lines
    where spk_id = v_spk;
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
    select v_id, v_job.property_id, l.line_no, l.scope, l.quantity, l.unit, l.unit_price
    from public.eng_spk_lines l
    where l.spk_id = v_spk;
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
  v_wo boolean := coalesce(p_can_create_wo, false);
  v_eng boolean := coalesce(p_can_engineer, false);
  v_view boolean := coalesce(p_can_view, false) or v_wo or v_eng;
begin
  if v_prop is null or coalesce((select role from public.profiles where id = auth.uid()), '') <> 'admin' then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if nullif(trim(coalesce(p_username, '')), '') is null or length(p_username) > 120 then
    raise exception 'INVALID_USERNAME';
  end if;
  insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
  values (v_prop, lower(trim(p_username)), v_wo, v_eng, v_view, now(), public._current_app_username())
  on conflict (property_id, username) do update
  set can_create_wo = excluded.can_create_wo,
      can_engineer = excluded.can_engineer,
      can_view = excluded.can_view,
      updated_at = now(),
      updated_by = excluded.updated_by;
end;
$$;

revoke all on function public._eng_valid_photo_path(text, public.eng_jobs) from public, anon, authenticated;
revoke all on function public._eng_set_status(public.eng_jobs, text, text) from public, anon, authenticated;

do $$
declare
  f text;
begin
  foreach f in array array[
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
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;
