-- 0108_engineering_wo_lines_and_dept_other.sql
-- Keputusan pemilik (7 Des 2026):
-- 1. Pilihan departemen "Other" pada WO dan RAB membuka keterangan bagian/departemen (`department_other`, wajib saat OTHER).
-- 2. Work Order mendukung tabel rincian barang opsional (`eng_wo_lines`: Nama barang, Qty, Satuan, Unit price).

set local lock_timeout = '5s';

alter table public.eng_jobs
  add column if not exists department_other text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'eng_jobs_department_other_len'
  ) then
    alter table public.eng_jobs
      add constraint eng_jobs_department_other_len
      check (department_other is null or length(trim(department_other)) <= 120);
  end if;
end;
$$;

create table if not exists public.eng_wo_lines (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.eng_jobs(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  line_no int not null check (line_no >= 1),
  description text not null check (length(trim(description)) between 1 and 200),
  quantity numeric(12, 3) not null check (quantity > 0),
  unit text not null check (length(trim(unit)) between 1 and 30),
  unit_price numeric(14, 2) not null default 0 check (unit_price >= 0),
  unique (job_id, line_no)
);

create index if not exists eng_wo_lines_job_idx on public.eng_wo_lines (job_id);

alter table public.eng_wo_lines enable row level security;
revoke all on table public.eng_wo_lines from anon, authenticated;
grant select on table public.eng_wo_lines to authenticated;

drop policy if exists eng_wo_lines_read on public.eng_wo_lines;
create policy eng_wo_lines_read on public.eng_wo_lines for select to authenticated
  using (property_id = (select public.auth_property_id()) and (select public._eng_access('view')));

drop trigger if exists trg_block_readonly_write on public.eng_wo_lines;
create trigger trg_block_readonly_write
  before insert or update or delete on public.eng_wo_lines
  for each statement execute function public._block_readonly_user_write();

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
