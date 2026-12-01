/**
 * Rating Google Maps outlet Sanghyang sendiri, dan potret bulanan untuk perbandingan "vs bulan lalu".
 * Dijalankan job malam (full-refresh.ts). Rating lama di database sempat lebih tinggi dari Google Maps
 * (mis. D'Bar 4,3 vs 3,7), jadi sumbernya sekarang dibaca langsung dari listing tiap outlet.
 */
import data from "./hotel-compset.data.json";
import { PROFILE_CRAWLER_UA } from "./official-pages";
import { GUEST_REVIEWS_ONLY } from "./outlet-filters";
import { OUTLET_MARKET_SHARE_DATA } from "./pricing-benchmark";

export interface OwnOutlet {
  outletKey: string;
  competitorName: string;
  placeName: string | null;
  mapsUrl: string | null;
}

export const OWN_OUTLETS = data.ownOutlets as OwnOutlet[];

/** Konfigurasi peluncuran Chrome untuk pembacaan Google Maps/Travel; meneruskan PUPPETEER_EXECUTABLE_PATH dan mode CI. */
export function mapsBrowserLaunchOptions(env: Record<string, string | undefined> = process.env) {
  const noSandbox =
    env.PUPPETEER_NO_SANDBOX === "1" ||
    env.GITHUB_ACTIONS === "true" ||
    env.CI === "true" ||
    env.CI === "1";
  const args = ["--disable-dev-shm-usage", "--lang=id-ID"];
  if (noSandbox) args.unshift("--no-sandbox", "--disable-setuid-sandbox");
  return {
    headless: true as const,
    executablePath: env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args,
  };
}

