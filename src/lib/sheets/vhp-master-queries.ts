import "server-only";
import { cache } from "react";
import { withPropertySupabaseCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import type { WebStockStore } from "./hk-web-input";
import type { PosAuditCostStatus, PosMenuConsumptionPart } from "@/lib/vhp-cloud/recipe-cogs";

export interface VhpMasterItemRow {
  item_code: string;
  item_name: string;
  main_group_no: number;
  main_group_name: string | null;
  subgroup_no: number;
  subgroup_name: string | null;
  unit: string | null;
  delivery_unit: string | null;
  content: number;
  delivery_factor: number | null;
  vk_preis: number;
  ek_aktuell: number;
  ek_letzter: number;
  min_stock: number | null;
  vhp_synced_at: string | null;
}

export interface VhpMasterSearchResult {
  schemaReady: boolean;
  items: VhpMasterItemRow[];
  total: number;
}

export interface VhpMasterGroupsResult {
  schemaReady: boolean;
  mainGroups: Array<{ group_no: number; group_name: string; count: number }>;
  subgroups: Array<{ main_group_no: number; subgroup_no: number; subgroup_name: string; count: number }>;
}

export interface VhpPosDailyAuditRow {
  sale_date: string;
  dept_no: number;
  outlet_name: string;
  art_no: number;
  item_name: string;
  subgroup_no: number | null;
  subgroup_name: string | null;
  qty_sold: number;
  qty_cancelled: number;
  sales_amount: number;
  is_complimentary_or_zero: boolean;
  is_package_header: boolean;
  is_open_item: boolean;
  recipe_no_snapshot: number;
  unit_cost_snapshot: number | null;
  total_cogs: number | null;
  cost_status: PosAuditCostStatus;
  target_store: WebStockStore | null;
}

export interface VhpPosDailyAuditResult {
  schemaReady: boolean;
  rows: VhpPosDailyAuditRow[];
  totals: {
    totalSales: number;
    totalCogs: number;
    costedCount: number;
    missingRecipeCount: number;
    packageHeaderCount: number;
    openItemCount: number;
  };
}

export interface VhpPosDailyConsumptionRow {
  id: string;
  sale_date: string;
  period_month: string;
  dept_no: number;
  outlet_name: string;
  target_store: WebStockStore;
  item_code: string;
  item_name: string;
  unit: string | null;
  content_snapshot: number;
  qty_consumed: number;
  unit_cost_snapshot: number;
  total_cogs: number;
  menu_breakdown: PosMenuConsumptionPart[];
  posted_movement_id: string | null;
  posted_status: "preview" | "posted" | "skipped_store_unmapped" | "skipped_month_readonly";
}

export interface VhpPosDailyConsumptionResult {
  schemaReady: boolean;
  rows: VhpPosDailyConsumptionRow[];
}

function isMissingRelationError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "42P01" || err.code === "PGRST205") return true;
  return /does not exist|could not find the table/i.test(err.message ?? "");
}

function isMissingColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "42703" || err.code === "PGRST204") return true;
  return /column .* does not exist|could not find the ['"]?\w+['"]? column/i.test(err.message ?? "");
}

const POSTGREST_PAGE = 1000;
const MAX_PAGED_EXTRA_PAGES = 19; // maks 20.000 baris per kueri agar aman bagi anggaran RAM

async function fetchPagedMaybeMissing<T>(
  what: string,
  pageFn: (
    from: number,
    to: number,
  ) => PromiseLike<{
    data: unknown[] | null;
    count: number | null;
    error: { code?: string; message?: string } | null;
  }>,
  maxExtraPages = MAX_PAGED_EXTRA_PAGES,
  options?: { treatMissingColumnAsNotReady?: boolean },
): Promise<{ schemaReady: true; rows: T[] } | { schemaReady: false; rows: [] }> {
  const first = await pageFn(0, POSTGREST_PAGE - 1);
  if (first.error) {
    if (isMissingRelationError(first.error) || (options?.treatMissingColumnAsNotReady && isMissingColumnError(first.error))) {
      return { schemaReady: false, rows: [] };
    }
    throw new Error(`${what} gagal dibaca: ${first.error.message ?? "kesalahan tidak diketahui"}`);
  }
  const all = [...((first.data ?? []) as T[])];
  const total = first.count ?? all.length;
  if (all.length === POSTGREST_PAGE && total > POSTGREST_PAGE) {
    const extraPages = Math.min(Math.ceil(total / POSTGREST_PAGE) - 1, maxExtraPages);
    const rest = await Promise.all(
      Array.from({ length: extraPages }, (_, i) =>
        pageFn((i + 1) * POSTGREST_PAGE, (i + 2) * POSTGREST_PAGE - 1),
      ),
    );
    for (const r of rest) {
      if (r.error) {
        throw new Error(`${what} gagal dibaca: ${r.error.message ?? "kesalahan tidak diketahui"}`);
      }
      all.push(...((r.data ?? []) as T[]));
    }
  }
  return { schemaReady: true, rows: all };
}

