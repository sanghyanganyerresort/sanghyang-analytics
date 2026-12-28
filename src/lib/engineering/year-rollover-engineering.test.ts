import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  hkItemsByMonth: {} as Record<
    string,
    Array<{
      period_month: string;
      item_code: string;
      item_name: string;
      unit: string | null;
      stock_akhir: number | null;
      average_price: unknown;
    }>
  >,
  monthModes: {} as Record<string, "web" | "sheet">,
  hkCalls: [] as Array<{ store?: string; periodMonth?: string | null }>,
  webMetaCalls: [] as Array<{ store?: string; opts?: unknown }>,
  jobRows: [] as Record<string, unknown>[],
  mrRows: [] as Record<string, unknown>[],
  recordedFilters: [] as Array<{ method: string; args: unknown[] }>,
  recordedLimits: [] as number[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/lib/actions/engineering", () => new Proxy({}, { get: () => async () => ({ ok: true }) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
  }),
}));

vi.mock("@/lib/sheets/queries", () => ({
  getHkItems: vi.fn(async (_propId: string, store?: string, periodMonth?: string | null) => {
    state.hkCalls.push({ store, periodMonth });
    if (periodMonth) return state.hkItemsByMonth[periodMonth] ?? [];
    return Object.values(state.hkItemsByMonth).flat();
  }),
  getStoreWebMeta: vi.fn(async (_propId: string, store?: string, opts?: unknown) => {
    state.webMetaCalls.push({ store, opts });
    return { schemaReady: true, monthModes: state.monthModes, monthUpdatedAt: {}, itemVersions: {}, movementNotes: {} };
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          state.recordedFilters.push({ method: "eq", args: [col, val] });
          return chain;
        },
        in: (col: string, vals: unknown[]) => {
          state.recordedFilters.push({ method: "in", args: [col, vals] });
          return chain;
        },
        gte: (col: string, val: unknown) => {
          state.recordedFilters.push({ method: "gte", args: [col, val] });
          return chain;
        },
        lte: (col: string, val: unknown) => {
          state.recordedFilters.push({ method: "lte", args: [col, val] });
          return chain;
        },
        order: (col: string, cfg?: { ascending?: boolean }) => {
          state.recordedFilters.push({ method: "order", args: [col, cfg] });
          return chain;
        },
        limit: async (n: number) => {
          state.recordedLimits.push(n);
          if (table === "eng_material_requests") return { data: state.mrRows, error: null };
          return { data: state.jobRows, error: null };
        },
      };
      return chain;
    },
  }),
}));

import {
  getEngStockSnapshot,
  listAllWorkOrders,
  listJobs,
  listMaterialRequests,
  listMyWorkOrders,
} from "./queries";
import { UseStockForm } from "@/app/(app)/engineering/[id]/job-actions";

const PROP = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

