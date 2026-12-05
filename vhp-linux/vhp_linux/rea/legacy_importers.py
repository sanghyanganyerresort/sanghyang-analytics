"""Pengimpor baca-saja untuk menyalin data operasional lokal Windows e1-VHP ke vhp-linux.

Seluruh berkas sumber Windows hanya dibuka dalam mode baca. Nilai rekonsiliasi
(Grand TOTAL jumlah & nilai nominal) diverifikasi terhadap baris total di berkas asli.
"""

from __future__ import annotations

import hashlib
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .biff8_xls import read_biff8_workbook

DATE_LINE_RE = re.compile(r"^\d{2}/\d{2}/\d{2}\s")
RECEIVING_RE = re.compile(
    r"^(\d{2}/\d{2}/\d{2})\s+(\d{2})\s+(\d+)\s+(.{32})\s+(\S+)\s+([\d,]+(?:\.\d+)?)\s+(-?[\d,]+\.\d{2})\s+(-?[\d,]+(?:\.\d+)?)\s+(\S+)\s+(.*)$"
)
GRAND_TOTAL_POS_RE = re.compile(r"Grand\s+TOTAL\s+(-?[\d,]+)\s+(-?[\d,]+\.\d{2})")
GRAND_TOTAL_REC_RE = re.compile(r"GRAND\s+TOTAL\s+(-?[\d,]+\.\d{2})\s+(-?[\d,]+(?:\.\d+)?)")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def parse_dmy_short(value: str) -> str:
    """Mengonversi DD/MM/YY menjadi ISO YYYY-MM-DD (pivot 1980 mengikuti -yy 1980 di .pf)."""
    parts = value.strip().split("/")
    if len(parts) != 3:
        raise ValueError(f"Format tanggal tidak dikenal: {value!r}")
    day, month, yr = int(parts[0]), int(parts[1]), int(parts[2])
    if yr < 100:
        year = 2000 + yr if yr < 80 else 1900 + yr
    else:
        year = yr
    return f"{year:04d}-{month:02d}-{day:02d}"


def mask_guest_name(name: str) -> str:
    """Menyamarkan nama tamu untuk tampilan aman UU PDP."""
    cleaned = name.strip()
    if not cleaned:
        return ""
    tokens = cleaned.split()
    masked = []
    for tok in tokens:
        if len(tok) <= 1:
            masked.append("*")
        else:
            masked.append(tok[0] + "*" * min(len(tok) - 1, 5))
    return " ".join(masked)


@dataclass(frozen=True)
class PosJournalRow:
    tx_date: str
    table_no: str
    bill_no: str
    art_no: str
    description: str
    department: str
    qty: int
    amount: float
    tx_time: str
    operator_id: str
    guest_name: str
    order_taker: str
    room_no: str
    fo_article: str


@dataclass
class PosJournalImport:
    source_path: str
    sha256: str
    hotel_name: str
    hotel_address: str
    hotel_phone: str
    period_label: str
    print_timestamp: str
    rows: list[PosJournalRow]
    total_qty: int
    total_amount: float
    reported_grand_qty: int | None
    reported_grand_amount: float | None
    reconciled: bool
    observed_rooms: list[str]
    departments: list[str]


