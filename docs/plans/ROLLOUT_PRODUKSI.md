# Rencana Penerapan ke Produksi (Rollout Plan)

Dokumen ini adalah panduan operasional langkah demi langkah bagi pemilik repositori untuk menerapkan perubahan skema, perbaikan integritas data, dan migrasi registri kompetitor ke lingkungan basis data produksi (Supabase PostgreSQL 17.11).

> [!IMPORTANT]
> Sesuai Aturan Keras No. 2, agen/worker dalam swarm **DILARANG KERAS** menjalankan migrasi, modifikasi, atau penulisan langsung ke basis data produksi. Seluruh langkah di bawah ini disiapkan untuk dieksekusi secara aman dan mandiri oleh pemilik setelah pengujian di lingkungan lokal selesai dan terverifikasi 100%.

---

## 1. Ringkasan Perubahan

| Komponen | Perubahan | Dampak di Produksi |
|---|---|---|
| **Enum `ScrapeJob`** | Penambahan nilai: `rates`, `reviews`, `social`, `promos`, `website`, `ratings`, `photos`, `room_rates`. | Tidak memecah data lama (nilai `news` tetap utuh). Memungkinkan logging dan penguncian job scraper non-berita. |
| **Model `Competitor`** | Penambahan kolom: `category`, `group`, `outlets`, `placeId`, `mapsUrl`, `roadKm`, `driveMinutes`, `straightKm`, `distanceSource`, `address`, `starRating`, `roomCount`, `ratesUrl`, `retiredReason`, `verifiedAt`. | Kolom baru bersifat opsional (nullable) atau memiliki nilai bawaan (`outlets` default `[]`), sehingga tidak mengganggu kueri lama. |
| **Integritas Aston** | Penggabungan duplikat "Aston Anyer Beach Hotel & Aquavillas" ke entri tunggal "Aston Anyer Beach Hotel" (`10000000-0000-4000-8000-000000000001`). | Menyatukan 15 promo aktif ke baris utama yang telah memiliki 44 harga dan 27 ulasan. Menghilangkan split metrik. |
| **Pensiun Patra** | Pembaruan status `Patra Anyer Hotel` menjadi `active: false` dengan `retiredReason`. | Menghentikan upaya crawling gagal setiap malam (`ERR_NAME_NOT_RESOLVED`). |
| **Registri Tunggal** | Penambahan data properti compset (Hawaii Resort dan venue outlet; Anyer Family KTV tidak dimasukkan karena tempat fiktif) ke DB. | Menghilangkan ketergantungan pada array hardcoded di kode sumber. |

---

## 2. Prasyarat & Pencadangan (Pre-flight Backup)

Sebelum menjalankan perintah perubahan apa pun di produksi:

1. **Buat Cadangan Penuh (Full Database Dump) Produksi:**
   ```bash
   mkdir -p backups && umask 077
   # Menggunakan DIRECT_URL produksi dari lingkungan aman pemilik
   docker run --rm postgres:17 pg_dump "$DIRECT_URL" \
     --format=custom \
     --no-owner \
     --no-privileges \
     > backups/sanghyang_prod_backup_$(date +%Y%m%d_%H%M%S).dump
   ```
2. **Pastikan Tidak Ada Scraper yang Sedang Berjalan:**
   Periksa tabel `ScrapeLock` dan pastikan tidak ada proses scraper malam yang sedang memegang kunci.

---

## 3. Langkah 1: Terapkan migrasi skema

Koreksi 26 Nov 2026 (auditor basis data): perintah lama `prisma migrate deploy` dicabut. Produksi `omuqbpxierdlfjascngz` tidak punya tabel `_prisma_migrations`, sehingga Prisma akan mencoba menerapkan semua migrasinya dari awal. Sejak ADR-014 skema produksi hanya diubah lewat berkas SQL di `supabase/migrations/`; migrasi Prisma `20261113000000_competitor_registry_and_jobs` milik produksi lama, sedangkan di produksi baru tabel Market Intelligence dibuat oleh `0085_market_intelligence_tables.sql`.

Cara yang berlaku (dijalankan pemilik):

1. **Pra-cek katalog.** Baca ledger migrasi dan pastikan migrasi yang akan diterapkan belum tercatat:
   ```sql
   SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version;
   ```
   Lalu pastikan objek barunya memang belum ada: tabel `public.wa_bookings`, kolom `weekly_sales_lines.bill_no`, dan kolom `sheet_hk_months.store`.
2. **Terapkan satu per satu lewat `apply_migration` Supabase**, dengan `name` persis nama berkas tanpa `.sql` dan isi kueri sama dengan isi berkas, berurutan: `0086_wa_bookings`, `0087_sales_bill_no_and_dbar_parts`, `0088_sheet_stores`. Cara ini mencatat tiap migrasi di ledger `supabase_migrations.schema_migrations`. SQL Editor dan `psql` tidak dipakai karena tidak mencatat ledger.
3. **Pasca-cek katalog.** Ketiga nama tercatat di ledger, lalu jalankan kueri verifikasi di bagian "Tambahan 26 Nov 2026" §5.

---

## 4. Langkah 2: Gabungkan Duplikat Aston Anyer Beach Hotel di Produksi

Jalankan transaksi SQL berikut di Supabase SQL Editor atau via `psql`:

```sql
BEGIN;

-- 1. Verifikasi ID kedua baris Aston
-- Baris Utama (Target): 10000000-0000-4000-8000-000000000001
-- Baris Duplikat: 0be15f5b-b4ba-40d7-9e41-2e76d015f146 (atau cari berdasarkan nama)

DO $$
DECLARE
  v_target_id UUID := '10000000-0000-4000-8000-000000000001';
  v_dup_id UUID;
BEGIN
  SELECT id INTO v_dup_id FROM "Competitor"
  WHERE id != v_target_id AND name ILIKE '%Aston Anyer Beach Hotel & Aquavillas%'
  LIMIT 1;

  IF v_dup_id IS NOT NULL THEN
    RAISE NOTICE 'Memindahkan relasi dari duplikat % ke target %', v_dup_id, v_target_id;

    -- Pindahkan promosi
    UPDATE "CompetitorPromotion"
    SET "competitorId" = v_target_id
    WHERE "competitorId" = v_dup_id;

    -- Pindahkan ulasan (jika ada)
    UPDATE "CompetitorReview"
    SET "competitorId" = v_target_id
    WHERE "competitorId" = v_dup_id;

    -- Pindahkan harga (jika ada)
    UPDATE "CompetitorPriceSnapshot"
    SET "competitorId" = v_target_id
    WHERE "competitorId" = v_dup_id;

    -- Hapus baris duplikat
    DELETE FROM "Competitor"
    WHERE id = v_dup_id;

    RAISE NOTICE 'Penggabungan duplikat Aston selesai.';
  ELSE
    RAISE NOTICE 'Baris duplikat Aston tidak ditemukan atau sudah digabung.';
  END IF;
END $$;

COMMIT;
```

---

## 5. Langkah 3: Sinkronisasi Registri Terpadu Kompetitor

Jalankan skrip seed registri terverifikasi terhadap produksi:

```bash
ALLOW_PRODUCTION_WRITE=1 node --env-file=.env.local node_modules/tsx/dist/cli.mjs scripts/seed-competitor-registry.ts
```

Skrip ini akan:
1. Memperbarui metadata Aston Anyer Beach Hotel (roadKm: 12.0, placeId: "aston_anyer", starRating: 3, roomCount: 101, ratesUrl terverifikasi).
2. Memperbarui seluruh properti compset (Mambruk, Jayakarta, Marbella, Novus Jiva, Mutiara Carita, Mövenpick, Allisa, Sanghyang).
3. Memastikan Patra Anyer Hotel nonaktif (`active: false`) dengan `retiredReason = 'Operasional hotel dihentikan/tutup permanen'`.
4. Memasukkan entri baru untuk properti yang sebelumnya hanya ada di JSON statis (Hawaii Resort Family Suites serta venue outlet Sunset Grill dan D'Bar). Anyer Family KTV TIDAK dimasukkan: tempat fiktif yang sejak awal dikecualikan.

---

## 6. Langkah 4: Verifikasi Pasca-Rollout

Jalankan kueri verifikasi berikut untuk memastikan data produksi bersih dan konsisten:

```sql
-- 1. Pastikan hanya ada 1 baris Aston Anyer Beach Hotel
SELECT id, name, active, "placeId", "roadKm", "ratesUrl"
FROM "Competitor"
WHERE name ILIKE '%Aston%';

-- 2. Pastikan promo Aston tersambung dengan benar ke baris utama
SELECT count(*) AS total_promo_aston
FROM "CompetitorPromotion"
WHERE "competitorId" = '10000000-0000-4000-8000-000000000001';

-- 3. Pastikan Patra nonaktif
SELECT id, name, active, "retiredReason"
FROM "Competitor"
WHERE name ILIKE '%Patra%';

-- 4. Periksa ringkasan jumlah kompetitor aktif per kategori
SELECT category, count(*) AS total_aktif
FROM "Competitor"
WHERE active = true
GROUP BY category
ORDER BY total_aktif DESC;

-- 5. Periksa migrasi Prisma yang tercatat
SELECT migration_name, finished_at
FROM _prisma_migrations
ORDER BY started_at DESC
LIMIT 3;
```

Kriteria Keberhasilan:
- `migration_name` memuat `20261113000000_competitor_registry_and_jobs` dengan `finished_at` terisi.
- Hanya 1 baris Aston Anyer Beach Hotel yang aktif, memiliki promo > 0 dan harga > 0.
- Patra Anyer Hotel memiliki `active = false`.
- Total kompetitor aktif di produksi tercatat 43 entri terverifikasi.

---

## 7. Rencana Kontingensi & Rollback

Bila terjadi kendala saat proses rollout:

1. **Rollback Skema (Down Migration):**
   ```sql
   BEGIN;
   DROP INDEX IF EXISTS "Competitor_placeId_idx";
   DROP INDEX IF EXISTS "Competitor_active_category_idx";
   ALTER TABLE "Competitor"
     DROP COLUMN IF EXISTS "category",
     DROP COLUMN IF EXISTS "group",
     DROP COLUMN IF EXISTS "outlets",
     DROP COLUMN IF EXISTS "placeId",
     DROP COLUMN IF EXISTS "mapsUrl",
     DROP COLUMN IF EXISTS "roadKm",
     DROP COLUMN IF EXISTS "driveMinutes",
     DROP COLUMN IF EXISTS "straightKm",
     DROP COLUMN IF EXISTS "distanceSource",
     DROP COLUMN IF EXISTS "address",
     DROP COLUMN IF EXISTS "starRating",
     DROP COLUMN IF EXISTS "roomCount",
     DROP COLUMN IF EXISTS "ratesUrl",
     DROP COLUMN IF EXISTS "retiredReason",
     DROP COLUMN IF EXISTS "verifiedAt";
   DELETE FROM _prisma_migrations WHERE migration_name = '20261113000000_competitor_registry_and_jobs';
   COMMIT;
   ```
2. **Pemulihan Penuh dari Backup:**
   Jika integritas data terganggu, pulihkan dari cadangan dump pre-flight yang dibuat pada Bagian 2 menggunakan `pg_restore`.

---

## 8. Langkah Pengarsipan MarketInsight Usang (Temuan D4)

Jalankan query berikut di Supabase SQL Editor atau via `psql` untuk mengarsipkan insight intelijen pasar sebelum 1 November 2026 yang memiliki nilai confidence/prioritas statis lama:

```sql
UPDATE "MarketInsight"
SET status = 'archived', "activeFingerprint" = NULL
WHERE status = 'active' AND "generatedAt" < '2026-11-01';
```

**Kriteria Keberhasilan:**
- Insight usang bertanggal 2026-10-22 dengan prioritas 95–100 dan confidence 92–98 diubah statusnya menjadi `archived`.
- Tidak ada spanduk insight usang yang memuat data karangan yang tampil di antarmuka publik.


## Tambahan dari verifikasi Claude Code (13 Nov 2026)

Langkah berikut melengkapi rencana di atas dan hanya dijalankan pemilik repo.

1. **Jalur skrip pindah ke `scripts/ops/`.** `package.json` (`prebuild`) dan workflow `nightly-market-scrape.yml` serta
   `morning-market-briefing.yml` kini memanggil `scripts/ops/…`. Ketiganya harus ter-deploy bersamaan; salinan lama di
   akar `scripts/` sudah dihapus. `scripts/ops/migrate-production.mjs` kini mencari migrasi di `../../prisma/migrations/`.
2. **Label sumber ulasan.** Ulasan berlabel `Google Maps` yang URL-nya Google Travel dilabel ulang (di lokal: 164 baris):
   `UPDATE "CompetitorReview" SET source = 'Google Travel', version = version + 1 WHERE source = 'Google Maps' AND "sourceUrl" LIKE '%/travel/%';`
   Uji kering dulu dengan `SELECT count(*)` memakai syarat yang sama.
3. **Registri pembanding.** Kolom `verifiedAt` dibiarkan kosong saat seed; isi hanya bila tempat benar-benar diperiksa.
   Anyer Family KTV tidak dimasukkan (tempat fiktif).
4. **Pengaman tulis.** `lib/db.ts` kini menolak tulis ke basis data non-lokal dari mesin kerja kecuali
   `ALLOW_PRODUCTION_WRITE=1`. Runtime Vercel (`VERCEL=1`) dan GitHub Actions (`CI=true`) tetap boleh menulis, jadi job
   malam dan aplikasi live tidak terpengaruh.
5. **Sosmed.** Scraping DOM Instagram dihentikan (ADR-004). Job malam mencatat langkah sosmed sebagai `partial` dengan
   alasan "Instagram Graph API belum tersambung" sampai kredensial resmi diisi.
6. **Variabel baru.** `SESSION_SECRET` (wajib di Vercel; mengganti nilainya mencabut semua sesi) dan
   `PUPPETEER_NO_SANDBOX` (hanya untuk mesin Linux lokal, jangan diisi di Vercel).

## Tambahan 14 Nov 2026: perombakan Insight Pasar (Claude Code)

Semua langkah di bawah dijalankan pemilik. Tidak ada yang sudah diterapkan ke produksi; DB lokal sudah memakai semuanya.
Setiap skrip tulis menolak basis data produksi kecuali `ALLOW_PRODUCTION_WRITE=1` diset sengaja.

1. **Migrasi** (otomatis lewat prebuild `scripts/ops/migrate-production.mjs` saat deploy):
   `20261114000000_competitor_compset_role`, `20261114010000_market_macro_stat`, `20261114020000_competitor_fact`.
2. **Registri pembanding** (ADR-008): `scripts/ops/seed-competitor-registry.ts`. Mengarsipkan Allisa, Mutiara Carita,
   Dewa Laut, Resort Prima, West Cove, MaxOne, Anyer Wonderland, dan empat nama sub-venue Aston dari skrip sintetis
   (termasuk Bale-Bale Spa ASTON yang ada di Jakarta); mengganti nama Lighthouse; menambah Daiva Spa dan Bliss Spa;
   mengisi `compsetRole`, jarak tempuh, jumlah kamar, dan situs resmi. Hawaii Resort menjadi acuan.
3. **Rating dan jumlah ulasan karangan**: jalankan isi `q9` berikut setelah uji kering dengan `SELECT count(*)` memakai
   syarat yang sama, lalu biarkan job rating malam mengisi ulang dari Google Maps.
   ```sql
   UPDATE "Competitor" SET rating = NULL, "reviewCount" = NULL, "ratingSource" = NULL, "ratingSourceUrl" = NULL, version = version + 1
   WHERE category IN ('resto','bar','spa') AND "ratingObservedAt" IS NULL AND (rating IS NOT NULL OR "reviewCount" IS NOT NULL);
   UPDATE "Competitor" SET "reviewCount" = NULL, version = version + 1
   WHERE category IN ('resto','bar','spa') AND "ratingObservedAt" IS NOT NULL AND "reviewCount" IS NOT NULL;
   ```
4. **Ulasan ganda**: snapshot produksi 13 Nov memuat ulasan yang sama dengan dua externalId (versi lama crawler
   memasukkan tanggal relatif ke externalId). `scripts/ops/archive-duplicate-reviews.ts` tanpa argumen hanya menghitung;
   `--apply` mengarsipkan (bukan menghapus). Jumlah barisnya dibaca dari uji kering sebelum `--apply`.
5. **TPK BPS**: `scripts/ops/fetch-bps-tpk.ts` dengan URL rilis BPS Banten 4 Mei 2026 (TPK Maret 2026 47,14%). Untuk
   menemukan rilis baru otomatis, daftarkan kunci gratis BPS WebAPI lalu isi `BPS_WEBAPI_KEY` di Vercel dan secret
   GitHub Actions. Tanpa kunci, langkah "makro" pembaruan penuh dilewati dengan alasan tertulis.
6. **Fakta profil pesaing** (ADR-009): `scripts/ops/collect-competitor-profiles.ts` (sekitar 40 panggilan Gemini).
   Tempat tanpa situs resmi atau yang situsnya tidak menghasilkan kutipan terverifikasi tampil "Belum ada data" di PDF.
7. **Omset September 2026**: angka 262.410.000 di DB lokal adalah angka pemilik yang dulu tertanam di kode, dipakai
   lokal atas persetujuan pemakai. Di produksi, impor angka pembukuan lewat halaman Omset, Target dan Strategy.
8. **Dependensi baru**: `3d-force-graph@1.73.4` (dipatok, sama dengan `graphify-out/graph.html`). Jalankan `npm ci`.
9. **Verifikasi setelah deploy**: Insight Pasar menampilkan Market Cap kamar resort, Langkah 3 memuat audit pembanding
   dan rekomendasi pemasaran, Knowledge Graph memuat peta 3D, dan PDF Rapat Senin per outlet berisi Bagian 1 Sanghyang
   plus satu bagian per pembanding.

## Tambahan 14 Nov 2026 (lanjutan): outlet di dalam hotel, minimal ulasan, dan Galeri Pesaing per outlet

Lanjutan bagian di atas, juga dijalankan pemilik. DB lokal sudah memakai semuanya. Urutannya penting karena seed
registri menulis ulang outlet dan peran setiap baris.

1. **Migrasi** `20261114030000_competitor_parent` (kolom `Competitor.parentId`, otomatis lewat prebuild saat deploy).
2. **Seed registri** `scripts/ops/seed-competitor-registry.ts`. Mengarsipkan enam resto dan bar mandiri yang ulasan
   Google-nya di bawah 50 (Pondok Cirebone, The Bellezza Pool Bar, Chrysoberil Lounge, ALPS Sky Lounge, Rumah makan Way
   Muli Anyer, Pondok Ikan Bakar Khas BAROKAH), menautkan Upper Circle, Lighthouse, Daiva Spa, dan Bliss Spa ke hotel
   induknya, dan menambah D'Bistro ke outlet Lighthouse.
3. **Aturan pembanding** `scripts/ops/apply-compset-rules.ts`: tanpa argumen hanya menampilkan baris yang akan
   diarsipkan; `--apply` mengarsipkan dengan alasan dan tanggal. Jalankan setelah job rating malam mengisi jumlah ulasan.
4. **Fakta outlet hotel** `scripts/ops/collect-competitor-profiles.ts --fokus outlet` (paling banyak 4 halaman per
   hotel, satu panggilan Gemini per halaman; 14 Nov lokal memakai sekitar 25 panggilan). Data resmi operator
   Archipelago (Aston) dibaca dari llms.txt tanpa Gemini. Laporan skrip menyebut setiap fakta yang ditolak beserta
   alasannya.
5. **Outlet hotel ke registri** `scripts/ops/sync-hotel-venues.ts` lalu `--apply`. Di DB lokal hasilnya 14 outlet hotel,
   termasuk Serai Restaurant dan Sarasa Lounge (Novus Jiva) yang baru terbaca setelah perbaikan bagian fakta.
6. **Foto outlet hotel** `scripts/ops/collect-venue-photos.ts` lalu `--apply` (satu panggilan Gemini per outlet yang
   punya foto). Skrip ini menulis `lib/market/competitor-gallery.data.json` dan
   `lib/market/competitor-visual-insights.data.json`, jadi hasilnya ikut commit dan deploy, bukan ditulis ke DB. Berkas
   yang sekarang sudah memuat 10 foto resmi dari 9 outlet hotel (14 Nov).
7. **Verifikasi setelah deploy**: Langkah 2 D'Bistro menampilkan 11 pesaing termasuk restoran hotel; Galeri Pesaing
   Dragon Beach Club tidak menampilkan foto kamar, kolam, atau kamar mandi; Knowledge Graph menautkan outlet hotel ke
   hotel induknya ("berada di dalam").

## Tambahan 14 Nov 2026 (lanjutan): jumlah kamar Sanghyang, promo Sanghyang, dan PDF Semua Outlet

Juga dijalankan pemilik. DB lokal sudah memakai semuanya. Tidak ada migrasi skema.

1. **Jumlah kamar Sanghyang 61** (data internal tim, disampaikan pemakai). Angka 103 sebelumnya tidak punya sumber. Seed
   registri (`scripts/ops/seed-competitor-registry.ts`) dan `lib/market/hotel-compset.data.json` sudah memakai 61, jadi
   menjalankan seed mengoreksi baris produksi. Market Cap kamar turun dari Rp 20,41 M menjadi Rp 20,11 M per bulan;
   pangsa aktual dari pembukuan tidak berubah.
2. **Status jumlah kamar pesaing** (sumbernya tertulis di `hotel-compset.data.json`): Mövenpick 219, Aston 101, Novus Jiva
   136 (kamar hotel, tanpa vila), dan Jayakarta Villas 48 dari situs resmi atau data resmi operator; Hawaii 73 dari lima
   OTA yang konsisten; Mambruk 133 dan Marbella 300 hanya dari listing OTA dan belum terkonfirmasi resmi. Konfirmasi dari
   tim (mis. lewat PHRI atau kontak langsung) bisa langsung mengganti angka dan sumbernya.
3. **Promo Sanghyang** `scripts/ops/collect-own-promos.ts` (juga berjalan di langkah "situs" pembaruan penuh): kartu
   penawaran https://sanghyang.com/offers dibaca tanpa Gemini, dan program bulanan tim marketing diimpor dari
   `lib/market/own-promos-team.data.json`. Berkas itu perlu diperbarui tim setiap bulan; setiap butir membawa status
   verifikasi ke situs resmi dan media sosial.
4. **Verifikasi media sosial**: Instagram @sanghyangresort dan Facebook resmi melarang perayap di robots.txt dan butuh
   login, jadi belum bisa dibaca backend. Jalur sahnya Instagram Graph API untuk akun Sanghyang sendiri: isi
   `INSTAGRAM_GRAPH_ACCESS_TOKEN` dan `INSTAGRAM_BUSINESS_ACCOUNT_ID` di Vercel dan secret GitHub Actions.
5. **Verifikasi setelah deploy**: PDF "Semua Outlet" berisi ringkasan enam outlet lalu enam bab (57 halaman di DB
   lokal); bagian Sanghyang di setiap PDF outlet memuat promo aktif beserta status verifikasinya; Knowledge Graph punya
   jenis simpul "Promo Sanghyang" yang terpisah dari "Promo pesaing".
6. **Hawaii Resort dikeluarkan** (permintaan pemakai 14 Nov 2026): seed registri mengarsipkannya dengan alasan bintang 3,
   jadi peran acuan tidak lagi muncul di PDF maupun tampilan. PDF "Semua Outlet" menjadi 55 halaman di DB lokal.

## Tambahan 15 Nov 2026: harga menu pesaing dan istilah "pengelola"

Tidak ada migrasi skema dan tidak ada tulisan ke DB produksi; datanya ikut deploy sebagai berkas.

1. **Harga menu pesaing** ada di `lib/market/competitor-menu.data.json` (24 pembanding F&B, bar, dan spa). Sumbernya:
   toko daring resmi Beach Point (iSeller, 100 item), unggahan Instagram resmi Andalan, dan foto menu unggahan pengguna
   di tab Menu Google Maps untuk 10 tempat yang dibaca Gemini lewat `scripts/ops/read-competitor-menus.ts --apply`
   (8 tempat menghasilkan harga; foto Ikan Bakar Tanjung Pinang 88 dan Omah Laut tidak memuat harga). Kunci foto dan
   kisaran "per orang" diambil lewat Chrome pemakai karena Chrome headless di server tidak mendapat tab Menu.
2. **Hasil di PDF**: subbagian "Harga menu & layanan" memuat jumlah item, rentang harga per porsi atau per item (tanpa
   tambahan, biaya kemasan, dan harga per berat atau per jam), 12 contoh dari tiap kategori, dan sumbernya. Kisaran
   belanja per orang dari pengguna Google Maps dicetak terpisah dan diberi label. Sembilan venue hotel tanpa harga
   menulis Belum ada data beserta sumber yang sudah diperiksa (situs resmi, Google Maps, pencarian web).
3. **Batas data**: tanggal foto unggahan pengguna tidak tercatat, jadi harganya bisa lebih lama dari harga sekarang.
   Sorotan "MENU" Instagram hanya terbuka setelah login, dan Instagram resmi hotel pembanding belum diperiksa. Harga
   pesaing belum dicocokkan per item dengan menu Sanghyang, jadi indeks harga F&B di dasbor tetap kosong.
4. **Istilah**: "Profil dan identitas operator" menjadi "Profil dan identitas usaha", label "Operator / jaringan" menjadi
   "Pengelola / merek" (isinya pengelola, grup hotel, atau merek; "jaringan" terbaca seperti jaringan internet), dan teks
   fakta llms.txt menjadi "menurut data resmi pengelola hotel". Prompt fakta profil (`lib/market/competitor-facts.ts`)
   kini meminta kata "dikelola", "grup", atau "merek". Fakta Aston dan Marbella yang tersimpan di produksi masih memakai
   teks lama sampai profilnya dikumpulkan ulang (`scripts/ops/collect-competitor-profiles.ts "Aston Anyer Beach Hotel"
   "Marbella Place Anyer by Jayakarta"`, juga bagian dari pembaruan penuh). Di DB lokal keduanya sudah diperbarui.
5. **Verifikasi setelah deploy**: PDF Sunset Grill 20 halaman, D'Bistro 19, D'Bar 15, Semua Outlet 64 di DB lokal;
   kolom "Harga menu (rentang)" matriks terisi untuk tempat yang punya sumber; kata "operator" tidak tercetak.
6. **Knowledge Graph**: seret simpul dimatikan (`enableNodeDrag(false)` di `components/knowledge-graph/graph-3d.tsx`).
   Setiap klik simpul sebelumnya melempar `TypeError: Cannot read properties of undefined (reading 'x')`, karena
   3d-force-graph 1.73.4 mengirim `pointerup` buatan yang tidak cocok dengan OrbitControls three 0.187. Klik simpul, putar,
   dan zoom tetap berfungsi; diverifikasi di browser dengan 0 galat.
7. **Harga menu pesaing di web**: langkah 3 Insight Pasar (outlet F&B, bar, dan spa) menampilkan daftar "Harga menu pesaing"
   per outlet: rentang harga per porsi, kisaran per orang dari pengguna Google Maps, 8 contoh item, sumber, dan sumber
   yang sudah diperiksa untuk tempat tanpa harga. Datanya ikut respons `GET /api/market-intelligence/summary`
   (`competitorMenus`) dari `lib/market/competitor-menu.ts`; URL foto menu tidak dikirim ke browser. Semua Outlet dan
   Kamar & Resort tidak menampilkan daftar ini. Diverifikasi di browser pada lebar desktop dan ponsel (390 px), papan
   ketik, dan konsol tanpa galat.
8. **Hasil tinjauan subagen `code_reviewer` (15 Nov 2026, vonis "siap dengan perbaikan kecil") sudah diterapkan**:
   - `normalizeMenuItems` gagal cepat bila jawaban Gemini bukan daftar.
   - Skrip baca menolak menimpa daftar berisi dengan hasil kosong (kecuali `--izinkan-kosong`) dan menyimpan per tempat.
   - Kategori dibandingkan tanpa token harga, hidangan sama di dua versi menu tidak dicatat dua kali, dan satuan
     berpengali ditolak.
   - Paket promo dan baris "Add …" tidak masuk rentang harga; matriks Andalan kini memakai kisaran per orang
     (Rp 50.000–75.000, 43 pengguna).
   - Koreksi nama Kalani tercatat beserta alasannya di berkas data.
   - robots.txt yang menjawab 5xx kini dianggap larangan penuh (RFC 9309).
   - Teks web dan PDF tidak lagi menjanjikan daftar lengkap di PDF dan tidak menunjuk "di bawah" di tempat yang salah.
   - Sepuluh foto-maps dibaca ulang: RM.MUARO 90 item, Kalani 56, BM Seaside 60, tanpa duplikat.

## Tambahan 15 Nov 2026 (lanjutan): periode, radar promo multi-sumber, berita per outlet, dan susunan halaman

Tidak ada migrasi skema. Semua berlaku setelah deploy; diverifikasi di DB lokal dan browser.

1. **Tanpa nama mesin AI**: PDF dan web tidak lagi menyebut nama mesin AI atau model; cukup sumber dan tanggal
   pembacaan. Kolom "Peran" di matriks PDF dihapus.
2. **Radar promo multi-sumber** (`lib/market/promo-radar.ts` `mergePromoCaptures`): penawaran yang sama dari Instagram
   dan situs resmi menjadi satu kartu dengan tombol untuk setiap sumber; tanggal dari poster, platform dari URL. Dipakai
   radar web, PDF, dan Knowledge Graph. Halaman penawaran Marbella memang tidak punya tautan per penawaran, jadi promo
   yang hanya ada di situs tetap menaut ke /offers/.
3. **Periode Insight Pasar** (`lib/market/date-range.ts`): pemilih rentang (30 hari, 90 hari, tahun ini, atau kustom
   dalam hari WIB). Summary API menerima `from`/`to`; promo tampil bila berlaku atau diumumkan di rentang, berita dan
   tarif disaring tanggalnya. Ulasan tetap memakai jendelanya sendiri karena ulasan outlet terlalu jarang (30 hari
   terakhir: 0 ulasan baru untuk lima outlet F&B).
4. **Berita per outlet di Insight Pasar** (`lib/market/news-outlets.ts`, bagian "Berita relevan"); menu Newsletter
   dihapus dari navigasi, penyusun newsletter tetap di rute `/` lewat tautan "Susun newsletter".
5. **Rekomendasi pemasaran** dipindah dari Langkah 3 Insight Pasar ke halaman Omset, Target dan Strategy (`#rekomendasi`).
   Bagian tujuan per outlet kini memuat "Rekomendasi dari semua faktor" (`lib/market/outlet-action-plan.ts`): kata
   tamu, rating dibanding median pesaing, harga menu pesaing atau pangsa pasar kamar, promo pesaing, dan berita.
6. **robots.txt 5xx** dianggap larangan penuh (RFC 9309), 4xx tetap berarti tidak ada larangan.
7. **Relevansi Galeri Pesaing**: setiap foto dinilai subjek utamanya; foto orang berpose, kendaraan, bangunan lain,
   rapat, dokumen, atau pemandangan tanpa tempat usaha diarsipkan beserta alasannya dan tidak tampil (28 dari 166 foto;
   Star Queen tinggal 1 foto etalase makanan). Data ikut deploy sebagai berkas JSON.
8. **Akun sosial registri**: Star Queen mendapat Instagram resmi @starqueen2236 dan alamat lengkap dari bio (dicek
   pemakai, alamat sama dengan Google Maps); instagramUrl Kalani yang berupa URL pencarian Maps dan 12 tiktokUrl
   halaman tagar dikosongkan. DB lokal sudah; untuk produksi pemilik menjalankan
   `scripts/ops/fix-competitor-social.ts --apply` dengan env produksi (tanpa flag hanya uji kering).
9. **Pembaruan penuh dan tombol**: status jujur per langkah (gagal, sebagian, dilewati beserta alasan); GET panel tidak
   menulis ke DB (lingkungan yang menolak tulis kini mendapat 403 berpenjelasan, bukan 500); SSE dengan ping 15 detik dan
   sambung ulang; Knowledge Graph mengambil ulang data setelah pembaruan, saat jendela kembali dilihat, dan lewat tombol
   "Muat ulang"; kegagalan Crawl4AI di workflow malam tidak lagi menghentikan job (tarif lewat cadangan Chrome).
   Akibatnya job malam merah bila satu langkah gagal total; perlu keputusan pemilik bila itu terlalu ketat.
10. **Penemuan pesaing baru** (`scripts/ops/discover-competitors.ts`, uji kering bawaan; `--apply` hanya atas keputusan
    pemilik): pencarian Google Maps per kategori di sekitar Sanghyang, cocokkan ke registri, jarak tempuh lewat OSRM,
    lalu aturan pembanding. Uji kering 16 Nov: 287 tempat, 252 kandidat baru, 37 lolos aturan. Daftar itu masih memuat
    tempat yang tidak sejenis secara bisnis (pantai umum, layanan pijat panggilan, warung kecil), jadi belum dipasang ke
    pembaruan otomatis. Server demo OSRM hanya untuk pemakaian ringan; untuk jadwal rutin perlu OSRM sendiri atau API
    rute berbayar.

## Tambahan 16 Nov 2026: pesaing D'Bistro dan Sunset Grill, promo per outlet, dan alasan pembanding

Tidak ada migrasi skema. Satu perubahan data registri (kolom `outlets`) dijalankan pemilik; sisanya berlaku setelah
deploy. Semua sudah diterapkan dan diuji di DB lokal.

1. **Pemetaan pesaing resto (keputusan pemilik)**: restoran di dalam hotel pembanding bersaing dengan D'Bistro, bukan
   Sunset Grill; resto dan kafe mandiri bersaing dengan Sunset Grill, bukan D'Bistro. Outlet lain tetap (Kamalika dan
   Beach Point juga Dragon Beach Club; Lighthouse Restaurant & Bar Mambruk tetap D'Bistro, D'Bar, dan Dragon Beach
   Club). Hanya pembanding aktif yang diubah; baris yang diarsipkan dibiarkan seperti saat diarsipkan.
   - Uji kering dengan env produksi (hanya membaca):
     `node --env-file=.env.local node_modules/tsx/dist/cli.mjs scripts/ops/remap-resto-outlets.ts`
     Di DB lokal hasilnya 14 resto pembanding diperiksa dan 6 berubah: Hotel Pier Aston Anyer dan Sunset Cafe Aston Anyer
     menjadi `dbistro`; Andalan Beach Resto & Coffee, BM Seaside View Cafe & Resto, Kalani Beach Resto Anyer, dan Omah
     Laut Cafe & Resto menjadi `sunset-grill`. Simpan keluaran uji kering produksi: baris `nama: lama -> baru` adalah
     catatan untuk mengembalikan nilai lama bila pemilik memutuskan rollback.
   - Terapkan (setelah cadangan di bagian 2):
     `ALLOW_PRODUCTION_WRITE=1 node --env-file=.env.local node_modules/tsx/dist/cli.mjs scripts/ops/remap-resto-outlets.ts --apply --produksi`
     Tanpa `--produksi` skrip menolak menulis ke DB selain DB kerja lokal (127.0.0.1:55432/sanghyang_news). Setiap baris
     ditulis dengan OCC (kolom `version`); konflik menghentikan skrip tanpa menimpa.
   - Ulangi uji kering: harus "0 perlu diperbarui".
   - Seed registri (`scripts/ops/seed-competitor-registry.ts`) dan `scripts/ops/sync-hotel-venues.ts` sudah memakai aturan
     yang sama, jadi pemasangan ulang tidak mengembalikan pemetaan lama. Penemuan pesaing baru
     (`lib/market/competitor-discovery.ts`) kini memetakan resto dan kafe mandiri ke Sunset Grill.
