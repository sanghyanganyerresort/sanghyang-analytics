import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("./hk-daily-input", () => ({ HkDailyInput: () => null }));
vi.mock("./out-cogs-section", () => ({ OutCogsSection: () => null }));
vi.mock("./receiving-summary-section", () => ({ ReceivingSummarySection: () => null }));
vi.mock("./engineering-jobs", () => ({ EngineeringJobs: () => null }));
vi.mock("./audit-log-modal", () => ({ AuditLogModal: () => null }));

import { HkSection } from "./hk-section";
import { HkRoomSetupPanel } from "./hk-room-setup-panel";
import type { HkVhpRoomDay } from "@/lib/sheets/hk-room-setup-compare";
import type { HkItemRow, HkMovementRow } from "@/lib/sheets/queries";

const SAMPLE_DAY: HkVhpRoomDay = {
  date: "2026-12-17",
  paidByType: { krakatau: 2, krakatau_suite: 1, sanghyang_deluxe: 4, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 1 },
  arrivalsByType: { krakatau: 1, krakatau_suite: 1, sanghyang_deluxe: 2, sanghyang_suite: 1, baduy_condo: 1, baduy_suite: 1 },
  compByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
  houseUseByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 1, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
  saleableByType: { krakatau: 17, krakatau_suite: 3, sanghyang_deluxe: 22, sanghyang_suite: 2, baduy_condo: 12, baduy_suite: 5 },
  oooByType: { krakatau: 10, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 2, baduy_suite: 0 },
  availableByType: { krakatau: 7, krakatau_suite: 2, sanghyang_deluxe: 22, sanghyang_suite: 2, baduy_condo: 10, baduy_suite: 5 },
  hasRf24Capacity: true,
  saleableTotal: 61,
  oooTotal: 13,
  availableTotal: 48,
  unmappedPaidRooms: 0,
  unmappedHouseUseRooms: 0,
  paidTotal: 11,
  dayUseTotal: 1,
  arrivalsTotal: 7,
  stayOverTotal: 4,
  compTotal: 0,
  houseUseTotal: 1,
  paidPax: 30,
  totalPax: 31,
  roomRevenueLocal: 10_350_000,
};

const SAMPLE_ITEMS: HkItemRow[] = [
  {
    period_month: "2026-12-01",
    item_code: "3304051",
    item_name: "Dental Kit",
    unit: "pcs",
    stock_awal: 200,
    total_in: 0,
    total_out: 10,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 190,
    average_price: 2500,
    stock_value: 475_000,
  },
  {
    period_month: "2026-12-01",
    item_code: "3304007",
    item_name: "Guest Sleeper/Sandal Tamu",
    unit: "Pair",
    stock_awal: 200,
    total_in: 0,
    total_out: 50,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 150,
    average_price: 5000,
    stock_value: 750_000,
  },
  {
    period_month: "2026-12-01",
    item_code: "2200003",
    item_name: "Air Mineral 600 Ml",
    unit: "Btl",
    stock_awal: 120,
    total_in: 0,
    total_out: 12,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 108,
    average_price: 3000,
    stock_value: 324_000,
  },
  {
    period_month: "2026-12-01",
    item_code: "3999026",
    item_name: "Sewing Kits",
    unit: "Pack",
    stock_awal: 80,
    total_in: 0,
    total_out: 0,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 80,
    average_price: 1000,
    stock_value: 80_000,
  },
];

// Batas maks Termasuk House Use (SRD 4 paid + 1 HU = 5):
// 4/4/2/2/4/4 = (2+1+2+1)*4 + (5+1)*2 = 24 + 12 = 36
const SAMPLE_MOVEMENTS: HkMovementRow[] = [
  { id: "m1", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 11, location: "SRD", movement_kind: "out_usage" }, // 11 <= 36 (Wajar di Semua, 11 > 10 di SRD Termasuk House Use!)
  { id: "m2", period_month: "2026-12-01", item_code: "3304007", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 50, location: "Room", movement_kind: "out_usage" }, // 50 > 36 (Melebihi Batas di Semua!)
  { id: "m3", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 12, location: "Room", movement_kind: "out_usage" }, // 12 <= 36 (Wajar)
];

