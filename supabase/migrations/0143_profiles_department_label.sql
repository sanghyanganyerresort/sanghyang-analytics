-- 0143_profiles_department_label.sql
-- Permintaan pemilik (30 Des 2026):
-- 1. Menyimpan kolom resmi `department` pada `public.profiles` agar setiap akun (termasuk akun baru
--    di masa depan) memiliki sumber kebenaran departemen/peran di database (mis. `amy` = 'Cost Control',
--    `supomo` = 'D''Bar', `vino`/`fadli` = 'DBC', `farras`/`demon` = 'Developer / IT').
-- 2. Menyediakan helper `public._canonical_app_username(p_email text)` (menolak akun bayangan
--    `demon@sanghyang-analytics.local`, email ganda-'@', UUID, dan akun pensiun) serta
--    `public._default_department_label(p_username text)` yang sinkron 1:1 dengan `STAFF_ACCESS.departmentLabel`
--    di `src/lib/auth/capabilities.ts` (diuji `staff-access-parity.test.ts`).
-- 3. Mengisi ulang (`backfill`) secara idempoten seluruh baris `public.profiles` yang masih kosong
--    serta memperbarui trigger `handle_new_auth_user()` agar akun baru terisi otomatis.
-- 4. Memperkeras `public.profiles` terhadap eskalasi hak lewat trigger BEFORE UPDATE agar sesi
--    `authenticated`/`anon` tidak dapat mengubah kolom `role`, `active`, `property_id`, atau `department`.
-- 5. Menyediakan RPC baca-saja `public.list_property_user_departments(p_property_id uuid)` khusus
--    `service_role` untuk membaca peta `(username, department)` (mempertahankan historis akun nonaktif
--    sambil memprioritaskan akun aktif) tanpa melonggarkan RLS `profiles_select_self`.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Tambah kolom nullable `department` + constraint panjang secara aman (NOT VALID -> VALIDATE)
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists department text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_department_len_check'
  ) then
    alter table public.profiles
      add constraint profiles_department_len_check
      check (department is null or (length(trim(department)) > 0 and length(trim(department)) <= 80))
      not valid;
  end if;
end;
$$;

alter table public.profiles
  validate constraint profiles_department_len_check;

-- ---------------------------------------------------------------------------
-- 2. Helper kanonisasi email akun aplikasi (selaras `isAppAccount` di username.ts)
-- ---------------------------------------------------------------------------

