import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("react", () => ({
  cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const cacheCapture = vi.hoisted(() => ({
  client: null as unknown,
  lastKeyParts: [] as string[],
}));

vi.mock("@/lib/cache/cached", () => ({
  withPropertySupabaseCache: async <T,>(opts: {
    keyParts: readonly string[];
    query: (supabase: unknown) => Promise<T>;
  }) => {
    cacheCapture.lastKeyParts = [...opts.keyParts];
    return opts.query(cacheCapture.client);
  },
}));

import { ALL_DATA_SHEET_STOCK_STORES } from "@/lib/auth/capabilities";
import { getOutgoingDay1To8DiscrepanciesForProperty, getStoreWebMeta } from "./queries";

function createWebMetaSupabaseMock(opts: {
  months?: Array<{ period_month: string; input_mode: string; updated_at?: string | null }>;
  items?: Array<{ period_month: string; item_code: string; version?: number; opening_locked?: boolean; price_locked?: boolean }>;
  movements?: Array<{
    id: string;
    period_month?: string;
    movement_date?: string;
    item_code?: string;
    location?: string | null;
    note?: string | null;
    created_at?: string | null;
    created_by?: string | null;
    movement_kind?: string | null;
    vhp_source_hash?: string | null;
  }>;
  posConsumptions?: Array<{
    posted_movement_id?: string | null;
    source_hash?: string | null;
    period_month?: string;
    sale_date?: string;
    item_code?: string;
    outlet_name: string;
    menu_breakdown: unknown;
  }>;
  posConsumptionError?: { code?: string; message: string } | null;
  movementsMissing0112?: boolean;
}) {
  const queriedTables: string[] = [];
  const consumptionRanges: Array<{ from: number; to: number }> = [];

  const client = {
    from: (table: string) => {
      queriedTables.push(table);
      let selectedCols = "";
      let limitVal: number | null = null;
      const eqFilters = new Map<string, unknown>();
      const inFilters = new Map<string, readonly unknown[]>();

      const applyFilters = <T extends Record<string, unknown>>(rows: readonly T[]): T[] =>
        rows.filter((row) => {
          for (const [col, val] of eqFilters) {
            if (col === "property_id" || col === "store" || col === "target_store") continue;
            if (row[col] !== undefined && row[col] !== val) return false;
          }
          for (const [col, vals] of inFilters) {
            if (row[col] !== undefined && !vals.includes(row[col])) return false;
          }
          return true;
        });

      const execute = async (from?: number, to?: number) => {
        if (table === "sheet_hk_months") {
          return { data: opts.months ?? [], count: (opts.months ?? []).length, error: null };
        }
        if (table === "sheet_hk_items") {
          const rows = applyFilters((opts.items ?? []) as Record<string, unknown>[]);
          const slice = from !== undefined && to !== undefined ? rows.slice(from, to + 1) : rows;
          return { data: slice, count: rows.length, error: null };
        }
        if (table === "sheet_hk_movements") {
          if (opts.movementsMissing0112 && selectedCols.includes("movement_kind")) {
            return {
              data: null,
              count: null,
              error: { code: "42703", message: 'column sheet_hk_movements.movement_kind does not exist' },
            };
          }
          const rows = applyFilters((opts.movements ?? []) as Record<string, unknown>[]);
          const slice = from !== undefined && to !== undefined ? rows.slice(from, to + 1) : rows;
          return { data: slice, count: rows.length, error: null };
        }
        if (table === "vhp_pos_daily_consumption") {
          if (from !== undefined && to !== undefined) {
            consumptionRanges.push({ from, to });
          }
          if (opts.posConsumptionError) {
            return { data: null, count: null, error: opts.posConsumptionError };
          }
          const rows = applyFilters((opts.posConsumptions ?? []) as Record<string, unknown>[]);
          const slice = from !== undefined && to !== undefined ? rows.slice(from, to + 1) : rows;
          return { data: slice, count: rows.length, error: null };
        }
        if (table === "sheet_audit_logs") {
          return { data: limitVal ? [] : [], count: 0, error: null };
        }
        return { data: [], count: 0, error: null };
      };

      const builder = {
        select: (cols: string) => {
          selectedCols = cols;
          return builder;
        },
        eq: (col: string, val: unknown) => {
          eqFilters.set(col, val);
          return builder;
        },
        in: (col: string, vals: readonly unknown[]) => {
          inFilters.set(col, vals);
          return builder;
        },
        not: () => builder,
        order: () => builder,
        limit: (n: number) => {
          limitVal = n;
          return execute();
        },
        range: (from: number, to: number) => execute(from, to),
        then: (
          resolve: (value: unknown) => unknown,
          reject?: (reason: unknown) => unknown,
        ) => execute().then(resolve, reject),
      };
      return builder;
    },
  };

  return { client, queriedTables, consumptionRanges };
}

describe("getStoreWebMeta (pengayaan catatan OUT Kasir VHP dengan nama menu terjual)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheCapture.lastKeyParts = [];
  });

  it("memperkaya catatan lama '1 menu' pada out_vhp menjadi 'dari menu {nama_menu}' (via posted_movement_id & fallback source_hash) tanpa menyentuh catatan manual atau Breakfast FIT & Banquet", async () => {
    const manyMenus = Array.from({ length: 22 }, (_, i) => ({
      artNo: 1000 + i,
      itemName: `Menu Sunset Spesial #${String(i + 1).padStart(2, "0")}`,
      recipeNo: 9000 + i,
      qtySold: 22 - i,
      qtyConsumed: (22 - i) * 0.05,
      cogs: (22 - i) * 1000,
    }));

    const mock = createWebMetaSupabaseMock({
      months: [{ period_month: "2026-12-01", input_mode: "web", updated_at: "2026-12-22T03:00:00Z" }],
      movements: [
        {
          id: "mov-vhp-1",
          period_month: "2026-12-01",
          note: "OUT otomatis resep POS (d'Bar Karaoke & DBC, 1 menu)",
          created_at: "2026-12-19T14:00:00Z",
          movement_kind: "out_vhp",
          vhp_source_hash: "hash-water",
        },
        {
          id: "mov-vhp-hash-only",
          period_month: "2026-12-01",
          note: "OUT otomatis resep POS (d'Bar Karaoke & DBC, 1 menu)",
          created_at: "2026-12-19T14:05:00Z",
          movement_kind: "out_vhp",
          vhp_source_hash: "hash-bacardi",
        },
        {
          id: "mov-vhp-many",
          period_month: "2026-12-01",
          note: "OUT otomatis resep POS (Sunset Grill, 22 menu)",
          created_at: "2026-12-19T14:10:00Z",
          movement_kind: "out_vhp",
          vhp_source_hash: "hash-gula",
        },
        {
          id: "mov-vhp-empty-breakdown",
          period_month: "2026-12-01",
          note: "OUT otomatis resep POS (d'Bar Karaoke & DBC, 1 menu)",
          created_at: "2026-12-19T14:12:00Z",
          movement_kind: "out_vhp",
          vhp_source_hash: "hash-empty",
        },
        {
          id: "mov-manual-staff",
          period_month: "2026-12-01",
          note: "Dipakai untuk acara VIP",
          created_at: "2026-12-19T15:00:00Z",
          movement_kind: "out_usage",
        },
        {
          id: "mov-breakfast",
          period_month: "2026-12-01",
          note: "Breakfast FIT 40 pax",
          created_at: "2026-12-19T08:00:00Z",
          movement_kind: "out_manual_menu",
        },
      ],
      posConsumptions: [
        {
          posted_movement_id: "mov-vhp-1",
          source_hash: "hash-water",
          outlet_name: "d'Bar Karaoke & DBC",
          menu_breakdown: [
            { artNo: 5108, itemName: "Mineral Water 330ml", recipeNo: 803007, qtySold: 10, qtyConsumed: 10, cogs: 13226 },
          ],
        },
        {
          posted_movement_id: null,
          source_hash: "hash-bacardi",
          outlet_name: "d'Bar Karaoke & DBC",
          menu_breakdown: [
            { artNo: 6102, itemName: "Bacardi Cola", recipeNo: 804010, qtySold: 1, qtyConsumed: 0.02, cogs: 7500 },
          ],
        },
        {
          posted_movement_id: "mov-vhp-many",
          source_hash: "hash-gula",
          outlet_name: "Sunset Grill",
          menu_breakdown: manyMenus,
        },
        {
          posted_movement_id: "mov-vhp-empty-breakdown",
          source_hash: "hash-empty",
          outlet_name: "d'Bar Karaoke & DBC",
          menu_breakdown: [],
        },
      ],
    });

    cacheCapture.client = mock.client;
    const meta = await getStoreWebMeta("11111111-1111-4111-8111-111111111111", "bar");

    expect(cacheCapture.lastKeyParts).toEqual(["sheets-store-web-meta-v3", "bar"]);
    expect(meta.movementNotes["mov-vhp-1"]?.note).toBe(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)",
    );
    expect(meta.movementNotes["mov-vhp-1"]?.pos_full_note).toBeUndefined();

    expect(meta.movementNotes["mov-vhp-hash-only"]?.note).toBe(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Bacardi Cola)",
    );

    // Daftar panjang >300 karakter terpotong rapi di note, dan daftar lengkap tersedia di pos_full_note.
    expect(meta.movementNotes["mov-vhp-many"]?.note?.length).toBeLessThanOrEqual(300);
    expect(meta.movementNotes["mov-vhp-many"]?.note).toMatch(/, \+\d+ menu lain\)$/);
    expect(meta.movementNotes["mov-vhp-many"]?.pos_full_note).toContain("Menu Sunset Spesial #22");

    // Breakdown kosong tidak merusak note lama.
    expect(meta.movementNotes["mov-vhp-empty-breakdown"]?.note).toBe(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, 1 menu)",
    );

    // Catatan manual staf dan Breakfast FIT & Banquet tidak pernah disentuh.
    expect(meta.movementNotes["mov-manual-staff"]?.note).toBe("Dipakai untuk acara VIP");
    expect(meta.movementNotes["mov-breakfast"]?.note).toBe("Breakfast FIT 40 pax");
  });

  it("tidak memanggil vhp_pos_daily_consumption bila gudang tidak memiliki mutasi out_vhp", async () => {
    const mock = createWebMetaSupabaseMock({
      months: [{ period_month: "2026-12-01", input_mode: "web" }],
      movements: [
        {
          id: "mov-hk-1",
          period_month: "2026-12-01",
          note: "Kamar 101",
          created_at: "2026-12-19T08:00:00Z",
          movement_kind: "out_usage",
        },
      ],
    });
    cacheCapture.client = mock.client;

    const meta = await getStoreWebMeta("11111111-1111-4111-8111-111111111111", "hk");
    expect(mock.queriedTables).not.toContain("vhp_pos_daily_consumption");
    expect(meta.movementNotes["mov-hk-1"]?.note).toBe("Kamar 101");
  });

  it("melakukan paginasi penuh >1000 baris vhp_pos_daily_consumption, fail-open hanya bila tabel belum ada (42P01), dan gagal cepat untuk galat DB lain", async () => {
    const pagedCons = Array.from({ length: 1050 }, (_, idx) => ({
      posted_movement_id: `mov-p-${idx}`,
      source_hash: `hash-p-${idx}`,
      outlet_name: "d'Bistro",
      menu_breakdown: [{ itemName: `Menu #${idx + 1}`, qtySold: 1, qtyConsumed: 1, cogs: 100 }],
    }));
    const mockPaged = createWebMetaSupabaseMock({
      months: [{ period_month: "2026-12-01", input_mode: "web" }],
      movements: [
        {
          id: "mov-p-1049",
          period_month: "2026-12-01",
          note: "OUT otomatis resep POS (d'Bistro, 1 menu)",
          movement_kind: "out_vhp",
          vhp_source_hash: "hash-p-1049",
        },
      ],
      posConsumptions: pagedCons,
    });
    cacheCapture.client = mockPaged.client;
    const metaPaged = await getStoreWebMeta("11111111-1111-4111-8111-111111111111", "bistro");
    expect(mockPaged.consumptionRanges).toEqual([
      { from: 0, to: 999 },
      { from: 1000, to: 1999 },
    ]);
    expect(metaPaged.movementNotes["mov-p-1049"]?.note).toBe(
      "OUT otomatis resep POS (d'Bistro, dari menu Menu #1050)",
    );

    const mockMissing = createWebMetaSupabaseMock({
      months: [{ period_month: "2026-12-01", input_mode: "web" }],
      movements: [
        {
          id: "mov-1",
          period_month: "2026-12-01",
          note: "OUT otomatis resep POS (d'Bistro, 1 menu)",
          movement_kind: "out_vhp",
        },
      ],
      posConsumptionError: { code: "42P01", message: 'relation "public.vhp_pos_daily_consumption" does not exist' },
    });
    cacheCapture.client = mockMissing.client;
    const metaMissing = await getStoreWebMeta("11111111-1111-4111-8111-111111111111", "bistro");
    expect(metaMissing.movementNotes["mov-1"]?.note).toBe(
      "OUT otomatis resep POS (d'Bistro, 1 menu)",
    );

    const mockFatal = createWebMetaSupabaseMock({
      months: [{ period_month: "2026-12-01", input_mode: "web" }],
      movements: [
        {
          id: "mov-1",
          period_month: "2026-12-01",
          note: "OUT otomatis resep POS (d'Bistro, 1 menu)",
          movement_kind: "out_vhp",
        },
      ],
      posConsumptionError: { code: "42501", message: "permission denied for table vhp_pos_daily_consumption" },
    });
    cacheCapture.client = mockFatal.client;
    await expect(
      getStoreWebMeta("11111111-1111-4111-8111-111111111111", "bistro"),
    ).rejects.toThrow(/permission denied/i);
  });

  it("tetap memperkaya out_vhp pada bulan arsip/baca-saja (input_mode='sheet') dan mendukung pencocokan cadangan unik (tanggal+kode+outlet) saat posted_movement_id & hash tidak cocok tanpa mencocokkan baris ambigu", async () => {
    const mock = createWebMetaSupabaseMock({
      months: [
        { period_month: "2026-11-01", input_mode: "sheet", updated_at: "2026-11-30T16:00:00Z" },
        { period_month: "2026-12-01", input_mode: "web", updated_at: "2026-12-22T03:00:00Z" },
      ],
      movements: [
        {
          id: "mov-sheet-archive-vhp",
          period_month: "2026-11-01",
          movement_date: "2026-11-28",
          item_code: "2200001",
          location: "POS d'Bar Karaoke & DBC",
          note: "OUT otomatis resep POS (d'Bar Karaoke & DBC, 1 menu)",
          movement_kind: "out_vhp",
          vhp_source_hash: "hash-nov-water",
        },
        {
          id: "mov-sheet-archive-legacy",
          period_month: "2026-11-01",
          movement_date: "2026-11-28",
          item_code: "2200001",
          location: "Bar",
          note: "Catatan arsip sheet",
          movement_kind: "legacy",
        },
        {
          id: "mov-unlinked-unique",
          period_month: "2026-12-01",
          movement_date: "2026-12-19",
          item_code: "2201112",
          location: "POS d'Bar Karaoke & DBC",
          note: "OUT otomatis resep POS (d'Bar Karaoke & DBC, 1 menu)",
          movement_kind: "out_vhp",
          vhp_source_hash: null,
        },
        {
          id: "mov-unlinked-ambiguous",
          period_month: "2026-12-01",
          movement_date: "2026-12-19",
          item_code: "1107003",
          location: "POS Outlet Kembar",
          note: "OUT otomatis resep POS (Outlet Kembar, 1 menu)",
          movement_kind: "out_vhp",
          vhp_source_hash: null,
        },
      ],
      posConsumptions: [
        {
          posted_movement_id: "mov-sheet-archive-vhp",
          source_hash: "hash-nov-water",
          period_month: "2026-11-01",
          sale_date: "2026-11-28",
          item_code: "2200001",
          outlet_name: "d'Bar Karaoke & DBC",
          menu_breakdown: [{ itemName: "Mineral Water 330ml", qtySold: 4, qtyConsumed: 4, cogs: 5290 }],
        },
        {
          posted_movement_id: null,
          source_hash: "hash-legacy-different",
          period_month: "2026-12-01",
          sale_date: "2026-12-19",
          item_code: "2201112",
          outlet_name: "d'Bar Karaoke & DBC",
          menu_breakdown: [{ itemName: "Bacardi Cola", qtySold: 1, qtyConsumed: 0.02, cogs: 7500 }],
        },
        {
          posted_movement_id: null,
          source_hash: "hash-ambig-1",
          period_month: "2026-12-01",
          sale_date: "2026-12-19",
          item_code: "1107003",
          outlet_name: "Outlet Kembar",
          menu_breakdown: [{ itemName: "Menu A", qtySold: 1, qtyConsumed: 1, cogs: 100 }],
        },
        {
          posted_movement_id: null,
          source_hash: "hash-ambig-2",
          period_month: "2026-12-01",
          sale_date: "2026-12-19",
          item_code: "1107003",
          outlet_name: "Outlet Kembar",
          menu_breakdown: [{ itemName: "Menu B", qtySold: 1, qtyConsumed: 1, cogs: 100 }],
        },
      ],
    });
    cacheCapture.client = mock.client;

    const meta = await getStoreWebMeta("11111111-1111-4111-8111-111111111111", "bar");
    // Bulan arsip 'sheet': out_vhp tetap diperkaya, sedangkan baris legacy non-out_vhp tidak dipindai berlebih
    expect(meta.movementNotes["mov-sheet-archive-vhp"]?.note).toBe(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)",
    );
    expect(meta.movementNotes["mov-sheet-archive-legacy"]).toBeUndefined();

    // Baris tanpa posted_movement_id & tanpa vhp_source_hash tetap cocok bila (tanggal, item_code, outlet) unik
    expect(meta.movementNotes["mov-unlinked-unique"]?.note).toBe(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Bacardi Cola)",
    );

    // Baris ambigu (2 konsumsi berbagi tanggal+kode+nama outlet identik) tidak boleh salah tempel -> pertahankan note lama
    expect(meta.movementNotes["mov-unlinked-ambiguous"]?.note).toBe(
      "OUT otomatis resep POS (Outlet Kembar, 1 menu)",
    );
  });
});

