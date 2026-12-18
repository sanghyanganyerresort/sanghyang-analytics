"""Jalur tulis terisolasi & terverifikasi khusus modul F&B Recipe (Slot 53 VHP Cloud).

Prinsip keselamatan:
1. Terpisah total dari jalur sinkronisasi harian (`VHP_CLOUD_READONLY=true` tidak diubah).
2. Membutuhkan aktivasi eksplisit `VHP_CLOUD_RECIPE_WRITE_ENABLED=true` di konfigurasi lokal.
3. Sebelum setiap operasi, memverifikasi kredensial operator dan mengecek langsung
   `bediener.permissions[53] >= '2'` (F&B Recipe Read Write) di VHP Cloud — tidak pernah melewati RBAC.
4. Hanya menggunakan `OpenEdgeRecipeWriteBridge.java` yang membatasi allowlist keras ke prosedur
   `h-rezept` / `h-rezlin` dan menolak seluruh modul lain (Slot 65, Slot 24, GL, bediener, dsb.).
5. Seluruh operasi tulis default `dry_run=True`, wajib menulis snapshot backup JSON sebelum mutasi,
   dan menjalankan urutan tambah-dulu -> verifikasi live -> baru hapus baris lama.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import sqlite3
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .cloud_client import (
    CloudDependencyError,
    CloudUpstreamError,
    _bridge_build_dir,
    _ensure_cloud_operator_verified,
    _redact_sensitive_outputs,
    _require_cloud_live_prerequisites,
    _resolve_openclient_classpath_jars,
)
from .config import Settings, load_settings
from .db import bootstrap_from_windows_vhp, connect_db
from .services import ForbiddenError, ValidationError

SLOT_FB_RECIPE = 53

_T_L_ARTIKEL_COLS: list[dict[str, Any]] = [
    {"name": "artnr", "type": "INTEGER", "extent": 0},
    {"name": "zwkum", "type": "INTEGER", "extent": 0},
    {"name": "endkum", "type": "INTEGER", "extent": 0},
    {"name": "bezeich", "type": "CHARACTER", "extent": 0},
    {"name": "jahrgang", "type": "INTEGER", "extent": 0},
    {"name": "min-bestand", "type": "DECIMAL", "extent": 0},
    {"name": "lieferfrist", "type": "INTEGER", "extent": 0},
    {"name": "inhalt", "type": "DECIMAL", "extent": 0},
    {"name": "lief-einheit", "type": "DECIMAL", "extent": 0},
    {"name": "masseinheit", "type": "CHARACTER", "extent": 0},
    {"name": "herkunft", "type": "CHARACTER", "extent": 0},
    {"name": "erfass-art", "type": "LOGICAL", "extent": 0},
    {"name": "bestellt", "type": "LOGICAL", "extent": 0},
    {"name": "fibukonto", "type": "CHARACTER", "extent": 0},
    {"name": "alkoholgrad", "type": "DECIMAL", "extent": 0},
    {"name": "traubensorte", "type": "CHARACTER", "extent": 0},
    {"name": "lief-nr1", "type": "INTEGER", "extent": 0},
    {"name": "lief-nr2", "type": "INTEGER", "extent": 0},
    {"name": "lief-nr3", "type": "INTEGER", "extent": 0},
    {"name": "letz-eingang", "type": "DATE", "extent": 0},
    {"name": "letz-ausgang", "type": "DATE", "extent": 0},
    {"name": "anzverbrauch", "type": "DECIMAL", "extent": 0},
    {"name": "ek-aktuell", "type": "DECIMAL", "extent": 0},
    {"name": "ek-letzter", "type": "DECIMAL", "extent": 0},
    {"name": "wert-verbrau", "type": "DECIMAL", "extent": 0},
    {"name": "vk-preis", "type": "DECIMAL", "extent": 0},
    {"name": "lief-artnr", "type": "CHARACTER", "extent": 3},
    {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
]

_T_H_REZEPT_COLS: list[dict[str, Any]] = [
    {"name": "artnrrezept", "type": "INTEGER", "extent": 0},
    {"name": "bezeich", "type": "CHARACTER", "extent": 0},
    {"name": "kategorie", "type": "INTEGER", "extent": 0},
    {"name": "datumanlage", "type": "DATE", "extent": 0},
    {"name": "datummod", "type": "DATE", "extent": 0},
    {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
    {"name": "portion", "type": "INTEGER", "extent": 0},
]

_T_H_REZLIN_COLS: list[dict[str, Any]] = [
    {"name": "artnrrezept", "type": "INTEGER", "extent": 0},
    {"name": "artnrlager", "type": "INTEGER", "extent": 0},
    {"name": "menge", "type": "DECIMAL", "extent": 0},
    {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
    {"name": "recipe-flag", "type": "LOGICAL", "extent": 0},
    {"name": "lostfact", "type": "DECIMAL", "extent": 0},
]

_T_H_REZEPT_CHG_COLS: list[dict[str, Any]] = [
    *_T_H_REZEPT_COLS,
    {"name": "rec-id", "type": "INTEGER", "extent": 0},
]

_R_LIST_COLS: list[dict[str, Any]] = [
    {"name": "max-n", "type": "INTEGER", "extent": 0},
    {"name": "recipe-nr", "type": "INTEGER", "extent": 99},
]

_S_REZLIN_CHG_COLS: list[dict[str, Any]] = [
    {"name": "h-recid", "type": "INTEGER", "extent": 0},
    {"name": "artnr", "type": "INTEGER", "extent": 0},
    {"name": "bezeich", "type": "CHARACTER", "extent": 0},
    {"name": "masseinheit", "type": "CHARACTER", "extent": 0},
    {"name": "s-unit", "type": "CHARACTER", "extent": 0},
    {"name": "menge", "type": "DECIMAL", "extent": 0},
    {"name": "cost", "type": "DECIMAL", "extent": 0},
    {"name": "inhalt", "type": "DECIMAL", "extent": 0},
    {"name": "vk-preis", "type": "DECIMAL", "extent": 0},
    {"name": "lostfact", "type": "DECIMAL", "extent": 0},
    {"name": "recipe-flag", "type": "LOGICAL", "extent": 0},
]

_S_REZLIN_INS_COLS: list[dict[str, Any]] = [
    {"name": "new-created", "type": "LOGICAL", "extent": 0},
    {"name": "h-recid", "type": "INTEGER", "extent": 0},
    {"name": "pos", "type": "INTEGER", "extent": 0},
    {"name": "artnr", "type": "INTEGER", "extent": 0},
    {"name": "bezeich", "type": "CHARACTER", "extent": 0},
    {"name": "masseinheit", "type": "CHARACTER", "extent": 0},
    {"name": "inhalt", "type": "DECIMAL", "extent": 0},
    {"name": "vk-preis", "type": "DECIMAL", "extent": 0},
    {"name": "cost", "type": "DECIMAL", "extent": 0},
    {"name": "menge", "type": "DECIMAL", "extent": 0},
    {"name": "lostfact", "type": "DECIMAL", "extent": 0},
    {"name": "recipe-flag", "type": "LOGICAL", "extent": 0},
    {"name": "s-unit", "type": "CHARACTER", "extent": 0},
]

_T_BEDIENER_COLS: list[dict[str, Any]] = [
    {"name": "nr", "type": "INTEGER", "extent": 0},
    {"name": "usercode", "type": "CHARACTER", "extent": 0},
    {"name": "userinit", "type": "CHARACTER", "extent": 0},
    {"name": "username", "type": "CHARACTER", "extent": 0},
    {"name": "user-group", "type": "INTEGER", "extent": 0},
    {"name": "permissions", "type": "CHARACTER", "extent": 0},
    {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
    {"name": "kassenbest", "type": "DECIMAL", "extent": 0},
    {"name": "flag", "type": "INTEGER", "extent": 0},
    {"name": "mapi-profile", "type": "CHARACTER", "extent": 0},
    {"name": "mapi-password", "type": "CHARACTER", "extent": 0},
    {"name": "char1", "type": "CHARACTER", "extent": 0},
]


def _recipe_bridge_java_source() -> Path:
    return Path(__file__).resolve().parent.parent / "java" / "OpenEdgeRecipeWriteBridge.java"


def ensure_recipe_bridge_compiled(settings: Settings, *, use_ssl: bool = False) -> tuple[Path, list[Path]]:
    """Memastikan OpenEdgeRecipeWriteBridge.java terkompilasi terhadap o4glrt.jar."""
    src = _recipe_bridge_java_source()
    if not src.is_file():
        raise CloudDependencyError(f"Berkas sumber OpenEdgeRecipeWriteBridge tidak ditemukan: {src}")
    javac_bin = shutil.which("javac")
    if not javac_bin:
        raise CloudDependencyError("OpenJDK javac tidak ditemukan di PATH Ubuntu.")
    cp_jars = _resolve_openclient_classpath_jars(settings, use_ssl=use_ssl)
    if not cp_jars:
        raise CloudDependencyError(f"o4glrt.jar tidak ditemukan di {settings.cloud_runtime_dir}.")
    out_dir = _bridge_build_dir(settings)
    out_dir.mkdir(parents=True, exist_ok=True)
    src_mtime = src.stat().st_mtime
    expected_classes = (
        out_dir / "OpenEdgeRecipeWriteBridge.class",
        out_dir / "OpenEdgeRecipeWriteBridge$1.class",
        out_dir / "OpenEdgeRecipeWriteBridge$JsonParser.class",
    )
    needs_compile = any((not cf.is_file()) or (src_mtime > cf.stat().st_mtime) for cf in expected_classes)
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
                f"Kompilasi OpenEdgeRecipeWriteBridge.java gagal (exit={proc.returncode}): "
                f"{(proc.stderr or proc.stdout).strip()}"
            )
    return out_dir, cp_jars


def run_recipe_bridge(settings: Settings, payload: dict[str, Any], *, timeout_s: int = 45) -> dict[str, Any]:
    """Menjalankan jembatan Java khusus F&B Recipe melalui stdin JSON (nol rahasia di argv)."""
    java_bin = shutil.which("java")
    if not java_bin:
        raise CloudDependencyError("OpenJDK java tidak ditemukan di PATH Ubuntu.")
    url = str(payload.get("appserver_url", "")).strip().lower()
    use_ssl = url.startswith("appserverdcs://") or bool(payload.get("ssl")) or settings.cloud_ssl
    cls_dir, cp_jars = ensure_recipe_bridge_compiled(settings, use_ssl=use_ssl)
    cp_arg = os.pathsep.join([str(cls_dir), *(str(j) for j in cp_jars)])
    raw_in = json.dumps(payload, ensure_ascii=False)
    try:
        proc = subprocess.run(
            [java_bin, "-Dfile.encoding=UTF-8", "-cp", cp_arg, "OpenEdgeRecipeWriteBridge"],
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
            "detail": f"OpenEdgeRecipeWriteBridge melewati batas waktu {timeout_s} detik.",
        }
    out_lines = [ln.strip() for ln in (proc.stdout or "").splitlines() if ln.strip()]
    if not out_lines:
        return {
            "ok": False,
            "error_code": "BRIDGE_EMPTY_OUTPUT",
            "detail": (proc.stderr or "").strip() or f"Bridge berhenti tanpa keluaran (exit={proc.returncode}).",
        }
    try:
        parsed = json.loads(out_lines[-1])
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    return {
        "ok": False,
        "error_code": "BRIDGE_INVALID_JSON",
        "detail": out_lines[-1][:400],
    }


def _build_prepare_chg_rezept_params(recipe_no: int, *, include_cost_pct: bool = True) -> list[dict[str, Any]]:
    # Kontrak biner chg-rezeptui.r live: prepare-chg-rezeipt_1bl.p memiliki 21 parameter
    # (2 OUTPUT DECIMAL tambahan cost-persen & poten-sell-price tepat setelah init-date sebelum r-list).
    params: list[dict[str, Any]] = [
        {"name": "pvILanguage", "mode": "INPUT", "type": "INTEGER", "value": 1},
        {"name": "h-artnr", "mode": "INPUT", "type": "INTEGER", "value": int(recipe_no)},
        {"name": "DESCRIPTION", "mode": "INPUT", "type": "CHARACTER", "value": ""},
        {"name": "h-bezeich", "mode": "OUTPUT", "type": "CHARACTER"},
        {"name": "katbezeich", "mode": "OUTPUT", "type": "CHARACTER"},
        {"name": "katnr", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "portion", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "price-type", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "amount", "mode": "OUTPUT", "type": "DECIMAL"},
        {"name": "msg-str", "mode": "OUTPUT", "type": "CHARACTER"},
        {"name": "msg-str2", "mode": "OUTPUT", "type": "CHARACTER"},
        {"name": "msg-str3", "mode": "OUTPUT", "type": "CHARACTER"},
        {"name": "record-use", "mode": "OUTPUT", "type": "LOGICAL"},
        {"name": "init-time", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "init-date", "mode": "OUTPUT", "type": "DATE"},
    ]
    if include_cost_pct:
        params.extend(
            [
                {"name": "cost-persen", "mode": "OUTPUT", "type": "DECIMAL"},
                {"name": "poten-sell-price", "mode": "OUTPUT", "type": "DECIMAL"},
            ]
        )
    params.extend(
        [
            {"name": "r-list", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _R_LIST_COLS},
            {"name": "s-rezlin", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _S_REZLIN_CHG_COLS},
            {"name": "t-l-artikel", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _T_L_ARTIKEL_COLS},
            {"name": "t-h-rezept", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _T_H_REZEPT_CHG_COLS},
        ]
    )
    return params


def _build_check_time_release_params(recipe_no: int, init_time: int, init_date: str | None) -> list[dict[str, Any]]:
    # Audit biner check-timebl.r + prepare-chg-rezeiptbl.r + chg-rezeptui.r:
    # case-type=2 menghapus baris lock queasy (L120 DELETE), dan id-table1 wajib None (? / UNKNOWN)
    # agar mengambil cabang IF id-table1 = ? yang identik dengan klien chg-rezeptui.r.
    return [
        {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 2},
        {"name": "id-table", "mode": "INPUT", "type": "INTEGER", "value": int(recipe_no)},
        {"name": "id-table1", "mode": "INPUT", "type": "INTEGER", "value": None},
        {"name": "table-name", "mode": "INPUT", "type": "CHARACTER", "value": "h-rezept"},
        {"name": "init-time2", "mode": "INPUT", "type": "INTEGER", "value": int(init_time)},
        {"name": "init-date2", "mode": "INPUT", "type": "DATE", "value": init_date},
        {"name": "flag-ok", "mode": "OUTPUT", "type": "LOGICAL"},
        {"name": "init-time1", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "init-date1", "mode": "OUTPUT", "type": "DATE"},
    ]


def _build_prepare_ins_rezept_params(recipe_no: int) -> list[dict[str, Any]]:
    return [
        {"name": "fr-artnr", "mode": "INPUT", "type": "INTEGER", "value": 0},
        {"name": "to-artnr", "mode": "INPUT", "type": "INTEGER", "value": 0},
        {"name": "h-artnr", "mode": "INPUT", "type": "INTEGER", "value": int(recipe_no)},
        {"name": "katnr", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "katbezeich", "mode": "OUTPUT", "type": "CHARACTER"},
        {"name": "h-bezeich", "mode": "OUTPUT", "type": "CHARACTER"},
        {"name": "portion", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "price-type", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "amount", "mode": "OUTPUT", "type": "DECIMAL"},
        {"name": "t-l-artikel", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _T_L_ARTIKEL_COLS},
        {"name": "t-h-rezept", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _T_H_REZEPT_COLS},
        {"name": "s-rezlin", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _S_REZLIN_INS_COLS},
    ]


def _build_ins_rezept_create_params(
    *,
    recipe_no: int,
    new_artnr: int,
    qty: float,
    price_type: int,
    inhalt: float,
    descript: str,
    lostfact: float,
    include_lostfact: bool = True,
) -> list[dict[str, Any]]:
    params: list[dict[str, Any]] = [
        {"name": "artnr", "mode": "INPUT", "type": "INTEGER", "value": int(new_artnr)},
        {"name": "h-artnr", "mode": "INPUT", "type": "INTEGER", "value": int(recipe_no)},
        {"name": "s-artnr", "mode": "INPUT", "type": "INTEGER", "value": int(new_artnr)},
        {"name": "qty", "mode": "INPUT", "type": "DECIMAL", "value": str(qty)},
        {"name": "recipetype", "mode": "INPUT", "type": "INTEGER", "value": 1},
        {"name": "price-type", "mode": "INPUT", "type": "INTEGER", "value": int(price_type)},
        {"name": "inhalt", "mode": "INPUT", "type": "DECIMAL", "value": str(inhalt)},
        {"name": "descript", "mode": "INPUT", "type": "CHARACTER", "value": descript},
    ]
    if include_lostfact:
        params.append({"name": "lostfact", "mode": "INPUT", "type": "DECIMAL", "value": str(lostfact)})
    params.extend(
        [
            {"name": "warn-flag", "mode": "OUTPUT", "type": "INTEGER"},
            {"name": "vk-preis", "mode": "OUTPUT", "type": "DECIMAL"},
            {"name": "s-rezlin", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _S_REZLIN_INS_COLS},
        ]
    )
    return params


def _build_chg_rezlin_qty_params(
    *,
    s_rezlin_h_recid: int,
    h_rezept_recid: int,
    qty: float,
    lostfact: float,
) -> list[dict[str, Any]]:
    # Kontrak biner chg-rezeipt-chg-rezlinbl.r (terverifikasi dari vhpbl.pl & chg-rezeptui.r):
    # memperbarui menge & lostfact in-place pada 1 baris h-rezlin tanpa mengubah artnrlager maupun nama artikel.
    return [
        {"name": "s-rezlin-h-recid", "mode": "INPUT", "type": "INTEGER", "value": int(s_rezlin_h_recid)},
        {"name": "h-rezept-recid", "mode": "INPUT", "type": "INTEGER", "value": int(h_rezept_recid)},
        {"name": "qty", "mode": "INPUT", "type": "DECIMAL", "value": str(qty)},
        {"name": "lostfact", "mode": "INPUT", "type": "DECIMAL", "value": str(lostfact)},
        {"name": "artnrlager", "mode": "OUTPUT", "type": "INTEGER"},
    ]


def _call_recipe_bridge_batch(
    settings: Settings,
    calls: list[dict[str, Any]],
    *,
    recipe_write_confirmed: bool = False,
    timeout_s: int = 60,
) -> dict[str, dict[str, Any]]:
    res = run_recipe_bridge(
        settings,
        {
            "action": "batch",
            "runtime_dir": str(settings.cloud_runtime_dir),
            "appserver_url": settings.cloud_appserver_url,
            "session_model": settings.cloud_session_model,
            "ssl": settings.cloud_ssl,
            "recipe_write_confirmed": recipe_write_confirmed,
            "calls": calls,
        },
        timeout_s=timeout_s,
    )
    if not res.get("ok"):
        code = str(res.get("error_code", "RECIPE_BRIDGE_ERROR"))
        if code == "FORBIDDEN_PROCEDURE":
            raise ForbiddenError(str(res.get("detail")))
        raise CloudUpstreamError(f"Batch F&B Recipe gagal ({code}): {res.get('detail')}")
    out_by_id: dict[str, dict[str, Any]] = {}
    for item in res.get("results", []):
        if not item.get("ok"):
            raise CloudUpstreamError(
                f"Panggilan {item.get('id')} ({item.get('procedure')}) gagal "
                f"({item.get('error_code')}): {item.get('detail')}"
            )
        out_by_id[str(item["id"])] = item.get("outputs", {})
    return out_by_id


def _call_recipe_write_proc(
    settings: Settings,
    procedure: str,
    params: list[dict[str, Any]],
    *,
    timeout_s: int = 45,
) -> dict[str, Any]:
    if not settings.cloud_recipe_write_enabled:
        raise ForbiddenError("VHP_CLOUD_RECIPE_WRITE_ENABLED bernilai false; operasi tulis F&B Recipe ditolak.")
    res = run_recipe_bridge(
        settings,
        {
            "action": "call",
            "runtime_dir": str(settings.cloud_runtime_dir),
            "appserver_url": settings.cloud_appserver_url,
            "session_model": settings.cloud_session_model,
            "ssl": settings.cloud_ssl,
            "recipe_write_confirmed": True,
            "procedure": procedure,
            "params": params,
        },
        timeout_s=timeout_s,
    )
    if not res.get("ok"):
        code = str(res.get("error_code", "RECIPE_WRITE_ERROR"))
        if code == "FORBIDDEN_PROCEDURE":
            raise ForbiddenError(str(res.get("detail")))
        raise CloudUpstreamError(f"Eksekusi tulis {procedure} gagal ({code}): {res.get('detail')}")
    return res.get("outputs", {})


def verify_recipe_write_access(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    probe_recipe_no: int | None = None,
) -> dict[str, Any]:
    """Preflight 5 lapis (100% tanpa mutasi data VHP Cloud) untuk memastikan akses Read-Write F&B Recipe aktif."""
    if not settings.cloud_recipe_write_enabled:
        raise ForbiddenError(
            "Jalur tulis F&B Recipe belum aktif: set VHP_CLOUD_RECIPE_WRITE_ENABLED=true di berkas env aktif."
        )
    _require_cloud_live_prerequisites(settings)
    op_auth = _ensure_cloud_operator_verified(conn, settings)
    op = op_auth.get("operator_verified") or {}
    op_init = str(op.get("userinit") or settings.cloud_userinit or "").strip()
    if not op_init:
        raise ForbiddenError("Operator VHP terverifikasi tidak memiliki userinit aktif.")

    calls: list[dict[str, Any]] = [
        {"id": "today", "procedure": "read-todaybl.p", "params": [{"name": "to-day", "mode": "OUTPUT", "type": "DATE"}]},
        {
            "id": "bediener",
            "procedure": "read-bedienerlistbl.p",
            "params": [
                {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 3},
                {"name": "uname", "mode": "INPUT", "type": "CHARACTER", "value": ""},
                {"name": "t-bediener", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _T_BEDIENER_COLS},
            ],
        },
    ]
    if probe_recipe_no is not None and probe_recipe_no > 0:
        calls.append(
            {
                "id": "probe_recipe",
                "procedure": "prepare-ins-rezeptbl.p",
                "params": _build_prepare_ins_rezept_params(probe_recipe_no),
            }
        )

    batch = _call_recipe_bridge_batch(settings, calls, recipe_write_confirmed=False, timeout_s=60)
    rows = batch.get("bediener", {}).get("t-bediener", [])
    op_username = str(op.get("username") or "").strip().lower()
    matched = None
    for r in rows:
        if int(r.get("flag") or 0) != 0:
            continue
        if str(r.get("userinit") or "").strip().lower() != op_init.lower():
            continue
        if op_username and str(r.get("username") or "").strip().lower() != op_username:
            continue
        matched = r
        break
    if not matched:
        raise ForbiddenError(f"Operator VHP userinit={op_init!r} tidak ditemukan aktif pada bediener.")

    perms = str(matched.get("permissions") or "")
    slot_lvl = perms[SLOT_FB_RECIPE - 1] if len(perms) >= SLOT_FB_RECIPE else "0"
    if not slot_lvl.isdigit() or int(slot_lvl) < 2:
        raise ForbiddenError(
            f"Izin akun {matched.get('username')} ({op_init}) pada Slot 53 (F&B Recipe) adalah {slot_lvl!r} "
            "(wajib >= '2' Read Write di VHP Cloud)."
        )

    safe_op = {
        "userinit": str(matched.get("userinit") or "").strip(),
        "username": str(matched.get("username") or "").strip(),
        "user_group": int(matched.get("user-group") or 0),
    }

    probe_summary: dict[str, Any] | None = None
    if probe_recipe_no is not None and probe_recipe_no > 0:
        pr = batch.get("probe_recipe", {})
        s_rezlin = pr.get("s-rezlin") or []
        probe_summary = {
            "recipe_no": int(probe_recipe_no),
            "recipe_name": str(pr.get("h-bezeich") or "").strip(),
            "katnr": pr.get("katnr"),
            "portion": pr.get("portion"),
            "price_type": pr.get("price-type"),
            "line_count": len(s_rezlin),
            "s_rezlin_fields": len(s_rezlin[0].keys()) if s_rezlin and isinstance(s_rezlin[0], dict) else 0,
        }

    return {
        "recipe_write_active": True,
        "scope": "fb_recipe_slot53",
        "slot_53_level": slot_lvl,
        "slot_53_access": "READ_WRITE",
        "cloud_readonly_sync_preserved": settings.cloud_readonly,
        "env_file": str(settings.env_file) if settings.env_file else None,
        "business_date": str((batch.get("today") or {}).get("to-day") or "")[:10],
        "operator": safe_op,
        "probe_recipe": probe_summary,
        "verified_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def inspect_recipe_live(conn: sqlite3.Connection, settings: Settings, recipe_no: int) -> dict[str, Any]:
    """Membaca detail 1 resep beserta h-recid setiap baris h-rezlin langsung dari VHP Cloud (100% baca-saja)."""
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)
    batch = _call_recipe_bridge_batch(
        settings,
        [
            {
                "id": "recipe",
                "procedure": "prepare-ins-rezeptbl.p",
                "params": _build_prepare_ins_rezept_params(int(recipe_no)),
            }
        ],
        recipe_write_confirmed=False,
        timeout_s=60,
    )
    out = _redact_sensitive_outputs(batch.get("recipe", {}))
    return {
        "recipe_no": int(recipe_no),
        "recipe_name": str(out.get("h-bezeich") or "").strip(),
        "katnr": int(out.get("katnr") or 0),
        "katbezeich": str(out.get("katbezeich") or "").strip(),
        "portion": int(out.get("portion") or 0),
        "price_type": int(out.get("price-type") or 0),
        "amount": float(out.get("amount") or 0.0),
        "lines": list(out.get("s-rezlin") or []),
    }


def _fetch_l_artikel_map(conn: sqlite3.Connection, settings: Settings) -> dict[int, dict[str, Any]]:
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)
    batch = _call_recipe_bridge_batch(
        settings,
        [
            {
                "id": "l_artikel",
                "procedure": "read-l-artikelbl.p",
                "params": [
                    {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 3},
                    {"name": "zwkum", "mode": "INPUT", "type": "INTEGER", "value": 0},
                    {"name": "artNo", "mode": "INPUT", "type": "INTEGER", "value": 0},
                    {"name": "s-artnr", "mode": "INPUT", "type": "INTEGER", "value": 0},
                    {"name": "s-bezeich", "mode": "INPUT", "type": "CHARACTER", "value": ""},
                    {"name": "t-l-artikel", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _T_L_ARTIKEL_COLS},
                ],
            }
        ],
        recipe_write_confirmed=False,
        timeout_s=60,
    )
    rows = batch.get("l_artikel", {}).get("t-l-artikel", [])
    return {int(r["artnr"]): r for r in rows if int(r.get("artnr") or 0) > 0}


def backup_recipes_snapshot(
    conn: sqlite3.Connection,
    settings: Settings,
    output_dir: Path,
) -> dict[str, Any]:
    """Menyimpan snapshot JSON penuh h-rezept + h-rezlin sebelum mutasi ke direktori backup."""
    _require_cloud_live_prerequisites(settings)
    _ensure_cloud_operator_verified(conn, settings)
    batch = _call_recipe_bridge_batch(
        settings,
        [
            {"id": "today", "procedure": "read-todaybl.p", "params": [{"name": "to-day", "mode": "OUTPUT", "type": "DATE"}]},
            {
                "id": "h_rezept",
                "procedure": "dump-h-rezeptbl.p",
                "params": [{"name": "t-h-rezept", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _T_H_REZEPT_COLS}],
            },
            {
                "id": "h_rezlin",
                "procedure": "dump-h-rezlinbl.p",
                "params": [{"name": "t-h-rezlin", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": _T_H_REZLIN_COLS}],
            },
        ],
        recipe_write_confirmed=False,
        timeout_s=90,
    )
    recipes = batch.get("h_rezept", {}).get("t-h-rezept", [])
    lines = batch.get("h_rezlin", {}).get("t-h-rezlin", [])
    if not recipes or not lines:
        raise CloudUpstreamError("Backup h-rezept/h-rezlin kosong; mutasi dibatalkan (Zero Fallback).")

    output_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    out_file = output_dir / f"backup_vhp_recipes_{ts}.json"
    tmp_file = output_dir / f".backup_vhp_recipes_{ts}.json.tmp"
    payload = {
        "captured_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "business_date": str((batch.get("today") or {}).get("to-day") or "")[:10],
        "recipes_count": len(recipes),
        "lines_count": len(lines),
        "h_rezept": recipes,
        "h_rezlin": lines,
    }
    tmp_file.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_file.replace(out_file)
    return {
        "backup_path": str(out_file),
        "recipes_count": len(recipes),
        "lines_count": len(lines),
    }


def _parse_positive_int(raw: Any, label: str, idx: int) -> int:
    if isinstance(raw, bool) or raw is None:
        raise ValidationError(f"Item ke-{idx + 1}: {label} wajib bilangan bulat positif.")
    try:
        val = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValidationError(f"Item ke-{idx + 1}: {label} tidak valid ({raw!r}).") from exc
    if isinstance(raw, float) and (not math.isfinite(raw) or raw != float(val)):
        raise ValidationError(f"Item ke-{idx + 1}: {label} wajib bilangan bulat positif ({raw!r}).")
    if val <= 0:
        raise ValidationError(f"Item ke-{idx + 1}: {label} wajib > 0.")
    return val


def _parse_finite_float(raw: Any, label: str, idx: int) -> float:
    if isinstance(raw, bool) or raw is None:
        raise ValidationError(f"Item ke-{idx + 1}: {label} wajib angka valid.")
    try:
        val = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValidationError(f"Item ke-{idx + 1}: {label} tidak valid ({raw!r}).") from exc
    if not math.isfinite(val):
        raise ValidationError(f"Item ke-{idx + 1}: {label} harus berupa angka berhingga ({raw!r}).")
    return val


def plan_ingredient_replacement(
    conn: sqlite3.Connection,
    settings: Settings,
    replacements: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Menyusun rencana dry-run penggantian bahan resep sambil menegakkan cek satuan & inhalt."""
    if not isinstance(replacements, list) or not replacements:
        raise ValidationError("Daftar penggantian bahan resep harus berupa array JSON yang tidak kosong.")
    art_map = _fetch_l_artikel_map(conn, settings)
    recipe_cache: dict[int, dict[str, Any]] = {}
    planned: list[dict[str, Any]] = []
    seen_old_pairs: set[tuple[int, int]] = set()
    seen_new_pairs: set[tuple[int, int]] = set()

    for idx, req in enumerate(replacements):
        if not isinstance(req, dict):
            raise ValidationError(f"Item ke-{idx + 1}: spesifikasi penggantian wajib berupa objek JSON.")
        recipe_no = _parse_positive_int(req.get("recipe_no"), "recipe_no", idx)
        old_artnr = _parse_positive_int(req.get("old_artnr"), "old_artnr", idx)
        new_artnr = _parse_positive_int(req.get("new_artnr"), "new_artnr", idx)
        if old_artnr == new_artnr:
            raise ValidationError(f"Item ke-{idx + 1}: old_artnr dan new_artnr sama ({old_artnr}).")
        if (recipe_no, old_artnr) in seen_old_pairs:
            raise ValidationError(
                f"Item ke-{idx + 1}: permintaan duplikat untuk resep #{recipe_no} bahan lama {old_artnr}."
            )
        if (recipe_no, new_artnr) in seen_new_pairs:
            raise ValidationError(
                f"Item ke-{idx + 1}: permintaan duplikat untuk resep #{recipe_no} bahan baru {new_artnr}."
            )
        seen_old_pairs.add((recipe_no, old_artnr))
        seen_new_pairs.add((recipe_no, new_artnr))
        new_meta = art_map.get(new_artnr)
        if not new_meta:
            raise ValidationError(f"Item ke-{idx + 1}: kode bahan baru {new_artnr} tidak ada di Master Barang VHP.")

        if recipe_no not in recipe_cache:
            recipe_cache[recipe_no] = inspect_recipe_live(conn, settings, recipe_no)
        rec = recipe_cache[recipe_no]

        old_lines = [
            ln for ln in rec.get("lines", []) if int(ln.get("artnr") or 0) == old_artnr and not bool(ln.get("recipe-flag"))
        ]
        if not old_lines:
            raise ValidationError(
                f"Item ke-{idx + 1}: kode lama {old_artnr} tidak ditemukan pada resep #{recipe_no} ({rec.get('recipe_name')})."
            )
        if len(old_lines) > 1:
            raise ValidationError(
                f"Item ke-{idx + 1}: kode lama {old_artnr} muncul lebih dari 1 baris ({len(old_lines)}) pada resep "
                f"#{recipe_no}; rapikan duplikasi baris secara manual sebelum penggantian otomatis."
            )
        if any(int(ln.get("artnr") or 0) == new_artnr and not bool(ln.get("recipe-flag")) for ln in rec.get("lines", [])):
            raise ValidationError(
                f"Item ke-{idx + 1}: kode baru {new_artnr} sudah ada pada resep #{recipe_no}; gabungkan secara manual dulu."
            )

        old_line = old_lines[0]
        old_meta = art_map.get(old_artnr) or {}
        old_h_recid = int(old_line.get("h-recid") or 0)

        # Pakai masseinheit dari Master Barang l-artikel agar tidak terpotong 3 karakter seperti pada s-rezlin ("Pac").
        old_unit_raw = str(old_meta.get("masseinheit") or old_line.get("masseinheit") or "").strip()
        new_unit_raw = str(new_meta.get("masseinheit") or "").strip()
        old_unit = old_unit_raw.lower()
        new_unit = new_unit_raw.lower()
        old_inhalt = float(old_meta.get("inhalt") or old_line.get("inhalt") or 0.0)
        new_inhalt = float(new_meta.get("inhalt") or 0.0)
        if not math.isfinite(new_inhalt) or new_inhalt <= 0:
            raise ValidationError(
                f"Item ke-{idx + 1}: bahan baru {new_artnr} memiliki isi kemasan (inhalt={new_inhalt}) <= 0 di Master Barang VHP; "
                "lengkapi inhalt terlebih dahulu agar perhitungan biaya resep tidak rusak."
            )
        old_qty = float(old_line.get("menge") or 0.0)
        old_lostfact = float(old_line.get("lostfact") or 0.0)

        explicit_qty = req.get("new_qty")
        unit_diff = old_unit != new_unit
        inhalt_diff = abs(old_inhalt - new_inhalt) > 1e-6
        if (unit_diff or inhalt_diff) and explicit_qty is None:
            raise ValidationError(
                f"Item ke-{idx + 1} (resep #{recipe_no}): perbedaan satuan/isi kemasan antara "
                f"{old_artnr} ({old_unit_raw}, inhalt={old_inhalt}) dan {new_artnr} ({new_unit_raw}, inhalt={new_inhalt}); "
                "wajib menyertakan new_qty secara eksplisit."
            )

        eff_qty = _parse_finite_float(explicit_qty, "new_qty", idx) if explicit_qty is not None else old_qty
        if not math.isfinite(eff_qty) or eff_qty <= 0:
            raise ValidationError(f"Item ke-{idx + 1}: new_qty harus > 0.")
        # Larangan tetap pemilik (ADR-015): penggantian kode bahan dilarang mengubah takaran/isi (menge) di VHP.
        if abs(eff_qty - old_qty) > 1e-6:
            raise ValidationError(
                f"Item ke-{idx + 1} (resep #{recipe_no}): dilarang mengubah takaran/isi (menge) di VHP "
                f"({old_qty} -> {eff_qty}); pertahankan menge sama persis dengan nilai semula ({old_qty})."
            )
        eff_lostfact = (
            _parse_finite_float(req["new_lostfact"], "new_lostfact", idx)
            if req.get("new_lostfact") is not None
            else old_lostfact
        )
        # Di VHP h-rezlin, lostfact adalah Loss Factor (%) berformat 99.99 (0 = tanpa susut, pembagi 1 - lostfact/100).
        if not math.isfinite(eff_lostfact) or eff_lostfact < 0 or eff_lostfact >= 100:
            raise ValidationError(
                f"Item ke-{idx + 1}: new_lostfact wajib pada rentang 0 <= nilai < 100 persen (diterima {eff_lostfact})."
            )

        planned.append(
            {
                "recipe_no": recipe_no,
                "recipe_name": rec.get("recipe_name"),
                "old_artnr": old_artnr,
                "old_h_recid": old_h_recid,
                "old_name": str(old_meta.get("bezeich") or old_line.get("bezeich") or "").strip(),
                "old_qty": old_qty,
                "old_unit": old_unit_raw,
                "old_inhalt": old_inhalt,
                "new_artnr": new_artnr,
                "new_name": str(new_meta.get("bezeich") or "").strip(),
                "new_qty": eff_qty,
                "new_unit": new_unit_raw,
                "new_inhalt": new_inhalt,
                "new_lostfact": eff_lostfact,
                "price_type": int(rec.get("price_type") or 0),
            }
        )
    return planned


