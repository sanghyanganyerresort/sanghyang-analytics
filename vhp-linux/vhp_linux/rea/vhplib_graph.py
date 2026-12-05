"""Analis statis baca-saja untuk peta modul vhplib/ (.pl, .r UI/BL, dan .p)."""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field
from pathlib import Path

PROC_CALL_RE = re.compile(rb"[A-Za-z0-9_-]{3,55}(?:bl|BL|ui|UI)\.(?:p|r)")
PL_MEMBER_RE = re.compile(rb"[A-Za-z0-9_-]{2,60}\.(?:r|p)")
PL_MAGIC_V10 = b"\xd7\x07"
PL_TOC_PAGE_SIZE = 512
PL_TOC_ENTRY_META_BYTES = 27

MODULE_DOMAIN_MAP: dict[str, str] = {
    "vhpFO1ui.pl": "Front Office (Reservasi, Arrival/Departure, Room Rack)",
    "vhpFO2ui.pl": "Front Office (Guest Profile, Rate, Forecast, Statistik)",
    "vhpFO3ui.pl": "Front Office (Night Audit, Laporan Manajemen, Utilitas)",
    "vhpFOCui.pl": "Front Office Cashier (Folio, Billing, Pembayaran)",
    "vhpHKui.pl": "Housekeeping (Status Kamar, OOO, Linen, Lost & Found)",
    "vhpPOSui.pl": "Point of Sale / Restaurant (Order, Billing, Outlet)",
    "vhpARui.pl": "Accounts Receivable (Piutang, Aging, Statement of Account)",
    "vhpAPui.pl": "Accounts Payable (Hutang Pemasok, Pembayaran, Aging)",
    "vhpGLui.pl": "General Ledger (COA, Jurnal Umum, Neraca, Laba Rugi)",
    "vhpINVui.pl": "Inventory & Stock Control (Receiving, Issue, Opname)",
    "vhpENGui.pl": "Engineering & Maintenance (Work Order, Aset Teknis)",
    "vhpSAui.pl": "Sales & Marketing (Aktivitas Sales, Kontrak, Produksi)",
    "vhpBQui.pl": "Banquet & Event (Reservasi Ruang, Function Sheet)",
    "vhpFAui.pl": "Fixed Assets (Aset Tetap & Penyusutan)",
    "vhpPCui.pl": "Purchasing & Purchase Order (PR, PO, Pemasok)",
    "vhpTLPui.pl": "Telephone / PABX Billing",
    "vhpIFui.pl": "External Interfaces (Keycard, PABX, Tax, Channel Manager)",
    "vhpC1ui.pl": "Konfigurasi Sistem & Master Data 1",
    "vhpC2ui.pl": "Konfigurasi Sistem & Master Data 2",
    "vhpC3ui.pl": "Konfigurasi Sistem & Master Data 3",
    "vhpCLui.pl": "Club Membership & Member Billing",
    "vhpAPTui.pl": "Apartment / Condo Rental",
    "vhpGBui.pl": "Guest Book, ID Scanner & Manajemen Dokumen Tamu",
    "vhpGCui.pl": "General Cashier (Dana Kasir, Giro, Jurnal Kasir Umum)",
    "vhpGOui.pl": "Golf Management (Booking, Caddie, Course, Tarif)",
    "vhpRGui.pl": "Report Generator & Analitik Kompetitor",
    "vhpTBui.pl": "Tablet / iPad Front Office & Tanda Tangan Digital",
    "vhpui.pl": "Kerangka Login, Menu Utama, dan Koneksi AppServer",
    "vhpimgUI.pl": "Aset Gambar UI e1-VHP (BMP/Ikon)",
    "pmsimgUI.pl": "Aset Gambar UI PMS (BMP/Ikon)",
    "vhpbl.pl": "Pustaka Business Logic AppServer (BL)",
}


@dataclass(frozen=True)
class LibraryInfo:
    name: str
    relative_path: str
    size_bytes: int
    domain: str
    member_count: int
    sample_members: tuple[str, ...]


@dataclass(frozen=True)
class ModuleEdge:
    caller_module: str
    callee_proc: str
    layer_edge: str


@dataclass
class VhplibAnalysis:
    ui_r_count: int
    bl_r_count: int
    p_source_count: int
    pl_libraries: list[LibraryInfo] = field(default_factory=list)
    ui_to_bl_edges: list[ModuleEdge] = field(default_factory=list)


