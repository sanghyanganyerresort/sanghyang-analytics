import { describe, expect, it } from "vitest";
import { parseDayRange, presetRange } from "./date-range";
import { buildMetaOwnRadarPromos, mergeMetaOwnRadarPromos, type OwnMetaRadarItem } from "./meta-own-promos";
import type { InstagramMediaItem } from "../marketing/meta-instagram";

const DBC_MARTELL_POST: InstagramMediaItem = {
  id: "18000000000000001",
  outlet_username: "sanghyangresort",
  media_type: "CAROUSEL_ALBUM",
  permalink: "https://www.instagram.com/p/DgKgACjEmV5/",
  timestamp: "2026-11-25T12:11:20+0000",
  like_count: 6,
  comments_count: 0,
  caption: [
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
  ].join("\n"),
};

const DBC_RAINY_PARTY_POST: InstagramMediaItem = {
  id: "18000000000000002",
  outlet_username: "sanghyangresort",
  media_type: "VIDEO",
  permalink: "https://www.instagram.com/reel/DgLGcU0yKuQ/",
  timestamp: "2026-11-25T17:56:08+0000",
  like_count: 11,
  comments_count: 2,
  caption: [
    "Rainy party at dragon beach club",
    "Hujannya diluar kok pipinya yang basahh",
    "",
    "Friday, 27 November 2026",
    "21.00 - Topple",
    "@dragonbeachclub",
  ].join("\n"),
};

const DBISTRO_PROMO_POST: InstagramMediaItem = {
  id: "18000000000000003",
  outlet_username: "sanghyangresort",
  media_type: "IMAGE",
  permalink: "https://www.instagram.com/p/DgJzdhEy2FD/",
  timestamp: "2026-11-25T05:42:38+0000",
  like_count: 2,
  comments_count: 1,
  caption:
    "Good food, good mood! Nikmati Soft Buntut Sate Maranggi, Bebek Goreng Cabe Ijo, dan Sop Buntut dengan diskon 20%. Yuk, mampir ke d’Bistro! #dBistro #SpecialPromo #Diskon20",
};

