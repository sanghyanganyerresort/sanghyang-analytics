#!/usr/bin/env python3
"""Worker headless 100% baca-saja untuk mengalirkan data VHP Cloud ke Vercel Ingest API -> Supabase.

Aturan keamanan wajib:
- Nol mutasi ke VHP Cloud AppServer (54.151.254.231:3101): hanya prosedur read-*bl.p terverifikasi.
- Headless murni: tidak pernah menyalakan antarmuka web VHP (127.0.0.1:8090).
- Privasi UU PDP: pii_masked=True wajib untuk stream occupancy & finance; dilarang mencetak kredensial/PII.
- Tidak menelan galat secara diam-diam (Zero Fallback): gagal cepat dengan exit code non-nol.
"""

from __future__ import annotations

import argparse
import calendar
import hashlib
import json
import os
import signal
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path
from typing import Any, TypeVar
from urllib.parse import urlparse

# Kunci mode headless & read-only sebelum memuat konfigurasi vhp_linux.
os.environ["VHP_HEADLESS_MODE"] = "true"
os.environ["VHP_DATA_MODE"] = "cloud_readonly_pure"
os.environ["VHP_CLOUD_READONLY"] = "true"
os.environ["VHP_CLOUD_SYNC_ENABLED"] = "true"

REPO_ROOT = Path(__file__).resolve().parents[2]
VHP_LINUX_DIR = REPO_ROOT / "vhp-linux"
if str(VHP_LINUX_DIR) not in sys.path:
    sys.path.insert(0, str(VHP_LINUX_DIR))

from vhp_linux.cloud_client import (  # noqa: E402
    CloudUpstreamError,
    _resolve_latest_nitehist_date,
    call_cloud_readonly_procedure,
    fetch_cloud_finance_gl_ar,
    fetch_cloud_fo_journal,
    fetch_cloud_fo_turnover,
    fetch_cloud_occupancy_snapshot,
    fetch_cloud_pnl_snapshot,
    fetch_cloud_pos_journal,
    fetch_cloud_receiving_gl,
)
from vhp_linux.config import load_settings  # noqa: E402
from vhp_linux.db import bootstrap_from_windows_vhp, connect_db  # noqa: E402

VALID_STREAMS = ("fo-turnover", "pos-journal", "fo-journal", "receiving", "occupancy", "finance", "pnl")
_STOP_REQUESTED = False
_T = TypeVar("_T")

# Pola galat transportasi / sesi sementara AppServer OpenEdge (bukan galat autentikasi atau skema).
_TRANSIENT_CLOUD_MARKERS = (
    "noavailablesessions",
    "no route to host",
    "could not connect to the appserver",
    "connection reset",
    "connection refused",
    "broken pipe",
    "timed out",
    "timeout",
    "temporarily unavailable",
    "socketexception",
    "connectexception",
    "ioexception",
    "eof",
    "(7203)",
    "(7209)",
    "(7210)",
)


def _is_transient_cloud_error(exc: CloudUpstreamError) -> bool:
    msg = str(exc).lower()
    return any(marker in msg for marker in _TRANSIENT_CLOUD_MARKERS)


def _call_with_cloud_retry(label: str, fn: Callable[[], _T], *, retries: int = 3) -> _T:
    """Mencoba ulang khusus gangguan transportasi/sesi sementara VHP Cloud AppServer (Zero Fallback)."""
    attempts = max(1, retries)
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except CloudUpstreamError as exc:
            if not _is_transient_cloud_error(exc) or attempt == attempts:
                raise
            backoff = min(15, 2 ** attempt)
            print(
                f"[vhp-worker] stream {label} gagal sementara ({attempt}/{attempts}): {exc}; ulang dalam {backoff} dtk...",
                file=sys.stderr,
            )
            time.sleep(backoff)
    raise RuntimeError(f"Stream {label} gagal setelah {attempts} percobaan.")


def _handle_stop(signum: int, _frame: Any) -> None:
    global _STOP_REQUESTED
    _STOP_REQUESTED = True
    print(f"[vhp-worker] sinyal berhenti diterima ({signum}); menutup siklus dengan aman.", file=sys.stderr)


def split_month_chunks(date_from: str, date_to: str) -> list[tuple[str, str]]:
    """Memecah rentang tanggal lintas bulan menjadi potongan per bulan kalender (MTD konsisten)."""
    start = date.fromisoformat(date_from)
    end = date.fromisoformat(date_to)
    if end < start:
        raise ValueError(f"Rentang tanggal terbalik: {date_from} > {date_to}")
    chunks: list[tuple[str, str]] = []
    cur = start
    while cur <= end:
        last_dom = calendar.monthrange(cur.year, cur.month)[1]
        month_end = date(cur.year, cur.month, last_dom)
        chunk_end = min(month_end, end)
        chunks.append((cur.isoformat(), chunk_end.isoformat()))
        cur = chunk_end + timedelta(days=1)
    return chunks


def _ensure_metadata_catalog(settings: Any) -> None:
    """Memastikan tabel katalog REA (139 prosedur read-*bl.p) tersedia pada SQLite runner bersih."""
    conn = connect_db(settings.db_path)
    try:
        tbl = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='rea_cloud_procedures'"
        ).fetchone()
        cnt = int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures").fetchone()[0]) if tbl else 0
    finally:
        conn.close()
    if cnt == 0:
        bootstrap_from_windows_vhp(settings, force=False)


def _build_url_opener(url: str, no_proxy: bool) -> urllib.request.OpenerDirector:
    host = (urlparse(url).hostname or "").lower()
    if no_proxy or host in {"127.0.0.1", "localhost", "::1"}:
        return urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener()


