/**
 * Perakit graf pengetahuan terpadu lintas seluruh modul aplikasi (fungsi murni, tanpa akses DB).
 * Menghubungkan 6 outlet Sanghyang, tipe kamar resmi, kompetitor berbobot holistik, tarif OTA + status sarapan,
 * promo vs event terpisah, ulasan & tema sentimen, akun media sosial (IG & TikTok), galeri visual & fasilitas,
 * sinyal berita, sinyal operasional VHP bebas rupiah, serta strategi/target (`/`, `/dashboard`, `/direksi`,
 * `/market-intelligence`, `/galeri-kompetitor`, `/marketing-sosmed`, `/marketing?bagian=strategy`, `/pengaturan`).
 * Relasi ke simpul yang tidak ada langsung dilempar sebagai galat.
 */
import type { InternalOutletSignalsMap } from "../analytics/internal-signals-types";
import { humanizeDashes } from "../humanize-text";
import { parseCompsetRole } from "../market/compset";
import { HOLISTIC_SCORE_THRESHOLDS } from "../market/competitor-holistic-matcher";
import type { ResortMarketSize } from "../market/market-size";
import type { OutletKey } from "../market/outlet-filters";
import { mergePromoCaptures, promoDayLabel } from "../market/promo-radar";
import { OWN_TEAM_SOURCE } from "../market/own-promos";
import { visibleThemes } from "../market/review-outlet-tagger";
import { byText, newestArticleFirst, newestFirst } from "../market/stable-order";
import {
  APP_MODULES,
  APP_MODULE_META,
  type AdsAndBookingsSummary,
  type AppModuleKey,
  type GraphLink,
  type GraphLinkFactor,
  type GraphNode,
  type GraphSource,
  type KnowledgeGraph,
  type KnowledgeGraphModuleSummary,
  type NodeKind,
  type OutletPromoImpactSignal,
  type VhpCloudLiveSummary,
  type VhpPnlNonRupiahSummary,
} from "./types";

export interface CompetitorInput {
  id: string;
  name: string;
  category: string | null;
  outlets: string[];
  placeId: string | null;
  roadKm: number | null;
  starRating: number | null;
  rating: number | null;
  reviewCount: number | null;
  /** Asal rating di daftar kompetitor, mis. "Google Maps"; null bila belum dibaca. */
  ratingSource: string | null;
  /** Listing yang dibaca saat rating diperbarui; untuk outlet di dalam hotel bisa berbeda dari tautan utamanya. */
  ratingSourceUrl: string | null;
  websiteUrl: string | null;
  mapsUrl: string | null;
  compsetRole: string | null;
  active: boolean;
  retiredReason: string | null;
  observedAt: Date | null;
  /** Hotel induk untuk restoran, bar, atau spa di dalam hotel kompetitor. */
  parentId: string | null;
  /** Tautan Google Maps hotel induk; outlet yang tautannya sama belum punya listing sendiri. */
  parentMapsUrl: string | null;
}

/** Satu tarif Google Hotels dari putaran terakhir sebuah hotel (dipilih build.ts). competitorId null = Sanghyang. */
export interface RateInput {
  competitorId: string | null;
  price: number;
  currency: string;
  guests: number;
  checkIn: Date | null;
  sourceUrl: string | null;
  observedAt: Date;
}

export interface PromoInput {
  id: string;
  competitorId: string;
  title: string;
  category: string;
  discount: number | null;
  source: string;
  sourceUrl: string | null;
  capturedAt: Date;
  /** Tanggal mulai tertulis, atau tanggal tangkap bila sumbernya tidak menulis tanggal. */
  startsAt: Date;
  endsAt: Date | null;
  imageUrl?: string | null;
  price?: unknown;
  status?: string;
  /** Promo atau event; null bila belum diklasifikasikan. */
  kind?: "promo" | "event" | null;
  details?: string[];
  competitor: { active: boolean; name: string };
}

export interface ReviewInput {
  competitorId: string;
  themes: string[];
  sentiment: string;
  source: string;
  sourceUrl: string;
  capturedAt: Date;
  /** Tanggal ulasan ditulis tamu; periode graf disaring dengan tanggal ini. */
  reviewDate: Date;
}

export interface ArticleInput {
  id: string;
  title: string;
  url: string | null;
  publisher: string;
  publishedAt: Date | null;
  kind?: string | null;
  location?: string | null;
  distanceKm?: number | null;
  readSummary?: string | null;
  readNote?: string | null;
  outlets?: string[];
}

export interface CompetitorRoomTypesInput {
  placeId: string;
  hotelName: string;
  officialWebsiteUrl: string | null;
  sourceSummary: string;
  observedAt: string | null;
  roomTypes: {
    name: string;
    category: string;
    areaLabel: string;
    smartTv: boolean | null;
    bathtub: boolean | null;
    weekdayPrice: number | null;
    weekendPrice: number | null;
    sourceUrl: string;
    observedAt: string;
  }[];
}

export interface CompetitorSocialInput {
  competitorId: string;
  platform: "instagram" | "tiktok";
  handle: string | null;
  followers: number | null;
  postsInPeriod: number;
  postsTotal: number;
  avgLikes: number | null;
  avgViews: number | null;
  avgComments: number | null;
  erFollowersPct: number | null;
  latestPostDate: string | null;
  commentPositive: number;
  commentNeutral: number;
  commentNegative: number;
  topCommentThemes: string[];
}

export interface OwnSocialExtraMetrics {
  avgLikes: number | null;
  avgViews: number | null;
  avgComments: number | null;
  erFollowersPct: number | null;
  commentPositive: number;
  commentNeutral: number;
  commentNegative: number;
  topThemes: string[];
}

export interface FactInput {
  id: string;
  competitorId: string;
  section: string;
  key: string;
  value: unknown;
  sourceUrl: string;
  observedAt: Date;
}

/** Tipe kamar resmi Sanghyang untuk simpul `kamar` di graf pengetahuan. */
export interface OfficialRoomTypeInput {
  name: string;
  category: string;
  bedrooms: number | null;
  areaLabel: string;
  smartTv: boolean | null;
  bathtub: boolean | null;
  weekdayPrice: number | null;
  weekendPrice: number | null;
  breakfastLabel?: string | null;
  otaName?: string | null;
  sourceLabel: string;
  sourceUrl: string;
  observedAt: string;
}

/** Ringkasan perbandingan tarif dengan vs tanpa sarapan per hotel dari evaluasi direksi. */
export interface BreakfastRateSummaryInput {
  hotelId: string;
  hotel: string;
  stay: "weekday" | "weekend";
  withBreakfast: number | null;
  withoutBreakfast: number | null;
}

/** Ringkasan koridor harga kamar (lantai P25 / median / plafon P75) untuk modul /direksi. */
export interface RoomCorridorSummaryInput {
  kind: string;
  room: string;
  weekdaySanghyang: number | null;
  weekdayFloor: number | null;
  weekdayMedian: number | null;
  weekendSanghyang: number | null;
  weekendFloor: number | null;
  weekendMedian: number | null;
  positionWeekday: string;
  positionWeekend: string;
}

/** Target dan strategi bulanan dari tabel MarketingGoal (pengaturan target & strategi). */
export interface MarketingGoalInput {
  outletKey: string;
  month: string;
  targetRevenueGrowthPct: number | null;
  targetRating: number | null;
  strategy: string;
  decisions: string;
  filledBy: string;
  evaluation: string | null;
  updatedAt: Date;
}

/** Potret bulanan performa outlet (modul /dashboard & /marketing?bagian=strategy). */
export interface MonthlySnapshotInput {
  outletKey: string;
  month: string;
  googleRating: number | null;
  pricePositioningIndex: number | null;
  reviewsRecorded: number;
  capturedAt: Date;
}

/** Skor holistik kompetitor per pasangan (competitorId|outletKey) dari mesin holistic matcher. */
export interface HolisticScoreInput {
  competitorId: string;
  outletKey: string;
  score: number;
  factors: GraphLinkFactor[];
  summary?: string;
}

export interface GraphInput {
  now: Date;
  range?: { from: string; to: string; label: string } | null;
  ownOutlets: { outletKey: string; competitorName: string; label: string }[];
  competitors: CompetitorInput[];
  promos: PromoInput[];
  reviews: ReviewInput[];
  articles: ArticleInput[];
  /** @deprecated TPK BPS Banten sudah dihapus; dipertahankan opsional untuk kompatibilitas pemanggil uji. */
  tpk?: { percent: number; period: string; sourceTitle: string; sourceUrl: string } | null;
  marketSize: ResortMarketSize;
  ratesCapturedAt: string;
  /** @deprecated Tidak lagi dipakai membangun simpul pasif statistik:omset:*; digantikan internalSignals VHP. */
  revenues?: { outletKey: string; month: string; sourceFile: string }[];
  /** Sinyal operasional VHP terabstraksi per outlet (tanpa nominal rupiah). */
  internalSignals?: InternalOutletSignalsMap | null;
  /** Tarif Google Hotels putaran terakhir tiap hotel. */
  rates: RateInput[];
  facts?: FactInput[];
  visualInsights?: Record<string, { designStyle: string; ambience: string; keyVisualElements: string[]; photoCount: number }>;
  galleryPhotoCounts?: Record<string, number>;
  officialMenus?: Record<string, { items: { name: string; price: number; category: string | null; unit: string | null }[] }>;
  competitorMenus?: Record<string, { items: { name: string; price: number; unit: string | null }[]; perPerson: { min: number; max: number; url: string; capturedAt: string } | null; sources: { label: string; url: string }[] }>;
  socialAccounts?: { platform: string; label: string; url: string; owner: string; outlets: string[] }[];
  socialPosts?: { account: string; url: string; postedAt: string; postType: string; caption: string; likes: number | null; platform?: string }[];
  socialFollowers?: Record<string, { followers: number }>;
  /** Metrik tambahan akun resmi Sanghyang (tayangan rata-rata, ER%, sentimen komentar). */
  ownSocialExtras?: Record<string, OwnSocialExtraMetrics>;
  /** Performa media sosial & sentimen komentar kompetitor (IG & TikTok). */
  competitorSocial?: CompetitorSocialInput[];
  /** Tipe kamar resmi Sanghyang Resort. */
  officialRoomTypes?: OfficialRoomTypeInput[];
  /** Tipe kamar & luas hotel kompetitor terverifikasi (situs resmi + OTA). */
  competitorRoomTypes?: CompetitorRoomTypesInput[];
  /** Perbandingan tarif termasuk vs tanpa sarapan (terhubung ke /direksi). */
  breakfastRates?: BreakfastRateSummaryInput[];
  /** Ringkasan evaluasi paritas sarapan direksi (`/direksi`). */
  executiveBreakfastNote?: string | null;
  /** Koridor harga kamar bintang 4 (lantai P25 & median) untuk /direksi. */
  roomCorridors?: RoomCorridorSummaryInput[];
  /** Tujuan & strategi bulanan per outlet (/pengaturan & /marketing?bagian=strategy). */
  goals?: MarketingGoalInput[];
  /** Potret performa bulanan per outlet (/dashboard & /marketing?bagian=strategy). */
  monthlySnapshots?: MonthlySnapshotInput[];
  /** Skor & faktor holistik per pasangan (competitorId, outletKey). */
  holisticScores?: HolisticScoreInput[];
  /** Sinyal pengaruh promo & event media sosial/situs resmi terhadap penjualan kasir VHP (bebas rupiah). */
  outletPromoSignals?: OutletPromoImpactSignal[];
  /** Status aliran otomatis VHP Cloud real-time & okupansi bebas PII. */
  vhpCloudSync?: VhpCloudLiveSummary | null;
  /** Ringkasan P&L VHP bebas rupiah (margin %, porsi divisi %, status tutup buku). */
  pnlSummary?: VhpPnlNonRupiahSummary | null;
  /** Ringkasan iklan TikTok Ads & reservasi WhatsApp bebas rupiah. */
  adsAndBookings?: AdsAndBookingsSummary | null;
  /** Waktu pembacaan dataset gaya visual & menu resmi (menghindari tanggal statis). */
  visualObservedAt?: string | null;
  officialMenuObservedAt?: string | null;
}

