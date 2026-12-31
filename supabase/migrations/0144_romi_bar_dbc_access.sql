-- 0144: Perluasan akses Daily Inventory (/data-sheets) user `romi` ke d'Bar (`bar`) & DBC (`dbc`) selain `spa`
--
-- Keputusan pemilik 30 Des 2026:
-- 1. User `romi` juga menjadi penanggung jawab outlet d'Bar dan DBC selain SPA.
-- 2. Membuka akses store `'spa'`, `'bar'`, `'dbc'` pada `public._can_access_data_sheet_store`
--    selaras 1:1 dengan `STAFF_ACCESS.romi.stores` di `src/lib/auth/capabilities.ts` (seluruh
--    gudang lain, DML, hak edit riwayat, dan rute di luar tampilan sederhana tetap terkunci).
-- 3. Memperbarui label departemen resmi `romi` pada `public._default_department_label` dan
--    `public.profiles.department` dari `'SPA'` menjadi `'SPA, D''Bar & DBC'` secara idempoten.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. public._can_access_data_sheet_store: romi -> ('spa', 'bar', 'dbc')
-- ---------------------------------------------------------------------------

create or replace function public._can_access_data_sheet_store(p_username text, p_store text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_u text := lower(trim(coalesce(p_username, '')));
begin
  if v_u = ''
     or p_store is null
     or position('@' in v_u) > 0
     or v_u ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or v_u in ('owner', 'kukuh') then
    return false;
  end if;
  if public._is_dashboard_only_user(v_u) then
    return false;
  end if;
  case v_u
    when 'fadil' then return false;
    when 'farhan' then return p_store in ('eng');
    when 'devita' then return p_store in ('hk', 'laundry', 'eng');
    when 'gita' then return p_store in ('kitchen');
    when 'dian' then return p_store in ('kitchen');
    when 'rahadika' then return p_store in ('sg_food', 'sg_bev');
    when 'ajo' then return p_store in ('sg_bev');
    when 'ridwan' then return p_store in ('sg_food');
    when 'supomo' then return p_store in ('bar');
    when 'vino' then return p_store in ('dbc');
    when 'fadli' then return p_store in ('dbc');
    when 'lantita' then return p_store in ('bistro', 'banquet');
    when 'dewa' then return p_store in ('bistro', 'banquet');
    when 'yudi' then return p_store in ('main');
    when 'meli' then return p_store in ('spa');
    when 'romi' then return p_store in ('spa', 'bar', 'dbc');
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
-- 2. public._default_department_label: romi -> 'SPA, D''Bar & DBC'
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
    when 'romi' then return 'SPA, D''Bar & DBC';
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
-- 3. Perbarui label departemen profil `romi` yang masih bawaan lama ('SPA'/kosong)
-- ---------------------------------------------------------------------------

update public.profiles p
set department = 'SPA, D''Bar & DBC',
    updated_at = now()
from auth.users u
where p.id = u.id
  and public._canonical_app_username(u.email) = 'romi'
  and (p.department is null or trim(p.department) = '' or upper(trim(p.department)) = 'SPA');

notify pgrst, 'reload schema';
