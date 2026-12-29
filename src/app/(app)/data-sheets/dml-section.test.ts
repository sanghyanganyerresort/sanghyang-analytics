import ExcelJS from "exceljs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stateRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  pushedUrls: [] as string[],
  downloads: [] as Array<{ bytes: Uint8Array; filename: string }>,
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
    useRef: <T,>(initial: T) => {
      const idx = stateRuntime.cursor++;
      if (!(idx in stateRuntime.slots)) {
        stateRuntime.slots[idx] = { current: initial };
      }
      return stateRuntime.slots[idx] as { current: T };
    },
    useEffect: vi.fn(),
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (url: string) => stateRuntime.pushedUrls.push(url),
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/export/client-xlsx", async () => {
  const actual = await vi.importActual<typeof import("@/lib/export/client-xlsx")>("@/lib/export/client-xlsx");
  return {
    ...actual,
    downloadClientXlsx: (bytes: Uint8Array, filename: string) => {
      stateRuntime.downloads.push({ bytes, filename: actual.sanitizeXlsxFilename(filename) });
    },
  };
});

import { DataTable } from "@/components/ui/data-table";
import { DmlSection } from "./dml-section";
import { DmlSupplierFilterButton } from "./dml-supplier-filter";
import type { DmlVhpWindowData } from "@/lib/sheets/dml-vhp-compare";
import type { DmlLineRow, DmlSheetSummary } from "@/lib/sheets/queries";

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

const SHEET_DEC13: DmlSheetSummary = {
  sheet_name: "13-12-26",
  list_date: "2026-12-13",
  total_request: 1_966_940,
  sheet_grand_total: 1_966_940,
  line_count: 5,
  outlets: [
    { outlet: "MAIN KITCHEN", total: 287_250, lineCount: 2, sheetSubtotal: 287_250 },
    { outlet: "SUNSET GRILL", total: 472_250, lineCount: 2, sheetSubtotal: 472_250 },
    { outlet: "MAIN STORE", total: 1_207_440, lineCount: 1, sheetSubtotal: 1_207_440 },
  ],
  warnings: [],
};

const SHEET_DEC20: DmlSheetSummary = {
  sheet_name: "20-12-26",
  list_date: "2026-12-20",
  total_request: 2_500_000,
  sheet_grand_total: 2_500_000,
  line_count: 10,
  outlets: [{ outlet: "MAIN KITCHEN", total: 2_500_000, lineCount: 10, sheetSubtotal: 2_500_000 }],
  warnings: [],
};

const LINES_DEC13: DmlLineRow[] = [
  {
    id: "l1",
    row_no: 1,
    outlet: "MAIN KITCHEN",
    item_code: "1104003",
    item_name: "Bawang Putih",
    unit: "Kg",
    price: 34500,
    soh: 0.8,
    qty_req: 3,
    total: 103500,
    purchase_channel: "DARUS PUTRA",
    note: null,
  },
  {
    id: "l2",
    row_no: 2,
    outlet: "SUNSET GRILL",
    item_code: "1104003",
    item_name: "Bawang Putih",
    unit: "Kg",
    price: 34500,
    soh: 0.2,
    qty_req: 0.5,
    total: 17250,
    purchase_channel: "DARUS PUTRA",
    note: null,
  },
  {
    id: "l3",
    row_no: 3,
    outlet: "MAIN KITCHEN",
    item_code: "1104005",
    item_name: "Bawang Bombay",
    unit: "Kg",
    price: 26250,
    soh: 1,
    qty_req: 7,
    total: 183750,
    purchase_channel: "DARUS PUTRA",
    note: null,
  },
  {
    id: "l4",
    row_no: 4,
    outlet: "SUNSET GRILL",
    item_code: "1101062",
    item_name: "Ikan Gurame Hidup",
    unit: "Kg",
    price: 65000,
    soh: 0,
    qty_req: 7,
    total: 455000,
    purchase_channel: "CASH ANYER",
    note: null,
  },
  {
    id: "l5",
    row_no: 5,
    outlet: "MAIN STORE",
    item_code: "1107999",
    item_name: "Minyak Goreng 18L",
    unit: "Jrg",
    price: 301860,
    soh: 1,
    qty_req: 4,
    total: 1207440,
    purchase_channel: "SUKANDA JAYA",
    note: null,
  },
];

