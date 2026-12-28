-- 0140_add_amy_data_sheets_all_in_access.sql
-- Permintaan pemilik (28 Des 2026): tambahkan akun `amy` (`amy@sanghyang-analytics.local`, role `staff`)
-- dengan tingkat akses `all_in` penuh di `/data-sheets` (identik dengan `awi`: 20 gudang + DML, edit/hapus,
-- opname, Master Barang, OUT Kasir & COGS, CHECK COGS, dan Tarik Data Sekarang) serta `/pengaturan` (ubah sandi sendiri),
-- namun dibatasi ketat agar tidak mengakses Dashboard, P&L, Pantauan Harian, Jadwal Marketing, Engineering/WO/MR,
-- Laporan Resort, Marketing, maupun Pengaturan admin.
--
-- Sumber kebenaran: `STAFF_ACCESS` di `src/lib/auth/capabilities.ts`;
-- diuji otomatis oleh `src/lib/auth/staff-access-parity.test.ts` dan `tests/unit/amy-data-sheets-rls.test.ts`.
-- Catatan:
-- - `amy` TIDAK dimasukkan ke `_is_data_sheets_only_user` agar seluruh fitur penuh `/data-sheets`
--   (termasuk baca `weekly_purchase_lines` untuk DML, `vhp_pos_articles`, `vhp_recipes`, `vhp_pos_daily_sales_audit`,
--   `vhp_inventory_audit_alerts`, dan `vhp_cloud_sync_state`) tetap identik dengan `awi`.
-- - Seluruh pembatasan rute/tabel di luar `/data-sheets` dan `/pengaturan` dikendalikan melalui helper baru
--   `public._is_strict_data_sheets_only_user(p_username text)` yang anti-NULL dan mengunci `set search_path = ''`.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Helper boolean anti-NULL: akun khusus /data-sheets (all_in) + /pengaturan
-- ---------------------------------------------------------------------------