2. **Promo pesaing per outlet** (`lib/market/outlet-filters.ts` `promoOutlets`): promo hotel yang menyebut outlet di
   dalam hotel itu (registri) mengikuti outlet venue tersebut; kata nama venue tidak dihitung sebagai kata kunci, jadi
   "Viral Sea Pool ... di Lighthouse Restaurant" masuk Kamar & Resort, bukan D'Bistro. Tanpa venue: kata kunci kata utuh
   (resto hotel, sarapan, makan malam ke D'Bistro; grill, seafood, bakar ke Sunset Grill; bar, lounge, mocktail,
   cocktail, DJ, pesta ke D'Bar dan/atau Dragon Beach Club; spa, pijat ke D'Spa; kamar, menginap, kolam renang ke
   Kamar & Resort), lalu kategori promo. Berlaku di Insight Pasar langkah 4, halaman Omset, dan rencana aksi. API
   ringkasan (`/api/market-intelligence/summary`) mengirim `competitorVenues` per promo dari registri
   (`lib/market/promo-venues.ts`).
3. **"Versi kita" per outlet** (`counterStrategyFor`): usulan yang menyebut outlet lain tidak tampil (mis. usulan
   Sunset Grill pada promo yang tampil di D'Bistro); usulan tanpa nama outlet tetap tampil. Kamar & Resort dan Semua
   Outlet menampilkan usulan paket menginap walau menyebut outlet lain sebagai bonus. Kalimat cadangan umum untuk promo
   tanpa usulan dihapus: tanpa usulan, "Versi kita" tidak tampil.
4. **Daftar "Dikeluarkan dari pembanding" tidak lagi tampil di web** (bagian "Hasil audit & validasi pembanding").
   Alasannya tetap tersimpan di registri. Halaman Metodologi masih menampilkan jumlah dan nama tempat yang dikeluarkan
   serta daftar "Resort yang dikeluarkan"; PDF Rapat Senin masih memuat kolom jumlah "Dikeluarkan" per outlet.
5. **Alasan pembanding spesifik per tempat** (`lib/market/compset-rationale.ts`): kalimat disusun dari fakta bersumber,
   bukan templat aturan. Penginapan: deskripsi dan pembeda dari situs resmi, bintang beserta sumbernya, jumlah kamar
   beserta sumbernya, jarak dan waktu tempuh beserta tanggal ukur, tarif OTA terbobot terhadap Sanghyang, dan rating.
   Resto, bar, dan spa: deskripsi situs resmi, hotel induk atau "mandiri", harga menu atau belanja per orang, ulasan,
   lalu alasan bersaing dengan outlet itu. Teks situs berbahasa Inggris (fakta Aston dari llms.txt) tidak dikutip.
   Kalimat yang sama dipakai kartu audit, tooltip langkah 2, dan PDF (setelah "Peran dalam laporan ini").

## Tambahan 17 Nov 2026: komentar sosmed publik tanpa login akun Sanghyang, Nemuru Grand Anyer Palazo, dan audit kompset seluruh outlet

Tidak ada migrasi skema Prisma. Semua perubahan skrip dan berkas statis (`hotel-compset.data.json`,
`competitor-menu.data.json`, `review-topics.data.json`, `competitor-gallery.data.json`) ikut terpasang saat deploy.

> Catatan 18 Nov 2026: butir 1 di bawah dibatalkan. Jalur YouTube dihapus atas permintaan pemakai; `YOUTUBE_API_KEY` tidak perlu diisi (lihat tambahan 18 Nov 2026).

1. **Komentar sosmed publik YouTube tanpa login akun Sanghyang** (`ADR-004`, `ADR-008`, `lib/market/adapters/youtube-data.ts`,
   `lib/market/social-sources.ts`, `lib/market/scrape-social-buzz.ts`):
   - **Yang perlu disiapkan di produksi (Vercel / `.env` server)**: tambahkan variabel lingkungan `YOUTUBE_API_KEY`
     (kunci proyek Google Cloud dengan **YouTube Data API v3** aktif; kuota baca publik saja, tidak memakai OAuth
     atau login akun YouTube Sanghyang).
   - Kredensial OAuth akun resmi Sanghyang (`INSTAGRAM_GRAPH_ACCESS_TOKEN`, `INSTAGRAM_BUSINESS_ACCOUNT_ID`) tetap
     terpisah dan hanya diperlukan untuk metrik internal konten/iklan akun milik Sanghyang serta Business Discovery
     caption publik Instagram.
   - Komentar YouTube publik yang diambil API disimpan tanpa nama/pegangan pribadi (`author: null`), bertanda
     `rating: 0` ("Komentar publik", tidak dihitung dalam rata-rata bintang ulasan), bertaut ke komentar spesifik
     (`?v=<videoId>&lc=<commentId>`), dan otomatis dipangkas jika berumur lebih dari **30 hari** setiap kali
     pengambilan dijalankan (kepatuhan ToS YouTube III.E.4).
   - Instagram, Facebook (`robots.txt Disallow: /`), dan TikTok (`SlardarWAF`) tetap tidak dirayap komentarnya.

2. **Penerapan audit registri kompetitor ke produksi (`Nemuru Grand Anyer Palazo` & seluruh outlet)**:
   - Di DB kerja lokal, pembaruan registri telah dijalankan dan diuji lewat
     `scripts/ops/sync-comprehensive-audit.ts --apply` (terkunci khusus DB lokal `127.0.0.1:55432`).
   - Untuk menerapkan pembaruan registri yang sama ke produksi (setelah cadangan penuh di Bagian 2):
     1. Pastikan `scripts/ops/seed-competitor-registry.ts` telah disinkronkan (memuat `Nemuru Grand Anyer Palazo`,
        `Mambruk` 145 kamar resmi, status bintang 3 aktif `Patra Anyer` dan `THE WEST COVE HOTEL`, aktifnya kembali
        `The Bellezza Pool Bar` di bawah Nemuru, `Andalan`/`Kalani` pada `dragon-beach-club`, outlet hotel
        `TEMU KATSU RESTO`, `Nemuru Light house lounge and karaoke`, `Lagoon Restaurant Jayakarta`, `Alta Spa Marbella Anyer`,
        `Spa & Wellness Aston Anyer`, serta 10 outlet mandiri baru `sunset-grill`/`dbar`/`dspa`).
     2. Jalankan seed registri pada env produksi (hanya dilakukan pemilik):
        ```bash
        ALLOW_PRODUCTION_WRITE=1 node --env-file=.env.local node_modules/tsx/dist/cli.mjs scripts/ops/seed-competitor-registry.ts
        ```
     3. Lengkapi kolom rating listing, kanal YouTube (`socialUrl`), Instagram/TikTok resmi Aston, dan fakta resmi
        (`CompetitorFact`) dengan menyalin nilai terverifikasi dari `scripts/ops/sync-comprehensive-audit.ts`
        atau menjalankan ulang job `ratings` serta `sync-hotel-venues.ts` setelah deployment.

3. **Keputusan terbuka untuk pemilik sebelum memasukkan hotel kota Cilegon Bintang 4**:
   - Audit Google Maps menemukan 3 hotel bintang 4 yang berjarak tempuh <= 25 km namun berkarakter hotel bisnis perkotaan
     di Cilegon, bukan resor pantai Anyer–Cinangka:
     - **The Royale Krakatau Hotel** (`19,07 km`, 248 kamar),
     - **Aston Cilegon Boutique Hotel** (`21,83 km`),
     - **Forbis Hotel** (`22,97 km`, 124 kamar).
   - Ketiganya belum dimasukkan ke `Kamar & Resort` sambil menunggu keputusan pemilik apakah pembanding kamar Sanghyang
     juga mencakup hotel bisnis kota di Cilegon.

## Tambahan 17 Nov 2026 (Claude Code): Promo dan Events, isi paket dari sumber, dan koreksi pembanding

1. **Migrasi `20261117000000_promotion_kind_details`** (aditif, aman diterapkan sebelum kode baru):
   enum `PromotionKind` (`promo`, `event`), kolom `kind` (boleh NULL), `details` dan `terms` (`TEXT[]`, bawaan kosong)
   di `CompetitorPromotion`. Perhatikan bahwa `prebuild` (`scripts/ops/migrate-production.mjs`) menerapkan migrasi ini ke
   produksi saat deploy berikutnya. Bila ingin menerapkannya lebih dulu secara manual (setelah cadangan di Bagian 2):
   ```bash
   ALLOW_PRODUCTION_WRITE=1 node --env-file=.env.local node_modules/prisma/build/index.js migrate deploy
   ```
2. **Isi promo dan pemisahan Promo/Events di produksi** tidak butuh skrip terpisah: langkah "situs" pada tombol
   "Perbarui Semua Data" dan jadwal malam membaca ulang halaman penawaran pesaing (teks penuh, isi paket disalin dari
   halaman, tanggal kalender WIB) dan memperbarui baris yang sudah ada, lalu AI menandai jenis baris lain yang belum
   punya jenis. Baris Instagram lama dengan tanggal berakhir `23:59:59Z` tetap tampil sehari lebih lambat sampai digeser;
   SQL berikut sama dengan `scripts/ops/fix-promo-wib-dates.ts` (yang terkunci ke DB lokal). Kolom tanggal Prisma
   bertipe `TIMESTAMP(3)` tanpa zona dan berisi UTC, jadi pergeseran ditulis sebagai interval, bukan `AT TIME ZONE`:
   ```sql
   BEGIN;
   UPDATE "CompetitorPromotion" SET "endsAt" = "endsAt" - interval '7 hours', "version" = "version" + 1
    WHERE "source" IN ('Instagram (dibaca Gemini)', 'Situs resmi (dibaca Gemini)')
      AND to_char("endsAt", 'HH24:MI:SS.MS') = '23:59:59.000';
   UPDATE "CompetitorPromotion" SET "startsAt" = "startsAt" - interval '7 hours', "version" = "version" + 1
    WHERE "source" IN ('Instagram (dibaca Gemini)', 'Situs resmi (dibaca Gemini)')
      AND to_char("startsAt", 'HH24:MI:SS.MS') = '00:00:00.000';
   -- Jam lokal yang tersimpan sebagai UTC (mulai dan berakhir di tanggal UTC yang sama tetapi melewati tengah malam WIB,
   -- mis. A Magical Mermaid Day 09:00Z–18:00Z): jadikan sehari penuh WIB pada tanggal itu karena jamnya tidak bersumber.
   UPDATE "CompetitorPromotion"
      SET "startsAt" = "startsAt"::date - interval '7 hours',
          "endsAt" = "startsAt"::date + interval '17 hours' - interval '1 second',
          "version" = "version" + 1
    WHERE "endsAt" IS NOT NULL
      AND "startsAt"::date = "endsAt"::date
      AND ("startsAt" + interval '7 hours')::date <> ("endsAt" + interval '7 hours')::date;
   COMMIT;
   ```
3. **Registri Kamar & Resort** (lokal: `scripts/ops/fix-resort-compset-2026-11-17.ts --apply`; produksi lewat seed registri
   yang sudah disamakan): Hawaii kembali pembanding (Traveloka 4.0), My Pisita Anyer Resort ditambahkan (Google bintang 4,
   0,7 km), Nemuru berkelompok resort dengan alamat entity Google Hotels, jarak Patra 4,4 km dan Resort Prima 21,6 km
   (OSRM), serta `ratesUrl` Jayakarta diganti entity Jayakarta sendiri. Harga dan ulasan yang terlanjur tercatat sebagai
   Jayakarta padahal dari entity Resort Prima dipindah ke Resort Prima (bukan dihapus):
   ```sql
   BEGIN;
   UPDATE "CompetitorPriceSnapshot" SET "competitorId" = (SELECT "id" FROM "Competitor" WHERE "placeId" = 'prima_anyer')
    WHERE "competitorId" = (SELECT "id" FROM "Competitor" WHERE "placeId" = 'jayakarta')
      AND "sourceUrl" LIKE '%ChgI_9neisz9vOACGgwvZy8xcHpwaGt4MnMQAQ%';
   -- Ulasan: pindahkan yang belum ada di Resort Prima; salinan ganda diarsipkan, bukan dihapus.
   UPDATE "CompetitorReview" r SET "archivedAt" = now(), "version" = r."version" + 1
    WHERE r."competitorId" = (SELECT "id" FROM "Competitor" WHERE "placeId" = 'jayakarta')
      AND r."sourceUrl" LIKE '%ChgI_9neisz9vOACGgwvZy8xcHpwaGt4MnMQAQ%'
      AND EXISTS (SELECT 1 FROM "CompetitorReview" t WHERE t."competitorId" = (SELECT "id" FROM "Competitor" WHERE "placeId" = 'prima_anyer')
                    AND t."source" = r."source" AND t."externalId" = r."externalId");
   UPDATE "CompetitorReview" r SET "competitorId" = (SELECT "id" FROM "Competitor" WHERE "placeId" = 'prima_anyer'), "version" = r."version" + 1
    WHERE r."competitorId" = (SELECT "id" FROM "Competitor" WHERE "placeId" = 'jayakarta')
      AND r."sourceUrl" LIKE '%ChgI_9neisz9vOACGgwvZy8xcHpwaGt4MnMQAQ%' AND r."archivedAt" IS NULL;
   COMMIT;
   ```
   Menit berkendara dari OSRM dikosongkan (`scripts/ops/clear-osrm-drive-minutes.ts`); km tetap dipakai.
4. **Registri resto, bar, spa** (lokal: `scripts/ops/fix-fnb-compset-2026-11-17.ts --apply`; seed dan
   `sync-comprehensive-audit.ts` sudah disamakan): Kamalika, Andalan, dan Kalani hanya pembanding Sunset Grill (tidak lagi
   Dragon Beach Club); Lighthouse Mambruk lepas dari D'Bistro; Hotel Pier Aston pindah ke Sunset Grill; tiga venue Aston
   memakai situs hotel induk; West Cove Terrace (restoran hotel bintang 3 yang dikeluarkan) dan Alta Spa Marbella (tidak
   ada di situs resmi Marbella) diarsipkan dengan alasan tertulis.

## Tambahan 18 Nov 2026 (Claude Code): berita dibaca isinya, ulasan per periode, Langkah 2 bersumber, YouTube dihapus

1. **Migrasi `20261118000000_news_reading`** (ADR-011): kolom `Article.publisherUrl`; kolom hasil pembacaan di
   `MarketItem` (`readStatus`, `readAt`, `readNote`, `readSummary`, `outlets`, `articleUrl`, `distanceKm`); enum
   `NewsReadStatus`; tabel cache `GeoPlace`. Semuanya tambahan, jadi aman diterapkan otomatis oleh `prebuild`
   (`scripts/ops/migrate-production.mjs`) saat deploy. Tidak ada data yang dihapus.
2. **Berita**: sejak rilis ini langkah "berita" (tombol dan jadwal malam) menyimpan origin penerbit dari RSS lalu
   membaca isi paling banyak 40 berita kandidat per jalan. Berita lama di produksi belum punya origin penerbit dan
   belum dibaca, jadi bagian "Berita relevan" baru terisi setelah beberapa malam. Bila pemilik ingin langsung terisi:
   - Isi origin penerbit: `scripts/ops/backfill-news-publishers.ts --map <berkas peta>` (peta nama penerbit dari
     atribut `<source url>` RSS; opsi `--rss` mencari per judul dan berhenti saat Google News menjawab 429, seperti
     yang terjadi di lokal 18 Nov 2026 setelah 126 pencarian).
   - Sesudah aturan penilaian berubah, hasil berstatus tertentu bisa dibaca ulang: `scripts/ops/reset-news-readings.ts --status relevan`.
   - Baca isi berita: `scripts/ops/read-news-backlog.ts` (memanggil `readCandidateNews` dengan batas lebih besar;
     kuota Gemini satu permintaan per 4 berita). Kedua skrip menulis ke basis data, jadi dijalankan pemilik dengan
     `ALLOW_PRODUCTION_WRITE=1` dan `DATABASE_URL` produksi lewat berkas env, bukan argumen perintah.
3. **Label ulasan Google** (ADR-003): ulasan "di Google" yang dibaca dari tab ulasan Google Travel kini berlabel
   `Google Maps`. Perayap baru langsung menulis label itu; baris lama perlu diganti supaya tidak tercatat ganda
   (pencocokan ulasan memakai sumber yang sama). Uji kering lalu jalankan di produksi:

   ```sql
   -- Uji kering: berapa yang berganti label dan berapa yang sudah ada sebagai Google Maps (akan diarsipkan).
   SELECT count(*) FROM "CompetitorReview" WHERE "source" = 'Google Travel';
   SELECT count(*) FROM "CompetitorReview" t
    WHERE t."source" = 'Google Travel'
      AND EXISTS (SELECT 1 FROM "CompetitorReview" m
                   WHERE m."source" = 'Google Maps' AND m."competitorId" = t."competitorId"
                     AND (m."externalId" = t."externalId" OR btrim(m."text") = btrim(t."text")));

   BEGIN;
   UPDATE "CompetitorReview" t
      SET "archivedAt" = NOW(), "version" = t."version" + 1
    WHERE t."source" = 'Google Travel' AND t."archivedAt" IS NULL
      AND EXISTS (SELECT 1 FROM "CompetitorReview" m
                   WHERE m."source" = 'Google Maps' AND m."competitorId" = t."competitorId"
                     AND (m."externalId" = t."externalId" OR btrim(m."text") = btrim(t."text")));
   UPDATE "CompetitorReview" t
      SET "source" = 'Google Maps', "version" = t."version" + 1
    WHERE t."source" = 'Google Travel'
      AND NOT EXISTS (SELECT 1 FROM "CompetitorReview" m
                       WHERE m."source" = 'Google Maps' AND m."competitorId" = t."competitorId"
                         AND (m."externalId" = t."externalId" OR btrim(m."text") = btrim(t."text")));
   COMMIT;
   ```

   Di lokal (`scripts/ops/relabel-google-reviews.ts`): 219 baris berganti label, 0 duplikat.
4. **Perayap ulasan hotel**: urutan "Terbaru" di Google Travel ternyata tidak pernah aktif (kotak pilihan diklik
   tanpa dibuka), jadi yang terbaca selama ini 10 ulasan "Paling berguna". Sejak rilis ini urutan dibuka dengan benar
   dan 10 ulasan terbaru dibaca untuk semua sumber dan untuk tiap sumber (Google, Tripadvisor, Trip.com, dst.).
5. **Ulasan per periode**: summary API kini menyaring ulasan menurut tanggal ulasan di periode terpilih. Tidak ada
   perubahan data.
6. **YouTube dihapus** (ADR-004): hapus variabel `YOUTUBE_API_KEY` di Vercel atau `.env` server bila pernah diisi.
   Lalu bersihkan registri (uji kering dulu):

   ```sql
   SELECT id, name, "socialUrl" FROM "Competitor" WHERE "socialUrl" ~* '(youtube\.com|youtu\.be)';
   SELECT count(*) FROM "CompetitorReview" WHERE lower("source") = 'youtube' AND "archivedAt" IS NULL;

   BEGIN;
   UPDATE "Competitor"
      SET "socialUrl" = NULL, "version" = "version" + 1, "updatedAt" = NOW()
    WHERE "socialUrl" ~* '(youtube\.com|youtu\.be)';
   UPDATE "CompetitorReview"
      SET "archivedAt" = NOW(), "version" = "version" + 1
    WHERE lower("source") = 'youtube' AND "archivedAt" IS NULL;
   COMMIT;
   ```

   Di lokal (`scripts/ops/remove-youtube-social-urls.ts`): 5 `socialUrl` dikosongkan, 0 ulasan diarsipkan.
7. **Langkah 2 dan 4** hanya perubahan tampilan dan summary API; tidak ada perubahan data.

## Tambahan 18 Nov 2026 (lanjutan): Ekstensi Chrome (ADR-012) dan pembaruan `prebuild` migrasi

1. **Pembaruan `scripts/ops/migrate-production.mjs` untuk `prebuild` Vercel**:
   Skrip `prebuild` sebelumnya hanya mengecualikan `20261107000000_monthly_snapshot_and_goals`, sehingga 7 migrasi aditif periode 13–18 November 2026 akan ditolak sebelum `prisma migrate deploy` sempat berjalan. Kini `PENDING_PRODUCTION_MIGRATIONS` mendaftarkan ketujuh migrasi aditif berikut agar diizinkan untuk dijalankan otomatis oleh `prisma migrate deploy` saat `VERCEL_ENV === "production"`:
   - `20261113000000_competitor_registry_and_jobs`
   - `20261114000000_competitor_compset_role`
   - `20261114010000_market_macro_stat`
   - `20261114020000_competitor_fact`
   - `20261114030000_competitor_parent`
   - `20261117000000_promotion_kind_details`
   - `20261118000000_news_reading`

   Fungsi `findMissingHistoricalMigrations()` tetap mewajibkan seluruh migrasi baseline hingga `20261107000000_monthly_snapshot_and_goals` sudah tercatat selesai di `_prisma_migrations` produksi sebelum `prisma migrate deploy` dieksekusi.
2. **Ekstensi Chrome Sanghyang Market Sync (ADR-012) tanpa env atau cookie sosial di server**:
   - Tidak ada migrasi skema baru dan tidak ada variabel lingkungan rahasia baru yang perlu ditambahkan di Vercel.
   - Server tidak menyimpan maupun menerima cookie/login Instagram atau TikTok; sinkronisasi berjalan langsung di sesi Chrome staf melalui `externally_connectable` (ID tetap `kabomdcpiamnnncoifohknncamcddahl`) lalu mengirim batch ke `POST /api/marketing-sosmed/browser-sync` memakai cookie sesi dasbor *same-origin*.
3. **Packaging otomatis di fungsi serverless Vercel (`next.config.ts`)**:
   Konfigurasi `outputFileTracingIncludes` di `next.config.ts` otomatis menyertakan berkas ekstensi ke bundle fungsi Vercel pada dua rute:
   - `/api/admin/social-extension/download`: `./extension/sanghyang-social-sync/**` (merakit unduhan `.zip` terotentikasi secara deterministik melalui `node:zlib`).
   - `/api/marketing-sosmed/browser-sync`: `./extension/sanghyang-social-sync/manifest.json` (membaca versi serta `extensionId` terpin saat runtime).
4. **Kewajiban staf setelah deploy**:
   - Skrip batch Windows lokal lama (`.bat`), berkas teks pengantar lama di akar repo, dan skrip login/sesi peramban riset lokal sudah dihapus; staf langsung mengakses `https://sanghyang-news.vercel.app`.
   - Setiap staf wajib mengunduh ulang paket `.zip` versi terbaru dari tombol **Unduh Ekstensi (.zip)** di `/market-intelligence` atau `/marketing-sosmed`, mengekstrak folder `sanghyang-social-sync`, dan memuat ulang (*Load unpacked* / tombol muat ulang) di `chrome://extensions`.
5. **Verifikasi setelah deploy**:
   - `GET https://sanghyang-news.vercel.app/api/health?ready` mengembalikan status sehat.
   - Setelah masuk di `/login`, akses `/api/admin/social-extension/download` menghasilkan arsip `.zip` dan panel ekstensi di `/market-intelligence` serta `/marketing-sosmed` mendeteksi ekstensi yang terpasang di Chrome.
6. **Sinkronisasi seed & fixture CI (tanpa dampak ke DB produksi)**:
   - `scripts/ops/seed-competitor-registry.ts` telah disinkronkan penuh dengan registri `Competitor` terkini (72 baris, termasuk 10 outlet hotel dan `driveMinutes: null` pada baris OSRM).
   - `scripts/ops/ci-fixture.ts` bersama `tests/fixtures/ci-db/*.json` khusus dipakai untuk mengisi basis data uji loopback kosong pada GitHub Actions CI (`load` menolak host non-loopback dan tidak menyentuh produksi).


## Tambahan 19 Nov 2026 (Claude Code): DB produksi disamakan dengan DB lokal, hook pre-push (ADR-013)

Setelah push 19 Nov 2026 (deploy `f864b67`), Galeri Pesaing kosong dan banyak bagian Insight Pasar di produksi tanpa data,
padahal localhost:3001 lengkap. Skema dan migrasi produksi sudah sama; datanya yang tertinggal. Atas persetujuan pemakai
("Terapkan semuanya sekarang", 19 Nov 2026) DB produksi disamakan langsung dari mesin kerja ini.

1. **Sebab**:
   - Kolom registri pesaing (peran pembanding, outlet, hotel induk, `placeId`), `CompetitorFact`, `MarketMacroStat`,
     `GeoPlace`, omset, dan bacaan berita hanya pernah diisi skrip di DB lokal.
   - Job malam dan "Perbarui Semua Data" di produksi menulis tarif, ulasan, dan promo yang tidak ada di lokal.
   - Penyegaran produksi 19 Nov 03.45 UTC menandai berita "tidak_terbaca" (origin penerbit belum ada) dan bacaan gagal
     itu menimpa bacaan lokal yang berhasil karena lebih baru. Contoh di fixture tes: berita "relevan" di lokal menjadi
     "tidak_terbaca" di produksi.
   - 8 ulasan yang diarsipkan di lokal (duplikat) masih aktif di produksi. 10 promo yang tanggalnya sudah dikoreksi ke
     kalender WIB di lokal masih bertanggal lama di produksi.
2. **Yang dijalankan** (`scripts/ops/sync-production-data.ts --apply`, cadangan kedua DB di `backups/sinkron-*.json`):
   - Registri: duplikat "Aston Anyer Beach Hotel & Aquavillas" digabung ke "Aston Anyer Beach Hotel" lalu dihapus; 48
     rating produksi yang lebih baru ditarik ke lokal; `updatedAt` 72 baris registri produksi disamakan dengan lokal.
   - Pengamatan: 361 artikel berita ke produksi dan 533 ke lokal (51 butir pasar), 91 bacaan berita disatukan, 118 origin
     penerbit diisi, 159 `createdAt` butir pasar disamakan; 116 tarif pesaing dan 11 tarif Sanghyang ke lokal; 38
     tangkapan promo ke produksi dan 44 ke lokal, 10 isi promo dikoreksi di produksi; 14 ulasan ke lokal, 8 ulasan
     diarsipkan di produksi, 2 teks ulasan terpotong diganti teks utuh.
   - Uji kering sesudahnya: nol perubahan di semua langkah. Jumlah baris setiap tabel data sama: Competitor 72, Article
     11.820, MarketItem 893, CompetitorPriceSnapshot 335 (379 sebelum 44 salinan ganda Resort Prima dibuang, lihat butir 4),
     SanghyangPriceSnapshot 65, CompetitorPromotion 254,
     CompetitorReview aktif 530, CompetitorFact 145, GeoPlace 51, MarketInsight aktif 13.
3. **Hook pre-push** (sudah terpasang di mesin kerja ini lewat `bash scripts/ops/install-pre-push-hook.sh`): setiap
   `git push` ke `master` menjalankan `scripts/ops/sync-before-push.ts`: migrasi aditif yang belum tercatat di produksi
   diterapkan dengan `prisma migrate deploy`, lalu sinkron dua arah di atas. Migrasi berisi `DROP`, `RENAME`, atau ganti
   tipe kolom membatalkan push (urutannya: push kode dengan `--no-verify`, tunggu Vercel READY, lalu migrasi dan sinkron
   manual). Sinkron yang gagal juga membatalkan push. Push ke cabang lain tidak menyentuh DB.
4. **Insiden saat sinkron dan perbaikannya**: kunci tarif versi pertama memuat nama pesaing, sehingga 53 tarif entity Resort
   Prima Anyer yang audit 17 Nov sudah dipindah dari Jayakarta ke Resort Prima di lokal tersalin balik dari produksi sebagai
   Jayakarta (tes `resort-compset-audit.test.ts` menangkapnya). `scripts/ops/fix-prima-rates-2026-11-19.ts --apply` di kedua DB:
   44 salinan ganda dihapus, 9 sisanya dipindah ke Resort Prima (cadangan `backups/prima-rates-*.json`). Identitas tarif dan
   promo kini memakai alamat sumber dan atribusi pesaing mengikuti lokal, jadi pemindahan oleh skrip koreksi lokal ikut ke
   produksi. Ringkasan juga kini memakai batas hari WIB (Vercel UTC, mesin kerja WIB) dan urutan cadangan untuk nilai seri.
5. **Yang tetap berbeda menurut rancangan**: heartbeat malam ("Terakhir diperbarui" dan ringkasan langkah) milik tiap
   lingkungan; log `ScrapeRun`/`ScrapeError`/`ScrapeLock`/`Source`.
6. **Kewajiban pemilik**:
   - Sebelum commit berikutnya: `git pull --ff-only origin master`. Job tarif kamar malam meng-commit
     `lib/market/resort-room-rates.data.json` ke `master` (3 commit 19 Nov: `d42c874`, `64d0a50`, `f864b67`), jadi
     ukuran pasar, pangsa pasar, direktori OTA, dan tingkat harga audit pembanding baru sama setelah lokal menarik commit itu.
     Tanpa pull, GitHub menolak push.
   - Commit dan push perubahan kode urutan deterministik dan batas hari WIB (`lib/market/summary.ts`,
     `lib/market/competitor-comparison.ts`, `app/api/market-intelligence/summary/route.ts`) agar kutipan ulasan dan urutan
     baris di produksi sama dengan lokal.
   - Jangan memasang hook ini di komputer lain yang DB lokalnya tidak lengkap: hook menyalin kurasi lokal ke produksi.
7. **Verifikasi setelah deploy**: bandingkan `/api/market-intelligence/summary?period=30d&segment=all` di produksi dan
   localhost:3001 (sidik kanonis per blok). 19 Nov sebelum deploy kode urutan: berita, radar promo, jumlah, rating
   pesaing, menu pesaing, perbandingan tarif, dan pangsa ulasan sudah sama; Galeri Pesaing (15 tempat, 68 foto) dan
   Knowledge Graph (214 simpul, 631 relasi) sama. Perbandingan pesaing dengan kode urutan baru identik 57/57 dari kedua DB
   (`.agents/local/probe/evidence-hash.ts`). Target omset otomatis di Omset (+2,8% produksi, +5,8% lokal) dihitung dari
   `resort-room-rates.data.json`, jadi ikut sama setelah `git pull`.

## Tambahan 22 Nov 2026 (Claude Code): audit swarm Insight Pasar, kategori promosi, dan tarif resmi

Masuk ke produksi lewat push ke `master`. Hook pre-push mesin kerja Linux (ADR-013) menerapkan migrasi aditif lalu
menyamakan DB produksi dengan DB lokal.

- Migrasi aditif `20261121000000_promotion_type`: enum `PromotionType` dan kolom `CompetitorPromotion.promotionType`
  (nullable). Sudah masuk `PENDING_PRODUCTION_MIGRATIONS` di `scripts/ops/migrate-production.mjs` sebagai cadangan bila
  hook tidak berjalan.
- Data yang ikut tersinkron dari DB lokal:
  - Hasil penilaian ulang kompetitor semua outlet (peran inti/acuan, outlet, alasan arsip, catatan keputusan pemakai).
  - Kategori promosi untuk promo yang tampil.
  - 21 teks tersimpan yang istilahnya diseragamkan (bacaan berita dan deskripsi promo; nama sumber dan heartbeat malam
    tidak tersinkron dan berganti saat job produksi berjalan).
- Berkas data yang ter-deploy bersama kode: `lib/market/official-room-rates.data.json` (tarif resmi Sanghyang
  check-in 24 dan 28 Nov 2026), `lib/market/hotel-compset.data.json` (peran hotel selaras dengan daftar kompetitor), dan
  `lib/market/resort-room-rates.data.json` (data CI 21 Nov ditambah My Pisita).
- Dependensi langsung baru: `zod` ^4.4.3 (sebelumnya hanya dependensi turunan). `package-lock.json` kembali selaras
  dengan `package.json`; sisa entri `pptxgenjs` dibuang karena paketnya sudah tidak dipakai.
- Jadwal malam: langkah "Crawl official room rates" di job room-rates memakai GitHub Secrets `EXELY_API_BASE_URL`,
  `EXELY_CLIENT_ID`, `EXELY_CLIENT_SECRET`, dan `EXELY_PROPERTY_ID`. Keempatnya diisi 22 Nov 2026 malam atas permintaan
  pemilik lewat API GitHub dengan token proyek (nilai dienkripsi libsodium sistem dan tidak dicetak).

Tindakan pemilik:
1. Pasang ulang ekstensi dari ZIP v1.1.2 ke folder tetap, atau pulihkan folder lama dari Tempat Sampah.
2. Opsional: hapus basis data replika CI `sanghyang_news_ci_replica_*` di kontainer `sanghyang-news-db`. Hook agen
   menolak perintah penghapusan basis data, jadi keputusan ini milik pemilik.

Catatan lanjutan 22 Nov 2026 (putaran perbaikan):
- Push pertama dibatalkan saat sinkron macet di tahap berita. Registri, fakta, tarif, promo, dan ulasan sudah tersinkron,
  dan migrasi `promotionType` sudah ada di produksi. Push berikutnya menyelesaikan sisanya; setiap baris ditulis dengan
  OCC sehingga aman diulang.
- Mulai rilis ini, jadwal malam di CI menjalankan klasifikasi kompetitor dalam mode laporan (tanpa menulis). Daftar
  kompetitor produksi berubah hanya lewat sinkron saat push dari mesin kerja lokal.
- `verifiedAt` 73 baris lokal dipulihkan dari cadangan sinkron 22 Nov dan ikut ke produksi saat push.
- Sinkron membaca artikel per 1.000 baris dan klien produksinya memakai `socket_timeout` 60 dtk.

## Tambahan 22 Nov 2026 malam (Claude Code): urutan tampilan tetap dan nama sumber satu registri

Tanpa migrasi skema. Perubahan data produksi berjalan lewat hook pre-push (ADR-013), dengan OCC per baris:
- Langkah sinkron baru 9 menyamakan nama sumber yang domain dan metodenya sama dengan lokal. Pada rilis ini dua baris:
  `news.google.com|rss` "Google News" menjadi "Google News Anyer" (label penerbit di kartu berita Ringkasan dan sumber
  berita Knowledge Graph), dan `competitor-websites|browser` "Situs Resmi Pesaing" menjadi "Situs Resmi Kompetitor".
  Sumber yang hanya ada di DB lokal (foto, menu, tipe kamar, tarif resort) adalah catatan job lokal dan tidak disalin.
- Aturan rating: bacaan dengan waktu baca sama kini mengikuti lokal, sehingga label `ratingSource` Daiva Spa Novus Jiva,
  Patra Anyer Hotel, dan THE WEST COVE HOTEL di produksi tidak lagi menyebut nama alat.
- Tombol admin dan `prisma/seed.ts` memakai nama sumber dari registri tugas (`DEFAULT_JOB_SOURCES`), sehingga nama yang
  sudah disamakan tidak berbalik saat tombol "Perbarui Semua Data" ditekan.

Perubahan kode lain tidak menulis data: urutan kartu promo, berita terbaru, dan simpul Knowledge Graph disusun dengan
`lib/market/stable-order.ts`, sehingga web, Ringkasan, PDF, dan graf sama urutannya di localhost dan produksi.

Catatan 23 Nov 2026:
- Push `6a8e7e2` menerapkan langkah 9 dan aturan rating di atas (3 label `ratingSource`, 1 nama sumber berita); CI dan
  deploy Vercel lulus.
- "Perbarui Semua Data" di localhost (22 Nov 22.42 sampai 23 Nov 08.52 WIB) menghasilkan tarif kamar baru yang di-commit
  sebagai `736471c`, dan sempat mengaktifkan lagi Novus Jiva beserta empat outletnya karena tarifnya hilang dari berkas
  tarif setelah diarsipkan. Keputusan pemakai 23 Nov 2026: perubahan itu diarsipkan. Alasan arsip kelima baris kini memuat
  kalimat keputusan pemakai, yang ikut ke produksi lewat sinkron; status di produksi tetap arsip.
- Tombol "Perbarui Semua Data" di produksi menjalankan workflow GitHub Actions `nightly-market-scrape.yml` (terhubung,
  `remote.configured: true`). Workflow menulis langsung ke DB produksi dan meng-commit berkas tarif ke `master`, yang memicu
  deploy berikutnya. Klasifikasi kompetitor di sana berjalan dalam mode laporan. Sesudahnya localhost tertinggal sampai
  push berikutnya dari mesin kerja lokal; sebelum push, tarik dulu commit tarif dari `master`.
- Tipe kamar kompetitor: penyegaran otomatis tipe kamar (langkah 10) sempat menutupi data riset di
  `lib/market/hotel-room-types.data.json`, karena pemuat mengganti seluruh profil hotel dengan hasil penyegaran yang lebih
  baru. Situs resmi Aston baru menampilkan kamar setelah dirender dan tab "Rooms & Suites" diklik, sehingga bacaannya
  kosong dan hanya nama kamar Booking.com yang tersisa. Kini pemuat dan penyegaran menggabungkan lapisan per tipe kamar
  dan per kolom: situs resmi dulu, OTA mengisi kolom kosong, dan bila keduanya berbeda situs resmi yang dipakai. Tanpa
  migrasi; fakta tersimpan berikutnya tidak lagi kehilangan kolom. Sel yang tetap kosong memang tidak tercantum di sumber
  yang boleh dibaca: Smart TV, sebagian luas, dan bathtub My Pisita (situs resmi tidak mencantumkan; Trip.com meminta
  login), "Garden Cottage" Jayakarta (kategori situs grup untuk bungalow 3 dan 4 kamar tidur), dan nama penawaran OTA
  Hawaii "Standard 4 Bed Private".
- Dasar harga tarif kamar: tarif properti Google Hotels yang dibaca CI tersimpan sebagai harga sebelum pajak dan biaya,
  karena Google memilih tampilan harga dari lokasi runner GitHub (AS). Contohnya Sanghyang Rp 311.328 untuk check-in
  24 Nov, padahal totalnya Rp 361.792. Kini pembaca memastikan pilihan "Total per malam" di halaman dan menyimpan tarif
  berpaket "Google Hotels total per malam" (`lib/market/rate-basis.ts`). Paket lama tidak dipakai lagi di tampilan mana
  pun dan barisnya tidak diubah, jadi tidak perlu migrasi atau SQL produksi. Run lokal 23 Nov sudah menyimpan 14 tarif
  baru, yang ikut ke produksi lewat sinkron pre-push. "Perbarui Semua Data" berikutnya di produksi memakai pembaca baru.
  Bila runner menampilkan harga sebelum pajak, log job mencatat "tampilan harga diganti dari ... ke Total per malam".
  Bila pilihan itu tidak bisa dipastikan, tarif hotel itu dicatat gagal, bukan disimpan.

## Tambahan 26 Nov 2026: Sinkronisasi fitur terbaru VRP (Laporan Resort, WA Bookings, Sheet Stores, d'Bar Parts)

Bagian ini mencatat langkah rollout aman untuk 4 pembaruan operasional yang disinkronkan dari folder referensi baca-saja `VRP/` ke `sanghyang-analytics` (proyek Supabase produksi baru `omuqbpxierdlfjascngz`, satu schema `public`). Seluruh perubahan telah diterapkan dan diuji hanya di basis data kerja lokal (`127.0.0.1:55432/sanghyang_analytics`); Supabase produksi `omuqbpxierdlfjascngz` belum disentuh dan tetap berada di 28 migrasi / 40 tabel / 122.937 baris sampai pemilik menjalankan langkah di bawah.

### 1. Ringkasan fitur dan 3 migrasi baru (`0086..0088`)

| Migrasi target (`supabase/migrations/`) | Asal VRP | Perubahan skema & fungsi | Dampak di produksi |
|---|---|---|---|
| `0086_wa_bookings.sql` | `VRP/0085_wa_bookings.sql` | Tabel `public.wa_bookings` ber-RLS + `REVOKE ALL FROM anon`, RPC `replace_wa_bookings(jsonb)` dan `wa_booking_nights(uuid, date, date)` (`GRANT EXECUTE` ke `authenticated, service_role`). | Aditif penuh. Tabel lama `whatsapp_chat_counts` tetap dipertahankan. Nama tamu dan nomor WhatsApp tidak pernah dibaca atau disimpan ke basis data. |
| `0087_sales_bill_no_and_dbar_parts.sql` | `VRP/0086_sales_bill_no_and_dbar_parts.sql` | Kolom nullable `weekly_sales_lines.bill_no` dan RPC `dbar_parts(uuid, date, date)` (`GRANT EXECUTE` ke `authenticated, service_role`). | Aditif penuh. Memisahkan diskon dan compliment `d'Bar & Karaoke` vs `DBC` berdasarkan nomor bon pada unggahan baru; baris lama tetap aman (masuk bagian belum dibagi sampai bulan terkait diunggah ulang). |
| `0088_sheet_stores.sql` | `VRP/0087_sheet_stores.sql` | Constraint `sheet_sync_state_source_check` diperluas ke 5 sumber (`hk`, `dml`, `main`, `eng`, `bev`), kolom `store text not null default 'hk'` pada `sheet_hk_{months,items,movements}` berikut PK/FK/indeks baru, RPC `apply_store_months(...)` dan pembungkus kompatibel `apply_hk_months(...)`. | Kompatibel mundur untuk data HK yang sudah ada (`default 'hk'`). Memungkinkan sinkronisasi gudang Main Store, Engineering, dan Beverages (tab `LH`) tanpa menduplikasi tabel. |

Total skema pasca-rollout pada proyek Supabase `omuqbpxierdlfjascngz`: **31 migrasi bersih** (`0000_core_foundation` + `0059..0088`) dan **41 tabel `public` ber-RLS 100%**.

Fitur kode yang menyertai tanpa migrasi tambahan:
- **Laporan Resort** (`/laporan-resort` dan `/laporan-resort/lihat`): laporan cetak A4 kinerja resort dari data VHP (`revenue_by_day`, `room_revenue_by_segment`, `occupancy_by_night`, `weekly_purchase_lines`, `weekly_outlet_metrics`) terintegrasi caching native Next.js (`withPropertySupabaseCache` + tag `vhpResortReport`).
- **Pembaruan Dasbor & Notifikasi**: pemisahan tab okupansi (`occ`) beserta proyeksi (`OccupancyForecast`), portal lonceng notifikasi `#needs-slot` dengan pengingat impor `BOOKING BY WA`, pemisahan stok per gudang anti-hitung-ganda transfer Main Store ke HK (`store-inventory.ts`), dan pembaruan branding halaman login (tetap mempertahankan dropdown akun `Pilih user…`).
- **Caching native & integrasi Market Intelligence tetap utuh**: seluruh tab Market Intelligence (`Insight Pasar`, `Media Sosial`, `Strategy`), jembatan `src/lib/analytics/internal-signals.ts` (kini memanggil `public.dbar_parts`, tetap Zero Rupiah Leak), dan cache Next.js 16.4.6 (`unstable_cache` + `invalidateTags(..., { expire: 0 })`, termasuk invalidasi otomatis saat impor WA Bookings dan sinkronisasi Sheets multi-store) tetap aktif tanpa regresi.

### 2. Perilaku lingkungan lokal sebelum rollout produksi

Pada `.env.development.local`, **Prisma (`DATABASE_URL`)** menunjuk ke PostgreSQL lokal (`127.0.0.1:55432/sanghyang_analytics` dengan 31 migrasi), sedangkan **Supabase SDK (`NEXT_PUBLIC_SUPABASE_URL`)** menunjuk ke proyek Supabase produksi `omuqbpxierdlfjascngz` (masih 28 migrasi sebelum rollout):
- Kueri Prisma lokal (`internal-signals.ts`, Knowledge Graph, suite `test:market`) sudah mengakses `wa_bookings`, `bill_no`, `dbar_parts`, dan `sheet_hk_*.store` secara penuh.
- Rute `/laporan-resort` hanya membaca tabel dan RPC operasional yang sudah ada sejak migrasi `0059..0084`, sehingga langsung berfungsi di runtime lokal.
- Panggilan Supabase PostgREST ke `omuqbpxierdlfjascngz` untuk objek baru (`dbar_parts`, `sheet_hk_*.store`, `wa_bookings`, `replace_wa_bookings`, `wa_booking_nights`, insert `bill_no`) akan ditolak PostgREST produksi sampai 3 migrasi `0086..0088` diterapkan pemilik ke `omuqbpxierdlfjascngz`. Sesuai aturan Zero Fallback, kegagalan tersebut tidak disamarkan dengan angka tiruan. Koreksi 26 Nov 2026 (auditor kode): kegagalan itu tidak terisolasi per bagian tampilan di semua halaman. `/data-sheets` memuat seluruh datanya dalam satu `try/catch` (`src/app/(app)/data-sheets/page.tsx:197-220`), sehingga satu kolom atau RPC yang belum ada menggagalkan seluruh halaman, dan unggah VHP juga tidak terisolasi. Karena itu ketiga migrasi wajib diterapkan ke produksi sebelum kode di-push.

### 3. Variabel lingkungan baru (opsional)

Tambahkan kunci berikut di Vercel (Environment Variables proyek `sanghyang-analytics`) dan `.env.local` bila gudang tambahan akan disinkronkan (hanya nama kunci; pastikan akses berbagi di Google Drive diset **Pelihat / Viewer**, bukan Editor):
- `GOOGLE_SHEET_MAIN_ID` (ID atau tautan Google Sheet *Daily Opname Main Store*)
- `GOOGLE_SHEET_BEV_ID` (ID atau tautan Google Sheet *Daily Opname Beverages*, membaca tab `LH`)
- `GOOGLE_SHEET_ENG_ID` (ID atau tautan Google Sheet *Daily Opname Eng*)

Variabel lama (`GOOGLE_SHEET_HK_ID`, `GOOGLE_SHEET_DML_ID`, `SHEETS_PROPERTY_ID`, `CRON_SECRET`, `MARKETING_PROPERTY_ID`) tidak berubah.

Koreksi 26 Nov 2026: `DML_MIN_LIST_DATE` berubah dari `2026-11-08` ke `2026-11-01`. Pemilik menyetujui daftar DML 1 Nov ikut masuk (salinan VRP, `HANDOFF.md` entri 26 Nov 11.31, dan `TODO.md` butir 38ao). Ubah di `.env.development.local`, `.env.local`, dan Vercel sebelum tarikan produksi pertama; bila tidak, tarikan berikutnya membuang lagi daftar 1 Nov. Jadwal cron tetap mingguan Senin 01.00 WIB (`0 18 * * 0`) karena tarikan harian ditahan pemilik.

### 4. Urutan aman rollout produksi (dijalankan pemilik)

1. **Cadangan pra-rollout**: buat dump penuh basis data `omuqbpxierdlfjascngz` seperti pada Bagian 2 dokumen ini (`pg_dump "$DIRECT_URL"` ke folder `backups/`).
2. **Terapkan 3 migrasi berurutan ke `omuqbpxierdlfjascngz`** lewat `apply_migration` Supabase dengan pra-cek dan pasca-cek katalog seperti di Langkah 1 (§3 dokumen ini), sebelum kode di-push. SQL Editor dan `psql "$DIRECT_URL"` tidak dipakai karena tidak mencatat ledger `supabase_migrations.schema_migrations`.
   - `supabase/migrations/0086_wa_bookings.sql` (`name`: `0086_wa_bookings`)
   - `supabase/migrations/0087_sales_bill_no_and_dbar_parts.sql` (`name`: `0087_sales_bill_no_and_dbar_parts`)
   - `supabase/migrations/0088_sheet_stores.sql` (`name`: `0088_sheet_stores`)
3. **Atur variabel lingkungan baru**: isi `GOOGLE_SHEET_MAIN_ID`, `GOOGLE_SHEET_BEV_ID`, dan `GOOGLE_SHEET_ENG_ID` di Vercel dan `.env.local` bila sudah siap ditarik.
4. **Deploy kode `sanghyang-analytics` ke Vercel (`sin1`)**: commit dan push cabang `main` setelah pemilik memeriksa diff.

   Pelaksanaan 26 Nov 2026 (UTC): langkah 1 terlewat, jadi dump dibuat sesudah migrasi (`backups/omuqbpxierdlfjascngz-pasca-0088-20261126-1851.dump`, 11,2 MB). Langkah 2: `apply_migration` lewat MCP berakhir "declined" karena dialog konfirmasi server Supabase tidak tampil di editor; atas persetujuan pemilik ketiga berkas diterapkan lewat psql di kontainer DB lokal ke produksi, satu transaksi per berkas berikut baris ledger `supabase_migrations.schema_migrations` berformat sama (versi `20261126100702`, `20261126100717`, `20261126100731`, md5 isi sama dengan berkas), lalu pasca-cek §5 lulus. Langkah 3: env Vercel produksi dipasang dari `.env.local` sanghyang-analytics, termasuk `DML_MIN_LIST_DATE=2026-11-01`. Langkah 4: commit `cd29795`, deploy READY, `/api/health` 200. Langkah 5 menunggu pemilik.
5. **Tindakan operasional pasca-deploy**:
   - Buka `/upload-mingguan` dan unggah ulang laporan VHP *Penjualan per Artikel* bulan berjalan dan bulan pembandingnya (misalnya Oktober bila November dibandingkan dengan Oktober) agar kolom `bill_no` terisi di kedua periode dan pemisahan diskon/compliment `d'Bar & Karaoke` vs `DBC` per nomor bon bisa dibandingkan. Bulan yang belum diunggah ulang tetap tampil "belum dibagi".
   - Buka `/marketing` (tab Google Ads) lalu impor berkas `BOOKING BY WA.xlsx` dari CS melalui formulir "Booking WA" di atas laporan.
   - Buka `/data-sheets` dan tekan **Tarik Data Sekarang** (atau tunggu cron `/api/cron/sync-sheets` yang tetap mingguan Senin 01.00 WIB) untuk menarik Main Store, Engineering, dan Beverages.

### 5. Kueri verifikasi pasca-rollout

Jalankan kueri baca-saja berikut pada Supabase SQL Editor `omuqbpxierdlfjascngz`:

```sql
-- 1. Pastikan seluruh 41 tabel public mengaktifkan RLS
SELECT count(*) AS total_tabel,
       count(*) FILTER (WHERE rowsecurity) AS rls_aktif
FROM pg_tables
WHERE schemaname = 'public';

-- 2. Pastikan kolom baru dan constraint store terpasang
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public'
  AND ((table_name = 'weekly_sales_lines' AND column_name = 'bill_no')
    OR (table_name = 'sheet_hk_months' AND column_name = 'store'));

-- 3. Pastikan 4 fungsi baru tersedia dan dapat dieksekusi role yang tepat
SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('replace_wa_bookings', 'wa_booking_nights', 'dbar_parts', 'apply_store_months')
ORDER BY p.proname;
```

Kriteria lulus: `total_tabel = 41` dan `rls_aktif = 41`; kedua kolom baru tampil; keempat fungsi terdaftar; rute `/laporan-resort` terproteksi login; `/marketing/laporan` menampilkan kotak impor `BOOKING BY WA`; `/data-sheets` menampilkan tab per gudang.

### 6. Catatan keamanan non-blocking & rencana rollback

- **Header keamanan (`next.config.ts`)**: audit delta menemukan `VRP/next.config.ts` menambahkan `SECURITY_HEADERS` (`X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`) yang berada di luar cakupan porting kali ini; pemilik dapat menambahkannya pada putaran hardening konfigurasi berikutnya.
- **Rollback**: ketiga migrasi bersifat aditif (`bill_no` nullable, `wa_bookings` tabel terpisah, `sheet_hk_*` ber-default `'hk'`, dan pembungkus `apply_hk_months` tetap ada). Koreksi 26 Nov 2026 (auditor basis data): rollback kode ke commit `9271330` sesudah tarikan multi-gudang tidak aman, karena kode lama membaca `sheet_hk_*` tanpa filter `store` sehingga tampilan HK mencampur empat gudang. Sesudah tarikan multi-gudang pertama, pilihannya tetap di kode baru atau mengembalikan data gudang selain HK atas keputusan pemilik, dengan cadangan lebih dulu. Rollback penuh skema tetap dapat dilakukan dari dump pra-rollout pada Langkah 1 di §4 bagian ini.

## Tambahan 1 Des 2026: Penggantian kompetitor aktif My Pisita Anyer Resort -> Novus Jiva Anyer Villa, Resort & Spa

Atas keputusan pemilik 1 Des 2026, **My Pisita Anyer Resort** (`my_pisita_anyer`) dikeluarkan dari daftar kompetitor aktif (diarsipkan tanpa menghapus histori FK) dan digantikan oleh **Novus Jiva Anyer Villa, Resort & Spa** (`novus_jiva`, kelas bintang 5, 21,4 km / 30 menit dari Sanghyang) beserta 4 outlet resmi di dalamnya (`Serai Restaurant Novus Jiva Anyer` -> `dbistro`, `Daiva Spa Novus Jiva` -> `dspa`, `Sarasa Lounge Novus Jiva Anyer` -> `dbar`, dan `The Upper Circle Novus Jiva` -> `dbar`) dengan peran `benchmark` (sama seperti Aston Anyer dan Mambruk sehingga tampil penuh di seluruh tab Marketing tanpa menggeser koridor harga inti bintang 4).

Seluruh perubahan berikut baru diterapkan dan diverifikasi di basis data lokal (`127.0.0.1:55432/sanghyang_analytics`) dan berkas repositori; Supabase produksi (`omuqbpxierdlfjascngz`) belum disentuh.

### 1. Ringkasan berkas kode & data yang diperbarui

- `src/lib/market/hotel-compset.data.json`: `my_pisita_anyer` diberi `compsetRole: null` + `excludedReason`; `novus_jiva` diaktifkan (`compsetRole: "benchmark"`, tanpa `excludedReason`), alamat dibersihkan, dan 3 URL foto lama (HTTP 403) diganti 6 foto resmi `novushotels.com` berstatus HTTP 200.
- `src/lib/market/resort-room-rates.data.json`: seluruh entri `my_pisita_anyer` dibersihkan; tarif live Google Travel 14 malam (`2026-12-02` s.d. `2026-12-15`) untuk `novus_jiva` dimasukkan (hari biasa Rp 1.672.704 via Skyscanner, rentang Rp 1.486.976–Rp 1.719.616; akhir pekan Rp 1.951.616 via Vio.com, rentang Rp 1.951.296–Rp 2.029.120; 9 penawaran per tipe kamar; 17 OTA dan 2 sumber ulasan).
- `src/lib/market/hotel-room-types.data.json`: 12 tipe kamar & vila resmi Novus Jiva (`42,2–142 m²`, `smartTv: false`) diperbarui ke `observedAt: "2026-12-01"` beserta tarif per tipe kamar terverifikasi (`Mountain Sunrise View`, `Cozy Garden View`, `Cozy Garden Patio Room`).
- `src/lib/market/competitor-official-rates-refresh.ts` & `src/lib/market/competitor-official-rates.data.json`: `my_pisita_anyer` diganti `novus_jiva` (`unavailable`: booking engine `v3.reservation-system.net` melarang crawl di `robots.txt`).
- `src/lib/market/competitor-gallery.data.json`: 3 foto OTA kedaluwarsa (HTTP 403) pada `novus_jiva` diganti 5 foto resmi `novushotels.com` (HTTP 200), mempertahankan 7 foto Google Maps yang masih valid.
- `src/lib/market/competitor-comparison.ts`: profil Novus Jiva disesuaikan ke data resmi (136 kamar + 5 tipe private pool villa) dan `comp-resort-mypisita` diganti `comp-resort-novus`.
- `scripts/ops/seed-competitor-registry.ts`: diselaraskan untuk `my_pisita_anyer` (`active: false`), `novus_jiva` (`active: true, compsetRole: "benchmark"`, `facebookUrl`, `bookingUrl`), dan 4 outlet di dalam Novus Jiva (`active: true, compsetRole: "benchmark"`).

### 2. SQL sinkronisasi produksi (dijalankan pemilik di Supabase SQL Editor `omuqbpxierdlfjascngz` saat rollout)

Tidak ada perubahan skema/migrasi DDL (nol tabel/kolom baru). Setelah cadangan pra-rollout dibuat dan kode di-deploy ke Vercel, jalankan transaksi atomik berikut di produksi:

```sql
BEGIN;

-- 1. Nonaktifkan My Pisita Anyer Resort tanpa menghapus histori FK
UPDATE public."Competitor"
SET active = false,
    "compsetRole" = NULL,
    "retiredReason" = 'Keputusan pemilik 1 Des 2026: dikeluarkan dari daftar kompetitor aktif dan digantikan oleh Novus Jiva Anyer Villa, Resort & Spa.',
    notes = 'Kompleks vila tepi pantai 0,7 km dari Sanghyang (dikenal juga sebagai La Villa Beach Turtle Anyer). Dinonaktifkan atas keputusan pemilik 1 Des 2026.',
    "verifiedAt" = '2026-12-01T09:00:00Z',
    version = version + 1,
    "updatedAt" = NOW()
WHERE "placeId" = 'my_pisita_anyer';

-- 2. Aktifkan Novus Jiva Anyer Villa, Resort & Spa sebagai kompetitor acuan
UPDATE public."Competitor"
SET active = true,
    "compsetRole" = 'benchmark',
    "retiredReason" = NULL,
    address = 'Jl. Raya Anyer Carita KM 140, Pasauran, Kec. Anyar, Kabupaten Serang, Banten 42167',
    location = 'Jl. Raya Anyer Carita KM 140, Pasauran, Kec. Anyar, Kabupaten Serang, Banten 42167',
    "starRating" = 5,
    "roomCount" = 136,
    "websiteUrl" = 'https://www.novushotels.com/novusjiva/',
    "bookingUrl" = 'https://v3.reservation-system.net/BE/tacologin.aspx?hotelcd=HT18005334',
    "instagramUrl" = 'https://www.instagram.com/novusjivaanyer/',
    "facebookUrl" = 'https://www.facebook.com/novusjivahotel',
    "tiktokUrl" = 'https://www.tiktok.com/@novusjivaanyer',
    rating = 4.8,
    "reviewCount" = 9143,
    "ratingSource" = 'Google Maps',
    "ratingObservedAt" = '2026-12-01T09:05:00Z',
    "verifiedAt" = '2026-12-01T09:00:00Z',
    notes = 'Resort bintang 5 modern kontemporer di tebing 32 m atas Laut Jawa (21,4 km / 30 menit dari Sanghyang) dengan 136 kamar hotel (7 tipe, 42,2–80 m²) dan 5 tipe private pool villa (51–142 m²), Serai Restaurant, Sarasa Lounge, The Upper Circle rooftop bar, Barefoot Beach, infinity pool, Daiva Spa, dan The Seashell. Keputusan pemilik 1 Des 2026: diaktifkan kembali sebagai kompetitor acuan menggantikan My Pisita Anyer Resort.',
    version = version + 1,
    "updatedAt" = NOW()
WHERE "placeId" = 'novus_jiva';

-- 3. Aktifkan 4 outlet resmi di dalam Novus Jiva mengikuti hotel induknya
UPDATE public."Competitor"
SET active = true,
    "compsetRole" = 'benchmark',
    "retiredReason" = NULL,
    "verifiedAt" = '2026-12-01T09:00:00Z',
    version = version + 1,
    "updatedAt" = NOW()
WHERE "placeId" IN (
  'serai_restaurant_novus_jiva',
  'daiva_spa_novus',
  'sarasa_lounge_novus_jiva',
  'upper_circle_novus'
);

COMMIT;
```

### 3. Langkah pasca-rollout & catatan data media sosial

1. Jalankan kueri verifikasi: pastikan `my_pisita_anyer` berstatus `active = false`, sedangkan `novus_jiva` beserta 4 outlet di dalamnya berstatus `active = true, compsetRole = 'benchmark'`.
2. Jalankan job penyegaran pasar (atau tunggu jadwal malam `nightly-market-scrape.yml`) agar `CompetitorPriceSnapshot` ("Google Hotels total per malam"), `CompetitorReview`, dan `CompetitorFact` terbaru untuk `novus_jiva` terisi di produksi.
3. **Sinkronisasi Sosmed `@novusjivaanyer`**: Instagram (`robots.txt` melarang perayap otomatis, tanpa `INSTAGRAM_GRAPH_ACCESS_TOKEN`) dan TikTok belum memiliki metrik pengikut dan postingan `Postingan Sosmed Baru` untuk `@novusjivaanyer` (secara jujur bernilai `null` / `0` sampai disinkronkan). Jalankan Ekstensi Chrome **Sanghyang Market Sync** dari peramban staf untuk menyinkronkan pengikut, postingan, dan komentar `@novusjivaanyer` (IG & TikTok).

---

## Tambahan 2 Des 2026: Pembersihan Kompetitor D'Bar & Karaoke dan Tautan Instagram Anang Family Karaoke

> [!IMPORTANT]
> Perubahan di bawah ini baru diterapkan pada PostgreSQL lokal (`127.0.0.1:55432`) dan **belum** dijalankan ke Supabase produksi (`omuqbpxierdlfjascngz`). Eksekusi SQL produksi hanya dilakukan pemilik setelah disetujui.

### 1. Ringkasan perubahan registri lokal

- **Arsipkan 3 venue non-bar/non-karaoke dari `D'Bar & Karaoke`**:
  - `sarasa_lounge_novus_jiva` (lounge kopi, teh sore, dan camilan siang hari 11.00–22.00 di Novus Jiva)
  - `the_bellezza_pool_bar` (kafe dan pool bar semi-outdoor tepi pantai di Nemuru; Nemuru sudah diwakili `Nemuru Light house lounge and karaoke` di `dbar`)
  - `upper_circle_novus` (teras rooftop outdoor senja dan mocktail 16.00–22.00, 3 ulasan)
- **Persempit `campo_del_sol_pool_bar_marbella`**: keluarkan `"dbar"` sehingga hanya aktif di `["sunset-grill"]` sesuai keputusan pembanding 20 Nov 2026.
- **Lengkapi akun Instagram resmi `anang_family_karaoke`**: isi `instagramUrl = 'https://www.instagram.com/anangfamilykaraokecilegon/'` untuk sinkronisasi foto dan promo berikutnya.

### 2. Transaksi SQL produksi (dijalankan pemilik bila disetujui)

```sql
BEGIN;

UPDATE public."Competitor"
SET active = false,
    "compsetRole" = NULL,
    "retiredReason" = 'Keputusan audit 2 Des 2026: lounge kopi, teh sore, dan camilan siang hari di Novus Jiva (11.00–22.00), bukan bar malam atau karaoke pembanding D''Bar & Karaoke.',
    version = version + 1,
    "updatedAt" = NOW()
WHERE "placeId" = 'sarasa_lounge_novus_jiva';

UPDATE public."Competitor"
SET active = false,
    "compsetRole" = NULL,
    "retiredReason" = 'Keputusan audit 2 Des 2026: kafe dan pool bar semi-outdoor tepi pantai di Nemuru; Nemuru Grand Anyer Palazo sudah diwakili Nemuru Light house lounge and karaoke di D''Bar & Karaoke.',
    version = version + 1,
    "updatedAt" = NOW()
WHERE "placeId" = 'the_bellezza_pool_bar';

UPDATE public."Competitor"
SET active = false,
    "compsetRole" = NULL,
    "retiredReason" = 'Keputusan audit 2 Des 2026: teras rooftop outdoor untuk menikmati matahari terbenam dan mocktail (16.00–22.00, 3 ulasan), bukan bar indoor atau karaoke pembanding D''Bar & Karaoke.',
    version = version + 1,
    "updatedAt" = NOW()
WHERE "placeId" = 'upper_circle_novus';

UPDATE public."Competitor"
SET outlets = ARRAY['sunset-grill']::text[],
    notes = CASE
      WHEN COALESCE(notes, '') ILIKE '%Keputusan audit 2 Des 2026: bukan kompetitor D''Bar & Karaoke.%' THEN notes
      ELSE TRIM(BOTH ' ' FROM COALESCE(notes, '') || ' Keputusan audit 2 Des 2026: bukan kompetitor D''Bar & Karaoke.')
    END,
    version = version + 1,
    "updatedAt" = NOW()
WHERE "placeId" = 'campo_del_sol_pool_bar_marbella';

UPDATE public."Competitor"
SET "instagramUrl" = 'https://www.instagram.com/anangfamilykaraokecilegon/',
    version = version + 1,
    "updatedAt" = NOW()
WHERE "placeId" = 'anang_family_karaoke';

COMMIT;
```

---

## Tambahan 2 Des 2026 (lanjutan): Audit `/data-sheets`, Edit Per-Baris Ikon Pensil, dan Log Audit Permanen (`0092`)

> [!NOTE]
> **Status 3 Des 2026: Sudah diterapkan ke produksi (`omuqbpxierdlfjascngz`) atas instruksi eksplisit pemilik.** Cadangan pra-rollout dibuat di `backups/omuqbpxierdlfjascngz-pra-0092-0093-20261203.dump` (14,14 MB, mode `0600`). Migrasi `0092_sheet_audit_logs_and_guards.sql` tercatat di ledger `supabase_migrations.schema_migrations` (`version = 20261203000100`, menyusul backfill ledger `0090` dan `0091`). Seluruh izin langsung tabel `sheet_*` untuk `authenticated` sudah dicabut (`REVOKE ALL`, hanya menyisakan `SELECT`) dan terverifikasi di katalog produksi serta lokal.

### 1. Ringkasan perubahan skema & keamanan (`0092_sheet_audit_logs_and_guards.sql`)

- **Tabel `public.sheet_audit_logs` (Append-Only / Immutable)**: mencatat permanen setiap aksi pada 4 gudang stok (`hk`, `main`, `bev`, `eng`) dan `dml` beserta `actor_user_id`, `actor_username` (diambil dari `auth.users` di sisi PostgreSQL, anti-spoof), `actor_role`, `before_data`, `after_data`, `summary`, `change_note` (dikunci constraint `sheet_audit_logs_change_note_check` 3–300 karakter agar tidak ada baris log tanpa catatan), dan `created_at`.
- **Penguncian di tingkat PostgreSQL**:
  - `REVOKE ALL` dari `public, anon, authenticated, service_role`; `GRANT SELECT` saja ke `authenticated`; `GRANT SELECT, INSERT` saja ke `service_role`.
  - Trigger `trg_sheet_audit_logs_immutable` (`BEFORE UPDATE OR DELETE`) dan `trg_sheet_audit_logs_no_truncate` (`BEFORE TRUNCATE`) selalu melempar `AUDIT_LOG_IMMUTABLE` kecuali dijalankan langsung lewat sesi SQL DBA yang mengatur variabel sesi khusus.
- **Pencabutan tulis tabel langsung bagi `authenticated`**: policy `*_write` pada `sheet_hk_months`, `sheet_hk_items`, `sheet_hk_movements`, `sheet_dml_sheets`, `sheet_dml_lines` dihapus dan izin `INSERT, UPDATE, DELETE` dicabut dari `authenticated`. Seluruh mutasi aplikasi wajib lewat 10 RPC `SECURITY DEFINER` teraudit.
- **Kolom `sheet_hk_items.opening_locked`, `sheet_hk_items.price_locked`, & tabel `public.sheet_hk_deleted_items`**: melindungi koreksi stok awal (opname manual), koreksi harga rata-rata secara terpisah, dan penghapusan barang bulan web agar tidak pernah ditimpa atau dibangkitkan kembali oleh tarikan Google Sheet.
- **Integritas & perbaikan bug logika**: mode `create` vs `update` eksplisit (anti-timpa diam-diam kode barang), penolakan `stock_awal < 0` dan `soh < 0`, penolakan simpan tanpa perubahan (`NO_CHANGES`), batch input harian atomik hingga 300 baris dalam satu transaksi, propagasi otomatis rollover `Stok Akhir(M) -> Stok Awal(M+1)` antarbulan web untuk barang yang tidak terkunci opname, proteksi lembar DML berdasarkan `sheet_name` maupun `list_date`, dan wajib `change_note` (3–300 karakter) pada setiap koreksi/edit/opname/hapus (sementara input harian, buka bulan/lembar, dan penambahan baru tetap tercatat otomatis di Log Permanen dengan catatan opsional maksimal 300 karakter).

### 2. Urutan penerapan produksi (dijalankan pemilik)

1. **Cadangan pra-rollout**: buat dump penuh basis data `omuqbpxierdlfjascngz` (sesuai Bagian 2 dokumen ini).
2. **Pra-cek katalog migrasi**:
   ```sql
   SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 5;
   ```
   Pastikan `0090_hk_web_stock_input` dan `0091_web_dml_and_delete_stock_item` sudah terpasang sebelum `0092`.
3. **Terapkan `supabase/migrations/0092_sheet_audit_logs_and_guards.sql`** ke `omuqbpxierdlfjascngz` (mencatat ledger `supabase_migrations.schema_migrations`) **sebelum** atau bersamaan dengan deploy kode ke Vercel. (Sebelum migrasi `0092` terpasang, tampilan baca `/data-sheets` tetap berjalan aman dengan banner peringatan migrasi, sedangkan simpan perubahan akan meminta migrasi `0092` terpasang agar tidak ada mutasi tanpa log permanen.)
4. **Verifikasi pasca-rollout**:
   ```sql
   -- 1. Pastikan tabel log permanen & tombstone aktif dengan RLS
   SELECT tablename, rowsecurity
   FROM pg_tables
   WHERE schemaname = 'public'
     AND tablename IN ('sheet_audit_logs', 'sheet_hk_deleted_items')
   ORDER BY tablename;

   -- 2. Pastikan kedua trigger pengunci log permanen aktif
   SELECT tgname, tgenabled
   FROM pg_trigger
   WHERE tgrelid = 'public.sheet_audit_logs'::regclass
     AND tgname IN ('trg_sheet_audit_logs_immutable', 'trg_sheet_audit_logs_no_truncate');

   -- 3. Pastikan authenticated tidak lagi punya izin INSERT/UPDATE/DELETE langsung pada tabel stok/DML/log
   SELECT table_name, privilege_type
   FROM information_schema.role_table_grants
   WHERE grantee = 'authenticated'
     AND table_schema = 'public'
     AND table_name IN (
       'sheet_hk_months', 'sheet_hk_items', 'sheet_hk_movements',
       'sheet_dml_sheets', 'sheet_dml_lines', 'sheet_audit_logs', 'sheet_hk_deleted_items'
     )
   ORDER BY table_name, privilege_type;
   ```
   Kriteria lulus: seluruh tabel di atas hanya menampilkan `SELECT` untuk `authenticated`, kedua trigger berstatus `O`, dan setiap aksi tambah/edit/hapus di `/data-sheets` langsung muncul di tombol **Log Permanen**.

### 3. Prosedur SQL langsung untuk menghapus log uji coba (hanya atas permintaan pemilik / DBA)

Karena `sheet_audit_logs` dikunci oleh trigger, `DELETE` biasa akan ditolak dengan `AUDIT_LOG_IMMUTABLE`. Untuk membersihkan log hasil uji coba tertentu langsung di database (setelah uji kering `SELECT`):

```sql
-- 1. Uji kering: periksa baris log uji coba yang akan dihapus
SELECT id, created_at, store, action, actor_username, item_code, summary, change_note
FROM public.sheet_audit_logs
WHERE created_at >= '2026-12-02 00:00:00+07'
  AND change_note ILIKE '%test%'
ORDER BY created_at DESC;

-- 2. Hapus tertarget dalam satu transaksi dengan kunci sesi eksplisit
BEGIN;
SET LOCAL app.allow_sheet_audit_log_admin_delete = 'I_UNDERSTAND_DIRECT_SQL_ONLY';
DELETE FROM public.sheet_audit_logs
WHERE id IN ('<uuid-log-uji-1>', '<uuid-log-uji-2>');
COMMIT;
```

---

## Tambahan 3 Des 2026: Grace Period 3 Hari `/data-sheets`, Akun `devita` (HK & Engineering), dan Pembatasan Akses Edit (`0093`)

> [!NOTE]
> **Status 3 Des 2026: Sudah diterapkan ke PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`omuqbpxierdlfjascngz`) atas instruksi eksplisit pemilik.** Cadangan pra-rollout tersimpan di `backups/omuqbpxierdlfjascngz-pra-0092-0093-20261203.dump`.

