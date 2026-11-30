-- Konsolidasi TikTok Ads ke Sanghyang Analytics (menggantikan tab Meta Ads yang belum terpakai).
-- Menyimpan status akun, daftar kampanye, dan metrik harian dari unggahan Ads Manager (.csv/.xlsx)
-- atau penarikan resmi TikTok Marketing API setelah Developer App disetujui.

create table if not exists public.tiktok_ads_account_state (
  property_id uuid primary key references public.properties(id) on delete cascade,
  advertiser_id text not null,
  advertiser_name text not null,
  balance numeric check (balance is null or balance >= 0),
  currency text not null default 'IDR',
  phone_verified boolean,
  pixel_count int check (pixel_count is null or pixel_count >= 0),
  observed_at timestamptz not null default now(),
  source text not null default 'upload' check (source in ('mcp', 'upload', 'api')),
  version int not null default 1
);

create table if not exists public.tiktok_ads_campaigns (
  property_id uuid not null references public.properties(id) on delete cascade,
  campaign_id text not null,
  campaign_name text not null,
  objective text not null default '',
  destination text not null default '',
  status text not null default 'DISABLE' check (status in ('ENABLE', 'DISABLE')),
  budget_mode text not null default '',
  budget numeric not null default 0 check (budget >= 0),
  schedule_start date,
  schedule_end date,
  has_ads boolean not null default false,
  note text,
  source text not null default 'upload' check (source in ('mcp', 'upload', 'api')),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key (property_id, campaign_id)
);

create table if not exists public.tiktok_ads_daily (
  property_id uuid not null references public.properties(id) on delete cascade,
  campaign_id text not null,
  campaign_name text not null,
  ad_date date not null,
  spend numeric not null default 0 check (spend >= 0),
  impressions bigint not null default 0 check (impressions >= 0),
  reach bigint not null default 0 check (reach >= 0),
  clicks bigint not null default 0 check (clicks >= 0),
  conversions bigint not null default 0 check (conversions >= 0),
  video_views bigint not null default 0 check (video_views >= 0),
  likes bigint not null default 0 check (likes >= 0),
  comments bigint not null default 0 check (comments >= 0),
  shares bigint not null default 0 check (shares >= 0),
  follows bigint not null default 0 check (follows >= 0),
  profile_visits bigint not null default 0 check (profile_visits >= 0),
  source text not null default 'upload' check (source in ('mcp', 'upload', 'api')),
  imported_at timestamptz not null default now(),
  imported_by uuid references auth.users(id) on delete set null,
  primary key (property_id, campaign_id, ad_date)
);

create index if not exists idx_tiktok_ads_daily_property_date
  on public.tiktok_ads_daily (property_id, ad_date desc);

alter table public.tiktok_ads_account_state enable row level security;
alter table public.tiktok_ads_campaigns enable row level security;
alter table public.tiktok_ads_daily enable row level security;

drop policy if exists tiktok_ads_account_state_read on public.tiktok_ads_account_state;
create policy tiktok_ads_account_state_read on public.tiktok_ads_account_state
  for select to authenticated using (property_id = (select public.auth_property_id()));
drop policy if exists tiktok_ads_account_state_write on public.tiktok_ads_account_state;
create policy tiktok_ads_account_state_write on public.tiktok_ads_account_state
  for all to authenticated
  using (property_id = (select public.auth_property_id()))
  with check (property_id = (select public.auth_property_id()));

drop policy if exists tiktok_ads_campaigns_read on public.tiktok_ads_campaigns;
create policy tiktok_ads_campaigns_read on public.tiktok_ads_campaigns
  for select to authenticated using (property_id = (select public.auth_property_id()));
drop policy if exists tiktok_ads_campaigns_write on public.tiktok_ads_campaigns;
create policy tiktok_ads_campaigns_write on public.tiktok_ads_campaigns
  for all to authenticated
  using (property_id = (select public.auth_property_id()))
  with check (property_id = (select public.auth_property_id()));

drop policy if exists tiktok_ads_daily_read on public.tiktok_ads_daily;
create policy tiktok_ads_daily_read on public.tiktok_ads_daily
  for select to authenticated using (property_id = (select public.auth_property_id()));
drop policy if exists tiktok_ads_daily_write on public.tiktok_ads_daily;
create policy tiktok_ads_daily_write on public.tiktok_ads_daily
  for all to authenticated
  using (property_id = (select public.auth_property_id()))
  with check (property_id = (select public.auth_property_id()));

revoke all on table public.tiktok_ads_account_state from public, anon, authenticated;
revoke all on table public.tiktok_ads_campaigns from public, anon, authenticated;
revoke all on table public.tiktok_ads_daily from public, anon, authenticated;

grant select, insert, update, delete on public.tiktok_ads_account_state to authenticated, service_role;
grant select, insert, update, delete on public.tiktok_ads_campaigns to authenticated, service_role;
grant select, insert, update, delete on public.tiktok_ads_daily to authenticated, service_role;

-- Simpan laporan harian & kampanye TikTok Ads dalam satu transaksi idempoten untuk properti sesi aktif.
create or replace function public.upsert_tiktok_ads_report(
  p_daily jsonb,
  p_campaigns jsonb,
  p_source text default 'upload'
)
returns int
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prop uuid := public.auth_property_id();
  v_source text := case when p_source in ('mcp', 'upload', 'api') then p_source else 'upload' end;
  n int := 0;
begin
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

revoke execute on function public.upsert_tiktok_ads_report(jsonb, jsonb, text) from public, anon;
grant execute on function public.upsert_tiktok_ads_report(jsonb, jsonb, text) to authenticated;
