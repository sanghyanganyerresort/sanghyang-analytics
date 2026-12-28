import { describe, expect, it } from "vitest";
import {
  buildCalendarDayMarkersMap,
  getIndonesiaCalendarEvents,
  getUpcomingIndonesiaMoments,
  isLongWeekendDay,
  type IndonesiaCalendarCategory,
} from "./indonesia-calendar";

describe("indonesia-calendar: libur nasional, cuti bersama, dan musim wisata 2026-2036 (bebas momen e-commerce)", () => {
  it("memuat hari libur nasional inti 2026-2028 (Idul Fitri, Nyepi, Imlek, 17 Agustus, Natal) beserta penanda proyeksi 2028", () => {
    const events = getIndonesiaCalendarEvents("2026-01-01", "2028-12-31", new Set(["national"]));
    const byDate = new Map<string, typeof events>();
    for (const ev of events) {
      const list = byDate.get(ev.date) ?? [];
      list.push(ev);
      byDate.set(ev.date, list);
    }

    // Idul Fitri 2026, 2027, 2028
    expect(byDate.get("2026-03-21")?.some((e) => /idul fitri/i.test(e.name))).toBe(true);
    expect(byDate.get("2026-03-22")?.some((e) => /idul fitri/i.test(e.name))).toBe(true);
    expect(byDate.get("2027-03-10")?.some((e) => /idul fitri/i.test(e.name))).toBe(true);
    expect(byDate.get("2027-03-11")?.some((e) => /idul fitri/i.test(e.name))).toBe(true);
    const lebaran2028 = byDate.get("2028-02-26")?.find((e) => /idul fitri/i.test(e.name));
    expect(lebaran2028).toBeDefined();
    expect(lebaran2028?.isProjection).toBe(true);

    // Nyepi & Imlek 2026-2028
    expect(byDate.get("2026-03-19")?.some((e) => /nyepi/i.test(e.name))).toBe(true);
    expect(byDate.get("2027-03-09")?.some((e) => /nyepi/i.test(e.name))).toBe(true);
    expect(byDate.get("2028-03-26")?.some((e) => /nyepi/i.test(e.name) && e.isProjection)).toBe(true);
    expect(byDate.get("2026-02-17")?.some((e) => /imlek/i.test(e.name))).toBe(true);
    expect(byDate.get("2027-02-06")?.some((e) => /imlek/i.test(e.name))).toBe(true);
    expect(byDate.get("2028-01-26")?.some((e) => /imlek/i.test(e.name) && e.isProjection)).toBe(true);

    // Hari tetap 17 Agustus & Natal 2026-2028
    for (const year of ["2026", "2027", "2028"]) {
      expect(byDate.get(`${year}-08-17`)?.some((e) => /kemerdekaan/i.test(e.name)), `${year}-08-17`).toBe(true);
      expect(byDate.get(`${year}-12-25`)?.some((e) => /natal/i.test(e.name)), `${year}-12-25`).toBe(true);
    }
  });

  it("memuat Cuti Bersama 2026-2027 secara akurat", () => {
    const cuti = getIndonesiaCalendarEvents("2026-01-01", "2027-12-31", new Set(["cuti"]));
    const dates = new Set(cuti.map((e) => e.date));
    for (const expected of [
      "2026-02-16",
      "2026-03-18",
      "2026-03-20",
      "2026-03-23",
      "2026-03-24",
      "2026-05-15",
      "2026-05-28",
      "2026-12-24",
      "2027-03-08",
      "2027-03-12",
      "2027-12-24",
    ]) {
      expect(dates.has(expected), expected).toBe(true);
    }
    expect(cuti.every((e) => e.category === "cuti")).toBe(true);
  });

  it("tidak menyertakan tanggal kembar e-commerce (1.1, 2.2, 3.3 .. 12.12, Harbolnas, Black Friday) maupun kategori Momen Marketing", () => {
    const allEvents = getIndonesiaCalendarEvents("2026-01-01", "2036-12-31");
    expect(allEvents.length).toBeGreaterThan(0);

    const allowedCategories = new Set<IndonesiaCalendarCategory>(["national", "cuti", "seasonal"]);
    for (const ev of allEvents) {
      expect(allowedCategories.has(ev.category), `${ev.id} (${ev.category})`).toBe(true);
      expect(ev.name).not.toMatch(/\b(?:1\.1|2\.2|3\.3|4\.4|5\.5|6\.6|7\.7|8\.8|9\.9|10\.10|11\.11|12\.12|harbolnas|black\s*friday|tanggal\s*kembar)\b/i);
      expect(ev.shortLabel).not.toMatch(/\b(?:1\.1|2\.2|3\.3|4\.4|5\.5|6\.6|7\.7|8\.8|9\.9|10\.10|11\.11|12\.12|sale)\b/i);
      expect(ev.marketingHint).not.toMatch(/\b(?:promo\s*10\.10|harbolnas\s*12\.12)\b/i);
    }
  });

  it("memuat rentang musiman Ramadhan, Libur Sekolah, dan Musim Nataru 2026-2028", () => {
    const seasonal = getIndonesiaCalendarEvents("2026-01-01", "2028-12-31", new Set(["seasonal"]));
    expect(seasonal.some((e) => e.date === "2026-02-18" && e.endDate === "2026-03-20" && /ramadhan/i.test(e.name))).toBe(
      true,
    );
    expect(
      seasonal.some((e) => e.date === "2026-06-15" && e.endDate === "2026-07-12" && /libur sekolah/i.test(e.name)),
    ).toBe(true);
    expect(seasonal.some((e) => e.date === "2026-12-18" && e.endDate === "2027-01-03" && /nataru/i.test(e.name))).toBe(
      true,
    );
    expect(seasonal.some((e) => e.date === "2027-02-08" && e.endDate === "2027-03-09" && /ramadhan/i.test(e.name))).toBe(
      true,
    );
    expect(seasonal.some((e) => e.date === "2028-01-28" && /ramadhan/i.test(e.name) && e.isProjection)).toBe(true);
  });

  it("mendeteksi Long Weekend (>= 3 hari libur beruntun) dan membedakannya dari akhir pekan biasa", () => {
    // 16 Jan 2026 (Jumat Isra Mikraj) + 17-18 Jan (Sabtu-Minggu) -> 3 hari
    expect(isLongWeekendDay("2026-01-16")).toBe(true);
    expect(isLongWeekendDay("2026-01-17")).toBe(true);
    expect(isLongWeekendDay("2026-01-18")).toBe(true);

    // 17 Agu 2026 (Senin HUT RI) + 15-16 Agu (Sabtu-Minggu) -> 3 hari
    expect(isLongWeekendDay("2026-08-15")).toBe(true);
    expect(isLongWeekendDay("2026-08-17")).toBe(true);

    // Rangkaian Nyepi-Lebaran 2026
    expect(isLongWeekendDay("2026-03-21")).toBe(true);

    // Hari kerja biasa & akhir pekan biasa (hanya 2 hari)
    expect(isLongWeekendDay("2026-04-08")).toBe(false);
    expect(isLongWeekendDay("2026-04-11")).toBe(false);
    expect(isLongWeekendDay("2026-04-12")).toBe(false);
  });

  it("membangun peta penanda harian dengan prioritas libur nasional di atas rentang musiman dan menghormati filter kategori", () => {
    const markers = buildCalendarDayMarkersMap("2026-03-18", "2026-03-22");
    expect(markers.size).toBe(5);

    // 19 Mar 2026: Nyepi (national) bertumpuk dengan Ramadhan & Libur Lebaran (seasonal) -> primaryEvent harus Nyepi
    const nyepiDay = markers.get("2026-03-19");
    expect(nyepiDay).toBeDefined();
    expect(nyepiDay!.primaryEvent?.category).toBe("national");
    expect(nyepiDay!.primaryEvent?.shortLabel).toBe("Nyepi");
    expect(nyepiDay!.events.some((e) => e.category === "seasonal")).toBe(true);
    expect(nyepiDay!.isLongWeekend).toBe(true);

    // Filter khusus kategori seasonal tidak menyertakan national/cuti dan tidak menandai isLongWeekend
    const seasonalOnly: ReadonlySet<IndonesiaCalendarCategory> = new Set(["seasonal"]);
    const marSeasonalMarkers = buildCalendarDayMarkersMap("2026-03-18", "2026-03-22", seasonalOnly);
    expect(marSeasonalMarkers.get("2026-03-19")?.primaryEvent?.category).toBe("seasonal");
    for (const marker of marSeasonalMarkers.values()) {
      expect(marker.isLongWeekend, marker.iso).toBe(false);
    }

    // getUpcomingIndonesiaMoments hanya mengembalikan event yang masih berlangsung / akan datang
    const upcoming = getUpcomingIndonesiaMoments("2026-08-01", 30, new Set(["national"]));
    expect(upcoming.map((e) => e.date)).toEqual(["2026-08-17", "2026-08-25"]);
  });

  it("mencakup penuh 11 tahun kalender 2026-2036 (libur nasional, cuti bersama, musim wisata, dan penanda isProjection 2028-2036)", () => {
    const all10Yr = getIndonesiaCalendarEvents("2026-01-01", "2036-12-31");
    const national = all10Yr.filter((e) => e.category === "national");
    const cuti = all10Yr.filter((e) => e.category === "cuti");
    const seasonal = all10Yr.filter((e) => e.category === "seasonal");

    for (let y = 2026; y <= 2036; y++) {
      const ys = String(y);
      const yrNat = national.filter((e) => e.date.startsWith(`${ys}-`));
      // Setiap tahun wajib memiliki libur tetap (Tahun Baru, Hari Buruh, Pancasila, HUT RI, Natal)
      // plus hari raya astronomi/keagamaan (Jumat Agung, Paskah, Kenaikan, Imlek, Nyepi, Waisak, Idul Fitri/Adha/Muharram/Maulid).
      expect(yrNat.some((e) => e.date === `${ys}-01-01`), `Tahun Baru ${ys}`).toBe(true);
      expect(yrNat.some((e) => e.date === `${ys}-05-01`), `Hari Buruh ${ys}`).toBe(true);
      expect(yrNat.some((e) => e.date === `${ys}-06-01`), `Pancasila ${ys}`).toBe(true);
      expect(yrNat.some((e) => e.date === `${ys}-08-17` && e.name.includes(`ke-${y - 1945}`)), `HUT RI ${ys}`).toBe(
        true,
      );
      expect(yrNat.some((e) => e.date === `${ys}-12-25`), `Natal ${ys}`).toBe(true);
      expect(yrNat.some((e) => /jumat agung/i.test(e.name)), `Jumat Agung ${ys}`).toBe(true);
      expect(yrNat.some((e) => /paskah/i.test(e.name)), `Paskah ${ys}`).toBe(true);
      expect(yrNat.some((e) => /kenaikan/i.test(e.name)), `Kenaikan ${ys}`).toBe(true);
      expect(yrNat.some((e) => /imlek/i.test(e.name)), `Imlek ${ys}`).toBe(true);
      expect(yrNat.some((e) => /nyepi/i.test(e.name)), `Nyepi ${ys}`).toBe(true);
      expect(yrNat.some((e) => /waisak/i.test(e.name)), `Waisak ${ys}`).toBe(true);
      expect(yrNat.some((e) => /idul fitri/i.test(e.name)), `Idul Fitri ${ys}`).toBe(true);
      expect(yrNat.some((e) => /idul adha/i.test(e.name)), `Idul Adha ${ys}`).toBe(true);
      expect(yrNat.some((e) => /muharram/i.test(e.name)), `1 Muharram ${ys}`).toBe(true);
      expect(yrNat.some((e) => /maulid/i.test(e.name)), `Maulid ${ys}`).toBe(true);

      // Setiap tahun wajib memiliki cuti bersama dan musim wisata (Libur Sekolah & Nataru)
      expect(cuti.some((e) => e.date.startsWith(`${ys}-`)), `Cuti Bersama ${ys}`).toBe(true);
      expect(
        seasonal.some((e) => e.date.startsWith(`${ys}-`) && /libur sekolah/i.test(e.name)),
        `Libur Sekolah ${ys}`,
      ).toBe(true);
      expect(
        seasonal.some((e) => e.date.startsWith(`${ys}-`) && /nataru/i.test(e.name)),
        `Nataru ${ys}`,
      ).toBe(true);

      // Hari lunar/Hijriah/Saka tahun 2028-2036 wajib ditandai isProjection: true
      if (y >= 2028) {
        const lunarEvents = yrNat.filter((e) =>
          /(imlek|nyepi|idul fitri|idul adha|waisak|muharram|maulid|isra mikraj)/i.test(e.name),
        );
        expect(lunarEvents.length, `lunar events ${ys}`).toBeGreaterThanOrEqual(7);
        expect(lunarEvents.every((e) => e.isProjection === true), `projection flag ${ys}`).toBe(true);

        // Hari tetap Masehi (17 Agu, 25 Des) & Paskah Gregorian bukan proyeksi lunar
        const fixedEvents = yrNat.filter((e) => e.date === `${ys}-08-17` || e.date === `${ys}-12-25`);
        expect(fixedEvents.every((e) => !e.isProjection), `fixed flag ${ys}`).toBe(true);
      }
    }

    // Verifikasi fenomena astronomi nyata:
    // - Paskah 2030 = 2030-04-21, Jumat Agung = 2030-04-19, Kenaikan = 2030-05-30
    expect(national.some((e) => e.date === "2030-04-19" && /jumat agung/i.test(e.name))).toBe(true);
    expect(national.some((e) => e.date === "2030-04-21" && /paskah/i.test(e.name))).toBe(true);
    expect(national.some((e) => e.date === "2030-05-30" && /kenaikan/i.test(e.name))).toBe(true);
    // - Tahun 2033 memiliki 2 Idul Fitri (Januari 1454 H & Desember 1455 H)
    const lebaran2033 = national.filter((e) => e.date.startsWith("2033-") && /idul fitri.*hari 1/i.test(e.name));
    expect(lebaran2033).toHaveLength(2);
    // - Tahun 2036 kabisat: 1 Muharram 1458 H pada 2036-02-29
    expect(national.some((e) => e.date === "2036-02-29" && /muharram/i.test(e.name))).toBe(true);
  });
});
