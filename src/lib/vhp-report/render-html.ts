/**
 * Renderer HTML & SVG murni TypeScript untuk Marked VHP Report (99 laporan berpanah merah
 * lintas 14 modul e1-VHP Pro, tema pastel Combit List & Label, grafik LLCHART, cetakan
 * NiteHist asli, Neraca 3-kasus berimbang Rp 0,00, Laba Rugi perbandingan kustom, serta
 * Indeks Romawi I–V dengan pemetaan halaman eksak).
 *
 * 100% deterministik, tanpa mock data, tanpa kolom 2025 Last Year, tanpa penyebutan mesin AI.
 */

import { svgBarChart, svgGroupedBarChart, svgPieChart } from "./charts";
import {
  cleanNiteHistToHtml,
  escHtml,
  extractNonEmptyCancelBlocks,
  fmtInt,
  fmtNum,
  fmtPct,
  normalizeZero,
  parseAllRf24,
  parseAllRf25,
  parseAllRf54,
  parseAllRf56,
  parseAllRf58,
  parseNum,
} from "./parsers";
import type {
  MarkedRid,
  MarkedVhpIndexMeta,
  MarkedVhpReportInput,
  MarkedVhpReportStats,
  VhpGlAccount,
  VhpOutOfOrderRow,
  VhpPnlMonthStatus,
  VhpPnlRow,
} from "./types";
import { VHP_LOGO_DATA_URI } from "./vhp-logo";

/** Tepat 99 RID berpanah/berkurung merah sesuai Adobe Scan 01 Des 2026.pdf (halaman I–VII). */
export const MARKED_RIDS: readonly MarkedRid[] = [
  // Modul [1] Front Office Reception Reports (9)
  "R008", "R010", "R011", "R012",
  "R019", "R022", "R025", "R026", "R028",
  // Modul [2] Reservation Reports (8) & Modul [3] Cashier Reports (5)
  "R035", "R036", "R037", "R038", "R040",
  "R046", "R047", "R048",
  "R052", "R053", "R055", "R058", "R059",
  // Modul [4] Sales & Marketing (1), [5] Telephone (4), [6] Housekeeping (5)
  "R064",
  "R072", "R073", "R074", "R075",
  "R076", "R079", "R089", "R090", "R091",
  // Modul [7] Banquet (2), [8] Food & Beverage (5), [9] Accounts Receivable (2)
  "R098", "R099",
  "R104", "R110", "R111", "R112", "R113",
  "R120", "R124",
  // Modul [10] Purchasing (5), [11] Inventory & Cost Control (15 main + 5 receiving)
  "R125", "R126", "R127", "R129", "R130",
  "R133", "R135", "R136", "R137", "R138", "R139", "R140", "R141",
  "R143", "R144", "R145", "R146", "R147", "R148", "R149",
  "R150", "R151", "R154", "R155", "R156",
  // Modul [11] Transfer/Outgoing (5), [12] A/P (3), [13] General Cashier (1), [14] GL (1 + BS + 6 schedules)
  "R158", "R164", "R165", "R167", "R168",
  "R169", "R175", "R176",
  "R177",
  "R181",
  "R183", "R184", "R185", "R186", "R187", "R188", "R189",
  // Modul [14] Profit & Loss + 15 Departmental Schedules
  "R190", "R191", "R192", "R193", "R194", "R195", "R196", "R197",
  "R198", "R199", "R200", "R201", "R202", "R203", "R204", "R205",
] as const;

export const MARKED_RID_SET: ReadonlySet<MarkedRid> = new Set(MARKED_RIDS);

interface ModuleTheme {
  hdr: string;
  sub: string;
  row: string;
  alt: string;
  acc: string;
}

const MODULE_THEMES: Record<number, ModuleTheme> = {
  1: { hdr: "#8AC0EC", sub: "#B8D9F7", row: "#D9E8FF", alt: "#EEF5FF", acc: "#0066CC" },
  2: { hdr: "#8AC0EC", sub: "#B8D9F7", row: "#D9E8FF", alt: "#EEF5FF", acc: "#0066CC" },
  3: { hdr: "#8AC0EC", sub: "#B8D9F7", row: "#D9E8FF", alt: "#EEF5FF", acc: "#0066CC" },
  4: { hdr: "#31C1DB", sub: "#83DAE9", row: "#DBF5F9", alt: "#F0FBFD", acc: "#007A99" },
  5: { hdr: "#C8D6E5", sub: "#DDE6F0", row: "#F2F5F8", alt: "#FFFFFF", acc: "#2C3E50" },
  6: { hdr: "#8AC0EC", sub: "#B8D9F7", row: "#D9E8FF", alt: "#EEF5FF", acc: "#0066CC" },
  7: { hdr: "#68DCFD", sub: "#A8ECFE", row: "#C6EFFF", alt: "#EBF9FF", acc: "#007799" },
  8: { hdr: "#6FB7FF", sub: "#9FCFFF", row: "#CEE7FF", alt: "#EDF6FF", acc: "#0055AA" },
  9: { hdr: "#E7A0FE", sub: "#FFCCFF", row: "#FBF1FE", alt: "#FFFFFF", acc: "#5500AA" },
  10: { hdr: "#F0F08A", sub: "#F8FCBE", row: "#FEFDE2", alt: "#FFFFF5", acc: "#776600" },
  11: { hdr: "#F0F08A", sub: "#F8FCBE", row: "#FEFDE2", alt: "#FFFFF5", acc: "#776600" },
  12: { hdr: "#EA8F53", sub: "#F5CCB4", row: "#FFEAD5", alt: "#FFF7EE", acc: "#994400" },
  13: { hdr: "#C8D6E5", sub: "#E0E8F0", row: "#F2F5F8", alt: "#FFFFFF", acc: "#2C3E50" },
  14: { hdr: "#B8F59A", sub: "#C2FCD3", row: "#E0FECB", alt: "#EBFEEC", acc: "#006600" },
};

const ID_MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

const ID_MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
];

