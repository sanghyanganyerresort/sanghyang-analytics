-- 0105_devita_engineering_create_wo.sql
-- Keputusan pemilik (7 Des 2026): akun Engineering `devita` juga memiliki hak membuat Work Order (`can_create_wo = true`)
-- di samping hak Engineering (`can_engineer = true`) dan lihat (`can_view = true`), tanpa mengubah batasan DataSheetsOnly
-- pada modul lain maupun akun lain (`gm`/`owner` tetap read-only).

insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
select p.id, 'devita', true, true, true, now(), 'migration:0105'
from public.properties p
on conflict (property_id, username) do update
set can_create_wo = true,
    can_engineer = true,
    can_view = true,
    updated_at = now(),
    updated_by = 'migration:0105';
