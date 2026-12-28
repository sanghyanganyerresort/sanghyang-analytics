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
                    "report-archive": {"status": "ok", "periodEnd": "2027-01-14", "summary": {}},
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
    monkeypatch.setattr(
        worker,
        "fetch_cloud_pnl_snapshot",
        lambda _c, _s, **_kw: {
            "pii_masked": True,
            "business_date": "2027-01-15",
            "closing_dates": {},
            "month_statuses": [],
            "entries": [],
            "summary": {"closed_months": [], "unclosed_months": [], "total_entries": 0},
        },
    )
    monkeypatch.setattr(
        worker,
        "fetch_cloud_report_archive",
        lambda _c, _s, **kw: {
            "private_archive_only": True,
            "business_date": "2027-01-15",
            "accounting_close_date": "2026-12-31",
            "date_from": kw["date_from"],
            "date_to": kw["date_to"],
            "daily_archives": [{"report_date": kw["date_to"], "nitehist_reports": {}, "out_of_order": [], "resplan_rows": []}],
            "gl_bs_accounts": [],
            "gl_bs_movements": [],
            "gl_vouchers": [],
            "master_snapshot": None,
        },
    )

    monkeypatch.setenv("VHP_INGEST_SECRET", "test-secret-123456")
    args = worker.build_arg_parser().parse_args(
        ["--smart-incremental", "--target-url", "https://example.test/api/ingest/vhp-cloud"]
    )
    results = worker.run_sync_cycle(args)
    assert len(results) == 4
    assert results[0]["mode"] == "smart_pulse"
    assert "pnl" in results[0]["streams"]
    assert results[1]["mode"] == "report_archive_rolling"
    assert results[1]["period_start"] == "2027-01-12"
    assert results[1]["period_end"] == "2027-01-14"
    assert results[2]["mode"] == "report_archive_gl_master"
    assert results[3]["mode"] == "prev_month_full_reconcile"
    assert results[3]["period_start"] == "2026-12-01"
    assert results[3]["period_end"] == "2026-12-31"
    assert set(results[3]["streams"]) == {"fo_turnover", "pos_journal", "fo_journal", "receiving"}
    assert posted_payloads[1]["expected_version"] == 13
    assert posted_payloads[2]["expected_version"] == 14
    assert posted_payloads[3]["expected_version"] == 15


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
                    "report-archive": {"status": "ok", "periodEnd": "2027-01-14", "summary": {}},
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
    monkeypatch.setattr(
        worker,
        "fetch_cloud_pnl_snapshot",
        lambda _c, _s, **_kw: {
            "pii_masked": True,
            "business_date": "2027-01-15",
            "closing_dates": {},
            "month_statuses": [],
            "entries": [],
            "summary": {"closed_months": [], "unclosed_months": [], "total_entries": 0},
        },
    )
    monkeypatch.setattr(
        worker,
        "fetch_cloud_report_archive",
        lambda _c, _s, **kw: {
            "private_archive_only": True,
            "business_date": "2027-01-15",
            "accounting_close_date": "2026-12-31",
            "date_from": kw["date_from"],
            "date_to": kw["date_to"],
            "daily_archives": [],
            "gl_bs_accounts": [],
            "gl_bs_movements": [],
            "gl_vouchers": [],
            "master_snapshot": None,
        },
    )

    monkeypatch.setenv("VHP_INGEST_SECRET", "test-secret-123456")
    args = worker.build_arg_parser().parse_args(
        ["--smart-incremental", "--target-url", "https://example.test/api/ingest/vhp-cloud"]
    )
    results = worker.run_sync_cycle(args)
    assert len(results) == 4
    assert results[1]["mode"] == "report_archive_rolling"
    assert results[2]["mode"] == "report_archive_gl_master"
    assert results[3]["mode"] == "prev_month_receiving_reconcile"
    assert results[3]["streams"] == ["receiving"]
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


def test_parse_stock_inlist_lines_filters_totals_transfers_and_fails_fast_on_masked_price() -> None:
    from vhp_linux.cloud_client import CloudUpstreamError, _parse_stock_inlist_lines

    inv_by_artnr = {
        1100005: {"art_no": "1100005", "description": "Ayam Fillet", "unit": "Kg", "main_group": "Food"},
        4453001: {"art_no": "4453001", "description": "Lampu LED", "unit": "Pcs", "main_group": "Engineering"},
    }
    rows = [
        {"iMark": 0, "dDate": "2026-12-03", "iSt": 1, "iArticle": 1100005, "sDesc": "Ayam Fillet", "dQuantity": 12.5, "sAmount": "606,250.00", "sDocument": "I261203001", "sDelNote": "DN-1", "sSupplier": "CASH ANYER", "sNote": "", "ID": "569"},
        # Retur negatif wajib dipertahankan apa adanya
        {"iMark": 0, "dDate": "2026-12-04", "iSt": 1, "iArticle": 1100005, "sDesc": "Ayam Fillet", "dQuantity": -2.0, "sAmount": "-97,000.00", "sDocument": "I261204002", "sDelNote": "RET-1", "sSupplier": "CASH ANYER", "sNote": "", "ID": "569"},
        # Mutasi antar-gudang (Transfer) wajib diabaikan
        {"iMark": 0, "dDate": "2026-12-04", "iSt": 2, "iArticle": 4453001, "sDesc": "Lampu LED", "dQuantity": 5, "sAmount": "250,000.00", "sDocument": "T261204001", "sDelNote": "", "sSupplier": "", "sNote": "Transfer", "ID": "569"},
        # Baris ringkasan T O T A L / iMark != 0 wajib diabaikan
        {"iMark": 1, "dDate": "2026-12-04", "iSt": 1, "iArticle": 0, "sDesc": "T O T A L", "dQuantity": 10.5, "sAmount": "509,250.00", "sDocument": "", "sDelNote": "", "sSupplier": "", "sNote": "", "ID": ""},
        # Tanggal di luar jendela [date_from, date_to] wajib disaring
        {"iMark": 0, "dDate": "2026-11-30", "iSt": 1, "iArticle": 4453001, "sDesc": "Lampu LED", "dQuantity": 1, "sAmount": "50,000.00", "sDocument": "I261130001", "sDelNote": "", "sSupplier": "KENARI", "sNote": "", "ID": "569"},
    ]
    parsed = _parse_stock_inlist_lines(rows, inv_by_artnr, date_from="2026-12-01", date_to="2026-12-07")
    assert parsed["line_count"] == 2
    assert parsed["skipped_transfers"] == 1
    assert parsed["total_value"] == 509250.0
    assert parsed["items"][0]["qty"] == 12.5
    assert parsed["items"][0]["unit"] == "Kg"
    assert parsed["items"][0]["qty_is_physical"] is True
    assert parsed["items"][1]["qty"] == -2.0
    assert parsed["items"][1]["value"] == -97000.0

    # Zero Fallback: jika sAmount disamarkan "***" atau kosong pada qty > 0 -> gagal cepat CloudUpstreamError
    with pytest.raises(CloudUpstreamError):
        _parse_stock_inlist_lines(
            [{"iMark": 0, "dDate": "2026-12-03", "iSt": 1, "iArticle": 1100005, "sDesc": "Ayam Fillet", "dQuantity": 4, "sAmount": "********", "sDocument": "I1", "sSupplier": "CASH"}],
            inv_by_artnr,
        )
    with pytest.raises(CloudUpstreamError):
        _parse_stock_inlist_lines(
            [{"iMark": 0, "dDate": "2026-12-03", "iSt": 1, "iArticle": 1100005, "sDesc": "Ayam Fillet", "dQuantity": 4, "sAmount": "", "sDocument": "I1", "sSupplier": "CASH"}],
            inv_by_artnr,
        )


def test_merge_receiving_gl_and_live_handles_live_hybrid_full_gl_and_fixed_assets() -> None:
    from vhp_linux.cloud_client import _merge_receiving_gl_and_live

    live_rows = [
        {"receive_date": "2026-12-02", "art_no": "1100005", "description": "Ayam", "unit": "Kg", "unit_price": 50000.0, "qty": 4.0, "value": 200000.0, "doc_no": "I261202001", "supplier_name": "CASH", "rcv_kind": "INVENTORY", "qty_is_physical": True},
        # Dua pengiriman identik pada hari sama (multiset 1:1)
        {"receive_date": "2026-12-02", "art_no": "1100005", "description": "Ayam", "unit": "Kg", "unit_price": 50000.0, "qty": 4.0, "value": 200000.0, "doc_no": "I261202002", "supplier_name": "CASH", "rcv_kind": "INVENTORY", "qty_is_physical": True},
        {"receive_date": "2026-12-05", "art_no": "4453001", "description": "Lampu", "unit": "Pcs", "unit_price": 25000.0, "qty": 10.0, "value": 250000.0, "doc_no": "I261205001", "supplier_name": "KENARI", "rcv_kind": "INVENTORY", "qty_is_physical": True},
    ]

    # 1. RCV To GL = 0 baris inventory (hanya FIXED_ASSET atau kosong) -> seluruh live_stock_in tetap tampil + FIXED_ASSET terjaga
    gl_fa_only = {
        "items": [{"receive_date": "2026-12-02", "art_no": "FA-152", "description": "AC Split", "unit": "UNIT", "unit_price": 4000000.0, "qty": 1.0, "value": 4000000.0, "doc_no": "FA1", "supplier_name": "TOKO AC", "rcv_kind": "FIXED_ASSET"}],
        "journal_count": 1,
        "matched_inventory": 0,
        "matched_fixed_asset": 1,
        "total_debit": 4000000.0,
        "total_credit": 4000000.0,
        "reconciled": True,
    }
    m_live = _merge_receiving_gl_and_live(gl_fa_only, {"items": live_rows}, live_queried=True)
    assert m_live["receiving_source"] == "live_stock_in"
    assert m_live["gl_posted"] is False
    assert m_live["live_inventory_rows"] == 3
    assert m_live["gl_inventory_rows"] == 0
    assert m_live["matched_fixed_asset"] == 1
    assert m_live["qty_is_physical"] is True
    assert m_live["full_period_covered"] is True

    # 2. RCV To GL terposting sampai 2 Des (hybrid): 2 Des otoritatif GL diperkaya qty 4.0 + 4.0 (termasuk art_no leading-zero),
    # 5 Des tetap diambil dari live stock-in.
    gl_partial = {
        "items": [
            {"receive_date": "2026-12-02", "art_no": "001100005", "description": "Ayam", "unit": "Kg", "unit_price": 200000.0, "qty": 1.0, "value": 200000.0, "doc_no": "I261202001", "supplier_name": "CASH", "gl_jnr": 7001, "rcv_kind": "INVENTORY"},
            {"receive_date": "2026-12-02", "art_no": "001100005", "description": "Ayam", "unit": "Kg", "unit_price": 200000.0, "qty": 1.0, "value": 200000.0, "doc_no": "I261202002", "supplier_name": "CASH", "gl_jnr": 7001, "rcv_kind": "INVENTORY"},
        ],
        "journal_count": 1,
        "matched_inventory": 2,
        "matched_fixed_asset": 0,
        "total_debit": 400000.0,
        "total_credit": 400000.0,
        "reconciled": True,
    }
    m_hybrid = _merge_receiving_gl_and_live(gl_partial, {"items": live_rows}, live_queried=True)
    assert m_hybrid["receiving_source"] == "hybrid"
    assert m_hybrid["gl_posted"] is True
    assert m_hybrid["gl_max_date"] == "2026-12-02"
    assert m_hybrid["gl_inventory_rows"] == 2
    assert m_hybrid["live_inventory_rows"] == 1
    assert m_hybrid["qty_is_physical"] is True
    assert [it["qty"] for it in m_hybrid["items"]] == [4.0, 4.0, 10.0]

    # 3. RCV To GL penuh sampai 5 Des + live kosong (mis. arsip bulan lama) -> rcv_to_gl dengan qty_is_physical=False
    gl_full = {
        "items": [
            *gl_partial["items"],
            {"receive_date": "2026-12-05", "art_no": "4453001", "description": "Lampu", "unit": "Pcs", "unit_price": 250000.0, "qty": 1.0, "value": 250000.0, "doc_no": "I261205001", "supplier_name": "KENARI", "gl_jnr": 7005, "rcv_kind": "INVENTORY"},
        ],
        "journal_count": 2,
        "matched_inventory": 3,
        "matched_fixed_asset": 0,
        "total_debit": 650000.0,
        "total_credit": 650000.0,
        "reconciled": True,
    }
    m_arch = _merge_receiving_gl_and_live(gl_full, {"items": []}, live_queried=True)
    assert m_arch["receiving_source"] == "rcv_to_gl"
    assert m_arch["gl_posted"] is True
    assert m_arch["qty_is_physical"] is False
    assert m_arch["live_inventory_rows"] == 0


def test_worker_prev_month_reconcile_uses_2h_cadence_until_rcv_to_gl_posted() -> None:
    """Saat bulan lalu masih live_stock_in atau hybrid (gl_posted=False/hybrid), slot cron 3 jam langsung mengecek ulang."""
    worker = _load_worker_module()
    now = worker.datetime(2027, 1, 3, 2, 17, tzinfo=worker.UTC)  # 09:17 WIB
    three_hours_ago = (now - worker.timedelta(hours=3)).isoformat()
    requested = ["fo-turnover", "pos-journal", "fo-journal", "receiving", "occupancy"]

    def _status(gl_posted: bool, source: str) -> dict[str, Any]:
        return {
            "ok": True,
            "streams": {
                "receiving": {
                    "status": "ok",
                    "periodEnd": "2027-01-02",
                    "summary": {
                        "last_backfill": {
                            "period_start": "2026-12-01",
                            "period_end": "2026-12-31",
                            "synced_at": three_hours_ago,
                            "gl_posted": gl_posted,
                            "receiving_source": source,
                        }
                    },
                }
            },
        }

    # Masih live_stock_in (3 jam lalu) -> wajib cek ulang (interval 2 jam) agar RCV To GL langsung tertangkap
    assert worker._should_reconcile_prev_month(_status(False, "live_stock_in"), "2027-01-02", requested, now_utc=now) is True
    # Masih hybrid (sebagian GL) -> juga cek ulang tiap 2 jam sampai seluruh bulan rcv_to_gl
    assert worker._should_reconcile_prev_month(_status(True, "hybrid"), "2027-01-02", requested, now_utc=now) is True
    # Sudah penuh rcv_to_gl (3 jam lalu) -> hemat panggilan, tunggu interval 6 jam
    assert worker._should_reconcile_prev_month(_status(True, "rcv_to_gl"), "2027-01-02", requested, now_utc=now) is False


def test_sanitize_receiving_preserves_negative_qty_and_source_metadata() -> None:
    worker = _load_worker_module()
    out = worker._sanitize_receiving(
        {
            "date_from": "2026-12-01",
            "date_to": "2026-12-07",
            "items": [
                {
                    "receive_date": "2026-12-04",
                    "art_no": "1100005",
                    "description": "Ayam Fillet",
                    "unit": "Kg",
                    "unit_price": 48500.0,
                    "qty": -2.5,
                    "value": -121250.0,
                    "supplier_name": "CASH ANYER",
                    "rcv_kind": "INVENTORY",
                    "qty_is_physical": True,
                }
            ],
            "summary": {
                "journal_count": 0,
                "line_count": 1,
                "matched_inventory": 1,
                "receiving_source": "live_stock_in",
                "gl_posted": False,
                "gl_inventory_rows": 0,
                "live_inventory_rows": 1,
                "gl_max_date": None,
                "full_period_covered": True,
                "qty_is_physical": True,
            },
        }
    )
    assert out["items"][0]["qty"] == -2.5
    assert out["items"][0]["qty_is_physical"] is True
    assert out["summary"]["receiving_source"] == "live_stock_in"
    assert out["summary"]["gl_posted"] is False
    assert out["summary"]["full_period_covered"] is True
    assert out["summary"]["qty_is_physical"] is True


def test_merge_receiving_preserves_unposted_earlier_dates_same_day_docs_and_duplicate_desc_qty() -> None:
    """Regresi adversarial:
    1. Posting RCV To GL parsial/tidak berurutan (mis. hanya 5 Des) tidak boleh menghapus 1–2 Des yang belum diposting.
    2. Dokumen sore baru pada tanggal yang sudah diposting pagi (I261205002 vs GL I261205001) tetap ikut tanpa duplikasi.
    3. Deskripsi duplikat di l-artikel (art_no beda), fallback GL-*, dan selisih pembulatan <= Rp 1 tetap cocok ke qty fisik.
    """
    from vhp_linux.cloud_client import _merge_receiving_gl_and_live

    live_rows = [
        # Tanggal 1 Des & 2 Des belum diposting GL saat GL hanya memposting 5 Des
        {"receive_date": "2026-12-01", "art_no": "1100005", "description": "Ayam Fillet", "unit": "Kg", "unit_price": 50000.0, "qty": 6.0, "value": 300000.0, "doc_no": "I261201001", "supplier_name": "CASH", "rcv_kind": "INVENTORY", "qty_is_physical": True},
        # Tanggal 5 Des pagi: artikel kedua dari deskripsi duplikat l-artikel + pembulatan Rp 0.40 + artikel GL fallback
        {"receive_date": "2026-12-05", "art_no": "4453099", "description": "Lampu TL - Philips 18 Watt", "unit": "Pcs", "unit_price": 35000.0, "qty": 10.0, "value": 350000.0, "doc_no": "I261205001", "supplier_name": "KENARI", "main_group": "ENGINEERING", "rcv_kind": "INVENTORY", "qty_is_physical": True},
        {"receive_date": "2026-12-05", "art_no": "1100010", "description": "Daging Sapi", "unit": "Kg", "unit_price": 120000.0, "qty": 2.5, "value": 300000.0, "doc_no": "I261205001", "supplier_name": "CASH", "main_group": "FOOD", "rcv_kind": "INVENTORY", "qty_is_physical": True},
        {"receive_date": "2026-12-05", "art_no": "3310002", "description": "Sabun Cair", "unit": "Ltr", "unit_price": 25000.0, "qty": 4.0, "value": 100000.0, "doc_no": "I261205001", "supplier_name": "TOKO HK", "main_group": "OPERATING SUPPLIES", "rcv_kind": "INVENTORY", "qty_is_physical": True},
        # Tanggal 5 Des sore: dokumen baru belum masuk GL
        {"receive_date": "2026-12-05", "art_no": "2200001", "description": "Sirup Gula", "unit": "Btl", "unit_price": 40000.0, "qty": 5.0, "value": 200000.0, "doc_no": "I261205002", "supplier_name": "MINUMAN", "main_group": "BEVERAGE", "rcv_kind": "INVENTORY", "qty_is_physical": True},
    ]
    gl_partial_oop = {
        "items": [
            # art_no terpilih dari inv_by_desc adalah artikel duplikat pertama (4453001 != 4453099)
            {"receive_date": "2026-12-05", "art_no": "4453001", "description": "Lampu TL - Philips 18 Watt", "unit": "Pcs", "unit_price": 350000.0, "qty": 1.0, "value": 350000.0, "doc_no": "I261205001", "supplier_name": "KENARI", "main_group": "ENGINEERING", "gl_jnr": 7005, "rcv_kind": "INVENTORY"},
            # selisih pembulatan Rp 0.40 di GL (nilai GL otoritatif wajib dipertahankan)
            {"receive_date": "2026-12-05", "art_no": "1100010", "description": "Daging Sapi", "unit": "Kg", "unit_price": 300000.40, "qty": 1.0, "value": 300000.40, "doc_no": "I261205001", "supplier_name": "CASH", "main_group": "FOOD", "gl_jnr": 7005, "rcv_kind": "INVENTORY"},
            # fallback GL-* karena deskripsi terpotong di bemerk
            {"receive_date": "2026-12-05", "art_no": "GL-115000", "description": "Sabun Cair (Terpotong)", "unit": "LOT", "unit_price": 100000.0, "qty": 1.0, "value": 100000.0, "doc_no": "I261205001", "supplier_name": "TOKO HK", "main_group": "GL RECEIVING", "gl_jnr": 7005, "rcv_kind": "INVENTORY"},
        ],
        "journal_count": 1,
        "matched_inventory": 2,
        "matched_fixed_asset": 0,
        "fallback_gl_articles": 1,
        "total_debit": 750000.40,
        "total_credit": 750000.40,
        "reconciled": True,
    }
    merged = _merge_receiving_gl_and_live(gl_partial_oop, {"items": live_rows}, live_queried=True)
    assert merged["receiving_source"] == "hybrid"
    assert merged["gl_inventory_rows"] == 3
    assert merged["live_inventory_rows"] == 2
    assert merged["qty_is_physical"] is True
    # Total wajib mencakup 1 Des (300k) + 5 Des GL (750000.40) + 5 Des sore doc baru (200k) = 1.250.000,40
    total_val = round(sum(float(it["value"]) for it in merged["items"]), 2)
    assert total_val == 1250000.40
    by_desc = {it["description"]: it for it in merged["items"]}
    assert by_desc["Ayam Fillet"]["receive_date"] == "2026-12-01"
    assert by_desc["Sirup Gula"]["doc_no"] == "I261205002"
    assert by_desc["Lampu TL - Philips 18 Watt"]["qty"] == 10.0
    assert by_desc["Lampu TL - Philips 18 Watt"]["art_no"] == "4453099"
    assert by_desc["Daging Sapi"]["qty"] == 2.5
    assert by_desc["Daging Sapi"]["value"] == 300000.40
    assert by_desc["Sabun Cair (Terpotong)"]["qty"] == 4.0
    assert by_desc["Sabun Cair (Terpotong)"]["art_no"] == "3310002"
    assert by_desc["Sabun Cair (Terpotong)"]["unit"] == "Ltr"

    # 4. Pencocokan 4-pass tidak tergantung urutan: fallback GL-* di posisi pertama dengan nilai sama
    #    tidak boleh mencuri pasangan live milik baris exact-match di posisi kedua.
    order_live = [
        {"receive_date": "2026-12-06", "art_no": "1100001", "description": "Item Exact", "unit": "Kg", "unit_price": 20000.0, "qty": 5.0, "value": 100000.0, "doc_no": "I261206001", "supplier_name": "CASH", "main_group": "FOOD", "rcv_kind": "INVENTORY", "qty_is_physical": True},
        {"receive_date": "2026-12-06", "art_no": "3310009", "description": "Item Fallback", "unit": "Btl", "unit_price": 50000.0, "qty": 2.0, "value": 100000.0, "doc_no": "I261206001", "supplier_name": "CASH", "main_group": "OPERATING SUPPLIES", "rcv_kind": "INVENTORY", "qty_is_physical": True},
    ]
    order_gl = {
        "items": [
            {"receive_date": "2026-12-06", "art_no": "GL-115000", "description": "Item Fallback Trunc", "unit": "LOT", "unit_price": 100000.0, "qty": 1.0, "value": 100000.0, "doc_no": "I261206001", "supplier_name": "CASH", "main_group": "GL RECEIVING", "gl_jnr": 7006, "rcv_kind": "INVENTORY"},
            {"receive_date": "2026-12-06", "art_no": "1100001", "description": "Item Exact", "unit": "Kg", "unit_price": 100000.0, "qty": 1.0, "value": 100000.0, "doc_no": "I261206001", "supplier_name": "CASH", "main_group": "FOOD", "gl_jnr": 7006, "rcv_kind": "INVENTORY"},
        ],
        "journal_count": 1,
        "matched_inventory": 1,
        "matched_fixed_asset": 0,
        "fallback_gl_articles": 1,
        "total_debit": 200000.0,
        "total_credit": 200000.0,
        "reconciled": True,
    }
    order_merged = _merge_receiving_gl_and_live(order_gl, {"items": order_live}, live_queried=True)
    order_by_desc = {it["description"]: it for it in order_merged["items"]}
    assert order_by_desc["Item Exact"]["qty"] == 5.0
    assert order_by_desc["Item Fallback Trunc"]["qty"] == 2.0
    assert order_by_desc["Item Fallback Trunc"]["art_no"] == "3310009"


