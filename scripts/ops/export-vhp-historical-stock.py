#!/usr/bin/env python3
"""Ekspor baca-saja arsip stok & mutasi bulan tutup buku dari VHP Cloud ke berkas lokal atau Private Supabase Storage.

Aturan keselamatan:
- 100% baca-saja: hanya memanggil prosedur terverifikasi di allowlist BL/vhpbl.pl
  (dump-l-lagerbl.p, dump-l-bestandbl.p, dump-l-besthisbl.p, dump-l-ophisbl.p, dump-l-opbl.p,
  stock-houtgoing-btn-gobl.p, stock-inlistbl.p, read-todaybl.p).
- Nol penulisan ke VHP Cloud dan nol penulisan ke tabel SQL database aplikasi.
- Dilarang mencetak kredensial, harga, nominal rupiah, atau rincian barang ke stdout/stderr
  agar aman dijalankan di runner publik (keluaran hanya dikirim ke berkas lokal atau Private Supabase Storage).
"""

from __future__ import annotations

import argparse
import calendar
import gzip
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

os.environ["VHP_HEADLESS_MODE"] = "true"
os.environ["VHP_DATA_MODE"] = "cloud_readonly_pure"
os.environ["VHP_CLOUD_READONLY"] = "true"
os.environ["VHP_CLOUD_SYNC_ENABLED"] = "true"
os.environ["VHP_CLOUD_RECIPE_WRITE_ENABLED"] = "false"

REPO_ROOT = Path(__file__).resolve().parents[2]
VHP_LINUX_DIR = REPO_ROOT / "vhp-linux"
if str(VHP_LINUX_DIR) not in sys.path:
    sys.path.insert(0, str(VHP_LINUX_DIR))

from vhp_linux.cloud_client import (  # noqa: E402
    CloudUpstreamError,
    _call_cloud_readonly_batch,
    _ensure_cloud_operator_verified,
    _require_cloud_live_prerequisites,
)
from vhp_linux.config import load_settings  # noqa: E402
from vhp_linux.db import bootstrap_from_windows_vhp, connect_db  # noqa: E402

PERIOD_MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
SAFE_STORAGE_PATH_RE = re.compile(r"^vhp-exports/[A-Za-z0-9._/-]+\.json\.gz$")
SAFE_BUCKET_RE = re.compile(r"^[A-Za-z0-9._-]+$")


def resolve_period_bounds(period_month: str) -> tuple[str, str]:
    clean = period_month.strip()
    if not PERIOD_MONTH_RE.match(clean):
        raise ValueError(f"Format period_month harus YYYY-MM, diterima: {period_month!r}")
    year_num, month_num = (int(part) for part in clean.split("-"))
    last_day = calendar.monthrange(year_num, month_num)[1]
    return f"{year_num:04d}-{month_num:02d}-01", f"{year_num:04d}-{month_num:02d}-{last_day:02d}"


def _norm_date(raw: Any) -> str:
    return str(raw or "").strip()[:10]


def _int_val(raw: Any) -> int:
    try:
        return int(raw or 0)
    except (TypeError, ValueError):
        return 0


