# ADR-015: Acuan tunggal VHP untuk Outgoing periode berjalan, penyelesaian penuh 87 item Bahan Resep Belum Masuk Stok Slot 53, gerbang anti-stok-minus, dan rollback deterministik

- **Status:** Berlaku (Gelombang 1 diterapkan 2026-12-18: Jalur A, Jalur B 83 baris aman di VHP Cloud Slot 53, dan Jalur C Gerbang Anti-Stok-Minus + pemisahan tab DML non-stok; diselaraskan pada `main` `52364bd` jadwal GitHub Actions `01:17` & `09:17 WIB`)
- **Tanggal:** 2026-12-17
- **Pemilik keputusan:** Pemilik Sanghyang Indah Spa Resort
- **Dokumen rujukan:** [ARCHITECTURE.md](ARCHITECTURE.md), `Audit_Sinkronisasi_COGS_Resep_VHP_vs_Analytics_2026-12-17.pdf` (lokal, tidak ikut git), [panduan-tarik-data-vhp.md](../guides/panduan-tarik-data-vhp.md)
- **Cakupan modul:**
  - **Jalur A (Sinkronisasi Outgoing & Lonceng `analytics.sanghyang.com`):** `src/lib/vhp-cloud/ingest.ts`, `src/lib/sheets/queries.ts`, `src/lib/sheets/hk-web-input.ts`, `src/app/(app)/data-sheets/outgoing-discrepancy-bell.tsx`, `src/app/(app)/data-sheets/hk-daily-input.tsx`, `src/lib/gm/daily-monitor.ts`
  - **Jalur B (Pembaruan Resep VHP Cloud Slot 53 `69: F&B Recipe`):** `vhp-linux/vhp_linux/recipe_writer.py`, `vhp-linux/java/OpenEdgeRecipeWriteBridge.java`, `backups/vhp-recipes/`
  - **Jalur C (Gerbang Anti-Stok-Minus, Routing Makanan DBC, & Pemisahan Tab Non-Stok di `CHECK COGS`):** `vhp-linux/vhp_linux/recipe_writer.py`, `src/lib/vhp-cloud/inventory-audit.ts`, `src/lib/vhp-cloud/recipe-cogs.ts`, `src/lib/vhp-cloud/pos-audit-persist.ts`, `src/app/(app)/data-sheets/check-cogs-section.tsx`, `src/lib/actions/hk-stock.ts`, `src/lib/actions/vhp-inventory.ts` (tidak mengubah tab utama `DML` Google Sheet `dml-section.tsx` yang baru ditambah pelacak susulan `H+6..H+30` di `e5126ec`)

---

## 1. Konteks, hasil audit forensik backdate tanggal 1–8, dan rumusan masalah

### 1.1 Verifikasi isi PDF bagian 5C terhadap mekanisme backdate VHP tanggal 1–8

Audit ulang 100% baca-saja dilakukan pada `17/12/2026` terhadap VHP Cloud live (`dump-gl-acctbl.p` pada `911` akun Jan–Des 2026, `read-gl-jouhdrbl.p` dan `read-gl-journal1bl.p` pada seluruh `511` jurnal Nov–Des, `dump-l-bestandbl.p` `34.277` baris, `dump-l-opbl.p` `2.461` baris, dan `rf=85`) serta basis data produksi `analytics.sanghyang.com` (`SET TRANSACTION READ ONLY`). Seluruh angka juga diuji memakai perangkat audit deterministik di `.agents/`: uji integritas neraca saldo `tb_integrity.py` (Neraca Nov 2026 seimbang `Dr = Cr = Rp 49.163.721.583,20`, selisih `Rp 0,00`), pemindaian `je_scan.py` pada `511` jurnal (`8.617` baris, `0` tidak seimbang, `182` jurnal `POSTLAG > 5 hari`), uji `Benford's Law` pada penerimaan Desember (`χ² = 3,27` sampai `12,54`, seluruhnya di bawah batas kritis `15,51`), dan valuasi persediaan `calc inventory` sesuai PSAK 14 serta Pasal 10 ayat (6) UU PPh (konservasi saldo `isConserved = true`).

Hasil verifikasi memastikan bahwa angka GL tutup buku Sep, Okt, dan Nov 2026 pada Tabel 5C PDF cocok hingga `Rp 0,00` terhadap `dump-gl-acctbl.p`, sekaligus membuktikan secara rinci mekanisme *backdate* tanggal `1–8` di VHP:

1. **Tutup buku November berjalan pada tanggal `3–8 Desember` secara *backdate*:**
   - `03/12/2026`: `AAP 40/11/26` diposting *backdate* ke `19/11/2026` (`53023002`, `Rp 243.033`, "Fee Tipsit Event DJ SG").
   - `05/12/2026`: seluruh `28` jurnal `RCV To GL` November (`jnr 79245..79272`, `userinit = 26`) diposting serentak (keterlambatan hingga `34` hari).
   - `08/12/2026`: `OUT To GL 11/26` (`jnr 79309`, `Rp 188,85 jt`), `COMP To GL 11/26` (`jnr 79310`, `Rp 14,67 jt`), dan `JV-INV NOVEMBER 2026` (`jnr 79311`, `Rp 181,25 jt`) seluruhnya diposting *backdate* ke `30/11/2026`.
   - `08–15/12/2026`: `JV ADJ 1126` (`jnr 79286`, `Rp 595,12 jt`, `userinit = SW`) diposting *backdate* ke `30/11/2026`, namun hasil inspeksi baris jurnal membuktikan **`0` baris** menyentuh persediaan F&B (`13000101/201/301`) maupun akun F&B COGS (`5102/5202/5302/5702`).
2. **Dampak *backdate* ke Desember setelah tanggal `8`:**
   - Setelah November ditutup (`htparam 597 = 2026-11-30`), `l-op` Desember menerima rapel *backdate* tanggal `1–8` (`loeschflag < 2`, di luar `1` baris Food batal `I261207003` `Rp 127.211` berstatus `loeschflag = 2`): **`259` baris penerimaan aktif F&B (`Rp 67,98 jt`, mencakup `81,8%` penerimaan Beverage Desember senilai `Rp 37,06 jt`, Food `Rp 25,48 jt`, dan Tobacco `Rp 5,44 jt`; total penerimaan aktif seluruh grup tanggal `1–8` mencapai `315` baris / `Rp 80,70 jt`)** serta **`387` baris transfer (`Rp 55,19 jt`, termasuk `266` baris F&B `Rp 46,28 jt`)**.
   - Hingga `17/12/2026`, GL Desember masih mencatat **`0` jurnal `RCV To GL`, `0` `OUT To GL`, `0` `COMP To GL`, `0` `JV-INV`**, dan `l-op` mencatat **`0` transaksi `op-art = 3` (`Stock Out`)**. Penerimaan aktif `1–17 Des` (`loeschflag < 2`) di `l-op` cocok tepat `Rp 0,00` pada basis `vk_preis` terhadap `sheet_hk_items` (Food `Rp 56.178.622`, Beverage `Rp 45.087.334`, Tobacco `Rp 5.434.521`).

**Koreksi temuan atas isi PDF (`15:28 WIB`) dan ADR-015 versi awal:**

1. **Salah klasifikasi biaya tunai event di PDF Tabel 5C (Nov dan Des):**
   - **Nov 2026:** `AAP 40/11/26` ("Fee Tipsit Event DJ SG") membukukan `Rp 305.884` (`sysdate 22/11`) ke `53023001` (Food COGS) dan `Rp 243.033` (*backdate* `03/12` ke `19/11`) ke `53023002` (Beverage COGS), total `Rp 548.917`. Di PDF Tabel 5C, nilai ini tercampur ke dalam `Food Gap` dan `Beverage Gap` alih-alih `Other Cash COGS`. Setelah penyesuaian klasifikasi, Nov `Food Gap` menjadi `+Rp 43.060.215`, `Beverage Gap` menjadi `+Rp 34.831.028`, dan `Other Cash COGS` menjadi `Rp 3.916.417`.
   - **Des 2026:** PDF menulis `GC Cash Rp 360 rb MTD` pada baris `4. Other Cash COGS GL (53023004 + 57027004)`. Inspeksi baris jurnal VHP membuktikan transaksi sebenarnya adalah **`jnr = 79305` (`CAP 22/12/26`, `08/12/2026`, `userinit = SW`, "Biaya Event DBC Dancer ( LD )")** yang dibukukan ke **`53023002 BAR - Beverage Cost Of Sales` (`Dr Rp 360.000`)**, bukan ke `53023004`. Jurnal ini perlu direklasifikasi ke `53023004` sebelum tutup buku Desember.
2. **Perubahan status data live antara pukul `15:28 WIB` (saat PDF dibuat), `17:03 WIB`, dan `20:29 WIB`:**
   - `Bahan Resep Belum Masuk Stok` turun `88 -> 87` item (`preview` `Rp 21,71 jt -> Rp 14.652.466`, `posted` `Rp 45,86 jt -> Rp 51.965.574`) setelah pilot `2201020 -> 2201126`. Pembaruan harga `vk_preis` pasca penerimaan siang pada sinkronisasi `17:03 WIB` juga menggeser bruto F&B sebesar `+Rp 18.147` di luar koreksi Tequila (`67.553.259 -> 66.604.083`, selisih `-Rp 949.176` vs Tequila `-Rp 967.323`) dan OC sebesar `+Rp 4.558` (`5.557.454 -> 5.562.012`).
   - **Dampak pilot yang belum dicatat pada ADR-015 versi awal:** aktivasi pilot `2201020 -> 2201126` (`Tequilla Jose Cuervo std CK6 750ml`) langsung menimbulkan stok minus **`-9,61 Btl`** di `DBC` (defisit fisik se-hotel `-8,65 Btl` / `-Rp 2.984.690`, karena total persediaan hotel `9` botol terhadap penjualan `17,65` botol). Barang ini sudah termasuk di antara `39` barang minus `DBC` per `17:03 WIB`.
   - `Barang Kode Sementara` (`unmatched_code`) terverifikasi **`0`** pada `sheet_hk_items`, `sheet_hk_movements`, dan `sheet_stock_transfers` lintas seluruh periode (`0` item/mutasi/transfer di luar `vhp_master_items`) maupun pada `vhp_inventory_audit_alerts` (`0` alert `unmatched_code`, total `278` baris aktif yang masih memuat `20` baris berkode lama usang: `8` `opening_mismatch`, `1` `receiving_mismatch`, `9` `balance_drift`, `2` `transfer_mismatch`, sementara `vhp_cloud_sync_state` `stream = 'inventory-audit'` masih menyimpan ringkasan potret `17/12 17:04 WIB`: `alerts_count = 290`, `unmatched_code = 12`), setelah pembersihan oleh akun `farras` pada `20:03–20:29 WIB` (`4` diubah ke kode resmi VHP dengan `opening_locked = true`, `metadata_locked = true`, dan `average_price = null`: `banquet 3324036 [1]`, `sg_food 1108010 [1]`, `bar 2200008 [15]`, `bar 2201058 [1]`; `8` dihapus termasuk `MSW-GEAR-AKEBONNO` di `main`/`eng`) dan penguncian tombol `"Tambah Barang"` wajib Master VHP di UI (`hk-daily-input.tsx`) serta Server Action (`saveHkWebItem` di `src/lib/actions/hk-stock.ts`) pada commit `6269831` (`20:34 WIB`). **Catatan celah pertahanan berlapis:** (1) RPC PostgreSQL `public.upsert_web_stock_item` (migrasi `0114`, `GRANT EXECUTE` ke `authenticated`) belum memvalidasi `vhp_master_items` dan masih memiliki cabang auto-code sementara `_generate_unique_web_item_code` bila dipanggil langsung di luar `saveHkWebItem`; (2) `public.record_wip_production` (migrasi `0127`) dan `recordWipProductionAction` juga belum menolak `itemCode` bahan baku di luar `vhp_master_items` (berbeda dari `save_pos_manual_menu_out` yang sudah melempar `VHP_ITEM_NOT_REGISTERED`), sehingga masih dapat menyisipkan baris `standard` non-VHP ke `sheet_hk_items`; (3) `saveHkWebItem` dan `addItemFromVhpMasterAction` belum menyaring `.eq("is_active", true)` pada `vhp_master_items` (saat ini seluruh `8.817` baris aktif karena `l-artikel` VHP tidak memiliki flag aktif, tetapi `721` baris di antaranya berawalan nama nonaktif `xxx ...` yang tetap muncul di picker dan hanya bisa dicegah dengan cek awalan nama tersendiri bila dikehendaki). **Dampak lanjutan yang wajib diantisipasi:** (a) karena `vhp-cloud-sync-worker.py` selalu mengirim POST `inventory-audit` segar dan `ingest.ts` menghitung ulang `alerts_hash` serta `alerts_count` dari `sheet_hk_items`, siklus `inventory-audit` berikutnya (`03:17 WIB`) akan menyegarkan seluruh kategori alert secara atomik: `unmatched_code` menjadi `0` (`12 -> 0` di `vhp_cloud_sync_state`), `receiving_mismatch` turun `1 -> 0` (`MSW-GEAR-AKEBONNO`), `transfer_mismatch` turun `-2` (`64 -> 62`, menghapus `MSW-GEAR-AKEBONNO` di `main` dan `eng`), `balance_drift` turun `-5` (`116 -> 111`, menghapus `5` barang terhapus), dan `opening_mismatch` turun `10 -> 6`, namun `4` item hasil ubah kode akan tetap memunculkan pasangan **`opening_mismatch` + `balance_drift`** di bawah kode resmi VHP bersama `dbc 1104002 [0,03]` dan `dbc 2201202 [0,90]` (total **`6` barang ber-kode resmi VHP** karena stok VHP `l-bestand = 0`); (b) karena `inventory-audit.ts` menentukan `obsolete_recipe_ingredient` dari stok global VHP `l-bestand` (bukan `sheet_hk_items`) dan `2200008` masih berstok `0` di VHP, penggabungan `BRW-SPRITE-SLIM` (`15 Can` di `d'Bar`) ke **`2200008 Sprite Slim 250Ml`** tidak mengeluarkan `2200008` dari daftar `87` item (`preview`: `3 Can` di `d'Bar` + `3 Can` di `DBC` = `6 Can` / `Rp 28.275`); (c) penghapusan `MSW-GEAR-AKEBONNO` pada `20:29 WIB` ikut menghapus `1` transfer manual `yudi` tanggal `11/12/2026` (`main -> eng`, `1 Pcs`), yang secara langsung menurunkan transfer manual tanggal `9–31` belum masuk VHP dari **`19 -> 18` baris** (`12` `fadli`, `4` `supomo`, `2` `lantita`), sedangkan metrik Jalur A/B/C lainnya (`87` item `preview`, `135` baris minus di `8` gudang, `27` kunci `only_manual` tanggal `1–8` dari `28` baris mentah, dan `8` staging VHP tanggal `1–8`: `7 only_vhp + 1 diff_qty`) tetap utuh.
   - Saldo `1107003 Gula Pasir` di `Sunset Grill Food` membaik dari `-5,77 Kg` menjadi `-1,7719 Kg` (masih minus).
