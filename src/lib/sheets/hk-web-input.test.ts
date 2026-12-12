import { describe, expect, it } from "vitest";
import {
  addDaysIso,
  buildHkMonthlyCsv,
  computeItemPreviewStock,
  computeStockPeriodWindow,
  findSheetToWebTransitions,
  findStoresNeedingAutoOpen,
  findVhpInDuplicateCandidates,
  findVhpOutDuplicateCandidates,
  findVhpTransferDuplicateCandidates,
  formatLocationsSelection,
  generateWebItemCode,
  getStoreLocations,
  getTransferDestinations,
  HK_WEB_LOCATIONS,
  isOutletWebStore,
  isWebStockStore,
  monthEndIso,
  paginateItems,
  parseLocationsSelection,
  planOpeningStockCarryOver,
  previousMonthEndLabel,
  shiftDateWithinMonth,
  sortHkItemsForInput,
  stockDayView,
  STOCK_BACKDATE_GRACE_DAYS,
  STOCK_INPUT_OPEN_FROM,
  storeDisplayName,
  storeItemCodePrefix,
  suggestNextWebMonth,
  TRANSFER_DESTINATION_STORES,
  validateDailyMovementBatch,
  validateDailyMovementDateWindow,
  validateStockPeriodNotLocked,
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
    // Bulan masa depan (Januari 2027 saat hari ini 3 Des 2026) wajib ditolak
    expect(computeStockPeriodWindow("2027-01-01", "2026-12-03")).toMatchObject({
      isFutureMonth: true,
      periodLocked: false,
      inputMinDate: null,
      inputMaxDate: null,
    });
    expect(validateStockPeriodNotLocked("2027-01-01", "2026-12-03")).toMatch(/belum memasuki bulan berjalan/i);
  });
});

describe("validateDailyMovementBatch", () => {
  const allowed = new Set(["2200003", "3304051"]);

  it("menerima batch masuk dan keluar yang valid serta menormalisasi nilai dan batas panjang catatan", () => {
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

    const tooLongNote = validateDailyMovementBatch(
      "2026-12-01",
      [{ itemCode: "2200003", qtyIn: 5, qtyOut: 0, location: "", note: "a".repeat(201) }],
      allowed,
    );
    expect(tooLongNote.error).toMatch(/maksimal 200/i);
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
    // Bulan masa depan (Januari 2027 saat hari ini 3 Des 2026) wajib ditolak
    expect(computeStockPeriodWindow("2027-01-01", "2026-12-03")).toMatchObject({
      isFutureMonth: true,
      periodLocked: false,
      inputMinDate: null,
      inputMaxDate: null,
    });
    expect(validateStockPeriodNotLocked("2027-01-01", "2026-12-03")).toMatch(/belum memasuki bulan berjalan/i);
  });
});

