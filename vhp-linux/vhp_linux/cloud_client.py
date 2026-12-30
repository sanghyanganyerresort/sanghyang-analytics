"""Konektor BACA-SAJA (read-only) ke VHP Cloud AppServer (54.151.254.231:3101).

Prinsip keselamatan wajib:
1. Seluruh akses cloud dikunci baca-saja (VHP_CLOUD_READONLY=true) dan hanya
   mengizinkan prosedur read-*bl.p yang terverifikasi di BL/vhpbl.pl (allowlist ketat 139 prosedur).
2. Memakai protokol resmi Progress OpenEdge Java OpenClient (o4glrt.jar) lewat
   OpenEdgeDirectRunner.java / OpenEdgeReadOnlyBridge.java; dilarang mengirim paket biner tebakan.
3. Kredensial akun VHP milik pemilik dikirim lewat stdin (tidak pernah di argv, log, atau JSON respons),
   dan password diverifikasi nyata terhadap kolom bediener.usercode memakai algoritma VHP DECODE-STRING1.
4. Zero Mock / Zero Fallback: bila o4glrt.jar atau kredensial pemilik tidak valid/belum tersedia,
   mengembalikan galat terstruktur yang jujur (424 / 403 / 422) tanpa memalsukan keberhasilan.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .config import Settings
from .db import (
    purge_local_export_data,
    reaggregate_inventory_stock,
    vacuum_and_checkpoint,
)
from .rea.bl_contracts import (
    ALLOWED_CASE_TYPES_BY_PROCEDURE,
    BLOCKED_WRITE_RISK_READ_PROCEDURES,
    CASE_TYPE_HINTS,
    CASE_TYPE_SAFETY_NOTES,
    CORE_READ_PROCEDURE_SPECS,
    EXTRA_READONLY_PROCEDURE_SPECS,
    EXTRA_VERIFIED_READONLY_PROCEDURES,
    get_allowed_case_types,
    is_blocked_write_risk_proc,
    is_valid_readonly_proc_name,
)
from .rea.legacy_importers import mask_guest_name
from .services import DomainError, ForbiddenError, NotFoundError, ValidationError

_WIB = timezone(timedelta(hours=7))


def _wib_today_iso() -> str:
    """Tanggal kalender hotel (Asia/Jakarta, UTC+7) agar jadwal 01:17 WIB (18:17 UTC) tidak mundur sehari."""
    return datetime.now(_WIB).date().isoformat()


# Pemetaan kanonis zimmer.zistatus (terverifikasi 1:1 dari stat-list vhpHKui.pl)
ZISTATUS_MAP: dict[int, tuple[str, str]] = {
    0: ("VC", "VACANT"),      # Vacant Clean Checked
    1: ("VC", "VACANT"),      # Vacant Clean Unchecked
    2: ("VD", "VACANT"),      # Vacant Dirty
    3: ("OD", "DEPARTURE"),   # Expected Departure
    4: ("OD", "OCCUPIED"),    # Occupied Dirty
    5: ("OC", "OCCUPIED"),    # Occupied Cleaned
    6: ("OOO", "OOO"),        # Out-of-Order
    7: ("OS", "VACANT"),      # Off-Market
    8: ("OC", "OCCUPIED"),    # Do Not Disturb
    9: ("OS", "VACANT"),      # Out-of-Service
}

DEFAULT_FULL_SYNC_TARGETS: list[str] = [
    "read-todaybl.p",
    "read-hotelinfobl.p",
    "read-htparambl.p",
    "read-waehrungbl.p",
    "read-zimkategbl.p",
    "read-ratecodebl.p",
    "read-zimmerbl.p",
    "read-outorderbl.p",
    "read-hoteldptbl.p",
    "read-segmentbl.p",
    "read-artikel1bl.p",
    "read-l-lieferant1bl.p",
    "read-l-lagerbl.p",
    "read-l-hauptgrpbl.p",
    "read-l-artikelbl.p",
    "read-gl-acctbl.p",
    "read-gl-jouhdrbl.p",
    "read-gl-journal1bl.p",
    "read-res-linebl.p",
    "read-reservationbl.p",
    "read-guestbl.p",
    "read-billbl.p",
    "read-bill-linebl.p",
    "read-nitehistbl.p",
    "read-segmentstatbl.p",
    "read-umsatzbl.p",
]

# Katalog resmi laporan Night Audit NiteHist terverifikasi dari read-nightauditbl.p di VHP Cloud
NIGHT_AUDIT_REPORT_CATALOG: tuple[dict[str, Any], ...] = (
    {"rf": 9, "program": "nt-ropentable.p", "title": "Opened Tables Report", "domain": "POS"},
    {"rf": 10, "program": "nt-rjnal.p", "title": "Daily Journal - Restaurant", "domain": "POS"},
    {"rf": 11, "program": "nt-rcjnal.p", "title": "Cancellation Journal - Restaurant", "domain": "POS"},
    {"rf": 16, "program": "nt-rkas.p", "title": "FB Cashier Payment Report", "domain": "POS"},
    {"rf": 20, "program": "nt-balan.p", "title": "Bill Balance list by room number", "domain": "Front Office"},
    {"rf": 21, "program": "nt-arrival.p", "title": "Actual Arrival List", "domain": "Front Office"},
    {"rf": 22, "program": "nt-departure.p", "title": "Actual Departure List", "domain": "Front Office"},
    {"rf": 23, "program": "nt-PJarrive.p", "title": "PJ Expected Arrival List", "domain": "Front Office"},
    {"rf": 24, "program": "nt-PJrmrecap.p", "title": "Rm Recap", "domain": "Front Office"},
    {"rf": 25, "program": "nt-rmrev.p", "title": "Room Revenue and Rm Occ.", "domain": "Front Office"},
    {"rf": 50, "program": "nt-fjnal.p", "title": "Booking Journal Invoicing", "domain": "Front Office"},
    {"rf": 52, "program": "nt-fcjnal.p", "title": "Booking Cancellation Journal", "domain": "Front Office"},
    {"rf": 53, "program": "nt-outbill.p", "title": "List of outgoing invoices", "domain": "Cashier / AR"},
    {"rf": 54, "program": "nt-calls.p", "title": "Journal of booked telephone call", "domain": "Front Office"},
    {"rf": 56, "program": "nt-fkas.p", "title": "Cash Report by System User", "domain": "Cashier / AR"},
    {"rf": 58, "program": "nt-deposit.p", "title": "Transferred Deposits Journal", "domain": "Cashier / AR"},
    {"rf": 62, "program": "nt-debt.p", "title": "Transferred Debitors Journal", "domain": "Cashier / AR"},
    {"rf": 65, "program": "nt-resumsz.p", "title": "FB Turnover Report by Dept", "domain": "POS"},
    {"rf": 70, "program": "nt-gdebt.p", "title": "Balances of the Debitor Main Group", "domain": "Cashier / AR"},
    {"rf": 74, "program": "nt-klimit.p", "title": "Credit Limit List", "domain": "Cashier / AR"},
    {"rf": 85, "program": "nt-foumsz.p", "title": "Daily Turnover Report", "domain": "DRR / Revenue"},
    {"rf": 93, "program": "nt-fina.p", "title": "Recapitulation Finance Report", "domain": "DRR / Finance"},
)

# Kode artikel pembayaran / deposit VHP (artikel.artart)
_PAYMENT_ARTART_CODES = {2, 5, 6, 7}

# Kolom rahasia yang wajib disamarkan pada seluruh keluaran query publik Cloud
_SENSITIVE_OUTPUT_FIELDS: frozenset[str] = frozenset(
    {
        "usercode",
        "mapi-password",
        "passwort",
        "password",
        "passwd",
        "_password",
        "_pwd",
        "_db-mac-key",
        "pin-code",
        "memousercode",
    }
)

# Cache singkat (120 dtk) verifikasi operator Cloud agar setiap query terproteksi password tanpa overhead berlebih
_AUTH_CACHE_TTL_S = 120.0
_AUTH_CACHE_LOCK = threading.Lock()
_AUTH_CACHE: dict[tuple[str, str, str, str], tuple[float, dict[str, Any]]] = {}
_ACTIVE_CYCLE_CACHE: ContextVar[dict[str, Any] | None] = ContextVar("_ACTIVE_CYCLE_CACHE", default=None)


@contextmanager
def cloud_sync_cycle_cache() -> Iterator[dict[str, Any]]:
    """Cache baca-saja berlingkup satu siklus sinkronisasi (ContextVar) untuk menghindari panggilan RPC duplikat lintas stream."""
    cache: dict[str, Any] = {}
    token = _ACTIVE_CYCLE_CACHE.set(cache)
    try:
        yield cache
    finally:
        _ACTIVE_CYCLE_CACHE.reset(token)


def set_cycle_report_archive_range(date_from: str, date_to: str) -> None:
    """Memberi tahu fetch_cloud_report_archive rentang penuh agar zimmer/OOO/resplan ditarik 1x lintas potongan 10 hari."""
    cache = _ACTIVE_CYCLE_CACHE.get()
    if cache is not None:
        cache["ra_daily_range"] = (date_from, date_to)
        cache.pop("ra_daily_shared", None)


def clear_cloud_auth_cache() -> None:
    """Membersihkan cache verifikasi autentikasi operator VHP Cloud."""
    with _AUTH_CACHE_LOCK:
        _AUTH_CACHE.clear()


def _auth_cache_key(settings: Settings) -> tuple[str, str, str, str]:
    pw_hash = hashlib.sha256(settings.cloud_password.encode("utf-8")).hexdigest()
    return (
        settings.cloud_appserver_url.strip().lower(),
        settings.cloud_userinit.strip().lower(),
        settings.cloud_username.strip().lower(),
        pw_hash,
    )


class CloudDependencyError(DomainError):
    """Runtime resmi Progress OpenEdge (o4glrt.jar / JDK) belum tersedia di host."""

    status_code = 424
    code = "CloudRuntimeMissing"


class CloudUpstreamError(DomainError):
    """Kegagalan komunikasi resmi dengan VHP Cloud AppServer."""

    status_code = 502
    code = "CloudAppServerError"


def decode_vhp_usercode(usercode: str) -> tuple[str, str] | None:
    """Mendekode kolom bediener.usercode memakai skema DECODE-STRING1 e1-VHP.

    Karakter pertama menyimpan shift = ord(usercode[0]) - 71; karakter sisanya digeser
    mundur sebesar shift menjadi <4-digit-salt><password>. Mengembalikan (salt4, password)
    atau None bila format tidak valid. Nilai tidak pernah dicatat ke log.
    """
    if not usercode or len(usercode) < 5:
        return None
    shift = ord(usercode[0]) - 71
    if shift < 0 or shift > 30:
        return None
    try:
        decoded = "".join(chr(ord(ch) - shift) for ch in usercode[1:])
    except ValueError:
        return None
    if len(decoded) < 4 or not decoded[:4].isdigit():
        return None
    return decoded[:4], decoded[4:]


def verify_vhp_operator_password(usercode: str, plain_password: str) -> bool:
    """Memverifikasi password operator VHP Cloud secara waktu-konstan tanpa pernah mencatat rahasia."""
    if not plain_password:
        return False
    parsed = decode_vhp_usercode(usercode)
    if parsed is None:
        return False
    _, expected_password = parsed
    if not expected_password:
        return False
    return hmac.compare_digest(expected_password, plain_password)


def _redact_value(obj: Any) -> Any:
    if isinstance(obj, list):
        return [_redact_value(item) for item in obj]
    if isinstance(obj, dict):
        safe: dict[str, Any] = {}
        for k, v in obj.items():
            if str(k).strip().lower() in _SENSITIVE_OUTPUT_FIELDS:
                safe[k] = "***REDACTED***"
            else:
                safe[k] = _redact_value(v)
        return safe
    return obj


def _redact_sensitive_outputs(outputs: dict[str, Any]) -> dict[str, Any]:
    """Menyembunyikan seluruh kolom rahasia (usercode, mapi-password, passwort, password, pin-code) di semua temp-table."""
    return _redact_value(outputs)


def _package_root() -> Path:
    return Path(__file__).resolve().parent.parent


def _bridge_java_source() -> Path:
    return _package_root() / "java" / "OpenEdgeReadOnlyBridge.java"


def _direct_runner_java_source() -> Path:
    return _package_root() / "java" / "OpenEdgeDirectRunner.java"


def _resolve_openclient_classpath_jars(settings: Settings, use_ssl: bool = False) -> list[Path]:
    jars: list[Path] = []
    ssl_jar = settings.cloud_runtime_dir / "ssl" / "o4glrts.jar"
    if use_ssl and ssl_jar.is_file():
        jars.append(ssl_jar)
    elif settings.cloud_o4glrt_jar.is_file():
        jars.append(settings.cloud_o4glrt_jar)
    else:
        fallback = settings.cloud_runtime_dir / "o4glrt.jar"
        if fallback.is_file():
            jars.append(fallback)
    msg_jar = settings.cloud_runtime_dir / "messages.jar"
    if msg_jar.is_file():
        jars.append(msg_jar)
    return jars


def _bridge_build_dir(settings: Settings) -> Path:
    return settings.data_dir / "java-bridge-classes"


def check_cloud_tcp_reachability(host: str, port: int, timeout_ms: int = 5000) -> dict[str, Any]:
    """Pemeriksaan jangkauan TCP murni (connect + close bersih, nol paket aplikasi)."""
    t0 = time.monotonic()
    timeout_s = max(0.5, min(timeout_ms / 1000.0, 30.0))
    try:
        with socket.create_connection((host, port), timeout=timeout_s):
            latency_ms = round((time.monotonic() - t0) * 1000.0, 2)
            return {
                "reachable": True,
                "host": host,
                "port": port,
                "latency_ms": latency_ms,
                "error": None,
            }
    except OSError as exc:
        latency_ms = round((time.monotonic() - t0) * 1000.0, 2)
        return {
            "reachable": False,
            "host": host,
            "port": port,
            "latency_ms": latency_ms,
            "error": f"{type(exc).__name__}: {exc}",
        }


def _detect_java_toolchain() -> dict[str, Any]:
    java_bin = shutil.which("java")
    javac_bin = shutil.which("javac")
    version_line = ""
    if java_bin:
        try:
            proc = subprocess.run(
                [java_bin, "-version"],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            combined = (proc.stderr or proc.stdout or "").strip()
            version_line = combined.splitlines()[0] if combined else ""
        except (OSError, subprocess.SubprocessError):
            version_line = ""
    return {
        "java_available": bool(java_bin),
        "javac_available": bool(javac_bin),
        "java_bin": java_bin,
        "javac_bin": javac_bin,
        "java_version": version_line,
    }


def _discover_openedge_jars(settings: Settings) -> dict[str, Any]:
    jars: list[str] = []
    o4glrt_exists = settings.cloud_o4glrt_jar.is_file()
    if o4glrt_exists:
        jars.append(str(settings.cloud_o4glrt_jar))
    if settings.cloud_runtime_dir.is_dir():
        for fp in sorted(settings.cloud_runtime_dir.glob("*.jar")):
            s = str(fp.resolve())
            if s not in jars:
                jars.append(s)
    ssl_jar = settings.cloud_runtime_dir / "ssl" / "o4glrts.jar"
    certs_dir = settings.cloud_runtime_dir / "certs"
    certs_count = len([p for p in certs_dir.iterdir() if p.is_file()]) if certs_dir.is_dir() else 0
    ver_file = settings.cloud_runtime_dir / "openedge-version.txt"
    oe_version = ver_file.read_text(encoding="utf-8", errors="replace").strip() if ver_file.is_file() else ""
    return {
        "runtime_dir": str(settings.cloud_runtime_dir),
        "runtime_dir_exists": settings.cloud_runtime_dir.is_dir(),
        "o4glrt_jar_path": str(settings.cloud_o4glrt_jar),
        "o4glrt_jar_present": o4glrt_exists or any(Path(j).name.lower() == "o4glrt.jar" for j in jars),
        "messages_jar_present": (settings.cloud_runtime_dir / "messages.jar").is_file(),
        "ssl_jar_present": ssl_jar.is_file(),
        "certs_count": certs_count,
        "openedge_version": oe_version or None,
        "detected_jars": [Path(j).name for j in jars],
    }


def ensure_java_bridge_compiled(settings: Settings) -> Path:
    """Memastikan OpenEdgeReadOnlyBridge.java terkompilasi ke .class dengan OpenJDK lokal."""
    src = _bridge_java_source()
    if not src.is_file():
        raise CloudDependencyError(f"Berkas sumber jembatan Java tidak ditemukan: {src}")
    javac_bin = shutil.which("javac")
    if not javac_bin:
        raise CloudDependencyError("OpenJDK javac tidak ditemukan di PATH Ubuntu; pasang paket default-jdk.")

    out_dir = _bridge_build_dir(settings)
    out_dir.mkdir(parents=True, exist_ok=True)
    cls_file = out_dir / "OpenEdgeReadOnlyBridge.class"
    needs_compile = (not cls_file.is_file()) or (src.stat().st_mtime > cls_file.stat().st_mtime)
    if needs_compile:
        proc = subprocess.run(
            [javac_bin, "-encoding", "UTF-8", "-d", str(out_dir), str(src)],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if proc.returncode != 0:
            raise CloudDependencyError(
                f"Kompilasi OpenEdgeReadOnlyBridge.java gagal (exit={proc.returncode}): {(proc.stderr or proc.stdout).strip()}"
            )
    return out_dir


def ensure_direct_runner_compiled(settings: Settings, use_ssl: bool = False) -> tuple[Path, list[Path]]:
    """Memastikan OpenEdgeDirectRunner.java terkompilasi langsung terhadap o4glrt.jar (bebas refleksi/EMF)."""
    src = _direct_runner_java_source()
    if not src.is_file():
        raise CloudDependencyError(f"Berkas sumber OpenEdgeDirectRunner tidak ditemukan: {src}")
    javac_bin = shutil.which("javac")
    if not javac_bin:
        raise CloudDependencyError("OpenJDK javac tidak ditemukan di PATH Ubuntu; pasang paket default-jdk.")
    cp_jars = _resolve_openclient_classpath_jars(settings, use_ssl=use_ssl)
    if not cp_jars:
        raise CloudDependencyError(f"o4glrt.jar tidak ditemukan di {settings.cloud_runtime_dir}.")
    out_dir = _bridge_build_dir(settings)
    out_dir.mkdir(parents=True, exist_ok=True)
    cls_file = out_dir / "OpenEdgeDirectRunner.class"
    needs_compile = (not cls_file.is_file()) or (src.stat().st_mtime > cls_file.stat().st_mtime)
    if needs_compile:
        cp_str = os.pathsep.join(str(p) for p in cp_jars)
        proc = subprocess.run(
            [javac_bin, "-encoding", "UTF-8", "-cp", cp_str, "-d", str(out_dir), str(src)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
            check=False,
        )
        if proc.returncode != 0:
            raise CloudDependencyError(
                f"Kompilasi OpenEdgeDirectRunner.java gagal (exit={proc.returncode}): {(proc.stderr or proc.stdout).strip()}"
            )
    return out_dir, cp_jars


def run_java_bridge(settings: Settings, payload: dict[str, Any], timeout_s: int = 30) -> dict[str, Any]:
    """Menjalankan jembatan OpenEdge melalui stdin JSON (kredensial tidak pernah lewat argv)."""
    java_bin = shutil.which("java")
    if not java_bin:
        raise CloudDependencyError("OpenJDK java tidak ditemukan di PATH Ubuntu.")

    action = str(payload.get("action", "")).strip().lower()
    if action in ("auth-check", "call-read", "batch-read"):
        url = str(payload.get("appserver_url", "")).strip().lower()
        use_ssl = url.startswith("appserverdcs://") or bool(payload.get("ssl")) or settings.cloud_ssl
        cls_dir, cp_jars = ensure_direct_runner_compiled(settings, use_ssl=use_ssl)
        cp_arg = os.pathsep.join([str(cls_dir), *(str(j) for j in cp_jars)])
        main_class = "OpenEdgeDirectRunner"
    else:
        cls_dir = ensure_java_bridge_compiled(settings)
        cp_arg = str(cls_dir)
        main_class = "OpenEdgeReadOnlyBridge"

    raw_in = json.dumps(payload, ensure_ascii=False)
    cmd = [java_bin, "-Dfile.encoding=UTF-8"]
    raw_heap = os.environ.get("VHP_JAVA_MAX_HEAP", "").strip()
    if raw_heap and re.fullmatch(r"[1-9][0-9]{0,4}[mMgG]", raw_heap):
        cmd.append(f"-Xmx{raw_heap}")
    cmd.extend(["-cp", cp_arg, main_class])
    try:
        proc = subprocess.run(
            cmd,
            input=raw_in,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_s,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "error_code": "BRIDGE_TIMEOUT",
            "detail": f"Jembatan OpenEdge ({main_class}) melewati batas waktu {timeout_s} detik saat berkomunikasi dengan AppServer.",
        }
    stdout = (proc.stdout or "").strip()
    if stdout:
        last_line = stdout.splitlines()[-1]
        try:
            return json.loads(last_line)
        except json.JSONDecodeError:
            pass
    err_msg = (proc.stderr or stdout or f"exit code {proc.returncode}").strip()
    return {"ok": False, "error_code": "BRIDGE_PROCESS_ERROR", "detail": err_msg}


def list_cloud_readonly_procedures(
    conn: sqlite3.Connection,
    *,
    search: str = "",
    domain: str = "",
    verified_only: bool = False,
    executable_only: bool = False,
    limit: int = 200,
    offset: int = 0,
) -> dict[str, Any]:
    """Mengembalikan katalog 1:1 seluruh prosedur baca-saja read-*bl.p dari BL/vhpbl.pl."""
    cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(rea_cloud_procedures)").fetchall()}
    has_rcode_meta = "tt_columns_json" in cols and "rcode_signature_verified" in cols
    has_safety_meta = "live_execution_allowed" in cols and "safety_audit_note" in cols
    has_callers_meta = "ui_callers_json" in cols and "case_type_hints_json" in cols

    clauses: list[str] = []
    params: list[Any] = []
    if verified_only:
        clauses.append("spec_verified = 1")
    if executable_only and has_safety_meta:
        clauses.append("live_execution_allowed = 1")
    if domain.strip():
        clauses.append("LOWER(domain) LIKE ?")
        params.append(f"%{domain.strip().lower()}%")
    if search.strip():
        like = f"%{search.strip().lower()}%"
        clauses.append("(LOWER(proc_name) LIKE ? OR LOWER(domain) LIKE ? OR LOWER(db_tables_json) LIKE ? OR LOWER(temp_tables_json) LIKE ?)")
        params.extend([like, like, like, like])
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    total = int(conn.execute(f"SELECT COUNT(*) FROM rea_cloud_procedures {where}", params).fetchone()[0])
    verified_total = int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE spec_verified = 1").fetchone()[0])
    rcode_verified_total = (
        int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE rcode_signature_verified = 1").fetchone()[0])
        if has_rcode_meta
        else verified_total
    )
    live_allowed_total = (
        int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE live_execution_allowed = 1").fetchone()[0])
        if has_safety_meta
        else max(0, total - len(BLOCKED_WRITE_RISK_READ_PROCEDURES))
    )
    blocked_total = (
        int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE live_execution_allowed = 0").fetchone()[0])
        if has_safety_meta
        else len(BLOCKED_WRITE_RISK_READ_PROCEDURES)
    )
    extra_cols = ""
    if has_rcode_meta:
        extra_cols += ", tt_columns_json, rcode_signature_verified"
    if has_safety_meta:
        extra_cols += ", live_execution_allowed, safety_audit_note"
    if has_callers_meta:
        extra_cols += ", ui_callers_json, case_type_hints_json"
    rows = conn.execute(
        f"""SELECT proc_name, rcode_name, rcode_size_bytes, rcode_valid, domain,
                   db_tables_json, temp_tables_json, param_tokens_json,
                   spec_verified, sync_target, params_spec_json{extra_cols}
            FROM rea_cloud_procedures
            {where}
            ORDER BY spec_verified DESC, proc_name ASC
            LIMIT ? OFFSET ?""",
        [*params, limit, offset],
    ).fetchall()
    items = []
    for r in rows:
        pname = str(r["proc_name"])
        live_ok = (
            bool(r["live_execution_allowed"]) if has_safety_meta else True
        ) and not is_blocked_write_risk_proc(pname)
        note = (
            str(r["safety_audit_note"])
            if has_safety_meta and str(r["safety_audit_note"]).strip()
            else BLOCKED_WRITE_RISK_READ_PROCEDURES.get(
                pname.lower(),
                CASE_TYPE_SAFETY_NOTES.get(pname.lower(), ""),
            )
        )
        allowed_cts = get_allowed_case_types(pname)
        item: dict[str, Any] = {
            "proc_name": pname,
            "rcode_name": r["rcode_name"],
            "rcode_size_bytes": int(r["rcode_size_bytes"]),
            "rcode_valid": bool(r["rcode_valid"]),
            "domain": r["domain"],
            "db_tables": json.loads(r["db_tables_json"]),
            "temp_tables": json.loads(r["temp_tables_json"]),
            "param_tokens": json.loads(r["param_tokens_json"]),
            "spec_verified": bool(r["spec_verified"]),
            "rcode_signature_verified": bool(r["rcode_signature_verified"]) if has_rcode_meta else bool(r["spec_verified"]),
            "live_execution_allowed": live_ok,
            "allowed_case_types": sorted(allowed_cts) if allowed_cts is not None else None,
            "safety_audit_note": note,
            "sync_target": r["sync_target"] or None,
            "params_spec": json.loads(r["params_spec_json"]),
            "ui_callers": json.loads(r["ui_callers_json"] or "[]") if has_callers_meta else [],
            "case_type_hints": json.loads(r["case_type_hints_json"] or "{}") if has_callers_meta else CASE_TYPE_HINTS.get(pname.lower(), {}),
        }
        if has_rcode_meta:
            tt_map = json.loads(r["tt_columns_json"] or "{}")
            item["temp_table_column_counts"] = {k: len(v) for k, v in tt_map.items()}
        items.append(item)
    return {
        "items": items,
        "total": total,
        "verified_total": verified_total,
        "rcode_verified_total": rcode_verified_total,
        "live_allowed_total": live_allowed_total,
        "blocked_write_risk_total": blocked_total,
    }


def get_cloud_procedure_contract(conn: sqlite3.Connection, proc_name: str) -> dict[str, Any]:
    """Mengembalikan kontrak 1:1 lengkap (parameter, kolom temp-table, UI callers, case-type hints, audit keselamatan)."""
    cleaned = proc_name.strip().lower()
    cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(rea_cloud_procedures)").fetchall()}
    row = conn.execute(
        "SELECT * FROM rea_cloud_procedures WHERE LOWER(proc_name) = ?",
        (cleaned,),
    ).fetchone()
    if row is None:
        raise NotFoundError(f"Prosedur '{proc_name}' tidak ditemukan pada katalog REA BL/vhpbl.pl.")
    pname = str(row["proc_name"])
    live_ok = (
        bool(row["live_execution_allowed"]) if "live_execution_allowed" in cols else True
    ) and not is_blocked_write_risk_proc(pname)
    note = (
        str(row["safety_audit_note"])
        if "safety_audit_note" in cols and str(row["safety_audit_note"]).strip()
        else BLOCKED_WRITE_RISK_READ_PROCEDURES.get(
            pname.lower(),
            CASE_TYPE_SAFETY_NOTES.get(pname.lower(), ""),
        )
    )
    allowed_cts = get_allowed_case_types(pname)
    return {
        "proc_name": pname,
        "rcode_name": str(row["rcode_name"]),
        "rcode_size_bytes": int(row["rcode_size_bytes"]),
        "rcode_valid": bool(row["rcode_valid"]),
        "domain": str(row["domain"]),
        "live_execution_allowed": live_ok,
        "allowed_case_types": sorted(allowed_cts) if allowed_cts is not None else None,
        "safety_audit_note": note,
        "spec_verified": bool(row["spec_verified"]),
        "rcode_signature_verified": bool(row["rcode_signature_verified"]) if "rcode_signature_verified" in cols else True,
        "sync_target": str(row["sync_target"] or "") or None,
        "db_tables": json.loads(row["db_tables_json"] or "[]"),
        "temp_tables": json.loads(row["temp_tables_json"] or "[]"),
        "params_spec": json.loads(row["params_spec_json"] or "[]"),
        "tt_columns": json.loads(row["tt_columns_json"] or "{}") if "tt_columns_json" in cols else {},
        "ui_callers": json.loads(row["ui_callers_json"] or "[]") if "ui_callers_json" in cols else [],
        "case_type_hints": json.loads(row["case_type_hints_json"] or "{}")
        if "case_type_hints_json" in cols
        else CASE_TYPE_HINTS.get(pname.lower(), {}),
    }


def _load_allowlist(conn: sqlite3.Connection) -> set[str]:
    cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(rea_cloud_procedures)").fetchall()}
    if "live_execution_allowed" in cols:
        rows = conn.execute(
            "SELECT proc_name FROM rea_cloud_procedures WHERE live_execution_allowed = 1"
        ).fetchall()
    else:
        rows = conn.execute("SELECT proc_name FROM rea_cloud_procedures").fetchall()
    allowed = {
        str(r["proc_name"]).lower()
        for r in rows
        if is_valid_readonly_proc_name(str(r["proc_name"]))
    }
    allowed.update(EXTRA_VERIFIED_READONLY_PROCEDURES)
    return allowed


def _load_proc_contract_row(conn: sqlite3.Connection, proc_name: str) -> dict[str, Any] | None:
    cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(rea_cloud_procedures)").fetchall()}
    has_tt = "tt_columns_json" in cols
    row = conn.execute(
        f"""SELECT proc_name, params_spec_json{', tt_columns_json' if has_tt else ''}
            FROM rea_cloud_procedures
            WHERE LOWER(proc_name) = LOWER(?)""",
        (proc_name,),
    ).fetchone()
    if row is None:
        extra = EXTRA_READONLY_PROCEDURE_SPECS.get(proc_name.strip().lower())
        if extra is not None:
            return {
                "proc_name": proc_name.strip().lower(),
                "params_spec": list(extra["params"]),
                "tt_columns": {k: list(v) for k, v in extra.get("tt_columns", {}).items()},
            }
        return None
    return {
        "proc_name": str(row["proc_name"]),
        "params_spec": json.loads(row["params_spec_json"] or "[]"),
        "tt_columns": json.loads(row["tt_columns_json"] or "{}") if has_tt else {},
    }


def _load_temp_table_columns(
    conn: sqlite3.Connection,
    openedge_table: str,
    *,
    proc_name: str | None = None,
    tt_param_name: str | None = None,
) -> list[dict[str, Any]]:
    """Memuat definisi kolom temp-table secara prioritas dari r-code terkompilasi, fallback ke rea_fields."""
    if proc_name:
        contract = _load_proc_contract_row(conn, proc_name)
        if contract and contract["tt_columns"]:
            tt_map = contract["tt_columns"]
            if tt_param_name and tt_param_name in tt_map and tt_map[tt_param_name]:
                return list(tt_map[tt_param_name])
            for k, cols in tt_map.items():
                if tt_param_name and k.lower() == tt_param_name.lower() and cols:
                    return list(cols)
                if k.lower() in (openedge_table.lower(), f"t-{openedge_table.lower()}") and cols:
                    return list(cols)

    col_names = {str(r["name"]) for r in conn.execute("PRAGMA table_info(rea_fields)").fetchall()}
    has_rpos = "field_rpos" in col_names and "field_extent" in col_names
    if has_rpos:
        rows = conn.execute(
            """SELECT field_name, data_type, field_rpos, field_extent
               FROM rea_fields
               WHERE LOWER(table_name) = LOWER(?)
               ORDER BY CASE WHEN field_rpos > 0 THEN field_rpos ELSE field_order END ASC,
                        field_order ASC, id ASC""",
            (openedge_table,),
        ).fetchall()
        return [
            {
                "name": str(r["field_name"]),
                "type": str(r["data_type"]),
                "extent": int(r["field_extent"] or 0),
            }
            for r in rows
        ]
    rows = conn.execute(
        """SELECT field_name, data_type
           FROM rea_fields
           WHERE LOWER(table_name) = LOWER(?)
           ORDER BY field_order ASC, id ASC""",
        (openedge_table,),
    ).fetchall()
    return [{"name": str(r["field_name"]), "type": str(r["data_type"]), "extent": 0} for r in rows]


def _validate_readonly_call_params(proc: str, params_payload: list[dict[str, Any]]) -> None:
    """Memvalidasi batas baca-saja pada payload parameter sebelum koneksi AppServer dibuka."""
    for idx, item in enumerate(params_payload):
        if not isinstance(item, dict):
            raise ValidationError(f"Elemen parameter[{idx}] untuk {proc} harus berupa objek JSON.")
        ptype = str(item.get("type", "")).strip().upper()
        pmode = str(item.get("mode", "INPUT")).strip().upper()
        if ptype in ("TEMP-TABLE", "TABLE") and pmode != "OUTPUT":
            raise ForbiddenError(
                f"Parameter '{item.get('name', idx)}' bertipe {ptype} dengan mode {pmode} pada {proc} "
                "ditolak: hanya OUTPUT TEMP-TABLE yang diizinkan pada mode baca-saja."
            )

    allowed_cts = get_allowed_case_types(proc)
    if allowed_cts is not None:
        ct_param: dict[str, Any] | None = None
        for item in params_payload:
            pname = str(item.get("name", "")).strip().lower()
            if pname in ("case-type", "casetype", "case_type"):
                ct_param = item
                break
        if ct_param is None and params_payload:
            first = params_payload[0]
            if str(first.get("type", "")).strip().upper() in ("INTEGER", "INT", "INT64"):
                ct_param = first
        if ct_param is None:
            raise ForbiddenError(
                f"Prosedur '{proc}' wajib menyertakan parameter case-type dalam rentang baca-saja "
                f"{sorted(allowed_cts)}."
            )
        raw_val = ct_param.get("value")
        if raw_val is None or isinstance(raw_val, bool):
            raise ForbiddenError(
                f"Prosedur '{proc}' menolak case-type={raw_val!r}: hanya {sorted(allowed_cts)} yang aman baca-saja."
            )
        try:
            ct_int = int(raw_val)
        except (TypeError, ValueError) as exc:
            raise ForbiddenError(
                f"Prosedur '{proc}' menolak case-type={raw_val!r}: hanya {sorted(allowed_cts)} yang aman baca-saja."
            ) from exc
        if ct_int not in allowed_cts:
            note = CASE_TYPE_SAFETY_NOTES.get(proc.strip().lower(), "")
            raise ForbiddenError(
                f"Prosedur '{proc}' dengan case-type={ct_int} diblokir keras demi keamanan Cloud "
                f"(hanya diizinkan {sorted(allowed_cts)}). {note}".strip()
            )


def _build_params_payload(
    conn: sqlite3.Connection,
    proc: str,
    *,
    input_values: dict[str, Any] | None = None,
    custom_params: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    vals = input_values or {}
    if custom_params is not None:
        if not isinstance(custom_params, list):
            raise ValidationError("Parameter custom_params harus berupa daftar objek JSON.")
        params_payload: list[dict[str, Any]] = []
        for idx, item in enumerate(custom_params):
            if not isinstance(item, dict):
                raise ValidationError(f"Elemen custom_params[{idx}] harus berupa objek JSON.")
            p = dict(item)
            if str(p.get("type", "")).upper() in ("TEMP-TABLE", "TABLE") and not p.get("columns"):
                tbl = str(p.get("table", "")).strip()
                p["columns"] = _load_temp_table_columns(
                    conn,
                    tbl or str(p.get("name", "")),
                    proc_name=proc,
                    tt_param_name=str(p.get("name", "")),
                )
            params_payload.append(p)
        _validate_readonly_call_params(proc, params_payload)
        return params_payload

    contract = _load_proc_contract_row(conn, proc)
    spec_list: list[dict[str, Any]] = []
    if contract and contract["params_spec"]:
        spec_list = list(contract["params_spec"])
    elif proc in CORE_READ_PROCEDURE_SPECS:
        spec_list = list(CORE_READ_PROCEDURE_SPECS[proc]["params"])

    if not spec_list:
        raise ValidationError(
            f"Prosedur '{proc}' masuk allowlist baca-saja, tetapi kontrak parameternya belum termuat."
        )

    valid_input_names = {
        str(pdef["name"])
        for pdef in spec_list
        if str(pdef.get("mode", "INPUT")).upper() in ("INPUT", "INPUT-OUTPUT")
        and str(pdef.get("type", "")).upper() not in ("TEMP-TABLE", "TABLE")
    }
    unknown_keys = sorted(set(vals.keys()) - valid_input_names)
    if unknown_keys:
        raise ValidationError(
            f"Parameter input tidak dikenal untuk {proc}: {unknown_keys}. "
            f"Parameter valid menurut r-code: {sorted(valid_input_names)}."
        )

    params_payload = []
    for pdef in spec_list:
        p = dict(pdef)
        ptype = str(p.get("type", "")).upper()
        pmode = str(p.get("mode", "INPUT")).upper()
        if ptype in ("TEMP-TABLE", "TABLE"):
            tbl = str(p.get("table") or p["name"]).strip()
            p["columns"] = _load_temp_table_columns(
                conn,
                tbl,
                proc_name=proc,
                tt_param_name=str(p["name"]),
            )
        elif pmode in ("INPUT", "INPUT-OUTPUT"):
            p["value"] = vals.get(p["name"], p.get("default"))
        params_payload.append(p)
    _validate_readonly_call_params(proc, params_payload)
    return params_payload


def get_cloud_connection_status(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    probe_tcp: bool = True,
) -> dict[str, Any]:
    """Melaporkan status nyata koneksi VHP Cloud AppServer baca-saja (tanpa membocorkan password)."""
    java_info = _detect_java_toolchain()
    jar_info = _discover_openedge_jars(settings)
    allowlist_count = int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures").fetchone()[0])
    verified_count = int(
        conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE spec_verified = 1").fetchone()[0]
    )
    cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(rea_cloud_procedures)").fetchall()}
    rcode_verified_count = (
        int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE rcode_signature_verified = 1").fetchone()[0])
        if "rcode_signature_verified" in cols
        else verified_count
    )
    live_allowed_count = (
        int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE live_execution_allowed = 1").fetchone()[0])
        if "live_execution_allowed" in cols
        else max(0, allowlist_count - len(BLOCKED_WRITE_RISK_READ_PROCEDURES))
    )
    blocked_count = (
        int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE live_execution_allowed = 0").fetchone()[0])
        if "live_execution_allowed" in cols
        else len(BLOCKED_WRITE_RISK_READ_PROCEDURES)
    )
    tcp_status = (
        check_cloud_tcp_reachability(settings.cloud_host, settings.cloud_port, settings.cloud_connect_timeout_ms)
        if (probe_tcp and settings.cloud_sync_enabled)
        else {
            "reachable": None,
            "host": settings.cloud_host,
            "port": settings.cloud_port,
            "latency_ms": None,
            "error": None if settings.cloud_sync_enabled else "VHP_CLOUD_SYNC_ENABLED=false",
        }
    )

    missing_requirements: list[str] = []
    if not settings.cloud_sync_enabled:
        missing_requirements.append("Aktifkan VHP_CLOUD_SYNC_ENABLED=true di /home/user/Documents/e1-vhp/.env")
    if not java_info["java_available"] or not java_info["javac_available"]:
        missing_requirements.append("Pasang OpenJDK (java & javac) pada host Ubuntu")
    if not jar_info["o4glrt_jar_present"]:
        missing_requirements.append(
            f"Salin berkas resmi C:\\OpenEdge\\java\\o4glrt.jar (beserta JAR OpenEdge pendukung bila ada) "
            f"dari PC Windows e1-VHP ke {settings.cloud_runtime_dir}"
        )
    if not settings.cloud_credentials_configured:
        missing_requirements.append(
            "Isi kredensial akun VHP sah milik pemilik pada .env (VHP_CLOUD_USERNAME dan VHP_CLOUD_PASSWORD)"
        )

    ready_for_live_queries = (
        settings.cloud_sync_enabled
        and settings.cloud_readonly
        and java_info["java_available"]
        and java_info["javac_available"]
        and jar_info["o4glrt_jar_present"]
        and settings.cloud_credentials_configured
        and (tcp_status["reachable"] is not False)
    )

    return {
        "cloud_sync_enabled": settings.cloud_sync_enabled,
        "cloud_readonly_enforced": settings.cloud_readonly,
        "cloud_recipe_write_enabled": settings.cloud_recipe_write_enabled,
        "target": {
            "host": settings.cloud_host,
            "port": settings.cloud_port,
            "protocol": settings.cloud_protocol,
            "session_model": settings.cloud_session_model,
            "ssl": settings.cloud_ssl,
            "appserver_url": settings.cloud_appserver_url,
            "connect_timeout_ms": settings.cloud_connect_timeout_ms,
        },
        "tcp_probe": tcp_status,
        "java_toolchain": java_info,
        "openedge_runtime": jar_info,
        "credentials": {
            "userinit_configured": bool(settings.cloud_userinit),
            "username_configured": bool(settings.cloud_username),
            "password_configured": bool(settings.cloud_password.strip()),
            "credentials_ready": settings.cloud_credentials_configured,
        },
        "readonly_allowlist": {
            "total_procedures": allowlist_count,
            "live_allowed_procedures": live_allowed_count,
            "blocked_write_risk_procedures": blocked_count,
            "blocked_procedures": sorted(BLOCKED_WRITE_RISK_READ_PROCEDURES.keys()),
            "case_type_restricted_procedures": {
                k: sorted(v) for k, v in sorted(ALLOWED_CASE_TYPES_BY_PROCEDURE.items())
            },
            "verified_core_procedures": verified_count,
            "rcode_verified_procedures": rcode_verified_count,
            "policy": (
                f"STRICT_ALLOWLIST_READ_ONLY ({live_allowed_count} prosedur read-*bl.p aman baca-saja dari "
                f"{allowlist_count} katalog BL/vhpbl.pl; {blocked_count} prosedur berisiko tulis diblokir keras "
                "dan read-gl-acctbl.p dibatasi case-type 1..7 di Python & Java)"
            ),
        },
        "ready_for_live_queries": ready_for_live_queries,
        "missing_requirements": missing_requirements,
        "windows_copy_helper": str(_package_root() / "scripts" / "copy-openedge-jars-from-windows.ps1"),
        "source_safety": "Berkas Windows e1-VHP lokal tetap baca-saja dan server cloud hanya menerima prosedur read-*bl.p.",
    }


def _require_cloud_live_prerequisites(settings: Settings) -> None:
    if not settings.cloud_sync_enabled:
        raise ForbiddenError("VHP_CLOUD_SYNC_ENABLED=false di .env; aktifkan ke true untuk terhubung ke VHP Cloud.")
    if not settings.cloud_readonly:
        raise ForbiddenError("VHP_CLOUD_READONLY wajib bernilai true.")
    jar_info = _discover_openedge_jars(settings)
    if not jar_info["o4glrt_jar_present"]:
        raise CloudDependencyError(
            "Berkas resmi Progress OpenEdge Java OpenClient (o4glrt.jar) belum ditemukan di "
            f"{settings.cloud_runtime_dir}. Protokol biner OpenEdge 10.2B AppServer DirectConnect tidak boleh "
            "ditebak agar data produksi cloud aman. Salin C:\\OpenEdge\\java\\o4glrt.jar dari PC Windows e1-VHP "
            f"ke {settings.cloud_runtime_dir} lalu ulangi pengujian."
        )
    if not settings.cloud_credentials_configured:
        raise ValidationError(
            "Kredensial akun VHP pemilik belum diisi di .env (VHP_CLOUD_USERNAME dan VHP_CLOUD_PASSWORD). "
            "Autentikasi wajib menggunakan akun sah milik pemilik tanpa bypass login."
        )


def test_cloud_connection(conn: sqlite3.Connection, settings: Settings) -> dict[str, Any]:
    """Menguji koneksi baca-saja nyata ke 54.151.254.231:3101 (TCP + o4glrt + verifikasi akun & password)."""
    status = get_cloud_connection_status(conn, settings, probe_tcp=True)
    if not status["tcp_probe"]["reachable"]:
        raise CloudUpstreamError(
            f"TCP ke VHP Cloud AppServer {settings.cloud_host}:{settings.cloud_port} tidak terjangkau: "
            f"{status['tcp_probe']['error']}"
        )
    _require_cloud_live_prerequisites(settings)

    if settings.cloud_userinit:
        auth_proc = "read-bedienerbl.p"
        auth_params = _build_params_payload(
            conn,
            auth_proc,
            input_values={"userNo": 0, "user-init": settings.cloud_userinit},
        )
    else:
        auth_proc = "read-bedienerlistbl.p"
        auth_params = _build_params_payload(
            conn,
            auth_proc,
            input_values={"case-type": 3, "uname": ""},
        )
    res = run_java_bridge(
        settings,
        {
            "action": "auth-check",
            "runtime_dir": str(settings.cloud_runtime_dir),
            "o4glrt_jar": str(settings.cloud_o4glrt_jar),
            "appserver_url": settings.cloud_appserver_url,
            "session_model": settings.cloud_session_model,
            "procedure": auth_proc,
            "params": auth_params,
        },
        timeout_s=max(10, settings.cloud_connect_timeout_ms // 1000 + 10),
    )
    if not res.get("ok"):
        raise CloudUpstreamError(
            f"Handshake/autentikasi OpenEdge gagal ({res.get('error_code')}): {res.get('detail')}"
        )

    rows = res.get("outputs", {}).get("t-bediener") or []
    want_init = settings.cloud_userinit.strip().lower()
    want_user = settings.cloud_username.strip().lower()
    exact_matches: list[dict[str, Any]] = []
    prefix_matches: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        r_init = str(row.get("userinit", "")).strip().lower()
        r_name = str(row.get("username", "")).strip().lower()
        if int(row.get("flag") or 0) != 0:
            continue
        if want_init and want_user:
            if r_init == want_init and (r_name == want_user or r_name.startswith(want_user)):
                exact_matches.append(row)
        elif want_init:
            if r_init == want_init:
                exact_matches.append(row)
        elif want_user:
            if r_name == want_user or r_init == want_user:
                exact_matches.append(row)
            elif len(want_user) >= 3 and r_name.startswith(want_user):
                prefix_matches.append(row)

    candidates = exact_matches if exact_matches else (prefix_matches if len(prefix_matches) == 1 else [])
    if not candidates:
        raise ForbiddenError(
            "Akun operator VHP pemilik tidak ditemukan atau ambigu pada tabel bediener VHP Cloud; "
            "periksa VHP_CLOUD_USERINIT/VHP_CLOUD_USERNAME di .env."
        )

    verified_row: dict[str, Any] | None = None
    for cand in candidates:
        if verify_vhp_operator_password(str(cand.get("usercode") or ""), settings.cloud_password):
            verified_row = cand
            break
    if verified_row is None:
        raise ForbiddenError(
            "Password operator VHP Cloud (VHP_CLOUD_PASSWORD) tidak cocok dengan akun bediener aktif di AppServer."
        )

    matched_operator = {
        "userinit": verified_row.get("userinit"),
        "username": verified_row.get("username"),
        "user_group": verified_row.get("user-group"),
        "flag": verified_row.get("flag"),
        "password_verified": True,
    }

    result = {
        "connected": True,
        "readonly_enforced": True,
        "tcp_probe": status["tcp_probe"],
        "appserver_url": settings.cloud_appserver_url,
        "operator_verified": matched_operator,
        "checked_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }
    cache_key = _auth_cache_key(settings)
    with _AUTH_CACHE_LOCK:
        _AUTH_CACHE[cache_key] = (time.monotonic() + _AUTH_CACHE_TTL_S, result)
    return result


def _ensure_cloud_operator_verified(conn: sqlite3.Connection, settings: Settings) -> dict[str, Any]:
    """Memastikan kredensial operator VHP Cloud sudah diverifikasi nyata terhadap bediener.usercode."""
    cache_key = _auth_cache_key(settings)
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    if cycle_cache is not None:
        cycle_ops = cycle_cache.get("operator_verified")
        if isinstance(cycle_ops, dict) and cache_key in cycle_ops:
            return cycle_ops[cache_key]
    now_mono = time.monotonic()
    with _AUTH_CACHE_LOCK:
        cached = _AUTH_CACHE.get(cache_key)
        if cached is not None and cached[0] > now_mono:
            if cycle_cache is not None:
                cycle_cache.setdefault("operator_verified", {})[cache_key] = cached[1]
            return cached[1]
    verified = test_cloud_connection(conn, settings)
    if cycle_cache is not None:
        cycle_cache.setdefault("operator_verified", {})[cache_key] = verified
    return verified


def call_cloud_readonly_procedure(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    procedure: str,
    input_values: dict[str, Any] | None = None,
    custom_params: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Menjalankan satu prosedur baca-saja (read-*bl.p) terverifikasi ke VHP Cloud AppServer."""
    proc = procedure.strip().lower()
    if is_blocked_write_risk_proc(proc):
        raise ForbiddenError(
            f"Prosedur '{procedure}' diblokir keras demi keamanan data Cloud: {BLOCKED_WRITE_RISK_READ_PROCEDURES[proc]}"
        )
    if not is_valid_readonly_proc_name(proc):
        raise ForbiddenError(
            f"Prosedur '{procedure}' ditolak: hanya prosedur baca-saja berpola read-*bl.p yang diizinkan."
        )
    allowlist = _load_allowlist(conn)
    if allowlist and proc not in allowlist:
        raise ForbiddenError(
            f"Prosedur '{proc}' tidak ditemukan di allowlist baca-saja BL/vhpbl.pl ({len(allowlist)} prosedur)."
        )

    params_payload = _build_params_payload(
        conn,
        proc,
        input_values=input_values,
        custom_params=custom_params,
    )
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    res = run_java_bridge(
        settings,
        {
            "action": "call-read",
            "runtime_dir": str(settings.cloud_runtime_dir),
            "o4glrt_jar": str(settings.cloud_o4glrt_jar),
            "appserver_url": settings.cloud_appserver_url,
            "session_model": settings.cloud_session_model,
            "procedure": proc,
            "params": params_payload,
        },
        timeout_s=max(15, settings.cloud_connect_timeout_ms // 1000 + 20),
    )
    if not res.get("ok"):
        code = str(res.get("error_code", "CLOUD_ERROR"))
        if code == "FORBIDDEN_PROCEDURE":
            raise ForbiddenError(str(res.get("detail")))
        if code in ("RUNTIME_JAR_MISSING", "OPENCLIENT_CLASS_MISSING"):
            raise CloudDependencyError(str(res.get("detail")))
        raise CloudUpstreamError(f"Pemanggilan {proc} gagal ({code}): {res.get('detail')}")

    return {
        "procedure": proc,
        "readonly_enforced": True,
        "appserver_url": settings.cloud_appserver_url,
        "outputs": _redact_sensitive_outputs(res.get("outputs", {})),
        "executed_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def _call_cloud_readonly_batch(
    conn: sqlite3.Connection,
    settings: Settings,
    calls_spec: list[tuple[str, str, dict[str, Any]]],
    *,
    timeout_s: int | None = None,
    chunk_size: int = 200,
    row_filters: dict[str, dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    """Menjalankan sekumpulan panggilan read-*bl.p secara terpotong aman dalam sesi OpenAppObject (ketat allowlist)."""
    if not calls_spec:
        return {}
    allowlist = _load_allowlist(conn)
    payload_calls: list[dict[str, Any]] = []
    filters_by_id = row_filters or {}
    for cid, proc_name, vals in calls_spec:
        proc = proc_name.strip().lower()
        if is_blocked_write_risk_proc(proc):
            raise ForbiddenError(
                f"Prosedur '{proc_name}' diblokir keras pada batch baca-saja: {BLOCKED_WRITE_RISK_READ_PROCEDURES[proc]}"
            )
        if not is_valid_readonly_proc_name(proc):
            raise ForbiddenError(f"Prosedur '{proc_name}' ditolak pada batch baca-saja.")
        if allowlist and proc not in allowlist:
            raise ForbiddenError(f"Prosedur '{proc}' tidak ditemukan di allowlist baca-saja BL/vhpbl.pl.")
        call_entry: dict[str, Any] = {
            "id": cid,
            "procedure": proc,
            "params": _build_params_payload(conn, proc, input_values=vals),
        }
        if cid in filters_by_id and isinstance(filters_by_id[cid], dict):
            call_entry["row_filter"] = filters_by_id[cid]
        payload_calls.append(call_entry)

    step = max(1, chunk_size)
    by_id: dict[str, dict[str, Any]] = {}
    for idx in range(0, len(payload_calls), step):
        chunk = payload_calls[idx : idx + step]
        # Timeout dinamis per potongan: aman bahkan saat latensi WAN ke AWS Singapore melonjak (>350 ms/RTT)
        eff_timeout = timeout_s if timeout_s is not None else max(90, len(chunk) * 3 + 45)
        res = run_java_bridge(
            settings,
            {
                "action": "batch-read",
                "runtime_dir": str(settings.cloud_runtime_dir),
                "o4glrt_jar": str(settings.cloud_o4glrt_jar),
                "appserver_url": settings.cloud_appserver_url,
                "session_model": settings.cloud_session_model,
                "calls": chunk,
            },
            timeout_s=eff_timeout,
        )
        if not res.get("ok"):
            code = str(res.get("error_code", "CLOUD_BATCH_ERROR"))
            if code == "FORBIDDEN_PROCEDURE":
                raise ForbiddenError(str(res.get("detail")))
            if code in ("RUNTIME_JAR_MISSING", "OPENCLIENT_CLASS_MISSING"):
                raise CloudDependencyError(str(res.get("detail")))
            raise CloudUpstreamError(f"Batch baca-saja gagal ({code}): {res.get('detail')}")

        for item in res.get("results", []):
            if not item.get("ok"):
                raise CloudUpstreamError(
                    f"Panggilan batch {item.get('id')} ({item.get('procedure')}) gagal "
                    f"({item.get('error_code')}): {item.get('detail')}"
                )
            by_id[str(item["id"])] = item.get("outputs", {})
    return by_id


def call_cloud_readonly_batch_public(
    conn: sqlite3.Connection,
    settings: Settings,
    calls: list[dict[str, Any]],
) -> dict[str, Any]:
    """Menjalankan hingga 40 panggilan read-*bl.p dalam satu sesi terautentikasi (dengan redaksi rahasia)."""
    if not calls:
        raise ValidationError("Daftar panggilan 'calls' tidak boleh kosong.")
    if len(calls) > 40:
        raise ValidationError("Maksimal 40 panggilan per batch baca-saja agar beban AppServer Cloud tetap ringan.")
    allowlist = _load_allowlist(conn)
    specs: list[tuple[str, str, dict[str, Any]]] = []
    for idx, entry in enumerate(calls):
        if not isinstance(entry, dict):
            raise ValidationError(f"Elemen calls[{idx}] harus berupa objek JSON.")
        proc = str(entry.get("procedure") or "").strip().lower()
        if not proc:
            raise ValidationError(f"Elemen calls[{idx}] wajib memiliki 'procedure'.")
        if is_blocked_write_risk_proc(proc):
            raise ForbiddenError(
                f"Prosedur '{proc}' diblokir keras pada batch baca-saja: {BLOCKED_WRITE_RISK_READ_PROCEDURES[proc]}"
            )
        if not is_valid_readonly_proc_name(proc):
            raise ForbiddenError(f"Prosedur '{proc}' ditolak pada batch baca-saja.")
        if allowlist and proc not in allowlist:
            raise ForbiddenError(f"Prosedur '{proc}' tidak ditemukan di allowlist baca-saja BL/vhpbl.pl.")
        inputs = entry.get("inputs") or {}
        if not isinstance(inputs, dict):
            raise ValidationError(f"Elemen calls[{idx}].inputs harus berupa objek JSON.")
        # Validasi kontrak parameter & pembatasan case-type sebelum memeriksa prasyarat jaringan/kredensial
        _build_params_payload(conn, proc, input_values=inputs)
        cid = str(entry.get("id") or f"call_{idx + 1}")
        specs.append((cid, proc, inputs))
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)
    raw_by_id = _call_cloud_readonly_batch(conn, settings, specs, chunk_size=40)
    return {
        "readonly_enforced": True,
        "appserver_url": settings.cloud_appserver_url,
        "count": len(specs),
        "results": {cid: _redact_sensitive_outputs(outputs) for cid, outputs in raw_by_id.items()},
        "executed_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def _format_segment_code(seg_int: int) -> str:
    return f"{seg_int:02d}" if 0 <= seg_int < 100 else str(seg_int)


def _infer_dept_category(dept_no: int, dept_name: str) -> str:
    low = dept_name.lower()
    if dept_no == 0 or "front office" in low:
        return "Rooms"
    if "spa" in low:
        return "Spa"
    if any(k in low for k in ("bistro", "room service", "bar", "grill", "banquet", "rest")):
        return "F&B"
    return "Other"


def _infer_segment_group(seg_code: int, name: str) -> str:
    low = name.lower()
    if seg_code >= 90 or any(k in low for k in ("house", "comp", "vip", "black")):
        return "SPECIAL"
    if any(k in low for k in ("corp", "gov", "embassy")):
        return "CORPORATE"
    if any(k in low for k in ("ta", "ota", "online", "travel", "wholesaler", "group", "mice")):
        return "WHOLESALE_OTA"
    return "INDIVIDUAL"


def _normalize_guest_full_name(g: dict[str, Any]) -> str:
    vor = str(g.get("vorname1") or "").strip()
    nam = str(g.get("name") or "").strip()
    anr = str(g.get("anrede1") or "").strip()
    parts = [p for p in (anr, vor, nam) if p]
    return " ".join(parts) or f"Guest #{g.get('gastnr', 0)}"


def _backup_sqlite_atomic(conn: sqlite3.Connection, backup_path: Path) -> None:
    """Membuat salinan cadangan SQLite konsisten-WAL sebelum sinkronisasi."""
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_bak = backup_path.with_suffix(".bak.tmp")
    bak_conn = sqlite3.connect(str(tmp_bak))
    try:
        conn.backup(bak_conn)
    finally:
        bak_conn.close()
    tmp_bak.replace(backup_path)


_NUM_RE = re.compile(r"-?\d{1,3}(?:,\d{3})*(?:\.\d+)?")
_RF85_ART_RE = re.compile(
    r"^\s*(\d+)\s+(.+?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*$"
)
_RF85_DEPT_RE = re.compile(r"^\s*(\d{1,3})\s+([A-Za-z][^0-9]*?)\s*$")
_RF93_LINE_RE = re.compile(
    r"^(.*?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s+"
    r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s*$"
)
_RF10_DEPT_RE = re.compile(r"^\s*(\d{1,3})\s+(.+?)\s*$")
_TIME_TOKEN_RE = re.compile(r"\b\d{2}:\d{2}\b")
_MONEY_TOKEN_RE = re.compile(r"-?\d[\d,]*\.\d{2}\b")
_RF10_ROW_RE = re.compile(
    r"^(?P<rm>.{0,5}?)\s+(?P<tbl>\d+)\s+(?P<bill>[\d,]+)\s+(?P<art>\d+)\s+(?P<qty>-?\d+)\s+"
    r"(?P<desc>.+?)\s+(?P<bal>-?[\d,]+\.\d{2})\s+(?P<tm>\d{2}:\d{2})\s+(?P<op>\S+)\s*$"
)
_RF11_ROW_RE = re.compile(
    r"^(?P<rm>.{0,5}?)\s+(?P<tbl>\d+)\s+(?P<bill>[\d,]+)\s+(?P<art>\d+)\s+(?P<qty>-?\d+)\s+"
    r"(?P<desc>.+?)\s+(?P<bal>-?[\d,]+\.\d{2})(?:\s+(?P<reason>.*?))?\s+(?P<tm>\d{2}:\d{2})\s+(?P<op>\S+)\s*$"
)
_RF50_ROW_RE = re.compile(
    r"^(?P<rm>.{0,5}?)\s+(?P<bill>[\d,]+)\s+(?P<art>\d+)\s+(?P<qty>-?\d+)\s+"
    r"(?P<desc>.+?)\s+(?P<bal>-?[\d,]+\.\d{2})\s+(?P<tm>\d{2}:\d{2})\s+(?P<op>\S+)\s*$"
)
_RF52_ROW_RE = re.compile(
    r"^(?P<rm>.{0,5}?)\s+(?P<bill>[\d,]+)\s+(?P<art>\d+)\s+(?P<qty>-?\d+)\s+"
    r"(?P<desc>.+?)\s+(?P<bal>-?[\d,]+\.\d{2})(?:\s+(?P<reason>.*?))?\s+(?P<tm>\d{2}:\d{2})\s+(?P<op>\S+)\s*$"
)
_RF65_ROW_RE = re.compile(
    r"^\s*(?P<qty>-?\d+)\s+(?P<art>\d+)\s+(?P<desc>.+?)\s+"
    r"(?P<price>-?[\d,]+\.\d{2})\s+"
    r"(?P<dnet>-?[\d,]+\.\d{2})\s+(?P<dpct>-?[\d.]+)\s+"
    r"(?P<dgros>-?[\d,]+\.\d{2})\s+(?P<dgpct>-?[\d.]+)\s+"
    r"(?P<mnet>-?[\d,]+\.\d{2})\s+(?P<mpct>-?[\d.]+)\s+"
    r"(?P<mgros>-?[\d,]+\.\d{2})\s+(?P<mgpct>-?[\d.]+)\s*$"
)


def _sort_nitehist_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Mengurutkan baris NiteHist menurut line-nr agar baris OpenEdge yang tak terurut secara fisik tidak terlewat."""
    if not rows or not any("line-nr" in r for r in rows):
        return list(rows)
    return sorted(
        rows,
        key=lambda item: int(item.get("line-nr") if item.get("line-nr") is not None else 0),
    )


def _parse_num(raw: str) -> float:
    return float(raw.replace(",", "").strip())


def _match_nitehist_dept_header(line: str, dept_map: dict[int, str]) -> tuple[int, str] | None:
    """Mencocokkan baris header departemen NiteHist (rf=10/50/65) tanpa salah tangkap baris transaksi rusak."""
    m_dept = _RF10_DEPT_RE.match(line)
    if not m_dept:
        return None
    dept_no = int(m_dept.group(1))
    raw_name = m_dept.group(2).strip()
    if len(raw_name) < 3 or not raw_name[0].isalpha():
        return None
    if _MONEY_TOKEN_RE.search(raw_name) or _TIME_TOKEN_RE.search(raw_name):
        return None
    if dept_no in dept_map:
        return dept_no, dept_map[dept_no]
    if len(re.findall(r"\b\d+\b", raw_name)) >= 2:
        return None
    return dept_no, raw_name


def _parse_nitehist_rf10(
    rows: list[dict[str, Any]],
    tx_date: str,
    dept_name_by_no: dict[int, str] | None = None,
) -> dict[str, Any]:
    """Mem-parsing Restaurant Transaction Journal resmi Cloud (NiteHist rf=10)."""
    ordered = _sort_nitehist_rows(rows)
    in_body = False
    cur_dept_no = 0
    cur_dept = ""
    items: list[dict[str, Any]] = []
    unmatched: list[str] = []
    dept_map = dept_name_by_no or {}

    for entry in ordered:
        line = str(entry.get("line") or "")
        stripped = line.strip()
        if stripped == "##end-header":
            in_body = True
            continue
        if stripped == "##end-of-file":
            break
        if (
            not in_body
            or not stripped
            or stripped.startswith(("---", "___", "RmNo"))
            or "T O T A L" in stripped
            or "GRAND TOTAL" in stripped
        ):
            continue

        m_row = _RF10_ROW_RE.match(line)
        if m_row:
            items.append(
                {
                    "tx_date": tx_date,
                    "dept_no": cur_dept_no,
                    "department": cur_dept or f"Dept {cur_dept_no}",
                    "room_no": m_row.group("rm").strip(),
                    "table_no": m_row.group("tbl").strip(),
                    "bill_no": m_row.group("bill").replace(",", "").strip(),
                    "art_no": m_row.group("art").strip(),
                    "qty": int(m_row.group("qty")),
                    "description": m_row.group("desc").strip(),
                    "amount": round(_parse_num(m_row.group("bal")), 2),
                    "tx_time": m_row.group("tm").strip(),
                    "operator_id": m_row.group("op").strip(),
                }
            )
            continue

        dept_hdr = _match_nitehist_dept_header(line, dept_map)
        if dept_hdr is not None:
            cur_dept_no, cur_dept = dept_hdr
            continue

        unmatched.append(stripped)

    return {
        "tx_date": tx_date,
        "items": items,
        "count": len(items),
        "unmatched_count": len(unmatched),
        "unmatched_samples": unmatched[:10],
    }


def _parse_nitehist_rf50(
    rows: list[dict[str, Any]],
    tx_date: str,
    dept_name_by_no: dict[int, str] | None = None,
) -> dict[str, Any]:
    """Mem-parsing Front-office Transaction Journal resmi Cloud (NiteHist rf=50)."""
    ordered = _sort_nitehist_rows(rows)
    in_body = False
    cur_dept_no = 0
    cur_dept = "Front Office"
    items: list[dict[str, Any]] = []
    unmatched: list[str] = []
    dept_map = dept_name_by_no or {}

    for entry in ordered:
        line = str(entry.get("line") or "")
        stripped = line.strip()
        if stripped == "##end-header":
            in_body = True
            continue
        if stripped == "##end-of-file":
            break
        if (
            not in_body
            or not stripped
            or stripped.startswith(("---", "___", "RmNo"))
            or "T O T A L" in stripped
            or "GRAND TOTAL" in stripped
        ):
            continue

        m_row = _RF50_ROW_RE.match(line)
        if m_row:
            items.append(
                {
                    "tx_date": tx_date,
                    "dept_no": cur_dept_no,
                    "department": cur_dept,
                    "room_no": m_row.group("rm").strip(),
                    "bill_no": m_row.group("bill").replace(",", "").strip(),
                    "art_no": m_row.group("art").strip(),
                    "qty": int(m_row.group("qty")),
                    "description": m_row.group("desc").strip(),
                    "amount": round(_parse_num(m_row.group("bal")), 2),
                    "tx_time": m_row.group("tm").strip(),
                    "operator_id": m_row.group("op").strip(),
                }
            )
            continue

        dept_hdr = _match_nitehist_dept_header(line, dept_map)
        if dept_hdr is not None:
            cur_dept_no, cur_dept = dept_hdr
            continue

        unmatched.append(stripped)

    return {
        "tx_date": tx_date,
        "items": items,
        "count": len(items),
        "unmatched_count": len(unmatched),
        "unmatched_samples": unmatched[:10],
    }


def _parse_nitehist_rf11(
    rows: list[dict[str, Any]],
    tx_date: str,
    dept_name_by_no: dict[int, str] | None = None,
) -> dict[str, Any]:
    """Mem-parsing Restaurant Cancellation Journal resmi Cloud (NiteHist rf=11) untuk rekonsiliasi 1:1 POS."""
    ordered = _sort_nitehist_rows(rows)
    in_body = False
    cur_dept_no = 0
    cur_dept = ""
    items: list[dict[str, Any]] = []
    unmatched: list[str] = []
    dept_map = dept_name_by_no or {}

    for entry in ordered:
        line = str(entry.get("line") or "")
        stripped = line.strip()
        if stripped == "##end-header":
            in_body = True
            continue
        if stripped == "##end-of-file":
            break
        if (
            not in_body
            or not stripped
            or stripped.startswith(("---", "___", "RmNo"))
            or (stripped.startswith("*****") and stripped.endswith("*****") and "no " in stripped.lower())
            or "T O T A L" in stripped
            or "GRAND TOTAL" in stripped
        ):
            continue

        m_row = _RF11_ROW_RE.match(line)
        if m_row:
            items.append(
                {
                    "tx_date": tx_date,
                    "dept_no": cur_dept_no,
                    "department": cur_dept or f"Dept {cur_dept_no}",
                    "room_no": m_row.group("rm").strip(),
                    "table_no": m_row.group("tbl").strip(),
                    "bill_no": m_row.group("bill").replace(",", "").strip(),
                    "art_no": m_row.group("art").strip(),
                    "qty": int(m_row.group("qty")),
                    "description": m_row.group("desc").strip(),
                    "amount": round(_parse_num(m_row.group("bal")), 2),
                    "tx_time": m_row.group("tm").strip(),
                    "operator_id": m_row.group("op").strip(),
                }
            )
            continue

        dept_hdr = _match_nitehist_dept_header(line, dept_map)
        if dept_hdr is not None:
            cur_dept_no, cur_dept = dept_hdr
            continue

        unmatched.append(stripped)

    return {
        "tx_date": tx_date,
        "items": items,
        "count": len(items),
        "unmatched_count": len(unmatched),
        "unmatched_samples": unmatched[:10],
    }


def _parse_nitehist_rf52(
    rows: list[dict[str, Any]],
    tx_date: str,
    dept_name_by_no: dict[int, str] | None = None,
) -> dict[str, Any]:
    """Mem-parsing Front-office Transaction Cancel Journal resmi Cloud (NiteHist rf=52) untuk rekonsiliasi 1:1 F/O."""
    ordered = _sort_nitehist_rows(rows)
    in_body = False
    cur_dept_no = 0
    cur_dept = "Front Office"
    items: list[dict[str, Any]] = []
    unmatched: list[str] = []
    dept_map = dept_name_by_no or {}

    for entry in ordered:
        line = str(entry.get("line") or "")
        stripped = line.strip()
        if stripped == "##end-header":
            in_body = True
            continue
        if stripped == "##end-of-file":
            break
        if (
            not in_body
            or not stripped
            or stripped.startswith(("---", "___", "RmNo"))
            or (stripped.startswith("*****") and stripped.endswith("*****") and "no " in stripped.lower())
            or "T O T A L" in stripped
            or "GRAND TOTAL" in stripped
        ):
            continue

        m_row = _RF52_ROW_RE.match(line)
        if m_row:
            items.append(
                {
                    "tx_date": tx_date,
                    "dept_no": cur_dept_no,
                    "department": cur_dept,
                    "room_no": m_row.group("rm").strip(),
                    "bill_no": m_row.group("bill").replace(",", "").strip(),
                    "art_no": m_row.group("art").strip(),
                    "qty": int(m_row.group("qty")),
                    "description": m_row.group("desc").strip(),
                    "amount": round(_parse_num(m_row.group("bal")), 2),
                    "tx_time": m_row.group("tm").strip(),
                    "operator_id": m_row.group("op").strip(),
                }
            )
            continue

        dept_hdr = _match_nitehist_dept_header(line, dept_map)
        if dept_hdr is not None:
            cur_dept_no, cur_dept = dept_hdr
            continue

        unmatched.append(stripped)

    return {
        "tx_date": tx_date,
        "items": items,
        "count": len(items),
        "unmatched_count": len(unmatched),
        "unmatched_samples": unmatched[:10],
    }


def _parse_nitehist_rf65(
    rows: list[dict[str, Any]],
    dept_name_by_no: dict[int, str] | None = None,
) -> dict[str, Any]:
    """Mem-parsing Restaurants Turnover Report by department (NiteHist rf=65) untuk katalog artikel POS 1:1."""
    ordered = _sort_nitehist_rows(rows)
    in_body = False
    cur_dept_no = 0
    cur_dept = ""
    items: list[dict[str, Any]] = []
    unmatched: list[str] = []
    dept_map = dept_name_by_no or {}

    for entry in ordered:
        line = str(entry.get("line") or "")
        stripped = line.strip()
        if stripped == "##end-header":
            in_body = True
            continue
        if stripped == "##end-of-file":
            break
        if (
            not in_body
            or not stripped
            or stripped.startswith(("---", "___"))
            or "DAY NET" in stripped
            or "T O T A L" in stripped
            or "GRAND TOTAL" in stripped
        ):
            continue

        m_row = _RF65_ROW_RE.match(line)
        if m_row:
            items.append(
                {
                    "dept_no": cur_dept_no,
                    "department": cur_dept or f"Dept {cur_dept_no}",
                    "art_no": int(m_row.group("art")),
                    "description": m_row.group("desc").strip(),
                    "unit_price": round(_parse_num(m_row.group("price")), 2),
                    "day_qty": int(m_row.group("qty")),
                    "day_net": round(_parse_num(m_row.group("dnet")), 2),
                    "day_gross": round(_parse_num(m_row.group("dgros")), 2),
                    "month_net": round(_parse_num(m_row.group("mnet")), 2),
                    "month_gross": round(_parse_num(m_row.group("mgros")), 2),
                }
            )
            continue

        dept_hdr = _match_nitehist_dept_header(line, dept_map)
        if dept_hdr is not None:
            cur_dept_no, cur_dept = dept_hdr
            continue

        unmatched.append(stripped)

    return {
        "items": items,
        "count": len(items),
        "unmatched_count": len(unmatched),
        "unmatched_samples": unmatched[:10],
    }


def _parse_rcv_to_gl_lines(
    j_headers: list[dict[str, Any]],
    lines_by_jnr: dict[tuple[str, int], list[dict[str, Any]]] | dict[int, list[dict[str, Any]]],
    inv_by_desc: dict[str, dict[str, Any]],
    sup_by_liefnr: dict[int, str],
    gl_acct_by_code: dict[str, str],
) -> dict[str, Any]:
    """Mengurai baris RCV To GL (jtype=6) dari read-gl-journal1bl.p menjadi data receiving terrekonsiliasi."""
    items: list[dict[str, Any]] = []
    extra_articles: dict[str, tuple[str, str, str, float]] = {}
    total_debit = 0.0
    total_credit = 0.0
    matched_inventory = 0
    matched_fixed_asset = 0
    fallback_gl_articles = 0

    for h in sorted(j_headers, key=lambda x: (str(x.get("datum") or ""), int(x.get("jnr") or 0))):
        jnr = int(h.get("jnr") or 0)
        datum = str(h.get("datum") or "")
        hdr_lines = lines_by_jnr.get((datum, jnr))
        if hdr_lines is None:
            hdr_lines = lines_by_jnr.get(jnr, [])
        for ln in hdr_lines:
            deb = round(float(ln.get("debit") or 0.0), 2)
            crd = round(float(ln.get("credit") or 0.0), 2)
            total_debit += deb
            total_credit += crd
            if deb <= 0.0:
                continue

            acct = str(ln.get("fibukonto") or "").strip()
            op_id = str(ln.get("userinit") or "GL").strip() or "GL"
            bem = str(ln.get("bemerk") or "")
            head, tail = bem.split(";&&", 1) if ";&&" in bem else (bem, "")
            parts = tail.split(";")
            kind = parts[0].strip() if parts else ""

            if kind == "9":
                asset_id = parts[1].strip() if len(parts) > 1 else ""
                doc_no = parts[2].strip() if len(parts) > 2 else f"GL-{jnr}"
                deliv = parts[3].strip() if len(parts) > 3 else ""
                supplier_name = head.split(" - ", 1)[1].strip() if " - " in head else "FIXED ASSET"
                art_no = f"FA-{acct}" if acct else f"FA-{asset_id or jnr}"
                acct_name = gl_acct_by_code.get(acct, f"Fixed Asset {acct}")
                desc = f"{acct_name} (Asset #{asset_id})" if asset_id else acct_name
                extra_articles.setdefault(art_no, (acct_name, "UNIT", "FIXED ASSET", deb))
                matched_fixed_asset += 1
                items.append(
                    {
                        "receive_date": datum,
                        "store_no": "FA",
                        "art_no": art_no,
                        "description": desc,
                        "unit": "UNIT",
                        "unit_price": deb,
                        "qty": 1.0,
                        "value": deb,
                        "doc_no": doc_no,
                        "delivery_note": deliv,
                        "operator_id": op_id,
                        "supplier_name": supplier_name,
                        "main_group": "FIXED ASSET",
                        "gl_account": acct,
                        "gl_jnr": jnr,
                        "rcv_kind": "FIXED_ASSET",
                    }
                )
                continue

            store_no = parts[1].strip() if len(parts) > 1 else "01"
            lief_nr_raw = parts[2].strip() if len(parts) > 2 else ""
            lief_nr = int(lief_nr_raw) if lief_nr_raw.isdigit() else 0
            doc_no = parts[3].strip() if len(parts) > 3 else f"GL-{jnr}"
            deliv = parts[4].strip() if len(parts) > 4 else ""

            head_parts = head.split(";", 1)
            desc_part = head_parts[0].strip()
            raw_sup = head_parts[1].strip() if len(head_parts) > 1 else ""
            supplier_name = sup_by_liefnr.get(lief_nr) or raw_sup or f"SUPPLIER #{lief_nr}"

            desc_clean = desc_part
            for pref in (deliv, doc_no):
                if pref and desc_clean.startswith(pref):
                    desc_clean = desc_clean[len(pref) :].strip()
                    break

            matched_art = inv_by_desc.get(desc_clean.lower())
            if matched_art is not None:
                matched_inventory += 1
                art_no = str(matched_art["art_no"])
                unit = str(matched_art["unit"] or "PCS")
                mgrp = str(matched_art["main_group"] or "INVENTORY")
                desc_final = str(matched_art["description"] or desc_clean)
            else:
                fallback_gl_articles += 1
                art_no = f"GL-{acct or '0000'}"
                acct_name = gl_acct_by_code.get(acct, f"GL Account {acct}")
                unit = "LOT"
                mgrp = "GL RECEIVING"
                desc_final = desc_clean or acct_name
                extra_articles.setdefault(art_no, (acct_name, unit, mgrp, deb))

            items.append(
                {
                    "receive_date": datum,
                    "store_no": store_no,
                    "art_no": art_no,
                    "description": desc_final,
                    "unit": unit,
                    "unit_price": deb,
                    "qty": 1.0,
                    "value": deb,
                    "doc_no": doc_no,
                    "delivery_note": deliv,
                    "operator_id": op_id,
                    "supplier_name": supplier_name,
                    "main_group": mgrp,
                    "gl_account": acct,
                    "gl_jnr": jnr,
                    "rcv_kind": "INVENTORY",
                }
            )

    total_debit = round(total_debit, 2)
    total_credit = round(total_credit, 2)
    return {
        "items": items,
        "extra_articles": extra_articles,
        "journal_count": len(j_headers),
        "line_count": len(items),
        "matched_inventory": matched_inventory,
        "matched_fixed_asset": matched_fixed_asset,
        "fallback_gl_articles": fallback_gl_articles,
        "total_debit": total_debit,
        "total_credit": total_credit,
        "reconciled": abs(total_debit - total_credit) < 0.05,
    }


def _parse_stock_inlist_lines(
    rows: list[dict[str, Any]],
    inv_by_artnr: dict[int, dict[str, Any]],
    *,
    date_from: str | None = None,
    date_to: str | None = None,
) -> dict[str, Any]:
    """Mengurai baris penerimaan barang langsung dari stock-inlistbl.p (l-op + l-ophis, 100% baca-saja).

    Mengabaikan baris ringkasan (`iMark != 0` / `T O T A L`) dan mutasi antar-gudang (`sNote == 'Transfer'`).
    Gagal cepat (Zero Fallback) bila `sAmount` disamarkan/kosong pada baris berkuantitas (izin show-price tidak aktif).
    """
    items: list[dict[str, Any]] = []
    skipped_transfers = 0
    total_value = 0.0
    d_from = date_from.strip() if date_from else None
    d_to = date_to.strip() if date_to else None

    for row in rows:
        if int(row.get("iMark") or 0) != 0:
            continue
        desc_raw = str(row.get("sDesc") or "").strip()
        if not desc_raw or desc_raw.upper() == "T O T A L":
            continue
        raw_date = str(row.get("dDate") or "").strip()[:10]
        if not raw_date:
            continue
        if d_from and raw_date < d_from:
            continue
        if d_to and raw_date > d_to:
            continue

        note_raw = str(row.get("sNote") or "").strip()
        if note_raw.lower() == "transfer":
            skipped_transfers += 1
            continue

        artnr = int(row.get("iArticle") or 0)
        if artnr <= 0:
            continue

        qty = float(row.get("dQuantity") or 0.0)
        raw_amt = str(row.get("sAmount") or "").strip()
        if "*" in raw_amt or (not raw_amt and abs(qty) > 0.0):
            raise CloudUpstreamError(
                f"stock-inlistbl.p tidak mengembalikan nilai rupiah untuk artikel {artnr} pada {raw_date} "
                "(pastikan operator VHP memiliki hak baca harga/show-price)."
            )
        try:
            val = round(float(raw_amt.replace(",", "")), 2) if raw_amt else 0.0
        except ValueError as exc:
            raise CloudUpstreamError(
                f"Format sAmount stock-inlistbl.p tidak valid pada {raw_date} artikel {artnr}: {raw_amt!r}"
            ) from exc

        meta = inv_by_artnr.get(artnr)
        unit = str(meta["unit"] if meta else "PCS").strip() or "PCS"
        mgrp = str(meta["main_group"] if meta else "INVENTORY").strip() or "INVENTORY"
        desc_final = desc_raw or (str(meta["description"]) if meta else str(artnr))
        unit_price = round(val / qty, 2) if abs(qty) > 1e-9 else val
        store_no = f"{int(row.get('iSt') or 1):02d}"
        doc_no = str(row.get("sDocument") or "").strip()
        deliv = str(row.get("sDelNote") or "").strip()
        supplier_name = str(row.get("sSupplier") or "").strip() or "Supplier Tidak Tercatat"
        op_id = str(row.get("ID") or "INV").strip() or "INV"

        total_value += val
        items.append(
            {
                "receive_date": raw_date,
                "store_no": store_no,
                "art_no": str(artnr),
                "description": desc_final,
                "unit": unit,
                "unit_price": unit_price,
                "qty": qty,
                "value": val,
                "doc_no": doc_no,
                "delivery_note": deliv,
                "operator_id": op_id,
                "supplier_name": supplier_name,
                "main_group": mgrp,
                "gl_account": "",
                "gl_jnr": 0,
                "rcv_kind": "INVENTORY",
                "qty_is_physical": True,
            }
        )

    items.sort(key=lambda x: (x["receive_date"], x["doc_no"], x["art_no"], x["value"]))
    return {
        "items": items,
        "line_count": len(items),
        "skipped_transfers": skipped_transfers,
        "total_value": round(total_value, 2),
    }


def _merge_receiving_gl_and_live(
    parsed_gl: dict[str, Any],
    parsed_live: dict[str, Any],
    *,
    live_queried: bool = True,
) -> dict[str, Any]:
    """Menggabungkan RCV To GL (otoritatif saat sudah diposting) dengan receiving harian live (l-op).

    Aturan:
    - Setiap baris RCV To GL (jtype=6) dipakai sebagai sumber otoritatif (nilai rupiah & rekonsiliasi GL tidak diubah)
      dan kuantitas fisiknya diperkaya 1:1 dari `stock-inlistbl.p` memakai pencocokan bertingkat:
      (1) (tanggal, artikel, dokumen, nilai), (2) (tanggal, artikel, nilai), (3) (tanggal, dokumen, nilai) untuk
      deskripsi duplikat di l-artikel / fallback GL-*, dan (4) (tanggal, artikel, dokumen) toleransi pembulatan <= Rp 1.
    - Baris `stock-inlistbl.p` pada tanggal yang belum memiliki jurnal GL (`date not in gl_inv_dates`) atau dokumen baru
      pada hari sama yang belum diposting GL (`(date, doc_no) not in gl_date_docs`) tetap disertakan secara aman
      tanpa risiko hitung ganda atas dokumen yang sudah diposting ke GL.
    - Baris FIXED_ASSET dari jtype=6 tetap dipertahankan apa adanya dengan `rcv_kind='FIXED_ASSET'`
      dan tidak pernah menghalangi baris inventory harian pada tanggal tersebut.
    """
    gl_items = [dict(it) for it in parsed_gl.get("items", [])]
    live_items = [dict(it) for it in parsed_live.get("items", [])]
    gl_inv = [it for it in gl_items if it.get("rcv_kind") != "FIXED_ASSET"]
    gl_fa = [it for it in gl_items if it.get("rcv_kind") == "FIXED_ASSET"]

    gl_inv_dates = sorted({str(it.get("receive_date") or "") for it in gl_inv if it.get("receive_date")})
    gl_inv_date_set = set(gl_inv_dates)
    gl_date_docs = {
        (str(it.get("receive_date") or ""), str(it.get("doc_no") or "").strip())
        for it in gl_inv
        if str(it.get("receive_date") or "") and str(it.get("doc_no") or "").strip()
    }
    max_gl_date = gl_inv_dates[-1] if gl_inv_dates else None

    # Indeks multiset live untuk pengayaan kuantitas fisik 1:1 pada baris RCV To GL.
    def _norm_art(raw: Any) -> str:
        s = str(raw or "").strip()
        return (s.lstrip("0") or "0") if s.isdigit() else s

    exact_queues: dict[tuple[str, str, str, float], list[int]] = {}
    loose_queues: dict[tuple[str, str, float], list[int]] = {}
    doc_val_queues: dict[tuple[str, str, float], list[int]] = {}
    art_doc_queues: dict[tuple[str, str, str], list[int]] = {}
    for idx, lv in enumerate(live_items):
        d = str(lv.get("receive_date") or "")
        art = _norm_art(lv.get("art_no"))
        doc = str(lv.get("doc_no") or "").strip()
        val = round(float(lv.get("value") or 0.0), 2)
        exact_queues.setdefault((d, art, doc, val), []).append(idx)
        loose_queues.setdefault((d, art, val), []).append(idx)
        if doc:
            doc_val_queues.setdefault((d, doc, val), []).append(idx)
            art_doc_queues.setdefault((d, art, doc), []).append(idx)

    consumed_live: set[int] = set()
    matched_by_gl_idx: dict[int, tuple[dict[str, Any], str]] = {}

    def _pop_from_queue(q: list[int] | None) -> dict[str, Any] | None:
        if not q:
            return None
        while q:
            cand_idx = q.pop(0)
            if cand_idx not in consumed_live:
                consumed_live.add(cand_idx)
                return live_items[cand_idx]
        return None

    # Pencocokan 4-pass berurutan agar tier fallback tidak pernah mencuri pasangan milik tier presisi lebih tinggi.
    for tier, key_fn in (
        ("exact", lambda d, art, doc, val: exact_queues.get((d, art, doc, val))),
        ("loose", lambda d, art, doc, val: loose_queues.get((d, art, val))),
        ("doc_val", lambda d, art, doc, val: doc_val_queues.get((d, doc, val)) if doc else None),
    ):
        for g_idx, it in enumerate(gl_inv):
            if g_idx in matched_by_gl_idx:
                continue
            d = str(it.get("receive_date") or "")
            art = _norm_art(it.get("art_no"))
            doc = str(it.get("doc_no") or "").strip()
            val = round(float(it.get("value") or 0.0), 2)
            cand = _pop_from_queue(key_fn(d, art, doc, val))
            if cand is not None:
                matched_by_gl_idx[g_idx] = (cand, tier)

    for g_idx, it in enumerate(gl_inv):
        if g_idx in matched_by_gl_idx:
            continue
        d = str(it.get("receive_date") or "")
        art = _norm_art(it.get("art_no"))
        doc = str(it.get("doc_no") or "").strip()
        if not doc:
            continue
        val = round(float(it.get("value") or 0.0), 2)
        tol_q = art_doc_queues.get((d, art, doc))
        if not tol_q:
            continue
        best_pos: int | None = None
        best_diff = 1.0001
        for pos, cand_idx in enumerate(tol_q):
            if cand_idx in consumed_live:
                continue
            diff = abs(val - round(float(live_items[cand_idx].get("value") or 0.0), 2))
            if diff <= 1.0 and diff < best_diff:
                best_diff = diff
                best_pos = pos
        if best_pos is not None:
            cand_idx = tol_q.pop(best_pos)
            consumed_live.add(cand_idx)
            matched_by_gl_idx[g_idx] = (live_items[cand_idx], "art_doc_tol")

    enriched_gl_inv: list[dict[str, Any]] = []
    for g_idx, it in enumerate(gl_inv):
        matched = matched_by_gl_idx.get(g_idx)
        if matched is not None:
            matched_live, match_tier = matched
            phys_qty = float(matched_live["qty"])
            gl_val = round(float(it.get("value") or 0.0), 2)
            it["qty"] = phys_qty
            it["unit_price"] = round(gl_val / phys_qty, 2) if abs(phys_qty) > 1e-9 else gl_val
            it["qty_is_physical"] = True
            if not str(it.get("store_no") or "").strip() and str(matched_live.get("store_no") or "").strip():
                it["store_no"] = str(matched_live["store_no"]).strip()
            if match_tier == "doc_val":
                gl_art = str(it.get("art_no") or "").strip()
                same_desc = str(it.get("description") or "").strip().lower() == str(matched_live.get("description") or "").strip().lower()
                if gl_art.startswith("GL-") or same_desc:
                    it["art_no"] = matched_live["art_no"]
                    it["unit"] = matched_live["unit"]
                    it["main_group"] = matched_live["main_group"]
        else:
            it["qty_is_physical"] = False
        enriched_gl_inv.append(it)

    if gl_inv_date_set:
        tail_live = [
            dict(lv)
            for idx, lv in enumerate(live_items)
            if idx not in consumed_live
            and (
                str(lv.get("receive_date") or "") not in gl_inv_date_set
                or (
                    bool(str(lv.get("doc_no") or "").strip())
                    and (str(lv.get("receive_date") or ""), str(lv.get("doc_no") or "").strip()) not in gl_date_docs
                )
            )
        ]
    else:
        tail_live = [dict(lv) for lv in live_items]

    merged_inv = [*enriched_gl_inv, *tail_live]
    merged_inv.sort(key=lambda x: (str(x.get("receive_date") or ""), str(x.get("doc_no") or ""), str(x.get("art_no") or "")))
    merged_items = [*merged_inv, *gl_fa]

    if enriched_gl_inv and tail_live:
        receiving_source = "hybrid"
    elif enriched_gl_inv:
        receiving_source = "rcv_to_gl"
    else:
        receiving_source = "live_stock_in"

    live_total_val = round(sum(float(x.get("value") or 0.0) for x in tail_live), 2)
    gl_journal_count = int(parsed_gl.get("journal_count") or 0)
    if gl_journal_count > 0:
        total_debit = round(float(parsed_gl.get("total_debit") or 0.0) + live_total_val, 2)
        total_credit = round(float(parsed_gl.get("total_credit") or 0.0) + live_total_val, 2)
        reconciled = bool(parsed_gl.get("reconciled", True))
    else:
        total_debit = live_total_val
        total_credit = live_total_val
        reconciled = True

    qty_is_physical = bool(live_queried) and (
        len(merged_inv) == 0 or all(bool(it.get("qty_is_physical")) for it in merged_inv)
    )
    return {
        "items": merged_items,
        "journal_count": gl_journal_count,
        "line_count": len(merged_items),
        "matched_inventory": int(parsed_gl.get("matched_inventory") or 0) + len(tail_live),
        "matched_fixed_asset": int(parsed_gl.get("matched_fixed_asset") or 0),
        "fallback_gl_articles": int(parsed_gl.get("fallback_gl_articles") or 0),
        "total_debit": total_debit,
        "total_credit": total_credit,
        "reconciled": reconciled,
        "receiving_source": receiving_source,
        "gl_posted": bool(enriched_gl_inv),
        "gl_inventory_rows": len(enriched_gl_inv),
        "live_inventory_rows": len(tail_live),
        "gl_max_date": max_gl_date,
        "full_period_covered": bool(live_queried),
        "qty_is_physical": qty_is_physical,
    }


def _parse_nitehist_rf85(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Mem-parsing laporan resmi Daily Turnover Report (NiteHist rf=85) lintas semua departemen."""
    rows = _sort_nitehist_rows(rows)
    in_body = False
    cur_dept_no: int | None = None
    cur_dept_name = ""
    departments: dict[int, dict[str, Any]] = {}
    grand_total: dict[str, float] | None = None

    for item in rows:
        line = str(item.get("line") or "")
        stripped = line.strip()
        if stripped == "##end-header":
            in_body = True
            continue
        if stripped == "##end-of-file":
            break
        if not in_body or not stripped or stripped.startswith("---") or "DAY NET" in stripped:
            continue

        if "GRAND TOTAL" in stripped:
            nums = [_parse_num(m.group(0)) for m in _NUM_RE.finditer(stripped)]
            if len(nums) >= 8:
                grand_total = {
                    "day_net": nums[0],
                    "day_gross": nums[2],
                    "mtd_net": nums[4],
                    "mtd_gross": nums[6],
                }
            continue

        if "T O T A L" in stripped:
            if cur_dept_no is not None:
                nums = [_parse_num(m.group(0)) for m in _NUM_RE.finditer(stripped)]
                if len(nums) >= 8:
                    d_entry = departments.setdefault(
                        cur_dept_no,
                        {"dept_no": cur_dept_no, "name": cur_dept_name, "articles": []},
                    )
                    d_entry["day_net"] = nums[0]
                    d_entry["day_gross"] = nums[2]
                    d_entry["mtd_net"] = nums[4]
                    d_entry["mtd_gross"] = nums[6]
            continue

        m_art = _RF85_ART_RE.match(line)
        if m_art and cur_dept_no is not None:
            d_entry = departments.setdefault(
                cur_dept_no,
                {"dept_no": cur_dept_no, "name": cur_dept_name, "articles": []},
            )
            d_entry["articles"].append(
                {
                    "art_no": int(m_art.group(1)),
                    "description": m_art.group(2).strip(),
                    "day_net": _parse_num(m_art.group(3)),
                    "day_gross": _parse_num(m_art.group(5)),
                    "mtd_net": _parse_num(m_art.group(7)),
                    "mtd_gross": _parse_num(m_art.group(9)),
                }
            )
            continue

        m_dept = _RF85_DEPT_RE.match(line)
        if m_dept:
            cur_dept_no = int(m_dept.group(1))
            cur_dept_name = m_dept.group(2).strip()
            departments.setdefault(
                cur_dept_no,
                {
                    "dept_no": cur_dept_no,
                    "name": cur_dept_name,
                    "articles": [],
                    "day_net": 0.0,
                    "day_gross": 0.0,
                    "mtd_net": 0.0,
                    "mtd_gross": 0.0,
                },
            )

    return {"departments": departments, "grand_total": grand_total}


def _parse_nitehist_rf93(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Mem-parsing laporan resmi Finance Recapitulation Report (NiteHist rf=93) untuk Today/MTD/YTD."""
    rows = _sort_nitehist_rows(rows)
    in_body = False
    section = "depts"
    dept_gross: list[dict[str, Any]] = []
    total_gross: tuple[float, float, float, float, float] | None = None
    yesterday_outstanding = 0.0
    today_outstanding = 0.0
    settlements: list[dict[str, Any]] = []
    bank_remittance: tuple[float, float, float] = (0.0, 0.0, 0.0)
    room_types_map: dict[str, dict[str, Any]] = {}
    room_types_order: list[str] = []
    stats: dict[str, tuple[float, float, float]] = {}

    for item in rows:
        line = str(item.get("line") or "")
        stripped = line.strip()
        if stripped == "##end-header":
            in_body = True
            continue
        if stripped == "##end-of-file":
            break
        if not in_body or not stripped or stripped.startswith(("---", "___")):
            continue

        m = _RF93_LINE_RE.match(line)
        if not m:
            continue
        label = m.group(1).strip()
        vals = tuple(_parse_num(m.group(i)) for i in range(2, 7))
        up = label.upper()

        if up == "YESTERDAY OUTSTANDING":
            yesterday_outstanding = vals[0]
            section = "settlements"
            continue
        if up == "TODAY OUTSTANDING":
            today_outstanding = vals[0]
            section = "cash_remit"
            continue
        if up == "BANK REMITTANCE":
            bank_remittance = (vals[0], vals[1], vals[2])
            section = "room_types"
            continue
        if up == "TOTAL ROOMS":
            section = "stats"

        if section == "depts":
            if not label:
                total_gross = vals  # type: ignore[assignment]
            else:
                dept_gross.append(
                    {
                        "name": label,
                        "day_gross": vals[0],
                        "mtd_gross": vals[1],
                        "ytd_gross": vals[2],
                        "prev_mtd_gross": vals[3],
                        "prev_ytd_gross": vals[4],
                    }
                )
        elif section == "settlements":
            if label and any(abs(v) > 0.001 for v in vals[:3]):
                settlements.append(
                    {
                        "label": label,
                        "day": vals[0],
                        "mtd": vals[1],
                        "ytd": vals[2],
                    }
                )
        elif section == "room_types":
            if label:
                if label not in room_types_map:
                    room_types_order.append(label)
                    room_types_map[label] = {
                        "code": label,
                        "day_occ": vals[0],
                        "mtd_occ": vals[1],
                        "ytd_occ": vals[2],
                        "day_pct": 0.0,
                        "mtd_pct": 0.0,
                        "ytd_pct": 0.0,
                    }
                else:
                    room_types_map[label]["day_pct"] = vals[0]
                    room_types_map[label]["mtd_pct"] = vals[1]
                    room_types_map[label]["ytd_pct"] = vals[2]
        elif section == "stats" and up:
            stats[up] = (vals[0], vals[1], vals[2])

    return {
        "dept_gross": dept_gross,
        "total_gross": total_gross,
        "yesterday_outstanding": yesterday_outstanding,
        "today_outstanding": today_outstanding,
        "settlements": settlements,
        "bank_remittance": bank_remittance,
        "room_types": [room_types_map[k] for k in room_types_order],
        "stats": stats,
    }


def sync_cloud_readonly_to_local(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    targets: list[str] | None = None,
) -> dict[str, Any]:
    """Menyinkronkan data baca-saja 1:1 dari VHP Cloud ke vhp_linux.db dengan cadangan atomik lokal.

    Tidak pernah mengubah satu byte pun data di VHP Cloud maupun berkas Windows VHP lokal,
    serta mempertahankan seluruh data transaksi lokal ('linux') dan snapshot historis lokal.
    """
    auth_result = test_cloud_connection(conn, settings)

    backup_path = settings.db_path.with_suffix(".db.pre_cloud_sync.bak")
    if settings.db_path.is_file():
        _backup_sqlite_atomic(conn, backup_path)

    selected = [p.strip().lower() for p in (targets or DEFAULT_FULL_SYNC_TARGETS)]
    for p in selected:
        if not is_valid_readonly_proc_name(p):
            raise ForbiddenError(f"Target sinkronisasi '{p}' bukan prosedur baca-saja read-*bl.p.")

    want = set(selected)
    # Kompatibilitas mundur: target read-hoteldpt1bl.p (hanya 1 baris) otomatis ditingkatkan ke read-hoteldptbl.p (9 dept)
    if "read-hoteldpt1bl.p" in want:
        want.add("read-hoteldptbl.p")

    # Resolusi dependensi untuk sinkronisasi parsial agar tidak pernah menjadi no-op diam-diam
    sync_bills = "read-billbl.p" in want or "read-bill-linebl.p" in want
    sync_res = "read-res-linebl.p" in want or "read-reservationbl.p" in want
    sync_guests = "read-guestbl.p" in want
    need_res_lines = sync_res or sync_guests or sync_bills
    need_drr = any(p in want for p in ("read-nitehistbl.p", "read-umsatzbl.p", "read-segmentstatbl.p"))
    sync_pos = "read-nitehistbl.p" in want
    sync_stores = "read-l-lagerbl.p" in want
    sync_receiving_gl = any(p in want for p in ("read-gl-jouhdrbl.p", "read-gl-journal1bl.p"))
    sync_cat = "read-zimkategbl.p" in want or "read-ratecodebl.p" in want
    sync_rooms = "read-zimmerbl.p" in want or "read-outorderbl.p" in want

    if sync_bills:
        want.add("read-billbl.p")
        want.add("read-bill-linebl.p")
    if sync_receiving_gl:
        want.add("read-gl-acctbl.p")
        want.add("read-gl-jouhdrbl.p")
        want.add("read-gl-journal1bl.p")
    if (sync_rooms or need_res_lines) and not sync_cat:
        has_zikatnr = conn.execute("SELECT COUNT(*) FROM zimkateg WHERE zikatnr > 0").fetchone()[0]
        if not has_zikatnr:
            want.add("read-zimkategbl.p")
            sync_cat = True

    now = datetime.now(UTC).isoformat(timespec="seconds")
    synced_counts: dict[str, int] = {}

    # ------------------------------------------------------------------
    # Wave 1: Master data, konfigurasi hotel, parameter pajak, tarif RACK,
    #         kamar, pemasok, gudang, inventaris, COA GL & header RCV To GL
    # ------------------------------------------------------------------
    wave1: list[tuple[str, str, dict[str, Any]]] = []
    if "read-todaybl.p" in want or need_res_lines or need_drr or sync_pos or sync_rooms or sync_cat:
        wave1.append(("today", "read-todaybl.p", {}))
    if "read-hotelinfobl.p" in want:
        wave1.append(("hotelinfo", "read-hotelinfobl.p", {}))
    if "read-htparambl.p" in want or need_drr:
        for pnr in (1, 2, 3, 4, 10, 127, 128, 132, 133, 134, 135, 152, 479):
            wave1.append((f"htp_{pnr}", "read-htparambl.p", {"case-type": 1, "paramNo": pnr}))
    if "read-waehrungbl.p" in want:
        wave1.append(("waehrung", "read-waehrungbl.p", {"case-type": 3, "currencyNo": 0, "currBez": ""}))
    if sync_cat:
        wave1.append(("zimkateg", "read-zimkategbl.p", {"case-type": 3, "zikatNo": 0, "shortBez": ""}))
    if sync_rooms:
        wave1.append(("zimmer", "read-zimmerbl.p", {"case-type": 7, "rmNo": "", "zikatNo": 0, "setupNo": 0}))
    if "read-hoteldptbl.p" in want or "read-artikel1bl.p" in want or need_drr or sync_pos:
        for dno in range(31):
            wave1.append((f"dpt_{dno}", "read-hoteldptbl.p", {"deptNo": dno}))
    if "read-segmentbl.p" in want or need_drr:
        wave1.append(("segment", "read-segmentbl.p", {"case-type": 5, "segmentNo": 0, "segmName": ""}))
    if "read-l-lieferant1bl.p" in want or sync_receiving_gl:
        wave1.append(("suppliers", "read-l-lieferant1bl.p", {"case-type": 1, "char1": "", "int1": 0}))
    if sync_stores:
        wave1.append(("l_lager", "dump-l-lagerbl.p", {}))
    if "read-l-hauptgrpbl.p" in want or "read-l-artikelbl.p" in want or sync_receiving_gl:
        for gno in range(1, 15):
            wave1.append((f"hgrp_{gno}", "read-l-hauptgrpbl.p", {"grpNo": gno}))
    if "read-l-artikelbl.p" in want or sync_receiving_gl:
        wave1.append(("l_artikel", "read-l-artikelbl.p", {"case-type": 3, "zwkum": 0, "artNo": 0, "s-artnr": 0, "s-bezeich": ""}))
    if sync_receiving_gl:
        wave1.append(("gl_jouhdr", "read-gl-jouhdrbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": ""}))

    w1 = _call_cloud_readonly_batch(conn, settings, wave1)

    bdate = str(w1.get("today", {}).get("to-day") or "")
    if not bdate:
        cfg_row = conn.execute("SELECT business_date FROM hotel_config WHERE id = 1").fetchone()
        bdate = str(cfg_row["business_date"]) if cfg_row else _wib_today_iso()
    bdate_obj = date.fromisoformat(bdate)
    yesterday_iso = (bdate_obj - timedelta(days=1)).isoformat()
    ytd_start_iso = bdate_obj.replace(month=1, day=1).isoformat()
    mtd_start_iso = (bdate_obj - timedelta(days=1)).replace(day=1).isoformat()

    cloud_depts: list[dict[str, Any]] = []
    if "read-hoteldptbl.p" in want or "read-artikel1bl.p" in want or need_drr:
        for dno in range(31):
            for r in w1.get(f"dpt_{dno}", {}).get("t-hoteldpt", []):
                if r.get("num") is not None and str(r.get("depart") or "").strip():
                    cloud_depts.append(r)
    dept_name_by_no: dict[int, str] = {int(r["num"]): str(r["depart"]).strip() for r in cloud_depts}
    if not dept_name_by_no:
        dept_name_by_no = {
            int(r["dept_no"]): str(r["name"])
            for r in conn.execute("SELECT dept_no, name FROM hoteldpt").fetchall()
        }

    cloud_rooms = w1.get("zimmer", {}).get("t-zimmer", [])
    ooo_rooms = [
        str(z["zinr"]).strip()
        for z in cloud_rooms
        if int(z.get("zistatus") or 0) in (6, 7, 9) and str(z.get("zinr") or "").strip()
    ]
    cloud_zikatnrs = sorted(
        {int(r["zikatnr"]) for r in w1.get("zimkateg", {}).get("t-zimkateg", []) if int(r.get("zikatnr") or 0) > 0}
    )

    # ------------------------------------------------------------------
    # Wave 2: Seluruh res-line aktif (ct=77: in-house + semua reserved),
    #         tarif RACK resmi Cloud, artikel aktif+nonaktif lintas 9 dept,
    #         alasan OOO, laporan resmi NiteHist (rf=85 & rf=93), & segmentstat YTD
    # ------------------------------------------------------------------
    wave2: list[tuple[str, str, dict[str, Any]]] = []
    if need_res_lines:
        # case-type=77 mengembalikan SELURUH res-line aktif (in-house + reserved, assigned maupun unassigned)
        wave2.append(
            (
                "rl_active_all",
                "read-res-linebl.p",
                {"case-type": 77, "resstat": 0, "actFlag": 0, "arrive": bdate, "depart": bdate},
            )
        )
    if sync_cat:
        for zk in cloud_zikatnrs:
            wave2.append(
                (
                    f"rack_{zk}",
                    "read-ratecodebl.p",
                    {"case-type": 9, "codeStr": "RACK", "datum1": bdate, "datum2": bdate, "int1": zk},
                )
            )
    if "read-artikel1bl.p" in want or sync_bills or need_drr:
        for dno in sorted(dept_name_by_no.keys()):
            wave2.append((f"art5t_{dno}", "read-artikel1bl.p", {"case-type": 5, "dept": dno, "actFlag": True}))
            wave2.append((f"art5f_{dno}", "read-artikel1bl.p", {"case-type": 5, "dept": dno, "actFlag": False}))
        wave2.append(("art6t_0", "read-artikel1bl.p", {"case-type": 6, "dept": 0, "actFlag": True}))
        wave2.append(("art6f_0", "read-artikel1bl.p", {"case-type": 6, "dept": 0, "actFlag": False}))
    if "read-outorderbl.p" in want or "read-zimmerbl.p" in want:
        for rm in ooo_rooms:
            wave2.append((f"ooo_{rm}", "read-outorderbl.p", {"case-type": 2, "rmNo": rm, "ci-date": bdate, "to-date": bdate}))
    if need_drr:
        drr_d2_iso = (bdate_obj - timedelta(days=2)).isoformat()
        drr_d3_iso = (bdate_obj - timedelta(days=3)).isoformat()
        for tag_d, iso_d in (("d1", yesterday_iso), ("d2", drr_d2_iso), ("d3", drr_d3_iso)):
            wave2.append((f"nh_85_{tag_d}", "read-nitehistbl.p", {"case-type": 2, "int1": 85, "int2": 0, "date1": iso_d, "char1": ""}))
            wave2.append((f"nh_93_{tag_d}", "read-nitehistbl.p", {"case-type": 2, "int1": 93, "int2": 0, "date1": iso_d, "char1": ""}))
        seg_codes_for_stat = sorted(
            {
                int(r["segmentcode"])
                for r in w1.get("segment", {}).get("t-segment", [])
                if r.get("segmentcode") is not None
            }
        )
        for sc in seg_codes_for_stat:
            wave2.append(
                (
                    f"sstat_{sc}",
                    "read-segmentstatbl.p",
                    {"case-type": 1, "int1": sc, "date1": ytd_start_iso, "date2": yesterday_iso},
                )
            )
    pos_dates: list[str] = []
    if sync_pos:
        hist_days = max(1, min(int(settings.cloud_pos_history_days), 90))
        pos_dates = [(bdate_obj - timedelta(days=offset)).isoformat() for offset in range(hist_days, 0, -1)]
        for dt_p in pos_dates:
            wave2.append((f"nh10_{dt_p}", "read-nitehistbl.p", {"case-type": 2, "int1": 10, "int2": 0, "date1": dt_p, "char1": ""}))
        for tag_d, iso_d in (
            ("d1", yesterday_iso),
            ("d2", (bdate_obj - timedelta(days=2)).isoformat()),
            ("d3", (bdate_obj - timedelta(days=3)).isoformat()),
        ):
            wave2.append((f"nh_65_{tag_d}", "read-nitehistbl.p", {"case-type": 2, "int1": 65, "int2": 0, "date1": iso_d, "char1": ""}))

    rcv_gl_headers: list[dict[str, Any]] = []
    if sync_receiving_gl:
        rcv_gl_headers = [
            h
            for h in w1.get("gl_jouhdr", {}).get("t-gl-jouhdr", [])
            if int(h.get("jtype") or 0) == 6 and int(h.get("jnr") or 0) > 0
        ]
        for h in rcv_gl_headers:
            jnr = int(h["jnr"])
            dt_h = str(h.get("datum") or "")
            wave2.append(
                (
                    f"rcvgl_{dt_h}_{jnr}",
                    "read-gl-journal1bl.p",
                    {"case-type": 1, "int1": jnr, "date1": dt_h, "date2": dt_h},
                )
            )

    w2 = _call_cloud_readonly_batch(conn, settings, wave2, chunk_size=40)

    rack_rate_by_zikat: dict[int, float] = {}
    for zk in cloud_zikatnrs:
        rrows = w2.get(f"rack_{zk}", {}).get("t-ratecode", [])
        if rrows and float(rrows[0].get("zipreis") or 0) > 0:
            rack_rate_by_zikat[zk] = round(float(rrows[0]["zipreis"]), 2)

    cloud_articles: list[dict[str, Any]] = []
    artart_by_dept_artnr: dict[tuple[int, int], int] = {}
    if "read-artikel1bl.p" in want or sync_bills or need_drr:
        seen_art: set[tuple[int, int]] = set()
        for active_flag, tag in ((True, "t"), (False, "f")):
            for dno in sorted(dept_name_by_no.keys()):
                for a in w2.get(f"art5{tag}_{dno}", {}).get("t-artikel", []):
                    key = (int(a.get("departement") or 0), int(a.get("artnr") or 0))
                    if key not in seen_art:
                        seen_art.add(key)
                        item_a = dict(a)
                        item_a["_is_active"] = active_flag
                        cloud_articles.append(item_a)
                        artart_by_dept_artnr[key] = int(a.get("artart") or 0)
            for a in w2.get(f"art6{tag}_0", {}).get("t-artikel", []):
                key = (int(a.get("departement") or 0), int(a.get("artnr") or 0))
                if key not in seen_art:
                    seen_art.add(key)
                    item_a = dict(a)
                    item_a["_is_active"] = active_flag
                    cloud_articles.append(item_a)
                    artart_by_dept_artnr[key] = int(a.get("artart") or 0)

    outorder_by_room: dict[str, str] = {}
    for rm in ooo_rooms:
        oo_rows = w2.get(f"ooo_{rm}", {}).get("t-outorder", [])
        if oo_rows:
            r0 = oo_rows[0]
            raw_reason = str(r0.get("gespgrund") or "").split("$", 1)[0].strip()
            period = f"{r0.get('gespstart') or ''}..{r0.get('gespende') or ''}".strip(".")
            outorder_by_room[rm] = f"{raw_reason} ({period})" if period else raw_reason

    res_lines_by_key: dict[tuple[int, int], dict[str, Any]] = {}
    if need_res_lines:
        for rl in w2.get("rl_active_all", {}).get("t-res-line", []):
            res_lines_by_key[(int(rl["resnr"]), int(rl["reslinnr"]))] = rl

    drr_report_date = yesterday_iso
    nh85_rows: list[dict[str, Any]] = []
    nh93_rows: list[dict[str, Any]] = []
    if need_drr:
        for tag_d, iso_d in (
            ("d1", yesterday_iso),
            ("d2", (bdate_obj - timedelta(days=2)).isoformat()),
            ("d3", (bdate_obj - timedelta(days=3)).isoformat()),
        ):
            r85 = w2.get(f"nh_85_{tag_d}", {}).get("NiteHist", [])
            r93 = w2.get(f"nh_93_{tag_d}", {}).get("NiteHist", [])
            if r85 and r93:
                nh85_rows = r85
                nh93_rows = r93
                drr_report_date = iso_d
                break
    mtd_start_iso = date.fromisoformat(drr_report_date).replace(day=1).isoformat()
    rf85_parsed = _parse_nitehist_rf85(nh85_rows) if nh85_rows else {"departments": {}, "grand_total": None}
    rf93_parsed = _parse_nitehist_rf93(nh93_rows) if nh93_rows else {"dept_gross": [], "total_gross": None, "stats": {}}
    have_official_nitehist = bool(rf93_parsed.get("total_gross")) and bool(rf85_parsed.get("grand_total"))

    # ------------------------------------------------------------------
    # Wave 3: Header reservasi, profil tamu, folio in-house, & fallback umsatz semua 9 dept bila NiteHist kosong
    # ------------------------------------------------------------------
    wave3: list[tuple[str, str, dict[str, Any]]] = []
    uniq_resnrs = sorted({k[0] for k in res_lines_by_key})
    uniq_gastnrs = sorted(
        {
            int(rl.get("gastnrmember") or rl.get("gastnr") or 0)
            for rl in res_lines_by_key.values()
            if int(rl.get("gastnrmember") or rl.get("gastnr") or 0) > 0
        }
    )
    inhouse_keys = sorted(
        [k for k, rl in res_lines_by_key.items() if int(rl.get("active-flag") or 0) == 1]
    )
    if sync_res or sync_bills:
        for rnr in uniq_resnrs:
            wave3.append((f"res_{rnr}", "read-reservationbl.p", {"case-type": 1, "rsvNo": rnr}))
    if sync_guests or sync_res or sync_bills:
        for gnr in uniq_gastnrs:
            wave3.append((f"gst_{gnr}", "read-guestbl.p", {"case-type": 1, "gastNo": gnr}))
    if sync_bills:
        for rnr, rlnr in inhouse_keys:
            wave3.append((f"bill_{rnr}_{rlnr}", "read-billbl.p", {"case-type": 2, "resNo": rnr, "reslinNo": rlnr}))
    rcv_fa_accts: list[str] = []
    if sync_receiving_gl:
        seen_fa_accts: set[str] = set()
        for h in rcv_gl_headers:
            dt_h = str(h.get("datum") or "")
            for ln in w2.get(f"rcvgl_{dt_h}_{int(h['jnr'])}", {}).get("t-gl-journal", []):
                if float(ln.get("debit") or 0) > 0 and ";&&9;" in str(ln.get("bemerk") or ""):
                    ac = str(ln.get("fibukonto") or "").strip()
                    if ac and ac not in seen_fa_accts:
                        seen_fa_accts.add(ac)
                        rcv_fa_accts.append(ac)
        for ac in rcv_fa_accts:
            wave3.append((f"glacct_{ac}", "read-gl-acctbl.p", {"case-type": 1, "frAcctNo": ac, "toAcctNo": ""}))

    all_rev_articles = [
        a for a in cloud_articles if int(a.get("artart") or 0) in (0, 8)
    ]
    if need_drr and not have_official_nitehist and all_rev_articles:
        for a in all_rev_articles:
            dno = int(a.get("departement") or 0)
            anr = int(a["artnr"])
            wave3.append((f"ums_{dno}_{anr}", "read-umsatzbl.p", {"case-type": 1, "artNo": anr, "deptNo": dno, "datum": yesterday_iso}))

    w3 = _call_cloud_readonly_batch(conn, settings, wave3)

    res_headers: dict[int, dict[str, Any]] = {}
    for rnr in uniq_resnrs:
        hdrs = w3.get(f"res_{rnr}", {}).get("t-reservation", [])
        if hdrs:
            res_headers[rnr] = hdrs[0]

    guest_profiles: dict[int, dict[str, Any]] = {}
    for gnr in uniq_gastnrs:
        grows = w3.get(f"gst_{gnr}", {}).get("t-guest", [])
        if grows:
            guest_profiles[gnr] = grows[0]

    cloud_bills: list[tuple[tuple[int, int], dict[str, Any]]] = []
    if sync_bills:
        for rnr, rlnr in inhouse_keys:
            for b in w3.get(f"bill_{rnr}_{rlnr}", {}).get("t-bill", []):
                cloud_bills.append(((rnr, rlnr), b))

    # ------------------------------------------------------------------
    # Wave 4: Rincian baris folio (bill-line) untuk setiap folio in-house dengan rechnr > 0
    # ------------------------------------------------------------------
    wave4: list[tuple[str, str, dict[str, Any]]] = []
    if sync_bills:
        seen_rechnr: set[int] = set()
        for _, b in cloud_bills:
            rc = int(b.get("rechnr") or 0)
            if rc > 0 and rc not in seen_rechnr:
                seen_rechnr.add(rc)
                wave4.append((f"bline_{rc}", "read-bill-linebl.p", {"case-type": 2, "rechNo": rc, "artNo": 0}))
    w4 = _call_cloud_readonly_batch(conn, settings, wave4)

    # ------------------------------------------------------------------
    # Transaksi SQLite atomik tunggal: seluruh tabel lokal diperbarui 1:1
    # ------------------------------------------------------------------
    conn.execute("BEGIN IMMEDIATE")
    try:
        # 1. hotel_config (tanggal bisnis, info hotel, pajak per kode mwst/svc, mata uang)
        if "read-todaybl.p" in want and bdate:
            conn.execute(
                "UPDATE hotel_config SET business_date = ?, updated_at = ? WHERE id = 1",
                (bdate, now),
            )
            synced_counts["hotel_config.business_date"] = 1

        if "read-hotelinfobl.p" in want:
            hinfo = w1.get("hotelinfo", {})
            if hinfo.get("htl-name"):
                conn.execute(
                    """UPDATE hotel_config
                       SET hotel_name = COALESCE(NULLIF(?, ''), hotel_name),
                           address = COALESCE(NULLIF(?, ''), address),
                           phone = COALESCE(NULLIF(?, ''), phone),
                           source_note = ?,
                           updated_at = ?
                       WHERE id = 1""",
                    (
                        str(hinfo.get("htl-name") or "").strip(),
                        str(hinfo.get("htl-adr") or "").strip(),
                        str(hinfo.get("htl-tel") or "").strip(),
                        f"Sinkron 1:1 baca-saja dari VHP Cloud {settings.cloud_host}:{settings.cloud_port} pada {now}",
                        now,
                    ),
                )
                synced_counts["hotel_config.info"] = 1

        vat_rate_by_code: dict[int, float] = {1: 0.10, 2: 0.10, 3: 0.10, 4: 0.10}
        service_rate_by_code: dict[int, float] = {10: 0.10}
        gov_tax_rate = 0.10
        service_charge_rate = 0.10
        service_taxable = True
        if "read-htparambl.p" in want or need_drr:
            for mcode in (1, 2, 3, 4):
                rows_p = w1.get(f"htp_{mcode}", {}).get("t-htparam", [])
                if rows_p and rows_p[0].get("fdecimal") is not None:
                    vat_rate_by_code[mcode] = round(float(rows_p[0]["fdecimal"]) / 100.0, 4)
            p10 = w1.get("htp_10", {}).get("t-htparam", [])
            if p10 and p10[0].get("fdecimal") is not None:
                service_charge_rate = round(float(p10[0]["fdecimal"]) / 100.0, 4)
                service_rate_by_code[10] = service_charge_rate
            gov_tax_rate = vat_rate_by_code.get(1, 0.10)
            p479 = w1.get("htp_479", {}).get("t-htparam", [])
            if p479 and p479[0].get("flogical") is not None:
                service_taxable = bool(p479[0]["flogical"])
            p152 = w1.get("htp_152", {}).get("t-htparam", [])
            local_cur_raw = str(p152[0].get("fchar") or "").strip() if p152 else ""
            local_cur = "IDR" if local_cur_raw.upper() in ("RP", "IDR", "") else local_cur_raw.upper()
            if "read-htparambl.p" in want:
                conn.execute(
                    """UPDATE hotel_config
                       SET service_charge_rate = ?, gov_tax_rate = ?, currency = ?, updated_at = ?
                       WHERE id = 1""",
                    (service_charge_rate, gov_tax_rate, local_cur, now),
                )
                synced_counts["hotel_config.htparam"] = 1

        # 2. zimkateg (8 kategori resmi Cloud + tarif RACK resmi Cloud & rata-rata reservasi aktif)
        zikatnr_to_code: dict[int, str] = {
            int(r["zikatnr"]): str(r["code"])
            for r in conn.execute("SELECT zikatnr, code FROM zimkateg WHERE zikatnr > 0").fetchall()
        }
        if sync_cat:
            rates_by_zikat: dict[int, list[float]] = {}
            for rl in res_lines_by_key.values():
                zk = int(rl.get("zikatnr") or 0)
                zp = float(rl.get("zipreis") or 0)
                if zk > 0 and zp > 0:
                    rates_by_zikat.setdefault(zk, []).append(zp)

            cnt = 0
            for r in w1.get("zimkateg", {}).get("t-zimkateg", []):
                code = str(r.get("kurzbez") or "").strip().upper()
                if not code:
                    continue
                zikatnr = int(r.get("zikatnr") or 0)
                desc = str(r.get("bezeichnung") or code).strip()
                max_occ = max(1, int(r.get("normalbeleg") or 2))
                max_rooms = max(0, int(r.get("maxzimanz") or 0))
                rack_rate = rack_rate_by_zikat.get(zikatnr, 0.0)
                rate_samples = rates_by_zikat.get(zikatnr) or []
                base_rate = round(sum(rate_samples) / len(rate_samples), 2) if rate_samples else rack_rate
                if zikatnr > 0:
                    zikatnr_to_code[zikatnr] = code
                conn.execute(
                    """INSERT INTO zimkateg (code, description, base_rate, max_occupancy, source, zikatnr, max_rooms, rack_rate)
                       VALUES (?, ?, ?, ?, 'VHP Cloud ReadOnly', ?, ?, ?)
                       ON CONFLICT(code) DO UPDATE
                       SET description = excluded.description,
                           base_rate = CASE
                               WHEN excluded.base_rate > 0 THEN excluded.base_rate
                               WHEN zimkateg.source = 'linux' THEN zimkateg.base_rate
                               ELSE excluded.rack_rate
                           END,
                           max_occupancy = excluded.max_occupancy,
                           zikatnr = excluded.zikatnr,
                           max_rooms = excluded.max_rooms,
                           rack_rate = CASE WHEN excluded.rack_rate > 0 THEN excluded.rack_rate ELSE zimkateg.rack_rate END,
                           source = 'VHP Cloud ReadOnly'""",
                    (code, desc, base_rate, max_occ, zikatnr, max_rooms, rack_rate),
                )
                cnt += 1
            synced_counts["zimkateg"] = cnt

        # 3. zimmer (80 kamar eksak Cloud, status HK/FO 1:1 stat-list, flag sleeping, alasan OOO)
        cloud_room_nos: set[str] = set()
        if sync_rooms:
            fallback_cat_row = conn.execute("SELECT code FROM zimkateg ORDER BY zikatnr, code LIMIT 1").fetchone()
            fallback_cat = str(fallback_cat_row["code"]) if fallback_cat_row else "SRD"
            cnt = 0
            sleeping_cnt = 0
            for r in cloud_rooms:
                rm = str(r.get("zinr") or "").strip()
                if not rm:
                    continue
                cloud_room_nos.add(rm)
                floor = str(r.get("etage") if r.get("etage") is not None else "").strip()
                zikatnr = int(r.get("zikatnr") or 0)
                cat_code = zikatnr_to_code.get(zikatnr, fallback_cat)
                zistat = int(r.get("zistatus") or 0)
                hk_st, fo_st = ZISTATUS_MAP.get(zistat, ("VC", "VACANT"))
                sleeping = 1 if bool(r.get("sleeping", True)) else 0
                if sleeping:
                    sleeping_cnt += 1
                ooo_reason = outorder_by_room.get(rm, "")
                notes = str(r.get("bezeich") or "").strip()
                if ooo_reason and ooo_reason not in notes:
                    notes = f"{notes} | OOO: {ooo_reason}".strip(" |")
                conn.execute(
                    """INSERT INTO zimmer
                       (room_no, category_code, floor, hk_status, fo_status, notes, source,
                        updated_at, sleeping, cloud_zistatus, outorder_reason)
                       VALUES (?, ?, ?, ?, ?, ?, 'VHP Cloud ReadOnly', ?, ?, ?, ?)
                       ON CONFLICT(room_no) DO UPDATE
                       SET category_code = excluded.category_code,
                           floor = COALESCE(NULLIF(excluded.floor, ''), zimmer.floor),
                           hk_status = excluded.hk_status,
                           fo_status = excluded.fo_status,
                           notes = excluded.notes,
                           sleeping = excluded.sleeping,
                           cloud_zistatus = excluded.cloud_zistatus,
                           outorder_reason = excluded.outorder_reason,
                           source = 'VHP Cloud ReadOnly',
                           updated_at = excluded.updated_at""",
                    (rm, cat_code, floor, hk_st, fo_st, notes, now, sleeping, zistat, ooo_reason),
                )
                cnt += 1

            if cloud_room_nos:
                placeholders = ",".join("?" for _ in cloud_room_nos)
                conn.execute(
                    f"""DELETE FROM zimmer
                        WHERE room_no NOT IN ({placeholders})
                          AND source != 'linux'
                          AND room_no NOT IN (SELECT DISTINCT room_no FROM reservation WHERE room_no IS NOT NULL)""",
                    tuple(cloud_room_nos),
                )
            if sleeping_cnt > 0:
                conn.execute(
                    "UPDATE hotel_config SET total_rooms = ?, updated_at = ? WHERE id = 1",
                    (sleeping_cnt, now),
                )
            synced_counts["zimmer"] = cnt
            synced_counts["zimmer_sleeping"] = sleeping_cnt
            synced_counts["outorder"] = len(outorder_by_room)

        if sync_cat:
            cloud_cat_codes_now = {
                str(r["kurzbez"]).strip().upper()
                for r in w1.get("zimkateg", {}).get("t-zimkateg", [])
                if str(r.get("kurzbez") or "").strip()
            }
            if cloud_cat_codes_now:
                placeholders = ",".join("?" for _ in cloud_cat_codes_now)
                conn.execute(
                    f"""DELETE FROM zimkateg
                        WHERE code NOT IN ({placeholders})
                          AND code NOT IN (SELECT DISTINCT category_code FROM zimmer)
                          AND code NOT IN (SELECT DISTINCT category_code FROM reservation)""",
                    tuple(cloud_cat_codes_now),
                )

        # 4. hoteldpt (seluruh 9 departemen resmi Cloud)
        if "read-hoteldptbl.p" in want:
            cnt = 0
            cloud_dpt_nos: set[int] = set()
            for r in cloud_depts:
                dno = int(r["num"])
                dname = str(r["depart"]).strip()
                dtyp = int(r.get("departtyp") or 0)
                dcat = _infer_dept_category(dno, dname)
                cloud_dpt_nos.add(dno)
                conn.execute("DELETE FROM hoteldpt WHERE name = ? AND dept_no != ?", (dname, dno))
                conn.execute(
                    """INSERT INTO hoteldpt (dept_no, name, category, source, depart_typ)
                       VALUES (?, ?, ?, 'VHP Cloud ReadOnly', ?)
                       ON CONFLICT(dept_no) DO UPDATE
                       SET name = excluded.name,
                           category = excluded.category,
                           depart_typ = excluded.depart_typ,
                           source = 'VHP Cloud ReadOnly'""",
                    (dno, dname, dcat, dtyp),
                )
                cnt += 1
            if cloud_dpt_nos:
                placeholders = ",".join("?" for _ in cloud_dpt_nos)
                conn.execute(f"DELETE FROM hoteldpt WHERE dept_no NOT IN ({placeholders})", tuple(cloud_dpt_nos))
            synced_counts["hoteldpt"] = cnt

        # 5. segment (20 segmen resmi Cloud)
        if "read-segmentbl.p" in want:
            cnt = 0
            cloud_seg_codes: set[str] = set()
            for r in w1.get("segment", {}).get("t-segment", []):
                scode_raw = r.get("segmentcode")
                if scode_raw is None:
                    continue
                scode_int = int(scode_raw)
                code = _format_segment_code(scode_int)
                raw_bez = str(r.get("bezeich") or code).strip()
                name = raw_bez.split("$$", 1)[1].strip() if "$$" in raw_bez else raw_bez
                sgrp = _infer_segment_group(scode_int, name)
                cloud_seg_codes.add(code)
                conn.execute(
                    """INSERT INTO segment (code, name, segment_group, source)
                       VALUES (?, ?, ?, 'VHP Cloud ReadOnly')
                       ON CONFLICT(code) DO UPDATE
                       SET name = excluded.name,
                           segment_group = excluded.segment_group,
                           source = 'VHP Cloud ReadOnly'""",
                    (code, name or code, sgrp),
                )
                cnt += 1
            if cloud_seg_codes:
                placeholders = ",".join("?" for _ in cloud_seg_codes)
                conn.execute(
                    f"""DELETE FROM segment
                        WHERE code NOT IN ({placeholders})
                          AND code NOT IN (SELECT DISTINCT segment_code FROM reservation)""",
                    tuple(cloud_seg_codes),
                )
            synced_counts["segment"] = cnt

        # 6. artikel (seluruh 340 artikel Cloud: 263 aktif + 77 nonaktif termasuk art 50 Cash Outlet)
        if "read-artikel1bl.p" in want:
            cnt = 0
            active_cnt = 0
            for a in cloud_articles:
                dept_no = int(a.get("departement") or 0)
                artnr = int(a.get("artnr") or 0)
                if artnr <= 0:
                    continue
                art_no = str(artnr) if dept_no == 0 else f"D{dept_no}-{artnr}"
                name = str(a.get("bezeich") or art_no).strip()
                dept_name = dept_name_by_no.get(dept_no, f"Dept {dept_no}")
                artart = int(a.get("artart") or 0)
                kind = "PAYMENT" if artart in _PAYMENT_ARTART_CODES else "REVENUE"
                taxable = 1 if (int(a.get("mwst-code") or 0) > 0 or int(a.get("service-code") or 0) > 0) else 0
                unit_price = round(float(a.get("epreis") or 0.0), 2)
                is_active = 1 if bool(a.get("_is_active", True)) else 0
                if is_active:
                    active_cnt += 1
                conn.execute(
                    """INSERT INTO artikel
                       (art_no, name, dept_name, article_kind, taxable, unit_price, source,
                        cloud_artnr, cloud_dept_no, artart, active)
                       VALUES (?, ?, ?, ?, ?, ?, 'VHP Cloud ReadOnly', ?, ?, ?, ?)
                       ON CONFLICT(art_no) DO UPDATE
                       SET name = excluded.name,
                           dept_name = excluded.dept_name,
                           article_kind = excluded.article_kind,
                           taxable = excluded.taxable,
                           unit_price = excluded.unit_price,
                           cloud_artnr = excluded.cloud_artnr,
                           cloud_dept_no = excluded.cloud_dept_no,
                           artart = excluded.artart,
                           active = excluded.active,
                           source = 'VHP Cloud ReadOnly'""",
                    (art_no, name, dept_name, kind, taxable, unit_price, artnr, dept_no, artart, is_active),
                )
                cnt += 1
            if cnt > 0:
                conn.execute("DELETE FROM artikel WHERE source IN ('VHP.xls', 'fo-excel/DRR-SHY.xls', 'Output File.txt', 'local')")
            synced_counts["artikel"] = cnt
            synced_counts["artikel_active"] = active_cnt

        # 6b. Artikel POS murni Cloud dari NiteHist rf=65 + transaksi rf=10
        if sync_pos:
            nh65_rows: list[dict[str, Any]] = []
            for tag_d in ("d1", "d2", "d3"):
                cand65 = w2.get(f"nh_65_{tag_d}", {}).get("NiteHist", [])
                if cand65:
                    nh65_rows = cand65
                    break
            rf65_parsed = _parse_nitehist_rf65(nh65_rows, dept_name_by_no)
            pos_art_entries: dict[str, tuple[Any, ...]] = {}
            for item_p in rf65_parsed["items"]:
                dno = int(item_p["dept_no"])
                anr = int(item_p["art_no"])
                key_art = f"POS-{dno}-{anr}"
                kind = "PAYMENT" if anr >= 9800 else "POS"
                pos_art_entries[key_art] = (
                    key_art,
                    str(item_p["description"] or key_art),
                    str(item_p["department"] or f"Dept {dno}"),
                    kind,
                    0 if kind == "PAYMENT" else 1,
                    float(item_p["unit_price"]),
                    anr,
                    dno,
                    1,
                )

            all_cloud_pos_rows: list[dict[str, Any]] = []
            for dt_p in pos_dates:
                parsed_rf10 = _parse_nitehist_rf10(w2.get(f"nh10_{dt_p}", {}).get("NiteHist", []), dt_p, dept_name_by_no)
                all_cloud_pos_rows.extend(parsed_rf10["items"])
                for tx in parsed_rf10["items"]:
                    dno = int(tx["dept_no"])
                    anr = int(tx["art_no"]) if str(tx["art_no"]).isdigit() else 0
                    if anr <= 0:
                        continue
                    key_art = f"POS-{dno}-{anr}"
                    if key_art not in pos_art_entries:
                        kind = "PAYMENT" if (anr >= 9800 or float(tx["amount"]) < 0) else "POS"
                        qty_v = abs(int(tx["qty"])) or 1
                        up = round(abs(float(tx["amount"])) / qty_v, 2) if float(tx["amount"]) > 0 else 0.0
                        pos_art_entries[key_art] = (
                            key_art,
                            str(tx["description"] or key_art),
                            str(tx["department"] or f"Dept {dno}"),
                            kind,
                            0 if kind == "PAYMENT" else 1,
                            up,
                            anr,
                            dno,
                            1,
                        )

            if pos_art_entries:
                conn.executemany(
                    """INSERT INTO artikel
                       (art_no, name, dept_name, article_kind, taxable, unit_price, source,
                        cloud_artnr, cloud_dept_no, artart, active)
                       VALUES (?, ?, ?, ?, ?, ?, 'VHP Cloud ReadOnly', ?, ?, 0, ?)
                       ON CONFLICT(art_no) DO UPDATE
                       SET name = excluded.name,
                           dept_name = excluded.dept_name,
                           article_kind = excluded.article_kind,
                           taxable = excluded.taxable,
                           unit_price = CASE WHEN excluded.unit_price > 0 THEN excluded.unit_price ELSE artikel.unit_price END,
                           cloud_artnr = excluded.cloud_artnr,
                           cloud_dept_no = excluded.cloud_dept_no,
                           active = excluded.active,
                           source = 'VHP Cloud ReadOnly'""",
                    list(pos_art_entries.values()),
                )
            synced_counts["artikel_pos_cloud"] = len(pos_art_entries)

            conn.execute("DELETE FROM pos_transactions WHERE source = 'VHP Cloud ReadOnly'")
            if all_cloud_pos_rows:
                conn.executemany(
                    """INSERT INTO pos_transactions
                       (tx_date, table_no, bill_no, art_no, description, department, qty, amount,
                        tx_time, operator_id, guest_name, order_taker, room_no, fo_article, source, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, '', 'VHP Cloud ReadOnly', ?)""",
                    [
                        (
                            tx["tx_date"],
                            tx["table_no"],
                            tx["bill_no"],
                            tx["art_no"],
                            tx["description"],
                            tx["department"],
                            tx["qty"],
                            tx["amount"],
                            tx["tx_time"],
                            tx["operator_id"],
                            tx["room_no"],
                            now,
                        )
                        for tx in all_cloud_pos_rows
                    ],
                )
            synced_counts["pos_transactions"] = len(all_cloud_pos_rows)
            synced_counts["pos_history_days"] = len(pos_dates)

        # 7. suppliers (866 pemasok resmi Cloud) & 7b. inv_stores (13 gudang l-lager resmi Cloud)
        if "read-l-lieferant1bl.p" in want or sync_receiving_gl:
            cloud_sup_names: set[str] = set()
            cnt = 0
            for r in w1.get("suppliers", {}).get("t-l-lieferant", []):
                name = str(r.get("firma") or "").strip()
                lief_nr = int(r.get("lief-nr") or 0)
                if name:
                    cloud_sup_names.add(name)
                    conn.execute(
                        """INSERT INTO suppliers (name, source, cloud_lief_nr)
                           VALUES (?, 'VHP Cloud ReadOnly', ?)
                           ON CONFLICT(name) DO UPDATE
                           SET source = 'VHP Cloud ReadOnly',
                               cloud_lief_nr = excluded.cloud_lief_nr""",
                        (name, lief_nr),
                    )
                    cnt += 1
            if cloud_sup_names:
                placeholders = ",".join("?" for _ in cloud_sup_names)
                conn.execute(
                    f"DELETE FROM suppliers WHERE source != 'linux' AND name NOT IN ({placeholders})",
                    tuple(cloud_sup_names),
                )
            synced_counts["suppliers"] = cnt

        if sync_stores:
            store_rows: list[tuple[int, str]] = []
            seen_store_nrs: set[int] = set()
            for st in w1.get("l_lager", {}).get("t-l-lager", []):
                nr = int(st.get("lager-nr") or 0)
                bez = str(st.get("bezeich") or "").strip()
                if nr > 0 and bez and nr not in seen_store_nrs:
                    seen_store_nrs.add(nr)
                    store_rows.append((nr, bez))
            conn.execute("DELETE FROM inv_stores WHERE source = 'VHP Cloud ReadOnly'")
            if store_rows:
                conn.executemany(
                    """INSERT INTO inv_stores (store_no, name, source)
                       VALUES (?, ?, 'VHP Cloud ReadOnly')
                       ON CONFLICT(store_no) DO UPDATE SET name = excluded.name, source = 'VHP Cloud ReadOnly'""",
                    store_rows,
                )
            synced_counts["inv_stores"] = len(store_rows)

        # 8. inv_articles (8.809 item l-artikel + 6 grup l-hauptgrp) & 8b. inv_receivings (RCV To GL jtype=6)
        inv_by_desc_map: dict[str, dict[str, Any]] = {}
        if "read-l-artikelbl.p" in want or sync_receiving_gl:
            hgrp_map: dict[int, str] = {}
            for gno in range(1, 15):
                for g in w1.get(f"hgrp_{gno}", {}).get("t-l-hauptgrp", []):
                    if g.get("endkum") is not None:
                        hgrp_map[int(g["endkum"])] = str(g.get("bezeich") or f"GROUP {g['endkum']}").strip()
            inv_params: list[tuple[Any, ...]] = []
            for item in w1.get("l_artikel", {}).get("t-l-artikel", []):
                artnr = int(item.get("artnr") or 0)
                if artnr <= 0:
                    continue
                desc = str(item.get("bezeich") or str(artnr)).strip()
                unit = str(item.get("masseinheit") or item.get("traubensorte") or "PCS").strip() or "PCS"
                mgrp = hgrp_map.get(int(item.get("endkum") or 0), f"GROUP {item.get('endkum', 0)}")
                ek = float(item.get("ek-aktuell") or 0.0)
                vk = float(item.get("vk-preis") or 0.0)
                last_p = round(ek if ek > 0 else vk, 2)
                inv_params.append((str(artnr), desc, unit, mgrp, last_p, artnr))
                inv_by_desc_map.setdefault(
                    desc.lower(),
                    {"art_no": str(artnr), "description": desc, "unit": unit, "main_group": mgrp, "last_price": last_p},
                )
            conn.executemany(
                """INSERT INTO inv_articles
                   (art_no, description, unit, main_group, last_price, stock_qty, stock_value, source, cloud_artnr)
                   VALUES (?, ?, ?, ?, ?, 0.0, 0.0, 'VHP Cloud ReadOnly', ?)
                   ON CONFLICT(art_no) DO UPDATE
                   SET description = excluded.description,
                       unit = excluded.unit,
                       main_group = excluded.main_group,
                       last_price = CASE WHEN excluded.last_price > 0 THEN excluded.last_price ELSE inv_articles.last_price END,
                       cloud_artnr = excluded.cloud_artnr,
                       source = 'VHP Cloud ReadOnly'""",
                inv_params,
            )
            synced_counts["inv_articles"] = len(inv_params)
            synced_counts["l_hauptgrp"] = len(hgrp_map)

        if sync_receiving_gl:
            if not inv_by_desc_map:
                for r in conn.execute("SELECT art_no, description, unit, main_group, last_price FROM inv_articles").fetchall():
                    inv_by_desc_map.setdefault(str(r["description"]).strip().lower(), dict(r))
            sup_by_liefnr = {
                int(r["cloud_lief_nr"]): str(r["name"])
                for r in conn.execute("SELECT cloud_lief_nr, name FROM suppliers WHERE cloud_lief_nr IS NOT NULL").fetchall()
            }
            gl_acct_by_code: dict[str, str] = {}
            for ac in rcv_fa_accts:
                for a in w3.get(f"glacct_{ac}", {}).get("t-gl-acct", []):
                    code_a = str(a.get("fibukonto") or "").strip()
                    if code_a:
                        gl_acct_by_code[code_a] = str(a.get("bezeich") or "").strip()
            lines_by_jnr: dict[tuple[str, int], list[dict[str, Any]]] = {
                (str(h.get("datum") or ""), int(h["jnr"])): w2.get(
                    f"rcvgl_{str(h.get('datum') or '')}_{int(h['jnr'])}", {}
                ).get("t-gl-journal", [])
                for h in rcv_gl_headers
            }
            parsed_rcv = _parse_rcv_to_gl_lines(
                rcv_gl_headers, lines_by_jnr, inv_by_desc_map, sup_by_liefnr, gl_acct_by_code
            )
            for art_no_x, (desc_x, unit_x, mgrp_x, price_x) in parsed_rcv["extra_articles"].items():
                conn.execute(
                    """INSERT INTO inv_articles
                       (art_no, description, unit, main_group, last_price, stock_qty, stock_value, source)
                       VALUES (?, ?, ?, ?, ?, 0.0, 0.0, 'VHP Cloud ReadOnly')
                       ON CONFLICT(art_no) DO UPDATE
                       SET description = excluded.description,
                           main_group = excluded.main_group,
                           source = 'VHP Cloud ReadOnly'""",
                    (art_no_x, desc_x, unit_x, mgrp_x, price_x),
                )
            conn.execute("DELETE FROM inv_receivings WHERE source = 'VHP Cloud ReadOnly'")
            if parsed_rcv["items"]:
                conn.executemany(
                    """INSERT INTO inv_receivings
                       (receive_date, store_no, art_no, description, unit, unit_price, qty, value,
                        doc_no, delivery_note, operator_id, supplier_name, main_group, source, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VHP Cloud ReadOnly', ?)""",
                    [
                        (
                            it["receive_date"],
                            it["store_no"],
                            it["art_no"],
                            it["description"],
                            it["unit"],
                            it["unit_price"],
                            it["qty"],
                            it["value"],
                            it["doc_no"],
                            it["delivery_note"],
                            it["operator_id"],
                            it["supplier_name"],
                            it["main_group"],
                            now,
                        )
                        for it in parsed_rcv["items"]
                    ],
                )
            reaggregate_inventory_stock(conn)
            synced_counts["inv_receivings"] = parsed_rcv["line_count"]
            synced_counts["inv_receiving_journals"] = parsed_rcv["journal_count"]
            synced_counts["inv_receiving_reconciled"] = int(parsed_rcv["reconciled"])

        # 9. guest, reservation, bill, bill_line — UPSERT idempoten 1:1 (0 duplikat & 0 lompatan ID!)
        if need_res_lines:
            # 9a. Upsert profil tamu untuk seluruh reservasi aktif tanpa menghapus sebelum upsert
            local_gastnr_by_cloud: dict[int, int] = {}
            for gnr in uniq_gastnrs:
                g = guest_profiles.get(gnr, {})
                full_name = _normalize_guest_full_name(g) if g else f"Guest #{gnr}"
                phone = str(g.get("telefon") or g.get("mobil-telefon") or "").strip()
                email = str(g.get("email-adr") or "").strip()
                id_no = str(g.get("ausweis-nr1") or "").strip()
                company = str(g.get("firma") or "").strip()
                nation = str(g.get("nation1") or g.get("land") or "ID").strip() or "ID"
                notes = str(g.get("bemerkung") or "").strip()
                existing_g = conn.execute(
                    "SELECT gastnr FROM guest WHERE cloud_gastnr = ? ORDER BY gastnr ASC LIMIT 1", (gnr,)
                ).fetchone()
                if existing_g:
                    local_gnr = int(existing_g["gastnr"])
                    conn.execute(
                        """UPDATE guest
                           SET full_name = ?, id_number = ?, phone = ?, email = ?, company = ?,
                               nationality = ?, notes = ?, source = 'VHP Cloud ReadOnly', updated_at = ?
                           WHERE gastnr = ?""",
                        (full_name, id_no, phone, email, company, nation, notes, now, local_gnr),
                    )
                else:
                    cur = conn.execute(
                        """INSERT INTO guest
                           (full_name, id_number, phone, email, company, nationality, vip_flag, notes,
                            created_at, updated_at, cloud_gastnr, source)
                           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'VHP Cloud ReadOnly')""",
                        (full_name, id_no, phone, email, company, nation, notes, now, now, gnr),
                    )
                    local_gnr = int(cur.lastrowid)
                local_gastnr_by_cloud[gnr] = local_gnr
            if sync_guests or sync_res:
                synced_counts["guest"] = len(local_gastnr_by_cloud)

            # 9b. Upsert seluruh res-line aktif (ct=77: 100% in-house + reserved, assigned maupun unassigned)
            local_resnr_by_cloud_key: dict[tuple[int, int], int] = {
                (int(r["cloud_resnr"]), int(r["cloud_reslinnr"])): int(r["resnr"])
                for r in conn.execute(
                    "SELECT resnr, cloud_resnr, cloud_reslinnr FROM reservation WHERE cloud_resnr IS NOT NULL AND cloud_reslinnr IS NOT NULL"
                ).fetchall()
            }
            if sync_res or sync_bills:
                valid_rooms = {str(r["room_no"]) for r in conn.execute("SELECT room_no FROM zimmer").fetchall()}
                valid_cats = {str(r["code"]) for r in conn.execute("SELECT code FROM zimkateg").fetchall()}
                fallback_cat_code = next(iter(sorted(valid_cats)), "SRD")
                valid_segs = {str(r["code"]) for r in conn.execute("SELECT code FROM segment").fetchall()}

                active_local_resnrs: set[int] = set()
                inhouse_count = 0
                reserved_count = 0
                for (c_resnr, c_reslinnr), rl in sorted(res_lines_by_key.items()):
                    c_gnr = int(rl.get("gastnrmember") or rl.get("gastnr") or 0)
                    if c_gnr not in local_gastnr_by_cloud:
                        existing_fb = (
                            conn.execute(
                                "SELECT gastnr FROM guest WHERE cloud_gastnr = ? ORDER BY gastnr ASC LIMIT 1",
                                (c_gnr,),
                            ).fetchone()
                            if c_gnr > 0
                            else None
                        )
                        if existing_fb:
                            local_gastnr_by_cloud[c_gnr] = int(existing_fb["gastnr"])
                        else:
                            cur_g = conn.execute(
                                """INSERT INTO guest
                                   (full_name, nationality, created_at, updated_at, cloud_gastnr, source)
                                   VALUES (?, 'ID', ?, ?, ?, 'VHP Cloud ReadOnly')""",
                                (str(rl.get("name") or f"Guest #{c_gnr}").strip(), now, now, c_gnr or None),
                            )
                            local_gastnr_by_cloud[c_gnr] = int(cur_g.lastrowid)
                    local_gnr = local_gastnr_by_cloud[c_gnr]

                    raw_rm = str(rl.get("zinr") or "").strip()
                    room_no: str | None = raw_rm if (raw_rm and raw_rm in valid_rooms) else None
                    cat_code = zikatnr_to_code.get(int(rl.get("zikatnr") or 0), fallback_cat_code)
                    if cat_code not in valid_cats:
                        cat_code = fallback_cat_code

                    hdr = res_headers.get(c_resnr, {})
                    seg_int = int(hdr.get("segmentcode") or 0)
                    seg_code = _format_segment_code(seg_int)
                    if seg_code not in valid_segs:
                        conn.execute(
                            "INSERT OR IGNORE INTO segment (code, name, segment_group, source) VALUES (?, ?, 'OTHER', 'VHP Cloud ReadOnly')",
                            (seg_code, "Unassigned" if seg_int == 0 else f"Segment {seg_code}"),
                        )
                        valid_segs.add(seg_code)

                    active_flag = int(rl.get("active-flag") or 0)
                    status = "CHECKED_IN" if active_flag == 1 else "RESERVED"
                    if status == "CHECKED_IN":
                        inhouse_count += 1
                    else:
                        reserved_count += 1

                    arr_dt = str(rl.get("ankunft") or bdate)
                    dep_dt = str(rl.get("abreise") or arr_dt)
                    adults = max(0, int(rl.get("erwachs") or 1))
                    children = max(0, int(rl.get("kind1") or 0) + int(rl.get("kind2") or 0))
                    room_rate = round(float(rl.get("zipreis") or 0.0), 2)
                    room_qty = max(1, int(rl.get("zimmeranz") or 1))
                    deposit_paid = round(float(hdr.get("depositbez") or 0.0) + float(hdr.get("depositbez2") or 0.0), 2)
                    argt = str(rl.get("arrangement") or "").strip()
                    notes_parts = [f"Cloud resnr={c_resnr}/{c_reslinnr}"]
                    if room_qty > 1:
                        notes_parts.append(f"qty={room_qty}")
                    if deposit_paid > 0:
                        notes_parts.append(f"deposit={deposit_paid:,.0f}")
                    if raw_rm and room_no is None:
                        notes_parts.append(f"cloud_zinr={raw_rm}")
                    if str(rl.get("bemerk") or "").strip():
                        notes_parts.append(str(rl["bemerk"]).strip())
                    notes_str = " | ".join(notes_parts)

                    existing_rnr = local_resnr_by_cloud_key.get((c_resnr, c_reslinnr))
                    if existing_rnr is not None:
                        conn.execute(
                            """UPDATE reservation
                               SET gastnr = ?, room_no = ?, category_code = ?, segment_code = ?,
                                   arrival_date = ?, departure_date = ?, adults = ?, children = ?,
                                   room_rate = ?, status = ?, notes = ?, updated_at = ?,
                                   arrangement = ?, room_qty = ?, deposit_paid = ?, source = 'VHP Cloud ReadOnly'
                               WHERE resnr = ?""",
                            (
                                local_gnr,
                                room_no,
                                cat_code,
                                seg_code,
                                arr_dt,
                                dep_dt,
                                adults,
                                children,
                                room_rate,
                                status,
                                notes_str,
                                now,
                                argt,
                                room_qty,
                                deposit_paid,
                                existing_rnr,
                            ),
                        )
                        local_rnr = existing_rnr
                    else:
                        cur_r = conn.execute(
                            """INSERT INTO reservation
                               (gastnr, room_no, category_code, segment_code, arrival_date, departure_date,
                                adults, children, room_rate, status, notes, created_at, updated_at,
                                cloud_resnr, cloud_reslinnr, arrangement, source, room_qty, deposit_paid)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VHP Cloud ReadOnly', ?, ?)""",
                            (
                                local_gnr,
                                room_no,
                                cat_code,
                                seg_code,
                                arr_dt,
                                dep_dt,
                                adults,
                                children,
                                room_rate,
                                status,
                                notes_str,
                                now,
                                now,
                                c_resnr,
                                c_reslinnr,
                                argt,
                                room_qty,
                                deposit_paid,
                            ),
                        )
                        local_rnr = int(cur_r.lastrowid)
                        local_resnr_by_cloud_key[(c_resnr, c_reslinnr)] = local_rnr
                    active_local_resnrs.add(local_rnr)

                if sync_res:
                    synced_counts["reservation"] = len(active_local_resnrs)
                    synced_counts["reservation_in_house"] = inhouse_count
                    synced_counts["reservation_future"] = reserved_count

            # 9c. Upsert folio in-house (bill) & bill_line secara idempoten (0 duplikat meski ada baris 'linux')
            active_local_bill_ids: set[int] = set()
            if sync_bills:
                bill_cnt = 0
                bline_cnt = 0
                for (c_resnr, c_reslinnr), b in cloud_bills:
                    local_rnr = local_resnr_by_cloud_key.get((c_resnr, c_reslinnr))
                    rl = res_lines_by_key.get((c_resnr, c_reslinnr), {})
                    c_gnr = int(b.get("gastnr") or rl.get("gastnrmember") or rl.get("gastnr") or 0)
                    local_gnr = local_gastnr_by_cloud.get(c_gnr)
                    cloud_rechnr = int(b.get("rechnr") or 0)
                    cloud_billnr = max(1, int(b.get("billnr") or 1))
                    rm = str(b.get("zinr") or rl.get("zinr") or "").strip()
                    cloud_saldo = round(float(b.get("saldo") or 0.0), 2)
                    b_lines = w4.get(f"bline_{cloud_rechnr}", {}).get("t-bill-line", []) if cloud_rechnr > 0 else []

                    total_charges = 0.0
                    total_payments = 0.0
                    parsed_lines: list[tuple[Any, ...]] = []
                    for ln in b_lines:
                        dept_no = int(ln.get("departement") or 0)
                        artnr = int(ln.get("artnr") or 0)
                        art_no = str(artnr) if dept_no == 0 else f"D{dept_no}-{artnr}"
                        artart = artart_by_dept_artnr.get((dept_no, artnr), 0)
                        betrag = round(float(ln.get("betrag") or 0.0), 2)
                        anzahl = float(ln.get("anzahl") or 1.0)
                        epreis = round(float(ln.get("epreis") or 0.0), 2)
                        desc = str(ln.get("bezeich") or art_no).strip()
                        dept_lbl = dept_name_by_no.get(dept_no, f"Dept {dept_no}")
                        tx_dt = str(ln.get("bill-datum") or bdate)
                        op_id = str(ln.get("userinit") or "CLOUD").strip() or "CLOUD"

                        if artart in _PAYMENT_ARTART_CODES:
                            lkind = "PAYMENT"
                            total_payments += -betrag
                            stored_amt = -abs(betrag) if betrag <= 0 else betrag
                        elif artnr == 1000:
                            lkind = "SERVICE"
                            total_charges += betrag
                            stored_amt = betrag
                        elif artnr == 1001:
                            lkind = "TAX"
                            total_charges += betrag
                            stored_amt = betrag
                        else:
                            lkind = "CHARGE"
                            total_charges += betrag
                            stored_amt = betrag
                        parsed_lines.append(
                            (tx_dt, art_no, desc, dept_lbl, lkind, anzahl, epreis, stored_amt, op_id, f"cloud:{cloud_rechnr}")
                        )

                    total_charges = round(total_charges, 2)
                    total_payments = round(total_payments, 2)
                    balance = cloud_saldo if b_lines or cloud_saldo != 0.0 else round(total_charges - total_payments, 2)
                    b_status = "OPEN" if int(b.get("flag") or 0) == 0 else "CLOSED"

                    existing_b = None
                    if cloud_rechnr > 0:
                        existing_b = conn.execute(
                            "SELECT rechnr FROM bill WHERE cloud_rechnr = ? AND source = 'VHP Cloud ReadOnly' ORDER BY rechnr ASC LIMIT 1",
                            (cloud_rechnr,),
                        ).fetchone()
                    if existing_b is None and local_rnr is not None:
                        existing_b = conn.execute(
                            """SELECT rechnr FROM bill
                               WHERE resnr = ? AND cloud_billnr = ? AND source = 'VHP Cloud ReadOnly'
                               ORDER BY rechnr ASC LIMIT 1""",
                            (local_rnr, cloud_billnr),
                        ).fetchone()

                    if existing_b is not None:
                        local_bill_id = int(existing_b["rechnr"])
                        conn.execute(
                            """UPDATE bill
                               SET resnr = ?, gastnr = ?, room_no = ?, status = ?,
                                   cloud_rechnr = ?, cloud_billnr = ?, updated_at = ?
                               WHERE rechnr = ?""",
                            (
                                local_rnr,
                                local_gnr,
                                rm,
                                b_status,
                                cloud_rechnr if cloud_rechnr > 0 else None,
                                cloud_billnr,
                                now,
                                local_bill_id,
                            ),
                        )
                        conn.execute(
                            "DELETE FROM bill_line WHERE rechnr = ? AND source = 'VHP Cloud ReadOnly'",
                            (local_bill_id,),
                        )
                    else:
                        cur_b = conn.execute(
                            """INSERT INTO bill
                               (resnr, gastnr, room_no, status, total_charges, total_payments, balance,
                                created_at, updated_at, cloud_rechnr, source, cloud_billnr)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VHP Cloud ReadOnly', ?)""",
                            (
                                local_rnr,
                                local_gnr,
                                rm,
                                b_status,
                                total_charges,
                                total_payments,
                                balance,
                                now,
                                now,
                                cloud_rechnr if cloud_rechnr > 0 else None,
                                cloud_billnr,
                            ),
                        )
                        local_bill_id = int(cur_b.lastrowid)

                    if parsed_lines:
                        conn.executemany(
                            """INSERT INTO bill_line
                               (rechnr, tx_date, art_no, description, department, line_kind, qty,
                                unit_price, amount, operator_id, reference_no, created_at, source)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VHP Cloud ReadOnly')""",
                            [(local_bill_id, *pl, now) for pl in parsed_lines],
                        )
                        bline_cnt += len(parsed_lines)

                    # Jika ada baris posting lokal 'linux' di atas folio Cloud ini, gabungkan saldonya secara akurat
                    has_local_lines = conn.execute(
                        "SELECT COUNT(*) FROM bill_line WHERE rechnr = ? AND source != 'VHP Cloud ReadOnly'",
                        (local_bill_id,),
                    ).fetchone()[0]
                    if has_local_lines:
                        comb = conn.execute(
                            """SELECT
                                 ROUND(COALESCE(SUM(CASE WHEN line_kind IN ('CHARGE','SERVICE','TAX') THEN amount ELSE 0 END), 0), 2) AS chg,
                                 ROUND(COALESCE(SUM(CASE WHEN line_kind = 'PAYMENT' THEN ABS(amount) ELSE 0 END), 0), 2) AS pay,
                                 ROUND(COALESCE(SUM(amount), 0), 2) AS bal
                               FROM bill_line WHERE rechnr = ?""",
                            (local_bill_id,),
                        ).fetchone()
                        conn.execute(
                            "UPDATE bill SET total_charges = ?, total_payments = ?, balance = ?, updated_at = ? WHERE rechnr = ?",
                            (comb["chg"], comb["pay"], comb["bal"], now, local_bill_id),
                        )
                    else:
                        conn.execute(
                            "UPDATE bill SET total_charges = ?, total_payments = ?, balance = ?, updated_at = ? WHERE rechnr = ?",
                            (total_charges, total_payments, balance, now, local_bill_id),
                        )

                    active_local_bill_ids.add(local_bill_id)
                    bill_cnt += 1

                # Bersihkan folio Cloud yang sudah tidak aktif di Cloud & tidak memiliki baris 'linux'
                if active_local_bill_ids:
                    ph_b = ",".join("?" for _ in active_local_bill_ids)
                    conn.execute(
                        f"""DELETE FROM bill_line
                            WHERE source = 'VHP Cloud ReadOnly'
                              AND rechnr NOT IN ({ph_b})""",
                        tuple(active_local_bill_ids),
                    )
                    conn.execute(
                        f"""DELETE FROM bill
                            WHERE source = 'VHP Cloud ReadOnly'
                              AND rechnr NOT IN ({ph_b})
                              AND rechnr NOT IN (SELECT DISTINCT rechnr FROM bill_line WHERE source != 'VHP Cloud ReadOnly')""",
                        tuple(active_local_bill_ids),
                    )
                else:
                    conn.execute("DELETE FROM bill_line WHERE source = 'VHP Cloud ReadOnly'")
                    conn.execute(
                        """DELETE FROM bill
                           WHERE source = 'VHP Cloud ReadOnly'
                             AND rechnr NOT IN (SELECT DISTINCT rechnr FROM bill_line WHERE source != 'VHP Cloud ReadOnly')"""
                    )
                synced_counts["bill"] = bill_cnt
                synced_counts["bill_line"] = bline_cnt

            # Bersihkan reservasi & profil tamu Cloud yang sudah check-out/batal (FK-safe, transaksi 'linux' tetap utuh)
            if sync_res:
                if active_local_resnrs:
                    ph_r = ",".join("?" for _ in active_local_resnrs)
                    conn.execute(
                        f"""DELETE FROM reservation
                            WHERE source = 'VHP Cloud ReadOnly'
                              AND resnr NOT IN ({ph_r})
                              AND resnr NOT IN (SELECT DISTINCT resnr FROM bill WHERE resnr IS NOT NULL)""",
                        tuple(active_local_resnrs),
                    )
                else:
                    conn.execute(
                        """DELETE FROM reservation
                           WHERE source = 'VHP Cloud ReadOnly'
                             AND resnr NOT IN (SELECT DISTINCT resnr FROM bill WHERE resnr IS NOT NULL)"""
                    )
            if sync_guests or sync_res:
                active_g_ids = set(local_gastnr_by_cloud.values())
                if active_g_ids:
                    ph_g = ",".join("?" for _ in active_g_ids)
                    conn.execute(
                        f"""DELETE FROM guest
                            WHERE source = 'VHP Cloud ReadOnly'
                              AND gastnr NOT IN ({ph_g})
                              AND gastnr NOT IN (SELECT DISTINCT gastnr FROM reservation)
                              AND gastnr NOT IN (SELECT DISTINCT gastnr FROM bill WHERE gastnr IS NOT NULL)""",
                        tuple(active_g_ids),
                    )

        # 10. Snapshot DRR resmi Cloud 1:1 (Night Audit NiteHist rf=93 + rf=85 + segmentstat YTD, atau fallback 9 dept umsatz)
        if need_drr:
            cfg_now = conn.execute("SELECT total_rooms, service_charge_rate, gov_tax_rate FROM hotel_config WHERE id = 1").fetchone()
            avail_rooms = int(cfg_now["total_rooms"]) if cfg_now else 61
            sc_rate = float(cfg_now["service_charge_rate"]) if cfg_now else 0.10
            tax_rate = float(cfg_now["gov_tax_rate"]) if cfg_now else 0.10
            divisor = (1.0 + sc_rate) * (1.0 + tax_rate) if service_taxable else (1.0 + sc_rate + tax_rate)

            # Agregasi segmentstat untuk Yesterday / MTD / YTD
            seg_name_by_int = {
                int(r["code"]): str(r["name"])
                for r in conn.execute("SELECT code, name FROM segment").fetchall()
                if str(r["code"]).isdigit()
            }
            seg_rollup: dict[int, dict[str, float]] = {}
            for key_s, val_s in w2.items():
                if not key_s.startswith("sstat_"):
                    continue
                sc_i = int(key_s.split("_", 1)[1])
                for sr in val_s.get("t-segmentstat", []):
                    dt_s = str(sr.get("datum") or "")
                    lg = float(sr.get("logis") or 0.0)
                    rm_s = float(sr.get("zimmeranz") or 0.0)
                    rec_s = seg_rollup.setdefault(
                        sc_i, {"today": 0.0, "mtd": 0.0, "ytd": 0.0, "rm_today": 0.0, "rm_mtd": 0.0, "rm_ytd": 0.0}
                    )
                    rec_s["ytd"] += lg
                    rec_s["rm_ytd"] += rm_s
                    if dt_s >= mtd_start_iso and dt_s <= drr_report_date:
                        rec_s["mtd"] += lg
                        rec_s["rm_mtd"] += rm_s
                    if dt_s == drr_report_date:
                        rec_s["today"] += lg
                        rec_s["rm_today"] += rm_s

            drr_rows: list[tuple[Any, ...]] = []
            snap_ready = False
            snap_rooms_avail = avail_rooms
            snap_rooms_occ = 0
            snap_occ_pct = 0.0
            snap_adr = 0.0
            snap_nett_today = 0.0
            snap_sc_today = 0.0
            snap_tax_today = 0.0
            snap_gross_today = 0.0
            snap_nett_mtd = 0.0
            snap_nett_ytd = 0.0

            if have_official_nitehist:
                gt85 = rf85_parsed["grand_total"]
                tg93 = rf93_parsed["total_gross"]
                st93 = rf93_parsed["stats"]
                snap_rooms_avail = int(st93.get("SALEABLE ROOMS", (float(avail_rooms), 0.0, 0.0))[0]) or avail_rooms
                snap_rooms_occ = int(st93.get("TOTAL OCCUPIED ROOMS", (0.0, 0.0, 0.0))[0])
                snap_occ_pct = round(st93.get("TOTAL OCCUPANCY IN", (0.0, 0.0, 0.0))[0], 2)
                snap_adr = round(st93.get("AVERAGE RATE (ROOM)", (0.0, 0.0, 0.0))[0], 2)
                snap_gross_today = round(float(tg93[0]), 2)
                snap_nett_today = round(float(gt85["day_net"]), 2)
                snap_sc_today = round(snap_nett_today * sc_rate, 2)
                snap_tax_today = round(snap_gross_today - snap_nett_today - snap_sc_today, 2)
                snap_nett_mtd = round(float(gt85["mtd_net"]), 2)
                snap_nett_ytd = round(float(tg93[2]) / divisor, 2)
                snap_ready = True
            elif all_rev_articles:
                # Fallback penuh lintas seluruh 9 departemen memakai tarif pajak/service masing-masing artikel
                fb_by_dept: dict[int, dict[str, float]] = {}
                fb_articles: list[tuple[int, int, str, float, float, float, float]] = []
                lodging_rooms = 0
                lodging_nett = 0.0
                for a in all_rev_articles:
                    dno = int(a.get("departement") or 0)
                    anr = int(a["artnr"])
                    mc = int(a.get("mwst-code") or 0)
                    svc_c = int(a.get("service-code") or 0)
                    a_vat = vat_rate_by_code.get(mc, 0.0) if mc > 0 else 0.0
                    a_svc = service_rate_by_code.get(svc_c, 0.0) if svc_c > 0 else 0.0
                    a_div = (1.0 + a_svc) * (1.0 + a_vat) if service_taxable else (1.0 + a_svc + a_vat)
                    for u in w3.get(f"ums_{dno}_{anr}", {}).get("t-umsatz", []):
                        amt = round(float(u.get("betrag") or 0.0), 2)
                        qty = int(u.get("anzahl") or 0)
                        if amt == 0.0 and qty == 0:
                            continue
                        a_nett = round(amt / a_div, 2) if a_div > 0 else amt
                        a_sc = round(a_nett * a_svc, 2)
                        a_tx = round(amt - a_nett - a_sc, 2)
                        fb_articles.append((dno, anr, str(a.get("bezeich") or anr).strip(), a_nett, a_sc, a_tx, amt))
                        bd = fb_by_dept.setdefault(dno, {"nett": 0.0, "sc": 0.0, "tax": 0.0, "gross": 0.0})
                        bd["nett"] += a_nett
                        bd["sc"] += a_sc
                        bd["tax"] += a_tx
                        bd["gross"] += amt
                        if dno == 0 and anr == 100:
                            lodging_rooms = qty
                            lodging_nett = a_nett
                if fb_articles:
                    snap_rooms_occ = lodging_rooms
                    snap_occ_pct = round((lodging_rooms / avail_rooms) * 100.0, 2) if avail_rooms > 0 else 0.0
                    snap_adr = round(lodging_nett / lodging_rooms, 2) if lodging_rooms > 0 else 0.0
                    snap_nett_today = round(sum(x[3] for x in fb_articles), 2)
                    snap_sc_today = round(sum(x[4] for x in fb_articles), 2)
                    snap_tax_today = round(sum(x[5] for x in fb_articles), 2)
                    snap_gross_today = round(sum(x[6] for x in fb_articles), 2)
                    snap_nett_mtd = round(sum(v["mtd"] for v in seg_rollup.values()) or snap_nett_today, 2)
                    snap_nett_ytd = round(sum(v["ytd"] for v in seg_rollup.values()) or snap_nett_today, 2)
                    snap_ready = True

            if snap_ready:
                conn.execute(
                    "DELETE FROM drr_snapshots WHERE report_date = ? AND source = 'VHP Cloud ReadOnly'",
                    (drr_report_date,),
                )
                cur_s = conn.execute(
                    """INSERT INTO drr_snapshots
                       (report_date, print_date, source, total_rooms_available, rooms_occupied,
                        occupancy_pct, adr, nett_revenue_today, service_charge_today,
                        gov_tax_today, gross_revenue_today, nett_revenue_mtd, nett_revenue_ytd, created_at)
                       VALUES (?, ?, 'VHP Cloud ReadOnly', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        drr_report_date,
                        bdate,
                        snap_rooms_avail,
                        snap_rooms_occ,
                        snap_occ_pct,
                        snap_adr,
                        snap_nett_today,
                        snap_sc_today,
                        snap_tax_today,
                        snap_gross_today,
                        snap_nett_mtd,
                        snap_nett_ytd,
                        now,
                    ),
                )
                snap_id = int(cur_s.lastrowid)

                if have_official_nitehist:
                    rf85_by_name = {
                        str(d["name"]).strip().lower(): d for d in rf85_parsed["departments"].values()
                    }
                    # Sheet Summary: Revenue per 9 Departemen (Nett Today/MTD/YTD + Service & Tax)
                    row_idx = 1
                    for dep in rf93_parsed["dept_gross"]:
                        d85 = rf85_by_name.get(dep["name"].strip().lower())
                        d_day_net = round(float(d85["day_net"]), 2) if d85 else round(dep["day_gross"] / divisor, 2)
                        d_mtd_net = round(float(d85["mtd_net"]), 2) if d85 else round(dep["mtd_gross"] / divisor, 2)
                        d_ytd_net = round(dep["ytd_gross"] / divisor, 2)
                        d_sc = round(d_day_net * sc_rate, 2)
                        d_tx = round(dep["day_gross"] - d_day_net - d_sc, 2)
                        drr_rows.append(
                            (
                                snap_id,
                                "Summary",
                                "REVENUE SUMMARY",
                                row_idx,
                                f"D{d85['dept_no']}" if d85 else "",
                                dep["name"],
                                d_day_net,
                                0.0,
                                d_mtd_net,
                                0.0,
                                d_ytd_net,
                                0.0,
                                d_sc,
                                d_tx,
                            )
                        )
                        row_idx += 1

                    tg93 = rf93_parsed["total_gross"]
                    drr_rows.extend(
                        [
                            (snap_id, "Summary", "REVENUE SUMMARY", row_idx, "NETT", "Total Nett Revenue", snap_nett_today, 0.0, snap_nett_mtd, 0.0, snap_nett_ytd, 0.0, 0.0, 0.0),
                            (snap_id, "Summary", "REVENUE SUMMARY", row_idx + 1, "SVC", "Service Charge (10%)", snap_sc_today, 0.0, round(snap_nett_mtd * sc_rate, 2), 0.0, round(snap_nett_ytd * sc_rate, 2), 0.0, snap_sc_today, 0.0),
                            (snap_id, "Summary", "REVENUE SUMMARY", row_idx + 2, "TAX", "Government Tax PB1 (10%)", snap_tax_today, 0.0, round(float(tg93[1]) - snap_nett_mtd - round(snap_nett_mtd * sc_rate, 2), 2), 0.0, round(float(tg93[2]) - snap_nett_ytd - round(snap_nett_ytd * sc_rate, 2), 2), 0.0, 0.0, snap_tax_today),
                            (snap_id, "Summary", "REVENUE SUMMARY", row_idx + 3, "GROSS", "Total Gross Revenue", snap_gross_today, 0.0, round(float(tg93[1]), 2), 0.0, round(float(tg93[2]), 2), 0.0, snap_sc_today, snap_tax_today),
                        ]
                    )

                    # Sheet Summary: Statistics (Today / MTD / YTD)
                    st_order = [
                        ("TOTRM", "TOTAL ROOMS", "Total Registered Rooms"),
                        ("AVAIL", "SALEABLE ROOMS", "Rooms Available (Active Sleeping)"),
                        ("OCCPAY", "OCCUPIED PAYING ROOMS", "Occupied Paying Rooms"),
                        ("OCCCMP", "COMPLIMENTARY ROOMS", "Complimentary Rooms"),
                        ("OCC", "TOTAL OCCUPIED ROOMS", "Total Occupied Rooms"),
                        ("OCCPCT", "TOTAL OCCUPANCY IN", "% Occupancy"),
                        ("VAC", "VACANT ROOMS", "Vacant Rooms"),
                        ("OOO", "OUT OF ORDER ROOMS", "Out of Order Rooms"),
                        ("PAX", "PAYING GUESTS", "Paying Guests"),
                        ("ARR", "ARRIVAL GUESTS", "Arrival Guests"),
                        ("DAYUSE", "DAY USE", "Day Use Rooms"),
                        ("LODG", "LODGING TURNOVER", "Lodging Turnover (Nett)"),
                        ("ADR", "AVERAGE RATE (ROOM)", "Average Room Rate (Nett)"),
                        ("ARP", "AVERAGE RATE (PERSON)", "Average Rate per Person (Nett)"),
                    ]
                    s_idx = 30
                    for code_s, key_s, lbl_s in st_order:
                        if key_s in rf93_parsed["stats"]:
                            v_d, v_m, v_y = rf93_parsed["stats"][key_s]
                            drr_rows.append(
                                (snap_id, "Summary", "STATISTICS", s_idx, code_s, lbl_s, round(v_d, 2), 0.0, round(v_m, 2), 0.0, round(v_y, 2), 0.0, 0.0, 0.0)
                            )
                            s_idx += 1

                    # Sheet Summary: Room Types (Today / MTD / YTD)
                    rt_idx = 60
                    for rt in rf93_parsed["room_types"]:
                        drr_rows.append(
                            (snap_id, "Summary", "ROOM TYPE", rt_idx, rt["code"], f"{rt['code']} — Occupied Rooms", rt["day_occ"], 0.0, rt["mtd_occ"], 0.0, rt["ytd_occ"], 0.0, 0.0, 0.0)
                        )
                        drr_rows.append(
                            (snap_id, "Summary", "ROOM TYPE", rt_idx + 1, f"{rt['code']}%", f"{rt['code']} — % Occupancy", rt["day_pct"], 0.0, rt["mtd_pct"], 0.0, rt["ytd_pct"], 0.0, 0.0, 0.0)
                        )
                        rt_idx += 2

                    # Sheet Summary: Market Segments (from segmentstat 2026 YTD)
                    seg_idx = 90
                    for sc_i, vals_s in sorted(seg_rollup.items()):
                        if vals_s["ytd"] == 0.0 and vals_s["mtd"] == 0.0 and vals_s["today"] == 0.0:
                            continue
                        drr_rows.append(
                            (
                                snap_id,
                                "Summary",
                                "SEGMENTS",
                                seg_idx,
                                _format_segment_code(sc_i),
                                seg_name_by_int.get(sc_i, f"Segment {sc_i}"),
                                round(vals_s["today"], 2),
                                0.0,
                                round(vals_s["mtd"], 2),
                                0.0,
                                round(vals_s["ytd"], 2),
                                0.0,
                                0.0,
                                0.0,
                            )
                        )
                        seg_idx += 1

                    # Sheet Articles: Rincian per artikel dari Daily Turnover Report rf=85
                    art_idx = 1
                    for dno in sorted(rf85_parsed["departments"].keys()):
                        dep85 = rf85_parsed["departments"][dno]
                        for art_item in dep85["articles"]:
                            if art_item["day_gross"] == 0.0 and art_item["mtd_gross"] == 0.0:
                                continue
                            a_sc = round(art_item["day_net"] * sc_rate, 2)
                            a_tx = round(art_item["day_gross"] - art_item["day_net"] - a_sc, 2)
                            drr_rows.append(
                                (
                                    snap_id,
                                    "Articles",
                                    f"Dept {dno} — {dep85['name']}",
                                    art_idx,
                                    str(art_item["art_no"]) if dno == 0 else f"D{dno}-{art_item['art_no']}",
                                    art_item["description"],
                                    round(art_item["day_net"], 2),
                                    0.0,
                                    round(art_item["mtd_net"], 2),
                                    0.0,
                                    0.0,
                                    0.0,
                                    a_sc,
                                    a_tx,
                                )
                            )
                            art_idx += 1

                    # Sheet Payments: Settlement, Outstanding & Bank Remittance dari rf=93
                    pay_idx = 1
                    drr_rows.append(
                        (snap_id, "Payments", "OUTSTANDING", pay_idx, "PREV_OUT", "Yesterday Outstanding", round(rf93_parsed["yesterday_outstanding"], 2), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
                    )
                    pay_idx += 1
                    for st_item in rf93_parsed["settlements"]:
                        drr_rows.append(
                            (snap_id, "Payments", "SETTLEMENTS", pay_idx, "", st_item["label"], round(st_item["day"], 2), 0.0, round(st_item["mtd"], 2), 0.0, round(st_item["ytd"], 2), 0.0, 0.0, 0.0)
                        )
                        pay_idx += 1
                    drr_rows.append(
                        (snap_id, "Payments", "OUTSTANDING", pay_idx, "CURR_OUT", "Today Outstanding", round(rf93_parsed["today_outstanding"], 2), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
                    )
                    br_d, br_m, br_y = rf93_parsed["bank_remittance"]
                    drr_rows.append(
                        (snap_id, "Payments", "REMITTANCE", pay_idx + 1, "BANK_REM", "Bank Remittance", round(br_d, 2), 0.0, round(br_m, 2), 0.0, round(br_y, 2), 0.0, 0.0, 0.0)
                    )
                else:
                    # Fallback lines lintas semua 9 departemen
                    drr_rows = [
                        (snap_id, "Summary", "STATISTICS", 1, "AVAIL", "Rooms Available (Active Sleeping)", float(snap_rooms_avail), 0.0, float(snap_rooms_avail), 0.0, float(snap_rooms_avail), 0.0, 0.0, 0.0),
                        (snap_id, "Summary", "STATISTICS", 2, "OCC", "Rooms Occupied", float(snap_rooms_occ), 0.0, float(snap_rooms_occ), 0.0, float(snap_rooms_occ), 0.0, 0.0, 0.0),
                        (snap_id, "Summary", "STATISTICS", 3, "OCCPCT", "% Occupancy", snap_occ_pct, 0.0, snap_occ_pct, 0.0, snap_occ_pct, 0.0, 0.0, 0.0),
                        (snap_id, "Summary", "STATISTICS", 4, "ADR", "Average Room Rate (Nett)", snap_adr, 0.0, snap_adr, 0.0, snap_adr, 0.0, 0.0, 0.0),
                    ]
                    for idx_r, (dno, anr, bez, a_nett, a_sc, a_tx, _amt) in enumerate(fb_articles, start=10):
                        drr_rows.append(
                            (snap_id, "Summary", f"Dept {dno} — {dept_name_by_no.get(dno, dno)}", idx_r, str(anr) if dno == 0 else f"D{dno}-{anr}", bez, a_nett, 0.0, a_nett, 0.0, a_nett, 0.0, a_sc, a_tx)
                        )

                conn.executemany(
                    """INSERT INTO drr_lines
                       (snapshot_id, sheet, section, row_no, code, label, today_actual, today_budget,
                        mtd_actual, mtd_budget, ytd_actual, ytd_budget, service_today, tax_today)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    drr_rows,
                )
                synced_counts["drr_cloud_snapshot"] = 1
                synced_counts["drr_cloud_lines"] = len(drr_rows)
                synced_counts["drr_cloud_source_nitehist"] = 1 if have_official_nitehist else 0

        # Bersihkan seluruh data peninggalan berkas ekspor lokal (Output File.txt, vhpprint.txt, DRR-SHY.xls, VHP.xls)
        purge_stats = purge_local_export_data(conn)

        # Catat jejak provenans sinkronisasi Cloud di import_batches & audit_log
        total_synced = sum(synced_counts.values())
        conn.execute(
            """INSERT OR REPLACE INTO import_batches
               (source_name, source_path, sha256, record_count, reconciled, details_json, imported_at)
               VALUES ('VHP Cloud ReadOnly', ?, 'live-cloud-readonly', ?, 1, ?, ?)""",
            (
                settings.cloud_appserver_url,
                total_synced,
                json.dumps(
                    {
                        "business_date": bdate,
                        "operator_userinit": auth_result["operator_verified"]["userinit"],
                        "synced_counts": synced_counts,
                    }
                ),
                now,
            ),
        )
        conn.execute(
            """INSERT INTO audit_log (event_time, actor, entity, entity_id, action, details_json)
               VALUES (?, ?, 'cloud_sync', 'vhp_cloud', 'CLOUD_READONLY_SYNC_1_TO_1', ?)""",
            (
                now,
                str(auth_result["operator_verified"]["userinit"] or "cloud"),
                json.dumps({"business_date": bdate, "synced_counts": synced_counts}),
            ),
        )
        conn.commit()
        if sum(purge_stats.values()) > 0:
            vacuum_and_checkpoint(conn)
    except Exception:
        conn.rollback()
        raise

    return {
        "synced": True,
        "readonly_enforced": True,
        "appserver_url": settings.cloud_appserver_url,
        "business_date": bdate,
        "operator_verified": auth_result["operator_verified"],
        "local_backup_path": str(backup_path),
        "synced_counts": synced_counts,
        "synced_at": now,
    }


# ---------------------------------------------------------------------------
# Streaming Domain Murni VHP Cloud Read-Only (untuk MCP, REST /api/v1/cloud/stream/*, dan sanghyang-analytics)
# ---------------------------------------------------------------------------


def _parse_stream_date_range(
    conn: sqlite3.Connection,
    settings: Settings,
    date_from: str | None,
    date_to: str | None,
    *,
    default_days: int = 7,
    max_days: int = 62,
) -> tuple[str, list[str]]:
    """Menyelesaikan tanggal bisnis Cloud dan daftar tanggal ISO tervalidasi untuk penarikan stream."""
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    cached_today = cycle_cache.get("today") if cycle_cache is not None else None
    if isinstance(cached_today, str) and cached_today:
        bdate = cached_today
    else:
        today_res = _call_cloud_readonly_batch(conn, settings, [("today", "read-todaybl.p", {})])
        bdate = str(today_res.get("today", {}).get("to-day") or _wib_today_iso())
        if cycle_cache is not None:
            cycle_cache["today"] = bdate
    bdate_obj = date.fromisoformat(bdate)
    default_end = bdate_obj - timedelta(days=1)

    def _iso(val: str | None, label: str, fallback: date) -> date:
        if val is None or not str(val).strip():
            return fallback
        try:
            return date.fromisoformat(str(val).strip())
        except ValueError as exc:
            raise ValidationError(f"Format tanggal {label} tidak valid (gunakan YYYY-MM-DD): {val!r}") from exc

    end_d = _iso(date_to, "date_to", default_end)
    start_d = _iso(date_from, "date_from", end_d - timedelta(days=max(0, default_days - 1)))
    if start_d > end_d:
        raise ValidationError(f"date_from ({start_d.isoformat()}) tidak boleh lebih besar daripada date_to ({end_d.isoformat()}).")
    span = (end_d - start_d).days + 1
    if span > max_days:
        raise ValidationError(
            f"Rentang tanggal ({span} hari) melebihi batas aman {max_days} hari per panggilan stream Cloud."
        )
    dates = [(start_d + timedelta(days=i)).isoformat() for i in range(span)]
    return bdate, dates


def _fetch_cloud_dept_map(conn: sqlite3.Connection, settings: Settings) -> dict[int, str]:
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    if cycle_cache is not None and isinstance(cycle_cache.get("dept_map"), dict):
        return dict(cycle_cache["dept_map"])
    cached = {
        int(r["dept_no"]): str(r["name"])
        for r in conn.execute("SELECT dept_no, name FROM hoteldpt WHERE source = 'VHP Cloud ReadOnly'").fetchall()
    }
    if cached:
        if cycle_cache is not None:
            cycle_cache["dept_map"] = dict(cached)
        return cached
    calls = [(f"dpt_{dno}", "read-hoteldptbl.p", {"deptNo": dno}) for dno in range(31)]
    res = _call_cloud_readonly_batch(conn, settings, calls)
    out: dict[int, str] = {}
    for dno in range(31):
        for r in res.get(f"dpt_{dno}", {}).get("t-hoteldpt", []):
            if r.get("num") is not None and str(r.get("depart") or "").strip():
                out[int(r["num"])] = str(r["depart"]).strip()
    if cycle_cache is not None:
        cycle_cache["dept_map"] = dict(out)
    return out


def _mask_nitehist_lines_pii(lines: list[str]) -> list[str]:
    """Menyamarkan nomor kartu/email bila muncul pada laporan Night Audit mentah."""
    email_re = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
    return [email_re.sub("***@***", ln) for ln in lines]


def _resolve_latest_nitehist_date(
    conn: sqlite3.Connection,
    settings: Settings,
    bdate: str,
    *,
    rf: int = 85,
    max_lookback: int = 4,
) -> str:
    """Menemukan tanggal laporan Night Audit NiteHist terbaru yang sudah selesai dijalankan hotel."""
    bdate_obj = date.fromisoformat(bdate)
    candidates = [(bdate_obj - timedelta(days=i)).isoformat() for i in range(1, max_lookback + 1)]
    calls = [
        (f"probe_{dt}", "read-nitehistbl.p", {"case-type": 2, "int1": int(rf), "int2": 0, "date1": dt, "char1": ""})
        for dt in candidates
    ]
    res = _call_cloud_readonly_batch(conn, settings, calls)
    for dt in candidates:
        if res.get(f"probe_{dt}", {}).get("NiteHist"):
            return dt
    return candidates[0]


def fetch_cloud_fo_turnover(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    report_date: str | None = None,
) -> dict[str, Any]:
    """Menarik laporan F/O Turnover & DRR resmi (NiteHist rf=85 + rf=93 + segmentstat) langsung dari Cloud."""
    bdate, dates = _parse_stream_date_range(conn, settings, report_date, report_date, default_days=1, max_days=1)
    if report_date is None or not str(report_date).strip():
        target_date = _resolve_latest_nitehist_date(conn, settings, bdate, rf=85)
    else:
        target_date = dates[0]
    target_obj = date.fromisoformat(target_date)
    ytd_start = target_obj.replace(month=1, day=1).isoformat()
    mtd_start = target_obj.replace(day=1).isoformat()

    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    cached_seg_rows = (
        cycle_cache.get("segments_ct5_rows")
        if (cycle_cache is not None and isinstance(cycle_cache.get("segments_ct5_rows"), list))
        else None
    )
    w1_calls: list[tuple[str, str, dict[str, Any]]] = [
        ("nh_85", "read-nitehistbl.p", {"case-type": 2, "int1": 85, "int2": 0, "date1": target_date, "char1": ""}),
        ("nh_93", "read-nitehistbl.p", {"case-type": 2, "int1": 93, "int2": 0, "date1": target_date, "char1": ""}),
    ]
    if cached_seg_rows is None:
        w1_calls.append(("segments", "read-segmentbl.p", {"case-type": 5, "segmentNo": 0, "segmName": ""}))
    w1 = _call_cloud_readonly_batch(conn, settings, w1_calls)
    rf85 = _parse_nitehist_rf85(w1.get("nh_85", {}).get("NiteHist", []))
    rf93 = _parse_nitehist_rf93(w1.get("nh_93", {}).get("NiteHist", []))

    seg_rows = cached_seg_rows if cached_seg_rows is not None else w1.get("segments", {}).get("t-segment", [])
    if cached_seg_rows is None and cycle_cache is not None:
        cycle_cache["segments_ct5_rows"] = list(seg_rows)
        seg_cache = cycle_cache.setdefault("fo_segments", {})
        if "seg_map" not in seg_cache:
            seg_map_init: dict[int, str] = {}
            for srow in seg_rows:
                code = int(srow.get("segmentcode") or 0)
                label = str(srow.get("bezeich") or "").strip()
                if code > 0 and label:
                    seg_map_init[code] = label
            seg_cache["seg_map"] = seg_map_init

    seg_names: dict[int, str] = {}
    seg_calls: list[tuple[str, str, dict[str, Any]]] = []
    for s in seg_rows:
        if s.get("segmentcode") is None:
            continue
        sc = int(s["segmentcode"])
        raw_bez = str(s.get("bezeich") or sc).strip()
        seg_names[sc] = raw_bez.split("$$", 1)[1].strip() if "$$" in raw_bez else raw_bez
        seg_calls.append((f"sstat_{sc}", "read-segmentstatbl.p", {"case-type": 1, "int1": sc, "date1": ytd_start, "date2": target_date}))

    w2 = _call_cloud_readonly_batch(conn, settings, seg_calls) if seg_calls else {}
    segments_summary: list[dict[str, Any]] = []
    for sc in sorted(seg_names):
        day_rev = mtd_rev = ytd_rev = 0.0
        day_rm = mtd_rm = ytd_rm = 0
        for row in w2.get(f"sstat_{sc}", {}).get("t-segmentstat", []):
            dt_s = str(row.get("datum") or "")
            lg = float(row.get("logis") or 0.0)
            rm = int(row.get("zimmeranz") or 0)
            ytd_rev += lg
            ytd_rm += rm
            if dt_s >= mtd_start:
                mtd_rev += lg
                mtd_rm += rm
            if dt_s == target_date:
                day_rev += lg
                day_rm += rm
        if ytd_rev != 0.0 or ytd_rm != 0:
            segments_summary.append(
                {
                    "segment_code": _format_segment_code(sc),
                    "segment_name": seg_names[sc],
                    "day_room_revenue": round(day_rev, 2),
                    "mtd_room_revenue": round(mtd_rev, 2),
                    "ytd_room_revenue": round(ytd_rev, 2),
                    "day_rooms": day_rm,
                    "mtd_rooms": mtd_rm,
                    "ytd_rooms": ytd_rm,
                }
            )

    return {
        "stream": "fo_turnover",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "business_date": bdate,
        "report_date": target_date,
        "procedures_used": ["read-todaybl.p", "read-nitehistbl.p(rf=85,93)", "read-segmentbl.p", "read-segmentstatbl.p"],
        "grand_total_turnover": rf85["grand_total"],
        "departments_turnover": list(rf85["departments"].values()),
        "finance_recapitulation": {
            "departments_gross": rf93["dept_gross"],
            "total_gross": rf93["total_gross"],
            "yesterday_outstanding": rf93["yesterday_outstanding"],
            "today_outstanding": rf93["today_outstanding"],
            "settlements": rf93["settlements"],
            "bank_remittance": rf93["bank_remittance"],
            "room_types": rf93["room_types"],
            "statistics": rf93["stats"],
        },
        "segments_ytd": segments_summary,
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def _fetch_cloud_fo_artikel_map(
    conn: sqlite3.Connection,
    settings: Settings,
    dept_nos: set[int],
) -> dict[tuple[int, int], str]:
    """Memetakan (dept_no, artnrfront) -> nama F/O Artikel (bezeich) secara baca-saja via read-artikel1bl.p."""
    target_depts = sorted({0, *dept_nos})
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    cached_depts: set[int] = set()
    art_map: dict[tuple[int, int], str] = {}
    if cycle_cache is not None:
        cached_depts = cycle_cache.setdefault("fo_artikel_depts", set())
        art_map = dict(cycle_cache.setdefault("fo_artikel_map", {}))
    missing_depts = [dno for dno in target_depts if dno not in cached_depts]
    if missing_depts:
        calls: list[tuple[str, str, dict[str, Any]]] = []
        for dno in missing_depts:
            calls.append((f"art_{dno}_t", "read-artikel1bl.p", {"case-type": 5, "dept": dno, "actFlag": True}))
            calls.append((f"art_{dno}_f", "read-artikel1bl.p", {"case-type": 5, "dept": dno, "actFlag": False}))
        res = _call_cloud_readonly_batch(conn, settings, calls)
        for cid in res:
            for row in res[cid].get("t-artikel", []):
                dno = int(row.get("departement") or 0)
                artnr = int(row.get("artnr") or 0)
                bezeich = str(row.get("bezeich") or "").strip()
                if artnr > 0 and bezeich:
                    art_map.setdefault((dno, artnr), bezeich)
        if cycle_cache is not None:
            cached_depts.update(missing_depts)
            cycle_cache["fo_artikel_map"].update(art_map)
    return art_map


def _enrich_pos_categories(
    conn: sqlite3.Connection,
    settings: Settings,
    rows: list[dict[str, Any]],
) -> int:
    """Memperkaya kolom `category` (F/O Artikel) baris POS dengan set-cover bill baca-saja via read-h-journalbl.p."""
    if not rows:
        return 0
    # Kumpulkan pasangan unik (dept_no, art_no) yang butuh pemetaan artnrfront (kecuali transfer art_no=0).
    uncovered: set[tuple[int, int]] = set()
    bills_to_arts: dict[tuple[int, int, str], set[tuple[int, int]]] = {}
    dept_nos: set[int] = set()
    for row in rows:
        dno = int(row.get("dept_no") or 0)
        art_raw = str(row.get("art_no") or "").strip()
        bill_raw = str(row.get("bill_no") or "").strip()
        if not art_raw.isdigit() or int(art_raw) == 0:
            continue
        art_int = int(art_raw)
        dept_nos.add(dno)
        uncovered.add((dno, art_int))
        if bill_raw.isdigit() and int(bill_raw) > 0:
            bkey = (dno, int(bill_raw), str(row.get("tx_date") or ""))
            bills_to_arts.setdefault(bkey, set()).add((dno, art_int))

    # Greedy set-cover: pilih sesedikit mungkin bill representatif untuk mencakup seluruh (dept_no, art_no).
    selected_bills: list[tuple[int, int, str]] = []
    remaining = set(uncovered)
    while remaining and bills_to_arts:
        best_bill = None
        best_cov = 0
        for bkey, arts in bills_to_arts.items():
            cov = len(arts & remaining)
            if cov > best_cov:
                best_cov = cov
                best_bill = bkey
        if best_bill is None or best_cov == 0:
            break
        selected_bills.append(best_bill)
        remaining -= bills_to_arts.pop(best_bill)

    if not selected_bills:
        return 0

    fo_artikel_map = _fetch_cloud_fo_artikel_map(conn, settings, dept_nos)
    hj_calls = [
        (
            f"hj_{idx}",
            "read-h-journalbl.p",
            {"case-type": 1, "billNo": bno, "artNo": 0, "dept": dno, "datum": dt, "waehrungNo": 0},
        )
        for idx, (dno, bno, dt) in enumerate(selected_bills)
    ]
    hj_res = _call_cloud_readonly_batch(conn, settings, hj_calls)
    pos_to_category: dict[tuple[int, int], str] = {}
    for cid in hj_res:
        for hrow in hj_res[cid].get("t-h-journal", []):
            dno = int(hrow.get("departement") or 0)
            artnr = int(hrow.get("artnr") or 0)
            front = int(hrow.get("artnrfront") or 0)
            if artnr <= 0 or front <= 0:
                continue
            label = fo_artikel_map.get((dno, front)) or fo_artikel_map.get((0, front))
            if label:
                pos_to_category.setdefault((dno, artnr), label)

    enriched = 0
    for row in rows:
        dno = int(row.get("dept_no") or 0)
        art_raw = str(row.get("art_no") or "").strip()
        if art_raw.isdigit():
            cat = pos_to_category.get((dno, int(art_raw)))
            if cat:
                row["category"] = cat
                enriched += 1
    return enriched


def _enrich_fo_segments(
    conn: sqlite3.Connection,
    settings: Settings,
    rows: list[dict[str, Any]],
) -> int:
    """Memperkaya kolom `segment` pada baris F/O Journal via read-segmentbl.p + read-billbl.p + read-reservationbl.p (100% baca-saja).

    Mengutamakan `reservation.segmentcode` (jika bill terhubung ke reservasi `resnr > 0`) agar cocok 1:1
    dengan laporan resmi F/O Journal Transaction VHP, lalu jatuh ke `bill.segmentcode` untuk bill non-stay.
    """
    if not rows:
        return 0
    # Hanya bill pendapatan F/O yang butuh segmen (kamar/Front Office art 100-199 atau paket outlet).
    bill_nos: list[int] = sorted(
        {
            int(str(row.get("bill_no") or "").strip())
            for row in rows
            if str(row.get("bill_no") or "").strip().isdigit()
            and int(str(row.get("bill_no") or "").strip()) > 0
            and (
                int(row.get("dept_no") or 0) != 0
                or (str(row.get("art_no") or "").strip().isdigit() and 100 <= int(str(row.get("art_no") or "").strip()) < 200)
            )
        }
    )
    if not bill_nos:
        return 0

    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    seg_cache = cycle_cache.setdefault("fo_segments", {}) if cycle_cache is not None else None
    if seg_cache is not None and isinstance(seg_cache.get("seg_map"), dict):
        seg_map: dict[int, str] = dict(seg_cache["seg_map"])
    else:
        seg_res = _call_cloud_readonly_batch(
            conn,
            settings,
            [("segments", "read-segmentbl.p", {"case-type": 5, "segmentNo": 0, "segmName": ""})],
        )
        seg_map = {}
        for srow in seg_res.get("segments", {}).get("t-segment", []):
            code = int(srow.get("segmentcode") or 0)
            label = str(srow.get("bezeich") or "").strip()
            if code > 0 and label:
                seg_map[code] = label
        if seg_cache is not None:
            seg_cache["seg_map"] = dict(seg_map)

    cached_bill_meta: dict[int, tuple[int, int] | None] = (
        seg_cache.setdefault("bill_meta", {}) if seg_cache is not None else {}
    )
    missing_bills = [bno for bno in bill_nos if bno not in cached_bill_meta]
    bill_meta: dict[int, tuple[int, int]] = {}
    rsv_nos: set[int] = set()
    if missing_bills:
        bill_calls = [
            (f"bill_{bno}", "read-billbl.p", {"case-type": 1, "billNo": bno, "resNo": 0, "reslinNo": 0, "actFlag": 0})
            for bno in missing_bills
        ]
        bill_res = _call_cloud_readonly_batch(conn, settings, bill_calls)
        for bno in missing_bills:
            brows = bill_res.get(f"bill_{bno}", {}).get("t-bill", [])
            if brows:
                entry = (int(brows[0].get("resnr") or 0), int(brows[0].get("segmentcode") or 0))
                cached_bill_meta[bno] = entry
            else:
                cached_bill_meta[bno] = None
    for bno in bill_nos:
        entry = cached_bill_meta.get(bno)
        if entry is not None:
            bill_meta[bno] = entry
            if entry[0] > 0:
                rsv_nos.add(entry[0])

    cached_rsv_seg: dict[int, int] = (
        seg_cache.setdefault("rsv_seg_code", {}) if seg_cache is not None else {}
    )
    missing_rsvs = sorted(rnr for rnr in rsv_nos if rnr not in cached_rsv_seg)
    if missing_rsvs:
        rsv_calls = [
            (f"rsv_{rnr}", "read-reservationbl.p", {"case-type": 1, "rsvNo": rnr, "gastNo": 0, "voucherNo": ""})
            for rnr in missing_rsvs
        ]
        rsv_res = _call_cloud_readonly_batch(conn, settings, rsv_calls)
        for rnr in missing_rsvs:
            rrows = rsv_res.get(f"rsv_{rnr}", {}).get("t-reservation", [])
            cached_rsv_seg[rnr] = int(rrows[0].get("segmentcode") or 0) if rrows else 0
    rsv_seg_code = {rnr: cached_rsv_seg[rnr] for rnr in rsv_nos if cached_rsv_seg.get(rnr, 0) > 0}

    bill_to_segment: dict[str, str] = {}
    for bno, (resnr, bcode) in bill_meta.items():
        preferred = rsv_seg_code.get(resnr, 0) if resnr > 0 else 0
        scode = preferred if preferred in seg_map else bcode
        if scode in seg_map:
            bill_to_segment[str(bno)] = seg_map[scode]

    enriched = 0
    for row in rows:
        bno = str(row.get("bill_no") or "").strip()
        seg = bill_to_segment.get(bno)
        if seg:
            row["segment"] = seg
            enriched += 1
    return enriched


def fetch_cloud_pos_journal(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    include_article_turnover: bool = True,
    include_cancellations: bool = True,
    include_categories: bool = False,
) -> dict[str, Any]:
    """Menarik Restaurant Transaction Journal (NiteHist rf=10 + rf=11 pembatalan + opsional rf=65 & kategori) murni dari VHP Cloud."""
    bdate, dates = _parse_stream_date_range(conn, settings, date_from, date_to, default_days=7, max_days=62)
    if date_to is None or not str(date_to).strip():
        latest_dt = _resolve_latest_nitehist_date(conn, settings, bdate, rf=10)
        end_obj = date.fromisoformat(latest_dt)
        if date_from is None or not str(date_from).strip():
            dates = [(end_obj - timedelta(days=i)).isoformat() for i in range(6, -1, -1)]
        else:
            start_obj = date.fromisoformat(str(date_from).strip())
            if start_obj <= end_obj:
                span = (end_obj - start_obj).days + 1
                if span > 62:
                    raise ValidationError(
                        f"Rentang tanggal ({span} hari) melebihi batas aman 62 hari per panggilan stream Cloud."
                    )
                dates = [(start_obj + timedelta(days=i)).isoformat() for i in range(span)]
    dept_map = _fetch_cloud_dept_map(conn, settings)
    calls: list[tuple[str, str, dict[str, Any]]] = [
        (f"rf10_{dt}", "read-nitehistbl.p", {"case-type": 2, "int1": 10, "int2": 0, "date1": dt, "char1": ""})
        for dt in dates
    ]
    if include_cancellations:
        calls.extend(
            (f"rf11_{dt}", "read-nitehistbl.p", {"case-type": 2, "int1": 11, "int2": 0, "date1": dt, "char1": ""})
            for dt in dates
        )
    if include_article_turnover:
        calls.append(("rf65_last", "read-nitehistbl.p", {"case-type": 2, "int1": 65, "int2": 0, "date1": dates[-1], "char1": ""}))

    res = _call_cloud_readonly_batch(conn, settings, calls, chunk_size=120)
    all_items: list[dict[str, Any]] = []
    all_cancellations: list[dict[str, Any]] = []
    unmatched_total = 0
    by_dept: dict[str, dict[str, Any]] = {}
    by_date: dict[str, dict[str, Any]] = {}
    for dt in dates:
        parsed = _parse_nitehist_rf10(res.get(f"rf10_{dt}", {}).get("NiteHist", []), dt, dept_map)
        unmatched_total += parsed["unmatched_count"]
        for row in parsed["items"]:
            all_items.append(row)
            d_agg = by_dept.setdefault(
                row["department"],
                {"dept_no": row["dept_no"], "department": row["department"], "rows": 0, "qty": 0, "sales": 0.0, "settlements": 0.0, "net": 0.0},
            )
            d_agg["rows"] += 1
            d_agg["qty"] += int(row["qty"])
            amt = float(row["amount"])
            if amt > 0:
                d_agg["sales"] = round(d_agg["sales"] + amt, 2)
            elif amt < 0:
                d_agg["settlements"] = round(d_agg["settlements"] + abs(amt), 2)
            d_agg["net"] = round(d_agg["net"] + amt, 2)

            dt_agg = by_date.setdefault(dt, {"tx_date": dt, "rows": 0, "qty": 0, "sales": 0.0, "settlements": 0.0, "net": 0.0})
            dt_agg["rows"] += 1
            dt_agg["qty"] += int(row["qty"])
            if amt > 0:
                dt_agg["sales"] = round(dt_agg["sales"] + amt, 2)
            elif amt < 0:
                dt_agg["settlements"] = round(dt_agg["settlements"] + abs(amt), 2)
            dt_agg["net"] = round(dt_agg["net"] + amt, 2)

        if include_cancellations:
            parsed_cancel = _parse_nitehist_rf11(res.get(f"rf11_{dt}", {}).get("NiteHist", []), dt, dept_map)
            unmatched_total += parsed_cancel["unmatched_count"]
            all_cancellations.extend(parsed_cancel["items"])

    categories_enriched = 0
    if include_categories:
        categories_enriched = _enrich_pos_categories(conn, settings, [*all_items, *all_cancellations])

    rf65_date = dates[-1]
    rf65_items = (
        _parse_nitehist_rf65(res.get("rf65_last", {}).get("NiteHist", []), dept_map)["items"]
        if include_article_turnover
        else []
    )
    if include_article_turnover and not rf65_items and by_date:
        fallback_dt = max(by_date.keys())
        if fallback_dt != rf65_date:
            rf65_res = _call_cloud_readonly_batch(
                conn,
                settings,
                [("rf65_fb", "read-nitehistbl.p", {"case-type": 2, "int1": 65, "int2": 0, "date1": fallback_dt, "char1": ""})],
            )
            rf65_items = _parse_nitehist_rf65(rf65_res.get("rf65_fb", {}).get("NiteHist", []), dept_map)["items"]
            rf65_date = fallback_dt

    procs_used = ["read-todaybl.p", "read-nitehistbl.p(rf=10,11,65)" if include_cancellations else "read-nitehistbl.p(rf=10,65)"]
    if include_categories:
        procs_used.extend(["read-h-journalbl.p", "read-artikel1bl.p"])

    return {
        "stream": "pos_journal",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "business_date": bdate,
        "date_from": dates[0],
        "date_to": dates[-1],
        "days_queried": len(dates),
        "procedures_used": procs_used,
        "summary": {
            "total_rows": len(all_items),
            "cancellation_rows": len(all_cancellations),
            "categories_enriched": categories_enriched,
            "unmatched_lines": unmatched_total,
            "total_qty": sum(int(x["qty"]) for x in all_items),
            "sales_amount": round(sum(float(x["amount"]) for x in all_items if float(x["amount"]) > 0), 2),
            "settlement_amount": round(sum(abs(float(x["amount"])) for x in all_items if float(x["amount"]) < 0), 2),
            "net_amount": round(sum(float(x["amount"]) for x in all_items), 2),
        },
        "by_department": sorted(by_dept.values(), key=lambda x: x["sales"], reverse=True),
        "by_date": [by_date[d] for d in dates if d in by_date],
        "items": all_items,
        "cancellations": all_cancellations,
        "article_turnover_date": rf65_date if include_article_turnover else None,
        "article_turnover_latest_day": rf65_items,
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


_FO_BILL_TRANSFER_RE = re.compile(r"^\*\d+;\s*\d{2}/\d{2}/\d{2}")


def _reconcile_fo_journal_with_umsatz(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    dates: list[str],
    items: list[dict[str, Any]],
    cancellations: list[dict[str, Any]],
    dept_map: dict[int, str],
) -> list[dict[str, Any]]:
    """Merekonsiliasi F/O Journal NiteHist (rf=50+52) terhadap `umsatz` harian (`read-umsatzbl.p`)
    dan memulihkan baris asli koreksi backdated pasca Night Audit lewat `read-bill-linebl.p`
    (lengkap dengan room_no & bill_no agar room/segment/occupancy tetap akurat 1:1).
    """
    if not dates:
        return []

    rf_totals: dict[tuple[str, int], list[float]] = {}
    desc_by_art: dict[int, str] = {100: "Lodging (Room Revenue)"}
    pairs: set[tuple[str, int]] = {(dt, 100) for dt in dates}
    bills_by_date: dict[str, set[int]] = {}

    for row in [*items, *cancellations]:
        dept_no = int(row.get("dept_no") or 0)
        dept_name = str(row.get("department") or "").strip().lower()
        if dept_no != 0 and dept_name != "front office":
            continue
        dt = str(row.get("tx_date") or "").strip()
        bill_raw = str(row.get("bill_no") or "").strip()
        if dt and bill_raw.isdigit() and int(bill_raw) > 0:
            bills_by_date.setdefault(dt, set()).add(int(bill_raw))
        art_raw = str(row.get("art_no") or "").strip().lstrip("0") or "0"
        if not art_raw.isdigit():
            continue
        art_no = int(art_raw)
        if not (100 <= art_no < 200):
            continue
        desc = str(row.get("description") or "").strip()
        if _FO_BILL_TRANSFER_RE.match(desc):
            continue
        if not dt:
            continue
        if desc and art_no not in desc_by_art:
            desc_by_art[art_no] = desc
        pairs.add((dt, art_no))
        acc = rf_totals.setdefault((dt, art_no), [0.0, 0.0])
        acc[0] += float(row.get("amount") or 0.0)
        acc[1] += float(row.get("qty") or 0.0)

    ordered_pairs = sorted(pairs)
    calls = [
        (f"ums_{dt}_{art_no}", "read-umsatzbl.p", {"case-type": 1, "artNo": art_no, "deptNo": 0, "datum": dt})
        for dt, art_no in ordered_pairs
    ]
    res = _call_cloud_readonly_batch(conn, settings, calls)

    mismatches: list[tuple[str, int, float, int]] = []
    for dt, art_no in ordered_pairs:
        u_rows = [
            r
            for r in res.get(f"ums_{dt}_{art_no}", {}).get("t-umsatz", [])
            if int(r.get("departement") or 0) == 0
            and int(r.get("artnr") or 0) == art_no
            and str(r.get("datum") or "") == dt
        ]
        if not u_rows:
            continue
        u_amt = round(sum(float(r.get("betrag") or 0.0) for r in u_rows), 2)
        u_qty = round(sum(float(r.get("anzahl") or 0.0) for r in u_rows))
        rf_amt, rf_qty = rf_totals.get((dt, art_no), [0.0, 0.0])
        amt_delta = round(u_amt - rf_amt, 2)
        if abs(amt_delta) < 1.0:
            continue
        qty_delta = u_qty - round(rf_qty)
        mismatches.append((dt, art_no, amt_delta, qty_delta))

    if not mismatches:
        return []

    # Pulihkan baris asli koreksi backdated (`sysdate > bill-datum`) melalui read-bill-linebl.p
    # agar room_no, bill_no, dan segment asli ikut tersimpan persis seperti F/O Journal resmi.
    candidate_bills: set[int] = set()
    for dt, _art_no, _amt_delta, _qty_delta in mismatches:
        candidate_bills.update(bills_by_date.get(dt, set()))

    bill_lines_by_bno: dict[int, list[dict[str, Any]]] = {}
    if candidate_bills:
        bl_calls = [
            (f"bl_{bno}", "read-bill-linebl.p", {"case-type": 2, "rechNo": bno, "artNo": 0})
            for bno in sorted(candidate_bills)
        ]
        bl_res = _call_cloud_readonly_batch(conn, settings, bl_calls, chunk_size=120)
        for bno in candidate_bills:
            bill_lines_by_bno[bno] = bl_res.get(f"bl_{bno}", {}).get("t-bill-line", [])

    fo_name = dept_map.get(0, "Front Office")
    adjustments: list[dict[str, Any]] = []
    for dt, art_no, amt_delta, qty_delta in mismatches:
        remaining_amt = amt_delta
        remaining_qty = qty_delta

        backdated_rows: list[dict[str, Any]] = []
        for bno in sorted(bills_by_date.get(dt, set())):
            for bl in bill_lines_by_bno.get(bno, []):
                if int(bl.get("departement") or 0) != 0:
                    continue
                if int(bl.get("artnr") or 0) != art_no:
                    continue
                bdate_str = str(bl.get("bill-datum") or "").strip()
                sysdate_str = str(bl.get("sysdate") or "").strip()
                if bdate_str != dt or not sysdate_str or sysdate_str <= dt:
                    continue
                desc = str(bl.get("bezeich") or desc_by_art.get(art_no, f"Front Office Art {art_no}")).strip()
                if _FO_BILL_TRANSFER_RE.match(desc):
                    continue
                betrag = round(float(bl.get("betrag") or 0.0), 2)
                if abs(betrag) < 0.01:
                    continue
                raw_qty = float(bl.get("anzahl") or 0.0)
                qty_val: int | float = int(raw_qty) if raw_qty.is_integer() else raw_qty
                backdated_rows.append(
                    {
                        "tx_date": dt,
                        "dept_no": 0,
                        "department": fo_name,
                        "room_no": str(bl.get("zinr") or "").strip(),
                        "bill_no": str(int(bl.get("rechnr") or bno)),
                        "art_no": str(art_no),
                        "qty": qty_val,
                        "description": desc,
                        "amount": betrag,
                        "tx_time": "23:59",
                        "operator_id": "BILLLINE",
                    }
                )

        if backdated_rows:
            bl_sum = round(sum(float(r["amount"]) for r in backdated_rows), 2)
            bl_qty = round(sum(float(r["qty"]) for r in backdated_rows))
            if abs(remaining_amt - bl_sum) < abs(remaining_amt):
                adjustments.extend(backdated_rows)
                remaining_amt = round(remaining_amt - bl_sum, 2)
                remaining_qty -= bl_qty

        if abs(remaining_amt) >= 1.0:
            adjustments.append(
                {
                    "tx_date": dt,
                    "dept_no": 0,
                    "department": fo_name,
                    "room_no": "",
                    "bill_no": "",
                    "art_no": str(art_no),
                    "qty": remaining_qty,
                    "description": desc_by_art.get(art_no, f"Front Office Art {art_no}"),
                    "amount": remaining_amt,
                    "tx_time": "23:59",
                    "operator_id": "UMSATZ",
                }
            )
    return adjustments


def fetch_cloud_fo_journal(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    include_cancellations: bool = True,
    include_segments: bool = False,
    reconcile_umsatz: bool = True,
) -> dict[str, Any]:
    """Menarik Front-office Transaction Journal (NiteHist rf=50 + rf=52 pembatalan + rekonsiliasi umsatz + opsional segmen) murni dari VHP Cloud."""
    bdate, dates = _parse_stream_date_range(conn, settings, date_from, date_to, default_days=7, max_days=62)
    if date_to is None or not str(date_to).strip():
        latest_dt = _resolve_latest_nitehist_date(conn, settings, bdate, rf=50)
        end_obj = date.fromisoformat(latest_dt)
        if date_from is None or not str(date_from).strip():
            dates = [(end_obj - timedelta(days=i)).isoformat() for i in range(6, -1, -1)]
        else:
            start_obj = date.fromisoformat(str(date_from).strip())
            if start_obj <= end_obj:
                span = (end_obj - start_obj).days + 1
                if span > 62:
                    raise ValidationError(
                        f"Rentang tanggal ({span} hari) melebihi batas aman 62 hari per panggilan stream Cloud."
                    )
                dates = [(start_obj + timedelta(days=i)).isoformat() for i in range(span)]
    dept_map = _fetch_cloud_dept_map(conn, settings)
    calls = [
        (f"rf50_{dt}", "read-nitehistbl.p", {"case-type": 2, "int1": 50, "int2": 0, "date1": dt, "char1": ""})
        for dt in dates
    ]
    if include_cancellations:
        calls.extend(
            (f"rf52_{dt}", "read-nitehistbl.p", {"case-type": 2, "int1": 52, "int2": 0, "date1": dt, "char1": ""})
            for dt in dates
        )
    res = _call_cloud_readonly_batch(conn, settings, calls, chunk_size=120)
    all_items: list[dict[str, Any]] = []
    all_cancellations: list[dict[str, Any]] = []
    unmatched_total = 0
    for dt in dates:
        parsed = _parse_nitehist_rf50(res.get(f"rf50_{dt}", {}).get("NiteHist", []), dt, dept_map)
        unmatched_total += parsed["unmatched_count"]
        all_items.extend(parsed["items"])
        if include_cancellations:
            parsed_cancel = _parse_nitehist_rf52(res.get(f"rf52_{dt}", {}).get("NiteHist", []), dt, dept_map)
            unmatched_total += parsed_cancel["unmatched_count"]
            all_cancellations.extend(parsed_cancel["items"])

    umsatz_adjustments: list[dict[str, Any]] = []
    if reconcile_umsatz and include_cancellations:
        umsatz_adjustments = _reconcile_fo_journal_with_umsatz(
            conn,
            settings,
            dates=dates,
            items=all_items,
            cancellations=all_cancellations,
            dept_map=dept_map,
        )
        all_cancellations.extend(umsatz_adjustments)

    segments_enriched = 0
    if include_segments:
        segments_enriched = _enrich_fo_segments(conn, settings, [*all_items, *all_cancellations])

    procs_used = ["read-todaybl.p", "read-nitehistbl.p(rf=50,52)" if include_cancellations else "read-nitehistbl.p(rf=50)"]
    if reconcile_umsatz and include_cancellations:
        procs_used.append("read-umsatzbl.p")
        if any(a.get("operator_id") == "BILLLINE" for a in umsatz_adjustments):
            procs_used.append("read-bill-linebl.p")
    if include_segments:
        procs_used.extend(["read-segmentbl.p", "read-billbl.p", "read-reservationbl.p"])

    return {
        "stream": "fo_journal",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "business_date": bdate,
        "date_from": dates[0],
        "date_to": dates[-1],
        "days_queried": len(dates),
        "procedures_used": procs_used,
        "summary": {
            "total_rows": len(all_items),
            "cancellation_rows": len(all_cancellations),
            "umsatz_adjustments": len(umsatz_adjustments),
            "segments_enriched": segments_enriched,
            "unmatched_lines": unmatched_total,
            "charges_amount": round(sum(float(x["amount"]) for x in all_items if float(x["amount"]) > 0), 2),
            "payments_amount": round(sum(abs(float(x["amount"])) for x in all_items if float(x["amount"]) < 0), 2),
            "net_amount": round(sum(float(x["amount"]) for x in all_items), 2),
        },
        "items": all_items,
        "cancellations": all_cancellations,
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def fetch_cloud_receiving_gl(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
) -> dict[str, Any]:
    """Menarik penerimaan barang VHP Cloud 100% baca-saja (RCV To GL jtype=6 + receiving live stock-inlistbl.p).

    - Bila RCV To GL (jtype=6) sudah diposting Accounting untuk tanggal terkait, data RCV To GL dipakai sebagai
      sumber otoritatif (dengan pengayaan kuantitas fisik 1:1 dari stock-inlistbl.p bila cocok).
    - Untuk tanggal/bulan berjalan sebelum RCV To GL diposting, data penerimaan harian langsung dibaca dari
      stock-inlistbl.p (l-op/l-ophis) secara baca-saja agar laporan bulanan dan mingguan langsung terbarui.
    """
    _require_cloud_live_prerequisites(settings)
    op_info = _ensure_cloud_operator_verified(conn, settings)
    op_userinit = str(
        (op_info.get("operator_verified") or {}).get("userinit") or settings.cloud_userinit or ""
    ).strip()
    if not op_userinit:
        raise CloudUpstreamError(
            "Operator VHP Cloud terverifikasi tidak memiliki userinit; "
            "stock-inlistbl.p memerlukan userinit aktif agar data pembelian harian terbaca jujur (Zero Fallback)."
        )

    clean_from: str | None = None
    clean_to: str | None = None
    if date_from:
        try:
            clean_from = date.fromisoformat(date_from.strip()).isoformat()
        except ValueError as exc:
            raise ValidationError(f"Format date_from tidak valid: {date_from!r}") from exc
    if date_to:
        try:
            clean_to = date.fromisoformat(date_to.strip()).isoformat()
        except ValueError as exc:
            raise ValidationError(f"Format date_to tidak valid: {date_to!r}") from exc

    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    gl_snap = (
        cycle_cache.get("gl_snapshot")
        if (cycle_cache is not None and isinstance(cycle_cache.get("gl_snapshot"), dict))
        else None
    )
    cached_today = cycle_cache.get("today") if (cycle_cache is not None and isinstance(cycle_cache.get("today"), str)) else None
    cached_jouhdr = (
        gl_snap["jouhdr_rows"]
        if (gl_snap is not None and isinstance(gl_snap.get("jouhdr_rows"), list))
        else (
            cycle_cache["gl_jouhdr_rows"]
            if (cycle_cache is not None and isinstance(cycle_cache.get("gl_jouhdr_rows"), list))
            else None
        )
    )
    cached_suppliers = (
        cycle_cache["l_suppliers_rows"]
        if (cycle_cache is not None and isinstance(cycle_cache.get("l_suppliers_rows"), list))
        else None
    )
    cached_l_artikel = (
        cycle_cache["l_artikel_rows"]
        if (cycle_cache is not None and isinstance(cycle_cache.get("l_artikel_rows"), list))
        else None
    )
    cached_hgrp_map = (
        cycle_cache["l_hauptgrp_map"]
        if (cycle_cache is not None and isinstance(cycle_cache.get("l_hauptgrp_map"), dict))
        else None
    )

    wave1_calls: list[tuple[str, str, dict[str, Any]]] = []
    if not cached_today:
        wave1_calls.append(("today", "read-todaybl.p", {}))
    if cached_jouhdr is None:
        wave1_calls.append(("gl_jouhdr", "read-gl-jouhdrbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": ""}))
    if cached_suppliers is None:
        wave1_calls.append(("suppliers", "read-l-lieferant1bl.p", {"case-type": 1, "char1": "", "int1": 0}))
    if cached_l_artikel is None:
        wave1_calls.append(("l_artikel", "read-l-artikelbl.p", {"case-type": 3, "zwkum": 0, "artNo": 0, "s-artnr": 0, "s-bezeich": ""}))
    if cached_hgrp_map is None:
        wave1_calls.extend((f"hgrp_{g}", "read-l-hauptgrpbl.p", {"grpNo": g}) for g in range(1, 15))
    stock_in_wave1 = bool(clean_from and clean_to)
    if stock_in_wave1:
        wave1_calls.append(
            (
                "stock_inlist",
                "stock-inlistbl.p",
                {
                    "from-date": clean_from,
                    "to-date": clean_to,
                    "from-lager": 1,
                    "to-lager": 999,
                    "from-art": 0,
                    "to-art": 999999999,
                    "user-init": op_userinit,
                },
            )
        )

    w1 = _call_cloud_readonly_batch(conn, settings, wave1_calls) if wave1_calls else {}
    bdate = cached_today or str(w1.get("today", {}).get("to-day") or "")
    jouhdr_rows = cached_jouhdr if cached_jouhdr is not None else w1.get("gl_jouhdr", {}).get("t-gl-jouhdr", [])
    suppliers_rows = cached_suppliers if cached_suppliers is not None else w1.get("suppliers", {}).get("t-l-lieferant", [])
    l_artikel_rows = cached_l_artikel if cached_l_artikel is not None else w1.get("l_artikel", {}).get("t-l-artikel", [])
    if cached_hgrp_map is not None:
        hgrp_map: dict[int, str] = dict(cached_hgrp_map)
    else:
        hgrp_map = {}
        for g in range(1, 15):
            for row in w1.get(f"hgrp_{g}", {}).get("t-l-hauptgrp", []):
                if row.get("endkum") is not None:
                    hgrp_map[int(row["endkum"])] = str(row.get("bezeich") or f"GROUP {row['endkum']}").strip()
    if cycle_cache is not None:
        if bdate:
            cycle_cache["today"] = bdate
        if cached_jouhdr is None:
            cycle_cache["gl_jouhdr_rows"] = list(jouhdr_rows)
        if cached_suppliers is None:
            cycle_cache["l_suppliers_rows"] = list(suppliers_rows)
        if cached_l_artikel is None:
            cycle_cache["l_artikel_rows"] = list(l_artikel_rows)
        if cached_hgrp_map is None:
            cycle_cache["l_hauptgrp_map"] = dict(hgrp_map)

    j6 = [
        h
        for h in jouhdr_rows
        if int(h.get("jtype") or 0) == 6 and int(h.get("jnr") or 0) > 0
    ]
    if clean_from:
        j6 = [h for h in j6 if str(h.get("datum") or "") >= clean_from]
    if clean_to:
        j6 = [h for h in j6 if str(h.get("datum") or "") <= clean_to]

    eff_live_to = clean_to or (bdate[:10] if len(bdate) >= 10 else None)
    eff_live_from = clean_from or (
        f"{eff_live_to[:7]}-01" if eff_live_to and len(eff_live_to) >= 7 else None
    )

    cached_jlines: dict[str, Any] = (
        dict(gl_snap["jline_res"])
        if (gl_snap is not None and isinstance(gl_snap.get("jline_res"), dict))
        else {}
    )
    calls: list[tuple[str, str, dict[str, Any]]] = [
        (
            f"j_{h['datum']}_{int(h['jnr'])}",
            "read-gl-journal1bl.p",
            {"case-type": 1, "int1": int(h["jnr"]), "date1": h["datum"], "date2": h["datum"]},
        )
        for h in j6
        if _gl_jline_cache_key(str(h["datum"]), int(h["jnr"])) not in cached_jlines
        and f"jl_{int(h['jnr'])}" not in cached_jlines
    ]
    stock_in_wave2 = (not stock_in_wave1) and bool(eff_live_from and eff_live_to)
    if stock_in_wave2:
        calls.append(
            (
                "stock_inlist",
                "stock-inlistbl.p",
                {
                    "from-date": eff_live_from,
                    "to-date": eff_live_to,
                    "from-lager": 1,
                    "to-lager": 999,
                    "from-art": 0,
                    "to-art": 999999999,
                    "user-init": op_userinit,
                },
            )
        )
    w2 = _call_cloud_readonly_batch(conn, settings, calls) if calls else {}
    lines_by_jnr: dict[tuple[str, int], list[dict[str, Any]]] = {}
    for h in j6:
        jnr = int(h["jnr"])
        dt_h = str(h["datum"])
        ck = _gl_jline_cache_key(dt_h, jnr)
        if ck in cached_jlines:
            lines_by_jnr[(dt_h, jnr)] = cached_jlines[ck].get("t-gl-journal", [])
        elif f"jl_{jnr}" in cached_jlines:
            lines_by_jnr[(dt_h, jnr)] = cached_jlines[f"jl_{jnr}"].get("t-gl-journal", [])
        else:
            lines_by_jnr[(dt_h, jnr)] = w2.get(f"j_{dt_h}_{jnr}", {}).get("t-gl-journal", [])

    fa_accts = sorted(
        {
            str(ln.get("fibukonto") or "").strip()
            for h in j6
            for ln in lines_by_jnr.get((str(h["datum"]), int(h["jnr"])), [])
            if float(ln.get("debit") or 0) > 0 and ";&&9;" in str(ln.get("bemerk") or "") and str(ln.get("fibukonto") or "").strip()
        }
    )
    gl_acct_by_code: dict[str, str] = {}
    if gl_snap is not None and isinstance(gl_snap.get("coa_rows"), list):
        for a in gl_snap["coa_rows"]:
            code_a = str(a.get("fibukonto") or "").strip()
            if code_a:
                gl_acct_by_code[code_a] = str(a.get("bezeich") or "").strip()
    missing_fa_accts = [ac for ac in fa_accts if ac not in gl_acct_by_code]
    w3_gl = (
        _call_cloud_readonly_batch(
            conn,
            settings,
            [(f"glacct_{ac}", "read-gl-acctbl.p", {"case-type": 1, "frAcctNo": ac, "toAcctNo": ""}) for ac in missing_fa_accts],
        )
        if missing_fa_accts
        else {}
    )
    for ac in missing_fa_accts:
        for a in w3_gl.get(f"glacct_{ac}", {}).get("t-gl-acct", []):
            code_a = str(a.get("fibukonto") or "").strip()
            if code_a:
                gl_acct_by_code[code_a] = str(a.get("bezeich") or "").strip()

    inv_by_desc: dict[str, dict[str, Any]] = {}
    inv_by_artnr: dict[int, dict[str, Any]] = {}
    for item in l_artikel_rows:
        artnr = int(item.get("artnr") or 0)
        if artnr <= 0:
            continue
        desc = str(item.get("bezeich") or str(artnr)).strip()
        art_meta = {
            "art_no": str(artnr),
            "description": desc,
            "unit": str(item.get("masseinheit") or item.get("traubensorte") or "PCS").strip() or "PCS",
            "main_group": hgrp_map.get(int(item.get("endkum") or 0), f"GROUP {item.get('endkum', 0)}"),
            "last_price": round(float(item.get("ek-aktuell") or item.get("vk-preis") or 0.0), 2),
        }
        inv_by_artnr[artnr] = art_meta
        inv_by_desc.setdefault(desc.lower(), art_meta)
    sup_by_liefnr = {
        int(s["lief-nr"]): str(s["firma"]).strip()
        for s in suppliers_rows
        if s.get("lief-nr") is not None and str(s.get("firma") or "").strip()
    }
    parsed_gl = _parse_rcv_to_gl_lines(j6, lines_by_jnr, inv_by_desc, sup_by_liefnr, gl_acct_by_code)

    live_queried = stock_in_wave1 or stock_in_wave2
    stock_raw_rows = (
        w1.get("stock_inlist", {}).get("stockin-list", [])
        if stock_in_wave1
        else w2.get("stock_inlist", {}).get("stockin-list", [])
        if stock_in_wave2
        else []
    )
    parsed_live = (
        _parse_stock_inlist_lines(
            stock_raw_rows,
            inv_by_artnr,
            date_from=eff_live_from,
            date_to=eff_live_to,
        )
        if live_queried
        else {"items": [], "line_count": 0, "skipped_transfers": 0, "total_value": 0.0}
    )
    merged = _merge_receiving_gl_and_live(parsed_gl, parsed_live, live_queried=live_queried)

    by_supplier: dict[str, dict[str, Any]] = {}
    for it in merged["items"]:
        sa = by_supplier.setdefault(it["supplier_name"], {"supplier_name": it["supplier_name"], "rows": 0, "total_value": 0.0})
        sa["rows"] += 1
        sa["total_value"] = round(sa["total_value"] + float(it["value"]), 2)

    dates_found = sorted({it["receive_date"] for it in merged["items"] if it["receive_date"]})
    procs_used = [
        "read-gl-jouhdrbl.p(ct=4,jtype=6)",
        "read-gl-journal1bl.p(ct=1)",
        "read-l-artikelbl.p",
        "read-l-lieferant1bl.p",
        "read-gl-acctbl.p",
    ]
    if live_queried:
        procs_used.append("stock-inlistbl.p(readonly)")
    return {
        "stream": "inventory_receiving_gl",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "business_date": bdate,
        "date_from": clean_from or (dates_found[0] if dates_found else None),
        "date_to": clean_to or (dates_found[-1] if dates_found else None),
        "procedures_used": procs_used,
        "quantity_note": (
            "Penerimaan barang VHP Cloud baca-saja: otomatis memakai RCV To GL (jtype=6) saat sudah diposting Accounting "
            "dan membaca penerimaan harian live (stock-inlistbl.p) beserta kuantitas fisik untuk tanggal yang belum RCV To GL."
        ),
        "summary": {
            "journal_count": merged["journal_count"],
            "line_count": merged["line_count"],
            "matched_inventory": merged["matched_inventory"],
            "matched_fixed_asset": merged["matched_fixed_asset"],
            "fallback_gl_articles": merged["fallback_gl_articles"],
            "total_debit": merged["total_debit"],
            "total_credit": merged["total_credit"],
            "reconciled": merged["reconciled"],
            "receiving_source": merged["receiving_source"],
            "gl_posted": merged["gl_posted"],
            "gl_inventory_rows": merged["gl_inventory_rows"],
            "live_inventory_rows": merged["live_inventory_rows"],
            "gl_max_date": merged["gl_max_date"],
            "full_period_covered": merged["full_period_covered"],
            "qty_is_physical": merged["qty_is_physical"],
        },
        "by_supplier": sorted(by_supplier.values(), key=lambda x: x["total_value"], reverse=True),
        "items": merged["items"],
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


_LIVE_ROOM_SETUP_KEYS: tuple[str, ...] = (
    "krakatau",
    "krakatau_suite",
    "sanghyang_deluxe",
    "sanghyang_suite",
    "baduy_condo",
    "baduy_suite",
)

_VHP_CAT_CODE_TO_SETUP_TYPE: dict[str, str] = {
    "KV": "krakatau",
    "KVB": "krakatau",
    "KS": "krakatau_suite",
    "SRD": "sanghyang_deluxe",
    "SS": "sanghyang_suite",
    "BC": "baduy_condo",
    "BS": "baduy_suite",
}


def _empty_live_room_counts() -> dict[str, int]:
    return {k: 0 for k in _LIVE_ROOM_SETUP_KEYS}


def _build_live_room_day_from_cloud(
    *,
    ci_date: str,
    categories: list[dict[str, Any]],
    rooms: list[dict[str, Any]],
    outorder_rows: list[dict[str, Any]],
    active_reslines: list[dict[str, Any]],
    day_use_reslines: list[dict[str, Any]],
    segments: list[dict[str, Any]],
    segment_by_resnr: dict[int, int],
) -> dict[str, Any]:
    """Menyusun ringkasan harian okupansi & kapasitas non-OOO live dari tabel VHP aktif (100% bebas PII).

    Selaras 1:1 dengan format `rf=24` (kamar `sleeping=True`, OOO `betriebsnr <= 1` / `zistatus=6`)
    dan `rf=25` (Paid, Day-Use, Compliment, House Use, sharer `resstatus=13`, pax termasuk `gratis`, & room rate).
    """
    cat_by_nr = {
        int(c["zikatnr"]): str(c.get("kurzbez") or "").strip().upper()
        for c in categories
        if c.get("zikatnr") is not None
    }
    seg_info: dict[int, tuple[str, int]] = {}
    for s in segments:
        if s.get("segmentcode") is None:
            continue
        seg_info[int(s["segmentcode"])] = (
            str(s.get("bezeich") or "").strip().upper(),
            int(s.get("betriebsnr") or 0),
        )

    saleable_by_type = _empty_live_room_counts()
    ooo_by_type = _empty_live_room_counts()
    available_by_type = _empty_live_room_counts()
    paid_by_type = _empty_live_room_counts()
    arrivals_by_type = _empty_live_room_counts()
    comp_by_type = _empty_live_room_counts()
    house_use_by_type = _empty_live_room_counts()

    sleeping_setup_by_room: dict[str, str] = {}
    ooo_rooms: set[str] = set()
    for z in rooms:
        rm = str(z.get("zinr") or "").strip()
        if not rm or not bool(z.get("sleeping", False)):
            continue
        code = cat_by_nr.get(int(z.get("zikatnr") or 0), "")
        setup_type = _VHP_CAT_CODE_TO_SETUP_TYPE.get(code)
        if not setup_type:
            continue
        sleeping_setup_by_room[rm] = setup_type
        saleable_by_type[setup_type] += 1
        if int(z.get("zistatus") or 0) == 6:
            ooo_rooms.add(rm)

    for oo in outorder_rows:
        rm = str(oo.get("zinr") or "").strip()
        if rm not in sleeping_setup_by_room:
            continue
        # betriebsnr 0/1 = Out-of-Order (O-O-O); betriebsnr >= 2 = Off-Market / Out-of-Service (bukan O-O-O di rf=24).
        if int(oo.get("betriebsnr") or 0) > 1:
            continue
        gs = str(oo.get("gespstart") or "").strip()[:10]
        ge = str(oo.get("gespende") or "").strip()[:10]
        if (not gs or ci_date >= gs) and (not ge or ci_date <= ge):
            ooo_rooms.add(rm)

    for rm in ooo_rooms:
        st = sleeping_setup_by_room.get(rm)
        if st:
            ooo_by_type[st] += 1

    for k in _LIVE_ROOM_SETUP_KEYS:
        available_by_type[k] = max(0, saleable_by_type[k] - ooo_by_type[k])

    # Gabungkan tamu in-house (active-flag=1, resstatus 6/13) + Day-Use yg sudah checkout di ci_date (active-flag=2, resstatus=8).
    stays: list[dict[str, Any]] = []
    seen_keys: set[tuple[int, int]] = set()
    for rl in active_reslines:
        if int(rl.get("active-flag") or 0) != 1:
            continue
        rstat = int(rl.get("resstatus") or 0)
        if rstat not in (6, 13):
            continue
        arr = str(rl.get("ankunft") or "").strip()[:10]
        dep = str(rl.get("abreise") or "").strip()[:10]
        # Tamu due-out / berangkat hari ini (arr < ci_date dan dep <= ci_date) sudah dihitung pada malam sebelumnya,
        # bukan malam ci_date (hanya overnight dep > ci_date atau Day-Use arr == dep == ci_date yang masuk rf=25 ci_date).
        if arr and dep and dep <= ci_date and arr < ci_date:
            continue
        key = (int(rl.get("resnr") or 0), int(rl.get("reslinnr") or 0))
        if key != (0, 0) and key in seen_keys:
            continue
        seen_keys.add(key)
        stays.append(rl)

    for rl in day_use_reslines:
        if int(rl.get("active-flag") or 0) != 2 or int(rl.get("resstatus") or 0) != 8:
            continue
        arr = str(rl.get("ankunft") or "").strip()[:10]
        dep = str(rl.get("abreise") or "").strip()[:10]
        if arr != ci_date or dep != ci_date:
            continue
        key = (int(rl.get("resnr") or 0), int(rl.get("reslinnr") or 0))
        if key != (0, 0) and key in seen_keys:
            continue
        seen_keys.add(key)
        stays.append(rl)

    # Urutkan primary stay (resstatus != 13) lebih dulu agar sharer (resstatus=13) tidak menggandakan jumlah kamar.
    stays.sort(key=lambda r: (1 if int(r.get("resstatus") or 0) == 13 else 0, int(r.get("resnr") or 0), int(r.get("reslinnr") or 0)))

    unmapped_paid_rooms = 0
    unmapped_house_use_rooms = 0
    paid_total = 0
    day_use_total = 0
    arrivals_total = 0
    stay_over_total = 0
    comp_total = 0
    house_use_total = 0
    paid_pax = 0
    total_pax = 0
    room_revenue_local = 0.0
    counted_primary_rooms: set[str] = set()
    counted_res_rooms: set[tuple[int, str]] = set()

    for rl in stays:
        rstat = int(rl.get("resstatus") or 0)
        is_sharer = rstat == 13
        is_checked_out_du = int(rl.get("active-flag") or 0) == 2 and rstat == 8
        rm = str(rl.get("zinr") or "").strip()
        rnr = int(rl.get("resnr") or 0)
        seg_code = segment_by_resnr.get(rnr, 0)
        seg_label, seg_bnr = seg_info.get(seg_code, ("", 0))
        is_house_use = seg_bnr == 2 or "HOUSE USE" in seg_label
        is_comp = (not is_house_use) and (seg_bnr == 1 or "COMP" in seg_label)

        pax = (
            max(0, int(rl.get("erwachs") or 0))
            + max(0, int(rl.get("kind1") or 0))
            + max(0, int(rl.get("kind2") or 0))
            + max(0, int(rl.get("gratis") or 0))
        )
        raw_anz = rl.get("zimmeranz")
        parsed_anz = 1 if raw_anz is None or raw_anz == "" else max(0, int(raw_anz))
        if (is_sharer and rm and rm in counted_primary_rooms) or (
            is_checked_out_du and rnr > 0 and rm and (rnr, rm) in counted_res_rooms
        ):
            room_qty = 0
        else:
            room_qty = parsed_anz
        rate_val = float(rl.get("zipreis") or 0.0)
        total_pax += pax
        room_revenue_local += rate_val * (1 if (is_sharer or room_qty == 0) else room_qty)

        if not is_house_use:
            paid_pax += pax

        if room_qty <= 0:
            continue
        if rm:
            if not is_checked_out_du:
                counted_primary_rooms.add(rm)
            if rnr > 0:
                counted_res_rooms.add((rnr, rm))

        arr = str(rl.get("ankunft") or "").strip()[:10]
        dep = str(rl.get("abreise") or "").strip()[:10]
        is_day_use = bool(arr and dep and arr == dep)
        is_arrival = arr == ci_date

        # Hanya kamar aktif `sleeping=True` pada 6 tipe tamu yang masuk jatah standarisasi kamar;
        # kamar mess staf (`sleeping=False`, mis. BV 518..521) dihitung ke unmapped agar 1:1 dengan rf=25/rf=24.
        setup_type = sleeping_setup_by_room.get(rm) if rm else None

        if is_house_use:
            house_use_total += room_qty
            if setup_type:
                house_use_by_type[setup_type] += room_qty
            else:
                unmapped_house_use_rooms += room_qty
            continue

        if is_comp:
            comp_total += room_qty
            if setup_type:
                comp_by_type[setup_type] += room_qty
            if is_arrival:
                arrivals_total += room_qty
                if setup_type:
                    arrivals_by_type[setup_type] += room_qty
            else:
                stay_over_total += room_qty
            continue

        paid_total += room_qty
        if is_day_use:
            day_use_total += room_qty
        if setup_type:
            paid_by_type[setup_type] += room_qty
        else:
            unmapped_paid_rooms += room_qty

        if is_arrival:
            arrivals_total += room_qty
            if setup_type:
                arrivals_by_type[setup_type] += room_qty
        else:
            stay_over_total += room_qty

    return {
        "date": ci_date,
        "hotel_ci_date": ci_date,
        "paid_by_type": paid_by_type,
        "arrivals_by_type": arrivals_by_type,
        "comp_by_type": comp_by_type,
        "house_use_by_type": house_use_by_type,
        "saleable_by_type": saleable_by_type,
        "ooo_by_type": ooo_by_type,
        "available_by_type": available_by_type,
        "saleable_total": sum(saleable_by_type.values()),
        "ooo_total": sum(ooo_by_type.values()),
        "available_total": sum(available_by_type.values()),
        "unmapped_paid_rooms": unmapped_paid_rooms,
        "unmapped_house_use_rooms": unmapped_house_use_rooms,
        "paid_total": paid_total,
        "day_use_total": day_use_total,
        "arrivals_total": arrivals_total,
        "stay_over_total": stay_over_total,
        "comp_total": comp_total,
        "house_use_total": house_use_total,
        "paid_pax": paid_pax,
        "total_pax": total_pax,
        "room_revenue_local": round(room_revenue_local, 2),
    }


def fetch_cloud_occupancy_snapshot(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    mask_pii: bool = True,
    demographics_from: str | None = None,
    demographics_to: str | None = None,
) -> dict[str, Any]:
    """Menarik snapshot kamar, kategori, OOO, reservasi aktif (ct=77), dan agregat live hari bisnis aktif (htparam 87)."""
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)
    w1 = _call_cloud_readonly_batch(
        conn,
        settings,
        [
            ("today", "read-todaybl.p", {}),
            ("htp_87", "read-htparambl.p", {"case-type": 1, "paramNo": 87}),
            ("zimkateg", "read-zimkategbl.p", {"case-type": 3, "zikatNo": 0, "shortBez": ""}),
            ("zimmer", "read-zimmerbl.p", {"case-type": 7, "rmNo": "", "zikatNo": 0, "setupNo": 0}),
            ("reslines", "read-res-linebl.p", {"case-type": 77, "resstat": 0, "actFlag": 0, "arrive": None, "depart": None}),
            ("segments", "read-segmentbl.p", {"case-type": 2, "segmentNo": 0, "segmName": ""}),
        ],
    )
    bdate = str(w1.get("today", {}).get("to-day") or "").strip()[:10]
    htp87_rows = w1.get("htp_87", {}).get("t-htparam", [])
    raw_ci_date = str(htp87_rows[0].get("fdate") or "").strip()[:10] if htp87_rows else ""
    ci_date = raw_ci_date if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_ci_date) else bdate

    cats = w1.get("zimkateg", {}).get("t-zimkateg", [])
    cat_by_nr = {int(c["zikatnr"]): str(c.get("kurzbez") or "").strip().upper() for c in cats if c.get("zikatnr") is not None}
    rooms_raw = w1.get("zimmer", {}).get("t-zimmer", [])
    reslines_raw = w1.get("reslines", {}).get("t-res-line", [])
    segments_raw = w1.get("segments", {}).get("t-segment", [])
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    if cycle_cache is not None:
        if bdate:
            cycle_cache["today"] = bdate
        if rooms_raw:
            cycle_cache["zimmer_rows"] = list(rooms_raw)

    rooms_out: list[dict[str, Any]] = []
    hk_summary: dict[str, int] = {}
    sleeping_room_nos: list[str] = []
    for z in rooms_raw:
        zistat = int(z.get("zistatus") or 0)
        hk_st, fo_st = ZISTATUS_MAP.get(zistat, ("VC", "VACANT"))
        hk_summary[hk_st] = hk_summary.get(hk_st, 0) + 1
        rm_no = str(z.get("zinr") or "").strip()
        is_sleeping = bool(z.get("sleeping", True))
        if is_sleeping and rm_no:
            sleeping_room_nos.append(rm_no)
        rooms_out.append(
            {
                "room_no": rm_no,
                "category_code": cat_by_nr.get(int(z.get("zikatnr") or 0), ""),
                "floor": str(z.get("etage") if z.get("etage") is not None else ""),
                "sleeping": is_sleeping,
                "cloud_zistatus": zistat,
                "hk_status": hk_st,
                "fo_status": fo_st,
            }
        )

    res_out: list[dict[str, Any]] = []
    in_house_cnt = 0
    reserved_cnt = 0
    in_house_resnrs: set[int] = set()
    for rl in reslines_raw:
        active_flag = int(rl.get("active-flag") or 0)
        status = "CHECKED_IN" if active_flag == 1 else "RESERVED"
        rm_no = str(rl.get("zinr") or "").strip()
        rnr = int(rl.get("resnr") or 0)
        if status == "CHECKED_IN":
            in_house_cnt += 1
            if rnr > 0:
                in_house_resnrs.add(rnr)
        else:
            reserved_cnt += 1
        raw_name = str(rl.get("name") or "").strip()
        res_out.append(
            {
                "cloud_resnr": rnr,
                "cloud_reslinnr": int(rl.get("reslinnr") or 0),
                "guest_name": mask_guest_name(raw_name) if (mask_pii and raw_name) else raw_name,
                "room_no": rm_no,
                "category_code": cat_by_nr.get(int(rl.get("zikatnr") or 0), ""),
                "arrival_date": str(rl.get("ankunft") or ""),
                "departure_date": str(rl.get("abreise") or ""),
                "adults": int(rl.get("erwachs") or 0),
                "children": int(rl.get("kind1") or 0) + int(rl.get("kind2") or 0),
                "room_qty": int(rl.get("zimmeranz") or 1),
                "room_rate": round(float(rl.get("zipreis") or 0.0), 2),
                "arrangement": str(rl.get("arrangement") or "").strip(),
                "status": status,
            }
        )

    # Wave 2: OOO aktif pada ci_date, Day-Use yg sudah check-out di ci_date (ct=58 FOR EACH), & segmen reservasi in-house.
    live_room_day: dict[str, Any] | None = None
    if ci_date and re.fullmatch(r"\d{4}-\d{2}-\d{2}", ci_date):
        w2_calls: list[tuple[str, str, dict[str, Any]]] = []
        for rm in sorted(set(sleeping_room_nos)):
            w2_calls.append(
                (
                    f"ooo_{rm}",
                    "read-outorderbl.p",
                    {"case-type": 2, "rmNo": rm, "resNo": 0, "ci-date": ci_date, "to-date": ci_date},
                )
            )
            # Gunakan ct=58 (FOR EACH, bukan ct=57 FIND FIRST) untuk semua kamar sleeping agar Day-Use yg
            # check-out di ci_date tetap tertangkap penuh meski paginya ada morning check-out (d-1 -> d),
            # ada sharer Day-Use, atau sorenya ditempati tamu overnight — cocok 1:1 dengan rf=25.
            w2_calls.append(
                (
                    f"du_{rm}",
                    "read-res-linebl.p",
                    {
                        "case-type": 58,
                        "resstat": 8,
                        "actFlag": 2,
                        "rmNo": rm,
                        "arrive": ci_date,
                        "depart": ci_date,
                    },
                )
            )
        for rnr in sorted(in_house_resnrs):
            w2_calls.append(
                (f"rsv_{rnr}", "read-reservationbl.p", {"case-type": 1, "rsvNo": rnr, "gastNo": 0, "voucherNo": ""})
            )

        w2_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, w2_calls)) if w2_calls else {}

        outorder_rows: list[dict[str, Any]] = []
        day_use_reslines: list[dict[str, Any]] = []
        segment_by_resnr: dict[int, int] = {}
        extra_resnrs: set[int] = set()

        for rm in sorted(set(sleeping_room_nos)):
            for oo in w2_res.get(f"ooo_{rm}", {}).get("t-outorder", []):
                outorder_rows.append({**oo, "zinr": str(oo.get("zinr") or rm).strip()})
            for du in w2_res.get(f"du_{rm}", {}).get("t-res-line", []):
                arr = str(du.get("ankunft") or "").strip()[:10]
                dep = str(du.get("abreise") or "").strip()[:10]
                if arr == ci_date and dep == ci_date and int(du.get("active-flag") or 0) == 2 and int(du.get("resstatus") or 0) == 8:
                    day_use_reslines.append(du)
                    du_rnr = int(du.get("resnr") or 0)
                    if du_rnr > 0 and du_rnr not in in_house_resnrs:
                        extra_resnrs.add(du_rnr)

        for rnr in in_house_resnrs:
            r_rows = w2_res.get(f"rsv_{rnr}", {}).get("t-reservation", [])
            if r_rows:
                segment_by_resnr[rnr] = int(r_rows[0].get("segmentcode") or 0)

        if extra_resnrs:
            w3_calls = [
                (f"rsv_{rnr}", "read-reservationbl.p", {"case-type": 1, "rsvNo": rnr, "gastNo": 0, "voucherNo": ""})
                for rnr in sorted(extra_resnrs)
            ]
            w3_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, w3_calls))
            for rnr in extra_resnrs:
                r_rows = w3_res.get(f"rsv_{rnr}", {}).get("t-reservation", [])
                if r_rows:
                    segment_by_resnr[rnr] = int(r_rows[0].get("segmentcode") or 0)

        live_room_day = _build_live_room_day_from_cloud(
            ci_date=ci_date,
            categories=cats,
            rooms=rooms_raw,
            outorder_rows=outorder_rows,
            active_reslines=reslines_raw,
            day_use_reslines=day_use_reslines,
            segments=segments_raw,
            segment_by_resnr=segment_by_resnr,
        )

    out: dict[str, Any] = {
        "stream": "reservations_and_occupancy",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "pii_masked": mask_pii,
        "business_date": bdate,
        "hotel_ci_date": ci_date or bdate,
        "procedures_used": [
            "read-todaybl.p",
            "read-htparambl.p(87)",
            "read-zimkategbl.p(ct=3)",
            "read-zimmerbl.p(ct=7)",
            "read-res-linebl.p(ct=77,58)",
            "read-segmentbl.p(ct=2)",
            "read-outorderbl.p(ct=2)",
            "read-reservationbl.p(ct=1)",
        ],
        "summary": {
            "total_rooms_registered": len(rooms_out),
            "sleeping_rooms": sum(1 for r in rooms_out if r["sleeping"]),
            "room_categories": len(cats),
            "hk_status_counts": hk_summary,
            "active_reservations": len(res_out),
            "in_house": in_house_cnt,
            "reserved_future": reserved_cnt,
        },
        "categories": [
            {
                "zikatnr": int(c.get("zikatnr") or 0),
                "code": str(c.get("kurzbez") or "").strip().upper(),
                "description": str(c.get("bezeichnung") or "").strip(),
                "max_rooms": int(c.get("maxzimanz") or 0),
            }
            for c in cats
        ],
        "rooms": rooms_out,
        "reservations": res_out,
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }
    if live_room_day is not None:
        out["live_room_day"] = live_room_day
    if demographics_from and demographics_to:
        out["guest_demographics"] = fetch_cloud_guest_demographics(
            conn,
            settings,
            date_from=demographics_from,
            date_to=demographics_to,
            prefetched_reslines_active=reslines_raw,
            prefetched_sleeping_rooms=set(sleeping_room_nos),
            prefetched_business_date=bdate,
        )
        out["procedures_used"].extend(
            [
                "read-res-linebl.p(ct=82)",
                "read-guestbl.p(ct=1)",
                "read-nation1bl.p(ct=2)",
                "read-nationbl.p",
            ]
        )
    return out


def _classify_arrangement_group(code: str, description: str) -> str:
    text = f"{code} {description}".upper()
    if any(tok in text for tok in ("AGODA", "TRVL", "TRAVELOKA", "TIKET", "BOOKING", "EXPE", "OTA", "MG", "MGH", "PEGI")):
        return "OTA & Online"
    if any(tok in text for tok in ("CORP", "GOV", "MEET", "MICE", "GATH", "OUTING", "GROUP", "GIT")):
        return "Korporat & Grup"
    if any(tok in text for tok in ("NEW YEAR", "NYE", "NATARU", "LEBARAN", "RAMAD", "XMAS", "NATAL", "PROMO", "DISC", "FLASH", "HOLIDAY")):
        return "Musiman & Promo"
    if any(tok in text for tok in ("BANANA", "BOAT", "SPA", "MASSAGE", "WATERSPORT", "SNORK", "KAYAK", "KARAOKE", "BBQ", "GRILL", "DINNER", "LUNCH", "BREAKFAST", "MEAL")):
        return "Aktivitas, F&B & Spa"
    return "Paket Kamar & Reguler"


def fetch_cloud_domain_catalog(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    prefetched_gl_main: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Menarik katalog menyeluruh seluruh domain operasional VHP Cloud (100% baca-saja, bebas PII, bebas nominal rupiah).

    Mencakup domain VHP Cloud yang melampaui integrasi transaksi harian: departemen hotel, segmen pasar,
    grup segmen, kanal sumber pemesanan, kode tarif, paket/arrangement kamar & aktivitas, artikel billing FO,
    metode pembayaran, divisi operasional FO, grup akun utama GL, katalog laporan Night Audit, dan mata uang.
    """
    if not settings.cloud_readonly:
        raise ForbiddenError("VHP_CLOUD_READONLY wajib aktif untuk fetch_cloud_domain_catalog.")
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    cached = cycle_cache.get("domain_catalog") if cycle_cache is not None else None
    if isinstance(cached, dict):
        return cached

    calls: list[tuple[str, str, dict[str, Any]]] = [
        ("segments", "read-segmentbl.p", {"case-type": 5, "segmentNo": 0, "segmName": ""}),
        ("arrangements", "read-arrangementbl.p", {"case-type": 4, "argtNo": 0, "argtStr": ""}),
        ("fo_articles", "read-artikel1bl.p", {"case-type": 5, "artNo": 0, "dept": 0, "aName": "", "artart": 0, "betriebsNo": 0, "actFlag": True}),
        ("rate_codes", "read-queasybl.p", {"case-type": 3, "intkey": 2, "inpInt1": 0, "inpChar1": ""}),
        ("payment_methods", "read-queasybl.p", {"case-type": 3, "intkey": 9, "inpInt1": 0, "inpChar1": ""}),
        ("fo_divisions", "read-queasybl.p", {"case-type": 3, "intkey": 19, "inpInt1": 0, "inpChar1": ""}),
        ("segment_groups", "read-queasybl.p", {"case-type": 3, "intkey": 26, "inpInt1": 0, "inpChar1": ""}),
        ("night_audit", "read-nightauditbl.p", {"case-type": 1, "int1": 0, "int2": 0, "char1": "", "log1": True}),
        ("currencies", "read-waehrungbl.p", {"case-type": 3, "currBez": "", "currencyNo": 0}),
        *[(f"dpt_{i}", "read-hoteldptbl.p", {"deptNo": i}) for i in range(0, 26)],
        *[(f"src_{i}", "read-sourccodbl.p", {"case-type": 1, "sourceNo": i}) for i in range(1, 26)],
    ]
    if prefetched_gl_main is None:
        calls.append(("gl_main", "read-gl-mainbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": "", "char2": ""}))

    res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, calls))

    hotel_departments: list[dict[str, Any]] = []
    seen_dpt: set[int] = set()
    for i in range(0, 26):
        for r in res.get(f"dpt_{i}", {}).get("t-hoteldpt", []):
            num = int(r.get("num") if r.get("num") is not None else i)
            name = str(r.get("depart") or "").strip()
            if name and num not in seen_dpt:
                seen_dpt.add(num)
                hotel_departments.append({"dept_no": num, "name": name})
    hotel_departments.sort(key=lambda d: d["dept_no"])

    market_segments: list[dict[str, Any]] = []
    for r in res.get("segments", {}).get("t-segment", []):
        name = str(r.get("bezeich") or "").strip()
        if not name:
            continue
        market_segments.append(
            {
                "code": int(r.get("segmentcode") or 0),
                "group": int(r.get("segmentgrup") or 0),
                "name": name,
            }
        )
    market_segments.sort(key=lambda s: (s["code"], s["name"]))

    segment_groups: list[dict[str, Any]] = []
    for r in res.get("segment_groups", {}).get("t-queasy", []):
        name = str(r.get("char3") or r.get("char2") or r.get("char1") or "").strip()
        if name:
            segment_groups.append({"code": int(r.get("number1") or 0), "name": name})
    segment_groups.sort(key=lambda s: (s["code"], s["name"]))

    booking_sources: list[dict[str, Any]] = []
    seen_src: set[int] = set()
    for i in range(1, 26):
        for r in res.get(f"src_{i}", {}).get("t-sourccod", []):
            sc = int(r.get("source-code") or i)
            name = str(r.get("bezeich") or "").strip()
            if name and sc not in seen_src:
                seen_src.add(sc)
                booking_sources.append({"code": sc, "name": name})
    booking_sources.sort(key=lambda s: s["code"])

    rate_codes: list[dict[str, Any]] = []
    seen_rc: set[str] = set()
    for r in res.get("rate_codes", {}).get("t-queasy", []):
        code = str(r.get("char1") or "").strip()
        desc = str(r.get("char2") or "").strip()
        seg_hint = str(r.get("char3") or "").strip().strip(";")
        if not code and not desc:
            continue
        key_rc = (code or desc).upper()
        if key_rc in seen_rc:
            continue
        seen_rc.add(key_rc)
        rate_codes.append({"code": code or desc, "description": desc or code, "segment_hint": seg_hint or None})
    rate_codes.sort(key=lambda rc: rc["code"])

    arr_categories: dict[str, int] = {}
    arr_samples: list[dict[str, str]] = []
    arr_valid = 0
    seen_arr: set[str] = set()
    for r in res.get("arrangements", {}).get("t-arrangement", []):
        code = str(r.get("arrangement") or "").strip()
        desc = str(r.get("argt-bez") or r.get("argt-rgbez") or "").strip()
        if not code and not desc:
            continue
        arr_valid += 1
        cat = _classify_arrangement_group(code, desc)
        arr_categories[cat] = arr_categories.get(cat, 0) + 1
        key_a = f"{code.upper()}|{desc.upper()}"
        if key_a not in seen_arr and len(arr_samples) < 35:
            seen_arr.add(key_a)
            arr_samples.append({"code": code, "description": desc or code, "category": cat})

    fo_articles: list[dict[str, Any]] = []
    for r in res.get("fo_articles", {}).get("t-artikel", []):
        name = str(r.get("bezeich") or "").strip()
        if not name:
            continue
        fo_articles.append(
            {
                "art_no": int(r.get("artnr") or 0),
                "name": name,
                "art_type": int(r.get("artart") or 0),
            }
        )
    fo_articles.sort(key=lambda a: a["art_no"])

    payment_methods: list[str] = []
    for r in res.get("payment_methods", {}).get("t-queasy", []):
        label = str(r.get("char1") or r.get("char2") or r.get("char3") or "").strip()
        if label and label not in payment_methods:
            payment_methods.append(label)

    fo_divisions: list[str] = []
    for r in res.get("fo_divisions", {}).get("t-queasy", []):
        label = str(r.get("char3") or r.get("char2") or r.get("char1") or "").strip()
        if label and label not in fo_divisions:
            fo_divisions.append(label)

    gl_main_rows = prefetched_gl_main if prefetched_gl_main is not None else res.get("gl_main", {}).get("t-gl-main", [])
    gl_main_samples: list[str] = []
    for r in gl_main_rows:
        name = str(r.get("bezeich") or "").strip()
        if name and name not in gl_main_samples:
            gl_main_samples.append(name)
        if len(gl_main_samples) >= 24:
            break

    night_audit_reports: list[dict[str, Any]] = []
    for r in res.get("night_audit", {}).get("t-nightaudit", []):
        title = str(r.get("bezeichnung") or "").strip()
        if not title:
            continue
        night_audit_reports.append(
            {
                "rf": int(r.get("reihenfolge") or r.get("reportnr") or 0),
                "title": title,
            }
        )
    night_audit_reports.sort(key=lambda n: (n["rf"], n["title"]))

    currencies: list[dict[str, str]] = []
    for r in res.get("currencies", {}).get("t-waehrung", []):
        raw_code = str(r.get("wabkurz") or "").strip()
        code = "IDR" if raw_code.lower().rstrip(".") in ("rp", "idr") else raw_code
        name = str(r.get("bezeich") or "").strip()
        if code or name:
            currencies.append({"code": code or name, "name": name or code})

    catalog: dict[str, Any] = {
        "pii_masked": True,
        "hotel_departments": hotel_departments,
        "market_segments": market_segments,
        "segment_groups": segment_groups,
        "booking_sources": booking_sources,
        "rate_codes": rate_codes,
        "arrangements_total": arr_valid,
        "arrangements_by_category": dict(sorted(arr_categories.items())),
        "arrangements_samples": arr_samples,
        "fo_billing_articles_total": len(fo_articles),
        "fo_billing_articles": fo_articles[:50],
        "payment_methods": payment_methods[:20],
        "fo_divisions": fo_divisions[:30],
        "gl_main_groups_total": len(gl_main_rows),
        "gl_main_groups_samples": gl_main_samples,
        "night_audit_reports_total": len(night_audit_reports),
        "night_audit_reports": night_audit_reports[:40],
        "currencies": currencies[:10],
    }
    if cycle_cache is not None:
        cycle_cache["domain_catalog"] = catalog
    return catalog


def fetch_cloud_finance_gl_ar(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    include_coa: bool = True,
    include_journals: bool = True,
    include_ar: bool = True,
    include_domain_catalog: bool = True,
    journal_limit: int = 200,
    mask_pii: bool = True,
) -> dict[str, Any]:
    """Menarik struktur GL (90 grup main + 11 fstype + sampel akun), header jurnal GL aktif, rekap AR, serta katalog domain VHP Cloud baca-saja."""
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    cached_today = cycle_cache.get("today") if cycle_cache is not None else None
    if isinstance(cached_today, str) and cached_today:
        bdate = cached_today
    else:
        today_res = _call_cloud_readonly_batch(conn, settings, [("today", "read-todaybl.p", {})])
        bdate = str(today_res.get("today", {}).get("to-day") or _wib_today_iso())
        if cycle_cache is not None:
            cycle_cache["today"] = bdate
    yesterday_iso = _resolve_latest_nitehist_date(conn, settings, bdate, rf=70) if include_ar else (date.fromisoformat(bdate) - timedelta(days=1)).isoformat()

    calls: list[tuple[str, str, dict[str, Any]]] = []
    if include_coa:
        calls.append(("gl_main", "read-gl-mainbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": "", "char2": ""}))
        calls.append(("gl_fstype", "read-gl-fstypebl.p", {"case-type": 2, "int1": 0, "char1": "", "char2": ""}))
        calls.append(("gl_acct_rev", "read-gl-acctbl.p", {"case-type": 2, "frAcctNo": "", "toAcctNo": "99999999"}))
        calls.append(("gl_acct_ast", "read-gl-acctbl.p", {"case-type": 3, "frAcctNo": "", "toAcctNo": "99999999"}))
        calls.append(("gl_acct_lia", "read-gl-acctbl.p", {"case-type": 4, "frAcctNo": "", "toAcctNo": "99999999"}))
    if include_journals:
        calls.append(("jouhdr", "read-gl-jouhdrbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": ""}))
    if include_ar:
        calls.append(("ar_rf70", "read-nitehistbl.p", {"case-type": 2, "int1": 70, "int2": 0, "date1": yesterday_iso, "char1": ""}))
        calls.append(("ar_rf62", "read-nitehistbl.p", {"case-type": 2, "int1": 62, "int2": 0, "date1": yesterday_iso, "char1": ""}))

    res = _call_cloud_readonly_batch(conn, settings, calls) if calls else {}
    gl_main_rows = _redact_sensitive_outputs(res.get("gl_main", {})).get("t-gl-main", []) if include_coa else []
    gl_fstype_rows = _redact_sensitive_outputs(res.get("gl_fstype", {})).get("t-gl-fstype", []) if include_coa else []
    coa_samples: list[dict[str, Any]] = []
    if include_coa:
        for key_a in ("gl_acct_rev", "gl_acct_ast", "gl_acct_lia"):
            coa_samples.extend(_redact_sensitive_outputs(res.get(key_a, {})).get("t-gl-acct", []))
    jouhdr_rows = _redact_sensitive_outputs(res.get("jouhdr", {})).get("t-gl-jouhdr", []) if include_journals else []
    raw_ar_group_lines = (
        [str(r.get("line") or "") for r in _sort_nitehist_rows(res.get("ar_rf70", {}).get("NiteHist", []))]
        if include_ar
        else []
    )
    raw_ar_transfer_lines = (
        [str(r.get("line") or "") for r in _sort_nitehist_rows(res.get("ar_rf62", {}).get("NiteHist", []))]
        if include_ar
        else []
    )
    ar_group_lines = _mask_nitehist_lines_pii(raw_ar_group_lines) if mask_pii else raw_ar_group_lines
    ar_transfer_lines = _mask_nitehist_lines_pii(raw_ar_transfer_lines) if mask_pii else raw_ar_transfer_lines

    by_jtype: dict[int, int] = {}
    for h in jouhdr_rows:
        jt = int(h.get("jtype") or 0)
        by_jtype[jt] = by_jtype.get(jt, 0) + 1

    lim = max(1, min(int(journal_limit), 2000))
    domain_catalog = (
        fetch_cloud_domain_catalog(
            conn,
            settings,
            prefetched_gl_main=gl_main_rows if include_coa else None,
        )
        if include_domain_catalog
        else None
    )
    out_fin: dict[str, Any] = {
        "stream": "finance_gl_ar",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "pii_masked": mask_pii,
        "business_date": bdate,
        "ar_report_date": yesterday_iso,
        "procedures_used": ["read-todaybl.p", *(c[1] for c in calls)],
        "summary": {
            "gl_main_groups_count": len(gl_main_rows),
            "gl_fstype_count": len(gl_fstype_rows),
            "gl_acct_samples_count": len(coa_samples),
            "gl_journal_headers_total": len(jouhdr_rows),
            "gl_journals_by_jtype": by_jtype,
            "ar_group_balance_lines": len(ar_group_lines),
            "ar_transferred_journal_lines": len(ar_transfer_lines),
        },
        "gl_main_groups": gl_main_rows,
        "gl_fstypes": gl_fstype_rows,
        "gl_acct_samples": coa_samples,
        "gl_journal_headers": jouhdr_rows[:lim],
        "ar_debitor_group_report_rf70": ar_group_lines,
        "ar_transferred_debitors_rf62": ar_transfer_lines,
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }
    if domain_catalog is not None:
        out_fin["domain_catalog"] = domain_catalog
    return out_fin


def fetch_cloud_night_audit_report(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    rf: int,
    report_date: str | None = None,
    mask_pii: bool = True,
) -> dict[str, Any]:
    """Menarik laporan Night Audit NiteHist mana pun (rf=9..93) secara terurut menurut line-nr."""
    if rf <= 0 or rf > 200:
        raise ValidationError(f"Nomor laporan Night Audit rf tidak valid: {rf} (rentang 1..200).")
    bdate, dates = _parse_stream_date_range(conn, settings, report_date, report_date, default_days=1, max_days=1)
    if report_date is None or not str(report_date).strip():
        target_date = _resolve_latest_nitehist_date(conn, settings, bdate, rf=rf)
    else:
        target_date = dates[0]
    res = _call_cloud_readonly_batch(
        conn,
        settings,
        [("nh", "read-nitehistbl.p", {"case-type": 2, "int1": int(rf), "int2": 0, "date1": target_date, "char1": ""})],
    )
    ordered = _sort_nitehist_rows(res.get("nh", {}).get("NiteHist", []))
    raw_lines = [str(item.get("line") or "") for item in ordered]
    lines = _mask_nitehist_lines_pii(raw_lines) if mask_pii else raw_lines
    meta = next((m for m in NIGHT_AUDIT_REPORT_CATALOG if m["rf"] == int(rf)), None)
    return {
        "stream": "night_audit_report",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "pii_masked": mask_pii,
        "business_date": bdate,
        "report_date": target_date,
        "rf": int(rf),
        "report_meta": meta,
        "line_count": len(lines),
        "lines": lines,
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def get_cloud_access_matrix(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    probe_live: bool = False,
) -> dict[str, Any]:
    """Memaparkan matriks katalog lengkap 139 prosedur, batas izin UI vs AppServer, dan probe domain live."""
    catalog = list_cloud_readonly_procedures(conn, limit=500, offset=0)
    by_domain: dict[str, dict[str, Any]] = {}
    for item in catalog["items"]:
        dom = item["domain"]
        entry = by_domain.setdefault(
            dom,
            {"domain": dom, "total": 0, "live_allowed": 0, "blocked_write_risk": 0, "procedures": []},
        )
        entry["total"] += 1
        if item["live_execution_allowed"]:
            entry["live_allowed"] += 1
        else:
            entry["blocked_write_risk"] += 1
        entry["procedures"].append(item["proc_name"])

    operator_access: dict[str, Any] | None = None
    live_domain_probes: list[dict[str, Any]] = []
    if probe_live:
        auth = _ensure_cloud_operator_verified(conn, settings)
        beds_res = _call_cloud_readonly_batch(
            conn,
            settings,
            [
                ("bediener", "read-bedienerlistbl.p", {"case-type": 3, "uname": ""}),
                ("probe_today", "read-todaybl.p", {}),
                ("probe_rooms", "read-zimmerbl.p", {"case-type": 7, "rmNo": "", "zikatNo": 0, "setupNo": 0}),
                ("probe_res", "read-res-linebl.p", {"case-type": 77, "resstat": 0, "actFlag": 0, "arrive": None, "depart": None}),
                ("probe_inv", "read-l-lagerbl.p", {"lagerNo": 1}),
                ("probe_gl_main", "read-gl-mainbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": "", "char2": ""}),
                ("probe_gl_acct", "read-gl-acctbl.p", {"case-type": 2, "frAcctNo": "", "toAcctNo": "99999999"}),
                ("probe_gl_hdr", "read-gl-jouhdrbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": ""}),
                ("probe_ar", "read-debitorbl.p", {"case-type": 1, "artNo": 21, "billNo": 0, "inp-opart": 0, "inp-konto": 0}),
                ("probe_na", "read-nightauditbl.p", {"case-type": 1}),
            ],
        )
        op_init = str(auth["operator_verified"].get("userinit") or "").strip().lower()
        op_perm_stats = None
        top_group_stats = None
        for b in beds_res.get("bediener", {}).get("t-bediener", []):
            perms = str(b.get("permissions") or "")
            active_mods = sum(1 for ch in perms if ch != "0")
            lvl2 = sum(1 for ch in perms if ch == "2")
            rec_p = {
                "user_group": b.get("user-group"),
                "permissions_length": len(perms),
                "windows_ui_active_modules": active_mods,
                "windows_ui_full_level2_modules": lvl2,
            }
            if str(b.get("userinit") or "").strip().lower() == op_init:
                op_perm_stats = {
                    "userinit": b.get("userinit"),
                    "username": b.get("username"),
                    **rec_p,
                }
            if top_group_stats is None or lvl2 > top_group_stats["windows_ui_full_level2_modules"]:
                top_group_stats = rec_p

        operator_access = {
            "active_operator": op_perm_stats or auth["operator_verified"],
            "highest_windows_ui_group_observed": top_group_stats,
            "rbac_architecture_note": (
                "Kolom bediener.permissions (99 karakter) mengatur menu di sisi klien GUI Windows e1-VHP. "
                f"Pada lapis AppServer OpenEdge (54.151.254.231:3101), seluruh {catalog['live_allowed_total']} "
                "prosedur baca-saja aman (termasuk GL COA, GL Journal, AR Debitor, Inventory, POS, Front Office, "
                "dan 22 laporan Night Audit) terbuka secara sah dengan akun pemilik di .env tanpa bypass login; "
                f"{catalog['blocked_write_risk_total']} prosedur berisiko tulis diblokir keras dan "
                "read-gl-acctbl.p dibatasi hanya case-type 1..7."
            ),
        }
        probe_specs = [
            ("Sistem & Tanggal Bisnis", "read-todaybl.p", bool(beds_res.get("probe_today", {}).get("to-day")), 1),
            ("Kamar & Housekeeping", "read-zimmerbl.p", True, len(beds_res.get("probe_rooms", {}).get("t-zimmer", []))),
            ("Front Office & Reservasi", "read-res-linebl.p", True, len(beds_res.get("probe_res", {}).get("t-res-line", []))),
            ("Inventory & Warehouses", "read-l-lagerbl.p", True, len(beds_res.get("probe_inv", {}).get("t-lager", []))),
            ("General Ledger (Main Groups & COA)", "read-gl-mainbl.p+read-gl-acctbl.p", True, len(beds_res.get("probe_gl_main", {}).get("t-gl-main", [])) + len(beds_res.get("probe_gl_acct", {}).get("t-gl-acct", []))),
            ("General Ledger (Journals + RCV To GL)", "read-gl-jouhdrbl.p", True, len(beds_res.get("probe_gl_hdr", {}).get("t-gl-jouhdr", []))),
            ("Cashier, Billing & AR", "read-debitorbl.p", True, len(beds_res.get("probe_ar", {}).get("t-debitor", []))),
            ("Night Audit & DRR", "read-nightauditbl.p", True, len(beds_res.get("probe_na", {}).get("t-nightaudit", []))),
        ]
        for dom_lbl, proc_lbl, ok_flag, rcnt in probe_specs:
            live_domain_probes.append(
                {"domain": dom_lbl, "procedure": proc_lbl, "accessible_readonly": ok_flag, "sample_row_count": rcnt}
            )

    return {
        "source": "VHP Cloud ReadOnly + REA BL/vhpbl.pl",
        "readonly_enforced": True,
        "catalog_summary": {
            "total_read_procedures": catalog["total"],
            "live_execution_allowed": catalog["live_allowed_total"],
            "blocked_write_risk": catalog["blocked_write_risk_total"],
            "blocked_procedures": [
                {"proc_name": k, "reason": v} for k, v in sorted(BLOCKED_WRITE_RISK_READ_PROCEDURES.items())
            ],
            "case_type_restricted_procedures": [
                {
                    "proc_name": k,
                    "allowed_case_types": sorted(v),
                    "reason": CASE_TYPE_SAFETY_NOTES.get(k, ""),
                }
                for k, v in sorted(ALLOWED_CASE_TYPES_BY_PROCEDURE.items())
            ],
            "night_audit_reports": len(NIGHT_AUDIT_REPORT_CATALOG),
        },
        "domains": sorted(by_domain.values(), key=lambda d: (-d["total"], d["domain"])),
        "operator_access": operator_access,
        "live_domain_probes": live_domain_probes,
        "checked_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


_DEPT23_SUNSET_RE = re.compile(r"\b(sunset(?:\s+grill)?|sg)\b", re.IGNORECASE)
_DEPT23_DBC_RE = re.compile(r"\b(dbc|dragon\s*beach(?:\s*club)?|ladies\s*drink|fdj|dj)\b", re.IGNORECASE)
_DEPT23_DBAR_RE = re.compile(r"\b(d'?bar|karaoke)\b", re.IGNORECASE)
_DEPT24_WATERSPORT_ACCTS: frozenset[str] = frozenset({"41324521", "41324529", "41324533", "54024003"})
_DEPT24_WATERSPORT_RE = re.compile(
    r"\b(watersport|water\s*sport|banana\s*boat|donat\s*boat|boat\s*mo+r+ing|jetski|jet\s*ski|snork(?:el|ling)?|canoe|kayak)\b",
    re.IGNORECASE,
)
_JV_INV_HDR_RE = re.compile(r"(?:JV[- ]*INV|JURNAL\s+INVENTORY)", re.IGNORECASE)
_FNB_CORE_COGS_ACCTS: frozenset[str] = frozenset(
    {"51021001", "51021002", "52022001", "52022002", "53023001", "53023002", "57027001", "57027002"}
)
_STOCK_OUT_NUM_RE = re.compile(r"-?\d{1,3}(?:,\d{3})*\.\d{2,3}")
_WAREHOUSE_OUTLET_HINTS: dict[int, str] = {
    5: "room",
    15: "room",
    16: "spa",
    21: "dbistro",
    23: "dbar_karaoke",
    25: "sport_recreation",
    26: "sport_recreation",
    28: "dragon_beach_club",
    29: "sunset_grill",
    31: "banquet",
    40: "laundry",
}


def _match_dept23_single_outlet(text: str) -> str | None:
    """Mencocokkan tepat satu outlet dept=23; teks gabungan/ambigu (mis. 'd'Bar & DBC') dikembalikan None."""
    if not text:
        return None
    has_sg = bool(_DEPT23_SUNSET_RE.search(text))
    has_dbc = bool(_DEPT23_DBC_RE.search(text))
    has_dbar = bool(_DEPT23_DBAR_RE.search(text))
    # Kasus khusus "Event DJ SG" merujuk DJ di Sunset Grill (SG), bukan DBC.
    if has_sg and has_dbc and not re.search(r"\b(dbc|dragon\s*beach)\b", text, re.IGNORECASE):
        has_dbc = False
    hits = [k for k, ok in (("sunset_grill", has_sg), ("dragon_beach_club", has_dbc), ("dbar_karaoke", has_dbar)) if ok]
    return hits[0] if len(hits) == 1 else None


def _classify_gl_outlet_hint(dept_no: int, fibukonto: str, account_name: str, remark: str, header_desc: str) -> str | None:
    """Mengelompokkan outlet dari catatan/akun GL di luar VHP Cloud tanpa menyertakan PII."""
    if dept_no == 23:
        rem = remark.strip()
        if rem:
            matched = _match_dept23_single_outlet(rem)
            if matched is not None:
                return matched
            # Bila remark menyebut lebih dari satu outlet secara eksplisit (mis. "d'Bar & DBC"), tetap di pool bersama.
            if any(rx.search(rem) for rx in (_DEPT23_SUNSET_RE, _DEPT23_DBC_RE, _DEPT23_DBAR_RE)):
                return None
        return _match_dept23_single_outlet(header_desc.strip())
    if dept_no in (24, 25, 29):
        if fibukonto in _DEPT24_WATERSPORT_ACCTS or _DEPT24_WATERSPORT_RE.search(f"{account_name} {remark} {header_desc}"):
            return "watersport"
        # Akun gabungan SR Other Income / Rebate (41324901 / 41324999) menampung WATERSPORT dan FUN GAMES sekaligus di VHP,
        # sehingga dibiarkan None agar dipecah eksak dengan bobot POS di luar VHP Cloud.
        if fibukonto in {"41324901", "41324999"}:
            return None
        return "sport_recreation"
    return None


def _parse_stock_out_amount(line_text: str, doc_no: str) -> float | None:
    """Mengekstrak nominal rupiah dari kolom terformat s pada stock-outlist-btn-gobl.p."""
    text = str(line_text or "").rstrip()
    doc = str(doc_no or "").strip()
    if doc and text.endswith(doc):
        text = text[: -len(doc)]
    nums = _STOCK_OUT_NUM_RE.findall(text)
    if not nums:
        return None
    try:
        return float(nums[-1].replace(",", ""))
    except ValueError:
        return None


def _month_end_iso(ym: str) -> str:
    year = int(ym[:4])
    month = int(ym[5:7])
    if month == 12:
        return f"{year:04d}-12-31"
    next_first = date(year, month + 1, 1)
    return (next_first - timedelta(days=1)).isoformat()


def _parse_htparam_date(row: dict[str, Any] | None) -> str | None:
    if not isinstance(row, dict):
        return None
    val = str(row.get("fdate") or "").strip()
    return val if re.fullmatch(r"\d{4}-\d{2}-\d{2}", val) else None


# Seluruh jtype GL yang dapat menyentuh akun P&L (fs-type 7, 8, 9, 10):
# 0=Memorial/JV-INV, 1=Income Audit (IA), 2=AR, 3=OUT/COMP To GL, 4=AP, 5=Cash/Bank/JV ADJ, 6=RCV To GL, 7=FA Depr.
_PNL_GL_JTYPES: frozenset[int] = frozenset({0, 1, 2, 3, 4, 5, 6, 7})


def _is_active_gl_record(row: dict[str, Any]) -> bool:
    """Header/baris jurnal GL aktif di VHP memiliki activeflag=0 (atau null/tidak diset)."""
    raw = row.get("activeflag")
    if raw is None or raw is False:
        return True
    try:
        return int(raw) == 0
    except (TypeError, ValueError):
        return False


def _gl_jline_cache_key(datum: str, jnr: int) -> str:
    """Kunci unik cache baris jurnal GL berbasis `(datum, jnr)` agar nomor `jnr` lintas tahun tidak saling menimpa."""
    return f"jl_{str(datum).strip()[:10]}_{int(jnr)}"


VHP_PNL_MIN_FISCAL_YEAR = 2026


def _resolve_gl_fiscal_years(
    accts: dict[str, dict[str, Any]] | list[dict[str, Any]],
    acct_close_date: str | None,
    bdate: str,
) -> tuple[int, int, bool]:
    """Menentukan `(actual_fiscal_year, last_yr_fiscal_year, is_post_close_year)` secara adaptif dari data VHP aktual.

    Saat Close Year GL dijalankan di VHP (mis. menutup tahun 2026 sementara `htparam 597` masih `2026-12-31`
    dan `bdate` berada di `2027-01-xx` atau bulan berikutnya, maupun Close Year dini pada akhir Desember),
    VHP menggeser `actual[0..11]` menjadi tahun baru (`2027`, nol atau hanya berisi bulan yang sudah selesai
    pada tahun berjalan) dan memindahkan seluruh 12 bulan tahun lalu (`2026`) ke `last-yr[0..11]`.
    """
    bdate_str = str(bdate)
    bdate_year = int(bdate_str[:4])
    bdate_month = int(bdate_str[5:7]) if len(bdate_str) >= 7 and bdate_str[5:7].isdigit() else 1
    future_start_idx = max(1, min(11, bdate_month - 1))
    clean_close = str(acct_close_date or "").strip()
    has_close_date = bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}", clean_close))
    close_year = int(clean_close[:4]) if has_close_date else None
    close_month = int(clean_close[5:7]) if has_close_date else None

    rows = accts.values() if isinstance(accts, dict) else accts
    last_yr_pnl_months: set[int] = set()
    last_yr_has_dec = False
    actual_all_zero = True
    actual_future_months_zero = True
    actual_dec_zero = True

    for row in rows:
        fs = int(row.get("fs-type") or 0)
        if fs not in (7, 8, 9, 10):
            continue
        actuals = row.get("actual") or []
        last_yrs = row.get("last-yr") or []
        for m_idx in range(12):
            a_val = float(actuals[m_idx] or 0.0) if m_idx < len(actuals) and actuals[m_idx] is not None else 0.0
            if abs(a_val) >= 0.005:
                actual_all_zero = False
                if m_idx >= future_start_idx:
                    actual_future_months_zero = False
                if m_idx == 11:
                    actual_dec_zero = False
            ly_val = float(last_yrs[m_idx] or 0.0) if m_idx < len(last_yrs) and last_yrs[m_idx] is not None else 0.0
            if abs(ly_val) >= 0.005:
                last_yr_pnl_months.add(m_idx)
                if m_idx == 11:
                    last_yr_has_dec = True

    has_significant_last_yr_pnl = len(last_yr_pnl_months) >= 2 or (len(last_yr_pnl_months) >= 1 and last_yr_has_dec)
    has_any_last_yr_pnl = len(last_yr_pnl_months) >= 1
    shifted_signal = (actual_all_zero and has_any_last_yr_pnl) or (
        actual_future_months_zero and has_significant_last_yr_pnl
    )

    if close_year is not None and bdate_year > close_year:
        # Close Year normal pasca Close Month Desember (`close_month == 12`, termasuk bila htparam 597 tertinggal
        # hingga bulan-bulan berikutnya di tahun baru) atau seluruh actual[0..11] sudah di-reset nol sementara
        # last-yr berisi tahun penuh (termasuk Desember).
        if (
            close_month == 12
            and shifted_signal
            and (not last_yr_has_dec or actual_dec_zero)
        ) or (actual_all_zero and has_significant_last_yr_pnl and last_yr_has_dec):
            actual_fiscal_year = close_year + 1
            return actual_fiscal_year, actual_fiscal_year - 1, True

    if (
        close_year is not None
        and close_year == bdate_year
        and close_month == 12
        and actual_all_zero
        and has_significant_last_yr_pnl
        and last_yr_has_dec
    ):
        # Close Year dini pada akhir Desember tahun berjalan (actual[0..11] sudah nol untuk tahun berikutnya
        # dan last-yr[0..11] memuat seluruh tahun yang baru ditutup).
        actual_fiscal_year = close_year + 1
        return actual_fiscal_year, actual_fiscal_year - 1, True

    if close_year is None:
        actual_fiscal_year = bdate_year
        return actual_fiscal_year, actual_fiscal_year - 1, shifted_signal

    actual_fiscal_year = close_year
    return actual_fiscal_year, actual_fiscal_year - 1, False


def fetch_cloud_pnl_snapshot(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    include_closed_year: bool = True,
) -> dict[str, Any]:
    """Menarik snapshot P&L baca-saja (Closed GL tahunan + GL harian berjalan + Stock-Out live + Store Transfer).

    Prinsip keselamatan & rekonsiliasi otomatis:
    - 100% BACA-SAJA (VHP_CLOUD_READONLY=true): hanya memanggil prosedur allowlist terverifikasi audit biner r-code.
    - Tidak pernah menyertakan PII (catatan/remark karyawan tidak dikirim; hanya label outlet agregat -> pii_masked=True).
    - Untuk bulan yang sudah tutup buku di VHP (gl-acct.actual[m] != 0), memakai angka GL tutup buku otoritatif.
    - Untuk bulan berjalan yang belum ditutup di VHP, menarik jurnal GL harian (jtype 0..5) dan otomatis menambahkan
      stock-outlist-btn-gobl.p ketika OUT To GL (jtype=3) belum dibukukan, serta stock-translist-btn-gobl.p sebagai
      sinyal pemakaian gudang per outlet (d'Bar, DBC, Sunset Grill, d'Bistro, Banquet, Spa).
    """
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    # 1. Metadata tanggal bisnis, parameter tutup buku, departemen GL, COA penuh (12 bulan), dan header GL aktif.
    gl_dept_ids = (0, 11, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 40, 50, 60, 65, 70, 73, 74, 80, 99)
    close_params = (221, 224, 269, 558, 597, 1003, 1035)
    meta_calls: list[tuple[str, str, dict[str, Any]]] = [
        ("today", "read-todaybl.p", {}),
        ("coa", "dump-gl-acctbl.p", {}),
        ("jouhdr", "read-gl-jouhdrbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": "", "date1": None}),
        *[(f"gld_{d}", "read-gl-departbl.p", {"deptNo": d}) for d in gl_dept_ids],
        *[(f"htp_{p}", "read-htparambl.p", {"case-type": 1, "paramNo": p}) for p in close_params],
    ]
    meta_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, meta_calls))

    bdate = str(meta_res.get("today", {}).get("to-day") or _wib_today_iso())
    fiscal_year = int(bdate[:4])
    eff_to = (date_to or "").strip() or bdate
    eff_from = (date_from or "").strip() or f"{eff_to[:7]}-01"

    depts: dict[int, str] = {}
    for d in gl_dept_ids:
        rows = meta_res.get(f"gld_{d}", {}).get("t-gl-depart", [])
        if rows:
            depts[int(rows[0].get("nr", d))] = str(rows[0].get("bezeich") or "").strip()

    htp_dates: dict[int, str | None] = {}
    for p in close_params:
        rows = meta_res.get(f"htp_{p}", {}).get("t-htparam", [])
        htp_dates[p] = _parse_htparam_date(rows[0] if rows else None)

    closing_dates = {
        "accounting_close": htp_dates.get(597),
        "inventory_gl_transfer": htp_dates.get(1035),
        "rcv_gl_transfer": htp_dates.get(269),
        "food_inv_close": htp_dates.get(224),
        "bev_inv_close": htp_dates.get(221),
    }

    coa_rows = meta_res.get("coa", {}).get("t-gl-acct", [])
    accts: dict[str, dict[str, Any]] = {}
    for row in coa_rows:
        fibu = str(row.get("fibukonto") or "").strip()
        if fibu:
            accts[fibu] = row

    # 2. Bangun baris bulanan Closed GL (fs-type 7, 8, 9, 10) untuk semua bulan tutup buku pada tahun fiskal GL aktif.
    #    Memakai deteksi adaptif `_resolve_gl_fiscal_years` agar:
    #    - Saat masuk Jan tahun baru sebelum Close Year, array `actual[0..11]` tahun lama tetap dilabeli tahun lalu.
    #    - Begitu Close Year dijalankan (termasuk bila Close Month Des + Close Year pada hari yang sama), `last-yr[0..11]`
    #      terbaca utuh untuk `last_yr_fiscal_year` (mis. 2026-01..2026-12) dan `actual[0..11]` untuk `actual_fiscal_year` (2027-01..).
    acct_close = closing_dates["accounting_close"]
    actual_fiscal_year, last_yr_fiscal_year, is_post_close_year = _resolve_gl_fiscal_years(
        accts, acct_close, bdate
    )
    gl_fiscal_year = actual_fiscal_year
    max_closed_ym = acct_close[:7] if acct_close else f"{actual_fiscal_year:04d}-12"
    current_bdate_ym = bdate[:7]

    closed_entries: list[dict[str, Any]] = []
    closed_month_set: set[str] = set()

    def _extract_closed_months(
        target_year: int,
        field_name: str,
        *,
        treat_all_nonzero_as_closed: bool = False,
    ) -> None:
        for m_idx in range(12):
            ym = f"{target_year:04d}-{m_idx + 1:02d}"
            within_htparam = ym <= max_closed_ym or treat_all_nonzero_as_closed
            completed_past_month = ym < current_bdate_ym
            if not within_htparam and not completed_past_month:
                continue
            month_rows: list[dict[str, Any]] = []
            has_rev_acct = False
            has_exp_acct = False
            for fibu, a in sorted(accts.items()):
                fs = int(a.get("fs-type") or 0)
                if fs not in (7, 8, 9, 10):
                    continue
                arr = a.get(field_name) or []
                raw_val = float(arr[m_idx]) if m_idx < len(arr) and arr[m_idx] is not None else 0.0
                if abs(raw_val) < 0.005:
                    continue
                # Normalisasi tanda kanonis: Revenue (fs=7) positif = credit - debit (-raw_val); Cost/Expense (fs=8,9,10) positif = debit - credit (raw_val).
                amount = round(-raw_val if fs == 7 else raw_val, 2)
                if fs == 7:
                    has_rev_acct = True
                elif fs in (8, 9):
                    has_exp_acct = True
                dept_no = int(a.get("deptnr") or 0)
                acct_name = str(a.get("bezeich") or "").strip()
                hint = _classify_gl_outlet_hint(dept_no, fibu, acct_name, "", "")
                month_rows.append(
                    {
                        "period_month": ym,
                        "entry_date": _month_end_iso(ym),
                        "source_kind": "closed_gl",
                        "jtype": -1,
                        "dept_no": dept_no,
                        "dept_name": depts.get(dept_no, f"DEPT {dept_no}"),
                        "fs_type": fs,
                        "fibukonto": fibu,
                        "account_name": acct_name,
                        "outlet_hint": hint,
                        "amount": amount,
                    }
                )
            auto_detected_close = (
                (not within_htparam)
                and completed_past_month
                and has_rev_acct
                and has_exp_acct
                and len(month_rows) >= 5
            )
            if (within_htparam and month_rows) or auto_detected_close:
                closed_month_set.add(ym)
                closed_entries.extend(month_rows)

    if include_closed_year:
        if last_yr_fiscal_year >= VHP_PNL_MIN_FISCAL_YEAR and (
            is_post_close_year
            or (actual_fiscal_year == fiscal_year and last_yr_fiscal_year == fiscal_year - 1)
        ):
            _extract_closed_months(
                last_yr_fiscal_year,
                "last-yr",
                treat_all_nonzero_as_closed=is_post_close_year,
            )
        _extract_closed_months(actual_fiscal_year, "actual")

    if closed_month_set:
        latest_closed_end = _month_end_iso(max(closed_month_set))
        if not closing_dates["accounting_close"] or latest_closed_end > str(closing_dates["accounting_close"]):
            closing_dates["accounting_close"] = latest_closed_end

    # 3. Tarik header & detail GL journal aktif untuk semua bulan terbuka + bulan yang bersinggungan dengan [eff_from, eff_to].
    all_hdrs = meta_res.get("jouhdr", {}).get("t-gl-jouhdr", [])
    month_flags: dict[str, dict[str, Any]] = {}
    for ym in sorted(closed_month_set):
        month_flags[ym] = {
            "has_close_month": True,
            "has_out_to_gl": True,
            "has_jv_inv": True,
            "has_rcv_to_gl": True,
            "has_payroll": True,
            "data_through": _month_end_iso(ym),
        }

    target_hdrs: list[dict[str, Any]] = []
    min_active_ym = min(f"{gl_fiscal_year:04d}-01", eff_from[:7])
    if acct_close and re.fullmatch(r"\d{4}-\d{2}-\d{2}", acct_close):
        close_y, close_m = int(acct_close[:4]), int(acct_close[5:7])
        next_open_y, next_open_m = (close_y + 1, 1) if close_m == 12 else (close_y, close_m + 1)
        next_open_ym = f"{next_open_y:04d}-{next_open_m:02d}"
        if next_open_ym < min_active_ym:
            min_active_ym = next_open_ym
    max_active_ym = bdate[:7]
    for h in all_hdrs:
        if not _is_active_gl_record(h):
            continue
        dt = str(h.get("datum") or "").strip()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", dt):
            continue
        ym = dt[:7]
        if ym < min_active_ym or ym > max_active_ym:
            continue
        jt = int(h.get("jtype") or 0)
        refno = str(h.get("refno") or "").upper()
        bezeich = str(h.get("bezeich") or "").upper()
        if ym in closed_month_set:
            # Header sisa di gl-jouhdr untuk bulan yang sudah tutup buku tidak boleh menurunkan status closed_gl
            # atau mengubah data_through tutup buku, tetapi detailnya tetap diindeks untuk cycle cache & drill-down parsial.
            month_flags[ym]["has_close_month"] = True
            if jt in _PNL_GL_JTYPES:
                target_hdrs.append(h)
            continue
        mf = month_flags.setdefault(
            ym,
            {
                "has_close_month": False,
                "has_out_to_gl": False,
                "has_jv_inv": False,
                "has_rcv_to_gl": False,
                "has_payroll": False,
                "data_through": dt,
            },
        )
        if dt > str(mf["data_through"] or ""):
            mf["data_through"] = dt
        if jt == 3 or "OUT TO GL" in refno or "OUT TO GL" in bezeich:
            mf["has_out_to_gl"] = True
        if jt == 6 or "RCV TO GL" in refno:
            mf["has_rcv_to_gl"] = True
        if jt == 0 and _JV_INV_HDR_RE.search(f"{refno} {bezeich}"):
            mf["has_jv_inv"] = True

        # Tarik detail baris jtype 0..7 (termasuk jtype=7 FA Depr) untuk seluruh bulan yang masih ada di gl-jouhdr aktif.
        if jt in _PNL_GL_JTYPES:
            target_hdrs.append(h)

    jline_calls = [
        (
            _gl_jline_cache_key(str(h["datum"]), int(h["jnr"])),
            "read-gl-journal1bl.p",
            {
                "case-type": 1,
                "int1": int(h["jnr"]),
                "int2": 0,
                "int3": 0,
                "deci1": 0,
                "deci2": 0,
                "char1": "",
                "char2": "",
                "char3": "",
                "date1": str(h["datum"]),
                "date2": str(h["datum"]),
            },
        )
        for h in target_hdrs
        if h.get("jnr") is not None
    ]
    jline_res: dict[str, Any] = (
        _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, jline_calls))
        if jline_calls
        else {}
    )
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    if cycle_cache is not None:
        cycle_cache["today"] = bdate
        cycle_cache["gl_snapshot"] = {
            "today": bdate,
            "htp_597_date": htp_dates.get(597),
            "coa_rows": coa_rows,
            "jouhdr_rows": all_hdrs,
            "jline_res": jline_res,
            "gld_by_nr": dict(depts),
        }

    # Agregasikan baris GL journal harian per (ym, dt, jtype, dept_no, fs, fibu, outlet_hint) tanpa menyimpan PII remark.
    gl_agg: dict[tuple[str, str, int, int, int, str, str | None], float] = {}
    for h in target_hdrs:
        if h.get("jnr") is None:
            continue
        jnr = int(h["jnr"])
        dt = str(h["datum"])
        ym = dt[:7]
        jt = int(h.get("jtype") or 0)
        hdr_desc = str(h.get("bezeich") or "")
        for ln in jline_res.get(_gl_jline_cache_key(dt, jnr), {}).get("t-gl-journal", []):
            if not _is_active_gl_record(ln):
                continue
            fibu = str(ln.get("fibukonto") or "").strip()
            a = accts.get(fibu)
            if not a:
                continue
            fs = int(a.get("fs-type") or 0)
            if fs not in (7, 8, 9, 10):
                continue
            dept_no = int(a.get("deptnr") or 0)
            acct_name = str(a.get("bezeich") or "").strip()
            remark = str(ln.get("bemerk") or "")
            net_dc = float(ln.get("debit") or 0.0) - float(ln.get("credit") or 0.0)
            if abs(net_dc) < 0.005:
                continue
            amount = -net_dc if fs == 7 else net_dc
            if fs == 9 and "SALAR" in acct_name.upper():
                month_flags[ym]["has_payroll"] = True
            if fs == 8 and fibu in _FNB_CORE_COGS_ACCTS and jt == 0:
                month_flags[ym]["has_jv_inv"] = True
            hint = _classify_gl_outlet_hint(dept_no, fibu, acct_name, remark, hdr_desc)
            key = (ym, dt, jt, dept_no, fs, fibu, hint)
            gl_agg[key] = gl_agg.get(key, 0.0) + amount

    daily_gl_entries: list[dict[str, Any]] = []
    for (ym, dt, jt, dept_no, fs, fibu, hint), total_amt in sorted(
        gl_agg.items(),
        key=lambda kv: (kv[0][0], kv[0][1], kv[0][2], kv[0][3], kv[0][4], kv[0][5], kv[0][6] or ""),
    ):
        if abs(total_amt) < 0.005:
            continue
        a = accts.get(fibu, {})
        daily_gl_entries.append(
            {
                "period_month": ym,
                "entry_date": dt,
                "source_kind": "gl_journal",
                "jtype": jt,
                "dept_no": dept_no,
                "dept_name": depts.get(dept_no, f"DEPT {dept_no}"),
                "fs_type": fs,
                "fibukonto": fibu,
                "account_name": str(a.get("bezeich") or "").strip(),
                "outlet_hint": hint,
                "amount": round(total_amt, 2),
            }
        )

    # 4. Untuk bulan terbuka (belum close month), tarik stock-outlist-btn-gobl.p (bila OUT To GL belum masuk)
    #    serta stock-translist-btn-gobl.p (pemakaian gudang per outlet: d'Bar, DBC, Sunset Grill, d'Bistro, dll).
    unclosed_months = sorted(
        ym
        for ym in ({m for m in month_flags if m not in closed_month_set} | {eff_to[:7]} - closed_month_set)
        if min_active_ym <= ym <= max_active_ym
    )
    inv_calls: list[tuple[str, str, dict[str, Any]]] = []
    for ym in unclosed_months:
        m_start = f"{ym}-01"
        m_end = min(_month_end_iso(ym), bdate)
        if m_end < m_start:
            continue
        mf = month_flags.setdefault(
            ym,
            {
                "has_close_month": False,
                "has_out_to_gl": False,
                "has_jv_inv": False,
                "has_rcv_to_gl": False,
                "has_payroll": False,
                "data_through": m_end,
            },
        )
        if not mf["has_out_to_gl"]:
            inv_calls.append(
                (
                    f"sout_{ym}",
                    "stock-outlist-btn-gobl.p",
                    {
                        "trans-code": "",
                        "from-grp": 0,
                        "mi-alloc": False,
                        "mi-article": False,
                        "mi-docu": False,
                        "mi-date": True,
                        "mattype": 1,
                        "from-lager": 1,
                        "to-lager": 99,
                        "from-date": m_start,
                        "to-date": m_end,
                        "from-art": 0,
                        "to-art": 999999999,
                        "show-price": True,
                        "cost-acct": "",
                        "deptNo": 0,
                    },
                )
            )
        inv_calls.append(
            (
                f"stran_{ym}",
                "stock-translist-btn-gobl.p",
                {
                    "main-grp": 0,
                    "sorttype": 1,
                    "mattype": 1,
                    "from-lager": 1,
                    "to-lager": 99,
                    "from-art": 0,
                    "to-art": 999999999,
                    "from-date": m_start,
                    "to-date": m_end,
                },
            )
        )

    inv_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, inv_calls)) if inv_calls else {}

    stock_out_agg: dict[tuple[str, str, int, int, str, str | None], float] = {}
    store_transfer_entries: list[dict[str, Any]] = []
    for ym in unclosed_months:
        sout = inv_res.get(f"sout_{ym}")
        if isinstance(sout, dict):
            for row in sout.get("str-list", []):
                dt = str(row.get("billdate") or "").strip()
                fibu = str(row.get("fibu") or "").strip()
                op_recid = int(row.get("op-recid") or 0)
                line_s = str(row.get("s") or "")
                if not dt or not fibu or op_recid <= 0 or "Subtotal" in line_s:
                    continue
                amt = _parse_stock_out_amount(line_s, str(row.get("lscheinnr") or ""))
                if amt is None or abs(amt) < 0.005:
                    continue
                a = accts.get(fibu, {})
                raw_fs = a.get("fs-type")
                fs = int(raw_fs) if raw_fs is not None else (8 if fibu.startswith("5") else 9)
                if fs not in (8, 9, 10):
                    continue
                dept_no = int(a.get("deptnr") or 0)
                acct_name = str(a.get("bezeich") or "").strip()
                hint = _classify_gl_outlet_hint(dept_no, fibu, acct_name, "", "")
                key = (ym, dt, dept_no, fs, fibu, hint)
                stock_out_agg[key] = stock_out_agg.get(key, 0.0) + amt

        stran = inv_res.get(f"stran_{ym}")
        if isinstance(stran, dict):
            by_lager: dict[int, float] = {}
            for row in stran.get("t-list", []):
                art = str(row.get("artnr") or "").strip()
                if not art or not art.isdigit():
                    continue
                t_lager = int(row.get("t-lager") or 0)
                val = float(row.get("val") or 0.0)
                if t_lager > 0 and abs(val) >= 0.005:
                    by_lager[t_lager] = by_lager.get(t_lager, 0.0) + val
            m_end = min(_month_end_iso(ym), bdate)
            for t_lager, val in sorted(by_lager.items()):
                hint = _WAREHOUSE_OUTLET_HINTS.get(t_lager)
                if not hint:
                    continue
                store_transfer_entries.append(
                    {
                        "period_month": ym,
                        "entry_date": m_end,
                        "source_kind": "store_transfer",
                        "jtype": -1,
                        "dept_no": t_lager,
                        "dept_name": f"LAGER {t_lager}",
                        "fs_type": 8,
                        "fibukonto": f"LAGER-{t_lager:02d}",
                        "account_name": f"Transfer Gudang {t_lager}",
                        "outlet_hint": hint,
                        "amount": round(val, 2),
                    }
                )

    stock_out_entries: list[dict[str, Any]] = []
    for (ym, dt, dept_no, fs, fibu, hint), total_amt in sorted(
        stock_out_agg.items(),
        key=lambda kv: (kv[0][0], kv[0][1], kv[0][2], kv[0][3], kv[0][4], kv[0][5] or ""),
    ):
        if abs(total_amt) < 0.005:
            continue
        a = accts.get(fibu, {})
        stock_out_entries.append(
            {
                "period_month": ym,
                "entry_date": dt,
                "source_kind": "stock_out",
                "jtype": -1,
                "dept_no": dept_no,
                "dept_name": depts.get(dept_no, f"DEPT {dept_no}"),
                "fs_type": fs,
                "fibukonto": fibu,
                "account_name": str(a.get("bezeich") or "").strip(),
                "outlet_hint": hint,
                "amount": round(total_amt, 2),
            }
        )

    month_statuses: list[dict[str, Any]] = []
    for ym, mf in sorted(month_flags.items()):
        if mf["has_close_month"]:
            st = "closed_gl"
        elif mf["has_out_to_gl"] and mf["has_jv_inv"]:
            st = "gl_with_inv"
        else:
            st = "live_provisional"
        month_statuses.append(
            {
                "period_month": ym,
                "status": st,
                "has_close_month": bool(mf["has_close_month"]),
                "has_out_to_gl": bool(mf["has_out_to_gl"]),
                "has_jv_inv": bool(mf["has_jv_inv"]),
                "has_rcv_to_gl": bool(mf["has_rcv_to_gl"]),
                "has_payroll": bool(mf["has_payroll"]),
                "accounting_close_date": closing_dates["accounting_close"],
                "inventory_gl_date": closing_dates["inventory_gl_transfer"],
                "rcv_gl_date": closing_dates["rcv_gl_transfer"],
                "data_through": mf.get("data_through") or min(_month_end_iso(ym), bdate),
            }
        )

    all_entries = [*closed_entries, *daily_gl_entries, *stock_out_entries, *store_transfer_entries]
    return {
        "stream": "pnl",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "pii_masked": True,
        "business_date": bdate,
        "date_from": eff_from,
        "date_to": eff_to,
        "closing_dates": closing_dates,
        "month_statuses": month_statuses,
        "entries": all_entries,
        "summary": {
            "closed_months": sorted(closed_month_set),
            "unclosed_months": unclosed_months,
            "closed_gl_rows": len(closed_entries),
            "daily_gl_rows": len(daily_gl_entries),
            "stock_out_rows": len(stock_out_entries),
            "store_transfer_rows": len(store_transfer_entries),
            "total_entries": len(all_entries),
            "gl_headers_scanned": len(target_hdrs),
        },
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def _norm_vhp_store_no(raw: Any) -> str:
    val = int(raw or 0)
    if val <= 0:
        return ""
    return f"{val:02d}" if val < 10 else str(val)


def fetch_cloud_inventory_master(
    conn: sqlite3.Connection,
    settings: Settings,
) -> dict[str, Any]:
    """Menarik Master Barang Inventory (l-artikel, l-untergrup, l-lager, l-hauptgrp, htparam 1024) 100% baca-saja."""
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    calls: list[tuple[str, str, dict[str, Any]]] = [
        ("today", "read-todaybl.p", {}),
        ("htp1024", "read-htparambl.p", {"case-type": 1, "paramNo": 1024}),
        ("l_lager", "dump-l-lagerbl.p", {}),
        ("l_untergrup", "dump-l-untergrupbl.p", {}),
        ("l_artikel", "read-l-artikelbl.p", {"case-type": 3, "zwkum": 0, "artNo": 0, "s-artnr": 0, "s-bezeich": ""}),
        *[(f"hgrp_{g}", "read-l-hauptgrpbl.p", {"grpNo": g}) for g in range(1, 15)],
    ]
    w1 = _call_cloud_readonly_batch(conn, settings, calls, timeout_s=90)
    bdate = str(w1.get("today", {}).get("to-day") or "").strip()

    htp_rows = w1.get("htp1024", {}).get("t-htparam", [])
    cost_basis_param = int(htp_rows[0].get("finteger") or 0) if htp_rows else 0

    stores: list[dict[str, Any]] = []
    seen_stores: set[int] = set()
    for st in sorted(w1.get("l_lager", {}).get("t-l-lager", []), key=lambda x: int(x.get("lager-nr") or 0)):
        nr = int(st.get("lager-nr") or 0)
        name = str(st.get("bezeich") or "").strip()
        if nr > 0 and name and nr not in seen_stores:
            seen_stores.add(nr)
            stores.append({"store_no": _norm_vhp_store_no(nr), "name": name})

    main_groups: list[dict[str, Any]] = []
    hgrp_by_no: dict[int, str] = {}
    for g in range(1, 15):
        for row in w1.get(f"hgrp_{g}", {}).get("t-l-hauptgrp", []):
            if row.get("endkum") is not None:
                eno = int(row["endkum"])
                ename = str(row.get("bezeich") or f"GROUP {eno}").strip()
                if eno not in hgrp_by_no:
                    hgrp_by_no[eno] = ename
                    main_groups.append({"group_no": eno, "name": ename})
    main_groups.sort(key=lambda x: x["group_no"])
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    if cycle_cache is not None:
        if bdate:
            cycle_cache["today"] = bdate
        cycle_cache["l_hauptgrp_map"] = dict(hgrp_by_no)
        cycle_cache["l_artikel_rows"] = list(w1.get("l_artikel", {}).get("t-l-artikel", []))

    subgroups: list[dict[str, Any]] = []
    sub_by_no: dict[int, str] = {}
    for row in sorted(w1.get("l_untergrup", {}).get("t-l-untergrup", []), key=lambda x: int(x.get("zwkum") or 0)):
        zno = int(row.get("zwkum") or 0)
        zname = str(row.get("bezeich") or "").strip()
        if zno > 0 and zno not in sub_by_no:
            sub_by_no[zno] = zname
            subgroups.append({"subgroup_no": zno, "name": zname})

    items: list[dict[str, Any]] = []
    seen_items: set[int] = set()
    for row in sorted(w1.get("l_artikel", {}).get("t-l-artikel", []), key=lambda x: int(x.get("artnr") or 0)):
        artnr = int(row.get("artnr") or 0)
        if artnr <= 0 or artnr in seen_items:
            continue
        seen_items.add(artnr)
        name = str(row.get("bezeich") or str(artnr)).strip()
        unit = str(row.get("masseinheit") or "").strip() or None
        deliv_unit = str(row.get("traubensorte") or "").strip() or None
        raw_inhalt = float(row.get("inhalt") or 0.0)
        content = round(raw_inhalt, 4) if raw_inhalt > 0 else 1.0
        raw_deliv_factor = float(row.get("lief-einheit") or 0.0)
        deliv_factor = round(raw_deliv_factor, 4) if raw_deliv_factor > 0 else None
        vk_preis = round(float(row.get("vk-preis") or 0.0), 6)
        ek_aktuell = round(float(row.get("ek-aktuell") or 0.0), 6)
        ek_letzter = round(float(row.get("ek-letzter") or 0.0), 6)
        raw_min = row.get("min-bestand")
        min_stock = round(float(raw_min), 4) if raw_min not in (None, "") else None
        endkum = int(row.get("endkum") or 0)
        zwkum = int(row.get("zwkum") or 0)
        items.append(
            {
                "item_code": str(artnr),
                "name": name,
                "main_group_no": endkum,
                "subgroup_no": zwkum,
                "unit": unit,
                "delivery_unit": deliv_unit,
                "content": content,
                "delivery_factor": deliv_factor,
                "vk_preis": vk_preis,
                "ek_aktuell": ek_aktuell,
                "ek_letzter": ek_letzter,
                "min_stock": min_stock,
            }
        )

    return {
        "stream": "inventory_master",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "business_date": bdate,
        "cost_basis_param_1024": cost_basis_param,
        "stores": stores,
        "main_groups": main_groups,
        "subgroups": subgroups,
        "items": items,
        "summary": {
            "stores_count": len(stores),
            "main_groups_count": len(main_groups),
            "subgroups_count": len(subgroups),
            "items_count": len(items),
            "cost_basis_param_1024": cost_basis_param,
        },
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def fetch_cloud_pos_recipes(
    conn: sqlite3.Connection,
    settings: Settings,
) -> dict[str, Any]:
    """Menarik Master Artikel POS & Resep (h-artikel, wgrpdep, h-rezept, h-rezlin, prepare-recipe-list) 100% baca-saja."""
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    calls: list[tuple[str, str, dict[str, Any]]] = [
        ("today", "read-todaybl.p", {}),
        ("htp1024", "read-htparambl.p", {"case-type": 1, "paramNo": 1024}),
        ("h_artikel", "dump-h-artikelbl.p", {}),
        ("wgrpdep", "dump-wgrpdepbl.p", {}),
        ("h_rezept", "dump-h-rezeptbl.p", {}),
        ("h_rezlin", "dump-h-rezlinbl.p", {}),
        ("prep_recipe", "prepare-recipe-listbl.p", {}),
        *[(f"dpt_{d}", "read-hoteldptbl.p", {"deptNo": d}) for d in range(31)],
    ]
    w1 = _call_cloud_readonly_batch(conn, settings, calls, timeout_s=90)
    bdate = str(w1.get("today", {}).get("to-day") or "").strip()

    htp_rows = w1.get("htp1024", {}).get("t-htparam", [])
    cost_basis_param = int(htp_rows[0].get("finteger") or 0) if htp_rows else 0

    departments: list[dict[str, Any]] = []
    dept_name_by_no: dict[int, str] = {}
    for d in range(31):
        for row in w1.get(f"dpt_{d}", {}).get("t-hoteldpt", []):
            num = int(row.get("num") or 0)
            nm = str(row.get("depart") or "").strip()
            if nm and num not in dept_name_by_no:
                dept_name_by_no[num] = nm
                departments.append({"dept_no": num, "name": nm})
    departments.sort(key=lambda x: x["dept_no"])
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    if cycle_cache is not None:
        if bdate:
            cycle_cache["today"] = bdate
        if dept_name_by_no:
            cycle_cache["dept_map"] = dict(dept_name_by_no)

    pos_subgroups: list[dict[str, Any]] = []
    seen_wgrp: set[tuple[int, int]] = set()
    for row in sorted(
        w1.get("wgrpdep", {}).get("t-wgrpdep", []),
        key=lambda x: (int(x.get("departement") or 0), int(x.get("zknr") or 0)),
    ):
        dno = int(row.get("departement") or 0)
        zno = int(row.get("zknr") or 0)
        nm = str(row.get("bezeich") or "").strip()
        if (dno, zno) not in seen_wgrp:
            seen_wgrp.add((dno, zno))
            pos_subgroups.append({"dept_no": dno, "subgroup_no": zno, "name": nm})

    pos_articles: list[dict[str, Any]] = []
    seen_hart: set[tuple[int, int]] = set()
    for row in sorted(
        w1.get("h_artikel", {}).get("t-h-artikel", []),
        key=lambda x: (int(x.get("departement") or 0), int(x.get("artnr") or 0)),
    ):
        dno = int(row.get("departement") or 0)
        ano = int(row.get("artnr") or 0)
        if ano <= 0 or (dno, ano) in seen_hart:
            continue
        seen_hart.add((dno, ano))
        pos_articles.append(
            {
                "dept_no": dno,
                "art_no": ano,
                "name": str(row.get("bezeich") or str(ano)).strip(),
                "subgroup_no": int(row.get("zwkum") or 0),
                "main_group_no": int(row.get("endkum") or 0),
                "unit_price": round(float(row.get("epreis1") or 0.0), 2),
                "art_type": int(row.get("artart") or 0),
                "recipe_no": int(row.get("artnrrezept") or 0),
                "stock_art_no": int(row.get("artnrlager") or 0),
                "store_no": _norm_vhp_store_no(row.get("lagernr")) or None,
                "is_open_item": bool(row.get("bezaendern")),
                "is_active": bool(row.get("activeflag")),
            }
        )

    batch_cost_by_rno: dict[int, float] = {
        int(c["artnrrezept"]): float(c.get("cost") or 0.0)
        for c in w1.get("prep_recipe", {}).get("cost-list", [])
        if int(c.get("artnrrezept") or 0) > 0
    }

    recipes: list[dict[str, Any]] = []
    seen_rez: set[int] = set()
    for row in sorted(w1.get("h_rezept", {}).get("t-h-rezept", []), key=lambda x: int(x.get("artnrrezept") or 0)):
        rno = int(row.get("artnrrezept") or 0)
        if rno <= 0 or rno in seen_rez:
            continue
        seen_rez.add(rno)
        raw_portion = int(row.get("portion") or 0)
        eff_portion = max(raw_portion, 1)
        batch_cost = round(batch_cost_by_rno.get(rno, 0.0), 6)
        unit_cost = round(batch_cost / eff_portion, 6)
        recipes.append(
            {
                "recipe_no": rno,
                "name": str(row.get("bezeich") or str(rno)).strip(),
                "category_no": int(row.get("kategorie") or 0),
                "portion": eff_portion,
                "raw_portion": raw_portion,
                "batch_cost_vhp": batch_cost,
                "unit_cost_vhp": unit_cost,
                "created_date": str(row.get("datumanlage") or "").strip()[:10] or None,
                "modified_date": str(row.get("datummod") or "").strip()[:10] or None,
            }
        )

    # Format tuple ringkas [recipe_no, component_code, qty, is_subrecipe (0/1), lost_pct]
    # agar total payload pos-recipes (~1,3 MB) tetap aman jauh di bawah batas 4,5 MB Vercel.
    recipe_lines: list[list[Any]] = []
    for row in sorted(
        w1.get("h_rezlin", {}).get("t-h-rezlin", []),
        key=lambda x: (int(x.get("artnrrezept") or 0), int(x.get("artnrlager") or 0), 1 if x.get("recipe-flag") else 0),
    ):
        rno = int(row.get("artnrrezept") or 0)
        comp = int(row.get("artnrlager") or 0)
        if rno <= 0 or comp <= 0:
            continue
        qty = round(float(row.get("menge") or 0.0), 6)
        is_sub = 1 if row.get("recipe-flag") else 0
        lost = round(float(row.get("lostfact") or 0.0), 4)
        recipe_lines.append([rno, str(comp), qty, is_sub, lost])

    return {
        "stream": "pos_recipes",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "business_date": bdate,
        "cost_basis_param_1024": cost_basis_param,
        "departments": departments,
        "pos_subgroups": pos_subgroups,
        "pos_articles": pos_articles,
        "recipes": recipes,
        "recipe_lines": recipe_lines,
        "summary": {
            "departments_count": len(departments),
            "pos_subgroups_count": len(pos_subgroups),
            "pos_articles_count": len(pos_articles),
            "recipes_count": len(recipes),
            "recipe_lines_count": len(recipe_lines),
            "cost_basis_param_1024": cost_basis_param,
        },
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


# 18 laporan cetak bawaan NiteHist yang dipakai oleh 99 entri Marked VHP Report.
_REPORT_ARCHIVE_NITEHIST_RFS: tuple[int, ...] = (
    11, 16, 20, 21, 22, 24, 25, 52, 53, 54, 56, 58, 62, 65, 70, 74, 85, 93,
)

_REPORT_ARCHIVE_HTPARAM_NOS: tuple[int, ...] = (
    1, 2, 3, 4, 10, 87, 110, 152, 221, 224, 269, 479, 558, 597, 795, 977, 1003, 1035,
)


def _clean_vhp_ooo_reason(raw: Any) -> str:
    """Membuang sufiks kode internal VHP (mis. `$26`, `$76`) pada keterangan Out-of-Order."""
    return re.sub(r"\$\d+\s*$", "", str(raw or "").strip()).strip()


def _clean_vhp_gl_remark(raw: Any) -> str:
    """Membuang sufiks metadata internal OpenEdge (`;&&9;...`) pada kolom bemerk jurnal GL."""
    return re.sub(r";&&.*$", "", str(raw or "").strip()).strip()


def _filter_resplan_12m_rows(rows: Any, date_from: str, date_to: str) -> list[dict[str, Any]]:
    """Membatasi baris read-resplanbl.p pada rentang 12 bulan [date_from..date_to] agar tanggal anomali (2042/2066) tersaring."""
    out: list[dict[str, Any]] = []
    for r in rows or []:
        dt = str(r.get("datum") or "").strip()[:10]
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", dt):
            continue
        if dt < date_from or dt > date_to:
            continue
        out.append(
            {
                "zikatnr": int(r.get("zikatnr") or 0),
                "datum": dt,
                "anzzim": list(r.get("anzzim") or []),
            }
        )
    return out


def fetch_cloud_report_archive(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    date_from: str,
    date_to: str,
    include_daily: bool = True,
    include_gl_bs: bool = True,
    include_master: bool = True,
) -> dict[str, Any]:
    """Menarik arsip baca-saja Marked VHP Report (NiteHist harian, GL Neraca/Trial Balance/Voucher, dan master).

    100% read-only (VHP_CLOUD_READONLY=true): hanya memanggil prosedur allowlist `read-*bl.p` & `dump-gl-acctbl.p`.
    Data yang ditarik mencakup cetakan teks Night Audit asli (termasuk nama tamu pada arsip privat terpisah)
    yang hanya disimpan di tabel privat terkunci (`vhp_report_*`, service_role-only) dan hanya boleh dibaca
    endpoint PDF GM/Direksi.
    """
    if not settings.cloud_readonly:
        raise ForbiddenError("VHP_CLOUD_READONLY wajib aktif untuk fetch_cloud_report_archive.")
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    d_start = date.fromisoformat(date_from)
    d_end = date.fromisoformat(date_to)
    if d_end < d_start:
        raise ValidationError(f"Rentang tanggal arsip laporan terbalik: {date_from} > {date_to}")

    all_dates: list[str] = []
    if include_daily:
        cur_d = d_start
        while cur_d <= d_end:
            all_dates.append(cur_d.isoformat())
            cur_d += timedelta(days=1)

    # 1. Tarik tanggal bisnis, htparam 597 (tutup buku akuntansi), serta daftar kamar & resplan bila include_daily.
    #    Dalam 1 siklus sync (cloud_sync_cycle_cache), reuse snapshot harian (zimmer/OOO/resplan) lintas potongan 10 hari
    #    dan reuse snapshot GL dari stream `pnl` agar tidak mengulang 600+ RPC read-gl-journal1bl.p.
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    gl_snap = cycle_cache.get("gl_snapshot") if (cycle_cache is not None and isinstance(cycle_cache.get("gl_snapshot"), dict)) else None
    daily_shared = (
        cycle_cache.get("ra_daily_shared")
        if (cycle_cache is not None and isinstance(cycle_cache.get("ra_daily_shared"), dict))
        else None
    )
    planned_range = (
        cycle_cache.get("ra_daily_range")
        if (cycle_cache is not None and isinstance(cycle_cache.get("ra_daily_range"), tuple) and len(cycle_cache["ra_daily_range"]) == 2)
        else None
    )
    can_reuse_daily_shared = (
        include_daily
        and daily_shared is not None
        and daily_shared["range"][0] <= date_from
        and date_to <= daily_shared["range"][1]
    )
    can_reuse_meta_only = (
        not include_daily
        and gl_snap is not None
        and isinstance(gl_snap.get("today"), str)
        and bool(gl_snap.get("today"))
    )

    if can_reuse_daily_shared:
        assert daily_shared is not None
        bdate = str(daily_shared["today"])
        acct_close_date = daily_shared["acct_close_date"]
        fiscal_year = int(acct_close_date[:4]) if acct_close_date else int(bdate[:4])
        ooo_compact_all: list[dict[str, Any]] = daily_shared["ooo_compact"]
        resplan_raw_rows: list[dict[str, Any]] = daily_shared["resplan_rows"]
    else:
        fetch_from = planned_range[0] if (include_daily and planned_range and planned_range[0] <= date_from and date_to <= planned_range[1]) else date_from
        fetch_to = planned_range[1] if (include_daily and planned_range and planned_range[0] <= date_from and date_to <= planned_range[1]) else date_to
        if can_reuse_meta_only:
            assert gl_snap is not None
            bdate = str(gl_snap["today"])
            acct_close_date = gl_snap.get("htp_597_date")
            base_res: dict[str, Any] = {}
        else:
            cached_zimmer = (
                cycle_cache.get("zimmer_rows")
                if (cycle_cache is not None and isinstance(cycle_cache.get("zimmer_rows"), list))
                else None
            )
            cached_today_meta = (
                str(gl_snap["today"])
                if (gl_snap is not None and isinstance(gl_snap.get("today"), str) and gl_snap.get("today"))
                else None
            )
            base_calls: list[tuple[str, str, dict[str, Any]]] = []
            if not cached_today_meta:
                base_calls.append(("today", "read-todaybl.p", {}))
                base_calls.append(("htp_597", "read-htparambl.p", {"case-type": 1, "paramNo": 597}))
            if include_daily:
                if cached_zimmer is None:
                    base_calls.append(("zimmer", "read-zimmerbl.p", {"case-type": 7, "rmNo": "", "zikatNo": 0, "setupNo": 0}))
                base_calls.append(("resplan_range", "read-resplanbl.p", {"case-type": 1, "zikatnr": 0, "datum1": fetch_from, "datum2": fetch_to}))
            base_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, base_calls)) if base_calls else {}
            if cached_today_meta:
                assert gl_snap is not None
                bdate = cached_today_meta
                acct_close_date = gl_snap.get("htp_597_date")
            else:
                bdate = str(base_res.get("today", {}).get("to-day") or "").strip()
                if not bdate:
                    raise CloudUpstreamError("Gagal membaca business_date dari read-todaybl.p.")

                htp_597_rows = base_res.get("htp_597", {}).get("t-htparam", [])
                acct_close_date = None
                if htp_597_rows:
                    raw_close = str(htp_597_rows[0].get("fdate") or "").strip()
                    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_close):
                        acct_close_date = raw_close

        fiscal_year = int(acct_close_date[:4]) if acct_close_date else int(bdate[:4])

        # 2. Tarik Out-of-Order (OOO) untuk rentang tanggal dan kelompokkan per tanggal aktif di rentang.
        zimmer_src = (
            cycle_cache.get("zimmer_rows")
            if (include_daily and cycle_cache is not None and isinstance(cycle_cache.get("zimmer_rows"), list))
            else base_res.get("zimmer", {}).get("t-zimmer", [])
        )
        room_nos = sorted(
            {
                str(r.get("zinr") or "").strip()
                for r in zimmer_src
                if str(r.get("zinr") or "").strip()
            }
        )
        ooo_compact_all = []
        if room_nos:
            ooo_calls = [
                (
                    f"ooo_{rm}",
                    "read-outorderbl.p",
                    {"case-type": 2, "rmNo": rm, "resNo": 0, "ci-date": fetch_from, "to-date": fetch_to},
                )
                for rm in room_nos
            ]
            ooo_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, ooo_calls))
            seen_ooo: set[tuple[str, str, str, str]] = set()
            for rm in room_nos:
                for row in ooo_res.get(f"ooo_{rm}", {}).get("t-outorder", []):
                    zinr = str(row.get("zinr") or rm).strip()
                    g_start = str(row.get("gespstart") or "").strip()[:10]
                    g_end = str(row.get("gespende") or "").strip()[:10]
                    reason = _clean_vhp_ooo_reason(row.get("gespgrund"))
                    sig = (zinr, g_start, g_end, reason)
                    if sig in seen_ooo:
                        continue
                    seen_ooo.add(sig)
                    ooo_compact_all.append(
                        {
                            "zinr": zinr,
                            "gespgrund": reason,
                            "gespstart": g_start or None,
                            "gespende": g_end or None,
                            "betriebsnr": int(row.get("betriebsnr") or 0),
                        }
                    )
        resplan_raw_rows = list(base_res.get("resplan_range", {}).get("t-resplan", []))
        if include_daily and cycle_cache is not None and planned_range and fetch_from == planned_range[0] and fetch_to == planned_range[1]:
            cycle_cache["ra_daily_shared"] = {
                "range": (fetch_from, fetch_to),
                "today": bdate,
                "acct_close_date": acct_close_date,
                "ooo_compact": ooo_compact_all,
                "resplan_rows": resplan_raw_rows,
            }

    ooo_by_date: dict[str, list[dict[str, Any]]] = {dt: [] for dt in all_dates}
    for compact in ooo_compact_all:
        g_start = str(compact.get("gespstart") or "")
        g_end = str(compact.get("gespende") or "")
        for dt in all_dates:
            if (not g_start or dt >= g_start) and (not g_end or dt <= g_end):
                ooo_by_date[dt].append(compact)

    # Kelompokkan resplan rentang tanggal per datum.
    resplan_by_date: dict[str, list[dict[str, Any]]] = {dt: [] for dt in all_dates}
    for row in resplan_raw_rows:
        dt = str(row.get("datum") or "").strip()[:10]
        if dt in resplan_by_date:
            resplan_by_date[dt].append(
                {
                    "zikatnr": int(row.get("zikatnr") or 0),
                    "datum": dt,
                    "anzzim": list(row.get("anzzim") or []),
                }
            )

    # 3. Tarik 18 laporan cetak NiteHist per tanggal (batch aman 120 panggilan per gelombang).
    nh_calls = [
        (f"nh_{rf}_{dt}", "read-nitehistbl.p", {"case-type": 2, "int1": rf, "int2": 0, "date1": dt, "char1": ""})
        for dt in all_dates
        for rf in _REPORT_ARCHIVE_NITEHIST_RFS
    ]
    nh_res: dict[str, Any] = (
        _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, nh_calls, chunk_size=120))
        if nh_calls
        else {}
    )

    daily_archives: list[dict[str, Any]] = []
    for dt in all_dates:
        reports_map: dict[str, list[str]] = {}
        for rf in _REPORT_ARCHIVE_NITEHIST_RFS:
            ordered = _sort_nitehist_rows(nh_res.get(f"nh_{rf}_{dt}", {}).get("NiteHist", []))
            lines = [str(item.get("line") or "") for item in ordered]
            if lines:
                reports_map[str(rf)] = lines
        daily_archives.append(
            {
                "report_date": dt,
                "nitehist_reports": reports_map,
                "out_of_order": ooo_by_date.get(dt, []),
                "resplan_rows": resplan_by_date.get(dt, []),
            }
        )

    # 4. GL COA penuh (seluruh fs_type 1..10), mutasi jurnal aktif (Neraca + Laba Rugi untuk Trial Balance & Balance Sheet
    #    selisih Rp 0,00 pada rentang custom), dan ringkasan header voucher (termasuk jtype=5 General Cashier).
    gl_bs_accounts: list[dict[str, Any]] = []
    gl_bs_movements: list[dict[str, Any]] = []
    gl_vouchers: list[dict[str, Any]] = []
    gl_departments_full: list[dict[str, Any]] = []
    covered_movement_months: set[str] = set()
    fixed_asset_additions: list[dict[str, Any]] = []

    if include_gl_bs or include_master:
        cached_gld = gl_snap.get("gld_by_nr") if (gl_snap is not None and isinstance(gl_snap.get("gld_by_nr"), dict)) else {}
        missing_gld_ids = [i for i in range(100) if i not in cached_gld]
        gld_calls = [(f"gld_{i}", "read-gl-departbl.p", {"deptNo": i}) for i in missing_gld_ids]
        gld_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, gld_calls)) if gld_calls else {}
        seen_gld: set[int] = set()
        for i in range(100):
            if i in cached_gld:
                if i not in seen_gld:
                    seen_gld.add(i)
                    gl_departments_full.append({"nr": i, "bezeich": str(cached_gld[i]).strip()})
                continue
            for row in gld_res.get(f"gld_{i}", {}).get("t-gl-depart", []):
                nr = int(row.get("nr") or 0)
                if nr not in seen_gld:
                    seen_gld.add(nr)
                    gl_departments_full.append({"nr": nr, "bezeich": str(row.get("bezeich") or "").strip()})
        gl_dept_map = {int(d["nr"]): str(d["bezeich"]) for d in gl_departments_full}
    else:
        gl_dept_map = {}

    if include_gl_bs:
        if gl_snap is not None and "coa_rows" in gl_snap and "jouhdr_rows" in gl_snap:
            coa_rows = gl_snap["coa_rows"]
            jouhdr_rows = gl_snap["jouhdr_rows"]
        else:
            gl_meta = _redact_sensitive_outputs(
                _call_cloud_readonly_batch(
                    conn,
                    settings,
                    [
                        ("coa_dump", "dump-gl-acctbl.p", {}),
                        ("jouhdr", "read-gl-jouhdrbl.p", {"case-type": 4, "int1": 0, "int2": 0, "char1": "", "date1": None}),
                    ],
                )
            )
            coa_rows = gl_meta.get("coa_dump", {}).get("t-gl-acct", [])
            jouhdr_rows = gl_meta.get("jouhdr", {}).get("t-gl-jouhdr", [])
        accts_by_code: dict[str, dict[str, Any]] = {}
        for row in coa_rows:
            fibu = str(row.get("fibukonto") or "").strip()
            if not fibu:
                continue
            accts_by_code[fibu] = row

        actual_fiscal_year, last_yr_fiscal_year, _is_post_close_year = _resolve_gl_fiscal_years(
            accts_by_code, acct_close_date, bdate
        )
        fiscal_year = actual_fiscal_year

        # Filter header GL aktif untuk tahun fiskal aktif + rentang permintaan + bulan terbuka pasca accounting_close_date.
        min_active_ym = min(f"{fiscal_year:04d}-01", date_from[:7])
        if acct_close_date and re.fullmatch(r"\d{4}-\d{2}-\d{2}", acct_close_date):
            cy0, cm0 = int(acct_close_date[:4]), int(acct_close_date[5:7])
            ny0, nm0 = (cy0 + 1, 1) if cm0 == 12 else (cy0, cm0 + 1)
            next_open_ym = f"{ny0:04d}-{nm0:02d}"
            if next_open_ym < min_active_ym:
                min_active_ym = next_open_ym
        max_active_ym = bdate[:7]
        active_hdrs: list[dict[str, Any]] = []
        for h in jouhdr_rows:
            if not _is_active_gl_record(h):
                continue
            dt = str(h.get("datum") or "").strip()
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", dt):
                continue
            ym = dt[:7]
            if ym < min_active_ym or ym > max_active_ym:
                continue
            if h.get("jnr") is not None:
                active_hdrs.append(h)

        cached_jlines: dict[str, Any] = (
            dict(gl_snap["jline_res"])
            if (gl_snap is not None and isinstance(gl_snap.get("jline_res"), dict))
            else {}
        )
        missing_jline_hdrs = [
            h
            for h in active_hdrs
            if _gl_jline_cache_key(str(h["datum"]), int(h["jnr"])) not in cached_jlines
            and f"jl_{int(h['jnr'])}" not in cached_jlines
        ]
        jline_calls = [
            (
                _gl_jline_cache_key(str(h["datum"]), int(h["jnr"])),
                "read-gl-journal1bl.p",
                {
                    "case-type": 1,
                    "int1": int(h["jnr"]),
                    "int2": 0,
                    "int3": 0,
                    "deci1": 0,
                    "deci2": 0,
                    "char1": "",
                    "char2": "",
                    "char3": "",
                    "date1": str(h["datum"]),
                    "date2": str(h["datum"]),
                },
            )
            for h in missing_jline_hdrs
        ]
        jline_res: dict[str, Any] = dict(cached_jlines)
        if jline_calls:
            jline_res.update(_redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, jline_calls)))

        mov_agg: dict[tuple[str, str, int, str], list[float]] = {}
        missing_accts: set[str] = set()
        for h in active_hdrs:
            jnr = int(h["jnr"])
            dt = str(h["datum"])
            ym = dt[:7]
            jt = int(h.get("jtype") or 0)
            v_dr = 0.0
            v_cr = 0.0
            jl_payload = jline_res.get(_gl_jline_cache_key(dt, jnr)) or jline_res.get(f"jl_{jnr}") or {}
            for ln in jl_payload.get("t-gl-journal", []):
                if not _is_active_gl_record(ln):
                    continue
                fibu = str(ln.get("fibukonto") or "").strip()
                if not fibu:
                    continue
                if fibu not in accts_by_code:
                    missing_accts.add(fibu)
                dr = float(ln.get("debit") or 0.0)
                cr = float(ln.get("credit") or 0.0)
                if abs(dr) < 0.005 and abs(cr) < 0.005:
                    continue
                v_dr += dr
                v_cr += cr
                covered_movement_months.add(ym)
                key = (ym, dt, jt, fibu)
                acc = mov_agg.get(key)
                if acc is None:
                    mov_agg[key] = [dr, cr]
                else:
                    acc[0] += dr
                    acc[1] += cr
                # Catat penambahan aset tetap dari RCV To GL (jtype=6, akun fs_type=2) untuk R149/R155.
                acct_meta = accts_by_code.get(fibu)
                if jt == 6 and acct_meta and int(acct_meta.get("fs-type") or 0) == 2 and dr >= 0.005:
                    fixed_asset_additions.append(
                        {
                            "receive_date": dt,
                            "art_no": fibu,
                            "description": _clean_vhp_gl_remark(ln.get("bemerk") or acct_meta.get("bezeich")),
                            "value": round(dr, 2),
                            "supplier_name": str(h.get("refno") or h.get("bezeich") or "RCV To GL").strip(),
                        }
                    )
            if abs(v_dr) >= 0.005 or abs(v_cr) >= 0.005:
                gl_vouchers.append(
                    {
                        "jnr": jnr,
                        "entry_date": dt,
                        "jtype": jt,
                        "refno": str(h.get("refno") or "").strip(),
                        "description": str(h.get("bezeich") or "").strip(),
                        "debit": round(v_dr, 2),
                        "credit": round(v_cr, 2),
                    }
                )

        if missing_accts:
            miss_calls = [
                (f"ac_{ac}", "read-gl-acctbl.p", {"case-type": 1, "frAcctNo": ac, "toAcctNo": ""})
                for ac in sorted(missing_accts)
            ]
            miss_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, miss_calls))
            for ac in sorted(missing_accts):
                rows = miss_res.get(f"ac_{ac}", {}).get("t-gl-acct", [])
                if rows:
                    accts_by_code[ac] = rows[0]

        # Sertakan pula seluruh bulan terbuka pasca accounting_close_date sampai business_date agar
        # bulan yang seluruh vouchernya dibatalkan menjadi 0 baris tetap terhapus bersih saat persistensi.
        if acct_close_date:
            close_y, close_m = int(acct_close_date[:4]), int(acct_close_date[5:7])
            cy, cm = (close_y + 1, 1) if close_m == 12 else (close_y, close_m + 1)
            by, bm = int(bdate[:4]), int(bdate[5:7])
            while (cy, cm) <= (by, bm):
                covered_movement_months.add(f"{cy:04d}-{cm:02d}")
                cy, cm = (cy + 1, 1) if cm == 12 else (cy, cm + 1)

        last_yr_bs_accounts: list[dict[str, Any]] = []
        for fibu, a in sorted(accts_by_code.items()):
            dept_no = int(a.get("deptnr") or 0)
            actual_raw = a.get("actual") or []
            last_yr_raw = a.get("last-yr") or []
            actual_months = [round(float(actual_raw[i] or 0.0), 2) if i < len(actual_raw) else 0.0 for i in range(12)]
            last_yr_months = [round(float(last_yr_raw[i] or 0.0), 2) if i < len(last_yr_raw) else 0.0 for i in range(12)]
            opening_balance = last_yr_months[11]
            acct_name = str(a.get("bezeich") or "").strip()
            fs_type = int(a.get("fs-type") or 0)
            dept_name = gl_dept_map.get(dept_no, f"DEPT {dept_no}")
            gl_bs_accounts.append(
                {
                    "fiscal_year": actual_fiscal_year,
                    "fibukonto": fibu,
                    "account_name": acct_name,
                    "fs_type": fs_type,
                    "dept_no": dept_no,
                    "dept_name": dept_name,
                    "opening_balance": opening_balance,
                    "actual_months": actual_months,
                }
            )
            if any(abs(v) >= 0.005 for v in last_yr_months):
                last_yr_bs_accounts.append(
                    {
                        "fiscal_year": last_yr_fiscal_year,
                        "fibukonto": fibu,
                        "account_name": acct_name,
                        "fs_type": fs_type,
                        "dept_no": dept_no,
                        "dept_name": dept_name,
                        "opening_balance": None,
                        "actual_months": last_yr_months,
                    }
                )
        if last_yr_bs_accounts:
            gl_bs_accounts.extend(last_yr_bs_accounts)

        for (ym, dt, jt, fibu), (dr, cr) in sorted(mov_agg.items()):
            gl_bs_movements.append(
                {
                    "period_month": ym,
                    "entry_date": dt,
                    "jtype": jt,
                    "fibukonto": fibu,
                    "debit": round(dr, 2),
                    "credit": round(cr, 2),
                }
            )

    # 5. Snapshot master ringan (hotel_info, htparams, gl_departments, gl_fstypes, stores, suppliers, open_bills, resplan_12m).
    master_snapshot: dict[str, Any] | None = None
    if include_master:
        b_obj = date.fromisoformat(bdate)
        rp_start = date(b_obj.year, b_obj.month, 1).isoformat()
        rp_end = date(b_obj.year + 1, b_obj.month, 1) - timedelta(days=1)
        open_bills_from = (b_obj - timedelta(days=90)).isoformat()
        m_calls: list[tuple[str, str, dict[str, Any]]] = [
            ("hotel", "read-hotelinfobl.p", {}),
            ("gl_fstype", "read-gl-fstypebl.p", {"case-type": 2, "int1": 0, "char1": "", "char2": ""}),
            ("suppliers", "read-l-lieferant1bl.p", {"case-type": 1, "char1": "", "int1": 0}),
            ("l_artikel", "read-l-artikelbl.p", {"case-type": 3, "zwkum": 0, "artNo": 0, "s-artnr": 0, "s-bezeich": ""}),
            ("h_rezept", "read-h-rezeptbl.p", {"case-type": 2, "int1": 0, "int2": 0, "int3": 0, "char1": "", "date1": bdate}),
            (
                "open_bills",
                "read-bill1bl.p",
                {
                    "case-type": 4,
                    "billNo": 0,
                    "resNo": 0,
                    "reslinNo": 0,
                    "actFlag": 0,
                    "roomNo": "",
                    "datum1": open_bills_from,
                    "datum2": bdate,
                    "saldo1": 0,
                    "saldo2": 0,
                },
            ),
            ("resplan_12m", "read-resplanbl.p", {"case-type": 1, "zikatnr": 0, "datum1": rp_start, "datum2": rp_end.isoformat()}),
            *[(f"lag_{i}", "read-l-lagerbl.p", {"lagerNo": i}) for i in range(1, 21)],
            *[(f"htp_{p}", "read-htparambl.p", {"case-type": 1, "paramNo": p}) for p in _REPORT_ARCHIVE_HTPARAM_NOS],
        ]
        m_res = _redact_sensitive_outputs(_call_cloud_readonly_batch(conn, settings, m_calls))

        hotel_info = m_res.get("hotel", {}) or {}
        htparams_compact: dict[str, Any] = {}
        for p in _REPORT_ARCHIVE_HTPARAM_NOS:
            rows = m_res.get(f"htp_{p}", {}).get("t-htparam", [])
            if rows:
                r0 = rows[0]
                htparams_compact[str(p)] = {
                    "paramnr": int(r0.get("paramnr") or p),
                    "bezeichnung": str(r0.get("bezeichnung") or "").strip(),
                    "fdate": r0.get("fdate"),
                    "finteger": r0.get("finteger"),
                    "fdecimal": r0.get("fdecimal"),
                    "fchar": r0.get("fchar"),
                    "flogic": r0.get("flogic"),
                }

        gl_fstypes_compact = [
            {"nr": int(f.get("nr") or 0), "bezeich": str(f.get("bezeich") or "").strip()}
            for f in m_res.get("gl_fstype", {}).get("t-gl-fstype", [])
            if f.get("nr") is not None
        ]
        stores_compact = [
            {"lager-nr": int(m_res[f"lag_{i}"]["t-lager"][0].get("lager-nr") or i), "bezeich": str(m_res[f"lag_{i}"]["t-lager"][0].get("bezeich") or "").strip()}
            for i in range(1, 21)
            if m_res.get(f"lag_{i}", {}).get("t-lager")
        ]
        suppliers_compact = [
            {
                "lief-nr": int(s.get("lief-nr") or 0),
                "firma": str(s.get("firma") or "").strip(),
                "anredefirma": str(s.get("anredefirma") or "").strip(),
                "wohnort": str(s.get("wohnort") or "").strip(),
                "adresse1": str(s.get("adresse1") or "").strip(),
                "telefon": str(s.get("telefon") or "").strip(),
                "namekontakt": str(s.get("namekontakt") or "").strip(),
            }
            for s in m_res.get("suppliers", {}).get("t-l-lieferant", [])
            if str(s.get("firma") or "").strip()
        ]
        open_bills_compact = [
            {
                "rechnr": int(b.get("rechnr") or 0),
                "resnr": int(b.get("resnr") or 0),
                "zinr": str(b.get("zinr") or "").strip(),
                "name": str(b.get("name") or "").strip(),
                "bilname": str(b.get("bilname") or "").strip(),
                "saldo": round(float(b.get("saldo") or 0.0), 2),
                "gesamtumsatz": round(float(b.get("gesamtumsatz") or 0.0), 2),
                "datum": str(b.get("datum") or "")[:10] or None,
                "flag": int(b.get("flag") or 0),
            }
            for b in m_res.get("open_bills", {}).get("t-bill", [])
            if abs(float(b.get("saldo") or 0.0)) >= 0.01
        ]
        resplan_12m_compact = _filter_resplan_12m_rows(
            m_res.get("resplan_12m", {}).get("t-resplan", []),
            rp_start,
            rp_end.isoformat(),
        )

        master_snapshot = {
            "business_date": bdate,
            "accounting_close_date": acct_close_date,
            "hotel_info": {
                "htl-name": hotel_info.get("htl-name"),
                "htl-city": hotel_info.get("htl-city"),
                "htl-adr": hotel_info.get("htl-adr"),
                "htl-tel": hotel_info.get("htl-tel"),
                "lic-nr": hotel_info.get("lic-nr"),
            },
            "htparams": htparams_compact,
            "gl_departments": gl_departments_full,
            "gl_fstypes": gl_fstypes_compact,
            "stores": stores_compact,
            "suppliers": suppliers_compact,
            "fixed_assets": fixed_asset_additions,
            "open_bills": open_bills_compact,
            "resplan_12m": resplan_12m_compact,
            "h_rezept_count": len(m_res.get("h_rezept", {}).get("t-h-rezept", [])),
            "inventory_articles_count": len(m_res.get("l_artikel", {}).get("t-l-artikel", [])),
        }

    return {
        "stream": "report-archive",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "private_archive_only": True,
        "business_date": bdate,
        "accounting_close_date": acct_close_date,
        "fiscal_year": fiscal_year,
        "date_from": date_from,
        "date_to": date_to,
        "daily_archives": daily_archives,
        "gl_bs_accounts": gl_bs_accounts,
        "gl_bs_movements": gl_bs_movements,
        "covered_movement_months": sorted(covered_movement_months),
        "gl_vouchers": gl_vouchers,
        "master_snapshot": master_snapshot,
        "summary": {
            "daily_days": len(daily_archives),
            "coa_count": len(gl_bs_accounts),
            "bs_movement_rows": len(gl_bs_movements),
            "voucher_rows": len(gl_vouchers),
            "has_master": master_snapshot is not None,
        },
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def fetch_cloud_inventory_transfers(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
) -> dict[str, Any]:
    """Menarik mutasi transfer antar-gudang aktif (dump-l-opbl.p, op-art=4, loeschflag=0) 100% baca-saja."""
    if not getattr(settings, "cloud_readonly", False):
        raise ForbiddenError("fetch_cloud_inventory_transfers hanya diizinkan pada mode cloud_readonly=True.")
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    cached_today = (
        cycle_cache.get("today")
        if (cycle_cache is not None and isinstance(cycle_cache.get("today"), str) and cycle_cache.get("today"))
        else None
    )
    cached_l_op = (
        cycle_cache.get("l_op_rows")
        if (cycle_cache is not None and isinstance(cycle_cache.get("l_op_rows"), list))
        else None
    )
    bdate = cached_today[:10] if cached_today else ""
    can_reuse_l_op = bool(
        cached_l_op is not None
        and bdate
        and date_to
        and date_to.strip()
        and date.fromisoformat(date_to.strip()).isoformat() < f"{bdate[:7]}-01"
    )
    if can_reuse_l_op:
        assert cached_l_op is not None
        l_op_rows: list[dict[str, Any]] = cached_l_op
    else:
        tr_calls: list[tuple[str, str, dict[str, Any]]] = []
        if not bdate:
            tr_calls.append(("today", "read-todaybl.p", {}))
        tr_calls.append(("l_op", "dump-l-opbl.p", {}))
        res = _call_cloud_readonly_batch(conn, settings, tr_calls, timeout_s=90)
        if not bdate:
            bdate = str(res.get("today", {}).get("to-day") or "").strip()[:10]
            if not bdate:
                raise CloudUpstreamError("Gagal membaca business_date dari read-todaybl.p pada inventory-transfers.")
            if cycle_cache is not None:
                cycle_cache["today"] = bdate
        l_op_rows = res.get("l_op", {}).get("t-l-op", [])
        if cycle_cache is not None:
            cycle_cache["l_op_rows"] = list(l_op_rows)

    eff_to = date.fromisoformat(date_to.strip()).isoformat() if (date_to and date_to.strip()) else bdate
    if date_from and date_from.strip():
        eff_from = date.fromisoformat(date_from.strip()).isoformat()
    else:
        to_obj = date.fromisoformat(eff_to)
        eff_from = date(to_obj.year, to_obj.month, 1).isoformat()
    if eff_to < eff_from:
        raise ValueError(f"date_to ({eff_to}) lebih kecil daripada date_from ({eff_from}).")

    items: list[dict[str, Any]] = []
    for row in l_op_rows:
        if int(row.get("op-art") or 0) != 4:
            continue
        # Di VHP OpenEdge l-op: loeschflag 0 = aktif normal, 1 = aktif non-PO (I2612...), 2 = dibatalkan/dihapus.
        if int(row.get("loeschflag") or 0) >= 2:
            continue
        qty = round(float(row.get("anzahl") or 0.0), 4)
        if qty <= 0:
            continue
        from_no = int(row.get("lager-nr") or 0)
        to_no = int(row.get("pos") or 0)
        art_no = int(row.get("artnr") or 0)
        if from_no <= 0 or to_no <= 0 or from_no == to_no or art_no <= 0:
            continue
        tx_date = str(row.get("datum") or "").strip()[:10]
        if not tx_date or tx_date < eff_from or tx_date > eff_to:
            continue
        doc_no = str(row.get("lscheinnr") or "").strip() or str(row.get("docu-nr") or "").strip()
        amount = round(float(row.get("warenwert") or 0.0), 4)
        raw_unit_price = round(float(row.get("einzelpreis") or 0.0), 4)
        unit_price = raw_unit_price if raw_unit_price > 0 else (round(amount / qty, 4) if amount > 0 else 0.0)
        items.append(
            {
                "transfer_date": tx_date,
                "doc_no": doc_no,
                "from_store_no": str(from_no).zfill(2),
                "to_store_no": str(to_no).zfill(2),
                "item_code": str(art_no),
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
        "stream": "inventory-transfers",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "business_date": bdate,
        "date_from": eff_from,
        "date_to": eff_to,
        "full_period_covered": True,
        "items": items,
        "summary": {
            "line_count": len(items),
        },
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def fetch_cloud_inventory_audit(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    period_month: str | None = None,
) -> dict[str, Any]:
    """Menarik saldo stok per gudang VHP (dump-l-bestandbl.p + ringkasan aktif dump-l-opbl.p) 100% baca-saja."""
    if not getattr(settings, "cloud_readonly", False):
        raise ForbiddenError("fetch_cloud_inventory_audit hanya diizinkan pada mode cloud_readonly=True.")
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    res = _call_cloud_readonly_batch(
        conn,
        settings,
        [
            ("today", "read-todaybl.p", {}),
            ("l_bestand", "dump-l-bestandbl.p", {}),
            ("l_op", "dump-l-opbl.p", {}),
        ],
        timeout_s=90,
    )
    bdate = str(res.get("today", {}).get("to-day") or "").strip()[:10]
    if not bdate:
        raise CloudUpstreamError("Gagal membaca business_date dari read-todaybl.p pada inventory-audit.")

    bestand_rows = res.get("l_bestand", {}).get("t-l-bestand", [])
    op_rows = res.get("l_op", {}).get("t-l-op", [])
    cycle_cache = _ACTIVE_CYCLE_CACHE.get()
    if cycle_cache is not None:
        cycle_cache["today"] = bdate
        cycle_cache["l_op_rows"] = list(op_rows)

    def _parse_anf_period_month(raw_val: Any) -> str | None:
        anf = str(raw_val or "").strip()[:10]
        if len(anf) != 10 or anf > bdate:
            return None
        try:
            anf_obj = date.fromisoformat(anf)
        except ValueError:
            return None
        return date(anf_obj.year, anf_obj.month, 1).isoformat()

    def _shift_month(pm_iso: str, delta_months: int) -> str:
        base = date.fromisoformat(pm_iso)
        total = (base.year * 12 + (base.month - 1)) + delta_months
        year, month0 = divmod(total, 12)
        return date(year, month0 + 1, 1).isoformat()

    active_month_counts: dict[str, int] = {}
    all_month_counts: dict[str, int] = {}
    active_group_month_counts: dict[str, dict[str, int]] = {}
    for row in bestand_rows:
        lager_no = int(row.get("lager-nr") or 0)
        art_no = int(row.get("artnr") or 0)
        if lager_no <= 0:
            continue
        pm_key = _parse_anf_period_month(row.get("anf-best-dat"))
        if pm_key is None:
            continue
        all_month_counts[pm_key] = all_month_counts.get(pm_key, 0) + 1
        is_active_row = (
            abs(float(row.get("anz-anf-best") or 0.0)) > 1e-6
            or abs(float(row.get("anz-eingang") or 0.0)) > 1e-6
            or abs(float(row.get("anz-ausgang") or 0.0)) > 1e-6
        )
        if is_active_row:
            active_month_counts[pm_key] = active_month_counts.get(pm_key, 0) + 1
            if art_no > 0:
                grp = str(art_no)[0]
                if grp in ("1", "2", "3"):
                    grp_counts = active_group_month_counts.setdefault(grp, {})
                    grp_counts[pm_key] = grp_counts.get(pm_key, 0) + 1

    if period_month and period_month.strip():
        pm_obj = date.fromisoformat(period_month.strip()[:10])
        resolved_period_month = date(pm_obj.year, pm_obj.month, 1).isoformat()
    else:
        chosen_counts = active_month_counts or all_month_counts
        if chosen_counts:
            resolved_period_month = max(chosen_counts.items(), key=lambda kv: (kv[1], kv[0]))[0]
        else:
            resolved_period_month = f"{bdate[:7]}-01"

    # Deteksi Close Inventory parsial lintas grup (Food/Beverage/Material) atau lintas gudang pada tgl 1-8:
    # bila grup aktif memiliki bulan dominan berbeda atau bulan tetangga (±1 bulan) masih memegang >=10%
    # baris aktif terhadap bulan utama, tandai `full_vhp_snapshot = False` agar auto-sync stok awal tidak
    # menimpa grup yang belum tutup bulan memakai saldo bulan sebelumnya ataupun menolkan stoknya.
    prev_period_month = _shift_month(resolved_period_month, -1)
    next_period_month = _shift_month(resolved_period_month, 1)
    resolved_active_cnt = active_month_counts.get(resolved_period_month, 0)
    prev_active_cnt = active_month_counts.get(prev_period_month, 0)
    next_active_cnt = active_month_counts.get(next_period_month, 0)
    newer_active_cnt = sum(cnt for pm, cnt in active_month_counts.items() if pm > resolved_period_month)
    group_dominant_months: dict[str, str] = {
        grp: max(cnts.items(), key=lambda kv: (kv[1], kv[0]))[0]
        for grp, cnts in active_group_month_counts.items()
        if cnts
    }
    adjacent_group_mismatch = any(
        dom in (prev_period_month, next_period_month) or dom > resolved_period_month
        for dom in group_dominant_months.values()
        if dom != resolved_period_month
    )
    significant_adjacent_mix = bool(
        resolved_active_cnt > 0
        and (
            (prev_active_cnt * 10 >= resolved_active_cnt)
            or (next_active_cnt * 10 >= resolved_active_cnt)
            or (newer_active_cnt * 10 >= resolved_active_cnt)
        )
    )
    partial_close_in_progress = bool(adjacent_group_mismatch or significant_adjacent_mix)
    full_vhp_snapshot = not partial_close_in_progress

    period_ym = resolved_period_month[:7]

    # Agregasi l-op aktif pada bulan yang diaudit untuk memisahkan receiving (op-art=1) dan transfer (op-art=2/4).
    op_agg: dict[tuple[str, str], dict[str, float]] = {}
    for row in op_rows:
        # Di VHP OpenEdge l-op: loeschflag 0 = aktif normal, 1 = aktif non-PO (I2612...), 2 = dibatalkan/dihapus.
        if int(row.get("loeschflag") or 0) >= 2:
            continue
        tx_date = str(row.get("datum") or "").strip()[:10]
        if not tx_date.startswith(period_ym):
            continue
        art_no = int(row.get("artnr") or 0)
        if art_no <= 0:
            continue
        qty = float(row.get("anzahl") or 0.0)
        if abs(qty) <= 1e-9:
            continue
        op_art = int(row.get("op-art") or 0)
        lager_no = int(row.get("lager-nr") or 0)
        if lager_no <= 0:
            continue
        item_code = str(art_no)
        store_key = (str(lager_no).zfill(2), item_code)
        if op_art == 1:
            bucket = op_agg.setdefault(store_key, {"rcv": 0.0, "tr_in": 0.0, "tr_out": 0.0})
            bucket["rcv"] += qty
        elif op_art == 2:
            bucket = op_agg.setdefault(store_key, {"rcv": 0.0, "tr_in": 0.0, "tr_out": 0.0})
            bucket["tr_in"] += qty
        elif op_art == 4:
            bucket = op_agg.setdefault(store_key, {"rcv": 0.0, "tr_in": 0.0, "tr_out": 0.0})
            bucket["tr_out"] += qty

    balance_map: dict[tuple[str, str], dict[str, Any]] = {}
    for row in bestand_rows:
        lager_no = int(row.get("lager-nr") or 0)
        art_no = int(row.get("artnr") or 0)
        if lager_no <= 0 or art_no <= 0:
            continue
        row_pm = _parse_anf_period_month(row.get("anf-best-dat"))
        raw_opening = float(row.get("anz-anf-best") or 0.0)
        raw_in_qty = float(row.get("anz-eingang") or 0.0)
        raw_out_qty = float(row.get("anz-ausgang") or 0.0)
        actual = raw_opening + raw_in_qty - raw_out_qty
        # Baris lama yang belum digulirkan sejak bulan sebelum `resolved_period_month` (mis. arsip dormant 2024):
        # saldo bawaannya ke bulan ini adalah `actual`, bukan `anz-anf-best` historis (mencegah kebocoran saldo 5 - 5 = 0).
        if row_pm is not None and row_pm < resolved_period_month:
            opening = actual
            in_qty = 0.0
            out_qty = 0.0
        else:
            opening = raw_opening
            in_qty = raw_in_qty
            out_qty = raw_out_qty
        key = (str(lager_no).zfill(2), str(art_no))
        cur = balance_map.get(key)
        if cur is None:
            balance_map[key] = {
                "store_no": key[0],
                "item_code": key[1],
                "opening_qty": opening,
                "in_qty": in_qty,
                "out_qty": out_qty,
                "actual_qty": actual,
            }
        else:
            cur["opening_qty"] += opening
            cur["in_qty"] += in_qty
            cur["out_qty"] += out_qty
            cur["actual_qty"] += actual

    for key, ops in op_agg.items():
        if key not in balance_map:
            balance_map[key] = {
                "store_no": key[0],
                "item_code": key[1],
                "opening_qty": 0.0,
                "in_qty": 0.0,
                "out_qty": 0.0,
                "actual_qty": 0.0,
            }

    balances: list[dict[str, Any]] = []
    stores_seen: set[str] = set()
    for key in sorted(balance_map.keys()):
        b = balance_map[key]
        ops = op_agg.get(key)
        opening = round(b["opening_qty"], 4)
        in_qty = round(b["in_qty"], 4)
        out_qty = round(b["out_qty"], 4)
        actual = round(b["actual_qty"], 4)
        rcv_in = round(ops["rcv"], 4) if ops else 0.0
        tr_in = round(ops["tr_in"], 4) if ops else 0.0
        tr_out = round(ops["tr_out"], 4) if ops else 0.0
        if (
            abs(opening) <= 1e-6
            and abs(in_qty) <= 1e-6
            and abs(out_qty) <= 1e-6
            and abs(actual) <= 1e-6
            and abs(rcv_in) <= 1e-6
            and abs(tr_in) <= 1e-6
            and abs(tr_out) <= 1e-6
        ):
            continue
        stores_seen.add(b["store_no"])
        entry: dict[str, Any] = {
            "store_no": b["store_no"],
            "item_code": b["item_code"],
            "opening_qty": opening,
            "in_qty": in_qty,
            "out_qty": out_qty,
            "actual_qty": actual,
        }
        if abs(rcv_in) > 1e-6:
            entry["receiving_in_qty"] = rcv_in
        if abs(tr_in) > 1e-6:
            entry["transfer_in_qty"] = tr_in
        if abs(tr_out) > 1e-6:
            entry["transfer_out_qty"] = tr_out
        balances.append(entry)

    return {
        "stream": "inventory-audit",
        "source": "VHP Cloud ReadOnly",
        "readonly_enforced": True,
        "business_date": bdate,
        "period_month": resolved_period_month,
        "full_vhp_snapshot": full_vhp_snapshot,
        "balances": balances,
        "summary": {
            "balance_rows": len(balances),
            "stores_count": len(stores_seen),
            "partial_close_in_progress": partial_close_in_progress,
        },
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


# ---------------------------------------------------------------------------
# Agregasi Demografi Tamu Menginap Kamar & Resort (100% Baca-Saja, Nol PII, Nol Rupiah)
# ---------------------------------------------------------------------------

GUEST_AGE_BUCKETS: tuple[str, ...] = (
    "13-17",
    "18-24",
    "25-34",
    "35-44",
    "45-54",
    "55-64",
    "65+",
)

_FEMALE_GENDER_TOKENS: frozenset[str] = frozenset({"F", "FEMALE", "P", "PEREMPUAN", "W", "WANITA"})
_MALE_GENDER_TOKENS: frozenset[str] = frozenset({"M", "MALE", "L", "LAKI", "LAKI-LAKI", "PRIA"})
_FEMALE_TITLE_TOKENS: frozenset[str] = frozenset(
    {"MRS", "MS", "MISS", "NY", "NYONYA", "IBU", "MADAM", "MADAME", "MME", "MLLE", "NONA", "NN", "LADY", "DRA"}
)
_MALE_TITLE_TOKENS: frozenset[str] = frozenset({"MR", "TN", "TUAN", "BPK", "BAPAK", "SIR", "DRS", "H"})

# Pemetaan kata kunci kota/kabupaten Indonesia kanonis agar selaras dengan demografi Instagram & TikTok
# sekaligus mencegah kebocoran alamat jalan mentah (PII). Urutan penting: frasa lebih spesifik lebih dulu.
_CANONICAL_CITY_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:TANG+ERANG\s+SELATAN|TANGSEL|SERPONG|BSD|CIPUTAT|PAMULANG|BINTARO|PONDOK\s+AREN)\b"), "Tangerang Selatan"),
    (re.compile(r"\b(?:TANG+ERANG|CIKUPA|BALARAJA|CURUG|TIGARAKSA|PASAR\s+KEMIS|KELAPA\s+DUA|KARAWACI|CILEDUG|CIPONDOH)\b"), "Tangerang"),
    (re.compile(r"\b(?:JAKARTA(?:\s+(?:BARAT|TIMUR|SELATAN|UTARA|PUSAT))?|DKI\s*JAKARTA|JKT|JKB|JKS|JKU|JKP|JAKBAR|JAKSEL|JAKTIM|JAKUT|JAKPUS|KEMANG|KEBAYORAN|MENTENG|PLUIT|KELAPA\s+GADING|CENGKARENG|TEBET)\b"), "Jakarta"),
    (re.compile(r"\b(?:CILEGON|CIEGON|CIELGON|CLEGON|CILEGOON|MERAK|CIWANDAN|GEROGOL|CITANGKIL|JOMBANG\s+CILEGON)\b"), "Cilegon"),
    (re.compile(r"\b(?:SERANG|SEANG|SERNG|ANYER|ANYAR|CINANGKA|KRAMATWATU|BOJONEGARA|CIKANDE|CIRUAS|BAROS|WALANTAKA|KASU?MEN|CIPOCOK)\b"), "Serang"),
    (re.compile(r"\b(?:PANDEGLANG|PANDEDGLANG|LABUAN|CARITA|MENES|SAKUR|CADASARI|KARANG\s+TANJUNG)\b"), "Pandeglang"),
    (re.compile(r"\b(?:LEBAK|LEBAL|RANGKAS\s*BITUNG|MAJA|BAYAH|MALINGPING)\b"), "Lebak"),
    (re.compile(r"\b(?:BEKASI|CIKARANG|TAMBUN|CIBITUNG|JATIASIH|PONDOK\s+GEDE|BABELAN)\b"), "Bekasi"),
    (re.compile(r"\b(?:BOGOR|CIBINONG|SENTUL|CIBUBUR|GUNUNG\s+PUTRI|PARUNG|CIAWI|CILEUNGSI|BOJONG\s*GEDE)\b"), "Bogor"),
    (re.compile(r"\b(?:DEPOK|CINERE|SAWANGAN|MARGONDA|CIMANGGIS|SUKMAJAYA|BEJI)\b"), "Depok"),
    (re.compile(r"\b(?:BANDUNG(?:\s+BARAT)?|CIMAHI|LEMBANG|SOREANG|PADALARANG|SUMEDANG)\b"), "Bandung"),
    (re.compile(r"\b(?:KARAWANG|KARWANG|CIKAMPEK|KLARI|TELUKJAMBE)\b"), "Karawang"),
    (re.compile(r"\b(?:PURWAKARTA)\b"), "Purwakarta"),
    (re.compile(r"\b(?:SUBANG)\b"), "Subang"),
    (re.compile(r"\b(?:CIREBON|INDRAMAYU|MAJALENGKA|KUNINGAN)\b"), "Cirebon"),
    (re.compile(r"\b(?:SUKABUMI|CIANJUR)\b"), "Sukabumi"),
    (re.compile(r"\b(?:GARUT)\b"), "Garut"),
    (re.compile(r"\b(?:TASIK\s*MALAYA|TASILMALAYA|CIAMIS)\b"), "Tasikmalaya"),
    (re.compile(r"\b(?:BANDAR\s+LAMPUNG|LAMPUNG(?:\s+(?:TIMUR|SELATAN|TENGAH|UTARA|BARAT))?|METRO\s+LAMPUNG)\b"), "Lampung"),
    (re.compile(r"\b(?:SEMARANG|SERMARANG|UNGARAN|SALATIGA)\b"), "Semarang"),
    (re.compile(r"\b(?:YOGYAKARTA|JOGJA(?:KARTA)?|SLEMAN|BANTUL)\b"), "Yogyakarta"),
    (re.compile(r"\b(?:SURAKARTA|SOLO)\b"), "Surakarta"),
    (re.compile(r"\b(?:PURWOKERTO|BANYUMAS)\b"), "Purwokerto"),
    (re.compile(r"\b(?:PURBALINGGA)\b"), "Purbalingga"),
    (re.compile(r"\b(?:TEGAL|BREBES|PEMALANG|PEKALONGAN)\b"), "Tegal"),
    (re.compile(r"\b(?:CILACAP|KEBUMEN|MAGELANG|KUDUS|JEPARA|PATI)\b"), "Jawa Tengah"),
    (re.compile(r"\b(?:SURABAYA|SIDOARJO|GRESIK)\b"), "Surabaya"),
    (re.compile(r"\b(?:MALANG|BATU\s+MALANG)\b"), "Malang"),
    (re.compile(r"\b(?:KEDIRI|MOJOKERTO|JEMBER|MADIUN|PASURUAN|PROBOLINGGO|BANYUWANGI)\b"), "Jawa Timur"),
    (re.compile(r"\b(?:MEDAN|DELI\s+SERDANG|BINJAI)\b"), "Medan"),
    (re.compile(r"\b(?:PALEMBANG)\b"), "Palembang"),
    (re.compile(r"\b(?:PEKANBARU)\b"), "Pekanbaru"),
    (re.compile(r"\b(?:PADANG|BUKITTINGGI)\b"), "Padang"),
    (re.compile(r"\b(?:BATAM|TANJUNG\s+PINANG)\b"), "Batam"),
    (re.compile(r"\b(?:BENGKULU)\b"), "Bengkulu"),
    (re.compile(r"\b(?:JAMBI)\b"), "Jambi"),
    (re.compile(r"\b(?:BANDA\s+ACEH|ACEH)\b"), "Aceh"),
    (re.compile(r"\b(?:DENPASAR|BADUNG|GIANYAR|UBUD|KUTA|BULELENG|BALI)\b"), "Bali"),
    (re.compile(r"\b(?:MAKASSAR|GOWA)\b"), "Makassar"),
    (re.compile(r"\b(?:MANADO)\b"), "Manado"),
    (re.compile(r"\b(?:BALIKPAPAN|SAMARINDA)\b"), "Balikpapan"),
    (re.compile(r"\b(?:BANJARMASIN|BANJARBARU)\b"), "Banjarmasin"),
    (re.compile(r"\b(?:PONTIANAK)\b"), "Pontianak"),
    (re.compile(r"\b(?:MATARAM|LOMBOK)\b"), "Mataram"),
)

# Nilai negara, provinsi, kode wilayah, atau placeholder yang tidak boleh lolos sebagai nama kota pada fallback.
_NON_CITY_TOKENS: frozenset[str] = frozenset(
    {
        "INDONESIA",
        "INA",
        "IDN",
        "JEPANG",
        "JAPAN",
        "AUSTRALIA",
        "KOREA",
        "KOREA SELATAN",
        "SOUTH KOREA",
        "CHINA",
        "TIONGKOK",
        "INDIA",
        "MALAYSIA",
        "SINGAPURA",
        "SINGAPORE",
        "THAILAND",
        "VIETNAM",
        "FILIPINA",
        "PHILIPPINES",
        "AMERIKA",
        "AMERIKA SERIKAT",
        "USA",
        "UNITED STATES",
        "INGGRIS",
        "UNITED KINGDOM",
        "JERMAN",
        "GERMANY",
        "BELANDA",
        "NETHERLANDS",
        "PRANCIS",
        "FRANCE",
        "ITALIA",
        "ITALY",
        "RUSIA",
        "RUSSIA",
        "RUSSIAN FEDERATION",
        "ARAB SAUDI",
        "SAUDI ARABIA",
        "TAIWAN",
        "SUDAN",
        "BANTEN",
        "BNT",
        "DKI",
        "WJV",
        "CJV",
        "EJV",
        "LMG",
        "JAWA BARAT",
        "WEST JAVA",
        "CENTRAL JAVA",
        "EAST JAVA",
        "SUMATERA UTARA",
        "SUMATERA SELATAN",
        "SUMATERA BARAT",
        "SULAWESI SELATAN",
        "SULAWESI UTARA",
        "SULAWESI TENGGARA",
        "SULAWESI BARAT",
        "KALIMANTAN TIMUR",
        "KALIMANTAN BARAT",
        "KALIMANTAN SELATAN",
        "KALIMANTAN TENGAH",
        "RIAU",
        "KEPULAUAN RIAU",
        "PAPUA",
        "MALUKU",
        "UNKNOWN",
        "NONE",
        "NULL",
        "OTHER",
        "LAINNYA",
        "TEST",
        "HOTEL",
        "RESORT",
        "GUEST",
        "TAMU",
    }
)

_STREET_ADDRESS_RE = re.compile(
    r"(?:\d|\b(?:JL|JLN|JALAN|GG|GANG|RT|RW|NO|NOMOR|BLOK|BLK|KP|KAMPUNG|PERUM|PERUMAHAN|KOMP|KOMPLEK|KOMPLEKS|DESA|KEL|KELURAHAN|KEC|KECAMATAN|LINK|LINGK|LINGKUNGAN|RUKO|APT|APARTEMEN|TOWER|LT|LANTAI|KAV|KAVLING|BUKIT|VILLA|CLUSTER|RESIDENCE|GRAHA|GRIYA|PURI|TAMAN|PONDOK)\b)",
    re.IGNORECASE,
)

_PROVINCE_ID_MAP: dict[str, str] = {
    "BNT": "Banten",
    "BANTEN": "Banten",
    "DKI": "DKI Jakarta",
    "DKI JAKARTA": "DKI Jakarta",
    "JAKARTA": "DKI Jakarta",
    "WJV": "Jawa Barat",
    "WEST JAVA": "Jawa Barat",
    "JAWA BARAT": "Jawa Barat",
    "CJV": "Jawa Tengah",
    "CENTRAL JAVA": "Jawa Tengah",
    "JAWA TENGAH": "Jawa Tengah",
    "EJV": "Jawa Timur",
    "EAST JAVA": "Jawa Timur",
    "JAWA TIMUR": "Jawa Timur",
    "DIY": "DI Yogyakarta",
    "DI YOGYAKARTA": "DI Yogyakarta",
    "YOGYAKARTA": "DI Yogyakarta",
    "LMG": "Lampung",
    "LAMPUNG": "Lampung",
    "NSM": "Sumatera Utara",
    "NORTH SUMATERA": "Sumatera Utara",
    "NORTH SUMATRA": "Sumatera Utara",
    "SUS": "Sumatera Selatan",
    "SOUTH SUMATERA": "Sumatera Selatan",
    "SOUTH SUMATRA": "Sumatera Selatan",
    "SMW": "Sumatera Barat",
    "WEST SUMATERA": "Sumatera Barat",
    "WEST SUMATRA": "Sumatera Barat",
    "BNG": "Bengkulu",
    "BENGKULU": "Bengkulu",
    "RIA": "Riau",
    "RIAU": "Riau",
    "KPR": "Kepulauan Riau",
    "KEPRI": "Kepulauan Riau",
    "KEP. RIAU": "Kepulauan Riau",
    "RIAU ISLAND": "Kepulauan Riau",
    "RIAU ISLANDS": "Kepulauan Riau",
    "KEPULAUAN RIAU": "Kepulauan Riau",
    "JMB": "Jambi",
    "JAMBI": "Jambi",
    "ACH": "Aceh",
    "NAD": "Aceh",
    "ACEH": "Aceh",
    "NANGGROE ACEH DARUSSALAM": "Aceh",
    "NANGGROE ACEH DARRUSALAM": "Aceh",
    "BABEL": "Bangka Belitung",
    "BANGKA BELITUNG": "Bangka Belitung",
    "KEPULAUAN BANGKA BELITUNG": "Bangka Belitung",
    "BLI": "Bali",
    "BALI": "Bali",
    "NTB": "Nusa Tenggara Barat",
    "WEST NUSA TENGGARA": "Nusa Tenggara Barat",
    "NUSA TENGGARA BARAT": "Nusa Tenggara Barat",
    "NTT": "Nusa Tenggara Timur",
    "EAST NUSA TENGGARA": "Nusa Tenggara Timur",
    "NUSA TENGGARA TIMUR": "Nusa Tenggara Timur",
    "SSL": "Sulawesi Selatan",
    "SOUTH SULAWESI": "Sulawesi Selatan",
    "NSL": "Sulawesi Utara",
    "NORTH SULAWESI": "Sulawesi Utara",
    "SOUTH EAST SULAWESI": "Sulawesi Tenggara",
    "SOUTHEAST SULAWESI": "Sulawesi Tenggara",
    "SULAWESI TENGGARA": "Sulawesi Tenggara",
    "WEST SULAWESI": "Sulawesi Barat",
    "SULAWESI BARAT": "Sulawesi Barat",
    "CENTRAL SULAWESI": "Sulawesi Tengah",
    "SULAWESI TENGAH": "Sulawesi Tengah",
    "GORONTALO": "Gorontalo",
    "EKL": "Kalimantan Timur",
    "EAST KALIMANTAN": "Kalimantan Timur",
    "SKL": "Kalimantan Selatan",
    "SOUTH KALIMANTAN": "Kalimantan Selatan",
    "WKL": "Kalimantan Barat",
    "WEST KALIMANTAN": "Kalimantan Barat",
    "CKL": "Kalimantan Tengah",
    "CENTRAL KALIMANTAN": "Kalimantan Tengah",
    "NORTH KALIMANTAN": "Kalimantan Utara",
    "KALIMANTAN UTARA": "Kalimantan Utara",
    "MALUKU": "Maluku",
    "NORTH MALUKU": "Maluku Utara",
    "MALUKU UTARA": "Maluku Utara",
    "PAPUA": "Papua",
    "WEST PAPUA": "Papua Barat",
    "PAPUA BARAT": "Papua Barat",
}

_NATIONALITY_ID_MAP: dict[str, str] = {
    "INA": "Indonesia",
    "IDN": "Indonesia",
    "INDONESIA": "Indonesia",
    "CHN": "China",
    "CHINA": "China",
    "KRS": "Korea Selatan",
    "KOR": "Korea Selatan",
    "SOUTH KOREA": "Korea Selatan",
    "KOREA": "Korea Selatan",
    "KOREA, REPUBLIC OF": "Korea Selatan",
    "REPUBLIC OF KOREA": "Korea Selatan",
    "IND": "India",
    "INDIA": "India",
    "MYS": "Malaysia",
    "MAL": "Malaysia",
    "MALAYSIA": "Malaysia",
    "SGP": "Singapura",
    "SIN": "Singapura",
    "SINGAPORE": "Singapura",
    "JPN": "Jepang",
    "JAP": "Jepang",
    "JAPAN": "Jepang",
    "USA": "Amerika Serikat",
    "UNITED STATES": "Amerika Serikat",
    "UNITED STATES OF AMERICA": "Amerika Serikat",
    "AUS": "Australia",
    "AUSTRALIA": "Australia",
    "GBR": "Inggris",
    "UK": "Inggris",
    "UNITED KINGDOM": "Inggris",
    "SAU": "Arab Saudi",
    "SAUDI ARABIA": "Arab Saudi",
    "UAE": "Uni Emirat Arab",
    "UNITED ARAB EMIRATES": "Uni Emirat Arab",
    "TWN": "Taiwan",
    "TAIWAN": "Taiwan",
    "THA": "Thailand",
    "THAILAND": "Thailand",
    "PHL": "Filipina",
    "PHILIPPINES": "Filipina",
    "VNM": "Vietnam",
    "VIETNAM": "Vietnam",
    "DEU": "Jerman",
    "GER": "Jerman",
    "GERMANY": "Jerman",
    "FRA": "Prancis",
    "FRANCE": "Prancis",
    "NLD": "Belanda",
    "NETHERLANDS": "Belanda",
    "RUS": "Rusia",
    "RUSSIA": "Rusia",
    "RUSSIAN FEDERATION": "Rusia",
    "ITA": "Italia",
    "ITALY": "Italia",
    "CHE": "Swiss",
    "SWITZERLAND": "Swiss",
    "BEL": "Belgia",
    "BELGIUM": "Belgia",
    "ESP": "Spanyol",
    "SPAIN": "Spanyol",
    "SWE": "Swedia",
    "SWEDEN": "Swedia",
    "CAN": "Kanada",
    "CANADA": "Kanada",
    "NZL": "Selandia Baru",
    "NEW ZEALAND": "Selandia Baru",
    "BRN": "Brunei",
    "BRUNEI DARUSSALAM": "Brunei",
    "EGY": "Mesir",
    "EGYPT": "Mesir",
    "TUR": "Turki",
    "TURKEY": "Turki",
    "TURKIYE": "Turki",
    "PAK": "Pakistan",
    "PAKISTAN": "Pakistan",
    "SDN": "Sudan",
    "SUDAN": "Sudan",
}


def resolve_guest_gender(geschlecht: Any, anrede1: Any) -> tuple[str, bool]:
    """Menentukan jenis kelamin tamu dari `geschlecht` + `anrede1`.

    Di VHP, baik `geschlecht` (`M`/`MALE`) maupun `anrede1` (`MR.`) merupakan nilai bawaan
    layar reservasi. Oleh karena itu, penanda perempuan eksplisit pada salah satu kolom
    (`F`/`FEMALE` atau `MRS.`/`MS.`/`NY.`/`IBU`) selalu dihitung sebagai `female`, dan bila
    `geschlecht` masih tertinggal `M`/`MALE` sementara sapaannya perempuan, dicatat sebagai
    `corrected_from_title=True` untuk transparansi mutu data.
    """
    sex_clean = re.sub(r"[^A-Z-]+", "", str(geschlecht or "").strip().upper())
    title_clean = re.sub(r"[^A-Z]+", "", str(anrede1 or "").strip().upper())

    sex_is_female = sex_clean in _FEMALE_GENDER_TOKENS
    sex_is_male = sex_clean in _MALE_GENDER_TOKENS
    title_is_female = title_clean in _FEMALE_TITLE_TOKENS
    title_is_male = title_clean in _MALE_TITLE_TOKENS

    if sex_is_female:
        return ("female", False)
    if title_is_female:
        return ("female", sex_is_male)
    if sex_is_male or title_is_male:
        return ("male", False)
    return ("unknown", False)


def classify_guest_age_bucket(birth_date_raw: Any, ref_date_iso: str) -> str | None:
    """Menghitung rentang usia (selaras Instagram/TikTok) pada tanggal kedatangan; menolak tanggal lahir mustahil."""
    bd_str = str(birth_date_raw or "").strip()[:10]
    ref_str = str(ref_date_iso or "").strip()[:10]
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", bd_str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", ref_str):
        return None
    try:
        dob = date.fromisoformat(bd_str)
        ref = date.fromisoformat(ref_str)
    except ValueError:
        return None
    if dob >= ref or dob.year < 1920:
        return None
    age = ref.year - dob.year - ((ref.month, ref.day) < (dob.month, dob.day))
    if age < 13 or age > 105:
        return None
    if age <= 17:
        return "13-17"
    if age <= 24:
        return "18-24"
    if age <= 34:
        return "25-34"
    if age <= 44:
        return "35-44"
    if age <= 54:
        return "45-54"
    if age <= 64:
        return "55-64"
    return "65+"


def normalize_guest_city(wohnort: Any, fallback_addresses: list[Any] | None = None) -> str | None:
    """Menormalkan kota asal tamu dari `wohnort` (dan fallback kata kunci kota dari alamat) tanpa pernah meloloskan PII jalan."""
    primary = re.sub(r"\s+", " ", str(wohnort or "").strip().upper())
    primary = re.sub(r"^(?:KOTA|KAB\.?|KABUPATEN|ADM\.?)\s+", "", primary).strip(" ,.-/")

    if primary:
        for pattern, canonical in _CANONICAL_CITY_PATTERNS:
            if pattern.search(primary):
                return canonical
        # Terima teks kota bersih bebas angka, negara/provinsi, & kata alamat jalan; tolak teks alamat pribadi.
        if (
            3 <= len(primary) <= 32
            and primary not in _NON_CITY_TOKENS
            and not _STREET_ADDRESS_RE.search(primary)
            and re.fullmatch(r"[A-Z][A-Z\s'-]{1,30}[A-Z]", primary)
            and len(primary.split()) <= 3
        ):
            return primary.title()

    # Fallback alamat hanya boleh mencocokkan daftar nama kota kanonis (tidak pernah mengembalikan teks alamat mentah).
    for raw_addr in fallback_addresses or []:
        addr_upper = re.sub(r"\s+", " ", str(raw_addr or "").strip().upper())
        if not addr_upper:
            continue
        for pattern, canonical in _CANONICAL_CITY_PATTERNS:
            if pattern.search(addr_upper):
                return canonical

    return None


def normalize_province_name(code_raw: Any, province_by_code: dict[str, str] | None = None) -> str | None:
    """Mengubah kode provinsi `nation2` VHP menjadi nama provinsi Bahasa Indonesia baku."""
    code = str(code_raw or "").strip().upper()
    if not code:
        return None
    if code in _PROVINCE_ID_MAP:
        return _PROVINCE_ID_MAP[code]
    if province_by_code and code in province_by_code:
        decoded = str(province_by_code[code] or "").strip()
        if decoded:
            mapped = _PROVINCE_ID_MAP.get(decoded.upper())
            return mapped or decoded
    return None


def normalize_nationality_name(
    nation1_raw: Any,
    land_raw: Any = "",
    country_by_code: dict[str, str] | None = None,
) -> str | None:
    """Mengubah kode kewarganegaraan `nation1`/`land` VHP menjadi nama negara Bahasa Indonesia baku."""
    for raw in (nation1_raw, land_raw):
        code = str(raw or "").strip().upper()
        if not code:
            continue
        if code in _NATIONALITY_ID_MAP:
            return _NATIONALITY_ID_MAP[code]
        if country_by_code and code in country_by_code:
            decoded = str(country_by_code[code] or "").strip()
            if decoded:
                mapped = _NATIONALITY_ID_MAP.get(decoded.upper())
                return mapped or decoded.title()
    return None


def aggregate_guest_demographics_by_day(
    *,
    reslines: list[dict[str, Any]],
    guests_by_id: dict[int, dict[str, Any]],
    date_from: str,
    date_to: str,
    business_date: str,
    sleeping_rooms: set[str] | None = None,
    province_by_code: dict[str, str] | None = None,
    country_by_code: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Mengagregasikan demografi tamu menginap aktual per tanggal check-in (`ankunft`), 100% bebas PII dan rupiah.

    Hanya menghitung reservasi yang benar-benar sudah check-in (`active-flag=1, resstatus=6`) atau
    check-out (`active-flag=2, resstatus=8`), berbayar (`gratis=0`), kamar tidur (`sleeping_rooms`),
    dan profil tamu individu (`karteityp=0`). Tamu yang memesan multi-kamar pada tanggal kedatangan
    sama dihitung sekali pada `guests` dan tetap dicatat penuh pada `room_stays`.
    """
    buckets: dict[str, dict[str, Any]] = {}
    seen_guest_day: set[tuple[str, int]] = set()
    seen_resline_keys: set[tuple[int, int]] = set()

    for rl in reslines:
        af = int(rl.get("active-flag") or 0)
        rs = int(rl.get("resstatus") or 0)
        if not ((af == 2 and rs == 8) or (af == 1 and rs == 6)):
            continue
        rnr = int(rl.get("resnr") or 0)
        rlnr = int(rl.get("reslinnr") or 0)
        if rnr > 0 and rlnr > 0:
            rl_key = (rnr, rlnr)
            if rl_key in seen_resline_keys:
                continue
            seen_resline_keys.add(rl_key)
        if int(rl.get("gratis") or 0) > 0:
            continue
        arr = str(rl.get("ankunft") or "").strip()[:10]
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", arr):
            continue
        if arr < date_from or arr > date_to:
            continue
        zinr = str(rl.get("zinr") or "").strip()
        if sleeping_rooms and zinr and zinr not in sleeping_rooms:
            continue
        gnr = int(rl.get("gastnrmember") or 0)
        if gnr <= 0:
            continue
        guest = guests_by_id.get(gnr)
        if guest is None:
            continue
        if int(guest.get("karteityp") or 0) != 0:
            continue

        day_bucket = buckets.get(arr)
        if day_bucket is None:
            day_bucket = {
                "date": arr,
                "guests": 0,
                "room_stays": 0,
                "gender": {"female": 0, "male": 0, "unknown": 0, "corrected_from_title": 0},
                "ages": {k: 0 for k in GUEST_AGE_BUCKETS},
                "age_known": 0,
                "age_unknown": 0,
                "cities": {},
                "city_known": 0,
                "city_unknown": 0,
                "provinces": {},
                "province_known": 0,
                "province_unknown": 0,
                "nationalities": {},
                "nationality_known": 0,
                "nationality_unknown": 0,
            }
            buckets[arr] = day_bucket

        room_qty = max(1, int(rl.get("zimmeranz") or 1))
        day_bucket["room_stays"] += room_qty

        guest_day_key = (arr, gnr)
        if guest_day_key in seen_guest_day:
            continue
        seen_guest_day.add(guest_day_key)
        day_bucket["guests"] += 1

        gender_key, corrected = resolve_guest_gender(guest.get("geschlecht"), guest.get("anrede1"))
        day_bucket["gender"][gender_key] += 1
        if corrected:
            day_bucket["gender"]["corrected_from_title"] += 1

        age_bucket = classify_guest_age_bucket(guest.get("geburtdatum1"), arr)
        if age_bucket is not None:
            day_bucket["ages"][age_bucket] += 1
            day_bucket["age_known"] += 1
        else:
            day_bucket["age_unknown"] += 1

        city = normalize_guest_city(
            guest.get("wohnort"),
            [guest.get("adresse1"), guest.get("adresse2"), guest.get("adresse3")],
        )
        if city:
            day_bucket["cities"][city] = int(day_bucket["cities"].get(city, 0)) + 1
            day_bucket["city_known"] += 1
        else:
            day_bucket["city_unknown"] += 1

        prov = normalize_province_name(guest.get("nation2"), province_by_code)
        if prov:
            day_bucket["provinces"][prov] = int(day_bucket["provinces"].get(prov, 0)) + 1
            day_bucket["province_known"] += 1
        else:
            day_bucket["province_unknown"] += 1

        nat = normalize_nationality_name(guest.get("nation1"), guest.get("land"), country_by_code)
        if nat:
            day_bucket["nationalities"][nat] = int(day_bucket["nationalities"].get(nat, 0)) + 1
            day_bucket["nationality_known"] += 1
        else:
            day_bucket["nationality_unknown"] += 1

    daily_out: list[dict[str, Any]] = []
    for day_iso in sorted(buckets.keys()):
        b = buckets[day_iso]
        b["cities"] = dict(sorted(b["cities"].items(), key=lambda kv: (-kv[1], kv[0])))
        b["provinces"] = dict(sorted(b["provinces"].items(), key=lambda kv: (-kv[1], kv[0])))
        b["nationalities"] = dict(sorted(b["nationalities"].items(), key=lambda kv: (-kv[1], kv[0])))
        daily_out.append(b)

    return {
        "pii_masked": True,
        "business_date": business_date,
        "date_from": date_from,
        "date_to": date_to,
        "daily": daily_out,
    }


def fetch_cloud_guest_demographics(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    date_from: str,
    date_to: str,
    prefetched_reslines_active: list[dict[str, Any]] | None = None,
    prefetched_sleeping_rooms: set[str] | None = None,
    prefetched_business_date: str | None = None,
) -> dict[str, Any]:
    """Menarik agregat demografi tamu check-in Kamar & Resort secara 100% baca-saja dari VHP Cloud (nol PII, nol rupiah)."""
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)

    w1_calls: list[tuple[str, str, dict[str, Any]]] = [
        ("rl82", "read-res-linebl.p", {"case-type": 82, "resstat": 8, "actFlag": 2}),
        ("nat_countries", "read-nation1bl.p", {"case-type": 2, "int1": 0, "int2": 0, "int3": 0, "char1": "", "char2": "", "logic1": False}),
    ]
    if prefetched_business_date is None:
        w1_calls.append(("today", "read-todaybl.p", {}))
    if prefetched_reslines_active is None:
        w1_calls.append(("rl77", "read-res-linebl.p", {"case-type": 77, "resstat": 0, "actFlag": 0, "arrive": None, "depart": None}))
    if prefetched_sleeping_rooms is None:
        w1_calls.append(("zimmer", "read-zimmerbl.p", {"case-type": 7, "rmNo": "", "zikatNo": 0, "setupNo": 0}))

    w1 = _call_cloud_readonly_batch(conn, settings, w1_calls)
    bdate = prefetched_business_date or str(w1.get("today", {}).get("to-day") or "").strip()[:10] or date_to
    rl82 = w1.get("rl82", {}).get("t-res-line", [])
    rl77 = prefetched_reslines_active if prefetched_reslines_active is not None else w1.get("rl77", {}).get("t-res-line", [])
    if prefetched_sleeping_rooms is not None:
        sleeping_rooms = prefetched_sleeping_rooms
    else:
        sleeping_rooms = {
            str(z.get("zinr") or "").strip()
            for z in w1.get("zimmer", {}).get("t-zimmer", [])
            if bool(z.get("sleeping", True)) and str(z.get("zinr") or "").strip()
        }

    country_by_code: dict[str, str] = {}
    for row in w1.get("nat_countries", {}).get("t-nation", []):
        k = str(row.get("kurzbez") or "").strip().upper()
        v = str(row.get("bezeich") or "").strip()
        if k and v:
            country_by_code[k] = v

    combined_reslines = [*rl82, *rl77]
    target_gastnrs: set[int] = set()
    for rl in combined_reslines:
        af = int(rl.get("active-flag") or 0)
        rs = int(rl.get("resstatus") or 0)
        if not ((af == 2 and rs == 8) or (af == 1 and rs == 6)):
            continue
        if int(rl.get("gratis") or 0) > 0:
            continue
        arr = str(rl.get("ankunft") or "").strip()[:10]
        if arr < date_from or arr > date_to:
            continue
        zinr = str(rl.get("zinr") or "").strip()
        if sleeping_rooms and zinr and zinr not in sleeping_rooms:
            continue
        gnr = int(rl.get("gastnrmember") or 0)
        if gnr > 0:
            target_gastnrs.add(gnr)

    guests_by_id: dict[int, dict[str, Any]] = {}
    sorted_gnrs = sorted(target_gastnrs)
    if sorted_gnrs:
        guest_calls = [(f"g_{gnr}", "read-guestbl.p", {"case-type": 1, "gastNo": gnr}) for gnr in sorted_gnrs]
        g_res = _call_cloud_readonly_batch(conn, settings, guest_calls)
        for gnr in sorted_gnrs:
            rows = g_res.get(f"g_{gnr}", {}).get("t-guest", [])
            if rows:
                guests_by_id[gnr] = rows[0]

    # Pecahkan kode provinsi (nation2) yang belum tercakup peta kanonis lewat read-nationbl.p
    unknown_prov_codes = sorted(
        {
            str(g.get("nation2") or "").strip().upper()
            for g in guests_by_id.values()
            if str(g.get("nation2") or "").strip().upper()
            and str(g.get("nation2") or "").strip().upper() not in _PROVINCE_ID_MAP
        }
    )
    province_by_code: dict[str, str] = {}
    if unknown_prov_codes:
        p_batch = [
            (f"p_{code}", "read-nationbl.p", {"natBez": code, "natName": "", "natNo": 0})
            for code in unknown_prov_codes
        ]
        p_res = _call_cloud_readonly_batch(conn, settings, p_batch)
        for code in unknown_prov_codes:
            rows = p_res.get(f"p_{code}", {}).get("t-nation", [])
            if rows and str(rows[0].get("bezeich") or "").strip():
                province_by_code[code] = str(rows[0]["bezeich"]).strip()

    return aggregate_guest_demographics_by_day(
        reslines=combined_reslines,
        guests_by_id=guests_by_id,
        date_from=date_from,
        date_to=date_to,
        business_date=bdate,
        sleeping_rooms=sleeping_rooms,
        province_by_code=province_by_code,
        country_by_code=country_by_code,
    )
