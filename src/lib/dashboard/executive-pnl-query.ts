import "server-only";

import { cache } from "react";
import { db } from "@/lib/db";
import { articleGroup } from "./purchase-groups";
import { resolveJournalOutlet } from "./range-report";
import { nettRatios, type NettSource } from "./revenue-nett";
import {
  buildExecutivePnl,
  canonicalPnlOutletId,
  previousPnlPeriod,
  type ExecutivePnlPayload,
  type LiveFnbPurchaseRow,
  type LiveOutletRevenueRow,
  type PnlEntryRow,
  type PnlMonthStatusRow,
} from "./executive-pnl";

function isMissingPnlTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; meta?: { code?: unknown; message?: unknown }; message?: unknown };
  const pgCode = typeof e.meta?.code === "string" ? e.meta.code : "";
  if (pgCode === "42P01") return true;
  const msg = `${typeof e.message === "string" ? e.message : ""} ${typeof e.meta?.message === "string" ? e.meta.message : ""}`;
  return /(42P01|vhp_pnl_entries|vhp_pnl_month_status|does not exist)/i.test(msg);
}

interface RawPnlEntryDbRow {
  period_month: string;
  entry_date: string;
  source_kind: string;
  jtype: number;
  dept_no: number;
  dept_name: string;
  fs_type: number;
  fibukonto: string;
  account_name: string;
  outlet_hint: string | null;
  amount: string;
}

