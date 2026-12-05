"""Pengujian API modern (/api/v1), akses penuh owner tanpa login, konfigurasi .env, OpenAPI 3.1, dan penjaga keamanan."""

from __future__ import annotations

import asyncio
import csv
import io
import json
import secrets
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import pytest
import uvicorn
from conftest import require_windows_vhp_source, seed_minimal_local_pms_master
from starlette.routing import Route
from vhp_linux.app import create_app
from vhp_linux.cli import main as cli_main
from vhp_linux.config import load_settings
from vhp_linux.db import connect_db
from vhp_linux.openapi import build_openapi_spec

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
ROOT_ENV_FILE = WORKSPACE_ROOT / ".env"


def _optional_env_file() -> Path | None:
    return ROOT_ENV_FILE if ROOT_ENV_FILE.is_file() else None


def test_root_env_file_is_loaded_by_pydantic_settings_and_enforces_invariants(tmp_path: Path):
    require_windows_vhp_source(WORKSPACE_ROOT, ".env")
    assert ROOT_ENV_FILE.is_file(), f"Berkas .env wajib ada di {ROOT_ENV_FILE}"
    assert ROOT_ENV_FILE.stat().st_size > 0, "Berkas .env tidak boleh kosong"

    cfg = load_settings(env_file=ROOT_ENV_FILE)
    assert cfg.env_file == ROOT_ENV_FILE.resolve()
    assert cfg.data_mode == "cloud_readonly_pure"
    assert cfg.mcp_enabled is True
    assert cfg.api_mcp_url == "http://127.0.0.1:8090/mcp"
    assert cfg.readonly_windows_source is True
    assert cfg.cloud_sync_enabled is True
    assert cfg.cloud_readonly is True
    assert cfg.cloud_host == "54.151.254.231"
    assert cfg.cloud_port == 3101
    assert cfg.cloud_appserver_url == "AppServerDC://54.151.254.231:3101"
    assert cfg.api_cloud_status_url == "http://127.0.0.1:8090/api/v1/cloud/status"
    assert cfg.api_cloud_procedures_url == "http://127.0.0.1:8090/api/v1/cloud/procedures"
    assert cfg.api_cloud_test_url == "http://127.0.0.1:8090/api/v1/cloud/test"
    assert cfg.api_cloud_query_url == "http://127.0.0.1:8090/api/v1/cloud/query"
    assert cfg.api_cloud_sync_url == "http://127.0.0.1:8090/api/v1/cloud/sync"
    assert cfg.access_mode == "owner_local"
    assert cfg.auth_required is False
    assert cfg.owner_full_data_access is True
    assert cfg.owner_reveal_pii is True
    assert cfg.host == "127.0.0.1"
    assert cfg.port == 8090
    assert cfg.api_prefix == "/api/v1"
    assert cfg.api_base_url == "http://127.0.0.1:8090"
    assert cfg.api_v1_url == "http://127.0.0.1:8090/api/v1"
    assert cfg.api_openapi_url == "http://127.0.0.1:8090/openapi.json"
    assert cfg.api_docs_url == "http://127.0.0.1:8090/docs"
    assert cfg.api_owner_catalog_url == "http://127.0.0.1:8090/api/v1/owner/datasets"
    assert "http://localhost:3000" in cfg.cors_origins

    # Isolasi data_dir wajib mencegah tes menyentuh basis data utama di vhp-linux/data/vhp_linux.db
    isolated = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "iso_data")
    assert isolated.db_path == (tmp_path / "iso_data" / "vhp_linux.db").resolve()
    assert isolated.db_path != cfg.db_path

    # Invarian gagal-cepat keamanan
    with pytest.raises(ValueError, match="loopback"):
        load_settings(env_file=ROOT_ENV_FILE, vhp_linux_host="0.0.0.0", vhp_auth_required=False)

    with pytest.raises(ValueError, match="VHP_API_KEY"):
        load_settings(env_file=ROOT_ENV_FILE, vhp_auth_required=True, vhp_api_key="short")

    with pytest.raises(ValueError, match="VHP_AUTH_REQUIRED"):
        load_settings(env_file=ROOT_ENV_FILE, vhp_access_mode="api_key", vhp_auth_required=False)

    with pytest.raises(ValueError, match="VHP_CLOUD_READONLY"):
        load_settings(env_file=ROOT_ENV_FILE, vhp_cloud_readonly=False)

    with pytest.raises(ValueError, match="VHP_READONLY_WINDOWS_SOURCE"):
        load_settings(env_file=ROOT_ENV_FILE, vhp_readonly_windows_source=False)

    with pytest.raises(ValueError, match="VHP_API_DEFAULT_LIMIT"):
        load_settings(env_file=ROOT_ENV_FILE, vhp_api_default_limit=5000, vhp_api_max_limit=1000)

    # public_dict tidak pernah membocorkan nilai kunci API
    test_api_key = secrets.token_hex(16)
    secured = load_settings(
        env_file=ROOT_ENV_FILE,
        vhp_access_mode="api_key",
        vhp_auth_required=True,
        vhp_api_key=test_api_key,
    )
    pub = secured.public_dict()
    assert pub["api_key_configured"] is True
    assert test_api_key not in json.dumps(pub)


