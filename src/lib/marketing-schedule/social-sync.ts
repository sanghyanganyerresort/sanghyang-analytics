import "server-only";

import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import { addIsoDays } from "@/lib/forecast/calendar-features";
import { todayISO } from "@/lib/format-date";
import { instagramShortcodeFromUrl } from "@/lib/market/instagram-url";
import { POST_WINDOW_DAYS, promoLifecycle, promoSpan, type OwnPromoRow } from "@/lib/marketing/outlet-promo-audit";
import { loadOwnPromoRows } from "@/lib/marketing/outlet-promo-audit-data";
import { parsePromoDateRange, reconcileOwnPromos } from "@/lib/marketing/outlet-promo-parse";
import { rethrowMappedPgError } from "./repository";
import { classifyCampaignCategory, type CampaignCategoryKey } from "./campaign-category";
import {
  isSafePublicHttpUrl,
  isScheduleOutletKey,
  normalizeScheduleOutletKey,
  type MarketingScheduleItem,
  type ScheduleOutletKey,
  type ScheduleSourcePlatform,
  type ScheduleStatus,
} from "./types";

const DEFAULT_SINCE_ISO = "2026-01-01";
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DBAR_KEYWORD_RE = /\bd['’`]?\s*bar\b|karaoke/i;
const SYNC_TRANSACTION_TIMEOUT_MS = 20_000;

export type SocialSyncDbClient = PrismaClient | Prisma.TransactionClient;

export interface TrackedSocialPromoCandidate {
  sourceRef: string;
  outletKey: ScheduleOutletKey;
  itemKind: "promo" | "event";
  campaignCategory: CampaignCategoryKey;
  title: string;
  description: string;
  startDate: string;
  endDate: string;
  status: ScheduleStatus;
  progressPct: number;
  channel: string;
  sourcePlatform: ScheduleSourcePlatform;
  sourceUrl: string | null;
}

export interface CollectTrackedSocialPromosResult {
  candidates: TrackedSocialPromoCandidate[];
  metaConnectedAccounts: string[];
  metaNote: string | null;
  checkedAt: string;
}

export interface SyncSocialPromosResult {
  created: number;
  updated: number;
  skipped: number;
  trackedCount: number;
  metaConnectedAccounts: string[];
  metaNote: string | null;
  checkedAt: string;
  collected: CollectTrackedSocialPromosResult;
}

interface SocialPromoEventRow {
  id: string;
  post_date: string;
  platform: string;
  outlet_name: string;
  promo_title: string;
  menu_keyword: string;
  post_url: string | null;
  notes: string | null;
  source_post_id: string | null;
}

interface ExistingScheduleRow {
  id: string;
  source_ref: string;
  outlet_key: string;
  item_kind: string;
  campaign_category: string;
  title: string;
  description: string;
  start_date: string;
  end_date: string;
  status: string;
  progress_pct: number;
  channel: string;
  source_platform: string | null;
  source_url: string | null;
  is_archived: boolean;
  user_edited: boolean;
  version: number;
}

async function runInTx<T>(
  client: SocialSyncDbClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  opts?: { timeout?: number },
): Promise<T> {
  if ("$transaction" in client && typeof client.$transaction === "function") {
    return opts ? client.$transaction(fn, opts) : client.$transaction(fn);
  }
  return fn(client);
}

export function defaultUntilIso(today: string, referenceDate: Date = new Date()): string {
  const year = Number(today.slice(0, 4));
  const baseYear = Number.isFinite(year) && year >= 2000 ? year : referenceDate.getUTCFullYear();
  return `${baseYear + 1}-12-31`;
}

/**
 * Memproyeksikan status baris `social_sync` tersimpan (`userEdited === false`) yang tanggal berakhirnya
 * sudah lewat (`endDate < todayIso`) menjadi `completed` (`progressPct = 100`) secara dinamis di runtime,
 * agar promo/event sosmed yang berakhir di akhir tahun langsung masuk daftar riwayat saat pergantian hari/tahun
 * tanpa menunggu siklus sinkronisasi berikutnya.
 */
export function projectExpiredSocialSyncItems(
  items: readonly MarketingScheduleItem[],
  todayIso: string,
): MarketingScheduleItem[] {
  if (!ISO_DAY_RE.test(todayIso)) return [...items];
  return items.map((item) => {
    if (
      item.sourceType === "social_sync" &&
      !item.userEdited &&
      item.status !== "cancelled" &&
      ISO_DAY_RE.test(item.endDate) &&
      item.endDate < todayIso &&
      (item.status !== "completed" || item.progressPct < 100)
    ) {
      return {
        ...item,
        status: "completed",
        progressPct: 100,
      };
    }
    return item;
  });
}

function cleanBoundedText(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, maxLen).trim();
}