### 1. Ringkasan perubahan yang diterapkan

- **Migrasi `supabase/migrations/0093_sheet_grace_period_and_rbac.sql`** (ledger `version = 20261203000200`):
  - **Grace period 3 hari WIB**: input harian stok (`record_web_stock_movements`) hanya menerima tanggal dari `hari_ini_WIB - 3 hari` sampai `hari_ini_WIB` (menolak tanggal masa depan `FUTURE_DATE_NOT_ALLOWED` dan tanggal lebih lama dari 3 hari `BACKDATE_GRACE_EXPIRED`). Bulan stok web terkunci otomatis (`PERIOD_LOCKED`) mulai tanggal 4 bulan berikutnya (`hari_ini_WIB > akhir_bulan + 3 hari`), berlaku pada seluruh RPC stok web.
  - **Pembatasan akses edit `/data-sheets` (ikon pensil, opname, edit/hapus riwayat & DML)**: fungsi PostgreSQL `_can_edit_data_sheets` dan guard aplikasi `src/lib/auth/capabilities.ts` hanya mengizinkan `trian`, `demon`, dan `farras` melakukan edit atau hapus data tersimpan (`FORBIDDEN_EDIT_ACCESS`). Penambahan barang baru (`+ Tambah Barang`) dan input harian IN/OUT tetap tersedia bagi admin/staf gudang yang berwenang.
  - **Isolasi penuh akun `devita` (HK & Engineering)**: fungsi `_can_access_data_sheet_store` dan 8 policy RLS `sheet_*_read` membatasi `devita` hanya pada gudang `hk` dan `eng`. Di lapisan Next.js (`src/proxy.ts`, layout, halaman, server actions, dan rute API), `devita` langsung diarahkan ke `/data-sheets` dan ditolak pada Dashboard (`/`), Upload VHP, Laporan Resort, Marketing, Pengaturan, Riwayat, Knowledge Graph, serta API non-sheets.
