import "server-only";
import { cache } from "react";
import { withPropertySupabaseCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import type { SheetAuditLogRow, SheetAuditLogsResult, SheetAuditStore } from "./audit-log";
import {
  isValidIsoDateString,
  mergeVhpPurchaseSources,
  normalizeDmlArticleCode,
  shiftIsoDate,
  type ClosedVhpPurchaseInput,
  type DmlVhpWindowData,
  type LiveVhpReceivingInput,
} from "./dml-vhp-compare";
import type { DmlOutletTotal } from "./dml-parser";
import {
  computeOutgoingDay1To8Discrepancies,
  isValidIsoDate,
  isWebStockStore,
  monthEndIso,
  previousPeriodMonthIso,
  WEB_STOCK_STORES,
  type OutgoingCompareRow,
  type OutgoingDay1To8Discrepancy,
  type StagedVhpTransferRow,
  type StockItemSection,
  type StockMovementKind,
  type StoreTransferRow,
  type WebStockStore,
} from "./hk-web-input";
import { extractPosOutMenuNames, formatVhpPosOutNote } from "@/lib/vhp-cloud/pos-out-note";
import { normalizeVhpArticleCode } from "@/lib/vhp-cloud/transform";
import type { SheetSource, StockStore } from "./source";

export type { DmlVhpWindowData } from "./dml-vhp-compare";
export type { SheetAuditLogRow, SheetAuditLogsResult, SheetAuditStore } from "./audit-log";
export type { StagedVhpTransferRow, StockMovementKind, StoreTransferRow } from "./hk-web-input";

export interface SyncState {
  source: SheetSource;
  status: "ok" | "error";
  last_checked_at: string;
  last_changed_at: string | null;
  error: string | null;
  warnings: string[];
  stats: Record<string, unknown>;
}

export interface DmlSheetSummary {
  sheet_name: string;
  list_date: string;
  total_request: number;
  sheet_grand_total: number | null;
  line_count: number;
  outlets: DmlOutletTotal[];
  warnings: string[];
}

export interface DmlLineRow {
  id?: string;
  row_no: number;
  outlet: string;
  item_code: string | null;
  item_name: string;
  unit: string | null;
  price: number | null;
  soh: number | null;
  qty_req: number | null;
  total: number | null;
  purchase_channel: string | null;
  note: string | null;
}

export interface DmlWebMeta {
  schemaReady: boolean;
  schemaMessage?: string;
  sheetModes: Record<string, "sheet" | "web">;
  sheetUpdatedAt: Record<string, string | null>;
  lineVersions: Record<string, number>;
}

export interface DmlCatalogRow {
  outlet: string;
  item_code: string | null;
  item_name: string;
  unit: string | null;
  price: number | null;
  purchase_channel: string | null;
}

export interface HkItemRow {
  /** First day of the month tab the row comes from ("2026-11-01"). */
  period_month: string;
  /** Nomor baris di daftar stok pemilik; menentukan urutan tampilan barang. */
  row_no?: number | null;
  item_code: string;
  item_name: string;
  unit: string | null;
  item_section?: StockItemSection | null;
  wip_recipe_no?: number | null;
  stock_awal: number | null;
  total_in: number | null;
  total_transfer_in?: number | null;
  total_out: number | null;
  total_transfer_out?: number | null;
  stock_akhir: number | null;
  average_price: number | null;
  stock_value: number | null;
}

export interface HkMovementRow {
  id?: string;
  period_month: string;
  movement_date: string;
  item_code: string;
  day: number;
  qty_in: number | null;
  qty_out: number | null;
  location: string | null;
  movement_kind?: StockMovementKind | null;
  transfer_id?: string | null;
  counterparty_store?: string | null;
  vhp_doc_no?: string | null;
  vhp_delivery_note?: string | null;
  vhp_supplier?: string | null;
  reconciled_by_movement_id?: string | null;
}

export interface StoreTransfersResult {
  schemaReady: boolean;
  transfers: StoreTransferRow[];
  stagedTransfers?: StagedVhpTransferRow[];
}

export interface StoreWebMeta {
  schemaReady: boolean;
  schemaMessage?: string;
  monthModes: Record<string, "sheet" | "web">;
  monthUpdatedAt: Record<string, string | null>;
  itemVersions: Record<string, number>;
  /** True bila stok awal barang pernah dikoreksi manual (opname web), dilindungi dari timpaan sinkron sheet. */
  lockedItems?: Record<string, boolean>;
  /** True bila harga rata-rata barang pernah dikoreksi manual di web, dilindungi dari timpaan harga sheet. */
  lockedPrices?: Record<string, boolean>;
  movementNotes: Record<
    string,
    {
      note: string | null;
      created_at: string | null;
      actor_username?: string | null;
      /** Daftar lengkap catatan OUT resep POS ketika daftar menu > 300 karakter terpotong `+N menu lain)`. */
      pos_full_note?: string | null;
    }
  >;
}

const PAGE = 1000;

function fail(what: string, message: string): never {
  throw new Error(`${what} gagal dibaca: ${message}`);
}

async function fetchPaged<T>(
  what: string,
  pageFn: (
    from: number,
    to: number,
  ) => PromiseLike<{
    data: unknown[] | null;
    count: number | null;
    error: { code?: string | null; message: string } | null;
  }>,
  options?: { allowMissingSchema?: (err: { code?: string | null; message: string }) => boolean },
): Promise<T[]> {
  const first = await pageFn(0, PAGE - 1);
  if (first.error) {
    if (options?.allowMissingSchema?.(first.error)) return [];
    fail(what, first.error.message);
  }
  const all = [...((first.data ?? []) as T[])];
  const total = first.count ?? all.length;
  if (all.length < PAGE || total <= PAGE) return all;

  const rest = await Promise.all(
    Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) => pageFn((i + 1) * PAGE, (i + 2) * PAGE - 1)),
  );
  for (const r of rest) {
    if (r.error) fail(what, r.error.message);
    all.push(...((r.data ?? []) as T[]));
  }
  return all;
}

export interface DmlMrLineRow {
  sheet_name: string;
  purchase_channel: string | null;
  total: number | null;
}

export const getSyncStates = cache(async (propertyId: string): Promise<SyncState[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-sync-states"],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const { data, error } = await supabase
        .from("sheet_sync_state")
        .select("source, status, last_checked_at, last_changed_at, error, warnings, stats")
        .eq("property_id", propertyId);
      if (error) fail("Status sinkron", error.message);
      return (data ?? []) as SyncState[];
    },
  }),
);

export const getDmlSheets = cache(async (propertyId: string): Promise<DmlSheetSummary[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-dml-sheets"],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) =>
      fetchPaged<DmlSheetSummary>("Daftar sheet DML", (from, to) =>
        supabase
          .from("sheet_dml_sheets")
          .select("sheet_name, list_date, total_request, sheet_grand_total, line_count, outlets, warnings", {
            count: "exact",
          })
          .eq("property_id", propertyId)
          .order("list_date", { ascending: false })
          .order("sheet_name", { ascending: false })
          .range(from, to),
      ),
  }),
);

export const getDmlLines = cache(async (propertyId: string, sheetName: string): Promise<DmlLineRow[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-dml-lines", sheetName],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) =>
      fetchPaged<DmlLineRow>("Baris DML", (from, to) =>
        supabase
          .from("sheet_dml_lines")
          .select("id, row_no, outlet, item_code, item_name, unit, price, soh, qty_req, total, purchase_channel, note", {
            count: "exact",
          })
          .eq("property_id", propertyId)
          .eq("sheet_name", sheetName)
          .order("row_no", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to),
      ),
  }),
);

