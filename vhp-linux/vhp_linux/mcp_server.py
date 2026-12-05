"""Server MCP standar (JSON-RPC 2.0, stdio + Stateless Streamable HTTP /mcp) untuk e1-VHP Cloud Read-Only.

Memaparkan katalog lengkap 139 prosedur baca-saja hasil REA vhplib/BL/vhpbl.pl
(133 prosedur aman dieksekusi live ke AppServer 54.151.254.231:3101 dengan
read-gl-acctbl.p dibatasi case-type 1..7 + 6 prosedur berisiko tulis yang diblokir
keras di Python dan Java), skema 1:1 354 tabel Progress OpenEdge localDB/vhp.d1,
matriks akses RBAC Windows UI vs AppServer, serta 7 alat streaming domain murni Cloud
(DRR/FO Turnover, POS Journal, FO Journal, Inventory Receiving GL, Occupancy/Reservations,
Finance GL/AR, dan 22 laporan Night Audit NiteHist) agar proyek analitik
(mis. sanghyang-analytics) tidak lagi memerlukan impor/ekspor berkas manual dari Windows VHP.
"""

from __future__ import annotations

import json
import sqlite3
import sys
from typing import Any

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from .cloud_client import (
    NIGHT_AUDIT_REPORT_CATALOG,
    call_cloud_readonly_batch_public,
    call_cloud_readonly_procedure,
    fetch_cloud_finance_gl_ar,
    fetch_cloud_fo_journal,
    fetch_cloud_fo_turnover,
    fetch_cloud_night_audit_report,
    fetch_cloud_occupancy_snapshot,
    fetch_cloud_pos_journal,
    fetch_cloud_receiving_gl,
    get_cloud_access_matrix,
    get_cloud_connection_status,
    get_cloud_procedure_contract,
    list_cloud_readonly_procedures,
    sync_cloud_readonly_to_local,
)
from .config import Settings
from .db import bootstrap_from_windows_vhp, connect_db
from .rea.bl_contracts import (
    ALLOWED_CASE_TYPES_BY_PROCEDURE,
    BLOCKED_WRITE_RISK_READ_PROCEDURES,
    CASE_TYPE_SAFETY_NOTES,
)
from .services import (
    DomainError,
    ValidationError,
    query_owner_dataset,
    query_rea_schema,
    query_rea_tables_paginated,
)

MCP_SERVER_NAME = "vhp-cloud-readonly-mcp"
MCP_SERVER_VERSION = "1.0.0"
MCP_DEFAULT_PROTOCOL_VERSION = "2025-06-18"
MCP_SUPPORTED_VERSIONS = ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28")

MCP_INSTRUCTIONS = (
    "Server MCP resmi baca-saja (100% read-only) untuk VHP Cloud AppServer Sanghyang Indah Spa Resort "
    "(54.151.254.231:3101). Gunakan vhp_list_cloud_procedures, vhp_get_procedure_contract, dan vhp_inspect_schema "
    "untuk memeriksa kontrak biner r-code 1:1 dan skema 354 tabel vhp.d1 sebelum memanggil prosedur. "
    "Untuk pipeline analitik (sanghyang-analytics / Vercel / Supabase), gunakan alat streaming murni Cloud "
    "(vhp_stream_fo_turnover, vhp_stream_pos_journal, vhp_stream_fo_journal, vhp_stream_inventory_receiving, "
    "vhp_stream_reservations_and_occupancy, vhp_stream_finance_gl_ar, vhp_stream_night_audit_report) tanpa "
    "berkas ekspor lokal (Output File.txt, vhpprint.txt, DRR-SHY.xls, VHP.xls). Operasi tulis ke cloud "
    "diblokir keras termasuk 6 prosedur read-*bl.p berisiko tulis hasil audit biner r-code "
    "(read-checklistbl.p, read-onlinetaxbl.p, read-bill-line1bl.p, read-mc1-btn-exitbl.p, "
    "read-countersbl.p, read-akt-custbl.p) serta cabang read-gl-acctbl.p case-type=8 (DELETE gl-acct)."
)


def _tool_def(
    name: str,
    description: str,
    properties: dict[str, Any],
    *,
    required: list[str] | None = None,
    read_only: bool = True,
    open_world: bool = True,
) -> dict[str, Any]:
    schema: dict[str, Any] = {
        "type": "object",
        "properties": properties,
        "additionalProperties": False,
    }
    if required:
        schema["required"] = required
    return {
        "name": name,
        "description": description,
        "inputSchema": schema,
        "annotations": {
            "readOnlyHint": read_only,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": open_world,
        },
    }


