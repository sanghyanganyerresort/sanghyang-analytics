/**
 * Kalender Libur Nasional, Cuti Bersama, dan Musim Wisata Indonesia (2026-2036 + generator dinamis untuk tahun mana pun).
 * Modul murni deterministik (tanpa ketergantungan impor balik ke modul forecast):
 * - 2026: SKB 3 Menteri resmi.
 * - 2027: selaras dengan kalender resmi Indonesia 2027.
 * - 2028-2036: hari libur tetap Masehi & algoritma Gregorian Easter (Jumat Agung, Paskah, Kenaikan) bersifat pasti,
 *   sedangkan hari raya lunar/Hijriah/Saka (Imlek, Nyepi, Waisak, Idul Fitri, Idul Adha, 1 Muharram, Maulid Nabi, Isra Mikraj)
 *   serta proyeksi Cuti Bersama ditandai jujur dengan `isProjection: true`.
 * - Tahun lainnya (termasuk 2037+): dibangkitkan otomatis secara deterministik (hari libur tetap nasional, Gregorian Easter,
 *   proyeksi Hijriah/Cuti Bersama bertanda `isProjection: true`, serta musim Libur Sekolah & Nataru).
 */

const CAL_DAY_MS = 86_400_000;
const CURATED_MIN_YEAR = 2026;
const CURATED_MAX_YEAR = 2036;

function addIsoDays(iso: string, days: number): string {
  const ts = Date.parse(`${iso}T00:00:00Z`);
  return new Date(ts + days * CAL_DAY_MS).toISOString().slice(0, 10);
}

function dayOfWeekUtc(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

export type IndonesiaCalendarCategory = "national" | "cuti" | "seasonal";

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
      shortLabel: "HUT RI",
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
  { date: "2026-08-17", name: "Hari Kemerdekaan RI ke-81", shortLabel: "HUT RI", category: "national", marketingHint: "Long weekend Kemerdekaan (Sabtu-Senin); promo angka 17/81 & lomba resort." },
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
  { date: "2027-08-17", name: "Hari Kemerdekaan RI ke-82", shortLabel: "HUT RI", category: "national", marketingHint: "Kampanye Kemerdekaan sepanjang Agustus." },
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
  { date: "2034-10-10", name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)", shortLabel: "Isra Mikraj", category: "national", marketingHint: "Libur pertengahan Oktober; dorong paket menginap & direct booking.", isProjection: true },
  { date: "2034-12-12", name: "Hari Raya Idul Fitri 1456 H (Estimasi Hari 1)", shortLabel: "Idul Fitri 1", category: "national", marketingHint: "Puncak Lebaran membuka rangkaian liburan Desember 2034.", isProjection: true },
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
  { date: "2036-12-18", endDate: "2037-01-02", name: "Musim Nataru & Libur Sekolah Akhir Tahun", shortLabel: "Musim Nataru", category: "seasonal", marketingHint: "Puncak akhir tahun 2036." },
];

interface YearCalendarBucket {
  nationalCuti: IndonesiaCalendarEvent[];
  seasonal: IndonesiaCalendarEvent[];
  nationalCutiByDate: Map<string, IndonesiaCalendarEvent[]>;
}

const ALL_NATIONAL_CUTI_LIST: IndonesiaCalendarEvent[] = NATIONAL_AND_CUTI_EVENTS.map((e, idx) => ({
  id: `cal:${e.category}:${e.date}:${idx}`,
  date: e.date,
  endDate: e.endDate ?? e.date,
  name: e.name,
  shortLabel: e.shortLabel,
  category: e.category,
  marketingHint: e.marketingHint,
  isProjection: e.isProjection,
}));

const SEASONAL_LIST: IndonesiaCalendarEvent[] = SEASONAL_SPANS.map((s, idx) => ({
  id: `cal:seasonal:${s.date}:${idx}`,
  ...s,
}));

/** Konversi kalender Hijriah tabular deterministik ke Julian Day Number untuk proyeksi tahun 2037+. */
function hijriToJulianDay(hYear: number, hMonth: number, hDay: number): number {
  return (
    Math.floor((11 * hYear + 3) / 30) +
    354 * hYear +
    30 * hMonth -
    Math.floor((hMonth - 1) / 2) +
    hDay +
    1948440 -
    385
  );
}