describe("meta-own-promos: menggabungkan postingan Meta IG Sanghyang ke Promo & Event", () => {
  const nowDec1 = new Date("2026-12-01T11:00:00Z"); // 1 Des 2026 18:00 WIB

  it("mengekstrak 2 promo Dragon Beach Club (Martell 20% & Grey Goose 10%) dan event Rainy Party untuk periode 1-30 Nov 2026 meski sudah berakhir pada 1 Des", () => {
    const novRange = parseDayRange("2026-11-01", "2026-11-30");
    if (!novRange || novRange === "invalid") throw new Error("range invalid");

    const items = buildMetaOwnRadarPromos(
      [DBC_MARTELL_POST, DBC_RAINY_PARTY_POST, DBISTRO_PROMO_POST],
      novRange,
      nowDec1,
    );

    const dbcItems = items.filter((i) => i.competitorOutlets.includes("dragon-beach-club"));
    expect(dbcItems).toHaveLength(3);

    const martell = dbcItems.find((i) => /martell/i.test(`${i.title} ${i.description}`));
    const greyGoose = dbcItems.find((i) => /grey goose/i.test(`${i.title} ${i.description}`));
    const rainy = dbcItems.find((i) => /rainy party/i.test(i.title));

    expect(martell).toBeDefined();
    expect(martell?.kind).toBe("promo");
    expect(martell?.discount).toBe(20);
    expect(martell?.status).toBe("expired");
    expect(martell?.startsAt.slice(0, 10)).toBe("2026-11-20"); // 2026-11-21T00:00+07:00 = 2026-11-20T17:00Z
    expect(martell?.endsAt?.slice(0, 10)).toBe("2026-11-30"); // 2026-11-30T23:59:59+07:00 = 2026-11-30T16:59:59Z
    expect(martell?.competitorName).toBe("Dragon Beach Club (Sanghyang)");

    expect(greyGoose).toBeDefined();
    expect(greyGoose?.kind).toBe("promo");
    expect(greyGoose?.discount).toBe(10);
    expect(greyGoose?.status).toBe("expired");

    expect(rainy).toBeDefined();
    expect(rainy?.kind).toBe("event");
    expect(rainy?.status).toBe("expired");

    const dbistro = items.find((i) => i.competitorOutlets.includes("dbistro"));
    expect(dbistro).toBeDefined();
    expect(dbistro?.kind).toBe("promo");
    expect(dbistro?.discount).toBe(20);
  });

  it("tetap menyertakan promo 21-30 Nov pada preset 30 hari (2 Nov - 1 Des) dan menyaring keluar saat memilih Desember saja (1-31 Des)", () => {
    const preset30d = presetRange("30d", nowDec1);
    const in30d = buildMetaOwnRadarPromos([DBC_MARTELL_POST], preset30d, nowDec1);
    expect(in30d).toHaveLength(2);

    const decOnly = parseDayRange("2026-12-01", "2026-12-31");
    if (!decOnly || decOnly === "invalid") throw new Error("range invalid");
    const inDec = buildMetaOwnRadarPromos([DBC_MARTELL_POST, DBC_RAINY_PARTY_POST], decOnly, nowDec1);
    expect(inDec).toHaveLength(0);
  });

  it("mendeduplikasi shortcode IG yang sama dengan DB sambil mempertahankan views dari DB dan mempertahankan promo DB akun lain", () => {
    const novRange = parseDayRange("2026-11-01", "2026-11-30");
    if (!novRange || novRange === "invalid") throw new Error("range invalid");

    const dbItems: OwnMetaRadarItem[] = [
      {
        id: "db-dup",
        competitorName: "Dragon Beach Club (Sanghyang)",
        competitorOutlets: ["dragon-beach-club"],
        competitorIsLodging: false,
        competitorVenues: [],
        competitorRoadKm: 0,
        competitorHandle: "@sanghyangresort",
        platform: "instagram",
        sources: [{ platform: "instagram", url: "https://www.instagram.com/sanghyangresort/p/DgKgACjEmV5/", label: "Instagram" }],
        title: "[CAROUSEL] Rayakan malam...",
        category: "Postingan Sosmed Tayang",
        description: "Versi DB lama",
        startsAt: "2026-11-25T12:11:20.000Z",
        endsAt: null,
        price: null,
        originalPrice: null,
        discount: null,
        source: "Instagram",
        sourceUrl: "https://www.instagram.com/sanghyangresort/p/DgKgACjEmV5/",
        imageUrl: null,
        status: "active",
        counterStrategy: "",
        kind: "promo",
        promotionType: null,
        details: [],
        terms: [],
        startWritten: true,
        isOwn: true,
        metrics: { views: 450, likes: 3, comments: 0, shares: null },
      },
      {
        id: "db-other-dbc",
        competitorName: "Dragon Beach Club (Sanghyang)",
        competitorOutlets: ["dragon-beach-club"],
        competitorIsLodging: false,
        competitorVenues: [],
        competitorRoadKm: 0,
        competitorHandle: "@dragonbeachclub",
        platform: "instagram",
        sources: [{ platform: "instagram", url: "https://www.instagram.com/dragonbeachclub/reel/DfL-JyBhOvd/", label: "Instagram" }],
        title: "DRAGON BEACH CLUB! Musik terbaik",
        category: "Postingan Sosmed Tayang",
        description: "Event 1-6 Nov",
        startsAt: "2026-11-01T05:23:29.000Z",
        endsAt: "2026-11-06T16:59:59.000Z",
        price: null,
        originalPrice: null,
        discount: null,
        source: "Instagram",
        sourceUrl: "https://www.instagram.com/dragonbeachclub/reel/DfL-JyBhOvd/",
        imageUrl: null,
        status: "expired",
        counterStrategy: "",
        kind: "event",
        promotionType: null,
        details: [],
        terms: [],
        startWritten: true,
        isOwn: true,
        metrics: { views: 981, likes: 13, comments: 0, shares: null },
      },
    ];

    const merged = mergeMetaOwnRadarPromos({
      dbOwnPromos: dbItems,
      metaSnapshot: {
        posts: [DBC_MARTELL_POST, DBC_RAINY_PARTY_POST],
        connected: ["sanghyangresort"],
        unreadable: [],
      },
      range: novRange,
      now: nowDec1,
    });

    // 2 promo Martell/Grey Goose (menggantikan 1 db-dup) + 1 Rainy Party + 1 db-other-dbc (@dragonbeachclub bukan akun Meta)
    expect(merged).toHaveLength(4);
    expect(merged.some((i) => i.id === "db-dup")).toBe(false);
    expect(merged.some((i) => i.id === "db-other-dbc")).toBe(true);
    const martell = merged.find((i) => /martell/i.test(`${i.title} ${i.description}`));
    expect(martell?.metrics?.views).toBe(450);
    expect(martell?.metrics?.likes).toBe(6);
  });
});
