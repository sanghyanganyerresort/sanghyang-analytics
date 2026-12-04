/**
 * Agregator spesifikasi tempat, fasilitas, visual, dan ulasan terstruktur (Fase P6).
 * Menggabungkan registri Competitor, CompetitorFact, ROOM_SIZES, VisualInsight,
 * dan reviewTopicsOf dalam satu kontrak data bersih dengan ketertelusuran sumber (provenance).
 */
import { cache } from "react";
import { withCachedMap } from "../cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "../cache/tags";
import { db } from "../db";
import { loadFacts, type StoredFact } from "./competitor-facts";
import { galleryPhotosOf, isShownPhoto, type GalleryPhoto } from "./competitor-gallery";
import { ROOM_SIZES, type RoomSize } from "./hotel-compset";
import { getVisualInsight } from "./competitor-visual-insights";
import { SOCIAL_POST_CATEGORY, type OutletKey } from "./outlet-filters";
import { OWN_SOCIAL_POST_CATEGORY } from "./promo-radar";
import { reviewTopicsOf } from "./review-topics";
import {
  extractInstagramShortcode,
  isSignedSocialCdnUrlExpired,
  validateSocialImageUrl,
} from "./social-thumbnail";

export interface PlaceFacilitySummary {
  /** Smart TV (Android/Google TV dengan aplikasi streaming); false jika TV biasa/flat-screen tanpa smart, null jika belum ada data. */
  smartTv: boolean | null;
  /** Catatan pembuktian spesifikasi TV. */
  smartTvNote: string | null;
  /** Ketersediaan fasilitas bathtub/kolam rendam pribadi di kamar; null jika belum ada data. */
  bathtub: boolean | null;
  /** Catatan tipe kamar atau pembuktian bathtub. */
  bathtubNote: string | null;
  /** Ketersediaan kolam renang infinity / sea pool; null jika belum ada data. */
  infinityPool: boolean | null;
  /** Jenis kolam renang (misal: "Infinity pool tebing", "Sea pool", "Lagoon outdoor"). */
  poolType: string | null;
  /** Ketersediaan pemandian air panas alami (natural hot spring); null jika belum ada data. */
  hotSpring: boolean | null;
  /** Catatan pembuktian fasilitas pemandian air panas. */
  hotSpringNote: string | null;
  /** Daftar ukuran kamar terverifikasi dalam m² (terurut naik). */
  roomSizesM2: number[];
  /** Label rentang luas kamar, misal "24–125 m²" atau null bila data kosong. */
  roomSizeRangeLabel: string | null;
  /** Daftar fasilitas unggulan kamar dan resor. */
  keyAmenities: string[];
  /** Konsep arsitektur atau gaya desain tempat usaha. */
  designStyle: string | null;
  /** Pembeda utama (USP) menurut pembacaan grounding resmi. */
  usp: string | null;
}

/** Rujukan sumber satu fakta; `url` null bila sumbernya catatan tanpa tautan, `observedAt` null bila tanggalnya tidak tercatat. */
export interface SourceRef {
  label: string;
  url: string | null;
  observedAt: string | null;
}

export type FacilitySourceKey = "roomCount" | "roomSize" | "smartTv" | "bathtub" | "pool" | "hotSpring" | "amenities" | "design";

/** Kunci fakta CompetitorFact yang menjadi dasar tiap fasilitas di ringkasan. */
const FACILITY_FACT_KEYS: Record<FacilitySourceKey, string[]> = {
  roomCount: ["jumlah_kamar"],
  roomSize: ["luas_kamar"],
  smartTv: ["smart_tv"],
  bathtub: ["bathtub"],
  pool: ["infinity_pool"],
  hotSpring: ["hot_spring"],
  amenities: ["fasilitas_kamar"],
  design: ["konsep_desain"],
};

const OTA_HOST = /(booking|agoda|traveloka|tiket|trip|expedia|hotels|klook|bluepillow|hometogo|priceline|vio|tripadvisor)\./i;
const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, "") : url);