function cleanBoundedDescription(raw: string | null | undefined, maxLen = 4000): string {
  if (!raw) return "";
  return raw.replace(/\r\n/g, "\n").trim().slice(0, maxLen).trim();
}

function sanitizeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || !isSafePublicHttpUrl(trimmed)) return null;
  return trimmed;
}

function shortHash(value: string, len = 10): string {
  return createHash("sha256").update(value).digest("hex").slice(0, len);
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();
}

function slugifyTitle(title: string): string {
  return normalizeTitleKey(title)
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
}

function mapSocialPromoEventOutlet(outletName: string, contextText = ""): ScheduleOutletKey {
  const trimmed = outletName.trim().toLowerCase();
  if (isScheduleOutletKey(trimmed)) return normalizeScheduleOutletKey(trimmed);
  if (/sunset\s*grill/i.test(outletName)) return "sunset-grill";
  if (/dragon\s*beach\s*club|\bdbc\b/i.test(outletName)) {
    // Kasir bersama Dragon Beach Club (Indoor) mencakup promo D'Bar & Karaoke; pisahkan lewat kata kunci judul/catatan.
    if (DBAR_KEYWORD_RE.test(contextText)) return "dbar";
    return "dragon-beach-club";
  }
  if (DBAR_KEYWORD_RE.test(outletName)) return "dbar";
  if (/d['’`]?\s*bistro/i.test(outletName)) return "dbistro";
  if (/d['’`]?\s*spa|hot\s*spring|aquamedic/i.test(outletName)) return "dspa";
  if (/banquet|mice|meeting/i.test(outletName)) return "banquet";
  if (/sport|souvenir|recreation|aktivitas/i.test(outletName)) return "sport-recreation";
  return "resort";
}

function igDedupKeys(igCode: string, outletKey: ScheduleOutletKey): string[] {
  if (outletKey === "dragon-beach-club" || outletKey === "dbar") {
    return [`${igCode}:dragon-beach-club`, `${igCode}:dbar`];
  }
  return [`${igCode}:${outletKey}`];
}

function resolvePlatformAndChannel(
  source: string,
  origin: "postingan" | "situs",
  url: string | null,
): { sourcePlatform: ScheduleSourcePlatform; channel: string } {
  const lowerUrl = (url ?? "").toLowerCase();
  if (origin === "situs" || /situs\s*resmi|website|sanghyang\.com/i.test(source) || lowerUrl.includes("sanghyang.com")) {
    return { sourcePlatform: "website", channel: "Website Resmi" };
  }
  if (/tiktok/i.test(source) || lowerUrl.includes("tiktok.com")) {
    return { sourcePlatform: "tiktok", channel: "TikTok" };
  }
  if (/facebook|\bfb\b/i.test(source) || lowerUrl.includes("facebook.com") || lowerUrl.includes("fb.com")) {
    return { sourcePlatform: "facebook", channel: "Facebook" };
  }
  return { sourcePlatform: "instagram", channel: "Instagram" };
}

function resolveEventTablePlatformAndChannel(
  platform: string,
): { sourcePlatform: ScheduleSourcePlatform; channel: string } {
  const p = platform.trim().toLowerCase();
  if (p === "instagram") return { sourcePlatform: "instagram", channel: "Instagram" };
  if (p === "tiktok") return { sourcePlatform: "tiktok", channel: "TikTok" };
  if (p === "facebook") return { sourcePlatform: "facebook", channel: "Facebook" };
  return { sourcePlatform: "social_promo_events", channel: "Media Sosial" };
}

function statusAndProgressFromLifecycle(lifecycle: "aktif" | "berakhir" | "akan-datang"): {
  status: ScheduleStatus;
  progressPct: number;
} {
  if (lifecycle === "berakhir") return { status: "completed", progressPct: 100 };
  if (lifecycle === "akan-datang") return { status: "planned", progressPct: 0 };
  return { status: "active", progressPct: 50 };
}

function statusAndProgressFromDates(startDate: string, endDate: string, today: string): {
  status: ScheduleStatus;
  progressPct: number;
} {
  if (endDate < today) return { status: "completed", progressPct: 100 };
  if (startDate > today) return { status: "planned", progressPct: 0 };
  return { status: "active", progressPct: 50 };
}

function ensureUniqueSourceRef(baseRef: string, seenRefs: Set<string>): string {
  const base = baseRef.slice(0, 240);
  let candidate = base;
  let counter = 2;
  while (seenRefs.has(candidate)) {
    const suffix = `:${counter}`;
    candidate = `${base.slice(0, 240 - suffix.length)}${suffix}`;
    counter += 1;
  }
  seenRefs.add(candidate);
  return candidate;
}

function buildDeterministicSourceRef(params: {
  sourcePlatform: ScheduleSourcePlatform;
  outletKey: ScheduleOutletKey;
  startDate: string;
  title: string;
  sourceUrl: string | null;
  seenRefs: Set<string>;
}): string {
  const titleKey = normalizeTitleKey(params.title);
  const titleHash = shortHash(titleKey || params.title, 8);
  const igCode = instagramShortcodeFromUrl(params.sourceUrl);

  let base: string;
  if (igCode) {
    const primary = `ig:${igCode}:${params.outletKey}:${params.startDate}`;
    base = params.seenRefs.has(primary) ? `${primary}:${titleHash}` : primary;
  } else {
    const slug = slugifyTitle(params.title);
    const digest = shortHash(`${params.sourcePlatform}|${params.outletKey}|${params.startDate}|${titleKey}`, 10);
    base = slug
      ? `${params.sourcePlatform}:${params.outletKey}:${params.startDate}:${slug}-${digest}`
      : `${params.sourcePlatform}:${params.outletKey}:${params.startDate}:${digest}`;
  }

  return ensureUniqueSourceRef(base, params.seenRefs);
}

/**
 * Menggabungkan snapshot berulang kartu penawaran situs resmi (`origin === "situs"`)
 * berdasarkan `(outlet, normalizeTitleKey(title))` agar satu promo situs tidak muncul puluhan kali.
 */
function collapseSitePromoSnapshots(rows: readonly OwnPromoRow[]): OwnPromoRow[] {
  const out: OwnPromoRow[] = [];
  const siteGroups = new Map<string, OwnPromoRow[]>();

  for (const row of rows) {
    if (row.origin !== "situs") {
      out.push(row);
      continue;
    }
    const titleKey = normalizeTitleKey(row.title) || row.title.trim().toLowerCase();
    const key = `${row.outlet}::${titleKey}`;
    const list = siteGroups.get(key);
    if (list) list.push(row);
    else siteGroups.set(key, [row]);
  }

  for (const group of siteGroups.values()) {
    const sorted = [...group].sort((a, b) => a.firstSeen.localeCompare(b.firstSeen) || a.id.localeCompare(b.id));
    const anchor = sorted[0];
    let minStart = anchor.start;
    let maxEnd: string | null = anchor.end;
    let minFirstSeen = anchor.firstSeen;
    let maxLastSeen = anchor.lastSeen;
    let longestBody = anchor.body ?? "";
    let bestUrl = anchor.url;
    let bestPromotionType = anchor.promotionType ?? null;
    let bestRawCategory = anchor.rawCategory ?? null;
    let anyNonExpired = false;
    let anyOpenEndedActive = false;

    for (const r of sorted) {
      if (r.start && (!minStart || r.start < minStart)) minStart = r.start;
      if (r.end && (!maxEnd || r.end > maxEnd)) maxEnd = r.end;
      if (r.firstSeen && (!minFirstSeen || r.firstSeen < minFirstSeen)) minFirstSeen = r.firstSeen;
      if (r.lastSeen && (!maxLastSeen || r.lastSeen > maxLastSeen)) maxLastSeen = r.lastSeen;
      if ((r.body?.length ?? 0) > longestBody.length) longestBody = r.body ?? "";
      if (!bestUrl && r.url) bestUrl = r.url;
      if (!bestPromotionType && r.promotionType) bestPromotionType = r.promotionType;
      if (!bestRawCategory && r.rawCategory) bestRawCategory = r.rawCategory;
      if (r.status !== "expired") {
        anyNonExpired = true;
        if (r.end === null) anyOpenEndedActive = true;
      }
    }

    out.push({
      ...anchor,
      start: minStart,
      end: anyOpenEndedActive ? null : maxEnd,
      firstSeen: minFirstSeen,
      lastSeen: maxLastSeen,
      body: longestBody,
      url: bestUrl,
      promotionType: bestPromotionType,
      rawCategory: bestRawCategory,
      status: anyNonExpired ? "active" : "expired",
    });
  }

  return out;
}

/**
 * Mengumpulkan seluruh promo & event media sosial serta situs resmi Sanghyang mulai tahun 2026 ke atas
 * secara baca-saja dari sumber nyata (Meta Graph API, `CompetitorPromotion` milik Sanghyang, dan
 * `public.social_promo_events`), tanpa pernah menyentuh atau membocorkan angka omset kasir VHP.
 */
export async function collectTrackedSocialPromos(
  propertyId: string,
  opts?: {
    sinceIso?: string;
    untilIso?: string;
    client?: SocialSyncDbClient;
    includeLiveMeta?: boolean;
  },
): Promise<CollectTrackedSocialPromosResult> {
  const client = opts?.client ?? db;
  const today = todayISO();
  const sinceIso = opts?.sinceIso && ISO_DAY_RE.test(opts.sinceIso) ? opts.sinceIso : DEFAULT_SINCE_ISO;
  const untilIso = opts?.untilIso && ISO_DAY_RE.test(opts.untilIso) ? opts.untilIso : defaultUntilIso(today);
  const includeLiveMeta = opts?.includeLiveMeta ?? true;
  const checkedAt = new Date().toISOString();

  const [loaded, socialEventRows] = await Promise.all([
    loadOwnPromoRows(sinceIso, untilIso, client as PrismaClient, { includeLiveMeta }),
    client.$queryRaw<SocialPromoEventRow[]>`
      select
        id::text as id,
        to_char(post_date, 'YYYY-MM-DD') as post_date,
        platform,
        outlet_name,
        promo_title,
        menu_keyword,
        post_url,
        notes,
        source_post_id
      from public.social_promo_events
      where property_id = ${propertyId}::uuid
        and ignored = false
        and post_date >= ${sinceIso}::date
      order by post_date asc, id asc
    `,
  ]);

  const metaConnectedAccounts = [
    ...new Set(loaded.metaConnectedAccounts.map((a) => a.trim().toLowerCase()).filter(Boolean)),
  ].sort();

  return buildCollectedResult({
    rawPromos: loaded.promos,
    socialEventRows,
    sinceIso,
    today,
    metaConnectedAccounts,
    metaNote: loaded.metaNote,
    checkedAt,
  });
}

function buildCollectedResult(params: {
  rawPromos: OwnPromoRow[];
  socialEventRows: SocialPromoEventRow[];
  sinceIso: string;
  today: string;
  metaConnectedAccounts: string[];
  metaNote: string | null;
  checkedAt: string;
}): CollectTrackedSocialPromosResult {
  const collapsedSiteRows = collapseSitePromoSnapshots(params.rawPromos);
  const reconciled = reconcileOwnPromos(collapsedSiteRows);
  const candidates: TrackedSocialPromoCandidate[] = [];
  const seenRefs = new Set<string>();
  const seenIgShortcodeOutlets = new Set<string>();

  interface PreparedPromo {
    row: OwnPromoRow;
    outletKey: ScheduleOutletKey;
    startDate: string;
    endDate: string;
    title: string;
    sourceUrl: string | null;
    lifecycle: "aktif" | "berakhir" | "akan-datang";
  }

  const prepared: PreparedPromo[] = [];
  for (const row of reconciled) {
    const span = promoSpan(row);
    const startDate = span.from;
    const rawEndDate = span.to >= span.from ? span.to : span.from;
    if (!ISO_DAY_RE.test(startDate) || !ISO_DAY_RE.test(rawEndDate)) continue;

    const title = cleanBoundedText(row.title, 200);
    if (!title) continue;

    const outletKey: ScheduleOutletKey = isScheduleOutletKey(row.outlet)
      ? normalizeScheduleOutletKey(row.outlet)
      : "resort";
    const sourceUrl = sanitizeHttpUrl(row.url);
    const lifecycle = promoLifecycle(span, params.today, {
      status: row.status,
      origin: row.origin,
      hasExplicitEnd: Boolean(row.end),
    });
    // Kartu penawaran situs resmi yang masih aktif tanpa tanggal berakhir tetap berjalan sampai hari ini
    // agar batang Gantt tidak berhenti di tanggal crawl sebelumnya sambil berstatus aktif 50%.
    const endDate =
      row.origin === "situs" && !row.end && lifecycle === "aktif" && rawEndDate < params.today
        ? params.today
        : rawEndDate;
    if (endDate < params.sinceIso) continue;

    prepared.push({ row, outletKey, startDate, endDate, title, sourceUrl, lifecycle });
  }

  // Urutkan deterministik sebelum membuat sourceRef agar akhiran anti-tabrakan selalu stabil antar pembacaan.
  prepared.sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
    if (a.endDate !== b.endDate) return a.endDate < b.endDate ? -1 : 1;
    if (a.outletKey !== b.outletKey) return a.outletKey < b.outletKey ? -1 : 1;
    const tCmp = a.title.toLowerCase().localeCompare(b.title.toLowerCase(), "id");
    if (tCmp !== 0) return tCmp;
    return (a.sourceUrl ?? "").localeCompare(b.sourceUrl ?? "");
  });

  for (const entry of prepared) {
    const { sourcePlatform, channel } = resolvePlatformAndChannel(entry.row.source, entry.row.origin, entry.sourceUrl);
    const { status, progressPct } = statusAndProgressFromLifecycle(entry.lifecycle);
    const sourceRef = buildDeterministicSourceRef({
      sourcePlatform,
      outletKey: entry.outletKey,
      startDate: entry.startDate,
      title: entry.title,
      sourceUrl: entry.sourceUrl,
      seenRefs,
    });

    const igCode = instagramShortcodeFromUrl(entry.sourceUrl);
    if (igCode) {
      for (const dedupKey of igDedupKeys(igCode, entry.outletKey)) {
        seenIgShortcodeOutlets.add(dedupKey);
      }
    }

    const itemKind: "promo" | "event" = entry.row.entryKind === "event" ? "event" : "promo";
    const description = cleanBoundedDescription(entry.row.body ?? "");
    const cleanChannel = cleanBoundedText(channel, 160);
    const campaignCategory = classifyCampaignCategory({
      itemKind,
      promotionType: entry.row.promotionType,
      rawCategory: entry.row.rawCategory,
      title: entry.title,
      description,
      channel: cleanChannel,
      outletKey: entry.outletKey,
      sourcePlatform,
    });

    candidates.push({
      sourceRef,
      outletKey: entry.outletKey,
      itemKind,
      campaignCategory,
      title: entry.title,
      description,
      startDate: entry.startDate,
      endDate: entry.endDate,
      status,
      progressPct,
      channel: cleanChannel,
      sourcePlatform,
      sourceUrl: entry.sourceUrl,
    });
  }

  // Urutkan deterministik sebelum dedup shortcode IG: baris dengan sinyal D'Bar/karaoke spesifik didahulukan
  // terhadap baris kasir bersama generik agar tidak bergantung pada urutan UUID acak di PostgreSQL.
  const orderedSocialEvents = [...params.socialEventRows].sort((a, b) => {
    const aSpec = DBAR_KEYWORD_RE.test(`${a.promo_title}\n${a.notes ?? ""}`) ? 0 : 1;
    const bSpec = DBAR_KEYWORD_RE.test(`${b.promo_title}\n${b.notes ?? ""}`) ? 0 : 1;
    if (aSpec !== bSpec) return aSpec - bSpec;
    if (a.post_date !== b.post_date) return a.post_date < b.post_date ? -1 : 1;
    const tCmp = a.promo_title.localeCompare(b.promo_title, "id");
    if (tCmp !== 0) return tCmp;
    return a.id.localeCompare(b.id);
  });

  for (const row of orderedSocialEvents) {
    if (!ISO_DAY_RE.test(row.post_date)) continue;
    const combinedText = `${row.promo_title}\n${row.notes ?? ""}`;
    const outletKey = mapSocialPromoEventOutlet(row.outlet_name, combinedText);
    const sourceUrl = sanitizeHttpUrl(row.post_url);
    const igCode = instagramShortcodeFromUrl(sourceUrl);
    if (igCode && igDedupKeys(igCode, outletKey).some((k) => seenIgShortcodeOutlets.has(k))) {
      continue;
    }

    const title = cleanBoundedText(row.promo_title || row.menu_keyword, 200);
    if (!title) continue;

    const parsedSpan = parsePromoDateRange(combinedText, row.post_date);
    const startDate = parsedSpan ? parsedSpan.from : row.post_date;
    const rawEnd = parsedSpan ? parsedSpan.to : addIsoDays(row.post_date, POST_WINDOW_DAYS - 1);
    const endDate = rawEnd >= startDate ? rawEnd : startDate;
    if (endDate < params.sinceIso) continue;

    const { sourcePlatform, channel } = resolveEventTablePlatformAndChannel(row.platform);
    const { status, progressPct } = statusAndProgressFromDates(startDate, endDate, params.today);

    const baseRef = row.source_post_id?.trim()
      ? `spe:${row.source_post_id.trim()}:${outletKey}:${row.post_date}:${shortHash(`${row.menu_keyword}|${normalizeTitleKey(title)}`, 8)}`
      : `spe:${row.id}`;
    const sourceRef = ensureUniqueSourceRef(baseRef, seenRefs);

    if (igCode) {
      for (const dedupKey of igDedupKeys(igCode, outletKey)) {
        seenIgShortcodeOutlets.add(dedupKey);
      }
    }

    const descParts: string[] = [];
    if (row.menu_keyword?.trim()) descParts.push(`Menu target: ${row.menu_keyword.trim()}`);
    if (row.notes?.trim()) descParts.push(row.notes.trim());

    const description = cleanBoundedDescription(descParts.join("\n"));
    const cleanChannel = cleanBoundedText(channel, 160);
    const campaignCategory = classifyCampaignCategory({
      itemKind: "promo",
      title,
      description,
      channel: cleanChannel,
      outletKey,
      sourcePlatform,
    });

    candidates.push({
      sourceRef,
      outletKey,
      itemKind: "promo",
      campaignCategory,
      title,
      description,
      startDate,
      endDate,
      status,
      progressPct,
      channel: cleanChannel,
      sourcePlatform,
      sourceUrl,
    });
  }

  // Deduplikasi akhir berbasis sourceRef sebagai jaring pengaman keras agar tidak pernah ada 2 kandidat identik.
  const uniqueCandidates: TrackedSocialPromoCandidate[] = [];
  const emittedRefs = new Set<string>();
  for (const cand of candidates) {
    if (emittedRefs.has(cand.sourceRef)) continue;
    emittedRefs.add(cand.sourceRef);
    uniqueCandidates.push(cand);
  }

  uniqueCandidates.sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
    if (a.endDate !== b.endDate) return a.endDate < b.endDate ? -1 : 1;
    if (a.outletKey !== b.outletKey) return a.outletKey < b.outletKey ? -1 : 1;
    const tCmp = a.title.localeCompare(b.title, "id");
    if (tCmp !== 0) return tCmp;
    return a.sourceRef.localeCompare(b.sourceRef);
  });

  return {
    candidates: uniqueCandidates,
    metaConnectedAccounts: params.metaConnectedAccounts,
    metaNote: params.metaNote,
    checkedAt: params.checkedAt,
  };
}