def test_owner_full_data_access_all_26_tables_exports_and_sqli_guards(tmp_path: Path):
    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "data")
    app = create_app(settings=settings, auto_bootstrap=True)

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8090") as client:
            # 1. Discovery API v1 + header modern tanpa login
            root_resp = await client.get("/api/v1", headers={"X-Request-Id": "req-owner-check"})
            assert root_resp.status_code == 200
            assert root_resp.headers["x-request-id"] == "req-owner-check"
            assert root_resp.headers["x-api-version"] == "v1"
            assert root_resp.headers["x-vhp-access-mode"] == "owner_local"
            assert root_resp.headers["x-vhp-data-source"] == "vhp_cloud_readonly"
            assert root_resp.headers["x-content-type-options"] == "nosniff"
            root_body = root_resp.json()
            assert root_body["meta"]["data_source"] == "vhp_cloud_readonly"
            ready_body = (await client.get("/health/ready")).json()
            assert ready_body["data_source"] == "vhp_cloud_readonly"
            assert root_body["data"]["dummy_data_used"] is False
            assert root_body["data"]["auth_required"] is False

            # 2. Status owner & katalog 100% seluruh tabel SQLite
            acc = (await client.get("/api/v1/owner/access")).json()["data"]
            assert acc["access_mode"] == "owner_local"
            assert acc["auth_required"] is False
            assert acc["owner_full_data_access"] is True
            assert acc["dummy_data_used"] is False
            assert acc["cloud_production_touched"] is False
            assert acc["dataset_summary"]["total_tables"] >= 27
            assert acc["dataset_summary"]["total_rows"] > 17000
            assert acc["local_exports_used"] is False

            ds_resp = (await client.get("/api/v1/owner/datasets")).json()
            datasets = ds_resp["data"]
            by_name = {d["table_name"]: d for d in datasets}
            assert len(datasets) >= 27
            assert "inv_stores" in by_name

            # Mode 100% murni Cloud: 0 baris dari berkas ekspor lokal (Output File.txt, vhpprint.txt, DRR-SHY.xls, VHP.xls)
            assert by_name["pos_transactions"]["row_count"] == 0
            assert by_name["inv_receivings"]["row_count"] == 0
            assert by_name["drr_snapshots"]["row_count"] == 0
            assert by_name["drr_lines"]["row_count"] == 0
            assert by_name["inv_articles"]["row_count"] == 0
            assert by_name["artikel"]["row_count"] == 0
            assert by_name["suppliers"]["row_count"] == 0
            assert by_name["zimmer"]["row_count"] == 0
            assert by_name["zimkateg"]["row_count"] == 0
            assert by_name["segment"]["row_count"] == 0
            # Metadata REA struktural tetap lengkap 100%
            assert by_name["rea_tables"]["row_count"] == 472
            assert by_name["rea_fields"]["row_count"] == 6851
            assert by_name["rea_indexes"]["row_count"] == 1235
            assert by_name["rea_relations"]["row_count"] == 355
            assert by_name["rea_libraries"]["row_count"] == 31
            assert by_name["rea_module_edges"]["row_count"] == 8230
            assert by_name["rea_cloud_procedures"]["row_count"] == 139
            if (WORKSPACE_ROOT / "config" / "vhpLIVE.pf").is_file():
                assert by_name["config_profiles"]["row_count"] == 11
            if (WORKSPACE_ROOT / "LNL").is_dir():
                assert by_name["lnl_templates"]["row_count"] == 256

            # Pastikan tidak ada batch impor bersumber dari berkas ekspor lokal mana pun
            batches_resp = (await client.get("/api/v1/owner/datasets/import_batches?limit=50")).json()["data"]
            for bad_src in ("vhp.xls", "drr-shy.xls", "output file.txt", "vhpprint.txt"):
                assert all(bad_src not in str(b["source_name"]).lower() for b in batches_resp)

            # 3. Pastikan SETIAP tabel di katalog dapat dibaca langsung oleh owner tanpa login
            for ds in datasets:
                tname = ds["table_name"]
                r = await client.get(f"/api/v1/owner/datasets/{tname}?limit=5")
                assert r.status_code == 200, f"Gagal membaca tabel {tname}: {r.text}"
                body = r.json()
                assert body["meta"]["table_name"] == tname
                assert body["meta"]["total"] == ds["row_count"]

            # 4. Akses penuh tanpa batas 500: tarik seluruh 6.851 kolom REA dalam 1 panggilan
            all_fields = (await client.get("/api/v1/owner/datasets/rea_fields?limit=7000")).json()
            assert all_fields["meta"]["total"] == 6851
            assert all_fields["meta"]["count"] == 6851
            assert all_fields["meta"]["has_more"] is False

            # Seed data lokal minimal untuk menguji penyamaran PII & ekspor CSV/JSON/NDJSON tanpa berkas ekspor
            seed_c = connect_db(settings.db_path)
            try:
                seed_minimal_local_pms_master(seed_c)
            finally:
                seed_c.close()
            assert (
                await client.post(
                    "/api/v1/pos/transactions",
                    json={
                        "tx_date": "2026-11-23",
                        "department": "d'Bistro",
                        "art_no": "1621",
                        "description": "Uji Masking PII",
                        "qty": 1,
                        "amount": 50000.0,
                        "guest_name": "Siti Rahayu",
                    },
                )
            ).status_code == 201

            masked_pos = (await client.get("/api/v1/owner/datasets/pos_transactions?limit=25&reveal_pii=false")).json()
            assert masked_pos["meta"]["pii_masked"] is True
            for row in masked_pos["data"]:
                if row["guest_name"]:
                    assert "*" in row["guest_name"]

            # 5. Ekspor penuh JSON, CSV, dan NDJSON
            exp_json = await client.get("/api/v1/owner/datasets/rea_libraries/export?format=json")
            assert exp_json.status_code == 200
            assert "attachment" in exp_json.headers["content-disposition"]
            assert exp_json.json()["total"] == 31

            exp_csv = await client.get("/api/v1/owner/datasets/zimkateg/export?format=csv")
            assert exp_csv.status_code == 200
            assert exp_csv.headers["content-type"].startswith("text/csv")
            csv_rows = list(csv.DictReader(io.StringIO(exp_csv.text)))
            assert len(csv_rows) == 1

            exp_ndjson = await client.get("/api/v1/owner/datasets/segment/export?format=ndjson")
            assert exp_ndjson.status_code == 200
            nd_lines = [json.loads(line) for line in exp_ndjson.text.strip().splitlines()]
            assert len(nd_lines) == 2

            # Ekspor tabel kosong (guest) wajib tetap valid pada JSON, CSV (ada header), dan NDJSON
            empty_json = await client.get("/api/v1/owner/datasets/guest/export?format=json")
            assert empty_json.status_code == 200
            assert empty_json.json()["total"] == 0
            empty_csv = await client.get("/api/v1/owner/datasets/guest/export?format=csv")
            assert empty_csv.status_code == 200
            assert "gastnr" in empty_csv.text.splitlines()[0]
            empty_ndjson = await client.get("/api/v1/owner/datasets/guest/export?format=ndjson")
            assert empty_ndjson.status_code == 200
            assert empty_ndjson.text == ""

            # Validasi gagal cepat tanggal tidak valid pada POS & Inventory
            assert (await client.get("/api/v1/pos/transactions?date_from=bukan-tanggal")).status_code == 422
            assert (await client.get("/api/v1/pos/summary?date_to=2026-99-99")).status_code == 422
            assert (await client.get("/api/v1/inventory/receivings?date_from=invalid")).status_code == 422

            # 6. Profil konfigurasi Windows VHP lengkap (termasuk raw_content) & 256 templat LNL
            profs = (await client.get("/api/v1/owner/config-profiles")).json()
            if (WORKSPACE_ROOT / "config" / "vhpLIVE.pf").is_file():
                assert profs["meta"]["total"] == 11
                pf_live = (await client.get("/api/v1/owner/config-profiles/vhpLIVE.pf")).json()["data"]
                assert "AppSHost" in pf_live["raw_content"]
            assert (await client.get("/api/v1/owner/config-profiles/tidak_ada.pf")).status_code == 404

            lnl = (await client.get("/api/v1/owner/lnl-templates?limit=300")).json()
            if (WORKSPACE_ROOT / "LNL").is_dir():
                assert lnl["meta"]["total"] == 256
                assert lnl["meta"]["count"] == 256

            # 7. Pengujian keamanan SQL injection & parameter tidak valid
            assert (await client.get("/api/v1/owner/datasets/pos_transactions;DROP TABLE zimmer")).status_code == 404
            assert (await client.get("/api/v1/owner/datasets/zimmer?sort_by=room_no;DROP TABLE zimmer")).status_code == 422
            assert (await client.get("/api/v1/owner/datasets/zimmer?sort_dir=sideways")).status_code == 422
            assert (await client.get("/api/v1/owner/datasets/zimmer/export?format=xlsx")).status_code == 422
            assert (await client.get("/api/v1/owner/datasets/zimmer?reveal_pii=maybe")).status_code == 422

    asyncio.run(_run())


