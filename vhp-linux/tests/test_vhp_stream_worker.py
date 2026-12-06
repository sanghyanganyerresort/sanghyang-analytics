"""Tes unit offline untuk parser pembatalan rf=11/rf=52 dan worker headless VHP Cloud."""

from __future__ import annotations

import importlib.util
import io
import json
import urllib.error
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from vhp_linux.cloud_client import (
    _parse_nitehist_rf11,
    _parse_nitehist_rf52,
    is_blocked_write_risk_proc,
    is_valid_readonly_proc_name,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKER_PATH = REPO_ROOT / "scripts" / "ops" / "vhp-cloud-sync-worker.py"


def _load_worker_module() -> Any:
    spec = importlib.util.spec_from_file_location("vhp_cloud_sync_worker", WORKER_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_parse_nitehist_rf11_real_cancellation_lines() -> None:
    rows = [
        {"line-nr": 1, "line": "##header"},
        {"line-nr": 2, "line": "Restaurant Cancellation Journal"},
        {"line-nr": 3, "line": "##end-header"},
        {"line-nr": 4, "line": "3 d'Bar Karaoke & DBC"},
        {"line-nr": 5, "line": "RmNo   Table    BillNo ArtNo  Qty Description                    Balance Cancel Reason             Time  No"},
        {"line-nr": 6, "line": "-----------------------------------------------------------------------------------------------------------"},
        {"line-nr": 7, "line": "         47     66,032  6852   -1 TP CHIVAS REGAL 12 YO    -3,520,000.00 GANTI PAKET CR 12        22:51 111"},
        {"line-nr": 8, "line": "4 Sunset Grill"},
        {"line-nr": 9, "line": "         55     82,781  4517   -1 LYCHEE MOJITO               -30,000.00                          21:53 560"},
        {"line-nr": 10, "line": "##end-of-file"},
    ]
    parsed = _parse_nitehist_rf11(rows, "2026-11-05", {3: "d'Bar Karaoke & DBC", 4: "Sunset Grill"})
    assert parsed["count"] == 2
    assert parsed["unmatched_count"] == 0
    assert parsed["items"][0]["bill_no"] == "66032"
    assert parsed["items"][0]["art_no"] == "6852"
    assert parsed["items"][0]["qty"] == -1
    assert parsed["items"][0]["amount"] == -3520000.0
    assert parsed["items"][1]["department"] == "Sunset Grill"
    assert parsed["items"][1]["amount"] == -30000.0


def test_parse_nitehist_rf52_real_fo_cancellation_lines() -> None:
    rows = [
        {"line-nr": 1, "line": "##header"},
        {"line-nr": 2, "line": "Transaction Cancel Journal"},
        {"line-nr": 3, "line": "##end-header"},
        {"line-nr": 4, "line": "0 Front Office"},
        {"line-nr": 5, "line": "RmNo      BillNo ArtNo  Qty Description                    Balance Cancel Reason             Time ID"},
        {"line-nr": 6, "line": "----------------------------------------------------------------------------------------------------"},
        {"line-nr": 7, "line": "    79,170   116   -1 No Show Fee/CORRECTION     -346,831.00 tamu datang, late c in   08:50 26"},
        {"line-nr": 8, "line": "101  79,172   100   -1 Lodging (Room Revenue)     -344,831.00                          09:10 12"},
        {"line-nr": 9, "line": "##end-of-file"},
    ]
    parsed = _parse_nitehist_rf52(rows, "2026-11-13", {0: "Front Office"})
    assert parsed["count"] == 2
    assert parsed["unmatched_count"] == 0
    assert parsed["items"][0]["bill_no"] == "79170"
    assert parsed["items"][0]["art_no"] == "116"
    assert parsed["items"][0]["amount"] == -346831.0
    assert parsed["items"][1]["room_no"] == "101"
    assert parsed["items"][1]["bill_no"] == "79172"
    assert parsed["items"][1]["amount"] == -344831.0

    # Hari tanpa pembatalan menampilkan banner "***** No Cancel-Bookings found *****" yang wajib diabaikan bersih (0 unmatched).
    empty_cancel_rows = [
        {"line-nr": 1, "line": "##header"},
        {"line-nr": 2, "line": "##end-header"},
        {"line-nr": 3, "line": "***** No Cancel-Bookings found *****"},
        {"line-nr": 4, "line": "##end-of-file"},
    ]
    assert _parse_nitehist_rf11(empty_cancel_rows, "2026-12-03", {})["unmatched_count"] == 0
    assert _parse_nitehist_rf52(empty_cancel_rows, "2026-12-03", {})["unmatched_count"] == 0


def test_worker_split_month_chunks_and_pii_sanitization() -> None:
    worker = _load_worker_module()
    assert worker.split_month_chunks("2026-11-01", "2026-12-05") == [
        ("2026-11-01", "2026-11-30"),
        ("2026-12-01", "2026-12-05"),
    ]
    assert worker.split_month_chunks("2026-11-10", "2026-11-20") == [("2026-11-10", "2026-11-20")]
    with pytest.raises(ValueError):
        worker.split_month_chunks("2026-12-05", "2026-11-01")

    sanitized_occ = worker._sanitize_occupancy(
        {
            "business_date": "2026-12-06",
            "guest_names": ["SENSITIVE PII"],
            "reservations": [{"guest_name": "SENSITIVE PII", "phone": "+628123"}],
            "summary": {
                "total_rooms_registered": 80,
                "sleeping_rooms": 69,
                "room_categories": 11,
                "active_reservations": 77,
                "in_house": 30,
                "reserved_future": 47,
            },
            "categories": [{"zikatnr": 1, "code": "DLX", "description": "Deluxe", "max_rooms": 20}],
        }
    )
    assert sanitized_occ["pii_masked"] is True
    assert "SENSITIVE PII" not in json.dumps(sanitized_occ)


def test_worker_http_does_not_retry_401_or_409() -> None:
    worker = _load_worker_module()
    calls = 0

    class FakeOpener:
        def open(self, req: Any, timeout: int = 60) -> Any:
            nonlocal calls
            calls += 1
            raise urllib.error.HTTPError(
                req.full_url,
                409,
                "Conflict",
                {},
                io.BytesIO(b'{"ok":false,"error":"OCC Conflict"}'),
            )

    with patch.object(worker, "_build_url_opener", return_value=FakeOpener()):
        code, body = worker._http_json_request(
            url="http://127.0.0.1:3001/api/ingest/vhp-cloud",
            method="POST",
            bearer_secret="secret-test-value",
            payload={"hello": "world"},
            retries=3,
        )
    assert code == 409
    assert body["ok"] is False
    assert calls == 1, "HTTP 409 OCC Conflict tidak boleh di-retry otomatis"


def test_readonly_guard_blocks_all_write_procedures() -> None:
    for blocked in (
        "read-checklistbl.p",
        "read-onlinetaxbl.p",
        "read-bill-line1bl.p",
        "read-mc1-btn-exitbl.p",
        "read-countersbl.p",
        "read-akt-custbl.p",
    ):
        assert is_blocked_write_risk_proc(blocked) is True
    assert is_valid_readonly_proc_name("write-billbl.p") is False
    assert is_valid_readonly_proc_name("update-glbl.p") is False
    assert is_valid_readonly_proc_name("read-nitehistbl.p") is True


def test_worker_retries_transient_cloud_upstream_error_only() -> None:
    from vhp_linux.cloud_client import CloudUpstreamError
    from vhp_linux.services import ForbiddenError

    worker = _load_worker_module()
    attempts = 0

    def flaky_call() -> dict[str, Any]:
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            raise CloudUpstreamError(
                "Batch baca-saja gagal (OPENEDGE_DIRECT_ERROR): NoAvailableSessionsException: "
                "SessionPool : NoAvailableSessions[Could not connect to the AppServer: General Error: No route to host. (7203)]"
            )
        return {"ok": True}

    with patch.object(worker.time, "sleep"):
        res = worker._call_with_cloud_retry("occupancy", flaky_call, retries=3)
    assert res == {"ok": True}
    assert attempts == 3

    # ForbiddenError / pelanggaran allowlist atau sandi salah tidak boleh di-retry.
    forbidden_calls = 0

    def forbidden_call() -> dict[str, Any]:
        nonlocal forbidden_calls
        forbidden_calls += 1
        raise ForbiddenError("Sandi operator VHP tidak cocok.")

    with patch.object(worker.time, "sleep"), pytest.raises(ForbiddenError):
        worker._call_with_cloud_retry("occupancy", forbidden_call, retries=3)
    assert forbidden_calls == 1

    # CloudUpstreamError non-transien (bukan kegagalan jaringan/sesi) gagal cepat tanpa retry.
    non_transient_calls = 0

    def non_transient_call() -> dict[str, Any]:
        nonlocal non_transient_calls
        non_transient_calls += 1
        raise CloudUpstreamError("Prosedur mengembalikan kesalahan skema temp-table permanen.")

    with patch.object(worker.time, "sleep"), pytest.raises(CloudUpstreamError):
        worker._call_with_cloud_retry("fo-turnover", non_transient_call, retries=3)
    assert non_transient_calls == 1


def test_worker_smart_pulse_requires_all_audit_streams_final() -> None:
    worker = _load_worker_module()
    requested = ["fo-turnover", "pos-journal", "fo-journal", "receiving", "occupancy"]

    # Hanya fo-turnover yang cocok (pos-journal & fo-journal tertinggal) -> WAJIB full chunk, bukan pulse
    partial_status = {
        "ok": True,
        "streams": {
            "fo-turnover": {"status": "ok", "periodEnd": "2026-12-04", "summary": {"revenue_open_day": False}},
            "pos-journal": {"status": "ok", "periodEnd": "2026-12-03", "summary": {}},
            "fo-journal": {"status": "ok", "periodEnd": "2026-12-04", "summary": {}},
        },
    }
    assert worker._should_use_smart_pulse(partial_status, "2026-12-04", requested) is False

    # fo-turnover masih open-day -> WAJIB full chunk ulang
    open_day_status = {
        "ok": True,
        "streams": {
            "fo-turnover": {"status": "ok", "periodEnd": "2026-12-04", "summary": {"revenue_open_day": True}},
            "pos-journal": {"status": "ok", "periodEnd": "2026-12-04", "summary": {}},
            "fo-journal": {"status": "ok", "periodEnd": "2026-12-04", "summary": {}},
        },
    }
    assert worker._should_use_smart_pulse(open_day_status, "2026-12-04", requested) is False

    # Seluruh 3 stream Night Audit sudah ok & tutup hari sampai resolved_to -> pulse ringan diizinkan
    complete_status = {
        "ok": True,
        "streams": {
            "fo-turnover": {"status": "ok", "periodEnd": "2026-12-04", "summary": {"revenue_open_day": False}},
            "pos-journal": {"status": "ok", "periodEnd": "2026-12-04", "summary": {}},
            "fo-journal": {"status": "ok", "periodEnd": "2026-12-04", "summary": {}},
        },
    }
    assert worker._should_use_smart_pulse(complete_status, "2026-12-04", requested) is True


def test_worker_preserves_fractional_qty_and_computes_receiving_unit_price() -> None:
    worker = _load_worker_module()

    pos = worker._sanitize_pos_journal(
        {
            "date_from": "2026-12-01",
            "date_to": "2026-12-04",
            "items": [
                {"tx_date": "2026-12-04", "dept_no": 4, "department": "Sunset Grill", "art_no": "101", "qty": 0.5, "description": "IKAN BAKAR KG", "amount": 75000},
                {"tx_date": "2026-12-04", "dept_no": 4, "department": "Sunset Grill", "art_no": "102", "qty": 2, "description": "ES KELAPA", "amount": 60000},
            ],
            "cancellations": [
                {"tx_date": "2026-12-04", "dept_no": 4, "department": "Sunset Grill", "art_no": "101", "qty": -0.5, "description": "IKAN BAKAR KG", "amount": -75000},
            ],
        }
    )
    assert pos["items"][0]["qty"] == 0.5
    assert pos["items"][1]["qty"] == 2
    assert isinstance(pos["items"][1]["qty"], int)
    assert pos["cancellations"][0]["qty"] == -0.5

    fo = worker._sanitize_fo_journal(
        {
            "date_from": "2026-12-01",
            "date_to": "2026-12-04",
            "items": [
                {"tx_date": "2026-12-04", "dept_no": 0, "department": "Front Office", "art_no": "100", "qty": 1.5, "description": "Half-day Extension", "amount": 450000},
            ],
            "cancellations": [],
        }
    )
    assert fo["items"][0]["qty"] == 1.5

    rcv = worker._sanitize_receiving(
        {
            "date_from": "2026-12-01",
            "date_to": "2026-12-04",
            "items": [
                {"receive_date": "2026-12-04", "art_no": "1100005", "description": "Ayam Fillet", "unit": "Kg", "unit_price": None, "qty": 10, "value": 500000, "supplier_name": "CASH ANYER"},
                {"receive_date": "2026-12-04", "art_no": "1100006", "description": "Beras", "unit": "Kg", "unit_price": 15000, "qty": 20, "value": 300000, "supplier_name": "CASH ANYER"},
            ],
        }
    )
    assert rcv["items"][0]["unit_price"] == 50000.0
    assert rcv["items"][1]["unit_price"] == 15000.0


def test_reconcile_fo_journal_with_umsatz_recovers_backdated_bill_line_room_and_bill_no() -> None:
    from vhp_linux.cloud_client import _reconcile_fo_journal_with_umsatz

    items = [
        {
            "tx_date": "2026-11-02",
            "dept_no": 0,
            "department": "Front Office",
            "room_no": "115",
            "bill_no": "78969",
            "art_no": "100",
            "qty": 1,
            "description": "Lodging (Room Revenue)",
            "amount": 1048000.0,
            "tx_time": "07:59",
            "operator_id": "$$",
        },
        {
            "tx_date": "2026-11-02",
            "dept_no": 0,
            "department": "Front Office",
            "room_no": "101",
            "bill_no": "78973",
            "art_no": "100",
            "qty": 21,
            "description": "Lodging (Room Revenue)",
            "amount": 7426815.0,
            "tx_time": "07:59",
            "operator_id": "$$",
        },
        # Transfer antar-bill (*bill;dd/mm/yy) wajib diabaikan saat membandingkan dengan umsatz.
        {
            "tx_date": "2026-11-02",
            "dept_no": 0,
            "department": "Front Office",
            "room_no": "102",
            "bill_no": "78974",
            "art_no": "100",
            "qty": 0,
            "description": "*78973; 02/11/26 RmNo 1",
            "amount": 500000.0,
            "tx_time": "10:00",
            "operator_id": "26",
        },
        {
            "tx_date": "2026-11-03",
            "dept_no": 0,
            "department": "Front Office",
            "room_no": "101",
            "bill_no": "78969",
            "art_no": "100",
            "qty": 10,
            "description": "Lodging (Room Revenue)",
            "amount": 5477014.0,
            "tx_time": "07:10",
            "operator_id": "$$",
        },
    ]
    cancellations: list[dict[str, Any]] = []

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, params in calls:
            if proc == "read-umsatzbl.p":
                if params["datum"] == "2026-11-02" and params["artNo"] == 100:
                    out[key] = {"t-umsatz": [{"datum": "2026-11-02", "departement": 0, "artnr": 100, "anzahl": 21, "betrag": 7774815.0}]}
                elif params["datum"] == "2026-11-03" and params["artNo"] == 100:
                    out[key] = {"t-umsatz": [{"datum": "2026-11-03", "departement": 0, "artnr": 100, "anzahl": 10, "betrag": 5477014.0}]}
                else:
                    out[key] = {"t-umsatz": []}
            elif proc == "read-bill-linebl.p":
                if params["rechNo"] == 78969:
                    out[key] = {
                        "t-bill-line": [
                            {
                                "bill-datum": "2026-11-02",
                                "sysdate": "2026-11-02",
                                "zinr": "115",
                                "rechnr": 78969,
                                "artnr": 100,
                                "anzahl": 1,
                                "bezeich": "Lodging (Room Revenue)",
                                "betrag": 1048000.0,
                                "departement": 0,
                            },
                            {
                                "bill-datum": "2026-11-02",
                                "sysdate": "2026-11-04",
                                "zinr": "101",
                                "rechnr": 78969,
                                "artnr": 100,
                                "anzahl": -1,
                                "bezeich": "Lodging (Room Revenue)",
                                "betrag": -700000.0,
                                "departement": 0,
                            },
                        ]
                    }
                else:
                    out[key] = {"t-bill-line": []}
            else:
                raise AssertionError(f"Prosedur tidak terduga: {proc}")
        return out

    with patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch):
        adjustments = _reconcile_fo_journal_with_umsatz(
            None,
            None,
            dates=["2026-11-02", "2026-11-03"],
            items=items,
            cancellations=cancellations,
            dept_map={0: "Front Office"},
        )

    assert len(adjustments) == 1
    adj = adjustments[0]
    assert adj["tx_date"] == "2026-11-02"
    assert adj["dept_no"] == 0
    assert adj["department"] == "Front Office"
    assert adj["art_no"] == "100"
    assert adj["qty"] == -1
    assert adj["amount"] == -700000.0
    assert adj["description"] == "Lodging (Room Revenue)"
    assert adj["room_no"] == "101", "Wajib memulihkan room_no asli dari read-bill-linebl.p"
    assert adj["bill_no"] == "78969", "Wajib memulihkan bill_no asli agar segmen tamu ikut terisi"


def test_reconcile_fo_journal_with_umsatz_falls_back_when_no_backdated_bill_line() -> None:
    from vhp_linux.cloud_client import _reconcile_fo_journal_with_umsatz

    items = [
        {
            "tx_date": "2026-11-02",
            "dept_no": 0,
            "department": "Front Office",
            "room_no": "101",
            "bill_no": "78973",
            "art_no": "100",
            "qty": 1,
            "description": "Lodging (Room Revenue)",
            "amount": 1000000.0,
            "tx_time": "07:59",
            "operator_id": "$$",
        },
    ]

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, _params in calls:
            if proc == "read-umsatzbl.p":
                out[key] = {"t-umsatz": [{"datum": "2026-11-02", "departement": 0, "artnr": 100, "anzahl": 1, "betrag": 800000.0}]}
            elif proc == "read-bill-linebl.p":
                out[key] = {"t-bill-line": []}
        return out

    with patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch):
        adjustments = _reconcile_fo_journal_with_umsatz(
            None,
            None,
            dates=["2026-11-02"],
            items=items,
            cancellations=[],
            dept_map={0: "Front Office"},
        )

    assert len(adjustments) == 1
    assert adjustments[0]["amount"] == -200000.0
    assert adjustments[0]["room_no"] == ""


