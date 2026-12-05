"""Parser biner baca-saja untuk Progress OpenEdge 10.2B Type-I Storage Area (.d1).

Mengekstrak metadata skema kanonis (_File, _Field, _Index, _Index-Field),
menghitung jumlah rekaman tabel pengguna, dan menyimpulkan graf relasi antar tabel
dari kunci primer/unik serta kolom kunci domain VHP.
"""

from __future__ import annotations

import hashlib
import struct
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

BLOCK_SIZE = 4096
RM_BLOCK_TYPE = 3
REC_TAG_V10 = 0xE7

# Kolom kunci domain kanonis e1-VHP beserta tabel pemilik utamanya.
DOMAIN_KEY_OWNERS: dict[str, str] = {
    "resnr": "reservation",
    "gastnr": "guest",
    "zinr": "zimmer",
    "zikatnr": "zimkateg",
    "rechnr": "bill",
    "artnr": "artikel",
    "departement": "hoteldpt",
    "fibukonto": "gl-acct",
    "lief-nr": "l-lieferant",
    "lager-nr": "l-lager",
    "bediener-nr": "bediener",
    "userinit": "bediener",
    "argtnr": "arrangement",
    "segmentcode": "segment",
    "waehrungsnr": "waehrung",
    "kontcode": "kontline",
    "raum": "bk-raum",
    "veran-nr": "bk-veran",
    "docu-nr": "l-orderhdr",
    "kategorie": "l-hauptgrp",
    "zwkum": "zwkum",
    "endkum": "ekum",
}


@dataclass(frozen=True)
class OpenEdgeField:
    recid: int
    table_name: str
    field_name: str
    data_type: str
    fmt: str
    label: str
    order: int
    rpos: int
    extent: int = 0


@dataclass(frozen=True)
class OpenEdgeIndex:
    recid: int
    table_name: str
    index_name: str
    is_unique: bool
    is_primary: bool
    fields: tuple[str, ...]


@dataclass(frozen=True)
class OpenEdgeTable:
    recid: int
    file_number: int
    table_name: str
    description: str
    is_system: bool
    field_count: int = 0
    index_count: int = 0
    record_count: int = 0


@dataclass(frozen=True)
class TableRelation:
    source_table: str
    target_table: str
    join_column: str
    confidence: str
    basis: str


@dataclass
class OpenEdgeSchemaReport:
    source_path: str
    sha256: str
    file_size_bytes: int
    block_size: int
    total_blocks: int
    rm_blocks: int
    total_rm_slots: int
    user_table_count: int
    system_table_count: int
    total_field_count: int
    total_index_count: int
    total_index_field_count: int
    user_record_count: int
    tables: list[OpenEdgeTable] = field(default_factory=list)
    fields: list[OpenEdgeField] = field(default_factory=list)
    indexes: list[OpenEdgeIndex] = field(default_factory=list)
    relations: list[TableRelation] = field(default_factory=list)


def _decode_signed_be(raw: bytes | None) -> int:
    if not raw:
        return 0
    return int.from_bytes(raw, "big", signed=True)


def _decode_text(raw: bytes | None) -> str:
    if not raw:
        return ""
    return raw.decode("latin-1", errors="replace").strip("\x00 ")


def _parse_record_fields(payload: bytes) -> list[bytes | None]:
    """Mengurai kolom panjang-variabel biner Progress v10."""
    fields: list[bytes | None] = []
    i = 0
    n = len(payload)
    while i < n:
        marker = payload[i]
        i += 1
        if marker < 0xF8:
            fields.append(payload[i : i + marker])
            i += marker
        elif marker == 0xF9:
            if i < n:
                skip_count = payload[i]
                i += 1
                fields.extend([b""] * skip_count)
        elif marker == 0xFB:
            if i + 2 <= n:
                length = struct.unpack_from(">H", payload, i)[0]
                i += 2
                fields.append(payload[i : i + length])
                i += length
        elif marker in (0xF8, 0xFA, 0xFD, 0xFE):
            fields.append(None)
        elif marker == 0xFC:
            # Penanda array/extent pada Progress; nilai elemen tetap dilanjutkan.
            fields.append(b"<EXTENT>")
        elif marker == 0xFF:
            break
    return fields


