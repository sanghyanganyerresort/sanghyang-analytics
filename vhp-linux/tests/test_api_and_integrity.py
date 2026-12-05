"""Pengujian end-to-end HTTP ASGI Starlette dan verifikasi integritas SHA-256 berkas asli Windows VHP."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
from conftest import require_windows_vhp_source, seed_minimal_local_pms_master
from vhp_linux.app import create_app
from vhp_linux.config import load_settings
from vhp_linux.db import connect_db
from vhp_linux.rea.legacy_importers import sha256_file

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
EVIDENCE_LOG = WORKSPACE_ROOT / "artifacts" / "reverse" / "vhp-recreation-rea" / "evidence.jsonl"


def test_http_api_full_contract_and_roundtrip_lifecycle(tmp_path: Path):
    settings = load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        vhp_headless_mode=False,
    )
    app = create_app(settings=settings, auto_bootstrap=True)

    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            assert (await client.get("/health")).json()["status"] == "ok"
            ready = await client.get("/health/ready")
            assert ready.status_code == 200
            assert ready.json()["counts"]["rea_tables"] == 354
            # Mode 100% murni Cloud: bootstrap tidak boleh mengimpor berkas ekspor lokal (Output File.txt / vhpprint.txt)
            assert ready.json()["counts"]["pos_transactions"] == 0
            assert ready.json()["counts"]["inv_receivings"] == 0

            assert (await client.get("/")).status_code == 200
            assert (await client.get("/favicon.ico")).status_code in (200, 204)
            assert (await client.get("/static/styles.css")).status_code == 200
            assert (await client.get("/static/app.js")).status_code == 200
            logo_resp = await client.get("/assets/VHP-LOGO.jpg")
            if (WORKSPACE_ROOT / "LNL" / "VHP-LOGO.jpg").is_file():
                assert logo_resp.status_code == 200
            else:
                assert logo_resp.status_code in (200, 404)

            # Seed master minimal lokal + 1 transaksi POS untuk uji siklus HTTP luring tanpa berkas ekspor
            seed_conn = connect_db(settings.db_path)
            try:
                seed_minimal_local_pms_master(seed_conn)
            finally:
                seed_conn.close()

            pos_seed = await client.post(
                "/api/pos/transactions",
                json={
                    "tx_date": "2026-11-23",
                    "department": "d'Bistro",
                    "art_no": "1621",
                    "description": "Uji POS HTTP",
                    "qty": 2,
                    "amount": 150000.0,
                    "guest_name": "Budi Santoso",
                },
            )
            assert pos_seed.status_code == 201

            master = (await client.get("/api/master")).json()
            assert len(master["inv_articles"]) == 1

            ov = (await client.get("/api/overview")).json()
            assert ov["hotel"]["total_rooms"] == 61
            assert ov["rooms"]["configured_rooms"] == 4

            prov = (await client.get("/api/provenance")).json()
            assert all(b["reconciled"] is True for b in prov["batches"])
            assert all(
                not any(x in b["source_name"].lower() for x in ("output file.txt", "vhpprint.txt", "drr-shy.xls", "vhp.xls"))
                for b in prov["batches"]
            )

            # POS default wajib menyamarkan nama tamu (UU PDP)
            pos = (await client.get("/api/pos/transactions?limit=25")).json()
            assert pos["pii_masked"] is True
            assert pos["summary"]["total_rows"] == 1
            assert pos["summary"]["total_qty"] == 2
            for row in pos["items"]:
                if row["guest_name"]:
                    assert "*" in row["guest_name"]

            # REA Explorer API
            rea_list = (await client.get("/api/rea?search=res-line")).json()
            assert any(t["table_name"] == "res-line" for t in rea_list["tables"])
            rea_detail = (await client.get("/api/rea?table=res-line")).json()
            assert rea_detail["table"]["table_name"] == "res-line"
            assert len(rea_detail["fields"]) > 20
            assert len(rea_detail["outgoing_relations"]) >= 3

            # Sebelum Night Audit / Cloud sync, cetak DRR wajib mengembalikan 404 yang jujur (nol snapshot VHP.xls)
            assert (await client.get("/api/print/drr")).status_code == 404

            # Alur lengkap reservasi -> check-in -> bayar folio -> check-out -> night audit lewat HTTP
            r_create = await client.post(
                "/api/reservations",
                json={
                    "guest_name": "Tamu HTTP E2E",
                    "category_code": "SD",
                    "segment_code": "01",
                    "room_no": "105",
                    "arrival_date": "2026-11-23",
                    "departure_date": "2026-11-25",
                    "room_rate": 500000,
                },
            )
            assert r_create.status_code == 201
            res = r_create.json()

            r_ci = await client.post(
                f"/api/reservations/{res['resnr']}/checkin",
                json={"version": res["version"]},
            )
            assert r_ci.status_code == 200
            ci_data = r_ci.json()
            folio_no = ci_data["folio_no"]

            # Check-out sebelum lunas harus mengembalikan HTTP 409
            r_co_fail = await client.post(
                f"/api/reservations/{res['resnr']}/checkout",
                json={"version": ci_data["version"]},
            )
            assert r_co_fail.status_code == 409

            folio_detail = (await client.get(f"/api/folios/{folio_no}")).json()["folio"]
            assert folio_detail["balance"] == 605000.0

            r_pay = await client.post(
                f"/api/folios/{folio_no}/lines",
                json={
                    "mode": "PAYMENT",
                    "art_no": "000040",
                    "amount": 605000.0,
                    "version": folio_detail["version"],
                },
            )
            assert r_pay.status_code == 201
            assert r_pay.json()["folio"]["balance"] == 0.0

            r_co_ok = await client.post(
                f"/api/reservations/{res['resnr']}/checkout",
                json={"version": ci_data["version"]},
            )
            assert r_co_ok.status_code == 200
            assert r_co_ok.json()["status"] == "CHECKED_OUT"

            r_na = await client.post("/api/night-audit", json={"audit_date": "2026-11-23"})
            assert r_na.status_code == 201
            assert r_na.json()["snapshot"]["nett_revenue_today"] >= 500000.0

            # Galat terstruktur: JSON rusak / tipe angka salah / NaN -> 422, tabel/folio/snapshot tidak ada -> 404
            bad_json = await client.post("/api/guests", content=b"{invalid", headers={"Content-Type": "application/json"})
            assert bad_json.status_code == 422
            bad_cat = await client.post("/api/categories", json={"code": "XX", "description": "Bad", "base_rate": "abc"})
            assert bad_cat.status_code == 422
            bad_nan = await client.post(
                "/api/reservations",
                json={
                    "guest_name": "NaN Test",
                    "category_code": "SD",
                    "segment_code": "01",
                    "arrival_date": "2026-11-23",
                    "departure_date": "2026-11-24",
                    "room_rate": "nan",
                },
            )
            assert bad_nan.status_code == 422
            bad_pos = await client.post(
                "/api/pos/transactions",
                json={"department": "d'Bistro", "art_no": "1", "description": "Bad Qty", "qty": "xyz", "amount": 1000},
            )
            assert bad_pos.status_code == 422
            assert (await client.get("/api/rea?table=tabel_tidak_ada")).status_code == 404
            assert (await client.get("/api/folios/999999")).status_code == 404
            assert (await client.get("/api/drr?snapshot_id=999999")).status_code == 404

            # Cetak ESC/P via HTTP
            escp = await client.get("/api/print/drr")
            assert escp.status_code == 200
            assert "DAILY REVENUE REPORT" in escp.text

    asyncio.run(_run())


def test_original_windows_vhp_files_remain_100_percent_untouched():
    """Memverifikasi ulang SHA-256 seluruh berkas asli Windows VHP aktif dari ledger bukti REA."""
    require_windows_vhp_source(WORKSPACE_ROOT, "artifacts/reverse/vhp-recreation-rea/evidence.jsonl")
    assert EVIDENCE_LOG.is_file(), f"Ledger bukti REA tidak ditemukan: {EVIDENCE_LOG}"
    checked = 0
    for line in EVIDENCE_LOG.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        entry = json.loads(line)
        res = entry.get("result", {})
        rel_path = res.get("path")
        expected_sha = res.get("sha256")
        if not rel_path or not expected_sha:
            continue
        # VHP.xls sudah dipensiunkan & dipindahkan pemilik ke Trash; tidak boleh diwajibkan lagi di vhp-linux
        if rel_path == "VHP.xls":
            continue
        full_path = WORKSPACE_ROOT / rel_path
        assert full_path.is_file(), f"Berkas asli Windows VHP hilang: {rel_path}"
        actual_sha = sha256_file(full_path)
        assert actual_sha == expected_sha, f"HASH BERUBAH pada {rel_path}: {actual_sha} != {expected_sha}"
        checked += 1

    assert checked == 11
