"""Ekspor & pemuatan katalog REA portabel (nol PII, nol data ekspor, nol rahasia).

Menyimpan metadata struktural hasil REA dari localDB/vhp.d1 dan vhplib/BL/vhpbl.pl
(472 tabel OpenEdge, 6.851 kolom, 1.235 indeks, 355 relasi FK, 31 pustaka .pl,
dan 139 kontrak prosedur baca-saja read-*bl.p beserta status keamanan audit r-code)
ke berkas JSON portabel agar salinan vhp-linux (mis. di proyek analitik headless)
tetap menyediakan konteks API & skema 1:1 penuh tanpa perlu menyalin biner 76 MB
vhpbl.pl atau localDB/vhp.d1.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

SNAPSHOT_SCHEMA_VERSION = 1
DEFAULT_SNAPSHOT_FILENAME = "rea_catalog_readonly.json"


def default_catalog_snapshot_path(data_dir: Path | None = None) -> Path:
    package_root = Path(__file__).resolve().parents[2]
    candidates = []
    if data_dir is not None:
        candidates.append(data_dir / DEFAULT_SNAPSHOT_FILENAME)
    candidates.append(package_root / "data" / DEFAULT_SNAPSHOT_FILENAME)
    for cand in candidates:
        if cand.is_file():
            return cand.resolve()
    return (package_root / "data" / DEFAULT_SNAPSHOT_FILENAME).resolve()


def export_rea_catalog_snapshot(conn: sqlite3.Connection, output_path: Path) -> dict[str, Any]:
    """Mengekspor seluruh metadata REA struktural (0 PII, 0 transaksi, 0 kredensial) ke JSON."""
    tables = [
        dict(r)
        for r in conn.execute(
            """SELECT table_name, file_number, description, is_system, field_count, index_count, record_count
               FROM rea_tables ORDER BY is_system, table_name"""
        ).fetchall()
    ]
    fields = [
        dict(r)
        for r in conn.execute(
            """SELECT table_name, field_name, data_type, fmt, label, field_order, field_rpos, field_extent
               FROM rea_fields ORDER BY table_name, field_order, field_name"""
        ).fetchall()
    ]
    indexes = [
        dict(r)
        for r in conn.execute(
            """SELECT table_name, index_name, is_unique, is_primary, fields_csv
               FROM rea_indexes ORDER BY table_name, index_name"""
        ).fetchall()
    ]
    relations = [
        dict(r)
        for r in conn.execute(
            """SELECT source_table, target_table, join_column, confidence, basis
               FROM rea_relations ORDER BY source_table, target_table, join_column"""
        ).fetchall()
    ]
    libraries = [
        {
            "name": str(r["name"]),
            "relative_path": str(r["relative_path"]),
            "size_bytes": int(r["size_bytes"]),
            "domain": str(r["domain"]),
            "member_count": int(r["member_count"]),
            "sample_members": json.loads(r["sample_members_json"] or "[]"),
        }
        for r in conn.execute("SELECT * FROM rea_libraries ORDER BY name").fetchall()
    ]
    module_edges = [
        {
            "caller_module": str(r["caller_module"]),
            "callee_proc": str(r["callee_proc"]),
            "layer_edge": str(r["layer_edge"]),
        }
        for r in conn.execute(
            "SELECT caller_module, callee_proc, layer_edge FROM rea_module_edges ORDER BY caller_module, callee_proc"
        ).fetchall()
    ]
    proc_cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(rea_cloud_procedures)").fetchall()}
    has_safety = "live_execution_allowed" in proc_cols and "safety_audit_note" in proc_cols
    has_callers = "ui_callers_json" in proc_cols and "case_type_hints_json" in proc_cols
    procs = []
    for r in conn.execute("SELECT * FROM rea_cloud_procedures ORDER BY spec_verified DESC, proc_name ASC").fetchall():
        procs.append(
            {
                "proc_name": str(r["proc_name"]),
                "rcode_name": str(r["rcode_name"]),
                "rcode_size_bytes": int(r["rcode_size_bytes"]),
                "rcode_valid": bool(r["rcode_valid"]),
                "domain": str(r["domain"]),
                "db_tables": json.loads(r["db_tables_json"] or "[]"),
                "temp_tables": json.loads(r["temp_tables_json"] or "[]"),
                "param_tokens": json.loads(r["param_tokens_json"] or "[]"),
                "spec_verified": bool(r["spec_verified"]),
                "sync_target": str(r["sync_target"] or ""),
                "params_spec": json.loads(r["params_spec_json"] or "[]"),
                "tt_columns": json.loads(r["tt_columns_json"] or "{}"),
                "rcode_signature_verified": bool(r["rcode_signature_verified"]),
                "live_execution_allowed": bool(r["live_execution_allowed"]) if has_safety else True,
                "safety_audit_note": str(r["safety_audit_note"] or "") if has_safety else "",
                "ui_callers": json.loads(r["ui_callers_json"] or "[]") if has_callers else [],
                "case_type_hints": json.loads(r["case_type_hints_json"] or "{}") if has_callers else {},
            }
        )

    payload: dict[str, Any] = {
        "schema_version": SNAPSHOT_SCHEMA_VERSION,
        "generated_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "contains_pii": False,
        "contains_local_exports": False,
        "counts": {
            "rea_tables": len(tables),
            "rea_user_tables": sum(1 for t in tables if not int(t["is_system"])),
            "rea_fields": len(fields),
            "rea_indexes": len(indexes),
            "rea_relations": len(relations),
            "rea_libraries": len(libraries),
            "rea_module_edges": len(module_edges),
            "rea_cloud_procedures": len(procs),
            "live_allowed_procedures": sum(1 for p in procs if p["live_execution_allowed"]),
            "blocked_write_risk_procedures": sum(1 for p in procs if not p["live_execution_allowed"]),
        },
        "rea_tables": tables,
        "rea_fields": fields,
        "rea_indexes": indexes,
        "rea_relations": relations,
        "rea_libraries": libraries,
        "rea_module_edges": module_edges,
        "rea_cloud_procedures": procs,
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    tmp = output_path.with_suffix(".json.tmp")
    tmp.write_bytes(raw)
    tmp.replace(output_path)

    return {
        "output_path": str(output_path),
        "size_bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "counts": payload["counts"],
    }


def load_rea_catalog_snapshot(snapshot_path: Path) -> tuple[dict[str, Any], str]:
    """Membaca berkas snapshot katalog REA portabel dan mengembalikan (payload, sha256)."""
    if not snapshot_path.is_file():
        raise FileNotFoundError(f"Snapshot katalog REA tidak ditemukan: {snapshot_path}")
    raw = snapshot_path.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict) or "rea_cloud_procedures" not in data or "rea_tables" not in data:
        raise ValueError(f"Format snapshot katalog REA tidak valid: {snapshot_path}")
    return data, sha