- **Provisioning akun `devita`**:
  - Dibuat di Supabase Auth produksi (`omuqbpxierdlfjascngz`) dan diselaraskan UUID-nya ke PostgreSQL lokal (`55432`): `devita@sanghyang-analytics.local`, UUID `aca5b36b-fb5b-4475-b5cf-8ce214204c06`, `role = staff`, `active = true`, properti `Sanghyang Indah Spa Resort`.
  - Sandi awal dibuat acak kriptografis melalui stdin (tidak dicatat di log atau repositori). Pemilik (`demon` atau `farras`) menetapkan sandi final melalui halaman `/pengaturan` bagian Manajemen User (Reset Password) sebelum menyerahkan akun kepada pengguna.

### 2. Bukti verifikasi pasca-rollout produksi

- **Ledger migrasi**: `supabase_migrations.schema_migrations` mencatat berurutan `20261202000100` (`0090`), `20261202000200` (`0091`), `20261203000100` (`0092`), dan `20261203000200` (`0093`).
- **Hak akses tabel `authenticated`**: seluruh 7 tabel `sheet_*` di produksi dan lokal hanya memiliki izin `SELECT` untuk `authenticated` (0 izin `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/`TRIGGER`/`REFERENCES`, dan 0 izin untuk `anon`); `service_role` pada `sheet_audit_logs` hanya `SELECT` dan `INSERT`.
- **Verifikasi RLS baca-saja di produksi (`SET TRANSACTION READ ONLY` + `SET LOCAL ROLE authenticated`)**:
  - Sesi `devita` (`aca5b36b-fb5b-4475-b5cf-8ce214204c06`) hanya melihat `sheet_hk_months` untuk `eng` dan `hk`, 0 baris `sheet_dml_sheets`, serta `sheet_sync_state` khusus `eng` dan `hk`.
  - Sesi `trian` melihat keempat gudang (`hk`, `main`, `eng`, `bev`) dan seluruh lembar `sheet_dml_sheets`.

---

## Tambahan 3 Des 2026 (lanjutan): Penutupan Celah RLS 18 Tabel Operasional, Validasi Bulan Masa Depan, dan Propagasi Rollover Masa Tenggang (`0094`)

> [!NOTE]
> **Status 3 Des 2026: Sudah diterapkan atomik ke PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`omuqbpxierdlfjascngz`) atas instruksi eksplisit pemilik.** Ledger `supabase_migrations.schema_migrations` mencatat `version = 20261203000300` (`0094_rls_isolation_future_month_and_rollover`).

### 1. Ringkasan perubahan skema & aplikasi yang diterapkan

- **Migrasi `supabase/migrations/0094_rls_isolation_future_month_and_rollover.sql`**:
  - **Isolasi RLS 18 tabel operasional non-sheet bagi akun `DataSheetsOnly` (`devita`)**: menambahkan helper `_is_data_sheets_only_user` dan `_can_access_operational_data` (fail-closed) pada seluruh policy `division_budgets`, `outlet_targets`, `property_settings`, `room_types`, `social_promo_events`, `tiktok_ads_account_state`, `tiktok_ads_campaigns`, `tiktok_ads_daily`, `wa_bookings`, `whatsapp_chat_counts`, `weekly_meetings`, `weekly_sales_lines`, `weekly_purchase_lines`, `weekly_inventory_items`, `weekly_outlet_items`, `weekly_outlet_metrics`, `weekly_purchase_items`, dan `weekly_purchase_suppliers`, serta penjagaan `FORBIDDEN_OPERATIONAL_ACCESS` pada 6 RPC tulis operasional (`replace_wa_bookings`, `upsert_tiktok_ads_report`, `save_division_budgets`, `save_outlet_targets`, `save_property_settings`, `save_room_types`).
  - **Penghapusan celah eskalasi role `profiles_update_self` & pencabutan izin berlebih**: mencabut seluruh izin `anon` pada tabel/RPC publik, mencabut `TRUNCATE`/`TRIGGER`/`REFERENCES` dari `authenticated`, dan mengunci `profiles`, `properties`, serta `sheet_sync_state` khusus `SELECT` bagi `authenticated` (fungsi login `currentUser()` tetap berjalan penuh bagi seluruh akun termasuk `devita`).
  - **Penolakan bulan masa depan (`FUTURE_MONTH_NOT_ALLOWED`)**: `_assert_stock_period_open` kini menolak bulan di luar bulan kalender berjalan (WIB) untuk seluruh RPC pembukaan/penulisan stok web, selaras dengan validasi `validateStockPeriodNotLocked` di aplikasi.
  - **Propagasi rollover lintas bulan selama masa tenggang 3 hari**: menambah kolom `sheet_hk_items.metadata_locked` dan memperbarui `recalc_web_stock_month`, `open_web_stock_month`, serta `upsert_web_stock_item` agar barang baru (kecuali yang memiliki tombstone `sheet_hk_deleted_items`), perubahan harga (`!price_locked`), dan perubahan nama/satuan (`!metadata_locked`) pada bulan sebelumnya yang masih dalam masa tenggang ikut terpropagasi ke bulan web berikutnya beserta penghitungan ulang `stock_value` dan `sheet_hk_months.total_value`.
- **Perbaikan lapisan aplikasi**:
  - `src/app/(app)/data-sheets/page.tsx`: menyaring `states` (`sheet_sync_state`) hanya ke tab berizin sebelum diteruskan ke `SheetsDashboardTabs` (menutup kebocoran status/statistik lintas gudang `main`/`bev`/`dml` ke payload RSC `devita`), mengetatkan `allowedTabs` secara fail-closed, dan menyembunyikan `<SyncButton />` bagi pengguna tanpa hak edit.
  - `src/lib/actions/hk-stock.ts`, `src/lib/actions/sheets.ts`, `src/app/(app)/data-sheets/hk-daily-input.tsx`: membatasi `pullStoreSheetAndRefreshOpening` ("Tarik Final Bulan Lalu") dan `syncSheetsNow` ("Tarik Data Sekarang") khusus editor (`trian`, `demon`, `farras`), serta menutup akses UI & action untuk bulan masa depan.
  - `src/lib/auth/capabilities.ts`, `src/app/(app)/data-sheets/auto-open-web-months.tsx`, `src/lib/sheets/hk-web-input.ts`: mengganti lookup `SCOPED_DATA_SHEET_TABS` menjadi `Map` (aman dari prototype pollution), menyelaraskan fallback `process.env`, mencegah spinner abadi saat gudang berdaftar bulan kosong, dan menstabilkan efek `AutoOpenWebMonths` terhadap re-render array/router baru.

### 2. Bukti verifikasi pasca-rollout lokal & produksi

- **Lokal (`127.0.0.1:55432`, transaksi uji `BEGIN ... ROLLBACK`)**: lulus 100% uji RLS 18 tabel & RPC (`devita` 0 baris + `FORBIDDEN_OPERATIONAL_ACCESS` + tolak `UPDATE profiles`), tolak bulan masa depan `2027-01-01`, serta uji propagasi rollover barang baru, harga tak terkunci, kunci parsial `price_locked`, dan tombstone `sheet_hk_deleted_items`.
- **Produksi (`omuqbpxierdlfjascngz`, transaksi `BEGIN TRANSACTION READ ONLY ... ROLLBACK`)**: `PROD_0094_READONLY_VERIFICATION_PASSED_100_PERCENT` — ledger `20261203000300` tercatat, 0 izin tabel untuk `anon`, 0 izin `TRUNCATE`/`TRIGGER`/`REFERENCES` untuk `authenticated`, 10 tabel baca-saja (`profiles`, `properties`, 8 tabel `sheet_*`) hanya berizin `SELECT` bagi `authenticated`, sesi `devita` melihat 0 baris pada seluruh 18 tabel operasional dan hanya `eng,hk` pada `sheet_hk_months`/`sheet_sync_state`, sementara sesi `trian` membaca seluruh 4 gudang, `sheet_dml_sheets`, dan tabel/RPC operasional secara normal.

---

## Tambahan 3 Des 2026 (audit lanjutan): Penguatan Numerik RPC, Kode Unik Lintas Bulan, & Stabilitas UI (`0095`)

> [!NOTE]
> **Status 3 Des 2026: Sudah diterapkan atomik ke PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`omuqbpxierdlfjascngz`).** Ledger `supabase_migrations.schema_migrations` mencatat `version = 20261203000400` (`0095_stock_rpc_hardening_and_code_uniqueness`). Sandi akun `devita` (`aca5b36b-fb5b-4475-b5cf-8ce214204c06`) telah disetel sesuai arahan pemilik via Supabase Auth Admin API tanpa menyimpan kredensial di repositori.

### 1. Ringkasan perbaikan yang diterapkan

- **Migrasi `supabase/migrations/0095_stock_rpc_hardening_and_code_uniqueness.sql`**:
  - Menambahkan helper `public._is_finite_non_negative(numeric)` dan menegakkannya pada `upsert_web_stock_item`, `record_web_stock_movements`, `update_web_stock_movement`, serta `upsert_web_dml_line` untuk menolak nilai `NaN`/`Infinity` yang sebelumnya lolos pemeriksaan `< 0` di PostgreSQL dan meracuni `stock_akhir`/`total_value`/`total_request`.
  - Memperbarui `public._generate_unique_web_item_code` agar memeriksa keunikan kode pada `period_month >= p_period_month` di `sheet_hk_items` maupun `sheet_hk_deleted_items`, mencegah tabrakan kode otomatis lintas bulan selama masa tenggang 3 hari yang sebelumnya membuat barang baru gagal ikut rollover ke bulan berikutnya.
  - Mencabut hak `EXECUTE` tersisa pada fungsi trigger `public.handle_new_auth_user()` dari `public`, `anon`, dan `authenticated`, serta menegaskan pencabutan `anon` pada `public.dbar_parts` dan `public.wa_booking_nights`.
- **Perbaikan lapisan aplikasi & UI**:
  - `src/app/(app)/data-sheets/auto-open-web-months.tsx`: mereset `triggeredKeyRef` pada cleanup bila panggilan belum tuntas (mencegah spinner abadi pada siklus React Strict Mode mount -> cleanup -> remount) dan menambahkan penanganan galat jaringan (`try/catch`) pada efek otomatis maupun `handleRetry`.
  - `src/app/(app)/data-sheets/hk-daily-input.tsx`: menyaring `isFutureMonth` dari `firstWebMonth` agar tombol `"Pindah ke <Bulan Berjalan>"` selalu tampil menuju bulan aktif terbuka, serta memperbaiki teks deskripsi kartu gudang kosong (`months = []`).
  - `src/app/(app)/pengaturan/knowledge-graph-nav-action.ts`: menambahkan penjagaan lapis kedua `isDataSheetsOnlyUser(me.username)`.
  - `src/lib/sheets/hk-web-input.ts`, `src/lib/actions/hk-stock.ts`, `src/lib/actions/dml-web.ts`, `src/app/(app)/data-sheets/dml-section.tsx`: mengekspor `isValidIsoDate` untuk menolak tanggal kalender mustahil (seperti `2026-02-30` atau `2026-11-31`) sebelum memanggil RPC, menghapus label bulan statis pada pesan tarik sheet, serta menyesuaikan pesan kosong DML bagi non-editor.

### 2. Bukti verifikasi pasca-rollout lokal & produksi

- **Lokal (`127.0.0.1:55432`, transaksi `BEGIN ... ROLLBACK`)**: `ALL_0095_POSTGRES_VERIFICATION_TESTS_PASSED_100_PERCENT` (tolak `NaN`/`Infinity` pada 4 RPC stok & DML, bebas tabrakan kode otomatis lintas bulan & tombstone, rollover penuh, dan 0 fungsi non-pgcrypto berhak `anon`).
- **Produksi (`omuqbpxierdlfjascngz`, verifikasi langsung JWT login nyata akun `devita`)**: `ALL_LIVE_PROD_POSTGREST_DEVITA_CHECKS_PASSED_100_PERCENT` (login nyata berhasil, 20 tabel non-HK/Eng mengembalikan 0 baris, `sheet_hk_months` & `sheet_sync_state` khusus `eng,hk`, `UPDATE profiles` ditolak, serta 7 serangan RPC termasuk `NaN`, bulan masa depan `2027-01-01`, gudang `main`, DML, dan operasional ditolak bersih di PostgREST).




---

## Tambahan 4 Des 2026: Audit Daily Inventory (`0096`) dan Penjagaan Nilai Rupiah Stok Minus (`0097`)

> [!NOTE]
> **Status 4 Des 2026 (SELESAI — migrasi penuh ke `sanghyanganyerresort` / `fckrcmjcnfzqmyhdstwm`):**
> - Migrasi `0096_daily_inventory_outlet_stores.sql` (`20261203000500`) dan `0097_negative_stock_value_guard.sql` (`20261204000100`) telah diterapkan dan diverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) serta Supabase produksi baru (`fckrcmjcnfzqmyhdstwm`, `ap-southeast-1`). Hasil verifikasi pasca-`0097`: `0` baris `stock_value < 0` pada bulan web, `kitchen` Des 2026 positif (`23.964.899,229`), `eng` Des 2026 utuh (`61.849.174,8`).
> - Seluruh layanan produksi telah bermigrasi ke akun `sanghyanganyerresort`:
>   - **GitHub**: repositori publik `https://github.com/sanghyanganyerresort/sanghyang-analytics` (cabang bawaan `main`, 16 GitHub Actions Secrets + 2 Variables `PRIMARY_MODEL`/`PRIMARY_THINKING_LEVEL`; uji nyata `weekly-forecast-train.yml` run `#47306450560` lulus `success`).
>   - **Supabase**: organisasi `Sanghyang Resort Anyer` (`iuezdfyozzwxulvnbqzk`), proyek `sanghyang-analytics` (ref `fckrcmjcnfzqmyhdstwm`, `ap-southeast-1`, pooler `aws-0-ap-southeast-1.pooler.supabase.com`, 46/46 tabel ber-RLS aktif, paritas grant 0 selisih, 6 akun aktif + hash sandi identik tanpa `lie011009@gmail.com`, trigger `on_auth_user_created` aktif, bucket privat `source-files` terisi artefak model forecast `revenue-forecast-model.json`).
>   - **Vercel & Domain**: tim `sanghyanganyerresort`, proyek `prj_NM1dPtk7Pqjl2RJrjoclhYrfn0ZA` (Node.js `24.x`, region `sin1`, Fluid Compute aktif, 35 variabel lingkungan termasuk `GOOGLE_SHEET_FNB_ID` dan `NEXT_PUBLIC_APP_URL=https://analytics.sanghyang.com`, cron `/api/cron/sync-sheets` Senin 01:00 WIB aktif). Domain `analytics.sanghyang.com` sudah dipindahkan melalui Zone Editor cPanel (`TXT _vercel` baru dan `CNAME cname.vercel-dns.com`), berstatus `Valid Configuration` dengan TLS Let's Encrypt aktif dan `GET https://analytics.sanghyang.com/api/health/ready` mengembalikan `HTTP/2 200`.
>   - **Cadangan dingin**: proyek Supabase lama (`omuqbpxierdlfjascngz`) disimpan sebagai cadangan dingin dan tidak lagi menjadi target produksi.

### 1. Ringkasan perbaikan audit

- **Migrasi `supabase/migrations/0097_negative_stock_value_guard.sql`**:
  - Memperbarui `public.recalc_web_stock_month` dan `public.open_web_stock_month` agar `stock_value` bernilai `NULL` bila `stock_akhir < 0` atau `average_price < 0` (selaras dengan aturan `outlet-sheets.ts` agar baris stok minus seperti Minyak Goreng `-3360,86` atau Tequila `-1` tidak menyuntikkan nilai rupiah negatif ke bulan web Desember maupun `sheet_hk_months.total_value`).
  - Membersihkan baris bulan mode `web` yang sudah terlanjur memiliki `stock_value < 0` dan menghitung ulang `sheet_hk_months.total_value` secara idempoten.
- **Lapisan aplikasi (`sync.ts`, `outlet-sheets.ts`, `store-sheets.ts`, `hk-parser.ts`, `source.ts`, `data-sheets/*`, `internal-signals.ts`, `purchase-inventory-signals.ts`)**:
  - Menjangkarkan tab Google Sheets tak bertanggal (SG Beverage, Bistro, Bar, DBC, LH, Main/Eng) ke bulan arsip sebelum mode web, mencegah duplikasi bulan Desember/Januari dari tab tak tersentuh (verifikasi identitas hash `parseStoreForSync` + `guardFarFuture`), menjaga tab outlet kosong tak bertanggal (`BISTRO-2026- bistro`) selalu terbaca sebagai bulan sebelumnya di seluruh tanggal kalender 1–31 (termasuk 28–31 Des dan 28 Feb) agar tidak mengunci bulan berjalan, membaca seluruh tab LH bernama bulan di `parseBeverageStore` (terurut kronologis dengan penjagaan duplikat bulan dan `undated = false` hanya bila seluruh tab LH bernama bulan valid), serta mencegah penghapusan arsip bulan lalu atau penguncian bulan berjalan.
  - Menyaring kolom tanggal lintas bulan di `outlet-sheets.ts`, mensyaratkan mayoritas kolom bertanggal di `majorityDatedMonth`, menyaring baris subheader `barLayout` agar barang pertama tidak tertelan pada layout 1-subheader, memecah multi-lokasi web (`&`) pada `outletDestinationShares`, menjaga konsistensi larangan harga/stok minus di `hk-parser.ts`, `usageByLocation`, `Summary.topItems`, dan `purchase-inventory-signals.ts`, serta menghindari unduh ulang workbook gagal berulang kali dalam satu siklus sinkronisasi.
  - Menjaga `view`, sinkronisasi URL `?part=`, reset halaman & pembersihan permanen konfirmasi stok minus (`pendingNegativeConfirm`) saat berpindah bagian `partScope` maupun mengganti tanggal input, menempelkan banner konfirmasi stok minus ke dalam bilah bawah `sticky bottom-0` agar selalu terlihat pada tabel panjang non-fullscreen, penanda draf di bagian Main Store lain, penutupan `Escape` terpisah untuk `Lainnya` vs Layar Penuh, memperbaiki sticky header tabel layar penuh, mencegah pemotongan menu `Lainnya`/popover di ponsel (termasuk `max-h-[75vh] max-sm:max-h-[min(75dvh,calc(100dvh-6.5rem))] overflow-y-auto` serta pembersihan hasil lama saat galat di `SyncButton`), serta menyaring seluruh kueri `internal-signals.ts` (termasuk `invBoundsRow` `max(movement_date)`) khusus ke 4 gudang departemen dan memastikan `invEnd` memakai `maxMovDay` di dalam `activeMonth` (tidak tertimpa `asOfDay` mentah lintas bulan).

### 2. Langkah penerapan ke produksi (dijalankan pemilik)

1. Tambahkan variabel `GOOGLE_SHEET_FNB_ID` di pengaturan proyek Vercel (Production & Preview) dan di berkas `.env.local` / `.env.development.local` bila ingin menarik tab Kitchen/SG/Bistro dari lokal.
2. Terapkan `supabase/migrations/0097_negative_stock_value_guard.sql` lewat `apply_migration` Supabase dengan nama `0097_negative_stock_value_guard`.
3. Verifikasi pasca-rollout di produksi (baca-saja):
   ```sql
   SELECT store, period_month, item_code, stock_akhir, average_price, stock_value
   FROM public.sheet_hk_items
   WHERE (stock_akhir < 0 OR average_price < 0 OR stock_value < 0)
     AND stock_value IS NOT NULL;
   -- Kriteria lulus: 0 baris untuk seluruh bulan mode web.
   ```

## Engineering: WO, MR, RAB, SPK, BAPP (5 Des 2026)

Rancangan: `docs/plans/specs/2026-12-05-engineering-wo-rab.md`.

1. Terapkan `supabase/migrations/0098_engineering_work_orders.sql` (hanya menambah tabel `eng_*`, fungsi `eng_*` / `_eng_*`, dan bucket privat `engineering-files`; tabel lama tidak diubah). Hak awal: `demon` buat WO, `devita` Engineering, `farras` penuh; admin selalu penuh.
2. Verifikasi baca-saja:
   ```sql
   select username, can_create_wo, can_engineer, can_view from public.eng_user_access order by username;
   select count(*) from public.eng_jobs; -- 0 sebelum dipakai
   select id, public from storage.buckets where id = 'engineering-files'; -- public = false
   ```
3. Terapkan `supabase/migrations/0100_engineering_photo_and_date_guards.sql` (pengetatan hasil tinjauan keamanan: jalur
   foto, tanggal MR, lama menunggu dari waktu server). 0098, 0099, dan 0100 terpasang 5 Des 2026 (0100 tercatat 20261205000300).
4. Kode aplikasi (menu Engineering, halaman `/engineering`, cetak `/cetak/engineering/...`, Pengaturan → Hak akses Engineering) baru di-push setelah pemilik mencoba di localhost.
5. Terapkan `supabase/migrations/0101_engineering_bapp_lines_pph23.sql` (BAPP mengikuti formulir kertas: tabel
   `eng_bapp_lines`, centang PPh 23, nama dan jabatan tiga penanda tangan). Terpasang 5 Des 2026 atas izin pemilik,
   tercatat 20261205000400, setelah diuji dalam transaksi yang dibatalkan. Saat itu `eng_bapp` masih 0 baris.
6. **Sudah terpasang di produksi (7 Des 2026, atas instruksi eksplisit pemilik):** `supabase/migrations/0102_engineering_logic_fixes.sql`
   diterapkan atomik bersama penerapan ulang `supabase/migrations/0104_readonly_gm_owner_rls.sql` dalam satu transaksi pada Supabase
   produksi (`fckrcmjcnfzqmyhdstwm`) dan dicatat pada `supabase_migrations.schema_migrations` (`20261205000500` untuk `0102_engineering_logic_fixes`
   dan `20261206000200` untuk `0104_readonly_gm_owner_rls`). Penerapan ulang `0104` di transaksi yang sama mencegah fungsi `eng_set_user_access`
   versi pra-`0104` di dalam `0102` menimpa guard `_is_readonly_user` dan `search_path = ''`. Isinya:
   - Penegakan OCC ketat (`p_version >= 1` wajib) pada 6 RPC berversi;
   - Pencegahan stok minus pada `eng_use_stock` (kunci advisory gudang, pembukaan otomatis bulan web, penggabungan item ganda, dan pemeriksaan `stock_akhir >= total_qty`);
   - Larangan menerbitkan SPK pada tahap `masuk` atau `menunggu_acc_mr`, transisi langsung WO `diterima` menjadi `dikerjakan` saat SPK terbit, larangan mengubah pekerjaan ber-SPK kembali ke `sendiri` (`SPK_EXISTS`), serta jalur pembatalan pilihan vendor ke `sendiri` sebelum SPK terbit agar tidak buntu;
   - Validasi kronologi tanggal SPK dan BAPP terhadap `job_date`, `spk_date`, dan `mr_date` (`BAPP_BEFORE_MR`), bilangan bulat `workDays` (1..365) / `paymentDays` (0..365) anti-overflow, `volume > 0` dan departemen opsional pada RAB, `pph23` hanya aktif bila total BAPP > 0, serta normalisasi `can_view` pada `eng_set_user_access`.
   Diverifikasi di PostgreSQL lokal (`127.0.0.1:55432`) maupun produksi dalam transaksi `BEGIN ... ROLLBACK` (lihat bagian 7 Des 2026 di bawah).

---

## Tambahan 6 Des 2026: Aliran Otomatis VHP Cloud Read-Only (`0103`) & Pembaruan Knowledge Graph

> [!NOTE]
> **Status 6 Des 2026 (SELESAI — aktif 24/7 di produksi `analytics.sanghyang.com` / Supabase `fckrcmjcnfzqmyhdstwm`):**
> - Migrasi `0103_vhp_cloud_sync_state.sql` telah diterapkan atomik ke produksi (`supabase_migrations.schema_migrations` mencatat `version = 20261206000100`, `name = 0103_vhp_cloud_sync_state`; RLS aktif, 1 policy baca operasional, `anon` 0 hak akses).
> - Biner runtime proprietary `o4glrt.jar` (515 KB) dan `messages.jar` (2.431 KB) terunggah ke Private Supabase Storage (`source-files/vhp-runtime/`; akses publik ditolak HTTP `400`, akses `service_role` lulus HTTP `200`).
> - Seluruh 6 GitHub Actions Secrets VHP Cloud (`VHP_CLOUD_USERNAME`, `VHP_CLOUD_PASSWORD`, `VHP_CLOUD_HOST`, `VHP_CLOUD_PORT`, `CRON_SECRET`, `VHP_VERCEL_INGEST_URL`; total 22 secrets) telah terpasang di `sanghyanganyerresort/sanghyang-analytics`.
> - Perbaikan rekonsiliasi koreksi backdated F/O Journal terhadap `umsatz` harian (`read-umsatzbl.p`, commit `1dd4215`) memastikan rekonsiliasi 100,00% 0 selisih rupiah terhadap F/O Turnover.
> - Uji produksi penuh di runner cloud GitHub Actions (tanpa laptop):
>   - **Backfill `2026-11-01` s.d. `2026-12-05`** (run `#47592241971`, `conclusion: success`, 0 peringatan):
>     - Jan–Okt 2026 (`weekly_sales_lines` & `weekly_purchase_lines`) utuh 100% tidak tersentuh.
>     - Nov 1–30, 2026: Revenue = `Rp 1.010.856.863` (selisih `0` terhadap ekspor manual; seluruh 8 outlet & hari sampel 2/7/14/28/30 Nov identik 100%), Pembelian = `Rp 332.811.460,72` (884 baris RCV To GL per 6 Des 2026: 23/28 hari identik dengan ekspor 3 Des `Rp 327.206.182`, 5 hari memuat penghapusan duplikat 10 Nov & posting CC Corporate susulan pasca 3 Des oleh Accounting di VHP).
>     - Des 1–5, 2026: Revenue = `Rp 221.636.817` (1.158 baris; 5 Des = `Rp 117.368.456`), Pembelian manual 1–2 Des (`Rp 29.141.414`, 98 baris) terlindungi utuh menunggu posting RCV To GL `jtype=6` Desember.
>   - **Smart-Pulse Live Mode** (run `#47592963550`, `conclusion: success`, selesai dalam `17,15 detik`): OCC `version 2 -> 3`, stream `occupancy` (`53/61` kamar tidur in-house, `54` reservasi mendatang, `pii_masked: true`) & `receiving` aktif tanpa menulis ulang `weekly_sales_lines`.
>   - **Audit & Hardening 1:1 Segmen/Kamar + Anti-Duplikasi Meeting + Tenggang Awal Bulan** (commit `72b8442`):
>     - Enrich segmen F/O Journal kini membaca `reservation.segmentcode` lewat `read-reservationbl.p` (memperbaiki 11 bill Nov & 6 bill Des yang sebelumnya keliru karena memakai `bill.segmentcode` usang, termasuk menghilangkan segmen keliru `FIT-GOVERNMENT` pada Des 1–5).
>     - Koreksi backdated F/O Journal (`sysdate > bill-datum`) kini memulihkan baris asli (`room_no`, `bill_no`, `qty`, `segment`) lewat `read-bill-linebl.p` (contoh: `2026-11-02` Room `101` Bill `78969` `FIT-CORP` `-700.000` qty `-1`), menghasilkan **0 selisih segmen** (6 segmen) dan **0 selisih kamar** (55 kamar) terhadap ekspor manual F/O Journal 1–24 Nov 2026 langsung pada DB produksi.
>     - `ingest.ts` kini membersihkan baris `weekly_meetings` VHP Cloud periode lebih pendek pada bulan yang sama (menjaga 1 baris per bulan tanpa menyentuh unggahan manual), membersihkan baris pembelian hantu yang dibatalkan di GL, dan melestarikan `last_backfill` saat smart-pulse berjalan.
>     - Worker `vhp-cloud-sync-worker.py` menambahkan masa tenggang awal bulan (hari 1–7) untuk memeriksa ulang RCV To GL bulan lalu tiap 6 jam serta meneruskan `expected_version` berantai lintas potongan bulan.
>     - Backfill ulang produksi pasca-hardening: run `#47597796522` (`completed success`, `584,39 detik`, 0 peringatan, `version = 6`), diikuti smart-pulse run `#47599216368` (`completed success`, `18,47 detik`, `version = 7`, `last_backfill` tetap terjaga) dan cron terjadwal `#47596455083` (`completed success`).
> - Verifikasi dasbor & Knowledge Graph produksi: `GET https://analytics.sanghyang.com/api/ingest/vhp-cloud` -> HTTP `200` (`status: ok`, `Cache-Control: no-store`, unauth HTTP `401`), `dataBanner(reminders)` = `null` (spanduk peringatan kuning hilang), simpul `operasional:vhp-cloud-live` & grounding AI aktif (`86,9%` format koma Indonesia, segmen tamu Des `FIT 13,6%, walk-in 26,2%, OTA 47,6%, korporat 12,6%, lainnya 0%`, `0` teks usang `"Untuk Direksi"`, `0` nama mesin AI, dan `0` kebocoran nominal rupiah).
> - Catatan terpisah (status 6 Des 2026): migrasi `0102_engineering_logic_fixes.sql` saat itu belum diterapkan di produksi (sudah diterapkan atomik bersama `0104` pada 7 Des 2026; lihat bagian 7 Des 2026 di bawah).

### 1. Ringkasan perubahan

- **Migrasi `supabase/migrations/0103_vhp_cloud_sync_state.sql`**: menambah tabel `public.vhp_cloud_sync_state` (ber-RLS, OCC `version`, provenans `vhp_cloud_readonly`, bebas PII) dan indeks `idx_weekly_meetings_prop_period` pada `public.weekly_meetings`. Tidak mengubah atau menghapus data historis manual Jan–Okt 2026 maupun pembelian awal Desember yang belum ditransfer ke GL.
- **Endpoint Ingest Vercel (`/api/ingest/vhp-cloud`)**: `POST` & `GET` terautentikasi `Authorization: Bearer <VHP_INGEST_SECRET | CRON_SECRET>` (waktu-konstan `timingSafeEqual`), header `Cache-Control: no-store`, validasi ketat Zod (mewajibkan `readonly_enforced: true` dan `pii_masked: true` pada `occupancy`/`finance`), OCC `expected_version` -> `409 Conflict`, idempoten (aman dijalankan ulang tanpa duplikasi baris), serta invalidasi cache tag (`INVALIDATION_GROUPS.forVhpMutation`), memo AI grounding Knowledge Graph, dan `revalidatePath`.
- **Worker Headless & Cloud Runner 24/7**:
  - `scripts/ops/vhp-cloud-sync-worker.py` (mode headless murni, 100% read-only via `vhp-linux/`, retry terbatas khusus gangguan transportasi/sesi sementara AppServer OpenEdge).
  - `.github/workflows/vhp-cloud-stream.yml` (`*/15 * * * *` + `workflow_dispatch`): berjalan 24/7 di runner Ubuntu GitHub Actions (gratis untuk repo publik) tanpa ketergantungan laptop menyala, menarik biner proprietary `o4glrt.jar` & `messages.jar` dari Private Supabase Storage (`source-files/vhp-runtime/`).
  - Templat opsional `systemd` (`vhp-linux/systemd/vhp-cloud-sync.service`, `vhp-cloud-sync.timer`, `vhp-cloud-watch.service`).
- **Dasbor & Knowledge Graph**:
  - `src/lib/dashboard/data-status.ts` & `src/lib/dashboard/dashboard-data.ts`: menonaktifkan banner peringatan kuning unggah manual saat aliran otomatis VHP Cloud aktif dan sehat.
  - `src/lib/knowledge-graph/` & `src/components/knowledge-graph/app-routes.ts`: mengganti label usang `Untuk Direksi` menjadi `Evaluasi Harga` (`/marketing?bagian=insight-pasar&lihat=harga`), memperbarui tautan modul (`/laporan-resort`, `/marketing?bagian=insight-pasar&lihat=kompetitor`, `/marketing?bagian=media-sosial`), serta menambahkan simpul `operasional:vhp-cloud-live` & status aliran okupansi real-time (bebas rupiah & bebas PII) ke grounding AI.

### 2. Langkah penerapan ke produksi (dijalankan pemilik)

1. **Terapkan migrasi `0103_vhp_cloud_sync_state.sql`** ke Supabase produksi (`fckrcmjcnfzqmyhdstwm`) melalui `apply_migration` dengan nama `0103_vhp_cloud_sync_state`.
2. **Unggah biner proprietary Progress OpenEdge (sekali saja)** ke Private Supabase Storage (`source-files/vhp-runtime/`):
   ```bash
   node --env-file=.env.local scripts/ops/upload-vhp-runtime-to-storage.mjs
   ```
3. **Konfigurasi variabel lingkungan Vercel** (Production & Preview):
   - `VHP_INGEST_SECRET` (opsional jika ingin token terpisah; bila kosong otomatis memakai `CRON_SECRET` yang sudah terpasang).
   - Pastikan `SHEETS_PROPERTY_ID` sudah terisi (`2e439433-e59f-4e56-93eb-32f6ee129bf1`).
4. **Konfigurasi GitHub Actions Secrets** pada repo `sanghyanganyerresort/sanghyang-analytics`:
   - `VHP_CLOUD_USERNAME`, `VHP_CLOUD_PASSWORD`
   - `VHP_CLOUD_HOST` (`54.151.254.231`), `VHP_CLOUD_PORT` (`3101`)
   - `VHP_INGEST_SECRET` (atau pastikan `CRON_SECRET` sudah sama dengan Vercel)
   - `VHP_VERCEL_INGEST_URL` (`https://analytics.sanghyang.com/api/ingest/vhp-cloud`)
   - Pastikan secret Supabase (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`, `SHEETS_PROPERTY_ID`) sudah terpasang.
5. **Jalankan backfill pertama kali lewat `workflow_dispatch`** pada workflow `VHP Cloud Live Stream (Read-Only)` dengan input `date_from=2026-11-01`, `date_to=` (kosong), `chunk_by_month=true`, `force_full=true` (data historis Jan–Okt 2026 tidak tersentuh).
6. **Verifikasi pasca-rollout (baca-saja)**:
   ```sql
   SELECT stream, status, business_date, period_start, period_end, version, last_synced_at
   FROM public.vhp_cloud_sync_state
   ORDER BY stream;

   -- Pastikan data historis Jan-Okt 2026 utuh 100%
   SELECT to_char(sale_date, 'YYYY-MM') AS ym, count(*) AS rows
   FROM public.weekly_sales_lines
   WHERE sale_date < '2026-11-01'
   GROUP BY 1 ORDER BY 1;
   ```
   Dan periksa `GET https://analytics.sanghyang.com/api/ingest/vhp-cloud` dengan Bearer token (`HTTP 200`, `status: "ok"`).

---

## Tambahan 6 Des 2026 (Lanjutan): Penghapusan `/upload-mingguan` & Penguatan Transparansi Pembelian VHP Cloud

Atas keputusan pemilik (6 Des 2026) setelah aliran VHP Cloud read-only terbukti 0 selisih terhadap patokan November 2026 (`Rp 1.010.856.863` revenue, `Rp 332.811.461` pembelian, seluruh outlet, segmen, dan 55 kamar):

- **Penghapusan rute dan aksi unggah manual**:
  - Menghapus total rute `src/app/(app)/upload-mingguan/` beserta item navigasi sidebar (`Upload Data`), tombol `Upload baru` di Dasbor & Riwayat, tautan `/upload-mingguan` di `DataBanner`, `NotificationBell` (`needs.ts`), dan tab `Purchase`.
  - Menghapus Server Actions unggah manual mati (`saveWeeklyMeeting`, `previewWeeklyUpload`) dari `src/lib/actions/weekly-meeting.ts` sambil mempertahankan seluruh fungsi baca (`listWeeklyMeetings`, `getWeeklyMeetingData`, `getPresentationData`) serta `deleteWeeklyMeeting` (OCC + invalidasi `forVhpMutation`).
  - Memperbarui salinan antarmuka agar mencerminkan aliran otomatis VHP Cloud tanpa tautan mati.
- **Transparansi celah Pembelian & kuantitas RCV To GL**:
  - `src/lib/vhp-cloud/status.ts`, `src/lib/dashboard/data-status.ts`, `src/lib/dashboard/dashboard-data.ts`, `src/components/dashboard/skeuo-dashboard.tsx`: menampilkan catatan jujur ketika `receivingInventoryRows = 0` (Accounting belum menjalankan Transfer Receiving to GL di VHP untuk bulan berjalan).
  - `src/lib/resort/resort-data.ts`, `src/lib/resort/resort-report.ts`: mengosongkan total pembelian dan rasio pada `/laporan-resort` bila cakupan pembelian belum lengkap sampai akhir periode agar tidak membandingkan periode parsial dengan periode penuh.
  - `src/lib/dashboard/range-data.ts`, `src/lib/dashboard/range-report.ts`, `src/lib/dashboard/purchase-groups.ts`, `src/components/dashboard/purchase-charts.tsx`, `src/app/api/export-meeting/route.ts`: menyembunyikan kuantitas fisik palsu (`qty = 1` dokumen jurnal) untuk baris pembelian dari VHP Cloud RCV To GL sambil menjaga nilai rupiah, divisi, dan supplier tetap akurat.
- **Tanpa migrasi DB dan nol mutasi data**: seluruh data patokan November 2026, historis Jan–Okt 2026, serta Des 2026 di Supabase produksi tetap utuh tidak tersentuh.
- **Penguatan verifikasi lanjutan (6 Des 2026)**:
  - **Cakupan RCV To GL parsial aktual**: `src/lib/vhp-cloud/ingest.ts` menyimpan `min_receive_date` dan `max_receive_date` pada summary `receiving` serta memberi nama `purchase_filename` mengikuti `max_receive_date` aktual (bukan ujung jendela kueri `periodEnd`). `src/lib/vhp-cloud/status.ts` (`resolveReceivingDateTo`) dan `src/lib/dashboard/data-status.ts` (`uploadCoverage` + `dataReminders`) kini selalu mendeteksi celah tanggal RCV To GL parsial dan meneruskannya ke banner, notifikasi, tab Purchase, `/laporan-resort`, dan laporan cetak (`report-sheet.tsx`).
  - **Zero Fallback cakupan pembelian `/laporan-resort`**: `src/lib/resort/resort-data.ts` + `resolveSidePurchaseCoverage` tidak lagi menyamarkan galat baca cakupan sebagai `[]` maupun menampilkan `Rp 0` palsu saat cakupan kosong.
  - **Penguncian bulan tutup buku pasca hari ke-5**: `scripts/ops/vhp-cloud-sync-worker.py` menyelaraskan masa tenggang `receiving` bulan lalu ke `LAST_MONTH_GRACE_DAYS = 5` (memeriksa `max(resolved_to, business_date)`), sehingga patokan November 2026 (`Rp 1.010.856.863` revenue, `Rp 332.811.461` pembelian) langsung terkunci dari pembaruan otomatis pasca 5 Des.
  - **Pembersihan sisa salinan unggah manual**: menghapus teks fallback `ekspor ulang dari tgl 1`, `tarik ulang besok`, `belum diimport`, dan header tabel `Isi upload` (`src/app/(app)/riwayat/meetings-table.tsx`), serta memperbarui `AGENTS.md`.

---

## Tambahan 6 Des 2026 (Efisiensi Kuota Gratis): Konsolidasi Jadwal Malam VHP Cloud + Cache JAR + Invalidasi Bedah

Atas arahan pemilik untuk menjaga pemakaian bulanan tetap jauh di bawah kuota gratis Supabase Free (5 GB Uncached Egress) dan Vercel Hobby (1 juta invocations, 4 jam Active CPU):

- **Konsolidasi jadwal cron (pemangkasan ~96,9% frekuensi run)**:
  - Menghapus `schedule: cron "*/15 * * * *"` dari `.github/workflows/vhp-cloud-stream.yml` sehingga berkas tersebut khusus pemicu manual `workflow_dispatch` (backfill rentang tanggal, `force_full`, `dry_run`).
  - Menambahkan job `vhp-cloud-sync` ke `.github/workflows/nightly-market-scrape.yml` (`cron: "23 15 * * *"` = 22:23 WIB, aktual berjalan ~23:23–02:20 WIB mengikuti antrean GitHub Actions) dengan izin minimal `contents: read`, `timeout-minutes: 20`, dan `concurrency: group: vhp-cloud-stream` agar tidak bertabrakan OCC dengan pemicu manual.
- **Cache biner OpenEdge & ketahanan jaringan**:
  - Memasang `actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9` (`v6.1.0`, kunci bersama `vhp-openedge-jars-v1-${{ runner.os }}`) pada kedua workflow sehingga `o4glrt.jar` + `messages.jar` (~3,02 MB) hanya diunduh dari Private Supabase Storage saat cache miss, diikuti `curl --connect-timeout 15 --max-time 60 --retry 2 --retry-delay 2` dan verifikasi `test -s` + `jar tf`.
- **Invalidasi cache bedah & idempotensi sejati**:
  - `src/lib/vhp-cloud/ingest.ts`: mendeteksi `isNoOp` berdasarkan perbandingan perubahan tabel operasional (`meetingId`) dan perubahan nyata ringkasan aktif `vhp_cloud_sync_state` (termasuk `smart-pulse` identik pasca full sync serta backfill historis yang hanya mencatat `last_backfill`).
  - `src/lib/cache/tags.ts`, `src/lib/vhp-cloud/status.ts`, `src/app/api/ingest/vhp-cloud/route.ts`: melewati seluruh invalidasi saat `dryRun` / `idempotentHit`, dan hanya menginvalidasi 2 tag bedah (`vhpSyncState` + `knowledgeGraph`) saat mutasi non-operasional (`meetingId === null`) tanpa membongkar cache berat kueri `weekly_*`.
- **Kebersihan log repo publik**:
  - `scripts/ops/vhp-cloud-sync-worker.py`: mengganti pencetakan nominal rupiah (`fo_mtd_gross`/`fo_day_gross`) pada stdout ringkasan dengan jumlah departemen (`fo_departments`) agar omset tidak tampil di log publik GitHub Actions.
- **Verifikasi pemilik pasca commit & push ke `main`**:
  1. Jalankan 1x `workflow_dispatch` pada `VHP Cloud Manual Sync & Backfill (Read-Only)` untuk mengisi cache `vhp-openedge-jars-v1-Linux` (cache miss pertama ~3,02 MB, langkah `Verify OpenEdge runtime JARs` hijau).
  2. Jalankan uji kedua (atau amati jadwal malam `Nightly market data scrape`) dan pastikan langkah `Download OpenEdge runtime JARs from Private Supabase Storage` berstatus `skipped` (`cache-hit: true`, 0 byte egress Supabase Storage).

---

## Tambahan 6 Des 2026: Akun Baca-Saja (`GM` dan `Owner`) & Migrasi `0104_readonly_gm_owner_rls.sql`

> [!NOTE]
> **Status (aktif di produksi `analytics.sanghyang.com` / Supabase `fckrcmjcnfzqmyhdstwm`):** migrasi `0104_readonly_gm_owner_rls.sql` sudah terpasang, diterapkan ulang atomik pasca `0102` pada 7 Des 2026, dan tercatat pada `supabase_migrations.schema_migrations` (`20261206000200`); akun `gm` dan `owner` aktif serta terverifikasi read-only di lapisan edge Next.js, PostgREST, dan Storage (lihat bagian 7 Des 2026 di bawah).

Atas permintaan pemilik untuk menyediakan akun `GM` (`gm@sanghyang-analytics.local`) dan `Owner` (`owner@sanghyang-analytics.local`) dengan akses **semua tab kecuali Pengaturan** dalam mode **read-only total** (tanpa kemampuan mengubah data):

- **Pertahanan berlapis (5 lapisan)**:
  1. **RBAC & Proxy**: `src/lib/auth/capabilities.ts` (`DEFAULT_READ_ONLY_USERNAMES = ["gm", "owner"]`, override via `READ_ONLY_USERNAMES`), `src/lib/auth/rbac.ts` (`marketingMutationAccess`, `fullMarketingMutationAccess`), dan `src/proxy.ts` (redirect `/pengaturan` & `/engineering/baru` ke `/`, tolak HTTP `403` seluruh `POST`/`PUT`/`PATCH`/`DELETE` pada `/api/**` dan `/marketing/laporan`, kecuali `POST /api/market-intelligence/export-pdf` yang murni baca/unduh PDF).
  2. **API & Server Actions**: seluruh 10 endpoint API mutasi dan 11 berkas Server Actions mutasi (36 fungsi) menolak akun baca-saja secara eksplisit, sementara `signIn`/`signOut`, unduh Excel/PDF, dan seluruh pembacaan tetap terbuka.
  3. **UI Read-Only**: menyembunyikan tab `Pengaturan`, semua tombol tambah/ubah/hapus/impor/tarik-data/generate-AI di Dashboard (`NeedsBell`), Daily Inventory (termasuk menonaktifkan `AutoOpenWebMonths`), Engineering (`canView: true`, tanpa buat/edit), Riwayat, dan Marketing (termasuk isolasi cache key `ro`/`rw` di laporan Google Ads/WA), serta menampilkan label `GM`/`Owner` dan peran `Read-only`.
  4. **Database RLS & Trigger (`supabase/migrations/0104_readonly_gm_owner_rls.sql`)**: fungsi `_is_readonly_user` dan `_can_mutate_operational_data`, memperbarui `_eng_access` (otomatis `view = true`, `create_wo = false`, `engineer = false` + seed `eng_user_access`), memperketat 14 policy RLS (`SELECT` vs `INSERT/UPDATE/DELETE`), serta memasang statement-level trigger `_block_readonly_user_write` (SQLSTATE `42501`) pada seluruh tabel operasional, Daily Inventory (melindungi 5 RPC `SECURITY DEFINER`), Engineering, Marketing, dan Pengaturan tanpa menghalangi cron/`service_role`.
- **Urutan rollout produksi yang wajib berurutan (mencegah celah tulis sebelum guard aktif)**:
  1. Commit & push kode ke `main` dan pastikan deploy Vercel (`https://analytics.sanghyang.com`) berstatus `READY` (seluruh guard aplikasi, proxy, API, Server Actions, dan UI read-only aktif lebih dulu).
  2. Terapkan migrasi `supabase/migrations/0104_readonly_gm_owner_rls.sql` ke Supabase produksi (`fckrcmjcnfzqmyhdstwm`) sehingga RLS, trigger `42501`, dan hak baca Engineering aktif di PostgreSQL produksi.
  3. Provision akun `gm` dan `owner` (role `staff`, sandi dikirim lewat stdin tanpa pernah masuk repo/argv) menggunakan skrip resmi:
     ```bash
     printf '%s\n' '[{"username":"gm","password":"<SANDI_DARI_PEMILIK>","role":"staff"},{"username":"owner","password":"<SANDI_DARI_PEMILIK>","role":"staff"}]' | \
       ALLOW_PRODUCTION_WRITE=1 node --env-file=.env.local node_modules/tsx/dist/cli.mjs \
       scripts/ops/provision-auth-users.ts --target supabase-auth --confirm-supabase-auth --mirror-local --from-stdin
     ```
  4. Uji login `GM` dan `Owner` di `https://analytics.sanghyang.com`: pastikan semua tab tampil kecuali Pengaturan, tidak ada tombol edit/simpan/unggah/hapus, dan panggilan API mutasi menjawab HTTP `403`.

---

## Tambahan 7 Des 2026: Penerapan Atomik `0102_engineering_logic_fixes` + `0104_readonly_gm_owner_rls` dan Sinkronisasi Ledger Produksi

> [!NOTE]
> **Status 7 Des 2026 (SELESAI, terpasang atomik dan terverifikasi penuh pada Supabase produksi `fckrcmjcnfzqmyhdstwm`):**
> - **Uji kering pra-penerapan (`BEGIN ... ROLLBACK`)**: lulus tanpa konflik pada `supabase_migrations.schema_migrations`, seluruh 86 policy RLS dan 34 trigger `trg_block_readonly_write` utuh, serta 21/21 fungsi cocok terhadap PostgreSQL lokal.
> - **Penerapan atomik tunggal (`BEGIN; 0102 -> 0104 -> ledger -> NOTIFY pgrst, 'reload schema'; COMMIT;`)**:
>   - `supabase_migrations.schema_migrations` kini mencatat berurutan tanpa celah dan tanpa duplikat: `20261205000500` (`0102_engineering_logic_fixes`), `20261206000100` (`0103_vhp_cloud_sync_state`), dan `20261206000200` (`0104_readonly_gm_owner_rls`).
>   - Penerapan ulang `0104` di transaksi yang sama menjaga fungsi `eng_set_user_access` dan `_eng_access` tetap memakai `search_path = ''`, guard `_is_readonly_user`, serta hak eksekusi `authenticated, service_role` (0 hak untuk `anon`).
> - **Bukti verifikasi pasca-penerapan di produksi**:
>   - **Paritas fungsi, trigger, dan RLS (lokal vs produksi)**: 21/21 fungsi (`18` `eng_*`/`_eng_*` dan `3` fungsi baca-saja `_is_readonly_user`, `_can_mutate_operational_data`, `_block_readonly_user_write`) memiliki 0 selisih pada `md5` definisi, panjang definisi, `prosecdef`, `search_path`, guard `_is_readonly_user`, serta hak eksekusi `public`/`anon`/`authenticated`/`service_role`. Seluruh 34/34 trigger `trg_block_readonly_write` berstatus aktif (`O`), seluruh 86 policy RLS pada `pg_policies` identik 1:1 (0 selisih), dan 5 baris `eng_user_access` (`demon`, `devita`, `farras`, `gm`, `owner`) utuh.
>   - **Uji logika `0102` dan `0104` non-destruktif di produksi (`BEGIN ... ROLLBACK`)**: lulus penuh mencakup seluruh alur WO/RAB/MR/SPK/BAPP dan peran nyata (`farras` admin, `devita` engineer staf, `awi` tanpa akses), termasuk OCC ketat `p_version`, validasi regex UUID ketat `_eng_valid_photo_path`, batas tanggal/integer anti-overflow SPK & BAPP (`BAPP_BEFORE_MR`, `workDays = 999999999999 -> INVALID_WORK_DAYS`), pembatalan pelaksana vendor sebelum SPK vs `SPK_EXISTS` sesudah SPK, `pph23` nol, blokir panggilan langsung `_eng_set_status`/`_eng_lock_job`/`_eng_next_number`/`_eng_valid_photo_path` (`42501`), penguncian `gm`/`owner` pada `eng_set_user_access`, serta jalur tulis penuh `eng_use_stock` oleh `devita` (agregasi item ganda `item_code = 4452575`, `stock_akhir 10 -> 8`, pencatatan `sheet_hk_movements`, `sheet_audit_logs`, `eng_stock_usage`, dan penolakan overdraft `INSUFFICIENT_STOCK`). Jalur pembukaan bulan otomatis `open_web_stock_month` dari `eng_use_stock` juga diverifikasi pada PostgreSQL lokal dalam transaksi `BEGIN ... ROLLBACK`. Pasca-rollback di produksi: `eng_jobs = 0`, `eng_counters = 0`, `eng_user_access = 5`, `sheet_audit_logs = 10` (0 residu).
>   - **Audit 27 RPC mutasi, `anon`, JWT nyata `GM`/`Owner`, dan Storage di produksi**: `anon` ditolak `42501` pada seluruh tabel operasional/Engineering dan RPC `eng_*`/`_eng_access`. JWT nyata `gm@sanghyang-analytics.local` dan `owner@sanghyang-analytics.local` lulus `SELECT` pada seluruh 11 tabel operasional/inventory/engineering/marketing dan `_eng_access` (`view = true`, `create_wo = false`, `engineer = false`), sedangkan seluruh mutasi tabel (`DELETE` pada `weekly_meetings`, `wa_bookings`, `social_promo_events`; DML langsung pada `profiles`, `eng_counters`, `vhp_cloud_sync_state`, `sheet_audit_logs`), seluruh RPC tulis (`replace_wa_bookings`, `save_division_budgets`, `save_outlet_targets`, `save_property_settings`, `save_room_types`, `upsert_tiktok_ads_report`, `upsert_web_stock_item`, `record_web_stock_movements`, `create_web_dml_sheet` tanggal baru, `upsert_web_dml_line`, `delete_web_*`, `update_web_stock_movement`, `eng_set_user_access`, dan 10 RPC `eng_*`), serta unggah ke bucket privat `engineering-files` dan `source-files` ditolak (`42501` / `FORBIDDEN_ENG` / `FORBIDDEN_EDIT_ACCESS` / HTTP `403`). Catatan: pemanggilan langsung PostgREST ke `open_web_stock_month` untuk bulan yang sudah terbuka (`2026-12-01`) atau `create_web_dml_sheet` untuk tanggal lembar yang sudah ada (`2026-12-03`) mengembalikan no-op `{ created: false }` tanpa menulis baris apa pun (0 perubahan DB, 0 audit log), sedangkan bulan/lembar baru langsung ditolak `42501`.
>   - **Uji aplikasi web produksi (`https://analytics.sanghyang.com`)**: `GET /api/health/ready` mengembalikan `HTTP 200` (`status: ready`, `supabase: connected`, `database: connected`). Sesi autentikasi nyata `GM` dan `Owner` diarahkan ulang `307 -> /` pada `/pengaturan` dan `/engineering/baru`, memuat `/engineering` (`HTTP 200`, mode read-only tanpa tautan `/pengaturan` atau `/engineering/baru`), dan ditolak `HTTP 403` oleh lapisan edge `src/proxy.ts` pada `POST /api/sheets/sync`, `DELETE /api/market-intelligence/competitors`, serta `POST /marketing/laporan`.

---

## Tambahan 7 Des 2026 (Lanjutan): Akses Buat WO untuk `devita` (`0105_devita_engineering_create_wo.sql`)

> [!NOTE]
> **Status 7 Des 2026 (SELESAI, terpasang idempoten dan terverifikasi pada PostgreSQL lokal `127.0.0.1:55432` serta Supabase produksi `fckrcmjcnfzqmyhdstwm`):**
> - **Perubahan (`supabase/migrations/0105_devita_engineering_create_wo.sql`)**: memperbarui `public.eng_user_access` untuk `devita` (`can_create_wo = true`, `can_engineer = true`, `can_view = true`, `updated_by = 'migration:0105'`) lintas semua baris `public.properties`, tanpa mengubah batasan `DataSheetsOnly` pada modul lain maupun akun lain (`gm`/`owner` tetap read-only `false/false/true`, `awi`/`trian`/`fadil` tetap tanpa akses Engineering).
> - **Ledger produksi**: tercatat di `supabase_migrations.schema_migrations` sebagai `version = '20261207000100'`, `name = '0105_devita_engineering_create_wo'`.
> - **Bukti verifikasi**:
>   - PostgreSQL lokal (dijalankan 2x idempoten): `devita (can_create_wo=true, can_engineer=true, can_view=true, updated_by='migration:0105')`, `demon (true/false/true)`, `farras (true/true/true)`, `gm (false/false/true)`, `owner (false/false/true)`.
>   - Supabase produksi: baris `eng_user_access` `devita` terverifikasi `true/true/true` (`updated_by = 'migration:0105'`), akun lain utuh. Uji non-destruktif (`BEGIN ... ROLLBACK`) sebagai `devita@sanghyang-analytics.local` (`SET LOCAL ROLE authenticated`) lulus `_eng_access` (`{"can_view":true,"can_create_wo":true,"can_engineer":true}`) dan `public.eng_create_job('wo', ...)` (`WO/2026/12/0001`), dengan 0 residu pasca-rollback (`eng_jobs = 0`, `eng_counters = 0`).
>   - Karena `getEngAccess()` membaca `public.eng_user_access` secara langsung tanpa cache, tombol `+ Buat WO` dan formulir `/engineering/baru?jenis=wo` langsung aktif untuk `devita` di `https://analytics.sanghyang.com/engineering` tanpa menunggu deploy ulang Vercel.

---

## Tambahan 8 Des 2026: Perbaikan Jadwal Pasca-Night Audit VHP Cloud & Status Celah Harian

- **Akar masalah data 7 Des 2026 tidak muncul pada pagi 8 Des 2026**:
  - Konsolidasi 6 Des (`62cac72`) menempelkan job `vhp-cloud-sync` ke `.github/workflows/nightly-market-scrape.yml` (`cron: "23 15 * * *"` = 22:23 WIB). Pada 4–7 Des 2026 antrean GitHub Actions hanya menunda 46–67 menit sehingga job selalu berjalan pukul **23:09–23:30 WIB**, sebelum tengah malam dan sebelum Night Audit VHP Cloud selesai (log run `47867342413` pada 7 Des 23:30 WIB menunjukkan `business_date: 2026-12-07`, `latest_nitehist_date: 2026-12-06`). Tanpa jadwal pasca-Night Audit di dini hari/pagi, data kemarin tidak pernah terambil secara otomatis.
  - Selain itu, `dataReminders()` di `src/lib/dashboard/data-status.ts` mengizinkan `vhpThrough` mundur 1 hari ke `latestAuditDate` meskipun `lastSyncedAt` masih jatuh pada hari kemarin (`syncDay < today`), sehingga dasbor tidak menampilkan peringatan celah data VHP 7 Des.
  - Kartu `Perlu dikerjakan: Import file BOOKING BY WA` (`needs.ts`, `WA_IMPORT_DAYS = 7` sejak import terakhir 1 Des) adalah pengingat mingguan Marketing/Google Ads dan tidak terkait maupun menghambat sinkronisasi VHP Cloud.
- **Perbaikan**:
  - Memisahkan kembali jadwal otomatis VHP Cloud ke `.github/workflows/vhp-cloud-stream.yml` (`VHP Cloud Daily Sync & Backfill (Read-Only)`) dengan 3 slot pasca-Night Audit WIB pada menit sepi `:17`: `17 20 * * *` (03:17 WIB), `17 23 * * *` (06:17 WIB), dan `17 2 * * *` (09:17 WIB), tetap memakai `actions/cache@v6.1.0` (`vhp-openedge-jars-v1-${{ runner.os }}`) dan `--smart-incremental` (~90 run/bulan, hemat 96,9% vs cron 15-menitan, ~0 MB Supabase Storage Egress). Menghapus job duplikat `vhp-cloud-sync` dari `.github/workflows/nightly-market-scrape.yml`.
  - Memperketat `src/lib/dashboard/data-status.ts` agar `vhpThrough` hanya mundur 1 hari ke `latestAuditDate` bila sinkronisasi hari ini sudah benar-benar mengecek VHP Cloud (`syncDay >= today`).
  - Memicu 1x `workflow_dispatch` resmi pada `vhp-cloud-stream.yml` pasca push untuk langsung menarik Night Audit 7 Des 2026 ke produksi (`https://analytics.sanghyang.com`).

---

## Tambahan 8 Des 2026 (Lanjutan): Pembelian Harian Live VHP Cloud (`stock-inlistbl.p`), Timpa Otomatis `RCV To GL`, dan Penghapusan Peringatan RCV To GL

- **Tanpa migrasi basis data** (0 perubahan skema PostgreSQL/Supabase; seluruh metadata sumber dan kuantitas fisik dikodekan deterministik pada `purchase_filename` dan `vhp_cloud_sync_state.summary`).
- **Keamanan baca-saja VHP Cloud (100% read-only)**:
  - Audit biner OpenEdge 10.2B r-code atas `stock-inlistbl.r` (`vhplib/BL/vhpbl.pl`) mengonfirmasi 0 sinyal tulis (`flags=0x300`, `after5=0x0`, 0 TX aktif, 0 `DELETE`/`ASSIGN`, 0 subcall, 0 `INPUT TEMP-TABLE`).
  - `stock-inlistbl.p` ditambahkan secara terisolasi pada allowlist Python (`EXTRA_VERIFIED_READONLY_PROCEDURES` + `EXTRA_READONLY_PROCEDURE_SPECS`) dan jembatan Java (`OpenEdgeDirectRunner.java`, `OpenEdgeReadOnlyBridge.java`); seluruh prosedur mutasi serta 6 prosedur `read-*bl.p` berisiko tulis tetap diblokir mutlak.
- **Alur data dan transisi otomatis ke `RCV To GL`**:
  - `fetch_cloud_receiving_gl()` membaca `stock-inlistbl.p` (penerimaan harian live + kuantitas fisik asli) berdampingan dengan `RCV To GL` (`gl-jouhdr` `jtype=6`). Selama bulan berjalan belum diposting `RCV To GL`, angka bulanan, mingguan, per divisi, budget belanja, barang dibeli, supplier, Laporan Resort, dan ekspor Excel langsung memakai penerimaan harian live (`vhp_cloud_readonly:receiving-live:...`, menggantikan sisa unggahan manual Des 1–2 `Rp 29.141.414` tanpa menyentuh arsip Jan–Okt 2026).
  - Saat Accounting menjalankan `RCV To GL` (akhir bulan atau awal bulan berikutnya), sinkronisasi malam otomatis GitHub Actions (`vhp-cloud-stream.yml`, debounce 1 jam untuk bulan sebelumnya selama `gl_posted=false` atau `receiving_source='hybrid'` agar jitter cron antar slot `03:17`, `06:17`, `09:17 WIB` tidak melewatkan cek GL) mendeteksi perubahan `receiving_hash`, menimpa baris bulan terkait secara **in-place** dengan angka resmi `RCV To GL` (diperkaya kuantitas fisik 1:1 `vhp_cloud_readonly:receiving-gl-qty:...`), dan menginvalidasi cache dasbor otomatis.
  - Seluruh kotak peringatan, label, dan catatan `RCV To GL` dihapus dari UI (`PurchaseTab`, `DivisionBudgetCard`, `PurchaseDivisionDetail`, `PurchaseItemsFeed`, `PurchaseMain`, `Pengaturan -> Sumber data`, `Laporan Resort`, dan ekspor Excel).
- **Urutan rollout produksi (dijalankan pemilik)**:
  1. Commit dan push perubahan ke `main`, lalu pastikan deploy Vercel (`https://analytics.sanghyang.com`) berstatus `READY` (agar endpoint `POST /api/ingest/vhp-cloud` sudah menerima field baru `receiving_source`, `gl_posted`, `full_period_covered`, `qty_is_physical`).
  2. Picu 1x `workflow_dispatch` pada workflow `VHP Cloud Daily Sync & Backfill (Read-Only)` (`.github/workflows/vhp-cloud-stream.yml`) dengan parameter `date_from=2026-11-01`, `date_to=` (kosong = Night Audit terakhir), `chunk_by_month=true`, `force_full=true` untuk langsung memperbarui Des 2026 (live harian) dan Nov 2026 (kuantitas fisik 1:1 pada `RCV To GL`) di produksi.
  3. Sinkronisasi terjadwal malam berikutnya (`03:17`, `06:17`, `09:17 WIB`) akan memperbarui pembelian harian otomatis dan menimpa dengan angka resmi `RCV To GL` begitu Accounting selesai posting di VHP.


---

## Tambahan 9 Des 2026: Dashboard P&L Eksekutif (GM dan Direksi, migrasi `0113_executive_pnl_and_direksi_readonly.sql`)

> [!NOTE]
> **Status 9 Des 2026 (SELESAI, terpasang atomik dan terverifikasi pada PostgreSQL lokal `127.0.0.1:55432` serta Supabase produksi `fckrcmjcnfzqmyhdstwm`):**
> - Tercatat di `supabase_migrations.schema_migrations` sebagai `version = '20261209000100'`, `name = '0113_executive_pnl_and_direksi_readonly'` (mengikuti `0112_inventory_in_out_transfer_flow` tanpa celah maupun duplikat).
> - Terverifikasi pasca-penerapan: `_is_readonly_user` (`gm=true`, `owner=true`, `direksi=true`, `farras=false`), `eng_user_access` untuk `direksi`, 2 policy RLS `SELECT`, dan 2 trigger `trg_block_readonly_write` aktif pada `vhp_pnl_entries` & `vhp_pnl_month_status`.

- **Ruang lingkup**:
  1. Memperbarui `_is_readonly_user(p_username)` agar mengenali `('gm', 'owner', 'direksi')` dan menyemai `eng_user_access` read-only untuk `'direksi'`.
  2. Memperluas `CHECK` constraint `vhp_cloud_sync_state.stream` agar mencakup `'pnl'`.
  3. Menambahkan tabel fakta P&L bebas PII (`public.vhp_pnl_entries` dan `public.vhp_pnl_month_status`) dengan RLS `SELECT` bagi akun operasional, `REVOKE ALL FROM anon, authenticated`, dan trigger `trg_block_readonly_write`.
  4. Memasukkan stream `pnl` (100% baca-saja VHP Cloud) ke jadwal rutin GitHub Actions `.github/workflows/vhp-cloud-stream.yml` (`03:17`, `06:17`, `09:17 WIB`, termasuk mode `smart_pulse_only`) agar dashboard GM & Direksi selalu terbarui harian dan otomatis merekonsiliasi jurnal tutup buku (`OUT To GL`, `COMP To GL`, `JV-INV`, `JV ADJ`, `FA Depr`, `Close Month`).

---

## Tambahan 9 Des 2026 (Lanjutan): Unduh VHP Report PDF Custom Periode untuk GM dan Direksi (`0116_vhp_report_private_archive.sql`)

> [!IMPORTANT]
> **Status 9 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal `127.0.0.1:55432` dan Supabase produksi `fckrcmjcnfzqmyhdstwm`** (`version = '20261209000400'`, mengikuti `0114_vhp_master_recipes_and_pos_out` & `0115_vhp_sync_state_catalog_streams`).

- **Ruang lingkup skema (`supabase/migrations/0116_vhp_report_private_archive.sql`)**:
  1. Memperluas `CHECK` constraint `vhp_cloud_sync_state.stream` agar mencakup seluruh 11 stream termasuk `'report-archive'`.
  2. Membuat 5 tabel arsip privat khusus laporan VHP (`vhp_report_daily_archive`, `vhp_report_gl_bs_accounts`, `vhp_report_gl_bs_movements`, `vhp_report_gl_vouchers`, `vhp_report_master_snapshot`) dengan RLS aktif tanpa policy untuk `anon`/`authenticated`, `REVOKE ALL FROM PUBLIC, anon, authenticated` (`service_role`-only), dan trigger `trg_block_readonly_write`.
  3. Seluruh akses baca dilakukan server-side oleh `GET /api/dashboard/export-vhp-pdf` setelah verifikasi `canExportMarkedVhpReport(me.username)` (`gm`, `owner`, `direksi`, `farras`; HTTP `401`/`403` fail-closed untuk akun lain).
- **Urutan rollout produksi**:
  1. Terapkan `supabase/migrations/0116_vhp_report_private_archive.sql` ke Supabase produksi `fckrcmjcnfzqmyhdstwm` dan catat di `supabase_migrations.schema_migrations` (`version = '20261209000400'`, `name = '0116_vhp_report_private_archive'`).
  2. Verifikasi `rls_on = true`, `anon`/`authenticated` `SELECT = false`, `service_role` `SELECT = true` pada kelima tabel `vhp_report_*`.
  3. Commit dan push perubahan kode (tanpa `.docx` dan tanpa berkas PDF lokal), pastikan deploy Vercel berstatus `READY` (termasuk dependensi `pdf-lib`).
  4. Picu 1x `workflow_dispatch` pada `.github/workflows/vhp-cloud-stream.yml` dengan `streams = report-archive`, `date_from = 2026-11-01`, `date_to =` (kosong = Night Audit terakhir) untuk mengisi arsip awal Nov–Des 2026 di produksi (otomatis terpecah sub-chunk <= 10 hari agar setiap POST tetap di bawah batas Vercel 4,5 MB). Jadwal harian selanjutnya otomatis menarik jendela bergulir 3 hari terakhir + GL Neraca & master snapshot.

---

## Tambahan 11 Des 2026: Pembatasan Penuh Direksi, Mode Baca-Saja GM Daily Inventory, Pembersihan Akun Duplikat Demon, dan Escrow Sandi Terenkripsi (`0120_direksi_dashboard_only_and_password_escrow.sql`)

> [!IMPORTANT]
> **Status 11 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`fckrcmjcnfzqmyhdstwm`)** (`version = '20261211000200'`, `name = '0120_direksi_dashboard_only_and_password_escrow'`, mengikuti `0119_eng_wo_all_accounts`).

- **Perubahan skema & akun produksi**:
  1. Akun duplikat `demon@sanghyang-analytics.local` (`bec4669f-dd56-43f4-8ab1-f7294ea7cc99`, 0 referensi FK) telah dihapus dari Supabase Auth produksi (tersisa 8 akun aktif dengan satu `demon@gmail.com`).
  2. Variabel lingkungan `PASSWORD_ESCROW_KEY` (64-char hex, tipe `sensitive`) telah dipasang di Vercel (`production` dan `preview`).
  3. Migrasi `0120_direksi_dashboard_only_and_password_escrow.sql` menambahkan `_is_dashboard_only_user(text)`, menutup baca/tulis Direksi (`owner`/`direksi`) pada seluruh tabel Daily Inventory (`sheet_*`), Engineering (`_eng_access`, `eng_user_access`, `eng_jobs_read_own_wo`, `eng_job_events_read_own_wo`), 6 tabel Marketing, 7 tabel katalog/audit VHP, dan `vhp_cloud_sync_state` (menjaga `weekly_*` dan `vhp_pnl_*` untuk Dashboard `/`), menambahkan guard `FORBIDDEN_READONLY` (`42501`) pada 3 RPC DML (`upsert_web_dml_line`, `delete_web_dml_line`, `delete_web_dml_sheet`) plus trigger `trg_block_readonly_write` pada `sheet_hk_deleted_items`, `sheet_sync_state`, `vhp_cloud_sync_state`, serta membuat tabel privat `public.user_password_escrow` (`ENABLE` + `FORCE ROW LEVEL SECURITY`, `REVOKE ALL FROM public, anon, authenticated`, hanya `service_role`).
  4. Verifikasi produksi mengonfirmasi `rls_on=t`, `force_rls=t`, `anon_sel=f`, `auth_sel=f`, `auth_ins=f`, `svc_sel=t`, `svc_ins=t`, `policy_count=0`, `eng_user_access` `owner`/`direksi` = `(f,f,f)`, `gm` = `(f,f,t)`, dan `devita` = `(t,t,t)`.

---

## Tambahan 11 Des 2026 (Lanjutan): Peta Akses 26 Akun Staf, Pembatasan Pengaturan Admin, dan RBAC Daily Inventory (`0121_staff_store_access.sql`)

> [!IMPORTANT]
> **Status 11 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`fckrcmjcnfzqmyhdstwm`)** (`version = '20261211000300'`, `name = '0121_staff_store_access'`, mengikuti `0120_direksi_dashboard_only_and_password_escrow`).