def _http_json_request(
    *,
    url: str,
    method: str,
    bearer_secret: str,
    payload: dict[str, Any] | None = None,
    timeout_s: int = 60,
    retries: int = 3,
    no_proxy: bool = False,
) -> tuple[int, dict[str, Any]]:
    """Mengirim HTTP JSON dengan Authorization: Bearer + retry terukur untuk 5xx/429/jaringan."""
    if not url:
        raise ValueError("URL target ingest (VHP_VERCEL_INGEST_URL / --target-url) belum diisi.")
    if not bearer_secret:
        raise ValueError("Secret Bearer (VHP_INGEST_SECRET atau CRON_SECRET) belum diisi.")

    opener = _build_url_opener(url, no_proxy=no_proxy)
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {bearer_secret}",
        "Accept": "application/json",
        "User-Agent": "vhp-cloud-sync-worker/1.0",
    }
    if body is not None:
        headers["Content-Type"] = "application/json"

    attempts = max(1, retries)
    last_err: Exception | None = None
    for attempt in range(1, attempts + 1):
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with opener.open(req, timeout=timeout_s) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                data = json.loads(raw) if raw.strip() else {}
                return resp.status, data
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            try:
                err_data = json.loads(raw) if raw.strip() else {"error": raw}
            except json.JSONDecodeError:
                err_data = {"error": raw[:300]}
            # Jangan pernah retry 401/403/409/422 (kesalahan autentikasi, OCC, atau validasi).
            if exc.code in (400, 401, 403, 404, 409, 422) or attempt == attempts:
                return exc.code, err_data
            last_err = exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_err = exc
            if attempt == attempts:
                raise RuntimeError(f"Gagal menghubungi {url} setelah {attempts} percobaan: {exc}") from exc
        backoff = min(15, 2 ** attempt)
        print(f"[vhp-worker] percobaan {attempt}/{attempts} gagal sementara; ulang dalam {backoff} dtk...", file=sys.stderr)
        time.sleep(backoff)

    raise RuntimeError(f"Gagal menghubungi {url}: {last_err}")


def _sanitize_fo_turnover(raw: dict[str, Any]) -> dict[str, Any]:
    depts = []
    for d in raw.get("departments_turnover", []):
        arts = [
            {
                "art_no": a.get("art_no"),
                "description": str(a.get("description") or "").strip(),
                "day_net": float(a.get("day_net") or 0),
                "day_gross": float(a.get("day_gross") or 0),
                "mtd_net": float(a.get("mtd_net") or 0),
                "mtd_gross": float(a.get("mtd_gross") or 0),
            }
            for a in d.get("articles", [])
            if str(a.get("description") or "").strip()
        ]
        depts.append(
            {
                "dept_no": int(d.get("dept_no") or 0),
                "name": str(d.get("name") or "").strip(),
                "day_net": float(d.get("day_net") or 0),
                "day_gross": float(d.get("day_gross") or 0),
                "mtd_net": float(d.get("mtd_net") or 0),
                "mtd_gross": float(d.get("mtd_gross") or 0),
                "articles": arts,
            }
        )
    gt = raw.get("grand_total_turnover") or None
    return {
        "report_date": str(raw.get("report_date") or ""),
        "grand_total_turnover": (
            {
                "day_net": float(gt.get("day_net") or 0),
                "day_gross": float(gt.get("day_gross") or 0),
                "mtd_net": float(gt.get("mtd_net") or 0),
                "mtd_gross": float(gt.get("mtd_gross") or 0),
            }
            if isinstance(gt, dict)
            else None
        ),
        "departments_turnover": depts,
    }


def _clean_qty(raw_val: Any) -> int | float:
    """Mempertahankan kuantitas pecahan (mis. 0.5 kg) sambil menjaga bilangan bulat tetap bertipe int."""
    val = float(raw_val or 0)
    return int(val) if val.is_integer() else val