def test_fetch_cloud_receiving_gl_fails_fast_without_userinit_and_handles_date_to_only(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Zero Fallback: op_userinit kosong wajib gagal cepat CloudUpstreamError; date_to-only tidak membalik rentang tanggal."""
    from vhp_linux import cloud_client
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    settings = load_settings(data_dir=tmp_path / "data", vhp_cloud_userinit="", vhp_cloud_password="secret")
    conn = connect_db(settings.db_path)
    try:
        monkeypatch.setattr(cloud_client, "_require_cloud_live_prerequisites", lambda _s: None)
        monkeypatch.setattr(
            cloud_client,
            "_ensure_cloud_operator_verified",
            lambda _c, _s: {"operator_verified": {"userinit": ""}},
        )
        with pytest.raises(cloud_client.CloudUpstreamError, match="userinit"):
            cloud_client.fetch_cloud_receiving_gl(conn, settings, date_from="2026-12-01", date_to="2026-12-07")

        # Uji date_to-only: eff_live_from harus diturunkan dari date_to (2026-11-01), bukan bdate (2026-12-01)
        seen_stock_calls: list[dict[str, Any]] = []
        monkeypatch.setattr(
            cloud_client,
            "_ensure_cloud_operator_verified",
            lambda _c, _s: {"operator_verified": {"userinit": "569"}},
        )

        def _fake_batch(_c: Any, _s: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
            out: dict[str, Any] = {}
            for cid, proc, params in calls:
                if proc == "read-todaybl.p":
                    out[cid] = {"to-day": "2026-12-08"}
                elif proc == "stock-inlistbl.p":
                    seen_stock_calls.append(dict(params))
                    out[cid] = {"stockin-list": []}
                else:
                    out[cid] = {}
            return out

        monkeypatch.setattr(cloud_client, "_call_cloud_readonly_batch", _fake_batch)
        res = cloud_client.fetch_cloud_receiving_gl(conn, settings, date_to="2026-11-30")
        assert len(seen_stock_calls) == 1
        assert seen_stock_calls[0]["from-date"] == "2026-11-01"
        assert seen_stock_calls[0]["to-date"] == "2026-11-30"
        assert res["summary"]["full_period_covered"] is True
    finally:
        conn.close()


def test_worker_prev_month_reconcile_handles_missing_receiving_bf_and_cron_jitter() -> None:
    """Regresi worker:
    1. Backfill fo-turnover saja tidak boleh menekan rekonsiliasi receiving.
    2. Jitter cron GitHub Actions (selisih 1 jam 50 menit antara slot 03:17 dan 06:17 WIB) tetap mengecek RCV To GL,
       namun double-run cepat (< 1 jam) tetap di-debounce.
    """
    worker = _load_worker_module()
    now = worker.datetime(2027, 1, 3, 2, 17, tzinfo=worker.UTC)
    one_hour_ago = (now - worker.timedelta(hours=1)).isoformat()
    thirty_min_ago = (now - worker.timedelta(minutes=30)).isoformat()
    jitter_ago = (now - worker.timedelta(hours=1, minutes=50)).isoformat()
    requested = ["fo-turnover", "pos-journal", "fo-journal", "receiving", "occupancy"]

    # 1. Hanya fo-turnover yang punya last_backfill 1 jam lalu; receiving belum -> wajib True
    fo_only_status = {
        "ok": True,
        "streams": {
            "fo-turnover": {
                "status": "ok",
                "periodEnd": "2027-01-02",
                "summary": {
                    "last_backfill": {
                        "period_start": "2026-12-01",
                        "period_end": "2026-12-31",
                        "synced_at": one_hour_ago,
                        "fo_fingerprint": "abc",
                    }
                },
            }
        },
    }
    assert worker._should_reconcile_prev_month(fo_only_status, "2027-01-02", requested, now_utc=now) is True

    # 2. GitHub Actions cron jitter: selisih 1 jam 50 menit saat gl_posted=False/hybrid -> wajib True (debounce 1 jam)
    for gl_flag, src in ((False, "live_stock_in"), (True, "hybrid")):
        jitter_status = {
            "ok": True,
            "streams": {
                "receiving": {
                    "status": "ok",
                    "periodEnd": "2027-01-02",
                    "summary": {
                        "last_backfill": {
                            "period_start": "2026-12-01",
                            "period_end": "2026-12-31",
                            "synced_at": jitter_ago,
                            "gl_posted": gl_flag,
                            "receiving_source": src,
                        }
                    },
                }
            },
        }
        assert worker._should_reconcile_prev_month(jitter_status, "2027-01-02", requested, now_utc=now) is True

    # 3. Double-run cepat (30 menit lalu) tetap di-debounce (< 1 jam)
    rapid_status = {
        "ok": True,
        "streams": {
            "receiving": {
                "status": "ok",
                "periodEnd": "2027-01-02",
                "summary": {
                    "last_backfill": {
                        "period_start": "2026-12-01",
                        "period_end": "2026-12-31",
                        "synced_at": thirty_min_ago,
                        "gl_posted": False,
                        "receiving_source": "live_stock_in",
                    }
                },
            }
        },
    }
    assert worker._should_reconcile_prev_month(rapid_status, "2027-01-02", requested, now_utc=now) is False


def test_sanitize_receiving_forwards_normalized_store_no_and_merge_inherits_live_store_no() -> None:
    from vhp_linux.cloud_client import _merge_receiving_gl_and_live

    worker = _load_worker_module()
    sanitized = worker._sanitize_receiving(
        {
            "date_from": "2026-12-01",
            "date_to": "2026-12-08",
            "items": [
                {
                    "receive_date": "2026-12-08",
                    "store_no": "3",
                    "art_no": "1100005",
                    "description": "Ayam Fillet",
                    "unit": "Kg",
                    "qty": 5.0,
                    "value": 250000.0,
                    "doc_no": "I261208001",
                    "supplier_name": "CASH",
                    "rcv_kind": "INVENTORY",
                    "qty_is_physical": True,
                },
                {
                    "receive_date": "2026-12-08",
                    "store_no": "29",
                    "art_no": "2200004",
                    "description": "Air Mineral",
                    "unit": "Gln",
                    "qty": 10.0,
                    "value": 200000.0,
                    "doc_no": "I261208002",
                    "supplier_name": "SUPPLIER AIR",
                    "rcv_kind": "INVENTORY",
                    "qty_is_physical": True,
                },
                {
                    "receive_date": "2026-12-08",
                    "store_no": "",
                    "art_no": "1100001",
                    "description": "Beras",
                    "unit": "Kg",
                    "qty": 2.0,
                    "value": 30000.0,
                    "supplier_name": "CASH",
                    "rcv_kind": "INVENTORY",
                },
            ],
            "summary": {"line_count": 3, "reconciled": True},
        }
    )
    assert sanitized["items"][0]["store_no"] == "03"
    assert sanitized["items"][1]["store_no"] == "29"
    assert "store_no" not in sanitized["items"][2]

    # Merge GL kosong store_no harus mewarisi store_no dari matched_live
    merged = _merge_receiving_gl_and_live(
        {
            "items": [
                {
                    "receive_date": "2026-12-08",
                    "store_no": "",
                    "art_no": "1100005",
                    "description": "Ayam Fillet",
                    "unit": "Kg",
                    "unit_price": 250000.0,
                    "qty": 1.0,
                    "value": 250000.0,
                    "doc_no": "I261208001",
                    "supplier_name": "CASH",
                    "rcv_kind": "INVENTORY",
                }
            ],
            "journal_count": 1,
            "matched_inventory": 1,
            "matched_fixed_asset": 0,
            "fallback_gl_articles": 0,
            "total_debit": 250000.0,
            "total_credit": 250000.0,
            "reconciled": True,
        },
        {
            "items": [
                {
                    "receive_date": "2026-12-08",
                    "store_no": "29",
                    "art_no": "1100005",
                    "description": "Ayam Fillet",
                    "unit": "Kg",
                    "unit_price": 50000.0,
                    "qty": 5.0,
                    "value": 250000.0,
                    "doc_no": "I261208001",
                    "supplier_name": "CASH",
                    "rcv_kind": "INVENTORY",
                    "qty_is_physical": True,
                }
            ]
        },
        live_queried=True,
    )
    assert merged["items"][0]["store_no"] == "29"
    assert merged["items"][0]["qty_is_physical"] is True
    assert merged["items"][0]["qty"] == 5.0


def test_fetch_cloud_inventory_master_and_pos_recipes_unit_and_batch_cost(tmp_path: Path) -> None:
    """fetch_cloud_inventory_master & fetch_cloud_pos_recipes menormalkan gudang 10, tuple resep, dan unit_cost = batch/portion."""
    from vhp_linux.cloud_client import fetch_cloud_inventory_master, fetch_cloud_pos_recipes
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db, init_schema

    settings = load_settings(data_dir=tmp_path / "data")
    conn = connect_db(settings.db_path)
    init_schema(conn)
    try:
        fake_w1 = {
            "today": {"to-day": "2026-12-09"},
            "htp1024": {"t-htparam": [{"paramnr": 1024, "finteger": 0}]},
            "l_lager": {
                "t-l-lager": [
                    {"lager-nr": 1, "bezeich": "GENERAL STORE (ANYER)"},
                    {"lager-nr": 10, "bezeich": "ENGINEERING STORE"},
                    {"lager-nr": 29, "bezeich": "SUNSET GRILL STORE"},
                ]
            },
            "l_untergrup": {"t-l-untergrup": [{"zwkum": 100, "bezeich": "POULTRY"}]},
            "hgrp_1": {"t-l-hauptgrp": [{"endkum": 1, "bezeich": "FOOD"}]},
            "l_artikel": {
                "t-l-artikel": [
                    {
                        "artnr": 1100001,
                        "bezeich": "Ayam",
                        "endkum": 1,
                        "zwkum": 100,
                        "masseinheit": "Kg",
                        "traubensorte": "Kg",
                        "inhalt": 1000,
                        "lief-einheit": 1,
                        "vk-preis": 34789.93,
                        "ek-aktuell": 34500,
                        "ek-letzter": 34000,
                        "min-bestand": 5,
                    }
                ]
            },
            "dpt_4": {"t-hoteldpt": [{"num": 4, "depart": "Sunset Grill"}]},
            "wgrpdep": {"t-wgrpdep": [{"departement": 4, "zknr": 35, "bezeich": "PASTA & PIZZA"}]},
            "h_artikel": {
                "t-h-artikel": [
                    {
                        "departement": 4,
                        "artnr": 1446,
                        "bezeich": "Pizza Ayam Geprek",
                        "zwkum": 35,
                        "endkum": 1,
                        "epreis1": 75000,
                        "artart": 0,
                        "artnrrezept": 103082,
                        "artnrlager": 0,
                        "lagernr": 0,
                        "bezaendern": False,
                        "activeflag": True,
                    }
                ]
            },
            "h_rezept": {
                "t-h-rezept": [
                    {"artnrrezept": 106757, "bezeich": "NASI AYAM TALIWANG", "kategorie": 106, "portion": 4},
                    {"artnrrezept": 103082, "bezeich": "PIZZA AYAM GEPREK", "kategorie": 103, "portion": 0},
                ]
            },
            "h_rezlin": {
                "t-h-rezlin": [
                    {"artnrrezept": 106757, "artnrlager": 1100001, "menge": 800, "recipe-flag": False, "lostfact": 0}
                ]
            },
            "prep_recipe": {
                "cost-list": [
                    {"artnrrezept": 106757, "cost": 66381.44},
                    {"artnrrezept": 103082, "cost": 19258.83},
                ]
            },
        }
        with (
            patch("vhp_linux.cloud_client._require_cloud_live_prerequisites"),
            patch("vhp_linux.cloud_client._ensure_cloud_operator_verified", return_value={"operator_verified": {"userinit": "99"}}),
            patch("vhp_linux.cloud_client._call_cloud_readonly_batch", return_value=fake_w1),
        ):
            im = fetch_cloud_inventory_master(conn, settings)
            assert [s["store_no"] for s in im["stores"]] == ["01", "10", "29"]
            assert im["items"][0]["item_code"] == "1100001"
            assert im["items"][0]["content"] == 1000.0

            pr = fetch_cloud_pos_recipes(conn, settings)
            by_rno = {r["recipe_no"]: r for r in pr["recipes"]}
            assert by_rno[106757]["portion"] == 4
            assert by_rno[106757]["unit_cost_vhp"] == pytest.approx(66381.44 / 4, abs=1e-4)
            # portion=0 wajib di-clamp menjadi 1 agar tidak membagi nol
            assert by_rno[103082]["portion"] == 1
            assert by_rno[103082]["unit_cost_vhp"] == pytest.approx(19258.83, abs=1e-4)
            assert pr["recipe_lines"] == [[106757, "1100001", 800.0, 0, 0.0]]
    finally:
        conn.close()


def test_worker_catalog_streams_separate_posts_and_sha256_skip(tmp_path: Path) -> None:
    """inventory-master & pos-recipes dikirim lewat POST terpisah (di bawah 4,5 MB) & dilewati saat SHA-256 sama."""
    worker = _load_worker_module()

    sample_im = {
        "business_date": "2026-12-09",
        "cost_basis_param_1024": 0,
        "stores": [{"store_no": "10", "name": "ENGINEERING STORE"}],
        "main_groups": [{"group_no": 1, "name": "FOOD"}],
        "subgroups": [{"subgroup_no": 100, "name": "POULTRY"}],
        "items": [
            {
                "item_code": "1100001",
                "name": "Ayam",
                "main_group_no": 1,
                "subgroup_no": 100,
                "unit": "Kg",
                "delivery_unit": "Kg",
                "content": 1000,
                "vk_preis": 34789.93,
                "ek_aktuell": 34500,
                "ek_letzter": 34000,
            }
        ],
    }
    sample_pr = {
        "business_date": "2026-12-09",
        "cost_basis_param_1024": 0,
        "departments": [{"dept_no": 4, "name": "Sunset Grill"}],
        "pos_subgroups": [{"dept_no": 4, "subgroup_no": 35, "name": "PASTA & PIZZA"}],
        "pos_articles": [
            {
                "dept_no": 4,
                "art_no": 1446,
                "name": "Pizza Ayam Geprek",
                "subgroup_no": 35,
                "main_group_no": 1,
                "unit_price": 75000,
                "art_type": 0,
                "recipe_no": 103082,
                "stock_art_no": 0,
                "store_no": None,
                "is_open_item": False,
                "is_active": True,
            }
        ],
        "recipes": [
            {
                "recipe_no": 103082,
                "name": "PIZZA AYAM GEPREK",
                "category_no": 103,
                "portion": 1,
                "raw_portion": 1,
                "batch_cost_vhp": 19258.83,
                "unit_cost_vhp": 19258.83,
                "created_date": None,
                "modified_date": None,
            }
        ],
        "recipe_lines": [[103082, "1100001", 100.0, 0, 0.0]],
    }

    im_hash = worker._compute_stream_payload_hash("inventory-master", worker._sanitize_inventory_master(sample_im))
    # Hash mengabaikan business_date
    im_hash_next_day = worker._compute_stream_payload_hash(
        "inventory-master", worker._sanitize_inventory_master({**sample_im, "business_date": "2026-12-10"})
    )
    assert im_hash == im_hash_next_day

    posted_payloads: list[dict[str, Any]] = []

    def fake_http(*, url: str, method: str, bearer_secret: str, payload: dict[str, Any] | None = None, **kwargs: Any):
        if method == "GET":
            return (
                200,
                {
                    "ok": True,
                    "version": 10,
                    "streams": {
                        # inventory-master status ok + hash sama -> WAJIB di-skip;
                        # pos-recipes status partial (mis. pra-0113) meski hash sama -> TIDAK BOLEH di-skip!
                        "inventory-master": {"status": "ok", "summary": {"stream_hash": im_hash}},
                        "pos-recipes": {
                            "status": "partial",
                            "summary": {
                                "stream_hash": worker._compute_stream_payload_hash(
                                    "pos-recipes", worker._sanitize_pos_recipes(sample_pr)
                                )
                            },
                        },
                    },
                },
            )
        assert payload is not None
        posted_payloads.append(payload)
        return 200, {"ok": True, "version": 11}

    # Uji juga invarian urutan recipe_lines ketika dua baris punya (recipe_no, component_code, is_subrecipe) sama
    dup_pr_a = {
        **sample_pr,
        "recipe_lines": [[103082, "1100001", 200.0, 0, 5.0], [103082, "1100001", 100.0, 0, 0.0]],
    }
    dup_pr_b = {
        **sample_pr,
        "recipe_lines": [[103082, "1100001", 100.0, 0, 0.0], [103082, "1100001", 200.0, 0, 5.0]],
    }
    assert worker._compute_pos_recipes_hash(dup_pr_a) == worker._compute_pos_recipes_hash(dup_pr_b)

    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    fake_settings = load_settings(data_dir=tmp_path / "data")
    fake_conn = connect_db(fake_settings.db_path)
    fake_conn.close()

    args = worker.build_arg_parser().parse_args(
        [
            "--streams",
            "inventory-master,pos-recipes",
            "--smart-incremental",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-09", "2026-12-01", "2026-12-08")),
        patch.object(worker, "fetch_cloud_inventory_master", return_value=sample_im),
        patch.object(worker, "fetch_cloud_pos_recipes", return_value=sample_pr),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        results = worker.run_sync_cycle(args)

    assert len(results) == 2
    assert results[0]["streams"] == ["inventory_master"]
    assert results[0]["push_status"] == "skipped_unchanged_sha256"
    assert results[1]["streams"] == ["pos_recipes"]
    assert results[1]["http_status"] == 200
    assert len(posted_payloads) == 1
    assert list(posted_payloads[0]["streams"].keys()) == ["pos_recipes"]
    assert posted_payloads[0]["expected_version"] == 10


def test_split_date_chunks_and_sanitize_report_archive() -> None:
    worker = _load_worker_module()

    assert "report-archive" in worker.VALID_STREAMS
    chunks = worker.split_date_chunks("2026-11-01", "2026-11-30", max_days=10)
    assert chunks == [
        ("2026-11-01", "2026-11-10"),
        ("2026-11-11", "2026-11-20"),
        ("2026-11-21", "2026-11-30"),
    ]
    assert worker.split_date_chunks("2026-12-06", "2026-12-08", max_days=10) == [("2026-12-06", "2026-12-08")]

    sanitized = worker._sanitize_report_archive(
        {
            "business_date": "2026-12-09",
            "accounting_close_date": "2026-10-31",
            "fiscal_year": 2026,
            "date_from": "2026-11-01",
            "date_to": "2026-11-01",
            "daily_archives": [
                {
                    "report_date": "2026-11-01",
                    "nitehist_reports": {"25": ["Line 1", "Line 2"], "11": []},
                    "out_of_order": [{"zinr": "508", "gespgrund": "NON SALEABLE"}],
                    "resplan_rows": [{"zikatnr": 1, "datum": "2026-11-01", "anzzim": [0, 2]}],
                }
            ],
            "gl_bs_accounts": [
                {
                    "fiscal_year": 2026,
                    "fibukonto": "11001001",
                    "account_name": "Cash on Hand",
                    "fs_type": 1,
                    "dept_no": 0,
                    "dept_name": "GENERAL",
                    "actual_months": [100.0] * 12,
                }
            ],
            "gl_bs_movements": [
                {
                    "period_month": "2026-11",
                    "entry_date": "2026-11-01",
                    "jtype": 1,
                    "fibukonto": "11001001",
                    "debit": 500000.126,
                    "credit": 0.0,
                }
            ],
            "gl_vouchers": [
                {
                    "jnr": 1001,
                    "entry_date": "2026-11-01",
                    "jtype": 5,
                    "refno": "GC-001",
                    "description": "Cash Deposit",
                    "debit": 500000.0,
                    "credit": 500000.0,
                }
            ],
            "master_snapshot": {
                "business_date": "2026-12-09",
                "accounting_close_date": "2026-10-31",
                "hotel_info": {"htl-name": "SANGHYANG INDAH SPA RESORT"},
                "htparams": {"597": {"fdate": "2026-10-31"}},
                "gl_departments": [{"nr": 11, "bezeich": "FRONT OFFICE"}],
                "gl_fstypes": [{"nr": 1, "bezeich": "CURRENT ASSETS"}],
                "stores": [{"lager-nr": 1, "bezeich": "GENERAL STORE"}],
                "suppliers": [{"lief-nr": 6, "firma": "PERDANA"}],
                "fixed_assets": [],
                "open_bills": [],
                "resplan_12m": [],
                "h_rezept_count": 42,
                "inventory_articles_count": 1200,
            },
        }
    )
    assert sanitized["private_archive_only"] is True
    assert sanitized["daily_archives"][0]["nitehist_reports"] == {"25": ["Line 1", "Line 2"]}
    assert sanitized["gl_bs_movements"][0]["debit"] == 500000.13
    assert sanitized["summary"] == {
        "daily_days": 1,
        "coa_count": 1,
        "bs_movement_rows": 1,
        "voucher_rows": 1,
        "has_master": True,
    }


def test_fetch_cloud_report_archive_enforces_readonly_and_filters_active_gl() -> None:
    from types import SimpleNamespace
    from vhp_linux.cloud_client import fetch_cloud_report_archive
    from vhp_linux.services import ForbiddenError

    unsafe_settings = SimpleNamespace(cloud_readonly=False)
    try:
        fetch_cloud_report_archive(None, unsafe_settings, date_from="2026-11-01", date_to="2026-11-01")  # type: ignore[arg-type]
        raise AssertionError("Wajib menolak saat cloud_readonly=False")
    except ForbiddenError:
        pass

    safe_settings = SimpleNamespace(cloud_readonly=True)

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, params in calls:
            if proc == "read-todaybl.p":
                out[key] = {"to-day": "2026-12-09"}
            elif proc == "read-htparambl.p":
                out[key] = {"t-htparam": [{"paramnr": params["paramNo"], "fdate": "2026-10-31"}]}
            elif proc == "read-zimmerbl.p":
                out[key] = {"t-zimmer": [{"zinr": "508"}]}
            elif proc == "read-outorderbl.p":
                out[key] = {"t-outorder": [{"zinr": "508", "gespstart": "2026-10-01", "gespende": "2027-01-01", "gespgrund": "RENOV", "betriebsnr": 1}]}
            elif proc == "read-resplanbl.p":
                out[key] = {"t-resplan": [{"zikatnr": 1, "datum": "2026-11-01", "anzzim": [0, 3]}]}
            elif proc == "read-nitehistbl.p":
                if params["int1"] == 25:
                    out[key] = {"NiteHist": [{"reihenfolge": 25, "line-nr": 1, "line": "ROOM 101 BUDI SANTOSO"}]}
                else:
                    out[key] = {"NiteHist": []}
            elif proc == "read-gl-departbl.p":
                out[key] = {"t-gl-depart": [{"nr": 11, "bezeich": "FRONT OFFICE"}]} if params["deptNo"] == 11 else {"t-gl-depart": []}
            elif proc == "dump-gl-acctbl.p":
                out[key] = {
                    "t-gl-acct": [
                        {"fibukonto": "11001001", "bezeich": "Cash", "fs-type": 1, "deptnr": 0, "actual": [10.0] * 10 + [0.0, 0.0], "last-yr": [0.0] * 11 + [500000.0]},
                        {"fibukonto": "40011001", "bezeich": "Room Rev", "fs-type": 7, "deptnr": 11, "actual": [0.0] * 12, "last-yr": [0.0] * 12},
                    ]
                }
            elif proc == "read-hotelinfobl.p":
                out[key] = {"htl-name": "SANGHYANG", "htl-city": "Serang", "htl-adr": "Jl. Raya Sirih", "htl-tel": "+62254", "lic-nr": "LICENSE NO: 1316"}
            elif proc == "read-gl-jouhdrbl.p":
                out[key] = {
                    "t-gl-jouhdr": [
                        {"jnr": 501, "datum": "2026-11-01", "jtype": 5, "refno": "GC-1", "bezeich": "Active", "activeflag": 0},
                        {"jnr": 502, "datum": "2026-11-01", "jtype": 5, "refno": "GC-DEL", "bezeich": "Deleted", "activeflag": 1},
                    ]
                }
            elif proc == "read-gl-journal1bl.p":
                assert params["int1"] == 501, "Header activeflag!=0 tidak boleh ditarik"
                out[key] = {
                    "t-gl-journal": [
                        {"fibukonto": "11001001", "debit": 250000.0, "credit": 0.0, "activeflag": 0},
                        {"fibukonto": "40011001", "debit": 0.0, "credit": 250000.0, "activeflag": 0},
                        {"fibukonto": "11001001", "debit": 999999.0, "credit": 0.0, "activeflag": 1},
                    ]
                }
            else:
                out[key] = {}
        return out

    with (
        patch("vhp_linux.cloud_client._require_cloud_live_prerequisites", return_value=None),
        patch("vhp_linux.cloud_client._ensure_cloud_operator_verified", return_value={"ok": True}),
        patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch),
    ):
        res = fetch_cloud_report_archive(
            None,  # type: ignore[arg-type]
            safe_settings,  # type: ignore[arg-type]
            date_from="2026-11-01",
            date_to="2026-11-01",
            include_gl_bs=True,
            include_master=True,
        )

    assert res["private_archive_only"] is True
    assert res["accounting_close_date"] == "2026-10-31"
    assert res["daily_archives"][0]["nitehist_reports"]["25"] == ["ROOM 101 BUDI SANTOSO"]
    assert len(res["daily_archives"][0]["out_of_order"]) == 1
    fy2026_accts = [a for a in res["gl_bs_accounts"] if a["fiscal_year"] == 2026]
    fy2025_accts = [a for a in res["gl_bs_accounts"] if a["fiscal_year"] == 2025]
    assert len(fy2026_accts) == 2
    assert fy2026_accts[0]["opening_balance"] == 500000.0
    assert len(fy2025_accts) == 1
    assert fy2025_accts[0]["fibukonto"] == "11001001"
    assert fy2025_accts[0]["opening_balance"] is None
    assert fy2025_accts[0]["actual_months"][11] == 500000.0
    assert "2026-11" in res["covered_movement_months"]
    assert "2026-12" in res["covered_movement_months"]
    assert res["master_snapshot"]["hotel_info"]["htl-city"] == "Serang"
    assert res["master_snapshot"]["hotel_info"]["lic-nr"] == "LICENSE NO: 1316"
    assert len(res["gl_vouchers"]) == 1
    assert res["gl_vouchers"][0]["debit"] == 250000.0
    assert res["gl_vouchers"][0]["credit"] == 250000.0
    assert len(res["gl_bs_movements"]) == 2


def test_fetch_cloud_inventory_transfers_and_audit_readonly_filters() -> None:
    from types import SimpleNamespace
    from vhp_linux.cloud_client import fetch_cloud_inventory_audit, fetch_cloud_inventory_transfers
    from vhp_linux.services import ForbiddenError

    unsafe_settings = SimpleNamespace(cloud_readonly=False)
    with pytest.raises(ForbiddenError):
        fetch_cloud_inventory_transfers(None, unsafe_settings)  # type: ignore[arg-type]
    with pytest.raises(ForbiddenError):
        fetch_cloud_inventory_audit(None, unsafe_settings)  # type: ignore[arg-type]

    safe_settings = SimpleNamespace(cloud_readonly=True)

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, _params in calls:
            if proc == "read-todaybl.p":
                out[key] = {"to-day": "2026-12-09"}
            elif proc == "dump-l-opbl.p":
                out[key] = {
                    "t-l-op": [
                        # Transfer aktif op-art=4 (01 -> 29, 3304084) pada 9 Des (intraday)
                        {
                            "op-art": 4,
                            "loeschflag": 0,
                            "datum": "2026-12-09",
                            "lager-nr": 1,
                            "pos": 29,
                            "artnr": 3304084,
                            "anzahl": 2.0,
                            "warenwert": 200000.0,
                            "einzelpreis": 100000.0,
                            "lscheinnr": "T261209001",
                        },
                        # Mirror op-art=2 (transfer masuk ke 29) -> tidak masuk inventory-transfers, tapi masuk transfer_in_qty di audit
                        {
                            "op-art": 2,
                            "loeschflag": 0,
                            "datum": "2026-12-09",
                            "lager-nr": 29,
                            "pos": 1,
                            "artnr": 3304084,
                            "anzahl": 2.0,
                            "warenwert": 200000.0,
                            "einzelpreis": 100000.0,
                            "lscheinnr": "T261209001",
                        },
                        # Receiving op-art=1 di gudang 01 (PO aktif loeschflag=0) -> masuk receiving_in_qty di audit
                        {
                            "op-art": 1,
                            "loeschflag": 0,
                            "datum": "2026-12-08",
                            "lager-nr": 1,
                            "pos": 0,
                            "artnr": 1100001,
                            "anzahl": 4.0,
                            "warenwert": 200000.0,
                            "einzelpreis": 50000.0,
                            "lscheinnr": "P261208001",
                        },
                        # Receiving non-PO / tunai di VHP (I2612..., loeschflag=1) tetap aktif & WAJIB masuk receiving_in_qty
                        {
                            "op-art": 1,
                            "loeschflag": 1,
                            "datum": "2026-12-02",
                            "lager-nr": 1,
                            "pos": 1,
                            "artnr": 1100001,
                            "anzahl": 6.0,
                            "warenwert": 300000.0,
                            "einzelpreis": 50000.0,
                            "lscheinnr": "I261202005",
                        },
                        # Receiving dibatalkan (loeschflag=2) -> WAJIB dibuang
                        {
                            "op-art": 1,
                            "loeschflag": 2,
                            "datum": "2026-12-03",
                            "lager-nr": 1,
                            "pos": 1,
                            "artnr": 1100001,
                            "anzahl": 99.0,
                            "warenwert": 4950000.0,
                            "einzelpreis": 50000.0,
                            "lscheinnr": "I261203999",
                        },
                        # Voided transfer (loeschflag=2) -> WAJIB dibuang
                        {
                            "op-art": 4,
                            "loeschflag": 2,
                            "datum": "2026-12-08",
                            "lager-nr": 1,
                            "pos": 5,
                            "artnr": 3304051,
                            "anzahl": 5.0,
                            "warenwert": 50000.0,
                            "einzelpreis": 10000.0,
                            "lscheinnr": "T261208999",
                        },
                        # Di luar rentang tanggal -> WAJIB dibuang
                        {
                            "op-art": 4,
                            "loeschflag": 0,
                            "datum": "2026-11-30",
                            "lager-nr": 1,
                            "pos": 5,
                            "artnr": 3304051,
                            "anzahl": 1.0,
                            "warenwert": 10000.0,
                            "einzelpreis": 10000.0,
                            "lscheinnr": "T261130001",
                        },
                    ]
                }
            elif proc == "dump-l-bestandbl.p":
                out[key] = {
                    "t-l-bestand": [
                        {
                            "lager-nr": 1,
                            "artnr": 1100001,
                            "anf-best-dat": "2026-12-01",
                            "anz-anf-best": 5.0,
                            "anz-eingang": 10.0,
                            "anz-ausgang": 0.0,
                        },
                        {
                            "lager-nr": 1,
                            "artnr": 3304084,
                            "anf-best-dat": "2026-12-01",
                            "anz-anf-best": 10.0,
                            "anz-eingang": 0.0,
                            "anz-ausgang": 2.0,
                        },
                        # Baris nol total -> tidak perlu dikirim agar payload ringkas
                        {
                            "lager-nr": 5,
                            "artnr": 9999999,
                            "anf-best-dat": "2026-12-01",
                            "anz-anf-best": 0.0,
                            "anz-eingang": 0.0,
                            "anz-ausgang": 0.0,
                        },
                    ]
                }
        return out

    with (
        patch("vhp_linux.cloud_client._require_cloud_live_prerequisites", return_value=None),
        patch("vhp_linux.cloud_client._ensure_cloud_operator_verified", return_value={"ok": True}),
        patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch),
    ):
        tr = fetch_cloud_inventory_transfers(None, safe_settings, date_from="2026-12-01", date_to="2026-12-09")  # type: ignore[arg-type]
        assert tr["readonly_enforced"] is True
        assert tr["full_period_covered"] is True
        assert len(tr["items"]) == 1
        assert tr["items"][0] == {
            "transfer_date": "2026-12-09",
            "doc_no": "T261209001",
            "from_store_no": "01",
            "to_store_no": "29",
            "item_code": "3304084",
            "qty": 2.0,
            "amount": 200000.0,
            "unit_price": 100000.0,
        }

        aud = fetch_cloud_inventory_audit(None, safe_settings)  # type: ignore[arg-type]
        assert aud["period_month"] == "2026-12-01"
        assert aud["business_date"] == "2026-12-09"
        by_key = {(b["store_no"], b["item_code"]): b for b in aud["balances"]}
        assert ("05", "9999999") not in by_key
        assert by_key[("01", "1100001")] == {
            "store_no": "01",
            "item_code": "1100001",
            "opening_qty": 5.0,
            "in_qty": 10.0,
            "out_qty": 0.0,
            "actual_qty": 15.0,
            "receiving_in_qty": 10.0,
        }
        assert "transfer_in_qty" not in by_key[("01", "1100001")]
        assert "transfer_out_qty" not in by_key[("01", "1100001")]
        assert by_key[("01", "3304084")]["actual_qty"] == 8.0
        assert by_key[("01", "3304084")]["transfer_out_qty"] == 2.0
        assert by_key[("29", "3304084")]["transfer_in_qty"] == 2.0


def test_worker_intraday_inventory_window_and_sanitizers(tmp_path: Path) -> None:
    """Default run bulan berjalan menarik receiving & inventory-transfers hingga business_date (intraday) serta sanitasi bersih."""
    worker = _load_worker_module()

    assert "inventory-transfers" in worker.VALID_STREAMS
    assert "inventory-audit" in worker.VALID_STREAMS

    san_tr = worker._sanitize_inventory_transfers(
        {
            "date_from": "2026-12-01",
            "date_to": "2026-12-09",
            "full_period_covered": True,
            "items": [
                {
                    "transfer_date": "2026-12-09",
                    "doc_no": "T261209001",
                    "from_store_no": "1",
                    "to_store_no": "29",
                    "item_code": "3304084",
                    "qty": 2.0,
                    "amount": 200000.0,
                    "unit_price": 0.0,
                }
            ],
        }
    )
    assert san_tr["items"][0]["from_store_no"] == "01"
    assert san_tr["items"][0]["unit_price"] == 100000.0

    san_aud = worker._sanitize_inventory_audit(
        {
            "business_date": "2026-12-09",
            "period_month": "2026-12-01",
            "full_vhp_snapshot": True,
            "balances": [
                {
                    "store_no": "1",
                    "item_code": "1100001",
                    "opening_qty": 5.0,
                    "in_qty": 10.0,
                    "out_qty": 2.0,
                    "actual_qty": 13.0,
                    "receiving_in_qty": 10.0,
                    "transfer_in_qty": 0.0,
                    "transfer_out_qty": 2.0,
                }
            ],
        }
    )
    assert san_aud["balances"][0] == {
        "store_no": "01",
        "item_code": "1100001",
        "opening_qty": 5.0,
        "in_qty": 10.0,
        "out_qty": 2.0,
        "actual_qty": 13.0,
        "receiving_in_qty": 10.0,
        "transfer_out_qty": 2.0,
    }
    assert san_aud["period_month"] == "2026-12-01"
    assert san_aud["full_vhp_snapshot"] is True

    # Verifikasi run_sync_cycle meneruskan inventory_intraday_end=bdate (2026-12-09) pada bulan berjalan default
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    fake_settings = load_settings(data_dir=tmp_path / "data")
    conn = connect_db(fake_settings.db_path)
    conn.close()

    seen_rcv_to: list[str] = []
    seen_tr_to: list[str] = []
    seen_aud_pm: list[str | None] = []
    fetch_order: list[str] = []
    posted: list[dict[str, Any]] = []
    version_counter = {"v": 5}

    def fake_rcv(_conn: Any, _settings: Any, *, date_from: str, date_to: str) -> dict[str, Any]:
        seen_rcv_to.append(date_to)
        fetch_order.append(f"rcv:{date_to}")
        return {"date_from": date_from, "date_to": date_to, "items": [], "summary": {"full_period_covered": True}}

    def fake_tr(_conn: Any, _settings: Any, *, date_from: str, date_to: str) -> dict[str, Any]:
        seen_tr_to.append(date_to)
        fetch_order.append(f"tr:{date_to}")
        return {"date_from": date_from, "date_to": date_to, "full_period_covered": True, "items": []}

    def fake_aud(_conn: Any, _settings: Any, *, period_month: str | None = None) -> dict[str, Any]:
        seen_aud_pm.append(period_month)
        fetch_order.append("aud")
        return {"business_date": "2026-12-09", "period_month": period_month or "2026-12-01", "full_vhp_snapshot": True, "balances": []}

    def fake_http(*, url: str, method: str, bearer_secret: str, payload: dict[str, Any] | None = None, **kwargs: Any):
        if method == "GET":
            return 200, {"ok": True, "version": version_counter["v"], "streams": {}}
        assert payload is not None
        posted.append(payload)
        version_counter["v"] += 1
        return 200, {"ok": True, "version": version_counter["v"]}

    args = worker.build_arg_parser().parse_args(
        [
            "--streams",
            "receiving,inventory-transfers,inventory-audit",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
            "--smart-incremental",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-09", "2026-12-01", "2026-12-08")),
        patch.object(worker, "fetch_cloud_receiving_gl", side_effect=fake_rcv),
        patch.object(worker, "fetch_cloud_inventory_transfers", side_effect=fake_tr),
        patch.object(worker, "fetch_cloud_inventory_audit", side_effect=fake_aud),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        results = worker.run_sync_cycle(args)

    assert len(results) == 3
    assert seen_rcv_to == ["2026-12-09", "2026-11-30"]
    assert seen_tr_to == ["2026-12-09", "2026-11-30"]
    # Worker tidak memaksa period_month agar anf-best-dat VHP yang menentukan bulan terbuka sejati;
    # audit ditarik 1x TEPAT SETELAH fetch operasional selesai dan langsung dipakai ulang di POST inventory-audit.
    assert seen_aud_pm == [None]
    assert fetch_order[:3] == ["rcv:2026-12-09", "tr:2026-12-09", "aud"]
    # inventory-audit dikirim pada POST TERPISAH setelah receiving + inventory_transfers dengan OCC berantai
    assert set(posted[0]["streams"].keys()) == {"receiving", "inventory_transfers"}
    assert posted[0]["expected_version"] == 5
    assert set(posted[1]["streams"].keys()) == {"inventory_audit"}
    assert posted[1]["expected_version"] == 6
    assert results[1]["mode"] == "inventory_audit_separate_post"
    # Rekonsiliasi bulan lalu menyertakan receiving + inventory_transfers dengan OCC berantai
    assert set(posted[2]["streams"].keys()) == {"receiving", "inventory_transfers"}
    assert posted[2]["expected_version"] == 7
    assert results[2]["mode"] == "prev_month_receiving_reconcile"


def test_fetch_cloud_inventory_audit_infers_unclosed_month_from_active_rows_ignoring_stale_zero_rows() -> None:
    """Pada awal bulan baru (mis. 2 Jan sebelum closing Des tgl 8), anf-best-dat aktif Des tetap diaudit ke Des dan tidak dikalahkan baris nol lama."""
    from types import SimpleNamespace
    from vhp_linux.cloud_client import fetch_cloud_inventory_audit

    safe_settings = SimpleNamespace(cloud_readonly=True)

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, _params in calls:
            if proc == "read-todaybl.p":
                out[key] = {"to-day": "2027-01-02"}
            elif proc == "dump-l-bestandbl.p":
                out[key] = {
                    "t-l-bestand": [
                        # 3 baris mati nol dari 2024 -> TIDAK boleh mengalahkan baris aktif Des 2026
                        {"lager-nr": 1, "artnr": 90001, "anf-best-dat": "2024-05-01", "anz-anf-best": 0.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                        {"lager-nr": 1, "artnr": 90002, "anf-best-dat": "2024-05-01", "anz-anf-best": 0.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                        {"lager-nr": 1, "artnr": 90003, "anf-best-dat": "2024-05-01", "anz-anf-best": 0.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                        # 2 baris aktif yang belum closing di VHP (masih Des 2026)
                        {"lager-nr": 1, "artnr": 1100001, "anf-best-dat": "2026-12-01", "anz-anf-best": 10.0, "anz-eingang": 5.0, "anz-ausgang": 2.0},
                        {"lager-nr": 5, "artnr": 3304051, "anf-best-dat": "2026-12-01", "anz-anf-best": 4.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                    ]
                }
            elif proc == "dump-l-opbl.p":
                out[key] = {
                    "t-l-op": [
                        {"op-art": 1, "loeschflag": 0, "datum": "2026-12-20", "lager-nr": 1, "artnr": 1100001, "anzahl": 5.0},
                        {"op-art": 1, "loeschflag": 0, "datum": "2027-01-02", "lager-nr": 1, "artnr": 1100001, "anzahl": 99.0},
                    ]
                }
        return out

    with (
        patch("vhp_linux.cloud_client._require_cloud_live_prerequisites", return_value=None),
        patch("vhp_linux.cloud_client._ensure_cloud_operator_verified", return_value={"ok": True}),
        patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch),
    ):
        aud = fetch_cloud_inventory_audit(None, safe_settings, period_month=None)  # type: ignore[arg-type]

    assert aud["period_month"] == "2026-12-01"
    by_key = {(b["store_no"], b["item_code"]): b for b in aud["balances"]}
    # Hanya receiving Des (5.0), bukan receiving Jan (99.0) yang ikut masuk ke audit bulan Des!
    assert by_key[("01", "1100001")]["receiving_in_qty"] == 5.0


def test_worker_forwards_opening_hints_and_refetches_fresh_audit_after_operational_post(tmp_path: Path) -> None:
    """Jika stream operasional (transfer/receiving) dikirim, worker menarik inventory-audit 1x SESUDAH fetch operasional agar opening_hints & snapshot audit konsisten bebas race intraday."""
    from unittest.mock import patch
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    posted: list[dict[str, Any]] = []
    aud_calls = {"n": 0}
    call_order: list[str] = []
    ver = {"v": 10}

    def fake_tr(_conn: Any, _settings: Any, *, date_from: str, date_to: str) -> dict[str, Any]:
        call_order.append("transfers")
        return {"date_from": date_from, "date_to": date_to, "full_period_covered": True, "items": []}

    def fake_aud(_conn: Any, _settings: Any, *, period_month: str | None = None) -> dict[str, Any]:
        aud_calls["n"] += 1
        call_order.append("audit")
        # Karena audit ditarik SETELAH fetch transfers, transaksi transfer intraday (2.0) sudah masuk pada panggilan tunggal!
        tr_in = 2.0 if "transfers" in call_order else 0.0
        return {
            "business_date": "2026-12-10",
            "period_month": period_month or "2026-12-01",
            "full_vhp_snapshot": True,
            "balances": [
                {
                    "store_no": "28",
                    "item_code": "3304113",
                    "opening_qty": 14.0,
                    "in_qty": tr_in,
                    "out_qty": 0.0,
                    "actual_qty": 14.0 + tr_in,
                    "transfer_in_qty": tr_in,
                },
                {"store_no": "01", "item_code": "1109003", "opening_qty": 0.0, "in_qty": 1.0, "out_qty": 0.0, "actual_qty": 1.0},
            ],
        }

    def fake_http(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 200, {"ok": True, "version": ver["v"], "streams": {}}
        assert payload is not None
        posted.append(payload)
        ver["v"] += 1
        return 200, {"ok": True, "version": ver["v"]}

    args = worker.build_arg_parser().parse_args(
        ["--streams", "inventory-transfers,inventory-audit", "--target-url", "http://127.0.0.1:3001/api/ingest/vhp-cloud", "--smart-incremental"]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-10", "2026-12-01", "2026-12-09")),
        patch.object(worker, "fetch_cloud_inventory_transfers", side_effect=fake_tr),
        patch.object(worker, "fetch_cloud_inventory_audit", side_effect=fake_aud),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        worker.run_sync_cycle(args)

    assert aud_calls["n"] == 1
    assert call_order == ["transfers", "audit"]
    assert posted[0]["opening_hints"] == [{"store_no": "28", "item_code": "3304113", "opening_qty": 14.0}]
    assert "opening_hints" not in posted[1]
    # POST inventory-audit membawa snapshot pasca-operasional (transfer_in_qty=2.0) tanpa panggilan AppServer kedua!
    aud_balances = {b["item_code"]: b for b in posted[1]["streams"]["inventory_audit"]["balances"]}
    assert aud_balances["3304113"]["actual_qty"] == 16.0
    assert aud_balances["3304113"]["transfer_in_qty"] == 2.0


def test_fetch_cloud_pnl_snapshot_auto_detects_gl_close_month_and_guards_year_rollover() -> None:
    """Deteksi otomatis tutup buku GL: Nov 2026 terbuka tetap gl_with_inv, begitu actual[10] atau htparam 597 maju langsung closed_gl; pergantian tahun aman."""
    import sqlite3

    from vhp_linux import cloud_client

    conn = sqlite3.connect(":memory:")
    fake_settings = type("S", (), {})()

    def _make_coa(nov_closed: bool, dec_closed: bool = False) -> list[dict[str, Any]]:
        def _arr(oct_v: float, nov_v: float, dec_v: float) -> list[float]:
            vals = [0.0] * 12
            vals[9] = oct_v
            if nov_closed:
                vals[10] = nov_v
            if dec_closed:
                vals[11] = dec_v
            return vals

        return [
            {"fibukonto": "40011001", "bezeich": "Room Revenue", "fs-type": 7, "deptnr": 11, "actual": _arr(-250_000_000, -270_000_000, -300_000_000)},
            {"fibukonto": "41021001", "bezeich": "F&B Food", "fs-type": 7, "deptnr": 21, "actual": _arr(-120_000_000, -140_000_000, -160_000_000)},
            {"fibukonto": "51021001", "bezeich": "F&B COGS", "fs-type": 8, "deptnr": 21, "actual": _arr(40_000_000, 45_000_000, 50_000_000)},
            {"fibukonto": "60111001", "bezeich": "FO Salaries", "fs-type": 9, "deptnr": 11, "actual": _arr(50_000_000, 52_000_000, 55_000_000)},
            {"fibukonto": "70165001", "bezeich": "A&G Overhead", "fs-type": 9, "deptnr": 65, "actual": _arr(80_000_000, 82_000_000, 85_000_000)},
        ]

    def _run_case(bdate: str, htp597: str, nov_closed: bool, dec_closed: bool = False) -> dict[str, Any]:
        coa = _make_coa(nov_closed=nov_closed, dec_closed=dec_closed)

        def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
            out: dict[str, Any] = {}
            for key, proc, _params in calls:
                if proc == "read-todaybl.p":
                    out[key] = {"to-day": bdate}
                elif proc == "read-htparambl.p":
                    val = htp597 if key == "htp_597" else "2026-11-30"
                    out[key] = {"t-htparam": [{"fdate": val}]}
                elif proc == "dump-gl-acctbl.p":
                    out[key] = {"t-gl-acct": coa}
                elif proc == "read-gl-jouhdrbl.p":
                    out[key] = {
                        "t-gl-jouhdr": [
                            {"jnr": 101, "datum": "2026-11-30", "jtype": 3, "refno": "OUT TO GL 11/26", "bezeich": "OUT TO GL", "activeflag": 0},
                            {"jnr": 102, "datum": "2026-11-30", "jtype": 0, "refno": "JV- INV 11/26", "bezeich": "JV- INV", "activeflag": 0},
                        ]
                    }
                else:
                    out[key] = {}
            return out

        with (
            patch.object(cloud_client, "_require_cloud_live_prerequisites"),
            patch.object(cloud_client, "_ensure_cloud_operator_verified"),
            patch.object(cloud_client, "_call_cloud_readonly_batch", side_effect=fake_batch),
        ):
            return cloud_client.fetch_cloud_pnl_snapshot(conn, fake_settings, date_from=f"{bdate[:7]}-01", date_to=bdate)

    # 1. Kondisi aktual 13 Des 2026: htparam 597 = 2026-10-31 dan actual[10] = 0 -> Nov 2026 tetap gl_with_inv, bukan closed_gl
    res_open = _run_case("2026-12-13", "2026-10-31", nov_closed=False)
    assert res_open["summary"]["closed_months"] == ["2026-10"]
    assert res_open["closing_dates"]["accounting_close"] == "2026-10-31"
    st_open = {s["period_month"]: s for s in res_open["month_statuses"]}
    assert st_open["2026-11"]["status"] == "gl_with_inv"

    # 2. Begitu akunting menyelesaikan Close Month Nov 2026 (actual[10] terisi walau htparam 597 belum bergeser),
    #    sistem otomatis menandai 2026-11 sebagai closed_gl dan memajukan accounting_close ke 2026-11-30;
    #    bulan berjalan Des 2026 tetap TIDAK tertandai tutup buku meski actual[11] terisi.
    res_auto = _run_case("2026-12-13", "2026-10-31", nov_closed=True, dec_closed=True)
    assert res_auto["summary"]["closed_months"] == ["2026-10", "2026-11"]
    assert res_auto["closing_dates"]["accounting_close"] == "2026-11-30"
    st_auto = {s["period_month"]: s for s in res_auto["month_statuses"]}
    assert st_auto["2026-11"]["status"] == "closed_gl"
    assert st_auto["2026-11"]["accounting_close_date"] == "2026-11-30"
    assert st_auto["2026-12"]["status"] == "live_provisional"

    # 3. Memasuki Januari 2027 (bdate = 2027-01-05): Des 2026 yang sudah selesai & actual[11] terisi otomatis closed_gl,
    #    sedangkan Jan 2027 TIDAK pernah keliru memakai actual[0] milik tahun 2026.
    res_jan27 = _run_case("2027-01-05", "2026-11-30", nov_closed=True, dec_closed=True)
    assert res_jan27["summary"]["closed_months"] == ["2026-10", "2026-11", "2026-12"]
    assert res_jan27["closing_dates"]["accounting_close"] == "2026-12-31"
    assert "2027-01" not in res_jan27["summary"]["closed_months"]
    conn.close()


def test_worker_http_gzip_compression_and_no_gzip_opt_out() -> None:
    """Worker mengompres payload besar memakai gzip dengan header Content-Encoding: gzip, mempertahankan JSON polos untuk payload kecil / --no-gzip, serta fail-fast pada 413/415."""
    import gzip

    worker = _load_worker_module()

    large_payload = {
        "source": "vhp_cloud_readonly",
        "items": [{"item_code": f"110{i:04d}", "name": "Ayam Fillet Segar Standar Dapur", "vk_preis": 55000.0} for i in range(200)],
    }
    wire_gz, used_gz, raw_len = worker._encode_request_body(large_payload, compress_gzip=True)
    assert used_gz is True
    assert len(wire_gz) < raw_len * 0.25
    assert json.loads(gzip.decompress(wire_gz).decode("utf-8")) == large_payload

    wire_plain, used_plain, raw_len_plain = worker._encode_request_body(large_payload, compress_gzip=False)
    assert used_plain is False
    assert len(wire_plain) == raw_len_plain
    assert json.loads(wire_plain.decode("utf-8")) == large_payload

    # Payload sangat kecil tidak diperbesar oleh overhead header gzip.
    tiny_wire, tiny_used_gz, _ = worker._encode_request_body({"ok": 1}, compress_gzip=True)
    assert tiny_used_gz is False
    assert tiny_wire == b'{"ok":1}'

    captured_requests: list[urllib.request.Request] = []

    class _FakeResp:
        status = 200

        def __enter__(self) -> "_FakeResp":
            return self

        def __exit__(self, *_a: Any) -> None:
            pass

        def read(self) -> bytes:
            return b'{"ok":true,"version":9}'

    class _CapturingOpener:
        def open(self, req: urllib.request.Request, timeout: int = 60) -> _FakeResp:
            captured_requests.append(req)
            return _FakeResp()

    with patch.object(worker, "_build_url_opener", return_value=_CapturingOpener()):
        code_gz, body_gz = worker._http_json_request(
            url="http://127.0.0.1:3001/api/ingest/vhp-cloud",
            method="POST",
            bearer_secret="secret-test-value",
            payload=large_payload,
            compress_gzip=True,
        )
        code_raw, body_raw = worker._http_json_request(
            url="http://127.0.0.1:3001/api/ingest/vhp-cloud",
            method="POST",
            bearer_secret="secret-test-value",
            payload=large_payload,
            compress_gzip=False,
        )
        # preencoded_body harus dipakai langsung tanpa memanggil _encode_request_body ulang.
        with patch.object(worker, "_encode_request_body", side_effect=AssertionError("tidak boleh double-encode")):
            code_pre, body_pre = worker._http_json_request(
                url="http://127.0.0.1:3001/api/ingest/vhp-cloud",
                method="POST",
                bearer_secret="secret-test-value",
                payload=large_payload,
                preencoded_body=(wire_gz, True),
            )

    assert code_gz == 200 and body_gz["ok"] is True
    assert code_raw == 200 and body_raw["ok"] is True
    assert code_pre == 200 and body_pre["ok"] is True
    assert captured_requests[0].get_header("Content-encoding") == "gzip"
    assert captured_requests[0].get_header("Content-type") == "application/json"
    assert isinstance(captured_requests[0].data, bytes)
    assert json.loads(gzip.decompress(captured_requests[0].data).decode("utf-8")) == large_payload
    assert captured_requests[1].get_header("Content-encoding") is None
    assert isinstance(captured_requests[1].data, bytes)
    assert json.loads(captured_requests[1].data.decode("utf-8")) == large_payload
    assert captured_requests[2].get_header("Content-encoding") == "gzip"
    assert captured_requests[2].data == wire_gz

    # HTTP 413 dan 415 wajib gagal cepat tanpa retry.
    for err_code in (413, 415):
        attempts = {"n": 0}

        class _ErrOpener:
            def open(self, req: urllib.request.Request, timeout: int = 60) -> Any:
                attempts["n"] += 1
                raise urllib.error.HTTPError(req.full_url, err_code, "ClientErr", {}, io.BytesIO(b'{"ok":false}'))

        with patch.object(worker, "_build_url_opener", return_value=_ErrOpener()):
            rc, _rb = worker._http_json_request(
                url="http://127.0.0.1:3001/api/ingest/vhp-cloud",
                method="POST",
                bearer_secret="secret-test-value",
                payload={"x": 1},
                retries=3,
            )
        assert rc == err_code
        assert attempts["n"] == 1

    # Flag CLI --no-gzip tersedia dan default-nya False (gzip aktif).
    assert worker.build_arg_parser().parse_args([]).no_gzip is False
    assert worker.build_arg_parser().parse_args(["--no-gzip"]).no_gzip is True


def test_worker_smart_pulse_skips_synced_pnl_and_report_archive_but_self_heals_stale(tmp_path: Path) -> None:
    """Pada mode smart_pulse_only (slot 01.17 WIB sebelum Night Audit maju), pnl & report-archive yang sudah tersinkron bersih dilewati, tetapi tetap otomatis ditarik ulang bila belum lengkap/basi."""
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()

    synced_status: dict[str, Any] = {
        "ok": True,
        "version": 30,
        "streams": {
            "fo-turnover": {
                "status": "ok",
                "periodEnd": "2026-12-16",
                "businessDate": "2026-12-17",
                "summary": {
                    "revenue_open_day": False,
                    "last_backfill": {
                        "period_start": "2026-11-01",
                        "period_end": "2026-11-30",
                        "synced_at": "2026-12-10T02:00:00.000Z",
                        "fo_fingerprint": "nov-fo-fp",
                    },
                },
            },
            "pos-journal": {"status": "ok", "periodEnd": "2026-12-16", "businessDate": "2026-12-17", "summary": {}},
            "fo-journal": {"status": "ok", "periodEnd": "2026-12-16", "businessDate": "2026-12-17", "summary": {}},
            "receiving": {
                "status": "ok",
                "periodEnd": "2026-12-16",
                "businessDate": "2026-12-17",
                "summary": {
                    "last_backfill": {
                        "period_start": "2026-11-01",
                        "period_end": "2026-11-30",
                        "synced_at": "2026-12-10T02:00:00.000Z",
                        "gl_posted": True,
                        "receiving_source": "rcv_to_gl",
                    }
                },
            },
            "pnl": {
                "status": "ok",
                "periodEnd": "2026-12-16",
                "businessDate": "2026-12-17",
                "summary": {
                    "business_date": "2026-12-17",
                    "pnl_hash": "abc123pnlhash",
                    "closing_dates": {"accounting_close": "2026-11-30"},
                    "closed_months": ["2026-10", "2026-11"],
                },
            },
            "report-archive": {
                "status": "ok",
                "periodEnd": "2026-12-16",
                "businessDate": "2026-12-17",
                "summary": {
                    "business_date": "2026-12-17",
                    "accounting_close_date": "2026-11-30",
                    "daily_hash": "dhash1",
                    "gl_master_hash": "ghash1",
                    "daily_synced_period_end": "2026-12-16",
                    "daily_synced_business_date": "2026-12-17",
                    "gl_master_synced_period_end": "2026-12-16",
                    "gl_master_synced_business_date": "2026-12-17",
                },
            },
        },
    }

    assert worker._is_pnl_synced_for_pulse(synced_status, "2026-12-17", "2026-12-16") is True
    assert worker._is_report_archive_synced_for_pulse(synced_status, "2026-12-17", "2026-12-16") is True

    # Self-healing edge cases: bila businessDate tertinggal, hash hilang/parsial, status != ok,
    # atau POST gl_master gagal setelah POST daily sukses (gl_master_hash warisan kemarin tetapi tanggalnya tertinggal) -> wajib False!
    assert worker._is_pnl_synced_for_pulse(synced_status, "2026-12-18", "2026-12-16") is False
    assert worker._is_pnl_synced_for_pulse(synced_status, "2026-12-17", "2026-12-17") is False
    partial_ra = json.loads(json.dumps(synced_status))
    del partial_ra["streams"]["report-archive"]["summary"]["gl_master_hash"]
    assert worker._is_report_archive_synced_for_pulse(partial_ra, "2026-12-17", "2026-12-16") is False
    stale_gl_half_ra = json.loads(json.dumps(synced_status))
    stale_gl_half_ra["streams"]["report-archive"]["summary"]["gl_master_synced_period_end"] = "2026-12-15"
    stale_gl_half_ra["streams"]["report-archive"]["summary"]["gl_master_synced_business_date"] = "2026-12-16"
    assert worker._is_report_archive_synced_for_pulse(stale_gl_half_ra, "2026-12-17", "2026-12-16") is False
    missing_gl_ts_ra = json.loads(json.dumps(synced_status))
    del missing_gl_ts_ra["streams"]["report-archive"]["summary"]["gl_master_synced_period_end"]
    del missing_gl_ts_ra["streams"]["report-archive"]["summary"]["gl_master_synced_business_date"]
    assert worker._is_report_archive_synced_for_pulse(missing_gl_ts_ra, "2026-12-17", "2026-12-16") is False
    # Kompatibilitas baris legacy sebelum metadata per-bagian ada (keduanya tidak punya field *_synced_*): tetap True.
    legacy_ra = json.loads(json.dumps(synced_status))
    for k in (
        "daily_synced_period_end",
        "daily_synced_business_date",
        "gl_master_synced_period_end",
        "gl_master_synced_business_date",
    ):
        del legacy_ra["streams"]["report-archive"]["summary"][k]
    assert worker._is_report_archive_synced_for_pulse(legacy_ra, "2026-12-17", "2026-12-16") is True
    err_pnl = json.loads(json.dumps(synced_status))
    err_pnl["streams"]["pnl"]["status"] = "partial"
    assert worker._is_pnl_synced_for_pulse(err_pnl, "2026-12-17", "2026-12-16") is False

    # Jalankan run_sync_cycle penuh: pnl, report-archive, dan prev_month_receiving_reconcile (Nov sudah tutup buku) wajib dilewati 100%!
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    pnl_calls = {"n": 0}
    ra_calls = {"n": 0}
    posted: list[dict[str, Any]] = []

    def fake_http(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 200, synced_status
        assert payload is not None
        posted.append(payload)
        return 200, {"ok": True, "version": 30 + len(posted)}

    args = worker.build_arg_parser().parse_args(
        [
            "--streams",
            "fo-turnover,pos-journal,fo-journal,receiving,occupancy,pnl,report-archive,inventory-transfers",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
            "--smart-incremental",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-17", "2026-12-01", "2026-12-16")),
        patch.object(worker, "_utc_now", return_value=worker.datetime(2026, 12, 17, 18, 17, tzinfo=worker.UTC)),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.object(
            worker,
            "fetch_cloud_receiving_gl",
            return_value={"date_from": "2026-12-01", "date_to": "2026-12-17", "items": [], "summary": {"reconciled": True}},
        ),
        patch.object(
            worker,
            "fetch_cloud_inventory_transfers",
            return_value={"date_from": "2026-12-01", "date_to": "2026-12-17", "full_period_covered": True, "items": []},
        ),
        patch.object(
            worker,
            "fetch_cloud_occupancy_snapshot",
            return_value={
                "pii_masked": True,
                "business_date": "2026-12-17",
                "summary": {"total_rooms_registered": 80, "sleeping_rooms": 61, "room_categories": 8, "active_reservations": 10, "in_house": 5, "reserved_future": 5},
            },
        ),
        patch.object(
            worker,
            "fetch_cloud_pnl_snapshot",
            side_effect=lambda *_a, **_k: pnl_calls.__setitem__("n", pnl_calls["n"] + 1),
        ),
        patch.object(
            worker,
            "fetch_cloud_report_archive",
            side_effect=lambda *_a, **_k: ra_calls.__setitem__("n", ra_calls["n"] + 1),
        ),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        results = worker.run_sync_cycle(args)

    assert pnl_calls["n"] == 0
    assert ra_calls["n"] == 0
    assert len(posted) == 1
    assert set(posted[0]["streams"].keys()) == {"receiving", "occupancy", "inventory_transfers"}
    assert results[0]["mode"] == "smart_pulse"
    assert results[0]["pnl_skipped_smart_pulse"] is True
    assert results[1]["mode"] == "report_archive_skipped_smart_pulse"
    assert results[1]["push_status"] == "skipped_synced_smart_pulse"
    assert not any(r.get("mode", "").startswith("prev_month_") for r in results)


def test_worker_prev_month_reconcile_stops_after_accounting_close_and_gl_posted() -> None:
    """Rekonsiliasi 6-jam bulan lalu berhenti otomatis bila gl_posted=True (non-hybrid) DAN sudah melewati accounting_close_date/closed_months, tetapi tetap aktif bila salah satu belum terpenuhi."""
    worker = _load_worker_module()
    requested = ["fo-turnover", "receiving", "inventory-transfers"]
    now = worker.datetime(2026, 12, 18, 2, 17, tzinfo=worker.UTC)

    def _make_status(
        *,
        gl_posted: bool | None = True,
        rcv_source: str | None = "rcv_to_gl",
        acct_close_pnl: str | None = "2026-11-30",
        acct_close_ra: str | None = None,
        closed_months: list[str] | None = None,
        include_rcv_bf: bool = True,
        include_fo_bf: bool = True,
    ) -> dict[str, Any]:
        last_bf: dict[str, Any] = {
            "period_start": "2026-11-01",
            "period_end": "2026-11-30",
            "synced_at": "2026-12-10T02:00:00.000Z",  # 8 hari lalu -> jauh melewati debounce 6 jam
        }
        if gl_posted is not None:
            last_bf["gl_posted"] = gl_posted
        if rcv_source is not None:
            last_bf["receiving_source"] = rcv_source

        streams: dict[str, Any] = {
            "receiving": {"status": "ok", "periodEnd": "2026-12-16", "summary": {"last_backfill": last_bf} if include_rcv_bf else {}},
            "fo-turnover": {
                "status": "ok",
                "periodEnd": "2026-12-16",
                "summary": {
                    "last_backfill": {
                        "period_start": "2026-11-01",
                        "period_end": "2026-11-30",
                        "synced_at": "2026-12-10T02:00:00.000Z",
                    }
                }
                if include_fo_bf
                else {},
            },
        }
        if acct_close_pnl is not None or closed_months is not None:
            streams["pnl"] = {
                "status": "ok",
                "periodEnd": "2026-12-16",
                "summary": {
                    "closing_dates": {"accounting_close": acct_close_pnl} if acct_close_pnl else {},
                    "closed_months": closed_months or [],
                },
            }
        if acct_close_ra is not None:
            streams["report-archive"] = {
                "status": "ok",
                "periodEnd": "2026-12-16",
                "summary": {"accounting_close_date": acct_close_ra},
            }
        return {"ok": True, "version": 40, "streams": streams}

    # 1. Tutup buku penuh lewat pnl.closing_dates.accounting_close -> STOP
    assert worker._should_reconcile_prev_month(_make_status(acct_close_pnl="2026-11-30"), "2026-12-16", requested, now_utc=now) is False
    # 2. Tutup buku penuh lewat report-archive.summary.accounting_close_date -> STOP
    assert worker._should_reconcile_prev_month(_make_status(acct_close_pnl=None, acct_close_ra="2026-11-30"), "2026-12-16", requested, now_utc=now) is False
    # 3. Tutup buku penuh lewat pnl.summary.closed_months -> STOP
    assert worker._should_reconcile_prev_month(_make_status(acct_close_pnl=None, closed_months=["2026-10", "2026-11"]), "2026-12-16", requested, now_utc=now) is False

    # 4. Batas gagal-aman (wajib TETAP rekonsiliasi = True):
    # a) gl_posted masih False meski accounting_close sudah 2026-11-30
    assert worker._should_reconcile_prev_month(_make_status(gl_posted=False, rcv_source="live_stock_in"), "2026-12-16", requested, now_utc=now) is True
    # b) receiving_source masih hybrid meski gl_posted=True
    assert worker._should_reconcile_prev_month(_make_status(gl_posted=True, rcv_source="hybrid"), "2026-12-16", requested, now_utc=now) is True
    # c) accounting_close belum melewati bulan lalu (masih 2026-10-31 saat prev_end = 2026-11-30)
    assert worker._should_reconcile_prev_month(_make_status(acct_close_pnl="2026-10-31", closed_months=["2026-10"]), "2026-12-16", requested, now_utc=now) is True
    # d) receiving belum punya last_backfill sama sekali
    assert worker._should_reconcile_prev_month(_make_status(include_rcv_bf=False), "2026-12-16", requested, now_utc=now) is True
    # e) legacy last_backfill tanpa flag gl_posted
    assert worker._should_reconcile_prev_month(_make_status(gl_posted=None, rcv_source=None), "2026-12-16", requested, now_utc=now) is True
    # f) fo-turnover diminta tetapi belum pernah direkonsiliasi (mis. hanya tombol Tarik Data Sekarang yang pernah menarik receiving) -> wajib True!
    assert worker._should_reconcile_prev_month(_make_status(include_fo_bf=False), "2026-12-16", requested, now_utc=now) is True
    # g) tombol manual Tarik Data Sekarang (tanpa fo-turnover) pada bulan tutup buku penuh -> STOP (hemat waktu & kuota)
    manual_streams = ["receiving", "inventory-transfers", "inventory-master", "pos-recipes", "pos-journal", "inventory-audit"]
    assert worker._should_reconcile_prev_month(_make_status(include_fo_bf=False), "2026-12-16", manual_streams, now_utc=now) is False


def test_worker_multi_month_backfill_refreshes_audit_after_last_chunk(tmp_path: Path) -> None:
    """Pada backfill lintas bulan (2 chunk), audit awal ditarik setelah chunk 0 dan disegarkan ulang setelah chunk 1 agar tidak basi."""
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    call_log: list[str] = []
    ver = {"v": 1}

    def fake_tr(_conn: Any, _settings: Any, *, date_from: str, date_to: str) -> dict[str, Any]:
        call_log.append(f"tr:{date_from}..{date_to}")
        return {"date_from": date_from, "date_to": date_to, "full_period_covered": True, "items": []}

    def fake_aud(_conn: Any, _settings: Any, *, period_month: str | None = None) -> dict[str, Any]:
        call_log.append("aud")
        return {"business_date": "2026-12-10", "period_month": period_month or "2026-12-01", "full_vhp_snapshot": True, "balances": []}

    def fake_http(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        ver["v"] += 1
        return 200, {"ok": True, "version": ver["v"]}

    args = worker.build_arg_parser().parse_args(
        [
            "--date-from",
            "2026-11-01",
            "--date-to",
            "2026-12-09",
            "--chunk-by-month",
            "--streams",
            "inventory-transfers,inventory-audit",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-10", "2026-11-01", "2026-12-09")),
        patch.object(worker, "fetch_cloud_inventory_transfers", side_effect=fake_tr),
        patch.object(worker, "fetch_cloud_inventory_audit", side_effect=fake_aud),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        worker.run_sync_cycle(args)

    assert call_log == ["tr:2026-11-01..2026-11-30", "aud", "tr:2026-12-01..2026-12-09", "aud"]


def test_worker_skips_opening_hints_when_vhp_audit_month_differs_from_chunk_month(tmp_path: Path) -> None:
    """Pada tgl 1-8 sebelum VHP tutup bulan lalu (anf-best-dat masih bulan lama), opening_hints bulan lama tidak boleh ditempelkan ke chunk bulan baru."""
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    posted: list[dict[str, Any]] = []
    ver = {"v": 1}

    def fake_tr(_conn: Any, _settings: Any, *, date_from: str, date_to: str) -> dict[str, Any]:
        return {"date_from": date_from, "date_to": date_to, "full_period_covered": True, "items": []}

    def fake_aud(_conn: Any, _settings: Any, *, period_month: str | None = None) -> dict[str, Any]:
        return {
            "business_date": "2027-01-03",
            "period_month": "2026-12-01",
            "full_vhp_snapshot": True,
            "balances": [
                {"store_no": "01", "item_code": "1100001", "opening_qty": 99.0, "in_qty": 0.0, "out_qty": 0.0, "actual_qty": 99.0}
            ],
        }

    def fake_http(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 200, {"ok": True, "version": ver["v"], "streams": {}}
        assert payload is not None
        posted.append(payload)
        ver["v"] += 1
        return 200, {"ok": True, "version": ver["v"]}

    args = worker.build_arg_parser().parse_args(
        ["--streams", "inventory-transfers,inventory-audit", "--target-url", "http://127.0.0.1:3001/api/ingest/vhp-cloud", "--smart-incremental"]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2027-01-03", "2027-01-01", "2027-01-02")),
        patch.object(worker, "fetch_cloud_inventory_transfers", side_effect=fake_tr),
        patch.object(worker, "fetch_cloud_inventory_audit", side_effect=fake_aud),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        worker.run_sync_cycle(args)

    assert len(posted) == 2
    assert "opening_hints" not in posted[0], "opening_hints Des 2026 tidak boleh ditempelkan ke chunk Jan 2027"
    assert posted[1]["streams"]["inventory_audit"]["period_month"] == "2026-12-01"


def test_fetch_cloud_inventory_audit_marks_partial_close_when_food_and_bev_disagree_on_anf_best_dat() -> None:
    """Pada tgl 1-8 saat Close Inventory parsial (Food sudah 2027-01-01, Bev/Material masih 2026-12-01), full_vhp_snapshot WAJIB False agar stok awal tidak rusak."""
    from types import SimpleNamespace
    from vhp_linux.cloud_client import fetch_cloud_inventory_audit

    safe_settings = SimpleNamespace(cloud_readonly=True)

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, _params in calls:
            if proc == "read-todaybl.p":
                out[key] = {"to-day": "2027-01-06"}
            elif proc == "dump-l-bestandbl.p":
                out[key] = {
                    "t-l-bestand": [
                        # Food (11xxxxx) sudah tutup bulan ke 2027-01-01
                        {"lager-nr": 1, "artnr": 1100001, "anf-best-dat": "2027-01-01", "anz-anf-best": 12.0, "anz-eingang": 2.0, "anz-ausgang": 0.0},
                        {"lager-nr": 3, "artnr": 1104002, "anf-best-dat": "2027-01-01", "anz-anf-best": 4.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                        {"lager-nr": 29, "artnr": 1108010, "anf-best-dat": "2027-01-01", "anz-anf-best": 5.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                        # Beverage (22xxxxx) & Material (33xxxxx) BELUM tutup bulan (masih 2026-12-01 -> anz-anf-best adalah stok 30 Nov!)
                        {"lager-nr": 23, "artnr": 2201058, "anf-best-dat": "2026-12-01", "anz-anf-best": 9.0, "anz-eingang": 1.0, "anz-ausgang": 3.0},
                        {"lager-nr": 31, "artnr": 3324036, "anf-best-dat": "2026-12-01", "anz-anf-best": 6.0, "anz-eingang": 0.0, "anz-ausgang": 1.0},
                    ]
                }
            elif proc == "dump-l-opbl.p":
                out[key] = {"t-l-op": []}
        return out

    with (
        patch("vhp_linux.cloud_client._require_cloud_live_prerequisites", return_value=None),
        patch("vhp_linux.cloud_client._ensure_cloud_operator_verified", return_value={"ok": True}),
        patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch),
    ):
        aud = fetch_cloud_inventory_audit(None, safe_settings, period_month=None)  # type: ignore[arg-type]

    assert aud["period_month"] == "2027-01-01"
    assert aud["full_vhp_snapshot"] is False
    assert aud["summary"]["partial_close_in_progress"] is True


def test_fetch_cloud_inventory_audit_marks_partial_close_in_reverse_and_carries_forward_dormant_rows() -> None:
    """Reverse partial close (Bev sudah Jan, Food masih Des) -> full_vhp_snapshot=False; baris dormant 2024 bersaldo bersih 0 tidak boleh bocor sebagai opening_qty."""
    from types import SimpleNamespace
    from vhp_linux.cloud_client import fetch_cloud_inventory_audit

    safe_settings = SimpleNamespace(cloud_readonly=True)

    # 1. Reverse partial close (Food masih Des mayoritas, Bev sudah Jan) -> full_vhp_snapshot=False
    def fake_batch_reverse(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, _params in calls:
            if proc == "read-todaybl.p":
                out[key] = {"to-day": "2027-01-02"}
            elif proc == "dump-l-bestandbl.p":
                out[key] = {
                    "t-l-bestand": [
                        {"lager-nr": 1, "artnr": 1100001, "anf-best-dat": "2026-12-01", "anz-anf-best": 10.0, "anz-eingang": 5.0, "anz-ausgang": 2.0},
                        {"lager-nr": 3, "artnr": 1104002, "anf-best-dat": "2026-12-01", "anz-anf-best": 3.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                        {"lager-nr": 23, "artnr": 2201058, "anf-best-dat": "2027-01-01", "anz-anf-best": 7.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                    ]
                }
            elif proc == "dump-l-opbl.p":
                out[key] = {"t-l-op": []}
        return out

    with (
        patch("vhp_linux.cloud_client._require_cloud_live_prerequisites", return_value=None),
        patch("vhp_linux.cloud_client._ensure_cloud_operator_verified", return_value={"ok": True}),
        patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch_reverse),
    ):
        aud_rev = fetch_cloud_inventory_audit(None, safe_settings, period_month=None)  # type: ignore[arg-type]

    assert aud_rev["period_month"] == "2026-12-01"
    assert aud_rev["full_vhp_snapshot"] is False

    # 2. Normal full close + baris dormant 2024 (net 0 vs net 3) + 1 baris nyasar 2026-11-01 di antara >=12 baris 2026-12-01 -> full_vhp_snapshot=True
    def fake_batch_dormant(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, proc, _params in calls:
            if proc == "read-todaybl.p":
                out[key] = {"to-day": "2026-12-18"}
            elif proc == "dump-l-bestandbl.p":
                rows = [
                    {"lager-nr": 1, "artnr": 1100001 + i, "anf-best-dat": "2026-12-01", "anz-anf-best": 5.0, "anz-eingang": 0.0, "anz-ausgang": 0.0}
                    for i in range(12)
                ]
                rows.extend([
                    # 1 baris nyasar bulan lalu di antara 12 baris aktif grup 1 -> tidak boleh melumpuhkan full_vhp_snapshot
                    {"lager-nr": 99, "artnr": 1199991, "anf-best-dat": "2026-11-01", "anz-anf-best": 2.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                    # Baris dormant 2024 bersaldo bersih 0 (5 - 5 = 0) -> TIDAK boleh bocor sebagai opening_qty=5!
                    {"lager-nr": 23, "artnr": 2200008, "anf-best-dat": "2024-05-01", "anz-anf-best": 5.0, "anz-eingang": 0.0, "anz-ausgang": 5.0},
                    # Baris dormant 2024 yang masih punya stok riil 3 -> carried-forward opening_qty=3
                    {"lager-nr": 23, "artnr": 2201058, "anf-best-dat": "2024-05-01", "anz-anf-best": 3.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                    # Grup 2 & 3 dominan 2026-12-01
                    {"lager-nr": 23, "artnr": 2201202, "anf-best-dat": "2026-12-01", "anz-anf-best": 1.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                    {"lager-nr": 23, "artnr": 2201203, "anf-best-dat": "2026-12-01", "anz-anf-best": 2.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                    {"lager-nr": 31, "artnr": 3324036, "anf-best-dat": "2026-12-01", "anz-anf-best": 4.0, "anz-eingang": 0.0, "anz-ausgang": 0.0},
                ])
                out[key] = {"t-l-bestand": rows}
            elif proc == "dump-l-opbl.p":
                out[key] = {"t-l-op": []}
        return out

    with (
        patch("vhp_linux.cloud_client._require_cloud_live_prerequisites", return_value=None),
        patch("vhp_linux.cloud_client._ensure_cloud_operator_verified", return_value={"ok": True}),
        patch("vhp_linux.cloud_client._call_cloud_readonly_batch", side_effect=fake_batch_dormant),
    ):
        aud_clean = fetch_cloud_inventory_audit(None, safe_settings, period_month=None)  # type: ignore[arg-type]

    assert aud_clean["period_month"] == "2026-12-01"
    assert aud_clean["full_vhp_snapshot"] is True
    by_key = {(b["store_no"], b["item_code"]): b for b in aud_clean["balances"]}
    assert ("23", "2200008") not in by_key, "Baris dormant 2024 net 0 (5 - 5) tidak boleh bocor sebagai opening_qty=5"
    assert by_key[("23", "2201058")]["opening_qty"] == 3.0


def test_worker_skips_opening_hints_when_audit_is_partial_close(tmp_path: Path) -> None:
    """Saat full_vhp_snapshot=False (Close Inventory parsial), worker TIDAK boleh menempelkan opening_hints meski bulan cocok."""
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    posted: list[dict[str, Any]] = []
    ver = {"v": 1}

    def fake_tr(_conn: Any, _settings: Any, *, date_from: str, date_to: str) -> dict[str, Any]:
        return {"date_from": date_from, "date_to": date_to, "full_period_covered": True, "items": []}

    def fake_aud(_conn: Any, _settings: Any, *, period_month: str | None = None) -> dict[str, Any]:
        return {
            "business_date": "2027-01-06",
            "period_month": "2027-01-01",
            "full_vhp_snapshot": False,
            "balances": [
                {"store_no": "23", "item_code": "2201058", "opening_qty": 9.0, "in_qty": 0.0, "out_qty": 0.0, "actual_qty": 9.0}
            ],
        }

    def fake_http(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 200, {"ok": True, "version": ver["v"], "streams": {}}
        assert payload is not None
        posted.append(payload)
        ver["v"] += 1
        return 200, {"ok": True, "version": ver["v"]}

    args = worker.build_arg_parser().parse_args(
        ["--streams", "inventory-transfers,inventory-audit", "--target-url", "http://127.0.0.1:3001/api/ingest/vhp-cloud", "--smart-incremental"]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2027-01-06", "2027-01-01", "2027-01-05")),
        patch.object(worker, "fetch_cloud_inventory_transfers", side_effect=fake_tr),
        patch.object(worker, "fetch_cloud_inventory_audit", side_effect=fake_aud),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        worker.run_sync_cycle(args)

    assert len(posted) == 2
    assert "opening_hints" not in posted[0], "opening_hints tidak boleh ditempelkan saat Close Inventory parsial (full_vhp_snapshot=False)"
    assert posted[1]["streams"]["inventory_audit"]["full_vhp_snapshot"] is False


def test_build_live_room_day_from_cloud_counts_non_ooo_house_use_day_use_and_sharers_without_pii() -> None:
    """Agregasi kamar live open-day wajib cocok 1:1 dengan VHP (sleeping, OOO, Paid/Comp/House Use, Day-Use, sharer) dan bebas PII."""
    from vhp_linux.cloud_client import _build_live_room_day_from_cloud

    categories = [
        {"zikatnr": 1, "kurzbez": "BV", "bezeichnung": "BADUY VILLA", "maxzimanz": 12},
        {"zikatnr": 2, "kurzbez": "BC", "bezeichnung": "BADUY CONDO", "maxzimanz": 12},
        {"zikatnr": 3, "kurzbez": "KV", "bezeichnung": "KRAKATAU VILLA", "maxzimanz": 6},
        {"zikatnr": 5, "kurzbez": "KVB", "bezeichnung": "KRAKATAU VILLA B", "maxzimanz": 11},
        {"zikatnr": 6, "kurzbez": "SRD", "bezeichnung": "SANGHYANG DELUXE", "maxzimanz": 22},
        {"zikatnr": 7, "kurzbez": "BS", "bezeichnung": "BADUY SUITE", "maxzimanz": 5},
    ]
    rooms = [
        {"zinr": "101", "zikatnr": 6, "sleeping": True, "zistatus": 5},
        {"zinr": "102", "zikatnr": 6, "sleeping": True, "zistatus": 5},
        {"zinr": "103", "zikatnr": 6, "sleeping": True, "zistatus": 5},
        {"zinr": "210", "zikatnr": 6, "sleeping": True, "zistatus": 2},
        {"zinr": "305", "zikatnr": 3, "sleeping": True, "zistatus": 5},
        {"zinr": "310", "zikatnr": 3, "sleeping": True, "zistatus": 6},  # OOO via zistatus=6
        {"zinr": "311", "zikatnr": 5, "sleeping": True, "zistatus": 0},  # OOO via outorder betriebsnr=0
        {"zinr": "312", "zikatnr": 5, "sleeping": True, "zistatus": 7},  # Off-market (betriebsnr=2) bukan OOO
        {"zinr": "529", "zikatnr": 2, "sleeping": True, "zistatus": 5},
        {"zinr": "502", "zikatnr": 7, "sleeping": True, "zistatus": 0},
        {"zinr": "518", "zikatnr": 1, "sleeping": False, "zistatus": 5},  # Mess staf (non-sleeping)
    ]
    outorder_rows = [
        {"zinr": "311", "gespstart": "2026-12-18", "gespende": "2026-12-19", "betriebsnr": 0},
        {"zinr": "312", "gespstart": "2026-12-18", "gespende": "2026-12-19", "betriebsnr": 2},
    ]
    segments = [
        {"segmentcode": 2, "bezeich": "WALK IN", "betriebsnr": 0},
        {"segmentcode": 90, "bezeich": "COMPLIMENT", "betriebsnr": 1},
        {"segmentcode": 91, "bezeich": "HOUSE USE", "betriebsnr": 2},
    ]
    active_reslines = [
        # 101: Paid arrival + 1 sharer (resstatus=13) yang hanya menambah pax & rate tanpa menggandakan kamar
        {"resnr": 1001, "reslinnr": 1, "zinr": "101", "zikatnr": 6, "active-flag": 1, "resstatus": 6, "ankunft": "2026-12-18", "abreise": "2026-12-19", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 500000, "name": "RAHASIA TAMU"},
        {"resnr": 1001, "reslinnr": 2, "zinr": "101", "zikatnr": 6, "active-flag": 1, "resstatus": 13, "ankunft": "2026-12-18", "abreise": "2026-12-19", "erwachs": 1, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 0, "name": "SHARER TAMU"},
        # 102: Compliment stay-over
        {"resnr": 1002, "reslinnr": 1, "zinr": "102", "zikatnr": 6, "active-flag": 1, "resstatus": 6, "ankunft": "2026-12-17", "abreise": "2026-12-19", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 0, "name": "COMP TAMU"},
        # 103: House Use pada kamar tamu sleeping SRD
        {"resnr": 1003, "reslinnr": 1, "zinr": "103", "zikatnr": 6, "active-flag": 1, "resstatus": 6, "ankunft": "2026-12-16", "abreise": "2026-12-20", "erwachs": 0, "kind1": 0, "kind2": 0, "gratis": 1, "zimmeranz": 1, "zipreis": 0, "name": "STAF HOUSE USE"},
        # 305: Paid KV arrival
        {"resnr": 1004, "reslinnr": 1, "zinr": "305", "zikatnr": 3, "active-flag": 1, "resstatus": 6, "ankunft": "2026-12-18", "abreise": "2026-12-20", "erwachs": 4, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 1300000, "name": "TAMU KV"},
        # 518: House Use kamar mess non-sleeping BV -> masuk unmapped_house_use_rooms, bukan house_use_by_type
        {"resnr": 1005, "reslinnr": 1, "zinr": "518", "zikatnr": 1, "active-flag": 1, "resstatus": 6, "ankunft": "2026-06-02", "abreise": "2026-12-31", "erwachs": 0, "kind1": 0, "kind2": 0, "gratis": 3, "zimmeranz": 1, "zipreis": 0, "name": "MESS STAF"},
        # Reservasi masa depan (active-flag=0) tidak boleh dihitung sebagai terisi
        {"resnr": 1099, "reslinnr": 1, "zinr": "502", "zikatnr": 7, "active-flag": 0, "resstatus": 1, "ankunft": "2026-12-19", "abreise": "2026-12-20", "erwachs": 4, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 1700000, "name": "FUTURE"},
    ]
    day_use_reslines = [
        # 210: Day-Use yang sudah check-out di hari yang sama (2026-12-18)
        {"resnr": 1006, "reslinnr": 1, "zinr": "210", "zikatnr": 6, "active-flag": 2, "resstatus": 8, "ankunft": "2026-12-18", "abreise": "2026-12-18", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 300000, "name": "DAY USE TAMU"},
    ]
    seg_by_resnr = {1001: 2, 1002: 90, 1003: 91, 1004: 2, 1005: 91, 1006: 2}

    day = _build_live_room_day_from_cloud(
        ci_date="2026-12-18",
        categories=categories,
        rooms=rooms,
        outorder_rows=outorder_rows,
        active_reslines=active_reslines,
        day_use_reslines=day_use_reslines,
        segments=segments,
        segment_by_resnr=seg_by_resnr,
    )

    assert day["date"] == "2026-12-18"
    assert day["hotel_ci_date"] == "2026-12-18"
    # Kapasitas sleeping non-OOO: SRD=4, KV+KVB=4 (2 OOO: 310 & 311 -> 2 avail), BC=1, BS=1 -> saleable=10, ooo=2, avail=8
    assert day["saleable_total"] == 10
    assert day["ooo_total"] == 2
    assert day["available_total"] == 8
    assert day["saleable_by_type"]["krakatau"] == 4
    assert day["ooo_by_type"]["krakatau"] == 2
    assert day["available_by_type"]["krakatau"] == 2
    # Terisi: Paid=3 (101, 210 DU, 305), Comp=1 (102), House Use=2 (103 SRD + 518 unmapped)
    assert day["paid_total"] == 3
    assert day["day_use_total"] == 1
    assert day["paid_by_type"]["sanghyang_deluxe"] == 2  # 101 + 210 (bukan 3 karena sharer 101 tidak menggandakan kamar)
    assert day["paid_by_type"]["krakatau"] == 1
    assert day["comp_total"] == 1
    assert day["comp_by_type"]["sanghyang_deluxe"] == 1
    assert day["house_use_total"] == 2
    assert day["house_use_by_type"]["sanghyang_deluxe"] == 1
    assert day["unmapped_house_use_rooms"] == 1
    assert day["arrivals_total"] == 3  # 101, 210, 305
    assert day["stay_over_total"] == 1  # 102
    assert day["paid_pax"] == 11  # 101(2+1) + 102(2) + 305(4) + 210(2)
    assert day["total_pax"] == 15  # 11 + 103(1) + 518(3)
    assert day["room_revenue_local"] == 2_100_000.0
    serialized = json.dumps(day)
    assert "RAHASIA" not in serialized
    assert "SHARER" not in serialized
    assert "MESS STAF" not in serialized


def test_worker_manual_sync_forwards_live_room_day_and_catches_up_report_archive_daily_without_gl_master(tmp_path: Path) -> None:
    """Stream occupancy meneruskan live_room_day bersih tanpa PII, dan report-archive-daily hanya menarik NiteHist harian saat tertinggal (skip saat mutakhir, tanpa GL BS/master)."""
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    sample_live_day = {
        "date": "2026-12-18",
        "hotel_ci_date": "2026-12-18",
        "paid_by_type": {"krakatau": 2, "krakatau_suite": 0, "sanghyang_deluxe": 9, "sanghyang_suite": 0, "baduy_condo": 3, "baduy_suite": 5},
        "arrivals_by_type": {"krakatau": 2, "krakatau_suite": 0, "sanghyang_deluxe": 9, "sanghyang_suite": 0, "baduy_condo": 3, "baduy_suite": 5},
        "comp_by_type": {"krakatau": 0, "krakatau_suite": 0, "sanghyang_deluxe": 0, "sanghyang_suite": 0, "baduy_condo": 0, "baduy_suite": 0},
        "house_use_by_type": {"krakatau": 0, "krakatau_suite": 0, "sanghyang_deluxe": 0, "sanghyang_suite": 0, "baduy_condo": 0, "baduy_suite": 0},
        "saleable_by_type": {"krakatau": 17, "krakatau_suite": 3, "sanghyang_deluxe": 22, "sanghyang_suite": 2, "baduy_condo": 12, "baduy_suite": 5},
        "ooo_by_type": {"krakatau": 1, "krakatau_suite": 1, "sanghyang_deluxe": 0, "sanghyang_suite": 0, "baduy_condo": 2, "baduy_suite": 0},
        "available_by_type": {"krakatau": 16, "krakatau_suite": 2, "sanghyang_deluxe": 22, "sanghyang_suite": 2, "baduy_condo": 10, "baduy_suite": 5},
        "saleable_total": 61,
        "ooo_total": 4,
        "available_total": 57,
        "unmapped_paid_rooms": 0,
        "unmapped_house_use_rooms": 4,
        "paid_total": 19,
        "day_use_total": 0,
        "arrivals_total": 19,
        "stay_over_total": 0,
        "comp_total": 0,
        "house_use_total": 4,
        "paid_pax": 52,
        "total_pax": 61,
        "room_revenue_local": 19_000_000.0,
        "guest_name": "SHOULD_BE_STRIPPED",
    }

    # Skenario A: report-archive harian SUDAH di 2026-12-17 == resolved_to -> report-archive-daily dilewati 100%, occupancy tetap kirim live_room_day!
    posted_a: list[dict[str, Any]] = []
    ra_calls_a: list[dict[str, Any]] = []

    def fake_http_a(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 200, {
                "ok": True,
                "version": 40,
                "streams": {
                    "pos-journal": {"status": "ok", "periodEnd": "2026-12-17", "businessDate": "2026-12-18", "summary": {}},
                    "receiving": {
                        "status": "ok",
                        "periodEnd": "2026-12-17",
                        "businessDate": "2026-12-18",
                        "summary": {
                            "last_backfill": {
                                "period_start": "2026-11-01",
                                "period_end": "2026-11-30",
                                "synced_at": "2026-12-17T10:04:35.213Z",
                                "gl_posted": True,
                                "receiving_source": "rcv_to_gl",
                            }
                        },
                    },
                    "pnl": {
                        "status": "ok",
                        "periodEnd": "2026-12-17",
                        "businessDate": "2026-12-18",
                        "summary": {"closed_months": ["2026-11"]},
                    },
                    "report-archive": {
                        "status": "ok",
                        "periodEnd": "2026-12-17",
                        "businessDate": "2026-12-18",
                        "summary": {"daily_synced_period_end": "2026-12-17"},
                    },
                },
            }
        assert payload is not None
        posted_a.append(payload)
        return 200, {"ok": True, "version": 40 + len(posted_a)}

    args = worker.build_arg_parser().parse_args(
        [
            "--streams",
            "receiving,pos-journal,occupancy,report-archive-daily",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
            "--smart-incremental",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-19", "2026-12-01", "2026-12-17")),
        patch.object(worker, "_http_json_request", side_effect=fake_http_a),
        patch.object(
            worker,
            "fetch_cloud_receiving_gl",
            return_value={"date_from": "2026-12-01", "date_to": "2026-12-19", "items": [], "summary": {"reconciled": True}},
        ),
        patch.object(
            worker,
            "fetch_cloud_occupancy_snapshot",
            return_value={
                "pii_masked": True,
                "business_date": "2026-12-19",
                "summary": {"total_rooms_registered": 80, "sleeping_rooms": 61, "room_categories": 8, "active_reservations": 121, "in_house": 23, "reserved_future": 98},
                "live_room_day": sample_live_day,
            },
        ),
        patch.object(
            worker,
            "fetch_cloud_report_archive",
            side_effect=lambda *_a, **kw: ra_calls_a.append(kw) or {},
        ),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        res_a = worker.run_sync_cycle(args)

    assert len(ra_calls_a) == 0, "report-archive-daily wajib dilewati saat daily_synced_period_end >= resolved_to"
    assert len(posted_a) == 1
    occ_sent = posted_a[0]["streams"]["occupancy"]
    assert occ_sent["live_room_day"]["date"] == "2026-12-18"
    assert occ_sent["live_room_day"]["paid_total"] == 19
    assert "SHOULD_BE_STRIPPED" not in json.dumps(occ_sent)
    assert any(r.get("mode") == "report_archive_daily_skipped_up_to_date" for r in res_a)

    # Skenario B: Night Audit baru selesai untuk 2026-12-18 (resolved_to=2026-12-18 > daily_synced_period_end=2026-12-17)
    # -> report-archive-daily menarik ONLY daily (include_daily=True, include_gl_bs=False, include_master=False) tanpa GL BS/master!
    posted_b: list[dict[str, Any]] = []
    ra_calls_b: list[dict[str, Any]] = []

    def fake_ra_b(_conn: Any, _settings: Any, **kw: Any) -> dict[str, Any]:
        ra_calls_b.append(kw)
        return {
            "business_date": "2026-12-19",
            "date_from": kw["date_from"],
            "date_to": kw["date_to"],
            "daily_archives": [{"report_date": "2026-12-18", "nitehist_reports": {"24": ["ok"], "25": ["ok"]}, "out_of_order": [], "resplan_rows": []}],
            "gl_bs_accounts": [],
            "gl_bs_movements": [],
            "gl_vouchers": [],
            "master_snapshot": None,
        }

    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-19", "2026-12-01", "2026-12-18")),
        patch.object(worker, "_http_json_request", side_effect=lambda *, method, payload=None, **_kw: (200, {"ok": True, "version": 40, "streams": {"pos-journal": {"status": "ok", "periodEnd": "2026-12-17", "summary": {}}, "report-archive": {"status": "ok", "periodEnd": "2026-12-17", "summary": {"daily_synced_period_end": "2026-12-17"}}}}) if method == "GET" else (posted_b.append(payload) or (200, {"ok": True, "version": 40 + len(posted_b)}))),
        patch.object(worker, "fetch_cloud_receiving_gl", return_value={"date_from": "2026-12-01", "date_to": "2026-12-19", "items": [], "summary": {"reconciled": True}}),
        patch.object(worker, "fetch_cloud_pos_journal", return_value={"date_from": "2026-12-01", "date_to": "2026-12-18", "items": [], "cancellations": []}),
        patch.object(worker, "fetch_cloud_occupancy_snapshot", return_value={"pii_masked": True, "business_date": "2026-12-19", "summary": {"total_rooms_registered": 80, "sleeping_rooms": 61, "room_categories": 8, "active_reservations": 100, "in_house": 15, "reserved_future": 85}, "live_room_day": {**sample_live_day, "date": "2026-12-19", "hotel_ci_date": "2026-12-19"}}),
        patch.object(worker, "fetch_cloud_report_archive", side_effect=fake_ra_b),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        res_b = worker.run_sync_cycle(args)

    assert len(ra_calls_b) == 1
    assert ra_calls_b[0]["include_daily"] is True
    assert ra_calls_b[0]["include_gl_bs"] is False
    assert ra_calls_b[0]["include_master"] is False
    assert ra_calls_b[0]["date_to"] == "2026-12-18"
    assert any(r.get("mode") == "report_archive_daily_catchup" for r in res_b)


def test_build_live_room_day_excludes_due_out_guests_and_handles_same_room_day_use_plus_overnight() -> None:
    """Tamu due-out pagi (arr < ci_date, dep <= ci_date) tidak boleh dihitung untuk malam ci_date; Day-Use pagi + overnight di kamar sama dihitung 2x, sedangkan sharer Day-Use / zimmeranz=0 tidak menggandakan kamar."""
    from vhp_linux.cloud_client import _build_live_room_day_from_cloud

    categories = [
        {"zikatnr": 6, "kurzbez": "SRD", "bezeichnung": "SANGHYANG DELUXE", "maxzimanz": 22},
    ]
    rooms = [
        {"zinr": "101", "zikatnr": 6, "sleeping": True, "zistatus": 5},
        {"zinr": "102", "zikatnr": 6, "sleeping": True, "zistatus": 5},
        {"zinr": "103", "zikatnr": 6, "sleeping": True, "zistatus": 5},
    ]
    segments = [{"segmentcode": 2, "bezeich": "WALK IN", "betriebsnr": 0}]
    active_reslines = [
        # 102: tamu due-out pagi 19 Des (menginap malam 18 Des, belum check-out jam 09:17) -> WAJIB dikecualikan dari 19 Des!
        {"resnr": 2001, "reslinnr": 1, "zinr": "102", "zikatnr": 6, "active-flag": 1, "resstatus": 6, "ankunft": "2026-12-18", "abreise": "2026-12-19", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 450000, "name": "DUE OUT"},
        # 101: tamu overnight baru check-in sore di kamar yang paginya dipakai Day-Use -> wajib ikut dihitung
        {"resnr": 2002, "reslinnr": 1, "zinr": "101", "zikatnr": 6, "active-flag": 1, "resstatus": 6, "ankunft": "2026-12-19", "abreise": "2026-12-20", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 500000, "name": "OVERNIGHT"},
        # 103: tamu Day-Use yang masih in-house (active-flag=1, arr == dep == ci_date) -> wajib ikut dihitung
        {"resnr": 2003, "reslinnr": 1, "zinr": "103", "zikatnr": 6, "active-flag": 1, "resstatus": 6, "ankunft": "2026-12-19", "abreise": "2026-12-19", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 300000, "name": "INHOUSE DU"},
    ]
    day_use_reslines = [
        # 101: Day-Use pagi yang sudah check-out + baris sharer Day-Use (zimmeranz=0 atau resnr sama)
        {"resnr": 2004, "reslinnr": 1, "zinr": "101", "zikatnr": 6, "active-flag": 2, "resstatus": 8, "ankunft": "2026-12-19", "abreise": "2026-12-19", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 300000, "name": "MORNING DU"},
        {"resnr": 2004, "reslinnr": 2, "zinr": "101", "zikatnr": 6, "active-flag": 2, "resstatus": 8, "ankunft": "2026-12-19", "abreise": "2026-12-19", "erwachs": 1, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 0, "zipreis": 0, "name": "MORNING DU SHARER"},
    ]
    day = _build_live_room_day_from_cloud(
        ci_date="2026-12-19",
        categories=categories,
        rooms=rooms,
        outorder_rows=[],
        active_reslines=active_reslines,
        day_use_reslines=day_use_reslines,
        segments=segments,
        segment_by_resnr={2001: 2, 2002: 2, 2003: 2, 2004: 2},
    )

    # 102 due-out dikecualikan; 101 overnight + 101 morning DU + 103 in-house DU = 3 paid (2 day-use), bukan 5!
    assert day["paid_total"] == 3
    assert day["day_use_total"] == 2
    assert day["paid_by_type"]["sanghyang_deluxe"] == 3
    assert day["arrivals_total"] == 3
    assert day["stay_over_total"] == 0
    assert day["paid_pax"] == 7  # 101 overnight (2) + 103 DU (2) + 101 DU (2+1)
    assert day["room_revenue_local"] == 1_100_000.0


def test_fetch_cloud_occupancy_snapshot_queries_day_use_with_ct58_even_for_occupied_and_turnover_rooms(tmp_path: Path) -> None:
    """fetch_cloud_occupancy_snapshot wajib memakai read-res-linebl.p ct=58 (FOR EACH, bukan ct=57 FIND FIRST)
    agar Day-Use pada kamar yang paginya ada morning check-out (d-1 -> d) dan/atau malamnya ditempati overnight tidak terbuang."""
    from vhp_linux import cloud_client as cc
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    fake_settings = load_settings(data_dir=tmp_path / "data")
    conn = connect_db(fake_settings.db_path)
    seen_calls: list[tuple[str, str, dict[str, Any]]] = []

    def fake_batch(_conn: Any, _settings: Any, calls: list[tuple[str, str, dict[str, Any]]]) -> dict[str, Any]:
        for tag, proc, params in calls:
            seen_calls.append((tag, proc, dict(params)))
        tags = {tag for tag, _, _ in calls}
        if "today" in tags:
            return {
                "today": {"to-day": "2026-12-19"},
                "htp_87": {"t-htparam": [{"fdate": "2026-12-19"}]},
                "zimkateg": {"t-zimkateg": [{"zikatnr": 6, "kurzbez": "SRD", "bezeichnung": "SANGHYANG DELUXE", "maxzimanz": 22}]},
                "zimmer": {"t-zimmer": [{"zinr": "101", "zikatnr": 6, "sleeping": True, "zistatus": 5}]},
                "reslines": {"t-res-line": [{"resnr": 2002, "reslinnr": 1, "zinr": "101", "zikatnr": 6, "active-flag": 1, "resstatus": 6, "ankunft": "2026-12-19", "abreise": "2026-12-20", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 500000, "name": "OVERNIGHT"}]},
                "segments": {"t-segment": [{"segmentcode": 2, "bezeich": "WALK IN", "betriebsnr": 0}]},
            }
        out: dict[str, Any] = {}
        for tag, _proc, params in calls:
            if tag == "du_101":
                # Simulasikan perilaku VHP Cloud nyata: ct=57 (FIND FIRST) hanya mengembalikan morning check-out lama (18->19),
                # sedangkan ct=58 (FOR EACH) mengembalikan SEMUA checkout tgl 19 (morning checkout + Day-Use + sharer Day-Use).
                morning_co = {"resnr": 1999, "reslinnr": 1, "zinr": "101", "zikatnr": 6, "active-flag": 2, "resstatus": 8, "ankunft": "2026-12-18", "abreise": "2026-12-19", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 450000, "name": "MORNING CO"}
                day_use_primary = {"resnr": 2004, "reslinnr": 1, "zinr": "101", "zikatnr": 6, "active-flag": 2, "resstatus": 8, "ankunft": "2026-12-19", "abreise": "2026-12-19", "erwachs": 2, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 300000, "name": "MORNING DU"}
                day_use_sharer = {"resnr": 2004, "reslinnr": 2, "zinr": "101", "zikatnr": 6, "active-flag": 2, "resstatus": 8, "ankunft": "2026-12-19", "abreise": "2026-12-19", "erwachs": 1, "kind1": 0, "kind2": 0, "gratis": 0, "zimmeranz": 1, "zipreis": 0, "name": "MORNING DU SHARER"}
                if params.get("case-type") == 58:
                    out[tag] = {"t-res-line": [morning_co, day_use_primary, day_use_sharer]}
                else:
                    out[tag] = {"t-res-line": [morning_co]}
            elif tag.startswith("rsv_"):
                out[tag] = {"t-reservation": [{"segmentcode": 2}]}
            else:
                out[tag] = {"t-outorder": []}
        return out

    try:
        with (
            patch.object(cc, "_require_cloud_live_prerequisites"),
            patch.object(cc, "_ensure_cloud_operator_verified"),
            patch.object(cc, "_call_cloud_readonly_batch", side_effect=fake_batch),
        ):
            snap = cc.fetch_cloud_occupancy_snapshot(conn, fake_settings, mask_pii=True)
    finally:
        conn.close()

    du_calls = [(tag, proc, params) for tag, proc, params in seen_calls if tag == "du_101"]
    assert len(du_calls) == 1, "du_101 wajib dipanggil walau kamar 101 sedang in-house"
    assert du_calls[0][2]["case-type"] == 58, "Wajib memakai case-type=58 (FOR EACH), bukan 57 (FIND FIRST) yang membuang Day-Use pasca morning check-out"
    assert "read-res-linebl.p(ct=77,58)" in snap["procedures_used"]
    assert snap["live_room_day"]["paid_total"] == 2
    assert snap["live_room_day"]["day_use_total"] == 1
    assert snap["live_room_day"]["paid_pax"] == 5  # overnight(2) + DU primary(2) + DU sharer(1)
    assert snap["live_room_day"]["room_revenue_local"] == 800_000.0


def test_report_archive_daily_does_not_skip_when_status_not_ok_or_only_gl_master_synced(tmp_path: Path) -> None:
    """report-archive-daily tidak boleh melewati penarikan bila status report-archive != ok atau baru gl_master yang sinkron tanpa arsip harian."""
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    for label, bad_ra_state in (
        (
            "status_error",
            {
                "status": "error",
                "periodEnd": "2026-12-18",
                "businessDate": "2026-12-19",
                "summary": {"daily_synced_period_end": "2026-12-18", "daily_hash": "abc"},
            },
        ),
        (
            "gl_master_only_without_daily",
            {
                "status": "ok",
                "periodEnd": "2026-12-18",
                "businessDate": "2026-12-19",
                "summary": {"gl_master_hash": "gl123", "gl_master_synced_period_end": "2026-12-18"},
            },
        ),
    ):
        ra_calls: list[dict[str, Any]] = []
        posted: list[dict[str, Any]] = []

        def fake_http(*, method: str, payload: dict[str, Any] | None = None, _st: dict[str, Any] = bad_ra_state, _p: list[dict[str, Any]] = posted, **_kw: Any):
            if method == "GET":
                return 200, {"ok": True, "version": 50, "streams": {"report-archive": _st}}
            assert payload is not None
            _p.append(payload)
            return 200, {"ok": True, "version": 50 + len(_p)}

        def fake_ra(_conn: Any, _settings: Any, _c: list[dict[str, Any]] = ra_calls, **kw: Any) -> dict[str, Any]:
            _c.append(kw)
            return {
                "business_date": "2026-12-19",
                "date_from": kw["date_from"],
                "date_to": kw["date_to"],
                "daily_archives": [{"report_date": kw["date_to"], "nitehist_reports": {"24": ["ok"], "25": ["ok"]}, "out_of_order": [], "resplan_rows": []}],
                "gl_bs_accounts": [],
                "gl_bs_movements": [],
                "gl_vouchers": [],
                "master_snapshot": None,
            }

        args = worker.build_arg_parser().parse_args(
            [
                "--streams",
                "report-archive-daily",
                "--target-url",
                "http://127.0.0.1:3001/api/ingest/vhp-cloud",
                "--smart-incremental",
            ]
        )
        with (
            patch.object(worker, "load_settings", return_value=fake_settings),
            patch.object(worker, "_ensure_metadata_catalog"),
            patch.object(worker, "_resolve_default_window", return_value=("2026-12-19", "2026-12-01", "2026-12-18")),
            patch.object(worker, "_http_json_request", side_effect=fake_http),
            patch.object(worker, "fetch_cloud_report_archive", side_effect=fake_ra),
            patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
        ):
            res = worker.run_sync_cycle(args)

        assert len(ra_calls) >= 1, f"Kasus {label}: report-archive-daily wajib menarik arsip harian, bukan skip!"
        assert ra_calls[0]["date_from"] == "2026-12-01", f"Kasus {label}: tanpa daily_synced_period_end valid, harus tarik dari awal bulan"
        assert all(c["include_daily"] is True and c["include_gl_bs"] is False and c["include_master"] is False for c in ra_calls)
        assert any(r.get("mode") == "report_archive_daily_catchup" for r in res)


def test_worker_full_sync_mode_pulls_all_streams_reconciles_prev_month_and_handles_first_of_month_intraday(tmp_path: Path) -> None:
    """Mode penuh (tanpa --smart-incremental, dengan --reconcile-prev-month):
    1. Tidak pernah melewatkan katalog, fo-turnover, pnl, maupun report-archive walau server sudah di resolved_to.
    2. --reconcile-prev-month menarik ulang seluruh stream operasional bulan lalu meski sudah accounting_close.
    3. Pada tanggal 1 bulan baru (bdate[:7] > resolved_to[:7]), tetap mengirim POST intraday bulan baru (new_month_intraday_inventory).
    4. Hash Python inventory_master & pos_recipes peka terhadap delivery_factor, min_stock, created_date, dan modified_date.
    """
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()

    # 1. Uji sensitivitas hash Python (selaras im_v2 & pr_v2 di TypeScript)
    base_master = {
        "cost_basis_param_1024": 0,
        "stores": [{"store_no": "01", "name": "Main Store"}],
        "main_groups": [{"group_no": 1, "name": "Food"}],
        "subgroups": [{"subgroup_no": 11, "name": "Meat"}],
        "items": [
            {
                "item_code": "1100001",
                "name": "Ayam Fillet",
                "main_group_no": 1,
                "subgroup_no": 11,
                "unit": "Kg",
                "delivery_unit": "Box",
                "content": 1000,
                "delivery_factor": 10,
                "min_stock": 5,
                "vk_preis": 55000,
                "ek_aktuell": 54000,
                "ek_letzter": 53000,
            }
        ],
    }
    h_master_0 = worker._compute_inventory_master_hash(base_master)
    m_df = json.loads(json.dumps(base_master))
    m_df["items"][0]["delivery_factor"] = 12
    assert worker._compute_inventory_master_hash(m_df) != h_master_0
    m_min = json.loads(json.dumps(base_master))
    m_min["items"][0]["min_stock"] = 9
    assert worker._compute_inventory_master_hash(m_min) != h_master_0

    base_recipes = {
        "cost_basis_param_1024": 0,
        "departments": [{"dept_no": 4, "name": "Sunset Grill"}],
        "pos_subgroups": [{"dept_no": 4, "subgroup_no": 1, "name": "Food"}],
        "pos_articles": [],
        "recipes": [
            {
                "recipe_no": 500,
                "name": "AYAM BAKAR",
                "category_no": 1,
                "portion": 1,
                "raw_portion": 1,
                "batch_cost_vhp": 15000,
                "unit_cost_vhp": 15000,
                "created_date": "2026-11-01",
                "modified_date": "2026-12-01",
            }
        ],
        "recipe_lines": [],
    }
    h_rec_0 = worker._compute_pos_recipes_hash(base_recipes)
    r_cd = json.loads(json.dumps(base_recipes))
    r_cd["recipes"][0]["created_date"] = "2026-11-02"
    assert worker._compute_pos_recipes_hash(r_cd) != h_rec_0
    r_md = json.loads(json.dumps(base_recipes))
    r_md["recipes"][0]["modified_date"] = "2026-12-10"
    assert worker._compute_pos_recipes_hash(r_md) != h_rec_0

    # 2. Jalankan mode penuh pada tanggal 1 Januari 2027 (bdate = 2027-01-01, Night Audit = 2026-12-31)
    #    Server sudah berstatus synced di 2026-12-31 & accounting_close = 2026-11-30, namun mode penuh tetap wajib:
    #    - Menarik katalog inventory-master (tanpa skip SHA-256)
    #    - Menarik seluruh stream operasional Des 2026 (fo-turnover, receiving, inventory-transfers, pnl)
    #    - Mengirim POST intraday Jan 1 2027 (new_month_intraday_inventory)
    #    - Menarik report-archive (harian + gl_master)
    #    - Menjalankan prev_month_full_reconcile untuk Nov 2026 walau sudah tutup buku!
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    posted: list[dict[str, Any]] = []
    server_status = {
        "ok": True,
        "version": 100,
        "streams": {
            "fo-turnover": {"status": "ok", "periodEnd": "2026-12-31", "businessDate": "2027-01-01", "summary": {}},
            "receiving": {"status": "ok", "periodEnd": "2026-12-31", "businessDate": "2027-01-01", "summary": {}},
            "inventory-transfers": {"status": "ok", "periodEnd": "2026-12-31", "businessDate": "2027-01-01", "summary": {}},
            "inventory-master": {"status": "ok", "summary": {"stream_hash": h_master_0}},
            "pnl": {
                "status": "ok",
                "periodEnd": "2026-12-31",
                "businessDate": "2027-01-01",
                "summary": {"business_date": "2027-01-01", "pnl_hash": "same-pnl", "closing_dates": {"accounting_close": "2026-11-30"}},
            },
            "report-archive": {
                "status": "ok",
                "periodEnd": "2026-12-31",
                "businessDate": "2027-01-01",
                "summary": {
                    "business_date": "2027-01-01",
                    "daily_hash": "d1",
                    "gl_master_hash": "g1",
                    "daily_synced_period_end": "2026-12-31",
                    "daily_synced_business_date": "2027-01-01",
                    "gl_master_synced_period_end": "2026-12-31",
                    "gl_master_synced_business_date": "2027-01-01",
                },
            },
        },
    }

    def fake_http(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 200, server_status
        assert payload is not None
        posted.append(payload)
        return 200, {"ok": True, "version": 100 + len(posted)}

    def fake_fetch_chunk(
        _conn: Any,
        _settings: Any,
        *,
        period_start: str,
        period_end: str,
        business_date: str,
        streams: list[str],
        property_id: str | None,
        **_kw: Any,
    ) -> dict[str, Any]:
        st_out: dict[str, Any] = {}
        if "inventory-master" in streams:
            st_out["inventory_master"] = base_master
        if "fo-turnover" in streams:
            st_out["fo_turnover"] = {"report_date": period_end, "departments_turnover": [{"dept_no": 0, "name": "FO", "day_net": 1, "day_gross": 1, "mtd_net": 1, "mtd_gross": 1, "articles": []}]}
        if "receiving" in streams:
            st_out["receiving"] = {"date_from": period_start, "date_to": period_end, "full_period_covered": True, "items": [], "summary": {"receiving_source": "live_stock_in", "gl_posted": False}}
        if "inventory-transfers" in streams:
            st_out["inventory_transfers"] = {"date_from": period_start, "date_to": period_end, "full_period_covered": True, "items": []}
        if "pnl" in streams:
            st_out["pnl"] = {"business_date": business_date, "entries": [], "month_statuses": []}
        if "report-archive" in streams:
            st_out["report_archive"] = {"business_date": business_date, "daily_archives": [], "gl_bs_accounts": [], "gl_bs_movements": [], "gl_vouchers": [], "master_snapshot": None, "summary": {"daily_days": 1}}
        return {
            "source": "vhp_cloud_readonly",
            "readonly_enforced": True,
            "property_id": property_id,
            "period_start": period_start,
            "period_end": period_end,
            "business_date": business_date,
            "fetched_at": "2027-01-01T02:17:00Z",
            "streams": st_out,
        }

    args = worker.build_arg_parser().parse_args(
        [
            "--streams",
            "fo-turnover,receiving,inventory-transfers,inventory-master,pnl,report-archive",
            "--chunk-by-month",
            "--reconcile-prev-month",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2027-01-01", "2026-12-01", "2026-12-31")),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.object(worker, "fetch_chunk_payload", side_effect=fake_fetch_chunk),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        res = worker.run_sync_cycle(args)

    modes = [r.get("mode") for r in res]
    assert "catalog_separate_post" in modes
    assert all(r.get("push_status") != "skipped_unchanged_sha256" for r in res), "Mode penuh tidak boleh melewati katalog via SHA-256 skip"
    assert "full_chunk" in modes
    assert "new_month_intraday_inventory" in modes, "Tanggal 1 bulan baru wajib mengirim POST intraday receiving+transfer"
    intra_post = next(p for p in posted if p["period_start"] == "2027-01-01" and p["period_end"] == "2027-01-01")
    assert set(intra_post["streams"].keys()) == {"receiving", "inventory_transfers"}
    assert "report_archive_chunk" in modes and "report_archive_gl_master" in modes
    assert "prev_month_full_reconcile" in modes, "--reconcile-prev-month wajib merekonsiliasi Nov 2026 meski sudah accounting_close"
    prev_post = next(p for p in posted if p["period_start"] == "2026-11-01" and p["period_end"] == "2026-11-30")
    assert {"fo_turnover", "receiving", "inventory_transfers"} <= set(prev_post["streams"].keys())


def test_worker_full_mode_detects_non_fo_stream_month_rollover_and_report_archive_catchup(tmp_path: Path) -> None:
    """Pada mode penuh, pergantian bulan yang tertinggal di pos-journal/receiving (meski fo-turnover sudah maju) dan report-archive tetap ditambal otomatis."""
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    posted: list[dict[str, Any]] = []
    ra_ranges: list[tuple[str, str]] = []

    def fake_http(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 200, {
                "ok": True,
                "version": 200,
                "streams": {
                    # fo-turnover sudah lengkap sampai 2026-12-31, tapi receiving tertinggal di 2026-12-30!
                    "fo-turnover": {"status": "ok", "periodEnd": "2026-12-31", "businessDate": "2027-01-02", "summary": {}},
                    "receiving": {"status": "ok", "periodEnd": "2026-12-30", "businessDate": "2027-01-01", "summary": {}},
                    "report-archive": {
                        "status": "ok",
                        "periodEnd": "2026-12-30",
                        "businessDate": "2027-01-01",
                        "summary": {"daily_synced_period_end": "2026-12-30", "daily_synced_business_date": "2027-01-01"},
                    },
                },
            }
        assert payload is not None
        posted.append(payload)
        return 200, {"ok": True, "version": 200 + len(posted)}

    def fake_fetch_chunk(
        _conn: Any,
        _settings: Any,
        *,
        period_start: str,
        period_end: str,
        business_date: str,
        streams: list[str],
        property_id: str | None,
        ra_include_daily: bool = True,
        **_kw: Any,
    ) -> dict[str, Any]:
        st_out: dict[str, Any] = {}
        if "fo-turnover" in streams:
            st_out["fo_turnover"] = {"report_date": period_end, "departments_turnover": []}
        if "receiving" in streams:
            st_out["receiving"] = {"date_from": period_start, "date_to": period_end, "full_period_covered": True, "items": [], "summary": {}}
        if "report-archive" in streams:
            if ra_include_daily:
                ra_ranges.append((period_start, period_end))
            st_out["report_archive"] = {"business_date": business_date, "daily_archives": [], "gl_bs_accounts": [], "gl_bs_movements": [], "gl_vouchers": [], "master_snapshot": None, "summary": {}}
        return {
            "source": "vhp_cloud_readonly",
            "readonly_enforced": True,
            "property_id": property_id,
            "period_start": period_start,
            "period_end": period_end,
            "business_date": business_date,
            "fetched_at": "2027-01-02T02:17:00Z",
            "streams": st_out,
        }

    args = worker.build_arg_parser().parse_args(
        [
            "--streams",
            "fo-turnover,receiving,report-archive",
            "--chunk-by-month",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2027-01-02", "2027-01-01", "2027-01-01")),
        patch.object(worker, "_http_json_request", side_effect=fake_http),
        patch.object(worker, "fetch_chunk_payload", side_effect=fake_fetch_chunk),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        worker.run_sync_cycle(args)

    # Harus menarik potongan bulan lalu (2026-12-01..2026-12-31) lebih dulu karena receiving tertinggal di 2026-12-30!
    op_periods = [(p["period_start"], p["period_end"]) for p in posted if "fo_turnover" in p["streams"]]
    assert op_periods == [("2026-12-01", "2026-12-31"), ("2027-01-01", "2027-01-01")]
    # report-archive harian wajib ikut menambal 2026-12-31 yang terlewat!
    assert ra_ranges == [("2026-12-31", "2027-01-01")]


def test_worker_reconcile_prev_month_survives_initial_get_502_and_smart_incremental_recomputes_recipes_when_master_changes(
    tmp_path: Path,
) -> None:
    """Regresi dua celah worker:
    1. Bila GET /api/ingest/vhp-cloud awal gagal (HTTP 502) tetapi POST berhasil, `--reconcile-prev-month`
       WAJIB tetap berjalan (tidak boleh mati diam-diam akibat cabang elif salah).
    2. Pada mode legacy `--smart-incremental`, bila `inventory-master` berubah (sehingga di-POST),
       `pos-recipes` TIDAK boleh dilewati via SHA-256 agar `computed_unit_cost` resep ikut diselaraskan.
    """
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db

    worker = _load_worker_module()
    fake_settings = load_settings(data_dir=tmp_path / "data")
    connect_db(fake_settings.db_path).close()

    # Kasus 1: GET 502 -> --reconcile-prev-month wajib tetap menarik bulan lalu (2026-11-01..2026-11-30).
    posted_1: list[dict[str, Any]] = []

    def fake_http_get_502(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 502, {"ok": False, "error": "Bad Gateway"}
        assert payload is not None
        posted_1.append(payload)
        return 200, {"ok": True, "version": len(posted_1)}

    def fake_fetch_1(
        _conn: Any,
        _settings: Any,
        *,
        period_start: str,
        period_end: str,
        business_date: str,
        streams: list[str],
        property_id: str | None,
        **_kw: Any,
    ) -> dict[str, Any]:
        st_out: dict[str, Any] = {}
        if "fo-turnover" in streams:
            st_out["fo_turnover"] = {"report_date": period_end, "departments_turnover": []}
        if "receiving" in streams:
            st_out["receiving"] = {"date_from": period_start, "date_to": period_end, "full_period_covered": True, "items": [], "summary": {}}
        return {
            "source": "vhp_cloud_readonly",
            "readonly_enforced": True,
            "property_id": property_id,
            "period_start": period_start,
            "period_end": period_end,
            "business_date": business_date,
            "fetched_at": "2026-12-21T02:17:00Z",
            "streams": st_out,
        }

    args_1 = worker.build_arg_parser().parse_args(
        [
            "--streams",
            "fo-turnover,receiving",
            "--chunk-by-month",
            "--reconcile-prev-month",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-21", "2026-12-01", "2026-12-20")),
        patch.object(worker, "_http_json_request", side_effect=fake_http_get_502),
        patch.object(worker, "fetch_chunk_payload", side_effect=fake_fetch_1),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        res_1 = worker.run_sync_cycle(args_1)

    assert any(r.get("mode") == "prev_month_full_reconcile" for r in res_1), (
        "--reconcile-prev-month tidak boleh mati diam-diam saat GET status awal gagal 502"
    )
    assert any(p["period_start"] == "2026-11-01" and p["period_end"] == "2026-11-30" for p in posted_1)

    # Kasus 2: --smart-incremental, inventory-master berubah (hash beda), pos-recipes mentah sama (hash sama)
    # -> pos-recipes WAJIB tetap di-POST agar computed_unit_cost resep ikut diperbarui!
    master_obj = {
        "cost_basis_param_1024": 0,
        "stores": [{"store_no": "01", "name": "Main Store"}],
        "main_groups": [],
        "subgroups": [],
        "items": [
            {
                "item_code": "1100001",
                "name": "Ayam",
                "main_group_no": 1,
                "subgroup_no": 1,
                "unit": "Kg",
                "delivery_unit": "Kg",
                "content": 1,
                "vk_preis": 60000,
                "ek_aktuell": 58000,
                "ek_letzter": 55000,
            }
        ],
    }
    recipes_obj = {
        "cost_basis_param_1024": 0,
        "departments": [],
        "pos_subgroups": [],
        "pos_articles": [],
        "recipes": [],
        "recipe_lines": [],
    }
    recipes_hash = worker._compute_pos_recipes_hash(recipes_obj)
    posted_2: list[dict[str, Any]] = []

    def fake_http_2(*, method: str, payload: dict[str, Any] | None = None, **_kw: Any):
        if method == "GET":
            return 200, {
                "ok": True,
                "version": 10,
                "streams": {
                    "inventory-master": {"status": "ok", "summary": {"stream_hash": "old-different-hash"}},
                    "pos-recipes": {"status": "ok", "summary": {"stream_hash": recipes_hash}},
                },
            }
        assert payload is not None
        posted_2.append(payload)
        return 200, {"ok": True, "version": 10 + len(posted_2), "catalogMutated": True}

    def fake_fetch_2(_conn: Any, _settings: Any, *, streams: list[str], **_kw: Any) -> dict[str, Any]:
        st_out: dict[str, Any] = {}
        if "inventory-master" in streams:
            st_out["inventory_master"] = master_obj
        if "pos-recipes" in streams:
            st_out["pos_recipes"] = recipes_obj
        return {
            "source": "vhp_cloud_readonly",
            "readonly_enforced": True,
            "period_start": "2026-12-01",
            "period_end": "2026-12-20",
            "business_date": "2026-12-21",
            "fetched_at": "2026-12-21T02:17:00Z",
            "streams": st_out,
        }

    args_2 = worker.build_arg_parser().parse_args(
        [
            "--streams",
            "inventory-master,pos-recipes",
            "--smart-incremental",
            "--target-url",
            "http://127.0.0.1:3001/api/ingest/vhp-cloud",
        ]
    )
    with (
        patch.object(worker, "load_settings", return_value=fake_settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-21", "2026-12-01", "2026-12-20")),
        patch.object(worker, "_http_json_request", side_effect=fake_http_2),
        patch.object(worker, "fetch_chunk_payload", side_effect=fake_fetch_2),
        patch.dict("os.environ", {"VHP_INGEST_SECRET": "test-secret"}),
    ):
        worker.run_sync_cycle(args_2)

    posted_stream_keys = [next(iter(p["streams"].keys())) for p in posted_2]
    assert posted_stream_keys == ["inventory_master", "pos_recipes"], (
        "Saat inventory-master berubah pada --smart-incremental, pos-recipes wajib ikut di-POST agar HPP resep tidak basi"
    )


def test_cloud_sync_cycle_cache_deduplicates_gl_ooo_and_dept_rpcs(tmp_path: Path) -> None:
    """cloud_sync_cycle_cache menghilangkan RPC duplikat lintas pnl -> report-archive, chunk 10 hari, dan dept_map."""
    from vhp_linux import cloud_client
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db, init_schema

    fake_settings = load_settings(data_dir=tmp_path / "data")
    conn = connect_db(fake_settings.db_path)
    init_schema(conn)
    recorded_procs: list[str] = []

    def fake_batch(_conn: Any, _settings: Any, calls_spec: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for cid, proc, vals in calls_spec:
            recorded_procs.append(proc)
            if proc == "read-todaybl.p":
                out[cid] = {"to-day": "2026-12-24"}
            elif proc == "read-htparambl.p":
                out[cid] = {"t-htparam": [{"paramnr": vals.get("paramNo"), "fdate": "2026-11-30"}]}
            elif proc == "dump-gl-acctbl.p":
                out[cid] = {
                    "t-gl-acct": [
                        {"fibukonto": "4100-01", "bezeich": "Room Revenue", "fs-type": 7, "deptnr": 11, "actual": [0] * 12, "last-yr": [0] * 12}
                    ]
                }
            elif proc == "read-gl-jouhdrbl.p":
                out[cid] = {
                    "t-gl-jouhdr": [
                        {"jnr": 501, "datum": "2026-12-10", "jtype": 1, "activeflag": 0, "refno": "FO", "bezeich": "FO"}
                    ]
                }
            elif proc == "read-gl-journal1bl.p":
                out[cid] = {
                    "t-gl-journal": [
                        {"fibukonto": "4100-01", "activeflag": 0, "debit": 0.0, "credit": 100000.0, "bemerk": "Room"}
                    ]
                }
            elif proc == "read-gl-departbl.p":
                dno = int(vals.get("deptNo", 0))
                out[cid] = {"t-gl-depart": [{"nr": dno, "bezeich": f"Dept {dno}"}] if dno in (0, 11) else []}
            elif proc == "read-zimmerbl.p":
                out[cid] = {"t-zimmer": [{"zinr": "101"}, {"zinr": "102"}]}
            elif proc == "read-outorderbl.p":
                out[cid] = {
                    "t-outorder": [
                        {"zinr": vals.get("rmNo"), "gespgrund": "Renovasi", "gespstart": "2026-12-05", "gespende": "2026-12-15", "betriebsnr": 0}
                    ]
                }
            elif proc == "read-resplanbl.p":
                out[cid] = {
                    "t-resplan": [
                        {"zikatnr": 1, "datum": "2026-12-05", "anzzim": [1, 0]},
                        {"zikatnr": 1, "datum": "2026-12-15", "anzzim": [2, 0]},
                    ]
                }
            elif proc == "read-hoteldptbl.p":
                dno = int(vals.get("deptNo", 0))
                out[cid] = {"t-hoteldpt": [{"num": 0, "depart": "Front Office"}] if dno == 0 else []}
            else:
                out[cid] = {}
        return out

    try:
        with (
            patch.object(cloud_client, "_require_cloud_live_prerequisites"),
            patch.object(cloud_client, "_ensure_cloud_operator_verified"),
            patch.object(cloud_client, "_call_cloud_readonly_batch", side_effect=fake_batch),
        ):
            with cloud_client.cloud_sync_cycle_cache():
                # 1. pnl -> report-archive gl_master berbagi snapshot GL (0 ulang dump-gl-acctbl/read-gl-jouhdrbl/read-gl-journal1bl)
                cloud_client.fetch_cloud_pnl_snapshot(conn, fake_settings, date_from="2026-12-01", date_to="2026-12-23")
                pnl_gl_journal_calls = recorded_procs.count("read-gl-journal1bl.p")
                assert pnl_gl_journal_calls == 1

                ra_gl = cloud_client.fetch_cloud_report_archive(
                    conn,
                    fake_settings,
                    date_from="2026-12-01",
                    date_to="2026-12-23",
                    include_daily=False,
                    include_gl_bs=True,
                    include_master=False,
                )
                assert len(ra_gl["gl_bs_movements"]) == 1
                assert recorded_procs.count("dump-gl-acctbl.p") == 1
                assert recorded_procs.count("read-gl-jouhdrbl.p") == 1
                assert recorded_procs.count("read-gl-journal1bl.p") == 1

                # 2. report-archive harian 2 potongan 10 hari berbagi zimmer + outorder + resplan
                cloud_client.set_cycle_report_archive_range("2026-12-01", "2026-12-20")
                ra1 = cloud_client.fetch_cloud_report_archive(
                    conn,
                    fake_settings,
                    date_from="2026-12-01",
                    date_to="2026-12-10",
                    include_daily=True,
                    include_gl_bs=False,
                    include_master=False,
                )
                ra2 = cloud_client.fetch_cloud_report_archive(
                    conn,
                    fake_settings,
                    date_from="2026-12-11",
                    date_to="2026-12-20",
                    include_daily=True,
                    include_gl_bs=False,
                    include_master=False,
                )
                assert recorded_procs.count("read-zimmerbl.p") == 1
                assert recorded_procs.count("read-outorderbl.p") == 2
                assert recorded_procs.count("read-resplanbl.p") == 1
                day5 = next(d for d in ra1["daily_archives"] if d["report_date"] == "2026-12-05")
                day15 = next(d for d in ra2["daily_archives"] if d["report_date"] == "2026-12-15")
                assert len(day5["out_of_order"]) == 2
                assert len(day15["out_of_order"]) == 2
                assert len(day5["resplan_rows"]) == 1
                assert len(day15["resplan_rows"]) == 1

                # 3. dept_map di-cache dalam 1 siklus
                d1 = cloud_client._fetch_cloud_dept_map(conn, fake_settings)
                d2 = cloud_client._fetch_cloud_dept_map(conn, fake_settings)
                assert d1 == {0: "Front Office"} and d2 == {0: "Front Office"}
                assert recorded_procs.count("read-hoteldptbl.p") == 31

            # 4. Setelah keluar dari context manager, cache tidak bocor ke siklus berikutnya
            assert cloud_client._ACTIVE_CYCLE_CACHE.get() is None
            cloud_client._fetch_cloud_dept_map(conn, fake_settings)
            assert recorded_procs.count("read-hoteldptbl.p") == 62
    finally:
        conn.close()


def test_cloud_sync_cycle_cache_deduplicates_operator_receiving_and_prev_transfers(tmp_path: Path) -> None:
    """Cycle cache menjaga auth operator melampaui TTL 120s dan menghapus duplikasi RPC receiving & prev transfers."""
    from vhp_linux import cloud_client
    from vhp_linux.config import load_settings
    from vhp_linux.db import connect_db, init_schema

    fake_settings = load_settings(data_dir=tmp_path / "data")
    conn = connect_db(fake_settings.db_path)
    init_schema(conn)
    recorded_procs: list[str] = []
    auth_calls = 0

    def fake_test_conn(_conn: Any, _settings: Any) -> dict[str, Any]:
        nonlocal auth_calls
        auth_calls += 1
        return {
            "connected": True,
            "readonly_enforced": True,
            "operator_verified": {"userinit": "OP", "username": "operator", "password_verified": True},
        }

    def fake_batch(_conn: Any, _settings: Any, calls_spec: list[tuple[str, str, dict[str, Any]]], **_kw: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for cid, proc, vals in calls_spec:
            recorded_procs.append(proc)
            if proc == "read-todaybl.p":
                out[cid] = {"to-day": "2026-12-24"}
            elif proc == "read-htparambl.p":
                out[cid] = {"t-htparam": [{"paramnr": vals.get("paramNo"), "fdate": "2026-11-30", "finteger": 1}]}
            elif proc == "dump-l-lagerbl.p":
                out[cid] = {"t-l-lager": [{"lager-nr": 1, "bezeich": "Main Store"}]}
            elif proc == "dump-l-untergrupbl.p":
                out[cid] = {"t-l-untergrup": [{"zwkum": 1, "bezeich": "Food"}]}
            elif proc == "read-l-artikelbl.p":
                out[cid] = {"t-l-artikel": [{"artnr": 1001, "bezeich": "Beras", "zwkum": 1, "endkum": 1, "masseinheit": "KG", "ek-aktuell": 15000.0}]}
            elif proc == "read-l-hauptgrpbl.p":
                g = int(vals.get("grpNo", 0))
                out[cid] = {"t-l-hauptgrp": [{"endkum": g, "bezeich": f"GRP {g}"}] if g == 1 else []}
            elif proc == "read-l-lieferant1bl.p":
                out[cid] = {"t-l-lieferant": [{"lief-nr": 10, "firma": "PT Pangan"}]}
            elif proc == "dump-gl-acctbl.p":
                out[cid] = {"t-gl-acct": [{"fibukonto": "1500-01", "bezeich": "Peralatan", "fs-type": 2, "deptnr": 0, "actual": [0] * 12}]}
            elif proc == "read-gl-jouhdrbl.p":
                out[cid] = {"t-gl-jouhdr": [{"jnr": 701, "datum": "2026-11-15", "jtype": 6, "activeflag": 0, "refno": "RCV", "bezeich": "RCV TO GL"}]}
            elif proc == "read-gl-journal1bl.p":
                out[cid] = {"t-gl-journal": [{"fibukonto": "1500-01", "activeflag": 0, "debit": 200000.0, "credit": 0.0, "bemerk": "Beras;&&9;10"}]}
            elif proc == "read-gl-departbl.p":
                out[cid] = {"t-gl-depart": []}
            elif proc == "stock-inlistbl.p":
                out[cid] = {"stockin-list": []}
            elif proc == "dump-l-bestandbl.p":
                out[cid] = {"t-l-bestand": []}
            elif proc == "dump-l-opbl.p":
                out[cid] = {"t-l-op": [{"op-art": 4, "loeschflag": 0, "anzahl": 2.0, "lager-nr": 1, "pos": 2, "artnr": 1001, "datum": "2026-11-18", "lscheinnr": "TR-1", "warenwert": 30000.0, "einzelpreis": 15000.0}]}
            else:
                out[cid] = {}
        return out

    try:
        cloud_client.clear_cloud_auth_cache()
        with (
            patch.object(cloud_client, "_require_cloud_live_prerequisites"),
            patch.object(cloud_client, "test_cloud_connection", side_effect=fake_test_conn),
            patch.object(cloud_client, "_call_cloud_readonly_batch", side_effect=fake_batch),
        ):
            with cloud_client.cloud_sync_cycle_cache():
                # 1. Operator diverifikasi sekali lalu tetap valid di siklus yang sama walau _AUTH_CACHE dibersihkan (simulasi >120s)
                cloud_client.fetch_cloud_inventory_master(conn, fake_settings)
                cloud_client.clear_cloud_auth_cache()
                cloud_client.fetch_cloud_pnl_snapshot(conn, fake_settings, date_from="2026-12-01", date_to="2026-12-23")
                assert auth_calls == 1

                # 2. receiving bulan lalu reuse hgrp, l_artikel, jouhdr, jline, dan coa dari inventory-master + pnl
                cloud_client.fetch_cloud_receiving_gl(conn, fake_settings, date_from="2026-11-01", date_to="2026-11-30")
                assert recorded_procs.count("read-l-hauptgrpbl.p") == 14
                assert recorded_procs.count("read-l-artikelbl.p") == 1
                assert recorded_procs.count("read-gl-jouhdrbl.p") == 1
                assert recorded_procs.count("read-gl-journal1bl.p") == 1
                assert recorded_procs.count("read-gl-acctbl.p") == 0

                # 3. inventory-audit mengisi l_op_rows, lalu prev inventory-transfers (< 2026-12-01) tidak mendump ulang l-op
                cloud_client.fetch_cloud_inventory_audit(conn, fake_settings)
                prev_tr = cloud_client.fetch_cloud_inventory_transfers(
                    conn, fake_settings, date_from="2026-11-01", date_to="2026-11-30"
                )
                assert len(prev_tr["items"]) == 1
                assert recorded_procs.count("dump-l-opbl.p") == 1
                assert auth_calls == 1
    finally:
        cloud_client.clear_cloud_auth_cache()
        conn.close()


def test_sanitize_finance_domain_catalog_strips_rupiah_normalizes_idr_and_enforces_non_empty_fields() -> None:
    """_sanitize_finance & _sanitize_domain_catalog menormalisasi Rp->IDR, menghapus nominal Rp, dan menjaga field non-kosong sesuai skema Zod."""
    worker = _load_worker_module()
    sanitized = worker._sanitize_finance(
        {
            "pii_masked": True,
            "business_date": "2026-12-25",
            "summary": {
                "gl_main_groups_count": 90,
                "gl_fstype_count": 11,
                "gl_journal_headers_total": 310,
            },
            "domain_catalog": {
                "pii_masked": True,
                "hotel_departments": [{"dept_no": 1, "name": "Front Office"}],
                "market_segments": [{"code": 1, "group": 1, "name": "FIT-TA"}],
                "segment_groups": [{"code": 1, "name": "Retail"}],
                "booking_sources": [{"code": 1, "name": "Traveloka"}],
                "rate_codes": [
                    {"code": "BAR", "description": "Best Available Rp 1.500.000", "segment_hint": "Retail"},
                    {"code": "CORP1", "description": "", "segment_hint": None},
                ],
                "arrangements_total": 153,
                "arrangements_by_category": {"Paket Kamar & Reguler": 73},
                "arrangements_samples": [
                    {"code": "PKG1", "description": "Paket BBQ Rp 250.000", "category": ""},
                ],
                "fo_billing_articles_total": 42,
                "fo_billing_articles": [{"art_no": 10, "name": "Extra Bed Rp 350.000", "art_type": 0}],
                "payment_methods": ["Cash", "QRIS"],
                "fo_divisions": ["Front Office"],
                "gl_main_groups_total": 90,
                "gl_main_groups_samples": ["Room Revenue"],
                "night_audit_reports_total": 30,
                "night_audit_reports": [{"rf": 1, "title": "Daily Flash Report"}],
                "currencies": [{"code": "Rp", "name": "RUPIAH"}, {"code": "USD", "name": ""}],
            },
        }
    )
    dc = sanitized["domain_catalog"]
    assert dc["pii_masked"] is True
    assert dc["currencies"] == [{"code": "IDR", "name": "RUPIAH"}, {"code": "USD", "name": "USD"}]
    assert dc["rate_codes"][0]["description"] == "Best Available"
    # rate_code tanpa description memakai fallback code agar lulus Zod .min(1)
    assert dc["rate_codes"][1] == {"code": "CORP1", "description": "CORP1", "segment_hint": None}
    assert dc["arrangements_samples"][0] == {"code": "PKG1", "description": "Paket BBQ", "category": "Umum"}
    assert dc["fo_billing_articles"][0]["name"] == "Extra Bed"
    serialized = json.dumps(sanitized, ensure_ascii=False)
    assert "Rp " not in serialized
    assert '"Rp"' not in serialized


def test_wib_business_date_fallback_at_01_17_wib_year_rollover(tmp_path: Path) -> None:
    """Pada jadwal 01:17 WIB tgl 1 Jan 2027 (2026-12-31 18:17 UTC), fallback tanggal bisnis wajib mengikuti WIB (2027-01-01), bukan UTC (2026-12-31)."""
    from datetime import UTC, datetime
    from unittest.mock import patch

    from vhp_linux import cloud_client, db
    from vhp_linux.config import load_settings

    # 2026-12-31 18:17 UTC == 2027-01-01 01:17 WIB (selisih hari, bulan, dan tahun!)
    frozen_utc = datetime(2026, 12, 31, 18, 17, 0, tzinfo=UTC)

    class _FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            return frozen_utc.astimezone(tz) if tz is not None else frozen_utc.replace(tzinfo=None)

    settings = load_settings(data_dir=tmp_path / "data_wib_0117")
    with patch.object(db, "datetime", _FrozenDatetime):
        db.bootstrap_from_windows_vhp(settings, force=False)

    conn = db.connect_db(settings.db_path)
    try:
        cfg_row = conn.execute("SELECT business_date FROM hotel_config WHERE id = 1").fetchone()
        assert cfg_row is not None
        assert cfg_row["business_date"] == "2027-01-01"

        with (
            patch.object(cloud_client, "datetime", _FrozenDatetime),
            patch.object(cloud_client, "_require_cloud_live_prerequisites"),
            patch.object(cloud_client, "_ensure_cloud_operator_verified"),
            patch.object(
                cloud_client,
                "_call_cloud_readonly_batch",
                return_value={"today": {"to-day": ""}, "coa": {"t-gl-acct": []}, "jouhdr": {"t-gl-jouhdr": []}},
            ),
        ):
            assert cloud_client._wib_today_iso() == "2027-01-01"
            bdate_range, _dates = cloud_client._parse_stream_date_range(
                conn, settings, date_from="2027-01-01", date_to="2027-01-01"
            )
            assert bdate_range == "2027-01-01"

            fin = cloud_client.fetch_cloud_finance_gl_ar(
                conn,
                settings,
                include_coa=False,
                include_journals=False,
                include_ar=False,
                include_domain_catalog=False,
                mask_pii=True,
            )
            assert fin["business_date"] == "2027-01-01"

            pnl = cloud_client.fetch_cloud_pnl_snapshot(
                conn, settings, date_from=None, date_to=None
            )
            assert pnl["business_date"] == "2027-01-01"
            assert pnl["date_from"] == "2027-01-01"
            assert pnl["date_to"] == "2027-01-01"
            months = [m["period_month"] for m in pnl["month_statuses"]]
            assert months == ["2027-01"]
            assert pnl["month_statuses"][0]["data_through"] == "2027-01-01"
    finally:
        conn.close()


def test_expected_night_audit_dates_wib_handles_morning_month_and_year_boundaries() -> None:
    """Target Night Audit H-1 selalu dihitung berdasarkan kalender WIB (UTC+7), termasuk pergantian bulan & tahun."""
    from datetime import UTC, datetime

    worker = _load_worker_module()

    # 2026-12-28 02:37 UTC == 2026-12-28 09:37 WIB -> hari ini 2026-12-28, target audit H-1 2026-12-27
    assert worker._expected_night_audit_dates_wib(datetime(2026, 12, 28, 2, 37, tzinfo=UTC)) == (
        "2026-12-28",
        "2026-12-27",
    )
    # 2026-12-31 18:17 UTC == 2027-01-01 01:17 WIB -> wajib ikut WIB (2027-01-01 / 2026-12-31), bukan UTC
    assert worker._expected_night_audit_dates_wib(datetime(2026, 12, 31, 18, 17, tzinfo=UTC)) == (
        "2027-01-01",
        "2026-12-31",
    )
    # Pergantian bulan: 2026-12-01 09:37 WIB -> target audit 2026-11-30
    assert worker._expected_night_audit_dates_wib(datetime(2026, 12, 1, 2, 37, tzinfo=UTC)) == (
        "2026-12-01",
        "2026-11-30",
    )


def test_wait_for_night_audit_ready_immediately_and_bypass_on_manual_or_explicit_date() -> None:
    """Saat Night Audit H-1 sudah lengkap (bdate>=hari_ini, rf=85 & rf=93 terisi), tidak ada tidur sama sekali; mode manual/tanggal eksplisit melewati wait."""
    from datetime import UTC, datetime
    from unittest.mock import patch

    worker = _load_worker_module()
    now_utc = datetime(2026, 12, 28, 2, 37, tzinfo=UTC)  # 09:37 WIB
    sleeps: list[float] = []

    # 1. Night Audit 2026-12-27 sudah selesai pukul 08:23 WIB -> langsung siap (0 sleep, 1 probe)
    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-12-01", "2026-12-27")) as m_win,
        patch.object(worker, "_is_nitehist_report_present", return_value=True) as m_rf93,
        patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-28") as m_ci,
    ):
        bdate, d_from, d_to, meta = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=60,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            sleep_fn=sleeps.append,
        )
    assert (bdate, d_from, d_to) == ("2026-12-28", "2026-12-01", "2026-12-27")
    assert meta is not None and meta["status"] == "ready_immediately"
    assert meta["hotel_ci_date"] == "2026-12-28"
    assert meta["attempts"] == 1
    assert sleeps == []
    assert m_win.call_count == 1
    m_rf93.assert_called_once_with(None, None, "2026-12-27", rf=93, cloud_retries=3)
    m_ci.assert_called_once_with(None, None, cloud_retries=3)

    # 2. wait_minutes=0 (bawaan tombol manual / lokal) -> langsung _resolve_default_window tanpa cek rf=93/htparam 87
    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-27", "2026-12-01", "2026-12-26")) as m_win0,
        patch.object(worker, "_is_nitehist_report_present") as m_rf93_0,
        patch.object(worker, "_read_hotel_ci_date") as m_ci_0,
    ):
        bdate0, d_from0, d_to0, meta0 = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=0,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            sleep_fn=sleeps.append,
        )
    assert (bdate0, d_from0, d_to0) == ("2026-12-27", "2026-12-01", "2026-12-26")
    assert meta0 is None
    assert m_win0.call_count == 1
    assert m_rf93_0.call_count == 0
    assert m_ci_0.call_count == 0

    # 3. date_to eksplisit (backfill historis) -> lewati polling meski wait_minutes > 0
    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-11-01", "2026-11-30")) as m_win_exp,
        patch.object(worker, "_is_nitehist_report_present") as m_rf93_exp,
        patch.object(worker, "_read_hotel_ci_date") as m_ci_exp,
    ):
        bdate_e, d_from_e, d_to_e, meta_e = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            "2026-11-01",
            "2026-11-30",
            wait_minutes=60,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            sleep_fn=sleeps.append,
        )
    assert (bdate_e, d_from_e, d_to_e) == ("2026-12-28", "2026-11-01", "2026-11-30")
    assert meta_e is None
    assert m_win_exp.call_count == 1
    assert m_rf93_exp.call_count == 0
    assert m_ci_exp.call_count == 0


def test_wait_for_night_audit_polls_through_late_and_mid_audit_until_rf93_ready() -> None:
    """Jika Night Audit H-1 belum selesai atau masih setengah jalan (rf=85 ada tapi rf=93 belum tertulis), worker menunggu sampai lengkap."""
    from datetime import UTC, datetime
    from unittest.mock import patch

    worker = _load_worker_module()
    now_utc = datetime(2026, 12, 28, 2, 37, tzinfo=UTC)  # 09:37 WIB
    clock = [0.0]
    sleeps: list[float] = []

    def fake_sleep(sec: float) -> None:
        sleeps.append(sec)
        clock[0] += sec

    window_seq = iter(
        [
            # Percobaan 1 (09:37): Night Audit belum jalan -> masih H-2 (2026-12-26)
            ("2026-12-28", "2026-12-01", "2026-12-26"),
            # Percobaan 2 (09:40): Night Audit sedang berjalan -> bdate & rf=85 maju, tapi rf=93 belum tertulis!
            ("2026-12-28", "2026-12-01", "2026-12-27"),
            # Percobaan 3 (09:43): Night Audit selesai penuh -> rf=93 & htparam 87 sudah siap!
            ("2026-12-28", "2026-12-01", "2026-12-27"),
        ]
    )
    rf93_seq = iter([False, True])
    ci_seq = iter(["2026-12-27", "2026-12-27", "2026-12-28"])

    with (
        patch.object(worker, "_resolve_default_window", side_effect=lambda *a, **kw: next(window_seq)),
        patch.object(worker, "_is_nitehist_report_present", side_effect=lambda *a, **kw: next(rf93_seq)),
        patch.object(worker, "_read_hotel_ci_date", side_effect=lambda *a, **kw: next(ci_seq)),
    ):
        bdate, d_from, d_to, meta = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=60,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock[0],
            sleep_fn=fake_sleep,
        )

    assert (bdate, d_from, d_to) == ("2026-12-28", "2026-12-01", "2026-12-27")
    assert meta is not None
    assert meta["status"] == "ready_after_wait"
    assert meta["attempts"] == 3
    assert meta["expected_audit_date"] == "2026-12-27"
    assert meta["resolved_audit_date"] == "2026-12-27"
    assert meta["hotel_ci_date"] == "2026-12-28"
    assert sum(sleeps) == 360.0


def test_wait_for_night_audit_deadline_final_check_and_graceful_timeout(capsys: pytest.CaptureFixture[str]) -> None:
    """Uji batas waktu wait: wajib cek terakhir tepat di deadline (termasuk interval > total wait) dan fallback jujur dengan peringatan bila tetap belum siap."""
    from datetime import UTC, datetime
    from unittest.mock import patch

    worker = _load_worker_module()
    now_utc = datetime(2026, 12, 28, 2, 37, tzinfo=UTC)

    # 1. Interval 180 dtk > wait_minutes=1 (60 dtk): tidur tepat 60 dtk lalu cek akhir di deadline menangkap Night Audit tepat waktu!
    clock1 = [0.0]
    sleeps1: list[float] = []

    def fake_sleep1(sec: float) -> None:
        sleeps1.append(sec)
        clock1[0] += sec

    seq1 = iter(
        [
            ("2026-12-28", "2026-12-01", "2026-12-26"),
            ("2026-12-28", "2026-12-01", "2026-12-27"),
        ]
    )
    ci_seq1 = iter(["2026-12-27", "2026-12-28"])
    with (
        patch.object(worker, "_resolve_default_window", side_effect=lambda *a, **kw: next(seq1)),
        patch.object(worker, "_is_nitehist_report_present", return_value=True),
        patch.object(worker, "_read_hotel_ci_date", side_effect=lambda *a, **kw: next(ci_seq1)),
    ):
        bdate1, _f1, d_to1, meta1 = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=1,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock1[0],
            sleep_fn=fake_sleep1,
        )
    assert (bdate1, d_to1) == ("2026-12-28", "2026-12-27")
    assert sum(sleeps1) == 60.0
    assert meta1 is not None and meta1["status"] == "ready_after_wait" and meta1["attempts"] == 2
    assert meta1["hotel_ci_date"] == "2026-12-28"

    # 2. Deadline terlampaui & Night Audit tetap belum jalan -> lanjutkan data tersedia + cetak peringatan eksplisit ke stderr
    clock2 = [0.0]
    sleeps2: list[float] = []

    def fake_sleep2(sec: float) -> None:
        sleeps2.append(sec)
        clock2[0] += sec

    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-12-01", "2026-12-26")),
        patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-27"),
    ):
        bdate2, _f2, d_to2, meta2 = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=3,
            poll_interval_s=60,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock2[0],
            sleep_fn=fake_sleep2,
        )
    assert (bdate2, d_to2) == ("2026-12-28", "2026-12-26")
    assert sum(sleeps2) == 180.0
    assert meta2 is not None
    assert meta2["status"] == "timeout_fallback_to_available"
    assert meta2["hotel_ci_date"] == "2026-12-27"
    assert meta2["attempts"] == 4
    err_out = capsys.readouterr().err
    assert "PERINGATAN" in err_out and "2026-12-27" in err_out and "hotel_ci_date=2026-12-27" in err_out


def test_wait_for_night_audit_respects_sigterm_and_runs_before_cycle_cache(tmp_path: Path) -> None:
    """SIGTERM menghentikan polling segera, parser CLI menerima argumen baru, dan run_sync_cycle memulai cycle cache setelah wait selesai."""
    from datetime import UTC, datetime
    from unittest.mock import patch

    from vhp_linux import cloud_client
    from vhp_linux.config import load_settings

    worker = _load_worker_module()

    # 1. Default & parsing CLI
    default_args = worker.build_arg_parser().parse_args([])
    assert default_args.wait_night_audit_minutes == 0
    assert default_args.wait_night_audit_interval == 180
    sched_args = worker.build_arg_parser().parse_args(
        ["--wait-night-audit-minutes", "60", "--wait-night-audit-interval", "180"]
    )
    assert sched_args.wait_night_audit_minutes == 60
    assert sched_args.wait_night_audit_interval == 180

    # 2. SIGTERM selama wait menghentikan polling tanpa tidur tambahan
    now_utc = datetime(2026, 12, 28, 2, 37, tzinfo=UTC)
    clock = [0.0]
    sleeps: list[float] = []

    def stop_on_first_sleep(sec: float) -> None:
        sleeps.append(sec)
        clock[0] += sec
        worker._STOP_REQUESTED = True

    try:
        worker._STOP_REQUESTED = False
        with (
            patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-12-01", "2026-12-26")),
            patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-27"),
        ):
            _b, _f, _t, meta = worker._resolve_window_with_night_audit_wait(
                None,
                None,
                None,
                None,
                wait_minutes=60,
                poll_interval_s=180,
                now_fn=lambda: now_utc,
                monotonic_fn=lambda: clock[0],
                sleep_fn=stop_on_first_sleep,
            )
        assert meta is not None and meta["status"] == "interrupted"
        assert meta["hotel_ci_date"] == "2026-12-27"
        assert len(sleeps) == 1
        assert sleeps[0] <= 2.0
    finally:
        worker._STOP_REQUESTED = False

    # 3. Integrasi run_sync_cycle: _resolve_window_with_night_audit_wait berjalan SEBELUM cloud_sync_cycle_cache aktif
    settings = load_settings(data_dir=tmp_path / "data_wait_cache")
    cache_state_during_wait: list[Any] = []
    cache_state_during_fetch: list[Any] = []

    def fake_wait(*args: Any, **kwargs: Any) -> tuple[str, str, str, dict[str, Any]]:
        cache_state_during_wait.append(cloud_client._ACTIVE_CYCLE_CACHE.get())
        return ("2026-12-28", "2026-12-01", "2026-12-27", {"status": "ready_after_wait", "attempts": 2, "waited_s": 180.0})

    def fake_fetch(*args: Any, **kwargs: Any) -> dict[str, Any]:
        cache_state_during_fetch.append(cloud_client._ACTIVE_CYCLE_CACHE.get())
        return {
            "source": "vhp_cloud_readonly",
            "readonly_enforced": True,
            "period_start": kwargs["period_start"],
            "period_end": kwargs["period_end"],
            "business_date": kwargs["business_date"],
            "fetched_at": "2026-12-28T02:40:00+00:00",
            "dry_run": True,
            "streams": {"fo_turnover": {"report_date": "2026-12-27", "departments_turnover": [{"dept_no": 1}]}},
        }

    args = worker.build_arg_parser().parse_args(
        ["--streams", "fo-turnover", "--dry-run", "--wait-night-audit-minutes", "60"]
    )
    with (
        patch.object(worker, "load_settings", return_value=settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_resolve_window_with_night_audit_wait", side_effect=fake_wait),
        patch.object(worker, "fetch_chunk_payload", side_effect=fake_fetch),
    ):
        results = worker.run_sync_cycle(args)

    assert len(results) == 1
    assert results[0]["period_end"] == "2026-12-27"
    assert results[0]["business_date"] == "2026-12-28"
    assert cache_state_during_wait == [None], "cycle cache tidak boleh aktif sebelum wait Night Audit selesai"
    assert len(cache_state_during_fetch) == 1 and isinstance(cache_state_during_fetch[0], dict)


def test_run_sync_cycle_and_main_abort_cleanly_on_sigterm_during_night_audit_wait(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """SIGTERM saat menunggu Night Audit wajib menghentikan run_sync_cycle tanpa fetch/POST dan main() keluar dengan kode 143."""
    import json as _json
    from unittest.mock import patch

    from vhp_linux import cloud_client
    from vhp_linux.config import load_settings

    worker = _load_worker_module()
    settings = load_settings(data_dir=tmp_path / "data_sigterm_abort")

    def fake_interrupted_wait(*args: Any, **kwargs: Any) -> tuple[str, str, str, dict[str, Any]]:
        worker._STOP_REQUESTED = True
        return (
            "2026-12-27",
            "2026-12-01",
            "2026-12-26",
            {
                "status": "interrupted",
                "expected_audit_date": "2026-12-27",
                "resolved_audit_date": "2026-12-26",
                "business_date": "2026-12-27",
                "attempts": 2,
                "waited_s": 182.0,
            },
        )

    fetch_called: list[bool] = []
    http_called: list[bool] = []
    cache_entered: list[bool] = []

    original_cycle_cache = worker.cloud_sync_cycle_cache

    def spy_cycle_cache() -> Any:
        cache_entered.append(True)
        return original_cycle_cache()

    try:
        worker._STOP_REQUESTED = False
        with (
            patch.object(worker, "load_settings", return_value=settings),
            patch.object(worker, "_ensure_metadata_catalog"),
            patch.object(worker, "_resolve_window_with_night_audit_wait", side_effect=fake_interrupted_wait),
            patch.object(worker, "cloud_sync_cycle_cache", side_effect=spy_cycle_cache),
            patch.object(worker, "fetch_chunk_payload", side_effect=lambda *a, **kw: fetch_called.append(True)),
            patch.object(worker, "_http_json_request", side_effect=lambda *a, **kw: http_called.append(True)),
        ):
            exit_code = worker.main(["--streams", "fo-turnover", "--wait-night-audit-minutes", "90"])

        assert exit_code == 143
        assert fetch_called == [], "tidak boleh menarik stream setelah SIGTERM saat menunggu Night Audit"
        assert http_called == [], "tidak boleh mengirim POST ingest setelah SIGTERM saat menunggu Night Audit"
        assert cache_entered == [], "tidak boleh memasuki cycle cache setelah SIGTERM saat menunggu Night Audit"
        assert cloud_client._ACTIVE_CYCLE_CACHE.get() is None
        out = _json.loads(capsys.readouterr().out)
        assert out["ok"] is False
        assert out["interrupted"] is True
        assert out["chunks"] == []
    finally:
        worker._STOP_REQUESTED = False


def test_wait_for_night_audit_retries_transient_cloud_errors_and_fails_fast_on_non_transient_or_deadline() -> None:
    """Gangguan transportasi sementara VHP Cloud dicoba ulang dalam batas wait; galat permanen atau deadline tetap gagal cepat."""
    from datetime import UTC, datetime
    from unittest.mock import patch

    from vhp_linux.cloud_client import CloudUpstreamError

    worker = _load_worker_module()
    now_utc = datetime(2026, 12, 28, 2, 7, tzinfo=UTC)  # 09:07 WIB

    # 1. Gangguan sementara NoAvailableSessions pulih pada percobaan ke-3 -> sukses tanpa gagal
    clock1 = [0.0]
    sleeps1: list[float] = []

    def fake_sleep1(sec: float) -> None:
        sleeps1.append(sec)
        clock1[0] += sec

    win_calls1 = [0]

    def transient_then_ready(*args: Any, **kwargs: Any) -> tuple[str, str, str]:
        win_calls1[0] += 1
        if win_calls1[0] <= 2:
            raise CloudUpstreamError("NoAvailableSessions: AppServer sedang sibuk Night Audit")
        return ("2026-12-28", "2026-12-01", "2026-12-27")

    with (
        patch.object(worker, "_resolve_default_window", side_effect=transient_then_ready),
        patch.object(worker, "_is_nitehist_report_present", return_value=True),
        patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-28"),
    ):
        bdate, d_from, d_to, meta = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=30,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock1[0],
            sleep_fn=fake_sleep1,
        )
    assert (bdate, d_from, d_to) == ("2026-12-28", "2026-12-01", "2026-12-27")
    assert meta is not None and meta["status"] == "ready_after_wait" and meta["attempts"] == 3
    assert meta["hotel_ci_date"] == "2026-12-28"
    assert sum(sleeps1) == 360.0

    # 2. Galat non-transient (kredensial/prosedur) wajib gagal cepat pada percobaan pertama tanpa tidur
    sleeps2: list[float] = []
    with (
        patch.object(
            worker,
            "_resolve_default_window",
            side_effect=CloudUpstreamError("Autentikasi operator VHP ditolak"),
        ),
        pytest.raises(CloudUpstreamError, match="Autentikasi operator"),
    ):
        worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=30,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            sleep_fn=sleeps2.append,
        )
    assert sleeps2 == []

    # 3. Gangguan sementara terus berlanjut sampai melampaui deadline -> wajib lempar CloudUpstreamError (Zero Fallback)
    clock3 = [0.0]
    sleeps3: list[float] = []

    def fake_sleep3(sec: float) -> None:
        sleeps3.append(sec)
        clock3[0] += sec

    with (
        patch.object(
            worker,
            "_resolve_default_window",
            side_effect=CloudUpstreamError("Connection reset by peer (7209)"),
        ),
        pytest.raises(CloudUpstreamError, match="7209"),
    ):
        worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=3,
            poll_interval_s=60,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock3[0],
            sleep_fn=fake_sleep3,
        )
    assert sum(sleeps3) == 180.0

    # 4. SIGTERM saat tidur pasca gangguan sementara (belum pernah dapat window valid) -> keluar interrupted bersih tanpa UnboundLocalError
    clock4 = [0.0]
    sleeps4: list[float] = []

    def stop_during_transient_sleep(sec: float) -> None:
        sleeps4.append(sec)
        clock4[0] += sec
        worker._STOP_REQUESTED = True

    try:
        worker._STOP_REQUESTED = False
        with patch.object(
            worker,
            "_resolve_default_window",
            side_effect=CloudUpstreamError("timed out contacting AppServer"),
        ):
            b4, f4, t4, meta4 = worker._resolve_window_with_night_audit_wait(
                None,
                None,
                None,
                None,
                wait_minutes=30,
                poll_interval_s=180,
                now_fn=lambda: now_utc,
                monotonic_fn=lambda: clock4[0],
                sleep_fn=stop_during_transient_sleep,
            )
        assert (b4, f4, t4) == ("", "", "")
        assert meta4 is not None and meta4["status"] == "interrupted"
        assert meta4["hotel_ci_date"] is None
        assert len(sleeps4) == 1 and sleeps4[0] <= 2.0
    finally:
        worker._STOP_REQUESTED = False


def test_wait_for_night_audit_checks_rf93_on_resolved_to_and_supports_wait_only_mode(tmp_path: Path) -> None:
    """rf=93 diperiksa pada tanggal resolved_to (bukan hanya expected_audit) dan mode --wait-night-audit-only tidak mengirim POST/tarik stream."""
    from datetime import UTC, datetime
    from unittest.mock import patch

    from vhp_linux.config import load_settings

    worker = _load_worker_module()
    now_utc = datetime(2026, 12, 28, 2, 7, tzinfo=UTC)  # 09:07 WIB -> expected_audit=2026-12-27

    # 1. Jika resolved_to maju melampaui expected_audit (2026-12-28), rf=93 wajib dicek untuk 2026-12-28
    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-29", "2026-12-01", "2026-12-28")),
        patch.object(worker, "_is_nitehist_report_present", return_value=True) as m_rf93,
        patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-29") as m_ci,
    ):
        bdate, _f, d_to, meta = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=30,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
        )
    assert (bdate, d_to) == ("2026-12-29", "2026-12-28")
    assert meta is not None and meta["status"] == "ready_immediately"
    assert meta["hotel_ci_date"] == "2026-12-29"
    m_rf93.assert_called_once_with(None, None, "2026-12-28", rf=93, cloud_retries=3)
    m_ci.assert_called_once_with(None, None, cloud_retries=3)

    # 2. Mode --wait-night-audit-only menyelesaikan wait dan mengembalikan ringkasan tanpa fetch stream atau HTTP POST
    settings = load_settings(data_dir=tmp_path / "data_wait_only")
    args = worker.build_arg_parser().parse_args(
        ["--wait-night-audit-only", "--wait-night-audit-minutes", "90", "--wait-night-audit-interval", "180"]
    )
    assert args.wait_night_audit_only is True

    fetch_called: list[bool] = []
    http_called: list[bool] = []
    with (
        patch.object(worker, "load_settings", return_value=settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(
            worker,
            "_resolve_window_with_night_audit_wait",
            return_value=(
                "2026-12-28",
                "2026-12-01",
                "2026-12-27",
                {
                    "status": "ready_immediately",
                    "expected_audit_date": "2026-12-27",
                    "resolved_audit_date": "2026-12-27",
                    "business_date": "2026-12-28",
                    "hotel_ci_date": "2026-12-28",
                    "attempts": 1,
                    "waited_s": 0.0,
                },
            ),
        ),
        patch.object(worker, "fetch_chunk_payload", side_effect=lambda *a, **kw: fetch_called.append(True)),
        patch.object(worker, "_http_json_request", side_effect=lambda *a, **kw: http_called.append(True)),
    ):
        results = worker.run_sync_cycle(args)

    assert fetch_called == []
    assert http_called == []
    assert len(results) == 1
    assert results[0]["mode"] == "wait_night_audit_only"
    assert results[0]["period_end"] == "2026-12-27"
    assert results[0]["night_audit_wait"]["status"] == "ready_immediately"
    assert results[0]["night_audit_wait"]["hotel_ci_date"] == "2026-12-28"


def test_read_hotel_ci_date_parses_htparam_87_and_handles_missing_or_invalid() -> None:
    """_read_hotel_ci_date membaca htparam paramnr=87 secara baca-saja (case-type=1) dan memvalidasi format ISO."""
    worker = _load_worker_module()

    with patch.object(
        worker,
        "call_cloud_readonly_procedure",
        return_value={"outputs": {"t-htparam": [{"paramnr": 87, "fdate": "2026-12-28"}]}},
    ) as m_call:
        assert worker._read_hotel_ci_date(None, None, cloud_retries=2) == "2026-12-28"
    m_call.assert_called_once_with(
        None,
        None,
        procedure="read-htparambl.p",
        input_values={"case-type": 1, "paramNo": 87},
    )

    for bad_resp in (
        {"outputs": {"t-htparam": []}},
        {"outputs": {"t-htparam": [{"paramnr": 87, "fdate": ""}]}},
        {"outputs": {"t-htparam": [{"paramnr": 87, "fdate": "2026-02-30"}]}},
        {"outputs": {}},
    ):
        with patch.object(worker, "call_cloud_readonly_procedure", return_value=bad_resp):
            assert worker._read_hotel_ci_date(None, None) is None


def test_wait_for_night_audit_waits_when_rf85_rf93_ready_but_htparam_87_still_h_minus_1(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Kasus produksi nyata: read-todaybl sudah today_wib, rf=85 & rf=93 sudah ada, tetapi htparam 87 masih H-1 -> wajib tunggu sampai >= today_wib."""
    from datetime import UTC, datetime
    from unittest.mock import patch

    from vhp_linux.cloud_client import CloudUpstreamError

    worker = _load_worker_module()
    now_utc = datetime(2026, 12, 28, 2, 7, tzinfo=UTC)  # 09:07 WIB -> today_wib=2026-12-28, expected_audit=2026-12-27

    # 1. bdate == today_wib, rf=85 & rf=93 sudah ada, tetapi htparam 87 masih H-1 -> tunggu sampai bergeser ke 2026-12-28
    clock1 = [0.0]
    sleeps1: list[float] = []

    def fake_sleep1(sec: float) -> None:
        sleeps1.append(sec)
        clock1[0] += sec

    ci_seq = iter(["2026-12-27", None, "2026-12-28"])

    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-12-01", "2026-12-27")),
        patch.object(worker, "_is_nitehist_report_present", return_value=True),
        patch.object(worker, "_read_hotel_ci_date", side_effect=lambda *a, **kw: next(ci_seq)),
    ):
        bdate, d_from, d_to, meta = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=30,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock1[0],
            sleep_fn=fake_sleep1,
        )

    assert (bdate, d_from, d_to) == ("2026-12-28", "2026-12-01", "2026-12-27")
    assert meta is not None
    assert meta["status"] == "ready_after_wait"
    assert meta["attempts"] == 3
    assert meta["hotel_ci_date"] == "2026-12-28"
    assert sum(sleeps1) == 360.0
    err_log = capsys.readouterr().err
    assert "hotel_ci_date=2026-12-27" in err_log
    assert "ci_date_siap=False" in err_log
    assert "hotel_ci_date=2026-12-28" in err_log

    # 2. Gangguan sementara pada read-htparambl.p dicoba ulang dalam batas wait lalu pulih
    clock2 = [0.0]
    sleeps2: list[float] = []

    def fake_sleep2(sec: float) -> None:
        sleeps2.append(sec)
        clock2[0] += sec

    ci_calls2 = [0]

    def flaky_ci_date(*_a: Any, **_kw: Any) -> str:
        ci_calls2[0] += 1
        if ci_calls2[0] == 1:
            raise CloudUpstreamError("NoAvailableSessions while reading htparam 87")
        return "2026-12-28"

    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-12-01", "2026-12-27")),
        patch.object(worker, "_is_nitehist_report_present", return_value=True),
        patch.object(worker, "_read_hotel_ci_date", side_effect=flaky_ci_date),
    ):
        _b2, _f2, _t2, meta2 = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=10,
            poll_interval_s=60,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock2[0],
            sleep_fn=fake_sleep2,
        )
    assert meta2 is not None
    assert meta2["status"] == "ready_after_wait"
    assert meta2["attempts"] == 2
    assert meta2["hotel_ci_date"] == "2026-12-28"
    assert sum(sleeps2) == 60.0

    # 3. Bila htparam 87 tetap tertahan di H-1 sampai melampaui deadline -> fallback jujur dengan hotel_ci_date & peringatan
    clock3 = [0.0]
    sleeps3: list[float] = []

    def fake_sleep3(sec: float) -> None:
        sleeps3.append(sec)
        clock3[0] += sec

    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-12-01", "2026-12-27")),
        patch.object(worker, "_is_nitehist_report_present", return_value=True),
        patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-27"),
    ):
        _b3, _f3, _t3, meta3 = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=2,
            poll_interval_s=60,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock3[0],
            sleep_fn=fake_sleep3,
        )
    assert meta3 is not None
    assert meta3["status"] == "timeout_fallback_to_available"
    assert meta3["hotel_ci_date"] == "2026-12-27"
    assert sum(sleeps3) == 120.0
    warn_log = capsys.readouterr().err
    assert "PERINGATAN" in warn_log and "hotel_ci_date=2026-12-27" in warn_log and "ci_date_siap=False" in warn_log


