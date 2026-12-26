"""Lapisan basis data SQLite (WAL) dan bootstrap metadata REA e1-VHP (100% murni Cloud Read-Only).

Seluruh tabel operasional menggunakan kolom version (OCC) dan foreign_keys=ON.
Proses bootstrap TIDAK PERNAH membaca atau mengimpor berkas ekspor lokal
(Output File.txt, vhpprint.txt, fo-excel/DRR-SHY.xls, VHP.xls). Data operasional
dan master ditarik 100% secara baca-saja dari VHP Cloud AppServer (54.151.254.231:3101)
atau dicatat dari operasi lokal Linux, sementara bootstrap hanya membaca metadata
struktural REA (skema localDB/vhp.d1, pustaka vhplib/, kontrak biner r-code
139 read-*bl.p, profil config/*.pf, dan katalog LNL/) atau snapshot JSON portabel.
"""

from __future__ import annotations

import json
import shutil
import sqlite3
import threading
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .config import Settings
from .rea.bl_contracts import (
    BLOCKED_WRITE_RISK_READ_PROCEDURES,
    CASE_TYPE_SAFETY_NOTES,
    extract_readonly_bl_procedures,
)
from .rea.catalog_snapshot import (
    default_catalog_snapshot_path,
    load_rea_catalog_snapshot,
)
from .rea.legacy_importers import (
    parse_config_profiles,
    scan_lnl_templates,
    sha256_file,
)
from .rea.openedge_d1 import extract_openedge_schema
from .rea.vhplib_graph import analyze_vhplib

EXPORT_FILE_PATTERNS: tuple[str, ...] = (
    "%vhp.xls%",
    "%drr-shy.xls%",
    "%output file.txt%",
    "%vhpprint.txt%",
)