def _parse_gate_float(raw: Any, label: str) -> float:
    if isinstance(raw, bool) or raw is None:
        raise ValidationError(f"Gerbang Anti-Stok-Minus: {label} wajib angka valid (diterima {raw!r}).")
    try:
        val = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValidationError(f"Gerbang Anti-Stok-Minus: {label} tidak valid ({raw!r}).") from exc
    if not math.isfinite(val):
        raise ValidationError(f"Gerbang Anti-Stok-Minus: {label} wajib angka berhingga ({raw!r}).")
    return val


def evaluate_anti_stock_minus_gate(
    plan: list[dict[str, Any]],
    stock_snapshot: dict[str, Any],
    *,
    eps: float = 1e-4,
    allow_store_minus: bool = False,
) -> dict[str, Any]:
    """Gerbang Pra-Eksekusi Anti-Defisit-Hotel / Anti-Stok-Minus (ADR-015 §3.1.6 & §3.4.1).

    Mensimulasikan dampak kumulatif penggantian kode bahan terhadap saldo stok berjalan per gudang
    maupun total se-hotel (`/data-sheets` dan saldo bersih VHP `l-bestand`) memakai
    faktor konversi `(old_inhalt / new_inhalt) * (new_qty / old_qty)`.
    - `BLOCK_HOTEL_DEFICIT`: `hotel_after < -eps` atau `vhp_hotel_after < -eps` (defisit fisik se-hotel;
      WAJIB diblokir keras pada mode ketat maupun `allow_store_minus=True`).
    - `HOLD_STORE_MINUS` (`allow_store_minus=False`) / `WARN_STORE_MINUS` (`allow_store_minus=True`):
      `store_after < -eps` sementara per gudang di `/data-sheets`, tetapi stok se-hotel (dan VHP) tetap `>= 0`.
    - `PASS`: seluruh gudang sasaran dan stok se-hotel tetap `>= 0`.
    """
    eff_eps = _parse_gate_float(eps, "eps")
    if eff_eps < 0:
        raise ValidationError(f"Gerbang Anti-Stok-Minus: eps wajib >= 0 (diterima {eff_eps}).")
    if not isinstance(stock_snapshot, dict):
        raise ValidationError("Snapshot Gerbang Anti-Stok-Minus wajib berupa objek JSON.")

    raw_balances = stock_snapshot.get("store_balances")
    raw_preview = stock_snapshot.get("preview_consumption")
    raw_vhp_hotel = stock_snapshot.get("vhp_hotel_balances")
    if not isinstance(raw_balances, dict) or not isinstance(raw_preview, list):
        raise ValidationError(
            "Snapshot Gerbang Anti-Stok-Minus wajib memuat 'store_balances' (objek) dan 'preview_consumption' (daftar)."
        )
    if allow_store_minus and raw_vhp_hotel is None:
        raise ValidationError(
            "Opsi --allow-store-minus wajib menyertakan 'vhp_hotel_balances' pada snapshot agar saldo bersih VHP "
            "se-hotel (l-bestand) terverifikasi dan tidak tertipu opening_mismatch."
        )
    if raw_vhp_hotel is not None and not isinstance(raw_vhp_hotel, dict):
        raise ValidationError(
            "Snapshot Gerbang Anti-Stok-Minus: 'vhp_hotel_balances' wajib berupa objek {kode_barang: saldo_bersih_vhp}."
        )

    store_balances: dict[str, dict[str, float]] = {}
    hotel_before_by_code: dict[str, float] = {}
    for store_name, items in raw_balances.items():
        if not isinstance(items, dict):
            raise ValidationError(
                f"Snapshot Gerbang Anti-Stok-Minus: store_balances[{store_name!r}] wajib berupa objek."
            )
        st_map: dict[str, float] = {}
        for code_raw, bal_raw in items.items():
            code = str(code_raw).strip()
            bal = _parse_gate_float(bal_raw, f"store_balances[{store_name!r}][{code!r}]")
            st_map[code] = bal
            hotel_before_by_code[code] = hotel_before_by_code.get(code, 0.0) + bal
        store_balances[str(store_name)] = st_map

    vhp_hotel_before_by_code: dict[str, float] | None = None
    if raw_vhp_hotel is not None:
        vhp_hotel_before_by_code = {
            str(code_raw).strip(): _parse_gate_float(bal_raw, f"vhp_hotel_balances[{str(code_raw).strip()!r}]")
            for code_raw, bal_raw in raw_vhp_hotel.items()
        }

    # Kumpulkan pemetaan eksak per (recipe_no, old_artnr) dan rasio konservatif per (old_artnr, new_artnr).
    pair_factors: dict[tuple[int, int], float] = {}
    target_by_recipe_old: dict[tuple[int, int], tuple[int, float]] = {}
    for idx, row in enumerate(plan):
        old_a = _parse_positive_int(row.get("old_artnr"), "old_artnr", idx)
        new_a = _parse_positive_int(row.get("new_artnr"), "new_artnr", idx)
        old_inh = _parse_gate_float(row.get("old_inhalt"), f"plan[{idx}].old_inhalt")
        new_inh = _parse_gate_float(row.get("new_inhalt"), f"plan[{idx}].new_inhalt")
        old_q = _parse_gate_float(row.get("old_qty"), f"plan[{idx}].old_qty")
        new_q = _parse_gate_float(row.get("new_qty"), f"plan[{idx}].new_qty")
        if new_inh <= 0 or old_inh <= 0 or old_q <= 0 or new_q <= 0:
            raise ValidationError(
                f"Gerbang Anti-Stok-Minus: parameter konversi tidak valid untuk {old_a}->{new_a} "
                f"(inhalt {old_inh}->{new_inh}, qty {old_q}->{new_q})."
            )
        factor = (old_inh / new_inh) * (new_q / old_q)
        key = (old_a, new_a)
        if key not in pair_factors or factor > pair_factors[key]:
            pair_factors[key] = factor
        raw_rno = row.get("recipe_no")
        if raw_rno is not None:
            rno = _parse_positive_int(raw_rno, "recipe_no", idx)
            target_by_recipe_old[(rno, old_a)] = (new_a, factor)

    targets_by_old: dict[int, list[tuple[int, float]]] = {}
    for (old_a, new_a), factor in pair_factors.items():
        targets_by_old.setdefault(old_a, []).append((new_a, factor))

    deduction_by_target_store: dict[tuple[int, str], float] = {}
    sources_by_target_store: dict[tuple[int, str], set[int]] = {}
    total_deduction_by_target: dict[int, float] = {}

    for idx, cons in enumerate(raw_preview):
        if not isinstance(cons, dict):
            raise ValidationError(f"Gerbang Anti-Stok-Minus: preview_consumption[{idx}] wajib berupa objek.")
        raw_old_a = cons.get("old_artnr")
        if isinstance(raw_old_a, bool) or raw_old_a is None:
            raise ValidationError(f"Gerbang Anti-Stok-Minus: preview_consumption[{idx}].old_artnr wajib bilangan bulat.")
        try:
            old_a = int(raw_old_a)
        except (TypeError, ValueError) as exc:
            raise ValidationError(
                f"Gerbang Anti-Stok-Minus: preview_consumption[{idx}].old_artnr tidak valid ({raw_old_a!r})."
            ) from exc
        store = str(cons.get("store") or "").strip()
        qty = _parse_gate_float(cons.get("qty_consumed"), f"preview_consumption[{idx}].qty_consumed")
        if qty < 0:
            raise ValidationError(
                f"Gerbang Anti-Stok-Minus: preview_consumption[{idx}].qty_consumed tidak boleh negatif ({qty})."
            )
        if old_a <= 0 or not store or qty == 0.0:
            continue

        raw_cons_rno = cons.get("recipe_no")
        if raw_cons_rno is not None:
            cons_rno = _parse_positive_int(raw_cons_rno, f"preview_consumption[{idx}].recipe_no", idx)
            exact_target = target_by_recipe_old.get((cons_rno, old_a))
            matched_targets = [exact_target] if exact_target is not None else []
        else:
            matched_targets = targets_by_old.get(old_a, [])

        for new_a, factor in matched_targets:
            add_qty = qty * factor
            ts_key = (new_a, store)
            deduction_by_target_store[ts_key] = deduction_by_target_store.get(ts_key, 0.0) + add_qty
            sources_by_target_store.setdefault(ts_key, set()).add(old_a)
            total_deduction_by_target[new_a] = total_deduction_by_target.get(new_a, 0.0) + add_qty

    evaluations: list[dict[str, Any]] = []
    blocked: list[dict[str, Any]] = []
    held: list[dict[str, Any]] = []
    store_minus_warnings: list[dict[str, Any]] = []

    for (new_a, store), add_qty in sorted(deduction_by_target_store.items()):
        new_code = str(new_a)
        total_ded = total_deduction_by_target.get(new_a, 0.0)
        store_before = store_balances.get(store, {}).get(new_code, 0.0)
        store_after = store_before - add_qty
        hotel_before = hotel_before_by_code.get(new_code, 0.0)
        hotel_after = hotel_before - total_ded
        vhp_hotel_before = (
            vhp_hotel_before_by_code.get(new_code, 0.0) if vhp_hotel_before_by_code is not None else None
        )
        vhp_hotel_after = (vhp_hotel_before - total_ded) if vhp_hotel_before is not None else None

        is_hotel_deficit = hotel_after < -eff_eps or (vhp_hotel_after is not None and vhp_hotel_after < -eff_eps)
        if is_hotel_deficit:
            status = "BLOCK_HOTEL_DEFICIT"
        elif store_after < -eff_eps:
            status = "WARN_STORE_MINUS" if allow_store_minus else "HOLD_STORE_MINUS"
        else:
            status = "PASS"

        entry: dict[str, Any] = {
            "new_artnr": new_a,
            "source_artnrs": sorted(sources_by_target_store[(new_a, store)]),
            "store": store,
            "store_before": round(store_before, 6),
            "additional_out": round(add_qty, 6),
            "store_after": round(store_after, 6),
            "hotel_before": round(hotel_before, 6),
            "hotel_after": round(hotel_after, 6),
            "status": status,
        }
        if vhp_hotel_before is not None and vhp_hotel_after is not None:
            entry["vhp_hotel_before"] = round(vhp_hotel_before, 6)
            entry["vhp_hotel_after"] = round(vhp_hotel_after, 6)
        evaluations.append(entry)
        if status == "BLOCK_HOTEL_DEFICIT":
            blocked.append(entry)
        elif status == "HOLD_STORE_MINUS":
            held.append(entry)
        elif status == "WARN_STORE_MINUS":
            store_minus_warnings.append(entry)

    return {
        "passed": len(blocked) == 0 and len(held) == 0,
        "allow_store_minus": allow_store_minus,
        "evaluated_pairs": len(evaluations),
        "blocked_count": len(blocked),
        "held_count": len(held),
        "store_minus_warning_count": len(store_minus_warnings),
        "blocked": blocked,
        "held": held,
        "store_minus_warnings": store_minus_warnings,
        "evaluations": evaluations,
    }