def test_wait_for_night_audit_requires_hotel_ci_date_strictly_after_resolved_to() -> None:
    """Jika resolved_to maju ke today_wib (VHP lebih maju 1 hari), hotel_ci_date == resolved_to masih mid-audit -> wajib tunggu sampai > resolved_to."""
    from datetime import UTC, datetime

    worker = _load_worker_module()
    now_utc = datetime(2026, 12, 28, 2, 7, tzinfo=UTC)  # today_wib=2026-12-28, expected_audit=2026-12-27
    clock = [0.0]
    sleeps: list[float] = []

    def fake_sleep(sec: float) -> None:
        sleeps.append(sec)
        clock[0] += sec

    # Attempt 1: bdate=2026-12-29, resolved_to=2026-12-28, rf=93 sudah ada, tapi htparam 87 masih 2026-12-28 (belum > resolved_to!)
    # Attempt 2: htparam 87 bergeser ke 2026-12-29 (> resolved_to) -> baru siap!
    ci_seq = iter(["2026-12-28", "2026-12-29"])
    with (
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-29", "2026-12-01", "2026-12-28")),
        patch.object(worker, "_is_nitehist_report_present", return_value=True),
        patch.object(worker, "_read_hotel_ci_date", side_effect=lambda *a, **kw: next(ci_seq)),
    ):
        bdate, d_from, d_to, meta = worker._resolve_window_with_night_audit_wait(
            None,
            None,
            None,
            None,
            wait_minutes=30,
            poll_interval_s=180,
            now_fn=lambda: now_utc,
            monotonic_fn=lambda: clock[0],
            sleep_fn=fake_sleep,
        )

    assert (bdate, d_from, d_to) == ("2026-12-29", "2026-12-01", "2026-12-28")
    assert meta is not None
    assert meta["status"] == "ready_after_wait"
    assert meta["attempts"] == 2
    assert meta["hotel_ci_date"] == "2026-12-29"
    assert meta["rf93_ready"] is True
    assert meta["ci_date_ready"] is True
    assert sum(sleeps) == 180.0