3. **Kesenjangan cakupan ADR-015 versi awal:**
   - ADR-015 versi awal hanya merinci penyelesaian `21` item `A1`, belum menyediakan peta lengkap menuju `0` untuk seluruh `87` item (`46` `A2` + `20` `DML`), belum memiliki gerbang wajib anti-stok-minus sebelum `--apply`, dan belum menjelaskan akar penyebab `39` stok minus eksisting di `DBC`.

### 1.2 Tiga kelompok masalah struktural pada Daily Inventory (`/data-sheets`)

1. **Sinkronisasi `Outgoing` tanggal `1–8` vs tanggal `9+` dan lonceng peringatan (Jalur A):**
   - Guard tanggal `1–8` saat ini menahan `8` baris transfer VHP periode `1–8` di `vhp_transfer_staging` (`7 only_vhp` + `1 diff_qty`, mencakup `Sayap Ayam eng -> main 5`, `Ayam 4,7`, `Nanas 1`, `Kangkung 2`, `Bawang Merah 1`, `Daun Bawang 1` ke `kitchen`, serta `Plastik Sampah` ke `hk 1` dan `sg_food 3`) walaupun sudah melewati tanggal `9`. Akibatnya muncul `7` notifikasi terbalik, `17` alarm palsu kotak kuning (*"Ada Transfer VHP yang mirip"*), dan minus `-5` `Sayap Ayam` di `Main Store`.
   - Lonceng peringatan `35 temuan` (`27 only_manual + 7 only_vhp + 1 diff_qty`) belum menyebut nama penginput manual yang lupa menginput ke VHP dan belum memantau `18` transfer manual tanggal `9–31` yang belum ada di VHP.
   - Melepaskan `8` baris staging VHP tersebut **tidak** menyelesaikan satu pun dari `47` pasangan minus hasil simulasi `87` item resep (tumpang tindih `0`).
2. **Seluruh `87` item `Bahan Resep Belum Masuk Stok` menuju `0` (Jalur B):**
   - Komposisi eksak `87` item per `17/12/2026 pukul 17:03 WIB` (total `preview` `Rp 14.652.466`):
     - `21` item `A1` (`Rp 9.100.400`, pasca perbaikan `Rp 8.586.932`): pasti 1:1 via Slot 53.
     - `34` item `A2_CAND` (`Rp 3.126.162`, estimasi pasca perbaikan `Rp 2.905.184`): ada kandidat aktif berstok di VHP, butuh konfirmasi merek/dosis.
     - `12` item `A2_NOSTOCK` (`Rp 211.874`): berstok `0` di seluruh gudang VHP tanpa kandidat pengganti aktif yang berstok.
     - `3` item `DML_OPT` (`Rp 917.977`, pasca opsi `Rp 867.975`): bahan segar pasar yang memiliki padanan stok aktif di VHP (`Lobster`, `Dada Bebek`, `Tuna Can`).
     - `17` item `DML_PURE` (`Rp 1.296.053`): belanja segar pasar murni harian non-stok.
   - Simulasi deterministik mengubah seluruh `87` item secara langsung mulai `01/12/2026` menghasilkan **`106` pasangan sumber `(barang lama x gudang)`** yang menyatu melalui `5` target bersama (`1107618`, `1109044`, `1110105`, `2201053`, `2201054`, seluruhnya terverifikasi tetap positif secara kumulatif) menjadi **`101` pasangan unik `(barang target x gudang)`**: `54` pasangan tetap `>= 0`, tetapi **`47` pasangan masih menimbulkan stok minus**: `1` defisit fisik hotel (`Chivas 12` DBC), `14` salah gudang/belum transfer yang stok hotelnya surplus (`4` dari `A1`, `10` dari `A2_CAND`), `13` barang berstok `0` se-hotel (`A2_NOSTOCK`), dan `19` bahan pasar non-stok (`DML_PURE`). Di luar `87` item tersebut, terdapat `5` kode usang bervolume sangat kecil di bawah ambang `OBSOLETE_QTY_EPS = 0,005` (`1199237`, `1199129`, `1107577`, `1199118`, `1107687`, total `Rp 3.408`) yang sudah masuk `posted` dan menghasilkan `5` minus kecil se-hotel.
3. **Akar masalah `39` barang minus eksisting di `DBC` (Jalur C):**
   - Di seluruh `19` gudang per `17/12 17:03 WIB`, terdapat `135` baris minus di `8` gudang (`dbc 39`, `sg_food 32`, `kitchen 19`, `bistro 15`, `sg_bev 14`, `bar 11`, `spa 4`, `main 1`). Sebanyak **`106` baris (`78,5%`)** memiliki total stok hotel positif/surplus, sedangkan hanya `21` artikel unik (`29` baris) yang benar-benar defisit fisik hotel.
   - Khusus **`39` barang minus di `DBC`** bernilai riil **`-Rp 9.157.467`** memakai `coalesce(average_price, vk_preis)` (`-Rp 9.157.689` berbasis `vk_preis`; catatan: `16` dari `39` baris memiliki `average_price IS NULL` termasuk `Tequila -Rp 3.316.066` dan `Chivas 12 -Rp 1.837.265`, sehingga penjumlahan `average_price` saja menyamarkan nilai minus menjadi `-Rp 2.635.083`):
     - **`30` barang adalah Makanan (`MG 1`, `11xxxxx`):** `26` barang memiliki stok besar di `Main Kitchen` atau `Sunset Grill Food` (contoh: `1109014 Bakso Sapi -1,7` vs `Kitchen 263`, `1104005 Bawang Bombay -1,753` vs `Kitchen 11,39 + SG Food 3,50`, `1109004 Chicken Sausage -2,22` vs `Kitchen 27,84`, `1109008 French Fries -2,95` vs `SG Food 16,69 + Kitchen 11,52`, `1107071 Mayonaise -0,34` vs `Kitchen 6,24`, `1103001 Melon -3,5` vs `Kitchen 57,10`, `1103003 Pepaya -4` vs `Kitchen 48,96`, `1103002 Semangka -7,5` vs `Kitchen 94,20`). Hanya `4` makanan yang defisit hotel (`Apple Fuji -3,52`, `Emping -1,86`, `Nanas -1,30`, `Kacang Bali -0,50`). Pemetaan resep membuktikan **`27` barang** dipakai murni oleh menu Makanan (`menuMainGroupNo = 1`), **`2` barang** dipakai murni oleh menu Minuman (`1106068 Fresh Milk UHT`, `1104037 Jeruk Nipis` pada koktail), dan **`1` barang** campuran (`1107003 Gula Pasir`: `0,630` pada `DBC Orange Juice` vs `0,002` pada pizza). Akar teknisnya terletak di `src/lib/vhp-cloud/recipe-cogs.ts` (`mapPosOutletToDailyStore`): seluruh menu berlabel `DBC` langsung diarahkan ke `dbc` (berbeda dari `d'Bar` dan `d'Bistro` yang mengarahkan menu Makanan `menuMainGroupNo = 1` ke `kitchen` dan menjaga bahan `MG 1` menu Minuman tetap di bar/bistro), sementara `l-op` VHP mencatat **`0` transfer makanan `MG 1` ke Store 28 (`DBC`)** sepanjang 1–17 Desember (hanya ada `2` transfer manual `bistro -> dbc` dari `lantita`: `Jeruk Lemon 0,28` dan `Jeruk Nipis 0,23`). Namun penting dicatat bahwa opname 30 Nov VHP Store 28 memang mencatat **`35` barang `MG 1` dengan `stock_awal > 0` (`Rp 634.602`)** di `dbc` (termasuk `11` yang kini minus, plus `Ayam 0,75`, `Kulit Ayam 1`, `Usus Ayam 1`, `Blue Band 0,7`, `Tahu Besar 2`, `Oyster Sauce 0,9`).
     - **`5` barang adalah Rokok (`3301xxx`):** `ESSE Change (-19)`, `Marlboro Ice Blast (-14)`, `Marlboro Red (-3)`, `Sampoerna Mild Mentol (-6)`, `Sampoerna Mild Red (-19)`. Seluruhnya (`5/5`) memiliki stok `20–30 pack` di `Main Store` (total hotel `+1` sampai `+21 pack`), belum ditransfer `Main -> DBC` di VHP.
     - **`4` barang adalah Minuman (`MG 2`):** `2201126 Tequilla Jose Cuervo (-9,61 Btl)` akibat pilot #1 (defisit fisik hotel `-8,65 Btl`), `2201116 Chivas Regal 12 YO (-4 Btl)` akibat transfer manual `fadli` `DBC -> d'Bar` yang belum masuk VHP (`d'Bar +7`, hotel `+3` sebelum resep diperbaiki), `2201135 JW Red Label (-1 Btl)` (defisit hotel `-1 Btl`), dan `2200037 Air Mineral Isi Ulang (-0,0053 Gln)` (defisit hotel `-2,21 Gln`).

---

## 2. Opsi yang dibandingkan

