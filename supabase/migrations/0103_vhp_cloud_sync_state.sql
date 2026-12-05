-- Status sinkronisasi otomatis VHP Cloud (100% read-only) dengan OCC (kolom version),
-- jejak provenans sumber ('vhp_cloud_readonly'), dan ringkasan ekspansi occupancy/finance bebas PII.
-- Diterapkan ke DB lokal terlebih dahulu; rollout produksi dicatat di docs/plans/ROLLOUT_PRODUKSI.md.

set local lock_timeout = '5s';

create table if not exists public.vhp_cloud_sync_state (
  property_id uuid not null references public.properties(id) on delete cascade,
  stream text not null check (stream in ('all', 'fo-turnover', 'pos-journal', 'fo-journal', 'receiving', 'occupancy', 'finance')),
  source text not null default 'vhp_cloud_readonly' check (source = 'vhp_cloud_readonly'),
  status text not null check (status in ('ok', 'partial', 'error')),
  business_date date,
  period_start date,
  period_end date,
  content_hash text,
  last_synced_at timestamptz not null default now(),
  last_changed_at timestamptz,
  summary jsonb not null default '{}'::jsonb,
  error text,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (property_id, stream)
);

create index if not exists idx_vhp_cloud_sync_state_prop_synced
  on public.vhp_cloud_sync_state (property_id, last_synced_at desc);

create index if not exists idx_weekly_meetings_prop_period
  on public.weekly_meetings (property_id, period_start, period_end);

alter table public.vhp_cloud_sync_state enable row level security;

drop policy if exists vhp_cloud_sync_state_read on public.vhp_cloud_sync_state;
create policy vhp_cloud_sync_state_read on public.vhp_cloud_sync_state
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and public._can_access_operational_data((select public._current_app_username()))
  );

revoke all on table public.vhp_cloud_sync_state from public, anon, authenticated;
grant select on table public.vhp_cloud_sync_state to authenticated;
grant select, insert, update, delete on table public.vhp_cloud_sync_state to service_role;
