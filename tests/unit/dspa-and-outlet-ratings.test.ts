import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "../../src/lib/db";
import { createSummaryGet } from "../../src/app/api/market-intelligence/summary/route";
import {
  extractMapsPlaceIdentity,
  isDifferentMapsListing,
  mapsBrowserLaunchOptions,
  OWN_OUTLETS,
  syncOwnOutletListing,
} from "../../src/lib/market/outlet-ratings";
import {
  determineReviewSentiment,
  extractThemes,
  isVenueReviewsPanelReady,
  parseMapsRatingFlexible,
  parseVenueMapsPage,
  validateVenueMapsRead,
  type VenueMapsPage,
} from "../../src/lib/market/scrape-new-reviews";

const ROOT = process.cwd();
const DSPA_CANONICAL_URL =
  "https://www.google.com/maps/place/d%27Spa+Terapi+Air+Panas+Alami/@-6.0629335,105.9001794,17z/data=!3m1!4b1!4m6!3m5!1s0x2e41843ff7b7181d:0x1272177727782d41!8m2!3d-6.0629335!4d105.9001794!16s%2Fg%2F11g68xpq85";
const WRONG_DSPA_URL =
  "https://www.google.com/maps/place/Sanghyang+Spa+And+Massage/data=!4m7!3m6!1s0x2e41843f8ae9b7c1:0xd2135522e4ddef2!8m2!3d-6.0621685!4d105.9010617!16s%2Fg%2F11f3v98mc6!19sChIJwbfpij-EQS4R8t5NLlI1IQ0";
const CANONICAL_COORD_RE = /\/@-?\d+\.\d+,-?\d+\.\d+,\d+z\/data=/;

test("konfigurasi ownOutlets menunjuk D'Spa resmi (d'Spa Terapi Air Panas Alami) dan semua 6 outlet Sanghyang ber-URL kanonik /@lat,lng,17z/data=", () => {
  const dspa = OWN_OUTLETS.find((o) => o.outletKey === "dspa");
  assert.ok(dspa, "entri ownOutlets untuk dspa harus ada");
  assert.equal(dspa.placeName, "d'Spa Terapi Air Panas Alami");
  assert.equal(dspa.mapsUrl, DSPA_CANONICAL_URL);

  for (const outlet of OWN_OUTLETS) {
    assert.ok(outlet.mapsUrl, `${outlet.outletKey}: mapsUrl tidak boleh kosong`);
    assert.match(outlet.mapsUrl, CANONICAL_COORD_RE, `${outlet.outletKey}: mapsUrl wajib memuat /@lat,lng,17z/data=`);
  }
});

