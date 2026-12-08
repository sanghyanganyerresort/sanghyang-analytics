import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildPurchaseCharts,
  purchaseMonthlySeries,
  purchaseWeeklySeries,
  type PurchaseLineInput,
} from "./purchase-trend";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const sampleLines: PurchaseLineInput[] = [
  // Oktober 2026 (di luar periode terpilih 1-10 Nov, tetap masuk tren tahunan)
  { receive_date: "2026-10-15", art_no: "001100005", supplier_name: "CV Ayam Segar", amount: 500_000 }, // Food
  { receive_date: "2026-10-20", art_no: "004456001", supplier_name: "Toko Bangunan Jaya", amount: 700_000 }, // Engineering (4xx)
  // November 2026 — Minggu 1 (Senin 2 Nov – Minggu 8 Nov 2026)
  { receive_date: "2026-11-02", art_no: "001100005", supplier_name: "CV Ayam Segar", amount: 200_000 }, // Food
  { receive_date: "2026-11-02", art_no: "002200004", supplier_name: "CV Ayam Segar", amount: 150_000 }, // Beverage (supplier sama lintas divisi)
  { receive_date: "2026-11-05", art_no: "005501001", supplier_name: "PT Sipil Mandiri", amount: 400_000 }, // Engineering (5xx Civil Work)
  { receive_date: "2026-11-08", art_no: "003304001", supplier_name: "UD Perlengkapan Hotel", amount: 100_000 }, // Operating Supplies (Minggu)
  // November 2026 — Minggu 2 (Senin 9 Nov – Selasa 10 Nov 2026, belum lengkap)
  { receive_date: "2026-11-09", art_no: "001104002", supplier_name: "CV Ayam Segar", amount: 300_000 }, // Food
  { receive_date: "2026-11-09", art_no: "001107010", supplier_name: "PT Sembako Raya", amount: 250_000 }, // Food
  { receive_date: "2026-11-10", art_no: "009999001", supplier_name: "PT Aset Nusantara", amount: 50_000 }, // Inventaris
  { receive_date: "2026-11-10", art_no: null, supplier_name: "Toko Umum", amount: 25_000 }, // Lainnya
];

