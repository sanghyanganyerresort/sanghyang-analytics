import { describe, expect, it } from "vitest";
import {
  availableActions,
  bappBlocker,
  bappDefaultPph23,
  bappPayment,
  engineeringErrorMessage,
  isOverdue,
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

  it("WO baru hanya bisa diterima; setelah diterima bisa pakai stok, MR, atau langsung dikerjakan", () => {
    const base = { kind: "wo" as const, executor: null, hasOpenMr: false, hasSpk: false };
    expect(availableActions({ ...base, status: "masuk" })).toEqual(["receive"]);
    expect(availableActions({ ...base, status: "diterima" })).toEqual(["use_stock", "start_self", "start_vendor", "create_mr", "create_spk"]);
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
    expect(bappBlocker({ status: "dikerjakan", executor: "sendiri", hasSpk: false })).toBeNull();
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
    expect(bappPayment(grill, true)).toEqual({ total: 491000, pph23: 9820, net: 481180 });
  });

  it("tanpa centang PPh 23: dibayar sama dengan total", () => {
    expect(bappPayment(grill, false)).toEqual({ total: 491000, pph23: 0, net: 491000 });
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