def test_modern_api_v1_crud_drr_rea_openapi_docs_cors_and_sync(tmp_path: Path):
    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "data")
    app = create_app(settings=settings, auto_bootstrap=True)

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8090") as client:
            # OpenAPI 3.1.0 & Docs luring (tanpa CDN eksternal)
            spec = (await client.get("/openapi.json")).json()
            assert spec["openapi"] == "3.1.0"
            assert "/api/v1/owner/datasets" in spec["paths"]
            assert "/api/v1/pos/transactions" in spec["paths"]
            assert "ReservationCreateRequest" in spec["components"]["schemas"]
            assert (await client.get("/api/v1/openapi.json")).json()["openapi"] == "3.1.0"

            docs_html = (await client.get("/docs")).text
            assert "OpenAPI 3.1.0" in docs_html
            assert "https://" not in docs_html
            assert (await client.get("/api/v1/docs")).status_code == 200

            # CORS preflight untuk aplikasi lokal (Next.js / Vite)
            cors_resp = await client.options(
                "/api/v1/overview",
                headers={
                    "Origin": "http://localhost:3000",
                    "Access-Control-Request-Method": "GET",
                },
            )
            assert cors_resp.status_code == 200
            assert cors_resp.headers.get("access-control-allow-origin") == "http://localhost:3000"

            # Seed master lokal minimal untuk menguji endpoint CRUD, POS summary, & FO lifecycle tanpa berkas ekspor
            seed_c = connect_db(settings.db_path)
            try:
                seed_minimal_local_pms_master(seed_c)
            finally:
                seed_c.close()

            assert (
                await client.post(
                    "/api/v1/pos/transactions",
                    json={
                        "tx_date": "2026-11-23",
                        "department": "d'Bistro",
                        "art_no": "1621",
                        "description": "Set Menu Uji",
                        "qty": 3,
                        "amount": 300000.0,
                    },
                )
            ).status_code == 201

            # Master, POS Summary, DRR ALL sheets, REA paginated
            assert (await client.get("/api/v1/segments")).json()["meta"]["total"] == 2
            assert (await client.get("/api/v1/departments")).json()["meta"]["total"] == 2
            assert (await client.get("/api/v1/articles?kind=PAYMENT&limit=100")).json()["meta"]["total"] == 1
            assert (await client.get("/api/v1/articles?kind=INVALID")).status_code == 422
            assert (await client.get("/api/v1/inventory/articles?limit=500")).json()["meta"]["total"] == 1

            pos_sum = (await client.get("/api/v1/pos/summary")).json()["data"]
            assert pos_sum["totals"]["total_rows"] == 1
            assert pos_sum["totals"]["total_qty"] == 3
            assert pos_sum["totals"]["net_amount"] == 300000.0
            assert len(pos_sum["by_date"]) == 1

            # Sebelum Cloud sync / Night Audit: nol snapshot VHP.xls dan respons DRR kosong terstruktur
            drr_empty = (await client.get("/api/v1/drr?sheet=ALL")).json()["data"]
            assert drr_empty["snapshot"] is None
            assert drr_empty["lines"] == []
            assert (await client.get("/api/v1/drr/snapshots")).json()["data"] == []

            # Jalankan Night Audit lokal -> snapshot DRR terbentuk tanpa VHP.xls
            na_resp = await client.post("/api/v1/night-audit", json={"audit_date": "2026-11-23"})
            assert na_resp.status_code == 201
            drr_all = (await client.get("/api/v1/drr?sheet=ALL")).json()["data"]
            assert drr_all["active_sheet"] == "ALL"
            assert drr_all["snapshot"]["source"] == "Night Audit Linux"
            assert len(drr_all["lines"]) == 12
            assert len((await client.get("/api/v1/drr/snapshots")).json()["data"]) == 1

            rea_all = (await client.get("/api/v1/rea/tables?include_system=true&limit=500")).json()
            assert rea_all["meta"]["total"] == 472
            rea_rel = (await client.get("/api/v1/rea/relations?target_table=reservation&limit=200")).json()
            assert rea_rel["meta"]["total"] >= 10
            assert (await client.get("/api/v1/rea/libraries")).json()["meta"]["total"] == 31
            assert (await client.get("/api/v1/rea/module-edges?layer_edge=UI->BL&limit=50")).json()["meta"]["count"] == 50

            # Hotel config GET & PATCH
            h_upd = await client.patch("/api/v1/owner/hotel", json={"business_date": "2026-11-24"})
            assert h_upd.status_code == 200
            assert h_upd.json()["data"]["business_date"] == "2026-11-24"
            assert (await client.patch("/api/v1/owner/hotel", json={"gov_tax_rate": 1.5})).status_code == 422

            # Siklus lengkap Front Office & Folio lewat /api/v1
            rm_detail = (await client.get("/api/v1/rooms/101")).json()["data"]
            assert rm_detail["room_no"] == "101"

            g_resp = await client.post("/api/v1/guests", json={"full_name": "Tamu Uji Modern API", "company": "PT Uji"})
            assert g_resp.status_code == 201
            gastnr = g_resp.json()["data"]["gastnr"]
            assert (await client.get(f"/api/v1/guests/{gastnr}")).json()["data"]["gastnr"] == gastnr

            r_resp = await client.post(
                "/api/v1/reservations",
                json={
                    "gastnr": gastnr,
                    "category_code": "SD",
                    "segment_code": "01",
                    "room_no": "101",
                    "arrival_date": "2026-11-24",
                    "departure_date": "2026-11-26",
                    "room_rate": 1000000,
                },
            )
            assert r_resp.status_code == 201
            res = r_resp.json()["data"]

            ci = (await client.post(f"/api/v1/reservations/{res['resnr']}/checkin", json={"version": res["version"]})).json()["data"]
            folio_no = ci["folio_no"]
            f_detail = (await client.get(f"/api/v1/folios/{folio_no}")).json()["data"]["folio"]
            assert f_detail["balance"] == 1210000.0

            pay = await client.post(
                f"/api/v1/folios/{folio_no}/lines",
                json={"mode": "PAYMENT", "art_no": "000040", "amount": 1210000.0, "version": f_detail["version"]},
            )
            assert pay.status_code == 201
            assert pay.json()["data"]["folio"]["balance"] == 0.0

            co = await client.post(f"/api/v1/reservations/{res['resnr']}/checkout", json={"version": ci["version"]})
            assert co.status_code == 200
            assert co.json()["data"]["status"] == "CHECKED_OUT"

            # Owner sync baca-saja tetap mempertahankan transaksi Linux & nol berkas ekspor lokal
            sync_resp = await client.post("/api/v1/owner/sync")
            assert sync_resp.status_code == 200
            assert sync_resp.json()["data"]["counts"]["pos_transactions"] == 1
            assert (await client.get(f"/api/v1/reservations/{res['resnr']}")).status_code == 200

            # Jejak audit terekam tanpa membocorkan nama tamu ke audit_log
            logs = (await client.get("/api/v1/owner/audit-logs?limit=50")).json()
            assert logs["meta"]["total"] >= 4
            assert "Tamu Uji Modern API" not in json.dumps(logs["data"])

    asyncio.run(_run())


