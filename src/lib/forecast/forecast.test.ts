import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  addIsoDays,
  buildCalendarFeatures,
  diffIsoDays,
  isIndonesiaHoliday,
  isIndonesiaLongWeekend,
} from "./calendar-features";
import {
  buildDailyExogenousSeries,
  buildFeatureVectorForDate,
  classifyNewsArticle,
  FEATURE_NAMES,
} from "./feature-builder";
import {
  ALL_BASE_MODEL_IDS,
  computeForecastMetrics,
  evaluateAndFitOutletModels,
  predictOutletHorizon,
} from "./models";
import { isProductionStorageWriteAllowed, trainRevenueForecast } from "./pipeline";
import { FORECAST_HORIZON_MAX_DAYS, FORECAST_OUTLETS, type ForecastDatasetInput } from "./types";

describe("calendar-features (kalender resort Indonesia 2026-2027)", () => {
  it("menghitung aritmetika tanggal ISO UTC secara akurat lintas bulan dan tahun", () => {
    expect(addIsoDays("2026-11-29", 1)).toBe("2026-11-30");
    expect(addIsoDays("2026-11-29", 14)).toBe("2026-12-13");
    expect(addIsoDays("2026-12-30", 5)).toBe("2027-01-04");
    expect(diffIsoDays("2026-11-29", "2026-12-13")).toBe(14);
    expect(diffIsoDays("2026-12-13", "2026-11-29")).toBe(-14);
  });

  it("mengenali libur nasional, cuti bersama, long weekend, efek gajian, dan Nataru 2026-2027", () => {
    // 14-17 Mei 2026: Kenaikan Yesus Kristus (Kamis) + Cuti Bersama (Jumat) + Sabtu-Minggu
    expect(isIndonesiaHoliday("2026-05-14")).toEqual({ isNationalHoliday: true, isCutiBersama: false });
    expect(isIndonesiaHoliday("2026-05-15")).toEqual({ isNationalHoliday: false, isCutiBersama: true });
    expect(isIndonesiaLongWeekend("2026-05-15")).toBe(true);
    expect(isIndonesiaLongWeekend("2026-05-16")).toBe(true);
    expect(isIndonesiaLongWeekend("2026-05-12")).toBe(false);

    // 25 Des 2026 (Jumat Natal) -> long weekend + Nataru + payday
    const natal = buildCalendarFeatures("2026-12-25");
    expect(natal.isNationalHoliday).toBe(1);
    expect(natal.isLongWeekend).toBe(1);
    expect(natal.isNataru).toBeGreaterThan(0.7);
    expect(natal.isPaydayWindow).toBe(1);
    expect(natal.isSchoolHoliday).toBe(1);

    // 1 Jan 2027 (Tahun Baru 2027, Jumat) -> libur nasional & long weekend & Nataru
    const newYear2027 = buildCalendarFeatures("2027-01-01");
    expect(newYear2027.isNationalHoliday).toBe(1);
    expect(newYear2027.isLongWeekend).toBe(1);
    expect(newYear2027.isNataru).toBeGreaterThan(0.7);

    // Hari kerja biasa di awal Desember (Selasa 8 Des 2026) -> bukan libur, bukan gajian, bukan Nataru
    const normalTue = buildCalendarFeatures("2026-12-08");
    expect(normalTue.isNationalHoliday).toBe(0);
    expect(normalTue.isLongWeekend).toBe(0);
    expect(normalTue.isPaydayWindow).toBe(0);
    expect(normalTue.isNataru).toBe(0);
    expect(normalTue.dowTue).toBe(1);
    expect(normalTue.isSatSun).toBe(0);

    // Sabtu 5 Des 2026 -> akhir pekan & holiday eve untuk Jumat 4 Des
    expect(buildCalendarFeatures("2026-12-05").isSatSun).toBe(1);
    expect(buildCalendarFeatures("2026-12-04").isHolidayEve).toBe(1);
    expect(buildCalendarFeatures("2026-12-04").isFriSat).toBe(1);
  });

  it("menghasilkan fitur harmonik Fourier terbatas di [-1, 1]", () => {
    const f = buildCalendarFeatures("2026-11-30");
    for (const v of [f.fourierYrSin1, f.fourierYrCos1, f.fourierYrSin2, f.fourierYrCos2, f.fourierMoSin1, f.fourierMoCos1]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe("feature-builder (klasifikasi berita, anti-leakage, dan lag rekursif)", () => {
  it("membedakan berita bencana Gunung Anak Krakatau Anyer-Banten dari derau Krakatau Steel dan Pantai Serang Blitar", () => {
    const krakatau = classifyNewsArticle({
      publishedDate: "2026-11-15",
      title: "Abu Vulkanik Gunung Anak Krakatau Sampai ke Cilegon, Warga Diminta Waspada",
    });
    expect(krakatau.isLocalRelevant).toBe(true);
    expect(krakatau.disasterSeverity).toBeGreaterThanOrEqual(1.5);
    expect(krakatau.tourismPositive).toBe(0);

    const caritaDrop = classifyNewsArticle({
      publishedDate: "2026-11-09",
      title: "Kunjungan Wisata ke Pantai Carita Anjlok Seusai Erupsi Anak Krakatau",
    });
    expect(caritaDrop.isLocalRelevant).toBe(true);
    expect(caritaDrop.disasterSeverity).toBeGreaterThan(1.0);

    // Derau industri Krakatau Steel bukan bencana vulkanik
    const steel = classifyNewsArticle({
      publishedDate: "2026-11-20",
      title: "Krakatau Steel Gandeng Perusahaan Bangun Terminal LNG di Cilegon",
    });
    expect(steel.disasterSeverity).toBe(0);

    // Derau luar daerah: Pantai Serang Blitar (Jawa Timur), bukan Serang Banten
    const blitar = classifyNewsArticle({
      publishedDate: "2026-11-24",
      title: "Banjir Besar Terjang Pantai Serang Blitar, 100 KK Terdampak",
    });
    expect(blitar.isLocalRelevant).toBe(false);
    expect(blitar.disasterSeverity).toBe(0);

    // Berita positif pariwisata Anyer
    const positive = classifyNewsArticle({
      publishedDate: "2026-11-21",
      title: "Pesona Pantai Anyer Tak Pernah Pudar, Deretan Wisata Bahari dan Festival Budaya Ramai Dikunjungi",
    });
    expect(positive.isLocalRelevant).toBe(true);
    expect(positive.tourismPositive).toBeGreaterThan(0);
    expect(positive.disasterSeverity).toBe(0);
  });

  it("menerapkan anti-kebocoran ketat pada Desember (t > dataUntil): berita, iklan, ulasan, dan okupansi > dataUntil diabaikan", () => {
    const baseDataset: ForecastDatasetInput = {
      propertyId: "prop-test",
      dataUntil: "2026-11-29",
      dailyRevenue: [
        { date: "2026-11-22", outlets: { "Front Office": 20_000_000, "Sunset Grill": 5_000_000 } },
        { date: "2026-11-29", outlets: { "Front Office": 25_000_000, "Sunset Grill": 6_000_000 } },
      ],
      occupancy: [
        { date: "2026-11-22", rooms: 30, lodging: 15_000_000, pkg: 2_000_000 },
        { date: "2026-11-29", rooms: 35, lodging: 18_000_000, pkg: 2_500_000 },
      ],
      promosAndEvents: [
        {
          id: "ev-dec",
          outlet: "d'Bar Karaoke & DBC",
          entryKind: "event",
          title: "DJ Night Desember",
          start: "2026-12-05",
          end: "2026-12-05",
          discountPct: null,
        },
      ],
      adsDaily: [{ date: "2026-11-28", cost: 300_000, clicks: 120, contacts: 8 }],
      socialDaily: [{ date: "2026-11-28", outlet: "d'Bar Karaoke & DBC", postCount: 2, engagement: 350 }],
      competitorDaily: [{ date: "2026-11-28", activePromoCount: 5, avgRate: 1_200_000 }],
      reviewsDaily: [{ date: "2026-11-28", ownReviewCount: 3, ownAvgRating: 4.7, ownPositiveShare: 1.0 }],
      newsArticles: [
        {
          publishedDate: "2026-11-27",
          title: "Aktivitas Erupsi Gunung Anak Krakatau Waspada di Selat Sunda Anyer",
        },
      ],
      tpkMonthly: [{ period: "2026-03-01", valuePct: 47.14 }],
    };

    const mutatedFutureDataset: ForecastDatasetInput = {
      ...baseDataset,
      // Tambahkan data masa depan (> dataUntil) yang TIDAK BOLEH bocor ke prediksi Desember!
      occupancy: [
        ...baseDataset.occupancy,
        { date: "2026-12-01", rooms: 61, lodging: 99_000_000, pkg: 9_000_000 },
      ],
      adsDaily: [
        ...baseDataset.adsDaily,
        { date: "2026-12-02", cost: 9_999_000, clicks: 9_000, contacts: 500 },
      ],
      newsArticles: [
        ...baseDataset.newsArticles,
        {
          publishedDate: "2026-12-03",
          title: "Erupsi Dahsyat Gunung Anak Krakatau Picu Tsunami Anyer",
        },
      ],
      reviewsDaily: [
        ...baseDataset.reviewsDaily,
        { date: "2026-12-02", ownReviewCount: 99, ownAvgRating: 1.0, ownPositiveShare: 0 },
      ],
      competitorDaily: [
        ...baseDataset.competitorDaily,
        { date: "2026-12-05", activePromoCount: 9999, avgRate: 9_999_000 },
      ],
      socialDaily: [
        ...baseDataset.socialDaily,
        { date: "2026-12-02", outlet: "d'Bar Karaoke & DBC", postCount: 99, engagement: 99_999 },
      ],
      tpkMonthly: [
        ...baseDataset.tpkMonthly,
        { period: "2026-12-01", valuePct: 99.9 },
      ],
    };

    const exoBase = buildDailyExogenousSeries(baseDataset, "2026-11-22", "2026-12-13");
    const exoMutated = buildDailyExogenousSeries(mutatedFutureDataset, "2026-11-22", "2026-12-13");

    const revHistory = new Map<string, number>([
      ["2026-11-22", 20_000_000],
      ["2026-11-29", 25_000_000],
    ]);
    const totalHistory = new Map<string, number>([
      ["2026-11-22", 25_000_000],
      ["2026-11-29", 31_000_000],
    ]);

    const fBase = buildFeatureVectorForDate({
      outlet: "d'Bar Karaoke & DBC",
      date: "2026-12-05",
      dataUntil: "2026-11-29",
      outletSeries: revHistory,
      totalSeries: totalHistory,
      exogenous: exoBase,
    });
    const fMutated = buildFeatureVectorForDate({
      outlet: "d'Bar Karaoke & DBC",
      date: "2026-12-05",
      dataUntil: "2026-11-29",
      outletSeries: revHistory,
      totalSeries: totalHistory,
      exogenous: exoMutated,
    });

    expect(fBase.values.length).toBe(FEATURE_NAMES.length);
    expect(fBase.values).toEqual(fMutated.values);

    // Event terjadwal 5 Des terbaca pada fitur dan berita 27 Nov meluruh wajar (positif pada 30 Nov, makin kecil di 5 Des)
    const idxEvent = FEATURE_NAMES.indexOf("has_scheduled_event");
    const idxDisaster14 = FEATURE_NAMES.indexOf("news_disaster_risk_14d");
    expect(fBase.values[idxEvent]).toBe(1);

    const fNov30 = buildFeatureVectorForDate({
      outlet: "d'Bar Karaoke & DBC",
      date: "2026-11-30",
      dataUntil: "2026-11-29",
      outletSeries: revHistory,
      totalSeries: totalHistory,
      exogenous: exoBase,
    });
    expect(fNov30.values[idxDisaster14]).toBeGreaterThan(fBase.values[idxDisaster14]);
    expect(fBase.values[idxDisaster14]).toBeGreaterThan(0);
  });
});

function buildSyntheticResortDataset(opts?: {
  addDecEvent?: boolean;
  addDecPromo?: boolean;
  addNovKrakatauShock?: boolean;
  mutateFutureActuals?: boolean;
}): ForecastDatasetInput {
  const start = "2026-01-01";
  const dataUntil = "2026-11-29";
  const dailyRevenue: ForecastDatasetInput["dailyRevenue"] = [];
  const occupancy: ForecastDatasetInput["occupancy"] = [];
  const promosAndEvents: ForecastDatasetInput["promosAndEvents"] = [
    // Event historis untuk melatih respons model terhadap event terjadwal
    {
      id: "ev-hist-1",
      outlet: "d'Bar Karaoke & DBC",
      entryKind: "event",
      title: "Beach Party Juli",
      start: "2026-07-18",
      end: "2026-07-18",
      discountPct: null,
    },
    {
      id: "ev-hist-2",
      outlet: "d'Bar Karaoke & DBC",
      entryKind: "event",
      title: "Live DJ September",
      start: "2026-09-12",
      end: "2026-09-12",
      discountPct: null,
    },
    {
      id: "ev-hist-3",
      outlet: "d'Bar Karaoke & DBC",
      entryKind: "event",
      title: "Rainy Party November",
      start: "2026-11-27",
      end: "2026-11-27",
      discountPct: null,
    },
    // Promo historis
    {
      id: "pr-hist-1",
      outlet: "Sunset Grill",
      entryKind: "promo",
      title: "Promo Seafood 20%",
      start: "2026-08-01",
      end: "2026-08-20",
      discountPct: 20,
    },
    {
      id: "pr-hist-2",
      outlet: "Sunset Grill",
      entryKind: "promo",
      title: "Promo Grill November 25%",
      start: "2026-11-01",
      end: "2026-11-15",
      discountPct: 25,
    },
  ];
  if (opts?.addDecEvent) {
    promosAndEvents.push({
      id: "ev-dec-probe",
      outlet: "d'Bar Karaoke & DBC",
      entryKind: "event",
      title: "DJ Night Desember",
      start: "2026-12-05",
      end: "2026-12-05",
      discountPct: null,
    });
  }
  if (opts?.addDecPromo) {
    promosAndEvents.push({
      id: "pr-dec-probe",
      outlet: "Sunset Grill",
      entryKind: "promo",
      title: "Promo Akhir Tahun Sunset 30%",
      start: "2026-12-01",
      end: "2026-12-10",
      discountPct: 30,
    });
  }

  const newsArticles: ForecastDatasetInput["newsArticles"] = [
    // Shock berita Krakatau historis di awal Okt & awal Nov
    {
      publishedDate: "2026-10-03",
      title: "Erupsi Gunung Anak Krakatau Picu Abu Vulkanik ke Wilayah Anyer Cilegon",
    },
    {
      publishedDate: "2026-10-04",
      title: "Kunjungan Wisata ke Pantai Carita Anjlok Seusai Erupsi Anak Krakatau",
    },
    {
      publishedDate: "2026-11-08",
      title: "Erupsi Anak Krakatau Bikin Pariwisata di Carita Terancam",
    },
    {
      publishedDate: "2026-05-10",
      title: "Pesona Pantai Anyer dan Festival Wisata Bahari Banten Ramai Dikunjungi",
    },
  ];
  if (opts?.addNovKrakatauShock) {
    newsArticles.push(
      {
        publishedDate: "2026-11-29",
        title: "Erupsi Gunung Anak Krakatau Status Siaga, Abu Vulkanik Menuju Anyer dan Cilegon",
      },
      {
        publishedDate: "2026-11-29",
        title: "Gelombang Tinggi Selat Sunda dan Erupsi Anak Krakatau Ancam Wisata Pantai Anyer",
      },
    );
  }

  const adsDaily: ForecastDatasetInput["adsDaily"] = [];
  const socialDaily: ForecastDatasetInput["socialDaily"] = [];
  const competitorDaily: ForecastDatasetInput["competitorDaily"] = [];
  const reviewsDaily: ForecastDatasetInput["reviewsDaily"] = [];

  const totalDays = diffIsoDays(start, dataUntil);
  for (let i = 0; i <= totalDays; i++) {
    const d = addIsoDays(start, i);
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    const isSat = dow === 6;
    const isFri = dow === 5;
    const isSun = dow === 0;
    const wkMult = isSat ? 2.6 : isFri ? 1.55 : isSun ? 1.45 : 0.72;
    const seasonal = 1 + 0.12 * Math.sin((2 * Math.PI * i) / 365);
    const isKrakShock = (d >= "2026-10-03" && d <= "2026-10-10") || (d >= "2026-11-08" && d <= "2026-11-13");
    const shockMult = isKrakShock ? 0.72 : 1.0;
    const isDbcEvent = d === "2026-07-18" || d === "2026-09-12" || d === "2026-11-27";
    const isSgPromo = (d >= "2026-08-01" && d <= "2026-08-20") || (d >= "2026-11-01" && d <= "2026-11-15");

    const fo = Math.round(12_000_000 * wkMult * seasonal * shockMult);
    const dbc = Math.round(9_000_000 * wkMult * seasonal * shockMult * (isDbcEvent ? 2.1 : 1));
    const sg = Math.round(4_500_000 * wkMult * seasonal * shockMult * (isSgPromo ? 1.28 : 1));
    const bistro = Math.round(4_000_000 * wkMult * seasonal * shockMult);
    const spa = Math.round(650_000 * wkMult * seasonal * shockMult);
    const souv = isSat || isSun ? Math.round(450_000 * seasonal * shockMult) : 0;

    dailyRevenue.push({
      date: d,
      outlets: {
        "Front Office": fo,
        "d'Bar Karaoke & DBC": dbc,
        "Sunset Grill": sg,
        "d'Bistro": bistro,
        "d'Spa": spa,
        "Souvenir Shop & SR": souv,
      },
    });
    const rooms = Math.min(61, Math.max(4, Math.round(18 * wkMult * shockMult)));
    occupancy.push({ date: d, rooms, lodging: Math.round(fo * 0.8), pkg: Math.round(fo * 0.2) });
    adsDaily.push({ date: d, cost: 260_000 + (isSat ? 80_000 : 0), clicks: 90, contacts: 5 });
    socialDaily.push({ date: d, outlet: "d'Bar Karaoke & DBC", postCount: i % 3 === 0 ? 1 : 0, engagement: i % 3 === 0 ? 220 : 0 });
    competitorDaily.push({ date: d, activePromoCount: 6, avgRate: 1_150_000 });
    if (i % 4 === 0) reviewsDaily.push({ date: d, ownReviewCount: 2, ownAvgRating: 4.6, ownPositiveShare: 0.9 });
  }

  if (opts?.mutateFutureActuals) {
    // Sisipkan baris masa depan (Desember) pada SEMUA sumber teramati yang HARUS diabaikan 100%!
    for (let h = 1; h <= 14; h++) {
      const fd = addIsoDays(dataUntil, h);
      dailyRevenue.push({
        date: fd,
        outlets: {
          "Front Office": 999_000_000,
          "d'Bar Karaoke & DBC": 999_000_000,
          "Sunset Grill": 999_000_000,
          "d'Bistro": 999_000_000,
          "d'Spa": 999_000_000,
          "Souvenir Shop & SR": 999_000_000,
        },
      });
      competitorDaily.push({ date: fd, activePromoCount: 9999, avgRate: 9_999_000 });
      socialDaily.push({ date: fd, outlet: "d'Bar Karaoke & DBC", postCount: 99, engagement: 99_999 });
      adsDaily.push({ date: fd, cost: 99_000_000, clicks: 99_000, contacts: 9999 });
      reviewsDaily.push({ date: fd, ownReviewCount: 99, ownAvgRating: 1.0, ownPositiveShare: 0 });
    }
    newsArticles.push({
      publishedDate: "2026-12-02",
      title: "Erupsi Dahsyat Gunung Anak Krakatau Picu Tsunami Anyer",
    });
  }

  return {
    propertyId: "prop-test",
    dataUntil,
    horizonDays: 14,
    dailyRevenue,
    occupancy,
    promosAndEvents,
    adsDaily,
    socialDaily,
    competitorDaily,
    reviewsDaily,
    newsArticles,
    tpkMonthly: opts?.mutateFutureActuals
      ? [
          { period: "2026-03-01", valuePct: 47.14 },
          { period: "2026-12-01", valuePct: 99.9 },
        ]
      : [{ period: "2026-03-01", valuePct: 47.14 }],
  };
}

describe("models (6 kandidat model Pure-TS, expanding-window CV h=1..14, sensitivitas faktor)", () => {
  it("menghitung metrik WAPE, MAE, RMSE, dan sMAPE secara persis", () => {
    // actual = [100, 200], pred = [110, 180]
    // abs err = [10, 20], sum abs err = 30, sum actual = 300 -> WAPE = 10%
    // MAE = 15, MSE = (100 + 400)/2 = 250 -> RMSE = sqrt(250) ~= 15.8114
    const m = computeForecastMetrics([100, 200], [110, 180]);
    expect(m.wapePct).toBeCloseTo(10, 2);
    expect(m.mae).toBeCloseTo(15, 2);
    expect(m.rmse).toBeCloseTo(Math.sqrt(250), 2);
    expect(m.smapePct).toBeGreaterThan(9);
    expect(m.smapePct).toBeLessThan(11);
  });

  it("melatih seluruh 6 model dengan expanding-window CV h=1..14 secara deterministik dan memilih pemenang WAPE terendah", () => {
    const ds = buildSyntheticResortDataset();
    const fitA = evaluateAndFitOutletModels({
      outlet: "Front Office",
      dataset: ds,
      horizonDays: 14,
    });
    const fitB = evaluateAndFitOutletModels({
      outlet: "Front Office",
      dataset: ds,
      horizonDays: 14,
    });

    expect(ALL_BASE_MODEL_IDS.length).toBe(5);
    expect(fitA.cvMetrics.length).toBe(6);
    expect(fitA.winnerModelId).toBe(fitB.winnerModelId);
    expect(fitA.winnerMetrics.wapePct).toBeLessThan(25);
    expect(Number.isFinite(fitA.winnerMetrics.mae)).toBe(true);

    const futureA = predictOutletHorizon(fitA, ds, 14);
    const futureB = predictOutletHorizon(fitB, ds, 14);
    expect(Object.keys(futureA).length).toBe(14);
    expect(futureA).toEqual(futureB);

    // Sabtu (5 Des) harus lebih tinggi daripada hari kerja biasa (Selasa 8 Des)
    expect(futureA["2026-12-05"].predicted).toBeGreaterThan(futureA["2026-12-08"].predicted);
    for (const pt of Object.values(futureA)) {
      expect(pt.predicted).toBeGreaterThanOrEqual(0);
      expect(pt.low).toBeGreaterThanOrEqual(0);
      expect(pt.low).toBeLessThanOrEqual(pt.predicted);
      expect(pt.high).toBeGreaterThanOrEqual(pt.predicted);
      expect(pt.isFuture).toBe(true);
    }
  });

  it("bereaksi positif pada promo/event terjadwal Desember dan bereaksi negatif pada shock berita bencana Krakatau", () => {
    const baseDs = buildSyntheticResortDataset();
    const eventDs = buildSyntheticResortDataset({ addDecEvent: true });
    const promoDs = buildSyntheticResortDataset({ addDecPromo: true });
    const shockDs = buildSyntheticResortDataset({ addNovKrakatauShock: true });

    // 1. Sensitivitas event terjadwal pada d'Bar Karaoke & DBC (5 Des 2026)
    const dbcBaseFit = evaluateAndFitOutletModels({ outlet: "d'Bar Karaoke & DBC", dataset: baseDs, horizonDays: 14 });
    const dbcBasePred = predictOutletHorizon(dbcBaseFit, baseDs, 14);
    const dbcEventPred = predictOutletHorizon(dbcBaseFit, eventDs, 14);
    expect(dbcEventPred["2026-12-05"].predicted).toBeGreaterThan(dbcBasePred["2026-12-05"].predicted);
    expect(dbcEventPred["2026-12-05"].drivers).toContain("event terjadwal");

    // 2. Sensitivitas promo terjadwal pada Sunset Grill (5 Des 2026)
    const sgBaseFit = evaluateAndFitOutletModels({ outlet: "Sunset Grill", dataset: baseDs, horizonDays: 14 });
    const sgBasePred = predictOutletHorizon(sgBaseFit, baseDs, 14);
    const sgPromoPred = predictOutletHorizon(sgBaseFit, promoDs, 14);
    expect(sgPromoPred["2026-12-05"].predicted).toBeGreaterThan(sgBasePred["2026-12-05"].predicted);
    expect(sgPromoPred["2026-12-05"].drivers).toContain("promo aktif");

    // 3. Sensitivitas shock berita bencana Gunung Anak Krakatau pada Front Office (30 Nov - 2 Des 2026)
    const foBaseFit = evaluateAndFitOutletModels({ outlet: "Front Office", dataset: baseDs, horizonDays: 14 });
    const foBasePred = predictOutletHorizon(foBaseFit, baseDs, 14);
    const foShockPred = predictOutletHorizon(foBaseFit, shockDs, 14);
    expect(foShockPred["2026-11-30"].predicted).toBeLessThan(foBasePred["2026-11-30"].predicted);
    expect(foShockPred["2026-11-30"].drivers).toContain("risiko berita bencana");
  });
});

describe("pipeline (rekonsiliasi bottom-up, batas 14 hari, anti-leakage penuh, performa < 5 dtk, guard storage)", () => {
  it("menegakkan batas keras <= 14 hari, rekonsiliasi sum(outlet) === total, 0 nama AI / em dash, dan selesai < 5 detik", () => {
    const ds = buildSyntheticResortDataset({ addDecEvent: true, addDecPromo: true });
    // Minta 30 hari untuk membuktikan hard cap tetap memotong tepat di 14 hari!
    const t0 = performance.now();
    const artifact = trainRevenueForecast({ ...ds, horizonDays: 30 });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(5000);
    const { payload } = artifact;
    expect(payload.horizonDays).toBe(FORECAST_HORIZON_MAX_DAYS);
    expect(payload.dataUntil).toBe("2026-11-29");
    expect(payload.forecastFrom).toBe("2026-11-30");
    expect(payload.forecastTo).toBe("2026-12-13");

    const futureDates = Object.entries(payload.totalByDay)
      .filter(([, p]) => p.isFuture)
      .map(([d]) => d)
      .sort();
    expect(futureDates.length).toBe(14);
    expect(futureDates[0]).toBe("2026-11-30");
    expect(futureDates[futureDates.length - 1]).toBe("2026-12-13");

    // Verifikasi rekonsiliasi bottom-up sum(outlet) === total pada SETIAP hari (historis & masa depan).
    for (const [date, totalPt] of Object.entries(payload.totalByDay)) {
      let outletSum = 0;
      for (const outlet of FORECAST_OUTLETS) {
        const pt = payload.outletsByDay[outlet]?.[date];
        expect(pt, `missing ${outlet} on ${date}`).toBeDefined();
        expect(Number.isFinite(pt.predicted)).toBe(true);
        expect(pt.predicted).toBeGreaterThanOrEqual(0);
        expect(pt.low).toBeGreaterThanOrEqual(0);
        expect(pt.low).toBeLessThanOrEqual(pt.predicted);
        expect(pt.high).toBeGreaterThanOrEqual(pt.predicted);
        outletSum += pt.predicted;
      }
      expect(Math.abs(outletSum - totalPt.predicted)).toBeLessThanOrEqual(1);
      expect(totalPt.low).toBeGreaterThanOrEqual(0);
      expect(totalPt.low).toBeLessThanOrEqual(totalPt.predicted);
      expect(totalPt.high).toBeGreaterThanOrEqual(totalPt.predicted);
    }

    // Tidak boleh ada nama mesin AI atau em dash di label/driver mana pun!
    const allTexts = [
      payload.winnerModel,
      ...payload.leaderboard.map((l) => l.model),
      ...Object.values(payload.outletMeta).map((m) => m.winnerModel),
      ...Object.values(payload.totalByDay).flatMap((p) => p.drivers),
    ].join(" ");
    expect(allTexts).not.toMatch(/gemini|gpt|openai|claude|llama|anthropic/i);
    expect(allTexts).not.toContain("—");
  });

  it("membuktikan 0% kebocoran data Desember: mengubah aktual Desember menghasilkan prediksi identik bit-per-bit", () => {
    const clean = trainRevenueForecast(buildSyntheticResortDataset());
    const mutated = trainRevenueForecast(buildSyntheticResortDataset({ mutateFutureActuals: true }));

    expect(mutated.payload.totalByDay).toEqual(clean.payload.totalByDay);
    expect(mutated.payload.outletsByDay).toEqual(clean.payload.outletsByDay);
    expect(mutated.payload.overallWapePct).toBe(clean.payload.overallWapePct);
  });

  it("membuktikan pipeline penuh bereaksi terhadap promo, event, dan shock berita Anak Krakatau di Desember", () => {
    const base = trainRevenueForecast(buildSyntheticResortDataset()).payload;
    const withEvent = trainRevenueForecast(buildSyntheticResortDataset({ addDecEvent: true })).payload;
    const withPromo = trainRevenueForecast(buildSyntheticResortDataset({ addDecPromo: true })).payload;
    const withShock = trainRevenueForecast(buildSyntheticResortDataset({ addNovKrakatauShock: true })).payload;

    expect(withEvent.outletsByDay["d'Bar Karaoke & DBC"]["2026-12-05"].predicted).toBeGreaterThan(
      base.outletsByDay["d'Bar Karaoke & DBC"]["2026-12-05"].predicted,
    );
    expect(withEvent.totalByDay["2026-12-05"].predicted).toBeGreaterThan(base.totalByDay["2026-12-05"].predicted);

    expect(withPromo.outletsByDay["Sunset Grill"]["2026-12-05"].predicted).toBeGreaterThan(
      base.outletsByDay["Sunset Grill"]["2026-12-05"].predicted,
    );

    expect(withShock.outletsByDay["Front Office"]["2026-11-30"].predicted).toBeLessThan(
      base.outletsByDay["Front Office"]["2026-11-30"].predicted,
    );
    expect(withShock.totalByDay["2026-11-30"].predicted).toBeLessThan(base.totalByDay["2026-11-30"].predicted);
  });

  it("menolak penulisan ke Supabase Storage produksi saat berjalan lokal tanpa izin eksplisit", () => {
    expect(
      isProductionStorageWriteAllowed({
        NEXT_PUBLIC_SUPABASE_URL: "https://omuqbpxierdlfjascngz.supabase.co",
      }),
    ).toBe(false);
    expect(
      isProductionStorageWriteAllowed({
        NEXT_PUBLIC_SUPABASE_URL: "https://omuqbpxierdlfjascngz.supabase.co",
        VERCEL: "1",
      }),
    ).toBe(true);
    expect(
      isProductionStorageWriteAllowed({
        NEXT_PUBLIC_SUPABASE_URL: "https://omuqbpxierdlfjascngz.supabase.co",
        CI: "true",
      }),
    ).toBe(true);
    expect(
      isProductionStorageWriteAllowed({
        NEXT_PUBLIC_SUPABASE_URL: "https://omuqbpxierdlfjascngz.supabase.co",
        ALLOW_PRODUCTION_WRITE: "1",
      }),
    ).toBe(true);
  });
});

