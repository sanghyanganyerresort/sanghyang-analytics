import { addDays } from "./metrics";

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface DefaultMarketingRange {
  startDate: string;
  endDate: string;
  usedRollingFallback: boolean;
}

/**
 * Menentukan rentang tanggal bawaan halaman & API Marketing (`/marketing`, demografi VHP, insights sosmed).
 * Secara normal memakai awal bulan berjalan hingga hari ini (`YYYY-MM-01..today`).
 * Pada tanggal 1 bulan/tahun baru (`monthStart === today`), bila bulan berjalan belum memiliki data sama sekali,
 * beralih otomatis ke jendela bergulir 30 hari terakhir (`today - 29 hari..today`) agar tampilan awal
 * pagi 1 Januari (atau tgl 1 bulan baru) tidak menampilkan layar kosong.
 */
export function resolveDefaultMarketingDateRange(
  todayIso: string,
  options?: {
    latestDataDay?: string | null;
    hasCurrentMonthData?: boolean;
    rollingDays?: number;
  },
): DefaultMarketingRange {
  const monthStart = `${todayIso.slice(0, 7)}-01`;
  const rollingDays = Math.max(1, options?.rollingDays ?? 30);

  if (monthStart !== todayIso) {
    return { startDate: monthStart, endDate: todayIso, usedRollingFallback: false };
  }

  const latest = options?.latestDataDay && ISO_DAY_RE.test(options.latestDataDay) ? options.latestDataDay : null;
  const hasCurrentData =
    options?.hasCurrentMonthData === true || (latest !== null && latest >= monthStart);

  if (hasCurrentData) {
    return { startDate: monthStart, endDate: todayIso, usedRollingFallback: false };
  }

  return {
    startDate: addDays(todayIso, -(rollingDays - 1)),
    endDate: todayIso,
    usedRollingFallback: true,
  };
}

/**
 * Menghitung bulan awal baseline dinamis (`YYYY-MM`) untuk laporan bulanan iklan vs revenue kamar VHP
 * menggunakan jendela bergulir `windowMonths` (bawaan 12 bulan) dari tanggal data terakhir atau kemarin,
 * tanpa hardcode `"2026-01"` yang akan memicu puluhan/ratusan kueri saat melewati beberapa tahun.
 */
export function rollingBaselineMonth(
  todayIso: string,
  lastDataDay?: string | null,
  windowMonths = 12,
): string {
  const yesterday = addDays(todayIso, -1);
  const anchorDay =
    lastDataDay && ISO_DAY_RE.test(lastDataDay) && lastDataDay < todayIso ? lastDataDay : yesterday;
  const year = Number(anchorDay.slice(0, 4));
  const month = Number(anchorDay.slice(5, 7));
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return `${todayIso.slice(0, 4)}-01`;
  }
  const span = Math.max(1, Math.trunc(windowMonths));
  const startTotalMonths = year * 12 + (month - 1) - (span - 1);
  const startYear = Math.floor(startTotalMonths / 12);
  const startMonth = (((startTotalMonths % 12) + 12) % 12) + 1;
  return `${String(startYear).padStart(4, "0")}-${String(startMonth).padStart(2, "0")}`;
}