export function formatDateShort(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1].slice(2)}`;
}

export function formatPeriodShort(startDate: string, endDate: string): string {
  return `${formatDateShort(startDate)} - ${formatDateShort(endDate)}`;
}

export function formatDateLongId(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  const mon = ID_MONTHS[parseInt(m[2], 10) - 1] ?? m[2];
  return `${m[3]} ${mon} ${m[1]}`;
}

export function formatPeriodLongId(startDate: string, endDate: string): string {
  return `${formatDateLongId(startDate)} – ${formatDateLongId(endDate)}`;
}

export function normalizeLicenseNumber(raw: unknown, fallback = "1316"): string {
  const s = String(raw ?? "").trim().replace(/^license\s*no\.?\s*:?\s*/i, "").trim();
  return s || fallback;
}

function cleanVhpOooReason(raw: unknown): string {
  const s = String(raw ?? "").trim().replace(/\$\d+\s*$/, "").trim();
  return s || "-";
}

function cleanVhpRemark(raw: unknown): string {
  const s = String(raw ?? "").trim().replace(/;&&.*$/, "").trim();
  return s || "-";
}

function shiftYearMonth(ym: string, offsetMonths: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!m) return ym;
  const d = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1 + offsetMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatYearMonthShort(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!m) return ym;
  const mon = ID_MONTHS_SHORT[parseInt(m[2], 10) - 1] ?? m[2];
  return `${mon} ${m[1]}`;
}

function daysInMonth(ym: string): number {
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!m) return 30;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function daysInclusive(startIso: string, endIso: string): number {
  const s = new Date(`${startIso}T00:00:00Z`).getTime();
  const e = new Date(`${endIso}T00:00:00Z`).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 1;
  return Math.max(1, Math.round((e - s) / 86_400_000) + 1);
}

function previousCalendarDayIso(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function monthEndIso(year: number, monthIndex0: number): string {
  const lastDay = new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
  const mm = String(monthIndex0 + 1).padStart(2, "0");
  const dd = String(lastDay).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

type TableRow =
  | ReadonlyArray<string | number>
  | { _kind: "group"; label: string }
  | { _kind: "sub"; cells: ReadonlyArray<string | number> };

function makeTable(
  headers: readonly string[],
  rows: readonly TableRow[],
  aligns: readonly ("l" | "r" | "c")[] | undefined,
  options: {
    totalRow?: ReadonlyArray<string | number>;
    cssClass?: string;
    emptyText?: string;
  } = {},
): string {
  const al = aligns ?? headers.map(() => "l" as const);
  const clsMap: Record<"l" | "r" | "c", string> = { l: "al", r: "ar", c: "ac" };
  const cssClass = options.cssClass ?? "lnl-tbl";
  const emptyText = options.emptyText ?? "Belum ada data pada rentang periode ini";

  const out: string[] = [`<table class="${cssClass}"><thead><tr>`];
  headers.forEach((h, i) => {
    out.push(`<th class="${clsMap[al[i] ?? "l"]}">${escHtml(h)}</th>`);
  });
  out.push("</tr></thead><tbody>");

  if (rows.length === 0) {
    out.push(`<tr><td colspan="${headers.length}" class="ac empty-row">${escHtml(emptyText)}</td></tr>`);
  } else {
    for (const r of rows) {
      if (!Array.isArray(r) && "_kind" in r && r._kind === "group") {
        out.push(`<tr class="grp-row"><td colspan="${headers.length}">${escHtml(r.label)}</td></tr>`);
      } else if (!Array.isArray(r) && "_kind" in r && r._kind === "sub") {
        out.push('<tr class="sub-row">');
        r.cells.forEach((cell, i) => {
          out.push(`<td class="${clsMap[al[i] ?? "l"]}">${escHtml(cell)}</td>`);
        });
        out.push("</tr>");
      } else if (Array.isArray(r)) {
        out.push("<tr>");
        r.forEach((cell, i) => {
          out.push(`<td class="${clsMap[al[i] ?? "l"]}">${escHtml(cell)}</td>`);
        });
        out.push("</tr>");
      }
    }
  }

  if (options.totalRow) {
    out.push('<tr class="tot-row">');
    options.totalRow.forEach((cell, i) => {
      out.push(`<td class="${clsMap[al[i] ?? "l"]}">${escHtml(cell)}</td>`);
    });
    out.push("</tr>");
  }

  out.push("</tbody></table>");
  return out.join("");
}

class MarkedVhpDocBuilder {
  readonly hotelName: string;
  readonly hotelCity: string;
  readonly hotelAdr: string;
  readonly hotelTel: string;
  readonly licNr: string;
  readonly printDate: string;
  readonly defaultPeriodStr: string;
  readonly sections: string[] = [];
  readonly registeredRids: MarkedRid[] = [];
  private afterBanner = false;

  constructor(input: MarkedVhpReportInput) {
    const hi = input.hotelInfo ?? {};
    this.hotelName = String(hi.htlName ?? hi["htl-name"] ?? "SANGHYANG INDAH SPA RESORT").trim();
    this.hotelCity = String(hi.htlCity ?? hi["htl-city"] ?? "Serang").trim();
    this.hotelAdr = String(hi.htlAdr ?? hi["htl-adr"] ?? "Jl. Raya Sirih Km. 128 Anyer").trim();
    this.hotelTel = String(hi.htlTel ?? hi["htl-tel"] ?? "+62254600888").trim();
    this.licNr = normalizeLicenseNumber(hi.licNr ?? hi["lic-nr"]);
    this.printDate = input.printedAtWib;
    this.defaultPeriodStr = formatPeriodShort(input.startDate, input.endDate);
  }

  private resolvePageBreak(requested: boolean): boolean {
    if (this.afterBanner) {
      this.afterBanner = false;
      return false;
    }
    return requested;
  }

  addModuleDivider(modNo: number, modTitle: string, subtitle: string): void {
    const th = MODULE_THEMES[modNo] ?? MODULE_THEMES[1];
    this.afterBanner = true;
    this.sections.push(`
      <section class="mod-banner" style="border-top: 3px solid ${th.acc}; background: ${th.row};">
        <div class="mod-banner-left">
          <div class="mod-banner-code">MODULE [${modNo}]</div>
          <div class="mod-banner-title">[${modNo}] ${escHtml(modTitle)}</div>
          <div class="mod-banner-sub">${escHtml(subtitle)}</div>
        </div>
        <img src="${VHP_LOGO_DATA_URI}" class="vhp-logo-sm" alt="VHPpro"/>
      </section>
    `);
  }

  addLnlReport(
    rid: MarkedRid,
    modNo: number,
    title: string,
    bodyHtml: string,
    options: {
      periodStr?: string;
      recordCount?: number;
      sourceTag?: string;
      pageBreak?: boolean;
    } = {},
  ): void {
    if (!MARKED_RID_SET.has(rid)) return;
    this.registeredRids.push(rid);
    const th = MODULE_THEMES[modNo] ?? MODULE_THEMES[1];
    const pb = this.resolvePageBreak(options.pageBreak ?? true) ? "page-break" : "compact-section";
    const periodStr = options.periodStr ?? this.defaultPeriodStr;
    const recLine = options.recordCount !== undefined ? `Total number of records: ${fmtInt(options.recordCount)}` : "";
    const srcLine = options.sourceTag ? `Source: ${escHtml(options.sourceTag)}` : "";

    this.sections.push(`
      <section class="rpt-wrap mod-${modNo} ${pb}" data-rid="${rid}">
        <h6 class="rid-h">[[${rid}]]</h6>
        <div class="lnl-header" style="border-bottom: 1.5px solid ${th.acc};">
          <div class="lnl-hotel">
            <div class="lnl-hotel-name">${escHtml(this.hotelName)} (${escHtml(this.hotelCity)})</div>
            <div>${escHtml(this.hotelAdr)} | Tel ${escHtml(this.hotelTel)} | Lic. ${escHtml(this.licNr)}</div>
            <div class="lnl-period">Period : ${escHtml(periodStr)} &nbsp;&nbsp;|&nbsp;&nbsp; Report printed on : ${escHtml(this.printDate)}</div>
          </div>
          <div class="lnl-title-box">
            <div class="lnl-title" style="color:${th.acc};">${escHtml(title)}</div>
            <div class="lnl-sub">${srcLine}</div>
          </div>
          <div class="lnl-logo-wrap">
            <img src="${VHP_LOGO_DATA_URI}" class="vhp-logo" alt="VHPpro"/>
          </div>
        </div>
        <div class="lnl-body">${bodyHtml}</div>
        <div class="lnl-footer">
          <span>${recLine}</span>
          <span>${escHtml(title)}</span>
        </div>
      </section>
    `);
  }

  addNativePrintReport(
    rid: MarkedRid,
    modNo: number,
    title: string,
    nitehistLines: readonly string[] | undefined,
    extraNote = "",
    pageBreak = true,
  ): void {
    if (!MARKED_RID_SET.has(rid)) return;
    this.registeredRids.push(rid);
    const pb = this.resolvePageBreak(pageBreak) ? "page-break" : "compact-section";
    const noteHtml = extraNote ? `<div class="vhp-print-note">${escHtml(extraNote)}</div>` : "";
    const contentHtml =
      nitehistLines && nitehistLines.length > 0
        ? cleanNiteHistToHtml(nitehistLines, title)
        : `<div class="note-bar">Belum ada data cetakan server NiteHist pada rentang periode ${escHtml(this.defaultPeriodStr)}.</div>`;

    this.sections.push(`
      <section class="rpt-wrap vhp-print-wrap mod-${modNo} ${pb}" data-rid="${rid}">
        <h6 class="rid-h">[[${rid}]]</h6>
        <div class="vhp-print-bar">
          <span><strong>${escHtml(title)}</strong></span>
          <span>Native VHP Server Printout (NiteHist)</span>
        </div>
        ${noteHtml}
        ${contentHtml}
      </section>
    `);
  }

  addExcelPdfReport(
    rid: MarkedRid,
    title: string,
    subtitle: string,
    bodyHtml: string,
    pageBreak = true,
  ): void {
    if (!MARKED_RID_SET.has(rid)) return;
    this.registeredRids.push(rid);
    const pb = this.resolvePageBreak(pageBreak) ? "page-break" : "compact-section";

    this.sections.push(`
      <section class="rpt-wrap excel-wrap ${pb}" data-rid="${rid}">
        <h6 class="rid-h">[[${rid}]]</h6>
        <div class="xls-header">
          <div>
            <div class="xls-hotel">${escHtml(this.hotelName)}</div>
            <div class="xls-title">${escHtml(title)}</div>
            <div class="xls-sub">${escHtml(subtitle)}</div>
          </div>
          <div style="text-align:right;">
            <img src="${VHP_LOGO_DATA_URI}" class="vhp-logo" alt="VHPpro"/>
            <div style="font-size:7.5pt;color:#333;">VHP GL Financial Statement (PDF Format) &middot; Data VHP Cloud: ${escHtml(this.printDate)}</div>
          </div>
        </div>
        ${bodyHtml}
      </section>
    `);
  }

  addUnavailableNotice(
    rid: MarkedRid,
    modNo: number,
    title: string,
    reason: string,
    relatedNote = "",
    pageBreak = false,
  ): void {
    if (!MARKED_RID_SET.has(rid)) return;
    this.registeredRids.push(rid);
    const th = MODULE_THEMES[modNo] ?? MODULE_THEMES[1];
    const pb = this.resolvePageBreak(pageBreak) ? "page-break" : "compact-section";
    const rel = relatedNote
      ? `<div style="margin-top:3px;color:#222;"><strong>Data terkait yang tersedia:</strong> ${escHtml(relatedNote)}</div>`
      : "";

    this.sections.push(`
      <section class="rpt-wrap mod-${modNo} ${pb} unavail-card" data-rid="${rid}" style="border-left: 3px solid ${th.acc};">
        <h6 class="rid-h">[[${rid}]]</h6>
        <div class="unavail-hdr" style="background:${th.hdr};">
          <span><strong>${escHtml(title)}</strong></span>
          <span>Period: ${escHtml(this.defaultPeriodStr)}</span>
        </div>
        <div class="unavail-body">
          <div><strong>Status Ekspor Baca-Saja VHP Cloud:</strong> ${escHtml(reason)}</div>
          ${rel}
        </div>
      </section>
    `);
  }
}

interface NormalizedGlAccount {
  fiscalYear: number | null;
  fibukonto: string;
  name: string;
  fsType: number;
  deptNo: number;
  deptName: string;
  openingBalance: number;
  actualMonths: number[];
}

function normalizeGlAccount(raw: VhpGlAccount): NormalizedGlAccount {
  const actualRaw = raw.actualMonths ?? raw.actual_months ?? raw.actual ?? [];
  const rawFy = raw.fiscalYear ?? raw.fiscal_year;
  const parsedFy = rawFy !== undefined && rawFy !== null ? Math.trunc(parseNum(rawFy)) : null;
  return {
    fiscalYear: parsedFy && parsedFy >= 2020 ? parsedFy : null,
    fibukonto: String(raw.fibukonto ?? "").trim(),
    name: String(raw.accountName ?? raw.account_name ?? raw.bezeich ?? "").trim(),
    fsType: Math.trunc(parseNum(raw.fsType ?? raw.fs_type ?? raw["fs-type"] ?? 0)),
    deptNo: Math.trunc(parseNum(raw.deptNo ?? raw.dept_no ?? raw.deptnr ?? 0)),
    deptName: String(raw.deptName ?? raw.dept_name ?? "").trim(),
    openingBalance: parseNum(raw.openingBalance ?? raw.opening_balance ?? 0),
    actualMonths: actualRaw.map((x) => parseNum(x)),
  };
}

function getActualAt(acc: NormalizedGlAccount, idx: number): number {
  if (idx < 0 || idx >= acc.actualMonths.length) return 0;
  return parseNum(acc.actualMonths[idx]);
}

function classifyBsSchedule(ac: string, fsType: number): string {
  if (fsType === 4 || fsType === 5) return "LIABILITIES";
  if (fsType === 6) return "EQUITY";
  if (fsType === 2) return "FIXED_ASSETS";
  if (fsType === 3) return "PREPAID_OTHER";
  // fsType === 1 (Current Assets) mengikuti peta kode COA Sanghyang
  if (ac.startsWith("110")) return "CASH_BANK";
  if (ac.startsWith("115") || ac.startsWith("120") || ac.startsWith("121") || ac.startsWith("122")) return "AR";
  if (ac.startsWith("130")) return "INVENTORY";
  return "PREPAID_OTHER";
}

interface NormalizedPnlStatus {
  periodMonth: string;
  status: "closed_gl" | "gl_with_inv" | "live_provisional";
  hasCloseMonth: boolean;
  hasOutToGl: boolean;
  hasJvInv: boolean;
  hasRcvToGl: boolean;
  hasPayroll: boolean;
}

function normalizePnlStatus(raw: VhpPnlMonthStatus): NormalizedPnlStatus {
  return {
    periodMonth: String(raw.periodMonth ?? raw.period_month ?? ""),
    status: raw.status,
    hasCloseMonth: Boolean(raw.hasCloseMonth ?? raw.has_close_month),
    hasOutToGl: Boolean(raw.hasOutToGl ?? raw.has_out_to_gl),
    hasJvInv: Boolean(raw.hasJvInv ?? raw.has_jv_inv),
    hasRcvToGl: Boolean(raw.hasRcvToGl ?? raw.has_rcv_to_gl),
    hasPayroll: Boolean(raw.hasPayroll ?? raw.has_payroll),
  };
}

interface PnlAccountMeta {
  fibukonto: string;
  accountName: string;
  deptNo: number;
  fsType: 7 | 8 | 9 | 10;
}

/**
 * Mengagregasi baris P&L per akun GL dengan deduplikasi otomatis apabila pemanggil
 * mengirim baris mentah `vhp_pnl_entries` (menghindari hitung ganda closed_gl + gl_journal + stock_out).
 */
function aggregatePnlRows(
  rows: readonly VhpPnlRow[],
  statusByMonth: ReadonlyMap<string, NormalizedPnlStatus>,
): { amounts: Map<string, number>; metas: Map<string, PnlAccountMeta> } {
  const amounts = new Map<string, number>();
  const metas = new Map<string, PnlAccountMeta>();
  const byMonth = new Map<string, VhpPnlRow[]>();

  for (const r of rows) {
    const ym = String(r.periodMonth ?? r.period_month ?? "__preagg__");
    const bucket = byMonth.get(ym);
    if (bucket) bucket.push(r);
    else byMonth.set(ym, [r]);
  }

  for (const [ym, monthRows] of byMonth.entries()) {
    const hasSourceKind = monthRows.some((r) => Boolean(r.sourceKind ?? r.source_kind));
    let effective = monthRows;
    if (hasSourceKind) {
      const closedOnly = monthRows.filter((r) => (r.sourceKind ?? r.source_kind) === "closed_gl");
      if (closedOnly.length > 0) {
        effective = closedOnly;
      } else {
        const st = statusByMonth.get(ym);
        const hasOutJournal =
          Boolean(st?.hasOutToGl) ||
          monthRows.some((r) => (r.sourceKind ?? r.source_kind) === "gl_journal" && r.jtype === 3);
        effective = monthRows.filter((r) => {
          const sk = r.sourceKind ?? r.source_kind;
          if (sk === "store_transfer") return false;
          if (sk === "stock_out" && hasOutJournal) return false;
          return true;
        });
      }
    }

    for (const r of effective) {
      const ac = String(r.fibukonto ?? "").trim();
      const fs = (r.fsType ?? r.fs_type ?? 9) as 7 | 8 | 9 | 10;
      const dn = Math.trunc(parseNum(r.deptNo ?? r.dept_no ?? 0));
      const nm = String(r.accountName ?? r.account_name ?? "").trim();
      const key = ac || `DEPT${dn}_FS${fs}_${nm}`;
      amounts.set(key, (amounts.get(key) ?? 0) + parseNum(r.amount));
      if (!metas.has(key)) {
        metas.set(key, {
          fibukonto: ac || "-",
          accountName: nm || ac || "-",
          deptNo: dn,
          fsType: fs,
        });
      }
    }
  }

  return { amounts, metas };
}

export function buildMarkedVhpBodyHtml(input: MarkedVhpReportInput): {
  bodyHtml: string;
  stats: MarkedVhpReportStats;
} {
  const b = new MarkedVhpDocBuilder(input);
  const startDate = input.startDate;
  const endDate = input.endDate;
  const periodStr = formatPeriodShort(startDate, endDate);
  const endDateShort = formatDateShort(endDate);
  const periodDays = daysInclusive(startDate, endDate);
  const comparisonLabel = input.comparisonLabel || formatPeriodShort(input.comparisonStartDate, input.comparisonEndDate);
  const emptyPeriodMsg = `Belum ada data pada rentang periode ${periodStr}`;

  // ---------------------------------------------------------------------------
  // 1. Persiapan arsip harian NiteHist, OOO, dan resplan dalam periode
  // ---------------------------------------------------------------------------
  const sortedArchives = [...(input.dailyArchives ?? [])]
    .map((a) => ({
      reportDate: String(a.reportDate ?? a.report_date ?? "").trim(),
      nitehist: a.nitehistReports ?? a.nitehist_reports ?? {},
      outOfOrder: a.outOfOrder ?? a.out_of_order ?? [],
      resplanRows: a.resplanRows ?? a.resplan_rows ?? [],
    }))
    .filter((a) => a.reportDate.length > 0)
    .sort((x, y) => x.reportDate.localeCompare(y.reportDate));

  const nhByRfDate = (rf: string): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const a of sortedArchives) {
      const lines = a.nitehist[rf];
      if (Array.isArray(lines) && lines.length > 0) {
        out[a.reportDate] = lines;
      }
    }
    return out;
  };

  const latestArchiveForRf = (rf: string): { date: string; lines: string[] } | null => {
    for (let i = sortedArchives.length - 1; i >= 0; i -= 1) {
      const a = sortedArchives[i];
      const lines = a.nitehist[rf];
      if (Array.isArray(lines) && lines.length > 0) {
        return { date: a.reportDate, lines };
      }
    }
    return null;
  };

  const nh25 = nhByRfDate("25");
  const nh24 = nhByRfDate("24");
  const nh52 = nhByRfDate("52");
  const nh54 = nhByRfDate("54");
  const nh56 = nhByRfDate("56");
  const nh58 = nhByRfDate("58");
  const nh11 = nhByRfDate("11");
  const nh74 = nhByRfDate("74");

  const rf25All = parseAllRf25(nh25);
  const rf24Daily = parseAllRf24(nh24);
  const rf56Cash = parseAllRf56(nh56);
  const { rows: rf58Dep, lastOpenDeposit: openPaidDeposit } = parseAllRf58(nh58);
  const rf54Calls = parseAllRf54(nh54);
  const rf52Cancels = extractNonEmptyCancelBlocks(nh52);
  const rf11Cancels = extractNonEmptyCancelBlocks(nh11);
  const rf54Blocks = extractNonEmptyCancelBlocks(nh54);
  const rf74NonEmpty = extractNonEmptyCancelBlocks(nh74);

  const lastRf24 = rf24Daily.length > 0 ? rf24Daily[rf24Daily.length - 1] : null;
  const saleableRooms =
    input.saleableRooms && input.saleableRooms > 0
      ? input.saleableRooms
      : lastRf24 && lastRf24.saleable > 0
        ? lastRf24.saleable
        : 61;

  // Agregasi profil tamu untuk R037 (Repeater)
  const guestStats = new Map<
    string,
    { guest: string; company: string; nat: string; seg: string; nights: number; pax: number; rev: number; last: string }
  >();
  for (const r of rf25All) {
    const existing = guestStats.get(r.guest);
    if (existing) {
      existing.nights += 1;
      existing.pax += r.pax;
      existing.rev += r.rateLocal;
      if (r.date > existing.last) existing.last = r.date;
    } else {
      guestStats.set(r.guest, {
        guest: r.guest,
        company: r.companyTa,
        nat: r.nat,
        seg: r.segment,
        nights: 1,
        pax: r.pax,
        rev: r.rateLocal,
        last: r.date,
      });
    }
  }

  // Agregasi Forecast 12 bulan kalender berurutan dari resplan12m (membatasi anomali tahun jauh 2042/2066 dari read-resplanbl.p)
  const rpByMonth = new Map<string, number>();
  const rpByDay = new Map<string, number>();
  for (const r of input.resplan12m ?? []) {
    const dt = String(r.datum ?? "").trim();
    const az = r.anzzim;
    const cnt = Array.isArray(az) ? az.reduce((s, x) => s + Math.trunc(parseNum(x)), 0) : Math.trunc(parseNum(az));
    if (/^\d{4}-\d{2}/.test(dt)) {
      const ym = dt.slice(0, 7);
      rpByMonth.set(ym, (rpByMonth.get(ym) ?? 0) + cnt);
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(dt)) {
      rpByDay.set(dt.slice(0, 10), (rpByDay.get(dt.slice(0, 10)) ?? 0) + cnt);
    }
  }
  const endYm = endDate.slice(0, 7);
  const sortedForecastMonths: Array<[string, number]> = [];
  if (rpByMonth.size > 0) {
    const rawMonthsSorted = Array.from(rpByMonth.keys()).sort((a, z) => a.localeCompare(z));
    const bizYm = input.businessDate && /^\d{4}-\d{2}-\d{2}$/.test(input.businessDate) ? input.businessDate.slice(0, 7) : null;
    const anchorYm =
      bizYm ??
      rawMonthsSorted.find((ym) => ym >= endYm) ??
      rawMonthsSorted[0] ??
      endYm;
    for (let i = 0; i < 12; i += 1) {
      const ym = shiftYearMonth(anchorYm, i);
      sortedForecastMonths.push([ym, rpByMonth.get(ym) ?? 0]);
    }
  }
  const fRows = sortedForecastMonths.map(([ym, cnt]) => {
    const estSaleable = saleableRooms * daysInMonth(ym);
    return [ym, cnt, estSaleable, fmtPct(estSaleable > 0 ? (cnt / estSaleable) * 100 : 0)] as [
      string,
      number,
      number,
      string,
    ];
  });
  const forecastPeriodRange =
    sortedForecastMonths.length > 0
      ? `${formatYearMonthShort(sortedForecastMonths[0][0])} - ${formatYearMonthShort(sortedForecastMonths[sortedForecastMonths.length - 1][0])}`
      : periodStr;
  const forecast6PeriodRange =
    sortedForecastMonths.length > 0
      ? `${formatYearMonthShort(sortedForecastMonths[0][0])} - ${formatYearMonthShort(sortedForecastMonths[Math.min(5, sortedForecastMonths.length - 1)][0])}`
      : periodStr;

  const fChart = svgBarChart(
    "Confirmed Reservation Forecast (Next 12 Months)",
    sortedForecastMonths.map(([ym, cnt]) => [ym, cnt] as const),
    { unitLabel: "Confirmed Rooms", width: 540, height: 200 },
  );

  // Target bulan untuk R046 (Daily Forecast): bulan pertama setelah endDate, atau bulan pertama yang tersedia di resplan12m
  const dailyForecastYm =
    sortedForecastMonths.find(([ym]) => ym > endYm)?.[0] ??
    sortedForecastMonths[0]?.[0] ??
    "";
  const dailyForecastRows = Array.from(rpByDay.entries())
    .filter(([dt]) => (dailyForecastYm ? dt.startsWith(dailyForecastYm) : false))
    .sort((a, z) => a[0].localeCompare(z[0]))
    .map(([dt, cnt]) => [dt, cnt, saleableRooms - cnt, fmtPct((cnt / Math.max(saleableRooms, 1)) * 100)]);

  // ---------------------------------------------------------------------------
  // 2. Persiapan P&L dan GL / Balance Sheet (3-kasus dinamis)
  // ---------------------------------------------------------------------------
  const glDepts = new Map<number, string>();
  for (const d of input.glDepartments ?? []) {
    glDepts.set(Math.trunc(parseNum(d.nr)), String(d.bezeich ?? "").trim());
  }

  const glFsTypes = new Map<number, string>();
  for (const f of input.glFsTypes ?? []) {
    glFsTypes.set(Math.trunc(parseNum(f.nr)), String(f.bezeich ?? "").trim());
  }

  const endYear = parseInt(endDate.slice(0, 4), 10);
  const startYear = parseInt(startDate.slice(0, 4), 10);

  const glAccountsByYear = new Map<number, Map<string, NormalizedGlAccount>>();
  const glAccountsMap = new Map<string, NormalizedGlAccount>();
  const shouldReplaceCoaMeta = (prev: NormalizedGlAccount | undefined, next: NormalizedGlAccount): boolean => {
    if (!prev) return true;
    const prevYr = prev.fiscalYear ?? -Infinity;
    const nextYr = next.fiscalYear ?? -Infinity;
    if (nextYr === endYear) return true;
    if (prevYr === endYear) return false;
    const prevLeEnd = prevYr <= endYear;
    const nextLeEnd = nextYr <= endYear;
    if (nextLeEnd && !prevLeEnd) return true;
    if (!nextLeEnd && prevLeEnd) return false;
    return nextYr > prevYr;
  };
  for (const raw of input.glAccounts ?? []) {
    const acc = normalizeGlAccount(raw);
    if (!acc.fibukonto) continue;
    const yr = acc.fiscalYear ?? endYear;
    let yrMap = glAccountsByYear.get(yr);
    if (!yrMap) {
      yrMap = new Map<string, NormalizedGlAccount>();
      glAccountsByYear.set(yr, yrMap);
    }
    yrMap.set(acc.fibukonto, acc);
    // Utamakan metadata COA milik endYear, lalu tahun fiskal terbaru <= endYear agar akun Neraca tidak pernah jatuh ke fsType: 9
    if (shouldReplaceCoaMeta(glAccountsMap.get(acc.fibukonto), acc)) {
      glAccountsMap.set(acc.fibukonto, acc);
    }
  }

  // Indeks ketersediaan saldo tutup buku bulanan & saldo pembuka per tahun fiskal secara seragam lintas akun BS (fsType 1..6)
  // agar fallback Desember <-> openingBalance tahun berikutnya konsisten 100% di semua akun (Neraca tetap imbang Rp 0,00).
  const yearHasBsActualAt = (yr: number, monthIdx: number): boolean => {
    const yrMap = glAccountsByYear.get(yr);
    if (!yrMap) return false;
    for (const acc of yrMap.values()) {
      if (acc.fsType >= 1 && acc.fsType <= 6 && Math.abs(getActualAt(acc, monthIdx)) >= 0.005) {
        return true;
      }
    }
    return false;
  };
  const yearHasBsOpening = (yr: number): boolean => {
    const yrMap = glAccountsByYear.get(yr);
    if (!yrMap) return false;
    for (const acc of yrMap.values()) {
      if (acc.fsType >= 1 && acc.fsType <= 6 && Math.abs(acc.openingBalance) >= 0.005) {
        return true;
      }
    }
    return false;
  };

  const getClosedBsAt = (ac: string, targetYear: number, targetMonthIdx: number): number => {
    if (targetMonthIdx < 0 || targetMonthIdx > 11) return 0;
    const direct = glAccountsByYear.get(targetYear)?.get(ac);
    if (targetMonthIdx === 11) {
      const nextYr = glAccountsByYear.get(targetYear + 1)?.get(ac);
      if (yearHasBsActualAt(targetYear, 11)) {
        return direct ? getActualAt(direct, 11) : 0;
      }
      // Saldo penutupan Desember tahun sebelumnya disimpan di openingBalance (last-yr[11]) pada tahun targetYear + 1
      if (yearHasBsOpening(targetYear + 1)) {
        return nextYr ? nextYr.openingBalance : 0;
      }
      if (direct) return getActualAt(direct, 11);
      if (nextYr) return nextYr.openingBalance;
      return 0;
    }
    if (direct) return getActualAt(direct, targetMonthIdx);
    return 0;
  };

  const statusByMonth = new Map<string, NormalizedPnlStatus>();
  for (const rawSt of input.pnlMonthStatuses ?? []) {
    const st = normalizePnlStatus(rawSt);
    if (st.periodMonth) statusByMonth.set(st.periodMonth, st);
  }

  const pnlCurAgg = aggregatePnlRows(input.pnlCurrentRows ?? [], statusByMonth);
  const pnlCompAgg = aggregatePnlRows(input.pnlComparisonRows ?? [], statusByMonth);
  const pnlYtdAgg = aggregatePnlRows(input.pnlYtdRows ?? [], statusByMonth);

  // Status tutup buku periode pilihan
  const closeDate = input.accountingCloseDate?.trim() || null;
  const closeDateShort = closeDate ? formatDateShort(closeDate) : "-";
  const periodMode: "closed" | "open" | "cross_boundary" =
    closeDate && endDate <= closeDate
      ? "closed"
      : !closeDate || startDate > closeDate
        ? "open"
        : "cross_boundary";

  const closeYear = closeDate ? parseInt(closeDate.slice(0, 4), 10) : -1;
  const closeMonthIdx = closeDate ? parseInt(closeDate.slice(5, 7), 10) - 1 : -1;

  // Kumpulkan seluruh kode akun GL (master COA + setiap akun yang muncul di glMovements)
  const normalizedMovements = (input.glMovements ?? []).map((m) => ({
    entryDate: String(m.entryDate ?? m.entry_date ?? "").trim(),
    jtype: Math.trunc(parseNum(m.jtype)),
    fibukonto: String(m.fibukonto ?? "").trim(),
    debit: parseNum(m.debit),
    credit: parseNum(m.credit),
  }));

  const sortedAvailableCoaYears = Array.from(glAccountsByYear.keys()).sort((a, b) => b - a);
  for (const m of normalizedMovements) {
    if (m.fibukonto && !glAccountsMap.has(m.fibukonto)) {
      let fallbackAcc: NormalizedGlAccount | undefined;
      for (const yr of sortedAvailableCoaYears) {
        const hit = glAccountsByYear.get(yr)?.get(m.fibukonto);
        if (hit) {
          fallbackAcc = hit;
          break;
        }
      }
      if (fallbackAcc) {
        glAccountsMap.set(m.fibukonto, fallbackAcc);
      } else {
        glAccountsMap.set(m.fibukonto, {
          fiscalYear: endYear,
          fibukonto: m.fibukonto,
          name: m.fibukonto,
          fsType: 9,
          deptNo: 0,
          deptName: "",
          openingBalance: 0,
          actualMonths: [],
        });
      }
    }
  }

  const mStart = parseInt(startDate.slice(5, 7), 10) - 1;
  const mEnd = parseInt(endDate.slice(5, 7), 10) - 1;
  const prevYear = mStart === 0 ? startYear - 1 : startYear;
  const prevMonthIdx = mStart === 0 ? 11 : mStart - 1;

  const startYm = startDate.slice(0, 7);
  const isFullCalendarRange = startDate.endsWith("-01") && endDate === monthEndIso(endYear, mEnd);
  const hasMovInStartMonth = normalizedMovements.some((m) => m.entryDate.startsWith(`${startYm}-`));
  const isPartialClosedWithDailyMov =
    periodMode === "closed" && !isFullCalendarRange && startYm === endYm && hasMovInStartMonth;
  const isPartialClosedWithoutDailyMov = periodMode === "closed" && !isFullCalendarRange && !isPartialClosedWithDailyMov;
  const isCrossYearMissingPriorCoa = startYear < endYear && !glAccountsByYear.has(startYear);

  const priorDr = new Map<string, number>();
  const priorCr = new Map<string, number>();
  const periodDr = new Map<string, number>();
  const periodCr = new Map<string, number>();
  const afterCloseDr = new Map<string, number>();
  const afterCloseCr = new Map<string, number>();

  for (const m of normalizedMovements) {
    if (!m.entryDate || !m.fibukonto) continue;
    if (periodMode === "open") {
      if ((!closeDate || m.entryDate > closeDate) && m.entryDate < startDate) {
        priorDr.set(m.fibukonto, (priorDr.get(m.fibukonto) ?? 0) + m.debit);
        priorCr.set(m.fibukonto, (priorCr.get(m.fibukonto) ?? 0) + m.credit);
      } else if (m.entryDate >= startDate && m.entryDate <= endDate) {
        periodDr.set(m.fibukonto, (periodDr.get(m.fibukonto) ?? 0) + m.debit);
        periodCr.set(m.fibukonto, (periodCr.get(m.fibukonto) ?? 0) + m.credit);
      }
    } else if (isPartialClosedWithDailyMov) {
      const monthFirst = `${startYm}-01`;
      if (m.entryDate >= monthFirst && m.entryDate < startDate) {
        priorDr.set(m.fibukonto, (priorDr.get(m.fibukonto) ?? 0) + m.debit);
        priorCr.set(m.fibukonto, (priorCr.get(m.fibukonto) ?? 0) + m.credit);
      } else if (m.entryDate >= startDate && m.entryDate <= endDate) {
        periodDr.set(m.fibukonto, (periodDr.get(m.fibukonto) ?? 0) + m.debit);
        periodCr.set(m.fibukonto, (periodCr.get(m.fibukonto) ?? 0) + m.credit);
      }
    } else if (periodMode === "cross_boundary") {
      if (closeDate && m.entryDate > closeDate && m.entryDate <= endDate) {
        afterCloseDr.set(m.fibukonto, (afterCloseDr.get(m.fibukonto) ?? 0) + m.debit);
        afterCloseCr.set(m.fibukonto, (afterCloseCr.get(m.fibukonto) ?? 0) + m.credit);
      }
    }
  }

  interface ComputedAccountPosition {
    acc: NormalizedGlAccount;
    opening: number;
    debit: number;
    credit: number;
    movement: number;
    ending: number;
  }

  const openingLabel =
    periodMode === "open" || isPartialClosedWithDailyMov
      ? formatDateShort(previousCalendarDayIso(startDate))
      : formatDateShort(monthEndIso(prevYear, prevMonthIdx));

  const accountPositions = new Map<string, ComputedAccountPosition>();
  let openingUnclosedPnl = 0;
  let periodUnclosedPnl = 0;

  for (const ac of Array.from(glAccountsMap.keys()).sort()) {
    const acc = glAccountsMap.get(ac)!;
    const isBs = acc.fsType >= 1 && acc.fsType <= 6;

    if (isPartialClosedWithDailyMov) {
      const monthBase = isBs ? getClosedBsAt(ac, prevYear, prevMonthIdx) : 0;
      const pNet = (priorDr.get(ac) ?? 0) - (priorCr.get(ac) ?? 0);
      const dr = periodDr.get(ac) ?? 0;
      const cr = periodCr.get(ac) ?? 0;
      const mov = dr - cr;
      const opening = monthBase + pNet;
      const ending = opening + mov;
      accountPositions.set(ac, { acc, opening, debit: dr, credit: cr, movement: mov, ending });
      if (!isBs) {
        openingUnclosedPnl += -pNet;
        periodUnclosedPnl += -mov;
      }
    } else if (periodMode === "closed") {
      if (isBs) {
        const opening = getClosedBsAt(ac, prevYear, prevMonthIdx);
        const ending = getClosedBsAt(ac, endYear, mEnd);
        const movement = ending - opening;
        const debit = movement > 0 ? movement : 0;
        const credit = movement < 0 ? -movement : 0;
        accountPositions.set(ac, { acc, opening, debit, credit, movement, ending });
      } else {
        accountPositions.set(ac, { acc, opening: 0, debit: 0, credit: 0, movement: 0, ending: 0 });
      }
    } else if (periodMode === "open") {
      const baseClosed = isBs && closeDate ? getClosedBsAt(ac, closeYear, closeMonthIdx) : 0;
      const pNet = (priorDr.get(ac) ?? 0) - (priorCr.get(ac) ?? 0);
      const dr = periodDr.get(ac) ?? 0;
      const cr = periodCr.get(ac) ?? 0;
      const mov = dr - cr;
      const opening = baseClosed + pNet;
      const ending = opening + mov;
      accountPositions.set(ac, { acc, opening, debit: dr, credit: cr, movement: mov, ending });
      if (!isBs) {
        openingUnclosedPnl += -pNet;
        periodUnclosedPnl += -mov;
      }
    } else {
      // cross_boundary: startDate <= closeDate < endDate
      const acDr = afterCloseDr.get(ac) ?? 0;
      const acCr = afterCloseCr.get(ac) ?? 0;
      const acNet = acDr - acCr;
      if (isBs) {
        const opening = getClosedBsAt(ac, prevYear, prevMonthIdx);
        const closedBase = closeDate ? getClosedBsAt(ac, closeYear, closeMonthIdx) : 0;
        const closedDelta = closedBase - opening;
        const ending = closedBase + acNet;
        const movement = ending - opening;
        const debit = acDr + (closedDelta > 0 ? closedDelta : 0);
        const credit = acCr + (closedDelta < 0 ? -closedDelta : 0);
        accountPositions.set(ac, { acc, opening, debit, credit, movement, ending });
      } else {
        accountPositions.set(ac, { acc, opening: 0, debit: acDr, credit: acCr, movement: acNet, ending: acNet });
        periodUnclosedPnl += -acNet;
      }
    }
  }

  const endingUnclosedPnl = openingUnclosedPnl + periodUnclosedPnl;

  // Ringkasan status GL (tanpa tanda kurung bersarang ketika disisipkan ke judul/subjudul)
  const endMonthStatus = statusByMonth.get(endDate.slice(0, 7));
  const glStatusShort =
    periodMode === "closed"
      ? isPartialClosedWithDailyMov
        ? "Closed GL — Jurnal Harian"
        : "Closed GL"
      : endMonthStatus?.status === "gl_with_inv"
        ? "GL Posted w/ Inv — Pre-Close"
        : "Pre-Close / Live GL";
  const glNotes: string[] = [];
  if (isPartialClosedWithoutDailyMov) {
    glNotes.push("Catatan: VHP hanya menyimpan saldo tutup buku akhir bulan pada periode historis ini");
  }
  if (isCrossYearMissingPriorCoa) {
    glNotes.push(`COA tutup buku tahun ${startYear} belum terarsip`);
  }
  const glStatusBase =
    isPartialClosedWithDailyMov
      ? `Closed GL + Mutasi Harian ${periodStr} | Close Month: ${closeDate ?? "-"}`
      : periodMode === "closed"
        ? `Official Closed GL | Close Month: ${closeDate ?? "-"}`
        : periodMode === "cross_boundary"
          ? `Closed s.d. ${closeDate ?? "-"} + Jurnal GL Terbuka s.d. ${endDate}`
          : `GL Terbuka | Close terakhir: ${closeDate ?? "-"}, mutasi periode ${periodStr}`;
  const glStatusDetail = glNotes.length > 0 ? `${glStatusBase} — ${glNotes.join("; ")}` : glStatusBase;

  // =========================================================================
  // MODULE [1] FRONT OFFICE RECEPTION REPORTS (9 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(1, "FRONT OFFICE RECEPTION REPORTS", `Reception Reports & Statistic Reports — Period: ${periodStr}`);

  // R008 Compliment Guest List Report
  const compRows = rf25All.filter(
    (r) => r.segment.toUpperCase() === "COMPLIMENT" || r.segment.toUpperCase() === "HOUSE USE" || r.rateLocal === 0,
  );
  const compByGuest = new Map<
    string,
    { guest: string; seg: string; rm: string; company: string; nights: number; pax: number }
  >();
  for (const r of compRows) {
    const key = `${r.guest}||${r.segment}||${r.roomNo}`;
    const existing = compByGuest.get(key);
    if (existing) {
      existing.nights += 1;
      existing.pax += r.pax;
    } else {
      compByGuest.set(key, {
        guest: r.guest,
        seg: r.segment,
        rm: r.roomNo,
        company: r.companyTa,
        nights: 1,
        pax: r.pax,
      });
    }
  }
  const compSorted = Array.from(compByGuest.values()).sort((a, z) => z.nights - a.nights || a.guest.localeCompare(z.guest));
  b.addLnlReport(
    "R008",
    1,
    `Compliment & House Use Guest List Report (${periodStr})`,
    makeTable(
      ["RmNo", "Guest Name", "Company / Department", "Segment", "Room-Nights", "Total Pax"],
      compSorted.map((c) => [c.rm, c.guest, c.company || "-", c.seg, c.nights, c.pax]),
      ["c", "l", "l", "c", "r", "r"],
      {
        totalRow:
          compSorted.length > 0
            ? [
                "TOTAL",
                `${compSorted.length} Entries`,
                "",
                "",
                compSorted.reduce((s, c) => s + c.nights, 0),
                compSorted.reduce((s, c) => s + c.pax, 0),
              ]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    { recordCount: compSorted.length, sourceTag: `NiteHist rf=25 (${periodStr})`, pageBreak: true },
  );

  // R010 Room Revenue Breakdown Report (Native NiteHist rf=25)
  const latestRf25 = latestArchiveForRf("25");
  b.addNativePrintReport(
    "R010",
    1,
    `[1] Room Revenue Breakdown Report — ${latestRf25 ? formatDateShort(latestRf25.date) : endDateShort} (rf=25)`,
    latestRf25?.lines,
    latestRf25
      ? `Cetakan server asli VHP Night Audit tanggal ${formatDateShort(latestRf25.date)} (rekap segmen penuh periode tersedia pada R058).`
      : `Arsip cetakan NiteHist rf=25 belum tersedia untuk periode ${periodStr}.`,
    true,
  );

  // R011 Bill Outstanding List by Room No Report (Native NiteHist rf=20)
  const latestRf20 = latestArchiveForRf("20");
  b.addNativePrintReport(
    "R011",
    1,
    `[1] Bill Outstanding List by Room No Report — ${latestRf20 ? formatDateShort(latestRf20.date) : endDateShort} (rf=20)`,
    latestRf20?.lines,
    latestRf20 ? `Cetakan server asli VHP Night Audit tanggal ${formatDateShort(latestRf20.date)}.` : "",
    true,
  );

  // R012 Over Credit Limit List Report (Native NiteHist rf=74)
  const latestRf74 = latestArchiveForRf("74");
  const rf74DaysCount = Object.keys(nh74).length;
  b.addNativePrintReport(
    "R012",
    1,
    `[1] Over Credit Limit List Report — ${latestRf74 ? formatDateShort(latestRf74.date) : endDateShort} (rf=74)`,
    latestRf74?.lines,
    rf74DaysCount > 0
      ? `Terverifikasi lintas ${rf74DaysCount} hari arsip periode (${periodStr}): ${rf74NonEmpty.length} hari dengan catatan kamar melewati batas kredit.`
      : `Belum ada arsip NiteHist rf=74 pada rentang periode ${periodStr}.`,
    false,
  );

  // R019 Forecast Room Production Report (resplan12m)
  b.addLnlReport(
    "R019",
    1,
    `Forecast Room Production Report (${forecastPeriodRange})`,
    makeTable(
      ["Month", "Confirmed Reserved Rooms", `Est. Monthly Saleable (${saleableRooms}/day)`, "On-The-Books Occ %"],
      fRows,
      ["c", "r", "r", "r"],
      {
        totalRow:
          fRows.length > 0
            ? [
                `TOTAL ${fRows.length} MONTHS`,
                fRows.reduce((s, r) => s + r[1], 0),
                fRows.reduce((s, r) => s + r[2], 0),
                fmtPct((fRows.reduce((s, r) => s + r[1], 0) / Math.max(fRows.reduce((s, r) => s + r[2], 0), 1)) * 100),
              ]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ) + (fChart ? `<div class="chart-row">${fChart}</div>` : ""),
    { periodStr: forecastPeriodRange, recordCount: fRows.length, sourceTag: "read-resplanbl.p", pageBreak: true },
  );

  // R022 Accumulated Discount List Report [*]
  b.addUnavailableNotice(
    "R022",
    1,
    "Accumulated Discount List Report",
    "Laporan akumulasi diskon tarif kamar (disc-listui.r) dihitung langsung di klien Windows e1-VHP dengan membandingkan tarif publik terhadap harga transaksi; prosedur baca-saja terpisah belum tersedia di Cloud.",
    "Total pendapatan kamar aktual per segmen tersedia pada R025 dan R058.",
    false,
  );

  // R025 Room Statistic by Guest Segments Report (Periode Pilihan & YTD s.d. endDate)
  const segRows: Array<Array<string | number>> = [];
  const segPeriodRmChart: Array<[string, number]> = [];
  const segPeriodRevChart: Array<[string, number]> = [];
  const segYtdRevChart: Array<[string, number]> = [];
  let totPRm = 0;
  let totPPx = 0;
  let hasAnyPeriodPax = false;
  let totPLg = 0;
  let totYRm = 0;
  let totYPx = 0;
  let hasAnyYtdPax = false;
  let totYLg = 0;

  for (const s of input.segmentSummary ?? []) {
    const sc = String(s.segmentCode ?? s.segment_code ?? "");
    const nm = String(s.segmentName ?? s.segment_name ?? `Seg-${sc}`).trim();
    const pRm = Math.trunc(parseNum(s.periodRooms));
    const pPx = s.periodPax === null || s.periodPax === undefined ? null : Math.trunc(parseNum(s.periodPax));
    const pLg = parseNum(s.periodLodging);
    const yRm = Math.trunc(parseNum(s.ytdRooms));
    const yPx = s.ytdPax === null || s.ytdPax === undefined ? null : Math.trunc(parseNum(s.ytdPax));
    const yLg = parseNum(s.ytdLodging);
    if (pRm === 0 && yRm === 0 && pLg === 0 && yLg === 0) continue;
    totPRm += pRm;
    if (pPx !== null) {
      totPPx += pPx;
      hasAnyPeriodPax = true;
    }
    totPLg += pLg;
    totYRm += yRm;
    if (yPx !== null) {
      totYPx += yPx;
      hasAnyYtdPax = true;
    }
    totYLg += yLg;
    segRows.push([
      sc,
      nm,
      pRm,
      pPx === null ? "-" : pPx,
      fmtNum(pLg, 2),
      fmtNum(pRm > 0 ? pLg / pRm : 0, 0),
      yRm,
      yPx === null ? "-" : yPx,
      fmtNum(yLg, 2),
      fmtNum(yRm > 0 ? yLg / yRm : 0, 0),
    ]);
    if (pRm > 0) segPeriodRmChart.push([nm, pRm]);
    if (pLg > 0) segPeriodRevChart.push([nm, pLg]);
    if (yLg > 0) segYtdRevChart.push([nm, yLg]);
  }
  const segCharts =
    segPeriodRmChart.length > 0 || segPeriodRevChart.length > 0 || segYtdRevChart.length > 0
      ? `<div class="chart-row">${svgBarChart(
          `Kamar per Segmen (${periodStr})`,
          [...segPeriodRmChart].sort((a, z) => z[1] - a[1]),
          { unitLabel: "Rooms", width: 300, height: 215 },
        )}${svgBarChart(
          `Omzet Kamar Periode (${periodStr})`,
          [...segPeriodRevChart].sort((a, z) => z[1] - a[1]),
          { unitLabel: "IDR", width: 300, height: 215 },
        )}${svgBarChart(
          `Omzet Kamar YTD s.d. ${endDateShort}`,
          [...segYtdRevChart].sort((a, z) => z[1] - a[1]),
          { unitLabel: "IDR", width: 300, height: 215 },
        )}</div>`
      : "";
  const segPaxNote =
    segRows.length > 0 && (!hasAnyPeriodPax || !hasAnyYtdPax)
      ? `<div class="note-bar">Catatan Pax: Jumlah tamu (Pax) bersumber dari cetakan Night Audit <code>rf=25</code>. Tanda <strong>-</strong> pada kolom YTD Pax atau Periode Pax menunjukkan rentang tersebut memakai arsip F/O Journal (<code>art_no=100</code>) yang hanya mencatat Room-Nights &amp; Lodging tanpa kolom Pax.</div>`
      : "";

  b.addLnlReport(
    "R025",
    1,
    `Room Statistic by Guest Segments Report (${periodStr} & YTD s.d. ${endDateShort})`,
    segPaxNote +
      makeTable(
        [
          "Code",
          "Market Segment",
          "Periode Rm",
          "Periode Pax",
          "Periode Lodging (Rp)",
          "Periode ARR",
          "YTD Rm",
          "YTD Pax",
          `YTD s.d. ${endDateShort} (Rp)`,
          "YTD ARR",
        ],
        segRows,
        ["c", "l", "r", "r", "r", "r", "r", "r", "r", "r"],
        {
          totalRow:
            segRows.length > 0
              ? [
                  "",
                  "GRAND TOTAL",
                  totPRm,
                  hasAnyPeriodPax ? totPPx : "-",
                  fmtNum(totPLg, 2),
                  fmtNum(totPRm > 0 ? totPLg / totPRm : 0, 0),
                  totYRm,
                  hasAnyYtdPax ? totYPx : "-",
                  fmtNum(totYLg, 2),
                  fmtNum(totYRm > 0 ? totYLg / totYRm : 0, 0),
                ]
              : undefined,
          emptyText: emptyPeriodMsg,
        },
      ) +
      segCharts,
    {
      recordCount: segRows.length,
      sourceTag: `NiteHist rf=25 + F/O Journal Lodging art=100 (YTD s.d. ${endDateShort}) — Native VHP segmstat.lst Style`,
      pageBreak: true,
    },
  );

  // R026 F/O Turnover Report by Department (Charts Periode Pilihan vs Pembanding + Native rf=85 hanya untuk rentang MTD dari tgl 1)
  const foOutletsNorm = (input.foOutlets ?? []).map((o) => ({
    name: String(o.name ?? "").trim(),
    currentGross: parseNum(o.currentGross ?? o.current_gross ?? o.mtdGross ?? o.mtd_gross ?? 0),
    comparisonGross: parseNum(o.comparisonGross ?? o.comparison_gross ?? 0),
  }));
  const activeFoOutlets = foOutletsNorm.filter((o) => o.currentGross > 0 || o.comparisonGross > 0);
  const deptPieItems: Array<[string, number]> = activeFoOutlets
    .filter((o) => o.currentGross > 0)
    .map((o) => [o.name, o.currentGross]);
  const deptCmpCats = activeFoOutlets.map((o) => o.name.slice(0, 11));
  const deptCmpCur = activeFoOutlets.map((o) => o.currentGross);
  const deptCmpPrev = activeFoOutlets.map((o) => o.comparisonGross);
  const latestRf85 = latestArchiveForRf("85");
  const isSingleMonthMtdRange =
    startDate.endsWith("-01") &&
    startDate.slice(0, 7) === endDate.slice(0, 7) &&
    Boolean(latestRf85 && latestRf85.date === endDate);

  const r026Charts =
    activeFoOutlets.length > 0
      ? `<div class="chart-row">${svgPieChart(`Porsi Omzet Bruto per Departemen (${periodStr})`, deptPieItems, {
          width: 450,
          height: 210,
        })}${svgGroupedBarChart(
          "Omzet Bruto Departemen: Periode Pilihan vs Pembanding",
          deptCmpCats,
          [
            { name: "Periode Pilihan", values: deptCmpCur, color: "#4D88FF" },
            { name: "Pembanding", values: deptCmpPrev, color: "#FF6565" },
          ],
          { unitLabel: "IDR", width: 500, height: 210 },
        )}</div>`
      : "";
  const r026TableOrPrint =
    isSingleMonthMtdRange && latestRf85
      ? cleanNiteHistToHtml(latestRf85.lines)
      : makeTable(
          ["Department", `Periode Pilihan (${periodStr})`, `Pembanding (${comparisonLabel})`, "Selisih (Rp)"],
          activeFoOutlets.map((o) => [
            o.name,
            fmtNum(o.currentGross, 2),
            fmtNum(o.comparisonGross, 2),
            fmtNum(o.currentGross - o.comparisonGross, 2),
          ]),
          ["l", "r", "r", "r"],
          {
            totalRow:
              activeFoOutlets.length > 0
                ? [
                    "TOTAL GROSS TURNOVER",
                    fmtNum(activeFoOutlets.reduce((s, o) => s + o.currentGross, 0), 2),
                    fmtNum(activeFoOutlets.reduce((s, o) => s + o.comparisonGross, 0), 2),
                    fmtNum(activeFoOutlets.reduce((s, o) => s + (o.currentGross - o.comparisonGross), 0), 2),
                  ]
                : undefined,
            emptyText: emptyPeriodMsg,
          },
        );

  b.addLnlReport(
    "R026",
    1,
    `F/O Turnover Report by Department — Summary & Charts (${periodStr})`,
    r026Charts + r026TableOrPrint,
    {
      recordCount: activeFoOutlets.length,
      sourceTag:
        isSingleMonthMtdRange && latestRf85
          ? `NiteHist rf=85 (${formatDateShort(latestRf85.date)}) + F/O Turnover`
          : `F/O Turnover & POS Journal (${periodStr})`,
      pageBreak: true,
    },
  );

  // R028 Confirmation Letter [*]
  b.addUnavailableNotice(
    "R028",
    1,
    "Confirmation Letter",
    "Surat konfirmasi reservasi (Confirmation.lst) adalah formulir cetak satuan per reservasi di klien Windows e1-VHP.",
    "",
    false,
  );

  // =========================================================================
  // MODULE [2] FRONT OFFICE RESERVATION REPORTS (8 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(2, "FRONT OFFICE RESERVATION REPORTS", `Reservation List & Reservation Forecast — Period: ${periodStr}`);

  b.addUnavailableNotice(
    "R035",
    2,
    "VIP Guest List Report",
    "Penanda VIP per tamu tersimpan pada guest-queasy / vip-listui.r di klien Windows e1-VHP dan tidak dipaparkan sebagai daftar massal baca-saja Cloud.",
    "",
    false,
  );
  b.addUnavailableNotice(
    "R036",
    2,
    "Blacklist Report",
    "Daftar tamu blacklist tidak dipaparkan sebagai daftar massal oleh prosedur baca-saja Cloud.",
    "",
    false,
  );

  // R037 Repeater Guest List Report
  const guestStays = new Map<string, Set<string>>();
  for (const r of rf25All) {
    if (r.segment.toUpperCase() === "HOUSE USE") continue;
    let st = guestStays.get(r.guest);
    if (!st) {
      st = new Set<string>();
      guestStays.set(r.guest, st);
    }
    st.add(r.arrival);
  }
  const repeaters = Array.from(guestStays.entries())
    .filter(([, st]) => st.size >= 2)
    .map(([g, st]) => {
      const info = guestStats.get(g)!;
      return {
        guest: g,
        stays: st.size,
        nights: info.nights,
        rev: info.rev,
        company: info.company,
        nat: info.nat,
      };
    })
    .sort((a, z) => z.stays - a.stays || z.rev - a.rev);

  b.addLnlReport(
    "R037",
    2,
    `Repeater Guest List Report (Multiple Stays — ${periodStr})`,
    makeTable(
      ["No", "Guest Name", "Company / TA", "Nat", "Distinct Stays", "Total Nights", "Total Room Rev (Rp)"],
      repeaters.map((x, i) => [i + 1, x.guest, x.company || "(Direct)", x.nat, x.stays, x.nights, fmtNum(x.rev, 0)]),
      ["r", "l", "l", "c", "r", "r", "r"],
      {
        totalRow:
          repeaters.length > 0
            ? [
                "",
                `TOTAL REPEATERS (${repeaters.length})`,
                "",
                "",
                repeaters.reduce((s, x) => s + x.stays, 0),
                repeaters.reduce((s, x) => s + x.nights, 0),
                fmtNum(repeaters.reduce((s, x) => s + x.rev, 0), 0),
              ]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    { recordCount: repeaters.length, sourceTag: `NiteHist rf=25 (${periodStr})`, pageBreak: true },
  );

  // R038 Cancellation List Report [*]
  b.addUnavailableNotice(
    "R038",
    2,
    "Cancellation List Report",
    "Daftar reservasi batal (resstatus=9) tidak dikembalikan oleh read-res-linebl.p ct=77 (khusus reservasi aktif).",
    "Jurnal pembatalan transaksi kasir FO & POS tersedia pada R052 dan R104.",
    false,
  );

  // R040 No-Show List Report
  const nsTotal = rf24Daily.reduce((s, d) => s + d.noshow, 0);
  const nsDays = rf24Daily.filter((d) => d.noshow > 0);
  b.addLnlReport(
    "R040",
    2,
    `No-Show List Report (${periodStr})`,
    `<div class="note-bar">Verifikasi NiteHist rf=24 lintas ${rf24Daily.length} hari arsip periode (${escHtml(periodStr)}): total kamar No-Show = <strong>${fmtInt(nsTotal)} kamar</strong>.</div>` +
      makeTable(
        ["Date", "No-Show Rooms", "Reserved Rooms", "Walk-In Rooms", "Status"],
        nsDays.map((d) => [d.date, d.noshow, d.reserved, d.walkin, "Recorded in rf=24"]),
        ["c", "r", "r", "r", "c"],
        { emptyText: emptyPeriodMsg },
      ),
    { recordCount: nsTotal, sourceTag: `NiteHist rf=24 (${rf24Daily.length} days)`, pageBreak: false },
  );

  // R046 Daily Forecast, R047 Monthly Forecast, R048 Annual Forecast
  const dailyForecastLabel = dailyForecastYm ? formatYearMonthShort(dailyForecastYm) : periodStr;
  b.addLnlReport(
    "R046",
    2,
    `Daily Forecast of Room Occupancy Report (${dailyForecastLabel})`,
    makeTable(
      ["Date", "Confirmed Reserved Rooms", `Remaining Saleable (of ${saleableRooms})`, "Forecast Occ %"],
      dailyForecastRows,
      ["c", "r", "r", "r"],
      {
        totalRow:
          dailyForecastRows.length > 0
            ? [
                `TOTAL ${dailyForecastLabel.toUpperCase()}`,
                dailyForecastRows.reduce((s, x) => s + Number(x[1]), 0),
                "",
                fmtPct(
                  (dailyForecastRows.reduce((s, x) => s + Number(x[1]), 0) /
                    Math.max(dailyForecastRows.length * saleableRooms, 1)) *
                    100,
                ),
              ]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    {
      periodStr: dailyForecastLabel,
      recordCount: dailyForecastRows.length,
      sourceTag: "read-resplanbl.p — occ-forecast.lst Style",
      pageBreak: false,
    },
  );

  b.addLnlReport(
    "R047",
    2,
    `Monthly Forecast of Room Occupancy Report (${forecast6PeriodRange})`,
    makeTable(["Month", "Confirmed Reserved", "Est. Saleable", "Forecast Occ %"], fRows.slice(0, 6), ["c", "r", "r", "r"], {
      emptyText: emptyPeriodMsg,
    }),
    {
      periodStr: forecast6PeriodRange,
      recordCount: Math.min(6, fRows.length),
      sourceTag: "read-resplanbl.p — occ-fcast1.lst Style",
      pageBreak: false,
    },
  );

  b.addLnlReport(
    "R048",
    2,
    `Annual Forecast of Room Occupancy Report (${forecastPeriodRange})`,
    makeTable(["Month", "Confirmed Reserved", "Est. Saleable", "Forecast Occ %"], fRows, ["c", "r", "r", "r"], {
      emptyText: emptyPeriodMsg,
    }) + (fChart ? `<div class="chart-row">${fChart}</div>` : ""),
    {
      periodStr: forecastPeriodRange,
      recordCount: fRows.length,
      sourceTag: "read-resplanbl.p — annual-fcast.lst Style",
      pageBreak: true,
    },
  );

  // =========================================================================
  // MODULE [3] FRONT OFFICE CASHIER REPORTS (5 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(3, "FRONT OFFICE CASHIER REPORTS", `Cashier Reports List — Period: ${periodStr}`);

  // R052 Cashiers Cancellation Journal Report
  const latestRf52 = latestArchiveForRf("52");
  const rf52TotalDays = Object.keys(nh52).length;
  const rf52HasLatest = Boolean(latestRf52 && rf52Cancels.some((blk) => blk.date === latestRf52.date));
  let fcBlocksHtml = rf52Cancels
    .map((blk) => `<div class="sub-hdr">Native VHP Printout — ${escHtml(blk.date)} (rf=52)</div>${cleanNiteHistToHtml(blk.lines)}`)
    .join("");
  if (latestRf52 && !rf52HasLatest) {
    fcBlocksHtml += `<div class="sub-hdr">Native VHP Printout — ${escHtml(latestRf52.date)} (rf=52)</div>${cleanNiteHistToHtml(latestRf52.lines)}`;
  }
  if (!fcBlocksHtml) {
    fcBlocksHtml = `<div class="note-bar">${escHtml(emptyPeriodMsg)}</div>`;
  }
  b.addLnlReport(
    "R052",
    3,
    `Cashiers Cancellation Journal Report (${periodStr})`,
    `<div class="note-bar">Ditemukan ${rf52Cancels.length} tanggal dengan transaksi pembatalan kasir FO selama periode ${escHtml(periodStr)} (dari ${rf52TotalDays} hari arsip NiteHist rf=52).</div>` +
      fcBlocksHtml,
    { recordCount: rf52Cancels.length, sourceTag: `NiteHist rf=52 (${rf52TotalDays} days)`, pageBreak: true },
  );

  // R053 Summary Cashier Report
  const cMethod = new Map<string, { count: number; amount: number }>();
  for (const r of rf56Cash) {
    const mkey = r.desc.split("/")[0]?.trim() || r.desc;
    const prev = cMethod.get(mkey);
    if (prev) {
      prev.count += 1;
      prev.amount += r.amount;
    } else {
      cMethod.set(mkey, { count: 1, amount: r.amount });
    }
  }
  const cMethodSorted = Array.from(cMethod.entries()).sort((a, z) => a[1].amount - z[1].amount);
  const latestRf53 = latestArchiveForRf("53");
  b.addLnlReport(
    "R053",
    3,
    `Summary Cashier Report (${periodStr})`,
    makeTable(
      ["Payment Method / Settlement Type", "Transactions", "Total Amount (Rp)"],
      cMethodSorted.map(([m, v]) => [m, v.count, fmtNum(v.amount, 2)]),
      ["l", "r", "r"],
      {
        totalRow:
          cMethodSorted.length > 0
            ? [
                `TOTAL SETTLEMENTS (${periodStr})`,
                cMethodSorted.reduce((s, [, v]) => s + v.count, 0),
                fmtNum(cMethodSorted.reduce((s, [, v]) => s + v.amount, 0), 2),
              ]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ) +
      (latestRf53
        ? `<div class="sub-hdr">Native VHP Server Printout — Front-office Payment Journal ${escHtml(formatDateShort(latestRf53.date))} (rf=53)</div>${cleanNiteHistToHtml(latestRf53.lines)}`
        : ""),
    { recordCount: cMethodSorted.length, sourceTag: "NiteHist rf=56 + rf=53", pageBreak: true },
  );

  // R055 Bill Outstanding List by Room No Report
  const latestRf70 = latestArchiveForRf("70");
  const openNonZero = (input.openBills ?? []).filter((x) => Math.abs(parseNum(x.saldo)) > 0.01);
  const openTotalBalance = openNonZero.reduce((s, x) => s + parseNum(x.saldo), 0);
  b.addLnlReport(
    "R055",
    3,
    `Bill Outstanding List by Room No Report (${latestRf70 ? formatDateShort(latestRf70.date) : endDateShort})`,
    `<div class="note-bar">Cetakan lengkap VHP Bill Balance per kamar (rf=20) terlampir pada Modul [1] R011. Snapshot Open Folios aktif pada VHP Cloud: <strong>${fmtInt(openNonZero.length)} folio aktif</strong> (total saldo neto: <strong>Rp ${fmtNum(openTotalBalance, 2)}</strong>).</div>` +
      (latestRf70 ? cleanNiteHistToHtml(latestRf70.lines) : `<div class="note-bar">${escHtml(emptyPeriodMsg)}</div>`),
    {
      periodStr: latestRf70 ? formatDateShort(latestRf70.date) : endDateShort,
      recordCount: latestRf70 ? latestRf70.lines.length : openNonZero.length,
      sourceTag: "NiteHist rf=20 + rf=70 + read-bill1bl.p",
      pageBreak: false,
    },
  );

  // R058 Room Revenue Breakdown Report (Period summary by segment)
  const segBreakdown = new Map<string, { nights: number; pax: number; rev: number }>();
  for (const r of rf25All) {
    const prev = segBreakdown.get(r.segment);
    if (prev) {
      prev.nights += 1;
      prev.pax += r.pax;
      prev.rev += r.rateLocal;
    } else {
      segBreakdown.set(r.segment, { nights: 1, pax: r.pax, rev: r.rateLocal });
    }
  }
  const segBreakdownSorted = Array.from(segBreakdown.entries()).sort((a, z) => z[1].rev - a[1].rev);
  const rf25TotalRev = rf25All.reduce((s, r) => s + r.rateLocal, 0);
  b.addLnlReport(
    "R058",
    3,
    `Room Revenue Breakdown Report — Summary by Segment (${periodStr})`,
    makeTable(
      ["Market Segment", "Room Nights (rf=25)", "Total Pax", "Gross Room Rate Total (Rp)", "Avg Rate / Night (Rp)"],
      segBreakdownSorted.map(([sg, v]) => [sg, v.nights, v.pax, fmtNum(v.rev, 0), fmtNum(v.nights > 0 ? v.rev / v.nights : 0, 0)]),
      ["l", "r", "r", "r", "r"],
      {
        totalRow:
          rf25All.length > 0
            ? [
                `TOTAL (${periodStr})`,
                rf25All.length,
                rf25All.reduce((s, r) => s + r.pax, 0),
                fmtNum(rf25TotalRev, 0),
                fmtNum(rf25TotalRev / Math.max(rf25All.length, 1), 0),
              ]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    { recordCount: rf25All.length, sourceTag: `NiteHist rf=25 (${periodStr})`, pageBreak: false },
  );

  // R059 Deposit List Report
  const latestRf58 = latestArchiveForRf("58");
  b.addLnlReport(
    "R059",
    3,
    `Deposit List Report (Transferred Deposits ${periodStr})`,
    `<div class="note-bar">Total Opened Paid Hotel Guest Deposit per ${escHtml(latestRf58 ? formatDateShort(latestRf58.date) : endDateShort)} (rf=58): <strong>Rp ${fmtNum(openPaidDeposit, 2)}</strong>. Total transaksi transfer deposit dalam periode ${escHtml(periodStr)}: <strong>${fmtInt(rf58Dep.length)} transaksi</strong>.</div>` +
      makeTable(
        ["Date", "RmNo", "Bill No", "Guest Name", "Bill Receiver", "Deposit Amount (Rp)"],
        rf58Dep.map((r) => [r.date, r.rmno || "-", r.billNo, r.guest, r.receiver, fmtNum(r.amount, 2)]),
        ["c", "c", "r", "l", "l", "r"],
        {
          totalRow:
            rf58Dep.length > 0
              ? ["TOTAL TRANSFERRED", "", `${rf58Dep.length} Entries`, "", "", fmtNum(rf58Dep.reduce((s, r) => s + r.amount, 0), 2)]
              : undefined,
          emptyText: emptyPeriodMsg,
        },
      ) +
      (latestRf58
        ? `<div class="sub-hdr">Native VHP Server Printout — Transferred Deposits ${escHtml(formatDateShort(latestRf58.date))} (rf=58)</div>${cleanNiteHistToHtml(latestRf58.lines)}`
        : ""),
    { recordCount: rf58Dep.length, sourceTag: "NiteHist rf=58", pageBreak: true },
  );

  // =========================================================================
  // MODULE [4] SALES & MARKETING REPORTS (1 Marked RID)
  // =========================================================================
  b.addModuleDivider(4, "SALES & MARKETING REPORTS", `Sales Performance — Period: ${periodStr}`);
  b.addUnavailableNotice(
    "R064",
    4,
    "Sales Performance Report",
    `Tabel statistik salesman (read-salestatbl.p) mengembalikan 0 baris pada VHP Cloud untuk periode ${periodStr}.`,
    "Statistik segmen kamar tersedia lengkap pada R025 dan omzet departemen pada R026.",
    false,
  );

  // =========================================================================
  // MODULE [5] TELEPHONE OPERATOR REPORTS (4 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(5, "TELEPHONE OPERATOR REPORTS", `Guest, Office & Department Outgoing Calls — Period: ${periodStr}`);

  // R072 Guest Outgoing Calls Record (dynamic active days + latest rf=54)
  const latestRf54 = latestArchiveForRf("54");
  const rf54LinesCombined: string[] = [];
  for (const blk of rf54Blocks) {
    if (rf54LinesCombined.length > 0) rf54LinesCombined.push("", "##formfeed", "");
    rf54LinesCombined.push(...blk.lines);
  }
  if (latestRf54 && !rf54Blocks.some((blk) => blk.date === latestRf54.date)) {
    if (rf54LinesCombined.length > 0) rf54LinesCombined.push("", "##formfeed", "");
    rf54LinesCombined.push(...latestRf54.lines);
  }
  const rf54NetAmount = rf54Calls.reduce((s, c) => s + c.amount, 0);
  const rf54TotalDays = Object.keys(nh54).length;
  b.addNativePrintReport(
    "R072",
    5,
    `[5] Guest Outgoing Calls Record (${periodStr}, rf=54)`,
    rf54LinesCombined.length > 0 ? rf54LinesCombined : undefined,
    `Dari ${rf54TotalDays} hari arsip periode ${periodStr}, terdapat ${rf54Blocks.length} tanggal dengan transaksi telepon (total ${rf54Calls.length} baris, nilai neto Rp ${fmtNum(rf54NetAmount, 2)}).`,
    true,
  );

  // R073 Office Outgoing Calls Record (office calls only if present in rf=54)
  const officeCalls = rf54Calls.filter((c) => c.desc.toUpperCase().includes("OFFICE"));
  b.addLnlReport(
    "R073",
    5,
    `Office Outgoing Calls Record (${periodStr})`,
    makeTable(
      ["Date", "Extension / Rm", "Bill No", "Description", "Amount (Rp)"],
      officeCalls.map((c) => [c.date, c.rmno, c.billNo, c.desc, fmtNum(c.amount, 2)]),
      ["c", "c", "r", "l", "r"],
      { emptyText: emptyPeriodMsg },
    ),
    { recordCount: officeCalls.length, sourceTag: `NiteHist rf=54 (${rf54TotalDays} days)`, pageBreak: false },
  );

  // R074 Department Outgoing Calls Record (Detail)
  b.addLnlReport(
    "R074",
    5,
    `Department Outgoing Calls Record (Detail — ${periodStr})`,
    makeTable(
      ["Date", "RmNo", "Bill No", "Description", "Qty", "Amount (Rp)"],
      rf54Calls.map((c) => [c.date, c.rmno, c.billNo, c.desc, c.qty, fmtNum(c.amount, 2)]),
      ["c", "c", "r", "l", "r", "r"],
      {
        totalRow:
          rf54Calls.length > 0
            ? ["TOTAL", "", "", `Net Posted Calls (${periodStr})`, rf54Calls.reduce((s, c) => s + c.qty, 0), fmtNum(rf54NetAmount, 2)]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    { recordCount: rf54Calls.length, sourceTag: `NiteHist rf=54 (${rf54TotalDays} days)`, pageBreak: false },
  );

  // R075 Department Outgoing Calls Record (Summary)
  const posCallsQty = rf54Calls.filter((c) => c.qty > 0).reduce((s, c) => s + c.qty, 0);
  const corrCallsQty = rf54Calls.filter((c) => c.qty < 0).reduce((s, c) => s + c.qty, 0);
  const r075Rows: Array<Array<string | number>> =
    rf54Calls.length > 0 ? [["00 Front Office (Guest Local Calls)", posCallsQty, corrCallsQty, fmtNum(rf54NetAmount, 2)]] : [];
  b.addLnlReport(
    "R075",
    5,
    `Department Outgoing Calls Record (Summary — ${periodStr})`,
    makeTable(["Department", "Total Calls", "Corrections", "Net Amount (Rp)"], r075Rows, ["l", "r", "r", "r"], {
      totalRow: rf54Calls.length > 0 ? ["TOTAL", posCallsQty, corrCallsQty, fmtNum(rf54NetAmount, 2)] : undefined,
      emptyText: emptyPeriodMsg,
    }),
    { recordCount: r075Rows.length, sourceTag: `NiteHist rf=54 (${rf54TotalDays} days)`, pageBreak: false },
  );

  // =========================================================================
  // MODULE [6] HOUSEKEEPING REPORTS (5 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(6, "HOUSEKEEPING REPORTS", `Out-Of-Order, Discrepancy & Occupancy Forecast — Period: ${periodStr}`);

  // R076 Out-Of-Order Room List Report (merged & deduped from dailyArchives)
  const oooSeen = new Set<string>();
  const oooList: VhpOutOfOrderRow[] = [];
  for (const a of sortedArchives) {
    for (const x of a.outOfOrder) {
      if (Math.trunc(parseNum(x.betriebsnr)) === 2) continue;
      const room = String(x.zinr ?? x.roomNo ?? "").trim();
      const fromD = String(x.gespstart ?? x.fromDate ?? "").trim();
      const toD = String(x.gespende ?? x.toDate ?? "").trim();
      const reason = cleanVhpOooReason(x.gespgrund ?? x.reason);
      const k = `${room}|${fromD}|${toD}|${reason}`;
      if (!oooSeen.has(k)) {
        oooSeen.add(k);
        oooList.push({ zinr: room, gespstart: fromD, gespende: toD, gespgrund: reason, betriebsnr: Math.trunc(parseNum(x.betriebsnr)) });
      }
    }
  }
  const totalOooNights = rf24Daily.reduce((s, d) => s + d.ooo, 0);
  b.addLnlReport(
    "R076",
    6,
    `Out-Of-Order Room List Report (${periodStr})`,
    makeTable(
      ["No", "Room No", "From Date", "To Date", "Reason / Maintenance Remark", "Flag"],
      oooList.map((x, i) => [i + 1, x.zinr ?? "-", x.gespstart ?? "-", x.gespende ?? "-", x.gespgrund ?? "-", x.betriebsnr ?? 0]),
      ["r", "c", "c", "c", "l", "c"],
      {
        totalRow:
          oooList.length > 0 || totalOooNights > 0
            ? ["", `TOTAL (${oooList.length} O-O-O Entries)`, "", "", `Total OOO Room-Nights (rf=24): ${fmtInt(totalOooNights)} nights`, ""]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    { recordCount: oooList.length, sourceTag: `read-outorderbl.p + rf=24 (${periodStr})`, pageBreak: true },
  );

  b.addUnavailableNotice("R079", 6, "Room Status Discrepancy List Report", "Laporan selisih status FO vs HK dijalankan secara langsung di klien Windows e1-VHP (hk-discrepui.r).", "", false);
  b.addUnavailableNotice("R089", 6, "Room Change Report", "Log perpindahan kamar (res-history) tidak dipaparkan secara massal oleh prosedur baca-saja Cloud.", "", false);
  b.addLnlReport(
    "R090",
    6,
    `Monthly Room Occupancy Forecast Report (Housekeeping — ${forecast6PeriodRange})`,
    makeTable(["Month", "Confirmed Reserved", "Est. Saleable", "Forecast Occ %"], fRows.slice(0, 6), ["c", "r", "r", "r"], {
      emptyText: emptyPeriodMsg,
    }),
    { periodStr: forecast6PeriodRange, recordCount: Math.min(6, fRows.length), sourceTag: "read-resplanbl.p", pageBreak: false },
  );
  b.addUnavailableNotice(
    "R091",
    6,
    "Stock Onhand List Report (Housekeeping Linen/Amenities)",
    "Saldo stok fisik berjalan (tabel l-bestand) tidak memiliki prosedur baca-saja read-*bl.p di VHP Cloud (tersedia pada stock-ohlistui.r di klien Windows e1-VHP).",
    "Data penerimaan barang masuk Gudang Housekeeping & General tersedia pada Modul [11] R150 & R155.",
    false,
  );

  // =========================================================================
  // MODULE [7] BANQUET REPORTS (2 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(7, "BANQUET REPORTS", `Banquet Module & POS Dept 11 Activity — Period: ${periodStr}`);

  b.addUnavailableNotice(
    "R098",
    7,
    "Banquet Monthly Sales Forecast Report",
    "Modul Banquet Reservation (bk-veran / bk-reser) tidak aktif/0 baris di VHP Cloud Sanghyang; transaksi event diposting melalui POS Dept 11 Banquet.",
    "Lihat realisasi penjualan Banquet aktual pada R099.",
    false,
  );

  const posByDeptNorm = (input.posByDept ?? []).map((d) => ({
    deptNo: Math.trunc(parseNum(d.deptNo ?? d.dept_no ?? 0)),
    department: String(d.department ?? "").trim(),
    rows: Math.trunc(parseNum(d.rows)),
    qty: Math.trunc(parseNum(d.qty)),
    sales: parseNum(d.sales),
  }));
  const posSummaryTotalRows = Math.trunc(
    parseNum(input.posSummary?.totalRows ?? input.posSummary?.total_rows ?? posByDeptNorm.reduce((s, d) => s + d.rows, 0)),
  );
  const posSummaryTotalQty = Math.trunc(
    parseNum(input.posSummary?.totalQty ?? input.posSummary?.total_qty ?? posByDeptNorm.reduce((s, d) => s + d.qty, 0)),
  );
  const posSummarySales = parseNum(
    input.posSummary?.salesAmount ?? input.posSummary?.sales_amount ?? posByDeptNorm.reduce((s, d) => s + d.sales, 0),
  );

  const banquetGroups =
    input.banquetByGroup && input.banquetByGroup.length > 0
      ? [...input.banquetByGroup].sort((a, z) => z.amount - a.amount)
      : posByDeptNorm
          .filter((d) => d.deptNo === 11 || d.department.toUpperCase().includes("BANQUET"))
          .map((d) => ({ groupName: d.department || "POS Dept 11 Banquet", qty: d.qty, amount: d.sales }));

  b.addLnlReport(
    "R099",
    7,
    `Banquet Sales Performance Statistic Report (${periodStr})`,
    makeTable(
      ["Event / Group / Outlet", "Items / Pax Qty", "Total Sales (Rp)"],
      banquetGroups.map((g) => [g.groupName, g.qty, fmtNum(g.amount, 2)]),
      ["l", "r", "r"],
      {
        totalRow:
          banquetGroups.length > 0
            ? [
                `TOTAL BANQUET SALES (${periodStr})`,
                banquetGroups.reduce((s, g) => s + g.qty, 0),
                fmtNum(banquetGroups.reduce((s, g) => s + g.amount, 0), 2),
              ]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    { recordCount: banquetGroups.length, sourceTag: `POS Journal Dept 11 Banquet (${periodStr})`, pageBreak: true },
  );

  // =========================================================================
  // MODULE [8] FOOD & BEVERAGE REPORTS (5 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(8, "FOOD & BEVERAGE REPORTS", `POS Journals, Outlet Turnover & Cost Analysis — Period: ${periodStr}`);

  // R104 Cancellation Journal Report — Restaurant
  const latestRf11 = latestArchiveForRf("11");
  const rf11TotalDays = Object.keys(nh11).length;
  const rf11HasLatest = Boolean(latestRf11 && rf11Cancels.some((blk) => blk.date === latestRf11.date));
  let pcHtml = rf11Cancels
    .map((blk) => `<div class="sub-hdr">Native VHP Printout — ${escHtml(blk.date)} (rf=11)</div>${cleanNiteHistToHtml(blk.lines)}`)
    .join("");
  if (latestRf11 && !rf11HasLatest) {
    pcHtml += `<div class="sub-hdr">Native VHP Printout — ${escHtml(latestRf11.date)} (rf=11)</div>${cleanNiteHistToHtml(latestRf11.lines)}`;
  }
  if (!pcHtml) {
    pcHtml = `<div class="note-bar">${escHtml(emptyPeriodMsg)}</div>`;
  }
  const posCancelRows = Math.trunc(parseNum(input.posSummary?.cancellationRows ?? input.posSummary?.cancellation_rows ?? 0));
  b.addLnlReport(
    "R104",
    8,
    `Cancellation Journal Report — Restaurant (${periodStr})`,
    `<div class="note-bar">Ditemukan ${rf11Cancels.length} tanggal dengan pembatalan pesanan POS selama periode ${escHtml(periodStr)} (dari ${rf11TotalDays} hari arsip rf=11; ${fmtInt(posCancelRows)} baris pembatalan pada jurnal POS).</div>` +
      pcHtml,
    { recordCount: rf11Cancels.length, sourceTag: `NiteHist rf=11 (${rf11TotalDays} days)`, pageBreak: true },
  );

  // Hitung GL F&B Revenue & Cost dari pnlCurrentRows (dept 20,21,22,23,27,28,30)
  const fbDeptSet = new Set([20, 21, 22, 23, 27, 28, 30]);
  let fbGlRev = 0;
  let fbGlCost = 0;
  for (const [key, amt] of pnlCurAgg.amounts.entries()) {
    const meta = pnlCurAgg.metas.get(key);
    if (!meta || !fbDeptSet.has(meta.deptNo)) continue;
    if (meta.fsType === 7) fbGlRev += amt;
    if (meta.fsType === 8) fbGlCost += amt;
  }

  const rcvByGroupNorm = (input.receivingByGroup ?? []).map((g) => ({
    mainGroup: String(g.mainGroup ?? g.main_group ?? "INVENTORY").trim(),
    rows: Math.trunc(parseNum(g.rows)),
    totalValue: parseNum(g.totalValue ?? g.total_value ?? 0),
  }));
  const fbRcvFood = rcvByGroupNorm
    .filter((g) => g.mainGroup.toUpperCase().includes("FOOD"))
    .reduce((s, g) => s + g.totalValue, 0);
  const fbRcvBev = rcvByGroupNorm
    .filter((g) => g.mainGroup.toUpperCase().includes("BEV"))
    .reduce((s, g) => s + g.totalValue, 0);

  const hasFbInvPosted =
    periodMode === "closed" ||
    Boolean(endMonthStatus?.hasJvInv || endMonthStatus?.hasOutToGl || endMonthStatus?.status === "gl_with_inv");
  const fbGlNote = hasFbInvPosted
    ? `<div class="note-bar">Status Buku Besar F&amp;B: Jurnal HPP / pemakaian stok sudah diposting pada GL VHP (${escHtml(glStatusShort)}). Rasio GL F&amp;B Cost (Rp ${fmtNum(fbGlCost, 2)}) terhadap GL F&amp;B Revenue (Rp ${fmtNum(fbGlRev, 2)}) = <strong>${fmtPct(fbGlRev > 0 ? (fbGlCost / fbGlRev) * 100 : 0)}</strong>.</div>`
    : `<div class="note-bar">Catatan Tutup Buku: Jurnal HPP akhir bulan (COGS closing entry) periode ${escHtml(periodStr)} belum ditutup penuh di GL VHP. Tabel menyajikan Penjualan POS aktual per outlet dibandingkan Penerimaan Bahan Food &amp; Beverage (RCV To GL) dan biaya F&amp;B yang sudah tercatat di GL.</div>`;

  // R110 F/B Sales and Cost Report
  const r110Rows: TableRow[] = [
    ...posByDeptNorm.map((d) => [d.department, d.rows, d.qty, fmtNum(d.sales, 2), "-"]),
    {
      _kind: "sub",
      cells: ["Total POS F&B & Outlet Gross Sales", posSummaryTotalRows, posSummaryTotalQty, fmtNum(posSummarySales, 2), "-"],
    },
    [`GL F&B Revenue (Dept 20-23,27-28,30 — ${glStatusShort})`, "", "", "-", fmtNum(fbGlRev, 2)],
    [`GL F&B Cost of Sales Posted (fs=8 — ${glStatusShort})`, "", "", "-", fmtNum(fbGlCost, 2)],
    [`Inventory Receiving — Main Group FOOD (${periodStr})`, "", "", "-", fmtNum(fbRcvFood, 2)],
    [`Inventory Receiving — Main Group BEVERAGE (${periodStr})`, "", "", "-", fmtNum(fbRcvBev, 2)],
  ];
  b.addLnlReport(
    "R110",
    8,
    `F/B Sales and Cost Report (${periodStr})`,
    fbGlNote + makeTable(["Outlet / Cost Component", "Rows", "Qty", "Gross Sales (Rp)", "GL / Receiving Reference (Rp)"], r110Rows, ["l", "r", "r", "r", "r"]),
    { recordCount: posByDeptNorm.length, sourceTag: `POS Journal + RCV To GL + GL (${glStatusShort})`, pageBreak: true },
  );

  // R111 F/B Sales and Cost Analysis Report
  b.addLnlReport(
    "R111",
    8,
    `F/B Sales and Cost Analysis Report (Category Mix & Recipes Catalog — ${periodStr})`,
    `<div class="note-bar">Katalog resep aktif pada VHP Cloud (read-h-rezeptbl.p): <strong>${fmtInt(input.hRezeptCount)} resep</strong>. Rasio Penerimaan Bahan F&amp;B (Rp ${fmtNum(fbRcvFood + fbRcvBev, 2)}) terhadap Penjualan POS (Rp ${fmtNum(posSummarySales, 2)}) = <strong>${fmtPct(posSummarySales > 0 ? ((fbRcvFood + fbRcvBev) / posSummarySales) * 100 : 0)}</strong>.</div>` +
      makeTable(
        ["Outlet", "Sales (Rp)", "Share %", "Avg Check / Row (Rp)"],
        posByDeptNorm.map((d) => [
          d.department,
          fmtNum(d.sales, 2),
          fmtPct(posSummarySales > 0 ? (d.sales / posSummarySales) * 100 : 0),
          fmtNum(d.rows > 0 ? d.sales / d.rows : 0, 0),
        ]),
        ["l", "r", "r", "r"],
        { emptyText: emptyPeriodMsg },
      ),
    { recordCount: posByDeptNorm.length, sourceTag: "POS Journal + read-h-rezeptbl.p + RCV To GL", pageBreak: false },
  );

  // R112 F/B Actual vs Potential Cost Report [*]
  b.addUnavailableNotice(
    "R112",
    8,
    "F/B Actual vs Potential Cost Report",
    "Perhitungan potensi biaya resep (fb-actpotui.r) memerlukan saldo awal & akhir stok (l-bestand) yang hanya tersedia di klien Windows e1-VHP.",
    `Master ${fmtInt(input.hRezeptCount)} resep (h-rezept) dan penerimaan F&B aktual tercantum pada R110–R111.`,
    false,
  );

  // R113 Complimentary Report — F&B
  const posCompNorm = (input.posComp ?? []).map((c) => ({
    txDate: String(c.txDate ?? c.tx_date ?? ""),
    department: String(c.department ?? ""),
    billNo: String(c.billNo ?? c.bill_no ?? ""),
    description: String(c.description ?? ""),
    qty: Math.trunc(parseNum(c.qty)),
    amount: parseNum(c.amount),
  }));
  b.addLnlReport(
    "R113",
    8,
    `Complimentary Report — F&B (${periodStr})`,
    makeTable(
      ["Date", "Outlet", "Bill No", "Description", "Qty", "Amount (Rp)"],
      posCompNorm.slice(0, 30).map((r) => [r.txDate, r.department, r.billNo, r.description, r.qty, fmtNum(r.amount, 2)]),
      ["c", "l", "r", "l", "r", "r"],
      { emptyText: emptyPeriodMsg },
    ),
    { recordCount: posCompNorm.length, sourceTag: `POS Journal (${periodStr})`, pageBreak: false },
  );

  // =========================================================================
  // MODULE [9] ACCOUNTS RECEIVABLE REPORTS (2 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(9, "ACCOUNTS RECEIVABLE REPORTS", `A/R Aging & Reminder Status — Period: ${periodStr}`);

  b.addUnavailableNotice(
    "R120",
    9,
    "A/R Aging Report",
    "Prosedur baca-saja read-debitorbl.p (FIND FIRST) tidak mendukung pemindaian massal seluruh faktur piutang terbuka untuk pengelompokan umur 30/60/90 hari tanpa modul ar-age1ui.r di klien Windows e1-VHP.",
    `Saldo buku besar Piutang per sub-akun per ${endDateShort} tersedia pada R185 (Accounts Receivable Schedule).`,
    false,
  );
  b.addUnavailableNotice(
    "R124",
    9,
    "A/R Reminder Letter",
    "Surat penagihan piutang (ar-remainlistui.r) adalah formulir cetak satuan per debitur di klien Windows e1-VHP.",
    "",
    false,
  );

  // =========================================================================
  // MODULE [10] PURCHASING REPORTS (5 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(10, "PURCHASING REPORTS", `Purchase Orders, Receiving by Suppliers & Market List — Period: ${periodStr}`);

  const rcvTotalDebit = parseNum(input.receivingTotalDebit);
  const rcvLineCount = Math.trunc(parseNum(input.receivingLineCount));
  const rcvBySupNorm = [...(input.receivingBySupplier ?? [])]
    .map((s) => ({
      supplierName: String(s.supplierName ?? s.supplier_name ?? "-").trim(),
      rows: Math.trunc(parseNum(s.rows)),
      totalValue: parseNum(s.totalValue ?? s.total_value ?? 0),
    }))
    .sort((a, z) => z.totalValue - a.totalValue);

  const rcvItemsNorm = (input.receivingItems ?? []).map((x) => ({
    receiveDate: String(x.receiveDate ?? x.receive_date ?? ""),
    storeNo: String(x.storeNo ?? x.store_no ?? "01"),
    artNo: String(x.artNo ?? x.art_no ?? ""),
    description: String(x.description ?? ""),
    qty: x.qty === null || x.qty === undefined ? null : parseNum(x.qty),
    unitPrice: x.unitPrice === null || x.unitPrice === undefined ? (x.unit_price === null || x.unit_price === undefined ? null : parseNum(x.unit_price)) : parseNum(x.unitPrice),
    qtyIsPhysical: Boolean(x.qtyIsPhysical ?? x.qty_is_physical),
    value: parseNum(x.value),
    docNo: String(x.docNo ?? x.doc_no ?? ""),
    supplierName: String(x.supplierName ?? x.supplier_name ?? ""),
    operatorId: String(x.operatorId ?? x.operator_id ?? ""),
  }));

  const rcvFaNorm = (input.receivingFixedAssets ?? []).map((x) => ({
    receiveDate: String(x.receiveDate ?? x.receive_date ?? ""),
    artNo: String(x.artNo ?? x.art_no ?? ""),
    description: cleanVhpRemark(x.description),
    value: parseNum(x.value),
    supplierName: String(x.supplierName ?? x.supplier_name ?? ""),
  }));
  const rcvSupTotalVal = rcvBySupNorm.reduce((s, x) => s + x.totalValue, 0);

  const hasPhysicalQty = rcvItemsNorm.some((x) => x.qtyIsPhysical && x.qty !== null && x.qty > 0);
  const invCloseMat = String(input.htparams?.["221"]?.fdate ?? "-");
  const invCloseFb = String(input.htparams?.["224"]?.fdate ?? "-");

  for (const [ridPo, ttlPo] of [
    ["R125", "Purchase Order List Report"],
    ["R126", "Expired Purchase Order List Report"],
    ["R127", "Outstanding Purchase Order List Report"],
  ] as const) {
    b.addUnavailableNotice(
      ridPo,
      10,
      ttlPo,
      "Tabel Purchase Order (l-order / l-orderhdr) tidak memiliki prosedur baca-saja read-*bl.p di VHP Cloud (tersedia di klien Windows e1-VHP).",
      `Seluruh realisasi penerimaan pembelian barang periode ${periodStr} (${fmtInt(rcvLineCount)} item, Rp ${fmtNum(rcvTotalDebit, 2)}) terverifikasi pada R129–R130 & R150–R155.`,
      false,
    );
  }

  // R129 Receiving Report by Suppliers
  const supChart = svgBarChart(
    `Receiving by Supplier — Value Rp (${periodStr})`,
    rcvBySupNorm.slice(0, 12).map((s) => [s.supplierName, s.totalValue] as const),
    { unitLabel: "IDR", width: 500, height: 205, horizontal: true },
  );
  const grpPie = svgPieChart(
    `Receiving Share by Main Group (${periodStr})`,
    rcvByGroupNorm.map((g) => [g.mainGroup, g.totalValue] as const),
    { width: 435, height: 205 },
  );
  b.addLnlReport(
    "R129",
    10,
    `Receiving Report by Suppliers Report (${periodStr})`,
    (supChart || grpPie ? `<div class="chart-row">${supChart}${grpPie}</div>` : "") +
      makeTable(
        ["No", "Supplier Name", "Received Lines", "Total Receiving Value (Rp)", "Share %"],
        rcvBySupNorm.map((s, i) => [
          i + 1,
          s.supplierName,
          s.rows,
          fmtNum(s.totalValue, 2),
          fmtPct(rcvSupTotalVal > 0 ? (s.totalValue / rcvSupTotalVal) * 100 : 0),
        ]),
        ["r", "l", "r", "r", "r"],
        {
          totalRow:
            rcvBySupNorm.length > 0
              ? [
                  "",
                  `TOTAL ALL ${rcvBySupNorm.length} SUPPLIERS`,
                  rcvBySupNorm.reduce((s, x) => s + x.rows, 0),
                  fmtNum(rcvSupTotalVal, 2),
                  "100.00%",
                ]
              : undefined,
          emptyText: emptyPeriodMsg,
        },
      ),
    {
      recordCount: rcvBySupNorm.length,
      sourceTag: "RCV To GL + stock-inlistbl.p — Native VHP supply-inlist.lst Style",
      pageBreak: true,
    },
  );

  // R130 Daily Market List Report (Fresh Food artNo starting with "11", menormalisasi nol depan 0011*)
  const mktItems = rcvItemsNorm.filter((x) => x.artNo.replace(/^0+/, "").startsWith("11"));
  const mktTotalVal = mktItems.reduce((s, x) => s + x.value, 0);
  const mktNote =
    !hasPhysicalQty && mktItems.length > 0
      ? `<div class="note-bar">Inventory Close Month sudah dijalankan pada VHP Cloud (htparam 221=${escHtml(invCloseMat)}, 224=${escHtml(invCloseFb)}), sehingga arsip harian <code>l-op</code> telah dipindahkan ke <code>l-ophis</code>. Nilai rupiah seluruh ${fmtInt(mktItems.length)} penerimaan bahan segar (kode 11*) bersumber langsung dari RCV To GL (jtype=6); kuantitas fisik satuan tidak tersedia pasca tutup buku gudang.</div>`
      : "";
  b.addLnlReport(
    "R130",
    10,
    `Daily Market List Report — Fresh Food Receiving (${periodStr})`,
    mktNote +
      makeTable(
        ["Date", "Doc No", "ArtNo", "Description", "Qty", "Unit Price (Rp)", "Total Value (Rp)", "Supplier"],
        mktItems.slice(0, 45).map((x) => {
          const phys = x.qtyIsPhysical && x.qty !== null && x.qty !== 0;
          const up = phys ? x.unitPrice ?? x.value / (x.qty as number) : null;
          return [
            x.receiveDate,
            x.docNo,
            x.artNo,
            x.description,
            phys ? fmtNum(x.qty as number, 2) : "N/A (GL)",
            up !== null ? fmtNum(up, 0) : "N/A (GL)",
            fmtNum(x.value, 2),
            x.supplierName,
          ];
        }),
        ["c", "c", "r", "l", "r", "r", "r", "l"],
        {
          totalRow:
            mktItems.length > 0
              ? [
                  "TOTAL",
                  `${mktItems.length} Food Market Rows (showing ${Math.min(45, mktItems.length)})`,
                  "",
                  "",
                  hasPhysicalQty ? fmtNum(mktItems.reduce((s, x) => s + (x.qty ?? 0), 0), 2) : "N/A (GL)",
                  "",
                  fmtNum(mktTotalVal, 2),
                  "",
                ]
              : undefined,
          emptyText: emptyPeriodMsg,
        },
      ),
    {
      recordCount: mktItems.length,
      sourceTag: hasPhysicalQty ? `stock-inlistbl.p (${periodStr})` : `RCV To GL (jtype=6, ${periodStr})`,
      pageBreak: true,
    },
  );

  // =========================================================================
  // MODULE [11] INVENTORY & COST CONTROL REPORTS (25 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(11, "INVENTORY & COST CONTROL REPORTS", `Stock Control, Daily F/B Flash, Receiving & Transfer — Period: ${periodStr}`);

  b.addUnavailableNotice("R133", 11, "Outstanding Purchase Order List Report (Inventory)", "Tabel l-order tidak memiliki prosedur baca-saja Cloud (lihat R127).", "", false);

  const storesNorm = (input.stores ?? []).map((s) => ({
    storeNo: String(s.storeNo ?? s.store_no ?? s["lager-nr"] ?? ""),
    name: String(s.name ?? s.bezeich ?? ""),
  }));
  for (const [ridS, ttlS] of [
    ["R135", "Stock Onhand List Report"],
    ["R136", "Minimum Stock Onhand List Report"],
    ["R137", "Slow Moving Stock List Report"],
  ] as const) {
    b.addUnavailableNotice(
      ridS,
      11,
      ttlS,
      `Tabel saldo stok fisik per gudang (l-bestand) tidak memiliki prosedur baca-saja read-*bl.p di VHP Cloud (tersedia di klien Windows e1-VHP). Katalog master terdiri dari ${fmtInt(input.inventoryArticlesCount)} barang inventory pada ${fmtInt(storesNorm.length)} gudang.`,
      `Saldo rupiah Persediaan per ${endDateShort} pada Buku Besar tersedia pada R186 (Inventory Schedule).`,
      false,
    );
  }

  // R138, R139, R140, R141
  b.addLnlReport(
    "R138",
    11,
    `F/B Sales and Cost Report (Cost Control View — ${periodStr})`,
    makeTable(
      ["Component", "Amount (Rp)"],
      [
        ["Total POS F&B & Outlet Gross Sales", fmtNum(posSummarySales, 2)],
        ["Receiving Main Group FOOD", fmtNum(fbRcvFood, 2)],
        ["Receiving Main Group BEVERAGE", fmtNum(fbRcvBev, 2)],
        [`GL F&B Cost of Sales Posted (${glStatusShort})`, fmtNum(fbGlCost, 2)],
      ],
      ["l", "r"],
    ),
    { recordCount: 4, sourceTag: "POS + RCV To GL + GL", pageBreak: false },
  );

  b.addLnlReport(
    "R139",
    11,
    `F/B Sales and Cost Analysis Report (Cost Control View — ${periodStr})`,
    makeTable(
      ["Outlet", "Rows", "Qty", "Sales (Rp)", "Share %"],
      posByDeptNorm.map((d) => [
        d.department,
        d.rows,
        d.qty,
        fmtNum(d.sales, 2),
        fmtPct(posSummarySales > 0 ? (d.sales / posSummarySales) * 100 : 0),
      ]),
      ["l", "r", "r", "r", "r"],
      { emptyText: emptyPeriodMsg },
    ),
    { recordCount: posByDeptNorm.length, sourceTag: "POS Journal", pageBreak: false },
  );

  b.addUnavailableNotice("R140", 11, "F/B Actual vs Potential Cost Report (Cost Control)", "Memerlukan saldo stok akhir fisik l-bestand di klien Windows e1-VHP (lihat R112).", "", false);

  b.addLnlReport(
    "R141",
    11,
    `Complimentary Report (Cost Control — ${periodStr})`,
    makeTable(
      ["Date", "Outlet", "Description", "Qty", "Amount (Rp)"],
      posCompNorm.slice(0, 15).map((r) => [r.txDate, r.department, r.description, r.qty, fmtNum(r.amount, 2)]),
      ["c", "l", "l", "r", "r"],
      { emptyText: emptyPeriodMsg },
    ),
    { recordCount: posCompNorm.length, sourceTag: "POS Journal", pageBreak: false },
  );

  for (const [ridCc, ttlCc] of [
    ["R143", "F/B Reconciliation Report"],
    ["R144", "F/B Reconciliation by Outlet Report"],
    ["R145", "Material Reconciliation Report"],
    ["R146", "Inventory Adjustment List Report"],
  ] as const) {
    b.addUnavailableNotice(
      ridCc,
      11,
      ttlCc,
      "Memerlukan tabel mutasi stok keluar/adjustment (l-op outgoing & l-bestand) yang tidak memiliki prosedur baca-saja Cloud (tersedia di klien Windows e1-VHP).",
      "",
      false,
    );
  }

  // R147 Daily F/B Flash Report & R148 by Outlet
  const posDailyNorm = [...(input.posDaily ?? [])]
    .map((d) => ({
      date: String(d.txDate ?? d.tx_date ?? d.date ?? ""),
      rows: Math.trunc(parseNum(d.rows)),
      qty: Math.trunc(parseNum(d.qty)),
      sales: parseNum(d.sales),
    }))
    .sort((a, z) => a.date.localeCompare(z.date));

  const r147Chart = svgBarChart(
    `Daily F&B / POS Gross Sales Rp (${periodStr})`,
    posDailyNorm.map((d) => [d.date.slice(8) || d.date, d.sales] as const),
    { unitLabel: "IDR", width: 920, height: 195, barColor: "#4D88FF" },
  );
  b.addLnlReport(
    "R147",
    11,
    `Daily F/B Flash Report (${periodStr})`,
    r147Chart +
      makeTable(
        ["Date", "Sales Lines", "Total Qty", "Daily Gross Sales (Rp)"],
        posDailyNorm.map((d) => [d.date, d.rows, d.qty, fmtNum(d.sales, 2)]),
        ["c", "r", "r", "r"],
        {
          totalRow:
            posDailyNorm.length > 0
              ? [
                  `TOTAL (${periodStr})`,
                  posDailyNorm.reduce((s, d) => s + d.rows, 0),
                  posDailyNorm.reduce((s, d) => s + d.qty, 0),
                  fmtNum(posDailyNorm.reduce((s, d) => s + d.sales, 0), 2),
                ]
              : undefined,
          emptyText: emptyPeriodMsg,
        },
      ),
    { recordCount: posDailyNorm.length, sourceTag: `fetch_cloud_pos_journal (${posDailyNorm.length} days)`, pageBreak: true },
  );

  const activeFlashDays = Math.max(posDailyNorm.length || periodDays, 1);
  b.addLnlReport(
    "R148",
    11,
    `Daily F/B Flash by Outlet Report (${periodStr})`,
    makeTable(
      ["Outlet", "Active Lines", "Total Qty", "Period Gross Sales (Rp)", `Daily Avg / ${activeFlashDays}d (Rp)`],
      posByDeptNorm.map((d) => [d.department, d.rows, d.qty, fmtNum(d.sales, 2), fmtNum(d.sales / activeFlashDays, 2)]),
      ["l", "r", "r", "r", "r"],
      {
        totalRow:
          posByDeptNorm.length > 0
            ? ["TOTAL", posSummaryTotalRows, posSummaryTotalQty, fmtNum(posSummarySales, 2), fmtNum(posSummarySales / activeFlashDays, 2)]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    { recordCount: posByDeptNorm.length, sourceTag: "fetch_cloud_pos_journal", pageBreak: false },
  );

  // R149 Equipment Files & Store Master Report
  const faTotalVal = rcvFaNorm.reduce((s, x) => s + x.value, 0);
  b.addLnlReport(
    "R149",
    11,
    `Equipment Files & Store Master Report (${storesNorm.length} Stores + Fixed Asset Additions ${periodStr})`,
    makeTable(
      ["Store No", "Store / Warehouse Name"],
      storesNorm.map((s) => [s.storeNo, s.name]),
      ["c", "l"],
      { emptyText: "Belum ada data master gudang." },
    ) +
      `<div class="sub-hdr">Fixed Asset &amp; Equipment Additions Received (${escHtml(periodStr)} — ${rcvFaNorm.length} Items)</div>` +
      makeTable(
        ["Date", "Ref / ArtNo", "Equipment / Fixed Asset Description", "Value (Rp)", "Supplier"],
        rcvFaNorm.map((x) => [x.receiveDate, x.artNo, x.description, fmtNum(x.value, 2), x.supplierName]),
        ["c", "c", "l", "r", "l"],
        {
          totalRow: rcvFaNorm.length > 0 ? ["TOTAL", `${rcvFaNorm.length} Items`, "", fmtNum(faTotalVal, 2), ""] : undefined,
          emptyText: emptyPeriodMsg,
        },
      ),
    { recordCount: storesNorm.length + rcvFaNorm.length, sourceTag: "read-l-lagerbl.p + RCV To GL Fixed Assets", pageBreak: true },
  );

  // --- Receiving Reports (R150, R151, R154, R155, R156) ---
  const invCntR150 = rcvItemsNorm.length;
  const invValR150 = rcvItemsNorm.reduce((s, x) => s + x.value, 0);
  const rcvCombinedTotal = invValR150 + faTotalVal;
  const rcvDiff = normalizeZero(rcvCombinedTotal - rcvTotalDebit, 2);
  const r150Note = hasPhysicalQty
    ? `<div class="note-bar">Menampilkan ${Math.min(65, invCntR150)} baris pertama dari total <strong>${fmtInt(invCntR150)} item fisik inventory</strong> (total nilai Rp ${fmtNum(invValR150, 2)}) + ${fmtInt(rcvFaNorm.length)} aset tetap Rp ${fmtNum(faTotalVal, 2)} = Rp ${fmtNum(rcvCombinedTotal, 2)} (RCV To GL: Rp ${fmtNum(rcvTotalDebit, 2)}, selisih Rp ${fmtNum(rcvDiff, 2)}).</div>`
    : `<div class="note-bar">Inventory Close Month telah dijalankan di VHP Cloud (htparam 221=${escHtml(invCloseMat)}, 224=${escHtml(invCloseFb)}). Menampilkan ${Math.min(65, invCntR150)} baris pertama dari total <strong>${fmtInt(invCntR150)} item inventory</strong> pada RCV To GL (jtype=6, total Rp ${fmtNum(invValR150, 2)}) + ${fmtInt(rcvFaNorm.length)} aset tetap Rp ${fmtNum(faTotalVal, 2)} = <strong>Rp ${fmtNum(rcvCombinedTotal, 2)}</strong> (selisih terhadap RCV To GL: Rp ${fmtNum(rcvDiff, 2)}).</div>`;

  b.addLnlReport(
    "R150",
    11,
    `Stock Article Incoming List Report — ${hasPhysicalQty ? "Physical" : "GL"} Receiving (${periodStr})`,
    r150Note +
      makeTable(
        ["Date", "St", "ArtNo", "Description", "Unit Price", "Quantity", "Value (Rp)", "Document-No", "Supplier", "ID"],
        rcvItemsNorm.slice(0, 65).map((x) => {
          const phys = x.qtyIsPhysical && x.qty !== null && x.qty !== 0;
          const up = phys ? x.unitPrice ?? x.value / (x.qty as number) : null;
          const rawSt = x.storeNo.trim();
          const stLabel = /^\d+$/.test(rawSt) ? rawSt.padStart(2, "0") : rawSt && rawSt !== "-" ? rawSt : "01";
          return [
            x.receiveDate,
            stLabel,
            x.artNo,
            x.description,
            up !== null ? fmtNum(up, 0) : "N/A (GL)",
            phys ? fmtNum(x.qty as number, 2) : "N/A (GL)",
            fmtNum(x.value, 2),
            x.docNo.trim(),
            x.supplierName,
            x.operatorId.trim(),
          ];
        }),
        ["c", "c", "r", "l", "r", "r", "r", "c", "l", "c"],
        {
          totalRow:
            invCntR150 > 0
              ? [
                  "TOTAL",
                  "",
                  `${invCntR150} Items`,
                  `ALL INVENTORY RECEIVINGS (${periodStr})`,
                  "",
                  hasPhysicalQty ? fmtNum(rcvItemsNorm.reduce((s, x) => s + (x.qty ?? 0), 0), 2) : "N/A (GL)",
                  fmtNum(invValR150, 2),
                  "",
                  "",
                  "",
                ]
              : undefined,
          emptyText: emptyPeriodMsg,
        },
      ),
    {
      recordCount: invCntR150,
      sourceTag: hasPhysicalQty ? `stock-inlistbl.p (${periodStr})` : `RCV To GL jtype=6 (${periodStr})`,
      pageBreak: true,
    },
  );

  b.addLnlReport(
    "R151",
    11,
    `Receiving Report by Suppliers Report (Inventory View — ${periodStr})`,
    makeTable(
      ["No", "Supplier Name", "Lines", "Value (Rp)", "Share %"],
      rcvBySupNorm.map((s, i) => [
        i + 1,
        s.supplierName,
        s.rows,
        fmtNum(s.totalValue, 2),
        fmtPct(rcvSupTotalVal > 0 ? (s.totalValue / rcvSupTotalVal) * 100 : 0),
      ]),
      ["r", "l", "r", "r", "r"],
      {
        totalRow:
          rcvBySupNorm.length > 0
            ? ["", "TOTAL", rcvBySupNorm.reduce((s, x) => s + x.rows, 0), fmtNum(rcvSupTotalVal, 2), "100.00%"]
            : undefined,
        emptyText: emptyPeriodMsg,
      },
    ),
    { recordCount: rcvBySupNorm.length, sourceTag: "RCV To GL + stock-inlistbl.p", pageBreak: false },
  );

  b.addUnavailableNotice(
    "R154",
    11,
    "Cancelled Receiving Report",
    "Riwayat penerimaan batal tidak dipaparkan oleh stock-inlistbl.p (hanya tersedia pada klien Windows e1-VHP).",
    "",
    false,
  );

  b.addLnlReport(
    "R155",
    11,
    `Receiving Summary Report — Tie-Out Inventory & Fixed Assets vs RCV To GL (${periodStr})`,
    makeTable(
      ["Category", "Items", "Total Value (Rp)"],
      [
        [
          hasPhysicalQty ? "Inventory Articles (stock-inlistbl.p physical)" : "Inventory Articles (RCV To GL jtype=6)",
          invCntR150,
          fmtNum(invValR150, 2),
        ],
        ["Fixed Assets (RCV To GL jtype=6)", rcvFaNorm.length, fmtNum(faTotalVal, 2)],
      ],
      ["l", "r", "r"],
      {
        totalRow: [
          `GRAND TOTAL (RCV TO GL DIFF = Rp ${fmtNum(rcvDiff, 2)})`,
          invCntR150 + rcvFaNorm.length,
          fmtNum(rcvCombinedTotal, 2),
        ],
      },
    ),
    { recordCount: 2, sourceTag: hasPhysicalQty ? "stock-inlistbl.p + RCV To GL" : "RCV To GL (jtype=6)", pageBreak: false },
  );

  // R156 Price Discrepancy Report
  if (hasPhysicalQty) {
    const artPrices = new Map<string, { desc: string; prices: number[] }>();
    for (const x of rcvItemsNorm) {
      if (x.qtyIsPhysical && x.qty !== null && x.qty > 0 && x.value > 0) {
        const up = x.unitPrice ?? x.value / x.qty;
        const entry = artPrices.get(x.artNo);
        if (entry) entry.prices.push(up);
        else artPrices.set(x.artNo, { desc: x.description, prices: [up] });
      }
    }
    const discRows: Array<{ artNo: string; desc: string; cnt: number; minP: number; maxP: number; spread: number; varPct: number }> = [];
    for (const [artNo, entry] of artPrices.entries()) {
      if (entry.prices.length < 2) continue;
      const minP = Math.min(...entry.prices);
      const maxP = Math.max(...entry.prices);
      const spread = maxP - minP;
      if (minP > 0 && spread / minP >= 0.05) {
        discRows.push({ artNo, desc: entry.desc, cnt: entry.prices.length, minP, maxP, spread, varPct: (spread / minP) * 100 });
      }
    }
    discRows.sort((a, z) => z.spread - a.spread);
    b.addLnlReport(
      "R156",
      11,
      `Price Discrepancy Report — Unit Price Variance >= 5% (${periodStr})`,
      makeTable(
        ["ArtNo", "Article Description", "Purchases", "Min Price (Rp)", "Max Price (Rp)", "Spread (Rp)", "Var %"],
        discRows.slice(0, 30).map((r) => [r.artNo, r.desc, r.cnt, fmtNum(r.minP, 0), fmtNum(r.maxP, 0), fmtNum(r.spread, 0), fmtPct(r.varPct)]),
        ["r", "l", "r", "r", "r", "r", "r"],
        { emptyText: `Tidak ditemukan varians harga satuan >= 5% pada periode ${periodStr}.` },
      ),
      { recordCount: discRows.length, sourceTag: `stock-inlistbl.p (${periodStr})`, pageBreak: true },
    );
  } else {
    b.addLnlReport(
      "R156",
      11,
      `Price Discrepancy Report — Unit Price Variance (${periodStr})`,
      `<div class="note-bar">Inventory Close Month sudah dijalankan di VHP Cloud (htparam 221=${escHtml(invCloseMat)}, 224=${escHtml(invCloseFb)}), sehingga <code>stock-inlistbl.p</code> tidak lagi memaparkan kuantitas fisik satuan periode ${escHtml(periodStr)} (sudah diarsipkan ke <code>l-ophis</code>). Analisis varians harga per satuan memerlukan ekspor <code>l-ophis</code> pada klien Windows e1-VHP; seluruh nilai rupiah ${fmtInt(invCntR150)} penerimaan inventory (Rp ${fmtNum(invValR150, 2)}) tetap terrekonsiliasi pada R150 &amp; R155.</div>`,
      { recordCount: 0, sourceTag: "RCV To GL (post Inventory Close)", pageBreak: true },
    );
  }

  // --- Transfer / Outgoing Reports (5 Marked RIDs: R158, R164, R165, R167, R168) ---
  for (const [ridT, ttlT] of [
    ["R158", "Transfer Summary Report"],
    ["R164", "Stock Requisition Report"],
    ["R165", "Requisition Summary Report"],
    ["R167", "Inter-Kitchen Transfer Report"],
    ["R168", "Closed Requisition Summary Report"],
  ] as const) {
    b.addUnavailableNotice(
      ridT,
      11,
      ttlT,
      "Tabel mutasi stok keluar, requisition, dan transfer antar-gudang (l-op outgoing & l-ophis) tidak memiliki prosedur baca-saja read-*bl.p di VHP Cloud (tersedia di klien Windows e1-VHP).",
      "",
      false,
    );
  }

  // =========================================================================
  // MODULE [12] ACCOUNTS PAYABLE REPORTS (3 Marked RIDs)
  // =========================================================================
  b.addModuleDivider(12, "ACCOUNTS PAYABLE REPORTS", `Supplier Master & A/P Aging — Period: ${periodStr}`);

  const supsNorm = (input.suppliers ?? []).map((s) => ({
    supplierNo: String(s.supplierNo ?? s.supplier_no ?? s["lief-nr"] ?? ""),
    name: String(s.name ?? s.firma ?? ""),
    address: `${s.address ?? s.adresse1 ?? ""} ${s.city ?? s.wohnort ?? ""}`.trim() || "-",
    phone: String(s.phone ?? s.telefon ?? "").trim() || "-",
  }));
  b.addLnlReport(
    "R169",
    12,
    `Supplier List Report (Total ${supsNorm.length} Master Suppliers)`,
    `<div class="note-bar">Total pemasok terdaftar di VHP Cloud (read-l-lieferant1bl.p): <strong>${fmtInt(supsNorm.length)} pemasok</strong>. Menampilkan hingga 40 pemasok pertama beserta ${fmtInt(rcvBySupNorm.length)} pemasok aktif periode ${escHtml(periodStr)} pada R129.</div>` +
      makeTable(
        ["Supp No", "Supplier Name", "Address / City", "Phone"],
        supsNorm.slice(0, 40).map((s) => [s.supplierNo, s.name, s.address, s.phone]),
        ["r", "l", "l", "l"],
        { emptyText: "Belum ada data master pemasok." },
      ),
    { recordCount: supsNorm.length, sourceTag: `read-l-lieferant1bl.p (${supsNorm.length} suppliers)`, pageBreak: true },
  );

  b.addUnavailableNotice(
    "R175",
    12,
    "A/P Aging List Report",
    "Pengelompokan umur hutang per faktur (ap-age1ui.r) memerlukan tabel l-kredit penuh pada klien Windows e1-VHP.",
    `Saldo akun Hutang Usaha pada Buku Besar per ${endDateShort} tersedia pada R189 (Liabilities Schedule).`,
    false,
  );
  b.addUnavailableNotice("R176", 12, "A/P Aging with Previous Balance Report", "Lihat catatan R175 di atas.", "", false);

  // =========================================================================
  // MODULE [13] GENERAL CASHIER REPORTS (1 Marked RID)
  // =========================================================================
  b.addModuleDivider(13, "GENERAL CASHIER REPORTS", `Transaction Journal Voucher List (jtype=5) — Period: ${periodStr}`);

  const vouchersNorm = (input.glVouchers ?? [])
    .filter((v) => v.jtype === undefined || Math.trunc(parseNum(v.jtype)) === 5)
    .map((v) => ({
      date: String(v.entryDate ?? v.entry_date ?? v.datum ?? ""),
      jnr: v.jnr,
      refno: String(v.refno ?? ""),
      description: String(v.description ?? v.bezeich ?? ""),
      debit: parseNum(v.debit),
      credit: parseNum(v.credit),
    }));
  const vTotDr = vouchersNorm.reduce((s, v) => s + v.debit, 0);
  const vTotCr = vouchersNorm.reduce((s, v) => s + v.credit, 0);
  b.addLnlReport(
    "R177",
    13,
    `Transaction Journal Voucher List Report — General Cashier & Bank (${periodStr}, ${vouchersNorm.length} Vouchers)`,
    `<div class="note-bar">Total <strong>${fmtInt(vouchersNorm.length)} voucher jurnal General Cashier / Bank / Manual (jtype=5)</strong> pada ${escHtml(periodStr)} (Total Debit = Rp ${fmtNum(vTotDr, 2)}, Total Credit = Rp ${fmtNum(vTotCr, 2)}, Selisih = Rp ${fmtNum(vTotDr - vTotCr, 2)}). Menampilkan hingga 75 voucher pertama.</div>` +
      makeTable(
        ["Date", "Jnr", "Ref No", "Voucher Description", "Debit (Rp)", "Credit (Rp)", "Diff"],
        vouchersNorm.slice(0, 75).map((v) => [
          v.date,
          v.jnr,
          v.refno,
          v.description,
          fmtNum(v.debit, 2),
          fmtNum(v.credit, 2),
          fmtNum(v.debit - v.credit, 2),
        ]),
        ["c", "r", "l", "l", "r", "r", "r"],
        {
          totalRow:
            vouchersNorm.length > 0
              ? [`TOTAL ALL ${vouchersNorm.length} VOUCHERS`, vouchersNorm.length, "", "", fmtNum(vTotDr, 2), fmtNum(vTotCr, 2), fmtNum(vTotDr - vTotCr, 2)]
              : undefined,
          emptyText: emptyPeriodMsg,
        },
      ),
    { recordCount: vouchersNorm.length, sourceTag: `read-gl-jouhdrbl.p (jtype=5, ${vouchersNorm.length} headers)`, pageBreak: true },
  );

  // =========================================================================
  // MODULE [14] GENERAL LEDGER REPORTS (24 Marked RIDs: R181 + R183..R205)
  // =========================================================================
  b.addModuleDivider(
    14,
    "GENERAL LEDGER REPORTS",
    `Trial Balance Summary & Financial Statements (Balance Sheet & Profit & Loss) — Period: ${periodStr}`,
  );

  // R181 Trial Balance Report [Summary] (By FS Type 1..11)
  const tbFs = new Map<number, { cnt: number; openNet: number; dr: number; cr: number; endNet: number }>();
  let tbOpenDr = 0;
  let tbOpenCr = 0;
  let tbMovDr = 0;
  let tbMovCr = 0;
  let tbEndDr = 0;
  let tbEndCr = 0;

  for (const pos of accountPositions.values()) {
    const fs = pos.acc.fsType;
    const prev = tbFs.get(fs) ?? { cnt: 0, openNet: 0, dr: 0, cr: 0, endNet: 0 };
    prev.cnt += 1;
    prev.openNet += pos.opening;
    prev.dr += pos.debit;
    prev.cr += pos.credit;
    prev.endNet += pos.ending;
    tbFs.set(fs, prev);

    if (pos.opening > 0) tbOpenDr += pos.opening;
    else tbOpenCr += -pos.opening;
    tbMovDr += pos.debit;
    tbMovCr += pos.credit;
    if (pos.ending > 0) tbEndDr += pos.ending;
    else tbEndCr += -pos.ending;
  }

  const tbFsSorted = Array.from(tbFs.entries()).sort((a, z) => a[0] - z[0]);
  const tbOpenDiff = normalizeZero(tbOpenDr - tbOpenCr, 2);
  const tbMovDiff = normalizeZero(tbMovDr - tbMovCr, 2);
  const tbEndDiff = normalizeZero(tbEndDr - tbEndCr, 2);

  const tbModeNote =
    periodMode === "closed"
      ? `<div class="note-bar">Status Buku Besar VHP: <strong>${escHtml(glStatusDetail)}</strong>. Pada periode tutup buku, akun Laba Rugi (fs 7..10) telah ditutup ke Ekuitas; rincian Laba Rugi tersaji pada R190–R205. Selisih Neraca Saldo Akhir = <strong>Rp ${fmtNum(tbEndDiff, 2)}</strong>.</div>`
      : `<div class="note-bar">Status Buku Besar VHP: <strong>${escHtml(glStatusDetail)}</strong>. Saldo dihitung deterministik dari tutup buku terakhir ditambah mutasi jurnal GL harian. Selisih Saldo Awal = Rp ${fmtNum(tbOpenDiff, 2)} | Mutasi = Rp ${fmtNum(tbMovDiff, 2)} | Saldo Akhir = <strong>Rp ${fmtNum(tbEndDiff, 2)}</strong>.</div>`;

  b.addLnlReport(
    "R181",
    14,
    `Trial Balance Report [Summary] — As of ${endDateShort} (${glStatusShort})`,
    tbModeNote +
      makeTable(
        [
          "FS Code",
          "Classification Name",
          "COA Count",
          `Opening Net ${openingLabel} (Rp)`,
          "Period Debit (Rp)",
          "Period Credit (Rp)",
          `Ending Net ${endDateShort} (Rp)`,
        ],
        tbFsSorted.map(([fs, v]) => [
          fs,
          glFsTypes.get(fs) ?? `FS-${fs}`,
          v.cnt,
          fmtNum(v.openNet, 2),
          fmtNum(v.dr, 2),
          fmtNum(v.cr, 2),
          fmtNum(v.endNet, 2),
        ]),
        ["c", "l", "r", "r", "r", "r", "r"],
        {
          totalRow:
            tbFsSorted.length > 0
              ? [
                  "TOTAL",
                  `ALL CLASSIFICATIONS (DIFF = Rp ${fmtNum(tbEndDiff, 2)})`,
                  glAccountsMap.size,
                  fmtNum(tbFsSorted.reduce((s, [, v]) => s + v.openNet, 0), 2),
                  fmtNum(tbMovDr, 2),
                  fmtNum(tbMovCr, 2),
                  fmtNum(tbFsSorted.reduce((s, [, v]) => s + v.endNet, 0), 2),
                ]
              : undefined,
          emptyText: emptyPeriodMsg,
        },
      ),
    { recordCount: tbFsSorted.length, sourceTag: "read-gl-fstypebl.p + read-gl-acctbl.p", pageBreak: true },
  );

  // =========================================================================
  // R183..R189 Balance Sheet + 6 Schedules (Excel-to-PDF, NO 2025 LY!)
  // =========================================================================
  interface BsAccountRow {
    ac: string;
    name: string;
    opening: number;
    movement: number;
    ending: number;
  }

  const bsBuckets: Record<string, BsAccountRow[]> = {
    CASH_BANK: [],
    AR: [],
    INVENTORY: [],
    PREPAID_OTHER: [],
    FIXED_ASSETS: [],
    LIABILITIES: [],
    EQUITY: [],
  };

  for (const ac of Array.from(accountPositions.keys()).sort()) {
    const pos = accountPositions.get(ac)!;
    if (pos.acc.fsType < 1 || pos.acc.fsType > 6) continue;
    if (Math.abs(pos.opening) < 0.005 && Math.abs(pos.movement) < 0.005 && Math.abs(pos.ending) < 0.005) continue;
    const bkt = classifyBsSchedule(ac, pos.acc.fsType);
    bsBuckets[bkt].push({
      ac,
      name: pos.acc.name,
      opening: pos.opening,
      movement: pos.movement,
      ending: pos.ending,
    });
  }

  const sumBkt = (key: string, field: "opening" | "movement" | "ending", flip = false): number => {
    const sgn = flip ? -1 : 1;
    return bsBuckets[key].reduce((s, r) => s + sgn * r[field], 0);
  };

  const totCashOpen = sumBkt("CASH_BANK", "opening");
  const totCashEnd = sumBkt("CASH_BANK", "ending");
  const totArOpen = sumBkt("AR", "opening");
  const totArEnd = sumBkt("AR", "ending");
  const totInvOpen = sumBkt("INVENTORY", "opening");
  const totInvEnd = sumBkt("INVENTORY", "ending");
  const totPreOpen = sumBkt("PREPAID_OTHER", "opening");
  const totPreEnd = sumBkt("PREPAID_OTHER", "ending");
  const totFaOpen = sumBkt("FIXED_ASSETS", "opening");
  const totFaEnd = sumBkt("FIXED_ASSETS", "ending");

  const totAssetsOpen = totCashOpen + totArOpen + totInvOpen + totPreOpen + totFaOpen;
  const totAssetsEnd = totCashEnd + totArEnd + totInvEnd + totPreEnd + totFaEnd;
  const totAssetsMov = totAssetsEnd - totAssetsOpen;

  const totLiabOpen = sumBkt("LIABILITIES", "opening", true);
  const totLiabEnd = sumBkt("LIABILITIES", "ending", true);
  const totLiabMov = totLiabEnd - totLiabOpen;

  const totEqOpen = sumBkt("EQUITY", "opening", true);
  const totEqEnd = sumBkt("EQUITY", "ending", true);
  const totEqMov = totEqEnd - totEqOpen;

  const totLeOpen = totLiabOpen + totEqOpen + openingUnclosedPnl;
  const totLeMov = totLiabMov + totEqMov + periodUnclosedPnl;
  const totLeEnd = totLiabEnd + totEqEnd + endingUnclosedPnl;

  const bsOpenDiff = normalizeZero(totAssetsOpen - totLeOpen, 2);
  const bsMovDiff = normalizeZero(totAssetsMov - totLeMov, 2);
  const bsEndDiff = normalizeZero(totAssetsEnd - totLeEnd, 2);
  const bsBalanced = Math.abs(bsOpenDiff) < 0.005 && Math.abs(bsMovDiff) < 0.005 && Math.abs(bsEndDiff) < 0.005;

  const bsChart =
    totAssetsEnd > 0 || totAssetsOpen > 0
      ? `<div class="chart-row">${svgPieChart(
          `Asset Composition — ${endDateShort}`,
          [
            ["Cash & Bank", Math.max(totCashEnd, 0)],
            ["Accounts Receivable", Math.max(totArEnd, 0)],
            ["Inventory", Math.max(totInvEnd, 0)],
            ["Prepaid & Other Assets", Math.max(totPreEnd, 0)],
            ["Fixed Assets (Net)", Math.max(totFaEnd, 0)],
          ],
          { width: 455, height: 205 },
        )}${svgGroupedBarChart(
          `Balance Sheet Structure: ${openingLabel} vs ${endDateShort}`,
          ["Total Assets", "Liabilities", "Equity + P&L"],
          [
            { name: openingLabel, values: [totAssetsOpen, totLiabOpen, totEqOpen + openingUnclosedPnl], color: "#4D88FF" },
            { name: endDateShort, values: [totAssetsEnd, totLiabEnd, totEqEnd + endingUnclosedPnl], color: "#55CC55" },
          ],
          { unitLabel: "IDR", width: 480, height: 205 },
        )}</div>`
      : "";

  const pctAssets = (v: number): string => fmtPct(totAssetsEnd !== 0 ? (v / totAssetsEnd) * 100 : 0);

  const bsSumRows: TableRow[] = [
    { _kind: "group", label: "ASSETS" },
    ["Cash On Hand & Bank", fmtNum(totCashOpen, 2), fmtNum(totCashEnd - totCashOpen, 2), fmtNum(totCashEnd, 2), pctAssets(totCashEnd)],
    ["Accounts Receivable", fmtNum(totArOpen, 2), fmtNum(totArEnd - totArOpen, 2), fmtNum(totArEnd, 2), pctAssets(totArEnd)],
    ["Inventory", fmtNum(totInvOpen, 2), fmtNum(totInvEnd - totInvOpen, 2), fmtNum(totInvEnd, 2), pctAssets(totInvEnd)],
    ["Prepaid Expenses & Other Assets", fmtNum(totPreOpen, 2), fmtNum(totPreEnd - totPreOpen, 2), fmtNum(totPreEnd, 2), pctAssets(totPreEnd)],
    ["Fixed Assets (Net of Accum. Depreciation)", fmtNum(totFaOpen, 2), fmtNum(totFaEnd - totFaOpen, 2), fmtNum(totFaEnd, 2), pctAssets(totFaEnd)],
    { _kind: "sub", cells: ["TOTAL ASSETS", fmtNum(totAssetsOpen, 2), fmtNum(totAssetsMov, 2), fmtNum(totAssetsEnd, 2), totAssetsEnd !== 0 ? "100.00%" : "0.00%"] },
    { _kind: "group", label: "LIABILITIES & EQUITY" },
    ["Current & Long-Term Liabilities", fmtNum(totLiabOpen, 2), fmtNum(totLiabMov, 2), fmtNum(totLiabEnd, 2), pctAssets(totLiabEnd)],
    ["Shareholders' Capital, Retained & Closed Earnings", fmtNum(totEqOpen, 2), fmtNum(totEqMov, 2), fmtNum(totEqEnd, 2), pctAssets(totEqEnd)],
  ];

  if ((periodMode === "open" || isPartialClosedWithDailyMov) && Math.abs(openingUnclosedPnl) >= 0.005) {
    const openingPnlRowLabel = isPartialClosedWithDailyMov
      ? `Opening Unclosed P&L (After ${formatDateShort(monthEndIso(prevYear, prevMonthIdx))} Before ${formatDateShort(startDate)})`
      : `Opening Unclosed P&L (After ${closeDateShort} Before ${formatDateShort(startDate)})`;
    bsSumRows.push([
      openingPnlRowLabel,
      fmtNum(openingUnclosedPnl, 2),
      "0.00",
      fmtNum(openingUnclosedPnl, 2),
      pctAssets(openingUnclosedPnl),
    ]);
  }

  const periodPnlRowLabel = isPartialClosedWithDailyMov
    ? `Period Net Profit / (Loss) (${periodStr})`
    : periodMode === "closed"
      ? "Net Profit / (Loss) — Rolled into Closed Equity"
      : periodMode === "cross_boundary"
        ? `Unclosed Net Profit / (Loss) (After ${closeDateShort} s.d. ${endDateShort})`
        : `Period Net Profit / (Loss) (${periodStr})`;

  bsSumRows.push(
    [periodPnlRowLabel, "0.00", fmtNum(periodUnclosedPnl, 2), fmtNum(periodUnclosedPnl, 2), pctAssets(periodUnclosedPnl)],
    { _kind: "sub", cells: ["TOTAL LIABILITIES & EQUITY", fmtNum(totLeOpen, 2), fmtNum(totLeMov, 2), fmtNum(totLeEnd, 2), totAssetsEnd !== 0 ? "100.00%" : "0.00%"] },
    [
      "Balance Check (Assets - Liabilities & Equity)",
      fmtNum(bsOpenDiff, 2),
      fmtNum(bsMovDiff, 2),
      fmtNum(bsEndDiff, 2),
      bsBalanced ? "BALANCED (Rp 0.00)" : `DIFF (Rp ${fmtNum(bsEndDiff, 2)})`,
    ],
  );

  b.addExcelPdfReport(
    "R183",
    "BALANCE SHEET (Summary)",
    `Per ${formatDateLongId(endDate)} (${glStatusDetail}) — Dalam IDR`,
    makeTable(
      ["Account Group", `Saldo Awal ${openingLabel} (Rp)`, "Mutasi Periode (Rp)", `Saldo Akhir ${endDateShort} (Rp)`, "% Aset"],
      bsSumRows,
      ["l", "r", "r", "r", "r"],
      { cssClass: "xls-tbl" },
    ) + bsChart,
    true,
  );

  const renderBsSched = (rid: MarkedRid, title: string, bktKey: string, flipSign = false): void => {
    const sgn = flipSign ? -1 : 1;
    const items = bsBuckets[bktKey];
    const sumOpen = items.reduce((s, r) => s + sgn * r.opening, 0);
    const sumMov = items.reduce((s, r) => s + sgn * r.movement, 0);
    const sumEnd = items.reduce((s, r) => s + sgn * r.ending, 0);

    const rows = items.map((r) => [
      r.ac,
      r.name,
      fmtNum(sgn * r.opening, 2),
      fmtNum(sgn * r.movement, 2),
      fmtNum(sgn * r.ending, 2),
      fmtPct(sumEnd !== 0 ? ((sgn * r.ending) / sumEnd) * 100 : 0),
    ]);

    b.addExcelPdfReport(
      rid,
      `BALANCE SHEET SCHEDULE — ${title.toUpperCase()}`,
      `Per ${formatDateLongId(endDate)} (${items.length} Akun Aktif) — Dalam IDR`,
      makeTable(
        ["Account No", "Account Description", `Saldo Awal ${openingLabel} (Rp)`, "Mutasi Periode (Rp)", `Saldo Akhir ${endDateShort} (Rp)`, "% Grup"],
        rows,
        ["c", "l", "r", "r", "r", "r"],
        {
          totalRow:
            items.length > 0
              ? ["TOTAL", title.toUpperCase(), fmtNum(sumOpen, 2), fmtNum(sumMov, 2), fmtNum(sumEnd, 2), sumEnd !== 0 ? "100.00%" : "0.00%"]
              : undefined,
          cssClass: "xls-tbl",
          emptyText: emptyPeriodMsg,
        },
      ),
      true,
    );
  };

  renderBsSched("R184", "Cash On Hand & Bank", "CASH_BANK", false);
  renderBsSched("R185", "Accounts Receivable", "AR", false);
  renderBsSched("R186", "Inventory", "INVENTORY", false);
  renderBsSched("R187", "Prepaid Expenses & Other Assets", "PREPAID_OTHER", false);
  renderBsSched("R188", "Fixed Assets", "FIXED_ASSETS", false);
  renderBsSched("R189", "Liabilities", "LIABILITIES", true);

  // =========================================================================
  // R190..R205 Profit & Loss + 15 Departmental Schedules (Periode Pilihan vs Pembanding + YTD)
  // =========================================================================
  const allPnlAccounts = new Map<string, PnlAccountMeta>();
  for (const acc of glAccountsMap.values()) {
    if (acc.fsType === 7 || acc.fsType === 8 || acc.fsType === 9 || acc.fsType === 10) {
      allPnlAccounts.set(acc.fibukonto, {
        fibukonto: acc.fibukonto,
        accountName: acc.name,
        deptNo: acc.deptNo,
        fsType: acc.fsType,
      });
    }
  }
  for (const map of [pnlCurAgg.metas, pnlCompAgg.metas, pnlYtdAgg.metas]) {
    for (const [key, meta] of map.entries()) {
      if (!allPnlAccounts.has(key)) allPnlAccounts.set(key, meta);
    }
  }

  const pnlMetricsForKey = (key: string): { cur: number; comp: number; ytd: number } => ({
    cur: pnlCurAgg.amounts.get(key) ?? 0,
    comp: pnlCompAgg.amounts.get(key) ?? 0,
    ytd: pnlYtdAgg.amounts.get(key) ?? 0,
  });

  const sumPnlFilter = (fsSet: ReadonlySet<number>, deptSet?: ReadonlySet<number>): { cur: number; comp: number; ytd: number } => {
    let cur = 0;
    let comp = 0;
    let ytd = 0;
    for (const [key, meta] of allPnlAccounts.entries()) {
      if (!fsSet.has(meta.fsType)) continue;
      if (deptSet && !deptSet.has(meta.deptNo)) continue;
      const m = pnlMetricsForKey(key);
      cur += m.cur;
      comp += m.comp;
      ytd += m.ytd;
    }
    return { cur, comp, ytd };
  };

  const rev = sumPnlFilter(new Set([7]));
  const cost = sumPnlFilter(new Set([8]));
  const exp = sumPnlFilter(new Set([9]));
  const nonop = sumPnlFilter(new Set([10]));

  const gpCur = rev.cur - cost.cur;
  const gpComp = rev.comp - cost.comp;
  const gpYtd = rev.ytd - cost.ytd;

  const gopCur = gpCur - exp.cur;
  const gopComp = gpComp - exp.comp;
  const gopYtd = gpYtd - exp.ytd;

  const npCur = gopCur - nonop.cur;
  const npComp = gopComp - nonop.comp;
  const npYtd = gopYtd - nonop.ytd;

  // Dual chart sejajar dengan judul 1 baris dan dimensi identik (475 x 205); nilai negatif (rugi bersih) ditampilkan jujur di bawah garis nol
  const pnlChart = `<div class="chart-row">${svgGroupedBarChart(
    "Laba Rugi: Periode Pilihan vs Pembanding",
    ["Revenue", "Cost", "Expenses", "Non-Op", "Net Profit"],
    [
      { name: "Periode Pilihan", values: [rev.cur, cost.cur, exp.cur, nonop.cur, npCur], color: "#4D88FF" },
      { name: "Pembanding", values: [rev.comp, cost.comp, exp.comp, nonop.comp, npComp], color: "#FF6565" },
    ],
    { unitLabel: "IDR", width: 475, height: 205 },
  )}${svgGroupedBarChart(
    `Laba Rugi YTD s.d. ${endDateShort}`,
    ["Revenue", "Cost", "Expenses", "Non-Op", "Net Profit"],
    [
      { name: `YTD s.d. ${endDateShort}`, values: [rev.ytd, cost.ytd, exp.ytd, nonop.ytd, npYtd], color: "#55CC55" },
    ],
    { unitLabel: "IDR", width: 475, height: 205 },
  )}</div>`;

  const compEndYear = parseInt(input.comparisonEndDate.slice(0, 4), 10);
  const compEndMonthIdx = parseInt(input.comparisonEndDate.slice(5, 7), 10) - 1;
  const compIsFullRange =
    input.comparisonStartDate.endsWith("-01") &&
    input.comparisonEndDate === monthEndIso(compEndYear, compEndMonthIdx);
  const compPartialClosedNote =
    closeDate && input.comparisonEndDate <= closeDate && !compIsFullRange && pnlCompAgg.amounts.size === 0
      ? `<div class="note-bar">Catatan Pembanding (${escHtml(comparisonLabel)}): Periode pembanding berada pada rentang parsial bulan tutup buku GL VHP (Close Month ${escHtml(closeDateShort)}). VHP Cloud hanya menyimpan saldo akhir bulan setelah tutup buku tanpa rincian jurnal harian, sehingga kolom pembanding bernilai Rp 0,00.</div>`
      : "";

  const colCur = `Periode Pilihan (${periodStr})`;
  const colComp = `Pembanding (${comparisonLabel})`;
  const colDiff = "Selisih (Rp)";
  const colYtd = `YTD s.d. ${endDateShort}`;

  const pnlSummaryRows: TableRow[] = [
    ["TOTAL OPERATING REVENUE (fs=7)", fmtNum(rev.cur, 2), fmtNum(rev.comp, 2), fmtNum(rev.cur - rev.comp, 2), fmtNum(rev.ytd, 2)],
    ["Less: Cost of Sales / Departmental Cost (fs=8)", fmtNum(cost.cur, 2), fmtNum(cost.comp, 2), fmtNum(cost.cur - cost.comp, 2), fmtNum(cost.ytd, 2)],
    { _kind: "sub", cells: ["GROSS PROFIT", fmtNum(gpCur, 2), fmtNum(gpComp, 2), fmtNum(gpCur - gpComp, 2), fmtNum(gpYtd, 2)] },
    ["Less: Departmental & Undistributed Expenses (fs=9)", fmtNum(exp.cur, 2), fmtNum(exp.comp, 2), fmtNum(exp.cur - exp.comp, 2), fmtNum(exp.ytd, 2)],
    { _kind: "sub", cells: ["GROSS OPERATING PROFIT (GOP)", fmtNum(gopCur, 2), fmtNum(gopComp, 2), fmtNum(gopCur - gopComp, 2), fmtNum(gopYtd, 2)] },
    ["Less: Non-Operating Expenses / (Income) (fs=10)", fmtNum(nonop.cur, 2), fmtNum(nonop.comp, 2), fmtNum(nonop.cur - nonop.comp, 2), fmtNum(nonop.ytd, 2)],
    {
      _kind: "sub",
      cells: [
        periodMode === "closed" ? "NET PROFIT / (LOSS)" : "NET PROFIT / (LOSS) — PRE-CLOSE",
        fmtNum(npCur, 2),
        fmtNum(npComp, 2),
        fmtNum(npCur - npComp, 2),
        fmtNum(npYtd, 2),
      ],
    },
  ];

  b.addExcelPdfReport(
    "R190",
    "PROFIT & LOSS STATEMENT (Summary)",
    `Periode ${formatPeriodLongId(startDate, endDate)} | Pembanding: ${comparisonLabel} | ${glStatusDetail} — Dalam IDR`,
    compPartialClosedNote +
      makeTable(["Description", colCur, colComp, colDiff, colYtd], pnlSummaryRows, ["l", "r", "r", "r", "r"], {
        cssClass: "xls-tbl",
      }) +
      pnlChart,
    true,
  );

  const renderPnlDept = (
    rid: MarkedRid,
    schedTitle: string,
    deptNrs: readonly number[],
    options: { fsFilter?: ReadonlySet<number>; pageBreak?: boolean } = {},
  ): void => {
    const fset = options.fsFilter ?? new Set([7, 8, 9, 10]);
    const deptSet = deptNrs.length > 0 ? new Set(deptNrs) : null;
    const acctEntries = Array.from(allPnlAccounts.entries())
      .filter(([, meta]) => fset.has(meta.fsType) && (!deptSet || deptSet.has(meta.deptNo)))
      .sort((a, z) => a[1].fibukonto.localeCompare(z[1].fibukonto));

    const rows: TableRow[] = [];
    let rCur = 0;
    let rComp = 0;
    let rYtd = 0;
    let eCur = 0;
    let eComp = 0;
    let eYtd = 0;

    const fsGroups: ReadonlyArray<readonly [7 | 8 | 9 | 10, string]> = [
      [7, "REVENUE"],
      [8, "COST OF SALES"],
      [9, "OPERATING EXPENSES"],
      [10, "NON-OPERATING"],
    ];

    for (const [fsCode, grpLbl] of fsGroups) {
      const sub = acctEntries.filter(([, meta]) => meta.fsType === fsCode);
      const nonZero: Array<{ meta: PnlAccountMeta; cur: number; comp: number; ytd: number }> = [];
      for (const [key, meta] of sub) {
        const m = pnlMetricsForKey(key);
        if (Math.abs(m.cur) < 0.005 && Math.abs(m.comp) < 0.005 && Math.abs(m.ytd) < 0.005) continue;
        nonZero.push({ meta, ...m });
      }
      if (nonZero.length === 0) continue;
      rows.push({ _kind: "group", label: grpLbl });
      let sCur = 0;
      let sComp = 0;
      let sYtd = 0;
      for (const item of nonZero) {
        sCur += item.cur;
        sComp += item.comp;
        sYtd += item.ytd;
        rows.push([
          item.meta.fibukonto,
          item.meta.accountName,
          fmtNum(item.cur, 2),
          fmtNum(item.comp, 2),
          fmtNum(item.cur - item.comp, 2),
          fmtNum(item.ytd, 2),
        ]);
      }
      rows.push({
        _kind: "sub",
        cells: ["", `TOTAL ${grpLbl}`, fmtNum(sCur, 2), fmtNum(sComp, 2), fmtNum(sCur - sComp, 2), fmtNum(sYtd, 2)],
      });
      if (fsCode === 7) {
        rCur += sCur;
        rComp += sComp;
        rYtd += sYtd;
      } else {
        eCur += sCur;
        eComp += sComp;
        eYtd += sYtd;
      }
    }

    const revOnly = fset.size === 1 && fset.has(7);
    const hasRevenue = Math.abs(rCur) >= 0.005 || Math.abs(rYtd) >= 0.005 || revOnly;
    const totLbl = revOnly ? "TOTAL REVENUE" : hasRevenue ? "DEPARTMENTAL PROFIT / (COST)" : "TOTAL DEPARTMENT EXPENSES";
    const netCur = hasRevenue ? rCur - eCur : eCur;
    const netComp = hasRevenue ? rComp - eComp : eComp;
    const netYtd = hasRevenue ? rYtd - eYtd : eYtd;

    const deptNamesStr =
      deptNrs.length > 0
        ? [...deptNrs]
            .sort((a, z) => a - z)
            .map((d) => `${d}:${glDepts.get(d) ?? ""}`)
            .join(", ")
        : "All Revenue Accounts (fs=7)";

    b.addExcelPdfReport(
      rid,
      `PROFIT & LOSS SCHEDULE — ${schedTitle.toUpperCase()}`,
      `Periode ${formatPeriodLongId(startDate, endDate)} | GL Dept: ${deptNamesStr} — Dalam IDR`,
      makeTable(["Account No", "Account Description", colCur, colComp, colDiff, colYtd], rows, ["c", "l", "r", "r", "r", "r"], {
        totalRow:
          rows.length > 0
            ? ["", totLbl, fmtNum(netCur, 2), fmtNum(netComp, 2), fmtNum(netCur - netComp, 2), fmtNum(netYtd, 2)]
            : undefined,
        cssClass: "xls-tbl",
        emptyText: emptyPeriodMsg,
      }),
      options.pageBreak ?? true,
    );
  };

  renderPnlDept("R191", "Room Division (Front Office + Housekeeping)", [11, 40], { pageBreak: true });
  renderPnlDept("R192", "Front Office Department", [11], { pageBreak: true });
  renderPnlDept("R193", "Housekeeping Department", [40], { pageBreak: false });
  renderPnlDept("R194", "F&B Department (All F&B Outlets & Kitchen)", [20, 21, 22, 23, 27, 28, 30], { pageBreak: true });
  renderPnlDept("R195", "Minor Operating Department (Sport/Rec, Pool Side, Souvenir)", [24, 25, 29], { pageBreak: true });
  renderPnlDept("R196", "Telephone Department", [50], { pageBreak: false });
  b.addExcelPdfReport(
    "R197",
    "PROFIT & LOSS SCHEDULE — BUSINESS CENTRE",
    `Periode ${formatPeriodLongId(startDate, endDate)} | Tidak terdapat kode departemen Business Centre terpisah pada Bagan Akun GL Sanghyang.`,
    makeTable(["Account No", "Account Description", colCur, colComp, colDiff, colYtd], [], ["c", "l", "r", "r", "r", "r"], {
      cssClass: "xls-tbl",
      emptyText: emptyPeriodMsg,
    }),
    false,
  );
  renderPnlDept("R198", "Guest Laundry Department", [60], { pageBreak: false });
  renderPnlDept("R199", "SPA Department", [26], { pageBreak: true });
  renderPnlDept("R200", "Other Income & Non-Operating (Dept 0 & 80)", [0, 80], { pageBreak: true });
  renderPnlDept("R201", "Administration & General Department", [65], { pageBreak: true });
  renderPnlDept("R202", "Sales & Marketing Department", [73], { pageBreak: true });
  renderPnlDept("R203", "Human Resources Department", [70], { pageBreak: false });
  renderPnlDept("R204", "Engineering Department", [74], { pageBreak: true });
  renderPnlDept("R205", "Revenue Details (All Revenue Accounts fs=7)", [], { fsFilter: new Set([7]), pageBreak: true });

  // =========================================================================
  // CSS dengan tema pastel 14 modul Combit List & Label + heading outline 1px
  // =========================================================================
  const modCssLines = Object.entries(MODULE_THEMES).map(
    ([mNo, th]) => `
    .mod-${mNo} .lnl-tbl thead th { background: ${th.hdr}; color: #000; border: 0.6px solid #555; }
    .mod-${mNo} .lnl-tbl tbody tr:nth-child(odd) td { background: ${th.row}; }
    .mod-${mNo} .lnl-tbl tbody tr:nth-child(even) td { background: ${th.alt}; }
    .mod-${mNo} .lnl-tbl tr.sub-row td, .mod-${mNo} .lnl-tbl tr.tot-row td { background: ${th.sub} !important; font-weight: bold; border-top: 1px solid #333; border-bottom: 1.5px double #222; }
    .mod-${mNo} .lnl-tbl tr.grp-row td { background: ${th.hdr} !important; font-weight: bold; color: #000; }
  `,
  );

  const bodyHtml = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8"/>
<title>Marked VHP Report (${escHtml(periodStr)}) — ${escHtml(b.hotelName)}</title>
<style>
  @page { size: A4 landscape; margin: 9mm 10mm 13mm 10mm; }
  * { box-sizing: border-box; }
  body {
    font-family: "Arial Narrow", Arial, Helvetica, sans-serif;
    font-size: 8pt;
    color: #000;
    margin: 0;
    padding: 0;
    background: #fff;
  }
  .page-break { page-break-before: always; break-before: page; }
  .compact-section { margin-top: 8px; }
  .rpt-wrap { position: relative; }
  .rid-h {
    margin: 0;
    padding: 0;
    border: 0;
    font-size: 1px;
    line-height: 1px;
    height: 1px;
    color: transparent;
    opacity: 0.01;
    position: absolute;
    top: 0;
    left: 0;
    pointer-events: none;
    user-select: none;
  }

  .mod-banner {
    page-break-before: always;
    break-before: page;
    page-break-after: avoid;
    break-after: avoid;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 8px 14px;
    border: 1px solid #555;
    margin-bottom: 8px;
  }
  .mod-banner:first-child { page-break-before: auto; break-before: auto; }
  .mod-banner-code { font-size: 7.5pt; font-weight: bold; letter-spacing: 1px; color: #333; }
  .mod-banner-title { font-family: Arial, Helvetica, sans-serif; font-size: 13pt; font-weight: bold; color: #000; margin-top: 1px; }
  .mod-banner-sub { font-size: 8.5pt; color: #222; margin-top: 2px; }
  .vhp-logo { height: 34px; width: auto; }
  .vhp-logo-sm { height: 30px; width: auto; }

  .lnl-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    padding-bottom: 5px;
    margin-bottom: 6px;
    page-break-after: avoid;
    break-after: avoid;
  }
  .lnl-hotel { font-size: 7.6pt; line-height: 1.3; width: 34%; }
  .lnl-hotel-name { font-family: Arial, Helvetica, sans-serif; font-size: 9.5pt; font-weight: bold; }
  .lnl-period { margin-top: 2px; font-weight: bold; color: #222; }
  .lnl-title-box { text-align: center; width: 48%; }
  .lnl-title { font-family: Arial, Helvetica, sans-serif; font-size: 11.5pt; font-weight: bold; }
  .lnl-sub { font-size: 7.2pt; color: #444; margin-top: 2px; }
  .lnl-logo-wrap { width: 18%; text-align: right; }
  .lnl-footer {
    display: flex;
    justify-content: space-between;
    margin-top: 5px;
    padding-top: 3px;
    border-top: 0.6px solid #777;
    font-size: 7.3pt;
    color: #333;
    page-break-before: avoid;
    break-before: avoid;
  }

  .note-bar {
    background: #F7F9FC;
    border: 0.6px solid #888;
    padding: 4px 8px;
    margin-bottom: 6px;
    font-size: 7.6pt;
    line-height: 1.35;
  }
  .sub-hdr {
    font-family: Arial, Helvetica, sans-serif;
    font-size: 8.5pt;
    font-weight: bold;
    background: #E8EEF5;
    border: 0.6px solid #777;
    padding: 3px 7px;
    margin: 8px 0 4px 0;
    break-after: avoid;
  }

  table.lnl-tbl {
    width: 100%;
    border-collapse: collapse;
    font-size: 7.4pt;
    margin-bottom: 6px;
  }
  table.lnl-tbl th, table.lnl-tbl td {
    border: 0.5px solid #777;
    padding: 2.2px 4px;
    vertical-align: top;
  }
  table.lnl-tbl thead { display: table-header-group; }
  table.lnl-tbl tr { break-inside: avoid; }
  table.lnl-tbl tr.grp-row { break-after: avoid; }
  .al { text-align: left; }
  .ar { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ac { text-align: center; }
  .empty-row { font-style: italic; color: #444; padding: 6px !important; background: #fff !important; }

  .vhp-print-bar {
    display: flex;
    justify-content: space-between;
    background: #EFEFEF;
    border: 0.8px solid #555;
    padding: 3px 8px;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 8.2pt;
    margin-bottom: 4px;
    page-break-after: avoid;
    break-after: avoid;
  }
  .vhp-print-note {
    font-size: 7.5pt;
    color: #222;
    margin-bottom: 4px;
    padding: 2px 6px;
    background: #FAFAFA;
    border-left: 2px solid #555;
  }
  pre.vhp-pre {
    font-family: "Liberation Mono", "Courier New", Courier, monospace;
    font-size: 6.45pt;
    line-height: 1.24;
    white-space: pre;
    margin: 0 0 6px 0;
    padding: 6px 8px;
    background: #FFFFFF;
    border: 0.6px solid #999;
    overflow: hidden;
  }

  .chart-row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    justify-content: flex-start;
    align-items: flex-start;
    margin: 6px 0 8px 0;
    break-inside: avoid;
  }
  .ll-chart-box {
    border: 1px solid #555;
    background: #E0E0E0;
    padding: 4px;
    break-inside: avoid;
  }
  .ll-chart-title {
    font-family: Arial, Helvetica, sans-serif;
    font-size: 8pt;
    font-weight: bold;
    text-align: center;
    padding: 2px 4px 3px 4px;
    color: #000;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .xls-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 2px solid #1F4E79;
    padding-bottom: 5px;
    margin-bottom: 7px;
    page-break-after: avoid;
    break-after: avoid;
  }
  .xls-hotel { font-family: Arial, Helvetica, sans-serif; font-size: 9.5pt; font-weight: bold; color: #1F4E79; }
  .xls-title { font-family: Arial, Helvetica, sans-serif; font-size: 12pt; font-weight: bold; color: #000; margin-top: 1px; }
  .xls-sub { font-size: 7.6pt; color: #333; margin-top: 2px; }
  table.xls-tbl {
    width: 100%;
    border-collapse: collapse;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 7.6pt;
    margin-bottom: 8px;
  }
  table.xls-tbl thead th {
    background: #D9E1F2;
    color: #000;
    border: 0.7px solid #666;
    padding: 3px 5px;
    font-weight: bold;
  }
  table.xls-tbl td {
    border: 0.5px solid #BFBFBF;
    padding: 2.5px 5px;
  }
  table.xls-tbl tbody tr:nth-child(even) td { background: #F9FAFC; }
  table.xls-tbl tr.grp-row td { background: #E9EDF4 !important; font-weight: bold; color: #1F4E79; break-after: avoid; }
  table.xls-tbl tr.sub-row td { background: #E2EFDA !important; font-weight: bold; border-top: 1px solid #333; border-bottom: 1px solid #333; }
  table.xls-tbl tr.tot-row td { background: #D9E1F2 !important; font-weight: bold; border-top: 1.2px solid #000; border-bottom: 2.5px double #000; }

  .unavail-card {
    border: 0.6px solid #888;
    margin: 5px 0;
    background: #FFF;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .unavail-hdr {
    display: flex;
    justify-content: space-between;
    padding: 3px 8px;
    font-size: 8pt;
    border-bottom: 0.6px solid #888;
  }
  .unavail-body {
    padding: 4px 8px;
    font-size: 7.4pt;
    line-height: 1.35;
    color: #222;
  }

  ${modCssLines.join("")}
</style>
</head>
<body>
${b.sections.join("")}
</body>
</html>`;

  const stats: MarkedVhpReportStats = {
    registeredRids: b.registeredRids.length,
    periodMode,
    tbOpenDiff,
    tbMovDiff,
    tbEndDiff,
    bsOpenDiff,
    bsMovDiff,
    bsEndDiff,
    totAssetsOpen: normalizeZero(totAssetsOpen, 2),
    totAssetsEnd: normalizeZero(totAssetsEnd, 2),
    openingUnclosedPnl: normalizeZero(openingUnclosedPnl, 2),
    periodUnclosedPnl: normalizeZero(periodUnclosedPnl, 2),
    endingUnclosedPnl: normalizeZero(endingUnclosedPnl, 2),
    pnlCurrentRevenue: normalizeZero(rev.cur, 2),
    pnlCurrentCost: normalizeZero(cost.cur, 2),
    pnlCurrentExpenses: normalizeZero(exp.cur, 2),
    pnlCurrentNonOp: normalizeZero(nonop.cur, 2),
    pnlCurrentGop: normalizeZero(gopCur, 2),
    pnlCurrentNetProfit: normalizeZero(npCur, 2),
    pnlComparisonNetProfit: normalizeZero(npComp, 2),
    pnlYtdNetProfit: normalizeZero(npYtd, 2),
    glAccountsCount: glAccountsMap.size,
    glVouchersCount: vouchersNorm.length,
    glStatusDetail,
    printedAtWib: input.printedAtWib,
  };

  return { bodyHtml, stats };
}

// =============================================================================
// Pass 2: Roman Index Builder (I–V) untuk tepat 99 MARKED_RIDS
// =============================================================================

type IndexBlock =
  | { type: "mod"; text: string }
  | { type: "sub"; text: string }
  | { type: "sub_excel"; text: string }
  | { type: "item" | "item_bold" | "bullet"; rid: MarkedRid; title: string; tag?: "NA" | "*" };

const MARKED_INDEX_FLAT: readonly IndexBlock[] = [
  { type: "mod", text: "[1] FRONT OFFICE RECEPTION REPORTS" },
  { type: "sub", text: "Reception Reports" },
  { type: "item", rid: "R008", title: "Compliment Guest List Report" },
  { type: "item", rid: "R010", title: "Room Revenue Breakdown Report", tag: "NA" },
  { type: "item", rid: "R011", title: "Bill Outstanding List by Room No Report", tag: "NA" },
  { type: "item", rid: "R012", title: "Over Credit Limit List Report", tag: "NA" },
  { type: "sub", text: "Statistic Reports" },
  { type: "item", rid: "R019", title: "Forecast Room Production Report" },
  { type: "item", rid: "R022", title: "Accumulated Discount List Report", tag: "*" },
  { type: "item", rid: "R025", title: "Room Statistic by Guest Segments Report" },
  { type: "item", rid: "R026", title: "F/O Turnover Report by Department", tag: "NA" },
  { type: "item", rid: "R028", title: "Confirmation Letter", tag: "*" },

  { type: "mod", text: "[2] FRONT OFFICE RESERVATION REPORTS" },
  { type: "sub", text: "Reservation List" },
  { type: "item", rid: "R035", title: "VIP Guest List Report", tag: "*" },
  { type: "item", rid: "R036", title: "Blacklist Report", tag: "*" },
  { type: "item", rid: "R037", title: "Repeater Guest List Report" },
  { type: "item", rid: "R038", title: "Cancellation List Report", tag: "*" },
  { type: "item", rid: "R040", title: "No-Show List Report" },
  { type: "sub", text: "Reservation Forecast" },
  { type: "item", rid: "R046", title: "Daily Forecast of Room Occupancy Report" },
  { type: "item", rid: "R047", title: "Monthly Forecast of Room Occupancy Report" },
  { type: "item", rid: "R048", title: "Annual Forecast of Room Occupancy Report" },

  { type: "mod", text: "[3] FRONT OFFICE CASHIER REPORTS" },
  { type: "sub", text: "Cashier Reports List" },
  { type: "item", rid: "R052", title: "Cashiers Cancellation Journal Report", tag: "NA" },
  { type: "item", rid: "R053", title: "Summary Cashier Report", tag: "NA" },
  { type: "item", rid: "R055", title: "Bill Outstanding List by Room No Report" },
  { type: "item", rid: "R058", title: "Room Revenue Breakdown Report" },
  { type: "item", rid: "R059", title: "Deposit List Report", tag: "NA" },

  { type: "mod", text: "[4] SALES & MARKETING REPORTS" },
  { type: "item", rid: "R064", title: "Sales Performance Report", tag: "*" },

  { type: "mod", text: "[5] TELEPHONE OPERATOR REPORTS" },
  { type: "item", rid: "R072", title: "Guest Outgoing Calls Record", tag: "NA" },
  { type: "item", rid: "R073", title: "Office Outgoing Calls Record" },
  { type: "item", rid: "R074", title: "Department Outgoing Calls Record (Detail)" },
  { type: "item", rid: "R075", title: "Department Outgoing Calls Record (Summary)" },

  { type: "mod", text: "[6] HOUSEKEEPING REPORTS" },
  { type: "item", rid: "R076", title: "Out-Of-Order Room List Report" },
  { type: "item", rid: "R079", title: "Room Status Discrepancy List Report", tag: "*" },
  { type: "item", rid: "R089", title: "Room Change Report", tag: "*" },
  { type: "item", rid: "R090", title: "Monthly Room Occupancy Forecast Report" },
  { type: "item", rid: "R091", title: "Stock Onhand List Report", tag: "*" },

  { type: "mod", text: "[7] BANQUET REPORTS" },
  { type: "item", rid: "R098", title: "Banquet Monthly Sales Forecast Report", tag: "*" },
  { type: "item", rid: "R099", title: "Banquet Sales Performance Statistic Report" },

  { type: "mod", text: "[8] FOOD & BEVERAGE REPORTS" },
  { type: "item", rid: "R104", title: "Cancellation Journal Report", tag: "NA" },
  { type: "item", rid: "R110", title: "F/B Sales and Cost Report" },
  { type: "item", rid: "R111", title: "F/B Sales and Cost Analysis Report" },
  { type: "item", rid: "R112", title: "F/B Actual vs Potential Cost Report", tag: "*" },
  { type: "item", rid: "R113", title: "Complimentary Report" },

  { type: "mod", text: "[9] ACCOUNTS RECEIVABLE REPORTS" },
  { type: "item", rid: "R120", title: "A/R Aging Report", tag: "*" },
  { type: "item", rid: "R124", title: "A/R Reminder Letter", tag: "*" },

  { type: "mod", text: "[10] PURCHASING REPORTS" },
  { type: "item", rid: "R125", title: "Purchase Order List Report", tag: "*" },
  { type: "item", rid: "R126", title: "Expired Purchase Order List Report", tag: "*" },
  { type: "item", rid: "R127", title: "Outstanding Purchase Order List Report", tag: "*" },
  { type: "item", rid: "R129", title: "Receiving Report by Suppliers Report" },
  { type: "item", rid: "R130", title: "Daily Market List Report" },

  { type: "mod", text: "[11] INVENTORY & COST CONTROL REPORTS" },
  { type: "item", rid: "R133", title: "Outstanding Purchase Order List Report", tag: "*" },
  { type: "item", rid: "R135", title: "Stock Onhand List Report", tag: "*" },
  { type: "item", rid: "R136", title: "Minimum Stock Onhand List Report", tag: "*" },
  { type: "item", rid: "R137", title: "Slow Moving Stock List Report", tag: "*" },
  { type: "item", rid: "R138", title: "F/B Sales and Cost Report" },
  { type: "item", rid: "R139", title: "F/B Sales and Cost Analysis Report" },
  { type: "item", rid: "R140", title: "F/B Actual vs Potential Cost Report", tag: "*" },
  { type: "item", rid: "R141", title: "Complimentary Report" },
  { type: "item", rid: "R143", title: "F/B Reconciliation Report", tag: "*" },
  { type: "item", rid: "R144", title: "F/B Reconciliation by Outlet Report", tag: "*" },
  { type: "item", rid: "R145", title: "Material Reconciliation Report", tag: "*" },
  { type: "item", rid: "R146", title: "Inventory Adjustment List Report", tag: "*" },
  { type: "item", rid: "R147", title: "Daily F/B Flash Report" },
  { type: "item", rid: "R148", title: "Daily F/B Flash by Outlet Report" },
  { type: "item", rid: "R149", title: "Equipment Files Report" },
  { type: "sub", text: "Receiving Reports" },
  { type: "item", rid: "R150", title: "Stock Article Incoming List Report" },
  { type: "item", rid: "R151", title: "Receiving Report by Suppliers Report" },
  { type: "item", rid: "R154", title: "Cancelled Receiving Report", tag: "*" },
  { type: "item", rid: "R155", title: "Receiving Summary Report" },
  { type: "item", rid: "R156", title: "Price Discrepancy Report" },
  { type: "sub", text: "Transfer / Outgoing Reports" },
  { type: "item", rid: "R158", title: "Transfer Summary Report", tag: "*" },
  { type: "item", rid: "R164", title: "Stock Requisition Report", tag: "*" },
  { type: "item", rid: "R165", title: "Requisition Summary Report", tag: "*" },
  { type: "item", rid: "R167", title: "Inter-Kitchen Transfer Report", tag: "*" },
  { type: "item", rid: "R168", title: "Closed Requisition Summary Report", tag: "*" },

  { type: "mod", text: "[12] ACCOUNTS PAYABLE REPORTS" },
  { type: "item", rid: "R169", title: "Supplier List Report" },
  { type: "item", rid: "R175", title: "A/P Aging List Report", tag: "*" },
  { type: "item", rid: "R176", title: "A/P Aging with Previous Balance Report", tag: "*" },

  { type: "mod", text: "[13] GENERAL CASHIER REPORTS" },
  { type: "item", rid: "R177", title: "Transaction Journal Voucher List Report" },

  { type: "mod", text: "[14] GENERAL LEDGER REPORTS" },
  { type: "item", rid: "R181", title: "Trial Balance Report [Summary]" },
  { type: "sub_excel", text: "( Excel Reports — Rendered to PDF )" },
  { type: "item_bold", rid: "R183", title: "Balance Sheet" },
  { type: "bullet", rid: "R184", title: "Cash On Hand & Bank" },
  { type: "bullet", rid: "R185", title: "Accounts Receivable" },
  { type: "bullet", rid: "R186", title: "Inventory" },
  { type: "bullet", rid: "R187", title: "Prepaid Expenses" },
  { type: "bullet", rid: "R188", title: "Fixed Assets" },
  { type: "bullet", rid: "R189", title: "Liabilities" },

  { type: "item_bold", rid: "R190", title: "Profit & Loss" },
  { type: "bullet", rid: "R191", title: "Room Division" },
  { type: "bullet", rid: "R192", title: "Front Office Department" },
  { type: "bullet", rid: "R193", title: "Housekeeping Department" },
  { type: "bullet", rid: "R194", title: "F&B Department" },
  { type: "bullet", rid: "R195", title: "Minor Operating Department" },
  { type: "bullet", rid: "R196", title: "Telephone Department" },
  { type: "bullet", rid: "R197", title: "Business Centre" },
  { type: "bullet", rid: "R198", title: "Guest Laundry Department" },
  { type: "bullet", rid: "R199", title: "SPA Department" },
  { type: "bullet", rid: "R200", title: "Other Income" },
  { type: "bullet", rid: "R201", title: "Administration & General Department" },
  { type: "bullet", rid: "R202", title: "Sales & Marketing Department" },
  { type: "bullet", rid: "R203", title: "Human Resources Department" },
  { type: "bullet", rid: "R204", title: "Engineering Department" },
  { type: "bullet", rid: "R205", title: "Revenue Details" },
];

interface MarkedIndexPage {
  roman: string;
  showIndexTitle: boolean;
  blocks: IndexBlock[];
}

function paginateMarkedIndex(): MarkedIndexPage[] {
  const romans = ["I", "II", "III", "IV", "V", "VI", "VII"];
  const pages: MarkedIndexPage[] = [];
  let curBlocks: IndexBlock[] = [];
  let curW = 0;
  const maxWFirst = 36.0;
  const maxWOther = 40.0;

  const blockWeight = (blk: IndexBlock): number => {
    if (blk.type === "mod") return 2.2;
    if (blk.type === "sub" || blk.type === "sub_excel") return 1.6;
    return 1.0;
  };

  for (const blk of MARKED_INDEX_FLAT) {
    const limit = pages.length === 0 ? maxWFirst : maxWOther;
    const w = blockWeight(blk);
    let extraLookahead = 0;
    if (blk.type === "mod") extraLookahead = 3.0;
    else if (blk.type === "sub" || blk.type === "sub_excel") extraLookahead = 2.0;
    else if (blk.type === "item_bold" && blk.rid === "R190") {
      if (curBlocks.length > 0) {
        pages.push({ roman: romans[pages.length] ?? String(pages.length + 1), showIndexTitle: pages.length === 0, blocks: curBlocks });
        curBlocks = [];
        curW = 0;
      }
    }

    if (curBlocks.length > 0 && curW + w + extraLookahead > limit) {
      pages.push({ roman: romans[pages.length] ?? String(pages.length + 1), showIndexTitle: pages.length === 0, blocks: curBlocks });
      curBlocks = [];
      curW = 0;
    }
    curBlocks.push(blk);
    curW += w;
  }

  if (curBlocks.length > 0) {
    pages.push({ roman: romans[pages.length] ?? String(pages.length + 1), showIndexTitle: pages.length === 0, blocks: curBlocks });
  }
  return pages;
}

export function buildMarkedVhpIndexHtml(
  pageMap: Record<string, number>,
  totalBodyPages: number,
  meta: MarkedVhpIndexMeta,
): string {
  const markedPages = paginateMarkedIndex();
  const lastRoman = markedPages[markedPages.length - 1]?.roman ?? "I";
  const periodStr = formatPeriodShort(meta.startDate, meta.endDate);
  const periodLong = formatPeriodLongId(meta.startDate, meta.endDate);
  const hotelName = meta.hotelName || "SANGHYANG INDAH SPA RESORT";
  const licNr = normalizeLicenseNumber(meta.licNr);

  const pagesHtml = markedPages.map((pdef, idxI) => {
    const blocksHtml: string[] = [];
    if (pdef.showIndexTitle) {
      blocksHtml.push('<div class="idx-main-title">INDEX</div>');
      blocksHtml.push(
        `<div class="idx-marked-sub">Marked Reports Selection (Red-Arrowed Items Only) — Period: ${escHtml(periodStr)} | Pembanding: ${escHtml(meta.comparisonLabel)}</div>`,
      );
    }

    for (const blk of pdef.blocks) {
      if (blk.type === "mod") {
        blocksHtml.push(`<div class="idx-mod">${escHtml(blk.text)}</div>`);
      } else if (blk.type === "sub") {
        blocksHtml.push(`<div class="idx-sub">${escHtml(blk.text)}</div>`);
      } else if (blk.type === "sub_excel") {
        blocksHtml.push(`<div class="idx-sub-excel">${escHtml(blk.text)}</div>`);
      } else {
        const pg = pageMap[blk.rid] ?? 0;
        const pgStr = pg > 0 ? String(pg) : "-";
        const tagSpan =
          blk.tag === "NA"
            ? ' <span class="tag-na">[VHP Print]</span>'
            : blk.tag === "*"
              ? ' <span class="tag-win">[*]</span>'
              : "";
        let cls = "idx-row";
        let prefix = "";
        if (blk.type === "item_bold") {
          cls = "idx-row idx-row-bold";
        } else if (blk.type === "bullet") {
          cls = "idx-row idx-row-bullet";
          prefix = "&#8226;&nbsp;&nbsp;&nbsp;";
        }
        blocksHtml.push(`
          <div class="${cls}" data-rid="${blk.rid}">
            <span class="idx-lbl">${prefix}${escHtml(blk.title)}${tagSpan}</span>
            <span class="idx-dots"></span>
            <span class="idx-pg">${pgStr}</span>
          </div>
        `);
      }
    }

    if (pdef.roman === lastRoman) {
      blocksHtml.push(`
        <div class="idx-legend">
          <div><strong>Property :</strong> ${escHtml(hotelName)} &nbsp;|&nbsp; <strong>License No :</strong> ${escHtml(licNr)}</div>
          <div><strong>Scope :</strong> Khusus Laporan Bertanda Panah Merah (99 Entri: 78 Panah/Kurung + 21 Sub-Jadwal Neraca &amp; Laba Rugi)</div>
          <div><strong>Period :</strong> ${escHtml(periodLong)} &nbsp;|&nbsp; <strong>Pembanding :</strong> ${escHtml(meta.comparisonLabel)} &nbsp;|&nbsp; <strong>Total Body Pages :</strong> ${totalBodyPages} pages (plus Index I–${lastRoman})</div>
          <div><strong>Data Snapshot (VHP Cloud Read-Only) :</strong> ${escHtml(meta.printedAtWib)}</div>
          <div><strong>Keterangan Indeks :</strong></div>
          <div>&bull; Tanpa tanda: Data riil periode ${escHtml(periodStr)} dari VHP Cloud baca-saja, ditampilkan dalam format standar VHP Pro (List &amp; Label, grafik bawaan, serta Neraca &amp; Laba Rugi Excel yang dirender ke PDF).</div>
          <div>&bull; <span class="tag-na">[VHP Print]</span> : Cetakan teks server asli VHP Night Audit (NiteHist dalam rentang periode ${escHtml(periodStr)}).</div>
          <div>&bull; <span class="tag-win">[*]</span> : Laporan yang tabel sumbernya belum memiliki prosedur baca-saja Cloud dan memerlukan ekspor klien GUI Windows e1-VHP (tanpa angka tiruan; keterangan sumber tertera pada halaman terkait).</div>
        </div>
      `);
    }

    const pb = idxI > 0 ? "idx-page-break" : "";
    return `
      <div class="idx-page ${pb}">
        <div class="idx-top">
          <div class="idx-top-left">VHP REPORTS</div>
          <img src="${VHP_LOGO_DATA_URI}" class="idx-logo" alt="VHPpro"/>
        </div>
        <div class="idx-content">
          ${blocksHtml.join("")}
        </div>
        <div class="idx-bottom">
          <div class="idx-roman">${pdef.roman}</div>
          <div class="idx-bottom-rule"></div>
        </div>
      </div>
    `;
  });

  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8"/>
<title>Marked VHP Report (${escHtml(periodStr)}) — ${escHtml(hotelName)}</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
  .idx-page {
    width: 210mm; height: 297mm; padding: 16mm 22mm 16mm 24mm;
    display: flex; flex-direction: column; justify-content: space-between; position: relative;
  }
  .idx-page-break { page-break-before: always; break-before: page; }
  .idx-top {
    display: flex; justify-content: space-between; align-items: flex-end;
    border-top: 0.8px solid #333; border-bottom: 0.8px solid #333;
    padding: 5px 4px 5px 2px; margin-bottom: 8px;
  }
  .idx-top-left { font-family: "Times New Roman", Georgia, serif; font-size: 13.5pt; font-weight: bold; letter-spacing: 0.4px; color: #000; }
  .idx-logo { height: 30px; width: auto; }
  .idx-content { flex: 1; padding-top: 2px; }
  .idx-main-title { font-family: "Times New Roman", Georgia, serif; font-size: 16pt; font-weight: bold; text-align: center; letter-spacing: 1px; margin: 4px 0 2px 0; }
  .idx-marked-sub { font-size: 8.2pt; font-style: italic; text-align: center; color: #333; margin-bottom: 8px; }
  .idx-mod { font-family: Arial, Helvetica, sans-serif; font-size: 10pt; font-weight: bold; text-decoration: underline; margin: 9px 0 3px 0; color: #000; }
  .idx-sub { font-family: Arial, Helvetica, sans-serif; font-size: 9.5pt; font-weight: bold; font-style: italic; text-align: center; margin: 4px 0 2px 0; }
  .idx-sub-excel { font-family: Arial, Helvetica, sans-serif; font-size: 9.3pt; font-weight: bold; font-style: italic; text-align: center; margin: 6px 0 3px 0; color: #111; }
  .idx-row { display: flex; align-items: baseline; font-size: 8.7pt; line-height: 1.36; padding-left: 16px; }
  .idx-row-bold { font-weight: bold; padding-left: 16px; margin-top: 2px; }
  .idx-row-bullet { padding-left: 34px; font-size: 8.5pt; line-height: 1.35; }
  .idx-lbl { white-space: nowrap; }
  .idx-dots { flex: 1; border-bottom: 1.1px dotted #222; margin: 0 5px; position: relative; top: -2px; }
  .idx-pg { white-space: nowrap; min-width: 24px; text-align: right; font-variant-numeric: tabular-nums; }
  .tag-na { font-size: 7pt; color: #0055AA; font-weight: normal; }
  .tag-win { font-size: 7.5pt; color: #666; font-weight: normal; }
  .idx-legend { margin-top: 22px; padding: 9px 12px; border: 0.8px solid #555; background: #FAFAFA; font-size: 7.9pt; line-height: 1.44; }
  .idx-bottom { text-align: center; padding-top: 6px; }
  .idx-roman { font-family: "Times New Roman", Georgia, serif; font-size: 10pt; margin-bottom: 5px; }
  .idx-bottom-rule { border-bottom: 0.8px solid #333; width: 100%; }
</style>
</head>
<body>
${pagesHtml.join("")}
</body>
</html>`;
}