MCP_TOOLS: list[dict[str, Any]] = [
    _tool_def(
        "vhp_cloud_status",
        "Periksa status koneksi VHP Cloud Read-Only (TCP 54.151.254.231:3101, OpenJDK, o4glrt.jar, kredensial, allowlist 133/139 prosedur).",
        {
            "probe_tcp": {"type": "boolean", "default": True, "description": "Jalankan uji koneksi TCP non-destruktif."},
        },
    ),
    _tool_def(
        "vhp_list_cloud_procedures",
        "Daftar katalog lengkap 139 prosedur baca-saja read-*bl.p hasil REA vhplib/BL/vhpbl.pl (termasuk API level pemilik di luar menu UI operator).",
        {
            "search": {"type": "string", "default": "", "description": "Kata kunci nama prosedur, domain, atau tabel."},
            "domain": {"type": "string", "default": "", "description": "Filter domain (mis. General Ledger, POS, Inventory, Front Office)."},
            "verified_only": {"type": "boolean", "default": False, "description": "Hanya 15 prosedur inti berspesifikasi manual terverifikasi."},
            "executable_only": {"type": "boolean", "default": False, "description": "Hanya 133 prosedur yang aman dieksekusi live (tanpa 6 yang diblokir)."},
            "limit": {"type": "integer", "default": 150, "minimum": 1, "maximum": 500},
            "offset": {"type": "integer", "default": 0, "minimum": 0},
        },
        open_world=False,
    ),
    _tool_def(
        "vhp_get_procedure_contract",
        "Ambil kontrak biner r-code 1:1 satu prosedur read-*bl.p: urutan parameter, tipe data, kolom temp-table (rpos & extent), UI callers, panduan case-type, dan status audit keamanan.",
        {
            "procedure": {"type": "string", "description": "Nama prosedur read-*bl.p, misal read-gl-journal1bl.p atau read-res-linebl.p."},
        },
        required=["procedure"],
        open_world=False,
    ),
    _tool_def(
        "vhp_inspect_schema",
        "Telusuri skema Progress OpenEdge 1:1 (354 tabel pengguna + 118 tabel sistem localDB/vhp.d1): daftar tabel atau detail kolom/indeks/FK untuk satu tabel.",
        {
            "table_name": {"type": "string", "default": "", "description": "Nama tabel spesifik (mis. res-line, h-journal, l-op, gl-journal). Kosongkan untuk daftar tabel."},
            "search": {"type": "string", "default": "", "description": "Filter pencarian nama/deskripsi tabel bila table_name kosong."},
            "include_system": {"type": "boolean", "default": False, "description": "Sertakan 118 tabel sistem _File."},
            "limit": {"type": "integer", "default": 100, "minimum": 1, "maximum": 500},
            "offset": {"type": "integer", "default": 0, "minimum": 0},
        },
        open_world=False,
    ),
    _tool_def(
        "vhp_get_access_matrix",
        "Tampilkan matriks lengkap 139 prosedur per domain, perbandingan hak menu UI Windows operator vs keterbukaan AppServer baca-saja, serta probe domain live opsional.",
        {
            "probe_live": {"type": "boolean", "default": False, "description": "Jika true, uji keterbukaan live baca-saja lintas 8 domain utama di AppServer Cloud."},
        },
    ),
    _tool_def(
        "vhp_call_cloud_procedure",
        "Eksekusi satu prosedur baca-saja aman (133 prosedur read-*bl.p; read-gl-acctbl.p terbatas case-type 1..7) langsung ke VHP Cloud AppServer. Seluruh kolom sandi disamarkan; prosedur tulis dan 6 prosedur berisiko tulis ditolak keras.",
        {
            "procedure": {"type": "string", "description": "Nama prosedur read-*bl.p aman, misal read-todaybl.p atau read-gl-acctbl.p."},
            "inputs": {"type": "object", "default": {}, "description": "Peta nilai parameter INPUT sesuai kontrak r-code (cek lewat vhp_get_procedure_contract)."},
        },
        required=["procedure"],
    ),
    _tool_def(
        "vhp_call_cloud_batch",
        "Eksekusi hingga 40 prosedur baca-saja aman dalam satu sesi OpenEdge AppServer (efisien untuk narik multi-tanggal / multi-departemen).",
        {
            "calls": {
                "type": "array",
                "description": "Daftar objek {id?, procedure, inputs?}, maksimal 40 elemen.",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "procedure": {"type": "string"},
                        "inputs": {"type": "object"},
                    },
                    "required": ["procedure"],
                },
            }
        },
        required=["calls"],
    ),
    _tool_def(
        "vhp_stream_fo_turnover",
        "Tarik stream resmi F/O Turnover & DRR (NiteHist rf=85 + rf=93 + segmentstat YTD) langsung dari VHP Cloud untuk tanggal tertentu (pengganti berkas ekspor revenue/DRR).",
        {
            "report_date": {"type": "string", "description": "Tanggal laporan YYYY-MM-DD (bawaan: kemarin menurut tanggal bisnis Cloud)."},
        },
    ),
    _tool_def(
        "vhp_stream_pos_journal",
        "Tarik stream resmi Restaurant Transaction Journal (NiteHist rf=10 + rf=65) murni dari VHP Cloud untuk rentang tanggal (pengganti total Output File.txt).",
        {
            "date_from": {"type": "string", "description": "Tanggal awal YYYY-MM-DD (bawaan: 7 hari terakhir)."},
            "date_to": {"type": "string", "description": "Tanggal akhir YYYY-MM-DD (bawaan: kemarin)."},
            "include_article_turnover": {"type": "boolean", "default": True, "description": "Sertakan rekap turnover per artikel POS (rf=65) pada hari terakhir."},
        },
    ),
    _tool_def(
        "vhp_stream_fo_journal",
        "Tarik stream resmi Front-office Transaction Journal (NiteHist rf=50) murni dari VHP Cloud untuk rentang tanggal (pengganti unggahan manual jurnalFo).",
        {
            "date_from": {"type": "string", "description": "Tanggal awal YYYY-MM-DD."},
            "date_to": {"type": "string", "description": "Tanggal akhir YYYY-MM-DD."},
        },
    ),
    _tool_def(
        "vhp_stream_inventory_receiving",
        "Tarik stream resmi penerimaan inventory & aset terbukukan (RCV To GL jtype=6: read-gl-jouhdrbl.p + read-gl-journal1bl.p + l-artikel) murni dari VHP Cloud dengan rekonsiliasi debit=kredit 100% (pengganti total vhpprint.txt).",
        {
            "date_from": {"type": "string", "description": "Filter tanggal awal YYYY-MM-DD (opsional)."},
            "date_to": {"type": "string", "description": "Filter tanggal akhir YYYY-MM-DD (opsional)."},
        },
    ),
    _tool_def(
        "vhp_stream_reservations_and_occupancy",
        "Tarik snapshot live kamar (80 kamar), kategori (8 kategori), status HK/FO, dan seluruh reservasi aktif (in-house + future ct=77) langsung dari VHP Cloud.",
        {
            "mask_pii": {"type": "boolean", "default": True, "description": "Samarkan nama tamu (UU PDP). Set false hanya jika diminta eksplisit oleh pemilik."},
        },
    ),
    _tool_def(
        "vhp_stream_finance_gl_ar",
        "Tarik stream keuangan level pemilik (GL Chart of Accounts, header jurnal GL aktif lintas jtype 0..7, dan AR Debitor) langsung dari VHP Cloud secara baca-saja.",
        {
            "include_coa": {"type": "boolean", "default": True},
            "include_journals": {"type": "boolean", "default": True},
            "include_ar": {"type": "boolean", "default": True},
            "journal_limit": {"type": "integer", "default": 200, "minimum": 1, "maximum": 2000},
            "mask_pii": {"type": "boolean", "default": True, "description": "Samarkan email pada teks laporan AR NiteHist (rf=70/62)."},
        },
    ),
    _tool_def(
        "vhp_stream_night_audit_report",
        "Tarik satu dari 22 laporan resmi Night Audit NiteHist (rf=9..93) untuk tanggal tertentu dalam urutan line-nr eksak.",
        {
            "rf": {"type": "integer", "minimum": 1, "maximum": 200, "description": "Nomor reihenfolge laporan (mis. 10, 16, 20, 21, 22, 24, 25, 50, 56, 65, 85, 93)."},
            "report_date": {"type": "string", "description": "Tanggal laporan YYYY-MM-DD (bawaan: kemarin)."},
            "mask_pii": {"type": "boolean", "default": True, "description": "Samarkan email pada teks laporan mentah."},
        },
        required=["rf"],
    ),
    _tool_def(
        "vhp_sync_local_cache",
        "Sinkronisasi snapshot 1:1 baca-saja dari VHP Cloud ke cache SQLite lokal vhp-linux (tidak menulis ke VHP Cloud; membersihkan sisa ekspor lokal).",
        {
            "procedures": {
                "type": "array",
                "items": {"type": "string"},
                "description": "Opsional: daftar subset prosedur read-*bl.p. Kosongkan untuk sinkronisasi penuh 1:1.",
            }
        },
        read_only=False,
    ),
    _tool_def(
        "vhp_query_local_cache",
        "Kueri tabel cache SQLite lokal vhp-linux yang sudah disinkronkan dari VHP Cloud (dengan penyamaran PII bawaan).",
        {
            "table_name": {"type": "string", "description": "Nama tabel SQLite (mis. pos_transactions, inv_receivings, drr_snapshots, zimmer, artikel, inv_stores, rea_cloud_procedures)."},
            "search": {"type": "string", "default": ""},
            "sort_by": {"type": "string", "default": ""},
            "sort_dir": {"type": "string", "enum": ["asc", "desc"], "default": "asc"},
            "limit": {"type": "integer", "default": 100, "minimum": 1, "maximum": 5000},
            "offset": {"type": "integer", "default": 0, "minimum": 0},
            "reveal_pii": {"type": "boolean", "default": False, "description": "Bawaan false demi perlindungan PII tamu."},
        },
        required=["table_name"],
        open_world=False,
    ),
]