def test_enrich_fo_segments_prefers_reservation_segment_over_bill_segment() -> None:
    from vhp_linux.cloud_client import _enrich_fo_segments

    rows = [
        {"dept_no": 0, "art_no": "100", "bill_no": "79191", "description": "Lodging (Room Revenue)"},
        {"dept_no": 0, "art_no": "100", "bill_no": "78967", "description": "Lodging (Room Revenue)"},
        {"dept_no": 0, "art_no": "114", "bill_no": "79999", "description": "Non-stay bill"},
    ]

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, params in calls:
            if proc == "read-segmentbl.p":
                out[key] = {
                    "t-segment": [
                        {"segmentcode": 2, "bezeich": "WALK IN"},
                        {"segmentcode": 3, "bezeich": "FIT-TA"},
                        {"segmentcode": 6, "bezeich": "FIT-CORP"},
                        {"segmentcode": 7, "bezeich": "GIT-CORP"},
                    ]
                }
            elif proc == "read-billbl.p":
                if params["billNo"] == 79191:
                    out[key] = {"t-bill": [{"rechnr": 79191, "resnr": 58590, "segmentcode": 6}]}
                elif params["billNo"] == 78967:
                    out[key] = {"t-bill": [{"rechnr": 78967, "resnr": 58576, "segmentcode": 3}]}
                elif params["billNo"] == 79999:
                    out[key] = {"t-bill": [{"rechnr": 79999, "resnr": 0, "segmentcode": 2}]}
            elif proc == "read-reservationbl.p":
                if params["rsvNo"] == 58590:
                    out[key] = {"t-reservation": [{"resnr": 58590, "segmentcode": 7}]}
                elif params["rsvNo"] == 58576:
                    out[key] = {"t-reservation": [{"resnr": 58576, "segmentcode": 2}]}
            else:
                raise AssertionError(f"Prosedur tidak terduga: {proc}")
        return out

    with patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch):
        count = _enrich_fo_segments(None, None, rows)

    assert count == 3
    assert rows[0]["segment"] == "GIT-CORP", "Wajib memakai reservation.segmentcode bukan bill.segmentcode basi"
    assert rows[1]["segment"] == "WALK IN", "Wajib memakai reservation.segmentcode untuk bill 78967"
    assert rows[2]["segment"] == "WALK IN", "Bill tanpa resnr (0) jatuh ke bill.segmentcode"


