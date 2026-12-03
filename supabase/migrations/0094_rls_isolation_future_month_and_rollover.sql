-- Penutupan celah RLS 18 tabel operasional non-sheet untuk akun terbatas Data Sheets (devita),
-- pencabutan izin tulis langsung & eskalasi role pada profiles/properties/sheet_sync_state,
-- penolakan bulan stok masa depan di tingkat PostgreSQL, serta propagasi rollover lintas bulan
-- (barang baru, harga, dan atribut barang tak terkunci) selama masa tenggang 3 hari WIB.

set local lock_timeout = '5s';

-- =====================================================================
-- 1. Helper otorisasi akses operasional non-sheet (fail-closed)
-- =====================================================================
create or replace function public._is_data_sheets_only_user(p_username text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_username, ''))) in ('devita');
$$;

revoke all on function public._is_data_sheets_only_user(text) from public, anon;
grant execute on function public._is_data_sheets_only_user(text) to authenticated, service_role;

create or replace function public._can_access_operational_data(p_username text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_username, ''))) <> ''
     and not public._is_data_sheets_only_user(p_username);
$$;

revoke all on function public._can_access_operational_data(text) from public, anon;
grant execute on function public._can_access_operational_data(text) to authenticated, service_role;

-- =====================================================================
-- 2. Penguncian profiles, properties, dan sheet_sync_state (anti-eskalasi role & tanpa izin anon/TRUNCATE)
-- =====================================================================
drop policy if exists profiles_update_self on public.profiles;
drop policy if exists profiles_select_self on public.profiles;
create policy profiles_select_self on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists properties_select on public.properties;
create policy properties_select on public.properties
  for select to authenticated
  using (id = (select public.auth_property_id()));

revoke all on table public.profiles, public.properties, public.sheet_sync_state
  from public, anon, authenticated;
grant select on table public.profiles, public.properties, public.sheet_sync_state
  to authenticated;
grant all on table public.profiles, public.properties, public.sheet_sync_state
  to service_role;

-- =====================================================================
-- 3. Penutupan RLS & hak akses 18 tabel operasional non-sheet bagi akun DataSheetsOnly (devita)
-- =====================================================================

-- 3a. 4 tabel konfigurasi/target/budget properti (baca operasional, tulis khusus admin operasional)
alter table public.division_budgets enable row level security;
revoke all on table public.division_budgets from public, anon, authenticated;
grant select, insert, update, delete on table public.division_budgets to authenticated;
grant all on table public.division_budgets to service_role;

drop policy if exists division_budgets_read on public.division_budgets;
create policy division_budgets_read on public.division_budgets
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists division_budgets_admin_write on public.division_budgets;
create policy division_budgets_admin_write on public.division_budgets
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );

alter table public.outlet_targets enable row level security;
revoke all on table public.outlet_targets from public, anon, authenticated;
grant select, insert, update, delete on table public.outlet_targets to authenticated;
grant all on table public.outlet_targets to service_role;

drop policy if exists outlet_targets_read on public.outlet_targets;
create policy outlet_targets_read on public.outlet_targets
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists outlet_targets_admin_write on public.outlet_targets;
create policy outlet_targets_admin_write on public.outlet_targets
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );

alter table public.property_settings enable row level security;
revoke all on table public.property_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.property_settings to authenticated;
grant all on table public.property_settings to service_role;

drop policy if exists property_settings_read on public.property_settings;
create policy property_settings_read on public.property_settings
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists property_settings_admin_write on public.property_settings;
create policy property_settings_admin_write on public.property_settings
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );

alter table public.room_types enable row level security;
revoke all on table public.room_types from public, anon, authenticated;
grant select, insert, update, delete on table public.room_types to authenticated;
grant all on table public.room_types to service_role;

drop policy if exists room_types_read on public.room_types;
create policy room_types_read on public.room_types
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists room_types_admin_write on public.room_types;
create policy room_types_admin_write on public.room_types
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );

-- 3b. 6 tabel marketing, ads, dan WhatsApp
alter table public.social_promo_events enable row level security;
revoke all on table public.social_promo_events from public, anon, authenticated;
grant select, insert, update, delete on table public.social_promo_events to authenticated;
grant all on table public.social_promo_events to service_role;

drop policy if exists social_promo_events_read on public.social_promo_events;
create policy social_promo_events_read on public.social_promo_events
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists social_promo_events_write on public.social_promo_events;
create policy social_promo_events_write on public.social_promo_events
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

alter table public.tiktok_ads_account_state enable row level security;
revoke all on table public.tiktok_ads_account_state from public, anon, authenticated;
grant select, insert, update, delete on table public.tiktok_ads_account_state to authenticated;
grant all on table public.tiktok_ads_account_state to service_role;

drop policy if exists tiktok_ads_account_state_read on public.tiktok_ads_account_state;
create policy tiktok_ads_account_state_read on public.tiktok_ads_account_state
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists tiktok_ads_account_state_write on public.tiktok_ads_account_state;
create policy tiktok_ads_account_state_write on public.tiktok_ads_account_state
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

