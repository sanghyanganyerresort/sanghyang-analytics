# Konsolidasi Proyek TikTok Ads ke Sanghyang Analytics

Tanggal: 30 November 2026
Sumber asal: `D:\WORKSPACE\PROJECTS\TIKTOKADS`
Status: Dikerjakan lokal (belum di-commit, belum di-push, dan belum dijalankan ke produksi)

## 1. Ringkasan Konsolidasi

Workspace `TIKTOKADS` tidak memiliki aplikasi web maupun basis data tersendiri, melainkan berisi koneksi asisten TikTok Business (`tt-ads-mcp-layer` dan `tt-ads-mcp-organic-social`), catatan audit November 2026, serta rancangan kampanye Desember 2026. Seluruh kebutuhan tampilan dan penyimpanannya kini digabung ke `sanghyang-analytics`:

- Tab `Meta Ads` yang belum terpakai di `/marketing` diganti menjadi tab **TikTok Ads** (`?bagian=tiktok`; tautan lama `?bagian=meta` otomatis diarahkan ke `?bagian=tiktok`).
- Ditambahkan migrasi `supabase/migrations/0089_tiktok_ads.sql` berisi 3 tabel ber-RLS properti (`tiktok_ads_account_state`, `tiktok_ads_campaigns`, `tiktok_ads_daily`) dan fungsi transaksi `upsert_tiktok_ads_report`.
- Dua jalur pengisian data tersedia pada tab TikTok Ads:
  1. **Jalur langsung (aktif sekarang):** unggah file ekspor `.csv` atau `.xlsx` dari TikTok Ads Manager lewat formulir unggah di halaman Marketing. File ekspor November 2026 siap pakai sudah disiapkan di `data/raw/tiktok/tiktok-ads-nov-2026-export.csv` (tidak ikut Git).
  2. **Jalur otomatis penuh (siap pakai nanti):** penarikan resmi melalui TikTok Business API v1.3 (`syncTikTokAdsFromApi`) begitu kredensial Developer App (`TIKTOK_ADS_ACCESS_TOKEN` dan `TIKTOK_ADVERTISER_ID`) dipasang di server Vercel.
- Koneksi asisten TikTok (`tiktok-ads` dan `tiktok-social`) ikut ditambahkan ke `.mcp.json` lokal proyek ini.

## 2. Catatan Audit November 2026 & Rancangan Kampanye Desember 2026

Berdasarkan pembacaan resmi akun iklan `Sanghyang Indah Spa Resort` (`7704896690926698502`) pada 26 November 2026:

- **Kampanye November (`Lead generation20261112102608`, ID `1881621349807362`, status mati):**
  - Belanja total Rp394.479 (12 Nov: Rp300.741, 13 Nov: Rp93.738), 76.789 tayangan, 76.629 jangkauan, 572 klik tujuan, CTR 0,74%, CPC Rp689, CPM Rp5.137, 28 konversi DM TikTok (Rp14.088 per konversi).
  - Kontribusi organik sampingan: 46 pengikut baru, 262 kunjungan profil, 352 suka, 17 komentar, 6 dibagikan.
  - Catatan akun: saldo iklan Rp0, verifikasi nomor telepon belum selesai, dan Pixel di daftar akun masih 0.
- **Kampanye Desember yang disiapkan:**
  1. `WEBSITE SANGHYANG.COM` (ID `1882943217363265`): status **ENABLE**, anggaran total Rp2.000.000 (1-31 Desember 2026), tujuan kunjungan laman `https://sanghyang.com`, belum bisa tayang karena video iklan belum dipasang dan saldo masih Rp0.
  2. `DM TIKTOK` (ID `1882922246167602`): status **DISABLE** sebagai cadangan agar tidak jalan bersamaan dan tidak menggandakan anggaran.

## 3. Langkah Penerapan ke Produksi (Sebelum atau Saat Push/Deploy)

1. Pastikan seluruh pengujian lokal (`npm run typecheck`, `npm run lint`, `npm test`) lulus saat memori laptop mencukupi.
2. Terapkan migrasi `supabase/migrations/0089_tiktok_ads.sql` ke basis data Supabase target dan PostgreSQL lokal sebelum atau sesudah kode di-push (selama tabel belum terpasang, tab TikTok Ads menampilkan pemberitahuan jujur bahwa tabel belum dipasang).
3. Setelah migrasi terpasang, pemilik dapat langsung mengunggah `data/raw/tiktok/tiktok-ads-nov-2026-export.csv` di tab **TikTok Ads**, atau mengisi status lengkap 3 kampanye beserta data harian lewat skrip `scripts/ops/import-tiktok-ads-snapshot.ts` atas izin eksplisit.

## 4. Tindakan Pemilik yang Masih Menunggu di Akun TikTok

- Selesaikan verifikasi nomor telepon di akun TikTok Ads Manager `7704896690926698502`.
- Isi saldo iklan (saat ini Rp0) dan siapkan 3 sampai 5 video (kamar, kolam, sunset, promo) sebelum memasang iklan di kampanye `WEBSITE SANGHYANG.COM`.
- Opsional untuk penarikan harian otomatis ke aplikasi: ajukan persetujuan TikTok Developer App lalu isi `TIKTOK_ADS_ACCESS_TOKEN` dan `TIKTOK_ADVERTISER_ID` pada variabel server.
