-- 0124_hardening_data_pull_queue_and_search_path.sql
-- Audit & perkerasan atas migrasi 0122 dan 0123 (12 Des 2026):
-- 1. Antrean "Tarik Data Sekarang" (`data_pull_queue`):
--    - Tambah `lease_token` (fencing token) agar sesi yang melebihi batas lease 240 detik tidak pernah melepas kunci
--      milik sesi baru yang sudah mengambil alih antrean.
--    - Tambah `serving_queued`, `last_run_ok`, `last_error` agar bila putaran ulang (rerun) untuk akun yang mengantre
--      gagal di tengah jalan, `pending` dipulihkan menjadi `true` sehingga akun yang mengantre mencoba ulang sendiri
--      alih-alih mendapat pesan palsu bahwa datanya sudah terbaru.
--    - Aktifkan `FORCE ROW LEVEL SECURITY` pada `data_pull_queue` (selaras dengan `user_password_escrow` pada 0120).
-- 2. Perkerasan `set search_path = ''` pada `_is_data_sheets_only_user` (0122) dan `_stock_earliest_input_date` (0123),
--    serta turunkan batas akhir pembukaan Desember 2026 di `_stock_earliest_input_date` secara dinamis dari `p_grace`
--    agar identik dengan `earliestStockInputDate` di `src/lib/sheets/hk-web-input.ts` untuk setiap nilai `p_grace`.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Perkerasan tabel & RPC antrean Tarik Data Sekarang
-- ---------------------------------------------------------------------------

alter table public.data_pull_queue
  add column if not exists lease_token uuid,
  add column if not exists serving_queued boolean not null default false,
  add column if not exists last_run_ok boolean not null default true,
  add column if not exists last_error text;

alter table public.data_pull_queue enable row level security;
alter table public.data_pull_queue force row level security;
revoke all on table public.data_pull_queue from public, anon, authenticated;
grant select, insert, update, delete on table public.data_pull_queue to service_role;

create or replace function public.data_pull_begin(p_property uuid, p_username text, p_lease_seconds int default 240)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row public.data_pull_queue%rowtype;
  v_token uuid;
begin
  insert into public.data_pull_queue (property_id) values (p_property) on conflict (property_id) do nothing;
  select * into v_row from public.data_pull_queue where property_id = p_property for update;
  if v_row.running_since is null
     or v_row.running_since < now() - make_interval(secs => greatest(coalesce(p_lease_seconds, 240), 30)) then
    v_token := gen_random_uuid();
    update public.data_pull_queue
       set running_since = now(),
           running_by = p_username,
           lease_token = v_token,
           pending = false,
           pending_by = null,
           pending_since = null,
           serving_queued = false,
           updated_at = now()
     where property_id = p_property;
    return jsonb_build_object('state', 'started', 'lease_token', v_token);
  end if;
  update public.data_pull_queue
     set pending = true,
         pending_by = p_username,
         pending_since = coalesce(pending_since, now()),
         updated_at = now()
   where property_id = p_property;
  return jsonb_build_object('state', 'queued', 'running_by', v_row.running_by, 'running_since', v_row.running_since);
end;
$$;

-- Hapus tanda tangan 2-argumen lama sebelum mengganti dengan versi 5-argumen ber-default agar tidak terjadi ambiguitas
-- overload di PostgREST sekaligus tetap kompatibel mundur untuk pemanggil 2-argumen saat transisi deploy.
drop function if exists public.data_pull_finish(uuid, boolean);

create or replace function public.data_pull_finish(
  p_property uuid,
  p_allow_rerun boolean default true,
  p_lease_token uuid default null,
  p_succeeded boolean default true,
  p_error text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row public.data_pull_queue%rowtype;
  v_next_pending boolean;
  v_clean_error text := left(nullif(trim(coalesce(p_error, '')), ''), 300);
begin
  select * into v_row from public.data_pull_queue where property_id = p_property for update;
  if not found then
    return jsonb_build_object('state', 'done');
  end if;

  -- Fencing token: sesi lama yang lease-nya sudah diambil alih sesi baru tidak boleh melepas kunci aktif.
  if p_lease_token is not null and v_row.lease_token is distinct from p_lease_token then
    return jsonb_build_object('state', 'stale_lease');
  end if;

  if not coalesce(p_succeeded, true) then
    v_next_pending := v_row.pending or v_row.serving_queued;
    update public.data_pull_queue
       set running_since = null,
           running_by = null,
           lease_token = null,
           pending = v_next_pending,
           serving_queued = false,
           last_run_ok = false,
           last_error = v_clean_error,
           updated_at = now()
     where property_id = p_property;
    return jsonb_build_object('state', 'failed', 'pending', v_next_pending);
  end if;

  if v_row.pending and coalesce(p_allow_rerun, true) then
    update public.data_pull_queue
       set running_since = now(),
           running_by = coalesce(v_row.pending_by, v_row.running_by),
           pending = false,
           pending_by = null,
           pending_since = null,
           serving_queued = true,
           last_run_ok = true,
           last_error = null,
           updated_at = now()
     where property_id = p_property;
    return jsonb_build_object('state', 'rerun', 'running_by', coalesce(v_row.pending_by, v_row.running_by));
  end if;

  update public.data_pull_queue
     set running_since = null,
         running_by = null,
         lease_token = null,
         serving_queued = false,
         last_run_ok = true,
         last_error = null,
         last_finished_at = now(),
         updated_at = now()
   where property_id = p_property;
  return jsonb_build_object('state', 'done');
end;
$$;

revoke all on function public.data_pull_begin(uuid, text, int) from public, anon, authenticated;
grant execute on function public.data_pull_begin(uuid, text, int) to service_role;
revoke all on function public.data_pull_finish(uuid, boolean, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.data_pull_finish(uuid, boolean, uuid, boolean, text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Perkerasan search_path pada _is_data_sheets_only_user & _stock_earliest_input_date
-- ---------------------------------------------------------------------------

create or replace function public._is_data_sheets_only_user(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farhan', 'devita', 'gita', 'dian', 'rahadika', 'ajo', 'ridwan', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela');
$$;

revoke all on function public._is_data_sheets_only_user(text) from public, anon;
grant execute on function public._is_data_sheets_only_user(text) to authenticated, service_role;

create or replace function public._stock_earliest_input_date(p_today date, p_grace int)
returns date
language sql
immutable
set search_path = ''
as $$
  select case
    when p_today <= (date '2026-12-31' + greatest(coalesce(p_grace, 0), 0))
      then least(p_today - greatest(coalesce(p_grace, 0), 0), date '2026-12-01')
    else p_today - greatest(coalesce(p_grace, 0), 0)
  end;
$$;

revoke all on function public._stock_earliest_input_date(date, int) from public, anon, authenticated;
grant execute on function public._stock_earliest_input_date(date, int) to service_role;
