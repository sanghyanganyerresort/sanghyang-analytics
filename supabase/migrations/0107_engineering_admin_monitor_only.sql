-- 0107_engineering_admin_monitor_only.sql
-- Keputusan pemilik (7 Des 2026): akun admin hanya memantau di modul Engineering (selalu bisa melihat
-- semua WO/RAB dan mencetak), sedangkan hak Buat WO dan langkah Engineering (Terima WO, pakai stok,
-- MR, RAB, SPK, BAPP) mengikuti tabel `eng_user_access` yang diatur di Pengaturan.
-- Sementara ini akun `demon` tetap diberi hak Buat WO (`can_create_wo = true`, `can_engineer = false`)
-- untuk kebutuhan uji developer, sedangkan admin lain (`farras`, dll.) hanya melihat (`false, false, true`).

set local lock_timeout = '5s';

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
    when 'create_wo' then v_row.can_create_wo
    when 'engineer' then v_row.can_engineer
    when 'view' then v_row.can_view or v_row.can_create_wo or v_row.can_engineer
    else false
  end;
end;
$$;

revoke all on function public._eng_access(text) from public;
grant execute on function public._eng_access(text) to authenticated, service_role;

-- Reset admin selain `demon` agar hanya memantau; pertahankan `demon` punya Buat WO sementara.
insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
select p.id, v.username, v.can_create_wo, v.can_engineer, true, now(), 'migration:0107'
from public.properties p
cross join (values ('demon', true, false), ('farras', false, false)) as v(username, can_create_wo, can_engineer)
on conflict (property_id, username) do update
set can_create_wo = excluded.can_create_wo,
    can_engineer = excluded.can_engineer,
    can_view = true,
    updated_at = now(),
    updated_by = 'migration:0107';

-- Pastikan admin lain (bila ada) yang sudah punya baris di eng_user_access tidak mewarisi hak tulis lama.
update public.eng_user_access e
set can_create_wo = false,
    can_engineer = false,
    can_view = true,
    updated_at = now(),
    updated_by = 'migration:0107'
from public.profiles pr
join auth.users u on u.id = pr.id
where pr.property_id = e.property_id
  and pr.role = 'admin'
  and e.username = case
    when lower(u.email) = 'demon@gmail.com' then 'demon'
    when lower(u.email) like '%@sanghyang-analytics.local' then split_part(lower(u.email), '@', 1)
    else lower(u.email)
  end
  and e.username <> 'demon'
  and (e.can_create_wo or e.can_engineer or not e.can_view);
