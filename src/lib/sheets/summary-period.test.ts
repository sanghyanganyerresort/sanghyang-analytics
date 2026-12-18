import { describe, expect, it } from "vitest";
import type { HkItemRow, HkMovementRow, StoreTransferRow } from "./queries";
import { computeStorePeriodSummary } from "./summary-period";

function makeItem(overrides: Partial<HkItemRow> & { item_code: string; item_name: string }): HkItemRow {
  return {
    period_month: "2026-12-01",
    unit: "Pcs",
    stock_awal: 100,
    total_in: 0,
    total_out: 0,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: 100,
    average_price: 1000,
    stock_value: 100_000,
    ...overrides,
  };
}

describe("computeStorePeriodSummary (pemilihan periode tanggal Ringkasan /data-sheets)", () => {
  const items: HkItemRow[] = [
    makeItem({
      item_code: "3304051",
      item_name: "Dental Kit",
      stock_awal: 100,
      total_in: 0,
      total_transfer_in: 50,
      total_out: 30,
      total_transfer_out: 5,
      stock_akhir: 115,
      average_price: 2000,
      stock_value: 230_000,
    }),
    makeItem({
      item_code: "3304007",
      item_name: "Guest Sleeper",
      stock_awal: 50,
      total_in: 0,
      total_transfer_in: 0,
      total_out: 10,
      total_transfer_out: 0,
      stock_akhir: 40,
      average_price: 5000,
      stock_value: 200_000,
    }),
  ];

  const movements: HkMovementRow[] = [
    {
      id: "m1",
      period_month: "2026-12-01",
      item_code: "3304051",
      movement_date: "2026-12-02",
      day: 2,
      qty_in: 50,
      qty_out: 0,
      location: null,
      movement_kind: "transfer_in",
    },
    {
      id: "m2",
      period_month: "2026-12-01",
      item_code: "3304051",
      movement_date: "2026-12-03",
      day: 3,
      qty_in: 0,
      qty_out: 10,
      location: "SRD",
      movement_kind: "out_usage",
    },
    {
      id: "m3",
      period_month: "2026-12-01",
      item_code: "3304051",
      movement_date: "2026-12-10",
      day: 10,
      qty_in: 0,
      qty_out: 20,
      location: "Baduy Condo",
      movement_kind: "out_usage",
    },
    {
      id: "m4",
      period_month: "2026-12-01",
      item_code: "3304051",
      movement_date: "2026-12-12",
      day: 12,
      qty_in: 0,
      qty_out: 5,
      location: null,
      movement_kind: "transfer_out",
    },
    {
      id: "m5",
      period_month: "2026-12-01",
      item_code: "3304007",
      movement_date: "2026-12-10",
      day: 10,
      qty_in: 0,
      qty_out: 10,
      location: "SRD",
      movement_kind: "out_usage",
    },
    // Baris terekonsiliasi tidak boleh terhitung ganda
    {
      id: "m-dup",
      period_month: "2026-12-01",
      item_code: "3304007",
      movement_date: "2026-12-10",
      day: 10,
      qty_in: 0,
      qty_out: 99,
      location: "SRD",
      movement_kind: "out_usage",
      reconciled_by_movement_id: "m5",
    },
  ];

  const transfers: StoreTransferRow[] = [];

  it("menggunakan angka penuh bulan saat seluruh mutasi berada di dalam rentang terpilih", () => {
    const res = computeStorePeriodSummary({
      store: "hk",
      items,
      movements,
      transfers,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
    });
    expect(res.isFullMonth).toBe(true);
    expect(res.totals).toEqual({
      awal: 450_000,
      masuk: 0,
      ingoing: 100_000,
      keluar: 110_000,
      outgoing: 10_000,
      akhir: 430_000,
    });
    expect(res.topItems.map((i) => i.item_code)).toEqual(["3304051", "3304007"]);
  });

  it("menghitung ulang saldo awal, mutasi, saldo akhir, pemakaian lokasi, dan barang keluar khusus untuk sub-periode", () => {
    // Sub-periode 10-12 Des:
    // Dental Kit awal 10 Des = 100 + 50 (2 Des) - 10 (3 Des) = 140 -> Rp 280.000
    //   10 Des OUT 20 (Rp 40.000), 12 Des Outgoing 5 (Rp 10.000) -> akhir = 115 (Rp 230.000)
    // Guest Sleeper awal 10 Des = 50 -> Rp 250.000
    //   10 Des OUT 10 (Rp 50.000) -> akhir = 40 (Rp 200.000)
    const res = computeStorePeriodSummary({
      store: "hk",
      items,
      movements,
      transfers,
      dateFrom: "2026-12-10",
      dateTo: "2026-12-12",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
    });
    expect(res.isFullMonth).toBe(false);
    expect(res.totals).toEqual({
      awal: 530_000,
      masuk: 0,
      ingoing: 0,
      keluar: 90_000,
      outgoing: 10_000,
      akhir: 430_000,
    });
    expect(res.topItems).toEqual([
      { item_code: "3304007", item_name: "Guest Sleeper", unit: "Pcs", qty_out: 10, cost: 50_000 },
      { item_code: "3304051", item_name: "Dental Kit", unit: "Pcs", qty_out: 20, cost: 40_000 },
    ]);
    // Transfer out tidak masuk pemakaian lokasi; baris reconciled tidak dihitung ganda
    expect(res.usage.map((u) => ({ label: u.label, value: u.value }))).toEqual([
      { label: "SRD", value: 50_000 },
      { label: "Baduy Condo", value: 40_000 },
    ]);
  });

  it("menangani rentang tanpa transaksi dengan hasil 0 transaksi dan saldo tetap konsisten", () => {
    const res = computeStorePeriodSummary({
      store: "hk",
      items,
      movements,
      transfers,
      dateFrom: "2026-12-15",
      dateTo: "2026-12-17",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
    });
    expect(res.totals.keluar).toBe(0);
    expect(res.totals.outgoing).toBe(0);
    expect(res.totals.awal).toBe(430_000);
    expect(res.totals.akhir).toBe(430_000);
    expect(res.usage).toEqual([]);
    expect(res.topItems).toEqual([]);
  });

  it("tidak menganggap sub-rentang (dateFrom > monthStart) sebagai bulan penuh walau movements kosong", () => {
    const res = computeStorePeriodSummary({
      store: "hk",
      items,
      movements: [],
      transfers: [],
      dateFrom: "2026-12-18",
      dateTo: "2026-12-18",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
    });
    expect(res.isFullMonth).toBe(false);
    expect(res.totals.keluar).toBe(0);
    expect(res.totals.ingoing).toBe(0);
    expect(res.topItems).toEqual([]);
  });
});
