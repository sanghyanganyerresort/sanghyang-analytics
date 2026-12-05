"""Layanan domain PMS untuk rekreasi e1-VHP versi Ubuntu.

Mengimplementasikan aturan transaksi Front Office, Room Rack / Housekeeping,
Folio dengan pajak hotel 10% Service Charge + 10% PB1 (aturan Sanghyang dari htparam VHP Cloud),
POS/Restaurant, Inventory Receiving, Night Audit / DRR Rollup, dan VHPPrint.
"""

from __future__ import annotations

import csv
import io
import json
import math
import sqlite3
from collections.abc import Iterator
from datetime import date, datetime, timedelta, timezone
from typing import Any

from .config import Settings
from .db import get_bootstrap_summary, utc_now_iso
from .rea.legacy_importers import mask_guest_name

WIB = timezone(timedelta(hours=7))


class DomainError(Exception):
    status_code = 400


class ValidationError(DomainError):
    status_code = 422


class NotFoundError(DomainError):
    status_code = 404


class ConflictError(DomainError):
    status_code = 409


class ForbiddenError(DomainError):
    status_code = 403


def _parse_iso_date(val: Any, field_name: str) -> date:
    if not isinstance(val, str):
        raise ValidationError(f"Format tanggal {field_name} harus berupa string YYYY-MM-DD: {val!r}")
    try:
        return date.fromisoformat(val.strip())
    except ValueError as exc:
        raise ValidationError(f"Format tanggal {field_name} tidak valid (gunakan YYYY-MM-DD): {val!r}") from exc


def _opt_str(payload: dict[str, Any], key: str, default: str = "") -> str:
    val = payload.get(key)
    if val is None:
        return default
    if isinstance(val, (bool, dict, list)):
        raise ValidationError(f"Kolom {key} harus berupa teks, bukan {type(val).__name__}.")
    return str(val).strip()


def _parse_float(
    val: Any,
    field_name: str,
    *,
    default: float | None = None,
    allow_zero: bool = True,
    allow_negative: bool = False,
) -> float:
    if val is None or val == "":
        if default is not None:
            num = float(default)
        else:
            raise ValidationError(f"Kolom {field_name} wajib berupa angka.")
    elif isinstance(val, bool):
        raise ValidationError(f"Kolom {field_name} harus berupa angka, bukan boolean.")
    else:
        try:
            num = float(val)
        except (TypeError, ValueError) as exc:
            raise ValidationError(f"Nilai {field_name} tidak valid: {val!r}") from exc
    if not math.isfinite(num):
        raise ValidationError(f"Nilai {field_name} harus angka berhingga.")
    if not allow_negative and num < 0:
        raise ValidationError(f"Nilai {field_name} tidak boleh negatif.")
    if not allow_zero and num == 0:
        raise ValidationError(f"Nilai {field_name} tidak boleh 0.")
    return num


def _parse_int(
    val: Any,
    field_name: str,
    *,
    default: int | None = None,
    minimum: int | None = None,
    allow_zero: bool = True,
) -> int:
    if val is None or val == "":
        if default is not None:
            num = default
        else:
            raise ValidationError(f"Kolom {field_name} wajib berupa bilangan bulat.")
    elif isinstance(val, bool):
        raise ValidationError(f"Kolom {field_name} harus bilangan bulat, bukan boolean.")
    elif isinstance(val, float):
        if not math.isfinite(val) or not val.is_integer():
            raise ValidationError(f"Nilai {field_name} harus bilangan bulat: {val!r}")
        num = int(val)
    else:
        try:
            num = int(val)
        except (TypeError, ValueError) as exc:
            raise ValidationError(f"Nilai {field_name} bukan bilangan bulat valid: {val!r}") from exc
    if minimum is not None and num < minimum:
        raise ValidationError(f"Nilai {field_name} minimal {minimum}.")
    if not allow_zero and num == 0:
        raise ValidationError(f"Nilai {field_name} tidak boleh 0.")
    return num


def _parse_bool(val: Any, default: bool = False) -> bool:
    if val is None:
        return default
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    if isinstance(val, str):
        norm = val.strip().lower()
        if norm in ("true", "1", "yes", "on"):
            return True
        if norm in ("false", "0", "no", "off", ""):
            return False
    raise ValidationError(f"Nilai boolean tidak valid: {val!r}")


def _parse_optional_version(payload: dict[str, Any]) -> int | None:
    raw = payload.get("version")
    if raw is None or raw == "":
        return None
    return _parse_int(raw, "version", minimum=1)


def _log_audit(
    conn: sqlite3.Connection,
    actor: str,
    entity: str,
    entity_id: str,
    action: str,
    details: dict[str, Any],
) -> None:
    conn.execute(
        """INSERT INTO audit_log (event_time, actor, entity, entity_id, action, details_json)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (utc_now_iso(), actor, entity, str(entity_id), action, json.dumps(details)),
    )


def get_hotel_config(conn: sqlite3.Connection) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM hotel_config WHERE id = 1").fetchone()
    if not row:
        raise NotFoundError("Konfigurasi hotel belum diinisialisasi.")
    return dict(row)


def get_dashboard_overview(conn: sqlite3.Connection) -> dict[str, Any]:
    cfg = get_hotel_config(conn)
    latest_drr = conn.execute(
        "SELECT * FROM drr_snapshots ORDER BY report_date DESC, id DESC LIMIT 1"
    ).fetchone()

    room_stats = dict(
        conn.execute(
            """SELECT
                 COUNT(*) AS configured_rooms,
                 COALESCE(SUM(CASE WHEN sleeping = 1 THEN 1 ELSE 0 END), 0) AS sleeping_rooms,
                 COALESCE(SUM(CASE WHEN sleeping = 0 THEN 1 ELSE 0 END), 0) AS non_sleeping_rooms,
                 COALESCE(SUM(CASE WHEN hk_status = 'VC' THEN 1 ELSE 0 END), 0) AS vc,
                 COALESCE(SUM(CASE WHEN hk_status = 'VD' THEN 1 ELSE 0 END), 0) AS vd,
                 COALESCE(SUM(CASE WHEN hk_status = 'OC' THEN 1 ELSE 0 END), 0) AS oc,
                 COALESCE(SUM(CASE WHEN hk_status = 'OD' THEN 1 ELSE 0 END), 0) AS od,
                 COALESCE(SUM(CASE WHEN hk_status = 'OOO' THEN 1 ELSE 0 END), 0) AS ooo,
                 COALESCE(SUM(CASE WHEN hk_status = 'OS' THEN 1 ELSE 0 END), 0) AS os
               FROM zimmer"""
        ).fetchone()
    )
    res_stats = dict(
        conn.execute(
            """SELECT
                 SUM(CASE WHEN status = 'RESERVED' THEN 1 ELSE 0 END) AS reserved,
                 SUM(CASE WHEN status = 'CHECKED_IN' THEN 1 ELSE 0 END) AS in_house,
                 SUM(CASE WHEN status = 'CHECKED_OUT' THEN 1 ELSE 0 END) AS checked_out
               FROM reservation"""
        ).fetchone()
    )
    pos_agg = dict(
        conn.execute(
            """SELECT COUNT(*) AS tx_count, COALESCE(SUM(qty), 0) AS total_qty,
                      ROUND(COALESCE(SUM(amount), 0), 2) AS net_amount,
                      ROUND(COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0), 2) AS gross_sales,
                      ROUND(COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0), 2) AS total_settlements
               FROM pos_transactions"""
        ).fetchone()
    )
    rec_agg = dict(
        conn.execute(
            """SELECT COUNT(*) AS row_count, ROUND(COALESCE(SUM(qty), 0), 2) AS total_qty,
                      ROUND(COALESCE(SUM(value), 0), 2) AS total_value
               FROM inv_receivings"""
        ).fetchone()
    )
    open_folios = dict(
        conn.execute(
            """SELECT COUNT(*) AS count, ROUND(COALESCE(SUM(balance), 0), 2) AS total_balance
               FROM bill WHERE status = 'OPEN'"""
        ).fetchone()
    )

    return {
        "hotel": cfg,
        "latest_drr": dict(latest_drr) if latest_drr else None,
        "rooms": room_stats,
        "reservations": {k: int(v or 0) for k, v in res_stats.items()},
        "pos": pos_agg,
        "inventory": rec_agg,
        "open_folios": open_folios,
        "data_boundary_notice": (
            "Data operasional Sanghyang Indah Spa Resort ditarik 100% secara BACA-SAJA dari VHP Cloud AppServer "
            "(54.151.254.231:3101) tanpa berkas ekspor lokal (nol Output File.txt, nol vhpprint.txt, "
            "nol DRR-SHY.xls, nol VHP.xls). Instans Ubuntu ini menyimpan metadata REA struktural "
            "(skema 354 tabel OpenEdge, 139 kontrak biner read-*bl.p dengan 133 aman live + 6 diblokir + read-gl-acctbl.p case-type 1..7) "
            "serta cache sinkronisasi BACA-SAJA 1:1 dan antarmuka MCP (/mcp + stdio)."
        ),
    }


# --------------------------------------------------------------------------- Rooms & Housekeeping


def list_room_categories(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT z.*, COUNT(r.room_no) AS room_count
           FROM zimkateg z
           LEFT JOIN zimmer r ON r.category_code = z.code
           GROUP BY z.code
           ORDER BY z.code"""
    ).fetchall()
    return [dict(r) for r in rows]


