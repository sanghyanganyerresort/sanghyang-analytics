import { describe, expect, it } from "vitest";
import {
  availableActions,
  bappBlocker,
  bappDefaultPph23,
  bappMaterialLines,
  bappPayment,
  buildBappLines,
  buildBappSuggestedLines,
  buildMrSuggestedLines,
  checkMaterialPrices,
  DEPARTMENTS,
  defaultBappManagerTitle,
  defaultDepartmentForUsername,
  ENG_DB_UPDATE_MISSING_MESSAGE,
  isMissingDbFunction,
  departmentLabel,
  dueText,
  engineeringErrorMessage,
  formatTanggal,
  hasWorkRecord,
  normalizeNoMaterialReason,
  requesterStatusLabel,
  requesterStepsFor,
  statusLabel,
  isCompletedInMonthWib,
  isJobPrintable,
  ENGINEERING_JOBS_HREF,
  isOverdue,
  jobNumberFromNote,
  MR_DESC_MAX_LEN,
  MR_MAX_LINES,
  MR_UNIT_MAX_LEN,
  parseLocalNumber,
  scheduleBucket,
  stepPosition,
  sumLines,
  terbilang,
  woDueDate,
} from "./model";

describe("batas waktu WO (keputusan pemilik 5 Des 2026)", () => {
  it("URGENT selesai di hari WO masuk, NORMAL paling lambat 3 hari", () => {
    expect(woDueDate("2026-12-02", "urgent")).toBe("2026-12-02");
    expect(woDueDate("2026-12-30", "normal")).toBe("2027-01-02");
    expect(woDueDate("2026-12-07", "normal", 7)).toBe("2026-12-14");
    expect(woDueDate("2026-12-07", "normal", 15)).toBe("");
    expect(woDueDate("2026-12-07", "urgent", 7)).toBe("2026-12-07");
  });

  it("terlambat hanya bila lewat batas, belum selesai, dan tidak sedang menunggu MR", () => {
    expect(isOverdue({ status: "dikerjakan", due_date: "2026-12-04" }, "2026-12-05")).toBe(true);
    expect(isOverdue({ status: "dikerjakan", due_date: "2026-12-05" }, "2026-12-05")).toBe(false);
    expect(isOverdue({ status: "menunggu_barang", due_date: "2026-12-01" }, "2026-12-05")).toBe(false);
    expect(isOverdue({ status: "selesai", due_date: "2026-12-01" }, "2026-12-05")).toBe(false);
  });

  it("jadwal dikelompokkan menurut sisa hari", () => {
    const today = "2026-12-05";
    expect(scheduleBucket({ status: "masuk", due_date: "2026-12-05" }, today)).toBe("hari_ini");
    expect(scheduleBucket({ status: "masuk", due_date: "2026-12-06" }, today)).toBe("besok");
    expect(scheduleBucket({ status: "diterima", due_date: "2026-12-08" }, today)).toBe("minggu_ini");
    expect(scheduleBucket({ status: "diterima", due_date: "2026-12-20" }, today)).toBe("nanti");
    expect(scheduleBucket({ status: "masuk", due_date: "2026-12-01" }, today)).toBe("terlambat");
    expect(scheduleBucket({ status: "masuk", due_date: null }, today)).toBe("tanpa_batas");
  });
});

describe("tahap progres", () => {
  it("WO 6 tahap, RAB 5 tahap", () => {
    expect(stepPosition("wo", "menunggu_acc_mr")).toEqual({ index: 3, total: 6 });
    expect(stepPosition("rab", "menunggu_acc_mr")).toEqual({ index: 2, total: 5 });
  });

  it("WO baru hanya bisa diterima; setelah diterima pilihannya pakai stok, tanpa barang (beralasan), MR, atau SPK vendor", () => {
    const base = { kind: "wo" as const, executor: null, hasOpenMr: false, hasSpk: false };
    expect(availableActions({ ...base, status: "masuk" })).toEqual(["receive"]);
    expect(availableActions({ ...base, status: "diterima" })).toEqual(["use_stock", "no_material", "create_mr", "create_spk"]);
  });

  it("Cetak WO baru muncul setelah WO diterima; RAB tetap bisa dicetak sejak masuk", () => {
    expect(isJobPrintable({ kind: "wo", status: "masuk" })).toBe(false);
    for (const status of ["diterima", "menunggu_acc_mr", "menunggu_barang", "dikerjakan", "selesai"] as const) {
      expect(isJobPrintable({ kind: "wo", status }), status).toBe(true);
    }
    expect(isJobPrintable({ kind: "rab", status: "masuk" })).toBe(true);
  });

  it("RAB tidak pernah memakai stok gudang", () => {
    const acts = availableActions({ kind: "rab", status: "masuk", executor: null, hasOpenMr: false, hasSpk: false });
    expect(acts).not.toContain("use_stock");
    expect(acts).toContain("create_mr");
  });

  it("vendor wajib SPK sebelum BAPP", () => {
    const job = { kind: "wo" as const, status: "dikerjakan" as const, executor: "vendor" as const, hasOpenMr: false };
    expect(availableActions({ ...job, hasSpk: false })).not.toContain("create_bapp");
    expect(availableActions({ ...job, hasSpk: true })).toContain("create_bapp");
    expect(bappBlocker({ status: "dikerjakan", executor: "vendor", hasSpk: false })).toMatch(/SPK/);
    expect(bappBlocker({ kind: "wo", status: "dikerjakan", executor: "sendiri", hasSpk: false, hasStockUsage: true })).toBeNull();
  });
});

