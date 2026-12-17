import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stateRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = stateRuntime.cursor++;
      if (!(idx in stateRuntime.slots)) {
        stateRuntime.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setter = (next: T | ((prev: T) => T)) => {
        const cur = stateRuntime.slots[idx] as T;
        stateRuntime.slots[idx] = typeof next === "function" ? (next as (prev: T) => T)(cur) : next;
      };
      return [stateRuntime.slots[idx] as T, setter] as const;
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useEffect: (fn: () => void | (() => void)) => {
      stateRuntime.effects.push(fn);
    },
    useTransition: () => [false, (fn: () => void | Promise<void>) => { void fn(); }] as const,
  };
});

const routerMocks = vi.hoisted(() => ({
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: routerMocks.refresh }),
}));

const actionMocks = vi.hoisted(() => ({
  getVhpPosDailyAuditAction: vi.fn(),
  getVhpPosDailyConsumptionAction: vi.fn(),
  recalculateVhpPosAuditAction: vi.fn(),
  getVhpInventoryAuditAlertsAction: vi.fn(),
}));

vi.mock("@/lib/actions/vhp-inventory", () => actionMocks);

import { CheckCogsSection, summarizeMissingCogsByDepartment } from "./check-cogs-section";
import type { VhpPosDailyAuditRow } from "@/lib/sheets/vhp-master-queries";

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ").replace(/\s+/g, " ");
  if (isValidElement(node)) {
    const el = node as ReactElement<{ children?: ReactNode }>;
    if (typeof el.type === "function") {
      return textOf((el.type as (props: Record<string, unknown>) => ReactNode)(el.props as Record<string, unknown>));
    }
    return textOf(el.props.children);
  }
  return "";
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, predicate);
      if (hit) return hit;
    }
    return null;
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<Record<string, unknown>>;
    if (predicate(el)) return el;
    return findElement(el.props.children as ReactNode, predicate);
  }
  return null;
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function makeAuditRow(overrides: Partial<VhpPosDailyAuditRow>): VhpPosDailyAuditRow {
  return {
    sale_date: "2026-12-08",
    dept_no: 1,
    outlet_name: "d'Bistro",
    art_no: 1603,
    item_name: "Breakfast FIT",
    subgroup_no: 10,
    subgroup_name: "BREAKFAST",
    qty_sold: 10,
    qty_cancelled: 0,
    sales_amount: 1_000_000,
    is_complimentary_or_zero: false,
    is_package_header: false,
    is_open_item: false,
    recipe_no_snapshot: 0,
    unit_cost_snapshot: null,
    total_cogs: null,
    cost_status: "missing_recipe",
    target_store: "bistro",
    ...overrides,
  };
}

