"""Generator spesifikasi OpenAPI 3.1.0 dan halaman dokumentasi interaktif luring (/docs)."""

from __future__ import annotations

import html
from typing import Any

from .config import Settings
from .schemas import SCHEMA_MODELS


def _qparam(name: str, desc: str, schema_type: str = "string", default: Any = None, enum: list[str] | None = None) -> dict[str, Any]:
    schema: dict[str, Any] = {"type": schema_type}
    if default is not None:
        schema["default"] = default
    if enum:
        schema["enum"] = enum
    return {"name": name, "in": "query", "required": False, "description": desc, "schema": schema}


def _pparam(name: str, desc: str, schema_type: str = "string") -> dict[str, Any]:
    return {"name": name, "in": "path", "required": True, "description": desc, "schema": {"type": schema_type}}


def _json_req(ref_name: str, required: bool = True) -> dict[str, Any]:
    return {
        "required": required,
        "content": {"application/json": {"schema": {"$ref": f"#/components/schemas/{ref_name}"}}},
    }


def _op(
    tag: str,
    summary: str,
    description: str = "",
    *,
    params: list[dict[str, Any]] | None = None,
    body_ref: str | None = None,
    body_required: bool = True,
    success_code: str = "200",
    success_desc: str = "Berhasil",
    content_type: str = "application/json",
    content_types: list[str] | None = None,
) -> dict[str, Any]:
    media_list = content_types or [content_type]
    success_content = {
        ct: {"schema": {"type": "object" if ct == "application/json" else "string"}}
        for ct in media_list
    }
    spec: dict[str, Any] = {
        "tags": [tag],
        "summary": summary,
        "description": description or summary,
        "responses": {
            success_code: {
                "description": success_desc,
                "content": success_content,
            },
            "404": {
                "description": "Sumber daya tidak ditemukan",
                "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ProblemDetails"}}},
            },
            "409": {
                "description": "Konflik versi OCC atau aturan domain",
                "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ProblemDetails"}}},
            },
            "422": {
                "description": "Validasi parameter/payload gagal",
                "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ProblemDetails"}}},
            },
        },
    }
    if params:
        spec["parameters"] = params
    if body_ref:
        spec["requestBody"] = _json_req(body_ref, required=body_required)
    return spec