describe("validateWebStockItem, suggestNextWebMonth, preview & CSV", () => {
  it("membuat kode otomatis yang rapi bila kode barang dikosongkan, membatasi panjang catatan, dan menolak harga negatif", () => {
    const code = generateWebItemCode("Sabun Cair Kamar", new Set());
    expect(code).toMatch(/^HKW-[A-Z0-9-]+$/);

    const okWithoutNote = validateWebStockItem({
      periodMonth: "2026-12-01",
      itemCode: "",
      itemName: "Sabun Cair Kamar",
      unit: "Botol",
      stockAwal: 12,
      averagePrice: 15000,
    });
    expect(okWithoutNote.error).toBeNull();
    expect(okWithoutNote.item?.itemCode).toMatch(/^HKW-/);
    expect(okWithoutNote.item?.stockAwal).toBe(12);
    expect(okWithoutNote.item?.changeNote).toBeNull();

    const tooLongCreateNote = validateWebStockItem({
      periodMonth: "2026-12-01",
      itemCode: "",
      itemName: "Sabun Cair Kamar",
      unit: "Botol",
      stockAwal: 12,
      averagePrice: 15000,
      changeNote: "a".repeat(301),
    });
    expect(tooLongCreateNote.error).toMatch(/maksimal 300/i);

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

  it("menyarankan bulan berjalan (Desember 2026) ketika hanya November 2026 yang tersedia, dan mengembalikan null bila daftar bulan kosong", () => {
    expect(suggestNextWebMonth(["2026-11-01"], "2026-12-01")).toBe("2026-12-01");
    expect(suggestNextWebMonth(["2026-12-01", "2026-11-01"], "2026-12-15")).toBeNull();
    expect(suggestNextWebMonth([], "2026-12-03")).toBeNull();
  });

  it("mengurutkan barang menurut nomor baris daftar stok pemilik (urutan PDF), termasuk barang bersisa 0", () => {
    const sorted = sortHkItemsForInput([
      { item_name: "Sabun", stock_akhir: 0, row_no: 3 },
      { item_name: "Dental Kit", stock_akhir: 12, row_no: 1 },
      { item_name: "Air Mineral", stock_akhir: 5, row_no: 4 },
      { item_name: "Amplop", stock_akhir: null, row_no: 2 },
    ]);
    expect(sorted.map((x) => x.item_name)).toEqual(["Dental Kit", "Amplop", "Sabun", "Air Mineral"]);
  });

  it("barang tanpa nomor baris ditaruh sesudah barang bernomor, urut A-Z", () => {
    const sorted = sortHkItemsForInput([
      { item_name: "Zeta", stock_akhir: 1, row_no: null },
      { item_name: "Beta", stock_akhir: 0, row_no: 2 },
      { item_name: "Alfa", stock_akhir: 4 },
    ]);
    expect(sorted.map((x) => x.item_name)).toEqual(["Beta", "Alfa", "Zeta"]);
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

  it("menghasilkan CSV bulanan UTF-8 BOM yang valid untuk diunduh ke Excel (termasuk kolom In Transfer & Transfer Out)", () => {
    const csv = buildHkMonthlyCsv([
      {
        period_month: "2026-12-01",
        item_code: "2200003",
        item_name: 'Air Mineral "600 Ml"',
        unit: "Carton",
        stock_awal: 21,
        total_in: 10,
        total_transfer_in: 3,
        total_out: 4,
        total_transfer_out: 2,
        stock_akhir: 28,
        average_price: 1354,
        stock_value: 37912,
      },
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Kode Barang,Nama Barang,Satuan,Stok Awal,Masuk,In Transfer,Keluar,Transfer Out,Stok Akhir,Harga Rata-rata,Nilai Stok");
    expect(csv).toContain('2200003,"Air Mineral ""600 Ml""",Carton,21,10,3,4,2,28,1354,37912');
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
        changeNote: "Tambah stok perdana Main Store",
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

  it("menolak stok awal negatif dan mewajibkan catatan alasan pada mode edit/opname", () => {
    const negStock = validateWebStockItem({
      periodMonth: "2026-12-01",
      itemCode: "2200003",
      itemName: "Air Mineral 600 Ml",
      unit: "Carton",
      stockAwal: -5,
      averagePrice: 1354,
      mode: "update",
      changeNote: "Opname",
    });
    expect(negStock.error).toMatch(/tidak boleh negatif/i);

    const missingNote = validateWebStockItem({
      periodMonth: "2026-12-01",
      itemCode: "2200003",
      itemName: "Air Mineral 600 Ml",
      unit: "Carton",
      stockAwal: 25,
      averagePrice: 1354,
      mode: "update",
      changeNote: " ",
    });
    expect(missingNote.error).toMatch(/alasan perubahan wajib diisi/i);

    const validEdit = validateWebStockItem({
      periodMonth: "2026-12-01",
      itemCode: "2200003",
      itemName: "Air Mineral 600 Ml",
      unit: "Carton",
      stockAwal: 25,
      averagePrice: 1354,
      expectedVersion: 1,
      mode: "update",
      changeNote: "Hasil stock opname fisik 2 Des",
    });
    expect(validEdit.error).toBeNull();
    expect(validEdit.item?.mode).toBe("update");
    expect(validEdit.item?.changeNote).toBe("Hasil stock opname fisik 2 Des");
  });

  it("melindungi barang terkunci opname manual dan tidak membangkitkan barang yang sudah dihapus saat carry-over sheet", () => {
    const plan = planOpeningStockCarryOver(
      [
        {
          row_no: 1,
          item_code: "2200003",
          item_name: "Air Mineral 600 Ml",
          unit: "Carton",
          content: null,
          stock_akhir: 21,
          average_price: 1354,
          last_price: 1354,
        },
        {
          row_no: 2,
          item_code: "3304000",
          item_name: "Amplop Dihapus",
          unit: "Pcs",
          content: null,
          stock_akhir: 5,
          average_price: 500,
          last_price: 500,
        },
      ],
      [
        {
          id: "id-locked",
          row_no: 1,
          item_code: "2200003",
          stock_awal: 30,
          average_price: 1500,
          last_price: 1500,
          version: 3,
          opening_locked: true,
        },
      ],
      new Set(["3304000"]),
    );

    expect(plan.updates).toEqual([]);
    expect(plan.inserts).toEqual([]);
  });

  it("memisahkan kunci stok awal (opening_locked) dan kunci harga (price_locked) secara independen saat carry-over", () => {
    const plan = planOpeningStockCarryOver(
      [
        {
          row_no: 1,
          item_code: "PRICE-ONLY",
          item_name: "Kopi Sachet",
          unit: "Pack",
          content: null,
          stock_akhir: 40,
          average_price: 9000,
          last_price: 9200,
        },
        {
          row_no: 2,
          item_code: "OPEN-ONLY",
          item_name: "Gula Pasir",
          unit: "Kg",
          content: null,
          stock_akhir: 15,
          average_price: 18500,
          last_price: 19000,
        },
      ],
      [
        {
          id: "id-price-locked",
          row_no: 1,
          item_code: "PRICE-ONLY",
          stock_awal: 35,
          average_price: 11000,
          last_price: 11000,
          version: 2,
          opening_locked: false,
          price_locked: true,
        },
        {
          id: "id-open-locked",
          row_no: 2,
          item_code: "OPEN-ONLY",
          stock_awal: 20,
          average_price: 17000,
          last_price: 17000,
          version: 4,
          opening_locked: true,
          price_locked: false,
        },
      ],
    );

    expect(plan.updates).toEqual([
      {
        id: "id-price-locked",
        item_code: "PRICE-ONLY",
        stock_awal: 40,
        average_price: 11000,
        last_price: 11000,
        version: 3,
      },
      {
        id: "id-open-locked",
        item_code: "OPEN-ONLY",
        stock_awal: 20,
        average_price: 18500,
        last_price: 19000,
        version: 5,
      },
    ]);
    expect(plan.inserts).toEqual([]);
  });

  it("menerapkan masa tenggang (grace period) backdate 3 hari dan penguncian akhir periode secara presisi", () => {
    expect(STOCK_BACKDATE_GRACE_DAYS).toBe(3);
    expect(addDaysIso("2026-12-31", 3)).toBe("2027-01-03");
    expect(monthEndIso("2026-12-01")).toBe("2026-12-31");
    expect(monthEndIso("2028-02-01")).toBe("2028-02-29");
    expect(monthEndIso("2027-02-01")).toBe("2027-02-28");

    // Pertengahan bulan (10 Des): backdate 3 hari (7..10 Des), hari ke-4 (6 Des) & besok (11 Des) ditolak
    const mid = computeStockPeriodWindow("2026-12-01", "2026-12-10", 3, null);
    expect(mid).toMatchObject({
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
      graceDeadline: "2027-01-03",
      locksOn: "2027-01-04",
      periodLocked: false,
      inEndOfPeriodGrace: false,
      inputMinDate: "2026-12-07",
      inputMaxDate: "2026-12-10",
      defaultDate: "2026-12-10",
    });
    expect(validateDailyMovementDateWindow("2026-12-10", "2026-12-10", 3, null)).toBeNull();
    expect(validateDailyMovementDateWindow("2026-12-07", "2026-12-10", 3, null)).toBeNull();
    expect(validateDailyMovementDateWindow("2026-12-06", "2026-12-10", 3, null)).toMatch(/masa tenggang backdate 3 hari/i);
    expect(validateDailyMovementDateWindow("2026-12-11", "2026-12-10")).toMatch(/tidak boleh melebihi hari ini/i);

    // Awal bulan berjalan (3 Des): batas bawah terjepit ke 1 Des (awal bulan web)
    const early = computeStockPeriodWindow("2026-12-01", "2026-12-03");
    expect(early.inputMinDate).toBe("2026-12-01");
    expect(early.inputMaxDate).toBe("2026-12-03");

    // Masa tenggang tutup periode (2 Jan 2027 untuk Des 2026): 30-31 Des masih terbuka
    const rollover = computeStockPeriodWindow("2026-12-01", "2027-01-02", 3, null);
    expect(rollover.periodLocked).toBe(false);
    expect(rollover.inEndOfPeriodGrace).toBe(true);
    expect(rollover.inputMinDate).toBe("2026-12-30");
    expect(rollover.inputMaxDate).toBe("2026-12-31");
    expect(rollover.defaultDate).toBe("2026-12-31");
    expect(validateStockPeriodNotLocked("2026-12-01", "2027-01-03")).toBeNull();

    // Hari ke-4 bulan berikutnya (4 Jan 2027): Des 2026 terkunci otomatis
    const locked = computeStockPeriodWindow("2026-12-01", "2027-01-04");
    expect(locked.periodLocked).toBe(true);
    expect(locked.inEndOfPeriodGrace).toBe(false);
    expect(locked.inputMinDate).toBeNull();
    expect(locked.inputMaxDate).toBeNull();
    expect(validateStockPeriodNotLocked("2026-12-01", "2027-01-04")).toMatch(/sudah terkunci/i);

    // Tahun kabisat Feb 2028: 3 Mar 2028 masih terbuka untuk 29 Feb, 4 Mar 2028 terkunci
    expect(computeStockPeriodWindow("2028-02-01", "2028-03-03")).toMatchObject({
      periodLocked: false,
      inEndOfPeriodGrace: true,
      inputMinDate: "2028-02-29",
      inputMaxDate: "2028-02-29",
    });
    expect(computeStockPeriodWindow("2028-02-01", "2028-03-04").periodLocked).toBe(true);
    // Bulan masa depan (Januari 2027 saat hari ini 3 Des 2026) wajib ditolak
    expect(computeStockPeriodWindow("2027-01-01", "2026-12-03")).toMatchObject({
      isFutureMonth: true,
      periodLocked: false,
      inputMinDate: null,
      inputMaxDate: null,
    });
    expect(validateStockPeriodNotLocked("2027-01-01", "2026-12-03")).toMatch(/belum memasuki bulan berjalan/i);
  });
});

describe("stockDayView: buka tanggal lama untuk dilihat, input tetap 3 hari", () => {
  it("bulan berjalan: navigasi dari tanggal 1 sampai hari ini, input hanya hari ini - 3 hari", () => {
    const win = computeStockPeriodWindow("2026-12-01", "2026-12-08", 3, null);
    expect(stockDayView(win, "2026-12-02")).toEqual({ viewMinDate: "2026-12-01", viewMaxDate: "2026-12-08", canInput: false });
    expect(stockDayView(win, "2026-12-05").canInput).toBe(true);
    expect(stockDayView(win, "2026-12-08").canInput).toBe(true);
  });

  it("bulan terkunci: semua tanggal bulan itu bisa dibuka, tidak ada yang bisa diisi", () => {
    const win = computeStockPeriodWindow("2026-11-01", "2026-12-08");
    expect(stockDayView(win, "2026-11-15")).toEqual({ viewMinDate: "2026-11-01", viewMaxDate: "2026-11-30", canInput: false });
  });
});

describe("Pembukaan input Desember 2026 (pemilik 11 Des 2026)", () => {
  it("input boleh mundur sampai 1 Des 2026 selama Desember belum tutup buku", () => {
    expect(STOCK_INPUT_OPEN_FROM).toBe("2026-12-01");
    const win = computeStockPeriodWindow("2026-12-01", "2026-12-11");
    expect(win.inputMinDate).toBe("2026-12-01");
    expect(win.inputMaxDate).toBe("2026-12-11");
    expect(stockDayView(win, "2026-12-02").canInput).toBe(true);
    expect(validateDailyMovementDateWindow("2026-12-01", "2026-12-11")).toBeNull();
    expect(validateDailyMovementDateWindow("2026-11-30", "2026-12-11")).toMatch(/paling lama 01\/12\/2026/);
    expect(validateDailyMovementDateWindow("2026-12-12", "2026-12-11")).toMatch(/tidak boleh melebihi hari ini/i);
  });

  it("masih berlaku selama masa tutup buku Desember (s.d. 3 Jan 2027)", () => {
    expect(computeStockPeriodWindow("2026-12-01", "2027-01-03").inputMinDate).toBe("2026-12-01");
    expect(validateDailyMovementDateWindow("2026-12-01", "2027-01-03")).toBeNull();
  });

  it("sesudah Desember terkunci, aturan 3 hari kembali otomatis", () => {
    expect(computeStockPeriodWindow("2026-12-01", "2027-01-04").periodLocked).toBe(true);
    expect(computeStockPeriodWindow("2027-01-01", "2027-01-10").inputMinDate).toBe("2027-01-07");
    expect(validateDailyMovementDateWindow("2027-01-06", "2027-01-10")).toMatch(/masa tenggang backdate 3 hari/i);
    expect(validateDailyMovementDateWindow("2026-12-20", "2027-01-04")).toMatch(/masa tenggang backdate 3 hari/i);
  });

  it("tetap selaras dengan definisi _stock_earliest_input_date di migrasi terbaru", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(process.cwd(), "supabase/migrations");
    const files = readdirSync(dir)
      .filter((f) => /^\d{4}_.*\.sql$/.test(f))
      .sort()
      .reverse();
    const latestSql = files
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .find((s) => s.includes("create or replace function public._stock_earliest_input_date("));
    expect(latestSql).toBeDefined();
    expect(latestSql).toContain(`date '${STOCK_INPUT_OPEN_FROM}'`);
    expect(latestSql).toContain("set search_path = ''");
  });
});

describe("Transfer 19 divisi aktif & Anti-dobel Opsi A (findVhpInDuplicateCandidates)", () => {
  it("TRANSFER_DESTINATION_STORES memuat tepat 19 divisi aktif tanpa bev, dan getTransferDestinations mengecualikan divisi asal", () => {
    expect(TRANSFER_DESTINATION_STORES).toHaveLength(19);
    expect(TRANSFER_DESTINATION_STORES).not.toContain("bev");
    const fromHk = getTransferDestinations("hk");
    expect(fromHk).toHaveLength(18);
    expect(fromHk).not.toContain("hk");
    expect(fromHk).not.toContain("bev");
    expect(isOutletWebStore("sg_food")).toBe(true);
    expect(isOutletWebStore("hk")).toBe(false);
  });

  it("memvalidasi movementKind pada validateDailyMovementBatch dan menolak jenis transfer/VHP lewat jalur input harian", () => {
    const allowed = new Set(["1100005"]);
    const okManualIn = validateDailyMovementBatch(
      "2026-12-08",
      [{ itemCode: "1100005", qtyIn: 5, qtyOut: 0, location: "", movementKind: "in_manual" }],
      allowed,
    );
    expect(okManualIn.error).toBeNull();
    expect(okManualIn.entries[0].movementKind).toBe("in_manual");

    const badVhpSpoof = validateDailyMovementBatch(
      "2026-12-08",
      [{ itemCode: "1100005", qtyIn: 5, qtyOut: 0, location: "", movementKind: "in_vhp" }],
      allowed,
    );
    expect(badVhpSpoof.error).toMatch(/jenis transaksi/i);
  });

  it("mendeteksi kandidat dobel exact (tanggal & qty sama) dan similar (+-1 hari / qty beda), serta melewati yang sudah dicocokkan atau > 1 hari", () => {
    const vhpRows = [
      {
        id: "vhp-1",
        item_code: "1100005",
        movement_date: "2026-12-08",
        qty_in: 10,
        movement_kind: "in_vhp" as const,
        vhp_doc_no: "I261208001",
        vhp_supplier: "CASH ANYER",
      },
      {
        id: "vhp-2",
        item_code: "2200004",
        movement_date: "2026-12-07",
        qty_in: 12,
        movement_kind: "in_vhp" as const,
        vhp_doc_no: "I261207002",
        vhp_supplier: "SUPPLIER AIR",
      },
      {
        id: "vhp-claimed",
        item_code: "3304001",
        movement_date: "2026-12-08",
        qty_in: 5,
        movement_kind: "in_vhp" as const,
        vhp_doc_no: "I261208009",
        vhp_supplier: "SUPPLIER SABUN",
      },
    ];
    const manualRows = [
      // Exact match (tanggal & qty persis sama)
      { id: "man-exact", item_code: "1100005", movement_date: "2026-12-08", qty_in: 10, movement_kind: "in_manual" as const },
      // Similar match (tanggal sama, qty beda)
      { id: "man-diff-qty", item_code: "1100005", movement_date: "2026-12-08", qty_in: 8, movement_kind: "in_manual" as const },
      // Similar match (selisih 1 hari)
      { id: "man-next-day", item_code: "2200004", movement_date: "2026-12-08", qty_in: 12, movement_kind: "in_manual" as const },
      // Terlalu jauh (selisih 2 hari -> tidak dianggap dobel)
      { id: "man-far", item_code: "1100005", movement_date: "2026-12-06", qty_in: 10, movement_kind: "in_manual" as const },
      // Sudah direkonsiliasi -> dilewati, dan vhp-claimed tidak boleh dipakai ulang untuk menandai pembelian tunai kedua
      {
        id: "man-reconciled",
        item_code: "3304001",
        movement_date: "2026-12-08",
        qty_in: 5,
        movement_kind: "in_manual" as const,
        reconciled_by_movement_id: "vhp-claimed",
      },
      {
        id: "man-second-cash-buy",
        item_code: "3304001",
        movement_date: "2026-12-08",
        qty_in: 5,
        movement_kind: "in_manual" as const,
      },
    ];

    const matches = findVhpInDuplicateCandidates(manualRows, vhpRows);
    expect(matches["man-exact"]).toMatchObject({ matchKind: "exact", vhpMovementId: "vhp-1", vhpDocNo: "I261208001" });
    expect(matches["man-diff-qty"]).toMatchObject({ matchKind: "similar", vhpMovementId: "vhp-1" });
    expect(matches["man-next-day"]).toMatchObject({ matchKind: "similar", vhpMovementId: "vhp-2" });
    expect(matches["man-far"]).toBeUndefined();
    expect(matches["man-reconciled"]).toBeUndefined();
    expect(matches["man-second-cash-buy"]).toBeUndefined();
  });

  it("findVhpOutDuplicateCandidates mendeteksi exact & similar (+-1 hari) sesama bulan, dan melewati lintas bulan / > 1 hari / transfer / sudah dicocokkan", () => {
    const vhpOutRows = [
      {
        id: "vhp-out-1",
        item_code: "1100013",
        movement_date: "2026-12-08",
        qty_out: 2.5,
        location: "POS Sunset Grill",
        movement_kind: "out_vhp" as const,
      },
      {
        id: "vhp-out-2",
        item_code: "2201135",
        movement_date: "2026-12-07",
        qty_out: 1,
        location: "POS d'Bar Karaoke & DBC",
        movement_kind: "out_vhp" as const,
      },
      {
        id: "vhp-out-nov",
        item_code: "1100013",
        movement_date: "2026-11-30",
        qty_out: 3,
        location: "POS Sunset Grill",
        movement_kind: "out_vhp" as const,
      },
      {
        id: "vhp-out-claimed",
        item_code: "1107003",
        movement_date: "2026-12-08",
        qty_out: 1.5,
        location: "POS d'Bistro",
        movement_kind: "out_vhp" as const,
      },
    ];

    const manualOutRows = [
      { id: "mo-exact", item_code: "1100013", movement_date: "2026-12-08", qty_out: 2.5, movement_kind: "out_sales" as const },
      { id: "mo-diff-qty", item_code: "1100013", movement_date: "2026-12-08", qty_out: 2, movement_kind: "out_usage" as const },
      { id: "mo-next-day", item_code: "2201135", movement_date: "2026-12-08", qty_out: 1, movement_kind: "legacy" as const },
      // Lintas bulan (30 Nov vs 1 Des, selisih 1 hari namun beda bulan -> RPC akan tolak RECONCILE_MONTH_MISMATCH)
      { id: "mo-cross-month", item_code: "1100013", movement_date: "2026-12-01", qty_out: 3, movement_kind: "out_sales" as const },
      // Terlalu jauh (> 1 hari)
      { id: "mo-far", item_code: "1100013", movement_date: "2026-12-05", qty_out: 2.5, movement_kind: "out_sales" as const },
      // Transfer keluar tidak boleh dianggap duplikat OUT kasir
      { id: "mo-transfer", item_code: "1100013", movement_date: "2026-12-08", qty_out: 2.5, movement_kind: "transfer_out" as const },
      // Baris campuran qty_in > 0 & qty_out > 0 ditolak RPC
      { id: "mo-mixed", item_code: "1100013", movement_date: "2026-12-08", qty_in: 1, qty_out: 2.5, movement_kind: "legacy" as const },
      // Sudah direkonsiliasi -> dilewati & mengklaim vhp-out-claimed
      {
        id: "mo-reconciled",
        item_code: "1107003",
        movement_date: "2026-12-08",
        qty_out: 1.5,
        movement_kind: "out_sales" as const,
        reconciled_by_movement_id: "vhp-out-claimed",
      },
      { id: "mo-second-usage", item_code: "1107003", movement_date: "2026-12-08", qty_out: 1.5, movement_kind: "out_usage" as const },
    ];

    const outMatches = findVhpOutDuplicateCandidates(manualOutRows, vhpOutRows);
    expect(outMatches["mo-exact"]).toMatchObject({
      matchKind: "exact",
      vhpMovementId: "vhp-out-1",
      vhpQty: 2.5,
      vhpLocation: "POS Sunset Grill",
    });
    expect(outMatches["mo-diff-qty"]).toMatchObject({ matchKind: "similar", vhpMovementId: "vhp-out-1" });
    expect(outMatches["mo-next-day"]).toMatchObject({ matchKind: "similar", vhpMovementId: "vhp-out-2" });
    expect(outMatches["mo-cross-month"]).toBeUndefined();
    expect(outMatches["mo-far"]).toBeUndefined();
    expect(outMatches["mo-transfer"]).toBeUndefined();
    expect(outMatches["mo-mixed"]).toBeUndefined();
    expect(outMatches["mo-reconciled"]).toBeUndefined();
    expect(outMatches["mo-second-usage"]).toBeUndefined();
  });

  it("findVhpTransferDuplicateCandidates mendeteksi exact & similar (+-1 hari) untuk bulan/gudang/barang sama dan melewati lintas bulan/tujuan/dibatalkan/sudah cocok", () => {
    const vhpTransfers = [
      {
        id: "vtr-1",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "sg_food" as const,
        item_code: "1100005",
        qty: 5,
        doc_no: "T261208001",
        status: "posted" as const,
        source: "vhp_sync" as const,
      },
      {
        id: "vtr-2",
        period_month: "2026-12-01",
        transfer_date: "2026-12-07",
        from_store: "main" as const,
        to_store: "hk" as const,
        item_code: "3304051",
        qty: 10,
        doc_no: "T261207002",
        status: "posted" as const,
        source: "vhp_sync" as const,
      },
      {
        id: "vtr-nov",
        period_month: "2026-11-01",
        transfer_date: "2026-11-30",
        from_store: "main" as const,
        to_store: "sg_food" as const,
        item_code: "1100005",
        qty: 5,
        doc_no: "T261130001",
        status: "posted" as const,
        source: "vhp_sync" as const,
      },
      {
        id: "vtr-claimed",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1100001",
        qty: 3,
        doc_no: "T261208009",
        status: "posted" as const,
        source: "vhp_sync" as const,
      },
    ];

    const manualTransfers = [
      // Exact match
      {
        id: "mtr-exact",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "sg_food" as const,
        item_code: "1100005",
        qty: 5,
        status: "posted" as const,
        source: "web_manual" as const,
      },
      // Similar (qty berbeda pada hari sama)
      {
        id: "mtr-diff-qty",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "sg_food" as const,
        item_code: "1100005",
        qty: 4,
        status: "posted" as const,
        source: "web_manual" as const,
      },
      // Similar (selisih 1 hari)
      {
        id: "mtr-next-day",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "hk" as const,
        item_code: "3304051",
        qty: 10,
        status: "posted" as const,
        source: "web_manual" as const,
      },
      // Beda departemen tujuan -> tidak cocok
      {
        id: "mtr-diff-dest",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "bistro" as const,
        item_code: "1100005",
        qty: 5,
        status: "posted" as const,
        source: "web_manual" as const,
      },
      // Lintas bulan (30 Nov vs 1 Des) -> tidak cocok
      {
        id: "mtr-cross-month",
        period_month: "2026-12-01",
        transfer_date: "2026-12-01",
        from_store: "main" as const,
        to_store: "sg_food" as const,
        item_code: "1100005",
        qty: 5,
        status: "posted" as const,
        source: "web_manual" as const,
      },
      // Terlalu jauh (>1 hari) -> tidak cocok
      {
        id: "mtr-far",
        period_month: "2026-12-01",
        transfer_date: "2026-12-05",
        from_store: "main" as const,
        to_store: "sg_food" as const,
        item_code: "1100005",
        qty: 5,
        status: "posted" as const,
        source: "web_manual" as const,
      },
      // Dibatalkan -> diabaikan
      {
        id: "mtr-cancelled",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "sg_food" as const,
        item_code: "1100005",
        qty: 5,
        status: "cancelled" as const,
        source: "web_manual" as const,
      },
      // Sudah direkonsiliasi -> dilewati & mengklaim vtr-claimed sehingga transfer manual kedua tidak ditandai dobel
      {
        id: "mtr-reconciled",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1100001",
        qty: 3,
        status: "posted" as const,
        source: "web_manual" as const,
        reconciled_by_transfer_id: "vtr-claimed",
      },
      {
        id: "mtr-second-legit",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1100001",
        qty: 3,
        status: "posted" as const,
        source: "web_manual" as const,
      },
    ];

    const matches = findVhpTransferDuplicateCandidates(manualTransfers, vhpTransfers);
    expect(matches["mtr-exact"]).toMatchObject({
      matchKind: "exact",
      vhpTransferId: "vtr-1",
      vhpDocNo: "T261208001",
      vhpQty: 5,
    });
    expect(matches["mtr-diff-qty"]).toMatchObject({ matchKind: "similar", vhpTransferId: "vtr-1" });
    expect(matches["mtr-next-day"]).toMatchObject({ matchKind: "similar", vhpTransferId: "vtr-2", vhpDocNo: "T261207002" });
    expect(matches["mtr-diff-dest"]).toBeUndefined();
    expect(matches["mtr-cross-month"]).toBeUndefined();
    expect(matches["mtr-far"]).toBeUndefined();
    expect(matches["mtr-cancelled"]).toBeUndefined();
    expect(matches["mtr-reconciled"]).toBeUndefined();
    expect(matches["mtr-second-legit"]).toBeUndefined();
  });
});
