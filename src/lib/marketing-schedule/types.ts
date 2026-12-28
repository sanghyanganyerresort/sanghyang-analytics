/**
 * Kontrak tipe, daftar outlet, warna batang Gantt, dan validasi Zod untuk Jadwal Marketing.
 * Modul murni tanpa dependensi server agar dapat dibagikan antara API, Server Component, dan Client Component.
 */
import { z } from "zod";
import type { DataSheetTabId } from "@/lib/auth/capabilities";
import {
  ALL_CAMPAIGN_CATEGORIES,
  CAMPAIGN_CATEGORY_INFO,
  resolveCampaignGroupKind,
  type CampaignCategoryKey,
} from "./campaign-category";

export {
  ALL_CAMPAIGN_CATEGORIES,
  CAMPAIGN_CATEGORY_INFO,
  EVENT_CAMPAIGN_CATEGORIES,
  PROMO_CAMPAIGN_CATEGORIES,
  campaignCategoriesForKind,
  campaignCategoryLabel,
  classifyCampaignCategory,
  isCampaignCategory,
  isEventCampaignCategory,
  isPromoCampaignCategory,
  resolveCampaignGroupKind,
  type CampaignCategoryKey,
  type CampaignCategoryMeta,
  type CampaignGroupKind,
  type ClassifyCampaignCategoryInput,
  type EventCampaignCategoryKey,
  type PromoCampaignCategoryKey,
} from "./campaign-category";

export const SCHEDULE_OUTLET_KEYS = [
  "all-outlets",
  "resort",
  "sunset-grill",
  "dbistro",
  "dbar",
  "dragon-beach-club",
  "dspa",
  "banquet",
  "sport-recreation",
] as const;

export type ScheduleOutletKey = (typeof SCHEDULE_OUTLET_KEYS)[number];

export interface ScheduleOutletMeta {
  key: ScheduleOutletKey;
  label: string;
  shortLabel: string;
  /** Warna batang solid (harmonisasi tema terang Sanghyang Analytics, kontras tinggi terhadap teks putih). */
  barColor: string;
  /** Warna isian progres di dalam batang. */
  progressColor: string;
  /** Latar lembut lencana outlet. */
  badgeBg: string;
  /** Warna teks lencana outlet. */
  badgeText: string;
  /** Garis tepi lencana outlet. */
  badgeBorder: string;
}

export const SCHEDULE_OUTLETS: readonly ScheduleOutletMeta[] = [
  {
    key: "all-outlets",
    label: "Kampanye Resort (Semua Outlet)",
    shortLabel: "Kampanye Resort",
    barColor: "#1f2937",
    progressColor: "#111827",
    badgeBg: "#eef0f2",
    badgeText: "#17191c",
    badgeBorder: "#cdd3d8",
  },
  {
    key: "resort",
    label: "Kamar & Resort",
    shortLabel: "Kamar & Resort",
    barColor: "#1d5b79",
    progressColor: "#123c52",
    badgeBg: "#e7f1f6",
    badgeText: "#123c52",
    badgeBorder: "#bdd6e3",
  },
  {
    key: "sunset-grill",
    label: "Sunset Grill",
    shortLabel: "Sunset Grill",
    barColor: "#c2591a",
    progressColor: "#8f3d0e",
    badgeBg: "#fdf0e7",
    badgeText: "#8f3d0e",
    badgeBorder: "#f3cfb8",
  },
  {
    key: "dbistro",
    label: "D'Bistro",
    shortLabel: "D'Bistro",
    barColor: "#2e6f40",
    progressColor: "#1d4c2b",
    badgeBg: "#eaf4ed",
    badgeText: "#1d4c2b",
    badgeBorder: "#c1dec9",
  },
  {
    key: "dbar",
    label: "D'Bar & Karaoke",
    shortLabel: "D'Bar",
    barColor: "#9a3412",
    progressColor: "#71250c",
    badgeBg: "#faeae4",
    badgeText: "#71250c",
    badgeBorder: "#ecc6b8",
  },
  {
    key: "dragon-beach-club",
    label: "Dragon Beach Club",
    shortLabel: "DBC",
    barColor: "#b8321f",
    progressColor: "#862013",
    badgeBg: "#fdf0ee",
    badgeText: "#862013",
    badgeBorder: "#f3c7c0",
  },
  {
    key: "dspa",
    label: "D'Spa & Hot Spring",
    shortLabel: "D'Spa",
    barColor: "#0f766e",
    progressColor: "#115e59",
    badgeBg: "#e6f5f3",
    badgeText: "#115e59",
    badgeBorder: "#b7e0dc",
  },
  {
    key: "banquet",
    label: "Banquet & MICE",
    shortLabel: "Banquet",
    barColor: "#855a14",
    progressColor: "#5e3e0c",
    badgeBg: "#f9f3e6",
    badgeText: "#5e3e0c",
    badgeBorder: "#e8d5ae",
  },
  {
    key: "sport-recreation",
    label: "Sport, Souvenir & Aktivitas",
    shortLabel: "Sport & Aktivitas",
    barColor: "#3f6212",
    progressColor: "#2d480c",
    badgeBg: "#eff5e6",
    badgeText: "#2d480c",
    badgeBorder: "#cde0b4",
  },
] as const;

