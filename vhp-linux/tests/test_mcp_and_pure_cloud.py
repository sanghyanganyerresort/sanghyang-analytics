"""Pengujian server MCP (stdio + Stateless Streamable HTTP /mcp), streaming murni VHP Cloud,
blokir prosedur berisiko tulis, mode headless, dan snapshot katalog REA portabel."""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path

import httpx
import pytest
from vhp_linux.app import create_app
from vhp_linux.cloud_client import (
    _mask_nitehist_lines_pii,
    _parse_nitehist_rf10,
    _parse_nitehist_rf50,
    _parse_nitehist_rf65,
    _parse_rcv_to_gl_lines,
    _redact_sensitive_outputs,
    call_cloud_readonly_batch_public,
    call_cloud_readonly_procedure,
    run_java_bridge,
)
from vhp_linux.config import load_settings
from vhp_linux.db import bootstrap_from_windows_vhp, connect_db
from vhp_linux.mcp_server import MCP_RESOURCES, MCP_TOOLS
from vhp_linux.rea.bl_contracts import BLOCKED_WRITE_RISK_READ_PROCEDURES
from vhp_linux.rea.catalog_snapshot import (
    DEFAULT_SNAPSHOT_FILENAME,
    export_rea_catalog_snapshot,
)
from vhp_linux.services import ForbiddenError, ValidationError

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
ROOT_ENV_FILE = WORKSPACE_ROOT / ".env"
PACKAGE_ROOT = Path(__file__).resolve().parents[1]


def _optional_env_file() -> Path | None:
    return ROOT_ENV_FILE if ROOT_ENV_FILE.is_file() else None


