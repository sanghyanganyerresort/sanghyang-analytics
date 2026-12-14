-- 0128: Visibilitas WO sedivisi (rekan 1 departemen saling melihat di Riwayat WO & detail peminta)
--       serta hak lihat seluruh WO/RAB lintas departemen untuk akun Pak Trian (trian).
--
-- Keputusan pemilik 14 Des 2026:
-- 1. Staf dalam 1 divisi yang sama saling melihat WO buatan rekan sedivisinya di Riwayat WO:
--    - Kitchen: gita, dian
--    - Sunset Grill: rahadika, ajo, ridwan
--    - DBC: vino, fadli
--    - Bistro & Banquet: lantita, dewa
--    - Spa: meli, romi
--    - Engineering: farhan, devita (tetap juga melihat seluruh WO/RAB via eng_user_access)
--    Isolasi tetap ketat: hanya membaca eng_jobs (kind='wo') & eng_job_events (progres), tanpa dokumen/biaya
--    internal Engineering (MR, SPK, BAPP, rincian harga), dan lintas divisi tetap tertutup.
-- 2. Akun Pak Trian (trian) diberi can_view=true pada eng_user_access (can_create_wo=true, can_engineer=false)
--    supaya Pak Trian dan GM sama-sama bisa melihat seluruh WO lintas departemen (bukan hanya Engineering).
--    Akun awi, fadil, owner, direksi, farhan, dan devita tidak diubah hak Engineering-nya.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Grup divisi WO untuk saling melihat antar-rekan 1 departemen
-- ---------------------------------------------------------------------------

create or replace function public._wo_division_group(p_username text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case lower(trim(coalesce(p_username, '')))
    when 'gita' then 'kitchen'
    when 'dian' then 'kitchen'
    when 'rahadika' then 'sg'
    when 'ajo' then 'sg'
    when 'ridwan' then 'sg'
    when 'vino' then 'dbc'
    when 'fadli' then 'dbc'
    when 'lantita' then 'bistro_banquet'
    when 'dewa' then 'bistro_banquet'
    when 'meli' then 'spa'
    when 'romi' then 'spa'
    when 'farhan' then 'eng'
    when 'devita' then 'eng'
    else null
  end;
$$;

revoke all on function public._wo_division_group(text) from public;
grant execute on function public._wo_division_group(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Pemeriksa baca WO peminta (buatan sendiri atau rekan 1 divisi)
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
  return v_my_group is not null and v_my_group = public._wo_division_group(v_creator);
end;
$$;

revoke all on function public._can_read_requester_wo(text) from public;
grant execute on function public._can_read_requester_wo(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Perluas policy RLS peminta WO (eng_jobs & eng_job_events) ke rekan sedivisi
-- ---------------------------------------------------------------------------

drop policy if exists eng_jobs_read_own_wo on public.eng_jobs;
create policy eng_jobs_read_own_wo on public.eng_jobs for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and kind = 'wo'
    and public._can_read_requester_wo(created_by)
  );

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
        and public._can_read_requester_wo(j.created_by)
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Beri Pak Trian (trian) hak lihat seluruh WO/RAB lintas departemen
-- ---------------------------------------------------------------------------

insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
select p.id, 'trian', true, false, true, now(), 'migration:0128'
from public.properties p
on conflict (property_id, username) do update
set can_create_wo = true,
    can_view = true,
    updated_at = now(),
    updated_by = 'migration:0128';