def test_wait_night_audit_only_verifies_rf93_and_htparam_87_even_with_zero_wait_minutes(
    tmp_path: Path,
) -> None:
    """--wait-night-audit-only tanpa --wait-night-audit-minutes (bawaan 0) tetap melakukan 1 cek penuh rf=85, rf=93, dan htparam 87 tanpa tidur."""
    from vhp_linux.config import load_settings

    worker = _load_worker_module()
    settings = load_settings(data_dir=tmp_path / "data_wait_only_zero")
    args = worker.build_arg_parser().parse_args(["--wait-night-audit-only"])
    assert args.wait_night_audit_minutes == 0

    # 1. Saat Night Audit H-1 sudah lengkap -> status ready_immediately dengan hotel_ci_date nyata
    sleeps_ready: list[float] = []
    with (
        patch.object(worker, "load_settings", return_value=settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_expected_night_audit_dates_wib", return_value=("2026-12-28", "2026-12-27")),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-12-01", "2026-12-27")),
        patch.object(worker, "_is_nitehist_report_present", return_value=True) as m_rf93_ok,
        patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-28") as m_ci_ok,
        patch.object(worker.time, "sleep", side_effect=sleeps_ready.append),
        patch.object(worker, "fetch_chunk_payload", side_effect=AssertionError("tidak boleh tarik stream")),
        patch.object(worker, "_http_json_request", side_effect=AssertionError("tidak boleh POST ingest")),
    ):
        res_ok = worker.run_sync_cycle(args)

    assert sleeps_ready == []
    m_rf93_ok.assert_called_once()
    m_ci_ok.assert_called_once()
    assert len(res_ok) == 1
    meta_ok = res_ok[0]["night_audit_wait"]
    assert meta_ok["status"] == "ready_immediately"
    assert meta_ok["expected_audit_date"] == "2026-12-27"
    assert meta_ok["hotel_ci_date"] == "2026-12-28"
    assert meta_ok["rf93_ready"] is True
    assert meta_ok["ci_date_ready"] is True
    assert meta_ok["attempts"] == 1
    assert meta_ok["waited_s"] == 0.0

    # 2. Saat htparam 87 masih H-1 -> status not_ready_no_wait (tanpa tidur) dengan ci_date_ready=False
    sleeps_not_ready: list[float] = []
    with (
        patch.object(worker, "load_settings", return_value=settings),
        patch.object(worker, "_ensure_metadata_catalog"),
        patch.object(worker, "_expected_night_audit_dates_wib", return_value=("2026-12-28", "2026-12-27")),
        patch.object(worker, "_resolve_default_window", return_value=("2026-12-28", "2026-12-01", "2026-12-27")),
        patch.object(worker, "_is_nitehist_report_present", return_value=True),
        patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-27"),
        patch.object(worker.time, "sleep", side_effect=sleeps_not_ready.append),
        patch.object(worker, "fetch_chunk_payload", side_effect=AssertionError("tidak boleh tarik stream")),
        patch.object(worker, "_http_json_request", side_effect=AssertionError("tidak boleh POST ingest")),
    ):
        res_nr = worker.run_sync_cycle(args)

    assert sleeps_not_ready == []
    assert len(res_nr) == 1
    meta_nr = res_nr[0]["night_audit_wait"]
    assert meta_nr["status"] == "not_ready_no_wait"
    assert meta_nr["expected_audit_date"] == "2026-12-27"
    assert meta_nr["hotel_ci_date"] == "2026-12-27"
    assert meta_nr["rf93_ready"] is True
    assert meta_nr["ci_date_ready"] is False
    assert meta_nr["attempts"] == 1
    assert meta_nr["waited_s"] == 0.0


