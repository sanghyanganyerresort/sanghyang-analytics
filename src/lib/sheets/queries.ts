import "server-only";
import { cache } from "react";
import { withPropertySupabaseCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import type { DmlOutletTotal } from "./dml-parser";
import type { SheetSource, StockStore } from "./source";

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
  item_code: string;
  item_name: string;
  unit: string | null;
  stock_awal: number | null;
  total_in: number | null;
  total_out: number | null;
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
}

export interface StoreWebMeta {
  schemaReady: boolean;
  schemaMessage?: string;
  monthModes: Record<string, "sheet" | "web">;
  monthUpdatedAt: Record<string, string | null>;
  itemVersions: Record<string, number>;
  movementNotes: Record<string, { note: string | null; created_at: string | null }>;
}

const PAGE = 1000;

function fail(what: string, message: string): never {
  throw new Error(`${what} gagal dibaca: ${message}`);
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
    query: async (supabase) => {
      const { data, error } = await supabase
        .from("sheet_dml_sheets")
        .select("sheet_name, list_date, total_request, sheet_grand_total, line_count, outlets, warnings")
        .eq("property_id", propertyId)
        .order("list_date", { ascending: false });
      if (error) fail("Daftar sheet DML", error.message);
      return (data ?? []) as DmlSheetSummary[];
    },
  }),
);

export const getDmlLines = cache(async (propertyId: string, sheetName: string): Promise<DmlLineRow[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-dml-lines", sheetName],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const { data, error } = await supabase
        .from("sheet_dml_lines")
        .select("id, row_no, outlet, item_code, item_name, unit, price, soh, qty_req, total, purchase_channel, note")
        .eq("property_id", propertyId)
        .eq("sheet_name", sheetName)
        .order("row_no", { ascending: true })
        .limit(5000);
      if (error) fail("Baris DML", error.message);
      return (data ?? []) as DmlLineRow[];
    },
  }),
);

export const getDmlMrLines = cache(async (propertyId: string): Promise<DmlMrLineRow[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-dml-mr-lines"],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const { data, error } = await supabase
        .from("sheet_dml_lines")
        .select("sheet_name, purchase_channel, total")
        .eq("property_id", propertyId)
        .eq("outlet", "MR")
        .limit(5000);
      if (error) fail("Baris DML seksi MR", error.message);
      return (data ?? []) as DmlMrLineRow[];
    },
  }),
);

/** Items of one stock store ("hk" unless asked); every store lives in the sheet_hk_* tables (migration 0088). */
export const getHkItems = cache(async (propertyId: string, store: StockStore = "hk"): Promise<HkItemRow[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-hk-items", store],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const { data, error } = await supabase
        .from("sheet_hk_items")
        .select("period_month, item_code, item_name, unit, stock_awal, total_in, total_out, stock_akhir, average_price, stock_value")
        .eq("property_id", propertyId)
        .eq("store", store)
        .order("period_month", { ascending: true })
        .order("stock_value", { ascending: false, nullsFirst: false })
        .limit(20000);
      if (error) fail("Item HK", error.message);
      return (data ?? []) as HkItemRow[];
    },
  }),
);

/** A month of daily movements can pass PostgREST's 1000-row page; fetch remaining pages in parallel using exact count. */
export const getHkMovements = cache(async (propertyId: string, store: StockStore = "hk"): Promise<HkMovementRow[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-hk-movements", store],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const page = (from: number, to: number) =>
        supabase
          .from("sheet_hk_movements")
          .select("id, period_month, movement_date, item_code, day, qty_in, qty_out, location", { count: "exact" })
          .eq("property_id", propertyId)
          .eq("store", store)
          .order("id", { ascending: true })
          .range(from, to);

      const first = await page(0, PAGE - 1);
      if (first.error) fail("Pergerakan HK", first.error.message);
      const all = [...((first.data ?? []) as HkMovementRow[])];
      const total = first.count ?? all.length;
      if (all.length < PAGE || total <= PAGE) return all;

      const rest = await Promise.all(
        Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, i) => page((i + 1) * PAGE, (i + 2) * PAGE - 1)),
      );
      for (const r of rest) {
        if (r.error) fail("Pergerakan HK", r.error.message);
        all.push(...((r.data ?? []) as HkMovementRow[]));
      }
      return all;
    },
  }),
);

function isMissingWebStockSchema(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  return (
    err.code === "42703" ||
    err.code === "PGRST204" ||
    /input_mode|version|note/i.test(err.message ?? "") && /does not exist|could not find the/i.test(err.message ?? "")
  );
}

