import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { reportPeriods, weekLabel, weekOptions } from "../marketing/ads-report.ts";
import { vhpBaselineStart, VHP_DATA_EPOCH } from "../marketing/vhp-load.ts";
import { hotelPeriods, vhpSection, type VhpWeek } from "../marketing/vhp-week.ts";
import { effectiveResortQuery, renderResort, resortReport, type ResortSide } from "./resort-report.ts";

const filledSide = (rev = 120_000_000): ResortSide => ({
  outlets: { "Front Office": rev * 0.6, "d'Bistro": rev * 0.4 },
  segments: [
    { segment: "FIT-TA", lodging: rev * 0.3 },
    { segment: "WALK IN", lodging: rev * 0.2 },
    { segment: "FIT", lodging: rev * 0.1 },
  ],
  stay: { rooms: 120, nights: 30, occ: 28.5, arr: 600_000 },
  purchase: 35_000_000,
});

const emptySide = (): ResortSide => ({
  outlets: {},
  segments: [],
  stay: null,
  purchase: 0,
  purchaseGapFrom: "2027-01-01",
});

describe("Year rollover S4: Laporan Resort anti penurunan palsu -100% (Rp 0)", () => {
  it("effectiveResortQuery pada 31 Des 2026 dan 1 Jan 2027 tetap membandingkan Des 2026 vs Nov 2026", () => {
    const dec31 = new Date("2026-12-31T03:00:00Z"); // 10:00 WIB 31 Des 2026
    const qDec31 = effectiveResortQuery({}, "2026-12-30", dec31);
    const pDec31 = reportPeriods(qDec31, dec31);
    expect(pDec31.current).toEqual({ since: "2026-12-01", until: "2026-12-30" });
    expect(pDec31.previous).toEqual({ since: "2026-11-01", until: "2026-11-30" });

    const jan1 = new Date("2027-01-01T01:00:00Z"); // 08:00 WIB 1 Jan 2027
    const qJan1 = effectiveResortQuery({}, "2026-12-31", jan1);
    const pJan1 = reportPeriods(qJan1, jan1);
    expect(pJan1.current).toEqual({ since: "2026-12-01", until: "2026-12-30" });
    expect(pJan1.previous).toEqual({ since: "2026-11-01", until: "2026-11-30" });
  });

  it("effectiveResortQuery pada pagi 2 Jan 2027 sebelum Night Audit mundur ke data selesai (Des 2026 / 31 Des 2026) di semua mode", () => {
    // 2 Jan 2027 pukul 01:00 WIB (18:00 UTC 1 Jan), Night Audit 03:07 belum jalan -> lastVhpDay masih 2026-12-31
    const jan2Early = new Date("2027-01-01T18:00:00Z");
    const lastDataDay = "2026-12-31";

    // Mode bulan default: jatuh balik ke Des 2026 vs Nov 2026 (bukan Jan 2027 Rp 0)
    const qBulan = effectiveResortQuery({}, lastDataDay, jan2Early);
    expect(qBulan).toEqual({ mode: "bulan", bulan: "2026-12" });
    const pBulan = reportPeriods(qBulan, jan2Early);
    expect(pBulan.current).toEqual({ since: "2026-12-01", until: "2026-12-30" });
    expect(pBulan.previous).toEqual({ since: "2026-11-01", until: "2026-11-30" });

    // Mode hari default: 31 Des 2026 vs 24 Des 2026 (bukan 1 Jan Rp 0)
    const qHari = effectiveResortQuery({ mode: "hari" }, lastDataDay, jan2Early);
    expect(qHari).toEqual({ mode: "hari", hari: "2026-12-31" });
    const pHari = reportPeriods(qHari, jan2Early);
    expect(pHari.current).toEqual({ since: "2026-12-31", until: "2026-12-31" });
    expect(pHari.previous).toEqual({ since: "2026-12-24", until: "2026-12-24" });

    // Mode bebas default: 7 hari terakhir yang punya data (25–31 Des 2026)
    const qBebas = effectiveResortQuery({ mode: "bebas" }, lastDataDay, jan2Early);
    expect(qBebas).toEqual({ mode: "bebas", since: "2026-12-25", until: "2026-12-31" });

    // Setelah Night Audit 2 Jan masuk (lastDataDay = 2027-01-01), otomatis pindah ke Jan 2027!
    const qAfterAudit = effectiveResortQuery({}, "2027-01-01", jan2Early);
    expect(qAfterAudit).toEqual({ mode: "bulan" });
    const pAfterAudit = reportPeriods(qAfterAudit, jan2Early);
    expect(pAfterAudit.current).toEqual({ since: "2027-01-01", until: "2027-01-01" });
    expect(pAfterAudit.previous).toEqual({ since: "2026-12-01", until: "2026-12-01" });
  });

  it("resortReport & renderResort mengosongkan angka (–, bukan Rp0 / -100%) bila periode Jan 2027 dipilih eksplisit sebelum Night Audit", () => {
    const jan2Early = new Date("2027-01-01T18:00:00Z"); // 2 Jan 01:00 WIB
    const periods = reportPeriods({ mode: "bulan", bulan: "2027-01" }, jan2Early);
    const h = hotelPeriods(periods.current, periods.previous, "2026-12-31");
    expect(h.cut).toBe(false);

    const report = resortReport({
      periods: {
        ...periods,
        title: "Laporan Resort per bulan",
        current: h.curr,
        previous: h.prev,
      },
      curr: emptySide(),
      prev: filledSide(120_000_000),
      lastDataDay: "2026-12-31",
      cut: h.cut,
    });

    const revRows = report.groups[0].rows;
    const totalRow = revRows.find((r) => r.metric === "Total revenue resort")!;
    expect(totalRow.curr).toBeNull();
    expect(totalRow.prev).toBe(120_000_000);
    expect(report.kpis.find((k) => k.label === "Total revenue resort")?.value).toBe("–");
    expect(report.highlights.join(" ")).not.toContain("turun 100%");
    expect(report.highlights.join(" ")).not.toContain("Rp0");
    expect(report.limits.join(" ")).toContain("31 Desember 2026");

    // Invarian istilah: bebas "hotel" dan "VRP"
    expect(JSON.stringify(report)).not.toMatch(/hotel/i);
    expect(JSON.stringify(report)).not.toMatch(/\bVRP\b/);

    const html = renderResort(report, jan2Early);
    expect(html).not.toContain("Turun 100%");
    expect(html).not.toContain("→ Rp0");
    expect(html).toContain("31 Desember 2026");
  });

  it("vhpSection mengosongkan periode tanpa data (pagi 2 Jan) dan menolak perbandingan tidak setara bila salah satu pekan parsial", () => {
    const jan1Period: VhpWeek = {
      period: { since: "2027-01-01", until: "2027-01-01" },
      segments: [],
      lastDataDay: "2026-12-31",
      stay: null,
    };
    const dec1Period: VhpWeek = {
      period: { since: "2026-12-01", until: "2026-12-01" },
      segments: [{ segment: "FIT", revenue: 15_000_000, lodging: 15_000_000, roomNights: 20 }],
      lastDataDay: "2026-12-31",
      stay: { rooms: 20, nights: 1, occ: 32.8, arr: 750_000 },
    };
    const avg = {
      weeks: 52,
      fit: { revenue: 10_000_000, roomNights: 12 },
      walkIn: { revenue: 20_000_000, roomNights: 25 },
      fitTa: { revenue: 40_000_000, roomNights: 60 },
      other: { revenue: 5_000_000, roomNights: 5 },
      roomRevenue: 75_000_000,
      guestRevenue: 70_000_000,
      roomNights: 102,
      perSegment: {},
    };

    const res = vhpSection(jan1Period, dec1Period, avg, { curr: { cost: 500_000 }, prev: { cost: 500_000 } });
    expect(res.group.rows.find((r) => r.metric === "FIT")?.curr).toBeNull();
    expect(res.verdict).toBeNull();
    expect(res.limits.join(" ")).toContain("Belum ada data resort");
  });
});