| Aspek | Opsi 1: Mempertahankan mekanisme saat ini atau mengaktifkan 87 item tanpa gerbang | Opsi 2 (Dipilih): Acuan tunggal VHP mulai tanggal 9 + penyelesaian penuh 87 item bertahap dengan Gerbang Anti-Stok-Minus + pembenahan routing DBC dan tab DML |
| :--- | :--- | :--- |
| **Sumber kebenaran Outgoing tanggal 1–8 pasca tanggal 9** | Masukan manual web dan VHP paralel di staging; memicu `7` notifikasi terbalik, `17` alarm palsu kotak kuning, dan minus `-5` `Sayap Ayam`. | Mulai tanggal `9` (GitHub Actions dan `"Tarik Data Sekarang"`), VHP menjadi acuan tunggal: cocok otomatis direkonsiliasi, hanya di VHP otomatis ditarik, hanya di manual dipertahankan sambil menyebut nama penginput. |
| **Eksekusi 87 item `Bahan Resep Belum Masuk Stok`** | Aktivasi sekaligus tanpa gerbang langsung memunculkan `47` pasangan stok minus baru di `7` departemen dan mencampur bahan pasar DML ke gudang. | Eksekusi penuh menuju `0` dalam 6 gelombang (`B1–B6`) yang dikunci Gerbang Pra-Eksekusi Anti-Stok-Minus: item aman (`0` minus) masuk dulu; item salah gudang menunggu transfer/routing; item defisit fisik/`0`-stok menunggu Receiving Slot 24; `17` DML murni dipisahkan ke tab informasi non-stok di UI. |
| **Stok minus makanan `DBC` (`30/39` minus eksisting)** | Setiap penjualan makanan DBC terus membuat stok minus baru di `dbc` walaupun stok menumpuk di `Main Kitchen`. | Pemilik memilih satu kebijakan konsisten: mengarahkan menu Makanan (`menuMainGroupNo = 1`) DBC ke `kitchen` seperti `d'Bar`/`d'Bistro` disertai pemindahan `35` saldo awal `MG 1` Store 28 (Opsi C1, bila dimasak dari Main Kitchen) atau mewajibkan transfer `Kitchen -> DBC` rutin di VHP bila DBC tetap memegang pantry sendiri (Opsi C2). |
| **Keamanan bulan tutup buku & inputan admin** | Berisiko menimbulkan alarm palsu atau salah klik `"Cocokkan"`. | Mutasi resep dan `out_vhp` hanya menyentuh periode berjalan mulai `01/12/2026`, nol mutasi bulan tutup buku `<= 30/11/2026`, nol penghapusan inputan manual admin, dan 100% dapat di-rollback per resep. |

---

## 3. Keputusan arsitektur

### 3.1 Invarian mutlak (mengikat seluruh agen dan operator)

1. **Dilarang mengubah nama nomor artikel (`l-artikel.bezeich` dan `h-artikel.bezeich`) di VHP Cloud.**
   - Seluruh operasi Jalur B dikunci keras oleh `OpenEdgeRecipeWriteBridge.java` hanya pada tabel komposisi resep (`h-rezept` / `h-rezlin`, Slot 53). Master barang (`l-artikel`, Slot 24) dan master menu kasir (`h-artikel`, Slot 65) **tidak pernah disentuh**.
   - Penyesuaian angka takaran `750 -> 700` (pada `#804002` Jack Daniel dan `19` resep JW Black) serta `1.500 -> 1.400` (pada `5` paket 2-botol JW Black) hanya menyentuh kolom `h-rezlin.menge` mengikuti `inhalt = 700 ml` dari kode artikel aktif (`2201124` dan `2201128`), agar 1 botol terjual memotong tepat `1,00` botol.
2. **Hanya berlaku pada periode berjalan mulai `01/12/2026` ke atas; bulan tutup buku (`<= 30/11/2026`) 100% tidak berubah.**
   - VHP Cloud tidak menulis ulang jurnal GL maupun `l-bestand` bulan tutup buku (`htparam 597 = 2026-11-30`) ketika `h-rezlin` diedit di bulan berjalan.
   - Di `analytics.sanghyang.com`, `pos-audit-persist.ts` hanya memposting atau mencabut `movement_kind = 'out_vhp'` untuk bulan terbuka (`period_month >= 2026-12-01`).
3. **Nol gangguan terhadap inputan admin di `/data-sheets` (Zero-Touch Admin Inputs).**
   - Baik saat eksekusi maupun saat rollback, proses sinkronisasi VHP dan `pos-audit-persist.ts` hanya menyentuh baris buatan sistem (`movement_kind = 'out_vhp'`, `movement_kind = 'in_vhp'`, dan `sheet_stock_transfers` bersumber `'vhp_sync'`).
   - Seluruh data inputan admin (`in_manual`, `out_sales`, `out_usage`, `out_manual_menu`, `wip_in`, `wip_out`, transfer `'web_manual'`, serta `stock_awal` / `opening_locked`) tidak pernah dihapus atau ditimpa.
4. **Dilarang keras melakukan restore dump basis data VHP penuh saat rollback.**
   - Rollback wajib dilakukan secara bedah per baris resep (`recipe_no`, `h-rezlin`) melalui `recipe_writer.py` memakai manifest audit JSON.
5. **Isolasi worker sinkronisasi harian:** `scripts/ops/vhp-cloud-sync-worker.py` dan workflow GitHub Actions wajib tetap terkunci `VHP_CLOUD_READONLY=true` dan `VHP_CLOUD_RECIPE_WRITE_ENABLED=false`.
6. **Gerbang Wajib Anti-Stok-Minus sebelum setiap `--apply` Slot 53:**
   - Sebelum mengeksekusi batch apa pun ke Slot 53, wajib dijalankan simulasi baca-saja terhadap saldo `sheet_hk_items` periode berjalan menggunakan faktor konversi isi kemasan eksak `(old_inhalt / new_inhalt) * menge_ratio`.
   - Item yang menghasilkan `sim_akhir < 0` di gudang tujuan **wajib ditahan** sampai prasyarat gudang/receiving/routing pada Bagian 3.4 lulus verifikasi. Tidak ada lagi aktivasi buta yang memunculkan stok minus baru seperti pada pilot `2201126`.

---

### 3.2 Spesifikasi Jalur A (Sinkronisasi Outgoing, Lonceng Peringatan, dan Anti-Alarm Palsu)

Berlaku seragam pada **jadwal rutin GitHub Actions** maupun tombol **`"Tarik Data Sekarang"`** (keduanya melewati `POST /api/ingest/vhp-cloud` -> `ingest.ts`):

1. **Perilaku berdasarkan tanggal berjalan (`todayDay` WIB):**
   - **Tanggal `1–8` (`todayDay <= 8`):** guard tetap melindungi `Outgoing` manual tanggal `1–8` agar tidak tertimpa sebelum VHP dibuka; data VHP yang masuk dicerminkan di `vhp_transfer_staging`.
   - **Tanggal `9` ke atas (`todayDay >= 9`):** seluruh transfer VHP yang sah pada periode berjalan (termasuk *backdate* tanggal `1–8` dan susulan `H+2..H+7`) diposting sebagai `vhp_sync`:
     - **Cocok persis** (`transfer_date`, `from_store`, `to_store`, `item_code`, `qty` sama dengan `web_manual`): baris `web_manual` otomatis ditandai `reconciled_by_transfer_id = id_vhp_sync` (beserta `sheet_hk_movements.reconciled_by_movement_id`, dengan catatan audit `actor_username = 'system:vhp-transfer'`, `action = 'transfer_reconcile'`, `after_data.auto_reconcile = true`) sehingga `0` hitung ganda dan dokumen resmi `T...` tampil.
     - **Hanya ada di VHP (`web_manual = 0`):** langsung diposting sebagai `vhp_sync` (menyelesaikan `8` baris staging VHP tanggal `1–8` yang saat ini tertahan, termasuk minus `-5` `Sayap Ayam` di `Main Store`), sehingga tidak pernah muncul notifikasi terbalik.
     - **Ada di keduanya tapi beda `qty`:** sistem mengikuti angka VHP (`vhp_sync` diposting, `web_manual` ditandai `reconciled_by_transfer_id` agar tidak dobel) dan mencatat penyesuaian selisih qty beserta nama penginput di `sheet_audit_logs`.
     - **Hanya ada di `web_manual` (`VHP = 0`):** baris `web_manual` tetap aktif agar stok outlet tetap mencerminkan fisik, dan tampil di lonceng peringatan (`27` baris tanggal `1–8` ditambah `18` baris tanggal `9–31` yang saat ini belum masuk VHP: `12` `fadli`, `4` `supomo`, `2` `lantita`).
2. **Desain baru Lonceng Peringatan (`outgoing-discrepancy-bell.tsx`, `queries.ts`, `daily-monitor.ts`):**
   - Menghapus total kategori terbalik `"Hanya di VHP"`.
   - Menyertakan nama penginput (`created_by_username`) pada setiap baris peringatan:
     > `<NamaUser> melakukan Outgoing manual <Asal> -> <Tujuan> · <NamaBarang> (<Qty> <Satuan>) pada DD/MM/YYYY, tetapi belum diinput di VHP.`
   - Begitu staf menginput transfer di VHP dan sinkronisasi berjalan, baris otomatis cocok dan langsung hilang dari lonceng.
   - Cakupan tanggal lonceng: **`1–31` bulan berjalan** (selaras dengan acuan tunggal VHP mulai tanggal 9, sehingga seluruh transfer manual yang belum masuk VHP pada tanggal `1–8` maupun `9–31` terpantau dengan nama penginput).
3. **Perbaikan alarm palsu kotak kuning & header popup (`hk-web-input.ts`, `hk-daily-input.tsx`):**
   - `findVhpTransferDuplicateCandidates` tidak boleh menandai baris `web_manual` sebagai duplikat dari `vhp_sync` pada tanggal tetangga (`±1 hari`) bila total `manual + vhp_sync` untuk rute+barang tersebut tidak melebihi total `vhp_transfer_staging`.
   - Header popup `Outgoing tanggal DD/MM/YYYY` dipisah jelas antara transaksi tanggal terpilih dan peringatan dari tanggal lain.
4. **Kompatibilitas terhadap pembaruan `main` (`e5126ec` dan `6269831`):**
   - Perubahan pada `src/lib/sheets/queries.ts` dan `outgoing-discrepancy-bell.tsx` wajib menjaga hak akses editor akun baru `hera` (`all_in`, migrasi `0133` yang sudah terpasang di produksi) serta tidak mengganggu kueri pelacak otomatis DML susulan `H+6..H+30` (`getDmlVhpPurchasesForWindow`).
   - Perubahan pada `src/lib/gm/daily-monitor.ts` untuk `outgoingDiscrepancies` wajib menjaga ringkasan DML GM tetap stabil (catatan: `daily-monitor.ts` pada `e5126ec` belum meneruskan jendela susulan `H+6..H+30`, sehingga penyelarasan status `"Masuk Susulan"` di Pantauan Harian GM dapat dilakukan terpisah bila diminta pemilik).
   - Perubahan pada `src/app/(app)/data-sheets/hk-daily-input.tsx` hanya menyentuh popup Outgoing dan kotak kuning, dengan tetap mempertahankan penuh penguncian Tambah Barang wajib Master VHP (`6269831`).

---

### 3.3 Spesifikasi Jalur B: Peta Penyelesaian Penuh Seluruh `87` Item menuju `0`

#### B0. Pilot yang Sudah Dieksekusi (`17/12/2026`, `1` Bahan / `7` Resep)

Dieksekusi atas persetujuan pemilik pada `17/12/2026 pukul 16:28–16:29 WIB`, mengganti `2201020` (`Tequilla Jose Cuervo 750Ml`) -> `2201126` (`Tequilla Jose Cuervo std CK6 750ml`), tanpa mengubah nama artikel maupun takaran:

| No Resep | Nama Resep | Kode Lama | Kode Baru (Saat Ini di VHP) | Takaran (`menge`) | Berkas Bukti Audit |
| :---: | :--- | :---: | :---: | :---: | :--- |
| `#802006` | `TEQUILLA SHOOTER` | `2201020` | `2201126` | `30` ml | `backups/vhp-recipes/audit_vhp_recipes_20261217T092854Z.json` |
| `#804006` | `TEQUILLA JOSE CUERVO` | `2201020` | `2201126` | `750` ml | `backups/vhp-recipes/audit_vhp_recipes_20261217T092952Z.json` |
| `#800012` | `FLAMING BIKINI` | `2201020` | `2201126` | `15` ml | `backups/vhp-recipes/audit_vhp_recipes_20261217T092952Z.json` |
| `#800030` | `LONG ISLAND TEA` | `2201020` | `2201126` | `15` ml | `backups/vhp-recipes/audit_vhp_recipes_20261217T092952Z.json` |
| `#800039` | `LIQUID` | `2201020` | `2201126` | `20` ml | `backups/vhp-recipes/audit_vhp_recipes_20261217T092952Z.json` |
| `#800056` | `LONG ISLAND FLAVOUR` | `2201020` | `2201126` | `15` ml | `backups/vhp-recipes/audit_vhp_recipes_20261217T092952Z.json` |
| `#800076` | `WHISKEY COLA PROMO` | `2201020` | `2201126` | `30` ml | `backups/vhp-recipes/audit_vhp_recipes_20261217T092952Z.json` |

Snapshot pra-eksekusi penuh (`2.275` resep, `15.829` baris): `backups/vhp-recipes/backup_vhp_recipes_20261217T092818Z.json`.

**Catatan pasca-pilot (`17:03 WIB`):** Aktivasi pilot menurunkan nilai `preview` sebesar `Rp 7,06 jt` (COGS terserap `Rp 6,09 jt`, koreksi harga `-Rp 967.323`), namun memunculkan stok minus **`-9,6067 Btl`** di `DBC` (total hotel `-8,6467 Btl` / `-Rp 2.984.690`: `9` tersedia vs `17,65` terjual, ditambah `3` botol transfer manual `fadli` `DBC -> d'Bar` pada `09/12` dan `15/12` yang belum masuk VHP). Tindak lanjut wajib: verifikasi faktur/belanja tunai penerimaan Tequila di Slot 24 dan pencatatan transfer `DBC -> d'Bar` ke VHP.

#### B1. Sisa Gelombang 1A (`21` Bahan `A1` Desember, `40` Baris, `Rp 9.100.400` -> `Rp 8.586.932`)

Lulus dry-run `40/40` baris (`0` kolisi). Berdasarkan simulasi Gerbang Anti-Stok-Minus, `21` item ini wajib dipecah menjadi **`17` item Aman Langsung (`0` minus)** dan **`4` item (`5` pasangan gudang) Tahan Sampai Gerbang Lulus**:

| No | Kelompok | Kode Lama | Kode Baru (Master VHP Aktif) | Resep / Sub-Resep Target | Aturan Takaran (`h-rezlin.menge`) | Status Gerbang Anti-Stok-Minus |
| :---: | :--- | :---: | :---: | :--- | :--- | :--- |
| 1 | Minuman | `2201011` | `2201124` (`Jack Daniel CK6 700ml`) | `#804002` (1 resep) | **Ubah `menge` `750 -> 700`** | **AMAN LANGSUNG** (`bar 6 -> +1`, `dbc 16 -> +12`) |
| 2 | Minuman | `2201010` | `2201116` (`Chivas Regal 12 YO CK6 750ml`) | `#804001` (1 resep) | Tetap (`750`) | **BLOKIR (Defisit Fisik Hotel `-5 Btl`)**: `dbc -4 -> -9`, `bar 7 -> +4`. Tunggu Receiving Slot 24 & rekonsiliasi transfer `fadli`. |
| 3 | Minuman | `2201006` | `2201112` (`Bacardi Light CK6 750ml`) | `#800030`, `#800034`, `#800056`, `#800039` (4 resep) | Tetap (`750`) | **AMAN LANGSUNG** (`0` minus) |
| 4 | Minuman | `2201023` | `2201113` (`Bailey's Irish Cream CK6 750ml`) | `#800039` (1 resep) | Tetap (`750`) | **AMAN LANGSUNG** (`0` minus) |
| 5 | `xxx` Nonaktif | `1107082` | `1107782` (`Beras`) | `#106100`, `#110001`, `#110003` (3 resep) | Tetap (`1.000 gr/Kg`) | **AMAN LANGSUNG** (`0` minus di `kitchen`) |
| 6 | `xxx` Nonaktif | `1107023` | `1107628` (`Spaghetti La Fonte @500gr /pack`) | `#103015` (1 resep) | Tetap (`150 gr`) | **AMAN LANGSUNG** (`0` minus) |
| 7 | `xxx` Nonaktif | `1110002` | `1110105` (`Danish Chocolate`) | `#110010` (1 sub-resep) | Tetap (`2 Pcs`) | **AMAN LANGSUNG** (`0` minus) |
| 8 | `xxx` Nonaktif | `1106001` | `1106068` (`Fresh Milk UHT Full Cream 1L`) | `#103015`, `#110014` (2 resep) | Tetap (`100` / `250 ml`) | **AMAN LANGSUNG** (`0` minus) |
| 9 | `xxx` Nonaktif | `1107012` | `1107626` (`Bihun @500gr /pack`) | `#110002` (1 sub-resep) | Tetap (`80 gr`) | **AMAN LANGSUNG** (`0` minus) |
| 10 | `xxx` Nonaktif | `1107057` | `1107566` (`Tom Yam Paste @500gr`) | `#102002` (1 resep) | Tetap (`10 gr`) | **AMAN LANGSUNG** (`0` minus) |
| 11 | `xxx` Nonaktif | `1109009` | `1109044` (`Smoked Beef @200gr`) | `#103015` (1 resep) | Tetap (`30 gr`) | **AMAN LANGSUNG** (`0` minus) |
| 12 | `xxx` Nonaktif | `1107568` | `1107074` (`Kecap Manis @6200gr`) | `#106100`, `#110003` (2 resep) | Tetap (gram) | **AMAN LANGSUNG** (`0` minus) |
| 13 | `xxx` Nonaktif | `1105016` | `1105004` (`Lada Putih`) | `#102002` (1 resep) | Tetap (`1.000 gr/Kg`) | **AMAN LANGSUNG** (`0` minus) |
| 14 | `xxx` Nonaktif | `1107611` | `1107683` (`Chili Sauce @5500gr (D)`) | `#110003`, `#110015` (2 sub-resep) | Tetap (gram) | **AMAN LANGSUNG** (`0` minus) |
| 15 | Kemasan | `1109010` | `1109068` (`Chicken Nugget 1kg`) | `#100173` (1 resep) | Tetap (`1.000 gr/Kg`) | **TUNDA (Salah Gudang)**: `dbc 0 -> -2,30 Kg` (`kitchen 7,78 -> 5,88`, hotel `+3,58`). Selesai otomatis via Opsi C1 atau transfer `Kitchen -> DBC`. |
| 16 | Kemasan | `1108017` | `1108022` (`Buah Lychee Can 565gr`) | `#902054`, `#900132`, `#902029` (3 resep) | Tetap (`25 gr`) | **AMAN LANGSUNG** (`0` minus) |
| 17 | Kemasan | `1107857` | `1107863` (`Extra Virgin Olive Oil 500ml`) | `#103066`, `#103080`, `#103082` (3 resep) | Tetap (ml) | **TUNDA (Belum Transfer)**: `dbc 0 -> -0,02 Btl` & `sg_food 0 -> -1,25 Btl` (`kitchen 5,25 -> 5,13`, hotel `+3,86`). Transfer `Kitchen -> SG Food` + Opsi C1/transfer `DBC`. |
| 18 | Kemasan | `1107017` | `1107721` (`Blue Band Cake and Cookies @1kg`) | `#100089`, `#100093`, `#111003`, `#111025` + 4 menu (8 resep) | Tetap (gram) | **AMAN LANGSUNG** (`0` minus) |
| 19 | Kemasan | `1106069` | `1106093` (`Susu Bubuk @500gr`) | `#100093` (1 sub-resep) | Tetap (`160 gr`) | **AMAN LANGSUNG** (`0` minus) |
| 20 | Kemasan | `1199224` | `1107003` (`Gula Pasir`) | `#900118` (1 resep) | Tetap (`1.000 gr/Kg`) | **TUNDA (Sudah Minus & Belum Transfer)**: `sg_food -1,7719 -> -1,9219 Kg` (hotel `+36,78 Kg`: `main 16`, `kitchen 15,45`, `bistro 8,62`). Transfer `Main -> SG Food`. |
| 21 | Kemasan | `1107847` | `1107731` (`NESCAFE Classic @120gr NESTLE`) | `#902088` (1 resep) | Tetap (`10 gr`) | **AMAN LANGSUNG** (`0` minus) |

#### B2. Gelombang 1B (`4` Spirit Proaktif Sep–Nov, `48` Baris pada `45` Resep Unik, Nilai 3 Bln `Rp 15,31 jt`)

Seluruh target aktif berstok positif di VHP dan tidak memicu minus Desember (`0` minus):

| No | Kode Lama | Kode Baru (Master VHP Aktif) | Stok Aktif (`17/12`) | Cakupan Resep | Aturan Takaran (`h-rezlin.menge`) |
| :---: | :---: | :---: | :--- | :--- | :--- |
| 1 | `2201007` | `2201128` (`JW Black Label CK6 700ml`) | `bar 1`, `dbc 2` | `25` resep (`#804017` + 23 paket + `#802016`) | **Ubah `750 -> 700`** (19 resep), **`1.500 -> 1.400`** (5 paket 2-botol), `#802016` tetap `30` ml |
| 2 | `2201044` | `2201131` (`Martel VSOP 750ml CK6`) | `bar 3`, `dbc 2` | `6` resep (`#804021` + 5 paket) | Tetap (`750` ml) |
| 3 | `2201098` | `2201117` (`Chivas Regal 18 YO CK6 750ml`) | `dbc 3` | `2` resep (`#804056`, `#805134`) | Tetap (`750` ml) |
| 4 | `2201069` | `2201111` (`Absolut Vodka Blue CK6 750ml`) | `dbc 2` | `15` resep (`#804034` + 14 paket) | Tetap (`750` ml) |

#### B3. Opsi Tambahan Cepat Slot 53 (`#800076 WHISKEY COLA PROMO`)

Mengganti `2201126` (Tequila `30 ml`) -> `2201059` (`Whiskey Gilbey's 700ml`, `30 ml`). Status gerbang: **AMAN LANGSUNG (`0` minus)**: `dbc` memiliki `2,00 Btl -> +1,96 Btl`, sekaligus memulihkan `+0,04 Btl` Tequila di `dbc`.

#### B4. Gelombang 2A (`34` Bahan `A2` Ber-Kandidat Berstok di VHP, `Rp 3.126.162` -> Estimasi `Rp 2.905.184`)

Dieksekusi melalui Slot 53 setelah Chef dan Bar mengonfirmasi kesesuaian merek serta dosis (`menge`). Simulasi deterministik kumulatif membuktikan **`0` defisit fisik hotel** di seluruh `34` item ini: **`25` item langsung aman (`0` minus pasca konfirmasi)**, sedangkan **`9` item (`10` pasangan gudang)** wajib memenuhi transfer/gabung gudang terlebih dahulu sebelum `--apply`.

**Peringatan wajib 3 kolisi Slot 53 pada resep aktif Desember (terverifikasi dari `vhp_recipe_lines`):**
- `#103001 SPAGHETTI BOLOGNAISE`: sudah memuat `1107610` (`15 gr`) sekaligus `1107839` (`10 gr`). Mengganti `1107839 -> 1107610` akan ditolak sebagai duplikat `artnr`; harus memilih penerimaan `1107839` atau menggabung `menge` menjadi satu baris `1107610` (`25 gr`).
- `#110010 MINI DANISH PASTRY`: memuat `1110002` (`2 Pcs`, A1 -> `1110105`) sekaligus `1110003` (`2 Pcs`, A2). Agar tidak bertabrakan di `1110105`, arahkan `1110003 -> 1110104` (`Croissant Butter`, stok `kitchen 90 -> +82 Pcs`) atau gabung baris `1110105` menjadi `4 Pcs`.
- `#504003 Chicken Katsu Curry Rice`: memuat `1199218` (`10 gr`) sekaligus `1199303` (`5 gr`). Agar tidak bertabrakan di `1107618`, arahkan `1199303 -> 1107855` (`Bumbu Kari @15gr`, stok `kitchen 8 -> +7,67 Pack`) atau gabung baris `1107618` menjadi `15 gr`.