MCP_TOOLS_BY_NAME: dict[str, dict[str, Any]] = {t["name"]: t for t in MCP_TOOLS}

MCP_RESOURCES: list[dict[str, Any]] = [
    {
        "uri": "vhp://catalog/procedures",
        "name": "Katalog 139 Prosedur VHP Cloud (REA BL/vhpbl.pl)",
        "description": "Daftar lengkap 139 prosedur read-*bl.p (133 aman live + 6 diblokir berisiko tulis; read-gl-acctbl.p terbatas case-type 1..7) beserta parameter r-code, tabel, dan panduan case-type.",
        "mimeType": "application/json",
    },
    {
        "uri": "vhp://catalog/schema-summary",
        "name": "Ringkasan Skema 354 Tabel Progress OpenEdge (localDB/vhp.d1)",
        "description": "Daftar seluruh tabel pengguna OpenEdge e1-VHP beserta jumlah kolom, indeks, dan relasi FK.",
        "mimeType": "application/json",
    },
    {
        "uri": "vhp://catalog/night-audit-reports",
        "name": "Katalog 22 Laporan Resmi Night Audit (NiteHist)",
        "description": "Pemetaan resmi reihenfolge (rf=9..93), program OpenEdge, dan judul dari read-nightauditbl.p.",
        "mimeType": "application/json",
    },
    {
        "uri": "vhp://catalog/access-policy",
        "name": "Kebijakan Keselamatan Read-Only, RBAC & Pemetaan Stream sanghyang-analytics",
        "description": "Penjelasan batas baca-saja keras, 6 prosedur diblokir + batas case-type read-gl-acctbl.p, perbedaan menu UI Windows vs AppServer, dan pemetaan 4 stream sanghyang-analytics.",
        "mimeType": "application/json",
    },
]

