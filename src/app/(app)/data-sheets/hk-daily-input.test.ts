import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stateRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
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
    useRef: <T,>(initial: T) => ({ current: initial }),
    useEffect: vi.fn(),
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const hkActions = vi.hoisted(() => ({
  openHkWebMonth: vi.fn(async () => ({ ok: true, message: "ok" })),
  pullStoreSheetAndRefreshOpening: vi.fn(async () => ({ ok: true, message: "ok" })),
  recordHkDailyMovements: vi.fn(async () => ({ ok: true, message: "ok" })),
  updateHkMovement: vi.fn(async () => ({ ok: true, message: "ok" })),
  deleteHkMovement: vi.fn(async () => ({ ok: true, message: "ok" })),
  saveHkWebItem: vi.fn(async () => ({ ok: true, message: "ok" })),
  deleteHkWebItem: vi.fn(async () => ({ ok: true, message: "ok" })),
  createWebStockTransfer: vi.fn(async () => ({ ok: true, message: "ok" })),
  updateOrCancelWebStockTransfer: vi.fn(async () => ({ ok: true, message: "ok" })),
  reconcileManualInWithVhp: vi.fn(async () => ({ ok: true, message: "ok" })),
  registerWipItemAction: vi.fn(async () => ({ ok: true, message: "ok" })),
  recordWipProductionAction: vi.fn(async () => ({ ok: true, message: "ok" })),
}));

vi.mock("@/lib/actions/hk-stock", () => hkActions);

const vhpInvActions = vi.hoisted(() => ({
  getWipSubrecipesAction: vi.fn(async () => ({
    ok: true,
    recipes: [
      {
        recipeNo: 103066,
        recipeName: "DOUGH PIZZA NEW",
        portion: 3,
        usedByCount: 15,
        ingredients: [
          { itemCode: "1107030", itemName: "Tepung Terigu", unit: "Kg", qtyPerUnit: 0.15, content: 1000 },
        ],
      },
    ],
  })),
  searchVhpMasterItemsAction: vi.fn(async () => ({
    ok: true,
    data: {
      schemaReady: true,
      total: 1,
      items: [
        {
          item_code: "1100001",
          item_name: "Ayam",
          main_group_no: 1,
          main_group_name: "FOOD",
          subgroup_no: 1100,
          subgroup_name: "MEAT",
          unit: "Kg",
          delivery_unit: "Kg",
          content: 1000,
          delivery_factor: 1,
          vk_preis: 34790,
          ek_aktuell: 34500,
          ek_letzter: 34500,
          min_stock: null,
          vhp_synced_at: null,
        },
      ],
    },
  })),
  addItemFromVhpMasterAction: vi.fn(async () => ({
    ok: true,
    itemCode: "1100001",
    message: "ok",
  })),
  reconcileManualOutWithVhpAction: vi.fn(async () => ({
    ok: true,
    message: "Catatan keluar manual berhasil dicocokkan dengan OUT POS VHP.",
  })),
  reconcileManualTransferWithVhpAction: vi.fn(async () => ({
    ok: true,
    message: "Transfer manual berhasil dicocokkan dengan data Transfer VHP.",
  })),
  getReceivingHistorySummaryAction: vi.fn(async () => ({
    ok: true,
    data: {
      schemaReady: true,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-15",
      allowedStores: ["dbc"],
      counts: { vhpInCount: 0, manualInCount: 0, transferCount: 0 },
      receivings: [],
      transfers: [],
    },
  })),
  getVhpPosDailyAuditAction: vi.fn(async () => ({
    ok: true,
    data: {
      schemaReady: true,
      rows: [],
      totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
    },
  })),
  getVhpPosDailyConsumptionAction: vi.fn(async () => ({
    ok: true,
    data: { schemaReady: true, rows: [] },
  })),
  getVhpInventoryAuditAlertsAction: vi.fn(async () => ({
    ok: true,
    data: { schemaReady: true, periodMonth: "2026-12-01", alerts: [] },
  })),
  recalculateVhpPosAuditAction: vi.fn(async () => ({
    ok: true,
    message: "ok",
  })),
}));

vi.mock("@/lib/actions/vhp-inventory", () => vhpInvActions);

import { DateInputID } from "@/components/ui/date-input-id";
import { HkDailyInput } from "./hk-daily-input";
import { HkSection } from "./hk-section";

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

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<Record<string, unknown>>;
    if (predicate(el)) out.push(el);
    findElements(el.props.children as ReactNode, predicate, out);
  }
  return out;
}

/** Sel OUT kini tombol seperti IN: klik membuka popup "out" berisi isian OUT manual. */
function clickOutCell(tree: ReactNode, itemName: string) {
  const btn = findElement(
    tree,
    (el) => el.type === "button" && el.props["aria-label"] === `OUT ${itemName}`,
  );
  expect(btn).not.toBeNull();
  (btn!.props.onClick as () => void)();
}

const SAMPLE_ITEMS = [
  {
    period_month: "2026-11-01",
    item_code: "2200003",
    item_name: "Air Mineral 600 Ml",
    unit: "Carton",
    stock_awal: 0,
    total_in: 1080,
    total_out: 1059,
    stock_akhir: 21,
    average_price: 1354,
    stock_value: 28434,
  },
  {
    period_month: "2026-11-01",
    item_code: "3304000",
    item_name: "Amplop Kosong",
    unit: "Pcs",
    stock_awal: 0,
    total_in: 0,
    total_out: 0,
    stock_akhir: 0,
    average_price: 500,
    stock_value: 0,
  },
];