def filter_historical_snapshot(
    *,
    period_month: str,
    store_no: int,
    stores_rows: list[dict[str, Any]],
    besthis_rows: list[dict[str, Any]],
    ophis_rows: list[dict[str, Any]],
    op_rows: list[dict[str, Any]],
    houtgoing_rows: list[dict[str, Any]],
    stockin_rows: list[dict[str, Any]],
    business_date: str,
    bestand_rows: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Menyaring hasil dump baca-saja VHP Cloud ke periode dan gudang sasaran secara deterministik."""
    date_from, date_to = resolve_period_bounds(period_month)
    target_store = int(store_no)
    bestand_all = list(bestand_rows or [])

    target_store_name = ""
    for st in stores_rows:
        if _int_val(st.get("lager-nr")) == target_store:
            target_store_name = str(st.get("bezeich") or "").strip().upper()
            break
    target_store_core = re.sub(r"\bSTORE\b", "", target_store_name).strip()

    distinct_besthis_dates = sorted(
        {
            _norm_date(r.get("anf-best-dat"))
            for r in besthis_rows
            if _norm_date(r.get("anf-best-dat"))
        }
    )

    bestand_target = (
        [r for r in bestand_all if _int_val(r.get("lager-nr")) == target_store and _int_val(r.get("artnr")) > 0]
        if target_store > 0
        else [r for r in bestand_all if _int_val(r.get("lager-nr")) > 0 and _int_val(r.get("artnr")) > 0]
    )

    besthis_period: list[dict[str, Any]] = []
    besthis_latest_prior_by_key: dict[tuple[int, int], dict[str, Any]] = {}
    for row in besthis_rows:
        lager_nr = _int_val(row.get("lager-nr"))
        artnr = _int_val(row.get("artnr"))
        if lager_nr <= 0 or artnr <= 0:
            continue
        if target_store > 0 and lager_nr != target_store:
            continue
        anf_date = _norm_date(row.get("anf-best-dat"))
        if not anf_date:
            continue
        if anf_date.startswith(period_month):
            besthis_period.append(row)
        elif anf_date < date_from:
            key = (lager_nr, artnr)
            prev = besthis_latest_prior_by_key.get(key)
            if prev is None or anf_date > _norm_date(prev.get("anf-best-dat")):
                besthis_latest_prior_by_key[key] = row

    period_art_keys = {(_int_val(r.get("lager-nr")), _int_val(r.get("artnr"))) for r in besthis_period}
    besthis_prior_dormant = [
        row for key, row in sorted(besthis_latest_prior_by_key.items()) if key not in period_art_keys
    ]

    ophis_in_period = [
        row
        for row in ophis_rows
        if date_from <= _norm_date(row.get("datum")) <= date_to
    ]

    if target_store > 0:
        target_ophis = [r for r in ophis_in_period if _int_val(r.get("lager-nr")) == target_store]
        target_doc_keys: set[tuple[str, str]] = set()
        for r in target_ophis:
            lschein = str(r.get("lscheinnr") or "").strip()
            docu = str(r.get("docu-nr") or "").strip()
            tx_dt = _norm_date(r.get("datum"))
            if lschein:
                target_doc_keys.add(("lscheinnr", f"{tx_dt}|{lschein}"))
            if docu:
                target_doc_keys.add(("docu-nr", f"{tx_dt}|{docu}"))

        counterparty_ophis = [
            r
            for r in ophis_in_period
            if _int_val(r.get("lager-nr")) != target_store
            and (
                ("lscheinnr", f"{_norm_date(r.get('datum'))}|{str(r.get('lscheinnr') or '').strip()}") in target_doc_keys
                or ("docu-nr", f"{_norm_date(r.get('datum'))}|{str(r.get('docu-nr') or '').strip()}") in target_doc_keys
            )
        ]
    else:
        target_ophis = ophis_in_period
        counterparty_ophis = []

    op_in_period: list[dict[str, Any]] = []
    for row in op_rows:
        if _int_val(row.get("loeschflag")) >= 2:
            continue
        tx_dt = _norm_date(row.get("datum"))
        if not (date_from <= tx_dt <= date_to):
            continue
        lager_nr = _int_val(row.get("lager-nr"))
        pos_nr = _int_val(row.get("pos"))
        if target_store > 0 and lager_nr != target_store and pos_nr != target_store:
            continue
        op_in_period.append(row)

    op_art_counts: dict[str, int] = {}
    for row in target_ophis:
        key = str(_int_val(row.get("op-art")))
        op_art_counts[key] = op_art_counts.get(key, 0) + 1

    houtgoing_distinct_destinations = sorted(
        {str(r.get("t-bezeich") or "").strip() for r in houtgoing_rows if str(r.get("t-bezeich") or "").strip()}
    )
    if target_store > 0:
        houtgoing_target: list[dict[str, Any]] = []
        for row in houtgoing_rows:
            f_lager = _int_val(row.get("f-lager"))
            t_bez = str(row.get("t-bezeich") or "").strip().upper()
            matched_dest = False
            if target_store_name and target_store_name in t_bez:
                matched_dest = True
            elif target_store_core and len(target_store_core) >= 4 and target_store_core in t_bez:
                matched_dest = True
            elif re.match(rf"^0?{target_store}\b", t_bez):
                matched_dest = True
            if f_lager == target_store or matched_dest:
                houtgoing_target.append(row)
    else:
        houtgoing_target = houtgoing_rows

    return {
        "schema_version": 1,
        "exported_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "business_date": business_date,
        "period_month": period_month,
        "date_from": date_from,
        "date_to": date_to,
        "store_no": target_store,
        "counts": {
            "stores": len(stores_rows),
            "bestand_total_cloud_rows": len(bestand_all),
            "bestand_target_rows": len(bestand_target),
            "besthis_total_cloud_rows": len(besthis_rows),
            "besthis_period_rows": len(besthis_period),
            "besthis_prior_dormant_rows": len(besthis_prior_dormant),
            "ophis_total_cloud_rows": len(ophis_rows),
            "ophis_period_all_stores_rows": len(ophis_in_period),
            "ophis_target_rows": len(target_ophis),
            "ophis_counterparty_rows": len(counterparty_ophis),
            "ophis_target_by_op_art": op_art_counts,
            "op_period_rows": len(op_in_period),
            "houtgoing_all_cloud_rows": len(houtgoing_rows),
            "houtgoing_rows": len(houtgoing_target),
            "stockin_rows": len(stockin_rows),
        },
        "distinct_besthis_dates": distinct_besthis_dates[-24:],
        "houtgoing_distinct_destinations": houtgoing_distinct_destinations,
        "stores": stores_rows,
        "bestand_target": bestand_target,
        "besthis_period": besthis_period,
        "besthis_prior_dormant": besthis_prior_dormant,
        "ophis_target": target_ophis,
        "ophis_counterparty": counterparty_ophis,
        "op_period": op_in_period,
        "houtgoing": houtgoing_target,
        "stockin": stockin_rows,
    }


def upload_private_supabase_storage(*, object_path: str, gzip_bytes: bytes) -> None:
    clean_obj = object_path.strip().lstrip("/")
    if not clean_obj or ".." in clean_obj or not SAFE_STORAGE_PATH_RE.match(clean_obj):
        raise ValueError(
            f"Path objek storage harus di bawah vhp-exports/*.json.gz dan bebas traversal: {object_path!r}"
        )
    supabase_url = os.environ.get("NEXT_PUBLIC_SUPABASE_URL", "").strip().rstrip("/")
    secret_key = os.environ.get("SUPABASE_SECRET_KEY", "").strip()
    bucket = os.environ.get("SUPABASE_STORAGE_BUCKET", "source-files").strip() or "source-files"
    if not supabase_url or not secret_key:
        raise RuntimeError("NEXT_PUBLIC_SUPABASE_URL dan SUPABASE_SECRET_KEY wajib ada untuk unggah privat.")
    if not supabase_url.startswith("https://"):
        raise ValueError("NEXT_PUBLIC_SUPABASE_URL wajib memakai skema https://.")
    if not SAFE_BUCKET_RE.match(bucket):
        raise ValueError(f"Nama bucket Supabase Storage tidak valid: {bucket!r}")

    url = f"{supabase_url}/storage/v1/object/{bucket}/{clean_obj}"
    req = urllib.request.Request(
        url,
        data=gzip_bytes,
        method="POST",
        headers={
            "Authorization": f"Bearer {secret_key}",
            "apikey": secret_key,
            "Content-Type": "application/gzip",
            "x-upsert": "true",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            if resp.status < 200 or resp.status >= 300:
                raise RuntimeError(f"Gagal mengunggah ke Supabase Storage (HTTP {resp.status}).")
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"Gagal mengunggah ke Supabase Storage (HTTP {exc.code}).") from exc


def export_historical_stock(
    *,
    period_month: str,
    store_no: int,
    output_path: Path,
    upload_storage_path: str = "",
    timeout_s: int = 300,
) -> dict[str, Any]:
    date_from, date_to = resolve_period_bounds(period_month)
    settings = load_settings()
    if not settings.cloud_readonly:
        raise RuntimeError("VHP_CLOUD_READONLY wajib aktif.")
    _require_cloud_live_prerequisites(settings)

    settings.data_dir.mkdir(parents=True, exist_ok=True)
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    try:
        op_info = _ensure_cloud_operator_verified(conn, settings)
        op_userinit = str(
            (op_info.get("operator_verified") or {}).get("userinit") or settings.cloud_userinit or ""
        ).strip()
        if not op_userinit:
            raise CloudUpstreamError("Operator VHP Cloud terverifikasi tidak memiliki userinit aktif.")

        from_lager = store_no if store_no > 0 else 1
        to_lager = store_no if store_no > 0 else 999

        meta_res = _call_cloud_readonly_batch(
            conn,
            settings,
            [
                ("today", "read-todaybl.p", {}),
                ("stores", "dump-l-lagerbl.p", {}),
            ],
            timeout_s=120,
        )
        bdate = str(meta_res.get("today", {}).get("to-day") or "").strip()[:10]
        stores_rows = list(meta_res.get("stores", {}).get("t-l-lager", []))

        bestand_res = _call_cloud_readonly_batch(
            conn,
            settings,
            [("bestand", "dump-l-bestandbl.p", {})],
            timeout_s=timeout_s,
        )
        bestand_rows = list(bestand_res.get("bestand", {}).get("t-l-bestand", []))

        besthis_res = _call_cloud_readonly_batch(
            conn,
            settings,
            [("besthis", "dump-l-besthisbl.p", {})],
            timeout_s=timeout_s,
        )
        besthis_rows = list(besthis_res.get("besthis", {}).get("t-l-besthis", []))

        ophis_res = _call_cloud_readonly_batch(
            conn,
            settings,
            [("ophis", "dump-l-ophisbl.p", {})],
            timeout_s=timeout_s,
        )
        ophis_rows = list(ophis_res.get("ophis", {}).get("t-l-ophis", []))

        op_res = _call_cloud_readonly_batch(
            conn,
            settings,
            [("op", "dump-l-opbl.p", {})],
            timeout_s=timeout_s,
        )
        op_rows = list(op_res.get("op", {}).get("t-l-op", []))

        reports_res = _call_cloud_readonly_batch(
            conn,
            settings,
            [
                (
                    "houtgoing",
                    "stock-houtgoing-btn-gobl.p",
                    {
                        "from-lager": 1,
                        "to-lager": 999,
                        "from-date": date_from,
                        "to-date": date_to,
                        "from-art": 0,
                        "to-art": 999999999,
                        "from-grp": 0,
                        "to-grp": 999,
                    },
                ),
                (
                    "stockin",
                    "stock-inlistbl.p",
                    {
                        "from-date": date_from,
                        "to-date": date_to,
                        "from-lager": from_lager,
                        "to-lager": to_lager,
                        "from-art": 0,
                        "to-art": 999999999,
                        "user-init": op_userinit,
                    },
                ),
            ],
            timeout_s=timeout_s,
        )
        houtgoing_rows = list(reports_res.get("houtgoing", {}).get("t-list", []))
        stockin_rows = list(reports_res.get("stockin", {}).get("stockin-list", []))
    finally:
        conn.close()

    snapshot = filter_historical_snapshot(
        period_month=period_month,
        store_no=store_no,
        stores_rows=stores_rows,
        bestand_rows=bestand_rows,
        besthis_rows=besthis_rows,
        ophis_rows=ophis_rows,
        op_rows=op_rows,
        houtgoing_rows=houtgoing_rows,
        stockin_rows=stockin_rows,
        business_date=bdate,
    )

    raw_bytes = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gz_bytes = gzip.compress(raw_bytes, compresslevel=6)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(gz_bytes)

    uploaded = False
    if upload_storage_path.strip():
        upload_private_supabase_storage(object_path=upload_storage_path.strip(), gzip_bytes=gz_bytes)
        uploaded = True

    # Hanya cetak ringkasan hitungan non-sensitif (tanpa barang, nominal, atau kredensial).
    summary = {
        "ok": True,
        "period_month": period_month,
        "store_no": store_no,
        "business_date": bdate,
        "counts": snapshot["counts"],
        "distinct_besthis_dates_count": len(snapshot["distinct_besthis_dates"]),
        "gzip_bytes": len(gz_bytes),
        "uploaded_private_storage": uploaded,
    }
    print(json.dumps(summary, ensure_ascii=False))
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Ekspor arsip stok & mutasi bulan tutup buku dari VHP Cloud secara 100% baca-saja."
    )
    parser.add_argument("--period-month", required=True, help="Bulan tutup buku format YYYY-MM (mis. 2026-11)")
    parser.add_argument("--store-no", type=int, default=29, help="Nomor gudang VHP (0 = semua gudang, 29 = Sunset Grill)")
    parser.add_argument(
        "--output",
        default="/tmp/vhp-historical-stock.json.gz",
        help="Lokasi berkas keluaran .json.gz sementara",
    )
    parser.add_argument(
        "--upload-storage-path",
        default="",
        help="Path objek tujuan di Private Supabase Storage (opsional)",
    )
    parser.add_argument("--timeout-seconds", type=int, default=300, help="Batas waktu per panggilan VHP Cloud (detik)")
    args = parser.parse_args()

    export_historical_stock(
        period_month=args.period_month,
        store_no=args.store_no,
        output_path=Path(args.output),
        upload_storage_path=args.upload_storage_path,
        timeout_s=max(60, args.timeout_seconds),
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