/** Label sumber dari alamatnya: situs resmi tempat itu, OTA, Google Maps, atau nama domain lain. */
export function sourceLabelForUrl(url: string, websiteUrl: string | null): string {
  const host = hostOf(url);
  if (websiteUrl && URL.canParse(websiteUrl) && host === hostOf(websiteUrl)) return `Situs resmi ${host}`;
  if (/google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(url)) return "Google Maps";
  if (OTA_HOST.test(host)) return `OTA ${host}`;
  return host;
}

export interface PlaceSpecs {
  /** Pengenal unik tempat (placeId kanonis, misal: 'sanghyang', 'aston_anyer', 'sunset_grill_sanghyang'). */
  placeId: string;
  /** Nama resmi tempat usaha. */
  name: string;
  /** UUID baris di basis data. */
  competitorId: string;
  /** Kategori usaha ('resort', 'hotel', 'resto', 'bar', 'spa'). */
  category: string | null;
  /** Kelompok usaha ('resort', 'resto', 'bar', 'spa'). */
  group: string | null;
  /** Daftar outlet Sanghyang yang beririsan dengan tempat ini. */
  outlets: string[];
  /** Apakah ini properti internal Sanghyang. */
  isSanghyang: boolean;
  /** Peran compset ('inti', 'benchmark', atau null). */
  compsetRole: string | null;
  /** Kelas bintang hotel (jika penginapan, null jika non-penginapan). */
  starRating: number | null;
  /** Jumlah kamar total (jika tercatat resmi). */
  roomCount: number | null;
  /** Jarak jalan darat dalam km dari Sanghyang. */
  roadKm: number | null;
  /** Waktu tempuh berkendara mobil dalam menit. */
  driveMinutes: number | null;
  /** Keterangan asal pengukuran jarak. */
  distanceSource: string | null;
  /** Tautan situs resmi tempat usaha. */
  websiteUrl: string | null;
  /** Tautan profil Google Maps. */
  mapsUrl: string | null;
  /** Ringkasan fasilitas terstruktur hasil grounding multi-sumber. */
  facilities: PlaceFacilitySummary;
  /** Wawasan visual arsitektur, suasana, dan foto galeri terverifikasi. */
  visual: {
    designStyle: string | null;
    ambience: string | null;
    keyElements: string[];
    materialsAndLighting: string | null;
    marketingOpportunity: string | null;
    photoUrls: string[];
  } | null;
  /** Ringkasan ulasan pengunjung Google Maps. */
  reviewHighlights: {
    topics: { label: string; count: number }[];
    topThemes: string[];
  };
  /** Daftar sumber data berprovenans sah (Zero Mock). */
  sources: { label: string; url: string; observedAt: string }[];
  /** Sumber per fasilitas di ringkasan (dari URL fakta yang mendasarinya). */
  facilitySources: Partial<Record<FacilitySourceKey, SourceRef>>;
}

/**
 * Memetakan daftar fakta mentah dan ukuran kamar menjadi ringkasan fasilitas terstruktur.
 */