const VHP_DEC14_18: DmlVhpWindowData = {
  dateFrom: "2026-12-14",
  dateTo: "2026-12-18",
  vhpLastSyncedAt: "2026-12-16T04:42:32Z",
  vhpBusinessDate: "2026-12-16",
  vhpClosedMaxDate: "2026-12-15",
  rows: [
    {
      receive_date: "2026-12-16",
      art_no: "1104003",
      description: "Bawang Putih",
      unit: "Kg",
      qty: 3.5,
      amount: null,
      supplier_name: "DARUS PUTRA",
      doc_no: "P261214006",
      source: "vhp_live",
    },
    {
      receive_date: "2026-12-16",
      art_no: "1104005",
      description: "Bawang Bombay",
      unit: "Kg",
      qty: 2.5,
      amount: null,
      supplier_name: "DARUS PUTRA",
      doc_no: "P261214006",
      source: "vhp_live",
    },
    {
      receive_date: "2026-12-14",
      art_no: "1101062",
      description: "Ikan Gurame Hidup",
      unit: "Kg",
      qty: 7.05,
      amount: 458250,
      supplier_name: "CASH ANYER",
      doc_no: null,
      source: "vhp_closed",
    },
    {
      receive_date: "2026-12-15",
      art_no: "4460045",
      description: "Pertamax",
      unit: "Ltr",
      qty: 20,
      amount: 319000,
      supplier_name: "CASH ANYER",
      doc_no: null,
      source: "vhp_closed",
    },
  ],
};

