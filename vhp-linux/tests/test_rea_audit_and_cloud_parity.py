"""Pengujian audit REA mendalam, ekstraksi biner r-code 139/139, autentikasi DECODE-STRING1, dan proteksi zero-data-loss."""

from __future__ import annotations

import asyncio
import shutil
import sqlite3
from pathlib import Path

import httpx
import pytest
from conftest import require_windows_vhp_source, seed_minimal_local_pms_master
from vhp_linux.app import create_app
from vhp_linux.cloud_client import (
    ZISTATUS_MAP,
    _build_params_payload,
    _parse_nitehist_rf85,
    _parse_nitehist_rf93,
    _redact_sensitive_outputs,
    call_cloud_readonly_procedure,
    clear_cloud_auth_cache,
    decode_vhp_usercode,
    run_java_bridge,
    sync_cloud_readonly_to_local,
    verify_vhp_operator_password,
)
from vhp_linux.cloud_client import test_cloud_connection as verify_cloud_connection
from vhp_linux.config import load_settings
from vhp_linux.db import (
    bootstrap_from_windows_vhp,
    connect_db,
    init_schema,
    purge_vhp_xls_data,
)
from vhp_linux.rea.bl_contracts import (
    CORE_READ_PROCEDURE_SPECS,
    extract_readonly_bl_procedures,
)
from vhp_linux.rea.openedge_d1 import extract_openedge_schema
from vhp_linux.services import (
    ConflictError,
    ForbiddenError,
    ValidationError,
    checkin_reservation,
    checkout_reservation,
    create_reservation,
    get_drr_report,
    get_reservation,
    list_reservations,
    post_folio_line,
    run_night_audit_rollup,
    update_room_status,
)

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
ROOT_ENV_FILE = WORKSPACE_ROOT / ".env"


def _optional_env_file() -> Path | None:
    return ROOT_ENV_FILE if ROOT_ENV_FILE.is_file() else None


def test_all_139_read_procedures_decoded_from_binary_rcode_with_zero_d1_drift():
    require_windows_vhp_source(WORKSPACE_ROOT, "vhplib/BL/vhpbl.pl", "localDB/vhp.d1")
    bl_pl = WORKSPACE_ROOT / "vhplib" / "BL" / "vhpbl.pl"
    d1 = extract_openedge_schema(WORKSPACE_ROOT / "localDB" / "vhp.d1")
    known_tbls = {t.table_name.lower() for t in d1.tables if not t.is_system}
    d1_fields: dict[str, dict[str, tuple[str, int]]] = {}
    for f in d1.fields:
        d1_fields.setdefault(f.table_name.lower(), {})[f.field_name.lower()] = (f.data_type.upper(), int(f.extent))

    procs = extract_readonly_bl_procedures(bl_pl, known_user_tables=known_tbls)
    assert len(procs) == 139
    assert all(p.rcode_signature_verified for p in procs)
    assert all(len(p.params_spec) >= 1 for p in procs)
    assert sum(1 for p in procs if p.spec_verified) == len(CORE_READ_PROCEDURE_SPECS) == 15

    by_name = {p.proc_name: p for p in procs}

    # 1. Seluruh 4 spesifikasi inti yang sebelumnya keliru wajib cocok 1:1 dengan biner r-code
    assert by_name["read-hotelnamebl.p"].params_spec[0]["name"] == "param-str"
    assert by_name["read-hotelnamebl.p"].params_spec[0]["type"] == "CHARACTER"

    art_params = [(p["name"], p["type"]) for p in by_name["read-artikel1bl.p"].params_spec]
    assert len(art_params) == 8
    assert ("artart", "INTEGER") in art_params
    assert ("actFlag", "LOGICAL") in art_params

    rl_params = [(p["name"], p["type"]) for p in by_name["read-res-linebl.p"].params_spec]
    assert len(rl_params) == 12
    assert ("kontcode", "CHARACTER") in rl_params

    bl1_params = [(p["name"], p["type"]) for p in by_name["read-bill-line1bl.p"].params_spec]
    assert len(bl1_params) == 9
    assert ("pvILanguage", "INTEGER") in bl1_params
    assert ("epreis", "DECIMAL") in bl1_params
    assert ("betrag", "DECIMAL") in bl1_params

    # 2. Multi-temp-table read-checklistbl.p mengekstrak seluruh 21 temp-table tanpa galat
    assert len(by_name["read-checklistbl.p"].tt_columns) == 21
    assert "t-hoteldpt" in by_name["read-checklistbl.p"].tt_columns
    assert "t-gl-acct" in by_name["read-checklistbl.p"].tt_columns

    # 3. Urutan rpos r-code menempatkan rateLocal di posisi 5 (mencegah Error 12324) dan verbindung extent=3
    genstat_cols = [c["name"] for c in by_name["read-genstatbl.p"].tt_columns["t-genstat"]]
    assert genstat_cols[5] == "rateLocal"

    zimmer_cols = {c["name"]: c for c in by_name["read-zimmerbl.p"].tt_columns["t-zimmer"]}
    assert zimmer_cols["verbindung"]["type"] == "CHARACTER"
    assert zimmer_cols["verbindung"]["extent"] == 3

    # 4. Kolom temp-table komputasi tambahan (tidak ada di vhp.d1) ikut terekstrak
    assert any(c["name"] == "bl-recid" for c in by_name["read-bill1bl.p"].tt_columns["t-bill"])
    assert any(c["name"] == "tool-tip" for c in by_name["read-bill-line1bl.p"].tt_columns["t-bill-line"])
    assert any(c["name"] == "hbill-recid" for c in by_name["read-h-bill1bl.p"].tt_columns["t-h-bill"])

    # 5. Nol ketidakcocokan tipe/extent terhadap skema vhp.d1 di seluruh 147 temp-table
    for p in procs:
        for tt_name, cols in p.tt_columns.items():
            base_tbl = tt_name.lower().removeprefix("t-")
            if base_tbl not in d1_fields:
                continue
            for col in cols:
                cn = col["name"].lower()
                if cn in d1_fields[base_tbl]:
                    exp_dt, exp_ext = d1_fields[base_tbl][cn]
                    assert (col["type"], col["extent"]) == (exp_dt, exp_ext), f"{p.proc_name} {tt_name}.{cn}"


def test_vhp_decode_string1_password_verification_and_redaction():
    # Bangun contoh usercode sintetis mengikuti algoritma DECODE-STRING1 (tanpa rahasia nyata)
    for shift in (3, 4, 7, 9):
        prefix_ch = chr(71 + shift)
        plain_body = "0421SamplePass"
        encoded = prefix_ch + "".join(chr(ord(c) + shift) for c in plain_body)
        parsed = decode_vhp_usercode(encoded)
        assert parsed == ("0421", "SamplePass")
        assert verify_vhp_operator_password(encoded, "SamplePass") is True
        assert verify_vhp_operator_password(encoded, "WrongPass") is False
        assert verify_vhp_operator_password(encoded, "") is False

    assert decode_vhp_usercode("") is None
    assert decode_vhp_usercode("abc") is None
    assert verify_vhp_operator_password("KABCDpass", "pass") is False

    redacted = _redact_sensitive_outputs(
        {"t-bediener": [{"userinit": "99", "username": "TEST", "usercode": "J1234secret"}]}
    )
    assert redacted["t-bediener"][0]["usercode"] == "***REDACTED***"


