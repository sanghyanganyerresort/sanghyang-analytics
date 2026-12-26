/**
 * Kategori kampanye kanonis untuk Jadwal Marketing (Gantt Chart):
 * - 9 kategori Promo selaras 1-ke-1 dengan `src/lib/market/promo-type.ts` (`/marketing?bagian=insight-pasar&lihat=promo`).
 * - 7 kategori Event mencakup acara & hiburan, wellness, konten sosmed, edukasi produk, kuliner, keluarga, dan acara terjadwal.
 * Modul murni deterministik (tanpa dependensi server/AI) untuk dipakai bersama antara DB, loader, social-sync, dan UI.
 */
import { isPromotionType, type PromotionTypeKey } from "@/lib/market/promo-type";
import type { ScheduleItemKind, ScheduleOutletKey, ScheduleSourcePlatform } from "./types";

export type CampaignGroupKind = "promo" | "event";

export const PROMO_CAMPAIGN_CATEGORIES = [
  "harga_spesial",
  "potongan_harga",
  "paket_bundling",
  "bonus_tambahan",
  "brand_awareness",
  "kontes_hadiah",
  "program_member",
  "kerja_sama_mitra",
  "produk_baru",
] as const satisfies readonly PromotionTypeKey[];

export type PromoCampaignCategoryKey = (typeof PROMO_CAMPAIGN_CATEGORIES)[number];

export const EVENT_CAMPAIGN_CATEGORIES = [
  "acara_live_music",
  "wellness_relaksasi",
  "postingan_sosmed_tayang",
  "product_education",
  "fnb_kuliner",
  "keluarga_anak",
  "acara_terjadwal",
] as const;

export type EventCampaignCategoryKey = (typeof EVENT_CAMPAIGN_CATEGORIES)[number];

export const ALL_CAMPAIGN_CATEGORIES = [
  ...PROMO_CAMPAIGN_CATEGORIES,
  ...EVENT_CAMPAIGN_CATEGORIES,
] as const;

export type CampaignCategoryKey = (typeof ALL_CAMPAIGN_CATEGORIES)[number];

export interface CampaignCategoryMeta {
  key: CampaignCategoryKey;
  label: string;
  kind: CampaignGroupKind;
  description: string;
}

export const CAMPAIGN_CATEGORY_INFO: Readonly<Record<CampaignCategoryKey, CampaignCategoryMeta>> = {
  harga_spesial: {
    key: "harga_spesial",
    label: "Harga Spesial",
    kind: "promo",
    description: "Harga promo, spesial, mulai dari nominal tertentu, atau tarif terbatas waktu.",
  },
  potongan_harga: {
    key: "potongan_harga",
    label: "Potongan Harga",
    kind: "promo",
    description: "Diskon persen/nominal, harga coret, early bird, last minute, atau flash sale.",
  },
  paket_bundling: {
    key: "paket_bundling",
    label: "Paket Bundling",
    kind: "promo",
    description: "Gabungan beberapa layanan dalam satu paket, combo, happy hour, twin pack, atau gathering.",
  },
  bonus_tambahan: {
    key: "bonus_tambahan",
    label: "Bonus Tambahan",
    kind: "promo",
    description: "Beli 1 gratis 1, gratis upgrade, anak gratis, atau tambahan layanan tanpa biaya.",
  },
  brand_awareness: {
    key: "brand_awareness",
    label: "Brand Awareness",
    kind: "promo",
    description: "Memperkenalkan fasilitas, suasana, atau pengalaman outlet tanpa insentif potongan harga.",
  },
  kontes_hadiah: {
    key: "kontes_hadiah",
    label: "Kontes & Hadiah",
    kind: "promo",
    description: "Giveaway, kuis, undian, atau lomba berhadiah untuk mendorong interaksi tamu.",
  },
  program_member: {
    key: "program_member",
    label: "Program Member",
    kind: "promo",
    description: "Keuntungan khusus anggota, poin loyalitas, tamu langganan, atau referral.",
  },
  kerja_sama_mitra: {
    key: "kerja_sama_mitra",
    label: "Kerja Sama Mitra",
    kind: "promo",
    description: "Promo bersama bank, kartu kredit/debit, dompet digital, OTA, atau merek mitra.",
  },
  produk_baru: {
    key: "produk_baru",
    label: "Produk Baru",
    kind: "promo",
    description: "Peluncuran menu, layanan, kamar, atau fasilitas baru di outlet.",
  },
  acara_live_music: {
    key: "acara_live_music",
    label: "Acara & Live Music",
    kind: "event",
    description: "Live music, DJ, karaoke, pesta malam, countdown, atau gala entertainment.",
  },
  wellness_relaksasi: {
    key: "wellness_relaksasi",
    label: "Wellness & Relaksasi",
    kind: "event",
    description: "Aktivitas spa, hot spring, yoga, pijat, aquamedic, atau program relaksasi.",
  },
  postingan_sosmed_tayang: {
    key: "postingan_sosmed_tayang",
    label: "Postingan Sosmed Tayang",
    kind: "event",
    description: "Publikasi momen, liputan, atau agenda acara yang tayang di media sosial resmi.",
  },
  product_education: {
    key: "product_education",
    label: "Product Education",
    kind: "event",
    description: "Edukasi produk, tips, panduan, workshop, cooking class, demo, atau tur fasilitas.",
  },
  fnb_kuliner: {
    key: "fnb_kuliner",
    label: "F&B & Kuliner",
    kind: "event",
    description: "Agenda brunch, dinner tematik, buffet, BBQ, bukber/iftar, dan acara kuliner.",
  },
  keluarga_anak: {
    key: "keluarga_anak",
    label: "Keluarga & Anak",
    kind: "event",
    description: "Aktivitas keluarga, kids club, lomba mewarnai, dan acara ramah anak.",
  },
  acara_terjadwal: {
    key: "acara_terjadwal",
    label: "Acara Terjadwal",
    kind: "event",
    description: "Acara terjadwal umum atau kunjungan komunitas di luar kategori khusus lain.",
  },
};