describe("HkDailyInput", () => {
  beforeEach(() => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
  });

  it("menyiapkan bulan Desember 2026 otomatis saat baru November yang ada dan mengunci arsip saat Desember sudah dibuka", () => {
    const autoHtml = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(autoHtml).toContain("Menyiapkan bulan Desember 2026 otomatis (HK)");
    expect(autoHtml).not.toContain("Buka Desember 2026");
    expect(autoHtml).not.toContain("—");

    stateRuntime.slots = [];
    stateRuntime.cursor = 0;

    const archiveHtml = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
        canEdit: true,
      }),
    );

    expect(archiveHtml).toContain("November 2026 adalah arsip Google Sheet");
    expect(archiveHtml).toContain("Tarik Final Nov");
    expect(archiveHtml).toContain("Pindah ke Desember 2026");

    // Non-editor (devita/awi/fadil) tidak boleh melihat tombol Tarik Final pada arsip maupun bulan web
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const nonEditorArchiveHtml = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
        canEdit: false,
      }),
    );
    expect(nonEditorArchiveHtml).not.toContain("Tarik Final");
  });

  it("menampilkan tabel vertikal semua barang, tombol Layar Penuh, filter stok, dan tombol Riwayat saat mode web", () => {
    const html = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "mov-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-01",
            item_code: "2200003",
            day: 1,
            qty_in: null,
            qty_out: 5,
            location: "Room & SRD",
          },
        ],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: { "2026-12-01": "2026-12-01T04:00:00Z" },
          itemVersions: { "2026-12-01|2200003": 1 },
          movementNotes: { "mov-1": { note: "Kamar 101", created_at: "2026-12-01T04:00:00Z" } },
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(html).toContain("Lembar Harian Stok HK");
    expect(html).toContain("Stok awal diambil dari stok terakhir 30 November 2026");
    expect(html).toContain("Article No");
    expect(html).toContain("Nama Barang");
    expect(html).toContain("Satuan");
    expect(html).toContain("Stok 30 Nov");
    expect(html).not.toContain("Sisa Skrg");
    expect(html).toContain("Stok Akhir");
    expect(html).toContain("Tgl Berikutnya");
    expect(html).toContain("Layar Penuh");
    expect(html).not.toContain("Semua (2)");
    expect(html).not.toContain("Ada stok (1)");
    expect(html).not.toContain("Diisi (0)");
    expect(html).toContain("Riwayat (1)");
    expect(html).toContain("Menampilkan 1-2 dari 2 barang");
    expect(html).toContain("Air Mineral 600 Ml");
    expect(html).toContain("Amplop Kosong");
    expect(html).not.toContain("—");
  });

  it("menampilkan peringatan jujur bila migrasi 0090 belum dipasang", () => {
    const html = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: false,
          schemaMessage: "Jalankan migrasi 0090_hk_web_stock_input.sql terlebih dahulu.",
          monthModes: {},
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(html).toContain("Fitur input stok web belum aktif di database");
    expect(html).toContain("0090_hk_web_stock_input.sql");
  });

  it("mengubah tanggal dalam masa tenggang 3 hari dan pindah halaman 50 barang saat tombol navigasi diklik", () => {
    const sixtyItems = Array.from({ length: 60 }, (_, idx) => ({
      period_month: "2026-12-01",
      item_code: `HK-${String(idx + 1).padStart(3, "0")}`,
      item_name: `Barang ${String(idx + 1).padStart(3, "0")}`,
      unit: "Pcs",
      stock_awal: 10,
      total_in: 0,
      total_out: 0,
      stock_akhir: 10,
      average_price: 1000,
      stock_value: 10000,
    }));

    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: sixtyItems,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-03",
      });
    };

    const tree1 = renderOnce();
    const prevDateBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal sebelumnya");
    const nextDateBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal berikutnya");
    const dateInput1 = findElement(tree1, (el) => el.type === DateInputID);
    const nextPageBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Halaman berikutnya");

    // Hari ini 2026-12-03 -> Tgl Berikutnya nonaktif (tidak boleh masa depan), Tgl Sebelumnya aktif (backdate)
    expect(dateInput1?.props.value).toBe("2026-12-03");
    expect(dateInput1?.props.min).toBe("2026-12-01");
    expect(dateInput1?.props.max).toBe("2026-12-03");
    expect(prevDateBtn1?.props.disabled).toBe(false);
    expect(nextDateBtn1?.props.disabled).toBe(true);
    expect(nextPageBtn1?.props.disabled).toBe(false);
    expect(textOf(tree1)).toContain("Menampilkan 1-50 dari 60 barang");

    // Klik Tgl Sebelumnya (backdate ke 2 Des) dan Halaman berikutnya
    (prevDateBtn1?.props.onClick as () => void)();
    (nextPageBtn1?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const nextDateBtn2 = findElement(tree2, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal berikutnya");
    const dateInput2 = findElement(tree2, (el) => el.type === DateInputID);
    const prevPageBtn2 = findElement(tree2, (el) => el.type === "button" && el.props["aria-label"] === "Halaman sebelumnya");

    expect(dateInput2?.props.value).toBe("2026-12-02");
    expect(nextDateBtn2?.props.disabled).toBe(false);
    expect(prevPageBtn2?.props.disabled).toBe(false);
    expect(textOf(tree2)).toContain("Menampilkan 51-60 dari 60 barang");

    // Klik Tgl Berikutnya kembali ke 3 Des dan halaman 1
    (nextDateBtn2?.props.onClick as () => void)();
    (prevPageBtn2?.props.onClick as () => void)();

    const tree3 = renderOnce();
    const dateInput3 = findElement(tree3, (el) => el.type === DateInputID);
    expect(dateInput3?.props.value).toBe("2026-12-03");
    expect(textOf(tree3)).toContain("Menampilkan 1-50 dari 60 barang");
  });

  it("menampilkan status penyiapan otomatis sesuai divisi stok lain (Main Store / Minuman / Engineering)", () => {
    const html = textOf(
      HkDailyInput({
        store: "main",
        storeShort: "Main Store",
        tab: "main",
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(html).toContain("Menyiapkan bulan Desember 2026 otomatis (Main Store)");
    expect(html).not.toContain("Buka Desember 2026");
    expect(html).not.toContain("—");
  });

  it("menyembunyikan tombol Tarik Final saat bulan sebelumnya sudah mode web (Januari 2027)", () => {
    const html = textOf(
      HkDailyInput({
        store: "hk",
        storeShort: "HK",
        tab: "hk",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2027-01-01" })),
        movements: [],
        months: ["2027-01-01", "2026-12-01", "2026-11-01"],
        activeMonth: "2027-01-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2027-01-01": "web", "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2027-01-02",
      }),
    );

    expect(html).toContain("Lembar Harian Stok HK (Januari 2027)");
    expect(html).not.toContain("Tarik Final");
  });

  it("mengganti tombol Barang/Opname dengan Tambah Barang, ikon pensil per baris untuk edit + alasan wajib, dan tombol Log Permanen", () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: { "2026-12-01": "2026-12-02T09:00:00Z" },
          itemVersions: { "2026-12-01|2200003": 2 },
          lockedItems: { "2026-12-01|2200003": true },
          movementNotes: {},
        },
        auditLogs: {
          schemaReady: true,
          logs: [
            {
              id: "log-1",
              module: "stock",
              store: "hk",
              period_key: "2026-12-01",
              action: "item_update",
              entity_type: "item",
              entity_id: "item-1",
              item_code: "2200003",
              item_name: "Air Mineral 600 Ml",
              actor_user_id: "u-1",
              actor_username: "farras",
              actor_role: "admin",
              summary: "Koreksi / Opname barang: Stok Awal 21 -> 25",
              change_note: "Hasil opname fisik 2 Des",
              before_data: { stock_awal: 21 },
              after_data: { stock_awal: 25 },
              created_at: "2026-12-02T09:00:00Z",
            },
          ],
        },
        todayIso: "2026-12-02",
        canEdit: true,
      });
    };

    const tree1 = renderOnce();
    const text1 = textOf(tree1);
    expect(text1).not.toContain("Barang / Opname");
    expect(text1).toContain("Tambah Barang");
    expect(text1).toContain("Log Permanen (1)");
    expect(text1).toContain("Opname");

    // Klik ikon pensil langsung pada baris Air Mineral 600 Ml
    const pencilBtn = findElement(
      tree1,
      (el) => el.type === "button" && el.props["aria-label"] === "Edit barang Air Mineral 600 Ml",
    );
    expect(pencilBtn).not.toBeNull();
    (pencilBtn?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const text2 = textOf(tree2);
    expect(text2).toContain("Edit Barang / Opname (HK)");
    expect(text2).toContain("Catatan / Alasan Perubahan (Wajib untuk Log Permanen)");
    expect(text2).toContain("Hapus Barang Ini");

    // Tutup modal edit lalu buka modal Log Permanen dan pastikan tidak ada tombol hapus/edit log
    const closeEditBtn = findElement(
      tree2,
      (el) => el.type === "button" && el.props["aria-label"] === "Tutup formulir barang",
    );
    (closeEditBtn?.props.onClick as () => void)();

    const tree3 = renderOnce();
    const auditBtn = findElement(
      tree3,
      (el) =>
        el.type === "button" &&
        typeof el.props.title === "string" &&
        el.props.title.includes("log audit permanen"),
    );
    expect(auditBtn).not.toBeNull();
    (auditBtn?.props.onClick as () => void)();

    const tree4 = renderOnce();
    const text4 = textOf(tree4);
    expect(text4).toContain("Log Perubahan Permanen (HK)");
    expect(text4).toContain("Riwayat Permanen");
    expect(text4).toContain("@farras");
    expect(text4).toContain("Hasil opname fisik 2 Des");
    expect(text4).not.toContain("Hapus Log");
  });

  it("meminta konfirmasi sebelum menyimpan jika angka Keluar menyebabkan stok menjadi minus, serta menampilkan badge Harga & total Log Permanen", () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          lockedItems: {},
          lockedPrices: { "2026-12-01|3304000": true },
          movementNotes: {},
        },
        auditLogs: {
          schemaReady: true,
          logs: [],
          totalCount: 250,
        },
        todayIso: "2026-12-02",
      });
    };

    const tree1 = renderOnce();
    const text1 = textOf(tree1);
    expect(text1).toContain("Log Permanen (250)");
    expect(text1).toContain("Harga");

    clickOutCell(tree1, "Air Mineral 600 Ml");
    const tree1b = renderOnce();
    const outInput = findElement(
      tree1b,
      (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml",
    );
    expect(outInput).not.toBeNull();
    (outInput?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "30" } });

    const tree2 = renderOnce();
    const locSelect = findElement(
      tree2,
      (el) => el.type === "select" && el.props["aria-label"] === "Lokasi pemakaian Air Mineral 600 Ml",
    );
    expect(locSelect).not.toBeNull();
    (locSelect?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Room" } });

    const tree3 = renderOnce();
    const saveBtn = findElement(
      tree3,
      (el) => el.type === "button" && textOf(el).includes("Simpan Keluar (1 Barang)"),
    );
    expect(saveBtn).not.toBeNull();
    (saveBtn?.props.onClick as () => void)();

    const tree4 = renderOnce();
    const text4 = textOf(tree4);
    expect(text4).toContain("stok MINUS");
    expect(text4).toContain("Tetap Simpan (Stok Minus)");
    expect(text4).toContain("Periksa Kembali");
  });

  it("menampilkan catatan opsional saat Tambah Barang Baru dan wajib catatan saat Edit/Opname barang", () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          lockedItems: {},
          lockedPrices: {},
          movementNotes: {},
        },
        todayIso: "2026-12-02",
      });
    };

    const tree1 = renderOnce();
    const addBtn = findElement(
      tree1,
      (el) => el.type === "button" && textOf(el).includes("Tambah Barang"),
    );
    expect(addBtn).not.toBeNull();
    (addBtn?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const text2 = textOf(tree2);
    expect(text2).toContain("Tambah Barang Baru (HK)");
    expect(text2).toContain("Catatan Penambahan (opsional, tercatat di Log Permanen)");
  });

  it("meletakkan drawer Hapus Barang Ini di luar <form> edit agar Enter pada alasan hapus tidak mengirim form simpan edit", () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 2 },
          lockedItems: {},
          lockedPrices: {},
          movementNotes: {},
        },
        todayIso: "2026-12-02",
        canEdit: true,
      });
    };

    const tree1 = renderOnce();
    const pencilBtn = findElement(
      tree1,
      (el) => el.type === "button" && el.props["aria-label"] === "Edit barang Air Mineral 600 Ml",
    );
    (pencilBtn?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const toggleDeleteBtn = findElement(
      tree2,
      (el) => el.type === "button" && textOf(el).includes("Hapus Barang Ini"),
    );
    expect(toggleDeleteBtn).not.toBeNull();
    (toggleDeleteBtn?.props.onClick as () => void)();

    const tree3 = renderOnce();
    const editForm = findElement(tree3, (el) => el.type === "form");
    expect(editForm).not.toBeNull();
    // Drawer hapus harus ada di dialog, tetapi TIDAK di dalam <form> simpan edit.
    expect(textOf(tree3)).toContain("Alasan Penghapusan Barang (Wajib untuk Log Permanen)");
    expect(textOf(editForm)).not.toContain("Alasan Penghapusan Barang");
  });

  it("menolak simpan harian bila tanggal diubah ke luar bulan aktif dan mengabaikan pengosongan tanggal agar tidak menjadi NaN", () => {
    vi.clearAllMocks();
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          lockedItems: {},
          lockedPrices: {},
          movementNotes: {},
        },
        todayIso: "2026-12-02",
      });
    };

    const tree1 = renderOnce();
    const dateInput = findElement(tree1, (el) => el.type === DateInputID);
    expect(dateInput?.props.value).toBe("2026-12-02");

    // Mengosongkan input tanggal tidak boleh menghapus tanggal aktif menjadi NaN
    (dateInput?.props.onChange as (nextIso: string) => void)("");
    const treeCleared = renderOnce();
    const dateAfterClear = findElement(treeCleared, (el) => el.type === DateInputID);
    expect(dateAfterClear?.props.value).toBe("2026-12-02");
    expect(textOf(treeCleared)).not.toContain("NaN");

    // Isi Keluar + lokasi lewat popup OUT, ketik tanggal bulan lain (Januari 2027), lalu tekan Simpan -> wajib ditolak tanpa memanggil server action
    clickOutCell(treeCleared, "Air Mineral 600 Ml");
    const treeOut = renderOnce();
    const outInput = findElement(
      treeOut,
      (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml",
    );
    (outInput?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "5" } });

    const tree2 = renderOnce();
    const locSelect = findElement(
      tree2,
      (el) => el.type === "select" && el.props["aria-label"] === "Lokasi pemakaian Air Mineral 600 Ml",
    );
    (locSelect?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Room" } });

    const dateBeforeSave = findElement(renderOnce(), (el) => el.type === DateInputID);
    (dateBeforeSave?.props.onChange as (nextIso: string) => void)("2027-01-05");

    const tree2b = renderOnce();
    const saveBtn = findElement(
      tree2b,
      (el) => el.type === "button" && textOf(el).includes("Simpan Keluar (1 Barang)"),
    );
    expect(saveBtn).not.toBeNull();
    (saveBtn?.props.onClick as () => void)();

    expect(hkActions.recordHkDailyMovements).not.toHaveBeenCalled();
    const tree3 = renderOnce();
    expect(textOf(tree3)).toContain("harus berada di dalam bulan aktif");
  });

  it("menghilangkan ikon pensil & edit/hapus riwayat saat canEdit=false sambil tetap menampilkan Tambah Barang, serta mengunci periode sesudah masa tenggang 3 hari", () => {
    const renderNonEditor = (todayIso: string) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "mov-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-02",
            item_code: "2200003",
            day: 2,
            qty_in: 5,
            qty_out: null,
            location: null,
          },
        ],
        months: ["2027-01-01", "2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2027-01-01": "web", "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          movementNotes: {},
        },
        todayIso,
        canEdit: false,
      });
    };

    // Pada bulan aktif (3 Des): non-editor tidak punya ikon pensil, tetap punya Tambah Barang
    const treeActive = renderNonEditor("2026-12-03");
    expect(
      findElement(treeActive, (el) => el.type === "button" && el.props["aria-label"] === "Edit barang Air Mineral 600 Ml"),
    ).toBeNull();
    expect(findElement(treeActive, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"))).not.toBeNull();

    // Buka modal Riwayat: tombol Edit & Hapus tidak boleh muncul di DOM
    const histBtn = findElement(treeActive, (el) => el.type === "button" && textOf(el).includes("Riwayat"));
    expect(histBtn).not.toBeNull();
    (histBtn?.props.onClick as () => void)();
    const treeHist = renderNonEditor("2026-12-03");
    expect(findElement(treeHist, (el) => el.type === "button" && textOf(el).trim() === "Edit")).toBeNull();
    expect(findElement(treeHist, (el) => el.type === "button" && textOf(el).trim() === "Hapus")).toBeNull();

    // Backdate permanen (13 Des 2026): pada 2 Jan 2027 maupun 4 Jan 2027, Desember 2026 tetap terbuka (tanpa spanduk Masa Tenggang 3 Hari dan tanpa terkunci)
    stateRuntime.slots = [];
    const treeOpenJan = renderNonEditor("2027-01-04");
    const openText = textOf(treeOpenJan);
    expect(openText).not.toContain("Masa Tenggang 3 Hari");
    expect(openText).not.toContain("sudah terkunci (tutup periode)");
    expect(openText).toContain("01/12/2026");
    expect(openText).toContain("31/12/2026");
    expect(findElement(treeOpenJan, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"))).not.toBeNull();
  });

  it("menangani gudang tanpa daftar bulan (months=[]) tanpa spinner abadi dan memblokir tampilan bulan masa depan", () => {
    const emptyStoreHtml = textOf(
      HkDailyInput({
        store: "eng",
        storeShort: "Engineering",
        items: [],
        movements: [],
        months: [],
        activeMonth: null,
        webMeta: {
          schemaReady: true,
          monthModes: {},
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-03",
        canEdit: false,
      }),
    );
    expect(emptyStoreHtml).not.toContain("Menyiapkan bulan Desember 2026 otomatis");
    expect(emptyStoreHtml).toContain("Belum ada bulan stok web");
    expect(emptyStoreHtml).not.toContain("Data bulan arsip terkunci");
    expect(emptyStoreHtml).toContain("Buka Desember 2026");

    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const futureMonthTree = HkDailyInput({
      store: "hk",
      storeShort: "HK",
      items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2027-01-01" })),
      movements: [],
      months: ["2027-01-01", "2026-12-01"],
      activeMonth: "2027-01-01",
      webMeta: {
        schemaReady: true,
        monthModes: { "2027-01-01": "web", "2026-12-01": "web" },
        monthUpdatedAt: {},
        itemVersions: {},
        movementNotes: {},
      },
      todayIso: "2026-12-03",
      canEdit: true,
    });
    const futureText = textOf(futureMonthTree);
    expect(futureText).toContain("Januari 2027 belum dimulai");
    expect(futureText).toContain("Pindah ke Desember 2026");
    expect(findElement(futureMonthTree, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"))).toBeNull();
    expect(findElement(futureMonthTree, (el) => el.type === "button" && textOf(el).includes("Simpan Keluar"))).toBeNull();
  });

  it("mereset halaman ke 1 dan menampilkan penanda draf di bagian lain saat berpindah partId Main Store", () => {
    const foodItems = Array.from({ length: 55 }, (_, i) => ({
      period_month: "2026-12-01",
      item_code: `11${String(i + 1).padStart(5, "0")}`,
      item_name: `Bahan Makanan ${String(i + 1).padStart(2, "0")}`,
      unit: "Kg",
      stock_awal: 10,
      total_in: 0,
      total_out: 0,
      stock_akhir: 10,
      average_price: 10000,
      stock_value: 100000,
    }));
    const bevItems = Array.from({ length: 55 }, (_, i) => ({
      period_month: "2026-12-01",
      item_code: `22${String(i + 1).padStart(5, "0")}`,
      item_name: `Minuman ${String(i + 1).padStart(2, "0")}`,
      unit: "Btl",
      stock_awal: 10,
      total_in: 0,
      total_out: 0,
      stock_akhir: 10,
      average_price: 15000,
      stock_value: 150000,
    }));
    const meta = {
      schemaReady: true,
      monthModes: { "2026-12-01": "web" as const, "2026-11-01": "sheet" as const },
      monthUpdatedAt: {},
      itemVersions: {},
      movementNotes: {},
    };
    const renderPart = (partId: string, items: typeof foodItems) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "kitchen",
        storeShort: `Kitchen ${partId}`,
        tab: "kitchen",
        partId,
        items,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: meta,
        todayIso: "2026-12-04",
        canEdit: true,
      });
    };

    const treeFood0 = renderPart("makanan", foodItems);
    // Isi draf pada barang pertama makanan lewat popup OUT dan pindah ke halaman 2.
    clickOutCell(treeFood0, "Bahan Makanan 01");
    const treeFood1 = renderPart("makanan", foodItems);
    const qtyOutInput = findElement(
      treeFood1,
      (el) => el.type === "input" && el.props["aria-label"] === "Keluar Bahan Makanan 01",
    );
    expect(qtyOutInput).not.toBeNull();
    (qtyOutInput!.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "5" } });

    const nextPageBtn = findElement(
      treeFood1,
      (el) => el.type === "button" && el.props["aria-label"] === "Halaman berikutnya",
    );
    expect(nextPageBtn).not.toBeNull();
    (nextPageBtn!.props.onClick as () => void)();

    const treeFoodPage2 = renderPart("makanan", foodItems);
    expect(textOf(treeFoodPage2)).toContain("Menampilkan 51-55 dari 55 barang");

    // Pindah ke Minuman tanpa remount: halaman kembali ke 1-50 dan penanda draf bagian lain tampil.
    const treeBev = renderPart("minuman", bevItems);
    const bevText = textOf(treeBev);
    expect(bevText).toContain("Menampilkan 1-50 dari 55 barang");
    expect(bevText).toContain("+1 draf di bagian lain");
  });

  it("mengikat konfirmasi stok minus (pendingNegativeConfirm) ke partScope sehingga tidak terbawa saat berpindah bagian Main Store", () => {
    const foodItems = [
      {
        period_month: "2026-12-01",
        item_code: "1100001",
        item_name: "Beras Premium",
        unit: "Kg",
        stock_awal: 10,
        total_in: 0,
        total_out: 0,
        stock_akhir: 10,
        average_price: 15000,
        stock_value: 150000,
      },
    ];
    const bevItems = [
      {
        period_month: "2026-12-01",
        item_code: "2200001",
        item_name: "Air Mineral 600 Ml",
        unit: "Btl",
        stock_awal: 10,
        total_in: 0,
        total_out: 0,
        stock_akhir: 10,
        average_price: 5000,
        stock_value: 50000,
      },
    ];
    const allItems = [...foodItems, ...bevItems];
    const meta = {
      schemaReady: true,
      monthModes: { "2026-12-01": "web" as const, "2026-11-01": "sheet" as const },
      monthUpdatedAt: {},
      itemVersions: {},
      movementNotes: {},
    };
    const renderPart = (partId: string | undefined, items: typeof foodItems) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "kitchen",
        storeShort: partId ? `Kitchen ${partId}` : "Kitchen",
        tab: "kitchen",
        partId,
        items,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: meta,
        todayIso: "2026-12-04",
        canEdit: true,
      });
    };

    // Isi draf stok minus di bagian Minuman lebih dulu (belum menekan Simpan).
    clickOutCell(renderPart("minuman", bevItems), "Air Mineral 600 Ml");
    const treeBev1 = renderPart("minuman", bevItems);
    const bevOut = findElement(treeBev1, (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml");
    (bevOut?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "20" } });
    const treeBev2 = renderPart("minuman", bevItems);
    const bevLoc = findElement(treeBev2, (el) => el.type === "select" && el.props["aria-label"] === "Lokasi pemakaian Air Mineral 600 Ml");
    (bevLoc?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Pemakaian" } });

    // Pindah ke Makanan, isi draf stok minus, lalu klik Simpan untuk memunculkan konfirmasi stok minus.
    clickOutCell(renderPart("makanan", foodItems), "Beras Premium");
    const treeFood1 = renderPart("makanan", foodItems);
    const foodOut = findElement(treeFood1, (el) => el.type === "input" && el.props["aria-label"] === "Keluar Beras Premium");
    (foodOut?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "15" } });
    const treeFood2 = renderPart("makanan", foodItems);
    const foodLoc = findElement(treeFood2, (el) => el.type === "select" && el.props["aria-label"] === "Lokasi pemakaian Beras Premium");
    (foodLoc?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Pemakaian" } });

    const treeFood3 = renderPart("makanan", foodItems);
    const saveFoodBtn = findElement(treeFood3, (el) => el.type === "button" && textOf(el).includes("Simpan Keluar (1 Barang)"));
    expect(saveFoodBtn).not.toBeNull();
    (saveFoodBtn?.props.onClick as () => void)();

    const treeFoodConfirm = renderPart("makanan", foodItems);
    expect(textOf(treeFoodConfirm)).toContain("Tetap Simpan (Stok Minus)");

    // Di mode non-fullscreen, banner konfirmasi stok minus wajib berada di dalam bilah sticky bottom-0 agar selalu tampak tanpa gulir ke bawah 50 baris.
    const stickyFooter = findElement(
      treeFoodConfirm,
      (el) => el.type === "div" && typeof el.props.className === "string" && el.props.className.includes("sticky bottom-0"),
    );
    expect(stickyFooter).not.toBeNull();
    expect(textOf(stickyFooter)).toContain("Tetap Simpan (Stok Minus)");

    // Pindah ke Minuman tanpa remount: banner konfirmasi dari Makanan tidak boleh terbawa ke Minuman.
    const treeBevSwitched = renderPart("minuman", bevItems);
    expect(textOf(treeBevSwitched)).not.toContain("Tetap Simpan (Stok Minus)");

    // Kembali lagi ke Makanan: konfirmasi lama tidak boleh muncul kembali secara diam-diam.
    const treeFoodReturned = renderPart("makanan", foodItems);
    expect(textOf(treeFoodReturned)).not.toContain("Tetap Simpan (Stok Minus)");

    // Pindah ke Semua (partId=undefined): banner konfirmasi juga tidak boleh terbawa.
    const treeAllSwitched = renderPart(undefined, allItems);
    expect(textOf(treeAllSwitched)).not.toContain("Tetap Simpan (Stok Minus)");

    // Menekan Simpan di Minuman memunculkan konfirmasi khusus untuk Minuman, dan mengganti tanggal membatalkannya.
    const treeBevAgain = renderPart("minuman", bevItems);
    const saveBevBtn = findElement(treeBevAgain, (el) => el.type === "button" && textOf(el).includes("Simpan Keluar (1 Barang)"));
    expect(saveBevBtn).not.toBeNull();
    (saveBevBtn?.props.onClick as () => void)();
    const treeBevConfirm = renderPart("minuman", bevItems);
    expect(textOf(treeBevConfirm)).toContain("Tetap Simpan (Stok Minus)");
    expect(textOf(treeBevConfirm)).toContain("Air Mineral 600 Ml");

    const prevDateBtn = findElement(treeBevConfirm, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal sebelumnya");
    expect(prevDateBtn).not.toBeNull();
    (prevDateBtn?.props.onClick as () => void)();
    const treeBevDateChanged = renderPart("minuman", bevItems);
    expect(textOf(treeBevDateChanged)).not.toContain("Tetap Simpan (Stok Minus)");
  });

  it("kolom pencarian menemukan barang lintas halaman (dari halaman 1 ke halaman 2 atau sebaliknya) termasuk pencarian multi-kata", () => {
    const manyItems = Array.from({ length: 70 }, (_, idx) => ({
      period_month: "2026-12-01",
      item_code: idx === 65 ? "2200004" : `4450${String(idx + 1).padStart(3, "0")}`,
      item_name: idx === 65 ? "Air Mineral 19 Ltr" : idx === 2 ? "Paku 12 Cm" : `Barang Uji ${idx + 1}`,
      unit: "Pcs",
      stock_awal: 5,
      total_in: 0,
      total_out: 0,
      stock_akhir: 5,
      average_price: null,
      stock_value: 0,
      row_no: idx + 1,
    }));
    const meta = {
      schemaReady: true,
      monthModes: { "2026-12-01": "web" as const },
      monthUpdatedAt: {},
      itemVersions: {},
      movementNotes: {},
    };
    const render = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "eng",
        storeShort: "Engineering",
        tab: "eng",
        items: manyItems,
        movements: [],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: meta,
        todayIso: "2026-12-08",
        canEdit: true,
      });
    };

    // Di halaman 1, barang urutan ke-66 (halaman 2) belum terlihat sebelum dicari.
    const page1 = render();
    expect(textOf(page1)).not.toContain("Air Mineral 19 Ltr");

    // Cari dari halaman 1 memakai multi-kata "air 19": barang di halaman 2 langsung muncul.
    const searchInput1 = findElement(page1, (el) => el.type === "input" && el.props["aria-label"] === "Cari nama atau kode barang");
    expect(searchInput1).not.toBeNull();
    (searchInput1?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "air 19" } });
    const foundFromPage1 = render();
    expect(textOf(foundFromPage1)).toContain("Air Mineral 19 Ltr");

    // Hapus pencarian, pindah ke halaman 2, lalu cari barang di halaman 1 ("paku 12"): kembali muncul di halaman 1.
    const clearBtn = findElement(foundFromPage1, (el) => el.type === "button" && el.props["aria-label"] === "Hapus pencarian");
    (clearBtn?.props.onClick as () => void)();
    const cleared = render();
    const page2Btn = findElement(cleared, (el) => el.type === "button" && textOf(el).trim() === "2");
    expect(page2Btn).not.toBeNull();
    (page2Btn?.props.onClick as () => void)();
    const page2 = render();
    expect(textOf(page2)).toContain("Air Mineral 19 Ltr");
    expect(textOf(page2)).not.toContain("Paku 12 Cm");

    const searchInput2 = findElement(page2, (el) => el.type === "input" && el.props["aria-label"] === "Cari nama atau kode barang");
    (searchInput2?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "paku 12" } });
    const foundFromPage2 = render();
    expect(textOf(foundFromPage2)).toContain("Paku 12 Cm");
  });

  it("menampilkan angka stok 3 desimal secara utuh (mis. 0,445 dan 4,175) tanpa dibulatkan ke 2 desimal", () => {
    const decimalItems = [
      {
        period_month: "2026-12-01",
        item_code: "1107053",
        item_name: "Cokelat Rice / Meises @1kg",
        unit: "Kg",
        stock_awal: 0.445,
        total_in: 0,
        total_out: 0,
        stock_akhir: 0.445,
        average_price: null,
        stock_value: 0,
        row_no: 1,
      },
      {
        period_month: "2026-12-01",
        item_code: "1101013",
        item_name: "Udang Berut (Windu)",
        unit: "Kg",
        stock_awal: 4.175,
        total_in: 0,
        total_out: 0,
        stock_akhir: 4.175,
        average_price: null,
        stock_value: 0,
        row_no: 2,
      },
    ];
    const html = textOf(
      HkDailyInput({
        store: "sg_food",
        storeShort: "SG Food",
        tab: "sg_food",
        items: decimalItems,
        movements: [],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: true,
      }),
    );
    expect(html).toContain("0,445");
    expect(html).toContain("4,175");
    expect(html).not.toContain("0,45");
    expect(html).not.toContain("4,18");
  });

  it("menampilkan 1 tabel harian tunggal tanpa 4 sub-tab dan tanpa Sisa Skrg, serta membuka popup saat klik Outgoing, In Transfer, dan IN (khusus Main Store)", () => {
    vi.clearAllMocks();
    const renderAll = (canEdit = true) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "main",
        storeShort: "Main Store",
        tab: "main",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "vhp-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: 10,
            qty_out: null,
            location: null,
            movement_kind: "in_vhp",
            vhp_doc_no: "I261208001",
            vhp_delivery_note: "SJ-08",
            vhp_supplier: "SUPPLIER AIR",
          },
          {
            id: "man-exact",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: 10,
            qty_out: null,
            location: null,
            movement_kind: "in_manual",
          },
          {
            id: "man-sim",
            period_month: "2026-12-01",
            movement_date: "2026-12-07",
            item_code: "2200003",
            day: 7,
            qty_in: 8,
            qty_out: null,
            location: null,
            movement_kind: "in_manual",
          },
        ],
        transfers: [
          {
            id: "tr-out-1",
            period_month: "2026-12-01",
            transfer_date: "2026-12-08",
            from_store: "main",
            to_store: "kitchen",
            item_code: "2200003",
            item_name: "Air Mineral 600 Ml",
            unit: "Carton",
            content: null,
            qty: 2,
            unit_price: 1354,
            doc_no: "BON-01",
            note: "Untuk dapur",
            status: "posted",
            source: "web_manual",
            version: 1,
            created_by_username: "devita",
            created_at: "2026-12-08T02:00:00Z",
            updated_at: "2026-12-08T02:00:00Z",
          },
          {
            id: "tr-in-1",
            period_month: "2026-12-01",
            transfer_date: "2026-12-08",
            from_store: "hk",
            to_store: "main",
            item_code: "2200003",
            item_name: "Air Mineral 600 Ml",
            unit: "Carton",
            content: null,
            qty: 5,
            unit_price: 1354,
            doc_no: "BON-02",
            note: "Retur HK",
            status: "posted",
            source: "web_manual",
            version: 1,
            created_by_username: "trian",
            created_at: "2026-12-08T01:00:00Z",
            updated_at: "2026-12-08T01:00:00Z",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit,
      });
    };

    // 1. Tabel tunggal: tanpa 4 sub-tab dan tanpa Sisa Skrg; kolom Stok 30 Nov | IN | In Transfer | OUT | Outgoing | Stok Akhir
    const tTable = renderAll(true);
    const tableText = textOf(tTable);
    expect(tableText).not.toContain("Kirim Transfer (Outgoing)");
    expect(tableText).not.toContain("Terima Transfer (Ingoing)");
    expect(tableText).not.toContain("Sisa Skrg");
    expect(tableText).toContain("In Transfer");
    expect(tableText).toContain("Outgoing");
    expect(tableText).toContain("Stok Akhir");
    expect(tableText).not.toContain("Simpan Keluar");
    expect(tableText).not.toContain("—");

    // 2. Klik sel Outgoing pada baris Air Mineral 600 Ml -> muncul popup Ke Departemen + Qty + Simpan (tanpa Minuman LH)
    const outCellBtn = findElement(
      tTable,
      (el) => el.type === "button" && el.props["aria-label"] === "Outgoing Air Mineral 600 Ml",
    );
    expect(outCellBtn).not.toBeNull();
    expect(textOf(outCellBtn)).toBe("2");
    (outCellBtn!.props.onClick as () => void)();
    const tOutgoingPopup = renderAll(true);
    const outgoingText = textOf(tOutgoingPopup);
    expect(outgoingText).toContain("Outgoing dari Main Store");
    expect(outgoingText).toContain("Ke Departemen");
    expect(outgoingText).toContain("Kitchen");
    expect(outgoingText).not.toContain("Minuman (LH)");
    expect(outgoingText).toContain("Ubah");
    expect(outgoingText).toContain("Batalkan");

    // 3. Klik sel In Transfer -> muncul popup transfer masuk otomatis dari HK
    const inTrCellBtn = findElement(
      tOutgoingPopup,
      (el) => el.type === "button" && el.props["aria-label"] === "In Transfer Air Mineral 600 Ml",
    );
    expect(inTrCellBtn).not.toBeNull();
    expect(textOf(inTrCellBtn)).toBe("5");
    (inTrCellBtn!.props.onClick as () => void)();
    const tInTrPopup = renderAll(true);
    const inTrText = textOf(tInTrPopup);
    expect(inTrText).toContain("Transfer masuk ke Main Store");
    expect(inTrText).toContain("Dari HK Housekeeping");
    expect(inTrText).toContain("Retur HK");

    // 4. Klik sel IN (khusus Main Store) -> muncul popup Receiving VHP + Masuk Manual + anti-dobel & tombol Cocokkan
    const inCellBtn = findElement(
      tInTrPopup,
      (el) => el.type === "button" && el.props["aria-label"] === "Masuk IN Air Mineral 600 Ml",
    );
    expect(inCellBtn).not.toBeNull();
    (inCellBtn!.props.onClick as () => void)();
    const tInPopup = renderAll(true);
    const inText = textOf(tInPopup);
    expect(inText).toContain("Otomatis dari Receiving VHP");
    expect(inText).toContain("SUPPLIER AIR");
    expect(inText).toContain("I261208001");
    expect(inText).toContain("Tambah Masuk Manual");
    expect(inText).toContain("Sama persis dengan Receiving VHP");
    expect(inText).toContain("Ada kiriman VHP untuk barang ini");

    const reconcileBtn = findElement(
      tInPopup,
      (el) => el.type === "button" && textOf(el).trim() === "Cocokkan (Pakai Data VHP)",
    );
    expect(reconcileBtn).not.toBeNull();
    (reconcileBtn!.props.onClick as () => void)();
    expect(hkActions.reconcileManualInWithVhp).toHaveBeenCalledWith({
      store: "main",
      manualMovementId: "man-exact",
      vhpMovementId: "vhp-1",
      changeNote: "Cocokkan masuk manual dengan data Receiving VHP",
    });
  });

  it("tidak menghitung ganda baris masuk manual yang sudah direkonsiliasi pada sel IN (Main Store) dan mengunci edit/hapus di modal Riwayat", () => {
    vi.clearAllMocks();
    const renderReconciled = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "main",
        storeShort: "Main Store",
        tab: "main",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "vhp-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: 10,
            qty_out: null,
            location: null,
            movement_kind: "in_vhp",
          },
          {
            id: "man-rec",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: 10,
            qty_out: null,
            location: null,
            movement_kind: "in_manual",
            reconciled_by_movement_id: "vhp-1",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: true,
      });
    };

    const t1 = renderReconciled();
    // Sel IN harian hanya menunjukkan 10 (bukan 20)
    const inCellBtn = findElement(
      t1,
      (el) => el.type === "button" && el.props["aria-label"] === "Masuk IN Air Mineral 600 Ml",
    );
    expect(inCellBtn).not.toBeNull();
    expect(textOf(inCellBtn).trim()).toBe("10");

    // Buka modal Riwayat: baris man-rec harus terkunci ("Terkunci (Cocok VHP)") tanpa tombol Edit/Hapus
    const histBtn = findElement(t1, (el) => el.type === "button" && textOf(el).includes("Riwayat ("));
    expect(histBtn).not.toBeNull();
    (histBtn!.props.onClick as () => void)();
    const tHist = renderReconciled();
    const histText = textOf(tHist);
    expect(histText).toContain("Otomatis VHP");
    expect(histText).toContain("Terkunci (Cocok VHP)");
    expect(findElement(tHist, (el) => el.type === "button" && textOf(el).trim() === "Edit")).toBeNull();
    expect(findElement(tHist, (el) => el.type === "button" && textOf(el).trim() === "Hapus")).toBeNull();
  });

  it("membuka pencarian Master Barang VHP langsung di formulir Tambah Barang dan mengunci simpan sebelum barang VHP dipilih", () => {
    const renderView = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-09",
        canEdit: true,
      });
    };

    const t0 = renderView();
    const addBtn = findElement(t0, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"));
    expect(addBtn).not.toBeNull();
    (addBtn!.props.onClick as () => void)();

    const tModal = renderView();
    const modalText = textOf(tModal);
    expect(modalText).toContain("Wajib Pilih dari Master Barang VHP");
    expect(modalText).not.toContain("Anda tetap bisa mengetik manual");
    const submitBtn = findElement(
      tModal,
      (el) => el.type === "button" && el.props.type === "submit" && textOf(el).includes("Simpan Barang Baru"),
    );
    expect(submitBtn).not.toBeNull();
    expect(submitBtn!.props.disabled).toBe(true);
  });

  it("menjumlahkan OUT kasir + OUT manual tersimpan di tombol sel OUT, tanpa duplikasi badge Tercatat, dan tombol Cocokkan di modal Riwayat khusus editor", async () => {
    vi.clearAllMocks();
    const renderWithVhpOut = (canEdit = false) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "sg_food",
        storeShort: "SG Food",
        tab: "sg_food",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "vhp-out-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: null,
            qty_out: 3,
            location: "POS Sunset Grill",
            movement_kind: "out_vhp",
          },
          {
            id: "man-out-exact",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: null,
            qty_out: 3,
            location: "Pemakaian",
            movement_kind: "out_sales",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit,
      });
    };

    const t1 = renderWithVhpOut(false);
    const t1Text = textOf(t1);
    // Sel OUT = tombol seperti IN: kasir 3 + OUT manual tersimpan 3 = 6, tanpa label hijau "Kasir: x", tanpa duplikasi badge Tercatat, dan tanpa isian ketik di sel.
    const outBtn = findElement(
      t1,
      (el) => el.type === "button" && el.props["aria-label"] === "OUT Air Mineral 600 Ml",
    );
    expect(outBtn).not.toBeNull();
    expect(textOf(outBtn).trim()).toBe("6");
    expect(String(outBtn!.props.className)).toContain("bg-rose-50");
    expect(findElement(t1, (el) => el.props["data-out-kasir"] !== undefined)).toBeNull();
    expect(t1Text).not.toContain("Kasir: 3");
    expect(findElement(t1, (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml")).toBeNull();
    const emptyOutBtn = findElement(
      t1,
      (el) => el.type === "button" && el.props["aria-label"] === "OUT Amplop Kosong",
    );
    expect(textOf(emptyOutBtn).trim()).toBe("0");
    expect(String(emptyOutBtn!.props.className)).toContain("bg-white");
    expect(t1Text).not.toContain("Kasir VHP: -3");
    expect(t1Text).not.toContain("Tercatat 08/12/2026");
    expect(t1Text).toContain("Ada 1 catatan Keluar Manual yang mirip dengan OUT Kasir VHP");
    expect(t1Text).not.toContain("Semua (2)");

    // Popup OUT memisahkan baris kasir VHP (baca-saja, dengan lokasinya) dan OUT manual tersimpan
    clickOutCell(t1, "Air Mineral 600 Ml");
    const tPopup = renderWithVhpOut(false);
    const popup = findElement(
      tPopup,
      (el) => el.props.role === "dialog" && el.props["aria-label"] === "OUT Air Mineral 600 Ml",
    );
    expect(popup).not.toBeNull();
    const popupText = textOf(popup);
    expect(popupText).toContain("Dari kasir VHP");
    expect(popupText).toContain("Otomatis dari resep kasir, tidak bisa diubah di sini");
    const kasirRow = findElement(popup, (el) => el.props["data-out-kasir-row"] === "2200003");
    expect(textOf(kasirRow)).toContain("POS Sunset Grill");
    expect(textOf(kasirRow)).toContain("-3 Carton");
    expect(popupText).toContain("OUT manual tersimpan");
    expect(popupText).toContain("Pemakaian");
    // SG Food termasuk departemen dengan OUT manual terkunci (otomatis dari kasir VHP), sehingga form Tambah OUT manual tidak tampil
    expect(popupText).toContain("OUT manual dikunci untuk departemen ini");
    expect(popupText).not.toContain("Tambah OUT manual");

    // Bila hanya ada out_vhp tanpa OUT manual, badge Tercatat tidak ikut tampil menggandakan Kasir VHP
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const vhpOnlyTree = HkDailyInput({
      store: "sg_food",
      storeShort: "SG Food",
      tab: "sg_food",
      items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
      movements: [
        {
          id: "vhp-out-only",
          period_month: "2026-12-01",
          movement_date: "2026-12-08",
          item_code: "2200003",
          day: 8,
          qty_in: null,
          qty_out: 3,
          location: "POS Sunset Grill",
          movement_kind: "out_vhp",
        },
      ],
      months: ["2026-12-01"],
      activeMonth: "2026-12-01",
      webMeta: {
        schemaReady: true,
        monthModes: { "2026-12-01": "web" },
        monthUpdatedAt: {},
        itemVersions: {},
        movementNotes: {},
      },
      todayIso: "2026-12-08",
      canEdit: false,
    });
    const vhpOnlyText = textOf(vhpOnlyTree);
    expect(vhpOnlyText).not.toContain("Kasir VHP: -3");
    expect(vhpOnlyText).not.toContain("Tercatat 08/12/2026");
    // OUT Kasir sudah termasuk di stock_akhir (21): Stok Akhir tidak dikurangi lagi
    const vhpOnlyRow = findElement(
      vhpOnlyTree,
      (el) =>
        el.type === "tr" &&
        findElement(el.props.children as ReactNode, (c) => c.props["aria-label"] === "OUT Air Mineral 600 Ml") !== null,
    );
    expect(vhpOnlyRow).not.toBeNull();
    const rowCells = (vhpOnlyRow!.props.children as ReactElement<Record<string, unknown>>[]).filter(isValidElement);
    // sg_food tanpa kolom IN: [0]No [1]Code [2]Nama [3]Unit [4]StokAwal [5]InTransfer [6]OUT [7]Outgoing [8]StokAkhir [9]Catatan
    expect(textOf(rowCells[6]).trim()).toBe("3");
    expect(textOf(rowCells[8]).trim()).toBe("21");

    // Non-editor (canEdit=false): di modal Riwayat tombol Cocokkan (Pakai Data VHP) tidak boleh tampil
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const tNonEd = renderWithVhpOut(false);
    const openHistNonEd = findElement(
      tNonEd,
      (el) => el.type === "button" && textOf(el).trim() === "Cek di Riwayat",
    );
    expect(openHistNonEd).not.toBeNull();
    (openHistNonEd!.props.onClick as () => void)();
    const tHistNonEd = renderWithVhpOut(false);
    expect(textOf(tHistNonEd)).toContain("Sama persis dengan OUT Kasir VHP");
    expect(
      findElement(tHistNonEd, (el) => el.type === "button" && textOf(el).trim() === "Cocokkan (Pakai Data VHP)"),
    ).toBeNull();

    // Editor (canEdit=true): di modal Riwayat tombol Cocokkan (Pakai Data VHP) tampil dan memanggil server action
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const t1Again = renderWithVhpOut(true);

    // Klik Cek di Riwayat -> buka modal Riwayat dan klik Cocokkan (Pakai Data VHP)
    const openHistFromBanner = findElement(
      t1Again,
      (el) => el.type === "button" && textOf(el).trim() === "Cek di Riwayat",
    );
    expect(openHistFromBanner).not.toBeNull();
    (openHistFromBanner!.props.onClick as () => void)();

    const tHist = renderWithVhpOut(true);
    const histText = textOf(tHist);
    expect(histText).toContain("Otomatis Kasir VHP");
    expect(histText).toContain("Sama persis dengan OUT Kasir VHP");

    const reconcileOutBtn = findElement(
      tHist,
      (el) => el.type === "button" && textOf(el).trim() === "Cocokkan (Pakai Data VHP)",
    );
    expect(reconcileOutBtn).not.toBeNull();
    (reconcileOutBtn!.props.onClick as () => void)();

    expect(vhpInvActions.reconcileManualOutWithVhpAction).toHaveBeenCalledWith({
      store: "sg_food",
      manualMovementId: "man-out-exact",
      vhpMovementId: "vhp-out-1",
      changeNote: "Cocokkan keluar manual dengan data OUT Kasir VHP",
    });

    // Jika server action gagal/reject (gangguan jaringan), tetap tertangkap bersih & tampil pesan galat
    vhpInvActions.reconcileManualOutWithVhpAction.mockRejectedValueOnce(new Error("Jaringan terputus"));
    (reconcileOutBtn!.props.onClick as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const tAfterErr = renderWithVhpOut(true);
    expect(textOf(tAfterErr)).toContain("Gagal mencocokkan catatan keluar manual dengan OUT Kasir VHP");
  });

  it("tombol sel OUT menjumlahkan kasir + draf OUT manual, dan OUT manual di popup memperbarui draf serta total sel", () => {
    const renderWithKasir = (kasirQty: number) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "kitchen",
        storeShort: "Kitchen",
        tab: "kitchen",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "vhp-out-k",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: null,
            qty_out: kasirQty,
            location: "POS Sunset Grill",
            movement_kind: "out_vhp",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: true,
      });
    };
    const outButtons = (tree: ReactNode) => {
      const list: ReactElement<Record<string, unknown>>[] = [];
      findElement(tree, (el) => {
        if (el.type === "button" && el.props["aria-label"] === "OUT Air Mineral 600 Ml") list.push(el);
        return false;
      });
      return list;
    };

    // Kasir 4 -> sel OUT menampilkan 4 (desktop & ponsel), tanpa label "Kasir: 4"
    const t4 = renderWithKasir(4);
    const btns4 = outButtons(t4);
    expect(btns4).toHaveLength(2);
    expect(textOf(btns4[0]).trim()).toBe("4");
    expect(textOf(btns4[1])).toContain("4");
    expect(textOf(t4)).not.toContain("Kasir: 4");

    // Kasir 3 + draf OUT manual 2 lewat popup -> 5
    stateRuntime.slots = [];
    const t3 = renderWithKasir(3);
    expect(textOf(outButtons(t3)[0]).trim()).toBe("3");
    clickOutCell(t3, "Air Mineral 600 Ml");
    const tOpen = renderWithKasir(3);
    const popup = findElement(
      tOpen,
      (el) => el.props.role === "dialog" && el.props["aria-label"] === "OUT Air Mineral 600 Ml",
    );
    expect(popup).not.toBeNull();
    expect(textOf(popup)).toContain("OUT Air Mineral 600 Ml");
    expect(textOf(findElement(popup, (el) => el.props["data-out-kasir-row"] === "2200003"))).toContain("POS Sunset Grill");
    const qtyInput = findElement(
      popup,
      (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml",
    );
    expect(qtyInput).not.toBeNull();
    expect(qtyInput!.props.value).toBe("");
    (qtyInput!.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "2" } });

    const tDraft = renderWithKasir(3);
    expect(textOf(outButtons(tDraft)[0]).trim()).toBe("5");
    const popupDraft = findElement(tDraft, (el) => el.props.role === "dialog");
    expect(
      findElement(popupDraft, (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml")!.props.value,
    ).toBe("2");
    expect(textOf(findElement(popupDraft, (el) => el.props["data-out-popup-total"] === "2200003"))).toContain("5");
    // Lokasi belum dipilih: tetap divalidasi oleh Simpan Keluar seperti sebelumnya
    expect(textOf(popupDraft)).toContain("(wajib pilih)");
    expect(textOf(tDraft)).toContain("1 keluar belum pilih lokasi");
    expect(textOf(tDraft)).toContain("Simpan Keluar (1 Barang)");
    // Stok Akhir hanya dikurangi draf (21 - 2), OUT kasir tidak dihitung dua kali
    const row = findElement(
      tDraft,
      (el) =>
        el.type === "tr" &&
        findElement(el.props.children as ReactNode, (c) => c.props["aria-label"] === "OUT Air Mineral 600 Ml") !== null,
    );
    const cells = (row!.props.children as ReactElement<Record<string, unknown>>[]).filter(isValidElement);
    expect(textOf(cells[8]).trim()).toBe("19");

    const locSelect = findElement(
      popupDraft,
      (el) => el.type === "select" && el.props["aria-label"] === "Lokasi pemakaian Air Mineral 600 Ml",
    );
    expect(locSelect).not.toBeNull();
    (locSelect!.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Pemakaian" } });
    const tLoc = renderWithKasir(3);
    expect(textOf(tLoc)).not.toContain("belum pilih lokasi");

    // Tombol Tutup menutup popup OUT
    const closeBtn = findElement(
      findElement(tLoc, (el) => el.props.role === "dialog"),
      (el) => el.type === "button" && textOf(el).trim() === "Tutup",
    );
    (closeBtn!.props.onClick as () => void)();
    expect(findElement(renderWithKasir(3), (el) => el.props.role === "dialog")).toBeNull();
  });

  it("menampilkan badge baca-saja VHP pada transfer vhp_sync, menyembunyikan Ubah/Batalkan, dan menyediakan tombol Cocokkan anti-dobel untuk transfer manual", () => {
    vi.clearAllMocks();
    const renderTransfers = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "main",
        storeShort: "Main Store",
        tab: "main",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        transfers: [
          {
            id: "tr-vhp-1",
            period_month: "2026-12-01",
            transfer_date: "2026-12-08",
            from_store: "main",
            to_store: "sg_food",
            item_code: "2200003",
            item_name: "Air Mineral 600 Ml",
            unit: "Carton",
            content: null,
            qty: 5,
            unit_price: 1354,
            doc_no: "T261208001",
            note: "Transfer VHP | Dok: T261208001",
            status: "posted",
            source: "vhp_sync",
            reconciled_by_transfer_id: null,
            version: 1,
            created_by_username: "system:vhp-transfer",
            created_at: "2026-12-08T02:00:00Z",
            updated_at: "2026-12-08T02:00:00Z",
          },
          {
            id: "tr-man-dup",
            period_month: "2026-12-01",
            transfer_date: "2026-12-08",
            from_store: "main",
            to_store: "sg_food",
            item_code: "2200003",
            item_name: "Air Mineral 600 Ml",
            unit: "Carton",
            content: null,
            qty: 5,
            unit_price: 1354,
            doc_no: "BON-99",
            note: "Input manual sebelum sinkron",
            status: "posted",
            source: "web_manual",
            reconciled_by_transfer_id: null,
            version: 1,
            created_by_username: "trian",
            created_at: "2026-12-08T01:00:00Z",
            updated_at: "2026-12-08T01:00:00Z",
          },
          {
            id: "tr-man-done",
            period_month: "2026-12-01",
            transfer_date: "2026-12-08",
            from_store: "main",
            to_store: "hk",
            item_code: "2200003",
            item_name: "Air Mineral 600 Ml",
            unit: "Carton",
            content: null,
            qty: 4,
            unit_price: 1354,
            doc_no: "BON-98",
            note: "Sudah cocok",
            status: "posted",
            source: "web_manual",
            reconciled_by_transfer_id: "tr-vhp-other",
            version: 2,
            created_by_username: "trian",
            created_at: "2026-12-08T00:30:00Z",
            updated_at: "2026-12-08T03:00:00Z",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: true,
      });
    };

    const t1 = renderTransfers();
    // Total Outgoing harian: tr-vhp-1 (5) + tr-man-dup (5) = 10; tr-man-done (4, sudah direkonsiliasi) tidak dihitung ganda
    const outCell = findElement(
      t1,
      (el) => el.type === "button" && el.props["aria-label"] === "Outgoing Air Mineral 600 Ml",
    );
    expect(outCell).not.toBeNull();
    expect(textOf(outCell).trim()).toBe("10");

    // Buka popup Outgoing
    (outCell!.props.onClick as () => void)();
    const tPopup = renderTransfers();
    const popupText = textOf(tPopup);
    expect(popupText).toContain("Ke SG Food · 5 Carton VHP");
    expect(popupText).toContain("T261208001");
    expect(popupText).toContain("Sama persis dengan Transfer VHP");
    expect(popupText).toContain("Sudah dicocokkan (Pakai Data VHP)");
    expect(popupText).not.toContain("—");

    // Klik tombol Cocokkan (Pakai Data VHP) pada tr-man-dup -> memanggil reconcileManualTransferWithVhpAction
    const recBtn = findElement(
      tPopup,
      (el) => el.type === "button" && textOf(el).trim() === "Cocokkan (Pakai Data VHP)",
    );
    expect(recBtn).not.toBeNull();
    (recBtn!.props.onClick as () => void)();
    expect(vhpInvActions.reconcileManualTransferWithVhpAction).toHaveBeenCalledWith({
      manualTransferId: "tr-man-dup",
      vhpTransferId: "tr-vhp-1",
      changeNote: "Cocokkan transfer manual dengan transfer otomatis VHP",
    });

    // Untuk baris yang hanya punya vhp_sync, tombol Ubah dan Batalkan harus hilang bersih
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const renderVhpOnly = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "main",
        storeShort: "Main Store",
        tab: "main",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        transfers: [
          {
            id: "tr-vhp-only",
            period_month: "2026-12-01",
            transfer_date: "2026-12-08",
            from_store: "main",
            to_store: "sg_food",
            item_code: "2200003",
            item_name: "Air Mineral 600 Ml",
            unit: "Carton",
            content: null,
            qty: 5,
            unit_price: 1354,
            doc_no: "T261208001",
            note: "Transfer VHP",
            status: "posted",
            source: "vhp_sync",
            reconciled_by_transfer_id: null,
            version: 1,
            created_by_username: "system:vhp-transfer",
            created_at: "2026-12-08T02:00:00Z",
            updated_at: "2026-12-08T02:00:00Z",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: true,
      });
    };
    const tVhpOnly0 = renderVhpOnly();
    const outCellOnly = findElement(
      tVhpOnly0,
      (el) => el.type === "button" && el.props["aria-label"] === "Outgoing Air Mineral 600 Ml",
    );
    (outCellOnly!.props.onClick as () => void)();
    const tVhpOnlyPopup = renderVhpOnly();
    expect(findElement(tVhpOnlyPopup, (el) => el.type === "button" && textOf(el).trim() === "Ubah")).toBeNull();
    expect(findElement(tVhpOnlyPopup, (el) => el.type === "button" && textOf(el).trim() === "Batalkan")).toBeNull();
  });

  it("mode readOnly (GM): membuka tabel harian penuh seperti Demon, namun menonaktifkan seluruh sel input, mutasi, dan mencegah spinner otomatis", () => {
    vi.clearAllMocks();
    const renderReadOnly = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "hk",
        storeShort: "HK",
        tab: "hk",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "vhp-in-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: 10,
            qty_out: null,
            location: null,
            movement_kind: "in_vhp",
          },
          {
            id: "man-in-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: 10,
            qty_out: null,
            location: null,
            movement_kind: "in_manual",
          },
          {
            id: "vhp-out-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: null,
            qty_out: 3,
            location: "POS",
            movement_kind: "out_vhp",
          },
          {
            id: "man-out-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: null,
            qty_out: 3,
            location: "Room",
            movement_kind: "out_usage",
          },
        ],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          movementNotes: {},
        },
        auditLogs: { schemaReady: true, logs: [], totalCount: 7 },
        todayIso: "2026-12-08",
        canEdit: false,
        readOnly: true,
      });
    };

    const tree = renderReadOnly();
    const html = textOf(tree);
    expect(html).toContain("Lembar Harian Stok HK (Desember 2026)");
    expect(html).toContain("Article No");
    expect(html).toContain("Nama Barang");
    expect(html).toContain("Stok 30 Nov");
    expect(html).toContain("In Transfer");
    expect(html).toContain("OUT");
    expect(html).toContain("Outgoing");
    expect(html).toContain("Stok Akhir");
    expect(html).toContain("Catatan");
    expect(html).toContain("Riwayat (4)");
    expect(html).toContain("Log Permanen (7)");
    expect(html).toContain("Layar Penuh");
    expect(html).not.toContain("Bisa diisi untuk tanggal");
    expect(html).not.toContain("Pengisian hanya untuk");
    expect(html).not.toContain("Tambah Barang");
    expect(html).not.toContain("Simpan Keluar");
    expect(html).not.toContain("Tarik Final");
    expect(
      findElement(tree, (el) => el.type === "button" && el.props["aria-label"] === "Edit barang Air Mineral 600 Ml"),
    ).toBeNull();

    // Kolom IN tidak ada di HK (hanya Main Store)
    expect(findElement(tree, (el) => el.type === "button" && el.props["aria-label"] === "Masuk IN Air Mineral 600 Ml")).toBeNull();

    // Sel bernilai 0 tetap nonaktif pada mode baca-saja (In Transfer & Outgoing = 0)
    for (const label of [
      "In Transfer Air Mineral 600 Ml",
      "Outgoing Air Mineral 600 Ml",
    ]) {
      const btn = findElement(tree, (el) => el.type === "button" && el.props["aria-label"] === label);
      expect(btn, label).not.toBeNull();
      expect(btn!.props.disabled, label).toBe(true);
    }

    // Sel yang punya transaksi (OUT = 6) dapat diklik GM untuk melihat rincian mode lihat saja tanpa form input/simpan/ubah/hapus
    const outBtn = findElement(tree, (el) => el.type === "button" && el.props["aria-label"] === "OUT Air Mineral 600 Ml");
    expect(outBtn).not.toBeNull();
    expect(outBtn!.props.disabled).toBe(false);
    (outBtn!.props.onClick as () => void)();
    const roPopupTree = renderReadOnly();
    const roDialog = findElement(roPopupTree, (el) => el.props.role === "dialog" && el.props["aria-label"] === "OUT Air Mineral 600 Ml");
    expect(roDialog).not.toBeNull();
    expect(textOf(roDialog)).toContain("Mode lihat saja");
    expect(textOf(roDialog)).toContain("POS");
    expect(textOf(roDialog)).toContain("Room");
    expect(findElement(roDialog, (el) => el.type === "form")).toBeNull();
    expect(findElement(roDialog, (el) => el.type === "input")).toBeNull();
    expect(textOf(roDialog)).not.toContain("Tambah OUT manual");
    expect(textOf(roDialog)).not.toContain("Terapkan ke Draf");
    // Tutup popup OUT sebelum membuka Riwayat
    const closePopupBtn = findElement(roDialog, (el) => el.type === "button" && el.props["aria-label"] === "Tutup popup");
    (closePopupBtn!.props.onClick as () => void)();

    // Input catatan nonaktif
    const noteInput = findElement(
      tree,
      (el) => el.type === "input" && el.props["aria-label"] === "Catatan Air Mineral 600 Ml",
    );
    expect(noteInput).not.toBeNull();
    expect(noteInput!.props.disabled).toBe(true);

    // Modal Riwayat tetap bisa dibuka dalam mode baca-saja, tanpa tombol Edit/Hapus/Cocokkan
    const histBtn = findElement(tree, (el) => el.type === "button" && textOf(el).includes("Riwayat (4)"));
    expect(histBtn).not.toBeNull();
    (histBtn!.props.onClick as () => void)();
    const histTree = renderReadOnly();
    expect(textOf(histTree)).toContain("Riwayat Catatan Harian (HK)");
    expect(findElement(histTree, (el) => el.type === "button" && textOf(el).trim() === "Edit")).toBeNull();
    expect(findElement(histTree, (el) => el.type === "button" && textOf(el).trim() === "Hapus")).toBeNull();
    expect(
      findElement(histTree, (el) => el.type === "button" && textOf(el).trim() === "Cocokkan (Pakai Data VHP)"),
    ).toBeNull();

    // Saat readOnly=true pada bulan arsip (Desember belum dibuka), tidak boleh terjebak spinner otomatis
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const archiveReadOnly = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
        canEdit: false,
        readOnly: true,
      }),
    );
    expect(archiveReadOnly).not.toContain("Menyiapkan bulan Desember 2026 otomatis");
    expect(archiveReadOnly).toContain("November 2026 adalah arsip Google Sheet");

    // Saat readOnly=true pada gudang kosong, tidak menampilkan tombol Buka <bulan>
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const emptyReadOnly = textOf(
      HkDailyInput({
        store: "eng",
        storeShort: "Engineering",
        items: [],
        movements: [],
        months: [],
        activeMonth: null,
        webMeta: {
          schemaReady: true,
          monthModes: {},
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-03",
        canEdit: false,
        readOnly: true,
      }),
    );
    expect(emptyReadOnly).not.toContain("Buka Desember 2026");

    // HkSection dengan enableWebInput=true dan readOnly=true (GM) langsung membuka tab Ringkasan secara default (bukan Input Harian terkunci)
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const renderRoSection = () => {
      stateRuntime.cursor = 0;
      return HkSection({
        store: "hk",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        usage: [],
        syncedAt: null,
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        enableWebInput: true,
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: false,
        readOnly: true,
      });
    };
    const sectionTree = renderRoSection();
    const summaryTabBtn = findElement(
      sectionTree,
      (el) => el.type === "button" && textOf(el).trim() === "Ringkasan",
    );
    expect(summaryTabBtn).not.toBeNull();
    expect(summaryTabBtn!.props["aria-pressed"]).toBe(true);
    const inputTabBtn = findElement(
      sectionTree,
      (el) => el.type === "button" && textOf(el).trim() === "Input Harian",
    );
    expect(inputTabBtn).not.toBeNull();
    expect(inputTabBtn!.props["aria-pressed"]).toBe(false);
    // Saat GM mengklik Input Harian, tetap meneruskan readOnly=true ke HkDailyInput
    (inputTabBtn!.props.onClick as () => void)();
    const afterInputClick = renderRoSection();
    const hkDailyEl = findElement(afterInputClick, (el) => el.type === HkDailyInput);
    expect(hkDailyEl).not.toBeNull();
    expect(hkDailyEl!.props.readOnly).toBe(true);

    // HkSection Engineering dengan initialView="jobs" langsung membuka tab Pekerjaan
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const engJobsTree = HkSection({
      store: "eng",
      items: [],
      movements: [],
      usage: [],
      syncedAt: null,
      months: ["2026-12-01"],
      activeMonth: "2026-12-01",
      enableWebInput: true,
      webMeta: {
        schemaReady: true,
        monthModes: { "2026-12-01": "web" },
        monthUpdatedAt: {},
        itemVersions: {},
        movementNotes: {},
      },
      todayIso: "2026-12-08",
      canEdit: true,
      readOnly: false,
      initialView: "jobs",
      engineering: { state: "ready", jobs: [], today: "2026-12-08", canCreateWo: true, canEngineer: true },
    });
    const jobsBtn = findElement(engJobsTree, (el) => el.type === "button" && textOf(el).trim() === "Pekerjaan");
    expect(jobsBtn).not.toBeNull();
    expect(jobsBtn!.props["aria-pressed"]).toBe(true);
  });

  it("popup IN (Main Store) menyembunyikan tombol Cocokkan (Pakai Data VHP) untuk akun non-editor (canEdit=false)", () => {
    const renderNonEditorIn = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "main",
        storeShort: "Main Store",
        tab: "main",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "vhp-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: 10,
            qty_out: null,
            location: null,
            movement_kind: "in_vhp",
          },
          {
            id: "man-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: 10,
            qty_out: null,
            location: null,
            movement_kind: "in_manual",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: false,
        readOnly: false,
      });
    };

    const t0 = renderNonEditorIn();
    const inBtn = findElement(
      t0,
      (el) => el.type === "button" && el.props["aria-label"] === "Masuk IN Air Mineral 600 Ml",
    );
    expect(inBtn).not.toBeNull();
    (inBtn!.props.onClick as () => void)();
    const tPopup = renderNonEditorIn();
    expect(textOf(tPopup)).toContain("Sama persis dengan Receiving VHP");
    expect(
      findElement(tPopup, (el) => el.type === "button" && textOf(el).trim() === "Cocokkan (Pakai Data VHP)"),
    ).toBeNull();
  });

  it("popup OUT mencegah ketik tanda minus dan menampilkan penanda error visual langsung pada sel tombol OUT bila draf negatif", () => {
    const renderWithKasir = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "kitchen",
        storeShort: "Kitchen",
        tab: "kitchen",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "vhp-out-k",
            period_month: "2026-12-01",
            movement_date: "2026-12-08",
            item_code: "2200003",
            day: 8,
            qty_in: null,
            qty_out: 3,
            location: "POS Sunset Grill",
            movement_kind: "out_vhp",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: true,
      });
    };

    const t0 = renderWithKasir();
    clickOutCell(t0, "Air Mineral 600 Ml");
    const tOpen = renderWithKasir();
    const qtyInput = findElement(
      tOpen,
      (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml",
    );
    expect(qtyInput).not.toBeNull();

    // Cegah ketik tanda minus di UI lewat onKeyDown
    const preventDefault = vi.fn();
    expect(typeof qtyInput!.props.onKeyDown).toBe("function");
    (qtyInput!.props.onKeyDown as (e: { key: string; preventDefault: () => void }) => void)({
      key: "-",
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);

    // Bila draf negatif tetap masuk (mis. tempel / programmatic), sel tombol OUT langsung menampilkan penanda error (bukan 0 atau angka VHP 3)
    (qtyInput!.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "-4" } });
    const tNeg = renderWithKasir();
    const outBtns: ReactElement<Record<string, unknown>>[] = [];
    findElement(tNeg, (el) => {
      if (el.type === "button" && el.props["aria-label"] === "OUT Air Mineral 600 Ml") outBtns.push(el);
      return false;
    });
    expect(outBtns).toHaveLength(2);
    for (const btn of outBtns) {
      expect(btn.props["data-out-invalid"]).toBe("true");
      expect(String(btn.props.className)).toContain("border-rose-600");
      expect(textOf(btn)).toContain("-4");
      expect(textOf(btn).trim()).not.toBe("3");
      expect(textOf(btn).trim()).not.toBe("0");
    }
    const popupNeg = findElement(tNeg, (el) => el.props.role === "dialog");
    const qtyInputNeg = findElement(
      popupNeg,
      (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml",
    );
    expect(qtyInputNeg?.props["aria-invalid"]).toBe(true);
    expect(textOf(popupNeg)).toContain("Angka keluar tidak boleh negatif");
    // Stok Akhir tidak boleh bertambah palsu menjadi 25 saat draf OUT negatif
    const row = findElement(
      tNeg,
      (el) =>
        el.type === "tr" &&
        findElement(el.props.children as ReactNode, (c) => c.props["aria-label"] === "OUT Air Mineral 600 Ml") !== null,
    );
    const cells = (row!.props.children as ReactElement<Record<string, unknown>>[]).filter(isValidElement);
    expect(textOf(cells[8]).trim()).toBe("21");
  });

  it("Engineering OUT popup menampilkan input keterangan opsional yang langsung terhubung ke kolom Catatan di samping Stok Akhir, serta mengisi Catatan otomatis dari log berjalan", () => {
    const renderEng = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "eng",
        storeShort: "Engineering",
        tab: "eng",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "eng-m1",
            period_month: "2026-12-01",
            movement_date: "2026-12-10",
            item_code: "2200003",
            day: 10,
            qty_in: null,
            qty_out: 2,
            location: "SRD",
            movement_kind: "out_usage",
          },
          {
            id: "eng-m2",
            period_month: "2026-12-01",
            movement_date: "2026-12-10",
            item_code: "2200003",
            day: 10,
            qty_in: null,
            qty_out: 1,
            location: "BC",
            movement_kind: "out_usage",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {
            "eng-m1": { note: "Perbaikan kamar 102", created_at: "2026-12-10T02:00:00.000Z" },
            "eng-m2": { note: null, created_at: "2026-12-10T07:30:00.000Z" },
          },
        },
        todayIso: "2026-12-10",
        canEdit: false,
      });
    };

    const t0 = renderEng();
    // 1. Kolom IN dihapus di Engineering
    expect(findElement(t0, (el) => el.type === "button" && el.props["aria-label"] === "Masuk IN Air Mineral 600 Ml")).toBeNull();
    // 2. Kolom Catatan otomatis menampilkan log berjalan (keterangan & fallback jam WIB)
    const autoList = findElement(t0, (el) => el.props["data-auto-notes"] === "2200003");
    expect(autoList).not.toBeNull();
    expect(textOf(autoList)).toContain("OUT -2 ke SRD · Perbaikan kamar 102");
    expect(textOf(autoList)).toContain("OUT -1 ke BC · 14.30 WIB");

    // 3. Klik OUT -> langsung tampil input Keterangan / Catatan (opsional) di dalam popup & sinkron ke kolom Catatan baris
    clickOutCell(t0, "Air Mineral 600 Ml");
    const tPopup = renderEng();
    const popupNoteInput = findElement(
      tPopup,
      (el) => el.type === "input" && el.props["aria-label"] === "Keterangan OUT Air Mineral 600 Ml",
    );
    expect(popupNoteInput).not.toBeNull();
    (popupNoteInput!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "Ganti lampu WO-2026-01" },
    });

    const tSynced = renderEng();
    const rowNoteInput = findElement(
      tSynced,
      (el) => el.type === "input" && el.props["aria-label"] === "Catatan Air Mineral 600 Ml",
    );
    expect(rowNoteInput?.props.value).toBe("Ganti lampu WO-2026-01");
  });

  it("section Barang Setengah Jadi (F&B) menampilkan tombol Catat Produksi & Opname Awal serta kolom Produksi tanpa kolom IN", () => {
    const renderWip = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "kitchen",
        storeShort: "Main Kitchen Barang Setengah Jadi",
        tab: "kitchen",
        partId: "semi_finished",
        items: [
          {
            period_month: "2026-12-01",
            item_code: "WIP-103066",
            item_name: "DOUGH PIZZA NEW",
            unit: "Porsi",
            item_section: "semi_finished",
            wip_recipe_no: 103066,
            stock_awal: 5,
            total_in: 5,
            total_out: 2,
            stock_akhir: 8,
            average_price: 5000,
            stock_value: 40000,
          },
        ],
        movements: [
          {
            id: "wip-m1",
            period_month: "2026-12-01",
            movement_date: "2026-12-10",
            item_code: "WIP-103066",
            day: 10,
            qty_in: 5,
            qty_out: null,
            location: "Produksi Kitchen",
            movement_kind: "wip_in",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-10",
        canEdit: false,
      });
    };

    const t0 = renderWip();
    const txt = textOf(t0);
    expect(txt).toContain("Catat Produksi Setengah Jadi");
    expect(txt).toContain("Opname Awal Setengah Jadi");
    expect(txt).toContain("DOUGH PIZZA NEW");
    expect(findElement(t0, (el) => el.type === "button" && el.props["aria-label"] === "Produksi DOUGH PIZZA NEW")).not.toBeNull();
    expect(findElement(t0, (el) => el.type === "button" && el.props["aria-label"] === "Masuk IN DOUGH PIZZA NEW")).toBeNull();
  });

  it("departemen dengan OUT manual terkunci (mis. DBC) tetap menampilkan OUT kasir VHP & Outgoing, tetapi menyembunyikan form Tambah OUT manual, input Catatan draf, dan Simpan Keluar", () => {
    const renderDbc = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "dbc",
        storeShort: "DBC Beverage",
        tab: "dbc",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "vhp-dbc-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-15",
            item_code: "2200003",
            day: 15,
            qty_in: null,
            qty_out: 2,
            location: "POS DBC",
            movement_kind: "out_vhp",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-15",
        canEdit: false,
      });
    };

    const t0 = renderDbc();
    expect(textOf(t0)).not.toContain("Simpan Keluar");
    expect(findElement(t0, (el) => el.type === "input" && el.props["aria-label"] === "Catatan Air Mineral 600 Ml")).toBeNull();
    expect(findElement(t0, (el) => el.type === "button" && el.props["aria-label"] === "Outgoing Air Mineral 600 Ml")).not.toBeNull();

    // Klik sel OUT tetap membuka rincian Kasir VHP tetapi tanpa form Tambah OUT manual
    clickOutCell(t0, "Air Mineral 600 Ml");
    const tPopup = renderDbc();
    const popup = findElement(
      tPopup,
      (el) => el.props.role === "dialog" && el.props["aria-label"] === "OUT Air Mineral 600 Ml",
    );
    expect(popup).not.toBeNull();
    expect(textOf(popup)).toContain("Dari kasir VHP");
    expect(textOf(popup)).toContain("POS DBC");
    expect(textOf(popup)).toContain("OUT manual dikunci untuk departemen ini");
    expect(findElement(popup, (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml")).toBeNull();
  });

  it("menampilkan nama penginput di Catatan otomatis serta membungkus kode barang panjang agar tidak menimpa Nama Barang", () => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const tree = HkDailyInput({
      store: "dbc",
      storeShort: "DBC",
      tab: "dbc",
      items: [
        {
          period_month: "2026-12-01",
          item_code: "DCW-SYRUP-MONIN-GR",
          item_name: "Syrup Monin Grenadine",
          unit: "Btl",
          stock_awal: 2,
          total_in: 0,
          total_out: 0,
          total_transfer_out: 1,
          stock_akhir: 1,
          average_price: null,
          stock_value: 0,
        },
      ],
      movements: [],
      transfers: [
        {
          id: "tr-actor-1",
          period_month: "2026-12-01",
          transfer_date: "2026-12-02",
          from_store: "dbc",
          to_store: "bar",
          item_code: "DCW-SYRUP-MONIN-GR",
          item_name: "Syrup Monin Grenadine",
          unit: "Btl",
          content: null,
          qty: 1,
          unit_price: null,
          doc_no: null,
          note: null,
          status: "posted",
          source: "web_manual",
          version: 1,
          created_by_username: "fadli",
          created_at: "2026-12-14T12:59:00.000Z",
          updated_at: "2026-12-14T12:59:00.000Z",
        },
      ],
      months: ["2026-12-01"],
      activeMonth: "2026-12-01",
      webMeta: {
        schemaReady: true,
        monthModes: { "2026-12-01": "web" },
        monthUpdatedAt: {},
        itemVersions: {},
        movementNotes: {},
      },
      todayIso: "2026-12-02",
      canEdit: true,
    });

    // Kolom Article No memakai break-words tanpa whitespace-nowrap agar kode panjang tidak menimpa kolom Nama Barang
    const codeCell = findElement(
      tree,
      (el) => el.type === "td" && textOf(el).trim() === "DCW-SYRUP-MONIN-GR",
    );
    expect(codeCell).not.toBeNull();
    expect(String(codeCell!.props.className)).toContain("break-words");
    expect(String(codeCell!.props.className)).not.toContain("whitespace-nowrap");

    // Kolom Catatan menampilkan nama penginput "oleh Fadli"
    const autoNoteEl = findElement(tree, (el) => el.props["data-auto-notes"] === "DCW-SYRUP-MONIN-GR");
    expect(autoNoteEl).not.toBeNull();
    expect(textOf(autoNoteEl)).toContain("oleh Fadli");
    expect(textOf(autoNoteEl)).toContain("19.59 WIB");
  });

  it("HkSection menempatkan tab Barang Masuk dan OUT Kasir & COGS sejajar di samping Input Harian untuk departemen POS dan menyembunyikan OUT Kasir di departemen non-POS / akun tanpa izin", () => {
    const baseProps = {
      items: [],
      movements: [],
      transfers: [],
      usage: [],
      syncedAt: null,
      months: ["2026-12-01"],
      activeMonth: "2026-12-01",
      enableWebInput: true,
      webMeta: {
        schemaReady: true,
        monthModes: { "2026-12-01": "web" as const },
        monthUpdatedAt: {},
        itemVersions: {},
        movementNotes: {},
      },
      todayIso: "2026-12-15",
      canEdit: true,
      readOnly: false,
      allowReceivingSummary: true,
      allowOutCogs: true,
    };

    // 1. Departemen POS (DBC) dengan allowOutCogs=true -> Input Harian, Barang Masuk, OUT Kasir & COGS, Ringkasan, Mutasi Stok, Stok Terakhir
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const dbcTree = HkSection({ ...baseProps, store: "dbc", tab: "dbc", short: "DBC", title: "Dragon Beach Club (DBC)" });
    const dbcViewBtns = findElements(dbcTree, (el) => el.type === "button" && el.props["aria-pressed"] !== undefined)
      .map((b) => textOf(b).trim())
      .filter((t) => ["Input Harian", "Barang Masuk", "OUT Kasir & COGS", "Ringkasan", "Mutasi Stok", "Stok Terakhir"].includes(t));
    expect(dbcViewBtns).toEqual(["Input Harian", "Barang Masuk", "OUT Kasir & COGS", "Ringkasan", "Mutasi Stok", "Stok Terakhir"]);

    // 2. Departemen non-POS (General Store / Main) -> ada Barang Masuk, TANPA OUT Kasir & COGS
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const mainTree = HkSection({ ...baseProps, store: "main", tab: "main", short: "Main Store", title: "General Store (Main)" });
    const mainViewBtns = findElements(mainTree, (el) => el.type === "button" && el.props["aria-pressed"] !== undefined)
      .map((b) => textOf(b).trim())
      .filter((t) => ["Input Harian", "Barang Masuk", "OUT Kasir & COGS", "Ringkasan", "Mutasi Stok", "Stok Terakhir"].includes(t));
    expect(mainViewBtns).toEqual(["Input Harian", "Barang Masuk", "Ringkasan", "Mutasi Stok", "Stok Terakhir"]);

    // 3. Departemen POS (DBC) tapi akun tanpa izin COGS (allowOutCogs=false) -> ada Barang Masuk, TANPA OUT Kasir & COGS
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const staffDbcTree = HkSection({ ...baseProps, store: "dbc", tab: "dbc", short: "DBC", title: "DBC", allowOutCogs: false });
    const staffDbcBtns = findElements(staffDbcTree, (el) => el.type === "button" && el.props["aria-pressed"] !== undefined)
      .map((b) => textOf(b).trim())
      .filter((t) => ["Input Harian", "Barang Masuk", "OUT Kasir & COGS", "Ringkasan", "Mutasi Stok", "Stok Terakhir"].includes(t));
    expect(staffDbcBtns).toEqual(["Input Harian", "Barang Masuk", "Ringkasan", "Mutasi Stok", "Stok Terakhir"]);
  });

  it("menampilkan nama menu terjual 'dari menu ...' di kolom Catatan Input Harian dan popup OUT Dari kasir VHP untuk semua akun (editor maupun read-only)", () => {
    const shortNote = "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)";
    const fullNote = "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml, Menu Tambahan Lengkap)";
    const renderBar = (readOnly: boolean) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "bar",
        storeShort: "d'Bar Store",
        tab: "bar",
        items: [
          {
            period_month: "2026-12-01",
            row_no: 1,
            item_code: "2200001",
            item_name: "Air Mineral 330 Ml",
            unit: "Btl",
            stock_awal: 36,
            total_in: 0,
            total_out: 10,
            stock_akhir: 62,
            average_price: 1322,
            stock_value: 81964,
          },
        ],
        movements: [
          {
            id: "vhp-bar-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-19",
            item_code: "2200001",
            day: 19,
            qty_in: null,
            qty_out: 10,
            location: "POS d'Bar Karaoke & DBC",
            movement_kind: "out_vhp",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {
            "vhp-bar-1": {
              note: shortNote,
              created_at: "2026-12-19T14:00:00Z",
              pos_full_note: fullNote,
            },
          },
        },
        todayIso: "2026-12-19",
        canEdit: !readOnly,
        readOnly,
      });
    };

    for (const ro of [false, true]) {
      stateRuntime.slots = [];
      stateRuntime.cursor = 0;
      const tree = renderBar(ro);
      const autoNoteEl = findElement(tree, (el) => el.props["data-auto-notes"] === "2200001");
      expect(autoNoteEl).not.toBeNull();
      expect(textOf(autoNoteEl)).toContain(
        "OUT Kasir -10 ke POS d'Bar Karaoke & DBC · OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)",
      );

      // Klik sel OUT -> popup Dari kasir VHP juga menampilkan rincian menu lengkap
      clickOutCell(tree, "Air Mineral 330 Ml");
      const popupTree = renderBar(ro);
      const popup = findElement(
        popupTree,
        (el) => el.props.role === "dialog" && el.props["aria-label"] === "OUT Air Mineral 330 Ml",
      );
      expect(popup).not.toBeNull();
      const kasirRow = findElement(popup, (el) => el.props["data-out-kasir-row"] === "2200001");
      expect(kasirRow).not.toBeNull();
      expect(textOf(kasirRow)).toContain("Menu Tambahan Lengkap");
    }
  });

  it("memisahkan tooltip pos_full_note per baris outlet (tidak bocor ke outlet lain pada barang sama), memberi wrapping aman desktop/ponsel, dan menampilkan daftar menu penuh di Modal Riwayat Transaksi", () => {
    const bistroShort = "OUT otomatis resep POS (d'Bistro, dari menu Menu A, Menu B, +10 menu lain)";
    const bistroFull =
      "OUT otomatis resep POS (d'Bistro, dari menu Menu A, Menu B, Menu Rahasia Di Ujung Daftar)";
    const roomServiceNote = "OUT otomatis resep POS (Room Service, dari menu Teh Manis, Kopi Hitam)";

    const renderMultiOutlet = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "kitchen",
        storeShort: "Main Kitchen",
        tab: "kitchen",
        items: [
          {
            period_month: "2026-12-01",
            row_no: 1,
            item_code: "1107003",
            item_name: "Gula Pasir",
            unit: "Kg",
            stock_awal: 10,
            total_in: 0,
            total_out: 0.35,
            stock_akhir: 9.65,
            average_price: 18000,
            stock_value: 173700,
          },
        ],
        movements: [
          {
            id: "vhp-kit-bistro",
            period_month: "2026-12-01",
            movement_date: "2026-12-06",
            item_code: "1107003",
            day: 6,
            qty_in: null,
            qty_out: 0.3,
            location: "POS d'Bistro",
            movement_kind: "out_vhp",
          },
          {
            id: "vhp-kit-rs",
            period_month: "2026-12-01",
            movement_date: "2026-12-06",
            item_code: "1107003",
            day: 6,
            qty_in: null,
            qty_out: 0.05,
            location: "POS Room Service",
            movement_kind: "out_vhp",
          },
        ],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {
            "vhp-kit-bistro": {
              note: bistroShort,
              created_at: "2026-12-06T14:00:00Z",
              pos_full_note: bistroFull,
            },
            "vhp-kit-rs": {
              note: roomServiceNote,
              created_at: "2026-12-06T14:05:00Z",
            },
          },
        },
        todayIso: "2026-12-06",
        canEdit: false,
        readOnly: false,
      });
    };

    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const tree = renderMultiOutlet();

    // 1. Desktop auto-notes: <li> d'Bistro mendapat tooltip bistroFull, sedangkan <li> Room Service TIDAK boleh kebagian tooltip d'Bistro
    const deskUl = findElement(tree, (el) => el.props["data-auto-notes"] === "1107003");
    expect(deskUl).not.toBeNull();
    const deskLis = findElements(deskUl, (el) => el.type === "li");
    expect(deskLis).toHaveLength(2);
    const bistroDeskLi = deskLis.find((li) => textOf(li).includes("POS d'Bistro"));
    const rsDeskLi = deskLis.find((li) => textOf(li).includes("POS Room Service"));
    expect(bistroDeskLi).toBeDefined();
    expect(rsDeskLi).toBeDefined();
    expect(bistroDeskLi!.props.title).toBe(bistroFull);
    expect(rsDeskLi!.props.title).toBeUndefined();
    expect(String(bistroDeskLi!.props.className ?? "")).toContain("[overflow-wrap:anywhere]");

    // 2. Mobile auto-notes: paritas tooltip per baris + wrapping aman agar tidak meluap di layar sempit
    const mobUl = findElement(tree, (el) => el.props["data-auto-notes-mobile"] === "1107003");
    expect(mobUl).not.toBeNull();
    const mobLis = findElements(mobUl, (el) => el.type === "li");
    expect(mobLis).toHaveLength(2);
    const bistroMobLi = mobLis.find((li) => textOf(li).includes("POS d'Bistro"));
    const rsMobLi = mobLis.find((li) => textOf(li).includes("POS Room Service"));
    expect(bistroMobLi!.props.title).toBe(bistroFull);
    expect(rsMobLi!.props.title).toBeUndefined();
    expect(String(bistroMobLi!.props.className ?? "")).toContain("[overflow-wrap:anywhere]");

    // 3. Modal Riwayat Transaksi: menampilkan daftar menu penuh (pos_full_note) agar hasil pencarian menu panjang terlihat utuh
    const openHistBtn = findElement(
      tree,
      (el) => el.type === "button" && textOf(el).trim().startsWith("Riwayat ("),
    );
    expect(openHistBtn).not.toBeNull();
    (openHistBtn!.props.onClick as () => void)();
    const histTree = renderMultiOutlet();
    expect(textOf(histTree)).toContain("Menu Rahasia Di Ujung Daftar");
    expect(textOf(histTree)).toContain("Teh Manis, Kopi Hitam");
  });
});