def test_zistatus_canonical_mapping_covers_all_codes_0_to_9():
    assert ZISTATUS_MAP[0] == ("VC", "VACANT")
    assert ZISTATUS_MAP[1] == ("VC", "VACANT")
    assert ZISTATUS_MAP[2] == ("VD", "VACANT")
    assert ZISTATUS_MAP[3] == ("OD", "DEPARTURE")
    assert ZISTATUS_MAP[4] == ("OD", "OCCUPIED")
    assert ZISTATUS_MAP[5] == ("OC", "OCCUPIED")
    assert ZISTATUS_MAP[6] == ("OOO", "OOO")
    assert ZISTATUS_MAP[7] == ("OS", "VACANT")
    assert ZISTATUS_MAP[8] == ("OC", "OCCUPIED")
    assert ZISTATUS_MAP[9] == ("OS", "VACANT")


def test_build_params_payload_fails_fast_on_unknown_input_key(tmp_path: Path):
    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "data")
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    try:
        with pytest.raises(ValidationError, match="Parameter input tidak dikenal"):
            _build_params_payload(conn, "read-l-hauptgrpbl.p", input_values={"int1": 1})
        valid = _build_params_payload(conn, "read-l-hauptgrpbl.p", input_values={"grpNo": 1})
        assert valid[0]["name"] == "grpNo"
        assert valid[0]["value"] == 1
    finally:
        conn.close()


def test_java_batch_read_enforces_strict_readonly_allowlist(tmp_path: Path):
    cfg = load_settings(env_file=_optional_env_file(), data_dir=tmp_path / "data")
    if not cfg.cloud_o4glrt_jar.is_file():
        pytest.skip("o4glrt.jar belum terpasang")
    res = run_java_bridge(
        cfg,
        {
            "action": "batch-read",
            "appserver_url": cfg.cloud_appserver_url,
            "calls": [
                {"id": "ok1", "procedure": "read-todaybl.p", "params": [{"name": "to-day", "mode": "OUTPUT", "type": "DATE"}]},
                {"id": "bad1", "procedure": "delete-bedienerbl.p", "params": []},
            ],
        },
    )
    assert res["ok"] is False
    assert res["error_code"] == "FORBIDDEN_PROCEDURE"


def test_bootstrap_purges_all_vhp_xls_data_and_ignores_vhp_xls_file(tmp_path: Path):
    # Buat salinan sumber yang bahkan memiliki berkas bernama VHP.xls -> bootstrap WAJIB mengabaikannya
    # dan WAJIB membersihkan seluruh data peninggalan VHP.xls dari SQLite!
    src = tmp_path / "vhp_src"
    src.mkdir()
    for name in ("localDB", "vhplib", "fo-excel", "config", "VHPPrint", "LNL", "Output File.txt", "vhpprint.txt"):
        target = WORKSPACE_ROOT / name
        if target.exists():
            (src / name).symlink_to(target)
    drr_src = WORKSPACE_ROOT / "fo-excel" / "DRR-SHY.xls"
    if drr_src.is_file():
        shutil.copy2(drr_src, src / "VHP.xls")
    else:
        (src / "VHP.xls").write_bytes(b"dummy-legacy-export-file-ignored-by-bootstrap")

    data_dir = tmp_path / "data"
    settings = load_settings(vhp_source_dir=src, data_dir=data_dir)
    bootstrap_from_windows_vhp(settings, force=False)

    # Suntikkan rekaman peninggalan VHP.xls + data Cloud aktif ke SQLite untuk menguji pembersihan dan preservasi Cloud
    conn = connect_db(settings.db_path)
    try:
        cur = conn.execute(
            """INSERT INTO drr_snapshots
               (report_date, print_date, source, total_rooms_available, rooms_occupied,
                occupancy_pct, adr, nett_revenue_today, service_charge_today,
                gov_tax_today, gross_revenue_today, nett_revenue_mtd, nett_revenue_ytd, created_at)
               VALUES ('2026-08-31', '2026-09-01', 'VHP.xls', 61, 20, 32.79, 315011.9,
                       14746719.84, 1474671.96, 1622139.19, 17843530.99, 14746719.84, 14746719.84, '2026-12-05T00:00:00Z')"""
        )
        xls_snap_id = cur.lastrowid
        conn.execute(
            """INSERT INTO drr_lines
               (snapshot_id, sheet, section, row_no, code, label, today_actual, today_budget,
                mtd_actual, mtd_budget, ytd_actual, ytd_budget, service_today, tax_today)
               VALUES (?, 'Summary', 'REVENUE SUMMARY', 1, '', 'Rooms', 100.0, 0, 100.0, 0, 100.0, 0, 0, 0)""",
            (xls_snap_id,),
        )
        conn.execute(
            """INSERT INTO drr_snapshots
               (report_date, print_date, source, total_rooms_available, rooms_occupied,
                occupancy_pct, adr, nett_revenue_today, service_charge_today,
                gov_tax_today, gross_revenue_today, nett_revenue_mtd, nett_revenue_ytd, created_at)
               VALUES ('2026-12-04', '2026-12-05', 'VHP Cloud ReadOnly', 61, 15, 24.59, 544834.0,
                       29608881.0, 2960888.1, 3256976.9, 35826746.0, 86172199.0, 10470438459.5, '2026-12-05T16:00:00Z')"""
        )
        conn.execute(
            """INSERT OR REPLACE INTO artikel
               (art_no, name, dept_name, article_kind, taxable, unit_price, source)
               VALUES ('000040', 'Cash', 'Front Office', 'PAYMENT', 0, 0.0, 'VHP.xls')"""
        )
        conn.execute(
            """INSERT OR REPLACE INTO artikel
               (art_no, name, dept_name, article_kind, taxable, unit_price, source, cloud_artnr, cloud_dept_no, active)
               VALUES ('100', 'Lodging (Room Revenue)', 'Front Office', 'REVENUE', 1, 0.0, 'VHP Cloud ReadOnly', 100, 0, 1)"""
        )
        conn.execute(
            """INSERT OR REPLACE INTO import_batches
               (source_name, source_path, sha256, record_count, reconciled, details_json, imported_at)
               VALUES ('VHP.xls', '/tmp/VHP.xls', 'deadbeef', 659, 1, '{}', '2026-12-05T00:00:00Z')"""
        )
        conn.execute(
            """INSERT OR REPLACE INTO import_batches
               (source_name, source_path, sha256, record_count, reconciled, details_json, imported_at)
               VALUES ('VHP Cloud ReadOnly', 'AppServerDC://54.151.254.231:3101', 'live-cloud-readonly', 10918, 1, '{}', '2026-12-05T16:00:00Z')"""
        )
        conn.commit()
    finally:
        conn.close()

    # 1. bootstrap(force=False) otomatis membersihkan seluruh data VHP.xls tanpa menghapus data Cloud
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    try:
        assert conn.execute("SELECT COUNT(*) FROM drr_snapshots WHERE LOWER(source) LIKE '%vhp.xls%'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM drr_lines WHERE snapshot_id = ?", (xls_snap_id,)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM artikel WHERE LOWER(source) LIKE '%vhp.xls%'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM import_batches WHERE LOWER(source_name) LIKE '%vhp.xls%'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM drr_snapshots WHERE source = 'VHP Cloud ReadOnly'").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM import_batches WHERE source_name = 'VHP Cloud ReadOnly'").fetchone()[0] == 1
    finally:
        conn.close()

    # 2. bootstrap(force=True) meski berkas VHP.xls ada di disk: 0 data VHP.xls, 0 snapshot templat kosong,
    #    dan tetap mempertahankan snapshot/batch/artikel Cloud!
    bootstrap_from_windows_vhp(settings, force=True)
    conn = connect_db(settings.db_path)
    try:
        assert conn.execute("SELECT COUNT(*) FROM drr_snapshots WHERE LOWER(source) LIKE '%vhp.xls%'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM drr_snapshots WHERE source = 'fo-excel/DRR-SHY.xls'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM drr_snapshots WHERE source = 'VHP Cloud ReadOnly'").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM artikel WHERE LOWER(source) LIKE '%vhp.xls%'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM artikel WHERE source = 'VHP Cloud ReadOnly'").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM artikel WHERE source = 'fo-excel/DRR-SHY.xls'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM hoteldpt WHERE LOWER(source) LIKE '%vhp.xls%'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM import_batches WHERE LOWER(source_name) LIKE '%vhp.xls%'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM import_batches WHERE source_name = 'VHP Cloud ReadOnly'").fetchone()[0] == 1
    finally:
        conn.close()
    shutil.rmtree(data_dir, ignore_errors=True)


