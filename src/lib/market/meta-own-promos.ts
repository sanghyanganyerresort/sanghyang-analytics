/**
 * Menyelaraskan promo & event Sanghyang pada /api/market-intelligence/summary dengan postingan Instagram hidup
 * dari Graph API Meta (sumber kebenaran yang sama dengan Media Sosial & Audit Promo Outlet).
 *
 * Tanpa langkah ini, postingan baru di @sanghyangresort atau @sunsetgrillsanghyang (termasuk kolaborasi
 * #DragonBeachClub dengan rentang tanggal tertulis seperti "Periode 21-30 November 2026") tidak muncul di
 * tab Promo & Event sampai Ekstensi Chrome disinkronkan manual.
 */
import type { InstagramMediaItem } from "../marketing/meta-instagram";
import {
  extractPromoOffersFromCaption,
  isEventRecapOrGroupPost,
  parseEventDateRange,
  parsePromoDateRange,
  pickEventTitle,
  pickOfferTitle,
  shouldPruneStoredInstagramPost,
} from "../marketing/outlet-promo-parse";
import { promoInRange, wibDay, wibDayStart, type DayRange } from "./date-range";
import { IG_RESERVED_PATHS, instagramShortcodeFromUrl } from "./instagram-url";
import { outletForInstagramAccount } from "./marketing-sosmed";
import type { OutletKey, PromoVenue } from "./outlet-filters";
import { OWN_OUTLETS } from "./outlet-ratings";
import { offerNumbers } from "./own-promos";
import {
  classifyPromoOrEvent,
  isPromoWithinRecencyWindow,
  OWN_SOCIAL_POST_CATEGORY,
  type PromoPlatform,
} from "./promo-radar";
import type { PromotionTypeKey } from "./promo-type";

const DAY_MS = 86_400_000;
const OUTLET_NAME_BY_KEY = new Map<OutletKey, string>(
  OWN_OUTLETS.map((o) => [o.outletKey as OutletKey, o.competitorName]),
);

export interface OwnMetaRadarItem {
  id: string;
  competitorName: string;
  competitorOutlets: string[];
  competitorIsLodging: boolean;
  competitorVenues: PromoVenue[];
  competitorRoadKm: number | null;
  competitorHandle: string;
  platform: PromoPlatform;
  sources?: { platform: PromoPlatform; url: string; label: string }[];
  title: string;
  category: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  price: number | null;
  originalPrice: number | null;
  discount: number | null;
  source: string;
  sourceUrl: string;
  imageUrl: string | null;
  status: "active" | "upcoming" | "expired";
  counterStrategy: string;
  kind: "promo" | "event" | null;
  promotionType: PromotionTypeKey | null;
  details: string[];
  terms: string[];
  startWritten: boolean;
  isOwn?: boolean;
  metrics?: { views?: number | null; likes?: number | null; comments?: number | null; shares?: number | null } | null;
}

export interface MetaOwnPromoSnapshot {
  posts: readonly InstagramMediaItem[];
  connected: readonly string[];
  unreadable: readonly string[];
}

function wibDayEndDate(day: string): Date | null {
  const start = wibDayStart(day);
  return start ? new Date(start.getTime() + DAY_MS - 1) : null;
}

function instagramAuthorFromUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (!/(^|\.)instagram\.com$/i.test(parsed.hostname)) return null;
    const firstSeg = parsed.pathname.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
    if (!firstSeg || IG_RESERVED_PATHS.has(firstSeg)) return null;
    return firstSeg;
  } catch {
    return null;
  }
}

function statusForSpan(startsAt: Date, endsAt: Date | null, now: Date): "active" | "upcoming" | "expired" {
  if (endsAt && endsAt < now) return "expired";
  if (startsAt > now) return "upcoming";
  return "active";
}

function inferOwnPromoType(text: string, price: number | null, discount: number | null): PromotionTypeKey | null {
  if (discount !== null) return "potongan_harga";
  if (/\b(free|gratis|buy\s+\d+\s+get|beli\s+\d+\s+gratis|complimentary)\b/i.test(text)) return "bonus_tambahan";
  if (/\b(paket|package|bundling)\b/i.test(text)) return "paket_bundling";
  if (price !== null) return "harga_spesial";
  return null;
}