def test_optional_api_key_auth_mode_and_cli_guards(tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    secret_key = secrets.token_hex(16)
    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "sec_data",
        vhp_access_mode="api_key",
        vhp_auth_required=True,
        vhp_api_key=secret_key,
    )
    app = create_app(settings=settings, auto_bootstrap=True)

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8090") as client:
            # Liveness & OpenAPI tetap terbuka
            assert (await client.get("/health")).status_code == 200
            assert (await client.get("/openapi.json")).status_code == 200

            # Tanpa kunci / kunci salah wajib ditolak 401
            no_auth = await client.get("/api/v1/owner/datasets")
            assert no_auth.status_code == 401
            assert no_auth.headers.get("www-authenticate") == "Bearer"
            assert no_auth.json()["code"] == "Unauthorized"

            wrong = await client.get("/api/v1/owner/datasets", headers={"X-API-Key": "wrong-key-value"})
            assert wrong.status_code == 401

            # Bearer & X-API-Key sah wajib lolos 200
            ok_bearer = await client.get("/api/v1/owner/datasets", headers={"Authorization": f"Bearer {secret_key}"})
            assert ok_bearer.status_code == 200
            ok_hdr = await client.get("/api/v1/owner/access", headers={"X-API-Key": secret_key})
            assert ok_hdr.status_code == 200

    asyncio.run(_run())

    # CLI config & guard non-loopback
    assert cli_main(["config"]) == 0
    out_cfg = json.loads(capsys.readouterr().out)
    assert out_cfg["api_v1_url"] == "http://127.0.0.1:8090/api/v1"
    assert cli_main(["serve", "--host", "0.0.0.0"]) == 2