def test_purge_vhp_xls_data_respects_fk_constraints_and_cloud_checkin_uses_art_100(tmp_path: Path):
    db_path = tmp_path / "fk_purge.db"
    conn = connect_db(db_path)
    try:
        init_schema(conn)
        conn.execute(
            """INSERT INTO hotel_config
               (id, hotel_name, address, phone, currency, total_rooms, service_charge_rate, gov_tax_rate,
                business_date, source_note, updated_at)
               VALUES (1, 'TEST', 'ADDR', '000', 'IDR', 10, 0.1, 0.1, '2026-12-05', 'test', '2026-12-05T00:00:00Z')"""
        )
        # 1. FK-referenced & unreferenced zimkateg/segment/hoteldpt/artikel/drr_snapshots bersumber VHP.xls
        conn.execute("INSERT INTO zimkateg (code, description, source) VALUES ('SD', 'Deluxe', 'VHP.xls')")
        conn.execute("INSERT INTO zimkateg (code, description, source) VALUES ('OLD', 'Legacy Unused', 'VHP.xls')")
        conn.execute(
            "INSERT INTO zimmer (room_no, category_code, hk_status, fo_status, source, updated_at) VALUES ('101', 'SD', 'VC', 'VACANT', 'VHP Cloud ReadOnly', '2026-12-05T00:00:00Z')"
        )
        conn.execute("INSERT INTO segment (code, name, segment_group, source) VALUES ('01', 'FIT', 'INDIVIDUAL', 'VHP.xls')")
        conn.execute("INSERT INTO segment (code, name, segment_group, source) VALUES ('98', 'OLDSEG', 'OTHER', 'VHP.xls')")
        conn.execute("INSERT INTO hoteldpt (dept_no, name, category, source) VALUES (0, 'Front Office', 'Rooms', 'VHP.xls+Output File.txt')")
        conn.execute("INSERT INTO hoteldpt (dept_no, name, category, source) VALUES (99, 'Unused XLS Dept', 'Other', 'VHP.xls')")
        conn.execute(
            "INSERT INTO artikel (art_no, name, dept_name, article_kind, source) VALUES ('000040', 'Cash', 'Front Office', 'PAYMENT', 'VHP.xls')"
        )
        conn.execute(
            """INSERT INTO artikel (art_no, name, dept_name, article_kind, taxable, source, cloud_artnr, cloud_dept_no, active)
               VALUES ('100', 'Lodging (Room Revenue)', 'Front Office', 'REVENUE', 1, 'VHP Cloud ReadOnly', 100, 0, 1)"""
        )
        res = create_reservation(
            conn,
            {
                "guest_name": "FK Purge Guest",
                "category_code": "SD",
                "segment_code": "01",
                "room_no": "101",
                "arrival_date": "2026-12-05",
                "departure_date": "2026-12-06",
                "room_rate": 500000.0,
            },
        )
        stats = purge_vhp_xls_data(conn)
        conn.commit()

        assert stats["zimkateg"] == 1  # OLD dihapus, SD dipertahankan (FK) dengan source bersih
        assert stats["segment"] == 1   # 98 dihapus, 01 dipertahankan (FK) dengan source bersih
        assert stats["hoteldpt"] == 2  # kedua dept bersumber VHP.xls / Output File.txt dihapus bersih
        assert stats["artikel"] == 1   # 000040 dihapus
        for tbl in ("zimkateg", "segment", "hoteldpt", "artikel", "drr_snapshots"):
            assert conn.execute(
                f"SELECT COUNT(*) FROM {tbl} WHERE LOWER(source) LIKE '%vhp.xls%' OR LOWER(source) LIKE '%output file.txt%'"
            ).fetchone()[0] == 0

        # 2. Check-in ketika artikel Cloud 100 tersedia wajib memposting art_no='100' (bukan RM-LODG)
        ci = checkin_reservation(conn, res["resnr"], {"version": res["version"]})
        charge = conn.execute(
            "SELECT art_no FROM bill_line WHERE rechnr = ? AND line_kind = 'CHARGE' LIMIT 1",
            (ci["folio_no"],),
        ).fetchone()
        assert charge is not None
        assert charge["art_no"] == "100"
    finally:
        conn.close()


def test_bootstrap_offline_without_any_xls_file_supports_full_pms_lifecycle(tmp_path: Path):
    src = tmp_path / "vhp_no_exports"
    src.mkdir()
    for name in ("localDB", "vhplib", "config", "VHPPrint", "LNL"):
        target = WORKSPACE_ROOT / name
        if target.exists():
            (src / name).symlink_to(target)

    settings = load_settings(vhp_source_dir=src, data_dir=tmp_path / "data")
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    try:
        # Mode murni Cloud: nol berkas ekspor lokal yang diimpor
        assert conn.execute("SELECT COUNT(*) FROM pos_transactions").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM inv_receivings").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM drr_snapshots").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM rea_tables WHERE is_system = 0").fetchone()[0] == 354
        assert conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures").fetchone()[0] == 139

        # Setelah master lokal minimal tersedia, siklus lengkap PMS tetap berjalan 100%
        seed_minimal_local_pms_master(conn)

        res = create_reservation(
            conn,
            {
                "guest_name": "Offline No-XLS Guest",
                "category_code": "SD",
                "segment_code": "01",
                "room_no": "101",
                "arrival_date": "2026-12-05",
                "departure_date": "2026-12-06",
                "room_rate": 500000.0,
            },
        )
        ci = checkin_reservation(conn, res["resnr"], {"version": res["version"]})
        folio = conn.execute("SELECT balance, version FROM bill WHERE rechnr = ?", (ci["folio_no"],)).fetchone()
        assert float(folio["balance"]) == 605000.0
        post_folio_line(
            conn,
            ci["folio_no"],
            {"mode": "PAYMENT", "art_no": "000040", "amount": 605000.0, "version": folio["version"]},
        )
        co = checkout_reservation(conn, res["resnr"], {"version": ci["version"]})
        assert co["status"] == "CHECKED_OUT"
        audit = run_night_audit_rollup(conn, audit_date="2026-12-05")
        assert audit["snapshot"]["source"] == "Night Audit Linux"
        assert audit["sheets"] == ["Summary"]
    finally:
        conn.close()


