-- Koreksi data stok Desember 2026 hasil audit terhadap PDF asli (data/raw/inventory_20261130/Inventory List Nov 2026.pdf).
--
-- CARA PAKAI:
-- 1. Bagian A (AKTIF): memperbaiki 18 hal yang 100% pasti (2 teknis + 16 koreksi/tambahan/hapus konfirmasi pemilik 8 Des 2026):
--    - sg_food: item_code '110??16' -> '1107716' (Tea Powder, dibuktikan dari Hal 11 baris 10 General Store di PDF yang sama);
--      Ati Ampla Ayam ('1100005') 0,32 -> 0,73; Cheddar Cheese ('1106014') 0,27 -> 0,87; French Fries ('1109008') 0,39 -> 0,79;
--      hapus 2 baris coretan tulisan tangan: Lobster ('SFW-LOBSTER') & Segitiga Biru ('SFW-SEGITIGA-BIRU').
--    - dbc: item_code '2201200' unit 'a Btl' -> 'Btl' dan nama barang "... & Cream" (salah potong kolom satuan);
--      Sprite Can 330ml ('2200126') 24 -> 21.
--    - eng: Paku 12 Cm ('4457021') 5,9 -> 3,9 dan Paku 7 Cm ('4457022') 5 -> 3.
--    - hk: Body Wash ('3302092') 4,15 -> 4,5; Bath Mat ('3316012') 130 + Bath mat putih ('HKW-BATH-MAT-PUTIH') 80 -> 210 (hapus duplikat putih);
--      Rak Piring IKEA ('3330026') 10 -> 49; Sapu Lidi ('3303017') 45 -> 15; Gula Sachet ('1107005') 0,652 -> 163;
--      Nescafe Classic ('1107724') 0,75 -> 45; tambahan Tambang Nilon ('5501065', Roll, 1) dari foto lembar HK Project.
--    - kitchen: Honje ('1104117') 0,6 -> 0,5.
--    - bar: hapus baris coretan tulisan tangan Tequila vibe ('BRW-TEQUILA-VIBE').
-- 2. Bagian B (DIKOMENTARI / OPSIONAL): templat lengkap koreksi angka konversi satuan (B1), dugaan salah baca/anomali (B2),
--    penghapusan baris yang dicoret di PDF (B3), dan perbaikan kode barang/ArtNo terpotong di scan Hal 10 (B4). Cocokkan dulu berkas PDF verifikasi
--    (docs/laporan/Verifikasi_Inventory_Nov2026_Manual.pdf) dengan printan fisik, lalu hapus tanda "-- " HANYA pada
--    perintah yang Bapak pastikan benar, dan jalankan di Supabase > SQL Editor.
-- 3. Di akhir blok, recalc_web_stock_month dipanggil untuk semua divisi yang berpotensi disentuh Bagian A maupun B
--    sehingga stock_akhir, stock_value, item_count, total_value, dan rollover bulan berikutnya selalu konsisten.
--
-- Semua berjalan dalam satu transaksi atomik dengan lock_timeout 5 detik.

do $$
declare
  v_prop uuid;
  v_n int;
  v_store text;
