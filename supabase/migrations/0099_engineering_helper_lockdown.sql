-- Fungsi bantu Engineering hanya untuk dipanggil oleh fungsi eng_* (pemilik yang sama), bukan lewat RPC.
-- 0098 mencabut hak PUBLIC dan anon, tetapi Supabase memberi authenticated hak EXECUTE lewat default privileges,
-- sehingga _eng_set_status bisa dipanggil langsung untuk melompati pemeriksaan hak dan tahap (temuan tinjauan
-- keamanan 5 Des 2026). Panggilan dari dalam fungsi SECURITY DEFINER tetap jalan karena berjalan sebagai pemilik.

revoke all on function public._eng_set_status(public.eng_jobs, text, text) from public, anon, authenticated;
revoke all on function public._eng_next_number(uuid, text) from public, anon, authenticated;
revoke all on function public._eng_lock_job(uuid, int) from public, anon, authenticated;

-- Lapis kedua: bila suatu saat terpanggil di luar fungsi eng_*, tetap hanya untuk properti sendiri dan akun Engineering.
create or replace function public._eng_set_status(p_job public.eng_jobs, p_to text, p_message text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_job.property_id is distinct from public.auth_property_id() then
    raise exception 'JOB_NOT_FOUND';
  end if;
  if not (public._eng_access('engineer') or public._eng_access('create_wo')) then
    raise exception 'FORBIDDEN_ENG';
  end if;
  update public.eng_jobs
  set status = p_to,
      updated_at = now(),
      version = version + 1,
      completed_at = case when p_to = 'selesai' then now() else completed_at end
  where id = p_job.id and property_id = p_job.property_id;
  insert into public.eng_job_events (property_id, job_id, from_status, to_status, message, username)
  values (p_job.property_id, p_job.id, p_job.status, p_to, left(p_message, 500), coalesce(public._current_app_username(), 'sistem'));
end;
$$;

revoke all on function public._eng_set_status(public.eng_jobs, text, text) from public, anon, authenticated;