def test_legacy_db_with_vhp_xls_ddl_and_source_note_is_cleaned_to_zero_bytes(tmp_path: Path):
    old_db = tmp_path / "legacy_vhp_xls.db"
    raw_conn = sqlite3.connect(str(old_db))
    raw_conn.executescript(
        """
        CREATE TABLE zimkateg (
            code TEXT PRIMARY KEY,
            description TEXT NOT NULL,
            base_rate REAL NOT NULL DEFAULT 0.0,
            max_occupancy INTEGER NOT NULL DEFAULT 2,
            source TEXT NOT NULL DEFAULT 'VHP.xls',
            version INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE segment (
            code TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            segment_group TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'VHP.xls'
        );
        CREATE TABLE hoteldpt (
            dept_no INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            category TEXT NOT NULL DEFAULT 'F&B',
            source TEXT NOT NULL DEFAULT 'VHP.xls'
        );
        CREATE TABLE artikel (
            art_no TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            dept_name TEXT NOT NULL DEFAULT 'Front Office',
            article_kind TEXT NOT NULL CHECK (article_kind IN ('REVENUE', 'PAYMENT', 'POS')),
            taxable INTEGER NOT NULL DEFAULT 1,
            unit_price REAL NOT NULL DEFAULT 0.0,
            source TEXT NOT NULL DEFAULT 'VHP.xls'
        );
        CREATE TABLE hotel_config (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            hotel_name TEXT NOT NULL,
            address TEXT NOT NULL,
            phone TEXT NOT NULL,
            currency TEXT NOT NULL DEFAULT 'IDR',
            total_rooms INTEGER NOT NULL DEFAULT 61,
            service_charge_rate REAL NOT NULL DEFAULT 0.10,
            gov_tax_rate REAL NOT NULL DEFAULT 0.10,
            business_date TEXT NOT NULL,
            source_note TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE pos_transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tx_date TEXT NOT NULL,
            table_no TEXT NOT NULL,
            bill_no TEXT NOT NULL,
            art_no TEXT NOT NULL,
            description TEXT NOT NULL,
            department TEXT NOT NULL,
            qty INTEGER NOT NULL,
            amount REAL NOT NULL,
            tx_time TEXT NOT NULL,
            operator_id TEXT NOT NULL,
            guest_name TEXT NOT NULL DEFAULT '',
            order_taker TEXT NOT NULL DEFAULT '',
            room_no TEXT NOT NULL DEFAULT '',
            fo_article TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT 'Output File.txt',
            created_at TEXT NOT NULL
        );
        CREATE TABLE suppliers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            source TEXT NOT NULL DEFAULT 'vhpprint.txt'
        );
        CREATE TABLE inv_articles (
            art_no TEXT PRIMARY KEY,
            description TEXT NOT NULL,
            unit TEXT NOT NULL,
            main_group TEXT NOT NULL,
            last_price REAL NOT NULL DEFAULT 0.0,
            stock_qty REAL NOT NULL DEFAULT 0.0,
            stock_value REAL NOT NULL DEFAULT 0.0,
            source TEXT NOT NULL DEFAULT 'vhpprint.txt'
        );
        CREATE TABLE inv_receivings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            receive_date TEXT NOT NULL,
            store_no TEXT NOT NULL,
            art_no TEXT NOT NULL REFERENCES inv_articles(art_no),
            description TEXT NOT NULL,
            unit TEXT NOT NULL,
            unit_price REAL NOT NULL,
            qty REAL NOT NULL,
            value REAL NOT NULL,
            doc_no TEXT NOT NULL,
            delivery_note TEXT NOT NULL DEFAULT '',
            operator_id TEXT NOT NULL DEFAULT '',
            supplier_name TEXT NOT NULL,
            main_group TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'vhpprint.txt',
            created_at TEXT NOT NULL
        );
        INSERT INTO hotel_config
            VALUES (1, 'TEST', 'ADDR', '000', 'IDR', 61, 0.1, 0.1, '2026-08-31',
                    'Sumber historis VHP.xls + Output File.txt + vhpprint.txt + DRR-SHY.xls', '2026-08-31T00:00:00Z');
        INSERT INTO zimkateg (code, description, source) VALUES ('OLD', 'Legacy', 'VHP.xls');
        INSERT INTO hoteldpt (dept_no, name, category, source) VALUES (0, 'Front Office', 'Rooms', 'VHP.xls+Output File.txt');
        INSERT INTO hoteldpt (dept_no, name, category, source) VALUES (88, 'Manual XLS Dept', 'Other', 'VHP.xls (manual)');
        INSERT INTO pos_transactions (tx_date, table_no, bill_no, art_no, description, department, qty, amount, tx_time, operator_id, source, created_at)
            VALUES ('2026-11-01', '1', '100', '1621', 'Legacy POS', 'dBistro', 1, 50000, '10:00', '01', 'Output File.txt', '2026-11-01T00:00:00Z');
        INSERT INTO suppliers (name, source) VALUES ('Legacy Sup', 'vhpprint.txt');
        INSERT INTO inv_articles (art_no, description, unit, main_group, source) VALUES ('999', 'Legacy Inv', 'Pcs', 'FOOD', 'vhpprint.txt');
        INSERT INTO inv_receivings (receive_date, store_no, art_no, description, unit, unit_price, qty, value, doc_no, supplier_name, main_group, source, created_at)
            VALUES ('2026-11-01', '01', '999', 'Legacy Inv', 'Pcs', 1000, 1, 1000, 'P1', 'Legacy Sup', 'FOOD', 'vhpprint.txt', '2026-11-01T00:00:00Z');
        """
    )
    raw_conn.commit()
    raw_conn.close()

    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "data", db_path=old_db)
    bootstrap_from_windows_vhp(settings, force=False)

    conn = connect_db(old_db)
    try:
        for pat in ("%vhp.xls%", "%drr-shy.xls%", "%output file.txt%", "%vhpprint.txt%"):
            ddl_hits = conn.execute(
                "SELECT name FROM sqlite_master WHERE LOWER(COALESCE(sql, '')) LIKE ?", (pat,)
            ).fetchall()
            assert ddl_hits == [], f"Masih ada DDL legacy {pat}: {ddl_hits}"
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("SELECT COUNT(*) FROM hoteldpt").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM pos_transactions").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM inv_receivings").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM suppliers").fetchone()[0] == 0
        note = conn.execute("SELECT source_note FROM hotel_config WHERE id = 1").fetchone()["source_note"]
        for needle in ("vhp.xls", "drr-shy.xls", "output file.txt", "vhpprint.txt"):
            assert needle not in note.lower()

        # INSERT baru tanpa kolom source wajib mendapat 'local', bukan 'VHP.xls'
        conn.execute("INSERT INTO zimkateg (code, description) VALUES ('DEFCHK', 'Default Check')")
        conn.commit()
        assert conn.execute("SELECT source FROM zimkateg WHERE code = 'DEFCHK'").fetchone()["source"] == "local"
    finally:
        conn.close()

    raw_bytes = old_db.read_bytes().lower()
    for needle in (b"vhp.xls", b"drr-shy.xls", b"output file.txt"):
        assert raw_bytes.count(needle) == 0, f"Byte mentah {needle!r} masih tersisa di SQLite!"
    # Satu-satunya jejak string 'vhpprint.txt' yang sah di SQLite adalah konfigurasi spool VHPPrint/AppSettings.xml
    conn_chk = connect_db(old_db)
    try:
        cfg_hits = conn_chk.execute(
            "SELECT COUNT(*) FROM config_profiles WHERE name = 'AppSettings.xml' AND LOWER(raw_content) LIKE '%vhpprint.txt%'"
        ).fetchone()[0]
        if (WORKSPACE_ROOT / "VHPPrint" / "AppSettings.xml").is_file():
            assert cfg_hits == 1
        else:
            assert cfg_hits == 0
        assert conn_chk.execute("SELECT COUNT(*) FROM inv_receivings WHERE LOWER(source) LIKE '%vhpprint.txt%'").fetchone()[0] == 0
        assert conn_chk.execute("SELECT COUNT(*) FROM import_batches WHERE LOWER(source_name) LIKE '%vhpprint.txt%'").fetchone()[0] == 0
    finally:
        conn_chk.close()


