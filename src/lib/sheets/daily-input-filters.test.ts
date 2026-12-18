import { describe, expect, it } from "vitest";
import {
  applyDailyInputFiltersAndSort,
  areAllOptionsChecked,
  collectColumnValueOptions,
  countActiveColumnFilters,
  describeColumnFilter,
  matchesAllColumnFilters,
  normalizeFilterNumber,
  resolveCheckedValuesForRule,
  type DailyInputRowMetrics,
} from "./daily-input-filters";

interface SampleItem {
  code: string;
  metrics: DailyInputRowMetrics;
}

const ROWS: SampleItem[] = [
  {
    code: "A-ZERO",
    metrics: { stock_awal: 10, in: 0, in_transfer: 0, out: 0, outgoing: 0, stock_akhir: 10 },
  },
  {
    code: "B-IN-TR",
    metrics: { stock_awal: 5, in: 0, in_transfer: 24, out: 0, outgoing: 0, stock_akhir: 29 },
  },
  {
    code: "C-OUT",
    metrics: { stock_awal: 20, in: 0, in_transfer: 0, out: 12, outgoing: 0, stock_akhir: 8 },
  },
  {
    code: "D-BOTH-NEG",
    metrics: { stock_awal: 0, in: 3, in_transfer: 2, out: 8, outgoing: 1, stock_akhir: -4 },
  },
];

describe("daily-input-filters (filter kolom ala Excel untuk /data-sheets)", () => {
  it("menormalisasi -0 dan derau floating point kecil menjadi 0 bersih", () => {
    expect(Object.is(normalizeFilterNumber(-0), 0)).toBe(true);
    expect(normalizeFilterNumber(1e-9)).toBe(0);
    expect(normalizeFilterNumber(null)).toBe(0);
    expect(normalizeFilterNumber(undefined)).toBe(0);
    expect(normalizeFilterNumber(2.34567)).toBe(2.3457);
  });

  it("menyaring baris untuk menyembunyikan 0 (> 0 / != 0) pada IN TRANSFER, OUT, OUTGOING, dan STOK AKHIR", () => {
    const onlyInTransfer = applyDailyInputFiltersAndSort(
      ROWS,
      (r) => r.metrics,
      { in_transfer: { mode: "gt_zero" } },
      null,
    );
    expect(onlyInTransfer.map((r) => r.code)).toEqual(["B-IN-TR", "D-BOTH-NEG"]);

    const onlyOut = applyDailyInputFiltersAndSort(
      ROWS,
      (r) => r.metrics,
      { out: { mode: "gt_zero" } },
      null,
    );
    expect(onlyOut.map((r) => r.code)).toEqual(["C-OUT", "D-BOTH-NEG"]);

    const onlyNegativeEnding = applyDailyInputFiltersAndSort(
      ROWS,
      (r) => r.metrics,
      { stock_akhir: { mode: "lt_zero" } },
      null,
    );
    expect(onlyNegativeEnding.map((r) => r.code)).toEqual(["D-BOTH-NEG"]);

    // Gabungan logika AND seperti Excel AutoFilter
    const combo = applyDailyInputFiltersAndSort(
      ROWS,
      (r) => r.metrics,
      {
        in_transfer: { mode: "gt_zero" },
        outgoing: { mode: "gt_zero" },
      },
      null,
    );
    expect(combo.map((r) => r.code)).toEqual(["D-BOTH-NEG"]);
    expect(countActiveColumnFilters({ in_transfer: { mode: "gt_zero" }, out: { mode: "all" } })).toBe(1);
  });

  it("mendukung checklist nilai spesifik ala Excel (mis. hapus centang 0) dan kasus pilihan kosong", () => {
    const options = collectColumnValueOptions(
      ROWS.map((r) => r.metrics),
      "in_transfer",
    );
    expect(options).toEqual([
      { value: 0, count: 2 },
      { value: 2, count: 1 },
      { value: 24, count: 1 },
    ]);

    const nonZeroVals = options.filter((o) => o.value !== 0).map((o) => o.value);
    const res = applyDailyInputFiltersAndSort(
      ROWS,
      (r) => r.metrics,
      { in_transfer: { mode: "values", selectedValues: nonZeroVals } },
      { col: "in_transfer", dir: "desc" },
    );
    expect(res.map((r) => r.code)).toEqual(["B-IN-TR", "D-BOTH-NEG"]);

    // Checklist kosong mengembalikan 0 baris (bukan seluruh baris)
    expect(
      matchesAllColumnFilters(ROWS[0].metrics, { in_transfer: { mode: "values", selectedValues: [] } }),
    ).toBe(false);

    // Resolve checklist untuk aturan gt_zero hanya mencentang nilai > 0
    expect([...resolveCheckedValuesForRule(options, { mode: "gt_zero" })]).toEqual([2, 24]);

    // Nilai lama [1, 2] pada hari baru beropsi [0, 3] (jumlah sama = 2) tidak boleh dianggap "semua tercentang"
    const otherDayOptions = [
      { value: 0, count: 5 },
      { value: 3, count: 2 },
    ];
    const staleChecked = resolveCheckedValuesForRule(otherDayOptions, { mode: "values", selectedValues: [1, 2] });
    expect([...staleChecked]).toEqual([]);
    expect(areAllOptionsChecked(otherDayOptions, staleChecked)).toBe(false);
    expect(areAllOptionsChecked(otherDayOptions, new Set([1, 2]))).toBe(false);
    expect(areAllOptionsChecked(otherDayOptions, new Set([0, 3]))).toBe(true);
  });

  it("menghasilkan label chip filter Bahasa Indonesia yang ringkas", () => {
    expect(describeColumnFilter("In Transfer", { mode: "gt_zero" })).toBe("In Transfer: > 0");
    expect(describeColumnFilter("Stok Akhir", { mode: "non_zero" })).toBe("Stok Akhir: ≠ 0");
    expect(describeColumnFilter("OUT", { mode: "zero_only" })).toBe("OUT: = 0");
    expect(describeColumnFilter("Stok Akhir", { mode: "lt_zero" })).toBe("Stok Akhir: < 0");
    expect(describeColumnFilter("OUT", { mode: "values", selectedValues: [2, 12] })).toBe("OUT: 2, 12");
    expect(describeColumnFilter("OUT", { mode: "values", selectedValues: [1, 2, 3] })).toBe("OUT: 3 nilai");
  });
});
