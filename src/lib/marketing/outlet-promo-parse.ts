/**
 * Pengurai periode promo tertulis, pemecah takarir multi-penawaran, rekonsiliasi sumber adaptif,
 * dan pencocokan menu terjual kasir VHP untuk Audit Promo Outlet.
 * Modul murni tanpa ketergantungan DB atau jaringan.
 */
import { outletForInstagramAccount } from "@/lib/market/marketing-sosmed";
import { classifyPromoOrEvent, OWN_SOCIAL_POST_CATEGORY } from "@/lib/market/promo-radar";
import type { OutletKey } from "./market-intelligence-types";
import type { OwnPromoRow, PromoSpan } from "./outlet-promo-audit";

export interface OutletCatalogMenu {
  description: string;
  category: string;
}

export interface ParsedCaptionOffer {
  outlet: OutletKey;
  title: string;
  body: string;
  start: string;
  end: string | null;
}

export interface PromoMenuMatch {
  scope: "menu" | "kategori" | "tidak-cocok";
  scopeLabel: string | null;
  matchedDescriptions: string[];
  unitLabel: "porsi" | "malam";
}

const MONTHS: Record<string, number> = {
  jan: 1,
  januari: 1,
  january: 1,
  feb: 2,
  februari: 2,
  february: 2,
  mar: 3,
  maret: 3,
  march: 3,
  apr: 4,
  april: 4,
  mei: 5,
  may: 5,
  jun: 6,
  juni: 6,
  june: 6,
  jul: 7,
  juli: 7,
  july: 7,
  agt: 8,
  agu: 8,
  agust: 8,
  agustus: 8,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  okt: 10,
  oktober: 10,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  des: 12,
  desember: 12,
  dec: 12,
  december: 12,
};

const MONTH_PATTERN = Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join("|");

const M = String.raw`(${MONTH_PATTERN})(?![a-z])`;
const SEP = String.raw`(?:\s*(?:[-–—]|s\/?d\.?|sampai(?:\s+dengan)?|hingga|to)\s*)`;
const OPEN_RANGE_AFTER = String.raw`(?!\s*(?:20\d{2}\s*)?(?:[-–—]|s\/?d\.?|sampai|hingga|to)\b)`;
const WEEKDAY_PATTERN = String.raw`(?:senin|selasa|rabu|kamis|jum['’]?at|sabtu|minggu|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)`;

// Format Indonesia/internasional: "25 Nov – 5 Des 2026", "28 Desember 2026 s/d 3 Januari 2027".
const CROSS_MONTH_RE = new RegExp(
  String.raw`(?<!\d)(\d{1,2})\s+${M}\.?(?:\s+(20\d{2}))?${SEP}(\d{1,2})\s+${M}\.?(?:\s+(20\d{2}))?(?!\d)`,
  "i",
);

// Format Bahasa Inggris lintas bulan: "Nov 25 - Dec 5, 2026".
const EN_CROSS_MONTH_RE = new RegExp(
  String.raw`\b${M}\.?\s+(\d{1,2})(?:,?\s+(20\d{2}))?${SEP}${M}\.?\s+(\d{1,2})(?:,?\s+(20\d{2}))?(?!\d)`,
  "i",
);

// Format satu bulan: "21–30 November 2026", "21 s/d 30 Nov".
const SAME_MONTH_RE = new RegExp(
  String.raw`(?<!\d)(\d{1,2})${SEP}(\d{1,2})\s+${M}\.?(?:\s+(20\d{2}))?(?!\d)`,
  "i",
);

// Format Bahasa Inggris satu bulan: "Nov 21-30, 2026", "November 21–30 2026".
const EN_SAME_MONTH_RE = new RegExp(
  String.raw`\b${M}\.?\s+(\d{1,2})${SEP}(\d{1,2})(?:,?\s+(20\d{2}))?(?!\d)`,
  "i",
);

// Batas akhir: "berlaku s/d 30 Nov 2026", "valid until 15 Dec 2026".
const UNTIL_DATE_RE = new RegExp(
  String.raw`\b(?:berlaku\s+(?:sampai(?:\s+dengan)?|hingga|s\/?d\.?)|valid\s+(?:until|till|thru|through)|sampai(?:\s+dengan)?|hingga|s\/?d\.?|until)\s+(\d{1,2})\s+${M}\.?(?:\s+(20\d{2}))?(?!\d)`,
  "i",
);

// Batas akhir Bahasa Inggris: "valid until November 30, 2026".
const EN_UNTIL_DATE_RE = new RegExp(
  String.raw`\b(?:valid\s+(?:until|till|thru|through)|until|till)\s+${M}\.?\s+(\d{1,2})(?:,?\s+(20\d{2}))?(?!\d)`,
  "i",
);

// Tanggal tunggal eksplisit (tidak diikuti penanda rentang terbuka seperti "s/d selesai").
const SINGLE_DATE_RE = new RegExp(
  String.raw`\b(?:khusus|hanya|berlaku(?:\s+tanggal)?|periode|tanggal)\s+(\d{1,2})\s+${M}\.?(?:\s+(20\d{2}))?(?!\d)${OPEN_RANGE_AFTER}`,
  "i",
);

// Promo bulanan di teks biasa: "Promo November", "Special Promo November", "Spesial November",
// "Khusus November", "Selama bulan November", "Berlaku November", "Berlaku sampai akhir November".
const MONTH_PROMO_RE = new RegExp(
  String.raw`\b(?:promo(?:\s+(?:special|spesial|akhir))?(?:\s+bulan)?|(?:special|spesial)(?:\s+promo)?(?:\s+bulan)?|(?:khusus|selama|sepanjang|periode|edisi)(?:\s+(?:di\s+|pada\s+)?bulan)?|berlaku(?:\s+(?:selama|sepanjang|di|pada))?(?:\s+bulan)?|(?:berlaku\s+)?(?:sampai(?:\s+dengan)?|hingga|s\/?d\.?)(?:\s+akhir)?(?:\s+bulan)?|(?:valid\s+)?(?:until|till|thru|through)(?:\s+(?:the\s+)?end\s+of)?|valid\s+(?:in|for|throughout))\s+${M}\.?(?:\s+(20\d{2}))?(?![a-z])`,
  "i",
);

// Tagar promo bulanan ketat di seluruh token (mencegah salah cocok seperti #promomarketing atau #novembervibes).
const HASHTAG_TOKEN_RE = /#([a-z0-9_]+)/gi;
const HASHTAG_PREFIX_MONTH_RE = new RegExp(
  String.raw`^(?:promo(?:_?(?:special|spesial|akhir))?|(?:special|spesial)(?:_?promo)?|khusus|selama|sepanjang|berlaku|edisi|periode|deals?)_?(?:bulan_?)?(${MONTH_PATTERN})(?:_?(20\d{2}))?$`,
  "i",
);
const HASHTAG_MONTH_SUFFIX_RE = new RegExp(
  String.raw`^(${MONTH_PATTERN})(?:_?(20\d{2}))?_?(?:promo|special|spesial|deals?|offers?)(?:_?(20\d{2}))?$`,
  "i",
);

