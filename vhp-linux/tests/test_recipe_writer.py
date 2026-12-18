"""Pengujian unit TDD untuk jalur tulis terisolasi khusus F&B Recipe (Slot 53 VHP Cloud).

Memastikan:
1. Flag `VHP_CLOUD_RECIPE_WRITE_ENABLED` default False dan `VHP_CLOUD_READONLY` tetap wajib True.
2. Jembatan Java `OpenEdgeRecipeWriteBridge.java` terkompilasi dan menegakkan allowlist keras:
   - Mengizinkan prosedur baca resep tanpa konfirmasi tulis.
   - Menolak prosedur tulis resep bila `recipe_write_confirmed` tidak bernilai True.
   - Menolak keras (`FORBIDDEN_PROCEDURE`) seluruh prosedur di luar F&B Recipe (termasuk Slot 65
     `rarticle-admin*`, Slot 24 `chg-sarticle*`, Slot 22/41 `inv-adjustment*`, `bediener`, dan hapus resep utuh)
     sekalipun `recipe_write_confirmed=True`.
3. `verify_recipe_write_access` gagal cepat (`ForbiddenError`) bila flag nonaktif atau live
   `bediener.permissions[53] < '2'`.
4. `plan_ingredient_replacement` menolak perubahan satuan/isi (`masseinheit`/`inhalt`) tanpa `new_qty` eksplisit.
5. `apply_ingredient_replacements` default `dry_run=True`, menulis backup sebelum mutasi, menjalankan
   urutan tambah-dulu-verifikasi-baru-hapus, dan berhenti sebelum hapus bila verifikasi pasca-tambah gagal.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest
from vhp_linux.config import load_settings
from vhp_linux.db import connect_db
from vhp_linux.recipe_writer import (
    _T_H_REZLIN_COLS,
    SLOT_FB_RECIPE,
    _build_check_time_release_params,
    _build_prepare_chg_rezept_params,
    apply_ingredient_replacements,
    plan_ingredient_replacement,
    run_recipe_bridge,
    verify_recipe_write_access,
)
from vhp_linux.services import ForbiddenError, ValidationError

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
WORKSPACE_ROOT = PACKAGE_ROOT.parent


def _make_settings(tmp_path: Path, *, recipe_write_enabled: bool = False) -> Any:
    return load_settings(
        vhp_source_dir=WORKSPACE_ROOT,
        data_dir=tmp_path / "data",
        env_file=tmp_path / "no-such.env",
        vhp_cloud_userinit="569",
        vhp_cloud_username="demon",
        vhp_cloud_password="test-only-password",
        vhp_cloud_recipe_write_enabled=recipe_write_enabled,
    )


def _make_db(tmp_path: Path) -> sqlite3.Connection:
    db_path = tmp_path / "data" / "test_recipe_writer.db"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    return connect_db(db_path)


def _perms_with_slot(slot_1based: int, level: str) -> str:
    chars = ["1"] * 99
    chars[slot_1based - 1] = level
    return "".join(chars)


def test_config_recipe_write_defaults_false_and_preserves_cloud_readonly(tmp_path: Path):
    s_default = _make_settings(tmp_path, recipe_write_enabled=False)
    assert s_default.cloud_readonly is True
    assert s_default.cloud_recipe_write_enabled is False
    assert s_default.public_dict()["cloud_readonly"] is True
    assert s_default.public_dict()["cloud_recipe_write_enabled"] is False

    s_enabled = _make_settings(tmp_path, recipe_write_enabled=True)
    assert s_enabled.cloud_readonly is True
    assert s_enabled.cloud_recipe_write_enabled is True
    assert s_enabled.public_dict()["cloud_recipe_write_enabled"] is True


def test_recipe_write_java_bridge_compiles_and_enforces_strict_slot53_allowlist(tmp_path: Path):
    settings = _make_settings(tmp_path, recipe_write_enabled=True)

    # 1. Prosedur baca resep diizinkan tanpa recipe_write_confirmed
    ok_read = run_recipe_bridge(
        settings,
        {"action": "guard-check", "procedure": "prepare-ins-rezeptbl.p"},
    )
    assert ok_read["ok"] is True
    assert ok_read["scope"] == "fb_recipe_slot53"

    # 2. Prosedur tulis resep WAJIB menyertakan recipe_write_confirmed=True
    denied_no_confirm = run_recipe_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "ins-rezept-create-rezlinbl.p",
            "recipe_write_confirmed": False,
        },
    )
    assert denied_no_confirm["ok"] is False
    assert denied_no_confirm["error_code"] == "FORBIDDEN_PROCEDURE"

    ok_write = run_recipe_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "ins-rezept-create-rezlinbl.p",
            "recipe_write_confirmed": True,
        },
    )
    assert ok_write["ok"] is True

    # 3. Prosedur di luar F&B Recipe WAJIB ditolak keras bahkan saat recipe_write_confirmed=True
    forbidden_procs = [
        "rarticle-admin-artnrrezeptbl.p",
        "rarticle-admin-h-artikelbl.p",
        "chg-sarticle-btn-gobl.p",
        "mk-sarticle-btn-gobl.p",
        "inv-adjustment-btn-go1bl.p",
        "write-bedienerbl.p",
        "delete-bedienerbl.p",
        "recipe-list-btn-delbl.p",
        "read-gl-acctbl.p",
    ]
    for bad_proc in forbidden_procs:
        res = run_recipe_bridge(
            settings,
            {
                "action": "guard-check",
                "procedure": bad_proc,
                "recipe_write_confirmed": True,
            },
        )
        assert res["ok"] is False, f"{bad_proc} seharusnya diblokir"
        assert res["error_code"] == "FORBIDDEN_PROCEDURE"

    # 5. check-timebl.p hanya diizinkan untuk table-name='h-rezept' (tolak tabel lain!)
    ct_bad = run_recipe_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "check-timebl.p",
            "recipe_write_confirmed": True,
            "params": [{"name": "table-name", "mode": "INPUT", "type": "CHARACTER", "value": "gl-jouhdr"}],
        },
    )
    assert ct_bad["ok"] is False
    assert ct_bad["error_code"] == "FORBIDDEN_PROCEDURE"

    ct_ok = run_recipe_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "check-timebl.p",
            "recipe_write_confirmed": True,
            "params": [{"name": "table-name", "mode": "INPUT", "type": "CHARACTER", "value": "h-rezept"}],
        },
    )
    assert ct_ok["ok"] is True

    # 4. INPUT TEMP-TABLE hanya diizinkan pada mk-rezept-create-new-recipe*.p dengan recipe_write_confirmed=True
    tt_bad = run_recipe_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "prepare-ins-rezeptbl.p",
            "recipe_write_confirmed": True,
            "params": [{"name": "s-rezlin", "mode": "INPUT", "type": "TEMP-TABLE", "columns": [], "rows": []}],
        },
    )
    assert tt_bad["ok"] is False
    assert tt_bad["error_code"] == "FORBIDDEN_PROCEDURE"

    tt_ok = run_recipe_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "mk-rezept-create-new-recipebl.p",
            "recipe_write_confirmed": True,
            "params": [{"name": "s-rezlin", "mode": "INPUT", "type": "TEMP-TABLE", "columns": [], "rows": []}],
        },
    )
    assert tt_ok["ok"] is True


def test_verify_recipe_write_access_blocks_disabled_flag_and_insufficient_slot53(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    conn = _make_db(tmp_path)
    try:
        # Flag False -> langsung ForbiddenError tanpa memanggil cloud
        s_off = _make_settings(tmp_path, recipe_write_enabled=False)
        with pytest.raises(ForbiddenError, match="VHP_CLOUD_RECIPE_WRITE_ENABLED"):
            verify_recipe_write_access(conn, s_off)

        s_on = _make_settings(tmp_path, recipe_write_enabled=True)
        monkeypatch.setattr(
            "vhp_linux.recipe_writer._ensure_cloud_operator_verified",
            lambda _c, _s: {"operator_verified": {"userinit": "569", "username": "DEMONTE", "user_group": 15}},
        )

        # Slot 53 = '1' (Read Only) -> wajib ditolak ForbiddenError
        monkeypatch.setattr(
            "vhp_linux.recipe_writer._call_recipe_bridge_batch",
            lambda _s, _calls, **_kw: {
                "bediener": {
                    "t-bediener": [
                        {
                            "nr": 569,
                            "userinit": "569",
                            "username": "DEMONTE",
                            "user-group": 15,
                            "flag": 0,
                            "usercode": "SHOULD_NEVER_LEAK",
                            "permissions": _perms_with_slot(SLOT_FB_RECIPE, "1"),
                        }
                    ]
                },
                "today": {"to-day": "2026-12-17"},
            },
        )
        with pytest.raises(ForbiddenError, match="Slot 53"):
            verify_recipe_write_access(conn, s_on)

        # Slot 53 = '2' (Read Write) -> lulus dan merahasiakan usercode
        monkeypatch.setattr(
            "vhp_linux.recipe_writer._call_recipe_bridge_batch",
            lambda _s, _calls, **_kw: {
                "bediener": {
                    "t-bediener": [
                        {
                            "nr": 569,
                            "userinit": "569",
                            "username": "DEMONTE",
                            "user-group": 15,
                            "flag": 0,
                            "usercode": "SHOULD_NEVER_LEAK",
                            "permissions": _perms_with_slot(SLOT_FB_RECIPE, "2"),
                        }
                    ]
                },
                "today": {"to-day": "2026-12-17"},
                "probe_recipe": {
                    "h-bezeich": "CARBONARA PASTA",
                    "katnr": 103,
                    "portion": 1,
                    "price-type": 0,
                    "s-rezlin": [{"h-recid": 9001, "artnr": 1107023, "menge": 150.0, "inhalt": 500.0}],
                },
            },
        )
        res = verify_recipe_write_access(conn, s_on, probe_recipe_no=103015)
        assert res["recipe_write_active"] is True
        assert res["slot_53_level"] == "2"
        assert res["operator"]["username"] == "DEMONTE"
        assert "SHOULD_NEVER_LEAK" not in json.dumps(res)
        assert res["probe_recipe"]["recipe_no"] == 103015
        assert res["probe_recipe"]["line_count"] == 1
    finally:
        conn.close()


def test_plan_ingredient_replacement_guards_unit_and_inhalt_mismatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, rno: {
                "recipe_no": rno,
                "recipe_name": "CARBONARA PASTA",
                "katnr": 103,
                "katbezeich": "PASTA & PIZZA",
                "portion": 1,
                "price_type": 0,
                "lines": [
                    {
                        "h-recid": 9001,
                        "artnr": 1107023,
                        "bezeich": "xxx Pasta Spaghetti / 500Gr Sanremo",
                        "masseinheit": "Pac",
                        "inhalt": 500.0,
                        "menge": 150.0,
                        "lostfact": 0.0,
                        "recipe-flag": False,
                    }
                ],
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer._fetch_l_artikel_map",
            lambda _c, _s: {
                1107023: {"artnr": 1107023, "bezeich": "xxx Pasta Spaghetti / 500Gr Sanremo", "masseinheit": "Pack", "inhalt": 500.0},
                1107628: {"artnr": 1107628, "bezeich": "Spaghetti La Fonte @500gr /pack", "masseinheit": "Pack", "inhalt": 500.0},
                1107999: {"artnr": 1107999, "bezeich": "Spaghetti Bulk @1Kg", "masseinheit": "Kg", "inhalt": 1000.0},
            },
        )

        # Satuan & inhalt cocok -> boleh menyalin qty lama otomatis
        plan_ok = plan_ingredient_replacement(
            conn, s_on, [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628}]
        )
        assert len(plan_ok) == 1
        assert plan_ok[0]["old_h_recid"] == 9001
        assert plan_ok[0]["new_qty"] == 150.0
        assert plan_ok[0]["new_inhalt"] == 500.0

        # Satuan / inhalt berbeda tanpa new_qty eksplisit -> wajib gagal cepat ValidationError
        with pytest.raises(ValidationError, match="satuan/isi"):
            plan_ingredient_replacement(
                conn, s_on, [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107999}]
            )

        # Jika new_qty diberikan eksplisit -> diterima
        plan_explicit = plan_ingredient_replacement(
            conn,
            s_on,
            [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107999, "new_qty": 150.0}],
        )
        assert plan_explicit[0]["new_artnr"] == 1107999
        assert plan_explicit[0]["new_qty"] == 150.0
    finally:
        conn.close()


def test_apply_ingredient_replacements_dry_run_add_before_delete_and_abort_on_unverified_add(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    backup_dir = tmp_path / "backups"
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.verify_recipe_write_access",
            lambda _c, _s, **_kw: {
                "recipe_write_active": True,
                "slot_53_level": "2",
                "operator": {"userinit": "569", "username": "DEMONTE"},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.plan_ingredient_replacement",
            lambda _c, _s, _reps: [
                {
                    "recipe_no": 103015,
                    "recipe_name": "CARBONARA PASTA",
                    "old_artnr": 1107023,
                    "old_h_recid": 9001,
                    "old_name": "xxx Pasta Spaghetti",
                    "old_qty": 150.0,
                    "new_artnr": 1107628,
                    "new_name": "Spaghetti La Fonte @500gr /pack",
                    "new_qty": 150.0,
                    "new_inhalt": 500.0,
                    "new_lostfact": 0.0,
                    "price_type": 0,
                }
            ],
        )

        called_procs: list[str] = []

        # 1. Default dry_run=True tidak boleh memanggil prosedur tulis maupun membuat backup mutasi
        res_dry = apply_ingredient_replacements(
            conn,
            s_on,
            [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628}],
            backup_dir=backup_dir,
        )
        assert res_dry["dry_run"] is True
        assert res_dry["applied_count"] == 0
        assert called_procs == []

        # 2. dry_run=False: backup dulu -> ins-rezept-create-rezlinbl.p -> verifikasi -> ins-rezept-btn-delbl.p
        def fake_backup(_c, _s, out_dir):
            out_dir.mkdir(parents=True, exist_ok=True)
            f = out_dir / "backup_test.json"
            f.write_text('{"recipes":1,"lines":1}', encoding="utf-8")
            return {"backup_path": str(f), "recipes_count": 1, "lines_count": 1}

        monkeypatch.setattr("vhp_linux.recipe_writer.backup_recipes_snapshot", fake_backup)

        inspect_seq = iter(
            [
                # Pasca tambah bahan baru (kedua baris ada)
                {
                    "recipe_no": 103015,
                    "lines": [
                        {"h-recid": 9001, "artnr": 1107023, "menge": 150.0},
                        {"h-recid": 9002, "artnr": 1107628, "menge": 150.0},
                    ],
                },
                # Pasca hapus bahan lama (hanya bahan baru tersisa)
                {
                    "recipe_no": 103015,
                    "lines": [{"h-recid": 9002, "artnr": 1107628, "menge": 150.0}],
                },
            ]
        )
        monkeypatch.setattr("vhp_linux.recipe_writer.inspect_recipe_live", lambda _c, _s, _rno: next(inspect_seq))

        def fake_call_write(_s, proc, _params, **_kw):
            called_procs.append(proc)
            if proc == "ins-rezept-create-rezlinbl.p":
                return {"warn-flag": 0, "vk-preis": 19246.86, "s-rezlin": [{"h-recid": 9002, "artnr": 1107628}]}
            return {}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_call_write)

        res_apply = apply_ingredient_replacements(
            conn,
            s_on,
            [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628}],
            dry_run=False,
            backup_dir=backup_dir,
        )
        assert res_apply["dry_run"] is False
        assert res_apply["applied_count"] == 1
        assert called_procs == ["ins-rezept-create-rezlinbl.p", "chg-rezeipt-btn-delbl.p"]
        assert Path(res_apply["audit_log_path"]).is_file()

        # 3. Pengaman anti-kosong: bila pasca tambah bahan baru tidak muncul di verifikasi live, HAPUS dibatalkan!
        called_procs.clear()
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, _rno: {"recipe_no": 103015, "lines": [{"h-recid": 9001, "artnr": 1107023, "menge": 150.0}]},
        )
        with pytest.raises(RuntimeError, match="verifikasi pasca-tambah"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628}],
                dry_run=False,
                backup_dir=backup_dir,
            )
        assert called_procs == ["ins-rezept-create-rezlinbl.p"]
    finally:
        conn.close()


def test_wire_contracts_match_openedge_rcode_for_backup_prepare_chg_and_lock_release():
    # 1. dump-h-rezlinbl.p wire order: betriebsnr(INT) sebelum recipe-flag(LOG) dan lostfact(DEC)
    assert [(c["name"], c["type"]) for c in _T_H_REZLIN_COLS] == [
        ("artnrrezept", "INTEGER"),
        ("artnrlager", "INTEGER"),
        ("menge", "DECIMAL"),
        ("betriebsnr", "INTEGER"),
        ("recipe-flag", "LOGICAL"),
        ("lostfact", "DECIMAL"),
    ]

    # 2. prepare-chg-rezeipt_1bl.p memiliki 21 parameter (termasuk 2 OUTPUT DECIMAL cost% & poten-sell-price sebelum r-list)
    chg_params = _build_prepare_chg_rezept_params(103015)
    assert len(chg_params) == 21
    assert [(p["name"], p["mode"], p["type"]) for p in chg_params[12:18]] == [
        ("record-use", "OUTPUT", "LOGICAL"),
        ("init-time", "OUTPUT", "INTEGER"),
        ("init-date", "OUTPUT", "DATE"),
        ("cost-persen", "OUTPUT", "DECIMAL"),
        ("poten-sell-price", "OUTPUT", "DECIMAL"),
        ("r-list", "OUTPUT", "TEMP-TABLE"),
    ]

    # 3. check-timebl.p pelepasan lock wajib memakai case-type=2 (DELETE queasy L120) & id-table1=None (? / UNKNOWN)
    rel_params = _build_check_time_release_params(103015, 36000, "2026-12-17")
    assert len(rel_params) == 9
    assert rel_params[0]["name"] == "case-type"
    assert rel_params[0]["value"] == 2
    assert rel_params[2]["name"] == "id-table1"
    assert rel_params[2]["value"] is None
    assert rel_params[3]["name"] == "table-name"
    assert rel_params[3]["value"] == "h-rezept"


def test_apply_resolves_zero_h_recid_respects_record_use_and_releases_own_lock_with_case_type_2(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    backup_dir = tmp_path / "backups"
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.verify_recipe_write_access",
            lambda _c, _s, **_kw: {
                "recipe_write_active": True,
                "slot_53_level": "2",
                "operator": {"userinit": "569", "username": "DEMONTE"},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.plan_ingredient_replacement",
            lambda _c, _s, _reps: [
                {
                    "recipe_no": 103015,
                    "recipe_name": "CARBONARA PASTA",
                    "old_artnr": 1107023,
                    "old_h_recid": 0,  # Sama seperti keluaran live prepare-ins-rezeptbl.p
                    "old_name": "xxx Pasta Spaghetti",
                    "old_qty": 150.0,
                    "new_artnr": 1107628,
                    "new_name": "Spaghetti La Fonte @500gr /pack",
                    "new_qty": 150.0,
                    "new_inhalt": 500.0,
                    "new_lostfact": 0.0,
                    "price_type": 0,
                }
            ],
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.backup_recipes_snapshot",
            lambda _c, _s, out_dir: {"backup_path": str(out_dir / "bak.json"), "recipes_count": 1, "lines_count": 1},
        )

        # Kasus 1: record-use=True (dikunci operator VHP lain) -> wajib batal & DILARANG memanggil check-timebl.p
        calls_locked: list[tuple[str, list[dict[str, Any]]]] = []

        def fake_locked(_s, proc, params, **_kw):
            calls_locked.append((proc, params))
            return {
                "record-use": True,
                "init-time": 41000,
                "init-date": "2026-12-17",
                "s-rezlin": [{"h-recid": 9001, "artnr": 1107023, "recipe-flag": False}],
            }

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_locked)
        with pytest.raises(RuntimeError, match="record-use=true"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628}],
                dry_run=False,
                backup_dir=backup_dir,
            )
        assert [c[0] for c in calls_locked] == ["prepare-chg-rezeipt_1bl.p"]
        assert len(calls_locked[0][1]) == 21

        # Kasus 2: record-use=False -> resolusi h-recid, tambah, verifikasi, hapus, lalu lepas lock dengan case-type=2
        calls_ok: list[tuple[str, list[dict[str, Any]]]] = []
        inspect_seq = iter(
            [
                {
                    "recipe_no": 103015,
                    "lines": [
                        {"h-recid": 0, "artnr": 1107023, "recipe-flag": False},
                        {"h-recid": 9002, "artnr": 1107628, "recipe-flag": False},
                    ],
                },
                {
                    "recipe_no": 103015,
                    "lines": [{"h-recid": 9002, "artnr": 1107628, "recipe-flag": False}],
                },
            ]
        )
        monkeypatch.setattr("vhp_linux.recipe_writer.inspect_recipe_live", lambda _c, _s, _rno: next(inspect_seq))

        def fake_ok(_s, proc, params, **_kw):
            calls_ok.append((proc, params))
            if proc == "prepare-chg-rezeipt_1bl.p":
                return {
                    "record-use": False,
                    "init-time": 41234,
                    "init-date": "2026-12-17",
                    "s-rezlin": [{"h-recid": 9001, "artnr": 1107023, "recipe-flag": False}],
                }
            if proc == "ins-rezept-create-rezlinbl.p":
                return {"warn-flag": 0, "vk-preis": 19246.86, "s-rezlin": []}
            if proc == "check-timebl.p":
                return {"flag-ok": True, "init-time1": 41234, "init-date1": "2026-12-17"}
            return {}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_ok)
        res = apply_ingredient_replacements(
            conn,
            s_on,
            [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628}],
            dry_run=False,
            backup_dir=backup_dir,
        )
        assert res["applied_count"] == 1
        assert res["applied"][0]["resolved_old_h_recid"] == 9001
        assert res["applied"][0]["lock_released"] is True
        assert [c[0] for c in calls_ok] == [
            "prepare-chg-rezeipt_1bl.p",
            "ins-rezept-create-rezlinbl.p",
            "chg-rezeipt-btn-delbl.p",
            "check-timebl.p",
        ]
        # Pastikan pelepasan lock memakai case-type=2, id-table1=None (OpenEdge ?), dan table-name='h-rezept'
        release_params = calls_ok[-1][1]
        assert release_params[0]["value"] == 2
        assert release_params[2]["value"] is None
        assert release_params[3]["value"] == "h-rezept"
        assert release_params[4]["value"] == 41234
        assert release_params[5]["value"] == "2026-12-17"
    finally:
        conn.close()


def test_bridge_blocks_positional_spoofing_on_check_time_and_plan_rejects_edge_cases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    settings = _make_settings(tmp_path, recipe_write_enabled=True)

    # Spoofing positional index 3 (table-name sebenarnya) sambil menyisipkan param palsu bernama 'table-name'
    spoof_params = [
        {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": 2},
        {"name": "id-table", "mode": "INPUT", "type": "INTEGER", "value": 103015},
        {"name": "id-table1", "mode": "INPUT", "type": "INTEGER", "value": 0},
        {"name": "spoof", "mode": "INPUT", "type": "CHARACTER", "value": "gl-jouhdr"},
        {"name": "init-time2", "mode": "INPUT", "type": "INTEGER", "value": 100},
        {"name": "init-date2", "mode": "INPUT", "type": "DATE", "value": "2026-12-17"},
        {"name": "flag-ok", "mode": "OUTPUT", "type": "LOGICAL"},
        {"name": "init-time1", "mode": "OUTPUT", "type": "INTEGER"},
        {"name": "table-name", "mode": "OUTPUT", "type": "CHARACTER", "value": "h-rezept"},
    ]
    spoof_res = run_recipe_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "check-timebl.p",
            "recipe_write_confirmed": True,
            "params": spoof_params,
        },
    )
    assert spoof_res["ok"] is False
    assert spoof_res["error_code"] == "FORBIDDEN_PROCEDURE"

    # Edge cases plan_ingredient_replacement: duplikasi bahan lama di resep & duplikasi permintaan batch & lostfact < 0
    conn = _make_db(tmp_path)
    try:
        with pytest.raises(ValidationError, match="kosong"):
            plan_ingredient_replacement(conn, settings, [])

        monkeypatch.setattr(
            "vhp_linux.recipe_writer._fetch_l_artikel_map",
            lambda _c, _s: {
                1107023: {"artnr": 1107023, "bezeich": "Spaghetti A", "masseinheit": "Pack", "inhalt": 500.0},
                1107628: {"artnr": 1107628, "bezeich": "Spaghetti B", "masseinheit": "Pack", "inhalt": 500.0},
                1107629: {"artnr": 1107629, "bezeich": "Spaghetti C", "masseinheit": "Pack", "inhalt": 500.0},
            },
        )
        # Duplikat baris old_artnr dalam 1 resep -> fail-closed
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, rno: {
                "recipe_no": rno,
                "recipe_name": "CARBONARA",
                "price_type": 0,
                "lines": [
                    {"h-recid": 0, "artnr": 1107023, "menge": 100.0, "lostfact": 0.0, "recipe-flag": False},
                    {"h-recid": 0, "artnr": 1107023, "menge": 50.0, "lostfact": 0.0, "recipe-flag": False},
                ],
            },
        )
        with pytest.raises(ValidationError, match="lebih dari 1 baris"):
            plan_ingredient_replacement(
                conn, settings, [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628}]
            )

        # Single line, tapi duplikat permintaan pada batch atau lostfact negatif -> fail-closed
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, rno: {
                "recipe_no": rno,
                "recipe_name": "CARBONARA",
                "price_type": 0,
                "lines": [
                    {"h-recid": 0, "artnr": 1107023, "menge": 100.0, "lostfact": 0.0, "recipe-flag": False},
                ],
            },
        )
        with pytest.raises(ValidationError, match="duplikat"):
            plan_ingredient_replacement(
                conn,
                settings,
                [
                    {"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628},
                    {"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107629},
                ],
            )
        with pytest.raises(ValidationError, match="new_lostfact"):
            plan_ingredient_replacement(
                conn,
                settings,
                [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628, "new_lostfact": -1.0}],
            )
    finally:
        conn.close()


def test_env_files_and_daily_sync_worker_isolation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from vhp_linux.cloud_client import get_cloud_connection_status
    from vhp_linux.db import bootstrap_from_windows_vhp

    # 1. Status konektor cloud melaporkan cloud_recipe_write_enabled sambil mempertahankan cloud_readonly_enforced=True
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    bootstrap_from_windows_vhp(s_on, force=False)
    conn = connect_db(s_on.db_path)
    try:
        st = get_cloud_connection_status(conn, s_on, probe_tcp=False)
        assert st["cloud_readonly_enforced"] is True
        assert st["cloud_recipe_write_enabled"] is True
    finally:
        conn.close()

    # 2. Jika berkas .env.local dan .env.development.local ada di workspace, keduanya wajib mengaktifkan
    #    VHP_CLOUD_RECIPE_WRITE_ENABLED=true, mempertahankan VHP_CLOUD_READONLY=true, dan menyertakan userinit.
    for env_name in (".env.local", ".env.development.local"):
        ef = WORKSPACE_ROOT / env_name
        if not ef.is_file():
            continue
        cfg = load_settings(env_file=ef, data_dir=tmp_path / f"data_{env_name}")
        assert cfg.cloud_readonly is True
        assert cfg.cloud_recipe_write_enabled is True
        assert cfg.cloud_credentials_configured is True
        assert cfg.cloud_userinit != ""
        pub = cfg.public_dict()
        assert cfg.cloud_password not in json.dumps(pub)

    # 3. Worker sinkronisasi harian wajib mengunci VHP_CLOUD_RECIPE_WRITE_ENABLED="false" dan menimpa .env.local saat runtime
    worker_src = (WORKSPACE_ROOT / "scripts" / "ops" / "vhp-cloud-sync-worker.py").read_text(encoding="utf-8")
    assert 'os.environ["VHP_CLOUD_RECIPE_WRITE_ENABLED"] = "false"' in worker_src
    env_local = WORKSPACE_ROOT / ".env.local"
    if env_local.is_file():
        monkeypatch.setenv("VHP_CLOUD_RECIPE_WRITE_ENABLED", "false")
        worker_cfg = load_settings(env_file=env_local, data_dir=tmp_path / "data_worker_iso")
        assert worker_cfg.cloud_readonly is True
        assert worker_cfg.cloud_recipe_write_enabled is False


def test_bridge_hardening_and_plan_validation_for_lostfact_inhalt_and_malformed_specs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    settings = _make_settings(tmp_path, recipe_write_enabled=True)

    # 1. Java bridge menolak case-type non-numerik dan mode/type spoofing pada check-timebl.p sebagai FORBIDDEN_PROCEDURE
    for bad_case in (
        {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "value": "abc"},
        {"name": "case-type", "mode": "OUTPUT", "type": "INTEGER", "value": 2},
        {"name": "case-type", "mode": "INPUT", "type": "CHARACTER", "value": "2"},
    ):
        params = _build_check_time_release_params(103015, 36000, "2026-12-17")
        params[0] = bad_case
        res = run_recipe_bridge(
            settings,
            {
                "action": "guard-check",
                "procedure": "check-timebl.p",
                "recipe_write_confirmed": True,
                "params": params,
            },
        )
        assert res["ok"] is False
        assert res["error_code"] == "FORBIDDEN_PROCEDURE"

    # 2. Java bridge menolak INPUT TEMP-TABLE s-rezlin bila bukan pada posisi 0 atau bukan mode INPUT
    bad_tt_pos = run_recipe_bridge(
        settings,
        {
            "action": "guard-check",
            "procedure": "mk-rezept-create-new-recipebl.p",
            "recipe_write_confirmed": True,
            "params": [
                {"name": "h-artnr", "mode": "INPUT", "type": "INTEGER", "value": 103015},
                {"name": "s-rezlin", "mode": "INPUT", "type": "TEMP-TABLE", "columns": [], "rows": []},
            ],
        },
    )
    assert bad_tt_pos["ok"] is False
    assert bad_tt_pos["error_code"] == "FORBIDDEN_PROCEDURE"

    # 3. plan_ingredient_replacement menolak non-list, non-dict, bool/string, inhalt<=0, lostfact>=100, dan NaN
    conn = _make_db(tmp_path)
    try:
        with pytest.raises(ValidationError, match="array JSON"):
            plan_ingredient_replacement(conn, settings, {"recipe_no": 103015})  # type: ignore[arg-type]

        monkeypatch.setattr(
            "vhp_linux.recipe_writer._fetch_l_artikel_map",
            lambda _c, _s: {
                1107023: {"artnr": 1107023, "bezeich": "Spaghetti A", "masseinheit": "Pack", "inhalt": 500.0},
                1107628: {"artnr": 1107628, "bezeich": "Spaghetti B", "masseinheit": "Pack", "inhalt": 500.0},
                1107998: {"artnr": 1107998, "bezeich": "Broken Zero Inhalt", "masseinheit": "Pack", "inhalt": 0.0},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, rno: {
                "recipe_no": rno,
                "recipe_name": "CARBONARA",
                "price_type": 0,
                "lines": [
                    {"h-recid": 0, "artnr": 1107023, "menge": 150.0, "lostfact": 0.0, "recipe-flag": False},
                ],
            },
        )
        with pytest.raises(ValidationError, match="objek JSON"):
            plan_ingredient_replacement(conn, settings, ["invalid"])  # type: ignore[list-item]
        with pytest.raises(ValidationError, match="recipe_no"):
            plan_ingredient_replacement(
                conn, settings, [{"recipe_no": True, "old_artnr": 1107023, "new_artnr": 1107628}]
            )
        with pytest.raises(ValidationError, match="recipe_no"):
            plan_ingredient_replacement(
                conn, settings, [{"recipe_no": "abc", "old_artnr": 1107023, "new_artnr": 1107628}]
            )
        with pytest.raises(ValidationError, match="inhalt"):
            plan_ingredient_replacement(
                conn,
                settings,
                [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107998, "new_qty": 150.0}],
            )
        for bad_lf in (100.0, 120.0, float("nan"), float("inf")):
            with pytest.raises(ValidationError, match="new_lostfact"):
                plan_ingredient_replacement(
                    conn,
                    settings,
                    [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628, "new_lostfact": bad_lf}],
                )
    finally:
        conn.close()


def test_apply_fail_closed_post_delete_preserves_primary_error_writes_partial_audit_and_cli_bootstraps_fresh_db(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    from vhp_linux.recipe_writer import _main

    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.verify_recipe_write_access",
            lambda _c, _s, **_kw: {
                "recipe_write_active": True,
                "slot_53_level": "2",
                "operator": {"userinit": "569", "username": "DEMONTE"},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.backup_recipes_snapshot",
            lambda _c, _s, out_dir: {"backup_path": str(out_dir / "bak.json"), "recipes_count": 2, "lines_count": 4},
        )

        # 1. Fail-closed bila verifikasi pasca-hapus masih melihat bahan lama + audit parsial tetap tertulis
        backup_dir_1 = tmp_path / "bak1"
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.plan_ingredient_replacement",
            lambda _c, _s, _reps: [
                {
                    "recipe_no": 103015,
                    "recipe_name": "CARBONARA",
                    "old_artnr": 1107023,
                    "old_h_recid": 9001,
                    "old_name": "Old A",
                    "old_qty": 150.0,
                    "new_artnr": 1107628,
                    "new_name": "New A",
                    "new_qty": 150.0,
                    "new_inhalt": 500.0,
                    "new_lostfact": 0.0,
                    "price_type": 0,
                },
                {
                    "recipe_no": 103016,
                    "recipe_name": "BOLOGNESE",
                    "old_artnr": 1107023,
                    "old_h_recid": 9010,
                    "old_name": "Old A",
                    "old_qty": 150.0,
                    "new_artnr": 1107628,
                    "new_name": "New A",
                    "new_qty": 150.0,
                    "new_inhalt": 500.0,
                    "new_lostfact": 0.0,
                    "price_type": 0,
                },
            ],
        )
        inspect_seq = iter(
            [
                # Item 1 berhasil penuh
                {"recipe_no": 103015, "lines": [{"artnr": 1107023}, {"artnr": 1107628}]},
                {"recipe_no": 103015, "lines": [{"artnr": 1107628}]},
                # Item 2: tambah berhasil, tetapi pasca-hapus baris lama masih tersisa!
                {"recipe_no": 103016, "lines": [{"artnr": 1107023}, {"artnr": 1107628}]},
                {"recipe_no": 103016, "lines": [{"artnr": 1107023}, {"artnr": 1107628}]},
            ]
        )
        monkeypatch.setattr("vhp_linux.recipe_writer.inspect_recipe_live", lambda _c, _s, _rno: next(inspect_seq))
        monkeypatch.setattr(
            "vhp_linux.recipe_writer._call_recipe_write_proc",
            lambda _s, proc, _params, **_kw: {"warn-flag": 0} if proc == "ins-rezept-create-rezlinbl.p" else {},
        )
        with pytest.raises(RuntimeError, match="Gagal verifikasi pasca-hapus"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [
                    {"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628},
                    {"recipe_no": 103016, "old_artnr": 1107023, "new_artnr": 1107628},
                ],
                dry_run=False,
                backup_dir=backup_dir_1,
            )
        audit_files = list(backup_dir_1.glob("audit_vhp_recipes_*.json"))
        assert len(audit_files) == 1
        audit_data = json.loads(audit_files[0].read_text(encoding="utf-8"))
        assert audit_data["status"] == "failed"
        assert audit_data["applied_count"] == 1
        assert "Gagal verifikasi pasca-hapus" in str(audit_data["error"])

        # 2. Primary exception tidak tertimpa bila pelepasan lock check-timebl.p juga gagal di finally
        backup_dir_2 = tmp_path / "bak2"
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.plan_ingredient_replacement",
            lambda _c, _s, _reps: [
                {
                    "recipe_no": 103015,
                    "recipe_name": "CARBONARA",
                    "old_artnr": 1107023,
                    "old_h_recid": 0,
                    "old_name": "Old A",
                    "old_qty": 150.0,
                    "new_artnr": 1107628,
                    "new_name": "New A",
                    "new_qty": 150.0,
                    "new_inhalt": 500.0,
                    "new_lostfact": 0.0,
                    "price_type": 0,
                }
            ],
        )

        def fake_double_fail(_s, proc, _params, **_kw):
            if proc == "prepare-chg-rezeipt_1bl.p":
                return {
                    "record-use": False,
                    "init-time": 42000,
                    "init-date": "2026-12-17",
                    "s-rezlin": [{"h-recid": 9001, "artnr": 1107023, "recipe-flag": False}],
                }
            if proc == "ins-rezept-create-rezlinbl.p":
                raise RuntimeError("PRIMARY_ADD_FAILURE")
            if proc == "check-timebl.p":
                raise RuntimeError("SECONDARY_UNLOCK_FAILURE")
            return {}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_double_fail)
        with pytest.raises(RuntimeError) as exc_info:
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 103015, "old_artnr": 1107023, "new_artnr": 1107628}],
                dry_run=False,
                backup_dir=backup_dir_2,
            )
        assert "PRIMARY_ADD_FAILURE" in str(exc_info.value)
        assert "SECONDARY_UNLOCK_FAILURE" in str(exc_info.value)
        assert isinstance(exc_info.value.__cause__, RuntimeError)

        # 3. CLI _main() mem-bootstrap DB SQLite baru sehingga rea_cloud_procedures selalu tersedia
        fresh_db = tmp_path / "fresh_cli" / "vhp_linux.db"
        fresh_settings = load_settings(
            vhp_source_dir=WORKSPACE_ROOT,
            data_dir=tmp_path / "fresh_cli",
            db_path=fresh_db,
            env_file=tmp_path / "no-such.env",
            vhp_cloud_userinit="569",
            vhp_cloud_username="demon",
            vhp_cloud_password="test-only-password",
            vhp_cloud_recipe_write_enabled=True,
        )
        monkeypatch.setattr("vhp_linux.recipe_writer.load_settings", lambda **_kw: fresh_settings)

        def fake_verify_checks_table(cli_conn, _s, **_kw):
            cnt = int(cli_conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures").fetchone()[0])
            assert cnt > 0
            return {"recipe_write_active": True, "rea_cloud_procedures_count": cnt}

        monkeypatch.setattr("vhp_linux.recipe_writer.verify_recipe_write_access", fake_verify_checks_table)
        rc = _main(["preflight", "--probe-recipe", "0"])
        assert rc == 0
        out_json = json.loads(capsys.readouterr().out)
        assert out_json["recipe_write_active"] is True
        assert out_json["rea_cloud_procedures_count"] > 0
    finally:
        conn.close()


def test_anti_stock_minus_gate_blocks_hotel_deficit_and_store_minus_before_apply(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from vhp_linux.recipe_writer import evaluate_anti_stock_minus_gate

    snapshot = {
        "store_balances": {
            "bar": {"2201124": 6.0, "2201116": 7.0},
            "dbc": {"2201124": 16.0, "2201116": -4.0, "1109068": 0.0},
            "kitchen": {"1109068": 7.78, "1109044": 1.0},
        },
        "preview_consumption": [
            # Jack Daniel: 750ml/700ml = 5.357142857 in bar, 4.285714286 in dbc; after menge 750->700 => 5.0 and 4.0
            {"old_artnr": 2201011, "store": "bar", "qty_consumed": 5.0 * (750.0 / 700.0)},
            {"old_artnr": 2201011, "store": "dbc", "qty_consumed": 4.0 * (750.0 / 700.0)},
            # Chivas 12: defisit fisik hotel (-5 Btl)
            {"old_artnr": 2201010, "store": "bar", "qty_consumed": 3.0},
            {"old_artnr": 2201010, "store": "dbc", "qty_consumed": 5.0},
            # Chicken Nugget: salah gudang (dbc -2.3, kitchen +5.88, hotel +3.58)
            {"old_artnr": 1109010, "store": "kitchen", "qty_consumed": 1.9},
            {"old_artnr": 1109010, "store": "dbc", "qty_consumed": 2.3},
            # Target bersama kumulatif: 1109009 (inhalt 250->200) + 1102023 (inhalt 1000->200) -> 1109044 di kitchen
            {"old_artnr": 1109009, "store": "kitchen", "qty_consumed": 0.48},
            {"old_artnr": 1102023, "store": "kitchen", "qty_consumed": 0.12},
        ],
    }

    # 1. Jack Daniel (menge 750->700) + spirit proaktif tanpa konsumsi preview -> LULUS 100%
    gate_ok = evaluate_anti_stock_minus_gate(
        [
            {
                "recipe_no": 804002,
                "old_artnr": 2201011,
                "new_artnr": 2201124,
                "old_inhalt": 700.0,
                "new_inhalt": 700.0,
                "old_qty": 750.0,
                "new_qty": 700.0,
            },
            {
                "recipe_no": 804017,
                "old_artnr": 2201007,
                "new_artnr": 2201128,
                "old_inhalt": 750.0,
                "new_inhalt": 700.0,
                "old_qty": 750.0,
                "new_qty": 700.0,
            },
        ],
        snapshot,
    )
    assert gate_ok["passed"] is True
    assert gate_ok["blocked_count"] == 0
    assert gate_ok["held_count"] == 0
    bar_row = next(r for r in gate_ok["evaluations"] if r["new_artnr"] == 2201124 and r["store"] == "bar")
    assert bar_row["store_after"] == pytest.approx(1.0, abs=1e-4)

    # 2. Chivas 12 (defisit fisik hotel) -> BLOCK_HOTEL_DEFICIT
    gate_block = evaluate_anti_stock_minus_gate(
        [
            {
                "recipe_no": 804001,
                "old_artnr": 2201010,
                "new_artnr": 2201116,
                "old_inhalt": 750.0,
                "new_inhalt": 750.0,
                "old_qty": 750.0,
                "new_qty": 750.0,
            }
        ],
        snapshot,
    )
    assert gate_block["passed"] is False
    assert gate_block["blocked_count"] == 2
    assert {r["store"] for r in gate_block["blocked"]} == {"bar", "dbc"}
    assert all(r["status"] == "BLOCK_HOTEL_DEFICIT" for r in gate_block["blocked"])
    assert all(r["hotel_after"] == pytest.approx(-5.0, abs=1e-4) for r in gate_block["blocked"])

    # 2b. Defisit fisik hotel meskipun store sasaran sendiri masih positif (dbc -5, bar +3 -> bar -1 = +2, hotel -3) -> WAJIB BLOCK_HOTEL_DEFICIT!
    hotel_def_snapshot = {
        "store_balances": {
            "bar": {"2201999": 3.0},
            "dbc": {"2201999": -5.0},
        },
        "preview_consumption": [
            {"old_artnr": 2201888, "store": "bar", "qty_consumed": 1.0},
        ],
    }
    gate_hotel_def_only = evaluate_anti_stock_minus_gate(
        [
            {
                "recipe_no": 809999,
                "old_artnr": 2201888,
                "new_artnr": 2201999,
                "old_inhalt": 750.0,
                "new_inhalt": 750.0,
                "old_qty": 750.0,
                "new_qty": 750.0,
            }
        ],
        hotel_def_snapshot,
    )
    assert gate_hotel_def_only["passed"] is False
    assert gate_hotel_def_only["blocked_count"] == 1
    assert gate_hotel_def_only["blocked"][0]["status"] == "BLOCK_HOTEL_DEFICIT"
    assert gate_hotel_def_only["blocked"][0]["store_after"] == pytest.approx(2.0, abs=1e-4)
    assert gate_hotel_def_only["blocked"][0]["hotel_after"] == pytest.approx(-3.0, abs=1e-4)

    # 3. Chicken Nugget (salah gudang, hotel surplus) -> HOLD_STORE_MINUS
    gate_hold = evaluate_anti_stock_minus_gate(
        [
            {
                "recipe_no": 100173,
                "old_artnr": 1109010,
                "new_artnr": 1109068,
                "old_inhalt": 1000.0,
                "new_inhalt": 1000.0,
                "old_qty": 1000.0,
                "new_qty": 1000.0,
            }
        ],
        snapshot,
    )
    assert gate_hold["passed"] is False
    assert gate_hold["held_count"] == 1
    assert gate_hold["held"][0]["status"] == "HOLD_STORE_MINUS"
    assert gate_hold["held"][0]["store"] == "dbc"
    assert gate_hold["held"][0]["store_after"] == pytest.approx(-2.3, abs=1e-4)
    assert gate_hold["held"][0]["hotel_after"] == pytest.approx(3.58, abs=1e-4)

    # 4. Target bersama kumulatif (0.48 * 250/200 = 0.60) + (0.12 * 1000/200 = 0.60) = 1.20 > 1.00 -> minus kumulatif!
    gate_cum = evaluate_anti_stock_minus_gate(
        [
            {
                "recipe_no": 103015,
                "old_artnr": 1109009,
                "new_artnr": 1109044,
                "old_inhalt": 250.0,
                "new_inhalt": 200.0,
                "old_qty": 30.0,
                "new_qty": 30.0,
            },
            {
                "recipe_no": 110006,
                "old_artnr": 1102023,
                "new_artnr": 1109044,
                "old_inhalt": 1000.0,
                "new_inhalt": 200.0,
                "old_qty": 20.0,
                "new_qty": 20.0,
            },
        ],
        snapshot,
    )
    assert gate_cum["passed"] is False
    assert gate_cum["blocked_count"] == 1
    assert gate_cum["blocked"][0]["store_after"] == pytest.approx(-0.2, abs=1e-4)

    # 5. apply_ingredient_replacements(--apply) wajib menolak sebelum backup/write bila stock_gate gagal
    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    backup_called = False
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.verify_recipe_write_access",
            lambda _c, _s, **_kw: {
                "recipe_write_active": True,
                "slot_53_level": "2",
                "operator": {"userinit": "569", "username": "DEMONTE"},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.plan_ingredient_replacement",
            lambda _c, _s, _reps: [
                {
                    "recipe_no": 804001,
                    "recipe_name": "CHIVAS REGAL 12",
                    "old_artnr": 2201010,
                    "old_h_recid": 9001,
                    "old_name": "Chivas Old",
                    "old_qty": 750.0,
                    "old_inhalt": 750.0,
                    "new_artnr": 2201116,
                    "new_name": "Chivas CK6",
                    "new_qty": 750.0,
                    "new_inhalt": 750.0,
                    "new_lostfact": 0.0,
                    "price_type": 0,
                }
            ],
        )

        def fail_if_backup(*_a, **_kw):
            nonlocal backup_called
            backup_called = True
            raise AssertionError("Backup tidak boleh dijalankan bila Gerbang Anti-Stok-Minus menolak batch!")

        monkeypatch.setattr("vhp_linux.recipe_writer.backup_recipes_snapshot", fail_if_backup)
        with pytest.raises(ValidationError, match="Gerbang Anti-Stok-Minus"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 804001, "old_artnr": 2201010, "new_artnr": 2201116}],
                dry_run=False,
                stock_gate_snapshot=snapshot,
            )
        assert backup_called is False
    finally:
        conn.close()


def test_anti_stock_minus_gate_allow_store_minus_checks_vhp_hotel_balance_and_blocks_deficits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    from vhp_linux.recipe_writer import _main, evaluate_anti_stock_minus_gate

    snapshot = {
        "store_balances": {
            "dbc": {"1109068": 0.0, "2201116": -4.0, "2201900": 2.0},
            "kitchen": {"1109068": 7.78},
            "bar": {"2201116": 7.0},
        },
        # Saldo bersih VHP se-hotel (l-bestand - out_vhp terposting):
        # - 1109068: surplus +7.78 (boleh minus sementara di dbc selama VHP se-hotel >= 0)
        # - 2201116: +3.0 (defisit -5.0 setelah OUT 8.0 -> WAJIB BLOKIR)
        # - 2201900: 0.0 di VHP walau /data-sheets punya opening_mismatch +2.0 -> WAJIB BLOKIR!
        "vhp_hotel_balances": {
            "1109068": 7.78,
            "2201116": 3.0,
            "2201900": 0.0,
        },
        "preview_consumption": [
            {"old_artnr": 1109010, "store": "kitchen", "qty_consumed": 1.9},
            {"old_artnr": 1109010, "store": "dbc", "qty_consumed": 2.3},
            {"old_artnr": 2201010, "store": "bar", "qty_consumed": 3.0},
            {"old_artnr": 2201010, "store": "dbc", "qty_consumed": 5.0},
            {"old_artnr": 2201800, "store": "dbc", "qty_consumed": 0.5},
        ],
    }

    # 1. allow_store_minus=True meluluskan salah gudang (dbc -2.3) selama VHP & sheet se-hotel surplus (+3.58 >= 0)
    gate_warn = evaluate_anti_stock_minus_gate(
        [
            {
                "recipe_no": 100173,
                "old_artnr": 1109010,
                "new_artnr": 1109068,
                "old_inhalt": 1000.0,
                "new_inhalt": 1000.0,
                "old_qty": 100.0,
                "new_qty": 100.0,
            }
        ],
        snapshot,
        allow_store_minus=True,
    )
    assert gate_warn["passed"] is True
    assert gate_warn["allow_store_minus"] is True
    assert gate_warn["blocked_count"] == 0
    assert gate_warn["held_count"] == 0
    assert gate_warn["store_minus_warning_count"] == 1
    warn_row = gate_warn["store_minus_warnings"][0]
    assert warn_row["status"] == "WARN_STORE_MINUS"
    assert warn_row["store"] == "dbc"
    assert warn_row["store_after"] == pytest.approx(-2.3, abs=1e-4)
    assert warn_row["hotel_after"] == pytest.approx(3.58, abs=1e-4)
    assert warn_row["vhp_hotel_after"] == pytest.approx(3.58, abs=1e-4)

    # 2. allow_store_minus=True TETAP MEMBLOKIR defisit hotel (Chivas 12: -5.0)
    gate_block_chivas = evaluate_anti_stock_minus_gate(
        [
            {
                "recipe_no": 804001,
                "old_artnr": 2201010,
                "new_artnr": 2201116,
                "old_inhalt": 750.0,
                "new_inhalt": 750.0,
                "old_qty": 750.0,
                "new_qty": 750.0,
            }
        ],
        snapshot,
        allow_store_minus=True,
    )
    assert gate_block_chivas["passed"] is False
    assert gate_block_chivas["blocked_count"] == 2
    assert all(r["status"] == "BLOCK_HOTEL_DEFICIT" for r in gate_block_chivas["blocked"])

    # 3. allow_store_minus=True WAJIB MEMBLOKIR bila VHP se-hotel minus walau /data-sheets tampak positif (opening_mismatch)
    gate_block_vhp = evaluate_anti_stock_minus_gate(
        [
            {
                "recipe_no": 809001,
                "old_artnr": 2201800,
                "new_artnr": 2201900,
                "old_inhalt": 700.0,
                "new_inhalt": 700.0,
                "old_qty": 30.0,
                "new_qty": 30.0,
            }
        ],
        snapshot,
        allow_store_minus=True,
    )
    assert gate_block_vhp["passed"] is False
    assert gate_block_vhp["blocked_count"] == 1
    assert gate_block_vhp["blocked"][0]["status"] == "BLOCK_HOTEL_DEFICIT"
    assert gate_block_vhp["blocked"][0]["hotel_after"] == pytest.approx(1.5, abs=1e-4)
    assert gate_block_vhp["blocked"][0]["vhp_hotel_after"] == pytest.approx(-0.5, abs=1e-4)

    # 4. allow_store_minus=True tanpa stock_gate_snapshot wajib gagal cepat (fail-closed)
    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    try:
        with pytest.raises(ValidationError, match="stock-gate"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 100173, "old_artnr": 1109010, "new_artnr": 1109068}],
                dry_run=True,
                stock_gate_snapshot=None,
                allow_store_minus=True,
            )

        # 5. CLI --allow-store-minus meneruskan flag ke apply_ingredient_replacements
        spec_file = tmp_path / "spec.json"
        snap_file = tmp_path / "snap.json"
        spec_file.write_text(
            json.dumps([{"recipe_no": 100173, "old_artnr": 1109010, "new_artnr": 1109068}]),
            encoding="utf-8",
        )
        snap_file.write_text(json.dumps(snapshot), encoding="utf-8")

        captured: dict[str, Any] = {}
        monkeypatch.setattr("vhp_linux.recipe_writer.load_settings", lambda **_kw: s_on)
        monkeypatch.setattr("vhp_linux.recipe_writer.bootstrap_from_windows_vhp", lambda *_a, **_kw: None)

        def fake_apply(_c, _s, _spec, **kw):
            captured.update(kw)
            return {"dry_run": True, "allow_store_minus": kw.get("allow_store_minus")}

        monkeypatch.setattr("vhp_linux.recipe_writer.apply_ingredient_replacements", fake_apply)
        rc = _main(
            [
                "replace",
                "--spec",
                str(spec_file),
                "--stock-gate",
                str(snap_file),
                "--allow-store-minus",
            ]
        )
        assert rc == 0
        assert captured["allow_store_minus"] is True
        out_json = json.loads(capsys.readouterr().out)
        assert out_json["allow_store_minus"] is True
    finally:
        conn.close()


def test_anti_stock_minus_gate_rejects_missing_vhp_nonfinite_and_routes_split_recipes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from vhp_linux.recipe_writer import evaluate_anti_stock_minus_gate

    base_plan = [
        {
            "recipe_no": 809001,
            "old_artnr": 2201800,
            "new_artnr": 2201900,
            "old_inhalt": 700.0,
            "new_inhalt": 700.0,
            "old_qty": 30.0,
            "new_qty": 30.0,
        }
    ]

    # 1. allow_store_minus=True WAJIB gagal cepat bila vhp_hotel_balances tidak ada (Zero Fallback anti opening_mismatch)
    snap_missing_vhp = {
        "store_balances": {"dbc": {"2201900": 2.0}},
        "preview_consumption": [{"old_artnr": 2201800, "store": "dbc", "qty_consumed": 0.5}],
    }
    with pytest.raises(ValidationError, match="vhp_hotel_balances"):
        evaluate_anti_stock_minus_gate(base_plan, snap_missing_vhp, allow_store_minus=True)

    # 2. Nilai non-finite (NaN / inf), bool, atau qty negatif pada snapshot WAJIB ditolak (bukan diam-diam PASS!)
    bad_snapshots = [
        {
            "store_balances": {"dbc": {"2201900": float("nan")}},
            "vhp_hotel_balances": {"2201900": 2.0},
            "preview_consumption": [{"old_artnr": 2201800, "store": "dbc", "qty_consumed": 0.5}],
        },
        {
            "store_balances": {"dbc": {"2201900": 2.0}},
            "vhp_hotel_balances": {"2201900": float("nan")},
            "preview_consumption": [{"old_artnr": 2201800, "store": "dbc", "qty_consumed": 0.5}],
        },
        {
            "store_balances": {"dbc": {"2201900": True}},
            "vhp_hotel_balances": {"2201900": 2.0},
            "preview_consumption": [{"old_artnr": 2201800, "store": "dbc", "qty_consumed": 0.5}],
        },
        {
            "store_balances": {"dbc": {"2201900": 2.0}},
            "vhp_hotel_balances": {"2201900": 2.0},
            "preview_consumption": [{"old_artnr": 2201800, "store": "dbc", "qty_consumed": float("nan")}],
        },
        {
            "store_balances": {"dbc": {"2201900": 2.0}},
            "vhp_hotel_balances": {"2201900": 2.0},
            "preview_consumption": [{"old_artnr": 2201800, "store": "dbc", "qty_consumed": -1.0}],
        },
    ]
    for bad_snap in bad_snapshots:
        with pytest.raises(ValidationError):
            evaluate_anti_stock_minus_gate(base_plan, bad_snap, allow_store_minus=True)

    # 3. Split 1 old_artnr -> 2 new_artnr per recipe_no (#103001 -> 1107070, #103025 -> 1107610):
    #    jika preview_consumption menyertakan recipe_no, tidak boleh memunculkan peringatan hantu 1107070@dbc!
    split_plan = [
        {
            "recipe_no": 103001,
            "old_artnr": 1107839,
            "new_artnr": 1107070,
            "old_inhalt": 170.0,
            "new_inhalt": 1000.0,
            "old_qty": 10.0,
            "new_qty": 10.0,
        },
        {
            "recipe_no": 103025,
            "old_artnr": 1107839,
            "new_artnr": 1107610,
            "old_inhalt": 170.0,
            "new_inhalt": 5700.0,
            "old_qty": 40.0,
            "new_qty": 40.0,
        },
    ]
    split_snap = {
        "store_balances": {
            "kitchen": {"1107070": 5.5, "1107610": 3.91},
            "dbc": {"1107070": 0.0, "1107610": 0.17},
        },
        "vhp_hotel_balances": {"1107070": 9.32, "1107610": 5.68},
        "preview_consumption": [
            {"recipe_no": 103001, "old_artnr": 1107839, "store": "kitchen", "qty_consumed": 10.0 / 170.0},
            {"recipe_no": 103025, "old_artnr": 1107839, "store": "dbc", "qty_consumed": 40.0 / 170.0},
        ],
    }
    split_gate = evaluate_anti_stock_minus_gate(split_plan, split_snap, allow_store_minus=True)
    assert split_gate["passed"] is True
    assert split_gate["evaluated_pairs"] == 2
    assert split_gate["store_minus_warning_count"] == 0
    assert {(e["new_artnr"], e["store"]) for e in split_gate["evaluations"]} == {
        (1107070, "kitchen"),
        (1107610, "dbc"),
    }

    # 4. Pesan penolakan apply_ingredient_replacements WAJIB menyertakan vhp_hotel saat diblokir oleh defisit VHP
    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.verify_recipe_write_access",
            lambda _c, _s, **_kw: {"recipe_write_active": True, "slot_53_level": "2", "operator": {"userinit": "569"}},
        )
        monkeypatch.setattr("vhp_linux.recipe_writer.plan_ingredient_replacement", lambda _c, _s, _r: base_plan)
        snap_vhp_def = {
            "store_balances": {"dbc": {"2201900": 2.0}},
            "vhp_hotel_balances": {"2201900": 0.0},
            "preview_consumption": [{"old_artnr": 2201800, "store": "dbc", "qty_consumed": 0.5}],
        }
        with pytest.raises(ValidationError, match=r"vhp_hotel=-0\.5"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 809001, "old_artnr": 2201800, "new_artnr": 2201900}],
                dry_run=False,
                stock_gate_snapshot=snap_vhp_def,
                allow_store_minus=True,
            )
    finally:
        conn.close()


def test_plan_ingredient_replacement_blocks_any_menge_modification(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, rno: {
                "recipe_no": rno,
                "recipe_name": "JACK DANIELS",
                "katnr": 804,
                "katbezeich": "BY BOTTLE",
                "portion": 1,
                "price_type": 0,
                "lines": [
                    {
                        "h-recid": 0,
                        "artnr": 2201011,
                        "bezeich": "Jack Daniel 700Ml",
                        "masseinheit": "Btl",
                        "inhalt": 700.0,
                        "menge": 750.0,
                        "lostfact": 0.0,
                        "recipe-flag": False,
                    }
                ],
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer._fetch_l_artikel_map",
            lambda _c, _s: {
                2201011: {"artnr": 2201011, "bezeich": "Jack Daniel 700Ml", "masseinheit": "Btl", "inhalt": 700.0},
                2201124: {"artnr": 2201124, "bezeich": "Jack Daniel CK6 700ml", "masseinheit": "Btl", "inhalt": 700.0},
                2201203: {"artnr": 2201203, "bezeich": "Syrup Monin 700Ml", "masseinheit": "Btl", "inhalt": 1000.0},
            },
        )

        # Mengubah menge (750 -> 700) pada satuan/isi sama WAJIB ditolak keras (aturan pemilik)
        with pytest.raises(ValidationError, match="dilarang mengubah takaran/isi"):
            plan_ingredient_replacement(
                conn,
                s_on,
                [{"recipe_no": 804002, "old_artnr": 2201011, "new_artnr": 2201124, "new_qty": 700.0}],
            )

        # Mengubah menge saat inhalt berbeda juga WAJIB ditolak keras
        with pytest.raises(ValidationError, match="dilarang mengubah takaran/isi"):
            plan_ingredient_replacement(
                conn,
                s_on,
                [{"recipe_no": 804002, "old_artnr": 2201011, "new_artnr": 2201203, "new_qty": 700.0}],
            )

        # Mempertahankan menge identik (750 -> 750) diterima meski inhalt master barang berbeda
        ok_plan = plan_ingredient_replacement(
            conn,
            s_on,
            [{"recipe_no": 804002, "old_artnr": 2201011, "new_artnr": 2201203, "new_qty": 750.0}],
        )
        assert len(ok_plan) == 1
        assert ok_plan[0]["old_qty"] == 750.0
        assert ok_plan[0]["new_qty"] == 750.0
    finally:
        conn.close()


def test_plan_and_apply_quantity_restoration_wire_contract_lock_safety_and_audit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    from vhp_linux.recipe_writer import (
        _build_chg_rezlin_qty_params,
        _main,
        apply_quantity_restorations,
        plan_quantity_restoration,
    )

    # 1. Kontrak biner chg-rezeipt-chg-rezlinbl.r: tepat 5 parameter sesuai r-code OpenEdge
    params = _build_chg_rezlin_qty_params(
        s_rezlin_h_recid=3911675,
        h_rezept_recid=120045,
        qty=750.0,
        lostfact=0.0,
    )
    assert [(p["name"], p["mode"], p["type"]) for p in params] == [
        ("s-rezlin-h-recid", "INPUT", "INTEGER"),
        ("h-rezept-recid", "INPUT", "INTEGER"),
        ("qty", "INPUT", "DECIMAL"),
        ("lostfact", "INPUT", "DECIMAL"),
        ("artnrlager", "OUTPUT", "INTEGER"),
    ]
    assert params[0]["value"] == 3911675
    assert params[1]["value"] == 120045
    assert params[2]["value"] == "750.0"
    assert params[3]["value"] == "0.0"

    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    try:
        # 2. Validasi edge cases plan_quantity_restoration
        with pytest.raises(ValidationError, match="array JSON"):
            plan_quantity_restoration(conn, s_on, [])
        with pytest.raises(ValidationError, match="objek JSON"):
            plan_quantity_restoration(conn, s_on, ["bad"])  # type: ignore[list-item]

        monkeypatch.setattr(
            "vhp_linux.recipe_writer._fetch_l_artikel_map",
            lambda _c, _s: {
                2201124: {"artnr": 2201124, "bezeich": "Jack Daniel CK6 700ml", "masseinheit": "Btl", "inhalt": 700.0},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, rno: {
                "recipe_no": rno,
                "recipe_name": "JACK DANIELS",
                "katnr": 804,
                "price_type": 0,
                "lines": [
                    {
                        "h-recid": 0,
                        "artnr": 2201124,
                        "bezeich": "Jack Daniel CK6 700ml",
                        "masseinheit": "Btl",
                        "inhalt": 700.0,
                        "menge": 700.0,
                        "lostfact": 0.0,
                        "recipe-flag": False,
                    }
                ],
            },
        )

        # Duplikat pasangan (recipe_no, artnr) ditolak
        with pytest.raises(ValidationError, match="duplikat"):
            plan_quantity_restoration(
                conn,
                s_on,
                [
                    {"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 750.0},
                    {"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 750.0},
                ],
            )
        # Ketidakcocokan expected_current_qty vs live VHP ditolak (OCC guard)
        with pytest.raises(ValidationError, match="expected_current_qty"):
            plan_quantity_restoration(
                conn,
                s_on,
                [{"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 710.0, "target_qty": 750.0}],
            )
        # No-op (target_qty == current_qty) ditolak
        with pytest.raises(ValidationError, match="sudah sama"):
            plan_quantity_restoration(
                conn,
                s_on,
                [{"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 700.0}],
            )
        # target_qty non-finite / <= 0 ditolak
        for bad_q in (0.0, -5.0, float("nan"), True):
            with pytest.raises(ValidationError, match="target_qty"):
                plan_quantity_restoration(
                    conn,
                    s_on,
                    [{"recipe_no": 804002, "artnr": 2201124, "target_qty": bad_q}],
                )

        # 3. apply_quantity_restorations default dry_run=True tidak memanggil backup atau tulis
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.verify_recipe_write_access",
            lambda _c, _s, **_kw: {
                "recipe_write_active": True,
                "slot_53_level": "2",
                "operator": {"userinit": "569", "username": "DEMONTE"},
            },
        )
        dry_res = apply_quantity_restorations(
            conn,
            s_on,
            [{"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 750.0}],
            backup_dir=tmp_path / "bak_dry",
        )
        assert dry_res["dry_run"] is True
        assert dry_res["planned_count"] == 1
        assert dry_res["applied_count"] == 0
        assert dry_res["plan"][0]["current_qty"] == 700.0
        assert dry_res["plan"][0]["target_qty"] == 750.0

        # 4. dry_run=False saat record-use=True -> batal tanpa lepas lock operator lain
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.backup_recipes_snapshot",
            lambda _c, _s, out_dir: {"backup_path": str(out_dir / "bak.json"), "recipes_count": 1, "lines_count": 1},
        )
        locked_calls: list[str] = []

        def fake_locked(_s, proc, _params, **_kw):
            locked_calls.append(proc)
            return {"record-use": True, "init-time": 40000, "init-date": "2026-12-18", "s-rezlin": [], "t-h-rezept": []}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_locked)
        with pytest.raises(RuntimeError, match="record-use=true"):
            apply_quantity_restorations(
                conn,
                s_on,
                [{"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 750.0}],
                dry_run=False,
                backup_dir=tmp_path / "bak_locked",
            )
        assert locked_calls == ["prepare-chg-rezeipt_1bl.p"]

        # 5. dry_run=False happy path: backup -> prepare-chg -> chg-rezeipt-chg-rezlinbl -> live verify -> check-timebl -> audit JSON
        ok_calls: list[tuple[str, list[dict[str, Any]]]] = []
        inspect_seq = iter(
            [
                # Plan inspect
                {
                    "recipe_no": 804002,
                    "recipe_name": "JACK DANIELS",
                    "lines": [{"h-recid": 0, "artnr": 2201124, "menge": 700.0, "lostfact": 0.0, "recipe-flag": False}],
                },
                # Post-update live verify
                {
                    "recipe_no": 804002,
                    "recipe_name": "JACK DANIELS",
                    "lines": [{"h-recid": 0, "artnr": 2201124, "menge": 750.0, "lostfact": 0.0, "recipe-flag": False}],
                },
            ]
        )
        monkeypatch.setattr("vhp_linux.recipe_writer.inspect_recipe_live", lambda _c, _s, _rno: next(inspect_seq))

        def fake_ok(_s, proc, call_params, **_kw):
            ok_calls.append((proc, call_params))
            if proc == "prepare-chg-rezeipt_1bl.p":
                return {
                    "record-use": False,
                    "init-time": 43210,
                    "init-date": "2026-12-18",
                    "t-h-rezept": [{"artnrrezept": 804002, "rec-id": 551100}],
                    "s-rezlin": [{"h-recid": 998877, "artnr": 2201124, "menge": 700.0, "lostfact": 0.0, "recipe-flag": False}],
                }
            if proc == "chg-rezeipt-chg-rezlinbl.p":
                return {"artnrlager": 2201124}
            if proc == "check-timebl.p":
                return {"flag-ok": True, "init-time1": 43210, "init-date1": "2026-12-18"}
            return {}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_ok)
        res = apply_quantity_restorations(
            conn,
            s_on,
            [{"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 750.0, "reason": "Kembalikan 750 ml"}],
            dry_run=False,
            backup_dir=tmp_path / "bak_ok",
        )
        assert res["dry_run"] is False
        assert res["applied_count"] == 1
        assert [c[0] for c in ok_calls] == [
            "prepare-chg-rezeipt_1bl.p",
            "chg-rezeipt-chg-rezlinbl.p",
            "check-timebl.p",
        ]
        assert ok_calls[1][1][0]["value"] == 998877
        assert ok_calls[1][1][1]["value"] == 551100
        assert ok_calls[1][1][2]["value"] == "750.0"
        assert res["applied"][0]["verified_qty_restored"] is True
        assert res["applied"][0]["lock_released"] is True
        audit_file = Path(res["audit_log_path"])
        assert audit_file.is_file()
        assert audit_file.name.startswith("audit_vhp_recipe_qty_restore_")

        # 5b. Fail-closed bila artnrlager tidak cocok atau verifikasi pasca-pulih gagal, dan lock tetap dilepas!
        fail_calls: list[str] = []
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, _rno: {
                "recipe_no": 804002,
                "recipe_name": "JACK DANIELS",
                "lines": [{"h-recid": 0, "artnr": 2201124, "menge": 700.0, "lostfact": 0.0, "recipe-flag": False}],
            },
        )

        def fake_bad_art(_s, proc, _call_params, **_kw):
            fail_calls.append(proc)
            if proc == "prepare-chg-rezeipt_1bl.p":
                return {
                    "record-use": False,
                    "init-time": 43300,
                    "init-date": "2026-12-18",
                    "t-h-rezept": [{"artnrrezept": 804002, "rec-id": 551100}],
                    "s-rezlin": [{"h-recid": 998877, "artnr": 2201124, "menge": 700.0, "lostfact": 0.0, "recipe-flag": False}],
                }
            if proc == "chg-rezeipt-chg-rezlinbl.p":
                return {"artnrlager": 9999999}
            if proc == "check-timebl.p":
                return {"flag-ok": True}
            return {}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_bad_art)
        with pytest.raises(RuntimeError, match="artnrlager=9999999"):
            apply_quantity_restorations(
                conn,
                s_on,
                [{"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 750.0}],
                dry_run=False,
                backup_dir=tmp_path / "bak_bad_art",
            )
        assert fail_calls == ["prepare-chg-rezeipt_1bl.p", "chg-rezeipt-chg-rezlinbl.p", "check-timebl.p"]

        # 6. CLI restore-qty --spec meneruskan dry_run=True ke apply_quantity_restorations
        spec_path = tmp_path / "restore_spec.json"
        spec_path.write_text(
            json.dumps([{"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 750.0}]),
            encoding="utf-8",
        )
        cli_captured: dict[str, Any] = {}
        monkeypatch.setattr("vhp_linux.recipe_writer.load_settings", lambda **_kw: s_on)
        monkeypatch.setattr("vhp_linux.recipe_writer.bootstrap_from_windows_vhp", lambda *_a, **_kw: None)

        def fake_cli_restore(_c, _s, _spec, **kw):
            cli_captured.update(kw)
            return {"dry_run": kw.get("dry_run"), "planned_count": 1}

        monkeypatch.setattr("vhp_linux.recipe_writer.apply_quantity_restorations", fake_cli_restore)
        rc = _main(["restore-qty", "--spec", str(spec_path)])
        assert rc == 0
        assert cli_captured["dry_run"] is True
        assert json.loads(capsys.readouterr().out)["planned_count"] == 1
    finally:
        conn.close()


def test_apply_ingredient_replacements_blocks_menge_drift_under_lock_and_after_add(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.verify_recipe_write_access",
            lambda _c, _s, **_kw: {
                "recipe_write_active": True,
                "slot_53_level": "2",
                "operator": {"userinit": "569", "username": "DEMONTE"},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.backup_recipes_snapshot",
            lambda _c, _s, out_dir: {"backup_path": str(out_dir / "bak.json"), "recipes_count": 1, "lines_count": 1},
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.plan_ingredient_replacement",
            lambda _c, _s, _reps: [
                {
                    "recipe_no": 804001,
                    "recipe_name": "CHIVAS REGAL",
                    "old_artnr": 2201010,
                    "old_h_recid": 0,
                    "old_name": "Chivas Old",
                    "old_qty": 750.0,
                    "old_inhalt": 750.0,
                    "new_artnr": 2201116,
                    "new_name": "Chivas CK6",
                    "new_qty": 750.0,
                    "new_inhalt": 750.0,
                    "new_lostfact": 0.0,
                    "price_type": 0,
                }
            ],
        )

        # 1. Jika menge lama berubah di bawah lock (750 -> 700), WAJIB batal sebelum ins-rezept & tetap lepas lock!
        calls_drift: list[str] = []

        def fake_drift(_s, proc, _params, **_kw):
            calls_drift.append(proc)
            if proc == "prepare-chg-rezeipt_1bl.p":
                return {
                    "record-use": False,
                    "init-time": 44100,
                    "init-date": "2026-12-18",
                    "s-rezlin": [
                        {"h-recid": 3911674, "artnr": 2201010, "menge": 700.0, "lostfact": 0.0, "recipe-flag": False}
                    ],
                }
            if proc == "check-timebl.p":
                return {"flag-ok": True}
            return {}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_drift)
        with pytest.raises(RuntimeError, match="berubah di bawah lock"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 804001, "old_artnr": 2201010, "new_artnr": 2201116}],
                dry_run=False,
                backup_dir=tmp_path / "bak_drift",
            )
        assert calls_drift == ["prepare-chg-rezeipt_1bl.p", "check-timebl.p"]

        # 2. Jika VHP menyimpan baris baru dengan menge berbeda dari old_qty (750 -> 700),
        #    WAJIB fail-closed sebelum menghapus baris lama & tetap lepas lock!
        calls_bad_add: list[str] = []

        def fake_bad_add(_s, proc, _params, **_kw):
            calls_bad_add.append(proc)
            if proc == "prepare-chg-rezeipt_1bl.p":
                return {
                    "record-use": False,
                    "init-time": 44200,
                    "init-date": "2026-12-18",
                    "s-rezlin": [
                        {"h-recid": 3911674, "artnr": 2201010, "menge": 750.0, "lostfact": 0.0, "recipe-flag": False}
                    ],
                }
            if proc == "ins-rezept-create-rezlinbl.p":
                return {"warn-flag": 0}
            if proc == "check-timebl.p":
                return {"flag-ok": True}
            return {}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_bad_add)
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, rno: {
                "recipe_no": rno,
                "recipe_name": "CHIVAS REGAL",
                "lines": [
                    {"h-recid": 0, "artnr": 2201010, "menge": 750.0, "lostfact": 0.0, "recipe-flag": False},
                    {"h-recid": 0, "artnr": 2201116, "menge": 700.0, "lostfact": 0.0, "recipe-flag": False},
                ],
            },
        )
        with pytest.raises(RuntimeError, match="takaran"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 804001, "old_artnr": 2201010, "new_artnr": 2201116}],
                dry_run=False,
                backup_dir=tmp_path / "bak_bad_add",
            )
        assert calls_bad_add == ["prepare-chg-rezeipt_1bl.p", "ins-rezept-create-rezlinbl.p", "check-timebl.p"]

        # 3. Defense-in-depth: apply_ingredient_replacements menolak plan buatan dengan new_qty != old_qty
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.plan_ingredient_replacement",
            lambda _c, _s, _reps: [
                {
                    "recipe_no": 804001,
                    "recipe_name": "CHIVAS REGAL",
                    "old_artnr": 2201010,
                    "old_h_recid": 3911674,
                    "old_name": "Chivas Old",
                    "old_qty": 750.0,
                    "old_inhalt": 750.0,
                    "new_artnr": 2201116,
                    "new_name": "Chivas CK6",
                    "new_qty": 700.0,
                    "new_inhalt": 700.0,
                    "new_lostfact": 0.0,
                    "price_type": 0,
                }
            ],
        )
        with pytest.raises(ValidationError, match="dilarang mengubah takaran/isi"):
            apply_ingredient_replacements(
                conn,
                s_on,
                [{"recipe_no": 804001, "old_artnr": 2201010, "new_artnr": 2201116}],
                dry_run=False,
                backup_dir=tmp_path / "bak_bad_plan",
            )
    finally:
        conn.close()


def test_apply_quantity_restorations_fails_closed_on_wrong_h_rezept_header_and_nonzero_backup_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from vhp_linux.recipe_writer import apply_quantity_restorations

    conn = _make_db(tmp_path)
    s_on = _make_settings(tmp_path, recipe_write_enabled=True)
    try:
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.verify_recipe_write_access",
            lambda _c, _s, **_kw: {
                "recipe_write_active": True,
                "slot_53_level": "2",
                "operator": {"userinit": "569", "username": "DEMONTE"},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer._fetch_l_artikel_map",
            lambda _c, _s: {
                2201124: {"artnr": 2201124, "bezeich": "Jack Daniel CK6 700ml", "masseinheit": "Btl", "inhalt": 700.0},
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.inspect_recipe_live",
            lambda _c, _s, rno: {
                "recipe_no": rno,
                "recipe_name": "JACK DANIELS",
                "lines": [{"h-recid": 0, "artnr": 2201124, "menge": 700.0, "lostfact": 0.0, "recipe-flag": False}],
            },
        )
        monkeypatch.setattr(
            "vhp_linux.recipe_writer.backup_recipes_snapshot",
            lambda _c, _s, out_dir: {"backup_path": str(out_dir / "bak.json"), "recipes_count": 1, "lines_count": 1},
        )

        # Jika t-h-rezept tidak memuat artnrrezept == 804002 (malah memuat resep lain #999999),
        # WAJIB fail-closed tanpa fallback ke hdr_rows[0] & tetap melepas lock!
        calls: list[str] = []

        def fake_wrong_hdr(_s, proc, _params, **_kw):
            calls.append(proc)
            if proc == "prepare-chg-rezeipt_1bl.p":
                return {
                    "record-use": False,
                    "init-time": 44300,
                    "init-date": "2026-12-18",
                    "t-h-rezept": [{"artnrrezept": 999999, "rec-id": 551100}],
                    "s-rezlin": [{"h-recid": 998877, "artnr": 2201124, "menge": 700.0, "lostfact": 0.0, "recipe-flag": False}],
                }
            if proc == "check-timebl.p":
                return {"flag-ok": True}
            return {}

        monkeypatch.setattr("vhp_linux.recipe_writer._call_recipe_write_proc", fake_wrong_hdr)
        with pytest.raises(RuntimeError, match="h-rezept rec-id"):
            apply_quantity_restorations(
                conn,
                s_on,
                [{"recipe_no": 804002, "artnr": 2201124, "expected_current_qty": 700.0, "target_qty": 750.0}],
                dry_run=False,
                backup_dir=tmp_path / "bak_wrong_hdr",
            )
        assert calls == ["prepare-chg-rezeipt_1bl.p", "check-timebl.p"]
    finally:
        conn.close()