export const getDmlMrLines = cache(async (propertyId: string): Promise<DmlMrLineRow[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-dml-mr-lines"],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) =>
      fetchPaged<DmlMrLineRow>("Baris DML seksi MR", (from, to) =>
        supabase
          .from("sheet_dml_lines")
          .select("sheet_name, purchase_channel, total", { count: "exact" })
          .eq("property_id", propertyId)
          .eq("outlet", "MR")
          .order("id", { ascending: true })
          .range(from, to),
      ),
  }),
);

function isMissing0112Schema(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  return (
    err.code === "42703" ||
    err.code === "PGRST204" ||
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    (/item_section|wip_recipe_no|vhp_transfer_staging|total_transfer_in|total_transfer_out|movement_kind|transfer_id|counterparty_store|vhp_doc_no|vhp_delivery_note|vhp_supplier|vhp_source_hash|reconciled_by_movement_id|reconciled_by_transfer_id|sheet_stock_transfers/i.test(
      err.message ?? "",
    ) &&
      /does not exist|could not find|schema cache/i.test(err.message ?? ""))
  );
}

export interface StoreWebMetaOptions {
  /** Batasi itemVersions, kunci opname/harga, dan movementNotes hanya untuk 1 bulan agar ukuran cache tetap O(1). */
  periodMonth?: string | null;
  /** True untuk membaca hanya metadata bulan (`sheet_hk_months`) tanpa memindai item/movement (< 10 KB untuk 10 tahun). */
  monthsOnly?: boolean;
}

/** Membaca daftar bulan ringan (`YYYY-MM-01`, terurut naik) untuk 1 gudang stok agar dropdown bulan tidak pernah memindai seluruh baris transaksi. */
export const getStoreMonths = cache(async (propertyId: string, store: StockStore = "hk"): Promise<string[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-store-months-v1", store],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const rows = await fetchPaged<{ period_month: string }>("Daftar bulan stok", (from, to) =>
        supabase
          .from("sheet_hk_months")
          .select("period_month", { count: "exact" })
          .eq("property_id", propertyId)
          .eq("store", store)
          .order("period_month", { ascending: true })
          .range(from, to),
      );
      return [...new Set(rows.map((r) => String(r.period_month ?? "").slice(0, 10)).filter((m) => /^\d{4}-\d{2}-01$/.test(m)))].sort();
    },
  }),
);

/** Items of one stock store ("hk" unless asked); pass `periodMonth` (`YYYY-MM-01`) to keep cache entries O(1) across years. */
export const getHkItems = cache(
  async (propertyId: string, store: StockStore = "hk", periodMonth?: string | null): Promise<HkItemRow[]> => {
    const normalizedMonth = periodMonth && /^\d{4}-\d{2}-01$/.test(periodMonth) ? periodMonth : null;
    return withPropertySupabaseCache({
      propertyId,
      keyParts: normalizedMonth ? ["sheets-hk-items-v2", store, normalizedMonth] : ["sheets-hk-items", store],
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const wipCols =
          "period_month, row_no, item_code, item_name, unit, item_section, wip_recipe_no, stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir, average_price, stock_value";
        const fullCols =
          "period_month, row_no, item_code, item_name, unit, stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir, average_price, stock_value";
        const legacyCols =
          "period_month, row_no, item_code, item_name, unit, stock_awal, total_in, total_out, stock_akhir, average_price, stock_value";

        const buildItemsQuery = (cols: string, withCount: boolean) => {
          let q = supabase
            .from("sheet_hk_items")
            .select(cols, withCount ? { count: "exact" } : undefined)
            .eq("property_id", propertyId)
            .eq("store", store);
          if (normalizedMonth) {
            q = q.eq("period_month", normalizedMonth);
          }
          return q
            .order("period_month", { ascending: true })
            .order("row_no", { ascending: true, nullsFirst: false })
            .order("id", { ascending: true });
        };

        let activeCols = wipCols;
        let first = await buildItemsQuery(activeCols, true).range(0, PAGE - 1);

        if (first.error && isMissing0112Schema(first.error)) {
          activeCols = fullCols;
          first = await buildItemsQuery(activeCols, true).range(0, PAGE - 1);
        }

        if (first.error) {
          if (isMissing0112Schema(first.error)) {
            return fetchPaged<HkItemRow>("Item HK", (from, to) =>
              buildItemsQuery(legacyCols, true).range(from, to),
            );
          }
          fail("Item HK", first.error.message);
        }

        const all = [...((first.data ?? []) as unknown as HkItemRow[])];
        const total = first.count ?? all.length;
        if (all.length < PAGE || total <= PAGE) return all;

        const rest = await Promise.all(
          Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) =>
            buildItemsQuery(activeCols, false).range((i + 1) * PAGE, (i + 2) * PAGE - 1),
          ),
        );
        for (const r of rest) {
          if (r.error) fail("Item HK", r.error.message);
          all.push(...((r.data ?? []) as unknown as HkItemRow[]));
        }
        return all;
      },
    });
  },
);

/** A month of daily movements can pass PostgREST's 1000-row page; pass `periodMonth` (`YYYY-MM-01`) to keep cache entries O(1) across years. */
export const getHkMovements = cache(
  async (propertyId: string, store: StockStore = "hk", periodMonth?: string | null): Promise<HkMovementRow[]> => {
    const normalizedMonth = periodMonth && /^\d{4}-\d{2}-01$/.test(periodMonth) ? periodMonth : null;
    return withPropertySupabaseCache({
      propertyId,
      keyParts: normalizedMonth ? ["sheets-hk-movements-v2", store, normalizedMonth] : ["sheets-hk-movements", store],
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const fullCols =
          "id, period_month, movement_date, item_code, day, qty_in, qty_out, location, movement_kind, transfer_id, counterparty_store, vhp_doc_no, vhp_delivery_note, vhp_supplier, reconciled_by_movement_id";
        const legacyCols = "id, period_month, movement_date, item_code, day, qty_in, qty_out, location";

        const buildMovementsQuery = (cols: string, withCount: boolean) => {
          let q = supabase
            .from("sheet_hk_movements")
            .select(cols, withCount ? { count: "exact" } : undefined)
            .eq("property_id", propertyId)
            .eq("store", store);
          if (normalizedMonth) {
            q = q.eq("period_month", normalizedMonth);
          }
          return q.order("id", { ascending: true });
        };

        const first = await buildMovementsQuery(fullCols, true).range(0, PAGE - 1);

        if (first.error) {
          if (isMissing0112Schema(first.error)) {
            return fetchPaged<HkMovementRow>("Pergerakan HK", (from, to) =>
              buildMovementsQuery(legacyCols, true).range(from, to),
            );
          }
          fail("Pergerakan HK", first.error.message);
        }

        const all = [...((first.data ?? []) as unknown as HkMovementRow[])];
        const total = first.count ?? all.length;
        if (all.length < PAGE || total <= PAGE) return all;

        const rest = await Promise.all(
          Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) =>
            buildMovementsQuery(fullCols, false).range((i + 1) * PAGE, (i + 2) * PAGE - 1),
          ),
        );
        for (const r of rest) {
          if (r.error) fail("Pergerakan HK", r.error.message);
          all.push(...((r.data ?? []) as unknown as HkMovementRow[]));
        }
        return all;
      },
    });
  },
);