**Tabel B4.1 — `9` item (`10` pasangan gudang) `A2_CAND` yang wajib TUNDA sampai transfer/gabung gudang lulus:**

| No | Departemen | Kode Lama -> Kandidat Baru | Stok Saat Ini | Tambahan `OUT` Des | Simulasi Akhir | Stok Hotel Surplus & Prasyarat Gerbang |
| :---: | :--- | :--- | :---: | :---: | :---: | :--- |
| 1 | `d'Bar` (+`DBC`) | `2200008 -> 2200126` (`Sprite Can 330ml`) | `bar 0` (`dbc 21`) | `bar 3,00` + `dbc 3,00` (`6,00 Can`) | **`bar -3,00 Can`** (`dbc +18,00`) | Hotel `+142` (`main 120`, `dbc 21`, `sg_bev 7`). **Jebakan pasca pembersihan kode sementara:** `bar` kini punya `15 Can` di `2200008` eks `BRW-SPRITE-SLIM` (`opening_locked = true`, `average_price = null`, memicu `opening_mismatch` + `balance_drift` `15` vs `0` VHP; `dbc` sudah punya baris `2200008` berstok `0`). Menahan `#803003` di `2200008` **tidak** membersihkan `obsolete_recipe_ingredient` karena `inventory-audit.ts` mengecek stok VHP `l-bestand` (`2200008 = 0` se-hotel), dan opname `2200008` di `bar` saja justru memicu minus **`-3,00 Can` di `DBC`** (`artNo 3309`). **Prasyarat bersih:** verifikasi fisik `15 Can` di `bar`; bila fisiknya `Sprite Can 330ml`, pindahkan saldo/transfer `2200126` ke `bar` dan nolkan `2200008` di `bar`, lalu ubah `#803003` ke `2200126` (`250 -> 330 ml`) sehingga `bar` dan `dbc` sama-sama `0` minus. |
| 2 | `d'Bar` | `2201004 -> 2201085` (`Beer Heineken Draught Refil @20Ltr`) | `0,594` | `0,660 Barel` | **`-0,066 Barel`** | Hotel `+2,40` (`dbc 1,47`, `main 1,00`). Transfer `Main/DBC -> d'Bar` (atau selesaikan transfer manual `fadli`/`supomo`). |
| 3 | `DBC` | `2201021 -> 2201203` (`Syrup Monin Lime Cordial 700Ml`) | `0` | `0,4929 Btl` | **`-0,4929 Btl`** | Hotel `+1,26` (`sg_bev 1,75`). Transfer `SG Bev -> DBC` di VHP (harga/ml naik `2,3x`). |
| 4 | `DBC` | `1107600 -> 1107075` (`Barbeque Sauce`) | `0` | `0,0139 Btl` | **`-0,0139 Btl`** | Hotel `+1,11` (`kitchen 2,00`). Selesai via Opsi C1 atau transfer `Kitchen -> DBC`. |
| 5 | `Sunset Grill Food` | `1107600 -> 1107075` (`Barbeque Sauce`) | `-0,2083` | `0,6667 Btl` | **`-0,8750 Btl`** | Sudah minus sebelumnya; hotel `+1,11` (`kitchen 2,00`). Transfer `Kitchen -> SG Food`. |
| 6 | `Sunset Grill Food` | `1107677 -> 1105010` (`Vanila @30ml /btl`) | `0` | `0,0067 Btl` | **`-0,0067 Btl`** | Hotel `+4,99` (`kitchen 5,00`). Transfer `Kitchen -> SG Food` + konfirmasi dosis bubuk -> cair. |
| 7 | `Main Kitchen` | `1106023 -> 1106007` (`Unsalted Butter Portion 10gr`) | `-0,446` | `8,500 Pcs` | **`-8,946 Pcs`** | Sudah minus sebelumnya; hotel `+264,05` (`bistro 273`). Transfer `Bistro -> Kitchen` bila substitusi disetujui. |
| 8 | `Main Kitchen` | `1107848 -> 1107791` (`Gula Aren Cair`) | `0` | `0,007 Kg` | **`-0,007 Kg`** | Hotel `+1,47` (`sg_food 1,61`). Transfer `SG Food -> Kitchen` + konfirmasi dosis padat -> cair. |
| 9 | `d'Bistro` | `1106061 -> 1106022` (`Whipping Cream @1L`) | `0` | `0,060 Ltr` | **`-0,060 Ltr`** | Hotel `+7,44` (`sg_food 7,50`). Transfer `SG Food -> Bistro` + konfirmasi dosis bubuk -> cair. |
| 10 | `d'Spa` | `1107630 -> 1105002` (`Kunyit`) | `0` | `0,035 Kg` | **`-0,035 Kg`** | Hotel `+0,98` (`kitchen 1,47`). Transfer `Kitchen -> d'Spa` + konfirmasi dosis bubuk -> segar. |

**Tabel B4.2 — `25` item `A2_CAND` yang aman (`0` minus pasca konfirmasi merek/dosis, termasuk 5 target bersama teruji kumulatif):**

| No | Kode Lama -> Kandidat Aktif | Resep Terjual Des | Saldo Kini -> Simulasi (Gudang) | Aturan Takaran & Catatan Risiko |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `2201147 -> 2201201` (`Carlo Rossi Red Moscato 750ml`) | `#804081` | `dbc 7,00 -> +3,00 Btl` | `750 -> 750 ml` (cek apakah tetap jual Cape Discovery atau ganti SKU). |
| 2 | `2201009 -> 2201055` (`xxx Mister Triple Sec`) | `#800004`, `#800012`, `#800030`, `#800056` | `dbc 3,00 -> +2,40 Btl` | `700 -> 700 ml` (target bersama `2201048`, tetap aman). |
| 3 | `2201013 -> 2201058` (`Gilbey's Dry Gin 700ml`) | `#800015`, `#800030`, `#800039`, `#800056`, `#800105` | `dbc 6,70 -> +6,00`; `sg_bev 1,25 -> +1,18 Btl` | `ml` tetap (`inhalt 750 -> 700`; `bar` kini punya `1 Btl` `2201058` eks `BRW-GILBEYS-GIN` dengan `opening_locked = true`, `average_price = null`, memicu `opening_mismatch` + `balance_drift` `1` vs `0` VHP `l-bestand`). |
| 4 | `1107839 -> 1107610` (`Tomato Sauce @5700gr (D)`) | `8` resep Pizza/Pasta (`#103001` dst.) | `sg_food 1,60 -> +1,29`; `kitchen 3,91 -> +3,87`; `dbc 0,17 -> +0,16 Gln` | **Kolisi `#103001`:** sudah punya `1107610` (`15 gr`); gabung `25 gr` atau tunggu Receiving `1107839`. |
| 5 | `2200022 -> 2201202` (`Syrup Monin Grenadine 700Ml`) | `#800018`, `#800034` | `dbc 0,90 -> +0,60`; `sg_bev 1,70 -> +1,51 Btl` | **Waspada `opening_mismatch`:** di VHP `l-bestand`, `2201202` di `dbc` = `0` (`0,90` hanya di sheet); bila disamakan ke `0` atau `#800034` diarahkan ke `2200127/2201203/2201205` (`0` di `dbc`), akan minus tanpa transfer. |
| 6 | `2201153 -> 2201161` (`Soju Cham Joeun 360ml`) | `#804084` | `sg_bev 1,00 -> 0,00 Btl` | **Margin nol (`0,00 Btl`):** `1` penjualan lagi di `sg_bev` langsung minus bila belum transfer dari `dbc (117)`/`bar (21)`. |
| 7 | `1107056 -> 1107773` (`Royco Rasa Ayam @1Kg`) | `20` resep/sub-resep | `kitchen 8,38 -> +8,22`; `sg_food 2,07 -> +1,70 Pack` | `1.000 -> 1.000 gr` (harga turun `2,5x`; tidak ada konsumsi `preview` di `dbc`). |
| 8 | `2201036 -> 2201054` (`xxx Mister Blue Curacao`) | `#800012`, `#800039`, `#800108` | `dbc 6,50 -> +6,46`; `sg_bev 0,35 -> +0,25 Btl` (kum. +`2201152`) | `700 -> 700 ml`. **Jangan** arahkan ke `2200116` tanpa transfer (`2200116` stok `0` di `dbc`). |
| 9 | `2200107 -> 2200116` (`Syrup Blue Citrus 650ml`) | `#900114` | `sg_bev 1,38 -> +0,80 Btl` | `650 -> 650 ml` (alternatif `2201054` juga aman di `sg_bev`). |
| 10 | `1102023 -> 1109044` (`Smoked Beef @200gr`) | `#110006` (via `#110020`) | `kitchen 5,88 -> +3,68 Pack` (kum. +`1109009` A1) | Gram tetap (`inhalt 1.000 -> 200`); aman secara kumulatif. |
| 11 | `1107869 -> 1107874` (`Sweet Matcha @1kg`) atau `1107805` (`Original Matcha 800gr`) | `#900119`, `#900129`, `#902099` | `1107874`: `sg_food 0,75 -> +0,67 Kg`; `1107805`: `sg_food 0,55 -> +0,35 Pack` (`20 gr`) / `+0,40 Pack` (`15 gr`) | **WAJIB naikkan dosis:** `3 -> 10 gr` untuk `1107874` (`Kg`) atau `3 -> 15–20 gr` untuk `1107805` (`Pack @800gr`). Dilarang membiarkan `3 gr`. |
| 12 | `2201031 -> 2201053` (`xxx Mister Melon`) | `#800039`, `#800106` | `dbc 4,50 -> +4,49`; `sg_bev 0,38 -> +0,28 Btl` (kum. +`2201174`) | `ml` tetap (`inhalt 750 -> 700`); aman secara kumulatif. |
| 13 | `2201048 -> 2201055` (`xxx Mister Triple Sec`) | `#800106` | `sg_bev 1,00 -> +0,96 Btl` | `700 -> 700 ml` (target bersama `2201009`, beda gudang). |
| 14 | `2201174 -> 2201053` (`xxx Mister Melon`) | `#800120`, `#800127` | `sg_bev 0,38 -> +0,28 Btl` (kum. +`2201031`) | `700 -> 700 ml`; aman secara kumulatif. |
| 15 | `2201162 -> 2201014` (`Vodka Smirnoff 750Ml`) | `#800004` | `dbc 7,77 -> +7,73 Btl` | `ml` tetap (`inhalt 700 -> 750`; alternatif `2201051`/`2201111` juga aman di `dbc`). |
| 16 | `1106019 -> 1106068` (`Fresh Milk UHT Full Cream 1L`) | `#900039` | `bistro 28,84 -> +28,54 Pack` | `1.000 -> 1.000 ml` (target bersama `1106001`, beda gudang). |
| 17 | `1110003 -> 1110104` (`Croissant Butter`) atau gabung `1110105` | `#110010` (via `#110020`) | `1110104`: `kitchen 90 -> +82 Pcs`; `1110105`: `kitchen 260 -> +244 Pcs` (kum. +`1110002`) | **Kolisi `#110010`:** pakai `1110104` atau gabung `1110105` jadi `4 Pcs` (jangan 2 baris `1110105`). |
| 18 | `1105014 -> 1104060` (`Daun Salam`) | `#103001` | `kitchen 0,51 -> +0,51 Kg` | Konfirmasi dosis kering (`@6gr`) -> daun salam segar (`1.000 gr/Kg`). |
| 19 | `2201152 -> 2201054` (`xxx Mister Blue Curacao`) | `#800120` | `sg_bev 0,35 -> +0,25 Btl` (kum. +`2201036`) | `700 -> 700 ml`; aman secara kumulatif. |
| 20 | `1199218 -> 1107618` (`GOLDEN CURRY S&B`) | `#504003` | `kitchen 0,24 -> +0,23 Pack` (`+0,225` bila gabung `1199303`) | `1.000 -> 1.000 gr` (alternatif `1107855` stok `8 Pack`). |
| 21 | `1107873 -> 1107004` (`Garam Meja @500gr`) | `#900129`, `#902096`, `#902098` | `sg_food 0,42 -> +0,32 Pack` | Gram tetap (`inhalt 1.000 -> 500`). |
| 22 | `3304178 -> 3304097` (`Bowl Take away plastik 350ml`) | `#900132` | `bistro 125 -> +122 Pcs` | `1 -> 1 Pcs`. |
| 23 | `1199303 -> 1107855` (`Bumbu Kari @15gr`) atau gabung `1107618` | `#504003` | `1107855`: `kitchen 8,00 -> +7,67 Pack`; `1107618`: `kitchen 0,24 -> +0,225 Pack` | **Kolisi `#504003`:** pakai `1107855` atau gabung `1107618` jadi `15 gr` (jangan 2 baris `1107618`). |
| 24 | `1107786 -> 1107024` (`Cuka Dixi`) | `#106125` | `kitchen 1,46 -> +1,43 Btl` | `ml` tetap (`inhalt 600 -> 500`). |
| 25 | `1107007 -> 1107784` (`Kecap Asin @600Ml (A)`) | `#110003` (via `#110020`) | `kitchen 0,60 -> +0,59 Btl` | `ml` tetap (`inhalt 620 -> 600`; alternatif `1107858` Haday `kitchen 2,00 -> +1,99`). |