SCHEMA_SQL = """
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS hotel_config (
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

CREATE TABLE IF NOT EXISTS import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_name TEXT NOT NULL UNIQUE,
    source_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    record_count INTEGER NOT NULL,
    reconciled INTEGER NOT NULL DEFAULT 1,
    details_json TEXT NOT NULL,
    imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rea_tables (
    table_name TEXT PRIMARY KEY,
    file_number INTEGER NOT NULL,
    description TEXT NOT NULL,
    is_system INTEGER NOT NULL,
    field_count INTEGER NOT NULL,
    index_count INTEGER NOT NULL,
    record_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rea_fields (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    field_name TEXT NOT NULL,
    data_type TEXT NOT NULL,
    fmt TEXT NOT NULL,
    label TEXT NOT NULL,
    field_order INTEGER NOT NULL,
    field_rpos INTEGER NOT NULL DEFAULT 0,
    field_extent INTEGER NOT NULL DEFAULT 0,
    UNIQUE(table_name, field_name)
);

CREATE TABLE IF NOT EXISTS rea_indexes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    index_name TEXT NOT NULL,
    is_unique INTEGER NOT NULL,
    is_primary INTEGER NOT NULL,
    fields_csv TEXT NOT NULL,
    UNIQUE(table_name, index_name)
);

CREATE TABLE IF NOT EXISTS rea_relations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_table TEXT NOT NULL,
    target_table TEXT NOT NULL,
    join_column TEXT NOT NULL,
    confidence TEXT NOT NULL,
    basis TEXT NOT NULL,
    UNIQUE(source_table, target_table, join_column)
);

CREATE TABLE IF NOT EXISTS rea_libraries (
    name TEXT PRIMARY KEY,
    relative_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    domain TEXT NOT NULL,
    member_count INTEGER NOT NULL,
    sample_members_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rea_module_edges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    caller_module TEXT NOT NULL,
    callee_proc TEXT NOT NULL,
    layer_edge TEXT NOT NULL,
    UNIQUE(caller_module, callee_proc)
);

CREATE TABLE IF NOT EXISTS rea_cloud_procedures (
    proc_name TEXT PRIMARY KEY,
    rcode_name TEXT NOT NULL,
    rcode_size_bytes INTEGER NOT NULL,
    rcode_valid INTEGER NOT NULL DEFAULT 1,
    domain TEXT NOT NULL,
    db_tables_json TEXT NOT NULL,
    temp_tables_json TEXT NOT NULL,
    param_tokens_json TEXT NOT NULL,
    spec_verified INTEGER NOT NULL DEFAULT 0,
    sync_target TEXT NOT NULL DEFAULT '',
    params_spec_json TEXT NOT NULL DEFAULT '[]',
    tt_columns_json TEXT NOT NULL DEFAULT '{}',
    rcode_signature_verified INTEGER NOT NULL DEFAULT 0,
    live_execution_allowed INTEGER NOT NULL DEFAULT 1,
    safety_audit_note TEXT NOT NULL DEFAULT '',
    ui_callers_json TEXT NOT NULL DEFAULT '[]',
    case_type_hints_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS config_profiles (
    name TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    raw_content TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lnl_templates (
    filename TEXT PRIMARY KEY,
    extension TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    category TEXT NOT NULL
);

-- Master Data PMS (cerminan 1:1 skema kanonis e1-VHP dari VHP Cloud ReadOnly)
CREATE TABLE IF NOT EXISTS zimkateg (
    code TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    base_rate REAL NOT NULL DEFAULT 0.0,
    max_occupancy INTEGER NOT NULL DEFAULT 2,
    source TEXT NOT NULL DEFAULT 'local',
    version INTEGER NOT NULL DEFAULT 1,
    zikatnr INTEGER NOT NULL DEFAULT 0,
    max_rooms INTEGER NOT NULL DEFAULT 0,
    rack_rate REAL NOT NULL DEFAULT 0.0
);

CREATE TABLE IF NOT EXISTS zimmer (
    room_no TEXT PRIMARY KEY,
    category_code TEXT NOT NULL REFERENCES zimkateg(code),
    floor TEXT NOT NULL DEFAULT '',
    hk_status TEXT NOT NULL DEFAULT 'VC' CHECK (hk_status IN ('VC', 'VD', 'OC', 'OD', 'OOO', 'OS')),
    fo_status TEXT NOT NULL DEFAULT 'VACANT' CHECK (fo_status IN ('VACANT', 'OCCUPIED', 'ARRIVAL', 'DEPARTURE', 'OOO')),
    notes TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'local',
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    sleeping INTEGER NOT NULL DEFAULT 1,
    cloud_zistatus INTEGER DEFAULT NULL,
    outorder_reason TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS segment (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    segment_group TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'local'
);

CREATE TABLE IF NOT EXISTS hoteldpt (
    dept_no INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL DEFAULT 'F&B',
    source TEXT NOT NULL DEFAULT 'local',
    depart_typ INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS artikel (
    art_no TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    dept_name TEXT NOT NULL DEFAULT 'Front Office',
    article_kind TEXT NOT NULL CHECK (article_kind IN ('REVENUE', 'PAYMENT', 'POS')),
    taxable INTEGER NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0.0,
    source TEXT NOT NULL DEFAULT 'local',
    cloud_artnr INTEGER DEFAULT NULL,
    cloud_dept_no INTEGER DEFAULT NULL,
    artart INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS guest (
    gastnr INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    id_number TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    nationality TEXT NOT NULL DEFAULT 'ID',
    vip_flag INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    cloud_gastnr INTEGER DEFAULT NULL,
    source TEXT NOT NULL DEFAULT 'linux'
);

CREATE TABLE IF NOT EXISTS reservation (
    resnr INTEGER PRIMARY KEY AUTOINCREMENT,
    gastnr INTEGER NOT NULL REFERENCES guest(gastnr),
    room_no TEXT REFERENCES zimmer(room_no),
    category_code TEXT NOT NULL REFERENCES zimkateg(code),
    segment_code TEXT NOT NULL REFERENCES segment(code),
    arrival_date TEXT NOT NULL,
    departure_date TEXT NOT NULL,
    adults INTEGER NOT NULL DEFAULT 1,
    children INTEGER NOT NULL DEFAULT 0,
    room_rate REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED', 'NO_SHOW')),
    notes TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    cloud_resnr INTEGER DEFAULT NULL,
    cloud_reslinnr INTEGER DEFAULT NULL,
    arrangement TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'linux',
    room_qty INTEGER NOT NULL DEFAULT 1,
    deposit_paid REAL NOT NULL DEFAULT 0.0
);

CREATE TABLE IF NOT EXISTS bill (
    rechnr INTEGER PRIMARY KEY AUTOINCREMENT,
    resnr INTEGER REFERENCES reservation(resnr),
    gastnr INTEGER REFERENCES guest(gastnr),
    room_no TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'VOID')),
    total_charges REAL NOT NULL DEFAULT 0.0,
    total_payments REAL NOT NULL DEFAULT 0.0,
    balance REAL NOT NULL DEFAULT 0.0,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    cloud_rechnr INTEGER DEFAULT NULL,
    source TEXT NOT NULL DEFAULT 'linux',
    cloud_billnr INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bill_line (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rechnr INTEGER NOT NULL REFERENCES bill(rechnr),
    tx_date TEXT NOT NULL,
    art_no TEXT NOT NULL,
    description TEXT NOT NULL,
    department TEXT NOT NULL,
    line_kind TEXT NOT NULL CHECK (line_kind IN ('CHARGE', 'SERVICE', 'TAX', 'PAYMENT')),
    qty REAL NOT NULL DEFAULT 1.0,
    unit_price REAL NOT NULL DEFAULT 0.0,
    amount REAL NOT NULL,
    operator_id TEXT NOT NULL DEFAULT 'LINUX',
    reference_no TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'linux'
);

-- Transaksi POS & Restaurant (100% murni VHP Cloud NiteHist rf=10 + entri baru Linux)
CREATE TABLE IF NOT EXISTS pos_transactions (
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
    source TEXT NOT NULL DEFAULT 'linux',
    created_at TEXT NOT NULL
);

-- Inventory & Purchasing (100% murni VHP Cloud l-lieferant, l-lager, l-artikel, RCV To GL + entri Linux)
CREATE TABLE IF NOT EXISTS suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL DEFAULT 'local',
    cloud_lief_nr INTEGER DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS inv_stores (
    store_no INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'VHP Cloud ReadOnly'
);

CREATE TABLE IF NOT EXISTS inv_articles (
    art_no TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    unit TEXT NOT NULL,
    main_group TEXT NOT NULL,
    last_price REAL NOT NULL DEFAULT 0.0,
    stock_qty REAL NOT NULL DEFAULT 0.0,
    stock_value REAL NOT NULL DEFAULT 0.0,
    source TEXT NOT NULL DEFAULT 'local',
    cloud_artnr INTEGER DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS inv_receivings (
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
    source TEXT NOT NULL DEFAULT 'linux',
    created_at TEXT NOT NULL
);

-- Daily Revenue Report (100% murni VHP Cloud NiteHist rf=85/93 + Night Audit Linux)
CREATE TABLE IF NOT EXISTS drr_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_date TEXT NOT NULL,
    print_date TEXT NOT NULL,
    source TEXT NOT NULL,
    total_rooms_available INTEGER NOT NULL,
    rooms_occupied INTEGER NOT NULL,
    occupancy_pct REAL NOT NULL,
    adr REAL NOT NULL,
    nett_revenue_today REAL NOT NULL,
    service_charge_today REAL NOT NULL,
    gov_tax_today REAL NOT NULL,
    gross_revenue_today REAL NOT NULL,
    nett_revenue_mtd REAL NOT NULL,
    nett_revenue_ytd REAL NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(report_date, source)
);

CREATE TABLE IF NOT EXISTS drr_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_id INTEGER NOT NULL REFERENCES drr_snapshots(id) ON DELETE CASCADE,
    sheet TEXT NOT NULL,
    section TEXT NOT NULL,
    row_no INTEGER NOT NULL,
    code TEXT NOT NULL,
    label TEXT NOT NULL,
    today_actual REAL NOT NULL,
    today_budget REAL NOT NULL,
    mtd_actual REAL NOT NULL,
    mtd_budget REAL NOT NULL,
    ytd_actual REAL NOT NULL,
    ytd_budget REAL NOT NULL,
    service_today REAL NOT NULL DEFAULT 0.0,
    tax_today REAL NOT NULL DEFAULT 0.0
);

CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_time TEXT NOT NULL,
    actor TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    details_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pos_date_dept ON pos_transactions(tx_date, department);
CREATE INDEX IF NOT EXISTS idx_pos_bill ON pos_transactions(bill_no);
CREATE INDEX IF NOT EXISTS idx_rec_date_sup ON inv_receivings(receive_date, supplier_name);
CREATE INDEX IF NOT EXISTS idx_res_dates ON reservation(arrival_date, departure_date, status);
CREATE INDEX IF NOT EXISTS idx_bill_line_rechnr ON bill_line(rechnr);
CREATE INDEX IF NOT EXISTS idx_rea_fields_tbl ON rea_fields(table_name);
CREATE INDEX IF NOT EXISTS idx_rea_rel_target ON rea_relations(target_table);
CREATE INDEX IF NOT EXISTS idx_drr_lines_snap ON drr_lines(snapshot_id, sheet);
"""


def _export_like_clause(col: str) -> str:
    return "(" + " OR ".join(f"LOWER(COALESCE({col}, '')) LIKE ?" for _ in EXPORT_FILE_PATTERNS) + ")"


def utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


_BOOTSTRAP_LOCKS_GUARD = threading.Lock()
_BOOTSTRAP_LOCKS: dict[Path, threading.Lock] = {}


def _get_bootstrap_lock(db_path: Path) -> threading.Lock:
    key = db_path.resolve()
    with _BOOTSTRAP_LOCKS_GUARD:
        lock = _BOOTSTRAP_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _BOOTSTRAP_LOCKS[key] = lock
        return lock


def connect_db(db_path: Path, *, check_same_thread: bool = True) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), check_same_thread=check_same_thread)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