describe("Year rollover S4: label pekan lintas tahun (ads-report.ts) & jendela baseline bergulir (vhp-load.ts)", () => {
  it("weekLabel, weekOptions, dan reportPeriods menampilkan kedua tahun pada pekan 28 Des 2026 – 3 Jan 2027", () => {
    const crossWeek = { since: "2026-12-28", until: "2027-01-03" };
    expect(weekLabel(crossWeek)).toBe("28 Des 2026–3 Jan 2027");
    expect(weekLabel({ since: "2026-12-21", until: "2026-12-27" })).toBe("21–27 Des");
    expect(weekLabel({ since: "2026-10-26", until: "2026-11-01" })).toBe("26 Okt–1 Nov");

    const tueJan5 = new Date("2027-01-05T03:00:00Z"); // Selasa 5 Jan 2027, 10:00 WIB
    const options = weekOptions(tueJan5, "Asia/Jakarta", 3);
    expect(options).toEqual([
      { value: "2026-12-28", label: "28 Des 2026–3 Jan 2027" },
      { value: "2026-12-21", label: "21–27 Des 2026" },
      { value: "2026-12-14", label: "14–20 Des 2026" },
    ]);

    const periods = reportPeriods({ mode: "minggu" }, tueJan5);
    expect(periods.current).toEqual({ since: "2026-12-28", until: "2027-01-03" });
    expect(periods.previous).toEqual({ since: "2026-12-21", until: "2026-12-27" });
    expect(periods.labels).toEqual({
      prev: "Pekan 21–27 Des",
      curr: "Pekan 28 Des 2026–3 Jan 2027",
    });
  });

  it("vhpBaselineStart menjaga jendela bergulir 12–24 bulan pada 2026–2035+ dan tidak melewati awal operasi 2026-01-01", () => {
    expect(VHP_DATA_EPOCH).toBe("2026-01-01");
    expect(vhpBaselineStart("2026-12-31")).toBe("2026-01-01");
    expect(vhpBaselineStart("2027-01-05")).toBe("2026-01-01");
    expect(vhpBaselineStart("2027-12-31")).toBe("2026-01-01");
    expect(vhpBaselineStart("2028-01-02")).toBe("2027-01-01");
    expect(vhpBaselineStart("2030-06-15")).toBe("2029-01-01");
    expect(vhpBaselineStart("2035-11-20")).toBe("2034-01-01");
  });
});
