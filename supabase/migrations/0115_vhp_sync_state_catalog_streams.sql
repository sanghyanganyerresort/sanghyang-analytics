-- 0115: Perluas CHECK constraint stream pada public.vhp_cloud_sync_state
-- agar menerima stream katalog baca-saja 'inventory-master' dan 'pos-recipes'
-- berdampingan dengan seluruh stream operasional & 'pnl' (migrasi 0113).

set local lock_timeout = '5s';

alter table public.vhp_cloud_sync_state
  drop constraint if exists vhp_cloud_sync_state_stream_check;

alter table public.vhp_cloud_sync_state
  add constraint vhp_cloud_sync_state_stream_check
  check (
    stream in (
      'all',
      'fo-turnover',
      'pos-journal',
      'fo-journal',
      'receiving',
      'occupancy',
      'finance',
      'pnl',
      'inventory-master',
      'pos-recipes'
    )
  );