/** Membaca daftar transfer antar-divisi (Outgoing & Ingoing) untuk 1 divisi stok (graceful jika migrasi 0112/0117 belum terpasang). */
export const getStoreTransfers = cache(
  async (propertyId: string, store: StockStore, periodMonth?: string | null): Promise<StoreTransfersResult> =>
    withPropertySupabaseCache({
      propertyId,
      keyParts: ["sheets-store-transfers-v2", store, periodMonth ?? "all"],
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const fullCols =
          "id, period_month, transfer_date, from_store, to_store, item_code, item_name, unit, content, qty, unit_price, doc_no, note, status, source, reconciled_by_transfer_id, version, created_by_username, created_at, updated_at";
        const legacyCols =
          "id, period_month, transfer_date, from_store, to_store, item_code, item_name, unit, content, qty, unit_price, doc_no, note, status, source, version, created_by_username, created_at, updated_at";
        const buildQuery = (cols: string) => {
          let q = supabase
            .from("sheet_stock_transfers")
            .select(cols, { count: "exact" })
            .eq("property_id", propertyId)
            .or(`from_store.eq.${store},to_store.eq.${store}`);
          if (periodMonth) {
            q = q.eq("period_month", periodMonth);
          }
          return q.order("transfer_date", { ascending: false }).order("created_at", { ascending: false });
        };

        let activeCols = fullCols;
        let first = await buildQuery(fullCols).range(0, PAGE - 1);
        if (first.error && /reconciled_by_transfer_id/i.test(first.error.message ?? "")) {
          activeCols = legacyCols;
          first = await buildQuery(legacyCols).range(0, PAGE - 1);
        }
        if (first.error) {
          if (isMissing0112Schema(first.error)) {
            return { schemaReady: false, transfers: [] };
          }
          fail("Transfer antar-divisi", first.error.message);
        }

        const loadStagedForStore = async (): Promise<StagedVhpTransferRow[]> => {
          try {
            const rawStaged = await fetchPaged<Record<string, unknown>>("Staging transfer VHP gudang", (from, to) => {
              let q = supabase
                .from("vhp_transfer_staging")
                .select("period_month, transfer_date, from_store, to_store, item_code, qty", { count: "exact" })
                .eq("property_id", propertyId)
                .eq("from_store", store);
              if (periodMonth) {
                q = q.eq("period_month", periodMonth);
              }
              return q.order("id", { ascending: true }).range(from, to);
            });
            const out: StagedVhpTransferRow[] = [];
            for (const r of rawStaged) {
              const fromStore = String(r.from_store ?? "");
              const toStore = String(r.to_store ?? "");
              const qty = Number(r.qty ?? 0);
              if (!isWebStockStore(fromStore) || !isWebStockStore(toStore) || !Number.isFinite(qty) || qty <= 0) {
                continue;
              }
              out.push({
                period_month: String(r.period_month ?? "").slice(0, 10),
                transfer_date: String(r.transfer_date ?? "").slice(0, 10),
                from_store: fromStore,
                to_store: toStore,
                item_code: normalizeVhpArticleCode(String(r.item_code ?? "")),
                qty,
              });
            }
            return out;
          } catch {
            return [];
          }
        };

        const all = [...((first.data ?? []) as unknown as StoreTransferRow[])];
        const total = first.count ?? all.length;
        if (all.length < PAGE || total <= PAGE) {
          const stagedTransfers = await loadStagedForStore();
          return { schemaReady: true, transfers: all, stagedTransfers };
        }

        const [rest, stagedTransfers] = await Promise.all([
          Promise.all(
            Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) =>
              buildQuery(activeCols).range((i + 1) * PAGE, (i + 2) * PAGE - 1),
            ),
          ),
          loadStagedForStore(),
        ]);
        for (const r of rest) {
          if (r.error) fail("Transfer antar-divisi", r.error.message);
          all.push(...((r.data ?? []) as unknown as StoreTransferRow[]));
        }
        return { schemaReady: true, transfers: all, stagedTransfers };
      },
    }),
);

function isMissingWebStockSchema(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  return (
    err.code === "42703" ||
    err.code === "PGRST204" ||
    (/input_mode|version|note|opening_locked|price_locked/i.test(err.message ?? "") &&
      /does not exist|could not find the/i.test(err.message ?? ""))
  );
}

function isMissingAuditTable(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    (/sheet_audit_logs/i.test(err.message ?? "") &&
      /does not exist|could not find the table|schema cache/i.test(err.message ?? ""))
  );
}

function isMissingPosConsumptionTable(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    (/vhp_pos_daily_consumption/i.test(err.message ?? "") &&
      /does not exist|could not find the table|schema cache/i.test(err.message ?? ""))
  );
}

