"""Parser Excel BIFF8 (.xls) murni Python + olefile untuk templat fo-excel/DRR-SHY.xls."""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Any

import olefile


def _decode_rk(rk: int) -> float:
    if rk & 2:
        signed_val = struct.unpack("<i", struct.pack("<I", rk))[0]
        val = float(signed_val >> 2)
    else:
        val = struct.unpack("<d", struct.pack("<II", 0, rk & 0xFFFFFFFC))[0]
    if rk & 1:
        val /= 100.0
    return val


def _read_sst_from_chunks(chunks: list[bytes]) -> list[str]:
    _, unique_count = struct.unpack_from("<II", chunks[0], 0)
    ci, off = 0, 8

    def read_raw(n: int) -> bytes:
        nonlocal ci, off
        out = bytearray()
        while len(out) < n:
            if off >= len(chunks[ci]):
                ci += 1
                off = 0
            take = min(n - len(out), len(chunks[ci]) - off)
            out.extend(chunks[ci][off : off + take])
            off += take
        return bytes(out)

    def read_chars(n: int, is_u16: bool) -> str:
        nonlocal ci, off
        parts: list[str] = []
        rem = n
        while rem > 0:
            if off >= len(chunks[ci]):
                ci += 1
                is_u16 = bool(chunks[ci][0] & 1)
                off = 1
            bpc = 2 if is_u16 else 1
            take = min(rem, (len(chunks[ci]) - off) // bpc)
            raw = chunks[ci][off : off + take * bpc]
            parts.append(raw.decode("utf-16le" if is_u16 else "latin-1", errors="replace"))
            off += take * bpc
            rem -= take
        return "".join(parts)

    sst: list[str] = []
    for _ in range(unique_count):
        if off >= len(chunks[ci]):
            ci += 1
            off = 0
        cch, flags = struct.unpack("<HB", read_raw(3))
        is_u16 = bool(flags & 1)
        has_ext = bool(flags & 4)
        has_rt = bool(flags & 8)
        rt_runs = struct.unpack("<H", read_raw(2))[0] if has_rt else 0
        ext_sz = struct.unpack("<I", read_raw(4))[0] if has_ext else 0
        text = read_chars(cch, is_u16)
        if rt_runs:
            read_raw(rt_runs * 4)
        if ext_sz:
            read_raw(ext_sz)
        sst.append(text)
    return sst


def _decode_sst(recs: list[tuple[int, bytes, int]]) -> list[str]:
    for idx, (rid, data, _) in enumerate(recs):
        if rid != 0x00FC:
            continue
        chunks = [data]
        j = idx + 1
        while j < len(recs) and recs[j][0] == 0x003C:
            chunks.append(recs[j][1])
            j += 1
        return _read_sst_from_chunks(chunks)
    return []


def read_biff8_workbook(xls_path: Path) -> dict[str, dict[tuple[int, int], Any]]:
    """Membaca semua worksheet BIFF8 menjadi peta {(row, col): value}."""
    if not xls_path.is_file():
        raise FileNotFoundError(f"Berkas Excel tidak ditemukan: {xls_path}")

    with olefile.OleFileIO(xls_path) as ole:
        wb = ole.openstream("Workbook").read()

    pos = 0
    recs: list[tuple[int, bytes, int]] = []
    while pos + 4 <= len(wb):
        rid, rlen = struct.unpack_from("<HH", wb, pos)
        recs.append((rid, wb[pos + 4 : pos + 4 + rlen], pos))
        pos += 4 + rlen

    sst = _decode_sst(recs)
    sheets: list[tuple[str, int]] = []
    for rid, data, _ in recs:
        if rid == 0x0085:
            lb_pos, _, _, name_len = struct.unpack_from("<IBBB", data, 0)
            is_u16 = bool(data[7] & 1)
            raw_name = data[8 : 8 + name_len * (2 if is_u16 else 1)]
            name = raw_name.decode("utf-16le" if is_u16 else "latin-1", errors="replace")
            sheets.append((name, lb_pos))

    result: dict[str, dict[tuple[int, int], Any]] = {}
    for sname, spos in sheets:
        cells: dict[tuple[int, int], Any] = {}
        in_sheet = False
        last_formula_rc: tuple[int, int] | None = None
        for rid, data, rpos in recs:
            if rpos == spos:
                in_sheet = True
            if not in_sheet:
                continue
            if rid == 0x000A:
                break
            if rid == 0x00FD:
                r, c, _, si = struct.unpack_from("<HHHI", data, 0)
                cells[(r, c)] = sst[si] if si < len(sst) else ""
                last_formula_rc = None
            elif rid == 0x0204:
                r, c, _, nlen = struct.unpack_from("<HHHH", data, 0)
                cells[(r, c)] = data[8 : 8 + nlen].decode("latin-1", errors="replace")
                last_formula_rc = None
            elif rid == 0x0203:
                r, c, _, val = struct.unpack_from("<HHHd", data, 0)
                cells[(r, c)] = float(val)
                last_formula_rc = None
            elif rid == 0x027E:
                r, c, _, rk = struct.unpack_from("<HHHI", data, 0)
                cells[(r, c)] = _decode_rk(rk)
                last_formula_rc = None
            elif rid == 0x00BD:
                r, c_first = struct.unpack_from("<HH", data, 0)
                c_last = struct.unpack_from("<H", data, len(data) - 2)[0]
                for i in range(c_last - c_first + 1):
                    _, rk = struct.unpack_from("<HI", data, 4 + i * 6)
                    cells[(r, c_first + i)] = _decode_rk(rk)
                last_formula_rc = None
            elif rid == 0x0006:
                r, c, _ = struct.unpack_from("<HHH", data, 0)
                if data[12:14] != b"\xff\xff":
                    val = struct.unpack_from("<d", data, 6)[0]
                    cells[(r, c)] = float(val)
                    last_formula_rc = None
                else:
                    last_formula_rc = (r, c)
            elif rid == 0x0207 and last_formula_rc is not None:
                cch, flags = struct.unpack_from("<HB", data, 0)
                is_u16 = bool(flags & 1)
                raw = data[3 : 3 + cch * (2 if is_u16 else 1)]
                cells[last_formula_rc] = raw.decode("utf-16le" if is_u16 else "latin-1", errors="replace")
                last_formula_rc = None
        result[sname] = cells

    return result