def _reassemble_records(data: bytes) -> tuple[int, int, list[tuple[int, list[bytes | None]]]]:
    if len(data) < BLOCK_SIZE or len(data) % BLOCK_SIZE != 0:
        raise ValueError(
            f"Ukuran berkas .d1 ({len(data)} bita) bukan kelipatan blok {BLOCK_SIZE} bita."
        )

    nblocks = len(data) // BLOCK_SIZE
    rm_blocks = 0
    raw_slots: list[tuple[int, int, bytes]] = []

    for bi in range(nblocks):
        blk = data[bi * BLOCK_SIZE : (bi + 1) * BLOCK_SIZE]
        dbkey, btype = struct.unpack_from("<IB", blk, 0)
        if btype != RM_BLOCK_TYPE:
            continue
        rm_blocks += 1
        numdir = blk[16]
        entries: list[tuple[int, int, int]] = []
        for slot in range(numdir):
            dir_entry = struct.unpack_from("<H", blk, 20 + slot * 2)[0]
            offset = dir_entry & 0x0FFF
            if offset > 0:
                entries.append((slot, dir_entry >> 12, offset))
        entries.sort(key=lambda item: item[2])
        for idx, (slot, flags, offset) in enumerate(entries):
            end = entries[idx + 1][2] if idx + 1 < len(entries) else BLOCK_SIZE
            raw_slots.append((dbkey + slot, flags, blk[offset:end]))

    by_recid = {rid: (fl, raw) for rid, fl, raw in raw_slots}
    continuation_ids = {
        struct.unpack_from(">I", raw, 0)[0]
        for _, fl, raw in raw_slots
        if (fl & 4) and len(raw) >= 4
    }

    parsed: list[tuple[int, list[bytes | None]]] = []
    for rid, fl, raw in raw_slots:
        if rid in continuation_ids:
            continue
        assembled = bytearray()
        cur_fl, cur_raw = fl, raw
        visited = {rid}
        while True:
            if cur_fl & 4:
                if len(cur_raw) < 6:
                    break
                next_rid = struct.unpack_from(">I", cur_raw, 0)[0]
                chunk_len = struct.unpack_from(">H", cur_raw, 4)[0]
                assembled.extend(cur_raw[6 : 6 + chunk_len])
                if next_rid in by_recid and next_rid not in visited:
                    visited.add(next_rid)
                    cur_fl, cur_raw = by_recid[next_rid]
                else:
                    break
            else:
                if len(cur_raw) >= 2:
                    chunk_len = struct.unpack_from(">H", cur_raw, 0)[0]
                    assembled.extend(cur_raw[2 : 2 + chunk_len])
                break

        if len(assembled) < 4:
            continue
        if assembled[0] == REC_TAG_V10:
            skip_len = struct.unpack_from(">H", assembled, 1)[0]
            payload = bytes(assembled[3 + skip_len :])
        else:
            payload = bytes(assembled)
        fields = _parse_record_fields(payload)
        if fields and isinstance(fields[0], bytes) and len(fields[0]) <= 4:
            parsed.append((rid, fields))

    return rm_blocks, len(raw_slots), parsed