/** Membaca status mode web per bulan, versi OCC barang, kunci opname, dan catatan transaksi (migrasi 0090, 0092 & 0114). */
export const getStoreWebMeta = cache(
  async (
    propertyId: string,
    store: StockStore = "hk",
    periodMonthOrOptions?: string | StoreWebMetaOptions | null,
  ): Promise<StoreWebMeta> => {
    const rawPeriodMonth =
      typeof periodMonthOrOptions === "string"
        ? periodMonthOrOptions
        : (periodMonthOrOptions?.periodMonth ?? null);
    const normalizedMonth = rawPeriodMonth && /^\d{4}-\d{2}-01$/.test(rawPeriodMonth) ? rawPeriodMonth : null;
    const monthsOnly =
      typeof periodMonthOrOptions === "object" && periodMonthOrOptions !== null && Boolean(periodMonthOrOptions.monthsOnly);

    const keyParts = monthsOnly
      ? ["sheets-store-web-meta-months", store]
      : normalizedMonth
        ? ["sheets-store-web-meta-v3", store, normalizedMonth]
        : ["sheets-store-web-meta-v3", store];

    return withPropertySupabaseCache({
      propertyId,
      keyParts,
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const monthsRes = await supabase
          .from("sheet_hk_months")
          .select("period_month, input_mode, updated_at")
          .eq("property_id", propertyId)
          .eq("store", store);

        if (monthsRes.error) {
          if (isMissingWebStockSchema(monthsRes.error)) {
            return {
              schemaReady: false,
              schemaMessage:
                "Kolom dan fungsi input stok web belum terpasang di database ini. Jalankan migrasi 0090_hk_web_stock_input.sql terlebih dahulu agar admin bisa mencatat langsung di web.",
              monthModes: {},
              monthUpdatedAt: {},
              itemVersions: {},
              lockedItems: {},
              lockedPrices: {},
              movementNotes: {},
            };
          }
          fail("Metadata input web stok", monthsRes.error.message);
        }

        const monthModes: Record<string, "sheet" | "web"> = {};
        const monthUpdatedAt: Record<string, string | null> = {};
        const webMonthList: string[] = [];
        const sheetMonthList: string[] = [];
        for (const m of (monthsRes.data ?? []) as Array<{ period_month: string; input_mode?: string; updated_at?: string | null }>) {
          const mode = m.input_mode === "web" ? "web" : "sheet";
          monthModes[m.period_month] = mode;
          monthUpdatedAt[m.period_month] = m.updated_at ?? null;
          if (!normalizedMonth || m.period_month === normalizedMonth) {
            if (mode === "web") webMonthList.push(m.period_month);
            else sheetMonthList.push(m.period_month);
          }
        }

        if (monthsOnly) {
          return {
            schemaReady: true,
            monthModes,
            monthUpdatedAt,
            itemVersions: {},
            lockedItems: {},
            lockedPrices: {},
            movementNotes: {},
          };
        }

        // Ambil versi OCC & kunci opname/harga dengan paginasi penuh (dibatasi ke 1 bulan bila normalizedMonth disetel).
        const buildItemMetaQuery = (cols: string, withCount: boolean) => {
          let q = supabase
            .from("sheet_hk_items")
            .select(cols, withCount ? { count: "exact" } : undefined)
            .eq("property_id", propertyId)
            .eq("store", store);
          if (normalizedMonth) {
            q = q.eq("period_month", normalizedMonth);
          }
          return q.order("id", { ascending: true });
        };

        let itemRows: Array<{
          period_month: string;
          item_code: string;
          version?: number;
          opening_locked?: boolean;
          price_locked?: boolean;
        }> = [];
        const firstItemsWithLock = await buildItemMetaQuery(
          "period_month, item_code, version, opening_locked, price_locked",
          true,
        ).range(0, PAGE - 1);

        if (firstItemsWithLock.error) {
          if (isMissingWebStockSchema(firstItemsWithLock.error)) {
            // Kompatibel bila migrasi 0092 (kolom opening_locked/price_locked) belum dipasang di produksi: baca versi dari 0090.
            const fallbackItems = await buildItemMetaQuery("period_month, item_code, version", true).range(0, PAGE - 1);
            if (fallbackItems.error) {
              if (isMissingWebStockSchema(fallbackItems.error)) {
                return {
                  schemaReady: false,
                  schemaMessage:
                    "Kolom dan fungsi input stok web belum terpasang di database ini. Jalankan migrasi 0090_hk_web_stock_input.sql terlebih dahulu agar admin bisa mencatat langsung di web.",
                  monthModes: {},
                  monthUpdatedAt: {},
                  itemVersions: {},
                  lockedItems: {},
                  lockedPrices: {},
                  movementNotes: {},
                };
              }
              fail("Metadata item web stok", fallbackItems.error.message);
            }
            itemRows = (fallbackItems.data ?? []) as unknown as typeof itemRows;
            const total = fallbackItems.count ?? itemRows.length;
            if (itemRows.length >= PAGE && total > PAGE) {
              const rest = await Promise.all(
                Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) =>
                  buildItemMetaQuery("period_month, item_code, version", false).range((i + 1) * PAGE, (i + 2) * PAGE - 1),
                ),
              );
              for (const r of rest) {
                if (r.error) fail("Metadata item web stok", r.error.message);
                itemRows.push(...((r.data ?? []) as unknown as typeof itemRows));
              }
            }
          } else {
            fail("Metadata item web stok", firstItemsWithLock.error.message);
          }
        } else {
          itemRows = (firstItemsWithLock.data ?? []) as unknown as typeof itemRows;
          const total = firstItemsWithLock.count ?? itemRows.length;
          if (itemRows.length >= PAGE && total > PAGE) {
            const rest = await Promise.all(
              Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) =>
                buildItemMetaQuery("period_month, item_code, version, opening_locked, price_locked", false).range(
                  (i + 1) * PAGE,
                  (i + 2) * PAGE - 1,
                ),
              ),
            );
            for (const r of rest) {
              if (r.error) fail("Metadata item web stok", r.error.message);
              itemRows.push(...((r.data ?? []) as unknown as typeof itemRows));
            }
          }
        }

      // Ambil catatan transaksi + penginput untuk bulan web (berpaginasi penuh) dan khusus baris `out_vhp`
      // pada bulan arsip/baca-saja (`sheet`) via indeks `(property_id, store, period_month, movement_kind)`
      // agar catatan `dari menu ...` tidak pernah hilang bila bulan diarsipkan.
      type WebMoveNoteRow = {
        id: string;
        period_month?: string | null;
        movement_date?: string | null;
        item_code?: string | null;
        location?: string | null;
        note?: string | null;
        created_at?: string | null;
        created_by?: string | null;
        movement_kind?: string | null;
        vhp_source_hash?: string | null;
      };
      const moveFullCols =
        "id, period_month, movement_date, item_code, location, note, created_at, created_by, movement_kind, vhp_source_hash";
      const moveLegacyCols = "id, note, created_at, created_by";
      let moveRows: WebMoveNoteRow[] = [];
      let missing0112Moves = false;
      if (webMonthList.length > 0) {
        const firstMoves = await supabase
          .from("sheet_hk_movements")
          .select(moveFullCols, { count: "exact" })
          .eq("property_id", propertyId)
          .eq("store", store)
          .in("period_month", webMonthList)
          .order("id", { ascending: true })
          .range(0, PAGE - 1);

        if (firstMoves.error) {
          if (isMissing0112Schema(firstMoves.error)) {
            missing0112Moves = true;
            moveRows = await fetchPaged<WebMoveNoteRow>("Catatan pergerakan web stok", (from, to) =>
              supabase
                .from("sheet_hk_movements")
                .select(moveLegacyCols, { count: "exact" })
                .eq("property_id", propertyId)
                .eq("store", store)
                .in("period_month", webMonthList)
                .order("id", { ascending: true })
                .range(from, to),
            );
          } else {
            fail("Catatan pergerakan web stok", firstMoves.error.message);
          }
        } else {
          moveRows = [...((firstMoves.data ?? []) as unknown as WebMoveNoteRow[])];
          const totalMoves = firstMoves.count ?? moveRows.length;
          if (moveRows.length >= PAGE && totalMoves > PAGE) {
            const restMoves = await Promise.all(
              Array.from({ length: Math.ceil(totalMoves / PAGE) - 1 }, (_, i) =>
                supabase
                  .from("sheet_hk_movements")
                  .select(moveFullCols)
                  .eq("property_id", propertyId)
                  .eq("store", store)
                  .in("period_month", webMonthList)
                  .order("id", { ascending: true })
                  .range((i + 1) * PAGE, (i + 2) * PAGE - 1),
              ),
            );
            for (const r of restMoves) {
              if (r.error) fail("Catatan pergerakan web stok", r.error.message);
              moveRows.push(...((r.data ?? []) as unknown as WebMoveNoteRow[]));
            }
          }
        }
      }

      if (sheetMonthList.length > 0 && !missing0112Moves) {
        const firstArchiveVhp = await supabase
          .from("sheet_hk_movements")
          .select(moveFullCols, { count: "exact" })
          .eq("property_id", propertyId)
          .eq("store", store)
          .eq("movement_kind", "out_vhp")
          .in("period_month", sheetMonthList)
          .order("id", { ascending: true })
          .range(0, PAGE - 1);

        if (firstArchiveVhp.error) {
          if (!isMissing0112Schema(firstArchiveVhp.error)) {
            fail("Catatan OUT Kasir arsip stok", firstArchiveVhp.error.message);
          }
        } else {
          const archiveRows = [...((firstArchiveVhp.data ?? []) as unknown as WebMoveNoteRow[])];
          const totalArchive = firstArchiveVhp.count ?? archiveRows.length;
          if (archiveRows.length >= PAGE && totalArchive > PAGE) {
            const restArchive = await Promise.all(
              Array.from({ length: Math.ceil(totalArchive / PAGE) - 1 }, (_, i) =>
                supabase
                  .from("sheet_hk_movements")
                  .select(moveFullCols)
                  .eq("property_id", propertyId)
                  .eq("store", store)
                  .eq("movement_kind", "out_vhp")
                  .in("period_month", sheetMonthList)
                  .order("id", { ascending: true })
                  .range((i + 1) * PAGE, (i + 2) * PAGE - 1),
              ),
            );
            for (const r of restArchive) {
              if (r.error) fail("Catatan OUT Kasir arsip stok", r.error.message);
              archiveRows.push(...((r.data ?? []) as unknown as WebMoveNoteRow[]));
            }
          }
          if (archiveRows.length > 0) {
            const seenIds = new Set(moveRows.map((m) => m.id));
            for (const row of archiveRows) {
              if (!seenIds.has(row.id)) {
                seenIds.add(row.id);
                moveRows.push(row);
              }
            }
          }
        }
      }

      // Perkaya catatan `out_vhp` dengan nama menu terjual dari `vhp_pos_daily_consumption` (baca-saja)
      // agar baris lama sebelum sinkron berikutnya serta bulan baca-saja langsung menampilkan `dari menu ...`.
      type PosConsNoteRow = {
        posted_movement_id?: string | null;
        source_hash?: string | null;
        sale_date?: string | null;
        item_code?: string | null;
        outlet_name: string;
        menu_breakdown: unknown;
      };
      const posByMovementId = new Map<string, PosConsNoteRow>();
      const posBySourceHash = new Map<string, PosConsNoteRow>();
      const posByDateItemOutlet = new Map<string, PosConsNoteRow | null>();
      const buildDateItemOutletKey = (
        dateRaw: string | null | undefined,
        codeRaw: string | null | undefined,
        outletRaw: string | null | undefined,
      ): string | null => {
        const d = dateRaw?.trim().slice(0, 10) ?? "";
        const c = normalizeVhpArticleCode(codeRaw ?? "");
        const o = (outletRaw ?? "").trim().replace(/^POS\s+/i, "").replace(/\s+/g, " ").toLowerCase();
        if (!d || !c || !o) return null;
        return `${d}|${c}|${o}`;
      };
      const vhpOutMonths = [
        ...new Set(
          moveRows
            .filter((mv) => mv.movement_kind === "out_vhp")
            .map((mv) => mv.period_month)
            .filter((pm): pm is string => typeof pm === "string" && pm.length > 0),
        ),
      ];
      if (vhpOutMonths.length > 0 || moveRows.some((mv) => mv.movement_kind === "out_vhp")) {
        const targetMonths = vhpOutMonths.length > 0 ? vhpOutMonths : webMonthList;
        const consCols = "posted_movement_id, source_hash, sale_date, item_code, outlet_name, menu_breakdown";
        const firstCons = await supabase
          .from("vhp_pos_daily_consumption")
          .select(consCols, { count: "exact" })
          .eq("property_id", propertyId)
          .eq("target_store", store)
          .in("period_month", targetMonths)
          .order("id", { ascending: true })
          .range(0, PAGE - 1);

        if (firstCons.error) {
          if (!isMissingPosConsumptionTable(firstCons.error)) {
            fail("Konsumsi resep POS VHP", firstCons.error.message);
          }
        } else {
          const consRows = [...((firstCons.data ?? []) as unknown as PosConsNoteRow[])];
          const totalCons = firstCons.count ?? consRows.length;
          if (consRows.length >= PAGE && totalCons > PAGE) {
            const restCons = await Promise.all(
              Array.from({ length: Math.ceil(totalCons / PAGE) - 1 }, (_, i) =>
                supabase
                  .from("vhp_pos_daily_consumption")
                  .select(consCols)
                  .eq("property_id", propertyId)
                  .eq("target_store", store)
                  .in("period_month", targetMonths)
                  .order("id", { ascending: true })
                  .range((i + 1) * PAGE, (i + 2) * PAGE - 1),
              ),
            );
            for (const r of restCons) {
              if (r.error) fail("Konsumsi resep POS VHP", r.error.message);
              consRows.push(...((r.data ?? []) as unknown as PosConsNoteRow[]));
            }
          }
          for (const c of consRows) {
            if (c.posted_movement_id) posByMovementId.set(c.posted_movement_id, c);
            if (c.source_hash) posBySourceHash.set(c.source_hash, c);
            const fallbackKey = buildDateItemOutletKey(c.sale_date, c.item_code, c.outlet_name);
            if (fallbackKey) {
              posByDateItemOutlet.set(fallbackKey, posByDateItemOutlet.has(fallbackKey) ? null : c);
            }
          }
        }
      }

      const actorUserIds = [
        ...new Set(
          moveRows
            .map((mv) => mv.created_by)
            .filter((uid): uid is string => typeof uid === "string" && uid.length > 0),
        ),
      ];
      const actorByUserId = new Map<string, string>();
      if (actorUserIds.length > 0) {
        const actorQueries = await Promise.all(
          actorUserIds.map((uid) =>
            supabase
              .from("sheet_audit_logs")
              .select("actor_user_id, actor_username")
              .eq("property_id", propertyId)
              .eq("actor_user_id", uid)
              .not("actor_username", "is", null)
              .limit(1),
          ),
        );
        for (const res of actorQueries) {
          if (res.error) continue;
          const row = (res.data ?? [])[0] as
            | { actor_user_id?: string | null; actor_username?: string | null }
            | undefined;
          if (row?.actor_user_id && row.actor_username) {
            actorByUserId.set(row.actor_user_id, row.actor_username);
          }
        }
      }

      const itemVersions: Record<string, number> = {};
      const lockedItems: Record<string, boolean> = {};
      const lockedPrices: Record<string, boolean> = {};
      for (const it of itemRows) {
        const key = `${it.period_month}|${it.item_code}`;
        itemVersions[key] = Number(it.version ?? 1);
        if (it.opening_locked) lockedItems[key] = true;
        if (it.price_locked) lockedPrices[key] = true;
      }

      const movementNotes: StoreWebMeta["movementNotes"] = {};
      for (const mv of moveRows) {
        let resolvedNote = mv.note ?? null;
        let fullPosNote: string | undefined;
        if (mv.movement_kind === "out_vhp") {
          const fallbackKey = buildDateItemOutletKey(mv.movement_date, mv.item_code, mv.location);
          const fallbackMatch = fallbackKey ? (posByDateItemOutlet.get(fallbackKey) ?? undefined) : undefined;
          const cons =
            posByMovementId.get(mv.id) ??
            (mv.vhp_source_hash ? posBySourceHash.get(mv.vhp_source_hash) : undefined) ??
            fallbackMatch;
          if (cons && extractPosOutMenuNames(cons.menu_breakdown).length > 0) {
            resolvedNote = formatVhpPosOutNote({
              outletName: cons.outlet_name,
              menuBreakdown: cons.menu_breakdown,
            });
            const untruncated = formatVhpPosOutNote({
              outletName: cons.outlet_name,
              menuBreakdown: cons.menu_breakdown,
              maxLength: null,
            });
            if (untruncated !== resolvedNote) {
              fullPosNote = untruncated;
            }
          }
        }
        movementNotes[mv.id] = {
          note: resolvedNote,
          created_at: mv.created_at ?? null,
          actor_username: mv.created_by ? (actorByUserId.get(mv.created_by) ?? null) : null,
          ...(fullPosNote ? { pos_full_note: fullPosNote } : {}),
        };
      }

      return {
        schemaReady: true,
        monthModes,
        monthUpdatedAt,
        itemVersions,
        lockedItems,
        lockedPrices,
        movementNotes,
      };
    },
  });
  },
);