describe("angka dan uang", () => {
  it("membaca angka gaya Indonesia", () => {
    expect(parseLocalNumber("1.500.000")).toBe(1500000);
    expect(parseLocalNumber("1,5")).toBe(1.5);
    expect(parseLocalNumber("0.4")).toBe(0.4);
    expect(parseLocalNumber("abc")).toBeNull();
    expect(parseLocalNumber("")).toBeNull();
  });

  it("total RAB contoh meja cuci piring WS-01 subtotal A = Rp1.370.000", () => {
    // Baris pekerjaan struktur dari foto RAB pemilik 5 Des 2026.
    const a = [
      { quantity: 3, unitPrice: 75000 },
      { quantity: 1, unitPrice: 25000 },
      { quantity: 1.5, unitPrice: 80000 },
      { quantity: 3, unitPrice: 75000 },
      { quantity: 0.3, unitPrice: 350000 },
      { quantity: 0.4, unitPrice: 400000 },
      { quantity: 2, unitPrice: 180000 },
      { quantity: 1, unitPrice: 150000 },
    ];
    expect(sumLines(a)).toBe(1370000);
  });
});

describe("pesan galat", () => {
  it("kode database menjadi kalimat untuk pemakai", () => {
    expect(engineeringErrorMessage("SPK_REQUIRED")).toMatch(/SPK/);
    expect(engineeringErrorMessage("LINE_INCOMPLETE:3")).toBe("Baris 3 belum lengkap.");
    expect(engineeringErrorMessage("ITEM_NOT_FOUND:ENG-12")).toBe("Barang ENG-12 tidak ada di stok Engineering bulan ini.");
  });
});

describe("BAPP: pembayaran dan terbilang (contoh kertas BAPP Pembuatan Grill SG, 30 Okt 2026)", () => {
  const grill = [
    { quantity: 0.5, unitPrice: 590000 },
    { quantity: 4, unitPrice: 44000 },
    { quantity: 1, unitPrice: 5000 },
    { quantity: 1, unitPrice: 15000 },
  ];

  it("dengan centang PPh 23: total 491.000, potong 9.820, dibayar 481.180", () => {
    expect(bappPayment(grill, true)).toEqual({ total: 491000, pph23: 9820, net: 481180, materialTotal: 0, jobTotal: 491000 });
  });

  it("tanpa centang PPh 23: dibayar sama dengan total", () => {
    expect(bappPayment(grill, false)).toEqual({ total: 491000, pph23: 0, net: 491000, materialTotal: 0, jobTotal: 491000 });
  });

  it("PPh 23 dan yang dibayarkan ke vendor hanya dari jasa SPK; barang hotel masuk total biaya pekerjaan saja", () => {
    const pay = bappPayment(
      [
        { quantity: 1, unitPrice: 750000, source: "spk" },
        { quantity: 2, unitPrice: 185000, source: "material" },
        { quantity: 3, unitPrice: 20000, source: "material" },
      ],
      true,
    );
    expect(pay).toEqual({ total: 750000, pph23: 15000, net: 735000, materialTotal: 430000, jobTotal: 1180000 });
    // Barang hotel saja (SPK Rp 0): tidak ada PPh dan tidak ada yang dibayarkan ke vendor.
    expect(bappPayment([{ quantity: 1, unitPrice: 0, source: "spk" }, { quantity: 1, unitPrice: 50000, source: "material" }], true)).toEqual({
      total: 0,
      pph23: 0,
      net: 0,
      materialTotal: 50000,
      jobTotal: 50000,
    });
  });

  it("terbilang sama dengan tulisan di kertas", () => {
    expect(terbilang(481180)).toBe("Empat Ratus Delapan Puluh Satu Ribu Seratus Delapan Puluh Rupiah");
  });

  it("terbilang untuk bentuk khusus bahasa Indonesia", () => {
    expect(terbilang(0)).toBe("Nol Rupiah");
    expect(terbilang(11)).toBe("Sebelas Rupiah");
    expect(terbilang(1000)).toBe("Seribu Rupiah");
    expect(terbilang(1115)).toBe("Seribu Seratus Lima Belas Rupiah");
    expect(terbilang(2_000_100)).toBe("Dua Juta Seratus Rupiah");
    expect(terbilang(1_250_000_000)).toBe("Satu Miliar Dua Ratus Lima Puluh Juta Rupiah");
  });

  it("PPh 23 tercentang otomatis bila ada SPK (vendor), kosong untuk tim sendiri", () => {
    expect(bappDefaultPph23({ hasSpk: true })).toBe(true);
    expect(bappDefaultPph23({ hasSpk: false })).toBe(false);
  });
});