begin
  set local lock_timeout = '5s';

  select min(property_id::text)::uuid, count(distinct property_id) into v_prop, v_n
  from public.sheet_hk_items
  where period_month = date '2026-12-01';

  if v_n <> 1 then
    raise exception 'Data stok Desember 2026 berisi % properti; berhenti supaya tidak salah ubah.', v_n;
  end if;

  -- =========================================================================
  -- BAGIAN A: PERBAIKAN TEKNIS 100% PASTI (KODE & SATUAN)
  -- =========================================================================

  -- A1. SG Food Hal 14 baris 2: Tea Powder '110??16' -> '1107716' (sama dengan Hal 11 baris 10 General Store)
  update public.sheet_hk_movements
  set item_code = '1107716',
      updated_at = now()
  where property_id = v_prop
    and store = 'sg_food'
    and period_month = date '2026-12-01'
    and item_code = '110??16';

  update public.sheet_hk_items
  set item_code = '1107716',
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'sg_food'
    and period_month = date '2026-12-01'
    and item_code = '110??16';

  -- A2. DBC Hal 30 baris 5: Bailey's Irish CK6 Strawberries & Cream, satuan 'a Btl' -> 'Btl'
  update public.sheet_hk_items
  set item_name = 'Bailey''s Irish CK6 Strawberries & Cream',
      unit = 'Btl',
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'dbc'
    and period_month = date '2026-12-01'
    and item_code = '2201200'
    and unit = 'a Btl';

  -- A3. Engineering Hal 4 baris 33: Paku 12 Cm (konfirmasi pemilik 8 Des 2026: 5,9 -> 3,9)
  update public.sheet_hk_items
  set stock_awal = 3.9,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'eng'
    and period_month = date '2026-12-01'
    and item_code = '4457021';

  -- A4. Engineering Hal 4 baris 36: Paku 7 Cm (konfirmasi pemilik 8 Des 2026: 5 -> 3)
  update public.sheet_hk_items
  set stock_awal = 3,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'eng'
    and period_month = date '2026-12-01'
    and item_code = '4457022';

  -- A5. HK Hal 7 baris 18: Body Wash (Bath Gel) (konfirmasi pemilik 8 Des 2026: 4,15 -> 4,5)
  update public.sheet_hk_items
  set stock_awal = 4.5,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'hk'
    and period_month = date '2026-12-01'
    and item_code = '3302092';

  -- A6. HK Hal 7 baris 12 + 58: gabungkan Bath mat (putih) 80 ke Bath Mat 130 -> total 210, lalu hapus baris putih jika tanpa mutasi
  update public.sheet_hk_items
  set stock_awal = 210,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'hk'
    and period_month = date '2026-12-01'
    and item_code = '3316012';

  delete from public.sheet_hk_items i
  where i.property_id = v_prop
    and i.store = 'hk'
    and i.period_month = date '2026-12-01'
    and i.item_code = 'HKW-BATH-MAT-PUTIH'
    and not exists (
      select 1 from public.sheet_hk_movements m
      where m.property_id = i.property_id
        and m.store = i.store
        and m.period_month = i.period_month
        and m.item_code = i.item_code
    );

  -- A7. HK Hal 8 baris 45: Rak Piring (cutleris plastik) IKEA (konfirmasi pemilik 8 Des 2026: 10 -> 49)
  update public.sheet_hk_items
  set stock_awal = 49,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'hk'
    and period_month = date '2026-12-01'
    and item_code = '3330026';

  -- A8. HK Hal 8 baris 50: Sapu Lidi (konfirmasi pemilik 8 Des 2026: 45 -> 15)
  update public.sheet_hk_items
  set stock_awal = 15,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'hk'
    and period_month = date '2026-12-01'
    and item_code = '3303017';

  -- A9. HK Hal 17 baris 1: Gula Sachet @250sac /pack (konfirmasi pemilik 8 Des 2026: 0,652 -> 163)
  update public.sheet_hk_items
  set stock_awal = 163,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'hk'
    and period_month = date '2026-12-01'
    and item_code = '1107005';

  -- A10. HK Hal 17 baris 3: Nescafe Classic Sac 1,5Gr @60sac /pack (konfirmasi pemilik 8 Des 2026: 0,75 -> 45)
  update public.sheet_hk_items
  set stock_awal = 45,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'hk'
    and period_month = date '2026-12-01'
    and item_code = '1107724';

  -- A11. HK Project (lembar tambahan foto pemilik 8 Des 2026): Tambang Nilon ('5501065', Roll, isi 1, stok awal 1)
  if exists (
    select 1 from public.sheet_hk_items
    where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '5501065'
  ) then
    update public.sheet_hk_items
    set item_name = 'Tambang Nilon',
        unit = 'Roll',
        content = 1,
        stock_awal = 1,
        version = version + 1,
        updated_at = now()
    where property_id = v_prop
      and store = 'hk'
      and period_month = date '2026-12-01'
      and item_code = '5501065';
  else
    insert into public.sheet_hk_items (
      property_id, store, period_month, row_no, item_code, item_name, unit, content,
      stock_awal, total_in, total_out, stock_akhir, average_price, last_price, stock_value,
      opening_locked, price_locked, metadata_locked
    )
    select
      v_prop, 'hk', date '2026-12-01',
      coalesce(max(row_no), 0) + 1,
      '5501065', 'Tambang Nilon', 'Roll', 1,
      1, 0, 0, 1, null, null, null,
      true, false, true
    from public.sheet_hk_items
    where property_id = v_prop
      and store = 'hk'
      and period_month = date '2026-12-01';
  end if;

  -- A12. SG Food Hal 12 baris 2: Ati Ampla Ayam (konfirmasi pemilik 8 Des 2026: 0,32 -> 0,73)
  update public.sheet_hk_items
  set stock_awal = 0.73,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'sg_food'
    and period_month = date '2026-12-01'
    and item_code = '1100005';

  -- A13. SG Food Hal 12 baris 22: Cheddar Cheese @1Kg (konfirmasi pemilik 8 Des 2026: 0,27 -> 0,87)
  update public.sheet_hk_items
  set stock_awal = 0.87,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'sg_food'
    and period_month = date '2026-12-01'
    and item_code = '1106014';

  -- A14. SG Food Hal 12 baris 42: French Fries @1kg (konfirmasi pemilik 8 Des 2026: 0,39 -> 0,79)
  update public.sheet_hk_items
  set stock_awal = 0.79,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'sg_food'
    and period_month = date '2026-12-01'
    and item_code = '1109008';

  -- A15. Main Kitchen Hal 20 baris 16: Honje (konfirmasi pemilik 8 Des 2026: 0,6 -> 0,5)
  update public.sheet_hk_items
  set stock_awal = 0.5,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'kitchen'
    and period_month = date '2026-12-01'
    and item_code = '1104117';

  -- A16. SG Food Hal 13#58 Lobster & Hal 14#16 Segitiga Biru (konfirmasi pemilik 8 Des 2026: hapus 2 baris tulisan tangan yang dicoret; aman tanpa mutasi)
  delete from public.sheet_hk_items i
  where i.property_id = v_prop
    and i.store = 'sg_food'
    and i.period_month = date '2026-12-01'
    and i.item_code in ('SFW-LOBSTER', 'SFW-SEGITIGA-BIRU')
    and not exists (
      select 1 from public.sheet_hk_movements m
      where m.property_id = i.property_id
        and m.store = i.store
        and m.period_month = i.period_month
        and m.item_code = i.item_code
    );

  -- A17. d'Bar Store Hal 29#27 Tequila vibe (konfirmasi pemilik 8 Des 2026: hapus baris tulisan tangan yang dicoret; aman tanpa mutasi)
  delete from public.sheet_hk_items i
  where i.property_id = v_prop
    and i.store = 'bar'
    and i.period_month = date '2026-12-01'
    and i.item_code = 'BRW-TEQUILA-VIBE'
    and not exists (
      select 1 from public.sheet_hk_movements m
      where m.property_id = i.property_id
        and m.store = i.store
        and m.period_month = i.period_month
        and m.item_code = i.item_code
    );

  -- A18. Dragon Beach Club (DBC) Hal 30 baris 31: Sprite Can 330ml (konfirmasi pemilik 8 Des 2026: 24 -> 21)
  update public.sheet_hk_items
  set stock_awal = 21,
      version = version + 1,
      updated_at = now()
  where property_id = v_prop
    and store = 'dbc'
    and period_month = date '2026-12-01'
    and item_code = '2200126';

  -- =========================================================================
  -- BAGIAN B1: KONVERSI SATUAN (CEK PRINTAN FISIK DULU SEBELUM BUKA KOMENTAR)
  -- =========================================================================

  -- Hal 2#9  [eng] 4499316 Aspal Cair 5Kg (Unit Jrg=5kg, Cur 1.5, PDF tulis "2 kg" = 0.4 Jrg; di DB = 2 Jrg):
  -- update public.sheet_hk_items set stock_awal = 0.4, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'eng' and period_month = date '2026-12-01' and item_code = '4499316';

  -- Hal 7#18 [hk] 3302092 Body Wash (Bath Gel): SUDAH PINDAH KE BAGIAN A5 (4,5 atas konfirmasi pemilik 8 Des 2026).

  -- Hal 8#3  [hk]  3302058 Kaporit 90 % (Mesh) (Unit Pail=50kg, Cur 2, PDF tulis "2 kg" = 0.04 Pail; di DB = 2 Pail):
  -- update public.sheet_hk_items set stock_awal = 0.04, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '3302058';

  -- Hal 8#57 [hk]  3304139 Shampoo 20 Liter (Unit Jrg=20L, Cur 1, PDF tulis "20" = 20 liter = 1 Jrg; di DB = 20 Jrg):
  -- update public.sheet_hk_items set stock_awal = 1, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '3304139';

  -- Hal 3#2  [eng] 4454112 Freon R22 (Unit Can=13.6kg, Cur 1.036, PDF tulis 8,78 -> bila kg = 0.646 Can; di DB = 8.78):
  -- update public.sheet_hk_items set stock_awal = 0.646, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'eng' and period_month = date '2026-12-01' and item_code = '4454112';

  -- Hal 3#3  [eng] 4454099 Freon R32 (Unit Can=13.6kg, Cur 0.752, PDF tulis 7.89 -> bila kg = 0.580 Can; di DB = 7.89):
  -- update public.sheet_hk_items set stock_awal = 0.580, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'eng' and period_month = date '2026-12-01' and item_code = '4454099';

  -- Hal 3#4  [eng] 4454101 Freon R410A (Unit Can=13.6kg, Cur 0.924, PDF tulis 12.00 -> bila kg = 0.882 Can; di DB = 12):
  -- update public.sheet_hk_items set stock_awal = 0.882, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'eng' and period_month = date '2026-12-01' and item_code = '4454101';

  -- =========================================================================
  -- BAGIAN B2: DUGAAN SALAH BACA & ANOMALI (GANTI ANGKA SESUAI PRINTAN FISIK)
  -- =========================================================================

  -- Hal 30#37 [dbc] 2201051 Vodka Gilbey's 700ml: SUDAH DIKONFIRMASI PEMILIK 8 DES 2026 = DBC OK selain Sprite Can 330ml (tetap 3,7).

  -- Hal 8#40  [hk]  3302131 Porcelain Cleaner 1 Liter FAAZ (Cur 11; di DB = 65; cek apakah 5 atau 6.5):
  -- update public.sheet_hk_items set stock_awal = 5, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '3302131';

  -- Hal 8#50 [hk] 3303017 Sapu Lidi: SUDAH PINDAH KE BAGIAN A8 (15 atas konfirmasi pemilik 8 Des 2026).

  -- Hal 16#16 [dbc] 1103001 Melon & Hal 16#1 [dbc] 1109014 Bakso Sapi: SUDAH DIKONFIRMASI PEMILIK 8 DES 2026 = DBC OK selain Sprite Can 330ml.

  -- Hal 18#1  [spa] 1107862 Bunga Rosela Merah Kering: SUDAH DIKONFIRMASI PEMILIK 8 DES 2026 = OK (tetap 5,5, tidak perlu diubah).

  -- Hal 8#35  [hk]  3316005 Pillow Case (Act dicoret total, DB diisi 797 dari Remarks "(797) 1(00)"; sesuaikan bila perlu):
  -- update public.sheet_hk_items set stock_awal = 797, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '3316005';

  -- Hal 1#9   [eng] 3321083 Ember Kecil (Cur 10, Remarks "Dermaga SG"; di DB = 10; cek apakah 0):
  -- update public.sheet_hk_items set stock_awal = 0, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'eng' and period_month = date '2026-12-01' and item_code = '3321083';

  -- Hal 6#8   [eng] 5501063 Besi 6 MM (Cur 7, Remarks "Dermaga SG"; di DB = 0; cek apakah 10):
  -- update public.sheet_hk_items set stock_awal = 10, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'eng' and period_month = date '2026-12-01' and item_code = '5501063';

  -- Hal 13#54 [sg_food] 1106010 Susu Kental Manis @385ml: SUDAH DIKONFIRMASI PEMILIK 8 DES 2026 = 16 (sama dengan DB, tidak perlu diubah).

  -- Hal 24#1  [hk]  2200004 Air Mineral 19 Ltr (Cur 14 Gln, kolom Act kosong di PDF; di DB = NULL — ganti angka sesuai stok fisik bila tidak kosong):
  -- update public.sheet_hk_items set stock_awal = 14, version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '2200004';

  -- Hal 29#9  [bar] 2200005 Coca Cola Slim 250ml: SUDAH DIKONFIRMASI PEMILIK 8 DES 2026 = d'Bar Store OK selain hapus Tequila vibe.

  -- Hal 31#7  [main] 2200005 Coca Cola Slim 250ml: SUDAH DIKONFIRMASI PEMILIK 8 DES 2026 = General Store OK (tetap 0, tidak perlu diubah).

  -- =========================================================================
  -- BAGIAN B3: OPSIONAL — HAPUS 8 BARIS YANG DICORET DI PDF (AMAN: CEK TANPA MUTASI)
  -- =========================================================================
  -- Hanya buka komentar bila Bapak ingin baris yang dicoret di kertas fisik dikeluarkan dari stok aktif Desember 2026.
  -- delete from public.sheet_hk_items i
  -- where i.property_id = v_prop
  --   and i.period_month = date '2026-12-01'
  --   and (i.store, i.item_code) in (
  --     ('eng', '3999004'),            -- Hal 1#17  Sarung Tangan (di DB = 0, dicoret di PDF)
  --     ('eng', '4456272'),            -- Hal 3#25  Karet Kopling Pompa EBARA dia 170mm (di DB = NULL)
  --     ('hk', '3304138'),             -- Hal 7#11  Bath Gel 20 Liter (di DB = NULL)
  --     ('hk', '3305109'),             -- Hal 7#23  Captain Order (panah -> FNB, di DB = NULL)
  --     ('hk', '3303100'),             -- Hal 8#31  Pembersih Lantai 700ml Sereh SOS (di DB = NULL)
  --     -- Hal 13#58 SFW-LOBSTER & Hal 14#16 SFW-SEGITIGA-BIRU: SUDAH PINDAH KE BAGIAN A16 (konfirmasi hapus pemilik 8 Des 2026).
  --     -- Hal 29#27 BRW-TEQUILA-VIBE: SUDAH PINDAH KE BAGIAN A17 (konfirmasi hapus pemilik 8 Des 2026).
  --   )
  --   and not exists (
  --     select 1 from public.sheet_hk_movements m
  --     where m.property_id = i.property_id
  --       and m.store = i.store
  --       and m.period_month = i.period_month
  --       and m.item_code = i.item_code
  --   );

  -- =========================================================================
  -- BAGIAN B4: KOREKSI KODE BARANG (ARTNO) TERPOTONG DI SCAN HAL 10 (HK)
  -- =========================================================================
  -- Dua barang di Hal 10 HK Engineering terpotong tepi kirinya di pindaian sehingga digit depan ditebak.
  -- Bila kode di printan fisik berbeda dari tebakan di DB, ganti 'GANTI_KODE_ASLI' dengan kode VHP sebenarnya
  -- lalu buka komentar untuk memperbarui baik sheet_hk_movements maupun sheet_hk_items.
  -- Catatan: indeks unik idx_sheet_hk_items_unique_code otomatis menolak transaksi bila kode baru sudah dipakai barang lain di HK Des 2026.

  -- Hal 10#19 [hk] Kunci Duplikat (terbaca ...51048, di DB ditebak '4451048'):
  -- update public.sheet_hk_movements
  -- set item_code = 'GANTI_KODE_ASLI', updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '4451048';
  -- update public.sheet_hk_items
  -- set item_code = 'GANTI_KODE_ASLI', version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '4451048';

  -- Hal 10#36 [hk] Tambang Goni 10mm (terbaca ...499280, di DB ditebak '4499280'):
  -- update public.sheet_hk_movements
  -- set item_code = 'GANTI_KODE_ASLI', updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '4499280';
  -- update public.sheet_hk_items
  -- set item_code = 'GANTI_KODE_ASLI', version = version + 1, updated_at = now()
  -- where property_id = v_prop and store = 'hk' and period_month = date '2026-12-01' and item_code = '4499280';

  -- Pengaman: batalkan seluruh transaksi bila templat Bagian B4 dibuka tanpa mengganti placeholder 'GANTI_KODE_ASLI'.
  if exists (
    select 1 from public.sheet_hk_items
    where property_id = v_prop
      and period_month = date '2026-12-01'
      and item_code like 'GANTI_KODE%'
  ) or exists (
    select 1 from public.sheet_hk_movements
    where property_id = v_prop
      and period_month = date '2026-12-01'
      and item_code like 'GANTI_KODE%'
  ) then
    raise exception 'Templat Bagian B4 dibuka tanpa mengganti placeholder GANTI_KODE_ASLI; transaksi dibatalkan.';
  end if;

  -- Hitung ulang ringkasan & nilai bulan hanya untuk 8 divisi yang dapat disentuh Bagian A maupun B.
  foreach v_store in array array['sg_food', 'dbc', 'eng', 'hk', 'kitchen', 'main', 'bar', 'spa'] loop
    perform public.recalc_web_stock_month(v_prop, v_store, date '2026-12-01');
  end loop;
end $$;