test("hotel-compset.data.json, seed-competitor-registry.ts, dan kanal-publik.config.json bebas dari listing salah D'Spa dan URL Aston 403", () => {
  const compsetRaw = readFileSync(path.resolve(ROOT, "src/lib/market/hotel-compset.data.json"), "utf8");
  const compset = JSON.parse(compsetRaw) as {
    outletVenues: Record<string, { name: string; mapsUrl: string }[]>;
  };
  assert.doesNotMatch(compsetRaw, /Sanghyang Spa And Massage|0x2e41843f8ae9b7c1/);
  const campo = compset.outletVenues["sunset-grill"]?.find((v) => v.name.includes("Campo del Sol"));
  assert.ok(campo, "Campo del Sol harus ada di outletVenues sunset-grill");
  assert.match(campo.mapsUrl, /0x2e4187d508d54cb5:0x73b36ed5256a6845/, "Campo del Sol wajib memakai CID sendiri, bukan CID Alta Spa");

  const seedRaw = readFileSync(path.resolve(ROOT, "scripts/ops/seed-competitor-registry.ts"), "utf8");
  assert.doesNotMatch(seedRaw, /Sanghyang Spa And Massage|0x2e41843f8ae9b7c1/);
  assert.match(seedRaw, /0x2e41843ff7b7181d:0x1272177727782d41/);
  assert.doesNotMatch(seedRaw, /anyer\.astonhotelsinternational\.com/);
  assert.match(seedRaw, /https:\/\/www\.astonhotelsinternational\.com\/en\/hotel\/view\/3\/aston-anyer-beach-hotel/);

  for (const needle of [
    "My+Pisita+Anyer+Resort/@-6.0660766,105.8954507,17z/data=",
    "Andalan+Beach+Resto+%26+Coffee/@-6.0529988,105.9153982,17z/data=",
    "Kamalika+Beach+Cafe+%26+Resto/@-6.0539428,105.9140892,17z/data=",
    "The+Bellezza+Pool+Bar/@-6.0678304,105.8885391,17z/data=",
    "Star+Queen+Restoran+N+Karaoke+Cilegon/@-6.0490044,106.0566951,17z/data=",
    "Happy+Puppy+Karaoke/@-6.0282272,106.0766928,17z/data=",
    "Sunset+Grill+Sanghyang/@-6.0620634,105.8979678,17z/data=",
    "Dragon+Beach+Club+-+Sanghyang+Indah+Spa+Resort/@-6.0623289,105.8985666,17z/data=",
    "d%27Bar+Karaoke+-+Sanghyang+Indah+Spa+Resort/@-6.062603,105.899748,17z/data=",
    "d%27Bistro+Restaurant/@-6.0626343,105.8997646,17z/data=",
  ]) {
    assert.ok(seedRaw.includes(needle), `seed-competitor-registry.ts wajib memuat URL kanonik ${needle}`);
  }

  const kanalRaw = readFileSync(path.resolve(ROOT, "pipelines/grounding/kanal-publik.config.json"), "utf8");
  const kanal = JSON.parse(kanalRaw) as { sources: { extra_urls: string[] } };
  assert.ok(kanal.sources.extra_urls.includes(DSPA_CANONICAL_URL), "kanal-publik.config.json wajib memuat URL kanonik D'Spa");
  assert.ok(
    kanal.sources.extra_urls.some((u) => u.includes("d%27Bistro+Restaurant/@-6.0626343,105.8997646,17z/data=")),
    "kanal-publik.config.json wajib memuat URL kanonik d'Bistro",
  );
  assert.ok(
    !kanal.sources.extra_urls.some((u) => u.includes("/maps/search/d%27Bistro")),
    "kanal-publik.config.json tidak boleh lagi memakai URL /maps/search untuk d'Bistro",
  );
});

test("mapsBrowserLaunchOptions meneruskan PUPPETEER_EXECUTABLE_PATH dan mengaktifkan --no-sandbox di CI/GITHUB_ACTIONS/PUPPETEER_NO_SANDBOX", () => {
  const localDefault = mapsBrowserLaunchOptions({});
  assert.equal(localDefault.executablePath, undefined);
  assert.equal(localDefault.args.includes("--no-sandbox"), false);

  const withCustomChrome = mapsBrowserLaunchOptions({
    PUPPETEER_EXECUTABLE_PATH: "/usr/bin/google-chrome",
    PUPPETEER_NO_SANDBOX: "1",
  });
  assert.equal(withCustomChrome.executablePath, "/usr/bin/google-chrome");
  assert.ok(withCustomChrome.args.includes("--no-sandbox"));
  assert.ok(withCustomChrome.args.includes("--disable-setuid-sandbox"));

  const ghActions = mapsBrowserLaunchOptions({ GITHUB_ACTIONS: "true" });
  assert.ok(ghActions.args.includes("--no-sandbox"));

  const genericCi = mapsBrowserLaunchOptions({ CI: "true" });
  assert.ok(genericCi.args.includes("--no-sandbox"));
});

test("extractMapsPlaceIdentity dan isDifferentMapsListing membedakan pergantian listing vs kanonisasi format URL yang sama", () => {
  const oldSunset =
    "https://www.google.com/maps/place/Sunset+Grill+Sanghyang/data=!4m7!3m6!1s0x2e41856a82c22189:0xc84934b1ab2230b5!8m2!3d-6.0620634!4d105.8979678!16s%2Fg%2F11nmhplflz!19sChIJiSHCgmqFQS4RtTAiq7E0Scg";
  const canonSunset =
    "https://www.google.com/maps/place/Sunset+Grill+Sanghyang/@-6.0620634,105.8979678,17z/data=!3m1!4b1!4m6!3m5!1s0x2e41856a82c22189:0xc84934b1ab2230b5!8m2!3d-6.0620634!4d105.8979678!16s%2Fg%2F11nmhplflz";

  assert.equal(extractMapsPlaceIdentity(oldSunset), "0x2e41856a82c22189:0xc84934b1ab2230b5");
  assert.equal(extractMapsPlaceIdentity(canonSunset), "0x2e41856a82c22189:0xc84934b1ab2230b5");
  assert.equal(isDifferentMapsListing(oldSunset, canonSunset), false, "kanonisasi tempat yang sama tidak boleh dianggap ganti listing");

  assert.equal(extractMapsPlaceIdentity(WRONG_DSPA_URL), "0x2e41843f8ae9b7c1:0xd2135522e4ddef2");
  assert.equal(extractMapsPlaceIdentity(DSPA_CANONICAL_URL), "0x2e41843ff7b7181d:0x1272177727782d41");
  assert.equal(isDifferentMapsListing(WRONG_DSPA_URL, DSPA_CANONICAL_URL), true, "CID berbeda harus terdeteksi sebagai listing berbeda");
});