def apply_ingredient_replacements(
    conn: sqlite3.Connection,
    settings: Settings,
    replacements: list[dict[str, Any]],
    *,
    dry_run: bool = True,
    backup_dir: Path | None = None,
    include_lostfact: bool = True,
    stock_gate_snapshot: dict[str, Any] | None = None,
    allow_store_minus: bool = False,
) -> dict[str, Any]:
    """Menjalankan penggantian bahan resep secara terproteksi (default dry_run=True)."""
    if allow_store_minus and stock_gate_snapshot is None:
        raise ValidationError(
            "Opsi --allow-store-minus wajib disertai --stock-gate agar gerbang defisit hotel VHP tetap ditegakkan."
        )
    access = verify_recipe_write_access(conn, settings)
    plan = plan_ingredient_replacement(conn, settings, replacements)
    # Pertahanan berlapis (ADR-015): pastikan seluruh rencana mematuhi larangan ubah takaran (menge) sebelum lanjut.
    for idx, item in enumerate(plan):
        old_q_chk = _parse_finite_float(item.get("old_qty"), "old_qty", idx)
        new_q_chk = _parse_finite_float(item.get("new_qty"), "new_qty", idx)
        if abs(new_q_chk - old_q_chk) > 1e-6:
            raise ValidationError(
                f"Item ke-{idx + 1} (resep #{item.get('recipe_no')}): dilarang mengubah takaran/isi (menge) di VHP "
                f"({old_q_chk} -> {new_q_chk}); pertahankan menge sama persis dengan nilai semula ({old_q_chk})."
            )
    gate_report = (
        evaluate_anti_stock_minus_gate(plan, stock_gate_snapshot, allow_store_minus=allow_store_minus)
        if stock_gate_snapshot is not None
        else None
    )

    if dry_run:
        return {
            "dry_run": True,
            "scope": "fb_recipe_slot53",
            "operator": access["operator"],
            "planned_count": len(plan),
            "applied_count": 0,
            "stock_gate": gate_report,
            "plan": plan,
        }

    if gate_report is not None and not gate_report["passed"]:
        failed_items = [
            f"{e['new_artnr']}@{e['store']} ({e['status']}, akhir={e['store_after']}, hotel={e['hotel_after']}"
            + (f", vhp_hotel={e['vhp_hotel_after']}" if "vhp_hotel_after" in e else "")
            + ")"
            for e in [*gate_report["blocked"], *gate_report["held"]]
        ]
        raise ValidationError(
            f"Gerbang Anti-Stok-Minus menolak eksekusi ({gate_report['blocked_count']} blokir defisit hotel, "
            f"{gate_report['held_count']} tunda minus gudang): {'; '.join(failed_items[:8])}"
        )

    eff_backup_dir = backup_dir or (Path(__file__).resolve().parents[2] / "backups" / "vhp-recipes")
    backup_info = backup_recipes_snapshot(conn, settings, eff_backup_dir)

    applied: list[dict[str, Any]] = []
    batch_error: str | None = None
    audit_path: Path | None = None
    try:
        for item in plan:
            rno = int(item["recipe_no"])
            new_artnr = int(item["new_artnr"])
            old_artnr = int(item["old_artnr"])
            old_h_recid = int(item["old_h_recid"])

            lock_time: int | None = None
            lock_date: str | None = None
            primary_exc: BaseException | None = None
            item_entry: dict[str, Any] | None = None
            try:
                # Jika h-recid belum tersedia (prepare-ins-rezeptbl.p mengembalikan 0 untuk baris lama),
                # ambil h-recid eksak lewat prepare-chg-rezeipt_1bl.p dengan menghormati lock record-use VHP.
                if old_h_recid <= 0:
                    chg_prep = _call_recipe_write_proc(
                        settings, "prepare-chg-rezeipt_1bl.p", _build_prepare_chg_rezept_params(rno)
                    )
                    if bool(chg_prep.get("record-use")):
                        raise RuntimeError(
                            f"Resep #{rno} sedang dibuka/dikunci oleh operator VHP lain (record-use=true); "
                            "mutasi dibatalkan agar tidak bentrok."
                        )
                    # Hanya catat lock milik sesi ini setelah dipastikan bukan lock operator lain.
                    raw_lock_time = chg_prep.get("init-time")
                    cand_date = str(chg_prep.get("init-date") or "")[:10] or None
                    if raw_lock_time is not None and cand_date:
                        lock_time = int(raw_lock_time)
                        lock_date = cand_date
                    matched_chg = [
                        ln
                        for ln in (chg_prep.get("s-rezlin") or [])
                        if int(ln.get("artnr") or 0) == old_artnr and not bool(ln.get("recipe-flag"))
                    ]
                    if len(matched_chg) > 1:
                        raise RuntimeError(
                            f"Ditemukan {len(matched_chg)} baris h-recid untuk bahan lama {old_artnr} pada resep #{rno}; "
                            "mutasi dibatalkan agar tidak menghapus baris yang salah."
                        )
                    if not matched_chg or int(matched_chg[0].get("h-recid") or 0) <= 0:
                        raise RuntimeError(
                            f"Tidak menemukan h-recid valid untuk bahan lama {old_artnr} pada resep #{rno}."
                        )
                    raw_locked_qty = matched_chg[0].get("menge")
                    if raw_locked_qty is not None:
                        locked_old_qty = float(raw_locked_qty)
                        planned_old_qty = float(item["old_qty"])
                        if abs(locked_old_qty - planned_old_qty) > 1e-6:
                            raise RuntimeError(
                                f"Takaran resep #{rno} bahan lama {old_artnr} berubah di bawah lock "
                                f"({planned_old_qty} -> {locked_old_qty}); mutasi dibatalkan agar tidak mengubah menge."
                            )
                    old_h_recid = int(matched_chg[0]["h-recid"])

                # 1. Tambah baris bahan baru terlebih dahulu (add-before-delete)
                add_params = _build_ins_rezept_create_params(
                    recipe_no=rno,
                    new_artnr=new_artnr,
                    qty=float(item["new_qty"]),
                    price_type=int(item["price_type"]),
                    inhalt=float(item["new_inhalt"]),
                    descript=str(item["new_name"]),
                    lostfact=float(item["new_lostfact"]),
                    include_lostfact=include_lostfact,
                )
                add_out = _call_recipe_write_proc(settings, "ins-rezept-create-rezlinbl.p", add_params)

                # 2. Verifikasi live bahwa baris bahan baru tersimpan dengan takaran (menge) identik sebelum menghapus baris lama
                after_add = inspect_recipe_live(conn, settings, rno)
                new_lines = [
                    ln
                    for ln in after_add.get("lines", [])
                    if int(ln.get("artnr") or 0) == new_artnr and not bool(ln.get("recipe-flag"))
                ]
                if not new_lines:
                    raise RuntimeError(
                        f"Gagal verifikasi pasca-tambah: bahan baru {new_artnr} tidak muncul di resep #{rno}; "
                        f"penghapusan baris lama {old_artnr} (h-recid={old_h_recid}) dibatalkan agar resep aman."
                    )
                expected_qty = float(item["old_qty"])
                lines_with_menge = [ln for ln in new_lines if ln.get("menge") is not None]
                if lines_with_menge and not any(
                    abs(float(ln["menge"]) - expected_qty) <= 1e-6 for ln in lines_with_menge
                ):
                    observed_qtys = [ln.get("menge") for ln in lines_with_menge]
                    raise RuntimeError(
                        f"Gagal verifikasi pasca-tambah resep #{rno}: takaran (menge) bahan baru {new_artnr} "
                        f"tidak sama dengan nilai semula {expected_qty} (terbaca {observed_qtys}); "
                        f"penghapusan baris lama {old_artnr} (h-recid={old_h_recid}) dibatalkan."
                    )

                # 3. Hapus tepat 1 baris bahan lama berdasarkan h-recid eksak
                _call_recipe_write_proc(
                    settings,
                    "chg-rezeipt-btn-delbl.p",
                    [{"name": "h-recid", "mode": "INPUT", "type": "INTEGER", "value": old_h_recid}],
                )

                # 4. Verifikasi keadaan akhir resep (fail-closed bila baris lama belum terhapus atau baris baru hilang)
                after_del = inspect_recipe_live(conn, settings, rno)
                still_old = [
                    ln
                    for ln in after_del.get("lines", [])
                    if int(ln.get("artnr") or 0) == old_artnr and not bool(ln.get("recipe-flag"))
                ]
                still_new = [
                    ln
                    for ln in after_del.get("lines", [])
                    if int(ln.get("artnr") or 0) == new_artnr and not bool(ln.get("recipe-flag"))
                ]
                if still_old or not still_new:
                    raise RuntimeError(
                        f"Gagal verifikasi pasca-hapus resep #{rno}: "
                        f"sisa baris lama {old_artnr}={len(still_old)}, baris baru {new_artnr}={len(still_new)}; "
                        "batch dihentikan (fail-closed)."
                    )
                item_entry = {
                    **item,
                    "resolved_old_h_recid": old_h_recid,
                    "add_warn_flag": add_out.get("warn-flag"),
                    "verified_old_removed": True,
                    "verified_new_present": True,
                    "final_line_count": len(after_del.get("lines", [])),
                    "lock_released": None,
                }
                applied.append(item_entry)
            except BaseException as exc:
                primary_exc = exc
                raise
            finally:
                if lock_time is not None and lock_date:
                    try:
                        rel_out = _call_recipe_write_proc(
                            settings,
                            "check-timebl.p",
                            _build_check_time_release_params(rno, lock_time, lock_date),
                        )
                        if item_entry is not None:
                            item_entry["lock_released"] = bool(rel_out.get("flag-ok"))
                    except BaseException as rel_exc:
                        if item_entry is not None:
                            item_entry["lock_released"] = False
                        if primary_exc is not None:
                            raise RuntimeError(
                                f"{primary_exc} | Gagal melepas lock queasy resep #{rno}: {rel_exc}"
                            ) from primary_exc
                        raise
    except BaseException as exc:
        batch_error = str(exc)
        raise
    finally:
        if applied or batch_error is None:
            eff_backup_dir.mkdir(parents=True, exist_ok=True)
            ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
            audit_path = eff_backup_dir / f"audit_vhp_recipes_{ts}.json"
            audit_tmp = eff_backup_dir / f".audit_vhp_recipes_{ts}.json.tmp"
            audit_payload = {
                "executed_at": datetime.now(UTC).isoformat(timespec="seconds"),
                "status": "completed" if batch_error is None else "failed",
                "error": batch_error,
                "scope": "fb_recipe_slot53",
                "operator": access["operator"],
                "backup": backup_info,
                "stock_gate": gate_report,
                "applied_count": len(applied),
                "applied": applied,
            }
            audit_tmp.write_text(json.dumps(audit_payload, ensure_ascii=False, indent=2), encoding="utf-8")
            audit_tmp.replace(audit_path)

    return {
        "dry_run": False,
        "scope": "fb_recipe_slot53",
        "operator": access["operator"],
        "backup": backup_info,
        "stock_gate": gate_report,
        "audit_log_path": str(audit_path),
        "applied_count": len(applied),
        "applied": applied,
    }