const ALL_SET = new Set<string>(ALL_CAMPAIGN_CATEGORIES);
const PROMO_SET = new Set<string>(PROMO_CAMPAIGN_CATEGORIES);
const EVENT_SET = new Set<string>(EVENT_CAMPAIGN_CATEGORIES);

export function isCampaignCategory(value: unknown): value is CampaignCategoryKey {
  return typeof value === "string" && ALL_SET.has(value);
}

export function isPromoCampaignCategory(value: unknown): value is PromoCampaignCategoryKey {
  return typeof value === "string" && PROMO_SET.has(value);
}

export function isEventCampaignCategory(value: unknown): value is EventCampaignCategoryKey {
  return typeof value === "string" && EVENT_SET.has(value);
}

export function campaignCategoryLabel(value: string | null | undefined): string {
  return isCampaignCategory(value) ? CAMPAIGN_CATEGORY_INFO[value].label : "Belum Dikategorikan";
}

export function campaignCategoriesForKind(kind: CampaignGroupKind): readonly CampaignCategoryKey[] {
  return kind === "event" ? EVENT_CAMPAIGN_CATEGORIES : PROMO_CAMPAIGN_CATEGORIES;
}

export function resolveCampaignGroupKind(itemKind: ScheduleItemKind): CampaignGroupKind {
  return itemKind === "event" ? "event" : "promo";
}

export interface ClassifyCampaignCategoryInput {
  itemKind: ScheduleItemKind;
  campaignCategory?: string | null;
  promotionType?: string | null;
  rawCategory?: string | null;
  title: string;
  description?: string | null;
  channel?: string | null;
  outletKey?: ScheduleOutletKey | string | null;
  sourcePlatform?: ScheduleSourcePlatform | string | null;
}

// --- Pola deterministik Event ---
const RAW_EVENT_LIVE_MUSIC_RE = /acara\s*(?:&|dan)?\s*live\s*music/i;
const RAW_EVENT_WELLNESS_RE = /wellness\s*(?:&|dan)?\s*relaksasi/i;
const RAW_EVENT_EDUCATION_RE = /product\s*education|edukasi\s*produk|video\s*panduan/i;
const RAW_EVENT_FNB_RE = /f\s*&\s*b\s*(?:&|dan)?\s*kuliner/i;
const RAW_EVENT_FAMILY_RE = /keluarga\s*(?:&|dan)?\s*anak/i;

const EVENT_LIVE_MUSIC_RE =
  /\b(?:live\s*music|acoustic|akustik|live\s*band|band\s*performance|f?dj\b|disc\s*jockey|karaoke|party|countdown|gala(?:\s+(?:night|dinner))?|konser|concert|ladies\s+night|friday\s+night|saturday\s+night|halloween\s+night|club\s+night|music\s+night|night\s+(?:party|vibes?|show|event)|entertainment)\b|@f?dj[a-z0-9_]+/i;
