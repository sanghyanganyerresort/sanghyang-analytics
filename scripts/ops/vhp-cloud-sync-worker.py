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
import gzip
import hashlib
import json
import os
import re
import signal
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from contextlib import ExitStack
from datetime import UTC, date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path
from typing import Any, TypeVar
from urllib.parse import urlparse

# Kunci mode headless & read-only sebelum memuat konfigurasi vhp_linux.
os.environ["VHP_HEADLESS_MODE"] = "true"
os.environ["VHP_DATA_MODE"] = "cloud_readonly_pure"
os.environ["VHP_CLOUD_READONLY"] = "true"
os.environ["VHP_CLOUD_SYNC_ENABLED"] = "true"
# Jalur sinkronisasi harian terisolasi total dari mode tulis F&B Recipe Slot 53.
os.environ["VHP_CLOUD_RECIPE_WRITE_ENABLED"] = "false"

REPO_ROOT = Path(__file__).resolve().parents[2]
VHP_LINUX_DIR = REPO_ROOT / "vhp-linux"
if str(VHP_LINUX_DIR) not in sys.path:
    sys.path.insert(0, str(VHP_LINUX_DIR))

from vhp_linux.cloud_client import (  # noqa: E402
    CloudUpstreamError,
    _resolve_latest_nitehist_date,
    call_cloud_readonly_procedure,
    cloud_sync_cycle_cache,
    fetch_cloud_finance_gl_ar,
    fetch_cloud_fo_journal,
    fetch_cloud_fo_turnover,
    fetch_cloud_inventory_audit,
    fetch_cloud_inventory_master,
    fetch_cloud_inventory_transfers,
    fetch_cloud_occupancy_snapshot,
    fetch_cloud_pnl_snapshot,
    fetch_cloud_pos_journal,
    fetch_cloud_pos_recipes,
    fetch_cloud_receiving_gl,
    fetch_cloud_report_archive,
    set_cycle_report_archive_range,
)
from vhp_linux.config import load_settings  # noqa: E402
from vhp_linux.db import bootstrap_from_windows_vhp, connect_db  # noqa: E402

VALID_STREAMS = (
    "fo-turnover",
    "pos-journal",
    "fo-journal",
    "receiving",
    "occupancy",
    "finance",
    "pnl",
    "inventory-master",
    "pos-recipes",
    "report-archive",
    "report-archive-daily",
    "inventory-transfers",
    "inventory-audit",
)
MASTER_CATALOG_STREAMS = ("inventory-master", "pos-recipes")
# Batas aman body request HTTP di Vercel Hobby/Pro adalah 4,5 MB; sisakan margin 0,5 MB untuk header & overhead.
VERCEL_SAFE_WIRE_LIMIT_BYTES = 4_000_000
# Batas ukuran JSON mentah (sebelum gzip) agar selaras dengan batas dekompresi 20 MB di endpoint server.
MAX_RAW_PAYLOAD_BYTES = 18_000_000
_WIB = timezone(timedelta(hours=7))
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
            if not _is_transient_cloud_error(exc) or attempt == attempts or _STOP_REQUESTED:
                raise
            backoff = min(15, 2 ** attempt)
            print(
                f"[vhp-worker] stream {label} gagal sementara ({attempt}/{attempts}): {exc}; ulang dalam {backoff} dtk...",
                file=sys.stderr,
            )
            _interruptible_sleep(backoff, sleep_fn=time.sleep, monotonic_fn=time.monotonic)
            if _STOP_REQUESTED:
                raise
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


def split_date_chunks(date_from: str, date_to: str, *, max_days: int = 10) -> list[tuple[str, str]]:
    """Memecah rentang tanggal menjadi sub-potongan maksimal `max_days` hari agar body POST aman di bawah batas Vercel 4,5 MB."""
    start = date.fromisoformat(date_from)
    end = date.fromisoformat(date_to)
    if end < start:
        raise ValueError(f"Rentang tanggal terbalik: {date_from} > {date_to}")
    step = max(1, int(max_days))
    chunks: list[tuple[str, str]] = []
    cur = start
    while cur <= end:
        chunk_end = min(cur + timedelta(days=step - 1), end)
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


def _encode_request_body(
    payload: dict[str, Any],
    *,
    compress_gzip: bool = True,
) -> tuple[bytes, bool, int]:
    """Serialisasi JSON deterministik + kompresi gzip opsional bila ukuran wire benar-benar lebih kecil."""
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if compress_gzip:
        compressed = gzip.compress(raw, compresslevel=6)
        if len(compressed) < len(raw):
            return compressed, True, len(raw)
    return raw, False, len(raw)