export function summarizeFacilities(facts: StoredFact[], roomSizes: RoomSize[]): PlaceFacilitySummary {
  const factByKey = new Map<string, StoredFact>();
  for (const f of facts) {
    factByKey.set(f.key, f);
  }

  // 1. Smart TV
  let smartTv: boolean | null = null;
  let smartTvNote: string | null = null;
  const tvFact = factByKey.get("smart_tv");
  if (tvFact) {
    smartTvNote = tvFact.text;
    const lower = tvFact.text.toLowerCase();
    if (lower.includes("tidak ada") || lower.includes("tidak tersedia") || lower.includes("tidak disediakan")) {
      smartTv = false;
    } else if (lower.includes("smart tv") && !lower.includes("tidak disebut") && !lower.includes("bukan smart")) {
      smartTv = true;
    } else if (lower.includes("flat-screen") || lower.includes("layar datar") || lower.includes("tv kabel") || lower.includes("tv satelit") || lower.includes("televisi")) {
      smartTv = false;
    }
  }

  // 2. Bathtub
  let bathtub: boolean | null = null;
  let bathtubNote: string | null = null;
  const bathFact = factByKey.get("bathtub");
  if (bathFact) {
    bathtubNote = bathFact.text;
    const lower = bathFact.text.toLowerCase();
    if (lower.includes("tidak tersedia") || lower.includes("tidak disediakan") || lower.includes("hanya shower")) {
      bathtub = false;
    } else if (lower.includes("tersedia") || lower.includes("ada") || lower.includes("dilengkapi bathtub") || lower.includes("memiliki bathtub") || lower.includes("soaking bathtub")) {
      bathtub = true;
    }
  }

  // 3. Infinity Pool / Pool
  let infinityPool: boolean | null = null;
  let poolType: string | null = null;
  const poolFact = factByKey.get("infinity_pool");
  if (poolFact) {
    poolType = poolFact.text;
    const lower = poolFact.text.toLowerCase();
    if (lower.includes("tidak ada kolam")) {
      infinityPool = false;
    } else if (lower.includes("infinity") || lower.includes("sea pool") || lower.includes("tebing")) {
      infinityPool = true;
    } else if (lower.includes("kolam renang") || lower.includes("swimming pool") || lower.includes("lagoon")) {
      infinityPool = false;
    }
  }

  // 4. Hot Spring
  let hotSpring: boolean | null = null;
  let hotSpringNote: string | null = null;
  const hotFact = factByKey.get("hot_spring");
  if (hotFact) {
    hotSpringNote = hotFact.text;
    const lower = hotFact.text.toLowerCase();
    if (lower.includes("tidak ada") || lower.includes("tidak memiliki") || lower.includes("tidak tersedia")) {
      hotSpring = false;
    } else if (lower.includes("memiliki") || lower.includes("tersedia") || lower.includes("satu-satunya") || lower.includes("air panas") || lower.includes("hot spring")) {
      hotSpring = true;
    }
  }

  // 5. Luas Kamar (m²)
  const sizesSet = new Set<number>();
  for (const r of roomSizes) {
    if (r.sizeM2 && r.sizeM2 > 0) sizesSet.add(r.sizeM2);
  }
  const luasFact = factByKey.get("luas_kamar");
  if (luasFact) {
    const matches = luasFact.text.matchAll(/(\d{2,3})\s*(?:m²|m2|sqm)/gi);
    for (const m of matches) {
      const val = Number.parseInt(m[1], 10);
      if (val >= 10 && val <= 1000) sizesSet.add(val);
    }
  }
  const roomSizesM2 = Array.from(sizesSet).sort((a, b) => a - b);
  let roomSizeRangeLabel: string | null = null;
  if (roomSizesM2.length === 1) {
    roomSizeRangeLabel = `${roomSizesM2[0]} m²`;
  } else if (roomSizesM2.length > 1) {
    roomSizeRangeLabel = `${roomSizesM2[0]}–${roomSizesM2[roomSizesM2.length - 1]} m²`;
  }

  // 6. Fasilitas Kamar & Key Amenities
  const amenitiesSet = new Set<string>();
  const amFact = factByKey.get("fasilitas_kamar");
  if (amFact) {
    const rawItems = amFact.text.replace(/^Fasilitas kamar(?:\s*tercatat)?:\s*/i, "").split(/[,;]\s*/);
    for (const item of rawItems) {
      const trimmed = item.trim();
      if (trimmed && trimmed.length > 1) amenitiesSet.add(trimmed);
    }
  }
  // Tambahkan fasilitas spesifik jika ada
  if (hotSpring) amenitiesSet.add("Natural Hot Spring Aquamedic");
  if (bathtub) amenitiesSet.add("Bathtub");
  if (infinityPool) amenitiesSet.add("Infinity / Sea Pool");

  // 7. Desain & USP
  const designFact = factByKey.get("konsep_desain");
  const designStyle = designFact?.text ?? null;
  const uspFact = factByKey.get("review_menu") ?? factByKey.get("suasana");
  const usp = uspFact?.text ?? designStyle;

  return {
    smartTv,
    smartTvNote,
    bathtub,
    bathtubNote,
    infinityPool,
    poolType,
    hotSpring,
    hotSpringNote,
    roomSizesM2,
    roomSizeRangeLabel,
    keyAmenities: Array.from(amenitiesSet),
    designStyle,
    usp,
  };
}