def test_worker_previous_month_reconciliation_has_no_book_closing_lock() -> None:
    worker = _load_worker_module()

    assert worker._previous_month_window("2027-01-15") == ("2026-12-01", "2026-12-31")
    assert worker._previous_month_window("2026-03-05") == ("2026-02-01", "2026-02-28")

    # Tidak ada kunci tutup buku hari ke-5: pada 15 Januari 2027 (atau 6 Des 2026) bulan lalu tetap diperiksa
    # bila penyesuaian di VHP terjadi setelah bulan lewat (asal >= 2026-11-01 agar Jan-Okt ekspor lama utuh).
    assert (
        worker._should_reconcile_prev_month(
            status_body={"ok": True, "streams": {"receiving": {"periodEnd": "2027-01-14", "summary": {}}}},
            resolved_to="2027-01-14",
            requested_streams=["fo-turnover", "pos-journal", "fo-journal", "receiving", "occupancy"],
            now_utc=worker.datetime(2027, 1, 15, 8, 0, tzinfo=worker.UTC),
        )
        is True
    )
    assert (
        worker._should_reconcile_prev_month(
            status_body={"ok": True, "streams": {"receiving": {"periodEnd": "2026-12-05", "summary": {}}}},
            resolved_to="2026-12-05",
            requested_streams=["fo-turnover", "receiving", "occupancy"],
            now_utc=worker.datetime(2026, 12, 6, 9, 0, tzinfo=worker.UTC),
        )
        is True
    )

    # Bulan sebelum 2026-11-01 (ekspor manual Jan-Okt 2026) tidak pernah disentuh sinkronisasi otomatis.
    assert (
        worker._should_reconcile_prev_month(
            status_body={"ok": True, "streams": {"receiving": {"periodEnd": "2026-11-15", "summary": {}}}},
            resolved_to="2026-11-15",
            requested_streams=["fo-turnover", "receiving", "occupancy"],
            now_utc=worker.datetime(2026, 11, 16, 8, 0, tzinfo=worker.UTC),
        )
        is False
    )

    # Bila bulan lalu baru saja diperiksa < 6 jam lalu -> tidak perlu ditarik ulang tiap 15 menit.
    assert (
        worker._should_reconcile_prev_month(
            status_body={
                "ok": True,
                "streams": {
                    "receiving": {
                        "periodEnd": "2027-01-14",
                        "summary": {
                            "last_backfill": {
                                "period_start": "2026-12-01",
                                "period_end": "2026-12-31",
                                "synced_at": "2027-01-15T06:00:00.000Z",
                            }
                        },
                    }
                },
            },
            resolved_to="2027-01-14",
            requested_streams=["fo-turnover", "receiving", "occupancy"],
            now_utc=worker.datetime(2027, 1, 15, 8, 0, tzinfo=worker.UTC),
        )
        is False
    )

    # Setelah >= 6 jam pada 15 Januari -> pemeriksaan ulang berjalan lagi agar revisi VHP Desember langsung masuk.
    assert (
        worker._should_reconcile_prev_month(
            status_body={
                "ok": True,
                "streams": {
                    "receiving": {
                        "periodEnd": "2027-01-14",
                        "summary": {
                            "last_backfill": {
                                "period_start": "2026-12-01",
                                "period_end": "2026-12-31",
                                "synced_at": "2027-01-15T01:00:00.000Z",
                            }
                        },
                    }
                },
            },
            resolved_to="2027-01-14",
            requested_streams=["fo-turnover", "receiving", "occupancy"],
            now_utc=worker.datetime(2027, 1, 15, 8, 0, tzinfo=worker.UTC),
        )
        is True
    )

    # Fingerprint fo-turnover peka terhadap koreksi sekecil Rp 1 pada departemen mana pun tanpa memaparkan nominal.
    fo_a = {
        "report_date": "2026-12-31",
        "grand_total_turnover": {"mtd_gross": 1000000000.0, "mtd_net": 826446281.0},
        "departments_turnover": [
            {"dept_no": 4, "mtd_gross": 150000000.0, "mtd_net": 123966942.0},
            {"dept_no": 0, "mtd_gross": 350000000.0, "mtd_net": 289256198.0},
        ],
    }
    fo_b = {
        "report_date": "2026-12-31",
        "grand_total_turnover": {"mtd_gross": 1000000001.0, "mtd_net": 826446282.0},
        "departments_turnover": [
            {"dept_no": 0, "mtd_gross": 350000001.0, "mtd_net": 289256199.0},
            {"dept_no": 4, "mtd_gross": 150000000.0, "mtd_net": 123966942.0},
        ],
    }
    fp_a = worker._compute_fo_turnover_fingerprint(fo_a)
    fp_b = worker._compute_fo_turnover_fingerprint(fo_b)
    assert fp_a == "ca115592048e7e92334c9d441f28d381175fff7fe41886d7081a8b104865d1e1"
    assert len(fp_a) == 64
    assert fp_a != fp_b
    assert "1000000000" not in fp_a