/** Membaca status mode web per bulan, versi OCC barang, dan catatan transaksi (migrasi 0090). */
export const getStoreWebMeta = cache(async (propertyId: string, store: StockStore = "hk"): Promise<StoreWebMeta> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["sheets-store-web-meta", store],
    tags: [CACHE_TAGS.sheets(propertyId)],
    revalidate: CACHE_TTL.sheets,
    query: async (supabase) => {
      const [monthsRes, itemsRes, movesRes] = await Promise.all([
        supabase
          .from("sheet_hk_months")
          .select("period_month, input_mode, updated_at")
          .eq("property_id", propertyId)
          .eq("store", store),
        supabase
          .from("sheet_hk_items")
          .select("period_month, item_code, version")
          .eq("property_id", propertyId)
          .eq("store", store)
          .limit(20000),
        supabase
          .from("sheet_hk_movements")
          .select("id, note, created_at")
          .eq("property_id", propertyId)
          .eq("store", store)
          .limit(20000),
      ]);

      const firstErr = monthsRes.error ?? itemsRes.error ?? movesRes.error;
      if (firstErr) {
        if (isMissingWebStockSchema(firstErr)) {
          return {
            schemaReady: false,
            schemaMessage:
              "Kolom dan fungsi input stok web belum terpasang di database ini. Jalankan migrasi 0090_hk_web_stock_input.sql terlebih dahulu agar admin bisa mencatat langsung di web.",
            monthModes: {},
            monthUpdatedAt: {},
            itemVersions: {},
            movementNotes: {},
          };
        }
        fail("Metadata input web stok", firstErr.message);
      }

      const monthModes: Record<string, "sheet" | "web"> = {};
      const monthUpdatedAt: Record<string, string | null> = {};
      for (const m of (monthsRes.data ?? []) as Array<{ period_month: string; input_mode?: string; updated_at?: string | null }>) {
        monthModes[m.period_month] = m.input_mode === "web" ? "web" : "sheet";
        monthUpdatedAt[m.period_month] = m.updated_at ?? null;
      }

      const itemVersions: Record<string, number> = {};
      for (const it of (itemsRes.data ?? []) as Array<{ period_month: string; item_code: string; version?: number }>) {
        itemVersions[`${it.period_month}|${it.item_code}`] = Number(it.version ?? 1);
      }

      const movementNotes: Record<string, { note: string | null; created_at: string | null }> = {};
      for (const mv of (movesRes.data ?? []) as Array<{ id: string; note?: string | null; created_at?: string | null }>) {
        movementNotes[mv.id] = { note: mv.note ?? null, created_at: mv.created_at ?? null };
      }

      return {
        schemaReady: true,
        monthModes,
        monthUpdatedAt,
        itemVersions,
        movementNotes,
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
      const sheetsQuery = supabase
        .from("sheet_dml_sheets")
        .select("sheet_name, input_mode, updated_at")
        .eq("property_id", propertyId);

      const linesQuery = sheetName
        ? supabase
            .from("sheet_dml_lines")
            .select("id, version")
            .eq("property_id", propertyId)
            .eq("sheet_name", sheetName)
            .limit(5000)
        : Promise.resolve({ data: [], error: null });

      const [sheetsRes, linesRes] = await Promise.all([sheetsQuery, linesQuery]);
      const firstErr = sheetsRes.error ?? linesRes.error;
      if (firstErr) {
        if (isMissingWebStockSchema(firstErr)) {
          return {
            schemaReady: false,
            schemaMessage:
              "Kolom dan fungsi input web DML serta hapus barang belum terpasang di database ini. Jalankan migrasi 0091_web_dml_and_delete_stock_item.sql terlebih dahulu.",
            sheetModes: {},
            sheetUpdatedAt: {},
            lineVersions: {},
          };
        }
        fail("Metadata input web DML", firstErr.message);
      }

      const sheetModes: Record<string, "sheet" | "web"> = {};
      const sheetUpdatedAt: Record<string, string | null> = {};
      for (const s of (sheetsRes.data ?? []) as Array<{ sheet_name: string; input_mode?: string; updated_at?: string | null }>) {
        sheetModes[s.sheet_name] = s.input_mode === "web" ? "web" : "sheet";
        sheetUpdatedAt[s.sheet_name] = s.updated_at ?? null;
      }

      const lineVersions: Record<string, number> = {};
      for (const l of (linesRes.data ?? []) as Array<{ id: string; version?: number }>) {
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
      const { data, error } = await supabase
        .from("sheet_dml_lines")
        .select("outlet, item_code, item_name, unit, price, purchase_channel")
        .eq("property_id", propertyId)
        .order("list_date", { ascending: false })
        .order("row_no", { ascending: true })
        .limit(3000);
      if (error) fail("Katalog barang DML", error.message);
      return (data ?? []) as DmlCatalogRow[];
    },
  }),
);
