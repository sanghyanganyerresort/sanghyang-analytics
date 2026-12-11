-- 0119_eng_wo_all_accounts.sql
-- Keputusan pemilik (10 Des 2026):
-- 1. Semua akun aplikasi KECUALI akun baca-saja (gm, owner/direksi) boleh membuat permintaan Work Order.
--    `_eng_access('create_wo')` kini benar untuk setiap akun non-baca-saja yang punya properti; centang
--    `can_create_wo` di `eng_user_access` tidak lagi menentukan hak Buat WO. Hak lain ('engineer', 'view')
--    tetap persis seperti 0107.
-- 2. Peminta yang tidak punya hak lihat Engineering tetap bisa melihat WO buatannya sendiri ("Riwayat WO" dan
--    halaman detail WO): policy SELECT tambahan pada `eng_jobs` dan riwayat tahapnya (`eng_job_events`), terbatas ke
--    WO milik properti sendiri dengan `created_by` = akun ini (pemilik, 11 Des 2026).
-- 3. "Tgl Terima": kolom `eng_jobs.received_at` diisi saat Engineering menekan "Terima WO" (`eng_receive_job`).
--    WO lama yang sudah diterima diisi dari riwayat `eng_job_events` (tahap 'diterima' paling awal).
-- 4. (Bagian 6, pemilik 11 Des 2026) WO diterima tidak lagi bisa langsung "dikerjakan" tanpa stok, MR, SPK, atau alasan
--    "Tidak perlu barang" (`eng_start_without_material`, kolom `eng_jobs.no_material_reason`); `eng_create_bapp` mewajibkan
--    salah satu catatan itu untuk WO dan menambahkan baris barang (`materialLines`) di belakang baris SPK.
-- Catatan: `_eng_set_status` sengaja tidak didefinisikan ulang. Definisi terakhirnya (0102) sudah hanya menerima
-- `_eng_access('engineer')`, dan semua pemanggilnya (eng_receive_job, eng_start_work, eng_use_stock, eng_create_mr,
-- eng_mr_approved, eng_mr_arrived, eng_create_spk, eng_create_bapp) juga mewajibkan 'engineer', jadi meluasnya
-- 'create_wo' di sini tidak membuka jalan bagi peminta untuk mengubah tahap WO.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Hak akses: Buat WO untuk semua akun non-baca-saja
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
  if public._is_readonly_user(v_username) then
    return p_flag = 'view';
  end if;
  -- Permintaan WO terbuka untuk setiap akun aplikasi yang masuk (pemilik, 10 Des 2026); langkah Engineering
  -- dan hak lihat semua WO/RAB tetap mengikuti eng_user_access di bawah.
  if p_flag = 'create_wo' then
    return auth.uid() is not null and coalesce(v_username, '') <> '';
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
    when 'engineer' then v_row.can_engineer
    when 'view' then v_row.can_view or v_row.can_create_wo or v_row.can_engineer
    else false
  end;
end;
$$;

revoke all on function public._eng_access(text) from public;
grant execute on function public._eng_access(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Tgl Terima WO
-- ---------------------------------------------------------------------------

alter table public.eng_jobs
  add column if not exists received_at timestamptz;

update public.eng_jobs j
set received_at = e.first_received
from (
  select job_id, min(created_at) as first_received
  from public.eng_job_events
  where to_status = 'diterima'
  group by job_id
) e
where e.job_id = j.id
  and j.kind = 'wo'
  and j.received_at is null;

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
  update public.eng_jobs
  set received_at = now()
  where id = v_job.id and property_id = v_job.property_id;
end;
$$;

revoke all on function public.eng_receive_job(uuid, int) from public, anon;
grant execute on function public.eng_receive_job(uuid, int) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Riwayat WO: peminta selalu bisa membaca WO buatannya sendiri beserta riwayat tahapnya
-- ---------------------------------------------------------------------------

-- Policy SELECT kedua (permisif, digabung OR dengan eng_jobs_read): hanya baris WO properti sendiri yang
-- dibuat akun ini. Riwayat tahap ikut terbuka lewat policy di bawahnya; tabel turunan lain (rincian barang, MR, SPK,
-- BAPP, pemakaian stok) tetap hanya untuk akun berhak lihat Engineering, karena memuat harga.
drop policy if exists eng_jobs_read_own_wo on public.eng_jobs;
create policy eng_jobs_read_own_wo on public.eng_jobs for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and kind = 'wo'
    and created_by = (select public._current_app_username())
  );

