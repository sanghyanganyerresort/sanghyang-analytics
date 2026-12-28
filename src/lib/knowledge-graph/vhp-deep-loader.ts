/**
 * Loader terpadu seluruh domain VHP Cloud & modul operasional `analytics.sanghyang.com`
 * untuk Knowledge Graph dan grounding AI.
 *
 * Invarian mutlak:
 * - ZERO RUPIAH LEAK: tidak ada nominal rupiah (omzet, COGS, harga satuan, nilai stok, nilai aset,
 *   saldo open bill, maupun nilai prediksi rupiah) yang keluar dari modul ini.
 * - ZERO PII (UU PDP): tidak ada nama tamu, nomor KTP, telepon, kontak pemasok, maupun nama penanggung
 *   open bill yang dibaca atau diekspos; seluruhnya diagregasi menjadi hitungan, persentase, atau kategori.
 * - ZERO MOCK DATA: tabel kosong atau belum tersedia mengembalikan `null` secara eksplisit.
 */
import type { PrismaClient } from "@prisma/client";
import { DEPARTMENTS } from "../engineering/model";
import { readPersistedForecastArtifact } from "../forecast/pipeline";
import type { TrainedForecastArtifact } from "../forecast/types";
import type { OutletKey } from "../market/outlet-filters";
import { aggregateVhpResortDemographics, VHP_DEMOGRAPHICS_KEY_PREFIX, VHP_DEMOGRAPHICS_KIND, VHP_DEMOGRAPHICS_SECTION, type VhpResortDemographicsMonthDoc } from "../marketing/resort-demographics";
import type { TikTokStudioExportData } from "../marketing/social-insights";
import { toIsoTimestamp } from "../vhp-cloud/ingest";
import type {
  EngineeringGraphSummary,
  ForecastGraphSummary,
  TikTokStudioGraphSummary,
  VhpDeepOperationalSummary,
  VhpGuestDemographicsGraphSummary,
} from "./types";

const FS_TYPE_LABELS: Readonly<Record<number, string>> = {
  1: "Aset Lancar",
  2: "Aset Tetap",
  3: "Aset Lainnya",
  4: "Liabilitas Lancar",
  5: "Liabilitas Jangka Panjang",
  6: "Ekuitas / Modal",
  7: "Pendapatan",
  8: "HPP / Cost",
  9: "Beban Operasional",
  10: "Non-Operasional",
  11: "Akun Statistik",
};

const GL_JTYPE_LABELS: Readonly<Record<number, string>> = {
  0: "Jurnal Umum",
  1: "Front Office",
  2: "POS / Outlet",
  3: "AP / Utang",
  4: "AR / Piutang",
  5: "General Cashier",
  6: "Receiving (RCV To GL)",
  7: "Tutup Buku / Closing",
};

/**
 * Memilih tahun fiskal COA terbaru yang memiliki himpunan akun lengkap (`>= 50%` dari jumlah akun
 * terbesar antar tahun), agar pergantian tahun ke tahun baru yang COA-nya masih parsial/0 tidak
 * menimpa ringkasan akun neraca.
 */
export function selectCompleteFiscalYear(
  countsByYear: ReadonlyArray<{ fiscalYear: number; accountCount: number }>,
): number | null {
  let peakCount = 0;
  for (const row of countsByYear) {
    if (Number.isFinite(row.accountCount) && row.accountCount > peakCount) {
      peakCount = row.accountCount;
    }
  }
  if (peakCount <= 0) return null;

  let chosen: number | null = null;
  for (const row of countsByYear) {
    if (!Number.isFinite(row.fiscalYear) || !Number.isFinite(row.accountCount)) continue;
    if (row.accountCount * 2 >= peakCount) {
      if (chosen === null || row.fiscalYear > chosen) {
        chosen = row.fiscalYear;
      }
    }
  }
  return chosen;
}

const AUDIT_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  opening_mismatch: "Selisih saldo awal",
  obsolete_recipe_ingredient: "Bahan resep kode lama",
  balance_drift: "Selisih saldo berjalan",
  unmatched_code: "Kode sementara belum cocok",
  receiving_mismatch: "Selisih penerimaan",
  transfer_mismatch: "Selisih transfer gudang",
};

const TIKTOK_STUDIO_KEY_PREFIX = "tiktok_studio_export:";

function isMissingPgTable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; meta?: { code?: unknown; message?: unknown }; message?: unknown };
  if (err.meta?.code === "42P01" || err.code === "42P01") return true;
  const msg = `${typeof err.message === "string" ? err.message : ""} ${typeof err.meta?.message === "string" ? err.meta.message : ""}`;
  return /(42P01|does not exist)/i.test(msg);
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function mapOutletNameToKey(outletName: string): OutletKey | null {
  const norm = outletName.trim().toLowerCase();
  if (norm.includes("front office") || norm.includes("room") || norm.includes("resort")) return "resort";
  if (norm.includes("sunset grill")) return "sunset-grill";
  if (norm.includes("dragon") || norm.includes("dbc")) return "dragon-beach-club";
  if (norm.includes("bistro") || norm.includes("banquet")) return "dbistro";
  if (norm.includes("spa")) return "dspa";
  if (norm.includes("bar") || norm.includes("karaoke")) return "dbar";
  return null;
}

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Mengurai `resplan_12m` dari `vhp_report_master_snapshot` ke proyeksi malam kamar 12 bulan kalender
 * (menyingkirkan anomali tanggal tahun jauh seperti 2042/2066 dari `read-resplanbl.p`).
 */
