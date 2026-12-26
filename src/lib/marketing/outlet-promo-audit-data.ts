import "server-only";

import type { PrismaClient } from "@prisma/client";
import { cache } from "react";
import { withCache, withPropertySupabaseCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { getRevenueDays } from "@/lib/dashboard/dashboard-data";
import { revenueOutletFor } from "@/lib/dashboard/outlet-match";
import { resolveJournalOutlet } from "@/lib/dashboard/range-report";
import { buildRevenueCharts } from "@/lib/dashboard/revenue-trend";
import { db } from "@/lib/db";
import { todayISO } from "@/lib/format-date";
import { wibDay } from "@/lib/market/date-range";
import { instagramShortcodeFromUrl } from "@/lib/market/instagram-url";
import { outletForInstagramAccount } from "@/lib/market/marketing-sosmed";
import { OWN_OUTLETS } from "@/lib/market/outlet-ratings";
import { OWN_SITE_SOURCE, OWN_TEAM_SOURCE } from "@/lib/market/own-promos";
import { classifyPromoOrEvent, extractPromoPlainText, isArchivedPromoSource, NOT_PROMO_CATEGORY, OWN_SOCIAL_POST_CATEGORY } from "@/lib/market/promo-radar";
import { loadAllInstagramPosts, META_RECENT_POSTS_PER_ACCOUNT, type InstagramMediaItem } from "./meta-instagram";
import {
  buildOutletPromoPanels,
  periodComparisonWindow,
  promoSpan,
  REVENUE_OUTLET,
  summarizeOutletPromoSignals,
  type OutletPromoAuditData,
  type OutletPromoGraphSignal,
  type OutletSalesLine,
  type OwnPromoRow,
} from "./outlet-promo-audit";
import {
  extractPromoOffersFromCaption,
  isEventRecapOrGroupPost,
  parseEventDateRange,
  parsePromoDateRange,
  pickEventTitle,
  pickOfferTitle,
  reconcileOwnPromos,
  shouldPruneStoredInstagramPost,
  type OutletCatalogMenu,
} from "./outlet-promo-parse";
import { isOutletKey, OUTLET_KEYS, type OutletChoice, type OutletKey } from "./market-intelligence-types";

/** Promo yang mulai paling lama sekian hari sebelum periode masih dibaca: program bulanan dan kartu situs bisa panjang. */
const LOOKBACK_DAYS = 120;
const SOCIAL_SOURCE = /instagram|tiktok|facebook/i;
const SALES_PAGE = 1000;

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n").filter(Boolean).at(-1)?.slice(0, 160) ?? "galat tanpa pesan";

export interface CachedMetaSnapshot {
  posts: InstagramMediaItem[];
  connected: string[];
  unreadable: string[];
  problem: string | null;
}

const META_MEMO_MS = CACHE_TTL.marketingSosmed * 1000;
/**
 * Jeda singkat circuit-breaker (30 detik) khusus saat Meta Graph API baru saja gagal/timeout:
 * tetap menolak secara jujur (Zero Fallback, tidak pernah menyimpan hasil kosong palsu ke cache 5 menit),
 * sekaligus mencegah tiap permintaan beruntun pada `/api/market-intelligence/summary` menunggu timeout 15 detik ulang.
 */
const META_FAILURE_COOLDOWN_MS = 30_000;
let metaMemo: { at: number; promise: Promise<CachedMetaSnapshot> } | null = null;
let metaFailureCooldown: { until: number; message: string } | null = null;

/** Mengosongkan memo snapshot Meta IG di memori proses saat "Perbarui Semua Data" atau mutasi sosmed. */
export function clearOutletPromoMetaMemo(): void {
  metaMemo = null;
  metaFailureCooldown = null;
}

/**
 * Postingan Instagram Meta di-cache terpusat pada CACHE_TAGS.marketingSosmed & CACHE_TAGS.outletPromoMetaIg
 * dengan memo proses TTL 5 menit di atas `withCache` (sehingga panggilan di luar `unstable_cache` seperti
 * skrip/benchmark/build graf tidak memukul HTTPS Graph API berulang). Kegagalan dilempar jujur dan memicu
 * jeda circuit-breaker 30 detik agar tidak memblokir permintaan beruntun saat upstream Meta sedang gangguan.
 */
export const loadCachedMetaSnapshot = cache(async (): Promise<CachedMetaSnapshot> => {
  const now = Date.now();
  if (metaMemo && now - metaMemo.at < META_MEMO_MS) return metaMemo.promise;
  if (metaFailureCooldown && now < metaFailureCooldown.until) {
    throw new Error(metaFailureCooldown.message);
  }
  const promise = withCache(
    async () => {
      const result = await loadAllInstagramPosts(process.env, { fresh: true, limit: META_RECENT_POSTS_PER_ACCOUNT });
      if (result.posts.length === 0 && result.problem) {
        throw new Error(result.problem);
      }
      return {
        posts: result.posts,
        connected: result.accounts.map((a) => a.username.toLowerCase()),
        unreadable: result.unreadable,
        problem: result.problem,
      };
    },
    ["mi-outlet-promo-meta-ig", "v2"],
    { tags: [CACHE_TAGS.marketingSosmed, CACHE_TAGS.outletPromoMetaIg], revalidate: CACHE_TTL.marketingSosmed },
  );
  metaMemo = { at: now, promise };
  // ZERO-FALLBACK: kegagalan Meta tidak boleh tersimpan sebagai sukses di memo proses; catat circuit-breaker singkat 30 dtk.
  promise.then(
    () => {
      metaFailureCooldown = null;
    },
    (err: unknown) => {
      if (metaMemo?.promise === promise) metaMemo = null;
      metaFailureCooldown = {
        until: Date.now() + META_FAILURE_COOLDOWN_MS,
        message: reason(err),
      };
    },
  );
  return promise;
});

function buildCatalogMap(
  rows: readonly { outlet_name: string; description: string; category: string }[],
  foNames: readonly string[],
): Map<string, OutletCatalogMenu[]> {
  const byOutlet = new Map<string, OutletCatalogMenu[]>();
  for (const r of rows) {
    const mappedOutlet = revenueOutletFor(resolveJournalOutlet(r.outlet_name, [...foNames]));
    const list = byOutlet.get(mappedOutlet) ?? [];
    if (!list.some((x) => x.description === r.description)) {
      list.push({ description: r.description, category: r.category });
    }
    byOutlet.set(mappedOutlet, list);
  }
  return byOutlet;
}

/** Nama outlet F/O di laporan Turnover; baris jurnal menyimpan nama departemen terpotong 12 huruf. */
const getFoOutletNames = cache(async (propertyId: string): Promise<string[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["fo-outlet-names"],
    tags: [CACHE_TAGS.vhpMeetings(propertyId)],
    revalidate: CACHE_TTL.vhp,
    query: async (supabase) => {
      const { data, error } = await supabase
        .from("weekly_outlet_metrics")
        .select("outlet_name, weekly_meetings!inner(property_id)")
        .eq("weekly_meetings.property_id", propertyId)
        .limit(5000);
      if (error) throw new Error(error.message);
      return [...new Set(((data ?? []) as { outlet_name: string }[]).map((r) => r.outlet_name))];
    },
  }),
);