/** Identitas listing Google Maps (CID `!1s0x...:0x...`, atau cadangan `!16s`/`!19s`) dalam huruf kecil. */
export function extractMapsPlaceIdentity(url: string | null | undefined): string | null {
  if (!url) return null;
  const cid = url.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i)?.[1];
  if (cid) return cid.toLowerCase();
  const mid = url.match(/!16s([^!?&#]+)/i)?.[1] ?? url.match(/!19s([^!?&#]+)/i)?.[1];
  if (!mid) return null;
  try {
    return decodeURIComponent(mid).toLowerCase();
  } catch {
    return mid.toLowerCase();
  }
}

/** true bila dua URL menunjuk identitas listing Google Maps yang berbeda (bukan sekadar kanonisasi format URL). */
export function isDifferentMapsListing(oldUrl: string | null | undefined, newUrl: string | null | undefined): boolean {
  const oldId = extractMapsPlaceIdentity(oldUrl);
  const newId = extractMapsPlaceIdentity(newUrl);
  return Boolean(oldId && newId && oldId !== newId);
}

export interface OwnOutletListingRow {
  id: string;
  version: number;
  mapsUrl: string | null;
  googleMapsUrl: string | null;
  ratingSourceUrl: string | null;
}

export interface OwnOutletListingDb {
  competitor: {
    updateMany: (args: {
      where: { id: string; version: number };
      data: { mapsUrl: string; googleMapsUrl: string; version: { increment: 1 } };
    }) => Promise<{ count: number }>;
  };
  competitorReview: {
    findMany: (args: {
      where: { competitorId: string; archivedAt: null; source: string };
      select: { id: true; sourceUrl: true; version: true };
    }) => Promise<{ id: string; sourceUrl: string | null; version: number }[]>;
    updateMany: (args: {
      where: { id: string; version: number };
      data: { archivedAt: Date; version: { increment: 1 } };
    }) => Promise<{ count: number }>;
  };
}

/**
 * Menyelaraskan URL listing Google Maps outlet Sanghyang ke URL kanonik dengan OCC dan mengarsipkan
 * ulasan Google Maps yang berasal dari listing lama (CID berbeda) tanpa menghapus baris database.
 */
export async function syncOwnOutletListing(
  dbClient: OwnOutletListingDb,
  row: OwnOutletListingRow,
  canonicalMapsUrl: string,
  now = new Date(),
): Promise<{ listingUpdated: boolean; nextVersion: number; archivedReviews: number }> {
  let nextVersion = row.version;
  let listingUpdated = false;
  if (row.mapsUrl !== canonicalMapsUrl || row.googleMapsUrl !== canonicalMapsUrl) {
    const updated = await dbClient.competitor.updateMany({
      where: { id: row.id, version: nextVersion },
      data: { mapsUrl: canonicalMapsUrl, googleMapsUrl: canonicalMapsUrl, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new Error("OCC conflict: listing outlet diubah proses lain");
    nextVersion += 1;
    listingUpdated = true;
  }

  const activeGoogleReviews = await dbClient.competitorReview.findMany({
    where: { competitorId: row.id, archivedAt: null, source: "Google Maps" },
    select: { id: true, sourceUrl: true, version: true },
  });
  let archivedReviews = 0;
  for (const review of activeGoogleReviews) {
    if (!isDifferentMapsListing(review.sourceUrl, canonicalMapsUrl)) continue;
    const archived = await dbClient.competitorReview.updateMany({
      where: { id: review.id, version: review.version },
      data: { archivedAt: now, version: { increment: 1 } },
    });
    if (archived.count === 1) archivedReviews += 1;
  }

  return { listingUpdated, nextVersion, archivedReviews };
}

/** Rating "4,4" dari teks ringkasan listing Google Maps (baris pertama berbentuk angka koma satu desimal). */
export function parseMapsRating(text: string): number | null {
  const line = text.split("\n").map((l) => l.trim()).find((l) => /^[1-5],\d$/.test(l));
  return line ? Number(line.replace(",", ".")) : null;
}

/** Jumlah ulasan dari blok rating Google Maps, mis. "4,5\n(1.234)" -> 1234; null bila tidak tampil. */
export function parseMapsReviewCount(text: string): number | null {
  const m = text.match(/\((\d{1,3}(?:[.,\u00a0]\d{3})+|\d+)\)/);
  return m ? Number(m[1].replace(/[.,\u00a0]/g, "")) : null;
}

export interface MapsReviewCard { id: string | null; author: string; stars: string; date: string; text: string }

/** Kartu ulasan Google Maps -> ulasan siap simpan; null bila bintang tidak terbaca atau tanpa teks. */
export function parseMapsReviewCard(card: MapsReviewCard, mapsUrl: string, now: Date, parseDate: (t: string, base: Date) => Date) {
  const rating = Number(card.stars.match(/^([1-5])\s*bintang/i)?.[1] ?? NaN);
  const text = card.text.replace(/\s*…?\s*Lainnya$/, "").trim();
  if (!Number.isFinite(rating) || !text || !card.id) return null;
  // reviewid di URL = bukti ulasan dibaca dari kartu Google Maps (lihat isVerifiedReviewSource).
  const sourceUrl = `${mapsUrl}?hl=id&reviewid=${encodeURIComponent(card.id)}`;
  return {
    author: card.author,
    rating,
    reviewDate: parseDate(card.date.replace(/^Diedit\s+/i, ""), now),
    text,
    source: "Google Maps",
    sourceUrl,
    observedAt: now,
    dateUncertaintyDays: 7,
    reviewId: card.id,
  };
}

interface RatingTarget { key: string; names: string[]; mapsUrl: string; ownOutlet: OwnOutlet | null }

/**
 * Outlet Sanghyang ditambah semua pembanding aktif (inti dan acuan) di registri yang punya tautan Google Maps sendiri.
 * Outlet di dalam hotel pesaing yang tautannya sama dengan hotel induknya (mis. spa hotel) dilewati, supaya rating
 * hotel tidak tercatat sebagai rating spa atau restorannya.
 */
async function ratingTargets(db: typeof import("../db").db, outletKeys?: readonly string[]): Promise<RatingTarget[]> {
  const filterSet = outletKeys?.length ? new Set(outletKeys) : null;
  const own = OWN_OUTLETS.filter((o) => o.mapsUrl && (!filterSet || filterSet.has(o.outletKey))).map((o) => ({
    key: o.outletKey,
    names: [o.competitorName],
    mapsUrl: o.mapsUrl!,
    ownOutlet: o,
  }));
  if (filterSet) return own;
  const ownNames = new Set(OWN_OUTLETS.map((o) => o.competitorName));
  const registry = await db.competitor.findMany({
    where: { active: true, compsetRole: { in: ["inti", "benchmark"] } },
    select: { name: true, category: true, mapsUrl: true, googleMapsUrl: true },
  });
  const lodgingUrls = new Set(registry.filter((c) => c.category === "hotel" || c.category === "resort").map((c) => c.mapsUrl ?? c.googleMapsUrl));
  const rivals = registry
    .filter((c) => !ownNames.has(c.name))
    .flatMap((c) => {
      const url = c.mapsUrl ?? c.googleMapsUrl;
      const isLodging = c.category === "hotel" || c.category === "resort";
      return url && (isLodging || !lodgingUrls.has(url)) ? [{ key: c.name, names: [c.name], mapsUrl: url, ownOutlet: null }] : [];
    });
  return [...own, ...rivals];
}

/**
 * Rating Google Maps outlet Sanghyang dan pesaing dalam compset, plus ulasan Maps tiap outlet Sanghyang.
 * Pesaing hanya diambil ratingnya; ulasan hotel pesaing datang dari Google Travel dan venue pesaing dari scrapeVenueMapsReviews.
 */
export async function refreshOwnOutletRatings(
  options?: { outletKeys?: readonly string[] },
): Promise<{ updated: string[]; failures: string[]; reviewsInserted: number }> {
  const { db } = await import("../db");
  const {
    ingestScrapedReviews,
    parseMapsRatingFlexible,
    parseVenueMapsPage,
    readVenueMapsPage,
    validateVenueMapsRead,
  } = await import("./scrape-new-reviews");
  const puppeteer = (await import("puppeteer")).default;
  const browser = await puppeteer.launch(mapsBrowserLaunchOptions());
  const updated: string[] = [];
  const failures: string[] = [];
  let reviewsInserted = 0;
  try {
    for (const t of await ratingTargets(db, options?.outletKeys)) {
      const rows = await db.competitor.findMany({
        where: { name: { in: t.names } },
        select: { id: true, name: true, version: true, mapsUrl: true, googleMapsUrl: true, ratingSourceUrl: true },
      });
      if (!rows.length) {
        if (t.ownOutlet) failures.push(`${t.key}: baris Competitor tidak ada`);
        continue; // pesaing yang belum tercatat di database
      }
      const now = new Date();
      try {
        if (t.ownOutlet) {
          for (const row of rows) {
            const synced = await syncOwnOutletListing(db, row, t.mapsUrl, now);
            row.version = synced.nextVersion;
          }
        }

        // Outlet non-resort memakai pembaca tab Ulasan terisolasi yang sama dengan venue pesaing agar tahan tampilan terbatas.
        if (t.ownOutlet && t.ownOutlet.outletKey !== "resort") {
          let parsedResult: ReturnType<typeof parseVenueMapsPage> | null = null;
          let overviewBackup: ReturnType<typeof parseVenueMapsPage> | null = null;
          let lastError: string | null = null;
          for (let attempt = 1; attempt <= 2; attempt++) {
            const ctx = await browser.createBrowserContext();
            try {
              const page = await ctx.newPage();
              await page.setViewport({ width: 1280, height: 900 });
              await page.setUserAgent(PROFILE_CRAWLER_UA);
              await page.setExtraHTTPHeaders({ "Accept-Language": "id-ID,id;q=0.9" });
              const { page: raw, fromTab } = await readVenueMapsPage(page, t.mapsUrl);
              const parsed = parseVenueMapsPage(raw, t.mapsUrl, now);
              const failure = validateVenueMapsRead(raw, parsed);
              if (!failure) {
                if (fromTab || attempt === 2) {
                  parsedResult = parsed;
                  break;
                }
                overviewBackup = parsed;
              } else {
                lastError = failure;
              }
            } finally {
              await ctx.close().catch(() => undefined); // ZERO-FALLBACK: konteks yang frame-nya putus dibersihkan oleh browser.close().
            }
          }
          const accepted = parsedResult ?? overviewBackup;
          if (!accepted || accepted.rating === null) {
            throw new Error(lastError ?? "rating dan ulasan Google Maps tidak terbaca");
          }
          for (const row of rows) {
            const r = await db.competitor.updateMany({
              where: { id: row.id, version: row.version },
              data: {
                rating: accepted.rating,
                reviewCount: accepted.reviewCount,
                ratingSource: "Google Maps",
                ratingSourceUrl: t.mapsUrl,
                ratingObservedAt: now,
                version: { increment: 1 },
              },
            });
            if (r.count !== 1) throw new Error("OCC conflict");
          }
          updated.push(`${t.key} ${accepted.rating}`);
          reviewsInserted += (await ingestScrapedReviews(rows[0].id, t.ownOutlet.competitorName, accepted.reviews)).inserted;
          continue;
        }

        // Listing hotel resort dan pesaing dibuka di konteks terisolasi agar cookie tidak memicu tampilan terbatas Google Maps.
        const ctx = await browser.createBrowserContext();
        try {
          const page = await ctx.newPage();
          await page.setViewport({ width: 1280, height: 900 });
          await page.setUserAgent(PROFILE_CRAWLER_UA);
          await page.setExtraHTTPHeaders({ "Accept-Language": "id-ID,id;q=0.9" });
          await page.goto(`${t.mapsUrl}${t.mapsUrl.includes("?") ? "&" : "?"}hl=id`, { waitUntil: "domcontentloaded" });
          await page.waitForSelector("div.F7nice", { timeout: 30_000 });
          const ratingText = await page.$eval("div.F7nice", (el) => (el as HTMLElement).innerText);
          const rating = parseMapsRatingFlexible(ratingText);
          if (rating === null) throw new Error("rating tidak terbaca di listing");
          const reviewCount = parseMapsReviewCount(ratingText);
          for (const row of rows) {
            const r = await db.competitor.updateMany({
              where: { id: row.id, version: row.version },
              data: {
                rating,
                reviewCount,
                ratingSource: "Google Maps",
                ratingSourceUrl: t.mapsUrl,
                ratingObservedAt: now,
                version: { increment: 1 },
              },
            });
            if (r.count !== 1) throw new Error("OCC conflict");
          }
          updated.push(`${t.key} ${rating}`);
        } finally {
          await ctx.close().catch(() => undefined); // ZERO-FALLBACK: konteks yang frame-nya putus dibersihkan oleh browser.close().
        }
      } catch (error) {
        failures.push(`${t.key}: ${(error as Error).message}`);
      }
    }
  } finally {
    await browser.close();
  }
  return { updated, failures, reviewsInserted };
}

/** Upsert potret bulan berjalan untuk keenam outlet (rating Google, indeks harga, jumlah ulasan tamu tercatat). */
export async function upsertMonthlySnapshots(month: string): Promise<number> {
  const { db } = await import("../db");
  const monthDate = new Date(`${month}T00:00:00Z`);
  let written = 0;
  for (const o of OWN_OUTLETS) {
    const row = await db.competitor.findFirst({ where: { name: o.competitorName }, select: { id: true, rating: true, ratingSource: true } });
    if (!row) continue;
    const reviewsRecorded = await db.competitorReview.count({
      where: { competitorId: row.id, archivedAt: null, ...GUEST_REVIEWS_ONLY },
    });
    const fields = {
      // Hanya rating yang sudah dibaca dari Google Maps yang dipotret; angka lama tanpa sumber tidak dipakai.
      googleRating: row.ratingSource === "Google Maps" ? row.rating : null,
      pricePositioningIndex: OUTLET_MARKET_SHARE_DATA[o.outletKey]?.pricePositioningIndex ?? null,
      reviewsRecorded,
      capturedAt: new Date(),
    };
    await db.outletMonthlySnapshot.upsert({
      where: { outletKey_month: { outletKey: o.outletKey, month: monthDate } },
      create: { outletKey: o.outletKey, month: monthDate, ...fields },
      update: { ...fields, version: { increment: 1 } },
    });
    written++;
  }
  return written;
}