describe("perbaikan logical fallacy Engineering (5 Des 2026)", () => {
  it("pekerjaan yang menunggu ACC MR atau barang masuk kelompok menunggu_mr, tidak pernah ke hari_ini", () => {
    const today = "2026-12-05";
    expect(scheduleBucket({ status: "menunggu_acc_mr", due_date: "2026-12-01" }, today)).toBe("menunggu_mr");
    expect(scheduleBucket({ status: "menunggu_barang", due_date: "2026-12-05" }, today)).toBe("menunggu_mr");
    expect(scheduleBucket({ status: "menunggu_barang", due_date: "2026-12-08" }, today)).toBe("menunggu_mr");
    expect(scheduleBucket({ status: "menunggu_acc_mr", due_date: null }, today)).toBe("menunggu_mr");
    expect(dueText({ status: "menunggu_acc_mr", due_date: "2026-12-05" }, today)).toBe("Ditunda, menunggu ACC MR");
    expect(dueText({ status: "menunggu_barang", due_date: "2026-12-01" }, today)).toBe("Ditunda, menunggu barang");
    expect(dueText({ status: "menunggu_barang", due_date: "2026-12-10" }, today)).toBe("Ditunda, menunggu barang");
    expect(dueText({ status: "menunggu_acc_mr", due_date: null }, today)).toBe("Tanpa batas waktu");
  });

  it("parseLocalNumber tidak menganggap desimal awalan 0 (0.500, 0.125) sebagai ribuan", () => {
    expect(parseLocalNumber("0.500")).toBe(0.5);
    expect(parseLocalNumber("0.125")).toBe(0.125);
    expect(parseLocalNumber("0.250")).toBe(0.25);
    expect(parseLocalNumber("0,500")).toBe(0.5);
    expect(parseLocalNumber("1.500")).toBe(1500);
    expect(parseLocalNumber("1.500,25")).toBe(1500.25);
    expect(parseLocalNumber("10.000.000")).toBe(10000000);
    expect(parseLocalNumber("-5")).toBeNull();
  });

  it("woDueDate, formatTanggal, dan terbilang aman terhadap input kosong atau tidak valid", () => {
    expect(woDueDate("", "normal")).toBe("");
    expect(woDueDate("bukan-tanggal", "urgent")).toBe("");
    expect(woDueDate("2026-02-31", "urgent")).toBe("");
    expect(woDueDate("2026-02-31", "normal")).toBe("");
    expect(formatTanggal("2026-13-01")).toBe("-");
    expect(formatTanggal("2026-00-10")).toBe("-");
    expect(formatTanggal("2026-02-31")).toBe("-");
    expect(terbilang(Number.NaN)).toBe("Nol Rupiah");
    expect(terbilang(Number.POSITIVE_INFINITY)).toBe("Nol Rupiah");
  });

  it("SPK dan pelaksana tidak saling bertentangan, dan vendor tanpa SPK tidak buntu", () => {
    // Jalan pintas mulai sendiri atau serahkan ke vendor tanpa dokumen tidak pernah ditawarkan lagi (pemilik, 11 Des 2026)
    const woWithSpk = availableActions({ kind: "wo", status: "diterima", executor: "vendor", hasOpenMr: false, hasSpk: true });
    expect(woWithSpk).not.toContain("start_self" as never);
    expect(woWithSpk).not.toContain("start_vendor" as never);

    // Vendor tanpa SPK pada tahap dikerjakan boleh kembali ke dikerjakan sendiri (mencegah deadlock)
    const vendorNoSpk = availableActions({ kind: "wo", status: "dikerjakan", executor: "vendor", hasOpenMr: false, hasSpk: false });
    expect(vendorNoSpk).toContain("switch_self");
    expect(vendorNoSpk).not.toContain("create_bapp");

    // Begitu SPK terbit, tidak boleh lagi kembali ke dikerjakan sendiri
    const vendorWithSpk = availableActions({ kind: "wo", status: "dikerjakan", executor: "vendor", hasOpenMr: false, hasSpk: true });
    expect(vendorWithSpk).not.toContain("switch_self");
    expect(vendorWithSpk).toContain("create_bapp");

    // Jika masih ada MR terbuka pada tahap dikerjakan, BAPP tetap diblokir
    const openMrInWork = availableActions({ kind: "wo", status: "dikerjakan", executor: "sendiri", hasOpenMr: true, hasSpk: false, hasStockUsage: true });
    expect(openMrInWork).not.toContain("create_bapp");
    expect(bappBlocker({ status: "dikerjakan", executor: "sendiri", hasSpk: false, hasOpenMr: true })).toMatch(/MR/);

    // RAB baru (masuk) dan pekerjaan yang masih menunggu ACC MR tidak boleh menerbitkan SPK sebelum ACC MR
    expect(availableActions({ kind: "rab", status: "masuk", executor: null, hasOpenMr: false, hasSpk: false })).not.toContain("create_spk");
    expect(availableActions({ kind: "wo", status: "menunggu_acc_mr", executor: null, hasOpenMr: true, hasSpk: false })).not.toContain("create_spk");
    expect(availableActions({ kind: "rab", status: "menunggu_acc_mr", executor: null, hasOpenMr: true, hasSpk: false })).not.toContain("create_spk");

    // Setelah MR di-ACC (menunggu_barang), SPK boleh disiapkan
    expect(availableActions({ kind: "rab", status: "menunggu_barang", executor: null, hasOpenMr: true, hasSpk: false })).toContain("create_spk");
  });

  it("bulan selesai dihitung menurut tanggal BAPP lalu fallback WIB, bukan potongan string UTC", () => {
    // 2026-12-31T18:00:00Z = 2027-01-01 01:00 WIB -> bulan 2027-01, bukan 2026-12
    expect(isCompletedInMonthWib({ status: "selesai", completed_at: "2026-12-31T18:00:00.000Z" }, "2027-01")).toBe(true);
    expect(isCompletedInMonthWib({ status: "selesai", completed_at: "2026-12-31T18:00:00.000Z" }, "2026-12")).toBe(false);
    // Tanggal BAPP 30 Nov yang diinput 1 Des harus dihitung selesai di November (selaras dengan halaman detail)
    expect(isCompletedInMonthWib({ status: "selesai", completed_at: "2026-12-01T02:00:00.000Z", bapp_completed_date: "2026-11-30" }, "2026-11")).toBe(true);
    expect(isCompletedInMonthWib({ status: "selesai", completed_at: "2026-12-01T02:00:00.000Z", bapp_completed_date: "2026-11-30" }, "2026-12")).toBe(false);
    expect(isCompletedInMonthWib({ status: "dikerjakan", completed_at: "2026-12-05T10:00:00.000Z" }, "2026-12")).toBe(false);
    expect(isCompletedInMonthWib({ status: "selesai", completed_at: null }, "2026-12")).toBe(false);
  });

  it("pesan galat baru dari database dipetakan ke bahasa Indonesia (termasuk nama barang bertitik dua)", () => {
    expect(engineeringErrorMessage("INSUFFICIENT_STOCK:Lampu LED:2")).toBe("Stok Lampu LED tinggal 2; tidak cukup untuk jumlah ini.");
    expect(engineeringErrorMessage("INSUFFICIENT_STOCK:Kabel NYM: 2x1.5:3")).toBe("Stok Kabel NYM: 2x1.5 tinggal 3; tidak cukup untuk jumlah ini.");
    expect(engineeringErrorMessage("SPK_BEFORE_JOB")).toMatch(/SPK/);
    expect(engineeringErrorMessage("BAPP_BEFORE_JOB")).toMatch(/BAPP/);
    expect(engineeringErrorMessage("BAPP_BEFORE_SPK")).toMatch(/SPK/);
    expect(engineeringErrorMessage("BAPP_BEFORE_MR")).toMatch(/MR/);
    expect(engineeringErrorMessage("INVALID_WORK_DAYS")).toMatch(/365/);
    expect(engineeringErrorMessage("INVALID_PAYMENT_DAYS")).toMatch(/365/);
  });

  it("buildBappSuggestedLines memangkas deskripsi MR (>200 karakter) dan satuan (>30 karakter) agar cocok batas eng_bapp_lines", () => {
    const longDesc = `${"A".repeat(199)} ${"X".repeat(60)}`;
    const lines = buildBappSuggestedLines({
      mrs: [{ lines: [{ description: longDesc, quantity: 2, unit: ` ${"U".repeat(40)} ` }] }],
      stockUsage: [
        { item_code: "ENG-1", item_name: "Lampu LED 12W", unit: null, quantity: 3 },
        { item_code: "ENG-BAD", item_name: "Pipa rusak harga", unit: "Pcs", quantity: 1 },
        { item_code: "ENG-NEG", item_name: "Pipa harga negatif", unit: "Pcs", quantity: 1 },
      ],
      priceByCode: { "ENG-1": 45678.6, "ENG-BAD": Number.NaN, "ENG-NEG": -5000 },
    });
    expect(lines).toHaveLength(4);
    expect(lines[0].scope).toBe("A".repeat(199));
    expect(lines[0].scope.length).toBeLessThanOrEqual(200);
    expect(lines[0].unit.length).toBe(30);
    expect(lines[0].unitPrice).toBeNull();
    expect(lines[1]).toEqual({ scope: "Lampu LED 12W", quantity: 3, unit: "Pcs", unitPrice: 45679 });
    expect(lines[2].unitPrice).toBeNull();
    expect(lines[3].unitPrice).toBeNull();
  });

  it("buildMrSuggestedLines menyusun baris awal MR dari RAB, memotong aman 300/30 karakter, dan membatasi 50 baris per MR", () => {
    const rabLines = Array.from({ length: 53 }, (_, i) => ({
      description: i === 0 ? `Semen Portland ${"Z".repeat(290)}` : `Material ${i + 1}`,
      specification: i === 0 ? "50kg SNI" : i === 1 ? "Tebal 2mm" : null,
      volume: i === 2 ? 0 : i + 1,
      unit: i === 0 ? ` ${"S".repeat(35)} ` : "pcs",
    }));
    const prep = buildMrSuggestedLines(rabLines);
    expect(prep.lines).toHaveLength(MR_MAX_LINES);
    expect(prep.truncatedCount).toBe(2); // 53 - 1 (volume 0) = 52 valid -> 50 diambil, 2 tersisa
    expect(prep.lines[0].description.length).toBeLessThanOrEqual(MR_DESC_MAX_LEN);
    expect(prep.lines[0].unit.length).toBe(MR_UNIT_MAX_LEN);
    expect(prep.lines[1]).toEqual({ description: "Material 2 (Tebal 2mm)", quantity: 2, unit: "pcs" });
  });

  it("memetakan seluruh kode galat RPC Engineering dan stok gudang ke bahasa Indonesia yang jelas", () => {
    expect(engineeringErrorMessage("MR_NOT_FOUND")).toMatch(/MR tidak ditemukan/);
    expect(engineeringErrorMessage("EMPTY_ENTRIES")).toMatch(/minimal satu barang/);
    expect(engineeringErrorMessage("INVALID_USERNAME")).toMatch(/Username/);
    expect(engineeringErrorMessage("INVALID_EXECUTOR")).toMatch(/Pelaksana/);
    expect(engineeringErrorMessage("NO_PROPERTY")).toMatch(/properti/i);
    expect(engineeringErrorMessage("BACKDATE_GRACE_EXPIRED:2026-12-04")).toMatch(/tidak valid/i);
    expect(engineeringErrorMessage("FUTURE_MONTH_NOT_ALLOWED:2026-12-01")).toMatch(/bulan depan/i);
  });
});