def test_parsers_rf10_rf50_out_of_order_rf65_and_rcv_to_gl():
    # 1. rf=50 dengan baris line-nr=46 muncul sebelum line-nr=0 (kasus nyata OpenEdge Cloud)
    rf50_rows = [
        {"line-nr": 46, "line": "    83,405     7    1 Debit BCA                  -387,000.00 17:26 51"},
        {"line-nr": 0, "line": "80,56"},
        {"line-nr": 1, "line": "##header"},
        {"line-nr": 2, "line": "##end-header"},
        {"line-nr": 3, "line": "0 Front Office"},
        {"line-nr": 4, "line": "RmNo      BillNo ArtNo  Qty Description                    Balance  Time ID"},
        {"line-nr": 5, "line": "----------------------------------------------------------------------------"},
        {"line-nr": 6, "line": "105    79,540     2    1 Master/4151              -1,899,728.00 13:19 54"},
        {"line-nr": 50, "line": "##end-of-file"},
    ]
    p50 = _parse_nitehist_rf50(rf50_rows, "2026-12-04")
    assert p50["count"] == 2
    assert p50["unmatched_count"] == 0
    assert {x["bill_no"] for x in p50["items"]} == {"79540", "83405"}

    # 2. rf=10 Restaurant Transaction Journal
    rf10_rows = [
        {"line-nr": 1, "line": "##end-header"},
        {"line-nr": 2, "line": "1 d'Bistro"},
        {"line-nr": 3, "line": "RmNo   Table    BillNo ArtNo  Qty Description                    Balance  Time  No"},
        {"line-nr": 4, "line": "----------------------------------------------------------------------------------"},
        {"line-nr": 5, "line": "106    1    188,433  5633    1 HOT CAPPUCCINO                  30,000.00 09:42  563"},
        {"line-nr": 6, "line": "    1    188,433  9900    1 Cash Rp                       -30,000.00 09:43  563"},
        {"line-nr": 7, "line": "##end-of-file"},
    ]
    p10 = _parse_nitehist_rf10(rf10_rows, "2026-12-04", {1: "d'Bistro"})
    assert p10["count"] == 2
    assert p10["unmatched_count"] == 0
    assert p10["items"][0]["room_no"] == "106"
    assert p10["items"][0]["bill_no"] == "188433"
    assert p10["items"][0]["amount"] == 30000.0
    assert p10["items"][1]["amount"] == -30000.0

    # 3. rf=65 Restaurants Turnover Report by department + ketahanan terhadap baris transaksi rusak
    rf65_rows = [
        {"line-nr": 1, "line": "##end-header"},
        {"line-nr": 2, "line": "    1 d'Bistro"},
        {"line-nr": 3, "line": "    2   661 BEBEK CABE IJO          65,000.00     130,000.00   22.8     130,000.00   22.8      130,000.00    7.9      130,000.00    7.9 "},
        {"line-nr": 4, "line": "  999 Corrupt Line 125,000.00 12:30"},
        {"line-nr": 5, "line": "##end-of-file"},
    ]
    p65 = _parse_nitehist_rf65(rf65_rows, {1: "d'Bistro"})
    assert p65["count"] == 1
    assert p65["unmatched_count"] == 1
    assert p65["items"][0]["art_no"] == 661
    assert p65["items"][0]["unit_price"] == 65000.0

    # Baris transaksi rusak yang diawali angka pada rf=10 & rf=50 tidak boleh merusak cur_dept
    rf10_corrupt = [
        {"line-nr": 1, "line": "##end-header"},
        {"line-nr": 2, "line": "1 d'Bistro"},
        {"line-nr": 3, "line": "106 99999 Broken Item 50,000.00 12:30"},
        {"line-nr": 4, "line": "106    1    188,433  5633    1 HOT CAPPUCCINO                  30,000.00 09:42  563"},
        {"line-nr": 5, "line": "##end-of-file"},
    ]
    p10c = _parse_nitehist_rf10(rf10_corrupt, "2026-12-04", {1: "d'Bistro"})
    assert p10c["count"] == 1
    assert p10c["unmatched_count"] == 1
    assert p10c["items"][0]["dept_no"] == 1
    assert p10c["items"][0]["department"] == "d'Bistro"

    rf50_corrupt = [
        {"line-nr": 1, "line": "##end-header"},
        {"line-nr": 2, "line": "0 Front Office"},
        {"line-nr": 3, "line": "105 79540 BAD LINE 100,000.00 14:10"},
        {"line-nr": 4, "line": "105    79,540     2    1 Master/4151              -1,899,728.00 13:19 54"},
        {"line-nr": 5, "line": "##end-of-file"},
    ]
    p50c = _parse_nitehist_rf50(rf50_corrupt, "2026-12-04", {0: "Front Office"})
    assert p50c["count"] == 1
    assert p50c["unmatched_count"] == 1
    assert p50c["items"][0]["dept_no"] == 0
    assert p50c["items"][0]["department"] == "Front Office"

    # Redaksi kolom sandi OpenEdge tambahan & penyamaran email NiteHist AR
    redacted = _redact_sensitive_outputs(
        {
            "t-sys": [
                {
                    "usercode": "s1",
                    "_password": "s2",
                    "_pwd": "s3",
                    "_db-mac-key": "s4",
                    "safe": "ok",
                }
            ]
        }
    )
    row_r = redacted["t-sys"][0]
    for k in ("usercode", "_password", "_pwd", "_db-mac-key"):
        assert row_r[k] == "***REDACTED***"
    assert row_r["safe"] == "ok"
    masked_lines = _mask_nitehist_lines_pii(["AR Contact: tamu.vip@example.com Balance 500,000.00"])
    assert "tamu.vip@example.com" not in masked_lines[0]
    assert "***@***" in masked_lines[0]

    # 4. RCV To GL (Kind 3 Inventory + Kind 9 Fixed Asset + AP Credit Reconciliation)
    headers = [{"jnr": 100, "datum": "2026-11-01", "jtype": 6}]
    lines_by_jnr = {
        100: [
            {
                "fibukonto": "13000101",
                "debit": 865776.0,
                "credit": 0.0,
                "userinit": "26",
                "bemerk": "I261101005 Fresh Milk UHT Full Cream 1L (D); SUKANDA JAYA;&&3;01;54;P261031001;I261101005;",
            },
            {
                "fibukonto": "15200006",
                "debit": 650000.0,
                "credit": 0.0,
                "userinit": "26",
                "bemerk": "FA261101001 - CASH ANYER;&&9;2783;FA261101001;FA261101001;",
            },
            {
                "fibukonto": "21000101",
                "debit": 0.0,
                "credit": 1515776.0,
                "userinit": "26",
                "bemerk": "AP Offset;&&3;01;54;P261031001;I261101005;",
            },
        ]
    }
    inv_map = {
        "fresh milk uht full cream 1l (d)": {
            "art_no": "1100105",
            "description": "Fresh Milk UHT Full Cream 1L (D)",
            "unit": "Pcs",
            "main_group": "FOOD",
            "last_price": 20000.0,
        }
    }
    rcv = _parse_rcv_to_gl_lines(
        headers,
        lines_by_jnr,
        inv_map,
        {54: "PT SUKANDA DJAYA"},
        {"15200006": "Equipment & Machinery"},
    )
    assert rcv["reconciled"] is True
    assert rcv["line_count"] == 2
    assert rcv["matched_inventory"] == 1
    assert rcv["matched_fixed_asset"] == 1
    assert rcv["items"][0]["art_no"] == "1100105"
    assert rcv["items"][0]["supplier_name"] == "PT SUKANDA DJAYA"
    assert rcv["items"][1]["art_no"] == "FA-15200006"
    assert rcv["items"][1]["main_group"] == "FIXED ASSET"