- **Perubahan skema & fungsi RLS (`supabase/migrations/0121_staff_store_access.sql`)**:
  1. Memperbarui `_can_access_data_sheet_store(text, text)` dan `_is_data_sheets_only_user(text)` mengikuti peta tunggal `STAFF_ACCESS` di `src/lib/auth/capabilities.ts`: `developer` (`farras`, `demon`) dan `all_in` (`awi`, `trian`) membuka seluruh gudang termasuk DML; `marketing` (`fadil`) tidak membuka gudang apa pun; akun Engineering (`farhan`, `devita`) serta 16 akun departemen (`gita`, `dian`, `rahadika`, `supomo`, `vino`, `fadli`, `lantita`, `dewa`, `yudi`, `meli`, `romi`, `andri`, `fo`, `liani`, `friska`, `fela`) berjalan dalam mode tampilan sederhana khusus gudangnya sendiri.
  2. Memperbarui `_can_edit_data_sheets(text)` agar `awi` memiliki hak edit/hapus data tersimpan Daily Inventory bersama `trian`, `demon`, dan `farras`.
  3. Memperbarui `_eng_access(text)` agar `fadil` (`marketing`) tidak dapat membuat WO (`create_wo = false`), dan menyemai `eng_user_access` untuk `farhan` (`can_create_wo = true`, `can_engineer = true`, `can_view = true`, `updated_by = 'migration:0121'`) tanpa mengubah baris `devita`.
  4. Menambahkan `_can_access_settings(text)` serta menegakkannya pada 5 RPC pengaturan (`eng_set_user_access`, `save_division_budgets`, `save_outlet_targets`, `save_property_settings`, `save_room_types`) dan 12 policy RLS restriktif (`*_settings_{insert,update,delete}` pada `division_budgets`, `outlet_targets`, `property_settings`, `room_types`) sehingga hanya developer (`farras`, `demon`) yang mengakses Pengaturan admin, sementara setiap akun tetap dapat mengganti kata sandinya sendiri melalui `/pengaturan`.
