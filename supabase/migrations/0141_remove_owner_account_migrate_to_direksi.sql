-- 0141_remove_owner_account_migrate_to_direksi.sql
-- Permintaan pemilik (28 Des 2026): hapus akun `owner` karena akun `direksi` sudah ada sebagai
-- satu-satunya akun resmi Direksi (khusus Dashboard `/` dan ubah sandi sendiri di `/pengaturan`).
-- Sumber kebenaran: `STAFF_ACCESS` di `src/lib/auth/capabilities.ts` dan `src/lib/auth/username.ts`;
-- diuji otomatis oleh `src/lib/auth/staff-access-parity.test.ts` dan `tests/unit/remove-owner-account-rls.test.ts`.
-- Catatan:
-- - Migrasi bersifat forward & idempoten:
--   * Kasus 1 (`owner@sanghyang-analytics.local` ada dan `direksi@sanghyang-analytics.local` belum ada):
--     pindahkan akun `owner` secara in-place ke `direksi@sanghyang-analytics.local` agar `id`,
--     `encrypted_password`, `email_confirmed_at`, `auth.identities`, `public.profiles`, dan
--     `public.user_password_escrow` tetap utuh tanpa lockout.
--   * Kasus 2 (keduanya sudah ada atau ada sisa `owner` di lingkungan uji):
--     bersihkan `eng_user_access`, `user_password_escrow`, `weekly_meetings.created_by`,
--     lalu hapus `owner@sanghyang-analytics.local` dari `auth.users`.
-- - Seluruh helper boolean RLS mengunci `set search_path = ''`, anti-NULL (fail-closed),
--   dan mencabut hak eksekusi dari `public, anon`.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Migrasi aman akun auth `owner@sanghyang-analytics.local` -> `direksi@sanghyang-analytics.local`
--    atau penghapusan bersih bila `direksi@sanghyang-analytics.local` sudah tersedia
-- ---------------------------------------------------------------------------

do $$
declare
  v_owner_id uuid;
  v_direksi_id uuid;
  v_rem_owner_id uuid;
  v_change_sets text[] := array[]::text[];