def plan_quantity_restoration(
    conn: sqlite3.Connection,
    settings: Settings,
    restorations: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Menyusun rencana dry-run pemulihan takaran (menge) baris h-rezlin ke nilai semula tanpa mengubah kode barang."""
    if not isinstance(restorations, list) or not restorations:
        raise ValidationError("Daftar pemulihan takaran resep harus berupa array JSON yang tidak kosong.")

    parsed_reqs: list[tuple[int, int, float, float | None, str]] = []
    seen_pairs: set[tuple[int, int]] = set()
    for idx, req in enumerate(restorations):
        if not isinstance(req, dict):
            raise ValidationError(f"Item ke-{idx + 1}: spesifikasi pemulihan wajib berupa objek JSON.")
        recipe_no = _parse_positive_int(req.get("recipe_no"), "recipe_no", idx)
        artnr = _parse_positive_int(req.get("artnr"), "artnr", idx)
        target_qty = _parse_finite_float(req.get("target_qty"), "target_qty", idx)
        if target_qty <= 0:
            raise ValidationError(f"Item ke-{idx + 1}: target_qty harus > 0.")
        expected_raw = req.get("expected_current_qty")
        expected_qty = _parse_finite_float(expected_raw, "expected_current_qty", idx) if expected_raw is not None else None
        if expected_qty is not None and expected_qty <= 0:
            raise ValidationError(f"Item ke-{idx + 1}: expected_current_qty harus > 0.")
        if (recipe_no, artnr) in seen_pairs:
            raise ValidationError(
                f"Item ke-{idx + 1}: permintaan duplikat untuk resep #{recipe_no} bahan {artnr}."
            )
        seen_pairs.add((recipe_no, artnr))
        parsed_reqs.append((recipe_no, artnr, target_qty, expected_qty, str(req.get("reason") or "").strip()))

    art_map = _fetch_l_artikel_map(conn, settings)
    recipe_cache: dict[int, dict[str, Any]] = {}
    planned: list[dict[str, Any]] = []

    for idx, (recipe_no, artnr, target_qty, expected_qty, reason) in enumerate(parsed_reqs):
        if recipe_no not in recipe_cache:
            recipe_cache[recipe_no] = inspect_recipe_live(conn, settings, recipe_no)
        rec = recipe_cache[recipe_no]
        matched_lines = [
            ln for ln in rec.get("lines", []) if int(ln.get("artnr") or 0) == artnr and not bool(ln.get("recipe-flag"))
        ]
        if not matched_lines:
            raise ValidationError(
                f"Item ke-{idx + 1}: bahan {artnr} tidak ditemukan pada resep #{recipe_no} ({rec.get('recipe_name')})."
            )
        if len(matched_lines) > 1:
            raise ValidationError(
                f"Item ke-{idx + 1}: bahan {artnr} muncul lebih dari 1 baris ({len(matched_lines)}) pada resep #{recipe_no}."
            )

        cur_line = matched_lines[0]
        art_meta = art_map.get(artnr) or {}
        current_qty = float(cur_line.get("menge") or 0.0)
        lostfact = float(cur_line.get("lostfact") or 0.0)
        if expected_qty is not None and abs(current_qty - expected_qty) > 1e-6:
            raise ValidationError(
                f"Item ke-{idx + 1} (resep #{recipe_no}, bahan {artnr}): expected_current_qty={expected_qty} "
                f"tidak cocok dengan nilai live VHP ({current_qty})."
            )
        if abs(current_qty - target_qty) <= 1e-6:
            raise ValidationError(
                f"Item ke-{idx + 1} (resep #{recipe_no}, bahan {artnr}): takaran live ({current_qty}) "
                f"sudah sama dengan target_qty ({target_qty})."
            )

        planned.append(
            {
                "recipe_no": recipe_no,
                "recipe_name": rec.get("recipe_name"),
                "artnr": artnr,
                "art_name": str(art_meta.get("bezeich") or cur_line.get("bezeich") or "").strip(),
                "unit": str(art_meta.get("masseinheit") or cur_line.get("masseinheit") or "").strip(),
                "inhalt": float(art_meta.get("inhalt") or cur_line.get("inhalt") or 0.0),
                "current_qty": current_qty,
                "target_qty": target_qty,
                "lostfact": lostfact,
                "original_line_count": len(rec.get("lines", [])),
                "reason": reason,
            }
        )
    return planned


def apply_quantity_restorations(
    conn: sqlite3.Connection,
    settings: Settings,
    restorations: list[dict[str, Any]],
    *,
    dry_run: bool = True,
    backup_dir: Path | None = None,
) -> dict[str, Any]:
    """Memulihkan takaran (menge) baris h-rezlin in-place lewat chg-rezeipt-chg-rezlinbl.p dengan backup & lock-safety."""
    access = verify_recipe_write_access(conn, settings)
    plan = plan_quantity_restoration(conn, settings, restorations)

    if dry_run:
        return {
            "dry_run": True,
            "scope": "fb_recipe_slot53",
            "operation": "restore_qty",
            "operator": access["operator"],
            "planned_count": len(plan),
            "applied_count": 0,
            "plan": plan,
        }

    eff_backup_dir = backup_dir or (Path(__file__).resolve().parents[2] / "backups" / "vhp-recipes")
    backup_info = backup_recipes_snapshot(conn, settings, eff_backup_dir)

    applied: list[dict[str, Any]] = []
    batch_error: str | None = None
    audit_path: Path | None = None
    try:
        for item in plan:
            rno = int(item["recipe_no"])
            artnr = int(item["artnr"])
            target_qty = float(item["target_qty"])
            current_qty = float(item["current_qty"])
            lostfact = float(item["lostfact"])
            orig_line_count = int(item["original_line_count"])

            lock_time: int | None = None
            lock_date: str | None = None
            primary_exc: BaseException | None = None
            item_entry: dict[str, Any] | None = None
            try:
                chg_prep = _call_recipe_write_proc(
                    settings, "prepare-chg-rezeipt_1bl.p", _build_prepare_chg_rezept_params(rno)
                )
                if bool(chg_prep.get("record-use")):
                    raise RuntimeError(
                        f"Resep #{rno} sedang dibuka/dikunci oleh operator VHP lain (record-use=true); "
                        "pemulihan takaran dibatalkan agar tidak bentrok."
                    )
                raw_lock_time = chg_prep.get("init-time")
                cand_date = str(chg_prep.get("init-date") or "")[:10] or None
                if raw_lock_time is not None and cand_date:
                    lock_time = int(raw_lock_time)
                    lock_date = cand_date

                hdr_rows = [
                    r for r in (chg_prep.get("t-h-rezept") or []) if int(r.get("artnrrezept") or 0) == rno
                ]
                h_rezept_recid = int(hdr_rows[0].get("rec-id") or 0) if len(hdr_rows) == 1 else 0
                if h_rezept_recid <= 0:
                    raise RuntimeError(
                        f"Tidak menemukan h-rezept rec-id eksak untuk resep #{rno} dari prepare-chg-rezeipt_1bl.p "
                        f"(baris header cocok={len(hdr_rows)})."
                    )

                matched_chg = [
                    ln
                    for ln in (chg_prep.get("s-rezlin") or [])
                    if int(ln.get("artnr") or 0) == artnr and not bool(ln.get("recipe-flag"))
                ]
                if len(matched_chg) != 1 or int(matched_chg[0].get("h-recid") or 0) <= 0:
                    raise RuntimeError(
                        f"Ditemukan {len(matched_chg)} baris h-recid untuk bahan {artnr} pada resep #{rno}; "
                        "pemulihan dibatalkan."
                    )
                s_rezlin_h_recid = int(matched_chg[0]["h-recid"])
                locked_menge = float(matched_chg[0].get("menge") or 0.0)
                if abs(locked_menge - current_qty) > 1e-6:
                    raise RuntimeError(
                        f"Takaran resep #{rno} bahan {artnr} berubah di bawah lock ({current_qty} -> {locked_menge}); "
                        "pemulihan dibatalkan."
                    )

                chg_out = _call_recipe_write_proc(
                    settings,
                    "chg-rezeipt-chg-rezlinbl.p",
                    _build_chg_rezlin_qty_params(
                        s_rezlin_h_recid=s_rezlin_h_recid,
                        h_rezept_recid=h_rezept_recid,
                        qty=target_qty,
                        lostfact=lostfact,
                    ),
                )
                ret_artnr = int(chg_out.get("artnrlager") or 0)
                if ret_artnr != artnr:
                    raise RuntimeError(
                        f"Verifikasi keluaran chg-rezeipt-chg-rezlinbl.p gagal pada resep #{rno}: "
                        f"artnrlager={ret_artnr} != {artnr}."
                    )

                after_live = inspect_recipe_live(conn, settings, rno)
                after_lines = list(after_live.get("lines") or [])
                after_matched = [
                    ln for ln in after_lines if int(ln.get("artnr") or 0) == artnr and not bool(ln.get("recipe-flag"))
                ]
                if (
                    len(after_matched) != 1
                    or abs(float(after_matched[0].get("menge") or 0.0) - target_qty) > 1e-6
                    or len(after_lines) != orig_line_count
                ):
                    raise RuntimeError(
                        f"Gagal verifikasi pasca-pulih resep #{rno} bahan {artnr}: "
                        f"baris cocok={len(after_matched)}, menge={after_matched[0].get('menge') if after_matched else None}, "
                        f"total baris={len(after_lines)} (semula {orig_line_count})."
                    )

                item_entry = {
                    **item,
                    "resolved_s_rezlin_h_recid": s_rezlin_h_recid,
                    "resolved_h_rezept_recid": h_rezept_recid,
                    "returned_artnrlager": ret_artnr,
                    "verified_qty_restored": True,
                    "verified_live_qty": float(after_matched[0].get("menge") or 0.0),
                    "final_line_count": len(after_lines),
                    "lock_released": None,
                }
                applied.append(item_entry)
            except BaseException as exc:
                primary_exc = exc
                raise
            finally:
                if lock_time is not None and lock_date:
                    try:
                        rel_out = _call_recipe_write_proc(
                            settings,
                            "check-timebl.p",
                            _build_check_time_release_params(rno, lock_time, lock_date),
                        )
                        if item_entry is not None:
                            item_entry["lock_released"] = bool(rel_out.get("flag-ok"))
                    except BaseException as rel_exc:
                        if item_entry is not None:
                            item_entry["lock_released"] = False
                        if primary_exc is not None:
                            raise RuntimeError(
                                f"{primary_exc} | Gagal melepas lock queasy resep #{rno}: {rel_exc}"
                            ) from primary_exc
                        raise
    except BaseException as exc:
        batch_error = str(exc)
        raise
    finally:
        if applied or batch_error is None:
            eff_backup_dir.mkdir(parents=True, exist_ok=True)
            ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
            audit_path = eff_backup_dir / f"audit_vhp_recipe_qty_restore_{ts}.json"
            audit_tmp = eff_backup_dir / f".audit_vhp_recipe_qty_restore_{ts}.json.tmp"
            audit_payload = {
                "executed_at": datetime.now(UTC).isoformat(timespec="seconds"),
                "status": "completed" if batch_error is None else "failed",
                "error": batch_error,
                "scope": "fb_recipe_slot53",
                "operation": "restore_qty",
                "operator": access["operator"],
                "backup": backup_info,
                "applied_count": len(applied),
                "applied": applied,
            }
            audit_tmp.write_text(json.dumps(audit_payload, ensure_ascii=False, indent=2), encoding="utf-8")
            audit_tmp.replace(audit_path)

    return {
        "dry_run": False,
        "scope": "fb_recipe_slot53",
        "operation": "restore_qty",
        "operator": access["operator"],
        "backup": backup_info,
        "audit_log_path": str(audit_path),
        "applied_count": len(applied),
        "applied": applied,
    }


def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CLI F&B Recipe Read-Write terproteksi (Slot 53 VHP Cloud)")
    parser.add_argument("--env-file", type=Path, default=None, help="Berkas env eksplisit (opsional)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_pre = sub.add_parser("preflight", help="Verifikasi 5 lapis tanpa mengubah data VHP Cloud")
    p_pre.add_argument("--probe-recipe", type=int, default=103015, help="Nomor resep baca-saja untuk uji probe")

    p_ins = sub.add_parser("inspect", help="Baca detail 1 resep beserta h-recid secara baca-saja")
    p_ins.add_argument("--recipe", type=int, required=True)

    p_bak = sub.add_parser("backup", help="Simpan snapshot JSON h-rezept & h-rezlin ke backups/vhp-recipes")
    p_bak.add_argument("--out-dir", type=Path, default=None)

    p_rep = sub.add_parser("replace", help="Dry-run / terapkan penggantian bahan resep dari berkas JSON")
    p_rep.add_argument("--spec", type=Path, required=True, help="Berkas JSON berisi array {recipe_no, old_artnr, new_artnr}")
    p_rep.add_argument(
        "--stock-gate",
        type=Path,
        default=None,
        help="Berkas snapshot JSON saldo gudang & preview konsumsi untuk menegakkan Gerbang Anti-Stok-Minus",
    )
    p_rep.add_argument(
        "--allow-store-minus",
        action="store_true",
        help="Izinkan minus sementara per gudang di /data-sheets selama stok se-hotel (termasuk VHP l-bestand) tetap >= 0 (wajib --stock-gate)",
    )
    p_rep.add_argument("--apply", action="store_true", help="Eksekusi tulis nyata (default: dry-run saja)")

    p_rst = sub.add_parser("restore-qty", help="Dry-run / pulihkan takaran (menge) h-rezlin ke nilai semula")
    p_rst.add_argument(
        "--spec",
        type=Path,
        required=True,
        help="Berkas JSON berisi array {recipe_no, artnr, expected_current_qty, target_qty, reason}",
    )
    p_rst.add_argument("--apply", action="store_true", help="Eksekusi tulis nyata (default: dry-run saja)")

    args = parser.parse_args(argv)
    settings = load_settings(env_file=args.env_file)
    bootstrap_from_windows_vhp(settings, force=False)
    conn = connect_db(settings.db_path)
    try:
        if args.cmd == "preflight":
            out = verify_recipe_write_access(conn, settings, probe_recipe_no=args.probe_recipe)
        elif args.cmd == "inspect":
            out = inspect_recipe_live(conn, settings, args.recipe)
        elif args.cmd == "backup":
            out_dir = args.out_dir or (Path(__file__).resolve().parents[2] / "backups" / "vhp-recipes")
            out = backup_recipes_snapshot(conn, settings, out_dir)
        elif args.cmd == "replace":
            spec = json.loads(args.spec.read_text(encoding="utf-8"))
            gate_snap = json.loads(args.stock_gate.read_text(encoding="utf-8")) if args.stock_gate else None
            out = apply_ingredient_replacements(
                conn,
                settings,
                spec,
                dry_run=not args.apply,
                stock_gate_snapshot=gate_snap,
                allow_store_minus=bool(args.allow_store_minus),
            )
        elif args.cmd == "restore-qty":
            spec = json.loads(args.spec.read_text(encoding="utf-8"))
            out = apply_quantity_restorations(
                conn,
                settings,
                spec,
                dry_run=not args.apply,
            )
        else:
            raise ValidationError(f"Perintah tidak dikenal: {args.cmd}")
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