- **Sinkronisasi akun & lapisan aplikasi**:
  1. Seluruh 25 akun aplikasi (`farras` hingga `owner`, ditambah alias login `direksi`) terverifikasi aktif di Supabase Auth produksi (`create-staff-accounts.mjs --dry-run`: 0 akun belum ada, 25 sudah ada tanpa mengubah kata sandi yang berjalan).
  2. Menutup celah RBAC akun `fadil` pada 5 server action di `src/lib/actions/vhp-inventory.ts` (`searchVhpMasterItemsAction`, `getVhpMasterGroupsAction`, `getVhpPosDailyAuditAction`, `getVhpPosDailyConsumptionAction`, `getVhpInventoryAuditAlertsAction`) dengan `canAccessDailyInventory`, memperbarui pesan/label editor `Awi` di `Data Sheets`, serta memindahkan tes skrip ops ke `tests/unit/create-staff-accounts.test.ts` dan menegakkan paritas kode-SQL melalui `src/lib/auth/staff-access-parity.test.ts`.
- **Bukti verifikasi paritas DB lokal vs produksi**:
  - Paritas definisi 10/10 fungsi (`_can_access_data_sheet_store`, `_is_data_sheets_only_user`, `_can_edit_data_sheets`, `_eng_access`, `_can_access_settings`, `eng_set_user_access`, `save_division_budgets`, `save_outlet_targets`, `save_property_settings`, `save_room_types`) identik `md5` 100%, 14/14 policy `*_settings_*` + `property_settings` identik, `eng_user_access` `farhan` = `(t,t,t)` (`migration:0121`), serta uji helper langsung pada produksi lulus (`awi_dml=t`, `awi_edit=t`, `awi_set=f`, `trian_set=f`, `fadil_hk=f`, `fadil_set=f`, `farhan_eng=t`, `farhan_hk=f`, `farhan_simple=t`, `gita_kitchen=t`, `gita_bar=f`, `farras_set=t`).

---

## Tambahan 12 Des 2026: Sinkronisasi 0122 dan 0123 serta Perkerasan Antrean Tarik Data (`0124_hardening_data_pull_queue_and_search_path.sql`)

> [!IMPORTANT]
> **Status 12 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`fckrcmjcnfzqmyhdstwm`)**:
> - `0122_staff_ajo_ridwan_and_data_pull_queue` (`version = '20261211000400'`): 2 akun departemen baru (`ajo` -> `sg_bev`, `ridwan` -> `sg_food` / tampilan `"Ridwan Yusuf"`) dan tabel antrean `public.data_pull_queue` untuk tombol `"Tarik Data Sekarang"` lintas akun Daily Inventory (`canPullDataSheets`).
> - `0123_daily_inventory_open_from_december` (`version = '20261211000500'`): pembukaan backdate Daily Inventory mulai `2026-12-01` s.d. akhir masa tenggang Desember (`2027-01-03`) lewat `_stock_earliest_input_date`, `create_web_stock_transfer`, dan `record_web_stock_movements`.
> - `0124_hardening_data_pull_queue_and_search_path` (`version = '20261212000100'`): perkerasan audit logika atas `0122` & `0123`.

- **Temuan audit & perbaikan logika (`18662eb`, `e2da7da`, `c5441a3`)**:
  1. **Fencing token (`lease_token`) & preservasi kegagalan rerun (`serving_queued`, `last_run_ok`, `last_error`) pada `data_pull_queue` (`0124` + `src/lib/actions/sheets.ts`)**: mencegah sesi lama yang melewati batas lease 240 detik melepas kunci milik sesi baru (`stale_lease`), dan memulihkan `pending = true` bila putaran ulang (`rerun`) untuk akun yang mengantre gagal sehingga akun antrean mencoba ulang sendiri alih-alih menerima pesan sukses palsu.
  2. **Tindak lanjut polling VHP Cloud sesudah antrean terlayani (`src/app/(app)/data-sheets/sync-button.tsx`)**: akun yang mengantre tidak lagi menyegarkan halaman lebih awal saat workflow VHP Cloud di GitHub Actions masih `queued`/`waiting`/`in_progress`; `resolveServedVhpFollowUp` menyambung ke polling `/api/data-sheets/vhp-sync` sampai VHP Cloud selesai, disertai batas ulangan antrean (`MAX_QUEUE_RETRIES = 3`) dan jendela polling `MAX_POLL_TICKS = 60` (240 detik).
  3. **Pemetaan status GitHub Actions `waiting` (`src/lib/vhp-cloud/sync-trigger.ts`)**: run yang tertahan di grup konkurensi (`waiting`/`queued`/`requested`/`pending`) dipetakan konsisten ke `state: "queued"` (bukan `"in_progress"`).
  4. **Hak minimum prefix API (`src/lib/auth/capabilities.ts`)**: `DATA_SHEETS_ONLY_ALLOWED_PREFIXES` dipersempit dari `/api/data-sheets` ke `/api/data-sheets/vhp-sync`.
  5. **Konsistensi pesan pembukaan 1 Des 2026 & `search_path` (`src/lib/actions/hk-stock.ts` + `0124`)**: `translateRpcError` menyelaraskan pesan `BACKDATE_GRACE_EXPIRED` selama jendela pembukaan 1 Des 2026; `0124` memasang `FORCE ROW LEVEL SECURITY` pada `data_pull_queue`, `set search_path = ''` pada `_is_data_sheets_only_user` dan `_stock_earliest_input_date`, serta menurunkan batas cutoff `_stock_earliest_input_date` secara dinamis dari `p_grace`.
- **Bukti verifikasi paritas DB lokal vs produksi & akun Auth**:
  - 12/12 fungsi inti (`_can_access_data_sheet_store`, `_can_access_settings`, `_can_edit_data_sheets`, `_eng_access`, `_is_dashboard_only_user`, `_is_data_sheets_only_user`, `_is_readonly_user`, `_stock_earliest_input_date`, `create_web_stock_transfer`, `data_pull_begin`, `data_pull_finish`, `record_web_stock_movements`) identik `md5` 100% antara PostgreSQL lokal dan Supabase produksi.
  - `public.data_pull_queue` produksi: `rls_on=true`, `force_rls=true`, `anon_sel=false`, `auth_sel=false`, `svc_sel=true`, `policy_count=0`.
  - Seluruh 27 akun aplikasi (`farras` hingga `owner`, termasuk `ajo` dan `ridwan`, ditambah alias login `direksi`) terverifikasi aktif di Supabase Auth produksi (`create-staff-accounts.mjs --dry-run`: 0 belum ada, 27 sudah ada tanpa mengubah kata sandi).

---

## Tambahan 12 Des 2026 (Audit Lanjutan): Perbaikan Non-Throwing Failure, Eventual Consistency VHP Cloud, dan `0125_hardening_data_pull_queue_vhp_sync_and_search_path.sql`

> [!IMPORTANT]
> **Status 12 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`fckrcmjcnfzqmyhdstwm`)** (`version = '20261212000200'`, `name = '0125_hardening_data_pull_queue_vhp_sync_and_search_path'`).

- **Temuan audit lanjutan atas rilis `f365825` & perbaikan logika**:
  1. **Deteksi kegagalan non-throwing pada `syncSheetsNow` (`src/lib/actions/sheets.ts`)**: `syncAllSheets` dan `triggerVhpCloudSyncForDataSheets` tidak melempar pengecualian saat Google Sheets atau GitHub Actions gagal, melainkan mengembalikan `status: "error"` / `vhpSync.state: "error"`. Sebelumnya `syncSheetsNow` tetap memanggil `data_pull_finish(..., p_succeeded: true)` sehingga akun yang mengantre mendapat pesan sukses palsu. Kini setiap sumber berstatus `error` melaporkan `p_succeeded: false`, `p_allow_rerun: false`, dan `p_error` agar `pending = true` dipulihkan bagi akun antrean.
  2. **Preservasi `serving_queued` saat pengambilalihan antrean tertunda (`0125` `data_pull_begin`)**: `data_pull_begin` kini menetapkan `serving_queued = v_row.pending` (bukan selalu `false`) sehingga jika sesi baru yang mengambil alih antrean tertunda atau lease kedaluwarsa ikut gagal, `data_pull_finish` tetap memulihkan `pending = true` agar akun yang menunggu mencoba ulang alih-alih menerima sukses palsu.
  3. **Konteks `last_vhp_sync` lintas eventual consistency GitHub Actions (`0125` + `sheets.ts` + `sync-button.tsx`)**: kolom `last_vhp_sync jsonb` pada `public.data_pull_queue` menyimpan `{ state, runId, beforeRunId, beforeLastSyncedAt }` dari tarikan yang baru selesai (diteruskan oleh `dataPullQueueStatus` selama `< 240 detik`). `resolveServedVhpFollowUp` memakai konteks tersebut untuk tetap melanjutkan polling sampai run baru (`id > beforeRunId` atau `id >= runId`) selesai di GitHub Actions meski API GitHub belum sempat mengindeks dispatch baru.
  4. **Pencegahan dispatch ganda VHP Cloud saat rerun (`src/lib/vhp-cloud/sync-trigger.ts` + `sheets.ts`)**: `recentDispatch` menahan putaran rerun dalam 30 detik agar tidak men-dispatch workflow kedua ketika GitHub API masih mengembalikan `beforeRunId` lama, sambil tetap mengantrekan dispatch baru bila run sebelumnya sudah `in_progress`.
  5. **Polling latar `SyncButton` tahan penutupan popover (`src/app/(app)/data-sheets/sync-button.tsx`)**: klik di luar popover, tombol `Escape`, dan tombol `Tutup` tidak lagi membatalkan `vhpPolling`, sehingga `?revalidate=1` dan `router.refresh()` tetap berjalan saat sinkronisasi VHP Cloud selesai.
  6. **Perkerasan `search_path = ''` pada `_can_edit_data_sheets` (`0125`) & dedup case-insensitive `LOCAL_DEV_AUTH_USER` (`src/app/login/page.tsx`)**: seluruh 12 fungsi inti pada lokal dan produksi identik `md5` 100% dan `public.data_pull_queue` tetap `FORCE ROW LEVEL SECURITY` (`service_role` saja).

---

## Tambahan 13 Des 2026: Alur Daily Inventory, Barang Setengah Jadi (WIP), Manual Menu OUT Breakfast FIT & Banquet, Perlindungan Outgoing Tgl 1–8, dan P&L Eksekutif (`0126_inventory_workflow_wip_manual_cogs_and_outgoing_guard.sql`)

> [!IMPORTANT]
> **Status 13 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`fckrcmjcnfzqmyhdstwm`)** (`version = '20261213000100'`, `name = '0126_inventory_workflow_wip_manual_cogs_and_outgoing_guard'`, mengikuti `0122..0125`).
> - **Paritas & keamanan DB lokal vs produksi**: 10/10 fungsi inti (`_assert_stock_period_open`, `_stock_earliest_input_date`, `create_web_stock_transfer`, `delete_web_stock_movement`, `recalc_web_stock_month`, `record_web_stock_movements`, `record_wip_production`, `register_wip_item`, `save_pos_manual_menu_out`, `update_web_stock_movement`) identik `md5` 100% dan seluruhnya memakai `search_path = ''`. Kedua tabel baru (`pos_manual_menu_out_lines`, `vhp_transfer_staging`) aktif `ENABLE` + `FORCE ROW LEVEL SECURITY`, `anon` ditolak, `authenticated` hanya `SELECT` terlingkup `_can_access_data_sheet_store`, `service_role` penuh, dan trigger `trg_block_readonly_write` aktif.

- **Perubahan skema & RPC (`0126_inventory_workflow_wip_manual_cogs_and_outgoing_guard.sql`)**:
  1. **Pembukaan backdate tanpa batas 3 hari**: `_stock_earliest_input_date` mengembalikan `2000-01-01` dan `_assert_stock_period_open` hanya menolak bulan masa depan (`FUTURE_MONTH_NOT_ALLOWED`), menghapus batas `BACKDATE_GRACE_EXPIRED` dan `PERIOD_LOCKED` pada `create_web_stock_transfer` serta `record_web_stock_movements`.
  2. **Pembatasan `IN` khusus General Store (Main) & penguatan auto-create artikel tujuan**: `record_web_stock_movements` dan `update_web_stock_movement` menolak `IN` manual pada gudang selain `main` (`IN_ONLY_MAIN_STORE`); `create_web_stock_transfer` otomatis membuat artikel tujuan dengan fallback metadata `vhp_master_items` bila belum ada.
  3. **Seksi Barang Setengah Jadi (WIP) khusus F&B (`kitchen`, `bistro`, `sg_food`, `sg_bev`)**: kolom `item_section` (`standard | semi_finished`) & `wip_recipe_no` pada `sheet_hk_items`, perluasan `movement_kind` (`wip_in`, `wip_out`, `out_manual_menu`), pembaruan `recalc_web_stock_month`, serta RPC `register_wip_item` dan `record_wip_production`.
  4. **Manual Menu OUT Breakfast FIT & Banquet**: tabel `public.pos_manual_menu_out_lines` (ber-RLS & `FORCE ROW LEVEL SECURITY`) + RPC `save_pos_manual_menu_out` yang memotong stok (`out_manual_menu`) dan kebal timpa sinkronisasi VHP Cloud.
  5. **Perlindungan Outgoing tgl 1–8 & staging lonceng tgl 9+**: tabel `public.vhp_transfer_staging` (ber-RLS & `FORCE ROW LEVEL SECURITY`, tulis `service_role` saja) untuk menyimpan transfer VHP Cloud tgl 1–8 sebagai pembanding lonceng selisih kondisional mulai tgl 9 tanpa menimpa input Outgoing manual.