/** Membaca log audit permanen (append-only) untuk 1 gudang stok atau DML (migrasi 0092). */
export const getSheetAuditLogs = cache(
  async (propertyId: string, store: SheetAuditStore, limit = 200): Promise<SheetAuditLogsResult> =>
    withPropertySupabaseCache({
      propertyId,
      keyParts: ["sheets-audit-logs", store, String(limit)],
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const { data, count, error } = await supabase
          .from("sheet_audit_logs")
          .select(
            "id, module, store, period_key, action, entity_type, entity_id, item_code, item_name, actor_user_id, actor_username, actor_role, summary, change_note, before_data, after_data, created_at",
            { count: "exact" },
          )
          .eq("property_id", propertyId)
          .eq("store", store)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(limit);

        if (error) {
          if (isMissingAuditTable(error)) {
            return {
              schemaReady: false,
              schemaMessage:
                "Tabel log audit permanen belum terpasang di database ini. Jalankan migrasi 0092_sheet_audit_logs_and_guards.sql terlebih dahulu agar seluruh perubahan tercatat permanen.",
              logs: [],
              totalCount: 0,
            };
          }
          fail("Log audit stok & DML", error.message);
        }

        const logs = (data ?? []) as SheetAuditLogRow[];
        return {
          schemaReady: true,
          logs,
          totalCount: count ?? logs.length,
        };
      },
    }),
);

