import type { InternalOutletSignalsMap } from "../analytics/internal-signals-types";
import type { OutletKey } from "../market/outlet-filters";

/**
 * Bentuk data graf pengetahuan terpadu lintas seluruh modul aplikasi Sanghyang Analytics.
 * Setiap simpul data membawa sumber, waktu pengamatan, modul aplikasi terkait, dan bobot;
 * setiap relasi membawa bobot kekuatan (`weight`) serta rincian faktor pembentuknya (`factors`).
 */
export const APP_MODULES = [
  "operasional",
  "dashboard",
  "direksi",
  "market-intelligence",
  "galeri-kompetitor",
  "marketing-sosmed",
  "omset-strategi",
] as const;
export type AppModuleKey = (typeof APP_MODULES)[number];

export const APP_MODULE_META: Record<
  AppModuleKey,
  { label: string; shortLabel: string; href: string; description: string }
> = {
  operasional: {
    label: "Operasional VHP",
    shortLabel: "Operasional",
    href: "/",
    description: "Sinyal kinerja & okupansi real-time VHP Cloud baca-saja (capaian target %, MoM %, okupansi OCC, kesehatan menu, pembelian, dan audit promo) tanpa nominal rupiah",
  },
  dashboard: {
    label: "Laporan Resort",
    shortLabel: "Laporan",
    href: "/laporan-resort",
    description: "Ringkasan performa resort, ulasan tamu, berita kawasan, dan sinyal pasar",
  },
  direksi: {
    label: "Evaluasi Harga",
    shortLabel: "Harga",
    href: "/marketing?bagian=insight-pasar&lihat=harga",
    description: "Evaluasi tarif kamar OTA + status sarapan, koridor P25/median, dan perbandingan harga menu",
  },
  "market-intelligence": {
    label: "Insight Pasar",
    shortLabel: "Insight Pasar",
    href: "/marketing?bagian=insight-pasar",
    description: "Daftar kompetitor holistik 6 outlet, ulasan, matriks harga, dan radar promo & event",
  },
  "galeri-kompetitor": {
    label: "Kompetitor & Galeri",
    shortLabel: "Kompetitor",
    href: "/marketing?bagian=insight-pasar&lihat=kompetitor",
    description: "Wawasan visual, galeri foto terverifikasi, gaya desain, dan fasilitas fisik kompetitor",
  },
  "marketing-sosmed": {
    label: "Media Sosial",
    shortLabel: "Sosmed",
    href: "/marketing?bagian=media-sosial",
    description: "Performa akun resmi Instagram & TikTok, interaksi, dan kualitas konten",
  },
  "omset-strategi": {
    label: "Target & Strategi",
    shortLabel: "Strategi",
    href: "/marketing?bagian=strategy",
    description: "Target bulanan (/pengaturan), potret performa, dan strategi tanggapan promo",
  },
};

export const NODE_KINDS = [
  "outlet",
  "kamar",
  "promo-sanghyang",
  "event-sanghyang",
  "dampak-promo",
  "pesaing",
  "acuan",
  "dikeluarkan",
  "promo",
  "event",
  "tema",
  "berita",
  "statistik",
  "operasional",
  "strategi",
  "fasilitas",
  "visual",
  "menu",
  "sosmed",
  "sumber",
  "kawasan",
] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const DATA_KINDS: readonly NodeKind[] = [
  "outlet",
  "kamar",
  "promo-sanghyang",
  "event-sanghyang",
  "dampak-promo",
  "pesaing",
  "acuan",
  "dikeluarkan",
  "promo",
  "event",
  "tema",
  "berita",
  "statistik",
  "operasional",
  "strategi",
  "fasilitas",
  "visual",
  "menu",
  "sosmed",
];

export const NODE_KIND_LABEL: Record<NodeKind, string> = {
  outlet: "Outlet Sanghyang",
  kamar: "Tipe Kamar & Luas",
  "promo-sanghyang": "Promo Sanghyang",
  "event-sanghyang": "Event Sanghyang",
  "dampak-promo": "Dampak Promo & Event",
  pesaing: "Kompetitor Inti",
  acuan: "Kompetitor Acuan",
  dikeluarkan: "Dikeluarkan",
  promo: "Promo Kompetitor",
  event: "Event Kompetitor",
  tema: "Tema Ulasan",
  berita: "Berita Kawasan",
  statistik: "Tarif OTA & Statistik Pasar",
  operasional: "Sinyal Operasional VHP",
  strategi: "Strategi & Target",
  fasilitas: "Fasilitas & Kamar",
  visual: "Gaya Visual & Galeri",
  menu: "Harga Menu & F&B",
  sosmed: "Media Sosial (IG & TikTok)",
  sumber: "Platform Sumber",
  kawasan: "Kawasan",
};

