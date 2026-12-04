import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../db", () => ({ db: {} }));
vi.mock("../cache/cached", () => ({
  withCache: async <T,>(fn: () => Promise<T>) => fn(),
}));

import { loadInternalOutletSignals } from "./internal-signals";

const PROPERTY_ID = "00000000-0000-4000-8000-000000000001";

function createSpyClient() {
  const queries: string[] = [];

  const queryParams: unknown[][] = [];

  const $queryRaw = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?").replace(/\s+/g, " ").trim();
    queries.push(sql);
    queryParams.push(values);

    if (/from public\.properties\b/i.test(sql)) {
      return [{ id: PROPERTY_ID }];
    }
    if (/max\(sale_date\)::text as max_day/i.test(sql)) {
      return [{ max_day: "2026-11-24", max_pos_day: "2026-11-24" }];
    }
    if (/max\(receive_date\)::text as max_purchase_day/i.test(sql)) {
      return [{ max_purchase_day: null }];
    }
    if (/max\(movement_date\)::text as max_mov_day/i.test(sql)) {
      const filtersDeptStores = /store\s+in\s*\(\s*'hk'\s*,\s*'main'\s*,\s*'bev'\s*,\s*'eng'\s*\)/i.test(sql);
      // Outlet opname (mis. kitchen) punya transaksi 30 Nov, sedangkan 4 gudang departemen hanya sampai 24 Nov.
      return [{ max_mov_day: filtersDeptStores ? "2026-11-24" : "2026-11-30" }];
    }
    if (/from public\.sheet_hk_items\b/i.test(sql)) {
      return [
        {
          store: "hk",
          period_month: "2026-10-01",
          item_code: "3304004",
          item_name: "Shower Cap",
          unit: "Pcs",
          stock_awal: 300,
          total_in: 0,
          total_out: 200,
          stock_akhir: 100,
          average_price: 500,
          stock_value: 50_000,
        },
        {
          store: "hk",
          period_month: "2026-11-01",
          item_code: "3304004",
          item_name: "Shower Cap",
          unit: "Pcs",
          stock_awal: 200,
          total_in: 0,
          total_out: 100,
          stock_akhir: 100,
          average_price: 500,
          stock_value: 50_000,
        },
      ];
    }
    if (/from public\.sheet_hk_movements\b/i.test(sql)) {
      return [
        // 10 Okt masuk jendela 1-24 Okt; 28 Okt hanya ikut jika invEnd tergeser ke 30 Nov oleh outlet opname.
        {
          store: "hk",
          period_month: "2026-10-01",
          movement_date: "2026-10-10",
          item_code: "3304004",
          day: 10,
          qty_in: null,
          qty_out: 100,
          location: "Room",
        },
        {
          store: "hk",
          period_month: "2026-10-01",
          movement_date: "2026-10-28",
          item_code: "3304004",
          day: 28,
          qty_in: null,
          qty_out: 100,
          location: "Room",
        },
        {
          store: "hk",
          period_month: "2026-11-01",
          movement_date: "2026-11-10",
          item_code: "3304004",
          day: 10,
          qty_in: null,
          qty_out: 100,
          location: "Room",
        },
      ];
    }
    return [];
  });

  return {
    client: { $queryRaw } as unknown as PrismaClient,
    queries,
    queryParams,
  };
}

describe("loadInternalOutletSignals: filter store 4 gudang departemen pada invBoundsRow", () => {
  it("menyaring store in ('hk', 'main', 'bev', 'eng') pada kueri max(movement_date) tanpa asOf agar tanggal outlet opname tidak menggeser MoM", async () => {
    const { client, queries } = createSpyClient();
    const signals = await loadInternalOutletSignals({ client });

    expect(signals).not.toBeNull();
    const movBoundsQueries = queries.filter((sql) => /max\(movement_date\)::text as max_mov_day/i.test(sql));
    expect(movBoundsQueries).toHaveLength(1);
    expect(movBoundsQueries[0]).toMatch(/store\s+in\s*\(\s*'hk'\s*,\s*'main'\s*,\s*'bev'\s*,\s*'eng'\s*\)/i);

    const allSheetQueries = queries.filter((sql) => /from public\.sheet_hk_(items|movements)\b/i.test(sql));
    expect(allSheetQueries).toHaveLength(3);
    for (const sql of allSheetQueries) {
      expect(sql).toMatch(/store\s+in\s*\(\s*'hk'\s*,\s*'main'\s*,\s*'bev'\s*,\s*'eng'\s*\)/i);
    }

    // Jika invEnd tidak tergeser ke 30 Nov, jendela pembanding tetap 1-24 Okt (100) vs 1-24 Nov (100) => MoM 0%.
    const hkStore = signals!.resort.inventory?.stores.find((s) => s.key === "hk");
    expect(hkStore).toBeDefined();
    expect(hkStore?.usageMomChangePct).toBe(0);
  });

  it("menyaring store in ('hk', 'main', 'bev', 'eng') dan tetap memakai maxMovDay (bukan asOf mentah) saat asOf melebihi data gudang", async () => {
    const { client, queries } = createSpyClient();
    const signals = await loadInternalOutletSignals({ client, asOf: "2026-11-29" });

    expect(signals).not.toBeNull();
    const movBoundsQueries = queries.filter((sql) => /max\(movement_date\)::text as max_mov_day/i.test(sql));
    expect(movBoundsQueries).toHaveLength(1);
    expect(movBoundsQueries[0]).toMatch(/store\s+in\s*\(\s*'hk'\s*,\s*'main'\s*,\s*'bev'\s*,\s*'eng'\s*\)/i);
    expect(movBoundsQueries[0]).toMatch(/movement_date\s*<=/i);

    // Data gudang departemen hanya sampai 24 Nov: asOf 29 Nov tidak boleh memaksa jendela pembanding ke 1-29 Okt (-50%).
    const hkStore = signals!.resort.inventory?.stores.find((s) => s.key === "hk");
    expect(hkStore).toBeDefined();
    expect(hkStore?.usageMomChangePct).toBe(0);
  });

  it("menjaga invPrev tetap pada bulan sebelumnya (Okt, bukan Sep) saat asOf berada di bulan berikutnya (mis. 4 Des) sementara data VHP terakhir 24 Nov", async () => {
    const { client, queries, queryParams } = createSpyClient();
    const signals = await loadInternalOutletSignals({ client, asOf: "2026-12-04" });

    expect(signals).not.toBeNull();
    const itemQueryIdx = queries.findIndex((sql) => /from public\.sheet_hk_items\b/i.test(sql));
    expect(itemQueryIdx).toBeGreaterThanOrEqual(0);
    expect(queryParams[itemQueryIdx]).toContain("2026-10-01");
    expect(queryParams[itemQueryIdx]).not.toContain("2026-09-01");

    const hkStore = signals!.resort.inventory?.stores.find((s) => s.key === "hk");
    expect(hkStore).toBeDefined();
    expect(hkStore?.usageMomChangePct).toBe(0);
  });
});