describe("Engineering di dalam Daily Inventory (pemilik, 7 Des 2026)", () => {
  it("daftar WO/RAB dibuka dari tab Engineering Daily Inventory", () => {
    expect(ENGINEERING_JOBS_HREF).toBe("/data-sheets?tab=eng&view=jobs");
  });

  it("mengenali nomor WO/RAB pada catatan pemakaian stok", () => {
    expect(jobNumberFromNote("WO/2026/12/0003")).toBe("WO/2026/12/0003");
    expect(jobNumberFromNote(" RAB/2026/12/0012 ")).toBe("RAB/2026/12/0012");
    expect(jobNumberFromNote("ganti lampu kamar 201")).toBeNull();
    expect(jobNumberFromNote(null)).toBeNull();
  });
});

describe("format Work Order baru dan keterangan Other (pemilik, 7 Des 2026)", () => {
  it("departmentLabel menampilkan keterangan saat Other dan mengabaikan keterangan pada departemen lain", () => {
    expect(departmentLabel("OTHER", "Accounting")).toBe("Lainnya — Accounting");
    expect(departmentLabel("OTHER", "   ")).toBe("Lainnya");
    expect(departmentLabel("OTHER", null)).toBe("Lainnya");
    expect(departmentLabel("ROOM", "Accounting")).toBe("Room");
    expect(DEPARTMENTS).toHaveLength(20);
    expect(DEPARTMENTS.map((d) => String(d.id))).not.toContain("AUDITOR");
    expect(DEPARTMENTS.some((d) => /auditor/i.test(d.label))).toBe(false);
    expect(departmentLabel("AUDITOR")).toBe("-");
    expect(departmentLabel("OTHER", "Auditor")).toBe("Lainnya — Auditor");
    expect(defaultDepartmentForUsername("kukuh")).toBe("");
    expect(defaultDepartmentForUsername("Kukuh")).toBe("");
    expect(defaultBappManagerTitle(departmentLabel("OTHER", "Auditor"))).toBe("Auditor Manager");
  });

  it("defaultBappManagerTitle membuang awalan Lainnya/Other — agar jabatan BAPP rapi", () => {
    expect(defaultBappManagerTitle(departmentLabel("OTHER", "Accounting"))).toBe("Accounting Manager");
    expect(defaultBappManagerTitle("Other — Accounting")).toBe("Accounting Manager");
    expect(defaultBappManagerTitle(departmentLabel("OTHER", null))).toBe("Manager");
    expect(defaultBappManagerTitle("Other")).toBe("Manager");
    expect(defaultBappManagerTitle(departmentLabel("SPA"))).toBe("SPA Manager");
    expect(defaultBappManagerTitle("-")).toBe("Manager");
    expect(defaultBappManagerTitle(null)).toBe("Manager");
  });

  it("buildMrSuggestedLines menerima baris barang WO (quantity) selain baris RAB (volume)", () => {
    const prep = buildMrSuggestedLines([
      { description: "Lampu LED 12W", quantity: 4, unit: "pcs" },
      { description: "Kabel NYM 2x1.5", quantity: 15, unit: "meter" },
    ]);
    expect(prep).toEqual({
      lines: [
        { description: "Lampu LED 12W", quantity: 4, unit: "pcs" },
        { description: "Kabel NYM 2x1.5", quantity: 15, unit: "meter" },
      ],
      truncatedCount: 0,
    });
  });

  it("buildBappSuggestedLines memakai rincian barang WO hanya bila MR dan stok gudang masih kosong", () => {
    const woOnly = buildBappSuggestedLines({
      mrs: [],
      stockUsage: [],
      woLines: [{ description: "Saklar Broco", quantity: 2, unit: "pcs", unit_price: 25000 }],
    });
    expect(woOnly).toEqual([{ scope: "Saklar Broco", quantity: 2, unit: "pcs", unitPrice: 25000 }]);

    const withMr = buildBappSuggestedLines({
      mrs: [{ lines: [{ description: "Saklar dari MR", quantity: 2, unit: "pcs" }] }],
      stockUsage: [],
      woLines: [{ description: "Saklar Broco", quantity: 2, unit: "pcs", unit_price: 25000 }],
    });
    expect(withMr).toEqual([{ scope: "Saklar dari MR", quantity: 2, unit: "pcs", unitPrice: null }]);
  });

  it("engineeringErrorMessage memetakan DEPARTMENT_OTHER_REQUIRED ke bahasa Indonesia", () => {
    expect(engineeringErrorMessage("DEPARTMENT_OTHER_REQUIRED")).toMatch(/departemen lain/i);
  });
});