MCP_PROMPTS: list[dict[str, Any]] = [
    {
        "name": "vhp_sync_analytics_guide",
        "description": "Panduan agen AI untuk mengalirkan data murni VHP Cloud ke proyek sanghyang-analytics tanpa impor/ekspor berkas manual.",
        "arguments": [
            {"name": "date_from", "description": "Tanggal mulai YYYY-MM-DD (opsional)", "required": False},
            {"name": "date_to", "description": "Tanggal akhir YYYY-MM-DD (opsional)", "required": False},
        ],
    },
    {
        "name": "vhp_explore_cloud_procedure",
        "description": "Panduan inspeksi skema tabel vhp.d1 dan kontrak biner r-code sebelum memanggil prosedur read-*bl.p apa pun.",
        "arguments": [
            {"name": "topic", "description": "Domain atau nama tabel yang dicari (mis. gl-journal, h-bill, debitor)", "required": True},
        ],
    },
]


def _jsonrpc_ok(req_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _jsonrpc_err(req_id: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    err: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": err}


def _expect_bool(args: dict[str, Any], key: str, default: bool) -> bool:
    if key not in args or args[key] is None:
        return default
    if not isinstance(args[key], bool):
        raise ValidationError(f"Argumen '{key}' harus bertipe boolean.")
    return args[key]


def _expect_int(args: dict[str, Any], key: str, default: int | None = None, *, minimum: int | None = None, maximum: int | None = None) -> int:
    if key not in args or args[key] is None:
        if default is None:
            raise ValidationError(f"Argumen '{key}' wajib diisi berupa bilangan bulat.")
        return default
    val = args[key]
    if isinstance(val, bool) or not isinstance(val, int):
        raise ValidationError(f"Argumen '{key}' harus bertipe integer.")
    if minimum is not None and val < minimum:
        raise ValidationError(f"Argumen '{key}' minimal {minimum}.")
    if maximum is not None and val > maximum:
        raise ValidationError(f"Argumen '{key}' maksimal {maximum}.")
    return val


def _expect_str(args: dict[str, Any], key: str, default: str | None = "") -> str:
    if key not in args or args[key] is None:
        if default is None:
            raise ValidationError(f"Argumen '{key}' wajib diisi berupa string.")
        return default
    if not isinstance(args[key], str):
        raise ValidationError(f"Argumen '{key}' harus bertipe string.")
    return args[key]


def _execute_mcp_tool(conn: sqlite3.Connection, settings: Settings, name: str, arguments: dict[str, Any]) -> Any:
    if name not in MCP_TOOLS_BY_NAME:
        raise ValidationError(f"Alat MCP tidak dikenal: '{name}'.")
    if not isinstance(arguments, dict):
        raise ValidationError("Parameter 'arguments' pada tools/call harus berupa objek JSON.")

    allowed_keys = set(MCP_TOOLS_BY_NAME[name]["inputSchema"]["properties"].keys())
    extra_keys = sorted(set(arguments.keys()) - allowed_keys)
    if extra_keys:
        raise ValidationError(f"Argumen tidak dikenal untuk {name}: {extra_keys}. Argumen valid: {sorted(allowed_keys)}.")

    if name == "vhp_cloud_status":
        return get_cloud_connection_status(conn, settings, probe_tcp=_expect_bool(arguments, "probe_tcp", True))

    if name == "vhp_list_cloud_procedures":
        return list_cloud_readonly_procedures(
            conn,
            search=_expect_str(arguments, "search", ""),
            domain=_expect_str(arguments, "domain", ""),
            verified_only=_expect_bool(arguments, "verified_only", False),
            executable_only=_expect_bool(arguments, "executable_only", False),
            limit=_expect_int(arguments, "limit", 150, minimum=1, maximum=500),
            offset=_expect_int(arguments, "offset", 0, minimum=0),
        )

    if name == "vhp_get_procedure_contract":
        proc = _expect_str(arguments, "procedure", None).strip()
        if not proc:
            raise ValidationError("Argumen 'procedure' tidak boleh kosong.")
        return get_cloud_procedure_contract(conn, proc)

    if name == "vhp_inspect_schema":
        table_name = _expect_str(arguments, "table_name", "").strip()
        if table_name:
            return query_rea_schema(conn, table_name=table_name)
        return query_rea_tables_paginated(
            conn,
            search=_expect_str(arguments, "search", ""),
            include_system=_expect_bool(arguments, "include_system", False),
            limit=_expect_int(arguments, "limit", 100, minimum=1, maximum=500),
            offset=_expect_int(arguments, "offset", 0, minimum=0),
        )

    if name == "vhp_get_access_matrix":
        return get_cloud_access_matrix(conn, settings, probe_live=_expect_bool(arguments, "probe_live", False))

    if name == "vhp_call_cloud_procedure":
        proc = _expect_str(arguments, "procedure", None).strip()
        inputs = arguments.get("inputs") or {}
        if not isinstance(inputs, dict):
            raise ValidationError("Argumen 'inputs' harus berupa objek JSON.")
        return call_cloud_readonly_procedure(conn, settings, procedure=proc, input_values=inputs)

    if name == "vhp_call_cloud_batch":
        calls = arguments.get("calls")
        if not isinstance(calls, list):
            raise ValidationError("Argumen 'calls' wajib berupa array objek panggilan.")
        return call_cloud_readonly_batch_public(conn, settings, calls)

    if name == "vhp_stream_fo_turnover":
        rdate = _expect_str(arguments, "report_date", "").strip() or None
        return fetch_cloud_fo_turnover(conn, settings, report_date=rdate)

    if name == "vhp_stream_pos_journal":
        d_from = _expect_str(arguments, "date_from", "").strip() or None
        d_to = _expect_str(arguments, "date_to", "").strip() or None
        inc_65 = _expect_bool(arguments, "include_article_turnover", True)
        return fetch_cloud_pos_journal(conn, settings, date_from=d_from, date_to=d_to, include_article_turnover=inc_65)

    if name == "vhp_stream_fo_journal":
        d_from = _expect_str(arguments, "date_from", "").strip() or None
        d_to = _expect_str(arguments, "date_to", "").strip() or None
        return fetch_cloud_fo_journal(conn, settings, date_from=d_from, date_to=d_to)

    if name == "vhp_stream_inventory_receiving":
        d_from = _expect_str(arguments, "date_from", "").strip() or None
        d_to = _expect_str(arguments, "date_to", "").strip() or None
        return fetch_cloud_receiving_gl(conn, settings, date_from=d_from, date_to=d_to)

    if name == "vhp_stream_reservations_and_occupancy":
        return fetch_cloud_occupancy_snapshot(conn, settings, mask_pii=_expect_bool(arguments, "mask_pii", True))

    if name == "vhp_stream_finance_gl_ar":
        return fetch_cloud_finance_gl_ar(
            conn,
            settings,
            include_coa=_expect_bool(arguments, "include_coa", True),
            include_journals=_expect_bool(arguments, "include_journals", True),
            include_ar=_expect_bool(arguments, "include_ar", True),
            journal_limit=_expect_int(arguments, "journal_limit", 200, minimum=1, maximum=2000),
            mask_pii=_expect_bool(arguments, "mask_pii", True),
        )

    if name == "vhp_stream_night_audit_report":
        rf = _expect_int(arguments, "rf", None, minimum=1, maximum=200)
        rdate = _expect_str(arguments, "report_date", "").strip() or None
        mask_pii = _expect_bool(arguments, "mask_pii", True)
        return fetch_cloud_night_audit_report(conn, settings, rf=rf, report_date=rdate, mask_pii=mask_pii)

    if name == "vhp_sync_local_cache":
        procs = arguments.get("procedures")
        if procs is not None and (not isinstance(procs, list) or not all(isinstance(x, str) for x in procs)):
            raise ValidationError("Argumen 'procedures' harus berupa daftar string nama prosedur read-*bl.p.")
        return sync_cloud_readonly_to_local(conn, settings, targets=procs)

    if name == "vhp_query_local_cache":
        tname = _expect_str(arguments, "table_name", None).strip()
        return query_owner_dataset(
            conn,
            tname,
            search=_expect_str(arguments, "search", ""),
            sort_by=_expect_str(arguments, "sort_by", ""),
            sort_dir=_expect_str(arguments, "sort_dir", "asc"),
            limit=_expect_int(arguments, "limit", 100, minimum=1, maximum=5000),
            offset=_expect_int(arguments, "offset", 0, minimum=0),
            reveal_pii=_expect_bool(arguments, "reveal_pii", False),
        )

    raise ValidationError(f"Alat MCP tidak diimplementasikan: {name}")


def _read_mcp_resource(conn: sqlite3.Connection, settings: Settings, uri: str) -> dict[str, Any]:
    if uri == "vhp://catalog/procedures":
        data = list_cloud_readonly_procedures(conn, limit=500, offset=0)
    elif uri == "vhp://catalog/schema-summary":
        data = query_rea_tables_paginated(conn, include_system=False, limit=500, offset=0)
    elif uri == "vhp://catalog/night-audit-reports":
        data = {"count": len(NIGHT_AUDIT_REPORT_CATALOG), "reports": list(NIGHT_AUDIT_REPORT_CATALOG)}
    elif uri == "vhp://catalog/access-policy":
        data = {
            "readonly_policy": "STRICT_ALLOWLIST_READ_ONLY",
            "appserver_url": settings.cloud_appserver_url,
            "blocked_write_risk_procedures": BLOCKED_WRITE_RISK_READ_PROCEDURES,
            "case_type_restricted_procedures": {
                k: {"allowed_case_types": sorted(v), "reason": CASE_TYPE_SAFETY_NOTES.get(k, "")}
                for k, v in sorted(ALLOWED_CASE_TYPES_BY_PROCEDURE.items())
            },
            "local_export_files_used": False,
            "sanghyang_analytics_stream_mapping": {
                "revenue_fo_turnover": {
                    "mcp_tool": "vhp_stream_fo_turnover",
                    "http_endpoint": f"{settings.api_prefix}/cloud/stream/fo-turnover",
                    "cloud_procedures": ["read-nitehistbl.p(rf=85,93)", "read-segmentstatbl.p"],
                    "replaces_manual_upload": "F/O Turnover (.txt) & DRR (.xls)",
                },
                "penjualan_pos_journal": {
                    "mcp_tool": "vhp_stream_pos_journal",
                    "http_endpoint": f"{settings.api_prefix}/cloud/stream/pos-journal",
                    "cloud_procedures": ["read-nitehistbl.p(rf=10,65)"],
                    "replaces_manual_upload": "Output File.txt / Restaurant Transaction Journal",
                },
                "jurnalFo_fo_journal": {
                    "mcp_tool": "vhp_stream_fo_journal",
                    "http_endpoint": f"{settings.api_prefix}/cloud/stream/fo-journal",
                    "cloud_procedures": ["read-nitehistbl.p(rf=50)"],
                    "replaces_manual_upload": "F/O Journal Transaction (.txt)",
                },
                "pembelian_receiving": {
                    "mcp_tool": "vhp_stream_inventory_receiving",
                    "http_endpoint": f"{settings.api_prefix}/cloud/stream/receiving",
                    "cloud_procedures": ["read-gl-jouhdrbl.p(ct=4,jtype=6)", "read-gl-journal1bl.p(ct=1)", "read-l-artikelbl.p"],
                    "replaces_manual_upload": "vhpprint.txt / Receiving List",
                },
            },
            "access_matrix": get_cloud_access_matrix(conn, settings, probe_live=False),
        }
    else:
        raise ValidationError(f"URI resource MCP tidak dikenal: {uri!r}.")

    return {
        "contents": [
            {
                "uri": uri,
                "mimeType": "application/json",
                "text": json.dumps(data, ensure_ascii=False, indent=2),
            }
        ]
    }


def _get_mcp_prompt(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    if name == "vhp_sync_analytics_guide":
        d_from = str(arguments.get("date_from") or "<YYYY-MM-DD>")
        d_to = str(arguments.get("date_to") or "<YYYY-MM-DD>")
        return {
            "description": "Panduan streaming langsung VHP Cloud Read-Only ke sanghyang-analytics (Supabase/Vercel).",
            "messages": [
                {
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": (
                            f"Tarik data operasional murni baca-saja dari VHP Cloud untuk periode {d_from} s.d. {d_to} "
                            "menggunakan alat MCP vhp_stream_fo_turnover, vhp_stream_pos_journal, vhp_stream_fo_journal, "
                            "dan vhp_stream_inventory_receiving. Pastikan nol data ekspor lokal dipakai dan lakukan "
                            "validasi rekonsiliasi sebelum upsert idempoten ke Supabase sanghyang-analytics."
                        ),
                    },
                }
            ],
        }
    if name == "vhp_explore_cloud_procedure":
        topic = str(arguments.get("topic") or "").strip()
        if not topic:
            raise ValidationError("Argumen 'topic' wajib diisi untuk prompt vhp_explore_cloud_procedure.")
        return {
            "description": f"Eksplorasi prosedur & skema VHP Cloud untuk topik '{topic}'.",
            "messages": [
                {
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": (
                            f"1. Panggil vhp_list_cloud_procedures(search={topic!r}) dan vhp_inspect_schema(search={topic!r}).\n"
                            "2. Panggil vhp_get_procedure_contract untuk prosedur kandidat dan periksa live_execution_allowed serta case_type_hints.\n"
                            "3. Jika live_execution_allowed=true, panggil vhp_call_cloud_procedure dengan parameter INPUT persis sesuai kontrak r-code."
                        ),
                    },
                }
            ],
        }
    raise ValidationError(f"Prompt MCP tidak dikenal: {name!r}.")


