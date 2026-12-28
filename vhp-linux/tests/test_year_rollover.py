"""Tes unit rollover lintas tahun (S1: 2027-01-01, S2: 2027-01-05 pra-Close Year, S3: pasca-Close Year).

Menguji deteksi adaptif `_resolve_gl_fiscal_years`, `fetch_cloud_report_archive`,
`fetch_cloud_pnl_snapshot`, dan normalisasi worker `_sanitize_report_archive` 100% baca-saja.
"""

from __future__ import annotations

import importlib.util
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

from vhp_linux import cloud_client
from vhp_linux.cloud_client import (
    _parse_rcv_to_gl_lines,
    _resolve_gl_fiscal_years,
    fetch_cloud_pnl_snapshot,
    fetch_cloud_receiving_gl,
    fetch_cloud_report_archive,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKER_PATH = REPO_ROOT / "scripts" / "ops" / "vhp-cloud-sync-worker.py"


def _load_worker_module() -> Any:
    spec = importlib.util.spec_from_file_location("vhp_cloud_sync_worker_rollover", WORKER_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _make_full_year_coa(
    *,
    actual_months_rev: list[float],
    actual_months_exp: list[float],
    actual_months_cash: list[float],
    last_yr_rev: list[float],
    last_yr_exp: list[float],
    last_yr_cash: list[float],
) -> list[dict[str, Any]]:
    return [
        {
            "fibukonto": "11001001",
            "bezeich": "Cash On Hand",
            "fs-type": 1,
            "deptnr": 0,
            "actual": actual_months_cash,
            "last-yr": last_yr_cash,
        },
        {
            "fibukonto": "40011001",
            "bezeich": "Room Revenue",
            "fs-type": 7,
            "deptnr": 11,
            "actual": actual_months_rev,
            "last-yr": last_yr_rev,
        },
        {
            "fibukonto": "41021001",
            "bezeich": "F&B Revenue",
            "fs-type": 7,
            "deptnr": 21,
            "actual": [v * 0.5 for v in actual_months_rev],
            "last-yr": [v * 0.5 for v in last_yr_rev],
        },
        {
            "fibukonto": "51021001",
            "bezeich": "F&B COGS",
            "fs-type": 8,
            "deptnr": 21,
            "actual": actual_months_exp,
            "last-yr": last_yr_exp,
        },
        {
            "fibukonto": "60111001",
            "bezeich": "FO Salaries",
            "fs-type": 9,
            "deptnr": 11,
            "actual": actual_months_exp,
            "last-yr": last_yr_exp,
        },
        {
            "fibukonto": "70165001",
            "bezeich": "A&G Expense",
            "fs-type": 9,
            "deptnr": 65,
            "actual": actual_months_exp,
            "last-yr": last_yr_exp,
        },
    ]


def test_resolve_gl_fiscal_years_handles_s1_s2_and_s3_post_close_year() -> None:
    zero12 = [0.0] * 12
    full12_rev = [-200_000_000.0] * 12
    full12_exp = [50_000_000.0] * 12
    full12_cash = [300_000_000.0] * 12

    # S1: 2027-01-01, htparam 597 = 2026-11-30, actual masih berisi Jan..Nov 2026
    coa_s1 = _make_full_year_coa(
        actual_months_rev=[-200_000_000.0] * 11 + [0.0],
        actual_months_exp=[50_000_000.0] * 11 + [0.0],
        actual_months_cash=[300_000_000.0] * 11 + [0.0],
        last_yr_rev=[-150_000_000.0] * 12,
        last_yr_exp=[40_000_000.0] * 12,
        last_yr_cash=[250_000_000.0] * 12,
    )
    assert _resolve_gl_fiscal_years(coa_s1, "2026-11-30", "2027-01-01") == (2026, 2025, False)

    # S2: 2027-01-05 sebelum Close Year, meski Close Month Des 2026 sudah selesai (htp597 = 2026-12-31, actual[0..11] non-nol)
    coa_s2 = _make_full_year_coa(
        actual_months_rev=full12_rev,
        actual_months_exp=full12_exp,
        actual_months_cash=full12_cash,
        last_yr_rev=[-150_000_000.0] * 12,
        last_yr_exp=[40_000_000.0] * 12,
        last_yr_cash=[250_000_000.0] * 12,
    )
    assert _resolve_gl_fiscal_years(coa_s2, "2026-12-31", "2027-01-05") == (2026, 2025, False)

    # S3a: Pasca Close Year pada 2027-01-10 (htp597 = 2026-12-31, actual[0..11] = 0, last-yr[0..11] = 2026 penuh)
    coa_s3a = _make_full_year_coa(
        actual_months_rev=zero12,
        actual_months_exp=zero12,
        actual_months_cash=zero12,
        last_yr_rev=full12_rev,
        last_yr_exp=full12_exp,
        last_yr_cash=full12_cash,
    )
    assert _resolve_gl_fiscal_years(coa_s3a, "2026-12-31", "2027-01-10") == (2027, 2026, True)

    # S3b: Pasca Close Year + Jan 2027 tutup buku sementara htparam 597 tertinggal di 2026-12-31
    coa_s3b = _make_full_year_coa(
        actual_months_rev=[-210_000_000.0] + [0.0] * 11,
        actual_months_exp=[55_000_000.0] + [0.0] * 11,
        actual_months_cash=[320_000_000.0] + [0.0] * 11,
        last_yr_rev=full12_rev,
        last_yr_exp=full12_exp,
        last_yr_cash=full12_cash,
    )
    assert _resolve_gl_fiscal_years(coa_s3b, "2026-12-31", "2027-02-05") == (2027, 2026, True)

    # S3c: acct_close_date kosong tetapi last-yr terisi & actual nol pada 2027-01-10
    assert _resolve_gl_fiscal_years(coa_s3a, None, "2027-01-10") == (2027, 2026, True)

    # S3d: Mei 2027 dengan htparam 597 tertinggal di 2026-12-31, Jan..Apr 2027 sudah tutup buku (actual[0..3]!=0, actual[4..11]=0)
    coa_may_2027_stagnant = _make_full_year_coa(
        actual_months_rev=[-210_000_000.0] * 4 + [0.0] * 8,
        actual_months_exp=[55_000_000.0] * 4 + [0.0] * 8,
        actual_months_cash=[320_000_000.0] * 4 + [0.0] * 8,
        last_yr_rev=full12_rev,
        last_yr_exp=full12_exp,
        last_yr_cash=full12_cash,
    )
    assert _resolve_gl_fiscal_years(coa_may_2027_stagnant, "2026-12-31", "2027-05-15") == (2027, 2026, True)

    # Pra-Close Year ekstrem di Mei 2027: actual[0..11] masih penuh (actual[11] != 0) -> tetap (2026, 2025, False)
    assert _resolve_gl_fiscal_years(coa_s2, "2026-12-31", "2027-05-15") == (2026, 2025, False)

    # Close Year dini pada akhir Desember 2026 (bdate=2026-12-31, htparam 597=2026-12-31, actual all 0, last-yr penuh)
    assert _resolve_gl_fiscal_years(coa_s3a, "2026-12-31", "2026-12-31") == (2027, 2026, True)

    # Normal akhir Desember 2026 sebelum Close Year (actual[0..11] != 0) -> tetap (2026, 2025, False)
    assert _resolve_gl_fiscal_years(coa_s2, "2026-12-31", "2026-12-31") == (2026, 2025, False)


def test_fetch_cloud_report_archive_rollover_s1_s2_s3_open_bills_lookback_and_jnr_isolation() -> None:
    safe_settings = SimpleNamespace(cloud_readonly=True)
    zero12 = [0.0] * 12
    full12_rev = [-180_000_000.0] * 12
    full12_exp = [45_000_000.0] * 12
    full12_cash = [100_000_000.0 + i * 10_000_000.0 for i in range(12)]  # Dec 2026 = 210_000_000

    captured_open_bills_datum1: list[str] = []

    def _run_archive(bdate: str, htp597: str, coa: list[dict[str, Any]], date_from: str, date_to: str) -> dict[str, Any]:
        captured_open_bills_datum1.clear()

        def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
            out: dict[str, Any] = {}
            for key, proc, params in calls:
                if proc == "read-todaybl.p":
                    out[key] = {"to-day": bdate}
                elif proc == "read-htparambl.p":
                    out[key] = {"t-htparam": [{"paramnr": params["paramNo"], "fdate": htp597}]}
                elif proc == "dump-gl-acctbl.p":
                    out[key] = {"t-gl-acct": coa}
                elif proc == "read-gl-departbl.p":
                    out[key] = {"t-gl-depart": [{"nr": 11, "bezeich": "FRONT OFFICE"}]} if params["deptNo"] == 11 else {"t-gl-depart": []}
                elif proc == "read-gl-jouhdrbl.p":
                    # Simulasi jnr=1 yang berulang pada 2026-12-30 dan 2027-01-02 (lintas tahun!)
                    out[key] = {
                        "t-gl-jouhdr": [
                            {"jnr": 1, "datum": "2026-12-30", "jtype": 5, "refno": "GC-26-01", "bezeich": "Kasir Des 2026", "activeflag": 0},
                            {"jnr": 1, "datum": "2027-01-02", "jtype": 5, "refno": "GC-27-01", "bezeich": "Kasir Jan 2027", "activeflag": 0},
                        ]
                    }
                elif proc == "read-gl-journal1bl.p":
                    if params["date1"] == "2026-12-30":
                        out[key] = {
                            "t-gl-journal": [
                                {"fibukonto": "11001001", "debit": 111_000.0, "credit": 0.0, "activeflag": 0},
                                {"fibukonto": "40011001", "debit": 0.0, "credit": 111_000.0, "activeflag": 0},
                            ]
                        }
                    else:
                        out[key] = {
                            "t-gl-journal": [
                                {"fibukonto": "11001001", "debit": 222_000.0, "credit": 0.0, "activeflag": 0},
                                {"fibukonto": "40011001", "debit": 0.0, "credit": 222_000.0, "activeflag": 0},
                            ]
                        }
                elif proc == "read-bill1bl.p":
                    captured_open_bills_datum1.append(str(params["datum1"]))
                    out[key] = {"t-bill": [{"rechnr": 8001, "resnr": 100, "zinr": "201", "name": "Tamu NYE", "bilname": "Tamu NYE", "saldo": 1_500_000.0, "gesamtumsatz": 1_500_000.0, "datum": "2026-12-30", "flag": 0}]}
                elif proc == "read-hotelinfobl.p":
                    out[key] = {"htl-name": "SANGHYANG"}
                else:
                    out[key] = {}
            return out

        with (
            patch("vhp_linux.cloud_client._require_cloud_live_prerequisites", return_value=None),
            patch("vhp_linux.cloud_client._ensure_cloud_operator_verified", return_value={"ok": True}),
            patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch),
        ):
            return fetch_cloud_report_archive(
                None,  # type: ignore[arg-type]
                safe_settings,  # type: ignore[arg-type]
                date_from=date_from,
                date_to=date_to,
                include_daily=False,
                include_gl_bs=True,
                include_master=True,
            )

    # S1: 2027-01-01 sebelum Close Year -> datum1 open_bills mundur 90 hari (2026-10-03), jnr=1 lintas tahun tidak saling menimpa
    coa_s1 = _make_full_year_coa(
        actual_months_rev=[-180_000_000.0] * 11 + [0.0],
        actual_months_exp=[45_000_000.0] * 11 + [0.0],
        actual_months_cash=[100_000_000.0] * 11 + [0.0],
        last_yr_rev=zero12,
        last_yr_exp=zero12,
        last_yr_cash=[0.0] * 11 + [90_000_000.0],
    )
    res_s1 = _run_archive("2027-01-02", "2026-11-30", coa_s1, "2027-01-01", "2027-01-02")
    assert res_s1["fiscal_year"] == 2026
    assert captured_open_bills_datum1 == ["2026-10-04"]
    vouchers_by_date = {(v["entry_date"], v["jnr"]): v["debit"] for v in res_s1["gl_vouchers"]}
    assert vouchers_by_date == {("2026-12-30", 1): 111_000.0, ("2027-01-02", 1): 222_000.0}

    # S3: Pasca Close Year pada 2027-01-10 -> emit 2027 (actual + opening_balance=last-yr[11]) DAN 2026 (last-yr + opening_balance=None)
    coa_s3 = _make_full_year_coa(
        actual_months_rev=zero12,
        actual_months_exp=zero12,
        actual_months_cash=zero12,
        last_yr_rev=full12_rev,
        last_yr_exp=full12_exp,
        last_yr_cash=full12_cash,
    )
    res_s3 = _run_archive("2027-01-10", "2026-12-31", coa_s3, "2027-01-01", "2027-01-10")
    assert res_s3["fiscal_year"] == 2027
    assert captured_open_bills_datum1 == ["2026-10-12"]
    cash_2027 = next(a for a in res_s3["gl_bs_accounts"] if a["fiscal_year"] == 2027 and a["fibukonto"] == "11001001")
    cash_2026 = next(a for a in res_s3["gl_bs_accounts"] if a["fiscal_year"] == 2026 and a["fibukonto"] == "11001001")
    assert cash_2027["opening_balance"] == 210_000_000.0
    assert cash_2027["actual_months"] == [0.0] * 12
    assert cash_2026["opening_balance"] is None
    assert cash_2026["actual_months"] == full12_cash


def test_fetch_cloud_pnl_snapshot_post_close_year_preserves_dec_closed_gl_and_blocks_leftover_header_downgrade() -> None:
    conn = sqlite3.connect(":memory:")
    fake_settings = SimpleNamespace()
    zero12 = [0.0] * 12
    full12_rev = [-220_000_000.0] * 12
    full12_exp = [60_000_000.0] * 12
    full12_cash = [300_000_000.0] * 12

    # S3: Close Month Des 2026 + Close Year dijalankan hari yang sama sebelum worker jalan pada 2027-01-10.
    # Header sisa di gl-jouhdr untuk 2026-12 tidak boleh menurunkan 2026-12 dari closed_gl ke live_provisional!
    coa_s3 = _make_full_year_coa(
        actual_months_rev=zero12,
        actual_months_exp=zero12,
        actual_months_cash=zero12,
        last_yr_rev=full12_rev,
        last_yr_exp=full12_exp,
        last_yr_cash=full12_cash,
    )

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, params in calls:
            if proc == "read-todaybl.p":
                out[key] = {"to-day": "2027-01-10"}
            elif proc == "read-htparambl.p":
                out[key] = {"t-htparam": [{"fdate": "2026-12-31"}]}
            elif proc == "dump-gl-acctbl.p":
                out[key] = {"t-gl-acct": coa_s3}
            elif proc == "read-gl-jouhdrbl.p":
                out[key] = {
                    "t-gl-jouhdr": [
                        {"jnr": 999, "datum": "2026-12-29", "jtype": 1, "refno": "SISA-DES", "bezeich": "Sisa Des", "activeflag": 0},
                        {"jnr": 10, "datum": "2027-01-05", "jtype": 1, "refno": "FO-JAN27", "bezeich": "FO Turnover", "activeflag": 0},
                    ]
                }
            elif proc == "read-gl-journal1bl.p":
                out[key] = {
                    "t-gl-journal": [
                        {"fibukonto": "40011001", "debit": 0.0, "credit": 15_000_000.0, "activeflag": 0},
                    ]
                }
            else:
                out[key] = {}
        return out

    try:
        with (
            patch.object(cloud_client, "_require_cloud_live_prerequisites"),
            patch.object(cloud_client, "_ensure_cloud_operator_verified"),
            patch.object(cloud_client, "_call_cloud_readonly_batch", side_effect=fake_batch),
        ):
            res = fetch_cloud_pnl_snapshot(conn, fake_settings, date_from="2026-12-01", date_to="2027-01-10")  # type: ignore[arg-type]

        assert "2026-12" in res["summary"]["closed_months"]
        assert len([m for m in res["summary"]["closed_months"] if m.startswith("2026-")]) == 12
        assert "2027-01" not in res["summary"]["closed_months"]
        st = {m["period_month"]: m for m in res["month_statuses"]}
        assert st["2026-12"]["status"] == "closed_gl"
        assert st["2026-12"]["has_close_month"] is True
        assert st["2026-12"]["data_through"] == "2026-12-31"
        assert st["2027-01"]["status"] == "live_provisional"
        dec_closed_entries = [e for e in res["entries"] if e["period_month"] == "2026-12" and e["source_kind"] == "closed_gl"]
        assert len(dec_closed_entries) == 5
    finally:
        conn.close()


def test_worker_sanitize_report_archive_dynamic_fiscal_year_null_opening_and_cross_year_vouchers() -> None:
    worker = _load_worker_module()

    sanitized = worker._sanitize_report_archive(
        {
            "business_date": "2027-01-10",
            "accounting_close_date": "2026-12-31",
            "date_from": "2027-01-01",
            "date_to": "2027-01-10",
            "daily_archives": [],
            "gl_bs_accounts": [
                # Tanpa fiscal_year eksplisit -> tidak boleh hardcode 2026 saat accounting_close_date kosong & bdate 2027
                {
                    "fiscal_year": 2027,
                    "fibukonto": "11001001",
                    "account_name": "Cash",
                    "fs_type": 1,
                    "dept_no": 0,
                    "dept_name": "GENERAL",
                    "opening_balance": 210_000_000.0,
                    "actual_months": [0.0] * 12,
                },
                {
                    "fiscal_year": 2026,
                    "fibukonto": "11001001",
                    "account_name": "Cash",
                    "fs_type": 1,
                    "dept_no": 0,
                    "dept_name": "GENERAL",
                    "opening_balance": None,
                    "actual_months": [100_000_000.0] * 12,
                },
            ],
            "gl_bs_movements": [],
            "gl_vouchers": [
                {"jnr": 1, "entry_date": "2026-12-31", "jtype": 5, "refno": "GC-26", "description": "Akhir 2026", "debit": 100.0, "credit": 100.0},
                {"jnr": 1, "entry_date": "2027-01-02", "jtype": 5, "refno": "GC-27", "description": "Awal 2027", "debit": 200.0, "credit": 200.0},
            ],
            "master_snapshot": None,
        }
    )

    by_fy = {a["fiscal_year"]: a for a in sanitized["gl_bs_accounts"]}
    assert by_fy[2027]["opening_balance"] == 210_000_000.0
    assert by_fy[2026]["opening_balance"] is None
    assert len(sanitized["gl_vouchers"]) == 2
    assert [(v["entry_date"], v["jnr"]) for v in sanitized["gl_vouchers"]] == [
        ("2026-12-31", 1),
        ("2027-01-02", 1),
    ]

    # Fallback fiscal_year dinamis dari business_date saat fiscal_year & accounting_close_date kosong (bukan hardcode 2026)
    sanitized_2027_fallback = worker._sanitize_report_archive(
        {
            "business_date": "2027-02-05",
            "accounting_close_date": None,
            "date_from": "2027-02-01",
            "date_to": "2027-02-05",
            "gl_bs_accounts": [
                {"fibukonto": "11001001", "account_name": "Cash", "fs_type": 1, "actual_months": [10.0] * 12},
            ],
        }
    )
    assert sanitized_2027_fallback["gl_bs_accounts"][0]["fiscal_year"] == 2027
    assert sanitized_2027_fallback["gl_bs_accounts"][0]["opening_balance"] is None


def test_rcv_to_gl_cross_year_same_jnr_isolated_by_datum_and_legacy_int_fallback() -> None:
    headers = [
        {"jnr": 1, "datum": "2026-12-28", "jtype": 6},
        {"jnr": 1, "datum": "2027-01-02", "jtype": 6},
    ]
    lines_by_key: dict[tuple[str, int], list[dict[str, Any]]] = {
        ("2026-12-28", 1): [
            {
                "fibukonto": "15200006",
                "debit": 5_000_000.0,
                "credit": 0.0,
                "userinit": "26",
                "bemerk": "FA Des 2026 - PT ASSET JAYA;&&9;88;FA-26-01;DN-26;",
            },
            {
                "fibukonto": "21000101",
                "debit": 0.0,
                "credit": 5_000_000.0,
                "userinit": "26",
                "bemerk": "AP Offset Des",
            },
        ],
        ("2027-01-02", 1): [
            {
                "fibukonto": "11400101",
                "debit": 1_200_000.0,
                "credit": 0.0,
                "userinit": "26",
                "bemerk": "Fresh Milk UHT;PT SUKANDA;&&3;01;54;P270102001;I270102001;",
            },
            {
                "fibukonto": "21000101",
                "debit": 0.0,
                "credit": 1_200_000.0,
                "userinit": "26",
                "bemerk": "AP Offset Jan",
            },
        ],
    }
    inv_map = {
        "fresh milk uht": {
            "art_no": "1100105",
            "description": "Fresh Milk UHT",
            "unit": "Pcs",
            "main_group": "FOOD",
            "last_price": 20_000.0,
        }
    }
    parsed = _parse_rcv_to_gl_lines(
        headers,
        lines_by_key,
        inv_map,
        {54: "PT SUKANDA DJAYA"},
        {"15200006": "Equipment & Machinery"},
    )
    assert parsed["reconciled"] is True
    assert parsed["line_count"] == 2
    assert [(it["receive_date"], it["art_no"], it["value"]) for it in parsed["items"]] == [
        ("2026-12-28", "FA-15200006", 5_000_000.0),
        ("2027-01-02", "1100105", 1_200_000.0),
    ]

    # Fallback aman untuk pemanggil lama berindeks dict[int, ...]
    parsed_legacy = _parse_rcv_to_gl_lines(
        [{"jnr": 7, "datum": "2026-12-28", "jtype": 6}],
        {7: lines_by_key[("2027-01-02", 1)]},
        inv_map,
        {54: "PT SUKANDA DJAYA"},
        {},
    )
    assert parsed_legacy["line_count"] == 1
    assert parsed_legacy["items"][0]["art_no"] == "1100105"

    # End-to-end fetch_cloud_receiving_gl dengan jnr=1 pada 2026-12-28 (Fixed Asset) vs 2027-01-02 (Inventory)
    conn = sqlite3.connect(":memory:")
    fake_settings = SimpleNamespace(cloud_userinit="26")

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, params in calls:
            if proc == "read-todaybl.p":
                out[key] = {"to-day": "2027-01-03"}
            elif proc == "read-gl-jouhdrbl.p":
                out[key] = {"t-gl-jouhdr": headers}
            elif proc == "read-l-lieferant1bl.p":
                out[key] = {"t-l-lieferant": [{"lief-nr": 54, "firma": "PT SUKANDA DJAYA"}]}
            elif proc == "read-l-artikelbl.p":
                out[key] = {
                    "t-l-artikel": [
                        {"artnr": 1100105, "bezeich": "Fresh Milk UHT", "masseinheit": "Pcs", "endkum": 1, "ek-aktuell": 20000.0}
                    ]
                }
            elif proc == "read-l-hauptgrpbl.p":
                out[key] = {"t-l-hauptgrp": [{"endkum": 1, "bezeich": "FOOD"}]} if params["grpNo"] == 1 else {"t-l-hauptgrp": []}
            elif proc == "stock-inlistbl.p":
                out[key] = {"stockin-list": []}
            elif proc == "read-gl-journal1bl.p":
                out[key] = {"t-gl-journal": lines_by_key[(str(params["date1"]), int(params["int1"]))]}
            elif proc == "read-gl-acctbl.p":
                out[key] = {"t-gl-acct": [{"fibukonto": "15200006", "bezeich": "Equipment & Machinery"}]}
            else:
                out[key] = {}
        return out

    try:
        with (
            patch.object(cloud_client, "_require_cloud_live_prerequisites"),
            patch.object(cloud_client, "_ensure_cloud_operator_verified", return_value={"operator_verified": {"userinit": "26"}}),
            patch.object(cloud_client, "_call_cloud_readonly_batch", side_effect=fake_batch),
        ):
            res = fetch_cloud_receiving_gl(conn, fake_settings, date_from="2026-12-28", date_to="2027-01-02")  # type: ignore[arg-type]
        by_date = {it["receive_date"]: it for it in res["items"]}
        assert sorted((it["receive_date"], it["art_no"], it["value"]) for it in res["items"]) == [
            ("2026-12-28", "FA-15200006", 5_000_000.0),
            ("2027-01-02", "1100105", 1_200_000.0),
        ]
        assert by_date["2026-12-28"]["description"] == "Equipment & Machinery (Asset #88)"
    finally:
        conn.close()


def test_fetch_cloud_pnl_snapshot_excludes_2025_and_handles_early_dec_close_year_and_may_2027_stagnant() -> None:
    zero12 = [0.0] * 12
    full12_rev = [-200_000_000.0] * 12
    full12_exp = [50_000_000.0] * 12
    full12_cash = [300_000_000.0] * 12

    def _run_pnl(bdate: str, htp597: str, coa: list[dict[str, Any]], date_from: str, date_to: str) -> dict[str, Any]:
        conn = sqlite3.connect(":memory:")
        fake_settings = SimpleNamespace()

        def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
            out: dict[str, Any] = {}
            for key, proc, _params in calls:
                if proc == "read-todaybl.p":
                    out[key] = {"to-day": bdate}
                elif proc == "read-htparambl.p":
                    out[key] = {"t-htparam": [{"fdate": htp597}]}
                elif proc == "dump-gl-acctbl.p":
                    out[key] = {"t-gl-acct": coa}
                elif proc == "read-gl-jouhdrbl.p":
                    out[key] = {"t-gl-jouhdr": []}
                else:
                    out[key] = {}
            return out

        try:
            with (
                patch.object(cloud_client, "_require_cloud_live_prerequisites"),
                patch.object(cloud_client, "_ensure_cloud_operator_verified"),
                patch.object(cloud_client, "_call_cloud_readonly_batch", side_effect=fake_batch),
            ):
                return fetch_cloud_pnl_snapshot(conn, fake_settings, date_from=date_from, date_to=date_to)  # type: ignore[arg-type]
        finally:
            conn.close()

    # (a) Desember 2026 normal: last-yr berisi 2025 -> WAJIB 0 baris tahun 2025 (epoch VHP_PNL_MIN_FISCAL_YEAR = 2026)
    coa_dec_2026 = _make_full_year_coa(
        actual_months_rev=[-200_000_000.0] * 11 + [0.0],
        actual_months_exp=[50_000_000.0] * 11 + [0.0],
        actual_months_cash=[300_000_000.0] * 11 + [0.0],
        last_yr_rev=[-150_000_000.0] * 12,
        last_yr_exp=[40_000_000.0] * 12,
        last_yr_cash=[250_000_000.0] * 12,
    )
    res_a = _run_pnl("2026-12-28", "2026-11-30", coa_dec_2026, "2026-12-01", "2026-12-28")
    assert not any(e["period_month"].startswith("2025-") for e in res_a["entries"])
    assert not any(m.startswith("2025-") for m in res_a["summary"]["closed_months"])
    assert len([m for m in res_a["summary"]["closed_months"] if m.startswith("2026-")]) == 11

    # (b) Close Year dini pada 31 Des 2026: actual all 0, last-yr memuat 2026 penuh -> 12 bulan 2026 terekstrak, 0 baris 2025
    coa_early_cy = _make_full_year_coa(
        actual_months_rev=zero12,
        actual_months_exp=zero12,
        actual_months_cash=zero12,
        last_yr_rev=full12_rev,
        last_yr_exp=full12_exp,
        last_yr_cash=full12_cash,
    )
    res_b = _run_pnl("2026-12-31", "2026-12-31", coa_early_cy, "2026-12-01", "2026-12-31")
    assert not any(e["period_month"].startswith("2025-") for e in res_b["entries"])
    assert len([m for m in res_b["summary"]["closed_months"] if m.startswith("2026-")]) == 12
    assert "2026-12" in res_b["summary"]["closed_months"]

    # (c) Mei 2027 dengan htparam 597 tertinggal di 2026-12-31: 12 bulan 2026 (last-yr) + Jan..Apr 2027 (actual) terekstrak
    coa_may_2027 = _make_full_year_coa(
        actual_months_rev=[-210_000_000.0] * 4 + [0.0] * 8,
        actual_months_exp=[55_000_000.0] * 4 + [0.0] * 8,
        actual_months_cash=[320_000_000.0] * 4 + [0.0] * 8,
        last_yr_rev=full12_rev,
        last_yr_exp=full12_exp,
        last_yr_cash=full12_cash,
    )
    res_c = _run_pnl("2027-05-15", "2026-12-31", coa_may_2027, "2027-05-01", "2027-05-15")
    assert len([m for m in res_c["summary"]["closed_months"] if m.startswith("2026-")]) == 12
    assert [m for m in res_c["summary"]["closed_months"] if m.startswith("2027-")] == [
        "2027-01",
        "2027-02",
        "2027-03",
        "2027-04",
    ]
    assert res_c["closing_dates"]["accounting_close"] == "2027-04-30"