/** Membaca status mode web per lembar DML dan versi OCC baris DML (migrasi 0091). */
export const getDmlWebMeta = cache(async (propertyId: string, sheetName?: string): Promise<DmlWebMeta> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-dml-web-meta", sheetName ?? "all"],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const firstSheets = await supabase
        .from("sheet_dml_sheets")
        .select("sheet_name, input_mode, updated_at", { count: "exact" })
        .eq("property_id", propertyId)
        .order("sheet_name", { ascending: true })
        .range(0, PAGE - 1);

      if (firstSheets.error) {
        if (isMissingWebStockSchema(firstSheets.error)) {
          return {
            schemaReady: false,
            schemaMessage:
              "Kolom dan fungsi input web DML serta hapus barang belum terpasang di database ini. Jalankan migrasi 0091_web_dml_and_delete_stock_item.sql terlebih dahulu.",
            sheetModes: {},
            sheetUpdatedAt: {},
            lineVersions: {},
          };
        }
        fail("Metadata input web DML", firstSheets.error.message);
      }

      const sheetMetaRows = [...((firstSheets.data ?? []) as Array<{ sheet_name: string; input_mode?: string; updated_at?: string | null }>)];
      const totalSheets = firstSheets.count ?? sheetMetaRows.length;
      if (sheetMetaRows.length >= PAGE && totalSheets > PAGE) {
        const restSheets = await Promise.all(
          Array.from({ length: Math.ceil(totalSheets / PAGE) - 1 }, (_, i) =>
            supabase
              .from("sheet_dml_sheets")
              .select("sheet_name, input_mode, updated_at")
              .eq("property_id", propertyId)
              .order("sheet_name", { ascending: true })
              .range((i + 1) * PAGE, (i + 2) * PAGE - 1),
          ),
        );
        for (const r of restSheets) {
          if (r.error) fail("Metadata input web DML", r.error.message);
          sheetMetaRows.push(
            ...((r.data ?? []) as Array<{ sheet_name: string; input_mode?: string; updated_at?: string | null }>),
          );
        }
      }

      let lineRows: Array<{ id: string; version?: number }> = [];
      if (sheetName) {
        const firstLines = await supabase
          .from("sheet_dml_lines")
          .select("id, version", { count: "exact" })
          .eq("property_id", propertyId)
          .eq("sheet_name", sheetName)
          .order("id", { ascending: true })
          .range(0, PAGE - 1);
        if (firstLines.error) {
          if (isMissingWebStockSchema(firstLines.error)) {
            return {
              schemaReady: false,
              schemaMessage:
                "Kolom dan fungsi input web DML serta hapus barang belum terpasang di database ini. Jalankan migrasi 0091_web_dml_and_delete_stock_item.sql terlebih dahulu.",
              sheetModes: {},
              sheetUpdatedAt: {},
              lineVersions: {},
            };
          }
          fail("Metadata baris web DML", firstLines.error.message);
        }
        lineRows = [...((firstLines.data ?? []) as Array<{ id: string; version?: number }>)];
        const total = firstLines.count ?? lineRows.length;
        if (lineRows.length >= PAGE && total > PAGE) {
          const rest = await Promise.all(
            Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) =>
              supabase
                .from("sheet_dml_lines")
                .select("id, version")
                .eq("property_id", propertyId)
                .eq("sheet_name", sheetName)
                .order("id", { ascending: true })
                .range((i + 1) * PAGE, (i + 2) * PAGE - 1),
            ),
          );
          for (const r of rest) {
            if (r.error) fail("Metadata baris web DML", r.error.message);
            lineRows.push(...((r.data ?? []) as Array<{ id: string; version?: number }>));
          }
        }
      }

      const sheetModes: Record<string, "sheet" | "web"> = {};
      const sheetUpdatedAt: Record<string, string | null> = {};
      for (const s of sheetMetaRows) {
        sheetModes[s.sheet_name] = s.input_mode === "web" ? "web" : "sheet";
        sheetUpdatedAt[s.sheet_name] = s.updated_at ?? null;
      }

      const lineVersions: Record<string, number> = {};
      for (const l of lineRows) {
        lineVersions[l.id] = Number(l.version ?? 1);
      }

      return {
        schemaReady: true,
        sheetModes,
        sheetUpdatedAt,
        lineVersions,
      };
    },
  }),
);

/** Membaca riwayat barang DML terbaru untuk mengisi otomatis harga, satuan, dan tempat belanja saat tambah barang. */
export const getDmlCatalogLines = cache(async (propertyId: string): Promise<DmlCatalogRow[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-dml-catalog"],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const MAX_CATALOG_ROWS = 3000;
      const first = await supabase
        .from("sheet_dml_lines")
        .select("outlet, item_code, item_name, unit, price, purchase_channel", { count: "exact" })
        .eq("property_id", propertyId)
        .order("list_date", { ascending: false })
        .order("row_no", { ascending: true })
        .order("id", { ascending: true })
        .range(0, PAGE - 1);
      if (first.error) fail("Katalog barang DML", first.error.message);
      const all = [...((first.data ?? []) as DmlCatalogRow[])];
      const targetTotal = Math.min(first.count ?? all.length, MAX_CATALOG_ROWS);
      if (all.length < PAGE || targetTotal <= PAGE) return all;

      const pages = Math.ceil(targetTotal / PAGE) - 1;
      const rest = await Promise.all(
        Array.from({ length: pages }, (_, i) =>
          supabase
            .from("sheet_dml_lines")
            .select("outlet, item_code, item_name, unit, price, purchase_channel")
            .eq("property_id", propertyId)
            .order("list_date", { ascending: false })
            .order("row_no", { ascending: true })
            .order("id", { ascending: true })
            .range((i + 1) * PAGE, Math.min((i + 2) * PAGE - 1, MAX_CATALOG_ROWS - 1)),
        ),
      );
      for (const r of rest) {
        if (r.error) fail("Katalog barang DML", r.error.message);
        all.push(...((r.data ?? []) as DmlCatalogRow[]));
      }
      return all;
    },
  }),
);

/**
 * Memantau Outgoing manual (`web_manual`) yang belum tercatat di VHP Cloud (`vhp_transfer_staging` / `vhp_sync`)
 * sesuai ADR-015 §3.2, lengkap dengan nama penginput (`created_by_username`) dan tanpa kategori terbalik "Hanya di VHP":
 * - Mulai tanggal 9 (`todayDay >= 9`): memantau bulan berjalan (`1–31`).
 * - Pada tanggal 1–8 (`todayDay < 9`): tetap memantau Outgoing manual bulan sebelumnya (mis. 28–31 Des selama masa
 *   rekonsiliasi 1–8 Jan), sambil tetap menyembunyikan Outgoing manual tgl 1–8 bulan berjalan.
 * Catatan keamanan & env: pembacaan lintas gudang berjalan melalui `withPropertySupabaseCache` (`createAdminClient()`
 * saat `SUPABASE_SECRET_KEY` terpasang) sehingga RLS PostgreSQL per gudang tetap terkunci ketat. Hanya galat skema/tabel
 * belum terpasang (`isMissing0112Schema` / `isMissingVhpOptionalTable`) yang kembali kosong; galat DB sementara dilempar
 * agar `unstable_cache` tidak menyimpan hasil gagal selama 300 detik.
 */
