"""Pengujian alur operasional PMS, OCC, pajak 10%+10%, POS->Folio, dan Night Audit."""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest
from conftest import seed_minimal_local_pms_master
from vhp_linux.config import load_settings
from vhp_linux.db import bootstrap_from_windows_vhp, connect_db
from vhp_linux.services import (
    ConflictError,
    NotFoundError,
    ValidationError,
    cancel_reservation,
    checkin_reservation,
    checkout_reservation,
    create_inventory_receiving,
    create_pos_transaction,
    create_reservation,
    create_room,
    get_drr_report,
    get_folio_detail,
    post_folio_line,
    render_vhpprint_text,
    run_night_audit_rollup,
    update_room_status,
    upsert_room_category,
)

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def seeded_db_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    base = tmp_path_factory.mktemp("vhp_template")
    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=base / "data")
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    try:
        seed_minimal_local_pms_master(conn)
    finally:
        conn.close()
    return settings.db_path


@pytest.fixture()
def isolated_conn(seeded_db_template: Path, tmp_path: Path):
    db_copy = tmp_path / "vhp_test.db"
    shutil.copy2(seeded_db_template, db_copy)
    conn = connect_db(db_copy)
    try:
        yield conn
    finally:
        conn.close()


def test_reservation_checkin_tax_math_checkout_and_occ_guards(isolated_conn):
    with pytest.raises(ValidationError):
        create_reservation(
            isolated_conn,
            {
                "guest_name": "Tamu Uji Tanggal",
                "category_code": "SD",
                "segment_code": "01",
                "arrival_date": "2026-12-10",
                "departure_date": "2026-12-10",
                "room_rate": 1000000,
            },
        )

    res = create_reservation(
        isolated_conn,
        {
            "guest_name": "Tamu Uji Operasional",
            "category_code": "SD",
            "segment_code": "01",
            "room_no": "101",
            "arrival_date": "2026-12-10",
            "departure_date": "2026-12-12",
            "room_rate": 1000000,
        },
    )
    assert res["status"] == "RESERVED"
    assert res["room_no"] == "101"

    with pytest.raises(ConflictError):
        create_reservation(
            isolated_conn,
            {
                "guest_name": "Tamu Uji Bentrok",
                "category_code": "SD",
                "segment_code": "02",
                "room_no": "101",
                "arrival_date": "2026-12-11",
                "departure_date": "2026-12-13",
                "room_rate": 900000,
            },
        )

    with pytest.raises(ConflictError):
        checkin_reservation(isolated_conn, res["resnr"], {"version": 999})

    checked_in = checkin_reservation(isolated_conn, res["resnr"], {"version": res["version"]})
    assert checked_in["status"] == "CHECKED_IN"
    folio_no = checked_in["folio_no"]
    assert folio_no is not None

    # Kamar sedang dihuni tidak boleh diubah ke OOO, dan reservasi CHECKED_IN tidak boleh dibatalkan
    rm_101 = isolated_conn.execute("SELECT version FROM zimmer WHERE room_no = '101'").fetchone()
    with pytest.raises(ConflictError):
        update_room_status(isolated_conn, "101", {"hk_status": "OOO", "version": rm_101["version"]})
    with pytest.raises(ConflictError):
        cancel_reservation(isolated_conn, res["resnr"], {"version": checked_in["version"]})

    # Aturan pajak Sanghyang: 1.000.000 + 10% SC (100.000) + 10% PB1 (110.000) = 1.210.000
    detail = get_folio_detail(isolated_conn, folio_no)
    assert detail["folio"]["total_charges"] == 1210000.0
    assert detail["folio"]["balance"] == 1210000.0
    assert [ln["line_kind"] for ln in detail["lines"]] == ["CHARGE", "SERVICE", "TAX"]

    with pytest.raises(ConflictError):
        checkout_reservation(isolated_conn, res["resnr"], {"version": checked_in["version"]})

    # Transfer POS ke kamar yang tidak punya folio terbuka harus ditolak
    with pytest.raises(ConflictError):
        create_pos_transaction(
            isolated_conn,
            {
                "tx_date": "2026-12-10",
                "department": "d'Bistro",
                "art_no": "1621",
                "description": "Transfer Gagal",
                "qty": 1,
                "amount": 50000,
                "room_no": "102",
                "transfer_to_room": True,
            },
        )

    pos_tx = create_pos_transaction(
        isolated_conn,
        {
            "tx_date": "2026-12-10",
            "department": "d'Bistro",
            "art_no": "1621",
            "description": "Dinner Set Menu",
            "qty": 2,
            "amount": 200000,
            "room_no": "101",
            "transfer_to_room": True,
            "taxable": False,
        },
    )
    assert pos_tx["transferred_folio"] == folio_no
    detail2 = get_folio_detail(isolated_conn, folio_no)
    assert detail2["folio"]["balance"] == 1410000.0

    with pytest.raises(ConflictError):
        post_folio_line(isolated_conn, folio_no, {"mode": "PAYMENT", "art_no": "000040", "amount": 1410000, "version": 1})

    paid = post_folio_line(
        isolated_conn,
        folio_no,
        {"mode": "PAYMENT", "art_no": "000040", "amount": 1410000, "version": detail2["folio"]["version"]},
    )
    assert paid["folio"]["balance"] == 0.0

    checked_out = checkout_reservation(isolated_conn, res["resnr"], {"version": checked_in["version"]})
    assert checked_out["status"] == "CHECKED_OUT"
    rm_after = isolated_conn.execute("SELECT hk_status, fo_status FROM zimmer WHERE room_no = '101'").fetchone()
    assert rm_after["hk_status"] == "VD"
    assert rm_after["fo_status"] == "VACANT"

    # Folio CLOSED tidak boleh menerima posting lagi
    with pytest.raises(ConflictError):
        post_folio_line(isolated_conn, folio_no, {"mode": "CHARGE", "art_no": "RM-OTH", "unit_price": 10000, "qty": 1})

    escp = render_vhpprint_text(isolated_conn, "folio", ref_id=folio_no)
    assert f"GUEST FOLIO #{folio_no}" in escp
    assert "1,410,000.00" in escp