-- Riwayat tahap WO milik sendiri untuk halaman detail peminta. Subkueri ke eng_jobs berjalan di bawah RLS eng_jobs,
-- tetapi syaratnya ditulis lengkap di sini supaya policy ini tidak bergantung pada policy lain.
drop policy if exists eng_job_events_read_own_wo on public.eng_job_events;
create policy eng_job_events_read_own_wo on public.eng_job_events for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and exists (
      select 1
      from public.eng_jobs j
      where j.id = eng_job_events.job_id
        and j.property_id = eng_job_events.property_id
        and j.kind = 'wo'
        and j.created_by = (select public._current_app_username())
    )
  );

create index if not exists idx_eng_jobs_property_creator
  on public.eng_jobs (property_id, created_by, created_at desc);

-- =====================================================================
-- 5. Batas hari WO Normal bisa dipilih peminta (1-14 hari, bawaan 3). Disalin dari 0108; hanya baris
--    v_due dan variabel v_normal_days yang berubah.
-- =====================================================================
create or replace function public.eng_create_job(p_kind text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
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
    -- Normal: pemilik memilih batas hari (1-14); tanpa pilihan tetap 3 hari seperti sebelumnya (pemilik, 11 Des 2026).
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

-- =====================================================================
-- 6. WO tanpa jalan pintas (pemilik, 11 Des 2026).
--    Sebelumnya WO 'diterima' bisa langsung 'dikerjakan' lewat eng_start_work (sendiri atau vendor) tanpa stok, MR,
--    maupun SPK, lalu langsung BAPP. Sekarang WO diterima pindah ke dikerjakan hanya lewat:
--      a. pakai stok gudang (eng_use_stock, executor 'sendiri'),
--      b. MR yang barangnya datang (eng_mr_arrived, executor 'sendiri'),
--      c. SPK vendor (eng_create_spk, executor 'vendor'),
--      d. "Tidak perlu barang: langsung dikerjakan" dengan alasan tertulis (eng_start_without_material di bawah).
--    BAPP WO mensyaratkan salah satu catatan itu. Alasan disimpan di kolom eng_jobs.no_material_reason supaya syarat
--    BAPP tidak bergantung pada teks riwayat, dan tetap ditulis di eng_job_events agar terbaca di riwayat WO.
-- =====================================================================

alter table public.eng_jobs
  add column if not exists no_material_reason text;

alter table public.eng_jobs
  drop constraint if exists eng_jobs_no_material_reason_len;
alter table public.eng_jobs
  add constraint eng_jobs_no_material_reason_len
  check (no_material_reason is null or char_length(no_material_reason) between 3 and 300);

-- WO diterima -> dikerjakan oleh tim sendiri tanpa barang, dengan alasan 3-300 huruf. Juga dipakai untuk WO lama yang
-- terlanjur 'dikerjakan' lewat jalan pintas tanpa catatan apa pun, supaya pekerjaannya bisa ditutup dengan BAPP
-- (status tidak berubah, hanya alasan dan pelaksana 'sendiri' yang dicatat).
create or replace function public.eng_start_without_material(p_job uuid, p_version int, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.eng_jobs%rowtype;
  -- Spasi apa pun (termasuk baris baru dan tab di ujung) dirapikan dulu, baru dipangkas, sama dengan normalizeNoMaterialReason.
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  v_user text := coalesce(public._current_app_username(), 'sistem');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  if p_version is null or p_version < 1 then
    raise exception 'JOB_CONFLICT';
  end if;
  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'REASON_REQUIRED';
  end if;
  if char_length(v_reason) > 300 then
    raise exception 'REASON_TOO_LONG';
  end if;
  v_job := public._eng_lock_job(p_job, p_version);
  if v_job.kind <> 'wo' then
    raise exception 'INVALID_STEP';
  end if;
  if exists (select 1 from public.eng_spk where job_id = v_job.id) then
    raise exception 'SPK_EXISTS';
  end if;

  if v_job.status = 'diterima' then
    update public.eng_jobs
    set executor = 'sendiri', no_material_reason = v_reason
    where id = v_job.id and property_id = v_job.property_id;
    perform public._eng_set_status(v_job, 'dikerjakan', 'Dikerjakan tanpa barang: ' || v_reason);
    return;
  end if;

  if v_job.status = 'dikerjakan'
    and v_job.no_material_reason is null
    and not exists (select 1 from public.eng_stock_usage where job_id = v_job.id)
    and not exists (select 1 from public.eng_material_requests where job_id = v_job.id) then
    update public.eng_jobs
    set executor = 'sendiri', no_material_reason = v_reason, updated_at = now(), version = version + 1
    where id = v_job.id and property_id = v_job.property_id;
    insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
    values (v_job.property_id, v_job.id, v_job.status, v_job.status, left('Dikerjakan tanpa barang: ' || v_reason, 500), v_user);
    return;
  end if;

  raise exception 'INVALID_STEP';
end;
$$;

revoke all on function public.eng_start_without_material(uuid, int, text) from public, anon;
grant execute on function public.eng_start_without_material(uuid, int, text) to authenticated;

-- Disalin dari 0102. Jalan pintas 'diterima' -> 'dikerjakan' (sendiri atau vendor tanpa SPK) ditolak dengan
-- NEEDS_MATERIAL_OR_REASON. Yang tersisa hanya pengembalian WO/RAB lama berpelaksana vendor tanpa SPK ke tim sendiri;
-- arah sebaliknya (sendiri -> vendor tanpa SPK) dihapus karena jalur vendor kini selalu lewat SPK.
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
    raise exception 'NEEDS_MATERIAL_OR_REASON';
  end if;

  if v_job.status = 'dikerjakan' and not v_has_spk and v_job.executor = 'vendor' and p_executor = 'sendiri' then
    update public.eng_jobs
    set executor = p_executor, updated_at = now(), version = version + 1
    where id = v_job.id;
    insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
    values (v_job.property_id, v_job.id, v_job.status, v_job.status, 'Pelaksana diubah menjadi dikerjakan sendiri', v_user);
    return;
  end if;

  raise exception 'INVALID_STEP';
end;
$$;

revoke all on function public.eng_start_work(uuid, int, text) from public, anon;
grant execute on function public.eng_start_work(uuid, int, text) to authenticated;

-- Asal baris BAPP (pemilik, 11 Des 2026): 'spk' = rincian pekerjaan (baris SPK, atau baris yang diisi Engineering pada
-- pekerjaan tanpa SPK); 'material' = barang dari hotel (gudang Engineering dan MR yang datang) pada BAPP ber-SPK.
-- PPh 23 dan jumlah yang dibayarkan ke vendor hanya dihitung dari baris 'spk', karena barang hotel tidak dibayar ke vendor.
-- Baris lama tetap 'spk' lewat nilai bawaan.
alter table public.eng_bapp_lines
  add column if not exists source text not null default 'spk';
alter table public.eng_bapp_lines
  drop constraint if exists eng_bapp_lines_source_check;
alter table public.eng_bapp_lines
  add constraint eng_bapp_lines_source_check check (source in ('spk', 'material'));

-- Disalin dari 0109 (definisi terakhir eng_create_bapp). Dua perubahan (pemilik, 11 Des 2026):
--  1. WO tanpa SPK, tanpa pemakaian stok, tanpa MR yang barangnya datang, dan tanpa alasan tanpa barang ditolak
--     (NEEDS_MATERIAL_OR_REASON), supaya BAPP hanya terbit untuk pekerjaan yang dokumennya lengkap.
--  2. Pekerjaan ber-SPK: baris SPK disalin seperti sebelumnya, lalu barang hotel ditambahkan sesudahnya sebagai baris
--     'material'. Uraian, jumlah, dan satuan disusun di sini dari eng_stock_usage (digabung per kode barang) dan
--     eng_mr_lines milik MR yang barangnya datang; formulir hanya mengirim materialPrices = [{key, unitPrice}] dengan key
--     'mr:<id baris MR>' atau 'stock:<kode barang>'. Daftar harga harus tepat sama dengan daftar barang (tidak kurang,
--     tidak ada kunci asing atau ganda), supaya isi BAPP tidak bisa diubah dari formulir. Syarat PPh 23 > 0 hanya dari SPK.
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
  v_spk_line_count int := 0;
  v_prices jsonb := '{}'::jsonb;
  v_price_count int := 0;
  v_material jsonb := '[]'::jsonb;
  v_mat record;
  v_key text;
  v_price numeric;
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
  -- WO baru boleh BAPP bila ada catatan pekerjaannya: SPK, pemakaian stok gudang, MR yang barangnya datang, atau alasan
  -- "Tidak perlu barang" (pemilik, 11 Des 2026). RAB selalu masuk ke dikerjakan lewat MR atau SPK, jadi tidak diperiksa.
  if v_job.kind = 'wo'
    and v_spk is null
    and v_job.no_material_reason is null
    and not exists (select 1 from public.eng_stock_usage where job_id = v_job.id)
    and not exists (select 1 from public.eng_material_requests where job_id = v_job.id and status = 'barang_datang') then
    raise exception 'NEEDS_MATERIAL_OR_REASON';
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
    -- v_total = jasa vendor saja: dasar PPh 23 dan jumlah yang dibayarkan ke vendor.
    select coalesce(sum(round(l.quantity * l.unit_price)), 0), count(*)
    into v_total, v_spk_line_count
    from public.eng_spk_lines l
    join public.eng_spk s on s.id = l.spk_id
    where s.job_id = v_job.id;
    -- Harga barang hotel dari formulir; `lines` dan materialLines lama diabaikan bila ada SPK.
    if p_payload -> 'materialPrices' is not null and jsonb_typeof(p_payload -> 'materialPrices') <> 'null' then
      if jsonb_typeof(p_payload -> 'materialPrices') <> 'array' then
        raise exception 'MATERIAL_LIST_CHANGED';
      end if;
      if jsonb_array_length(p_payload -> 'materialPrices') > 100 then
        raise exception 'TOO_MANY_LINES';
      end if;
      for v_line in select value from jsonb_array_elements(p_payload -> 'materialPrices')
      loop
        v_key := case when jsonb_typeof(v_line -> 'key') = 'string' then v_line ->> 'key' end;
        if v_key is null or v_key = '' or v_prices ? v_key then
          raise exception 'MATERIAL_LIST_CHANGED';
        end if;
        v_prices := v_prices || jsonb_build_object(v_key, public._eng_num(v_line, 'unitPrice'));
      end loop;
    end if;
    select count(*) into v_price_count from jsonb_object_keys(v_prices);

    -- Urutan sama dengan bappMaterialLines (model.ts): baris MR per MR lalu per nomor baris, kemudian barang gudang per
    -- kode, urut pemakaian pertama. Nomor baris melanjutkan baris SPK, jadi pesan galat menunjuk baris yang tercetak.
    v_no := v_spk_line_count;
    for v_mat in
      select m.key, m.scope, m.quantity, m.unit
      from (
        select
          'mr:' || l.id::text as key,
          left(btrim(l.description), 200) as scope,
          l.quantity,
          left(btrim(l.unit), 30) as unit,
          1 as grp,
          r.created_at as ord_at,
          r.id::text as ord_id,
          l.line_no as ord_no
        from public.eng_mr_lines l
        join public.eng_material_requests r on r.id = l.mr_id
        where r.job_id = v_job.id and r.status = 'barang_datang'
        union all
        select
          'stock:' || u.item_code,
          left(coalesce(nullif(btrim((array_agg(u.item_name order by u.created_at, u.id))[1]), ''), u.item_code), 200),
          sum(u.quantity),
          -- Satuan kosong di stok gudang ditulis 'Pcs', sama dengan buildBappSuggestedLines.
          left(coalesce((array_agg(btrim(u.unit) order by u.created_at, u.id) filter (where nullif(btrim(u.unit), '') is not null))[1], 'Pcs'), 30),
          2,
          min(u.created_at),
          u.item_code,
          0
        from public.eng_stock_usage u
        where u.job_id = v_job.id
        group by u.item_code
      ) m
      order by m.grp, m.ord_at, m.ord_id, m.ord_no
    loop
      v_no := v_no + 1;
      if not (v_prices ? v_mat.key) then
        raise exception 'MATERIAL_PRICE_MISSING:%', v_no;
      end if;
      v_price := (v_prices ->> v_mat.key)::numeric;
      if v_price < 0 then
        raise exception 'LINE_NEGATIVE:%', v_no;
      end if;
      v_material := v_material || jsonb_build_array(jsonb_build_object(
        'lineNo', v_no, 'scope', v_mat.scope, 'quantity', v_mat.quantity, 'unit', v_mat.unit, 'unitPrice', v_price
      ));
    end loop;
    -- Kunci yang tidak cocok dengan barang mana pun: daftar barang berubah sejak formulir dibuka.
    if jsonb_array_length(v_material) <> v_price_count then
      raise exception 'MATERIAL_LIST_CHANGED';
    end if;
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
    insert into public.eng_bapp_lines (bapp_id, property_id, line_no, scope, quantity, unit, unit_price, source)
    select
      v_id,
      v_job.property_id,
      row_number() over (order by s.created_at asc, s.id asc, l.line_no asc),
      l.scope,
      l.quantity,
      l.unit,
      l.unit_price,
      'spk'
    from public.eng_spk_lines l
    join public.eng_spk s on s.id = l.spk_id
    where s.job_id = v_job.id;
    insert into public.eng_bapp_lines (bapp_id, property_id, line_no, scope, quantity, unit, unit_price, source)
    select
      v_id,
      v_job.property_id,
      (e ->> 'lineNo')::int,
      e ->> 'scope',
      (e ->> 'quantity')::numeric,
      e ->> 'unit',
      (e ->> 'unitPrice')::numeric,
      'material'
    from jsonb_array_elements(v_material) e;
  elsif p_payload -> 'lines' is not null then
    -- Tanpa SPK tidak ada vendor; baris yang diisi Engineering tetap 'spk' (rincian pekerjaan) seperti sebelumnya.
    for v_line in select value from jsonb_array_elements(p_payload -> 'lines')
    loop
      v_no := v_no + 1;
      insert into public.eng_bapp_lines (bapp_id, property_id, line_no, scope, quantity, unit, unit_price, source)
      values (
        v_id, v_job.property_id, v_no,
        public._eng_text(v_line, 'scope', 200),
        public._eng_num(v_line, 'quantity'),
        public._eng_text(v_line, 'unit', 30),
        public._eng_num(v_line, 'unitPrice'),
        'spk'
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

revoke all on function public.eng_create_bapp(uuid, int, jsonb) from public, anon;
grant execute on function public.eng_create_bapp(uuid, int, jsonb) to authenticated;