def _http_json_request(
    *,
    url: str,
    method: str,
    bearer_secret: str,
    payload: dict[str, Any] | None = None,
    timeout_s: int = 60,
    retries: int = 3,
    no_proxy: bool = False,
    compress_gzip: bool = True,
    preencoded_body: tuple[bytes, bool] | None = None,
) -> tuple[int, dict[str, Any]]:
    """Mengirim HTTP JSON (kompresi gzip opsional) dengan Authorization: Bearer + retry terukur untuk 5xx/429/jaringan."""
    if not url:
        raise ValueError("URL target ingest (VHP_VERCEL_INGEST_URL / --target-url) belum diisi.")
    if not bearer_secret:
        raise ValueError("Secret Bearer (VHP_INGEST_SECRET atau CRON_SECRET) belum diisi.")

    opener = _build_url_opener(url, no_proxy=no_proxy)
    body: bytes | None = None
    used_gzip = False
    if preencoded_body is not None:
        body, used_gzip = preencoded_body
    elif payload is not None:
        body, used_gzip, _raw_bytes = _encode_request_body(payload, compress_gzip=compress_gzip)
    headers = {
        "Authorization": f"Bearer {bearer_secret}",
        "Accept": "application/json",
        "User-Agent": "vhp-cloud-sync-worker/1.0",
    }
    if body is not None:
        headers["Content-Type"] = "application/json"
        if used_gzip:
            headers["Content-Encoding"] = "gzip"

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
            # Jangan pernah retry 400/401/403/404/409/413/415/422 (autentikasi, OCC, batas ukuran, atau validasi).
            if exc.code in (400, 401, 403, 404, 409, 413, 415, 422) or attempt == attempts:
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
        raw_unit = str(r.get("unit") or "").strip()
        is_non_physical = r.get("qty_is_physical") is False
        unit_val = "GL" if (is_non_physical and (not raw_unit or raw_unit.upper() == "PCS")) else (raw_unit or "PCS")
        item_out: dict[str, Any] = {
            "receive_date": str(r.get("receive_date") or ""),
            "art_no": str(r.get("art_no") or "").strip(),
            "description": desc,
            "unit": unit_val,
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


_LIVE_ROOM_TYPE_KEYS = (
    "krakatau",
    "krakatau_suite",
    "sanghyang_deluxe",
    "sanghyang_suite",
    "baduy_condo",
    "baduy_suite",
)


def _sanitize_room_type_counts(raw_map: Any) -> dict[str, int]:
    src = raw_map if isinstance(raw_map, dict) else {}
    return {k: max(0, int(src.get(k) or 0)) for k in _LIVE_ROOM_TYPE_KEYS}


def _sanitize_live_room_day(raw: Any) -> dict[str, Any] | None:
    """Menyaring snapshot kamar live open-day agar 100% hanya angka agregat per tipe kamar (bebas PII)."""
    if not isinstance(raw, dict):
        return None
    dt = _normalize_iso_date_str(raw.get("date"))
    if not dt:
        return None
    ci_dt = _normalize_iso_date_str(raw.get("hotel_ci_date"))
    out: dict[str, Any] = {
        "date": dt,
        "paid_by_type": _sanitize_room_type_counts(raw.get("paid_by_type")),
        "arrivals_by_type": _sanitize_room_type_counts(raw.get("arrivals_by_type")),
        "comp_by_type": _sanitize_room_type_counts(raw.get("comp_by_type")),
        "house_use_by_type": _sanitize_room_type_counts(raw.get("house_use_by_type")),
        "saleable_by_type": _sanitize_room_type_counts(raw.get("saleable_by_type")),
        "ooo_by_type": _sanitize_room_type_counts(raw.get("ooo_by_type")),
        "available_by_type": _sanitize_room_type_counts(raw.get("available_by_type")),
        "saleable_total": max(0, int(raw.get("saleable_total") or 0)),
        "ooo_total": max(0, int(raw.get("ooo_total") or 0)),
        "available_total": max(0, int(raw.get("available_total") or 0)),
        "unmapped_paid_rooms": max(0, int(raw.get("unmapped_paid_rooms") or 0)),
        "unmapped_house_use_rooms": max(0, int(raw.get("unmapped_house_use_rooms") or 0)),
        "paid_total": max(0, int(raw.get("paid_total") or 0)),
        "day_use_total": max(0, int(raw.get("day_use_total") or 0)),
        "arrivals_total": max(0, int(raw.get("arrivals_total") or 0)),
        "stay_over_total": max(0, int(raw.get("stay_over_total") or 0)),
        "comp_total": max(0, int(raw.get("comp_total") or 0)),
        "house_use_total": max(0, int(raw.get("house_use_total") or 0)),
        "paid_pax": max(0, int(raw.get("paid_pax") or 0)),
        "total_pax": max(0, int(raw.get("total_pax") or 0)),
        "room_revenue_local": round(float(raw.get("room_revenue_local") or 0.0), 2),
    }
    if ci_dt:
        out["hotel_ci_date"] = ci_dt
    return out


_DEMOGRAPHICS_AGE_KEYS = ("13-17", "18-24", "25-34", "35-44", "45-54", "55-64", "65+")


def _sanitize_guest_demographics(raw: Any) -> dict[str, Any] | None:
    """Menyusun agregat demografi tamu harian bebas PII dan bebas nominal rupiah (wajib pii_masked=True)."""
    if not isinstance(raw, dict):
        return None
    bdate = str(raw.get("business_date") or "").strip()[:10]
    date_from = str(raw.get("date_from") or "").strip()[:10]
    date_to = str(raw.get("date_to") or "").strip()[:10]
    if not (bdate and date_from and date_to):
        return None
    daily_clean: list[dict[str, Any]] = []
    for row in raw.get("daily") or []:
        if not isinstance(row, dict):
            continue
        day_iso = str(row.get("date") or "").strip()[:10]
        if not day_iso:
            continue
        g = row.get("gender") if isinstance(row.get("gender"), dict) else {}
        a = row.get("ages") if isinstance(row.get("ages"), dict) else {}
        cities = {
            str(k).strip()[:60]: max(0, int(v or 0))
            for k, v in (row.get("cities") or {}).items()
            if str(k).strip() and int(v or 0) > 0
        }
        provinces = {
            str(k).strip()[:60]: max(0, int(v or 0))
            for k, v in (row.get("provinces") or {}).items()
            if str(k).strip() and int(v or 0) > 0
        }
        nationalities = {
            str(k).strip()[:60]: max(0, int(v or 0))
            for k, v in (row.get("nationalities") or {}).items()
            if str(k).strip() and int(v or 0) > 0
        }
        daily_clean.append(
            {
                "date": day_iso,
                "guests": max(0, int(row.get("guests") or 0)),
                "room_stays": max(0, int(row.get("room_stays") or 0)),
                "gender": {
                    "female": max(0, int(g.get("female") or 0)),
                    "male": max(0, int(g.get("male") or 0)),
                    "unknown": max(0, int(g.get("unknown") or 0)),
                    "corrected_from_title": max(0, int(g.get("corrected_from_title") or 0)),
                },
                "ages": {k: max(0, int(a.get(k) or 0)) for k in _DEMOGRAPHICS_AGE_KEYS},
                "age_known": max(0, int(row.get("age_known") or 0)),
                "age_unknown": max(0, int(row.get("age_unknown") or 0)),
                "cities": cities,
                "city_known": max(0, int(row.get("city_known") or 0)),
                "city_unknown": max(0, int(row.get("city_unknown") or 0)),
                "provinces": provinces,
                "province_known": max(0, int(row.get("province_known") or 0)),
                "province_unknown": max(0, int(row.get("province_unknown") or 0)),
                "nationalities": nationalities,
                "nationality_known": max(0, int(row.get("nationality_known") or 0)),
                "nationality_unknown": max(0, int(row.get("nationality_unknown") or 0)),
            }
        )
    daily_clean.sort(key=lambda item: item["date"])
    return {
        "pii_masked": True,
        "business_date": bdate,
        "date_from": date_from,
        "date_to": date_to,
        "daily": daily_clean,
    }


def _resolve_demographics_window(
    status_body: dict[str, Any] | None,
    business_date: str,
    chunks: list[tuple[str, str]],
) -> tuple[str, str]:
    """Menentukan rentang tarik demografi tamu pada siklus terjadwal (otomatis 90 hari pertama kali, lalu bulan lalu + bulan berjalan)."""
    default_from = chunks[0][0] if chunks else f"{business_date[:7]}-01"
    default_to = business_date
    try:
        bdate_obj = date.fromisoformat(business_date)
    except ValueError:
        return (default_from, default_to)
    # Selalu mencakup tanggal 1 bulan sebelumnya agar check-in malam akhir bulan dan revisi profil setelah check-out
    # tetap tersinkron walau `chunks` hanya memuat bulan berjalan (rekonsiliasi bulan lalu berjalan di blok terpisah).
    prev_month_first = (bdate_obj.replace(day=1) - timedelta(days=1)).replace(day=1).isoformat()
    steady_from = min(default_from, prev_month_first)
    backfill_90_from = (bdate_obj - timedelta(days=90)).replace(day=1).isoformat()
    occ_stream = ((status_body or {}).get("streams") or {}).get("occupancy") or {}
    occ_summary = occ_stream.get("summary") if isinstance(occ_stream.get("summary"), dict) else {}
    synced_from = str(occ_summary.get("demographics_date_from") or "").strip()[:10]
    if not synced_from or synced_from > backfill_90_from:
        return (min(steady_from, backfill_90_from), default_to)
    return (steady_from, default_to)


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
    out: dict[str, Any] = {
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
    live_day = _sanitize_live_room_day(raw.get("live_room_day"))
    if live_day is not None:
        out["live_room_day"] = live_day
    guest_demo = _sanitize_guest_demographics(raw.get("guest_demographics"))
    if guest_demo is not None:
        out["guest_demographics"] = guest_demo
    return out


_RUPIAH_TEXT_RE = re.compile(
    r"\b(?:Rp\.?|IDR)\s*[\d.,]+(?:\s*(?:miliar|milyar|juta|jt|ribu|rb|k|m)\b)?(?:\s*(?:nett|net|\+\+|\+))?|\bRp\.?\b",
    re.IGNORECASE,
)


def _strip_rupiah_text(raw: Any, limit: int = 100) -> str:
    text = _RUPIAH_TEXT_RE.sub("", str(raw or "")).strip()
    text = re.sub(r"\s{2,}", " ", text).strip(" -·,/")
    return text[:limit]


def _sanitize_domain_catalog(raw: Any) -> dict[str, Any] | None:
    """Menyaring katalog domain menyeluruh VHP Cloud agar 100% bebas PII & bebas nominal rupiah."""
    if not isinstance(raw, dict):
        return None
    hotel_departments = [
        {"dept_no": int(d.get("dept_no") or 0), "name": _strip_rupiah_text(d.get("name"), 80)}
        for d in (raw.get("hotel_departments") or [])
        if isinstance(d, dict) and _strip_rupiah_text(d.get("name"), 80)
    ][:40]
    market_segments = [
        {
            "code": int(s.get("code") or 0),
            "group": int(s.get("group") or 0),
            "name": _strip_rupiah_text(s.get("name"), 80),
        }
        for s in (raw.get("market_segments") or [])
        if isinstance(s, dict) and _strip_rupiah_text(s.get("name"), 80)
    ][:60]
    segment_groups = [
        {"code": int(g.get("code") or 0), "name": _strip_rupiah_text(g.get("name"), 80)}
        for g in (raw.get("segment_groups") or [])
        if isinstance(g, dict) and _strip_rupiah_text(g.get("name"), 80)
    ][:30]
    booking_sources = [
        {"code": int(b.get("code") or 0), "name": _strip_rupiah_text(b.get("name"), 80)}
        for b in (raw.get("booking_sources") or [])
        if isinstance(b, dict) and _strip_rupiah_text(b.get("name"), 80)
    ][:40]
    rate_codes = []
    for r in (raw.get("rate_codes") or []):
        if not isinstance(r, dict):
            continue
        code = _strip_rupiah_text(r.get("code"), 40)
        desc = _strip_rupiah_text(r.get("description"), 100)
        if not code and not desc:
            continue
        code = code or desc[:40]
        desc = desc or code
        rate_codes.append(
            {
                "code": code,
                "description": desc,
                "segment_hint": _strip_rupiah_text(r.get("segment_hint"), 80) or None,
            }
        )
        if len(rate_codes) >= 60:
            break
    arr_by_cat = {
        _strip_rupiah_text(k, 60): max(0, int(v or 0))
        for k, v in (raw.get("arrangements_by_category") or {}).items()
        if _strip_rupiah_text(k, 60)
    }
    arr_samples = []
    for a in (raw.get("arrangements_samples") or []):
        if not isinstance(a, dict):
            continue
        code = _strip_rupiah_text(a.get("code"), 40)
        desc = _strip_rupiah_text(a.get("description"), 100) or code
        cat = _strip_rupiah_text(a.get("category"), 60) or "Umum"
        if not desc:
            continue
        arr_samples.append({"code": code, "description": desc, "category": cat})
        if len(arr_samples) >= 40:
            break
    fo_articles = [
        {
            "art_no": int(a.get("art_no") or 0),
            "name": _strip_rupiah_text(a.get("name"), 80),
            "art_type": int(a.get("art_type") or 0),
        }
        for a in (raw.get("fo_billing_articles") or [])
        if isinstance(a, dict) and _strip_rupiah_text(a.get("name"), 80)
    ][:60]
    payment_methods = [
        _strip_rupiah_text(x, 60) for x in (raw.get("payment_methods") or []) if _strip_rupiah_text(x, 60)
    ][:25]
    fo_divisions = [
        _strip_rupiah_text(x, 60) for x in (raw.get("fo_divisions") or []) if _strip_rupiah_text(x, 60)
    ][:35]
    gl_main_samples = [
        _strip_rupiah_text(x, 80) for x in (raw.get("gl_main_groups_samples") or []) if _strip_rupiah_text(x, 80)
    ][:30]
    night_audit_reports = [
        {"rf": int(n.get("rf") or 0), "title": _strip_rupiah_text(n.get("title"), 100)}
        for n in (raw.get("night_audit_reports") or [])
        if isinstance(n, dict) and _strip_rupiah_text(n.get("title"), 100)
    ][:45]
    currencies = []
    for c in (raw.get("currencies") or []):
        if not isinstance(c, dict):
            continue
        raw_code = str(c.get("code") or "").strip()
        code = (
            "IDR"
            if raw_code.lower().rstrip(".") in ("rp", "idr")
            else _strip_rupiah_text(raw_code, 16)
        )
        name = _strip_rupiah_text(c.get("name"), 60)
        if not code and not name:
            continue
        code = code or name[:16]
        name = name or code
        currencies.append({"code": code, "name": name})
        if len(currencies) >= 12:
            break
    return {
        "pii_masked": True,
        "hotel_departments": hotel_departments,
        "market_segments": market_segments,
        "segment_groups": segment_groups,
        "booking_sources": booking_sources,
        "rate_codes": rate_codes,
        "arrangements_total": max(0, int(raw.get("arrangements_total") or len(arr_samples))),
        "arrangements_by_category": arr_by_cat,
        "arrangements_samples": arr_samples,
        "fo_billing_articles_total": max(0, int(raw.get("fo_billing_articles_total") or len(fo_articles))),
        "fo_billing_articles": fo_articles,
        "payment_methods": payment_methods,
        "fo_divisions": fo_divisions,
        "gl_main_groups_total": max(0, int(raw.get("gl_main_groups_total") or len(gl_main_samples))),
        "gl_main_groups_samples": gl_main_samples,
        "night_audit_reports_total": max(0, int(raw.get("night_audit_reports_total") or len(night_audit_reports))),
        "night_audit_reports": night_audit_reports,
        "currencies": currencies,
    }


def _sanitize_finance(raw: dict[str, Any]) -> dict[str, Any]:
    """Menyusun ringkasan GL/AR & katalog domain VHP bebas PII (wajib pii_masked=True sesuai UU PDP)."""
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
    domain_catalog = _sanitize_domain_catalog(raw.get("domain_catalog"))
    if domain_catalog is not None:
        out["domain_catalog"] = domain_catalog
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


def _sanitize_inventory_master(raw: dict[str, Any]) -> dict[str, Any]:
    """Menyusun stream Master Barang VHP (bebas PII) dalam format ringkas deterministik."""
    stores = [
        {
            "store_no": str(s.get("store_no") or "").strip(),
            "name": str(s.get("name") or "").strip(),
        }
        for s in raw.get("stores", [])
        if str(s.get("store_no") or "").strip() and str(s.get("name") or "").strip()
    ]
    main_groups = [
        {
            "group_no": int(g.get("group_no") or 0),
            "name": str(g.get("name") or "").strip(),
        }
        for g in raw.get("main_groups", [])
        if str(g.get("name") or "").strip()
    ]
    subgroups = [
        {
            "subgroup_no": int(g.get("subgroup_no") or 0),
            "name": str(g.get("name") or "").strip(),
        }
        for g in raw.get("subgroups", [])
        if int(g.get("subgroup_no") or 0) > 0
    ]
    items = []
    for it in raw.get("items", []):
        code = str(it.get("item_code") or "").strip()
        name = str(it.get("name") or "").strip()
        if not code or not name:
            continue
        raw_content = float(it.get("content") or 0)
        content = round(raw_content, 4) if raw_content > 0 else 1.0
        entry: dict[str, Any] = {
            "item_code": code,
            "name": name,
            "main_group_no": int(it.get("main_group_no") or 0),
            "subgroup_no": int(it.get("subgroup_no") or 0),
            "unit": str(it.get("unit") or "").strip() or None,
            "delivery_unit": str(it.get("delivery_unit") or "").strip() or None,
            "content": content,
            "vk_preis": round(float(it.get("vk_preis") or 0), 6),
            "ek_aktuell": round(float(it.get("ek_aktuell") or 0), 6),
            "ek_letzter": round(float(it.get("ek_letzter") or 0), 6),
        }
        if it.get("delivery_factor") is not None:
            entry["delivery_factor"] = round(float(it["delivery_factor"]), 4)
        if it.get("min_stock") is not None:
            entry["min_stock"] = round(float(it["min_stock"]), 4)
        items.append(entry)

    out: dict[str, Any] = {
        "cost_basis_param_1024": int(raw.get("cost_basis_param_1024") or 0),
        "stores": stores,
        "main_groups": main_groups,
        "subgroups": subgroups,
        "items": items,
    }
    bdate = str(raw.get("business_date") or "").strip()[:10]
    if bdate:
        out["business_date"] = bdate
    return out


def _sanitize_pos_recipes(raw: dict[str, Any]) -> dict[str, Any]:
    """Menyusun stream Artikel POS & Resep VHP (format tuple untuk recipe_lines agar < 3 MB)."""
    departments = [
        {"dept_no": int(d.get("dept_no") or 0), "name": str(d.get("name") or "").strip()}
        for d in raw.get("departments", [])
        if str(d.get("name") or "").strip()
    ]
    pos_subgroups = [
        {
            "dept_no": int(s.get("dept_no") or 0),
            "subgroup_no": int(s.get("subgroup_no") or 0),
            "name": str(s.get("name") or "").strip(),
        }
        for s in raw.get("pos_subgroups", [])
    ]
    pos_articles = []
    for a in raw.get("pos_articles", []):
        art_no = int(a.get("art_no") or 0)
        name = str(a.get("name") or "").strip()
        if art_no <= 0 or not name:
            continue
        pos_articles.append(
            {
                "dept_no": int(a.get("dept_no") or 0),
                "art_no": art_no,
                "name": name,
                "subgroup_no": int(a.get("subgroup_no") or 0),
                "main_group_no": int(a.get("main_group_no") or 0),
                "unit_price": round(float(a.get("unit_price") or 0), 2),
                "art_type": int(a.get("art_type") or 0),
                "recipe_no": int(a.get("recipe_no") or 0),
                "stock_art_no": int(a.get("stock_art_no") or 0),
                "store_no": str(a.get("store_no") or "").strip() or None,
                "is_open_item": bool(a.get("is_open_item")),
                "is_active": bool(a.get("is_active")),
            }
        )
    recipes = []
    for r in raw.get("recipes", []):
        rno = int(r.get("recipe_no") or 0)
        if rno <= 0:
            continue
        raw_port = int(r.get("raw_portion") if r.get("raw_portion") is not None else (r.get("portion") or 0))
        eff_port = max(int(r.get("portion") or raw_port or 1), 1)
        batch_cost = round(float(r.get("batch_cost_vhp") or 0), 6)
        unit_cost = round(
            float(r.get("unit_cost_vhp")) if r.get("unit_cost_vhp") is not None else batch_cost / eff_port,
            6,
        )
        recipes.append(
            {
                "recipe_no": rno,
                "name": str(r.get("name") or str(rno)).strip(),
                "category_no": int(r.get("category_no") or 0),
                "portion": eff_port,
                "raw_portion": raw_port,
                "batch_cost_vhp": batch_cost,
                "unit_cost_vhp": unit_cost,
                "created_date": str(r.get("created_date") or "").strip()[:10] or None,
                "modified_date": str(r.get("modified_date") or "").strip()[:10] or None,
            }
        )
    recipe_lines = []
    for ln in raw.get("recipe_lines", []):
        if not isinstance(ln, (list, tuple)) or len(ln) < 5:
            continue
        rno = int(ln[0] or 0)
        comp = str(ln[1] or "").strip()
        if rno <= 0 or not comp:
            continue
        recipe_lines.append([rno, comp, round(float(ln[2] or 0), 6), 1 if ln[3] else 0, round(float(ln[4] or 0), 4)])

    out: dict[str, Any] = {
        "cost_basis_param_1024": int(raw.get("cost_basis_param_1024") or 0),
        "departments": departments,
        "pos_subgroups": pos_subgroups,
        "pos_articles": pos_articles,
        "recipes": recipes,
        "recipe_lines": recipe_lines,
    }
    bdate = str(raw.get("business_date") or "").strip()[:10]
    if bdate:
        out["business_date"] = bdate
    return out


def _format_fixed_n(value: Any, digits: int) -> str:
    try:
        dec = Decimal(str(0 if value is None else value))
    except (InvalidOperation, ValueError):
        return f"{0:.{digits}f}"
    if not dec.is_finite():
        return f"{0:.{digits}f}"
    q = Decimal(10) ** (-digits)
    quantized = dec.quantize(q, rounding=ROUND_HALF_UP)
    if quantized == 0:
        return f"{0:.{digits}f}"
    return f"{quantized:.{digits}f}"


def _compute_inventory_master_hash(stream: dict[str, Any]) -> str:
    """Hash SHA-256 deterministik atas `inventory_master` (identik 1:1 dengan `computeInventoryMasterHash` di TS)."""
    stores = ",".join(
        f"{s['store_no']}:{s['name']}"
        for s in sorted(stream.get("stores", []), key=lambda x: str(x["store_no"]))
    )
    groups = ",".join(
        f"{int(g['group_no'])}:{g['name']}"
        for g in sorted(stream.get("main_groups", []), key=lambda x: int(x["group_no"]))
    )
    subs = ",".join(
        f"{int(s['subgroup_no'])}:{s['name']}"
        for s in sorted(stream.get("subgroups", []), key=lambda x: int(x["subgroup_no"]))
    )
    items = "\n".join(
        "|".join(
            [
                str(it["item_code"]),
                str(it["name"]),
                str(int(it.get("main_group_no") or 0)),
                str(int(it.get("subgroup_no") or 0)),
                str(it.get("unit") or ""),
                str(it.get("delivery_unit") or ""),
                _format_fixed_n(it.get("content", 1), 4),
                _format_fixed_n(it.get("delivery_factor"), 4) if it.get("delivery_factor") is not None else "",
                _format_fixed_n(it.get("min_stock"), 4) if it.get("min_stock") is not None else "",
                _format_fixed_n(it.get("vk_preis", 0), 6),
                _format_fixed_n(it.get("ek_aktuell", 0), 6),
                _format_fixed_n(it.get("ek_letzter", 0), 6),
            ]
        )
        for it in sorted(stream.get("items", []), key=lambda x: str(x["item_code"]))
    )
    canonical = f"im_v2|{int(stream.get('cost_basis_param_1024') or 0)}|{stores}|{groups}|{subs}\n{items}"
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _compute_pos_recipes_hash(stream: dict[str, Any]) -> str:
    """Hash SHA-256 deterministik atas `pos_recipes` (identik 1:1 dengan `computePosRecipesHash` di TS)."""
    depts = ",".join(
        f"{int(d['dept_no'])}:{d['name']}"
        for d in sorted(stream.get("departments", []), key=lambda x: int(x["dept_no"]))
    )
    subs = ",".join(
        f"{int(s['dept_no'])}:{int(s['subgroup_no'])}:{s['name']}"
        for s in sorted(stream.get("pos_subgroups", []), key=lambda x: (int(x["dept_no"]), int(x["subgroup_no"])))
    )
    arts = "\n".join(
        "|".join(
            [
                str(int(a["dept_no"])),
                str(int(a["art_no"])),
                str(a["name"]),
                str(int(a.get("subgroup_no") or 0)),
                str(int(a.get("main_group_no") or 0)),
                _format_fixed_n(a.get("unit_price", 0), 2),
                str(int(a.get("art_type") or 0)),
                str(int(a.get("recipe_no") or 0)),
                str(int(a.get("stock_art_no") or 0)),
                str(a.get("store_no") or ""),
                "1" if a.get("is_open_item") else "0",
                "1" if a.get("is_active") else "0",
            ]
        )
        for a in sorted(stream.get("pos_articles", []), key=lambda x: (int(x["dept_no"]), int(x["art_no"])))
    )
    recs = "\n".join(
        "|".join(
            [
                str(int(r["recipe_no"])),
                str(r["name"]),
                str(int(r.get("category_no") or 0)),
                str(int(r.get("portion") or 1)),
                str(int(r.get("raw_portion") if r.get("raw_portion") is not None else (r.get("portion") or 1))),
                _format_fixed_n(r.get("batch_cost_vhp", 0), 6),
                _format_fixed_n(r.get("unit_cost_vhp", 0), 6),
                str(r.get("created_date") or ""),
                str(r.get("modified_date") or ""),
            ]
        )
        for r in sorted(stream.get("recipes", []), key=lambda x: int(x["recipe_no"]))
    )
    sorted_lines = sorted(
        (
            int(ln[0]),
            str(ln[1]),
            1 if ln[3] else 0,
            _format_fixed_n(ln[2], 6),
            _format_fixed_n(ln[4], 4),
        )
        for ln in stream.get("recipe_lines", [])
    )
    lines = "\n".join(
        f"{rno}|{comp}|{qty_s}|{is_sub}|{lost_s}"
        for rno, comp, is_sub, qty_s, lost_s in sorted_lines
    )
    canonical = f"pr_v2|{int(stream.get('cost_basis_param_1024') or 0)}|{depts}|{subs}\n{arts}\n--\n{recs}\n--\n{lines}"
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _compute_stream_payload_hash(stream_name: str, stream_obj: dict[str, Any]) -> str:
    if stream_name == "inventory-master":
        return _compute_inventory_master_hash(stream_obj)
    if stream_name == "pos-recipes":
        return _compute_pos_recipes_hash(stream_obj)
    canonical_copy = {k: v for k, v in stream_obj.items() if k != "business_date"}
    encoded = json.dumps(canonical_copy, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _sanitize_report_archive(raw: dict[str, Any]) -> dict[str, Any]:
    """Menyusun payload arsip privat Marked VHP Report (NiteHist harian + GL Neraca/Trial Balance/Voucher + master)."""
    daily_archives = []
    for d in raw.get("daily_archives", []):
        rep_date = str(d.get("report_date") or "").strip()
        if not rep_date:
            continue
        raw_nh = d.get("nitehist_reports") or {}
        nh_clean: dict[str, list[str]] = {}
        if isinstance(raw_nh, dict):
            for k, v in raw_nh.items():
                if isinstance(v, list) and len(v) > 0:
                    nh_clean[str(k)] = [str(line) for line in v]
        daily_archives.append(
            {
                "report_date": rep_date,
                "nitehist_reports": nh_clean,
                "out_of_order": list(d.get("out_of_order") or []),
                "resplan_rows": list(d.get("resplan_rows") or []),
            }
        )

    raw_acct_close = str(raw.get("accounting_close_date") or "").strip()
    raw_bdate = str(raw.get("business_date") or "").strip()
    if raw.get("fiscal_year") is not None:
        default_fiscal_year = int(raw["fiscal_year"])
    elif len(raw_acct_close) >= 4 and raw_acct_close[:4].isdigit():
        default_fiscal_year = int(raw_acct_close[:4])
    elif len(raw_bdate) >= 4 and raw_bdate[:4].isdigit():
        default_fiscal_year = int(raw_bdate[:4])
    else:
        today_wib_str, _ = _expected_night_audit_dates_wib()
        default_fiscal_year = int(today_wib_str[:4])

    gl_bs_accounts = []
    for a in raw.get("gl_bs_accounts", []):
        fibu = str(a.get("fibukonto") or "").strip()
        if not fibu:
            continue
        actual_raw = a.get("actual_months") or []
        raw_fy = a.get("fiscal_year")
        raw_ob = a.get("opening_balance")
        gl_bs_accounts.append(
            {
                "fiscal_year": int(raw_fy) if raw_fy is not None else default_fiscal_year,
                "fibukonto": fibu,
                "account_name": str(a.get("account_name") or "").strip(),
                "fs_type": int(a.get("fs_type") or 0),
                "dept_no": int(a.get("dept_no") or 0),
                "dept_name": str(a.get("dept_name") or "").strip(),
                "opening_balance": round(float(raw_ob), 2) if raw_ob is not None else None,
                "actual_months": [round(float(x or 0.0), 2) for x in actual_raw[:12]],
            }
        )

    gl_bs_movements = []
    for m in raw.get("gl_bs_movements", []):
        fibu = str(m.get("fibukonto") or "").strip()
        dt = str(m.get("entry_date") or "").strip()
        pm = str(m.get("period_month") or dt[:7]).strip()
        if not fibu or not dt or not pm:
            continue
        gl_bs_movements.append(
            {
                "period_month": pm,
                "entry_date": dt,
                "jtype": int(m.get("jtype") or 0),
                "fibukonto": fibu,
                "debit": round(float(m.get("debit") or 0.0), 2),
                "credit": round(float(m.get("credit") or 0.0), 2),
            }
        )

    gl_vouchers_by_key: dict[tuple[str, int], dict[str, Any]] = {}
    for v in raw.get("gl_vouchers", []):
        dt = str(v.get("entry_date") or "").strip()[:10]
        if not dt:
            continue
        jnr = int(v.get("jnr") or 0)
        gl_vouchers_by_key[(dt, jnr)] = {
            "jnr": jnr,
            "entry_date": dt,
            "jtype": int(v.get("jtype") or 0),
            "refno": str(v.get("refno") or "").strip(),
            "description": str(v.get("description") or "").strip(),
            "debit": round(float(v.get("debit") or 0.0), 2),
            "credit": round(float(v.get("credit") or 0.0), 2),
        }
    gl_vouchers = [gl_vouchers_by_key[k] for k in sorted(gl_vouchers_by_key.keys())]

    raw_master = raw.get("master_snapshot")
    master_snapshot: dict[str, Any] | None = None
    if isinstance(raw_master, dict):
        master_snapshot = {
            "business_date": str(raw_master.get("business_date") or "").strip() or None,
            "accounting_close_date": str(raw_master.get("accounting_close_date") or "").strip() or None,
            "hotel_info": dict(raw_master.get("hotel_info") or {}),
            "htparams": dict(raw_master.get("htparams") or {}),
            "gl_departments": list(raw_master.get("gl_departments") or []),
            "gl_fstypes": list(raw_master.get("gl_fstypes") or []),
            "stores": list(raw_master.get("stores") or []),
            "suppliers": list(raw_master.get("suppliers") or []),
            "fixed_assets": list(raw_master.get("fixed_assets") or []),
            "open_bills": list(raw_master.get("open_bills") or []),
            "resplan_12m": list(raw_master.get("resplan_12m") or []),
            "h_rezept_count": int(raw_master.get("h_rezept_count") or 0),
            "inventory_articles_count": int(raw_master.get("inventory_articles_count") or 0),
        }

    out: dict[str, Any] = {
        "private_archive_only": True,
        "business_date": str(raw.get("business_date") or ""),
        "accounting_close_date": str(raw.get("accounting_close_date") or "").strip() or None,
        "date_from": str(raw.get("date_from") or ""),
        "date_to": str(raw.get("date_to") or ""),
        "daily_archives": daily_archives,
        "gl_bs_accounts": gl_bs_accounts,
        "gl_bs_movements": gl_bs_movements,
        "covered_movement_months": [str(m) for m in (raw.get("covered_movement_months") or []) if m],
        "gl_vouchers": gl_vouchers,
        "master_snapshot": master_snapshot,
        "summary": {
            "daily_days": len(daily_archives),
            "coa_count": len(gl_bs_accounts),
            "bs_movement_rows": len(gl_bs_movements),
            "voucher_rows": len(gl_vouchers),
            "has_master": master_snapshot is not None,
        },
    }
    if raw.get("fiscal_year") is not None:
        out["fiscal_year"] = int(raw["fiscal_year"])
    return out


def _sanitize_inventory_transfers(raw: dict[str, Any]) -> dict[str, Any]:
    items: list[dict[str, Any]] = []
    for row in raw.get("items") or []:
        qty = round(float(row.get("qty") or 0.0), 4)
        if qty <= 0:
            continue
        from_store = str(row.get("from_store_no") or "").strip().zfill(2)
        to_store = str(row.get("to_store_no") or "").strip().zfill(2)
        item_code = str(row.get("item_code") or "").strip()
        tx_date = str(row.get("transfer_date") or "").strip()[:10]
        if not tx_date or not from_store or not to_store or from_store == to_store or not item_code:
            continue
        amount = round(float(row.get("amount") or 0.0), 4)
        unit_price = round(float(row.get("unit_price") or 0.0), 4)
        if unit_price <= 0 and amount > 0:
            unit_price = round(amount / qty, 4)
        items.append(
            {
                "transfer_date": tx_date,
                "doc_no": str(row.get("doc_no") or "").strip(),
                "from_store_no": from_store,
                "to_store_no": to_store,
                "item_code": item_code,
                "qty": qty,
                "amount": amount,
                "unit_price": unit_price,
            }
        )
    items.sort(
        key=lambda x: (
            x["transfer_date"],
            x["doc_no"],
            x["from_store_no"],
            x["to_store_no"],
            x["item_code"],
            x["qty"],
            x["amount"],
        )
    )
    return {
        "business_date": str(raw.get("business_date") or "").strip()[:10] or None,
        "date_from": str(raw.get("date_from") or "").strip()[:10],
        "date_to": str(raw.get("date_to") or "").strip()[:10],
        "full_period_covered": bool(raw.get("full_period_covered", True)),
        "items": items,
    }


def _sanitize_inventory_audit(raw: dict[str, Any]) -> dict[str, Any]:
    balances: list[dict[str, Any]] = []
    for row in raw.get("balances") or []:
        store_no = str(row.get("store_no") or "").strip().zfill(2)
        item_code = str(row.get("item_code") or "").strip()
        if not store_no or not item_code:
            continue
        entry: dict[str, Any] = {
            "store_no": store_no,
            "item_code": item_code,
            "opening_qty": round(float(row.get("opening_qty") or 0.0), 4),
            "in_qty": round(float(row.get("in_qty") or 0.0), 4),
            "out_qty": round(float(row.get("out_qty") or 0.0), 4),
            "actual_qty": round(float(row.get("actual_qty") or 0.0), 4),
        }
        if row.get("receiving_in_qty") is not None:
            val = round(float(row.get("receiving_in_qty") or 0.0), 4)
            if abs(val) > 1e-6:
                entry["receiving_in_qty"] = val
        if row.get("transfer_in_qty") is not None:
            val = round(float(row.get("transfer_in_qty") or 0.0), 4)
            if abs(val) > 1e-6:
                entry["transfer_in_qty"] = val
        if row.get("transfer_out_qty") is not None:
            val = round(float(row.get("transfer_out_qty") or 0.0), 4)
            if abs(val) > 1e-6:
                entry["transfer_out_qty"] = val
        balances.append(entry)
    balances.sort(key=lambda x: (x["store_no"], x["item_code"]))
    return {
        "business_date": str(raw.get("business_date") or "").strip()[:10],
        "period_month": str(raw.get("period_month") or "").strip()[:10],
        "full_vhp_snapshot": bool(raw.get("full_vhp_snapshot", True)),
        "balances": balances,
    }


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
    prefetched_aud: dict[str, Any] | None = None,
    ra_include_daily: bool = True,
    ra_include_gl_bs: bool = True,
    ra_include_master: bool = True,
    inventory_intraday_end: str | None = None,
    demographics_from: str | None = None,
    demographics_to: str | None = None,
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

    inv_date_to = (
        inventory_intraday_end
        if (inventory_intraday_end and inventory_intraday_end >= effective_end)
        else effective_end
    )

    if "receiving" in streams:
        rcv_raw = _call_with_cloud_retry(
            f"receiving({period_start}..{inv_date_to})",
            lambda: fetch_cloud_receiving_gl(
                conn,
                settings,
                date_from=period_start,
                date_to=inv_date_to,
            ),
            retries=cloud_retries,
        )
        payload_streams["receiving"] = _sanitize_receiving(rcv_raw)

    if "inventory-transfers" in streams:
        tr_raw = _call_with_cloud_retry(
            f"inventory-transfers({period_start}..{inv_date_to})",
            lambda: fetch_cloud_inventory_transfers(
                conn,
                settings,
                date_from=period_start,
                date_to=inv_date_to,
            ),
            retries=cloud_retries,
        )
        payload_streams["inventory_transfers"] = _sanitize_inventory_transfers(tr_raw)

    if "inventory-audit" in streams:
        aud_raw = (
            prefetched_aud
            if prefetched_aud is not None
            else _call_with_cloud_retry(
                "inventory-audit",
                lambda: fetch_cloud_inventory_audit(
                    conn,
                    settings,
                    period_month=None,
                ),
                retries=cloud_retries,
            )
        )
        payload_streams["inventory_audit"] = _sanitize_inventory_audit(aud_raw)

    if "occupancy" in streams:
        occ_kwargs: dict[str, Any] = {"mask_pii": True}
        if demographics_from and demographics_to:
            occ_kwargs["demographics_from"] = demographics_from
            occ_kwargs["demographics_to"] = demographics_to
        occ_raw = _call_with_cloud_retry(
            "occupancy",
            lambda: fetch_cloud_occupancy_snapshot(conn, settings, **occ_kwargs),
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

    if "inventory-master" in streams:
        im_raw = _call_with_cloud_retry(
            "inventory-master",
            lambda: fetch_cloud_inventory_master(conn, settings),
            retries=cloud_retries,
        )
        payload_streams["inventory_master"] = _sanitize_inventory_master(im_raw)

    if "pos-recipes" in streams:
        pr_raw = _call_with_cloud_retry(
            "pos-recipes",
            lambda: fetch_cloud_pos_recipes(conn, settings),
            retries=cloud_retries,
        )
        payload_streams["pos_recipes"] = _sanitize_pos_recipes(pr_raw)

    if "report-archive" in streams:
        ra_raw = _call_with_cloud_retry(
            f"report-archive({period_start}..{effective_end})",
            lambda: fetch_cloud_report_archive(
                conn,
                settings,
                date_from=period_start,
                date_to=effective_end,
                include_daily=ra_include_daily,
                include_gl_bs=ra_include_gl_bs,
                include_master=ra_include_master,
            ),
            retries=cloud_retries,
        )
        payload_streams["report_archive"] = _sanitize_report_archive(ra_raw)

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


def _expected_night_audit_dates_wib(now_dt: datetime | None = None) -> tuple[str, str]:
    """Mengembalikan `(hari_ini_wib, target_night_audit_h_min_1_wib)` dalam zona waktu hotel (Asia/Jakarta, UTC+7)."""
    ref = now_dt if now_dt is not None else datetime.now(UTC)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=UTC)
    today_wib = ref.astimezone(_WIB).date()
    return today_wib.isoformat(), (today_wib - timedelta(days=1)).isoformat()


def _is_nitehist_report_present(
    conn: Any,
    settings: Any,
    report_date: str,
    *,
    rf: int = 93,
    cloud_retries: int = 3,
) -> bool:
    """Memastikan laporan NiteHist penutup (bawaan rf=93 Recapitulation Finance) sudah tertulis pada `report_date`."""
    res = _call_with_cloud_retry(
        f"nitehist-ready(rf={rf},{report_date})",
        lambda: call_cloud_readonly_procedure(
            conn,
            settings,
            procedure="read-nitehistbl.p",
            input_values={"case-type": 2, "int1": int(rf), "int2": 0, "date1": report_date, "char1": ""},
        ),
        retries=cloud_retries,
    )
    rows = res.get("outputs", {}).get("NiteHist")
    return isinstance(rows, list) and len(rows) > 0


def _read_hotel_ci_date(
    conn: Any,
    settings: Any,
    *,
    cloud_retries: int = 3,
) -> str | None:
    """Membaca Check-in Date hotel VHP (`htparam paramnr=87`, `fdate`) secara baca-saja untuk verifikasi perpindahan hari bisnis Night Audit."""
    res = _call_with_cloud_retry(
        "htparam-ci-date(87)",
        lambda: call_cloud_readonly_procedure(
            conn,
            settings,
            procedure="read-htparambl.p",
            input_values={"case-type": 1, "paramNo": 87},
        ),
        retries=cloud_retries,
    )
    outputs = res.get("outputs") if isinstance(res, dict) else None
    rows = outputs.get("t-htparam") if isinstance(outputs, dict) else None
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        return None
    return _normalize_iso_date_str(rows[0].get("fdate"))


def _interruptible_sleep(
    seconds: float,
    *,
    sleep_fn: Callable[[float], None] | None = None,
    monotonic_fn: Callable[[], float] | None = None,
    chunk_s: float = 2.0,
) -> None:
    """Tidur berbatas waktu dalam potongan kecil agar SIGTERM/SIGINT langsung menghentikan polling Night Audit."""
    if seconds <= 0:
        return
    eff_sleep = sleep_fn if sleep_fn is not None else time.sleep
    eff_monotonic = monotonic_fn if monotonic_fn is not None else time.monotonic
    start = eff_monotonic()
    end = start + seconds
    slept = 0.0
    while not _STOP_REQUESTED:
        rem = min(end - eff_monotonic(), seconds - slept)
        if rem <= 0:
            break
        step = min(chunk_s, rem)
        eff_sleep(step)
        slept += step


def _resolve_window_with_night_audit_wait(
    conn: Any,
    settings: Any,
    date_from: str | None,
    date_to: str | None,
    *,
    wait_minutes: int = 0,
    poll_interval_s: int = 180,
    cloud_retries: int = 3,
    verify_readiness: bool = False,
    now_fn: Callable[[], datetime] = lambda: datetime.now(UTC),
    monotonic_fn: Callable[[], float] = time.monotonic,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> tuple[str, str, str, dict[str, Any] | None]:
    """Menentukan jendela tanggal VHP dan (bila wait_minutes > 0 atau verify_readiness=True tanpa date_to eksplisit)
    memverifikasi/menunggu kondisi nyata Night Audit H-1 WIB selesai (bdate >= hari_ini_wib, NiteHist rf=85 & rf=93
    terisi, dan htparam paramnr=87 hotel_ci_date >= hari_ini_wib serta > resolved_to) hingga batas waktu tertentu.
    """
    eff_wait_min = max(0, int(wait_minutes or 0))
    has_explicit_to = bool(date_to and date_to.strip())
    if (eff_wait_min <= 0 and not verify_readiness) or has_explicit_to:
        bdate, resolved_from, resolved_to = _resolve_default_window(
            conn, settings, date_from, date_to, cloud_retries=cloud_retries
        )
        return bdate, resolved_from, resolved_to, None

    today_wib, expected_audit = _expected_night_audit_dates_wib(now_fn())
    if date_from and date_from.strip() and date.fromisoformat(date_from.strip()).isoformat() > expected_audit:
        bdate, resolved_from, resolved_to = _resolve_default_window(
            conn, settings, date_from, date_to, cloud_retries=cloud_retries
        )
        return bdate, resolved_from, resolved_to, None

    eff_interval = max(10, int(poll_interval_s or 180))
    started_m = monotonic_fn()
    deadline = started_m + eff_wait_min * 60.0
    attempts = 0
    last_window: tuple[str, str, str] | None = None
    last_hotel_ci_date: str | None = None

    def _interrupted_payload() -> tuple[str, str, str, dict[str, Any]]:
        waited_s = round(max(0.0, monotonic_fn() - started_m), 1)
        lb, lf, lt = last_window or ("", "", "")
        return (
            lb,
            lf,
            lt,
            {
                "status": "interrupted",
                "expected_audit_date": expected_audit,
                "resolved_audit_date": lt,
                "business_date": lb,
                "hotel_ci_date": last_hotel_ci_date,
                "attempts": attempts,
                "waited_s": waited_s,
            },
        )

    while True:
        if _STOP_REQUESTED:
            return _interrupted_payload()
        attempts += 1
        try:
            bdate, resolved_from, resolved_to = _resolve_default_window(
                conn, settings, date_from, date_to, cloud_retries=cloud_retries
            )
            last_window = (bdate, resolved_from, resolved_to)
            if _STOP_REQUESTED:
                return _interrupted_payload()
            date_ready = bdate >= today_wib and resolved_to >= expected_audit
            rf93_ready = (
                _is_nitehist_report_present(conn, settings, resolved_to, rf=93, cloud_retries=cloud_retries)
                if date_ready
                else False
            )
            if _STOP_REQUESTED:
                return _interrupted_payload()
            hotel_ci_date = _read_hotel_ci_date(conn, settings, cloud_retries=cloud_retries)
            last_hotel_ci_date = hotel_ci_date
            ci_date_ready = (
                hotel_ci_date is not None
                and hotel_ci_date >= today_wib
                and hotel_ci_date > resolved_to
            )
            if _STOP_REQUESTED:
                return _interrupted_payload()
        except CloudUpstreamError as exc:
            if not _is_transient_cloud_error(exc):
                raise
            remaining = deadline - monotonic_fn()
            if _STOP_REQUESTED:
                return _interrupted_payload()
            if remaining <= 0:
                raise
            wait_step = min(float(eff_interval), remaining)
            _log_progress(
                f"Gangguan sementara VHP Cloud saat cek kesiapan Night Audit ({expected_audit}, percobaan {attempts}): {exc}; "
                f"coba ulang dalam {round(wait_step)} dtk (sisa batas {round(remaining)} dtk)..."
            )
            _interruptible_sleep(wait_step, sleep_fn=sleep_fn, monotonic_fn=monotonic_fn)
            if _STOP_REQUESTED:
                return _interrupted_payload()
            continue

        if date_ready and rf93_ready and ci_date_ready:
            waited_s = round(max(0.0, monotonic_fn() - started_m), 1)
            status = "ready_immediately" if attempts == 1 else "ready_after_wait"
            if attempts == 1:
                _log_progress(
                    f"Night Audit H-1 ({expected_audit}) sudah siap di VHP Cloud: "
                    f"bdate={bdate} hotel_ci_date={hotel_ci_date} periode={resolved_from}..{resolved_to}"
                )
            else:
                _log_progress(
                    f"Night Audit H-1 ({expected_audit}) lengkap di VHP Cloud setelah {attempts} cek ({waited_s:.0f}s): "
                    f"bdate={bdate} hotel_ci_date={hotel_ci_date} periode={resolved_from}..{resolved_to}"
                )
            return (
                bdate,
                resolved_from,
                resolved_to,
                {
                    "status": status,
                    "expected_audit_date": expected_audit,
                    "resolved_audit_date": resolved_to,
                    "business_date": bdate,
                    "hotel_ci_date": hotel_ci_date,
                    "rf93_ready": rf93_ready,
                    "ci_date_ready": ci_date_ready,
                    "attempts": attempts,
                    "waited_s": waited_s,
                },
            )

        remaining = deadline - monotonic_fn()
        if remaining <= 0 or _STOP_REQUESTED:
            waited_s = round(max(0.0, monotonic_fn() - started_m), 1)
            if _STOP_REQUESTED:
                status = "interrupted"
            elif eff_wait_min <= 0:
                status = "not_ready_no_wait"
            else:
                status = "timeout_fallback_to_available"
            _log_progress(
                f"PERINGATAN: Night Audit H-1 ({expected_audit}) belum lengkap di VHP Cloud setelah {attempts} cek "
                f"({waited_s:.0f}s, status={status}, bdate={bdate}, hotel_ci_date={hotel_ci_date}, "
                f"audit_terakhir={resolved_to}, rf93_siap={rf93_ready}, ci_date_siap={ci_date_ready}); "
                "melanjutkan dengan data yang tersedia."
            )
            return (
                bdate,
                resolved_from,
                resolved_to,
                {
                    "status": status,
                    "expected_audit_date": expected_audit,
                    "resolved_audit_date": resolved_to,
                    "business_date": bdate,
                    "hotel_ci_date": hotel_ci_date,
                    "rf93_ready": rf93_ready,
                    "ci_date_ready": ci_date_ready,
                    "attempts": attempts,
                    "waited_s": waited_s,
                },
            )

        wait_step = min(float(eff_interval), remaining)
        _log_progress(
            f"Night Audit H-1 ({expected_audit}) belum lengkap di VHP Cloud "
            f"(bdate={bdate}, hotel_ci_date={hotel_ci_date}, audit_terakhir={resolved_to}, "
            f"rf93_siap={rf93_ready}, ci_date_siap={ci_date_ready}); "
            f"cek ulang dalam {round(wait_step)} dtk (sisa batas {round(remaining)} dtk)..."
        )
        _interruptible_sleep(wait_step, sleep_fn=sleep_fn, monotonic_fn=monotonic_fn)
        if _STOP_REQUESTED:
            return _interrupted_payload()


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


def _normalize_iso_date_str(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    s = raw.strip()[:10]
    if len(s) != 10:
        return None
    try:
        date.fromisoformat(s)
    except ValueError:
        return None
    return s


def _extract_accounting_close_date(status_body: dict[str, Any]) -> str | None:
    """Membaca tanggal tutup buku akuntansi VHP (htparam 597 / closed_gl) dari status stream `pnl` atau `report-archive`."""
    streams_map = status_body.get("streams") or {}
    if not isinstance(streams_map, dict):
        return None
    candidates: list[str] = []
    pnl_st = streams_map.get("pnl")
    if isinstance(pnl_st, dict):
        pnl_sum = pnl_st.get("summary")
        if isinstance(pnl_sum, dict):
            cd = pnl_sum.get("closing_dates")
            if isinstance(cd, dict):
                ac = _normalize_iso_date_str(cd.get("accounting_close"))
                if ac:
                    candidates.append(ac)
    ra_st = streams_map.get("report-archive")
    if isinstance(ra_st, dict):
        ra_sum = ra_st.get("summary")
        if isinstance(ra_sum, dict):
            ac = _normalize_iso_date_str(ra_sum.get("accounting_close_date"))
            if ac:
                candidates.append(ac)
    return max(candidates) if candidates else None


def _extract_closed_months(status_body: dict[str, Any]) -> set[str]:
    """Membaca daftar bulan tutup buku GL (`YYYY-MM`) dari status stream `pnl`."""
    streams_map = status_body.get("streams") or {}
    if not isinstance(streams_map, dict):
        return set()
    pnl_st = streams_map.get("pnl")
    if not isinstance(pnl_st, dict):
        return set()
    pnl_sum = pnl_st.get("summary")
    if not isinstance(pnl_sum, dict):
        return set()
    raw_closed = pnl_sum.get("closed_months")
    if not isinstance(raw_closed, list):
        return set()
    out: set[str] = set()
    for item in raw_closed:
        if isinstance(item, str):
            ym = item.strip()[:7]
            if len(ym) == 7 and ym[4] == "-" and ym[:4].isdigit() and ym[5:7].isdigit():
                out.add(ym)
    return out


def _is_pnl_synced_for_pulse(
    status_body: dict[str, Any],
    bdate: str,
    resolved_to: str,
) -> bool:
    """True bila stream `pnl` sudah tersinkron bersih untuk `(bdate, resolved_to)` sehingga aman dilewati pada mode smart_pulse."""
    if not status_body.get("ok"):
        return False
    streams_map = status_body.get("streams") or {}
    if not isinstance(streams_map, dict):
        return False
    pnl_st = streams_map.get("pnl")
    if not isinstance(pnl_st, dict) or pnl_st.get("status") != "ok":
        return False
    period_end = _normalize_iso_date_str(pnl_st.get("periodEnd"))
    if not period_end or period_end < resolved_to:
        return False
    pnl_sum = pnl_st.get("summary")
    if not isinstance(pnl_sum, dict):
        return False
    stored_bdate = _normalize_iso_date_str(pnl_st.get("businessDate")) or _normalize_iso_date_str(
        pnl_sum.get("business_date")
    )
    if not stored_bdate or stored_bdate < bdate:
        return False
    pnl_hash = pnl_sum.get("pnl_hash")
    return isinstance(pnl_hash, str) and bool(pnl_hash.strip())


def _extract_verified_daily_archive_period_end(
    status_body: dict[str, Any],
    *,
    require_daily_proof: bool = False,
) -> str | None:
    """Membaca tanggal akhir arsip harian NiteHist yang benar-benar terverifikasi sukses (`status='ok'`).

    - Mengembalikan `None` bila `status != 'ok'` atau bila baru `gl_master` yang tersinkron tanpa bukti arsip harian.
    - Saat `require_daily_proof=True` (untuk keputusan skip `report-archive-daily`), mewajibkan adanya
      `daily_synced_period_end`, `daily_hash`, atau `report_archive_hash`.
    """
    if not status_body.get("ok"):
        return None
    streams_map = status_body.get("streams") or {}
    if not isinstance(streams_map, dict):
        return None
    ra_st = streams_map.get("report-archive")
    if not isinstance(ra_st, dict) or ra_st.get("status") != "ok":
        return None
    ra_sum = ra_st.get("summary")
    if not isinstance(ra_sum, dict):
        ra_sum = {}
    daily_pe = _normalize_iso_date_str(ra_sum.get("daily_synced_period_end"))
    if daily_pe:
        return daily_pe
    has_daily_proof = (
        isinstance(ra_sum.get("daily_hash"), str) and bool(ra_sum["daily_hash"].strip())
    ) or (
        isinstance(ra_sum.get("report_archive_hash"), str) and bool(ra_sum["report_archive_hash"].strip())
    )
    has_gl_only = (
        (isinstance(ra_sum.get("gl_master_hash"), str) and bool(ra_sum["gl_master_hash"].strip()))
        or bool(_normalize_iso_date_str(ra_sum.get("gl_master_synced_period_end")))
    ) and not has_daily_proof
    if has_gl_only or (require_daily_proof and not has_daily_proof):
        return None
    return _normalize_iso_date_str(ra_st.get("periodEnd"))


def _is_report_archive_synced_for_pulse(
    status_body: dict[str, Any],
    bdate: str,
    resolved_to: str,
) -> bool:
    """True bila stream `report-archive` (harian + GL/master) sudah tersinkron bersih untuk `(bdate, resolved_to)`."""
    if not status_body.get("ok"):
        return False
    streams_map = status_body.get("streams") or {}
    if not isinstance(streams_map, dict):
        return False
    ra_st = streams_map.get("report-archive")
    if not isinstance(ra_st, dict) or ra_st.get("status") != "ok":
        return False
    period_end = _normalize_iso_date_str(ra_st.get("periodEnd"))
    if not period_end or period_end < resolved_to:
        return False
    ra_sum = ra_st.get("summary")
    if not isinstance(ra_sum, dict):
        return False
    stored_bdate = _normalize_iso_date_str(ra_st.get("businessDate")) or _normalize_iso_date_str(
        ra_sum.get("business_date")
    )
    if not stored_bdate or stored_bdate < bdate:
        return False
    daily_hash = ra_sum.get("daily_hash")
    gl_master_hash = ra_sum.get("gl_master_hash")
    combined_hash = ra_sum.get("report_archive_hash")
    has_combined_hash = isinstance(combined_hash, str) and bool(combined_hash.strip())
    if has_combined_hash:
        return True
    has_split_hashes = (
        isinstance(daily_hash, str)
        and bool(daily_hash.strip())
        and isinstance(gl_master_hash, str)
        and bool(gl_master_hash.strip())
    )
    if not has_split_hashes:
        return False
    # Bila metadata tanggal per-bagian tersedia (sejak perbaikan split-sync), wajib keduanya mutakhir
    # agar kegagalan POST gl_master pasca-POST daily tidak pernah tertutupi oleh gl_master_hash hari sebelumnya.
    daily_pe = _normalize_iso_date_str(ra_sum.get("daily_synced_period_end"))
    daily_bd = _normalize_iso_date_str(ra_sum.get("daily_synced_business_date"))
    gl_pe = _normalize_iso_date_str(ra_sum.get("gl_master_synced_period_end"))
    gl_bd = _normalize_iso_date_str(ra_sum.get("gl_master_synced_business_date"))
    if any(v is not None for v in (daily_pe, daily_bd, gl_pe, gl_bd)):
        if not daily_pe or daily_pe < resolved_to or not daily_bd or daily_bd < bdate:
            return False
        if not gl_pe or gl_pe < resolved_to or not gl_bd or gl_bd < bdate:
            return False
    return True


def _should_reconcile_prev_month(
    status_body: dict[str, Any],
    resolved_to: str,
    requested_streams: list[str],
    *,
    now_utc: datetime | None = None,
    interval_hours: int = 6,
    live_start_date: str = VHP_LIVE_START_DATE,
) -> bool:
    """Memeriksa ulang bulan sebelumnya tiap `interval_hours` jam selama bulan belum tutup buku penuh di VHP.

    - Ekspor manual historis sebelum `live_start_date` (Jan-Okt 2026) dikecualikan agar tidak tertimpa.
    - Bila RCV To GL sudah terkonfirmasi penuh (`gl_posted=True`, bukan `hybrid`/`live_stock_in`) DAN
      bulan lalu sudah melewati `accounting_close_date` (atau masuk `pnl.summary.closed_months`),
      rekonsiliasi 6-jam otomatis dihentikan untuk menghemat kuota VHP/Vercel/Supabase.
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
        has_fo_backfill = False
        prev_gl_unposted = False
        prev_gl_posted_true = False
        for name in ("receiving", "fo-turnover", "all"):
            st = streams_map.get(name)
            summary = st.get("summary") if isinstance(st, dict) else None
            last_bf = summary.get("last_backfill") if isinstance(summary, dict) else None
            if (
                isinstance(last_bf, dict)
                and str(last_bf.get("period_start") or "") == prev_start
                and str(last_bf.get("period_end") or "") == prev_end
            ):
                if name in ("fo-turnover", "all"):
                    has_fo_backfill = True
                if name in ("receiving", "all"):
                    has_receiving_backfill = True
                    if (
                        last_bf.get("gl_posted") is False
                        or last_bf.get("receiving_source") in ("live_stock_in", "hybrid")
                    ):
                        prev_gl_unposted = True
                    elif last_bf.get("gl_posted") is True:
                        prev_gl_posted_true = True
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
        if (
            has_receiving_backfill
            and prev_gl_posted_true
            and not prev_gl_unposted
            and ("fo-turnover" not in requested_streams or has_fo_backfill)
        ):
            acct_close = _extract_accounting_close_date(status_body)
            closed_months = _extract_closed_months(status_body)
            if (acct_close is not None and prev_end <= acct_close) or (prev_end[:7] in closed_months):
                return False
        # Debounce 1 jam saat RCV To GL bulan lalu belum terkonfirmasi penuh agar jitter cron
        # GitHub Actions (jadwal harian 03:07 WIB) maupun tarikan manual tidak pernah melewatkan cek GL.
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


def _log_progress(message: str) -> None:
    """Mencetak jejak progres bebas PII dan bebas rupiah ke stderr agar log CI terlihat langsung."""
    print(f"[vhp-worker] {message}", file=sys.stderr, flush=True)


def run_sync_cycle(args: argparse.Namespace) -> list[dict[str, Any]]:
    cycle_started = time.monotonic()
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
    stack = ExitStack()
    try:
        # Jalankan polling kesiapan Night Audit SEBELUM memasuki cloud_sync_cycle_cache()
        # agar tidak ada cache pra-Night-Audit (mis. today/GL lama) yang terbawa ke tarikan 12 stream.
        wait_only = bool(getattr(args, "wait_night_audit_only", False))
        bdate, resolved_from, resolved_to, wait_meta = _resolve_window_with_night_audit_wait(
            conn,
            settings,
            args.date_from,
            args.date_to,
            wait_minutes=max(0, int(getattr(args, "wait_night_audit_minutes", 0) or 0)),
            poll_interval_s=max(10, int(getattr(args, "wait_night_audit_interval", 180) or 180)),
            cloud_retries=args.retries,
            verify_readiness=wait_only,
        )
        if _STOP_REQUESTED or (isinstance(wait_meta, dict) and wait_meta.get("status") == "interrupted"):
            _log_progress(
                f"siklus dihentikan oleh sinyal berhenti saat menunggu Night Audit ({time.monotonic() - cycle_started:.1f}s)."
            )
            return []
        if wait_only:
            hotel_ci_str = (wait_meta or {}).get("hotel_ci_date") or "-"
            _log_progress(
                f"cek kesiapan Night Audit selesai: bdate={bdate} hotel_ci_date={hotel_ci_str} "
                f"periode={resolved_from}..{resolved_to} "
                f"status={(wait_meta or {}).get('status', 'checked_no_wait')} ({time.monotonic() - cycle_started:.1f}s)"
            )
            return [
                {
                    "mode": "wait_night_audit_only",
                    "business_date": bdate,
                    "period_start": resolved_from,
                    "period_end": resolved_to,
                    "night_audit_wait": wait_meta
                    or {
                        "status": "checked_no_wait",
                        "resolved_audit_date": resolved_to,
                        "business_date": bdate,
                        "hotel_ci_date": None,
                        "attempts": 1,
                        "waited_s": 0.0,
                    },
                }
            ]
        stack.enter_context(cloud_sync_cycle_cache())
        _log_progress(
            f"siklus mulai: bdate={bdate} periode={resolved_from}..{resolved_to} "
            f"streams={len(requested_streams)} ({time.monotonic() - cycle_started:.1f}s)"
        )
        chunks = split_month_chunks(resolved_from, resolved_to) if args.chunk_by_month else [(resolved_from, resolved_to)]

        # Selalu baca status server (`GET /api/ingest/vhp-cloud`) saat non-dry-run untuk:
        # 1. Mengambil `expected_version` (OCC ketat).
        # 2. Mendeteksi pergantian bulan yang terlewat di stream mana pun (bukan hanya fo-turnover).
        # 3. Menjalankan rekonsiliasi bulan lalu (`--reconcile-prev-month` penuh atau `--smart-incremental`).
        smart_pulse_only = False
        discovered_version: int | None = None
        status_body: dict[str, Any] = {}
        reconcile_prev_month = False
        force_full_prev_reconcile = False
        explicit_dates = bool((args.date_from and args.date_from.strip()) or (args.date_to and args.date_to.strip()))
        wants_prev_reconcile = bool(getattr(args, "reconcile_prev_month", False))
        if not args.dry_run and target_url and bearer_secret and len(chunks) == 1:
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
                if args.smart_incremental:
                    smart_pulse_only = _should_use_smart_pulse(st_body, resolved_to, requested_streams)

        if not explicit_dates and not args.dry_run and len(chunks) == 1:
            prev_start, prev_end = _previous_month_window(resolved_to)
            missing_prev_rollover = False
            if status_body.get("ok") and prev_start >= VHP_LIVE_START_DATE:
                streams_map = status_body.get("streams") or {}
                rollover_candidates = [
                    s
                    for s in ("fo-turnover", "pos-journal", "fo-journal", "receiving", "inventory-transfers")
                    if s in requested_streams
                ]
                if isinstance(streams_map, dict):
                    for s_name in rollover_candidates:
                        s_end = str((streams_map.get(s_name) or {}).get("periodEnd") or "")
                        if s_end and s_end < prev_end:
                            missing_prev_rollover = True
                            break
            # Bila perpindahan bulan melewatkan hari akhir bulan lalu di stream operasional mana pun,
            # tarik bulan lalu secara penuh lebih dulu sebelum bulan berjalan.
            if missing_prev_rollover:
                chunks = [(prev_start, prev_end), *chunks]
                smart_pulse_only = False
            elif wants_prev_reconcile and prev_start >= VHP_LIVE_START_DATE:
                # Tetap aktif walau GET status awal sempat gagal (mis. HTTP 502 sementara).
                reconcile_prev_month = True
                force_full_prev_reconcile = True
            elif (
                args.smart_incremental
                and status_body.get("ok")
                and _should_reconcile_prev_month(
                    status_body,
                    resolved_to,
                    requested_streams,
                )
            ):
                reconcile_prev_month = True

        next_expected_version: int | None = args.expected_version if args.expected_version is not None else discovered_version
        use_gzip = not bool(getattr(args, "no_gzip", False))
        results: list[dict[str, Any]] = []

        # 1. Kirim stream katalog besar (inventory-master & pos-recipes) lebih dulu dalam POST TERPISAH
        #    dengan kompresi gzip agar ukuran wire jauh di bawah batas 4,5 MB Vercel & hemat kuota via skip-on-unchanged SHA-256,
        #    serta memastikan harga/resep sudah terbaru sebelum pos-journal & receiving diproses.
        catalog_streams = [s for s in MASTER_CATALOG_STREAMS if s in requested_streams]
        operational_streams = [
            s
            for s in requested_streams
            if s not in MASTER_CATALOG_STREAMS and s not in ("report-archive", "report-archive-daily", "inventory-audit")
        ]
        wants_inventory_audit = "inventory-audit" in requested_streams
        wants_report_archive = "report-archive" in requested_streams
        wants_report_archive_daily = "report-archive-daily" in requested_streams

        inventory_master_mutated = False
        for cat_stream in catalog_streams:
            stream_key = "inventory_master" if cat_stream == "inventory-master" else "pos_recipes"
            cat_payload = fetch_chunk_payload(
                conn,
                settings,
                period_start=resolved_from,
                period_end=resolved_to,
                business_date=bdate,
                streams=[cat_stream],
                property_id=property_id,
                include_enrichment=False,
                dry_run=bool(args.remote_dry_run),
                expected_version=next_expected_version,
                cloud_retries=args.retries,
            )
            sanitized_obj = cat_payload["streams"][stream_key]
            stream_hash = _compute_stream_payload_hash(cat_stream, sanitized_obj)
            stored_cat_hash = None
            if status_body.get("ok"):
                stored_st = (status_body.get("streams") or {}).get(cat_stream) or {}
                if isinstance(stored_st, dict) and stored_st.get("status") == "ok":
                    stored_sum = stored_st.get("summary")
                    if isinstance(stored_sum, dict) and isinstance(stored_sum.get("stream_hash"), str):
                        stored_cat_hash = stored_sum["stream_hash"]

            raw_cat_bytes = len(json.dumps(cat_payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
            cat_summary: dict[str, Any] = {
                "period_start": resolved_from,
                "period_end": resolved_to,
                "business_date": bdate,
                "mode": "catalog_separate_post",
                "streams": [stream_key],
                "stream_hash": stream_hash,
                "payload_bytes": raw_cat_bytes,
            }
            if cat_stream == "inventory-master":
                cat_summary["master_items"] = len(sanitized_obj.get("items", []))
                cat_summary["stores"] = len(sanitized_obj.get("stores", []))
            else:
                cat_summary["pos_articles"] = len(sanitized_obj.get("pos_articles", []))
                cat_summary["recipes"] = len(sanitized_obj.get("recipes", []))
                cat_summary["recipe_lines"] = len(sanitized_obj.get("recipe_lines", []))

            # Bila inventory-master baru saja berubah, pos-recipes tidak boleh dilewati via SHA-256
            # (walau --smart-incremental) agar computed_unit_cost & cost_delta_vhp resep tetap selaras.
            can_skip_cat = not (cat_stream == "pos-recipes" and inventory_master_mutated)
            if args.smart_incremental and can_skip_cat and stored_cat_hash and stored_cat_hash == stream_hash and not args.dry_run:
                cat_summary["push_status"] = "skipped_unchanged_sha256"
                results.append(cat_summary)
                continue

            cat_wire, cat_gzip, _cat_raw = _encode_request_body(cat_payload, compress_gzip=use_gzip)
            cat_summary["wire_bytes"] = len(cat_wire)
            cat_summary["gzip"] = cat_gzip
            if len(cat_wire) > VERCEL_SAFE_WIRE_LIMIT_BYTES or raw_cat_bytes > MAX_RAW_PAYLOAD_BYTES:
                raise RuntimeError(
                    f"Ukuran payload katalog {cat_stream} (wire {len(cat_wire):,} byte, mentah {raw_cat_bytes:,} byte) melebihi batas aman Vercel."
                )

            if args.dry_run:
                cat_summary["push_status"] = "dry_run_local_only"
                results.append(cat_summary)
                continue

            c_code, c_body = _http_json_request(
                url=target_url,
                method="POST",
                bearer_secret=bearer_secret,
                payload=cat_payload,
                timeout_s=90,
                retries=args.retries,
                no_proxy=args.no_proxy,
                compress_gzip=use_gzip,
                preencoded_body=(cat_wire, cat_gzip),
            )
            cat_summary["http_status"] = c_code
            cat_summary["response"] = _sanitize_response_for_log(c_body)
            results.append(cat_summary)
            if c_code != 200 or not c_body.get("ok"):
                raise RuntimeError(
                    f"Ingest katalog {cat_stream} gagal (HTTP {c_code}): {c_body.get('error', c_body)}"
                )
            if cat_stream == "inventory-master" and c_body.get("catalogMutated") is not False:
                inventory_master_mutated = True
            if isinstance(c_body.get("version"), int):
                next_expected_version = c_body["version"]
            _log_progress(f"katalog {cat_stream} selesai ({time.monotonic() - cycle_started:.1f}s)")

        # 2. Kirim stream operasional (fo-turnover, pos-journal, fo-journal, receiving, occupancy, finance, pnl, inventory-transfers)
        prefetched_aud_raw: dict[str, Any] | None = None
        opening_hints: list[dict[str, Any]] = []
        opening_hints_ym = ""
        aud_fetched_at_chunk_idx: int | None = None
        need_fresh_audit = False
        skip_pnl_in_pulse = smart_pulse_only and _is_pnl_synced_for_pulse(status_body, bdate, resolved_to)

        if operational_streams:
            for idx, (c_start, c_end) in enumerate(chunks):
                is_last_chunk = idx == len(chunks) - 1
                if smart_pulse_only:
                    pulse_allowed = (
                        ("occupancy", "receiving", "finance", "inventory-transfers")
                        if skip_pnl_in_pulse
                        else ("occupancy", "receiving", "finance", "pnl", "inventory-transfers")
                    )
                    chunk_streams = [s for s in operational_streams if s in pulse_allowed]
                    if not chunk_streams:
                        chunk_streams = ["occupancy"]
                else:
                    # Stream finance & pnl hanya ditarik pada potongan terakhir; occupancy juga pada potongan terakhir
                    # kecuali saat backfill eksplisit lintas bulan agar demografi tamu per bulan ikut tertarik bersih.
                    chunk_streams = [
                        s
                        for s in operational_streams
                        if is_last_chunk
                        or s not in ("occupancy", "finance", "pnl")
                        or (explicit_dates and s == "occupancy")
                    ]

                inv_intraday_end = (
                    bdate
                    if (not explicit_dates and is_last_chunk and bdate > c_end and bdate[:7] == c_end[:7])
                    else None
                )
                demo_from: str | None = None
                demo_to: str | None = None
                if "occupancy" in chunk_streams:
                    if explicit_dates:
                        demo_from, demo_to = c_start, c_end
                    elif is_last_chunk:
                        demo_from, demo_to = _resolve_demographics_window(status_body, bdate, chunks)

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
                    inventory_intraday_end=inv_intraday_end,
                    demographics_from=demo_from,
                    demographics_to=demo_to,
                )
                chunk_has_inv = any(s in chunk_streams for s in ("receiving", "inventory-transfers", "pos-journal"))
                # Tarik `inventory-audit` 1x TEPAT SETELAH fetch operasional selesai (sebelum POST):
                # karena snapshot diambil sesudah data receiving/transfer/POS ditarik dari VHP Cloud,
                # tidak ada race mutasi intraday dan snapshot yang sama langsung dipakai ulang pada POST `inventory-audit`.
                if wants_inventory_audit and chunk_has_inv and prefetched_aud_raw is None:
                    prefetched_aud_raw = _call_with_cloud_retry(
                        "inventory-audit",
                        lambda: fetch_cloud_inventory_audit(
                            conn,
                            settings,
                            period_month=None,
                        ),
                        retries=args.retries,
                    )
                    aud_fetched_at_chunk_idx = idx
                    san_aud_hints = _sanitize_inventory_audit(prefetched_aud_raw)
                    opening_hints_ym = str(san_aud_hints.get("period_month") or "")[:7]
                    opening_hints = (
                        [
                            {
                                "store_no": b["store_no"],
                                "item_code": b["item_code"],
                                "opening_qty": b["opening_qty"],
                            }
                            for b in san_aud_hints.get("balances") or []
                            if abs(float(b.get("opening_qty") or 0.0)) > 1e-6
                        ]
                        if san_aud_hints.get("full_vhp_snapshot") is True
                        else []
                    )
                elif (
                    wants_inventory_audit
                    and chunk_has_inv
                    and aud_fetched_at_chunk_idx is not None
                    and idx > aud_fetched_at_chunk_idx
                ):
                    need_fresh_audit = True

                # Hanya tempelkan opening_hints jika snapshot VHP utuh (bukan Close Inventory parsial) DAN bulan audit VHP
                # (l-bestand.anf-best-dat) sama dengan bulan potongan, agar saldo awal bulan lama tidak bocor ke bulan baru.
                if opening_hints and chunk_has_inv and opening_hints_ym == c_start[:7]:
                    payload["opening_hints"] = opening_hints

                op_wire, op_gzip, op_raw = _encode_request_body(payload, compress_gzip=use_gzip)
                if len(op_wire) > VERCEL_SAFE_WIRE_LIMIT_BYTES or op_raw > MAX_RAW_PAYLOAD_BYTES:
                    raise RuntimeError(
                        f"Ukuran payload operasional {c_start}..{c_end} (wire {len(op_wire):,} byte, mentah {op_raw:,} byte) melebihi batas aman Vercel."
                    )
                fo_stream = payload["streams"].get("fo_turnover") or {}
                summary_row: dict[str, Any] = {
                    "period_start": payload["period_start"],
                    "period_end": payload["period_end"],
                    "business_date": bdate,
                    "mode": "smart_pulse" if smart_pulse_only else "full_chunk",
                    "streams": list(payload["streams"].keys()),
                    "payload_kb": round(op_raw / 1024, 1),
                    "wire_kb": round(len(op_wire) / 1024, 1),
                    "gzip": op_gzip,
                    # Bebas nominal omset rupiah: log stdout GitHub Actions pada repo publik dapat dibaca umum.
                    "fo_departments": len(fo_stream.get("departments_turnover") or []),
                    "pos_items": len((payload["streams"].get("pos_journal") or {}).get("items", [])),
                    "pos_cancellations": len((payload["streams"].get("pos_journal") or {}).get("cancellations", [])),
                    "fo_items": len((payload["streams"].get("fo_journal") or {}).get("items", [])),
                    "fo_cancellations": len((payload["streams"].get("fo_journal") or {}).get("cancellations", [])),
                    "receiving_items": len((payload["streams"].get("receiving") or {}).get("items", [])),
                    "receiving_source": ((payload["streams"].get("receiving") or {}).get("summary") or {}).get("receiving_source"),
                    "receiving_gl_posted": ((payload["streams"].get("receiving") or {}).get("summary") or {}).get("gl_posted"),
                    "transfer_items": len((payload["streams"].get("inventory_transfers") or {}).get("items", [])),
                    "audit_balances": len((payload["streams"].get("inventory_audit") or {}).get("balances", [])),
                    "occupancy_in_house": ((payload["streams"].get("occupancy") or {}).get("summary") or {}).get("in_house"),
                    "live_room_date": ((payload["streams"].get("occupancy") or {}).get("live_room_day") or {}).get("date"),
                    "demographics_days": len(((payload["streams"].get("occupancy") or {}).get("guest_demographics") or {}).get("daily") or []),
                    "demographics_guests": sum(
                        int(d.get("guests") or 0)
                        for d in (((payload["streams"].get("occupancy") or {}).get("guest_demographics") or {}).get("daily") or [])
                    ),
                    "pnl_entries": len((payload["streams"].get("pnl") or {}).get("entries", [])),
                }
                if skip_pnl_in_pulse and "pnl" in operational_streams:
                    summary_row["pnl_skipped_smart_pulse"] = True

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
                    compress_gzip=use_gzip,
                    preencoded_body=(op_wire, op_gzip),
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
                _log_progress(
                    f"operasional {c_start}..{c_end} ({len(chunk_streams)} stream) selesai "
                    f"({time.monotonic() - cycle_started:.1f}s)"
                )

            # 2a. Tangkap transaksi intraday Receiving & Transfer pada tanggal 1 bulan baru (ketika business_date sudah
            #     masuk bulan baru tetapi Night Audit terakhir masih di akhir bulan lalu, sehingga bdate[:7] > resolved_to[:7]).
            intraday_new_month_streams = [
                s for s in ("receiving", "inventory-transfers") if s in operational_streams
            ]
            if not explicit_dates and intraday_new_month_streams and bdate[:7] > resolved_to[:7]:
                intraday_start = f"{bdate[:7]}-01"
                intraday_payload = fetch_chunk_payload(
                    conn,
                    settings,
                    period_start=intraday_start,
                    period_end=bdate,
                    business_date=bdate,
                    streams=intraday_new_month_streams,
                    property_id=property_id,
                    include_enrichment=False,
                    dry_run=bool(args.remote_dry_run),
                    expected_version=next_expected_version,
                    cloud_retries=args.retries,
                )
                if opening_hints and opening_hints_ym == bdate[:7]:
                    intraday_payload["opening_hints"] = opening_hints
                if wants_inventory_audit and prefetched_aud_raw is not None:
                    need_fresh_audit = True
                intra_wire, intra_gzip, intra_raw = _encode_request_body(intraday_payload, compress_gzip=use_gzip)
                if len(intra_wire) > VERCEL_SAFE_WIRE_LIMIT_BYTES or intra_raw > MAX_RAW_PAYLOAD_BYTES:
                    raise RuntimeError(
                        f"Ukuran payload intraday bulan baru {intraday_start}..{bdate} (wire {len(intra_wire):,} byte, mentah {intra_raw:,} byte) melebihi batas aman Vercel."
                    )
                intra_row: dict[str, Any] = {
                    "period_start": intraday_start,
                    "period_end": bdate,
                    "business_date": bdate,
                    "mode": "new_month_intraday_inventory",
                    "streams": list(intraday_payload["streams"].keys()),
                    "payload_kb": round(intra_raw / 1024, 1),
                    "wire_kb": round(len(intra_wire) / 1024, 1),
                    "gzip": intra_gzip,
                    "receiving_items": len((intraday_payload["streams"].get("receiving") or {}).get("items", [])),
                    "transfer_items": len((intraday_payload["streams"].get("inventory_transfers") or {}).get("items", [])),
                }
                if args.dry_run:
                    intra_row["push_status"] = "dry_run_local_only"
                    results.append(intra_row)
                else:
                    i_code, i_body = _http_json_request(
                        url=target_url,
                        method="POST",
                        bearer_secret=bearer_secret,
                        payload=intraday_payload,
                        timeout_s=90,
                        retries=args.retries,
                        no_proxy=args.no_proxy,
                        compress_gzip=use_gzip,
                        preencoded_body=(intra_wire, intra_gzip),
                    )
                    intra_row["http_status"] = i_code
                    intra_row["response"] = _sanitize_response_for_log(i_body)
                    results.append(intra_row)
                    if i_code != 200 or not i_body.get("ok"):
                        raise RuntimeError(
                            f"Ingest intraday bulan baru gagal untuk {intraday_start}..{bdate} (HTTP {i_code}): {i_body.get('error', i_body)}"
                        )
                    if isinstance(i_body.get("version"), int):
                        next_expected_version = i_body["version"]

        # 2b. Stream terpisah `inventory-audit`: dijalankan SETELAH receiving, inventory-transfers, dan pos-journal tersimpan
        #     dalam POST terpisah agar aman di bawah batas body 4,5 MB Vercel hingga akhir bulan dan tidak menghambat stream inti.
        #     Snapshot pasca-fetch operasional yang sudah diambil pada langkah 2 langsung dipakai ulang (1 panggilan AppServer);
        #     tarik ulang hanya bila terjadi backfill multi-bulan sehingga potongan terakhir berjalan setelah snapshot awal.
        if wants_inventory_audit:
            aud_payload = fetch_chunk_payload(
                conn,
                settings,
                period_start=resolved_from,
                period_end=resolved_to,
                business_date=bdate,
                streams=["inventory-audit"],
                property_id=property_id,
                include_enrichment=False,
                dry_run=bool(args.remote_dry_run),
                expected_version=next_expected_version,
                cloud_retries=args.retries,
                prefetched_aud=None if need_fresh_audit else prefetched_aud_raw,
            )
            aud_wire, aud_gzip, aud_bytes = _encode_request_body(aud_payload, compress_gzip=use_gzip)
            if len(aud_wire) > VERCEL_SAFE_WIRE_LIMIT_BYTES or aud_bytes > MAX_RAW_PAYLOAD_BYTES:
                raise RuntimeError(
                    f"Ukuran payload inventory-audit (wire {len(aud_wire):,} byte, mentah {aud_bytes:,} byte) melebihi batas aman Vercel."
                )
            aud_stream = aud_payload["streams"].get("inventory_audit") or {}
            aud_row: dict[str, Any] = {
                "period_start": resolved_from,
                "period_end": resolved_to,
                "business_date": bdate,
                "mode": "inventory_audit_separate_post",
                "streams": ["inventory_audit"],
                "payload_kb": round(aud_bytes / 1024, 1),
                "wire_kb": round(len(aud_wire) / 1024, 1),
                "gzip": aud_gzip,
                "audit_period_month": aud_stream.get("period_month"),
                "audit_balances": len(aud_stream.get("balances") or []),
            }
            if args.dry_run:
                aud_row["push_status"] = "dry_run_local_only"
                results.append(aud_row)
            else:
                a_code, a_body = _http_json_request(
                    url=target_url,
                    method="POST",
                    bearer_secret=bearer_secret,
                    payload=aud_payload,
                    timeout_s=90,
                    retries=args.retries,
                    no_proxy=args.no_proxy,
                    compress_gzip=use_gzip,
                    preencoded_body=(aud_wire, aud_gzip),
                )
                aud_row["http_status"] = a_code
                aud_row["response"] = _sanitize_response_for_log(a_body)
                results.append(aud_row)
                if a_code != 200 or not a_body.get("ok"):
                    raise RuntimeError(
                        f"Ingest inventory-audit gagal (HTTP {a_code}): {a_body.get('error', a_body)}"
                    )
                if isinstance(a_body.get("version"), int):
                    next_expected_version = a_body["version"]

        # Stream terpisah `report-archive`:
        # - Arsip harian NiteHist dipotong maks 10 hari per POST (tanpa GL BS/master) agar selalu < 2 MB.
        # - GL BS + Master dikirim pada POST final tersendiri (`include_daily=False`) agar aman di bawah 4,5 MB Vercel
        #   hingga akhir tahun (12 bulan jurnal aktif).
        # - Pada mode `smart_pulse_only` (Night Audit belum maju), lewati seluruh penarikan `report-archive` bila
        #   harian + GL/master sudah tersinkron bersih untuk `(bdate, resolved_to)` demi menghemat kuota VHP/Vercel/Supabase.
        if wants_report_archive or wants_report_archive_daily:
            daily_only_mode = wants_report_archive_daily and not wants_report_archive
            ra_daily_verified_end = _extract_verified_daily_archive_period_end(status_body, require_daily_proof=True)
            ra_daily_synced_end = _extract_verified_daily_archive_period_end(status_body, require_daily_proof=False)

            if daily_only_mode and args.smart_incremental and not explicit_dates and ra_daily_verified_end and ra_daily_verified_end >= resolved_to:
                results.append(
                    {
                        "period_start": resolved_from,
                        "period_end": resolved_to,
                        "business_date": bdate,
                        "mode": "report_archive_daily_skipped_up_to_date",
                        "streams": ["report_archive"],
                        "push_status": "skipped_daily_up_to_date",
                    }
                )
            elif (
                not daily_only_mode
                and smart_pulse_only
                and not explicit_dates
                and _is_report_archive_synced_for_pulse(status_body, bdate, resolved_to)
            ):
                results.append(
                    {
                        "period_start": resolved_from,
                        "period_end": resolved_to,
                        "business_date": bdate,
                        "mode": "report_archive_skipped_smart_pulse",
                        "streams": ["report_archive"],
                        "push_status": "skipped_synced_smart_pulse",
                    }
                )
            else:
                ra_start_all = resolved_from
                ra_end_all = resolved_to
                if not explicit_dates:
                    ra_prev_end = ra_daily_synced_end or ""
                    if args.smart_incremental:
                        if ra_prev_end and ra_prev_end >= resolved_from:
                            rolling_from = (date.fromisoformat(resolved_to) - timedelta(days=2)).isoformat()
                            ra_start_all = max(resolved_from, min(ra_prev_end, rolling_from))
                        elif ra_prev_end and ra_prev_end < resolved_from and ra_prev_end >= VHP_LIVE_START_DATE:
                            next_after_prev = (date.fromisoformat(ra_prev_end) + timedelta(days=1)).isoformat()
                            ra_start_all = max(VHP_LIVE_START_DATE, next_after_prev)
                    elif ra_prev_end and ra_prev_end < resolved_from and ra_prev_end >= VHP_LIVE_START_DATE:
                        # Mode penuh tetap menangkap hari akhir bulan sebelumnya yang terlewat saat pergantian bulan.
                        prev_month_start, _ = _previous_month_window(resolved_to)
                        next_after_prev = (date.fromisoformat(ra_prev_end) + timedelta(days=1)).isoformat()
                        ra_start_all = max(VHP_LIVE_START_DATE, prev_month_start, next_after_prev)

                ra_daily_chunks = split_date_chunks(ra_start_all, ra_end_all, max_days=10)
                if len(ra_daily_chunks) > 1:
                    set_cycle_report_archive_range(ra_start_all, ra_end_all)
                daily_step_mode = (
                    "report_archive_daily_catchup"
                    if daily_only_mode
                    else ("report_archive_rolling" if (args.smart_incremental and not explicit_dates) else "report_archive_chunk")
                )
                ra_steps: list[tuple[str, str, bool, bool, bool, str]] = [
                    (s, e, True, False, False, daily_step_mode)
                    for (s, e) in ra_daily_chunks
                ]
                if not daily_only_mode:
                    # Satu POST terpisah khusus GL BS + Master (tanpa daily_archives) agar ukuran payload tetap kecil sepanjang tahun.
                    ra_steps.append((ra_start_all, ra_end_all, False, True, True, "report_archive_gl_master"))

                for ra_start, ra_end, inc_daily, inc_gl_bs, inc_master, ra_mode in ra_steps:
                    ra_payload = fetch_chunk_payload(
                        conn,
                        settings,
                        period_start=ra_start,
                        period_end=ra_end,
                        business_date=bdate,
                        streams=["report-archive"],
                        property_id=property_id,
                        include_enrichment=False,
                        dry_run=bool(args.remote_dry_run),
                        expected_version=next_expected_version,
                        cloud_retries=args.retries,
                        ra_include_daily=inc_daily,
                        ra_include_gl_bs=inc_gl_bs,
                        ra_include_master=inc_master,
                    )
                    ra_wire, ra_gzip, body_bytes = _encode_request_body(ra_payload, compress_gzip=use_gzip)
                    if len(ra_wire) > VERCEL_SAFE_WIRE_LIMIT_BYTES or body_bytes > MAX_RAW_PAYLOAD_BYTES:
                        raise RuntimeError(
                            f"Ukuran payload report-archive (wire {len(ra_wire):,} byte, mentah {body_bytes:,} byte) melebihi batas aman Vercel untuk {ra_start}..{ra_end}."
                        )
                    ra_sum = (ra_payload["streams"].get("report_archive") or {}).get("summary") or {}
                    ra_row: dict[str, Any] = {
                        "period_start": ra_start,
                        "period_end": ra_end,
                        "business_date": bdate,
                        "mode": ra_mode,
                        "streams": ["report_archive"],
                        "payload_kb": round(body_bytes / 1024, 1),
                        "wire_kb": round(len(ra_wire) / 1024, 1),
                        "gzip": ra_gzip,
                        # Hanya angka hitungan aman — tanpa nama tamu dan tanpa nominal rupiah.
                        "report_archive_days": int(ra_sum.get("daily_days") or 0),
                        "report_archive_coa": int(ra_sum.get("coa_count") or 0),
                        "report_archive_bs_movements": int(ra_sum.get("bs_movement_rows") or 0),
                        "report_archive_vouchers": int(ra_sum.get("voucher_rows") or 0),
                        "report_archive_has_master": bool(ra_sum.get("has_master")),
                    }
                    if args.dry_run:
                        ra_row["push_status"] = "dry_run_local_only"
                        results.append(ra_row)
                        continue
                    ra_code, ra_body = _http_json_request(
                        url=target_url,
                        method="POST",
                        bearer_secret=bearer_secret,
                        payload=ra_payload,
                        timeout_s=90,
                        retries=args.retries,
                        no_proxy=args.no_proxy,
                        compress_gzip=use_gzip,
                        preencoded_body=(ra_wire, ra_gzip),
                    )
                    ra_row["http_status"] = ra_code
                    ra_row["response"] = _sanitize_response_for_log(ra_body)
                    results.append(ra_row)
                    if ra_code != 200 or not ra_body.get("ok"):
                        raise RuntimeError(
                            f"Ingest report-archive gagal untuk {ra_start}..{ra_end} (HTTP {ra_code}): {ra_body.get('error', ra_body)}"
                        )
                    if isinstance(ra_body.get("version"), int):
                        next_expected_version = ra_body["version"]
                    _log_progress(
                        f"arsip {ra_mode} {ra_start}..{ra_end} selesai ({time.monotonic() - cycle_started:.1f}s)"
                    )

        # Rekonsiliasi bulan sebelumnya (>= VHP_LIVE_START_DATE):
        # - Pada mode penuh (`--reconcile-prev-month`), tarik ulang seluruh stream operasional bulan lalu yang diminta
        #   tanpa bergantung pada sidik jari fo-turnover maupun status tutup buku agar koreksi VHP sekecil apa pun
        #   (jurnal, POS, RCV To GL, transfer) selalu tertangkap sementara arsip manual Jan-Okt & bulan stok tertutup tetap aman.
        # - Pada mode legacy `--smart-incremental`, gunakan cek sidik jari fo-turnover hemat kuota.
        if reconcile_prev_month and not args.dry_run and (force_full_prev_reconcile or status_body.get("ok")):
            prev_start, prev_end = _previous_month_window(resolved_to)
            prev_fo_raw: dict[str, Any] | None = None
            if force_full_prev_reconcile:
                prev_streams = [
                    s
                    for s in ("fo-turnover", "pos-journal", "fo-journal", "receiving", "inventory-transfers")
                    if s in requested_streams
                ]
                prev_mode = "prev_month_full_reconcile"
                fo_changed = True
            else:
                stored_bf = _extract_last_backfill(status_body, prev_start, prev_end, ("fo-turnover", "all"))
                stored_fo_fp = (
                    str(stored_bf.get("fo_fingerprint"))
                    if isinstance(stored_bf, dict) and isinstance(stored_bf.get("fo_fingerprint"), str)
                    else None
                )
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
                        s
                        for s in ("fo-turnover", "pos-journal", "fo-journal", "receiving", "inventory-transfers")
                        if s in requested_streams
                    ]
                    prev_mode = "prev_month_full_reconcile"
                elif "receiving" in requested_streams:
                    prev_streams = [s for s in ("receiving", "inventory-transfers") if s in requested_streams]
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
                prev_wire, prev_gzip, prev_raw = _encode_request_body(prev_payload, compress_gzip=use_gzip)
                if len(prev_wire) > VERCEL_SAFE_WIRE_LIMIT_BYTES or prev_raw > MAX_RAW_PAYLOAD_BYTES:
                    raise RuntimeError(
                        f"Ukuran payload rekonsiliasi bulan lalu {prev_start}..{prev_end} (wire {len(prev_wire):,} byte, mentah {prev_raw:,} byte) melebihi batas aman Vercel."
                    )
                p_code, p_body = _http_json_request(
                    url=target_url,
                    method="POST",
                    bearer_secret=bearer_secret,
                    payload=prev_payload,
                    timeout_s=90,
                    retries=args.retries,
                    no_proxy=args.no_proxy,
                    compress_gzip=use_gzip,
                    preencoded_body=(prev_wire, prev_gzip),
                )
                results.append(
                    {
                        "period_start": prev_start,
                        "period_end": prev_end,
                        "business_date": bdate,
                        "mode": prev_mode,
                        "streams": list(prev_payload["streams"].keys()),
                        "payload_kb": round(prev_raw / 1024, 1),
                        "wire_kb": round(len(prev_wire) / 1024, 1),
                        "gzip": prev_gzip,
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
        _log_progress(f"siklus selesai: {len(results)} potongan dalam {time.monotonic() - cycle_started:.1f}s")
        return results
    finally:
        stack.close()
        conn.close()


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Worker headless baca-saja VHP Cloud -> Vercel Ingest API -> Supabase.",
    )
    p.add_argument("--date-from", default=None, help="Tanggal awal YYYY-MM-DD (bawaan: tanggal 1 bulan audit aktif).")
    p.add_argument("--date-to", default=None, help="Tanggal akhir YYYY-MM-DD (bawaan: Night Audit terakhir di Cloud).")
    p.add_argument(
        "--streams",
        default="fo-turnover,pos-journal,fo-journal,receiving,occupancy,pnl,report-archive",
        help="Daftar stream dipisah koma (fo-turnover,pos-journal,fo-journal,receiving,occupancy,finance,pnl,inventory-master,pos-recipes,report-archive,report-archive-daily,inventory-transfers,inventory-audit).",
    )
    p.add_argument("--chunk-by-month", action="store_true", help="Pecah rentang lintas bulan menjadi per bulan kalender.")
    p.add_argument("--skip-enrichment", action="store_true", help="Lewati pengayaan kategori POS & segmen F/O.")
    p.add_argument(
        "--smart-incremental",
        action="store_true",
        help="Mode hemat kuota opsional: bila Night Audit terbaru sudah tersinkron di server, cukup kirim pulse occupancy + receiving.",
    )
    p.add_argument(
        "--reconcile-prev-month",
        action="store_true",
        help="Selalu periksa ulang seluruh stream operasional bulan sebelumnya (>= VHP_LIVE_START_DATE) agar koreksi susulan di VHP tidak terlewat.",
    )
    p.add_argument("--target-url", default=None, help="URL endpoint POST /api/ingest/vhp-cloud (bawaan: env VHP_VERCEL_INGEST_URL).")
    p.add_argument("--property-id", default=None, help="UUID properti (bawaan: env SHEETS_PROPERTY_ID).")
    p.add_argument("--expected-version", type=int, default=None, help="Versi OCC yang diharapkan pada potongan pertama.")
    p.add_argument("--dry-run", action="store_true", help="Tarik & validasi lokal tanpa mengirim POST ke server.")
    p.add_argument("--remote-dry-run", action="store_true", help="Kirim POST dengan dry_run=true (server memvalidasi tanpa tulis DB).")
    p.add_argument("--retries", type=int, default=3, help="Jumlah percobaan ulang HTTP untuk galat 5xx/jaringan (bawaan: 3).")
    p.add_argument("--no-proxy", action="store_true", help="Lewati variabel HTTP_PROXY untuk host target.")
    p.add_argument("--no-gzip", action="store_true", help="Kirim payload JSON biasa tanpa kompresi gzip.")
    p.add_argument(
        "--wait-night-audit-minutes",
        type=int,
        default=0,
        help="Bila > 0 (khusus jadwal otomatis tanpa --date-to), tunggu kondisi nyata Night Audit H-1 WIB selesai hingga maksimal N menit sebelum menarik data (bawaan: 0 = langsung tarik).",
    )
    p.add_argument(
        "--wait-night-audit-interval",
        type=int,
        default=180,
        help="Jeda antar pemeriksaan baca-saja kesiapan Night Audit dalam detik saat --wait-night-audit-minutes > 0 (bawaan: 180 dtk).",
    )
    p.add_argument(
        "--wait-night-audit-only",
        action="store_true",
        help="Hanya memeriksa/menunggu kesiapan Night Audit H-1 WIB (100% baca-saja) tanpa menarik stream atau mengirim POST ingest.",
    )
    p.add_argument("--watch-seconds", type=int, default=0, help="Bila > 0, ulangi siklus otomatis setiap N detik (mode daemon systemd).")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    while True:
        started = time.monotonic()
        results = run_sync_cycle(args)
        if _STOP_REQUESTED and not results:
            print(
                json.dumps(
                    {
                        "ok": False,
                        "interrupted": True,
                        "chunks": [],
                        "elapsed_s": round(time.monotonic() - started, 2),
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
            return 143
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
