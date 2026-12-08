export type DashboardFilterMode = "day" | "range" | "month";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Menormalkan tanggal ISO YYYY-MM-DD agar hari yang melewati akhir bulan (mis. 2026-11-31 atau 2026-02-30)
 * dijepit ke hari terakhir bulan yang sah (2026-11-30 / 2026-02-28) alih-alih gagal di PostgreSQL atau melompat bulan.
 */
export function clampIsoDate(value: string): string {
  const m = ISO_DATE_RE.exec(value.trim());
  if (!m) return value;
  const year = Math.min(9999, Math.max(1900, Number(m[1])));
  const month = Math.min(12, Math.max(1, Number(m[2])));
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(maxDay, Math.max(1, Number(m[3])));
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function dashboardFilterKey(
  activeMode: DashboardFilterMode,
  activeStartDate: string,
  activeEndDate: string,
): string {
  return `${activeMode}|${activeStartDate}|${activeEndDate}`;
}

export function normalizeDashboardRange(startDate: string, endDate: string): { startDate: string; endDate: string } {
  const s = clampIsoDate(startDate);
  const e = clampIsoDate(endDate);
  return e < s ? { startDate: e, endDate: s } : { startDate: s, endDate: e };
}