def extract_openedge_schema(d1_path: Path) -> OpenEdgeSchemaReport:
    """Membaca localDB/vhp.d1 secara baca-saja dan mengembalikan skema lengkap."""
    if not d1_path.is_file():
        raise FileNotFoundError(f"Berkas basis data OpenEdge tidak ditemukan: {d1_path}")

    raw_bytes = d1_path.read_bytes()
    sha256 = hashlib.sha256(raw_bytes).hexdigest()
    rm_blocks, total_slots, records = _reassemble_records(raw_bytes)

    raw_files: dict[int, tuple[int, str, int, str]] = {}
    raw_fields: dict[int, tuple[int, str, str, str, str, int, int, int]] = {}
    raw_indexes: dict[int, tuple[int, str, bool]] = {}
    raw_index_fields: list[tuple[int, int, int]] = []
    record_counts: Counter[int] = Counter()

    for rid, flds in records:
        tnum = _decode_signed_be(flds[0])
        record_counts[tnum] += 1

        if tnum == -1 and len(flds) >= 5:
            table_name = _decode_text(flds[1])
            prime_idx_recid = _decode_signed_be(flds[2]) if isinstance(flds[2], bytes) else 0
            file_num = _decode_signed_be(flds[3]) if isinstance(flds[3], bytes) else 0
            desc = ""
            if len(flds) > 14 and isinstance(flds[14], bytes):
                desc = _decode_text(flds[14])
            if table_name:
                raw_files[rid] = (file_num, table_name, prime_idx_recid, desc)

        elif tnum == -2 and len(flds) >= 9:
            file_recid = _decode_signed_be(flds[1]) if isinstance(flds[1], bytes) else 0
            fname = _decode_text(flds[2])
            dtype = _decode_text(flds[3])
            label = _decode_text(flds[6]) if len(flds) > 6 else ""
            fmt = _decode_text(flds[8]) if len(flds) > 8 else ""
            rpos = _decode_signed_be(flds[10]) if len(flds) > 10 and isinstance(flds[10], bytes) else 0
            order = _decode_signed_be(flds[12]) if len(flds) > 12 and isinstance(flds[12], bytes) else 0
            extent = (
                _decode_signed_be(flds[15])
                if len(flds) > 15 and isinstance(flds[15], bytes) and flds[15] != b"<EXTENT>"
                else 0
            )
            if fname:
                raw_fields[rid] = (file_recid, fname, dtype, fmt, label, order, rpos, max(0, extent))

        elif tnum == -3 and len(flds) >= 4:
            file_recid = _decode_signed_be(flds[1]) if isinstance(flds[1], bytes) else 0
            iname = _decode_text(flds[2])
            is_unique = _decode_signed_be(flds[3]) == 1 if isinstance(flds[3], bytes) else False
            if iname:
                raw_indexes[rid] = (file_recid, iname, is_unique)

        elif tnum == -4 and len(flds) >= 4:
            idx_recid = _decode_signed_be(flds[1]) if isinstance(flds[1], bytes) else 0
            seq = _decode_signed_be(flds[2]) if isinstance(flds[2], bytes) else 0
            field_recid = _decode_signed_be(flds[3]) if isinstance(flds[3], bytes) else 0
            raw_index_fields.append((idx_recid, seq, field_recid))

    fields_by_table: dict[str, list[OpenEdgeField]] = defaultdict(list)
    field_name_by_recid: dict[int, str] = {}
    all_fields: list[OpenEdgeField] = []

    for frid, (file_recid, fname, dtype, fmt, label, order, rpos, extent) in raw_fields.items():
        field_name_by_recid[frid] = fname
        if file_recid not in raw_files:
            continue
        _, tname, _, _ = raw_files[file_recid]
        obj = OpenEdgeField(
            recid=frid,
            table_name=tname,
            field_name=fname,
            data_type=dtype,
            fmt=fmt,
            label=label,
            order=order,
            rpos=rpos,
            extent=extent,
        )
        fields_by_table[tname].append(obj)
        all_fields.append(obj)

    for flist in fields_by_table.values():
        flist.sort(key=lambda item: (item.order, item.rpos, item.field_name))
    all_fields.sort(key=lambda item: (item.table_name, item.order, item.field_name))

    idx_components: dict[int, list[tuple[int, str]]] = defaultdict(list)
    for idx_recid, seq, field_recid in raw_index_fields:
        fname = field_name_by_recid.get(field_recid)
        if fname:
            idx_components[idx_recid].append((seq, fname))

    indexes_by_table: dict[str, list[OpenEdgeIndex]] = defaultdict(list)
    all_indexes: list[OpenEdgeIndex] = []
    for irid, (file_recid, iname, is_unique) in raw_indexes.items():
        if file_recid not in raw_files:
            continue
        _, tname, prime_idx_recid, _ = raw_files[file_recid]
        comps = tuple(name for _, name in sorted(idx_components.get(irid, [])))
        idx_obj = OpenEdgeIndex(
            recid=irid,
            table_name=tname,
            index_name=iname,
            is_unique=is_unique,
            is_primary=(irid == prime_idx_recid),
            fields=comps,
        )
        indexes_by_table[tname].append(idx_obj)
        all_indexes.append(idx_obj)

    all_indexes.sort(key=lambda item: (item.table_name, not item.is_primary, item.index_name))

    tables: list[OpenEdgeTable] = []
    user_tables: set[str] = set()
    user_record_total = 0

    for rid, (file_num, tname, _, desc) in raw_files.items():
        is_sys = file_num <= 0
        rcount = record_counts.get(file_num, 0)
        if not is_sys:
            user_tables.add(tname)
            user_record_total += rcount
        tables.append(
            OpenEdgeTable(
                recid=rid,
                file_number=file_num,
                table_name=tname,
                description=desc,
                is_system=is_sys,
                field_count=len(fields_by_table.get(tname, [])),
                index_count=len(indexes_by_table.get(tname, [])),
                record_count=rcount,
            )
        )

    tables.sort(key=lambda item: (item.is_system, item.table_name))

    relations = _infer_relations(user_tables, fields_by_table, indexes_by_table)

    return OpenEdgeSchemaReport(
        source_path=str(d1_path),
        sha256=sha256,
        file_size_bytes=len(raw_bytes),
        block_size=BLOCK_SIZE,
        total_blocks=len(raw_bytes) // BLOCK_SIZE,
        rm_blocks=rm_blocks,
        total_rm_slots=total_slots,
        user_table_count=len(user_tables),
        system_table_count=len(tables) - len(user_tables),
        total_field_count=len(all_fields),
        total_index_count=len(all_indexes),
        total_index_field_count=len(raw_index_fields),
        user_record_count=user_record_total,
        tables=tables,
        fields=all_fields,
        indexes=all_indexes,
        relations=relations,
    )