describe("CheckCogsSection (CHECK COGS lintas seluruh departemen)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actionMocks.getVhpPosDailyAuditAction.mockReset();
    actionMocks.getVhpPosDailyConsumptionAction.mockReset();
    actionMocks.recalculateVhpPosAuditAction.mockReset();
    actionMocks.getVhpInventoryAuditAlertsAction.mockReset();
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, rows: [] },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, periodMonth: "2026-12-01", alerts: [] },
    });
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    stateRuntime.effects = [];
  });

  it("summarizeMissingCogsByDepartment mengelompokkan seluruh departemen yang belum punya COGS (missing_recipe & zero_cost_recipe) sambil mengabaikan menu sudah punya resep / open item / paket header", () => {
    const summary = summarizeMissingCogsByDepartment([
      // Menu Breakfast FIT & Banquet dikelola manual di tab khusus, bukan "Belum Ada Resep" di CHECK COGS
      makeAuditRow({ sale_date: "2026-12-02", dept_no: 11, outlet_name: "Banquet", art_no: 1622, item_name: "Banquet - Lunch Package", qty_sold: 60, sales_amount: 6_000_000 }),
      makeAuditRow({ sale_date: "2026-12-05", dept_no: 11, outlet_name: "Banquet", art_no: 1622, item_name: "Banquet - Lunch Package", qty_sold: 67, sales_amount: 7_050_000 }),
      makeAuditRow({ sale_date: "2026-12-08", dept_no: 1, outlet_name: "d'Bistro", art_no: 1603, item_name: "Breakfast FIT", qty_sold: 36, sales_amount: 7_200_000 }),
      // Menu non-manual yang benar-benar belum ada resep / COGS Rp 0 tetap tampil lintas departemen
      makeAuditRow({ sale_date: "2026-12-02", dept_no: 1, outlet_name: "d'Bistro", art_no: 1014, item_name: "PAKET AYAM GEPREK", qty_sold: 4, sales_amount: 260_000 }),
      makeAuditRow({ sale_date: "2026-12-05", dept_no: 1, outlet_name: "d'Bistro", art_no: 1014, item_name: "PAKET AYAM GEPREK", qty_sold: 6, sales_amount: 390_000 }),
      makeAuditRow({ sale_date: "2026-12-08", dept_no: 1, outlet_name: "d'Bistro", art_no: 2974, item_name: "AYAM GEPREK & SOP AYAM", qty_sold: 3, sales_amount: 114_000, cost_status: "zero_cost_recipe" }),
      makeAuditRow({ sale_date: "2026-12-08", dept_no: 3, outlet_name: "d'Bar Karaoke & DBC", art_no: 9213, item_name: "MARLBORO ICE BLAST", qty_sold: 17, sales_amount: 1_360_000 }),
      // Status berikut tidak boleh masuk daftar belum ada COGS
      makeAuditRow({ dept_no: 4, outlet_name: "Sunset Grill", art_no: 1430, item_name: "Pizza", cost_status: "costed", total_cogs: 50_000 }),
      makeAuditRow({ dept_no: 2, outlet_name: "Room Service", art_no: 7000, item_name: "Open Food", cost_status: "open_item_no_recipe" }),
      makeAuditRow({ dept_no: 3, outlet_name: "d'Bar Karaoke & DBC", art_no: 3952, item_name: "DBC PACKAGE", cost_status: "package_header_excluded" }),
      makeAuditRow({ dept_no: 1, outlet_name: "d'Bistro", art_no: 9001, item_name: "Discount 10%", cost_status: "discount_or_voucher" }),
    ]);

    expect(summary.totalMenuCount).toBe(3);
    expect(summary.missingRecipeCount).toBe(2);
    expect(summary.zeroCostCount).toBe(1);
    expect(summary.manualBreakfastBanquetCount).toBe(2);
    expect(summary.totalSales).toBe(2_124_000);
    expect(summary.departments.map((d) => ({ outlet: d.outlet_name, count: d.menuCount }))).toEqual([
      { outlet: "d'Bistro", count: 2 },
      { outlet: "d'Bar Karaoke & DBC", count: 1 },
    ]);
    const geprek = summary.allMenus.find((m) => m.art_no === 1014)!;
    expect(geprek.qty_sold).toBe(10);
    expect(geprek.sales_amount).toBe(650_000);
    expect(geprek.sale_dates).toEqual(["2026-12-02", "2026-12-05"]);
    expect(summary.allMenus.some((m) => m.art_no === 1622 || m.art_no === 1603)).toBe(false);
  });

  it("menampilkan semua departemen yang belum ada COGS sekaligus, sub-tab Barang Kode Sementara, dan menjaga tombol Hitung Ulang khusus editor", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          makeAuditRow({ dept_no: 11, outlet_name: "Banquet", art_no: 1622, item_name: "Banquet - Lunch Package", qty_sold: 127, sales_amount: 13_050_000 }),
          makeAuditRow({ dept_no: 1, outlet_name: "d'Bistro", art_no: 1603, item_name: "Breakfast FIT", qty_sold: 36, sales_amount: 7_200_000 }),
          makeAuditRow({ dept_no: 1, outlet_name: "d'Bistro", art_no: 1014, item_name: "PAKET AYAM GEPREK", qty_sold: 5, sales_amount: 325_000 }),
          makeAuditRow({ dept_no: 3, outlet_name: "d'Bar Karaoke & DBC", art_no: 9213, item_name: "MARLBORO ICE BLAST", qty_sold: 17, sales_amount: 1_360_000 }),
          makeAuditRow({ dept_no: 2, outlet_name: "Room Service", art_no: 599, item_name: "Sate Bebek", qty_sold: 1, sales_amount: 71_500 }),
        ],
        totals: { totalSales: 22_006_500, totalCogs: 0, costedCount: 0, missingRecipeCount: 5, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockImplementation(async (args: { category?: string }) => {
      if (args.category === "unmatched_code") {
        return {
          ok: true,
          data: {
            schemaReady: true,
            periodMonth: "2026-12-01",
            alerts: [
              {
                id: "tmp-1",
                audit_date: "2026-12-10",
                period_month: "2026-12-01",
                store: "banquet",
                category: "unmatched_code",
                severity: "warning",
                item_code: "BQW-ICE-TONG",
                item_name: "Ice tong",
                sheet_qty: 1,
                vhp_qty: null,
                delta_qty: null,
                summary_text: "Kode sementara",
                details: {},
                vhp_synced_at: "2026-12-10T01:00:00Z",
              },
            ],
          },
        };
      }
      return { ok: true, data: { schemaReady: true, periodMonth: "2026-12-01", alerts: [] } };
    });

    // 1. Read-only (gm/owner/direksi) -> tanpa Hitung Ulang, semua departemen tampil langsung
    stateRuntime.cursor = 0;
    CheckCogsSection({ todayIso: "2026-12-10", canEdit: false, readOnly: true });
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    stateRuntime.cursor = 0;
    const loadedTree = CheckCogsSection({ todayIso: "2026-12-10", canEdit: false, readOnly: true });
    const text = textOf(loadedTree);
    expect(text).toContain("CHECK COGS Semua Departemen");
    expect(text).toContain("Semua Departemen (3)");
    expect(text).toContain("d'Bar Karaoke & DBC (1)");
    expect(text).toContain("d'Bistro (1)");
    expect(text).toContain("Room Service (1)");
    expect(text).toContain("PAKET AYAM GEPREK");
    expect(text).toContain("MARLBORO ICE BLAST");
    expect(text).toContain("Sate Bebek");
    expect(text).toContain("2 menu Breakfast FIT/Banquet dikelola di tab khusus");
    expect(text).not.toContain("Banquet - Lunch Package");
    expect(text).toContain("Barang Kode Sementara (1)");
    expect(text).not.toContain("Hitung Ulang");
    expect(text).not.toContain("—");

    // Klik sub-tab Barang Kode Sementara -> tampil BQW-ICE-TONG
    const tempTabBtn = findElement(
      loadedTree,
      (el) => el.type === "button" && textOf(el.props.children as ReactNode).includes("Barang Kode Sementara (1)"),
    );
    expect(tempTabBtn).not.toBeNull();
    (tempTabBtn!.props.onClick as () => void)();

    stateRuntime.cursor = 0;
    const tempTree = CheckCogsSection({ todayIso: "2026-12-10", canEdit: false, readOnly: true });
    const tempText = textOf(tempTree);
    expect(tempText).toContain("BQW-ICE-TONG");
    expect(tempText).toContain("Ice tong");
    expect(tempText).toContain("Banquet Store");

    // 2. Editor (farras/demon/trian) -> tombol Hitung Ulang tampil
    stateRuntime.cursor = 0;
    const editorTree = CheckCogsSection({ todayIso: "2026-12-10", canEdit: true, readOnly: false });
    expect(textOf(editorTree)).toContain("Hitung Ulang");
  });

  it("menampilkan peringatan parsial secara jujur saat salah satu kueri pendukung (kode sementara / bahan kode lama) gagal", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          makeAuditRow({ dept_no: 1, outlet_name: "d'Bistro", art_no: 1014, item_name: "PAKET AYAM GEPREK", qty_sold: 10, sales_amount: 650_000 }),
        ],
        totals: { totalSales: 650_000, totalCogs: 0, costedCount: 0, missingRecipeCount: 1, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockImplementation(async (args: { category?: string }) => {
      if (args.category === "unmatched_code") {
        return { ok: false, error: "Gagal membaca daftar kode sementara" };
      }
      return { ok: true, data: { schemaReady: true, periodMonth: "2026-12-01", alerts: [] } };
    });

    stateRuntime.cursor = 0;
    CheckCogsSection({ todayIso: "2026-12-10", canEdit: false, readOnly: true });
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    stateRuntime.cursor = 0;
    const loadedTree = CheckCogsSection({ todayIso: "2026-12-10", canEdit: false, readOnly: true });
    const text = textOf(loadedTree);
    expect(text).toContain("PAKET AYAM GEPREK");
    expect(text).toContain("Gagal membaca daftar kode sementara");
    // Tidak boleh menampilkan angka 0 palsu atau pesan kosong palsu untuk sub-tab yang gagal dimuat
    expect(text).toContain("Barang Kode Sementara (Gagal)");
    expect(text).not.toContain("Barang Kode Sementara (0)");

    const tempTabBtn = findElement(
      loadedTree,
      (el) => el.type === "button" && textOf(el.props.children as ReactNode).includes("Barang Kode Sementara (Gagal)"),
    );
    expect(tempTabBtn).not.toBeNull();
    (tempTabBtn!.props.onClick as () => void)();

    stateRuntime.cursor = 0;
    const tempErrTree = CheckCogsSection({ todayIso: "2026-12-10", canEdit: false, readOnly: true });
    const tempErrText = textOf(tempErrTree);
    expect(tempErrText).toContain("Gagal membaca daftar kode sementara");
    expect(tempErrText).not.toContain("Tidak ada barang berkode sementara");
  });

  it("tidak menampilkan lencana hijau palsu 'Semua menu terjual sudah punya COGS' saat data penjualan kasir kosong (mis. Hari Ini sebelum Night Audit)", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [],
        totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
      },
    });

    stateRuntime.cursor = 0;
    CheckCogsSection({ todayIso: "2026-12-10", canEdit: false, readOnly: true });
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    stateRuntime.cursor = 0;
    const emptyTree = CheckCogsSection({ todayIso: "2026-12-10", canEdit: false, readOnly: true });
    const emptyText = textOf(emptyTree);
    expect(emptyText).toContain("Belum ada data penjualan kasir");
    expect(emptyText).not.toContain("Semua menu terjual sudah punya COGS");
  });

  it("memuat peringatan lintas dua bulan saat rentang 7 Hari melewati pergantian bulan", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          makeAuditRow({ sale_date: "2026-12-30", dept_no: 11, outlet_name: "Banquet", art_no: 1622, item_name: "Banquet - Lunch Package", qty_sold: 10, sales_amount: 1_000_000 }),
        ],
        totals: { totalSales: 1_000_000, totalCogs: 0, costedCount: 0, missingRecipeCount: 1, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockImplementation(async (args: { periodMonth: string; category?: string }) => {
      if (args.category === "unmatched_code" && args.periodMonth === "2026-12-01") {
        return {
          ok: true,
          data: {
            schemaReady: true,
            periodMonth: "2026-12-01",
            alerts: [
              {
                id: "dec-tmp-1",
                audit_date: "2026-12-31",
                period_month: "2026-12-01",
                store: "hk",
                category: "unmatched_code",
                severity: "warning",
                item_code: "HKW-SEPATU-BOOTS-1",
                item_name: "Sepatu Boots",
                sheet_qty: 1,
                vhp_qty: null,
                delta_qty: null,
                summary_text: "Kode sementara Des",
                details: {},
                vhp_synced_at: "2026-12-31T01:00:00Z",
              },
            ],
          },
        };
      }
      return { ok: true, data: { schemaReady: true, periodMonth: args.periodMonth, alerts: [] } };
    });

    // Tanggal 2027-01-03, pilih preset 7 Hari (2026-12-28 s.d. 2027-01-03)
    stateRuntime.cursor = 0;
    const initTree = CheckCogsSection({ todayIso: "2027-01-03", canEdit: false, readOnly: true });
    const btn7d = findElement(
      initTree,
      (el) => el.type === "button" && textOf(el.props.children as ReactNode).trim() === "7 Hari",
    );
    expect(btn7d).not.toBeNull();
    (btn7d!.props.onClick as () => void)();
    stateRuntime.effects.splice(0);

    stateRuntime.cursor = 0;
    CheckCogsSection({ todayIso: "2027-01-03", canEdit: false, readOnly: true });
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    stateRuntime.cursor = 0;
    const crossMonthTree = CheckCogsSection({ todayIso: "2027-01-03", canEdit: false, readOnly: true });
    expect(textOf(crossMonthTree)).toContain("Barang Kode Sementara (1)");
  });

  it("menghapus sub-tab dan tabel Selisih dengan VHP sepenuhnya sesuai keputusan pemilik (13 Des 2026) serta memakai input tanggal DD/MM/YYYY", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, rows: [makeAuditRow({})], totals: {} },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, periodMonth: "2026-12-01", alerts: [] },
    });

    stateRuntime.cursor = 0;
    CheckCogsSection({ todayIso: "2026-12-13", canEdit: false, readOnly: false });
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    stateRuntime.cursor = 0;
    const loadedTree = CheckCogsSection({ todayIso: "2026-12-13", canEdit: false, readOnly: false });
    const text = textOf(loadedTree);
    expect(text).not.toContain("Selisih dengan VHP");
    expect(text).toContain("Menu Belum Ada COGS");
    expect(text).toContain("Barang Kode Sementara");
    expect(text).toContain("Bahan Resep Belum Masuk Stok");
    // Pastikan tidak lagi memanggil getVhpInventoryAuditAlertsAction tanpa kategori (yang sebelumnya dipakai Tabel Selisih)
    for (const call of actionMocks.getVhpInventoryAuditAlertsAction.mock.calls) {
      expect(call[0]).toHaveProperty("category");
    }
  });

  it("memisahkan bahan segar belanja pasar (DML non-stok) ke sub-tab tersendiri tanpa mencemari counter Bahan Resep Belum Masuk Stok (ADR-015 Jalur C)", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, rows: [makeAuditRow({ cost_status: "costed", total_cogs: 25_000 })], totals: {} },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockImplementation(async (args: { category?: string }) => {
      if (args.category === "obsolete_recipe_ingredient") {
        return {
          ok: true,
          data: {
            schemaReady: true,
            periodMonth: "2026-12-01",
            alerts: [
              {
                id: "obs-stock-1",
                audit_date: "2026-12-18",
                period_month: "2026-12-01",
                store: null,
                category: "obsolete_recipe_ingredient",
                severity: "warning",
                item_code: "2201010",
                item_name: "Chivas Regal 12 YO 750Ml",
                sheet_qty: 5,
                vhp_qty: 0,
                delta_qty: -5,
                summary_text: "Kode lama minuman",
                details: { unit: "Btl", outlets: ["DBC"], subgroup_no: 201, is_fresh_dml: false },
                vhp_synced_at: "2026-12-18T01:00:00Z",
              },
              {
                id: "obs-dml-1",
                audit_date: "2026-12-18",
                period_month: "2026-12-01",
                store: null,
                category: "obsolete_recipe_ingredient",
                severity: "warning",
                item_code: "1104070",
                item_name: "Kelapa Muda",
                sheet_qty: 36.4,
                vhp_qty: 0,
                delta_qty: -36.4,
                summary_text: "Bahan segar pasar",
                details: { unit: "Btr", outlets: ["Sunset Grill"], subgroup_no: 104, is_fresh_dml: true },
                vhp_synced_at: "2026-12-18T01:00:00Z",
              },
            ],
          },
        };
      }
      return { ok: true, data: { schemaReady: true, periodMonth: "2026-12-01", alerts: [] } };
    });

    stateRuntime.cursor = 0;
    CheckCogsSection({ todayIso: "2026-12-18", canEdit: false, readOnly: true });
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    stateRuntime.cursor = 0;
    const loadedTree = CheckCogsSection({ todayIso: "2026-12-18", canEdit: false, readOnly: true });
    const text = textOf(loadedTree);
    expect(text).toContain("Bahan Resep Belum Masuk Stok (1)");
    expect(text).toContain("Bahan Segar Pasar (DML) (1)");
    expect(text).toContain("+1 DML segar non-stok");

    // Klik sub-tab Bahan Segar Pasar (DML) -> menampilkan Kelapa Muda, bukan Chivas
    const dmlTabBtn = findElement(
      loadedTree,
      (el) => el.type === "button" && textOf(el.props.children as ReactNode).includes("Bahan Segar Pasar (DML) (1)"),
    );
    expect(dmlTabBtn).not.toBeNull();
    (dmlTabBtn!.props.onClick as () => void)();

    stateRuntime.cursor = 0;
    const dmlTree = CheckCogsSection({ todayIso: "2026-12-18", canEdit: false, readOnly: true });
    const dmlText = textOf(dmlTree);
    expect(dmlText).toContain("Kelapa Muda");
    expect(dmlText).toContain("Belanja Pasar (DML)");
    expect(dmlText).not.toContain("Chivas Regal 12 YO");
  });
});
