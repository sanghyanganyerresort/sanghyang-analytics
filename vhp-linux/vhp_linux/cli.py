"""Antarmuka baris perintah (CLI) untuk vhp-linux (API Modern, Headless Streaming, dan MCP Server)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import uvicorn

from .app import create_app
from .cloud_client import (
    fetch_cloud_finance_gl_ar,
    fetch_cloud_fo_journal,
    fetch_cloud_fo_turnover,
    fetch_cloud_night_audit_report,
    fetch_cloud_occupancy_snapshot,
    fetch_cloud_pos_journal,
    fetch_cloud_receiving_gl,
    sync_cloud_readonly_to_local,
)
from .config import is_loopback_host, load_settings
from .db import bootstrap_from_windows_vhp, connect_db
from .mcp_server import run_mcp_stdio
from .rea.catalog_snapshot import DEFAULT_SNAPSHOT_FILENAME, export_rea_catalog_snapshot
from .services import render_vhpprint_text


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="vhp-linux",
        description="e1-VHP Ubuntu Read-Only Cloud API, Headless Streamer, dan MCP Server.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_boot = sub.add_parser("bootstrap", help="Inisialisasi skema SQLite & metadata REA murni (tanpa berkas ekspor lokal).")
    p_boot.add_argument("--force", action="store_true", help="Muat ulang seluruh metadata REA dan bersihkan sisa ekspor.")

    p_serve = sub.add_parser("serve", help="Jalankan API modern, MCP HTTP (/mcp), dan opsional antarmuka web VHP.")
    p_serve.add_argument("--host", default=None, help="Alamat bind host (bawaan dari .env / 127.0.0.1).")
    p_serve.add_argument("--port", type=int, default=None, help="Port HTTP (bawaan dari .env / 8090).")
    p_serve.add_argument("--headless", action="store_true", help="Nonaktifkan UI web HTML (hanya API + /mcp).")

    sub.add_parser("mcp", help="Jalankan server MCP standar (JSON-RPC 2.0) pada transport stdio.")

    p_sync = sub.add_parser("sync-cloud", help="Sinkronisasi 1:1 BACA-SAJA murni dari VHP Cloud ke SQLite lokal.")
    p_sync.add_argument(
        "--procedures",
        nargs="*",
        default=None,
        help="Opsional: daftar subset prosedur read-*bl.p untuk sinkronisasi parsial.",
    )

    p_stream = sub.add_parser("stream", help="Tarik stream JSON murni baca-saja langsung dari VHP Cloud ke stdout.")
    p_stream.add_argument(
        "kind",
        choices=["fo-turnover", "pos-journal", "fo-journal", "receiving", "occupancy", "finance", "night-audit"],
    )
    p_stream.add_argument("--date", dest="report_date", default=None, help="Tanggal laporan YYYY-MM-DD.")
    p_stream.add_argument("--date-from", default=None, help="Tanggal awal YYYY-MM-DD.")
    p_stream.add_argument("--date-to", default=None, help="Tanggal akhir YYYY-MM-DD.")
    p_stream.add_argument("--rf", type=int, default=85, help="Nomor reihenfolge NiteHist (khusus kind=night-audit).")
    p_stream.add_argument("--reveal-pii", action="store_true", help="Tampilkan PII tamu (bawaan disamarkan).")

    p_exp = sub.add_parser("export-catalog", help="Ekspor snapshot katalog REA portabel (nol PII) ke JSON.")
    p_exp.add_argument("--output", default=None, help="Path berkas JSON tujuan (bawaan data/rea_catalog_readonly.json).")

    p_print = sub.add_parser("print-report", help="Hasilkan keluaran teks VHPPrint (ESC/P) ke stdout.")
    p_print.add_argument("kind", choices=["drr", "pos_summary", "receiving_summary", "folio"])
    p_print.add_argument("--id", type=int, default=None, help="ID snapshot DRR atau nomor Folio.")

    p_cfg = sub.add_parser("config", help="Tampilkan konfigurasi aktif hasil pembacaan .env (tanpa rahasia).")
    p_cfg.add_argument("--host", default=None, help="Simulasikan bind host tertentu.")
    p_cfg.add_argument("--port", type=int, default=None, help="Simulasikan port HTTP tertentu.")

    args = parser.parse_args(argv)
    overrides: dict[str, object] = {}
    if args.command in ("serve", "config"):
        if args.host is not None:
            overrides["vhp_linux_host"] = args.host
        if args.port is not None:
            overrides["vhp_linux_port"] = args.port
    if args.command == "serve" and args.headless:
        overrides["vhp_headless_mode"] = True

    try:
        settings = load_settings(**overrides)
    except ValueError as exc:
        sys.stderr.write(f"Konfigurasi vhp-linux tidak valid: {exc}\n")
        return 2

    if args.command == "config":
        print(json.dumps(settings.public_dict(), indent=2, ensure_ascii=False))
        return 0

    if args.command == "bootstrap":
        summary = bootstrap_from_windows_vhp(settings, force=args.force)
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        return 0

    if args.command == "mcp":
        return run_mcp_stdio(settings)

    if args.command == "export-catalog":
        bootstrap_from_windows_vhp(settings, force=False)
        out_path = Path(args.output).resolve() if args.output else (settings.data_dir / DEFAULT_SNAPSHOT_FILENAME)
        conn = connect_db(settings.db_path)
        try:
            meta = export_rea_catalog_snapshot(conn, out_path)
        finally:
            conn.close()
        print(json.dumps(meta, indent=2, ensure_ascii=False))
        return 0

    if args.command == "sync-cloud":
        bootstrap_from_windows_vhp(settings, force=False)
        conn = connect_db(settings.db_path)
        try:
            res = sync_cloud_readonly_to_local(conn, settings, targets=args.procedures)
        finally:
            conn.close()
        print(json.dumps(res, indent=2, ensure_ascii=False))
        return 0

    if args.command == "stream":
        bootstrap_from_windows_vhp(settings, force=False)
        conn = connect_db(settings.db_path)
        try:
            mask_pii = not bool(args.reveal_pii)
            if args.kind == "fo-turnover":
                payload = fetch_cloud_fo_turnover(conn, settings, report_date=args.report_date)
            elif args.kind == "pos-journal":
                payload = fetch_cloud_pos_journal(conn, settings, date_from=args.date_from, date_to=args.date_to)
            elif args.kind == "fo-journal":
                payload = fetch_cloud_fo_journal(conn, settings, date_from=args.date_from, date_to=args.date_to)
            elif args.kind == "receiving":
                payload = fetch_cloud_receiving_gl(conn, settings, date_from=args.date_from, date_to=args.date_to)
            elif args.kind == "occupancy":
                payload = fetch_cloud_occupancy_snapshot(conn, settings, mask_pii=mask_pii)
            elif args.kind == "finance":
                payload = fetch_cloud_finance_gl_ar(conn, settings)
            else:
                payload = fetch_cloud_night_audit_report(
                    conn, settings, rf=args.rf, report_date=args.report_date, mask_pii=mask_pii
                )
        finally:
            conn.close()
        print(json.dumps(payload, ensure_ascii=False))
        return 0

    if args.command == "print-report":
        bootstrap_from_windows_vhp(settings, force=False)
        conn = connect_db(settings.db_path)
        try:
            sys.stdout.write(render_vhpprint_text(conn, args.kind, ref_id=args.id))
        finally:
            conn.close()
        return 0

    if args.command == "serve":
        if not settings.auth_required and not is_loopback_host(settings.host):
            sys.stderr.write(
                f"Ditolak: host {settings.host!r} bukan loopback sementara VHP_AUTH_REQUIRED=false.\n"
            )
            return 2
        app = create_app(settings, auto_bootstrap=True)
        uvicorn.run(app, host=settings.host, port=settings.port, log_level="info")
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