/**
 * Memuat peta spesifikasi lengkap seluruh tempat usaha, opsional disaring per outletKey.
 * @param outletKey Filter outlet tertentu ('resort', 'sunset-grill', 'dbistro', 'dbar', 'dragon-beach-club', 'dspa')
 */
export const loadPlaceSpecsMap = cache(async (outletKey?: OutletKey | string): Promise<Map<string, PlaceSpecs>> => {
  const normalizedOutlet = outletKey && outletKey !== "all" ? String(outletKey) : "all";
  return withCachedMap(
    () => fetchPlaceSpecsMap(normalizedOutlet === "all" ? undefined : normalizedOutlet),
    ["mi-place-specs", normalizedOutlet],
    { tags: [CACHE_TAGS.marketSpecs, CACHE_TAGS.marketCompetitors], revalidate: CACHE_TTL.marketIntelligence },
  );
});

export interface InstagramFallbackPost {
  id: string;
  title: string;
  description: string | null;
  sourceUrl: string;
  imageUrl: string | null;
  capturedAt: Date;
}

export interface InstagramFallbackPhoto {
  postId: string;
  proxyUrl: string;
  postUrl: string;
  caption: string;
  observedAt: string;
}

const INSTAGRAM_NON_VENUE_NOISE_RE =
  /\b(sexy\s*dancer|dancer|petra\s*management|with\s+@|bareng|bersama|selfie|thank\s*(?:you|s|guys)|terima\s*kasih|selamat\s*(?:ulang\s*tahun|hari|datang)|happy\s*birthday|lowongan|hiring|rekrutmen|dicari|open\s*recruitment|giveaway)\b/i;

const INSTAGRAM_VENUE_CUE_RE =
  /\b(room|ruang|ruangan|interior|lounge|karaoke|bar|hall|vip|suite|villa|kamar|kolam|pool|spa|sauna|terrace|teras|deck|rooftop|pantai|beach|sunset|resto|restoran|cafe|kafe|dining|gazebo|pendopo|lobby|lobi|fasilitas|venue|tempat|suasana|ambience|view|pemandangan)\b/i;

const INSTAGRAM_SECONDARY_CUE_RE =
  /\b(cocktail|mocktail|menu|seafood|grill|buffet|sarapan|breakfast|dinner|club|clubbing|stage|panggung|live\s*music)\b/i;

const INSTAGRAM_FEED_POST_RE = /\/p\/[A-Za-z0-9_-]{8,16}\/?$/i;

function extractInstagramPostCaption(title: string, description: string | null): string {
  if (description && description.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(description) as { caption?: unknown };
      if (typeof parsed.caption === "string" && parsed.caption.trim()) {
        return parsed.caption.trim();
      }
    } catch {
      // Bukan JSON terstruktur; lanjutkan dengan judul postingan.
    }
  }
  return title.trim();
}

/**
 * Memilih foto venue/ruangan terbaik dari postingan Instagram resmi ketika galeri Google Maps/situs resmi
 * kosong atau seluruh fotonya dinilai tidak relevan.
 * Mengembalikan jalur proxy same-origin `/api/market-intelligence/social-thumbnail?id=<uuid>` (bebas SSRF & CORP).
 */
