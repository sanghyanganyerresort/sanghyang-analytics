import { describe, expect, it } from "vitest";
import {
  extractPromoOffersFromCaption,
  isEventRecapOrGroupPost,
  matchPromoMenus,
  parseEventDateRange,
  parsePromoDateRange,
  pickEventTitle,
  reconcileOwnPromos,
  shouldPruneStoredInstagramPost,
  type OutletCatalogMenu,
} from "./outlet-promo-parse";
import type { OwnPromoRow } from "./outlet-promo-audit";

describe("parsePromoDateRange", () => {
  it("membaca rentang tanggal satu bulan dalam Bahasa Indonesia (Periode 21–30 November 2026)", () => {
    expect(
      parsePromoDateRange(
        "All item Disc 20% + Free Cocktail untuk Martell.\n🗓 Periode 21–30 November 2026\nKhusus 21+.",
        "2026-11-25",
      ),
    ).toEqual({ from: "2026-11-21", to: "2026-11-30", basis: "tertulis" });
  });

  it("membaca rentang lintas bulan dan lintas tahun", () => {
    expect(parsePromoDateRange("Berlaku 25 Nov – 5 Des 2026 di Sunset Grill", "2026-11-24")).toEqual({
      from: "2026-11-25",
      to: "2026-12-05",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Promo akhir tahun 28 Desember 2026 s/d 3 Januari 2027", "2026-12-20")).toEqual({
      from: "2026-12-28",
      to: "2027-01-03",
      basis: "tertulis",
    });
  });

  it("membaca tanggal batas akhir (berlaku sampai / valid until)", () => {
    expect(parsePromoDateRange("Promo berlaku s/d 30 November 2026", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Valid until 15 Dec 2026", "2026-12-02")).toEqual({
      from: "2026-12-02",
      to: "2026-12-15",
      basis: "tertulis",
    });
  });

  it("membaca promo spesial bulan berjalan (Spesial November) dari tanggal tayang sampai akhir bulan", () => {
    expect(
      parsePromoDateRange("Promo Special November: 30% OFF untuk Aquamedic di d’Spa Hotspring.", "2026-11-21"),
    ).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
  });

  it("tidak salah membaca nomor WA (0811-9011-600), jam (21.00 - 03.00), atau usia (21+)", () => {
    expect(
      parsePromoDateRange("Booking WA 0811-9011-600. Open 21.00 - 03.00. Khusus 21+. Diskon 20% Sop Buntut.", "2026-11-25"),
    ).toBeNull();
  });

  it("tidak salah membaca nama menu atau kata umum sebagai bulan (Martell, dessert, Maranggi, sehingga, USD)", () => {
    expect(parsePromoDateRange("Khusus 2 Martell untuk member", "2026-11-25")).toBeNull();
    expect(parsePromoDateRange("Hanya 2 dessert gratis teh", "2026-11-25")).toBeNull();
    expect(parsePromoDateRange("Beli 1-2 Maranggi hemat 20%", "2026-11-25")).toBeNull();
    expect(parsePromoDateRange("sehingga 5 seporsi lebih hemat", "2026-11-25")).toBeNull();
    expect(parsePromoDateRange("Harga mulai USD 10 Maret promo", "2026-11-25")).toBeNull();
    expect(parsePromoDateRange("Berlaku 21 November 2026 s/d selesai", "2026-11-21")).toBeNull();
  });

  it("membaca Promo November dan format Bahasa Inggris (Nov 21-30, 2026; Valid until November 30, 2026)", () => {
    expect(parsePromoDateRange("Promo November di Sunset Grill", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Valid Nov 21-30, 2026", "2026-11-25")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Valid Nov 25 - Dec 5, 2026", "2026-11-25")).toEqual({
      from: "2026-11-25",
      to: "2026-12-05",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Valid until November 30, 2026", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
  });

  it("membaca tagar dan frasa promo bulanan (#promonovember, Special Promo November, Khusus/Selama/Berlaku) sampai akhir bulan", () => {
    expect(
      parsePromoDateRange(
        "Hari ini, semua varian Lobster gratis 2 Mocktails, dan semua varian Crab diskon 20%.\n#SunsetGrillSeafood #LobsterLovers #CrabLovers #promonovember",
        "2026-11-21",
      ),
    ).toEqual({ from: "2026-11-21", to: "2026-11-30", basis: "tertulis" });

    expect(parsePromoDateRange("#promonovember", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("SPECIAL PROMO NOVEMBER", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Khusus November diskon 20%", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Selama bulan November gratis mocktail", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Berlaku November di Sunset Grill", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Berlaku sampai akhir November", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Diskon 15% #specialpromonovember #SunsetGrill", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
    expect(parsePromoDateRange("Diskon 15% #novemberpromo", "2026-11-21")).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
  });

  it("mendukung seluruh 12 bulan ID/EN, mulai tanggal 1 bila tayang di bulan sebelumnya, dan tahun kabisat Februari", () => {
    const cases: Array<[string, string, string, string]> = [
      ["#promojanuari", "2026-12-28", "2027-01-01", "2027-01-31"],
      ["#promofebruari", "2026-02-05", "2026-02-05", "2026-02-28"],
      ["Promo Februari 2028", "2028-01-25", "2028-02-01", "2028-02-29"],
      ["#promofeb2028", "2028-02-10", "2028-02-10", "2028-02-29"],
      ["Special Promo March", "2026-03-04", "2026-03-04", "2026-03-31"],
      ["Khusus April", "2026-03-29", "2026-04-01", "2026-04-30"],
      ["#promomei", "2026-05-02", "2026-05-02", "2026-05-31"],
      ["Selama June", "2026-06-01", "2026-06-01", "2026-06-30"],
      ["Berlaku Juli", "2026-07-10", "2026-07-10", "2026-07-31"],
      ["#promoagustus", "2026-08-03", "2026-08-03", "2026-08-31"],
      ["#promoaugust", "2026-07-30", "2026-08-01", "2026-08-31"],
      ["Promo September", "2026-09-12", "2026-09-12", "2026-09-30"],
      ["#promooktober", "2026-10-05", "2026-10-05", "2026-10-31"],
      ["#promonovember", "2026-10-28", "2026-11-01", "2026-11-30"],
      ["#promodesember", "2026-12-01", "2026-12-01", "2026-12-31"],
      ["Special Promo December", "2026-11-29", "2026-12-01", "2026-12-31"],
    ];
    for (const [input, refDay, from, to] of cases) {
      expect(parsePromoDateRange(input, refDay), input).toEqual({ from, to, basis: "tertulis" });
    }
  });

  it("memprioritaskan tanggal eksplisit di atas tagar bulan dan menolak tagar palsu (#promomarketing, #promodesign, #novembervibes)", () => {
    expect(
      parsePromoDateRange("Periode 21–25 November 2026 diskon 20% #promonovember", "2026-11-21"),
    ).toEqual({ from: "2026-11-21", to: "2026-11-25", basis: "tertulis" });
    expect(parsePromoDateRange("Diskon 20% #promomarketing #promodesign #promojungle", "2026-11-21")).toBeNull();
    expect(parsePromoDateRange("Senja indah di pantai #november #novembervibes", "2026-11-21")).toBeNull();
  });
});

describe("extractPromoOffersFromCaption", () => {
  it("memecah takarir multi-slide Instagram @sanghyangresort 25 Nov menjadi 2 promo member dengan periode 21–30 Nov 2026", () => {
    const caption = [
      "Rayakan malam dengan pilihan terbaik 🥂🐉",
      "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan.",
      "",
      "✨ Valid for members",
      "🗓 Periode 21–30 November 2026",
      "Khusus 21+. Please drink responsibly.",
      "",
      "#DragonBeachClub #MemberPromo #sanghyangresort",
      "",
      "Satu botol, dua kali nikmat 🍾",
      "All item Disc 10% + Free Cocktail untuk Grey Goose, Chivas 12 & Herradura",
      "",
      "✨ Valid for members",
      "🗓 Periode 21–30 November 2026",
      "Khusus 21+. Please drink responsibly.",
      "",
      "#DragonBeachClub #Martell #ChivasRegal #memberpromo",
    ].join("\n");

    const offers = extractPromoOffersFromCaption(caption, "sanghyangresort", "2026-11-25");
    expect(offers).toHaveLength(2);
    expect(offers[0]).toMatchObject({
      outlet: "dragon-beach-club",
      start: "2026-11-21",
      end: "2026-11-30",
    });
    expect(offers[0].title).toContain("Disc 20%");
    expect(offers[0].title).toContain("Martell");
    expect(offers[1]).toMatchObject({
      outlet: "dragon-beach-club",
      start: "2026-11-21",
      end: "2026-11-30",
    });
    expect(offers[1].title).toContain("Disc 10%");
    expect(offers[1].title).toContain("Grey Goose");
  });

  it("memecah takarir multi-slide Sunset Grill 21 Nov menjadi 3 promo terpisah", () => {
    const caption = [
      "Seafood segar dengan bumbu spesial kami 🦞🦀",
      "Hari ini, semua varian Lobster gratis 2 Mocktails, dan semua varian Crab diskon 20%. Ajak keluarga!",
      "#SunsetGrillSeafood #LobsterLovers #CrabLovers #promonovember",
      "",
      "Manis dulu, segar kemudian 🍰🍹",
      "Spesial November, Buy 2 Disc 20% untuk semua varian dessert dan cocktails di Sunset Grill Seafood.",
      "#SunsetGrillSeafood #PromoNovember",
      "",
      "Pesan, dapat bonus! 🍕🦪",
      "Hari ini, pesan Pizza Banten gratis Es Kopi Sunset, dan pesan Kerang Gabrugan gratis 3 Ice Tea.",
      "#SunsetGrillSeafood #PizzaBanten #KerangGabrugan #promonovember",
    ].join("\n");

    const offers = extractPromoOffersFromCaption(caption, "sanghyangresort", "2026-11-21");
    expect(offers).toHaveLength(3);
    expect(offers.every((o) => o.outlet === "sunset-grill")).toBe(true);
    expect(offers[0].title).toContain("Lobster");
    expect(offers[0].start).toBe("2026-11-21");
    expect(offers[0].end).toBe("2026-11-30");
    expect(offers[1].title).toContain("dessert dan cocktails");
    expect(offers[1].end).toBe("2026-11-30");
    expect(offers[2].title).toContain("Pizza Banten");
    expect(offers[2].start).toBe("2026-11-21");
    expect(offers[2].end).toBe("2026-11-30");
  });

  it("membaca periode bulan dari teks alternatif/OCR thumbnail bila takarir tidak mencantumkan periode", () => {
    const caption =
      "Hari ini, semua varian Lobster gratis 2 Mocktails, dan semua varian Crab diskon 20% di Sunset Grill.\n@sunsetgrillsanghyang #SunsetGrillSeafood";
    const altText =
      "Photo by Sanghyang Indah Spa Resort on November 21, 2026. May be an image of food and text that says 'SPECIAL PROMO NOVEMBER'.";
    const offers = extractPromoOffersFromCaption(caption, "sunsetgrillsanghyang", "2026-11-21", undefined, altText);
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      outlet: "sunset-grill",
      start: "2026-11-21",
      end: "2026-11-30",
    });
  });
});

describe("parseEventDateRange, isEventRecapOrGroupPost, pickEventTitle", () => {
  it("mengurai tanggal hari-H event sebenarnya dari takarir (bukan rentang dari tanggal tayang teaser)", () => {
    const djMirella = [
      "🔥🌴 DRAGON BEACH CLUB! 🌴🔥",
      "Bersiaplah untuk bergoyang bersama penampilan spesial dari DJ MIRELLA yang siap membakar suasana sepanjang malam! 🎧🔥",
      "📅 Jumat, 6 November 2026",
      "⏰ 21.00 – 03.00 WIB",
      "📍 Dragon Beach Club",
    ].join("\n");
    expect(parseEventDateRange(djMirella, "2026-11-01", "2026-11-06")).toEqual({
      from: "2026-11-06",
      to: "2026-11-06",
      basis: "tertulis",
    });

    const rainyParty = "Rainy party with @dj_bebyjulia0\nHujannya diluar kok pipinya yang basahh\n\nFriday, 27 November 2026\n21.00 - Topple\n@dragonbeachclub";
    expect(parseEventDateRange(rainyParty, "2026-11-21", "2026-11-27")).toEqual({
      from: "2026-11-27",
      to: "2026-11-27",
      basis: "tertulis",
    });

    const endOfSummer = "END OF SUMMER: A-SIDE\nDate: 13 November\nLocation: Sunset Grill Sanghyang\nTime: 16.30 till WET\nFREE ENTRY!";
    expect(parseEventDateRange(endOfSummer, "2026-11-10", null)).toEqual({
      from: "2026-11-13",
      to: "2026-11-13",
      basis: "tertulis",
    });

    const djAiko = "🎧 DJ AIKO\n🗓 9 Oktober 2026\n🕘 21.00 – 03.00\n📍 Dragon Beach Club";
    expect(parseEventDateRange(djAiko, "2026-10-01", "2026-10-09")).toEqual({
      from: "2026-10-09",
      to: "2026-10-09",
      basis: "tertulis",
    });

    const weekendLive = "Weekend makin seru! Live music dari band dan beat seru dari DJ! 📅 Sabtu & Minggu | 24–25 🕒 15.00–23.00 WIB 📍 Sunset Grill";
    expect(parseEventDateRange(weekendLive, "2026-10-23", null)).toEqual({
      from: "2026-10-24",
      to: "2026-10-25",
      basis: "tertulis",
    });

    // Memakai explicitEndsAt bila takarir tidak mengulang tanggalnya.
    expect(parseEventDateRange("Special Guest DJ malam Jumat di Dragon Beach Club!", "2026-11-01", "2026-11-06")).toEqual({
      from: "2026-11-06",
      to: "2026-11-06",
      basis: "tertulis",
    });

    // Teaser tanpa tanggal dan tanpa explicitEndsAt tidak boleh masuk sebagai event terjadwal.
    expect(parseEventDateRange("Yuk Halloween di Sunset Grill. #anyerbeach", "2026-10-29", null)).toBeNull();
    expect(parseEventDateRange("Save the date!!!! kita bakal seru - seruan bareng @tipshit.id\nEND OF SUMMER: A - SIDE", "2026-11-12", null)).toBeNull();
  });

  it("menolak recap, ucapan terima kasih rombongan, welcome PT, dan ulang tahun", () => {
    expect(isEventRecapOrGroupPost("🔥 RECAP MOMENTS WITH FDJ AIKO 🎧✨ Thank you for bringing the vibes")).toBe(true);
    expect(isEventRecapOrGroupPost("Terimakasih PT.JMP telah berkunjung dan bersenang senang bersama kami")).toBe(true);
    expect(isEventRecapOrGroupPost("Welcome PT. Hon Chuan Indonesia @honchuan.indonesia ✨")).toBe(true);
    expect(isEventRecapOrGroupPost("Building stronger teams. Terima kasih Kimia Farma UB Cilegon telah mempercayakan momen kebersamaannya")).toBe(true);
    expect(isEventRecapOrGroupPost("Eat together, laugh together, make memories together!")).toBe(true);
    expect(isEventRecapOrGroupPost("Lunch Group EO Wanderis Indonesia✨")).toBe(true);
    expect(isEventRecapOrGroupPost("Keseruan minggu pagi ini di Kids Event Color Splash")).toBe(true);
    expect(isEventRecapOrGroupPost("Keseruan acara Black Party di Sunset Grill")).toBe(true);
    expect(isEventRecapOrGroupPost("Happy Birthday untuk tamu spesial kami")).toBe(true);

    expect(isEventRecapOrGroupPost("Penampilan spesial dari DJ MIRELLA! 📅 Jumat, 6 November 2026")).toBe(false);
    expect(isEventRecapOrGroupPost("Rainy party with @dj_bebyjulia0\nFriday, 27 November 2026")).toBe(false);
    expect(isEventRecapOrGroupPost("END OF SUMMER: A-SIDE\nDate: 13 November\nLocation: Sunset Grill Sanghyang")).toBe(false);
  });

  it("memilih judul event yang informatif (menyebut DJ / nama acara, bukan sekadar nama outlet)", () => {
    const djMirella = [
      "🔥🌴 DRAGON BEACH CLUB! 🌴🔥",
      "Saatnya menikmati malam dengan musik terbaik!",
      "Bersiaplah untuk bergoyang bersama penampilan spesial dari DJ MIRELLA yang siap membakar suasana sepanjang malam! 🎧🔥",
      "📅 Jumat, 6 November 2026",
    ].join("\n");
    expect(pickEventTitle(djMirella)).toBe("Penampilan spesial DJ MIRELLA");

    expect(pickEventTitle("Rainy party with @dj_bebyjulia0\nHujannya diluar\nFriday, 27 November 2026")).toBe("Rainy party with @dj_bebyjulia0");
    expect(
      pickEventTitle("Closing out the season with good vibrations!\n\nEND OF SUMMER: A-SIDE\nFree entry, good music\nDate: 13 November"),
    ).toBe("END OF SUMMER: A-SIDE");
  });
});

describe("reconcileOwnPromos", () => {
  const row = (over: Partial<OwnPromoRow>): OwnPromoRow => ({
    id: "p1",
    outlet: "dragon-beach-club",
    entryKind: "promo",
    title: "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan.",
    body: "Valid for members\nPeriode 21–30 November 2026\n#DragonBeachClub #MemberPromo",
    source: "Instagram (Meta)",
    url: "https://www.instagram.com/p/DgKgACjEmV5/",
    origin: "postingan",
    start: "2026-11-21",
    end: "2026-11-30",
    firstSeen: "2026-11-25",
    lastSeen: "2026-11-25",
    ...over,
  });

  it("mendeduplikasi beberapa postingan teaser untuk event yang sama pada outlet & tanggal yang sama", () => {
    const dbTeaser = row({
      id: "bcc8bfce",
      entryKind: "event",
      source: "Instagram",
      title: "Rainy party with @dj_bebyjulia0",
      body: "Rainy party with @dj_bebyjulia0\nFriday, 27 November 2026\n@dragonbeachclub",
      url: "https://www.instagram.com/sanghyangresort/reel/DgAA8cYSZib/",
      start: "2026-11-27",
      end: "2026-11-27",
      firstSeen: "2026-11-21",
      lastSeen: "2026-11-25",
    });
    const metaTeaser = row({
      id: "meta:18036187337879923:event",
      entryKind: "event",
      source: "Instagram (Meta)",
      title: "Rainy party at dragon beach club",
      body: "Rainy party at dragon beach club\nFriday, 27 November 2026\n@dragonbeachclub",
      url: "https://www.instagram.com/reel/DgLGcU0yKuQ/",
      start: "2026-11-27",
      end: "2026-11-27",
      firstSeen: "2026-11-26",
      lastSeen: "2026-11-26",
    });

    const result = reconcileOwnPromos([dbTeaser, metaTeaser]);
    expect(result).toHaveLength(1);
    expect(result[0].entryKind).toBe("event");
    expect(result[0].start).toBe("2026-11-27");
    expect(result[0].end).toBe("2026-11-27");
    expect(result[0].title).toBe("Rainy party with @dj_bebyjulia0");
  });

  it("mendeduplikasi 3 teaser END OF SUMMER: A-SIDE di Sunset Grill pada 13 Nov 2026 menjadi satu event", () => {
    const t1 = row({
      id: "a4b7dcb0",
      outlet: "sunset-grill",
      entryKind: "event",
      title: "END OF SUMMER: A-SIDE",
      body: "END OF SUMMER: A-SIDE\nDate: 13 November\nLocation: Sunset Grill Sanghyang",
      source: "Instagram",
      url: "https://www.instagram.com/tipshit.id/reel/DfjHYwnOPrC/",
      status: "expired",
      start: "2026-11-13",
      end: "2026-11-13",
    });
    const t2 = row({
      id: "8437ff5f",
      outlet: "sunset-grill",
      entryKind: "event",
      title: "END OF SUMMER: A-SIDE",
      body: "END OF SUMMER: A-SIDE\nDate: 13 November\nLocation: Sunset Grill Sanghyang",
      source: "Instagram",
      url: "https://www.instagram.com/tipshit.id/p/DfiOF8RBuQ8/",
      status: "changed",
      start: "2026-11-13",
      end: "2026-11-13",
    });
    const result = reconcileOwnPromos([t1, t2]);
    expect(result).toHaveLength(1);
    expect(result[0].start).toBe("2026-11-13");
    expect(result[0].end).toBe("2026-11-13");
  });
});

describe("matchPromoMenus", () => {
  const dbcCatalog: OutletCatalogMenu[] = [
    { description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC VSOP PACKAGE MAX", category: "Beverage Alcoholic d'Bar" },
    { description: "CHIVAS REGAL 12 BOTTLE", category: "Beverage Alcoholic d'Bar" },
    { description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC CR18 PACKAGE MAX", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC CR PACKAGE MAX", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC GREYGOOSE VODKA BOTTLE", category: "Beverage Alcoholic d'Bar" },
    { description: "TEQUILA HERADURA PLATA BOTTL", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC WD PROMO 2 CAPTAIN MORGA", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC WD PROMO 2 VODKA SMIRNOF", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC VODKA SMIRNOFF BOTTLE", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC TEQUILA SHOOTER", category: "Beverage Alcoholic d'Bar" },
    { description: "DBC PKG PLATTER RAME-RAME", category: "Food d'Bar" },
    { description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar" },
  ];

  it("mencocokkan Martell, Chivas Regal, dan Macallan ke menu Martell/VSOP dan Chivas Regal tanpa menarik Smirnoff atau mineral water", () => {
    const m = matchPromoMenus(
      {
        outlet: "dragon-beach-club",
        title: "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan.",
        body: "Valid for members Periode 21–30 November 2026",
      },
      dbcCatalog,
    );
    expect(m.scope).toBe("menu");
    expect(m.matchedDescriptions).toContain("DBC MARTEL VSOP BOTTLE");
    expect(m.matchedDescriptions).toContain("DBC VSOP PACKAGE MAX");
    expect(m.matchedDescriptions).toContain("CHIVAS REGAL 12 BOTTLE");
    expect(m.matchedDescriptions).toContain("CR 12 PACKAGE");
    expect(m.matchedDescriptions).toContain("DBC CR18 PACKAGE MAX");
    expect(m.matchedDescriptions).not.toContain("DBC GREYGOOSE VODKA BOTTLE");
    expect(m.matchedDescriptions).not.toContain("DBC MINERAL WATER");
  });

  it("mencocokkan Grey Goose, Chivas 12 & Herradura tanpa menarik CR18 atau Martell", () => {
    const m = matchPromoMenus(
      {
        outlet: "dragon-beach-club",
        title: "All item Disc 10% + Free Cocktail untuk Grey Goose, Chivas 12 & Herradura",
        body: "Valid for members Periode 21–30 November 2026",
      },
      dbcCatalog,
    );
    expect(m.scope).toBe("menu");
    expect(m.matchedDescriptions).toContain("DBC GREYGOOSE VODKA BOTTLE");
    expect(m.matchedDescriptions).toContain("TEQUILA HERADURA PLATA BOTTL");
    expect(m.matchedDescriptions).toContain("CHIVAS REGAL 12 BOTTLE");
    expect(m.matchedDescriptions).toContain("CR 12 PACKAGE");
    expect(m.matchedDescriptions).not.toContain("DBC CR18 PACKAGE MAX");
    expect(m.matchedDescriptions).not.toContain("DBC MARTEL VSOP BOTTLE");
  });

  it("mencocokkan Smirnof / Captain Morgan termasuk nama VHP terpotong 28 karakter (CAPTAIN MORGA)", () => {
    const m = matchPromoMenus(
      { outlet: "dragon-beach-club", title: "2 Bottle Smirnof / Captain Morgan 1.800K", body: "" },
      dbcCatalog,
    );
    expect(m.scope).toBe("menu");
    expect(m.matchedDescriptions).toContain("DBC WD PROMO 2 CAPTAIN MORGA");
    expect(m.matchedDescriptions).toContain("DBC WD PROMO 2 VODKA SMIRNOF");
    expect(m.matchedDescriptions).toContain("DBC VODKA SMIRNOFF BOTTLE");
    expect(m.matchedDescriptions).not.toContain("DBC MARTEL VSOP BOTTLE");
  });

  it("mencocokkan Promo food 10% ke kategori Food d'Bar saja", () => {
    const m = matchPromoMenus({ outlet: "dragon-beach-club", title: "Promo food 10%", body: "" }, dbcCatalog);
    expect(m.scope).toBe("kategori");
    expect(m.matchedDescriptions).toEqual(["DBC PKG PLATTER RAME-RAME"]);
  });

  it("jujur melaporkan menu-tidak-cocok untuk Promo family room 750K bila tidak ada artikel cocok di kasir DBC", () => {
    const m = matchPromoMenus(
      { outlet: "dragon-beach-club", title: "Promo family room 750K", body: "" },
      dbcCatalog,
    );
    expect(m.scope).toBe("tidak-cocok");
    expect(m.matchedDescriptions).toEqual([]);
  });

  it("mencocokkan d'Bistro Sop Buntut, Sate Maranggi, Bebek Goreng Cabe Ijo ke nama kasir VHP (BUNTUT SOUP, BEBEK CABE IJO)", () => {
    const bistroCatalog: OutletCatalogMenu[] = [
      { description: "BUNTUT SOUP", category: "Food d'Bistro" },
      { description: "BUNTUT GORENG/ BAKAR", category: "Food d'Bistro" },
      { description: "BEBEK CABE IJO", category: "Food d'Bistro" },
      { description: "SATE MARANGGI", category: "Food d'Bistro" },
      { description: "SATE BEBEK", category: "Food d'Bistro" },
      { description: "NASI GORENG KAMPUNG", category: "Food d'Bistro" },
    ];
    const m = matchPromoMenus(
      {
        outlet: "dbistro",
        title: "Nikmati Soft Buntut Sate Maranggi, Bebek Goreng Cabe Ijo, dan Sop Buntut dengan diskon 20%.",
        body: "",
      },
      bistroCatalog,
    );
    expect(m.scope).toBe("menu");
    expect(m.matchedDescriptions).toContain("BUNTUT SOUP");
    expect(m.matchedDescriptions).toContain("SATE MARANGGI");
    expect(m.matchedDescriptions).toContain("BEBEK CABE IJO");
    expect(m.matchedDescriptions).not.toContain("NASI GORENG KAMPUNG");
    expect(m.matchedDescriptions).not.toContain("SATE BEBEK");
  });

  it("mencocokkan Sanghyang Massage hanya ke Sanghyang Massage (120m), bukan semua massage lain", () => {
    const spaCatalog: OutletCatalogMenu[] = [
      { description: "Sanghyang Massage (120m)", category: "Treatment Ala Carte" },
      { description: "Traditional Massage (60m)", category: "Treatment Ala Carte" },
      { description: "Balinese Massage (90m)", category: "Treatment Ala Carte" },
      { description: "Aquamedic Single (45m)", category: "Hot Spring Aquamedic" },
      { description: "HD KUNYIT ASEM", category: "Beverage Spa" },
    ];
    const m = matchPromoMenus(
      {
        outlet: "dspa",
        title: "Nikmati diskon 30% untuk Sanghyang Massage.",
        body: "Mulai dari aromaterapi alami, perawatan tubuh relaksasi, hingga hotspring spa.",
      },
      spaCatalog,
    );
    expect(m.scope).toBe("menu");
    expect(m.matchedDescriptions).toEqual(["Sanghyang Massage (120m)"]);

    const allTreat = matchPromoMenus(
      { outlet: "dspa", title: "BUY 5 GET 1 FREE untuk All Treatments!", body: "" },
      spaCatalog,
    );
    expect(allTreat.scope).toBe("kategori");
    expect(allTreat.matchedDescriptions).toContain("Traditional Massage (60m)");
    expect(allTreat.matchedDescriptions).toContain("Aquamedic Single (45m)");
    expect(allTreat.matchedDescriptions).not.toContain("HD KUNYIT ASEM");
  });

  it("melindungi nama menu pada pola Beli 1 Gratis 1 / Buy 1 Get 1 Free dan mencocokkan Bebek Cabe Ijo dua arah", () => {
    const spaCatalog: OutletCatalogMenu[] = [{ description: "Aquamedic Single (45m)", category: "Hot Spring Aquamedic" }];
    expect(matchPromoMenus({ outlet: "dspa", title: "Beli 1 Gratis 1 Aquamedic Rp 350.000", body: "" }, spaCatalog).matchedDescriptions).toEqual([
      "Aquamedic Single (45m)",
    ]);
    expect(matchPromoMenus({ outlet: "dspa", title: "Buy 1 Get 1 Free Aquamedic Rp 350.000", body: "" }, spaCatalog).matchedDescriptions).toEqual([
      "Aquamedic Single (45m)",
    ]);

    const bistroCatalog: OutletCatalogMenu[] = [
      { description: "BEBEK GORENG CABE IJO", category: "Food d'Bistro" },
      { description: "CUMI ASIN CABE IJO", category: "Food d'Bistro" },
    ];
    expect(matchPromoMenus({ outlet: "dbistro", title: "Diskon 20% Bebek Cabe Ijo", body: "" }, bistroCatalog).matchedDescriptions).toEqual([
      "BEBEK GORENG CABE IJO",
    ]);
  });

  it("Kamar & Resort hanya mencocokkan promo kamar ke Lodging dan menolak artikel denda Front Office (KUNCI VILLA, SPOT DARAH)", () => {
    const foCatalog: OutletCatalogMenu[] = [
      { description: "Lodging (Room Revenue)", category: "Lodging (Room Revenue)" },
      { description: "KUNCI VILLA 307", category: "Other Income" },
      { description: "SPOT DARAH", category: "Other Income" },
    ];
    const stay = matchPromoMenus({ outlet: "resort", title: "INDEPENDENCE STAY & DINE", body: "Menginap di villa tepi pantai" }, foCatalog);
    expect(stay.scope).toBe("kategori");
    expect(stay.matchedDescriptions).toEqual(["Lodging (Room Revenue)"]);

    const bbq = matchPromoMenus({ outlet: "resort", title: "Paket Babakaran", body: "Private BBQ in front of your villa" }, foCatalog);
    expect(bbq.scope).toBe("tidak-cocok");
    expect(bbq.matchedDescriptions).toEqual([]);
  });
});

describe("shouldPruneStoredInstagramPost", () => {
  const readableMeta = new Set(["sanghyangresort", "sunsetgrillsanghyang"]);
  const oldestByAccount = new Map([
    ["sanghyangresort", "2026-08-16"],
    ["sunsetgrillsanghyang", "2026-09-06"],
  ]);

  it("tidak membuang postingan promo maupun event kolaborasi mitra non-Meta (mis. @temansekarya / @tipshit.id di feed @sanghyangresort)", () => {
    expect(
      shouldPruneStoredInstagramPost({
        shortcode: "DgAXCN5krxJ",
        account: "sanghyangresort",
        urlAuthor: "temansekarya",
        postedDay: "2026-11-21",
        metaLiveShortcodes: new Set(["DgKgACjEmV5"]),
        readableMetaAccounts: readableMeta,
        metaOldestDayByAccount: oldestByAccount,
      }),
    ).toBe(false);

    expect(
      shouldPruneStoredInstagramPost({
        shortcode: "DfiOF8RBuQ8",
        account: "sunsetgrillsanghyang",
        urlAuthor: "tipshit.id",
        postedDay: "2026-11-10",
        metaLiveShortcodes: new Set(["DgKgACjEmV5"]),
        readableMetaAccounts: readableMeta,
        metaOldestDayByAccount: oldestByAccount,
      }),
    ).toBe(false);
  });

  it("membuang duplikat yang sudah ada di feed Meta live dan postingan akun Meta sendiri yang sudah dihapus", () => {
    expect(
      shouldPruneStoredInstagramPost({
        shortcode: "DgKgACjEmV5",
        account: "sanghyangresort",
        urlAuthor: "sanghyangresort",
        postedDay: "2026-11-25",
        metaLiveShortcodes: new Set(["DgKgACjEmV5"]),
        readableMetaAccounts: readableMeta,
        metaOldestDayByAccount: oldestByAccount,
      }),
    ).toBe(true);

    expect(
      shouldPruneStoredInstagramPost({
        shortcode: "Df-87YXEsC7",
        account: "sanghyangresort",
        urlAuthor: "sanghyangresort",
        postedDay: "2026-11-21",
        metaLiveShortcodes: new Set(["DgKgACjEmV5"]),
        readableMetaAccounts: readableMeta,
        metaOldestDayByAccount: oldestByAccount,
      }),
    ).toBe(true);
  });

  it("tetap menjaga postingan akun non-Meta (mis. @dragonbeachclub) dan riwayat lebih tua dari batas Meta", () => {
    expect(
      shouldPruneStoredInstagramPost({
        shortcode: "DfL-JyBhOvd",
        account: "dragonbeachclub",
        urlAuthor: "dragonbeachclub",
        postedDay: "2026-11-01",
        metaLiveShortcodes: new Set(["DgKgACjEmV5"]),
        readableMetaAccounts: readableMeta,
        metaOldestDayByAccount: oldestByAccount,
      }),
    ).toBe(false);

    expect(
      shouldPruneStoredInstagramPost({
        shortcode: "OldPost1234",
        account: "sanghyangresort",
        urlAuthor: "sanghyangresort",
        postedDay: "2026-07-10",
        metaLiveShortcodes: new Set(["DgKgACjEmV5"]),
        readableMetaAccounts: readableMeta,
        metaOldestDayByAccount: oldestByAccount,
      }),
    ).toBe(false);
  });
});
