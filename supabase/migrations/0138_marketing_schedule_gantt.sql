-- 0138_marketing_schedule_gantt.sql
-- Jadwal Marketing berbentuk Gantt Chart hierarkis (program -> promo/event -> breakdown sub-tugas)
-- untuk seluruh akun operasional dan departemen Sanghyang Analytics KECUALI Direksi (owner, direksi).
-- GM (gm) memiliki akses baca-saja penuh (diblokir di RLS dan trigger trg_block_readonly_write).
-- Semua departemen lain dapat mengisi dan memecah (breakdown) rencana promo/event outlet masing-masing
-- maupun menautkan sub-tugas pada promo yang terpantau otomatis dari media sosial.
--
-- Diterapkan ke PostgreSQL lokal terlebih dahulu; panduan rollout produksi dicatat di docs/plans/ROLLOUT_PRODUKSI.md.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Helper boolean RBAC anti-NULL (selaras dengan capabilities.ts)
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
     and not coalesce(public._is_dashboard_only_user(p_username), false);
$$;

revoke all on function public._can_access_marketing_schedule(text) from public, anon;
grant execute on function public._can_access_marketing_schedule(text) to authenticated, service_role;

create or replace function public._can_edit_marketing_schedule(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(public._can_access_marketing_schedule(p_username), false)
     and not coalesce(public._is_readonly_user(p_username), false);
$$;

revoke all on function public._can_edit_marketing_schedule(text) from public, anon;
grant execute on function public._can_edit_marketing_schedule(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Tabel utama jadwal marketing (hierarkis + OCC + pelacakan sosmed idempoten)
-- ---------------------------------------------------------------------------

create table if not exists public.marketing_schedule_items (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  parent_id uuid references public.marketing_schedule_items(id) on delete cascade,
  depends_on_id uuid references public.marketing_schedule_items(id) on delete set null,
  outlet_key text not null check (
    outlet_key in (
      'resort',
      'sunset-grill',
      'dbistro',
      'dbar',
      'dragon-beach-club',
      'dspa',
      'banquet',
      'sport-recreation',
      'all-outlets'
    )
  ),
  item_kind text not null default 'promo' check (
    item_kind in ('program', 'promo', 'event', 'task', 'milestone')
  ),
  campaign_category text not null default '' check (
    campaign_category in (
      '',
      'harga_spesial',
      'potongan_harga',
      'paket_bundling',
      'bonus_tambahan',
      'brand_awareness',
      'kontes_hadiah',
      'program_member',
      'kerja_sama_mitra',
      'produk_baru',
      'acara_live_music',
      'wellness_relaksasi',
      'postingan_sosmed_tayang',
      'product_education',
      'fnb_kuliner',
      'keluarga_anak',
      'acara_terjadwal'
    )
  ),
  title text not null check (length(trim(title)) between 1 and 200),
  description text not null default '' check (length(description) <= 4000),
  start_date date not null,
  end_date date not null,
  status text not null default 'planned' check (
    status in ('planned', 'in_progress', 'active', 'completed', 'on_hold', 'cancelled')
  ),
  progress_pct integer not null default 0 check (progress_pct between 0 and 100),
  pic_name text not null default '' check (length(pic_name) <= 100),
  channel text not null default '' check (length(channel) <= 160),
  source_type text not null default 'manual' check (source_type in ('manual', 'social_sync')),
  source_platform text check (
    source_platform is null
    or source_platform in ('instagram', 'tiktok', 'facebook', 'website', 'social_promo_events')
  ),
  source_ref text check (source_ref is null or length(trim(source_ref)) between 1 and 240),
  source_url text check (
    source_url is null
    or (
      length(source_url) <= 1024
      and source_url ~* '^https?://[^[:space:]/?#]+\.[^[:space:]/?#]+(/[^\s]*)?$'
      and source_url !~* '^https?://[^/?#]*@'
      and source_url !~* '^https?://(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.|\[::1\]|\[f[cd][0-9a-f]{2}:|\[fe[89ab][0-9a-f]:|\[::ffff:)'
      and source_url !~* '^https?://[^/?#]*\.(localhost|local|internal)(:|/|$)'
    )
  ),
  is_archived boolean not null default false,
  user_edited boolean not null default false,
  sort_order integer not null default 0,
  version integer not null default 1 check (version >= 1),
  created_by text not null default '' check (length(created_by) <= 120),
  updated_by text not null default '' check (length(updated_by) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint marketing_schedule_date_order_chk check (end_date >= start_date),
  constraint marketing_schedule_no_self_parent_chk check (parent_id is null or parent_id <> id),
  constraint marketing_schedule_no_self_dep_chk check (depends_on_id is null or depends_on_id <> id)
);

create index if not exists idx_marketing_schedule_prop_dates
  on public.marketing_schedule_items (property_id, start_date, end_date);

create index if not exists idx_marketing_schedule_prop_parent
  on public.marketing_schedule_items (property_id, parent_id, sort_order, start_date);

create index if not exists idx_marketing_schedule_prop_outlet
  on public.marketing_schedule_items (property_id, outlet_key, start_date);

create unique index if not exists uq_marketing_schedule_prop_source_ref
  on public.marketing_schedule_items (property_id, source_ref)
  where source_ref is not null;

-- Idempoten untuk basis data yang sudah pernah menerapkan versi awal 0138:
alter table public.marketing_schedule_items
  add column if not exists is_archived boolean not null default false;

alter table public.marketing_schedule_items
  add column if not exists campaign_category text not null default '';

alter table public.marketing_schedule_items
  drop constraint if exists marketing_schedule_items_campaign_category_check;

alter table public.marketing_schedule_items
  add constraint marketing_schedule_items_campaign_category_check check (
    campaign_category in (
      '',
      'harga_spesial',
      'potongan_harga',
      'paket_bundling',
      'bonus_tambahan',
      'brand_awareness',
      'kontes_hadiah',
      'program_member',
      'kerja_sama_mitra',
      'produk_baru',
      'acara_live_music',
      'wellness_relaksasi',
      'postingan_sosmed_tayang',
      'product_education',
      'fnb_kuliner',
      'keluarga_anak',
      'acara_terjadwal'
    )
  );

alter table public.marketing_schedule_items
  drop constraint if exists marketing_schedule_items_source_url_check;

alter table public.marketing_schedule_items
  add constraint marketing_schedule_items_source_url_check check (
    source_url is null
    or (
      length(source_url) <= 1024
      and source_url ~* '^https?://[^[:space:]/?#]+\.[^[:space:]/?#]+(/[^\s]*)?$'
      and source_url !~* '^https?://[^/?#]*@'
      and source_url !~* '^https?://(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.|\[::1\]|\[f[cd][0-9a-f]{2}:|\[fe[89ab][0-9a-f]:|\[::ffff:)'
      and source_url !~* '^https?://[^/?#]*\.(localhost|local|internal)(:|/|$)'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Trigger validasi hierarki anti-siklus, batas kedalaman <= 4, dan lintas properti
-- ---------------------------------------------------------------------------

create or replace function public._validate_marketing_schedule_item()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_parent_prop uuid;
  v_parent_archived boolean;
  v_dep_prop uuid;
  v_dep_archived boolean;
  v_has_cycle boolean := false;
  v_has_dep_cycle boolean := false;
  v_ancestor_depth integer := 0;
  v_descendant_depth integer := 0;
begin
  new.title := trim(new.title);
  new.pic_name := trim(coalesce(new.pic_name, ''));
  new.channel := trim(coalesce(new.channel, ''));
  new.updated_at := now();

  -- Baris yang sedang diarsipkan tidak divalidasi sebagai simpul aktif baru.
  if coalesce(new.is_archived, false) then
    return new;
  end if;

  -- Serialisasi validasi graf pohon & ketergantungan per properti agar transaksi konkuren READ COMMITTED
  -- tidak dapat membentuk siklus parent_id/depends_on_id atau menembus batas kedalaman 4 tingkat.
  if new.parent_id is not null or new.depends_on_id is not null then
    perform pg_advisory_xact_lock(hashtext('marketing_schedule_tree:' || new.property_id::text));
  end if;

  if new.parent_id is not null then
    select property_id, is_archived into v_parent_prop, v_parent_archived
    from public.marketing_schedule_items
    where id = new.parent_id;

    if v_parent_prop is null or coalesce(v_parent_archived, false) then
      raise exception 'Induk jadwal (parent_id) tidak ditemukan.' using errcode = '23503';
    end if;
    if v_parent_prop <> new.property_id then
      raise exception 'Induk jadwal harus berada pada properti yang sama.' using errcode = '23514';
    end if;

    with recursive ancestors(aid, pid, depth) as (
      select id, parent_id, 1
      from public.marketing_schedule_items
      where id = new.parent_id and is_archived = false
      union all
      select m.id, m.parent_id, a.depth + 1
      from public.marketing_schedule_items m
      join ancestors a on m.id = a.pid
      where a.depth < 12 and m.is_archived = false
    )
    select
      coalesce(bool_or(aid = new.id), false),
      coalesce(max(depth), 0)
    into v_has_cycle, v_ancestor_depth
    from ancestors;

    if v_has_cycle then
      raise exception 'Hierarki jadwal tidak boleh membentuk siklus (loop).' using errcode = '23514';
    end if;

    if tg_op = 'UPDATE' then
      with recursive descendants(did, depth) as (
        select id, 1
        from public.marketing_schedule_items
        where parent_id = new.id and is_archived = false
        union all
        select m.id, d.depth + 1
        from public.marketing_schedule_items m
        join descendants d on m.parent_id = d.did
        where d.depth < 12 and m.is_archived = false
      )
      select coalesce(max(depth), 0)
      into v_descendant_depth
      from descendants;
    end if;

    if (v_ancestor_depth + 1 + v_descendant_depth) > 4 then
      raise exception 'Kedalaman breakdown jadwal maksimal 4 tingkat.' using errcode = '23514';
    end if;
  end if;

  if new.depends_on_id is not null then
    select property_id, is_archived into v_dep_prop, v_dep_archived
    from public.marketing_schedule_items
    where id = new.depends_on_id;

    if v_dep_prop is null or coalesce(v_dep_archived, false) then
      raise exception 'Tugas pendahulu (depends_on_id) tidak ditemukan.' using errcode = '23503';
    end if;
    if v_dep_prop <> new.property_id then
      raise exception 'Tugas pendahulu harus berada pada properti yang sama.' using errcode = '23514';
    end if;

    with recursive dep_chain(did, next_dep) as (
      select id, depends_on_id
      from public.marketing_schedule_items
      where id = new.depends_on_id and is_archived = false
      union all
      select m.id, m.depends_on_id
      from public.marketing_schedule_items m
      join dep_chain c on m.id = c.next_dep
      where m.is_archived = false
    ) cycle did set is_cycle using path
    select coalesce(bool_or(did = new.id or is_cycle), false)
    into v_has_dep_cycle
    from dep_chain;

    if v_has_dep_cycle then
      raise exception 'Ketergantungan jadwal tidak boleh membentuk siklus (loop).' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public._validate_marketing_schedule_item() from public, anon;
grant execute on function public._validate_marketing_schedule_item() to authenticated, service_role;

drop trigger if exists trg_validate_marketing_schedule_item on public.marketing_schedule_items;
create trigger trg_validate_marketing_schedule_item
  before insert or update on public.marketing_schedule_items
  for each row execute function public._validate_marketing_schedule_item();

drop trigger if exists trg_block_readonly_write on public.marketing_schedule_items;
create trigger trg_block_readonly_write
  before insert or update or delete on public.marketing_schedule_items
  for each statement execute function public._block_readonly_user_write();

-- ---------------------------------------------------------------------------
-- 4. RLS ketat (ENABLE + FORCE) dan hak akses minimum
-- ---------------------------------------------------------------------------

alter table public.marketing_schedule_items enable row level security;
alter table public.marketing_schedule_items force row level security;

drop policy if exists marketing_schedule_items_select on public.marketing_schedule_items;
create policy marketing_schedule_items_select on public.marketing_schedule_items
  for select to authenticated
  using (
    property_id = (select public.auth_property_id())
    and coalesce(public._can_access_marketing_schedule((select public._current_app_username())), false)
  );

drop policy if exists marketing_schedule_items_insert on public.marketing_schedule_items;
create policy marketing_schedule_items_insert on public.marketing_schedule_items
  for insert to authenticated
  with check (
    property_id = (select public.auth_property_id())
    and coalesce(public._can_edit_marketing_schedule((select public._current_app_username())), false)
  );

drop policy if exists marketing_schedule_items_update on public.marketing_schedule_items;
create policy marketing_schedule_items_update on public.marketing_schedule_items
  for update to authenticated
  using (
    property_id = (select public.auth_property_id())
    and coalesce(public._can_edit_marketing_schedule((select public._current_app_username())), false)
  )
  with check (
    property_id = (select public.auth_property_id())
    and coalesce(public._can_edit_marketing_schedule((select public._current_app_username())), false)
  );

drop policy if exists marketing_schedule_items_delete on public.marketing_schedule_items;
create policy marketing_schedule_items_delete on public.marketing_schedule_items
  for delete to authenticated
  using (
    property_id = (select public.auth_property_id())
    and coalesce(public._can_edit_marketing_schedule((select public._current_app_username())), false)
  );

revoke all on table public.marketing_schedule_items from public, anon;
grant select, insert, update, delete on table public.marketing_schedule_items to authenticated, service_role;

notify pgrst, 'reload schema';