/**
 * Katalog nama menu kasir VHP 12 bulan terakhir: menggabungkan `menu_names` (POS) dan daftar artikel `Front Office`
 * (`source = 'fo'`), sehingga kamar (Lodging) tetap dikenali walau rentang terpilih belum memuat unggahan F/O Journal.
 */
const getVhpMenuCatalog = cache(async (propertyId: string, sinceDate: string, foNames: readonly string[]): Promise<Map<string, OutletCatalogMenu[]>> => {
  const rows = await withPropertySupabaseCache({
    propertyId,
    keyParts: ["audit-promo-menu-catalog-v2", sinceDate],
    tags: [CACHE_TAGS.vhpSales(propertyId)],
    revalidate: CACHE_TTL.vhp,
    query: async (supabase) => {
      const out: { outlet_name: string; description: string; category: string }[] = [];
      for (let from = 0; ; from += SALES_PAGE) {
        const { data, error } = await supabase
          .rpc("menu_names", { p_property: propertyId, p_from: sinceDate })
          .range(from, from + SALES_PAGE - 1);
        if (error) throw new Error(error.message);
        const batch = (data ?? []) as { outlet_name: string; description: string }[];
        for (const r of batch) out.push({ outlet_name: r.outlet_name, description: r.description, category: "" });
        if (batch.length < SALES_PAGE) break;
      }
      // Artikel Front Office (Lodging) tidak termasuk di RPC menu_names (source <> 'fo'), muat entri uniknya.
      const { data: foItems, error: foErr } = await supabase
        .from("weekly_sales_lines")
        .select("outlet_name, description, category")
        .eq("property_id", propertyId)
        .eq("outlet_name", "Front Office")
        .eq("source", "fo")
        .gte("sale_date", sinceDate)
        .limit(1000);
      if (!foErr && foItems) {
        const seenFo = new Set<string>();
        for (const r of foItems as { outlet_name: string; description: string; category: string | null }[]) {
          if (seenFo.has(r.description)) continue;
          seenFo.add(r.description);
          out.push({ outlet_name: r.outlet_name, description: r.description, category: r.category ?? "" });
        }
      }
      return out;
    },
  });
  return buildCatalogMap(rows, foNames);
});

