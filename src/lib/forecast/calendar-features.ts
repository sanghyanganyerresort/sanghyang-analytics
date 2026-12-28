/**
 * Fitur kalender dan musiman resort pantai Indonesia (dinamis untuk tahun mana pun: 2026..2040+)
 * untuk mesin prediksi revenue. Sumber hari libur nasional, cuti bersama, Ramadhan, dan libur sekolah
 * berasal dari `src/lib/marketing-schedule/indonesia-calendar.ts` agar tidak pernah berhenti di 2027.
 * Modul murni tanpa dependensi server agar dapat dijalankan di CLI, unit test, maupun runtime server.
 */
import {
  getIndonesiaDayCalendarInfo,
  isLongWeekendDay,
} from "@/lib/marketing-schedule/indonesia-calendar";

const DAY_MS = 86_400_000;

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
  const info = getIndonesiaDayCalendarInfo(iso);
  return {
    isNationalHoliday: info.isNationalHoliday,
    isCutiBersama: info.isCutiBersama,
  };
}

/**
 * Mengembalikan true bila tanggal masuk blok hari libur beruntun minimal 3 hari
 * (akhir pekan tersambung libur nasional atau cuti bersama) untuk tahun mana pun.
 */
export function isIndonesiaLongWeekend(iso: string): boolean {
  return isLongWeekendDay(iso);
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
const CALENDAR_FEATURES_CACHE = new Map<string, CalendarFeatureSet>();
const MAX_CALENDAR_FEATURES_CACHE = 8_000;

export function buildCalendarFeatures(iso: string): CalendarFeatureSet {
  const cached = CALENDAR_FEATURES_CACHE.get(iso);
  if (cached) return cached;
  const dow = dayOfWeekUtc(iso);
  const info = getIndonesiaDayCalendarInfo(iso);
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

  const features: CalendarFeatureSet = {
    dowMon: dow === 1 ? 1 : 0,
    dowTue: dow === 2 ? 1 : 0,
    dowWed: dow === 3 ? 1 : 0,
    dowThu: dow === 4 ? 1 : 0,
    dowFri: dow === 5 ? 1 : 0,
    dowSat: dow === 6 ? 1 : 0,
    isSatSun: dow === 6 || dow === 0 ? 1 : 0,
    isFriSat: dow === 5 || dow === 6 ? 1 : 0,
    isNationalHoliday: info.isNationalHoliday ? 1 : 0,
    isCutiBersama: info.isCutiBersama ? 1 : 0,
    isHolidayEve: tomorrowHoliday.isNationalHoliday || tomorrowHoliday.isCutiBersama || tomorrowDow === 6 ? 1 : 0,
    isLongWeekend: isIndonesiaLongWeekend(iso) ? 1 : 0,
    isSchoolHoliday: info.isSchoolHoliday ? 1 : 0,
    isRamadan: info.isRamadan ? 1 : 0,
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
  if (CALENDAR_FEATURES_CACHE.size >= MAX_CALENDAR_FEATURES_CACHE) CALENDAR_FEATURES_CACHE.clear();
  CALENDAR_FEATURES_CACHE.set(iso, features);
  return features;
}

/** Label pendorong kalender awam dalam Bahasa Indonesia (tanpa em dash) untuk tooltip dasbor. */
export function describeCalendarDrivers(iso: string): string[] {
  const f = buildCalendarFeatures(iso);
  const info = getIndonesiaDayCalendarInfo(iso);
  const drivers: string[] = [];
  const holidayName = info.holidayName;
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