function julianDayToIso(jd: number): string {
  const l0 = jd + 68569;
  const n = Math.floor((4 * l0) / 146097);
  const l1 = l0 - Math.floor((146097 * n + 3) / 4);
  const i = Math.floor((4000 * (l1 + 1)) / 1461001);
  const l2 = l1 - Math.floor((1461 * i) / 4) + 31;
  const j = Math.floor((80 * l2) / 2447);
  const day = l2 - Math.floor((2447 * j) / 80);
  const l3 = Math.floor(j / 11);
  const month = j + 2 - 12 * l3;
  const year = 100 * (n - 49) + i + l3;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function hijriToIso(hYear: number, hMonth: number, hDay: number): string {
  return julianDayToIso(hijriToJulianDay(hYear, hMonth, hDay));
}

function thirdMondayOfJuneIso(year: number): string {
  const june1Dow = dayOfWeekUtc(`${year}-06-01`);
  const firstMondayDay = 1 + ((1 - june1Dow + 7) % 7);
  const thirdMondayDay = firstMondayDay + 14;
  return `${year}-06-${String(thirdMondayDay).padStart(2, "0")}`;
}

function generateDynamicYearBucket(year: number): YearCalendarBucket {
  const yrPrefix = `${year}-`;
  const rawNationalCuti: RawDatedEvent[] = [...buildFixedAndEasterHolidays(year)];
  const rawSeasonal: Array<Omit<IndonesiaCalendarEvent, "id">> = [];

  // Proyeksi Cuti Bersama Natal mengikuti pola hari kerja 2028-2036 (Min/Sen/Kam -> 26 Des, selain itu 24 Des).
  const natalDow = dayOfWeekUtc(`${year}-12-25`);
  const cutiNatalDate = natalDow === 0 || natalDow === 1 || natalDow === 4 ? `${year}-12-26` : `${year}-12-24`;
  rawNationalCuti.push({
    date: cutiNatalDate,
    name: "Cuti Bersama Hari Raya Natal (Estimasi)",
    shortLabel: "Cuti Natal",
    category: "cuti",
    marketingHint: `Long weekend Natal & puncak musim Nataru ${year}.`,
    isProjection: true,
  });

  // Proyeksi hari raya Hijriah & bulan Ramadhan secara deterministik (ditandai isProjection: true).
  const approxHy = Math.floor(((year - 622) * 33) / 32);
  for (let hy = approxHy - 1; hy <= approxHy + 1; hy++) {
    if (hy <= 0) continue;
    const muharram = hijriToIso(hy, 1, 1);
    if (muharram.startsWith(yrPrefix)) {
      rawNationalCuti.push({
        date: muharram,
        name: `Tahun Baru Islam ${hy} H (1 Muharram, Estimasi)`,
        shortLabel: "1 Muharram",
        category: "national",
        marketingHint: `Libur Tahun Baru Islam ${hy} H; paket keluarga & staycation.`,
        isProjection: true,
      });
    }
    const maulid = hijriToIso(hy, 3, 12);
    if (maulid.startsWith(yrPrefix)) {
      rawNationalCuti.push({
        date: maulid,
        name: "Maulid Nabi Muhammad SAW (Estimasi)",
        shortLabel: "Maulid Nabi",
        category: "national",
        marketingHint: `Promo liburan keluarga Maulid Nabi ${year}.`,
        isProjection: true,
      });
    }
    const isra = hijriToIso(hy, 7, 27);
    if (isra.startsWith(yrPrefix)) {
      rawNationalCuti.push({
        date: isra,
        name: "Isra Mikraj Nabi Muhammad SAW (Estimasi)",
        shortLabel: "Isra Mikraj",
        category: "national",
        marketingHint: `Libur Isra Mikraj ${year}; dorong paket short escape pantai.`,
        isProjection: true,
      });
    }
    const ramadanStart = hijriToIso(hy, 9, 1);
    const eid1 = hijriToIso(hy, 10, 1);
    const ramadanEnd = addIsoDays(eid1, -1);
    if (ramadanStart.startsWith(yrPrefix)) {
      rawSeasonal.push({
        date: ramadanStart,
        endDate: ramadanEnd,
        name: `Bulan Ramadhan ${hy} H (Estimasi)`,
        shortLabel: "Ramadhan",
        category: "seasonal",
        marketingHint: `Paket Iftar/Bukber & corporate gathering Ramadhan ${hy} H.`,
        isProjection: true,
      });
    }
    const eid2 = addIsoDays(eid1, 1);
    const cutiBefore = addIsoDays(eid1, -1);
    const cutiAfter = addIsoDays(eid1, 2);
    const mudikStart = addIsoDays(eid1, -2);
    const mudikEnd = addIsoDays(eid1, 5);
    const eidYear = eid1.slice(0, 4);

    if (eid1.startsWith(yrPrefix)) {
      rawNationalCuti.push({
        date: eid1,
        name: `Hari Raya Idul Fitri ${hy} H (Estimasi Hari 1)`,
        shortLabel: "Idul Fitri 1",
        category: "national",
        marketingHint: `Puncak okupansi Lebaran ${eidYear} (estimasi kalender Hijriah).`,
        isProjection: true,
      });
    }
    if (eid2.startsWith(yrPrefix)) {
      rawNationalCuti.push({
        date: eid2,
        name: `Hari Raya Idul Fitri ${hy} H (Estimasi Hari 2)`,
        shortLabel: "Idul Fitri 2",
        category: "national",
        marketingHint: `Libur keluarga Lebaran ${eidYear} & kuliner Sunset Grill.`,
        isProjection: true,
      });
    }
    if (cutiBefore.startsWith(yrPrefix)) {
      rawNationalCuti.push({
        date: cutiBefore,
        name: `Cuti Bersama Idul Fitri ${hy} H (Estimasi)`,
        shortLabel: "Cuti Lebaran",
        category: "cuti",
        marketingHint: `Awal rangkaian cuti bersama Lebaran ${eidYear}.`,
        isProjection: true,
      });
    }
    if (cutiAfter.startsWith(yrPrefix)) {
      rawNationalCuti.push({
        date: cutiAfter,
        name: `Cuti Bersama Idul Fitri ${hy} H (Estimasi)`,
        shortLabel: "Cuti Lebaran",
        category: "cuti",
        marketingHint: `Perpanjangan libur keluarga Lebaran ${eidYear}.`,
        isProjection: true,
      });
    }
    if (mudikStart.startsWith(yrPrefix)) {
      rawSeasonal.push({
        date: mudikStart,
        endDate: mudikEnd,
        name: `Libur Sekolah & Mudik Lebaran ${eidYear} (Estimasi)`,
        shortLabel: "Libur Lebaran",
        category: "seasonal",
        marketingHint: `Puncak wisata keluarga Lebaran ${eidYear}.`,
        isProjection: true,
      });
    }
    const idulAdha = hijriToIso(hy, 12, 10);
    if (idulAdha.startsWith(yrPrefix)) {
      rawNationalCuti.push({
        date: idulAdha,
        name: `Hari Raya Idul Adha ${hy} H (Estimasi)`,
        shortLabel: "Idul Adha",
        category: "national",
        marketingHint: `Paket liburan keluarga & BBQ tepi pantai Idul Adha ${year}.`,
        isProjection: true,
      });
    }
  }

  // Musim wisata & hari tematik tetap tahunan (bukan hari libur merah).
  const midSchoolStart = thirdMondayOfJuneIso(year);
  rawSeasonal.push(
    {
      date: `${year}-04-21`,
      endDate: `${year}-04-21`,
      name: `Hari Kartini ${year}`,
      shortLabel: "Hari Kartini",
      category: "seasonal",
      marketingHint: `Promo tematik Hari Kartini untuk wellness D'Spa & dining keluarga.`,
    },
    {
      date: midSchoolStart,
      endDate: addIsoDays(midSchoolStart, 27),
      name: `Libur Sekolah Tengah Tahun ${year}`,
      shortLabel: "Libur Sekolah",
      category: "seasonal",
      marketingHint: `Musim liburan keluarga Jabodetabek-Banten ${year}; paket kids club & family suite.`,
    },
    {
      date: `${year}-12-22`,
      endDate: `${year}-12-22`,
      name: `Hari Ibu ${year}`,
      shortLabel: "Hari Ibu",
      category: "seasonal",
      marketingHint: `Paket spesial Hari Ibu untuk D'Spa & santap keluarga Sunset Grill.`,
    },
    {
      date: `${year}-12-18`,
      endDate: `${year + 1}-01-02`,
      name: "Musim Nataru & Libur Sekolah Akhir Tahun",
      shortLabel: "Musim Nataru",
      category: "seasonal",
      marketingHint: `Puncak tahunan ${year}: early bird kamar, Christmas Eve & NYE Gala.`,
    },
  );

  const nationalCuti: IndonesiaCalendarEvent[] = rawNationalCuti.map((e, idx) => ({
    id: `cal:dyn:${e.category}:${e.date}:${idx}`,
    date: e.date,
    endDate: e.endDate ?? e.date,
    name: e.name,
    shortLabel: e.shortLabel,
    category: e.category,
    marketingHint: e.marketingHint,
    isProjection: e.isProjection,
  }));
  const seasonal: IndonesiaCalendarEvent[] = rawSeasonal.map((s, idx) => ({
    id: `cal:dyn:seasonal:${s.date}:${idx}`,
    ...s,
  }));

  const nationalCutiByDate = new Map<string, IndonesiaCalendarEvent[]>();
  for (const ev of nationalCuti) {
    const bucket = nationalCutiByDate.get(ev.date) ?? [];
    bucket.push(ev);
    nationalCutiByDate.set(ev.date, bucket);
  }
  return { nationalCuti, seasonal, nationalCutiByDate };
}

const YEAR_BUCKET_CACHE = new Map<number, YearCalendarBucket>();

// Isi cache untuk tahun terkurasi 2026-2036 sekali di awal.
for (let y = CURATED_MIN_YEAR; y <= CURATED_MAX_YEAR; y++) {
  const prefix = `${y}-`;
  const nationalCuti = ALL_NATIONAL_CUTI_LIST.filter((e) => e.date.startsWith(prefix));
  const seasonal = SEASONAL_LIST.filter((e) => e.date.startsWith(prefix));
  const nationalCutiByDate = new Map<string, IndonesiaCalendarEvent[]>();
  for (const ev of nationalCuti) {
    const list = nationalCutiByDate.get(ev.date) ?? [];
    list.push(ev);
    nationalCutiByDate.set(ev.date, list);
  }
  YEAR_BUCKET_CACHE.set(y, { nationalCuti, seasonal, nationalCutiByDate });
}

function getYearCalendarBucket(year: number): YearCalendarBucket {
  const cached = YEAR_BUCKET_CACHE.get(year);
  if (cached) return cached;
  const generated = generateDynamicYearBucket(year);
  YEAR_BUCKET_CACHE.set(year, generated);
  return generated;
}

function isNationalOrCutiDay(iso: string): boolean {
  const year = Number(iso.slice(0, 4));
  if (!Number.isFinite(year)) return false;
  return getYearCalendarBucket(year).nationalCutiByDate.has(iso);
}

function isOffDayExtended(iso: string): boolean {
  const dow = dayOfWeekUtc(iso);
  if (dow === 0 || dow === 6) return true;
  return isNationalOrCutiDay(iso);
}

const DAY_INFO_CACHE = new Map<string, IndonesiaDayCalendarInfo>();
const LONG_WEEKEND_CACHE = new Map<string, boolean>();
const MAX_DAY_CACHE_ENTRIES = 8_000;

/** True bila tanggal masuk blok hari libur beruntun minimal 3 hari (berlaku untuk tahun mana pun termasuk 2037+). */
export function isLongWeekendDay(iso: string): boolean {
  const cached = LONG_WEEKEND_CACHE.get(iso);
  if (cached !== undefined) return cached;
  let result = false;
  if (isOffDayExtended(iso)) {
    let run = 1;
    for (let k = 1; k <= 8 && isOffDayExtended(addIsoDays(iso, -k)); k++) run++;
    for (let k = 1; k <= 8 && isOffDayExtended(addIsoDays(iso, k)); k++) run++;
    result = run >= 3;
  }
  if (LONG_WEEKEND_CACHE.size >= MAX_DAY_CACHE_ENTRIES) LONG_WEEKEND_CACHE.clear();
  LONG_WEEKEND_CACHE.set(iso, result);
  return result;
}

export interface IndonesiaDayCalendarInfo {
  isNationalHoliday: boolean;
  isCutiBersama: boolean;
  holidayName: string | null;
  isRamadan: boolean;
  isSchoolHoliday: boolean;
}

/**
 * Ringkasan kalender harian cepat untuk fitur musiman & prediksi revenue pada tahun mana pun (2026..2040+).
 */
export function getIndonesiaDayCalendarInfo(iso: string): IndonesiaDayCalendarInfo {
  const cached = DAY_INFO_CACHE.get(iso);
  if (cached) return cached;
  const year = Number(iso.slice(0, 4));
  if (!Number.isFinite(year)) {
    return {
      isNationalHoliday: false,
      isCutiBersama: false,
      holidayName: null,
      isRamadan: false,
      isSchoolHoliday: false,
    };
  }
  const bucket = getYearCalendarBucket(year);
  const dayHolidays = bucket.nationalCutiByDate.get(iso) ?? [];
  const nationalEv = dayHolidays.find((e) => e.category === "national") ?? null;
  const cutiEv = dayHolidays.find((e) => e.category === "cuti") ?? null;

  // Periksa musim dari tahun berjalan dan tahun sebelumnya (untuk rentang Nataru/Ramadhan yang melintasi Des->Jan).
  const prevBucket = getYearCalendarBucket(year - 1);
  let isRamadan = false;
  let isSchoolHoliday = iso >= "2026-01-01" && iso <= "2026-01-04";
  for (const ev of prevBucket.seasonal) {
    if (iso < ev.date || iso > ev.endDate) continue;
    if (/ramadhan/i.test(ev.name)) isRamadan = true;
    if (/libur sekolah|libur lebaran|nataru/i.test(ev.name)) isSchoolHoliday = true;
  }
  for (const ev of bucket.seasonal) {
    if (iso < ev.date || iso > ev.endDate) continue;
    if (/ramadhan/i.test(ev.name)) isRamadan = true;
    if (/libur sekolah|libur lebaran|nataru/i.test(ev.name)) isSchoolHoliday = true;
  }

  const info: IndonesiaDayCalendarInfo = {
    isNationalHoliday: nationalEv !== null,
    isCutiBersama: cutiEv !== null,
    holidayName: nationalEv?.name ?? cutiEv?.name ?? null,
    isRamadan,
    isSchoolHoliday,
  };
  if (DAY_INFO_CACHE.size >= MAX_DAY_CACHE_ENTRIES) DAY_INFO_CACHE.clear();
  DAY_INFO_CACHE.set(iso, info);
  return info;
}

const CATEGORY_PRIORITY: Record<IndonesiaCalendarCategory, number> = {
  national: 0,
  cuti: 1,
  seasonal: 2,
};

/**
 * Mengambil seluruh peristiwa kalender Indonesia (Libur Nasional, Cuti Bersama, dan Musim Wisata)
 * yang bersinggungan dengan rentang `[fromIso, toIso]` untuk tahun mana pun (termasuk 2037+).
 */
export function getIndonesiaCalendarEvents(
  fromIso: string,
  toIso: string,
  enabledCategories?: ReadonlySet<IndonesiaCalendarCategory>,
): IndonesiaCalendarEvent[] {
  const startYear = Number(fromIso.slice(0, 4));
  const endYear = Number(toIso.slice(0, 4));
  if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || endYear < startYear) return [];

  const combined: IndonesiaCalendarEvent[] = [];
  const seenIds = new Set<string>();
  const includeNationalOrCuti =
    !enabledCategories || enabledCategories.has("national") || enabledCategories.has("cuti");
  const includeSeasonal = !enabledCategories || enabledCategories.has("seasonal");

  // Mulai dari startYear - 1 agar rentang lintas tahun (Nataru/Ramadhan Des->Jan) ikut tercakup.
  for (let y = startYear - 1; y <= endYear; y++) {
    const bucket = getYearCalendarBucket(y);
    if (includeNationalOrCuti) {
      for (const ev of bucket.nationalCuti) {
        if (seenIds.has(ev.id)) continue;
        if (enabledCategories && !enabledCategories.has(ev.category)) continue;
        if (ev.endDate >= fromIso && ev.date <= toIso) {
          seenIds.add(ev.id);
          combined.push(ev);
        }
      }
    }
    if (includeSeasonal) {
      for (const ev of bucket.seasonal) {
        if (seenIds.has(ev.id)) continue;
        if (ev.endDate >= fromIso && ev.date <= toIso) {
          seenIds.add(ev.id);
          combined.push(ev);
        }
      }
    }
  }

  return combined.sort((a, b) => {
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
    // Prioritaskan event 1 hari (national/cuti) sebagai primaryEvent agar bar musim tidak menutupi hari libur.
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
