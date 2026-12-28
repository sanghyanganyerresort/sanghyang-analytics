import { describe, expect, it } from "vitest";
import {
  addDaysIso,
  buildHkMonthlyCsv,
  buildItemAutoNoteEntriesForDate,
  buildItemAutoNotesForDate,
  buildStoreMutationTimeline,
  cleanTransferNote,
  computeItemPreviewStock,
  computeOutgoingDay1To8Discrepancies,
  computeStockPeriodWindow,
  findSheetToWebTransitions,
  findStoresNeedingAutoOpen,
  findVhpInDuplicateCandidates,
  findVhpOutDuplicateCandidates,
  findVhpTransferDuplicateCandidates,
  formatLocationsSelection,
  formatStockActorLabel,
  generateWebItemCode,
  getStoreLocations,
  getTransferDestinations,
  HK_WEB_LOCATIONS,
  isOutletWebStore,
  isVhpAutoSyncPeriodOpen,
  isWebStockStore,
  monthEndIso,
  paginateItems,
  parseLocationsSelection,
  planOpeningStockCarryOver,
  previousMonthEndLabel,
  selectEffectivePostedDay1To8Transfers,
  shiftDateWithinMonth,
  sortHkItemsForInput,
  stockDayView,
  STOCK_BACKDATE_GRACE_DAYS,
  VHP_AUTO_SYNC_GRACE_DAYS,
  STOCK_INPUT_OPEN_FROM,
  storeDisplayName,
  storeItemCodePrefix,
  suggestNextWebMonth,
  supportsManualInColumn,
  supportsManualOutColumn,
  supportsSemiFinishedSection,
  MANUAL_OUT_ALLOWED_STORES,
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

  it("menghasilkan CSV bulanan UTF-8 BOM yang valid untuk diunduh ke Excel (termasuk kolom Ingoing & Outgoing)", () => {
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
    expect(csv).toContain("Kode Barang,Nama Barang,Satuan,Stok Awal,Masuk,Ingoing,Keluar,Outgoing,Stok Akhir,Harga Rata-rata,Nilai Stok");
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

  it("membuka backdate tanpa batas hari untuk periode berjalan/lampau, tetap menolak masa depan, dan menjaga isVhpAutoSyncPeriodOpen (+8 hari & activeVhpInventoryPeriodMonth) untuk sync latar belakang", () => {
    expect(VHP_AUTO_SYNC_GRACE_DAYS).toBe(8);
    expect(STOCK_BACKDATE_GRACE_DAYS).toBe(8);
    expect(addDaysIso("2026-12-31", 8)).toBe("2027-01-08");
    expect(monthEndIso("2026-12-01")).toBe("2026-12-31");
    expect(monthEndIso("2028-02-01")).toBe("2028-02-29");
    expect(monthEndIso("2027-02-01")).toBe("2027-02-28");

    // Pertengahan bulan (10 Des): seluruh tanggal 1..10 Des bebas backdate, besok (11 Des) ditolak
    const mid = computeStockPeriodWindow("2026-12-01", "2026-12-10");
    expect(mid).toMatchObject({
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
      periodLocked: false,
      inEndOfPeriodGrace: false,
      inputMinDate: "2026-12-01",
      inputMaxDate: "2026-12-10",
      defaultDate: "2026-12-10",
    });
    expect(validateDailyMovementDateWindow("2026-12-10", "2026-12-10")).toBeNull();
    expect(validateDailyMovementDateWindow("2026-12-01", "2026-12-10")).toBeNull();
    expect(validateDailyMovementDateWindow("2026-11-15", "2026-12-10")).toBeNull();
    expect(validateDailyMovementDateWindow("2026-12-11", "2026-12-10")).toMatch(/tidak boleh melebihi hari ini/i);

    // Bulan lalu tetap terbuka untuk backdate pengguna (periodLocked=false)
    const pastMonth = computeStockPeriodWindow("2026-12-01", "2027-01-10");
    expect(pastMonth.periodLocked).toBe(false);
    expect(pastMonth.inputMinDate).toBe("2026-12-01");
    expect(pastMonth.inputMaxDate).toBe("2026-12-31");
    expect(pastMonth.defaultDate).toBe("2026-12-31");
    expect(validateStockPeriodNotLocked("2026-12-01", "2027-01-10")).toBeNull();

    // Sync latar belakang otomatis VHP melindungi bulan lampau mulai tgl 9 (+8 hari = tgl 1–8 sesuai ADR-015) kecuali activeVhpInventoryPeriodMonth masih terbuka
    expect(isVhpAutoSyncPeriodOpen("2026-12-01", "2027-01-04")).toBe(true);
    expect(isVhpAutoSyncPeriodOpen("2026-12-01", "2027-01-08")).toBe(true);
    expect(isVhpAutoSyncPeriodOpen("2026-12-01", "2027-01-09")).toBe(false);
    expect(isVhpAutoSyncPeriodOpen("2026-12-01", "2027-01-12", VHP_AUTO_SYNC_GRACE_DAYS, "2026-12-01")).toBe(true);
    expect(isVhpAutoSyncPeriodOpen("2026-11-01", "2027-01-12", VHP_AUTO_SYNC_GRACE_DAYS, "2026-12-01")).toBe(false);
    expect(isVhpAutoSyncPeriodOpen("2027-01-01", "2026-12-10")).toBe(false);
    expect(isVhpAutoSyncPeriodOpen("2027-02-01", "2027-01-12", VHP_AUTO_SYNC_GRACE_DAYS, "2026-12-01")).toBe(false);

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

describe("stockDayView: backdate penuh untuk bulan berjalan & bulan lalu", () => {
  it("bulan berjalan: seluruh tanggal 1 sampai hari ini bisa dibuka dan diisi", () => {
    const win = computeStockPeriodWindow("2026-12-01", "2026-12-08");
    expect(stockDayView(win, "2026-12-02")).toEqual({ viewMinDate: "2026-12-01", viewMaxDate: "2026-12-08", canInput: true });
    expect(stockDayView(win, "2026-12-05").canInput).toBe(true);
    expect(stockDayView(win, "2026-12-08").canInput).toBe(true);
  });

  it("bulan lalu mode web: semua tanggal bulan itu bisa dibuka dan diisi backdate", () => {
    const win = computeStockPeriodWindow("2026-11-01", "2026-12-08");
    expect(stockDayView(win, "2026-11-15")).toEqual({ viewMinDate: "2026-11-01", viewMaxDate: "2026-11-30", canInput: true });
  });
});

describe("Pembukaan backdate permanen tanpa batas hari (pemilik 13 Des 2026)", () => {
  it("STOCK_INPUT_OPEN_FROM dibuka permanen mulai 2000-01-01 dan tidak terkunci ulang di Januari 2027", () => {
    expect(STOCK_INPUT_OPEN_FROM).toBe("2000-01-01");
    const win = computeStockPeriodWindow("2026-12-01", "2026-12-11");
    expect(win.inputMinDate).toBe("2026-12-01");
    expect(win.inputMaxDate).toBe("2026-12-11");
    expect(stockDayView(win, "2026-12-02").canInput).toBe(true);
    expect(validateDailyMovementDateWindow("2026-12-01", "2026-12-11")).toBeNull();
    expect(validateDailyMovementDateWindow("2026-11-30", "2026-12-11")).toBeNull();
    expect(validateDailyMovementDateWindow("2026-12-12", "2026-12-11")).toMatch(/tidak boleh melebihi hari ini/i);
  });

  it("tetap terbuka di Januari 2027 tanpa mengembalikan batas 3 hari", () => {
    expect(computeStockPeriodWindow("2026-12-01", "2027-01-04").periodLocked).toBe(false);
    expect(computeStockPeriodWindow("2027-01-01", "2027-01-10").inputMinDate).toBe("2027-01-01");
    expect(validateDailyMovementDateWindow("2027-01-01", "2027-01-10")).toBeNull();
    expect(validateDailyMovementDateWindow("2026-12-20", "2027-01-04")).toBeNull();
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

describe("Aturan 13 Des 2026: kolom IN khusus Main, Barang Setengah Jadi khusus F&B, catatan log otomatis, dan lonceng Outgoing tgl 1-8", () => {
  it("supportsManualInColumn hanya true untuk main, supportsSemiFinishedSection hanya F&B, dan Main Store menempatkan Kitchen di urutan pertama", () => {
    expect(supportsManualInColumn("main")).toBe(true);
    expect(supportsManualInColumn("hk")).toBe(false);
    expect(supportsManualInColumn("eng")).toBe(false);
    expect(supportsManualInColumn("kitchen")).toBe(false);

    expect(supportsSemiFinishedSection("kitchen")).toBe(true);
    expect(supportsSemiFinishedSection("bistro")).toBe(true);
    expect(supportsSemiFinishedSection("sg_food")).toBe(true);
    expect(supportsSemiFinishedSection("sg_bev")).toBe(true);
    expect(supportsSemiFinishedSection("hk")).toBe(false);
    expect(supportsSemiFinishedSection("eng")).toBe(false);
    expect(supportsSemiFinishedSection("main")).toBe(false);
    expect(supportsSemiFinishedSection("spa")).toBe(false);

    expect(getTransferDestinations("main")[0]).toBe("kitchen");
  });

  it("buildItemAutoNotesForDate mengisi kolom Catatan otomatis dari log berjalan dan memakai jam WIB saat catatan kosong", () => {
    const notes = buildItemAutoNotesForDate(
      [
        {
          item_code: "2200003",
          movement_date: "2026-12-10",
          movement_kind: "out_usage",
          qty_out: 2,
          location: "SRD",
          note: "Restock pagi",
          created_at: "2026-12-10T02:15:00.000Z", // 09.15 WIB
        },
        {
          item_code: "2200003",
          movement_date: "2026-12-10",
          movement_kind: "out_usage",
          qty_out: 1,
          location: "BC",
          note: null,
          created_at: "2026-12-10T07:30:00.000Z", // 14.30 WIB
        },
        {
          item_code: "2200003",
          movement_date: "2026-12-10",
          movement_kind: "transfer_out",
          qty_out: 3,
          counterparty_store: "kitchen",
          note: "",
          created_at: "2026-12-10T09:05:00.000Z", // 16.05 WIB
        },
        // Beda tanggal -> dilewati
        {
          item_code: "2200003",
          movement_date: "2026-12-09",
          movement_kind: "out_usage",
          qty_out: 9,
          location: "SRD",
          created_at: "2026-12-09T03:00:00.000Z",
        },
      ],
      "2026-12-10",
    );

    expect(notes["2200003"]).toEqual([
      "OUT -2 ke SRD · Restock pagi",
      "OUT -1 ke BC · 14.30 WIB",
      "Outgoing -3 ke Kitchen · 16.05 WIB",
    ]);
  });

  it("computeOutgoingDay1To8Discrepancies diam pada tgl 1-8, memantau penuh tgl 1-31 mulai tgl >=9, menghapus kategori terbalik only_vhp, dan menyertakan penginput", () => {
    const manual = [
      { transfer_date: "2026-12-03", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1100001", item_name: "Ayam", unit: "Kg", qty: 5, created_by_username: "gita" },
      { transfer_date: "2026-12-05", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1100002", item_name: "Gula", unit: "Kg", qty: 2, created_by_username: "gita" },
      { transfer_date: "2026-12-15", from_store: "dbc" as const, to_store: "bar" as const, item_code: "2201126", item_name: "Tequila", unit: "Btl", qty: 1, created_by_username: "fadli" },
    ];
    const vhpMatch = [
      { transfer_date: "2026-12-03", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1100001", item_name: "Ayam", unit: "Kg", qty: 5 },
      { transfer_date: "2026-12-05", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1100002", item_name: "Gula", unit: "Kg", qty: 2 },
      { transfer_date: "2026-12-15", from_store: "dbc" as const, to_store: "bar" as const, item_code: "2201126", item_name: "Tequila", unit: "Btl", qty: 1 },
    ];
    const vhpDiff = [
      { transfer_date: "2026-12-03", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1100001", item_name: "Ayam", unit: "Kg", qty: 3, doc_no: "T001" },
      // Baris hanya ada di VHP (0 manual) -> WAJIB diabaikan (tidak pernah memunculkan notifikasi terbalik only_vhp)
      { transfer_date: "2026-12-06", from_store: "main" as const, to_store: "bistro" as const, item_code: "2200001", item_name: "Air", unit: "Ctn", qty: 4, doc_no: "T002" },
    ];

    expect(
      computeOutgoingDay1To8Discrepancies({ todayIso: "2026-12-08", manualTransfers: manual, vhpTransfers: vhpDiff }),
    ).toEqual([]);

    expect(
      computeOutgoingDay1To8Discrepancies({ todayIso: "2026-12-18", manualTransfers: manual, vhpTransfers: vhpMatch }),
    ).toEqual([]);

    const diffs = computeOutgoingDay1To8Discrepancies({
      todayIso: "2026-12-18",
      manualTransfers: manual,
      vhpTransfers: vhpDiff,
    });
    expect(diffs.map((d) => ({ date: d.transferDate, code: d.itemCode, kind: d.kind, diff: d.diffQty, actors: d.actorUsernames }))).toEqual([
      { date: "2026-12-03", code: "1100001", kind: "qty_mismatch", diff: 2, actors: ["gita"] },
      { date: "2026-12-05", code: "1100002", kind: "only_manual", diff: 2, actors: ["gita"] },
      { date: "2026-12-15", code: "2201126", kind: "only_manual", diff: 1, actors: ["fadli"] },
    ]);
    expect(diffs.some((d) => d.kind === "only_vhp")).toBe(false);

    const filtered = computeOutgoingDay1To8Discrepancies({
      todayIso: "2026-12-18",
      manualTransfers: manual,
      vhpTransfers: vhpDiff,
      allowedStores: new Set(["bar"]),
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].itemCode).toBe("2201126");
    expect(filtered[0].actorUsernames).toEqual(["fadli"]);
  });

  it("findVhpTransferDuplicateCandidates meredam alarm palsu kotak kuning (+-1 hari) saat total manual+vhp_sync <= vhp_transfer_staging, tetapi tetap menangkap duplikat nyata", () => {
    const manual = [
      {
        id: "m-day8",
        period_month: "2026-12-01",
        transfer_date: "2026-12-08",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1104015",
        qty: 0.5,
        source: "web_manual" as const,
        status: "posted" as const,
      },
      {
        id: "m-same-day",
        period_month: "2026-12-01",
        transfer_date: "2026-12-09",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1104019",
        qty: 1,
        source: "web_manual" as const,
        status: "posted" as const,
      },
    ];
    const vhp = [
      {
        id: "v-day9",
        period_month: "2026-12-01",
        transfer_date: "2026-12-09",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1104015",
        qty: 0.5,
        doc_no: "T261209004",
        source: "vhp_sync" as const,
        status: "posted" as const,
      },
      {
        id: "v-same-day",
        period_month: "2026-12-01",
        transfer_date: "2026-12-09",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1104019",
        qty: 1,
        doc_no: "T261209004",
        source: "vhp_sync" as const,
        status: "posted" as const,
      },
    ];
    // Staging memuat KEDUA transfer (08/12 0.5 + 09/12 0.5 = 1.0) -> manual 08/12 + vhp 09/12 = 1.0 <= 1.0 => BUKAN duplikat!
    const staged = [
      { period_month: "2026-12-01", transfer_date: "2026-12-08", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1104015", qty: 0.5 },
      { period_month: "2026-12-01", transfer_date: "2026-12-09", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1104015", qty: 0.5 },
      { period_month: "2026-12-01", transfer_date: "2026-12-09", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1104019", qty: 1 },
    ];
    const matches = findVhpTransferDuplicateCandidates(manual, vhp, staged);
    expect(matches["m-day8"]).toBeUndefined();
    expect(matches["m-same-day"]?.matchKind).toBe("exact");
  });

  it("findVhpTransferDuplicateCandidates tetap menangkap duplikat nyata (+-1 hari) meski ada transfer terdahulu yang sudah direkonsiliasi pada rute+barang sama", () => {
    const manual = [
      // Transfer tgl 2 sudah direkonsiliasi dengan v-day2 (m-day2 tidak aktif, v-day2 TETAP aktif di stok & staging)
      {
        id: "m-day2-reconciled",
        period_month: "2026-12-01",
        transfer_date: "2026-12-02",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1107782",
        qty: 10,
        source: "web_manual" as const,
        status: "posted" as const,
        reconciled_by_transfer_id: "v-day2",
      },
      // Duplikat nyata: staf menginput manual tgl 11 untuk transfer VHP tgl 10 (qty 5)
      {
        id: "m-day11-dup",
        period_month: "2026-12-01",
        transfer_date: "2026-12-11",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1107782",
        qty: 5,
        source: "web_manual" as const,
        status: "posted" as const,
      },
    ];
    const vhp = [
      {
        id: "v-day2",
        period_month: "2026-12-01",
        transfer_date: "2026-12-02",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1107782",
        qty: 10,
        doc_no: "T261202001",
        source: "vhp_sync" as const,
        status: "posted" as const,
      },
      {
        id: "v-day10",
        period_month: "2026-12-01",
        transfer_date: "2026-12-10",
        from_store: "main" as const,
        to_store: "kitchen" as const,
        item_code: "1107782",
        qty: 5,
        doc_no: "T261210002",
        source: "vhp_sync" as const,
        status: "posted" as const,
      },
    ];
    // Total staging VHP = 10 + 5 = 15, sedangkan total aktif di aplikasi = 10 (v-day2) + 5 (v-day10) + 5 (m-day11-dup) = 20 > 15!
    const staged = [
      { period_month: "2026-12-01", transfer_date: "2026-12-02", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1107782", qty: 10 },
      { period_month: "2026-12-01", transfer_date: "2026-12-10", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1107782", qty: 5 },
    ];
    const matches = findVhpTransferDuplicateCandidates(manual, vhp, staged);
    expect(matches["m-day11-dup"]).toBeDefined();
    expect(matches["m-day11-dup"]?.vhpTransferId).toBe("v-day10");
    expect(matches["m-day11-dup"]?.matchKind).toBe("similar");
  });

  it("selectEffectivePostedDay1To8Transfers mencegah jumlah ganda web_manual + vhp_sync pada kunci yang sama serta menormalisasi kode barang", () => {
    const posted = [
      // Kunci sama memiliki web_manual & vhp_sync historis -> hanya web_manual yang dihitung (5 vs 5 -> 0 selisih)
      { transfer_date: "2026-12-03", from_store: "main" as const, to_store: "kitchen" as const, item_code: "01100001", item_name: "Ayam", unit: "Kg", qty: 5, source: "web_manual" },
      { transfer_date: "2026-12-03", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1100001", item_name: "Ayam", unit: "Kg", qty: 5, source: "vhp_sync" },
      // Kunci lain hanya punya vhp_sync historis -> tetap dipertahankan (3 vs 3 -> 0 selisih)
      { transfer_date: "2026-12-04", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1100001", item_name: "Ayam", unit: "Kg", qty: 3, source: "vhp_sync" },
    ];
    const staged = [
      { transfer_date: "2026-12-03", from_store: "main" as const, to_store: "kitchen" as const, item_code: "1100001", item_name: "Ayam", unit: "Kg", qty: 5 },
      { transfer_date: "2026-12-04", from_store: "main" as const, to_store: "kitchen" as const, item_code: " 1100001 ", item_name: "Ayam", unit: "Kg", qty: 3 },
    ];

    const effective = selectEffectivePostedDay1To8Transfers(posted);
    expect(effective).toHaveLength(2);
    expect(
      computeOutgoingDay1To8Discrepancies({
        todayIso: "2026-12-09",
        manualTransfers: effective,
        vhpTransfers: staged,
      }),
    ).toEqual([]);
  });

  it("supportsManualOutColumn hanya mengizinkan Engineering, Housekeeping, Kitchen, dan Spa serta tidak menyertakan preset Transfer di lokasi OUT outlet", () => {
    expect(MANUAL_OUT_ALLOWED_STORES).toEqual(["eng", "hk", "kitchen", "spa"]);
    expect(supportsManualOutColumn("eng")).toBe(true);
    expect(supportsManualOutColumn("hk")).toBe(true);
    expect(supportsManualOutColumn("kitchen")).toBe(true);
    expect(supportsManualOutColumn("spa")).toBe(true);

    for (const locked of [
      "main",
      "bev",
      "sg_food",
      "sg_bev",
      "bar",
      "dbc",
      "bistro",
      "security",
      "banquet",
      "laundry",
      "hrd",
      "souvenir",
      "sport",
      "admin",
      "sales",
      "front_office",
    ] as const) {
      expect(supportsManualOutColumn(locked), locked).toBe(false);
    }

    for (const outlet of ["kitchen", "sg_food", "sg_bev", "bistro", "bar", "dbc"] as const) {
      expect(getStoreLocations(outlet).some((loc) => /transfer/i.test(loc)), outlet).toBe(false);
    }
  });

  it("formatStockActorLabel & cleanTransferNote merapikan nama penginput dan menghapus duplikasi nomor bon VHP", () => {
    expect(formatStockActorLabel("fadli")).toBe("Fadli");
    expect(formatStockActorLabel("pak_trian")).toBe("Pak Trian");
    expect(formatStockActorLabel("meli@sanghyang-analytics.local")).toBe("Meli");
    expect(formatStockActorLabel("system:vhp-transfer")).toBeNull();
    expect(formatStockActorLabel("VHP")).toBeNull();
    expect(formatStockActorLabel("")).toBeNull();

    expect(cleanTransferNote("T261214003", "Outgoing VHP | Dok: T261214003")).toBe("Bon: T261214003");
    expect(cleanTransferNote("T261210035", "Transfer VHP | Dok: T261210035")).toBe("Bon: T261210035");
    expect(cleanTransferNote("BON-01", "Untuk dapur")).toBe("Bon: BON-01 · Untuk dapur");
    expect(cleanTransferNote(null, "Ke dbar")).toBe("Ke dbar");
  });

  it("buildItemAutoNotesForDate menampilkan nama penginput pada transaksi manual dan tidak menampilkannya pada transaksi otomatis VHP", () => {
    const notes = buildItemAutoNotesForDate(
      [
        {
          item_code: "2201200",
          movement_date: "2026-12-02",
          movement_kind: "transfer_out",
          qty_out: 1,
          counterparty_store: "bar",
          note: null,
          created_at: "2026-12-14T12:59:00.000Z", // 19.59 WIB
          actor_name: "fadli",
        },
        {
          item_code: "2201200",
          movement_date: "2026-12-02",
          movement_kind: "out_vhp",
          qty_out: 2,
          location: "POS DBC",
          note: null,
          created_at: "2026-12-02T14:00:00.000Z",
          actor_name: "system:vhp",
        },
      ],
      "2026-12-02",
    );
    expect(notes["2201200"]).toEqual([
      "OUT Kasir -2 ke POS DBC · 21.00 WIB",
      "Outgoing -1 ke Bar · oleh Fadli · 19.59 WIB",
    ]);
  });

  it("buildStoreMutationTimeline menyaring rentang tanggal, jenis mutasi, kata kunci penginput, dan mencegah duplikasi transfer", () => {
    const items = [
      { item_code: "2201200", item_name: "Bailey's 700ml", unit: "Btl" },
      { item_code: "1100001", item_name: "Ayam", unit: "Kg" },
    ];
    const transfers = [
      {
        id: "tr-1",
        period_month: "2026-12-01",
        transfer_date: "2026-12-02",
        from_store: "dbc" as const,
        to_store: "bar" as const,
        item_code: "2201200",
        item_name: "Bailey's 700ml",
        unit: "Btl",
        content: null,
        qty: 1,
        unit_price: null,
        doc_no: null,
        note: "Ke dbar",
        status: "posted" as const,
        source: "web_manual" as const,
        version: 1,
        created_by_username: "fadli",
        created_at: "2026-12-14T12:59:00.000Z",
        updated_at: "2026-12-14T12:59:00.000Z",
      },
      {
        id: "tr-vhp",
        period_month: "2026-12-01",
        transfer_date: "2026-12-14",
        from_store: "main" as const,
        to_store: "dbc" as const,
        item_code: "2201200",
        item_name: "Bailey's 700ml",
        unit: "Btl",
        content: null,
        qty: 6,
        unit_price: null,
        doc_no: "T261214003",
        note: "Outgoing VHP | Dok: T261214003",
        status: "posted" as const,
        source: "vhp_sync" as const,
        version: 1,
        created_by_username: "system:vhp-transfer",
        created_at: "2026-12-14T14:00:00.000Z",
        updated_at: "2026-12-14T14:00:00.000Z",
      },
    ];
    const movements = [
      // Duplikat transfer_out untuk tr-1 -> harus digabung menjadi 1 baris
      {
        id: "mv-tr-1",
        movement_date: "2026-12-02",
        item_code: "2201200",
        qty_in: null,
        qty_out: 1,
        location: "Outgoing ke Bar",
        movement_kind: "transfer_out" as const,
        transfer_id: "tr-1",
        counterparty_store: "bar",
      },
      {
        id: "mv-out-1",
        movement_date: "2026-12-05",
        item_code: "1100001",
        qty_in: null,
        qty_out: 2,
        location: "POS DBC",
        movement_kind: "out_vhp" as const,
      },
    ];

    const full = buildStoreMutationTimeline({
      store: "dbc",
      items,
      movements,
      transfers,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-15",
    });
    expect(full.counts).toEqual({ all: 3, in: 0, in_transfer: 1, out: 1, outgoing: 1 });
    expect(full.rows.map((r) => ({ date: r.date, group: r.group, actor: r.actorLabel, isVhp: r.isVhp, note: r.note }))).toEqual([
      { date: "2026-12-14", group: "in_transfer", actor: null, isVhp: true, note: "Bon: T261214003" },
      { date: "2026-12-05", group: "out", actor: null, isVhp: true, note: "" },
      { date: "2026-12-02", group: "outgoing", actor: "Fadli", isVhp: false, note: "Ke dbar" },
    ]);

    const onlyEarly = buildStoreMutationTimeline({
      store: "dbc",
      items,
      movements,
      transfers,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-03",
      search: "fadli",
    });
    expect(onlyEarly.rows).toHaveLength(1);
    expect(onlyEarly.rows[0].actorLabel).toBe("Fadli");
  });

  it("buildItemAutoNotesForDate dan buildStoreMutationTimeline menampilkan nama menu terjual pada catatan OUT Kasir VHP dan mendukung pencarian nama menu", () => {
    const posNote = "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)";
    const autoNotes = buildItemAutoNotesForDate(
      [
        {
          item_code: "2200001",
          movement_date: "2026-12-19",
          movement_kind: "out_vhp",
          qty_out: 10,
          location: "POS d'Bar Karaoke & DBC",
          note: posNote,
          created_at: "2026-12-19T14:00:00.000Z",
          actor_name: "system:vhp-pos-out",
        },
        {
          item_code: "2201112",
          movement_date: "2026-12-19",
          movement_kind: "out_vhp",
          qty_out: 0.02,
          location: "POS d'Bar Karaoke & DBC",
          note: "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Bacardi Cola)",
          created_at: "2026-12-19T14:00:00.000Z",
          actor_name: null,
        },
      ],
      "2026-12-19",
    );
    expect(autoNotes["2200001"]).toEqual([
      "OUT Kasir -10 ke POS d'Bar Karaoke & DBC · OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)",
    ]);
    expect(autoNotes["2201112"]).toEqual([
      "OUT Kasir -0,02 ke POS d'Bar Karaoke & DBC · OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Bacardi Cola)",
    ]);

    const timeline = buildStoreMutationTimeline({
      store: "bar",
      items: [{ item_code: "2200001", item_name: "Air Mineral 330 Ml", unit: "Btl" }],
      movements: [
        {
          id: "mv-bar-water",
          movement_date: "2026-12-19",
          item_code: "2200001",
          qty_in: null,
          qty_out: 10,
          location: "POS d'Bar Karaoke & DBC",
          movement_kind: "out_vhp",
        },
      ],
      transfers: [],
      movementNotes: {
        "mv-bar-water": { note: posNote, created_at: "2026-12-19T14:00:00.000Z" },
      },
      dateFrom: "2026-12-19",
      dateTo: "2026-12-19",
      search: "mineral water 330ml",
    });
    expect(timeline.rows).toHaveLength(1);
    expect(timeline.rows[0].note).toBe(posNote);
  });

  it("buildItemAutoNoteEntriesForDate mengikat tooltip full_note per baris outlet tanpa membocorkannya ke outlet lain pada barang yang sama", () => {
    const bistroShort = "OUT otomatis resep POS (d'Bistro, dari menu Menu A, +10 menu lain)";
    const bistroFull = "OUT otomatis resep POS (d'Bistro, dari menu Menu A, Menu B, Menu C)";
    const rsShort = "OUT otomatis resep POS (Room Service, dari menu Teh Manis)";

    const entries = buildItemAutoNoteEntriesForDate(
      [
        {
          item_code: "1107003",
          movement_date: "2026-12-06",
          movement_kind: "out_vhp",
          qty_out: 0.3,
          location: "POS d'Bistro",
          note: bistroShort,
          full_note: bistroFull,
          created_at: "2026-12-06T14:00:00.000Z",
        },
        {
          item_code: "1107003",
          movement_date: "2026-12-06",
          movement_kind: "out_vhp",
          qty_out: 0.05,
          location: "POS Room Service",
          note: rsShort,
          full_note: null,
          created_at: "2026-12-06T14:05:00.000Z",
        },
      ],
      "2026-12-06",
    );

    expect(entries["1107003"]).toEqual([
      {
        text: `OUT Kasir -0,3 ke POS d'Bistro · ${bistroShort}`,
        title: bistroFull,
      },
      {
        text: `OUT Kasir -0,05 ke POS Room Service · ${rsShort}`,
      },
    ]);
  });
});