export const SCHEDULE_OUTLET_MAP: Readonly<Record<ScheduleOutletKey, ScheduleOutletMeta>> = Object.fromEntries(
  SCHEDULE_OUTLETS.map((o) => [o.key, o]),
) as Record<ScheduleOutletKey, ScheduleOutletMeta>;

/** Daftar 8 outlet aktif yang ditampilkan pada filter dan formulir UI (tanpa duplikasi "Kampanye Resort"). */
export const SELECTABLE_SCHEDULE_OUTLETS: readonly ScheduleOutletMeta[] = SCHEDULE_OUTLETS.filter(
  (o) => o.key !== "all-outlets",
);

/** Memetakan kunci outlet lama `"all-outlets"` ke `"resort"` agar baris historis tidak terbuang di UI. */
export function normalizeScheduleOutletKey(key: ScheduleOutletKey): Exclude<ScheduleOutletKey, "all-outlets"> {
  return key === "all-outlets" ? "resort" : key;
}

export const SCHEDULE_ITEM_KINDS = ["program", "promo", "event", "task", "milestone"] as const;
export type ScheduleItemKind = (typeof SCHEDULE_ITEM_KINDS)[number];

export const SCHEDULE_ITEM_KIND_LABELS: Readonly<Record<ScheduleItemKind, string>> = {
  program: "Program / Kampanye",
  promo: "Promo",
  event: "Event",
  task: "Sub-Tugas / Breakdown",
  milestone: "Tonggak (Milestone)",
};

export const SCHEDULE_STATUSES = ["planned", "in_progress", "active", "completed", "on_hold", "cancelled"] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];

export const SCHEDULE_STATUS_LABELS: Readonly<Record<ScheduleStatus, string>> = {
  planned: "Direncanakan",
  in_progress: "Persiapan",
  active: "Sedang Berjalan",
  completed: "Selesai",
  on_hold: "Ditunda",
  cancelled: "Dibatalkan",
};

export const SCHEDULE_CHANNEL_SUGGESTIONS = [
  "Instagram",
  "TikTok",
  "Website Resmi",
  "OTA",
  "WhatsApp Blast",
  "Google Ads",
  "On-Site / Banner",
  "Kolaborasi / Komunitas",
] as const;

export type ScheduleSourceType = "manual" | "social_sync";
export type ScheduleSourcePlatform = "instagram" | "tiktok" | "facebook" | "website" | "social_promo_events";

export const VHP_TARGET_KINDS = [
  "room_category",
  "room_package",
  "rate_code",
  "pos_menu",
  "fo_service",
] as const;

export type VhpTargetKind = (typeof VHP_TARGET_KINDS)[number];

export const VHP_TARGET_KIND_LABELS: Readonly<Record<VhpTargetKind, string>> = {
  room_category: "Jenis Kamar VHP",
  room_package: "Paket Kamar VHP",
  rate_code: "Rate Code VHP",
  pos_menu: "Menu / Layanan POS VHP",
  fo_service: "Layanan Tambahan FO",
};