def _ensure_table_columns(conn: sqlite3.Connection, table: str, migrations: list[tuple[str, str]]) -> None:
    existing_cols = {str(r["name"]) for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    for col_name, col_ddl in migrations:
        if col_name not in existing_cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_ddl}")


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA_SQL)
    _ensure_table_columns(
        conn,
        "rea_fields",
        [
            ("field_rpos", "INTEGER NOT NULL DEFAULT 0"),
            ("field_extent", "INTEGER NOT NULL DEFAULT 0"),
        ],
    )
    _ensure_table_columns(
        conn,
        "rea_cloud_procedures",
        [
            ("tt_columns_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("rcode_signature_verified", "INTEGER NOT NULL DEFAULT 0"),
            ("live_execution_allowed", "INTEGER NOT NULL DEFAULT 1"),
            ("safety_audit_note", "TEXT NOT NULL DEFAULT ''"),
            ("ui_callers_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("case_type_hints_json", "TEXT NOT NULL DEFAULT '{}'"),
        ],
    )
    _ensure_table_columns(
        conn,
        "zimkateg",
        [
            ("zikatnr", "INTEGER NOT NULL DEFAULT 0"),
            ("max_rooms", "INTEGER NOT NULL DEFAULT 0"),
            ("rack_rate", "REAL NOT NULL DEFAULT 0.0"),
        ],
    )
    _ensure_table_columns(
        conn,
        "zimmer",
        [
            ("sleeping", "INTEGER NOT NULL DEFAULT 1"),
            ("cloud_zistatus", "INTEGER DEFAULT NULL"),
            ("outorder_reason", "TEXT NOT NULL DEFAULT ''"),
        ],
    )
    _ensure_table_columns(
        conn,
        "hoteldpt",
        [("depart_typ", "INTEGER NOT NULL DEFAULT 0")],
    )
    _ensure_table_columns(
        conn,
        "artikel",
        [
            ("cloud_artnr", "INTEGER DEFAULT NULL"),
            ("cloud_dept_no", "INTEGER DEFAULT NULL"),
            ("artart", "INTEGER NOT NULL DEFAULT 0"),
            ("active", "INTEGER NOT NULL DEFAULT 1"),
        ],
    )
    _ensure_table_columns(
        conn,
        "guest",
        [
            ("cloud_gastnr", "INTEGER DEFAULT NULL"),
            ("source", "TEXT NOT NULL DEFAULT 'linux'"),
        ],
    )
    _ensure_table_columns(
        conn,
        "reservation",
        [
            ("cloud_resnr", "INTEGER DEFAULT NULL"),
            ("cloud_reslinnr", "INTEGER DEFAULT NULL"),
            ("arrangement", "TEXT NOT NULL DEFAULT ''"),
            ("source", "TEXT NOT NULL DEFAULT 'linux'"),
            ("room_qty", "INTEGER NOT NULL DEFAULT 1"),
            ("deposit_paid", "REAL NOT NULL DEFAULT 0.0"),
        ],
    )
    _ensure_table_columns(
        conn,
        "bill",
        [
            ("cloud_rechnr", "INTEGER DEFAULT NULL"),
            ("source", "TEXT NOT NULL DEFAULT 'linux'"),
            ("cloud_billnr", "INTEGER NOT NULL DEFAULT 1"),
        ],
    )
    _ensure_table_columns(
        conn,
        "bill_line",
        [("source", "TEXT NOT NULL DEFAULT 'linux'")],
    )
    _ensure_table_columns(
        conn,
        "suppliers",
        [("cloud_lief_nr", "INTEGER DEFAULT NULL")],
    )
    _ensure_table_columns(
        conn,
        "inv_articles",
        [("cloud_artnr", "INTEGER DEFAULT NULL")],
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_guest_cloud_gastnr ON guest(cloud_gastnr)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_res_cloud_key ON reservation(cloud_resnr, cloud_reslinnr)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_bill_cloud_rechnr ON bill(cloud_rechnr)")
    conn.commit()
    _migrate_legacy_export_ddl(conn)


_CLEAN_TABLE_DDL: dict[str, str] = {
    "zimkateg": """CREATE TABLE __rebuild_zimkateg (
        code TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        base_rate REAL NOT NULL DEFAULT 0.0,
        max_occupancy INTEGER NOT NULL DEFAULT 2,
        source TEXT NOT NULL DEFAULT 'local',
        version INTEGER NOT NULL DEFAULT 1,
        zikatnr INTEGER NOT NULL DEFAULT 0,
        max_rooms INTEGER NOT NULL DEFAULT 0,
        rack_rate REAL NOT NULL DEFAULT 0.0
    )""",
    "segment": """CREATE TABLE __rebuild_segment (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        segment_group TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'local'
    )""",
    "hoteldpt": """CREATE TABLE __rebuild_hoteldpt (
        dept_no INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL DEFAULT 'F&B',
        source TEXT NOT NULL DEFAULT 'local',
        depart_typ INTEGER NOT NULL DEFAULT 0
    )""",
    "artikel": """CREATE TABLE __rebuild_artikel (
        art_no TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        dept_name TEXT NOT NULL DEFAULT 'Front Office',
        article_kind TEXT NOT NULL CHECK (article_kind IN ('REVENUE', 'PAYMENT', 'POS')),
        taxable INTEGER NOT NULL DEFAULT 1,
        unit_price REAL NOT NULL DEFAULT 0.0,
        source TEXT NOT NULL DEFAULT 'local',
        cloud_artnr INTEGER DEFAULT NULL,
        cloud_dept_no INTEGER DEFAULT NULL,
        artart INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1
    )""",
    "pos_transactions": """CREATE TABLE __rebuild_pos_transactions (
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
        source TEXT NOT NULL DEFAULT 'linux',
        created_at TEXT NOT NULL
    )""",
    "suppliers": """CREATE TABLE __rebuild_suppliers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL DEFAULT 'local',
        cloud_lief_nr INTEGER DEFAULT NULL
    )""",
    "inv_articles": """CREATE TABLE __rebuild_inv_articles (
        art_no TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        unit TEXT NOT NULL,
        main_group TEXT NOT NULL,
        last_price REAL NOT NULL DEFAULT 0.0,
        stock_qty REAL NOT NULL DEFAULT 0.0,
        stock_value REAL NOT NULL DEFAULT 0.0,
        source TEXT NOT NULL DEFAULT 'local',
        cloud_artnr INTEGER DEFAULT NULL
    )""",
    "inv_receivings": """CREATE TABLE __rebuild_inv_receivings (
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
        source TEXT NOT NULL DEFAULT 'linux',
        created_at TEXT NOT NULL
    )""",
}


def _migrate_legacy_export_ddl(conn: sqlite3.Connection) -> bool:
    """Membangun ulang tabel lama yang masih menyimpan DEFAULT berkas ekspor lokal pada sqlite_master."""
    legacy_tables = [
        str(r[0])
        for r in conn.execute(
            f"SELECT name FROM sqlite_master WHERE type = 'table' AND {_export_like_clause('sql')}",
            EXPORT_FILE_PATTERNS,
        ).fetchall()
        if str(r[0]) in _CLEAN_TABLE_DDL
    ]
    if not legacy_tables:
        return False

    if conn.in_transaction:
        conn.commit()
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        conn.execute("BEGIN IMMEDIATE")
        for tbl in legacy_tables:
            tmp_tbl = f"__rebuild_{tbl}"
            conn.execute(f"DROP TABLE IF EXISTS {tmp_tbl}")
            conn.execute(_CLEAN_TABLE_DDL[tbl])
            old_cols = [str(r["name"]) for r in conn.execute(f"PRAGMA table_info({tbl})").fetchall()]
            new_cols = {str(r["name"]) for r in conn.execute(f"PRAGMA table_info({tmp_tbl})").fetchall()}
            shared_cols = [c for c in old_cols if c in new_cols]
            cols_sql = ", ".join(f'"{c}"' for c in shared_cols)
            conn.execute(f'INSERT INTO {tmp_tbl} ({cols_sql}) SELECT {cols_sql} FROM "{tbl}"')
            conn.execute(f'DROP TABLE "{tbl}"')
            conn.execute(f'ALTER TABLE {tmp_tbl} RENAME TO "{tbl}"')
        conn.execute("CREATE INDEX IF NOT EXISTS idx_pos_date_dept ON pos_transactions(tx_date, department)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_pos_bill ON pos_transactions(bill_no)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_rec_date_sup ON inv_receivings(receive_date, supplier_name)")
        conn.commit()
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")

    fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
    if fk_errors:
        raise RuntimeError(f"Pelanggaran foreign key setelah migrasi DDL legacy ekspor: {fk_errors[:5]}")
    return True


def vacuum_and_checkpoint(conn: sqlite3.Connection) -> None:
    """Memadatkan berkas SQLite & WAL agar byte mentah berkas ekspor lokal pada freelist terhapus bersih."""
    if conn.in_transaction:
        conn.commit()
    conn.execute("VACUUM")
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")


def has_local_export_data(conn: sqlite3.Connection) -> bool:
    """Memeriksa apakah masih ada data, DDL, atau jejak berkas ekspor lokal di SQLite."""
    p = EXPORT_FILE_PATTERNS
    checks: tuple[tuple[str, tuple[str, ...]], ...] = (
        (f"SELECT 1 FROM sqlite_master WHERE type = 'table' AND {_export_like_clause('sql')} LIMIT 1", p),
        (f"SELECT 1 FROM drr_snapshots WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM artikel WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM zimkateg WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM segment WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM hoteldpt WHERE {_export_like_clause('source')} LIMIT 1", p),
        (
            (
                f"SELECT 1 FROM import_batches WHERE {_export_like_clause('source_name')} "
                f"OR {_export_like_clause('source_path')} OR {_export_like_clause('details_json')} LIMIT 1"
            ),
            p + p + p,
        ),
        (f"SELECT 1 FROM hotel_config WHERE {_export_like_clause('source_note')} LIMIT 1", p),
        (f"SELECT 1 FROM zimmer WHERE {_export_like_clause('source')} OR {_export_like_clause('notes')} LIMIT 1", p + p),
        (f"SELECT 1 FROM guest WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM reservation WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM bill WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM bill_line WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM pos_transactions WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM suppliers WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM inv_articles WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM inv_receivings WHERE {_export_like_clause('source')} LIMIT 1", p),
        (f"SELECT 1 FROM audit_log WHERE {_export_like_clause('actor')} OR {_export_like_clause('details_json')} LIMIT 1", p + p),
    )
    return any(conn.execute(sql, params).fetchone() is not None for sql, params in checks)


def purge_local_export_data(conn: sqlite3.Connection) -> dict[str, int]:
    """Menghapus 100% data peninggalan ekspor lokal (Output File.txt, vhpprint.txt, DRR-SHY.xls, VHP.xls)."""
    p = EXPORT_FILE_PATTERNS
    src_clause = _export_like_clause("source")

    snap_ids = [
        int(r[0])
        for r in conn.execute(f"SELECT id FROM drr_snapshots WHERE {src_clause}", p).fetchall()
    ]
    purged_drr_lines = 0
    if snap_ids:
        ph = ",".join("?" for _ in snap_ids)
        purged_drr_lines = conn.execute(f"DELETE FROM drr_lines WHERE snapshot_id IN ({ph})", tuple(snap_ids)).rowcount
    purged_drr_snaps = conn.execute(f"DELETE FROM drr_snapshots WHERE {src_clause}", p).rowcount

    purged_batches = conn.execute(
        f"""DELETE FROM import_batches
            WHERE {_export_like_clause('source_name')}
               OR {_export_like_clause('source_path')}
               OR {_export_like_clause('details_json')}""",
        p + p + p,
    ).rowcount

    purged_pos = conn.execute(f"DELETE FROM pos_transactions WHERE {src_clause}", p).rowcount
    purged_rec = conn.execute(f"DELETE FROM inv_receivings WHERE {src_clause}", p).rowcount
    purged_inv_art = conn.execute(
        f"""DELETE FROM inv_articles
            WHERE {src_clause}
              AND art_no NOT IN (SELECT DISTINCT art_no FROM inv_receivings)""",
        p,
    ).rowcount
    relabelled = conn.execute(f"UPDATE inv_articles SET source = 'local' WHERE {src_clause}", p).rowcount
    purged_sup = conn.execute(f"DELETE FROM suppliers WHERE {src_clause}", p).rowcount

    purged_articles = conn.execute(f"DELETE FROM artikel WHERE {src_clause}", p).rowcount
    purged_depts = conn.execute(f"DELETE FROM hoteldpt WHERE {src_clause}", p).rowcount

    purged_rooms = conn.execute(
        f"""DELETE FROM zimmer
            WHERE {src_clause}
              AND room_no NOT IN (SELECT DISTINCT room_no FROM reservation WHERE room_no IS NOT NULL)""",
        p,
    ).rowcount
    relabelled += conn.execute(f"UPDATE zimmer SET source = 'local' WHERE {src_clause}", p).rowcount
    relabelled += conn.execute(
        f"UPDATE zimmer SET notes = '' WHERE {_export_like_clause('notes')}", p
    ).rowcount

    purged_cats = conn.execute(
        f"""DELETE FROM zimkateg
            WHERE {src_clause}
              AND code NOT IN (SELECT DISTINCT category_code FROM zimmer)
              AND code NOT IN (SELECT DISTINCT category_code FROM reservation)""",
        p,
    ).rowcount
    relabelled += conn.execute(f"UPDATE zimkateg SET source = 'local' WHERE {src_clause}", p).rowcount

    purged_segs = conn.execute(
        f"""DELETE FROM segment
            WHERE {src_clause}
              AND code NOT IN (SELECT DISTINCT segment_code FROM reservation)""",
        p,
    ).rowcount
    relabelled += conn.execute(f"UPDATE segment SET source = 'local' WHERE {src_clause}", p).rowcount

    cleaned_config = conn.execute(
        f"""UPDATE hotel_config
            SET source_note = 'Mode murni VHP Cloud ReadOnly (54.151.254.231:3101); nol data ekspor lokal.'
            WHERE {_export_like_clause('source_note')}""",
        p,
    ).rowcount

    cleaned_other = 0
    for tbl in ("guest", "reservation", "bill", "bill_line"):
        cleaned_other += conn.execute(f"UPDATE {tbl} SET source = 'local' WHERE {src_clause}", p).rowcount
    cleaned_other += conn.execute(
        f"DELETE FROM audit_log WHERE {_export_like_clause('actor')} OR {_export_like_clause('details_json')}",
        p + p,
    ).rowcount

    if purged_rec > 0:
        reaggregate_inventory_stock(conn)

    return {
        "drr_snapshots": purged_drr_snaps,
        "drr_lines": purged_drr_lines,
        "import_batches": purged_batches,
        "pos_transactions": purged_pos,
        "inv_receivings": purged_rec,
        "inv_articles": purged_inv_art,
        "suppliers": purged_sup,
        "artikel": purged_articles,
        "zimmer": purged_rooms,
        "zimkateg": purged_cats,
        "segment": purged_segs,
        "hoteldpt": purged_depts,
        "hotel_config": cleaned_config,
        "relabelled": relabelled,
        "other": cleaned_other,
    }


# Alias kompatibilitas mundur
has_vhp_xls_data = has_local_export_data
purge_vhp_xls_data = purge_local_export_data


def reaggregate_inventory_stock(conn: sqlite3.Connection) -> None:
    """Menghitung ulang stock_qty & stock_value inv_articles dari seluruh baris inv_receivings aktif."""
    conn.execute("UPDATE inv_articles SET stock_qty = 0.0, stock_value = 0.0")
    agg_rows = conn.execute(
        """SELECT art_no,
                  ROUND(COALESCE(SUM(qty), 0), 2) AS total_qty,
                  ROUND(COALESCE(SUM(value), 0), 2) AS total_value
           FROM inv_receivings
           GROUP BY art_no"""
    ).fetchall()
    for ar in agg_rows:
        last_row = conn.execute(
            "SELECT unit_price FROM inv_receivings WHERE art_no = ? ORDER BY receive_date DESC, id DESC LIMIT 1",
            (ar["art_no"],),
        ).fetchone()
        conn.execute(
            """UPDATE inv_articles
               SET last_price = CASE WHEN last_price > 0 AND source = 'VHP Cloud ReadOnly' THEN last_price ELSE ? END,
                   stock_qty = ?,
                   stock_value = ?
               WHERE art_no = ?""",
            (
                round(float(last_row["unit_price"]), 2) if last_row else 0.0,
                ar["total_qty"],
                ar["total_value"],
                ar["art_no"],
            ),
        )


def _load_windows_rea_metadata(src: Path, data_dir: Path) -> dict[str, Any]:
    """Membaca metadata struktural REA (baca-saja) tanpa pernah menyentuh berkas ekspor lokal."""
    d1_path = src / "localDB" / "vhp.d1"
    vhplib_dir = src / "vhplib"
    bl_pl_path = vhplib_dir / "BL" / "vhpbl.pl"

    if d1_path.is_file():
        schema_report = extract_openedge_schema(d1_path)
        vlib = analyze_vhplib(vhplib_dir, max_r_scan=None) if vhplib_dir.is_dir() else None
        vhplib_sha = sha256_file(vhplib_dir / "vhpui.pl") if (vhplib_dir / "vhpui.pl").is_file() else ""

        known_user_tables = {t.table_name.lower() for t in schema_report.tables if not t.is_system}
        table_fields_by_table: dict[str, set[str]] = {}
        for fld in schema_report.fields:
            table_fields_by_table.setdefault(fld.table_name.lower(), set()).add(fld.field_name.lower())

        ui_callers_by_proc: dict[str, set[str]] = {}
        if vlib is not None:
            for edge in vlib.ui_to_bl_edges:
                callee = edge.callee_proc.strip().lower()
                if callee.endswith(".r"):
                    callee = callee[:-2] + ".p"
                if callee.startswith("read-") and callee.endswith("bl.p"):
                    ui_callers_by_proc.setdefault(callee, set()).add(edge.caller_module)

        cloud_read_procs = (
            extract_readonly_bl_procedures(
                bl_pl_path,
                known_user_tables=known_user_tables,
                table_fields_by_table=table_fields_by_table,
                ui_callers_by_proc=ui_callers_by_proc,
            )
            if bl_pl_path.is_file()
            else []
        )

        profiles = parse_config_profiles(src) if (src / "config").is_dir() else []
        lnl_items = scan_lnl_templates(src) if (src / "LNL").is_dir() else []
        pf_live = src / "config" / "vhpLIVE.pf"
        pf_live_sha = sha256_file(pf_live) if pf_live.is_file() else ""

        return {
            "mode": "binary_rea",
            "d1_path": d1_path,
            "schema_report": schema_report,
            "vhplib_dir": vhplib_dir,
            "vlib": vlib,
            "vhplib_sha": vhplib_sha,
            "cloud_read_procs": cloud_read_procs,
            "profiles": profiles,
            "lnl_items": lnl_items,
            "pf_live_sha": pf_live_sha,
        }

    # Mode portabel (mis. salinan headless di proyek analitik): muat dari rea_catalog_readonly.json
    snap_path = default_catalog_snapshot_path(data_dir)
    if snap_path.is_file():
        snap_data, snap_sha = load_rea_catalog_snapshot(snap_path)
        return {
            "mode": "portable_snapshot",
            "snapshot_path": snap_path,
            "snapshot_sha": snap_sha,
            "snapshot": snap_data,
        }

    raise FileNotFoundError(
        f"Metadata REA tidak ditemukan: {d1_path} maupun snapshot portabel {snap_path} tidak tersedia."
    )


def _refresh_rea_cloud_procedures_if_needed(
    conn: sqlite3.Connection,
    settings: Settings,
) -> None:
    """Memastikan kolom keamanan r-code & 139 kontrak prosedur baca-saja selalu mutakhir."""
    existing_cloud_procs = conn.execute("SELECT COUNT(*) AS c FROM rea_cloud_procedures").fetchone()["c"]
    existing_rcode_verified = conn.execute(
        "SELECT COUNT(*) AS c FROM rea_cloud_procedures WHERE rcode_signature_verified = 1"
    ).fetchone()["c"]
    blocked_names = tuple(sorted(BLOCKED_WRITE_RISK_READ_PROCEDURES.keys()))
    blocked_placeholders = ",".join("?" for _ in blocked_names)
    blocked_still_allowed = conn.execute(
        f"""SELECT COUNT(*) AS c FROM rea_cloud_procedures
            WHERE LOWER(proc_name) IN ({blocked_placeholders}) AND live_execution_allowed = 1""",
        blocked_names,
    ).fetchone()["c"]
    restricted_names = tuple(sorted(CASE_TYPE_SAFETY_NOTES.keys()))
    restricted_missing_note = 0
    if restricted_names:
        restricted_placeholders = ",".join("?" for _ in restricted_names)
        restricted_missing_note = conn.execute(
            f"""SELECT COUNT(*) AS c FROM rea_cloud_procedures
                WHERE LOWER(proc_name) IN ({restricted_placeholders})
                  AND (safety_audit_note IS NULL OR TRIM(safety_audit_note) = '')""",
            restricted_names,
        ).fetchone()["c"]
    hints_count = conn.execute(
        "SELECT COUNT(*) AS c FROM rea_cloud_procedures WHERE case_type_hints_json != '{}' AND case_type_hints_json != ''"
    ).fetchone()["c"]

    if (
        existing_cloud_procs >= 139
        and existing_rcode_verified == existing_cloud_procs
        and blocked_still_allowed == 0
        and restricted_missing_note == 0
        and hints_count >= 15
    ):
        return

    bl_pl_path = settings.vhp_source_dir / "vhplib" / "BL" / "vhpbl.pl"
    if bl_pl_path.is_file():
        known_tbls = {
            r["table_name"].lower()
            for r in conn.execute("SELECT table_name FROM rea_tables WHERE is_system = 0")
        }
        fld_map: dict[str, set[str]] = {}
        for r in conn.execute("SELECT table_name, field_name FROM rea_fields"):
            fld_map.setdefault(r["table_name"].lower(), set()).add(r["field_name"].lower())
        callers_map: dict[str, set[str]] = {}
        for r in conn.execute("SELECT caller_module, callee_proc FROM rea_module_edges"):
            callee = str(r["callee_proc"]).strip().lower()
            if callee.endswith(".r"):
                callee = callee[:-2] + ".p"
            if callee.startswith("read-") and callee.endswith("bl.p"):
                callers_map.setdefault(callee, set()).add(str(r["caller_module"]))
        procs = extract_readonly_bl_procedures(
            bl_pl_path,
            known_user_tables=known_tbls,
            table_fields_by_table=fld_map,
            ui_callers_by_proc=callers_map,
        )
        conn.execute("BEGIN IMMEDIATE")
        try:
            conn.executemany(
                """INSERT OR REPLACE INTO rea_cloud_procedures
                   (proc_name, rcode_name, rcode_size_bytes, rcode_valid, domain,
                    db_tables_json, temp_tables_json, param_tokens_json,
                    spec_verified, sync_target, params_spec_json,
                    tt_columns_json, rcode_signature_verified,
                    live_execution_allowed, safety_audit_note, ui_callers_json, case_type_hints_json)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                [
                    (
                        p.proc_name,
                        p.rcode_name,
                        p.rcode_size_bytes,
                        int(p.rcode_valid),
                        p.domain,
                        json.dumps(list(p.db_tables)),
                        json.dumps(list(p.temp_tables)),
                        json.dumps(list(p.param_tokens)),
                        int(p.spec_verified),
                        p.sync_target or "",
                        json.dumps(list(p.params_spec)),
                        json.dumps({k: list(v) for k, v in p.tt_columns.items()}),
                        int(p.rcode_signature_verified),
                        int(p.live_execution_allowed),
                        p.safety_audit_note,
                        json.dumps(list(p.ui_callers)),
                        json.dumps(p.case_type_hints or {}),
                    )
                    for p in procs
                ],
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    else:
        snap_path = default_catalog_snapshot_path(settings.data_dir)
        if snap_path.is_file():
            snap_data, _ = load_rea_catalog_snapshot(snap_path)
            conn.execute("BEGIN IMMEDIATE")
            try:
                _insert_snapshot_procedures(conn, snap_data["rea_cloud_procedures"])
                conn.commit()
            except Exception:
                conn.rollback()
                raise


def _insert_snapshot_procedures(conn: sqlite3.Connection, procs: list[dict[str, Any]]) -> None:
    conn.executemany(
        """INSERT OR REPLACE INTO rea_cloud_procedures
           (proc_name, rcode_name, rcode_size_bytes, rcode_valid, domain,
            db_tables_json, temp_tables_json, param_tokens_json,
            spec_verified, sync_target, params_spec_json,
            tt_columns_json, rcode_signature_verified,
            live_execution_allowed, safety_audit_note, ui_callers_json, case_type_hints_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        [
            (
                str(p["proc_name"]),
                str(p["rcode_name"]),
                int(p["rcode_size_bytes"]),
                int(bool(p.get("rcode_valid", True))),
                str(p["domain"]),
                json.dumps(p.get("db_tables", [])),
                json.dumps(p.get("temp_tables", [])),
                json.dumps(p.get("param_tokens", [])),
                int(bool(p.get("spec_verified", False))),
                str(p.get("sync_target") or ""),
                json.dumps(p.get("params_spec", [])),
                json.dumps(p.get("tt_columns", {})),
                int(bool(p.get("rcode_signature_verified", True))),
                int(
                    bool(p.get("live_execution_allowed", True))
                    and str(p["proc_name"]).strip().lower() not in BLOCKED_WRITE_RISK_READ_PROCEDURES
                ),
                BLOCKED_WRITE_RISK_READ_PROCEDURES.get(
                    str(p["proc_name"]).strip().lower(),
                    CASE_TYPE_SAFETY_NOTES.get(
                        str(p["proc_name"]).strip().lower(),
                        str(p.get("safety_audit_note") or ""),
                    ),
                ),
                json.dumps(p.get("ui_callers", [])),
                json.dumps(p.get("case_type_hints", {})),
            )
            for p in procs
        ],
    )


def bootstrap_from_windows_vhp(settings: Settings, force: bool = False) -> dict[str, Any]:
    """Menginisialisasi skema SQLite & metadata REA murni (tanpa mengimpor berkas ekspor lokal).

    Operasi ini 100% baca-saja terhadap direktori sumber Windows VHP dan TIDAK PERNAH
    membaca Output File.txt, vhpprint.txt, fo-excel/DRR-SHY.xls, atau VHP.xls.
    Seluruh data operasional (POS, receiving, DRR, kamar, reservasi, folio, master)
    berasal murni dari sinkronisasi BACA-SAJA VHP Cloud (/api/v1/cloud/sync) atau entri Linux.
    """
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.assets_dir.mkdir(parents=True, exist_ok=True)

    lock = _get_bootstrap_lock(settings.db_path)
    with lock:
        check_conn = connect_db(settings.db_path)
        had_legacy_ddl = False
        try:
            had_legacy_ddl = (
                check_conn.execute(
                    f"SELECT 1 FROM sqlite_master WHERE type = 'table' AND {_export_like_clause('sql')} LIMIT 1",
                    EXPORT_FILE_PATTERNS,
                ).fetchone()
                is not None
            )
            init_schema(check_conn)
            existing_rea = check_conn.execute("SELECT COUNT(*) AS c FROM rea_tables").fetchone()["c"]
            existing_cfg = check_conn.execute("SELECT COUNT(*) AS c FROM hotel_config").fetchone()["c"]
            if existing_rea > 0 and existing_cfg > 0 and not force:
                _refresh_rea_cloud_procedures_if_needed(check_conn, settings)
                existing_edges = check_conn.execute("SELECT COUNT(*) AS c FROM rea_module_edges").fetchone()["c"]
                if existing_edges == 0:
                    snap_path = default_catalog_snapshot_path(settings.data_dir)
                    if snap_path.is_file():
                        snap_data, _ = load_rea_catalog_snapshot(snap_path)
                        snap_edges = snap_data.get("rea_module_edges", [])
                        if snap_edges:
                            check_conn.execute("BEGIN IMMEDIATE")
                            try:
                                check_conn.executemany(
                                    """INSERT OR IGNORE INTO rea_module_edges (caller_module, callee_proc, layer_edge)
                                       VALUES (?, ?, ?)""",
                                    [
                                        (e["caller_module"], e["callee_proc"], e["layer_edge"])
                                        for e in snap_edges
                                    ],
                                )
                                check_conn.commit()
                            except Exception:
                                check_conn.rollback()
                                raise
                max_rpos = int(
                    check_conn.execute("SELECT COALESCE(MAX(field_rpos), 0) AS m FROM rea_fields").fetchone()["m"]
                )
                if max_rpos == 0:
                    d1_path = settings.vhp_source_dir / "localDB" / "vhp.d1"
                    if d1_path.is_file():
                        schema_rep = extract_openedge_schema(d1_path)
                        check_conn.execute("BEGIN IMMEDIATE")
                        try:
                            check_conn.executemany(
                                """UPDATE rea_fields
                                   SET field_rpos = ?, field_extent = ?
                                   WHERE table_name = ? AND field_name = ?""",
                                [
                                    (f.rpos, f.extent, f.table_name, f.field_name)
                                    for f in schema_rep.fields
                                ],
                            )
                            check_conn.commit()
                        except Exception:
                            check_conn.rollback()
                            raise
                purged_any = False
                if has_local_export_data(check_conn):
                    check_conn.execute("BEGIN IMMEDIATE")
                    try:
                        stats = purge_local_export_data(check_conn)
                        check_conn.commit()
                        purged_any = sum(stats.values()) > 0
                    except Exception:
                        check_conn.rollback()
                        raise
                if had_legacy_ddl or purged_any:
                    vacuum_and_checkpoint(check_conn)
                return get_bootstrap_summary(check_conn)
        finally:
            check_conn.close()

        src = settings.vhp_source_dir
        parsed = _load_windows_rea_metadata(src, settings.data_dir)
        now = utc_now_iso()

        # Salin aset logo hotel (baca-saja dari LNL/) jika tersedia di host lokal
        for logo_name in ("Logo.jpg", "VHP-LOGO.jpg"):
            logo_src = src / "LNL" / logo_name
            if logo_src.is_file():
                shutil.copy2(logo_src, settings.assets_dir / logo_name)

        conn = connect_db(settings.db_path)
        try:
            conn.execute("BEGIN IMMEDIATE")

            if force:
                for tbl in (
                    "rea_tables",
                    "rea_fields",
                    "rea_indexes",
                    "rea_relations",
                    "rea_libraries",
                    "rea_module_edges",
                    "rea_cloud_procedures",
                    "config_profiles",
                    "lnl_templates",
                ):
                    conn.execute(f"DELETE FROM {tbl}")
                conn.execute("DELETE FROM import_batches WHERE source_name != 'VHP Cloud ReadOnly'")

            # Hapus 100% sisa ekspor lokal (Output File.txt, vhpprint.txt, DRR-SHY.xls, VHP.xls)
            purge_stats = purge_local_export_data(conn)

            if parsed["mode"] == "binary_rea":
                # 1. REA Skema Progress OpenEdge (localDB/vhp.d1)
                d1_path = parsed["d1_path"]
                schema_report = parsed["schema_report"]
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_tables
                       (table_name, file_number, description, is_system, field_count, index_count, record_count)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    [
                        (t.table_name, t.file_number, t.description, int(t.is_system), t.field_count, t.index_count, t.record_count)
                        for t in schema_report.tables
                    ],
                )
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_fields
                       (table_name, field_name, data_type, fmt, label, field_order, field_rpos, field_extent)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    [
                        (f.table_name, f.field_name, f.data_type, f.fmt, f.label, f.order, f.rpos, f.extent)
                        for f in schema_report.fields
                    ],
                )
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_indexes
                       (table_name, index_name, is_unique, is_primary, fields_csv)
                       VALUES (?, ?, ?, ?, ?)""",
                    [
                        (ix.table_name, ix.index_name, int(ix.is_unique), int(ix.is_primary), ", ".join(ix.fields))
                        for ix in schema_report.indexes
                    ],
                )
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_relations
                       (source_table, target_table, join_column, confidence, basis)
                       VALUES (?, ?, ?, ?, ?)""",
                    [
                        (r.source_table, r.target_table, r.join_column, r.confidence, r.basis)
                        for r in schema_report.relations
                    ],
                )
                _record_batch(
                    conn,
                    "localDB/vhp.d1",
                    str(d1_path),
                    schema_report.sha256,
                    schema_report.user_table_count,
                    True,
                    {
                        "user_tables": schema_report.user_table_count,
                        "system_tables": schema_report.system_table_count,
                        "fields": schema_report.total_field_count,
                        "indexes": schema_report.total_index_count,
                        "relations": len(schema_report.relations),
                        "user_records_in_d1": schema_report.user_record_count,
                        "note": "Metadata skema baca-saja (0 baris data pengguna di localDB/vhp.d1).",
                    },
                    now,
                )

                # 2. REA Peta Modul vhplib/ & 139 Kontrak read-*bl.p
                vhplib_dir = parsed["vhplib_dir"]
                vlib = parsed["vlib"]
                if vlib is not None:
                    conn.executemany(
                        """INSERT OR REPLACE INTO rea_libraries
                           (name, relative_path, size_bytes, domain, member_count, sample_members_json)
                           VALUES (?, ?, ?, ?, ?, ?)""",
                        [
                            (lib.name, lib.relative_path, lib.size_bytes, lib.domain, lib.member_count, json.dumps(list(lib.sample_members)))
                            for lib in vlib.pl_libraries
                        ],
                    )
                    conn.executemany(
                        """INSERT OR IGNORE INTO rea_module_edges (caller_module, callee_proc, layer_edge)
                           VALUES (?, ?, ?)""",
                        [(e.caller_module, e.callee_proc, e.layer_edge) for e in vlib.ui_to_bl_edges],
                    )
                cloud_read_procs = parsed["cloud_read_procs"]
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_cloud_procedures
                       (proc_name, rcode_name, rcode_size_bytes, rcode_valid, domain,
                        db_tables_json, temp_tables_json, param_tokens_json,
                        spec_verified, sync_target, params_spec_json,
                        tt_columns_json, rcode_signature_verified,
                        live_execution_allowed, safety_audit_note, ui_callers_json, case_type_hints_json)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    [
                        (
                            p.proc_name,
                            p.rcode_name,
                            p.rcode_size_bytes,
                            int(p.rcode_valid),
                            p.domain,
                            json.dumps(list(p.db_tables)),
                            json.dumps(list(p.temp_tables)),
                            json.dumps(list(p.param_tokens)),
                            int(p.spec_verified),
                            p.sync_target or "",
                            json.dumps(list(p.params_spec)),
                            json.dumps({k: list(v) for k, v in p.tt_columns.items()}),
                            int(p.rcode_signature_verified),
                            int(p.live_execution_allowed),
                            p.safety_audit_note,
                            json.dumps(list(p.ui_callers)),
                            json.dumps(p.case_type_hints or {}),
                        )
                        for p in cloud_read_procs
                    ],
                )
                if vlib is not None:
                    _record_batch(
                        conn,
                        "vhplib/",
                        str(vhplib_dir),
                        parsed["vhplib_sha"],
                        len(vlib.pl_libraries),
                        True,
                        {
                            "pl_libraries": len(vlib.pl_libraries),
                            "ui_r_files": vlib.ui_r_count,
                            "bl_r_files": vlib.bl_r_count,
                            "p_source_files": vlib.p_source_count,
                            "ui_to_bl_edges": len(vlib.ui_to_bl_edges),
                            "readonly_cloud_procedures": len(cloud_read_procs),
                            "live_allowed_procedures": sum(1 for p in cloud_read_procs if p.live_execution_allowed),
                            "blocked_write_risk_procedures": sum(1 for p in cloud_read_procs if not p.live_execution_allowed),
                        },
                        now,
                    )

                # 3. Konfigurasi (.pf, VHPPrint/AppSettings.xml) & Katalog LNL/ (bukan berkas ekspor data)
                profiles = parsed["profiles"]
                if profiles:
                    conn.executemany(
                        """INSERT OR REPLACE INTO config_profiles
                           (name, kind, relative_path, sha256, summary_json, raw_content)
                           VALUES (?, ?, ?, ?, ?, ?)""",
                        [
                            (p["name"], p["kind"], p["relative_path"], p["sha256"], json.dumps(p["summary"]), p["raw_content"])
                            for p in profiles
                        ],
                    )
                lnl_items = parsed["lnl_items"]
                if lnl_items:
                    conn.executemany(
                        """INSERT OR REPLACE INTO lnl_templates (filename, extension, size_bytes, category)
                           VALUES (?, ?, ?, ?)""",
                        [(t["filename"], t["extension"], t["size_bytes"], t["category"]) for t in lnl_items],
                    )
                if profiles or lnl_items:
                    _record_batch(
                        conn,
                        "config+VHPPrint+LNL",
                        str(src / "config"),
                        parsed["pf_live_sha"] or "no-pf-live",
                        len(profiles) + len(lnl_items),
                        True,
                        {"config_profiles": len(profiles), "lnl_templates": len(lnl_items)},
                        now,
                    )
            else:
                # Mode portabel: muat metadata REA dari rea_catalog_readonly.json (0 PII, 0 ekspor lokal)
                snap = parsed["snapshot"]
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_tables
                       (table_name, file_number, description, is_system, field_count, index_count, record_count)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    [
                        (
                            t["table_name"],
                            int(t["file_number"]),
                            t["description"],
                            int(t["is_system"]),
                            int(t["field_count"]),
                            int(t["index_count"]),
                            int(t["record_count"]),
                        )
                        for t in snap.get("rea_tables", [])
                    ],
                )
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_fields
                       (table_name, field_name, data_type, fmt, label, field_order, field_rpos, field_extent)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    [
                        (
                            f["table_name"],
                            f["field_name"],
                            f["data_type"],
                            f["fmt"],
                            f["label"],
                            int(f["field_order"]),
                            int(f.get("field_rpos", 0)),
                            int(f.get("field_extent", 0)),
                        )
                        for f in snap.get("rea_fields", [])
                    ],
                )
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_indexes
                       (table_name, index_name, is_unique, is_primary, fields_csv)
                       VALUES (?, ?, ?, ?, ?)""",
                    [
                        (
                            ix["table_name"],
                            ix["index_name"],
                            int(ix["is_unique"]),
                            int(ix["is_primary"]),
                            ix["fields_csv"],
                        )
                        for ix in snap.get("rea_indexes", [])
                    ],
                )
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_relations
                       (source_table, target_table, join_column, confidence, basis)
                       VALUES (?, ?, ?, ?, ?)""",
                    [
                        (
                            r["source_table"],
                            r["target_table"],
                            r["join_column"],
                            r["confidence"],
                            r["basis"],
                        )
                        for r in snap.get("rea_relations", [])
                    ],
                )
                conn.executemany(
                    """INSERT OR REPLACE INTO rea_libraries
                       (name, relative_path, size_bytes, domain, member_count, sample_members_json)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    [
                        (
                            lib["name"],
                            lib["relative_path"],
                            int(lib["size_bytes"]),
                            lib["domain"],
                            int(lib["member_count"]),
                            json.dumps(lib.get("sample_members", [])),
                        )
                        for lib in snap.get("rea_libraries", [])
                    ],
                )
                conn.executemany(
                    """INSERT OR IGNORE INTO rea_module_edges (caller_module, callee_proc, layer_edge)
                       VALUES (?, ?, ?)""",
                    [
                        (e["caller_module"], e["callee_proc"], e["layer_edge"])
                        for e in snap.get("rea_module_edges", [])
                    ],
                )
                _insert_snapshot_procedures(conn, snap.get("rea_cloud_procedures", []))
                _record_batch(
                    conn,
                    "rea_catalog_readonly.json",
                    str(parsed["snapshot_path"]),
                    parsed["snapshot_sha"],
                    len(snap.get("rea_cloud_procedures", [])),
                    True,
                    {
                        "mode": "portable_snapshot",
                        "counts": snap.get("counts", {}),
                        "note": "Katalog REA struktural portabel (0 PII, 0 berkas ekspor lokal).",
                    },
                    now,
                )

            # 4. Konfigurasi awal properti (nilai aktual akan ditimpa 1:1 saat sinkron VHP Cloud ReadOnly)
            prev_cfg = conn.execute("SELECT id FROM hotel_config WHERE id = 1").fetchone()
            if prev_cfg is None:
                default_bdate = datetime.now(timezone(timedelta(hours=7))).date().isoformat()
                conn.execute(
                    """INSERT INTO hotel_config
                       (id, hotel_name, address, phone, currency, total_rooms,
                        service_charge_rate, gov_tax_rate, business_date, source_note, updated_at)
                       VALUES (1, 'SANGHYANG INDAH SPA RESORT', 'Jl. Raya Sirih Km. 128 Anyer', '+62254600888',
                               'IDR', 61, 0.10, 0.10, ?, ?, ?)""",
                    (
                        default_bdate,
                        "Mode murni VHP Cloud ReadOnly (54.151.254.231:3101); nol data ekspor lokal.",
                        now,
                    ),
                )
            else:
                conn.execute("UPDATE hotel_config SET updated_at = ? WHERE id = 1", (now,))

            # Re-agregasi stok dari penerimaan yang masih tersisa (VHP Cloud ReadOnly + Linux)
            reaggregate_inventory_stock(conn)

            conn.execute(
                """INSERT INTO audit_log (event_time, actor, entity, entity_id, action, details_json)
                   VALUES (?, 'bootstrap', 'system', 'initial', 'BOOTSTRAP_REA_CLOUD_PURE', ?)""",
                (
                    now,
                    json.dumps(
                        {
                            "mode": parsed["mode"],
                            "local_exports_ingested": False,
                            "purged_local_export_rows": sum(purge_stats.values()),
                        }
                    ),
                ),
            )
            conn.commit()
            if had_legacy_ddl or sum(purge_stats.values()) > 0:
                vacuum_and_checkpoint(conn)
            return get_bootstrap_summary(conn)
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def _record_batch(
    conn: sqlite3.Connection,
    source_name: str,
    source_path: str,
    sha256: str,
    record_count: int,
    reconciled: bool,
    details: dict[str, Any],
    now: str,
) -> None:
    conn.execute(
        """INSERT OR REPLACE INTO import_batches
           (source_name, source_path, sha256, record_count, reconciled, details_json, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (source_name, source_path, sha256, record_count, int(reconciled), json.dumps(details), now),
    )


def get_bootstrap_summary(conn: sqlite3.Connection) -> dict[str, Any]:
    batches = [
        {
            "source_name": row["source_name"],
            "sha256": row["sha256"],
            "record_count": row["record_count"],
            "reconciled": bool(row["reconciled"]),
            "details": json.loads(row["details_json"]),
            "imported_at": row["imported_at"],
        }
        for row in conn.execute("SELECT * FROM import_batches ORDER BY id").fetchall()
    ]
    return {
        "batches": batches,
        "counts": {
            "rea_tables": conn.execute("SELECT COUNT(*) FROM rea_tables WHERE is_system = 0").fetchone()[0],
            "rea_fields": conn.execute("SELECT COUNT(*) FROM rea_fields").fetchone()[0],
            "rea_indexes": conn.execute("SELECT COUNT(*) FROM rea_indexes").fetchone()[0],
            "rea_relations": conn.execute("SELECT COUNT(*) FROM rea_relations").fetchone()[0],
            "rea_libraries": conn.execute("SELECT COUNT(*) FROM rea_libraries").fetchone()[0],
            "rea_cloud_procedures": conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures").fetchone()[0],
            "pos_transactions": conn.execute("SELECT COUNT(*) FROM pos_transactions").fetchone()[0],
            "inv_receivings": conn.execute("SELECT COUNT(*) FROM inv_receivings").fetchone()[0],
            "inv_stores": conn.execute("SELECT COUNT(*) FROM inv_stores").fetchone()[0],
            "drr_lines": conn.execute("SELECT COUNT(*) FROM drr_lines").fetchone()[0],
            "rooms": conn.execute("SELECT COUNT(*) FROM zimmer").fetchone()[0],
            "room_categories": conn.execute("SELECT COUNT(*) FROM zimkateg").fetchone()[0],
            "segments": conn.execute("SELECT COUNT(*) FROM segment").fetchone()[0],
            "articles": conn.execute("SELECT COUNT(*) FROM artikel").fetchone()[0],
        },
    }