def build_openapi_spec(settings: Settings) -> dict[str, Any]:
    """Menyusun dokumen OpenAPI 3.1.0 lengkap berdasarkan konfigurasi aktif .env."""
    p = settings.api_prefix
    components_schemas = {
        name: model.model_json_schema(ref_template="#/components/schemas/{model}")
        for name, model in SCHEMA_MODELS.items()
    }

    paths: dict[str, Any] = {
        f"{p}": {
            "get": _op(
                "Discovery & Kesehatan",
                "Dokumen penemuan API modern v1",
                "Mengembalikan daftar endpoint aktif, status mode owner lokal, dan provenans data asli VHP.",
            )
        },
        f"{p}/health": {
            "get": _op("Discovery & Kesehatan", "Liveness probe layanan")
        },
        f"{p}/health/ready": {
            "get": _op("Discovery & Kesehatan", "Readiness probe basis data SQLite & hitungan tabel")
        },
        f"{p}/openapi.json": {
            "get": _op("Discovery & Kesehatan", "Dokumen spesifikasi OpenAPI 3.1.0 (JSON)")
        },
        f"{p}/docs": {
            "get": _op("Discovery & Kesehatan", "Halaman dokumentasi & penguji API interaktif luring (HTML)", content_type="text/html")
        },
        f"{p}/owner/access": {
            "get": _op(
                "Akses Owner Penuh",
                "Status akses owner lokal & konfigurasi aktif (.env)",
                "Menampilkan status tanpa login di loopback, seluruh cakupan tabel lokal, batas cloud, dan URL API modern.",
            )
        },
        f"{p}/owner/datasets": {
            "get": _op(
                "Akses Owner Penuh",
                "Katalog seluruh tabel data asli VHP di SQLite lokal",
                "Mendaftar 100% tabel data operasional & REA beserta jumlah baris, kolom, dan URL ekspor.",
            )
        },
        f"{p}/owner/datasets/{{table_name}}": {
            "get": _op(
                "Akses Owner Penuh",
                "Baca data penuh dari tabel SQLite mana pun",
                "Akses baca penuh lintas seluruh tabel VHP lokal dengan pencarian, pengurutan aman, dan paginasi.",
                params=[
                    _pparam("table_name", "Nama tabel SQLite hasil katalog /owner/datasets"),
                    _qparam("search", "Pencarian lintas kolom (LIKE terparameterisasi)"),
                    _qparam("sort_by", "Nama kolom valid untuk pengurutan"),
                    _qparam("sort_dir", "Arah pengurutan", default="asc", enum=["asc", "desc"]),
                    _qparam("limit", "Jumlah baris per halaman", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset baris", "integer", 0),
                    _qparam("reveal_pii", "Tampilkan nama tamu asli (bawaan mengikuti VHP_OWNER_REVEAL_PII)", "boolean", settings.owner_reveal_pii),
                ],
            )
        },
        f"{p}/owner/datasets/{{table_name}}/export": {
            "get": _op(
                "Akses Owner Penuh",
                "Ekspor penuh dataset lokal (JSON / CSV / NDJSON)",
                params=[
                    _pparam("table_name", "Nama tabel SQLite"),
                    _qparam("format", "Format ekspor", default="json", enum=["json", "csv", "ndjson"]),
                    _qparam("search", "Filter opsional lintas kolom"),
                    _qparam("sort_by", "Kolom pengurutan opsional"),
                    _qparam("sort_dir", "Arah pengurutan", default="asc", enum=["asc", "desc"]),
                    _qparam("reveal_pii", "Tampilkan nama tamu asli", "boolean", settings.owner_reveal_pii),
                ],
                content_types=["application/json", "text/csv", "application/x-ndjson"],
            )
        },
        f"{p}/owner/hotel": {
            "get": _op("Akses Owner Penuh", "Profil & aturan pajak properti lokal (hotel_config)"),
            "patch": _op(
                "Akses Owner Penuh",
                "Perbarui konfigurasi properti lokal (business_date, tarif pajak, kapasitas)",
                body_ref="HotelConfigPatchRequest",
            ),
        },
        f"{p}/owner/config-profiles": {
            "get": _op(
                "Akses Owner Penuh",
                "Daftar seluruh profil konfigurasi Windows VHP (.pf, .pfl, .ini, AppSettings.xml)",
                params=[_qparam("include_raw", "Sertakan isi mentah berkas konfigurasi", "boolean", True)],
            )
        },
        f"{p}/owner/config-profiles/{{name}}": {
            "get": _op(
                "Akses Owner Penuh",
                "Detail lengkap satu profil konfigurasi Windows VHP",
                params=[_pparam("name", "Nama berkas konfigurasi, misal vhpLIVE.pf atau AppSettings.xml")],
            )
        },
        f"{p}/owner/lnl-templates": {
            "get": _op(
                "Akses Owner Penuh",
                "Daftar penuh 256 templat laporan & aset LNL/",
                params=[
                    _qparam("category", "Filter kategori templat"),
                    _qparam("extension", "Filter ekstensi (.lst, .lsp, .lsv, .jpg, .pdf)"),
                    _qparam("search", "Cari nama berkas templat"),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset", "integer", 0),
                ],
            )
        },
        f"{p}/owner/audit-logs": {
            "get": _op(
                "Akses Owner Penuh",
                "Riwayat jejak audit lokal (audit_log)",
                params=[
                    _qparam("entity", "Filter entitas"),
                    _qparam("action", "Filter aksi"),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset", "integer", 0),
                ],
            )
        },
        f"{p}/owner/sync": {
            "post": _op(
                "Akses Owner Penuh",
                "Sinkron ulang baca-saja dari berkas lokal Windows e1-VHP",
                "Membaca ulang berkas asli Windows VHP secara baca-saja ke SQLite lokal sambil mempertahankan transaksi baru Linux.",
                success_code="200",
            )
        },
        f"{p}/cloud/status": {
            "get": _op(
                "VHP Cloud Read-Only",
                "Status konektor VHP Cloud AppServer baca-saja (54.151.254.231:3101)",
                "Melaporkan status jangkauan TCP, OpenJDK, keberadaan o4glrt.jar, kelengkapan akun VHP pemilik, dan jumlah prosedur baca-saja read-*bl.p terverifikasi.",
                params=[_qparam("probe", "Jalankan cek jangkauan TCP non-destruktif (default true)", "boolean", True)],
            )
        },
        f"{p}/cloud/procedures": {
            "get": _op(
                "VHP Cloud Read-Only",
                "Katalog 1:1 prosedur baca-saja VHP Cloud (read-*bl.p)",
                "Daftar seluruh 139 prosedur read-*bl.p hasil REA BL/vhpbl.pl (133 aman live + 6 berisiko tulis diblokir; read-gl-acctbl.p terbatas case-type 1..7).",
                params=[
                    _qparam("search", "Cari nama prosedur, domain, atau tabel"),
                    _qparam("domain", "Filter domain bisnis"),
                    _qparam("verified_only", "Hanya tampilkan 15 prosedur inti", "boolean", False),
                    _qparam("executable_only", "Hanya tampilkan 133 prosedur aman live", "boolean", False),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset paginasi", "integer", 0),
                ],
            )
        },
        f"{p}/cloud/procedures/{{proc_name}}": {
            "get": _op(
                "VHP Cloud Read-Only",
                "Kontrak biner r-code 1:1 satu prosedur read-*bl.p",
                "Mengembalikan daftar parameter persis, kolom temp-table (rpos & extent), UI callers, case_type_hints, dan status audit keselamatan.",
                params=[_pparam("proc_name", "Nama prosedur read-*bl.p, misal read-gl-journal1bl.p")],
            )
        },
        f"{p}/cloud/access-matrix": {
            "get": _op(
                "VHP Cloud Read-Only",
                "Matriks akses lengkap 139 prosedur per domain & perbandingan RBAC UI vs AppServer",
                params=[_qparam("probe_live", "Jalankan probe baca-saja live lintas 8 domain utama", "boolean", False)],
            )
        },
        f"{p}/cloud/test": {
            "post": _op(
                "VHP Cloud Read-Only",
                "Uji koneksi dan autentikasi akun VHP pemilik secara baca-saja",
                "Menguji TCP 54.151.254.231:3101, memuat o4glrt.jar via OpenEdgeDirectRunner, dan memverifikasi akun serta password pemilik (DECODE-STRING1) pada read-bediener* tanpa operasi tulis.",
                success_code="200",
            )
        },
        f"{p}/cloud/query": {
            "post": _op(
                "VHP Cloud Read-Only",
                "Jalankan satu prosedur baca-saja (read-*bl.p) ke VHP Cloud AppServer",
                "Menjalankan prosedur dalam allowlist ketat 133 read-*bl.p aman (read-gl-acctbl.p terbatas case-type 1..7) lewat Java OpenClient resmi dan mengembalikan JSON asli (menolak prosedur tulis dan 6 prosedur berisiko tulis dengan HTTP 403).",
                body_ref="CloudQueryRequest",
                success_code="200",
            )
        },
        f"{p}/cloud/batch": {
            "post": _op(
                "VHP Cloud Read-Only",
                "Jalankan hingga 40 prosedur baca-saja aman dalam satu sesi OpenEdge AppServer",
                body_ref="CloudBatchRequest",
                success_code="200",
            )
        },
        f"{p}/cloud/sync": {
            "post": _op(
                "VHP Cloud Read-Only",
                "Sinkronisasi snapshot 1:1 baca-saja murni dari VHP Cloud ke SQLite lokal",
                "Membuat cadangan vhp_linux.db lokal lalu menyinkronkan seluruh master, kamar, reservasi, folio, DRR, POS NiteHist rf=10/65, gudang l-lager, dan penerimaan RCV To GL 100% murni dari VHP Cloud (nol berkas ekspor lokal).",
                body_ref="CloudSyncRequest",
                body_required=False,
                success_code="200",
            )
        },
        f"{p}/cloud/stream/fo-turnover": {
            "get": _op(
                "VHP Cloud Streaming",
                "Stream langsung F/O Turnover & DRR (NiteHist rf=85 + rf=93 + segmentstat YTD)",
                params=[_qparam("report_date", "Tanggal laporan YYYY-MM-DD (bawaan: kemarin)")],
            )
        },
        f"{p}/cloud/stream/pos-journal": {
            "get": _op(
                "VHP Cloud Streaming",
                "Stream langsung Restaurant Transaction Journal (NiteHist rf=10 + rf=65)",
                params=[
                    _qparam("date_from", "Tanggal awal YYYY-MM-DD"),
                    _qparam("date_to", "Tanggal akhir YYYY-MM-DD"),
                    _qparam("include_article_turnover", "Sertakan rekap artikel POS rf=65", "boolean", True),
                ],
            )
        },
        f"{p}/cloud/stream/fo-journal": {
            "get": _op(
                "VHP Cloud Streaming",
                "Stream langsung Front-office Transaction Journal (NiteHist rf=50)",
                params=[
                    _qparam("date_from", "Tanggal awal YYYY-MM-DD"),
                    _qparam("date_to", "Tanggal akhir YYYY-MM-DD"),
                ],
            )
        },
        f"{p}/cloud/stream/receiving": {
            "get": _op(
                "VHP Cloud Streaming",
                "Stream langsung penerimaan inventory & aset terbukukan (RCV To GL jtype=6)",
                params=[
                    _qparam("date_from", "Filter tanggal awal YYYY-MM-DD"),
                    _qparam("date_to", "Filter tanggal akhir YYYY-MM-DD"),
                ],
            )
        },
        f"{p}/cloud/stream/occupancy": {
            "get": _op(
                "VHP Cloud Streaming",
                "Stream langsung kamar (80 kamar), kategori, status HK, dan reservasi aktif (ct=77)",
                params=[_qparam("mask_pii", "Samarkan nama tamu", "boolean", True)],
            )
        },
        f"{p}/cloud/stream/finance": {
            "get": _op(
                "VHP Cloud Streaming",
                "Stream langsung keuangan level pemilik (GL COA, GL Journal headers, AR Debitor)",
                params=[
                    _qparam("include_coa", "Sertakan Chart of Accounts", "boolean", True),
                    _qparam("include_journals", "Sertakan header jurnal GL", "boolean", True),
                    _qparam("include_ar", "Sertakan AR Debitor", "boolean", True),
                    _qparam("journal_limit", "Batas baris jurnal/AR", "integer", 200),
                    _qparam("mask_pii", "Samarkan email pada teks laporan AR NiteHist", "boolean", True),
                ],
            )
        },
        f"{p}/cloud/stream/night-audit/{{rf}}": {
            "get": _op(
                "VHP Cloud Streaming",
                "Stream langsung 1 dari 22 laporan resmi Night Audit NiteHist (rf=9..93)",
                params=[
                    _pparam("rf", "Nomor reihenfolge laporan Night Audit (mis. 10, 50, 65, 85, 93)", "integer"),
                    _qparam("report_date", "Tanggal laporan YYYY-MM-DD"),
                    _qparam("mask_pii", "Samarkan email pada teks laporan", "boolean", True),
                ],
            )
        },
        f"{p}/overview": {
            "get": _op("Ikhtisar & Provenans", "Ringkasan KPI operasional, DRR terakhir, kamar, POS, inventory, folio")
        },
        f"{p}/provenance": {
            "get": _op("Ikhtisar & Provenans", "Verifikasi SHA-256 dan rekonsiliasi seluruh batch impor Windows VHP")
        },
        f"{p}/master": {
            "get": _op("Master Data", "Kumpulan referensi master data (kategori, segmen, departemen, artikel, pemasok)")
        },
        f"{p}/categories": {
            "get": _op("Master Data", "Daftar kategori kamar (zimkateg)"),
            "post": _op("Master Data", "Tambah atau perbarui kategori kamar", body_ref="RoomCategoryUpsertRequest", success_code="201"),
        },
        f"{p}/segments": {"get": _op("Master Data", "Daftar segmen pasar (segment)")},
        f"{p}/departments": {"get": _op("Master Data", "Daftar departemen & outlet hotel (hoteldpt)")},
        f"{p}/articles": {
            "get": _op(
                "Master Data",
                "Daftar artikel pendapatan, pembayaran, dan POS (artikel)",
                params=[
                    _qparam("kind", "Filter jenis artikel", enum=["REVENUE", "PAYMENT", "POS"]),
                    _qparam("department", "Filter nama departemen"),
                    _qparam("search", "Cari kode atau nama artikel"),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset", "integer", 0),
                ],
            )
        },
        f"{p}/suppliers": {
            "get": _op(
                "Master Data",
                "Daftar pemasok inventory (suppliers)",
                params=[_qparam("search", "Cari nama pemasok")],
            )
        },
        f"{p}/inventory/articles": {
            "get": _op(
                "Inventory & Purchasing",
                "Katalog barang stok inventory (inv_articles)",
                params=[
                    _qparam("main_group", "Filter grup utama (mis. FOOD, BEVERAGE)"),
                    _qparam("search", "Cari kode atau nama barang"),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset", "integer", 0),
                ],
            )
        },
        f"{p}/rooms": {
            "get": _op(
                "Kamar & Housekeeping",
                "Daftar kamar terdaftar (zimmer)",
                params=[
                    _qparam("hk_status", "Filter status HK", enum=["VC", "VD", "OC", "OD", "OOO", "OS"]),
                    _qparam("category", "Filter kode kategori kamar"),
                ],
            ),
            "post": _op("Kamar & Housekeeping", "Tambah kamar baru", body_ref="RoomCreateRequest", success_code="201"),
        },
        f"{p}/rooms/{{room_no}}": {
            "get": _op("Kamar & Housekeeping", "Detail satu kamar", params=[_pparam("room_no", "Nomor kamar")]),
            "patch": _op(
                "Kamar & Housekeeping",
                "Ubah status housekeeping / kategori kamar (OCC versioned)",
                params=[_pparam("room_no", "Nomor kamar")],
                body_ref="RoomStatusPatchRequest",
            ),
        },
        f"{p}/guests": {
            "get": _op(
                "Front Office & Reservasi",
                "Daftar profil tamu lokal (guest)",
                params=[
                    _qparam("search", "Cari nama, perusahaan, telepon, ID"),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset baris", "integer", 0),
                ],
            ),
            "post": _op("Front Office & Reservasi", "Buat profil tamu baru", body_ref="GuestCreateRequest", success_code="201"),
        },
        f"{p}/guests/{{gastnr}}": {
            "get": _op("Front Office & Reservasi", "Detail profil tamu", params=[_pparam("gastnr", "ID tamu", "integer")])
        },
        f"{p}/reservations": {
            "get": _op(
                "Front Office & Reservasi",
                "Daftar reservasi Front Office (reservation)",
                params=[
                    _qparam("status", "Filter status reservasi", enum=["RESERVED", "CHECKED_IN", "CHECKED_OUT", "CANCELLED", "NO_SHOW"]),
                    _qparam("limit", "Jumlah baris", "integer", 200),
                    _qparam("offset", "Offset baris", "integer", 0),
                ],
            ),
            "post": _op("Front Office & Reservasi", "Buat reservasi baru", body_ref="ReservationCreateRequest", success_code="201"),
        },
        f"{p}/reservations/{{resnr}}": {
            "get": _op("Front Office & Reservasi", "Detail reservasi", params=[_pparam("resnr", "Nomor reservasi", "integer")])
        },
        f"{p}/reservations/{{resnr}}/checkin": {
            "post": _op(
                "Front Office & Reservasi",
                "Proses Check-In dan buka Guest Folio otomatis",
                params=[_pparam("resnr", "Nomor reservasi", "integer")],
                body_ref="ReservationCheckInRequest",
                body_required=False,
            )
        },
        f"{p}/reservations/{{resnr}}/checkout": {
            "post": _op(
                "Front Office & Reservasi",
                "Proses Check-Out (wajib saldo Folio 0)",
                params=[_pparam("resnr", "Nomor reservasi", "integer")],
                body_ref="ReservationActionRequest",
                body_required=False,
            )
        },
        f"{p}/reservations/{{resnr}}/cancel": {
            "post": _op(
                "Front Office & Reservasi",
                "Batalkan reservasi berstatus RESERVED",
                params=[_pparam("resnr", "Nomor reservasi", "integer")],
                body_ref="ReservationActionRequest",
                body_required=False,
            )
        },
        f"{p}/folios": {
            "get": _op(
                "Kasir & Guest Folio",
                "Daftar Guest Folio (bill)",
                params=[_qparam("status", "Filter status Folio", enum=["OPEN", "CLOSED", "VOID"])],
            )
        },
        f"{p}/folios/{{rechnr}}": {
            "get": _op("Kasir & Guest Folio", "Detail Folio dan rincian baris tagihan/pembayaran", params=[_pparam("rechnr", "Nomor Folio", "integer")])
        },
        f"{p}/folios/{{rechnr}}/lines": {
            "post": _op(
                "Kasir & Guest Folio",
                "Posting CHARGE (otomatis 10% SC + 10% PB1) atau PAYMENT ke Folio",
                params=[_pparam("rechnr", "Nomor Folio", "integer")],
                body_ref="FolioLinePostRequest",
                success_code="201",
            )
        },
        f"{p}/pos/transactions": {
            "get": _op(
                "POS & Restaurant",
                "Query jurnal transaksi POS murni VHP Cloud (NiteHist rf=10 + transaksi Linux)",
                params=[
                    _qparam("department", "Filter outlet/departemen"),
                    _qparam("date_from", "Tanggal awal (YYYY-MM-DD)"),
                    _qparam("date_to", "Tanggal akhir (YYYY-MM-DD)"),
                    _qparam("room_no", "Filter nomor kamar"),
                    _qparam("bill_no", "Filter nomor bill"),
                    _qparam("art_no", "Filter kode artikel"),
                    _qparam("search", "Cari bill, artikel, deskripsi, kamar, atau tamu"),
                    _qparam("reveal_pii", "Tampilkan nama tamu asli (bawaan mengikuti VHP_OWNER_REVEAL_PII)", "boolean", settings.owner_reveal_pii),
                    _qparam("limit", "Jumlah baris per halaman", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset baris", "integer", 0),
                ],
            ),
            "post": _op("POS & Restaurant", "Catat transaksi POS baru (opsional transfer ke Folio kamar)", body_ref="PosTransactionCreateRequest", success_code="201"),
        },
        f"{p}/pos/summary": {
            "get": _op(
                "POS & Restaurant",
                "Ringkasan agregasi POS per outlet dan per tanggal",
                params=[
                    _qparam("date_from", "Tanggal awal (YYYY-MM-DD)"),
                    _qparam("date_to", "Tanggal akhir (YYYY-MM-DD)"),
                ],
            )
        },
        f"{p}/inventory/receivings": {
            "get": _op(
                "Inventory & Purchasing",
                "Daftar penerimaan barang murni VHP Cloud (RCV To GL jtype=6 + penerimaan Linux)",
                params=[
                    _qparam("supplier", "Filter pemasok"),
                    _qparam("main_group", "Filter grup utama"),
                    _qparam("date_from", "Tanggal awal (YYYY-MM-DD)"),
                    _qparam("date_to", "Tanggal akhir (YYYY-MM-DD)"),
                    _qparam("search", "Cari kode barang, nama, dokumen PO, pemasok"),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset", "integer", 0),
                ],
            ),
            "post": _op("Inventory & Purchasing", "Catat penerimaan barang baru", body_ref="InventoryReceivingCreateRequest", success_code="201"),
        },
        f"{p}/drr": {
            "get": _op(
                "DRR & Night Audit",
                "Laporan Daily Revenue Report (satu sheet atau sheet=ALL untuk seluruh sheet DRR Cloud / Night Audit)",
                params=[
                    _qparam("sheet", "Nama sheet (Summary, Articles, Payments, atau ALL)", default="Summary"),
                    _qparam("snapshot_id", "ID snapshot DRR", "integer"),
                ],
            )
        },
        f"{p}/drr/snapshots": {
            "get": _op("DRR & Night Audit", "Daftar seluruh snapshot DRR (VHP Cloud ReadOnly + Night Audit Linux)")
        },
        f"{p}/night-audit": {
            "post": _op(
                "DRR & Night Audit",
                "Jalankan Night Audit lokal untuk membentuk snapshot DRR harian baru",
                body_ref="NightAuditRequest",
                body_required=False,
                success_code="201",
            )
        },
        f"{p}/rea/tables": {
            "get": _op(
                "REA Skema & Modul VHP",
                "Katalog penuh tabel Progress OpenEdge (354 tabel pengguna + 118 tabel sistem)",
                params=[
                    _qparam("search", "Cari nama tabel atau deskripsi"),
                    _qparam("include_system", "Sertakan 118 tabel sistem _File", "boolean", False),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset", "integer", 0),
                ],
            )
        },
        f"{p}/rea/tables/{{table_name}}": {
            "get": _op(
                "REA Skema & Modul VHP",
                "Detail lengkap kolom, indeks, dan relasi foreign key satu tabel OpenEdge",
                params=[_pparam("table_name", "Nama tabel Progress OpenEdge, misal res-line")],
            )
        },
        f"{p}/rea/relations": {
            "get": _op(
                "REA Skema & Modul VHP",
                "Daftar 355 relasi foreign key terinferensi antar tabel e1-VHP",
                params=[
                    _qparam("source_table", "Filter tabel asal"),
                    _qparam("target_table", "Filter tabel target"),
                    _qparam("join_column", "Filter kolom penghubung (mis. resnr, gastnr, zinr)"),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset", "integer", 0),
                ],
            )
        },
        f"{p}/rea/libraries": {
            "get": _op("REA Skema & Modul VHP", "Daftar 31 pustaka Progress .pl di vhplib/")
        },
        f"{p}/rea/module-edges": {
            "get": _op(
                "REA Skema & Modul VHP",
                "Graf pemanggilan modul UI ke Business Logic (8.230 tepi vhplib/)",
                params=[
                    _qparam("caller", "Filter modul pemanggil"),
                    _qparam("callee", "Filter prosedur target"),
                    _qparam("layer_edge", "Filter arah lapis", enum=["UI->BL", "UI->UI"]),
                    _qparam("limit", "Jumlah baris", "integer", settings.api_default_limit),
                    _qparam("offset", "Offset", "integer", 0),
                ],
            )
        },
        f"{p}/print/{{kind}}": {
            "get": _op(
                "Cetak VHPPrint",
                "Render teks lebar-tetap VHPPrint ESC/P (drr, pos_summary, receiving_summary, folio)",
                params=[
                    _pparam("kind", "Jenis laporan cetak"),
                    _qparam("id", "Nomor Folio atau ID snapshot DRR", "integer"),
                ],
                content_type="text/plain",
            )
        },
    }

    spec: dict[str, Any] = {
        "openapi": "3.1.0",
        "info": {
            "title": settings.app_name,
            "version": "1.0.0",
            "description": (
                "REST API modern & MCP Server e1-VHP Sanghyang Indah Spa Resort berbasis 100% data murni BACA-SAJA "
                "dari VHP Cloud AppServer 54.151.254.231:3101 (nol data ekspor lokal, nol data dummy; allowlist ketat "
                "133 prosedur read-*bl.p aman + 6 prosedur berisiko tulis diblokir keras + read-gl-acctbl.p terbatas case-type 1..7; endpoint MCP tersedia di /mcp)."
            ),
        },
        "servers": [
            {
                "url": settings.api_base_url,
                "description": f"Server Lokal Ubuntu ({settings.access_mode}, auth_required={settings.auth_required})",
            }
        ],
        "paths": paths,
        "components": {
            "schemas": components_schemas,
            "securitySchemes": {
                "BearerAuth": {"type": "http", "scheme": "bearer"},
                "ApiKeyAuth": {"type": "apiKey", "in": "header", "name": "X-API-Key"},
            },
        },
    }
    if settings.auth_required:
        spec["security"] = [{"BearerAuth": []}, {"ApiKeyAuth": []}]
    return spec


def render_api_docs_html(settings: Settings) -> str:
    """Halaman penjelajah API interaktif 100% luring (tanpa CDN) berbasis /openapi.json."""
    title = html.escape(settings.app_name, quote=True)
    access_mode = html.escape(settings.access_mode, quote=True)
    api_prefix = html.escape(settings.api_prefix, quote=True)
    api_v1_url = html.escape(settings.api_v1_url, quote=True)
    host = html.escape(settings.host, quote=True)
    return f"""<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{title} — Dokumentasi API Modern (OpenAPI 3.1)</title>
  <style>
    :root {{
      --bg: #f5f2eb;
      --surface: #ffffff;
      --subtle: #ede8dc;
      --sidebar: #16242f;
      --accent: #b4532a;
      --ink: #17212b;
      --muted: #5a6774;
      --border: #dad3c5;
      --get: #1d5b8c;
      --post: #1d7a58;
      --patch: #b07219;
      --mono: "JetBrains Mono", "Ubuntu Mono", Consolas, monospace;
      --sans: "Inter", "Ubuntu", system-ui, sans-serif;
    }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; font-family: var(--sans); background: var(--bg); color: var(--ink); font-size: 14px; }}
    header {{ background: var(--sidebar); color: #f4f1ea; padding: 18px 24px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; }}
    header h1 {{ margin: 0; font-size: 18px; }}
    header p {{ margin: 4px 0 0; font-size: 12.5px; color: #b5c4d1; }}
    .hdr-links {{ display: flex; gap: 8px; flex-wrap: wrap; }}
    .hdr-links a {{ color: #f4f1ea; text-decoration: none; border: 1px solid rgba(255,255,255,0.28); padding: 6px 11px; border-radius: 4px; font-size: 12.5px; }}
    .hdr-links a:hover {{ background: rgba(255,255,255,0.1); }}
    main {{ max-width: 1180px; margin: 20px auto 48px; padding: 0 16px; display: flex; flex-direction: column; gap: 16px; }}
    .info-bar {{ background: var(--surface); border: 1px solid var(--border); border-left: 4px solid var(--accent); padding: 12px 16px; border-radius: 4px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; align-items: center; }}
    .info-bar > div {{ min-width: 0; max-width: 100%; }}
    .filter-row {{ display: flex; gap: 8px; flex-wrap: wrap; max-width: 100%; }}
    input, textarea {{ font: inherit; padding: 7px 10px; border: 1px solid #bdb4a2; border-radius: 4px; max-width: 100%; }}
    textarea {{ font-family: var(--mono); font-size: 12.5px; width: 100%; min-height: 108px; }}
    .group {{ background: var(--surface); border: 1px solid var(--border); border-radius: 4px; overflow: hidden; min-width: 0; }}
    .group-title {{ background: var(--subtle); padding: 10px 14px; font-weight: 700; font-size: 14px; border-bottom: 1px solid var(--border); }}
    .op {{ border-bottom: 1px solid #eeeae0; }}
    .op:last-child {{ border-bottom: none; }}
    .op-head {{ display: flex; align-items: center; gap: 10px; padding: 10px 14px; cursor: pointer; flex-wrap: wrap; }}
    .op-head:hover {{ background: #faf8f3; }}
    .method {{ font-family: var(--mono); font-weight: 700; font-size: 11.5px; color: #fff; padding: 3px 8px; border-radius: 3px; min-width: 58px; text-align: center; text-transform: uppercase; }}
    .m-get {{ background: var(--get); }}
    .m-post {{ background: var(--post); }}
    .m-patch {{ background: var(--patch); }}
    .path {{ font-family: var(--mono); font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }}
    .summary {{ color: var(--muted); font-size: 13px; }}
    .op-body {{ display: none; padding: 12px 14px 16px; background: #fbfaf7; border-top: 1px solid #eeeae0; }}
    .op.open .op-body {{ display: block; }}
    .param-grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; margin: 10px 0; }}
    .param-grid label {{ display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--muted); min-width: 0; }}
    .btn {{ background: var(--accent); color: #fff; border: none; padding: 7px 14px; border-radius: 4px; font-weight: 600; cursor: pointer; font-size: 13px; }}
    .btn-sec {{ background: #fff; color: var(--ink); border: 1px solid #bdb4a2; }}
    .actions {{ display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }}
    pre {{ background: #16242f; color: #e8eff5; padding: 12px; border-radius: 4px; overflow: auto; max-height: 360px; max-width: 100%; font-family: var(--mono); font-size: 12px; margin: 10px 0 0; }}
    .meta-chip {{ display: inline-block; font-family: var(--mono); font-size: 12px; background: var(--subtle); padding: 3px 8px; border-radius: 3px; overflow-wrap: anywhere; max-width: 100%; }}
  </style>
</head>
<body>
  <header>
    <div>
      <h1>{title} — Dokumentasi &amp; Uji Langsung API</h1>
      <p>OpenAPI 3.1.0 luring · 100% data asli VHP + konektor Cloud Read-Only (54.151.254.231:3101) · Akses: {access_mode} (auth_required={str(settings.auth_required).lower()})</p>
    </div>
    <div class="hdr-links">
      <a href="/">Buka Aplikasi Web e1-VHP</a>
      <a href="{api_prefix}/openapi.json" target="_blank">OpenAPI JSON</a>
      <a href="{api_prefix}/owner/access" target="_blank">Status Owner</a>
      <a href="{api_prefix}/cloud/status" target="_blank">Status VHP Cloud</a>
      <a href="{api_prefix}/owner/datasets" target="_blank">Katalog Dataset</a>
    </div>
  </header>
  <main>
    <div class="info-bar">
      <div>
        <strong>Base URL (.env):</strong> <span class="meta-chip">{api_v1_url}</span>
        <span class="meta-chip">Host: {host}:{settings.port}</span>
      </div>
      <div class="filter-row">
        <input type="search" id="searchOps" placeholder="Cari endpoint atau modul..." />
        <input type="password" id="apiKeyInput" placeholder="X-API-Key (opsional, kosong di mode owner)" />
      </div>
    </div>
    <div id="groups">Memuat spesifikasi OpenAPI 3.1.0...</div>
  </main>
  <script>
    const esc = (s) => String(s ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
    const AUTH_REQUIRED = {str(settings.auth_required).lower()};
    const SPEC_URL = "{api_prefix}/openapi.json";
    let specData = null;

    async function loadSpec() {{
      const res = await fetch(SPEC_URL);
      specData = await res.json();
      renderOps("");
    }}

    function buildSampleBody(op) {{
      const ref = op?.requestBody?.content?.["application/json"]?.schema?.["$ref"];
      if (!ref || !specData?.components?.schemas) return "{{}}";
      const name = ref.split("/").pop();
      const schema = specData.components.schemas[name];
      if (!schema || !schema.properties) return "{{}}";
      const required = new Set(schema.required || []);
      const sample = {{}};
      for (const [k, prop] of Object.entries(schema.properties)) {{
        if (!required.has(k) && prop.default === undefined && !(prop.examples && prop.examples.length)) continue;
        if (prop.examples && prop.examples.length) {{
          sample[k] = prop.examples[0];
        }} else if (prop.default !== undefined && prop.default !== null) {{
          sample[k] = prop.default;
        }} else if (prop.enum && prop.enum.length) {{
          sample[k] = prop.enum[0];
        }} else if (prop.type === "integer" || prop.type === "number") {{
          sample[k] = 1;
        }} else if (prop.type === "boolean") {{
          sample[k] = false;
        }} else {{
          sample[k] = "";
        }}
      }}
      return JSON.stringify(sample, null, 2);
    }}

    function resolveUrl(pathTemplate, paramInputs) {{
      let url = pathTemplate;
      const missingPath = [];
      const qs = new URLSearchParams();
      for (const inp of paramInputs) {{
        const val = inp.value.trim();
        if (inp.dataset.in === "path") {{
          if (!val) {{
            missingPath.push(inp);
          }} else {{
            url = url.replace("{{" + inp.dataset.name + "}}", encodeURIComponent(val));
          }}
        }} else if (val) {{
          qs.set(inp.dataset.name, val);
        }}
      }}
      if (missingPath.length) {{
        return {{ error: `Parameter path wajib diisi: ${{missingPath.map((i) => i.dataset.name).join(", ")}}`, focusEl: missingPath[0] }};
      }}
      const q = qs.toString();
      return {{ url: q ? `${{url}}?${{q}}` : url }};
    }}

    function renderOps(query) {{
      const q = query.trim().toLowerCase();
      const grouped = new Map();
      for (const [path, methods] of Object.entries(specData.paths || {{}})) {{
        for (const [method, op] of Object.entries(methods)) {{
          const tag = (op.tags && op.tags[0]) || "Umum";
          const hay = `${{method}} ${{path}} ${{op.summary || ""}} ${{tag}}`.toLowerCase();
          if (q && !hay.includes(q)) continue;
          if (!grouped.has(tag)) grouped.set(tag, []);
          grouped.get(tag).push({{ method, path, op }});
        }}
      }}
      const root = document.getElementById("groups");
      root.innerHTML = "";
      for (const [tag, list] of grouped.entries()) {{
        const grp = document.createElement("section");
        grp.className = "group";
        grp.innerHTML = `<div class="group-title">${{esc(tag)}} (${{list.length}})</div>`;
        for (const item of list) {{
          const row = document.createElement("div");
          row.className = "op";
          const params = item.op.parameters || [];
          const hasBody = Boolean(item.op.requestBody);
          const paramHtml = params.length
            ? `<div class="param-grid">${{params.map((pm) => `<label>${{esc(pm.name)}} (${{esc(pm.in)}})${{pm.required ? " *" : ""}}<input data-name="${{esc(pm.name)}}" data-in="${{esc(pm.in)}}" placeholder="${{esc(pm.description || "")}}" value="${{pm.schema && pm.schema.default !== undefined ? esc(pm.schema.default) : ""}}" /></label>`).join("")}}</div>`
            : "";
          const sampleBody = hasBody ? buildSampleBody(item.op) : "";
          const bodyHtml = hasBody
            ? `<div><label>Body JSON<textarea class="req-body">${{esc(sampleBody)}}</textarea></label></div>`
            : "";
          row.innerHTML = `
            <div class="op-head">
              <span class="method m-${{esc(item.method)}}">${{esc(item.method)}}</span>
              <span class="path">${{esc(item.path)}}</span>
              <span class="summary">${{esc(item.op.summary || "")}}</span>
            </div>
            <div class="op-body">
              <div>${{esc(item.op.description || "")}}</div>
              ${{paramHtml}}
              ${{bodyHtml}}
              <div class="actions">
                <button type="button" class="btn run-btn">Kirim Permintaan</button>
                <button type="button" class="btn btn-sec curl-btn">Salin curl</button>
              </div>
              <pre class="out" style="display:none"></pre>
            </div>
          `;
          row.querySelector(".op-head").addEventListener("click", () => row.classList.toggle("open"));
          row.querySelector(".run-btn").addEventListener("click", async () => {{
            const inputs = Array.from(row.querySelectorAll("input[data-name]"));
            const resolved = resolveUrl(item.path, inputs);
            const out = row.querySelector(".out");
            out.style.display = "block";
            if (resolved.error) {{
              out.textContent = resolved.error;
              resolved.focusEl?.focus();
              return;
            }}
            const headers = {{}};
            const apiKey = document.getElementById("apiKeyInput").value.trim();
            if (apiKey) headers["X-API-Key"] = apiKey;
            const opts = {{ method: item.method.toUpperCase(), headers }};
            if (hasBody) {{
              headers["Content-Type"] = "application/json";
              opts.body = row.querySelector(".req-body").value || "{{}}";
            }}
            out.textContent = "Memuat " + resolved.url + "...";
            try {{
              const resp = await fetch(resolved.url, opts);
              const ct = resp.headers.get("content-type") || "";
              const raw = await resp.text();
              let formatted = raw;
              if (ct.includes("application/json")) {{
                try {{ formatted = JSON.stringify(JSON.parse(raw), null, 2); }} catch {{}}
              }}
              const truncated = formatted.length > 12000 ? "\\n\\n... (dipotong 12.000 karakter; unduh lengkap via endpoint export)" : "";
              out.textContent = `HTTP ${{resp.status}} ${{resp.statusText}} | Request-ID: ${{resp.headers.get("x-request-id") || "-"}}\\n\\n${{formatted.slice(0, 12000)}}${{truncated}}`;
            }} catch (err) {{
              out.textContent = "Galat jaringan: " + err.message;
            }}
          }});
          row.querySelector(".curl-btn").addEventListener("click", async () => {{
            const inputs = Array.from(row.querySelectorAll("input[data-name]"));
            const resolved = resolveUrl(item.path, inputs);
            const out = row.querySelector(".out");
            out.style.display = "block";
            if (resolved.error) {{
              out.textContent = resolved.error;
              resolved.focusEl?.focus();
              return;
            }}
            const url = window.location.origin + resolved.url;
            const apiKey = document.getElementById("apiKeyInput").value.trim();
            let cmd = `curl -sS -X ${{item.method.toUpperCase()}} "${{url}}"`;
            if (apiKey) {{
              cmd += ` -H "X-API-Key: ${{apiKey.replaceAll('"', '\\"')}}"`;
            }} else if (AUTH_REQUIRED) {{
              cmd += ' -H "X-API-Key: <VHP_API_KEY>"';
            }}
            if (hasBody) {{
              cmd += ` -H "Content-Type: application/json" -d '${{(row.querySelector(".req-body").value || "{{}}").replaceAll("'", "'\\\\''")}}'`;
            }}
            let statusNote = "";
            if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {{
              try {{
                await navigator.clipboard.writeText(cmd);
                statusNote = "# Tersalin ke clipboard\\n";
              }} catch {{
                statusNote = "# Siap disalin manual (izin clipboard tidak aktif)\\n";
              }}
            }}
            out.textContent = statusNote + cmd;
          }});
          grp.appendChild(row);
        }}
        root.appendChild(grp);
      }}
    }}

    document.getElementById("searchOps").addEventListener("input", (e) => renderOps(e.target.value));
    loadSpec();
  </script>
</body>
</html>
"""
