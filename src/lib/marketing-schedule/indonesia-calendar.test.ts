import { describe, expect, it } from "vitest";
import { dayOfWeekUtc } from "@/lib/forecast/calendar-features";
import {
  buildCalendarDayMarkersMap,
  getIndonesiaCalendarEvents,
  getUpcomingIndonesiaMoments,
  isLongWeekendDay,
  type IndonesiaCalendarCategory,
} from "./indonesia-calendar";

describe("indonesia-calendar: libur nasional, cuti bersama, momen komersial, dan musim wisata 2026-2028", () => {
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

  it("menghasilkan momen komersial tahunan termasuk Valentine, Kartini, Hari Ibu, Harbolnas 11.11/12.12, dan Black Friday dinamis", () => {
    const commercial = getIndonesiaCalendarEvents("2026-01-01", "2028-12-31", new Set(["commercial"]));
    expect(commercial.every((e) => e.category === "commercial")).toBe(true);

    for (const year of [2026, 2027, 2028]) {
      const y = String(year);
      expect(commercial.some((e) => e.date === `${y}-02-14` && /valentine/i.test(e.name)), `valentine ${y}`).toBe(true);
      expect(commercial.some((e) => e.date === `${y}-04-21` && /kartini/i.test(e.name)), `kartini ${y}`).toBe(true);
      expect(commercial.some((e) => e.date === `${y}-11-11` && /11\.11/i.test(e.name)), `11.11 ${y}`).toBe(true);
      expect(commercial.some((e) => e.date === `${y}-12-12` && /12\.12/i.test(e.name)), `12.12 ${y}`).toBe(true);
      expect(commercial.some((e) => e.date === `${y}-12-22` && /hari ibu/i.test(e.name)), `hari ibu ${y}`).toBe(true);

      const bf = commercial.find((e) => e.id === `cal:${y}:black-friday`);
      expect(bf, `black friday ${y}`).toBeDefined();
      expect(bf!.date.startsWith(`${y}-11-`)).toBe(true);
      expect(dayOfWeekUtc(bf!.date)).toBe(5); // Jumat
      const dayOfMonth = Number(bf!.date.slice(8, 10));
      expect(dayOfMonth).toBeGreaterThanOrEqual(22);
      expect(dayOfMonth).toBeLessThanOrEqual(28);
    }

    // Verifikasi tanggal spesifik Jumat ke-4 November 2026-2028
    expect(commercial.find((e) => e.id === "cal:2026:black-friday")?.date).toBe("2026-11-27");
    expect(commercial.find((e) => e.id === "cal:2027:black-friday")?.date).toBe("2027-11-26");
    expect(commercial.find((e) => e.id === "cal:2028:black-friday")?.date).toBe("2028-11-24");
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

    // Filter khusus kategori commercial tidak menyertakan national/cuti/seasonal dan tidak menandai isLongWeekend
    const commercialOnly: ReadonlySet<IndonesiaCalendarCategory> = new Set(["commercial"]);
    const febMarkers = buildCalendarDayMarkersMap("2026-02-14", "2026-02-18", commercialOnly);
    expect(febMarkers.get("2026-02-14")?.primaryEvent?.shortLabel).toBe("Valentine");
    expect(febMarkers.get("2026-02-17")?.events).toHaveLength(0);
    for (const marker of febMarkers.values()) {
      expect(marker.isLongWeekend, marker.iso).toBe(false);
    }

    const marCommercialMarkers = buildCalendarDayMarkersMap("2026-03-18", "2026-03-22", commercialOnly);
    expect(marCommercialMarkers.get("2026-03-19")?.isLongWeekend).toBe(false);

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

  it("memuat momen komersial lengkap (Hari Ibu 12-22, Hari Ayah 11-12, Hari Jadi Banten 10-04, tanggal kembar, hingga tahun 2040)", () => {
    const commercial2026 = getIndonesiaCalendarEvents("2026-01-01", "2026-12-31", new Set(["commercial"]));
    const byMmdd = new Map<string, string[]>();
    for (const ev of commercial2026) {
      const mmdd = ev.date.slice(5);
      const list = byMmdd.get(mmdd) ?? [];
      list.push(ev.name);
      byMmdd.set(mmdd, list);
    }

    const requiredMmdd: Array<[string, RegExp]> = [
      ["02-02", /2\.2/i],
      ["02-14", /valentine/i],
      ["03-03", /3\.3/i],
      ["03-08", /perempuan/i],
      ["04-04", /4\.4/i],
      ["04-21", /kartini/i],
      ["04-22", /bumi/i],
      ["05-02", /pendidikan/i],
      ["05-05", /5\.5/i],
      ["05-20", /kebangkitan/i],
      ["06-05", /lingkungan/i],
      ["06-06", /6\.6/i],
      ["06-21", /yoga/i],
      ["07-07", /7\.7/i],
      ["07-23", /anak/i],
      ["08-08", /8\.8/i],
      ["08-14", /pramuka/i],
      ["09-04", /pelanggan/i],
      ["09-09", /9\.9/i],
      ["09-27", /pariwisata/i],
      ["10-01", /kopi/i],
      ["10-02", /batik/i],
      ["10-04", /banten/i],
      ["10-10", /10\.10/i],
      ["10-22", /santri/i],
      ["10-28", /sumpah pemuda/i],
      ["10-31", /halloween/i],
      ["11-10", /pahlawan/i],
      ["11-11", /11\.11/i],
      ["11-12", /ayah/i],
      ["11-25", /guru/i],
      ["12-12", /12\.12/i],
      ["12-22", /hari ibu/i],
      ["12-26", /boxing day|pasca natal/i],
      ["12-31", /malam tahun baru/i],
    ];
    for (const [mmdd, pattern] of requiredMmdd) {
      const names = byMmdd.get(mmdd) ?? [];
      expect(names.some((n) => pattern.test(n)), `${mmdd} -> ${pattern}`).toBe(true);
    }

    // Batas tahun getIndonesiaCalendarEvents mendukung penuh 2025 s.d. 2040
    const year2025 = getIndonesiaCalendarEvents("2025-12-22", "2025-12-22", new Set(["commercial"]));
    expect(year2025.some((e) => e.date === "2025-12-22" && /hari ibu/i.test(e.name))).toBe(true);
    const year2040 = getIndonesiaCalendarEvents("2040-12-22", "2040-12-22", new Set(["commercial"]));
    expect(year2040.some((e) => e.date === "2040-12-22" && /hari ibu/i.test(e.name))).toBe(true);
  });
});
