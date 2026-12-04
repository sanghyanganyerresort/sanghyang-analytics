# Rancangan: bagian Engineering (WO, MR, RAB, SPK, BAPP)

Status: disetujui pemilik 5 Des 2026 ("sudah sesuai, langsung kerjakan"); dibangun 5 Des 2026, menunggu migrasi 0098 dan uji pemilik di localhost.

## Permintaan pemilik (5 Des 2026)

Bagian baru Engineering dengan dokumen WO, MR, RAB, SPK, dan BAPP sebagai isian, mengikuti format kertas yang sekarang
(contoh foto: Work Order No 014784, Material Request No 11346, RAB "Pembuatan Meja Cuci Piring WS-01", SPK
SPK/AC/001/fin/VI/2026). Beberapa pengguna bisa mengisi.

Alur WO: dibuat oleh satu petugas khusus input WO, memilih departemen (SPA, Bistro, Room, SG, DBC, DBar, HK, Other) →
diterima akun Engineering → cek stok gudang Engineering → stok ada: dikerjakan sesuai jadwal → BAPP; stok tidak ada:
MR → cetak → ACC → barang dibeli → dikerjakan → BAPP. Dikerjakan vendor: SPK wajib sebelum BAPP. Tanpa BAPP berarti
belum selesai.

Alur RAB (biaya besar): hanya Engineering yang membuat (tombol khusus), tidak boleh memakai stok gudang. Sendiri:
RAB → MR → BAPP. Vendor: RAB → MR → SPK → BAPP.

## Keputusan pemilik

1. MR dicetak dengan format yang sama seperti formulir sekarang, lalu ditandatangani GM dan direksi di kertas. Di
   aplikasi Engineering menandai "Sudah di-ACC" dan menyimpan foto lembar bertanda tangan.
2. Jadwal WO (sementara, bisa diubah nanti): URGENT selesai di hari WO masuk; NORMAL paling lambat 3 hari sejak WO
   masuk. Ada tampilan jadwal supaya rapi. WO lewat batas tanpa BAPP ditandai terlambat.

3. Pengguna (sementara): petugas input WO memakai akun `demon` dulu; peran kedua adalah Engineering. Pemilik ingin hak
   tiap pengguna bisa diatur sendiri di halaman Pengaturan (sekarang hak akses masih daftar tetap di
   `src/lib/auth/capabilities.ts`, misalnya `devita` khusus HK dan Engineering di Daily Inventory).

## Pertanyaan terbuka

- (Diputuskan 5 Des: akun Engineering = `devita` yang sudah ada.)
- (Diputuskan 5 Des: ya. Saat WO memakai stok, Engineering memilih barang dan jumlah; stok Engineering di Daily
  Inventory langsung berkurang dan pemakaiannya tercatat dengan nomor WO.)
- (Diputuskan 5 Des, sementara sampai pemilik mengirim format kertas: BAPP berisi nomor dan tanggal selesai, nomor WO
  atau RAB, lokasi dan pekerjaan yang dikerjakan, pelaksana sendiri atau vendor + nomor SPK, foto sebelum dan
  sesudah, tanda tangan pelaksana, departemen peminta, dan Engineering.)
- (Diputuskan 5 Des: penomoran baru dari awal di aplikasi, saling terhubung WO/RAB → MR → SPK → BAPP supaya riwayatnya
  mudah ditelusuri; usulan format WO/2026/12/0001.)
- (Diminta 5 Des: tahap progres yang bisa dipantau GM dan direksi; usulan tahap menunggu persetujuan.)

## Yang dibangun (5 Des 2026)

- Database `supabase/migrations/0098_engineering_work_orders.sql`: `eng_jobs` (WO dan RAB, tahap, batas waktu, versi), `eng_job_events`
  (riwayat), `eng_rab_lines`, `eng_material_requests` + `eng_mr_lines`, `eng_spk` + `eng_spk_lines`, `eng_bapp`, `eng_stock_usage`,
  `eng_user_access`, `eng_counters` (nomor PREFIX/YYYY/MM/NNNN). Semua perubahan lewat fungsi `eng_*` yang memeriksa hak dan tahap;
  pemakaian stok memanggil `record_web_stock_movements('eng', ...)` di transaksi yang sama. Foto di bucket privat `engineering-files`.
- Aturan tampilan dan pesan: `src/lib/engineering/model.ts` (+ tes). Data: `src/lib/engineering/queries.ts`. Aksi: `src/lib/actions/engineering.ts`.
- Halaman: `/engineering` (daftar dan jadwal: Berjalan, Terlambat, Selesai bulan ini, Semua; dikelompokkan Terlambat, Hari ini,
  Besok, 7 hari ke depan), `/engineering/baru?jenis=wo|rab`, `/engineering/[id]` (tahap, rincian, dokumen, langkah berikutnya,
  riwayat), cetak `/cetak/engineering/{wo,mr,rab,spk,bapp}/[id]`, Pengaturan → Hak akses Engineering.
- Batas waktu berhenti saat menunggu ACC MR dan barang; saat barang datang batas WO digeser sebanyak hari menunggu.
- Teks SPK cetak mengikuti contoh SPK pemilik (syarat 1 sampai 9, kuitansi atas nama PT. Bina Wahana Pusaka).