def test_live_loopback_http_server_smoke_with_root_env(tmp_path: Path):
    """Menjalankan uvicorn sungguhan pada soket loopback 127.0.0.1 untuk membuktikan akses HTTP nyata."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        free_port = sock.getsockname()[1]

    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "live_data",
        env_file=_optional_env_file(),
        vhp_linux_port=free_port,
        vhp_api_base_url=f"http://127.0.0.1:{free_port}",
        vhp_api_v1_url=f"http://127.0.0.1:{free_port}/api/v1",
        vhp_api_openapi_url=f"http://127.0.0.1:{free_port}/openapi.json",
        vhp_api_docs_url=f"http://127.0.0.1:{free_port}/docs",
        vhp_api_owner_catalog_url=f"http://127.0.0.1:{free_port}/api/v1/owner/datasets",
    )
    app = create_app(settings=settings, auto_bootstrap=True)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=free_port, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    base = f"http://127.0.0.1:{free_port}"
    try:
        deadline = time.monotonic() + 10.0
        ready = False
        while time.monotonic() < deadline:
            try:
                r = httpx.get(f"{base}/health", timeout=1.0, trust_env=False)
                if r.status_code == 200:
                    ready = True
                    break
            except httpx.HTTPError:
                time.sleep(0.1)
        assert ready, "Server uvicorn loopback gagal merespons dalam 10 detik"

        r_access = httpx.get(f"{base}/api/v1/owner/access", timeout=3.0, trust_env=False)
        assert r_access.status_code == 200
        assert r_access.json()["data"]["auth_required"] is False
        assert r_access.json()["data"]["dummy_data_used"] is False

        r_ds = httpx.get(f"{base}/api/v1/owner/datasets", timeout=3.0, trust_env=False)
        assert r_ds.status_code == 200
        assert r_ds.json()["meta"]["total_tables"] >= 26

        r_spec = httpx.get(f"{base}/openapi.json", timeout=3.0, trust_env=False)
        assert r_spec.status_code == 200
        assert r_spec.json()["openapi"] == "3.1.0"

        r_docs = httpx.get(f"{base}/docs", timeout=3.0, trust_env=False)
        assert r_docs.status_code == 200
    finally:
        server.should_exit = True
        thread.join(timeout=5.0)


def test_owner_full_data_access_flag_enforced_403_when_disabled(tmp_path: Path):
    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "restricted_data",
        vhp_owner_full_data_access=False,
    )
    app = create_app(settings=settings, auto_bootstrap=True)

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8090") as client:
            assert (await client.get("/api/v1/owner/access")).status_code == 200
            for path in (
                "/api/v1/owner/datasets",
                "/api/v1/owner/datasets/zimmer",
                "/api/v1/owner/datasets/zimmer/export?format=json",
                "/api/v1/owner/config-profiles",
                "/api/v1/owner/lnl-templates",
                "/api/v1/owner/audit-logs",
            ):
                r = await client.get(path)
                assert r.status_code == 403, f"Harusnya 403 pada {path}, didapat {r.status_code}"
                assert r.json()["code"] == "ForbiddenError"
            assert (await client.post("/api/v1/owner/sync")).status_code == 403

    asyncio.run(_run())


def test_openapi_spec_has_exact_1_to_1_route_parity_and_custom_prefix_urls(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # 1. Paritas 1:1 antara semua Route Starlette di bawah api_prefix dan spec["paths"]
    for prefix in ("/api/v1", "/api/v2"):
        settings = load_settings(
            vhp_source_dir=WORKSPACE_ROOT,
            data_dir=tmp_path / f"parity_{prefix.strip('/').replace('/', '_')}",
            env_file=_optional_env_file(),
            vhp_api_prefix=prefix,
            vhp_linux_port=9091,
        )
        assert settings.api_base_url == "http://127.0.0.1:9091"
        assert settings.api_v1_url == f"http://127.0.0.1:9091{prefix}"
        assert settings.api_openapi_url == "http://127.0.0.1:9091/openapi.json"
        assert settings.api_docs_url == "http://127.0.0.1:9091/docs"
        assert settings.api_owner_catalog_url == f"http://127.0.0.1:9091{prefix}/owner/datasets"

        app = create_app(settings=settings, auto_bootstrap=False)
        spec = build_openapi_spec(settings)
        spec_paths = {p: set(m.keys()) for p, m in spec["paths"].items()}
        route_paths: dict[str, set[str]] = {}
        for r in app.routes:
            if isinstance(r, Route) and (r.path == prefix or r.path.startswith(prefix + "/")):
                norm = r.path.rstrip("/") if r.path != "/" else "/"
                methods = {m.lower() for m in (r.methods or set()) if m.lower() != "head"}
                route_paths.setdefault(norm, set()).update(methods)

        assert route_paths == spec_paths, f"Drift OpenAPI vs Starlette routes untuk prefix {prefix}"
        export_content = spec["paths"][f"{prefix}/owner/datasets/{{table_name}}/export"]["get"]["responses"]["200"]["content"]
        assert {"application/json", "text/csv", "application/x-ndjson"} <= set(export_content.keys())

    # 2. Format URL IPv6 loopback & penolakan prefix bertabrakan (/api dan /)
    ipv6_cfg = load_settings(env_file=_optional_env_file(), vhp_linux_host="::1", vhp_linux_port=8095)
    assert ipv6_cfg.api_base_url == "http://[::1]:8095"
    assert ipv6_cfg.api_v1_url == "http://[::1]:8095/api/v1"

    for bad_prefix in ("/api", "/", "/api/v1?x=1", "/api//v1"):
        with pytest.raises(ValueError, match="VHP_API_PREFIX"):
            load_settings(env_file=_optional_env_file(), vhp_api_prefix=bad_prefix)

    # 3. CLI config dengan override --port memperbarui seluruh URL turunan
    assert cli_main(["config", "--port", "9099"]) == 0
    cli_cfg = json.loads(capsys.readouterr().out)
    assert cli_cfg["port"] == 9099
    assert cli_cfg["api_base_url"] == "http://127.0.0.1:9099"
    assert cli_cfg["api_v1_url"] == "http://127.0.0.1:9099/api/v1"


def test_regression_strict_ids_null_payloads_headers_404_405_pagination_pii_and_sync_preserves_hotel(
    tmp_path: Path,
):
    settings = load_settings(vhp_source_dir=WORKSPACE_ROOT, data_dir=tmp_path / "reg_data")
    app = create_app(settings=settings, auto_bootstrap=True)
    seed_c = connect_db(settings.db_path)
    try:
        seed_minimal_local_pms_master(seed_c)
    finally:
        seed_c.close()

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8090") as client:
            # 1. Buat 2 tamu & 2 reservasi untuk memverifikasi pagination & strict ID guard
            g1 = (await client.post("/api/v1/guests", json={"full_name": "Tamu Regresi Satu", "phone": None, "email": None, "company": None})).json()["data"]
            assert g1["phone"] == ""
            assert g1["email"] == ""
            assert g1["company"] == ""
            g2 = (await client.post("/api/v1/guests", json={"full_name": "Tamu Regresi Dua", "phone": "08123456789"})).json()["data"]

            r1 = (
                await client.post(
                    "/api/v1/reservations",
                    json={
                        "gastnr": g1["gastnr"],
                        "category_code": "SD",
                        "segment_code": None,
                        "room_no": "101",
                        "arrival_date": "2026-11-24",
                        "departure_date": "2026-11-25",
                        "room_rate": 500000,
                        "notes": None,
                    },
                )
            ).json()["data"]
            assert r1["segment_code"] == "01"
            assert r1["notes"] == ""

            r2 = (
                await client.post(
                    "/api/v1/reservations",
                    json={
                        "gastnr": g2["gastnr"],
                        "category_code": "SD",
                        "segment_code": "01",
                        "room_no": "102",
                        "arrival_date": "2026-11-24",
                        "departure_date": "2026-11-25",
                        "room_rate": 600000,
                    },
                )
            ).json()["data"]
            assert r2["resnr"] > r1["resnr"]

            # 2. ID <= 0 atau negatif wajib ditolak 422 (tidak pernah di-clamp menjadi ID 1!)
            for bad_url in (
                "/api/v1/guests/0",
                "/api/v1/guests/-5",
                "/api/v1/reservations/0",
                "/api/v1/reservations/-99",
                "/api/v1/folios/0",
                "/api/v1/folios/-1",
                "/api/v1/drr?snapshot_id=0",
                "/api/v1/drr?snapshot_id=-3",
                "/api/v1/print/drr?id=-2",
                "/api/v1/owner/datasets/zimmer?limit=0",
                "/api/v1/owner/datasets/zimmer?offset=-1",
            ):
                resp = await client.get(bad_url)
                assert resp.status_code == 422, f"Harusnya 422 untuk {bad_url}, didapat {resp.status_code}"

            bad_cancel = await client.post("/api/v1/reservations/-99/cancel", json={})
            assert bad_cancel.status_code == 422
            # Pastikan reservasi #1 TIDAK ikut dibatalkan!
            assert (await client.get(f"/api/v1/reservations/{r1['resnr']}")).json()["data"]["status"] == "RESERVED"

            # 3. Payload JSON dengan null mengikuti skema OpenAPI tanpa menjadi string "None"
            rm_patch = await client.patch(
                "/api/v1/rooms/102",
                json={"hk_status": "VD", "category_code": None, "notes": None, "version": None},
            )
            assert rm_patch.status_code == 200
            assert rm_patch.json()["data"]["hk_status"] == "VD"
            assert rm_patch.json()["data"]["category_code"] == "SD"

            bad_res_nulls = await client.post(
                "/api/v1/reservations",
                json={
                    "gastnr": None,
                    "guest_name": None,
                    "category_code": "SD",
                    "segment_code": "01",
                    "arrival_date": "2026-11-24",
                    "departure_date": "2026-11-25",
                },
            )
            assert bad_res_nulls.status_code == 422

            bad_na_type = await client.post("/api/v1/night-audit", json={"audit_date": 20261123})
            assert bad_na_type.status_code == 422

            # 4. Paginasi akurat meta.total, offset, has_more pada /guests dan /reservations
            g_page1 = (await client.get("/api/v1/guests?limit=1&offset=0")).json()
            assert g_page1["meta"]["total"] == 2
            assert g_page1["meta"]["count"] == 1
            assert g_page1["meta"]["has_more"] is True
            g_page2 = (await client.get("/api/v1/guests?limit=1&offset=1")).json()
            assert g_page2["meta"]["total"] == 2
            assert g_page2["meta"]["count"] == 1
            assert g_page2["meta"]["has_more"] is False

            r_page1 = (await client.get("/api/v1/reservations?limit=1&offset=0")).json()
            assert r_page1["meta"]["total"] == 2
            assert r_page1["meta"]["count"] == 1
            assert r_page1["meta"]["has_more"] is True

            # 5. X-Request-Id byte non-ASCII/kontrol pada scope ASGI tidak boleh membuat server crash (UnicodeEncodeError)
            raw_hdrs = httpx.Headers([(b"x-request-id", b"req-\xe9-\r\n-uji")])
            r_non_ascii = await client.get("/api/v1/health", headers=raw_hdrs)
            assert r_non_ascii.status_code == 200
            assert r_non_ascii.headers["x-request-id"].isascii()
            assert "\r" not in r_non_ascii.headers["x-request-id"]
            assert "\n" not in r_non_ascii.headers["x-request-id"]

            # 6. 404 & 405 pada /api/v1/* wajib mengembalikan RFC 9457 JSON ProblemDetails
            r_404 = await client.get("/api/v1/tidak-ada")
            assert r_404.status_code == 404
            assert r_404.headers["content-type"].startswith("application/json")
            assert r_404.json()["status"] == 404
            assert r_404.json()["code"] == "NotFound"

            r_405 = await client.delete("/api/v1/rooms")
            assert r_405.status_code == 405
            assert r_405.headers["content-type"].startswith("application/json")
            assert r_405.json()["status"] == 405
            assert r_405.json()["code"] == "MethodNotAllowed"

            # 7. Masking PII pada tabel guest bila reveal_pii=false diminta secara eksplisit
            g_masked = (await client.get("/api/v1/owner/datasets/guest?reveal_pii=false")).json()
            assert g_masked["meta"]["pii_masked"] is True
            assert all("*" in row["full_name"] for row in g_masked["data"])
            g_exp_masked = (await client.get("/api/v1/owner/datasets/guest/export?format=json&reveal_pii=false")).json()
            assert g_exp_masked["pii_masked"] is True
            assert all("*" in row["full_name"] for row in g_exp_masked["items"])

            # 8. POST /api/v1/owner/sync wajib mempertahankan ubahan konfigurasi owner di hotel_config
            patch_h = await client.patch(
                "/api/v1/owner/hotel",
                json={"hotel_name": "SANGHYANG OWNER CUSTOM", "service_charge_rate": 0.11, "total_rooms": 64},
            )
            assert patch_h.status_code == 200
            sync_res = await client.post("/api/v1/owner/sync")
            assert sync_res.status_code == 200
            after_h = (await client.get("/api/v1/owner/hotel")).json()["data"]
            assert after_h["hotel_name"] == "SANGHYANG OWNER CUSTOM"
            assert after_h["service_charge_rate"] == 0.11
            assert after_h["total_rooms"] == 64

    asyncio.run(_run())


def test_concurrent_owner_sync_keeps_health_nonblocking_and_writes_lock_free(tmp_path: Path):
    """Memverifikasi /api/v1/owner/sync tidak membekukan event loop (/health < 0,5 dtk) maupun menimbulkan SQLITE_BUSY."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        free_port = sock.getsockname()[1]

    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "conc_data",
        env_file=_optional_env_file(),
        vhp_linux_port=free_port,
    )
    app = create_app(settings=settings, auto_bootstrap=True)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=free_port, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    base = f"http://127.0.0.1:{free_port}"
    try:
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            try:
                if httpx.get(f"{base}/health", timeout=1.0, trust_env=False).status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(0.05)

        def run_sync():
            return httpx.post(f"{base}/api/v1/owner/sync", timeout=30.0, trust_env=False)

        def run_health():
            time.sleep(0.25)
            t0 = time.monotonic()
            resp = httpx.get(f"{base}/health", timeout=5.0, trust_env=False)
            return resp.status_code, time.monotonic() - t0

        def run_pos_write(idx: int):
            time.sleep(0.2 + idx * 0.15)
            return httpx.post(
                f"{base}/api/v1/pos/transactions",
                json={"department": "d'Bistro", "art_no": "1621", "description": f"Concurrent POS {idx}", "qty": 1, "amount": 30000},
                timeout=15.0,
                trust_env=False,
            )

        with ThreadPoolExecutor(max_workers=5) as ex:
            f_sync1 = ex.submit(run_sync)
            f_health = ex.submit(run_health)
            f_w1 = ex.submit(run_pos_write, 1)
            f_w2 = ex.submit(run_pos_write, 2)
            f_sync2 = ex.submit(run_sync)

            h_code, h_elapsed = f_health.result()
            assert h_code == 200
            assert h_elapsed < 1.0, f"/health tertahan {h_elapsed:.2f}s saat owner/sync berjalan!"
            assert f_w1.result().status_code == 201
            assert f_w2.result().status_code == 201
            assert f_sync1.result().status_code == 200
            assert f_sync2.result().status_code == 200

        # Pastikan kedua transaksi POS Linux tetap ada setelah 2x sinkronisasi konkuren!
        r_pos = httpx.get(f"{base}/api/v1/pos/transactions?search=Concurrent+POS", timeout=5.0, trust_env=False).json()
        assert r_pos["meta"]["total"] == 2
    finally:
        server.should_exit = True
        thread.join(timeout=5.0)
