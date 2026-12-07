-- 0106_engineering_mr_acc_without_photo.sql
-- Keputusan pemilik 7 Des 2026: menekan "Sudah di-ACC GM dan direksi" sudah menjadi tanda MR ditandatangani
-- di kertas, tanpa foto lembar. Foto tetap diterima (dan tetap divalidasi) bila suatu saat dikirim.
-- Selain syarat foto, isi fungsi sama dengan versi 0102.

create or replace function public.eng_mr_approved(p_mr uuid, p_photo_path text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mr public.eng_material_requests%rowtype;
  v_job public.eng_jobs%rowtype;
  v_photo text := nullif(trim(coalesce(p_photo_path, '')), '');
begin
  if not public._eng_access('engineer') then
    raise exception 'FORBIDDEN_ENG';
  end if;
  select * into v_mr from public.eng_material_requests
  where id = p_mr and property_id = public.auth_property_id() for update;
  if not found then
    raise exception 'MR_NOT_FOUND';
  end if;
  if v_mr.status <> 'menunggu_acc' then
    raise exception 'INVALID_STEP';
  end if;
  v_job := public._eng_lock_job(v_mr.job_id, null);
  if v_job.status <> 'menunggu_acc_mr' then
    raise exception 'INVALID_STEP';
  end if;
  if v_photo is not null and not public._eng_valid_photo_path(v_photo, v_job) then
    raise exception 'INVALID_PHOTO_PATH';
  end if;
  update public.eng_material_requests
  set status = 'acc', approval_photo_path = v_photo, approved_at = now()
  where id = v_mr.id;
  perform public._eng_set_status(v_job, 'menunggu_barang', 'MR ' || v_mr.number || ' sudah di-ACC GM dan direksi, barang dibelikan');
end;
$$;

revoke all on function public.eng_mr_approved(uuid, text) from public, anon;
grant execute on function public.eng_mr_approved(uuid, text) to authenticated;