export const getOutgoingDay1To8DiscrepanciesForProperty = cache(
  async (
    propertyId: string,
    todayIso: string,
    allowedStores?: readonly WebStockStore[],
  ): Promise<OutgoingDay1To8Discrepancy[]> => {
    if (!isValidIsoDate(todayIso)) return [];
    const todayDay = Number(todayIso.slice(8, 10));
    if (!Number.isInteger(todayDay) || todayDay < 1) return [];

    const normalizedStores = allowedStores ? [...new Set(allowedStores.filter(isWebStockStore))].sort() : null;
    if (normalizedStores && normalizedStores.length === 0) return [];
    const normalizedSet = normalizedStores ? new Set<WebStockStore>(normalizedStores) : null;
    const coversAllWebStores =
      !normalizedSet || WEB_STOCK_STORES.every((store) => normalizedSet.has(store));

    const isPrevMonthRecon = todayDay < 9;
    let targetYm = todayIso.slice(0, 7);
    if (isPrevMonthRecon) {
      const prevMonth = previousPeriodMonthIso(todayIso);
      if (!prevMonth) return [];
      targetYm = prevMonth.slice(0, 7);
    }

    const startIso = `${targetYm}-01`;
    const endIso = monthEndIso(startIso);
    const allowedKey = coversAllWebStores ? "all" : normalizedStores!.join(",");

    return withPropertySupabaseCache({
      propertyId,
      keyParts: [
        "sheets-outgoing-day1-31-diff-v4",
        targetYm,
        isPrevMonthRecon ? "prev-recon" : "current",
        allowedKey,
      ],
      tags: [CACHE_TAGS.sheets(propertyId)],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        const toCompareRows = (rows: unknown[] | null | undefined): OutgoingCompareRow[] => {
          const out: OutgoingCompareRow[] = [];
          for (const raw of rows ?? []) {
            const r = raw as Record<string, unknown>;
            const fromStore = String(r.from_store ?? "");
            const toStore = String(r.to_store ?? "");
            if (!isWebStockStore(fromStore) || !isWebStockStore(toStore)) continue;
            const qty = Number(r.qty ?? 0);
            if (!Number.isFinite(qty) || qty <= 0) continue;
            out.push({
              transfer_date: String(r.transfer_date ?? "").slice(0, 10),
              from_store: fromStore,
              to_store: toStore,
              item_code: normalizeVhpArticleCode(String(r.item_code ?? "")),
              item_name: String(r.item_name ?? r.item_code ?? ""),
              unit: r.unit ? String(r.unit) : null,
              qty,
              doc_no: r.doc_no ? String(r.doc_no) : null,
              source: r.source ? String(r.source) : null,
              created_by_username: r.created_by_username ? String(r.created_by_username) : null,
            });
          }
          return out;
        };

        const postedRaw = await fetchPaged<Record<string, unknown>>(
          "Outgoing bulan berjalan",
          (from, to) =>
            supabase
              .from("sheet_stock_transfers")
              .select("transfer_date, from_store, to_store, item_code, item_name, unit, qty, doc_no, source, created_by_username", {
                count: "exact",
              })
              .eq("property_id", propertyId)
              .eq("status", "posted")
              .is("reconciled_by_transfer_id", null)
              .gte("transfer_date", startIso)
              .lte("transfer_date", endIso)
              .order("id", { ascending: true })
              .range(from, to),
          { allowMissingSchema: isMissing0112Schema },
        );

        const manualOnly = toCompareRows(postedRaw.filter((r) => r.source === "web_manual"));
        if (manualOnly.length === 0) return [];

        const stagedRaw = await fetchPaged<Record<string, unknown>>(
          "Staging transfer VHP bulan berjalan",
          (from, to) =>
            supabase
              .from("vhp_transfer_staging")
              .select("transfer_date, from_store, to_store, item_code, item_name, unit, qty, doc_no", {
                count: "exact",
              })
              .eq("property_id", propertyId)
              .gte("transfer_date", startIso)
              .lte("transfer_date", endIso)
              .order("id", { ascending: true })
              .range(from, to),
          { allowMissingSchema: isMissingVhpOptionalTable },
        );

        const stagedRows = toCompareRows(stagedRaw);
        const vhpReference =
          stagedRows.length > 0 ? stagedRows : toCompareRows(postedRaw.filter((r) => r.source === "vhp_sync"));

        return computeOutgoingDay1To8Discrepancies({
          todayIso,
          manualTransfers: manualOnly,
          vhpTransfers: vhpReference,
          allowedStores: coversAllWebStores ? undefined : normalizedSet ?? undefined,
          maxDay: 31,
        });
      },
    });
  },
);

function isMissingVhpOptionalTable(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  // Tolak kode transient koneksi/reload PostgREST agar tidak dianggap tabel hilang.
  if (err.code === "PGRST000" || err.code === "PGRST001" || err.code === "PGRST002") return false;
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    err.code === "42703" ||
    err.code === "PGRST204" ||
    (/does not exist|could not find|schema cache/i.test(err.message ?? "") &&
      !/retrying|could not query the database/i.test(err.message ?? ""))
  );
}

/**
 * Membaca seluruh pembelian VHP pada rentang tanggal pencocokan DML (`[dateFrom, dateTo]`, bawaan H+1 s.d. H+5):
 * 1. Pembelian tutup hari dari `weekly_purchase_lines` (bernilai Rp pasti).
 * 2. Receiving hari berjalan dari `sheet_hk_movements` (`movement_kind = 'in_vhp'`) khusus tanggal/item yang belum
 *    masuk `weekly_purchase_lines`, agar pembelian hari ini langsung terlihat tanpa penghitungan ganda.
 * 3. Status sinkron terakhir stream `receiving` pada `vhp_cloud_sync_state`.
 */