def test_owner_sync_preserves_cloud_master_parity_without_supplier_or_room_drift(tmp_path: Path):
    """Setelah sinkronisasi Cloud, bootstrap(force=True) (/api/v1/owner/sync) wajib mempertahankan master 1:1 Cloud."""
    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "data")
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    try:
        # Simulasikan keadaan pasca Cloud sync (master resmi Cloud di zimkateg, zimmer, segment, hoteldpt, artikel, suppliers)
        conn.execute("DELETE FROM zimmer")
        conn.execute("DELETE FROM zimkateg")
        conn.execute("DELETE FROM segment")
        conn.execute("DELETE FROM hoteldpt")
        conn.execute("DELETE FROM suppliers")
        conn.execute("DELETE FROM artikel WHERE source != 'Output File.txt'")
        conn.execute("INSERT INTO zimkateg (code, description, source, zikatnr) VALUES ('BV', 'Beach Villa', 'VHP Cloud ReadOnly', 1)")
        conn.execute(
            "INSERT INTO zimmer (room_no, category_code, hk_status, fo_status, source, updated_at) VALUES ('301', 'BV', 'VC', 'VACANT', 'VHP Cloud ReadOnly', '2026-12-05T00:00:00Z')"
        )
        conn.execute("INSERT INTO segment (code, name, segment_group, source) VALUES ('01', 'Walk In', 'FIT', 'VHP Cloud ReadOnly')")
        conn.execute("INSERT INTO hoteldpt (dept_no, name, category, source) VALUES (0, 'Front Office', 'Rooms', 'VHP Cloud ReadOnly')")
        conn.execute("INSERT INTO suppliers (name, source, cloud_lief_nr) VALUES ('COCA COLA DISTRIBUTION INDONESIA', 'VHP Cloud ReadOnly', 10)")
        conn.execute(
            """INSERT INTO artikel (art_no, name, dept_name, article_kind, taxable, unit_price, source, cloud_artnr, cloud_dept_no, active)
               VALUES ('100', 'Lodging', 'Front Office', 'REVENUE', 1, 0.0, 'VHP Cloud ReadOnly', 100, 0, 1)"""
        )
        conn.execute(
            """INSERT INTO drr_snapshots
               (report_date, print_date, source, total_rooms_available, rooms_occupied,
                occupancy_pct, adr, nett_revenue_today, service_charge_today,
                gov_tax_today, gross_revenue_today, nett_revenue_mtd, nett_revenue_ytd, created_at)
               VALUES ('2026-12-04', '2026-12-05', 'VHP Cloud ReadOnly', 61, 15, 24.59, 544834.0,
                       29608881.0, 2960888.1, 3256976.9, 35826746.0, 86172199.0, 10470438459.5, '2026-12-05T16:00:00Z')"""
        )
        snap_id = conn.execute("SELECT id FROM drr_snapshots WHERE source = 'VHP Cloud ReadOnly'").fetchone()[0]
        conn.executemany(
            """INSERT INTO drr_lines
               (snapshot_id, sheet, section, row_no, code, label, today_actual, today_budget,
                mtd_actual, mtd_budget, ytd_actual, ytd_budget, service_today, tax_today)
               VALUES (?, ?, 'SEC', 1, 'C', 'L', 1.0, 0, 1.0, 0, 1.0, 0, 0, 0)""",
            [(snap_id, "Payments"), (snap_id, "Articles"), (snap_id, "Summary")],
        )
        conn.execute(
            """INSERT OR REPLACE INTO import_batches
               (source_name, source_path, sha256, record_count, reconciled, details_json, imported_at)
               VALUES ('VHP Cloud ReadOnly', 'AppServerDC://54.151.254.231:3101', 'live-cloud-readonly', 10921, 1, '{}', '2026-12-05T16:00:00Z')"""
        )
        conn.commit()
    finally:
        conn.close()

    bootstrap_from_windows_vhp(settings, force=True)

    conn2 = connect_db(settings.db_path)
    try:
        # Nol kontaminasi dari vhpprint.txt / Output File.txt / fo-excel/DRR-SHY.xls ke master Cloud
        assert conn2.execute("SELECT COUNT(*) FROM suppliers").fetchone()[0] == 1
        assert conn2.execute("SELECT COUNT(*) FROM suppliers WHERE source = 'vhpprint.txt'").fetchone()[0] == 0
        assert conn2.execute("SELECT COUNT(*) FROM zimmer").fetchone()[0] == 1
        assert conn2.execute("SELECT COUNT(*) FROM zimmer WHERE source = 'Output File.txt'").fetchone()[0] == 0
        assert conn2.execute("SELECT COUNT(*) FROM zimkateg").fetchone()[0] == 1
        assert conn2.execute("SELECT COUNT(*) FROM segment").fetchone()[0] == 1
        assert conn2.execute("SELECT COUNT(*) FROM hoteldpt").fetchone()[0] == 1
        assert conn2.execute("SELECT COUNT(*) FROM artikel WHERE source IN ('VHP.xls', 'fo-excel/DRR-SHY.xls', 'local')").fetchone()[0] == 0
        assert conn2.execute("SELECT COUNT(*) FROM import_batches WHERE source_name = 'VHP Cloud ReadOnly'").fetchone()[0] == 1
        assert conn2.execute("SELECT COUNT(*) FROM import_batches WHERE LOWER(source_name) LIKE '%vhp.xls%'").fetchone()[0] == 0
        drr = get_drr_report(conn2, sheet="Summary")
        assert drr["sheets"] == ["Summary", "Articles", "Payments"]
    finally:
        conn2.close()
    assert settings.db_path.read_bytes().lower().count(b"vhp.xls") == 0