export function pickInstagramFallbackPhotos(
  posts: InstagramFallbackPost[],
  opts?: { nowMs?: number; maxPhotos?: number },
): InstagramFallbackPhoto[] {
  const nowMs = opts?.nowMs ?? Date.now();
  const maxPhotos = opts?.maxPhotos ?? 3;

  const ranked: Array<{ score: number; capturedMs: number; shortcode: string; item: InstagramFallbackPhoto }> = [];

  for (const post of posts) {
    const shortcode = extractInstagramShortcode(post.sourceUrl);
    if (!shortcode) continue;

    const caption = extractInstagramPostCaption(post.title, post.description);
    const searchText = `${post.title} ${caption}`.replace(/\s+/g, " ").trim();
    if (INSTAGRAM_NON_VENUE_NOISE_RE.test(searchText)) continue;

    const isLiveCdn = Boolean(
      validateSocialImageUrl(post.imageUrl) && !isSignedSocialCdnUrlExpired(post.imageUrl, nowMs),
    );
    const isFeedPhoto = INSTAGRAM_FEED_POST_RE.test(post.sourceUrl);
    const hasVenueCue = INSTAGRAM_VENUE_CUE_RE.test(searchText);
    const hasSecondaryCue = INSTAGRAM_SECONDARY_CUE_RE.test(searchText);

    if (!hasVenueCue && !hasSecondaryCue && !(isLiveCdn && isFeedPhoto)) continue;

    let score = 0;
    if (isLiveCdn) score += 100;
    if (hasVenueCue) score += 60;
    if (hasSecondaryCue) score += 20;
    if (isFeedPhoto) score += 20;

    const cleanCaption = caption
      .split(/\r?\n/)[0]
      ?.replace(/\s+/g, " ")
      .trim()
      .slice(0, 90) || post.title.trim().slice(0, 90) || "Foto Instagram resmi";

    ranked.push({
      score,
      capturedMs: post.capturedAt.getTime(),
      shortcode,
      item: {
        postId: post.id,
        proxyUrl: `/api/market-intelligence/social-thumbnail?id=${post.id}`,
        postUrl: post.sourceUrl,
        caption: cleanCaption,
        observedAt: post.capturedAt.toISOString().slice(0, 10),
      },
    });
  }

  ranked.sort((a, b) => b.score - a.score || b.capturedMs - a.capturedMs);

  const seenShortcodes = new Set<string>();
  const out: InstagramFallbackPhoto[] = [];
  for (const entry of ranked) {
    if (seenShortcodes.has(entry.shortcode)) continue;
    seenShortcodes.add(entry.shortcode);
    out.push(entry.item);
    if (out.length >= maxPhotos) break;
  }
  return out;
}

export interface ResolvedPlacePhotos {
  origin: "gallery" | "instagram" | "none";
  photoUrls: string[];
  instagramPicked: InstagramFallbackPhoto[];
}

/**
 * Menentukan daftar foto tempat dengan urutan prioritas:
 * 1. Foto galeri terverifikasi (Google Maps / situs resmi) yang hidup dan dinilai relevan.
 * 2. Fallback otomatis dari postingan Instagram resmi ketika galeri kosong atau semua foto Maps ditolak.
 */
export function resolvePlacePhotoUrls(input: {
  galleryPhotos: GalleryPhoto[];
  visualPhotoUrls: string[] | null | undefined;
  instagramPosts: InstagramFallbackPost[];
  nowMs?: number;
  maxInstagramPhotos?: number;
}): ResolvedPlacePhotos {
  const shown = input.galleryPhotos.filter(isShownPhoto);
  const shownUrls = shown.map((p) => p.url);
  const shownSet = new Set(shownUrls);

  const curated = (input.visualPhotoUrls ?? []).filter((u) => shownSet.has(u));
  if (curated.length > 0) {
    return { origin: "gallery", photoUrls: curated, instagramPicked: [] };
  }
  if (shownUrls.length > 0) {
    return { origin: "gallery", photoUrls: shownUrls, instagramPicked: [] };
  }

  const instagramPicked = pickInstagramFallbackPhotos(input.instagramPosts, {
    nowMs: input.nowMs,
    maxPhotos: input.maxInstagramPhotos,
  });
  if (instagramPicked.length > 0) {
    return {
      origin: "instagram",
      photoUrls: instagramPicked.map((item) => item.proxyUrl),
      instagramPicked,
    };
  }

  return { origin: "none", photoUrls: [], instagramPicked: [] };
}

export const MAX_IG_FALLBACK_CANDIDATES_PER_COMPETITOR = 60;

