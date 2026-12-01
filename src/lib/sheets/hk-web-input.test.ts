import { describe, expect, it } from "vitest";
import {
  buildHkMonthlyCsv,
  computeItemPreviewStock,
  findSheetToWebTransitions,
  findStoresNeedingAutoOpen,
  formatLocationsSelection,
  generateWebItemCode,
  getStoreLocations,
  HK_WEB_LOCATIONS,
  isWebStockStore,
  paginateItems,
  parseLocationsSelection,
  planOpeningStockCarryOver,
  previousMonthEndLabel,
  shiftDateWithinMonth,
  sortHkItemsForInput,
  storeDisplayName,
  storeItemCodePrefix,
  suggestNextWebMonth,
  validateDailyMovementBatch,
  validateWebStockItem,
} from "./hk-web-input";

describe("formatLocationsSelection & parseLocationsSelection", () => {
  it("menggabungkan pilihan lokasi dan lokasi khusus tanpa duplikat dengan pemisah ' & '", () => {
    expect(formatLocationsSelection(["SRD", "BC", "srd"])).toBe("SRD & BC");
    expect(formatLocationsSelection(["Room"], "Villa 2")).toBe("Room & Villa 2");
    expect(formatLocationsSelection([], "  Lobby  ")).toBe("Lobby");
    expect(formatLocationsSelection([], "   ")).toBe("");
  });

  it("memecah string lokasi gabungan kembali menjadi daftar preset dan lokasi khusus", () => {
    const parsed = parseLocationsSelection("SRD & BC & Ruang Rapat Baru");
    expect(parsed.selected).toEqual(["SRD", "BC"]);
    expect(parsed.custom).toBe("Ruang Rapat Baru");
    expect(HK_WEB_LOCATIONS).toContain("Room");
    expect(HK_WEB_LOCATIONS).toContain("Laundry");
  });
});

describe("validateDailyMovementBatch", () => {
  const allowed = new Set(["2200003", "3304051"]);

  it("menerima batch masuk dan keluar yang valid serta menormalisasi nilai", () => {
    const res = validateDailyMovementBatch(
      "2026-12-01",
      [
        { itemCode: "2200003", qtyIn: 24, qtyOut: 0, location: "", note: "Kiriman Main Store" },
        { itemCode: "3304051", qtyIn: 0, qtyOut: 15, location: "Room & SRD", note: "" },
      ],
      allowed,
    );
    expect(res.error).toBeNull();
    expect(res.entries).toEqual([
      { itemCode: "2200003", qtyIn: 24, qtyOut: 0, location: null, note: "Kiriman Main Store" },
      { itemCode: "3304051", qtyIn: 0, qtyOut: 15, location: "Room & SRD", note: null },
    ]);
  });

  it("menolak barang keluar tanpa lokasi pemakaian", () => {
    const res = validateDailyMovementBatch(
      "2026-12-01",
      [{ itemCode: "3304051", qtyIn: 0, qtyOut: 10, location: "   " }],
      allowed,
    );
    expect(res.error).toMatch(/lokasi/i);
    expect(res.entries).toEqual([]);
  });

  it("menolak tanggal tidak sah, jumlah negatif/nol, atau barang tidak ada di bulan aktif", () => {
    expect(validateDailyMovementBatch("2026-99-01", [], allowed).error).toMatch(/tanggal/i);
    expect(
      validateDailyMovementBatch("2026-12-01", [{ itemCode: "2200003", qtyIn: 0, qtyOut: 0, location: "" }], allowed).error,
    ).toMatch(/jumlah/i);
    expect(
      validateDailyMovementBatch("2026-12-01", [{ itemCode: "9999999", qtyIn: 5, qtyOut: 0, location: "" }], allowed).error,
    ).toMatch(/tidak ditemukan/i);
  });
});