const EVENT_WELLNESS_RE =
  /\b(?:d['’`]?\s*spa|spa\b|hot\s*spring|yoga|massage|pijat|aquamedic|wellness|relaksasi|relaxation|aromaterapi|aromatherapy|reflexology|refleksi|sauna|body\s*scrub|meditasi|meditation)\b/i;
const EVENT_EDUCATION_RE =
  /\b(?:product\s*education|edukasi(?:\s*produk)?|tips\b|panduan|cooking\s*class|workshop|demo\b|kenalan\b|mengenal\b|manfaat\b|fakta\b|tutorial|room\s*tour|resort\s*tour|virtual\s*tour|behind\s*the\s*scenes?|bts\b|tahukah\s+(?:kamu|anda)|did\s+you\s+know|fun\s+fact)\b/i;
const EVENT_FAMILY_RE =
  /\b(?:kids?|anak(?:-anak)?|keluarga|family\s*(?:fun|day|gathering|activity|event)|mewarnai|coloring|lomba\s*anak|playground|kids\s*club)\b/i;
const EVENT_FNB_RE =
  /\b(?:brunch|dinner|buffet|bbq|barbeque|barbecue|bukber|buka\s*puasa|iftar|kuliner|culinary|tasting|wine\s*pairing|afternoon\s*tea|high\s*tea)\b/i;

const SOCIAL_PLATFORMS = new Set<string>(["instagram", "tiktok", "facebook", "social_promo_events"]);
const SOCIAL_CHANNEL_RE = /instagram|tiktok|facebook|sosmed|media\s*sosial/i;

// --- Pola deterministik Promo (urutan prioritas selaras PROMOTION_TYPE_INFO di promo-type.ts) ---
const PROMO_MITRA_RE =
  /\b(?:bank\s+(?:bca|mandiri|bri|bni|cimb|permata|danamon|mega|bsi|ocbc|panin|maybank|dbs|hsbc|uob)|kartu\s+(?:kredit|debit)|credit\s*card|debit\s*card|\bbca\b|\bmandiri\b|\bbni\b|\bbri\b|cimb\s*niaga|gopay|ovo|shopeepay|dompet\s*digital|e-?wallet|(?:bayar|promo|aplikasi)\s+dana\b|qris\s*promo|traveloka|tiket\.com|agoda|booking\.com|pegipegi|kerja\s*sama\s*mitra|khusus\s*nasabah|pemegang\s*kartu|partner\s*(?:promo|benefit|exclusive)|kolaborasi\s*mitra)\b/i;
const PROMO_MEMBER_RE =
  /\b(?:member(?:ship|s)?|loyalty|loyalitas|poin\b|points?\b|reward\s*(?:member|poin)|referral|tamu\s*langganan|vip\s*member|khusus\s*member|member\s*only|repeat\s*guest)\b/i;
const PROMO_KONTES_RE =
  /\b(?:giveaway|give\s*away|kontes|contest|kuis|quiz|undian|raffle|doorprize|hadiah|lomba|menangkan|win\s+(?:a|free|voucher|stay)|challenge\s+berhadiah)\b/i;
const PROMO_POTONGAN_RE =
  /\b(?:diskon|discount|potongan(?:\s+harga)?|hemat|early\s*bird|last\s*minute|flash\s*sale|cashback|harga\s*coret|cut\s*price|price\s*off)\b|\bdisc\.(?=\s|$)|\bdisc\b|(?:\b(?:[1-9]|[1-8]\d)\s*%(?!\s*(?:alami|halal|asli|segar|murni|natural|fresh|pure|arabica|robusta|pajak|tax|ppn|pb1|service|servis|charge)))/i;
const PROMO_BONUS_RE =
  /\b(?:beli\s*\d+\s*gratis\s*\d+|buy\s*\d+\s*get\s*\d+|bogo|gratis|free|bonus|complimentary|komplimen|extra\s*(?:night|malam|bonus|free))\b/i;
const PROMO_BUNDLING_RE =
  /\b(?:paket|package|pkg|bundling|bundle|combo|kombo|happy\s*hour|twin\s*pack|stay\s*(?:&|and|\+)\s*(?:dine|play|spa|relax|grill|breakfast)|gathering|meeting\s*package|full\s*board|half\s*board|family\s*set|set\s*menu|all\s*in\s*(?:one|package)?|group\s*package)\b|\bstaycation\s*(?:\+|&|\bdan\b)/i;
const PROMO_HARGA_SPESIAL_RE =
  /\b(?:mulai(?:\s+dari)?\s*(?:rp\.?\s*|idr\s*)?\d+|start(?:ing)?(?:\s+(?:from|at))?\s*(?:rp\.?\s*|idr\s*)?\d+|only\s*(?:rp\.?\s*|idr\s*)\d+|hanya\s*(?:rp\.?\s*|idr\s*)?\d+|cuma\s*(?:rp\.?\s*|idr\s*)?\d+)|\b(?:harga\s*(?:spesial|special|promo|khusus|hemat)|special\s*(?:price|rate|offer|deal)|best\s*(?:price|rate|deal)|rate\s*spesial|promo\s*(?:harga|spesial|rate|room|kamar|weekday|weekend))\b/i;
const PROMO_PRODUK_BARU_RE =
  /\b(?:new\s+(?:menu|promo|arrival|launch|launching|variant|varian|facility|fasilitas|room|treatment|cocktail|drink|dish|taste|release|experience)|menu\s+baru|varian\s+baru|fasilitas\s+baru|layanan\s+baru|produk\s+baru|kamar\s+baru|launching|grand\s+opening|soft\s+opening|baru\s+hadir|telah\s+hadir|kini\s+hadir|perkenalkan|introducing)\b/i;

function classifyEventFromRawCategory(rawCategory: string): EventCampaignCategoryKey | null {
  if (!rawCategory) return null;
  if (RAW_EVENT_LIVE_MUSIC_RE.test(rawCategory)) return "acara_live_music";
  if (RAW_EVENT_WELLNESS_RE.test(rawCategory)) return "wellness_relaksasi";
  if (RAW_EVENT_EDUCATION_RE.test(rawCategory)) return "product_education";
  if (RAW_EVENT_FNB_RE.test(rawCategory)) return "fnb_kuliner";
  if (RAW_EVENT_FAMILY_RE.test(rawCategory)) return "keluarga_anak";
  return null;
}

/**
 * Mengklasifikasikan satu item jadwal (Promo/Program/Event) ke 1 dari 16 kode kategori kanonis secara deterministik.
 * - Jika `campaignCategory` tersimpan valid dan cocok dengan jenis (`promo` vs `event`), dipakai langsung.
 * - Untuk `event`: cek `rawCategory` DB -> kata kunci pada `title + description` -> asal sosmed -> `acara_terjadwal`.
 * - Untuk `promo`/`program`: cek `promotionType` DB -> kata kunci berprioritas `PROMOTION_TYPE_INFO` -> `brand_awareness`.
 */
export function classifyCampaignCategory(input: ClassifyCampaignCategoryInput): CampaignCategoryKey {
  const groupKind = resolveCampaignGroupKind(input.itemKind);

  if (isCampaignCategory(input.campaignCategory) && CAMPAIGN_CATEGORY_INFO[input.campaignCategory].kind === groupKind) {
    return input.campaignCategory;
  }

  const combinedText = `${input.title ?? ""}\n${input.description ?? ""}`.replace(/https?:\/\/\S+/g, " ");
  const rawCat = (input.rawCategory ?? "").trim();

  if (groupKind === "event") {
    const fromRaw = classifyEventFromRawCategory(rawCat);
    if (fromRaw) return fromRaw;

    if (EVENT_LIVE_MUSIC_RE.test(combinedText)) return "acara_live_music";
    if (EVENT_WELLNESS_RE.test(combinedText)) return "wellness_relaksasi";
    if (EVENT_EDUCATION_RE.test(combinedText)) return "product_education";
    if (EVENT_FAMILY_RE.test(combinedText)) return "keluarga_anak";
    if (EVENT_FNB_RE.test(combinedText)) return "fnb_kuliner";

    const platform = (input.sourcePlatform ?? "").trim().toLowerCase();
    const channel = (input.channel ?? "").trim();
    if (
      SOCIAL_PLATFORMS.has(platform) ||
      SOCIAL_CHANNEL_RE.test(channel) ||
      /postingan\s+sosmed/i.test(rawCat)
    ) {
      return "postingan_sosmed_tayang";
    }
    return "acara_terjadwal";
  }

  if (isPromotionType(input.promotionType)) {
    return input.promotionType;
  }

  if (PROMO_MITRA_RE.test(combinedText)) return "kerja_sama_mitra";
  if (PROMO_MEMBER_RE.test(combinedText)) return "program_member";
  if (PROMO_KONTES_RE.test(combinedText)) return "kontes_hadiah";
  if (PROMO_POTONGAN_RE.test(combinedText)) return "potongan_harga";
  if (PROMO_BONUS_RE.test(combinedText)) return "bonus_tambahan";
  if (PROMO_BUNDLING_RE.test(combinedText)) return "paket_bundling";
  if (PROMO_HARGA_SPESIAL_RE.test(combinedText)) return "harga_spesial";
  if (PROMO_PRODUK_BARU_RE.test(combinedText)) return "produk_baru";

  return "brand_awareness";
}