def handle_mcp_jsonrpc_message(
    conn: sqlite3.Connection,
    settings: Settings,
    payload: Any,
) -> tuple[dict[str, Any] | None, str, str]:
    """Memproses satu pesan JSON-RPC 2.0 MCP secara stateless dan mengembalikan (response_or_none, mcp_method, mcp_name)."""
    if not isinstance(payload, dict):
        return _jsonrpc_err(None, -32600, "Invalid Request: objek JSON-RPC 2.0 wajib berupa objek JSON."), "", ""
    if payload.get("jsonrpc") != "2.0":
        return _jsonrpc_err(payload.get("id"), -32600, "Invalid Request: field 'jsonrpc' wajib bernilai '2.0'."), "", ""

    method = payload.get("method")
    if not isinstance(method, str) or not method.strip():
        return _jsonrpc_err(payload.get("id"), -32600, "Invalid Request: field 'method' wajib berupa string."), "", ""

    is_notification = "id" not in payload
    req_id = payload.get("id")
    params = payload.get("params")
    if params is None:
        params = {}
    if not isinstance(params, dict):
        return (None if is_notification else _jsonrpc_err(req_id, -32602, "Invalid Params: 'params' wajib berupa objek JSON.")), method, ""

    mcp_name = ""

    if method == "notifications/initialized" or method.startswith("notifications/"):
        return None, method, ""

    if method == "initialize":
        req_ver = str(params.get("protocolVersion") or "").strip()
        negotiated = req_ver if req_ver in MCP_SUPPORTED_VERSIONS else MCP_DEFAULT_PROTOCOL_VERSION
        result = {
            "protocolVersion": negotiated,
            "capabilities": {
                "tools": {"listChanged": False},
                "resources": {"subscribe": False, "listChanged": False},
                "prompts": {"listChanged": False},
            },
            "serverInfo": {
                "name": MCP_SERVER_NAME,
                "version": MCP_SERVER_VERSION,
            },
            "instructions": MCP_INSTRUCTIONS,
        }
        return (None if is_notification else _jsonrpc_ok(req_id, result)), method, ""

    if method == "ping":
        return (None if is_notification else _jsonrpc_ok(req_id, {})), method, ""

    if method == "tools/list":
        return (None if is_notification else _jsonrpc_ok(req_id, {"tools": MCP_TOOLS})), method, ""

    if method == "tools/call":
        tool_name = params.get("name")
        if not isinstance(tool_name, str) or not tool_name.strip():
            return (None if is_notification else _jsonrpc_err(req_id, -32602, "Invalid Params: 'name' wajib berupa string nama alat MCP.")), method, ""
        mcp_name = tool_name.strip()
        tool_args = params.get("arguments")
        if tool_args is None:
            tool_args = {}
        if not isinstance(tool_args, dict):
            return (None if is_notification else _jsonrpc_err(req_id, -32602, "Invalid Params: 'arguments' wajib berupa objek JSON.")), method, mcp_name
        try:
            data = _execute_mcp_tool(conn, settings, mcp_name, tool_args)
            res_body = {
                "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False)}],
                "structuredContent": data,
                "isError": False,
            }
            return (None if is_notification else _jsonrpc_ok(req_id, res_body)), method, mcp_name
        except ValidationError as exc:
            return (None if is_notification else _jsonrpc_err(req_id, -32602, str(exc), {"code": "ValidationError"})), method, mcp_name
        except DomainError as exc:
            err_payload = {"error": str(exc), "code": exc.__class__.__name__, "status": exc.status_code}
            res_body = {
                "content": [{"type": "text", "text": json.dumps(err_payload, ensure_ascii=False)}],
                "structuredContent": err_payload,
                "isError": True,
            }
            return (None if is_notification else _jsonrpc_ok(req_id, res_body)), method, mcp_name
        except (sqlite3.Error, OSError, RuntimeError, ValueError, KeyError, TypeError) as exc:
            return (None if is_notification else _jsonrpc_err(req_id, -32603, f"Internal Error: {type(exc).__name__}: {exc}")), method, mcp_name

    if method == "resources/list":
        return (None if is_notification else _jsonrpc_ok(req_id, {"resources": MCP_RESOURCES})), method, ""

    if method == "resources/read":
        uri = params.get("uri")
        if not isinstance(uri, str) or not uri.strip():
            return (None if is_notification else _jsonrpc_err(req_id, -32602, "Invalid Params: 'uri' wajib berupa string URI resource.")), method, ""
        mcp_name = uri.strip()
        try:
            data = _read_mcp_resource(conn, settings, mcp_name)
            return (None if is_notification else _jsonrpc_ok(req_id, data)), method, mcp_name
        except ValidationError as exc:
            return (None if is_notification else _jsonrpc_err(req_id, -32602, str(exc))), method, mcp_name

    if method == "prompts/list":
        return (None if is_notification else _jsonrpc_ok(req_id, {"prompts": MCP_PROMPTS})), method, ""

    if method == "prompts/get":
        pname = params.get("name")
        if not isinstance(pname, str) or not pname.strip():
            return (None if is_notification else _jsonrpc_err(req_id, -32602, "Invalid Params: 'name' wajib berupa string nama prompt.")), method, ""
        mcp_name = pname.strip()
        pargs = params.get("arguments") or {}
        if not isinstance(pargs, dict):
            return (None if is_notification else _jsonrpc_err(req_id, -32602, "Invalid Params: 'arguments' wajib berupa objek JSON.")), method, mcp_name
        try:
            data = _get_mcp_prompt(mcp_name, pargs)
            return (None if is_notification else _jsonrpc_ok(req_id, data)), method, mcp_name
        except ValidationError as exc:
            return (None if is_notification else _jsonrpc_err(req_id, -32602, str(exc))), method, mcp_name

    return (None if is_notification else _jsonrpc_err(req_id, -32601, f"Method not found: {method}")), method, ""