function makeMetaItem(params: {
  id: string;
  outlet: OutletKey;
  handle: string;
  kind: "promo" | "event";
  title: string;
  body: string;
  startsAt: Date;
  endsAt: Date | null;
  postedAt: Date;
  permalink: string;
  imageUrl: string | null;
  likes: number | null;
  comments: number | null;
  now: Date;
}): OwnMetaRadarItem {
  const competitorName = OUTLET_NAME_BY_KEY.get(params.outlet) ?? "Sanghyang Indah Spa Resort";
  const nums = params.kind === "promo" ? offerNumbers(`${params.title} ${params.body}`) : { price: null, discount: null };
  const promotionType =
    params.kind === "promo" ? inferOwnPromoType(`${params.title} ${params.body}`, nums.price, nums.discount) : null;

  return {
    id: params.id,
    competitorName,
    competitorOutlets: [params.outlet],
    competitorIsLodging: params.outlet === "resort",
    competitorVenues: [],
    competitorRoadKm: 0,
    competitorHandle: `@${params.handle}`,
    platform: "instagram",
    sources: [{ platform: "instagram", url: params.permalink, label: "Instagram" }],
    title: params.title,
    category: OWN_SOCIAL_POST_CATEGORY,
    description: params.body,
    startsAt: params.startsAt.toISOString(),
    endsAt: params.endsAt ? params.endsAt.toISOString() : null,
    price: nums.price,
    originalPrice: null,
    discount: nums.discount,
    source: "Instagram",
    sourceUrl: params.permalink,
    imageUrl: params.imageUrl,
    status: statusForSpan(params.startsAt, params.endsAt, params.now),
    counterStrategy: "",
    kind: params.kind,
    promotionType,
    details: [],
    terms: [],
    startWritten: true,
    isOwn: true,
    metrics: {
      views: null,
      likes: params.likes,
      comments: params.comments,
      shares: null,
    },
  };
}

/**
 * Mengubah daftar postingan Meta Instagram akun resmi Sanghyang menjadi item radar Promo & Event
 * yang disaring persis dengan aturan `promoInRange` dan jendela kesegaran 90 hari.
 */
export function buildMetaOwnRadarPromos(
  posts: readonly InstagramMediaItem[],
  range: DayRange,
  now: Date,
): OwnMetaRadarItem[] {
  const out: OwnMetaRadarItem[] = [];

  for (const post of posts) {
    const postedAt = new Date(post.timestamp);
    if (Number.isNaN(postedAt.getTime())) continue;
    const caption = (post.caption ?? "").trim();
    if (!caption) continue;

    const postedDay = wibDay(postedAt);
    const acc = post.outlet_username.trim().replace(/^@/, "").toLowerCase();
    const imageUrl = post.thumbnail_url ?? post.media_url ?? null;
    const likes = typeof post.like_count === "number" && Number.isFinite(post.like_count) ? post.like_count : null;
    const comments =
      typeof post.comments_count === "number" && Number.isFinite(post.comments_count) ? post.comments_count : null;

    const splitOffers = extractPromoOffersFromCaption(caption, acc, postedDay);
    if (splitOffers.length > 0) {
      for (let i = 0; i < splitOffers.length; i++) {
        const offer = splitOffers[i];
        const startsAt = wibDayStart(offer.start) ?? postedAt;
        const endsAt = offer.end ? wibDayEndDate(offer.end) : null;
        const candidate = makeMetaItem({
          id: `meta:${post.id}:${i}`,
          outlet: offer.outlet,
          handle: acc,
          kind: "promo",
          title: offer.title,
          body: offer.body,
          startsAt,
          endsAt,
          postedAt,
          permalink: post.permalink,
          imageUrl,
          likes,
          comments,
          now,
        });
        if (
          promoInRange({ ...candidate, startsAt, endsAt, capturedAt: postedAt }, range, now, "promo") &&
          isPromoWithinRecencyWindow({ startsAt, endsAt }, range.to)
        ) {
          out.push(candidate);
        }
      }
      continue;
    }

    const fallbackTitle = pickOfferTitle(caption);
    const cls = classifyPromoOrEvent({
      title: fallbackTitle,
      category: OWN_SOCIAL_POST_CATEGORY,
      description: caption,
      source: "Instagram",
      sourceUrl: post.permalink,
    });
    if (!cls) continue;

    const outlet = outletForInstagramAccount(acc, caption);

    if (cls === "event") {
      const eventSpan = isEventRecapOrGroupPost(caption) ? null : parseEventDateRange(caption, postedDay, null);
      const startsAt = eventSpan ? (wibDayStart(eventSpan.from) ?? postedAt) : postedAt;
      const endsAt = eventSpan ? wibDayEndDate(eventSpan.to) : null;
      const candidate = makeMetaItem({
        id: `meta:${post.id}:event`,
        outlet,
        handle: acc,
        kind: "event",
        title: eventSpan ? pickEventTitle(caption) : fallbackTitle,
        body: caption,
        startsAt,
        endsAt,
        postedAt,
        permalink: post.permalink,
        imageUrl,
        likes,
        comments,
        now,
      });
      if (
        promoInRange({ ...candidate, startsAt, endsAt, capturedAt: postedAt }, range, now, "event") &&
        isPromoWithinRecencyWindow({ startsAt, endsAt }, range.to)
      ) {
        out.push(candidate);
      }
      continue;
    }

    const parsedPromoSpan = parsePromoDateRange(caption, postedDay);
    const startsAt = parsedPromoSpan ? (wibDayStart(parsedPromoSpan.from) ?? postedAt) : postedAt;
    const endsAt = parsedPromoSpan?.to ? wibDayEndDate(parsedPromoSpan.to) : null;
    const candidate = makeMetaItem({
      id: `meta:${post.id}:0`,
      outlet,
      handle: acc,
      kind: "promo",
      title: fallbackTitle,
      body: caption,
      startsAt,
      endsAt,
      postedAt,
      permalink: post.permalink,
      imageUrl,
      likes,
      comments,
      now,
    });
    if (
      promoInRange({ ...candidate, startsAt, endsAt, capturedAt: postedAt }, range, now, "promo") &&
      isPromoWithinRecencyWindow({ startsAt, endsAt }, range.to)
    ) {
      out.push(candidate);
    }
  }

  return out;
}