function sanitizePostgrestIlike(raw: string): string {
  return raw.trim().replace(/[%_,()\\"']/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Mencari daftar Master Barang VHP (`vhp_master_items`) dengan filter kata kunci, grup utama,
 * subgrup, serta paginasi deterministik. Ter-cache native Next.js (`CACHE_TAGS.sheets`).
 */
export const searchVhpMasterItems = cache(
  async (
    propertyId: string,
    params: {
      query?: string;
      mainGroupNo?: number | null;
      subgroupNo?: number | null;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<VhpMasterSearchResult> => {
    const cleanQuery = sanitizePostgrestIlike(params.query ?? "");
    const mainGroupNo =
      params.mainGroupNo !== null && params.mainGroupNo !== undefined && Number.isInteger(params.mainGroupNo)
        ? params.mainGroupNo
        : null;
    const subgroupNo =
      params.subgroupNo !== null && params.subgroupNo !== undefined && Number.isInteger(params.subgroupNo)
        ? params.subgroupNo
        : null;
    const limit = Math.min(Math.max(Math.trunc(params.limit ?? 50), 1), 200);
    const offset = Math.max(Math.trunc(params.offset ?? 0), 0);

    return withPropertySupabaseCache({
      propertyId,
      keyParts: [
        "vhp-master-items",
        cleanQuery.toLowerCase(),
        String(mainGroupNo ?? ""),
        String(subgroupNo ?? ""),
        String(limit),
        String(offset),
      ],
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        let q = supabase
          .from("vhp_master_items")
          .select(
            "item_code, item_name, main_group_no, main_group_name, subgroup_no, subgroup_name, unit, delivery_unit, content, delivery_factor, vk_preis, ek_aktuell, ek_letzter, min_stock, vhp_synced_at",
            { count: "exact" },
          )
          .eq("property_id", propertyId)
          .eq("is_active", true);

        if (mainGroupNo !== null) {
          q = q.eq("main_group_no", mainGroupNo);
        }
        if (subgroupNo !== null) {
          q = q.eq("subgroup_no", subgroupNo);
        }
        if (cleanQuery) {
          const pattern = `%${cleanQuery}%`;
          q = q.or(`item_code.ilike.${pattern},item_name.ilike.${pattern}`);
        }

        const { data, count, error } = await q
          .order("item_code", { ascending: true })
          .range(offset, offset + limit - 1);

        if (error) {
          if (isMissingRelationError(error)) {
            return { schemaReady: false, items: [], total: 0 };
          }
          throw new Error(`Master Barang VHP gagal dibaca: ${error.message}`);
        }

        const items = (data ?? []).map((row) => ({
          item_code: String(row.item_code),
          item_name: String(row.item_name),
          main_group_no: Number(row.main_group_no ?? 0),
          main_group_name: row.main_group_name ? String(row.main_group_name) : null,
          subgroup_no: Number(row.subgroup_no ?? 0),
          subgroup_name: row.subgroup_name ? String(row.subgroup_name) : null,
          unit: row.unit ? String(row.unit) : null,
          delivery_unit: row.delivery_unit ? String(row.delivery_unit) : null,
          content: Number(row.content ?? 1) || 1,
          delivery_factor: row.delivery_factor !== null && row.delivery_factor !== undefined ? Number(row.delivery_factor) : null,
          vk_preis: Number(row.vk_preis ?? 0),
          ek_aktuell: Number(row.ek_aktuell ?? 0),
          ek_letzter: Number(row.ek_letzter ?? 0),
          min_stock: row.min_stock !== null && row.min_stock !== undefined ? Number(row.min_stock) : null,
          vhp_synced_at: row.vhp_synced_at ? String(row.vhp_synced_at) : null,
        }));

        return {
          schemaReady: true,
          items,
          total: count ?? items.length,
        };
      },
    });
  },
);

/** Membaca ringkasan grup utama & subgrup Master Barang VHP untuk dropdown penyaring. */
export const getVhpMasterGroups = cache(async (propertyId: string): Promise<VhpMasterGroupsResult> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["vhp-master-groups"],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const PAGE = 1000;
      const first = await supabase
        .from("vhp_master_items")
        .select("main_group_no, main_group_name, subgroup_no, subgroup_name", { count: "exact" })
        .eq("property_id", propertyId)
        .eq("is_active", true)
        .order("item_code", { ascending: true })
        .range(0, PAGE - 1);

      if (first.error) {
        if (isMissingRelationError(first.error)) {
          return { schemaReady: false, mainGroups: [], subgroups: [] };
        }
        throw new Error(`Daftar grup Master Barang gagal dibaca: ${first.error.message}`);
      }

      const all = [...(first.data ?? [])];
      const total = first.count ?? all.length;
      if (all.length === PAGE && total > PAGE) {
        const rest = await Promise.all(
          Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) =>
            supabase
              .from("vhp_master_items")
              .select("main_group_no, main_group_name, subgroup_no, subgroup_name")
              .eq("property_id", propertyId)
              .eq("is_active", true)
              .order("item_code", { ascending: true })
              .range((i + 1) * PAGE, (i + 2) * PAGE - 1),
          ),
        );
        for (const r of rest) {
          if (r.error) throw new Error(`Daftar grup Master Barang gagal dibaca: ${r.error.message}`);
          all.push(...(r.data ?? []));
        }
      }

      const mainMap = new Map<number, { group_no: number; group_name: string; count: number }>();
      const subMap = new Map<string, { main_group_no: number; subgroup_no: number; subgroup_name: string; count: number }>();

      for (const row of all) {
        const mg = Number(row.main_group_no ?? 0);
        const mgName = String(row.main_group_name || `Grup ${mg}`).trim();
        const prevMg = mainMap.get(mg);
        if (prevMg) {
          prevMg.count += 1;
        } else {
          mainMap.set(mg, { group_no: mg, group_name: mgName, count: 1 });
        }

        const sg = Number(row.subgroup_no ?? 0);
        if (sg > 0) {
          const sk = `${mg}:${sg}`;
          const sgName = String(row.subgroup_name || `Subgrup ${sg}`).trim();
          const prevSg = subMap.get(sk);
          if (prevSg) {
            prevSg.count += 1;
          } else {
            subMap.set(sk, { main_group_no: mg, subgroup_no: sg, subgroup_name: sgName, count: 1 });
          }
        }
      }

      return {
        schemaReady: true,
        mainGroups: [...mainMap.values()].sort((a, b) => a.group_no - b.group_no),
        subgroups: [...subMap.values()].sort(
          (a, b) => a.main_group_no - b.main_group_no || a.subgroup_no - b.subgroup_no,
        ),
      };
    },
  }),
);