describe("1 RAB beberapa SPK + 1 BAPP gabungan (pemilik, 7 Des 2026)", () => {
  it("RAB tetap boleh tambah SPK hingga batas 20, sedangkan WO tetap maksimal 1 SPK", () => {
    const rabWith1 = availableActions({ kind: "rab", status: "dikerjakan", executor: "vendor", hasOpenMr: false, hasSpk: true, spkCount: 1 });
    expect(rabWith1).toContain("create_spk");
    expect(rabWith1).toContain("create_bapp");

    const rabWaitingGoods = availableActions({ kind: "rab", status: "menunggu_barang", executor: "vendor", hasOpenMr: true, hasSpk: true, spkCount: 2 });
    expect(rabWaitingGoods).toContain("create_spk");

    const rabAtLimit = availableActions({ kind: "rab", status: "dikerjakan", executor: "vendor", hasOpenMr: false, hasSpk: true, spkCount: 20 });
    expect(rabAtLimit).not.toContain("create_spk");

    const woWith1 = availableActions({ kind: "wo", status: "dikerjakan", executor: "vendor", hasOpenMr: false, hasSpk: true, spkCount: 1 });
    expect(woWith1).not.toContain("create_spk");
  });

  it("engineeringErrorMessage memetakan TOO_MANY_SPK ke bahasa Indonesia", () => {
    expect(engineeringErrorMessage("TOO_MANY_SPK")).toMatch(/20 SPK/);
  });
});