alter table public.tiktok_ads_campaigns enable row level security;
revoke all on table public.tiktok_ads_campaigns from public, anon, authenticated;
grant select, insert, update, delete on table public.tiktok_ads_campaigns to authenticated;
grant all on table public.tiktok_ads_campaigns to service_role;

drop policy if exists tiktok_ads_campaigns_read on public.tiktok_ads_campaigns;
create policy tiktok_ads_campaigns_read on public.tiktok_ads_campaigns
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists tiktok_ads_campaigns_write on public.tiktok_ads_campaigns;
create policy tiktok_ads_campaigns_write on public.tiktok_ads_campaigns
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

alter table public.tiktok_ads_daily enable row level security;
revoke all on table public.tiktok_ads_daily from public, anon, authenticated;
grant select, insert, update, delete on table public.tiktok_ads_daily to authenticated;
grant all on table public.tiktok_ads_daily to service_role;

drop policy if exists tiktok_ads_daily_read on public.tiktok_ads_daily;
create policy tiktok_ads_daily_read on public.tiktok_ads_daily
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists tiktok_ads_daily_write on public.tiktok_ads_daily;
create policy tiktok_ads_daily_write on public.tiktok_ads_daily
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

alter table public.wa_bookings enable row level security;
revoke all on table public.wa_bookings from public, anon, authenticated;
grant select, insert, update, delete on table public.wa_bookings to authenticated;
grant all on table public.wa_bookings to service_role;

drop policy if exists wa_bookings_read on public.wa_bookings;
create policy wa_bookings_read on public.wa_bookings
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists wa_bookings_write on public.wa_bookings;
create policy wa_bookings_write on public.wa_bookings
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

alter table public.whatsapp_chat_counts enable row level security;
revoke all on table public.whatsapp_chat_counts from public, anon, authenticated;
grant select, insert, update, delete on table public.whatsapp_chat_counts to authenticated;
grant all on table public.whatsapp_chat_counts to service_role;

drop policy if exists whatsapp_chat_counts_read on public.whatsapp_chat_counts;
create policy whatsapp_chat_counts_read on public.whatsapp_chat_counts
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

drop policy if exists whatsapp_chat_counts_write on public.whatsapp_chat_counts;
create policy whatsapp_chat_counts_write on public.whatsapp_chat_counts
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

-- 3c. 8 tabel operasional VHP (weekly_*)
alter table public.weekly_meetings enable row level security;
revoke all on table public.weekly_meetings from public, anon, authenticated;
grant select, insert, update, delete on table public.weekly_meetings to authenticated;
grant all on table public.weekly_meetings to service_role;

drop policy if exists weekly_meetings_tenant on public.weekly_meetings;
create policy weekly_meetings_tenant on public.weekly_meetings
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

alter table public.weekly_sales_lines enable row level security;
revoke all on table public.weekly_sales_lines from public, anon, authenticated;
grant select, insert, update, delete on table public.weekly_sales_lines to authenticated;
grant all on table public.weekly_sales_lines to service_role;

drop policy if exists weekly_sales_lines_tenant on public.weekly_sales_lines;
create policy weekly_sales_lines_tenant on public.weekly_sales_lines
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

alter table public.weekly_purchase_lines enable row level security;
revoke all on table public.weekly_purchase_lines from public, anon, authenticated;
grant select, insert, update, delete on table public.weekly_purchase_lines to authenticated;
grant all on table public.weekly_purchase_lines to service_role;