def test_write_risk_read_procedures_hard_blocked_in_python_and_java(tmp_path: Path):
    # Uji dengan kredensial kosong sekalipun: blokir keamanan HARUS terjadi sebelum cek prasyarat kredensial/AppServer!
    cfg = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        env_file=_optional_env_file(),
        vhp_cloud_username="",
        vhp_cloud_password="",
    )
    bootstrap_from_windows_vhp(cfg, force=False)
    conn = connect_db(cfg.db_path)
    try:
        all_blocked = sorted(BLOCKED_WRITE_RISK_READ_PROCEDURES.keys())
        assert len(all_blocked) == 6
        for blocked in all_blocked:
            with pytest.raises(ForbiddenError, match="diblokir keras"):
                call_cloud_readonly_procedure(conn, cfg, procedure=blocked, input_values={})
            with pytest.raises(ForbiddenError, match="diblokir keras"):
                call_cloud_readonly_batch_public(conn, cfg, [{"id": "b1", "procedure": blocked, "inputs": {}}])

            row = conn.execute(
                "SELECT live_execution_allowed, safety_audit_note FROM rea_cloud_procedures WHERE proc_name = ?",
                (blocked,),
            ).fetchone()
            assert row is not None
            assert int(row["live_execution_allowed"]) == 0
            assert "DIBLOKIR KERAS" in row["safety_audit_note"]

        # read-gl-acctbl.p case-type=8 (DELETE gl-acct) wajib diblokir keras lewat inputs, batch, maupun custom_params
        with pytest.raises(ForbiddenError, match="DELETE gl-acct"):
            call_cloud_readonly_procedure(
                conn,
                cfg,
                procedure="read-gl-acctbl.p",
                input_values={"case-type": 8, "frAcctNo": "", "toAcctNo": ""},
            )
        with pytest.raises(ForbiddenError, match="DELETE gl-acct"):
            call_cloud_readonly_batch_public(
                conn,
                cfg,
                [{"id": "gl_del", "procedure": "read-gl-acctbl.p", "inputs": {"case-type": 8}}],
            )
        with pytest.raises(ForbiddenError, match="DELETE gl-acct"):
            call_cloud_readonly_procedure(
                conn,
                cfg,
                procedure="read-gl-acctbl.p",
                custom_params=[{"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 8}],
            )

        # Validasi ketat custom_params: elemen non-dict -> ValidationError, INPUT TEMP-TABLE -> ForbiddenError
        with pytest.raises(ValidationError, match="objek JSON"):
            call_cloud_readonly_procedure(
                conn,
                cfg,
                procedure="read-todaybl.p",
                custom_params=["not-a-dict"],  # type: ignore[list-item]
            )
        with pytest.raises(ForbiddenError, match="OUTPUT TEMP-TABLE"):
            call_cloud_readonly_procedure(
                conn,
                cfg,
                procedure="read-todaybl.p",
                custom_params=[{"name": "t-in", "mode": "INPUT", "type": "TEMP-TABLE", "columns": []}],
            )

        # Java DirectRunner juga menolak seluruh 6 prosedur + read-gl-acctbl.p case-type=8 sebelum membuka koneksi AppServer
        if cfg.cloud_o4glrt_jar.is_file():
            for blocked in all_blocked:
                res = run_java_bridge(
                    cfg,
                    {
                        "action": "call-read",
                        "appserver_url": cfg.cloud_appserver_url,
                        "procedure": blocked,
                        "params": [],
                    },
                )
                assert res["ok"] is False
                assert res["error_code"] == "FORBIDDEN_PROCEDURE"

            gl_res = run_java_bridge(
                cfg,
                {
                    "action": "call-read",
                    "appserver_url": cfg.cloud_appserver_url,
                    "procedure": "read-gl-acctbl.p",
                    "params": [{"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 8}],
                },
            )
            assert gl_res["ok"] is False
            assert gl_res["error_code"] == "FORBIDDEN_PROCEDURE"

            gl_batch = run_java_bridge(
                cfg,
                {
                    "action": "batch-read",
                    "appserver_url": cfg.cloud_appserver_url,
                    "calls": [
                        {
                            "id": "b_gl_del",
                            "procedure": "read-gl-acctbl.p",
                            "params": [{"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 8}],
                        }
                    ],
                },
            )
            assert gl_batch["ok"] is False
            assert gl_batch["error_code"] == "FORBIDDEN_PROCEDURE"
    finally:
        conn.close()


def test_portable_rea_catalog_snapshot_bootstraps_standalone_without_vhp_source(tmp_path: Path):
    # 1. Bangun DB dari sumber asli (atau snapshot portabel) lalu ekspor snapshot katalog portabel (0 PII, 0 ekspor lokal)
    src_data = tmp_path / "src_data"
    src_cfg = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=src_data)
    bootstrap_from_windows_vhp(src_cfg, force=False)
    conn = connect_db(src_cfg.db_path)
    try:
        snap_path = tmp_path / "standalone_data" / DEFAULT_SNAPSHOT_FILENAME
        meta = export_rea_catalog_snapshot(conn, snap_path)
    finally:
        conn.close()

    assert meta["counts"]["rea_user_tables"] == 354
    assert meta["counts"]["rea_cloud_procedures"] == 139
    assert meta["counts"]["live_allowed_procedures"] == 133
    assert meta["counts"]["blocked_write_risk_procedures"] == 6
    assert meta["counts"]["rea_module_edges"] == 8230
    snap_raw = snap_path.read_text(encoding="utf-8").lower()
    for bad in ("output file.txt", "vhpprint.txt", "drr-shy.xls", "vhp.xls"):
        assert bad not in snap_raw

    # 2. Bootstrap di folder kosong tanpa localDB/vhp.d1 maupun vhplib/ -> sukses penuh dari snapshot portabel!
    empty_src = tmp_path / "no_windows_vhp"
    empty_src.mkdir()
    standalone_cfg = load_settings(vhp_source_dir=empty_src, data_dir=tmp_path / "standalone_data")
    summary = bootstrap_from_windows_vhp(standalone_cfg, force=False)
    assert summary["counts"]["rea_tables"] == 354
    assert summary["counts"]["rea_cloud_procedures"] == 139
    assert summary["counts"]["pos_transactions"] == 0
    assert summary["counts"]["inv_receivings"] == 0
    s_conn = connect_db(standalone_cfg.db_path)
    try:
        assert s_conn.execute("SELECT COUNT(*) FROM rea_module_edges").fetchone()[0] == 8230
        assert (
            s_conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures WHERE live_execution_allowed = 0").fetchone()[0]
            == 6
        )
    finally:
        s_conn.close()


def test_headless_mode_disables_web_ui_while_serving_api_and_mcp_http(tmp_path: Path):
    secret = secrets.token_hex(16)
    cfg = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "headless_data",
        vhp_headless_mode=True,
        vhp_mcp_enabled=True,
        vhp_access_mode="api_key",
        vhp_auth_required=True,
        vhp_api_key=secret,
    )
    app = create_app(settings=cfg, auto_bootstrap=True)

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8090") as client:
            # UI web HTML & static tidak dipasang di mode headless
            assert (await client.get("/")).status_code == 404
            assert (await client.get("/static/app.js")).status_code == 404

            # Health tetap publik dan melaporkan headless_mode=true & mcp_enabled=true
            h = (await client.get("/health")).json()
            assert h["headless_mode"] is True
            assert h["mcp_enabled"] is True

            # /mcp wajib terproteksi 401 saat VHP_AUTH_REQUIRED=true
            assert (await client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})).status_code == 401

            auth_hdr = {"Authorization": f"Bearer {secret}"}
            # Discovery GET /mcp
            disc = await client.get("/mcp", headers=auth_hdr)
            assert disc.status_code == 200
            assert disc.json()["tools_count"] == len(MCP_TOOLS)
            assert disc.headers.get("mcp-method") == "discovery"

            # initialize
            init_r = await client.post(
                "/mcp",
                headers=auth_hdr,
                json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
            )
            assert init_r.status_code == 200
            assert init_r.headers.get("mcp-method") == "initialize"
            assert init_r.json()["result"]["serverInfo"]["name"] == "vhp-cloud-readonly-mcp"

            # notification (tanpa field "id") untuk metode apa pun wajib mengembalikan 202 tanpa body (JSON-RPC 2.0 §4.1)
            for notif_method in ("notifications/initialized", "ping", "tools/list", "resources/list", "prompts/list", "unknown/method"):
                notif_r = await client.post(
                    "/mcp",
                    headers=auth_hdr,
                    json={"jsonrpc": "2.0", "method": notif_method},
                )
                assert notif_r.status_code == 202, f"Notifikasi {notif_method} harus 202, bukan {notif_r.status_code}"
                assert notif_r.content == b""

            # tools/list & resources/list & prompts/list
            tl = (await client.post("/mcp", headers=auth_hdr, json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"})).json()
            assert len(tl["result"]["tools"]) == len(MCP_TOOLS) == 16

            rl = (await client.post("/mcp", headers=auth_hdr, json={"jsonrpc": "2.0", "id": 3, "method": "resources/list"})).json()
            assert len(rl["result"]["resources"]) == len(MCP_RESOURCES) == 4

            rr = await client.post(
                "/mcp",
                headers=auth_hdr,
                json={"jsonrpc": "2.0", "id": 4, "method": "resources/read", "params": {"uri": "vhp://catalog/access-policy"}},
            )
            assert rr.status_code == 200
            assert rr.headers.get("mcp-name") == "vhp://catalog/access-policy"
            policy = json.loads(rr.json()["result"]["contents"][0]["text"])
            assert policy["local_export_files_used"] is False
            assert len(policy["blocked_write_risk_procedures"]) == 6
            assert "read-checklistbl.p" in policy["blocked_write_risk_procedures"]
            assert "read-akt-custbl.p" in policy["blocked_write_risk_procedures"]
            assert policy["case_type_restricted_procedures"]["read-gl-acctbl.p"]["allowed_case_types"] == [1, 2, 3, 4, 5, 6, 7]

            # Paginasi offset pada vhp_inspect_schema bekerja nyata
            s_p1 = (
                await client.post(
                    "/mcp",
                    headers=auth_hdr,
                    json={"jsonrpc": "2.0", "id": 41, "method": "tools/call", "params": {"name": "vhp_inspect_schema", "arguments": {"limit": 5, "offset": 0}}},
                )
            ).json()["result"]["structuredContent"]
            s_p2 = (
                await client.post(
                    "/mcp",
                    headers=auth_hdr,
                    json={"jsonrpc": "2.0", "id": 42, "method": "tools/call", "params": {"name": "vhp_inspect_schema", "arguments": {"limit": 5, "offset": 5}}},
                )
            ).json()["result"]["structuredContent"]
            assert [t["table_name"] for t in s_p1["items"]] != [t["table_name"] for t in s_p2["items"]]

            pl = (await client.post("/mcp", headers=auth_hdr, json={"jsonrpc": "2.0", "id": 5, "method": "prompts/list"})).json()
            assert len(pl["result"]["prompts"]) == 2
            pg = (
                await client.post(
                    "/mcp",
                    headers=auth_hdr,
                    json={"jsonrpc": "2.0", "id": 6, "method": "prompts/get", "params": {"name": "vhp_explore_cloud_procedure", "arguments": {"topic": "gl-journal"}}},
                )
            ).json()
            assert "gl-journal" in pg["result"]["messages"][0]["content"]["text"]

            # tools/call katalog & skema
            call_c = await client.post(
                "/mcp",
                headers=auth_hdr,
                json={
                    "jsonrpc": "2.0",
                    "id": 7,
                    "method": "tools/call",
                    "params": {"name": "vhp_get_procedure_contract", "arguments": {"procedure": "read-gl-journal1bl.p"}},
                },
            )
            assert call_c.status_code == 200
            assert call_c.headers.get("mcp-method") == "tools/call"
            assert call_c.headers.get("mcp-name") == "vhp_get_procedure_contract"
            sc = call_c.json()["result"]["structuredContent"]
            assert sc["proc_name"] == "read-gl-journal1bl.p"
            assert sc["live_execution_allowed"] is True
            assert len(sc["params_spec"]) >= 4

            # Prosedur berisiko tulis & read-gl-acctbl.p case-type=8 ditolak tegas melalui MCP tools/call
            for bad_proc, bad_inputs in (
                ("read-checklistbl.p", {}),
                ("read-akt-custbl.p", {"case-type": 2}),
                ("read-gl-acctbl.p", {"case-type": 8}),
            ):
                call_blk = (
                    await client.post(
                        "/mcp",
                        headers=auth_hdr,
                        json={
                            "jsonrpc": "2.0",
                            "id": 8,
                            "method": "tools/call",
                            "params": {"name": "vhp_call_cloud_procedure", "arguments": {"procedure": bad_proc, "inputs": bad_inputs}},
                        },
                    )
                ).json()
                assert call_blk["result"]["isError"] is True
                assert call_blk["result"]["structuredContent"]["code"] == "ForbiddenError"

            # JSON-RPC error codes: -32700 parse error, -32601 unknown method, -32602 invalid params
            bad_json = await client.post("/mcp", headers={**auth_hdr, "Content-Type": "application/json"}, content=b"{bad")
            assert bad_json.status_code == 400
            assert bad_json.json()["error"]["code"] == -32700

            unk_m = (await client.post("/mcp", headers=auth_hdr, json={"jsonrpc": "2.0", "id": 9, "method": "nope/method"})).json()
            assert unk_m["error"]["code"] == -32601

            bad_arg = (
                await client.post(
                    "/mcp",
                    headers=auth_hdr,
                    json={"jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": {"name": "vhp_cloud_status", "arguments": {"unknown_key": 1}}},
                )
            ).json()
            assert bad_arg["error"]["code"] == -32602

    asyncio.run(_run())


def test_mcp_stdio_subprocess_roundtrip_newline_and_content_length(tmp_path: Path):
    env = dict(os.environ)
    env["PYTHONPATH"] = str(PACKAGE_ROOT)
    env["VHP_LINUX_DATA_DIR"] = str(tmp_path / "stdio_data")
    env["VHP_LINUX_DB_PATH"] = str(tmp_path / "stdio_data" / "vhp_linux.db")
    env["VHP_SOURCE_DIR"] = str(WORKSPACE_ROOT)

    # 1. Newline-delimited JSON-RPC (standar MCP modern)
    reqs = "\n".join(
        [
            json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}),
            json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": {"name": "vhp_list_cloud_procedures", "arguments": {"search": "gl-acct"}},
                }
            ),
        ]
    ) + "\n"
    proc = subprocess.run(
        [sys.executable, "-m", "vhp_linux.cli", "mcp"],
        input=reqs,
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
        check=False,
    )
    assert proc.returncode == 0, f"stderr: {proc.stderr}"
    lines = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
    assert len(lines) == 3  # notification tidak menghasilkan respons
    assert lines[0]["id"] == 1
    assert lines[0]["result"]["serverInfo"]["name"] == "vhp-cloud-readonly-mcp"
    assert len(lines[1]["result"]["tools"]) == 16
    assert any(p["proc_name"] == "read-gl-acctbl.p" for p in lines[2]["result"]["structuredContent"]["items"])

    # 2. Content-Length framed JSON-RPC (termasuk saat Content-Type muncul sebelum Content-Length)
    body = json.dumps({"jsonrpc": "2.0", "id": 42, "method": "ping"}).encode("utf-8")
    framed = (
        b"Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n"
        + f"Content-Length: {len(body)}\r\n\r\n".encode("ascii")
        + body
    )
    proc2 = subprocess.run(
        [sys.executable, "-m", "vhp_linux.cli", "mcp"],
        input=framed,
        capture_output=True,
        env=env,
        timeout=30,
        check=False,
    )
    assert proc2.returncode == 0
    assert b"Content-Length:" in proc2.stdout
    assert b'"id": 42' in proc2.stdout or b'"id":42' in proc2.stdout

    # Content-Length negatif/berlebih mengembalikan -32700 Parse error tanpa hang
    bad_framed = b"Content-Length: 999999999\r\n\r\n"
    proc3 = subprocess.run(
        [sys.executable, "-m", "vhp_linux.cli", "mcp"],
        input=bad_framed,
        capture_output=True,
        env=env,
        timeout=30,
        check=False,
    )
    assert proc3.returncode == 0
    assert b"-32700" in proc3.stdout


