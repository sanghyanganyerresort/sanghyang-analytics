-- 0129: Izinkan referensi foto BAPP di Google Drive (`gdrive:<property_id>/<job_id>/<file_id>`)
--       pada public._eng_valid_photo_path tanpa memutus jalur Supabase Storage lama.
--
-- Keputusan pemilik 14 Des 2026: foto BAPP (sebelum & sesudah) diunggah otomatis ke folder
-- Google Drive (Pilihan A: Folder Utama -> YYYY-MM (NamaBulan YYYY) -> BAPP DD-MM-YYYY - ...).
-- Referensi di database tetap terikat ke property_id dan job_id milik pekerjaan itu sendiri,
-- dan endpoint privat `/api/engineering/photo/[id]/[slot]` juga memverifikasi appProperties Drive.

set local lock_timeout = '5s';

create or replace function public._eng_valid_photo_path(p_path text, p_job public.eng_jobs)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_path is null then
    return true;
  end if;
  if position('..' in p_path) > 0 then
    return false;
  end if;
  return (
    p_path like (p_job.property_id::text || '/' || p_job.id::text || '/%')
    and p_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[a-z-]+-[0-9a-f-]{36}\.(jpg|png|webp)$'
  ) or (
    p_path like ('gdrive:' || p_job.property_id::text || '/' || p_job.id::text || '/%')
    and p_path ~ '^gdrive:[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9_-]{10,128}$'
  );
end;
$$;

revoke all on function public._eng_valid_photo_path(text, public.eng_jobs) from public;
grant execute on function public._eng_valid_photo_path(text, public.eng_jobs) to authenticated, service_role;