describe("WO tanpa jalan pintas: barang, SPK, atau alasan tanpa barang sebelum BAPP (pemilik, 11 Des 2026)", () => {
  const wo = { kind: "wo" as const, executor: "sendiri" as const, hasOpenMr: false, hasSpk: false };

  it("WO diterima menawarkan 'Tidak perlu barang' dan tidak lagi menawarkan mulai sendiri atau vendor tanpa SPK", () => {
    const acts = availableActions({ ...wo, executor: null, status: "diterima" });
    expect(acts).toContain("no_material");
    expect(acts).toContain("use_stock");
    expect(acts).toContain("create_mr");
    expect(acts).toContain("create_spk");
    expect(acts).not.toContain("start_vendor" as never);
    expect(acts).not.toContain("start_self" as never);
    expect(availableActions({ kind: "rab", status: "masuk", executor: null, hasOpenMr: false, hasSpk: false })).not.toContain("no_material");
  });

  it("BAPP WO butuh pemakaian stok, MR yang barangnya datang, SPK, atau alasan tanpa barang", () => {
    const working = { ...wo, status: "dikerjakan" as const };
    expect(availableActions(working)).not.toContain("create_bapp");
    expect(bappBlocker(working)).toMatch(/Tidak perlu barang/);
    for (const record of [{ hasStockUsage: true }, { hasArrivedMr: true }, { noMaterialReason: "Hanya setel ulang MCB" }]) {
      expect(availableActions({ ...working, ...record }), JSON.stringify(record)).toContain("create_bapp");
      expect(bappBlocker({ ...working, kind: "wo", ...record }), JSON.stringify(record)).toBeNull();
    }
    expect(availableActions({ ...working, executor: "vendor", hasSpk: true })).toContain("create_bapp");
    // Alasan kosong (hanya spasi) tidak dihitung sebagai catatan.
    expect(hasWorkRecord({ hasSpk: false, noMaterialReason: "   " })).toBe(false);
    // RAB tidak memakai syarat ini: RAB masuk ke dikerjakan lewat MR atau SPK.
    expect(availableActions({ kind: "rab", status: "dikerjakan", executor: "sendiri", hasOpenMr: false, hasSpk: false })).toContain("create_bapp");
  });

  it("WO lama yang terlanjur dikerjakan tanpa catatan bisa diberi alasan tanpa barang, tapi tidak setelah ada catatan", () => {
    const legacy = { ...wo, status: "dikerjakan" as const };
    expect(availableActions(legacy)).toContain("no_material");
    expect(availableActions({ ...legacy, executor: "vendor" })).toEqual(expect.arrayContaining(["no_material", "switch_self"]));
    expect(availableActions({ ...legacy, hasStockUsage: true })).not.toContain("no_material");
    expect(availableActions({ ...legacy, noMaterialReason: "Sudah dicatat" })).not.toContain("no_material");
    expect(availableActions({ ...legacy, executor: "vendor", hasSpk: true })).not.toContain("no_material");
    expect(availableActions({ ...legacy, hasOpenMr: true })).not.toContain("no_material");
  });

  it("alasan tanpa barang wajib 3 sampai 300 huruf dan dirapikan", () => {
    expect(normalizeNoMaterialReason("  Ganti   sekring  ")).toEqual({ ok: true, reason: "Ganti sekring" });
    expect(normalizeNoMaterialReason("ok")).toEqual({ ok: false, code: "REASON_REQUIRED" });
    expect(normalizeNoMaterialReason(undefined)).toEqual({ ok: false, code: "REASON_REQUIRED" });
    expect(normalizeNoMaterialReason("a".repeat(300))).toMatchObject({ ok: true });
    expect(normalizeNoMaterialReason("a".repeat(301))).toEqual({ ok: false, code: "REASON_TOO_LONG" });
    expect(engineeringErrorMessage("ERROR: REASON_REQUIRED")).toMatch(/alasan/i);
    expect(engineeringErrorMessage("REASON_TOO_LONG")).toMatch(/300/);
    expect(engineeringErrorMessage("ERROR: NEEDS_MATERIAL_OR_REASON")).toMatch(/Tidak perlu barang/);
    expect(engineeringErrorMessage("VENDOR_NEEDS_SPK")).toMatch(/SPK/);
  });

  it("BAPP dengan SPK memuat baris SPK ditambah barang gudang dan MR yang datang, tanpa rincian barang WO", () => {
    const prep = buildBappLines({
      spks: [{ lines: [{ scope: "Jasa pasang AC", quantity: 1, unit: "ls", unit_price: 750000 }] }],
      mrs: [
        { id: "mr-1", status: "barang_datang", lines: [{ id: "mrl-1", line_no: 1, description: "Pipa AC 1/4", quantity: 3, unit: "m" }] },
        { id: "mr-2", status: "acc", lines: [{ id: "mrl-2", line_no: 1, description: "Belum datang", quantity: 1, unit: "pcs" }] },
      ],
      stockUsage: [
        { item_code: "ENG-7", item_name: "Freon R32", unit: "kg", quantity: 2, created_at: "2026-12-10T02:00:00Z" },
        { item_code: "ENG-2", item_name: "Isolasi", unit: null, quantity: 1, created_at: "2026-12-10T03:00:00Z" },
        { item_code: "ENG-7", item_name: "Freon R32", unit: "kg", quantity: 0.5, created_at: "2026-12-11T02:00:00Z" },
      ],
      woLines: [{ description: "Permintaan peminta", quantity: 1, unit: "unit", unit_price: 0 }],
      priceByCode: { "ENG-7": 185000.4 },
    });
    expect(prep.spkLines).toEqual([{ scope: "Jasa pasang AC", quantity: 1, unit: "ls", unitPrice: 750000 }]);
    expect(prep.editableLines).toEqual([]);
    // Kunci sama dengan eng_create_bapp: baris MR per id, barang gudang digabung per kode barang.
    expect(prep.materialLines).toEqual([
      { key: "mr:mrl-1", scope: "Pipa AC 1/4", quantity: 3, unit: "m", unitPrice: null },
      { key: "stock:ENG-7", scope: "Freon R32", quantity: 2.5, unit: "kg", unitPrice: 185000 },
      { key: "stock:ENG-2", scope: "Isolasi", quantity: 1, unit: "Pcs", unitPrice: null },
    ]);
  });

  it("harga barang hotel harus menutup tepat daftar barang dari database, harga >= 0, nomor baris sesudah SPK", () => {
    const expected = [
      { key: "mr:mrl-1", quantity: 3 },
      { key: "stock:ENG-7", quantity: 2 },
    ];
    const ok = checkMaterialPrices(expected, [{ key: "stock:ENG-7", unitPrice: 185000 }, { key: "mr:mrl-1", unitPrice: 0 }], 2);
    expect(ok).toEqual({
      ok: true,
      prices: [
        { key: "mr:mrl-1", unitPrice: 0 },
        { key: "stock:ENG-7", unitPrice: 185000 },
      ],
      total: 370000,
    });
    expect(checkMaterialPrices(expected, [{ key: "mr:mrl-1", unitPrice: 1 }], 2)).toEqual({ ok: false, code: "MATERIAL_PRICE_MISSING:3" });
    expect(checkMaterialPrices(expected, [{ key: "mr:mrl-1", unitPrice: 1 }, { key: "stock:ENG-7", unitPrice: -5 }], 2)).toEqual({
      ok: false,
      code: "LINE_NEGATIVE:3",
    });
    const extra = [{ key: "mr:mrl-1", unitPrice: 1 }, { key: "stock:ENG-7", unitPrice: 1 }, { key: "stock:LAIN", unitPrice: 1 }];
    expect(checkMaterialPrices(expected, extra, 2)).toEqual({ ok: false, code: "MATERIAL_LIST_CHANGED" });
    expect(checkMaterialPrices(expected, [{ key: "mr:mrl-1", unitPrice: 1 }, { key: "mr:mrl-1", unitPrice: 2 }], 2)).toEqual({
      ok: false,
      code: "MATERIAL_LIST_CHANGED",
    });
    expect(checkMaterialPrices(expected, { "mr:mrl-1": 1 }, 2)).toEqual({ ok: false, code: "MATERIAL_LIST_CHANGED" });
    expect(checkMaterialPrices(expected, [{ key: "mr:mrl-1", unitPrice: "1" }], 2)).toMatchObject({ ok: false });
    expect(checkMaterialPrices([], undefined, 1)).toEqual({ ok: true, prices: [], total: 0 });
    expect(engineeringErrorMessage("MATERIAL_PRICE_MISSING:3")).toBe("Baris 3: isi harga satuan barangnya.");
    expect(engineeringErrorMessage("ERROR: MATERIAL_LIST_CHANGED")).toMatch(/Muat ulang halaman/);
  });

  it("fungsi database 0119 yang belum terpasang dikenali, galat lain tidak", () => {
    expect(isMissingDbFunction({ code: "PGRST202", message: "Could not find the function public.eng_start_without_material" }, "eng_start_without_material")).toBe(true);
    expect(isMissingDbFunction({ code: "42883", message: "function public.eng_start_without_material(uuid, integer, text) does not exist" }, "eng_start_without_material")).toBe(true);
    expect(isMissingDbFunction({ code: "42883", message: "operator does not exist: text = integer" }, "eng_start_without_material")).toBe(false);
    expect(isMissingDbFunction({ message: "REASON_REQUIRED" }, "eng_start_without_material")).toBe(false);
    expect(isMissingDbFunction(null, "eng_start_without_material")).toBe(false);
    expect(ENG_DB_UPDATE_MISSING_MESSAGE).toBe("Pembaruan database Engineering belum dipasang.");
  });

  it("BAPP tanpa SPK tetap memakai barang MR dan gudang, atau rincian WO bila keduanya kosong", () => {
    const noSpk = buildBappLines({
      spks: [],
      mrs: [],
      stockUsage: [],
      woLines: [{ description: "Kran wastafel", quantity: 1, unit: "pcs", unit_price: 85000 }],
    });
    expect(noSpk.spkLines).toEqual([]);
    expect(noSpk.materialLines).toEqual([]);
    expect(noSpk.editableLines).toEqual([{ scope: "Kran wastafel", quantity: 1, unit: "pcs", unitPrice: 85000 }]);
  });

  it("bappMaterialLines memilih nama dan satuan dari baris paling awal menurut (created_at, id) walau input tidak terurut", () => {
    const outOfOrder = bappMaterialLines({
      mrs: [],
      stockUsage: [
        { id: "u-2", item_code: "ENG-7", item_name: "Freon Revisi", unit: "tabung", quantity: 0.5, created_at: "2026-12-11T02:00:00Z" },
        { id: "u-1", item_code: "ENG-7", item_name: "Freon Awal", unit: "kg", quantity: 2, created_at: "2026-12-10T02:00:00Z" },
        // Tie pada created_at: id lebih kecil ("u-a") menang seperti SQL 0119 order by u.created_at, u.id
        { id: "u-b", item_code: "ENG-9", item_name: "Kabel B", unit: "roll", quantity: 1, created_at: "2026-12-10T03:00:00Z" },
        { id: "u-a", item_code: "ENG-9", item_name: "Kabel A", unit: "meter", quantity: 3, created_at: "2026-12-10T03:00:00Z" },
        // Baris paling awal tanpa satuan, baris berikutnya punya satuan: tetap pilih satuan paling awal yang tidak kosong
        { id: "u-c2", item_code: "ENG-10", item_name: "Skrup Baru", unit: "dus", quantity: 1, created_at: "2026-12-10T05:00:00Z" },
        { id: "u-c1", item_code: "ENG-10", item_name: "Skrup Awal", unit: null, quantity: 2, created_at: "2026-12-10T04:00:00Z" },
      ],
    });

    expect(outOfOrder).toEqual([
      { key: "stock:ENG-7", scope: "Freon Awal", quantity: 2.5, unit: "kg", unitPrice: null },
      { key: "stock:ENG-9", scope: "Kabel A", quantity: 4, unit: "meter", unitPrice: null },
      { key: "stock:ENG-10", scope: "Skrup Awal", quantity: 3, unit: "dus", unitPrice: null },
    ]);
  });
});