describe("HkSection Ringkasan periode & HkRoomSetupPanel (Tampilan Ringkas + Klik Tipe Kamar)", () => {
  it("hanya menampilkan basis Termasuk House Use beserta catatannya, menyembunyikan tab basis lain, merender kapasitas non-OOO VHP, dan hanya menandai Melebihi Batas", () => {
    const hkHtml = renderToStaticMarkup(
      createElement(HkSection, {
        store: "hk",
        items: SAMPLE_ITEMS,
        movements: SAMPLE_MOVEMENTS,
        transfers: [],
        usage: [],
        syncedAt: null,
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        todayIso: "2026-12-17",
        vhpRoomDays: [SAMPLE_DAY],
        initialView: "hk",
      }),
    );

    expect(hkHtml).toContain("Periode Ringkasan: 01/12/2026 s.d. 17/12/2026");
    expect(hkHtml).toContain("Perbandingan Keluar HK vs Room Revenue Breakdown (VHP)");
    // Wajib hanya menampilkan "Termasuk House Use" + catatannya, tanpa tombol basis lain
    expect(hkHtml).toContain("Termasuk House Use");
    expect(hkHtml).toContain("Paid + Day-Use + Compliment + kamar tamu House Use");
    expect(hkHtml).not.toContain("Malam Terisi Tamu");
    expect(hkHtml).not.toContain("Check-in Baru");
    // Data kamar mengikuti VHP non-OOO dan label malam terisi (Termasuk House Use: 11 paid + 1 HU = 12)
    expect(hkHtml).toContain("malam terisi");
    expect(hkHtml).toContain("12 malam kamar");
    expect(hkHtml).toContain("48 kamar dapat terjual");
    expect(hkHtml).toContain("13 Out-of-Order");
    expect(hkHtml).toContain("7 siap jual (10 OOO)");
    expect(hkHtml).toContain("5 siap jual");
    expect(hkHtml).not.toContain("2021: 6");

    // Tombol Semua Tipe + 6 kartu tipe kamar dapat diklik
    expect(hkHtml).toContain("Semua Tipe");
    expect(hkHtml).toContain('data-room-type-card="baduy_suite"');
    expect(hkHtml).toContain('data-room-type-card="sanghyang_deluxe"');

    // Seluruh elemen kotak merah, pengelompokan, filter status, dan kolom selisih/standar/jatah wajib tidak ada di DOM
    expect(hkHtml).not.toContain("Guest Amenities vs VHP");
    expect(hkHtml).not.toContain("Barang Kamar Lain");
    expect(hkHtml).not.toContain("Cek 2 Par Linen");
    expect(hkHtml).not.toContain("Di Atas Standar");
    expect(hkHtml).not.toContain("Di Bawah Standar");
    expect(hkHtml).not.toContain("Sesuai (±10%)");
    expect(hkHtml).not.toContain("Beda Satuan/Dispenser");
    expect(hkHtml).not.toContain("Belum di Stok HK");
    expect(hkHtml).not.toContain("Standar (VHP)");
    expect(hkHtml).not.toContain("STANDAR (VHP)");
    expect(hkHtml).not.toContain("Selisih");
    expect(hkHtml).not.toContain("Jatah/Kamar");
    expect(hkHtml).not.toContain("K/KS/SRD/SS/BC/BS");
    expect(hkHtml).not.toContain("Stok HK (Min–Max)");
    expect(hkHtml).not.toContain("Perlu Periksa (Di Bawah Standar)");

    // Kolom ringkas (Barang, Keluar HK, Status) & penandaan Melebihi Batas
    expect(hkHtml).toContain("Barang");
    expect(hkHtml).toContain("Keluar HK");
    expect(hkHtml).toContain("Status");
    expect(hkHtml).toContain("Melebihi Batas");
    expect(hkHtml).toContain("Wajar");
    expect(hkHtml).toContain("Slippers");
    expect(hkHtml).toContain("Dental Kit");

    // Gudang selain HK tidak menampilkan panel kamar HK
    const mainHtml = renderToStaticMarkup(
      createElement(HkSection, {
        store: "main",
        items: SAMPLE_ITEMS,
        movements: SAMPLE_MOVEMENTS,
        transfers: [],
        usage: [],
        syncedAt: null,
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        todayIso: "2026-12-17",
        initialView: "hk",
      }),
    );
    expect(mainHtml).not.toContain("Perbandingan Keluar HK vs Room Revenue Breakdown (VHP)");
  });

  it("menampilkan status tenang Wajar saat pemakaian lebih sedikit atau 0 (tidak memicu peringatan kuning)", () => {
    const wajarHtml = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [SAMPLE_DAY],
        items: SAMPLE_ITEMS,
        movements: SAMPLE_MOVEMENTS.filter((m) => m.item_code === "3304051"), // hanya 10 dari maks 34, lainnya 0
        dateFrom: "2026-12-17",
        dateTo: "2026-12-17",
      }),
    );
    expect(wajarHtml).toContain("Wajar");
    expect(wajarHtml).not.toContain("Melebihi Batas");
    expect(wajarHtml).not.toContain("Di Bawah Standar");
    expect(wajarHtml).not.toContain("Selisih");
  });

  it("otomatis menyesuaikan item dan jatah/kamar ketika tipe kamar tertentu dipilih (mis. SRD)", () => {
    const srdHtml = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [SAMPLE_DAY],
        items: SAMPLE_ITEMS,
        movements: SAMPLE_MOVEMENTS,
        dateFrom: "2026-12-17",
        dateTo: "2026-12-17",
        initialRoomType: "sanghyang_deluxe",
      }),
    );
    // SRD = 4 malam terjual, jatah otomatis 2/kamar untuk Dental Kit (maks 8) -> OUT SRD 10 -> Melebihi Batas
    expect(srdHtml).toContain("Sanghyang Deluxe");
    expect(srdHtml).toContain("2 Pcs/kamar");
    expect(srdHtml).toContain("Melebihi Batas");
    // Sewing kit khusus Suite (0 di SRD) tidak perlu tampil di SRD
    expect(srdHtml).not.toContain("Sewing kit");
    // Catatan lokasi umum Room muncul karena ada mutasi berlokasi "Room"
    expect(srdHtml).toContain("lokasi umum");

    // Saat Baduy Suite dipilih, Sewing kit (2 Pcs/kamar) dan Dental Kit (4 Pcs/kamar) otomatis tampil
    const bsHtml = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [SAMPLE_DAY],
        items: SAMPLE_ITEMS,
        movements: SAMPLE_MOVEMENTS,
        dateFrom: "2026-12-17",
        dateTo: "2026-12-17",
        initialRoomType: "baduy_suite",
      }),
    );
    expect(bsHtml).toContain("Baduy Suite");
    expect(bsHtml).toContain("4 Pcs/kamar");
    expect(bsHtml).toContain("Sewing kit");
    expect(bsHtml).toContain("2 Pcs/kamar");
    expect(bsHtml).not.toContain("2021: 6");
    expect(bsHtml).not.toContain("Melebihi Batas");
  });

  it("menampilkan status jujur Belum Ada Data ketika belum ada arsip VHP (Zero Mock Data)", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [],
        items: SAMPLE_ITEMS,
        movements: SAMPLE_MOVEMENTS,
        dateFrom: "2026-10-01",
        dateTo: "2026-10-15",
      }),
    );

    expect(emptyHtml).toContain("Belum ada data arsip VHP Room Revenue Breakdown pada rentang tanggal ini.");
    expect(emptyHtml).toContain("Belum Ada Data");
    expect(emptyHtml).not.toContain("Cek 2 Par Linen");
  });

  it("menampilkan catatan pengecualian lokasi non-kamar dan tanggal kapasitas rf=24 yang akurat ketika hari terakhir belum punya rf=24", () => {
    const day16: HkVhpRoomDay = { ...SAMPLE_DAY, date: "2026-12-16" };
    const day17NoRf24: HkVhpRoomDay = {
      ...SAMPLE_DAY,
      date: "2026-12-17",
      hasRf24Capacity: false,
      saleableByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
      oooByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
      availableByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
      saleableTotal: 0,
      oooTotal: 0,
      availableTotal: 0,
    };

    const html = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [day16, day17NoRf24],
        items: SAMPLE_ITEMS,
        movements: [
          { id: "pa", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 99, location: "Public Area", movement_kind: "out_usage" },
        ],
        dateFrom: "2026-12-16",
        dateTo: "2026-12-17",
      }),
    );

    // Tanggal kapasitas harus menyebut 16/12/2026 (hari terakhir yg benar-benar punya rf=24), bukan 17/12/2026
    expect(html).toContain("Kapasitas VHP (16/12/2026):");
    expect(html).not.toContain("Kapasitas VHP (17/12/2026):");
    // Mutasi Public Area 99 Btl dikecualikan sehingga tidak memicu Melebihi Batas palsu
    expect(html).toContain("Wajar");
    expect(html).not.toContain("Melebihi Batas");
    expect(html).toContain("non-kamar");
  });

  it("menampilkan konversi pack ke sachet (1 Pack × 250 / 1 Pack × 60) secara jelas ketika keluar pack melebihi batas sachet kamar terjual", () => {
    const packItems: HkItemRow[] = [
      ...SAMPLE_ITEMS,
      {
        period_month: "2026-12-01",
        item_code: "1107724",
        item_name: "Nescafe Classic Sac 1,5Gr @60sac /pack",
        unit: "Pack",
        stock_awal: 2,
        total_in: 0,
        total_out: 1,
        total_transfer_in: 0,
        total_transfer_out: 0,
        stock_akhir: 1,
        average_price: 50_000,
        stock_value: 50_000,
      },
      {
        period_month: "2026-12-01",
        item_code: "1107005",
        item_name: "Gula Sachet @250sac /pack",
        unit: "Pack",
        stock_awal: 2,
        total_in: 0,
        total_out: 1,
        total_transfer_in: 0,
        total_transfer_out: 0,
        stock_akhir: 1,
        average_price: 40_000,
        stock_value: 40_000,
      },
    ];
    const packMovements: HkMovementRow[] = [
      { id: "c1", period_month: "2026-12-01", item_code: "1107724", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 1, location: "Room", movement_kind: "out_usage" }, // 60 > maks 17
      { id: "g1", period_month: "2026-12-01", item_code: "1107005", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 1, location: "Room", movement_kind: "out_usage" }, // 250 > maks 34
    ];

    const html = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [SAMPLE_DAY],
        items: packItems,
        movements: packMovements,
        dateFrom: "2026-12-17",
        dateTo: "2026-12-17",
      }),
    );

    expect(html).toContain("Melebihi Batas");
    expect(html).toContain("250 Sachet");
    expect(html).toContain("1 Pack × 250");
    expect(html).toContain("60 Sachet");
    expect(html).toContain("1 Pack × 60");
  });

  it("menampilkan penanda live real-time VHP dan keterangan jujur bila tanggal bisnis aktif VHP belum Night Audit ke hari kalender berikutnya", () => {
    const liveDay: HkVhpRoomDay = {
      ...SAMPLE_DAY,
      date: "2026-12-18",
      source: "live",
      liveSyncedAt: "2026-12-18T18:30:00Z",
    };

    const html = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [SAMPLE_DAY, liveDay],
        items: SAMPLE_ITEMS,
        movements: [],
        dateFrom: "2026-12-17",
        dateTo: "2026-12-19",
      }),
    );

    expect(html).toContain("Data VHP: 2 hari (17/12/2026 s.d. 18/12/2026");
    expect(html).toContain("live 18/12/2026");
    expect(html).toContain("rf=25 + live");
    expect(html).toContain("menunggu Night Audit");
  });

  it("menjelaskan tanggal bisnis aktif VHP secara jujur saat pengguna memilih Hari Ini sebelum Night Audit memajukan tanggal bisnis", () => {
    const liveDay: HkVhpRoomDay = {
      ...SAMPLE_DAY,
      date: "2026-12-18",
      source: "live",
      liveSyncedAt: "2026-12-18T18:30:00Z",
    };

    const html = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [SAMPLE_DAY, liveDay],
        items: SAMPLE_ITEMS,
        movements: [],
        dateFrom: "2026-12-19",
        dateTo: "2026-12-19",
      }),
    );

    expect(html).toContain("Tanggal bisnis aktif VHP saat ini masih 18/12/2026");
    expect(html).toContain("menunggu Night Audit VHP");
  });
});
