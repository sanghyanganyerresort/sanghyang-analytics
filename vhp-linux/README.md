# e1-VHP Ubuntu (`vhp-linux`): Cloud Read-Only API, Headless Streamer & MCP Server

Konektor baca-saja (100% read-only), API modern (`/api/v1`), headless data streamer, dan server MCP standar (`stdio` + Stateless Streamable HTTP `/mcp`) untuk e1-VHP Sanghyang Indah Spa Resort di Ubuntu.

## Prinsip keselamatan data (nol kehilangan data lokal maupun cloud)

- **100% murni VHP Cloud Read-Only**: seluruh data operasional (DRR/FO Turnover, POS Restaurant Journal, FO Transaction Journal, Inventory Receiving `RCV To GL`, master kamar/kategori/segmen/departemen/artikel/pemasok/gudang, reservasi aktif, folio, GL COA/Journal, dan AR Debitor) ditarik langsung dari VHP Cloud AppServer (`54.151.254.231:3101`). Tidak ada satu pun berkas ekspor lokal (`Output File.txt`, `vhpprint.txt`, `fo-excel/DRR-SHY.xls`, `VHP.xls`) yang diimpor atau dipakai oleh `vhp-linux`.
- **Berkas Windows e1-VHP asli tidak pernah disentuh**: `VHP_READONLY_WINDOWS_SOURCE=true` hanya membaca metadata struktural REA (`localDB/vhp.d1`, `vhplib/`, `config/`, `LNL/`) secara baca-saja, atau memuat snapshot katalog portabel `data/rea_catalog_readonly.json` (nol PII, nol ekspor) saat berjalan mandiri di proyek lain seperti `sanghyang-analytics`.
- **Allowlist ketat baca-saja di Python & Java**:
  - Dari katalog penuh **139 prosedur `read-*bl.p`** hasil REA `vhplib/BL/vhpbl.pl`, **133 prosedur** terverifikasi aman dieksekusi baca-saja ke AppServer (dengan `read-gl-acctbl.p` dibatasi ketat pada `case-type` 1..7 karena `case-type=8` mengeksekusi `DELETE gl-acct` pada biner r-code).
  - **6 prosedur berisiko tulis diblokir keras** di Python (`bl_contracts.py` / `cloud_client.py`) dan Java (`OpenEdgeDirectRunner.java` / `OpenEdgeReadOnlyBridge.java`) sebelum membuka koneksi:
    - `read-checklistbl.p`: memiliki 21 `INPUT TEMP-TABLE`, 0 `OUTPUT`, dan 21 tabel DB berflag `CREATE` (`0x304`); dipakai `read-checklistui.r` untuk membuat master di Cloud DB.
    - `read-onlinetaxbl.p`: membuka `nbuff` (`nitehist`) dengan `EXCLUSIVE-LOCK` (`0x08000000`), `ASSIGN`, dan memanggil `nt-onlinetax.p` (`DPPBRI.LOG`).
    - `read-bill-line1bl.p`: membuka `sourcetext` & `desttext` berflag `CREATE` (`0x304`), `ASSIGN`, dan `NEXT-VALUE(seq_texts)` lewat `TRANSLATEEXTENDED` (pakai `read-bill-linebl.p` yang 100% baca-saja).
    - `read-mc1-btn-exitbl.p`: membuka `sourcetext` & `desttext` berflag `CREATE` (`0x304`), `ASSIGN`, dan `NEXT-VALUE(seq_texts)` lewat `TRANSLATEEXTENDED`.
    - `read-countersbl.p`: membuka tabel `counters` dengan `EXCLUSIVE-LOCK` (`0x08000000`) dan `ASSIGN` pada `case-type=2`.
    - `read-akt-custbl.p`: membuka tabel `akt-cust` dengan `EXCLUSIVE-LOCK` dan mengeksekusi `DELETE akt-cust` (`0x3a`) pada `case-type=2`.
- **Autentikasi sah & redaksi sandi**: menggunakan kredensial akun VHP sah pemilik di `.env` (via stdin, nol di argv/log) dan menyamarkan seluruh kolom sandi (`usercode`, `mapi-password`, `passwort`, `password`, `passwd`, `_password`, `_pwd`, `_db-mac-key`, `pin-code`, `memousercode`) secara rekursif pada seluruh respons HTTP dan MCP.

## Server MCP (JSON-RPC 2.0: `stdio` & Stateless Streamable HTTP `/mcp`)

Menyediakan **16 tools**, **4 resources**, dan **2 prompts** agar agen AI (di `e1-vhp` maupun `sanghyang-analytics`) mengetahui seluruh kontrak 139 API VHP Cloud (termasuk domain level pemilik seperti GL COA, GL Journal, AR Debitor, dan 22 laporan Night Audit yang disembunyikan menu UI operator) dan dapat menarik data stream langsung tanpa ekspor/impor manual:

- Katalog & inspeksi: `vhp_cloud_status`, `vhp_list_cloud_procedures`, `vhp_get_procedure_contract`, `vhp_inspect_schema`, `vhp_get_access_matrix`
- Eksekusi baca-saja generik (133 prosedur aman; `read-gl-acctbl.p` dibatasi `case-type` 1..7): `vhp_call_cloud_procedure`, `vhp_call_cloud_batch`
- Streaming domain murni Cloud: `vhp_stream_fo_turnover`, `vhp_stream_pos_journal`, `vhp_stream_fo_journal`, `vhp_stream_inventory_receiving`, `vhp_stream_reservations_and_occupancy`, `vhp_stream_finance_gl_ar`, `vhp_stream_night_audit_report`
- Cache lokal SQLite: `vhp_sync_local_cache`, `vhp_query_local_cache`