def test_housekeeping_occ_categories_and_dirty_room_checkin_guard(isolated_conn):
    cat = upsert_room_category(
        isolated_conn,
        {"code": "PV", "description": "Presidential Villa", "base_rate": 2500000, "max_occupancy": 4},
    )
    assert cat["code"] == "PV"
    assert cat["base_rate"] == 2500000.0

    with pytest.raises(ValidationError):
        upsert_room_category(isolated_conn, {"code": "PV", "description": "Negatif", "base_rate": -1})

    new_rm = create_room(isolated_conn, {"room_no": "104", "category_code": "PV", "floor": "Lantai/Blok 1"})
    assert new_rm["room_no"] == "104"

    with pytest.raises(ConflictError):
        create_room(isolated_conn, {"room_no": "104", "category_code": "PV"})

    updated = update_room_status(isolated_conn, "104", {"hk_status": "VD", "version": new_rm["version"]})
    assert updated["hk_status"] == "VD"

    with pytest.raises(ConflictError):
        update_room_status(isolated_conn, "104", {"hk_status": "VC", "version": new_rm["version"]})

    res = create_reservation(
        isolated_conn,
        {
            "guest_name": "Tamu Uji HK",
            "category_code": "PV",
            "segment_code": "01",
            "room_no": "104",
            "arrival_date": "2026-12-15",
            "departure_date": "2026-12-16",
            "room_rate": 500000,
        },
    )
    with pytest.raises(ConflictError):
        checkin_reservation(isolated_conn, res["resnr"], {"version": res["version"]})

    cancelled = cancel_reservation(isolated_conn, res["resnr"], {"version": res["version"], "reason": "Uji batal"})
    assert cancelled["status"] == "CANCELLED"