def _sanitize_pos_journal(raw: dict[str, Any]) -> dict[str, Any]:
    def map_row(r: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {
            "tx_date": str(r.get("tx_date") or ""),
            "dept_no": int(r.get("dept_no") or 0),
            "department": str(r.get("department") or "").strip(),
            "bill_no": str(r.get("bill_no") or "").strip(),
            "art_no": str(r.get("art_no") or "").strip(),
            "qty": _clean_qty(r.get("qty")),
            "description": str(r.get("description") or "").strip(),
            "amount": float(r.get("amount") or 0),
        }
        if r.get("category"):
            out["category"] = str(r["category"]).strip()
        return out

    return {
        "date_from": str(raw.get("date_from") or ""),
        "date_to": str(raw.get("date_to") or ""),
        "items": [map_row(r) for r in raw.get("items", []) if str(r.get("description") or "").strip()],
        "cancellations": [map_row(r) for r in raw.get("cancellations", []) if str(r.get("description") or "").strip()],
    }


def _sanitize_fo_journal(raw: dict[str, Any]) -> dict[str, Any]:
    def map_row(r: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {
            "tx_date": str(r.get("tx_date") or ""),
            "dept_no": int(r.get("dept_no") or 0),
            "department": str(r.get("department") or "").strip(),
            "room_no": str(r.get("room_no") or "").strip(),
            "bill_no": str(r.get("bill_no") or "").strip(),
            "art_no": str(r.get("art_no") or "").strip(),
            "qty": _clean_qty(r.get("qty")),
            "description": str(r.get("description") or "").strip(),
            "amount": float(r.get("amount") or 0),
        }
        if r.get("segment"):
            out["segment"] = str(r["segment"]).strip()
        return out

    return {
        "date_from": str(raw.get("date_from") or ""),
        "date_to": str(raw.get("date_to") or ""),
        "items": [map_row(r) for r in raw.get("items", []) if str(r.get("description") or "").strip()],
        "cancellations": [map_row(r) for r in raw.get("cancellations", []) if str(r.get("description") or "").strip()],
    }


def _sanitize_receiving(raw: dict[str, Any]) -> dict[str, Any]:
    items = []
    for r in raw.get("items", []):
        desc = str(r.get("description") or "").strip()
        if not desc:
            continue
        raw_qty = r.get("qty")
        qty_val = float(raw_qty) if raw_qty not in (None, "") else 1.0
        val_amt = float(r.get("value") or 0)
        raw_unit_price = r.get("unit_price")
        unit_price = (
            float(raw_unit_price)
            if raw_unit_price not in (None, "", 0, 0.0)
            else (round(val_amt / qty_val, 2) if abs(qty_val) > 1e-9 else val_amt)
        )
        item_out: dict[str, Any] = {
            "receive_date": str(r.get("receive_date") or ""),
            "art_no": str(r.get("art_no") or "").strip(),
            "description": desc,
            "unit": str(r.get("unit") or "PCS").strip(),
            "unit_price": unit_price,
            "qty": qty_val,
            "value": val_amt,
            "doc_no": str(r.get("doc_no") or "").strip(),
            "delivery_note": str(r.get("delivery_note") or "").strip(),
            "supplier_name": str(r.get("supplier_name") or "Supplier Tidak Tercatat").strip(),
            "main_group": str(r.get("main_group") or "").strip(),
            "gl_account": str(r.get("gl_account") or "").strip(),
            "gl_jnr": int(r.get("gl_jnr") or 0),
            "rcv_kind": str(r.get("rcv_kind") or "INVENTORY").strip(),
        }
        if isinstance(r.get("qty_is_physical"), bool):
            item_out["qty_is_physical"] = r["qty_is_physical"]
        raw_store = str(r.get("store_no") or "").strip()
        if raw_store:
            item_out["store_no"] = raw_store.zfill(2) if raw_store.isdigit() and len(raw_store) == 1 else raw_store
        items.append(item_out)
    s = raw.get("summary") or {}
    summary_out: dict[str, Any] = {
        "journal_count": int(s.get("journal_count") or 0),
        "line_count": int(s.get("line_count") or len(items)),
        "matched_inventory": int(s.get("matched_inventory") or 0),
        "matched_fixed_asset": int(s.get("matched_fixed_asset") or 0),
        "fallback_gl_articles": int(s.get("fallback_gl_articles") or 0),
        "total_debit": float(s.get("total_debit") or 0),
        "total_credit": float(s.get("total_credit") or 0),
        "reconciled": bool(s.get("reconciled", True)),
    }
    if s.get("receiving_source") in ("rcv_to_gl", "hybrid", "live_stock_in"):
        summary_out["receiving_source"] = s["receiving_source"]
    if isinstance(s.get("gl_posted"), bool):
        summary_out["gl_posted"] = s["gl_posted"]
    if s.get("gl_inventory_rows") is not None:
        summary_out["gl_inventory_rows"] = int(s["gl_inventory_rows"])
    if s.get("live_inventory_rows") is not None:
        summary_out["live_inventory_rows"] = int(s["live_inventory_rows"])
    if s.get("gl_max_date") is not None:
        summary_out["gl_max_date"] = str(s["gl_max_date"]) or None
    if isinstance(s.get("full_period_covered"), bool):
        summary_out["full_period_covered"] = s["full_period_covered"]
    if isinstance(s.get("qty_is_physical"), bool):
        summary_out["qty_is_physical"] = s["qty_is_physical"]
    return {
        "date_from": raw.get("date_from"),
        "date_to": raw.get("date_to"),
        "items": items,
        "summary": summary_out,
    }


def _sanitize_occupancy(raw: dict[str, Any]) -> dict[str, Any]:
    """Menyusun ringkasan okupansi bebas PII (wajib pii_masked=True sesuai UU PDP)."""
    s = raw.get("summary") or {}
    cats = [
        {
            "zikatnr": int(c.get("zikatnr") or 0),
            "code": str(c.get("code") or "").strip(),
            "description": str(c.get("description") or "").strip(),
            "max_rooms": int(c.get("max_rooms") or 0),
        }
        for c in raw.get("categories", [])
    ]
    return {
        "pii_masked": True,
        "business_date": str(raw.get("business_date") or ""),
        "summary": {
            "total_rooms_registered": int(s.get("total_rooms_registered") or 0),
            "sleeping_rooms": int(s.get("sleeping_rooms") or 0),
            "room_categories": int(s.get("room_categories") or len(cats)),
            "hk_status_counts": {str(k): int(v) for k, v in (s.get("hk_status_counts") or {}).items()},
            "active_reservations": int(s.get("active_reservations") or 0),
            "in_house": int(s.get("in_house") or 0),
            "reserved_future": int(s.get("reserved_future") or 0),
        },
        "categories": cats,
    }


def _sanitize_finance(raw: dict[str, Any]) -> dict[str, Any]:
    """Menyusun ringkasan GL/AR bebas PII (wajib pii_masked=True sesuai UU PDP)."""
    s = raw.get("summary") or {}
    out: dict[str, Any] = {
        "pii_masked": True,
        "business_date": str(raw.get("business_date") or ""),
        "summary": {
            "gl_main_groups_count": int(s.get("gl_main_groups_count") or 0),
            "gl_fstype_count": int(s.get("gl_fstype_count") or 0),
            "gl_acct_samples_count": int(s.get("gl_acct_samples_count") or 0),
            "gl_journal_headers_total": int(s.get("gl_journal_headers_total") or 0),
            "gl_journals_by_jtype": {str(k): int(v) for k, v in (s.get("gl_journals_by_jtype") or {}).items()},
            "ar_group_balance_lines": int(s.get("ar_group_balance_lines") or 0),
            "ar_transferred_journal_lines": int(s.get("ar_transferred_journal_lines") or 0),
        },
    }
    if raw.get("ar_report_date"):
        out["ar_report_date"] = str(raw["ar_report_date"])
    return out


def _sanitize_response_for_log(resp_body: dict[str, Any]) -> dict[str, Any]:
    """Menyaring peringatan teks bebas dari respons API agar nominal rupiah tidak pernah tercetak ke log publik CI."""
    if not isinstance(resp_body, dict):
        return {}
    clean = dict(resp_body)
    raw_warn = clean.pop("warnings", None)
    if isinstance(raw_warn, list):
        clean["warnings_count"] = len(raw_warn)
    return clean


def _sanitize_pnl(raw: dict[str, Any]) -> dict[str, Any]:
    """Menyusun payload P&L bebas PII (Closed GL tahunan + GL harian + stock-out + transfer gudang)."""
    entries = []
    for e in raw.get("entries", []):
        entries.append(
            {
                "period_month": str(e.get("period_month") or ""),
                "entry_date": str(e.get("entry_date") or ""),
                "source_kind": str(e.get("source_kind") or "gl_journal"),
                "jtype": int(e.get("jtype") if e.get("jtype") is not None else -1),
                "dept_no": int(e.get("dept_no") or 0),
                "dept_name": str(e.get("dept_name") or "").strip(),
                "fs_type": int(e.get("fs_type") or 9),
                "fibukonto": str(e.get("fibukonto") or "").strip(),
                "account_name": str(e.get("account_name") or "").strip(),
                "outlet_hint": str(e["outlet_hint"]).strip() if e.get("outlet_hint") else None,
                "amount": round(float(e.get("amount") or 0.0), 2),
            }
        )
    statuses = []
    for ms in raw.get("month_statuses", []):
        statuses.append(
            {
                "period_month": str(ms.get("period_month") or ""),
                "status": str(ms.get("status") or "live_provisional"),
                "has_close_month": bool(ms.get("has_close_month")),
                "has_out_to_gl": bool(ms.get("has_out_to_gl")),
                "has_jv_inv": bool(ms.get("has_jv_inv")),
                "has_rcv_to_gl": bool(ms.get("has_rcv_to_gl")),
                "has_payroll": bool(ms.get("has_payroll")),
                "accounting_close_date": ms.get("accounting_close_date") or None,
                "inventory_gl_date": ms.get("inventory_gl_date") or None,
                "rcv_gl_date": ms.get("rcv_gl_date") or None,
                "data_through": ms.get("data_through") or None,
            }
        )
    s = raw.get("summary") or {}
    out: dict[str, Any] = {
        "pii_masked": True,
        "business_date": str(raw.get("business_date") or ""),
        "closing_dates": raw.get("closing_dates") or {},
        "month_statuses": statuses,
        "entries": entries,
        "summary": {
            "closed_months": [str(m) for m in (s.get("closed_months") or [])],
            "unclosed_months": [str(m) for m in (s.get("unclosed_months") or [])],
            "closed_gl_rows": int(s.get("closed_gl_rows") or 0),
            "daily_gl_rows": int(s.get("daily_gl_rows") or 0),
            "stock_out_rows": int(s.get("stock_out_rows") or 0),
            "store_transfer_rows": int(s.get("store_transfer_rows") or 0),
            "total_entries": len(entries),
            "gl_headers_scanned": int(s.get("gl_headers_scanned") or 0),
        },
    }
    if raw.get("date_from"):
        out["date_from"] = str(raw["date_from"])
    if raw.get("date_to"):
        out["date_to"] = str(raw["date_to"])
    return out


def fetch_chunk_payload(
    conn: Any,
    settings: Any,
    *,
    period_start: str,
    period_end: str,
    business_date: str,
    streams: list[str],
    property_id: str | None,
    include_enrichment: bool,
    dry_run: bool,
    expected_version: int | None,
    cloud_retries: int = 3,
    prefetched_fo: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Menarik potongan periode secara 100% baca-saja dari VHP Cloud menjadi payload ingest ketat."""
    effective_end = period_end
    payload_streams: dict[str, Any] = {}

    if "fo-turnover" in streams:
        fo_raw = (
            prefetched_fo
            if prefetched_fo is not None
            else _call_with_cloud_retry(
                f"fo-turnover({effective_end})",
                lambda: fetch_cloud_fo_turnover(conn, settings, report_date=effective_end),
                retries=cloud_retries,
            )
        )
        # Bila Night Audit hari terakhir belum tertulis di NiteHist (mis. pukul 01.00-05.00 WIB),
        # mundur 1 hari (tetap >= period_start) agar period_end selalu menunjuk hari tutup buku sah.
        if not fo_raw.get("departments_turnover") and effective_end > period_start:
            fallback_end = (date.fromisoformat(effective_end) - timedelta(days=1)).isoformat()
            fo_retry = _call_with_cloud_retry(
                f"fo-turnover({fallback_end})",
                lambda: fetch_cloud_fo_turnover(conn, settings, report_date=fallback_end),
                retries=cloud_retries,
            )
            if fo_retry.get("departments_turnover"):
                fo_raw = fo_retry
                effective_end = fallback_end
        if not fo_raw.get("departments_turnover"):
            raise RuntimeError(
                f"F/O Turnover (rf=85) kosong pada {period_end} (dan hari sebelumnya); Night Audit belum tersedia."
            )
        payload_streams["fo_turnover"] = _sanitize_fo_turnover(fo_raw)

    if "pos-journal" in streams:
        pos_raw = _call_with_cloud_retry(
            f"pos-journal({period_start}..{effective_end})",
            lambda: fetch_cloud_pos_journal(
                conn,
                settings,
                date_from=period_start,
                date_to=effective_end,
                include_article_turnover=False,
                include_cancellations=True,
                include_categories=include_enrichment,
            ),
            retries=cloud_retries,
        )
        payload_streams["pos_journal"] = _sanitize_pos_journal(pos_raw)

    if "fo-journal" in streams:
        fo_jnl_raw = _call_with_cloud_retry(
            f"fo-journal({period_start}..{effective_end})",
            lambda: fetch_cloud_fo_journal(
                conn,
                settings,
                date_from=period_start,
                date_to=effective_end,
                include_cancellations=True,
                include_segments=include_enrichment,
            ),
            retries=cloud_retries,
        )
        payload_streams["fo_journal"] = _sanitize_fo_journal(fo_jnl_raw)

    if "receiving" in streams:
        rcv_raw = _call_with_cloud_retry(
            f"receiving({period_start}..{effective_end})",
            lambda: fetch_cloud_receiving_gl(
                conn,
                settings,
                date_from=period_start,
                date_to=effective_end,
            ),
            retries=cloud_retries,
        )
        payload_streams["receiving"] = _sanitize_receiving(rcv_raw)

    if "occupancy" in streams:
        occ_raw = _call_with_cloud_retry(
            "occupancy",
            lambda: fetch_cloud_occupancy_snapshot(conn, settings, mask_pii=True),
            retries=cloud_retries,
        )
        payload_streams["occupancy"] = _sanitize_occupancy(occ_raw)

    if "finance" in streams:
        fin_raw = _call_with_cloud_retry(
            "finance",
            lambda: fetch_cloud_finance_gl_ar(conn, settings, mask_pii=True),
            retries=cloud_retries,
        )
        payload_streams["finance"] = _sanitize_finance(fin_raw)

    if "pnl" in streams:
        pnl_raw = _call_with_cloud_retry(
            "pnl",
            lambda: fetch_cloud_pnl_snapshot(conn, settings, date_from=period_start, date_to=effective_end),
            retries=cloud_retries,
        )
        payload_streams["pnl"] = _sanitize_pnl(pnl_raw)

    payload: dict[str, Any] = {
        "source": "vhp_cloud_readonly",
        "readonly_enforced": True,
        "period_start": period_start,
        "period_end": effective_end,
        "business_date": business_date,
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "dry_run": dry_run,
        "streams": payload_streams,
    }
    if property_id:
        payload["property_id"] = property_id
    if expected_version is not None:
        payload["expected_version"] = expected_version
    return payload


def _resolve_default_window(
    conn: Any,
    settings: Any,
    date_from: str | None,
    date_to: str | None,
    *,
    cloud_retries: int = 3,
) -> tuple[str, str, str]:
    today_res = _call_with_cloud_retry(
        "read-todaybl",
        lambda: call_cloud_readonly_procedure(conn, settings, procedure="read-todaybl.p", input_values={}),
        retries=cloud_retries,
    )
    bdate = str(today_res.get("outputs", {}).get("to-day") or "").strip()
    if not bdate:
        raise RuntimeError("Gagal membaca business_date dari read-todaybl.p.")

    if date_to and date_to.strip():
        resolved_to = date.fromisoformat(date_to.strip()).isoformat()
    else:
        resolved_to = _call_with_cloud_retry(
            "latest-nitehist-date",
            lambda: _resolve_latest_nitehist_date(conn, settings, bdate, rf=85),
            retries=cloud_retries,
        )

    if date_from and date_from.strip():
        resolved_from = date.fromisoformat(date_from.strip()).isoformat()
    else:
        to_obj = date.fromisoformat(resolved_to)
        resolved_from = date(to_obj.year, to_obj.month, 1).isoformat()

    return bdate, resolved_from, resolved_to


def _read_dotenv_fallback(env_file: Path | None) -> dict[str, str]:
    """Membaca pasangan kunci=nilai dari berkas .env aktif bila variabel tidak diset lewat os.environ."""
    if env_file is None or not env_file.is_file():
        return {}
    out: dict[str, str] = {}
    for raw in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def _previous_month_window(iso_date: str) -> tuple[str, str]:
    """Mengembalikan rentang kalender penuh (YYYY-MM-01, YYYY-MM-akhir) bulan sebelum `iso_date`."""
    d = date.fromisoformat(iso_date)
    prev_end = date(d.year, d.month, 1) - timedelta(days=1)
    prev_start = date(prev_end.year, prev_end.month, 1)
    return prev_start.isoformat(), prev_end.isoformat()


# Batas bawah data live VHP Cloud agar ekspor manual historis Jan-Okt 2026 tidak pernah disentuh sinkronisasi otomatis.
# Aplikasi tidak membakukan jadwal tutup buku: bulan sebelumnya (>= VHP_LIVE_START_DATE) tetap diperiksa berkala
# pada tanggal berapa pun agar penyesuaian VHP pasca pergantian bulan otomatis tercermin di dasbor.
VHP_LIVE_START_DATE = "2026-11-01"


def _format_fixed_2(value: Any) -> str:
    try:
        dec = Decimal(str(0 if value is None else value))
    except (InvalidOperation, ValueError):
        return "0.00"
    if not dec.is_finite():
        return "0.00"
    quantized = dec.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if quantized == 0:
        return "0.00"
    return f"{quantized:.2f}"


def _compute_fo_turnover_fingerprint(fo: dict[str, Any]) -> str:
    """Sidik jari SHA-256 deterministik atas fo-turnover MTD (identik dengan computeFoTurnoverFingerprint di TS)."""
    report_date = str(fo.get("report_date") or "").strip()
    gt = fo.get("grand_total_turnover") or {}
    gt_gross = _format_fixed_2(gt.get("mtd_gross"))
    gt_net = _format_fixed_2(gt.get("mtd_net"))
    depts_raw = fo.get("departments_turnover") or []
    depts_sorted = sorted(depts_raw, key=lambda d: int(d.get("dept_no") or 0))
    depts_str = ",".join(
        f"{int(d.get('dept_no') or 0)}:{_format_fixed_2(d.get('mtd_gross'))}:{_format_fixed_2(d.get('mtd_net'))}"
        for d in depts_sorted
    )
    canonical = f"{report_date}|{gt_gross}|{gt_net}|{depts_str}"
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _extract_last_backfill(
    status_body: dict[str, Any],
    prev_start: str,
    prev_end: str,
    stream_names: tuple[str, ...] = ("fo-turnover", "receiving", "all"),
) -> dict[str, Any] | None:
    streams_map = status_body.get("streams") or {}
    if not isinstance(streams_map, dict):
        return None
    for name in stream_names:
        st = streams_map.get(name)
        summary = st.get("summary") if isinstance(st, dict) else None
        last_bf = summary.get("last_backfill") if isinstance(summary, dict) else None
        if (
            isinstance(last_bf, dict)
            and str(last_bf.get("period_start") or "") == prev_start
            and str(last_bf.get("period_end") or "") == prev_end
        ):
            return last_bf
    return None


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _should_reconcile_prev_month(
    status_body: dict[str, Any],
    resolved_to: str,
    requested_streams: list[str],
    *,
    now_utc: datetime | None = None,
    interval_hours: int = 6,
    live_start_date: str = VHP_LIVE_START_DATE,
) -> bool:
    """Memeriksa ulang bulan sebelumnya tiap `interval_hours` jam pada tanggal berapa pun tanpa kunci tutup buku.

    Ekspor manual historis sebelum `live_start_date` (Jan-Okt 2026) dikecualikan agar tidak tertimpa.
    """
    if not status_body.get("ok"):
        return False
    if not any(s in requested_streams for s in ("fo-turnover", "receiving")):
        return False
    prev_start, prev_end = _previous_month_window(resolved_to)
    if prev_start < live_start_date:
        return False
    ref_now = now_utc or _utc_now()
    streams_map = status_body.get("streams") or {}
    if isinstance(streams_map, dict):
        latest_synced: datetime | None = None
        has_receiving_backfill = False
        prev_gl_unposted = False
        for name in ("receiving", "fo-turnover", "all"):
            st = streams_map.get(name)
            summary = st.get("summary") if isinstance(st, dict) else None
            last_bf = summary.get("last_backfill") if isinstance(summary, dict) else None
            if (
                isinstance(last_bf, dict)
                and str(last_bf.get("period_start") or "") == prev_start
                and str(last_bf.get("period_end") or "") == prev_end
            ):
                if name in ("receiving", "all"):
                    has_receiving_backfill = True
                    if (
                        last_bf.get("gl_posted") is False
                        or last_bf.get("receiving_source") in ("live_stock_in", "hybrid")
                    ):
                        prev_gl_unposted = True
                raw_ts = str(last_bf.get("synced_at") or "").strip()
                if raw_ts:
                    try:
                        synced_dt = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
                        if latest_synced is None or synced_dt > latest_synced:
                            latest_synced = synced_dt
                    except ValueError:
                        pass
        if "receiving" in requested_streams and not has_receiving_backfill:
            return True
        # Debounce 1 jam saat RCV To GL bulan lalu belum terkonfirmasi penuh agar jitter cron
        # GitHub Actions antar slot 03:17, 06:17, dan 09:17 WIB tidak pernah melewatkan cek GL.
        effective_interval_hours = min(interval_hours, 1) if prev_gl_unposted else interval_hours
        if latest_synced is not None and (ref_now - latest_synced) < timedelta(hours=effective_interval_hours):
            return False
    return True


def _should_use_smart_pulse(
    status_body: dict[str, Any],
    resolved_to: str,
    requested_streams: list[str],
) -> bool:
    """Hanya izinkan mode pulse ringan bila seluruh stream Night Audit yang diminta sudah final sampai resolved_to."""
    if not status_body.get("ok"):
        return False
    streams_map = status_body.get("streams") or {}
    if not isinstance(streams_map, dict):
        return False
    required_audit_streams = [s for s in ("fo-turnover", "pos-journal", "fo-journal") if s in requested_streams]
    if not required_audit_streams:
        return False
    for name in required_audit_streams:
        st = streams_map.get(name) or {}
        if not isinstance(st, dict):
            return False
        if str(st.get("periodEnd") or "") != resolved_to or st.get("status") != "ok":
            return False
        if name == "fo-turnover":
            summary = st.get("summary") or {}
            if isinstance(summary, dict) and summary.get("revenue_open_day") is True:
                return False
    return True


def run_sync_cycle(args: argparse.Namespace) -> list[dict[str, Any]]:
    settings = load_settings()
    _ensure_metadata_catalog(settings)
    dotenv_vals = _read_dotenv_fallback(settings.env_file)

    def env_get(key: str) -> str:
        return (os.environ.get(key) or dotenv_vals.get(key) or "").strip()

    target_url = (args.target_url or env_get("VHP_VERCEL_INGEST_URL")).strip()
    bearer_secret = env_get("VHP_INGEST_SECRET") or env_get("CRON_SECRET")
    property_id = (args.property_id or env_get("SHEETS_PROPERTY_ID")).strip() or None

    requested_streams = [s.strip() for s in args.streams.split(",") if s.strip()]
    invalid = [s for s in requested_streams if s not in VALID_STREAMS]
    if invalid:
        raise ValueError(f"Stream tidak dikenal: {invalid}. Pilih dari {VALID_STREAMS}.")

    conn = connect_db(settings.db_path)
    try:
        bdate, resolved_from, resolved_to = _resolve_default_window(
            conn, settings, args.date_from, args.date_to, cloud_retries=args.retries
        )
        chunks = split_month_chunks(resolved_from, resolved_to) if args.chunk_by_month else [(resolved_from, resolved_to)]

        # Mode cerdas untuk jadwal harian pasca-Night Audit (GitHub Actions vhp-cloud-stream.yml): bila seluruh stream Night Audit
        # terbaru sudah final tersimpan di server, kirim pulse ringan occupancy + receiving agar latensi < 10 detik,
        # sekaligus membawa expected_version dari GET untuk menegakkan OCC.
        smart_pulse_only = False
        discovered_version: int | None = None
        status_body: dict[str, Any] = {}
        reconcile_prev_month = False
        explicit_dates = bool((args.date_from and args.date_from.strip()) or (args.date_to and args.date_to.strip()))
        if args.smart_incremental and not args.dry_run and target_url and bearer_secret and len(chunks) == 1:
            st_code, st_body = _http_json_request(
                url=target_url,
                method="GET",
                bearer_secret=bearer_secret,
                timeout_s=30,
                retries=2,
                no_proxy=args.no_proxy,
            )
            if st_code == 200 and st_body.get("ok"):
                status_body = st_body
                raw_ver = st_body.get("version")
                if isinstance(raw_ver, int) and raw_ver >= 1:
                    discovered_version = raw_ver
                smart_pulse_only = _should_use_smart_pulse(st_body, resolved_to, requested_streams)
                if not explicit_dates:
                    prev_start, prev_end = _previous_month_window(resolved_to)
                    fo_period_end = str(((st_body.get("streams") or {}).get("fo-turnover") or {}).get("periodEnd") or "")
                    # Bila perpindahan bulan melewatkan hari akhir bulan lalu (mis. 31 Des belum tersinkron),
                    # tarik bulan lalu secara penuh lebih dulu sebelum bulan berjalan tanpa membatasi tanggal.
                    if prev_start >= VHP_LIVE_START_DATE and fo_period_end and fo_period_end < prev_end:
                        chunks = [(prev_start, prev_end), *chunks]
                        smart_pulse_only = False
                    elif _should_reconcile_prev_month(
                        st_body,
                        resolved_to,
                        requested_streams,
                    ):
                        reconcile_prev_month = True

        next_expected_version: int | None = args.expected_version if args.expected_version is not None else discovered_version

        results: list[dict[str, Any]] = []
        for idx, (c_start, c_end) in enumerate(chunks):
            is_last_chunk = idx == len(chunks) - 1
            if smart_pulse_only:
                chunk_streams = [s for s in requested_streams if s in ("occupancy", "receiving", "finance", "pnl")]
                if not chunk_streams:
                    chunk_streams = ["occupancy"]
            else:
                # Stream occupancy, finance & pnl hanya ditarik pada potongan terakhir agar hemat panggilan AppServer.
                chunk_streams = [
                    s for s in requested_streams if is_last_chunk or s not in ("occupancy", "finance", "pnl")
                ]

            payload = fetch_chunk_payload(
                conn,
                settings,
                period_start=c_start,
                period_end=c_end,
                business_date=bdate,
                streams=chunk_streams,
                property_id=property_id,
                include_enrichment=not args.skip_enrichment,
                dry_run=bool(args.remote_dry_run),
                expected_version=next_expected_version,
                cloud_retries=args.retries,
            )

            fo_stream = payload["streams"].get("fo_turnover") or {}
            summary_row: dict[str, Any] = {
                "period_start": payload["period_start"],
                "period_end": payload["period_end"],
                "business_date": bdate,
                "mode": "smart_pulse" if smart_pulse_only else "full_chunk",
                "streams": list(payload["streams"].keys()),
                # Bebas nominal omset rupiah: log stdout GitHub Actions pada repo publik dapat dibaca umum.
                "fo_departments": len(fo_stream.get("departments_turnover") or []),
                "pos_items": len((payload["streams"].get("pos_journal") or {}).get("items", [])),
                "pos_cancellations": len((payload["streams"].get("pos_journal") or {}).get("cancellations", [])),
                "fo_items": len((payload["streams"].get("fo_journal") or {}).get("items", [])),
                "fo_cancellations": len((payload["streams"].get("fo_journal") or {}).get("cancellations", [])),
                "receiving_items": len((payload["streams"].get("receiving") or {}).get("items", [])),
                "receiving_source": ((payload["streams"].get("receiving") or {}).get("summary") or {}).get("receiving_source"),
                "receiving_gl_posted": ((payload["streams"].get("receiving") or {}).get("summary") or {}).get("gl_posted"),
                "occupancy_in_house": ((payload["streams"].get("occupancy") or {}).get("summary") or {}).get("in_house"),
                "pnl_entries": len((payload["streams"].get("pnl") or {}).get("entries", [])),
            }

            if args.dry_run:
                summary_row["push_status"] = "dry_run_local_only"
                results.append(summary_row)
                continue

            status_code, resp_body = _http_json_request(
                url=target_url,
                method="POST",
                bearer_secret=bearer_secret,
                payload=payload,
                timeout_s=90,
                retries=args.retries,
                no_proxy=args.no_proxy,
            )
            summary_row["http_status"] = status_code
            summary_row["response"] = _sanitize_response_for_log(resp_body)
            results.append(summary_row)
            if status_code != 200 or not resp_body.get("ok"):
                raise RuntimeError(
                    f"Ingest gagal untuk {c_start}..{c_end} (HTTP {status_code}): {resp_body.get('error', resp_body)}"
                )
            if isinstance(resp_body.get("version"), int):
                next_expected_version = resp_body["version"]

        # Rekonsiliasi berkala bulan sebelumnya (tanpa kunci tutup buku di aplikasi): tiap 6 jam pada tanggal berapa pun,
        # cek ringan fo-turnover bulan lalu untuk mendeteksi penyesuaian VHP pasca pergantian bulan.
        # Bila fo-turnover berubah (atau sidik jari belum tercatat), tarik ulang seluruh stream operasional bulan lalu;
        # bila sama, cukup sinkronkan receiving (idempoten) agar transfer RCV To GL susulan langsung masuk.
        if reconcile_prev_month and not args.dry_run and status_body.get("ok"):
            prev_start, prev_end = _previous_month_window(resolved_to)
            stored_bf = _extract_last_backfill(status_body, prev_start, prev_end, ("fo-turnover", "all"))
            stored_fo_fp = (
                str(stored_bf.get("fo_fingerprint"))
                if isinstance(stored_bf, dict) and isinstance(stored_bf.get("fo_fingerprint"), str)
                else None
            )
            prev_fo_raw: dict[str, Any] | None = None
            fo_changed = False
            if "fo-turnover" in requested_streams:
                prev_fo_raw = _call_with_cloud_retry(
                    f"prev-fo-turnover({prev_end})",
                    lambda: fetch_cloud_fo_turnover(conn, settings, report_date=prev_end),
                    retries=args.retries,
                )
                if prev_fo_raw.get("departments_turnover"):
                    prev_fo_sanitized = _sanitize_fo_turnover(prev_fo_raw)
                    prev_fo_fp = _compute_fo_turnover_fingerprint(prev_fo_sanitized)
                    fo_changed = stored_fo_fp is None or prev_fo_fp != stored_fo_fp

            if fo_changed:
                prev_streams = [
                    s for s in ("fo-turnover", "pos-journal", "fo-journal", "receiving") if s in requested_streams
                ]
                prev_mode = "prev_month_full_reconcile"
            elif "receiving" in requested_streams:
                prev_streams = ["receiving"]
                prev_mode = "prev_month_receiving_reconcile"
            else:
                prev_streams = []
                prev_mode = ""

            if prev_streams:
                prev_payload = fetch_chunk_payload(
                    conn,
                    settings,
                    period_start=prev_start,
                    period_end=prev_end,
                    business_date=bdate,
                    streams=prev_streams,
                    property_id=property_id,
                    include_enrichment=not args.skip_enrichment if fo_changed else False,
                    dry_run=bool(args.remote_dry_run),
                    expected_version=next_expected_version,
                    cloud_retries=args.retries,
                    prefetched_fo=prev_fo_raw if fo_changed else None,
                )
                p_code, p_body = _http_json_request(
                    url=target_url,
                    method="POST",
                    bearer_secret=bearer_secret,
                    payload=prev_payload,
                    timeout_s=90,
                    retries=args.retries,
                    no_proxy=args.no_proxy,
                )
                results.append(
                    {
                        "period_start": prev_start,
                        "period_end": prev_end,
                        "business_date": bdate,
                        "mode": prev_mode,
                        "streams": list(prev_payload["streams"].keys()),
                        "receiving_items": len((prev_payload["streams"].get("receiving") or {}).get("items", [])),
                        "receiving_source": ((prev_payload["streams"].get("receiving") or {}).get("summary") or {}).get("receiving_source"),
                        "receiving_gl_posted": ((prev_payload["streams"].get("receiving") or {}).get("summary") or {}).get("gl_posted"),
                        "http_status": p_code,
                        "response": _sanitize_response_for_log(p_body),
                    }
                )
                if p_code != 200 or not p_body.get("ok"):
                    raise RuntimeError(
                        f"Rekonsiliasi bulan lalu gagal ({prev_start}..{prev_end}, HTTP {p_code}): {p_body.get('error', p_body)}"
                    )
                if isinstance(p_body.get("version"), int):
                    next_expected_version = p_body["version"]
        return results
    finally:
        conn.close()


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Worker headless baca-saja VHP Cloud -> Vercel Ingest API -> Supabase.",
    )
    p.add_argument("--date-from", default=None, help="Tanggal awal YYYY-MM-DD (bawaan: tanggal 1 bulan audit aktif).")
    p.add_argument("--date-to", default=None, help="Tanggal akhir YYYY-MM-DD (bawaan: Night Audit terakhir di Cloud).")
    p.add_argument(
        "--streams",
        default="fo-turnover,pos-journal,fo-journal,receiving,occupancy,pnl",
        help="Daftar stream dipisah koma (fo-turnover,pos-journal,fo-journal,receiving,occupancy,finance,pnl).",
    )
    p.add_argument("--chunk-by-month", action="store_true", help="Pecah rentang lintas bulan menjadi per bulan kalender.")
    p.add_argument("--skip-enrichment", action="store_true", help="Lewati pengayaan kategori POS & segmen F/O.")
    p.add_argument(
        "--smart-incremental",
        action="store_true",
        help="Bila Night Audit terbaru sudah tersinkron di server, cukup kirim pulse occupancy + receiving.",
    )
    p.add_argument("--target-url", default=None, help="URL endpoint POST /api/ingest/vhp-cloud (bawaan: env VHP_VERCEL_INGEST_URL).")
    p.add_argument("--property-id", default=None, help="UUID properti (bawaan: env SHEETS_PROPERTY_ID).")
    p.add_argument("--expected-version", type=int, default=None, help="Versi OCC yang diharapkan pada potongan pertama.")
    p.add_argument("--dry-run", action="store_true", help="Tarik & validasi lokal tanpa mengirim POST ke server.")
    p.add_argument("--remote-dry-run", action="store_true", help="Kirim POST dengan dry_run=true (server memvalidasi tanpa tulis DB).")
    p.add_argument("--retries", type=int, default=3, help="Jumlah percobaan ulang HTTP untuk galat 5xx/jaringan (bawaan: 3).")
    p.add_argument("--no-proxy", action="store_true", help="Lewati variabel HTTP_PROXY untuk host target.")
    p.add_argument("--watch-seconds", type=int, default=0, help="Bila > 0, ulangi siklus otomatis setiap N detik (mode daemon systemd).")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    while True:
        started = time.monotonic()
        results = run_sync_cycle(args)
        print(json.dumps({"ok": True, "chunks": results, "elapsed_s": round(time.monotonic() - started, 2)}, ensure_ascii=False, indent=2))
        if args.watch_seconds <= 0 or _STOP_REQUESTED:
            return 0
        # Tidur singkat secara bertahap agar SIGTERM segera merespons tanpa menunggu penuh.
        deadline = time.monotonic() + max(60, args.watch_seconds)
        while time.monotonic() < deadline and not _STOP_REQUESTED:
            time.sleep(min(2.0, max(0.1, deadline - time.monotonic())))
        if _STOP_REQUESTED:
            return 0


if __name__ == "__main__":
    raise SystemExit(main())