export interface ScheduleVhpTarget {
  /** Kunci kanonis deterministik item VHP Cloud (baca-saja), mis. "room_cat:6:SRD" atau "pos:4:135". */
  refKey: string;
  targetKind: VhpTargetKind;
  outletKey: ScheduleOutletKey;
  code: string;
  name: string;
  deptNo: number | null;
  deptName: string;
  subgroupName: string;
  /** Harga katalog menu POS dari VHP (read-only), atau null bila tidak berlaku (mis. jenis kamar / rate code). */
  unitPrice: number | null;
}

export interface VhpCatalogItem extends ScheduleVhpTarget {
  /** Kapasitas kamar VHP khusus untuk `room_category` (non-OOO saleable & total kamar master). */
  roomCapacity: {
    saleable: number | null;
    maxRooms: number;
    ooo: number | null;
  } | null;
  /** True bila artikel POS sudah terhubung dengan resep VHP aktif. */
  hasRecipe: boolean;
  /** Jumlah porsi/unit terjual 30 hari terakhir pada audit POS VHP (non-rupiah). */
  recentSoldQty: number;
}

export interface VhpCampaignCatalog {
  source: "vhp_cloud_readonly";
  syncedAt: string | null;
  businessDate: string | null;
  roomCategoryCount: number;
  posMenuCount: number;
  packageAndRateCount: number;
  items: VhpCatalogItem[];
  countsByOutlet: Record<ScheduleOutletKey, number>;
}

export interface MarketingScheduleItem {
  id: string;
  propertyId: string;
  parentId: string | null;
  dependsOnId: string | null;
  outletKey: ScheduleOutletKey;
  itemKind: ScheduleItemKind;
  /** Kategori kanonis Promo/Event (kosong "" bila belum ditetapkan manual di DB). */
  campaignCategory?: CampaignCategoryKey | "";
  /** Daftar target menu POS / jenis kamar / paket VHP Cloud (baca-saja) yang dikampanyekan. */
  vhpTargets?: ScheduleVhpTarget[];
  title: string;
  description: string;
  /** YYYY-MM-DD (WIB) */
  startDate: string;
  /** YYYY-MM-DD (WIB) */
  endDate: string;
  status: ScheduleStatus;
  progressPct: number;
  picName: string;
  channel: string;
  sourceType: ScheduleSourceType;
  sourcePlatform: ScheduleSourcePlatform | null;
  sourceRef: string | null;
  sourceUrl: string | null;
  userEdited: boolean;
  sortOrder: number;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  /** True bila item dibaca langsung dari feed sosmed/situs (read-through) dan belum dipersist ke DB. */
  isVirtualSocial?: boolean;
}

export interface SocialSyncMeta {
  trackedCount: number;
  persistedSocialCount: number;
  liveVirtualCount: number;
  metaConnectedAccounts: string[];
  metaNote: string | null;
  checkedAt: string;
}

export interface MarketingSchedulePayload {
  items: MarketingScheduleItem[];
  socialMeta: SocialSyncMeta;
  canEdit: boolean;
  defaultOutletKey: ScheduleOutletKey;
  currentUsername: string;
  currentDisplayName: string;
  todayIso: string;
}

/** Menentukan outlet bawaan saat formulir "Tambah Promo / Event" dibuka berdasarkan gudang akun login. */
export function defaultOutletForUserStores(stores: readonly DataSheetTabId[], username: string): ScheduleOutletKey {
  const u = username.trim().toLowerCase();
  if (u === "farras" || u === "demon" || u === "fadil" || u === "awi" || u === "trian" || u === "hera" || u === "gm") {
    return "resort";
  }
  const set = new Set<string>(stores);
  if (set.has("sg_food") || set.has("sg_bev")) return "sunset-grill";
  if (set.has("dbc")) return "dragon-beach-club";
  if (set.has("bar")) return "dbar";
  if (set.has("bistro")) return "dbistro";
  if (set.has("banquet")) return "banquet";
  if (set.has("spa")) return "dspa";
  if (set.has("sales") || set.has("sport") || set.has("souvenir")) return "sport-recreation";
  if (set.has("front_office") || set.has("hk") || set.has("laundry")) return "resort";
  return "resort";
}