- **Skrip opsional penyamaan 6 kode sementara (`*W-*`) yang cocok 1-ke-1 dengan master VHP**: `scripts/ops/sql/samakan-kode-sementara-vhp-20261213.sql` (belum dijalankan di produksi; jalankan hanya setelah verifikasi fisik pemilik).

---

## Tambahan 13 Des 2026 (Audit Adversarial Lanjutan): Rollover WIP, Guard Hapus/Ubah Item & WIP, Kunci Per-Tanggal Outgoing Tgl 1–8, dan Penyeragaman Penuh `DD/MM/YYYY` (`0127_fix_wip_rollover_item_guards_and_audit_date_format.sql`)

> [!IMPORTANT]
> **Status 13 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`fckrcmjcnfzqmyhdstwm`)** (`version = '20261213000200'`, `name = '0127_fix_wip_rollover_item_guards_and_audit_date_format'`, mengikuti `0126_inventory_workflow_wip_manual_cogs_and_outgoing_guard`).
> - **Paritas & keamanan DB lokal vs produksi**: 9/9 fungsi (`_ensure_web_stock_month_internal`, `open_web_stock_month`, `delete_web_stock_item`, `create_web_stock_transfer`, `record_web_stock_movements`, `update_web_stock_movement`, `delete_web_stock_movement`, `record_wip_production`, `save_pos_manual_menu_out`) identik `md5` 100%, seluruhnya memakai `search_path = ''`, `anon` ditolak 100%, dan `_ensure_web_stock_month_internal` tetap khusus `service_role`.

- **Perbaikan audit adversarial atas rilis `cadc985`**:
  1. **Preservasi metadata WIP saat buka bulan baru (`0127` `_ensure_web_stock_month_internal`)**: menyalin `item_section` (`semi_finished`) dan `wip_recipe_no` dari bulan sebelumnya agar item Barang Setengah Jadi tidak hilang ke section standar dan tetap terpotong otomatis oleh kasir POS saat masuk Januari 2027.
  2. **Perlindungan integritas item & arah mutasi WIP (`0127` `delete_web_stock_item`, `update_web_stock_movement`)**: memblokir penghapusan barang yang memiliki mutasi `out_manual_menu`, `wip_in`, atau `wip_out` (`ITEM_HAS_LINKED_TRANSFERS`), serta menolak pengubahan arah `wip_in` menjadi keluar (`WIP_IN_ONLY_QTY_IN`) atau `wip_out` menjadi masuk (`WIP_OUT_ONLY_QTY_OUT`).
  3. **Pengecualian `Breakfast FIT` & `Banquet` di `CHECK COGS` + indikator porsi basi (`check-cogs-section.tsx`, `data-sheets/page.tsx`, `vhp-inventory.ts`, `manual-menu-cogs-section.tsx`)**: menu Breakfast FIT & Banquet tidak lagi memicu alarm palsu "Menu Tanpa Resep" atau menaikkan lencana merah `CHECK COGS`, dan panel Manual COGS kini menampilkan peringatan kuning ketika penjualan kasir VHP bertambah melampaui `savedQtySoldSnapshot` terakhir yang disimpan.
  4. **Kunci per-tanggal perlindungan Outgoing tgl 1–8 & anti-dobel lonceng tgl 9+ (`ingest.ts`, `hk-web-input.ts`, `queries.ts`)**: `manualDay1To8Keys` menyertakan `transfer_date` agar input manual tgl 5 tidak memangkas `vhp_sync` historis tgl 2 untuk rute/barang sama, serta `selectEffectivePostedDay1To8Transfers` mencegah penjumlahan ganda `web_manual + vhp_sync` dan menormalisasi `item_code`.
  5. **Penyeragaman penuh format tanggal `DD/MM/YYYY`**: mengganti `formatDateTimeWIB` -> `formatDateTimeID` di `/data-sheets`, Dashboard (`hero-chart.tsx`), dan Marketing (`tiktok-ads-view.tsx`, `knowledgeAnalysisOriginText`), menyeragamkan `rangeText` dan `fmtDateShort` ke `DD/MM/YYYY` lintas Tab Ringkasan (`/`), `/data-sheets`, dan `/marketing`, serta memakai `to_char(..., 'DD/MM/YYYY')` di ringkasan audit log SQL (`0127`).

---

## Tambahan 16 Des 2026: Fokus Google Sheet DML Mulai 13/12/2026 & Pencocokan Pembelian VHP H+1 s.d. H+5 (`0131_dml_google_sheet_cleanup_dec13.sql`)

> [!IMPORTANT]
> **Status 16 Des 2026: TERPASANG di produksi (`fckrcmjcnfzqmyhdstwm`, ledger `20261216000100`, 15.15 WIB)**. Migrasi `0131_dml_google_sheet_cleanup_dec13.sql` telah membersihkan 9 lembar lama/kosong (`10 -> 1` lembar tersisa `13-12-26`, `1.326 -> 158` baris, 1 entri log permanen `dml_sheet_delete` tercatat, `NOTIFY pgrst, 'reload schema'`).

- **Perubahan aplikasi**:
  1. **Batas minimal Google Sheet DML `2026-12-13`** (`src/lib/sheets/dml-vhp-compare.ts`, `src/lib/sheets/sync.ts`, `src/app/(app)/data-sheets/page.tsx`): penarikan Google Sheet melewati tab `< 2026-12-13`, memperbaiki penghapusan tab `sheet` lama saat ada lembar `web` kosong, dan menghentikan pembukaan otomatis lembar DML Input Web (`ensureDmlDate = null`).
  2. **Pencocokan DML vs Pembelian VHP (H+1 s.d. H+5)** (`src/lib/sheets/dml-vhp-compare.ts`, `src/lib/sheets/queries.ts`, `src/app/(app)/data-sheets/dml-section.tsx`): setiap lembar DML tanggal `T` (mis. `13/12/2026`) dicocokkan terhadap pembelian VHP (`weekly_purchase_lines` + receiving hari berjalan `sheet_hk_movements` jenis `in_vhp` tanpa hitung ganda) pada rentang `T+1` s.d. `T+5` (mis. `14/12/2026 – 18/12/2026`), menampilkan tanggal tarik Google Sheet, periode VHP, status per barang (`Sesuai`, `Sebagian`, `Melebihi`, `Belum Dibeli`), daftar pembelian VHP di luar DML dengan kotak pencarian sendiri, progres per outlet, dan ekspor CSV rekonsiliasi.
- **Catatan konfigurasi opsional**:
  1. (Opsional, dianjurkan agar rapi) Perbarui variabel lingkungan `DML_MIN_LIST_DATE=2026-12-13` di Vercel & `.env.local` (kode juga sudah menegakkan batas minimal `2026-12-13`).

---

## Tambahan 22 Des 2026: Akun Auditor (`kukuh`) Akses Operasional Penuh Non-Admin, Dashboard P&L Eksekutif Mirip Direksi, dan Departemen `AUDITOR` (`0134_add_kukuh_auditor_access.sql`)

> [!IMPORTANT]
> **Status 22 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`fckrcmjcnfzqmyhdstwm`)** (`version = '20261222000100'`, `name = '0134_add_kukuh_auditor_access'`, mengikuti `0133_add_hera_all_in_access`).
> - **Provisi akun produksi**: akun `kukuh@sanghyang-analytics.local` dibuat melalui `scripts/ops/create-staff-accounts.mjs` (`Dibuat 1, dilewati 28, gagal 0`), profil `public.profiles` terisi otomatis oleh trigger `handle_new_auth_user` (`role = 'staff'`, `active = true`), arsip sandi terenkripsi AES-256-GCM tersimpan di `public.user_password_escrow`, dan login stateless `signInWithPassword` terverifikasi berhasil.

- **Perubahan skema & RLS (`supabase/migrations/0134_add_kukuh_auditor_access.sql`)**:
  1. Menambahkan `kukuh` pada `_can_edit_data_sheets(text)`, `_can_access_settings(text)` (ditolak sebagai non-developer/non-admin), dan `_can_read_all_mr()`.
  2. Menyemai `eng_user_access` untuk `kukuh` (`can_create_wo = true`, `can_engineer = false`, `can_view = true`, `updated_by = 'migration:0134'`) agar dapat melihat seluruh WO/RAB lintas departemen tanpa hak eksekusi teknisi Engineering.
  3. Memperluas `eng_jobs_department_check`, `eng_mr_department_check`, `eng_create_job`, dan `eng_create_dept_mr` dari 20 menjadi 21 departemen dengan tambahan kode `'AUDITOR'`.
- **Perubahan aplikasi (`src/lib/auth/capabilities.ts`, `src/lib/engineering/model.ts`, `scripts/ops/create-staff-accounts.mjs`)**:
  1. Menambahkan `kukuh` pada `STAFF_ACCESS` dengan `{ tier: "all_in", executivePnl: true }`: akses operasional penuh setara `demon` tanpa Pengaturan admin (halaman `/pengaturan` hanya menampilkan ubah password sendiri), panel Dashboard `/` menggunakan `ExecutivePnlDashboard` + `ExecutiveVhpPdfButton` (`/api/dashboard/export-vhp-pdf`) seperti Direksi tanpa Forecast (`farras` saja), Pantauan Harian aktif, Daily Inventory seluruh 20 gudang + DML dengan hak edit, Marketing penuh, serta lihat seluruh WO dan MR lintas departemen.
  2. Menambahkan opsi `{ id: "AUDITOR", label: "Auditor" }` pada `DEPARTMENTS` dan memetakan `kukuh: "AUDITOR"` di `USERNAME_DEFAULT_DEPARTMENT` sebagai departemen bawaan formulir Buat WO dan Buat MR.

---

## Tambahan 24 Des 2026: Penghapusan Akun `kukuh` dan Departemen `AUDITOR` Sesuai Permintaan Direksi (`0136_remove_kukuh_auditor_access.sql`)

> [!IMPORTANT]
> **Status 24 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`, termasuk uji kering rollback normalisasi baris `AUDITOR`, FK `weekly_meetings`, `user_password_escrow`, idempotensi 2x, dan keutuhan fungsi `0135`) serta Supabase produksi (`fckrcmjcnfzqmyhdstwm`, ledger `version = '20261224000100'`, `name = '0136_remove_kukuh_auditor_access'`, mengikuti `0135_dept_mr_followup_actions`).**

- **Audit baca-saja pra-migrasi Supabase produksi (`fckrcmjcnfzqmyhdstwm`, 24 Des 2026 via `SET TRANSACTION READ ONLY`)**:
  - `auth.users`: 1 baris (`id = 86662f5a-e1c5-461a-8df7-ad4b337d548b`, `email = kukuh@sanghyang-analytics.local`, `last_sign_in_at = 2026-12-24T11:05:32.160Z`, `auth.sessions = 0` pada pra-cek eksekusi).
  - `public.profiles`: 1 baris (`id = 86662f5a-e1c5-461a-8df7-ad4b337d548b`, FK `ON DELETE CASCADE` ke `auth.users`).
  - `public.user_password_escrow`: 1 baris (`username = 'kukuh'`, FK `ON DELETE CASCADE` ke `auth.users`).
  - `public.eng_user_access`: 1 baris (`username = 'kukuh'`).
  - Seluruh tabel transaksi/operasional/audit `public` (`eng_jobs`, `eng_material_requests`, `eng_job_events`, `eng_spk`, `eng_bapp`, `sheet_audit_logs`, `sheet_hk_movements`, `sheet_dml_lines`, `sheet_stock_transfers`, `weekly_meetings`, `pos_manual_menu_out_lines`, `social_promo_events`, `wa_bookings`, dst.): **0 baris** milik `kukuh` maupun berdepartemen `AUDITOR`.
  - **Penyelarasan nomor migrasi terhadap `origin/main` (`f388f20`)**: commit `f388f20` sudah memakai nomor `0135_dept_mr_followup_actions.sql` (`version = '20261222000200'`, menambah `_can_manage_dept_mr`, `eng_dept_mr_approved`, `eng_dept_mr_arrived`), sehingga migrasi penghapusan `kukuh`/`AUDITOR` dinomori **`0136_remove_kukuh_auditor_access.sql`** (`version = '20261224000100'`) agar berurutan bersih tanpa bentrok dengan `0135`.

- **Eksekusi & verifikasi produksi (zero-downtime & fail-closed, diterapkan sebelum push/deploy)**:
  1. **Migrasi atomik `supabase/migrations/0136_remove_kukuh_auditor_access.sql` diterapkan ke Supabase produksi (`fckrcmjcnfzqmyhdstwm`)** dalam satu transaksi (`27 statements`) bersama pencatatan ledger `version = '20261224000100'`, `name = '0136_remove_kukuh_auditor_access'`:
     - Mengembalikan `public._can_edit_data_sheets(text)`, `public._can_access_settings(text)`, dan `public._can_read_all_mr()` tanpa `kukuh`.
     - Menghapus baris `kukuh` dari `public.eng_user_access` dan `public.user_password_escrow`, menetralkan `public.weekly_meetings.created_by` bila merujuk ke `kukuh`, lalu menghapus akun `kukuh@sanghyang-analytics.local` dari `auth.users` (`ON DELETE CASCADE` ke `public.profiles`, `auth.identities`, `auth.sessions`).
     - Menormalisasi baris historis `department = 'AUDITOR'` (bila ada) di `public.eng_jobs` (OCC `version = version + 1`, `updated_at = now()`) dan `public.eng_material_requests` menjadi `OTHER` (`department_other = 'Auditor'`), mengembalikan `eng_jobs_department_check`, `eng_mr_department_check`, `eng_create_job`, dan `eng_create_dept_mr` ke 20 departemen resmi (tanpa `'AUDITOR'`), lalu memicu `NOTIFY pgrst, 'reload schema';`.
  2. **Bukti verifikasi pasca-migrasi produksi**:
     - Sisa baris: `auth.users = 0`, `auth.sessions = 0`, `public.profiles = 0`, `public.user_password_escrow = 0`, `public.eng_user_access = 0`, `public.eng_jobs (AUDITOR) = 0`, `public.eng_material_requests (AUDITOR) = 0`.
     - Katalog schema `public`: `0` fungsi `pg_proc`, `0` constraint `pg_constraint`, dan `0` policy `pg_policies` yang masih memuat `kukuh` atau `AUDITOR`.
     - Paritas MD5 8/8 fungsi (`_can_access_settings`, `_can_edit_data_sheets`, `_can_manage_dept_mr`, `_can_read_all_mr`, `eng_create_dept_mr`, `eng_create_job`, `eng_dept_mr_approved`, `eng_dept_mr_arrived`) identik 100% antara PostgreSQL lokal dan Supabase produksi; ketiga fungsi `0135_dept_mr_followup_actions` tetap utuh dengan MD5 persis sama.
     - Audit akun Auth (`scripts/ops/create-staff-accounts.mjs --dry-run`): `0 akun belum ada, 28 sudah ada` tanpa `kukuh`.
  3. **Commit & push ke `main` (memicu deploy Vercel `analytics.sanghyang.com`)**:
     - Menghapus `kukuh` dan opsi `executivePnl` dari `src/lib/auth/capabilities.ts`, menghapus `AUDITOR` dan `kukuh` dari `src/lib/engineering/model.ts`, menambahkan validasi fail-fast `VALID_DEPARTMENT_SET` serta normalisasi `department` pada `createEngJob` (`src/lib/actions/engineering.ts`), menghapus `kukuh` dari `scripts/ops/create-staff-accounts.mjs`, serta mempertahankan penuh fitur tombol lanjutan MR mandiri dari `f388f20` (`0135`).
     - Pasca deploy Vercel `READY`: login `kukuh@sanghyang-analytics.local` ditolak Supabase Auth; `/pengaturan` (`pengaturan-managed-users`) tidak memuat `kukuh`; dan formulir Buat WO (`/engineering/baru`), Buat RAB (`/engineering/baru?jenis=rab`), Buat MR (`/engineering/mr/baru`), serta dropdown saringan Riwayat WO/MR hanya menampilkan 20 departemen resmi tanpa `Auditor`.

---

## Tambahan 24 Des 2026 (Lanjutan): Perkerasan Helper Boolean RLS Anti-NULL (`0137_harden_boolean_rls_helpers_no_null.sql`)

> [!IMPORTANT]
> **Status 24 Des 2026: Diterapkan atomik & terverifikasi pada PostgreSQL lokal (`127.0.0.1:55432`) dan Supabase produksi (`fckrcmjcnfzqmyhdstwm`, ledger `version = '20261224180702'`, `name = '0137_harden_boolean_rls_helpers_no_null'`).**
> - **Verifikasi pasca-migrasi produksi**: `_can_access_data_sheet_store('gita', NULL) = false`, `_can_access_data_sheet_store('farras', NULL) = false`, `_eng_valid_photo_path(..., NULL::public.eng_jobs) = false`, dan 10/10 fungsi (`_can_manage_dept_mr`, `eng_dept_mr_approved`, `eng_dept_mr_arrived`, `_can_read_requester_wo`, `_can_read_mr`, `_can_access_data_sheet_store`, `_eng_access`, `_eng_valid_photo_path`, `_can_access_operational_data`, `_is_finite_non_negative`) terkunci `proconfig = ["search_path=\"\""]`.

- **Akar masalah yang ditutup**:
  1. `public._can_manage_dept_mr()` (`0135`) mengembalikan `NULL` (bukan `false`) untuk sesi JWT yatim tanpa baris `public.profiles` atau ketika `profiles.role IS NULL`. Di PL/pgSQL, pemeriksaan `if not public._can_manage_dept_mr()` bernilai falsy saat `NULL` sehingga tidak memicu `FORBIDDEN_ENG`.
  2. `public._can_read_requester_wo(text)` (`0128`) mengembalikan `NULL` ketika pemanggil berada di grup divisi dan pembuat WO berada di luar grup divisi (sehingga `public._can_read_mr(text)` ikut mengembalikan `NULL`).
  3. `public._can_access_data_sheet_store(text, text)` (`0122`) mengembalikan `NULL` jika `p_store IS NULL`, `public._eng_access(text)` (`0121`) mengembalikan `NULL` untuk akun baca-saja (`gm`) jika `p_flag IS NULL`, dan `public._eng_valid_photo_path(text, public.eng_jobs)` mengembalikan `NULL` jika `p_job IS NULL` saat `p_path` cocok pola regex.
  4. `public._can_access_operational_data(text)` dan `public._is_finite_non_negative(numeric)` belum mengunci `set search_path = ''`.
- **Urutan rollout produksi (dijalankan pemilik)**:
  1. Terapkan `supabase/migrations/0137_harden_boolean_rls_helpers_no_null.sql` secara atomik via `apply_migration` Supabase produksi (`fckrcmjcnfzqmyhdstwm`) dengan `name = '0137_harden_boolean_rls_helpers_no_null'` (mengikuti `0136_remove_kukuh_auditor_access`). Migrasi bersifat aditif/idempoten (`create or replace function`, tanpa DDL tabel dan tanpa downtime).
  2. Verifikasi pasca-migrasi produksi:
     - `SELECT public._can_access_data_sheet_store('gita', NULL), public._can_access_data_sheet_store('farras', NULL), public._eng_valid_photo_path('00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002/before-00000000-0000-4000-8000-000000000003.jpg', NULL::public.eng_jobs);` wajib menghasilkan `false, false, false` (bukan `NULL`).
     - Uji dalam transaksi `BEGIN ... ROLLBACK` sebagai sesi JWT yatim (`SET LOCAL ROLE authenticated`) dan sebagai `gm`: `public._can_manage_dept_mr()` dan `public._eng_access(NULL)` wajib mengembalikan `false` mutlak.
     - Periksa `pg_proc.proconfig` untuk kesepuluh fungsi (`_can_manage_dept_mr`, `eng_dept_mr_approved`, `eng_dept_mr_arrived`, `_can_read_requester_wo`, `_can_read_mr`, `_can_access_data_sheet_store`, `_eng_access`, `_eng_valid_photo_path`, `_can_access_operational_data`, `_is_finite_non_negative`) memuat `search_path=""`.

---

## Tambahan 26 Des 2026: Jadwal Sinkron VHP Cloud 1x/Hari (`01:17 WIB`) dan Paritas Penuh 12 Stream Tombol `"Tarik Data Sekarang"`

> [!IMPORTANT]
> **Status 26 Des 2026: Tanpa migrasi basis data; diterapkan melalui commit & push ke `origin/main` atas instruksi eksplisit pemilik.**

- **Penetapan jadwal otomatis tunggal VHP Cloud pada `01:17 WIB` (`.github/workflows/vhp-cloud-stream.yml`, koreksi atas `146f4e4` & `a405deb`)**:
  - Mengurangi `on.schedule` dari 4 slot harian (`01:17`, `09:17`, `15:17`, `20:17 WIB`) menjadi tepat **1 slot penuh setiap hari pada `01:17 WIB` (`cron: "17 18 * * *"`)** untuk seluruh 12 stream baca-saja (`--chunk-by-month --reconcile-prev-month`), menggantikan penetapan keliru `20:17 WIB` (`17 13 * * *`) pada `146f4e4` sesuai koreksi pemilik.
  - Pemicu manual `workflow_dispatch` tetap aktif penuh untuk tombol **"Tarik Data Sekarang"** di `/data-sheets` bila dibutuhkan pembaruan siang atau malam hari.
- **Paritas penuh 12 stream & keandalan polling tombol manual `"Tarik Data Sekarang"` (`src/lib/vhp-cloud/sync-trigger.ts`, `src/app/(app)/data-sheets/sync-button.tsx`)**:
  - Menambahkan stream ke-12 `finance` ke `VHP_FULL_SYNC_STREAMS` dan `VHP_MANUAL_SYNC_STREAMS` agar pemicu manual `workflow_dispatch` dari tombol `"Tarik Data Sekarang"` tidak lagi melompati stream `finance` (dibuktikan dari log produksi Run `51932895664` yang sebelumnya hanya menarik 11 stream).
  - Menyesuaikan polling latar `SyncButton` dari `150 × 4 dtk` (10 menit, selalu timeout sebelum run produksi 18–24 menit selesai) menjadi `210 × 10 dtk` (35 menit, plus guard anti tumpang tindih `inFlight`) dan memperbarui estimasi pesan menjadi `±15–25 menit` agar revalidasi dan refresh halaman otomatis benar-benar berjalan saat tarikan selesai.

---

## Tambahan 27 Des 2026: Jadwal Marketing Berbentuk Gantt Chart Hierarkis & Sinkronisasi Promo Media Sosial (`0138_marketing_schedule_gantt.sql`)

> [!IMPORTANT]
> **Status 27 Des 2026: SUDAH DITERAPKAN & TERVERIFIKASI pada PostgreSQL lokal (`127.0.0.1:55432`) maupun Supabase produksi (`fckrcmjcnfzqmyhdstwm`, ledger `supabase_migrations.schema_migrations` versi `20261227000100`, `relrowsecurity=true`, `relforcerowsecurity=true`, `anon=false`, helper anti-NULL/anti-UUID terverifikasi) atas instruksi eksplisit pemilik.**

- **Ruang lingkup skema (`supabase/migrations/0138_marketing_schedule_gantt.sql`)**:
  1. Menambahkan 2 helper boolean RBAC anti-NULL terkunci `set search_path = ''` yang selaras 100% dengan `src/lib/auth/capabilities.ts` (`canViewMarketingSchedule`, `canEditMarketingSchedule`):
     - `public._can_access_marketing_schedule(text)`: terbuka untuk seluruh akun aplikasi kecuali Direksi (`_is_dashboard_only_user`, yaitu `owner` dan `direksi`), fail-closed `false` untuk string kosong/`NULL`, alamat email eksternal mengandung `@`, serta UUID fallback.
     - `public._can_edit_marketing_schedule(text)`: terbuka untuk seluruh akun berizin akses kecuali akun baca-saja (`_is_readonly_user`, yaitu `gm`, `owner`, `direksi`).
  2. Membuat tabel `public.marketing_schedule_items` untuk Gantt Chart hierarkis (`parent_id` berjenjang sampai 4 tingkat, `depends_on_id`, kolom OCC `version >= 1`, `campaign_category text not null default ''` dengan constraint `CHECK` 16 kategori kanonis Promo & Event selaras `/marketing?bagian=insight-pasar&lihat=promo`, `is_archived boolean not null default false` untuk soft-archive item `social_sync` agar tidak hidup kembali saat sinkronisasi ulang, `source_type` `manual`/`social_sync`, `source_platform`, `source_ref`, `source_url` dengan constraint `CHECK` publik ketat menolak `localhost`, IP privat/loopback/metadata, `*.local`/`*.internal`, dan `user:pass@`, serta `user_edited`), lengkap dengan 3 indeks kueri, 1 partial unique index `uq_marketing_schedule_prop_source_ref (property_id, source_ref) where source_ref is not null` untuk idempotensi sinkronisasi promo media sosial tahun 2026+, serta klausa `ALTER TABLE` idempoten bagi basis data yang sempat menerapkan versi awal `0138`.
  3. Memasang trigger validasi `trg_validate_marketing_schedule_item` (`public._validate_marketing_schedule_item()`, `set search_path = ''`) dengan `pg_advisory_xact_lock(hashtext('marketing_schedule_tree:' || new.property_id::text))` per properti untuk menserialisasi validasi graf pada transaksi konkuren `READ COMMITTED`, melewati validasi aktif saat `new.is_archived = true`, mewajibkan `parent_id` & `depends_on_id` berstatus `is_archived = false`, memfilter `ancestors`/`descendants`/`dep_chain` pada baris aktif (`is_archived = false`), menolak siklus rekursif hierarki `parent_id` maupun ketergantungan `depends_on_id` (`CYCLE did SET is_cycle USING path`, `errcode = '23514'`), membatasi kedalaman breakdown maksimal 4 tingkat, dan menolak referensi induk/pendahulu lintas properti, serta trigger `trg_block_readonly_write` (`public._block_readonly_user_write()`).
  4. Mengaktifkan `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`, `REVOKE ALL FROM public, anon`, dan 4 policy (`select`, `insert`, `update`, `delete`) untuk peran `authenticated` terlingkup `auth_property_id()`.

- **Urutan rollout produksi (dijalankan pemilik)**:
  1. **Pra-cek ledger migrasi produksi (`fckrcmjcnfzqmyhdstwm`)**: pastikan `0137_harden_boolean_rls_helpers_no_null` sudah tercatat dan `public.marketing_schedule_items` belum ada (`SELECT to_regclass('public.marketing_schedule_items');`).
  2. **Terapkan migrasi `0138_marketing_schedule_gantt.sql`** secara atomik melalui `apply_migration` Supabase dengan `name = '0138_marketing_schedule_gantt'` (aditif penuh, tanpa perubahan tabel lama, tanpa downtime).
  3. **Verifikasi pasca-migrasi produksi**:
     ```sql
     -- 1. Pastikan helper anti-NULL, anti-email-eksternal, anti-UUID-fallback, & RBAC tepat
     SELECT
       public._can_access_marketing_schedule(NULL) AS acc_null,
       public._can_access_marketing_schedule('') AS acc_empty,
       public._can_access_marketing_schedule('gm@gmail.com') AS acc_ext_email,
       public._can_access_marketing_schedule('11111111-1111-4111-8111-111111111111') AS acc_uuid,
       public._can_access_marketing_schedule('owner') AS acc_owner,
       public._can_access_marketing_schedule('direksi') AS acc_direksi,
       public._can_access_marketing_schedule('gm') AS acc_gm,
       public._can_edit_marketing_schedule('gm') AS edit_gm,
       public._can_edit_marketing_schedule('gita') AS edit_gita,
       public._can_edit_marketing_schedule('fadil') AS edit_fadil;
     -- Harapan: false, false, false, false, false, false, true, false, true, true

     -- 2. Pastikan RLS + FORCE RLS aktif, hak anon dicabut, kolom is_archived & CHECK source_url terpasang, serta search_path terkunci
     SELECT relrowsecurity AS rls_on, relforcerowsecurity AS force_rls
     FROM pg_class WHERE oid = 'public.marketing_schedule_items'::regclass;

     SELECT column_name, data_type, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'marketing_schedule_items' AND column_name = 'is_archived';

     SELECT conname, pg_get_constraintdef(oid) AS def
     FROM pg_constraint
     WHERE conrelid = 'public.marketing_schedule_items'::regclass
       AND conname = 'marketing_schedule_items_source_url_check';

     -- 3. Uji kering penolakan URL lokal (http://localhost) pada CHECK source_url (wajib gagal 23514 lalu ROLLBACK)
     BEGIN;
     INSERT INTO public.marketing_schedule_items (
       property_id, outlet_key, item_kind, title, start_date, end_date, source_url
     )
     SELECT id, 'resort', 'promo', 'Uji Tolak Localhost', '2026-12-01'::date, '2026-12-02'::date, 'http://localhost:3001/admin'
     FROM public.properties
     ORDER BY created_at ASC
     LIMIT 1;
     -- Harapan: ERROR 23514 violates check constraint "marketing_schedule_items_source_url_check"
     ROLLBACK;

     SELECT
       has_table_privilege('anon', 'public.marketing_schedule_items', 'SELECT') AS anon_sel,
       has_table_privilege('authenticated', 'public.marketing_schedule_items', 'SELECT') AS auth_sel,
       has_table_privilege('service_role', 'public.marketing_schedule_items', 'SELECT') AS svc_sel;

     SELECT p.proname, p.proconfig
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         '_can_access_marketing_schedule',
         '_can_edit_marketing_schedule',
         '_validate_marketing_schedule_item'
       )
     ORDER BY p.proname;
     ```
  4. **Deploy kode aplikasi ke `main` (Vercel)** setelah migrasi `0138` aktif di produksi. Verifikasi rute `/jadwal-marketing` dan API `/api/marketing-schedule` menggunakan akun departemen (bisa baca & tulis), `gm` (hanya baca, mutasi 403), dan `owner`/`direksi` (halaman dialihkan ke `/`, API 403).

- **Rencana rollback (hanya atas keputusan pemilik)**:
  Bila rollback diperlukan, hapus juga baris ledger pada `supabase_migrations.schema_migrations` agar penerapan ulang `0138_marketing_schedule_gantt` di kemudian hari tidak tertolak oleh catatan migrasi lama:
  ```sql
  BEGIN;
  DROP TABLE IF EXISTS public.marketing_schedule_items;
  DROP FUNCTION IF EXISTS public._validate_marketing_schedule_item();
  DROP FUNCTION IF EXISTS public._can_edit_marketing_schedule(text);
  DROP FUNCTION IF EXISTS public._can_access_marketing_schedule(text);
  DELETE FROM supabase_migrations.schema_migrations
  WHERE name = '0138_marketing_schedule_gantt';
  NOTIFY pgrst, 'reload schema';
  COMMIT;
  ```

### Migrasi `0139_marketing_schedule_vhp_targets.sql`: Target Menu POS & Jenis Kamar VHP Cloud (Baca-Saja) di `/jadwal-marketing`

- **Tujuan:** Menambahkan kolom `vhp_targets` (`jsonb not null default '[]'::jsonb`, CHECK array maksimal 30 item) pada `public.marketing_schedule_items` agar setiap promo, event, dan program di `/jadwal-marketing` dapat ditautkan langsung ke daftar menu POS (`vhp_pos_articles`), jenis kamar (`zimkateg` + kapasitas non-OOO `available_by_type`), paket kamar, rate code, dan layanan FO resmi dari VHP Cloud secara **100% baca-saja** tanpa mengubah data VHP.
- **Sifat migrasi:** Aman tanpa waktu henti (`set local lock_timeout = '5s'`, nilai bawaan non-volatil `'[]'::jsonb`, CHECK dipasang `NOT VALID` lalu `VALIDATE CONSTRAINT` terpisah; seluruh kebijakan RLS `ENABLE` + `FORCE` dan trigger `_block_readonly_user_write` pada `marketing_schedule_items` tetap aktif).
- **Prasyarat & urutan rollout wajib:**
  1. Terapkan `supabase/migrations/0139_marketing_schedule_vhp_targets.sql` ke Supabase produksi (`fckrcmjcnfzqmyhdstwm`) **SEBELUM** melakukan push kode ke `origin/main` agar kueri runtime tidak menemui galat kolom `vhp_targets` belum tersedia.
  2. Catat baris ledger ke `supabase_migrations.schema_migrations` (`version = '20261227000200'`, `name = '0139_marketing_schedule_vhp_targets'`).
  3. Verifikasi baca-saja pasca-migrasi:
     ```sql
     SELECT column_name, data_type, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'marketing_schedule_items'
       AND column_name = 'vhp_targets';

     SELECT conname, convalidated, pg_get_constraintdef(oid) AS def
     FROM pg_constraint
     WHERE conrelid = 'public.marketing_schedule_items'::regclass
       AND conname = 'marketing_schedule_items_vhp_targets_check';
     ```
  4. Lakukan push kode ke `origin/main` (auto-deploy Vercel) dan verifikasi endpoint `/api/marketing-schedule/vhp-catalog` (401 anon, 403 `owner`/`direksi`, 200 akun operasional & `gm`).
- **Rencana rollback (hanya atas keputusan pemilik):**
  ```sql
  BEGIN;
  ALTER TABLE public.marketing_schedule_items
    DROP CONSTRAINT IF EXISTS marketing_schedule_items_vhp_targets_check;
  ALTER TABLE public.marketing_schedule_items
    DROP COLUMN IF EXISTS vhp_targets;
  DELETE FROM supabase_migrations.schema_migrations
  WHERE name = '0139_marketing_schedule_vhp_targets';
  NOTIFY pgrst, 'reload schema';
  COMMIT;
  ```

---

## Tambahan 28 Des 2026: Perbaikan Jadwal Sinkron VHP Cloud (`03:07 WIB` + Job Wait Terpisah 90 Menit)

> [!IMPORTANT]
> **Status 28 Des 2026: Sudah diterapkan ke `origin/main` tanpa migrasi basis data dan tanpa perubahan antarmuka web (`src/`). Jadwal cron dikunci ke `03:07 WIB` (`07 20 * * *`) sesuai keputusan eksplisit pemilik.**

- **Akar masalah data 27 Des 2026 belum masuk penuh pada 28 Des 2026 pukul 10:39 WIB**:
  1. Run terjadwal `vhp-cloud-stream.yml` (`52155715184`, cron lama `17 18 * * *` = `01:17 WIB`) berhasil dijalankan dan selesai `success` pada `2026-12-28 01:55–02:16 WIB`.
  2. Pemeriksaan baca-saja terhadap 88 hari berturut-turut laporan `NiteHist` (`read-nitehistbl.p` `rf=85` dan `rf=93`, `2026-10-01` s.d. `2026-12-27`) membuktikan Night Audit VHP Sanghyang dijalankan manual oleh staf hotel pada pagi hari, bukan otomatis pukul `00:00 WIB`:
     - Khusus tanggal bisnis `2026-12-27`: seluruh laporan Night Audit (`rf=10, 11, 25, 50, 52, 65, 70, 85, 93`) baru selesai pukul **`28/12/26 08:23 WIB`** (6 jam sesudah run `01:55 WIB` selesai).
     - Distribusi 88 hari (`2026-10-01` s.d. `2026-12-27`): paling cepat `04:13 WIB` (Okt) / `04:31 WIB` (Nov) / `06:02 WIB` (Des), median **`08:13 WIB`**, P90 `09:19 WIB`, P95 `09:40 WIB`, paling lambat **`10:31 WIB`**.
  3. Akibatnya, saat run `52155715184` (`2026-12-28 01:55–02:16 WIB`) berjalan, `read-todaybl.p` (`vhp_cloud_sync_state.business_date`) sudah mengembalikan `2026-12-28`, sedangkan **`htparam paramnr=87`** (`hotel_ci_date` pada `occupancy.live_room_day`) masih bertahan di `2026-12-27` dan `_resolve_latest_nitehist_date` (`NiteHist` `rf=85`/`rf=93`) berhenti di `2026-12-26`.
- **Perbaikan yang diterapkan (100% baca-saja VHP Cloud)**:
  1. **`.github/workflows/vhp-cloud-stream.yml`**: menetapkan slot harian tunggal sesuai keputusan pemilik pada **`03:07 WIB` (`07 20 * * *`)** dan memisahkan polling kesiapan Night Audit ke job tersendiri **`wait-night-audit`** (`if: github.event_name == 'schedule'`, `timeout-minutes: 115`, grup concurrency terpisah `vhp-cloud-night-audit-wait`, tanpa secret ingest Vercel, `--wait-night-audit-only --wait-night-audit-minutes 90 --wait-night-audit-interval 180`). Job utama **`stream-vhp-cloud`** (`needs: [wait-night-audit]`, `if: !cancelled() && (github.event_name != 'schedule' || needs.wait-night-audit.result == 'success')`, `timeout-minutes: 60`, grup concurrency `vhp-cloud-stream`) berjalan instan untuk tombol manual `workflow_dispatch` tanpa pernah terblokir saat job terjadwal sedang menunggu Night Audit.
  2. **`scripts/ops/vhp-cloud-sync-worker.py`**: menambahkan polling kondisi nyata baca-saja `_resolve_window_with_night_audit_wait` (plus flag `--wait-night-audit-only` dan helper `_read_hotel_ci_date`) sebelum memasuki `cloud_sync_cycle_cache()` yang memverifikasi seluruh syarat pasca-Night Audit sekaligus (`read-todaybl.p >= hari_ini_wib`, `htparam paramnr=87 hotel_ci_date >= hari_ini_wib` serta `> resolved_to`, `NiteHist rf=85`, dan `NiteHist rf=93` penutup), mencoba ulang gangguan transportasi sementara AppServer dalam batas tunggu sambil gagal cepat pada galat non-transient atau melewati deadline, menghentikan siklus dan retry secara bersih dengan kode keluar `143` saat menerima `SIGTERM`/`SIGINT`, serta fallback jujur berperingatan bila Night Audit melampaui batas tunggu 90 menit.
- **Catatan operasional**:
  - Data `2026-12-27` sudah masuk penuh ke produksi lewat run `#165` (`28 Des 2026 12:38–13:01 WIB`).
  - Bila staf menjalankan Night Audit di atas pukul `04:37 WIB` (melewati jendela tunggu 90 menit dari `03:07 WIB`), tombol manual **"Tarik Data Sekarang"** di `https://analytics.sanghyang.com/data-sheets` tetap dapat dipakai kapan saja untuk menarik seluruh 12 stream penuh.