#### B5. Gelombang 2B (`12` Bahan `A2` Berstok `0` di Seluruh VHP, `13` Pasangan Minus, `Rp 211.874`)

Seluruh `12` bahan ini berstok `0` di seluruh gudang VHP (`l-bestand = 0`). **Diblokir keras** oleh Gerbang Pra-Eksekusi agar tidak menimbulkan `13` stok minus baru, sampai Receiving/Gudang (Slot 24) menginput penerimaan/opname atau Chef/Bar menetapkan kode pengganti aktif atau menghapus bahan dari resep:

- **Main Kitchen (`7` barang):** `1110009 Bread Toast (-5,00 Pack)`, `1109025 Hash Brown (-0,40 Pack)`, `1102031 Daging Tetelan Jando (-0,14 Kg)`, `1108013 ANCHOVIES (-0,1333 Can)`, `1106005 Parmesan Cheese @1Kg (-0,075 Kg)`, `1105013 Dry Basil Leaf @102gr (-0,0098 Pack)`, `1199097 JC Hondasi (-0,005 Kg)`.
- **Sunset Grill Food (`4` barang):** `1107575 Tepung Tempura @1kg (-1,26 Kg)`, `1107841 Sambal Bangkok @5000gr (-0,1524 Drg)`, `1199097 JC Hondasi (-0,114 Kg)`, `1107608 Cabe Kering (-0,095 Kg)`.
- **DBC (`1` barang):** `2200018 Tonic Water 330Ml (-2,00 Can)`.
- **Sunset Grill Beverage (`1` barang):** `2200094 Syrup Melon 630ml (M) (-0,0159 Btl)`.

#### B6. Kelompok DML (`20` Bahan Segar Pasar, `Rp 2.214.030`)

1. **`3` DML opsional yang memiliki padanan stok aktif di VHP (`Rp 917.977` -> `Rp 867.975`):** `1101017 -> 1101046` (`Udang Lobster Hidup`, `sg_food 5,20 -> +4,11 Kg`), `1100002 -> 1100016` (`Dada Bebek Fillet`, `kitchen 2,00 -> +0,25 Kg`, margin tipis), dan `1101072 -> 1108010` (`Tuna Can @185gr`, `sg_food 1,00 -> +0,541 Can`, catatan `opening_mismatch` + `balance_drift`: saldo `1 Can` di `sg_food` kini resmi berkode `1108010` eks `SFW-TUNA-CAN` dengan `opening_locked = true` dan `average_price = null`, sedangkan di VHP `l-bestand` stok `2 Can` ada di `kitchen` dan `0` di `sg_food`). Seluruhnya **`0` minus** bila Chef menyetujui pemakaian stok gudang dan saldo `sg_food` dikonfirmasi.
2. **`17` DML murni segar pasar (`Rp 1.296.053`, memicu `19` pasangan minus bila dipaksa potong gudang):**
   - **Main Kitchen (`12`):** `1101063 Ikan Raja Gantang (-10,50 Kg)`, `1101008 Ikan Asin Jambal (-3,36 Kg)`, `1104059 Bayam (-1,40 Kg)`, `1104127 Cabe Hijau Keriting (-0,6525 Kg)`, `1103010 Pisang Kepok (-0,625 Ssr)`, `1104063 Tangkil Muda (-0,56 Kg)`, `1104007 Buncis (-0,555 Kg)`, `1104058 Kelapa Parut (-0,50 Pcs)`, `1101014 Udang Krosok (-0,30 Kg)`, `1104062 Daun Tangkil (-0,112 Kg)`, `1104044 Lettuce Head (-0,101 Kg)`, `1104025 Jamur Merang (-0,05 Kg)`.
   - **Sunset Grill Food (`7`):** `1104070 Kelapa Muda (-36,40 Btr)`, `1103010 Pisang Kepok (-7,1875 Ssr)`, `1101018 Kerang Hijau (-0,50 Kg)`, `1104113 Daun Basil Fresh (-0,46 Ikat)`, `1101019 Kerang Bambu (-0,13 Kg)`, `1104025 Jamur Merang (-0,04 Kg)`, `1104034 Kapri (-0,02 Kg)`.
   - **Keputusan arsitektur (Jalur C):** `17` item ini **tidak boleh** dipaksa masuk pemotongan `out_vhp` karena barang belanja pasar langsung tidak pernah masuk ke stok gudang `l-bestand`. UI `CHECK COGS` (`check-cogs-section.tsx`) memisahkan belanja DML segar pasar ke sub-tab informasi non-stok tersendiri sehingga counter tugas perbaikan VHP turun bersih menuju **`0`** tanpa menghasilkan `19` stok minus palsu (dan terpisah penuh dari tab utama `DML` Google Sheet `dml-section.tsx` beserta pelacak susulan `H+6..H+30` dari commit `e5126ec`).

---

### 3.4 Spesifikasi Jalur C: Gerbang Anti-Stok-Minus dan Opsi Routing Makanan DBC

1. **Matriks Gerbang Pra-Eksekusi Slot 53 (berlaku pada seluruh gelombang B1–B6):**
   - `hotel_after < 0` (defisit fisik hotel): **BLOKIR** sampai Receiving/Opname Slot 24 membukukan stok fisik yang hilang (`Chivas 12`, evaluasi pasca-pilot `Tequila`).
   - `store_after < 0` tetapi `hotel_after >= 0` (salah gudang / belum transfer): **TUNDA** sampai transfer antar-gudang diinput di VHP (`14` pasangan dari `A1` + `A2_CAND`) atau Opsi C1 berlaku.
   - `A2_NOSTOCK` (`12` item berstok `0` se-hotel): **BLOKIR** sampai penerimaan/substitusi/revisi resep di VHP.
   - `DML_PURE` (`17` item segar pasar): **PISAHKAN DI UI**, jangan dipaksa ke `out_vhp`.
2. **Pilihan kebijakan pemilik atas `30` stok minus Makanan di `DBC` (di luar `5` rokok yang wajib ditransfer `Main -> DBC`):**
   - **Opsi C1 (Bila makanan DBC dimasak di Main Kitchen tanpa pantry makanan terpisah di DBC):** perbarui `mapPosOutletToDailyStore` di `src/lib/vhp-cloud/recipe-cogs.ts` agar **menu Makanan (`menuMainGroupNo === 1 && !ingIsBev && !ingIsTobacco`)** pada `DBC` memotong gudang `kitchen` (100% selaras dengan `d'Bar` dan `d'Bistro`), sedangkan menu Minuman (`menuMainGroupNo === 2`, termasuk bahan `MG 1` seperti `Jeruk Nipis`, `Gula Pasir`, dan `Fresh Milk` pada koktail/jus) serta Rokok (`MG 3`) tetap memotong `dbc`. Dampak terverifikasi: **`27` dari `30`** minus makanan di `DBC` langsung bersih (`23` tetap positif di `kitchen`, `4` defisit fisik hotel [`Apple Fuji`, `Emping`, `Kacang Bali`, `Nanas`] berpindah ke `kitchen`, dan `3` bahan `MG 1` menu minuman tetap di `dbc`), serta **`3` minus baru** dari `87` item (`Chicken Nugget`, `Olive Oil`, `Barbeque Sauce`) langsung hilang. **Prasyarat wajib Opsi C1:** rekonsiliasi/transfer `35` saldo awal `MG 1` (`Rp 634.602`) dari opname 30 Nov Store 28 (`dbc -> kitchen`) agar saldo lama tidak menggantung di `dbc`.
   - **Opsi C2 (Jika DBC memang memiliki stok fisik dapur/pantry terpisah, sebagaimana ditunjukkan oleh `35` item `MG 1` pada opname 30 Nov Store 28):** pertahankan pemotongan ke `dbc`, tetapi wajibkan transfer rutin `Kitchen -> DBC` di VHP (`op-art = 4`) untuk seluruh bahan makanan DBC sebelum item makanan DBC diaktifkan.

---

### 3.5 Simulasi Tutup Buku Desember 2026 per `17/12/2026` (Format Tabel 5C, Nol Mutasi VHP)

Untuk menjawab skenario apabila Desember 2026 ditutup pada `17/12/2026` tanpa mengubah apa pun di VHP Cloud (GL VHP masih `Rp 0` untuk `RCV/OUT/COMP/JV-INV` dan `l-op` memiliki `0` `op-art = 3`), simulasi disusun memakai saldo `/data-sheets` pukul `17:03 WIB` sebagai proksi opname akhir, dengan tiga lapisan transparan (seluruh sub-gap cocok tepat `Rp 0` terhadap `TOTAL GAP`):