/**
 * Penjualan harian per artikel satu outlet kasir VHP pada [fromDate, toDate].
 * Diagregasikan per (saleDate, description, category, source) sebelum masuk Next.js Data Cache agar ukuran entri
 * per outlet selalu jauh di bawah batas 2 MB unstable_cache.
 */
const getSingleOutletSalesLines = cache(
  async (propertyId: string, rawOutlet: string, fromDate: string, toDate: string): Promise<OutletSalesLine[]> =>
    withPropertySupabaseCache({
      propertyId,
      keyParts: ["audit-promo-sales-agg-v1", rawOutlet, fromDate, toDate],
      tags: [CACHE_TAGS.vhpSales(propertyId)],
      revalidate: CACHE_TTL.vhp,
      query: async (supabase) => {
        type RawRow = {
          sale_date: string;
          outlet_name: string;
          description: string;
          category: string | null;
          qty: number | null;
          sales_amount: number | null;
          source: string | null;
        };
        const agg = new Map<string, OutletSalesLine>();
        for (let from = 0; ; from += SALES_PAGE) {
          const { data, error } = await supabase
            .from("weekly_sales_lines")
            .select("sale_date, outlet_name, description, category, qty, sales_amount, source")
            .eq("property_id", propertyId)
            .eq("outlet_name", rawOutlet)
            .gte("sale_date", fromDate)
            .lte("sale_date", toDate)
            .order("id", { ascending: true })
            .range(from, from + SALES_PAGE - 1);
          if (error) throw new Error(error.message);
          const batch = (data ?? []) as RawRow[];
          for (const r of batch) {
            const cat = r.category ?? "";
            const src = r.source ?? "pos";
            const key = `${r.sale_date}|${r.description}|${cat}|${src}`;
            const cur = agg.get(key);
            const qty = Number(r.qty ?? 0);
            const amount = Number(r.sales_amount ?? 0);
            if (cur) {
              cur.qty += qty;
              cur.amount += amount;
            } else {
              agg.set(key, {
                saleDate: r.sale_date,
                outletName: r.outlet_name,
                description: r.description,
                category: cat,
                qty,
                amount,
                source: src,
              });
            }
          }
          if (batch.length < SALES_PAGE) break;
        }
        return [...agg.values()];
      },
    }),
);

function instagramAuthorFromUrl(sourceUrl: string | null): string | null {
  const m = sourceUrl?.match(/instagram\.com\/([A-Za-z0-9._]+)\/(?:p|reel|tv)\//i);
  return m ? m[1].toLowerCase() : null;
}

function storedSocialAccount(description: string | null, sourceUrl: string | null): string | null {
  if (description?.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(description) as { account?: unknown };
      if (typeof parsed.account === "string" && parsed.account.trim()) {
        return parsed.account.trim().replace(/^@/, "").toLowerCase();
      }
    } catch {
      // Lanjut baca handle dari URL bila JSON rusak.
    }
  }
  return instagramAuthorFromUrl(sourceUrl);
}

/**
 * Menggabungkan promo dan event terjadwal Sanghyang hanya dari kanal hidup (tanpa daftar tim marketing):
 * 1. Postingan Instagram hidup dari Graph API Meta (otomatis menangkap promo baru, periode tertulis, & event terjadwal).
 * 2. Baris CompetitorPromotion milik outlet Sanghyang dari situs resmi (sanghyang.com/offers) dan postingan media sosial
 *    tersimpan (akun non-Meta, riwayat lebih lama, dan kolaborasi mitra yang tidak dikembalikan endpoint media akun Meta).
 * Postingan IG lama yang dihapus/diganti pada akun Meta yang sama otomatis digugurkan.
 */
