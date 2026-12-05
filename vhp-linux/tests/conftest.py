"""Helper bersama untuk uji unit luring PMS (tanpa berkas ekspor lokal)."""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest


def require_windows_vhp_source(workspace_root: Path, *rel_paths: str) -> None:
    """Lewati uji khusus artefak asli Windows e1-VHP saat berjalan di salinan portabel tanpa sumber Windows."""
    missing = [rel for rel in rel_paths if not (workspace_root / rel).exists()]
    if missing:
        pytest.skip(f"Salinan portabel tanpa artefak asli Windows e1-VHP: {', '.join(missing)}")


def seed_minimal_local_pms_master(conn: sqlite3.Connection) -> None:
    """Mengisi master minimal berlabel source='local' khusus untuk uji unit PMS luring tanpa Cloud."""
    now = datetime.now(UTC).isoformat(timespec="seconds")
    conn.execute(
        """INSERT OR IGNORE INTO zimkateg (code, description, base_rate, max_occupancy, source)
           VALUES ('SD', 'Sanghyang Deluxe', 500000.0, 2, 'local')"""
    )
    for code, name, grp in (
        ("01", "Walk In / FIT", "INDIVIDUAL"),
        ("02", "Corporate", "CORPORATE"),
    ):
        conn.execute(
            "INSERT OR IGNORE INTO segment (code, name, segment_group, source) VALUES (?, ?, ?, 'local')",
            (code, name, grp),
        )
    for dno, dname, cat in (
        (0, "Front Office", "Rooms"),
        (1, "d'Bistro", "F&B"),
    ):
        conn.execute(
            "INSERT OR IGNORE INTO hoteldpt (dept_no, name, category, source) VALUES (?, ?, ?, 'local')",
            (dno, dname, cat),
        )
    for rno in ("101", "102", "103", "105"):
        conn.execute(
            """INSERT OR IGNORE INTO zimmer
               (room_no, category_code, floor, hk_status, fo_status, notes, source, updated_at)
               VALUES (?, 'SD', 'Lantai 1', 'VC', 'VACANT', '', 'local', ?)""",
            (rno, now),
        )
    for art_no, name, dept, kind, taxable, price in (
        ("RM-LODG", "Lodging / Room Charge", "Front Office", "REVENUE", 1, 0.0),
        ("RM-OTH", "Other Room Revenue", "Front Office", "REVENUE", 1, 0.0),
        ("000040", "Cash", "Front Office", "PAYMENT", 0, 0.0),
        ("1621", "Dinner Set Menu", "d'Bistro", "POS", 1, 100000.0),
    ):
        conn.execute(
            """INSERT OR IGNORE INTO artikel
               (art_no, name, dept_name, article_kind, taxable, unit_price, source)
               VALUES (?, ?, ?, ?, ?, ?, 'local')""",
            (art_no, name, dept, kind, taxable, price),
        )
    conn.execute(
        """INSERT OR IGNORE INTO inv_articles
           (art_no, description, unit, main_group, last_price, stock_qty, stock_value, source)
           VALUES ('2200001', 'Air Mineral 330 Ml', 'Btl', 'FOOD', 1500.0, 0.0, 0.0, 'local')"""
    )
    conn.commit()