def parse_pos_journal(path: Path) -> PosJournalImport:
    """Mengurai Output File.txt (Restaurant Transaction Journal) secara eksak."""
    if not path.is_file():
        raise FileNotFoundError(f"Berkas jurnal POS tidak ditemukan: {path}")

    sha = sha256_file(path)
    lines = path.read_bytes().decode("latin-1", errors="replace").splitlines()

    hotel_name = lines[1][:65].strip() if len(lines) > 1 else ""
    hotel_address = lines[2][:65].strip() if len(lines) > 2 else ""
    raw_phone = lines[3][:65].strip() if len(lines) > 3 else ""
    hotel_phone = re.sub(r"^Tel\.?\s*", "", raw_phone, flags=re.IGNORECASE).strip()
    period_label = ""
    print_ts = ""
    if len(lines) > 2 and "Period" in lines[2]:
        period_label = lines[2].split("Period", 1)[1].lstrip(" :").strip()
    if len(lines) > 3 and "Date" in lines[3]:
        print_ts = lines[3].split("Date", 1)[1].lstrip(" :").strip()

    rows: list[PosJournalRow] = []
    rooms: set[str] = set()
    depts: set[str] = set()
    reported_qty: int | None = None
    reported_amt: float | None = None
    total_qty = 0
    total_amt = 0.0

    for line_no, ln in enumerate(lines, start=1):
        gt_match = GRAND_TOTAL_POS_RE.search(ln)
        if gt_match:
            reported_qty = int(gt_match.group(1).replace(",", ""))
            reported_amt = float(gt_match.group(2).replace(",", ""))
            continue
        if not DATE_LINE_RE.match(ln):
            continue
        tx_date = parse_dmy_short(ln[0:8])
        table_no = ln[8:16].strip()
        bill_no = ln[16:29].strip()
        art_no = ln[29:39].strip()
        description = ln[40:69].strip()
        department = ln[69:90].strip()
        qty_raw = ln[90:98].strip().replace(",", "")
        amt_raw = ln[98:115].strip().replace(",", "")
        tx_time = ln[116:124].strip()
        operator_id = ln[125:129].strip()
        guest_name = ln[129:162].strip() if len(ln) > 129 else ""
        order_taker = ln[162:171].strip() if len(ln) > 162 else ""
        room_no = ln[171:180].strip() if len(ln) > 171 else ""
        fo_article = ln[180:].strip() if len(ln) > 180 else ""

        try:
            qty = int(qty_raw)
            amount = float(amt_raw)
        except ValueError as exc:
            raise ValueError(f"Baris POS #{line_no} gagal diurai: qty={qty_raw!r}, amt={amt_raw!r}") from exc

        total_qty += qty
        total_amt += amount
        if department:
            depts.add(department)
        if room_no:
            rooms.add(room_no)

        rows.append(
            PosJournalRow(
                tx_date=tx_date,
                table_no=table_no,
                bill_no=bill_no,
                art_no=art_no,
                description=description,
                department=department,
                qty=qty,
                amount=round(amount, 2),
                tx_time=tx_time,
                operator_id=operator_id,
                guest_name=guest_name,
                order_taker=order_taker,
                room_no=room_no,
                fo_article=fo_article,
            )
        )

    total_amt = round(total_amt, 2)
    reconciled = (
        reported_qty is not None
        and reported_amt is not None
        and total_qty == reported_qty
        and abs(total_amt - reported_amt) < 0.01
    )

    return PosJournalImport(
        source_path=str(path),
        sha256=sha,
        hotel_name=hotel_name,
        hotel_address=hotel_address,
        hotel_phone=hotel_phone,
        period_label=period_label,
        print_timestamp=print_ts,
        rows=rows,
        total_qty=total_qty,
        total_amount=total_amt,
        reported_grand_qty=reported_qty,
        reported_grand_amount=reported_amt,
        reconciled=reconciled,
        observed_rooms=sorted(rooms),
        departments=sorted(depts),
    )


@dataclass(frozen=True)
class ReceivingRow:
    receive_date: str
    store_no: str
    art_no: str
    description: str
    unit: str
    unit_price: float
    qty: float
    value: float
    doc_no: str
    delivery_note: str
    operator_id: str
    supplier_name: str
    main_group: str


@dataclass
class ReceivingImport:
    source_path: str
    sha256: str
    period_label: str
    print_timestamp: str
    rows: list[ReceivingRow]
    total_qty: float
    total_value: float
    reported_grand_qty: float | None
    reported_grand_value: float | None
    reconciled: bool
    suppliers: list[str]
    main_groups: list[str]


