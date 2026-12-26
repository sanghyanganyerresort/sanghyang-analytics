/**
 * Kalender Libur Nasional, Cuti Bersama, Momen Marketing/Komersial, dan Musim Wisata Indonesia (2026-2036, komersial 2025-2040).
 * Modul murni deterministik:
 * - 2026: SKB 3 Menteri resmi.
 * - 2027: selaras dengan `src/lib/forecast/calendar-features.ts`.
 * - 2028-2036: hari libur tetap Masehi & algoritma Gregorian Easter (Jumat Agung, Paskah, Kenaikan) bersifat pasti,
 *   sedangkan hari raya lunar/Hijriah/Saka (Imlek, Nyepi, Waisak, Idul Fitri, Idul Adha, 1 Muharram, Maulid Nabi, Isra Mikraj)
 *   serta proyeksi Cuti Bersama ditandai jujur dengan `isProjection: true`.
 */
import { addIsoDays, dayOfWeekUtc } from "@/lib/forecast/calendar-features";

export type IndonesiaCalendarCategory = "national" | "cuti" | "commercial" | "seasonal";

export interface IndonesiaCalendarEvent {
  id: string;
  /** Tanggal mulai (YYYY-MM-DD WIB). */
  date: string;
  /** Tanggal selesai inklusif (sama dengan date untuk momen 1 hari). */
  endDate: string;
  name: string;
  shortLabel: string;
  category: IndonesiaCalendarCategory;
  /** Saran singkat perencanaan marketing resort/F&B untuk membantu PM & tim outlet. */
  marketingHint: string;
  /** True bila tanggal proyeksi Hijriah/Saka/Imlek/Cuti Bersama 2028-2036 menunggu ketetapan SKB resmi pemerintah. */
  isProjection?: boolean;
}

export interface CalendarDayMarkers {
  iso: string;
  isWeekend: boolean;
  isLongWeekend: boolean;
  events: IndonesiaCalendarEvent[];
  primaryEvent: IndonesiaCalendarEvent | null;
}

interface RawDatedEvent {
  date: string;
  endDate?: string;
  name: string;
  shortLabel: string;
  category: "national" | "cuti";
  marketingHint: string;
  isProjection?: boolean;
}

/**
 * Algoritma Meeus/Jones/Butcher untuk menghitung tanggal Minggu Paskah Gregorian secara eksak untuk tahun mana pun.
 */