export function isScheduleOutletKey(value: unknown): value is ScheduleOutletKey {
  return typeof value === "string" && (SCHEDULE_OUTLET_KEYS as readonly string[]).includes(value);
}

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPrivateOrLocalHostname(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    host.startsWith("::ffff:") ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe[89ab][0-9a-f]:/.test(host)
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  // Tolak IP integer tunggal atau host tanpa titik (mis. intranet/metadata).
  if (!host.includes(".")) return true;
  return false;
}

/** Validasi ketat tautan publik HTTP/HTTPS (menolak javascript:, data:, localhost, IP privat/metadata, dan kredensial URL). */
export function isSafePublicHttpUrl(raw: string): boolean {
  if (raw.length < 10 || raw.length > 1024 || /\s/.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateOrLocalHostname(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function strictIntSchema(min: number, max: number, message: string) {
  return z.preprocess(
    (val) => {
      if (typeof val === "number") return val;
      if (typeof val === "string" && /^-?\d+$/.test(val.trim())) return Number(val.trim());
      return val;
    },
    z.number({ error: message }).int(message).min(min, message).max(max, message),
  );
}

function isValidCalendarIso(value: string): boolean {
  if (!ISO_DAY_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const isoDateSchema = z
  .string()
  .trim()
  .refine(isValidCalendarIso, "Tanggal harus berformat valid TTTT-BB-HH.");

const optionalUuidSchema = z
  .union([z.string().trim().regex(UUID_RE, "ID referensi harus berupa UUID yang valid."), z.literal(""), z.null()])
  .optional()
  .transform((v) => (v && v.length > 0 ? v : null));

const patchOptionalUuidSchema = z
  .union([z.string().trim().regex(UUID_RE, "ID referensi harus berupa UUID yang valid."), z.literal(""), z.null()])
  .optional()
  .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null));

const optionalUrlSchema = z
  .union([
    z.string().trim().refine(isSafePublicHttpUrl, "URL harus berupa tautan publik http:// atau https:// yang valid."),
    z.literal(""),
    z.null(),
  ])
  .optional()
  .transform((v) => (v && v.length > 0 ? v : null));

const patchOptionalUrlSchema = z
  .union([
    z.string().trim().refine(isSafePublicHttpUrl, "URL harus berupa tautan publik http:// atau https:// yang valid."),
    z.literal(""),
    z.null(),
  ])
  .optional()
  .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null));

const optionalCampaignCategorySchema = z
  .union([
    z.enum(ALL_CAMPAIGN_CATEGORIES, {
      error: "Kategori kampanye harus menggunakan kode kategori kanonis yang valid.",
    }),
    z.literal(""),
  ])
  .optional();

function isCategoryCompatibleWithKind(
  itemKind: ScheduleItemKind | undefined,
  campaignCategory: CampaignCategoryKey | "" | undefined,
): boolean {
  if (!campaignCategory || !itemKind) return true;
  // Sub-tugas & tonggak (task/milestone) boleh membawa kategori Promo atau Event mengikuti kampanye induknya.
  if (itemKind === "task" || itemKind === "milestone") return true;
  return CAMPAIGN_CATEGORY_INFO[campaignCategory].kind === resolveCampaignGroupKind(itemKind);
}

const VHP_REF_KEY_RE = /^[a-z0-9_]+:[^\x00-\x1f\x7f<>]{1,100}$/i;

export const scheduleVhpTargetSchema = z.object({
  refKey: z
    .string()
    .trim()
    .min(3, "Kunci referensi VHP tidak valid.")
    .max(120, "Kunci referensi VHP maksimal 120 karakter.")
    .regex(VHP_REF_KEY_RE, "Format kunci referensi VHP tidak valid."),
  targetKind: z.enum(VHP_TARGET_KINDS, {
    error: "Jenis target VHP tidak valid.",
  }),
  outletKey: z.enum(SCHEDULE_OUTLET_KEYS),
  code: z.string().trim().min(1, "Kode VHP wajib diisi.").max(40, "Kode VHP maksimal 40 karakter."),
  name: z.string().trim().min(1, "Nama item VHP wajib diisi.").max(160, "Nama item VHP maksimal 160 karakter."),
  deptNo: z
    .union([
      z.number().int().min(0).max(999),
      z.null(),
    ])
    .optional()
    .default(null),
  deptName: z.string().trim().max(80, "Nama departemen VHP maksimal 80 karakter.").optional().default(""),
  subgroupName: z.string().trim().max(80, "Nama subgrup VHP maksimal 80 karakter.").optional().default(""),
  unitPrice: z
    .union([
      z.number().finite().min(0, "Harga katalog VHP tidak boleh negatif.").max(1_000_000_000),
      z.null(),
    ])
    .optional()
    .default(null),
});

export const scheduleVhpTargetsSchema = z
  .array(scheduleVhpTargetSchema)
  .max(30, "Target menu atau jenis kamar VHP maksimal 30 item per jadwal.")
  .transform((items) => {
    const seen = new Set<string>();
    const out: ScheduleVhpTarget[] = [];
    for (const item of items) {
      if (seen.has(item.refKey)) continue;
      seen.add(item.refKey);
      out.push(item);
    }
    return out;
  });

/** Payload opsional untuk mengadopsi item sosmed virtual menjadi baris DB induk/pendahulu dalam satu transaksi. */
export const adoptSocialParentSchema = z
  .object({
    sourceRef: z.string().trim().min(1).max(240),
    outletKey: z.enum(SCHEDULE_OUTLET_KEYS),
    itemKind: z.enum(["promo", "event", "program"]).default("promo"),
    campaignCategory: optionalCampaignCategorySchema,
    vhpTargets: scheduleVhpTargetsSchema.optional().default([]),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(4000).default(""),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    status: z.enum(SCHEDULE_STATUSES).default("active"),
    channel: z.string().max(160).default(""),
    sourcePlatform: z.enum(["instagram", "tiktok", "facebook", "website", "social_promo_events"]).nullable().default(null),
    sourceUrl: optionalUrlSchema,
  })
  .refine((v) => v.endDate >= v.startDate, {
    message: "Tanggal selesai induk harus sama dengan atau setelah tanggal mulai.",
    path: ["endDate"],
  })
  .refine((v) => isCategoryCompatibleWithKind(v.itemKind, v.campaignCategory), {
    message: "Kategori kampanye harus sesuai dengan jenis kampanye induk (Promo atau Event).",
    path: ["campaignCategory"],
  });

export const createScheduleItemSchema = z
  .object({
    parentId: optionalUuidSchema,
    dependsOnId: optionalUuidSchema,
    outletKey: z.enum(SCHEDULE_OUTLET_KEYS),
    itemKind: z.enum(SCHEDULE_ITEM_KINDS).default("promo"),
    campaignCategory: optionalCampaignCategorySchema,
    vhpTargets: scheduleVhpTargetsSchema.optional().default([]),
    title: z.string().trim().min(1, "Judul promo/event/tugas wajib diisi.").max(200, "Judul maksimal 200 karakter."),
    description: z.string().max(4000, "Catatan maksimal 4000 karakter.").optional().default(""),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    status: z.enum(SCHEDULE_STATUSES).default("planned"),
    progressPct: strictIntSchema(0, 100, "Progres harus bilangan bulat 0 sampai 100.").default(0),
    picName: z.string().trim().max(100, "Nama PIC maksimal 100 karakter.").optional().default(""),
    channel: z.string().trim().max(160, "Kanal promosi maksimal 160 karakter.").optional().default(""),
    sourceUrl: optionalUrlSchema,
    sortOrder: strictIntSchema(-10_000, 100_000, "Urutan harus bilangan bulat valid.").optional().default(0),
    adoptParent: adoptSocialParentSchema.optional(),
    adoptDependsOn: adoptSocialParentSchema.optional(),
  })
  .refine((v) => v.endDate >= v.startDate, {
    message: "Tanggal selesai harus sama dengan atau setelah tanggal mulai.",
    path: ["endDate"],
  })
  .refine((v) => !(v.parentId && v.adoptParent), {
    message: "Gunakan salah satu: parentId yang sudah tersimpan atau adoptParent.",
    path: ["parentId"],
  })
  .refine((v) => !(v.dependsOnId && v.adoptDependsOn), {
    message: "Gunakan salah satu: dependsOnId yang sudah tersimpan atau adoptDependsOn.",
    path: ["dependsOnId"],
  })
  .refine(
    (v) => !(v.adoptParent && v.adoptDependsOn && v.adoptParent.sourceRef === v.adoptDependsOn.sourceRef),
    {
      message: "Induk dan tugas pendahulu tidak boleh merujuk promo sosmed yang sama.",
      path: ["adoptDependsOn"],
    },
  )
  .refine((v) => isCategoryCompatibleWithKind(v.itemKind, v.campaignCategory), {
    message: "Kategori kampanye harus sesuai dengan jenis kampanye (Promo atau Event).",
    path: ["campaignCategory"],
  });

export const updateScheduleItemSchema = z
  .object({
    version: strictIntSchema(1, 1_000_000_000, "Versi OCC wajib disertakan (>= 1)."),
    parentId: patchOptionalUuidSchema,
    dependsOnId: patchOptionalUuidSchema,
    outletKey: z.enum(SCHEDULE_OUTLET_KEYS).optional(),
    itemKind: z.enum(SCHEDULE_ITEM_KINDS).optional(),
    campaignCategory: optionalCampaignCategorySchema,
    vhpTargets: scheduleVhpTargetsSchema.optional(),
    title: z.string().trim().min(1, "Judul tidak boleh kosong.").max(200, "Judul maksimal 200 karakter.").optional(),
    description: z.string().max(4000, "Catatan maksimal 4000 karakter.").optional(),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    status: z.enum(SCHEDULE_STATUSES).optional(),
    progressPct: strictIntSchema(0, 100, "Progres harus bilangan bulat 0 sampai 100.").optional(),
    picName: z.string().trim().max(100, "Nama PIC maksimal 100 karakter.").optional(),
    channel: z.string().trim().max(160, "Kanal promosi maksimal 160 karakter.").optional(),
    sourceUrl: patchOptionalUrlSchema,
    sortOrder: strictIntSchema(-10_000, 100_000, "Urutan harus bilangan bulat valid.").optional(),
    adoptParent: adoptSocialParentSchema.optional(),
    adoptDependsOn: adoptSocialParentSchema.optional(),
  })
  .refine(
    (v) => {
      if (v.startDate && v.endDate) return v.endDate >= v.startDate;
      return true;
    },
    {
      message: "Tanggal selesai harus sama dengan atau setelah tanggal mulai.",
      path: ["endDate"],
    },
  )
  .refine((v) => !(v.parentId && v.adoptParent), {
    message: "Gunakan salah satu: parentId yang sudah tersimpan atau adoptParent.",
    path: ["parentId"],
  })
  .refine((v) => !(v.dependsOnId && v.adoptDependsOn), {
    message: "Gunakan salah satu: dependsOnId yang sudah tersimpan atau adoptDependsOn.",
    path: ["dependsOnId"],
  })
  .refine(
    (v) => !(v.adoptParent && v.adoptDependsOn && v.adoptParent.sourceRef === v.adoptDependsOn.sourceRef),
    {
      message: "Induk dan tugas pendahulu tidak boleh merujuk promo sosmed yang sama.",
      path: ["adoptDependsOn"],
    },
  )
  .refine((v) => isCategoryCompatibleWithKind(v.itemKind, v.campaignCategory), {
    message: "Kategori kampanye harus sesuai dengan jenis kampanye (Promo atau Event).",
    path: ["campaignCategory"],
  });

export type CreateScheduleItemInput = z.infer<typeof createScheduleItemSchema>;
export type UpdateScheduleItemInput = z.infer<typeof updateScheduleItemSchema>;
export type AdoptSocialParentInput = z.infer<typeof adoptSocialParentSchema>;