interface RawPnlStatusDbRow {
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

interface RawDailyOutletRow {
  sale_date: string;
  outlet_name: string;
  sub_part: string | null;
  gross_amount: string;
}

interface RawPurchaseRow {
  receive_date: string;
  art_no: string | null;
  amount: string;
}

interface RawNettMetricRow {
  outlet_name: string;
  period_start: string;
  period_end: string;
  revenue_amount: string;
  revenue_nett: string | null;
}

/**
 * Memuat seluruh data P&L Eksekutif (Closed GL + GL harian + stock-out + revenue harian terpisah DBC/d'Bar/Watersport
 * + belanja F&B live) khusus bagi akun GM dan Direksi.
 */
export const getExecutivePnlData = cache(
  async (propertyId: string, start: string, end: string): Promise<ExecutivePnlPayload> => {
    const year = end.slice(0, 4);
    const yearStart = `${year}-01-01`;
    const yearEnd = `${year}-12-31`;
    const prev = previousPnlPeriod(start, end);
    const queryFrom = prev.start < yearStart ? prev.start : yearStart;
    const queryTo = end > yearEnd ? end : yearEnd;

    let pnlEntries: PnlEntryRow[] = [];
    let monthStatuses: PnlMonthStatusRow[] = [];
    let hasPnlTableData = false;

    const [pnlResult, dailySalesRows, purchaseRows, nettMetricRows] = await Promise.all([
      Promise.all([
        db.$queryRaw<RawPnlEntryDbRow[]>`
          SELECT period_month, entry_date::text AS entry_date, source_kind,
                 jtype::int AS jtype, dept_no::int AS dept_no, dept_name,
                 fs_type::int AS fs_type, fibukonto, account_name, outlet_hint,
                 amount::text AS amount
          FROM public.vhp_pnl_entries
          WHERE property_id = ${propertyId}::uuid
            AND period_month >= ${queryFrom.slice(0, 7)}
            AND period_month <= ${queryTo.slice(0, 7)}
          ORDER BY period_month ASC, entry_date ASC
        `,
        db.$queryRaw<RawPnlStatusDbRow[]>`
          SELECT period_month, status,
                 has_close_month, has_out_to_gl, has_jv_inv, has_rcv_to_gl, has_payroll,
                 accounting_close_date::text AS accounting_close_date,
                 inventory_gl_date::text AS inventory_gl_date,
                 rcv_gl_date::text AS rcv_gl_date,
                 data_through::text AS data_through
          FROM public.vhp_pnl_month_status
          WHERE property_id = ${propertyId}::uuid
            AND period_month >= ${queryFrom.slice(0, 7)}
            AND period_month <= ${queryTo.slice(0, 7)}
          ORDER BY period_month ASC
        `,
      ]).catch((err: unknown) => {
        if (isMissingPnlTableError(err)) return null;
        throw err;
      }),

      // Gabungan penjualan harian (POS + FO) dengan pemisahan deterministik di luar VHP Cloud:
      // 1) d'Bar Karaoke & DBC -> 'dbc' vs 'bar' memakai logika bill_no yang identik dengan RPC dbar_parts.
      // 2) Souvenir Shop & SR -> 'watersport' vs 'sport_recreation' berdasarkan deskripsi item.
      db.$queryRaw<RawDailyOutletRow[]>`
        WITH dbar_lines AS (
          SELECT sale_date,
                 nullif(bill_no, '') AS bill,
                 sales_amount,
                 coupon_amount,
                 CASE
                   WHEN coalesce(category, '') ILIKE 'disc%' THEN 'diskon'
                   WHEN coupon_amount <> 0 THEN 'compliment'
                   WHEN description ~* '^\\s*(<[0-9]+>)?\\s*DBC' THEN 'dbc'
                   ELSE 'bar'
                 END AS kind
          FROM public.weekly_sales_lines
          WHERE property_id = ${propertyId}::uuid
            AND outlet_name = 'd''Bar Karaoke & DBC'
            AND sale_date >= ${queryFrom}::date
            AND sale_date <= ${queryTo}::date
        ),
        dbar_bills AS (
          SELECT sale_date, bill,
                 CASE WHEN bool_or(kind = 'dbc') AND bool_or(kind = 'bar') THEN 'belum' ELSE min(kind) END AS owner
          FROM dbar_lines
          WHERE bill IS NOT NULL AND kind IN ('dbc', 'bar')
          GROUP BY sale_date, bill
        ),
        dbar_split AS (
          SELECT d.sale_date,
                 'd''Bar Karaoke & DBC'::text AS outlet_name,
                 CASE WHEN d.kind IN ('dbc', 'bar') THEN d.kind ELSE coalesce(b.owner, 'belum') END AS sub_part,
                 sum(d.sales_amount - d.coupon_amount) AS gross_amount
          FROM dbar_lines d
          LEFT JOIN dbar_bills b ON b.sale_date = d.sale_date AND b.bill = d.bill
          GROUP BY d.sale_date, 3
        ),
        other_sales AS (
          SELECT sale_date,
                 outlet_name,
                 CASE
                   WHEN outlet_name = 'Front Office' AND trim(coalesce(art_no, '')) = '190' THEN 'fo_other_income'
                   WHEN outlet_name ~* '(souvenir|sport|\\ysr\\y)' THEN
                     CASE
                       WHEN description ~* '(watersport|water\\s*sport|banana\\s*boat|donat\\s*boat|boat\\s*mo+r+ing|jetski|jet\\s*ski|snork|canoe|kayak)'
                         THEN 'watersport'
                       ELSE 'sport_recreation'
                     END
                   ELSE NULL
                 END AS sub_part,
                 sum(sales_amount - coupon_amount) AS gross_amount
          FROM public.weekly_sales_lines
          WHERE property_id = ${propertyId}::uuid
            AND outlet_name <> 'd''Bar Karaoke & DBC'
            AND sale_date >= ${queryFrom}::date
            AND sale_date <= ${queryTo}::date
          GROUP BY sale_date, outlet_name, 3
        )
        SELECT sale_date::text AS sale_date, outlet_name, sub_part, gross_amount::text AS gross_amount
        FROM dbar_split
        UNION ALL
        SELECT sale_date::text AS sale_date, outlet_name, sub_part, gross_amount::text AS gross_amount
        FROM other_sales
      `,

      db.$queryRaw<RawPurchaseRow[]>`
        SELECT receive_date::text AS receive_date, art_no, amount::text AS amount
        FROM public.weekly_purchase_lines
        WHERE property_id = ${propertyId}::uuid
          AND receive_date >= ${queryFrom}::date
          AND receive_date <= ${queryTo}::date
      `,

      db.$queryRaw<RawNettMetricRow[]>`
        SELECT o.outlet_name,
               m.period_start::text AS period_start,
               m.period_end::text AS period_end,
               o.revenue_amount::text AS revenue_amount,
               o.revenue_nett::text AS revenue_nett
        FROM public.weekly_outlet_metrics o
        INNER JOIN public.weekly_meetings m ON m.id = o.meeting_id
        WHERE m.property_id = ${propertyId}::uuid
          AND m.period_end >= ${queryFrom}::date
          AND m.period_start <= ${queryTo}::date
      `,
    ]);

    if (pnlResult) {
      const [rawEntries, rawStatuses] = pnlResult;
      pnlEntries = rawEntries.map((r) => ({
        period_month: r.period_month,
        entry_date: r.entry_date.slice(0, 10),
        source_kind: r.source_kind as PnlEntryRow["source_kind"],
        jtype: Number(r.jtype),
        dept_no: Number(r.dept_no),
        dept_name: r.dept_name,
        fs_type: Number(r.fs_type) as PnlEntryRow["fs_type"],
        fibukonto: r.fibukonto,
        account_name: r.account_name,
        outlet_hint: r.outlet_hint,
        amount: Number(r.amount || 0),
      }));
      monthStatuses = rawStatuses.map((s) => ({
        period_month: s.period_month,
        status: s.status as PnlMonthStatusRow["status"],
        has_close_month: Boolean(s.has_close_month),
        has_out_to_gl: Boolean(s.has_out_to_gl),
        has_jv_inv: Boolean(s.has_jv_inv),
        has_rcv_to_gl: Boolean(s.has_rcv_to_gl),
        has_payroll: Boolean(s.has_payroll),
        accounting_close_date: s.accounting_close_date ? s.accounting_close_date.slice(0, 10) : null,
        inventory_gl_date: s.inventory_gl_date ? s.inventory_gl_date.slice(0, 10) : null,
        rcv_gl_date: s.rcv_gl_date ? s.rcv_gl_date.slice(0, 10) : null,
        data_through: s.data_through ? s.data_through.slice(0, 10) : null,
      }));
      hasPnlTableData = pnlEntries.length > 0 || monthStatuses.length > 0;
    }

    const nettSources: NettSource[] = nettMetricRows.map((r) => ({
      outlet_name: r.outlet_name,
      period_start: r.period_start.slice(0, 10),
      period_end: r.period_end.slice(0, 10),
      gross: Number(r.revenue_amount || 0),
      nett: r.revenue_nett !== null ? Number(r.revenue_nett) : null,
    }));
    const knownMetricOutlets = [...new Set(nettMetricRows.map((r) => r.outlet_name))];
    const ratioOf = nettRatios(nettSources);

    // Kumpulkan baris d'Bar Karaoke & DBC harian agar potongan diskon/komplimen 'belum' (pada bulan lama tanpa bill_no)
    // dibagikan secara proporsional ke DBC dan d'Bar pada hari/bulan yang sama (total d'Bar+DBC selalu tepat 100%).
    const dbarDayParts = new Map<string, { dbc: number; bar: number; belum: number }>();
    const dailyRevenueMap = new Map<string, LiveOutletRevenueRow>();

    const addDaily = (dt: string, outletId: string, rawOutletForRatio: string, gross: number) => {
      if (Math.abs(gross) < 0.005) return;
      const canonicalRawOutlet = resolveJournalOutlet(rawOutletForRatio, knownMetricOutlets);
      const ratio = ratioOf(canonicalRawOutlet, dt, dt);
      const nett = gross * ratio;
      const key = `${dt}|${outletId}`;
      const cur = dailyRevenueMap.get(key) ?? { date: dt, outletId, nettRevenue: 0, grossRevenue: 0 };
      cur.grossRevenue += gross;
      cur.nettRevenue += nett;
      dailyRevenueMap.set(key, cur);
    };

    for (const r of dailySalesRows) {
      const dt = r.sale_date.slice(0, 10);
      const gross = Number(r.gross_amount || 0);
      if (r.outlet_name === "d'Bar Karaoke & DBC") {
        const cur = dbarDayParts.get(dt) ?? { dbc: 0, bar: 0, belum: 0 };
        if (r.sub_part === "dbc") cur.dbc += gross;
        else if (r.sub_part === "bar") cur.bar += gross;
        else cur.belum += gross;
        dbarDayParts.set(dt, cur);
        continue;
      }
      if (r.sub_part === "fo_other_income" || r.sub_part === "watersport" || r.sub_part === "sport_recreation") {
        addDaily(dt, r.sub_part, r.outlet_name, gross);
        continue;
      }
      const outletId = canonicalPnlOutletId(r.outlet_name);
      if (outletId) {
        addDaily(dt, outletId, r.outlet_name, gross);
      }
    }

    for (const [dt, parts] of dbarDayParts) {
      const known = Math.max(0, parts.dbc) + Math.max(0, parts.bar);
      let dbcGross = parts.dbc;
      let barGross = parts.bar;
      if (Math.abs(parts.belum) >= 0.005) {
        if (known > 0) {
          const dbcShare = parts.belum * (Math.max(0, parts.dbc) / known);
          dbcGross += dbcShare;
          barGross += parts.belum - dbcShare;
        } else {
          dbcGross += parts.belum;
        }
      }
      addDaily(dt, "dragon_beach_club", "d'Bar Karaoke & DBC", dbcGross);
      addDaily(dt, "dbar_karaoke", "d'Bar Karaoke & DBC", barGross);
    }

    const dailyRevenue = [...dailyRevenueMap.values()];

    // Agregasi bulanan per outlet dari dailyRevenue (dipakai memecah revenue dept 23 pada bulan tutup buku Jan–Okt),
    // dilengkapi fallback weekly_outlet_metrics bila ada bulan penuh yang tidak memiliki baris harian.
    const monthlyMap = new Map<string, LiveOutletRevenueRow>();
    const dailyMonths = new Set<string>();
    for (const r of dailyRevenue) {
      const ym = r.date.slice(0, 7);
      dailyMonths.add(ym);
      const key = `${ym}|${r.outletId}`;
      const cur = monthlyMap.get(key) ?? { date: ym, outletId: r.outletId, nettRevenue: 0, grossRevenue: 0 };
      cur.nettRevenue += r.nettRevenue;
      cur.grossRevenue += r.grossRevenue;
      monthlyMap.set(key, cur);
    }
    for (const m of nettMetricRows) {
      const ym = m.period_start.slice(0, 7);
      if (m.period_end.slice(0, 7) !== ym || dailyMonths.has(ym)) continue;
      const outletId = canonicalPnlOutletId(m.outlet_name);
      if (!outletId) continue;
      const gross = Number(m.revenue_amount || 0);
      const nett = m.revenue_nett !== null ? Number(m.revenue_nett) : gross * ratioOf(m.outlet_name, m.period_start.slice(0, 10), m.period_end.slice(0, 10));
      const key = `${ym}|${outletId}`;
      const cur = monthlyMap.get(key) ?? { date: ym, outletId, nettRevenue: 0, grossRevenue: 0 };
      cur.grossRevenue += gross;
      cur.nettRevenue += nett;
      monthlyMap.set(key, cur);
    }

    // Belanja bahan F&B harian (Food & Beverage saja) dari weekly_purchase_lines untuk bulan tanpa jurnal HPP JV- INV.
    const fnbPurchMap = new Map<string, LiveFnbPurchaseRow>();
    for (const r of purchaseRows) {
      const grp = articleGroup(r.art_no).main;
      if (grp !== "Food" && grp !== "Beverage") continue;
      const dt = r.receive_date.slice(0, 10);
      const amt = Number(r.amount || 0);
      if (Math.abs(amt) < 0.005) continue;
      const key = `${dt}|${grp}`;
      const cur = fnbPurchMap.get(key) ?? { date: dt, division: grp, amount: 0 };
      cur.amount += amt;
      fnbPurchMap.set(key, cur);
    }

    return buildExecutivePnl({
      start,
      end,
      prevStart: prev.start,
      prevEnd: prev.end,
      pnlEntries,
      monthStatuses,
      dailyRevenue,
      monthlyOutletRevenue: [...monthlyMap.values()],
      dailyFnbPurchases: [...fnbPurchMap.values()],
      hasPnlTableData,
    });
  },
);