const FULL_MONTH_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function validIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function inferYear(month: number, referenceDay: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(referenceDay)) return null;
  const refYear = Number(referenceDay.slice(0, 4));
  const refMonth = Number(referenceDay.slice(5, 7));
  if (!Number.isFinite(refYear) || !Number.isFinite(refMonth)) return null;
  // Postingan Desember yang menyebut Januari adalah tahun berikutnya; Januari yang menyebut Desember adalah tahun sebelumnya.
  if (refMonth >= 11 && month <= 2) return refYear + 1;
  if (refMonth <= 2 && month >= 11) return refYear - 1;
  return refYear;
}

function monthPromoSpan(month: number, explicitYear: number | null, referenceDay: string): PromoSpan | null {
  const y = explicitYear ?? inferYear(month, referenceDay);
  if (y === null) return null;
  const monthStart = validIso(y, month, 1);
  const monthEnd = validIso(y, month, daysInMonth(y, month));
  if (!monthStart || !monthEnd) return null;
  const from = referenceDay >= monthStart && referenceDay <= monthEnd ? referenceDay : monthStart;
  return { from, to: monthEnd, basis: "tertulis" };
}

function parseHashtagMonthPromo(rawText: string, referenceDay: string): PromoSpan | null {
  for (const match of rawText.matchAll(HASHTAG_TOKEN_RE)) {
    const tag = match[1];
    const prefixHit = tag.match(HASHTAG_PREFIX_MONTH_RE);
    if (prefixHit) {
      const m = MONTHS[prefixHit[1].toLowerCase()];
      const y = prefixHit[2] ? Number(prefixHit[2]) : null;
      const span = monthPromoSpan(m, y, referenceDay);
      if (span) return span;
    }
    const suffixHit = tag.match(HASHTAG_MONTH_SUFFIX_RE);
    if (suffixHit) {
      const m = MONTHS[suffixHit[1].toLowerCase()];
      const yRaw = suffixHit[2] ?? suffixHit[3];
      const y = yRaw ? Number(yRaw) : null;
      const span = monthPromoSpan(m, y, referenceDay);
      if (span) return span;
    }
  }
  return null;
}

/**
 * Memformat rentang periode promo tertulis dalam Bahasa Indonesia (bebas em dash)
 * agar terbaca jelas oleh pengguna sekaligus dapat diurai ulang oleh `parsePromoDateRange`.
 */
export function formatPromoPeriodNote(from: string, to: string): string {
  const [y1, m1, d1] = from.split("-").map(Number);
  const [y2, m2, d2] = to.split("-").map(Number);
  const month1 = FULL_MONTH_ID[m1 - 1];
  const month2 = FULL_MONTH_ID[m2 - 1];
  if (!month1 || !month2) return `Periode ${from} s/d ${to}`;
  if (from === to) return `Periode ${d1} ${month1} ${y1}`;
  if (y1 === y2 && m1 === m2) return `Periode ${d1}–${d2} ${month1} ${y1}`;
  return `Periode ${d1} ${month1} ${y1} s/d ${d2} ${month2} ${y2}`;
}

/**
 * Membaca periode tertulis dari teks promo/takarir maupun tagar (Indonesia maupun Inggris), misalnya
 * "Periode 21–30 November 2026", "Valid Nov 21-30, 2026", "25 Nov – 5 Des 2026",
 * "berlaku s/d 30 Nov 2026", "Special Promo November", atau "#promonovember".
 * Tanggal eksplisit di teks selalu diprioritaskan di atas tagar bulanan.
 * Mengembalikan null bila tidak ada periode tanggal yang tertulis jelas.
 */