function hasTrackedMetadataChanged(existing: ExistingScheduleRow, candidate: TrackedSocialPromoCandidate): boolean {
  return (
    existing.outlet_key !== candidate.outletKey ||
    existing.item_kind !== candidate.itemKind ||
    existing.campaign_category !== candidate.campaignCategory ||
    existing.title !== candidate.title ||
    existing.description !== candidate.description ||
    existing.start_date !== candidate.startDate ||
    existing.end_date !== candidate.endDate ||
    existing.status !== candidate.status ||
    existing.progress_pct !== candidate.progressPct ||
    existing.channel !== candidate.channel ||
    (existing.source_platform ?? null) !== candidate.sourcePlatform ||
    (existing.source_url ?? null) !== candidate.sourceUrl
  );
}

/**
 * Menyinkronkan promo & event media sosial tahun 2026+ secara idempoten ke `public.marketing_schedule_items`
 * memakai batch SQL `unnest(...)` dalam satu transaksi (tanpa loop N+1).
 * - Menggunakan kunci unik `(property_id, source_ref)` agar tidak pernah menggandakan baris.
 * - Baris dengan `is_archived = true` dilewati (`skipped++`) dan tidak pernah dihidupkan kembali otomatis.
 * - Baris dengan `user_edited = true` tidak pernah ditimpa (suntingan manual tim tetap aman).
 * - Tidak pernah menghapus baris atau sub-tugas anak (`parent_id`).
 */