def test_live_cloud_readonly_auth_password_check_and_extent_serialization(tmp_path: Path):
    cfg = load_settings(env_file=_optional_env_file(), data_dir=tmp_path / "data")
    if not (cfg.cloud_o4glrt_jar.is_file() and cfg.cloud_credentials_configured):
        pytest.skip("Runtime OpenEdge atau kredensial .env belum tersedia")

    bootstrap_from_windows_vhp(cfg, force=False)
    conn = connect_db(cfg.db_path)
    try:
        # 1. Password salah wajib ditolak dengan ForbiddenError (403)
        bad_cfg = load_settings(env_file=_optional_env_file(), data_dir=tmp_path / "data", vhp_cloud_password="INVALID-PASSWORD-CHECK")
        with pytest.raises(ForbiddenError):
            verify_cloud_connection(conn, bad_cfg)

        # 2. Password sah dari .env lulus autentikasi nyata
        ok_auth = verify_cloud_connection(conn, cfg)
        assert ok_auth["connected"] is True
        assert ok_auth["operator_verified"]["password_verified"] is True
        assert "usercode" not in ok_auth["operator_verified"]

        # 3. EXTENT array pada zimmer.verbindung & skema r-code read-genstatbl.p bekerja tanpa Error 12324
        zm = call_cloud_readonly_procedure(conn, cfg, procedure="read-zimmerbl.p", input_values={"case-type": 7})
        rooms = zm["outputs"]["t-zimmer"]
        assert len(rooms) >= 60
        assert isinstance(rooms[0]["verbindung"], list)
        assert len(rooms[0]["verbindung"]) == 3

        gs = call_cloud_readonly_procedure(conn, cfg, procedure="read-genstatbl.p", input_values={"case-type": 1})
        assert isinstance(gs["outputs"]["t-genstat"], list)

        # 4. Query publik read-bedienerlistbl.p menyembunyikan usercode & mapi-password
        beds = call_cloud_readonly_procedure(conn, cfg, procedure="read-bedienerlistbl.p", input_values={"case-type": 3})
        assert len(beds["outputs"]["t-bediener"]) >= 1
        assert all(row.get("usercode") == "***REDACTED***" for row in beds["outputs"]["t-bediener"])
        assert all(
            row.get("mapi-password") in (None, "", "***REDACTED***")
            for row in beds["outputs"]["t-bediener"]
        )

        # 5. Auth bypass di call_cloud_readonly_procedure WAJIB ditolak 403 ForbiddenError
        clear_cloud_auth_cache()
        with pytest.raises(ForbiddenError):
            call_cloud_readonly_procedure(conn, bad_cfg, procedure="read-todaybl.p", input_values={})
    finally:
        conn.close()


def test_redact_sensitive_outputs_covers_all_tables_and_secret_fields():
    payload = {
        "t-bediener": [
            {"userinit": "01", "usercode": "J1234pass", "mapi-password": "secret-mail-pw"},
        ],
        "t-paramtext": [{"txtnr": 200, "passwort": "db-pw"}],
        "t-res-line": [{"resnr": 100, "pin-code": "9876", "memousercode": "secret-memo"}],
        "nested": {"password": "abc", "passwd": "xyz", "safe": "ok"},
    }
    redacted = _redact_sensitive_outputs(payload)
    assert redacted["t-bediener"][0]["usercode"] == "***REDACTED***"
    assert redacted["t-bediener"][0]["mapi-password"] == "***REDACTED***"
    assert redacted["t-paramtext"][0]["passwort"] == "***REDACTED***"
    assert redacted["t-res-line"][0]["pin-code"] == "***REDACTED***"
    assert redacted["t-res-line"][0]["memousercode"] == "***REDACTED***"
    assert redacted["nested"]["password"] == "***REDACTED***"
    assert redacted["nested"]["passwd"] == "***REDACTED***"
    assert redacted["nested"]["safe"] == "ok"


def test_parse_nitehist_rf85_and_rf93_extract_departments_mtd_ytd_and_settlements():
    rf85_rows = [
        {"line": "##end-header"},
        {"line": " 0 Front Office"},
        {"line": "   100 Lodging                   8,172,517.35 100.00    9,888,746.00 100.00   23,353,604.17 100.00   28,257,861.00 100.00"},
        {"line": "       T O T A L                 8,255,161.98 100.00    9,988,746.00 100.00   23,601,538.01 100.00   28,557,861.00 100.00"},
        {"line": " 3 d'Bar"},
        {"line": "    10 Beverage                 18,825,619.83 100.00   22,779,000.00 100.00   50,000,000.00 100.00   60,500,000.00 100.00"},
        {"line": "       T O T A L                18,825,619.83 100.00   22,779,000.00 100.00   50,000,000.00 100.00   60,500,000.00 100.00"},
        {"line": "       GRAND TOTAL              29,608,881.00 100.00   35,826,746.00 100.00   86,172,199.00 100.00  104,268,361.00 100.00"},
        {"line": "##end-of-file"},
    ]
    parsed85 = _parse_nitehist_rf85(rf85_rows)
    assert parsed85["grand_total"] == {
        "day_net": 29608881.0,
        "day_gross": 35826746.0,
        "mtd_net": 86172199.0,
        "mtd_gross": 104268361.0,
    }
    assert set(parsed85["departments"].keys()) == {0, 3}
    assert parsed85["departments"][3]["day_gross"] == 22779000.0

    rf93_rows = [
        {"line": "##end-header"},
        {"line": "Front Office            9,988,746.00    28,557,861.00  4,800,000,000.00   10,000,000.00  3,000,000,000.00"},
        {"line": "d'Bar                  22,779,000.00    60,500,000.00  2,000,000,000.00    5,000,000.00  1,000,000,000.00"},
        {"line": "                       35,826,746.00   104,268,361.00 12,669,230,536.00   20,000,000.00  9,000,000,000.00"},
        {"line": "YESTERDAY OUTSTANDING -80,000,000.00             0.00              0.00            0.00              0.00"},
        {"line": "Cash IDR               -2,416,000.00   -12,726,500.00 -1,180,685,208.00            0.00              0.00"},
        {"line": "TODAY OUTSTANDING     -78,921,254.00             0.00              0.00            0.00              0.00"},
        {"line": "BANK REMITTANCE         2,416,000.00    12,726,500.00  1,180,685,208.00            0.00              0.00"},
        {"line": "BV                              3.00            12.00          1,500.00            0.00              0.00"},
        {"line": "BV                             25.00            25.00             40.00            0.00              0.00"},
        {"line": "TOTAL ROOMS                    61.00           244.00         20,557.00            0.00              0.00"},
        {"line": "OCCUPIED ROOMS                 15.00            54.00          8,346.00            0.00              0.00"},
        {"line": "##end-of-file"},
    ]
    parsed93 = _parse_nitehist_rf93(rf93_rows)
    assert parsed93["total_gross"][0] == 35826746.0
    assert parsed93["total_gross"][1] == 104268361.0
    assert parsed93["total_gross"][2] == 12669230536.0
    assert parsed93["today_outstanding"] == -78921254.0
    assert parsed93["bank_remittance"] == (2416000.0, 12726500.0, 1180685208.0)
    assert parsed93["settlements"][0]["label"] == "Cash IDR"
    assert parsed93["room_types"][0]["code"] == "BV"
    assert parsed93["room_types"][0]["day_pct"] == 25.0
    assert parsed93["stats"]["OCCUPIED ROOMS"][0] == 15.0