def test_inventory_receiving_night_audit_and_print_guards(isolated_conn):
    with pytest.raises(ValidationError):
        create_inventory_receiving(
            isolated_conn,
            {
                "supplier_name": "CASH",
                "doc_no": "P001",
                "art_no": "2200001",
                "description": "Invalid Qty",
                "unit_price": 1000,
                "qty": 0,
            },
        )

    before = isolated_conn.execute("SELECT stock_qty, stock_value FROM inv_articles WHERE art_no = '2200001'").fetchone()
    rec = create_inventory_receiving(
        isolated_conn,
        {
            "receive_date": "2026-11-23",
            "supplier_name": "ADI SUKSES ABADI (VIT)",
            "doc_no": "P261123999",
            "art_no": "2200001",
            "description": "Air Mineral 330 Ml",
            "unit": "Btl",
            "main_group": "FOOD",
            "unit_price": 1500,
            "qty": 100,
        },
    )
    assert rec["value"] == 150000.0
    after = isolated_conn.execute("SELECT stock_qty, stock_value FROM inv_articles WHERE art_no = '2200001'").fetchone()
    assert round(after["stock_qty"] - before["stock_qty"], 2) == 100.0
    assert round(after["stock_value"] - before["stock_value"], 2) == 150000.0

    audit = run_night_audit_rollup(isolated_conn, audit_date="2026-11-23")
    assert audit["snapshot"]["source"] == "Night Audit Linux"
    assert audit["snapshot"]["report_date"] == "2026-11-23"
    assert len(audit["lines"]) == 12

    for report_kind in ("drr", "pos_summary", "receiving_summary"):
        out = render_vhpprint_text(isolated_conn, report_kind)
        assert "SANGHYANG INDAH SPA RESORT" in out

    with pytest.raises(ValidationError):
        render_vhpprint_text(isolated_conn, "unknown_report")
    with pytest.raises(NotFoundError):
        get_folio_detail(isolated_conn, 999999)
    with pytest.raises(NotFoundError):
        get_drr_report(isolated_conn, snapshot_id=999999)


