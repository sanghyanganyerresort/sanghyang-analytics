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
  buildExpandingCvCutoffs,
  computeForecastMetrics,
  evaluateAndFitOutletModels,
  isTunedBetterThanBase,
  predictOutletHorizon,
  selectGuardedModelVariant,
  TUNABLE_MODEL_IDS,
} from "./models";
import { isProductionStorageWriteAllowed, shouldSkipStaleForecastRetrain, trainRevenueForecast } from "./pipeline";
import {
  FORECAST_ARTIFACT_VERSION,
  FORECAST_HORIZON_MAX_DAYS,
  FORECAST_MODEL_LABELS,
  FORECAST_OUTLETS,
  type ForecastDatasetInput,
} from "./types";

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

    const exoBase = buildDailyExogenousSeries(baseDataset, "2026-11-22", "2026-12-29");
    const exoMutated = buildDailyExogenousSeries(mutatedFutureDataset, "2026-11-22", "2026-12-29");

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

    // Event terjadwal 5 Des terbaca pada fitur dan berita 27 Nov meluruh eksponensial mulus hingga 30 hari tanpa bocor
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
    const fDec18 = buildFeatureVectorForDate({
      outlet: "d'Bar Karaoke & DBC",
      date: "2026-12-18",
      dataUntil: "2026-11-29",
      outletSeries: revHistory,
      totalSeries: totalHistory,
      exogenous: exoBase,
    });
    const fDec18Mutated = buildFeatureVectorForDate({
      outlet: "d'Bar Karaoke & DBC",
      date: "2026-12-18",
      dataUntil: "2026-11-29",
      outletSeries: revHistory,
      totalSeries: totalHistory,
      exogenous: exoMutated,
    });
    expect(fDec18.values).toEqual(fDec18Mutated.values);
    expect(fNov30.values[idxDisaster14]).toBeGreaterThan(fBase.values[idxDisaster14]);
    expect(fBase.values[idxDisaster14]).toBeGreaterThan(fDec18.values[idxDisaster14]);
    expect(fDec18.values[idxDisaster14]).toBeGreaterThan(0);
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
    // Sisipkan baris masa depan (seluruh 30 hari Desember) pada SEMUA sumber teramati yang HARUS diabaikan 100%!
    for (let h = 1; h <= 30; h++) {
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
    newsArticles.push(
      {
        publishedDate: "2026-12-02",
        title: "Erupsi Dahsyat Gunung Anak Krakatau Picu Tsunami Anyer",
      },
      {
        publishedDate: "2026-12-20",
        title: "Gelombang Tinggi Selat Sunda Tutup Akses Pantai Anyer",
      },
    );
  }

  return {
    propertyId: "prop-test",
    dataUntil,
    horizonDays: 30,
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

/**
 * Dataset interaksi non-linier XOR/ambang deterministik di mana pohon keputusan (GBDT)
 * secara alami mengungguli model linear dan univariat tanpa manipulasi seleksi model.
 */
function buildNonlinearGbdtDominantDataset(opts?: {
  addDecEvent?: boolean;
  addNovKrakatauShock?: boolean;
}): ForecastDatasetInput {
  const start = "2026-01-01";
  const dataUntil = "2026-11-29";
  const totalDays = diffIsoDays(start, dataUntil);
  const dailyRevenue: ForecastDatasetInput["dailyRevenue"] = [];
  const occupancy: ForecastDatasetInput["occupancy"] = [];
  const promosAndEvents: ForecastDatasetInput["promosAndEvents"] = [];
  const adsDaily: ForecastDatasetInput["adsDaily"] = [];
  const socialDaily: ForecastDatasetInput["socialDaily"] = [];
  const competitorDaily: ForecastDatasetInput["competitorDaily"] = [];
  const reviewsDaily: ForecastDatasetInput["reviewsDaily"] = [];
  const newsArticles: ForecastDatasetInput["newsArticles"] = [
    {
      publishedDate: "2026-10-03",
      title: "Erupsi Gunung Anak Krakatau Picu Abu Vulkanik ke Wilayah Anyer",
    },
  ];

  // Dua kondisi interaksi: hari pekan (Sabtu/Minggu) x rezim okupansi lag-7 & minggu gajian
  // membentuk pola XOR (non-aditif) yang tidak bisa dipisahkan garis lurus tetapi mudah bagi pohon kedalaman 2-3.
  for (let i = 0; i <= totalDays; i++) {
    const d = addIsoDays(start, i);
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    const dom = Number(d.slice(8, 10));
    const isSatSun = dow === 0 || dow === 6;
    const isPayday = dom >= 25 || dom <= 3;
    const isFirstHalf = dom <= 15;
    const xorHigh = (isSatSun && isPayday) || (!isSatSun && !isPayday && isFirstHalf);
    const xorLow = (isSatSun && !isPayday && !isFirstHalf) || (!isSatSun && isPayday);

    // Sinyal interaksi ekstrem tetapi stabil & deterministik untuk seluruh outlet
    const mult = xorHigh ? 3.2 : xorLow ? 0.38 : 1.0;
    const isKrakShock = d >= "2026-10-03" && d <= "2026-10-08";
    const shockMult = isKrakShock ? 0.7 : 1.0;

    const fo = Math.round(14_000_000 * mult * shockMult);
    const dbc = Math.round(8_000_000 * mult * shockMult);
    const sg = Math.round(5_000_000 * mult * shockMult);
    const bistro = Math.round(4_500_000 * mult * shockMult);
    const spa = Math.round(1_200_000 * mult * shockMult);
    // Outlet kecil dengan pola musiman sederhana (menguji bahwa winnerModel tingkat properti tetap GBDT meski antar-outlet heterogen)
    const souv = isSatSun ? Math.round(900_000 * shockMult) : 0;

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
    const rooms = Math.min(61, Math.max(4, Math.round(22 * mult * shockMult)));
    occupancy.push({ date: d, rooms, lodging: Math.round(fo * 0.8), pkg: Math.round(fo * 0.2) });
    adsDaily.push({ date: d, cost: 250_000, clicks: 80, contacts: 4 });
    socialDaily.push({ date: d, outlet: "d'Bar Karaoke & DBC", postCount: 1, engagement: 150 });
    competitorDaily.push({ date: d, activePromoCount: 4, avgRate: 1_100_000 });
    if (i % 5 === 0) reviewsDaily.push({ date: d, ownReviewCount: 2, ownAvgRating: 4.6, ownPositiveShare: 0.9 });
  }

  if (opts?.addDecEvent) {
    promosAndEvents.push({
      id: "ev-gbdt-dec",
      outlet: "Front Office",
      entryKind: "event",
      title: "Gala Akhir Tahun",
      start: "2026-12-05",
      end: "2026-12-05",
      discountPct: null,
    });
  }
  if (opts?.addNovKrakatauShock) {
    newsArticles.push({
      publishedDate: "2026-11-29",
      title: "Erupsi Gunung Anak Krakatau Status Siaga, Abu Vulkanik ke Anyer",
    });
  }

  return {
    propertyId: "prop-gbdt-test",
    dataUntil,
    horizonDays: 30,
    dailyRevenue,
    occupancy,
    promosAndEvents,
    adsDaily,
    socialDaily,
    competitorDaily,
    reviewsDaily,
    newsArticles,
    tpkMonthly: [{ period: "2026-03-01", valuePct: 47.14 }],
  };
}

describe("models (6 kandidat model Pure-TS, expanding-window CV h=1..30, guard base vs tuned, adaptivitas GBDT)", () => {
  it("menghitung metrik WAPE, MAE, RMSE, dan sMAPE secara persis", () => {
    const m = computeForecastMetrics([100, 200], [110, 180]);
    expect(m.wapePct).toBeCloseTo(10, 2);
    expect(m.mae).toBeCloseTo(15, 2);
    expect(m.rmse).toBeCloseTo(Math.sqrt(250), 2);
    expect(m.smapePct).toBeGreaterThan(9);
    expect(m.smapePct).toBeLessThan(11);
  });

  it("membangun 5-6 fold expanding-window CV bulanan untuk horizon 30 hari dengan minimal 120 hari latih", () => {
    const cutoffs = buildExpandingCvCutoffs("2026-01-01", "2026-11-29", 30);
    expect(cutoffs.length).toBeGreaterThanOrEqual(5);
    expect(cutoffs.length).toBeLessThanOrEqual(6);
    expect(cutoffs[cutoffs.length - 1]).toBe("2026-10-30");
    for (const c of cutoffs) {
      expect(diffIsoDays("2026-01-01", c)).toBeGreaterThanOrEqual(120);
      expect(addIsoDays(c, 30) <= "2026-11-29").toBe(true);
    }
  });

  it("menegakkan Guard Base vs Tuned: jika error tuned >= error base pada CV, wajib menolak tuned dan memakai base", () => {
    const actuals = [100, 200, 150, 250];
    const basePreds = [110, 190, 155, 240]; // abs err = 10+10+5+10 = 35 -> WAPE 5.0%
    const worseTunedPreds = [130, 160, 180, 210]; // abs err = 30+40+30+40 = 140 -> WAPE 20.0%
    const equalTunedPreds = [...basePreds];
    const betterTunedPreds = [102, 198, 152, 248]; // abs err = 8 -> WAPE 1.14%

    const baseM = computeForecastMetrics(actuals, basePreds);
    const worseM = computeForecastMetrics(actuals, worseTunedPreds);
    const equalM = computeForecastMetrics(actuals, equalTunedPreds);
    const betterM = computeForecastMetrics(actuals, betterTunedPreds);

    expect(isTunedBetterThanBase(baseM, worseM)).toBe(false);
    expect(isTunedBetterThanBase(baseM, equalM)).toBe(false);
    expect(isTunedBetterThanBase(baseM, betterM)).toBe(true);

    // Tie-break MAE saat WAPE identik
    expect(
      isTunedBetterThanBase(
        { wapePct: 12.5, mae: 1000, rmse: 1200, smapePct: 12 },
        { wapePct: 12.5, mae: 1000, rmse: 1250, smapePct: 12 },
      ),
    ).toBe(false);
    expect(
      isTunedBetterThanBase(
        { wapePct: 12.5, mae: 1000, rmse: 1200, smapePct: 12 },
        { wapePct: 12.5, mae: 950, rmse: 1250, smapePct: 12 },
      ),
    ).toBe(true);

    const rejected = selectGuardedModelVariant({
      modelId: "gbdt",
      actuals,
      basePreds,
      tunedPreds: worseTunedPreds,
      baseParams: { maxDepth: 3, nTrees: 34, learningRate: 0.075, lambdaL2: 5 },
      tunedParams: { maxDepth: 2, nTrees: 46, learningRate: 0.055, lambdaL2: 12 },
    });
    expect(rejected.selectedVariant).toBe("base");
    expect(rejected.selectedPreds).toEqual(basePreds);
    expect(rejected.audit.baseWapePct).toBe(baseM.wapePct);
    expect(rejected.audit.tunedWapePct).toBe(worseM.wapePct);
    expect(rejected.audit.chosenParams).toEqual({ maxDepth: 3, nTrees: 34, learningRate: 0.075, lambdaL2: 5 });

    const accepted = selectGuardedModelVariant({
      modelId: "gbdt",
      actuals,
      basePreds,
      tunedPreds: betterTunedPreds,
      baseParams: { maxDepth: 3, nTrees: 34, learningRate: 0.075, lambdaL2: 5 },
      tunedParams: { maxDepth: 2, nTrees: 46, learningRate: 0.055, lambdaL2: 12 },
    });
    expect(accepted.selectedVariant).toBe("tuned");
    expect(accepted.selectedPreds).toEqual(betterTunedPreds);
    expect(accepted.audit.chosenParams).toEqual({ maxDepth: 2, nTrees: 46, learningRate: 0.055, lambdaL2: 12 });
  });

  it("melatih seluruh 6 model dengan expanding-window CV h=1..30 secara deterministik, menegakkan audit tuning, dan memilih pemenang WAPE terendah", () => {
    const ds = buildSyntheticResortDataset();
    const fitA = evaluateAndFitOutletModels({
      outlet: "Front Office",
      dataset: ds,
      horizonDays: 30,
    });
    const fitB = evaluateAndFitOutletModels({
      outlet: "Front Office",
      dataset: ds,
      horizonDays: 30,
    });

    expect(ALL_BASE_MODEL_IDS.length).toBe(5);
    expect(TUNABLE_MODEL_IDS.length).toBe(5);
    expect(fitA.cvMetrics.length).toBe(6);
    expect(fitA.winnerModelId).toBe(fitB.winnerModelId);
    expect(fitA.winnerMetrics.wapePct).toBeLessThan(25);
    expect(Number.isFinite(fitA.winnerMetrics.mae)).toBe(true);
    expect(fitA.horizonBands.length).toBe(30);

    // Pita ketidakpastian h=1..30 melebar halus tanpa menurun atau meledak
    for (let h = 1; h < fitA.horizonBands.length; h++) {
      expect(fitA.horizonBands[h]).toBeGreaterThanOrEqual(fitA.horizonBands[h - 1]);
      expect(fitA.horizonBands[h]).toBeLessThan(0.75);
    }

    // Pastikan setiap model tunable pada tuningAudit mematuhi guard anti-degradasi mutlak
    // dan metrik CV model tidak pernah lebih buruk dari varian base-nya.
    for (const mId of TUNABLE_MODEL_IDS) {
      const audit = fitA.tuningAudit[mId];
      expect(audit).toBeDefined();
      if (audit.selectedVariant === "tuned") {
        expect(audit.tunedWapePct).toBeLessThanOrEqual(audit.baseWapePct);
      }
      if (audit.tunedWapePct > audit.baseWapePct) {
        expect(audit.selectedVariant).toBe("base");
      }
      if (mId !== "hybrid_ets_huber") {
        const cvRow = fitA.cvMetrics.find((row) => row.modelId === mId)!;
        expect(cvRow.wapePct).toBeLessThanOrEqual(audit.baseWapePct);
        expect(cvRow.wapePct).toBe(
          audit.selectedVariant === "tuned" ? audit.tunedWapePct : audit.baseWapePct,
        );
      }
    }

    const futureA = predictOutletHorizon(fitA, ds, 30);
    const futureB = predictOutletHorizon(fitB, ds, 30);
    expect(Object.keys(futureA).length).toBe(30);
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

  it("adaptif 100%: memilih GBDT (Pohon Keputusan Bertingkat) sebagai pemenang saat GBDT meraih CV WAPE terendah pada pola interaksi non-linier", () => {
    const nlDs = buildNonlinearGbdtDominantDataset();
    const fitFo = evaluateAndFitOutletModels({
      outlet: "Front Office",
      dataset: nlDs,
      horizonDays: 30,
    });
    const gbdtMetric = fitFo.cvMetrics.find((m) => m.modelId === "gbdt")!;
    const ridgeMetric = fitFo.cvMetrics.find((m) => m.modelId === "log_ridge")!;
    const etsMetric = fitFo.cvMetrics.find((m) => m.modelId === "damped_ets")!;

    expect(gbdtMetric.wapePct).toBeLessThan(ridgeMetric.wapePct);
    expect(gbdtMetric.wapePct).toBeLessThan(etsMetric.wapePct);
    expect(fitFo.winnerModelId).toBe("gbdt");

    // Tingkat properti penuh: winnerModel & leaderboard[0] harus otomatis GBDT tanpa hardcode!
    const artifact = trainRevenueForecast(nlDs);
    expect(artifact.payload.leaderboard[0].modelId).toBe("gbdt");
    expect(artifact.payload.winnerModelId).toBe("gbdt");
    expect(artifact.payload.winnerModel).toBe(FORECAST_MODEL_LABELS.gbdt);
    expect(artifact.payload.outletMeta["Front Office"].winnerModelId).toBe("gbdt");

    // Tetap responsif kausal (event naik, shock Krakatau turun) saat GBDT sedang menang!
    const basePred = predictOutletHorizon(fitFo, nlDs, 30);
    const eventPred = predictOutletHorizon(fitFo, buildNonlinearGbdtDominantDataset({ addDecEvent: true }), 30);
    const shockPred = predictOutletHorizon(fitFo, buildNonlinearGbdtDominantDataset({ addNovKrakatauShock: true }), 30);
    expect(eventPred["2026-12-05"].predicted).toBeGreaterThan(basePred["2026-12-05"].predicted);
    expect(shockPred["2026-11-30"].predicted).toBeLessThan(basePred["2026-11-30"].predicted);
  });

  it("bereaksi positif pada promo/event terjadwal Desember dan bereaksi negatif pada shock berita bencana Krakatau (horizon 30 hari)", () => {
    const baseDs = buildSyntheticResortDataset();
    const eventDs = buildSyntheticResortDataset({ addDecEvent: true });
    const promoDs = buildSyntheticResortDataset({ addDecPromo: true });
    const shockDs = buildSyntheticResortDataset({ addNovKrakatauShock: true });

    // 1. Sensitivitas event terjadwal pada d'Bar Karaoke & DBC (5 Des 2026)
    const dbcBaseFit = evaluateAndFitOutletModels({ outlet: "d'Bar Karaoke & DBC", dataset: baseDs, horizonDays: 30 });
    const dbcBasePred = predictOutletHorizon(dbcBaseFit, baseDs, 30);
    const dbcEventPred = predictOutletHorizon(dbcBaseFit, eventDs, 30);
    expect(dbcEventPred["2026-12-05"].predicted).toBeGreaterThan(dbcBasePred["2026-12-05"].predicted);
    expect(dbcEventPred["2026-12-05"].drivers).toContain("event terjadwal");

    // 2. Sensitivitas promo terjadwal pada Sunset Grill (5 Des 2026)
    const sgBaseFit = evaluateAndFitOutletModels({ outlet: "Sunset Grill", dataset: baseDs, horizonDays: 30 });
    const sgBasePred = predictOutletHorizon(sgBaseFit, baseDs, 30);
    const sgPromoPred = predictOutletHorizon(sgBaseFit, promoDs, 30);
    expect(sgPromoPred["2026-12-05"].predicted).toBeGreaterThan(sgBasePred["2026-12-05"].predicted);
    expect(sgPromoPred["2026-12-05"].drivers).toContain("promo aktif");

    // 3. Sensitivitas shock berita bencana Gunung Anak Krakatau pada Front Office (30 Nov 2026)
    const foBaseFit = evaluateAndFitOutletModels({ outlet: "Front Office", dataset: baseDs, horizonDays: 30 });
    const foBasePred = predictOutletHorizon(foBaseFit, baseDs, 30);
    const foShockPred = predictOutletHorizon(foBaseFit, shockDs, 30);
    expect(foShockPred["2026-11-30"].predicted).toBeLessThan(foBasePred["2026-11-30"].predicted);
    expect(foShockPred["2026-11-30"].drivers).toContain("risiko berita bencana");
  });
});

describe("pipeline (horizon 30 hari, rekonsiliasi bottom-up Rp 0, audit tuning, anti-leakage 30 hari, guard storage)", () => {
  it("menegakkan batas keras <= 30 hari (artefak v2), rekonsiliasi sum(outlet) === total selisih Rp 0, audit tuning, 0 nama AI / em dash, dan selesai < 15 detik", () => {
    const ds = buildSyntheticResortDataset({ addDecEvent: true, addDecPromo: true });
    // Minta 45 hari untuk membuktikan hard cap tetap memotong tepat di 30 hari!
    const t0 = performance.now();
    const artifact = trainRevenueForecast({ ...ds, horizonDays: 45 });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(15_000);
    expect(FORECAST_HORIZON_MAX_DAYS).toBe(30);
    expect(FORECAST_ARTIFACT_VERSION).toBe(2);
    expect(artifact.version).toBe(2);

    const { payload, diagnostics } = artifact;
    expect(payload.version).toBe(2);
    expect(payload.horizonDays).toBe(30);
    expect(payload.dataUntil).toBe("2026-11-29");
    expect(payload.forecastFrom).toBe("2026-11-30");
    expect(payload.forecastTo).toBe("2026-12-29");
    expect(payload.winnerModelId).toBe(payload.leaderboard[0].modelId);

    const futureDates = Object.entries(payload.totalByDay)
      .filter(([, p]) => p.isFuture)
      .map(([d]) => d)
      .sort();
    expect(futureDates.length).toBe(30);
    expect(futureDates[0]).toBe("2026-11-30");
    expect(futureDates[futureDates.length - 1]).toBe("2026-12-29");

    // Verifikasi audit base vs tuned lengkap untuk 6 outlet x 5 model tunable, 0 degradasi!
    expect(diagnostics.tuningAudit).toBeDefined();
    for (const outlet of FORECAST_OUTLETS) {
      const outletAudit = diagnostics.tuningAudit[outlet];
      expect(outletAudit, `missing tuningAudit for ${outlet}`).toBeDefined();
      for (const mId of TUNABLE_MODEL_IDS) {
        const entry = outletAudit[mId];
        expect(entry, `missing tuningAudit[${outlet}][${mId}]`).toBeDefined();
        if (entry.tunedWapePct > entry.baseWapePct) {
          expect(entry.selectedVariant).toBe("base");
        }
        if (entry.selectedVariant === "tuned") {
          expect(entry.tunedWapePct).toBeLessThanOrEqual(entry.baseWapePct);
        }
      }
    }

    // Verifikasi rekonsiliasi bottom-up sum(outlet) === total selisih Rp 0 pada SETIAP hari (historis & 30 hari masa depan).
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
      expect(outletSum).toBe(totalPt.predicted);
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

  it("membuktikan 0% kebocoran data Desember (30 hari penuh): mengubah aktual & berita Desember menghasilkan prediksi identik bit-per-bit", () => {
    const clean = trainRevenueForecast(buildSyntheticResortDataset());
    const mutated = trainRevenueForecast(buildSyntheticResortDataset({ mutateFutureActuals: true }));

    expect(mutated.payload.totalByDay).toEqual(clean.payload.totalByDay);
    expect(mutated.payload.outletsByDay).toEqual(clean.payload.outletsByDay);
    expect(mutated.payload.overallWapePct).toBe(clean.payload.overallWapePct);
    expect(mutated.payload.leaderboard).toEqual(clean.payload.leaderboard);
    expect(mutated.diagnostics.tuningAudit).toEqual(clean.diagnostics.tuningAudit);
  });

  it("membuktikan pipeline penuh bereaksi positif terhadap event dan promo terjadwal Desember", () => {
    const base = trainRevenueForecast(buildSyntheticResortDataset()).payload;
    const withEvent = trainRevenueForecast(buildSyntheticResortDataset({ addDecEvent: true })).payload;
    const withPromo = trainRevenueForecast(buildSyntheticResortDataset({ addDecPromo: true })).payload;

    expect(withEvent.outletsByDay["d'Bar Karaoke & DBC"]["2026-12-05"].predicted).toBeGreaterThan(
      base.outletsByDay["d'Bar Karaoke & DBC"]["2026-12-05"].predicted,
    );
    expect(withEvent.totalByDay["2026-12-05"].predicted).toBeGreaterThan(base.totalByDay["2026-12-05"].predicted);

    expect(withPromo.outletsByDay["Sunset Grill"]["2026-12-05"].predicted).toBeGreaterThan(
      base.outletsByDay["Sunset Grill"]["2026-12-05"].predicted,
    );
  });

  it("membuktikan pipeline penuh bereaksi negatif terhadap shock berita bencana Anak Krakatau", () => {
    const base = trainRevenueForecast(buildSyntheticResortDataset()).payload;
    const withShock = trainRevenueForecast(buildSyntheticResortDataset({ addNovKrakatauShock: true })).payload;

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

  it("shouldSkipStaleForecastRetrain tetap melatih ulang saat ada data VHP lebih baru meski artefak < 12 jam (celah 01:00 vs 01:17 WIB)", () => {
    const nowMs = Date.parse("2026-12-21T01:30:00+07:00");
    const existing = {
      trainedAt: "2026-12-21T01:00:00+07:00",
      dataUntil: "2026-12-19",
    };

    // 1. Belum ada artefak -> wajib latih.
    expect(shouldSkipStaleForecastRetrain({ existing: null, latestRevenueDate: "2026-12-20", nowMs }).skip).toBe(false);

    // 2. Artefak baru dilatih 30 menit lalu (Vercel Cron 01:00), tapi VHP 01:17 baru memasukkan 2026-12-20 -> wajib latih ulang!
    const newerDate = shouldSkipStaleForecastRetrain({
      existing,
      latestRevenueDate: "2026-12-20",
      latestVhpChangedAt: "2026-12-21T01:18:00+07:00",
      nowMs,
    });
    expect(newerDate.skip).toBe(false);
    expect(newerDate.reason).toContain("2026-12-20");

    // 3. Tanggal dataUntil sama, tapi VHP 01:17 merevisi angka (last_changed_at > trainedAt) -> wajib latih ulang!
    const revisedVhp = shouldSkipStaleForecastRetrain({
      existing,
      latestRevenueDate: "2026-12-19",
      latestVhpChangedAt: "2026-12-21T01:18:00+07:00",
      nowMs,
    });
    expect(revisedVhp.skip).toBe(false);
    expect(revisedVhp.reason).toMatch(/pasca-pelatihan/i);

    // 4. Tidak ada tanggal lebih baru dan VHP tidak berubah sejak 01:00 WIB -> aman dilewati.
    const trulyFresh = shouldSkipStaleForecastRetrain({
      existing,
      latestRevenueDate: "2026-12-19",
      latestVhpChangedAt: "2026-12-20T09:18:00+07:00",
      nowMs,
    });
    expect(trulyFresh.skip).toBe(true);

    // 5. Artefak lebih tua dari 12 jam -> wajib latih ulang.
    const stale = shouldSkipStaleForecastRetrain({
      existing: { trainedAt: "2026-12-20T12:00:00+07:00", dataUntil: "2026-12-19" },
      latestRevenueDate: "2026-12-19",
      latestVhpChangedAt: "2026-12-20T09:18:00+07:00",
      nowMs,
    });
    expect(stale.skip).toBe(false);
  });
});