/**
 * Memuat kandidat foto fallback Instagram secara berbatas per kompetitor (`ROW_NUMBER()` di PostgreSQL)
 * dan hanya memproyeksikan cuplikan `caption` agar kueri galeri/spesifikasi tetap hemat egress (<50 KB)
 * walau akun kompetitor memiliki ribuan postingan tersinkron.
 */
export async function loadBoundedInstagramFallbackPosts(
  competitorIds: readonly string[],
  limitPerCompetitor = MAX_IG_FALLBACK_CANDIDATES_PER_COMPETITOR,
): Promise<Map<string, InstagramFallbackPost[]>> {
  const byComp = new Map<string, InstagramFallbackPost[]>();
  const uniqueIds = [...new Set(competitorIds.filter(Boolean))];
  if (uniqueIds.length === 0 || limitPerCompetitor <= 0) return byComp;

  const rows =
    typeof db.$queryRaw === "function"
      ? await db.$queryRaw<
          Array<{
            id: string;
            competitorId: string;
            title: string;
            description: string | null;
            sourceUrl: string | null;
            imageUrl: string | null;
            capturedAt: Date | string;
          }>
        >`
          SELECT id::text AS id, "competitorId"::text AS "competitorId", title, description, "sourceUrl", "imageUrl", "capturedAt"
          FROM (
            SELECT
              id,
              "competitorId",
              title,
              CASE
                WHEN description IS NOT NULL
                  AND left(btrim(description, E' \t\r\n'), 1) = '{'
                  AND pg_input_is_valid(description, 'jsonb')
                THEN jsonb_build_object('caption', left(coalesce((description::jsonb)->>'caption', ''), 400))::text
                ELSE NULL
              END AS description,
              "sourceUrl",
              "imageUrl",
              "capturedAt",
              ROW_NUMBER() OVER (PARTITION BY "competitorId" ORDER BY "capturedAt" DESC, id DESC) AS rn
            FROM "CompetitorPromotion"
            WHERE "competitorId" = ANY(${uniqueIds}::uuid[])
              AND category IN (${SOCIAL_POST_CATEGORY}, ${OWN_SOCIAL_POST_CATEGORY})
              AND "sourceUrl" IS NOT NULL
              AND strpos("sourceUrl", 'instagram.com') > 0
          ) ranked
          WHERE rn <= ${limitPerCompetitor}
          ORDER BY "competitorId", "capturedAt" DESC, id DESC
        `
      : await db.competitorPromotion.findMany({
          where: {
            competitorId: { in: uniqueIds },
            category: { in: [SOCIAL_POST_CATEGORY, OWN_SOCIAL_POST_CATEGORY] },
            sourceUrl: { contains: "instagram.com" },
          },
          orderBy: { capturedAt: "desc" },
          take: uniqueIds.length * limitPerCompetitor,
          select: {
            id: true,
            competitorId: true,
            title: true,
            description: true,
            sourceUrl: true,
            imageUrl: true,
            capturedAt: true,
          },
        });

  for (const row of rows) {
    if (!row.sourceUrl) continue;
    const list = byComp.get(row.competitorId) ?? [];
    if (list.length >= limitPerCompetitor) continue;
    list.push({
      id: row.id,
      title: row.title,
      description: row.description,
      sourceUrl: row.sourceUrl,
      imageUrl: row.imageUrl,
      capturedAt: row.capturedAt instanceof Date ? row.capturedAt : new Date(row.capturedAt),
    });
    byComp.set(row.competitorId, list);
  }
  return byComp;
}