def test_departure_room_transitions_and_checkin_conflict(tmp_path: Path):
    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "data")
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    try:
        seed_minimal_local_pms_master(conn)
        room = conn.execute("SELECT room_no, category_code FROM zimmer LIMIT 1").fetchone()
        room_no = room["room_no"]
        conn.execute(
            "UPDATE zimmer SET fo_status = 'DEPARTURE', hk_status = 'OD' WHERE room_no = ?",
            (room_no,),
        )
        conn.commit()

        # Kamar DEPARTURE masih dihuni: VC/VD/OOO/OS wajib ditolak, OC/OD wajib diizinkan
        for forbidden_hk in ("VC", "VD", "OOO", "OS"):
            with pytest.raises(ConflictError):
                update_room_status(conn, room_no, {"hk_status": forbidden_hk})

        assert update_room_status(conn, room_no, {"hk_status": "OC"})["hk_status"] == "OC"
        assert update_room_status(conn, room_no, {"hk_status": "OD"})["hk_status"] == "OD"

        # Check-in reservasi baru ke kamar DEPARTURE wajib ditolak ConflictError
        res = create_reservation(
            conn,
            {
                "guest_name": "Regression Departure Guard",
                "category_code": room["category_code"],
                "arrival_date": "2026-12-05",
                "departure_date": "2026-12-06",
                "room_rate": 900000.0,
            },
        )
        with pytest.raises(ConflictError):
            checkin_reservation(conn, res["resnr"], {"room_no": room_no})
    finally:
        conn.close()


def test_split_folio_no_duplicate_reservations_pii_masking_and_revenue_article_order(tmp_path: Path):
    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        vhp_owner_reveal_pii=False,
    )
    app = create_app(settings)
    conn = connect_db(settings.db_path)
    try:
        seed_minimal_local_pms_master(conn)
        cat = conn.execute("SELECT code FROM zimkateg LIMIT 1").fetchone()["code"]
        res = create_reservation(
            conn,
            {
                "guest_name": "Budi Santoso Test",
                "phone": "081234567890",
                "email": "budi.test@example.com",
                "category_code": cat,
                "arrival_date": "2026-12-05",
                "departure_date": "2026-12-07",
                "room_rate": 1000000.0,
            },
        )
        # Buat 2 folio OPEN pada 1 reservasi (split folio)
        for amt in (100000.0, 250000.0):
            conn.execute(
                """INSERT INTO bill (resnr, gastnr, room_no, status, total_charges, total_payments, balance, created_at, updated_at, source)
                   VALUES (?, ?, '101', 'OPEN', ?, 0.0, ?, datetime('now'), datetime('now'), 'linux')""",
                (res["resnr"], res["gastnr"], amt, amt),
            )
        conn.commit()

        # list_reservations & get_reservation tidak boleh menduplikasi baris dan wajib menjumlahkan saldo kedua folio
        rows = list_reservations(conn, limit=100)
        matching = [r for r in rows if r["resnr"] == res["resnr"]]
        assert len(matching) == 1
        assert matching[0]["folio_balance"] == 350000.0
        detail = get_reservation(conn, res["resnr"])
        assert detail["folio_balance"] == 350000.0
    finally:
        conn.close()

    async def _probe_http() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            # Default owner_reveal_pii=False wajib menyamarkan PII di guests, reservations, dan folios
            g_resp = await client.get("/api/v1/guests?limit=20")
            assert g_resp.status_code == 200
            g_items = g_resp.json()["data"]
            assert any("*" in (g["full_name"] or "") for g in g_items)
            assert all("Budi Santoso Test" not in (g["full_name"] or "") for g in g_items)

            r_resp = await client.get("/api/v1/reservations?limit=20")
            assert r_resp.status_code == 200
            r_items = r_resp.json()["data"]
            assert all("Budi Santoso Test" not in (r["guest_name"] or "") for r in r_items)

            f_resp = await client.get("/api/v1/folios?limit=20")
            assert f_resp.status_code == 200
            f_items = f_resp.json()["data"]
            assert all("Budi Santoso Test" not in (f["guest_name"] or "") for f in f_items)

            # Query ?reveal_pii=true membuka kembali PII secara eksplisit
            g_open = await client.get("/api/v1/guests?limit=20&reveal_pii=true")
            assert g_open.status_code == 200
            assert any(g["full_name"] == "Budi Santoso Test" for g in g_open.json()["data"])

            # /api/master mengurutkan artikel REVENUE lebih dulu sebelum POS (mencegah dropdown folio terpotong)
            m_resp = await client.get("/api/master")
            assert m_resp.status_code == 200
            arts = m_resp.json()["articles"]
            first_kinds = [a["article_kind"] for a in arts[:20]]
            assert "REVENUE" in first_kinds
            assert first_kinds[0] == "REVENUE"

    asyncio.run(_probe_http())