async def mcp_http_endpoint(request: Request, settings: Settings) -> Response:
    """Handler Stateless Streamable HTTP (/mcp) untuk MCP JSON-RPC 2.0 dengan header Mcp-Method & Mcp-Name."""
    if request.method == "GET":
        return JSONResponse(
            {
                "server": MCP_SERVER_NAME,
                "version": MCP_SERVER_VERSION,
                "protocol": "MCP JSON-RPC 2.0 Stateless Streamable HTTP",
                "protocol_version": MCP_DEFAULT_PROTOCOL_VERSION,
                "readonly_enforced": True,
                "endpoint": settings.api_mcp_url,
                "tools_count": len(MCP_TOOLS),
                "resources_count": len(MCP_RESOURCES),
                "prompts_count": len(MCP_PROMPTS),
                "usage": "Kirim permintaan POST application/json dengan payload JSON-RPC 2.0 (initialize, tools/list, tools/call, resources/list, resources/read).",
            },
            headers={"Mcp-Method": "discovery", "Mcp-Name": MCP_SERVER_NAME},
        )

    raw = await request.body()
    if not raw.strip():
        return JSONResponse(
            _jsonrpc_err(None, -32700, "Parse error: body JSON-RPC kosong."),
            status_code=400,
            headers={"Mcp-Method": "parse_error"},
        )
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        return JSONResponse(
            _jsonrpc_err(None, -32700, f"Parse error: JSON tidak valid ({exc})."),
            status_code=400,
            headers={"Mcp-Method": "parse_error"},
        )

    def _run_sync() -> tuple[Any, str, str]:
        conn = connect_db(settings.db_path)
        try:
            if isinstance(parsed, list):
                if not parsed:
                    return _jsonrpc_err(None, -32600, "Invalid Request: array batch JSON-RPC kosong."), "batch", ""
                responses: list[dict[str, Any]] = []
                last_m = "batch"
                last_n = ""
                for item in parsed:
                    r, m, n = handle_mcp_jsonrpc_message(conn, settings, item)
                    if m:
                        last_m = m
                    if n:
                        last_n = n
                    if r is not None:
                        responses.append(r)
                return (responses if responses else None), last_m, last_n
            return handle_mcp_jsonrpc_message(conn, settings, parsed)
        finally:
            conn.close()

    resp_obj, mcp_method, mcp_name = await run_in_threadpool(_run_sync)
    headers: dict[str, str] = {}
    if mcp_method:
        headers["Mcp-Method"] = mcp_method
    if mcp_name:
        headers["Mcp-Name"] = mcp_name

    if resp_obj is None:
        return Response(status_code=202, headers=headers)
    return JSONResponse(resp_obj, status_code=200, headers=headers)