---

## Tambahan 28 Des 2026: Akun `amy` (Role Setara `awi` Khusus `/data-sheets` & `/pengaturan`, Migrasi `0140`)

> [!IMPORTANT]
> **Status 28 Des 2026: Migrasi `0140_add_amy_data_sheets_all_in_access` (`20261228000100`) dan akun `amy@sanghyang-analytics.local` (`role = staff` + arsip sandi `user_password_escrow`) sudah diterapkan dan diverifikasi pada Supabase produksi (`fckrcmjcnfzqmyhdstwm`) atas instruksi pemilik.**

- **Tujuan:** Menambahkan akun baru `amy` (`amy@sanghyang-analytics.local`, role profil `staff`, kata sandi awal `123456`) yang memiliki hak `all_in` penuh di `/data-sheets` (identik dengan `awi`: seluruh 20 gudang + DML, edit/hapus, opname, Master Barang, OUT Kasir & COGS, CHECK COGS, dan tombol `Tarik Data Sekarang`) serta `/pengaturan` (ubah sandi sendiri), tetapi dibatasi ketat agar tidak melihat maupun mengakses Dashboard (`/`), P&L, Pantauan Harian, Jadwal Marketing, Engineering/WO/MR, Laporan Resort, Marketing, Knowledge Graph, Riwayat, maupun Pengaturan admin.
- **Sifat migrasi `0140_add_amy_data_sheets_all_in_access.sql`:** Aman tanpa waktu henti (`set local lock_timeout = '5s'`, seluruh helper boolean anti-NULL dan mengunci `set search_path = ''`, 0 temuan `fullstack_gate_bridge.py audit-sql --strict`, idempoten).
- **Urutan rollout produksi (hanya atas persetujuan pemilik):**
  1. Terapkan `supabase/migrations/0140_add_amy_data_sheets_all_in_access.sql` ke Supabase produksi (`fckrcmjcnfzqmyhdstwm`) melalui `apply_migration` dengan nama `0140_add_amy_data_sheets_all_in_access` **sebelum** atau bersamaan dengan deploy `origin/main`.
  2. Buat akun `amy@sanghyang-analytics.local` dengan kata sandi awal `123456` di Supabase Auth produksi melalui tombol **Tambah user** di `/pengaturan` (akun `farras`/`demon`, otomatis menulis `user_password_escrow`) atau melalui `node scripts/ops/create-staff-accounts.mjs` (lakukan `--dry-run` lebih dulu untuk memastikan hanya `amy` yang dibuat; trigger `handle_new_auth_user` otomatis membuat `public.profiles` dengan `role = 'staff'` dan properti Sanghyang).
  3. Verifikasi baca-saja pasca-migrasi di produksi:
     ```sql
     SELECT
       public._is_strict_data_sheets_only_user('amy') AS strict_amy,
       public._is_data_sheets_only_user('amy') AS simple_amy,
       public._can_edit_data_sheets('amy') AS edit_ds_amy,
       public._can_access_settings('amy') AS settings_amy,
       public._can_mutate_operational_data('amy') AS mut_op_amy,
       public._can_access_marketing_schedule('amy') AS mkt_sched_amy,
       public._can_access_data_sheet_store('amy', 'dml') AS dml_amy;
     -- Harapan: true, false, true, false, false, false, true
     ```
  4. Push perubahan kode ke `origin/main` (auto-deploy Vercel), lalu uji login sebagai `amy` / `123456`:
     - Masuk otomatis ke `/data-sheets`, menu kiri hanya menampilkan **Daily Inventory** dan **Pengaturan**.
     - Seluruh tab gudang, DML, Master Barang, OUT Kasir & COGS, CHECK COGS, ikon edit, dan tombol `Tarik Data Sekarang` aktif seperti `awi`, tanpa tombol Buat WO/MR maupun Pantauan GM.
     - Membuka `/pengaturan` hanya menampilkan formulir ubah kata sandi sendiri.
     - Membuka `/`, `/jadwal-marketing`, `/marketing`, `/pantauan-harian`, `/engineering/baru`, `/laporan-resort`, `/riwayat`, atau `/knowledge-graph` langsung dialihkan kembali ke `/data-sheets`.
- **Rencana rollback (hanya atas keputusan pemilik):**
  1. Nonaktifkan/hapus akun `amy@sanghyang-analytics.local` dari Supabase Auth + `public.user_password_escrow` bila diminta.
  2. Kembalikan helper SQL & RPC ke definisi `0094`/`0098`/`0121`/`0136`/`0137`/`0138` (`_can_edit_data_sheets`, `_can_access_settings`, `_can_mutate_operational_data`, `_eng_access`, `eng_set_user_access`, `_can_read_requester_wo`, `_can_read_all_mr`, `_can_manage_dept_mr`, `_can_access_marketing_schedule`, `replace_wa_bookings`, `upsert_tiktok_ads_report`, policy `eng_user_access_read`, serta policy `_read` pada tabel Marketing, Konfigurasi/Target, P&L, dan `weekly_*`), lalu `DROP FUNCTION IF EXISTS public._is_strict_data_sheets_only_user(text);` dan hapus entri `0140_add_amy_data_sheets_all_in_access` dari `supabase_migrations.schema_migrations` diikuti `NOTIFY pgrst, 'reload schema';`.



---

## Tambahan 28 Des 2026: Penghapusan Akun `owner` (Migrasi Aman ke `direksi`, `0141`) & Pengaman Perpindahan Tahun (`0142`)

> [!IMPORTANT]
> **Status 28 Des 2026: Sudah diverifikasi di PostgreSQL lokal (`127.0.0.1:55432`) dan diterapkan ke Supabase produksi (`fckrcmjcnfzqmyhdstwm`, ledger `20261228000200` dan `20261228000300`) bersamaan dengan rilis kode ke `origin/main` (seluruh pasca-cek lulus 100%).**

### 1. Migrasi `0141_remove_owner_account_migrate_to_direksi.sql`
- **Tujuan:** Menghapus akun `owner` sesuai permintaan pemilik karena akun `direksi` sudah ada sebagai satu-satunya akun resmi Direksi (khusus Dashboard P&L `/` dan ubah sandi sendiri di `/pengaturan`).
- **Mekanisme anti-lockout & kelengkapan GoTrue (idempoten):**
  - **Kasus 1 (`owner@sanghyang-analytics.local` ada, `direksi@sanghyang-analytics.local` belum ada — kondisi aktual produksi):**
    - Memperbarui `auth.users.email` in-place menjadi `'direksi@sanghyang-analytics.local'`, memastikan `email_confirmed_at = coalesce(email_confirmed_at, now())`, memperbarui `raw_user_meta_data` bila memuat key `'email'`, serta membersihkan kolom alur ganti email GoTrue (`email_change`, `email_change_token_new`, `email_change_token_current`, `email_change_confirm_status`, `email_change_sent_at`) secara kondisional berbasis `information_schema.columns` sehingga `id` (`4a13c4ef-e815-461a-a57f-dc7e2f446a80`), `encrypted_password`, dan `public.profiles` tetap utuh.
    - Memperbarui `auth.identities` pada `provider = 'email'`: menetapkan `identity_data` (`email`, `sub`, `email_verified = true`) tanpa menyentuh kolom generated `email` secara langsung, serta memperbarui `provider_id` dari `'owner@sanghyang-analytics.local'` ke UUID akun (bila kolom `provider_id` tersedia).
    - Mencabut seluruh sesi aktif (`auth.sessions`) dan refresh token (`auth.refresh_tokens`) milik akun `owner` secara kondisional agar tidak ada sesi/token lama yang bertahan.
    - Memigrasikan baris `public.user_password_escrow` dari `username = 'owner'` menjadi `'direksi'` (dengan `version = version + 1`), serta menghapus baris `public.eng_user_access` milik `'owner'`.
  - **Kasus 2 (keduanya sudah ada atau ada sisa `owner`):** mencabut `auth.sessions` dan `auth.refresh_tokens`, membersihkan `eng_user_access`, `user_password_escrow`, men-NULL-kan `weekly_meetings.created_by`, lalu menghapus baris `owner@sanghyang-analytics.local` dari `auth.users`.
  - Memperbarui 3 helper boolean RLS anti-NULL terkunci `set search_path = ''`:
    - `public._is_dashboard_only_user(text)` -> `in ('direksi')`
    - `public._is_readonly_user(text)` -> `in ('gm', 'direksi')`
    - `public._can_access_settings(text)` -> menghapus `'owner'` dari daftar staf `not in (...)`, serta menolak eksplisit email eksternal (`@`), pola UUID fallback, dan username pensiun `'owner'`.
- **Pengaman lapisan aplikasi (`username.ts`, `capabilities.ts`, `role.ts`, `proxy.ts`):**
  - `RETIRED_USERNAMES` (`owner`, `kukuh`) ditolak fail-closed di `proxy.ts` (401 untuk `/api/*`, 307 ke `/login` untuk halaman), `currentUser()` (mengembalikan `null`), `getUserCapabilities()`, serta `isReservedUsername()` (memblokir pembuatan ulang akun pensiun di `/pengaturan`).

### 2. Migrasi `0142_year_rollover_voucher_pk_and_stock_guards.sql`
- **Tujuan:** Mengamankan perpindahan tahun (`2026 -> 2027` dan tahun-tahun berikutnya) pada arsip voucher GL VHP dan Daily Inventory, sekaligus memperkeras helper akses gudang stok.
- **Perubahan skema & RPC:**
  1. `public.vhp_report_gl_vouchers`: mengubah primary key secara idempoten dari `(property_id, jnr)` menjadi `(property_id, entry_date, jnr)` (dilindungi `set local lock_timeout = '5s'`; PostgreSQL tidak mendukung `NOT VALID` pada `PRIMARY KEY`) sehingga reset nomor `jnr` saat Close Year VHP tidak menimpa voucher tahun sebelumnya.
  2. `public._can_access_data_sheet_store(text, text)`: mempertahankan seluruh matriks akun `0137` / `STAFF_ACCESS` dan menambahkan penolakan segera di awal untuk string kosong, `p_store IS NULL`, email eksternal (`@`), pola UUID fallback, serta username pensiun `'owner'`.
  3. `public.recalc_web_stock_month`: menghapus batas kaku `v_guard > 24` yang keluar diam-diam; menaikkan batas aman menjadi 600 bulan (50 tahun) dan melempar exception eksplisit `'ROLLOVER_GUARD_EXCEEDED'` jika terlampaui (Zero Fallback), sambil mempertahankan seluruh fitur `0126`.
  4. `public.upsert_web_stock_item`: mengunci `set search_path = ''`, menambahkan guard awal anti-email-eksternal/anti-UUID/anti-`'owner'`, mempertahankan seluruh fitur `0114` (`p_content`, `p_last_price`), serta mengizinkan sunting item eksisting dengan `stock_awal` negatif warisan carry-over bulan sebelumnya selama `p_stock_awal = v_existing.stock_awal` (tetap menolak input negatif baru yang berbeda).
  5. Menambahkan RPC `public.open_web_stock_months_batch(p_stores text[], p_target_month date) returns text[]` (`security definer`, `set search_path = ''`, hak eksekusi khusus `authenticated`) dengan validasi autentikasi, guard awal anti-email-eksternal/anti-UUID/anti-`'owner'` (`42501`), anti-read-only, anti-bulan-masa-depan WIB, penolakan array multi-dimensi atau panjang > 40 (`INVALID_STORES_BATCH`), urutan kunci advisory alfabetis (anti-deadlock), cek `_can_access_data_sheet_store`, syarat sudah memiliki bulan sebelumnya, penerusan `p_system_actor = null` agar audit log mencatat aktor sesi asli, dan idempoten.

### 3. Urutan Rollout Aman ke Produksi (Dijalankan Pemilik)
> [!WARNING]
> **Urutan wajib:** Terapkan `0141` dan `0142` di Supabase produksi (`fckrcmjcnfzqmyhdstwm`) **tepat sebelum atau bersamaan** dengan deploy kode baru ke `origin/main`.
> - Bila kode baru (tanpa `LOGIN_ALIAS_TO_EMAIL`) dideploy sebelum `0141`, login username `direksi` akan mencari `direksi@sanghyang-analytics.local` sebelum email di `auth.users` berpindah dari `owner@sanghyang-analytics.local`.
> - Bila `0142` mengubah PK `vhp_report_gl_vouchers` menjadi `(property_id, entry_date, jnr)` saat sinkronisasi VHP lama masih berjalan, worker lama akan gagal dengan **SQLSTATE `42P10`** (`there is no unique or exclusion constraint matching the ON CONFLICT specification`). Pastikan **0 run aktif `vhp-cloud-stream.yml`** sebelum menerapkan `0142`, dan deploy kode ingest VHP (`ON CONFLICT (property_id, entry_date, jnr)`) segera setelah migrasi.
> - **Login ulang Direksi & cache dropdown login:** `0141` mencabut otomatis seluruh sesi dan refresh token lama milik `owner` sehingga pengguna `direksi` **wajib login ulang secara bersih** pasca cutover (memakai username `direksi` dan sandi lama Direksi). Daftar dropdown username di halaman `/login` menggunakan cache `revalidate: 300` (maksimal **5 menit**), sehingga nama `owner` akan hilang otomatis paling lambat 5 menit setelah migrasi atau langsung hilang setelah admin membuka aksi user di `/pengaturan`.

1. **Pra-cek workflow GitHub Actions (`vhp-cloud-stream.yml` = 0 run aktif):**
   ```bash
   gh run list --workflow=vhp-cloud-stream.yml --status=in_progress --limit 5
   gh run list --workflow=vhp-cloud-stream.yml --status=queued --limit 5
   # Pastikan keduanya kosong (0 run aktif) sebelum menjalankan migrasi 0142 agar tidak memicu SQLSTATE 42P10.
   ```
2. **Pra-cek baca-saja produksi (ledger & kolom GoTrue):**
   ```sql
   SELECT version, name FROM supabase_migrations.schema_migrations
   WHERE name IN ('0140_add_amy_data_sheets_all_in_access', '0141_remove_owner_account_migrate_to_direksi', '0142_year_rollover_voucher_pk_and_stock_guards')
   ORDER BY version;

   SELECT
     u.id,
     u.email,
     u.email_confirmed_at,
     u.raw_user_meta_data,
     u.email_change,
     u.email_change_confirm_status,
     i.provider_id,
     i.identity_data ->> 'email' AS identity_email,
     (SELECT count(*) FROM auth.sessions s WHERE s.user_id = u.id) AS active_sessions
   FROM auth.users u
   LEFT JOIN auth.identities i ON i.user_id = u.id AND i.provider = 'email'
   WHERE lower(trim(u.email)) IN ('owner@sanghyang-analytics.local', 'direksi@sanghyang-analytics.local');
   ```
3. **Terapkan migrasi `0141_remove_owner_account_migrate_to_direksi.sql`** lewat `apply_migration` Supabase dengan `name = '0141_remove_owner_account_migrate_to_direksi'`.
4. **Terapkan migrasi `0142_year_rollover_voucher_pk_and_stock_guards.sql`** lewat `apply_migration` Supabase dengan `name = '0142_year_rollover_voucher_pk_and_stock_guards'`.
5. **Verifikasi baca-saja pasca-migrasi produksi:**
   ```sql
   -- Verifikasi 0141: owner hilang, direksi utuh lengkap dengan kolom GoTrue & 0 sesi lama tersisa
   SELECT
     u.id,
     u.email,
     u.email_confirmed_at,
     u.raw_user_meta_data,
     u.email_change,
     u.email_change_token_new,
     u.email_change_token_current,
     u.email_change_confirm_status,
     u.email_change_sent_at,
     p.role,
     i.provider_id,
     i.identity_data ->> 'email' AS identity_email,
     i.identity_data ->> 'sub' AS identity_sub,
     i.identity_data ->> 'email_verified' AS identity_email_verified,
     (SELECT count(*) FROM auth.sessions s WHERE s.user_id = u.id) AS active_sessions
   FROM auth.users u
   LEFT JOIN public.profiles p ON p.id = u.id
   LEFT JOIN auth.identities i ON i.user_id = u.id AND i.provider = 'email'
   WHERE lower(trim(u.email)) IN ('owner@sanghyang-analytics.local', 'direksi@sanghyang-analytics.local');
   -- Harapan: 1 baris (direksi@sanghyang-analytics.local), email_confirmed_at terisi, email_change = '',
   -- email_change_confirm_status = 0, email_change_sent_at IS NULL, provider_id = u.id::text,
   -- identity_email = 'direksi@sanghyang-analytics.local', identity_email_verified = 'true', active_sessions = 0.

   SELECT
     public._is_dashboard_only_user('direksi') AS do_direksi,
     public._is_dashboard_only_user('owner') AS do_owner,
     public._is_readonly_user('gm') AS ro_gm,
     public._is_readonly_user('direksi') AS ro_direksi,
     public._is_readonly_user('owner') AS ro_owner,
     public._can_access_settings('direksi') AS set_direksi,
     public._can_access_settings('owner') AS set_owner,
     public._can_access_settings('attacker@gmail.com') AS set_ext,
     public._can_access_settings('amy') AS set_amy,
     public._can_access_data_sheet_store('owner', 'hk') AS ds_owner,
     public._can_access_data_sheet_store('attacker@gmail.com', 'hk') AS ds_ext;
   -- Harapan: true, false, true, true, false, false, false, false, false, false, false

   -- Verifikasi 0142: PK baru vhp_report_gl_vouchers & fungsi baru + search_path='' + privilege minimum
   SELECT conname, pg_get_constraintdef(oid) AS def
   FROM pg_constraint
   WHERE conrelid = 'public.vhp_report_gl_vouchers'::regclass AND contype = 'p';
   -- Harapan: PRIMARY KEY (property_id, entry_date, jnr)

   SELECT proname, proconfig
   FROM pg_proc
   WHERE pronamespace = 'public'::regnamespace
     AND proname IN ('_can_access_data_sheet_store', 'recalc_web_stock_month', 'upsert_web_stock_item', 'open_web_stock_months_batch')
   ORDER BY proname;

   SELECT
     has_function_privilege('anon', 'public.open_web_stock_months_batch(text[],date)', 'EXECUTE') AS anon_batch,
     has_function_privilege('authenticated', 'public.open_web_stock_months_batch(text[],date)', 'EXECUTE') AS auth_batch,
     has_function_privilege('service_role', 'public.open_web_stock_months_batch(text[],date)', 'EXECUTE') AS svc_batch;
   -- Harapan: false, true, false
   ```
6. **Deploy kode baru ke `origin/main` (Vercel)** segera setelah langkah 3–5 selesai, lalu minta pengguna `direksi` melakukan **login ulang bersih** memakai username `direksi` dengan sandi lama Direksi (harus langsung masuk ke Dashboard P&L eksekutif `/` tanpa perlu reset sandi) dan pastikan `owner` tidak lagi tampil di daftar akun login (setelah cache `revalidate: 300` berakhir maks 5 menit) maupun di Pengaturan.

### 4. Rencana Rollback (Hanya Atas Keputusan Pemilik)
- **Rollback `0141`**: bila diperlukan, kembalikan `auth.users.email` dan `auth.identities.identity_data->>'email'` untuk UUID `4a13c4ef-e815-461a-a57f-dc7e2f446a80` ke `'owner@sanghyang-analytics.local'`, kembalikan `user_password_escrow.username` ke `'owner'`, pulihkan definisi `0120`/`0140` untuk `_is_dashboard_only_user`, `_is_readonly_user`, dan `_can_access_settings`, lalu hapus baris `0141_remove_owner_account_migrate_to_direksi` dari `supabase_migrations.schema_migrations`.
- **Rollback `0142`**: `DROP FUNCTION IF EXISTS public.open_web_stock_months_batch(text[], date);`, kembalikan `_can_access_data_sheet_store` ke `0137`, `recalc_web_stock_month` ke `0126`, `upsert_web_stock_item` ke `0114`, PK `vhp_report_gl_vouchers` ke `(property_id, jnr)` (hanya bila belum ada `jnr` ganda lintas tahun), lalu hapus baris `0142_year_rollover_voucher_pk_and_stock_guards` dari `supabase_migrations.schema_migrations` diikuti `NOTIFY pgrst, 'reload schema';`.

---

## Rollout 30 Desember 2026: Kolom Departemen Resmi Profil & Ekspor Excel Outgoing Pantauan Harian (`0143`)

### 1. Ringkasan Perubahan
- **Migrasi baru (aditif, tanpa waktu henti):** `supabase/migrations/0143_profiles_department_label.sql`
  - Menambahkan kolom nullable `department text` pada `public.profiles` disertai constraint panjang (`NOT VALID` -> `VALIDATE CONSTRAINT`, `lock_timeout = '5s'`).
  - Menambahkan fungsi `public._default_department_label(p_username text)` yang sinkron 1:1 dengan `STAFF_ACCESS.departmentLabel` (termasuk **`amy` = `'Cost Control'`**, `supomo` = `'D''Bar'`, `vino`/`fadli` = `'DBC'`, `farras`/`demon` = `'Developer / IT'`, `awi`/`trian`/`hera` = `'Manajemen Operasional'`).
  - Mengisi ulang (`backfill`) secara idempoten seluruh baris `public.profiles` yang `department`-nya masih kosong dan memperbarui trigger `public.handle_new_auth_user()` agar akun baru otomatis terisi departemen bawaan.
  - Memasang trigger `trg_protect_profile_privileged_columns` pada `public.profiles` agar sesi `authenticated`/`anon` tidak dapat mengubah kolom `role`, `active`, `property_id`, maupun `department`.
  - Menambahkan RPC baca-saja `public.list_property_user_departments(p_property_id uuid)` khusus `service_role` (`REVOKE ALL FROM public, anon, authenticated`) agar server aplikasi membaca departemen dari database tanpa melonggarkan RLS `profiles_select_self`.
- **Kompatibilitas sebelum migrasi:** Kode aplikasi di Vercel tetap berjalan aman sebelum `0143` dieksekusi di produksi (memakai peta kanonik `STAFF_ACCESS.departmentLabel` dengan `amy = 'Cost Control'`), lalu otomatis memakai nilai database begitu `0143` diterapkan.

### 2. Urutan Eksekusi di Supabase Produksi (`fckrcmjcnfzqmyhdstwm`)
1. Terapkan `supabase/migrations/0143_profiles_department_label.sql` melalui `apply_migration` (atau satu blok transaksi tunggal `BEGIN; ... COMMIT;` agar `set local lock_timeout = '5s'` aktif penuh dan tercatat otomatis di `supabase_migrations.schema_migrations`).
2. Verifikasi hasil baca-saja:
   ```sql
   SELECT
     public._canonical_app_username(u.email) AS username,
     p.department
   FROM public.profiles p
   JOIN auth.users u ON u.id = p.id
   WHERE public._canonical_app_username(u.email) IS NOT NULL
   ORDER BY username;
   -- Harapan: amy = 'Cost Control', supomo = 'D''Bar', vino = 'DBC', fadli = 'DBC',
   -- farras = 'Developer / IT', trian/awi/hera = 'Manajemen Operasional', dst.

   SELECT proname, proconfig
   FROM pg_proc
   WHERE pronamespace = 'public'::regnamespace
     AND proname IN (
       '_canonical_app_username',
       '_default_department_label',
       'handle_new_auth_user',
       '_protect_profile_privileged_columns',
       'list_property_user_departments'
     )
   ORDER BY proname;
   -- Harapan: seluruh 5 fungsi memiliki search_path=""

   SELECT
     has_function_privilege('anon', 'public.list_property_user_departments(uuid)', 'EXECUTE') AS anon_exec,
     has_function_privilege('authenticated', 'public.list_property_user_departments(uuid)', 'EXECUTE') AS auth_exec,
     has_function_privilege('service_role', 'public.list_property_user_departments(uuid)', 'EXECUTE') AS svc_exec;
   -- Harapan: false, false, true
   ```

### 3. Rencana Rollback (Hanya Atas Keputusan Pemilik)
- `DROP FUNCTION IF EXISTS public.list_property_user_departments(uuid);`
- `DROP TRIGGER IF EXISTS trg_protect_profile_privileged_columns ON public.profiles;`
- `DROP FUNCTION IF EXISTS public._protect_profile_privileged_columns();`
- Kembalikan `public.handle_new_auth_user()` ke definisi `0000_core_foundation.sql`, hapus `public._default_department_label(text)` dan `public._canonical_app_username(text)`, lalu (opsional, setelah seluruh aplikasi berhenti membacanya) `ALTER TABLE public.profiles DROP COLUMN IF EXISTS department;` dan hapus entri `0143_profiles_department_label` dari `supabase_migrations.schema_migrations` diikuti `NOTIFY pgrst, 'reload schema';`.

---

## Rollout 30 Desember 2026: Perluasan Akses Daily Inventory Pengguna `romi` ke d'Bar & DBC (`0144`)

### 1. Ringkasan Perubahan
- **Migrasi baru (idempoten, tanpa waktu henti):** `supabase/migrations/0144_romi_bar_dbc_access.sql`
  - Memperbarui `public._can_access_data_sheet_store(text, text)` agar cabang `'romi'` mengizinkan `'spa'`, `'bar'`, dan `'dbc'` (tetap menolak seluruh gudang lain, `dml`, email eksternal `@`, UUID, `'owner'`, dan `'kukuh'`).
  - Memperbarui `public._default_department_label(text)` untuk `'romi'` menjadi `'SPA, D''Bar & DBC'` serta menyinkronkan kolom `public.profiles.department` (dan `updated_at`) milik `romi@sanghyang-analytics.local` bila masih kosong atau bernilai `'SPA'` (case-insensitive).
- **Aplikasi (`src/lib/auth/capabilities.ts`):** memperbarui `STAFF_ACCESS.romi` ke `stores: ["spa", "bar", "dbc"]` dan `departmentLabel: "SPA, D'Bar & DBC"`, sehingga tab **d'Bar Store**, **Dragon Beach Club (DBC)**, dan **Spa** beserta notifikasi lonceng Outgoing ketiganya tampil otomatis di `/data-sheets`.

### 2. Verifikasi Baca-Saja Pasca-Migrasi di Produksi
```sql
SELECT
  public._can_access_data_sheet_store('romi', 'spa') AS romi_spa,
  public._can_access_data_sheet_store('romi', 'bar') AS romi_bar,
  public._can_access_data_sheet_store('romi', 'dbc') AS romi_dbc,
  public._can_access_data_sheet_store('romi', 'main') AS romi_main,
  public._can_access_data_sheet_store('romi', 'dml') AS romi_dml,
  public._default_department_label('romi') AS romi_dept;
-- Harapan: true, true, true, false, false, 'SPA, D''Bar & DBC'
```

### 3. Rencana Rollback (Hanya Atas Keputusan Pemilik)
- Kembalikan cabang `'romi'` pada `public._can_access_data_sheet_store(text, text)` ke `return p_store in ('spa');`, kembalikan `public._default_department_label('romi')` ke `'SPA'`, jalankan `UPDATE public.profiles p SET department = 'SPA' FROM auth.users u WHERE p.id = u.id AND public._canonical_app_username(u.email) = 'romi';`, lalu hapus entri `0144_romi_bar_dbc_access` dari `supabase_migrations.schema_migrations` diikuti `NOTIFY pgrst, 'reload schema';`.