/** Status hasil pengukuran dampak promo/event media sosial terhadap penjualan kasir VHP (bebas rupiah). */
export type OutletPromoImpactEffectState =
  | "dinilai"
  | "sementara"
  | "baru-terjual"
  | "belum-terjual"
  | "menunggu"
  | "tanpa-pembanding"
  | "menu-tidak-cocok";

/** Sinyal pengaruh promo atau event media sosial/situs resmi terhadap kasir VHP tanpa nominal rupiah. */
export interface OutletPromoImpactSignal {
  id: string;
  outletKey: OutletKey;
  outletLabel: string;
  revenueOutlet: string;
  entryKind: "promo" | "event";
  title: string;
  source: string;
  origin: "postingan" | "situs";
  url: string | null;
  periodFrom: string;
  periodTo: string;
  periodText: string;
  lifecycle: "aktif" | "berakhir" | "akan-datang";
  comparisonFrom: string;
  comparisonTo: string;
  comparisonLabel: string;
  effectState: OutletPromoImpactEffectState;
  direction: "naik" | "turun" | "sama" | null;
  changePct: number | null;
  unitLabel: "porsi" | "malam" | null;
  activeDailyAvgQty: number | null;
  beforeDailyAvgQty: number | null;
  matchedSharePct: number | null;
  matchedMenus: string[];
  dataUntil: string | null;
  verdictSummary: string;
}

export interface GraphSource {
  label: string;
  /** null untuk sumber tanpa tautan publik, misalnya impor pembukuan pemilik. */
  url: string | null;
}

/** Satu dimensi pembentuk bobot holistik atau kekuatan relasi graf (0–100). */
export interface GraphLinkFactor {
  key: string;
  label: string;
  /** Skor dimensi pada skala 0–100. */
  score: number;
  /** Proporsi bobot dimensi (0–1). */
  weight: number;
  detail?: string;
}

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  detail: string[];
  sources: GraphSource[];
  observedAt: string | null;
  /** Kunci outlet Sanghyang yang terkait, untuk fokus per outlet. */
  outlets: string[];
  /** Ukuran simpul di tampilan 3D. */
  weight: number;
  /** Modul aplikasi yang terhubung ke simpul ini. */
  modules?: AppModuleKey[];
  /** Tautan langsung ke halaman modul aplikasi terkait. */
  href?: string;
  /** Skor relevansi holistik (0–100) untuk simpul kompetitor. */
  holisticScore?: number | null;
  /** Rincian faktor bobot holistik (jarak, konsep, menu, fasilitas, reputasi, harga). */
  holisticFactors?: GraphLinkFactor[];
}

export interface GraphLink {
  source: string;
  target: string;
  label: string;
  /** Bobot kekuatan relasi (0–100) untuk analisis sintesis dan ketebalan garis 3D. */
  weight?: number;
  /** Rincian faktor pembentuk bobot relasi. */
  factors?: GraphLinkFactor[];
  /** Modul aplikasi yang memanfaatkan relasi ini. */
  modules?: AppModuleKey[];
}

export interface KnowledgeGraphModuleSummary {
  module: AppModuleKey;
  label: string;
  shortLabel: string;
  href: string;
  nodeCount: number;
  linkCount: number;
  avgLinkWeight: number | null;
}