export const getDmlVhpPurchasesForWindow = cache(
  async (
    propertyId: string,
    dateFrom: string,
    dateTo: string,
    lateDateTo?: string | null,
  ): Promise<DmlVhpWindowData> => {
    if (!isValidIsoDateString(dateFrom) || !isValidIsoDateString(dateTo) || dateFrom > dateTo) {
      fail("Rentang pembelian VHP DML", `Tanggal tidak valid: ${dateFrom} s.d. ${dateTo}`);
    }
    const effectiveLateDateTo =
      isValidIsoDateString(lateDateTo) && lateDateTo > dateTo ? lateDateTo : null;
    const fetchEnd = effectiveLateDateTo ?? dateTo;
    return withPropertySupabaseCache({
      propertyId,
      keyParts: ["sheets-dml-vhp-purchases-v2", dateFrom, dateTo, effectiveLateDateTo ?? ""],
      tags: [
        CACHE_TAGS.sheets(propertyId),
        CACHE_TAGS.vhpMeetings(propertyId),
        CACHE_TAGS.vhpSyncState(propertyId),
      ],
      revalidate: CACHE_TTL.sheets,
      query: async (supabase) => {
        type RawClosedRow = {
          receive_date: string;
          supplier_name: string | null;
          art_no: string | null;
          description: string;
          unit: string | null;
          qty: number;
          amount: number;
        };
        type RawLiveRow = {
          movement_date: string;
          period_month: string;
          store: string;
          item_code: string;
          qty_in: number | null;
          vhp_supplier: string | null;
          vhp_doc_no: string | null;
          vhp_delivery_note: string | null;
        };

        const [closedRows, liveRowsRes, syncStateRes] = await Promise.all([
          fetchPaged<RawClosedRow>("Pembelian VHP (weekly_purchase_lines)", (from, to) =>
            supabase
              .from("weekly_purchase_lines")
              .select("receive_date, supplier_name, art_no, description, unit, qty, amount", { count: "exact" })
              .eq("property_id", propertyId)
              .gte("receive_date", dateFrom)
              .lte("receive_date", fetchEnd)
              .order("receive_date", { ascending: true })
              .order("id", { ascending: true })
              .range(from, to),
          ),
          (async (): Promise<RawLiveRow[]> => {
            const first = await supabase
              .from("sheet_hk_movements")
              .select("movement_date, period_month, store, item_code, qty_in, vhp_supplier, vhp_doc_no, vhp_delivery_note", {
                count: "exact",
              })
              .eq("property_id", propertyId)
              .eq("movement_kind", "in_vhp")
              .gt("qty_in", 0)
              .is("reconciled_by_movement_id", null)
              .gte("movement_date", dateFrom)
              .lte("movement_date", fetchEnd)
              .order("movement_date", { ascending: true })
              .order("id", { ascending: true })
              .range(0, PAGE - 1);
            if (first.error) {
              if (isMissing0112Schema(first.error)) return [];
              fail("Receiving VHP harian", first.error.message);
            }
            const all = [...((first.data ?? []) as RawLiveRow[])];
            const total = first.count ?? all.length;
            if (all.length < PAGE || total <= PAGE) return all;
            const rest = await Promise.all(
              Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) =>
                supabase
                  .from("sheet_hk_movements")
                  .select("movement_date, period_month, store, item_code, qty_in, vhp_supplier, vhp_doc_no, vhp_delivery_note")
                  .eq("property_id", propertyId)
                  .eq("movement_kind", "in_vhp")
                  .gt("qty_in", 0)
                  .is("reconciled_by_movement_id", null)
                  .gte("movement_date", dateFrom)
                  .lte("movement_date", fetchEnd)
                  .order("movement_date", { ascending: true })
                  .order("id", { ascending: true })
                  .range((i + 1) * PAGE, (i + 2) * PAGE - 1),
              ),
            );
            for (const r of rest) {
              if (r.error) fail("Receiving VHP harian", r.error.message);
              all.push(...((r.data ?? []) as RawLiveRow[]));
            }
            return all;
          })(),
          supabase
            .from("vhp_cloud_sync_state")
            .select("last_synced_at, business_date, period_end, summary")
            .eq("property_id", propertyId)
            .eq("stream", "receiving")
            .maybeSingle(),
        ]);

        let vhpLastSyncedAt: string | null = null;
        let vhpBusinessDate: string | null = null;
        let vhpClosedMaxDate: string | null = null;
        if (!syncStateRes.error && syncStateRes.data) {
          const row = syncStateRes.data as {
            last_synced_at?: string | null;
            business_date?: string | null;
            period_end?: string | null;
            summary?: Record<string, unknown> | null;
          };
          vhpLastSyncedAt = row.last_synced_at ? String(row.last_synced_at) : null;
          vhpBusinessDate = row.business_date ? String(row.business_date).slice(0, 10) : null;
          const summaryMax =
            row.summary && typeof row.summary.max_receive_date === "string"
              ? row.summary.max_receive_date.slice(0, 10)
              : null;
          vhpClosedMaxDate = summaryMax ?? (row.period_end ? String(row.period_end).slice(0, 10) : null);
        } else if (syncStateRes.error && !isMissingVhpOptionalTable(syncStateRes.error)) {
          fail("Status sinkron VHP receiving", syncStateRes.error.message);
        }

        // Cari metadata nama & satuan hanya untuk kode artikel yang ada pada live in_vhp di luar closedRows.
        const closedDateCodes = new Set<string>();
        for (const r of closedRows) {
          const d = String(r.receive_date ?? "").slice(0, 10);
          const c = normalizeDmlArticleCode(r.art_no);
          if (d && c && Number(r.qty) > 0) closedDateCodes.add(`${d}|${c}`);
        }
        const neededLiveRows = liveRowsRes.filter((r) => {
          const d = String(r.movement_date ?? "").slice(0, 10);
          const c = normalizeDmlArticleCode(r.item_code);
          return Boolean(d && c && Number(r.qty_in ?? 0) > 0 && !closedDateCodes.has(`${d}|${c}`));
        });

        const itemMetaByCode = new Map<string, { item_name: string; unit: string | null }>();
        if (neededLiveRows.length > 0) {
          const uniqueCodes = [
            ...new Set(
              neededLiveRows
                .map((r) => normalizeDmlArticleCode(r.item_code))
                .filter((c): c is string => Boolean(c)),
            ),
          ];
          const CODE_CHUNK = 400;
          for (let i = 0; i < uniqueCodes.length; i += CODE_CHUNK) {
            const slice = uniqueCodes.slice(i, i + CODE_CHUNK);
            const masterRes = await supabase
              .from("vhp_master_items")
              .select("item_code, item_name, unit")
              .eq("property_id", propertyId)
              .in("item_code", slice);
            if (masterRes.error) {
              if (!isMissingVhpOptionalTable(masterRes.error)) {
                fail("Master barang VHP untuk DML", masterRes.error.message);
              }
              break;
            }
            for (const m of (masterRes.data ?? []) as Array<{
              item_code: string;
              item_name: string;
              unit: string | null;
            }>) {
              const norm = normalizeDmlArticleCode(m.item_code);
              if (norm) {
                itemMetaByCode.set(norm, {
                  item_name: String(m.item_name ?? norm).trim() || norm,
                  unit: m.unit ? String(m.unit).trim() || null : null,
                });
              }
            }
          }

          // Fallback ke sheet_hk_items untuk kode yang belum ditemukan di vhp_master_items (penuh per chunk).
          const stillMissing = uniqueCodes.filter((c) => !itemMetaByCode.has(c));
          if (stillMissing.length > 0) {
            const periodMonths = [...new Set(neededLiveRows.map((r) => String(r.period_month).slice(0, 10)))];
            for (let i = 0; i < stillMissing.length; i += CODE_CHUNK) {
              const slice = stillMissing.slice(i, i + CODE_CHUNK);
              const hkRes = await supabase
                .from("sheet_hk_items")
                .select("item_code, item_name, unit")
                .eq("property_id", propertyId)
                .in("period_month", periodMonths)
                .in("item_code", slice);
              if (hkRes.error) break;
              for (const it of (hkRes.data ?? []) as Array<{
                item_code: string;
                item_name: string;
                unit: string | null;
              }>) {
                const norm = normalizeDmlArticleCode(it.item_code);
                if (norm && !itemMetaByCode.has(norm)) {
                  itemMetaByCode.set(norm, {
                    item_name: String(it.item_name ?? norm).trim() || norm,
                    unit: it.unit ? String(it.unit).trim() || null : null,
                  });
                }
              }
            }
          }
        }

        const closedInputs: ClosedVhpPurchaseInput[] = closedRows.map((r) => ({
          receive_date: String(r.receive_date).slice(0, 10),
          supplier_name: r.supplier_name ? String(r.supplier_name) : null,
          art_no: r.art_no ? String(r.art_no) : null,
          description: String(r.description ?? ""),
          unit: r.unit ? String(r.unit) : null,
          qty: Number(r.qty ?? 0),
          amount: Number(r.amount ?? 0),
        }));

        const liveInputs: LiveVhpReceivingInput[] = neededLiveRows.map((r) => {
          const code = normalizeDmlArticleCode(r.item_code) ?? String(r.item_code);
          const meta = itemMetaByCode.get(code);
          return {
            movement_date: String(r.movement_date).slice(0, 10),
            item_code: code,
            item_name: meta?.item_name ?? code,
            unit: meta?.unit ?? null,
            qty_in: Number(r.qty_in ?? 0),
            vhp_supplier: r.vhp_supplier ? String(r.vhp_supplier) : null,
            vhp_doc_no: r.vhp_doc_no ? String(r.vhp_doc_no) : null,
            vhp_delivery_note: r.vhp_delivery_note ? String(r.vhp_delivery_note) : null,
          };
        });

        const mergedRows = mergeVhpPurchaseSources(closedInputs, liveInputs);
        const rows = mergedRows.filter((r) => r.receive_date >= dateFrom && r.receive_date <= dateTo);
        const lateRows = effectiveLateDateTo
          ? mergedRows.filter((r) => r.receive_date > dateTo && r.receive_date <= effectiveLateDateTo)
          : [];
        const lateTrackingFrom = effectiveLateDateTo ? shiftIsoDate(dateTo, 1) : null;

        return {
          dateFrom,
          dateTo,
          rows,
          lateTrackingFrom,
          lateTrackingTo: effectiveLateDateTo,
          lateRows,
          vhpLastSyncedAt,
          vhpBusinessDate,
          vhpClosedMaxDate,
        };
      },
    });
  },
);