def read_pl_toc_entries(pl_path: Path) -> list[tuple[str, int, int]]:
    """Membaca daftar anggota eksak (nama, offset, ukuran) dari TOC biner Progress .pl."""
    file_size = pl_path.stat().st_size
    with pl_path.open("rb") as fh:
        hdr = fh.read(0x26)
        if len(hdr) < 0x22 or hdr[:2] != PL_MAGIC_V10:
            raise ValueError(f"Header pustaka Progress .pl tidak dikenali: {pl_path}")
        toc_off = struct.unpack_from(">I", hdr, 0x1E)[0]
        if toc_off == 0 or toc_off >= file_size:
            raise ValueError(f"Offset TOC pustaka Progress .pl di luar batas: {pl_path} ({toc_off}/{file_size})")
        fh.seek(toc_off)
        toc = fh.read()

    entries: list[tuple[str, int, int]] = []
    for page_start in range(0, len(toc), PL_TOC_PAGE_SIZE):
        page = toc[page_start : page_start + PL_TOC_PAGE_SIZE]
        pos = 0
        while pos + 2 <= len(page):
            tag = page[pos]
            if tag in (0xFE, 0x00):
                break
            if tag != 0xFF:
                break
            name_len = page[pos + 1]
            pos += 2
            if pos + name_len + PL_TOC_ENTRY_META_BYTES > len(page):
                break
            name = page[pos : pos + name_len].decode("latin-1", errors="replace").strip()
            _unk, offset, _flag, size = struct.unpack_from(">HIBI", page, pos + name_len)
            pos += name_len + PL_TOC_ENTRY_META_BYTES
            if name and offset > 0 and size > 0 and offset + size <= file_size:
                entries.append((name, int(offset), int(size)))
    return entries


def read_pl_toc_members(pl_path: Path) -> list[str]:
    """Membaca daftar nama anggota eksak dari Table of Contents (TOC) biner Progress .pl."""
    return [name for name, _off, _size in read_pl_toc_entries(pl_path)]


def analyze_vhplib(vhplib_dir: Path, max_r_scan: int | None = None) -> VhplibAnalysis:
    """Memetakan pustaka .pl (via TOC eksak) dan pemanggilan UI->BL secara baca-saja."""
    if not vhplib_dir.is_dir():
        raise FileNotFoundError(f"Direktori vhplib tidak ditemukan: {vhplib_dir}")

    ui_r_files: list[Path] = []
    bl_r_files: list[Path] = []
    p_files: list[Path] = []
    libraries: list[LibraryInfo] = []

    for entry in sorted(vhplib_dir.iterdir()):
        if not entry.is_file():
            continue
        suffix = entry.suffix.lower()
        if suffix == ".pl":
            members = read_pl_toc_members(entry)
            libraries.append(
                LibraryInfo(
                    name=entry.name,
                    relative_path=f"vhplib/{entry.name}",
                    size_bytes=entry.stat().st_size,
                    domain=MODULE_DOMAIN_MAP.get(entry.name, "Modul e1-VHP"),
                    member_count=len(members),
                    sample_members=tuple(members[:15]),
                )
            )
        elif suffix == ".r":
            ui_r_files.append(entry)
        elif suffix == ".p":
            p_files.append(entry)

    bl_root = vhplib_dir / "BL"
    if bl_root.is_dir():
        bl_pl = bl_root / "vhpbl.pl"
        if bl_pl.is_file():
            members = read_pl_toc_members(bl_pl)
            libraries.append(
                LibraryInfo(
                    name=bl_pl.name,
                    relative_path="vhplib/BL/vhpbl.pl",
                    size_bytes=bl_pl.stat().st_size,
                    domain=MODULE_DOMAIN_MAP["vhpbl.pl"],
                    member_count=len(members),
                    sample_members=tuple(members[:15]),
                )
            )
        for p in bl_root.rglob("*.r"):
            if p.is_file():
                bl_r_files.append(p)

    equip_dir = vhplib_dir / "Equip"
    if equip_dir.is_dir():
        p_files.extend(p for p in equip_dir.glob("*.p") if p.is_file())

    edges: list[ModuleEdge] = []
    seen_edges: set[tuple[str, str]] = set()
    scan_targets = ui_r_files if max_r_scan is None else ui_r_files[:max_r_scan]
    for ui_file in scan_targets:
        raw = ui_file.read_bytes()
        for match in PROC_CALL_RE.findall(raw):
            callee = match.decode("ascii", "replace")
            if callee.lower() == ui_file.name.lower():
                continue
            edge_kind = "UI->BL" if "bl." in callee.lower() else "UI->UI"
            key = (ui_file.name, callee)
            if key not in seen_edges:
                seen_edges.add(key)
                edges.append(ModuleEdge(caller_module=ui_file.name, callee_proc=callee, layer_edge=edge_kind))

    edges.sort(key=lambda e: (e.caller_module, e.callee_proc))
    libraries.sort(key=lambda lib: lib.name.lower())

    return VhplibAnalysis(
        ui_r_count=len(ui_r_files),
        bl_r_count=len(bl_r_files),
        p_source_count=len(p_files),
        pl_libraries=libraries,
        ui_to_bl_edges=edges,
    )
