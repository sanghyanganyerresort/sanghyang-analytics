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
        let q = supabase
          .from("vhp_pos_daily_sales_audit")
          .select(
            "sale_date, dept_no, outlet_name, art_no, item_name, subgroup_no, subgroup_name, qty_sold, qty_cancelled, sales_amount, is_complimentary_or_zero, is_package_header, is_open_item, recipe_no_snapshot, unit_cost_snapshot, total_cogs, cost_status, target_store",
          )
          .eq("property_id", propertyId)
          .gte("sale_date", params.dateFrom)
          .lte("sale_date", params.dateTo);

        if (deptFilter !== null) {
          q = q.eq("dept_no", deptFilter);
        }

        const { data, error } = await q
          .order("sale_date", { ascending: false })
          .order("dept_no", { ascending: true })
          .order("art_no", { ascending: true })
          .limit(5000);

        if (error) {
          if (isMissingRelationError(error)) {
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
          throw new Error(`Audit POS & COGS harian gagal dibaca: ${error.message}`);
        }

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
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        let q = supabase
          .from("vhp_pos_daily_consumption")
          .select(
            "id, sale_date, period_month, dept_no, outlet_name, target_store, item_code, item_name, unit, content_snapshot, qty_consumed, unit_cost_snapshot, total_cogs, menu_breakdown, posted_movement_id, posted_status",
          )
          .eq("property_id", propertyId)
          .gte("sale_date", params.dateFrom)
          .lte("sale_date", params.dateTo);

        if (params.store) {
          q = q.eq("target_store", params.store);
        }

        const { data, error } = await q
          .order("sale_date", { ascending: false })
          .order("target_store", { ascending: true })
          .order("item_code", { ascending: true })
          .limit(5000);

        if (error) {
          if (isMissingRelationError(error)) {
            return { schemaReady: false, rows: [] };
          }
          throw new Error(`Rekap pemakaian bahan POS gagal dibaca: ${error.message}`);
        }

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
