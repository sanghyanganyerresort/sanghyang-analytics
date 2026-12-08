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
    assert "stock-inlistbl.r" in entries
    off, sz = entries["stock-inlistbl.r"]
    blob = bl_pl.read_bytes()[off : off + sz]
    assert blob[:4] == RCODE_MAGIC_V10

    audit = audit_rcode_readonly_safety(blob)
    assert audit["has_write_signals"] is False
    assert audit["signals"] == []

    contract = extract_rcode_contract(blob)
    assert contract["verified"] is True
    spec = EXTRA_READONLY_PROCEDURE_SPECS["stock-inlistbl.p"]
    assert [(p["name"], p["mode"], p["type"]) for p in spec["params"]] == [
        (p["name"], p["mode"], p["type"]) for p in contract["params"]
    ]
    assert spec["tt_columns"] == contract["tt_columns"]