/**
 * Menggabungkan promo/event Meta IG hidup dengan baris `ownPromos` dari DB:
 * - Memakai versi Meta IG (punya tanggal periode tertulis & pemecahan multi-promo) bila shortcode IG cocok,
 *   sambil mempertahankan angka `views`/`shares` yang sudah terekam dari Ekstensi Chrome di DB.
 * - Menggugurkan postingan IG akun Meta yang sudah dihapus dari profil resmi.
 */
export function mergeMetaOwnRadarPromos<T extends OwnMetaRadarItem>(params: {
  dbOwnPromos: readonly T[];
  metaSnapshot: MetaOwnPromoSnapshot;
  range: DayRange;
  now: Date;
}): T[] {
  const { dbOwnPromos, metaSnapshot, range, now } = params;
  if (metaSnapshot.posts.length === 0 && metaSnapshot.connected.length === 0) {
    return [...dbOwnPromos];
  }

  const unreadableMeta = new Set(metaSnapshot.unreadable.map((u) => u.toLowerCase()));
  const readableMetaAccounts = new Set(metaSnapshot.connected.map((a) => a.toLowerCase()).filter((a) => !unreadableMeta.has(a)));
  const metaOldestDayByAccount = new Map<string, string>();
  const metaLiveShortcodes = new Set<string>();

  for (const post of metaSnapshot.posts) {
    const at = new Date(post.timestamp);
    if (Number.isNaN(at.getTime())) continue;
    const postedDay = wibDay(at);
    const acc = post.outlet_username.trim().replace(/^@/, "").toLowerCase();
    const prevOldest = metaOldestDayByAccount.get(acc);
    if (!prevOldest || postedDay < prevOldest) metaOldestDayByAccount.set(acc, postedDay);
    const code = instagramShortcodeFromUrl(post.permalink);
    if (code) metaLiveShortcodes.add(code);
  }

  const dbMetricsByCode = new Map<string, OwnMetaRadarItem["metrics"]>();
  for (const row of dbOwnPromos) {
    if (row.platform !== "instagram") continue;
    const code = instagramShortcodeFromUrl(row.sourceUrl);
    if (code && row.metrics) dbMetricsByCode.set(code, row.metrics);
  }

  const metaItems = buildMetaOwnRadarPromos(metaSnapshot.posts, range, now).map((item) => {
    const code = instagramShortcodeFromUrl(item.sourceUrl);
    const prevMetrics = code ? dbMetricsByCode.get(code) : null;
    if (!prevMetrics) return item as T;
    return {
      ...item,
      metrics: {
        views: item.metrics?.views ?? prevMetrics.views ?? null,
        likes: item.metrics?.likes ?? prevMetrics.likes ?? null,
        comments: item.metrics?.comments ?? prevMetrics.comments ?? null,
        shares: item.metrics?.shares ?? prevMetrics.shares ?? null,
      },
    } as T;
  });

  const metaHandledCodes = new Set(
    metaItems.map((m) => instagramShortcodeFromUrl(m.sourceUrl)).filter((c): c is string => Boolean(c)),
  );

  const keptDb: T[] = [];
  for (const row of dbOwnPromos) {
    if (row.platform === "instagram") {
      const code = instagramShortcodeFromUrl(row.sourceUrl);
      if (code && metaHandledCodes.has(code)) continue;
      const postedDate = new Date(row.startsAt);
      const postedDay = Number.isNaN(postedDate.getTime()) ? "" : wibDay(postedDate);
      const handle = row.competitorHandle.replace(/^@/, "").trim().toLowerCase() || null;
      const urlAuthor = instagramAuthorFromUrl(row.sourceUrl);
      if (
        postedDay &&
        shouldPruneStoredInstagramPost({
          shortcode: code,
          account: handle,
          urlAuthor,
          postedDay,
          metaLiveShortcodes,
          readableMetaAccounts,
          metaOldestDayByAccount,
        })
      ) {
        continue;
      }
    }
    keptDb.push(row);
  }

  return [...metaItems, ...keptDb];
}