describe("purchase-trend", () => {
  it("mengelompokkan kode artikel 9-digit zero-padded dan mengurutkan divisi berdasarkan total tahunan terbesar", () => {
    const charts = buildPurchaseCharts({
      lines: sampleLines,
      year: "2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-10",
    });

    // Total tahunan: Food = 1.250.000, Engineering = 1.100.000 (4xx + 5xx), Beverage = 150.000,
    // Operating Supplies = 100.000, Inventaris = 50.000, Lainnya = 25.000
    expect(charts.divisions).toEqual([
      "Food",
      "Engineering",
      "Beverage",
      "Operating Supplies",
      "Inventaris",
      "Lainnya",
    ]);
    expect(charts.lastDay).toBe("2026-11-10");
  });

  it("menyusun seri bulanan kronologis untuk Semua dan per divisi tertentu", () => {
    const charts = buildPurchaseCharts({
      lines: sampleLines,
      year: "2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-10",
    });

    expect(purchaseMonthlySeries(charts, null)).toEqual([
      { month: "2026-10", purchase: 1_200_000 },
      { month: "2026-11", purchase: 1_475_000 },
    ]);

    expect(purchaseMonthlySeries(charts, "Engineering")).toEqual([
      { month: "2026-10", purchase: 700_000 },
      { month: "2026-11", purchase: 400_000 },
    ]);

    expect(purchaseMonthlySeries(charts, "Beverage")).toEqual([
      { month: "2026-10", purchase: 0 },
      { month: "2026-11", purchase: 150_000 },
    ]);

    expect(purchaseMonthlySeries(charts, "Divisi Tidak Ada")).toEqual([
      { month: "2026-10", purchase: 0 },
      { month: "2026-11", purchase: 0 },
    ]);
  });

  it("mengagregasi minggu Senin–Minggu lengkap dengan status complete dan changePct terhadap minggu sebelumnya", () => {
    const charts = buildPurchaseCharts({
      lines: [
        { receive_date: "2026-11-02", art_no: "001100005", supplier_name: "A", amount: 200_000 }, // Senin
        { receive_date: "2026-11-08", art_no: "004456001", supplier_name: "B", amount: 200_000 }, // Minggu, pekan sama
        { receive_date: "2026-11-09", art_no: "001100005", supplier_name: "A", amount: 500_000 }, // Senin berikutnya
        { receive_date: "2026-11-10", art_no: "002200004", supplier_name: "C", amount: 100_000 }, // Selasa (lastDay)
      ],
      year: "2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-10",
    });

    const allWeeks = purchaseWeeklySeries(charts, null);
    expect(allWeeks).toEqual([
      { start: "2026-11-02", end: "2026-11-08", purchase: 400_000, complete: true, changePct: null },
      { start: "2026-11-09", end: "2026-11-15", purchase: 600_000, complete: false, changePct: 50 },
    ]);

    const foodWeeks = purchaseWeeklySeries(charts, "Food");
    expect(foodWeeks).toEqual([
      { start: "2026-11-02", end: "2026-11-08", purchase: 200_000, complete: true, changePct: null },
      { start: "2026-11-09", end: "2026-11-15", purchase: 500_000, complete: false, changePct: 150 },
    ]);

    // Divisi yang 0 pada pekan pertama: changePct pada pekan kedua wajib null (bukan Infinity/NaN)
    const bevWeeks = purchaseWeeklySeries(charts, "Beverage");
    expect(bevWeeks).toEqual([
      { start: "2026-11-02", end: "2026-11-08", purchase: 0, complete: true, changePct: null },
      { start: "2026-11-09", end: "2026-11-15", purchase: 100_000, complete: false, changePct: null },
    ]);
  });

  it("menandai minggu terakhir complete=true ketika lastDay jatuh tepat pada hari Minggu", () => {
    const charts = buildPurchaseCharts({
      lines: [
        { receive_date: "2026-11-23", art_no: "001100005", supplier_name: "A", amount: 100_000 }, // Senin
        { receive_date: "2026-11-29", art_no: "001100005", supplier_name: "A", amount: 150_000 }, // Minggu
      ],
      year: "2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-29",
    });

    const weeks = purchaseWeeklySeries(charts, null);
    expect(weeks).toEqual([
      { start: "2026-11-23", end: "2026-11-29", purchase: 250_000, complete: true, changePct: null },
    ]);
  });

  it("memfilter suppliersByDivision tepat pada rentang [periodStart, periodEnd] dan memisahkan supplier lintas divisi", () => {
    const charts = buildPurchaseCharts({
      lines: sampleLines,
      year: "2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-10",
    });

    // CV Ayam Segar memasok Food (200k + 300k, 2 baris di Nov; Okt 500k tidak masuk) dan Beverage (150k, 1 baris)
    expect(charts.suppliersByDivision["Food"]).toEqual([
      { supplier_name: "CV Ayam Segar", purchase_amount: 500_000, line_count: 2 },
      { supplier_name: "PT Sembako Raya", purchase_amount: 250_000, line_count: 1 },
    ]);
    expect(charts.suppliersByDivision["Beverage"]).toEqual([
      { supplier_name: "CV Ayam Segar", purchase_amount: 150_000, line_count: 1 },
    ]);
    // Engineering hanya menghitung PT Sipil Mandiri (Nov), bukan Toko Bangunan Jaya (Okt)
    expect(charts.suppliersByDivision["Engineering"]).toEqual([
      { supplier_name: "PT Sipil Mandiri", purchase_amount: 400_000, line_count: 1 },
    ]);
  });

  it("menjaga tren tetap pada tahun terpilih ketika rentang periode melintasi pergantian tahun", () => {
    const charts = buildPurchaseCharts({
      lines: [
        { receive_date: "2025-12-29", art_no: "001100005", supplier_name: "CV Tahun Lama", amount: 300_000 },
        { receive_date: "2026-01-02", art_no: "001100005", supplier_name: "CV Tahun Baru", amount: 450_000 },
      ],
      year: "2026",
      periodStart: "2025-12-28",
      periodEnd: "2026-01-03",
    });

    expect(charts.months).toEqual([{ month: "2026-01", divisions: { Food: 450_000 } }]);
    expect(charts.days).toEqual([{ date: "2026-01-02", divisions: { Food: 450_000 } }]);
    expect(charts.lastDay).toBe("2026-01-02");
    expect(charts.suppliersByDivision["Food"]).toEqual([
      { supplier_name: "CV Tahun Baru", purchase_amount: 450_000, line_count: 1 },
      { supplier_name: "CV Tahun Lama", purchase_amount: 300_000, line_count: 1 },
    ]);
  });

  it("mengeluarkan divisi dengan total tahunan <= 0 dari daftar divisions dan menangani nama supplier kosong", () => {
    const charts = buildPurchaseCharts({
      lines: [
        { receive_date: "2026-05-01", art_no: "001100005", supplier_name: "   ", amount: 120_000 },
        { receive_date: "2026-05-02", art_no: "002200004", supplier_name: "Retur Penuh", amount: 50_000 },
        { receive_date: "2026-05-03", art_no: "002200004", supplier_name: "Retur Penuh", amount: -50_000 },
        { receive_date: "", art_no: "003304001", supplier_name: "Baris Rusak", amount: 99_000 },
        { receive_date: "2026-05-04", art_no: "003304001", supplier_name: "NaN", amount: Number.NaN },
      ],
      year: "2026",
      periodStart: "2026-05-01",
      periodEnd: "2026-05-31",
    });

    expect(charts.divisions).toEqual(["Food"]);
    expect(charts.suppliersByDivision["Food"]).toEqual([
      { supplier_name: "(Tanpa supplier)", purchase_amount: 120_000, line_count: 1 },
    ]);
  });

  it("menangani masukan kosong tanpa angka tiruan", () => {
    const empty = buildPurchaseCharts({
      lines: [],
      year: "2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-29",
    });

    expect(empty).toEqual({
      months: [],
      days: [],
      divisions: [],
      suppliersByDivision: {},
      lastDay: null,
    });
    expect(purchaseMonthlySeries(empty, null)).toEqual([]);
    expect(purchaseWeeklySeries(empty, null)).toEqual([]);
  });

  it("memperluas lastDay mengikuti coveredUntil sinkronisasi saat hari terakhir tidak ada pengiriman barang", () => {
    // Penerimaan terakhir 5 Des, tetapi sinkronisasi VHP Cloud sudah mencakup sampai 7 Des (Minggu 6 Des selesai).
    const dec = buildPurchaseCharts({
      lines: [
        { receive_date: "2026-11-30", art_no: "001100005", supplier_name: "A", amount: 200_000 }, // Senin
        { receive_date: "2026-12-05", art_no: "001100005", supplier_name: "A", amount: 300_000 }, // Sabtu
      ],
      year: "2026",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-07",
      coveredUntil: "2026-12-07",
    });
    expect(dec.lastDay).toBe("2026-12-07");
    const weeks = purchaseWeeklySeries(dec, null);
    expect(weeks).toEqual([
      { start: "2026-11-30", end: "2026-12-06", purchase: 500_000, complete: true, changePct: null },
    ]);

    // Mengabaikan coveredUntil dari tahun lain agar tidak menggeser lastDay tahun terpilih.
    const wrongYear = buildPurchaseCharts({
      lines: [{ receive_date: "2026-11-29", art_no: "001100005", supplier_name: "A", amount: 100_000 }],
      year: "2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      coveredUntil: "2027-01-05",
    });
    expect(wrongYear.lastDay).toBe("2026-11-29");
  });

  it("bersifat murni client-safe tanpa impor server-only", () => {
    const src = readFileSync(path.join(HERE, "purchase-trend.ts"), "utf8");
    expect(src).not.toContain("server-only");
  });
});