def test_live_cloud_full_1to1_parity_partial_sync_and_idempotent_resync(tmp_path: Path):
    cfg = load_settings(env_file=_optional_env_file(), data_dir=tmp_path / "data")
    if not (cfg.cloud_o4glrt_jar.is_file() and cfg.cloud_credentials_configured):
        pytest.skip("Runtime OpenEdge atau kredensial .env belum tersedia")

    clear_cloud_auth_cache()
    bootstrap_from_windows_vhp(cfg, force=False)
    conn = connect_db(cfg.db_path)
    try:
        # 1. Partial sync targets=["read-billbl.p"] wajib menyinkronkan folio (tidak lagi silent no-op {})
        p_res = sync_cloud_readonly_to_local(conn, cfg, targets=["read-billbl.p"])
        assert p_res["synced"] is True
        assert p_res["synced_counts"].get("bill", 0) > 0

        # 2. Full 1:1 sync
        f1 = sync_cloud_readonly_to_local(conn, cfg)
        assert f1["synced"] is True
        counts = f1["synced_counts"]
        assert counts["zimkateg"] == 8
        assert counts["zimmer"] == 80
        assert counts["hoteldpt"] == 9
        assert counts["artikel"] >= 340
        assert counts["artikel_active"] >= 260
        assert counts["artikel_pos_cloud"] >= 100
        assert counts["pos_transactions"] >= 100
        assert counts["inv_stores"] == 24
        # gl-jouhdr jtype=6 hanya menyimpan periode akuntansi terbuka pasca Close Month,
        # sehingga jumlah baris bervariasi sepanjang bulan (mis. 896 setelah tutup buku Nov 2026);
        # verifikasi paritas 1:1 terhadap SQLite dan konsistensi jurnal RCV To GL aktif.
        inv_rcv_db_count = int(
            conn.execute("SELECT COUNT(*) FROM inv_receivings WHERE source = 'VHP Cloud ReadOnly'").fetchone()[0]
        )
        assert counts["inv_receivings"] == inv_rcv_db_count
        if counts.get("inv_receiving_journals", 0) > 0:
            assert counts["inv_receivings"] >= counts["inv_receiving_journals"]
        assert counts["inv_receiving_reconciled"] == 1
        assert counts["drr_cloud_source_nitehist"] == 1
        assert counts["drr_cloud_lines"] >= 60

        # BV memiliki tarif RACK resmi Cloud (tidak lagi 0.0)
        bv = conn.execute("SELECT base_rate, rack_rate FROM zimkateg WHERE code = 'BV'").fetchone()
        assert bv is not None
        assert float(bv["base_rate"]) == 1600000.0
        assert float(bv["rack_rate"]) == 1600000.0

        # Artikel nonaktif seperti art 50 Cash Outlet ikut tersinkronisasi dengan active=0
        art50 = conn.execute(
            "SELECT active FROM artikel WHERE cloud_artnr = 50 AND cloud_dept_no = 0"
        ).fetchone()
        assert art50 is not None and int(art50["active"]) == 0

        # DRR Cloud memuat Today, MTD, dan YTD nyata lintas 3 sheet (Summary, Articles, Payments)
        snap = conn.execute(
            "SELECT * FROM drr_snapshots WHERE source = 'VHP Cloud ReadOnly' ORDER BY report_date DESC LIMIT 1"
        ).fetchone()
        assert snap is not None
        assert float(snap["gross_revenue_today"]) > 10_000_000.0
        assert float(snap["nett_revenue_mtd"]) >= float(snap["nett_revenue_today"])
        assert float(snap["nett_revenue_ytd"]) >= float(snap["nett_revenue_mtd"])
        drr_all = get_drr_report(conn, sheet="ALL", snapshot_id=int(snap["id"]))
        assert drr_all["sheets"] == ["Summary", "Articles", "Payments"]
        assert {"Summary", "Articles", "Payments"}.issubset({ln["sheet"] for ln in drr_all["lines"]})

        # Nol data peninggalan VHP.xls maupun artikel templat kosong setelah sinkronisasi Cloud
        assert conn.execute("SELECT COUNT(*) FROM drr_snapshots WHERE source != 'VHP Cloud ReadOnly'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM artikel WHERE source IN ('VHP.xls', 'fo-excel/DRR-SHY.xls', 'local')").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM import_batches WHERE LOWER(source_name) LIKE '%vhp.xls%'").fetchone()[0] == 0

        # 3. Transaksi lokal 'linux' di atas folio Cloud + re-sync kedua: 0 duplikat & 0 kehilangan data
        cloud_bill = conn.execute(
            "SELECT rechnr, resnr FROM bill WHERE source = 'VHP Cloud ReadOnly' ORDER BY rechnr LIMIT 1"
        ).fetchone()
        rev_art = conn.execute(
            "SELECT art_no FROM artikel WHERE active = 1 AND article_kind = 'REVENUE' LIMIT 1"
        ).fetchone()
        post_folio_line(
            conn,
            int(cloud_bill["rechnr"]),
            {"art_no": rev_art["art_no"], "qty": 1, "unit_price": 100000.0, "description": "Local audit charge"},
        )
        max_g_before = int(conn.execute("SELECT MAX(gastnr) FROM guest").fetchone()[0])

        f2 = sync_cloud_readonly_to_local(conn, cfg)
        assert f2["synced"] is True
        max_g_after = int(conn.execute("SELECT MAX(gastnr) FROM guest").fetchone()[0])
        assert max_g_after <= max_g_before + 5

        dupes_res = conn.execute(
            """SELECT cloud_resnr, cloud_reslinnr, COUNT(*) c
               FROM reservation WHERE source = 'VHP Cloud ReadOnly'
               GROUP BY cloud_resnr, cloud_reslinnr HAVING c > 1"""
        ).fetchall()
        dupes_bill = conn.execute(
            """SELECT resnr, cloud_billnr, COUNT(*) c
               FROM bill WHERE source = 'VHP Cloud ReadOnly'
               GROUP BY resnr, cloud_billnr HAVING c > 1"""
        ).fetchall()
        assert len(dupes_res) == 0
        assert len(dupes_bill) == 0
        assert conn.execute("SELECT COUNT(*) FROM bill_line WHERE source = 'linux'").fetchone()[0] >= 1

        # 4. Owner sync (bootstrap force=True) pasca Cloud sync tidak boleh mengotori master 1:1 Cloud (suppliers/zimmer/artikel/drr)
        sup_before = conn.execute("SELECT COUNT(*) FROM suppliers WHERE source = 'VHP Cloud ReadOnly'").fetchone()[0]
        rooms_before = conn.execute("SELECT COUNT(*) FROM zimmer WHERE source = 'VHP Cloud ReadOnly'").fetchone()[0]
    finally:
        conn.close()

    bootstrap_from_windows_vhp(cfg, force=True)
    conn2 = connect_db(cfg.db_path)
    try:
        assert conn2.execute("SELECT COUNT(*) FROM suppliers").fetchone()[0] == sup_before
        assert conn2.execute("SELECT COUNT(*) FROM suppliers WHERE source = 'vhpprint.txt'").fetchone()[0] == 0
        assert conn2.execute("SELECT COUNT(*) FROM zimmer").fetchone()[0] == rooms_before
        assert conn2.execute("SELECT COUNT(*) FROM zimmer WHERE source = 'Output File.txt'").fetchone()[0] == 0
        assert conn2.execute("SELECT COUNT(*) FROM drr_snapshots WHERE source = 'VHP Cloud ReadOnly'").fetchone()[0] == 1
        assert conn2.execute("SELECT COUNT(*) FROM import_batches WHERE source_name = 'VHP Cloud ReadOnly'").fetchone()[0] == 1
        assert conn2.execute("SELECT COUNT(*) FROM import_batches WHERE LOWER(source_name) LIKE '%vhp.xls%'").fetchone()[0] == 0
    finally:
        conn2.close()
    raw_final = cfg.db_path.read_bytes().lower()
    for needle in (b"vhp.xls", b"drr-shy.xls", b"output file.txt"):
        assert raw_final.count(needle) == 0, f"Byte mentah ekspor {needle!r} masih tersisa di vhp_linux.db!"
    conn3 = connect_db(cfg.db_path)
    try:
        for tbl in ("pos_transactions", "inv_receivings", "inv_articles", "suppliers", "artikel", "zimmer", "zimkateg", "segment", "hoteldpt", "drr_snapshots"):
            assert conn3.execute(
                f"SELECT COUNT(*) FROM {tbl} WHERE LOWER(source) LIKE '%vhpprint.txt%' OR LOWER(source) LIKE '%output file.txt%' OR LOWER(source) LIKE '%drr-shy.xls%' OR LOWER(source) LIKE '%vhp.xls%'"
            ).fetchone()[0] == 0, f"Tabel {tbl} masih mengandung sumber ekspor lokal!"
        assert conn3.execute("SELECT COUNT(*) FROM import_batches WHERE LOWER(source_name) LIKE '%vhpprint.txt%'").fetchone()[0] == 0
    finally:
        conn3.close()