const GENERIC_WORDS = new Set(["hotel", "resort", "villas", "villa", "beach", "anyer", "carita", "banten", "family", "suites", "place", "convention", "spa"]);
const fold = (text: string) => text.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const isWordChar = (c: string | undefined) => c !== undefined && /[a-z0-9]/.test(c);
function containsWord(text: string, word: string): boolean {
  for (let from = text.indexOf(word); from >= 0; from = text.indexOf(word, from + 1)) {
    if (!isWordChar(text[from - 1]) && !isWordChar(text[from + word.length])) return true;
  }
  return false;
}
const monthLabel = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
const fmtPct = (v: number) => `${v.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
const slug = (text: string) => fold(text).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const clampScore = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

function withoutPublisher(title: string): string {
  const cut = title.lastIndexOf(" - ");
  return cut > 0 && title.length - cut <= 48 ? title.slice(0, cut) : title;
}

function siteSource(url: string | null): GraphSource | null {
  if (!url || !URL.canParse(url)) return null;
  const { hostname, pathname } = new URL(url);
  if (/^(www\.)?google\./.test(hostname) && pathname.startsWith("/maps/search")) return null;
  const cleanHost = hostname.replace(/^www\./, "");
  if (cleanHost.endsWith("instagram.com")) return { label: "Instagram resmi", url };
  if (cleanHost.endsWith("tiktok.com")) return { label: "TikTok resmi", url };
  return { label: "Situs resmi", url };
}

const LODGING = new Set(["hotel", "resort"]);
const NO_RATE_DATA = "Tarif Google Hotels belum ada data";
const dayLabel = (d: Date) => d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const money = (amount: number, currency: string) => `${currency === "IDR" ? "Rp" : currency} ${amount.toLocaleString("id-ID")}`;

const DISPROVEN_FACILITY = /belerang|sulfur|vulkanik|onsen|40 ?(°|derajat)|(?<![×x] ?)24 jam|belasan hektar|\d+\+? hektar|pasir (pantai )?putih|infinity pool party|tanpa (bebatuan )?karang|bebas karang/i;
const AI_AND_TOOL_PAREN = /\(\s*(?:dibaca|hasil|saran|laporan|menurut|sumber(?:\s+foto\s+menu)?\s+dibaca|sumber)?\s*(?:oleh\s+)?(?:gemini\s+[\d.]+(?:\s+flash[- ]lite)?|gemini|flash[- ]lite|flash\s+lite|claude|openai|chatgpt|gpt-?[\d\w]*|llm|crawl4ai|playwright)[^)]*\)/gi;
const AI_AND_TOOL_LEAK = /\b(gemini\s+[\d.]+(?:\s+flash[- ]lite)?|gemini|flash[- ]lite|flash\s+lite|claude|openai|chatgpt|gpt-?[\d\w]*|llm|crawl4ai|playwright)\b/gi;

function sanitizeVisibleText(raw: string): string {
  return humanizeDashes(
    raw
      .replace(/\(\s*(?:crawl|diperiksa)\s+Crawl4AI\s*,?\s*/gi, "(terakhir diperiksa ")
      .replace(/\bdiperiksa\s+Crawl4AI\b/gi, "terakhir diperiksa")
      .replace(/\bcrawl\s+Crawl4AI\b/gi, "terakhir diperiksa")
      .replace(AI_AND_TOOL_PAREN, "")
      .replace(AI_AND_TOOL_LEAK, "")
      .replace(/\bRegistri\s+pesaing\b/g, "Daftar kompetitor")
      .replace(/\bregistri\s+pesaing\b/g, "daftar kompetitor")
      .replace(/\bRegistri\s+pembanding\b/g, "Daftar kompetitor")
      .replace(/\bregistri\s+pembanding\b/g, "daftar kompetitor")
      .replace(/\bRegistri\b/g, "Daftar kompetitor")
      .replace(/\bregistri\b/g, "daftar kompetitor")
      .replace(/\bSitus resmi pesaing\b/g, "Situs resmi kompetitor")
      .replace(/\bPesaing\b/g, "Kompetitor")
      .replace(/\bpesaing\b/g, "kompetitor")
      .replace(/\bhalaman\s+Untuk\s+Direksi\b/gi, "Insight Pasar · Harga")
      .replace(/\bUntuk\s+Direksi\b/gi, "Evaluasi Harga")
      .replace(/\s*\(\s*Direksi\s*\)/gi, "")
      .replace(/\(\s*,?\s*\)/g, ""),
  )
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Membersihkan teks sinyal dampak promo/event agar 100% bebas nominal rupiah ("Rp"/"IDR"),
 * bebas em dash, dan bebas nama mesin AI (ADR-014).
 */
function sanitizePromoImpactText(raw: string): string {
  if (!raw) return "";
  const noRp = raw
    .replace(/(?:Rp\.?|IDR)\s*[\d.,]+(?:\s*(?:miliar|milyar|juta|jt|ribu|rb|k|m)\b)?(?:\s*(?:nett|net|\+\+|\+))?/gi, "")
    .replace(/\bRp\.?\b/gi, "");
  return humanizeDashes(sanitizeVisibleText(noRp))
    .replace(/\(\s*[,;·-]?\s*\)/g, "")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/[,;]\s*([,.;:])/g, "$1")
    .replace(/^[\s,;·:-]+|[\s,;·-]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function sanitizeOutletPromoSignal(s: OutletPromoImpactSignal): OutletPromoImpactSignal {
  const defaultTitle = s.entryKind === "event" ? "Event media sosial" : "Promo media sosial";
  return {
    ...s,
    outletLabel: sanitizePromoImpactText(s.outletLabel) || s.outletKey,
    revenueOutlet: sanitizePromoImpactText(s.revenueOutlet) || s.outletKey,
    title: sanitizePromoImpactText(s.title) || defaultTitle,
    source: sanitizePromoImpactText(s.source) || (s.origin === "situs" ? "Situs resmi Sanghyang" : "Media sosial Sanghyang"),
    periodText: sanitizePromoImpactText(s.periodText),
    comparisonLabel: sanitizePromoImpactText(s.comparisonLabel),
    matchedMenus: s.matchedMenus.map((m) => sanitizePromoImpactText(m)).filter(Boolean),
    verdictSummary: sanitizePromoImpactText(s.verdictSummary),
  };
}

type RatingFields = Pick<CompetitorInput, "rating" | "reviewCount" | "ratingSource" | "ratingSourceUrl" | "mapsUrl" | "parentMapsUrl">;
const ratedOnMaps = (c: RatingFields) => c.rating !== null && /^Google Maps/.test(c.ratingSource ?? "");
const ownListing = (c: RatingFields) => (c.mapsUrl && c.mapsUrl !== c.parentMapsUrl ? c.mapsUrl : null);
function mapsSource(c: RatingFields): GraphSource | null {
  if (ratedOnMaps(c)) return { label: "Google Maps", url: c.ratingSourceUrl ?? ownListing(c) };
  const listing = ownListing(c);
  return listing ? { label: "Google Maps", url: listing } : null;
}
function ratingFact(c: RatingFields): string {
  if (c.rating === null) return "Rating Google belum terbaca";
  const count = c.reviewCount ? ` dari ${c.reviewCount.toLocaleString("id-ID")} ulasan` : "";
  return ratedOnMaps(c)
    ? `Rating Google ${c.rating.toLocaleString("id-ID")}${count}`
    : `Rating ${c.rating.toLocaleString("id-ID")}${count} (sumber: ${sanitizeVisibleText(c.ratingSource ?? "tidak tercatat")})`;
}

/**
 * Masukan dengan urutan baris yang sama di setiap DB. Simpul tema mengambil tiga sumber ulasan pertama, simpul fasilitas
 * delapan fakta pertama, dan urutan simpul (termasuk simpul tarif per penginapan) mengikuti urutan baris, sedangkan baris
 * dari DB datang menurut letak fisiknya (berbeda di Postgres lokal dan Supabase). Kompetitor diurutkan menurut nama,
 * bukan UUID yang berbeda per DB. Promo diurutkan oleh mergePromoCaptures.
 */
function inStableOrder(input: GraphInput): GraphInput {
  const names = new Map(input.competitors.map((c) => [c.id, c.name]));
  // competitorId null = tarif Sanghyang sendiri.
  const nameOf = (competitorId: string | null) => (competitorId === null ? "" : (names.get(competitorId) ?? ""));
  return {
    ...input,
    competitors: [...input.competitors].sort((a, b) => byText(a.name, b.name)),
    rates: [...input.rates].sort(
      (a, b) =>
        byText(nameOf(a.competitorId), nameOf(b.competitorId)) ||
        newestFirst(a.checkIn, b.checkIn) ||
        a.price - b.price ||
        a.guests - b.guests ||
        newestFirst(a.observedAt, b.observedAt) ||
        byText(a.sourceUrl, b.sourceUrl),
    ),
    reviews: [...input.reviews].sort(
      (a, b) =>
        newestFirst(a.reviewDate, b.reviewDate) ||
        newestFirst(a.capturedAt, b.capturedAt) ||
        byText(nameOf(a.competitorId), nameOf(b.competitorId)) ||
        byText(a.source, b.source) ||
        byText(a.sourceUrl, b.sourceUrl) ||
        byText(a.sentiment, b.sentiment) ||
        byText(a.themes.join("|"), b.themes.join("|")),
    ),
    articles: [...input.articles].sort(newestArticleFirst),
    facts:
      input.facts &&
      [...input.facts].sort(
        (a, b) =>
          byText(nameOf(a.competitorId), nameOf(b.competitorId)) ||
          byText(a.section, b.section) ||
          byText(a.key, b.key) ||
          newestFirst(a.observedAt, b.observedAt) ||
          byText(a.sourceUrl, b.sourceUrl) ||
          byText(JSON.stringify(a.value), JSON.stringify(b.value)),
      ),
    outletPromoSignals:
      input.outletPromoSignals &&
      [...input.outletPromoSignals].sort(
        (a, b) =>
          byText(a.outletKey, b.outletKey) ||
          byText(b.periodFrom, a.periodFrom) ||
          byText(a.entryKind, b.entryKind) ||
          byText(a.title, b.title) ||
          byText(a.id, b.id),
      ),
  };
}

export function assembleGraph(rows: GraphInput): KnowledgeGraph {
  const input = inStableOrder(rows);
  const nodes = new Map<string, GraphNode>();
  const links: GraphLink[] = [];
  const add = (node: GraphNode) => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
    return node.id;
  };
  const link = (
    source: string,
    target: string,
    label: string,
    meta?: { weight?: number; factors?: GraphLinkFactor[]; modules?: AppModuleKey[] },
  ) => {
    if (!nodes.has(source) || !nodes.has(target)) throw new Error(`Relasi ke simpul yang tidak ada: ${source} -> ${target}`);
    const srcMods = nodes.get(source)?.modules ?? [];
    const tgtMods = nodes.get(target)?.modules ?? [];
    const sharedMods = srcMods.filter((m) => tgtMods.includes(m));
    const derivedModules =
      meta?.modules ??
      (sharedMods.length ? sharedMods : [...new Set([...srcMods, ...tgtMods])].slice(0, 3));
    links.push({
      source,
      target,
      label,
      ...(meta?.weight !== undefined ? { weight: clampScore(meta.weight) } : {}),
      ...(meta?.factors?.length ? { factors: meta.factors } : {}),
      ...(derivedModules.length ? { modules: derivedModules } : {}),
    });
  };
  const structural = (kind: NodeKind, label: string, weight: number, modules: AppModuleKey[]) =>
    add({ id: `${kind}:${slug(label)}`, kind, label, detail: [], sources: [], observedAt: null, outlets: [], weight, modules });
  const platform = (label: string, modules: AppModuleKey[] = ["market-intelligence", "dashboard"]) =>
    structural("sumber", label, 3, modules);
  const area = structural("kawasan", "Kawasan Anyer–Carita", 8, ["dashboard", "market-intelligence"]);

  const ownKeys = new Set(input.ownOutlets.map((o) => o.outletKey));
  const holderByCompetitorId = new Map<string, string>();
  const placeName = new Map<string, string>();
  let ownLodging: string | undefined;
  const tokens: { nodeId: string; words: string[] }[] = [];
  const hasRates = new Set(input.rates.map((r) => r.competitorId));

  const holisticByPair = new Map<string, HolisticScoreInput>();
  for (const hs of input.holisticScores ?? []) {
    holisticByPair.set(`${hs.competitorId}|${hs.outletKey}`, hs);
  }

  // 1. Enam Outlet Sanghyang — terhubung ke seluruh modul aplikasi
  for (const own of input.ownOutlets) {
    const row = input.competitors.find((c) => c.name === own.competitorName);
    const sources = [siteSource(row?.websiteUrl ?? null), row ? mapsSource(row) : null].filter((s): s is GraphSource => s !== null);
    const lodging = LODGING.has(row?.category ?? "");
    const id = add({
      id: `outlet:${own.outletKey}`,
      kind: "outlet",
      label: own.label,
      detail: [row ? ratingFact(row) : "Rating Google belum terbaca", ...(lodging && !hasRates.has(null) ? [NO_RATE_DATA] : [])],
      sources,
      observedAt: row?.observedAt?.toISOString() ?? null,
      outlets: [own.outletKey],
      weight: 10,
      modules: ["operasional", "dashboard", "direksi", "market-intelligence", "galeri-kompetitor", "marketing-sosmed", "omset-strategi"],
      href: `/marketing?bagian=insight-pasar&outlet=${own.outletKey}`,
    });
    link(id, area, "berada di", { weight: 90, modules: ["dashboard", "market-intelligence", "operasional"] });
    placeName.set(id, own.competitorName);
    if (lodging) ownLodging = id;
    if (row) holderByCompetitorId.set(row.id, id);
    if (row && ratedOnMaps(row)) {
      link(id, platform("Google Maps", ["dashboard", "market-intelligence"]), "rating dibaca dari", {
        weight: 85,
        modules: ["dashboard", "market-intelligence"],
      });
    }
    const phrase = own.outletKey === "resort" ? "sanghyang" : fold(own.label);
    tokens.push({ nodeId: id, words: [phrase] });
  }

  // 2. Tipe Kamar Resmi Sanghyang (terhubung ke /direksi & /market-intelligence)
  if (input.officialRoomTypes?.length && nodes.has("outlet:resort")) {
    for (const rt of input.officialRoomTypes) {
      const rid = add({
        id: `kamar:sanghyang:${slug(rt.name)}`,
        kind: "kamar",
        label: `${rt.name} (Sanghyang)`,
        detail: [
          `Kategori ${rt.category}${rt.bedrooms ? ` · ${rt.bedrooms} kamar tidur` : ""}`,
          `Luas: ${rt.areaLabel}`,
          rt.smartTv !== null ? `Smart TV: ${rt.smartTv ? "Ada" : "TV Biasa"}` : "Smart TV: belum tercatat",
          rt.bathtub !== null ? `Bathtub: ${rt.bathtub ? "Ada" : "Tidak"}` : "Bathtub: belum tercatat",
          ...(rt.weekdayPrice !== null || rt.weekendPrice !== null
            ? [
                `Tarif: ${rt.weekdayPrice !== null ? money(rt.weekdayPrice, "IDR") : "-"} (biasa) / ${rt.weekendPrice !== null ? money(rt.weekendPrice, "IDR") : "-" } (akhir pekan)${rt.otaName ? ` via ${rt.otaName}` : ""}`,
              ]
            : []),
          ...(rt.breakfastLabel ? [`Sarapan: ${rt.breakfastLabel}`] : []),
        ],
        sources: [{ label: rt.sourceLabel || "Situs resmi Sanghyang", url: rt.sourceUrl }],
        observedAt: /^\d{4}-\d{2}-\d{2}/.test(rt.observedAt) ? `${rt.observedAt.slice(0, 10)}T00:00:00.000Z` : input.now.toISOString(),
        outlets: ["resort"],
        weight: 3.8,
        modules: ["direksi", "market-intelligence", "dashboard"],
        href: "/marketing?bagian=insight-pasar&lihat=harga&outlet=resort",
      });
      const completeness =
        (rt.areaLabel && rt.areaLabel !== "Belum ada data" ? 30 : 0) +
        (rt.weekdayPrice !== null || rt.weekendPrice !== null ? 35 : 0) +
        (rt.breakfastLabel ? 20 : 0) +
        (rt.smartTv !== null || rt.bathtub !== null ? 15 : 0);
      link("outlet:resort", rid, "tipe kamar resmi", {
        weight: Math.max(50, completeness),
        factors: [
          { key: "spesifikasi", label: "Kelengkapan spesifikasi kamar", score: Math.max(50, completeness), weight: 1 },
        ],
        modules: ["direksi", "market-intelligence"],
      });
      link(rid, platform("Situs resmi Sanghyang", ["direksi", "market-intelligence"]), "spesifikasi dari", {
        weight: 80,
        modules: ["direksi", "market-intelligence"],
      });
    }
  }

  // Pre-agregasi sentimen ulasan per competitorId (dipakai di simpul outlet Sanghyang & kompetitor)
  const reviewSentimentByComp = new Map<string, { total: number; pos: number; neu: number; neg: number }>();
  for (const r of input.reviews) {
    const cur = reviewSentimentByComp.get(r.competitorId) ?? { total: 0, pos: 0, neu: 0, neg: 0 };
    cur.total++;
    if (r.sentiment === "positive") cur.pos++;
    else if (r.sentiment === "negative") cur.neg++;
    else cur.neu++;
    reviewSentimentByComp.set(r.competitorId, cur);
  }

  // 3. Kompetitor dengan bobot relevansi holistik
  for (const c of input.competitors) {
    if (holderByCompetitorId.has(c.id)) continue;
    const role = parseCompsetRole(c.compsetRole);
    const kind: NodeKind | null = c.active
      ? role === "inti"
        ? "pesaing"
        : role === "benchmark"
          ? "acuan"
          : null
      : c.retiredReason
        ? "dikeluarkan"
        : null;
    if (!kind) continue;
    const outlets = c.outlets.filter((k) => ownKeys.has(k));
    if (!outlets.length) continue;
    const tracked = kind !== "dikeluarkan";

    const hasVisual = Boolean((c.placeId && input.visualInsights?.[c.placeId]) || input.visualInsights?.[slug(c.name)]);

    // Skor hanya dari mesin holistik bersama (build.ts); pasangan tanpa skor mesin tampil tanpa skor, bukan skor buatan.
    const outletHolistics = outlets.map((oKey) => {
      const external = holisticByPair.get(`${c.id}|${oKey}`);
      return external
        ? { outletKey: oKey, score: clampScore(external.score) as number | null, factors: external.factors, summary: external.summary }
        : { outletKey: oKey, score: null as number | null, factors: undefined, summary: undefined };
    });
    const bestHolistic = outletHolistics
      .filter((h): h is typeof h & { score: number } => h.score !== null)
      .sort((a, b) => b.score - a.score)[0];
    // Bobot tampilan relasi tanpa skor mesin = ambang peran di mesin yang sama (inti >= 70, acuan >= 55).
    const roleFloor = kind === "pesaing" ? HOLISTIC_SCORE_THRESHOLDS.core : HOLISTIC_SCORE_THRESHOLDS.benchmark;

    const revStats = reviewSentimentByComp.get(c.id);
    const revSummary =
      revStats && revStats.total > 0
        ? `Sentimen ulasan tersimpan (${revStats.total}): ${revStats.pos} positif (${Math.round((revStats.pos / revStats.total) * 100)}%), ${revStats.neu} netral, ${revStats.neg} negatif`
        : null;

    const facts = [
      c.category ? `Kategori ${c.category}` : null,
      c.starRating ? `Bintang ${c.starRating}` : null,
      c.roadKm !== null ? `${c.roadKm.toLocaleString("id-ID")} km jarak tempuh dari Sanghyang` : null,
      tracked && bestHolistic ? `Skor relevansi holistik: ${bestHolistic.score}/100` : null,
      tracked && bestHolistic?.summary ? bestHolistic.summary : null,
      tracked || c.rating !== null ? ratingFact(c) : null,
      tracked && revSummary ? revSummary : null,
      tracked && c.mapsUrl && !ownListing(c) && !ratedOnMaps(c)
        ? "Belum punya listing Google Maps sendiri; tautan utamanya adalah listing hotel induk"
        : null,
      tracked && LODGING.has(c.category ?? "") && !hasRates.has(c.id) ? NO_RATE_DATA : null,
      kind === "dikeluarkan" ? `Dikeluarkan: ${c.retiredReason}` : null,
    ].filter((f): f is string => f !== null);

    const sources = [siteSource(c.websiteUrl), mapsSource(c)].filter((s): s is GraphSource => s !== null);
    const compModules: AppModuleKey[] = tracked
      ? ["market-intelligence", "dashboard", ...(LODGING.has(c.category ?? "") ? (["direksi"] as AppModuleKey[]) : []), ...(hasVisual ? (["galeri-kompetitor"] as AppModuleKey[]) : [])]
      : ["market-intelligence"];
    const nodeWeight =
      kind === "pesaing"
        ? Number((3.5 + ((bestHolistic?.score ?? roleFloor) / 100) * 4.5).toFixed(2))
        : kind === "acuan"
          ? 3.8
          : 2.2;

    const id = add({
      id: `tempat:${c.id}`,
      kind,
      label: c.name,
      detail: facts,
      sources: sources.length ? sources : [{ label: "Daftar kompetitor (keputusan pemilik)", url: null }],
      observedAt: c.observedAt?.toISOString() ?? null,
      outlets,
      weight: nodeWeight,
      modules: compModules,
      href: `/marketing?bagian=insight-pasar&outlet=${outlets[0]}`,
      holisticScore: tracked ? (bestHolistic?.score ?? null) : null,
      holisticFactors: tracked ? bestHolistic?.factors : undefined,
    });

    for (const oh of outletHolistics) {
      const relLabel =
        kind === "pesaing"
          ? "kompetitor inti"
          : kind === "acuan"
            ? "kompetitor acuan"
            : "dikeluarkan dari daftar kompetitor";
      link(`outlet:${oh.outletKey}`, id, relLabel, {
        weight: tracked ? oh.score ?? roleFloor : 15,
        ...(oh.factors ? { factors: oh.factors } : {}),
        modules: compModules,
      });
    }
    if (tracked) {
      holderByCompetitorId.set(c.id, id);
      placeName.set(id, c.name);
      if (ratedOnMaps(c)) {
        link(id, platform("Google Maps", ["dashboard", "market-intelligence"]), "rating dibaca dari", {
          weight: 75,
          modules: ["dashboard", "market-intelligence"],
        });
      }
      const words = fold(c.name).split(/[^a-z0-9]+/).filter((w) => w.length >= 5 && !GENERIC_WORDS.has(w));
      if (LODGING.has(c.category ?? "")) tokens.push({ nodeId: id, words });
    }
  }

  // Outlet di dalam hotel kompetitor terhubung ke hotel induknya
  for (const c of input.competitors) {
    const venue = `tempat:${c.id}`;
    const parent = c.parentId ? `tempat:${c.parentId}` : null;
    if (parent && nodes.has(venue) && nodes.has(parent)) {
      link(venue, parent, "berada di dalam", { weight: 88, modules: ["market-intelligence", "galeri-kompetitor"] });
    }
  }

  // 2b. Tipe Kamar & Luas Hotel Kompetitor (situs resmi + OTA)
  if (input.competitorRoomTypes?.length) {
    const compByPlace = new Map(input.competitors.filter((c) => c.placeId).map((c) => [c.placeId as string, c]));
    for (const entry of input.competitorRoomTypes) {
      if (!entry.roomTypes.length) continue;
      const comp = compByPlace.get(entry.placeId) ?? input.competitors.find((c) => slug(c.name) === slug(entry.hotelName));
      const holder = comp ? holderByCompetitorId.get(comp.id) : undefined;
      if (!comp || !holder || !nodes.has(holder)) continue;
      const roomLines = entry.roomTypes.slice(0, 8).map((rt) => {
        const specs = [
          rt.areaLabel !== "Belum ada data" ? rt.areaLabel : null,
          rt.smartTv !== null ? (rt.smartTv ? "Smart TV" : "TV Biasa") : null,
          rt.bathtub !== null ? (rt.bathtub ? "Bathtub" : null) : null,
          rt.weekdayPrice !== null || rt.weekendPrice !== null
            ? `${rt.weekdayPrice !== null ? money(rt.weekdayPrice, "IDR") : "-"} (biasa) / ${rt.weekendPrice !== null ? money(rt.weekendPrice, "IDR") : "-"} (akhir pekan)`
            : null,
        ].filter(Boolean);
        return `${rt.name} (${rt.category})${specs.length ? `: ${specs.join(", ")}` : ""}`;
      });
      const crid = add({
        id: `kamar:tempat:${comp.id}`,
        kind: "kamar",
        label: `Tipe Kamar ${entry.hotelName} (${entry.roomTypes.length} tipe)`,
        detail: [
          ...(entry.sourceSummary ? [sanitizeVisibleText(entry.sourceSummary)] : []),
          ...roomLines,
        ],
        sources: [{ label: entry.officialWebsiteUrl ? "Situs resmi & OTA" : "OTA Google Hotels", url: entry.officialWebsiteUrl ?? entry.roomTypes[0]?.sourceUrl ?? null }],
        observedAt: entry.observedAt && /^\d{4}-\d{2}-\d{2}/.test(entry.observedAt) ? `${entry.observedAt.slice(0, 10)}T00:00:00.000Z` : input.now.toISOString(),
        outlets: nodes.get(holder)?.outlets ?? ["resort"],
        weight: 3.1,
        modules: ["direksi", "market-intelligence"],
        href: "/marketing?bagian=insight-pasar&lihat=harga&outlet=resort",
      });
      link(holder, crid, "spesifikasi tipe kamar", {
        weight: clampScore(60 + Math.min(35, entry.roomTypes.length * 4)),
        modules: ["direksi", "market-intelligence"],
      });
    }
  }

  // 4. Tarif Google Hotels + Status Sarapan (terhubung ke /direksi Evaluasi Harga)
  const breakfastByHotelId = new Map<string, BreakfastRateSummaryInput[]>();
  for (const b of input.breakfastRates ?? []) {
    breakfastByHotelId.set(b.hotelId, [...(breakfastByHotelId.get(b.hotelId) ?? []), b]);
  }
  const placeIdByHolder = new Map<string, string>();
  if (ownLodging) placeIdByHolder.set(ownLodging, "sanghyang");
  for (const c of input.competitors) {
    const h = holderByCompetitorId.get(c.id);
    if (h && c.placeId) placeIdByHolder.set(h, c.placeId);
  }

  const ratesByHolder = new Map<string, RateInput[]>();
  for (const r of input.rates) {
    const holder = r.competitorId === null ? ownLodging : holderByCompetitorId.get(r.competitorId);
    if (holder) ratesByHolder.set(holder, [...(ratesByHolder.get(holder) ?? []), r]);
  }
  for (const [holder, rates] of ratesByHolder) {
    const sorted = [...rates].sort((a, b) => (a.checkIn?.getTime() ?? 0) - (b.checkIn?.getTime() ?? 0) || a.price - b.price);
    const day = (r: RateInput) => (r.checkIn ? dayLabel(r.checkIn) : null);
    const sources = new Map(sorted.map((r) => [`${day(r)}|${r.sourceUrl}`, { label: day(r) ? `Google Hotels, check-in ${day(r)}` : "Google Hotels", url: r.sourceUrl }]));
    const pid = placeIdByHolder.get(holder);
    const bfRows = pid ? (breakfastByHotelId.get(pid) ?? []) : [];
    const bfLines = bfRows.map((b) => {
      const stayText = b.stay === "weekend" ? "Akhir pekan" : "Hari biasa";
      const withText = b.withBreakfast !== null ? `dengan sarapan ${money(b.withBreakfast, "IDR")}` : null;
      const withoutText = b.withoutBreakfast !== null ? `tanpa sarapan ${money(b.withoutBreakfast, "IDR")}` : null;
      return `Status sarapan (${stayText}): ${[withText, withoutText].filter(Boolean).join(" · ")}`;
    });

    const id = add({
      id: `statistik:tarif:${holder}`,
      kind: "statistik",
      label: `Tarif OTA & Sarapan ${placeName.get(holder) ?? nodes.get(holder)?.label}`,
      detail: [
        ...new Set(
          sorted.map(
            (r) =>
              `${day(r) ? `Check-in ${day(r)}` : "Tanggal check-in tidak tercatat"}: ${money(r.price, r.currency)} per malam, ${r.guests} tamu`,
          ),
        ),
        ...bfLines,
      ],
      sources: [...sources.values()],
      observedAt: new Date(Math.max(...sorted.map((r) => r.observedAt.getTime()))).toISOString(),
      outlets: nodes.get(holder)?.outlets ?? [],
      weight: 3.5,
      modules: ["direksi", "market-intelligence", "dashboard"],
      href: "/marketing?bagian=insight-pasar&lihat=harga&outlet=resort",
    });
    const rateWeight = clampScore(55 + Math.min(30, sorted.length * 2.5) + (bfLines.length > 0 ? 15 : 0));
    link(holder, id, "tarif kamar", {
      weight: rateWeight,
      factors: [
        { key: "cakupan_malam", label: "Cakupan malam jendela 14 hari", score: clampScore(Math.min(100, sorted.length * 8)), weight: 0.7 },
        { key: "sarapan", label: "Ketersediaan data sarapan", score: bfLines.length > 0 ? 100 : 35, weight: 0.3 },
      ],
      modules: ["direksi", "market-intelligence", "dashboard"],
    });
    link(id, platform("Google Hotels", ["direksi", "market-intelligence"]), "dibaca dari", {
      weight: 80,
      modules: ["direksi", "market-intelligence"],
    });
  }

  // 5. Promo vs Event terpisah (<= 90 hari, bebas noise)
  for (const p of mergePromoCaptures(input.promos)) {
    const holder = holderByCompetitorId.get(p.competitorId);
    if (!holder) continue;
    const own = holder.startsWith("outlet:");
    const fromTeam = own && p.source === OWN_TEAM_SOURCE;
    if (!p.sourceUrl && !fromTeam) continue;
    if (own && (p.status === "expired" || (p.endsAt && p.endsAt < input.now))) continue;
    const viaInstagram = /instagram/i.test(p.source);
    const viaTikTok = /tiktok/i.test(p.source);
    const sourceLabel = fromTeam
      ? OWN_TEAM_SOURCE
      : viaInstagram
        ? "Postingan Instagram"
        : viaTikTok
          ? "Postingan TikTok"
          : own
            ? "Halaman penawaran situs resmi Sanghyang"
            : "Halaman promo situs resmi";
    const isEvent = p.kind === "event";
    const ageDays = Math.max(0, Math.round((input.now.getTime() - p.capturedAt.getTime()) / 86_400_000));
    const recencyScore = clampScore(100 - ageDays * 0.9);
    const commercialScore = p.discount ? 92 : p.price ? 84 : isEvent ? 76 : 65;
    const promoWeight = clampScore(recencyScore * 0.55 + commercialScore * 0.45);
    const promoModules: AppModuleKey[] = ["market-intelligence", "omset-strategi", ...(viaInstagram || viaTikTok ? (["marketing-sosmed"] as AppModuleKey[]) : [])];
    const holderOutlets = nodes.get(holder)?.outlets ?? [];

    const id = add({
      id: `promo:${p.id}`,
      kind: own ? (isEvent ? "event-sanghyang" : "promo-sanghyang") : isEvent ? "event" : "promo",
      label: p.title.length > 90 ? `${p.title.slice(0, 89)}…` : p.title,
      detail: [
        `Jenis: ${isEvent ? "Event & Kegiatan" : "Promo Penawaran"}`,
        `Kategori ${p.category}`,
        ...(isEvent ? [`Tanggal acara ${promoDayLabel(p.startsAt, p.endsAt)}`] : []),
        ...(p.discount ? [`Diskon ${p.discount.toLocaleString("id-ID")}%`] : []),
        ...(p.details ?? []).slice(0, 6),
      ],
      sources: [{ label: sourceLabel, url: p.sourceUrl }],
      observedAt: p.capturedAt.toISOString(),
      outlets: holderOutlets,
      weight: isEvent ? 2.4 : 2.6,
      modules: promoModules,
      href: holderOutlets[0] ? `/marketing?bagian=strategy&outlet=${holderOutlets[0]}` : "/marketing?bagian=strategy",
    });
    link(holder, id, own ? (isEvent ? "menggelar" : "menawarkan") : isEvent ? "menggelar event" : "menjalankan promo", {
      weight: promoWeight,
      factors: [
        { key: "kebaruan", label: "Kebaruan (<= 90 hari)", score: recencyScore, weight: 0.55 },
        { key: "nilai_tawaran", label: "Kejelasan penawaran/acara", score: commercialScore, weight: 0.45 },
      ],
      modules: promoModules,
    });
    link(
      id,
      platform(
        fromTeam
          ? OWN_TEAM_SOURCE
          : viaInstagram
            ? "Instagram"
            : viaTikTok
              ? "TikTok"
              : own
                ? "Situs resmi Sanghyang"
                : "Situs resmi kompetitor",
        promoModules,
      ),
      fromTeam ? "dilaporkan oleh" : "dibaca dari",
      { weight: 70, modules: promoModules },
    );
  }

  // 6. Ulasan tamu & tema sentimen (Google Maps, OTA, Media Sosial)
  const reviewHoldersFor = (r: ReviewInput): string[] => {
    const baseHolder = holderByCompetitorId.get(r.competitorId);
    if (!baseHolder) return [];
    if (baseHolder === ownLodging) {
      const tagged = r.themes
        .filter((t) => ownKeys.has(t) && nodes.has(`outlet:${t}`))
        .map((t) => `outlet:${t}`);
      if (tagged.length > 0) return [...new Set(tagged)];
    }
    return [baseHolder];
  };

  interface ThemeStat {
    total: number;
    positive: number;
    negative: number;
    sources: GraphSource[];
    observedAt: Date;
    holders: Map<string, { n: number; pos: number; neg: number }>;
  }
  const themeStats = new Map<string, ThemeStat>();
  const ownReviewSentimentByOutlet = new Map<string, { total: number; pos: number; neu: number; neg: number }>();
  for (const r of input.reviews) {
    const holders = reviewHoldersFor(r);
    if (!holders.length) continue;
    for (const holder of holders) {
      if (holder.startsWith("outlet:")) {
        const os = ownReviewSentimentByOutlet.get(holder) ?? { total: 0, pos: 0, neu: 0, neg: 0 };
        os.total++;
        if (r.sentiment === "positive") os.pos++;
        else if (r.sentiment === "negative") os.neg++;
        else os.neu++;
        ownReviewSentimentByOutlet.set(holder, os);
      }
      for (const theme of visibleThemes(r.themes).filter((t) => !ownKeys.has(t))) {
        const t: ThemeStat = themeStats.get(theme) ?? { total: 0, positive: 0, negative: 0, sources: [], observedAt: r.capturedAt, holders: new Map() };
        const h = t.holders.get(holder) ?? { n: 0, pos: 0, neg: 0 };
        h.n++;
        t.total++;
        if (r.sentiment === "positive") {
          h.pos++;
          t.positive++;
        } else if (r.sentiment === "negative") {
          h.neg++;
          t.negative++;
        }
        if (t.sources.length < 3 && !t.sources.some((s) => s.url === r.sourceUrl)) {
          t.sources.push({ label: `Ulasan ${r.source}`, url: r.sourceUrl });
        }
        if (r.capturedAt > t.observedAt) t.observedAt = r.capturedAt;
        t.holders.set(holder, h);
        themeStats.set(theme, t);
      }
    }
  }
  for (const [theme, t] of themeStats) {
    const outlets = [...new Set([...t.holders.keys()].flatMap((h) => nodes.get(h)?.outlets ?? []))];
    const id = add({
      id: `tema:${slug(theme)}`,
      kind: "tema",
      label: theme,
      detail: [`${t.total} ulasan tersimpan menyebut tema ini (${t.positive} positif, ${t.negative} negatif)`],
      sources: t.sources,
      observedAt: t.observedAt.toISOString(),
      outlets,
      weight: 2 + Math.log2(1 + t.total),
      modules: ["market-intelligence", "dashboard"],
      href: outlets[0] ? `/marketing?bagian=insight-pasar&outlet=${outlets[0]}` : "/marketing?bagian=insight-pasar",
    });
    for (const [holder, h] of t.holders) {
      const volScore = clampScore(Math.min(100, Math.log2(1 + h.n) * 28));
      const negRatio = h.n > 0 ? clampScore((h.neg / h.n) * 100) : 0;
      const edgeWeight = clampScore(volScore * 0.65 + negRatio * 0.35);
      link(holder, id, `${h.n} ulasan, ${h.neg} negatif`, {
        weight: edgeWeight,
        factors: [
          { key: "volume", label: "Frekuensi penyebutan", score: volScore, weight: 0.65 },
          { key: "urgensi_negatif", label: "Proporsi keluhan", score: negRatio, weight: 0.35 },
        ],
        modules: ["market-intelligence", "dashboard"],
      });
    }
  }

  // Lengkapi detail sentimen ulasan langsung pada simpul outlet Sanghyang (mengikuti penandaan outlet pada tema ulasan)
  for (const own of input.ownOutlets) {
    const outletId = `outlet:${own.outletKey}`;
    const row = input.competitors.find((c) => c.name === own.competitorName);
    const outletNode = nodes.get(outletId);
    const stats = ownReviewSentimentByOutlet.get(outletId) ?? (row ? reviewSentimentByComp.get(row.id) : undefined);
    if (outletNode && stats && stats.total > 0) {
      outletNode.detail.push(
        `Sentimen ulasan tersimpan (${stats.total}): ${stats.pos} positif (${Math.round((stats.pos / stats.total) * 100)}%), ${stats.neu} netral, ${stats.neg} negatif`,
      );
    }
  }

  // 7. Sinyal Berita Kawasan (/dashboard & /market-intelligence)
  for (const a of input.articles) {
    if (!a.url) continue;
    const title = fold(a.title);
    const matched = tokens.filter((t) => t.words.some((w) => containsWord(title, w))).map((t) => t.nodeId);
    const classifiedOutlets = (a.outlets ?? []).filter((o) => ownKeys.has(o));
    const outlets = [...new Set([...classifiedOutlets, ...matched.flatMap((m) => nodes.get(m)?.outlets ?? [])])];
    const details = [
      a.publishedAt ? `Terbit ${a.publishedAt.toISOString().slice(0, 10)}` : "Tanggal terbit tidak tercantum",
      ...(a.kind ? [`Jenis berita: ${a.kind}`] : []),
      ...(a.location ? [`Lokasi: ${a.location}${a.distanceKm !== null && a.distanceKm !== undefined ? ` (${Math.round(a.distanceKm)} km)` : ""}`] : []),
      ...(a.readSummary ? [sanitizeVisibleText(a.readSummary)] : []),
      ...(a.readNote ? [`Kaitan outlet: ${sanitizeVisibleText(a.readNote)}`] : []),
    ];
    const id = add({
      id: `berita:${a.id}`,
      kind: "berita",
      label: withoutPublisher(a.title),
      detail: details,
      sources: [{ label: a.publisher, url: a.url }],
      observedAt: a.publishedAt?.toISOString() ?? null,
      outlets,
      weight: matched.length || classifiedOutlets.length ? 2.4 : 1.6,
      modules: ["dashboard", "market-intelligence"],
      href: "/laporan-resort",
    });
    for (const oKey of classifiedOutlets) {
      const oNode = `outlet:${oKey}`;
      if (nodes.has(oNode) && !matched.includes(oNode)) {
        link(id, oNode, "relevan untuk outlet", { weight: 80, modules: ["dashboard", "market-intelligence"] });
      }
    }
    if (matched.length) {
      for (const m of matched) {
        link(id, m, "menyebut", { weight: 78, modules: ["dashboard", "market-intelligence"] });
      }
    } else if (classifiedOutlets.length === 0) {
      link(id, area, "tentang kawasan", { weight: 52, modules: ["dashboard", "market-intelligence"] });
    }
    link(id, platform("Google News", ["dashboard", "market-intelligence"]), "ditemukan lewat", {
      weight: 60,
      modules: ["dashboard", "market-intelligence"],
    });
  }

  // 8. (TPK BPS Banten & Market Cap berbasis BPS telah dihapus permanen sesuai keputusan pemilik.)

  // 9. Strategi, Evaluasi Harga, Target Bulanan, Potret & Sinyal Operasional VHP
  if (input.roomCorridors?.length && nodes.has("outlet:resort")) {
    const corridorDetails = input.roomCorridors.map((c) => {
      const wd = c.weekdayFloor !== null ? `Lantai P25 hari biasa ${money(c.weekdayFloor, "IDR")} (median ${c.weekdayMedian ? money(c.weekdayMedian, "IDR") : "-"})` : "Koridor hari biasa belum cukup sampel";
      const we = c.weekendFloor !== null ? `akhir pekan ${money(c.weekendFloor, "IDR")}` : "";
      return `${c.room}: ${wd}${we ? `, ${we}` : ""}`;
    });
    const bfCount = (input.breakfastRates ?? []).length;
    if (input.executiveBreakfastNote) {
      corridorDetails.push(input.executiveBreakfastNote.slice(0, 220));
    } else if (bfCount > 0) {
      corridorDetails.push(`${bfCount} pasangan tarif dengan vs tanpa sarapan terpantau pada evaluasi harga`);
    }
    const sid = add({
      id: "strategi:direksi:resort",
      kind: "strategi",
      label: "Evaluasi Harga Kamar & Sarapan",
      detail: corridorDetails.slice(0, 6),
      sources: [{ label: `Evaluasi Tarif OTA (${input.ratesCapturedAt})`, url: null }],
      observedAt: input.now.toISOString(),
      outlets: ["resort"],
      weight: 5.5,
      modules: ["direksi", "dashboard", "omset-strategi", "operasional"],
      href: "/marketing?bagian=insight-pasar&lihat=harga&outlet=resort",
    });
    link("outlet:resort", sid, "evaluasi koridor harga", {
      weight: 92,
      factors: [
        { key: "koridor_p25", label: "Kepatuhan lantai harga P25", score: 95, weight: 0.6 },
        { key: "paritas_sarapan", label: "Kesetaraan status sarapan", score: bfCount > 0 ? 90 : 50, weight: 0.4 },
      ],
      modules: ["direksi", "dashboard", "operasional"],
    });
    if (nodes.has("statistik:tarif:outlet:resort")) {
      link("statistik:tarif:outlet:resort", sid, "dasar evaluasi harga", {
        weight: 88,
        modules: ["direksi"],
      });
    }
  }

  for (const g of input.goals ?? []) {
    const outletId = `outlet:${g.outletKey}`;
    if (!nodes.has(outletId)) continue;
    const details = [
      `Bulan ${monthLabel(g.month.slice(0, 7))} (diisi ${g.filledBy})`,
      ...(g.targetRevenueGrowthPct !== null ? [`Target pertumbuhan omset: ${g.targetRevenueGrowthPct > 0 ? "+" : ""}${g.targetRevenueGrowthPct}%`] : []),
      ...(g.targetRating !== null ? [`Target rating Google: ${g.targetRating}`] : []),
      ...(g.strategy ? [`Strategi: ${g.strategy.slice(0, 140)}`] : []),
      ...(g.decisions ? [`Keputusan: ${g.decisions.slice(0, 140)}`] : []),
    ];
    const gid = add({
      id: `strategi:target:${g.outletKey}`,
      kind: "strategi",
      label: `Target & Strategi ${nodes.get(outletId)?.label} (${monthLabel(g.month.slice(0, 7))})`,
      detail: details,
      sources: [{ label: `Target tim pemasaran (${g.filledBy})`, url: null }],
      observedAt: g.updatedAt.toISOString(),
      outlets: [g.outletKey],
      weight: 4.5,
      modules: ["omset-strategi", "dashboard"],
      href: "/pengaturan",
    });
    link(outletId, gid, "target & strategi bulanan", { weight: 86, modules: ["omset-strategi", "dashboard"] });
  }

  for (const snap of input.monthlySnapshots ?? []) {
    const outletId = `outlet:${snap.outletKey}`;
    if (!nodes.has(outletId)) continue;
    const sid = add({
      id: `strategi:snapshot:${snap.outletKey}`,
      kind: "strategi",
      label: `Potret Bulanan ${nodes.get(outletId)?.label} (${monthLabel(snap.month.slice(0, 7))})`,
      detail: [
        snap.googleRating !== null ? `Rating Google saat dipotret: ${snap.googleRating.toLocaleString("id-ID")}` : "Rating Google belum tercatat",
        ...(snap.pricePositioningIndex !== null ? [`Indeks posisi harga: ${snap.pricePositioningIndex.toLocaleString("id-ID")}`] : []),
        `${snap.reviewsRecorded} ulasan tercatat`,
      ],
      sources: [{ label: "Potret bulanan otomatis", url: null }],
      observedAt: snap.capturedAt.toISOString(),
      outlets: [snap.outletKey],
      weight: 3.5,
      modules: ["dashboard", "omset-strategi"],
      href: `/marketing?bagian=insight-pasar&outlet=${snap.outletKey}`,
    });
    link(outletId, sid, "potret performa bulanan", { weight: 76, modules: ["dashboard", "omset-strategi"] });
  }

  // 9b. Sinyal Operasional Internal VHP (5 keluarga simpul terabstraksi, 0 nominal rupiah)
  if (input.internalSignals) {
    const statusText = (s: "tercapai" | "on_track" | "tertinggal") =>
      s === "tercapai" ? "Tercapai" : s === "on_track" ? "Sesuai laju" : "Perlu percepatan";
    const vhpPlatform = platform("Operasional VHP", ["operasional", "omset-strategi", "dashboard"]);

    for (const own of input.ownOutlets) {
      const key = own.outletKey as OutletKey;
      const outletId = `outlet:${key}`;
      if (!nodes.has(outletId)) continue;
      const sig = input.internalSignals[key];
      if (!sig) continue;

      // (1) operasional:kinerja:${key}
      if (sig.performance) {
        const perf = sig.performance;
        const details: string[] = [
          `Data VHP terabstraksi s.d. ${perf.dataThrough} (tanpa nominal rupiah)`,
        ];
        if (perf.targetAchievementPct !== null) {
          const scopeLabel = perf.targetScope === "gabungan_dbar_dbc" ? "target gabungan d'Bar & DBC" : "target bulanan";
          const sourceNote = perf.targetSource === "db" ? "target Pengaturan" : "target bawaan standar";
          details.push(
            `Capaian ${scopeLabel}: ${fmtPct(perf.targetAchievementPct)}${perf.status ? ` (${statusText(perf.status)})` : ""} · ${sourceNote}`,
          );
        }
        if (perf.momGrowthPct !== null) {
          details.push(
            `Pertumbuhan MoM (tanggal setara): ${perf.momGrowthPct >= 0 ? "+" : ""}${fmtPct(perf.momGrowthPct)}`,
          );
        }
        if (perf.contributionSharePct !== null) {
          details.push(`Kontribusi ke total 6 outlet: ${fmtPct(perf.contributionSharePct)}`);
        }
        if (perf.dbarPartSharePct != null) {
          const partName = key === "dragon-beach-club" ? "DBC" : "d'Bar & Karaoke";
          details.push(`Porsi ${partName} pada gabungan d'Bar & DBC: ${fmtPct(perf.dbarPartSharePct)}`);
        }
        if (perf.dbarDiscountPct != null) {
          details.push(`Porsi diskon gabungan d'Bar & DBC: ${fmtPct(perf.dbarDiscountPct)}`);
        }
        if (perf.openDays != null) {
          details.push(`Hari beroperasi tercatat: ${perf.openDays} hari`);
        }

        const targetDeviation = perf.targetAchievementPct !== null ? Math.abs(100 - Math.min(130, perf.targetAchievementPct)) : 30;
        const momMagnitude = perf.momGrowthPct !== null ? Math.min(50, Math.abs(perf.momGrowthPct)) : 15;
        const perfEdgeWeight = clampScore(55 + targetDeviation * 0.45 + momMagnitude * 0.4);
        const perfNodeWeight = Number((3.6 + (perfEdgeWeight / 100) * 3.2).toFixed(2));
        const kid = add({
          id: `operasional:kinerja:${key}`,
          kind: "operasional",
          label: `Kinerja VHP ${own.label} (${monthLabel(perf.month)})`,
          detail: details,
          sources: [{ label: `Data operasional VHP s.d. ${perf.dataThrough}`, url: null }],
          observedAt: `${perf.dataThrough}T00:00:00.000Z`,
          outlets: [key],
          weight: perfNodeWeight,
          modules: ["operasional", "omset-strategi", "dashboard"],
          href: perf.targetAchievementPct !== null ? "/pengaturan" : "/",
        });
        link(outletId, kid, "kinerja operasional VHP", {
          weight: perfEdgeWeight,
          factors: [
            { key: "deviasi_target", label: "Jarak terhadap target bulanan", score: clampScore(50 + targetDeviation), weight: 0.6 },
            { key: "momentum_mom", label: "Dinamika pertumbuhan MoM", score: clampScore(50 + momMagnitude), weight: 0.4 },
          ],
          modules: ["operasional", "omset-strategi", "dashboard"],
        });
        link(kid, vhpPlatform, "diolah dari", { weight: 88, modules: ["operasional", "omset-strategi"] });
      }

      // (2) operasional:okupansi:resort
      const resortOccPct = key === "resort" ? sig.resortStay?.occPct : null;
      if (key === "resort" && sig.resortStay && resortOccPct !== null && resortOccPct !== undefined) {
        const stay = sig.resortStay;
        const details: string[] = [
          `Okupansi (OCC): ${fmtPct(resortOccPct)} (${stay.nightsObserved} malam terdata)`,
        ];
        if (stay.prevOccPct !== null && stay.occDeltaPts !== null) {
          details.push(
            `Perubahan OCC MoM: ${stay.occDeltaPts >= 0 ? "+" : ""}${stay.occDeltaPts.toLocaleString("id-ID")} poin (sebelumnya ${fmtPct(stay.prevOccPct)})`,
          );
        }
        details.push(
          `Komposisi segmen: OTA ${fmtPct(stay.segmentMixPct.ota)}, Walk-In ${fmtPct(stay.segmentMixPct.walkIn)}, FIT ${fmtPct(stay.segmentMixPct.fit)}, Korporat ${fmtPct(stay.segmentMixPct.corp)}`,
        );
        if (stay.directVsOtaRatio !== null) {
          details.push(`Rasio tamu langsung (FIT + Walk-In) dibanding OTA: ${stay.directVsOtaRatio.toLocaleString("id-ID")}x`);
        }
        if (stay.roomTypesByShare.length > 0) {
          const topRm = stay.roomTypesByShare[0];
          const lowRm = stay.roomTypesByShare[stay.roomTypesByShare.length - 1];
          details.push(
            `Tipe kamar terpadat: ${topRm.name} (${fmtPct(topRm.nightsSharePct)} malam kamar); terendah: ${lowRm.name} (${fmtPct(lowRm.nightsSharePct)})`,
          );
        }

        const occDeltaAbs = stay.occDeltaPts !== null ? Math.min(40, Math.abs(stay.occDeltaPts)) : 15;
        const otaWeight = Math.min(100, stay.segmentMixPct.ota);
        const occEdgeWeight = clampScore(60 + occDeltaAbs * 0.7 + otaWeight * 0.2);
        const oid = add({
          id: "operasional:okupansi:resort",
          kind: "operasional",
          label: `Okupansi & Segmen Kamar (${fmtPct(resortOccPct)})`,
          detail: details,
          sources: [{ label: `F/O Journal VHP s.d. ${sig.dataThrough ?? input.now.toISOString().slice(0, 10)}`, url: null }],
          observedAt: sig.dataThrough ? `${sig.dataThrough}T00:00:00.000Z` : input.now.toISOString(),
          outlets: ["resort"],
          weight: Number((4.2 + (occEdgeWeight / 100) * 3).toFixed(2)),
          modules: ["operasional", "direksi", "omset-strategi", "dashboard"],
          href: "/",
        });
        link("outlet:resort", oid, "okupansi & segmen kamar", {
          weight: occEdgeWeight,
          factors: [
            { key: "perubahan_occ_mom", label: "Perubahan OCC vs bulan lalu", score: clampScore(50 + occDeltaAbs), weight: 0.55 },
            { key: "ketergantungan_ota", label: "Porsi segmen OTA", score: clampScore(otaWeight), weight: 0.45 },
          ],
          modules: ["operasional", "direksi", "omset-strategi"],
        });
        link(oid, vhpPlatform, "diolah dari", { weight: 88, modules: ["operasional", "direksi"] });
      }

      // (3) operasional:menu:${key}
      if (sig.menuHealth && (sig.menuHealth.topMenus.length > 0 || sig.menuHealth.slowMenuCount > 0 || sig.menuHealth.deadMenuCount > 0)) {
        const mh = sig.menuHealth;
        const details: string[] = [`Data kasir POS VHP s.d. ${mh.lastDataDay}`];
        if (mh.topMenus.length > 0) {
          details.push(
            `Menu terlaris: ${mh.topMenus
              .slice(0, 3)
              .map((m) => `${m.description} (${fmtPct(m.salesSharePct)}, ${m.qty} porsi)`)
              .join("; ")}`,
          );
        }
        details.push(`Menu lambat (90 hari): ${mh.slowMenuCount} item · Menu mati (0 porsi 90 hari): ${mh.deadMenuCount} item`);
        if (mh.slowestSamples.length > 0) {
          details.push(
            `Contoh menu lambat: ${mh.slowestSamples
              .slice(0, 3)
              .map((m) => `${m.description} (${m.windowQty} porsi)`)
              .join(", ")}`,
          );
        }
        const issueScore = clampScore(45 + Math.min(55, mh.slowMenuCount * 1.5 + mh.deadMenuCount * 2));
        const mid = add({
          id: `operasional:menu:${key}`,
          kind: "operasional",
          label: `Kesehatan Menu ${own.label} (${mh.slowMenuCount} lambat, ${mh.deadMenuCount} mati)`,
          detail: details,
          sources: [{ label: `Kasir POS VHP s.d. ${mh.lastDataDay}`, url: null }],
          observedAt: `${mh.lastDataDay}T00:00:00.000Z`,
          outlets: [key],
          weight: Number((3.4 + (issueScore / 100) * 2.8).toFixed(2)),
          modules: ["operasional", "direksi", "omset-strategi"],
          href: "/",
        });
        link(outletId, mid, "kesehatan menu kasir VHP", {
          weight: issueScore,
          factors: [
            { key: "menu_lambat_mati", label: "Beban menu lambat & mati 90 hari", score: issueScore, weight: 1 },
          ],
          modules: ["operasional", "direksi", "omset-strategi"],
        });
        link(mid, vhpPlatform, "diolah dari", { weight: 82, modules: ["operasional"] });
      }

      // (4) operasional:audit-promo:${key} (hanya bila ada event teraudit > 0)
      if (sig.promoAudit && sig.promoAudit.totalAudited > 0) {
        const pa = sig.promoAudit;
        const details: string[] = [
          `${pa.totalAudited} promo diaudit terhadap kasir VHP (7 hari sebelum vs sesudah)`,
          `Hasil: ${pa.naikCount} NAIK · ${pa.naikTipisCount} NAIK_TIPIS · ${pa.tidakNaikCount} TIDAK_NAIK`,
        ];
        if (pa.topLifts.length > 0) {
          details.push(
            `Promo naik tertinggi: ${pa.topLifts
              .slice(0, 2)
              .map((p) => `${p.keyword}${p.qtyPct !== null ? ` (+${p.qtyPct}%)` : ""}`)
              .join(", ")}`,
          );
        }
        if (pa.noLiftSamples.length > 0) {
          details.push(`Promo tidak naik: ${pa.noLiftSamples.slice(0, 2).map((p) => p.keyword).join(", ")}`);
        }
        const effectiveRate = pa.naikCount + pa.tidakNaikCount > 0 ? (pa.naikCount / (pa.naikCount + pa.tidakNaikCount)) * 100 : 50;
        const paWeight = clampScore(55 + Math.min(40, pa.totalAudited * 5) + (100 - effectiveRate) * 0.15);
        const paid = add({
          id: `operasional:audit-promo:${key}`,
          kind: "operasional",
          label: `Audit Promo ${own.label} (${pa.naikCount} NAIK · ${pa.tidakNaikCount} TIDAK_NAIK)`,
          detail: details,
          sources: [{ label: "Audit Promo kasir VHP", url: null }],
          observedAt: sig.dataThrough ? `${sig.dataThrough}T00:00:00.000Z` : input.now.toISOString(),
          outlets: [key],
          weight: 3.6,
          modules: ["operasional", "marketing-sosmed", "omset-strategi"],
          href: `/marketing?bagian=strategy&outlet=${key}`,
        });
        link(outletId, paid, "audit efektivitas promo", {
          weight: paWeight,
          factors: [
            { key: "rasio_naik", label: "Rasio promo NAIK vs TIDAK_NAIK", score: clampScore(effectiveRate), weight: 1 },
          ],
          modules: ["operasional", "marketing-sosmed", "omset-strategi"],
        });
        link(paid, vhpPlatform, "diolah dari", { weight: 80, modules: ["operasional", "marketing-sosmed"] });
      }

      // (5) operasional:akuisisi:resort (hanya bila data WA closing/kampanye tersedia)
      if (key === "resort" && sig.acquisition && (sig.acquisition.waClosingCount > 0 || sig.acquisition.waClosingRatePct !== null || sig.acquisition.campaignVerdicts.length > 0)) {
        const acq = sig.acquisition;
        const details: string[] = [
          `WA closing tercatat: ${acq.waClosingCount} reservasi${acq.waClosingRatePct !== null ? ` (closing rate ${fmtPct(acq.waClosingRatePct)})` : ""}`,
        ];
        if (acq.periodRange) {
          details.push(`Periode pencatatan WA: ${acq.periodRange.from} s.d. ${acq.periodRange.to}`);
        }
        const aid = add({
          id: "operasional:akuisisi:resort",
          kind: "operasional",
          label: `Akuisisi & Closing WA Resort${acq.waClosingRatePct !== null ? ` (${fmtPct(acq.waClosingRatePct)})` : ""}`,
          detail: details,
          sources: [{ label: "Catatan closing WhatsApp CS", url: null }],
          observedAt: acq.periodRange ? `${acq.periodRange.to}T00:00:00.000Z` : input.now.toISOString(),
          outlets: ["resort"],
          weight: 3.4,
          modules: ["operasional", "marketing-sosmed", "omset-strategi"],
          href: "/marketing?bagian=iklan&lihat=google",
        });
        link("outlet:resort", aid, "akuisisi & closing reservasi", {
          weight: clampScore(60 + (acq.waClosingRatePct ?? 20) * 0.4),
          modules: ["operasional", "marketing-sosmed", "omset-strategi"],
        });
        link(aid, vhpPlatform, "dicatat bersama", { weight: 76, modules: ["operasional", "marketing-sosmed"] });
      }

      // (6) Rincian hasil konsolidasi VRP (P10 LN-9, permintaan pemilik 27 Nov 2026): menu, segmen tamu, tipe kamar,
      //     efek promo, dan kampanye iklan menjadi simpul sendiri yang tersambung ke simpul ringkasan di atas dan ke data
      //     pasar (tipe kamar resmi, promo Sanghyang). Tetap tanpa nominal rupiah: porsi, jumlah, dan tanggal saja.
      const vhpSource = [{ label: `Data operasional VHP s.d. ${sig.dataThrough ?? "belum ada data"}`, url: null }];
      const vhpObserved = sig.dataThrough ? `${sig.dataThrough}T00:00:00.000Z` : input.now.toISOString();
      const shortTitle = (text: string) => (text.length > 70 ? `${text.slice(0, 69)}…` : text);

      const menuHealthId = `operasional:menu:${key}`;
      if (sig.menuHealth && nodes.has(menuHealthId)) {
        const mh = sig.menuHealth;
        mh.topMenus.slice(0, 5).forEach((m, i) => {
          const id = add({
            id: `operasional:menu-laris:${key}:${slug(m.description)}`,
            kind: "operasional",
            label: `Menu laris ${own.label}: ${m.description}`,
            detail: [`Peringkat ${i + 1} porsi penjualan kasir: ${fmtPct(m.salesSharePct)}`, `${m.qty.toLocaleString("id-ID")} porsi terjual`],
            sources: vhpSource,
            observedAt: vhpObserved,
            outlets: [key],
            weight: Number((2 + Math.min(m.salesSharePct, 40) / 20).toFixed(2)),
            modules: ["operasional", "dashboard"],
            href: "/",
          });
          link(menuHealthId, id, "menu terlaris", { weight: clampScore(50 + m.salesSharePct * 2), modules: ["operasional"] });
        });
        for (const s of mh.slowestSamples.slice(0, 3)) {
          const id = add({
            id: `operasional:menu-lambat:${key}:${slug(s.description)}`,
            kind: "operasional",
            label: `Menu lambat ${own.label}: ${s.description}`,
            detail: [`${s.windowQty.toLocaleString("id-ID")} porsi dalam 90 hari terakhir`, `Terakhir terjual ${s.lastSold}`],
            sources: vhpSource,
            observedAt: vhpObserved,
            outlets: [key],
            weight: 1.6,
            modules: ["operasional", "dashboard"],
            href: "/",
          });
          link(menuHealthId, id, "menu lambat", { weight: 55, modules: ["operasional"] });
        }
        for (const d of mh.deadSamples.slice(0, 3)) {
          const id = add({
            id: `operasional:menu-mati:${key}:${slug(d.description)}`,
            kind: "operasional",
            label: `Menu tidak terjual 90 hari ${own.label}: ${d.description}`,
            detail: [`Terakhir terjual ${d.lastSold}`],
            sources: vhpSource,
            observedAt: vhpObserved,
            outlets: [key],
            weight: 1.4,
            modules: ["operasional", "dashboard"],
            href: "/",
          });
          link(menuHealthId, id, "tidak terjual 90 hari", { weight: 50, modules: ["operasional"] });
        }
      }

      const stayId = "operasional:okupansi:resort";
      if (key === "resort" && sig.resortStay && nodes.has(stayId)) {
        const stay = sig.resortStay;
        const segments = [
          ["fit", "FIT"],
          ["walkIn", "Walk-in"],
          ["ota", "OTA"],
          ["corp", "Korporat"],
          ["other", "Lainnya"],
        ] as const;
        for (const [field, label] of segments) {
          const share = stay.segmentMixPct[field];
          if (!(share > 0)) continue;
          const id = add({
            id: `operasional:segmen:${field}`,
            kind: "operasional",
            label: `Segmen tamu ${label}: ${fmtPct(share)} malam kamar`,
            detail: [`Porsi malam kamar segmen ${label} dari F/O Journal VHP`],
            sources: vhpSource,
            observedAt: vhpObserved,
            outlets: ["resort"],
            weight: Number((2 + share / 25).toFixed(2)),
            modules: ["operasional", "direksi", "marketing-sosmed"],
            href: "/laporan-resort",
          });
          link(stayId, id, "komposisi segmen tamu", { weight: clampScore(45 + share), modules: ["operasional", "direksi"] });
        }
        for (const rt of stay.roomTypesByShare) {
          // Tipe kamar yang ada di katalog resmi disambungkan ke simpulnya, jadi data jual VHP bertemu data pasar kamar.
          const catalogId = `kamar:sanghyang:${slug(rt.name)}`;
          if (nodes.has(catalogId)) {
            link(stayId, catalogId, `terjual ${fmtPct(rt.nightsSharePct)} malam kamar`, { weight: clampScore(45 + rt.nightsSharePct), modules: ["operasional", "direksi"] });
            continue;
          }
          const id = add({
            id: `operasional:tipe-kamar:${slug(rt.name)}`,
            kind: "operasional",
            label: `Tipe kamar terjual: ${rt.name}`,
            detail: [`${fmtPct(rt.nightsSharePct)} malam kamar terjual`, `Porsi kontribusi kamar ${fmtPct(rt.revenueSharePct)}`],
            sources: vhpSource,
            observedAt: vhpObserved,
            outlets: ["resort"],
            weight: Number((1.8 + rt.nightsSharePct / 30).toFixed(2)),
            modules: ["operasional", "direksi"],
            href: "/laporan-resort",
          });
          link(stayId, id, "tipe kamar terjual", { weight: clampScore(45 + rt.nightsSharePct), modules: ["operasional", "direksi"] });
        }
      }

      const auditId = `operasional:audit-promo:${key}`;
      if (sig.promoAudit && nodes.has(auditId)) {
        const ownPromoNodes = [...nodes.values()].filter((n) => (n.kind === "promo-sanghyang" || n.kind === "event-sanghyang") && n.outlets.includes(key));
        const samples = [
          ...sig.promoAudit.topLifts.map((p) => ({ ...p, lifted: true })),
          ...sig.promoAudit.noLiftSamples.map((p) => ({ ...p, lifted: false })),
        ].slice(0, 6);
        for (const p of samples) {
          const effect = p.qtyPct !== null ? `${p.qtyPct >= 0 ? "+" : ""}${fmtPct(p.qtyPct)} porsi menu terkait` : "perubahan belum terukur";
          const relation = p.lifted ? `menaikkan penjualan (${effect})` : `tidak menaikkan penjualan (${effect})`;
          const title = fold(p.title).slice(0, 40);
          const match = ownPromoNodes.find((n) => title.length >= 8 && fold(n.label).includes(title));
          if (match) {
            link(auditId, match.id, relation, { weight: p.lifted ? 78 : 58, modules: ["operasional", "marketing-sosmed"] });
            continue;
          }
          const id = add({
            id: `operasional:promo-efek:${key}:${slug(p.title).slice(0, 60)}`,
            kind: "operasional",
            label: `${p.lifted ? "Promo menaikkan penjualan" : "Promo tanpa kenaikan"}: ${shortTitle(p.title)}`,
            detail: [`Kata kunci menu: ${p.keyword}`, effect, `Tanggal unggah ${p.postDate}`],
            sources: vhpSource,
            observedAt: `${p.postDate}T00:00:00.000Z`,
            outlets: [key],
            weight: p.lifted ? 2 : 1.6,
            modules: ["operasional", "marketing-sosmed"],
            href: `/marketing?bagian=strategy&outlet=${key}`,
          });
          link(auditId, id, relation, { weight: p.lifted ? 78 : 58, modules: ["operasional", "marketing-sosmed"] });
        }
      }

      const acquisitionId = "operasional:akuisisi:resort";
      if (key === "resort" && sig.acquisition && nodes.has(acquisitionId)) {
        for (const c of sig.acquisition.campaignVerdicts.slice(0, 6)) {
          const id = add({
            id: `operasional:kampanye:${slug(c.campaign)}`,
            kind: "operasional",
            label: `Kampanye iklan: ${shortTitle(c.campaign)}`,
            detail: [`${c.guests.toLocaleString("id-ID")} tamu tercatat dari kampanye`, `Penilaian: ${c.verdict}`],
            sources: [{ label: "Kampanye iklan dan catatan reservasi", url: null }],
            observedAt: sig.acquisition.periodRange ? `${sig.acquisition.periodRange.to}T00:00:00.000Z` : input.now.toISOString(),
            outlets: ["resort"],
            weight: 1.8,
            modules: ["operasional", "marketing-sosmed"],
            href: "/marketing?bagian=iklan&lihat=google",
          });
          link(acquisitionId, id, "kampanye iklan", { weight: 60, modules: ["operasional", "marketing-sosmed"] });
        }
      }

      // (7) Pembelian VHP & Stok Gudang Google Sheets (tanpa nominal rupiah)
      if (key === "resort" && sig.purchase) {
        const purch = sig.purchase;
        const pDetails: string[] = [`Data pembelian VHP s.d. ${purch.dataThrough} (porsi % tanpa nominal rupiah)`];
        if (purch.momChangePct !== null) {
          pDetails.push(`Perubahan total pembelian MoM (tanggal setara): ${purch.momChangePct >= 0 ? "+" : ""}${fmtPct(purch.momChangePct)}`);
        }
        for (const div of purch.divisions) {
          const extra = [
            div.momChangePct !== null ? `MoM ${div.momChangePct >= 0 ? "+" : ""}${fmtPct(div.momChangePct)}` : null,
            div.budgetUsedPct !== null
              ? `realisasi budget ${fmtPct(div.budgetUsedPct)}${div.overBudget ? " (melebihi budget)" : ""}`
              : null,
          ]
            .filter(Boolean)
            .join(", ");
          pDetails.push(`${div.division}: ${fmtPct(div.sharePct)} total pembelian${extra ? ` (${extra})` : ""}`);
        }
        if (purch.topSuppliers.length > 0) {
          pDetails.push(
            `Pemasok terbesar (porsi pembelian): ${purch.topSuppliers
              .slice(0, 3)
              .map((s) => `${s.name} ${fmtPct(s.sharePct)}`)
              .join(", ")}`,
          );
        }

        const hasOverBudget = purch.divisions.some((d) => d.overBudget === true);
        const purchEdgeWeight = clampScore(62 + (hasOverBudget ? 22 : 0) + (purch.momChangePct !== null ? Math.min(16, Math.abs(purch.momChangePct) * 0.3) : 8));
        const purchId = add({
          id: "operasional:pembelian:resort",
          kind: "operasional",
          label: `Pembelian VHP (${monthLabel(purch.month)})`,
          detail: pDetails,
          sources: [{ label: `Laporan Pembelian VHP s.d. ${purch.dataThrough}`, url: null }],
          observedAt: `${purch.dataThrough}T00:00:00.000Z`,
          outlets: ["resort"],
          weight: Number((3.5 + (purchEdgeWeight / 100) * 2.5).toFixed(2)),
          modules: ["operasional", "direksi", "dashboard"],
          href: "/",
        });
        link("outlet:resort", purchId, "realisasi pembelian VHP", {
          weight: purchEdgeWeight,
          factors: [
            {
              key: "realisasi_budget",
              label: "Kepatuhan budget divisi",
              score: hasOverBudget ? 88 : 62,
              weight: 0.6,
            },
            {
              key: "konsentrasi_divisi",
              label: "Sebaran divisi pembelian",
              score: clampScore(50 + (purch.divisions[0]?.sharePct ?? 0) * 0.5),
              weight: 0.4,
            },
          ],
          modules: ["operasional", "direksi", "dashboard"],
        });
        link(purchId, vhpPlatform, "diolah dari", { weight: 84, modules: ["operasional", "dashboard"] });

        for (const div of purch.divisions) {
          const divDetails: string[] = [`Porsi ${fmtPct(div.sharePct)} dari total pembelian periode ${monthLabel(purch.month)}`];
          if (div.momChangePct !== null) {
            divDetails.push(`Perubahan MoM: ${div.momChangePct >= 0 ? "+" : ""}${fmtPct(div.momChangePct)}`);
          }
          if (div.budgetUsedPct !== null) {
            divDetails.push(`Realisasi budget bulanan: ${fmtPct(div.budgetUsedPct)}${div.overBudget ? " (melebihi batas)" : ""}`);
          }
          if (div.topSubGroups.length > 0) {
            divDetails.push(`Sub-kelompok utama: ${div.topSubGroups.map((s) => `${s.name} ${fmtPct(s.sharePct)}`).join(", ")}`);
          }
          const divId = add({
            id: `operasional:pembelian-divisi:${slug(div.division)}`,
            kind: "operasional",
            label: `Belanja Divisi: ${div.division} (${fmtPct(div.sharePct)})`,
            detail: divDetails,
            sources: [{ label: `Laporan Pembelian VHP s.d. ${purch.dataThrough}`, url: null }],
            observedAt: `${purch.dataThrough}T00:00:00.000Z`,
            outlets: ["resort"],
            weight: Number((2 + div.sharePct / 25).toFixed(2)),
            modules: ["operasional", "direksi", "dashboard"],
            href: "/",
          });
          link(purchId, divId, "porsi pembelian divisi", {
            weight: clampScore(45 + div.sharePct * 0.6 + (div.overBudget ? 15 : 0)),
            modules: ["operasional", "direksi"],
          });
        }
      }

      if (key === "resort" && sig.inventory && sig.inventory.stores.length > 0) {
        const inv = sig.inventory;
        const sheetsPlatform = platform("Google Sheets Gudang", ["operasional", "dashboard"]);
        const invSource = [{ label: `Google Sheets Gudang${inv.dataThrough ? ` s.d. ${inv.dataThrough}` : ""}`, url: null }];
        const invObserved = inv.dataThrough ? `${inv.dataThrough}T00:00:00.000Z` : vhpObserved;

        const gDetails: string[] = [
          `Unit gudang tersambung: ${inv.connectedCount} dari ${inv.stores.length}${inv.dataThrough ? ` (pergerakan s.d. ${inv.dataThrough})` : ""}`,
        ];
        if (inv.notConnectedNames.length > 0) {
          gDetails.push(`Belum tersambung: ${inv.notConnectedNames.join(", ")}`);
        }
        for (const st of inv.stores.filter((s) => s.connected)) {
          const stats = [
            `${st.itemCount} barang`,
            st.stockSharePct !== null ? `porsi stok ${fmtPct(st.stockSharePct)}` : null,
            st.usageSharePct !== null ? `porsi pemakaian ${fmtPct(st.usageSharePct)}` : null,
            st.usageToStockPct !== null ? `rasio pakai/stok ${fmtPct(st.usageToStockPct)}` : null,
            st.transferredToHkSharePct !== null ? `kiriman ke HK ${fmtPct(st.transferredToHkSharePct)} dihitung di HK` : null,
            st.unlocatedOutCount > 0 ? `${st.unlocatedOutCount} pengeluaran tanpa tujuan` : null,
          ]
            .filter(Boolean)
            .join(", ");
          gDetails.push(`${st.name}: ${stats}`);
        }
        if (inv.topLocationsOverall.length > 0) {
          gDetails.push(
            `Tujuan pemakaian terbanyak: ${inv.topLocationsOverall
              .slice(0, 4)
              .map((l) => `${l.location} ${fmtPct(l.sharePct)}`)
              .join(", ")}`,
          );
        }

        const totalUnlocated = inv.stores.reduce((s, st) => s + st.unlocatedOutCount, 0);
        const invEdgeWeight = clampScore(60 + inv.connectedCount * 6 + Math.min(18, totalUnlocated * 0.5));
        const invId = add({
          id: "operasional:gudang:resort",
          kind: "operasional",
          label: `Stok & Gudang (${inv.connectedCount}/${inv.stores.length} tersambung)`,
          detail: gDetails,
          sources: invSource,
          observedAt: invObserved,
          outlets: ["resort"],
          weight: Number((3.5 + (invEdgeWeight / 100) * 2.5).toFixed(2)),
          modules: ["operasional", "direksi", "dashboard"],
          href: "/data-sheets",
        });
        link("outlet:resort", invId, "stok & pemakaian gudang", {
          weight: invEdgeWeight,
          factors: [
            {
              key: "cakupan_gudang",
              label: "Kelengkapan unit gudang tersambung",
              score: clampScore((inv.connectedCount / Math.max(1, inv.stores.length)) * 100),
              weight: 0.65,
            },
            {
              key: "kelengkapan_tujuan",
              label: "Ketertiban catatan tujuan keluar",
              score: clampScore(Math.max(20, 100 - totalUnlocated * 2)),
              weight: 0.35,
            },
          ],
          modules: ["operasional", "direksi", "dashboard"],
        });
        link(invId, sheetsPlatform, "diolah dari", { weight: 86, modules: ["operasional", "dashboard"] });

        if (nodes.has("operasional:pembelian:resort")) {
          link("operasional:pembelian:resort", invId, "pengadaan vs pemakaian gudang", {
            weight: 80,
            modules: ["operasional", "direksi", "dashboard"],
          });
        }

        for (const st of inv.stores.filter((s) => s.connected)) {
          const stDetails = [
            `${st.itemCount} barang aktif di tab bulan berjalan`,
            st.usageToStockPct !== null ? `Rasio pemakaian vs stok akhir: ${fmtPct(st.usageToStockPct)}` : null,
            st.usageMomChangePct !== null ? `Perubahan pemakaian MoM: ${st.usageMomChangePct >= 0 ? "+" : ""}${fmtPct(st.usageMomChangePct)}` : null,
            st.transferredToHkSharePct !== null ? `Kiriman ke HK: ${fmtPct(st.transferredToHkSharePct)} dari barang keluar (dihitung di HK)` : null,
            st.unlocatedOutCount > 0 ? `Catatan: ${st.unlocatedOutCount} baris keluar belum mengisi tujuan` : null,
            st.topUsageLocations.length > 0
              ? `Tujuan utama: ${st.topUsageLocations.slice(0, 3).map((l) => `${l.location} ${fmtPct(l.sharePct)}`).join(", ")}`
              : null,
          ].filter((d): d is string => Boolean(d));
          const stId = add({
            id: `operasional:gudang-unit:${st.key}`,
            kind: "operasional",
            label: st.name,
            detail: stDetails,
            sources: invSource,
            observedAt: st.dataThrough ? `${st.dataThrough}T00:00:00.000Z` : invObserved,
            outlets: ["resort"],
            weight: Number((2 + ((st.usageSharePct ?? st.stockSharePct ?? 15) / 25)).toFixed(2)),
            modules: ["operasional", "dashboard"],
            href: "/data-sheets",
          });
          link(invId, stId, "unit gudang", {
            weight: clampScore(55 + (st.usageSharePct ?? 15) * 0.5),
            modules: ["operasional", "dashboard"],
          });
        }
      }

      if (sig.inventory && sig.inventory.outletLocationUsage.length > 0 && key !== "resort") {
        const inv = sig.inventory;
        const gNodeId = "operasional:gudang:resort";
        const outInvId = add({
          id: `operasional:gudang-outlet:${key}`,
          kind: "operasional",
          label: `Pemakaian Gudang ${own.label}`,
          detail: inv.outletLocationUsage.map(
            (u) => `${u.storeName}: ${fmtPct(u.sharePct)} porsi pemakaian gudang (${u.itemCount} jenis barang)`,
          ),
          sources: [{ label: `Google Sheets Gudang${inv.dataThrough ? ` s.d. ${inv.dataThrough}` : ""}`, url: null }],
          observedAt: inv.dataThrough ? `${inv.dataThrough}T00:00:00.000Z` : vhpObserved,
          outlets: [key],
          weight: 2.2,
          modules: ["operasional", "dashboard"],
          href: "/data-sheets",
        });
        const topUseShare = inv.outletLocationUsage[0]?.sharePct ?? 10;
        link(outletId, outInvId, "pemakaian bahan gudang", {
          weight: clampScore(50 + topUseShare * 0.5),
          modules: ["operasional", "dashboard"],
        });
        if (nodes.has(gNodeId)) {
          link(gNodeId, outInvId, `alokasi ke ${own.label}`, {
            weight: clampScore(50 + topUseShare * 0.5),
            modules: ["operasional", "dashboard"],
          });
        }
      }
    }
  }

  // 10. Simpul Fasilitas & Kamar
  if (input.facts?.length) {
    const factsByComp = new Map<string, FactInput[]>();
    for (const f of input.facts) {
      factsByComp.set(f.competitorId, [...(factsByComp.get(f.competitorId) ?? []), f]);
    }
    for (const [compId, compFacts] of factsByComp) {
      const holder = holderByCompetitorId.get(compId);
      if (!holder || !nodes.has(holder)) continue;
      const validFacts = compFacts.filter(
        (f) =>
          !f.key.startsWith("tiktok_studio_export:") &&
          !f.key.startsWith("vhp_resort_demographics_month:") &&
          f.sourceUrl &&
          URL.canParse(f.sourceUrl),
      );
      if (!validFacts.length) continue;
      const detailLines: string[] = [];
      const contributingFacts: FactInput[] = [];
      for (const f of validFacts) {
        let val = typeof f.value === "object" && f.value !== null && "text" in f.value ? String((f.value as { text: unknown }).text) : "";
        if (!val || DISPROVEN_FACILITY.test(val)) continue;
        val = sanitizeVisibleText(val);
        if (val) {
          detailLines.push(val.slice(0, 160));
          contributingFacts.push(f);
        }
        if (detailLines.length >= 8) break;
      }
      if (!detailLines.length) continue;
      const maxObserved = new Date(Math.max(...contributingFacts.map((f) => f.observedAt.getTime()))).toISOString();
      const sourcesMap = new Map<string, GraphSource>();
      for (const f of contributingFacts) {
        if (!sourcesMap.has(f.sourceUrl)) {
          sourcesMap.set(f.sourceUrl, { label: "Situs resmi", url: f.sourceUrl });
        }
      }
      const holderOutlets = nodes.get(holder)?.outlets ?? [];
      const fid = add({
        id: `fasilitas:${holder}`,
        kind: "fasilitas",
        label: `Fasilitas & Kamar ${placeName.get(holder) ?? nodes.get(holder)?.label}`,
        detail: detailLines,
        sources: [...sourcesMap.values()].slice(0, 3),
        observedAt: maxObserved,
        outlets: holderOutlets,
        weight: 3.5,
        modules: ["market-intelligence", "galeri-kompetitor", "direksi"],
        href: holderOutlets[0] ? `/marketing?bagian=insight-pasar&lihat=kompetitor&outlet=${holderOutlets[0]}` : "/marketing?bagian=insight-pasar&lihat=kompetitor",
      });
      const facWeight = clampScore(50 + Math.min(45, detailLines.length * 7));
      link(holder, fid, "fasilitas & kamar", {
        weight: facWeight,
        factors: [{ key: "jumlah_fakta", label: "Fakta fasilitas terverifikasi", score: facWeight, weight: 1 }],
        modules: ["market-intelligence", "galeri-kompetitor", "direksi"],
      });
      link(fid, platform("Situs resmi", ["market-intelligence", "galeri-kompetitor"]), "tercatat di", {
        weight: 78,
        modules: ["market-intelligence", "galeri-kompetitor"],
      });
    }
  }

  // 11. Simpul Gaya Visual & Galeri (/galeri-kompetitor)
  if (input.visualInsights) {
    for (const c of input.competitors) {
      const holder = holderByCompetitorId.get(c.id);
      if (!holder || !nodes.has(holder)) continue;
      const insight = (c.placeId ? input.visualInsights[c.placeId] : undefined) ?? input.visualInsights[slug(c.name)];
      if (!insight) continue;
      const galleryUrl = c.mapsUrl ?? "https://maps.google.com";
      const shownPhotos = (c.placeId ? input.galleryPhotoCounts?.[c.placeId] : undefined) ?? insight.photoCount;
      const vid = add({
        id: `visual:${holder}`,
        kind: "visual",
        label: `Gaya Visual & Suasana ${placeName.get(holder) ?? nodes.get(holder)?.label}`,
        detail: [
          `Gaya: ${insight.designStyle}`,
          `Suasana: ${insight.ambience}`,
          `${shownPhotos} foto galeri terverifikasi`,
          ...(insight.keyVisualElements ?? []).slice(0, 3),
        ],
        sources: [{ label: `Galeri foto Google Maps (${shownPhotos} foto)`, url: galleryUrl }],
        observedAt: input.visualObservedAt ?? input.now.toISOString(),
        outlets: nodes.get(holder)?.outlets ?? [],
        weight: 3.2,
        modules: ["galeri-kompetitor", "market-intelligence"],
        href: "/marketing?bagian=insight-pasar&lihat=kompetitor",
      });
      const visWeight = clampScore(45 + Math.min(50, shownPhotos * 5));
      link(holder, vid, "gaya visual & suasana", {
        weight: visWeight,
        factors: [{ key: "foto_galeri", label: "Jumlah foto terverifikasi", score: visWeight, weight: 1 }],
        modules: ["galeri-kompetitor", "market-intelligence"],
      });
      link(vid, platform("Google Maps", ["galeri-kompetitor", "market-intelligence"]), "dibaca dari", {
        weight: 72,
        modules: ["galeri-kompetitor"],
      });
    }
  }

  // 12. Simpul Harga Menu & F&B (/direksi & /market-intelligence)
  if (input.officialMenus) {
    for (const [key, menu] of Object.entries(input.officialMenus)) {
      const outletId = `outlet:${key}`;
      if (!nodes.has(outletId) || !menu?.items?.length) continue;
      const prices = menu.items.map((i) => i.price).filter((p) => p > 0);
      const minP = prices.length ? Math.min(...prices) : 0;
      const maxP = prices.length ? Math.max(...prices) : 0;
      const mid = add({
        id: `menu:${outletId}`,
        kind: "menu",
        label: `Menu Resmi ${nodes.get(outletId)?.label ?? key}`,
        detail: [
          `${menu.items.length} item menu resmi tercatat`,
          `Rentang harga: Rp ${minP.toLocaleString("id-ID")} – Rp ${maxP.toLocaleString("id-ID")}`,
          ...menu.items.slice(0, 3).map((i) => `${i.name}: Rp ${i.price.toLocaleString("id-ID")}${i.unit ? ` (${i.unit})` : ""}`),
        ],
        sources: [{ label: "Situs resmi Sanghyang", url: "https://sanghyang.com/" }],
        observedAt: input.officialMenuObservedAt ?? input.now.toISOString(),
        outlets: [key],
        weight: 3.5,
        modules: ["direksi", "market-intelligence", "dashboard"],
        href: `/marketing?bagian=insight-pasar&lihat=harga&outlet=${key}`,
      });
      link(outletId, mid, "menu resmi", { weight: 90, modules: ["direksi", "market-intelligence"] });
      link(mid, platform("Situs resmi Sanghyang", ["direksi", "market-intelligence"]), "dipublikasikan di", {
        weight: 85,
        modules: ["direksi", "market-intelligence"],
      });
    }
  }
  if (input.competitorMenus) {
    for (const [compName, p] of Object.entries(input.competitorMenus)) {
      const c = input.competitors.find((comp) => comp.name === compName || slug(comp.name) === slug(compName));
      if (!c) continue;
      const holder = holderByCompetitorId.get(c.id);
      if (!holder || !nodes.has(holder) || (!p.items?.length && !p.perPerson)) continue;
      const mid = `menu:${holder}`;
      if (nodes.has(mid)) continue;
      const details: string[] = [];
      if (p.items?.length) details.push(`${p.items.length} item menu tercatat`);
      if (p.perPerson) details.push(`Perkiraan per orang: Rp ${p.perPerson.min.toLocaleString("id-ID")} – Rp ${p.perPerson.max.toLocaleString("id-ID")}`);
      for (const item of (p.items ?? []).slice(0, 3)) {
        details.push(`${item.name}: Rp ${item.price.toLocaleString("id-ID")}${item.unit ? ` (${item.unit})` : ""}`);
      }
      const rawSources = p.sources?.length ? p.sources : [{ label: "Google Maps", url: c.mapsUrl ?? "https://maps.google.com" }];
      const sources: GraphSource[] = rawSources.map((s) => ({
        label: sanitizeVisibleText(s.label) || "Google Maps",
        url: s.url,
      }));
      const holderOutlets = nodes.get(holder)?.outlets ?? [];
      add({
        id: mid,
        kind: "menu",
        label: `Harga Menu & F&B ${placeName.get(holder) ?? nodes.get(holder)?.label}`,
        detail: details,
        sources,
        observedAt: p.perPerson?.capturedAt ? `${p.perPerson.capturedAt}T00:00:00.000Z` : null,
        outlets: holderOutlets,
        weight: 2.8,
        modules: ["direksi", "market-intelligence"],
        href: holderOutlets[0] ? `/marketing?bagian=insight-pasar&lihat=harga&outlet=${holderOutlets[0]}` : "/marketing?bagian=insight-pasar&lihat=harga",
      });
      const menuWeight = clampScore(45 + Math.min(50, (p.items?.length ?? 0) * 3) + (p.perPerson ? 10 : 0));
      link(holder, mid, "daftar harga menu", {
        weight: menuWeight,
        factors: [{ key: "item_menu", label: "Kelengkapan item harga", score: menuWeight, weight: 1 }],
        modules: ["direksi", "market-intelligence"],
      });
      link(mid, platform("Google Maps", ["direksi", "market-intelligence"]), "dibaca dari", {
        weight: 70,
        modules: ["direksi", "market-intelligence"],
      });
    }
  }

  // 13. Simpul Performa Media Sosial (Instagram & TikTok -> /marketing-sosmed)
  if (input.socialAccounts?.length) {
    for (const own of input.ownOutlets) {
      const outletId = `outlet:${own.outletKey}`;
      if (!nodes.has(outletId)) continue;
      const accounts = input.socialAccounts.filter(
        (a) => a.outlets.includes(own.outletKey) && (a.platform === "instagram" || a.platform === "tiktok" || a.platform === "facebook"),
      );
      if (!accounts.length) continue;
      const accountPairs = accounts.map((a) => ({
        platform: a.platform,
        handle: a.label.replace(/^@/, "").toLowerCase(),
      }));
      const posts = (input.socialPosts ?? []).filter((p) => {
        const postPlatform =
          p.platform ??
          (p.url.includes("tiktok.com") ? "tiktok" : p.url.includes("facebook.com") ? "facebook" : "instagram");
        const postAcc = p.account.replace(/^@/, "").toLowerCase();
        return accountPairs.some((ap) => ap.platform === postPlatform && postAcc === ap.handle);
      });
      let totalLikes = 0;
      for (const p of posts) if (p.likes) totalLikes += p.likes;
      const latestPostDay = posts.reduce<string | null>((best, p) => (!best || p.postedAt > best ? p.postedAt : best), null);
      let totalFollowers = 0;
      if (input.socialFollowers) {
        // Kunci platform:akun, karena Instagram dan TikTok @dragonbeachclub adalah dua akun dengan pengikut berbeda.
        for (const a of accounts) {
          const f = input.socialFollowers[`${a.platform}:${a.label.replace(/^@/, "")}`]?.followers;
          if (f) totalFollowers += f;
        }
      }
      const hasIg = accounts.some((a) => a.platform === "instagram");
      const hasTt = accounts.some((a) => a.platform === "tiktok");
      const extra = input.ownSocialExtras?.[own.outletKey];
      const details: string[] = [
        `Akun resmi: ${accounts.map((a) => `${a.label} (${a.platform === "tiktok" ? "TikTok" : a.platform === "facebook" ? "Facebook" : "Instagram"})`).join(", ")}`,
        totalFollowers > 0 ? `${totalFollowers.toLocaleString("id-ID")} total pengikut` : "Pengikut belum terbaca",
        posts.length > 0 ? `${posts.length} postingan resmi tercatat` : "Belum ada postingan baru",
      ];
      if (totalLikes > 0) details.push(`${totalLikes.toLocaleString("id-ID")} total suka`);
      if (extra) {
        if (extra.avgViews !== null) details.push(`Rata-rata tayangan per konten: ${Math.round(extra.avgViews).toLocaleString("id-ID")}`);
        if (extra.avgLikes !== null) details.push(`Rata-rata suka per konten: ${extra.avgLikes.toLocaleString("id-ID", { maximumFractionDigits: 1 })}`);
        if (extra.erFollowersPct !== null) details.push(`Engagement rate vs pengikut: ${extra.erFollowersPct.toLocaleString("id-ID", { maximumFractionDigits: 2 })}%`);
        const totalComments = extra.commentPositive + extra.commentNeutral + extra.commentNegative;
        if (totalComments > 0) {
          details.push(
            `Komentar audiens (${totalComments}): ${extra.commentPositive} positif, ${extra.commentNeutral} netral, ${extra.commentNegative} negatif${extra.topThemes.length ? ` (topik: ${extra.topThemes.slice(0, 3).join(", ")})` : ""}`,
          );
        }
      }
      const sources: GraphSource[] = accounts.map((a) => ({
        label: a.platform === "tiktok" ? "TikTok resmi" : a.platform === "facebook" ? "Facebook resmi" : "Instagram resmi",
        url: a.url,
      }));
      const sid = add({
        id: `sosmed:${outletId}`,
        kind: "sosmed",
        label: `Media Sosial ${own.label}`,
        detail: details,
        sources,
        observedAt: latestPostDay ? `${latestPostDay}T00:00:00.000Z` : null,
        outlets: [own.outletKey],
        weight: 3.4,
        modules: ["marketing-sosmed", "dashboard", "market-intelligence"],
        href: `/marketing?bagian=media-sosial&lihat=${own.outletKey}`,
      });
      const channelScore = hasIg && hasTt ? 92 : 68;
      const activityScore = clampScore(Math.min(100, posts.length * 10 + (totalFollowers > 0 ? 35 : 0)));
      const sosmedWeight = clampScore(channelScore * 0.45 + activityScore * 0.55);
      link(outletId, sid, "performa media sosial", {
        weight: sosmedWeight,
        factors: [
          { key: "kanal_sosmed", label: "Cakupan kanal IG & TikTok", score: channelScore, weight: 0.45 },
          { key: "aktivitas_konten", label: "Aktivitas & pengikut", score: activityScore, weight: 0.55 },
        ],
        modules: ["marketing-sosmed", "dashboard", "market-intelligence"],
      });
      if (hasIg) {
        link(sid, platform("Instagram", ["marketing-sosmed", "market-intelligence"]), "dipantau di", {
          weight: 80,
          modules: ["marketing-sosmed"],
        });
      }
      if (hasTt) {
        link(sid, platform("TikTok", ["marketing-sosmed", "market-intelligence"]), "dipantau di", {
          weight: 78,
          modules: ["marketing-sosmed"],
        });
      }
    }
  }

  // 13b. Simpul Media Sosial Kompetitor (Perbandingan Instagram & TikTok + Sentimen Komentar)
  if (input.competitorSocial?.length) {
    const socialByComp = new Map<string, CompetitorSocialInput[]>();
    for (const s of input.competitorSocial) {
      socialByComp.set(s.competitorId, [...(socialByComp.get(s.competitorId) ?? []), s]);
    }
    for (const [compId, items] of socialByComp) {
      const holder = holderByCompetitorId.get(compId);
      if (!holder || !nodes.has(holder)) continue;
      const details: string[] = [];
      let totalWeightScore = 0;
      let latestPost: string | null = null;
      const sources: GraphSource[] = [];
      for (const item of items) {
        const platLabel = item.platform === "tiktok" ? "TikTok" : "Instagram";
        const parts = [
          item.handle ? `@${item.handle}` : "Akun terpantau",
          item.followers !== null ? `${item.followers.toLocaleString("id-ID")} pengikut` : null,
          `${item.postsInPeriod} konten periode ini (${item.postsTotal} arsip)`,
          item.avgLikes !== null ? `rata-rata ${item.avgLikes.toLocaleString("id-ID", { maximumFractionDigits: 1 })} suka` : null,
          item.avgViews !== null ? `${Math.round(item.avgViews).toLocaleString("id-ID")} tayangan` : null,
          item.erFollowersPct !== null ? `ER ${item.erFollowersPct.toLocaleString("id-ID", { maximumFractionDigits: 2 })}%` : null,
        ].filter(Boolean);
        details.push(`${platLabel}: ${parts.join(", ")}`);
        if (item.latestPostDate && (!latestPost || item.latestPostDate > latestPost)) latestPost = item.latestPostDate;
        totalWeightScore = Math.max(
          totalWeightScore,
          clampScore(40 + Math.min(40, item.postsInPeriod * 5 + item.postsTotal * 0.5) + (item.followers ? 20 : 0)),
        );
        if (item.handle) {
          sources.push({
            label: `${platLabel} kompetitor`,
            url: item.platform === "tiktok" ? `https://www.tiktok.com/@${item.handle}` : `https://www.instagram.com/${item.handle}/`,
          });
        }
      }
      const commentSample = items.find((i) => i.commentPositive + i.commentNeutral + i.commentNegative > 0);
      if (commentSample) {
        const tot = commentSample.commentPositive + commentSample.commentNeutral + commentSample.commentNegative;
        details.push(
          `Komentar sosmed (${tot}): ${commentSample.commentPositive} positif, ${commentSample.commentNeutral} netral, ${commentSample.commentNegative} negatif${commentSample.topCommentThemes.length ? ` (tema: ${commentSample.topCommentThemes.slice(0, 3).join(", ")})` : ""}`,
        );
      }
      if (!details.length) continue;
      const holderOutlets = nodes.get(holder)?.outlets ?? [];
      const csid = add({
        id: `sosmed:${holder}`,
        kind: "sosmed",
        label: `Sosmed ${placeName.get(holder) ?? nodes.get(holder)?.label}`,
        detail: details,
        sources: sources.length ? sources : [{ label: "Media sosial kompetitor", url: null }],
        observedAt: latestPost ? `${latestPost}T00:00:00.000Z` : null,
        outlets: holderOutlets,
        weight: 2.9,
        modules: ["marketing-sosmed", "market-intelligence"],
        href: holderOutlets[0] ? `/marketing?bagian=media-sosial&lihat=${holderOutlets[0]}` : "/marketing?bagian=media-sosial",
      });
      link(holder, csid, "performa media sosial", {
        weight: totalWeightScore || 60,
        modules: ["marketing-sosmed", "market-intelligence"],
      });
      for (const item of items) {
        link(csid, platform(item.platform === "tiktok" ? "TikTok" : "Instagram", ["marketing-sosmed", "market-intelligence"]), "dipantau di", {
          weight: 74,
          modules: ["marketing-sosmed"],
        });
      }
    }
  }

  // 14. Simpul Pengaruh Promo & Event Media Sosial / Situs Resmi terhadap Penjualan Kasir VHP (100% bebas rupiah)
  const PROMO_IMPACT_MODULES: AppModuleKey[] = [
    "marketing-sosmed",
    "market-intelligence",
    "omset-strategi",
    "operasional",
  ];
  const ownLabelByKey = new Map(input.ownOutlets.map((o) => [o.outletKey, o.label]));
  const fmtImpactPct = (v: number) => `${v.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
  const fmtImpactQty = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: v > 0 && v < 1 ? 2 : 1 });
  const lifecycleLabel = (lc: OutletPromoImpactSignal["lifecycle"]) =>
    lc === "aktif" ? "Aktif" : lc === "akan-datang" ? "Akan datang" : "Berakhir";
  const effectStateText = (state: OutletPromoImpactSignal["effectState"]) => {
    switch (state) {
      case "dinilai":
        return "terukur";
      case "sementara":
        return "sementara";
      case "baru-terjual":
        return "baru terjual";
      case "belum-terjual":
        return "0 terjual";
      case "menunggu":
        return "menunggu data VHP";
      case "tanpa-pembanding":
        return "tanpa pembanding";
      case "menu-tidak-cocok":
        return "menu belum cocok";
    }
  };
  const clipImpactTitle = (text: string) => (text.length > 68 ? `${text.slice(0, 67).trimEnd()}…` : text);

  const cleanedPromoSignals: OutletPromoImpactSignal[] = [];
  if (input.outletPromoSignals?.length) {
    const ownPromoNodesByOutlet = new Map<string, GraphNode[]>();
    for (const n of nodes.values()) {
      if (n.kind === "promo-sanghyang" || n.kind === "event-sanghyang") {
        for (const oKey of n.outlets) {
          ownPromoNodesByOutlet.set(oKey, [...(ownPromoNodesByOutlet.get(oKey) ?? []), n]);
        }
      }
    }

    for (const rawSig of input.outletPromoSignals) {
      if (rawSig.source === OWN_TEAM_SOURCE) continue;
      const outletId = `outlet:${rawSig.outletKey}`;
      if (!nodes.has(outletId)) continue;

      const s = sanitizeOutletPromoSignal(rawSig);
      cleanedPromoSignals.push(s);

      const ownLabel = ownLabelByKey.get(s.outletKey) ?? s.outletLabel;
      const kindWord = s.entryKind === "event" ? "Event" : "Promo";
      const badge =
        s.changePct !== null
          ? `${s.changePct > 0 ? "+" : ""}${fmtImpactPct(s.changePct)}`
          : effectStateText(s.effectState);

      const baseSlug = slug(s.id || `${s.periodFrom}-${s.title}`).slice(0, 60) || "item";
      let nodeId = `dampak-promo:${s.outletKey}:${baseSlug}`;
      for (let suffix = 2; nodes.has(nodeId); suffix++) {
        nodeId = `dampak-promo:${s.outletKey}:${baseSlug}-${suffix}`;
      }

      const directionText =
        s.changePct !== null && s.direction
          ? s.direction === "sama"
            ? `Sama (${fmtImpactPct(0)}) pada kasir VHP ${s.revenueOutlet}`
            : `${s.direction === "naik" ? "Naik" : "Turun"} ${fmtImpactPct(Math.abs(s.changePct))} (${s.changePct >= 0 ? "+" : ""}${fmtImpactPct(s.changePct)}) pada kasir VHP ${s.revenueOutlet}`
          : `Status ${effectStateText(s.effectState)} pada kasir VHP ${s.revenueOutlet}`;

      const unit = s.unitLabel ?? "porsi";
      const details: string[] = [
        `Jenis: ${s.entryKind === "event" ? "Event media sosial" : s.origin === "situs" ? "Promo situs resmi" : "Promo media sosial"} (${lifecycleLabel(s.lifecycle)})`,
        `Periode ${s.entryKind}: ${s.periodFrom} s.d. ${s.periodTo}${s.periodText ? ` (${s.periodText})` : ""}`,
        `Periode pembanding: ${s.comparisonLabel || `${s.comparisonFrom} s.d. ${s.comparisonTo}`}`,
        `Pengaruh ke penjualan VHP: ${directionText}`,
      ];
      if (s.entryKind === "promo" && s.activeDailyAvgQty !== null) {
        const beforeText =
          s.beforeDailyAvgQty !== null ? ` dibanding ${fmtImpactQty(s.beforeDailyAvgQty)} ${unit}/hari pada pembanding` : "";
        details.push(`Laju harian menu promo: ${fmtImpactQty(s.activeDailyAvgQty)} ${unit}/hari${beforeText}`);
      }
      if (s.matchedSharePct !== null) {
        details.push(`Porsi omset terkait promo terhadap outlet: ${fmtImpactPct(s.matchedSharePct)}`);
      }
      if (s.matchedMenus.length > 0) {
        const sample = s.matchedMenus.slice(0, 6).join(", ");
        details.push(`Menu kasir VHP cocok: ${sample}${s.matchedMenus.length > 6 ? ` (+${s.matchedMenus.length - 6} lainnya)` : ""}`);
      }
      if (s.verdictSummary) {
        details.push(`Ringkasan audit: ${s.verdictSummary}`);
      }
      if (s.dataUntil) {
        details.push(`Data kasir VHP s.d. ${s.dataUntil} (tanpa nominal rupiah)`);
      }

      const magnitudeScore =
        s.changePct !== null
          ? clampScore(55 + Math.min(45, Math.abs(s.changePct) * 0.6))
          : s.effectState === "baru-terjual"
            ? 74
            : s.effectState === "belum-terjual"
              ? 64
              : 48;
      const shareScore = s.matchedSharePct !== null ? clampScore(40 + Math.min(60, s.matchedSharePct * 1.5)) : 50;
      const edgeWeight = clampScore(magnitudeScore * 0.7 + shareScore * 0.3);
      const nodeWeight = Number((2.6 + (edgeWeight / 100) * 2.4).toFixed(2));

      add({
        id: nodeId,
        kind: "dampak-promo",
        label: `Dampak ${kindWord} ${ownLabel}: ${clipImpactTitle(s.title)} (${badge})`,
        detail: details,
        sources: [
          { label: s.source, url: s.url },
          { label: s.dataUntil ? `Audit Promo kasir VHP s.d. ${s.dataUntil}` : "Audit Promo kasir VHP", url: null },
        ],
        observedAt: s.dataUntil ? `${s.dataUntil}T00:00:00.000Z` : `${s.periodFrom}T00:00:00.000Z`,
        outlets: [s.outletKey],
        weight: nodeWeight,
        modules: PROMO_IMPACT_MODULES,
        href: `/marketing?bagian=media-sosial&lihat=${s.outletKey}`,
      });

      const relLabel =
        s.changePct !== null && s.direction
          ? `dampak ${s.entryKind} ${s.direction} (${s.changePct >= 0 ? "+" : ""}${fmtImpactPct(s.changePct)})`
          : `dampak ${s.entryKind} (${effectStateText(s.effectState)})`;

      link(outletId, nodeId, relLabel, {
        weight: edgeWeight,
        factors: [
          { key: "perubahan_penjualan", label: "Perubahan penjualan VHP (%)", score: magnitudeScore, weight: 0.7 },
          { key: "porsi_promo", label: "Porsi omset terkait promo (%)", score: shareScore, weight: 0.3 },
        ],
        modules: PROMO_IMPACT_MODULES,
      });

      const ownPromoNodes = ownPromoNodesByOutlet.get(s.outletKey) ?? [];
      const cleanTitleFold = fold(s.title);
      const matchedPromoNode = ownPromoNodes.find((n) => {
        if (s.url && n.sources.some((src) => src.url === s.url)) return true;
        const nFold = fold(n.label);
        const probe = cleanTitleFold.slice(0, 28);
        return probe.length >= 8 && (nFold.includes(probe) || cleanTitleFold.includes(nFold.slice(0, 28)));
      });
      if (matchedPromoNode) {
        link(matchedPromoNode.id, nodeId, "pengaruh ke penjualan VHP", {
          weight: edgeWeight,
          modules: PROMO_IMPACT_MODULES,
        });
      }

      const sosmedNodeId = `sosmed:${outletId}`;
      if (s.origin === "postingan" && nodes.has(sosmedNodeId)) {
        link(sosmedNodeId, nodeId, "konversi konten sosmed ke VHP", {
          weight: clampScore(edgeWeight * 0.9),
          modules: ["marketing-sosmed", "operasional"],
        });
      }

      const kinerjaNodeId = `operasional:kinerja:${s.outletKey}`;
      if (nodes.has(kinerjaNodeId)) {
        link(nodeId, kinerjaNodeId, "terukur pada kinerja VHP", {
          weight: 80,
          modules: ["operasional", "omset-strategi", "marketing-sosmed"],
        });
      } else {
        link(nodeId, platform("Operasional VHP", ["operasional", "omset-strategi", "dashboard"]), "diukur dari kasir VHP", {
          weight: 80,
          modules: ["operasional", "marketing-sosmed"],
        });
      }

      const viaInstagram = /instagram/i.test(s.source);
      const viaTikTok = /tiktok/i.test(s.source);
      const viaFacebook = /facebook/i.test(s.source);
      const campaignPlatformLabel = viaInstagram
        ? "Instagram"
        : viaTikTok
          ? "TikTok"
          : viaFacebook
            ? "Facebook"
            : "Situs resmi Sanghyang";
      link(nodeId, platform(campaignPlatformLabel, ["marketing-sosmed", "market-intelligence"]), "sumber kampanye", {
        weight: 70,
        modules: ["marketing-sosmed", "market-intelligence"],
      });
    }
  }

  // 14b. Simpul Aliran VHP Cloud Real-Time (seluruh 8 stream, HK room status, arsip laporan, bebas PII & 0 nominal rupiah)
  if (input.vhpCloudSync && nodes.has("outlet:resort")) {
    const sync = input.vhpCloudSync;
    const occ = sync.occupancySummary;
    const hk = sync.hkStatusCounts;
    const arch = sync.reportArchiveSummary;
    const syncDetails: string[] = [
      `Status aliran otomatis VHP Cloud baca-saja: ${sync.status === "ok" ? "aktif normal" : sync.status === "partial" ? "aktif dengan catatan" : "gangguan"}`,
      ...(sync.businessDate ? [`Tanggal bisnis VHP Cloud: ${sync.businessDate}`] : []),
      ...(sync.latestAuditDate ? [`Night Audit terakhir tersinkron: ${sync.latestAuditDate}`] : []),
      ...(sync.streams?.length
        ? [`Aliran VHP Cloud tersinkron (${sync.streams.length}): ${sync.streams.map((s) => `${s.stream} (${s.status})`).join(", ")}`]
        : []),
      ...(occ && occ.sleepingRooms > 0
        ? [
            `Okupansi live: ${occ.inHouse} kamar terisi dari ${occ.sleepingRooms} kamar tidur (${((occ.inHouse / occ.sleepingRooms) * 100).toLocaleString("id-ID", { maximumFractionDigits: 1 })}%), ${occ.reservedFuture} reservasi mendatang (${occ.activeReservations} total aktif, bebas PII)`,
          ]
        : []),
      ...(hk && Object.keys(hk).length > 0
        ? [
            `Status kamar Housekeeping: ${Object.entries(hk).map(([k, v]) => `${k} ${v}`).join(", ")}`,
          ]
        : []),
      ...(sync.roomCategories?.length
        ? [
            `Kategori kamar VHP (${sync.roomCategories.length} tipe): ${sync.roomCategories.map((c) => `${c.code} (${c.description}, ${c.maxRooms} unit)`).join(", ")}`,
          ]
        : []),
      ...(arch
        ? [
            `Arsip laporan VHP: ${arch.daysArchived} hari tersimpan s.d. ${arch.latestArchiveDate ?? "-"}, ${arch.bsAccountsCount} akun Neraca/GL, ${arch.glVouchersCount} voucher GL`,
            ...(typeof arch.outOfOrderRooms === "number" && arch.outOfOrderRooms > 0
              ? [`Kamar Out-of-Order (OOO) terbaru: ${arch.outOfOrderRooms} unit`]
              : []),
            ...((arch.recipesCount ?? 0) > 0 || (arch.inventoryArticlesCount ?? 0) > 0 || (arch.suppliersCount ?? 0) > 0
              ? [
                  `Master VHP aktif: ${arch.recipesCount ?? 0} resep F&B, ${arch.inventoryArticlesCount ?? 0} artikel inventaris, ${arch.storesCount ?? 0} gudang, ${arch.suppliersCount ?? 0} pemasok, ${arch.fixedAssetsCount ?? 0} aset tetap`,
                ]
              : []),
          ]
        : []),
    ];
    const vhpLiveId = add({
      id: "operasional:vhp-cloud-live",
      kind: "operasional",
      label: "Aliran Otomatis VHP Cloud (Live)",
      detail: syncDetails,
      sources: [{ label: "VHP Cloud Read-Only Stream", url: null }],
      observedAt: sync.lastSyncedAt,
      outlets: ["resort"],
      weight: 5.4,
      modules: ["operasional", "dashboard"],
      href: "/",
    });
    link("outlet:resort", vhpLiveId, "aliran data VHP Cloud", {
      weight: 94,
      modules: ["operasional", "dashboard"],
    });
    link(vhpLiveId, platform("VHP Cloud (Baca-Saja)", ["operasional", "dashboard"]), "disinkronkan otomatis dari", {
      weight: 96,
      modules: ["operasional"],
    });
  }

  // 14c. Simpul Status Tutup Buku & Margin P&L VHP (100% dalam rasio persen, 0 nominal rupiah)
  if (input.pnlSummary && nodes.has("outlet:resort")) {
    const pnl = input.pnlSummary;
    const statusLabel =
      pnl.latestStatus === "closed_gl"
        ? "Tutup buku GL resmi (closed_gl)"
        : pnl.latestStatus === "gl_with_inv"
          ? "Jurnal GL & HPP tersedia (gl_with_inv)"
          : "Berjalan harian (live_provisional)";
    const m = pnl.marginsPct;
    const pnlDetails: string[] = [
      `Bulan P&L terbaru ${monthLabel(pnl.latestMonth)}: ${statusLabel}${pnl.dataThrough ? ` s.d. ${pnl.dataThrough}` : ""}`,
      `Kelengkapan tutup buku tahun berjalan: ${pnl.closedMonthsCount} dari ${pnl.totalMonthsCount} bulan berstatus GL final`,
      `Kelengkapan jurnal bulan terbaru: Close Month ${pnl.hasCloseMonth ? "ya" : "belum"}, JV-INV ${pnl.hasJvInv ? "ya" : "belum"}, OUT To GL ${pnl.hasOutToGl ? "ya" : "belum"}, RCV To GL ${pnl.hasRcvToGl ? "ya" : "belum"}`,
      `Komposisi kontribusi divisi: Room ${fmtPct(pnl.divisionSharePct.room)}, F&B ${fmtPct(pnl.divisionSharePct.fnb)}, Lainnya ${fmtPct(pnl.divisionSharePct.others)}`,
      ...[
        m.grossMarginPct !== null ? `Gross Margin ${fmtPct(m.grossMarginPct)}` : null,
        m.departmentalMarginPct !== null ? `Departmental Margin ${fmtPct(m.departmentalMarginPct)}` : null,
        m.gopMarginPct !== null ? `GOP Margin ${fmtPct(m.gopMarginPct)}` : null,
        m.netMarginPct !== null ? `Net Margin ${fmtPct(m.netMarginPct)}` : null,
        m.cogsPctOfRevenue !== null ? `Rasio HPP/COGS ${fmtPct(m.cogsPctOfRevenue)}` : null,
        m.undistributedPctOfRevenue !== null ? `Biaya tak terdistribusi ${fmtPct(m.undistributedPctOfRevenue)}` : null,
      ].filter((x): x is string => x !== null),
      ...(pnl.outletSharePct.length
        ? [
            `Kontribusi & margin outlet teratas: ${pnl.outletSharePct
              .slice(0, 5)
              .map((o) => `${o.name} ${fmtPct(o.revenueSharePct)}${o.marginPct !== null ? ` (margin ${fmtPct(o.marginPct)})` : ""}`)
              .join(", ")}`,
          ]
        : []),
      ...(pnl.monthlyStatuses.some((ms) => ms.gopMarginPct !== null)
        ? [
            `Tren GOP Margin bulanan: ${pnl.monthlyStatuses
              .filter((ms) => ms.gopMarginPct !== null)
              .slice(-4)
              .map((ms) => `${ms.month} ${fmtPct(ms.gopMarginPct!)} (${ms.status})`)
              .join(", ")}`,
          ]
        : []),
    ];
    const pnlNodeId = add({
      id: "operasional:pnl:resort",
      kind: "operasional",
      label: `Kesehatan Margin & Tutup Buku P&L (${monthLabel(pnl.latestMonth)})`,
      detail: pnlDetails,
      sources: [{ label: `Laporan P&L VHP (${pnl.latestMonth})`, url: null }],
      observedAt: pnl.dataThrough ? `${pnl.dataThrough}T00:00:00.000Z` : input.now.toISOString(),
      outlets: ["resort"],
      weight: 4.8,
      modules: ["operasional", "dashboard", "omset-strategi"],
      href: "/",
    });
    link("outlet:resort", pnlNodeId, "rasio margin & tutup buku P&L", {
      weight: 90,
      modules: ["operasional", "dashboard", "omset-strategi"],
    });
    link(pnlNodeId, platform("VHP Cloud (Baca-Saja)", ["operasional", "dashboard"]), "disusun dari GL VHP", {
      weight: 92,
      modules: ["operasional"],
    });
  }

  // 14d. Simpul Kanal Iklan TikTok Ads & Reservasi WhatsApp (bebas biaya/nominal rupiah, Zero Mock saat kosong)
  if (input.adsAndBookings?.tiktokAds && nodes.has("outlet:resort")) {
    const tt = input.adsAndBookings.tiktokAds;
    if (tt.totalCampaigns > 0 || tt.impressions > 0 || tt.clicks > 0) {
      const ttDetails: string[] = [
        ...(tt.advertiserName ? [`Akun pengiklan: ${tt.advertiserName}`] : []),
        `${tt.activeCampaigns} kampanye aktif dari ${tt.totalCampaigns} kampanye terdata`,
        ...(tt.impressions > 0 ? [`Tayangan: ${tt.impressions.toLocaleString("id-ID")} · Jangkauan: ${tt.reach.toLocaleString("id-ID")}`] : []),
        ...(tt.clicks > 0 ? [`Klik: ${tt.clicks.toLocaleString("id-ID")}${tt.ctrPct !== null ? ` (CTR ${fmtPct(tt.ctrPct)})` : ""} · Konversi: ${tt.conversions.toLocaleString("id-ID")}`] : []),
        ...tt.campaigns.slice(0, 3).map((c) => `${c.name} (${c.objective || "kampanye"}, ${c.status})`),
      ];
      const ttAdsId = add({
        id: "operasional:iklan:tiktok",
        kind: "operasional",
        label: `Performa Iklan TikTok (${tt.activeCampaigns} aktif)`,
        detail: ttDetails,
        sources: [{ label: "TikTok Ads Manager", url: null }],
        observedAt: tt.latestDataDay ? `${tt.latestDataDay}T00:00:00.000Z` : input.now.toISOString(),
        outlets: ["resort"],
        weight: 3.4,
        modules: ["marketing-sosmed", "dashboard", "operasional"],
        href: "/marketing?bagian=iklan&lihat=tiktok",
      });
      link("outlet:resort", ttAdsId, "kampanye iklan berbayar", {
        weight: 76,
        modules: ["marketing-sosmed", "dashboard"],
      });
      link(ttAdsId, platform("TikTok", ["marketing-sosmed", "dashboard"]), "dijalankan di", {
        weight: 78,
        modules: ["marketing-sosmed"],
      });
    }
  }
  if (input.adsAndBookings?.waBookings && input.adsAndBookings.waBookings.totalBookings > 0 && nodes.has("outlet:resort")) {
    const wa = input.adsAndBookings.waBookings;
    const waId = add({
      id: "operasional:iklan:wa-bookings",
      kind: "operasional",
      label: `Reservasi WhatsApp (${wa.totalBookings.toLocaleString("id-ID")} closing)`,
      detail: [
        `${wa.totalBookings.toLocaleString("id-ID")} reservasi kamar via WhatsApp (${wa.totalNights.toLocaleString("id-ID")} malam kamar)`,
        ...(wa.latestCheckIn ? [`Check-in tercatat hingga ${wa.latestCheckIn}`] : []),
      ],
      sources: [{ label: "Catatan Booking WhatsApp CS", url: null }],
      observedAt: wa.latestCheckIn ? `${wa.latestCheckIn}T00:00:00.000Z` : input.now.toISOString(),
      outlets: ["resort"],
      weight: 3.6,
      modules: ["marketing-sosmed", "operasional", "dashboard"],
      href: "/marketing?bagian=iklan&lihat=google",
    });
    link("outlet:resort", waId, "konversi reservasi langsung", {
      weight: 82,
      modules: ["marketing-sosmed", "operasional"],
    });
    link(waId, platform("WhatsApp", ["marketing-sosmed", "operasional"]), "diterima lewat", {
      weight: 84,
      modules: ["marketing-sosmed", "operasional"],
    });
  }
  if (input.adsAndBookings?.googleAds && nodes.has("outlet:resort")) {
    const ga = input.adsAndBookings.googleAds;
    if (ga.activeCampaigns > 0 || ga.impressions > 0 || ga.clicks > 0 || (ga.ga4WaClicks ?? 0) > 0) {
      const gaDetails: string[] = [
        `Periode Google Ads & GA4: ${ga.latestWindow}`,
        `${ga.activeCampaigns} kampanye aktif`,
        `Tayangan: ${ga.impressions.toLocaleString("id-ID")} · Klik: ${ga.clicks.toLocaleString("id-ID")}${ga.ctrPct !== null ? ` (CTR ${fmtPct(ga.ctrPct)})` : ""}`,
        `Konversi iklan: ${ga.conversions.toLocaleString("id-ID")} · Kontak iklan (WA/telepon): ${ga.contacts.toLocaleString("id-ID")}${ga.ga4WaClicks !== null ? ` · Total klik WA situs (GA4): ${ga.ga4WaClicks.toLocaleString("id-ID")}` : ""}`,
        ...(ga.campaigns.length ? [`Kampanye utama: ${ga.campaigns.slice(0, 4).join(", ")}`] : []),
      ];
      const gaId = add({
        id: "operasional:iklan:google",
        kind: "operasional",
        label: `Performa Google Ads & GA4 (${ga.activeCampaigns} aktif)`,
        detail: gaDetails,
        sources: [{ label: "Google Ads & GA4", url: null }],
        observedAt: input.now.toISOString(),
        outlets: ["resort"],
        weight: 3.7,
        modules: ["marketing-sosmed", "dashboard", "operasional"],
        href: "/marketing?bagian=iklan&lihat=google",
      });
      link("outlet:resort", gaId, "kampanye pencarian & situs", {
        weight: 80,
        modules: ["marketing-sosmed", "dashboard"],
      });
      link(gaId, platform("Google Ads & GA4", ["marketing-sosmed", "dashboard"]), "dijalankan di", {
        weight: 82,
        modules: ["marketing-sosmed"],
      });
    }
  }

  // Sanitasi akhir seluruh teks yang tampil ke pengguna: 0 mesin AI, 0 Crawl4AI/Playwright, 0 registri, 0 pesaing, 0 rupiah untuk operasional
  for (const n of nodes.values()) {
    if (n.kind === "dampak-promo" || n.kind === "operasional") {
      n.label = sanitizePromoImpactText(n.label);
      n.detail = n.detail.map((d) => sanitizePromoImpactText(d)).filter(Boolean);
      n.sources = n.sources.map((s) => ({
        ...s,
        label: sanitizePromoImpactText(s.label) || "Sumber data",
      }));
    } else {
      n.label = sanitizeVisibleText(n.label);
      n.detail = n.detail.map((d) => sanitizeVisibleText(d)).filter(Boolean);
      n.sources = n.sources.map((s) => ({
        ...s,
        label: sanitizeVisibleText(s.label) || "Sumber data",
      }));
    }
  }
  for (const l of links) {
    const srcKind = nodes.get(l.source)?.kind;
    const tgtKind = nodes.get(l.target)?.kind;
    const zeroRupiahLink =
      srcKind === "dampak-promo" ||
      tgtKind === "dampak-promo" ||
      srcKind === "operasional" ||
      tgtKind === "operasional";
    l.label = zeroRupiahLink ? sanitizePromoImpactText(l.label) : sanitizeVisibleText(l.label);
  }

  // Ringkasan keterhubungan lintas modul aplikasi
  const nodeList = [...nodes.values()];
  const moduleSummary: KnowledgeGraphModuleSummary[] = APP_MODULES.map((mod) => {
    const meta = APP_MODULE_META[mod];
    const modNodes = nodeList.filter((n) => n.modules?.includes(mod));
    const modNodeIds = new Set(modNodes.map((n) => n.id));
    const modLinks = links.filter(
      (l) => l.modules?.includes(mod) || (modNodeIds.has(l.source) && modNodeIds.has(l.target)),
    );
    const weighted = modLinks.map((l) => l.weight).filter((w): w is number => typeof w === "number");
    const avgLinkWeight = weighted.length
      ? Math.round((weighted.reduce((sum, w) => sum + w, 0) / weighted.length) * 10) / 10
      : null;
    return {
      module: mod,
      label: meta.label,
      shortLabel: meta.shortLabel,
      href: meta.href,
      nodeCount: modNodes.length,
      linkCount: modLinks.length,
      avgLinkWeight,
    };
  });

  return {
    generatedAt: input.now.toISOString(),
    range: input.range ?? null,
    nodes: nodeList,
    links,
    moduleSummary,
    internalSignals: input.internalSignals ?? null,
    outletPromoSignals: cleanedPromoSignals,
    vhpCloudSync: input.vhpCloudSync ?? null,
    pnlSummary: input.pnlSummary ?? null,
    adsAndBookings: input.adsAndBookings ?? null,
  };
}