describe("validateWebStockItem, suggestNextWebMonth, preview & CSV", () => {
  it("membuat kode otomatis yang rapi bila kode barang dikosongkan dan menolak harga negatif", () => {
    const code = generateWebItemCode("Sabun Cair Kamar", new Set());
    expect(code).toMatch(/^HKW-[A-Z0-9-]+$/);

    const ok = validateWebStockItem({
      periodMonth: "2026-12-01",
      itemCode: "",
      itemName: "Sabun Cair Kamar",
      unit: "Botol",
      stockAwal: 12,
      averagePrice: 15000,
    });
    expect(ok.error).toBeNull();
    expect(ok.item?.itemCode).toMatch(/^HKW-/);
    expect(ok.item?.stockAwal).toBe(12);

    const bad = validateWebStockItem({
      periodMonth: "2026-12-01",
      itemCode: "3304051",
      itemName: "Dental Kit",
      unit: "pcs",
      stockAwal: 5,
      averagePrice: -100,
    });
    expect(bad.error).toMatch(/harga/i);
  });

  it("menyarankan bulan berjalan (Desember 2026) ketika hanya November 2026 yang tersedia", () => {
    expect(suggestNextWebMonth(["2026-11-01"], "2026-12-01")).toBe("2026-12-01");
    expect(suggestNextWebMonth(["2026-12-01", "2026-11-01"], "2026-12-15")).toBeNull();
  });

  it("mengurutkan barang berstok (> 0) di atas urut A-Z, lalu barang bersisa 0 urut A-Z", () => {
    const sorted = sortHkItemsForInput([
      { item_name: "Sabun", stock_akhir: 0 },
      { item_name: "Dental Kit", stock_akhir: 12 },
      { item_name: "Air Mineral", stock_akhir: 5 },
      { item_name: "Amplop", stock_akhir: null },
    ]);
    expect(sorted.map((x) => x.item_name)).toEqual(["Air Mineral", "Dental Kit", "Amplop", "Sabun"]);
  });

  it("menghitung label akhir bulan sebelumnya, geser tanggal dalam bulan, dan halaman 50 item", () => {
    expect(previousMonthEndLabel("2026-12-01")).toEqual({ full: "30 November 2026", short: "30 Nov" });
    expect(previousMonthEndLabel("2027-01-01")).toEqual({ full: "31 Desember 2026", short: "31 Des" });

    expect(shiftDateWithinMonth("2026-12-01", -1, "2026-12-01", "2026-12-31")).toBeNull();
    expect(shiftDateWithinMonth("2026-12-01", 1, "2026-12-01", "2026-12-31")).toBe("2026-12-02");
    expect(shiftDateWithinMonth("2026-12-31", 1, "2026-12-01", "2026-12-31")).toBeNull();

    const list = Array.from({ length: 204 }, (_, i) => i + 1);
    const p1 = paginateItems(list, 1, 50);
    expect(p1.totalPages).toBe(5);
    expect(p1.pageItems).toHaveLength(50);
    expect(p1.startIndex).toBe(1);
    expect(p1.endIndex).toBe(50);

    const p5 = paginateItems(list, 5, 50);
    expect(p5.pageItems).toHaveLength(4);
    expect(p5.startIndex).toBe(201);
    expect(p5.endIndex).toBe(204);
  });

  it("menghitung pratinjau sisa stok dan peringatan minus dengan akurat", () => {
    expect(computeItemPreviewStock(21, 10, 5)).toEqual({ nextClosing: 26, willBeNegative: false });
    expect(computeItemPreviewStock(5, 0, 8)).toEqual({ nextClosing: -3, willBeNegative: true });
  });

  it("menghasilkan CSV bulanan UTF-8 BOM yang valid untuk diunduh ke Excel", () => {
    const csv = buildHkMonthlyCsv([
      {
        period_month: "2026-12-01",
        item_code: "2200003",
        item_name: 'Air Mineral "600 Ml"',
        unit: "Carton",
        stock_awal: 21,
        total_in: 10,
        total_out: 4,
        stock_akhir: 27,
        average_price: 1354,
        stock_value: 36558,
      },
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Kode Barang,Nama Barang,Satuan,Stok Awal,Masuk,Keluar,Stok Akhir,Harga Rata-rata,Nilai Stok");
    expect(csv).toContain('2200003,"Air Mineral ""600 Ml""",Carton,21,10,4,27,1354,36558');
  });

  it("menyediakan daftar lokasi, awalan kode, dan label untuk semua 4 divisi stok", () => {
    expect(isWebStockStore("hk")).toBe(true);
    expect(isWebStockStore("main")).toBe(true);
    expect(isWebStockStore("bev")).toBe(true);
    expect(isWebStockStore("eng")).toBe(true);
    expect(isWebStockStore("dml")).toBe(false);

    expect(getStoreLocations("main")).toContain("Kitchen");
    expect(getStoreLocations("main")).toContain("Security");
    expect(getStoreLocations("bev")).toEqual(["DBC", "Sunset Grill", "d'Bistro", "d'Bar"]);
    expect(getStoreLocations("eng")).toContain("Operasional");

    expect(storeItemCodePrefix("main")).toBe("MSW");
    expect(storeItemCodePrefix("bev")).toBe("BVW");
    expect(storeItemCodePrefix("eng")).toBe("ENW");
    expect(storeDisplayName("main")).toBe("Main Store");

    const parsedMain = parseLocationsSelection("Kitchen & Security & Gudang Baru", getStoreLocations("main"));
    expect(parsedMain).toEqual({ selected: ["Kitchen", "Security"], custom: "Gudang Baru" });

    const mainItem = validateWebStockItem(
      {
        periodMonth: "2026-12-01",
        itemCode: "",
        itemName: "Minyak Goreng 2L",
        unit: "Pouch",
        stockAwal: 10,
        averagePrice: 35000,
      },
      new Set(),
      storeItemCodePrefix("main"),
    );
    expect(mainItem.error).toBeNull();
    expect(mainItem.item?.itemCode).toBe("MSW-MINYAK-GORENG");
  });

  it("hanya menyalin stok akhir dari bulan sheet ke bulan web transisi dan mempertahankan barang manual web", () => {
    expect(
      findSheetToWebTransitions([
        { period_month: "2026-11-01", input_mode: "sheet" },
        { period_month: "2026-12-01", input_mode: "web" },
        { period_month: "2027-01-01", input_mode: "web" },
      ]),
    ).toEqual([{ sourceMonth: "2026-11-01", targetMonth: "2026-12-01" }]);

    const plan = planOpeningStockCarryOver(
      [
        {
          row_no: 1,
          item_code: "2200003",
          item_name: "Air Mineral 600 Ml",
          unit: "Carton",
          content: null,
          stock_akhir: 25,
          average_price: 1400,
          last_price: 1450,
        },
        {
          row_no: 2,
          item_code: "3304000",
          item_name: "Barang Sama",
          unit: "Pcs",
          content: null,
          stock_akhir: 10,
          average_price: 500,
          last_price: 500,
        },
        {
          row_no: 3,
          item_code: "9900111",
          item_name: "Barang Baru Akhir Nov",
          unit: "Pcs",
          content: null,
          stock_akhir: 8,
          average_price: 2000,
          last_price: 2000,
        },
      ],
      [
        {
          id: "id-1",
          row_no: 1,
          item_code: "2200003",
          stock_awal: 21,
          average_price: 1354,
          last_price: 1354,
          version: 2,
        },
        {
          id: "id-2",
          row_no: 2,
          item_code: "3304000",
          stock_awal: 10,
          average_price: 500,
          last_price: 500,
          version: 1,
        },
        {
          id: "id-web-only",
          row_no: 3,
          item_code: "HKW-MANUAL-DES",
          stock_awal: 5,
          average_price: 1000,
          last_price: null,
          version: 1,
        },
      ],
    );

    // 2200003 diperbarui (stok awal 21 -> 25, version 2 -> 3), 3304000 tidak berubah, HKW-MANUAL-DES tidak disentuh
    expect(plan.updates).toEqual([
      {
        id: "id-1",
        item_code: "2200003",
        stock_awal: 25,
        average_price: 1400,
        last_price: 1450,
        version: 3,
      },
    ]);
    // 9900111 masuk sebagai insert baru dengan row_no berlanjut (4)
    expect(plan.inserts).toEqual([
      {
        row_no: 4,
        item_code: "9900111",
        item_name: "Barang Baru Akhir Nov",
        unit: "Pcs",
        content: null,
        stock_awal: 8,
        average_price: 2000,
        last_price: 2000,
      },
    ]);
  });

  it("menentukan divisi mana saja yang perlu dibuka otomatis untuk bulan berjalan", () => {
    expect(
      findStoresNeedingAutoOpen(
        [
          { store: "hk", months: ["2026-12-01", "2026-11-01"], schemaReady: true },
          { store: "main", months: ["2026-11-01"], schemaReady: true },
          { store: "bev", months: ["2026-11-01"], schemaReady: true },
          { store: "eng", months: [], schemaReady: true },
        ],
        "2026-12-01",
      ),
    ).toEqual({ targetMonth: "2026-12-01", stores: ["main", "bev"] });

    expect(
      findStoresNeedingAutoOpen(
        [
          { store: "hk", months: ["2026-12-01"], schemaReady: true },
          { store: "main", months: ["2026-12-01"], schemaReady: true },
        ],
        "2026-12-01",
      ),
    ).toEqual({ targetMonth: null, stores: [] });
  });
});