async function fetchPlaceSpecsMap(outletKey?: OutletKey | string): Promise<Map<string, PlaceSpecs>> {
  const where: Record<string, unknown> = {
    active: true,
    placeId: { not: null },
  };

  if (outletKey && outletKey !== "all") {
    where.outlets = { has: outletKey };
  }

  const competitors = await db.competitor.findMany({
    where,
    orderBy: [{ group: "asc" }, { roadKm: "asc" }, { name: "asc" }],
  });

  const competitorIds = competitors.map((c) => c.id);
  const factsByCompetitor = await loadFacts(competitorIds);

  // Tempat tanpa foto galeri relevan (kosong atau semua foto Google Maps ditolak) otomatis mengambil foto dari Instagram resmi.
  const missingPhotoCompIds: string[] = [];
  for (const c of competitors) {
    const placeId = c.placeId as string;
    const shown = galleryPhotosOf(placeId).filter(isShownPhoto);
    if (shown.length === 0) missingPhotoCompIds.push(c.id);
  }

  const instagramPostsByCompetitor = await loadBoundedInstagramFallbackPosts(missingPhotoCompIds);

  const resultMap = new Map<string, PlaceSpecs>();

  for (const c of competitors) {
    const placeId = c.placeId as string;
    const isSanghyang = placeId === "sanghyang" || placeId.endsWith("_sanghyang");
    const facts = factsByCompetitor.get(c.id) ?? [];

    // Ambil ukuran kamar dari ROOM_SIZES
    const hotelSizes = ROOM_SIZES.filter(
      (r) => r.hotelId === placeId || (placeId === "aston_anyer" && r.hotelId === "aston") || (placeId === "novus_jiva" && r.hotelId === "novus_jiva"),
    );

    const facilities = summarizeFacilities(facts, hotelSizes);

    // Visual insights + resolusi foto galeri resmi dengan fallback Instagram otomatis
    const vi = getVisualInsight(placeId);
    const resolvedPhotos = resolvePlacePhotoUrls({
      galleryPhotos: galleryPhotosOf(placeId),
      visualPhotoUrls: vi?.photoUrls,
      instagramPosts: instagramPostsByCompetitor.get(c.id) ?? [],
    });

    const visual = vi
      ? {
          designStyle: vi.designStyle ?? null,
          ambience: vi.ambience ?? null,
          keyElements: vi.keyVisualElements ?? [],
          materialsAndLighting: vi.materialsAndLighting ?? null,
          marketingOpportunity: vi.marketingOpportunity ?? null,
          photoUrls: resolvedPhotos.photoUrls,
        }
      : resolvedPhotos.photoUrls.length > 0
        ? {
            designStyle: null,
            ambience: null,
            keyElements: [],
            materialsAndLighting: null,
            marketingOpportunity: null,
            photoUrls: resolvedPhotos.photoUrls,
          }
        : null;

    // Review highlights dari reviewTopicsOf
    const reviewData = reviewTopicsOf(c.name);
    const reviewHighlights = {
      topics: reviewData?.topics ?? [],
      topThemes: (reviewData?.topics ?? []).slice(0, 5).map((t) => t.label),
    };

    // Susun sumber data (Zero Mock provenance). Tanggal pengamatan yang tidak tercatat tidak diganti tanggal hari ini.
    const sourcesMap = new Map<string, { label: string; url: string; observedAt: string }>();
    const latestFactDateFrom = (url: string | null) => {
      if (!url || !URL.canParse(url)) return null;
      const host = hostOf(url);
      const dates = facts.filter((f) => f.sourceUrl && hostOf(f.sourceUrl) === host).map((f) => f.observedAt.slice(0, 10));
      return dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null;
    };

    // Tanggal situs resmi = fakta terbaru yang dibaca dari host situs itu. verifiedAt adalah tanggal periksa daftar
    // kompetitor, bukan tanggal situsnya dibaca.
    const websiteObserved = latestFactDateFrom(c.websiteUrl);
    if (c.websiteUrl && websiteObserved) {
      sourcesMap.set(c.websiteUrl, {
        label: isSanghyang ? "Situs resmi Sanghyang" : sourceLabelForUrl(c.websiteUrl, c.websiteUrl),
        url: c.websiteUrl,
        observedAt: websiteObserved,
      });
    }

    if (c.mapsUrl && c.ratingObservedAt) {
      sourcesMap.set(c.mapsUrl, {
        label: "Profil Google Maps",
        url: c.mapsUrl,
        observedAt: c.ratingObservedAt.toISOString().slice(0, 10),
      });
    }

    for (const f of facts) {
      if (f.sourceUrl && !sourcesMap.has(f.sourceUrl)) {
        sourcesMap.set(f.sourceUrl, {
          label: sourceLabelForUrl(f.sourceUrl, c.websiteUrl),
          url: f.sourceUrl,
          observedAt: f.observedAt,
        });
      }
    }

    if (reviewData?.url && !sourcesMap.has(reviewData.url)) {
      sourcesMap.set(reviewData.url, {
        label: "Topik ulasan Google Maps",
        url: reviewData.url,
        observedAt: reviewData.observedAt,
      });
    }

    for (const hs of hotelSizes) {
      if (hs.sourceUrl && !sourcesMap.has(hs.sourceUrl)) {
        sourcesMap.set(hs.sourceUrl, {
          label: `Luas kamar ${hs.room} (${sourceLabelForUrl(hs.sourceUrl, c.websiteUrl)})`,
          url: hs.sourceUrl,
          observedAt: hs.checkedAt,
        });
      }
    }

    if (resolvedPhotos.origin === "instagram" && resolvedPhotos.instagramPicked.length > 0) {
      const igSourceUrl = c.instagramUrl ?? resolvedPhotos.instagramPicked[0].postUrl;
      if (igSourceUrl && !sourcesMap.has(igSourceUrl)) {
        sourcesMap.set(igSourceUrl, {
          label: "Foto Instagram resmi",
          url: igSourceUrl,
          observedAt: resolvedPhotos.instagramPicked[0].observedAt,
        });
      }
    }

    const facilitySources: Partial<Record<FacilitySourceKey, SourceRef>> = {};
    for (const [key, factKeys] of Object.entries(FACILITY_FACT_KEYS) as [FacilitySourceKey, string[]][]) {
      const fact = facts.find((f) => factKeys.includes(f.key) && f.sourceUrl);
      if (fact) {
        facilitySources[key] = { label: sourceLabelForUrl(fact.sourceUrl, c.websiteUrl), url: fact.sourceUrl, observedAt: fact.observedAt.slice(0, 10) };
      }
    }
    const sizeSource = hotelSizes.find((hs) => hs.sourceUrl);
    if (!facilitySources.roomSize && sizeSource?.sourceUrl) {
      facilitySources.roomSize = { label: sourceLabelForUrl(sizeSource.sourceUrl, c.websiteUrl), url: sizeSource.sourceUrl, observedAt: sizeSource.checkedAt };
    }
    if (!facilitySources.design && vi?.designStyle) {
      const galleryOutlet = c.outlets[0];
      facilitySources.design = {
        label: "Galeri foto Google Maps",
        url: galleryOutlet ? `/galeri-kompetitor?outlet=${encodeURIComponent(galleryOutlet)}` : null,
        observedAt: null,
      };
    }

    const specs: PlaceSpecs = {
      placeId,
      name: c.name,
      competitorId: c.id,
      category: c.category,
      group: c.group,
      outlets: c.outlets,
      isSanghyang,
      compsetRole: c.compsetRole,
      starRating: c.starRating,
      roomCount: c.roomCount,
      roadKm: c.roadKm,
      driveMinutes: c.driveMinutes,
      distanceSource: c.distanceSource,
      websiteUrl: c.websiteUrl,
      mapsUrl: c.mapsUrl,
      facilities,
      visual,
      reviewHighlights,
      sources: Array.from(sourcesMap.values()),
      facilitySources,
    };

    resultMap.set(placeId, specs);
  }

  return resultMap;
}

/**
 * Mengambil spesifikasi satu tempat usaha berdasarkan placeId atau nama.
 */
export async function getPlaceSpecs(placeIdOrName: string, outletKey?: OutletKey | string): Promise<PlaceSpecs | null> {
  const map = await loadPlaceSpecsMap(outletKey);
  const byId = map.get(placeIdOrName);
  if (byId) return byId;

  // Coba pencarian toleran berdasarkan nama atau lowercase placeId
  const lower = placeIdOrName.toLowerCase().trim();
  for (const specs of map.values()) {
    if (specs.placeId.toLowerCase() === lower || specs.name.toLowerCase() === lower) {
      return specs;
    }
  }
  return null;
}
