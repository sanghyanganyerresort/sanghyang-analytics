"""Pengujian agregasi demografi tamu VHP Cloud (100% baca-saja, nol PII, nol nominal rupiah)."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
VHP_LINUX_DIR = REPO_ROOT / "vhp-linux"
if str(VHP_LINUX_DIR) not in sys.path:
    sys.path.insert(0, str(VHP_LINUX_DIR))


def _load_worker_module():
    spec = importlib.util.spec_from_file_location(
        "vhp_cloud_sync_worker_demo_test",
        REPO_ROOT / "scripts" / "ops" / "vhp-cloud-sync-worker.py",
    )
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_resolve_guest_gender_corrects_vhp_default_male_for_female_titles():
    from vhp_linux.cloud_client import resolve_guest_gender

    assert resolve_guest_gender("MALE", "MR.") == ("male", False)
    assert resolve_guest_gender("M", "MR") == ("male", False)
    assert resolve_guest_gender("FEMALE", "MRS.") == ("female", False)
    assert resolve_guest_gender("F", "MS.") == ("female", False)
    # VHP sering meninggalkan geschlecht=MALE padahal sapaan eksplisit MRS./MS./IBU
    assert resolve_guest_gender("MALE", "MRS.") == ("female", True)
    assert resolve_guest_gender("M", "MS.") == ("female", True)
    assert resolve_guest_gender("MALE", "NY.") == ("female", True)
    assert resolve_guest_gender("MALE", "IBU") == ("female", True)
    # VHP sering meninggalkan anrede1=MR. padahal geschlecht diubah eksplisit ke FEMALE
    assert resolve_guest_gender("FEMALE", "MR.") == ("female", False)
    assert resolve_guest_gender("", "") == ("unknown", False)
    assert resolve_guest_gender("", "MR.") == ("male", False)


def test_classify_guest_age_bucket_and_rejects_impossible_dob():
    from vhp_linux.cloud_client import classify_guest_age_bucket

    assert classify_guest_age_bucket("2010-05-01", "2026-12-15") == "13-17"
    assert classify_guest_age_bucket("2005-12-16", "2026-12-15") == "18-24"  # tepat 20 thn (ultah besok)
    assert classify_guest_age_bucket("1995-01-10", "2026-12-15") == "25-34"
    assert classify_guest_age_bucket("1986-06-01", "2026-12-15") == "35-44"
    assert classify_guest_age_bucket("1975-03-20", "2026-12-15") == "45-54"
    assert classify_guest_age_bucket("1965-11-01", "2026-12-15") == "55-64"
    assert classify_guest_age_bucket("1958-04-02", "2026-12-15") == "65+"
    # Tanggal lahir tidak masuk akal (salah input FO tahun 2026 / 1900 / kosong)
    assert classify_guest_age_bucket("2026-01-15", "2026-12-15") is None
    assert classify_guest_age_bucket("2020-01-01", "2026-12-15") is None
    assert classify_guest_age_bucket("1900-01-01", "2026-12-15") is None
    assert classify_guest_age_bucket("", "2026-12-15") is None
    assert classify_guest_age_bucket("not-a-date", "2026-12-15") is None


def test_normalize_guest_city_unifies_variants_and_blocks_street_pii():
    from vhp_linux.cloud_client import normalize_guest_city

    assert normalize_guest_city("TANGGERANG") == "Tangerang"
    assert normalize_guest_city("TANGGGERANG") == "Tangerang"
    assert normalize_guest_city("KAB. TANGERANG") == "Tangerang"
    assert normalize_guest_city("TANGGERANG SELATAN") == "Tangerang Selatan"
    assert normalize_guest_city("TANGSEL") == "Tangerang Selatan"
    assert normalize_guest_city("JAKARTA BARAT") == "Jakarta"
    assert normalize_guest_city("JAKARTA SELATAN") == "Jakarta"
    assert normalize_guest_city("JKT") == "Jakarta"
    assert normalize_guest_city("JKS") == "Jakarta"
    assert normalize_guest_city("JKB") == "Jakarta"
    assert normalize_guest_city("KOTA SERANG") == "Serang"
    assert normalize_guest_city("SEANG") == "Serang"
    assert normalize_guest_city("BOJONEGARA") == "Serang"
    assert normalize_guest_city("CILEGON") == "Cilegon"
    assert normalize_guest_city("CIEGON") == "Cilegon"
    assert normalize_guest_city("CILEGOON") == "Cilegon"
    assert normalize_guest_city("KARWANG") == "Karawang"
    assert normalize_guest_city("TASILMALAYA") == "Tasikmalaya"
    assert normalize_guest_city("SERMARANG") == "Semarang"
    assert normalize_guest_city("BEKASI") == "Bekasi"
    assert normalize_guest_city("BOGOR") == "Bogor"
    assert normalize_guest_city("BANDUNG") == "Bandung"
    # Nama negara, provinsi, kode wilayah, atau placeholder tidak boleh bocor sebagai kota
    for non_city in ("JEPANG", "AUSTRALIA", "KOREA", "INDONESIA", "BANTEN", "JAWA BARAT", "UNKNOWN", "NULL"):
        assert normalize_guest_city(non_city) is None
    # Fallback alamat hanya boleh mengekstrak nama kota dikenal, TIDAK boleh mengembalikan alamat jalan mentah
    assert normalize_guest_city("", ["JL. SUDIRMAN NO. 12 RT 01/02", "KEL. KEMANG", "JAKARTA SELATAN"]) == "Jakarta"
    assert normalize_guest_city("JL. RAYA ANYER KM 128 RT 03/04") == "Serang"
    assert normalize_guest_city("JL. MERPATI NO 45 RT 02 RW 05 BLOK C") is None
    assert normalize_guest_city("", ["KP. SUKAMAJU RT 01/03 NO. 99"]) is None


def test_normalize_province_and_nationality_translate_vhp_english_and_typos():
    from vhp_linux.cloud_client import normalize_nationality_name, normalize_province_name

    assert normalize_province_name("NAD", {"NAD": "Nanggroe Aceh Darrusalam"}) == "Aceh"
    assert normalize_province_name("KPR", {"KPR": "Riau Island"}) == "Kepulauan Riau"
    assert normalize_province_name("X1", {"X1": "South East Sulawesi"}) == "Sulawesi Tenggara"
    assert normalize_province_name("X2", {"X2": "West Sulawesi"}) == "Sulawesi Barat"
    assert normalize_nationality_name("RUS", "", {"RUS": "Russian Federation"}) == "Rusia"
    assert normalize_nationality_name("ITA", "", {"ITA": "Italy"}) == "Italia"


def test_aggregate_guest_demographics_by_day_filters_deduplicates_and_has_zero_pii():
    from vhp_linux.cloud_client import aggregate_guest_demographics_by_day

    reslines = [
        # Valid checked-out stay (2 kamar di hari kedatangan sama oleh tamu sama -> 1 tamu unik, 2 room_stays)
        {"resnr": 1001, "reslinnr": 1, "gastnrmember": 501, "ankunft": "2026-12-10", "abreise": "2026-12-12", "active-flag": 2, "resstatus": 8, "gratis": 0, "zinr": "201", "zipreis": 1500000},
        # Duplikat res-line sama (mis. transisi antara ct=82 & ct=77) tidak boleh menggandakan room_stays!
        {"resnr": 1001, "reslinnr": 1, "gastnrmember": 501, "ankunft": "2026-12-10", "abreise": "2026-12-12", "active-flag": 1, "resstatus": 6, "gratis": 0, "zinr": "201", "zipreis": 1500000},
        {"resnr": 1001, "reslinnr": 2, "gastnrmember": 501, "ankunft": "2026-12-10", "abreise": "2026-12-12", "active-flag": 2, "resstatus": 8, "gratis": 0, "zinr": "202", "zipreis": 1500000},
        # Valid in-house stay (perempuan dengan bug geschlecht=MALE + MRS.)
        {"resnr": 1002, "gastnrmember": 502, "ankunft": "2026-12-10", "abreise": "2026-12-11", "active-flag": 1, "resstatus": 6, "gratis": 0, "zinr": "305", "zipreis": 2100000},
        # Valid checked-out stay hari lain (tamu mancanegara, DOB salah 2026 -> age_unknown)
        {"resnr": 1003, "gastnrmember": 503, "ankunft": "2026-12-11", "abreise": "2026-12-13", "active-flag": 2, "resstatus": 8, "gratis": 0, "zinr": "401", "zipreis": 1800000},
        # Harus diabaikan: belum check-in (active-flag=0)
        {"resnr": 1004, "gastnrmember": 504, "ankunft": "2026-12-10", "abreise": "2026-12-12", "active-flag": 0, "resstatus": 1, "gratis": 0, "zinr": "203", "zipreis": 1500000},
        # Harus diabaikan: complimentary/house-use (gratis=1)
        {"resnr": 1005, "gastnrmember": 505, "ankunft": "2026-12-10", "abreise": "2026-12-11", "active-flag": 2, "resstatus": 8, "gratis": 1, "zinr": "204", "zipreis": 0},
        # Harus diabaikan: kamar non-sleeping / pseudo room
        {"resnr": 1006, "gastnrmember": 506, "ankunft": "2026-12-10", "abreise": "2026-12-11", "active-flag": 2, "resstatus": 8, "gratis": 0, "zinr": "999", "zipreis": 500000},
        # Harus diabaikan: di luar rentang tanggal
        {"resnr": 1007, "gastnrmember": 507, "ankunft": "2026-11-30", "abreise": "2026-12-01", "active-flag": 2, "resstatus": 8, "gratis": 0, "zinr": "201", "zipreis": 1500000},
        # Harus diabaikan: profil perusahaan (karteityp=1)
        {"resnr": 1008, "gastnrmember": 508, "ankunft": "2026-12-11", "abreise": "2026-12-12", "active-flag": 2, "resstatus": 8, "gratis": 0, "zinr": "205", "zipreis": 1500000},
    ]

    guests_by_id = {
        501: {
            "gastnr": 501, "karteityp": 0, "name": "RAHMAT SENSITIF", "vorname1": "BUDI",
            "telefon": "081234567890", "ausweis-nr1": "3672010101880001",
            "geschlecht": "MALE", "anrede1": "MR.", "geburtdatum1": "1988-05-10",
            "wohnort": "TANGGERANG", "adresse1": "JL. MELATI NO. 7", "nation2": "BNT", "nation1": "INA",
        },
        502: {
            "gastnr": 502, "karteityp": 0, "name": "SARI PRIVAT", "vorname1": "DEWI",
            "telefon": "081987654321", "ausweis-nr1": "3173020202940002",
            "geschlecht": "MALE", "anrede1": "MRS.", "geburtdatum1": "1994-03-15",
            "wohnort": "JAKARTA BARAT", "adresse1": "JL. KEBON JERUK 10", "nation2": "DKI", "nation1": "INA",
        },
        503: {
            "gastnr": 503, "karteityp": 0, "name": "WEI ZHANG", "vorname1": "LI",
            "geschlecht": "FEMALE", "anrede1": "MS.", "geburtdatum1": "2026-02-01",
            "wohnort": "", "adresse1": "CILEGON INDUSTRIAL", "nation2": "BNT", "nation1": "CHN",
        },
        508: {
            "gastnr": 508, "karteityp": 1, "name": "PT CONTOH",
            "geschlecht": "MALE", "anrede1": "MR.", "wohnort": "SERANG", "nation2": "BNT", "nation1": "INA",
        },
    }

    result = aggregate_guest_demographics_by_day(
        reslines=reslines,
        guests_by_id=guests_by_id,
        date_from="2026-12-01",
        date_to="2026-12-21",
        business_date="2026-12-21",
        sleeping_rooms={"201", "202", "203", "204", "205", "305", "401"},
        province_by_code={"BNT": "Banten", "DKI": "DKI Jakarta"},
        country_by_code={"INA": "Indonesia", "CHN": "China"},
    )

    assert result["pii_masked"] is True
    assert result["date_from"] == "2026-12-01"
    assert result["date_to"] == "2026-12-21"
    assert len(result["daily"]) == 2

    d10, d11 = result["daily"]
    assert d10["date"] == "2026-12-10"
    assert d10["guests"] == 2
    assert d10["room_stays"] == 3  # 2 kamar tamu 501 + 1 kamar tamu 502
    assert d10["gender"] == {"female": 1, "male": 1, "unknown": 0, "corrected_from_title": 1}
    assert d10["ages"]["35-44"] == 1
    assert d10["ages"]["25-34"] == 1
    assert d10["age_known"] == 2
    assert d10["age_unknown"] == 0
    assert d10["cities"] == {"Tangerang": 1, "Jakarta": 1}
    assert d10["provinces"] == {"Banten": 1, "DKI Jakarta": 1}
    assert d10["nationalities"] == {"Indonesia": 2}

    assert d11["date"] == "2026-12-11"
    assert d11["guests"] == 1
    assert d11["room_stays"] == 1
    assert d11["gender"] == {"female": 1, "male": 0, "unknown": 0, "corrected_from_title": 0}
    assert d11["age_known"] == 0
    assert d11["age_unknown"] == 1
    assert d11["cities"] == {"Cilegon": 1}
    assert d11["nationalities"] == {"China": 1}

    # Audit ketat Zero PII dan Zero Rupiah pada seluruh serialisasi JSON
    blob = json.dumps(result)
    for forbidden in (
        "RAHMAT", "SARI", "ZHANG", "081234567890", "3672010101880001",
        "MELATI", "KEBON JERUK", "1500000", "2100000", "zipreis", "gastnr", "resnr",
    ):
        assert forbidden not in blob


def test_worker_sanitize_guest_demographics_strips_extra_keys_and_enforces_pii_masked():
    worker = _load_worker_module()

    raw = {
        "pii_masked": True,
        "business_date": "2026-12-21",
        "date_from": "2026-12-01",
        "date_to": "2026-12-21",
        "stray_secret": "SHOULD_BE_STRIPPED",
        "daily": [
            {
                "date": "2026-12-10",
                "guests": 2,
                "room_stays": 3,
                "guest_name": "SHOULD_BE_STRIPPED",
                "gender": {"female": 1, "male": 1, "unknown": 0, "corrected_from_title": 1},
                "ages": {"13-17": 0, "18-24": 0, "25-34": 1, "35-44": 1, "45-54": 0, "55-64": 0, "65+": 0},
                "age_known": 2,
                "age_unknown": 0,
                "cities": {"Jakarta": 1, "Tangerang": 1},
                "city_known": 2,
                "city_unknown": 0,
                "provinces": {"DKI Jakarta": 1, "Banten": 1},
                "province_known": 2,
                "province_unknown": 0,
                "nationalities": {"Indonesia": 2},
                "nationality_known": 2,
                "nationality_unknown": 0,
            }
        ],
    }

    sanitized = worker._sanitize_guest_demographics(raw)
    assert sanitized is not None
    assert sanitized["pii_masked"] is True
    assert "stray_secret" not in sanitized
    assert "guest_name" not in sanitized["daily"][0]
    assert sanitized["daily"][0]["guests"] == 2


def test_worker_resolve_demographics_window_auto_backfills_90_days_then_shrinks():
    worker = _load_worker_module()

    # Belum pernah sinkron demografi -> otomatis tarik 90 hari mundur ke tanggal 1 bulan tersebut
    d_from, d_to = worker._resolve_demographics_window(
        status_body={"streams": {"occupancy": {"summary": {}}}},
        business_date="2026-12-21",
        chunks=[("2026-11-01", "2026-11-30"), ("2026-12-01", "2026-12-20")],
    )
    assert d_from == "2026-09-01"
    assert d_to == "2026-12-21"

    # Sudah pernah sinkron sampai >= 90 hari mundur -> tetap mencakup bulan lalu + bulan berjalan
    # WALAU chunks terjadwal hanya memuat bulan berjalan (rekonsiliasi bulan lalu berjalan terpisah).
    d_from2, d_to2 = worker._resolve_demographics_window(
        status_body={"streams": {"occupancy": {"summary": {"demographics_date_from": "2026-09-01"}}}},
        business_date="2026-12-21",
        chunks=[("2026-12-01", "2026-12-20")],
    )
    assert d_from2 == "2026-11-01"
    assert d_to2 == "2026-12-21"

    # Pergantian tahun (2 Jan 2027, chunks hanya Jan 2027) -> tetap menyertakan Desember 2026
    d_from3, d_to3 = worker._resolve_demographics_window(
        status_body={"streams": {"occupancy": {"summary": {"demographics_date_from": "2026-09-01"}}}},
        business_date="2027-01-02",
        chunks=[("2027-01-01", "2027-01-01")],
    )
    assert d_from3 == "2026-12-01"
    assert d_to3 == "2027-01-02"

