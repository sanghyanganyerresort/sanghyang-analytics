/**
 * Mesin analitik deterministik Demografi Tamu Menginap Kamar & Resort (VHP Read-Only)
 * dan Evaluasi Kesesuaian terhadap Demografi Audiens Media Sosial (Instagram & TikTok).
 *
 * ZERO MOCK DATA, ZERO PII, ZERO RUPIAH LEAK:
 * Hanya memproses hitungan agregat & persentase anonim (jenis kelamin, rentang usia,
 * kota kanonis, provinsi, kewarganegaraan). Tanpa nama tamu, KTP, telepon, alamat pribadi,
 * nominal rupiah, maupun penyebutan nama model AI.
 */
import type { AudienceDemographicView, DemographicSlice } from "./social-insights";

export const VHP_DEMOGRAPHICS_SECTION = "segmen" as const;
export const VHP_DEMOGRAPHICS_KEY_PREFIX = "vhp_resort_demographics_month:" as const;
export const VHP_DEMOGRAPHICS_KIND = "vhp_resort_demographics_month" as const;

export const RESORT_AGE_BUCKETS = [
  "13-17",
  "18-24",
  "25-34",
  "35-44",
  "45-54",
  "55-64",
  "65+",
] as const;

export type ResortAgeBucket = (typeof RESORT_AGE_BUCKETS)[number];

export interface VhpGuestDemographicsDay {
  date: string;
  guests: number;
  room_stays: number;
  gender: {
    female: number;
    male: number;
    unknown: number;
    corrected_from_title?: number;
  };
  ages: Record<ResortAgeBucket, number>;
  age_known: number;
  age_unknown: number;
  cities: Record<string, number>;
  city_known: number;
  city_unknown: number;
  provinces: Record<string, number>;
  province_known: number;
  province_unknown: number;
  nationalities: Record<string, number>;
  nationality_known: number;
  nationality_unknown: number;
}

export interface VhpResortDemographicsMonthDoc {
  kind: typeof VHP_DEMOGRAPHICS_KIND;
  version: 1;
  month: string;
  piiMasked: true;
  source: "vhp_cloud_readonly";
  businessDate: string;
  updatedAt: string;
  days: Record<string, VhpGuestDemographicsDay>;
}

export interface VhpResortDemographicsSummary {
  hasData: boolean;
  startDate: string;
  endDate: string;
  coveredDateFrom: string | null;
  coveredDateTo: string | null;
  daysWithData: number;
  availableDataRange: { from: string; to: string } | null;
  syncedBusinessDate: string | null;
  lastSyncedAt: string | null;
  totalGuests: number;
  totalRoomStays: number;
  genders: {
    femaleCount: number;
    maleCount: number;
    unknownCount: number;
    knownCount: number;
    femalePct: number | null;
    malePct: number | null;
    coveragePct: number | null;
    correctedFromTitleCount: number;
  };
  ages: DemographicSlice[];
  ageKnownCount: number;
  ageUnknownCount: number;
  ageCoveragePct: number | null;
  cities: DemographicSlice[];
  cityKnownCount: number;
  cityUnknownCount: number;
  cityCoveragePct: number | null;
  provinces: DemographicSlice[];
  provinceKnownCount: number;
  provinceUnknownCount: number;
  provinceCoveragePct: number | null;
  nationalities: DemographicSlice[];
  nationalityKnownCount: number;
  nationalityUnknownCount: number;
  domesticPct: number | null;
  internationalPct: number | null;
  dailyTrend: Array<{ date: string; guests: number; roomStays: number }>;
  problem: string | null;
}

export type AlignmentDimensionStatus = "sesuai" | "cukup_sesuai" | "berbeda" | "belum_dapat_dibandingkan";
export type AlignmentOverallVerdict = "sesuai" | "sebagian_sesuai" | "belum_sesuai" | "belum_dapat_dibandingkan";