def test_worker_jan15_detects_december_vhp_adjustment_and_triggers_full_reconcile(monkeypatch: pytest.MonkeyPatch) -> None:
    """Simulasi 15 Jan 2027: revisi fo-turnover Des 2026 di VHP memicu full reconcile 4 stream tanpa kunci tutup buku."""
    worker = _load_worker_module()

    class _DummyConn:
        def close(self) -> None:
            pass

    monkeypatch.setattr(worker, "load_settings", lambda: type("S", (), {"db_path": ":memory:", "env_file": None})())
    monkeypatch.setattr(worker, "_ensure_metadata_catalog", lambda _s: None)
    monkeypatch.setattr(worker, "connect_db", lambda _p: _DummyConn())
    monkeypatch.setattr(worker, "_utc_now", lambda: worker.datetime(2027, 1, 15, 8, 0, tzinfo=worker.UTC))
    monkeypatch.setattr(
        worker,
        "_resolve_default_window",
        lambda _c, _s, _df, _dt, cloud_retries=3: ("2027-01-15", "2027-01-01", "2027-01-14"),
    )

    fo_dec_old = {
        "report_date": "2026-12-31",
        "grand_total_turnover": {"day_net": 1000, "day_gross": 1210, "mtd_net": 800_000_000, "mtd_gross": 968_000_000},
        "departments_turnover": [
            {"dept_no": 0, "name": "Front Office", "day_net": 1000, "day_gross": 1210, "mtd_net": 800_000_000, "mtd_gross": 968_000_000},
        ],
    }
    fo_dec_revised = {
        "report_date": "2026-12-31",
        "grand_total_turnover": {"day_net": 1000, "day_gross": 1210, "mtd_net": 805_000_000, "mtd_gross": 974_050_000},
        "departments_turnover": [
            {"dept_no": 0, "name": "Front Office", "day_net": 1000, "day_gross": 1210, "mtd_net": 805_000_000, "mtd_gross": 974_050_000},
        ],
    }
    old_fp = worker._compute_fo_turnover_fingerprint(fo_dec_old)

    posted_payloads: list[dict[str, object]] = []

    def _fake_http(*, url: str, method: str, bearer_secret: str, payload: dict[str, object] | None = None, **_kw: object) -> tuple[int, dict[str, object]]:
        if method == "GET":
            return 200, {
                "ok": True,
                "version": 12,
                "streams": {
                    "fo-turnover": {
                        "status": "ok",
                        "periodEnd": "2027-01-14",
                        "summary": {
                            "revenue_open_day": False,
                            "last_backfill": {
                                "period_start": "2026-12-01",
                                "period_end": "2026-12-31",
                                "synced_at": "2027-01-14T10:00:00.000Z",
                                "fo_fingerprint": old_fp,
                            },
                        },
                    },
                    "pos-journal": {"status": "ok", "periodEnd": "2027-01-14", "summary": {}},
                    "fo-journal": {"status": "ok", "periodEnd": "2027-01-14", "summary": {}},
                    "receiving": {"status": "ok", "periodEnd": "2027-01-14", "summary": {}},
                },
            }
        assert payload is not None
        posted_payloads.append(payload)
        return 200, {"ok": True, "version": 12 + len(posted_payloads)}

    monkeypatch.setattr(worker, "_http_json_request", _fake_http)
    monkeypatch.setattr(worker, "fetch_cloud_fo_turnover", lambda _c, _s, report_date: fo_dec_revised)
    monkeypatch.setattr(
        worker,
        "fetch_cloud_pos_journal",
        lambda _c, _s, **kw: {"date_from": kw["date_from"], "date_to": kw["date_to"], "items": [], "cancellations": []},
    )
    monkeypatch.setattr(
        worker,
        "fetch_cloud_fo_journal",
        lambda _c, _s, **kw: {"date_from": kw["date_from"], "date_to": kw["date_to"], "items": [], "cancellations": []},
    )
    monkeypatch.setattr(
        worker,
        "fetch_cloud_receiving_gl",
        lambda _c, _s, **kw: {"date_from": kw["date_from"], "date_to": kw["date_to"], "summary": {"reconciled": True}, "items": []},
    )
    monkeypatch.setattr(
        worker,
        "fetch_cloud_occupancy_snapshot",
        lambda _c, _s, **_kw: {
            "pii_masked": True,
            "business_date": "2027-01-15",
            "summary": {"total_rooms_registered": 80, "sleeping_rooms": 61, "room_categories": 8, "active_reservations": 10, "in_house": 5, "reserved_future": 5},
        },
    )

    monkeypatch.setenv("VHP_INGEST_SECRET", "test-secret-123456")
    args = worker.build_arg_parser().parse_args(
        ["--smart-incremental", "--target-url", "https://example.test/api/ingest/vhp-cloud"]
    )
    results = worker.run_sync_cycle(args)
    assert len(results) == 2
    assert results[0]["mode"] == "smart_pulse"
    assert results[1]["mode"] == "prev_month_full_reconcile"
    assert results[1]["period_start"] == "2026-12-01"
    assert results[1]["period_end"] == "2026-12-31"
    assert set(results[1]["streams"]) == {"fo_turnover", "pos_journal", "fo_journal", "receiving"}
    assert posted_payloads[1]["expected_version"] == 13