/** Ringkasan kesegaran aliran baca-saja VHP Cloud (bebas nominal rupiah dan bebas PII tamu). */
export interface VhpCloudLiveSummary {
  status: "ok" | "partial" | "error";
  lastSyncedAt: string;
  businessDate: string | null;
  latestAuditDate: string | null;
  occupancySummary: {
    businessDate: string | null;
    totalRoomsRegistered: number;
    sleepingRooms: number;
    inHouse: number;
    reservedFuture: number;
    activeReservations: number;
  } | null;
  hkStatusCounts?: Record<string, number> | null;
  roomCategories?: {
    code: string;
    description: string;
    maxRooms: number;
  }[];
  streams?: {
    stream: string;
    status: string;
    businessDate: string | null;
    periodEnd: string | null;
    lastSyncedAt: string;
  }[];
  reportArchiveSummary?: {
    daysArchived: number;
    latestArchiveDate: string | null;
    bsAccountsCount: number;
    glVouchersCount: number;
    glMovementsCount: number;
    outOfOrderRooms?: number;
    resplanDays?: number;
    storesCount?: number;
    suppliersCount?: number;
    fixedAssetsCount?: number;
    recipesCount?: number;
    inventoryArticlesCount?: number;
  } | null;
}

/** Ringkasan P&L Eksekutif dalam persen, margin, dan status tutup buku VHP (100% bebas nominal rupiah). */
export interface VhpPnlNonRupiahSummary {
  latestMonth: string;
  latestStatus: "closed_gl" | "gl_with_inv" | "live_provisional";
  dataThrough: string | null;
  closedMonthsCount: number;
  totalMonthsCount: number;
  hasCloseMonth: boolean;
  hasJvInv: boolean;
  hasOutToGl: boolean;
  hasRcvToGl: boolean;
  hasPayroll: boolean;
  divisionSharePct: { room: number; fnb: number; others: number };
  marginsPct: {
    grossMarginPct: number | null;
    departmentalMarginPct: number | null;
    gopMarginPct: number | null;
    netMarginPct: number | null;
    cogsPctOfRevenue: number | null;
    undistributedPctOfRevenue: number | null;
  };
  outletSharePct: {
    id: string;
    name: string;
    division: string;
    revenueSharePct: number;
    marginPct: number | null;
  }[];
  monthlyStatuses: {
    month: string;
    status: "closed_gl" | "gl_with_inv" | "live_provisional";
    gopMarginPct: number | null;
  }[];
}

/** Ringkasan kanal iklan & reservasi WhatsApp tanpa nominal biaya/rupiah (Zero Mock bila kosong). */
export interface AdsAndBookingsSummary {
  tiktokAds: {
    schemaReady: boolean;
    apiConfigured: boolean;
    advertiserName: string | null;
    activeCampaigns: number;
    totalCampaigns: number;
    impressions: number;
    reach: number;
    clicks: number;
    conversions: number;
    videoViews: number;
    ctrPct: number | null;
    latestDataDay: string | null;
    campaigns: { name: string; objective: string; status: string }[];
  } | null;
  waBookings: {
    totalBookings: number;
    totalNights: number;
    latestCheckIn: string | null;
    channels: { channel: string; bookings: number }[];
  } | null;
  googleAds?: {
    activeCampaigns: number;
    impressions: number;
    clicks: number;
    ctrPct: number | null;
    conversions: number;
    contacts: number;
    ga4WaClicks: number | null;
    latestWindow: string;
    campaigns: string[];
  } | null;
}

export interface KnowledgeGraph {
  generatedAt: string;
  range?: { from: string; to: string; label: string } | null;
  nodes: GraphNode[];
  links: GraphLink[];
  /** Ringkasan keterhubungan simpul dan relasi lintas seluruh modul aplikasi. */
  moduleSummary?: KnowledgeGraphModuleSummary[];
  /** Sinyal operasional VHP terabstraksi per outlet (tanpa nominal rupiah). */
  internalSignals?: InternalOutletSignalsMap | null;
  /** Sinyal pengaruh promo & event media sosial/situs resmi terhadap penjualan VHP (tanpa nominal rupiah). */
  outletPromoSignals?: OutletPromoImpactSignal[] | null;
  /** Status aliran otomatis VHP Cloud real-time & ringkasan okupansi bebas PII. */
  vhpCloudSync?: VhpCloudLiveSummary | null;
  /** Status tutup buku & rasio margin/kontribusi P&L VHP (bebas nominal rupiah). */
  pnlSummary?: VhpPnlNonRupiahSummary | null;
  /** Ringkasan performa iklan & reservasi WhatsApp (bebas nominal rupiah). */
  adsAndBookings?: AdsAndBookingsSummary | null;
}