| Pos Rekonsiliasi (Basis USALI Nett Murni F&B Dept 1, 2, 3, 4, 11) | Sep 2026 (Tutup) | Okt 2026 (Tutup) | Nov 2026 (Tutup) | Des 01–16 Simulasi As-Is (`/data-sheets` 17:03) | Des 01–16 Simulasi Lantai Fisik `>= 0` | Des 01–16 Proyeksi Tutup Buku Wajar |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Pendapatan F&B Nett Otoritatif (GL / FO `rf=85`)** | **Rp 355.464.546** | **Rp 502.857.296** | **Rp 521.792.933** | **Rp 258.875.949** | **Rp 258.875.949** | **Rp 258.875.949** |
| Omzet Nett Beresep + Header Paket (Paid-Guest, pasca Diskon) | Rp 313.803.727 (88,3%) | Rp 418.469.612 (83,2%) | Rp 417.942.033 (80,1%) | Rp 197.629.256 (76,3%) | Rp 197.629.256 (76,3%) | Rp 197.629.256 (76,3%) |
| Omzet Nett Belum Beresep (Breakfast / Banquet / Miss / Open) | Rp 41.074.050 (11,6%) | Rp 78.592.645 (15,6%) | Rp 108.445.950 (20,8%) | Rp 66.259.917 (25,6%) | Rp 66.259.917 (25,6%) | Rp 66.259.917 (25,6%) |
| **Total COGS Resep POS F&B Bruto (incl. OC `artart=11`)** | Rp 106.198.254 | Rp 141.017.970 | Rp 146.357.480 | Rp 66.604.083 | Rp 66.604.083 | Rp 66.604.083 |
| Reklasifikasi Nota OC & Entertainment (`artart=11 -> fs=9`) | -Rp 11.595.311 | -Rp 13.037.332 | -Rp 14.019.493 | -Rp 5.562.012 | -Rp 5.562.012 | -Rp 5.562.012 |
| Koreksi Harga/Takaran (sisa `21 A1` + bug `750 -> 700 ml`)* | -Rp 2.307.505 | -Rp 2.379.483 | -Rp 2.588.046 | -Rp 513.469 | -Rp 513.469 | -Rp 513.469 |
| **COGS Resep Tamu Murni Restated (Berbasis Penjualan POS)** | **Rp 92.295.438** | **Rp 125.601.156** | **Rp 129.749.941** | **Rp 60.528.603** | **Rp 60.528.603** | **Rp 60.528.603** |
| **% COGS Resep Tamu Murni terhadap Nett Beresep + Paket** | **29,41%** | **30,01%** | **31,04%** | **30,63%** | **30,63%** | **30,63%** |
| **Actual / Simulated GL F&B COGS (excl. Other Cash)** | **Rp 106.135.720 (29,9%)** | **Rp 181.947.568 (36,2%)** | **Rp 206.913.028 (39,7%)** | **Rp 45.844.137 (17,7%)** | **Rp 41.949.776 (16,2%)** | **Rp 83,17–86,48 jt (32,1–33,4%)** |
| **TOTAL GAP (GL F&B COGS minus Guest Recipe Restated)** | **+Rp 13.840.282** | **+Rp 56.346.412** | **+Rp 77.163.087** | **-Rp 14.684.466** | **-Rp 18.578.827** | **+Rp 22,64–25,95 jt** |
| 1. Food Gap (`13000101` incl. Food-to-Bev vs Resep Food) | +Rp 18.034.117 | +Rp 35.956.736 | +Rp 43.366.099** | -Rp 3.461.853 | -Rp 4.000.868 | +Rp 23,19–26,50 jt |
| 2. Beverage Gap (`13000201` incl. Bev-to-Food vs Resep Bev) | -Rp 3.561.066 | +Rp 21.541.454 | +Rp 35.074.061** | -Rp 10.673.583 | -Rp 14.028.929 | Rp 0 (target ideal) |
| 3. Tobacco Gap (`13000301` vs Resep Tobacco) | +Rp 369.127 | +Rp 335.304 | +Rp 175.300 | Rp 0 | Rp 0 | Rp 0 |
| 3b. Kemasan/Material & Arang Resep (`MG 3` & `4460001` ke OPEX) | -Rp 1.001.896 | -Rp 1.487.083 | -Rp 1.452.373 | -Rp 549.030 | -Rp 549.030 | -Rp 549.030 |
| 4. Other Cash COGS GL (`53023004 + 57027004`, luar persediaan) | Rp 2.230.000 | Rp 6.730.000 | Rp 3.367.500** | Rp 360.000*** | Rp 360.000*** | Rp 360.000*** |
| **Total GL F&B COGS (incl. Other Cash COGS)** | **Rp 108.365.720 (30,5%)** | **Rp 188.677.568 (37,5%)** | **Rp 210.280.528 (40,3%)** | **Rp 46.204.137 (17,8%)** | **Rp 42.309.776 (16,3%)** | **Rp 83,53–86,84 jt (32,3–33,5%)** |
| **Implied COGS% Omzet Uncosted bila 100% Gap = Uncosted** | **33,7% (wajar)** | **71,7% (ABNORMAL!)** | **71,2% (ABNORMAL!)** | **-22,2% (belum valid: preview & 0 Manual COGS)** | **-28,0% (tertekan defisit fisik)** | **Target wajar: 35%–40% (34,2%–39,2% pasca -Rp 549 rb Kemasan)** |

Catatan penting Tabel 5C:
- `*` Pada kolom Desember pasca-pilot `17:03 WIB`, koreksi harga pilot Tequila (`-Rp 967.323`) sudah terserap ke dalam bruto (`Rp 66.604.083`), sehingga koreksi tersisa untuk `21 A1` adalah `-Rp 513.469` (`Food +Rp 34.659`, `Beverage -Rp 548.128`).
- `**` Pada November 2026, `AAP 40/11/26` ("Fee Tipsit Event DJ SG") membukukan `Rp 305.884` ke `53023001` dan `Rp 243.033` (*backdate* `03/12`) ke `53023002` (total `Rp 548.917`). Bila direklasifikasi ke `Other Cash COGS`, maka Nov `Food Gap = +Rp 43.060.215`, `Beverage Gap = +Rp 34.831.028`, `Other Cash COGS = Rp 3.916.417` (total incl. Other tetap `Rp 210.280.528` / `40,30%`).
- `***` Pada Desember 2026, `jnr 79305` (`CAP 22/12/26` `Rp 360.000`, "Biaya Event DBC Dancer") di buku VHP saat ini masih tercatat pada `53023002` (Beverage COGS) dan wajib direklasifikasi ke `53023004` sebelum tutup buku.
- **Jembatan tepat `Rp 0,00` ke rumus periodik `JV-INV` VHP:** angka As-Is `Rp 45.844.137` (`17,7%`) memakai basis `out_vhp` bersih di `/data-sheets` setelah mengeluarkan OC (`Rp 5.556.828` Food/Bev/Tob) dan `58` baris `out_usage` non-F&B (`HK` `Rp 1.599.940` ke OPEX Rooms + `d'Spa` `Rp 32.059`, ditambah `out_vhp` Spa `Rp 12.076` = `Rp 1.644.074` `OUT To GL` non-F&B). Bila VHP Accounting menjalankan `JV-INV` murni memakai `l-bestand` 1 Des (`val-anf-best`: Food `Rp 39.235.390`, Bev `Rp 65.635.118`, Tob `Rp 1.101.224`) ditambah penerimaan `l-op` aktif (`warenwert`: Food `Rp 56.488.049`, Bev `Rp 45.287.402`, Tob `Rp 5.437.000`) dikurangi `OUT To GL` HK/Spa, `COMP To GL` OC, dan saldo akhir `/data-sheets` (`vk_preis`), maka `JV-INV` F&B COGS menghasilkan **`Rp 45.445.028` As-Is (`17,6%`)** atau **`Rp 41.550.667` Lantai Fisik >= 0 (`16,1%`)**, lebih rendah tepat **`-Rp 399.109`** karena `5` baris `opening_mismatch` F&B ber-kode resmi VHP (`opening_locked = true` pada `sheet_hk_items` vs `0` di VHP `l-bestand`: `+Rp 22.654` Food [`1108010 Tuna Can` `sg_food` eks `SFW-TUNA-CAN` `Rp 21.547`, `1104002 Bawang Merah` `dbc` `Rp 1.108`] dan `+Rp 376.455` Beverage [`2201058 Gilbey's Dry Gin` `bar` eks `BRW-GILBEYS-GIN` `Rp 169.510`, `2200008 Sprite Slim` `bar` eks `BRW-SPRITE-SLIM` `Rp 70.688`, `2201202 Monin Grenadine` `dbc` `Rp 136.257`], di luar `3324036 Ice Tong Kecil` `banquet` `Rp 8.470` non-F&B, dengan `Rp 0` selisih tak terjelaskan).
- Pada kolom `Proyeksi Tutup Buku Wajar`, total `Rp 83,17–86,48 jt` (`32,1%–33,4%`) adalah basis persediaan F&B (`13000101/201/301`, sesudah mengeluarkan `-Rp 549.030` Kemasan MG 3/4 ke OPEX); sebelum dikurangi Kemasan angkanya adalah `Rp 83,72–87,03 jt` (`32,34%–33,62%`).
- Kolom `Simulasi Lantai Fisik >= 0` menunjukkan bahwa bila opname fisik se-hotel tidak boleh minus, selisih `Rp 3.894.361` (`Food Rp 539.015` + `Beverage Rp 3.355.346`) akan semakin menekan COGS buku menjadi `16,2%` Nett (`16,1%` pada basis `JV-INV` murni), yang membuktikan masih adanya penerimaan/belanja tunai spirit Desember yang belum masuk VHP.

---

## 4. Prosedur Rollback Lengkap (Berlaku Mulai `01/12/2026`, Tanpa Mengganggu Inputan Admin)

Bagian ini dirancang agar agen mana pun dapat mengeksekusi rollback secara deterministik cukup dengan merujuk `ADR-015`. Rollback hanya dijalankan atas perintah eksplisit pemilik.

### 4.1 Mekanisme Keamanan Rollback (Mengapa Bulan Tutup Buku & Inputan Admin Tetap Utuh)

1. **Di VHP Cloud:** `recipe_writer.py` hanya memodifikasi baris `h-rezlin` pada `recipe_no` sasaran. Tabel `l-artikel`, `h-artikel`, `l-op`, `l-bestand`, dan jurnal GL bulan tutup buku (`<= 30/11/2026`) tidak disentuh.
2. **Di `analytics.sanghyang.com`:** ketika sinkronisasi `pos-recipes` + `inventory-audit` (atau tombol `"Tarik Data Sekarang"` + `"Hitung Ulang"`) dijalankan setelah rollback VHP:
   - `src/lib/vhp-cloud/pos-audit-persist.ts` hanya memproses bulan terbuka (`period_month >= 2026-12-01`) dan hanya mengganti atau mencabut baris dengan `movement_kind = 'out_vhp'` pada `sheet_hk_movements` serta memperbarui `vhp_pos_daily_consumption`.
   - Jika suatu kode bahan baru sebelumnya memicu penyisipan baris `0-stok` otomatis di `sheet_hk_items` (baris tanpa stok awal, tanpa `in`, tanpa transfer, dan tanpa masukan admin), `pos-audit-persist.ts` otomatis membersihkannya setelah `out_vhp` dicabut.
   - `public.recalc_web_stock_month(property_id, store, '2026-12-01')` menghitung ulang `stock_akhir` secara atomik dengan `pg_advisory_xact_lock`, tanpa menghapus atau mengubah satu baris pun dari `in_manual`, `out_sales`, `out_usage`, `out_manual_menu`, `wip_in`, `wip_out`, transfer `'web_manual'`, maupun `stock_awal` (`opening_locked`).

---

### 4.2 Prosedur Rollback Jalur B: Resep VHP Cloud Slot 53 (Termasuk Pilot `2201020 -> 2201126`)

#### A. Spesifikasi Rollback Siap Pakai untuk Pilot `2201020 -> 2201126` (`7` Resep)

Simpan JSON berikut (misalnya ke `backups/vhp-recipes/rollback_pilot_2201126_to_2201020.json`) bila pemilik memerintahkan rollback pilot Tequila:

```json
[
  { "recipe_no": 802006, "old_artnr": 2201126, "new_artnr": 2201020, "new_qty": 30.0,  "new_lostfact": 0.0 },
  { "recipe_no": 804006, "old_artnr": 2201126, "new_artnr": 2201020, "new_qty": 750.0, "new_lostfact": 0.0 },
  { "recipe_no": 800012, "old_artnr": 2201126, "new_artnr": 2201020, "new_qty": 15.0,  "new_lostfact": 0.0 },
  { "recipe_no": 800030, "old_artnr": 2201126, "new_artnr": 2201020, "new_qty": 15.0,  "new_lostfact": 0.0 },
  { "recipe_no": 800039, "old_artnr": 2201126, "new_artnr": 2201020, "new_qty": 20.0,  "new_lostfact": 0.0 },
  { "recipe_no": 800056, "old_artnr": 2201126, "new_artnr": 2201020, "new_qty": 15.0,  "new_lostfact": 0.0 },
  { "recipe_no": 800076, "old_artnr": 2201126, "new_artnr": 2201020, "new_qty": 30.0,  "new_lostfact": 0.0 }
]
```

*(Catatan: jika Opsi B3 sudah mengubah `#800076` dari `2201126 -> 2201059`, maka pada baris `#800076` gunakan `"old_artnr": 2201059` saat rollback ke `2201020` atau `2201126`.)*

#### B. Generator Otomatis Spesifikasi Rollback untuk Seluruh Gelombang B1–B6

Setiap eksekusi `--apply` oleh `recipe_writer.py` selalu menulis berkas log deterministik `backups/vhp-recipes/audit_vhp_recipes_<TIMESTAMP>.json` yang menyimpan `recipe_no`, `old_artnr`, `old_qty`, `new_artnr`, `new_qty`, dan `new_lostfact` (serta snapshot penuh `backup_vhp_recipes_<TIMESTAMP>.json`). Untuk membuat spesifikasi rollback 1 item tertentu atau seluruh batch:

```bash
vhp-linux/.venv/bin/python - <<'PY'
import json
from pathlib import Path

AUDIT_FILE = Path("backups/vhp-recipes/audit_vhp_recipes_<TIMESTAMP>.json")
OUT_SPEC = Path("backups/vhp-recipes/rollback_<TIMESTAMP>.json")
FILTER_NEW_ARTNR = None  # isi {2201124} untuk rollback 1 item saja, atau None untuk semua

audit = json.loads(AUDIT_FILE.read_text())
rollback_spec = []
for row in reversed(audit["applied"]):
    if FILTER_NEW_ARTNR and int(row["new_artnr"]) not in FILTER_NEW_ARTNR:
        continue
    rollback_spec.append({
        "recipe_no": int(row["recipe_no"]),
        "old_artnr": int(row["new_artnr"]),
        "new_artnr": int(row["old_artnr"]),
        "new_qty": float(row["old_qty"]),
        "new_lostfact": float(row.get("new_lostfact", 0.0)),
    })

OUT_SPEC.write_text(json.dumps(rollback_spec, indent=2) + "\n")
print(f"Tersimpan {len(rollback_spec)} baris spesifikasi rollback -> {OUT_SPEC}")
PY
```

*(Nilai `new_qty` otomatis mengambil `row["old_qty"]`, sehingga untuk Jack Daniel `#804002` takaran kembali `700 -> 750`, dan untuk JW Black kembali `700 -> 750` serta `1.400 -> 1.500`.)*

#### C. Urutan 5 Langkah Eksekusi Rollback Jalur B

1. **Verifikasi prasyarat & dry-run wajib (0 mutasi):**
   ```bash
   vhp-linux/.venv/bin/python -m vhp_linux.recipe_writer preflight --env-file .env.local
   vhp-linux/.venv/bin/python -m vhp_linux.recipe_writer replace --env-file .env.local --spec backups/vhp-recipes/<rollback_spec>.json
   ```
   Pastikan `planned_count` sama persis dengan jumlah baris target, `0` galat validasi, dan `new_qty` cocok 100% terhadap `backup_vhp_recipes_<TIMESTAMP>.json`.
2. **Eksekusi tulis rollback per baris resep (hanya setelah persetujuan pemilik):**
   ```bash
   vhp-linux/.venv/bin/python -m vhp_linux.recipe_writer replace --env-file .env.local --spec backups/vhp-recipes/<rollback_spec>.json --apply
   ```
   `recipe_writer.py` otomatis membuat backup JSON pra-rollback, menambah baris kode lama dulu, memverifikasi keberadaan baris lama di VHP live, baru menghapus baris kode baru, lalu melepas kunci `queasy` (`lock_released: true`).
3. **Verifikasi langsung di VHP Cloud (baca-saja):**
   Jalankan `vhp-linux/.venv/bin/python -m vhp_linux.recipe_writer inspect --env-file .env.local --recipe <recipe_no>` untuk sampel atau seluruh resep ter-rollback. Pastikan kode bahan, `menge`, dan `final_line_count` kembali identik, tidak ada kunci `queasy` tertinggal, serta `l-artikel`/`h-artikel` tetap utuh.
4. **Sinkronisasi ulang periode berjalan (`>= 01/12/2026`) ke `analytics.sanghyang.com`:**
   Tekan tombol **`"Tarik Data Sekarang"`** di `/data-sheets` (atau jalankan workflow sinkronisasi VHP Cloud baca-saja), lalu pastikan `Hitung Ulang` periode `01/12/2026` s.d. tanggal berjalan selesai.
5. **Verifikasi bukti pasca-rollback di basis data produksi (baca-saja):**
   - Baris `out_vhp` pada kode baru untuk periode `>= 2026-12-01` sudah dicabut dan kembali ke status semula (`preview` di `CHECK COGS`).
   - Jumlah baris `in_manual`, `out_sales`, `out_usage`, `out_manual_menu`, `wip_*`, `sheet_stock_transfers` (`source = 'web_manual'`), dan `stock_awal` (`opening_locked = true`) identik sebelum dan sesudah rollback (`0` baris inputan admin berubah).
   - Saldo tutup buku `<= 30/11/2026` tetap `0` selisih.

---

### 4.3 Prosedur Rollback Jalur A dan Jalur C (Tanpa Mengganggu Inputan Admin)

Karena Jalur A tidak pernah menghapus baris `web_manual` (hanya mengisi `reconciled_by_transfer_id` saat cocok dengan VHP dan mencatat seluruh aksi otomatis ke `sheet_audit_logs` dengan `actor_username = 'system:vhp-transfer'`), dan Jalur C hanya memengaruhi perutean `out_vhp` periode terbuka serta pemisahan tampilan tab DML:

1. **Rollback kode aplikasi (atas persetujuan pemilik):** jalankan `git revert <commit_jalur_a_c>`, verifikasi tes dan deploy, lalu jalankan `"Tarik Data Sekarang"` + `"Hitung Ulang"` untuk `period_month >= '2026-12-01'`.
2. **Rollback data periode berjalan (`period_month >= '2026-12-01'`) tanpa menyentuh inputan admin (opsional untuk mengembalikan rekonsiliasi otomatis tanggal `1–8` Jalur A):**
   - Ambil daftar ID transaksi yang di-*auto-reconcile* dan baris `vhp_sync` tanggal `1–8` dari `sheet_audit_logs` (`actor_username = 'system:vhp-transfer'`, `period_month >= '2026-12-01'`).
   - Dalam satu transaksi atomik (`BEGIN` ... `COMMIT`) setelah uji kering di PostgreSQL lokal (`127.0.0.1:55432`):
     1. Setel kembali `reconciled_by_transfer_id = NULL` pada baris `sheet_stock_transfers` (`source = 'web_manual'`) yang di-*auto-reconcile* oleh Jalur A.
     2. Hapus baris `sheet_stock_transfers` (`source = 'vhp_sync'`) khusus tanggal `1–8` yang diposting oleh Jalur A beserta pasangan `sheet_hk_movements`-nya (`transfer_id`).
     3. Panggil `public.recalc_web_stock_month(property_id, store, '2026-12-01')` untuk setiap gudang yang terdampak.
   - **Jaminan integritas:** nol baris `web_manual`, `in_manual`, `out_usage`, `out_sales`, `out_manual_menu`, maupun `wip_*` milik admin yang terhapus atau berubah.

---

## 5. Konsekuensi dan risiko terkendali

- **Positif:**
  - Menghilangkan `7` notifikasi terbalik, `17` alarm palsu kotak kuning, dan minus `-5` `Sayap Ayam` di `Main Store`, serta memantau `27` (tanggal `1–8`) + `18` (tanggal `9–31`) transfer manual yang belum masuk VHP sambil menyebut nama penginput.
  - Menyediakan jalur tuntas dari **`87` item menuju `0`** (`21 A1 + 34 A2_CAND + 12 A2_NOSTOCK + 3 DML_OPT + 17 DML_PURE` + `4` spirit proaktif `1B` + `#800076`) sambil mencegah **`47` pasangan stok minus baru** melalui Gerbang Pra-Eksekusi Anti-Stok-Minus.
  - Menghentikan bug *over-deduct* `+7,14%` pada Jack Daniel dan JW Black, mengoreksi klasifikasi biaya event (`AAP 40/11/26` Nov dan `CAP 22/12/26` Des), mencegah `3` kolisi Slot 53 pada `#103001`/`#110010`/`#504003`, serta menyelesaikan `27/30` stok minus makanan di `DBC` bila Opsi C1 dipilih (disertai pemindahan `35` saldo awal `MG 1` Store 28).
  - Seluruh perubahan tercatat dalam manifest audit JSON dan 100% dapat di-rollback per resep mulai `01/12/2026` tanpa mengganggu inputan admin maupun tutup buku `<= 30/11/2026`.
- **Risiko operasional yang dikendalikan secara eksplisit:**
  - **Tanpa Gerbang Anti-Stok-Minus**, mengubah seluruh `87` item sekaligus akan langsung memunculkan `47` pasangan stok minus (`Main Kitchen 21`, `Sunset Grill Food 15`, `DBC 6`, `d'Bar 2`, `d'Bistro 1`, `d'Spa 1`, `Sunset Grill Beverage 1`), di samping pilot `2201126 Tequila` (`-9,61 Btl` di `DBC`) yang sudah telanjur minus. Gerbang Bagian 3.4 memblokir aktivasi item berisiko sampai prasyarat gudang/receiving/routing tuntas.
  - **Batch pertama yang 100% bebas stok minus (`0` minus)** bila pemilik ingin bergerak segera adalah: **`17` item `A1` aman** (termasuk Jack Daniel `750 -> 700 ml`), **`4` spirit proaktif `1B`**, **`#800076` (`B3`, memulihkan `+0,04 Btl` Tequila)**, serta **`3` DML opsional** (`Lobster`, `Dada Bebek` [sisa `0,25 Kg`], dan `Tuna Can` [konfirmasi `opening_mismatch` `1 Can` `sg_food`]).
  - **Realisasi Gelombang 1 (`2026-12-18`, status `Berlaku`):**
    1. **Jalur A diterapkan penuh:** acuan tunggal VHP untuk tanggal `1–31` saat `todayDay >= 9` (guard tanggal `1–8` tetap aktif saat `todayDay <= 8`), auto-rekonsiliasi `web_manual` tanpa menghapus inputan admin (`action = 'transfer_reconcile'`, `after_data.auto_reconcile = true`), penghapusan total kategori terbalik `"Hanya di VHP"`, penyebutan nama penginput pada lonceng `/data-sheets` dan `/pantauan-harian`, peredaman alarm palsu kotak kuning memakai `vhp_transfer_staging`, serta pemisahan header popup Outgoing tanggal terpilih vs peringatan tanggal lain.
    2. **Jalur B Gelombang 1 (`83` baris resep aman) diterapkan live di VHP Cloud Slot 53 (`18/12/2026 01:38–01:44 WIB`):** `17` item `A1` aman (`34` baris, termasuk Jack Daniel `#804002` `2201011 -> 2201124` `750 -> 700 ml`), `4` spirit proaktif `1B` (`48` baris pada `45` resep unik, termasuk JW Black `750 -> 700` dan `1.500 -> 1.400 ml`), serta `#800076 WHISKEY COLA PROMO` (`B3`: `2201126 -> 2201059` `30 ml`, memulihkan `+0,04 Btl` Tequila di `DBC`). Terverifikasi live `83/83` baris tepat di VHP Cloud, `0` perubahan nama `l-artikel`/`h-artikel`, `0` kunci `queasy` tertinggal, `0` stok minus baru (lulus `evaluate_anti_stock_minus_gate` `--stock-gate`). Berkas pemulihan: backup pra-eksekusi `backups/vhp-recipes/backup_vhp_recipes_20261217T183838Z.json` (`2.275` resep, `15.829` baris), manifest audit `backups/vhp-recipes/audit_vhp_recipes_20261217T184418Z.json`, dan spesifikasi rollback deterministik siap pakai `backups/vhp-recipes/rollback_adr015_batch1_safe_83lines_20261217T184418Z.json`.
    3. **Jalur C diterapkan penuh untuk gerbang & UI DML:** `evaluate_anti_stock_minus_gate` (`--stock-gate`) aktif di `recipe_writer.py`, pemisahan sub-tab `Bahan Segar Pasar (DML)` (`is_fresh_dml`) di `check-cogs-section.tsx` dan `daily-monitor.ts` (tanpa menyentuh `dml-section.tsx`), serta cek pertahanan berlapis `is_active` pada `saveHkWebItem` dan `addItemFromVhpMasterAction`. Untuk Makanan `DBC`, **Opsi C2 dipertahankan sementara** (tidak memindah paksa `35` saldo awal Store 28 `Rp 634.602` yang terkunci `opening_locked`) sampai pemilik memutuskan Opsi C1 atau transfer rutin `Kitchen -> DBC`.
    4. **Item yang sengaja ditahan oleh Gerbang Anti-Stok-Minus (menunggu prasyarat operasional Gelombang 2):** `4` item `A1` (`Chivas 12` defisit hotel `-5 Btl`, `Chicken Nugget`, `Olive Oil`, `Gula Pasir`), `34` item `A2_CAND` (menunggu konfirmasi merek/dosis Chef & Bar + 3 resolusi kolisi + 9 transfer gudang), `12` item `A2_NOSTOCK` (`0` stok se-hotel), `3` `DML_OPT` (`Lobster`, `Dada Bebek`, `Tuna Can` menunggu konfirmasi Chef), serta pilot `2201126 Tequila` dipertahankan sambil menunggu Receiving/transfer `fadli` di VHP.