def test_live_cloud_mcp_and_http_streams_end_to_end(tmp_path: Path):
    cfg = load_settings(env_file=_optional_env_file(), data_dir=tmp_path / "live_stream_data")
    if not (cfg.cloud_o4glrt_jar.is_file() and cfg.cloud_credentials_configured):
        pytest.skip("Runtime OpenEdge atau kredensial .env belum tersedia")

    app = create_app(settings=cfg, auto_bootstrap=True)

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8090", timeout=60.0) as client:
            # 1. Access matrix dengan probe live lintas 8 domain (termasuk GL COA, GL Journals, AR Debitor)
            mat = (await client.get("/api/v1/cloud/access-matrix?probe_live=true")).json()["data"]
            assert mat["catalog_summary"]["total_read_procedures"] == 139
            assert mat["catalog_summary"]["live_execution_allowed"] == 133
            assert mat["catalog_summary"]["blocked_write_risk"] == 6
            assert len(mat["live_domain_probes"]) == 8
            assert all(p["accessible_readonly"] is True for p in mat["live_domain_probes"])
            assert "usercode" not in json.dumps(mat)

            # 2. Stream FO Turnover (DRR), POS Journal (2 hari), FO Journal (2 hari), Receiving GL, Occupancy, Finance GL/AR
            ft = (await client.get("/api/v1/cloud/stream/fo-turnover")).json()["data"]
            assert ft["source"] == "VHP Cloud ReadOnly"
            assert ft["grand_total_turnover"]["day_gross"] > 0

            pos = (await client.get("/api/v1/cloud/stream/pos-journal?date_from=2026-12-03&date_to=2026-12-04")).json()["data"]
            assert pos["summary"]["total_rows"] > 100
            assert pos["summary"]["unmatched_lines"] == 0

            foj = (await client.get("/api/v1/cloud/stream/fo-journal?date_from=2026-12-04&date_to=2026-12-04")).json()["data"]
            assert foj["summary"]["total_rows"] > 20
            assert foj["summary"]["unmatched_lines"] == 0

            rcv = (await client.get("/api/v1/cloud/stream/receiving?date_from=2026-11-01&date_to=2026-11-30")).json()["data"]
            assert rcv["summary"]["reconciled"] is True
            assert rcv["summary"]["line_count"] > 500
            assert rcv["summary"]["total_debit"] == rcv["summary"]["total_credit"]

            occ = (await client.get("/api/v1/cloud/stream/occupancy?mask_pii=true")).json()["data"]
            assert occ["pii_masked"] is True
            assert occ["summary"]["total_rooms_registered"] == 80

            fin = (await client.get("/api/v1/cloud/stream/finance?journal_limit=20")).json()["data"]
            assert fin["pii_masked"] is True
            assert fin["summary"]["gl_main_groups_count"] >= 50
            assert fin["summary"]["gl_fstype_count"] >= 5
            assert fin["summary"]["gl_journal_headers_total"] > 100
            assert fin["summary"]["ar_group_balance_lines"] > 0

            # 3. MCP tools/call live terhadap vhp_stream_night_audit_report(rf=85)
            mcp_na = (
                await client.post(
                    "/mcp",
                    json={
                        "jsonrpc": "2.0",
                        "id": 100,
                        "method": "tools/call",
                        "params": {"name": "vhp_stream_night_audit_report", "arguments": {"rf": 85}},
                    },
                )
            ).json()
            assert mcp_na["result"]["isError"] is False
            assert mcp_na["result"]["structuredContent"]["line_count"] > 20

    asyncio.run(_run())