export function parsePromoDateRange(rawText: string, referenceDay: string): PromoSpan | null {
  if (!rawText.trim()) return null;
  const text = rawText.replace(/#\w+/g, " ").replace(/\s+/g, " ").trim();

  if (text) {
    const cross = text.match(CROSS_MONTH_RE);
    if (cross) {
      const d1 = Number(cross[1]);
      const m1 = MONTHS[cross[2].toLowerCase()];
      const y1Raw = cross[3] ? Number(cross[3]) : null;
      const d2 = Number(cross[4]);
      const m2 = MONTHS[cross[5].toLowerCase()];
      const y2Raw = cross[6] ? Number(cross[6]) : null;
      const y2 = y2Raw ?? (y1Raw !== null ? (m2 < m1 ? y1Raw + 1 : y1Raw) : inferYear(m2, referenceDay));
      if (y2 !== null) {
        const y1 = y1Raw ?? (m1 > m2 ? y2 - 1 : y2);
        const from = validIso(y1, m1, d1);
        const to = validIso(y2, m2, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }

    const enCross = text.match(EN_CROSS_MONTH_RE);
    if (enCross) {
      const m1 = MONTHS[enCross[1].toLowerCase()];
      const d1 = Number(enCross[2]);
      const y1Raw = enCross[3] ? Number(enCross[3]) : null;
      const m2 = MONTHS[enCross[4].toLowerCase()];
      const d2 = Number(enCross[5]);
      const y2Raw = enCross[6] ? Number(enCross[6]) : null;
      const y2 = y2Raw ?? (y1Raw !== null ? (m2 < m1 ? y1Raw + 1 : y1Raw) : inferYear(m2, referenceDay));
      if (y2 !== null) {
        const y1 = y1Raw ?? (m1 > m2 ? y2 - 1 : y2);
        const from = validIso(y1, m1, d1);
        const to = validIso(y2, m2, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }

    const same = text.match(SAME_MONTH_RE);
    if (same) {
      const d1 = Number(same[1]);
      const d2 = Number(same[2]);
      const m = MONTHS[same[3].toLowerCase()];
      const y = same[4] ? Number(same[4]) : inferYear(m, referenceDay);
      if (y !== null) {
        const from = validIso(y, m, d1);
        const to = validIso(y, m, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }

    const enSame = text.match(EN_SAME_MONTH_RE);
    if (enSame) {
      const m = MONTHS[enSame[1].toLowerCase()];
      const d1 = Number(enSame[2]);
      const d2 = Number(enSame[3]);
      const y = enSame[4] ? Number(enSame[4]) : inferYear(m, referenceDay);
      if (y !== null) {
        const from = validIso(y, m, d1);
        const to = validIso(y, m, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }

    const until = text.match(UNTIL_DATE_RE);
    if (until) {
      const d = Number(until[1]);
      const m = MONTHS[until[2].toLowerCase()];
      const y = until[3] ? Number(until[3]) : inferYear(m, referenceDay);
      if (y !== null) {
        const to = validIso(y, m, d);
        if (to) {
          const from = referenceDay <= to ? referenceDay : to;
          return { from, to, basis: "tertulis" };
        }
      }
    }

    const enUntil = text.match(EN_UNTIL_DATE_RE);
    if (enUntil) {
      const m = MONTHS[enUntil[1].toLowerCase()];
      const d = Number(enUntil[2]);
      const y = enUntil[3] ? Number(enUntil[3]) : inferYear(m, referenceDay);
      if (y !== null) {
        const to = validIso(y, m, d);
        if (to) {
          const from = referenceDay <= to ? referenceDay : to;
          return { from, to, basis: "tertulis" };
        }
      }
    }

    const single = text.match(SINGLE_DATE_RE);
    if (single) {
      const d = Number(single[1]);
      const m = MONTHS[single[2].toLowerCase()];
      const y = single[3] ? Number(single[3]) : inferYear(m, referenceDay);
      if (y !== null) {
        const iso = validIso(y, m, d);
        if (iso) return { from: iso, to: iso, basis: "tertulis" };
      }
    }

    const monthPromo = text.match(MONTH_PROMO_RE);
    if (monthPromo) {
      const m = MONTHS[monthPromo[1].toLowerCase()];
      const y = monthPromo[2] ? Number(monthPromo[2]) : null;
      const span = monthPromoSpan(m, y, referenceDay);
      if (span) return span;
    }
  }

  return parseHashtagMonthPromo(rawText, referenceDay);
}

// Tanggal event eksplisit dengan hari/ikon/label tanggal: "📅 Jumat, 6 November 2026", "Friday, 27 November 2026", "Date: 13 November", "🗓 9 Oktober 2026".
const EVENT_PREFIXED_DATE_RE = new RegExp(
  String.raw`(?:(?:${WEEKDAY_PATTERN})[,.\s]+|(?:date|tanggal|tgl|hari(?:\s*\/\s*tanggal)?)\s*[:|]?\s*|[📅🗓️🗓]\s*)(?:(?:${WEEKDAY_PATTERN})[,.\s]+)?(\d{1,2})\s+${M}\.?(?:\s*,?\s*(20\d{2}))?(?!\d)`,
  "iu",
);

// Tanggal event format Inggris dengan hari/ikon/label: "Friday, November 27, 2026", "Date: Nov 13".
const EVENT_EN_PREFIXED_DATE_RE = new RegExp(
  String.raw`(?:(?:${WEEKDAY_PATTERN})[,.\s]+|(?:date|tanggal|tgl)\s*[:|]?\s*|[📅🗓️🗓]\s*)(?:(?:${WEEKDAY_PATTERN})[,.\s]+)?${M}\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(20\d{2}))?(?!\d)`,
  "iu",
);

// Tanggal penuh berdiri sendiri dengan tahun 4 digit (bukan nominal harga): "17 October 2026".
const EVENT_FULL_DATE_RE = new RegExp(
  String.raw`(?<!\b(?:rp\.?|idr|usd)\s*)(?<!\d)(\d{1,2})\s+${M}\.?\s+(20\d{2})(?!\d)`,
  "i",
);

// Rentang akhir pekan tanpa nama bulan: "📅 Sabtu & Minggu | 24–25 🕒 15.00–23.00 WIB".
const EVENT_WEEKEND_DAYS_RE =
  /(?:sabtu\s*(?:&|dan)\s*minggu|jum['’]?at\s*(?:&|dan)\s*sabtu|weekend|[📅🗓️🗓])\s*(?:\||:|-)?\s*(\d{1,2})\s*[-–—]\s*(\d{1,2})(?!\s*(?:\.\d|:|wib|wita|wit|am|pm|\d))/iu;

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const EVENT_RECAP_OR_GROUP_RE =
  /\b(?:recap(?:\s+moments?)?|throwback|aftermovie|thank\s+you\s+for\s+bringing\s+the\s+vibes|keseruan\s+(?:hari\s+ini|minggu\s+pagi\s+ini|acara)|terima\s*kasih\s+(?:pt|cv|tim|keluarga|rombongan|kimia\s+farma)\b|welcome\s+(?:pt|cv|tim|rombongan|keluarga)\b|telah\s+(?:berkunjung|mempercayakan)|fullday\s+meeting\s+pt|lunch\s+group\b|building\s+stronger\s+teams|(?:eat|dine)\s+together|happy\s+birthday|selamat\s+ulang\s+tahun)\b/i;

/** true bila postingan adalah recap acara lalu, dokumentasi/ucapan terima kasih rombongan, atau ulang tahun tanpa jadwal event mendatang. */
export function isEventRecapOrGroupPost(rawText: string): boolean {
  const text = rawText.replace(/#\w+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return true;
  return EVENT_RECAP_OR_GROUP_RE.test(text);
}

/**
 * Mengurai TANGGAL EVENT SEBENARNYA dari takarir (mis. "📅 Jumat, 6 November 2026" -> 2026-11-06..2026-11-06,
 * "Friday, 27 November 2026" -> 2026-11-27..2026-11-27, "Date: 13 November" -> 2026-11-13..2026-11-13).
 * Bila takarir tidak mengulang tanggalnya, memakai `explicitEndsAt` dari DB sebagai tanggal hari-H tunggal.
 * Mengembalikan null bila tidak ada tanggal event terjadwal yang jelas (tidak pernah menarik rentang teaser..hari-H).
 */
export function parseEventDateRange(
  rawText: string,
  referenceDay: string,
  explicitEndsAt?: string | null,
): PromoSpan | null {
  const text = rawText.replace(/#\w+/g, " ").replace(/\s+/g, " ").trim();
  if (text) {
    const cross = text.match(CROSS_MONTH_RE);
    if (cross) {
      const d1 = Number(cross[1]);
      const m1 = MONTHS[cross[2].toLowerCase()];
      const y1Raw = cross[3] ? Number(cross[3]) : null;
      const d2 = Number(cross[4]);
      const m2 = MONTHS[cross[5].toLowerCase()];
      const y2Raw = cross[6] ? Number(cross[6]) : null;
      const y2 = y2Raw ?? (y1Raw !== null ? (m2 < m1 ? y1Raw + 1 : y1Raw) : inferYear(m2, referenceDay));
      if (y2 !== null) {
        const y1 = y1Raw ?? (m1 > m2 ? y2 - 1 : y2);
        const from = validIso(y1, m1, d1);
        const to = validIso(y2, m2, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }

    const enCross = text.match(EN_CROSS_MONTH_RE);
    if (enCross) {
      const m1 = MONTHS[enCross[1].toLowerCase()];
      const d1 = Number(enCross[2]);
      const y1Raw = enCross[3] ? Number(enCross[3]) : null;
      const m2 = MONTHS[enCross[4].toLowerCase()];
      const d2 = Number(enCross[5]);
      const y2Raw = enCross[6] ? Number(enCross[6]) : null;
      const y2 = y2Raw ?? (y1Raw !== null ? (m2 < m1 ? y1Raw + 1 : y1Raw) : inferYear(m2, referenceDay));
      if (y2 !== null) {
        const y1 = y1Raw ?? (m1 > m2 ? y2 - 1 : y2);
        const from = validIso(y1, m1, d1);
        const to = validIso(y2, m2, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }

    const same = text.match(SAME_MONTH_RE);
    if (same) {
      const d1 = Number(same[1]);
      const d2 = Number(same[2]);
      const m = MONTHS[same[3].toLowerCase()];
      const y = same[4] ? Number(same[4]) : inferYear(m, referenceDay);
      if (y !== null) {
        const from = validIso(y, m, d1);
        const to = validIso(y, m, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }

    const enSame = text.match(EN_SAME_MONTH_RE);
    if (enSame) {
      const m = MONTHS[enSame[1].toLowerCase()];
      const d1 = Number(enSame[2]);
      const d2 = Number(enSame[3]);
      const y = enSame[4] ? Number(enSame[4]) : inferYear(m, referenceDay);
      if (y !== null) {
        const from = validIso(y, m, d1);
        const to = validIso(y, m, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }

    const prefixed = text.match(EVENT_PREFIXED_DATE_RE);
    if (prefixed) {
      const d = Number(prefixed[1]);
      const m = MONTHS[prefixed[2].toLowerCase()];
      const y = prefixed[3] ? Number(prefixed[3]) : inferYear(m, referenceDay);
      if (y !== null) {
        const iso = validIso(y, m, d);
        if (iso) return { from: iso, to: iso, basis: "tertulis" };
      }
    }

    const enPrefixed = text.match(EVENT_EN_PREFIXED_DATE_RE);
    if (enPrefixed) {
      const m = MONTHS[enPrefixed[1].toLowerCase()];
      const d = Number(enPrefixed[2]);
      const y = enPrefixed[3] ? Number(enPrefixed[3]) : inferYear(m, referenceDay);
      if (y !== null) {
        const iso = validIso(y, m, d);
        if (iso) return { from: iso, to: iso, basis: "tertulis" };
      }
    }

    const full = text.match(EVENT_FULL_DATE_RE);
    if (full) {
      const d = Number(full[1]);
      const m = MONTHS[full[2].toLowerCase()];
      const y = Number(full[3]);
      const iso = validIso(y, m, d);
      if (iso) return { from: iso, to: iso, basis: "tertulis" };
    }

    const weekend = text.match(EVENT_WEEKEND_DAYS_RE);
    if (weekend && ISO_DAY_RE.test(referenceDay)) {
      const d1 = Number(weekend[1]);
      const d2 = Number(weekend[2]);
      if (d1 >= 1 && d2 >= d1 && d2 - d1 <= 7) {
        let y = Number(referenceDay.slice(0, 4));
        let m = Number(referenceDay.slice(5, 7));
        const refDay = Number(referenceDay.slice(8, 10));
        if (d1 < refDay && refDay >= 20 && d1 <= 10) {
          m += 1;
          if (m > 12) {
            m = 1;
            y += 1;
          }
        }
        const from = validIso(y, m, d1);
        const to = validIso(y, m, d2);
        if (from && to && to >= from) return { from, to, basis: "tertulis" };
      }
    }
  }

  if (explicitEndsAt && ISO_DAY_RE.test(explicitEndsAt)) {
    if (!ISO_DAY_RE.test(referenceDay) || explicitEndsAt >= referenceDay) {
      return { from: explicitEndsAt, to: explicitEndsAt, basis: "tertulis" };
    }
  }

  return null;
}

const EVENT_META_LINE_RE =
  /^(?:[📅🗓️🗓⏰🕘🕒📍📞📲🌐🎟️]|(?:date|tanggal|tgl|time|waktu|location|lokasi|more\s+info|rsvp)\s*:|@\S+$|\d{1,2}[.:]\d{2}\s*[-–—])/iu;
const EVENT_PERFORMER_ONLY_RE = /^(?:(?:special\s+)?(?:guest\s+)?f?dj\s+[a-z0-9._\s]+|@f?dj[a-z0-9_]+)$/i;
const EVENT_HEADLINE_SIGNAL_RE =
  /(?:@f?dj[a-z0-9_]+|\b(?:f?dj[\s_]+[a-z0-9_]+|party|halloween|end\s+of\s+summer|live\s*music|donor\s+darah|give\s+blood|festival|konser|fiesta|gala\s+dinner|acoustic|beach\s+club\s+night)\b)/i;

function isOutletOnlyLine(clean: string): boolean {
  const stripped = clean
    .replace(OUTLET_WORDS_RE, " ")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim();
  return stripped.length < 3;
}

/** Memilih judul event yang ringkas dan informatif (menyebut DJ / nama acara, bukan sekadar nama outlet). */
export function pickEventTitle(block: string): string {
  const rawLines = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^#\S+(?:\s+#\S+)*$/.test(l));

  const contentLines: string[] = [];
  let standalonePerformer: string | null = null;

  for (const raw of rawLines) {
    if (EVENT_META_LINE_RE.test(raw)) continue;
    const clean = cleanCaptionLine(raw);
    if (!clean || isOutletOnlyLine(clean)) continue;
    if (EVENT_PERFORMER_ONLY_RE.test(clean) && clean.length <= 45) {
      standalonePerformer ??= clean;
      continue;
    }
    contentLines.push(clean);
  }

  // 1. Cari baris headline pendek yang langsung menyebut nama event / DJ (mis. "Rainy party with @dj_bebyjulia0", "END OF SUMMER: A-SIDE").
  const shortHeadline = contentLines.find((l) => l.length <= 72 && EVENT_HEADLINE_SIGNAL_RE.test(l));
  if (shortHeadline) {
    if (standalonePerformer && !shortHeadline.toLowerCase().includes(standalonePerformer.toLowerCase())) {
      return `${shortHeadline.replace(/[.!?]+$/, "")} (${standalonePerformer})`;
    }
    if (/give\s+blood/i.test(shortHeadline) && /donor\s+darah/i.test(block) && !/donor\s+darah/i.test(shortHeadline)) {
      return `${shortHeadline.replace(/[.!?]+$/, "")} (Donor Darah)`;
    }
    return shortHeadline;
  }

  // 2. Bila ada baris penampil DJ berdiri sendiri ("DJ AIKO") bersama judul pembuka ("FRIDAY NIGHT IS CALLING!").
  if (standalonePerformer) {
    const lead = contentLines[0];
    if (lead && lead.length <= 60) {
      return `${lead.replace(/[.!?]+$/, "")} (${standalonePerformer})`;
    }
    return standalonePerformer;
  }

  // 3. Bila nama DJ berada di dalam kalimat panjang (mis. "... penampilan spesial dari DJ MIRELLA yang siap ...").
  const djLine = contentLines.find((l) => /\bf?dj\s+[a-z0-9._]+/i.test(l));
  if (djLine) {
    const specialMatch = djLine.match(/\b((?:penampilan\s+spesial(?:\s+dari)?|special\s+guest|guest)\s+)(f?dj\s+\S+(?:\s+\S+){0,2})/i);
    if (specialMatch) {
      const prefix = specialMatch[1].replace(/\s+dari\s+/i, " ").replace(/\s+/g, " ").trim();
      const rawName = specialMatch[2]
        .split(/\s+/)
        .filter((w, idx) => idx < 2 || (!/^(?:yang|siap|akan|di|untuk|dan|pada|with|at|in|on|this|for)$/i.test(w) && /^[A-Z0-9@]/.test(w)))
        .join(" ");
      const titledPrefix = prefix.charAt(0).toUpperCase() + prefix.slice(1).toLowerCase();
      return `${titledPrefix} ${rawName}`.replace(/\s+/g, " ").trim();
    }
    const bareDj = djLine.match(/\b(f?dj\s+[A-Z0-9][A-Za-z0-9._]*(?:\s+[A-Z][A-Za-z0-9._]*){0,2})/);
    if (bareDj) return bareDj[1].trim();
    return djLine;
  }

  // 4. Kegiatan Donor Darah (mis. tanpa jeda baris setelah "Give Blood, Give Hope").
  if (/\bdonor\s+darah\b/i.test(block)) {
    return /give\s+blood/i.test(block) ? "Give Blood, Give Hope (Donor Darah)" : "Kegiatan Donor Darah";
  }

  return contentLines[0] ?? cleanCaptionLine(rawLines[0] ?? block);
}

const OFFER_SENTENCE_RE =
  /(?:disk?on|disc(?:ount)?\.?\s*(?:up\s+to\s+|hingga\s+|s\/?d\.?\s*)?\d|(?<!\d)\d{1,2}\s*%|buy\s+\d|beli\s+\d|\bgratis\b|\bfree\s+(?!entry|park|parkir|tiket|masuk|wifi|live)\w|\b(?:rp\.?|idr)\s*\d|\b\d{2,4}\s*k\b)/i;

const EXPLICIT_RESORT_BLOCK_RE = /\b(kamar|room|villa|suite|staycation|menginap|check[-\s]?in)\b/i;

const PICTOGRAPH_RE = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu;

function cleanCaptionLine(line: string): string {
  return line
    .replace(/^\s*\[[A-Z_]+\]\s*/, "")
    .replace(/\*\*/g, "")
    .replace(PICTOGRAPH_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Memilih kalimat penawaran paling informatif sebagai judul penanda di grafik (bukan salam pembuka generik). */
export function pickOfferTitle(block: string): string {
  const withoutTags = block
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^#\S+(\s+#\S+)*$/.test(l));
  const offerIdx = withoutTags.findIndex((l) => OFFER_SENTENCE_RE.test(l));
  if (offerIdx >= 0) {
    const offerLine = withoutTags[offerIdx];
    const sentences = offerLine
      .split(/(?<=[.!?])\s+/)
      .map(cleanCaptionLine)
      .filter(Boolean);
    const hit = sentences.find((s) => OFFER_SENTENCE_RE.test(s)) ?? cleanCaptionLine(offerLine);
    // Bila baris penawaran hanya menyebut bonus pelengkap atau butir harga telanjang ("• Rp165K / person"), sertakan baris topik utamanya.
    const isBulletOrSupplement = /^(?:lengkap\s+dengan|bonus|gratis|free|[•\-*])\b|^[•\-*]\s*/i.test(hit);
    if (offerIdx > 0 && isBulletOrSupplement) {
      const lead = cleanCaptionLine(withoutTags[0]);
      const cleanHit = hit.replace(/^[•\-*]\s*/, "").replace(/[.!?]+$/, "");
      if (lead && lead.toLowerCase() !== cleanHit.toLowerCase()) {
        return `${lead.replace(/[.!?]+$/, "")} (${cleanHit})`;
      }
    }
    return hit;
  }
  return cleanCaptionLine(withoutTags[0] ?? block);
}

/**
 * Memecah takarir multi-slide Instagram (dipisahkan blok tagar per slide) menjadi penawaran-penawaran mandiri.
 * Setiap blok hanya lolos bila benar-benar promo menurut classifyPromoOrEvent dan memuat penawaran nyata.
 */
export function extractPromoOffersFromCaption(
  caption: string,
  accountUsername: string,
  postedAt: string,
  fallbackOutlet?: OutletKey,
  extraImageText?: string | null,
): ParsedCaptionOffer[] {
  const trimmed = caption.trim();
  if (!trimmed) return [];

  const lines = trimmed.split(/\r?\n/);
  const blocks: string[] = [];
  let buf: string[] = [];
  let sawHashtagLine = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const isHashtagLine = /^#\S+(?:\s+#\S+)*$/.test(line);
    if (sawHashtagLine && line && !isHashtagLine) {
      const text = buf.join("\n").trim();
      if (text) blocks.push(text);
      buf = [rawLine];
      sawHashtagLine = false;
      continue;
    }
    buf.push(rawLine);
    if (isHashtagLine) sawHashtagLine = true;
  }
  const tail = buf.join("\n").trim();
  if (tail) blocks.push(tail);

  const wholeOutlet = fallbackOutlet ?? outletForInstagramAccount(accountUsername, trimmed);
  const imageSpan = extraImageText?.trim() ? parsePromoDateRange(extraImageText, postedAt) : null;
  const offers: ParsedCaptionOffer[] = [];

  for (const block of blocks) {
    const withoutTags = block.replace(/#\w+/g, " ");
    if (!OFFER_SENTENCE_RE.test(withoutTags)) continue;
    const blockTitle = pickOfferTitle(block);
    const classified = classifyPromoOrEvent({
      title: blockTitle,
      category: OWN_SOCIAL_POST_CATEGORY,
      description: block,
      source: "Instagram",
    });
    if (classified !== "promo") continue;

    const parsedSpan = parsePromoDateRange(block, postedAt) ?? imageSpan;
    const blockOutlet = outletForInstagramAccount(accountUsername, block);
    // Bila blok slide kedua tidak menyebut outlet maupun kamar/vila, warisi outlet takarir utama.
    const outlet =
      blockOutlet === "resort" && wholeOutlet !== "resort" && !EXPLICIT_RESORT_BLOCK_RE.test(withoutTags)
        ? wholeOutlet
        : blockOutlet;

    offers.push({
      outlet,
      title: blockTitle,
      body: block,
      start: parsedSpan ? parsedSpan.from : postedAt,
      end: parsedSpan ? parsedSpan.to : null,
    });
  }

  return offers;
}

const RECONCILE_STOP = new Set(
  "promo diskon discount disc for untuk dan the all item items free gratis menu new baru special spesial valid members member sanghyang resort ikan ayam nasi tea ice get buy beli varian with at dragon beach club sunset grill bistro spa hot spring party event night malam friday saturday sunday jumat sabtu minggu".split(
    " ",
  ),
);

function significantTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
      .split(" ")
      .filter((w) => w.length >= 3 && !RECONCILE_STOP.has(w)),
  );
}

function spansOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

function effectiveSpanOf(row: OwnPromoRow): { from: string; to: string } {
  if (row.origin === "situs") {
    const to = row.end ?? row.lastSeen;
    return { from: row.firstSeen, to: to < row.firstSeen ? row.firstSeen : to };
  }
  if (row.end && row.end >= row.start) return { from: row.start, to: row.end };
  const d = new Date(`${row.start}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 6);
  return { from: row.start, to: d.toISOString().slice(0, 10) };
}

function isSameEventEntry(a: OwnPromoRow, b: OwnPromoRow): boolean {
  if (a.outlet !== b.outlet) return false;
  const aSpan = effectiveSpanOf(a);
  const bSpan = effectiveSpanOf(b);
  if (!spansOverlap(aSpan.from, aSpan.to, bSpan.from, bSpan.to)) return false;

  const aNorm = a.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const bNorm = b.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (aNorm === bNorm) return true;

  const aTokens = significantTokens(`${a.title} ${a.body ?? ""}`);
  const bTokens = significantTokens(`${b.title} ${b.body ?? ""}`);
  if (aTokens.size > 0 && bTokens.size > 0) {
    const shared = [...aTokens].filter((w) => bTokens.has(w)).length;
    if (shared >= 1 && shared / Math.min(aTokens.size, bTokens.size) >= 0.35) return true;
  }

  // Event satu hari yang jatuh pada tanggal dan outlet identik serta sama-sama berjudul bertema "party" / "dj".
  const sameSingleDay = aSpan.from === aSpan.to && bSpan.from === bSpan.to && aSpan.from === bSpan.from;
  if (sameSingleDay) {
    const titleWordsA = significantTokens(a.title);
    const titleWordsB = significantTokens(b.title);
    if ([...titleWordsA].some((w) => titleWordsB.has(w))) return true;
  }

  return false;
}

function eventTitleScore(row: OwnPromoRow): number {
  let score = 0;
  if (/(?:@f?dj[a-z0-9_]+|\bf?dj[\s_]+[a-z0-9_]+)/i.test(row.title)) score += 100;
  if (!/\bat\s+(?:dragon\s+beach\s+club|sunset\s+grill|sanghyang)/i.test(row.title)) score += 20;
  if (row.url) score += 5;
  score += Math.min(row.title.length, 60) / 10;
  return score;
}

function mergeEventGroup(group: OwnPromoRow[]): OwnPromoRow {
  const sortedByTitle = [...group].sort((a, b) => eventTitleScore(b) - eventTitleScore(a) || a.id.localeCompare(b.id));
  const bestTitle = sortedByTitle[0];
  const metaRow = group.find((r) => /meta/i.test(r.source) && r.url) ?? group.find((r) => r.url) ?? bestTitle;
  const longestBody = [...group].sort((a, b) => (b.body?.length ?? 0) - (a.body?.length ?? 0))[0];
  const anyActive = group.some((r) => r.status !== "expired");
  const start = group.reduce((min, r) => (r.start < min ? r.start : min), group[0].start);
  const end = group.reduce((max, r) => {
    const e = r.end ?? r.start;
    return e > max ? e : max;
  }, group[0].end ?? group[0].start);
  const firstSeen = group.reduce((min, r) => (r.firstSeen < min ? r.firstSeen : min), group[0].firstSeen);
  const lastSeen = group.reduce((max, r) => (r.lastSeen > max ? r.lastSeen : max), group[0].lastSeen);

  return {
    ...bestTitle,
    id: bestTitle.id,
    entryKind: "event",
    title: bestTitle.title,
    body: longestBody.body ?? bestTitle.body,
    source: metaRow.source,
    url: metaRow.url ?? bestTitle.url,
    status: anyActive ? "active" : bestTitle.status,
    start,
    end,
    firstSeen,
    lastSeen,
  };
}

/**
 * Menyaring entri Audit Promo Outlet hanya ke kanal hidup ("postingan" dan "situs") serta mendeduplikasi
 * beberapa postingan teaser untuk event yang sama pada outlet dan tanggal event yang sama menjadi satu jalur.
 */
export function reconcileOwnPromos(rows: readonly OwnPromoRow[]): OwnPromoRow[] {
  const live = rows.filter((r) => r.origin === "postingan" || r.origin === "situs");
  const promos: OwnPromoRow[] = [];
  const eventGroups: OwnPromoRow[][] = [];

  for (const row of live) {
    if (row.entryKind === "event") {
      const existing = eventGroups.find((g) => g.some((member) => isSameEventEntry(member, row)));
      if (existing) existing.push(row);
      else eventGroups.push([row]);
    } else {
      promos.push(row);
    }
  }

  return [...promos, ...eventGroups.map(mergeEventGroup)];
}

/**
 * Menentukan apakah baris postingan Instagram tersimpan di DB perlu digugurkan terhadap snapshot Meta live:
 * - Digugurkan bila shortcode-nya sudah hadir di feed Meta live (hindari duplikat).
 * - Digugurkan bila berasal dari akun Meta terhubung dalam rentang riwayat feed Meta (artinya postingan sudah dihapus/diganti),
 *   KECUALI postingan kolaborasi mitra yang diunggah oleh akun non-Meta (mis. @temansekarya, @tipshit.id) karena
 *   endpoint /media Meta akun Sanghyang tidak mengembalikan postingan kolaborasi milik akun mitra.
 */
export function shouldPruneStoredInstagramPost(input: {
  shortcode: string | null;
  account: string | null;
  urlAuthor: string | null;
  postedDay: string;
  metaLiveShortcodes: ReadonlySet<string>;
  readableMetaAccounts: ReadonlySet<string>;
  metaOldestDayByAccount: ReadonlyMap<string, string>;
}): boolean {
  const { shortcode, account, urlAuthor, postedDay, metaLiveShortcodes, readableMetaAccounts, metaOldestDayByAccount } = input;
  if (shortcode && metaLiveShortcodes.has(shortcode)) return true;
  const isExternalCollab = Boolean(urlAuthor && !readableMetaAccounts.has(urlAuthor));
  if (account && readableMetaAccounts.has(account) && !isExternalCollab) {
    const oldestLive = metaOldestDayByAccount.get(account);
    if (oldestLive && postedDay >= oldestLive) return true;
  }
  return false;
}

// ============================================================================
// Pencocokan Promo ke Menu Kasir VHP (Zero Fallback)
// ============================================================================

/** Frasa BOGO ("Buy 1 Get 1 Free", "Beli 1 Gratis 1") dihapus dulu agar nama menu sesudahnya tidak terhapus GIVEAWAY_RE. */
const BOGO_PREFIX_RE = /\b(?:buy\s+\d+\s+get\s+\d+(?:\s+free)?|beli\s+\d+\s+gratis\s+\d+)\b/gi;

const GIVEAWAY_RE =
  /(?:\+\s*)?(?:\b(?:gratis|free|bonus|get)\b)(?!\s+(?:untuk|for|setiap|tiap|di)\b)\s+[^,.!?\n]*?(?=\s+(?:untuk|for|setiap|tiap|di)\b|[,.!?\n]|$)/gi;

const OUTLET_WORDS_RE =
  /@\w+|sunset\s?grill(?:\s?seafood)?|dragon\s?beach\s?club|d['’`]?\s?bistro|d['’`]?\s?bar(?:\s*&\s*karaoke)?|d['’`]?\s?spa(?:\s+hotspring)?|sanghyang\s+indah\s+spa\s+resort/gi;

const WORD_SYNONYMS: Record<string, string> = {
  crab: "kepiting",
  crabs: "kepiting",
  cocktails: "cocktail",
  mocktails: "mocktail",
  lobsters: "lobster",
  sop: "soup",
  sup: "soup",
  smirnof: "smirnoff",
  martel: "martell",
  heradura: "herradura",
};

const MENU_STOP = new Set(
  "ayam ikan nasi mie goreng bakar panggang rebus kuah saus asam manis pedas panas dingin besar kecil spesial special hari semua varian menu promo november desember oktober januari februari maret april mei juni juli agustus september sunset grill seafood sanghyang indah resort hotspring hair spa single couple bottle botol dengan untuk yang dari saja gratis free bonus item all alami segar enak paket package pkg max beach club dragon tequila vodka regal plata kerang ice with and fresh hangat rasa original royal classic premium party night malam member members disc disct diskon discount off buy beli get happy hour valid periode khusus please drink responsibly nikmati pesan dapat cita khas banten mood good food satu dua kali nikmat pilihan terbaik rayakan soft sate bebek female guest one drink room family massage treatment treatments pijat relaksasi pengalaman tubuh aromaterapi terapi villa kamar suite staycation hotel".split(
    " ",
  ),
);

const COOKING_MODIFIERS = new Set(["goreng", "bakar", "panggang", "rebus", "kuah", "soft", "spesial", "special"]);

const DESSERT_ITEM_RE = /\b(cake|lava|ice\s*cream|pudding|brownie|gelato|tiramisu|waffle|pancake|pisang\s+goreng|dessert)\b/i;

const NON_REVENUE_CAT_RE = /\b(disc|discount|compliment|entertaint|coupon|other\s+income)\b/i;
const NON_REVENUE_DESC_RE =
  /^\s*(?:disc(?:ount)?\b|<8924>|voucher\b|kunci\b|spot\s+darah|sheet\s+terkena|noda\b|spatula\b|gas\s+(?:lpg|elpiji)|local\s+call|no\s+show)/i;

export function isRevenueCatalogItem(item: OutletCatalogMenu): boolean {
  return !NON_REVENUE_CAT_RE.test(item.category) && !NON_REVENUE_DESC_RE.test(item.description);
}

/** Normalisasi aksara: "Herradura" = "HERADURA", "Grey Goose" = "GREYGOOSE", "Martell" = "MARTEL". */
const squeeze = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]/g, "")
    .replace(/([a-z])\1+/g, "$1");

function splitConcatenatedConjunctions(s: string): string {
  // Menangani salah ketik takarir nyata seperti "danMacallan" -> "dan Macallan".
  return s.replace(/(^|\s)(dan|untuk|di)([A-Z])/g, "$1$2 $3");
}

function tokenizeWords(s: string): string[] {
  return (splitConcatenatedConjunctions(s).normalize("NFKD").match(/[A-Za-z0-9]+/g) ?? []).map((w) => {
    const low = w.toLowerCase();
    return WORD_SYNONYMS[low] ?? low;
  });
}

function cleanVhpDescription(desc: string): string {
  return desc
    .replace(/^\(0[.,]1\s*ons\)\s*/i, "")
    .replace(/^\(ons\)\s*/i, "")
    .replace(/\(\d+\s*m\)/gi, " ")
    .replace(/^<\d+>/, "")
    .trim();
}

/**
 * Mencocokkan satu token promo terhadap token menu VHP, sadar pemotongan 28 karakter VHP
 * (mis. "morgan" cocok dengan "morga" di ujung "DBC WD PROMO 2 CAPTAIN MORGA").
 */
function tokenMatchesVhp(promoToken: string, itemTokens: string[], rawDescLength: number): boolean {
  const p = squeeze(promoToken);
  if (p.length < 2) return false;
  for (let i = 0; i < itemTokens.length; i++) {
    const t = squeeze(itemTokens[i]);
    if (t === p) return true;
    const isTruncatedEnd = i === itemTokens.length - 1 && rawDescLength >= 27;
    if (isTruncatedEnd && t.length >= 4 && p.startsWith(t)) return true;
    if (p.length >= 6 && t.length >= 6 && (t.startsWith(p) || p.startsWith(t))) return true;
  }
  return false;
}

/**
 * Mencocokkan teks promo ke daftar menu kasir VHP outlet terkait (dari katalog 12 bulan terakhir).
 * Mengembalikan:
 * - scope "menu": cocok dengan artikel menu/merek spesifik di kasir VHP;
 * - scope "kategori": promo eksplisit tingkat kategori/seluruh layanan (mis. Promo food 10%, All treatment, Promo Room);
 * - scope "tidak-cocok": tidak ada artikel atau kategori cocok di kasir VHP (Zero Fallback).
 */
export function matchPromoMenus(
  promo: { outlet: OutletKey; title: string; body?: string },
  catalog: readonly OutletCatalogMenu[],
): PromoMenuMatch {
  const unitLabel: "porsi" | "malam" = promo.outlet === "resort" ? "malam" : "porsi";
  const revenueCatalog = catalog.filter(isRevenueCatalogItem);
  if (revenueCatalog.length === 0) {
    return { scope: "tidak-cocok", scopeLabel: null, matchedDescriptions: [], unitLabel };
  }

  // Ambil hanya teks penawaran tanpa tagar, URL, frasa BOGO/bonus, dan nama outlet.
  const combinedRaw = `${promo.title}\n${promo.body ?? ""}`
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/#\w+/g, " ")
    .replace(BOGO_PREFIX_RE, " ")
    .replace(GIVEAWAY_RE, " ")
    .replace(OUTLET_WORDS_RE, " ");
  const promoText = splitConcatenatedConjunctions(combinedRaw);
  const promoLower = promoText.toLowerCase();

  // Katalog yang sudah ditokenisasi sekali.
  const items = revenueCatalog.map((item) => {
    const clean = cleanVhpDescription(item.description);
    const tokens = tokenizeWords(clean);
    return {
      raw: item.description,
      category: item.category,
      clean,
      lower: clean.toLowerCase(),
      tokens,
      sq: squeeze(clean),
    };
  });

  // 0. Khusus Kamar & Resort (Front Office): cocokkan promo kamar langsung ke Lodging (Room Revenue) sebelum kata bebas,
  // supaya kata seperti "villa" tidak salah menarik artikel denda/lain-lain Front Office.
  if (promo.outlet === "resort") {
    if (/\b(?:room\s+promo|promo\s+room|kamar|staycation|king\s+size\s+bed|stay\s*&\s*dine|menginap)\b/i.test(promoLower)) {
      const lodgingItems = items.filter((i) => /lodging|room\s+revenue/i.test(i.clean) || /lodging/i.test(i.category));
      if (lodgingItems.length > 0) {
        return {
          scope: "kategori",
          scopeLabel: "Kamar (Lodging)",
          matchedDescriptions: lodgingItems.map((i) => i.raw).sort((a, b) => a.localeCompare(b, "id")),
          unitLabel: "malam",
        };
      }
    }
    return { scope: "tidak-cocok", scopeLabel: null, matchedDescriptions: [], unitLabel: "malam" };
  }

  const promoTokens = tokenizeWords(promoText);
  const promoSqueezed = squeeze(promoText);

  // 1. Cek apakah outlet memiliki VSOP eksklusif milik Martell (dinamis dari katalog, bukan asumsi statis).
  const vsopItems = items.filter((i) => /\bvsop\b/i.test(i.clean));
  const martellOwnsVsop =
    vsopItems.length > 0 &&
    vsopItems.some((i) => /martel/i.test(i.clean)) &&
    !vsopItems.some((i) => /(hennes|remy|courvois)/i.test(i.clean));

  const matched = new Set<string>();

  // 1a. Pencocokan merek minuman yang memiliki singkatan paket di VHP (Chivas Regal 12/18 -> CR 12 / CR18 / CR PACKAGE).
  const chivas12Explicit = /\bchivas(?:\s+regal)?\s*12\b/i.test(promoLower);
  const chivas18Explicit = /\bchivas(?:\s+regal)?\s*18\b/i.test(promoLower);
  const chivasGeneral = /\bchivas(?:\s+regal)?\b/i.test(promoLower) && !chivas12Explicit && !chivas18Explicit;

  if (chivas12Explicit) {
    for (const i of items) {
      if (/\bchivas\b.*\b12\b|\bcr\s*12\b/i.test(i.clean)) matched.add(i.raw);
    }
  }
  if (chivas18Explicit) {
    for (const i of items) {
      if (/\bchivas\b.*\b18\b|\bcr\s*18\b|\bcr18\b/i.test(i.clean)) matched.add(i.raw);
    }
  }
  if (chivasGeneral) {
    for (const i of items) {
      if (/\bchivas\b|\bcr\s*(?:12|18|package)\b|\bcr18\b/i.test(i.clean)) matched.add(i.raw);
    }
  }
  if (/\bmartel+l?\b/i.test(promoLower)) {
    for (const i of items) {
      if (/martel/i.test(i.clean) || (martellOwnsVsop && /\bvsop\b/i.test(i.clean))) matched.add(i.raw);
    }
  }

  // 1b. Pencocokan kategori dessert bila disebut eksplisit ("semua varian dessert").
  if (/\bdesserts?\b/i.test(promoLower)) {
    for (const i of items) {
      if ((/^food\b/i.test(i.category) || !i.category) && DESSERT_ITEM_RE.test(i.clean)) matched.add(i.raw);
    }
  }

  // 1c. Pencocokan frasa multi-kata dan kata khas dari katalog menu VHP terhadap teks promo.
  const promoTokenSet = new Set(promoTokens);
  const distinctPromoWords = [...new Set(promoTokens)].filter(
    (w) => w.length >= 5 && !MENU_STOP.has(w) && !/^\d+$/.test(w) && w !== "chivas" && w !== "martell",
  );

  for (const item of items) {
    // Buang kata pengolah (goreng/bakar/kuah) dari kata inti menu agar "Bebek Cabe Ijo" <-> "BEBEK GORENG CABE IJO" cocok dua arah.
    const itemRawContent = item.tokens.filter(
      (t) => t.length >= 3 && !["dbc", "wd", "tp", "pkg", "package", "max", "bottle", "yo", "ons"].includes(t),
    );
    const itemContentTokens = itemRawContent.filter((t) => !COOKING_MODIFIERS.has(t));
    const effectiveTokens = itemContentTokens.length >= 2 ? itemContentTokens : itemRawContent;

    if (effectiveTokens.length >= 2) {
      const matchedTokens = effectiveTokens.filter((it) => {
        if (promoTokenSet.has(it)) return true;
        return promoTokens.some((pt) => tokenMatchesVhp(pt, [it], item.raw.length));
      });
      const nonStopMatched = matchedTokens.filter((t) => !MENU_STOP.has(t));
      // Cocok bila seluruh kata inti menu ada di teks promo (setidaknya 1 kata khas, atau frasa berurutan persis seperti "sanghyang massage").
      const exactConsecutivePhrase =
        effectiveTokens.length === 2 && promoLower.includes(`${effectiveTokens[0]} ${effectiveTokens[1]}`);
      if (matchedTokens.length === effectiveTokens.length && (nonStopMatched.length >= 1 || exactConsecutivePhrase)) {
        matched.add(item.raw);
        continue;
      }
      // Untuk merek 2 kata yang di VHP ditulis menyambung menjadi satu token ("Grey Goose" -> "GREYGOOSE") atau terpotong 28 karakter ("Captain Morgan" -> "CAPTAIN MORGA").
      for (let k = 0; k + 1 < promoTokens.length; k++) {
        const w1 = promoTokens[k];
        const w2 = promoTokens[k + 1];
        if (MENU_STOP.has(w1) && MENU_STOP.has(w2)) continue;
        const pairSq = squeeze(w1 + w2);
        const gluedHit =
          pairSq.length >= 7 && item.tokens.some((t) => squeeze(t) === pairSq || (item.raw.length >= 27 && squeeze(t) === pairSq.slice(0, -1)));
        const twoTokenHit =
          w1.length >= 4 &&
          w2.length >= 4 &&
          !MENU_STOP.has(w1) &&
          !MENU_STOP.has(w2) &&
          tokenMatchesVhp(w1, item.tokens, item.raw.length) &&
          tokenMatchesVhp(w2, item.tokens, item.raw.length);
        if (gluedHit || twoTokenHit) {
          matched.add(item.raw);
          break;
        }
      }
      if (matched.has(item.raw)) continue;
    }

    // Cek kata khas tunggal (mis. "lobster", "kepiting", "pindang", "buntut", "maranggi", "smirnoff", "herradura", "shooter", "aquamedic", "pizza", "gabrugan", "cocktail").
    for (const pw of distinctPromoWords) {
      if (tokenMatchesVhp(pw, item.tokens, item.raw.length) || (squeeze(pw).length >= 7 && item.sq.includes(squeeze(pw)))) {
        matched.add(item.raw);
        break;
      }
    }
  }

  // Juga tangkap merek tanpa spasi (mis. "Grey Goose" <-> "GREYGOOSE" saat item berupa kata tunggal panjang).
  for (const item of items) {
    if (matched.has(item.raw)) continue;
    for (const token of item.tokens) {
      const sq = squeeze(token);
      if (sq.length >= 8 && !MENU_STOP.has(token) && promoSqueezed.includes(sq)) {
        matched.add(item.raw);
        break;
      }
    }
  }

  if (matched.size > 0) {
    return {
      scope: "menu",
      scopeLabel: null,
      matchedDescriptions: [...matched].sort((a, b) => a.localeCompare(b, "id")),
      unitLabel,
    };
  }

  // 2. Scope kategori eksplisit (hanya bila teks promo secara tegas menunjuk satu kategori / seluruh layanan).
  if (/\b(?:promo\s+food|all\s+food|diskon\s+makanan|food\s+\d{1,2}\s*%)\b/i.test(promoLower)) {
    const foodItems = items.filter((i) => /^food\b/i.test(i.category));
    if (foodItems.length > 0) {
      return {
        scope: "kategori",
        scopeLabel: `Kategori makanan (${foodItems[0].category})`,
        matchedDescriptions: foodItems.map((i) => i.raw).sort((a, b) => a.localeCompare(b, "id")),
        unitLabel,
      };
    }
  }

  if (/\b(?:promo\s+beverage|all\s+(?:beverage|drink|drinks)|diskon\s+minuman)\b/i.test(promoLower)) {
    const bevItems = items.filter((i) => /^beverage\b/i.test(i.category));
    if (bevItems.length > 0) {
      return {
        scope: "kategori",
        scopeLabel: "Kategori minuman",
        matchedDescriptions: bevItems.map((i) => i.raw).sort((a, b) => a.localeCompare(b, "id")),
        unitLabel,
      };
    }
  }

  if (
    promo.outlet === "dspa" &&
    /\b(?:all\s+treatments?|semua\s+treatment|spa\s+experience|massages?,?\s+body\s+treatments|hotspring\s+spa)\b/i.test(promoLower)
  ) {
    const spaItems = items.filter(
      (i) =>
        /treatment|aquamedic|hot\s*spring/i.test(i.category) ||
        (!i.category && /\b(massage|aquamedic|scrub|bathing|hair\s+spa|reflex|scraping|kerokan|facial|bath|sauna)\b/i.test(i.clean)),
    );
    if (spaItems.length > 0) {
      return {
        scope: "kategori",
        scopeLabel: "Semua layanan d'Spa",
        matchedDescriptions: spaItems.map((i) => i.raw).sort((a, b) => a.localeCompare(b, "id")),
        unitLabel,
      };
    }
  }

  return { scope: "tidak-cocok", scopeLabel: null, matchedDescriptions: [], unitLabel };
}