function createOutgoingDiscrepancySupabaseMock(opts: {
  transfers?: Array<Record<string, unknown>>;
  staging?: Array<Record<string, unknown>>;
  transfersError?: { code?: string; message: string } | null;
  stagingError?: { code?: string; message: string } | null;
}) {
  const queriedTables: string[] = [];
  const client = {
    from: (table: string) => {
      queriedTables.push(table);
      const execute = async () => {
        if (table === "sheet_stock_transfers") {
          if (opts.transfersError) {
            return { data: null, count: null, error: opts.transfersError };
          }
          const rows = opts.transfers ?? [];
          return { data: rows, count: rows.length, error: null };
        }
        if (table === "vhp_transfer_staging") {
          if (opts.stagingError) {
            return { data: null, count: null, error: opts.stagingError };
          }
          const rows = opts.staging ?? [];
          return { data: rows, count: rows.length, error: null };
        }
        return { data: [], count: 0, error: null };
      };
      const builder = {
        select: () => builder,
        eq: () => builder,
        is: () => builder,
        gte: () => builder,
        lte: () => builder,
        order: () => builder,
        range: () => execute(),
      };
      return builder;
    },
  };
  return { client, queriedTables };
}

describe("getOutgoingDay1To8DiscrepanciesForProperty (hardening cache key, fail-closed, dan anti cache poisoning)", () => {
  const PROP = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    vi.clearAllMocks();
    cacheCapture.lastKeyParts = [];
  });

  it("mengembalikan [] tanpa menyentuh cache/DB bila allowedStores kosong atau todayIso bukan tanggal ISO sah", async () => {
    const mock = createOutgoingDiscrepancySupabaseMock({
      transfers: [
        {
          transfer_date: "2026-12-20",
          from_store: "main",
          to_store: "hk",
          item_code: "3304007",
          item_name: "Guest Sleeper",
          unit: "Pair",
          qty: 5,
          doc_no: null,
          source: "web_manual",
          created_by_username: "yudi",
        },
      ],
    });
    cacheCapture.client = mock.client;

    expect(await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30", [])).toEqual([]);
    expect(await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "invalid-09", ["main"])).toEqual([]);
    expect(await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-02-31", ["main"])).toEqual([]);
    expect(await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30 ", ["main"])).toEqual([]);
    expect(mock.queriedTables).toEqual([]);
    expect(cacheCapture.lastKeyParts).toEqual([]);
  });

  it("menormalkan kunci cache untuk duplikat/urutan allowedStores dan menyatukan 20 gudang penuh dengan kunci 'all'", async () => {
    const mock = createOutgoingDiscrepancySupabaseMock({
      transfers: [
        {
          transfer_date: "2026-12-20",
          from_store: "dbc",
          to_store: "bar",
          item_code: "2201126",
          item_name: "Tequilla Jose Cuervo",
          unit: "Btl",
          qty: 2,
          doc_no: null,
          source: "web_manual",
          created_by_username: "fadli",
        },
      ],
      staging: [],
    });
    cacheCapture.client = mock.client;

    await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30", ["main", "kitchen", "main"]);
    const keyDup = [...cacheCapture.lastKeyParts];
    await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30", ["kitchen", "main"]);
    const keyOrdered = [...cacheCapture.lastKeyParts];
    expect(keyDup).toEqual(keyOrdered);
    expect(keyDup[3]).toBe("kitchen,main");

    // Seluruh 20 gudang (yudi/gita/amy) berbagi kunci kanonis 'all' bersama pemanggilan tanpa batas gudang
    const resAllStores = await getOutgoingDay1To8DiscrepanciesForProperty(
      PROP,
      "2026-12-30",
      ALL_DATA_SHEET_STOCK_STORES,
    );
    const keyAllStores = [...cacheCapture.lastKeyParts];
    const resUnbounded = await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30");
    const keyUnbounded = [...cacheCapture.lastKeyParts];

    expect(keyAllStores).toEqual(keyUnbounded);
    expect(keyAllStores[3]).toBe("all");
    expect(resAllStores).toHaveLength(1);
    expect(resUnbounded).toHaveLength(1);
  });

  it("tetap aman saat tabel opsional belum terpasang (42P01/PGRST205), tetapi melempar error transient DB agar tidak meracuni unstable_cache", async () => {
    // 1. sheet_stock_transfers belum terpasang (42P01) -> kembali [] secara halus
    cacheCapture.client = createOutgoingDiscrepancySupabaseMock({
      transfersError: { code: "42P01", message: 'relation "public.sheet_stock_transfers" does not exist' },
    }).client;
    expect(await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30", ALL_DATA_SHEET_STOCK_STORES)).toEqual(
      [],
    );

    // 2. Error transient DB pada sheet_stock_transfers -> WAJIB melempar agar tidak meng-cache [] selama 300 detik
    cacheCapture.client = createOutgoingDiscrepancySupabaseMock({
      transfersError: { code: "57014", message: "canceling statement due to statement timeout" },
    }).client;
    await expect(
      getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30", ALL_DATA_SHEET_STOCK_STORES),
    ).rejects.toThrow(/Outgoing bulan berjalan gagal dibaca/);

    // 3. vhp_transfer_staging belum terpasang (PGRST205) -> fallback sah ke baris source = 'vhp_sync'
    cacheCapture.client = createOutgoingDiscrepancySupabaseMock({
      transfers: [
        {
          transfer_date: "2026-12-20",
          from_store: "main",
          to_store: "hk",
          item_code: "3304007",
          item_name: "Guest Sleeper",
          unit: "Pair",
          qty: 4,
          doc_no: null,
          source: "web_manual",
          created_by_username: "yudi",
        },
        {
          transfer_date: "2026-12-20",
          from_store: "main",
          to_store: "hk",
          item_code: "3304007",
          item_name: "Guest Sleeper",
          unit: "Pair",
          qty: 4,
          doc_no: "T-01",
          source: "vhp_sync",
          created_by_username: null,
        },
      ],
      stagingError: { code: "PGRST205", message: "Could not find the table 'public.vhp_transfer_staging' in the schema cache" },
    }).client;
    expect(await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30", ALL_DATA_SHEET_STOCK_STORES)).toEqual(
      [],
    );

    // 4. Error transient DB/PostgREST (termasuk PGRST002 reload schema cache) pada vhp_transfer_staging -> WAJIB melempar
    for (const transientErr of [
      { code: "08006", message: "connection failure" },
      { code: "PGRST002", message: "Could not query the database for the schema cache. Retrying." },
    ]) {
      cacheCapture.client = createOutgoingDiscrepancySupabaseMock({
        transfers: [
          {
            transfer_date: "2026-12-20",
            from_store: "main",
            to_store: "hk",
            item_code: "3304007",
            item_name: "Guest Sleeper",
            unit: "Pair",
            qty: 4,
            doc_no: null,
            source: "web_manual",
            created_by_username: "yudi",
          },
        ],
        stagingError: transientErr,
      }).client;
      await expect(
        getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-30", ALL_DATA_SHEET_STOCK_STORES),
      ).rejects.toThrow(/Staging transfer VHP bulan berjalan gagal dibaca/);
    }
  });
});
