# Catatan rilis 5 Desember 2026: TikTok Ads dan Engineering

Untuk yang menarik kode ini dari GitHub dan menerbitkan aplikasinya. Migrasi 0098, 0099, 0100, dan 0101 **sudah dipasang** di
Supabase produksi (`fckrcmjcnfzqmyhdstwm`), jadi cukup `git pull` lalu deploy seperti biasa.

## Ringkasan yang sudah di-push

| Commit | Isi |
|---|---|
| `9a5b2e3` (4 Des) | Tab TikTok Ads terisi data kampanye dan bagian "Pengunjung iklan TikTok di website" |
| `1c895e7` (5 Des) | Bagian baru **Engineering** (WO, MR, RAB, SPK, BAPP), hak akses Engineering di Pengaturan, catatan ini |
| `da6b2d7`, `0fa8434` (5 Des) | Pengetatan keamanan Engineering: jalur foto, tanggal MR, unggah foto hanya untuk akun Engineering |
| BAPP sesuai kertas (5 Des sore) | BAPP mengikuti formulir kertas Sanghyang: rincian biaya, centang PPh 23, terbilang, tiga tanda tangan dengan jabatan |

Tidak ada variabel env baru.

## TikTok Ads

**Letak:** menu **Marketing** → tab **Iklan** → pilih **TikTok Ads** (`/marketing?bagian=iklan&lihat=tiktok`).

Isinya:

- Daftar kampanye TikTok dengan status, anggaran total, dan tanggal selesai.
- **Pengunjung iklan TikTok di website**: kunjungan, rata-rata lama di website, klik WhatsApp + telepon, dan mulai pesan
  kamar. Dibaca langsung dari Google Analytics (sumber `tiktok / paid`), memakai env GA4 yang sudah ada.

Data kampanye diisi dari tarikan agen lewat koneksi TikTok (MCP), karena izin API resmi TikTok untuk server aplikasi
masih menunggu persetujuan TikTok (aplikasi pengembang "Sanghyang Analytics" sudah diajukan 4 Des, status Pending).
Setelah disetujui, tombol "Tarik langsung dari TikTok" bisa dipakai dengan `TIKTOK_ADS_ACCESS_TOKEN` dan
`TIKTOK_ADVERTISER_ID`. Panduan lengkapnya ada di folder catatan marketing pemilik.

Berkas utama: `src/lib/marketing/tiktok-mcp-snapshot.ts`, `src/lib/marketing/ga4.ts` (`ga4SourceQuality`),
`src/components/marketing/tiktok-ads-view.tsx`, `scripts/ops/import-tiktok-ads-snapshot.ts --mcp-file ...`.

## Engineering

**Letak:** menu kiri **Engineering** (ikon kunci pas), di bawah Daily Inventory. Hanya muncul untuk akun yang diberi hak.

### Alur

**WO (perbaikan dari departemen)**

1. Petugas input WO membuat WO: departemen (SPA, Bistro, Room, SG, DBC, DBar, HK, Other), lokasi, masalah, Urgent/Normal.
   Batas selesai: **Urgent** di hari WO masuk, **Normal** paling lambat 3 hari.
2. Engineering menerima WO, lalu cek stok gudang Engineering:
   - **Stok ada**: pilih barang dan jumlahnya. Stok Engineering di Daily Inventory langsung berkurang, tercatat dengan
     nomor WO.
   - **Stok tidak ada**: buat **MR**, cetak, tanda tangan GM dan direksi di kertas, lalu tandai "Sudah di-ACC" dengan foto
     lembarnya. Setelah barang datang, tekan "Barang sudah datang". Selama menunggu MR, hitungan batas waktu berhenti.
   - Tanpa bahan: langsung dikerjakan sendiri, atau diserahkan ke vendor.
3. Pekerjaan oleh **vendor** wajib punya **SPK** sebelum BAPP.
4. **BAPP** menandai pekerjaan selesai. Tanpa BAPP, pekerjaan dianggap belum selesai.

**RAB (pekerjaan besar)**: hanya dibuat Engineering. Tidak boleh memakai stok gudang, selalu lewat MR.
Alurnya RAB → MR → (SPK bila vendor) → BAPP.

### Halaman

| Alamat | Isi |
|---|---|
| `/engineering` | Daftar dan jadwal: Berjalan, Terlambat, Selesai bulan ini, Semua; dikelompokkan Terlambat, Hari ini, Besok, 7 hari ke depan; cari dan saring per departemen |
| `/engineering/baru?jenis=wo` / `?jenis=rab` | Formulir WO, formulir RAB (kelompok pekerjaan, subtotal, rekapitulasi otomatis) |
| `/engineering/[id]` | Tahap progres, rincian, dokumen terkait (MR, SPK, BAPP, pemakaian stok), langkah berikutnya, riwayat |
| `/cetak/engineering/{wo,mr,rab,spk,bapp}/[id]` | Lembar cetak dengan bentuk formulir kertas yang sekarang |
| `/pengaturan` → Hak akses Engineering | Centang per pengguna: Buat WO, Engineering, Lihat progres |