def parse_receiving_list(path: Path) -> ReceivingImport:
    """Mengurai vhpprint.txt (Receiving List by all suppliers) secara eksak."""
    if not path.is_file():
        raise FileNotFoundError(f"Berkas receiving inventory tidak ditemukan: {path}")

    sha = sha256_file(path)
    lines = path.read_bytes().decode("latin-1", errors="replace").splitlines()

    period_label = ""
    print_ts = ""
    if len(lines) > 2 and "Period" in lines[2]:
        period_label = lines[2].split("Period", 1)[1].lstrip(" :").strip()
    if len(lines) > 3 and "Date" in lines[3]:
        print_ts = lines[3].split("Date", 1)[1].lstrip(" :").strip()

    rows: list[ReceivingRow] = []
    suppliers: set[str] = set()
    groups: set[str] = set()
    cur_group = "GENERAL"
    cur_supplier = "UNKNOWN"
    reported_qty: float | None = None
    reported_val: float | None = None
    total_qty = 0.0
    total_val = 0.0

    for line_no, ln in enumerate(lines, start=1):
        gt_match = GRAND_TOTAL_REC_RE.search(ln)
        if gt_match:
            reported_qty = float(gt_match.group(1).replace(",", ""))
            reported_val = float(gt_match.group(2).replace(",", ""))
            continue
        if ln.startswith("Article's Main Group:"):
            cur_group = ln.split(":", 1)[1].strip() or "GENERAL"
            groups.add(cur_group)
            continue
        if DATE_LINE_RE.match(ln):
            match = RECEIVING_RE.match(ln)
            if not match:
                raise ValueError(f"Baris receiving #{line_no} tidak cocok format VHP: {ln[:90]!r}")
            dt, st, art, desc, unit, price_s, qty_s, val_s, doc, rest = match.groups()
            tail = rest.strip()
            parts = tail.rsplit(None, 1)
            if len(parts) == 2 and len(parts[1]) <= 6:
                delivery_note, op_id = parts[0].strip(), parts[1].strip()
            else:
                delivery_note, op_id = tail, ""
            price = float(price_s.replace(",", ""))
            qty = float(qty_s.replace(",", ""))
            val = float(val_s.replace(",", ""))
            total_qty += qty
            total_val += val
            rows.append(
                ReceivingRow(
                    receive_date=parse_dmy_short(dt),
                    store_no=st,
                    art_no=art,
                    description=desc.strip(),
                    unit=unit.strip(),
                    unit_price=round(price, 2),
                    qty=round(qty, 2),
                    value=round(val, 2),
                    doc_no=doc.strip(),
                    delivery_note=delivery_note,
                    operator_id=op_id,
                    supplier_name=cur_supplier,
                    main_group=cur_group,
                )
            )
            continue
        stripped = ln.strip()
        if (
            ln.startswith("         ")
            and stripped
            and not stripped.startswith("T O T A L")
            and not stripped.startswith("GRAND TOTAL")
            and not set(stripped) <= {"-"}
        ):
            cur_supplier = stripped
            suppliers.add(cur_supplier)

    total_qty = round(total_qty, 2)
    total_val = round(total_val, 2)
    reconciled = (
        reported_qty is not None
        and reported_val is not None
        and abs(total_qty - reported_qty) < 0.05
        and abs(total_val - reported_val) < 1.0
    )

    return ReceivingImport(
        source_path=str(path),
        sha256=sha,
        period_label=period_label,
        print_timestamp=print_ts,
        rows=rows,
        total_qty=total_qty,
        total_value=total_val,
        reported_grand_qty=reported_qty,
        reported_grand_value=reported_val,
        reconciled=reconciled,
        suppliers=sorted(suppliers),
        main_groups=sorted(groups),
    )


@dataclass(frozen=True)
class DrrLine:
    sheet: str
    section: str
    row_no: int
    code: str
    label: str
    today_actual: float
    today_budget: float
    mtd_actual: float
    mtd_budget: float
    ytd_actual: float
    ytd_budget: float
    service_today: float = 0.0
    tax_today: float = 0.0


@dataclass
class DrrWorkbookImport:
    source_path: str
    sha256: str
    report_date: str
    print_date: str
    total_rooms_available: int
    rooms_occupied: int
    occupancy_pct: float
    adr: float
    nett_revenue_today: float
    service_charge_today: float
    gov_tax_today: float
    gross_revenue_today: float
    nett_revenue_mtd: float
    nett_revenue_ytd: float
    room_categories: list[tuple[str, str]]
    segments: list[tuple[str, str, str]]
    payment_articles: list[tuple[str, str]]
    lines: list[DrrLine] = field(default_factory=list)


def _as_raw_float(val: Any) -> float:
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, str):
        cleaned = val.strip().replace(",", "")
        try:
            return float(cleaned)
        except ValueError:
            return 0.0
    return 0.0


def _as_float(val: Any) -> float:
    return round(_as_raw_float(val), 2)


