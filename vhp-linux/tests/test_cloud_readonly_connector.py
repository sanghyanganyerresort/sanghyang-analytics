"""Pengujian konektor VHP Cloud Read-Only (54.151.254.231:3101), allowlist 139 read-*bl.p, dan OpenEdgeReadOnlyBridge."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest
from conftest import require_windows_vhp_source
from vhp_linux.app import create_app
from vhp_linux.cloud_client import run_java_bridge
from vhp_linux.config import load_settings
from vhp_linux.rea.bl_contracts import (
    BLOCKED_WRITE_RISK_READ_PROCEDURES,
    extract_readonly_bl_procedures,
    is_valid_readonly_proc_name,
)

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
ROOT_ENV_FILE = WORKSPACE_ROOT / ".env"


def _optional_env_file() -> Path | None:
    return ROOT_ENV_FILE if ROOT_ENV_FILE.is_file() else None


def test_rea_extracts_all_139_readonly_bl_procedures_from_vhpbl():
    require_windows_vhp_source(WORKSPACE_ROOT, "vhplib/BL/vhpbl.pl")
    bl_pl = WORKSPACE_ROOT / "vhplib" / "BL" / "vhpbl.pl"
    procs = extract_readonly_bl_procedures(bl_pl)
    assert len(procs) == 139
    assert all(p.rcode_valid for p in procs)
    assert sum(1 for p in procs if p.live_execution_allowed) == 133
    assert sum(1 for p in procs if not p.live_execution_allowed) == 6
    assert all(is_valid_readonly_proc_name(p.proc_name) for p in procs if p.live_execution_allowed)
    for blocked in sorted(BLOCKED_WRITE_RISK_READ_PROCEDURES.keys()):
        assert is_valid_readonly_proc_name(blocked) is False

    by_name = {p.proc_name: p for p in procs}
    for core in (
        "read-todaybl.p",
        "read-hotelinfobl.p",
        "read-bedienerbl.p",
        "read-zimkategbl.p",
        "read-zimmerbl.p",
        "read-guestbl.p",
        "read-res-linebl.p",
        "read-billbl.p",
        "read-bill-linebl.p",
        "read-h-journalbl.p",
    ):
        assert core in by_name
        assert by_name[core].spec_verified is True
        assert by_name[core].live_execution_allowed is True
        assert len(by_name[core].params_spec) >= 1

    # Penjaga nama prosedur baca-saja wajib menolak seluruh pola mutasi dan traversal
    for bad in (
        "delete-bedienerbl.p",
        "create-guestbl.p",
        "na-startbl.p",
        "upd-zimmerbl.p",
        "../read-todaybl.p",
        "read-todaybl.p;rm",
        "",
    ):
        assert is_valid_readonly_proc_name(bad) is False


def test_java_bridge_compiles_and_enforces_readonly_allowlist_guard(tmp_path: Path):
    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        vhp_cloud_runtime_dir=tmp_path / "empty_runtime",
        vhp_cloud_o4glrt_jar=tmp_path / "empty_runtime" / "o4glrt.jar",
    )

    ok_res = run_java_bridge(settings, {"action": "guard-check", "procedure": "read-zimmerbl.p"})
    assert ok_res["ok"] is True
    assert ok_res["readonly_enforced"] is True

    bad_res = run_java_bridge(settings, {"action": "guard-check", "procedure": "delete-bedienerbl.p"})
    assert bad_res["ok"] is False
    assert bad_res["error_code"] == "FORBIDDEN_PROCEDURE"

    for write_risk in sorted(BLOCKED_WRITE_RISK_READ_PROCEDURES.keys()):
        wr_res = run_java_bridge(settings, {"action": "guard-check", "procedure": write_risk})
        assert wr_res["ok"] is False
        assert wr_res["error_code"] == "FORBIDDEN_PROCEDURE"

    # read-gl-acctbl.p mengizinkan case-type 1..7, tetapi menolak case-type=8 (DELETE gl-acct) & INPUT TEMP-TABLE
    gl_ok = run_java_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "read-gl-acctbl.p",
            "params": [{"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 2}],
        },
    )
    assert gl_ok["ok"] is True
    gl_del = run_java_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "read-gl-acctbl.p",
            "params": [{"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 8}],
        },
    )
    assert gl_del["ok"] is False
    assert gl_del["error_code"] == "FORBIDDEN_PROCEDURE"
    tt_in = run_java_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "read-todaybl.p",
            "params": [{"name": "t-bad", "mode": "INPUT", "type": "TEMP-TABLE", "columns": []}],
        },
    )
    assert tt_in["ok"] is False
    assert tt_in["error_code"] == "FORBIDDEN_PROCEDURE"

    missing_jar = run_java_bridge(
        settings,
        {
            "action": "verify-runtime",
            "runtime_dir": str(settings.cloud_runtime_dir),
            "o4glrt_jar": str(settings.cloud_o4glrt_jar),
        },
    )
    assert missing_jar["ok"] is False
    assert missing_jar["error_code"] == "RUNTIME_JAR_MISSING"


def test_cloud_readonly_api_endpoints_security_and_honest_fail_fast(tmp_path: Path):
    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        env_file=_optional_env_file(),
        vhp_cloud_runtime_dir=tmp_path / "missing_openedge",
        vhp_cloud_o4glrt_jar=tmp_path / "missing_openedge" / "o4glrt.jar",
        vhp_cloud_userinit="01",
        vhp_cloud_password="super-secret-cloud-password",
    )
    # Password cloud tidak boleh bocor ke public_dict
    pub = settings.public_dict()
    assert pub["cloud_password_configured"] is True
    assert pub["cloud_credentials_configured"] is True
    assert "super-secret-cloud-password" not in json.dumps(pub)

    # URL turunan cloud harus mengikuti override prefix/port secara konsisten
    v2_cfg = load_settings(
        env_file=_optional_env_file(),
        vhp_linux_port=9191,
        vhp_api_prefix="/api/v2",
    )
    assert v2_cfg.api_cloud_status_url == "http://127.0.0.1:9191/api/v2/cloud/status"
    assert v2_cfg.api_cloud_query_url == "http://127.0.0.1:9191/api/v2/cloud/query"

    app = create_app(settings=settings, auto_bootstrap=True)

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8090") as client:
            # 1. Status konektor cloud tidak membocorkan password dan melaporkan 139 prosedur allowlist
            st_resp = await client.get("/api/v1/cloud/status?probe=false")
            assert st_resp.status_code == 200
            st_text = st_resp.text
            assert "super-secret-cloud-password" not in st_text
            st = st_resp.json()["data"]
            assert st["cloud_sync_enabled"] is True
            assert st["cloud_readonly_enforced"] is True
            assert st["target"]["host"] == "54.151.254.231"
            assert st["target"]["port"] == 3101
            assert st["readonly_allowlist"]["total_procedures"] == 139
            assert st["readonly_allowlist"]["verified_core_procedures"] == 15
            assert st["openedge_runtime"]["o4glrt_jar_present"] is False
            assert st["ready_for_live_queries"] is False
            assert any("o4glrt.jar" in item for item in st["missing_requirements"])

            # 2. Katalog 1:1 prosedur baca-saja
            procs_resp = await client.get("/api/v1/cloud/procedures?limit=200")
            assert procs_resp.status_code == 200
            procs_body = procs_resp.json()
            assert procs_body["meta"]["total"] == 139
            assert procs_body["meta"]["verified_total"] == 15

            ver_resp = await client.get("/api/v1/cloud/procedures?verified_only=true&search=zimmer")
            assert ver_resp.status_code == 200
            ver_names = [x["proc_name"] for x in ver_resp.json()["data"]]
            assert "read-zimmerbl.p" in ver_names

            # 3. Penolakan mutlak prosedur non-read (HTTP 403 Forbidden) sebelum menyentuh jaringan/runtime
            forbid = await client.post("/api/v1/cloud/query", json={"procedure": "delete-bedienerbl.p"})
            assert forbid.status_code == 403
            assert forbid.json()["code"] == "ForbiddenError"

            forbid_na = await client.post("/api/v1/cloud/query", json={"procedure": "na-startbl.p"})
            assert forbid_na.status_code == 403

            # 4. Fail-fast jujur (HTTP 424 CloudDependencyError) bila o4glrt.jar belum disalin — nol data mock
            q_missing = await client.post("/api/v1/cloud/query", json={"procedure": "read-todaybl.p"})
            assert q_missing.status_code == 424
            assert q_missing.json()["code"] == "CloudDependencyError"
            assert "o4glrt.jar" in q_missing.json()["detail"]

            # 5. Katalog dataset owner mencakup 27 tabel termasuk rea_cloud_procedures (139 baris)
            ds = (await client.get("/api/v1/owner/datasets")).json()["data"]
            by_tbl = {d["table_name"]: d for d in ds}
            assert "rea_cloud_procedures" in by_tbl
            assert by_tbl["rea_cloud_procedures"]["row_count"] == 139

            # 6. Probe TCP nyata ke 54.151.254.231:3101 (non-destruktif connect+close, tidak mengirim paket mutasi)
            live_st = await client.get("/api/v1/cloud/status?probe=true")
            assert live_st.status_code == 200
            tcp_probe = live_st.json()["data"]["tcp_probe"]
            assert tcp_probe["host"] == "54.151.254.231"
            assert tcp_probe["port"] == 3101
            assert isinstance(tcp_probe["reachable"], bool)

            # 7. /api/v1/cloud/test dan /api/v1/cloud/sync gagal cepat jujur bila o4glrt.jar belum tersedia
            if tcp_probe["reachable"]:
                t_resp = await client.post("/api/v1/cloud/test", json={})
                assert t_resp.status_code == 424
                assert t_resp.json()["code"] == "CloudDependencyError"

                s_resp = await client.post("/api/v1/cloud/sync", json={})
                assert s_resp.status_code == 424
                assert s_resp.json()["code"] == "CloudDependencyError"

    asyncio.run(_run())


def test_cloud_readonly_invariant_cannot_be_disabled():
    with pytest.raises(ValueError, match="VHP_CLOUD_READONLY"):
        load_settings(env_file=_optional_env_file(), vhp_cloud_readonly=False)


def test_real_openedge_10_2b_runtime_jars_load_cleanly_in_java_bridge():
    cfg = load_settings(env_file=_optional_env_file())
    assert cfg.cloud_o4glrt_jar.is_file(), f"o4glrt.jar belum terpasang di {cfg.cloud_o4glrt_jar}"
    assert (cfg.cloud_runtime_dir / "messages.jar").is_file()
    assert (cfg.cloud_runtime_dir / "ssl" / "o4glrts.jar").is_file()

    plain = run_java_bridge(
        cfg,
        {
            "action": "verify-runtime",
            "runtime_dir": str(cfg.cloud_runtime_dir),
            "o4glrt_jar": str(cfg.cloud_o4glrt_jar),
            "appserver_url": "AppServerDC://54.151.254.231:3101",
        },
    )
    assert plain["ok"] is True
    assert plain["ssl_mode"] is False
    assert plain["loaded_jars"] == 2
    assert plain["connection_class"] == "com.progress.open4gl.javaproxy.Connection"
    assert plain["resultset_metadata_class"] == "com.progress.open4gl.ProResultSetMetaDataImpl"

    ssl = run_java_bridge(
        cfg,
        {
            "action": "verify-runtime",
            "runtime_dir": str(cfg.cloud_runtime_dir),
            "o4glrt_jar": str(cfg.cloud_o4glrt_jar),
            "appserver_url": "AppServerDCS://54.151.254.231:3101",
            "ssl": True,
        },
    )
    assert ssl["ok"] is True
    assert ssl["ssl_mode"] is True
    assert ssl["loaded_jars"] == 2


def test_stock_inlistbl_readonly_allowlist_and_java_guard(tmp_path: Path):
    """stock-inlistbl.p diizinkan secara ketat di Python + Java, sementara prosedur tulis tetap ditolak mutlak."""
    from vhp_linux.rea.bl_contracts import (
        EXTRA_READONLY_PROCEDURE_SPECS,
        EXTRA_VERIFIED_READONLY_PROCEDURES,
    )

    assert "stock-inlistbl.p" in EXTRA_VERIFIED_READONLY_PROCEDURES
    assert "stock-inlistbl.p" in EXTRA_READONLY_PROCEDURE_SPECS
    assert is_valid_readonly_proc_name("stock-inlistbl.p") is True

    for forbidden_write in (
        "supply-inlist-update-itbl.p",
        "gl-linkstock1bl.p",
        "gl-linkstockbl.p",
        "stock-inlist-updatebl.p",
        "write-stockbl.p",
        "delete-stockbl.p",
    ):
        assert is_valid_readonly_proc_name(forbidden_write) is False

    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        vhp_cloud_runtime_dir=tmp_path / "empty_runtime",
        vhp_cloud_o4glrt_jar=tmp_path / "empty_runtime" / "o4glrt.jar",
    )
    ok_res = run_java_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "stock-inlistbl.p",
            "params": [
                {"name": "from-date", "mode": "INPUT", "type": "DATE", "value": "2026-12-01"},
                {"name": "stockin-list", "mode": "OUTPUT", "type": "TEMP-TABLE", "columns": []},
            ],
        },
    )
    assert ok_res["ok"] is True
    assert ok_res["readonly_enforced"] is True

    bad_tt_in = run_java_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "stock-inlistbl.p",
            "params": [{"name": "stockin-list", "mode": "INPUT", "type": "TEMP-TABLE", "columns": []}],
        },
    )
    assert bad_tt_in["ok"] is False
    assert bad_tt_in["error_code"] == "FORBIDDEN_PROCEDURE"

    for forbidden_write in ("gl-linkstock1bl.p", "supply-inlist-update-itbl.p"):
        res = run_java_bridge(settings, {"action": "guard-check", "procedure": forbidden_write})
        assert res["ok"] is False
        assert res["error_code"] == "FORBIDDEN_PROCEDURE"


def test_stock_inlistbl_binary_rcode_audit_zero_write_signals():
    """Audit biner OpenEdge r-code membuktikan stock-inlistbl.r bebas CREATE/EXCLUSIVE-LOCK/TX/DELETE/ASSIGN."""
    import os

    from vhp_linux.rea.bl_contracts import (
        EXTRA_READONLY_PROCEDURE_SPECS,
        RCODE_MAGIC_V10,
        audit_rcode_readonly_safety,
        extract_rcode_contract,
    )
    from vhp_linux.rea.vhplib_graph import read_pl_toc_entries

    env_vhp = os.environ.get("VHP_SOURCE_DIR", "").strip()
    candidates = [
        *( [Path(env_vhp) / "vhplib" / "BL" / "vhpbl.pl"] if env_vhp else [] ),
        WORKSPACE_ROOT / "vhplib" / "BL" / "vhpbl.pl",
        WORKSPACE_ROOT.parent / "e1-vhp" / "vhplib" / "BL" / "vhpbl.pl",
    ]
    bl_pl = next((p for p in candidates if p.is_file()), None)
    if bl_pl is None:
        pytest.skip("Arsip lokal vhplib/BL/vhpbl.pl tidak terpasang di lingkungan ini.")

    entries = {name.lower(): (off, sz) for name, off, sz in read_pl_toc_entries(bl_pl)}
    raw_bytes = bl_pl.read_bytes()
    for proc_p in (
        "stock-inlistbl.p",
        "stock-outlist-btn-gobl.p",
        "stock-translist-btn-gobl.p",
        "dump-gl-acctbl.p",
    ):
        rcode_name = proc_p[:-2] + ".r"
        assert rcode_name in entries, f"{rcode_name} tidak ditemukan di vhpbl.pl"
        off, sz = entries[rcode_name]
        blob = raw_bytes[off : off + sz]
        assert blob[:4] == RCODE_MAGIC_V10

        audit = audit_rcode_readonly_safety(blob)
        assert audit["has_write_signals"] is False, f"{rcode_name} gagal audit: {audit}"
        assert audit["signals"] == []

        contract = extract_rcode_contract(blob)
        assert contract["verified"] is True
        spec = EXTRA_READONLY_PROCEDURE_SPECS[proc_p]
        assert [(p["name"], p["mode"], p["type"]) for p in spec["params"]] == [
            (p["name"], p["mode"], p["type"]) for p in contract["params"]
        ]
        assert spec["tt_columns"] == contract["tt_columns"]


def test_pnl_extra_readonly_procedures_and_outlet_classifiers(tmp_path: Path):
    """Prosedur P&L/stock-out/transfer lolos guard Python & Java; klasifikasi outlet dept 23 & 24 deterministik."""
    from vhp_linux.cloud_client import _classify_gl_outlet_hint, _parse_stock_out_amount
    from vhp_linux.rea.bl_contracts import EXTRA_READONLY_PROCEDURE_SPECS, EXTRA_VERIFIED_READONLY_PROCEDURES

    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        vhp_cloud_runtime_dir=tmp_path / "empty_runtime",
        vhp_cloud_o4glrt_jar=tmp_path / "empty_runtime" / "o4glrt.jar",
    )
    for proc in ("stock-outlist-btn-gobl.p", "stock-translist-btn-gobl.p", "dump-gl-acctbl.p"):
        assert proc in EXTRA_VERIFIED_READONLY_PROCEDURES
        assert proc in EXTRA_READONLY_PROCEDURE_SPECS
        assert is_valid_readonly_proc_name(proc) is True
        ok_res = run_java_bridge(settings, {"action": "guard-check", "procedure": proc, "params": []})
        assert ok_res["ok"] is True
        assert ok_res["readonly_enforced"] is True
        bad_tt = run_java_bridge(
            settings,
            {
                "action": "guard-check",
                "procedure": proc,
                "params": [{"name": "t-in", "mode": "INPUT", "type": "TEMP-TABLE", "columns": []}],
            },
        )
        assert bad_tt["ok"] is False
        assert bad_tt["error_code"] == "FORBIDDEN_PROCEDURE"

    assert _classify_gl_outlet_hint(23, "62323003", "BAR Casual Worker", "Casual SG Periode 22-28 Nov", "") == "sunset_grill"
    assert _classify_gl_outlet_hint(23, "53023001", "BAR Food COGS", "Fee Tipsit Event DJ SG", "") == "sunset_grill"
    assert _classify_gl_outlet_hint(23, "62423022", "BAR Music", "Biaya Event DBC Dancer", "") == "dragon_beach_club"
    assert _classify_gl_outlet_hint(23, "62323003", "BAR Casual Worker", "Biaya Salary November 2026 Dbar", "") == "dbar_karaoke"
    assert _classify_gl_outlet_hint(23, "62323001", "BAR Salaries & Wages", "Biaya Salary November 2026 BAR", "") is None
    assert _classify_gl_outlet_hint(23, "62423022", "BAR Music", "Pengeluaran d'Bar & DBC", "") is None
    assert _classify_gl_outlet_hint(23, "62423022", "BAR Music", "", "D'BAR KARAOKE & DBC") is None
    assert _classify_gl_outlet_hint(24, "41324533", "SR - Boat Moring", "", "") == "watersport"
    assert _classify_gl_outlet_hint(24, "41324502", "SR - Tennis Court Rental", "", "") == "sport_recreation"
    assert _classify_gl_outlet_hint(24, "41324901", "SR - Other Income", "", "") is None
    assert _parse_stock_out_amount(
        "30/11/260050 A&G Other Supplies       3304113Tissue Bathroom LIVI                                      36.000      1,796.02        64,656.55INV113046600",
        "INV113046600",
    ) == pytest.approx(64656.55)


def test_pnl_jtype_inclusion_covers_fa_depreciation_and_activeflag_guard():
    """Stream P&L wajib mencakup jtype=7 (FA Depr) agar penyusutan aset tetap bulan terbuka tidak hilang, serta menolak activeflag!=0."""
    from vhp_linux.cloud_client import _PNL_GL_JTYPES, _is_active_gl_record

    assert 7 in _PNL_GL_JTYPES
    assert {0, 1, 2, 3, 4, 5, 6, 7}.issubset(_PNL_GL_JTYPES)
    assert _is_active_gl_record({"activeflag": 0}) is True
    assert _is_active_gl_record({"activeflag": None}) is True
    assert _is_active_gl_record({}) is True
    assert _is_active_gl_record({"activeflag": 1}) is False
    assert _is_active_gl_record({"activeflag": 2}) is False


def test_master_and_recipe_readonly_procedures_allowlist_and_load_h_artikel1_blocked(tmp_path: Path):
    """7 prosedur dump/resep baru diizinkan di Python + Java; load-h-artikel1bl.p WAJIB ditolak keras."""
    from vhp_linux.rea.bl_contracts import (
        EXTRA_READONLY_PROCEDURE_SPECS,
        EXTRA_VERIFIED_READONLY_PROCEDURES,
        RCODE_MAGIC_V10,
        audit_rcode_readonly_safety,
        extract_rcode_contract,
    )
    from vhp_linux.rea.vhplib_graph import read_pl_toc_entries

    new_procs = (
        "dump-l-lagerbl.p",
        "dump-l-untergrupbl.p",
        "dump-h-artikelbl.p",
        "dump-wgrpdepbl.p",
        "dump-h-rezeptbl.p",
        "dump-h-rezlinbl.p",
        "prepare-recipe-listbl.p",
    )
    for proc in new_procs:
        assert proc in EXTRA_VERIFIED_READONLY_PROCEDURES
        assert proc in EXTRA_READONLY_PROCEDURE_SPECS
        assert is_valid_readonly_proc_name(proc) is True

    # load-h-artikel1bl.p memiliki loose override BL/load-h-artikel1bl.r dengan opcode DELETE -> DILARANG KERAS
    assert "load-h-artikel1bl.p" not in EXTRA_VERIFIED_READONLY_PROCEDURES
    assert is_valid_readonly_proc_name("load-h-artikel1bl.p") is False

    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        vhp_cloud_runtime_dir=tmp_path / "empty_runtime",
        vhp_cloud_o4glrt_jar=tmp_path / "empty_runtime" / "o4glrt.jar",
    )
    for proc in new_procs:
        ok_res = run_java_bridge(
            settings,
            {"action": "guard-check", "procedure": proc, "params": []},
        )
        assert ok_res["ok"] is True, f"Java guard menolak {proc}: {ok_res}"

    blocked_res = run_java_bridge(
        settings,
        {"action": "guard-check", "procedure": "load-h-artikel1bl.p", "params": []},
    )
    assert blocked_res["ok"] is False
    assert blocked_res["error_code"] == "FORBIDDEN_PROCEDURE"

    # Bila biner lokal e1-VHP tersedia, verifikasi 0 write signals & kecocokan kontrak r-code untuk seluruh 7 prosedur
    import os

    env_vhp = os.environ.get("VHP_SOURCE_DIR", "").strip()
    candidates = [
        *([Path(env_vhp) / "vhplib" / "BL" / "vhpbl.pl"] if env_vhp else []),
        WORKSPACE_ROOT / "vhplib" / "BL" / "vhpbl.pl",
        WORKSPACE_ROOT.parent / "e1-vhp" / "vhplib" / "BL" / "vhpbl.pl",
        Path(r"C:\e1-VHP\vhplib\BL\vhpbl.pl"),
    ]
    bl_pl = next((p for p in candidates if p.is_file()), None)
    if bl_pl is not None:
        entries = {name.lower(): (off, sz) for name, off, sz in read_pl_toc_entries(bl_pl)}
        raw = bl_pl.read_bytes()
        for proc in new_procs:
            rname = proc[:-2] + ".r"
            assert not (bl_pl.parent / rname).is_file(), f"Loose override {rname} terdeteksi!"
            assert rname in entries
            off, sz = entries[rname]
            blob = raw[off : off + sz]
            assert blob[:4] == RCODE_MAGIC_V10
            audit = audit_rcode_readonly_safety(blob)
            assert audit["has_write_signals"] is False, f"{proc} punya sinyal tulis: {audit}"
            contract = extract_rcode_contract(blob)
            assert contract["verified"] is True
            spec = EXTRA_READONLY_PROCEDURE_SPECS[proc]
            assert [(p["name"], p["mode"], p["type"]) for p in spec["params"]] == [
                (p["name"], p["mode"], p["type"]) for p in contract["params"]
            ]
            assert spec["tt_columns"] == contract["tt_columns"]

        loose_bad = bl_pl.parent / "load-h-artikel1bl.r"
        if loose_bad.is_file():
            bad_audit = audit_rcode_readonly_safety(loose_bad.read_bytes())
            assert bad_audit["has_write_signals"] is True
            assert any("ecode_delete" in s for s in bad_audit["signals"])


def test_report_archive_sanitizers_strip_vhp_suffixes_and_bound_resplan_12m():
    """Sanitizer report-archive membuang sufiks internal VHP ($26, ;&&...) dan membatasi resplan_12m pada jendela 12 bulan."""
    from vhp_linux.cloud_client import _clean_vhp_gl_remark, _clean_vhp_ooo_reason, _filter_resplan_12m_rows

    assert _clean_vhp_ooo_reason("NON SALEABLE ROOM$26") == "NON SALEABLE ROOM"
    assert _clean_vhp_ooo_reason("NON SALEABLE ROOM$76  ") == "NON SALEABLE ROOM"
    assert _clean_vhp_ooo_reason("RENOVATION") == "RENOVATION"

    assert _clean_vhp_gl_remark("FA261001001 - CASH ANYER;&&9;2783;FA261001001;FA261001001;") == "FA261001001 - CASH ANYER"
    assert _clean_vhp_gl_remark("AC Split 2PK") == "AC Split 2PK"

    rows = [
        {"zikatnr": 1, "datum": "2026-11-30", "anzzim": [0, 3]},
        {"zikatnr": 1, "datum": "2026-12-01", "anzzim": [0, 10]},
        {"zikatnr": 1, "datum": "2027-11-30", "anzzim": [0, 2]},
        {"zikatnr": 1, "datum": "2042-07-01", "anzzim": [0, 4]},
        {"zikatnr": 1, "datum": "2066-01-29", "anzzim": [0, 1]},
    ]
    bounded = _filter_resplan_12m_rows(rows, "2026-12-01", "2027-11-30")
    assert [r["datum"] for r in bounded] == ["2026-12-01", "2027-11-30"]


def test_inventory_dump_readonly_allowlist_java_guard_and_forbidden_procedures(tmp_path: Path):
    """dump-l-bestandbl/opbl/besthisbl/ophisbl & stock-houtgoing-btn-gobl diizinkan di Python+Java+r-code; prosedur tulis/berisiko ditolak keras."""
    import os

    from vhp_linux.rea.bl_contracts import (
        EXTRA_READONLY_PROCEDURE_SPECS,
        EXTRA_VERIFIED_READONLY_PROCEDURES,
        RCODE_MAGIC_V10,
        audit_rcode_readonly_safety,
        extract_rcode_contract,
    )
    from vhp_linux.rea.vhplib_graph import read_pl_toc_entries

    allowed_procs = (
        "dump-l-bestandbl.p",
        "dump-l-opbl.p",
        "dump-l-besthisbl.p",
        "dump-l-ophisbl.p",
        "stock-houtgoing-btn-gobl.p",
        "prepare-sall-onhandhisbl.p",
        "sall-onhandhis-btn-gobl.p",
        "cr-matreconhisbl.p",
    )
    forbidden_procs = (
        "stock-movelist-btn-gobl.p",
        "stock-houtlist-btn-gobl.p",
        "stock-hmovelist-create-listbl.p",
        "fb-reconsilehisbl.p",
        "load-h-artikel1bl.p",
        "s-stockout-h-rezlinbl.p",
    )

    for proc in allowed_procs:
        assert proc in EXTRA_VERIFIED_READONLY_PROCEDURES
        assert proc in EXTRA_READONLY_PROCEDURE_SPECS
        assert is_valid_readonly_proc_name(proc) is True

    for bad in forbidden_procs:
        assert bad not in EXTRA_VERIFIED_READONLY_PROCEDURES
        assert is_valid_readonly_proc_name(bad) is False

    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        vhp_cloud_runtime_dir=tmp_path / "empty_runtime",
        vhp_cloud_o4glrt_jar=tmp_path / "empty_runtime" / "o4glrt.jar",
    )
    for proc in allowed_procs:
        ok_res = run_java_bridge(settings, {"action": "guard-check", "procedure": proc, "params": []})
        assert ok_res["ok"] is True, f"Java guard menolak {proc}: {ok_res}"
        assert ok_res["readonly_enforced"] is True

        # INPUT TEMP-TABLE pada prosedur dump tetap wajib ditolak
        bad_tt = run_java_bridge(
            settings,
            {
                "action": "guard-check",
                "procedure": proc,
                "params": [{"name": "t-in", "mode": "INPUT", "type": "TEMP-TABLE", "columns": []}],
            },
        )
        assert bad_tt["ok"] is False
        assert bad_tt["error_code"] == "FORBIDDEN_PROCEDURE"

    for bad in forbidden_procs:
        bad_res = run_java_bridge(settings, {"action": "guard-check", "procedure": bad, "params": []})
        assert bad_res["ok"] is False
        assert bad_res["error_code"] == "FORBIDDEN_PROCEDURE"

    # Bila biner lokal e1-VHP tersedia, verifikasi 0 write signals & kecocokan kontrak r-code untuk dump-l-bestandbl & dump-l-opbl
    env_vhp = os.environ.get("VHP_SOURCE_DIR", "").strip()
    candidates = [
        *([Path(env_vhp) / "vhplib" / "BL" / "vhpbl.pl"] if env_vhp else []),
        WORKSPACE_ROOT / "vhplib" / "BL" / "vhpbl.pl",
        WORKSPACE_ROOT.parent / "e1-vhp" / "vhplib" / "BL" / "vhpbl.pl",
        Path(r"C:\e1-VHP\vhplib\BL\vhpbl.pl"),
    ]
    bl_pl = next((p for p in candidates if p.is_file()), None)
    if bl_pl is not None:
        entries = {name.lower(): (off, sz) for name, off, sz in read_pl_toc_entries(bl_pl)}
        raw = bl_pl.read_bytes()
        for proc in allowed_procs:
            rname = proc[:-2] + ".r"
            assert not (bl_pl.parent / rname).is_file(), f"Loose override {rname} terdeteksi!"
            assert rname in entries
            off, sz = entries[rname]
            blob = raw[off : off + sz]
            assert blob[:4] == RCODE_MAGIC_V10
            audit = audit_rcode_readonly_safety(blob)
            assert audit["has_write_signals"] is False, f"{proc} punya sinyal tulis: {audit}"
            assert audit["signals"] == []
            contract = extract_rcode_contract(blob)
            assert contract["verified"] is True
            spec = EXTRA_READONLY_PROCEDURE_SPECS[proc]
            assert [(p["name"], p["mode"], p["type"]) for p in spec["params"]] == [
                (p["name"], p["mode"], p["type"]) for p in contract["params"]
            ]
            assert spec["tt_columns"] == contract["tt_columns"]


def test_historical_stock_export_filter_and_storage_guard():
    """Saringan arsip stok historis menyertakan onhand, rekonsiliasi, outgoing/transfer gudang sasaran, dan menolak path storage di luar vhp-exports/."""
    import importlib.util

    script_path = Path(__file__).resolve().parents[2] / "scripts" / "ops" / "export-vhp-historical-stock.py"
    spec = importlib.util.spec_from_file_location("export_vhp_historical_stock", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    assert mod.resolve_period_bounds("2026-11") == ("2026-11-01", "2026-11-30")
    assert mod.resolve_prev_period_month("2026-11") == "2026-10"
    assert mod.resolve_prev_period_month("2026-01") == "2025-12"

    snap = mod.build_historical_snapshot(
        period_month="2026-11",
        prev_period_month="2026-10",
        store_no=29,
        stores_rows=[{"lager-nr": 1, "bezeich": "MAIN STORE"}, {"lager-nr": 29, "bezeich": "SUNSET GRILL STORE"}],
        main_groups_rows=[{"endkum": 1, "bezeich": "FOOD"}, {"endkum": 2, "bezeich": "BEVERAGE"}],
        bestand_rows=[
            {"lager-nr": 29, "artnr": 1107782, "anf-best-dat": "2026-12-01", "anz-anf-best": 12.0},
            {"lager-nr": 1, "artnr": 1107782, "anf-best-dat": "2026-12-01", "anz-anf-best": 50.0},
        ],
        op_rows=[
            {"lager-nr": 1, "pos": 29, "artnr": 1107782, "datum": "2026-11-10", "op-art": 4, "loeschflag": 0, "anzahl": 5.0},
            {"lager-nr": 1, "pos": 29, "artnr": 1107782, "datum": "2026-11-10", "op-art": 4, "loeschflag": 2, "anzahl": 5.0},
        ],
        onhand_prev_by_group={"1": [{"flag": 0, "s": "1107782 Beras"}]},
        onhand_period_by_group={"1": [{"flag": 0, "s": "1107782 Beras"}]},
        reconcile_summary_rows=[{"nr": 1, "zwkum": 107, "bezeich": "Groceries", "prevval": 100.0}],
        reconcile_detail_rows=[{"nr": 1, "artnr": 1107782, "bezeich": "Beras", "prevval": 100.0}],
        reconcile_meta={"lager_bez": "SUNSET GRILL STORE", "err_code": 0},
        houtgoing_rows=[
            {"f-lager": 29, "f-bezeich": "SUNSET GRILL STORE", "t-bezeich": "KITCHEN STORE", "artnr": "1107782", "qty": 2.0},
            {"f-lager": 1, "f-bezeich": "MAIN STORE", "t-bezeich": "29 SUNSET GRILL STORE", "artnr": "1107782", "qty": 25.0},
            {"f-lager": 1, "f-bezeich": "MAIN STORE", "t-bezeich": "BAR STORE", "artnr": "2200001", "qty": 10.0},
        ],
        stockin_target_rows=[
            {"iSt": 29, "iArticle": 1107782, "sSupplier": "Transfer", "dQuantity": 25.0},
        ],
        stockin_all_rows=[
            {"iSt": 29, "iArticle": 1107782, "sSupplier": "Transfer", "dQuantity": 25.0},
            {"iSt": 5, "iArticle": 1107782, "sSupplier": "Transfer", "dQuantity": 2.0},
            {"iSt": 1, "iArticle": 1107782, "sSupplier": "PT SUPPLIER", "dQuantity": 100.0},
        ],
        business_date="2026-12-30",
    )

    assert len(snap["bestand_target"]) == 1
    assert snap["bestand_target"][0]["anz-anf-best"] == 12.0
    assert len(snap["op_period"]) == 1
    assert len(snap["houtgoing"]) == 2
    assert snap["counts"]["houtgoing_all_cloud_rows"] == 3
    assert "BAR STORE" in snap["houtgoing_distinct_destinations"]
    assert len(snap["stockin_target"]) == 1
    assert len(snap["stockin_all_transfers"]) == 2

    with pytest.raises(ValueError):
        mod.upload_private_supabase_storage(object_path="vhp-runtime/o4glrt.jar", gzip_bytes=b"x")
    with pytest.raises(ValueError):
        mod.upload_private_supabase_storage(object_path="vhp-exports/../vhp-runtime/o4glrt.jar", gzip_bytes=b"x")


def test_historical_stock_export_orchestration_bootstraps_and_validates_contracts(tmp_path: Path, monkeypatch):
    """export_historical_stock memanggil bootstrap_from_windows_vhp(settings) dengan benar dan seluruh kontrak prosedur tersaring AppServer lolos _build_params_payload."""
    import gzip
    import importlib.util
    import json

    from vhp_linux.cloud_client import _build_params_payload, _load_allowlist

    script_path = Path(__file__).resolve().parents[2] / "scripts" / "ops" / "export-vhp-historical-stock.py"
    spec = importlib.util.spec_from_file_location("export_vhp_historical_stock_e2e", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    tmp_settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        vhp_cloud_runtime_dir=tmp_path / "empty_runtime",
        vhp_cloud_o4glrt_jar=tmp_path / "empty_runtime" / "o4glrt.jar",
    )
    called_procs: list[str] = []

    captured_filters: dict[str, dict] = {}

    def fake_batch(conn, settings, calls_spec, *, timeout_s=None, chunk_size=200, row_filters=None):
        allowlist = _load_allowlist(conn)
        if row_filters:
            captured_filters.update(row_filters)
        out = {}
        for cid, proc_name, vals in calls_spec:
            proc = proc_name.strip().lower()
            assert proc in allowlist, f"{proc} tidak ada di allowlist"
            payload = _build_params_payload(conn, proc, input_values=vals)
            assert payload, f"{proc} tidak punya payload parameter"
            called_procs.append(proc)
            if cid == "today":
                out[cid] = {"to-day": "2026-12-30"}
            elif cid == "prep_oh":
                out[cid] = {
                    "t-l-lager": [{"lager-nr": 29, "bezeich": "SUNSET GRILL STORE"}],
                    "t-l-hauptgrp": [{"endkum": 1, "bezeich": "FOOD"}, {"endkum": 2, "bezeich": "BEVERAGE"}],
                }
            elif cid == "bestand":
                out[cid] = {"t-l-bestand": [{"lager-nr": 29, "artnr": 1107782, "anf-best-dat": "2026-12-01", "anz-anf-best": 10.0}]}
            elif cid == "besthis":
                out[cid] = {"t-l-besthis": [{"lager-nr": 29, "artnr": 1107782, "anf-best-dat": "2026-11-01", "anz-anf-best": 5.0}]}
            elif cid == "ophis":
                out[cid] = {
                    "t-l-ophis": [
                        {"lager-nr": 29, "artnr": 1107782, "datum": "2026-11-05", "op-art": 2, "anzahl": 25.0, "lscheinnr": "TR-1"},
                        {"lager-nr": 1, "artnr": 1107782, "datum": "2026-11-05", "op-art": 4, "anzahl": 25.0, "lscheinnr": "TR-1"},
                    ]
                }
            elif cid == "op":
                out[cid] = {"t-l-op": []}
            elif cid.startswith("oh_"):
                out[cid] = {"done": True, "str-list": [{"flag": 0, "s": "1107782 Beras"}]}
            elif cid == "recon_sum":
                out[cid] = {"lager-bez": "SUNSET GRILL STORE", "err-code": 0, "art-bestand": []}
            elif cid == "recon_det":
                out[cid] = {"art-bestand": [{"artnr": 1107782, "prevval": 50000.0}]}
            elif cid == "houtgoing":
                out[cid] = {"t-list": []}
            elif cid.startswith("stockin"):
                out[cid] = {"stockin-list": []}
        return out

    monkeypatch.setattr(mod, "load_settings", lambda: tmp_settings)
    monkeypatch.setattr(mod, "_require_cloud_live_prerequisites", lambda s: None)
    monkeypatch.setattr(mod, "_ensure_cloud_operator_verified", lambda c, s: {"operator_verified": {"userinit": "99"}})
    monkeypatch.setattr(mod, "_call_cloud_readonly_batch", fake_batch)

    out_gz = tmp_path / "out.json.gz"
    summary = mod.export_historical_stock(period_month="2026-11", store_no=29, output_path=out_gz)
    assert summary["ok"] is True
    assert out_gz.is_file()
    parsed = json.loads(gzip.decompress(out_gz.read_bytes()).decode("utf-8"))
    assert parsed["counts"]["bestand_target_rows"] == 1
    assert parsed["counts"]["besthis_target_rows"] == 1
    assert parsed["counts"]["ophis_target_rows"] == 1
    assert parsed["counts"]["ophis_counterparty_rows"] == 1
    assert parsed["counts"]["reconcile_detail_rows"] == 1
    assert captured_filters["besthis"]["int_eq"] == {"lager-nr": 29}
    assert captured_filters["ophis"]["date_from"] == {"datum": "2026-11-01"}
    assert captured_filters["ophis"]["date_to"] == {"datum": "2026-11-30"}
    assert "dump-l-besthisbl.p" in called_procs
    assert "dump-l-ophisbl.p" in called_procs
    assert "sall-onhandhis-btn-gobl.p" in called_procs
    assert "cr-matreconhisbl.p" in called_procs
    assert "stock-houtgoing-btn-gobl.p" in called_procs
    assert "stock-inlistbl.p" in called_procs