describe("Rollover Engineering 2026-12-31 s.d. 2027-01-09 (stok tgl 1 & urutan WO/MR lintas tahun)", () => {
  beforeEach(() => {
    state.hkItemsByMonth = {};
    state.monthModes = {};
    state.hkCalls = [];
    state.webMetaCalls = [];
    state.jobRows = [];
    state.mrRows = [];
    state.recordedFilters = [];
    state.recordedLimits = [];
  });

  it("getEngStockSnapshot mengembalikan stok carry-over Des 2026 (pendingAutoOpen=true) pada 2027-01-01 pagi sebelum bulan dibuka, lalu beralih ke Jan 2027 begitu dibuka", async () => {
    state.monthModes = { "2026-11-01": "sheet", "2026-12-01": "web" };
    state.hkItemsByMonth = {
      "2026-12-01": [
        { period_month: "2026-12-01", item_code: "4400001", item_name: "Lampu LED 12W", unit: "Pcs", stock_akhir: 18, average_price: 25_000 },
        { period_month: "2026-12-01", item_code: "4400002", item_name: "Kabel NYM 2x1.5", unit: "Mtr", stock_akhir: 0, average_price: 9_000 },
      ],
    };

    // 2026-12-31: bulan aktif sudah terbuka sebagai web
    const dec31 = await getEngStockSnapshot(PROP, "2026-12-31");
    expect(dec31).toMatchObject({
      monthOpened: true,
      monthMode: "web",
      pendingAutoOpen: false,
      sourcePeriodMonth: "2026-12-01",
      priceByCode: { "4400001": 25_000, "4400002": 9_000 },
    });
    expect(dec31.items).toHaveLength(1);
    expect(dec31.items[0].item_code).toBe("4400001");

    // 2027-01-01 (sebelum auto-open berjalan): tetap mengembalikan stok carry-over dari Des 2026 dengan pendingAutoOpen=true
    const jan01 = await getEngStockSnapshot(PROP, "2027-01-01");
    expect(jan01).toMatchObject({
      monthOpened: false,
      monthMode: null,
      pendingAutoOpen: true,
      sourcePeriodMonth: "2026-12-01",
      priceByCode: { "4400001": 25_000, "4400002": 9_000 },
    });
    expect(jan01.items).toEqual([
      { item_code: "4400001", item_name: "Lampu LED 12W", unit: "Pcs", stock_akhir: 18, average_price: 25_000 },
    ]);
    // Pastikan memakai monthsOnly & filter per bulan (O(1) cache)
    expect(state.webMetaCalls.some((c) => JSON.stringify(c.opts) === JSON.stringify({ monthsOnly: true }))).toBe(true);
    expect(state.hkCalls.at(-1)).toEqual({ store: "eng", periodMonth: "2026-12-01" });

    // 2027-01-04, 2027-01-08, 2027-01-09 setelah 2027-01-01 dibuka sebagai web
    state.monthModes["2027-01-01"] = "web";
    state.hkItemsByMonth["2027-01-01"] = [
      { period_month: "2027-01-01", item_code: "4400001", item_name: "Lampu LED 12W", unit: "Pcs", stock_akhir: 15, average_price: 26_000 },
    ];
    for (const day of ["2027-01-04", "2027-01-08", "2027-01-09"]) {
      const snap = await getEngStockSnapshot(PROP, day);
      expect(snap, day).toMatchObject({
        monthOpened: true,
        monthMode: "web",
        pendingAutoOpen: false,
        sourcePeriodMonth: "2027-01-01",
      });
      expect(snap.items[0].stock_akhir).toBe(15);
      // Harga item bulan berjalan menimpa harga lama, sementara harga item lama yang belum ada di bulan baru tetap tersedia untuk BAPP
      expect(snap.priceByCode).toEqual({ "4400001": 26_000, "4400002": 9_000 });
    }
  });

  it("getEngStockSnapshot tidak melakukan carry-over bila bulan sebelumnya hanya arsip Google Sheet (bukan mode web)", async () => {
    state.monthModes = { "2026-12-01": "sheet" };
    state.hkItemsByMonth = {
      "2026-12-01": [
        { period_month: "2026-12-01", item_code: "4400001", item_name: "Lampu", unit: "Pcs", stock_akhir: 10, average_price: 20_000 },
      ],
    };
    const jan01 = await getEngStockSnapshot(PROP, "2027-01-01");
    expect(jan01).toMatchObject({
      items: [],
      monthOpened: false,
      monthMode: null,
      pendingAutoOpen: false,
      sourcePeriodMonth: null,
    });
  });

  it("UseStockForm mengizinkan pemakaian stok langsung pada 1 Jan saat pendingAutoOpen=true (baik eksplisit maupun tersirat dari monthMode=null + items carry-over)", () => {
    const carryItems = [
      { item_code: "4400001", item_name: "Lampu LED 12W", unit: "Pcs", stock_akhir: 18, average_price: 25_000 },
    ];

    // 1. Eksplisit pendingAutoOpen=true + sourcePeriodMonth="2026-12-01"
    const htmlExplicit = renderToStaticMarkup(
      createElement(UseStockForm, {
        items: carryItems,
        monthMode: null,
        pendingAutoOpen: true,
        sourcePeriodMonth: "2026-12-01",
        pending: false,
        onSubmit: () => {},
      }),
    );
    expect(htmlExplicit).toContain("data-pending-auto-open");
    expect(htmlExplicit).toContain("Desember 2026");
    expect(htmlExplicit).toContain("otomatis dibuka saat pemakaian disimpan");
    expect(htmlExplicit).toContain("Lampu LED 12W");
    expect(htmlExplicit).toContain(">Pakai barang</button>");

    // 2. Kompatibilitas pemanggil yang hanya meneruskan stockItems + stockMonthMode=null (seperti engineering/[id]/page.tsx)
    const htmlInferred = renderToStaticMarkup(
      createElement(UseStockForm, {
        items: carryItems,
        monthMode: null,
        pending: false,
        onSubmit: () => {},
      }),
    );
    expect(htmlInferred).toContain("data-pending-auto-open");
    expect(htmlInferred).toContain("Lampu LED 12W");
    expect(htmlInferred).toContain(">Pakai barang</button>");

    // 3. Arsip sheet tetap diblokir
    const htmlSheet = renderToStaticMarkup(
      createElement(UseStockForm, {
        items: carryItems,
        monthMode: "sheet",
        pending: false,
        onSubmit: () => {},
      }),
    );
    expect(htmlSheet).toContain("arsip Google Sheet");
    expect(htmlSheet).not.toContain(">Pakai barang</button>");
  });

  it("listJobs, listMyWorkOrders, listAllWorkOrders, dan listMaterialRequests mengurutkan created_at DESC lintas tahun dan mendukung filter tahun serta batas wajar", async () => {
    state.jobRows = [
      { id: "j-2027", kind: "wo", number: "WO/2027/01/0001", job_date: "2027-01-01", created_at: "2027-01-01T01:00:00Z" },
      { id: "j-2026", kind: "wo", number: "WO/2026/12/0099", job_date: "2026-12-31", created_at: "2026-12-31T23:00:00Z" },
    ];
    state.mrRows = [
      { id: "mr-2027", job_id: null, number: "MR/2027/01/0001", mr_date: "2027-01-04", requested_by: "Devita", status: "menunggu_acc", created_by: "devita", created_at: "2027-01-04T02:00:00Z", eng_mr_lines: [] },
    ];

    await listJobs(PROP);
    await listMyWorkOrders(PROP, "devita");
    await listAllWorkOrders(PROP);
    await listMaterialRequests(PROP, "trian", true);
    expect(state.recordedLimits).toEqual([1500, 500, 1000, 500]);
    expect(
      state.recordedFilters.filter((f) => f.method === "order").every((f) => f.args[0] === "created_at" && (f.args[1] as { ascending: boolean }).ascending === false),
    ).toBe(true);

    // Filter tahun eksplisit untuk 2027
    state.recordedFilters = [];
    await listJobs(PROP, { year: 2027, limit: 250 });
    expect(state.recordedFilters).toContainEqual({ method: "gte", args: ["job_date", "2027-01-01"] });
    expect(state.recordedFilters).toContainEqual({ method: "lte", args: ["job_date", "2027-12-31"] });
    expect(state.recordedLimits.at(-1)).toBe(250);

    state.recordedFilters = [];
    await listMaterialRequests(PROP, "trian", true, { year: 2027 });
    expect(state.recordedFilters).toContainEqual({ method: "gte", args: ["mr_date", "2027-01-01"] });
    expect(state.recordedFilters).toContainEqual({ method: "lte", args: ["mr_date", "2027-12-31"] });
  });
});