def parse_drr_workbook(xls_path: Path) -> DrrWorkbookImport:
    """Mengurai templat DRR BIFF8 fo-excel/DRR-SHY.xls (Sanghyang Indah Spa Resort)."""
    sha = sha256_file(xls_path)
    wb = read_biff8_workbook(xls_path)
    macro = wb.get("MACRO", {})
    summary = wb.get("Summary", {})

    report_date_raw = str(macro.get((2, 8), "")).strip()
    print_date_raw = str(macro.get((3, 8), "")).strip()
    report_date = parse_dmy_short(report_date_raw) if "/" in report_date_raw else report_date_raw
    print_date = parse_dmy_short(print_date_raw) if "/" in print_date_raw else print_date_raw

    lines: list[DrrLine] = []
    payment_articles: list[tuple[str, str]] = []
    segments: list[tuple[str, str, str]] = []

    # 1. Ekstrak semua baris Summary (REVENUE SUMMARY, PAYMENT SUMMARY, F&B, STATISTICS, SEGMENTS)
    cur_section = "REVENUE SUMMARY"
    room_categories: list[tuple[str, str]] = []
    summary_metrics: dict[str, tuple[float, float, float]] = {}

    for r in sorted({rr for rr, _ in summary}):
        lbl = str(summary.get((r, 1), "")).strip()
        if not lbl:
            continue
        upper = lbl.upper()
        if upper in (
            "REVENUE SUMMARY",
            "PAYMENT SUMMARY",
            "F&B REVENUE",
            "STATISTICS",
            "SEGMENTS",
            "ROOM TYPE",
        ):
            cur_section = upper
            continue

        code_val = ""
        if cur_section == "ROOM TYPE" and " - " in lbl and upper != "TOTAL":
            code_part, name_part = lbl.split("-", 1)
            code_val = code_part.strip()
            room_categories.append((code_val, name_part.strip()))

        raw_today_a = _as_raw_float(summary.get((r, 2), 0.0))
        raw_today_b = _as_raw_float(summary.get((r, 3), 0.0))
        raw_mtd_a = _as_raw_float(summary.get((r, 5), 0.0))
        raw_mtd_b = _as_raw_float(summary.get((r, 6), 0.0))
        raw_ytd_a = _as_raw_float(summary.get((r, 8), 0.0))
        raw_ytd_b = _as_raw_float(summary.get((r, 9), 0.0))

        # Simpan metrik mentah sebelum pembulatan agar rasio persentase (mis. 20/61) presisi penuh.
        summary_metrics[lbl] = (raw_today_a, raw_mtd_a, raw_ytd_a)

        # Normalisasi baris rasio persentase Excel (0..1) ke skala persen (0..100) agar konsisten dengan Night Audit.
        scale = 100.0 if cur_section == "STATISTICS" and lbl.startswith("%") else 1.0
        today_a = round(raw_today_a * scale, 2)
        today_b = round(raw_today_b * scale, 2)
        mtd_a = round(raw_mtd_a * scale, 2)
        mtd_b = round(raw_mtd_b * scale, 2)
        ytd_a = round(raw_ytd_a * scale, 2)
        ytd_b = round(raw_ytd_b * scale, 2)

        lines.append(
            DrrLine(
                sheet="Summary",
                section=cur_section,
                row_no=r,
                code=code_val,
                label=lbl,
                today_actual=today_a,
                today_budget=today_b,
                mtd_actual=mtd_a,
                mtd_budget=mtd_b,
                ytd_actual=ytd_a,
                ytd_budget=ytd_b,
            )
        )

    # 2. Ekstrak baris MACRO (payment articles, departments, segments, room stats)
    macro_section = "MACRO"
    seg_group = "GENERAL"
    for r in sorted({rr for rr, _ in macro}):
        if r < 8:
            continue
        lbl = str(macro.get((r, 1), "")).strip()
        code = str(macro.get((r, 2), "")).strip()
        if not lbl and not code:
            continue
        if lbl and not code and macro.get((r, 3)) is None:
            if lbl in ("FIT - INDIVIDUAL", "TRAVEL AGENT", "CORPORATE", "OTHERS", "COMPLIMENTARY", "HOUSE USE"):
                seg_group = lbl
            else:
                macro_section = lbl
            continue

        if macro_section == "Payment Articles" and code:
            payment_articles.append((code, lbl))
        if code.startswith("rrom-") and lbl and seg_group != "GENERAL":
            seg_code = code.split("-", 1)[1]
            segments.append((seg_code, lbl, seg_group))

        lines.append(
            DrrLine(
                sheet="MACRO",
                section=macro_section,
                row_no=r,
                code=code,
                label=lbl or code,
                today_actual=_as_float(macro.get((r, 3), 0.0)),
                today_budget=_as_float(macro.get((r, 4), 0.0)),
                mtd_actual=_as_float(macro.get((r, 5), 0.0)),
                mtd_budget=_as_float(macro.get((r, 6), 0.0)),
                ytd_actual=_as_float(macro.get((r, 7), 0.0)),
                ytd_budget=_as_float(macro.get((r, 8), 0.0)),
                service_today=_as_float(macro.get((r, 9), 0.0)),
                tax_today=_as_float(macro.get((r, 15), 0.0)),
            )
        )

    # 3. Ekstrak sheet Detail, F&B, dan Boat Rental
    for sheet_name in ("Detail", "F&B", "Boat Rental"):
        scells = wb.get(sheet_name, {})
        sec = sheet_name.upper()
        for r in sorted({rr for rr, _ in scells}):
            if r < 7:
                continue
            lbl = str(scells.get((r, 1), "")).strip()
            if not lbl:
                continue
            today_a = _as_float(scells.get((r, 2), 0.0))
            mtd_col = 7 if sheet_name == "Boat Rental" else 5
            ytd_col = 12 if sheet_name == "Boat Rental" else 8
            lines.append(
                DrrLine(
                    sheet=sheet_name,
                    section=sec,
                    row_no=r,
                    code="",
                    label=lbl,
                    today_actual=today_a,
                    today_budget=_as_float(scells.get((r, 3), 0.0)),
                    mtd_actual=_as_float(scells.get((r, mtd_col), 0.0)),
                    mtd_budget=0.0,
                    ytd_actual=_as_float(scells.get((r, ytd_col), 0.0)),
                    ytd_budget=0.0,
                )
            )

    total_rooms = round(summary_metrics.get("Rooms Available", (61.0, 0.0, 0.0))[0])
    rooms_occ = round(summary_metrics.get("Rooms Occupied", (0.0, 0.0, 0.0))[0])
    occ_pct = round(summary_metrics.get("% Occupancy", (0.0, 0.0, 0.0))[0] * 100.0, 2)
    adr = round(summary_metrics.get("Average Room Rate (Rp.)", (0.0, 0.0, 0.0))[0], 2)
    nett_t_raw, nett_m_raw, nett_y_raw = summary_metrics.get("Nett Revenue", (0.0, 0.0, 0.0))
    nett_t, nett_m, nett_y = round(nett_t_raw, 2), round(nett_m_raw, 2), round(nett_y_raw, 2)
    sc_t = round(summary_metrics.get("Service Charge", (0.0, 0.0, 0.0))[0], 2)
    tax_t = round(summary_metrics.get("Government Tax", (0.0, 0.0, 0.0))[0], 2)
    gross_t = round(summary_metrics.get("Gross Revenue", (0.0, 0.0, 0.0))[0], 2)

    return DrrWorkbookImport(
        source_path=str(xls_path),
        sha256=sha,
        report_date=report_date,
        print_date=print_date,
        total_rooms_available=total_rooms,
        rooms_occupied=rooms_occ,
        occupancy_pct=occ_pct,
        adr=adr,
        nett_revenue_today=nett_t,
        service_charge_today=sc_t,
        gov_tax_today=tax_t,
        gross_revenue_today=gross_t,
        nett_revenue_mtd=nett_m,
        nett_revenue_ytd=nett_y,
        room_categories=room_categories,
        segments=segments,
        payment_articles=payment_articles,
        lines=lines,
    )


