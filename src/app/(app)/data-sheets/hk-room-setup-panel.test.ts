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
  paidByType: { krakatau: 2, krakatau_suite: 1, sanghyang_deluxe: 4, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 0 },
  arrivalsByType: { krakatau: 1, krakatau_suite: 1, sanghyang_deluxe: 2, sanghyang_suite: 1, baduy_condo: 1, baduy_suite: 0 },
  compByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
  houseUseByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 1, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
  unmappedPaidRooms: 0,
  unmappedHouseUseRooms: 0,
  paidTotal: 10,
  dayUseTotal: 1,
  arrivalsTotal: 6,
  stayOverTotal: 4,
  compTotal: 0,
  houseUseTotal: 1,
  paidPax: 26,
  totalPax: 27,
  roomRevenueLocal: 7_850_000,
};

const SAMPLE_ITEMS: HkItemRow[] = [
  {
    period_month: "2026-12-01",
    item_code: "3304051",
    item_name: "Dental Kit",
    unit: "pcs",
    stock_awal: 200,
    total_in: 0,
    total_out: 30,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 170,
    average_price: 2500,
    stock_value: 425_000,
  },
  {
    period_month: "2026-12-01",
    item_code: "3304007",
    item_name: "Guest Sleeper/Sandal Tamu",
    unit: "Pair",
    stock_awal: 200,
    total_in: 0,
    total_out: 45,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 155,
    average_price: 5000,
    stock_value: 775_000,
  },
  {
    period_month: "2026-12-01",
    item_code: "2200003",
    item_name: "Air Mineral 600 Ml",
    unit: "Btl",
    stock_awal: 120,
    total_in: 0,
    total_out: 40,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 80,
    average_price: 3000,
    stock_value: 240_000,
  },
  {
    period_month: "2026-12-01",
    item_code: "3302011",
    item_name: "Bayfresh Can 600Ml",
    unit: "Can",
    stock_awal: 20,
    total_in: 0,
    total_out: 2,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 18,
    average_price: 25000,
    stock_value: 450_000,
  },
];

const SAMPLE_MOVEMENTS: HkMovementRow[] = [
  { id: "m1", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 30, location: "Room SRD", movement_kind: "out_usage" },
  { id: "m2", period_month: "2026-12-01", item_code: "3304007", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 45, location: "Room SRD", movement_kind: "out_usage" },
  { id: "m3", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 40, location: "Room SRD", movement_kind: "out_usage" },
  { id: "m4", period_month: "2026-12-01", item_code: "3302011", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 2, location: "Room SRD", movement_kind: "out_usage" },
];

describe("HkSection Ringkasan periode & HkRoomSetupPanel", () => {
  it("merender pemilih periode tanggal pada Ringkasan untuk seluruh gudang dan menampilkan panel perbandingan VHP khusus di Housekeeping (HK)", () => {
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
    expect(hkHtml).toContain("Dari tanggal ringkasan");
    expect(hkHtml).toContain("Sampai tanggal ringkasan");
    expect(hkHtml).toContain("Perbandingan Keluar HK vs Room Revenue Breakdown (VHP)");
    expect(hkHtml).toContain("Standard Room Set Up 2021");
    expect(hkHtml).toContain("Dental Kit");
    expect(hkHtml).toContain("Air Mineral 600 Ml");
    expect(hkHtml).toContain("Operasional 2026");
    expect(hkHtml).toContain("Guest Amenities vs VHP (23)");
    expect(hkHtml).toContain("Barang Kamar Lain (1)");
    expect(hkHtml).toContain("Cek 2 Par Linen (9)");

    // Gudang selain HK (mis. Main Store) tetap mendapat pemilih periode Ringkasan, namun tidak menampilkan panel kamar HK.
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

    expect(mainHtml).toContain("Periode Ringkasan: 01/12/2026 s.d. 17/12/2026");
    expect(mainHtml).not.toContain("Perbandingan Keluar HK vs Room Revenue Breakdown (VHP)");
  });

  it("menampilkan status jujur ketika belum ada arsip VHP Room Revenue Breakdown pada rentang terpilih (Zero Mock Data)", () => {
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
    expect(emptyHtml).toContain("Belum Ada Arsip VHP");
    expect(emptyHtml).toContain("Stok HK (Min–Max)");
  });

  it("menampilkan rincian satuan campuran Bath Gel (Jrg + Gln) tanpa mencampurkan angka berbeda satuan", () => {
    const html = renderToStaticMarkup(
      createElement(HkRoomSetupPanel, {
        days: [SAMPLE_DAY],
        items: [
          ...SAMPLE_ITEMS,
          { ...SAMPLE_ITEMS[0], item_code: "3304138", item_name: "Bath Gel 20 Liter", unit: "Jrg", stock_akhir: 1 },
          { ...SAMPLE_ITEMS[0], item_code: "3302092", item_name: "Body Wash (Bath Gel)", unit: "Gln", stock_akhir: 2 },
        ],
        movements: [
          ...SAMPLE_MOVEMENTS,
          { id: "bg1", period_month: "2026-12-01", item_code: "3304138", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 1, location: "Room", movement_kind: "out_usage" },
          { id: "bg2", period_month: "2026-12-01", item_code: "3302092", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 2, location: "Room", movement_kind: "out_usage" },
        ],
        dateFrom: "2026-12-17",
        dateTo: "2026-12-17",
      }),
    );
    expect(html).toContain("1 Jrg + 2 Gln");
    expect(html).toContain("Min 1.000 · Max 3.000");
  });
});
