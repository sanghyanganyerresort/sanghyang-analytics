-- Keputusan pemilik (16 Des 2026): DML berjalan dari Google Sheet mulai 13 Desember 2026 ke depan.
-- Migrasi ini bersifat idempoten: membersihkan lembar DML Input Web yang kosong serta lembar DML
-- sebelum 13/12/2026 (baris `sheet_dml_lines` ikut terhapus lewat FK ON DELETE CASCADE), dan mencatat
-- ringkasan penghapusan secara permanen ke `sheet_audit_logs`.

set local lock_timeout = '5s';

do $$
declare
  v_rec record;
begin
  for v_rec in
    with targets as (
      select
        property_id,
        sheet_name,
        list_date,
        input_mode,
        line_count,
        total_request
      from public.sheet_dml_sheets
      where list_date < date '2026-12-13'
         or (input_mode = 'web' and coalesce(line_count, 0) = 0)
    ),
    deleted_rows as (
      delete from public.sheet_dml_sheets s
      using targets t
      where s.property_id = t.property_id
        and s.sheet_name = t.sheet_name
      returning s.property_id, s.sheet_name, s.list_date, s.input_mode, s.line_count, s.total_request
    )
    select
      property_id,
      count(*)::int as deleted_count,
      array_agg(sheet_name order by list_date asc, sheet_name asc) as deleted_sheets,
      jsonb_agg(
        jsonb_build_object(
          'sheet_name', sheet_name,
          'list_date', to_char(list_date, 'YYYY-MM-DD'),
          'input_mode', input_mode,
          'line_count', line_count,
          'total_request', total_request
        )
        order by list_date asc, sheet_name asc
      ) as before_snapshot
    from deleted_rows
    group by property_id
  loop
    if to_regclass('public.sheet_audit_logs') is not null and v_rec.deleted_count > 0 then
      insert into public.sheet_audit_logs (
        property_id,
        module,
        store,
        period_key,
        action,
        entity_type,
        entity_id,
        item_code,
        item_name,
        actor_user_id,
        actor_username,
        actor_role,
        summary,
        change_note,
        before_data,
        after_data
      )
      values (
        v_rec.property_id,
        'dml',
        'dml',
        'cutoff-2026-12-13',
        'dml_sheet_delete',
        'dml_sheet',
        'cutoff-2026-12-13',
        null,
        'Pembersihan DML pra-13/12/2026 & Input Web kosong',
        null,
        'system:migration-0131',
        'system',
        format(
          'Pembersihan %s lembar DML lama (< 13/12/2026) dan Input Web kosong: %s',
          v_rec.deleted_count,
          array_to_string(v_rec.deleted_sheets, ', ')
        ),
        'Keputusan pemilik 16/12/2026: fokus Google Sheet DML mulai 13/12/2026',
        v_rec.before_snapshot,
        jsonb_build_object('min_list_date', '2026-12-13', 'mode', 'google_sheet_only')
      );
    end if;
  end loop;
end $$;