export async function loadOwnPromoRows(
  startDate: string,
  endDate: string,
  client: PrismaClient = db,
  opts?: { includeLiveMeta?: boolean },
): Promise<{ promos: OwnPromoRow[]; metaNote: string | null; metaConnectedAccounts: string[] }> {
  const includeLiveMeta = opts?.includeLiveMeta !== false;
  const outletByName = new Map<string, OutletKey>();
  for (const o of OWN_OUTLETS) if (isOutletKey(o.outletKey)) outletByName.set(o.competitorName, o.outletKey);
  const lower = new Date(`${addDays(startDate, -LOOKBACK_DAYS)}T00:00:00+07:00`);
  // Lebarkan batas atas +14 hari agar postingan yang tayang sesudah endDate namun periode tertulisnya mulai sebelum endDate tetap terbaca.
  const upper = new Date(`${addDays(endDate, 14)}T23:59:59+07:00`);

  let metaNote: string | null = null;
  const emptyMeta: CachedMetaSnapshot = { posts: [], connected: [], unreadable: [], problem: null };
  const [metaSnapshot, rows] = await Promise.all([
    includeLiveMeta
      ? loadCachedMetaSnapshot().catch((err): CachedMetaSnapshot => {
          // ZERO-FALLBACK: kegagalan Meta tidak menghentikan pembacaan DB dan tidak ikut di-cache, namun dicatat jelas.
          console.warn("[audit-promo-outlet] Instagram Meta tidak terbaca:", reason(err));
          metaNote = `Postingan terbaru Meta belum terbaca (${reason(err)}), penanda memakai data tersimpan.`;
          return { posts: [], connected: [], unreadable: [], problem: reason(err) };
        })
      : Promise.resolve(emptyMeta),
    client.competitorPromotion.findMany({
      where: {
        competitor: { name: { in: [...outletByName.keys()] } },
        category: { not: NOT_PROMO_CATEGORY },
        source: { not: OWN_TEAM_SOURCE },
        NOT: [{ source: { contains: "(versi lama" } }, { source: { contains: "(duplikat" } }],
        // Postingan sosmed historis (2021–2025) memiliki createdAt baru saat di-scrape, jadi filter createdAt hanya
        // berlaku bagi kartu situs resmi (OWN_SITE_SOURCE) yang rentang terlihatnya memakai firstSeen/lastSeen.
        OR: [
          { source: OWN_SITE_SOURCE, OR: [{ startsAt: { gte: lower } }, { createdAt: { gte: lower } }, { endsAt: { gte: lower } }] },
          { source: { not: OWN_SITE_SOURCE }, OR: [{ startsAt: { gte: lower } }, { endsAt: { gte: lower } }] },
        ],
        AND: [{ OR: [{ startsAt: { lte: upper } }, { source: OWN_SITE_SOURCE, createdAt: { lte: upper } }] }],
      },
      select: {
        id: true,
        title: true,
        category: true,
        promotionType: true,
        description: true,
        kind: true,
        status: true,
        source: true,
        sourceUrl: true,
        price: true,
        discount: true,
        details: true,
        terms: true,
        startsAt: true,
        endsAt: true,
        capturedAt: true,
        createdAt: true,
        competitor: { select: { name: true } },
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    }),
  ]);

  const out: OwnPromoRow[] = [];

  // 1. Indeks akun Meta yang aktif terbaca untuk deteksi postingan baru dan penghapusan postingan yang sudah diganti.
  const unreadableMeta = new Set(metaSnapshot.unreadable.map((u) => u.toLowerCase()));
  const readableMetaAccounts = new Set(metaSnapshot.connected.filter((a) => !unreadableMeta.has(a)));
  const metaOldestDayByAccount = new Map<string, string>();
  const metaLiveShortcodes = new Set<string>();

  for (const item of metaSnapshot.posts) {
    const at = new Date(item.timestamp);
    if (Number.isNaN(at.getTime())) continue;
    const postedDay = wibDay(at);
    const acc = item.outlet_username.trim().replace(/^@/, "").toLowerCase();
    const prevOldest = metaOldestDayByAccount.get(acc);
    if (!prevOldest || postedDay < prevOldest) metaOldestDayByAccount.set(acc, postedDay);

    const code = instagramShortcodeFromUrl(item.permalink);
    if (code) metaLiveShortcodes.add(code);

    const caption = item.caption ?? "";
    if (!caption.trim()) continue;
    const offers = extractPromoOffersFromCaption(caption, acc, postedDay);
    if (offers.length > 0) {
      for (let i = 0; i < offers.length; i++) {
        const offer = offers[i];
        out.push({
          id: `meta:${item.id}:${i}`,
          outlet: offer.outlet,
          entryKind: "promo",
          title: offer.title,
          body: offer.body,
          source: "Instagram (Meta)",
          url: item.permalink,
          origin: "postingan",
          status: "active",
          start: offer.start,
          end: offer.end,
          firstSeen: postedDay,
          lastSeen: postedDay,
        });
      }
      continue;
    }

    const fallbackTitle = pickOfferTitle(caption);
    const cls = classifyPromoOrEvent({
      title: fallbackTitle,
      category: OWN_SOCIAL_POST_CATEGORY,
      description: caption,
      source: "Instagram",
    });

    if (cls === "event") {
      if (isEventRecapOrGroupPost(caption)) continue;
      const eventSpan = parseEventDateRange(caption, postedDay, null);
      if (!eventSpan) continue;
      out.push({
        id: `meta:${item.id}:event`,
        outlet: outletForInstagramAccount(acc, caption),
        entryKind: "event",
        title: pickEventTitle(caption),
        body: caption,
        source: "Instagram (Meta)",
        url: item.permalink,
        origin: "postingan",
        status: "active",
        start: eventSpan.from,
        end: eventSpan.to,
        firstSeen: postedDay,
        lastSeen: postedDay,
      });
      continue;
    }

    // Promo Meta valid tanpa angka diskon eksplisit (mis. Early Bird, Flash Sale, Voucher) tetap setara dengan jalur DB.
    if (cls === "promo") {
      const parsed = parsePromoDateRange(caption, postedDay);
      out.push({
        id: `meta:${item.id}:0`,
        outlet: outletForInstagramAccount(acc, caption),
        entryKind: "promo",
        title: fallbackTitle,
        body: caption,
        source: "Instagram (Meta)",
        url: item.permalink,
        origin: "postingan",
        status: "active",
        start: parsed ? parsed.from : postedDay,
        end: parsed ? parsed.to : null,
        firstSeen: postedDay,
        lastSeen: postedDay,
      });
    }
  }

  // 2. Baris DB CompetitorPromotion dari kanal hidup (situs resmi & postingan sosmed tersimpan; tanpa daftar tim marketing).
  for (const r of rows) {
    if (r.source === OWN_TEAM_SOURCE) continue;
    if (isArchivedPromoSource(r.source)) continue;
    const outlet = outletByName.get(r.competitor.name);
    if (!outlet) continue;

    const isOfficialSite = r.source === OWN_SITE_SOURCE;
    const isSocial = SOCIAL_SOURCE.test(r.source) || r.category === OWN_SOCIAL_POST_CATEGORY;
    if (!isOfficialSite && !isSocial) continue;
    const postedDay = wibDay(r.startsAt);

    const cls = classifyPromoOrEvent(r);
    if (cls !== "promo" && cls !== "event") continue;

    if (isSocial && /instagram/i.test(r.source)) {
      const code = instagramShortcodeFromUrl(r.sourceUrl);
      const acc = storedSocialAccount(r.description, r.sourceUrl);
      const urlAuthor = instagramAuthorFromUrl(r.sourceUrl);
      if (
        shouldPruneStoredInstagramPost({
          shortcode: code,
          account: acc,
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

    const { title, body } = extractPromoPlainText(r);

    if (cls === "event") {
      if (!isSocial) continue;
      const caption = body || title || r.title;
      if (isEventRecapOrGroupPost(caption)) continue;
      const explicitEndsAt = r.endsAt ? wibDay(r.endsAt) : null;
      const eventSpan = parseEventDateRange(caption, postedDay, explicitEndsAt);
      if (!eventSpan) continue;
      out.push({
        id: r.id,
        outlet,
        entryKind: "event",
        title: pickEventTitle(caption),
        body: caption,
        source: r.source,
        url: r.sourceUrl,
        origin: "postingan",
        status: r.status,
        promotionType: r.promotionType ?? null,
        rawCategory: r.category ?? null,
        start: eventSpan.from,
        end: eventSpan.to,
        firstSeen: wibDay(r.createdAt),
        lastSeen: wibDay(r.capturedAt),
      });
      continue;
    }

    if (isSocial) {
      const acc = storedSocialAccount(r.description, r.sourceUrl) ?? "";
      const caption = body || title || r.title;
      const offers = extractPromoOffersFromCaption(caption, acc, postedDay, outlet);
      if (offers.length > 0) {
        for (let i = 0; i < offers.length; i++) {
          const offer = offers[i];
          out.push({
            id: offers.length === 1 ? r.id : `${r.id}:${i}`,
            outlet: offer.outlet,
            entryKind: "promo",
            title: offer.title,
            body: offer.body,
            source: r.source,
            url: r.sourceUrl,
            origin: "postingan",
            status: r.status,
            promotionType: r.promotionType ?? null,
            rawCategory: r.category ?? null,
            start: offer.start,
            end: offer.end ?? (r.endsAt ? wibDay(r.endsAt) : null),
            firstSeen: wibDay(r.createdAt),
            lastSeen: wibDay(r.capturedAt),
          });
        }
        continue;
      }
    }

    const origin = isOfficialSite ? "situs" : "postingan";
    const parsedFromText = !r.endsAt ? parsePromoDateRange(`${title}\n${body}`, postedDay) : null;

    out.push({
      id: r.id,
      outlet,
      entryKind: "promo",
      title: title || body.split("\n")[0] || r.title,
      body,
      source: r.source,
      url: r.sourceUrl,
      origin,
      status: r.status,
      promotionType: r.promotionType ?? null,
      rawCategory: r.category ?? null,
      start: parsedFromText ? parsedFromText.from : postedDay,
      end: r.endsAt ? wibDay(r.endsAt) : (parsedFromText?.to ?? null),
      firstSeen: wibDay(r.createdAt),
      lastSeen: wibDay(r.capturedAt),
    });
  }

  return { promos: out, metaNote, metaConnectedAccounts: metaSnapshot.connected };
}

/** Outlet mentah di `weekly_sales_lines` yang membentuk kasir VHP target (Room Service & Banquet masuk d'Bistro). */
function rawSalesOutletsFor(outlet: OutletChoice): string[] {
  const revOutlets = outlet === "all" ? [...new Set(OUTLET_KEYS.map((k) => REVENUE_OUTLET[k]))] : [REVENUE_OUTLET[outlet]];
  const raw = new Set<string>(revOutlets);
  if (revOutlets.includes("d'Bistro")) {
    raw.add("Room Service");
    raw.add("Banquet");
  }
  return [...raw];
}

/**
 * Data Audit Promo Outlet untuk periode dan outlet terpilih. Revenue dibaca dari roll-up kasir yang sama dengan grafik
 * dasbor (revenue_by_day), dan efek tiap promo dihitung dari penjualan menu kasir (weekly_sales_lines) yang cocok.
 */
export async function loadOutletPromoAudit(
  propertyId: string,
  startDate: string,
  endDate: string,
  outlet: OutletChoice,
): Promise<OutletPromoAuditData> {
  let promos: OwnPromoRow[] = [];
  let promoProblem: string | null = null;
  try {
    const loaded = await loadOwnPromoRows(startDate, endDate);
    promos = loaded.promos;
    if (loaded.metaNote) promoProblem = loaded.metaNote;
  } catch (error) {
    // ZERO-FALLBACK: grafik revenue tetap tampil tanpa penanda, dan alasannya ditulis di kartu.
    console.error("[audit-promo-outlet] promo Sanghyang tidak terbaca:", error);
    promoProblem = `Daftar promo Sanghyang tidak bisa dibaca: ${reason(error)}`;
  }

  const today = todayISO();
  const reconciled = reconcileOwnPromos(promos);
  const comparison = periodComparisonWindow(startDate, endDate);

  // Muat revenue_by_day dan salesLines mundur minimal sampai `comparison.from` (previousPeriodMeta)
  // agar periode pembanding seragam selalu utuh, termasuk untuk filter 90 hari atau rentang panjang.
  let earliest = comparison.from;
  let latest = endDate;
  for (const p of reconciled) {
    const span = promoSpan(p);
    if (span.to < startDate || span.from > endDate) continue;
    if (span.from < earliest) earliest = span.from;
    const boundedTo = span.to > today ? today : span.to;
    if (boundedTo > latest) latest = boundedTo;
  }
  const years: string[] = [];
  for (let y = Number(earliest.slice(0, 4)); y <= Number(latest.slice(0, 4)); y++) years.push(String(y));

  const catalogSince = addDays(today, -365);
  // Muat penjualan lintas seluruh outlet VHP secara paralel per-outlet cache (< 600 KB/outlet) agar klik promo/event
  // dapat menampilkan rincian barang terjual di outlet target maupun setiap outlet lain pada rentang tanggal yg sama.
  const rawOutlets = rawSalesOutletsFor("all");

  try {
    const foNames = await getFoOutletNames(propertyId);
    const [catalogByOutlet, perOutletSales, ...perYear] = await Promise.all([
      getVhpMenuCatalog(propertyId, catalogSince, foNames),
      Promise.all(rawOutlets.map((rawName) => getSingleOutletSalesLines(propertyId, rawName, earliest, latest))),
      ...years.map((y) => getRevenueDays(propertyId, y)),
    ]);
    const salesLines: OutletSalesLine[] = perOutletSales.flat().map((l) => {
      const resolvedRaw = resolveJournalOutlet(l.outletName, foNames);
      return {
        ...l,
        rawOutletName: resolvedRaw,
        outletName: revenueOutletFor(resolvedRaw),
      };
    });
    const charts = buildRevenueCharts({
      months: [],
      categories: [],
      days: perYear.flat().map((r) => ({ sale_date: r.sale_date, outlet_name: r.outlet_name, revenue: Number(r.revenue ?? 0) })),
      outletFor: (raw) => revenueOutletFor(resolveJournalOutlet(raw, foNames)),
    });
    return {
      panels: buildOutletPromoPanels({
        charts,
        promos,
        startDate,
        endDate,
        outlet,
        salesLines,
        catalogByOutlet,
        today,
        salesLoadedUntil: latest,
      }),
      dataUntil: charts.lastDay,
      problem: promoProblem,
    };
  } catch (error) {
    console.error("[audit-promo-outlet] revenue kasir tidak terbaca:", error);
    return { panels: [], dataUntil: null, problem: `Revenue kasir tidak bisa dibaca: ${reason(error)}` };
  }
}

const UUID_RE = /^[0-9a-f-]{36}$/i;

function isMissingOperationalSchemaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; meta?: { code?: unknown; message?: unknown }; message?: unknown };
  const pgCode = typeof err.meta?.code === "string" ? err.meta.code : "";
  if (pgCode === "42P01" || pgCode === "42883") return true;
  const msg = `${typeof err.message === "string" ? err.message : ""} ${typeof err.meta?.message === "string" ? err.meta.message : ""}`;
  return err.code === "P2010" && /(42P01|42883|does not exist)/i.test(msg);
}

async function resolveGraphPropertyId(explicitPropertyId: string | null | undefined, client: PrismaClient): Promise<string | null> {
  const direct = explicitPropertyId?.trim();
  if (direct && UUID_RE.test(direct)) return direct;
  const fromEnv = process.env.MARKETING_PROPERTY_ID?.trim();
  if (fromEnv && UUID_RE.test(fromEnv)) return fromEnv;
  try {
    const rows = await client.$queryRaw<{ id: string }[]>`
      select id::text as id from public.properties order by created_at asc limit 1
    `;
    return rows[0]?.id ?? null;
  } catch (error) {
    // ZERO-FALLBACK: tabel properti mungkin belum tersedia di lingkungan uji terisolasi; catat tanpa membocorkan data tiruan.
    console.warn("[audit-promo-outlet] gagal membaca propertyId untuk Knowledge Graph:", reason(error));
    return null;
  }
}

export interface LoadOutletPromoSignalsOptions {
  client?: PrismaClient;
}

/**
 * Pemuat server ringan untuk Knowledge Graph dan grounding AI (ADR-014):
 * membaca data operasional VHP langsung lewat PostgreSQL (`client.$queryRaw`, tanpa PostgREST HTTPS berulang)
 * dan langsung mereduksinya ke `OutletPromoGraphSignal[]` yang 100% BEBAS RUPIAH (tanpa field sales/amount dan tanpa teks "Rp").
 */
export async function loadOutletPromoSignalsForGraph(
  propertyId: string | null | undefined,
  startDate: string,
  endDate: string,
  opts?: LoadOutletPromoSignalsOptions,
): Promise<OutletPromoGraphSignal[]> {
  const client = opts?.client ?? db;
  const resolved = await resolveGraphPropertyId(propertyId, client);
  if (!resolved) return [];

  const today = todayISO();
  const catalogSince = addDays(today, -365);

  let promos: OwnPromoRow[] = [];
  let foRows: { outlet_name: string }[] = [];
  let catalogRows: { outlet_name: string; description: string; category: string }[] = [];

  try {
    const [loadedPromos, foResult, catalogResult] = await Promise.all([
      loadOwnPromoRows(startDate, endDate, client).catch((error): { promos: OwnPromoRow[]; metaNote: string | null } => {
        console.warn("[audit-promo-outlet] promo Sanghyang tidak terbaca untuk KG:", reason(error));
        return { promos: [], metaNote: reason(error) };
      }),
      client.$queryRaw<{ outlet_name: string }[]>`
        select distinct m.outlet_name
        from public.weekly_outlet_metrics m
        inner join public.weekly_meetings w on w.id = m.meeting_id
        where w.property_id = ${resolved}::uuid
      `,
      client.$queryRaw<{ outlet_name: string; description: string; category: string }[]>`
        select outlet_name, description, ''::text as category
        from public.menu_names(${resolved}::uuid, ${catalogSince}::date)
        union all
        select distinct outlet_name, description, coalesce(category, '') as category
        from public.weekly_sales_lines
        where property_id = ${resolved}::uuid
          and outlet_name = 'Front Office'
          and source = 'fo'
          and sale_date >= ${catalogSince}::date
      `,
    ]);
    promos = loadedPromos.promos;
    foRows = foResult;
    catalogRows = catalogResult;
  } catch (error) {
    if (isMissingOperationalSchemaError(error)) {
      console.warn("[audit-promo-outlet] skema operasional VHP belum tersedia untuk KG:", reason(error));
      return [];
    }
    console.error("[audit-promo-outlet] gagal memuat katalog/outlet VHP untuk KG:", error);
    return [];
  }

  if (promos.length === 0) return [];

  const reconciled = reconcileOwnPromos(promos);
  const comparison = periodComparisonWindow(startDate, endDate);
  let earliest = comparison.from;
  let latest = endDate;
  for (const p of reconciled) {
    const span = promoSpan(p);
    if (span.to < startDate || span.from > endDate) continue;
    if (span.from < earliest) earliest = span.from;
    const boundedTo = span.to > today ? today : span.to;
    if (boundedTo > latest) latest = boundedTo;
  }
  const revenueTo = today > latest ? today : latest;
  const rawOutlets = rawSalesOutletsFor("all");

  try {
    const [salesRows, revenueRows] = await Promise.all([
      client.$queryRaw<
        {
          sale_date: string;
          outlet_name: string;
          description: string;
          category: string;
          source: string;
          qty: number;
          sales_amount: number;
        }[]
      >`
        select
          to_char(sale_date, 'YYYY-MM-DD') as sale_date,
          outlet_name,
          description,
          coalesce(category, '') as category,
          coalesce(source, 'pos') as source,
          coalesce(sum(qty), 0)::double precision as qty,
          coalesce(sum(sales_amount), 0)::double precision as sales_amount
        from public.weekly_sales_lines
        where property_id = ${resolved}::uuid
          and outlet_name = any(${rawOutlets}::text[])
          and sale_date >= ${earliest}::date
          and sale_date <= ${latest}::date
        group by sale_date, outlet_name, description, coalesce(category, ''), coalesce(source, 'pos')
      `,
      client.$queryRaw<{ sale_date: string; outlet_name: string; revenue: number }[]>`
        select
          to_char(sale_date, 'YYYY-MM-DD') as sale_date,
          outlet_name,
          coalesce(revenue, 0)::double precision as revenue
        from public.revenue_by_day(${resolved}::uuid, ${earliest}::date, ${revenueTo}::date)
      `,
    ]);

    const foNames = foRows.map((r) => r.outlet_name);
    const catalogByOutlet = buildCatalogMap(catalogRows, foNames);
    const salesLines: OutletSalesLine[] = salesRows.map((l) => {
      const resolvedRaw = resolveJournalOutlet(l.outlet_name, foNames);
      return {
        saleDate: l.sale_date,
        rawOutletName: resolvedRaw,
        outletName: revenueOutletFor(resolvedRaw),
        description: l.description,
        category: l.category,
        qty: Number(l.qty ?? 0),
        amount: Number(l.sales_amount ?? 0),
        source: l.source,
      };
    });
    const charts = buildRevenueCharts({
      months: [],
      categories: [],
      days: revenueRows.map((r) => ({ sale_date: r.sale_date, outlet_name: r.outlet_name, revenue: Number(r.revenue ?? 0) })),
      outletFor: (raw) => revenueOutletFor(resolveJournalOutlet(raw, foNames)),
    });

    const panels = buildOutletPromoPanels({
      charts,
      promos,
      startDate,
      endDate,
      outlet: "all",
      salesLines,
      catalogByOutlet,
      today,
      salesLoadedUntil: latest,
      includeSalesBreakdown: false,
    });
    return summarizeOutletPromoSignals(panels);
  } catch (error) {
    if (isMissingOperationalSchemaError(error)) {
      console.warn("[audit-promo-outlet] fungsi/tabel VHP belum tersedia untuk KG:", reason(error));
      return [];
    }
    console.error("[audit-promo-outlet] gagal memuat sinyal promo VHP untuk KG:", error);
    return [];
  }
}
