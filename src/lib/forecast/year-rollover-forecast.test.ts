import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildCalendarFeatures,
  describeCalendarDrivers,
  isIndonesiaHoliday,
  isIndonesiaLongWeekend,
} from "./calendar-features";
import { loadForecastDatasetForProperty, resolveForecastLoadYears } from "./pipeline";

describe("Forecast year-rollover (jendela 2 tahun dinamis, kalender 2027..2040+, tanpa hardcode 2026-01-01)", () => {
  it("resolveForecastLoadYears selalu memuat [currentYear - 1, currentYear] termasuk setelah 1 April", () => {
    expect(resolveForecastLoadYears("2027-01-01")).toEqual(["2026", "2027"]);
    expect(resolveForecastLoadYears("2027-04-01")).toEqual(["2026", "2027"]);
    expect(resolveForecastLoadYears("2027-12-31")).toEqual(["2026", "2027"]);
    expect(resolveForecastLoadYears("2030-01-01")).toEqual(["2029", "2030"]);
    expect(resolveForecastLoadYears("2037-01-01")).toEqual(["2036", "2037"]);
  });

  it("loadForecastDatasetForProperty pada 2027-04-01 tetap memuat data VHP tahun 2026 dan 2027", async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];

    function makeQueryBuilder(data: unknown[] = [], count = 0) {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        is: () => builder,
        gte: () => builder,
        lte: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => Promise.resolve({ data, error: null }),
        range: () => Promise.resolve({ data, error: null }),
        then: (resolve: (val: unknown) => void) => resolve({ data, count, error: null }),
      };
      return builder;
    }

    const mockSupabase = {
      from: (table: string) => {
        if (table === "weekly_outlet_metrics") {
          return makeQueryBuilder([{ outlet_name: "Front Office" }]);
        }
        return makeQueryBuilder([], 0);
      },
      rpc: (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        const rows =
          fn === "revenue_by_day" && args.p_from === "2026-01-01"
            ? [{ sale_date: "2026-06-15", outlet_name: "Front Office", revenue: 15_000_000 }]
            : fn === "revenue_by_day" && args.p_from === "2027-01-01"
              ? [{ sale_date: "2027-03-31", outlet_name: "Front Office", revenue: 22_000_000 }]
              : [];
        return {
          range: () => Promise.resolve({ data: rows, error: null }),
        };
      },
    };

    const dataset = await loadForecastDatasetForProperty(
      "prop-test-rollover",
      mockSupabase as never,
      "2027-04-01",
    );

    const revRpcFroms = rpcCalls
      .filter((c) => c.fn === "revenue_by_day")
      .map((c) => c.args.p_from);
    expect(revRpcFroms).toEqual(["2026-01-01", "2027-01-01"]);
    expect(dataset.dailyRevenue.map((d) => d.date)).toEqual(["2026-06-15", "2027-03-31"]);
    expect(dataset.dataUntil).toBe("2027-03-31");
  });

  it("calendar-features mengenali libur nasional, cuti bersama, long weekend, Ramadhan, dan libur sekolah melampaui 2027 hingga 2030, 2037, dan 2040", () => {
    // 2027-01-01 (Tahun Baru 2027, Jumat -> long weekend + Nataru + school holiday)
    const f2027 = buildCalendarFeatures("2027-01-01");
    expect(f2027.isNationalHoliday).toBe(1);
    expect(f2027.isLongWeekend).toBe(1);
    expect(f2027.isSchoolHoliday).toBe(1);
    expect(f2027.isNataru).toBe(1);

    // 2027-04-01 (Kamis biasa pasca Paskah 2027)
    const f2027Apr = buildCalendarFeatures("2027-04-01");
    expect(f2027Apr.isNationalHoliday).toBe(0);
    expect(f2027Apr.isLongWeekend).toBe(0);

    // 2028 (melampaui batas lama 2027!): Idul Fitri 2028-02-26 + Cuti Bersama 2028-02-28
    expect(isIndonesiaHoliday("2028-02-26")).toEqual({ isNationalHoliday: true, isCutiBersama: false });
    expect(isIndonesiaHoliday("2028-02-28")).toEqual({ isNationalHoliday: false, isCutiBersama: true });
    expect(isIndonesiaLongWeekend("2028-02-28")).toBe(true);
    expect(buildCalendarFeatures("2028-02-10").isRamadan).toBe(1);

    // 2030: Tahun Baru 2030-01-01, Paskah 2030-04-21, HUT RI 2030-08-17
    expect(isIndonesiaHoliday("2030-01-01").isNationalHoliday).toBe(true);
    expect(isIndonesiaHoliday("2030-04-21").isNationalHoliday).toBe(true);
    expect(isIndonesiaHoliday("2030-08-17").isNationalHoliday).toBe(true);
    expect(buildCalendarFeatures("2030-01-01").isNataru).toBe(1);
    expect(buildCalendarFeatures("2030-01-01").isSchoolHoliday).toBe(1);

    // 2037 (melampaui batas 2036!):
    // - 2037-01-01 Tahun Baru
    // - 2037-08-17 (Senin HUT RI ke-92) -> Sabtu 15 + Minggu 16 + Senin 17 = Long Weekend!
    // - 2037-12-25 Natal + Nataru + Libur Sekolah
    expect(isIndonesiaHoliday("2037-01-01").isNationalHoliday).toBe(true);
    expect(isIndonesiaHoliday("2037-05-01").isNationalHoliday).toBe(true);
    expect(isIndonesiaHoliday("2037-06-01").isNationalHoliday).toBe(true);
    expect(isIndonesiaHoliday("2037-08-17").isNationalHoliday).toBe(true);
    expect(isIndonesiaLongWeekend("2037-08-17")).toBe(true);
    const natal2037 = buildCalendarFeatures("2037-12-25");
    expect(natal2037.isNationalHoliday).toBe(1);
    expect(natal2037.isNataru).toBe(1);
    expect(natal2037.isSchoolHoliday).toBe(1);
    expect(describeCalendarDrivers("2037-08-17").some((d) => /kemerdekaan/i.test(d))).toBe(true);

    // 2040: tetap aktif otomatis tanpa maintenance tahunan
    expect(isIndonesiaHoliday("2040-01-01").isNationalHoliday).toBe(true);
    expect(isIndonesiaHoliday("2040-08-17").isNationalHoliday).toBe(true);
    expect(buildCalendarFeatures("2040-06-25").isSchoolHoliday).toBe(1);
  });

  it("models.ts tidak lagi menanam fallback literal 2026-01-01", () => {
    const modelsSource = readFileSync(
      path.resolve(process.cwd(), "src/lib/forecast/models.ts"),
      "utf8",
    );
    expect(modelsSource).not.toContain('?? "2026-01-01"');
  });
});