def parse_config_profiles(vhp_root: Path) -> list[dict[str, Any]]:
    """Membaca profil konfigurasi .pf, .pfl, .ini, dan VHPPrint/AppSettings.xml secara baca-saja."""
    profiles: list[dict[str, Any]] = []
    config_dir = vhp_root / "config"
    if config_dir.is_dir():
        pf_files = sorted(list(config_dir.glob("*.pf")) + list(config_dir.glob("*.pfl")))
        for pf in pf_files:
            text = pf.read_text(encoding="latin-1", errors="replace")
            params: dict[str, str] = {}
            param_match = re.search(r'-param\s+"([^"]+)"', text)
            if param_match:
                for token in param_match.group(1).split(";"):
                    if "=" in token:
                        k, v = token.split("=", 1)
                        params[k.strip()] = v.strip()
                    elif token.strip():
                        params[token.strip()] = "YES"
            profiles.append(
                {
                    "name": pf.name,
                    "kind": "openedge_pf",
                    "relative_path": f"config/{pf.name}",
                    "sha256": sha256_file(pf),
                    "summary": {
                        "remote_local": params.get("RemoteLocal", "Local"),
                        "apps_host": params.get("AppSHost", ""),
                        "apps_port": params.get("AppSPort", ""),
                        "pos_code": params.get("POS", ""),
                        "keycard": params.get("KEYCARD", ""),
                        "com_port": params.get("CODE", ""),
                        "winprinter": params.get("WINPRINTER", ""),
                    },
                    "raw_content": text,
                }
            )

        for ini in sorted(config_dir.glob("*.ini")):
            text = ini.read_text(encoding="latin-1", errors="replace")
            sections = re.findall(r"^\[([^\]]+)\]", text, flags=re.MULTILINE)
            propath_match = re.search(r"^PROPATH=(.*)$", text, flags=re.MULTILINE)
            profiles.append(
                {
                    "name": ini.name,
                    "kind": "openedge_ini",
                    "relative_path": f"config/{ini.name}",
                    "sha256": sha256_file(ini),
                    "summary": {
                        "section_count": len(sections),
                        "sections": sections[:12],
                        "propath_entries": len([p for p in propath_match.group(1).split(",") if p.strip()])
                        if propath_match
                        else 0,
                    },
                    "raw_content": text,
                }
            )

    xml_path = vhp_root / "VHPPrint" / "AppSettings.xml"
    if xml_path.is_file():
        raw_xml = xml_path.read_text(encoding="utf-8", errors="replace")
        root = ET.fromstring(raw_xml)
        summary = {
            "printer_name": root.findtext("printerName", ""),
            "paper_name": root.findtext("paper/name", ""),
            "paper_width": root.findtext("paper/width", ""),
            "paper_height": root.findtext("paper/height", ""),
            "file_path": root.findtext("filePath", ""),
            "max_row_per_page": root.findtext("maxRowPerPage", ""),
            "orientation": root.findtext("setOrientation", ""),
            "print_preview": root.findtext("isPrintPreview", ""),
        }
        profiles.append(
            {
                "name": "AppSettings.xml",
                "kind": "vhpprint_xml",
                "relative_path": "VHPPrint/AppSettings.xml",
                "sha256": sha256_file(xml_path),
                "summary": summary,
                "raw_content": raw_xml,
            }
        )

    return profiles