export interface AgeComparisonRow {
  label: ResortAgeBucket;
  vhpPct: number | null;
  vhpCount: number;
  socialPct: number | null;
  diffPts: number | null;
}

export interface CityComparisonRow {
  label: string;
  vhpPct: number | null;
  vhpCount: number;
  socialPct: number | null;
  diffPts: number | null;
  inBothTop5: boolean;
}

export interface SocialVsVhpComparison {
  comparable: boolean;
  socialLabel: string;
  overallScorePct: number | null;
  overallVerdict: AlignmentOverallVerdict;
  gender: {
    comparable: boolean;
    vhpFemalePct: number | null;
    vhpMalePct: number | null;
    socialFemalePct: number | null;
    socialMalePct: number | null;
    femaleDiffPts: number | null;
    overlapPct: number | null;
    status: AlignmentDimensionStatus;
  };
  age: {
    comparable: boolean;
    rows: AgeComparisonRow[];
    vhpTopBucket: string | null;
    socialTopBucket: string | null;
    sameTopBucket: boolean;
    overlapPct: number | null;
    biggestSocialOverIndex: { label: string; diffPts: number; socialPct: number; vhpPct: number } | null;
    biggestVhpUnderServed: { label: string; diffPts: number; socialPct: number; vhpPct: number } | null;
    status: AlignmentDimensionStatus;
  };
  city: {
    comparable: boolean;
    rows: CityComparisonRow[];
    vhpTop5: string[];
    socialTop5: string[];
    matchedTop5: string[];
    vhpOnlyTop5: string[];
    socialOnlyTop5: string[];
    top5OverlapCount: number;
    overlapPct: number | null;
    status: AlignmentDimensionStatus;
  };
  insights: string[];
  recommendedActions: string[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

const pctOf = (part: number, total: number): number | null =>
  total > 0 ? round1((part / total) * 100) : null;

/** Mengubah label kota Instagram/TikTok/VHP (mis. "Jakarta, Jakarta", "South Tangerang, Banten", "Serang City") ke nama kanonis seragam. */
export function normalizeComparisonCity(rawLabel: string): string {
  const base = rawLabel
    .split(",")[0]
    .replace(/\b(?:city|regency|kabupaten|kab\.?|kota|administrasi|adm\.?|special capital region of|daerah khusus ibukota)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const upper = base.toUpperCase();
  if (!upper) return rawLabel.trim();

  if (
    /^(?:SOUTH|SELATAN)\s+TANGG?ERANG$/.test(upper) ||
    /^TANGG?ERANG\s+(?:SELATAN|SOUTH)$/.test(upper) ||
    upper === "TANGSEL"
  ) {
    return "Tangerang Selatan";
  }
  if (/^TANGG?ERANG$/.test(upper)) return "Tangerang";
  if (
    /^(?:(?:WEST|EAST|SOUTH|NORTH|CENTRAL)\s+)?JAKARTA(?:\s+(?:BARAT|TIMUR|SELATAN|UTARA|PUSAT))?$/.test(upper) ||
    upper === "DKI JAKARTA" ||
    upper === "JKT"
  ) {
    return "Jakarta";
  }
  if (/^SERANG$/.test(upper)) return "Serang";
  if (/^CILEGON$/.test(upper)) return "Cilegon";
  if (/^BEKASI$/.test(upper)) return "Bekasi";
  if (/^BOGOR$/.test(upper)) return "Bogor";
  if (/^DEPOK$/.test(upper)) return "Depok";
  if (/^BANDUNG(?:\s+BARAT)?$/.test(upper) || upper === "CIMAHI") return "Bandung";
  if (/^PANDEGLANG$/.test(upper)) return "Pandeglang";
  if (/^LEBAK$/.test(upper)) return "Lebak";
  if (/^KARAWANG$/.test(upper)) return "Karawang";
  if (/^(?:BANDAR\s+)?LAMPUNG$/.test(upper)) return "Lampung";
  if (/^(?:YOGYAKARTA|JOGJA(?:KARTA)?)$/.test(upper)) return "Yogyakarta";
  if (/^(?:SURAKARTA|SOLO)$/.test(upper)) return "Surakarta";
  if (/^SEMARANG$/.test(upper)) return "Semarang";
  if (/^SURABAYA$/.test(upper)) return "Surabaya";
  if (/^MEDAN$/.test(upper)) return "Medan";
  if (/^PALEMBANG$/.test(upper)) return "Palembang";
  if (/^DENPASAR$|^BALI$/.test(upper)) return "Bali";
  if (/^MAKASSAR$/.test(upper)) return "Makassar";

  return base
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

function toSortedSlices(counts: Map<string, number>, total: number, limit: number): DemographicSlice[] {
  return [...counts.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
    .slice(0, limit)
    .map(([label, count]) => ({
      label,
      count,
      pct: total > 0 ? round1((count / total) * 100) : 0,
    }));
}

/** Mengagregasikan dokumen demografi bulanan VHP untuk rentang tanggal custom `[startDate, endDate]`. */
export function aggregateVhpResortDemographics(
  docs: readonly VhpResortDemographicsMonthDoc[],
  startDate: string,
  endDate: string,
  meta: { problem?: string | null } = {},
): VhpResortDemographicsSummary {
  let availableMin: string | null = null;
  let availableMax: string | null = null;
  let syncedBusinessDate: string | null = null;
  let lastSyncedAt: string | null = null;

  const matchedDays: VhpGuestDemographicsDay[] = [];

  for (const doc of docs) {
    if (!doc || doc.kind !== VHP_DEMOGRAPHICS_KIND || !doc.days || typeof doc.days !== "object") continue;
    if (doc.businessDate && (!syncedBusinessDate || doc.businessDate > syncedBusinessDate)) {
      syncedBusinessDate = doc.businessDate;
    }
    if (doc.updatedAt && (!lastSyncedAt || doc.updatedAt > lastSyncedAt)) {
      lastSyncedAt = doc.updatedAt;
    }
    for (const [dayKey, day] of Object.entries(doc.days)) {
      const iso = typeof day?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day.date) ? day.date : dayKey;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
      if (day.guests > 0 || day.room_stays > 0) {
        if (!availableMin || iso < availableMin) availableMin = iso;
        if (!availableMax || iso > availableMax) availableMax = iso;
      }
      if (iso >= startDate && iso <= endDate && (day.guests > 0 || day.room_stays > 0)) {
        matchedDays.push({ ...day, date: iso });
      }
    }
  }

  matchedDays.sort((a, b) => a.date.localeCompare(b.date));

  let totalGuests = 0;
  let totalRoomStays = 0;
  let femaleCount = 0;
  let maleCount = 0;
  let unknownGenderCount = 0;
  let correctedFromTitleCount = 0;
  let ageKnownCount = 0;
  let ageUnknownCount = 0;
  let cityKnownCount = 0;
  let cityUnknownCount = 0;
  let provinceKnownCount = 0;
  let provinceUnknownCount = 0;
  let nationalityKnownCount = 0;
  let nationalityUnknownCount = 0;

  const ageCounts = new Map<ResortAgeBucket, number>(RESORT_AGE_BUCKETS.map((b) => [b, 0]));
  const cityCounts = new Map<string, number>();
  const provinceCounts = new Map<string, number>();
  const nationalityCounts = new Map<string, number>();

  for (const d of matchedDays) {
    totalGuests += Math.max(0, d.guests);
    totalRoomStays += Math.max(0, d.room_stays);
    femaleCount += Math.max(0, d.gender?.female ?? 0);
    maleCount += Math.max(0, d.gender?.male ?? 0);
    unknownGenderCount += Math.max(0, d.gender?.unknown ?? 0);
    correctedFromTitleCount += Math.max(0, d.gender?.corrected_from_title ?? 0);
    ageKnownCount += Math.max(0, d.age_known ?? 0);
    ageUnknownCount += Math.max(0, d.age_unknown ?? 0);
    cityKnownCount += Math.max(0, d.city_known ?? 0);
    cityUnknownCount += Math.max(0, d.city_unknown ?? 0);
    provinceKnownCount += Math.max(0, d.province_known ?? 0);
    provinceUnknownCount += Math.max(0, d.province_unknown ?? 0);
    nationalityKnownCount += Math.max(0, d.nationality_known ?? 0);
    nationalityUnknownCount += Math.max(0, d.nationality_unknown ?? 0);

    for (const bucket of RESORT_AGE_BUCKETS) {
      const cnt = Math.max(0, d.ages?.[bucket] ?? 0);
      if (cnt > 0) ageCounts.set(bucket, (ageCounts.get(bucket) ?? 0) + cnt);
    }
    for (const [label, cnt] of Object.entries(d.cities ?? {})) {
      if (cnt > 0) {
        const clean = normalizeComparisonCity(label);
        cityCounts.set(clean, (cityCounts.get(clean) ?? 0) + cnt);
      }
    }
    for (const [label, cnt] of Object.entries(d.provinces ?? {})) {
      if (cnt > 0) provinceCounts.set(label, (provinceCounts.get(label) ?? 0) + cnt);
    }
    for (const [label, cnt] of Object.entries(d.nationalities ?? {})) {
      if (cnt > 0) nationalityCounts.set(label, (nationalityCounts.get(label) ?? 0) + cnt);
    }
  }

  const knownGenderCount = femaleCount + maleCount;
  const ages: DemographicSlice[] = RESORT_AGE_BUCKETS.map((bucket) => {
    const count = ageCounts.get(bucket) ?? 0;
    return {
      label: bucket,
      count,
      pct: ageKnownCount > 0 ? round1((count / ageKnownCount) * 100) : 0,
    };
  });

  const domesticCount = nationalityCounts.get("Indonesia") ?? 0;
  const internationalCount = Math.max(0, nationalityKnownCount - domesticCount);

  return {
    hasData: totalGuests > 0,
    startDate,
    endDate,
    coveredDateFrom: matchedDays[0]?.date ?? null,
    coveredDateTo: matchedDays.at(-1)?.date ?? null,
    daysWithData: matchedDays.length,
    availableDataRange: availableMin && availableMax ? { from: availableMin, to: availableMax } : null,
    syncedBusinessDate,
    lastSyncedAt,
    totalGuests,
    totalRoomStays,
    genders: {
      femaleCount,
      maleCount,
      unknownCount: unknownGenderCount,
      knownCount: knownGenderCount,
      femalePct: pctOf(femaleCount, knownGenderCount),
      malePct: pctOf(maleCount, knownGenderCount),
      coveragePct: pctOf(knownGenderCount, totalGuests),
      correctedFromTitleCount,
    },
    ages,
    ageKnownCount,
    ageUnknownCount,
    ageCoveragePct: pctOf(ageKnownCount, totalGuests),
    cities: toSortedSlices(cityCounts, cityKnownCount, 10),
    cityKnownCount,
    cityUnknownCount,
    cityCoveragePct: pctOf(cityKnownCount, totalGuests),
    provinces: toSortedSlices(provinceCounts, provinceKnownCount, 10),
    provinceKnownCount,
    provinceUnknownCount,
    provinceCoveragePct: pctOf(provinceKnownCount, totalGuests),
    nationalities: toSortedSlices(nationalityCounts, nationalityKnownCount, 8),
    nationalityKnownCount,
    nationalityUnknownCount,
    domesticPct: pctOf(domesticCount, nationalityKnownCount),
    internationalPct: pctOf(internationalCount, nationalityKnownCount),
    dailyTrend: matchedDays.map((d) => ({
      date: d.date,
      guests: d.guests,
      roomStays: d.room_stays,
    })),
    problem: meta.problem ?? null,
  };
}

/**
 * Membandingkan demografi audiens Media Sosial (Instagram/TikTok) terhadap demografi tamu menginap aktual VHP
 * secara deterministik (tanpa angka fiktif, tanpa rupiah, tanpa penyebutan model AI).
 */
export function compareSocialVsVhpDemographics(
  vhp: VhpResortDemographicsSummary | null,
  social: AudienceDemographicView | null,
  socialLabel: string,
): SocialVsVhpComparison {
  const emptyAgeRows: AgeComparisonRow[] = RESORT_AGE_BUCKETS.map((label) => {
    const vhpSlice = vhp?.ages.find((a) => a.label === label);
    const socSlice = social?.ages.find((a) => a.label === label);
    const vhpPct = vhp && vhp.ageKnownCount > 0 ? (vhpSlice?.pct ?? 0) : null;
    const socialPct = social && social.ages.length > 0 ? (socSlice?.pct ?? 0) : null;
    return {
      label,
      vhpPct,
      vhpCount: vhpSlice?.count ?? 0,
      socialPct,
      diffPts: vhpPct !== null && socialPct !== null ? round1(socialPct - vhpPct) : null,
    };
  });

  // 1. Jenis kelamin (normalisasi F/M pada media sosial bila ada "Lainnya" kecil agar tetap sebanding 100%)
  const vhpGenderReady = Boolean(
    vhp?.hasData &&
      vhp.genders.knownCount > 0 &&
      vhp.genders.femalePct !== null &&
      vhp.genders.malePct !== null,
  );
  const socialGenderReady = Boolean(
    social?.hasData &&
      social.genders.femalePct !== null &&
      social.genders.malePct !== null &&
      social.genders.femalePct + social.genders.malePct > 0,
  );
  const genderComparable = vhpGenderReady && socialGenderReady;

  const vhpFemalePct = vhpGenderReady ? vhp!.genders.femalePct! : null;
  const vhpMalePct = vhpGenderReady ? vhp!.genders.malePct! : null;
  const socialFemalePct = socialGenderReady ? social!.genders.femalePct! : null;
  const socialMalePct = socialGenderReady ? social!.genders.malePct! : null;
  const femaleDiffPts =
    genderComparable && vhpFemalePct !== null && socialFemalePct !== null
      ? round1(socialFemalePct - vhpFemalePct)
      : null;
  const genderOverlapPct =
    genderComparable &&
    vhpFemalePct !== null &&
    vhpMalePct !== null &&
    socialFemalePct !== null &&
    socialMalePct !== null
      ? round1(Math.min(vhpFemalePct, socialFemalePct) + Math.min(vhpMalePct, socialMalePct))
      : null;
  const genderStatus: AlignmentDimensionStatus = !genderComparable
    ? "belum_dapat_dibandingkan"
    : Math.abs(femaleDiffPts ?? 0) <= 10
      ? "sesuai"
      : Math.abs(femaleDiffPts ?? 0) <= 20
        ? "cukup_sesuai"
        : "berbeda";

  // 2. Rentang usia (7 kelompok standar 13-17 s.d. 65+)
  const vhpAgeReady = Boolean(vhp?.hasData && vhp.ageKnownCount > 0);
  const socialAgeReady = Boolean(social?.hasData && social.ages.some((a) => a.pct > 0));
  const ageComparable = vhpAgeReady && socialAgeReady;

  const vhpTopAge = vhpAgeReady
    ? [...emptyAgeRows].sort((a, b) => (b.vhpPct ?? 0) - (a.vhpPct ?? 0))[0] ?? null
    : null;
  const socialTopAge = socialAgeReady
    ? [...emptyAgeRows].sort((a, b) => (b.socialPct ?? 0) - (a.socialPct ?? 0))[0] ?? null
    : null;
  const ageOverlapPct = ageComparable
    ? round1(
        Math.min(
          100,
          emptyAgeRows.reduce(
            (sum, row) => sum + Math.min(row.vhpPct ?? 0, row.socialPct ?? 0),
            0,
          ),
        ),
      )
    : null;
  const ageStatus: AlignmentDimensionStatus = !ageComparable
    ? "belum_dapat_dibandingkan"
    : (ageOverlapPct ?? 0) >= 75
      ? "sesuai"
      : (ageOverlapPct ?? 0) >= 55
        ? "cukup_sesuai"
        : "berbeda";

  let biggestSocialOverIndex: SocialVsVhpComparison["age"]["biggestSocialOverIndex"] = null;
  let biggestVhpUnderServed: SocialVsVhpComparison["age"]["biggestVhpUnderServed"] = null;
  if (ageComparable) {
    for (const row of emptyAgeRows) {
      if (row.diffPts === null || row.vhpPct === null || row.socialPct === null) continue;
      if (row.diffPts > 5 && (!biggestSocialOverIndex || row.diffPts > biggestSocialOverIndex.diffPts)) {
        biggestSocialOverIndex = {
          label: row.label,
          diffPts: row.diffPts,
          socialPct: row.socialPct,
          vhpPct: row.vhpPct,
        };
      }
      const underPts = round1(row.vhpPct - row.socialPct);
      if (underPts > 5 && (!biggestVhpUnderServed || underPts > biggestVhpUnderServed.diffPts)) {
        biggestVhpUnderServed = {
          label: row.label,
          diffPts: underPts,
          socialPct: row.socialPct,
          vhpPct: row.vhpPct,
        };
      }
    }
  }

  // 3. Kota teratas (kanonisasi nama kota IG/TikTok vs VHP)
  const vhpCityMap = new Map<string, { pct: number; count: number }>();
  for (const c of vhp?.cities ?? []) {
    const key = normalizeComparisonCity(c.label);
    const cur = vhpCityMap.get(key);
    vhpCityMap.set(key, {
      pct: round1((cur?.pct ?? 0) + c.pct),
      count: (cur?.count ?? 0) + c.count,
    });
  }
  const socialCityMap = new Map<string, number>();
  for (const c of social?.cities ?? []) {
    const key = normalizeComparisonCity(c.label);
    socialCityMap.set(key, round1((socialCityMap.get(key) ?? 0) + c.pct));
  }

  const vhpTop5 = [...vhpCityMap.entries()]
    .sort((a, b) => b[1].pct - a[1].pct || a[0].localeCompare(b[0], "id"))
    .slice(0, 5)
    .map(([k]) => k);
  const socialTop5 = [...socialCityMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
    .slice(0, 5)
    .map(([k]) => k);

  const cityComparable = vhpTop5.length > 0 && socialTop5.length > 0;
  const socialTop5Set = new Set(socialTop5);
  const vhpTop5Set = new Set(vhpTop5);
  const matchedTop5 = vhpTop5.filter((c) => socialTop5Set.has(c));
  const vhpOnlyTop5 = vhpTop5.filter((c) => !socialTop5Set.has(c));
  const socialOnlyTop5 = socialTop5.filter((c) => !vhpTop5Set.has(c));

  const allCityKeys = new Set<string>([...vhpCityMap.keys(), ...socialCityMap.keys()]);
  const cityRows: CityComparisonRow[] = [...allCityKeys]
    .map((label) => {
      const v = vhpCityMap.get(label);
      const sPct = socialCityMap.has(label) ? socialCityMap.get(label)! : null;
      const vPct = v ? v.pct : null;
      return {
        label,
        vhpPct: vPct,
        vhpCount: v?.count ?? 0,
        socialPct: sPct,
        diffPts: vPct !== null && sPct !== null ? round1(sPct - vPct) : null,
        inBothTop5: vhpTop5Set.has(label) && socialTop5Set.has(label),
      };
    })
    .sort(
      (a, b) =>
        Math.max(b.vhpPct ?? 0, b.socialPct ?? 0) - Math.max(a.vhpPct ?? 0, a.socialPct ?? 0) ||
        a.label.localeCompare(b.label, "id"),
    )
    .slice(0, 8);

  const top5Denom = Math.min(5, Math.max(vhpTop5.length, 1));
  const cityScorePct = cityComparable ? round1((matchedTop5.length / top5Denom) * 100) : null;
  const cityStatus: AlignmentDimensionStatus = !cityComparable
    ? "belum_dapat_dibandingkan"
    : matchedTop5.length >= 3
      ? "sesuai"
      : matchedTop5.length >= 2
        ? "cukup_sesuai"
        : "berbeda";

  // 4. Skor keseluruhan tertimbang dinamis sesuai dimensi yang tersedia pada kedua sisi
  const weightedParts: Array<{ score: number; weight: number }> = [];
  if (ageOverlapPct !== null) weightedParts.push({ score: ageOverlapPct, weight: 0.45 });
  if (genderOverlapPct !== null) weightedParts.push({ score: genderOverlapPct, weight: 0.25 });
  if (cityScorePct !== null) weightedParts.push({ score: cityScorePct, weight: 0.30 });

  const totalWeight = weightedParts.reduce((s, p) => s + p.weight, 0);
  const overallScorePct =
    totalWeight > 0
      ? Math.round(weightedParts.reduce((s, p) => s + p.score * p.weight, 0) / totalWeight)
      : null;

  const overallVerdict: AlignmentOverallVerdict =
    overallScorePct === null
      ? "belum_dapat_dibandingkan"
      : overallScorePct >= 75
        ? "sesuai"
        : overallScorePct >= 55
          ? "sebagian_sesuai"
          : "belum_sesuai";

  // 5. Susun temuan & saran konkret berbasis angka nyata
  const insights: string[] = [];
  const recommendedActions: string[] = [];

  if (ageComparable && vhpTopAge && socialTopAge) {
    if (vhpTopAge.label === socialTopAge.label) {
      insights.push(
        `Usia dominan selaras: kelompok ${vhpTopAge.label} tahun memimpin baik di tamu menginap VHP (${vhpTopAge.vhpPct?.toLocaleString("id-ID")}%) maupun ${socialLabel} (${socialTopAge.socialPct?.toLocaleString("id-ID")}%), dengan kecocokan distribusi ${ageOverlapPct?.toLocaleString("id-ID")}%.`,
      );
    } else {
      insights.push(
        `Puncak usia bergeser: tamu menginap aktual VHP terbanyak di ${vhpTopAge.label} tahun (${vhpTopAge.vhpPct?.toLocaleString("id-ID")}%), sedangkan ${socialLabel} paling banyak di ${socialTopAge.label} tahun (${socialTopAge.socialPct?.toLocaleString("id-ID")}%).`,
      );
    }
    if (biggestVhpUnderServed) {
      recommendedActions.push(
        `Perkuat materi konten dan penargetan iklan untuk usia ${biggestVhpUnderServed.label} tahun yang menyumbang ${biggestVhpUnderServed.vhpPct.toLocaleString("id-ID")}% tamu menginap aktual VHP tetapi baru ${biggestVhpUnderServed.socialPct.toLocaleString("id-ID")}% di ${socialLabel}.`,
      );
    }
    if (biggestSocialOverIndex) {
      recommendedActions.push(
        `Audiens usia ${biggestSocialOverIndex.label} tahun tinggi di ${socialLabel} (${biggestSocialOverIndex.socialPct.toLocaleString("id-ID")}%) dibanding konversi kamar VHP (${biggestSocialOverIndex.vhpPct.toLocaleString("id-ID")}%): uji penawaran paket terjangkau atau arahkan ke outlet F&B / kunjungan harian.`,
      );
    }
  }

  if (genderComparable && femaleDiffPts !== null && vhpFemalePct !== null && vhpMalePct !== null && socialFemalePct !== null && socialMalePct !== null) {
    if (Math.abs(femaleDiffPts) <= 10) {
      insights.push(
        `Komposisi gender relatif sejalan (VHP: Pria ${vhpMalePct.toLocaleString("id-ID")}% / Wanita ${vhpFemalePct.toLocaleString("id-ID")}% vs ${socialLabel}: Pria ${socialMalePct.toLocaleString("id-ID")}% / Wanita ${socialFemalePct.toLocaleString("id-ID")}%).`,
      );
    } else if (femaleDiffPts > 10) {
      insights.push(
        `Audiens ${socialLabel} lebih banyak Wanita (${socialFemalePct.toLocaleString("id-ID")}%) dibanding profil pendaftar kamar VHP (${vhpFemalePct.toLocaleString("id-ID")}%, selisih +${femaleDiffPts.toLocaleString("id-ID")} poin). Catatan: di hotel keluarga/pasangan, nama check-in VHP sering atas nama suami meski istri yang meriset di media sosial.`,
      );
    } else {
      insights.push(
        `Audiens ${socialLabel} lebih banyak Pria (${socialMalePct.toLocaleString("id-ID")}%) dibanding pendaftar kamar VHP (${vhpMalePct.toLocaleString("id-ID")}%).`,
      );
    }
  }

  if (cityComparable) {
    if (matchedTop5.length > 0) {
      insights.push(
        `${matchedTop5.length} dari ${top5Denom} kota penginap teratas VHP cocok dengan ${socialLabel}: ${matchedTop5.join(", ")}.`,
      );
    } else {
      insights.push(
        `Belum ada kota dalam 5 besar tamu aktual VHP (${vhpTop5.join(", ")}) yang masuk 5 besar ${socialLabel} (${socialTop5.join(", ")}).`,
      );
    }
    if (vhpOnlyTop5.length > 0) {
      recommendedActions.push(
        `Kota dengan konversi kamar tinggi di VHP (${vhpOnlyTop5.slice(0, 3).join(", ")}) belum masuk 5 besar ${socialLabel}: tambahkan penargetan geografis kota ini pada konten & iklan Kamar & Resort.`,
      );
    }
  }

  if (recommendedActions.length === 0 && overallVerdict === "sesuai") {
    recommendedActions.push(
      `Profil audiens ${socialLabel} sudah selaras dengan tamu menginap aktual VHP. Pertahankan sudut konten keluarga/liburan dan dorong ajakan reservasi langsung hari biasa.`,
    );
  }

  return {
    comparable: weightedParts.length > 0,
    socialLabel,
    overallScorePct,
    overallVerdict,
    gender: {
      comparable: genderComparable,
      vhpFemalePct,
      vhpMalePct,
      socialFemalePct,
      socialMalePct,
      femaleDiffPts,
      overlapPct: genderOverlapPct,
      status: genderStatus,
    },
    age: {
      comparable: ageComparable,
      rows: emptyAgeRows,
      vhpTopBucket: vhpTopAge?.label ?? null,
      socialTopBucket: socialTopAge?.label ?? null,
      sameTopBucket: Boolean(ageComparable && vhpTopAge && socialTopAge && vhpTopAge.label === socialTopAge.label),
      overlapPct: ageOverlapPct,
      biggestSocialOverIndex,
      biggestVhpUnderServed,
      status: ageStatus,
    },
    city: {
      comparable: cityComparable,
      rows: cityRows,
      vhpTop5,
      socialTop5,
      matchedTop5,
      vhpOnlyTop5,
      socialOnlyTop5,
      top5OverlapCount: matchedTop5.length,
      overlapPct: cityScorePct,
      status: cityStatus,
    },
    insights,
    recommendedActions,
  };
}