def test_worker_jan15_unchanged_december_fo_uses_lightweight_receiving_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """Bila fo-turnover Des 2026 sama persis dengan sidik jari tersimpan, hanya receiving ringan yang dipanggil."""
    worker = _load_worker_module()

    class _DummyConn:
        def close(self) -> None:
            pass

    monkeypatch.setattr(worker, "load_settings", lambda: type("S", (), {"db_path": ":memory:", "env_file": None})())
    monkeypatch.setattr(worker, "_ensure_metadata_catalog", lambda _s: None)
    monkeypatch.setattr(worker, "connect_db", lambda _p: _DummyConn())
    monkeypatch.setattr(worker, "_utc_now", lambda: worker.datetime(2027, 1, 15, 8, 0, tzinfo=worker.UTC))
    monkeypatch.setattr(
        worker,
        "_resolve_default_window",
        lambda _c, _s, _df, _dt, cloud_retries=3: ("2027-01-15", "2027-01-01", "2027-01-14"),
    )

    fo_dec = {
        "report_date": "2026-12-31",
        "grand_total_turnover": {"day_net": 1000, "day_gross": 1210, "mtd_net": 800_000_000, "mtd_gross": 968_000_000},
        "departments_turnover": [
            {"dept_no": 0, "name": "Front Office", "day_net": 1000, "day_gross": 1210, "mtd_net": 800_000_000, "mtd_gross": 968_000_000},
        ],
    }
    same_fp = worker._compute_fo_turnover_fingerprint(fo_dec)
    pos_called = {"count": 0}

    def _fake_http(*, url: str, method: str, bearer_secret: str, payload: dict[str, object] | None = None, **_kw: object) -> tuple[int, dict[str, object]]:
        if method == "GET":
            return 200, {
                "ok": True,
                "version": 20,
                "streams": {
                    "fo-turnover": {
                        "status": "ok",
                        "periodEnd": "2027-01-14",
                        "summary": {
                            "revenue_open_day": False,
                            "last_backfill": {
                                "period_start": "2026-12-01",
                                "period_end": "2026-12-31",
                                "synced_at": "2027-01-14T10:00:00.000Z",
                                "fo_fingerprint": same_fp,
                            },
                        },
                    },
                    "pos-journal": {"status": "ok", "periodEnd": "2027-01-14", "summary": {}},
                    "fo-journal": {"status": "ok", "periodEnd": "2027-01-14", "summary": {}},
                    "receiving": {"status": "ok", "periodEnd": "2027-01-14", "summary": {}},
                },
            }
        return 200, {"ok": True, "version": 21}

    monkeypatch.setattr(worker, "_http_json_request", _fake_http)
    monkeypatch.setattr(worker, "fetch_cloud_fo_turnover", lambda _c, _s, report_date: fo_dec)
    monkeypatch.setattr(
        worker,
        "fetch_cloud_pos_journal",
        lambda *_a, **_kw: pos_called.__setitem__("count", pos_called["count"] + 1) or {},
    )
    monkeypatch.setattr(
        worker,
        "fetch_cloud_receiving_gl",
        lambda _c, _s, **kw: {"date_from": kw["date_from"], "date_to": kw["date_to"], "summary": {"reconciled": True}, "items": []},
    )
    monkeypatch.setattr(
        worker,
        "fetch_cloud_occupancy_snapshot",
        lambda _c, _s, **_kw: {
            "pii_masked": True,
            "business_date": "2027-01-15",
            "summary": {"total_rooms_registered": 80, "sleeping_rooms": 61, "room_categories": 8, "active_reservations": 10, "in_house": 5, "reserved_future": 5},
        },
    )

    monkeypatch.setenv("VHP_INGEST_SECRET", "test-secret-123456")
    args = worker.build_arg_parser().parse_args(
        ["--smart-incremental", "--target-url", "https://example.test/api/ingest/vhp-cloud"]
    )
    results = worker.run_sync_cycle(args)
    assert len(results) == 2
    assert results[1]["mode"] == "prev_month_receiving_reconcile"
    assert results[1]["streams"] == ["receiving"]
    assert pos_called["count"] == 0, "pos-journal tidak boleh ditarik saat fo-turnover bulan lalu tidak berubah"