export function summarizeForwardResplan(
  rawRows: unknown,
  businessDate: string | null,
  categoriesByZikat: ReadonlyMap<number, { code: string; description: string }>,
): VhpDeepOperationalSummary["forwardReservationPlan"] {
  if (!Array.isArray(rawRows) || rawRows.length === 0) return null;
  const anchorDay = businessDate && /^\d{4}-\d{2}-\d{2}$/.test(businessDate) ? businessDate : null;
  const anchorYm = anchorDay ? anchorDay.slice(0, 7) : null;
  const allowedMonths = new Set<string>();
  if (anchorYm) {
    for (let i = 0; i < 12; i += 1) allowedMonths.add(shiftYearMonth(anchorYm, i));
  }
  const next30Cutoff = anchorDay ? addDaysIso(anchorDay, 30) : null;

  const byMonthMap = new Map<string, number>();
  const byCatMap = new Map<number, number>();
  let totalFutureRoomNights = 0;
  let next30DaysRoomNights = 0;

  for (const item of rawRows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const dt = String(rec.datum ?? "").trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
    if (anchorDay && dt < anchorDay) continue;
    const ym = dt.slice(0, 7);
    if (allowedMonths.size > 0 && !allowedMonths.has(ym)) continue;
    const rawAz = rec.anzzim;
    const nights = Array.isArray(rawAz)
      ? rawAz.reduce((s, v) => s + (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0), 0)
      : Number.isFinite(Number(rawAz))
        ? Math.max(0, Math.trunc(Number(rawAz)))
        : 0;
    if (nights <= 0) continue;
    totalFutureRoomNights += nights;
    byMonthMap.set(ym, (byMonthMap.get(ym) ?? 0) + nights);
    if (anchorDay && next30Cutoff && dt >= anchorDay && dt <= next30Cutoff) {
      next30DaysRoomNights += nights;
    }
    const zikat = Math.trunc(Number(rec.zikatnr ?? 0));
    if (zikat > 0) {
      byCatMap.set(zikat, (byCatMap.get(zikat) ?? 0) + nights);
    }
  }

  if (totalFutureRoomNights <= 0) return null;

  const byMonth = [...byMonthMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, roomNights]) => ({ month, roomNights }));

  const byCategory = [...byCatMap.entries()]
    .map(([zikatnr, roomNights]) => {
      const meta = categoriesByZikat.get(zikatnr);
      return {
        zikatnr,
        code: meta?.code || `KAT-${zikatnr}`,
        description: meta?.description || `Kategori ${zikatnr}`,
        roomNights,
        sharePct: round1((roomNights / totalFutureRoomNights) * 100),
      };
    })
    .sort((a, b) => b.roomNights - a.roomNights || a.zikatnr - b.zikatnr);

  return {
    totalMonths: byMonth.length,
    totalFutureRoomNights,
    next30DaysRoomNights,
    byMonth,
    byCategory,
  };
}

/** Mengelompokkan kamar Out-of-Order (OOO) terbaru tanpa membocorkan ID internal staf (`$568`). */
export function summarizeOutOfOrderRooms(
  rawOoo: unknown,
  reportDate: string | null,
): VhpDeepOperationalSummary["outOfOrder"] {
  if (!Array.isArray(rawOoo) || rawOoo.length === 0) return null;
  let nonSaleableCount = 0;
  let maintenanceCount = 0;
  const reasonMap = new Map<string, number>();

  for (const item of rawOoo) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawReason = String(rec.gespgrund ?? "").split("$")[0]?.trim() || "";
    const strippedReason = stripRupiahFragment(rawReason);
    const cleanReason = (strippedReason || "Tidak tercatat").replace(/\s{2,}/g, " ").slice(0, 80);
    if (/non\s*saleable/i.test(cleanReason)) {
      nonSaleableCount += 1;
    } else {
      maintenanceCount += 1;
    }
    reasonMap.set(cleanReason, (reasonMap.get(cleanReason) ?? 0) + 1);
  }

  const totalRooms = nonSaleableCount + maintenanceCount;
  if (totalRooms === 0) return null;

  const topReasons = [...reasonMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
    .slice(0, 6)
    .map(([reason, count]) => ({ reason, count }));

  return {
    reportDate,
    totalRooms,
    nonSaleableCount,
    maintenanceCount,
    topReasons,
  };
}

function stripRupiahFragment(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\b(?:Rp\.?|IDR)\s*[\d.,]+(?:\s*(?:miliar|milyar|juta|jt|ribu|rb|k|m)\b)?(?:\s*(?:nett|net|\+\+|\+))?/gi, "")
    .replace(/\bRp\.?\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s\-·,/]+|[\s\-·,/]+$/g, "")
    .trim();
}

/** Mengurai `domain_catalog` non-PII dari kolom `summary` stream `finance` di `vhp_cloud_sync_state`. */
export function parseDomainCatalogFromFinanceSummary(
  financeSummary: Record<string, unknown> | null,
  syncedAt: string | null,
): VhpDeepOperationalSummary["domainCatalog"] {
  if (!financeSummary) return null;
  const raw = financeSummary.domain_catalog;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const dc = raw as Record<string, unknown>;

  const arrStrings = (val: unknown, limit: number): string[] =>
    Array.isArray(val)
      ? val
          .map((x) => (typeof x === "string" ? stripRupiahFragment(x) : ""))
          .filter(Boolean)
          .slice(0, limit)
      : [];

  const hotelDepartments = Array.isArray(dc.hotel_departments)
    ? (dc.hotel_departments as Array<Record<string, unknown>>)
        .map((d) => stripRupiahFragment(d?.name))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "id"))
    : [];

  const marketSegments = Array.isArray(dc.market_segments)
    ? (dc.market_segments as Array<Record<string, unknown>>)
        .map((s) => stripRupiahFragment(s?.name))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "id"))
    : [];

  const segmentGroups = Array.isArray(dc.segment_groups)
    ? (dc.segment_groups as Array<Record<string, unknown>>)
        .map((g) => stripRupiahFragment(g?.name))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "id"))
    : [];

  const bookingSources = Array.isArray(dc.booking_sources)
    ? (dc.booking_sources as Array<Record<string, unknown>>)
        .map((b) => stripRupiahFragment(b?.name))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "id"))
    : [];

  const rateCodesSample = Array.isArray(dc.rate_codes)
    ? (dc.rate_codes as Array<Record<string, unknown>>)
        .map((r) => ({
          code: stripRupiahFragment(r?.code),
          description: stripRupiahFragment(r?.description),
          segmentHint: typeof r?.segment_hint === "string" && stripRupiahFragment(r.segment_hint) ? stripRupiahFragment(r.segment_hint) : null,
        }))
        .filter((r) => r.code.length > 0)
        .sort((a, b) => a.code.localeCompare(b.code, "id"))
    : [];

  const rawArrByCat = dc.arrangements_by_category;
  const arrangementsByCategory =
    rawArrByCat && typeof rawArrByCat === "object" && !Array.isArray(rawArrByCat)
      ? Object.entries(rawArrByCat as Record<string, unknown>)
          .map(([category, count]) => ({ category: stripRupiahFragment(category), count: Number(count ?? 0) || 0 }))
          .filter((x) => x.category.length > 0 && x.count > 0)
          .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category, "id"))
      : [];

  const arrangementsSample = Array.isArray(dc.arrangements_samples)
    ? (dc.arrangements_samples as Array<Record<string, unknown>>)
        .map((a) => ({
          code: stripRupiahFragment(a?.code),
          description: stripRupiahFragment(a?.description),
          category: stripRupiahFragment(a?.category),
        }))
        .filter((a) => a.description.length > 0)
        .sort((a, b) => a.code.localeCompare(b.code, "id") || a.description.localeCompare(b.description, "id"))
        .slice(0, 20)
    : [];

  const foBillingArticlesSample = Array.isArray(dc.fo_billing_articles)
    ? (dc.fo_billing_articles as Array<Record<string, unknown>>)
        .map((a) => stripRupiahFragment(a?.name))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "id"))
        .slice(0, 20)
    : [];

  const currencies = Array.isArray(dc.currencies)
    ? (dc.currencies as Array<Record<string, unknown>>)
        .map((c) => {
          const rawCode = String(c?.code ?? "").trim();
          const code = rawCode.toLowerCase().replace(/\.$/, "") === "rp" ? "IDR" : stripRupiahFragment(rawCode);
          const name = stripRupiahFragment(c?.name);
          return code && name && code.toUpperCase() !== name.toUpperCase() ? `${code} (${name})` : code || name;
        })
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "id"))
    : [];

  const totalSignals =
    hotelDepartments.length +
    marketSegments.length +
    bookingSources.length +
    rateCodesSample.length +
    Number(dc.arrangements_total ?? 0);
  if (totalSignals === 0) return null;

  return {
    syncedAt,
    hotelDepartments,
    marketSegmentsCount: marketSegments.length,
    marketSegments: marketSegments.slice(0, 20),
    segmentGroups: segmentGroups.slice(0, 12),
    bookingSources: bookingSources.slice(0, 15),
    rateCodesCount: rateCodesSample.length,
    rateCodesSample: rateCodesSample.slice(0, 12),
    arrangementsTotal: Number(dc.arrangements_total ?? arrangementsSample.length) || 0,
    arrangementsByCategory,
    arrangementsSample,
    foBillingArticlesTotal: Number(dc.fo_billing_articles_total ?? foBillingArticlesSample.length) || 0,
    foBillingArticlesSample,
    paymentMethods: arrStrings(dc.payment_methods, 12),
    foDivisionsCount: Array.isArray(dc.fo_divisions) ? dc.fo_divisions.length : 0,
    foDivisionsSample: arrStrings(dc.fo_divisions, 12),
    glMainGroupsTotal: Number(dc.gl_main_groups_total ?? 0) || 0,
    glMainGroupsSample: arrStrings(dc.gl_main_groups_samples, 12),
    nightAuditCatalogCount: Number(dc.night_audit_reports_total ?? 0) || 0,
    currencies,
  };
}