def _infer_relations(
    user_tables: set[str],
    fields_by_table: dict[str, list[OpenEdgeField]],
    indexes_by_table: dict[str, list[OpenEdgeIndex]],
) -> list[TableRelation]:
    """Menyimpulkan relasi kunci asing antar tabel pengguna dari indeks unik dan kunci domain."""
    indexed_cols_by_table: dict[str, set[str]] = {}
    for tname in user_tables:
        cols: set[str] = set()
        for idx in indexes_by_table.get(tname, []):
            cols.update(idx.fields)
        indexed_cols_by_table[tname] = cols

    relations: list[TableRelation] = []
    seen: set[tuple[str, str, str]] = set()

    for tname in sorted(user_tables):
        table_fields = {f.field_name for f in fields_by_table.get(tname, [])}
        for col, owner in DOMAIN_KEY_OWNERS.items():
            if owner not in user_tables or owner == tname:
                continue
            if col not in table_fields:
                continue
            owner_fields = {f.field_name for f in fields_by_table.get(owner, [])}
            if col not in owner_fields:
                continue
            is_indexed = col in indexed_cols_by_table.get(tname, set())
            conf = "high" if is_indexed else "medium"
            basis = "indexed_domain_key" if is_indexed else "shared_domain_key"
            key = (tname, owner, col)
            if key not in seen:
                seen.add(key)
                relations.append(
                    TableRelation(
                        source_table=tname,
                        target_table=owner,
                        join_column=col,
                        confidence=conf,
                        basis=basis,
                    )
                )

    relations.sort(key=lambda item: (item.target_table, item.source_table, item.join_column))
    return relations


def summarize_schema(report: OpenEdgeSchemaReport) -> dict[str, Any]:
    return {
        "source_path": report.source_path,
        "sha256": report.sha256,
        "file_size_bytes": report.file_size_bytes,
        "block_size": report.block_size,
        "total_blocks": report.total_blocks,
        "rm_blocks": report.rm_blocks,
        "user_table_count": report.user_table_count,
        "system_table_count": report.system_table_count,
        "total_field_count": report.total_field_count,
        "total_index_count": report.total_index_count,
        "user_record_count": report.user_record_count,
        "relation_count": len(report.relations),
    }
