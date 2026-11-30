/**
 * Fitur kalender dan musiman resort pantai Indonesia (2026-2027) untuk mesin prediksi revenue.
 * Modul murni tanpa dependensi server agar dapat dijalankan di CLI, unit test, maupun runtime server.
 */

const DAY_MS = 86_400_000;

/** Libur nasional resmi Indonesia 2026-2027 (SKB 3 Menteri 2026 & proyeksi kalender resmi 2027). */
const NATIONAL_HOLIDAYS: Readonly<Record<string, string>> = {
  // 2026
  "2026-01-01": "Tahun Baru 2026",
  "2026-01-16": "Isra Mikraj",
  "2026-02-17": "Tahun Baru Imlek",
  "2026-03-19": "Hari Suci Nyepi",
  "2026-03-21": "Idul Fitri 1447 H",
  "2026-03-22": "Idul Fitri 1447 H",
  "2026-04-03": "Wafat Yesus Kristus",
  "2026-04-05": "Hari Paskah",
  "2026-05-01": "Hari Buruh",
  "2026-05-14": "Kenaikan Yesus Kristus",
  "2026-05-27": "Idul Adha 1447 H",
  "2026-05-31": "Hari Raya Waisak",
  "2026-06-01": "Hari Lahir Pancasila",
  "2026-06-16": "Tahun Baru Islam",
  "2026-08-17": "Hari Kemerdekaan RI",
  "2026-08-25": "Maulid Nabi Muhammad",
  "2026-12-25": "Hari Raya Natal",
  // 2027
  "2027-01-01": "Tahun Baru 2027",
  "2027-01-05": "Isra Mikraj",
  "2027-02-06": "Tahun Baru Imlek",
  "2027-03-09": "Hari Suci Nyepi",
  "2027-03-10": "Idul Fitri 1448 H",
  "2027-03-11": "Idul Fitri 1448 H",
  "2027-03-26": "Wafat Yesus Kristus",
  "2027-03-28": "Hari Paskah",
  "2027-05-01": "Hari Buruh",
  "2027-05-06": "Kenaikan Yesus Kristus",
  "2027-05-17": "Idul Adha 1448 H",
  "2027-05-20": "Hari Raya Waisak",
  "2027-06-01": "Hari Lahir Pancasila",
  "2027-06-06": "Tahun Baru Islam",
  "2027-08-15": "Maulid Nabi Muhammad",
  "2027-08-17": "Hari Kemerdekaan RI",
  "2027-12-25": "Hari Raya Natal",
};

/** Cuti bersama nasional Indonesia 2026-2027. */
const CUTI_BERSAMA: Readonly<Record<string, string>> = {
  // 2026
  "2026-02-16": "Cuti Bersama Imlek",
  "2026-03-18": "Cuti Bersama Nyepi",
  "2026-03-20": "Cuti Bersama Idul Fitri",
  "2026-03-23": "Cuti Bersama Idul Fitri",
  "2026-03-24": "Cuti Bersama Idul Fitri",
  "2026-05-15": "Cuti Bersama Kenaikan Yesus Kristus",
  "2026-05-28": "Cuti Bersama Idul Adha",
  "2026-12-24": "Cuti Bersama Natal",
  // 2027
  "2027-03-08": "Cuti Bersama Nyepi",
  "2027-03-12": "Cuti Bersama Idul Fitri",
  "2027-12-24": "Cuti Bersama Natal",
};

/** Periode Ramadan 2026-2027 (memengaruhi pola kunjungan resort pantai & F&B siang/malam). */
const RAMADAN_SPANS: readonly [string, string][] = [
  ["2026-02-18", "2026-03-20"],
  ["2027-02-08", "2027-03-09"],
];

/** Periode libur sekolah & libur lebaran Jabodetabek-Banten. */
const SCHOOL_HOLIDAY_SPANS: readonly [string, string][] = [
  ["2026-01-01", "2026-01-04"],
  ["2026-03-18", "2026-03-29"],
  ["2026-06-15", "2026-07-12"],
  ["2026-12-18", "2027-01-03"],
  ["2027-03-08", "2027-03-16"],
  ["2027-06-14", "2027-07-11"],
  ["2027-12-18", "2027-12-31"],
];

export function addIsoDays(iso: string, days: number): string {
  const ts = Date.parse(`${iso}T00:00:00Z`);
  return new Date(ts + days * DAY_MS).toISOString().slice(0, 10);
}

export function diffIsoDays(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS);
}

export function listIsoDays(fromIso: string, toIso: string): string[] {
  const out: string[] = [];
  for (let d = fromIso; d <= toIso; d = addIsoDays(d, 1)) {
    out.push(d);
  }
  return out;
}