Nomor dokumen dibuat otomatis: `WO/2026/12/0001`, `MR/...`, `RAB/...`, `SPK/...`, `BAPP/...`.

### Hak akses awal

| Akun | Hak |
|---|---|
| `demon` | Buat WO (catatan: berperan **admin**, jadi otomatis punya hak penuh) |
| `devita` | Engineering (juga bisa membuka halaman ini walau akunnya khusus Daily Inventory) |
| `farras` | Penuh |
| Admin lain | Selalu penuh |

### Database (sudah terpasang di produksi)

- `supabase/migrations/0098_engineering_work_orders.sql`: tabel `eng_*` ber-RLS, fungsi `eng_*` (semua perubahan lewat
  fungsi ini supaya penomoran, tahap, riwayat, dan pemakaian stok satu transaksi), bucket privat `engineering-files`
  untuk foto.
- `supabase/migrations/0099_engineering_helper_lockdown.sql`: menutup fungsi bantu `_eng_set_status`,
  `_eng_next_number`, `_eng_lock_job` dari akun login (temuan tinjauan keamanan).
- Tercatat di `supabase_migrations.schema_migrations` sebagai `20261205000100` dan `20261205000200`.
- `supabase/migrations/0100_engineering_photo_and_date_guards.sql`: jalur foto wajib di folder pekerjaan itu sendiri,
  tanggal MR tidak boleh di masa depan atau sebelum WO/RAB, lama menunggu barang dihitung dari waktu server. Tercatat
  sebagai `20261205000300`.
- Unggah foto (MR ACC wajib, BAPP sebelum/sesudah boleh kosong) hanya untuk akun Engineering dan pekerjaan yang sah.
- `supabase/migrations/0101_engineering_bapp_lines_pph23.sql`: rincian BAPP (`eng_bapp_lines`), kolom `pph23`, nama dan
  jabatan penanda tangan. Tercatat sebagai `20261205000400`.
- `supabase/migrations/0102_engineering_logic_fixes.sql` (**menunggu pemasangan pemilik di produksi**, lihat `docs/plans/ROLLOUT_PRODUKSI.md` butir 6): penegakan OCC ketat, pencegahan stok gudang minus di `eng_use_stock`, konsistensi tahap SPK/pelaksana (termasuk WO `diterima` langsung `dikerjakan` saat SPK terbit dan pembatalan vendor sebelum SPK), kronologi tanggal SPK/BAPP (termasuk `BAPP_BEFORE_MR`), `workDays`/`paymentDays` bilangan bulat anti-overflow, `pph23` hanya saat total BAPP > 0, normalisasi `can_view` di `eng_set_user_access`, dan `volume > 0` + departemen opsional pada RAB. Penjagaan setara sudah aktif di lapisan Server Action sehingga aman di-deploy lebih dulu.

### BAPP (mengikuti contoh kertas "BAPP Pembuatan Grill SG")

- **Rincian biaya**: bila pekerjaan punya SPK, baris disalin dari SPK saat BAPP dibuat (database mengabaikan baris dari
  layar). Tanpa SPK, Engineering mengisi baris sendiri; barang dari MR dan pemakaian gudang sudah terisi, tinggal harga.
- **Centang PPh 23 (2%)**: tercentang otomatis bila ada SPK, kosong untuk pekerjaan tim sendiri; tetap bisa diubah.
  Dicetak Total Penyelesaian, PPH 23, Total dibayar, dan Terbilang.
- **Tanda tangan**: Dibuat oleh (Admin Engineering), Mengetahui (Chief Engineering), dan manager departemen peminta,
  masing-masing dengan nama dan jabatan. Terisi dari BAPP terakhir (manager dari BAPP terakhir departemen yang sama).
- Lembar cetak memakai logo `public/brand/sanghyang-logo-color.webp`.

### Sudah diuji

- `tsc` 0 galat, `eslint` bersih, `vitest` semua lulus (lihat hasil di bawah sebelum push).
- Alur lengkap diuji langsung di database sebagai demon, devita, dan awi dalam transaksi yang dibatalkan: WO sampai
  BAPP, pakai stok (stok dan catatan Daily Inventory berubah benar), vendor ditolak tanpa SPK, RAB ditolak memakai stok,
  akun tanpa hak ditolak dan tidak bisa membaca data. Tidak ada data uji yang tertinggal.
- **Belum dicek:** tampilan di layar oleh pemilik. Mohon cek `/engineering` di desktop dan HP setelah deploy.

Rancangan dan keputusan pemilik: `docs/plans/specs/2026-12-05-engineering-wo-rab.md`. Catatan rollout:
`docs/plans/ROLLOUT_PRODUKSI.md` bagian "Engineering".