describe("label tahap untuk peminta WO (pemilik, 11 Des 2026)", () => {
  it("bahasa sehari-hari tanpa singkatan, label Engineering tidak berubah", () => {
    expect(requesterStatusLabel("wo", "masuk")).toBe("Menunggu diterima Engineering");
    expect(requesterStatusLabel("wo", "diterima")).toBe("Diterima, sedang dicek");
    expect(requesterStatusLabel("wo", "menunggu_acc_mr")).toBe("Menunggu persetujuan pembelian barang");
    expect(requesterStatusLabel("wo", "menunggu_barang")).toBe("Menunggu barang datang");
    expect(requesterStatusLabel("wo", "dikerjakan")).toBe("Sedang dikerjakan");
    expect(requesterStatusLabel("wo", "selesai")).toBe("Selesai");
    for (const step of requesterStepsFor("wo")) {
      expect(step.label, step.status).not.toMatch(/\b(MR|BAPP|SPK|ACC|WO|RAB)\b/);
    }
    expect(requesterStepsFor("wo").map((s) => s.status)).toEqual(["masuk", "diterima", "menunggu_acc_mr", "menunggu_barang", "dikerjakan", "selesai"]);
    expect(statusLabel("wo", "menunggu_acc_mr")).toBe("Menunggu ACC MR");
    expect(statusLabel("wo", "selesai")).toBe("Selesai (BAPP)");
  });
});