def test_sigterm_mid_probe_and_cloud_retry_aborts_without_extra_rpcs() -> None:
    """SIGTERM di tengah probe atau backoff _call_with_cloud_retry segera berhenti tanpa memanggil RPC lanjutan."""
    from datetime import UTC, datetime

    from vhp_linux.cloud_client import CloudUpstreamError

    worker = _load_worker_module()
    now_utc = datetime(2026, 12, 28, 2, 7, tzinfo=UTC)

    # 1. SIGTERM datang saat _resolve_default_window -> rf=93 dan htparam 87 tidak boleh dipanggil, status wajib interrupted
    def window_sets_stop(*_a: Any, **_kw: Any) -> tuple[str, str, str]:
        worker._STOP_REQUESTED = True
        return ("2026-12-28", "2026-12-01", "2026-12-27")

    try:
        worker._STOP_REQUESTED = False
        with (
            patch.object(worker, "_resolve_default_window", side_effect=window_sets_stop),
            patch.object(worker, "_is_nitehist_report_present", return_value=True) as m_rf93,
            patch.object(worker, "_read_hotel_ci_date", return_value="2026-12-28") as m_ci,
        ):
            _b, _f, _t, meta = worker._resolve_window_with_night_audit_wait(
                None,
                None,
                None,
                None,
                wait_minutes=30,
                poll_interval_s=180,
                now_fn=lambda: now_utc,
            )
        assert meta is not None and meta["status"] == "interrupted"
        assert m_rf93.call_count == 0
        assert m_ci.call_count == 0
    finally:
        worker._STOP_REQUESTED = False

    # 2. SIGTERM datang pada percobaan 1 _call_with_cloud_retry -> tidak boleh tidur atau mengulang percobaan 2
    retry_calls = [0]
    retry_sleeps: list[float] = []

    def fail_and_stop() -> dict[str, Any]:
        retry_calls[0] += 1
        worker._STOP_REQUESTED = True
        raise CloudUpstreamError("NoAvailableSessions while waiting")

    try:
        worker._STOP_REQUESTED = False
        with (
            patch.object(worker.time, "sleep", side_effect=retry_sleeps.append),
            pytest.raises(CloudUpstreamError, match="NoAvailableSessions"),
        ):
            worker._call_with_cloud_retry("htparam-ci-date(87)", fail_and_stop, retries=3)
        assert retry_calls[0] == 1
        assert retry_sleeps == []
    finally:
        worker._STOP_REQUESTED = False

    # 3. SIGTERM datang saat tidur backoff _call_with_cloud_retry -> keluar segera tanpa memanggil percobaan 2
    backoff_calls = [0]
    backoff_sleeps: list[float] = []

    def fail_transient_once() -> dict[str, Any]:
        backoff_calls[0] += 1
        raise CloudUpstreamError("timed out contacting AppServer")

    def sleep_sets_stop(sec: float) -> None:
        backoff_sleeps.append(sec)
        worker._STOP_REQUESTED = True

    try:
        worker._STOP_REQUESTED = False
        with (
            patch.object(worker.time, "sleep", side_effect=sleep_sets_stop),
            pytest.raises(CloudUpstreamError, match="timed out"),
        ):
            worker._call_with_cloud_retry("htparam-ci-date(87)", fail_transient_once, retries=3)
        assert backoff_calls[0] == 1
        assert len(backoff_sleeps) == 1 and backoff_sleeps[0] <= 2.0
    finally:
        worker._STOP_REQUESTED = False



