-- 0125_hardening_data_pull_queue_vhp_sync_and_search_path.sql
-- Audit & perkerasan lanjutan atas migrasi 0121 dan 0124 (12 Des 2026):
-- 1. `public.data_pull_queue`:
--    - Tambah kolom `last_vhp_sync jsonb` untuk menyimpan konteks dispatch VHP Cloud terakhir
--      (`state`, `runId`, `beforeRunId`, `beforeLastSyncedAt`) sehingga akun yang mengantre tetap melanjutkan
--      polling sampai run baru muncul dan selesai di GitHub Actions meski API GitHub terlambat mengindeks dispatch.
--    - `data_pull_begin` menetapkan `serving_queued = v_row.pending` (bukan selalu `false`) agar bila sesi yang
--      mengambil alih antrean tertunda ikut gagal, `data_pull_finish` tetap memulihkan `pending = true` sehingga
--      akun yang masih menunggu tidak menerima pesan sukses palsu.
--    - `data_pull_finish` menerima `p_vhp_sync jsonb default null` (kompatibel mundur untuk pemanggil 2 dan 5 argumen).
-- 2. Perkerasan `set search_path = ''` pada `public._can_edit_data_sheets(text)` (selaras dengan `_is_data_sheets_only_user`
--    dan `_stock_earliest_input_date` pada 0124).

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Kolom last_vhp_sync & pembaruan RPC data_pull_begin / data_pull_finish
-- ---------------------------------------------------------------------------

alter table public.data_pull_queue
  add column if not exists last_vhp_sync jsonb;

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
           serving_queued = v_row.pending,
           last_vhp_sync = null,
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

drop function if exists public.data_pull_finish(uuid, boolean);
drop function if exists public.data_pull_finish(uuid, boolean, uuid, boolean, text);

create or replace function public.data_pull_finish(
  p_property uuid,
  p_allow_rerun boolean default true,
  p_lease_token uuid default null,
  p_succeeded boolean default true,
  p_error text default null,
  p_vhp_sync jsonb default null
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
           last_vhp_sync = null,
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
           last_vhp_sync = p_vhp_sync,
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
         last_vhp_sync = p_vhp_sync,
         last_finished_at = now(),
         updated_at = now()
   where property_id = p_property;
  return jsonb_build_object('state', 'done');
end;
$$;

revoke all on function public.data_pull_begin(uuid, text, int) from public, anon, authenticated;
grant execute on function public.data_pull_begin(uuid, text, int) to service_role;
revoke all on function public.data_pull_finish(uuid, boolean, uuid, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.data_pull_finish(uuid, boolean, uuid, boolean, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Perkerasan search_path pada _can_edit_data_sheets (0121)
-- ---------------------------------------------------------------------------

create or replace function public._can_edit_data_sheets(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farras', 'demon', 'awi', 'trian');
$$;

revoke all on function public._can_edit_data_sheets(text) from public, anon;
grant execute on function public._can_edit_data_sheets(text) to authenticated, service_role;