export async function syncSocialPromosToSchedule(
  propertyId: string,
  actorUsername: string,
  client: SocialSyncDbClient = db,
  opts?: { sinceIso?: string; untilIso?: string; includeLiveMeta?: boolean },
): Promise<SyncSocialPromosResult> {
  const actor = cleanBoundedText(actorUsername, 120) || "social_sync";
  const collected = await collectTrackedSocialPromos(propertyId, {
    sinceIso: opts?.sinceIso,
    untilIso: opts?.untilIso,
    client,
    includeLiveMeta: opts?.includeLiveMeta ?? true,
  });

  if (collected.candidates.length === 0) {
    return {
      created: 0,
      updated: 0,
      skipped: 0,
      trackedCount: 0,
      metaConnectedAccounts: collected.metaConnectedAccounts,
      metaNote: collected.metaNote,
      checkedAt: collected.checkedAt,
      collected,
    };
  }

  let created = 0;
  let updated = 0;
  let skipped = 0;

  try {
    await runInTx(
      client,
      async (tx) => {
      const existingRows = await tx.$queryRaw<ExistingScheduleRow[]>`
        select
          id::text as id,
          source_ref,
          outlet_key,
          item_kind,
          campaign_category,
          title,
          description,
          to_char(start_date, 'YYYY-MM-DD') as start_date,
          to_char(end_date, 'YYYY-MM-DD') as end_date,
          status,
          progress_pct,
          channel,
          source_platform,
          source_url,
          is_archived,
          user_edited,
          version
        from public.marketing_schedule_items
        where property_id = ${propertyId}::uuid
          and source_ref is not null
      `;

      const existingByRef = new Map<string, ExistingScheduleRow>();
      for (const row of existingRows) {
        existingByRef.set(row.source_ref, row);
      }

      const toInsert: TrackedSocialPromoCandidate[] = [];
      const toUpdate: Array<{ id: string; expectedVersion: number; cand: TrackedSocialPromoCandidate }> = [];

      for (const cand of collected.candidates) {
        const existing = existingByRef.get(cand.sourceRef);
        if (!existing) {
          toInsert.push(cand);
          continue;
        }
        if (existing.is_archived || existing.user_edited || !hasTrackedMetadataChanged(existing, cand)) {
          skipped += 1;
          continue;
        }
        toUpdate.push({ id: existing.id, expectedVersion: Number(existing.version), cand });
      }

      if (toInsert.length > 0) {
        const insOutletKeys = toInsert.map((c) => c.outletKey);
        const insItemKinds = toInsert.map((c) => c.itemKind);
        const insCampaignCategories = toInsert.map((c) => c.campaignCategory);
        const insTitles = toInsert.map((c) => c.title);
        const insDescriptions = toInsert.map((c) => c.description);
        const insStartDates = toInsert.map((c) => c.startDate);
        const insEndDates = toInsert.map((c) => c.endDate);
        const insStatuses = toInsert.map((c) => c.status);
        const insProgressPcts = toInsert.map((c) => c.progressPct);
        const insChannels = toInsert.map((c) => c.channel);
        const insSourcePlatforms = toInsert.map((c) => c.sourcePlatform);
        const insSourceRefs = toInsert.map((c) => c.sourceRef);
        const insSourceUrls = toInsert.map((c) => c.sourceUrl ?? "");

        const inserted = await tx.$queryRaw<{ id: string }[]>`
          insert into public.marketing_schedule_items (
            property_id,
            outlet_key,
            item_kind,
            campaign_category,
            vhp_targets,
            title,
            description,
            start_date,
            end_date,
            status,
            progress_pct,
            pic_name,
            channel,
            source_type,
            source_platform,
            source_ref,
            source_url,
            is_archived,
            user_edited,
            sort_order,
            created_by,
            updated_by
          )
          select
            ${propertyId}::uuid,
            v.outlet_key,
            v.item_kind,
            v.campaign_category,
            '[]'::jsonb,
            v.title,
            v.description,
            v.start_date::date,
            v.end_date::date,
            v.status,
            v.progress_pct,
            '',
            v.channel,
            'social_sync',
            nullif(v.source_platform, ''),
            v.source_ref,
            nullif(v.source_url, ''),
            false,
            false,
            0,
            ${actor},
            ${actor}
          from unnest(
            ${insOutletKeys}::text[],
            ${insItemKinds}::text[],
            ${insCampaignCategories}::text[],
            ${insTitles}::text[],
            ${insDescriptions}::text[],
            ${insStartDates}::text[],
            ${insEndDates}::text[],
            ${insStatuses}::text[],
            ${insProgressPcts}::int4[],
            ${insChannels}::text[],
            ${insSourcePlatforms}::text[],
            ${insSourceRefs}::text[],
            ${insSourceUrls}::text[]
          ) as v(
            outlet_key,
            item_kind,
            campaign_category,
            title,
            description,
            start_date,
            end_date,
            status,
            progress_pct,
            channel,
            source_platform,
            source_ref,
            source_url
          )
          on conflict (property_id, source_ref) where source_ref is not null
          do nothing
          returning id::text as id
        `;
        created = inserted.length;
        skipped += toInsert.length - inserted.length;
      }

      if (toUpdate.length > 0) {
        const updIds = toUpdate.map((u) => u.id);
        const updExpectedVersions = toUpdate.map((u) => u.expectedVersion);
        const updOutletKeys = toUpdate.map((u) => u.cand.outletKey);
        const updItemKinds = toUpdate.map((u) => u.cand.itemKind);
        const updCampaignCategories = toUpdate.map((u) => u.cand.campaignCategory);
        const updTitles = toUpdate.map((u) => u.cand.title);
        const updDescriptions = toUpdate.map((u) => u.cand.description);
        const updStartDates = toUpdate.map((u) => u.cand.startDate);
        const updEndDates = toUpdate.map((u) => u.cand.endDate);
        const updStatuses = toUpdate.map((u) => u.cand.status);
        const updProgressPcts = toUpdate.map((u) => u.cand.progressPct);
        const updChannels = toUpdate.map((u) => u.cand.channel);
        const updSourcePlatforms = toUpdate.map((u) => u.cand.sourcePlatform);
        const updSourceUrls = toUpdate.map((u) => u.cand.sourceUrl ?? "");

        // Jangan menimpa kolom vhp_targets yang mungkin sudah ditautkan manual oleh tim.
        const patched = await tx.$queryRaw<{ id: string }[]>`
          update public.marketing_schedule_items as m
          set
            outlet_key = v.outlet_key,
            item_kind = v.item_kind,
            campaign_category = v.campaign_category,
            title = v.title,
            description = v.description,
            start_date = v.start_date::date,
            end_date = v.end_date::date,
            status = v.status,
            progress_pct = v.progress_pct,
            channel = v.channel,
            source_platform = nullif(v.source_platform, ''),
            source_url = nullif(v.source_url, ''),
            version = m.version + 1,
            updated_by = ${actor},
            updated_at = now()
          from unnest(
            ${updIds}::text[],
            ${updExpectedVersions}::int4[],
            ${updOutletKeys}::text[],
            ${updItemKinds}::text[],
            ${updCampaignCategories}::text[],
            ${updTitles}::text[],
            ${updDescriptions}::text[],
            ${updStartDates}::text[],
            ${updEndDates}::text[],
            ${updStatuses}::text[],
            ${updProgressPcts}::int4[],
            ${updChannels}::text[],
            ${updSourcePlatforms}::text[],
            ${updSourceUrls}::text[]
          ) as v(
            id,
            expected_version,
            outlet_key,
            item_kind,
            campaign_category,
            title,
            description,
            start_date,
            end_date,
            status,
            progress_pct,
            channel,
            source_platform,
            source_url
          )
          where m.id = v.id::uuid
            and m.property_id = ${propertyId}::uuid
            and m.user_edited = false
            and m.is_archived = false
            and m.version = v.expected_version
          returning m.id::text as id
        `;
        updated = patched.length;
        skipped += toUpdate.length - patched.length;
      }
      },
      { timeout: SYNC_TRANSACTION_TIMEOUT_MS },
    );
  } catch (error) {
    rethrowMappedPgError(error);
  }

  return {
    created,
    updated,
    skipped,
    trackedCount: collected.candidates.length,
    metaConnectedAccounts: collected.metaConnectedAccounts,
    metaNote: collected.metaNote,
    checkedAt: collected.checkedAt,
    collected,
  };
}