/** 0 = Minggu, 1 = Senin, ..., 6 = Sabtu (UTC deterministik). */
export function dayOfWeekUtc(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

export function isIndonesiaHoliday(iso: string): { isNationalHoliday: boolean; isCutiBersama: boolean } {
  return {
    isNationalHoliday: Object.prototype.hasOwnProperty.call(NATIONAL_HOLIDAYS, iso),
    isCutiBersama: Object.prototype.hasOwnProperty.call(CUTI_BERSAMA, iso),
  };
}

function isOffDay(iso: string): boolean {
  const dow = dayOfWeekUtc(iso);
  if (dow === 0 || dow === 6) return true;
  const h = isIndonesiaHoliday(iso);
  return h.isNationalHoliday || h.isCutiBersama;
}

/**
 * Mengembalikan true bila tanggal masuk blok hari libur beruntun minimal 3 hari
 * (akhir pekan tersambung libur nasional atau cuti bersama).
 */
export function isIndonesiaLongWeekend(iso: string): boolean {
  if (!isOffDay(iso)) return false;
  let run = 1;
  for (let k = 1; k <= 7 && isOffDay(addIsoDays(iso, -k)); k++) run++;
  for (let k = 1; k <= 7 && isOffDay(addIsoDays(iso, k)); k++) run++;
  return run >= 3;
}

function inAnySpan(iso: string, spans: readonly [string, string][]): boolean {
  for (const [start, end] of spans) {
    if (iso >= start && iso <= end) return true;
  }
  return false;
}

/** Intensitas musim Nataru (0 di luar periode, menanjak 15-23 Des, puncak 1.0 pada 24 Des-2 Jan). */
export function nataruIntensity(iso: string): number {
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  if (month === 12) {
    if (day < 15) return 0;
    if (day >= 24) return 1;
    return Number(((day - 14) / 10).toFixed(3));
  }
  if (month === 1) {
    if (day <= 2) return 1;
    if (day === 3) return 0.5;
    if (day === 4) return 0.25;
  }
  return 0;
}

function dayOfYear(iso: string): number {
  const year = iso.slice(0, 4);
  return diffIsoDays(`${year}-01-01`, iso) + 1;
}

export interface CalendarFeatureSet {
  dowMon: number;
  dowTue: number;
  dowWed: number;
  dowThu: number;
  dowFri: number;
  dowSat: number;
  isSatSun: number;
  isFriSat: number;
  isNationalHoliday: number;
  isCutiBersama: number;
  isHolidayEve: number;
  isLongWeekend: number;
  isSchoolHoliday: number;
  isRamadan: number;
  isNataru: number;
  isPaydayWindow: number;
  fourierYrSin1: number;
  fourierYrCos1: number;
  fourierYrSin2: number;
  fourierYrCos2: number;
  fourierMoSin1: number;
  fourierMoCos1: number;
  timeTrend: number;
}

const EPOCH_BASE_DATE = "2026-01-01";

export function buildCalendarFeatures(iso: string): CalendarFeatureSet {
  const dow = dayOfWeekUtc(iso);
  const holiday = isIndonesiaHoliday(iso);
  const tomorrow = addIsoDays(iso, 1);
  const tomorrowHoliday = isIndonesiaHoliday(tomorrow);
  const tomorrowDow = dayOfWeekUtc(tomorrow);
  const dom = Number(iso.slice(8, 10));
  const doy = dayOfYear(iso);
  const yearAngle = (2 * Math.PI * doy) / 365.25;
  const monthAngle = (2 * Math.PI * dom) / 30.4375;

  // Tren waktu dinormalisasi terhadap 1 tahun agar koefisien stabil dan tidak meledak saat ekstrapolasi.
  const rawDays = diffIsoDays(EPOCH_BASE_DATE, iso);
  const timeTrend = rawDays / 365;

  return {
    dowMon: dow === 1 ? 1 : 0,
    dowTue: dow === 2 ? 1 : 0,
    dowWed: dow === 3 ? 1 : 0,
    dowThu: dow === 4 ? 1 : 0,
    dowFri: dow === 5 ? 1 : 0,
    dowSat: dow === 6 ? 1 : 0,
    isSatSun: dow === 6 || dow === 0 ? 1 : 0,
    isFriSat: dow === 5 || dow === 6 ? 1 : 0,
    isNationalHoliday: holiday.isNationalHoliday ? 1 : 0,
    isCutiBersama: holiday.isCutiBersama ? 1 : 0,
    isHolidayEve: tomorrowHoliday.isNationalHoliday || tomorrowHoliday.isCutiBersama || tomorrowDow === 6 ? 1 : 0,
    isLongWeekend: isIndonesiaLongWeekend(iso) ? 1 : 0,
    isSchoolHoliday: inAnySpan(iso, SCHOOL_HOLIDAY_SPANS) ? 1 : 0,
    isRamadan: inAnySpan(iso, RAMADAN_SPANS) ? 1 : 0,
    isNataru: nataruIntensity(iso),
    isPaydayWindow: dom >= 25 || dom <= 3 ? 1 : 0,
    fourierYrSin1: Math.sin(yearAngle),
    fourierYrCos1: Math.cos(yearAngle),
    fourierYrSin2: Math.sin(2 * yearAngle),
    fourierYrCos2: Math.cos(2 * yearAngle),
    fourierMoSin1: Math.sin(monthAngle),
    fourierMoCos1: Math.cos(monthAngle),
    timeTrend,
  };
}

/** Label pendorong kalender awam dalam Bahasa Indonesia (tanpa em dash) untuk tooltip dasbor. */
export function describeCalendarDrivers(iso: string): string[] {
  const f = buildCalendarFeatures(iso);
  const drivers: string[] = [];
  const holidayName = NATIONAL_HOLIDAYS[iso] ?? CUTI_BERSAMA[iso];
  if (holidayName) {
    drivers.push(`libur ${holidayName}`);
  } else if (f.isLongWeekend > 0) {
    drivers.push("long weekend");
  }
  if (f.isNataru >= 0.4) {
    drivers.push("musim Nataru");
  } else if (f.isSchoolHoliday > 0 && !holidayName) {
    drivers.push("libur sekolah");
  }
  if (f.isSatSun > 0 || f.dowFri > 0) {
    drivers.push("akhir pekan");
  }
  if (f.isPaydayWindow > 0) {
    drivers.push("efek gajian");
  }
  return drivers;
}
