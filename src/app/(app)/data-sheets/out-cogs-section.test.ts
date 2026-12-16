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

import { DateInputID } from "@/components/ui/date-input-id";
import {
  consumptionStatusMeta,
  filterObsoleteAlertsForStore,
  formatMenuBreakdownSummary,
  groupMissingRecipeRows,
  monthStartPresetLabel,
  OutCogsSection,
} from "./out-cogs-section";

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

describe("OutCogsSection (tab OUT Kasir & COGS)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actionMocks.getVhpPosDailyAuditAction.mockReset();
    actionMocks.getVhpPosDailyConsumptionAction.mockReset();
    actionMocks.recalculateVhpPosAuditAction.mockReset();
    actionMocks.getVhpInventoryAuditAlertsAction.mockReset();
    actionMocks.getVhpInventoryAuditAlertsAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, alerts: [] },
    });
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    stateRuntime.effects = [];
  });

  it("formatMenuBreakdownSummary & consumptionStatusMeta memformat rincian menu dan status dengan Bahasa Indonesia lugas", () => {
    const empty = formatMenuBreakdownSummary([]);
    expect(empty.shortText).toBe("-");

    const summary = formatMenuBreakdownSummary([
      { artNo: 1, itemName: "Nasi Goreng", recipeNo: 10, qtySold: 1, qtyConsumed: 0.1, cogs: 5_000 },
      { artNo: 2, itemName: "BBQ Chicken Pizza", recipeNo: 11, qtySold: 2, qtyConsumed: 0.2, cogs: 18_000 },
      { artNo: 3, itemName: "Mie Goreng", recipeNo: 12, qtySold: 1, qtyConsumed: 0.05, cogs: 3_000 },
    ]);
    expect(summary.shortText).toBe("BBQ Chicken Pizza (2x), Nasi Goreng (1x) +1 menu lain");
    expect(summary.fullText).toContain("Mie Goreng (1x)");

    expect(consumptionStatusMeta("preview").label).toBe("Pratinjau");
    expect(consumptionStatusMeta("posted").label).toBe("Sudah Potong OUT");
    expect(consumptionStatusMeta("skipped_month_readonly").label).toBe("Bulan Terkunci");
    expect(consumptionStatusMeta("skipped_store_unmapped").label).toBe("Gudang Belum Dipetakan");
  });

  it("menampilkan 'Belum ada data' saat 0 baris audit, menyembunyikan Hitung Ulang untuk read-only & non-editor, dan menampilkannya khusus editor", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [],
        totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, rows: [] },
    });

    // 1. Read-only (gm/owner/direksi) -> tanpa tombol Hitung Ulang
    stateRuntime.cursor = 0;
    OutCogsSection({ todayIso: "2026-12-09", canEdit: false, readOnly: true });
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();
    stateRuntime.cursor = 0;
    const roLoaded = OutCogsSection({ todayIso: "2026-12-09", canEdit: false, readOnly: true });
    const roText = textOf(roLoaded);
    expect(roText).toContain("OUT Kasir & COGS");
    expect(roText).toContain("Mode Pratinjau · Selaras Alur VHP");
    expect(roText).toContain("Belum ada data");
    expect(roText).not.toContain("Hitung Ulang");
    expect(roText).not.toContain("—");

    // 2. Non-editor (awi/fadil) -> tanpa tombol Hitung Ulang
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const nonEdTree = OutCogsSection({ todayIso: "2026-12-09", canEdit: false, readOnly: false });
    expect(textOf(nonEdTree)).not.toContain("Hitung Ulang");

    // 3. Editor (trian/demon/farras) -> tombol Hitung Ulang tampil
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const edTree = OutCogsSection({ todayIso: "2026-12-09", canEdit: true, readOnly: false });
    expect(textOf(edTree)).toContain("Hitung Ulang");
  });

  it("menamai preset awal bulan 'Sejak 1 <Bulan>' dan memakainya untuk Hitung Ulang dari tanggal 1 sampai hari ini", async () => {
    expect(monthStartPresetLabel("2026-12-09")).toBe("Sejak 1 Desember");
    expect(monthStartPresetLabel("2027-01-02")).toBe("Sejak 1 Januari");

    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [],
        totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({ ok: true, data: { schemaReady: true, rows: [] } });
    actionMocks.recalculateVhpPosAuditAction.mockResolvedValue({ ok: true, message: "ok" });

    stateRuntime.cursor = 0;
    const tree = OutCogsSection({ todayIso: "2026-12-09", canEdit: true, readOnly: false });
    const text = textOf(tree);
    expect(text).toContain("Sejak 1 Desember");
    expect(text).not.toContain("Bulan Ini");
    const presetBtn = findElement(tree, (el) => el.type === "button" && textOf(el).trim() === "Sejak 1 Desember");
    expect(presetBtn?.props["aria-pressed"]).toBe(true);

    const recalcBtn = findElement(tree, (el) => el.type === "button" && textOf(el).includes("Hitung Ulang"));
    (recalcBtn?.props.onClick as () => void)();
    await flushMicrotasks();
    expect(actionMocks.recalculateVhpPosAuditAction).toHaveBeenCalledWith({ dateFrom: "2026-12-01", dateTo: "2026-12-09" });
  });

  it("menampilkan 3 kartu ringkas, tabel Menu Belum Punya Resep (strictly missing_recipe + info open item), tabel OUT bahan, badge status aktif, dan memanggil recalculateVhpPosAuditAction", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          {
            sale_date: "2026-12-08",
            dept_no: 4,
            outlet_name: "Sunset Grill",
            art_no: 1430,
            item_name: "BBQ Chicken Pizza",
            subgroup_no: 35,
            subgroup_name: "PIZZA",
            qty_sold: 2,
            qty_cancelled: 0,
            sales_amount: 160_000,
            is_complimentary_or_zero: false,
            is_package_header: false,
            is_open_item: false,
            recipe_no_snapshot: 103072,
            unit_cost_snapshot: 20_000,
            total_cogs: 40_000,
            cost_status: "costed",
            target_store: "sg_food",
          },
          {
            sale_date: "2026-12-08",
            dept_no: 1,
            outlet_name: "d'Bistro",
            art_no: 2974,
            item_name: "Ayam Geprek Spesial",
            subgroup_no: 45,
            subgroup_name: "FOOD",
            qty_sold: 3,
            qty_cancelled: 0,
            sales_amount: 120_000,
            is_complimentary_or_zero: false,
            is_package_header: false,
            is_open_item: false,
            recipe_no_snapshot: 0,
            unit_cost_snapshot: null,
            total_cogs: null,
            cost_status: "missing_recipe",
            target_store: "kitchen",
          },
          {
            sale_date: "2026-12-08",
            dept_no: 2,
            outlet_name: "Room Service",
            art_no: 7000,
            item_name: "Misc Food Open",
            subgroup_no: 99,
            subgroup_name: "MISC",
            qty_sold: 1,
            qty_cancelled: 0,
            sales_amount: 120_000,
            is_complimentary_or_zero: false,
            is_package_header: false,
            is_open_item: true,
            recipe_no_snapshot: 0,
            unit_cost_snapshot: null,
            total_cogs: null,
            cost_status: "open_item_no_recipe",
            target_store: "kitchen",
          },
        ],
        totals: {
          totalSales: 400_000,
          totalCogs: 40_000,
          costedCount: 1,
          missingRecipeCount: 1,
          packageHeaderCount: 0,
          openItemCount: 1,
        },
      },
    });
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          {
            id: "cons-1",
            sale_date: "2026-12-08",
            period_month: "2026-12-01",
            dept_no: 4,
            outlet_name: "Sunset Grill",
            target_store: "sg_food",
            item_code: "1100013",
            item_name: "Dada Ayam Fillet",
            unit: "Kg",
            content_snapshot: 1000,
            qty_consumed: 0.2,
            unit_cost_snapshot: 60_000,
            total_cogs: 12_000,
            menu_breakdown: [
              { artNo: 1430, itemName: "BBQ Chicken Pizza", recipeNo: 103072, qtySold: 2, qtyConsumed: 0.2, cogs: 12_000 },
            ],
            posted_movement_id: "mov-vhp-1",
            posted_status: "posted",
          },
        ],
      },
    });
    actionMocks.recalculateVhpPosAuditAction.mockResolvedValue({
      ok: true,
      auditCount: 3,
      consumptionCount: 1,
      missingRecipeCount: 1,
      outPostedCount: 1,
      autoPostOut: true,
      message: "Hitung ulang selesai.",
    });

    const render = () => {
      stateRuntime.cursor = 0;
      return OutCogsSection({ todayIso: "2026-12-09", canEdit: true, readOnly: false });
    };

    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    const tLoaded = render();
    const loadedText = textOf(tLoaded);
    expect(loadedText).toContain("Potong OUT Otomatis Aktif");
    expect(loadedText).toContain("Rp 400.000");
    expect(loadedText).toContain("Rp 40.000");
    expect(loadedText).toContain("10,0% Modal");
    expect(loadedText).toContain("Ayam Geprek Spesial");
    // Open item tidak masuk baris tabel Menu Belum Punya Resep, hanya catatan info
    expect(loadedText).not.toContain("Misc Food Open");
    expect(loadedText).toContain("menu input bebas (open item");

    // Pindah ke tabel Pemakaian Bahan dari Kasir (OUT)
    const consToggle = findElement(
      tLoaded,
      (el) => el.type === "button" && textOf(el).includes("Pemakaian Bahan dari Kasir (1)"),
    );
    expect(consToggle).not.toBeNull();
    (consToggle!.props.onClick as () => void)();

    const tCons = render();
    const consText = textOf(tCons);
    expect(consText).toContain("SG Food");
    expect(consText).toContain("1100013");
    expect(consText).toContain("Dada Ayam Fillet");
    expect(consText).toContain("0,2 Kg");
    expect(consText).toContain("Rp 12.000");
    expect(consText).toContain("BBQ Chicken Pizza (2x)");
    expect(consText).toContain("Sudah Potong OUT");

    // Klik Hitung Ulang -> memanggil recalculateVhpPosAuditAction dengan rentang Bulan Ini (2026-12-01..2026-12-09)
    const recalcBtn = findElement(tCons, (el) => el.type === "button" && textOf(el).includes("Hitung Ulang"));
    expect(recalcBtn).not.toBeNull();
    (recalcBtn!.props.onClick as () => void)();
    await flushMicrotasks();

    expect(actionMocks.recalculateVhpPosAuditAction).toHaveBeenCalledWith({
      dateFrom: "2026-12-01",
      dateTo: "2026-12-09",
    });
    expect(routerMocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("menyelaraskan filter outlet secara otomatis saat pindah rentang dan menampilkan peringatan saat aksi gagal karena jaringan", async () => {
    actionMocks.getVhpPosDailyAuditAction
      .mockResolvedValueOnce({
        ok: true,
        data: {
          schemaReady: true,
          rows: [
            {
              sale_date: "2026-12-08",
              dept_no: 4,
              outlet_name: "Sunset Grill",
              art_no: 1430,
              item_name: "Menu SG",
              subgroup_no: 35,
              subgroup_name: "FOOD",
              qty_sold: 1,
              qty_cancelled: 0,
              sales_amount: 100_000,
              is_complimentary_or_zero: false,
              is_package_header: false,
              is_open_item: false,
              recipe_no_snapshot: 0,
              unit_cost_snapshot: null,
              total_cogs: null,
              cost_status: "missing_recipe",
              target_store: "sg_food",
            },
          ],
          totals: { totalSales: 100_000, totalCogs: 0, costedCount: 0, missingRecipeCount: 1, packageHeaderCount: 0, openItemCount: 0 },
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          schemaReady: true,
          rows: [
            {
              sale_date: "2026-12-09",
              dept_no: 1,
              outlet_name: "d'Bistro",
              art_no: 2001,
              item_name: "Menu Bistro Hari Ini",
              subgroup_no: 45,
              subgroup_name: "FOOD",
              qty_sold: 2,
              qty_cancelled: 0,
              sales_amount: 80_000,
              is_complimentary_or_zero: false,
              is_package_header: false,
              is_open_item: false,
              recipe_no_snapshot: 0,
              unit_cost_snapshot: null,
              total_cogs: null,
              cost_status: "missing_recipe",
              target_store: "kitchen",
            },
          ],
          totals: { totalSales: 80_000, totalCogs: 0, costedCount: 0, missingRecipeCount: 1, packageHeaderCount: 0, openItemCount: 0 },
        },
      })
      .mockRejectedValueOnce(new Error("network down"));

    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, rows: [] },
    });

    const render = () => {
      stateRuntime.cursor = 0;
      return OutCogsSection({ todayIso: "2026-12-09", canEdit: true, readOnly: false });
    };

    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    // Pilih outlet Sunset Grill (dept 4)
    const t1 = render();
    stateRuntime.effects = [];
    const outletSelect = findElement(t1, (el) => el.type === "select" && el.props["aria-label"] === "Saring outlet");
    expect(outletSelect).not.toBeNull();
    (outletSelect!.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "4" } });

    // Pindah preset ke "Hari Ini" yang hanya memiliki data d'Bistro (dept 1) -> dropdown otomatis fallback ke Semua Outlet agar baris tidak hilang
    const t2 = render();
    stateRuntime.effects = [];
    const todayBtn = findElement(t2, (el) => el.type === "button" && textOf(el).trim() === "Hari Ini");
    expect(todayBtn).not.toBeNull();
    (todayBtn!.props.onClick as () => void)();
    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    const tToday = render();
    stateRuntime.effects = [];
    const todayText = textOf(tToday);
    expect(todayText).toContain("Menu Bistro Hari Ini");
    const syncedSelect = findElement(tToday, (el) => el.type === "select" && el.props["aria-label"] === "Saring outlet");
    expect(syncedSelect?.props.value).toBe("");

    // Pindah preset ke "7 Hari" saat jaringan gagal -> tampilkan pesan galat ramah tanpa hang
    const sevenBtn = findElement(tToday, (el) => el.type === "button" && textOf(el).trim() === "7 Hari");
    expect(sevenBtn).not.toBeNull();
    (sevenBtn!.props.onClick as () => void)();
    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    const tErr = render();
    const errText = textOf(tErr);
    expect(errText).toContain("Gagal memuat data OUT Kasir & COGS");
    // Data rentang sebelumnya tidak boleh tetap tampil di bawah pesan galat
    expect(errText).not.toContain("Menu Bistro Hari Ini");
    expect(errText).not.toContain("Rp 80.000");

    // Preset Pilih Tanggal menolak tanggal tidak sah (2026-02-30) atau masa depan dengan fallback aman ke todayIso
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [],
        totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    const customBtn = findElement(tErr, (el) => el.type === "button" && textOf(el).trim() === "Pilih Tanggal");
    expect(customBtn).not.toBeNull();
    (customBtn!.props.onClick as () => void)();
    const tCustom = render();
    stateRuntime.effects = [];
    const dateInput = findElement(tCustom, (el) => el.type === DateInputID);
    expect(dateInput).not.toBeNull();
    (dateInput!.props.onChange as (nextIso: string) => void)("2026-02-30");
    actionMocks.getVhpPosDailyAuditAction.mockClear();
    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();
    expect(actionMocks.getVhpPosDailyAuditAction).toHaveBeenCalledWith({
      dateFrom: "2026-12-09",
      dateTo: "2026-12-09",
    });
  });

  it("menampilkan panel Bahan Resep Pakai Kode Lama / Stok 0 di VHP saat peringatan obsolete_recipe_ingredient tersedia", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [],
        totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: { schemaReady: true, rows: [] },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        alerts: [
          {
            id: "obs-1",
            audit_date: "2026-12-09",
            period_month: "2026-12-01",
            store: null,
            category: "obsolete_recipe_ingredient",
            severity: "warning",
            item_code: "1199999",
            item_name: "Bumbu Kode Lama",
            sheet_qty: 2.5,
            vhp_qty: 0,
            delta_qty: -2.5,
            summary_text: "Bahan resep memakai kode lama",
            details: { unit: "Kg", outlets: ["Sunset Grill", "d'Bistro"] },
            vhp_synced_at: "2026-12-09T02:00:00Z",
          },
        ],
      },
    });

    const render = () => {
      stateRuntime.cursor = 0;
      return OutCogsSection({ todayIso: "2026-12-09", canEdit: false, readOnly: true });
    };

    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    const tCollapsed = render();
    const collapsedText = textOf(tCollapsed);
    expect(collapsedText).toContain("Bahan Resep Pakai Kode Lama / Stok 0 di VHP (1 bahan)");
    expect(collapsedText).not.toContain("Bumbu Kode Lama");
    expect(collapsedText).not.toContain("—");

    const expandBtn = findElement(
      tCollapsed,
      (el) => el.type === "button" && textOf(el).trim() === "Lihat di Tab Bahan Kode Lama",
    );
    expect(expandBtn).not.toBeNull();
    (expandBtn!.props.onClick as () => void)();

    const tExpanded = render();
    const expandedText = textOf(tExpanded);
    expect(expandedText).toContain("1199999");
    expect(expandedText).toContain("Bumbu Kode Lama");
    expect(expandedText).toContain("Sunset Grill, d'Bistro");
    expect(expandedText).toContain("2,5 Kg");
  });

  it("mengelompokkan menu tanpa resep per menu unik lintas tanggal (mengecualikan Breakfast FIT & Banquet agar selaras CHECK COGS), menampilkan tab khusus Bahan Kode Lama beserta menu pemakainya, dan menandai baris kode lama sebagai Ditahan (Kode Lama)", async () => {
    expect(consumptionStatusMeta("preview", { isObsolete: true }).label).toBe("Ditahan (Kode Lama)");

    const grouped = groupMissingRecipeRows([
      {
        sale_date: "2026-12-08",
        dept_no: 1,
        outlet_name: "d'Bistro",
        art_no: 1640,
        item_name: "Nasi Goreng Sanghyang",
        subgroup_no: 10,
        subgroup_name: "MAIN COURSE",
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
        target_store: "kitchen",
      },
      {
        sale_date: "2026-12-07",
        dept_no: 1,
        outlet_name: "d'Bistro",
        art_no: 1640,
        item_name: "Nasi Goreng Sanghyang",
        subgroup_no: 10,
        subgroup_name: "MAIN COURSE",
        qty_sold: 5,
        qty_cancelled: 0,
        sales_amount: 500_000,
        is_complimentary_or_zero: false,
        is_package_header: false,
        is_open_item: false,
        recipe_no_snapshot: 0,
        unit_cost_snapshot: null,
        total_cogs: null,
        cost_status: "zero_cost_recipe",
        target_store: "kitchen",
      },
      {
        sale_date: "2026-12-08",
        dept_no: 1,
        outlet_name: "d'Bistro",
        art_no: 1641,
        item_name: "Breakfast FIT WD",
        subgroup_no: 10,
        subgroup_name: "BREAKFAST",
        qty_sold: 20,
        qty_cancelled: 0,
        sales_amount: 2_000_000,
        is_complimentary_or_zero: false,
        is_package_header: false,
        is_open_item: false,
        recipe_no_snapshot: 0,
        unit_cost_snapshot: null,
        total_cogs: null,
        cost_status: "missing_recipe",
        target_store: "kitchen",
      },
    ]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].item_name).toBe("Nasi Goreng Sanghyang");
    expect(grouped[0].qty_sold).toBe(15);
    expect(grouped[0].sales_amount).toBe(1_500_000);
    expect(grouped[0].sale_dates).toEqual(["2026-12-07", "2026-12-08"]);

    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          {
            sale_date: "2026-12-07",
            dept_no: 1,
            outlet_name: "d'Bistro",
            art_no: 1640,
            item_name: "Nasi Goreng Sanghyang",
            subgroup_no: 10,
            subgroup_name: "MAIN COURSE",
            qty_sold: 5,
            qty_cancelled: 0,
            sales_amount: 500_000,
            is_complimentary_or_zero: false,
            is_package_header: false,
            is_open_item: false,
            recipe_no_snapshot: 0,
            unit_cost_snapshot: null,
            total_cogs: null,
            cost_status: "missing_recipe",
            target_store: "kitchen",
          },
          {
            sale_date: "2026-12-08",
            dept_no: 1,
            outlet_name: "d'Bistro",
            art_no: 1640,
            item_name: "Nasi Goreng Sanghyang",
            subgroup_no: 10,
            subgroup_name: "MAIN COURSE",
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
            target_store: "kitchen",
          },
        ],
        totals: { totalSales: 1_500_000, totalCogs: 0, costedCount: 0, missingRecipeCount: 2, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          {
            id: "cons-valid",
            sale_date: "2026-12-08",
            period_month: "2026-12-01",
            dept_no: 4,
            outlet_name: "Sunset Grill",
            target_store: "sg_food",
            item_code: "1100013",
            item_name: "Dada Ayam Fillet",
            unit: "Kg",
            content_snapshot: 1000,
            qty_consumed: 0.2,
            unit_cost_snapshot: 60_000,
            total_cogs: 12_000,
            menu_breakdown: [
              { artNo: 1430, itemName: "BBQ Chicken Pizza", recipeNo: 103072, qtySold: 2, qtyConsumed: 0.2, cogs: 12_000 },
            ],
            posted_movement_id: "mov-1",
            posted_status: "posted",
          },
          {
            id: "cons-obs",
            sale_date: "2026-12-08",
            period_month: "2026-12-01",
            dept_no: 3,
            outlet_name: "d'Bar Karaoke & DBC",
            target_store: "dbc",
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            unit: "Btl",
            content_snapshot: 750,
            qty_consumed: 1.5,
            unit_cost_snapshot: 400_000,
            total_cogs: 600_000,
            menu_breakdown: [
              { artNo: 3100, itemName: "Tequila Shot", recipeNo: 201001, qtySold: 12, qtyConsumed: 1.5, cogs: 600_000 },
            ],
            posted_movement_id: null,
            posted_status: "preview",
          },
        ],
      },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        alerts: [
          {
            id: "obs-tequila",
            audit_date: "2026-12-09",
            period_month: "2026-12-01",
            store: null,
            category: "obsolete_recipe_ingredient",
            severity: "warning",
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            sheet_qty: 1.5,
            vhp_qty: 0,
            delta_qty: -1.5,
            summary_text: "Kode lama",
            details: { unit: "Btl", outlets: ["d'Bar Karaoke & DBC"] },
            vhp_synced_at: "2026-12-09T02:00:00Z",
          },
        ],
      },
    });

    const render = () => {
      stateRuntime.cursor = 0;
      return OutCogsSection({ todayIso: "2026-12-09", canEdit: true, readOnly: false, autoPostOutEnabled: true });
    };

    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    // 1. Default tab: Menu Belum Punya Resep (1 menu unik dari 2 catatan harian)
    const tMissing = render();
    const missingText = textOf(tMissing);
    expect(missingText).toContain("Potong OUT Otomatis Aktif");
    expect(missingText).toContain("Menu Belum Punya Resep (1)");
    expect(missingText).toContain("Bahan Kode Lama (1)");
    expect(missingText).toContain("dari 2 catatan penjualan harian");
    expect(missingText).toContain("2 hari (07/12/2026 s.d. 08/12/2026)");
    expect(missingText).not.toContain("—");

    // 2. Pindah ke tab khusus Bahan Kode Lama -> menampilkan menu pemakai ("Tequila Shot (12x)") & badge Ditahan
    const obsTabBtn = findElement(tMissing, (el) => el.type === "button" && textOf(el).includes("Bahan Kode Lama (1)"));
    expect(obsTabBtn).not.toBeNull();
    (obsTabBtn!.props.onClick as () => void)();
    const tObs = render();
    const obsText = textOf(tObs);
    expect(obsText).toContain("2201020");
    expect(obsText).toContain("Tequilla Jose Cuervo 750Ml");
    expect(obsText).toContain("Tequila Shot (12x)");
    expect(obsText).toContain("Ditahan (Kode Lama)");
    expect(obsText).not.toContain("—");

    // 3. Pindah ke tab Pemakaian Bahan dari Kasir -> baris valid Sudah Potong OUT, baris kode lama Ditahan (Kode Lama)
    const consTabBtn = findElement(
      tObs,
      (el) => el.type === "button" && textOf(el).includes("Pemakaian Bahan dari Kasir (2)"),
    );
    expect(consTabBtn).not.toBeNull();
    (consTabBtn!.props.onClick as () => void)();
    const tCons = render();
    const consText = textOf(tCons);
    expect(consText).toContain("Sudah Potong OUT");
    expect(consText).toContain("Ditahan (Kode Lama)");
    expect(consText).not.toContain("—");
  });

  it("menampilkan fallback details.menus bulanan saat rentang Hari Ini 0 baris, membedakan obsolete lintas bulan pada 7 Hari, dan menyesuaikan label Mode Pratinjau", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [],
        totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          {
            id: "cons-nov",
            sale_date: "2026-11-30",
            period_month: "2026-11-01",
            dept_no: 4,
            outlet_name: "Sunset Grill",
            target_store: "sg_food",
            item_code: "1104047",
            item_name: "xxx Tahu Putih",
            unit: "Pcs",
            content_snapshot: 1,
            qty_consumed: 2,
            unit_cost_snapshot: 5_000,
            total_cogs: 10_000,
            menu_breakdown: [],
            posted_movement_id: null,
            posted_status: "preview",
          },
          {
            id: "cons-dec",
            sale_date: "2026-12-02",
            period_month: "2026-12-01",
            dept_no: 4,
            outlet_name: "Sunset Grill",
            target_store: "sg_food",
            item_code: "1104047",
            item_name: "xxx Tahu Putih",
            unit: "Pcs",
            content_snapshot: 1,
            qty_consumed: 1,
            unit_cost_snapshot: 5_000,
            total_cogs: 5_000,
            menu_breakdown: [],
            posted_movement_id: null,
            posted_status: "preview",
          },
        ],
      },
    });
    // Pada 2026-12-01, 1104047 sudah tidak usang (hanya 2201020 yang usang dengan details.menus); pada 2026-11-01, 1104047 masih usang
    actionMocks.getVhpInventoryAuditAlertsAction.mockImplementation(async (input: { periodMonth: string }) => {
      if (input.periodMonth === "2026-12-01") {
        return {
          ok: true,
          data: {
            schemaReady: true,
            alerts: [
              {
                id: "obs-dec-tequila",
                audit_date: "2026-12-02",
                period_month: "2026-12-01",
                store: null,
                category: "obsolete_recipe_ingredient",
                severity: "warning",
                item_code: "2201020",
                item_name: "Tequilla Jose Cuervo 750Ml",
                sheet_qty: 2,
                vhp_qty: 0,
                delta_qty: -2,
                summary_text: "Kode lama",
                details: {
                  unit: "Btl",
                  outlets: ["d'Bar Karaoke & DBC"],
                  menus: [{ artNo: 3100, itemName: "Tequila Sunrise", recipeNo: 201009, qtySold: 6, qtyConsumed: 2, cogs: 800_000 }],
                },
                vhp_synced_at: "2026-12-02T02:00:00Z",
              },
            ],
          },
        };
      }
      return {
        ok: true,
        data: {
          schemaReady: true,
          alerts: [
            {
              id: "obs-nov-tahu",
              audit_date: "2026-11-30",
              period_month: "2026-11-01",
              store: null,
              category: "obsolete_recipe_ingredient",
              severity: "warning",
              item_code: "1104047",
              item_name: "xxx Tahu Putih",
              sheet_qty: 5,
              vhp_qty: 0,
              delta_qty: -5,
              summary_text: "Kode lama Nov",
              details: { unit: "Pcs", outlets: ["Sunset Grill"] },
              vhp_synced_at: "2026-11-30T02:00:00Z",
            },
          ],
        },
      };
    });

    // Uji lintas bulan (todayIso=2026-12-02 -> preset 7 Hari = 2026-11-26..2026-12-02) dalam Mode Pratinjau (autoPostOutEnabled=false)
    const render = () => {
      stateRuntime.cursor = 0;
      return OutCogsSection({ todayIso: "2026-12-02", canEdit: false, readOnly: true, autoPostOutEnabled: false });
    };

    const tInit = render();
    stateRuntime.effects = [];
    const sevenBtn = findElement(tInit, (el) => el.type === "button" && textOf(el).trim() === "7 Hari");
    expect(sevenBtn).not.toBeNull();
    (sevenBtn!.props.onClick as () => void)();
    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    // Kedua bulan (2026-12-01 dan 2026-11-01) harus ditarik
    expect(actionMocks.getVhpInventoryAuditAlertsAction).toHaveBeenCalledWith({
      periodMonth: "2026-12-01",
      category: "obsolete_recipe_ingredient",
    });
    expect(actionMocks.getVhpInventoryAuditAlertsAction).toHaveBeenCalledWith({
      periodMonth: "2026-11-01",
      category: "obsolete_recipe_ingredient",
    });

    const t7d = render();
    const bannerText = textOf(t7d);
    // Mode Pratinjau tidak boleh menyebut "Potong stok otomatis untuk kode lama ini ditahan"
    expect(bannerText).not.toContain("Potong stok otomatis untuk kode lama ini ditahan");

    // Buka tab Bahan Kode Lama -> fallback details.menus menampilkan "Tequila Sunrise (6x)" walau tidak ada di consumptionRows!
    const obsTabBtn = findElement(t7d, (el) => el.type === "button" && textOf(el).includes("Bahan Kode Lama (1)"));
    expect(obsTabBtn).not.toBeNull();
    (obsTabBtn!.props.onClick as () => void)();
    const tObs = render();
    const obsText = textOf(tObs);
    expect(obsText).toContain("Tequila Sunrise (6x)");
    expect(obsText).toContain("Kode Lama (Stok 0)");

    // Buka tab Pemakaian Bahan dari Kasir -> baris Nov (1104047) = Ditahan (Kode Lama), baris Des (1104047) = Pratinjau (bukan tercampur!)
    const consTabBtn = findElement(tObs, (el) => el.type === "button" && textOf(el).includes("Pemakaian Bahan dari Kasir (2)"));
    expect(consTabBtn).not.toBeNull();
    (consTabBtn!.props.onClick as () => void)();
    const tCons = render();
    const consText = textOf(tCons);
    expect(consText).toContain("Ditahan (Kode Lama)");
    expect(consText).toContain("Pratinjau");
  });

  it("mode fixedStore mengunci data OUT Kasir & COGS khusus ke departemen tersebut (memisahkan DBC dari d'Bar), otomatis menampilkan Bahan Kode Lama saat 0 kurang resep, dan menyembunyikan dropdown outlet tunggal", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          {
            sale_date: "2026-12-01",
            dept_no: 3,
            outlet_name: "d'Bar Karaoke & DBC",
            art_no: 3101,
            item_name: "DBC TEQUILA JOSE CUERVO BOTTLE",
            subgroup_no: 45,
            subgroup_name: "DBC SPIRIT",
            qty_sold: 1,
            qty_cancelled: 0,
            sales_amount: 1_200_000,
            is_complimentary_or_zero: false,
            is_package_header: false,
            is_open_item: false,
            recipe_no_snapshot: 804006,
            unit_cost_snapshot: 400_000,
            total_cogs: 400_000,
            cost_status: "costed",
            target_store: "dbc",
          },
          {
            sale_date: "2026-12-01",
            dept_no: 3,
            outlet_name: "d'Bar Karaoke & DBC",
            art_no: 3201,
            item_name: "PKG HEINEKEN PITCHER",
            subgroup_no: 21,
            subgroup_name: "BEER",
            qty_sold: 2,
            qty_cancelled: 0,
            sales_amount: 500_000,
            is_complimentary_or_zero: false,
            is_package_header: false,
            is_open_item: false,
            recipe_no_snapshot: 801004,
            unit_cost_snapshot: 100_000,
            total_cogs: 200_000,
            cost_status: "costed",
            target_store: "bar",
          },
        ],
        totals: { totalSales: 1_700_000, totalCogs: 600_000, costedCount: 2, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          {
            id: "cons-dbc-1",
            sale_date: "2026-12-01",
            period_month: "2026-12-01",
            dept_no: 3,
            outlet_name: "d'Bar Karaoke & DBC",
            target_store: "dbc",
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            unit: "Btl",
            content_snapshot: 750,
            qty_consumed: 1,
            unit_cost_snapshot: 400_000,
            total_cogs: 400_000,
            menu_breakdown: [
              { artNo: 3101, itemName: "DBC TEQUILA JOSE CUERVO BOTTLE", recipeNo: 804006, qtySold: 1, qtyConsumed: 1, cogs: 400_000 },
            ],
            posted_movement_id: null,
            posted_status: "preview",
          },
        ],
      },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        alerts: [
          {
            id: "obs-dbc-tequila",
            audit_date: "2026-12-15",
            period_month: "2026-12-01",
            store: null,
            category: "obsolete_recipe_ingredient",
            severity: "warning",
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            sheet_qty: 16.6,
            vhp_qty: 0,
            delta_qty: -16.6,
            summary_text: "Tequila kode lama",
            details: { unit: "Btl", outlets: ["d'Bar Karaoke & DBC"], target_stores: ["bar", "dbc"] },
            vhp_synced_at: "2026-12-15T02:00:00Z",
          },
          {
            id: "obs-bar-heineken",
            audit_date: "2026-12-15",
            period_month: "2026-12-01",
            store: null,
            category: "obsolete_recipe_ingredient",
            severity: "warning",
            item_code: "2201004",
            item_name: "Beer Heineken Can 330Ml",
            sheet_qty: 28,
            vhp_qty: 0,
            delta_qty: -28,
            summary_text: "Heineken kode lama",
            details: { unit: "Can", outlets: ["d'Bar Karaoke & DBC"], target_stores: ["bar"] },
            vhp_synced_at: "2026-12-15T02:00:00Z",
          },
        ],
      },
    });

    const render = () => {
      stateRuntime.cursor = 0;
      return OutCogsSection({ todayIso: "2026-12-15", canEdit: true, readOnly: false, fixedStore: "dbc" });
    };

    render();
    for (const eff of stateRuntime.effects.splice(0)) eff();
    await flushMicrotasks();

    // Kueri pemakaian bahan langsung membawa store: "dbc"
    expect(actionMocks.getVhpPosDailyConsumptionAction).toHaveBeenCalledWith({
      store: "dbc",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-15",
    });

    const tree = render();
    const txt = textOf(tree);
    expect(txt).toContain("OUT Kasir & COGS · DBC");
    // Hanya penjualan DBC (Rp 1.200.000), bukan gabungan d'Bar (Rp 1.700.000)
    expect(txt).toContain("Rp 1.200.000");
    expect(txt).not.toContain("Rp 1.700.000");
    // Hanya 1 bahan kode lama milik DBC (Tequila), bukan Heineken milik d'Bar
    expect(txt).toContain("Bahan Kode Lama (1)");
    expect(txt).toContain("Tequilla Jose Cuervo 750Ml");
    expect(txt).toContain("DBC TEQUILA JOSE CUERVO BOTTLE (1x)");
    // Qty menampilkan khusus DBC (1 Btl), bukan 16,6 Btl gabungan semua outlet
    expect(txt).toContain("1 Btl");
    expect(txt).not.toContain("16,6 Btl");
    expect(txt).not.toContain("Beer Heineken Can 330Ml");
    // Outlet tunggal di dalam DBC -> dropdown Saring outlet tidak ditampilkan
    expect(findElement(tree, (el) => el.type === "select" && el.props["aria-label"] === "Saring outlet")).toBeNull();
    // Otomatis membuka tab Bahan Kode Lama saat Menu Belum Punya Resep = 0 dan Bahan Kode Lama > 0
    const obsTabBtn = findElement(tree, (el) => el.type === "button" && textOf(el).includes("Bahan Kode Lama (1)"));
    expect(obsTabBtn?.props["aria-pressed"]).toBe(true);

    // Uji helper filterObsoleteAlertsForStore saat restrictToRangeHits=true (mode Pilih Tanggal)
    const restricted = filterObsoleteAlertsForStore(
      [
        {
          id: "a1",
          audit_date: "2026-12-15",
          period_month: "2026-12-01",
          store: null,
          category: "obsolete_recipe_ingredient",
          severity: "warning",
          item_code: "2201020",
          item_name: "Tequila",
          sheet_qty: 16.6,
          vhp_qty: 0,
          delta_qty: -16.6,
          summary_text: "",
          details: { target_stores: ["dbc"] },
          vhp_synced_at: "",
        },
        {
          id: "a2",
          audit_date: "2026-12-15",
          period_month: "2026-12-01",
          store: null,
          category: "obsolete_recipe_ingredient",
          severity: "warning",
          item_code: "2201010",
          item_name: "Chivas",
          sheet_qty: 7,
          vhp_qty: 0,
          delta_qty: -7,
          summary_text: "",
          details: { target_stores: ["dbc"] },
          vhp_synced_at: "",
        },
      ],
      "dbc",
      new Set(["2201020"]),
      true,
    );
    expect(restricted.map((a) => a.item_code)).toEqual(["2201020"]);
  });
});