def upsert_room_category(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    code = _opt_str(payload, "code", "").upper()
    desc = _opt_str(payload, "description", "")
    base_rate = _parse_float(payload.get("base_rate", 0.0), "base_rate", default=0.0, allow_zero=True, allow_negative=False)
    max_occ = _parse_int(payload.get("max_occupancy", 2), "max_occupancy", default=2, minimum=1)
    if not code or len(code) > 10:
        raise ValidationError("Kode kategori kamar wajib diisi (1-10 karakter).")
    if not desc:
        raise ValidationError("Deskripsi kategori kamar wajib diisi.")

    existing = conn.execute("SELECT version FROM zimkateg WHERE code = ?", (code,)).fetchone()
    if existing:
        conn.execute(
            """UPDATE zimkateg SET description = ?, base_rate = ?, max_occupancy = ?, version = version + 1
               WHERE code = ?""",
            (desc, round(base_rate, 2), max_occ, code),
        )
    else:
        conn.execute(
            """INSERT INTO zimkateg (code, description, base_rate, max_occupancy, source)
               VALUES (?, ?, ?, ?, 'linux')""",
            (code, desc, round(base_rate, 2), max_occ),
        )
    _log_audit(conn, "operator", "zimkateg", code, "UPSERT", {"description": desc, "base_rate": base_rate})
    conn.commit()
    return dict(conn.execute("SELECT * FROM zimkateg WHERE code = ?", (code,)).fetchone())


def list_rooms(conn: sqlite3.Connection, hk_status: str | None = None, category: str | None = None) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if hk_status:
        clauses.append("r.hk_status = ?")
        params.append(hk_status.upper())
    if category:
        clauses.append("r.category_code = ?")
        params.append(category.upper())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(
        f"""SELECT r.*, z.description AS category_name, z.base_rate
            FROM zimmer r
            JOIN zimkateg z ON z.code = r.category_code
            {where}
            ORDER BY r.room_no""",
        params,
    ).fetchall()
    return [dict(r) for r in rows]


def create_room(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    room_no = _opt_str(payload, "room_no", "").upper()
    cat_code = _opt_str(payload, "category_code", "").upper()
    floor = _opt_str(payload, "floor", "")
    notes = _opt_str(payload, "notes", "")
    if not room_no:
        raise ValidationError("Nomor kamar wajib diisi.")
    if not conn.execute("SELECT 1 FROM zimkateg WHERE code = ?", (cat_code,)).fetchone():
        raise ValidationError(f"Kategori kamar tidak ditemukan: {cat_code}")
    if conn.execute("SELECT 1 FROM zimmer WHERE room_no = ?", (room_no,)).fetchone():
        raise ConflictError(f"Kamar {room_no} sudah terdaftar.")
    now = utc_now_iso()
    conn.execute(
        """INSERT INTO zimmer (room_no, category_code, floor, hk_status, fo_status, notes, source, updated_at)
           VALUES (?, ?, ?, 'VC', 'VACANT', ?, 'linux', ?)""",
        (room_no, cat_code, floor, notes, now),
    )
    _log_audit(conn, "operator", "zimmer", room_no, "CREATE", {"category_code": cat_code})
    conn.commit()
    return dict(conn.execute("SELECT * FROM zimmer WHERE room_no = ?", (room_no,)).fetchone())


def update_room_status(conn: sqlite3.Connection, room_no: str, payload: dict[str, Any]) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM zimmer WHERE room_no = ?", (room_no,)).fetchone()
    if not row:
        raise NotFoundError(f"Kamar {room_no} tidak ditemukan.")

    expected_ver = _parse_optional_version(payload)
    if expected_ver is not None and expected_ver != row["version"]:
        raise ConflictError(
            f"Konflik versi OCC pada kamar {room_no}: diharapkan v{row['version']}, diterima v{expected_ver}."
        )

    hk_status = _opt_str(payload, "hk_status", str(row["hk_status"])).upper() or str(row["hk_status"])
    if hk_status not in ("VC", "VD", "OC", "OD", "OOO", "OS"):
        raise ValidationError(f"Status housekeeping tidak valid: {hk_status}")
    cat_code = _opt_str(payload, "category_code", str(row["category_code"])).upper() or str(row["category_code"])
    if not conn.execute("SELECT 1 FROM zimkateg WHERE code = ?", (cat_code,)).fetchone():
        raise ValidationError(f"Kategori kamar tidak ditemukan: {cat_code}")

    fo_status = row["fo_status"]
    if fo_status in ("OCCUPIED", "DEPARTURE"):
        if hk_status not in ("OC", "OD"):
            raise ConflictError(
                f"Kamar {room_no} sedang dihuni ({fo_status}); status housekeeping hanya boleh OC atau OD."
            )
    else:
        if hk_status in ("OC", "OD"):
            raise ConflictError(
                f"Kamar {room_no} sedang kosong ({fo_status}); status OC/OD hanya ditetapkan lewat Check-In."
            )
        if hk_status == "OOO":
            fo_status = "OOO"
        elif fo_status == "OOO" and hk_status in ("VC", "VD", "OS"):
            fo_status = "VACANT"

    notes = _opt_str(payload, "notes", str(row["notes"]))
    now = utc_now_iso()
    cur = conn.execute(
        """UPDATE zimmer
           SET hk_status = ?, fo_status = ?, category_code = ?, notes = ?,
               version = version + 1, updated_at = ?
           WHERE room_no = ? AND version = ?""",
        (hk_status, fo_status, cat_code, notes, now, room_no, row["version"]),
    )
    if cur.rowcount == 0:
        raise ConflictError(f"Konflik konkuren saat memperbarui kamar {room_no}.")
    _log_audit(conn, "housekeeping", "zimmer", room_no, "STATUS_CHANGE", {"hk_status": hk_status, "fo_status": fo_status})
    conn.commit()
    return dict(conn.execute("SELECT * FROM zimmer WHERE room_no = ?", (room_no,)).fetchone())


# --------------------------------------------------------------------------- Guests & Reservations


def create_guest(conn: sqlite3.Connection, payload: dict[str, Any], *, commit: bool = True) -> dict[str, Any]:
    full_name = _opt_str(payload, "full_name", "")
    if not full_name:
        raise ValidationError("Nama lengkap tamu wajib diisi.")
    nationality = _opt_str(payload, "nationality", "ID").upper() or "ID"
    now = utc_now_iso()
    cur = conn.execute(
        """INSERT INTO guest (full_name, id_number, phone, email, company, nationality, vip_flag, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            full_name,
            _opt_str(payload, "id_number", ""),
            _opt_str(payload, "phone", ""),
            _opt_str(payload, "email", ""),
            _opt_str(payload, "company", ""),
            nationality,
            1 if _parse_bool(payload.get("vip_flag"), False) else 0,
            _opt_str(payload, "notes", ""),
            now,
            now,
        ),
    )
    gastnr = cur.lastrowid
    _log_audit(conn, "front_office", "guest", str(gastnr), "CREATE", {"nationality": nationality})
    if commit:
        conn.commit()
    return dict(conn.execute("SELECT * FROM guest WHERE gastnr = ?", (gastnr,)).fetchone())


def _mask_guest_dict(item: dict[str, Any], reveal_pii: bool) -> dict[str, Any]:
    if reveal_pii:
        return item
    out = dict(item)
    for col in ("full_name", "guest_name", "id_number", "phone", "guest_phone", "email"):
        if out.get(col):
            out[col] = mask_guest_name(str(out[col]))
    return out


def count_guests(conn: sqlite3.Connection, search: str = "", *, reveal_pii: bool = True) -> int:
    if search.strip():
        pat = f"%{search.strip()}%"
        if reveal_pii:
            return int(
                conn.execute(
                    """SELECT COUNT(*) FROM guest
                       WHERE full_name LIKE ? OR company LIKE ? OR phone LIKE ? OR id_number LIKE ?""",
                    (pat, pat, pat, pat),
                ).fetchone()[0]
            )
        return int(
            conn.execute(
                "SELECT COUNT(*) FROM guest WHERE company LIKE ? OR nationality LIKE ?",
                (pat, pat),
            ).fetchone()[0]
        )
    return int(conn.execute("SELECT COUNT(*) FROM guest").fetchone()[0])


def list_guests(
    conn: sqlite3.Connection,
    search: str = "",
    limit: int = 100,
    offset: int = 0,
    *,
    reveal_pii: bool = True,
) -> list[dict[str, Any]]:
    if search.strip():
        pat = f"%{search.strip()}%"
        if reveal_pii:
            rows = conn.execute(
                """SELECT * FROM guest
                   WHERE full_name LIKE ? OR company LIKE ? OR phone LIKE ? OR id_number LIKE ?
                   ORDER BY gastnr DESC LIMIT ? OFFSET ?""",
                (pat, pat, pat, pat, limit, offset),
            ).fetchall()
        else:
            rows = conn.execute(
                """SELECT * FROM guest
                   WHERE company LIKE ? OR nationality LIKE ?
                   ORDER BY gastnr DESC LIMIT ? OFFSET ?""",
                (pat, pat, limit, offset),
            ).fetchall()
    else:
        rows = conn.execute("SELECT * FROM guest ORDER BY gastnr DESC LIMIT ? OFFSET ?", (limit, offset)).fetchall()
    return [_mask_guest_dict(dict(r), reveal_pii) for r in rows]


def _check_room_overlap(
    conn: sqlite3.Connection,
    room_no: str,
    arrival: str,
    departure: str,
    exclude_resnr: int | None = None,
) -> None:
    sql = """SELECT resnr, arrival_date, departure_date FROM reservation
             WHERE room_no = ?
               AND status IN ('RESERVED', 'CHECKED_IN')
               AND arrival_date < ?
               AND departure_date > ?"""
    params: list[Any] = [room_no, departure, arrival]
    if exclude_resnr is not None:
        sql += " AND resnr != ?"
        params.append(exclude_resnr)
    clash = conn.execute(sql, params).fetchone()
    if clash:
        raise ConflictError(
            f"Kamar {room_no} bentrok dengan reservasi #{clash['resnr']} "
            f"({clash['arrival_date']} s.d. {clash['departure_date']})."
        )


def create_reservation(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    raw_gastnr = payload.get("gastnr")
    guest_name = _opt_str(payload, "guest_name", "")
    gastnr: int | None = None
    if raw_gastnr is not None and raw_gastnr != "":
        gastnr = _parse_int(raw_gastnr, "gastnr", minimum=1)
        if not conn.execute("SELECT 1 FROM guest WHERE gastnr = ?", (gastnr,)).fetchone():
            raise NotFoundError(f"Profil tamu gastnr={gastnr} tidak ditemukan.")
    elif not guest_name:
        raise ValidationError("Pilih gastnr yang ada atau isi guest_name untuk membuat tamu baru.")

    arr_d = _parse_iso_date(payload.get("arrival_date"), "arrival_date")
    dep_d = _parse_iso_date(payload.get("departure_date"), "departure_date")
    if dep_d <= arr_d:
        raise ValidationError("Tanggal keberangkatan (departure_date) harus lebih besar dari tanggal kedatangan.")

    cat_code = _opt_str(payload, "category_code", "").upper()
    if not conn.execute("SELECT 1 FROM zimkateg WHERE code = ?", (cat_code,)).fetchone():
        raise ValidationError(f"Kategori kamar tidak valid: {cat_code}")

    seg_code = _opt_str(payload, "segment_code", "01") or "01"
    if not conn.execute("SELECT 1 FROM segment WHERE code = ?", (seg_code,)).fetchone():
        raise ValidationError(f"Kode segmen pasar tidak valid: {seg_code}")

    room_no_raw = _opt_str(payload, "room_no", "").upper()
    room_no: str | None = room_no_raw or None
    if room_no:
        rm = conn.execute("SELECT * FROM zimmer WHERE room_no = ?", (room_no,)).fetchone()
        if not rm:
            raise ValidationError(f"Nomor kamar tidak ditemukan: {room_no}")
        if rm["hk_status"] in ("OOO", "OS"):
            raise ConflictError(f"Kamar {room_no} sedang {rm['hk_status']} (tidak tersedia untuk reservasi).")
        _check_room_overlap(conn, room_no, arr_d.isoformat(), dep_d.isoformat())

    adults = _parse_int(payload.get("adults", 1), "adults", default=1, minimum=1)
    children = _parse_int(payload.get("children", 0), "children", default=0, minimum=0)
    room_rate = _parse_float(payload.get("room_rate", 0.0), "room_rate", default=0.0, allow_zero=True, allow_negative=False)

    # Buat profil tamu dan reservasi dalam satu transaksi atomik agar kegagalan validasi tidak meninggalkan tamu yatim.
    if gastnr is None:
        guest = create_guest(
            conn,
            {
                "full_name": guest_name,
                "phone": _opt_str(payload, "phone", ""),
                "company": _opt_str(payload, "company", ""),
                "nationality": _opt_str(payload, "nationality", "ID") or "ID",
            },
            commit=False,
        )
        gastnr = guest["gastnr"]

    now = utc_now_iso()
    cur = conn.execute(
        """INSERT INTO reservation
           (gastnr, room_no, category_code, segment_code, arrival_date, departure_date,
            adults, children, room_rate, status, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RESERVED', ?, ?, ?)""",
        (
            gastnr,
            room_no,
            cat_code,
            seg_code,
            arr_d.isoformat(),
            dep_d.isoformat(),
            adults,
            children,
            round(room_rate, 2),
            _opt_str(payload, "notes", ""),
            now,
            now,
        ),
    )
    resnr = cur.lastrowid
    _log_audit(conn, "front_office", "reservation", str(resnr), "CREATE", {"room_no": room_no, "category": cat_code})
    conn.commit()
    return get_reservation(conn, resnr)


def get_reservation(conn: sqlite3.Connection, resnr: int, *, reveal_pii: bool = True) -> dict[str, Any]:
    row = conn.execute(
        """SELECT r.*, g.full_name AS guest_name, g.phone AS guest_phone, g.company AS guest_company,
                  z.description AS category_name, s.name AS segment_name,
                  b.folio_no, b.folio_balance
           FROM reservation r
           JOIN guest g ON g.gastnr = r.gastnr
           JOIN zimkateg z ON z.code = r.category_code
           JOIN segment s ON s.code = r.segment_code
           LEFT JOIN (
               SELECT resnr, MIN(rechnr) AS folio_no, ROUND(SUM(balance), 2) AS folio_balance
               FROM bill
               WHERE status = 'OPEN' AND resnr IS NOT NULL
               GROUP BY resnr
           ) b ON b.resnr = r.resnr
           WHERE r.resnr = ?""",
        (resnr,),
    ).fetchone()
    if not row:
        raise NotFoundError(f"Reservasi #{resnr} tidak ditemukan.")
    return _mask_guest_dict(dict(row), reveal_pii)


def count_reservations(conn: sqlite3.Connection, status: str | None = None) -> int:
    if status:
        return int(conn.execute("SELECT COUNT(*) FROM reservation WHERE status = ?", (status.upper(),)).fetchone()[0])
    return int(conn.execute("SELECT COUNT(*) FROM reservation").fetchone()[0])


def list_reservations(
    conn: sqlite3.Connection,
    status: str | None = None,
    limit: int = 200,
    offset: int = 0,
    *,
    reveal_pii: bool = True,
) -> list[dict[str, Any]]:
    where = "WHERE r.status = ?" if status else ""
    params: list[Any] = [status.upper(), limit, offset] if status else [limit, offset]
    rows = conn.execute(
        f"""SELECT r.*, g.full_name AS guest_name, z.description AS category_name,
                   s.name AS segment_name, b.folio_no, b.folio_balance
            FROM reservation r
            JOIN guest g ON g.gastnr = r.gastnr
            JOIN zimkateg z ON z.code = r.category_code
            JOIN segment s ON s.code = r.segment_code
            LEFT JOIN (
                SELECT resnr, MIN(rechnr) AS folio_no, ROUND(SUM(balance), 2) AS folio_balance
                FROM bill
                WHERE status = 'OPEN' AND resnr IS NOT NULL
                GROUP BY resnr
            ) b ON b.resnr = r.resnr
            {where}
            ORDER BY r.resnr DESC LIMIT ? OFFSET ?""",
        params,
    ).fetchall()
    return [_mask_guest_dict(dict(r), reveal_pii) for r in rows]


def checkin_reservation(conn: sqlite3.Connection, resnr: int, payload: dict[str, Any]) -> dict[str, Any]:
    res = conn.execute("SELECT * FROM reservation WHERE resnr = ?", (resnr,)).fetchone()
    if not res:
        raise NotFoundError(f"Reservasi #{resnr} tidak ditemukan.")
    expected_ver = _parse_optional_version(payload)
    if expected_ver is not None and expected_ver != res["version"]:
        raise ConflictError(f"Konflik versi OCC reservasi #{resnr}: diharapkan v{res['version']}, diterima v{expected_ver}.")
    if res["status"] != "RESERVED":
        raise ConflictError(f"Reservasi #{resnr} berstatus {res['status']}; hanya RESERVED yang bisa check-in.")

    room_no = (_opt_str(payload, "room_no", "") or str(res["room_no"] or "")).strip().upper()
    if not room_no:
        raise ValidationError("Nomor kamar wajib ditetapkan saat check-in.")
    rm = conn.execute("SELECT * FROM zimmer WHERE room_no = ?", (room_no,)).fetchone()
    if not rm:
        raise ValidationError(f"Nomor kamar {room_no} tidak terdaftar.")
    if rm["fo_status"] in ("OCCUPIED", "DEPARTURE"):
        raise ConflictError(f"Kamar {room_no} sedang dihuni tamu lain.")
    if rm["hk_status"] in ("VD", "OD", "OOO", "OS"):
        raise ConflictError(f"Kamar {room_no} berstatus housekeeping {rm['hk_status']}; siapkan kamar ke VC terlebih dahulu.")
    _check_room_overlap(conn, room_no, res["arrival_date"], res["departure_date"], exclude_resnr=resnr)

    now = utc_now_iso()
    cur = conn.execute(
        """UPDATE reservation SET room_no = ?, status = 'CHECKED_IN', version = version + 1, updated_at = ?
           WHERE resnr = ? AND version = ?""",
        (room_no, now, resnr, res["version"]),
    )
    if cur.rowcount == 0:
        raise ConflictError(f"Konflik konkuren saat check-in reservasi #{resnr}.")

    conn.execute(
        """UPDATE zimmer SET hk_status = 'OC', fo_status = 'OCCUPIED', version = version + 1, updated_at = ?
           WHERE room_no = ?""",
        (now, room_no),
    )

    # Buat Guest Folio (bill) otomatis dan posting malam pertama jika diminta (default True)
    bill_cur = conn.execute(
        """INSERT INTO bill (resnr, gastnr, room_no, status, total_charges, total_payments, balance, created_at, updated_at)
           VALUES (?, ?, ?, 'OPEN', 0.0, 0.0, 0.0, ?, ?)""",
        (resnr, res["gastnr"], room_no, now, now),
    )
    rechnr = bill_cur.lastrowid

    if _parse_bool(payload.get("post_first_night"), True) and res["room_rate"] > 0:
        lodging_art = conn.execute(
            "SELECT art_no FROM artikel WHERE cloud_dept_no = 0 AND cloud_artnr = 100 LIMIT 1"
        ).fetchone()
        lodging_art_no = str(lodging_art["art_no"]) if lodging_art else "RM-LODG"
        _post_charge_internal(
            conn,
            rechnr=rechnr,
            tx_date=res["arrival_date"],
            art_no=lodging_art_no,
            description=f"Room Charge {room_no} ({res['arrival_date']})",
            department="Front Office",
            qty=1.0,
            unit_price=float(res["room_rate"]),
            taxable=True,
            operator_id=_opt_str(payload, "operator_id", "FO") or "FO",
            reference_no=f"RES-{resnr}",
        )

    _log_audit(conn, "front_office", "reservation", str(resnr), "CHECK_IN", {"room_no": room_no, "folio": rechnr})
    conn.commit()
    return get_reservation(conn, resnr)


def checkout_reservation(conn: sqlite3.Connection, resnr: int, payload: dict[str, Any]) -> dict[str, Any]:
    res = conn.execute("SELECT * FROM reservation WHERE resnr = ?", (resnr,)).fetchone()
    if not res:
        raise NotFoundError(f"Reservasi #{resnr} tidak ditemukan.")
    expected_ver = _parse_optional_version(payload)
    if expected_ver is not None and expected_ver != res["version"]:
        raise ConflictError(f"Konflik versi OCC reservasi #{resnr}: diharapkan v{res['version']}, diterima v{expected_ver}.")
    if res["status"] != "CHECKED_IN":
        raise ConflictError(f"Reservasi #{resnr} berstatus {res['status']}; hanya CHECKED_IN yang bisa check-out.")

    open_bills = conn.execute("SELECT rechnr, balance FROM bill WHERE resnr = ? AND status = 'OPEN'", (resnr,)).fetchall()
    unpaid = [b for b in open_bills if abs(float(b["balance"])) >= 0.01]
    if unpaid:
        b0 = unpaid[0]
        raise ConflictError(
            f"Check-out ditolak: Folio #{b0['rechnr']} masih memiliki saldo belum lunas sebesar Rp {b0['balance']:,.2f}."
        )

    now = utc_now_iso()
    cur = conn.execute(
        """UPDATE reservation SET status = 'CHECKED_OUT', version = version + 1, updated_at = ?
           WHERE resnr = ? AND version = ?""",
        (now, resnr, res["version"]),
    )
    if cur.rowcount == 0:
        raise ConflictError(f"Konflik konkuren saat check-out reservasi #{resnr}.")

    for b in open_bills:
        conn.execute(
            "UPDATE bill SET status = 'CLOSED', version = version + 1, updated_at = ? WHERE rechnr = ?",
            (now, b["rechnr"]),
        )
    if res["room_no"]:
        conn.execute(
            """UPDATE zimmer SET hk_status = 'VD', fo_status = 'VACANT', version = version + 1, updated_at = ?
               WHERE room_no = ?""",
            (now, res["room_no"]),
        )

    _log_audit(conn, "front_office", "reservation", str(resnr), "CHECK_OUT", {"room_no": res["room_no"]})
    conn.commit()
    return get_reservation(conn, resnr)


def cancel_reservation(conn: sqlite3.Connection, resnr: int, payload: dict[str, Any]) -> dict[str, Any]:
    res = conn.execute("SELECT * FROM reservation WHERE resnr = ?", (resnr,)).fetchone()
    if not res:
        raise NotFoundError(f"Reservasi #{resnr} tidak ditemukan.")
    expected_ver = _parse_optional_version(payload)
    if expected_ver is not None and expected_ver != res["version"]:
        raise ConflictError(f"Konflik versi OCC reservasi #{resnr}.")
    if res["status"] != "RESERVED":
        raise ConflictError(f"Hanya reservasi berstatus RESERVED yang dapat dibatalkan (status saat ini: {res['status']}).")
    now = utc_now_iso()
    cur = conn.execute(
        """UPDATE reservation SET status = 'CANCELLED', version = version + 1, updated_at = ?
           WHERE resnr = ? AND version = ?""",
        (now, resnr, res["version"]),
    )
    if cur.rowcount == 0:
        raise ConflictError(f"Konflik konkuren saat membatalkan reservasi #{resnr}.")
    _log_audit(conn, "front_office", "reservation", str(resnr), "CANCEL", {"reason": _opt_str(payload, "reason", "")})
    conn.commit()
    return get_reservation(conn, resnr)


# --------------------------------------------------------------------------- Guest Folio / Cashier


def _recalculate_bill(conn: sqlite3.Connection, rechnr: int) -> dict[str, Any]:
    totals = conn.execute(
        """SELECT
             ROUND(COALESCE(SUM(CASE WHEN line_kind IN ('CHARGE','SERVICE','TAX') THEN amount ELSE 0 END), 0), 2) AS charges,
             ROUND(COALESCE(SUM(CASE WHEN line_kind = 'PAYMENT' THEN ABS(amount) ELSE 0 END), 0), 2) AS payments,
             ROUND(COALESCE(SUM(amount), 0), 2) AS balance
           FROM bill_line WHERE rechnr = ?""",
        (rechnr,),
    ).fetchone()
    now = utc_now_iso()
    conn.execute(
        """UPDATE bill
           SET total_charges = ?, total_payments = ?, balance = ?, version = version + 1, updated_at = ?
           WHERE rechnr = ?""",
        (totals["charges"], totals["payments"], totals["balance"], now, rechnr),
    )
    return dict(conn.execute("SELECT * FROM bill WHERE rechnr = ?", (rechnr,)).fetchone())


def _post_charge_internal(
    conn: sqlite3.Connection,
    *,
    rechnr: int,
    tx_date: str,
    art_no: str,
    description: str,
    department: str,
    qty: float,
    unit_price: float,
    taxable: bool,
    operator_id: str,
    reference_no: str,
    exact_nett: float | None = None,
) -> None:
    cfg = get_hotel_config(conn)
    nett = round(exact_nett, 2) if exact_nett is not None else round(qty * unit_price, 2)
    now = utc_now_iso()
    conn.execute(
        """INSERT INTO bill_line
           (rechnr, tx_date, art_no, description, department, line_kind, qty, unit_price, amount, operator_id, reference_no, created_at)
           VALUES (?, ?, ?, ?, ?, 'CHARGE', ?, ?, ?, ?, ?, ?)""",
        (rechnr, tx_date, art_no, description, department, qty, unit_price, nett, operator_id, reference_no, now),
    )
    if taxable and nett > 0:
        sc_rate = float(cfg["service_charge_rate"])
        tax_rate = float(cfg["gov_tax_rate"])
        service_amt = round(nett * sc_rate, 2)
        tax_amt = round((nett + service_amt) * tax_rate, 2)
        conn.execute(
            """INSERT INTO bill_line
               (rechnr, tx_date, art_no, description, department, line_kind, qty, unit_price, amount, operator_id, reference_no, created_at)
               VALUES (?, ?, 'SVC-10', ?, ?, 'SERVICE', 1, ?, ?, ?, ?, ?)""",
            (rechnr, tx_date, f"Service Charge ({int(sc_rate*100)}%)", department, service_amt, service_amt, operator_id, reference_no, now),
        )
        conn.execute(
            """INSERT INTO bill_line
               (rechnr, tx_date, art_no, description, department, line_kind, qty, unit_price, amount, operator_id, reference_no, created_at)
               VALUES (?, ?, 'TAX-PB1', ?, ?, 'TAX', 1, ?, ?, ?, ?, ?)""",
            (rechnr, tx_date, f"Government Tax PB1 ({int(tax_rate*100)}%)", department, tax_amt, tax_amt, operator_id, reference_no, now),
        )
    _recalculate_bill(conn, rechnr)


def list_folios(conn: sqlite3.Connection, status: str | None = None, *, reveal_pii: bool = True) -> list[dict[str, Any]]:
    where = "WHERE b.status = ?" if status else ""
    params: list[Any] = [status.upper()] if status else []
    rows = conn.execute(
        f"""SELECT b.*, g.full_name AS guest_name, r.arrival_date, r.departure_date, r.status AS res_status
            FROM bill b
            LEFT JOIN guest g ON g.gastnr = b.gastnr
            LEFT JOIN reservation r ON r.resnr = b.resnr
            {where}
            ORDER BY b.rechnr DESC""",
        params,
    ).fetchall()
    return [_mask_guest_dict(dict(r), reveal_pii) for r in rows]


def get_folio_detail(conn: sqlite3.Connection, rechnr: int, *, reveal_pii: bool = True) -> dict[str, Any]:
    bill = conn.execute(
        """SELECT b.*, g.full_name AS guest_name, g.company AS guest_company,
                  r.arrival_date, r.departure_date, r.status AS res_status
           FROM bill b
           LEFT JOIN guest g ON g.gastnr = b.gastnr
           LEFT JOIN reservation r ON r.resnr = b.resnr
           WHERE b.rechnr = ?""",
        (rechnr,),
    ).fetchone()
    if not bill:
        raise NotFoundError(f"Folio #{rechnr} tidak ditemukan.")
    lines = [
        dict(ln)
        for ln in conn.execute("SELECT * FROM bill_line WHERE rechnr = ? ORDER BY id", (rechnr,)).fetchall()
    ]
    return {"folio": _mask_guest_dict(dict(bill), reveal_pii), "lines": lines}


def post_folio_line(conn: sqlite3.Connection, rechnr: int, payload: dict[str, Any]) -> dict[str, Any]:
    bill = conn.execute("SELECT * FROM bill WHERE rechnr = ?", (rechnr,)).fetchone()
    if not bill:
        raise NotFoundError(f"Folio #{rechnr} tidak ditemukan.")
    if bill["status"] != "OPEN":
        raise ConflictError(f"Folio #{rechnr} berstatus {bill['status']}; tidak dapat menerima posting baru.")
    expected_ver = _parse_optional_version(payload)
    if expected_ver is not None and expected_ver != bill["version"]:
        raise ConflictError(f"Konflik versi OCC Folio #{rechnr}: diharapkan v{bill['version']}, diterima v{expected_ver}.")

    mode = (_opt_str(payload, "mode", "CHARGE") or "CHARGE").upper()
    art_no = _opt_str(payload, "art_no", "")
    if not art_no:
        raise ValidationError("Kode artikel (art_no) wajib diisi.")
    art = conn.execute("SELECT * FROM artikel WHERE art_no = ?", (art_no,)).fetchone()
    description = _opt_str(payload, "description", "") or (str(art["name"]).strip() if art else "")
    if not description:
        raise ValidationError("Deskripsi transaksi wajib diisi.")
    department = _opt_str(payload, "department", "") or (str(art["dept_name"]).strip() if art else "Front Office")
    cfg = get_hotel_config(conn)
    tx_date = _opt_str(payload, "tx_date", "") or str(cfg["business_date"]).strip()
    _parse_iso_date(tx_date, "tx_date")
    operator_id = _opt_str(payload, "operator_id", "CASHIER") or "CASHIER"
    ref_no = _opt_str(payload, "reference_no", "")

    if mode == "PAYMENT":
        amount = _parse_float(payload.get("amount"), "amount", allow_zero=False, allow_negative=False)
        now = utc_now_iso()
        conn.execute(
            """INSERT INTO bill_line
               (rechnr, tx_date, art_no, description, department, line_kind, qty, unit_price, amount, operator_id, reference_no, created_at)
               VALUES (?, ?, ?, ?, ?, 'PAYMENT', 1, ?, ?, ?, ?, ?)""",
            (rechnr, tx_date, art_no, description, department, round(amount, 2), -round(amount, 2), operator_id, ref_no, now),
        )
        _recalculate_bill(conn, rechnr)
    elif mode == "CHARGE":
        qty = _parse_float(payload.get("qty", 1.0), "qty", default=1.0, allow_zero=False, allow_negative=False)
        unit_price = _parse_float(payload.get("unit_price"), "unit_price", allow_zero=False, allow_negative=False)
        taxable = _parse_bool(payload.get("taxable"), bool(art["taxable"]) if art else True)
        _post_charge_internal(
            conn,
            rechnr=rechnr,
            tx_date=tx_date,
            art_no=art_no,
            description=description,
            department=department,
            qty=qty,
            unit_price=unit_price,
            taxable=taxable,
            operator_id=operator_id,
            reference_no=ref_no,
        )
    else:
        raise ValidationError(f"Mode posting folio tidak valid: {mode} (gunakan CHARGE atau PAYMENT).")

    _log_audit(conn, operator_id, "bill", str(rechnr), f"POST_{mode}", {"art_no": art_no})
    conn.commit()
    return get_folio_detail(conn, rechnr)


# --------------------------------------------------------------------------- POS / Restaurant


def query_pos_transactions(
    conn: sqlite3.Connection,
    *,
    department: str = "",
    date_from: str = "",
    date_to: str = "",
    room_no: str = "",
    bill_no: str = "",
    art_no: str = "",
    search: str = "",
    reveal_pii: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if department.strip():
        clauses.append("department = ?")
        params.append(department.strip())
    if date_from.strip():
        _parse_iso_date(date_from, "date_from")
        clauses.append("tx_date >= ?")
        params.append(date_from.strip())
    if date_to.strip():
        _parse_iso_date(date_to, "date_to")
        clauses.append("tx_date <= ?")
        params.append(date_to.strip())
    if room_no.strip():
        clauses.append("room_no = ?")
        params.append(room_no.strip().upper())
    if bill_no.strip():
        clauses.append("bill_no = ?")
        params.append(bill_no.strip())
    if art_no.strip():
        clauses.append("art_no = ?")
        params.append(art_no.strip())
    if search.strip():
        pat = f"%{search.strip()}%"
        if reveal_pii:
            clauses.append(
                "(bill_no LIKE ? OR art_no LIKE ? OR description LIKE ? OR room_no LIKE ? "
                "OR guest_name LIKE ? OR operator_id LIKE ? OR order_taker LIKE ? OR fo_article LIKE ?)"
            )
            params.extend([pat, pat, pat, pat, pat, pat, pat, pat])
        else:
            clauses.append("(bill_no LIKE ? OR art_no LIKE ? OR description LIKE ? OR room_no LIKE ?)")
            params.extend([pat, pat, pat, pat])

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    summary = dict(
        conn.execute(
            f"""SELECT COUNT(*) AS total_rows,
                       COALESCE(SUM(qty), 0) AS total_qty,
                       ROUND(COALESCE(SUM(amount), 0), 2) AS net_amount,
                       ROUND(COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0), 2) AS sales_amount,
                       ROUND(COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0), 2) AS payment_amount
                FROM pos_transactions {where}""",
            params,
        ).fetchone()
    )
    by_dept = [
        dict(r)
        for r in conn.execute(
            f"""SELECT department, COUNT(*) AS rows, COALESCE(SUM(qty), 0) AS qty,
                       ROUND(COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0), 2) AS sales,
                       ROUND(COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0), 2) AS settlements,
                       ROUND(COALESCE(SUM(amount), 0), 2) AS net_amount
                FROM pos_transactions {where}
                GROUP BY department
                ORDER BY sales DESC""",
            params,
        ).fetchall()
    ]
    rows_raw = conn.execute(
        f"""SELECT id, tx_date, table_no, bill_no, art_no, description, department,
                   qty, amount, tx_time, operator_id, guest_name, order_taker, room_no, fo_article, source
            FROM pos_transactions {where}
            ORDER BY tx_date DESC, tx_time DESC, id DESC
            LIMIT ? OFFSET ?""",
        [*params, limit, offset],
    ).fetchall()
    items = []
    for r in rows_raw:
        item = dict(r)
        if not reveal_pii:
            item["guest_name"] = mask_guest_name(item["guest_name"])
        items.append(item)

    return {"summary": summary, "by_department": by_dept, "items": items, "pii_masked": not reveal_pii}


def create_pos_transaction(
    conn: sqlite3.Connection,
    payload: dict[str, Any],
    *,
    reveal_pii: bool = False,
) -> dict[str, Any]:
    cfg = get_hotel_config(conn)
    tx_date = _opt_str(payload, "tx_date", "") or str(cfg["business_date"]).strip()
    _parse_iso_date(tx_date, "tx_date")
    department = _opt_str(payload, "department", "")
    art_no = _opt_str(payload, "art_no", "")
    description = _opt_str(payload, "description", "")
    qty = _parse_int(payload.get("qty", 1), "qty", default=1, allow_zero=False)
    amount = _parse_float(payload.get("amount"), "amount", allow_zero=False, allow_negative=True)
    if not department or not art_no or not description:
        raise ValidationError("Department, art_no, dan description wajib diisi.")

    transfer_to_room = _parse_bool(payload.get("transfer_to_room"), False)
    room_no = _opt_str(payload, "room_no", "").upper()
    open_bill = None
    if transfer_to_room:
        if not room_no:
            raise ValidationError("Nomor kamar wajib diisi jika transfer_to_room aktif.")
        if amount <= 0 or qty <= 0:
            raise ValidationError("Transfer POS ke Folio kamar memerlukan qty > 0 dan amount > 0.")
        open_bill = conn.execute(
            "SELECT rechnr FROM bill WHERE room_no = ? AND status = 'OPEN' ORDER BY rechnr DESC LIMIT 1",
            (room_no,),
        ).fetchone()
        if not open_bill:
            raise ConflictError(f"Tidak ada Folio OPEN aktif untuk kamar {room_no}.")

    bill_no = _opt_str(payload, "bill_no", "")
    if not bill_no:
        max_b = conn.execute("SELECT COALESCE(MAX(CAST(bill_no AS INTEGER)), 90000) FROM pos_transactions").fetchone()[0]
        bill_no = str(int(max_b) + 1)

    table_no = _opt_str(payload, "table_no", "1") or "1"
    tx_time = _opt_str(payload, "tx_time", "") or datetime.now(WIB).strftime("%H:%M:%S")
    operator_id = _opt_str(payload, "operator_id", "POS") or "POS"
    guest_name = _opt_str(payload, "guest_name", "")
    now = utc_now_iso()

    cur = conn.execute(
        """INSERT INTO pos_transactions
           (tx_date, table_no, bill_no, art_no, description, department, qty, amount,
            tx_time, operator_id, guest_name, order_taker, room_no, fo_article, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'linux', ?)""",
        (
            tx_date,
            table_no,
            bill_no,
            art_no,
            description,
            department,
            qty,
            round(amount, 2),
            tx_time,
            operator_id,
            guest_name,
            _opt_str(payload, "order_taker", ""),
            room_no,
            _opt_str(payload, "fo_article", ""),
            now,
        ),
    )
    tx_id = cur.lastrowid

    # Opsional: transfer tagihan POS langsung ke Folio kamar yang sedang in-house (nilai eksak tanpa selisih pembulatan).
    transferred_folio: int | None = None
    if open_bill is not None:
        _post_charge_internal(
            conn,
            rechnr=open_bill["rechnr"],
            tx_date=tx_date,
            art_no=art_no,
            description=f"POS {department} #{bill_no}: {description}",
            department=department,
            qty=float(qty),
            unit_price=round(amount / qty, 2),
            exact_nett=round(amount, 2),
            taxable=_parse_bool(payload.get("taxable"), False),
            operator_id=operator_id,
            reference_no=f"POS-{bill_no}",
        )
        transferred_folio = open_bill["rechnr"]

    _log_audit(conn, operator_id, "pos_transactions", str(tx_id), "CREATE", {"bill_no": bill_no, "department": department})
    conn.commit()
    row = dict(conn.execute("SELECT * FROM pos_transactions WHERE id = ?", (tx_id,)).fetchone())
    if not reveal_pii:
        row["guest_name"] = mask_guest_name(row["guest_name"])
    row["transferred_folio"] = transferred_folio
    return row


# --------------------------------------------------------------------------- Inventory & Receiving


def query_inventory_receivings(
    conn: sqlite3.Connection,
    *,
    supplier: str = "",
    main_group: str = "",
    date_from: str = "",
    date_to: str = "",
    search: str = "",
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if supplier.strip():
        clauses.append("supplier_name = ?")
        params.append(supplier.strip())
    if main_group.strip():
        clauses.append("main_group = ?")
        params.append(main_group.strip())
    if date_from.strip():
        _parse_iso_date(date_from, "date_from")
        clauses.append("receive_date >= ?")
        params.append(date_from.strip())
    if date_to.strip():
        _parse_iso_date(date_to, "date_to")
        clauses.append("receive_date <= ?")
        params.append(date_to.strip())
    if search.strip():
        pat = f"%{search.strip()}%"
        clauses.append("(art_no LIKE ? OR description LIKE ? OR doc_no LIKE ? OR supplier_name LIKE ?)")
        params.extend([pat, pat, pat, pat])

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    summary = dict(
        conn.execute(
            f"""SELECT COUNT(*) AS total_rows,
                       ROUND(COALESCE(SUM(qty), 0), 2) AS total_qty,
                       ROUND(COALESCE(SUM(value), 0), 2) AS total_value
                FROM inv_receivings {where}""",
            params,
        ).fetchone()
    )
    by_supplier = [
        dict(r)
        for r in conn.execute(
            f"""SELECT supplier_name, COUNT(*) AS rows,
                       ROUND(COALESCE(SUM(qty), 0), 2) AS qty,
                       ROUND(COALESCE(SUM(value), 0), 2) AS value
                FROM inv_receivings {where}
                GROUP BY supplier_name
                ORDER BY value DESC""",
            params,
        ).fetchall()
    ]
    items = [
        dict(r)
        for r in conn.execute(
            f"""SELECT * FROM inv_receivings {where}
                ORDER BY receive_date DESC, id DESC
                LIMIT ? OFFSET ?""",
            [*params, limit, offset],
        ).fetchall()
    ]
    return {"summary": summary, "by_supplier": by_supplier, "items": items}


def create_inventory_receiving(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    cfg = get_hotel_config(conn)
    rec_date = _opt_str(payload, "receive_date", "") or str(cfg["business_date"]).strip()
    _parse_iso_date(rec_date, "receive_date")
    art_no = _opt_str(payload, "art_no", "")
    description = _opt_str(payload, "description", "")
    unit = _opt_str(payload, "unit", "Pcs") or "Pcs"
    supplier = _opt_str(payload, "supplier_name", "")
    main_group = (_opt_str(payload, "main_group", "FOOD") or "FOOD").upper()
    store_no = _opt_str(payload, "store_no", "01") or "01"
    doc_no = _opt_str(payload, "doc_no", "")
    unit_price = _parse_float(payload.get("unit_price"), "unit_price", allow_zero=False, allow_negative=False)
    qty = _parse_float(payload.get("qty"), "qty", allow_zero=False, allow_negative=False)

    if not art_no or not description or not supplier or not doc_no:
        raise ValidationError("art_no, description, supplier_name, dan doc_no wajib diisi.")

    val = round(unit_price * qty, 2)
    now = utc_now_iso()
    conn.execute("INSERT OR IGNORE INTO suppliers (name, source) VALUES (?, 'linux')", (supplier,))
    existing_art = conn.execute("SELECT * FROM inv_articles WHERE art_no = ?", (art_no,)).fetchone()
    if existing_art:
        conn.execute(
            """UPDATE inv_articles
               SET last_price = ?, stock_qty = ROUND(stock_qty + ?, 2), stock_value = ROUND(stock_value + ?, 2)
               WHERE art_no = ?""",
            (round(unit_price, 2), round(qty, 2), val, art_no),
        )
    else:
        conn.execute(
            """INSERT INTO inv_articles (art_no, description, unit, main_group, last_price, stock_qty, stock_value, source)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'linux')""",
            (art_no, description, unit, main_group, round(unit_price, 2), round(qty, 2), val),
        )

    cur = conn.execute(
        """INSERT INTO inv_receivings
           (receive_date, store_no, art_no, description, unit, unit_price, qty, value,
            doc_no, delivery_note, operator_id, supplier_name, main_group, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'linux', ?)""",
        (
            rec_date,
            store_no,
            art_no,
            description,
            unit,
            round(unit_price, 2),
            round(qty, 2),
            val,
            doc_no,
            _opt_str(payload, "delivery_note", ""),
            _opt_str(payload, "operator_id", "INV") or "INV",
            supplier,
            main_group,
            now,
        ),
    )
    rec_id = cur.lastrowid
    _log_audit(conn, "inventory", "inv_receivings", str(rec_id), "CREATE", {"doc_no": doc_no, "value": val})
    conn.commit()
    return dict(conn.execute("SELECT * FROM inv_receivings WHERE id = ?", (rec_id,)).fetchone())


# --------------------------------------------------------------------------- DRR & Night Audit


def get_drr_report(conn: sqlite3.Connection, sheet: str = "Summary", snapshot_id: int | None = None) -> dict[str, Any]:
    snapshots = [
        dict(r)
        for r in conn.execute("SELECT * FROM drr_snapshots ORDER BY report_date DESC, id DESC").fetchall()
    ]
    if not snapshots:
        if snapshot_id is not None:
            raise NotFoundError(f"Snapshot DRR #{snapshot_id} tidak ditemukan.")
        return {
            "snapshot": None,
            "snapshots": [],
            "sheets": [],
            "active_sheet": sheet,
            "lines": [],
        }
    if snapshot_id is not None:
        chosen = next((s for s in snapshots if s["id"] == snapshot_id), None)
        if chosen is None:
            raise NotFoundError(f"Snapshot DRR #{snapshot_id} tidak ditemukan.")
    else:
        chosen = snapshots[0]
    if sheet.strip().upper() == "ALL":
        lines = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM drr_lines WHERE snapshot_id = ? ORDER BY sheet, row_no, id",
                (chosen["id"],),
            ).fetchall()
        ]
        active_sheet = "ALL"
    else:
        lines = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM drr_lines WHERE snapshot_id = ? AND sheet = ? ORDER BY row_no, id",
                (chosen["id"], sheet),
            ).fetchall()
        ]
        active_sheet = sheet
    sheets = [
        r["sheet"]
        for r in conn.execute(
            """SELECT DISTINCT sheet FROM drr_lines WHERE snapshot_id = ?
               ORDER BY CASE sheet WHEN 'Summary' THEN 0 WHEN 'Articles' THEN 1 WHEN 'Payments' THEN 2 ELSE 3 END, sheet""",
            (chosen["id"],),
        ).fetchall()
    ]
    return {"snapshot": chosen, "snapshots": snapshots, "sheets": sheets, "active_sheet": active_sheet, "lines": lines}


def _rollup_period_revenue(conn: sqlite3.Connection, start_date: str, end_date: str) -> dict[str, float]:
    """Menghitung pendapatan periode tanpa penghitungan ganda atas transfer POS->Folio."""
    bill_agg = conn.execute(
        """SELECT
             ROUND(COALESCE(SUM(CASE WHEN line_kind = 'CHARGE' AND department = 'Front Office' AND reference_no NOT LIKE 'POS-%' THEN amount ELSE 0 END), 0), 2) AS room_nett,
             ROUND(COALESCE(SUM(CASE WHEN line_kind = 'CHARGE' AND department != 'Front Office' AND reference_no NOT LIKE 'POS-%' THEN amount ELSE 0 END), 0), 2) AS other_nett,
             ROUND(COALESCE(SUM(CASE WHEN line_kind = 'SERVICE' THEN amount ELSE 0 END), 0), 2) AS svc,
             ROUND(COALESCE(SUM(CASE WHEN line_kind = 'TAX' THEN amount ELSE 0 END), 0), 2) AS tax,
             ROUND(COALESCE(SUM(CASE WHEN line_kind = 'PAYMENT' THEN ABS(amount) ELSE 0 END), 0), 2) AS payments
           FROM bill_line WHERE tx_date >= ? AND tx_date <= ?""",
        (start_date, end_date),
    ).fetchone()
    pos_sales = float(
        conn.execute(
            """SELECT ROUND(COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0), 2) AS sales
               FROM pos_transactions WHERE tx_date >= ? AND tx_date <= ?""",
            (start_date, end_date),
        ).fetchone()["sales"]
    )
    room_nett = float(bill_agg["room_nett"])
    other_nett = float(bill_agg["other_nett"])
    nett = round(room_nett + other_nett + pos_sales, 2)
    svc = float(bill_agg["svc"])
    tax = float(bill_agg["tax"])
    return {
        "room_nett": room_nett,
        "pos_sales": pos_sales,
        "other_nett": other_nett,
        "nett": nett,
        "svc": svc,
        "tax": tax,
        "gross": round(nett + svc + tax, 2),
        "payments": float(bill_agg["payments"]),
    }


def run_night_audit_rollup(conn: sqlite3.Connection, audit_date: Any = None) -> dict[str, Any]:
    """Menjalankan Night Audit lokal Ubuntu untuk menghasilkan snapshot DRR harian baru."""
    cfg = get_hotel_config(conn)
    if audit_date is None or audit_date == "":
        target_date = str(cfg["business_date"]).strip()
    elif isinstance(audit_date, str):
        target_date = audit_date.strip()
    else:
        raise ValidationError(f"Format tanggal audit_date harus berupa string YYYY-MM-DD: {audit_date!r}")
    target_d = _parse_iso_date(target_date, "audit_date")

    total_rooms = int(cfg["total_rooms"])
    in_house = conn.execute(
        """SELECT COUNT(*) FROM reservation
           WHERE (status = 'CHECKED_IN' AND arrival_date <= ?)
              OR (status = 'CHECKED_OUT' AND arrival_date <= ? AND departure_date > ?)""",
        (target_date, target_date, target_date),
    ).fetchone()[0]
    occ_pct = round((in_house / total_rooms) * 100.0, 2) if total_rooms > 0 else 0.0

    mtd_start = target_d.replace(day=1).isoformat()
    ytd_start = target_d.replace(month=1, day=1).isoformat()
    today_rev = _rollup_period_revenue(conn, target_date, target_date)
    mtd_rev = _rollup_period_revenue(conn, mtd_start, target_date)
    ytd_rev = _rollup_period_revenue(conn, ytd_start, target_date)

    room_nett = today_rev["room_nett"]
    nett_today = today_rev["nett"]
    sc_today = today_rev["svc"]
    tax_today = today_rev["tax"]
    gross_today = today_rev["gross"]
    adr = round(room_nett / in_house, 2) if in_house > 0 else 0.0

    now = utc_now_iso()
    conn.execute("DELETE FROM drr_snapshots WHERE report_date = ? AND source = 'Night Audit Linux'", (target_date,))
    cur = conn.execute(
        """INSERT INTO drr_snapshots
           (report_date, print_date, source, total_rooms_available, rooms_occupied,
            occupancy_pct, adr, nett_revenue_today, service_charge_today,
            gov_tax_today, gross_revenue_today, nett_revenue_mtd, nett_revenue_ytd, created_at)
           VALUES (?, ?, 'Night Audit Linux', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            target_date,
            datetime.now(WIB).date().isoformat(),
            total_rooms,
            in_house,
            occ_pct,
            adr,
            nett_today,
            sc_today,
            tax_today,
            gross_today,
            mtd_rev["nett"],
            ytd_rev["nett"],
            now,
        ),
    )
    snap_id = cur.lastrowid
    summary_rows = [
        (1, "REVENUE SUMMARY", "Rooms", room_nett, mtd_rev["room_nett"], ytd_rev["room_nett"]),
        (2, "REVENUE SUMMARY", "Food & Beverage (POS)", today_rev["pos_sales"], mtd_rev["pos_sales"], ytd_rev["pos_sales"]),
        (3, "REVENUE SUMMARY", "Other Folio Charges", today_rev["other_nett"], mtd_rev["other_nett"], ytd_rev["other_nett"]),
        (4, "REVENUE SUMMARY", "Nett Revenue", nett_today, mtd_rev["nett"], ytd_rev["nett"]),
        (5, "REVENUE SUMMARY", "Service Charge (10%)", sc_today, mtd_rev["svc"], ytd_rev["svc"]),
        (6, "REVENUE SUMMARY", "Government Tax PB1 (10%)", tax_today, mtd_rev["tax"], ytd_rev["tax"]),
        (7, "REVENUE SUMMARY", "Gross Revenue", gross_today, mtd_rev["gross"], ytd_rev["gross"]),
        (8, "PAYMENT SUMMARY", "Folio Settlements", -today_rev["payments"], -mtd_rev["payments"], -ytd_rev["payments"]),
        (9, "STATISTICS", "Rooms Available", float(total_rooms), float(total_rooms), float(total_rooms)),
        (10, "STATISTICS", "Rooms Occupied", float(in_house), float(in_house), float(in_house)),
        (11, "STATISTICS", "% Occupancy", occ_pct, occ_pct, occ_pct),
        (12, "STATISTICS", "Average Room Rate (Rp.)", adr, adr, adr),
    ]
    conn.executemany(
        """INSERT INTO drr_lines
           (snapshot_id, sheet, section, row_no, code, label, today_actual, today_budget,
            mtd_actual, mtd_budget, ytd_actual, ytd_budget, service_today, tax_today)
           VALUES (?, 'Summary', ?, ?, '', ?, ?, 0, ?, 0, ?, 0, 0, 0)""",
        [(snap_id, sec, rno, lbl, t_v, m_v, y_v) for rno, sec, lbl, t_v, m_v, y_v in summary_rows],
    )
    _log_audit(conn, "night_audit", "drr_snapshots", str(snap_id), "NIGHT_AUDIT_RUN", {"date": target_date, "gross": gross_today})
    conn.commit()
    return get_drr_report(conn, sheet="Summary", snapshot_id=snap_id)


# --------------------------------------------------------------------------- VHPPrint Linux Fixed-Width Renderer


def render_vhpprint_text(conn: sqlite3.Connection, report_kind: str, ref_id: int | None = None) -> str:
    """Menghasilkan keluaran cetak teks lebar-tetap kompatibel VHPPrint / EPSON LX-310 ESC/P."""
    cfg = get_hotel_config(conn)
    width = 96
    sep = "-" * width
    header = [
        f"{cfg['hotel_name']:<64} Date : {datetime.now(WIB).strftime('%d/%m/%y %H:%M:%S')}",
        f"{cfg['address']:<64} Host : VHP-Linux Ubuntu",
        f"{cfg['phone']:<64} Curr : {cfg['currency']}",
        "",
    ]

    if report_kind == "folio":
        if ref_id is None:
            raise ValidationError("Parameter id folio (rechnr) wajib diisi untuk cetak folio.")
        detail = get_folio_detail(conn, ref_id)
        f = detail["folio"]
        lines = header + [
            f"GUEST FOLIO #{f['rechnr']}  |  Room: {f['room_no']}  |  Status: {f['status']}",
            f"Guest : {f.get('guest_name') or '-'}   Arrival: {f.get('arrival_date') or '-'}   Departure: {f.get('departure_date') or '-'}",
            sep,
            f"{'Date':<11} {'ArtNo':<10} {'Description':<34} {'Dept':<16} {'Qty':>5} {'Amount':>15}",
            sep,
        ]
        for ln in detail["lines"]:
            lines.append(
                f"{ln['tx_date']:<11} {ln['art_no']:<10} {ln['description'][:34]:<34} "
                f"{ln['department'][:16]:<16} {ln['qty']:>5.1f} {ln['amount']:>15,.2f}"
            )
        lines.extend(
            [
                sep,
                f"{'TOTAL CHARGES':<79} {f['total_charges']:>16,.2f}",
                f"{'TOTAL PAYMENTS':<79} {f['total_payments']:>16,.2f}",
                f"{'BALANCE DUE':<79} {f['balance']:>16,.2f}",
                sep,
            ]
        )
        return "\n".join(lines) + "\n"

    if report_kind == "drr":
        drr = get_drr_report(conn, sheet="Summary", snapshot_id=ref_id)
        s = drr["snapshot"]
        if s is None:
            raise NotFoundError("Belum ada snapshot Daily Revenue Report untuk dicetak.")
        lines = header + [
            f"DAILY REVENUE REPORT  |  Report Date: {s['report_date']}  |  Source: {s['source']}",
            sep,
            f"{'Description':<42} {'Today':>16} {'MTD':>18} {'YTD':>18}",
            sep,
        ]
        for ln in drr["lines"]:
            lines.append(
                f"{ln['label'][:42]:<42} {ln['today_actual']:>16,.2f} {ln['mtd_actual']:>18,.2f} {ln['ytd_actual']:>18,.2f}"
            )
        lines.append(sep)
        return "\n".join(lines) + "\n"

    if report_kind == "pos_summary":
        pos = query_pos_transactions(conn, limit=1)
        lines = header + [
            "RESTAURANT TRANSACTION JOURNAL SUMMARY (OUTLET BREAKDOWN)",
            sep,
            f"{'Department / Outlet':<28} {'Rows':>7} {'Qty':>8} {'Sales':>17} {'Settlements':>17} {'Net':>15}",
            sep,
        ]
        for d in pos["by_department"]:
            lines.append(
                f"{d['department'][:28]:<28} {d['rows']:>7} {d['qty']:>8} "
                f"{d['sales']:>17,.2f} {d['settlements']:>17,.2f} {d['net_amount']:>15,.2f}"
            )
        sm = pos["summary"]
        lines.extend(
            [
                sep,
                (
                    f"{'GRAND TOTAL':<28} {sm['total_rows']:>7} {sm['total_qty']:>8} "
                    f"{sm['sales_amount']:>17,.2f} {sm['payment_amount']:>17,.2f} {sm['net_amount']:>15,.2f}"
                ),
                sep,
            ]
        )
        return "\n".join(lines) + "\n"

    if report_kind == "receiving_summary":
        rec = query_inventory_receivings(conn, limit=1)
        lines = header + [
            "RECEIVING LIST SUMMARY BY SUPPLIER",
            sep,
            f"{'Supplier':<44} {'Rows':>8} {'Quantity':>16} {'Value (IDR)':>24}",
            sep,
        ]
        for sup in rec["by_supplier"]:
            lines.append(
                f"{sup['supplier_name'][:44]:<44} {sup['rows']:>8} {sup['qty']:>16,.2f} {sup['value']:>24,.2f}"
            )
        sm = rec["summary"]
        lines.extend(
            [
                sep,
                f"{'GRAND TOTAL':<44} {sm['total_rows']:>8} {sm['total_qty']:>16,.2f} {sm['total_value']:>24,.2f}",
                sep,
            ]
        )
        return "\n".join(lines) + "\n"

    raise ValidationError(f"Jenis laporan cetak tidak dikenal: {report_kind}")


# --------------------------------------------------------------------------- REA Explorer Queries


def query_rea_schema(conn: sqlite3.Connection, search: str = "", table_name: str = "") -> dict[str, Any]:
    if table_name.strip():
        tname = table_name.strip()
        tbl = conn.execute("SELECT * FROM rea_tables WHERE table_name = ?", (tname,)).fetchone()
        if not tbl:
            raise NotFoundError(f"Tabel OpenEdge '{tname}' tidak ditemukan di katalog REA.")
        fields = [
            dict(r)
            for r in conn.execute(
                "SELECT field_name, data_type, fmt, label, field_order FROM rea_fields WHERE table_name = ? ORDER BY field_order, field_name",
                (tname,),
            ).fetchall()
        ]
        indexes = [
            dict(r)
            for r in conn.execute(
                "SELECT index_name, is_unique, is_primary, fields_csv FROM rea_indexes WHERE table_name = ? ORDER BY is_primary DESC, index_name",
                (tname,),
            ).fetchall()
        ]
        outgoing = [
            dict(r)
            for r in conn.execute(
                "SELECT source_table, target_table, join_column, confidence, basis FROM rea_relations WHERE source_table = ? ORDER BY target_table",
                (tname,),
            ).fetchall()
        ]
        incoming = [
            dict(r)
            for r in conn.execute(
                "SELECT source_table, target_table, join_column, confidence, basis FROM rea_relations WHERE target_table = ? ORDER BY source_table",
                (tname,),
            ).fetchall()
        ]
        return {
            "table": dict(tbl),
            "fields": fields,
            "indexes": indexes,
            "outgoing_relations": outgoing,
            "incoming_relations": incoming,
        }

    pat = f"%{search.strip()}%"
    tables = [
        dict(r)
        for r in conn.execute(
            """SELECT * FROM rea_tables
               WHERE is_system = 0 AND (table_name LIKE ? OR description LIKE ?)
               ORDER BY field_count DESC, table_name LIMIT 150""",
            (pat, pat),
        ).fetchall()
    ]
    top_hubs = [
        dict(r)
        for r in conn.execute(
            """SELECT target_table, COUNT(*) AS incoming_fk_count, GROUP_CONCAT(DISTINCT join_column) AS join_keys
               FROM rea_relations
               GROUP BY target_table
               ORDER BY incoming_fk_count DESC LIMIT 20"""
        ).fetchall()
    ]
    libraries = [dict(r) for r in conn.execute("SELECT * FROM rea_libraries ORDER BY size_bytes DESC").fetchall()]
    for lib in libraries:
        lib["sample_members"] = json.loads(lib["sample_members_json"])
    edges = [
        dict(r)
        for r in conn.execute(
            """SELECT caller_module, callee_proc, layer_edge
               FROM rea_module_edges
               WHERE caller_module LIKE ? OR callee_proc LIKE ?
               ORDER BY caller_module, callee_proc LIMIT 100""",
            (pat, pat),
        ).fetchall()
    ]
    configs = [dict(r) for r in conn.execute("SELECT name, kind, relative_path, sha256, summary_json FROM config_profiles ORDER BY kind, name").fetchall()]
    for c in configs:
        c["summary"] = json.loads(c["summary_json"])
    lnl_summary = [
        dict(r)
        for r in conn.execute(
            "SELECT category, COUNT(*) AS count, SUM(size_bytes) AS total_bytes FROM lnl_templates GROUP BY category ORDER BY count DESC"
        ).fetchall()
    ]
    return {
        "tables": tables,
        "top_relation_hubs": top_hubs,
        "libraries": libraries,
        "module_edges": edges,
        "config_profiles": configs,
        "lnl_summary": lnl_summary,
    }


# --------------------------------------------------------------------------- Modern API v1 & Full Owner Access


DATASET_CATALOG_META: dict[str, tuple[str, str]] = {
    "hotel_config": ("Profil Properti & Aturan Pajak", "VHP Cloud ReadOnly"),
    "import_batches": ("Provenans Metadata REA & Sinkronisasi VHP Cloud ReadOnly", "REA Struktural + VHP Cloud ReadOnly"),
    "zimkateg": ("Master Kategori Kamar (zimkateg)", "VHP Cloud ReadOnly"),
    "zimmer": ("Master Kamar Terdaftar & Status Housekeeping (zimmer)", "VHP Cloud ReadOnly + Linux"),
    "segment": ("Master Segmen Pasar (segment)", "VHP Cloud ReadOnly"),
    "hoteldpt": ("Master Departemen & Outlet Hotel (hoteldpt)", "VHP Cloud ReadOnly"),
    "artikel": ("Master Artikel Pendapatan, Pembayaran & POS (artikel + NiteHist rf=65)", "VHP Cloud ReadOnly"),
    "guest": ("Profil Tamu Front Office (guest)", "VHP Cloud ReadOnly + Transaksi Linux"),
    "reservation": ("Reservasi Front Office (res-line + reservation)", "VHP Cloud ReadOnly + Transaksi Linux"),
    "bill": ("Guest Folio / Kasir (bill)", "VHP Cloud ReadOnly + Transaksi Linux"),
    "bill_line": ("Rincian Posting Tagihan, Pajak & Pembayaran (bill-line)", "VHP Cloud ReadOnly + Transaksi Linux"),
    "pos_transactions": ("Jurnal Transaksi POS & Restaurant (NiteHist rf=10)", "VHP Cloud ReadOnly + Linux"),
    "suppliers": ("Master Pemasok Inventory (l-lieferant)", "VHP Cloud ReadOnly"),
    "inv_stores": ("Master Gudang Inventory (l-lager)", "VHP Cloud ReadOnly"),
    "inv_articles": ("Katalog Barang Stok Inventory (l-artikel)", "VHP Cloud ReadOnly"),
    "inv_receivings": ("Daftar Penerimaan Barang Inventory Terbukukan (RCV To GL jtype=6)", "VHP Cloud ReadOnly + Linux"),
    "drr_snapshots": ("Snapshot Daily Revenue Report (VHP Cloud NiteHist + Night Audit)", "VHP Cloud ReadOnly + Linux"),
    "drr_lines": ("Baris Laporan DRR (VHP Cloud NiteHist rf=85/93 + Night Audit)", "VHP Cloud ReadOnly + Linux"),
    "config_profiles": ("Profil Konfigurasi Windows VHP (.pf, .ini, AppSettings.xml)", "config/ + VHPPrint/"),
    "lnl_templates": ("Katalog Templat Laporan & Aset LNL/", "LNL/"),
    "rea_tables": ("Katalog 472 Tabel Progress OpenEdge (354 user + 118 sistem)", "localDB/vhp.d1 / REA Snapshot"),
    "rea_fields": ("Definisi 6.851 Kolom Progress OpenEdge", "localDB/vhp.d1 / REA Snapshot"),
    "rea_indexes": ("Definisi 1.235 Indeks Progress OpenEdge", "localDB/vhp.d1 / REA Snapshot"),
    "rea_relations": ("355 Relasi Foreign Key Terinferensi e1-VHP", "localDB/vhp.d1 / REA Snapshot"),
    "rea_libraries": ("31 Pustaka Modul Progress .pl (vhplib/)", "vhplib/ / REA Snapshot"),
    "rea_module_edges": ("Tepi Graf Pemanggilan UI->BL vhplib/", "vhplib/ / REA Snapshot"),
    "rea_cloud_procedures": ("139 Kontrak Prosedur Baca-Saja VHP Cloud (133 live aman + 6 diblokir)", "vhplib/BL/vhpbl.pl / REA Snapshot"),
    "audit_log": ("Jejak Audit Aktivitas Lokal vhp-linux", "vhp-linux"),
}


def _list_sqlite_tables(conn: sqlite3.Connection) -> list[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).fetchall()
    return [str(r["name"]) for r in rows]


def _get_table_columns(conn: sqlite3.Connection, valid_table: str) -> list[dict[str, Any]]:
    rows = conn.execute(f'PRAGMA table_info("{valid_table}")').fetchall()
    return [
        {
            "name": str(r["name"]),
            "type": str(r["type"]),
            "notnull": bool(r["notnull"]),
            "primary_key": bool(r["pk"]),
        }
        for r in rows
    ]


def get_room(conn: sqlite3.Connection, room_no: str) -> dict[str, Any]:
    rno = room_no.strip().upper()
    row = conn.execute(
        """SELECT r.*, z.description AS category_name, z.base_rate
           FROM zimmer r
           JOIN zimkateg z ON z.code = r.category_code
           WHERE r.room_no = ?""",
        (rno,),
    ).fetchone()
    if not row:
        raise NotFoundError(f"Kamar {rno} tidak ditemukan.")
    return dict(row)


def get_guest(conn: sqlite3.Connection, gastnr: int, *, reveal_pii: bool = True) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM guest WHERE gastnr = ?", (gastnr,)).fetchone()
    if not row:
        raise NotFoundError(f"Profil tamu #{gastnr} tidak ditemukan.")
    return _mask_guest_dict(dict(row), reveal_pii)


def list_segments(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    return [dict(r) for r in conn.execute("SELECT * FROM segment ORDER BY code").fetchall()]


def list_departments(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    return [dict(r) for r in conn.execute("SELECT * FROM hoteldpt ORDER BY dept_no").fetchall()]


def list_suppliers(conn: sqlite3.Connection, search: str = "") -> list[dict[str, Any]]:
    if search.strip():
        pat = f"%{search.strip()}%"
        rows = conn.execute("SELECT * FROM suppliers WHERE name LIKE ? ORDER BY name", (pat,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM suppliers ORDER BY name").fetchall()
    return [dict(r) for r in rows]


def list_articles(
    conn: sqlite3.Connection,
    *,
    kind: str = "",
    department: str = "",
    search: str = "",
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if kind.strip():
        norm_kind = kind.strip().upper()
        if norm_kind not in ("REVENUE", "PAYMENT", "POS"):
            raise ValidationError(f"Jenis artikel tidak valid: {kind!r} (gunakan REVENUE, PAYMENT, atau POS).")
        clauses.append("article_kind = ?")
        params.append(norm_kind)
    if department.strip():
        clauses.append("dept_name = ?")
        params.append(department.strip())
    if search.strip():
        pat = f"%{search.strip()}%"
        clauses.append("(art_no LIKE ? OR name LIKE ? OR dept_name LIKE ?)")
        params.extend([pat, pat, pat])
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = int(conn.execute(f"SELECT COUNT(*) FROM artikel {where}", params).fetchone()[0])
    items = [
        dict(r)
        for r in conn.execute(
            f"SELECT * FROM artikel {where} ORDER BY article_kind, art_no LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
    ]
    return {"total": total, "items": items}


def list_inv_articles(
    conn: sqlite3.Connection,
    *,
    main_group: str = "",
    search: str = "",
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if main_group.strip():
        clauses.append("main_group = ?")
        params.append(main_group.strip().upper())
    if search.strip():
        pat = f"%{search.strip()}%"
        clauses.append("(art_no LIKE ? OR description LIKE ? OR main_group LIKE ?)")
        params.extend([pat, pat, pat])
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = int(conn.execute(f"SELECT COUNT(*) FROM inv_articles {where}", params).fetchone()[0])
    items = [
        dict(r)
        for r in conn.execute(
            f"SELECT * FROM inv_articles {where} ORDER BY stock_value DESC, art_no LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
    ]
    return {"total": total, "items": items}


def get_pos_summary(conn: sqlite3.Connection, *, date_from: str = "", date_to: str = "") -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if date_from.strip():
        _parse_iso_date(date_from, "date_from")
        clauses.append("tx_date >= ?")
        params.append(date_from.strip())
    if date_to.strip():
        _parse_iso_date(date_to, "date_to")
        clauses.append("tx_date <= ?")
        params.append(date_to.strip())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    totals = dict(
        conn.execute(
            f"""SELECT COUNT(*) AS total_rows,
                       COALESCE(SUM(qty), 0) AS total_qty,
                       ROUND(COALESCE(SUM(amount), 0), 2) AS net_amount,
                       ROUND(COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0), 2) AS sales_amount,
                       ROUND(COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0), 2) AS settlement_amount,
                       MIN(tx_date) AS first_date,
                       MAX(tx_date) AS last_date,
                       COUNT(DISTINCT department) AS active_outlets,
                       COUNT(DISTINCT NULLIF(TRIM(room_no), '')) AS active_rooms
                FROM pos_transactions {where}""",
            params,
        ).fetchone()
    )
    by_department = [
        dict(r)
        for r in conn.execute(
            f"""SELECT department, COUNT(*) AS rows, COALESCE(SUM(qty), 0) AS qty,
                       ROUND(COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0), 2) AS sales,
                       ROUND(COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0), 2) AS settlements,
                       ROUND(COALESCE(SUM(amount), 0), 2) AS net_amount
                FROM pos_transactions {where}
                GROUP BY department
                ORDER BY sales DESC""",
            params,
        ).fetchall()
    ]
    by_date = [
        dict(r)
        for r in conn.execute(
            f"""SELECT tx_date, COUNT(*) AS rows, COALESCE(SUM(qty), 0) AS qty,
                       ROUND(COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0), 2) AS sales,
                       ROUND(COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0), 2) AS settlements,
                       ROUND(COALESCE(SUM(amount), 0), 2) AS net_amount
                FROM pos_transactions {where}
                GROUP BY tx_date
                ORDER BY tx_date""",
            params,
        ).fetchall()
    ]
    return {"totals": totals, "by_department": by_department, "by_date": by_date}


def list_drr_snapshots(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    return [
        dict(r)
        for r in conn.execute("SELECT * FROM drr_snapshots ORDER BY report_date DESC, id DESC").fetchall()
    ]


def query_rea_tables_paginated(
    conn: sqlite3.Connection,
    *,
    search: str = "",
    include_system: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if not include_system:
        clauses.append("is_system = 0")
    if search.strip():
        pat = f"%{search.strip()}%"
        clauses.append("(table_name LIKE ? OR description LIKE ?)")
        params.extend([pat, pat])
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = int(conn.execute(f"SELECT COUNT(*) FROM rea_tables {where}", params).fetchone()[0])
    items = [
        dict(r)
        for r in conn.execute(
            f"SELECT * FROM rea_tables {where} ORDER BY is_system, field_count DESC, table_name LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
    ]
    return {"total": total, "items": items}


def query_rea_relations(
    conn: sqlite3.Connection,
    *,
    source_table: str = "",
    target_table: str = "",
    join_column: str = "",
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if source_table.strip():
        clauses.append("source_table = ?")
        params.append(source_table.strip())
    if target_table.strip():
        clauses.append("target_table = ?")
        params.append(target_table.strip())
    if join_column.strip():
        clauses.append("join_column = ?")
        params.append(join_column.strip())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = int(conn.execute(f"SELECT COUNT(*) FROM rea_relations {where}", params).fetchone()[0])
    items = [
        dict(r)
        for r in conn.execute(
            f"SELECT * FROM rea_relations {where} ORDER BY target_table, source_table, join_column LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
    ]
    return {"total": total, "items": items}


def query_rea_libraries(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = [dict(r) for r in conn.execute("SELECT * FROM rea_libraries ORDER BY size_bytes DESC").fetchall()]
    for lib in rows:
        lib["sample_members"] = json.loads(lib.pop("sample_members_json", "[]"))
    return rows


def query_rea_module_edges(
    conn: sqlite3.Connection,
    *,
    caller: str = "",
    callee: str = "",
    layer_edge: str = "",
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if caller.strip():
        clauses.append("caller_module LIKE ?")
        params.append(f"%{caller.strip()}%")
    if callee.strip():
        clauses.append("callee_proc LIKE ?")
        params.append(f"%{callee.strip()}%")
    if layer_edge.strip():
        clauses.append("layer_edge = ?")
        params.append(layer_edge.strip())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = int(conn.execute(f"SELECT COUNT(*) FROM rea_module_edges {where}", params).fetchone()[0])
    items = [
        dict(r)
        for r in conn.execute(
            f"SELECT * FROM rea_module_edges {where} ORDER BY caller_module, callee_proc LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
    ]
    return {"total": total, "items": items}


def list_config_profiles(conn: sqlite3.Connection, *, include_raw: bool = True) -> list[dict[str, Any]]:
    cols = "name, kind, relative_path, sha256, summary_json, raw_content" if include_raw else "name, kind, relative_path, sha256, summary_json"
    rows = [dict(r) for r in conn.execute(f"SELECT {cols} FROM config_profiles ORDER BY kind, name").fetchall()]
    for r in rows:
        r["summary"] = json.loads(r.pop("summary_json", "{}"))
    return rows


def get_config_profile(conn: sqlite3.Connection, name: str) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM config_profiles WHERE name = ?", (name.strip(),)).fetchone()
    if not row:
        raise NotFoundError(f"Profil konfigurasi Windows VHP '{name}' tidak ditemukan.")
    item = dict(row)
    item["summary"] = json.loads(item.pop("summary_json", "{}"))
    return item


def list_lnl_templates(
    conn: sqlite3.Connection,
    *,
    category: str = "",
    extension: str = "",
    search: str = "",
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if category.strip():
        clauses.append("category = ?")
        params.append(category.strip())
    if extension.strip():
        ext = extension.strip().lower()
        if not ext.startswith("."):
            ext = "." + ext
        clauses.append("extension = ?")
        params.append(ext)
    if search.strip():
        clauses.append("filename LIKE ?")
        params.append(f"%{search.strip()}%")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = int(conn.execute(f"SELECT COUNT(*) FROM lnl_templates {where}", params).fetchone()[0])
    items = [
        dict(r)
        for r in conn.execute(
            f"SELECT * FROM lnl_templates {where} ORDER BY category, filename LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
    ]
    by_category = [
        dict(r)
        for r in conn.execute(
            "SELECT category, COUNT(*) AS count, SUM(size_bytes) AS total_bytes FROM lnl_templates GROUP BY category ORDER BY count DESC"
        ).fetchall()
    ]
    return {"total": total, "by_category": by_category, "items": items}


def list_audit_logs(
    conn: sqlite3.Connection,
    *,
    entity: str = "",
    action: str = "",
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if entity.strip():
        clauses.append("entity = ?")
        params.append(entity.strip())
    if action.strip():
        clauses.append("action = ?")
        params.append(action.strip().upper())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = int(conn.execute(f"SELECT COUNT(*) FROM audit_log {where}", params).fetchone()[0])
    rows = conn.execute(
        f"SELECT * FROM audit_log {where} ORDER BY id DESC LIMIT ? OFFSET ?",
        [*params, limit, offset],
    ).fetchall()
    items = []
    for r in rows:
        item = dict(r)
        item["details"] = json.loads(item.pop("details_json", "{}"))
        items.append(item)
    return {"total": total, "items": items}


def update_hotel_config(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    current = get_hotel_config(conn)
    hotel_name = _opt_str(payload, "hotel_name", str(current["hotel_name"]))
    address = _opt_str(payload, "address", str(current["address"]))
    phone = _opt_str(payload, "phone", str(current["phone"]))
    currency = _opt_str(payload, "currency", str(current["currency"])).upper()
    if not hotel_name or not currency:
        raise ValidationError("hotel_name dan currency tidak boleh kosong.")

    total_rooms = _parse_int(
        payload.get("total_rooms", current["total_rooms"]),
        "total_rooms",
        default=int(current["total_rooms"]),
        minimum=1,
    )
    sc_rate = _parse_float(
        payload.get("service_charge_rate", current["service_charge_rate"]),
        "service_charge_rate",
        default=float(current["service_charge_rate"]),
        allow_zero=True,
        allow_negative=False,
    )
    tax_rate = _parse_float(
        payload.get("gov_tax_rate", current["gov_tax_rate"]),
        "gov_tax_rate",
        default=float(current["gov_tax_rate"]),
        allow_zero=True,
        allow_negative=False,
    )
    if sc_rate > 1.0 or tax_rate > 1.0:
        raise ValidationError("Tarif service_charge_rate dan gov_tax_rate harus dalam rentang 0.0 sampai 1.0.")

    raw_bdate = payload.get("business_date")
    business_date = str(current["business_date"]).strip() if raw_bdate is None or raw_bdate == "" else raw_bdate
    _parse_iso_date(business_date, "business_date")
    business_date = str(business_date).strip()

    now = utc_now_iso()
    conn.execute(
        """UPDATE hotel_config
           SET hotel_name = ?, address = ?, phone = ?, currency = ?, total_rooms = ?,
               service_charge_rate = ?, gov_tax_rate = ?, business_date = ?, updated_at = ?
           WHERE id = 1""",
        (hotel_name, address, phone, currency, total_rooms, round(sc_rate, 4), round(tax_rate, 4), business_date, now),
    )
    _log_audit(
        conn,
        "owner",
        "hotel_config",
        "1",
        "UPDATE",
        {"business_date": business_date, "total_rooms": total_rooms, "service_charge_rate": sc_rate, "gov_tax_rate": tax_rate},
    )
    conn.commit()
    return get_hotel_config(conn)


def list_owner_datasets(conn: sqlite3.Connection, api_v1_url: str) -> list[dict[str, Any]]:
    base = api_v1_url.rstrip("/")
    tables = _list_sqlite_tables(conn)
    datasets: list[dict[str, Any]] = []
    for tbl in tables:
        cols = _get_table_columns(conn, tbl)
        row_count = int(conn.execute(f'SELECT COUNT(*) FROM "{tbl}"').fetchone()[0])
        desc, origin = DATASET_CATALOG_META.get(tbl, ("Tabel Data Lokal vhp-linux", "vhp_linux.db"))
        datasets.append(
            {
                "table_name": tbl,
                "description": desc,
                "origin": origin,
                "row_count": row_count,
                "column_count": len(cols),
                "columns": cols,
                "data_url": f"{base}/owner/datasets/{tbl}",
                "export_json_url": f"{base}/owner/datasets/{tbl}/export?format=json",
                "export_csv_url": f"{base}/owner/datasets/{tbl}/export?format=csv",
                "export_ndjson_url": f"{base}/owner/datasets/{tbl}/export?format=ndjson",
            }
        )
    return datasets


PII_COLUMNS_BY_TABLE: dict[str, frozenset[str]] = {
    "pos_transactions": frozenset({"guest_name"}),
    "guest": frozenset({"full_name", "id_number", "phone", "email"}),
}


def _mask_row_pii_if_needed(table_name: str, item: dict[str, Any], reveal_pii: bool) -> dict[str, Any]:
    if reveal_pii:
        return item
    pii_cols = PII_COLUMNS_BY_TABLE.get(table_name)
    if not pii_cols:
        return item
    for col in pii_cols:
        if item.get(col):
            item[col] = mask_guest_name(str(item[col]))
    return item


def _build_dataset_query(
    conn: sqlite3.Connection,
    table_name: str,
    *,
    search: str = "",
    sort_by: str = "",
    sort_dir: str = "asc",
    reveal_pii: bool = True,
) -> tuple[str, list[dict[str, Any]], str, list[Any], str]:
    valid_tables = set(_list_sqlite_tables(conn))
    tname = table_name.strip()
    if tname not in valid_tables:
        raise NotFoundError(f"Dataset/tabel '{tname}' tidak ditemukan di basis data lokal vhp-linux.")

    cols = _get_table_columns(conn, tname)
    col_names = [c["name"] for c in cols]

    direction = sort_dir.strip().lower() or "asc"
    if direction not in ("asc", "desc"):
        raise ValidationError(f"Parameter sort_dir tidak valid: {sort_dir!r} (gunakan 'asc' atau 'desc').")

    if sort_by.strip():
        chosen_sort = sort_by.strip()
        if chosen_sort not in col_names:
            raise ValidationError(
                f"Kolom sort_by '{chosen_sort}' tidak ada di tabel '{tname}'. Kolom tersedia: {', '.join(col_names)}"
            )
        order_sql = f'ORDER BY "{chosen_sort}" {direction.upper()}'
    else:
        pk_cols = [c["name"] for c in cols if c["primary_key"]]
        if pk_cols:
            order_sql = f'ORDER BY "{pk_cols[0]}" {direction.upper()}'
        else:
            order_sql = f"ORDER BY rowid {direction.upper()}"

    where_sql = ""
    params: list[Any] = []
    if search.strip():
        hidden_cols = PII_COLUMNS_BY_TABLE.get(tname, frozenset()) if not reveal_pii else frozenset()
        searchable_cols = [c for c in col_names if c not in hidden_cols]
        pat = f"%{search.strip()}%"
        where_sql = "WHERE " + " OR ".join(f'CAST("{c}" AS TEXT) LIKE ?' for c in searchable_cols)
        params = [pat] * len(searchable_cols)

    return tname, cols, where_sql, params, order_sql


def query_owner_dataset(
    conn: sqlite3.Connection,
    table_name: str,
    *,
    search: str = "",
    sort_by: str = "",
    sort_dir: str = "asc",
    limit: int = 100,
    offset: int = 0,
    reveal_pii: bool = True,
) -> dict[str, Any]:
    tname, cols, where_sql, params, order_sql = _build_dataset_query(
        conn,
        table_name,
        search=search,
        sort_by=sort_by,
        sort_dir=sort_dir,
        reveal_pii=reveal_pii,
    )
    total = int(conn.execute(f'SELECT COUNT(*) FROM "{tname}" {where_sql}', params).fetchone()[0])
    rows_raw = conn.execute(
        f'SELECT * FROM "{tname}" {where_sql} {order_sql} LIMIT ? OFFSET ?',
        [*params, limit, offset],
    ).fetchall()
    items = [_mask_row_pii_if_needed(tname, dict(r), reveal_pii) for r in rows_raw]

    desc, origin = DATASET_CATALOG_META.get(tname, ("Tabel Data Lokal vhp-linux", "vhp_linux.db"))
    return {
        "table_name": tname,
        "description": desc,
        "origin": origin,
        "columns": cols,
        "total": total,
        "count": len(items),
        "limit": limit,
        "offset": offset,
        "has_more": offset + len(items) < total,
        "pii_masked": (tname in PII_COLUMNS_BY_TABLE and not reveal_pii),
        "items": items,
    }


def prepare_owner_dataset_export(
    conn: sqlite3.Connection,
    table_name: str,
    *,
    fmt: str = "json",
    search: str = "",
    sort_by: str = "",
    sort_dir: str = "asc",
    reveal_pii: bool = True,
    chunk_size: int = 500,
) -> tuple[str, str, Iterator[bytes]]:
    """Memvalidasi parameter dan mengembalikan iterator streaming UTF-8 (tanpa memuat seluruh tabel ke RAM)."""
    norm_fmt = fmt.strip().lower() or "json"
    if norm_fmt not in ("json", "csv", "ndjson"):
        raise ValidationError(f"Format ekspor tidak valid: {fmt!r} (gunakan json, csv, atau ndjson).")

    tname, cols, where_sql, params, order_sql = _build_dataset_query(
        conn,
        table_name,
        search=search,
        sort_by=sort_by,
        sort_dir=sort_dir,
        reveal_pii=reveal_pii,
    )
    pii_masked = tname in PII_COLUMNS_BY_TABLE and not reveal_pii
    fieldnames = [c["name"] for c in cols]

    if norm_fmt == "json":
        total = int(conn.execute(f'SELECT COUNT(*) FROM "{tname}" {where_sql}', params).fetchone()[0])
        media_type = "application/json; charset=utf-8"
        filename = f"vhp_{tname}.json"

        def _iter_json() -> Iterator[bytes]:
            header = (
                "{\n"
                f'  "table_name": {json.dumps(tname, ensure_ascii=False)},\n'
                f'  "total": {total},\n'
                '  "data_source": "vhp_cloud_readonly",\n'
                f'  "pii_masked": {json.dumps(pii_masked)},\n'
                '  "items": ['
            )
            yield header.encode("utf-8")
            cur = conn.execute(f'SELECT * FROM "{tname}" {where_sql} {order_sql}', params)
            first = True
            while True:
                batch = cur.fetchmany(chunk_size)
                if not batch:
                    break
                parts: list[str] = []
                for r in batch:
                    item = _mask_row_pii_if_needed(tname, dict(r), reveal_pii)
                    prefix_sep = "\n    " if first else ",\n    "
                    first = False
                    parts.append(prefix_sep + json.dumps(item, ensure_ascii=False))
                yield "".join(parts).encode("utf-8")
            yield ("\n  ]\n}\n" if not first else "]\n}\n").encode("utf-8")

        return media_type, filename, _iter_json()

    if norm_fmt == "ndjson":
        media_type = "application/x-ndjson; charset=utf-8"
        filename = f"vhp_{tname}.ndjson"

        def _iter_ndjson() -> Iterator[bytes]:
            cur = conn.execute(f'SELECT * FROM "{tname}" {where_sql} {order_sql}', params)
            while True:
                batch = cur.fetchmany(chunk_size)
                if not batch:
                    break
                lines = [
                    json.dumps(_mask_row_pii_if_needed(tname, dict(r), reveal_pii), ensure_ascii=False) + "\n"
                    for r in batch
                ]
                yield "".join(lines).encode("utf-8")

        return media_type, filename, _iter_ndjson()

    media_type = "text/csv; charset=utf-8"
    filename = f"vhp_{tname}.csv"

    def _iter_csv() -> Iterator[bytes]:
        buf = io.StringIO()
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        yield buf.getvalue().encode("utf-8")
        cur = conn.execute(f'SELECT * FROM "{tname}" {where_sql} {order_sql}', params)
        while True:
            batch = cur.fetchmany(chunk_size)
            if not batch:
                break
            buf.seek(0)
            buf.truncate(0)
            for r in batch:
                writer.writerow(_mask_row_pii_if_needed(tname, dict(r), reveal_pii))
            yield buf.getvalue().encode("utf-8")

    return media_type, filename, _iter_csv()


def export_owner_dataset(
    conn: sqlite3.Connection,
    table_name: str,
    *,
    fmt: str = "json",
    search: str = "",
    sort_by: str = "",
    sort_dir: str = "asc",
    reveal_pii: bool = True,
) -> tuple[str, str, str]:
    media_type, filename, chunks = prepare_owner_dataset_export(
        conn,
        table_name,
        fmt=fmt,
        search=search,
        sort_by=sort_by,
        sort_dir=sort_dir,
        reveal_pii=reveal_pii,
    )
    return b"".join(chunks).decode("utf-8"), media_type, filename


def get_owner_access_status(conn: sqlite3.Connection, settings: Settings) -> dict[str, Any]:
    datasets = list_owner_datasets(conn, settings.api_v1_url)
    summary = get_bootstrap_summary(conn)
    total_rows = sum(d["row_count"] for d in datasets)
    cloud_proc_count = int(conn.execute("SELECT COUNT(*) FROM rea_cloud_procedures").fetchone()[0])
    o4glrt_present = settings.cloud_o4glrt_jar.is_file() or (
        settings.cloud_runtime_dir.is_dir()
        and any(p.name.lower() == "o4glrt.jar" for p in settings.cloud_runtime_dir.glob("*.jar"))
    )
    return {
        "access_mode": settings.access_mode,
        "auth_required": settings.auth_required,
        "loopback_only": not settings.auth_required,
        "owner_full_data_access": settings.owner_full_data_access,
        "owner_reveal_pii": settings.owner_reveal_pii,
        "data_mode": settings.data_mode,
        "headless_mode": settings.headless_mode,
        "mcp_enabled": settings.mcp_enabled,
        "api_mcp_url": settings.api_mcp_url,
        "dummy_data_used": False,
        "local_exports_used": False,
        "readonly_windows_source": settings.readonly_windows_source,
        "cloud_sync_enabled": settings.cloud_sync_enabled,
        "cloud_readonly": settings.cloud_readonly,
        "cloud_appserver_url": settings.cloud_appserver_url,
        "cloud_o4glrt_jar_present": o4glrt_present,
        "cloud_credentials_configured": settings.cloud_credentials_configured,
        "cloud_readonly_procedures": cloud_proc_count,
        "cloud_production_touched": False,
        "dataset_summary": {
            "total_tables": len(datasets),
            "total_rows": total_rows,
            "populated_tables": sum(1 for d in datasets if d["row_count"] > 0),
        },
        "provenance": summary,
        "config": settings.public_dict(),
        "data_boundary": (
            "Mode 100% murni VHP Cloud Read-Only tanpa data ekspor lokal (nol Output File.txt, nol vhpprint.txt, "
            "nol DRR-SHY.xls, nol VHP.xls) dan tanpa data dummy. "
            f"Konektor BACA-SAJA VHP Cloud AppServer ({settings.cloud_appserver_url}, katalog {cloud_proc_count} prosedur "
            "read-*bl.p dengan 133 aman live + 6 berisiko tulis diblokir + read-gl-acctbl.p terbatas case-type 1..7) serta server MCP aktif sesuai izin pemilik; "
            "berkas Windows lokal dan data tulis/hapus di cloud tetap terlindungi penuh."
        ),
    }