describe("DmlSection (Google Sheet mulai 13/12/2026 + Pencocokan VHP H+1 s.d. H+5)", () => {
  beforeEach(() => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    stateRuntime.pushedUrls = [];
    stateRuntime.downloads = [];
  });

  function renderSection(overrides: Partial<Parameters<typeof DmlSection>[0]> = {}) {
    stateRuntime.cursor = 0;
    return DmlSection({
      sheets: [SHEET_DEC20, SHEET_DEC13],
      selected: SHEET_DEC13,
      lines: LINES_DEC13,
      vhpPurchases: VHP_DEC14_18,
      syncedAt: "2026-12-16T04:41:03Z",
      auditLogs: { schemaReady: true, logs: [], totalCount: 5 },
      todayIso: "2026-12-16",
      canEdit: true,
      readOnly: false,
      ...overrides,
    });
  }

  it("menampilkan tanggal tarik Google Sheet, periode pembelian VHP 14–18/12, status periode berjalan, dan angka realisasi akurat", () => {
    const tree = renderSection();
    const text = textOf(tree);

    expect(text).toContain("DML · 13/12/2026");
    expect(text).toContain("Sumber Google Sheet · Tanggal 13/12/2026");
    expect(text).toContain("16/12/2026, 11.41 WIB");
    expect(text).toContain("Pembelian VHP · 14/12/2026 – 18/12/2026");
    expect(text).toContain("Periode masih berjalan");
    expect(text).toContain("Data pembelian masuk s.d. 16/12/2026");
    expect(text).toContain("Sinkron VHP: 16/12/2026, 11.42 WIB");
    expect(text).toContain("3 / 4 barang");
    expect(text).toContain("75%");
    expect(text).toContain("1 sesuai · 1 sebagian · 1 melebihi");
    expect(text).toContain("1 barang");
    expect(text).toContain("Pembelian VHP hari berjalan");
    expect(text).not.toContain("Input Web");
    expect(text).not.toContain("Buka Tanggal");
    expect(text).not.toContain("Log Permanen");
    expect(text).not.toContain("Unduh CSV");

    // Item gabungan 2 outlet tampil bersih dengan total DML 3,5 Kg cocok VHP 3,5 Kg
    expect(text).toContain("Bawang Putih");
    expect(text).toContain("1104003");
    expect(text).toContain("MAIN KITCHEN (3) · SUNSET GRILL (0,5)");
    expect(text).toContain("DARUS PUTRA");
  });

  it("menyaring tabel berdasarkan status (Belum Dibeli), berpindah ke tab Di Luar DML (Pertamax), dan Ringkasan per Outlet", () => {
    const tree1 = renderSection();
    const unpurchasedBtn = findElement(
      tree1,
      (el) => el.type === "button" && textOf(el).includes("Belum Dibeli (1)"),
    );
    expect(unpurchasedBtn).not.toBeNull();
    (unpurchasedBtn?.props.onClick as () => void)();

    const treeFiltered = renderSection();
    const filteredText = textOf(treeFiltered);
    expect(filteredText).toContain("Minyak Goreng 18L");
    expect(filteredText).not.toContain("Ikan Gurame Hidup");

    // Pindah ke tab Di Luar DML -> pencarian di tab Cocokkan tidak membocori Di Luar DML, dan Di Luar DML punya kotak cari sendiri
    const outsideBtn = findElement(
      treeFiltered,
      (el) => el.type === "button" && textOf(el).includes("Di Luar DML (1)"),
    );
    expect(outsideBtn).not.toBeNull();
    (outsideBtn?.props.onClick as () => void)();

    const treeOutside = renderSection();
    const outsideText = textOf(treeOutside);
    expect(outsideText).toContain("4460045");
    expect(outsideText).toContain("Pertamax");
    expect(outsideText).toContain("15/12/2026");
    const outsideSearchInput = findElement(
      treeOutside,
      (el) => el.type === "input" && el.props["aria-label"] === "Cari pembelian VHP di luar DML",
    );
    expect(outsideSearchInput).not.toBeNull();

    // Pindah ke tab Ringkasan per Outlet -> klik MAIN KITCHEN untuk membuka daftar barang khusus Main Kitchen
    const outletsBtn = findElement(
      treeOutside,
      (el) => el.type === "button" && textOf(el).includes("Ringkasan per Outlet (3)"),
    );
    expect(outletsBtn).not.toBeNull();
    (outletsBtn?.props.onClick as () => void)();

    const treeOutlets = renderSection();
    const outletsText = textOf(treeOutlets);
    expect(outletsText).toContain("MAIN KITCHEN");
    expect(outletsText).toContain("SUNSET GRILL");
    expect(outletsText).toContain("MAIN STORE");
    expect(outletsText).toContain("100%");
    expect(outletsText).toContain("0%");
    expect(outletsText).toContain("Lihat barang");

    const kitchenRowBtn = findElement(
      treeOutlets,
      (el) => el.type === "button" && textOf(el).includes("MAIN KITCHEN") && textOf(el).includes("Lihat barang"),
    );
    expect(kitchenRowBtn).not.toBeNull();
    (kitchenRowBtn?.props.onClick as () => void)();

    const treeKitchenOpen = renderSection();
    const kitchenText = textOf(treeKitchenOpen);
    expect(kitchenText).toContain("Bawang Putih");
    expect(kitchenText).toContain("Bawang Bombay");
    expect(kitchenText).toContain("Gabungan 2 outlet (total 3,5)");
    expect(kitchenText).not.toContain("Minyak Goreng 18L");
  });

  it("menandai Periode masih berjalan sampai hari ke-5 (H+5) dan Periode selesai setelah melewati H+5, serta menavigasi lembar tanggal", () => {
    const treeDay5 = renderSection({ todayIso: "2026-12-18" });
    expect(textOf(treeDay5)).toContain("Periode masih berjalan");
    expect(textOf(treeDay5)).not.toContain("Periode selesai");

    const tree = renderSection({ todayIso: "2026-12-19" });
    expect(textOf(tree)).toContain("Periode selesai");
    expect(textOf(tree)).not.toContain("Periode masih berjalan");

    const dec20Btn = findElement(
      tree,
      (el) => el.type === "button" && textOf(el).trim() === "20/12/2026",
    );
    expect(dec20Btn).not.toBeNull();
    (dec20Btn?.props.onClick as () => void)();
    expect(stateRuntime.pushedUrls).toEqual(["/data-sheets?dml=20-12-26&tab=dml"]);
  });

  it("menampilkan saringan Belanja Online dan pelacak Masuk Susulan lengkap dengan tanggal input VHP di tab Cocokkan dan Ringkasan per Outlet", () => {
    const linesWithOnline: DmlLineRow[] = [
      ...LINES_DEC13,
      {
        id: "l6",
        row_no: 6,
        outlet: "MAIN STORE",
        item_code: "3302199",
        item_name: "Sabun Cuci Piring Online 5L",
        unit: "Jrg",
        price: 75000,
        soh: 0,
        qty_req: 4,
        total: 300000,
        purchase_channel: "Online",
        note: "Beli marketplace",
      },
    ];
    const vhpWithLate: DmlVhpWindowData = {
      ...VHP_DEC14_18,
      lateTrackingFrom: "2026-12-19",
      lateTrackingTo: "2027-01-12",
      lateRows: [
        {
          receive_date: "2026-12-22",
          art_no: "3302199",
          description: "Sabun Cuci Piring Online 5L",
          unit: "Jrg",
          qty: 4,
          amount: 300000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
      ],
    };

    const tree = renderSection({
      lines: linesWithOnline,
      vhpPurchases: vhpWithLate,
      todayIso: "2026-12-23",
    });
    const text = textOf(tree);
    expect(text).toContain("Terlacak masuk susulan: 1 barang");
    expect(text).toContain("Masuk Susulan (1)");
    expect(text).toContain("Belanja Online (1)");
    expect(text).toContain("Masuk Susulan · 22/12");
    expect(text).toContain("22/12/2026");
    expect(text).toContain("CC CORPORATE");

    // Klik tombol saring Belanja Online -> hanya menampilkan Sabun Cuci Piring Online 5L
    const onlineBtn = findElement(
      tree,
      (el) => el.type === "button" && textOf(el).includes("Belanja Online (1)"),
    );
    expect(onlineBtn).not.toBeNull();
    (onlineBtn?.props.onClick as () => void)();

    const treeOnline = renderSection({
      lines: linesWithOnline,
      vhpPurchases: vhpWithLate,
      todayIso: "2026-12-23",
    });
    const onlineText = textOf(treeOnline);
    expect(onlineText).toContain("Sabun Cuci Piring Online 5L");
    expect(onlineText).not.toContain("Bawang Putih");
    expect(onlineText).not.toContain("Minyak Goreng 18L");

    // Matikan Belanja Online lalu pilih saringan status Masuk Susulan -> tetap hanya tampil barang susulan
    const onlineBtnOff = findElement(
      treeOnline,
      (el) => el.type === "button" && textOf(el).includes("Belanja Online (1)"),
    );
    (onlineBtnOff?.props.onClick as () => void)();
    const treeReset = renderSection({
      lines: linesWithOnline,
      vhpPurchases: vhpWithLate,
      todayIso: "2026-12-23",
    });
    const lateBtn = findElement(
      treeReset,
      (el) => el.type === "button" && textOf(el).includes("Masuk Susulan (1)"),
    );
    expect(lateBtn).not.toBeNull();
    (lateBtn?.props.onClick as () => void)();

    const treeLate = renderSection({
      lines: linesWithOnline,
      vhpPurchases: vhpWithLate,
      todayIso: "2026-12-23",
    });
    const lateText = textOf(treeLate);
    expect(lateText).toContain("Sabun Cuci Piring Online 5L");
    expect(lateText).toContain("Masuk Susulan · 22/12");
    expect(lateText).not.toContain("Minyak Goreng 18L");

    // Pindah ke Ringkasan per Outlet -> klik MAIN STORE -> barang susulan tampil dengan tanggal 22/12/2026
    const outletsBtn = findElement(
      treeLate,
      (el) => el.type === "button" && textOf(el).includes("Ringkasan per Outlet"),
    );
    (outletsBtn?.props.onClick as () => void)();
    const treeOutlets = renderSection({
      lines: linesWithOnline,
      vhpPurchases: vhpWithLate,
      todayIso: "2026-12-23",
    });
    const mainStoreBtn = findElement(
      treeOutlets,
      (el) => el.type === "button" && textOf(el).includes("MAIN STORE") && textOf(el).includes("Lihat barang"),
    );
    (mainStoreBtn?.props.onClick as () => void)();
    const treeMainStore = renderSection({
      lines: linesWithOnline,
      vhpPurchases: vhpWithLate,
      todayIso: "2026-12-23",
    });
    const mainStoreText = textOf(treeMainStore);
    expect(mainStoreText).toContain("Sabun Cuci Piring Online 5L");
    expect(mainStoreText).toContain("Masuk Susulan · 22/12");
    expect(mainStoreText).toContain("22/12/2026");
    expect(mainStoreText).toContain("CC CORPORATE");

    // Berpindah ke lembar tanggal baru (20-12-26) otomatis mereset saringan statusFilter & onlineOnly
    const treeNewSheet = renderSection({
      selected: SHEET_DEC20,
      lines: LINES_DEC13,
      vhpPurchases: {
        ...VHP_DEC14_18,
        dateFrom: "2026-12-21",
        dateTo: "2026-12-25",
        rows: [],
        lateRows: [],
      },
      todayIso: "2026-12-23",
    });
    const newSheetText = textOf(treeNewSheet);
    expect(newSheetText).toContain("DML · 20/12/2026");
    expect(newSheetText).not.toContain("Masuk Susulan (0)");
  });

  it("menyaring berdasarkan Supplier VHP, mengikuti pengurutan kolom/supplier, dan mengekspor .xlsx sederhana sesuai tampilan frontend (termasuk akun readOnly seperti GM)", async () => {
    // Uji paritas akun baca-saja (GM: readOnly=true, canEdit=false): tombol filter Supplier VHP & Ekspor Excel tetap aktif penuh
    const tree1 = renderSection({ readOnly: true, canEdit: false });
    expect(textOf(tree1)).toContain("Ekspor Excel (.xlsx)");
    expect(textOf(tree1)).toContain("Semua Supplier VHP");

    // 1. Terapkan filter Supplier VHP = DARUS PUTRA lewat komponen DmlSupplierFilterButton (pill)
    const supplierBtn = findElement(
      tree1,
      (el) => el.type === DmlSupplierFilterButton && el.props.variant === "pill",
    );
    expect(supplierBtn).not.toBeNull();
    (supplierBtn?.props.onChangeRule as (r: unknown) => void)({
      mode: "values",
      selectedSuppliers: ["DARUS PUTRA"],
    });

    const treeFiltered = renderSection({ readOnly: true, canEdit: false });
    const filteredText = textOf(treeFiltered);
    expect(filteredText).toContain("Supplier VHP: DARUS PUTRA");
    expect(filteredText).toContain("Bawang Putih");
    expect(filteredText).toContain("Bawang Bombay");
    expect(filteredText).not.toContain("Ikan Gurame Hidup");
    expect(filteredText).not.toContain("Minyak Goreng 18L");
    // Status pill ikut jujur (hanya 2 item milik DARUS PUTRA: 1 sesuai, 1 sebagian)
    expect(filteredText).toContain("Semua (2)");
    expect(filteredText).toContain("Sesuai (1)");
    expect(filteredText).toContain("Sebagian (1)");

    // 2. Ubah pengurutan lewat DataTable controlled onSortChange: Nama Barang ASC ("Bawang Bombay" lalu "Bawang Putih")
    const dt = findElement(treeFiltered, (el) => el.type === DataTable);
    expect(dt).not.toBeNull();
    (dt?.props.onSortChange as (next: unknown) => void)({ key: "item", dir: "asc" });

    const treeSorted = renderSection({ readOnly: true, canEdit: false });
    const exportBtn = findElement(
      treeSorted,
      (el) => el.type === "button" && textOf(el).includes("Ekspor Excel (.xlsx)"),
    );
    expect(exportBtn).not.toBeNull();
    expect(exportBtn?.props.disabled).toBe(false);
    (exportBtn?.props.onClick as () => void)();

    expect(stateRuntime.downloads).toHaveLength(1);
    expect(stateRuntime.downloads[0]?.filename).toBe("DML_13-12-2026_Cocokkan_VHP.xlsx");

    // Verifikasi berkas .xlsx aktual lewat ExcelJS: 1 sheet, hanya 2 baris sesuai filter & urutan ASC
    const wb1 = new ExcelJS.Workbook();
    await wb1.xlsx.load(
      Buffer.from(stateRuntime.downloads[0]!.bytes) as unknown as Parameters<typeof wb1.xlsx.load>[0],
    );
    expect(wb1.worksheets).toHaveLength(1);
    const ws1 = wb1.worksheets[0];
    expect(ws1.rowCount).toBe(3); // 1 header + 2 baris DARUS PUTRA
    expect(ws1.getCell("B2").value).toBe("Bawang Bombay");
    expect(ws1.getCell("L2").value).toBe("DARUS PUTRA");
    expect(ws1.getCell("B3").value).toBe("Bawang Putih");
    expect(ws1.getCell("L3").value).toBe("DARUS PUTRA");

    // 3. Balik urutan Nama Barang DESC ("Bawang Putih" lalu "Bawang Bombay") dan ekspor lagi -> urutan ikut terbalik
    const dt2 = findElement(treeSorted, (el) => el.type === DataTable);
    (dt2?.props.onSortChange as (next: unknown) => void)({ key: "item", dir: "desc" });
    const treeDesc = renderSection({ readOnly: true, canEdit: false });
    const exportBtn2 = findElement(
      treeDesc,
      (el) => el.type === "button" && textOf(el).includes("Ekspor Excel (.xlsx)"),
    );
    (exportBtn2?.props.onClick as () => void)();
    expect(stateRuntime.downloads).toHaveLength(2);

    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(
      Buffer.from(stateRuntime.downloads[1]!.bytes) as unknown as Parameters<typeof wb2.xlsx.load>[0],
    );
    expect(wb2.worksheets[0].getCell("B2").value).toBe("Bawang Putih");
    expect(wb2.worksheets[0].getCell("B3").value).toBe("Bawang Bombay");

    // 4. Pindah ke tab Di Luar DML -> ekspor .xlsx menghasilkan tabel Di Luar DML (Pertamax / CASH ANYER)
    const outsideTab = findElement(
      treeDesc,
      (el) => el.type === "button" && textOf(el).includes("Di Luar DML (1)"),
    );
    (outsideTab?.props.onClick as () => void)();
    const treeOutside = renderSection({ readOnly: true, canEdit: false });
    const exportOutsideBtn = findElement(
      treeOutside,
      (el) => el.type === "button" && textOf(el).includes("Ekspor Excel (.xlsx)"),
    );
    (exportOutsideBtn?.props.onClick as () => void)();
    expect(stateRuntime.downloads).toHaveLength(3);
    expect(stateRuntime.downloads[2]?.filename).toBe("DML_13-12-2026_Di_Luar_DML.xlsx");

    const wb3 = new ExcelJS.Workbook();
    await wb3.xlsx.load(
      Buffer.from(stateRuntime.downloads[2]!.bytes) as unknown as Parameters<typeof wb3.xlsx.load>[0],
    );
    expect(wb3.worksheets).toHaveLength(1);
    expect(wb3.worksheets[0].rowCount).toBe(2);
    expect(wb3.worksheets[0].getCell("A2").value).toBe("4460045");
    expect(wb3.worksheets[0].getCell("D2").value).toBe("CASH ANYER");
  });

  it("mengekspor seluruh baris lintas halaman (> 10 baris) sesuai urutan Supplier A–Z, mengekspor tab Ringkasan per Outlet (tertutup & terbuka), dan menonaktifkan ekspor saat 0 baris", async () => {
    const manyLines: DmlLineRow[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `m-${idx + 1}`,
      row_no: idx + 1,
      outlet: idx < 6 ? "MAIN KITCHEN" : "MAIN STORE",
      item_code: String(1100001 + idx),
      item_name: `Barang ${String(idx + 1).padStart(2, "0")}`,
      unit: "Kg",
      price: 10000,
      soh: 0,
      qty_req: 2,
      total: 20000,
      purchase_channel: "VHP",
      note: null,
    }));
    const manyVhp: DmlVhpWindowData = {
      ...VHP_DEC14_18,
      rows: manyLines.map((l, idx) => ({
        receive_date: "2026-12-15",
        art_no: l.item_code!,
        description: l.item_name,
        unit: "Kg",
        qty: 2,
        amount: 20000,
        supplier_name: idx % 2 === 0 ? "ZEBRA SUPPLIER" : "ALPHA SUPPLIER",
        doc_no: `D-${idx}`,
        source: "vhp_closed",
      })),
    };

    const tree1 = renderSection({ lines: manyLines, vhpPurchases: manyVhp });
    const pillBtn = findElement(
      tree1,
      (el) => el.type === DmlSupplierFilterButton && el.props.variant === "pill",
    );
    // Urutkan berdasarkan Supplier A–Z
    (pillBtn?.props.onChangeSupplierSort as (dir: "asc" | "desc" | null) => void)("asc");

    const treeSorted = renderSection({ lines: manyLines, vhpPurchases: manyVhp });
    expect(textOf(treeSorted)).toContain("Urut Supplier: A–Z");

    const exportBtn = findElement(
      treeSorted,
      (el) => el.type === "button" && textOf(el).includes("Ekspor Excel (.xlsx)"),
    );
    (exportBtn?.props.onClick as () => void)();
    expect(stateRuntime.downloads).toHaveLength(1);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      Buffer.from(stateRuntime.downloads[0]!.bytes) as unknown as Parameters<typeof wb.xlsx.load>[0],
    );
    // Seluruh 12 baris lintas halaman ikut diekspor (bukan cuma 10 baris halaman 1), urutan ALPHA dulu lalu ZEBRA
    expect(wb.worksheets[0].rowCount).toBe(13);
    expect(wb.worksheets[0].getCell("L2").value).toBe("ALPHA SUPPLIER");
    expect(wb.worksheets[0].getCell("L7").value).toBe("ALPHA SUPPLIER");
    expect(wb.worksheets[0].getCell("L8").value).toBe("ZEBRA SUPPLIER");
    expect(wb.worksheets[0].getCell("L13").value).toBe("ZEBRA SUPPLIER");

    // Pencarian yang menghasilkan 0 baris menonaktifkan tombol Ekspor Excel (.xlsx)
    const searchInput = findElement(
      treeSorted,
      (el) => el.type === "input" && el.props["aria-label"] === "Cari barang DML",
    );
    (searchInput?.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "TIDAK_ADA_BARANG_INI_XYZ" },
    });
    const treeEmpty = renderSection({ lines: manyLines, vhpPurchases: manyVhp });
    const exportDisabledBtn = findElement(
      treeEmpty,
      (el) => el.type === "button" && textOf(el).includes("Ekspor Excel (.xlsx)"),
    );
    expect(exportDisabledBtn?.props.disabled).toBe(true);

    // Pindah ke tab Ringkasan per Outlet -> ekspor saat tertutup, lalu buka MAIN KITCHEN + filter ALPHA SUPPLIER -> ekspor rincian outlet
    const outletsTab = findElement(
      treeEmpty,
      (el) => el.type === "button" && textOf(el).includes("Ringkasan per Outlet"),
    );
    (outletsTab?.props.onClick as () => void)();
    const treeOutlets = renderSection({ lines: manyLines, vhpPurchases: manyVhp });
    const exportOutletsBtn = findElement(
      treeOutlets,
      (el) => el.type === "button" && textOf(el).includes("Ekspor Excel (.xlsx)"),
    );
    (exportOutletsBtn?.props.onClick as () => void)();
    expect(stateRuntime.downloads[1]?.filename).toBe("DML_13-12-2026_Per_Outlet.xlsx");

    const kitchenBtn = findElement(
      treeOutlets,
      (el) => el.type === "button" && textOf(el).includes("MAIN KITCHEN") && textOf(el).includes("Lihat barang"),
    );
    (kitchenBtn?.props.onClick as () => void)();
    const treeKitchen = renderSection({ lines: manyLines, vhpPurchases: manyVhp });
    const outletSupBtn = findElement(
      treeKitchen,
      (el) => el.type === DmlSupplierFilterButton && el.props.variant === "pill",
    );
    (outletSupBtn?.props.onChangeRule as (r: unknown) => void)({
      mode: "values",
      selectedSuppliers: ["ALPHA SUPPLIER"],
    });
    const treeKitchenFiltered = renderSection({ lines: manyLines, vhpPurchases: manyVhp });
    // Angka tombol status outlet ikut menyesuaikan filter supplier (3 dari 6 barang MAIN KITCHEN milik ALPHA SUPPLIER)
    expect(textOf(treeKitchenFiltered)).toContain("Semua (3)");
    const exportDetailBtn = findElement(
      treeKitchenFiltered,
      (el) => el.type === "button" && textOf(el).includes("Ekspor Excel (.xlsx)"),
    );
    (exportDetailBtn?.props.onClick as () => void)();
    expect(stateRuntime.downloads[2]?.filename).toBe("DML_13-12-2026_Outlet_MAIN_KITCHEN.xlsx");

    const wbDetail = new ExcelJS.Workbook();
    await wbDetail.xlsx.load(
      Buffer.from(stateRuntime.downloads[2]!.bytes) as unknown as Parameters<typeof wbDetail.xlsx.load>[0],
    );
    expect(wbDetail.worksheets[0].rowCount).toBe(4); // 1 header + 3 baris ALPHA SUPPLIER
  });
});