test("syncOwnOutletListing menyinkronkan URL kanonik dengan OCC dan mengarsipkan ulasan Google listing lama tanpa menghapus baris", async () => {
  const now = new Date("2026-11-30T14:00:00Z");
  const compRow = {
    id: "comp-dspa",
    version: 37,
    mapsUrl: WRONG_DSPA_URL,
    googleMapsUrl: WRONG_DSPA_URL,
    ratingSourceUrl: WRONG_DSPA_URL,
  };
  const storedReviews = [
    { id: "r-wrong-1", source: "Google Maps", sourceUrl: `${WRONG_DSPA_URL}?hl=id&reviewid=a`, archivedAt: null as Date | null, version: 1 },
    { id: "r-wrong-2", source: "Google Maps", sourceUrl: `${WRONG_DSPA_URL}?hl=id&reviewid=b`, archivedAt: null as Date | null, version: 2 },
    { id: "r-ig", source: "Instagram", sourceUrl: "https://www.instagram.com/dspasanghyang/p/123/", archivedAt: null as Date | null, version: 1 },
    { id: "r-right", source: "Google Maps", sourceUrl: `${DSPA_CANONICAL_URL}?hl=id&reviewid=c`, archivedAt: null as Date | null, version: 1 },
  ];
  let deletedCalled = false;

  const fakeDb = {
    competitor: {
      async updateMany(args: { where: { id: string; version: number }; data: Record<string, unknown> }) {
        if (args.where.id === compRow.id && args.where.version === compRow.version) {
          compRow.mapsUrl = String(args.data.mapsUrl ?? compRow.mapsUrl);
          compRow.googleMapsUrl = String(args.data.googleMapsUrl ?? compRow.googleMapsUrl);
          compRow.version += 1;
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    competitorReview: {
      async findMany() {
        return storedReviews
          .filter((r) => r.archivedAt === null && r.source === "Google Maps")
          .map(({ id, sourceUrl, version }) => ({ id, sourceUrl, version }));
      },
      async updateMany(args: { where: { id: string; version: number }; data: { archivedAt: Date } }) {
        const hit = storedReviews.find((r) => r.id === args.where.id && r.version === args.where.version);
        if (!hit) return { count: 0 };
        hit.archivedAt = args.data.archivedAt;
        hit.version += 1;
        return { count: 1 };
      },
      async deleteMany() {
        deletedCalled = true;
        return { count: 0 };
      },
    },
  };

  const res = await syncOwnOutletListing(fakeDb, compRow, DSPA_CANONICAL_URL, now);
  assert.equal(deletedCalled, false, "self-healing wajib arsip (archivedAt), dilarang DELETE");
  assert.equal(res.listingUpdated, true);
  assert.equal(res.nextVersion, 38);
  assert.equal(res.archivedReviews, 2);
  assert.equal(compRow.mapsUrl, DSPA_CANONICAL_URL);
  assert.ok(storedReviews.find((r) => r.id === "r-wrong-1")?.archivedAt instanceof Date);
  assert.ok(storedReviews.find((r) => r.id === "r-wrong-2")?.archivedAt instanceof Date);
  assert.equal(storedReviews.find((r) => r.id === "r-ig")?.archivedAt, null, "komentar IG tidak disentuh");
  assert.equal(storedReviews.find((r) => r.id === "r-right")?.archivedAt, null, "ulasan listing benar tidak diarsipkan");
});

test("parseMapsRatingFlexible, parseVenueMapsPage, dan isVenueReviewsPanelReady mendukung locale ID+EN dan venue berulasan sedikit", () => {
  assert.equal(parseMapsRatingFlexible("5,0\n(6)"), 5.0);
  assert.equal(parseMapsRatingFlexible("5.0\n(6)"), 5.0);

  const dspaPage: VenueMapsPage = {
    ratingBlock: "5.0\n(6)",
    tabOpened: true,
    chipLabels: [],
    cards: [
      {
        id: "Ci9DQUlRQUNvZENodHljRjlvT2toUk5WbGFaMjVJV1d0c1ozTnZiV1pTUjJGWGQwRRAB",
        author: "Tamu 1",
        stars: "5 stars",
        date: "8 months ago",
        text: "Tempatnya nyaman,pikirannya enak dan rilex fasilitas lengkap ada salon juga untuk creambath. Staff nya ramah banget.",
      },
    ],
  };
  const parsed = parseVenueMapsPage(dspaPage, DSPA_CANONICAL_URL, new Date("2026-11-30T14:00:00Z"));
  assert.equal(parsed.rating, 5);
  assert.equal(parsed.reviewCount, 6);
  assert.equal(parsed.reviews.length, 1);
  assert.equal(validateVenueMapsRead(dspaPage, parsed), null);

  assert.equal(
    isVenueReviewsPanelReady({ tabSelected: true, hasSortOrSearch: false, hasSummaryBlock: true, hasCards: true }),
    true,
    "venue berulasan sedikit tanpa tombol Urutkan tetap dianggap siap bila tab terpilih, blok ringkasan tampil, dan kartu ada",
  );
  assert.equal(
    isVenueReviewsPanelReady({ tabSelected: false, hasSortOrSearch: true, hasSummaryBlock: true, hasCards: true }),
    false,
    "bila tab Ulasan belum terpilih, kartu Ringkasan tidak boleh lolos sebagai panel tab Ulasan",
  );
});

after(() => db.$disconnect());

test("GET /api/market-intelligence/summary mengirim allTimeGuestReviewCount dan allTimeReviews (hanya ulasan tamu, tanpa sosmed) per outlet", async () => {
  const getSummary = createSummaryGet(async () => null);
  const res = await getSummary(new Request("http://127.0.0.1:3001/api/market-intelligence/summary?period=30d&segment=all"));
  assert.equal(res.status, 200);
  const payload = (await res.json()) as {
    outlets: {
      key: string;
      rating: number | null;
      reviewCount: number | null;
      sentimentDistribution: { total: number };
      allTimeGuestReviewCount?: number;
      allTimeReviews?: { id: string; source: string; rating: number; text: string; sentiment: string }[];
      allTimeSentimentDistribution?: { positive: number; neutral: number; negative: number; total: number };
      allTimeChannelBreakdown?: { google: { count: number; rating: number | null }; ota: { count: number; rating: number | null } };
    }[];
  };
  assert.ok(payload.outlets.length >= 6);
  for (const outlet of payload.outlets) {
    assert.equal(typeof outlet.allTimeGuestReviewCount, "number", `${outlet.key}: allTimeGuestReviewCount wajib berupa angka`);
    assert.ok(
      (outlet.allTimeGuestReviewCount as number) >= outlet.sentimentDistribution.total,
      `${outlet.key}: allTimeGuestReviewCount harus >= jumlah pada periode 30d`,
    );
    assert.ok(Array.isArray(outlet.allTimeReviews), `${outlet.key}: allTimeReviews wajib berupa array`);
  }
  const dspa = payload.outlets.find((o) => o.key === "dspa");
  assert.ok(dspa, "outlet dspa harus ada");
  assert.equal(dspa.rating, 5);
  assert.equal(dspa.reviewCount, 6);
  assert.ok((dspa.allTimeReviews?.length ?? 0) >= 3, "dspa.allTimeReviews harus memuat 3 ulasan Google Maps asli");
  assert.ok(
    dspa.allTimeReviews!.some((r) => /terapi air panas alami/i.test(r.text) && r.sentiment === "positive"),
    "ulasan bintang 5 'terapi air panas alami' wajib bersentimen positive",
  );
  assert.ok(
    (dspa.allTimeChannelBreakdown?.google.count ?? 0) >= 3,
    "allTimeChannelBreakdown.google D'Spa wajib mencatat minimal 3 ulasan Google Maps",
  );
});

test("determineReviewSentiment dan extractThemes tidak salah menandai 'terapi air panas alami' sebagai keluhan panas", () => {
  const hotSpringReview =
    "Tempat yang sangat bagus untuk rilexasi , karna ada terapi air panas alami langsung dari kawah gunung krakatau";
  assert.equal(determineReviewSentiment(hotSpringReview, 5), "positive");
  assert.ok(extractThemes(hotSpringReview).includes("spa & air panas"));
  assert.equal(determineReviewSentiment("Kamar panas sekali dan AC mati", 2), "negative");
});