_MAX_STDIO_CONTENT_LENGTH = 10_000_000


def _write_stdio_frame(stdout_buf: Any, payload: Any, *, use_content_length: bool) -> None:
    out_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if use_content_length:
        stdout_buf.write(f"Content-Length: {len(out_bytes)}\r\n\r\n".encode("ascii") + out_bytes)
    else:
        stdout_buf.write(out_bytes + b"\n")
    stdout_buf.flush()


def run_mcp_stdio(settings: Settings) -> int:
    """Menjalankan server MCP lewat transport stdio (newline-delimited JSON-RPC 2.0 + dukungan header Content-Length)."""
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    stdin_buf = sys.stdin.buffer
    stdout_buf = sys.stdout.buffer
    try:
        while True:
            first_line = stdin_buf.readline()
            if not first_line:
                break
            stripped = first_line.strip()
            if not stripped:
                continue

            if not stripped.startswith((b"{", b"[")) and b":" in stripped:
                headers: dict[str, bytes] = {}
                cur_line = stripped
                while True:
                    if b":" in cur_line:
                        h_name, h_val = cur_line.split(b":", 1)
                        headers[h_name.strip().lower()] = h_val.strip()
                    hdr = stdin_buf.readline()
                    if not hdr or hdr in (b"\r\n", b"\n"):
                        break
                    cur_line = hdr.strip()
                raw_cl = headers.get(b"content-length")
                if raw_cl is None:
                    _write_stdio_frame(
                        stdout_buf,
                        _jsonrpc_err(None, -32700, "Parse error: blok header tidak menyertakan Content-Length."),
                        use_content_length=True,
                    )
                    continue
                try:
                    content_len = int(raw_cl)
                except ValueError:
                    _write_stdio_frame(
                        stdout_buf,
                        _jsonrpc_err(None, -32700, "Parse error: header Content-Length tidak valid."),
                        use_content_length=True,
                    )
                    continue
                if content_len <= 0 or content_len > _MAX_STDIO_CONTENT_LENGTH:
                    _write_stdio_frame(
                        stdout_buf,
                        _jsonrpc_err(
                            None,
                            -32700,
                            f"Parse error: Content-Length di luar batas aman (1..{_MAX_STDIO_CONTENT_LENGTH}).",
                        ),
                        use_content_length=True,
                    )
                    continue
                body_bytes = stdin_buf.read(content_len)
                if len(body_bytes) < content_len:
                    _write_stdio_frame(
                        stdout_buf,
                        _jsonrpc_err(None, -32700, "Parse error: EOF lebih awal sebelum seluruh Content-Length terbaca."),
                        use_content_length=True,
                    )
                    break
                use_content_length = True
            else:
                body_bytes = stripped
                use_content_length = False

            try:
                parsed = json.loads(body_bytes.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                resp_obj: Any = _jsonrpc_err(None, -32700, f"Parse error: {exc}")
            else:
                if isinstance(parsed, list):
                    if not parsed:
                        resp_obj = _jsonrpc_err(None, -32600, "Invalid Request: array batch JSON-RPC kosong.")
                    else:
                        batch_out = []
                        for item in parsed:
                            r, _, _ = handle_mcp_jsonrpc_message(conn, settings, item)
                            if r is not None:
                                batch_out.append(r)
                        resp_obj = batch_out if batch_out else None
                else:
                    resp_obj, _, _ = handle_mcp_jsonrpc_message(conn, settings, parsed)

            if resp_obj is None:
                continue
            _write_stdio_frame(stdout_buf, resp_obj, use_content_length=use_content_length)
    finally:
        conn.close()
    return 0