function computeGregorianEasterIso(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Membangun hari libur nasional tetap Masehi & hari raya Kristen berbasis Gregorian Easter untuk satu tahun (2028-2036).
 */
function buildFixedAndEasterHolidays(year: number): RawDatedEvent[] {
  const easter = computeGregorianEasterIso(year);
  const goodFriday = addIsoDays(easter, -2);
  const ascension = addIsoDays(easter, 39);
  const hutKe = year - 1945;

  return [
    {
      date: `${year}-01-01`,
      name: `Tahun Baru ${year} Masehi`,
      shortLabel: "Tahun Baru",
      category: "national",
      marketingHint: `Paket libur awal tahun ${year} & brunch Tahun Baru.`,
    },
    {
      date: goodFriday,
      name: "Wafat Yesus Kristus (Jumat Agung)",
      shortLabel: "Jumat Agung",
      category: "national",
      marketingHint: `Long weekend Paskah ${year} (3 hari); paket staycation keluarga & aktivitas anak.`,
    },
    {
      date: easter,
      name: "Hari Kebangkitan Yesus Kristus (Paskah)",
      shortLabel: "Paskah",
      category: "national",
      marketingHint: "Aktivitas anak di pantai, egg hunt & Sunday brunch keluarga.",
    },
    {
      date: `${year}-05-01`,
      name: "Hari Buruh Internasional",
      shortLabel: "Hari Buruh",
      category: "national",
      marketingHint: "Libur awal Mei; paket BBQ Sunset Grill & day-use pantai.",
    },
    {
      date: ascension,
      name: "Kenaikan Yesus Kristus",
      shortLabel: "Kenaikan Isa",
      category: "national",
      marketingHint: "Hari libur Kamis dengan potensi hari kejepit Jumat; tawarkan paket 3H2M.",
    },
    {
      date: `${year}-06-01`,
      name: "Hari Lahir Pancasila",
      shortLabel: "Pancasila",
      category: "national",
      marketingHint: "Promo awal Juni menjelang libur sekolah tengah tahun.",
    },
    {
      date: `${year}-08-17`,
      name: `Hari Kemerdekaan RI ke-${hutKe}`,
      shortLabel: "HUT RI 17 Agu",
      category: "national",
      marketingHint: `Kampanye Kemerdekaan RI ke-${hutKe}, promo angka 17/${hutKe} & lomba resort.`,
    },
    {
      date: `${year}-12-25`,
      name: "Hari Raya Natal",
      shortLabel: "Natal",
      category: "national",
      marketingHint: "Christmas dining, paket keluarga Natal & puncak musim Nataru.",
    },
  ];
}

/**
 * Libur Nasional & Cuti Bersama Indonesia 2026 (SKB 3 Menteri resmi), 2027 (selaras calendar-features.ts),
 * serta 2028-2036 (hari tetap + Gregorian Easter pasti, ditambah proyeksi astronomi lunar/Hijriah/Saka & cuti bersama).
 */
const NATIONAL_AND_CUTI_EVENTS: readonly RawDatedEvent[] = [
  // === 2026 (SKB 3 Menteri Resmi) ===
  { date: "2026-01-01", name: "Tahun Baru 2026 Masehi", shortLabel: "Tahun Baru", category: "national", marketingHint: "Paket libur awal tahun & brunch Tahun Baru." },
  { date: "2026-01-16", name: "Isra Mikraj Nabi Muhammad SAW", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Long weekend pertengahan Januari (Jumat-Minggu)." },
  { date: "2026-02-16", name: "Cuti Bersama Tahun Baru Imlek", shortLabel: "Cuti Imlek", category: "cuti", marketingHint: "Long weekend Imlek 4 hari; dorong paket staycation keluarga." },
  { date: "2026-02-17", name: "Tahun Baru Imlek 2577 Kongzili", shortLabel: "Imlek", category: "national", marketingHint: "Dinner tematik Imlek, family set menu & promo kamar." },
  { date: "2026-03-18", name: "Cuti Bersama Hari Suci Nyepi", shortLabel: "Cuti Nyepi", category: "cuti", marketingHint: "Awal rangkaian libur panjang Nyepi-Lebaran." },
  { date: "2026-03-19", name: "Hari Suci Nyepi Tahun Baru Saka 1948", shortLabel: "Nyepi", category: "national", marketingHint: "Paket ketenangan pantai & wellness D'Spa." },
  { date: "2026-03-20", name: "Cuti Bersama Idul Fitri 1447 H", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Periode puncak mudik & check-in keluarga Lebaran." },
  { date: "2026-03-21", name: "Hari Raya Idul Fitri 1447 H (Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak okupansi Lebaran, paket halalbihalal & buffet keluarga." },
  { date: "2026-03-22", name: "Hari Raya Idul Fitri 1447 H (Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Libur keluarga Lebaran, Sunset Grill seafood & hiburan pantai." },
  { date: "2026-03-23", name: "Cuti Bersama Idul Fitri 1447 H", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Perpanjangan libur Lebaran, tawarkan promo stay 2+ malam." },
  { date: "2026-03-24", name: "Cuti Bersama Idul Fitri 1447 H", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Akhir rangkaian cuti Lebaran; paket day-use & kuliner." },
  { date: "2026-04-03", name: "Wafat Yesus Kristus (Jumat Agung)", shortLabel: "Jumat Agung", category: "national", marketingHint: "Long weekend Paskah 3 hari; paket keluarga & anak." },
  { date: "2026-04-05", name: "Hari Kebangkitan Yesus Kristus (Paskah)", shortLabel: "Paskah", category: "national", marketingHint: "Aktivitas anak di pantai & Sunday brunch." },
  { date: "2026-05-01", name: "Hari Buruh Internasional", shortLabel: "Hari Buruh", category: "national", marketingHint: "Long weekend awal Mei (Jumat-Minggu)." },
  { date: "2026-05-14", name: "Kenaikan Yesus Kristus", shortLabel: "Kenaikan Isa", category: "national", marketingHint: "Libur panjang 4 hari pertengahan Mei." },
  { date: "2026-05-15", name: "Cuti Bersama Kenaikan Yesus Kristus", shortLabel: "Cuti Kenaikan", category: "cuti", marketingHint: "Puncak hunian akhir pekan panjang Mei." },
  { date: "2026-05-27", name: "Hari Raya Idul Adha 1447 H", shortLabel: "Idul Adha", category: "national", marketingHint: "Paket liburan keluarga & BBQ tepi pantai." },
  { date: "2026-05-28", name: "Cuti Bersama Idul Adha 1447 H", shortLabel: "Cuti Idul Adha", category: "cuti", marketingHint: "Jembatan long weekend menuju Waisak & Pancasila." },
  { date: "2026-05-31", name: "Hari Raya Waisak 2570 BE", shortLabel: "Waisak", category: "national", marketingHint: "Long weekend akhir Mei hingga 1 Juni." },
  { date: "2026-06-01", name: "Hari Lahir Pancasila", shortLabel: "Pancasila", category: "national", marketingHint: "Hari libur Senin (long weekend); promo perpanjangan inap." },
  { date: "2026-06-16", name: "Tahun Baru Islam 1448 H (1 Muharram)", shortLabel: "Tahun Baru Islam", category: "national", marketingHint: "Bertepatan awal libur sekolah tengah tahun." },
  { date: "2026-08-17", name: "Hari Kemerdekaan RI ke-81", shortLabel: "HUT RI 17 Agu", category: "national", marketingHint: "Long weekend Kemerdekaan (Sabtu-Senin); promo angka 17/81 & lomba resort." },
  { date: "2026-08-25", name: "Maulid Nabi Muhammad SAW", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Promo midweek & paket outing korporat Agustus." },
  { date: "2026-12-24", name: "Cuti Bersama Hari Raya Natal", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Christmas Eve dinner & puncak musim Nataru." },
  { date: "2026-12-25", name: "Hari Raya Natal", shortLabel: "Natal", category: "national", marketingHint: "Long weekend Natal 4 hari; paket Natal & family dining." },

  // === 2027 (selaras calendar-features.ts) ===
  { date: "2027-01-01", name: "Tahun Baru 2027 Masehi", shortLabel: "Tahun Baru", category: "national", marketingHint: "Long weekend Tahun Baru (Jumat-Minggu)." },
  { date: "2027-01-05", name: "Isra Mikraj Nabi Muhammad SAW", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Promo menginap awal tahun & corporate kick-off." },
  { date: "2027-02-06", name: "Tahun Baru Imlek 2578 Kongzili", shortLabel: "Imlek", category: "national", marketingHint: "Dinner Imlek & promo akhir pekan menjelang Ramadhan." },
  { date: "2027-03-08", name: "Cuti Bersama Hari Suci Nyepi", shortLabel: "Cuti Nyepi", category: "cuti", marketingHint: "Awal rangkaian libur panjang Nyepi-Lebaran 2027." },
  { date: "2027-03-09", name: "Hari Suci Nyepi Tahun Baru Saka 1949", shortLabel: "Nyepi", category: "national", marketingHint: "Libur gabungan Nyepi & Idul Fitri." },
  { date: "2027-03-10", name: "Hari Raya Idul Fitri 1448 H (Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak musim Lebaran 2027; siapkan early bird 45 hari sebelumnya." },
  { date: "2027-03-11", name: "Hari Raya Idul Fitri 1448 H (Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Puncak paket keluarga, kuliner Sunset Grill & hiburan DBC." },
  { date: "2027-03-12", name: "Cuti Bersama Idul Fitri 1448 H", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Akhir pekan panjang Lebaran hingga Minggu 14 Mar." },
  { date: "2027-03-26", name: "Wafat Yesus Kristus (Jumat Agung)", shortLabel: "Jumat Agung", category: "national", marketingHint: "Long weekend Paskah akhir Maret." },
  { date: "2027-03-28", name: "Hari Kebangkitan Yesus Kristus (Paskah)", shortLabel: "Paskah", category: "national", marketingHint: "Promo family staycation & aktivitas anak." },
  { date: "2027-05-01", name: "Hari Buruh Internasional", shortLabel: "Hari Buruh", category: "national", marketingHint: "Akhir pekan Hari Buruh; paket BBQ & day-use." },
  { date: "2027-05-06", name: "Kenaikan Yesus Kristus", shortLabel: "Kenaikan Isa", category: "national", marketingHint: "Potensi hari kejepit Jumat 7 Mei; tawarkan paket 3 hari 2 malam." },
  { date: "2027-05-17", name: "Hari Raya Idul Adha 1448 H", shortLabel: "Idul Adha", category: "national", marketingHint: "Long weekend Senin; paket family getaway & grill." },
  { date: "2027-05-20", name: "Hari Raya Waisak 2571 BE", shortLabel: "Waisak", category: "national", marketingHint: "Potensi hari kejepit Jumat 21 Mei; paket wellness & pantai." },
  { date: "2027-06-01", name: "Hari Lahir Pancasila", shortLabel: "Pancasila", category: "national", marketingHint: "Promo awal Juni menjelang libur sekolah." },
  { date: "2027-06-06", name: "Tahun Baru Islam 1449 H (1 Muharram)", shortLabel: "Tahun Baru Islam", category: "national", marketingHint: "Akhir pekan Juni sebelum puncak liburan sekolah." },
  { date: "2027-08-15", name: "Maulid Nabi Muhammad SAW", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Rangkaian pekan Kemerdekaan & Maulid." },
  { date: "2027-08-17", name: "Hari Kemerdekaan RI ke-82", shortLabel: "HUT RI 17 Agu", category: "national", marketingHint: "Kampanye Kemerdekaan sepanjang Agustus." },
  { date: "2027-12-24", name: "Cuti Bersama Hari Raya Natal", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Long weekend Natal 3 hari & puncak Nataru." },
  { date: "2027-12-25", name: "Hari Raya Natal", shortLabel: "Natal", category: "national", marketingHint: "Christmas dining & paket liburan akhir tahun." },

  // === 2028 ===
  ...buildFixedAndEasterHolidays(2028),
  { date: "2028-01-26", name: "Tahun Baru Imlek 2579 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Dinner tematik Imlek & paket keluarga.", isProjection: true },
  { date: "2028-02-26", name: "Hari Raya Idul Fitri 1449 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak Lebaran 2028 (estimasi kalender Hijriah).", isProjection: true },
  { date: "2028-02-27", name: "Hari Raya Idul Fitri 1449 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Libur keluarga Lebaran 2028 (estimasi).", isProjection: true },
  { date: "2028-02-28", name: "Cuti Bersama Idul Fitri 1449 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Perpanjangan libur Lebaran 2028 (Senin).", isProjection: true },
  { date: "2028-02-29", name: "Cuti Bersama Idul Fitri 1449 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Libur kabisat akhir rangkaian Lebaran 2028.", isProjection: true },
  { date: "2028-03-26", name: "Hari Suci Nyepi Tahun Baru Saka 1950 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Paket relaksasi pantai & spa.", isProjection: true },
  { date: "2028-05-05", name: "Hari Raya Idul Adha 1449 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Long weekend Jumat; paket family BBQ.", isProjection: true },
  { date: "2028-05-09", name: "Hari Raya Waisak 2572 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Promo wellness & midweek Mei.", isProjection: true },
  { date: "2028-05-25", name: "Tahun Baru Islam 1450 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Bertepatan Kenaikan Yesus Kristus; potensi long weekend akhir Mei.", isProjection: true },
  { date: "2028-08-03", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Promo awal Agustus.", isProjection: true },
  { date: "2028-12-15", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Long weekend pembuka musim Nataru.", isProjection: true },
  { date: "2028-12-26", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Long weekend Natal 4 hari (Sabtu-Selasa) puncak Nataru.", isProjection: true },

  // === 2029 ===
  ...buildFixedAndEasterHolidays(2029),
  { date: "2029-02-13", name: "Tahun Baru Imlek 2580 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Berdekatan dengan Lebaran & Valentine; peluang mega-paket pekan liburan.", isProjection: true },
  { date: "2029-02-14", name: "Hari Raya Idul Fitri 1450 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak Lebaran bertepatan Valentine 2029; paket keluarga & romantic dining.", isProjection: true },
  { date: "2029-02-15", name: "Hari Raya Idul Fitri 1450 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Puncak okupansi Lebaran & Sunset Grill seafood.", isProjection: true },
  { date: "2029-02-16", name: "Cuti Bersama Idul Fitri 1450 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Jembatan Jumat menuju akhir pekan panjang Imlek-Lebaran.", isProjection: true },
  { date: "2029-03-15", name: "Hari Suci Nyepi Tahun Baru Saka 1951 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Paket ketenangan pantai & D'Spa.", isProjection: true },
  { date: "2029-04-24", name: "Hari Raya Idul Adha 1450 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Paket liburan keluarga & BBQ pantai April.", isProjection: true },
  { date: "2029-05-14", name: "Tahun Baru Islam 1451 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Long weekend Senin pertengahan Mei.", isProjection: true },
  { date: "2029-05-28", name: "Hari Raya Waisak 2573 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Long weekend Senin akhir Mei; paket wellness & pantai.", isProjection: true },
  { date: "2029-07-24", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Promo midweek pasca libur sekolah.", isProjection: true },
  { date: "2029-12-04", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Pembuka kalender promosi Desember.", isProjection: true },
  { date: "2029-12-24", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Long weekend Natal 4 hari (Sabtu-Selasa).", isProjection: true },

  // === 2030 ===
  ...buildFixedAndEasterHolidays(2030),
  { date: "2030-02-03", name: "Tahun Baru Imlek 2581 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Imlek tepat sebelum Lebaran 2030; dorong paket menginap panjang.", isProjection: true },
  { date: "2030-02-04", name: "Hari Raya Idul Fitri 1451 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak okupansi Lebaran 2030.", isProjection: true },
  { date: "2030-02-05", name: "Hari Raya Idul Fitri 1451 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Libur keluarga Lebaran & kuliner pantai.", isProjection: true },
  { date: "2030-02-06", name: "Cuti Bersama Idul Fitri 1451 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Perpanjangan cuti Lebaran 2030.", isProjection: true },
  { date: "2030-02-07", name: "Cuti Bersama Idul Fitri 1451 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Paket stay 3+ malam & keluarga.", isProjection: true },
  { date: "2030-03-05", name: "Hari Suci Nyepi Tahun Baru Saka 1952 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Promo wellness & ketenangan pantai awal Maret.", isProjection: true },
  { date: "2030-04-13", name: "Hari Raya Idul Adha 1451 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Akhir pekan Idul Adha; paket BBQ & grill keluarga.", isProjection: true },
  { date: "2030-05-04", name: "Tahun Baru Islam 1452 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Rangkaian libur awal Mei bersama Hari Buruh.", isProjection: true },
  { date: "2030-05-17", name: "Hari Raya Waisak 2574 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Long weekend Jumat-Minggu; paket relaksasi D'Spa.", isProjection: true },
  { date: "2030-07-13", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Penutup musim libur sekolah tengah tahun.", isProjection: true },
  { date: "2030-11-23", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Promo akhir pekan November menjelang Nataru.", isProjection: true },
  { date: "2030-12-24", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Christmas Eve dinner & awal Ramadhan 1452 H (26 Des).", isProjection: true },

  // === 2031 ===
  ...buildFixedAndEasterHolidays(2031),
  { date: "2031-01-23", name: "Tahun Baru Imlek 2582 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Rangkaian libur panjang Imlek-Lebaran Januari 2031.", isProjection: true },
  { date: "2031-01-24", name: "Hari Raya Idul Fitri 1452 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak Lebaran Januari 2031 tepat sehari setelah Imlek.", isProjection: true },
  { date: "2031-01-25", name: "Hari Raya Idul Fitri 1452 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Libur keluarga Lebaran & buffet pantai.", isProjection: true },
  { date: "2031-01-27", name: "Cuti Bersama Idul Fitri 1452 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Perpanjangan akhir pekan panjang Imlek-Lebaran (Senin).", isProjection: true },
  { date: "2031-03-24", name: "Hari Suci Nyepi Tahun Baru Saka 1953 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Long weekend Senin akhir Maret.", isProjection: true },
  { date: "2031-04-02", name: "Hari Raya Idul Adha 1452 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Promo keluarga awal April & BBQ pantai.", isProjection: true },
  { date: "2031-04-23", name: "Tahun Baru Islam 1453 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Promo midweek akhir April.", isProjection: true },
  { date: "2031-05-07", name: "Hari Raya Waisak 2575 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Paket wellness & relaksasi Mei.", isProjection: true },
  { date: "2031-07-02", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Bertepatan puncak libur sekolah tengah tahun.", isProjection: true },
  { date: "2031-11-13", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Potensi hari kejepit Jumat 14 Nov; paket stay 3H2M.", isProjection: true },
  { date: "2031-12-26", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Long weekend Natal 4 hari (Kamis-Minggu).", isProjection: true },

  // === 2032 ===
  ...buildFixedAndEasterHolidays(2032),
  { date: "2032-01-14", name: "Hari Raya Idul Fitri 1453 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak Lebaran pertengahan Januari 2032.", isProjection: true },
  { date: "2032-01-15", name: "Hari Raya Idul Fitri 1453 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Libur keluarga Lebaran & kuliner Sunset Grill.", isProjection: true },
  { date: "2032-01-16", name: "Cuti Bersama Idul Fitri 1453 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Long weekend 4 hari Lebaran Januari 2032.", isProjection: true },
  { date: "2032-02-11", name: "Tahun Baru Imlek 2583 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Dinner tematik Imlek & paket kamar pekan Valentine.", isProjection: true },
  { date: "2032-03-12", name: "Hari Suci Nyepi Tahun Baru Saka 1954 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Long weekend Jumat-Minggu; paket D'Spa & pantai.", isProjection: true },
  { date: "2032-03-22", name: "Hari Raya Idul Adha 1453 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Long weekend Senin menjelang Paskah (26-28 Mar).", isProjection: true },
  { date: "2032-04-11", name: "Tahun Baru Islam 1454 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Akhir pekan keluarga pertengahan April.", isProjection: true },
  { date: "2032-05-25", name: "Hari Raya Waisak 2576 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Promo wellness & midweek Mei.", isProjection: true },
  { date: "2032-06-20", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Awal musim libur sekolah tengah tahun.", isProjection: true },
  { date: "2032-11-01", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Long weekend Senin tepat sesudah Halloween Night.", isProjection: true },
  { date: "2032-12-24", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Long weekend Natal 3 hari (Jumat-Minggu).", isProjection: true },

  // === 2033 (Unik: 2 kali Idul Fitri dalam 1 tahun Masehi: Jan 1454 H & Des 1455 H) ===
  ...buildFixedAndEasterHolidays(2033),
  { date: "2033-01-03", name: "Hari Raya Idul Fitri 1454 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Mega-libur Tahun Baru menyambung langsung ke Lebaran 1454 H.", isProjection: true },
  { date: "2033-01-04", name: "Hari Raya Idul Fitri 1454 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Puncak okupansi ganda Nataru-Lebaran Januari 2033.", isProjection: true },
  { date: "2033-01-05", name: "Cuti Bersama Idul Fitri 1454 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Perpanjangan cuti Lebaran awal Januari 2033.", isProjection: true },
  { date: "2033-01-31", name: "Tahun Baru Imlek 2584 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Long weekend Senin Imlek; dinner keluarga.", isProjection: true },
  { date: "2033-03-12", name: "Hari Raya Idul Adha 1454 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Akhir pekan Idul Adha & paket BBQ pantai.", isProjection: true },
  { date: "2033-03-31", name: "Hari Suci Nyepi Tahun Baru Saka 1955 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Beriringan dengan 1 Muharram (1 Apr) membentuk long weekend 4 hari.", isProjection: true },
  { date: "2033-04-01", name: "Tahun Baru Islam 1455 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Long weekend 4 hari (Kamis Nyepi - Minggu) awal April.", isProjection: true },
  { date: "2033-05-14", name: "Hari Raya Waisak 2577 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Akhir pekan wellness D'Spa & kuliner.", isProjection: true },
  { date: "2033-06-10", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Long weekend Jumat-Minggu pembuka liburan sekolah.", isProjection: true },
  { date: "2033-10-21", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Long weekend Jumat-Minggu pertengahan Oktober.", isProjection: true },
  { date: "2033-12-22", name: "Cuti Bersama Idul Fitri 1455 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Awal mega-libur gabungan Lebaran 1455 H & Natal 2033.", isProjection: true },
  { date: "2033-12-23", name: "Hari Raya Idul Fitri 1455 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak tertinggi tahunan: Lebaran menyambung langsung dengan Natal.", isProjection: true },
  { date: "2033-12-24", name: "Hari Raya Idul Fitri 1455 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Hari ke-2 Lebaran sekaligus Malam Natal; paket gala keluarga.", isProjection: true },
  { date: "2033-12-26", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Penutup rangkaian 5 hari libur Lebaran-Natal 2033.", isProjection: true },

  // === 2034 ===
  ...buildFixedAndEasterHolidays(2034),
  { date: "2034-02-19", name: "Tahun Baru Imlek 2585 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Dinner tematik Imlek & paket akhir pekan Februari.", isProjection: true },
  { date: "2034-03-01", name: "Hari Raya Idul Adha 1455 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Promo keluarga awal Maret & Sunset Grill BBQ.", isProjection: true },
  { date: "2034-03-21", name: "Hari Suci Nyepi Tahun Baru Saka 1956 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Beriringan 1 Muharram (22 Mar); promo midweek stay.", isProjection: true },
  { date: "2034-03-22", name: "Tahun Baru Islam 1456 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Rangkaian 2 hari libur nasional Nyepi-Muharram.", isProjection: true },
  { date: "2034-05-03", name: "Hari Raya Waisak 2578 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Dekat Hari Buruh (1 Mei); tawarkan paket panjang awal Mei.", isProjection: true },
  { date: "2034-05-30", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Menghubungkan akhir Mei dengan Hari Lahir Pancasila (1 Jun).", isProjection: true },
  { date: "2034-10-10", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Bertepatan Promo 10.10; dorong direct booking.", isProjection: true },
  { date: "2034-12-12", name: "Hari Raya Idul Fitri 1456 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Lebaran bertepatan Harbolnas 12.12 membuka puncak Desember.", isProjection: true },
  { date: "2034-12-13", name: "Hari Raya Idul Fitri 1456 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Libur keluarga Lebaran pertengahan Desember.", isProjection: true },
  { date: "2034-12-14", name: "Cuti Bersama Idul Fitri 1456 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Perpanjangan cuti Lebaran Desember 2034.", isProjection: true },
  { date: "2034-12-15", name: "Cuti Bersama Idul Fitri 1456 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Menyambung akhir pekan langsung ke musim Nataru.", isProjection: true },
  { date: "2034-12-26", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Long weekend Natal 4 hari (Sabtu-Selasa).", isProjection: true },

  // === 2035 ===
  ...buildFixedAndEasterHolidays(2035),
  { date: "2035-02-08", name: "Tahun Baru Imlek 2586 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Potensi long weekend Imlek menuju pekan Valentine.", isProjection: true },
  { date: "2035-02-19", name: "Hari Raya Idul Adha 1456 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Long weekend Senin pertengahan Februari.", isProjection: true },
  { date: "2035-03-10", name: "Hari Suci Nyepi Tahun Baru Saka 1957 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Akhir pekan tenang Nyepi & 1 Muharram.", isProjection: true },
  { date: "2035-03-11", name: "Tahun Baru Islam 1457 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Paket keluarga & relaksasi D'Spa.", isProjection: true },
  { date: "2035-05-20", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Rangkaian libur bersama Waisak (22 Mei).", isProjection: true },
  { date: "2035-05-22", name: "Hari Raya Waisak 2579 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Paket wellness & staycation pertengahan Mei.", isProjection: true },
  { date: "2035-09-29", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Akhir pekan penutup September.", isProjection: true },
  { date: "2035-12-01", name: "Hari Raya Idul Fitri 1457 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak Lebaran membuka awal Desember 2035.", isProjection: true },
  { date: "2035-12-02", name: "Hari Raya Idul Fitri 1457 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Libur keluarga Lebaran & paket kuliner pantai.", isProjection: true },
  { date: "2035-12-03", name: "Cuti Bersama Idul Fitri 1457 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Perpanjangan libur Lebaran 4 hari (Sabtu-Selasa).", isProjection: true },
  { date: "2035-12-04", name: "Cuti Bersama Idul Fitri 1457 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Akhir rangkaian cuti Lebaran awal Desember.", isProjection: true },
  { date: "2035-12-24", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Long weekend Natal 4 hari (Sabtu-Selasa).", isProjection: true },

  // === 2036 (Tahun Kabisat) ===
  ...buildFixedAndEasterHolidays(2036),
  { date: "2036-01-28", name: "Tahun Baru Imlek 2587 Kongzili (Estimasi)", shortLabel: "Imlek", category: "national", marketingHint: "Long weekend Senin Imlek; dinner tematik & kamar.", isProjection: true },
  { date: "2036-02-08", name: "Hari Raya Idul Adha 1457 H (Estimasi)", shortLabel: "Idul Adha", category: "national", marketingHint: "Long weekend Jumat-Minggu awal Februari.", isProjection: true },
  { date: "2036-02-29", name: "Tahun Baru Islam 1458 H (1 Muharram, Estimasi)", shortLabel: "1 Muharram", category: "national", marketingHint: "Long weekend unik hari kabisat 29 Februari (Jumat-Minggu).", isProjection: true },
  { date: "2036-03-28", name: "Hari Suci Nyepi Tahun Baru Saka 1958 (Estimasi)", shortLabel: "Nyepi", category: "national", marketingHint: "Akhir pekan wellness D'Spa & pantai.", isProjection: true },
  { date: "2036-05-09", name: "Maulid Nabi Muhammad SAW (Estimasi)", shortLabel: "Maulid Nabi", category: "national", marketingHint: "Akhir pekan Maulid menyambung Waisak (10 Mei).", isProjection: true },
  { date: "2036-05-10", name: "Hari Raya Waisak 2580 BE (Estimasi)", shortLabel: "Waisak", category: "national", marketingHint: "Paket liburan keluarga & spa pertengahan Mei.", isProjection: true },
  { date: "2036-09-18", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Long weekend Jumat-Minggu pertengahan September.", isProjection: true },
  { date: "2036-11-19", name: "Hari Raya Idul Fitri 1458 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak Lebaran pertengahan November 2036.", isProjection: true },
  { date: "2036-11-20", name: "Hari Raya Idul Fitri 1458 H (Estimasi Hari 2)", shortLabel: "Idul Fitri 2", category: "national", marketingHint: "Libur keluarga Lebaran & kuliner Sunset Grill.", isProjection: true },
  { date: "2036-11-21", name: "Cuti Bersama Idul Fitri 1458 H (Estimasi)", shortLabel: "Cuti Lebaran", category: "cuti", marketingHint: "Long weekend 5 hari Lebaran November 2036.", isProjection: true },
  { date: "2036-12-26", name: "Cuti Bersama Hari Raya Natal (Estimasi)", shortLabel: "Cuti Natal", category: "cuti", marketingHint: "Long weekend Natal 4 hari (Kamis-Minggu).", isProjection: true },
];

/** Rentang musim wisata, Ramadhan, Libur Lebaran, Libur Sekolah Tengah Tahun, dan Musim Nataru (2026-2036). */
const SEASONAL_SPANS: readonly Omit<IndonesiaCalendarEvent, "id">[] = [
  // 2026
  { date: "2026-02-18", endDate: "2026-03-20", name: "Bulan Ramadhan 1447 H", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Iftar/Bukber Sunset Grill & D'Bistro, promo sahur & corporate gathering." },
  { date: "2026-03-18", endDate: "2026-03-29", name: "Libur Sekolah & Mudik Lebaran 2026", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Okupansi tinggi keluarga; siapkan paket menginap & aktivitas anak." },
  { date: "2026-06-15", endDate: "2026-07-12", name: "Libur Sekolah Tengah Tahun 2026", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga Jabodetabek-Banten; paket kids club & family suite." },
  { date: "2026-12-18", endDate: "2027-01-03", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak tahunan: early bird kamar, Christmas Eve & NYE Gala." },
  // 2027
  { date: "2027-02-08", endDate: "2027-03-09", name: "Bulan Ramadhan 1448 H", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Bukber outlet F&B, Ramadhan staycation & MICE." },
  { date: "2027-03-08", endDate: "2027-03-16", name: "Libur Sekolah & Mudik Lebaran 2027", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata keluarga Lebaran." },
  { date: "2027-06-14", endDate: "2027-07-11", name: "Libur Sekolah Tengah Tahun 2027", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Paket keluarga, kuliner pantai & water activity." },
  { date: "2027-12-18", endDate: "2028-01-02", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun; siapkan kampanye sejak Oktober." },
  // 2028
  { date: "2028-01-28", endDate: "2028-02-25", name: "Bulan Ramadhan 1449 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Iftar & gathering Ramadhan (estimasi kalender Hijriah).", isProjection: true },
  { date: "2028-02-24", endDate: "2028-03-05", name: "Libur Sekolah & Mudik Lebaran 2028 (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata Lebaran 2028.", isProjection: true },
  { date: "2028-06-19", endDate: "2028-07-16", name: "Libur Sekolah Tengah Tahun 2028", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga tengah tahun." },
  { date: "2028-12-18", endDate: "2029-01-02", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun 2028." },
  // 2029
  { date: "2029-01-16", endDate: "2029-02-13", name: "Bulan Ramadhan 1450 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Bukber & corporate gathering awal tahun.", isProjection: true },
  { date: "2029-02-12", endDate: "2029-02-19", name: "Libur Sekolah & Mudik Lebaran 2029 (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak ganda Imlek-Valentine-Lebaran 2029.", isProjection: true },
  { date: "2029-06-18", endDate: "2029-07-15", name: "Libur Sekolah Tengah Tahun 2029", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga Jabodetabek-Banten." },
  { date: "2029-12-18", endDate: "2030-01-02", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun 2029 menuju Ramadhan awal Januari 2030." },
  // 2030 (2 Ramadhan: 1451 H Jan & 1452 H Des)
  { date: "2030-01-05", endDate: "2030-02-03", name: "Bulan Ramadhan 1451 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Iftar awal tahun & gathering Ramadhan.", isProjection: true },
  { date: "2030-02-02", endDate: "2030-02-10", name: "Libur Sekolah & Mudik Lebaran 2030 (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata Imlek-Lebaran Februari 2030.", isProjection: true },
  { date: "2030-06-17", endDate: "2030-07-14", name: "Libur Sekolah Tengah Tahun 2030", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga tengah tahun." },
  { date: "2030-12-18", endDate: "2031-01-02", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun 2030 beriringan awal Ramadhan 1452 H." },
  { date: "2030-12-26", endDate: "2031-01-23", name: "Bulan Ramadhan 1452 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Ramadhan akhir tahun menyambung Januari 2031.", isProjection: true },
  // 2031
  { date: "2031-01-22", endDate: "2031-01-29", name: "Libur Sekolah & Mudik Lebaran 2031 (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata Imlek-Lebaran Januari 2031.", isProjection: true },
  { date: "2031-06-16", endDate: "2031-07-13", name: "Libur Sekolah Tengah Tahun 2031", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga tengah tahun." },
  { date: "2031-12-16", endDate: "2032-01-13", name: "Bulan Ramadhan 1453 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Ramadhan beriringan dengan musim Nataru 2031.", isProjection: true },
  { date: "2031-12-18", endDate: "2032-01-02", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun 2031." },
  // 2032
  { date: "2032-01-12", endDate: "2032-01-19", name: "Libur Sekolah & Mudik Lebaran 2032 (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata Lebaran Januari 2032.", isProjection: true },
  { date: "2032-06-14", endDate: "2032-07-11", name: "Libur Sekolah Tengah Tahun 2032", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga tengah tahun." },
  { date: "2032-12-04", endDate: "2033-01-02", name: "Bulan Ramadhan 1454 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Iftar & gathering akhir tahun 2032.", isProjection: true },
  { date: "2032-12-18", endDate: "2033-01-08", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak panjang Nataru menyambung langsung ke Lebaran 3 Jan 2033." },
  // 2033
  { date: "2033-01-01", endDate: "2033-01-09", name: "Libur Sekolah & Mudik Lebaran 1454 H (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata Tahun Baru-Lebaran awal 2033.", isProjection: true },
  { date: "2033-06-20", endDate: "2033-07-17", name: "Libur Sekolah Tengah Tahun 2033", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga tengah tahun." },
  { date: "2033-11-23", endDate: "2033-12-22", name: "Bulan Ramadhan 1455 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Bukber & corporate year-end gathering.", isProjection: true },
  { date: "2033-12-18", endDate: "2034-01-02", name: "Musim Nataru & Libur Lebaran 1455 H", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak mega-musim gabungan Lebaran 1455 H dan Nataru." },
  // 2034
  { date: "2034-06-19", endDate: "2034-07-16", name: "Libur Sekolah Tengah Tahun 2034", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga tengah tahun." },
  { date: "2034-11-12", endDate: "2034-12-11", name: "Bulan Ramadhan 1456 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Iftar & gathering korporat November-Desember.", isProjection: true },
  { date: "2034-12-10", endDate: "2034-12-18", name: "Libur Sekolah & Mudik Lebaran 2034 (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata Lebaran Desember 2034.", isProjection: true },
  { date: "2034-12-18", endDate: "2035-01-02", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun 2034 menyambung dari Lebaran." },
  // 2035
  { date: "2035-06-18", endDate: "2035-07-15", name: "Libur Sekolah Tengah Tahun 2035", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga tengah tahun." },
  { date: "2035-11-01", endDate: "2035-11-30", name: "Bulan Ramadhan 1457 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Bukber & Ramadhan staycation sepanjang November.", isProjection: true },
  { date: "2035-11-29", endDate: "2035-12-07", name: "Libur Sekolah & Mudik Lebaran 2035 (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata Lebaran awal Desember 2035.", isProjection: true },
  { date: "2035-12-18", endDate: "2036-01-02", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun 2035." },
  // 2036
  { date: "2036-06-16", endDate: "2036-07-13", name: "Libur Sekolah Tengah Tahun 2036", shortLabel: "Libur Sekolah", category: "seasonal", marketingHint: "Musim liburan keluarga tengah tahun." },
  { date: "2036-10-21", endDate: "2036-11-18", name: "Bulan Ramadhan 1458 H (Estimasi)", shortLabel: "Ramadhan", category: "seasonal", marketingHint: "Paket Bukber & corporate gathering Oktober-November.", isProjection: true },
  { date: "2036-11-17", endDate: "2036-11-24", name: "Libur Sekolah & Mudik Lebaran 2036 (Estimasi)", shortLabel: "Libur Lebaran", category: "seasonal", marketingHint: "Puncak wisata Lebaran November 2036.", isProjection: true },
  { date: "2036-12-18", endDate: "2036-12-31", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun 2036." },
];

/** Hitung tanggal Jumat ke-4 bulan November (Black Friday) secara dinamis untuk tahun mana pun. */
function fourthFridayOfNovember(year: number): string {
  const nov1Dow = dayOfWeekUtc(`${year}-11-01`);
  // 5 = Jumat
  const firstFriday = 1 + ((5 - nov1Dow + 7) % 7);
  const fourthFriday = firstFriday + 21;
  return `${year}-11-${String(fourthFriday).padStart(2, "0")}`;
}

/** Momen komersial & umum tahunan Indonesia yang relevan untuk marketing hotel, F&B, bar, dan spa (berlaku hingga 2040). */
function buildAnnualCommercialEvents(year: number): IndonesiaCalendarEvent[] {
  const y = String(year);
  const blackFriday = fourthFridayOfNovember(year);
  const defs: Array<{ mmdd: string; endMmdd?: string; slug: string; name: string; shortLabel: string; hint: string }> = [
    {
      mmdd: "02-02",
      slug: "promo-0202",
      name: "Promo Tanggal Kembar 2.2",
      shortLabel: "2.2 Sale",
      hint: "Flash sale direct booking kamar Februari & voucher F&B.",
    },
    {
      mmdd: "02-14",
      slug: "valentine",
      name: "Hari Valentine",
      shortLabel: "Valentine",
      hint: "Romantic sunset dinner Sunset Grill, couple spa D'Spa & dekorasi kamar romantis.",
    },
    {
      mmdd: "03-03",
      slug: "promo-0303",
      name: "Promo Tanggal Kembar 3.3",
      shortLabel: "3.3 Sale",
      hint: "Promo early bird kamar & voucher kuliner Maret.",
    },
    {
      mmdd: "03-08",
      slug: "womens-day",
      name: "Hari Perempuan Internasional",
      shortLabel: "Women's Day",
      hint: "Promo khusus tamu wanita di D'Spa, afternoon tea D'Bistro & ladies night DBC/D'Bar.",
    },
    {
      mmdd: "04-04",
      slug: "promo-0404",
      name: "Promo Tanggal Kembar 4.4",
      shortLabel: "4.4 Sale",
      hint: "Flash sale staycation akhir pekan & paket spa April.",
    },
    {
      mmdd: "04-21",
      slug: "kartini",
      name: "Hari Kartini",
      shortLabel: "Hari Kartini",
      hint: "Diskon treatment D'Spa, kuliner nusantara D'Bistro & paket staycation keluarga.",
    },
    {
      mmdd: "04-22",
      slug: "hari-bumi",
      name: "Hari Bumi",
      shortLabel: "Hari Bumi",
      hint: "Kampanye wisata pantai bersih Anyer, menu bahan lokal & aktivitas ramah lingkungan.",
    },
    {
      mmdd: "05-02",
      slug: "hardiknas",
      name: "Hari Pendidikan Nasional",
      shortLabel: "Hardiknas",
      hint: "Penawaran outing sekolah/kampus & paket MICE Banquet.",
    },
    {
      mmdd: "05-05",
      slug: "promo-0505",
      name: "Promo Tanggal Kembar 5.5",
      shortLabel: "5.5 Sale",
      hint: "Flash sale kamar long weekend Mei & paket BBQ Sunset Grill.",
    },
    {
      mmdd: "05-20",
      slug: "harkitnas",
      name: "Hari Kebangkitan Nasional",
      shortLabel: "Harkitnas",
      hint: "Paket gathering instansi, corporate meeting Banquet & promo weekday.",
    },
    {
      mmdd: "06-05",
      slug: "hari-lingkungan-hidup",
      name: "Hari Lingkungan Hidup Sedunia",
      shortLabel: "Lingkungan Hidup",
      hint: "Aksi bersih pantai resort, konten keberlanjutan & aktivitas edukatif keluarga.",
    },
    {
      mmdd: "06-06",
      slug: "promo-0606",
      name: "Promo Tanggal Kembar 6.6",
      shortLabel: "6.6 Sale",
      hint: "Early bird libur sekolah tengah tahun untuk kamar & family dining.",
    },
    {
      mmdd: "06-21",
      slug: "hari-yoga",
      name: "Hari Yoga Internasional",
      shortLabel: "Hari Yoga",
      hint: "Sunrise beach yoga, paket wellness D'Spa & healthy drink D'Bistro.",
    },
    {
      mmdd: "07-07",
      slug: "promo-0707",
      name: "Promo Tanggal Kembar 7.7",
      shortLabel: "7.7 Sale",
      hint: "Gelombang kedua promo liburan sekolah & paket day-use pantai.",
    },
    {
      mmdd: "07-23",
      slug: "hari-anak",
      name: "Hari Anak Nasional",
      shortLabel: "Hari Anak",
      hint: "Kids event akhir pekan, menu anak gratis & paket menginap keluarga.",
    },
    {
      mmdd: "08-08",
      slug: "promo-0808",
      name: "Promo Tanggal Kembar 8.8",
      shortLabel: "8.8 Sale",
      hint: "Promo pembuka bulan Kemerdekaan untuk kamar, F&B & spa.",
    },
    {
      mmdd: "08-14",
      slug: "hari-pramuka",
      name: "Hari Pramuka",
      shortLabel: "Hari Pramuka",
      hint: "Penawaran outbound, team building pantai & aktivitas grup sekolah/komunitas.",
    },
    {
      mmdd: "09-04",
      slug: "hari-pelanggan",
      name: "Hari Pelanggan Nasional",
      shortLabel: "Hari Pelanggan",
      hint: "Apresiasi tamu loyal, voucher repeat stay & bonus welcome drink/snack.",
    },
    {
      mmdd: "09-09",
      slug: "promo-0909",
      name: "Promo Tanggal Kembar 9.9",
      shortLabel: "9.9 Sale",
      hint: "Flash sale weekday staycation September & promo paket F&B.",
    },
    {
      mmdd: "09-27",
      slug: "hari-pariwisata",
      name: "Hari Pariwisata Dunia",
      shortLabel: "Hari Pariwisata",
      hint: "Kampanye konten wisata pantai Anyer & paket pengalaman resort.",
    },
    {
      mmdd: "10-01",
      slug: "hari-kopi",
      name: "Hari Kopi Internasional",
      shortLabel: "Hari Kopi",
      hint: "Promo kopi spesial D'Bistro, bundling pastry & konten edukasi racikan kopi.",
    },
    {
      mmdd: "10-02",
      slug: "hari-batik",
      name: "Hari Batik Nasional",
      shortLabel: "Hari Batik",
      hint: "Promo tamu berbaju batik di restoran & acara budaya akhir pekan.",
    },
    {
      mmdd: "10-04",
      slug: "hut-banten",
      name: "Hari Jadi Provinsi Banten",
      shortLabel: "HUT Banten",
      hint: "Promo KTP Banten, kuliner khas Banten di D'Bistro/Sunset Grill & paket instansi daerah.",
    },
    {
      mmdd: "10-10",
      slug: "promo-1010",
      name: "Promo Tanggal Kembar 10.10",
      shortLabel: "10.10 Sale",
      hint: "Flash sale direct booking kamar & voucher F&B terbatas.",
    },
    {
      mmdd: "10-22",
      slug: "hari-santri",
      name: "Hari Santri Nasional",
      shortLabel: "Hari Santri",
      hint: "Paket rombongan edukasi, kuliner keluarga & promo halal dining.",
    },
    {
      mmdd: "10-28",
      slug: "sumpah-pemuda",
      name: "Hari Sumpah Pemuda",
      shortLabel: "Sumpah Pemuda",
      hint: "Paket hangout & karaoke grup muda di D'Bar dan Dragon Beach Club.",
    },
    {
      mmdd: "10-31",
      slug: "halloween",
      name: "Halloween Night",
      shortLabel: "Halloween",
      hint: "Event DJ/live music tematik Dragon Beach Club, cocktail spesial & paket kamar.",
    },
    {
      mmdd: "11-10",
      slug: "hari-pahlawan",
      name: "Hari Pahlawan",
      shortLabel: "Hari Pahlawan",
      hint: "Promo tematik November & paket gathering korporat.",
    },
    {
      mmdd: "11-11",
      slug: "harbolnas-1111",
      name: "Harbolnas 11.11",
      shortLabel: "11.11 Sale",
      hint: "Flash sale voucher kamar & F&B untuk mengisi okupansi sebelum Nataru.",
    },
    {
      mmdd: "11-12",
      slug: "hari-ayah-kesehatan",
      name: "Hari Ayah Nasional & Hari Kesehatan",
      shortLabel: "Hari Ayah",
      hint: "Paket family grill untuk Ayah, hot spring aquamedic & wellness D'Spa.",
    },
    {
      mmdd: "11-25",
      slug: "hari-guru",
      name: "Hari Guru Nasional",
      shortLabel: "Hari Guru",
      hint: "Apresiasi khusus pendidik, promo makan keluarga & paket outing sekolah.",
    },
    {
      mmdd: blackFriday.slice(5),
      slug: "black-friday",
      name: "Black Friday & Cyber Weekend",
      shortLabel: "Black Friday",
      hint: "Promo direct booking website & early bird liburan akhir tahun.",
    },
    {
      mmdd: "12-12",
      slug: "harbolnas-1212",
      name: "Harbolnas 12.12",
      shortLabel: "12.12 Sale",
      hint: "Gelombang terakhir promo booking Nataru & voucher hadiah akhir tahun.",
    },
    {
      mmdd: "12-22",
      slug: "hari-ibu",
      name: "Hari Ibu Nasional",
      shortLabel: "Hari Ibu",
      hint: "Paket D'Spa untuk Ibu, family dinner Sunset Grill & D'Bistro.",
    },
    {
      mmdd: "12-26",
      slug: "boxing-day",
      name: "Boxing Day / Libur Pasca Natal",
      shortLabel: "Pasca Natal",
      hint: "Promo perpanjangan inap menuju Tahun Baru, voucher belanja & sunset BBQ.",
    },
    {
      mmdd: "12-31",
      slug: "nye",
      name: "Malam Tahun Baru (NYE)",
      shortLabel: "Malam Tahun Baru",
      hint: "NYE Gala Dinner, countdown party Dragon Beach Club & paket kamar wajib gala.",
    },
  ];

  return defs.map((d) => ({
    id: `cal:${y}:${d.slug}`,
    date: `${y}-${d.mmdd}`,
    endDate: `${y}-${d.endMmdd ?? d.mmdd}`,
    name: d.name,
    shortLabel: d.shortLabel,
    category: "commercial" as const,
    marketingHint: d.hint,
  }));
}

const ALL_NATIONAL_CUTI_BY_DATE = new Map<string, IndonesiaCalendarEvent[]>();
const ALL_NATIONAL_CUTI_LIST: IndonesiaCalendarEvent[] = NATIONAL_AND_CUTI_EVENTS.map((e, idx) => {
  const ev: IndonesiaCalendarEvent = {
    id: `cal:${e.category}:${e.date}:${idx}`,
    date: e.date,
    endDate: e.endDate ?? e.date,
    name: e.name,
    shortLabel: e.shortLabel,
    category: e.category,
    marketingHint: e.marketingHint,
    isProjection: e.isProjection,
  };
  const bucket = ALL_NATIONAL_CUTI_BY_DATE.get(e.date) ?? [];
  bucket.push(ev);
  ALL_NATIONAL_CUTI_BY_DATE.set(e.date, bucket);
  return ev;
});

function isNationalOrCutiDay(iso: string): boolean {
  return ALL_NATIONAL_CUTI_BY_DATE.has(iso);
}

function isOffDayExtended(iso: string): boolean {
  const dow = dayOfWeekUtc(iso);
  if (dow === 0 || dow === 6) return true;
  return isNationalOrCutiDay(iso);
}

/** True bila tanggal masuk blok hari libur beruntun minimal 3 hari (termasuk proyeksi 2028-2036). */
export function isLongWeekendDay(iso: string): boolean {
  if (!isOffDayExtended(iso)) return false;
  let run = 1;
  for (let k = 1; k <= 8 && isOffDayExtended(addIsoDays(iso, -k)); k++) run++;
  for (let k = 1; k <= 8 && isOffDayExtended(addIsoDays(iso, k)); k++) run++;
  return run >= 3;
}

const SEASONAL_LIST: IndonesiaCalendarEvent[] = SEASONAL_SPANS.map((s, idx) => ({
  id: `cal:seasonal:${s.date}:${idx}`,
  ...s,
}));

const CATEGORY_PRIORITY: Record<IndonesiaCalendarCategory, number> = {
  national: 0,
  cuti: 1,
  commercial: 2,
  seasonal: 3,
};

/**
 * Mengambil seluruh peristiwa kalender Indonesia (Libur Nasional, Cuti Bersama, Momen Komersial/Marketing,
 * dan Musim Wisata) yang bersinggungan dengan rentang `[fromIso, toIso]` (mendukung penuh 2025 s.d. 2040).
 */
export function getIndonesiaCalendarEvents(
  fromIso: string,
  toIso: string,
  enabledCategories?: ReadonlySet<IndonesiaCalendarCategory>,
): IndonesiaCalendarEvent[] {
  const startYear = Math.max(2025, Number(fromIso.slice(0, 4)));
  const endYear = Math.min(2040, Number(toIso.slice(0, 4)));
  const commercial: IndonesiaCalendarEvent[] = [];
  for (let y = startYear; y <= endYear; y++) {
    commercial.push(...buildAnnualCommercialEvents(y));
  }

  const combined = [...ALL_NATIONAL_CUTI_LIST, ...commercial, ...SEASONAL_LIST];
  return combined
    .filter((ev) => {
      if (enabledCategories && !enabledCategories.has(ev.category)) return false;
      return ev.endDate >= fromIso && ev.date <= toIso;
    })
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return CATEGORY_PRIORITY[a.category] - CATEGORY_PRIORITY[b.category];
    });
}

/**
 * Membangun peta penanda harian cepat untuk kisi tanggal Gantt Chart pada `[fromIso, toIso]`.
 */
export function buildCalendarDayMarkersMap(
  fromIso: string,
  toIso: string,
  enabledCategories?: ReadonlySet<IndonesiaCalendarCategory>,
): Map<string, CalendarDayMarkers> {
  const events = getIndonesiaCalendarEvents(fromIso, toIso, enabledCategories);
  const byDay = new Map<string, IndonesiaCalendarEvent[]>();

  for (const ev of events) {
    // Untuk musim panjang (seasonal), tetap dicatat pada hari pertama dan rentang yang masuk jendela.
    const clampedStart = ev.date < fromIso ? fromIso : ev.date;
    const clampedEnd = ev.endDate > toIso ? toIso : ev.endDate;
    for (let d = clampedStart; d <= clampedEnd; d = addIsoDays(d, 1)) {
      const list = byDay.get(d) ?? [];
      list.push(ev);
      byDay.set(d, list);
    }
  }

  const showHolidayLongWeekend = !enabledCategories || enabledCategories.has("national") || enabledCategories.has("cuti");
  const map = new Map<string, CalendarDayMarkers>();
  for (let d = fromIso; d <= toIso; d = addIsoDays(d, 1)) {
    const dow = dayOfWeekUtc(d);
    const isWeekend = dow === 0 || dow === 6;
    const dayEvents = (byDay.get(d) ?? []).sort((a, b) => CATEGORY_PRIORITY[a.category] - CATEGORY_PRIORITY[b.category]);
    // Prioritaskan event 1 hari (national/cuti/commercial) sebagai primaryEvent agar bar musim tidak menutupi hari libur.
    const primaryEvent = dayEvents.find((e) => e.category !== "seasonal") ?? dayEvents[0] ?? null;
    map.set(d, {
      iso: d,
      isWeekend,
      isLongWeekend: showHolidayLongWeekend ? isLongWeekendDay(d) : false,
      events: dayEvents,
      primaryEvent,
    });
  }
  return map;
}

/**
 * Mengembalikan daftar momen terdekat sejak `referenceIso` (mis. 120 hari ke depan) untuk panel inspirasi PM & Marketing.
 */
export function getUpcomingIndonesiaMoments(
  referenceIso: string,
  daysAhead = 120,
  enabledCategories?: ReadonlySet<IndonesiaCalendarCategory>,
): IndonesiaCalendarEvent[] {
  const endIso = addIsoDays(referenceIso, daysAhead);
  return getIndonesiaCalendarEvents(referenceIso, endIso, enabledCategories).filter(
    (ev) => ev.endDate >= referenceIso,
  );
}