create or replace function public._canonical_app_username(p_email text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_suffix constant text := '@sanghyang-analytics.local';
  v_local text;
begin
  if v_email = 'demon@gmail.com' then
    return 'demon';
  end if;
  -- Tolak akun bayangan `demon@sanghyang-analytics.local` agar tidak menabrak akun kanonik `demon@gmail.com`.
  if v_email = 'demon@sanghyang-analytics.local' then
    return null;
  end if;
  if length(v_email) <= length(v_suffix) or right(v_email, length(v_suffix)) <> v_suffix then
    return null;
  end if;
  v_local := left(v_email, length(v_email) - length(v_suffix));
  if v_local = ''
     or position('@' in v_local) > 0
     or v_local ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or v_local in ('owner', 'kukuh') then
    return null;
  end if;
  return v_local;
end;
$$;

revoke all on function public._canonical_app_username(text) from public, anon;
grant execute on function public._canonical_app_username(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Helper pemetaan departemen/peran bawaan per username (sinkron 1:1 dengan STAFF_ACCESS)
-- ---------------------------------------------------------------------------

create or replace function public._default_department_label(p_username text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_u text := lower(trim(coalesce(p_username, '')));
begin
  if v_u = ''
     or position('@' in v_u) > 0
     or v_u ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or v_u in ('owner', 'kukuh') then
    return null;
  end if;

  case v_u
    when 'farras' then return 'Developer / IT';
    when 'demon' then return 'Developer / IT';
    when 'awi' then return 'Manajemen Operasional';
    when 'trian' then return 'Manajemen Operasional';
    when 'hera' then return 'Manajemen Operasional';
    when 'amy' then return 'Cost Control';
    when 'fadil' then return 'Marketing';
    when 'farhan' then return 'Engineering';
    when 'devita' then return 'Housekeeping (HK), Laundry & Engineering';
    when 'gita' then return 'Main Kitchen';
    when 'dian' then return 'Main Kitchen';
    when 'rahadika' then return 'Sunset Grill';
    when 'ajo' then return 'Sunset Grill';
    when 'ridwan' then return 'Sunset Grill';
    when 'supomo' then return 'D''Bar';
    when 'vino' then return 'DBC';
    when 'fadli' then return 'DBC';
    when 'lantita' then return 'Bistro & Banquet';
    when 'dewa' then return 'Bistro & Banquet';
    when 'yudi' then return 'Main Store';
    when 'meli' then return 'SPA';
    when 'romi' then return 'SPA';
    when 'andri' then return 'Security';
    when 'fo' then return 'Front Office';
    when 'liani' then return 'HRD';
    when 'friska' then return 'Admin & General';
    when 'fela' then return 'Sales, Sport & Souvenir';
    when 'gm' then return 'General Manager (GM)';
    when 'direksi' then return 'Direksi';
    else return null;
  end case;
end;
$$;

revoke all on function public._default_department_label(text) from public, anon;
grant execute on function public._default_department_label(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Backfill idempoten untuk profil yang belum memiliki nilai `department`
-- ---------------------------------------------------------------------------

update public.profiles p
set department = public._default_department_label(public._canonical_app_username(u.email))
from auth.users u
where p.id = u.id
  and (p.department is null or trim(p.department) = '')
  and public._default_department_label(public._canonical_app_username(u.email)) is not null;

-- ---------------------------------------------------------------------------
-- 5. Perbarui trigger `handle_new_auth_user` agar akun baru otomatis terisi departemen bawaan
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_property_id uuid;
  v_username text;
  v_department text := null;
begin
  select id into v_property_id from public.properties order by created_at limit 1;
  if v_property_id is null then
    return new;
  end if;

  v_username := public._canonical_app_username(new.email);
  if v_username is not null then
    v_department := public._default_department_label(v_username);
  end if;

  insert into public.profiles (id, property_id, role, active, department)
  values (new.id, v_property_id, 'staff', true, v_department)
  on conflict (id) do nothing;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Lindungi kolom istimewa `public.profiles` dari perubahan mandiri via JWT `authenticated`
-- ---------------------------------------------------------------------------

create or replace function public._protect_profile_privileged_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.role is distinct from old.role
       or new.active is distinct from old.active
       or new.property_id is distinct from old.property_id
       or new.department is distinct from old.department then
      raise exception 'Kolom role, active, property_id, dan department pada profiles hanya dapat diubah oleh administrator sistem.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public._protect_profile_privileged_columns() from public, anon, authenticated;

drop trigger if exists trg_protect_profile_privileged_columns on public.profiles;
create trigger trg_protect_profile_privileged_columns
  before update on public.profiles
  for each row execute function public._protect_profile_privileged_columns();

-- ---------------------------------------------------------------------------
-- 7. RPC baca-saja khusus `service_role` untuk membaca (username, department) per properti
--    tanpa melonggarkan RLS `profiles_select_self` maupun mengekspos email/UUID ke klien.
--    Mempertahankan departemen transaksi historis bagi akun nonaktif, sambil memprioritaskan
--    akun aktif (`active desc`) bila terjadi bentrokan username.
-- ---------------------------------------------------------------------------

create or replace function public.list_property_user_departments(p_property_id uuid)
returns table (
  username text,
  department text
)
language sql
stable
security definer
set search_path = ''
as $$
  with mapped as (
    select
      public._canonical_app_username(u.email) as uname,
      trim(coalesce(p.department, '')) as dept,
      p.active,
      p.updated_at
    from public.profiles p
    join auth.users u on u.id = p.id
    where p_property_id is not null
      and p.property_id = p_property_id
  )
  select distinct on (m.uname)
    m.uname as username,
    m.dept as department
  from mapped m
  where m.uname is not null
    and m.dept <> ''
  order by m.uname, m.active desc, m.updated_at desc;
$$;

revoke all on function public.list_property_user_departments(uuid) from public, anon, authenticated;
grant execute on function public.list_property_user_departments(uuid) to service_role;

notify pgrst, 'reload schema';