## Cara menjalankan di Ubuntu

1. **Server MCP (`stdio`) untuk agen AI**:
   ```bash
   ./run-vhp-mcp.sh
   ```
2. **Server API + MCP HTTP (`/mcp`) mode headless (tanpa UI web HTML)**:
   ```bash
   ./run-vhp-headless-api.sh
   ```
3. **Sinkronisasi penuh 1:1 murni VHP Cloud ke cache SQLite lokal**:
   ```bash
   PYTHONPATH=. python3 -m vhp_linux.cli sync-cloud
   ```
4. **Stream JSON langsung ke stdout (untuk cron / pipeline `sanghyang-analytics`)**:
   ```bash
   PYTHONPATH=. python3 -m vhp_linux.cli stream fo-turnover
   PYTHONPATH=. python3 -m vhp_linux.cli stream pos-journal --date-from 2026-12-01 --date-to 2026-12-04
   PYTHONPATH=. python3 -m vhp_linux.cli stream fo-journal --date-from 2026-12-01 --date-to 2026-12-04
   PYTHONPATH=. python3 -m vhp_linux.cli stream receiving --date-from 2026-11-01 --date-to 2026-11-30
   ```
5. **Mode web UI penuh + API + MCP (opsional)**:
   ```bash
   ./run-vhp-linux.sh
   ```

## Pengujian otomatis

```bash
NO_PROXY=127.0.0.1,localhost PYTHONPATH=vhp-linux pytest -v vhp-linux/tests
```

## Streaming otomatis ke Sanghyang Analytics (Vercel + Supabase)

Pipeline produksi mendukung dua mode headless (tanpa antarmuka web `127.0.0.1:8090` dan nol ketergantungan laptop):

1. **Mode Cloud harian sekali setiap hari tanpa laptop (GitHub Actions `vhp-cloud-stream.yml`)**:
   - Workflow `.github/workflows/vhp-cloud-stream.yml` berjalan otomatis 1 slot penuh setiap hari sesuai keputusan pemilik (`03:07 WIB` / `cron: "07 20 * * *"`, gratis untuk repo publik) dilengkapi job terpisah `wait-night-audit` (`--wait-night-audit-only --wait-night-audit-minutes 90`, jeda `180` dtk, concurrency sendiri tanpa secret ingest Vercel, memverifikasi baca-saja `NiteHist rf=85`, `rf=93`, dan `htparam paramnr=87` `hotel_ci_date`) agar polling Night Audit H-1 tidak pernah memblokir tombol manual **"Tarik Data Sekarang"**, lalu menarik seluruh 12 stream VHP baca-saja (`fo-turnover`, `pos-journal`, `fo-journal`, `receiving`, `occupancy`, `finance`, `pnl`, `report-archive`, `inventory-master`, `pos-recipes`, `inventory-transfers`, `inventory-audit`) dengan `--chunk-by-month`, `--reconcile-prev-month`, dan cache biner OpenEdge (`actions/cache`). Untuk kebutuhan kapan pun di siang atau malam hari, tombol manual **"Tarik Data Sekarang"** di `/data-sheets` memicu `workflow_dispatch` penuh 12 stream instan tanpa jeda tunggu.
   - Workflow yang sama mendukung pemicu manual (`workflow_dispatch`) untuk backfill rentang tanggal tertentu, tarik paksa (`force_full`), atau uji kering (`dry_run`).
   - Biner proprietary `o4glrt.jar` dan `messages.jar` diunggah satu kali oleh pemilik ke Private Supabase Storage (`source-files/vhp-runtime/`) menggunakan:
     ```bash
     node --env-file=.env.local scripts/ops/upload-vhp-runtime-to-storage.mjs
     ```
   - Rahasia GitHub Actions yang dibutuhkan: `VHP_CLOUD_USERNAME`, `VHP_CLOUD_PASSWORD`, `VHP_INGEST_SECRET` (atau gunakan `CRON_SECRET` yang sudah terpasang), `VHP_VERCEL_INGEST_URL` (bawaan `https://analytics.sanghyang.com/api/ingest/vhp-cloud`), serta secret Supabase yang sudah ada (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`, `SHEETS_PROPERTY_ID`).
   - Variabel lingkungan Vercel: `VHP_INGEST_SECRET` (atau `CRON_SECRET`) dan `SHEETS_PROPERTY_ID`.

2. **Mode Headless Ubuntu (`systemd` lokal / VPS opsional)**:
   - Uji kering (tanpa menulis DB):
     ```bash
     python3 scripts/ops/vhp-cloud-sync-worker.py --date-from 2026-11-01 --date-to 2026-12-05 --chunk-by-month --dry-run
     ```
   - Dorong langsung ke endpoint ingest lokal (`http://127.0.0.1:3001/api/ingest/vhp-cloud`):
     ```bash
     python3 scripts/ops/vhp-cloud-sync-worker.py --date-from 2026-11-01 --date-to 2026-12-05 --chunk-by-month --target-url http://127.0.0.1:3001/api/ingest/vhp-cloud --no-proxy
     ```
   - Templat layanan latar tersedia di `vhp-linux/systemd/` (`vhp-cloud-sync.service`, `vhp-cloud-sync.timer`, dan `vhp-cloud-watch.service`).