drop policy if exists weekly_purchase_lines_tenant on public.weekly_purchase_lines;
create policy weekly_purchase_lines_tenant on public.weekly_purchase_lines
  for all to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  )
  with check (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

alter table public.weekly_inventory_items enable row level security;
revoke all on table public.weekly_inventory_items from public, anon, authenticated;
grant select, insert, update, delete on table public.weekly_inventory_items to authenticated;
grant all on table public.weekly_inventory_items to service_role;

drop policy if exists weekly_inventory_items_tenant on public.weekly_inventory_items;
create policy weekly_inventory_items_tenant on public.weekly_inventory_items
  for all to authenticated
  using (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_inventory_items.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  )
  with check (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_inventory_items.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  );

alter table public.weekly_outlet_items enable row level security;
revoke all on table public.weekly_outlet_items from public, anon, authenticated;
grant select, insert, update, delete on table public.weekly_outlet_items to authenticated;
grant all on table public.weekly_outlet_items to service_role;

drop policy if exists weekly_outlet_items_tenant on public.weekly_outlet_items;
create policy weekly_outlet_items_tenant on public.weekly_outlet_items
  for all to authenticated
  using (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_outlet_items.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  )
  with check (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_outlet_items.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  );

alter table public.weekly_outlet_metrics enable row level security;
revoke all on table public.weekly_outlet_metrics from public, anon, authenticated;
grant select, insert, update, delete on table public.weekly_outlet_metrics to authenticated;
grant all on table public.weekly_outlet_metrics to service_role;

drop policy if exists weekly_outlet_metrics_tenant on public.weekly_outlet_metrics;
create policy weekly_outlet_metrics_tenant on public.weekly_outlet_metrics
  for all to authenticated
  using (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_outlet_metrics.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  )
  with check (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_outlet_metrics.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  );

alter table public.weekly_purchase_items enable row level security;
revoke all on table public.weekly_purchase_items from public, anon, authenticated;
grant select, insert, update, delete on table public.weekly_purchase_items to authenticated;
grant all on table public.weekly_purchase_items to service_role;

drop policy if exists weekly_purchase_items_tenant on public.weekly_purchase_items;
create policy weekly_purchase_items_tenant on public.weekly_purchase_items
  for all to authenticated
  using (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_purchase_items.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  )
  with check (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_purchase_items.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  );

alter table public.weekly_purchase_suppliers enable row level security;
revoke all on table public.weekly_purchase_suppliers from public, anon, authenticated;
grant select, insert, update, delete on table public.weekly_purchase_suppliers to authenticated;
grant all on table public.weekly_purchase_suppliers to service_role;

drop policy if exists weekly_purchase_suppliers_tenant on public.weekly_purchase_suppliers;
create policy weekly_purchase_suppliers_tenant on public.weekly_purchase_suppliers
  for all to authenticated
  using (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_purchase_suppliers.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  )
  with check (
    public._can_access_operational_data((select public._current_app_username()))
    and exists (
      select 1 from public.weekly_meetings m
      where m.id = weekly_purchase_suppliers.meeting_id
        and m.property_id = (select public.auth_property_id())
    )
  );

-- =====================================================================
-- 4. Pengetatan RPC operasional (cabut EXECUTE anon + tolak eksplisit akun DataSheetsOnly pada RPC tulis)
-- =====================================================================
revoke all on function public.auth_property_id() from public, anon;
grant execute on function public.auth_property_id() to authenticated, service_role;

revoke all on function public.dbar_split(uuid, date, date) from public, anon;
grant execute on function public.dbar_split(uuid, date, date) to authenticated, service_role;

revoke all on function public.known_rooms(uuid) from public, anon;
grant execute on function public.known_rooms(uuid) to authenticated, service_role;

revoke all on function public.menu_activity(uuid, date, date, date) from public, anon;
grant execute on function public.menu_activity(uuid, date, date, date) to authenticated, service_role;

revoke all on function public.menu_last_sale(uuid, date, date) from public, anon;
grant execute on function public.menu_last_sale(uuid, date, date) to authenticated, service_role;

revoke all on function public.menu_names(uuid, date) from public, anon;
grant execute on function public.menu_names(uuid, date) to authenticated, service_role;

revoke all on function public.occupancy_by_night(uuid, date, date) from public, anon;
grant execute on function public.occupancy_by_night(uuid, date, date) to authenticated, service_role;

revoke all on function public.occupancy_for_segments(uuid, date, date, text[]) from public, anon;
grant execute on function public.occupancy_for_segments(uuid, date, date, text[]) to authenticated, service_role;

revoke all on function public.revenue_by_category(uuid, date, date) from public, anon;
grant execute on function public.revenue_by_category(uuid, date, date) to authenticated, service_role;

revoke all on function public.revenue_by_day(uuid, date, date) from public, anon;
grant execute on function public.revenue_by_day(uuid, date, date) to authenticated, service_role;

revoke all on function public.revenue_by_month(uuid) from public, anon;
grant execute on function public.revenue_by_month(uuid) to authenticated, service_role;

revoke all on function public.room_revenue_by_room(uuid, date, date) from public, anon;
grant execute on function public.room_revenue_by_room(uuid, date, date) to authenticated, service_role;

revoke all on function public.room_revenue_by_segment(uuid, date, date) from public, anon;
grant execute on function public.room_revenue_by_segment(uuid, date, date) to authenticated, service_role;

create or replace function public.replace_wa_bookings(p_rows jsonb)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  n int;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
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

create or replace function public.save_division_budgets(p_property uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  r jsonb;
  n int;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce((r->>'version')::int, 0) = 0 then
      insert into public.division_budgets (property_id, division, monthly_budget, updated_by)
      values (p_property, r->>'division', (r->>'budget')::numeric, auth.uid())
      on conflict (property_id, division) do nothing;
    else
      update public.division_budgets
         set monthly_budget = (r->>'budget')::numeric, version = version + 1, updated_at = now(), updated_by = auth.uid()
       where property_id = p_property and division = r->>'division' and version = (r->>'version')::int;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'SETTINGS_CONFLICT: %', r->>'division';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_division_budgets(uuid, jsonb) from public, anon;
grant execute on function public.save_division_budgets(uuid, jsonb) to authenticated, service_role;

create or replace function public.save_outlet_targets(p_property uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  r jsonb;
  n int;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce((r->>'version')::int, 0) = 0 then
      insert into public.outlet_targets (property_id, outlet, monthly_target, updated_by)
      values (p_property, r->>'outlet', (r->>'target')::numeric, auth.uid())
      on conflict (property_id, outlet) do nothing;
    else
      update public.outlet_targets
         set monthly_target = (r->>'target')::numeric,
             version = version + 1,
             updated_at = now(),
             updated_by = auth.uid()
       where property_id = p_property
         and outlet = r->>'outlet'
         and version = (r->>'version')::int;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'OUTLET_TARGETS_CONFLICT: %', r->>'outlet';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_outlet_targets(uuid, jsonb) from public, anon;
grant execute on function public.save_outlet_targets(uuid, jsonb) to authenticated, service_role;

create or replace function public.save_property_settings(p_property uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  r jsonb;
  n int;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce((r->>'version')::int, 0) = 0 then
      insert into public.property_settings (property_id, key, value, updated_by)
      values (p_property, r->>'key', (r->>'value')::numeric, auth.uid())
      on conflict (property_id, key) do nothing;
    else
      update public.property_settings
         set value = (r->>'value')::numeric, version = version + 1, updated_at = now(), updated_by = auth.uid()
       where property_id = p_property and key = r->>'key' and version = (r->>'version')::int;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'SETTINGS_CONFLICT: %', r->>'key';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_property_settings(uuid, jsonb) from public, anon;
grant execute on function public.save_property_settings(uuid, jsonb) to authenticated, service_role;

create or replace function public.save_room_types(p_property uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_username text := public._current_app_username();
  r jsonb;
  n int;
  v int;
  t text;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v := coalesce((r->>'version')::int, 0);
    t := nullif(r->>'type', '');
    if v = 0 and t is null then
      continue;
    elsif v = 0 then
      insert into public.room_types (property_id, room_no, room_type, updated_by)
      values (p_property, r->>'room', t, auth.uid())
      on conflict (property_id, room_no) do nothing;
    elsif t is null then
      delete from public.room_types where property_id = p_property and room_no = r->>'room' and version = v;
    else
      update public.room_types
         set room_type = t, version = version + 1, updated_at = now(), updated_by = auth.uid()
       where property_id = p_property and room_no = r->>'room' and version = v;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'SETTINGS_CONFLICT: %', r->>'room';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_room_types(uuid, jsonb) from public, anon;
grant execute on function public.save_room_types(uuid, jsonb) to authenticated, service_role;

create or replace function public.upsert_tiktok_ads_report(
  p_daily jsonb,
  p_campaigns jsonb,
  p_source text default 'upload'
)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_username text := public._current_app_username();
  v_source text := case when p_source in ('mcp', 'upload', 'api') then p_source else 'upload' end;
  n int := 0;
begin
  if v_username is not null and not public._can_access_operational_data(v_username) then
    raise exception 'FORBIDDEN_OPERATIONAL_ACCESS';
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
    objective = case when excluded.objective <> '' then excluded.objective else tiktok_ads_campaigns.objective end,
    destination = case when excluded.destination <> '' then excluded.destination else tiktok_ads_campaigns.destination end,
    status = excluded.status,
    budget_mode = case when excluded.budget_mode <> '' then excluded.budget_mode else tiktok_ads_campaigns.budget_mode end,
    budget = case when excluded.budget > 0 then excluded.budget else tiktok_ads_campaigns.budget end,
    schedule_start = coalesce(excluded.schedule_start, tiktok_ads_campaigns.schedule_start),
    schedule_end = coalesce(excluded.schedule_end, tiktok_ads_campaigns.schedule_end),
    has_ads = tiktok_ads_campaigns.has_ads or excluded.has_ads,
    note = coalesce(excluded.note, tiktok_ads_campaigns.note),
    source = excluded.source,
    version = tiktok_ads_campaigns.version + 1,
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

-- =====================================================================
-- 5. Penolakan bulan stok masa depan di _assert_stock_period_open
-- =====================================================================
create or replace function public._assert_stock_period_open(
  p_period_month date,
  p_grace_days int default 3
)
returns date
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today_wib date := (now() at time zone 'Asia/Jakarta')::date;
  v_month_start date := date_trunc('month', p_period_month)::date;
  v_current_month date := date_trunc('month', v_today_wib)::date;
  v_month_end date := (v_month_start + interval '1 month - 1 day')::date;
  v_grace_end date := v_month_end + greatest(coalesce(p_grace_days, 3), 0);
begin
  if v_month_start > v_current_month then
    raise exception 'FUTURE_MONTH_NOT_ALLOWED:%', v_current_month;
  end if;
  if v_today_wib > v_grace_end then
    raise exception 'PERIOD_LOCKED:%', v_grace_end;
  end if;
  return v_today_wib;
end;
$$;

revoke all on function public._assert_stock_period_open(date, int) from public, anon, authenticated;
grant execute on function public._assert_stock_period_open(date, int) to service_role;

-- =====================================================================
-- 6. Propagasi rollover lintas bulan selama masa tenggang 3 hari
--    (barang baru, harga !price_locked, serta nama/satuan !metadata_locked)
-- =====================================================================
alter table public.sheet_hk_items
  add column if not exists metadata_locked boolean not null default false;

create or replace function public.recalc_web_stock_month(
  p_property_id uuid,
  p_store text,
  p_period_month date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cur_month date := p_period_month;
  v_next_month date;
  v_next_mode text;
  v_count int;
  v_total numeric;
  v_next_max_row int;
  v_inserted int;
  v_inserted_codes text[];
  v_updated int;
  v_updated_codes text[];
  v_all_codes text[];
  v_total_propagated int;
  v_guard int := 0;
begin
  loop
    v_guard := v_guard + 1;
    if v_guard > 24 then
      exit;
    end if;

    with agg as (
      select
        item_code,
        coalesce(sum(coalesce(qty_in, 0)), 0) as sum_in,
        coalesce(sum(coalesce(qty_out, 0)), 0) as sum_out
      from public.sheet_hk_movements
      where property_id = p_property_id
        and store = p_store
        and period_month = v_cur_month
      group by item_code
    )
    update public.sheet_hk_items i
    set
      total_in = coalesce(a.sum_in, 0),
      total_out = coalesce(a.sum_out, 0),
      stock_akhir = coalesce(i.stock_awal, 0) + coalesce(a.sum_in, 0) - coalesce(a.sum_out, 0),
      stock_value = case
        when i.average_price is not null
          then (coalesce(i.stock_awal, 0) + coalesce(a.sum_in, 0) - coalesce(a.sum_out, 0)) * i.average_price
        else null
      end,
      updated_at = now()
    from (
      select i2.id, ag.sum_in, ag.sum_out
      from public.sheet_hk_items i2
      left join agg ag on ag.item_code = i2.item_code
      where i2.property_id = p_property_id
        and i2.store = p_store
        and i2.period_month = v_cur_month
    ) a
    where i.id = a.id;

    select
      count(*)::int,
      coalesce(sum(stock_value) filter (where stock_value is not null), 0)
    into v_count, v_total
    from public.sheet_hk_items
    where property_id = p_property_id
      and store = p_store
      and period_month = v_cur_month;

    update public.sheet_hk_months
    set
      item_count = v_count,
      total_value = v_total,
      content_hash = 'web:' || v_cur_month::text || ':' || (version + 1)::text,
      version = version + 1,
      updated_at = now()
    where property_id = p_property_id
      and store = p_store
      and period_month = v_cur_month;

    -- Periksa apakah ada bulan web berikutnya secara langsung agar perubahan di bulan sebelumnya
    -- selama masa tenggang 3 hari (stok akhir, barang baru, harga !price_locked, atribut !metadata_locked)
    -- ikut terpropagasi dengan aman tanpa menimpa nilai yang sudah dikunci manual atau barang yang sengaja dihapus.
    select period_month, input_mode
    into v_next_month, v_next_mode
    from public.sheet_hk_months
    where property_id = p_property_id
      and store = p_store
      and period_month > v_cur_month
    order by period_month asc
    limit 1;

    exit when v_next_month is null or v_next_mode <> 'web';

    select coalesce(max(row_no), 0)
    into v_next_max_row
    from public.sheet_hk_items
    where property_id = p_property_id
      and store = p_store
      and period_month = v_next_month;

    with inserted as (
      insert into public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, content,
        stock_awal, total_in, total_out, stock_akhir, average_price, last_price, stock_value, version,
        opening_locked, price_locked, metadata_locked
      )
      select
        p_property_id,
        p_store,
        v_next_month,
        v_next_max_row + row_number() over (order by prev.row_no asc, prev.item_code asc)::int,
        prev.item_code,
        prev.item_name,
        prev.unit,
        prev.content,
        coalesce(prev.stock_akhir, 0),
        0,
        0,
        coalesce(prev.stock_akhir, 0),
        prev.average_price,
        prev.last_price,
        case when prev.average_price is not null then coalesce(prev.stock_akhir, 0) * prev.average_price else null end,
        1,
        false,
        false,
        false
      from public.sheet_hk_items prev
      where prev.property_id = p_property_id
        and prev.store = p_store
        and prev.period_month = v_cur_month
        and not exists (
          select 1 from public.sheet_hk_items nxt
          where nxt.property_id = p_property_id
            and nxt.store = p_store
            and nxt.period_month = v_next_month
            and nxt.item_code = prev.item_code
        )
        and not exists (
          select 1 from public.sheet_hk_deleted_items del
          where del.property_id = p_property_id
            and del.store = p_store
            and del.period_month = v_next_month
            and del.item_code = prev.item_code
        )
      returning item_code
    )
    select count(*)::int, coalesce(array_agg(item_code), '{}'::text[])
    into v_inserted, v_inserted_codes
    from inserted;

    with updated as (
      update public.sheet_hk_items nxt
      set
        stock_awal = case when nxt.opening_locked then nxt.stock_awal else coalesce(prev.stock_akhir, 0) end,
        average_price = case when nxt.price_locked then nxt.average_price else prev.average_price end,
        last_price = case when nxt.price_locked then nxt.last_price else prev.last_price end,
        item_name = case when nxt.metadata_locked then nxt.item_name else prev.item_name end,
        unit = case when nxt.metadata_locked then nxt.unit else prev.unit end,
        version = nxt.version + 1,
        updated_at = now()
      from public.sheet_hk_items prev
      where prev.property_id = p_property_id
        and prev.store = p_store
        and prev.period_month = v_cur_month
        and nxt.property_id = p_property_id
        and nxt.store = p_store
        and nxt.period_month = v_next_month
        and nxt.item_code = prev.item_code
        and (
          (nxt.opening_locked = false and coalesce(nxt.stock_awal, 0) is distinct from coalesce(prev.stock_akhir, 0))
          or (
            nxt.price_locked = false
            and (
              nxt.average_price is distinct from prev.average_price
              or nxt.last_price is distinct from prev.last_price
            )
          )
          or (
            nxt.metadata_locked = false
            and (
              nxt.item_name is distinct from prev.item_name
              or nxt.unit is distinct from prev.unit
            )
          )
        )
      returning nxt.item_code
    )
    select count(*)::int, coalesce(array_agg(item_code), '{}'::text[])
    into v_updated, v_updated_codes
    from updated;

    v_total_propagated := v_inserted + v_updated;
    exit when v_total_propagated = 0;

    v_all_codes := array_cat(v_updated_codes, v_inserted_codes);

    perform public._append_sheet_audit_log(
      p_property_id,
      'stock',
      p_store,
      v_next_month::text,
      'web_rollover',
      'month',
      v_next_month::text,
      case when v_total_propagated = 1 then v_all_codes[1] else null end,
      'Rollover ' || v_cur_month::text || ' -> ' || v_next_month::text,
      'Sinkron otomatis ' || v_next_month::text || ' dari ' || v_cur_month::text
        || ' (' || v_updated::text || ' barang diperbarui, ' || v_inserted::text || ' barang baru disalin; nilai terkunci & barang terhapus tetap aman)',
      'Rollover otomatis karena perubahan pada bulan ' || v_cur_month::text,
      null,
      jsonb_build_object(
        'source_month', v_cur_month,
        'target_month', v_next_month,
        'updated_count', v_updated,
        'inserted_count', v_inserted,
        'updated_codes', to_jsonb(v_updated_codes[1:50]),
        'inserted_codes', to_jsonb(v_inserted_codes[1:50]),
        'item_codes', to_jsonb(v_all_codes[1:50])
      ),
      'system:web-rollover'
    );

    v_cur_month := v_next_month;
  end loop;
end;
$$;

revoke all on function public.recalc_web_stock_month(uuid, text, date) from public, anon, authenticated;
grant execute on function public.recalc_web_stock_month(uuid, text, date) to service_role;

create or replace function public.open_web_stock_month(
  p_store text,
  p_target_month date,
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
  v_month date := date_trunc('month', p_target_month)::date;
  v_existing_mode text;
  v_prev_month date;
  v_sheet_label text;
  v_copied int := 0;
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_months text[] := array['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if not public._can_access_data_sheet_store(v_username, p_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_target_month is null then
    raise exception 'INVALID_DATE';
  end if;
  perform public._assert_stock_period_open(v_month, 3);
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode
  into v_existing_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_existing_mode is not null then
    return jsonb_build_object(
      'period_month', v_month,
      'input_mode', v_existing_mode,
      'created', false,
      'copied_items', 0
    );
  end if;

  select max(period_month)
  into v_prev_month
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month < v_month;

  v_sheet_label := v_months[extract(month from v_month)::int] || ' ' || extract(year from v_month)::int::text;

  insert into public.sheet_hk_months (
    property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version
  )
  values (
    v_prop, p_store, v_month, v_sheet_label, 'web:' || v_month::text || ':1', 0, 0, '[]'::jsonb, 'web', 1
  );

  if v_prev_month is not null then
    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit, content,
      stock_awal, total_in, total_out, stock_akhir, average_price, last_price, stock_value, version,
      opening_locked, price_locked, metadata_locked
    )
    select
      v_prop,
      p_store,
      v_month,
      row_no,
      item_code,
      item_name,
      unit,
      content,
      coalesce(stock_akhir, 0),
      0,
      0,
      coalesce(stock_akhir, 0),
      average_price,
      last_price,
      case when average_price is not null then coalesce(stock_akhir, 0) * average_price else null end,
      1,
      false,
      false,
      false
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_prev_month
    order by row_no asc, item_code asc;

    get diagnostics v_copied = row_count;
  end if;

  perform public.recalc_web_stock_month(v_prop, p_store, v_month);

  perform public._append_sheet_audit_log(
    v_prop,
    'stock',
    p_store,
    v_month::text,
    'month_open',
    'month',
    v_month::text,
    null,
    v_sheet_label,
    'Membuka bulan stok web ' || v_sheet_label || ' (' || v_copied::text || ' barang disalin dari ' || coalesce(v_prev_month::text, 'kosong') || ')',
    left(
      case
        when v_reason is not null and length(v_reason) >= 3 then v_reason
        when v_reason is not null then 'Buka bulan stok web ' || v_sheet_label || ': ' || v_reason
        else 'Pembukaan otomatis bulan stok web ' || v_sheet_label
      end,
      300
    ),
    null,
    jsonb_build_object(
      'period_month', v_month,
      'source_month', v_prev_month,
      'copied_items', v_copied
    )
  );

  return jsonb_build_object(
    'period_month', v_month,
    'input_mode', 'web',
    'created', true,
    'source_month', v_prev_month,
    'copied_items', v_copied
  );
end;
$$;

revoke all on function public.open_web_stock_month(text, date, text) from public, anon;
grant execute on function public.open_web_stock_month(text, date, text) to authenticated;

create or replace function public.upsert_web_stock_item(
  p_store text,
  p_period_month date,
  p_item_code text,
  p_item_name text,
  p_unit text,
  p_stock_awal numeric,
  p_average_price numeric,
  p_expected_version int default null,
  p_mode text default 'upsert',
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
  v_month date := date_trunc('month', p_period_month)::date;
  v_mode text;
  v_req_mode text := lower(trim(coalesce(p_mode, 'upsert')));
  v_code text;
  v_name text := trim(regexp_replace(coalesce(p_item_name, ''), '\s+', ' ', 'g'));
  v_unit text := nullif(trim(coalesce(p_unit, '')), '');
  v_reason text := nullif(trim(coalesce(p_change_note, '')), '');
  v_existing public.sheet_hk_items%rowtype;
  v_is_new boolean := false;
  v_next_row int;
  v_item_id uuid;
  v_after_closing numeric;
  v_diffs text[] := array[]::text[];
begin
  if v_prop is null then
    raise exception 'NO_PROPERTY';
  end if;
  if p_store not in ('hk', 'main', 'eng', 'bev') then
    raise exception 'INVALID_STORE';
  end if;
  if not public._can_access_data_sheet_store(v_username, p_store) then
    raise exception 'FORBIDDEN_STORE_ACCESS';
  end if;
  if p_period_month is null then
    raise exception 'INVALID_DATE';
  end if;
  if v_req_mode not in ('create', 'update', 'upsert') then
    raise exception 'INVALID_MODE';
  end if;
  if v_req_mode = 'update' and not public._can_edit_data_sheets(v_username) then
    raise exception 'FORBIDDEN_EDIT_ACCESS';
  end if;
  perform public._assert_stock_period_open(v_month, 3);
  if v_name = '' or length(v_name) < 2 then
    raise exception 'INVALID_ITEM_FIELDS';
  end if;
  if p_stock_awal is null or p_stock_awal < 0 then
    raise exception 'INVALID_STOCK_AWAL';
  end if;
  if p_average_price is not null and p_average_price < 0 then
    raise exception 'INVALID_PRICE';
  end if;
  if v_reason is not null and length(v_reason) > 300 then
    raise exception 'CHANGE_NOTE_TOO_LONG';
  end if;

  if v_req_mode = 'update' then
    v_code := trim(coalesce(p_item_code, ''));
  else
    v_code := upper(regexp_replace(trim(coalesce(p_item_code, '')), '\s+', '-', 'g'));
  end if;

  perform pg_advisory_xact_lock(hashtext('sheet_sync:' || p_store || ':' || v_prop::text));

  select input_mode into v_mode
  from public.sheet_hk_months
  where property_id = v_prop and store = p_store and period_month = v_month;

  if v_mode is null then
    perform public.open_web_stock_month(p_store, v_month, 'Pembukaan otomatis bulan stok saat kelola barang');
    v_mode := 'web';
  elsif v_mode <> 'web' then
    raise exception 'MONTH_READONLY_SHEET';
  end if;

  if v_req_mode in ('create', 'upsert') and v_code = '' then
    v_code := public._generate_unique_web_item_code(v_prop, p_store, v_month, v_name);
  end if;

  if v_code = '' or length(v_code) > 40 then
    raise exception 'INVALID_ITEM_FIELDS';
  end if;

  select * into v_existing
  from public.sheet_hk_items
  where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code
  for update;

  if v_req_mode = 'create' and found then
    raise exception 'ITEM_CODE_EXISTS:%', v_code;
  end if;
  if v_req_mode = 'update' and not found then
    raise exception 'ITEM_NOT_FOUND:%', v_code;
  end if;

  v_is_new := not found;

  if not v_is_new then
    if not public._can_edit_data_sheets(v_username) then
      raise exception 'FORBIDDEN_EDIT_ACCESS';
    end if;
    if v_reason is null or length(v_reason) < 3 then
      raise exception 'CHANGE_NOTE_REQUIRED';
    end if;
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      raise exception 'STOCK_ITEM_CONFLICT';
    end if;

    if v_existing.item_name is distinct from v_name then
      v_diffs := array_append(v_diffs, 'Nama "' || v_existing.item_name || '" -> "' || v_name || '"');
    end if;
    if v_existing.unit is distinct from v_unit then
      v_diffs := array_append(v_diffs, 'Satuan "' || coalesce(v_existing.unit, '-') || '" -> "' || coalesce(v_unit, '-') || '"');
    end if;
    if coalesce(v_existing.stock_awal, 0) is distinct from p_stock_awal then
      v_diffs := array_append(v_diffs, 'Stok Awal ' || coalesce(v_existing.stock_awal, 0)::text || ' -> ' || p_stock_awal::text);
    end if;
    if v_existing.average_price is distinct from p_average_price then
      v_diffs := array_append(v_diffs, 'Harga ' || coalesce(v_existing.average_price::text, '-') || ' -> ' || coalesce(p_average_price::text, '-'));
    end if;

    if coalesce(array_length(v_diffs, 1), 0) = 0 then
      raise exception 'NO_CHANGES';
    end if;

    update public.sheet_hk_items
    set
      item_name = v_name,
      unit = v_unit,
      stock_awal = p_stock_awal,
      average_price = p_average_price,
      opening_locked = opening_locked or (coalesce(v_existing.stock_awal, 0) is distinct from p_stock_awal),
      price_locked = price_locked or (v_existing.average_price is distinct from p_average_price),
      metadata_locked = metadata_locked or (v_existing.item_name is distinct from v_name) or (v_existing.unit is distinct from v_unit),
      version = version + 1,
      updated_at = now()
    where id = v_existing.id;

    v_item_id := v_existing.id;

    perform public.recalc_web_stock_month(v_prop, p_store, v_month);

    select stock_akhir into v_after_closing
    from public.sheet_hk_items
    where id = v_item_id;

    perform public._append_sheet_audit_log(
      v_prop,
      'stock',
      p_store,
      v_month::text,
      'item_update',
      'item',
      v_item_id::text,
      v_code,
      v_name,
      'Koreksi / Opname barang: ' || array_to_string(v_diffs, '; '),
      v_reason,
      jsonb_build_object(
        'item_code', v_existing.item_code,
        'item_name', v_existing.item_name,
        'unit', v_existing.unit,
        'stock_awal', v_existing.stock_awal,
        'average_price', v_existing.average_price,
        'stock_akhir', v_existing.stock_akhir,
        'version', v_existing.version
      ),
      jsonb_build_object(
        'item_code', v_code,
        'item_name', v_name,
        'unit', v_unit,
        'stock_awal', p_stock_awal,
        'average_price', p_average_price,
        'stock_akhir', v_after_closing,
        'version', v_existing.version + 1
      )
    );
  else
    select coalesce(max(row_no), 0) + 1
    into v_next_row
    from public.sheet_hk_items
    where property_id = v_prop and store = p_store and period_month = v_month;

    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit,
      stock_awal, total_in, total_out, stock_akhir, average_price, stock_value, version,
      opening_locked, price_locked, metadata_locked
    )
    values (
      v_prop,
      p_store,
      v_month,
      v_next_row,
      v_code,
      v_name,
      v_unit,
      p_stock_awal,
      0,
      0,
      p_stock_awal,
      p_average_price,
      case when p_average_price is not null then p_stock_awal * p_average_price else null end,
      1,
      true,
      true,
      true
    )
    returning id into v_item_id;

    delete from public.sheet_hk_deleted_items
    where property_id = v_prop and store = p_store and period_month = v_month and item_code = v_code;

    perform public.recalc_web_stock_month(v_prop, p_store, v_month);

    perform public._append_sheet_audit_log(
      v_prop,
      'stock',
      p_store,
      v_month::text,
      'item_create',
      'item',
      v_item_id::text,
      v_code,
      v_name,
      'Tambah barang baru: ' || v_name || ' (' || v_code || '), Stok Awal ' || p_stock_awal::text
        || coalesce(' ' || v_unit, '')
        || coalesce(', Harga Rp ' || p_average_price::text, ''),
      left(
        case
          when v_reason is not null and length(v_reason) >= 3 then v_reason
          when v_reason is not null then 'Tambah barang baru: ' || v_reason
          else 'Tambah barang baru di web'
        end,
        300
      ),
      null,
      jsonb_build_object(
        'item_code', v_code,
        'item_name', v_name,
        'unit', v_unit,
        'stock_awal', p_stock_awal,
        'average_price', p_average_price,
        'stock_akhir', p_stock_awal
      )
    );
  end if;

  return jsonb_build_object(
    'period_month', v_month,
    'item_code', v_code,
    'created', v_is_new
  );
end;
$$;

revoke all on function public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, int, text, text) from public, anon;
grant execute on function public.upsert_web_stock_item(text, date, text, text, text, numeric, numeric, int, text, text) to authenticated;