def scan_lnl_templates(vhp_root: Path) -> list[dict[str, Any]]:
    """Menginventarisasi seluruh templat laporan LNL/ tanpa menyentuh berkas asli."""
    lnl_dir = vhp_root / "LNL"
    if not lnl_dir.is_dir():
        return []
    templates: list[dict[str, Any]] = []
    for entry in sorted(lnl_dir.iterdir()):
        if not entry.is_file():
            continue
        suffix = entry.suffix.lower()
        if suffix not in (".lst", ".lsp", ".lsv", ".jpg", ".pdf"):
            continue
        category = "Lainnya"
        lname = entry.name.lower()
        if lname.startswith(("fo-", "mb-", "ns-", "pj-", "ct-", "vip-", "advance", "confirm")):
            category = "Front Office & Folio"
        elif lname.startswith(("ar-", "ap-", "trial", "gl-")):
            category = "Accounting (AR/AP/GL)"
        elif lname.startswith(("stock-", "supply-", "slow-")):
            category = "Inventory & Purchasing"
        elif lname.startswith(("rm-", "rmrev", "segm", "source", "annual", "top50")):
            category = "Revenue & Statistik"
        elif suffix == ".jpg":
            category = "Aset Logo"
        templates.append(
            {
                "filename": entry.name,
                "extension": suffix,
                "size_bytes": entry.stat().st_size,
                "category": category,
            }
        )
    return templates
