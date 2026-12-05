"""Pengujian ekstraktor rekayasa balik (REA) terhadap artefak asli Windows e1-VHP."""

from __future__ import annotations

from pathlib import Path

import pytest
from conftest import require_windows_vhp_source
from vhp_linux.rea.legacy_importers import (
    mask_guest_name,
    parse_config_profiles,
    parse_dmy_short,
    parse_drr_workbook,
    parse_pos_journal,
    parse_receiving_list,
    scan_lnl_templates,
)
from vhp_linux.rea.openedge_d1 import extract_openedge_schema
from vhp_linux.rea.vhplib_graph import analyze_vhplib

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]


def test_openedge_d1_extracts_exact_schema_and_zero_user_records():
    require_windows_vhp_source(WORKSPACE_ROOT, "localDB/vhp.d1")
    schema = extract_openedge_schema(WORKSPACE_ROOT / "localDB" / "vhp.d1")

    assert schema.user_table_count == 354
    assert schema.system_table_count == 118
    assert schema.total_field_count >= 6800
    assert schema.total_index_count >= 1200
    assert schema.user_record_count == 0

    table_names = {t.table_name for t in schema.tables if not t.is_system}
    for expected in ("reservation", "res-line", "zimmer", "zimkateg", "guest", "bill", "bill-line", "artikel", "l-op", "l-lieferant", "htparam"):
        assert expected in table_names

    rel_triples = {(r.source_table, r.target_table, r.join_column) for r in schema.relations}
    assert ("res-line", "reservation", "resnr") in rel_triples
    assert ("res-line", "zimmer", "zinr") in rel_triples
    assert ("bill-line", "bill", "rechnr") in rel_triples
    assert ("l-op", "l-lieferant", "lief-nr") in rel_triples


def test_openedge_d1_rejects_missing_or_corrupt_file(tmp_path: Path):
    with pytest.raises(FileNotFoundError):
        extract_openedge_schema(tmp_path / "missing.d1")

    bad_file = tmp_path / "corrupt.d1"
    bad_file.write_bytes(b"not-a-valid-4k-block")
    with pytest.raises(ValueError):
        extract_openedge_schema(bad_file)


def test_vhplib_analyzer_maps_libraries_and_ui_to_bl_edges():
    require_windows_vhp_source(WORKSPACE_ROOT, "vhplib/vhpui.pl", "vhplib/BL/vhpbl.pl")
    vlib = analyze_vhplib(WORKSPACE_ROOT / "vhplib", max_r_scan=80)

    assert len(vlib.pl_libraries) == 31
    assert vlib.ui_r_count >= 1000
    assert vlib.bl_r_count >= 2000
    assert vlib.p_source_count == 4
    assert any(e.layer_edge == "UI->BL" for e in vlib.ui_to_bl_edges)

    lib_by_name = {lib.name: lib for lib in vlib.pl_libraries}
    for required in ("vhpui.pl", "vhpFO1ui.pl", "vhpPOSui.pl", "vhpINVui.pl", "vhpbl.pl", "pmsimgUI.pl"):
        assert required in lib_by_name
    # TOC eksak .pl: vhpbl.pl berisi >4.500 prosedur BL dan pmsimgUI.pl berisi >1.200 aset BMP
    assert lib_by_name["vhpbl.pl"].member_count >= 4500
    assert lib_by_name["pmsimgUI.pl"].member_count >= 1200
    assert "Golf" in lib_by_name["vhpGOui.pl"].domain
    assert "General Cashier" in lib_by_name["vhpGCui.pl"].domain
    assert "Purchasing" in lib_by_name["vhpPCui.pl"].domain
    assert "Guest Book" in lib_by_name["vhpGBui.pl"].domain
    assert "Tablet" in lib_by_name["vhpTBui.pl"].domain


def test_pos_journal_reconciles_100_percent_with_grand_total():
    require_windows_vhp_source(WORKSPACE_ROOT, "Output File.txt")
    pos = parse_pos_journal(WORKSPACE_ROOT / "Output File.txt")

    assert len(pos.rows) == 5153
    assert pos.total_qty == 7869
    assert pos.reported_grand_qty == 7869
    assert pos.total_amount == 82330000.0
    assert pos.reported_grand_amount == 82330000.0
    assert pos.reconciled is True
    assert pos.hotel_phone == "+62254600888"
    assert len(pos.departments) == 7
    assert len(pos.observed_rooms) == 44


def test_receiving_list_reconciles_100_percent_with_grand_total():
    require_windows_vhp_source(WORKSPACE_ROOT, "vhpprint.txt")
    rec = parse_receiving_list(WORKSPACE_ROOT / "vhpprint.txt")

    assert len(rec.rows) == 602
    assert rec.total_qty == 12204.13
    assert rec.reported_grand_qty == 12204.13
    assert rec.total_value == 191297762.0
    assert rec.reported_grand_value == 191297762.0
    assert rec.reconciled is True
    assert len(rec.suppliers) == 14


def test_drr_template_workbook_extracts_sanghyang_master_schema(tmp_path: Path):
    require_windows_vhp_source(WORKSPACE_ROOT, "fo-excel/DRR-SHY.xls")
    drr = parse_drr_workbook(WORKSPACE_ROOT / "fo-excel" / "DRR-SHY.xls")

    assert drr.report_date == "$to-date"
    assert drr.gross_revenue_today == 0.0
    assert len(drr.room_categories) == 7
    assert len(drr.segments) == 14
    assert len({s[0] for s in drr.segments}) == 14
    assert len(drr.payment_articles) == 37
    assert {"Summary", "MACRO", "Detail", "F&B", "Boat Rental"} == {ln.sheet for ln in drr.lines}
    room_type_lines = [ln for ln in drr.lines if ln.sheet == "Summary" and ln.section == "ROOM TYPE" and ln.code]
    assert len(room_type_lines) == 7

    with pytest.raises(FileNotFoundError):
        parse_drr_workbook(tmp_path / "missing.xls")


def test_config_profiles_and_lnl_catalog():
    require_windows_vhp_source(WORKSPACE_ROOT, "config/vhpLIVE.pf", "LNL")
    profiles = parse_config_profiles(WORKSPACE_ROOT)
    names = {p["name"] for p in profiles}
    assert "vhpLIVE.pf" in names
    assert "vhpSANGHYANG.pf" in names
    assert "vhp10.pfl" in names
    assert "vhp10.ini" in names
    assert "AppSettings.xml" in names

    lnls = scan_lnl_templates(WORKSPACE_ROOT)
    assert len(lnls) >= 200


def test_helper_edge_cases():
    assert parse_dmy_short("31/08/26") == "2026-08-31"
    assert parse_dmy_short("15/01/95") == "1995-01-15"
    assert parse_dmy_short("31/08/2026") == "2026-08-31"
    with pytest.raises(ValueError):
        parse_dmy_short("invalid-date")

    assert mask_guest_name("") == ""
    assert mask_guest_name("A") == "*"
    assert mask_guest_name("Budi Santoso") == "B*** S*****"