create or replace function public._is_strict_data_sheets_only_user(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('amy');
$$;

revoke all on function public._is_strict_data_sheets_only_user(text) from public, anon;
grant execute on function public._is_strict_data_sheets_only_user(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Ubah/hapus data tersimpan Daily Inventory (tambah `amy`, identik `awi`)
-- ---------------------------------------------------------------------------

create or replace function public._can_edit_data_sheets(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farras', 'demon', 'awi', 'trian', 'hera', 'amy');
$$;

revoke all on function public._can_edit_data_sheets(text) from public, anon;
grant execute on function public._can_edit_data_sheets(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Pengaturan admin: tolak `amy` (hanya ubah password sendiri di /pengaturan)
-- ---------------------------------------------------------------------------

create or replace function public._can_access_settings(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) <> ''
     and lower(trim(coalesce(p_username, ''))) not in ('awi', 'trian', 'hera', 'amy', 'fadil', 'farhan', 'devita', 'gita', 'dian', 'rahadika', 'ajo', 'ridwan', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela', 'gm', 'owner', 'direksi')
     and not public._is_data_sheets_only_user(p_username)
     and not public._is_strict_data_sheets_only_user(p_username)
     and not public._is_readonly_user(p_username);
$$;

revoke all on function public._can_access_settings(text) from public, anon;
grant execute on function public._can_access_settings(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Mutasi tabel operasional non-/data-sheets (Marketing, WA, TikTok, weekly_*)
-- ---------------------------------------------------------------------------

create or replace function public._can_mutate_operational_data(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(public._can_access_operational_data(p_username), false)
     and not coalesce(public._is_readonly_user(p_username), false)
     and not coalesce(public._is_strict_data_sheets_only_user(p_username), false);
$$;

revoke all on function public._can_mutate_operational_data(text) from public, anon;
grant execute on function public._can_mutate_operational_data(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Engineering, WO, dan MR: tutup total untuk akun strictDataSheetsOnly (`amy`)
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
  if public._is_dashboard_only_user(v_username) then
    return false;
  end if;
  if public._is_strict_data_sheets_only_user(v_username) then
    return false;
  end if;
  if public._is_readonly_user(v_username) then
    return coalesce(p_flag, '') = 'view';
  end if;
  -- Permintaan WO terbuka untuk setiap akun aplikasi yang masuk kecuali akun khusus Marketing (`fadil`)
  -- dan akun khusus Daily Inventory (`amy`); langkah Engineering dan hak lihat semua WO/RAB mengikuti eng_user_access.
  if p_flag = 'create_wo' then
    return auth.uid() is not null and coalesce(v_username, '') <> ''
      and v_username not in ('fadil', 'amy');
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
    when 'engineer' then coalesce(v_row.can_engineer, false)
    when 'view' then coalesce(v_row.can_view, false) or coalesce(v_row.can_create_wo, false) or coalesce(v_row.can_engineer, false)
    else false
  end;
end;
$$;

revoke all on function public._eng_access(text) from public, anon;
grant execute on function public._eng_access(text) to authenticated, service_role;

create or replace function public.eng_set_user_access(
  p_username text,
  p_can_create_wo boolean,
  p_can_engineer boolean,
  p_can_view boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_actor text := public._current_app_username();
  v_target text := lower(trim(coalesce(p_username, '')));
  v_wo boolean := coalesce(p_can_create_wo, false);
  v_eng boolean := coalesce(p_can_engineer, false);
  v_view boolean := coalesce(p_can_view, false) or v_wo or v_eng;
begin
  if v_prop is null
     or public._is_readonly_user(v_actor)
     or not public._can_access_settings(v_actor)
     or coalesce((select role from public.profiles where id = auth.uid()), '') <> 'admin' then
    raise exception 'FORBIDDEN_ENG' using errcode = '42501';
  end if;
  if v_target = '' or length(p_username) > 120 then
    raise exception 'INVALID_USERNAME';
  end if;
  if public._is_dashboard_only_user(v_target) or public._is_strict_data_sheets_only_user(v_target) then
    v_wo := false;
    v_eng := false;
    v_view := false;
  elsif public._is_readonly_user(v_target) then
    v_wo := false;
    v_eng := false;
    v_view := true;
  end if;
  insert into public.eng_user_access (property_id, username, can_create_wo, can_engineer, can_view, updated_at, updated_by)
  values (v_prop, v_target, v_wo, v_eng, v_view, now(), v_actor)
  on conflict (property_id, username) do update
  set can_create_wo = excluded.can_create_wo,
      can_engineer = excluded.can_engineer,
      can_view = excluded.can_view,
      updated_at = now(),
      updated_by = excluded.updated_by;
end;
$$;

revoke all on function public.eng_set_user_access(text, boolean, boolean, boolean) from public, anon;
grant execute on function public.eng_set_user_access(text, boolean, boolean, boolean) to authenticated;

delete from public.eng_user_access
where lower(trim(username)) = 'amy';

create or replace function public._can_read_requester_wo(p_created_by text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me text := public._current_app_username();
  v_creator text := lower(trim(coalesce(p_created_by, '')));
  v_my_group text;
begin
  if coalesce(v_me, '') = '' or v_creator = '' then
    return false;
  end if;
  if public._is_dashboard_only_user(v_me) or public._is_strict_data_sheets_only_user(v_me) or v_me = 'fadil' then
    return false;
  end if;
  if v_creator = v_me then
    return true;
  end if;
  v_my_group := public._wo_division_group(v_me);
  return coalesce(v_my_group = public._wo_division_group(v_creator), false);
end;
$$;

revoke all on function public._can_read_requester_wo(text) from public, anon;
grant execute on function public._can_read_requester_wo(text) to authenticated, service_role;

create or replace function public._can_read_all_mr()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me text := lower(trim(coalesce(public._current_app_username(), '')));
  v_role text;
begin
  if v_me = '' or public._is_dashboard_only_user(v_me) or public._is_strict_data_sheets_only_user(v_me) or v_me = 'fadil' then
    return false;
  end if;
  if v_me in ('trian', 'awi', 'gm', 'hera', 'demon', 'farras') then
    return true;
  end if;
  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') = 'admin' then
    return true;
  end if;
  return coalesce(public._eng_access('view'), false);
end;
$$;

revoke all on function public._can_read_all_mr() from public, anon;
grant execute on function public._can_read_all_mr() to authenticated, service_role;

create or replace function public._can_manage_dept_mr()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me text := lower(trim(coalesce(public._current_app_username(), '')));
  v_role text;
begin
  if v_me = ''
     or public._is_dashboard_only_user(v_me)
     or public._is_strict_data_sheets_only_user(v_me)
     or public._is_readonly_user(v_me)
     or v_me = 'fadil' then
    return false;
  end if;
  if v_me in ('trian', 'awi', 'hera', 'demon', 'farras') then
    return true;
  end if;
  select role into v_role from public.profiles where id = auth.uid();
  return coalesce(v_role, '') = 'admin';
end;
$$;

revoke all on function public._can_manage_dept_mr() from public, anon;
grant execute on function public._can_manage_dept_mr() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Jadwal Marketing: tutup baca & tulis untuk akun strictDataSheetsOnly (`amy`)
-- ---------------------------------------------------------------------------

create or replace function public._can_access_marketing_schedule(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) <> ''
     and position('@' in lower(trim(coalesce(p_username, '')))) = 0
     and lower(trim(coalesce(p_username, ''))) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and not coalesce(public._is_dashboard_only_user(p_username), false)
     and not coalesce(public._is_strict_data_sheets_only_user(p_username), false);
$$;

revoke all on function public._can_access_marketing_schedule(text) from public, anon;
grant execute on function public._can_access_marketing_schedule(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Isolasi RLS SELECT pada tabel Marketing, P&L, Konfigurasi/Target,
--    Engineering Access, dan Dashboard (selain DML) serta guard cepat RPC mutasi
--    `weekly_purchase_lines_read`, `vhp_stores`, `vhp_master_items`, `vhp_pos_*`,
--    `vhp_recipes*`, `vhp_inventory_audit_alerts`, dan `vhp_cloud_sync_state`
--    tetap terbuka agar seluruh fitur /data-sheets milik `amy` identik dengan `awi`.
-- ---------------------------------------------------------------------------

do $$
declare
  v_tbl text;
  v_mkt_read_tables text[] := array[
    'social_promo_events',
    'tiktok_ads_account_state',
    'tiktok_ads_campaigns',
    'tiktok_ads_daily',
    'wa_bookings',
    'whatsapp_chat_counts'
  ];
  v_pnl_settings_and_direct_weekly_read_tables text[] := array[
    'division_budgets',
    'outlet_targets',
    'property_settings',
    'room_types',
    'vhp_pnl_entries',
    'vhp_pnl_month_status',
    'weekly_meetings',
    'weekly_sales_lines'
  ];
  v_child_weekly_read_tables text[] := array[
    'weekly_inventory_items',
    'weekly_outlet_items',
    'weekly_outlet_metrics',
    'weekly_purchase_items',
    'weekly_purchase_suppliers'
  ];
begin
  foreach v_tbl in array v_mkt_read_tables loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop policy if exists %I on public.%I', v_tbl || '_read', v_tbl);
      execute format(
        'create policy %I on public.%I for select to authenticated using (property_id = (select public.auth_property_id()) and public._can_access_operational_data((select public._current_app_username())) and not public._is_dashboard_only_user((select public._current_app_username())) and not coalesce(public._is_strict_data_sheets_only_user((select public._current_app_username())), false))',
        v_tbl || '_read', v_tbl
      );
    end if;
  end loop;

  foreach v_tbl in array v_pnl_settings_and_direct_weekly_read_tables loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop policy if exists %I on public.%I', v_tbl || '_read', v_tbl);
      execute format(
        'create policy %I on public.%I for select to authenticated using (property_id = (select public.auth_property_id()) and public._can_access_operational_data((select public._current_app_username())) and not coalesce(public._is_strict_data_sheets_only_user((select public._current_app_username())), false))',
        v_tbl || '_read', v_tbl
      );
    end if;
  end loop;

  foreach v_tbl in array v_child_weekly_read_tables loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('drop policy if exists %I on public.%I', v_tbl || '_read', v_tbl);
      execute format(
        'create policy %I on public.%I for select to authenticated using (public._can_access_operational_data((select public._current_app_username())) and not coalesce(public._is_strict_data_sheets_only_user((select public._current_app_username())), false) and exists (select 1 from public.weekly_meetings m where m.id = %I.meeting_id and m.property_id = (select public.auth_property_id())))',
        v_tbl || '_read', v_tbl, v_tbl
      );
    end if;
  end loop;

  if to_regclass('public.eng_user_access') is not null then
    drop policy if exists eng_user_access_read on public.eng_user_access;
    create policy eng_user_access_read on public.eng_user_access
      for select to authenticated
      using (
        property_id = (select public.auth_property_id())
        and not coalesce(public._is_dashboard_only_user((select public._current_app_username())), false)
        and not coalesce(public._is_strict_data_sheets_only_user((select public._current_app_username())), false)
        and (
          username = (select public._current_app_username())
          or (
            coalesce((select role from public.profiles where id = auth.uid()), '') = 'admin'
            and coalesce(public._can_access_settings((select public._current_app_username())), false)
          )
        )
      );
  end if;
end;
$$;

-- Guard gagal-cepat pada RPC mutasi WA Booking & TikTok Ads (tolak akun read-only & strictDataSheetsOnly bahkan untuk array kosong)
create or replace function public.replace_wa_bookings(p_rows jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_username text := public._current_app_username();
  n int;
begin
  if v_username is not null and not public._can_mutate_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS' using errcode = '42501';
  end if;
  if public.auth_property_id() is null then
    raise exception 'NO_PROPERTY';
  end if;
  delete from public.wa_bookings where property_id = public.auth_property_id();
  insert into public.wa_bookings (property_id, ord, row_no, check_in, check_out, rooms, imported_by)
  select public.auth_property_id(), (r->>'ord')::int, nullif(r->>'no', '')::int, (r->>'checkIn')::date, (r->>'checkOut')::date,
         array(select jsonb_array_elements_text(r->'rooms')), auth.uid()
  from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.replace_wa_bookings(jsonb) from public, anon;
grant execute on function public.replace_wa_bookings(jsonb) to authenticated, service_role;

create or replace function public.upsert_tiktok_ads_report(
  p_daily jsonb,
  p_campaigns jsonb,
  p_source text default 'upload'
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_source text := case when p_source in ('mcp', 'upload', 'api') then p_source else 'upload' end;
  n int := 0;
begin
  if v_username is not null and not public._can_mutate_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS' using errcode = '42501';
  end if;
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;

  insert into public.tiktok_ads_campaigns (
    property_id, campaign_id, campaign_name, objective, destination, status,
    budget_mode, budget, schedule_start, schedule_end, has_ads, note, source, updated_by
  )
  select
    v_prop,
    c->>'campaignId',
    c->>'campaignName',
    coalesce(c->>'objective', ''),
    coalesce(c->>'destination', ''),
    case when upper(coalesce(c->>'status', '')) = 'ENABLE' then 'ENABLE' else 'DISABLE' end,
    coalesce(c->>'budgetMode', ''),
    greatest(0, coalesce((c->>'budget')::numeric, 0)),
    nullif(c->>'scheduleStart', '')::date,
    nullif(c->>'scheduleEnd', '')::date,
    coalesce((c->>'hasAds')::boolean, false),
    nullif(c->>'note', ''),
    v_source,
    auth.uid()
  from jsonb_array_elements(coalesce(p_campaigns, '[]'::jsonb)) c
  on conflict (property_id, campaign_id) do update set
    campaign_name = excluded.campaign_name,
    objective = case when excluded.objective <> '' then excluded.objective else public.tiktok_ads_campaigns.objective end,
    destination = case when excluded.destination <> '' then excluded.destination else public.tiktok_ads_campaigns.destination end,
    status = excluded.status,
    budget_mode = case when excluded.budget_mode <> '' then excluded.budget_mode else public.tiktok_ads_campaigns.budget_mode end,
    budget = case when excluded.budget > 0 then excluded.budget else public.tiktok_ads_campaigns.budget end,
    schedule_start = coalesce(excluded.schedule_start, public.tiktok_ads_campaigns.schedule_start),
    schedule_end = coalesce(excluded.schedule_end, public.tiktok_ads_campaigns.schedule_end),
    has_ads = public.tiktok_ads_campaigns.has_ads or excluded.has_ads,
    note = coalesce(excluded.note, public.tiktok_ads_campaigns.note),
    source = excluded.source,
    version = public.tiktok_ads_campaigns.version + 1,
    updated_at = now(),
    updated_by = auth.uid();

  insert into public.tiktok_ads_daily (
    property_id, campaign_id, campaign_name, ad_date,
    spend, impressions, reach, clicks, conversions, video_views,
    likes, comments, shares, follows, profile_visits, source, imported_by
  )
  select
    v_prop,
    d->>'campaignId',
    d->>'campaignName',
    (d->>'adDate')::date,
    greatest(0, coalesce((d->>'spend')::numeric, 0)),
    greatest(0, coalesce((d->>'impressions')::bigint, 0)),
    greatest(0, coalesce((d->>'reach')::bigint, 0)),
    greatest(0, coalesce((d->>'clicks')::bigint, 0)),
    greatest(0, coalesce((d->>'conversions')::bigint, 0)),
    greatest(0, coalesce((d->>'videoViews')::bigint, 0)),
    greatest(0, coalesce((d->>'likes')::bigint, 0)),
    greatest(0, coalesce((d->>'comments')::bigint, 0)),
    greatest(0, coalesce((d->>'shares')::bigint, 0)),
    greatest(0, coalesce((d->>'follows')::bigint, 0)),
    greatest(0, coalesce((d->>'profileVisits')::bigint, 0)),
    v_source,
    auth.uid()
  from jsonb_array_elements(coalesce(p_daily, '[]'::jsonb)) d
  on conflict (property_id, campaign_id, ad_date) do update set
    campaign_name = excluded.campaign_name,
    spend = excluded.spend,
    impressions = excluded.impressions,
    reach = excluded.reach,
    clicks = excluded.clicks,
    conversions = excluded.conversions,
    video_views = excluded.video_views,
    likes = excluded.likes,
    comments = excluded.comments,
    shares = excluded.shares,
    follows = excluded.follows,
    profile_visits = excluded.profile_visits,
    source = excluded.source,
    imported_at = now(),
    imported_by = auth.uid();

  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.upsert_tiktok_ads_report(jsonb, jsonb, text) from public, anon;
grant execute on function public.upsert_tiktok_ads_report(jsonb, jsonb, text) to authenticated, service_role;

notify pgrst, 'reload schema';