def test_worker_stdout_summary_never_leaks_raw_rupiah_revenue(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ringkasan stdout worker (terlihat di log GitHub Actions repo publik) tidak boleh mencetak nominal omset rupiah."""
    worker = _load_worker_module()

    class _DummyConn:
        def close(self) -> None:
            pass

    monkeypatch.setattr(worker, "load_settings", lambda: type("S", (), {"db_path": ":memory:", "env_file": None})())
    monkeypatch.setattr(worker, "_ensure_metadata_catalog", lambda _s: None)
    monkeypatch.setattr(worker, "connect_db", lambda _p: _DummyConn())
    monkeypatch.setattr(
        worker,
        "_resolve_default_window",
        lambda _c, _s, _df, _dt, cloud_retries=3: ("2026-12-06", "2026-12-01", "2026-12-05"),
    )
    monkeypatch.setattr(
        worker,
        "fetch_cloud_fo_turnover",
        lambda _c, _s, report_date: {
            "report_date": report_date,
            "grand_total_turnover": {"day_net": 9_000_000, "day_gross": 10_890_000, "mtd_net": 180_000_000, "mtd_gross": 217_800_000},
            "departments_turnover": [
                {"dept_no": 0, "name": "Front Office", "day_net": 9_000_000, "day_gross": 10_890_000, "mtd_net": 180_000_000, "mtd_gross": 217_800_000},
            ],
        },
    )

    args = worker.build_arg_parser().parse_args(["--streams", "fo-turnover", "--dry-run"])
    results = worker.run_sync_cycle(args)
    assert len(results) == 1
    row = results[0]
    assert "fo_mtd_gross" not in row, "fo_mtd_gross (omset rupiah) dilarang dicetak ke log publik"
    assert "fo_day_gross" not in row, "fo_day_gross (omset rupiah) dilarang dicetak ke log publik"
    assert row["fo_departments"] == 1