begin
  select id into v_owner_id
  from auth.users
  where lower(trim(email)) = 'owner@sanghyang-analytics.local'
  order by created_at asc
  limit 1;

  select id into v_direksi_id
  from auth.users
  where lower(trim(email)) = 'direksi@sanghyang-analytics.local'
  order by created_at asc
  limit 1;

  -- Kasus 1: hanya `owner@sanghyang-analytics.local` yang ada -> ubah in-place menjadi `direksi@sanghyang-analytics.local`
  if v_owner_id is not null and v_direksi_id is null then
    update auth.users
    set email = 'direksi@sanghyang-analytics.local',
        email_confirmed_at = coalesce(email_confirmed_at, now()),
        raw_user_meta_data = case
          when raw_user_meta_data ? 'email' then jsonb_set(
            raw_user_meta_data,
            '{email}',
            '"direksi@sanghyang-analytics.local"'::jsonb,
            true
          )
          else raw_user_meta_data
        end,
        updated_at = now()
    where id = v_owner_id;

    -- Bersihkan kolom alur ganti email GoTrue secara kondisional agar tetap aman di DB lokal minimal.
    v_change_sets := array[]::text[];
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'auth' and table_name = 'users' and column_name = 'email_change'
    ) then
      v_change_sets := array_append(v_change_sets, 'email_change = ''''');
    end if;
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'auth' and table_name = 'users' and column_name = 'email_change_token_new'
    ) then
      v_change_sets := array_append(v_change_sets, 'email_change_token_new = ''''');
    end if;
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'auth' and table_name = 'users' and column_name = 'email_change_token_current'
    ) then
      v_change_sets := array_append(v_change_sets, 'email_change_token_current = ''''');
    end if;
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'auth' and table_name = 'users' and column_name = 'email_change_confirm_status'
    ) then
      v_change_sets := array_append(v_change_sets, 'email_change_confirm_status = 0');
    end if;
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'auth' and table_name = 'users' and column_name = 'email_change_sent_at'
    ) then
      v_change_sets := array_append(v_change_sets, 'email_change_sent_at = null');
    end if;
    if coalesce(array_length(v_change_sets, 1), 0) > 0 then
      execute 'update auth.users set ' || array_to_string(v_change_sets, ', ') || ' where id = $1'
      using v_owner_id;
    end if;

    -- Di Supabase produksi, `auth.identities.email` adalah kolom generated dari `identity_data->>'email'`;
    -- perbarui `identity_data` (email, sub, email_verified) serta `provider_id` secara kondisional.
    if to_regclass('auth.identities') is not null then
      if exists (
        select 1 from information_schema.columns
        where table_schema = 'auth' and table_name = 'identities' and column_name = 'provider_id'
      ) then
        execute $sql$
          update auth.identities
          set provider_id = case
                when lower(trim(coalesce(provider_id, ''))) = 'owner@sanghyang-analytics.local' then $1::text
                else provider_id
              end,
              identity_data = coalesce(identity_data, '{}'::jsonb) || jsonb_build_object(
                'email', 'direksi@sanghyang-analytics.local',
                'sub', $1::text,
                'email_verified', true
              ),
              updated_at = now()
          where user_id = $1
            and provider = 'email'
        $sql$
        using v_owner_id;
      else
        execute $sql$
          update auth.identities
          set identity_data = coalesce(identity_data, '{}'::jsonb) || jsonb_build_object(
                'email', 'direksi@sanghyang-analytics.local',
                'sub', $1::text,
                'email_verified', true
              ),
              updated_at = now()
          where user_id = $1
            and provider = 'email'
        $sql$
        using v_owner_id;
      end if;
    end if;

    -- Cabut sesi aktif & refresh token lama agar token ber-email `owner` langsung dicabut di sisi auth.
    if to_regclass('auth.sessions') is not null then
      execute 'delete from auth.sessions where user_id = $1' using v_owner_id;
    end if;
    if to_regclass('auth.refresh_tokens') is not null then
      execute 'delete from auth.refresh_tokens where user_id = $1::text' using v_owner_id;
    end if;

    if to_regclass('public.user_password_escrow') is not null then
      if exists (
        select 1
        from public.user_password_escrow
        where lower(trim(username)) = 'owner'
      ) and not exists (
        select 1
        from public.user_password_escrow
        where lower(trim(username)) = 'direksi'
      ) then
        update public.user_password_escrow
        set username = 'direksi',
            version = version + 1,
            updated_at = now()
        where lower(trim(username)) = 'owner';
      else
        delete from public.user_password_escrow
        where lower(trim(username)) = 'owner';
      end if;
    end if;

    if to_regclass('public.eng_user_access') is not null then
      delete from public.eng_user_access
      where lower(trim(username)) = 'owner';
    end if;
  end if;

  -- Kasus 2 (atau pembersihan sisa): cabut sesi/token aktif, hapus `owner` dari tabel akses, arsip sandi, referensi FK, dan `auth.users`
  for v_rem_owner_id in
    select id
    from auth.users
    where lower(trim(email)) = 'owner@sanghyang-analytics.local'
  loop
    if to_regclass('auth.sessions') is not null then
      execute 'delete from auth.sessions where user_id = $1' using v_rem_owner_id;
    end if;
    if to_regclass('auth.refresh_tokens') is not null then
      execute 'delete from auth.refresh_tokens where user_id = $1::text' using v_rem_owner_id;
    end if;
  end loop;

  if to_regclass('public.eng_user_access') is not null then
    delete from public.eng_user_access
    where lower(trim(username)) = 'owner';
  end if;

  if to_regclass('public.user_password_escrow') is not null then
    delete from public.user_password_escrow
    where lower(trim(username)) = 'owner';
  end if;

  if to_regclass('public.weekly_meetings') is not null then
    update public.weekly_meetings
    set created_by = null
    where created_by in (
      select id
      from auth.users
      where lower(trim(email)) = 'owner@sanghyang-analytics.local'
    );
  end if;

  delete from auth.users
  where lower(trim(email)) = 'owner@sanghyang-analytics.local';
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Helper boolean anti-NULL: akun khusus Dashboard hanya `direksi`
-- ---------------------------------------------------------------------------

create or replace function public._is_dashboard_only_user(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('direksi');
$$;

revoke all on function public._is_dashboard_only_user(text) from public, anon;
grant execute on function public._is_dashboard_only_user(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Helper boolean anti-NULL: akun baca-saja hanya `gm` dan `direksi`
-- ---------------------------------------------------------------------------

create or replace function public._is_readonly_user(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('gm', 'direksi');
$$;

revoke all on function public._is_readonly_user(text) from public, anon;
grant execute on function public._is_readonly_user(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Helper boolean anti-NULL: Pengaturan admin (selaras 0140 + STAFF_ACCESS tanpa `owner`,
--    serta menolak email eksternal, UUID fallback, dan username pensiun secara eksplisit)
-- ---------------------------------------------------------------------------

create or replace function public._can_access_settings(p_username text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_u text := lower(trim(coalesce(p_username, '')));
begin
  if v_u = ''
     or position('@' in v_u) > 0
     or v_u ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or v_u = 'owner' then
    return false;
  end if;

  return lower(trim(coalesce(p_username, ''))) not in ('awi', 'trian', 'hera', 'amy', 'fadil', 'farhan', 'devita', 'gita', 'dian', 'rahadika', 'ajo', 'ridwan', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela', 'gm', 'direksi')
     and not coalesce(public._is_data_sheets_only_user(v_u), false)
     and not coalesce(public._is_strict_data_sheets_only_user(v_u), false)
     and not coalesce(public._is_readonly_user(v_u), false);
end;
$$;

revoke all on function public._can_access_settings(text) from public, anon;
grant execute on function public._can_access_settings(text) to authenticated, service_role;

notify pgrst, 'reload schema';