export async function resolvePropertyId(client: PrismaClient): Promise<string | null> {
  const fromEnv = (process.env.SHEETS_PROPERTY_ID ?? process.env.MARKETING_PROPERTY_ID ?? "").trim();
  if (fromEnv && /^[0-9a-f-]{36}$/i.test(fromEnv)) return fromEnv;
  try {
    const rows = await client.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM public.properties ORDER BY created_at ASC LIMIT 1
    `;
    return rows[0]?.id ?? null;
  } catch (error) {
    if (isMissingPgTable(error)) return null;
    throw error;
  }
}

/**
 * Memuat seluruh ringkasan domain VHP Cloud & Daily Inventory yang tersimpan di PostgreSQL
 * secara paralel dalam 1 gelombang kueri ringan (100% bebas nominal rupiah & bebas PII).
 */
export async function loadVhpDeepSummaryForGraph(
  client: PrismaClient,
  propertyIdOverride?: string | null,
): Promise<VhpDeepOperationalSummary | null> {
  const propertyId = propertyIdOverride?.trim() || (await resolvePropertyId(client));
  if (!propertyId) return null;

  const safeQuery = <T>(promise: Promise<T>, empty: T): Promise<T> =>
    promise.catch((error: unknown) => {
      if (isMissingPgTable(error)) return empty;
      throw error;
    });

  const [
    vhpStores,
    masterGroups,
    masterMeta,
    posDepts,
    recipeSummary,
    posAuditRows,
    posAuditBounds,
    posConsumptionRows,
    auditAlertsByCat,
    auditAlertsByStore,
    auditAlertsMeta,
    dailyMonths,
    dailyNegByStore,
    dailyMovCount,
    transferAgg,
    transferRoutes,
    latestDml,
    masterSnapshot,
    dailyArchiveMeta,
    latestArchiveOoo,
    glBsByFs,
    glVouchersByJtype,
    glMovementsCount,
    syncStates,
  ] = await Promise.all([
    safeQuery(
      client.$queryRaw<{ store_no: string; store_name: string; daily_store: string | null }[]>`
        SELECT store_no, store_name, daily_store
        FROM public.vhp_stores
        WHERE property_id = ${propertyId}::uuid
        ORDER BY store_no ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ main_group_name: string | null; cnt: number; active_cnt: number }[]>`
        SELECT coalesce(nullif(trim(main_group_name), ''), 'LAINNYA') AS main_group_name,
               count(*)::int AS cnt,
               count(*) FILTER (WHERE is_active)::int AS active_cnt
        FROM public.vhp_master_items
        WHERE property_id = ${propertyId}::uuid
        GROUP BY 1
        ORDER BY cnt DESC, 1 ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ subgroups_cnt: number }[]>`
        SELECT count(DISTINCT subgroup_no)::int AS subgroups_cnt
        FROM public.vhp_master_items
        WHERE property_id = ${propertyId}::uuid
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<
        { dept_no: number; dept_name: string | null; total: number; active: number; with_recipe: number }[]
      >`
        SELECT dept_no::int AS dept_no,
               coalesce(nullif(trim(dept_name), ''), 'Dept ' || dept_no::text) AS dept_name,
               count(*)::int AS total,
               count(*) FILTER (WHERE is_active)::int AS active,
               count(*) FILTER (WHERE recipe_no > 0)::int AS with_recipe
        FROM public.vhp_pos_articles
        WHERE property_id = ${propertyId}::uuid
        GROUP BY dept_no, 2
        ORDER BY dept_no ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<
        { total: number; zero_cost: number; max_depth: number; total_lines: number }[]
      >`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE has_zero_cost_ingredient)::int AS zero_cost,
               coalesce(max(max_nesting_depth), 0)::int AS max_depth,
               coalesce(sum(line_count), 0)::int AS total_lines
        FROM public.vhp_recipes
        WHERE property_id = ${propertyId}::uuid
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ outlet_name: string; cost_status: string; cnt: number; qty: string }[]>`
        SELECT outlet_name, cost_status, count(*)::int AS cnt, coalesce(sum(qty_sold), 0)::text AS qty
        FROM public.vhp_pos_daily_sales_audit
        WHERE property_id = ${propertyId}::uuid
        GROUP BY 1, 2
        ORDER BY outlet_name ASC, cost_status ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ min_d: string | null; max_d: string | null }[]>`
        SELECT min(sale_date)::text AS min_d, max(sale_date)::text AS max_d
        FROM public.vhp_pos_daily_sales_audit
        WHERE property_id = ${propertyId}::uuid
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ target_store: string | null; cnt: number }[]>`
        SELECT coalesce(nullif(trim(target_store), ''), 'lainnya') AS target_store, count(*)::int AS cnt
        FROM public.vhp_pos_daily_consumption
        WHERE property_id = ${propertyId}::uuid
        GROUP BY 1
        ORDER BY cnt DESC, 1 ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ category: string; cnt: number }[]>`
        SELECT category, count(*)::int AS cnt
        FROM public.vhp_inventory_audit_alerts
        WHERE property_id = ${propertyId}::uuid
        GROUP BY 1
        ORDER BY cnt DESC, 1 ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ store: string; cnt: number }[]>`
        SELECT store, count(*)::int AS cnt
        FROM public.vhp_inventory_audit_alerts
        WHERE property_id = ${propertyId}::uuid AND store IS NOT NULL
        GROUP BY 1
        ORDER BY cnt DESC, 1 ASC
        LIMIT 10
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ max_audit: string | null; max_period: string | null }[]>`
        SELECT max(audit_date)::text AS max_audit, max(period_month)::text AS max_period
        FROM public.vhp_inventory_audit_alerts
        WHERE property_id = ${propertyId}::uuid
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ store: string; period_month: string; item_count: number }[]>`
        SELECT DISTINCT ON (store)
          store, period_month::text AS period_month, coalesce(item_count, 0)::int AS item_count
        FROM public.sheet_hk_months
        WHERE property_id = ${propertyId}::uuid
        ORDER BY store ASC, period_month DESC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ store: string; neg_cnt: number }[]>`
        WITH latest_months AS (
          SELECT store, max(period_month) AS pm
          FROM public.sheet_hk_months
          WHERE property_id = ${propertyId}::uuid
          GROUP BY store
        )
        SELECT i.store, count(*)::int AS neg_cnt
        FROM public.sheet_hk_items i
        JOIN latest_months lm ON lm.store = i.store AND lm.pm = i.period_month
        WHERE i.property_id = ${propertyId}::uuid
          AND i.stock_akhir < 0
        GROUP BY i.store
        ORDER BY neg_cnt DESC, i.store ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ cnt: number }[]>`
        SELECT count(*)::int AS cnt
        FROM public.sheet_hk_movements
        WHERE property_id = ${propertyId}::uuid
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ source: string; cnt: number }[]>`
        SELECT coalesce(source, 'unknown') AS source, count(*)::int AS cnt
        FROM public.sheet_stock_transfers
        WHERE property_id = ${propertyId}::uuid AND status = 'posted'
        GROUP BY 1
        ORDER BY cnt DESC, 1 ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ from_store: string; to_store: string; cnt: number }[]>`
        SELECT from_store, to_store, count(*)::int AS cnt
        FROM public.sheet_stock_transfers
        WHERE property_id = ${propertyId}::uuid AND status = 'posted'
        GROUP BY 1, 2
        ORDER BY cnt DESC, 1 ASC, 2 ASC
        LIMIT 10
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ sheet_name: string; list_date: string; line_count: number }[]>`
        SELECT sheet_name, list_date::text AS list_date, coalesce(line_count, 0)::int AS line_count
        FROM public.sheet_dml_sheets
        WHERE property_id = ${propertyId}::uuid
        ORDER BY list_date DESC, updated_at DESC
        LIMIT 1
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<
        {
          business_date: string | null;
          accounting_close_date: string | null;
          hotel_info: Record<string, unknown> | null;
          gl_departments: unknown;
          gl_fstypes: unknown;
          suppliers: unknown;
          fixed_assets: unknown;
          open_bills: unknown;
          resplan_12m: unknown;
        }[]
      >`
        SELECT business_date::text AS business_date,
               accounting_close_date::text AS accounting_close_date,
               hotel_info, gl_departments, gl_fstypes, suppliers, fixed_assets, open_bills, resplan_12m
        FROM public.vhp_report_master_snapshot
        WHERE property_id = ${propertyId}::uuid
        LIMIT 1
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ days_cnt: number; latest_d: string | null }[]>`
        SELECT count(*)::int AS days_cnt, max(report_date)::text AS latest_d
        FROM public.vhp_report_daily_archive
        WHERE property_id = ${propertyId}::uuid
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ report_date: string; nitehist_count: number; out_of_order: unknown }[]>`
        SELECT report_date::text AS report_date,
               CASE
                 WHEN jsonb_typeof(nitehist_reports) = 'object'
                 THEN (SELECT count(*)::int FROM jsonb_object_keys(nitehist_reports))
                 ELSE 0
               END AS nitehist_count,
               out_of_order
        FROM public.vhp_report_daily_archive
        WHERE property_id = ${propertyId}::uuid
        ORDER BY report_date DESC
        LIMIT 1
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ fs_type: number; cnt: number }[]>`
        WITH fy_counts AS (
          SELECT fiscal_year, count(*)::int AS total_cnt
          FROM public.vhp_report_gl_bs_accounts
          WHERE property_id = ${propertyId}::uuid
          GROUP BY fiscal_year
        ),
        max_cnt AS (
          SELECT coalesce(max(total_cnt), 0) AS peak_cnt
          FROM fy_counts
        ),
        chosen_fy AS (
          SELECT max(fc.fiscal_year) AS fy
          FROM fy_counts fc
          CROSS JOIN max_cnt mc
          WHERE mc.peak_cnt > 0
            AND fc.total_cnt * 2 >= mc.peak_cnt
        )
        SELECT a.fs_type::int AS fs_type, count(*)::int AS cnt
        FROM public.vhp_report_gl_bs_accounts a
        JOIN chosen_fy cf ON cf.fy = a.fiscal_year
        WHERE a.property_id = ${propertyId}::uuid
        GROUP BY a.fs_type
        ORDER BY a.fs_type ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ jtype: number; cnt: number }[]>`
        SELECT jtype::int AS jtype, count(*)::int AS cnt
        FROM public.vhp_report_gl_vouchers
        WHERE property_id = ${propertyId}::uuid
        GROUP BY jtype
        ORDER BY cnt DESC, jtype ASC
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ cnt: number }[]>`
        SELECT count(*)::int AS cnt
        FROM public.vhp_report_gl_bs_movements
        WHERE property_id = ${propertyId}::uuid
      `,
      [],
    ),
    safeQuery(
      client.$queryRaw<{ stream: string; last_synced_at: Date | string; summary: Record<string, unknown> }[]>`
        SELECT stream, last_synced_at, summary
        FROM public.vhp_cloud_sync_state
        WHERE property_id = ${propertyId}::uuid
          AND stream IN ('finance', 'occupancy')
      `,
      [],
    ),
  ]);

  // 1. Master Inventory & Stores
  const totalMasterItems = masterGroups.reduce((s, g) => s + Number(g.cnt ?? 0), 0);
  const activeMasterItems = masterGroups.reduce((s, g) => s + Number(g.active_cnt ?? 0), 0);
  const masterCatalog: VhpDeepOperationalSummary["masterCatalog"] =
    totalMasterItems > 0 || vhpStores.length > 0
      ? {
          totalItems: totalMasterItems,
          activeItems: activeMasterItems,
          storesCount: vhpStores.length,
          mappedStoresCount: vhpStores.filter((s) => Boolean(s.daily_store)).length,
          subgroupsCount: Number(masterMeta[0]?.subgroups_cnt ?? 0),
          mainGroups: masterGroups.map((g) => ({
            name: String(g.main_group_name ?? "LAINNYA"),
            count: Number(g.cnt ?? 0),
          })),
          stores: vhpStores.map((s) => ({
            storeNo: s.store_no,
            storeName: s.store_name,
            dailyStore: s.daily_store,
          })),
        }
      : null;

  // 2. POS Articles & Recipes
  const totalArticles = posDepts.reduce((s, d) => s + Number(d.total ?? 0), 0);
  const activeArticles = posDepts.reduce((s, d) => s + Number(d.active ?? 0), 0);
  const articlesWithRecipe = posDepts.reduce((s, d) => s + Number(d.with_recipe ?? 0), 0);
  const recRow = recipeSummary[0];
  const totalRecipes = Number(recRow?.total ?? 0);
  const posRecipes: VhpDeepOperationalSummary["posRecipes"] =
    totalArticles > 0 || totalRecipes > 0
      ? {
          totalArticles,
          activeArticles,
          articlesWithRecipe,
          recipeCoveragePct: totalArticles > 0 ? round1((articlesWithRecipe / totalArticles) * 100) : null,
          totalRecipes,
          totalRecipeLines: Number(recRow?.total_lines ?? 0),
          zeroCostRecipes: Number(recRow?.zero_cost ?? 0),
          maxNestingDepth: Number(recRow?.max_depth ?? 0),
          departments: posDepts
            .filter((d) => Number(d.total ?? 0) > 0)
            .map((d) => ({
              deptNo: Number(d.dept_no),
              deptName: String(d.dept_name ?? `Dept ${d.dept_no}`),
              totalArticles: Number(d.total ?? 0),
              activeArticles: Number(d.active ?? 0),
              withRecipe: Number(d.with_recipe ?? 0),
            })),
        }
      : null;

  // 3. POS Daily Sales Audit & Consumption
  let costedRows = 0;
  let missingRecipeRows = 0;
  let zeroCostRecipeRows = 0;
  let openItemRows = 0;
  let discountRows = 0;
  let totalAuditRows = 0;
  const auditOutletMap = new Map<
    string,
    { outletName: string; outletKey: OutletKey | null; costedRows: number; missingRecipeRows: number; zeroCostRows: number; totalQtySold: number }
  >();
  for (const r of posAuditRows) {
    const cnt = Number(r.cnt ?? 0);
    const qty = Number(r.qty ?? 0) || 0;
    totalAuditRows += cnt;
    if (r.cost_status === "costed") costedRows += cnt;
    else if (r.cost_status === "missing_recipe") missingRecipeRows += cnt;
    else if (r.cost_status === "zero_cost_recipe") zeroCostRecipeRows += cnt;
    else if (r.cost_status === "open_item_no_recipe") openItemRows += cnt;
    else if (r.cost_status === "discount_or_voucher") discountRows += cnt;

    const cur = auditOutletMap.get(r.outlet_name) ?? {
      outletName: r.outlet_name,
      outletKey: mapOutletNameToKey(r.outlet_name),
      costedRows: 0,
      missingRecipeRows: 0,
      zeroCostRows: 0,
      totalQtySold: 0,
    };
    if (r.cost_status === "costed") cur.costedRows += cnt;
    if (r.cost_status === "missing_recipe") cur.missingRecipeRows += cnt;
    if (r.cost_status === "zero_cost_recipe") cur.zeroCostRows += cnt;
    cur.totalQtySold += qty;
    auditOutletMap.set(r.outlet_name, cur);
  }
  const dailyConsumptionLines = posConsumptionRows.reduce((s, r) => s + Number(r.cnt ?? 0), 0);
  const fnbRelevantAudit = costedRows + missingRecipeRows + zeroCostRecipeRows;
  const posAudit: VhpDeepOperationalSummary["posAudit"] =
    totalAuditRows > 0 || dailyConsumptionLines > 0
      ? {
          dateFrom: posAuditBounds[0]?.min_d?.slice(0, 10) ?? null,
          dateTo: posAuditBounds[0]?.max_d?.slice(0, 10) ?? null,
          totalRows: totalAuditRows,
          costedRows,
          missingRecipeRows,
          zeroCostRecipeRows,
          openItemRows,
          discountRows,
          costedCoveragePct: fnbRelevantAudit > 0 ? round1((costedRows / fnbRelevantAudit) * 100) : null,
          byOutlet: [...auditOutletMap.values()].sort(
            (a, b) => b.costedRows + b.missingRecipeRows - (a.costedRows + a.missingRecipeRows) || a.outletName.localeCompare(b.outletName, "id"),
          ),
          dailyConsumptionLines,
          consumptionStores: posConsumptionRows.slice(0, 8).map((r) => ({
            store: String(r.target_store ?? "lainnya"),
            lines: Number(r.cnt ?? 0),
          })),
        }
      : null;

  // 4. Inventory Audit Alerts
  const totalAlerts = auditAlertsByCat.reduce((s, r) => s + Number(r.cnt ?? 0), 0);
  const inventoryAudit: VhpDeepOperationalSummary["inventoryAudit"] =
    totalAlerts > 0
      ? {
          latestAuditDate: auditAlertsMeta[0]?.max_audit?.slice(0, 10) ?? null,
          periodMonth: auditAlertsMeta[0]?.max_period?.slice(0, 7) ?? null,
          totalAlerts,
          byCategory: auditAlertsByCat.map((r) => ({
            category: AUDIT_CATEGORY_LABELS[r.category] ?? r.category,
            count: Number(r.cnt ?? 0),
          })),
          topStores: auditAlertsByStore.map((r) => ({ store: r.store, count: Number(r.cnt ?? 0) })),
          obsoleteRecipeIngredientsCount: Number(
            auditAlertsByCat.find((r) => r.category === "obsolete_recipe_ingredient")?.cnt ?? 0,
          ),
          tempCodeCount: Number(auditAlertsByCat.find((r) => r.category === "unmatched_code")?.cnt ?? 0),
        }
      : null;

  // 5. Daily Inventory (ALL 19 active stores + transfers + DML, 0 rupiah)
  const negMap = new Map(dailyNegByStore.map((r) => [r.store, Number(r.neg_cnt ?? 0)]));
  const totalDailyItems = dailyMonths.reduce((s, r) => s + Number(r.item_count ?? 0), 0);
  const totalNegItems = dailyNegByStore.reduce((s, r) => s + Number(r.neg_cnt ?? 0), 0);
  const activeMonth = dailyMonths.reduce<string | null>(
    (best, r) => {
      const ym = r.period_month.slice(0, 7);
      return !best || ym > best ? ym : best;
    },
    null,
  );
  const transfersTotal = transferAgg.reduce((s, r) => s + Number(r.cnt ?? 0), 0);
  const vhpSyncTransfers = Number(transferAgg.find((r) => r.source === "vhp_sync")?.cnt ?? 0);
  const manualTransfers = Math.max(0, transfersTotal - vhpSyncTransfers);
  const dmlRow = latestDml[0];
  const dailyInventory: VhpDeepOperationalSummary["dailyInventory"] =
    dailyMonths.length > 0 || transfersTotal > 0 || Boolean(dmlRow)
      ? {
          activeMonth,
          totalStores: dailyMonths.length,
          totalItems: totalDailyItems,
          totalMovements: Number(dailyMovCount[0]?.cnt ?? 0),
          totalNegativeItems: totalNegItems,
          negativeStores: dailyNegByStore.slice(0, 8).map((r) => ({ store: r.store, count: Number(r.neg_cnt ?? 0) })),
          stores: dailyMonths.map((r) => ({
            store: r.store,
            itemCount: Number(r.item_count ?? 0),
            negativeCount: negMap.get(r.store) ?? 0,
          })),
          transfersTotal,
          vhpSyncTransfers,
          manualTransfers,
          topTransferRoutes: transferRoutes.map((r) => ({
            fromStore: r.from_store,
            toStore: r.to_store,
            count: Number(r.cnt ?? 0),
          })),
          latestDmlDate: dmlRow?.list_date?.slice(0, 10) ?? null,
          latestDmlSheetName: dmlRow?.sheet_name ?? null,
          latestDmlLineCount: Number(dmlRow?.line_count ?? 0),
        }
      : null;

  // 6. GL / Balance Sheet / Night Audit Archive / Suppliers / Fixed Assets / Open Bills (0 rupiah, 0 PII)
  const ms = masterSnapshot[0] ?? null;
  const daMeta = dailyArchiveMeta[0] ?? null;
  const daLatest = latestArchiveOoo[0] ?? null;
  const finRow = syncStates.find((s) => s.stream === "finance");
  const occRow = syncStates.find((s) => s.stream === "occupancy");
  const finSummary = finRow?.summary && typeof finRow.summary === "object" ? finRow.summary : null;
  const occSummary = occRow?.summary && typeof occRow.summary === "object" ? occRow.summary : null;

  const glFsLabelMap = new Map<number, string>();
  if (Array.isArray(ms?.gl_fstypes)) {
    for (const item of ms.gl_fstypes as Array<Record<string, unknown>>) {
      const nr = Number(item?.nr ?? 0);
      const label = String(item?.bezeich ?? "").trim();
      if (nr > 0 && label) glFsLabelMap.set(nr, label);
    }
  }
  const glDepartmentNames = Array.isArray(ms?.gl_departments)
    ? (ms.gl_departments as Array<Record<string, unknown>>)
        .map((d) => String(d?.bezeich ?? "").trim())
        .filter((name) => name.length > 0 && name.toUpperCase() !== "NONE")
        .sort((a, b) => a.localeCompare(b, "id"))
    : [];

  // Pemasok: agregasi kota saja (0 nama pribadi / telepon / alamat pribadi)
  const supplierCityMap = new Map<string, number>();
  const suppliersCount = Array.isArray(ms?.suppliers) ? ms.suppliers.length : 0;
  if (Array.isArray(ms?.suppliers)) {
    for (const sup of ms.suppliers as Array<Record<string, unknown>>) {
      const city = String(sup?.wohnort ?? "").trim().toUpperCase();
      if (city && city.length >= 2 && city !== "-") {
        supplierCityMap.set(city, (supplierCityMap.get(city) ?? 0) + 1);
      }
    }
  }
  const topSupplierCities = [...supplierCityMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
    .slice(0, 6)
    .map(([city, count]) => ({ city, count }));

  const coaAccountsTotal = glBsByFs.reduce((s, r) => s + Number(r.cnt ?? 0), 0);
  const glVouchersTotal = glVouchersByJtype.reduce((s, r) => s + Number(r.cnt ?? 0), 0);
  const glMovementsTotal = Number(glMovementsCount[0]?.cnt ?? 0);
  const daysArchived = Number(daMeta?.days_cnt ?? 0);
  const hotelInfo = ms?.hotel_info && typeof ms.hotel_info === "object" ? ms.hotel_info : null;

  const glAndArchive: VhpDeepOperationalSummary["glAndArchive"] =
    coaAccountsTotal > 0 || daysArchived > 0 || Boolean(ms) || Boolean(finSummary)
      ? {
          businessDate: ms?.business_date?.slice(0, 10) ?? null,
          accountingCloseDate: ms?.accounting_close_date?.slice(0, 10) ?? null,
          hotelName: typeof hotelInfo?.["htl-name"] === "string" ? hotelInfo["htl-name"].trim() : null,
          hotelCity: typeof hotelInfo?.["htl-city"] === "string" ? hotelInfo["htl-city"].trim() : null,
          daysArchived,
          latestArchiveDate: daMeta?.latest_d?.slice(0, 10) ?? null,
          nightAuditReportTypesCount: Number(daLatest?.nitehist_count ?? 0),
          coaAccountsTotal,
          coaByFsType: glBsByFs.map((r) => ({
            fsType: Number(r.fs_type),
            label: FS_TYPE_LABELS[Number(r.fs_type)] ?? glFsLabelMap.get(Number(r.fs_type)) ?? `FS ${r.fs_type}`,
            count: Number(r.cnt ?? 0),
          })),
          glDepartmentsCount: glDepartmentNames.length,
          glDepartmentNames: glDepartmentNames.slice(0, 25),
          glVouchersTotal,
          glVouchersByJtype: glVouchersByJtype.map((r) => ({
            jtype: Number(r.jtype),
            label: GL_JTYPE_LABELS[Number(r.jtype)] ?? `Jurnal ${r.jtype}`,
            count: Number(r.cnt ?? 0),
          })),
          glMovementsTotal,
          suppliersCount,
          topSupplierCities,
          fixedAssetAdditionsCount: Array.isArray(ms?.fixed_assets) ? ms.fixed_assets.length : 0,
          openBillsCount: Array.isArray(ms?.open_bills) ? ms.open_bills.length : 0,
          financeGlMainGroupsCount:
            typeof finSummary?.gl_main_groups_count === "number" ? Number(finSummary.gl_main_groups_count) : null,
          financeArGroupLines:
            typeof finSummary?.ar_group_balance_lines === "number" ? Number(finSummary.ar_group_balance_lines) : null,
          financeArTransferredLines:
            typeof finSummary?.ar_transferred_journal_lines === "number"
              ? Number(finSummary.ar_transferred_journal_lines)
              : null,
          financeArReportDate:
            typeof finSummary?.ar_report_date === "string" ? finSummary.ar_report_date.slice(0, 10) : null,
        }
      : null;

  // 7. Out-of-Order Rooms
  const outOfOrder = summarizeOutOfOrderRooms(daLatest?.out_of_order, daLatest?.report_date?.slice(0, 10) ?? null);

  // 8. Forward Reservation Plan 12m
  const categoriesByZikat = new Map<number, { code: string; description: string }>();
  if (Array.isArray(occSummary?.categories)) {
    for (const c of occSummary.categories as Array<Record<string, unknown>>) {
      const z = Math.trunc(Number(c?.zikatnr ?? 0));
      if (z > 0) {
        categoriesByZikat.set(z, {
          code: String(c?.code ?? "").trim(),
          description: String(c?.description ?? "").trim(),
        });
      }
    }
  }
  const forwardReservationPlan = summarizeForwardResplan(
    ms?.resplan_12m,
    ms?.business_date?.slice(0, 10) ?? daMeta?.latest_d?.slice(0, 10) ?? null,
    categoriesByZikat,
  );

  // 9. VHP Cloud Full Domain Catalog (from finance stream)
  const domainCatalog = parseDomainCatalogFromFinanceSummary(
    finSummary,
    finRow ? toIsoTimestamp(finRow.last_synced_at) : null,
  );

  if (
    !masterCatalog &&
    !posRecipes &&
    !posAudit &&
    !inventoryAudit &&
    !dailyInventory &&
    !glAndArchive &&
    !outOfOrder &&
    !forwardReservationPlan &&
    !domainCatalog
  ) {
    return null;
  }

  return {
    masterCatalog,
    posRecipes,
    posAudit,
    inventoryAudit,
    dailyInventory,
    glAndArchive,
    outOfOrder,
    forwardReservationPlan,
    domainCatalog,
  };
}

/**
 * Memuat ringkasan demografi tamu menginap Kamar & Resort (VHP Cloud baca-saja) dari `CompetitorFact`
 * dalam jendela periode aktif atau seluruh data tersedia (100% bebas PII & nominal rupiah).
 */
export async function loadGuestDemographicsForGraph(
  client: PrismaClient,
  fromDay?: string | null,
  toDay?: string | null,
): Promise<VhpGuestDemographicsGraphSummary | null> {
  try {
    const rows = await client.competitorFact.findMany({
      where: {
        section: VHP_DEMOGRAPHICS_SECTION,
        key: { startsWith: VHP_DEMOGRAPHICS_KEY_PREFIX },
      },
      select: { value: true },
      orderBy: { key: "asc" },
    });
    const docs: VhpResortDemographicsMonthDoc[] = [];
    for (const row of rows) {
      const val = row.value as Partial<VhpResortDemographicsMonthDoc> | null;
      if (!val || val.kind !== VHP_DEMOGRAPHICS_KIND || !val.days || typeof val.days !== "object") continue;
      docs.push(val as VhpResortDemographicsMonthDoc);
    }
    if (docs.length === 0) return null;

    const allDays = docs.flatMap((d) => Object.keys(d.days)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    if (allDays.length === 0) return null;
    const minDay = allDays[0];
    const maxDay = allDays[allDays.length - 1];

    const requestedFrom = fromDay && /^\d{4}-\d{2}-\d{2}$/.test(fromDay) ? fromDay : minDay;
    const requestedTo = toDay && /^\d{4}-\d{2}-\d{2}$/.test(toDay) ? toDay : maxDay;
    let agg = aggregateVhpResortDemographics(docs, requestedFrom, requestedTo);
    // Jika rentang pendek belum punya data, jatuh ke seluruh cakupan demografi tersimpan (data asli, tanpa karangan).
    if (!agg.hasData) {
      agg = aggregateVhpResortDemographics(docs, minDay, maxDay);
    }
    if (!agg.hasData) return null;

    return {
      coveredFrom: agg.coveredDateFrom,
      coveredTo: agg.coveredDateTo,
      daysWithData: agg.daysWithData,
      totalGuests: agg.totalGuests,
      totalRoomStays: agg.totalRoomStays,
      femalePct: agg.genders.femalePct,
      malePct: agg.genders.malePct,
      domesticPct: agg.domesticPct,
      internationalPct: agg.internationalPct,
      topAges: agg.ages.slice(0, 4).map((a) => ({ label: a.label, pct: a.pct })),
      topCities: agg.cities.slice(0, 6).map((c) => ({ label: c.label, pct: c.pct })),
      topProvinces: agg.provinces.slice(0, 5).map((p) => ({ label: p.label, pct: p.pct })),
      topNationalities: agg.nationalities.slice(0, 4).map((n) => ({ label: n.label, pct: n.pct })),
      syncedAt: agg.lastSyncedAt,
    };
  } catch (error) {
    if (isMissingPgTable(error)) return null;
    throw error;
  }
}

/** Memuat ringkasan demografi ekspor TikTok Studio dari `CompetitorFact` (bebas PII & rupiah). */
export async function loadTikTokStudioForGraph(
  client: PrismaClient,
): Promise<TikTokStudioGraphSummary | null> {
  try {
    const rows = await client.competitorFact.findMany({
      where: {
        section: "segmen",
        key: { startsWith: TIKTOK_STUDIO_KEY_PREFIX },
      },
      select: { value: true, observedAt: true },
      orderBy: { key: "asc" },
    });
    const accounts: TikTokStudioGraphSummary["accounts"] = [];
    for (const row of rows) {
      const v = row.value as Partial<TikTokStudioExportData> | null;
      if (!v || v.kind !== "tiktok_studio_export" || typeof v.handle !== "string") continue;
      const demo = v.demographics;
      const topCities = (demo?.cities ?? []).slice(0, 4).map((c) => `${c.label} ${c.pct}%`);
      const netFollowers =
        typeof v.overview?.netFollowers === "number"
          ? v.overview.netFollowers
          : typeof v.overview?.newFollowers === "number"
            ? v.overview.newFollowers
            : null;
      accounts.push({
        handle: v.handle.replace(/^@/, "").toLowerCase(),
        outletKey: String(v.outletKey ?? "resort"),
        followers: netFollowers,
        videoViews: typeof v.overview?.videoViews === "number" ? v.overview.videoViews : null,
        profileViews: typeof v.overview?.profileViews === "number" ? v.overview.profileViews : null,
        topCities,
        femalePct: demo?.genders.femalePct ?? null,
        malePct: demo?.genders.malePct ?? null,
        observedAt: row.observedAt.toISOString(),
      });
    }
    if (accounts.length === 0) return null;
    accounts.sort((a, b) => a.handle.localeCompare(b.handle, "id"));
    return { accountsCount: accounts.length, accounts };
  } catch (error) {
    if (isMissingPgTable(error)) return null;
    throw error;
  }
}

const ENG_DEPT_LABEL_BY_ID: ReadonlyMap<string, string> = new Map(DEPARTMENTS.map((d) => [d.id, d.label]));

/** Memuat ringkasan Work Order & Material Request Engineering (bebas nominal rupiah). */
export async function loadEngineeringSummaryForGraph(
  client: PrismaClient,
  todayIso: string,
  propertyIdOverride?: string | null,
): Promise<EngineeringGraphSummary | null> {
  const propertyId = propertyIdOverride?.trim() || (await resolvePropertyId(client));
  if (!propertyId) return null;
  try {
    const [jobAgg, deptRows, mrAgg] = await Promise.all([
      client.$queryRaw<
        {
          total: number;
          open_cnt: number;
          overdue_cnt: number;
          urgent_cnt: number;
          done_cnt: number;
          latest_date: string | null;
        }[]
      >`
        SELECT
          count(*)::int AS total,
          count(*) FILTER (WHERE status <> 'selesai')::int AS open_cnt,
          count(*) FILTER (WHERE status <> 'selesai' AND due_date IS NOT NULL AND due_date < ${todayIso}::date)::int AS overdue_cnt,
          count(*) FILTER (WHERE status <> 'selesai' AND lower(coalesce(classification, '')) = 'urgent')::int AS urgent_cnt,
          count(*) FILTER (WHERE status = 'selesai')::int AS done_cnt,
          max(job_date)::text AS latest_date
        FROM public.eng_jobs
        WHERE property_id = ${propertyId}::uuid
      `,
      client.$queryRaw<{ department: string; cnt: number }[]>`
        SELECT
          coalesce(
            nullif(trim(CASE WHEN department = 'OTHER' THEN department_other ELSE department END), ''),
            'Umum'
          ) AS department,
          count(*)::int AS cnt
        FROM public.eng_jobs
        WHERE property_id = ${propertyId}::uuid
        GROUP BY 1
        ORDER BY cnt DESC, 1 ASC
        LIMIT 6
      `,
      client.$queryRaw<{ total: number; pending: number }[]>`
        SELECT
          count(*)::int AS total,
          count(*) FILTER (WHERE status <> 'barang_datang')::int AS pending
        FROM public.eng_material_requests
        WHERE property_id = ${propertyId}::uuid
      `,
    ]);
    const j = jobAgg[0];
    const m = mrAgg[0];
    const totalJobs = Number(j?.total ?? 0);
    const totalMrs = Number(m?.total ?? 0);
    if (totalJobs === 0 && totalMrs === 0) return null;
    return {
      totalJobs,
      openJobs: Number(j?.open_cnt ?? 0),
      overdueJobs: Number(j?.overdue_cnt ?? 0),
      urgentJobs: Number(j?.urgent_cnt ?? 0),
      completedJobs: Number(j?.done_cnt ?? 0),
      topDepartments: deptRows.map((d) => {
        const rawDept = String(d.department ?? "").trim();
        const mapped = ENG_DEPT_LABEL_BY_ID.get(rawDept) ?? stripRupiahFragment(rawDept);
        return { department: mapped || "Umum", count: Number(d.cnt ?? 0) };
      }),
      totalMaterialRequests: totalMrs,
      pendingMaterialRequests: Number(m?.pending ?? 0),
      latestJobDate: j?.latest_date?.slice(0, 10) ?? null,
    };
  } catch (error) {
    if (isMissingPgTable(error)) return null;
    throw error;
  }
}

/** Mengonversi artefak prediksi revenue menjadi ringkasan non-rupiah murni (akurasi WAPE %, arah %, pendorong). */
export function summarizeForecastArtifactNonRupiah(
  artifact: TrainedForecastArtifact | null,
): ForecastGraphSummary | null {
  if (!artifact?.payload) return null;
  const p = artifact.payload;

  const computeDirectionPct = (series: Record<string, { predicted: number; isFuture: boolean }> | undefined): number | null => {
    if (!series) return null;
    const entries = Object.entries(series).sort(([a], [b]) => a.localeCompare(b));
    const hist = entries.filter(([, pt]) => !pt.isFuture).slice(-14);
    const fut = entries.filter(([, pt]) => pt.isFuture).slice(0, 14);
    if (hist.length === 0 || fut.length === 0) return null;
    const histAvg = hist.reduce((s, [, pt]) => s + pt.predicted, 0) / hist.length;
    const futAvg = fut.reduce((s, [, pt]) => s + pt.predicted, 0) / fut.length;
    if (!(histAvg > 0)) return null;
    return round1(((futAvg - histAvg) / histAvg) * 100);
  };

  const collectDrivers = (series: Record<string, { isFuture: boolean; drivers?: string[] }> | undefined): string[] => {
    if (!series) return [];
    const freq = new Map<string, number>();
    for (const pt of Object.values(series)) {
      if (!pt.isFuture) continue;
      for (const d of pt.drivers ?? []) {
        const clean = d.trim();
        if (!clean || clean === "pola hari kerja" || clean === "pola historis") continue;
        freq.set(clean, (freq.get(clean) ?? 0) + 1);
      }
    }
    return [...freq.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
      .slice(0, 5)
      .map(([d]) => d);
  };

  const outlets = Object.entries(p.outletMeta ?? {})
    .map(([outletName, meta]) => ({
      outletKey: mapOutletNameToKey(outletName),
      outletName,
      winnerModel: meta.winnerModel,
      wapePct: round1(meta.wapePct),
      directionPct: computeDirectionPct(p.outletsByDay?.[outletName]),
      topDrivers: collectDrivers(p.outletsByDay?.[outletName]).slice(0, 3),
    }))
    .sort((a, b) => a.outletName.localeCompare(b.outletName, "id"));

  return {
    dataUntil: p.dataUntil,
    forecastFrom: p.forecastFrom,
    forecastTo: p.forecastTo,
    horizonDays: p.horizonDays,
    trainedAt: p.trainedAt,
    winnerModel: p.winnerModel,
    overallWapePct: round1(p.overallWapePct),
    totalDirectionPct: computeDirectionPct(p.totalByDay),
    topFutureDrivers: collectDrivers(p.totalByDay),
    outlets,
  };
}

/** Membaca artefak prediksi revenue yang sudah tersimpan secara baca-saja tanpa pernah memicu pelatihan di permintaan KG. */
export async function loadForecastSummaryForGraph(
  client: PrismaClient,
): Promise<ForecastGraphSummary | null> {
  const propertyId = await resolvePropertyId(client);
  if (!propertyId) return null;
  try {
    const artifact = await readPersistedForecastArtifact(propertyId);
    return summarizeForecastArtifactNonRupiah(artifact);
  } catch {
    // ZERO-FALLBACK: jika penyimpanan artefak tidak tersedia pada lingkungan uji lokal terisolasi, kembalikan null jujur.
    return null;
  }
}
