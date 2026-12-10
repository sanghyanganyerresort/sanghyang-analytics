-- 0118_create_web_dml_sheet_readonly_guard.sql
-- Menutup celah early-return pada RPC create_web_dml_sheet ketika lembar DML tanggal target
-- sudah ada: akun baca-saja (gm, owner, direksi) wajib langsung ditolak dengan SQLSTATE 42501
-- sebelum memeriksa apakah lembar DML sudah terbuka (konsisten dengan open_web_stock_month).

create or replace function public.create_web_dml_sheet(
  p_list_date date,
  p_copy_from_sheet text default null,
  p_copy_qty boolean default false,
  p_change_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_name text := to_char(p_list_date, 'DD-MM-YY');
  v_existing_name text;
  v_existing_mode text;
  v_source text := nullif(trim(coalesce(p_copy_from_sheet, '')), '');
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_copied int := 0;
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if public._is_readonly_user(v_username) then
    raise exception 'FORBIDDEN_READONLY' using errcode = '42501';
  end if;
  if not public._can_access_data_sheet_store(v_username, 'dml') then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_list_date is null then
    raise exception 'INVALID_DATE';
  end if;
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:dml:' || v_prop::text));

  select sheet_name, input_mode into v_existing_name, v_existing_mode
  from public.sheet_dml_sheets
  where property_id = v_prop and (sheet_name = v_name or list_date = p_list_date)
  order by case when input_mode = 'web' then 0 else 1 end
  limit 1;

  if v_existing_mode is not null then
    return jsonb_build_object(
      'sheet_name', v_existing_name,
      'list_date', p_list_date,
      'input_mode', v_existing_mode,
      'created', false,
      'copied_lines', 0
    );
  end if;

  insert into public.sheet_dml_sheets (
    property_id, sheet_name, list_date, content_hash, total_request, sheet_grand_total,
    line_count, outlets, warnings, input_mode, version
  )
  values (
    v_prop, v_name, p_list_date, 'web:' || v_name || ':1', 0, 0,
    0, '[]'::jsonb, '[]'::jsonb, 'web', 1
  );

  if v_source is not null then
    insert into public.sheet_dml_lines (
      property_id, sheet_name, list_date, row_no, outlet, item_code, item_name, unit,
      price, soh, qty_req, total, purchase_channel, note, version, created_by
    )
    select
      v_prop,
      v_name,
      p_list_date,
      row_number() over (order by row_no asc, id asc)::int,
      outlet,
      item_code,
      item_name,
      unit,
      price,
      null,
      case when coalesce(p_copy_qty, false) then qty_req else 0 end,
      case
        when coalesce(p_copy_qty, false) and price is not null and qty_req is not null
          then round(price * qty_req, 2)
        else 0
      end,
      purchase_channel,
      note,
      1,
      auth.uid()
    from public.sheet_dml_lines
    where property_id = v_prop and sheet_name = v_source;

    get diagnostics v_copied = row_count;
  end if;

  perform public.recalc_web_dml_sheet(v_prop, v_name);

  perform public._append_sheet_audit_log(
    v_prop,
    'dml',
    'dml',
    v_name,
    'dml_sheet_create',
    'dml_sheet',
    v_name,
    null,
    'DML ' || v_name,
    'Membuka lembar DML web ' || v_name || ' (' || p_list_date::text || ')'
      || case when v_copied > 0 then ' dengan ' || v_copied::text || ' baris disalin' else '' end,
    left(
      case
        when v_reason is not null and length(v_reason) >= 3 then v_reason
        when v_reason is not null then 'Buka lembar DML ' || v_name || ': ' || v_reason
        else 'Pembukaan lembar DML web ' || v_name
      end,
      300
    ),
    null,
    jsonb_build_object(
      'sheet_name', v_name,
      'list_date', p_list_date,
      'copied_lines', v_copied
    )
  );

  return jsonb_build_object(
    'sheet_name', v_name,
    'list_date', p_list_date,
    'input_mode', 'web',
    'created', true,
    'copied_lines', v_copied
  );
end;
$$;

revoke all on function public.create_web_dml_sheet(date, text, boolean, text) from public, anon;
grant execute on function public.create_web_dml_sheet(date, text, boolean, text) to authenticated;