/**
 * Membaca audit harian penjualan POS + COGS + status resep (`vhp_pos_daily_sales_audit`).
 * WAJIB hanya dipanggil sesudah guard RBAC non-data-sheets-only (bukan `devita`, bukan endpoint publik/PDF).
 */
export const getVhpPosDailyAuditSummary = cache(
  async (
    propertyId: string,
    params: { dateFrom: string; dateTo: string; deptNo?: number | null },
  ): Promise<VhpPosDailyAuditResult> => {
    const deptFilter =
      params.deptNo !== null && params.deptNo !== undefined && Number.isInteger(params.deptNo)
        ? params.deptNo
        : null;

    return withPropertySupabaseCache({
      propertyId,
      keyParts: ["vhp-pos-daily-audit", params.dateFrom, params.dateTo, String(deptFilter ?? "")],
      tags: [CACHE_TAGS.sheets(propertyId), CACHE_TAGS.vhpSales(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const paged = await fetchPagedMaybeMissing<Record<string, unknown>>(
          "Audit POS & COGS harian",
          (from, to) => {
            let q = supabase
              .from("vhp_pos_daily_sales_audit")
              .select(
                "sale_date, dept_no, outlet_name, art_no, item_name, subgroup_no, subgroup_name, qty_sold, qty_cancelled, sales_amount, is_complimentary_or_zero, is_package_header, is_open_item, recipe_no_snapshot, unit_cost_snapshot, total_cogs, cost_status, target_store",
                { count: "exact" },
              )
              .eq("property_id", propertyId)
              .gte("sale_date", params.dateFrom)
              .lte("sale_date", params.dateTo);

            if (deptFilter !== null) {
              q = q.eq("dept_no", deptFilter);
            }

            return q
              .order("sale_date", { ascending: false })
              .order("dept_no", { ascending: true })
              .order("art_no", { ascending: true })
              .range(from, to);
          },
        );

        if (!paged.schemaReady) {
          return {
            schemaReady: false,
            rows: [],
            totals: {
              totalSales: 0,
              totalCogs: 0,
              costedCount: 0,
              missingRecipeCount: 0,
              packageHeaderCount: 0,
              openItemCount: 0,
            },
          };
        }

        const data = paged.rows;

        let totalSales = 0;
        let totalCogs = 0;
        let costedCount = 0;
        let missingRecipeCount = 0;
        let packageHeaderCount = 0;
        let openItemCount = 0;

        const rows: VhpPosDailyAuditRow[] = (data ?? []).map((r) => {
          const sales = Number(r.sales_amount ?? 0);
          const cogs = r.total_cogs !== null && r.total_cogs !== undefined ? Number(r.total_cogs) : null;
          const status = String(r.cost_status) as PosAuditCostStatus;
          totalSales += sales;
          if (cogs !== null) totalCogs += cogs;
          if (status === "costed" || status === "zero_cost_recipe") costedCount += 1;
          else if (status === "missing_recipe") missingRecipeCount += 1;
          else if (status === "package_header_excluded") packageHeaderCount += 1;
          else if (status === "open_item_no_recipe") openItemCount += 1;

          return {
            sale_date: String(r.sale_date).slice(0, 10),
            dept_no: Number(r.dept_no),
            outlet_name: String(r.outlet_name),
            art_no: Number(r.art_no),
            item_name: String(r.item_name),
            subgroup_no: r.subgroup_no !== null && r.subgroup_no !== undefined ? Number(r.subgroup_no) : null,
            subgroup_name: r.subgroup_name ? String(r.subgroup_name) : null,
            qty_sold: Number(r.qty_sold ?? 0),
            qty_cancelled: Number(r.qty_cancelled ?? 0),
            sales_amount: sales,
            is_complimentary_or_zero: Boolean(r.is_complimentary_or_zero),
            is_package_header: Boolean(r.is_package_header),
            is_open_item: Boolean(r.is_open_item),
            recipe_no_snapshot: Number(r.recipe_no_snapshot ?? 0),
            unit_cost_snapshot:
              r.unit_cost_snapshot !== null && r.unit_cost_snapshot !== undefined ? Number(r.unit_cost_snapshot) : null,
            total_cogs: cogs,
            cost_status: status,
            target_store: r.target_store ? (String(r.target_store) as WebStockStore) : null,
          };
        });

        return {
          schemaReady: true,
          rows,
          totals: {
            totalSales: Math.round(totalSales * 100) / 100,
            totalCogs: Math.round(totalCogs * 100) / 100,
            costedCount,
            missingRecipeCount,
            packageHeaderCount,
            openItemCount,
          },
        };
      },
    });
  },
);

/** Membaca rekap pemakaian bahan hasil ledakan resep POS (`vhp_pos_daily_consumption`, preview/posted) per divisi. */
export const getVhpPosDailyConsumption = cache(
  async (
    propertyId: string,
    params: { store?: WebStockStore | null; dateFrom: string; dateTo: string },
  ): Promise<VhpPosDailyConsumptionResult> =>
    withPropertySupabaseCache({
      propertyId,
      keyParts: ["vhp-pos-daily-consumption", params.store ?? "all", params.dateFrom, params.dateTo],
      tags: [CACHE_TAGS.sheets(propertyId), CACHE_TAGS.vhpSales(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const paged = await fetchPagedMaybeMissing<Record<string, unknown>>(
          "Rekap pemakaian bahan POS",
          (from, to) => {
            let q = supabase
              .from("vhp_pos_daily_consumption")
              .select(
                "id, sale_date, period_month, dept_no, outlet_name, target_store, item_code, item_name, unit, content_snapshot, qty_consumed, unit_cost_snapshot, total_cogs, menu_breakdown, posted_movement_id, posted_status",
                { count: "exact" },
              )
              .eq("property_id", propertyId)
              .gte("sale_date", params.dateFrom)
              .lte("sale_date", params.dateTo);

            if (params.store) {
              q = q.eq("target_store", params.store);
            }

            return q
              .order("sale_date", { ascending: false })
              .order("target_store", { ascending: true })
              .order("dept_no", { ascending: true })
              .order("item_code", { ascending: true })
              .range(from, to);
          },
        );

        if (!paged.schemaReady) {
          return { schemaReady: false, rows: [] };
        }

        const data = paged.rows;

        const rows: VhpPosDailyConsumptionRow[] = (data ?? []).map((r) => ({
          id: String(r.id),
          sale_date: String(r.sale_date).slice(0, 10),
          period_month: String(r.period_month).slice(0, 10),
          dept_no: Number(r.dept_no),
          outlet_name: String(r.outlet_name),
          target_store: String(r.target_store) as WebStockStore,
          item_code: String(r.item_code),
          item_name: String(r.item_name),
          unit: r.unit ? String(r.unit) : null,
          content_snapshot: Number(r.content_snapshot ?? 1) || 1,
          qty_consumed: Number(r.qty_consumed ?? 0),
          unit_cost_snapshot: Number(r.unit_cost_snapshot ?? 0),
          total_cogs: Number(r.total_cogs ?? 0),
          menu_breakdown: Array.isArray(r.menu_breakdown) ? (r.menu_breakdown as PosMenuConsumptionPart[]) : [],
          posted_movement_id: r.posted_movement_id ? String(r.posted_movement_id) : null,
          posted_status: String(r.posted_status) as VhpPosDailyConsumptionRow["posted_status"],
        }));

        return { schemaReady: true, rows };
      },
    }),
);

export interface ReceivingHistoryRow {
  id: string;
  date: string;
  store: WebStockStore;
  item_code: string;
  item_name: string;
  unit: string | null;
  qty: number;
  supplier_or_doc: string;
  source: "vhp" | "manual";
}

export interface TransferHistoryRow {
  id: string;
  date: string;
  from_store: WebStockStore;
  to_store: WebStockStore;
  item_code: string;
  item_name: string;
  unit: string | null;
  qty: number;
  note: string;
  source: "vhp" | "manual";
}

export interface ReceivingHistorySummaryResult {
  schemaReady: boolean;
  dateFrom: string;
  dateTo: string;
  allowedStores: WebStockStore[];
  counts: {
    vhpInCount: number;
    manualInCount: number;
    transferCount: number;
  };
  receivings: ReceivingHistoryRow[];
  transfers: TransferHistoryRow[];
}

/**
 * Membaca ringkasan riwayat barang masuk (Receiving VHP & Masuk Manual) serta riwayat transfer
 * antar departemen lintas seluruh divisi yang diizinkan untuk akun aktif.
 */
export const getReceivingHistorySummary = cache(
  async (
    propertyId: string,
    params: {
      allowedStores: WebStockStore[];
      dateFrom: string;
      dateTo: string;
      storeFilter?: WebStockStore | null;
    },
  ): Promise<ReceivingHistorySummaryResult> => {
    const allowedSorted = [...new Set(params.allowedStores)].sort();
    const allowedSet = new Set(allowedSorted);
    if (params.storeFilter && !allowedSet.has(params.storeFilter)) {
      return {
        schemaReady: true,
        dateFrom: params.dateFrom,
        dateTo: params.dateTo,
        allowedStores: allowedSorted,
        counts: { vhpInCount: 0, manualInCount: 0, transferCount: 0 },
        receivings: [],
        transfers: [],
      };
    }
    const effectiveStores = params.storeFilter ? [params.storeFilter] : allowedSorted;

    if (effectiveStores.length === 0) {
      return {
        schemaReady: true,
        dateFrom: params.dateFrom,
        dateTo: params.dateTo,
        allowedStores: allowedSorted,
        counts: { vhpInCount: 0, manualInCount: 0, transferCount: 0 },
        receivings: [],
        transfers: [],
      };
    }

    return withPropertySupabaseCache({
      propertyId,
      keyParts: [
        "receiving-history-summary",
        params.dateFrom,
        params.dateTo,
        params.storeFilter ?? "all",
        allowedSorted.join(","),
      ],
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        type RawMovRow = {
          id: string;
          store: string;
          period_month: string;
          movement_date: string;
          item_code: string;
          qty_in: number | null;
          location: string | null;
          movement_kind: string | null;
          vhp_doc_no: string | null;
          vhp_delivery_note: string | null;
          vhp_supplier: string | null;
        };
        type RawTransferRow = {
          id: string;
          transfer_date: string;
          from_store: string;
          to_store: string;
          item_code: string;
          item_name: string;
          unit: string | null;
          qty: number;
          doc_no: string | null;
          note: string | null;
          source?: string | null;
          reconciled_by_transfer_id?: string | null;
        };

        const fetchTransfersSafe = async (): Promise<{ schemaReady: boolean; rows: RawTransferRow[] }> => {
          const with0117 = await fetchPagedMaybeMissing<RawTransferRow>(
            "Riwayat transfer antar departemen",
            (from, to) =>
              supabase
                .from("sheet_stock_transfers")
                .select(
                  "id, transfer_date, from_store, to_store, item_code, item_name, unit, qty, doc_no, note, status, source, reconciled_by_transfer_id",
                  { count: "exact" },
                )
                .eq("property_id", propertyId)
                .eq("status", "posted")
                .is("reconciled_by_transfer_id", null)
                .gte("transfer_date", params.dateFrom)
                .lte("transfer_date", params.dateTo)
                .order("transfer_date", { ascending: false })
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
                .range(from, to),
            9,
            { treatMissingColumnAsNotReady: true },
          );
          if (with0117.schemaReady) return with0117;
          // Fallback aman sebelum migrasi 0117 (kolom reconciled_by_transfer_id belum ada)
          return fetchPagedMaybeMissing<RawTransferRow>(
            "Riwayat transfer antar departemen",
            (from, to) =>
              supabase
                .from("sheet_stock_transfers")
                .select("id, transfer_date, from_store, to_store, item_code, item_name, unit, qty, doc_no, note, status, source", {
                  count: "exact",
                })
                .eq("property_id", propertyId)
                .eq("status", "posted")
                .gte("transfer_date", params.dateFrom)
                .lte("transfer_date", params.dateTo)
                .order("transfer_date", { ascending: false })
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
                .range(from, to),
            9,
          );
        };

        const [movPaged, trPaged] = await Promise.all([
          fetchPagedMaybeMissing<RawMovRow>(
            "Riwayat barang masuk",
            (from, to) =>
              supabase
                .from("sheet_hk_movements")
                .select(
                  "id, store, period_month, movement_date, item_code, qty_in, location, movement_kind, vhp_doc_no, vhp_delivery_note, vhp_supplier, reconciled_by_movement_id",
                  { count: "exact" },
                )
                .eq("property_id", propertyId)
                .in("store", effectiveStores)
                .gte("movement_date", params.dateFrom)
                .lte("movement_date", params.dateTo)
                .gt("qty_in", 0)
                .in("movement_kind", ["in_vhp", "in_manual", "legacy"])
                .is("reconciled_by_movement_id", null)
                .order("movement_date", { ascending: false })
                .order("id", { ascending: false })
                .range(from, to),
            9,
          ),
          fetchTransfersSafe(),
        ]);

        if (!movPaged.schemaReady) {
          return {
            schemaReady: false,
            dateFrom: params.dateFrom,
            dateTo: params.dateTo,
            allowedStores: allowedSorted,
            counts: { vhpInCount: 0, manualInCount: 0, transferCount: 0 },
            receivings: [],
            transfers: [],
          };
        }

        const movRows = movPaged.rows;

        const periodMonths = [...new Set(movRows.map((r) => String(r.period_month).slice(0, 10)))];
        const movStores = [...new Set(movRows.map((r) => String(r.store)))];
        const itemLookup = new Map<string, { item_name: string; unit: string | null }>();

        if (periodMonths.length > 0 && movStores.length > 0) {
          const PAGE = 1000;
          const firstItems = await supabase
            .from("sheet_hk_items")
            .select("store, period_month, item_code, item_name, unit", { count: "exact" })
            .eq("property_id", propertyId)
            .in("store", movStores)
            .in("period_month", periodMonths)
            .order("id", { ascending: true })
            .range(0, PAGE - 1);

          if (firstItems.error) {
            throw new Error(`Daftar barang stok gagal dibaca: ${firstItems.error.message}`);
          }
          const allItems = [...(firstItems.data ?? [])];
          const totalItems = firstItems.count ?? allItems.length;
          if (allItems.length === PAGE && totalItems > PAGE) {
            const rest = await Promise.all(
              Array.from({ length: Math.min(Math.ceil(totalItems / PAGE) - 1, 10) }, (_, i) =>
                supabase
                  .from("sheet_hk_items")
                  .select("store, period_month, item_code, item_name, unit")
                  .eq("property_id", propertyId)
                  .in("store", movStores)
                  .in("period_month", periodMonths)
                  .order("id", { ascending: true })
                  .range((i + 1) * PAGE, (i + 2) * PAGE - 1),
              ),
            );
            for (const r of rest) {
              if (r.error) {
                throw new Error(`Daftar barang stok gagal dibaca: ${r.error.message}`);
              }
              if (r.data) allItems.push(...r.data);
            }
          }
          for (const it of allItems) {
            const key = `${String(it.store)}|${String(it.period_month).slice(0, 10)}|${String(it.item_code)}`;
            itemLookup.set(key, {
              item_name: String(it.item_name),
              unit: it.unit ? String(it.unit) : null,
            });
          }
        }

        let vhpInCount = 0;
        let manualInCount = 0;
        const receivings: ReceivingHistoryRow[] = movRows.map((m) => {
          const isVhp = m.movement_kind === "in_vhp";
          if (isVhp) vhpInCount += 1;
          else manualInCount += 1;
          const key = `${String(m.store)}|${String(m.period_month).slice(0, 10)}|${String(m.item_code)}`;
          const meta = itemLookup.get(key);
          const parts = [m.vhp_supplier, m.vhp_delivery_note || m.vhp_doc_no].filter(
            (x): x is string => Boolean(x && x.trim()),
          );
          const supplierOrDoc = parts.length > 0 ? parts.join(" · ") : (m.location?.trim() || "-");
          return {
            id: String(m.id),
            date: String(m.movement_date).slice(0, 10),
            store: String(m.store) as WebStockStore,
            item_code: String(m.item_code),
            item_name: meta?.item_name ?? String(m.item_code),
            unit: meta?.unit ?? null,
            qty: Number(m.qty_in ?? 0),
            supplier_or_doc: supplierOrDoc,
            source: isVhp ? "vhp" : "manual",
          };
        });

        let transfers: TransferHistoryRow[] = [];
        if (trPaged.schemaReady && trPaged.rows.length > 0) {
          transfers = trPaged.rows
            .filter((t) => {
              const fromS = String(t.from_store) as WebStockStore;
              const toS = String(t.to_store) as WebStockStore;
              if (!allowedSet.has(fromS) && !allowedSet.has(toS)) return false;
              if (params.storeFilter) {
                return fromS === params.storeFilter || toS === params.storeFilter;
              }
              return true;
            })
            .map((t) => {
              const noteParts = [t.doc_no?.trim(), t.note?.trim()].filter(Boolean);
              return {
                id: String(t.id),
                date: String(t.transfer_date).slice(0, 10),
                from_store: String(t.from_store) as WebStockStore,
                to_store: String(t.to_store) as WebStockStore,
                item_code: String(t.item_code),
                item_name: String(t.item_name),
                unit: t.unit ? String(t.unit) : null,
                qty: Number(t.qty ?? 0),
                note: noteParts.length > 0 ? noteParts.join(" · ") : "-",
                source: t.source === "vhp_sync" ? "vhp" : "manual",
              };
            });
        }

        return {
          schemaReady: true,
          dateFrom: params.dateFrom,
          dateTo: params.dateTo,
          allowedStores: allowedSorted,
          counts: {
            vhpInCount,
            manualInCount,
            transferCount: transfers.length,
          },
          receivings,
          transfers,
        };
      },
    });
  },
);

export type VhpInventoryAuditAlertCategory =
  | "opening_mismatch"
  | "balance_drift"
  | "receiving_mismatch"
  | "transfer_mismatch"
  | "unmatched_code"
  | "master_name_mismatch"
  | "obsolete_recipe_ingredient";

export interface VhpInventoryAuditAlertRow {
  id: string;
  audit_date: string;
  period_month: string;
  store: WebStockStore | null;
  category: VhpInventoryAuditAlertCategory;
  severity: "warning" | "error";
  item_code: string | null;
  item_name: string | null;
  sheet_qty: number | null;
  vhp_qty: number | null;
  delta_qty: number | null;
  summary_text: string;
  details: Record<string, unknown>;
  vhp_synced_at: string;
}

export interface VhpInventoryAuditAlertsResult {
  schemaReady: boolean;
  periodMonth: string;
  /** Bulan audit sumber yang benar-benar dibaca; berbeda dari `periodMonth` saat bulan berjalan belum diaudit VHP (mis. tgl 1–8 awal bulan sebelum Close Inventory selesai). */
  effectivePeriodMonth?: string | null;
  alerts: VhpInventoryAuditAlertRow[];
}

/**
 * Membaca hasil Audit Malam Stok vs VHP (`vhp_inventory_audit_alerts`) dengan penyaringan hak akses divisi.
 * Bila `periodMonth` yang diminta belum pernah diaudit oleh `inventory-audit` (mis. tgl 1–8 Jan sebelum
 * tutup buku Des selesai), fungsi otomatis meneruskan hasil dari bulan teraudit terakhir sebelumnya
 * (`max(period_month) < periodMonth`, selaras dengan backend `loadObsoleteRecipeIngredientKeysTx`)
 * sambil menyertakan `effectivePeriodMonth` agar UI transparan menampilkan bulan acuan sumbernya.
 * Fail-open ke `schemaReady: false, alerts: []` bila migrasi 0117 belum diterapkan.
 */
export const getVhpInventoryAuditAlerts = cache(
  async (
    propertyId: string,
    params: {
      periodMonth: string;
      allowedStores: readonly WebStockStore[];
      includeGlobal: boolean;
      category?: VhpInventoryAuditAlertCategory | null;
    },
  ): Promise<VhpInventoryAuditAlertsResult> => {
    const allowedSorted = [...new Set(params.allowedStores)].sort();
    const allowedSet = new Set(allowedSorted);
    if (allowedSorted.length === 0 && !params.includeGlobal) {
      return {
        schemaReady: true,
        periodMonth: params.periodMonth,
        effectivePeriodMonth: params.periodMonth,
        alerts: [],
      };
    }

    return withPropertySupabaseCache({
      propertyId,
      keyParts: [
        "vhp-inventory-audit-alerts-v2",
        params.periodMonth,
        params.includeGlobal ? "global" : "store-only",
        params.category ?? "all",
        allowedSorted.join(","),
      ],
      tags: [CACHE_TAGS.sheets(propertyId), CACHE_TAGS.vhpSyncState(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const fetchAlertsForMonth = (targetPeriodMonth: string) =>
          fetchPagedMaybeMissing<Record<string, unknown>>(
            "Audit malam stok vs VHP",
            (from, to) => {
              let q = supabase
                .from("vhp_inventory_audit_alerts")
                .select(
                  "id, audit_date, period_month, store, category, severity, item_code, item_name, sheet_qty, vhp_qty, delta_qty, summary_text, details, vhp_synced_at",
                  { count: "exact" },
                )
                .eq("property_id", propertyId)
                .eq("period_month", targetPeriodMonth);

              if (params.category) {
                q = q.eq("category", params.category);
              }

              if (!params.includeGlobal) {
                q = q.in("store", allowedSorted);
              } else if (params.category === "obsolete_recipe_ingredient" || allowedSorted.length === 0) {
                q = q.is("store", null);
              } else {
                q = q.or(`store.is.null,store.in.(${allowedSorted.join(",")})`);
              }

              return q
                .order("audit_date", { ascending: false })
                .order("severity", { ascending: true })
                .order("category", { ascending: true })
                .order("id", { ascending: true })
                .range(from, to);
            },
            5,
          );

        const mapRows = (rawRows: readonly Record<string, unknown>[]): VhpInventoryAuditAlertRow[] => {
          const out: VhpInventoryAuditAlertRow[] = [];
          for (const r of rawRows) {
            const categoryVal = String(r.category) as VhpInventoryAuditAlertCategory;
            if (params.category && categoryVal !== params.category) {
              continue;
            }
            const storeVal = r.store ? (String(r.store) as WebStockStore) : null;
            if (storeVal === null) {
              if (!params.includeGlobal) continue;
            } else if (!allowedSet.has(storeVal)) {
              continue;
            }
            out.push({
              id: String(r.id),
              audit_date: String(r.audit_date).slice(0, 10),
              period_month: String(r.period_month).slice(0, 10),
              store: storeVal,
              category: categoryVal,
              severity: r.severity === "error" ? "error" : "warning",
              item_code: r.item_code ? String(r.item_code) : null,
              item_name: r.item_name ? String(r.item_name) : null,
              sheet_qty: r.sheet_qty !== null && r.sheet_qty !== undefined ? Number(r.sheet_qty) : null,
              vhp_qty: r.vhp_qty !== null && r.vhp_qty !== undefined ? Number(r.vhp_qty) : null,
              delta_qty: r.delta_qty !== null && r.delta_qty !== undefined ? Number(r.delta_qty) : null,
              summary_text: String(r.summary_text ?? ""),
              details:
                r.details && typeof r.details === "object" && !Array.isArray(r.details)
                  ? (r.details as Record<string, unknown>)
                  : {},
              vhp_synced_at: String(r.vhp_synced_at ?? ""),
            });
          }
          return out;
        };

        const paged = await fetchAlertsForMonth(params.periodMonth);

        if (!paged.schemaReady) {
          return {
            schemaReady: false,
            periodMonth: params.periodMonth,
            effectivePeriodMonth: null,
            alerts: [],
          };
        }

        if (paged.rows.length > 0) {
          return {
            schemaReady: true,
            periodMonth: params.periodMonth,
            effectivePeriodMonth: params.periodMonth,
            alerts: mapRows(paged.rows),
          };
        }

        // Bulan yang diminta belum mengembalikan baris untuk filter ini: cek apakah bulan tersebut
        // memang sudah selesai diaudit VHP (hasil bersih 0 temuan) atau belum pernah diaudit sama sekali.
        const [anyInRequestedRes, syncStateRes] = await Promise.all([
          supabase
            .from("vhp_inventory_audit_alerts")
            .select("period_month")
            .eq("property_id", propertyId)
            .eq("period_month", params.periodMonth)
            .order("period_month", { ascending: false })
            .range(0, 0),
          supabase
            .from("vhp_cloud_sync_state")
            .select("status, summary")
            .eq("property_id", propertyId)
            .eq("stream", "inventory-audit")
            .range(0, 0),
        ]);

        if (anyInRequestedRes.error && !isMissingRelationError(anyInRequestedRes.error)) {
          throw new Error(`Pemeriksaan bulan audit VHP gagal dibaca: ${anyInRequestedRes.error.message}`);
        }

        const hasAnyAlertInRequested = (anyInRequestedRes.data ?? []).length > 0;
        let syncCompletedForRequested = false;
        if (!syncStateRes.error && (syncStateRes.data ?? []).length > 0) {
          const syncRow = (syncStateRes.data as Array<{ status?: string | null; summary?: Record<string, unknown> | null }>)[0];
          const syncedPeriod =
            syncRow?.summary && typeof syncRow.summary.period_month === "string"
              ? syncRow.summary.period_month.slice(0, 10)
              : null;
          syncCompletedForRequested =
            syncRow?.status === "ok" &&
            syncedPeriod !== null &&
            /^\d{4}-\d{2}-01$/.test(syncedPeriod) &&
            syncedPeriod >= params.periodMonth;
        } else if (
          syncStateRes.error &&
          !isMissingRelationError(syncStateRes.error) &&
          !isMissingColumnError(syncStateRes.error)
        ) {
          throw new Error(`Status audit VHP gagal dibaca: ${syncStateRes.error.message}`);
        }

        if (hasAnyAlertInRequested || syncCompletedForRequested) {
          return {
            schemaReady: true,
            periodMonth: params.periodMonth,
            effectivePeriodMonth: params.periodMonth,
            alerts: [],
          };
        }

        // Bulan yang diminta belum pernah diaudit VHP -> cari bulan teraudit terakhir sebelumnya (< periodMonth).
        const prevMonthQuery = supabase
          .from("vhp_inventory_audit_alerts")
          .select("period_month")
          .eq("property_id", propertyId);

        const prevMonthRes =
          typeof (prevMonthQuery as { lt?: unknown }).lt === "function"
            ? await prevMonthQuery
                .lt("period_month", params.periodMonth)
                .order("period_month", { ascending: false })
                .range(0, 0)
            : { data: [], error: null };

        if (prevMonthRes.error) {
          if (isMissingRelationError(prevMonthRes.error)) {
            return {
              schemaReady: false,
              periodMonth: params.periodMonth,
              effectivePeriodMonth: null,
              alerts: [],
            };
          }
          throw new Error(`Bulan acuan audit VHP terakhir gagal dibaca: ${prevMonthRes.error.message}`);
        }

        const latestPrevRow = (prevMonthRes.data ?? [])[0] as { period_month?: string | null } | undefined;
        const fallbackMonth = latestPrevRow?.period_month ? String(latestPrevRow.period_month).slice(0, 10) : null;
        if (!fallbackMonth || fallbackMonth >= params.periodMonth) {
          return {
            schemaReady: true,
            periodMonth: params.periodMonth,
            effectivePeriodMonth: null,
            alerts: [],
          };
        }

        const fallbackPaged = await fetchAlertsForMonth(fallbackMonth);
        if (!fallbackPaged.schemaReady) {
          return {
            schemaReady: false,
            periodMonth: params.periodMonth,
            effectivePeriodMonth: null,
            alerts: [],
          };
        }

        return {
          schemaReady: true,
          periodMonth: params.periodMonth,
          effectivePeriodMonth: fallbackMonth,
          alerts: mapRows(fallbackPaged.rows),
        };
      },
    });
  },
);
