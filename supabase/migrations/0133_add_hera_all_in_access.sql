-- 0133_add_hera_all_in_access.sql
-- Keputusan pemilik (17 Des 2026): tambahkan akun Bu Hera (`hera`) pada tingkat akses `all_in`
-- sama seperti `awi` dan `trian` (semua gudang + DML, ubah/hapus data tersimpan Daily Inventory,
-- Buat WO/MR, dan lihat seluruh MR lintas departemen yang sudah disiapkan di 0132, tanpa Pengaturan admin).
-- Sumber kebenaran: `STAFF_ACCESS` di `src/lib/auth/capabilities.ts`; diuji otomatis oleh
-- `src/lib/auth/staff-access-parity.test.ts`.
-- Catatan:
-- - `_can_access_data_sheet_store` (0122): cabang `else` sudah memberi seluruh 20 gudang + DML.
-- - `_is_data_sheets_only_user` (0122): akun `all_in` bukan tampilan sederhana, tetap tidak masuk daftar.
-- - `_eng_access('create_wo')` (0121): sudah terbuka untuk seluruh akun non-baca-saja kecuali `fadil`.
-- - `_can_read_all_mr()` (0132): sudah mencantumkan `hera`.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Ubah/hapus data tersimpan Daily Inventory (0121 + hera)
-- ---------------------------------------------------------------------------

create or replace function public._can_edit_data_sheets(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) in ('farras', 'demon', 'awi', 'trian', 'hera');
$$;

revoke all on function public._can_edit_data_sheets(text) from public, anon;
grant execute on function public._can_edit_data_sheets(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Pengaturan admin: tolak akun non-developer (0122 + hera)
-- ---------------------------------------------------------------------------

create or replace function public._can_access_settings(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) <> ''
     and lower(trim(coalesce(p_username, ''))) not in ('awi', 'trian', 'hera', 'fadil', 'farhan', 'devita', 'gita', 'dian', 'rahadika', 'ajo', 'ridwan', 'supomo', 'vino', 'fadli', 'lantita', 'dewa', 'yudi', 'meli', 'romi', 'andri', 'fo', 'liani', 'friska', 'fela', 'gm', 'owner', 'direksi')
     and not public._is_data_sheets_only_user(p_username)
     and not public._is_readonly_user(p_username);
$$;

revoke all on function public._can_access_settings(text) from public, anon;
grant execute on function public._can_access_settings(text) to authenticated, service_role;
