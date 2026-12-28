import "server-only";

import { db } from "@/lib/db";
import { previousPnlPeriod } from "@/lib/dashboard/executive-pnl";
import { articleGroup } from "@/lib/dashboard/purchase-groups";
import { parseAllRf25 } from "./parsers";
import { formatPeriodShort } from "./render-html";
import type {
  MarkedVhpReportInput,
  VhpBanquetGroupRow,
  VhpDailyArchive,
  VhpFoOutletRow,
  VhpGlAccount,
  VhpGlDepartment,
  VhpGlFsType,
  VhpGlMovement,
  VhpGlVoucher,
  VhpHotelInfo,
  VhpHtparamEntry,
  VhpOpenBillRow,
  VhpOutOfOrderRow,
  VhpPnlMonthStatus,
  VhpPnlRow,
  VhpPosCompRow,
  VhpPosDailyRow,
  VhpPosDeptRow,
  VhpReceivingFixedAssetRow,
  VhpReceivingGroupRow,
  VhpReceivingItemRow,
  VhpReceivingSupplierRow,
  VhpResplanRow,
  VhpSegmentSummaryRow,
  VhpStoreRow,
  VhpSupplierRow,
} from "./types";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

export function formatNowWib(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${pick("day")}/${pick("month")}/${pick("year")} ${pick("hour")}:${pick("minute")} WIB`;
}

function monthEndIso(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(last).padStart(2, "0")}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Mengambil tanggal tutup buku akuntansi TERBARU lintas snapshot master dan status bulan P&L (bukan baris ASC pertama). */
export function resolveLatestAccountingCloseDate(
  masterCloseDate: string | null | undefined,
  pnlMonthStatuses: ReadonlyArray<Pick<VhpPnlMonthStatus, "periodMonth" | "status" | "hasCloseMonth" | "accountingCloseDate">>,
): string | null {
  const candidates: string[] = [];
  const pushValid = (raw: string | null | undefined) => {
    const clean = raw ? raw.slice(0, 10) : "";
    if (isValidIsoDate(clean)) candidates.push(clean);
  };
  pushValid(masterCloseDate);
  for (const s of pnlMonthStatuses) {
    pushValid(s.accountingCloseDate);
    if ((s.status === "closed_gl" || s.hasCloseMonth) && s.periodMonth && /^\d{4}-\d{2}$/.test(s.periodMonth)) {
      pushValid(monthEndIso(s.periodMonth));
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort();
  return candidates[candidates.length - 1] ?? null;
}

/** Menentukan daftar tahun fiskal COA yang wajib dimuat: selalu mencakup `[startYear - 1, ...yearsInRange]` plus tahun pembanding & tutup buku. */
export function computeGlAccountFiscalYears(
  startDate: string,
  endDate: string,
  comparisonStartDate: string,
  accountingCloseDate: string | null,
): number[] {
  const startYear = Number(startDate.slice(0, 4));
  const endYear = Number(endDate.slice(0, 4));
  const compYear = Number(comparisonStartDate.slice(0, 4));
  const closeYear =
    accountingCloseDate && isValidIsoDate(accountingCloseDate) ? Number(accountingCloseDate.slice(0, 4)) : startYear - 1;
  const minYear = Math.min(startYear - 1, compYear, closeYear);
  const maxYear = Math.max(endYear, startYear);
  const years: number[] = [];
  for (let y = minYear; y <= maxYear; y += 1) {
    years.push(y);
  }
  return years;
}

/** Menentukan tanggal awal kueri mutasi GL: selalu mundur sampai `accounting_close_date + 1 hari` (atau awal tahun lalu bila belum pernah tutup buku). */
export function computeGlMovementQueryStart(
  startDate: string,
  comparisonStartDate: string,
  accountingCloseDate: string | null,
): string {
  const startYear = Number(startDate.slice(0, 4));
  const candidates = [startDate, comparisonStartDate, `${startYear}-01-01`];
  if (accountingCloseDate && isValidIsoDate(accountingCloseDate)) {
    const dayAfterClose = addDaysIso(accountingCloseDate, 1);
    candidates.push(dayAfterClose);
  } else {
    candidates.push(`${startYear - 1}-01-01`);
  }
  return candidates.sort()[0];
}

function enumerateMonths(start: string, end: string): string[] {
  const out: string[] = [];
  let y = Number(start.slice(0, 4));
  let m = Number(start.slice(5, 7));
  const endY = Number(end.slice(0, 4));
  const endM = Number(end.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    if (m === 12) {
      y += 1;
      m = 1;
    } else {
      m += 1;
    }
  }
  return out;
}

function isMissingReportTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; meta?: { code?: unknown; message?: unknown }; message?: unknown };
  if (e.meta?.code === "42P01") return true;
  const msg = `${typeof e.message === "string" ? e.message : ""} ${typeof e.meta?.message === "string" ? e.meta.message : ""}`;
  return /(42P01|vhp_report_|vhp_pnl_|does not exist)/i.test(msg);
}

interface RawDailyArchiveRow {
  report_date: string;
  nitehist_reports: unknown;
  out_of_order: unknown;
  resplan_rows: unknown;
}

interface RawGlAccountRow {
  fiscal_year: number;
  fibukonto: string;
  account_name: string;
  fs_type: number;
  dept_no: number;
  dept_name: string;
  opening_balance: string;
  actual_months: unknown;
}

interface RawGlMovementRow {
  period_month: string;
  entry_date: string;
  jtype: number;
  fibukonto: string;
  debit: string;
  credit: string;
}

interface RawGlVoucherRow {
  jnr: number;
  entry_date: string;
  jtype: number;
  refno: string;
  description: string;
  debit: string;
  credit: string;
}

interface RawMasterRow {
  business_date: string | null;
  accounting_close_date: string | null;
  hotel_info: unknown;
  htparams: unknown;
  gl_departments: unknown;
  gl_fstypes: unknown;
  stores: unknown;
  suppliers: unknown;
  fixed_assets: unknown;
  open_bills: unknown;
  resplan_12m: unknown;
  h_rezept_count: number;
  inventory_articles_count: number;
}

interface RawPnlEntryRow {
  period_month: string;
  entry_date: string;
  source_kind: string;
  jtype: number;
  dept_no: number;
  dept_name: string;
  fs_type: number;
  fibukonto: string;
  account_name: string;
  amount: string;
}

interface RawPnlStatusRow {
  period_month: string;
  status: string;
  has_close_month: boolean;
  has_out_to_gl: boolean;
  has_jv_inv: boolean;
  has_rcv_to_gl: boolean;
  has_payroll: boolean;
  accounting_close_date: string | null;
  inventory_gl_date: string | null;
  rcv_gl_date: string | null;
  data_through: string | null;
}

interface RawSalesLineRow {
  sale_date: string;
  outlet_name: string;
  source: string;
  art_no: string | null;
  description: string;
  qty: string;
  sales_amount: string;
  coupon_amount: string;
  bill_no: string | null;
  segment: string | null;
}

interface RawFoLodgingYtdRow {
  segment: string;
  rooms: string;
  lodging: string;
}

interface RawPurchaseLineRow {
  receive_date: string;
  supplier_name: string;
  art_no: string | null;
  description: string;
  unit: string | null;
  qty: string;
  amount: string;
}

function asArray<T>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

function asRecord<T>(val: unknown): Record<string, T> {
  return val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, T>) : {};
}

/**
 * Membangun baris P&L yang konsisten untuk jendela [pStart..pEnd]:
 * - Bulan kalender penuh yang memiliki `closed_gl` memakai angka tutup buku resmi (`closed_gl`).
 * - Bulan terbuka atau bulan tutup buku parsial yang memiliki `gl_bs_movements` diturunkan langsung dari
 *   snapshot GL yang sama dengan R183 Balance Sheet sehingga Net Profit R183 dan R190 selalu cocok Rp 0,00
 *   dan bulan tutup buku parsial tidak pernah tertimpa saldo sebulan penuh (`closed_gl`).
 * - Bulan parsial historis tanpa `gl_bs_movements` hanya mengambil `gl_journal` harian dari `vhp_pnl_entries`
 *   (tidak pernah membocorkan `closed_gl` sebulan penuh ke rentang parsial).
 */
function buildPnlRowsForWindow(
  pStart: string,
  pEnd: string,
  pnlEntries: readonly RawPnlEntryRow[],
  glMovements: readonly VhpGlMovement[],
  coaByCode: ReadonlyMap<string, VhpGlAccount>,
): VhpPnlRow[] {
  const closedByMonth = new Map<string, RawPnlEntryRow[]>();
  const pnlJournalByMonth = new Map<string, RawPnlEntryRow[]>();
  for (const r of pnlEntries) {
    if (r.source_kind === "closed_gl") {
      const arr = closedByMonth.get(r.period_month) ?? [];
      arr.push(r);
      closedByMonth.set(r.period_month, arr);
    } else if (r.source_kind === "gl_journal") {
      const arr = pnlJournalByMonth.get(r.period_month) ?? [];
      arr.push(r);
      pnlJournalByMonth.set(r.period_month, arr);
    }
  }

  const movByMonth = new Map<string, VhpGlMovement[]>();
  for (const m of glMovements) {
    const pm = m.periodMonth ?? (m.entryDate ?? "").slice(0, 7);
    if (!pm) continue;
    const arr = movByMonth.get(pm) ?? [];
    arr.push(m);
    movByMonth.set(pm, arr);
  }

  const out: VhpPnlRow[] = [];
  for (const ym of enumerateMonths(pStart, pEnd)) {
    const mStart = `${ym}-01`;
    const mEnd = monthEndIso(ym);
    const sliceStart = pStart > mStart ? pStart : mStart;
    const sliceEnd = pEnd < mEnd ? pEnd : mEnd;
    const isFullMonth = sliceStart === mStart && sliceEnd === mEnd;

    const closedRows = closedByMonth.get(ym);
    if (isFullMonth && closedRows && closedRows.length > 0) {
      for (const r of closedRows) {
        out.push({
          fibukonto: r.fibukonto,
          accountName: r.account_name,
          deptNo: Number(r.dept_no),
          deptName: r.dept_name,
          fsType: Number(r.fs_type) as 7 | 8 | 9 | 10,
          amount: Number(r.amount) || 0,
          periodMonth: r.period_month,
          entryDate: r.entry_date.slice(0, 10),
          sourceKind: "closed_gl",
          jtype: Number(r.jtype),
        });
      }
      continue;
    }

    const monthMovs = movByMonth.get(ym);
    if (monthMovs && monthMovs.length > 0) {
      for (const m of monthMovs) {
        const dt = (m.entryDate ?? "").slice(0, 10);
        if (dt < sliceStart || dt > sliceEnd) continue;
        const acc = coaByCode.get(m.fibukonto);
        const fs = acc?.fsType ?? 0;
        if (fs !== 7 && fs !== 8 && fs !== 9 && fs !== 10) continue;
        const netDc = m.debit - m.credit;
        const amount = fs === 7 ? -netDc : netDc;
        if (Math.abs(amount) < 0.005) continue;
        out.push({
          fibukonto: m.fibukonto,
          accountName: acc?.accountName ?? m.fibukonto,
          deptNo: acc?.deptNo ?? 0,
          deptName: acc?.deptName ?? "",
          fsType: fs,
          amount: Math.round(amount * 100) / 100,
          periodMonth: ym,
          entryDate: dt,
          sourceKind: "gl_journal",
          jtype: m.jtype,
        });
      }
      continue;
    }

    // Cadangan jujur dari vhp_pnl_entries (khusus gl_journal harian; jangan pernah meloloskan closed_gl sebulan penuh ke rentang parsial)
    for (const r of pnlJournalByMonth.get(ym) ?? []) {
      const dt = r.entry_date.slice(0, 10);
      if (dt < sliceStart || dt > sliceEnd) continue;
      out.push({
        fibukonto: r.fibukonto,
        accountName: r.account_name,
        deptNo: Number(r.dept_no),
        deptName: r.dept_name,
        fsType: Number(r.fs_type) as 7 | 8 | 9 | 10,
        amount: Number(r.amount) || 0,
        periodMonth: r.period_month,
        entryDate: dt,
        sourceKind: "gl_journal",
        jtype: Number(r.jtype),
      });
    }
  }

  return out;
}

/**
 * Memuat seluruh data Marked VHP Report untuk rentang tanggal custom (`startDate..endDate`)
 * beserta periode pembanding otomatis (`previousPnlPeriod`) dari tabel arsip privat `vhp_report_*`,
 * `vhp_pnl_*`, dan `weekly_*` memakai koneksi server-side `service_role`.
 *
 * Hanya boleh dipanggil oleh endpoint terverifikasi GM / Direksi / akses penuh.
 */
export async function loadMarkedVhpReportInput(
  propertyId: string,
  startDate: string,
  endDate: string,
): Promise<MarkedVhpReportInput> {
  const comp = previousPnlPeriod(startDate, endDate);
  const startYear = Number(startDate.slice(0, 4));
  const endYear = Number(endDate.slice(0, 4));
  const yearStart = `${endYear}-01-01`;
  const pnlQueryStart = [comp.start, yearStart, `${startYear}-01-01`].sort()[0];
  const salesQueryStart = comp.start < startDate ? comp.start : startDate;

  // Muat snapshot master & status tutup buku terlebih dahulu (ringan) agar accountingCloseDate terbaru
  // menentukan batas mundur movQueryStart (accounting_close_date + 1 hari) & fiscalYears secara akurat.
  const [masterRows, pnlStatusRows] = await Promise.all([
    db.$queryRaw<RawMasterRow[]>`
      SELECT business_date::text AS business_date,
             accounting_close_date::text AS accounting_close_date,
             hotel_info, htparams, gl_departments, gl_fstypes, stores, suppliers,
             fixed_assets, open_bills, resplan_12m,
             h_rezept_count::int AS h_rezept_count,
             inventory_articles_count::int AS inventory_articles_count
      FROM public.vhp_report_master_snapshot
      WHERE property_id = ${propertyId}::uuid
      LIMIT 1
    `.catch((err: unknown) => {
      if (isMissingReportTableError(err)) return [] as RawMasterRow[];
      throw err;
    }),

    db.$queryRaw<RawPnlStatusRow[]>`
      SELECT period_month, status,
             has_close_month, has_out_to_gl, has_jv_inv, has_rcv_to_gl, has_payroll,
             accounting_close_date::text AS accounting_close_date,
             inventory_gl_date::text AS inventory_gl_date,
             rcv_gl_date::text AS rcv_gl_date,
             data_through::text AS data_through
      FROM public.vhp_pnl_month_status
      WHERE property_id = ${propertyId}::uuid
      ORDER BY period_month ASC
    `.catch((err: unknown) => {
      if (isMissingReportTableError(err)) return [] as RawPnlStatusRow[];
      throw err;
    }),
  ]);

  const master = masterRows[0] ?? null;
  const pnlMonthStatuses: VhpPnlMonthStatus[] = pnlStatusRows.map((s) => ({
    periodMonth: s.period_month,
    status: s.status as VhpPnlMonthStatus["status"],
    hasCloseMonth: Boolean(s.has_close_month),
    hasOutToGl: Boolean(s.has_out_to_gl),
    hasJvInv: Boolean(s.has_jv_inv),
    hasRcvToGl: Boolean(s.has_rcv_to_gl),
    hasPayroll: Boolean(s.has_payroll),
    accountingCloseDate: s.accounting_close_date ? s.accounting_close_date.slice(0, 10) : null,
    inventoryGlDate: s.inventory_gl_date ? s.inventory_gl_date.slice(0, 10) : null,
    rcvGlDate: s.rcv_gl_date ? s.rcv_gl_date.slice(0, 10) : null,
    dataThrough: s.data_through ? s.data_through.slice(0, 10) : null,
  }));

  const accountingCloseDate = resolveLatestAccountingCloseDate(master?.accounting_close_date, pnlMonthStatuses);
  const fiscalYears = computeGlAccountFiscalYears(startDate, endDate, comp.start, accountingCloseDate);
  const movQueryStart = computeGlMovementQueryStart(startDate, comp.start, accountingCloseDate);

  const [
    dailyRows,
    initialCoaRows,
    movRows,
    voucherRows,
    pnlRows,
    salesRows,
    foLodgingYtdRows,
    purchaseRows,
  ] = await Promise.all([
    db.$queryRaw<RawDailyArchiveRow[]>`
      SELECT report_date::text AS report_date, nitehist_reports, out_of_order, resplan_rows
      FROM public.vhp_report_daily_archive
      WHERE property_id = ${propertyId}::uuid
        AND report_date >= ${startDate}::date
        AND report_date <= ${endDate}::date
      ORDER BY report_date ASC
    `.catch((err: unknown) => {
      if (isMissingReportTableError(err)) return [] as RawDailyArchiveRow[];
      throw err;
    }),

    db.$queryRaw<RawGlAccountRow[]>`
      SELECT fiscal_year::int AS fiscal_year, fibukonto, account_name,
             fs_type::int AS fs_type, dept_no::int AS dept_no, dept_name,
             opening_balance::text AS opening_balance, actual_months
      FROM public.vhp_report_gl_bs_accounts
      WHERE property_id = ${propertyId}::uuid
        AND fiscal_year = ANY(${fiscalYears}::int[])
      ORDER BY fiscal_year ASC, fibukonto ASC
    `.catch((err: unknown) => {
      if (isMissingReportTableError(err)) return [] as RawGlAccountRow[];
      throw err;
    }),

    db.$queryRaw<RawGlMovementRow[]>`
      SELECT period_month, entry_date::text AS entry_date, jtype::int AS jtype,
             fibukonto, debit::text AS debit, credit::text AS credit
      FROM public.vhp_report_gl_bs_movements
      WHERE property_id = ${propertyId}::uuid
        AND entry_date >= ${movQueryStart}::date
        AND entry_date <= ${endDate}::date
      ORDER BY entry_date ASC, fibukonto ASC
    `.catch((err: unknown) => {
      if (isMissingReportTableError(err)) return [] as RawGlMovementRow[];
      throw err;
    }),

    // R177 khusus General Cashier / Bank / Manual Voucher (jtype = 5)
    db.$queryRaw<RawGlVoucherRow[]>`
      SELECT jnr::int AS jnr, entry_date::text AS entry_date, jtype::int AS jtype,
             refno, description, debit::text AS debit, credit::text AS credit
      FROM public.vhp_report_gl_vouchers
      WHERE property_id = ${propertyId}::uuid
        AND jtype = 5
        AND entry_date >= ${startDate}::date
        AND entry_date <= ${endDate}::date
      ORDER BY entry_date ASC, jnr ASC
    `.catch((err: unknown) => {
      if (isMissingReportTableError(err)) return [] as RawGlVoucherRow[];
      throw err;
    }),

    db.$queryRaw<RawPnlEntryRow[]>`
      SELECT period_month, entry_date::text AS entry_date, source_kind,
             jtype::int AS jtype, dept_no::int AS dept_no, dept_name,
             fs_type::int AS fs_type, fibukonto, account_name,
             amount::text AS amount
      FROM public.vhp_pnl_entries
      WHERE property_id = ${propertyId}::uuid
        AND entry_date >= ${pnlQueryStart}::date
        AND entry_date <= ${endDate}::date
      ORDER BY period_month ASC, entry_date ASC
    `.catch((err: unknown) => {
      if (isMissingReportTableError(err)) return [] as RawPnlEntryRow[];
      throw err;
    }),

    db.$queryRaw<RawSalesLineRow[]>`
      SELECT sale_date::text AS sale_date, outlet_name, source, art_no, description,
             qty::text AS qty, sales_amount::text AS sales_amount,
             coupon_amount::text AS coupon_amount, bill_no, segment
      FROM public.weekly_sales_lines
      WHERE property_id = ${propertyId}::uuid
        AND sale_date >= ${salesQueryStart}::date
        AND sale_date <= ${endDate}::date
      ORDER BY sale_date ASC
    `,

    // YTD Lodging per segmen (khusus art_no = '100' Lodging Room Revenue) untuk R025
    db.$queryRaw<RawFoLodgingYtdRow[]>`
      SELECT trim(segment) AS segment,
             count(*)::text AS rooms,
             coalesce(sum(sales_amount - coupon_amount), 0)::text AS lodging
      FROM public.weekly_sales_lines
      WHERE property_id = ${propertyId}::uuid
        AND source = 'fo'
        AND trim(coalesce(art_no, '')) = '100'
        AND trim(coalesce(segment, '')) <> ''
        AND sale_date >= ${yearStart}::date
        AND sale_date <= ${endDate}::date
      GROUP BY 1
      ORDER BY sum(sales_amount - coupon_amount) DESC
    `,

    db.$queryRaw<RawPurchaseLineRow[]>`
      SELECT receive_date::text AS receive_date, supplier_name, art_no,
             description, unit, qty::text AS qty, amount::text AS amount
      FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid
        AND receive_date >= ${startDate}::date
        AND receive_date <= ${endDate}::date
      ORDER BY receive_date DESC, amount DESC
    `,
  ]);

  // Bila belum ada COA pada daftar fiscalYears (mis. awal tahun baru sebelum Close Year melewati jeda > 1 tahun),
  // muat dinamis dari max(fiscal_year) <= startYear agar COA & fsType tidak pernah kosong pada Januari.
  let coaRows = initialCoaRows;
  if (!coaRows.some((r) => Number(r.fiscal_year) === startYear) && coaRows.length === 0) {
    coaRows = await db.$queryRaw<RawGlAccountRow[]>`
      SELECT fiscal_year::int AS fiscal_year, fibukonto, account_name,
             fs_type::int AS fs_type, dept_no::int AS dept_no, dept_name,
             opening_balance::text AS opening_balance, actual_months
      FROM public.vhp_report_gl_bs_accounts
      WHERE property_id = ${propertyId}::uuid
        AND fiscal_year = (
          SELECT max(fiscal_year)
          FROM public.vhp_report_gl_bs_accounts
          WHERE property_id = ${propertyId}::uuid
            AND fiscal_year <= ${startYear}::int
        )
      ORDER BY fiscal_year ASC, fibukonto ASC
    `.catch((err: unknown) => {
      if (isMissingReportTableError(err)) return [] as RawGlAccountRow[];
      throw err;
    });
  }

  const dailyArchives: VhpDailyArchive[] = dailyRows.map((r) => ({
    reportDate: r.report_date.slice(0, 10),
    nitehistReports: asRecord<string[]>(r.nitehist_reports),
    outOfOrder: asArray<VhpOutOfOrderRow>(r.out_of_order),
    resplanRows: asArray<VhpResplanRow>(r.resplan_rows),
  }));

  const glAccounts: VhpGlAccount[] = coaRows.map((a) => ({
    fiscalYear: Number(a.fiscal_year),
    fibukonto: a.fibukonto,
    accountName: a.account_name,
    fsType: Number(a.fs_type),
    deptNo: Number(a.dept_no),
    deptName: a.dept_name,
    openingBalance: Number(a.opening_balance) || 0,
    actualMonths: asArray<number>(a.actual_months).map((n) => Number(n) || 0),
  }));

  const coaByCode = new Map<string, VhpGlAccount>();
  for (const a of glAccounts) {
    const prev = coaByCode.get(a.fibukonto);
    const prevYr = prev?.fiscalYear ?? -Infinity;
    const nextYr = a.fiscalYear ?? -Infinity;
    if (
      !prev ||
      nextYr === endYear ||
      (prevYr !== endYear &&
        ((nextYr <= endYear && prevYr > endYear) ||
          ((nextYr <= endYear) === (prevYr <= endYear) && nextYr > prevYr)))
    ) {
      coaByCode.set(a.fibukonto, a);
    }
  }

  const glMovements: VhpGlMovement[] = movRows.map((m) => ({
    periodMonth: m.period_month,
    entryDate: m.entry_date.slice(0, 10),
    jtype: Number(m.jtype),
    fibukonto: m.fibukonto,
    debit: Number(m.debit) || 0,
    credit: Number(m.credit) || 0,
  }));

  const glVouchers: VhpGlVoucher[] = voucherRows.map((v) => ({
    jnr: Number(v.jnr),
    entryDate: v.entry_date.slice(0, 10),
    jtype: Number(v.jtype),
    refno: v.refno,
    description: v.description,
    debit: Number(v.debit) || 0,
    credit: Number(v.credit) || 0,
  }));

  const pnlCurrentRows = buildPnlRowsForWindow(startDate, endDate, pnlRows, glMovements, coaByCode);
  const pnlComparisonRows = buildPnlRowsForWindow(comp.start, comp.end, pnlRows, glMovements, coaByCode);
  const pnlYtdRows = buildPnlRowsForWindow(yearStart, endDate, pnlRows, glMovements, coaByCode);

  // Agregasi penjualan outlet (F/O + POS) untuk periode pilihan & pembanding otomatis
  const outletCurMap = new Map<string, number>();
  const outletCompMap = new Map<string, number>();
  const posDeptMap = new Map<string, { rows: number; qty: number; sales: number; settlements: number }>();
  const posDailyMap = new Map<string, { rows: number; qty: number; sales: number }>();
  const posComp: VhpPosCompRow[] = [];
  const banquetMap = new Map<string, { qty: number; amount: number }>();
  const foSegFallbackMap = new Map<string, { rooms: number; lodging: number }>();
  let posTotalRows = 0;
  let posTotalQty = 0;
  let posSalesAmount = 0;
  let posCancelRows = 0;

  for (const s of salesRows) {
    const dt = s.sale_date.slice(0, 10);
    const qty = Number(s.qty) || 0;
    const salesAmt = Number(s.sales_amount) || 0;
    const couponAmt = Number(s.coupon_amount) || 0;
    const netAmt = salesAmt - couponAmt;

    if (dt >= comp.start && dt <= comp.end) {
      outletCompMap.set(s.outlet_name, (outletCompMap.get(s.outlet_name) ?? 0) + netAmt);
    }

    if (dt >= startDate && dt <= endDate) {
      outletCurMap.set(s.outlet_name, (outletCurMap.get(s.outlet_name) ?? 0) + netAmt);

      if (s.source === "pos") {
        posTotalRows += 1;
        posTotalQty += qty;
        posSalesAmount += netAmt;
        if (salesAmt < 0 || qty < 0) posCancelRows += 1;

        const dAgg = posDeptMap.get(s.outlet_name) ?? { rows: 0, qty: 0, sales: 0, settlements: 0 };
        dAgg.rows += 1;
        dAgg.qty += qty;
        dAgg.sales += netAmt;
        if (couponAmt > 0) dAgg.settlements += couponAmt;
        posDeptMap.set(s.outlet_name, dAgg);

        const dayAgg = posDailyMap.get(dt) ?? { rows: 0, qty: 0, sales: 0 };
        dayAgg.rows += 1;
        dayAgg.qty += qty;
        dayAgg.sales += netAmt;
        posDailyMap.set(dt, dayAgg);

        if (couponAmt > 0.005) {
          posComp.push({
            txDate: dt,
            department: s.outlet_name,
            billNo: s.bill_no ?? "",
            description: s.description,
            qty,
            amount: couponAmt,
          });
        }

        if (/\bbanquet\b/i.test(s.outlet_name)) {
          const bKey = s.description.trim() || s.outlet_name;
          const bAgg = banquetMap.get(bKey) ?? { qty: 0, amount: 0 };
          bAgg.qty += qty;
          bAgg.amount += netAmt;
          banquetMap.set(bKey, bAgg);
        }
      } else if (s.source === "fo" && (s.art_no ?? "").trim() === "100" && s.segment?.trim()) {
        // Khusus artikel 100 (Lodging Room Revenue): 1 baris = 1 malam kamar, tidak tercampur F&B/Extra Bed/Gas
        const seg = s.segment.trim();
        const segAgg = foSegFallbackMap.get(seg) ?? { rooms: 0, lodging: 0 };
        segAgg.rooms += 1;
        segAgg.lodging += netAmt;
        foSegFallbackMap.set(seg, segAgg);
      }
    }
  }

  // R025 Segment Summary: utamakan NiteHist rf=25 (memiliki Room Nights & Pax riil) untuk periode pilihan,
  // jatuh ke FO Lodging art=100 bila bulan belum memiliki arsip rf=25; kolom YTD selalu dari query YTD terpisah.
  const rf25Map: Record<string, string[]> = {};
  for (const d of dailyArchives) {
    const dt = d.reportDate ?? "";
    const lines = d.nitehistReports?.["25"];
    if (dt && Array.isArray(lines) && lines.length > 0) {
      rf25Map[dt] = lines;
    }
  }
  const rf25PeriodRows = parseAllRf25(rf25Map);
  const periodHasRf25 = rf25PeriodRows.length > 0;
  const periodSegMap = new Map<string, { rooms: number; pax: number | null; lodging: number }>();
  if (periodHasRf25) {
    for (const r of rf25PeriodRows) {
      const seg = r.segment.trim() || "UNASSIGNED";
      const cur = periodSegMap.get(seg) ?? { rooms: 0, pax: 0, lodging: 0 };
      cur.rooms += 1;
      cur.pax = (cur.pax ?? 0) + r.pax;
      cur.lodging += r.rateLocal;
      periodSegMap.set(seg, cur);
    }
  } else {
    for (const [seg, v] of foSegFallbackMap.entries()) {
      periodSegMap.set(seg, { rooms: v.rooms, pax: null, lodging: v.lodging });
    }
  }

  // YTD Pax hanya sah bila periode mencakup awal tahun (yearStart..endDate) dengan arsip rf=25 penuh.
  // Jangan pernah menyalin pax 1 bulan sebagai YTD Pax atau angka bulan Desember tahun sebelumnya ke YTD tahun baru.
  const rf25YtdSegMap = new Map<string, { rooms: number; pax: number; lodging: number }>();
  if (startDate < yearStart && periodHasRf25) {
    for (const r of rf25PeriodRows) {
      if (r.date < yearStart || r.date > endDate) continue;
      const seg = r.segment.trim() || "UNASSIGNED";
      const cur = rf25YtdSegMap.get(seg) ?? { rooms: 0, pax: 0, lodging: 0 };
      cur.rooms += 1;
      cur.pax += r.pax;
      cur.lodging += r.rateLocal;
      rf25YtdSegMap.set(seg, cur);
    }
  }
  const ytdHasFullRf25Pax =
    (startDate === yearStart && periodHasRf25) || (startDate < yearStart && rf25YtdSegMap.size > 0);
  const ytdSegMap = new Map<string, { rooms: number; pax: number | null; lodging: number }>();
  for (const r of foLodgingYtdRows) {
    const seg = r.segment.trim();
    if (!seg) continue;
    ytdSegMap.set(seg, {
      rooms: Number(r.rooms) || 0,
      pax: null,
      lodging: Number(r.lodging) || 0,
    });
  }
  if (startDate >= yearStart) {
    for (const [seg, pv] of periodSegMap.entries()) {
      const yv = ytdSegMap.get(seg);
      if (!yv) {
        ytdSegMap.set(seg, {
          rooms: pv.rooms,
          pax: ytdHasFullRf25Pax ? pv.pax : null,
          lodging: pv.lodging,
        });
      } else if (ytdHasFullRf25Pax) {
        yv.pax = pv.pax;
      }
    }
  } else if (periodHasRf25) {
    for (const [seg, yFallback] of rf25YtdSegMap.entries()) {
      const yv = ytdSegMap.get(seg);
      if (!yv) {
        ytdSegMap.set(seg, {
          rooms: yFallback.rooms,
          pax: yFallback.pax,
          lodging: yFallback.lodging,
        });
      } else {
        yv.pax = yFallback.pax;
      }
    }
  }

  const allSegNames = [...new Set([...periodSegMap.keys(), ...ytdSegMap.keys()])];
  const segmentSummary: VhpSegmentSummaryRow[] = allSegNames
    .map((segmentName) => {
      const p = periodSegMap.get(segmentName) ?? { rooms: 0, pax: periodHasRf25 ? 0 : null, lodging: 0 };
      const y = ytdSegMap.get(segmentName) ?? { rooms: 0, pax: ytdHasFullRf25Pax ? 0 : null, lodging: 0 };
      return {
        segmentName,
        periodRooms: Math.round(p.rooms),
        periodPax: p.pax === null ? null : Math.round(p.pax),
        periodLodging: Math.round(p.lodging * 100) / 100,
        ytdRooms: Math.round(y.rooms),
        ytdPax: y.pax === null ? null : Math.round(y.pax),
        ytdLodging: Math.round(y.lodging * 100) / 100,
      };
    })
    .sort((a, b) => b.periodLodging - a.periodLodging || b.ytdLodging - a.ytdLodging);

  const allOutletNames = [...new Set([...outletCurMap.keys(), ...outletCompMap.keys()])];
  const foOutlets: VhpFoOutletRow[] = allOutletNames
    .map((name, idx) => ({
      deptNo: idx + 1,
      name,
      currentGross: Math.round((outletCurMap.get(name) ?? 0) * 100) / 100,
      comparisonGross: Math.round((outletCompMap.get(name) ?? 0) * 100) / 100,
    }))
    .sort((a, b) => (b.currentGross ?? 0) - (a.currentGross ?? 0));

  const posByDept: VhpPosDeptRow[] = [...posDeptMap.entries()]
    .map(([department, v], idx) => ({
      deptNo: idx + 1,
      department,
      rows: v.rows,
      qty: Math.round(v.qty * 100) / 100,
      sales: Math.round(v.sales * 100) / 100,
      settlements: Math.round(v.settlements * 100) / 100,
      net: Math.round(v.sales * 100) / 100,
    }))
    .sort((a, b) => b.sales - a.sales);

  const posDaily: VhpPosDailyRow[] = [...posDailyMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([txDate, v]) => ({
      txDate,
      rows: v.rows,
      qty: Math.round(v.qty * 100) / 100,
      sales: Math.round(v.sales * 100) / 100,
    }));

  const banquetByGroup: VhpBanquetGroupRow[] = [...banquetMap.entries()]
    .map(([groupName, v]) => ({
      groupName,
      qty: Math.round(v.qty * 100) / 100,
      amount: Math.round(v.amount * 100) / 100,
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 30);

  // Agregasi Purchasing / Receiving periode pilihan
  const NON_PHYSICAL_UNITS = new Set(["GL", "DOC"]);
  const supMap = new Map<string, { rows: number; totalValue: number }>();
  const grpMap = new Map<string, { rows: number; totalValue: number }>();
  const receivingItems: VhpReceivingItemRow[] = [];
  let receivingInventorySum = 0;

  for (const p of purchaseRows) {
    const dt = p.receive_date.slice(0, 10);
    const amt = Number(p.amount) || 0;
    const qty = Number(p.qty) || 0;
    const sup = p.supplier_name.trim() || "Supplier Tidak Tercatat";
    const grp = articleGroup(p.art_no).main;
    const unitTrim = (p.unit ?? "").trim();
    const isPhysical = Boolean(unitTrim && !NON_PHYSICAL_UNITS.has(unitTrim.toUpperCase()) && qty > 0);

    receivingInventorySum += amt;

    const sAgg = supMap.get(sup) ?? { rows: 0, totalValue: 0 };
    sAgg.rows += 1;
    sAgg.totalValue += amt;
    supMap.set(sup, sAgg);

    const gAgg = grpMap.get(grp) ?? { rows: 0, totalValue: 0 };
    gAgg.rows += 1;
    gAgg.totalValue += amt;
    grpMap.set(grp, gAgg);

    receivingItems.push({
      receiveDate: dt,
      artNo: p.art_no ?? "",
      description: p.description,
      qty: isPhysical ? qty : null,
      unitPrice: isPhysical && qty > 0 ? Math.round((amt / qty) * 100) / 100 : null,
      qtyIsPhysical: isPhysical,
      value: amt,
      supplierName: sup,
      mainGroup: grp,
      rcvKind: "INVENTORY",
    });
  }

  const receivingBySupplier: VhpReceivingSupplierRow[] = [...supMap.entries()]
    .map(([supplierName, v]) => ({
      supplierName,
      rows: v.rows,
      totalValue: Math.round(v.totalValue * 100) / 100,
    }))
    .sort((a, b) => (b.totalValue ?? 0) - (a.totalValue ?? 0));

  const receivingByGroup: VhpReceivingGroupRow[] = [...grpMap.entries()]
    .map(([mainGroup, v]) => ({
      mainGroup,
      rows: v.rows,
      totalValue: Math.round(v.totalValue * 100) / 100,
    }))
    .sort((a, b) => (b.totalValue ?? 0) - (a.totalValue ?? 0));

  const receivingFixedAssets: VhpReceivingFixedAssetRow[] = asArray<VhpReceivingFixedAssetRow>(master?.fixed_assets)
    .filter((fa) => {
      const dt = String(fa.receiveDate ?? fa.receive_date ?? "").slice(0, 10);
      return Boolean(dt && dt >= startDate && dt <= endDate);
    });

  // Total Debit RCV To GL otoritatif: gunakan debit jtype=6 dari Buku Besar (mencakup Inventory + Aset Tetap)
  // apabila periode tersebut sudah memiliki jurnal RCV To GL; selain itu jumlahkan Inventory + Aset Tetap aktual.
  const receivingFaSum = receivingFixedAssets.reduce((s, fa) => s + (Number(fa.value) || 0), 0);
  const rcvGlJtype6Debit = glMovements
    .filter((m) => {
      const dt = m.entryDate ?? m.entry_date ?? "";
      return m.jtype === 6 && dt >= startDate && dt <= endDate && m.debit > 0;
    })
    .reduce((s, m) => s + m.debit, 0);
  const receivingTotalDebit = rcvGlJtype6Debit > 0.005 ? rcvGlJtype6Debit : receivingInventorySum + receivingFaSum;

  return {
    startDate,
    endDate,
    comparisonStartDate: comp.start,
    comparisonEndDate: comp.end,
    comparisonLabel: formatPeriodShort(comp.start, comp.end),
    printedAtWib: formatNowWib(),
    businessDate: master?.business_date ? master.business_date.slice(0, 10) : null,
    accountingCloseDate,
    hotelInfo: asRecord<unknown>(master?.hotel_info) as VhpHotelInfo,
    htparams: asRecord<VhpHtparamEntry>(master?.htparams),
    glDepartments: asArray<VhpGlDepartment>(master?.gl_departments),
    glFsTypes: asArray<VhpGlFsType>(master?.gl_fstypes),
    glAccounts,
    glMovements,
    glVouchers,
    pnlCurrentRows,
    pnlComparisonRows,
    pnlYtdRows,
    pnlMonthStatuses,
    dailyArchives,
    foOutlets,
    posByDept,
    posDaily,
    posComp: posComp.slice(0, 200),
    posSummary: {
      totalRows: posTotalRows,
      totalQty: Math.round(posTotalQty * 100) / 100,
      salesAmount: Math.round(posSalesAmount * 100) / 100,
      cancellationRows: posCancelRows,
    },
    receivingBySupplier,
    receivingByGroup,
    receivingItems,
    receivingFixedAssets,
    receivingTotalDebit: Math.round(receivingTotalDebit * 100) / 100,
    receivingLineCount: purchaseRows.length,
    stores: asArray<VhpStoreRow>(master?.stores),
    suppliers: asArray<VhpSupplierRow>(master?.suppliers),
    openBills: asArray<VhpOpenBillRow>(master?.open_bills),
    resplan12m: asArray<VhpResplanRow>(master?.resplan_12m),
    hRezeptCount: Number(master?.h_rezept_count ?? 0),
    inventoryArticlesCount: Number(master?.inventory_articles_count ?? 0),
    segmentSummary,
    banquetByGroup,
  };
}
