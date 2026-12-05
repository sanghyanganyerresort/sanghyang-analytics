-- BAPP mengikuti formulir kertas Sanghyang (contoh "BAPP Pembuatan Grill SG", 30 Okt 2026; keputusan pemilik 5 Des 2026):
-- 1. Rincian biaya per baris. Bila pekerjaan punya SPK, baris disalin dari SPK saat BAPP dibuat (tidak diketik ulang);
--    tanpa SPK (tim sendiri), Engineering mengisi barisnya sendiri dan boleh kosong untuk pekerjaan tanpa biaya.
-- 2. Centang PPh 23 (2%): dicentang = dipotong dari total, tidak dicentang = tanpa potongan.
-- 3. Tiga penanda tangan dengan jabatan: Dibuat oleh, Mengetahui, dan manager departemen peminta.

set local lock_timeout = '5s';

alter table public.eng_bapp
  add column if not exists pph23 boolean not null default false,
  add column if not exists maker_name text check (maker_name is null or length(maker_name) <= 120),
  add column if not exists maker_title text check (maker_title is null or length(maker_title) <= 80),
  add column if not exists checker_name text check (checker_name is null or length(checker_name) <= 120),
  add column if not exists checker_title text check (checker_title is null or length(checker_title) <= 80),
  add column if not exists manager_name text check (manager_name is null or length(manager_name) <= 120),
  add column if not exists manager_title text check (manager_title is null or length(manager_title) <= 80);

create table if not exists public.eng_bapp_lines (
  id uuid primary key default gen_random_uuid(),
  bapp_id uuid not null references public.eng_bapp(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  line_no int not null check (line_no > 0),
  scope text not null check (length(trim(scope)) between 1 and 200),
  quantity numeric not null check (quantity > 0),
  unit text not null check (length(trim(unit)) between 1 and 30),
  unit_price numeric not null check (unit_price >= 0),
  unique (bapp_id, line_no)
);

create index if not exists idx_eng_bapp_lines_bapp on public.eng_bapp_lines (bapp_id);

-- Sama dengan tabel eng_* lain (0098): baca bila berhak melihat Engineering, tulis hanya lewat fungsi.
alter table public.eng_bapp_lines enable row level security;
revoke all on public.eng_bapp_lines from anon, authenticated;
grant select on public.eng_bapp_lines to authenticated;
drop policy if exists eng_bapp_lines_read on public.eng_bapp_lines;
create policy eng_bapp_lines_read on public.eng_bapp_lines for select to authenticated
  using (property_id = (select public.auth_property_id()) and (select public._eng_access('view')));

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
  v_line jsonb;
  v_no int := 0;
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
  if v_spk is null and p_payload -> 'lines' is not null then
    if jsonb_typeof(p_payload -> 'lines') <> 'array' then
      raise exception 'LINES_REQUIRED';
    end if;
    if jsonb_array_length(p_payload -> 'lines') > 100 then
      raise exception 'TOO_MANY_LINES';
    end if;
  end if;

  v_number := public._eng_next_number(v_job.property_id, 'BAPP');
  insert into public.eng_bapp (
    property_id, job_id, number, completed_date, work_done, executor, spk_id, worker_name, requester_signer,
    engineering_signer, photo_before_path, photo_after_path, created_by,
    pph23, maker_name, maker_title, checker_name, checker_title, manager_name, manager_title
  ) values (
    v_job.property_id, v_job.id, v_number, v_date,
    public._eng_text(p_payload, 'workDone', 2000),
    coalesce(v_job.executor, 'sendiri'),
    v_spk,
    public._eng_text(p_payload, 'workerName', 120),
    -- Kolom lama tetap terisi supaya tampilan dan cetakan BAPP sebelum 0101 tidak berubah arti.
    public._eng_text(p_payload, 'managerName', 120),
    public._eng_text(p_payload, 'makerName', 120),
    public._eng_text(p_payload, 'photoBeforePath', 300),
    public._eng_text(p_payload, 'photoAfterPath', 300),
    v_user,
    coalesce(p_payload -> 'pph23' = 'true'::jsonb, false),
    public._eng_text(p_payload, 'makerName', 120),
    public._eng_text(p_payload, 'makerTitle', 80),
    public._eng_text(p_payload, 'checkerName', 120),
    public._eng_text(p_payload, 'checkerTitle', 80),
    public._eng_text(p_payload, 'managerName', 120),
    public._eng_text(p_payload, 'managerTitle', 80)
  )
  returning id into v_id;

  if v_spk is not null then
    -- Rincian mengikuti SPK apa adanya; baris kiriman dari layar diabaikan supaya angka BAPP tidak bisa berbeda dari SPK.
    insert into public.eng_bapp_lines (bapp_id, property_id, line_no, scope, quantity, unit, unit_price)
    select v_id, v_job.property_id, l.line_no, l.scope, l.quantity, l.unit, l.unit_price
    from public.eng_spk_lines l
    where l.spk_id = v_spk;
  elsif p_payload -> 'lines' is not null then
    for v_line in select value from jsonb_array_elements(p_payload -> 'lines')
    loop
      v_no := v_no + 1;
      if public._eng_text(v_line, 'scope', 200) is null or public._eng_text(v_line, 'unit', 30) is null then
        raise exception 'LINE_INCOMPLETE:%', v_no;
      end if;
      if public._eng_num(v_line, 'quantity') <= 0 or public._eng_num(v_line, 'unitPrice') < 0 then
        raise exception 'LINE_NEGATIVE:%', v_no;
      end if;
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

  perform public._eng_set_status(v_job, 'selesai', 'BAPP ' || v_number || ' dibuat, pekerjaan selesai');
  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

revoke all on function public.eng_create_bapp(uuid, int, jsonb) from public, anon;
grant execute on function public.eng_create_bapp(uuid, int, jsonb) to authenticated;
