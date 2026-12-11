-- 0121_staff_store_access.sql
-- Keputusan pemilik (11 Des 2026): peta akses akun staf. Sumber kebenarannya `STAFF_ACCESS` di
-- src/lib/auth/capabilities.ts; `src/lib/auth/staff-access-parity.test.ts` membaca berkas ini dan menolak bila
-- daftar di bawah berbeda dengan peta TypeScript.
-- 1. `_can_access_data_sheet_store`: gudang Daily Inventory per akun. Developer (demon, farras) dan akun "all in"
--    (awi, trian) membuka semua gudang termasuk DML; fadil (Marketing saja) tidak membuka gudang apa pun; akun
--    Engineering dan departemen hanya gudangnya sendiri. Akun lain tetap seperti 0111 (semua gudang termasuk DML).
-- 2. `_is_data_sheets_only_user`: akun Engineering dan departemen berstatus tampilan sederhana seperti devita, jadi
--    tabel operasional non-gudang (0094, 0103, 0114, 0117) tertutup juga bagi mereka.
-- 3. `_can_edit_data_sheets`: awi ikut boleh mengubah/menghapus data tersimpan, sama dengan trian, demon, farras.
-- 4. `_eng_access('create_wo')`: fadil tidak boleh membuat WO. Selain baris itu definisinya sama persis dengan 0119.
-- 5. `eng_user_access`: farhan mendapat Buat WO, langkah Engineering, dan lihat semua WO di setiap properti.
--    Baris devita tidak diubah (tetap seperti 0105).
-- GM, Direksi/owner tetap baca-saja lewat `_is_readonly_user` (0113) yang tidak disentuh di sini.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Gudang Daily Inventory per akun
-- ---------------------------------------------------------------------------

create or replace function public._can_access_data_sheet_store(p_username text, p_store text)
returns boolean
language plpgsql
immutable
as $$
declare
  v_u text := lower(trim(coalesce(p_username, '')));
begin
  if v_u = '' then
    return false;
  end if;
  case v_u
    when 'fadil' then return false;
    when 'farhan' then return p_store in ('eng');
    when 'devita' then return p_store in ('hk', 'laundry', 'eng');
    when 'gita' then return p_store in ('kitchen');
    when 'dian' then return p_store in ('kitchen');
    when 'rahadika' then return p_store in ('sg_food', 'sg_bev');
    when 'supomo' then return p_store in ('bar');
    when 'vino' then return p_store in ('dbc');
    when 'fadli' then return p_store in ('dbc');
    when 'lantita' then return p_store in ('bistro', 'banquet');
    when 'dewa' then return p_store in ('bistro', 'banquet');
    when 'yudi' then return p_store in ('main');
    when 'meli' then return p_store in ('spa');
    when 'romi' then return p_store in ('spa');
    when 'andri' then return p_store in ('security');
    when 'fo' then return p_store in ('front_office');
    when 'liani' then return p_store in ('hrd');
    when 'friska' then return p_store in ('admin');
    when 'fela' then return p_store in ('sales', 'sport', 'souvenir');
    else
      return p_store in ('hk', 'main', 'bev', 'eng', 'kitchen', 'sg_food', 'sg_bev', 'bar', 'dbc', 'bistro', 'security', 'spa', 'banquet', 'laundry', 'hrd', 'souvenir', 'sport', 'admin', 'sales', 'front_office', 'dml');
  end case;
end;
$$;

revoke all on function public._can_access_data_sheet_store(text, text) from public, anon;
grant execute on function public._can_access_data_sheet_store(text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Akun tampilan sederhana (Engineering dan departemen)
-- ---------------------------------------------------------------------------

create or replace function public._is_data_sheets_only_user(p_username text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farhan', 'devita', 'gita', 'dian', 'rahadika', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela');
$$;

revoke all on function public._is_data_sheets_only_user(text) from public, anon;
grant execute on function public._is_data_sheets_only_user(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Ubah/hapus data tersimpan Daily Inventory
-- ---------------------------------------------------------------------------

create or replace function public._can_edit_data_sheets(p_username text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farras', 'demon', 'awi', 'trian');
$$;

revoke all on function public._can_edit_data_sheets(text) from public, anon;
grant execute on function public._can_edit_data_sheets(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Hak Engineering: Buat WO untuk semua akun non-baca-saja kecuali akun Marketing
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
  -- Permintaan WO terbuka untuk setiap akun aplikasi yang masuk (pemilik, 10 Des 2026) kecuali akun khusus Marketing
  -- (pemilik, 11 Des 2026); langkah Engineering dan hak lihat semua WO/RAB tetap mengikuti eng_user_access di bawah.
  if p_flag = 'create_wo' then
    return auth.uid() is not null and coalesce(v_username, '') <> ''
      and v_username not in ('fadil');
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
-- 5. farhan: akun Engineering kedua (Terima WO, RAB, MR, BAPP)
-- ---------------------------------------------------------------------------

insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
select p.id, 'farhan', true, true, true, now(), 'migration:0121'
from public.properties p
on conflict (property_id, username) do update
set can_create_wo = true,
    can_engineer = true,
    can_view = true,
    updated_at = now(),
    updated_by = 'migration:0121';
