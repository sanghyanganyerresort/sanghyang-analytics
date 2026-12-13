/** DD/MM/YYYY, regardless of browser/system locale. */
export function formatDateID(value: string | Date): string {
  if (typeof value === "string") {
    const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (isoDate) return `${isoDate[3]}/${isoDate[2]}/${isoDate[1]}`;
  }
  const d = typeof value === "string" ? new Date(value) : value;
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()}`;
}

// Bisnisnya jalan di WIB, jadi "hari ini" harus tanggal Jakarta — bukan UTC.
// Sebelum 07:00 WIB keduanya beda hari, dan tanggal default seluruh aplikasi
// ikut mundur sehari. formatToParts dipakai (bukan format()) supaya urutan
// tahun-bulan-hari tidak bergantung pada data locale.
const JAKARTA_YMD = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Tanggal hari ini (YYYY-MM-DD) menurut zona Asia/Jakarta. */
export function todayISO(now: Date = new Date()): string {
  const part = Object.fromEntries(JAKARTA_YMD.formatToParts(now).map((p) => [p.type, p.value]));
  return `${part.year}-${part.month}-${part.day}`;
}

const JAKARTA_DATETIME = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** "17 Nov 2026, 11.40 WIB" for a stored timestamp. */
export function formatDateTimeWIB(iso: string): string {
  return `${JAKARTA_DATETIME.format(new Date(iso))} WIB`;
}

const JAKARTA_DATETIME_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** "17/11/2026, 11.40 WIB" dalam format DD/MM/YYYY konsisten lintas lokal browser. */
export function formatDateTimeID(iso: string): string {
  const part = Object.fromEntries(JAKARTA_DATETIME_PARTS.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  const hh = part.hour === "24" ? "00" : part.hour;
  return `${part.day}/${part.month}/${part.year}, ${hh}.${part.minute} WIB`;
}

/** "11.40 WIB" untuk penanda waktu catatan otomatis bila keterangan kosong. */
export function formatTimeWIB(iso: string): string {
  const part = Object.fromEntries(JAKARTA_DATETIME_PARTS.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  const hh = part.hour === "24" ? "00" : part.hour;
  return `${hh}.${part.minute} WIB`;
}

const MONTHS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** Short period label for chart axes: "1–14 Nov", or "28 Okt – 3 Nov" across months. */
export function formatPeriodShort(start: string, end: string): string {
  const [, m1, d1] = start.split("-").map(Number);
  const [, m2, d2] = end.split("-").map(Number);
  return m1 === m2 ? `${d1}–${d2} ${MONTHS_ID[m2 - 1]}` : `${d1} ${MONTHS_ID[m1 - 1]} – ${d2} ${MONTHS_ID[m2 - 1]}`;
}

/**
 * Rentang tanggal dalam format baku DD/MM/YYYY: "01/11/2026 – 21/11/2026" atau "22/11/2026" untuk hari tunggal.
 * Modul murni tanpa direktif client agar aman dipanggil dari Server maupun Client Component.
 */
export function rangeText(from: string, to: string): string {
  if (from === to) return formatDateID(from);
  return `${formatDateID(from)} – ${formatDateID(to)}`;
}