def test_regression_acid_guest_housekeeping_pos_transfer_and_night_audit(isolated_conn, tmp_path: Path):
    # 1. Kegagalan validasi reservasi tidak boleh menyisakan orphan guest
    guests_before = isolated_conn.execute("SELECT COUNT(*) FROM guest").fetchone()[0]
    with pytest.raises(ValidationError):
        create_reservation(
            isolated_conn,
            {
                "guest_name": "Tamu Gagal Rollback",
                "category_code": "INVALID",
                "segment_code": "01",
                "arrival_date": "2026-11-23",
                "departure_date": "2026-11-25",
                "room_rate": 500000,
            },
        )
    assert isolated_conn.execute("SELECT COUNT(*) FROM guest").fetchone()[0] == guests_before

    # 2. Kamar VACANT tidak boleh diubah ke OC/OD; kamar OS memblokir reservasi dan check-in
    rm102 = isolated_conn.execute("SELECT version FROM zimmer WHERE room_no = '102'").fetchone()
    with pytest.raises(ConflictError):
        update_room_status(isolated_conn, "102", {"hk_status": "OC", "version": rm102["version"]})
    rm102_os = update_room_status(isolated_conn, "102", {"hk_status": "OS", "version": rm102["version"]})
    assert rm102_os["hk_status"] == "OS"
    with pytest.raises(ConflictError):
        create_reservation(
            isolated_conn,
            {
                "guest_name": "Tamu Kamar OS",
                "category_code": "SD",
                "segment_code": "01",
                "room_no": "102",
                "arrival_date": "2026-11-23",
                "departure_date": "2026-11-24",
                "room_rate": 500000,
            },
        )

    # 3. Check-In kamar 101: kamar OCCUPIED hanya boleh OC/OD (ditolak jika diubah ke VC/VD/OOO/OS)
    res = create_reservation(
        isolated_conn,
        {
            "guest_name": "Tamu Audit Eksak",
            "category_code": "SD",
            "segment_code": "01",
            "room_no": "101",
            "arrival_date": "2026-11-23",
            "departure_date": "2026-11-25",
            "room_rate": 500000,
        },
    )
    ci = checkin_reservation(isolated_conn, res["resnr"], {"version": res["version"]})
    rm101 = isolated_conn.execute("SELECT version FROM zimmer WHERE room_no = '101'").fetchone()
    for bad_hk in ("VC", "VD", "OOO", "OS"):
        with pytest.raises(ConflictError):
            update_room_status(isolated_conn, "101", {"hk_status": bad_hk, "version": rm101["version"]})
    rm101_od = update_room_status(isolated_conn, "101", {"hk_status": "OD", "version": rm101["version"]})
    assert rm101_od["hk_status"] == "OD"

    # 4. POS transfer_to_room=True tanpa room_no wajib gagal 422; gagal transfer tidak menyisakan baris POS yatim
    pos_before = isolated_conn.execute("SELECT COUNT(*) FROM pos_transactions").fetchone()[0]
    with pytest.raises(ValidationError):
        create_pos_transaction(
            isolated_conn,
            {
                "tx_date": "2026-11-23",
                "department": "d'Bistro",
                "art_no": "1621",
                "description": "Tanpa Kamar",
                "qty": 1,
                "amount": 50000,
                "room_no": "",
                "transfer_to_room": True,
            },
        )
    with pytest.raises(ConflictError):
        create_pos_transaction(
            isolated_conn,
            {
                "tx_date": "2026-11-23",
                "department": "d'Bistro",
                "art_no": "1621",
                "description": "Kamar Kosong",
                "qty": 1,
                "amount": 50000,
                "room_no": "103",
                "transfer_to_room": True,
            },
        )
    assert isolated_conn.execute("SELECT COUNT(*) FROM pos_transactions").fetchone()[0] == pos_before

    # 5. Transfer POS qty=3 amount=100000 tidak boleh kehilangan 0.01 dan Night Audit tidak boleh double-count!
    create_pos_transaction(
        isolated_conn,
        {
            "tx_date": "2026-11-23",
            "department": "d'Bistro",
            "art_no": "1621",
            "description": "Paket 3 Porsi",
            "qty": 3,
            "amount": 100000,
            "room_no": "101",
            "transfer_to_room": True,
            "taxable": False,
        },
    )
    folio = get_folio_detail(isolated_conn, ci["folio_no"])
    pos_line = next(ln for ln in folio["lines"] if ln["reference_no"].startswith("POS-"))
    assert pos_line["amount"] == 100000.0
    assert folio["folio"]["balance"] == 705000.0  # 500k + 50k SC + 55k PB1 + 100k POS

    # Tambahkan 1 transaksi POS sebelumnya di bulan yang sama agar MTD > Today teruji nyata tanpa Output File.txt
    create_pos_transaction(
        isolated_conn,
        {
            "tx_date": "2026-11-20",
            "department": "d'Bistro",
            "art_no": "1621",
            "description": "Penjualan Awal Bulan",
            "qty": 1,
            "amount": 250000,
        },
    )
    audit = run_night_audit_rollup(isolated_conn, audit_date="2026-11-23")
    assert audit["snapshot"]["nett_revenue_today"] == 600000.0  # 500k room + 100k POS (NOL double-counting)
    assert audit["snapshot"]["rooms_occupied"] == 1
    assert audit["snapshot"]["adr"] == 500000.0
    assert audit["snapshot"]["nett_revenue_mtd"] > audit["snapshot"]["nett_revenue_today"]

    # 6. bootstrap(force=True) harus mempertahankan tambahan stok receiving Linux
    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "force_data")
    bootstrap_from_windows_vhp(settings, force=False)
    c2 = connect_db(settings.db_path)
    try:
        seed_minimal_local_pms_master(c2)
        orig_qty = c2.execute("SELECT stock_qty FROM inv_articles WHERE art_no = '2200001'").fetchone()["stock_qty"]
        create_inventory_receiving(
            c2,
            {
                "receive_date": "2026-11-23",
                "supplier_name": "ADI SUKSES ABADI (VIT)",
                "doc_no": "P_FORCE_KEEP",
                "art_no": "2200001",
                "description": "Air Mineral 330 Ml",
                "unit": "Btl",
                "main_group": "FOOD",
                "unit_price": 1500,
                "qty": 50,
            },
        )
    finally:
        c2.close()
    bootstrap_from_windows_vhp(settings, force=True)
    c3 = connect_db(settings.db_path)
    try:
        after_force_qty = c3.execute("SELECT stock_qty FROM inv_articles WHERE art_no = '2200001'").fetchone()["stock_qty"]
        assert round(after_force_qty - orig_qty, 2) == 50.0
    finally:
        c3.close()
