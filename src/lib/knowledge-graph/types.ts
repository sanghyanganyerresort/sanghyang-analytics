import type { InternalOutletSignalsMap } from "../analytics/internal-signals-types";
import type { OutletKey } from "../market/outlet-filters";

/**
 * Bentuk data graf pengetahuan terpadu lintas seluruh modul aplikasi Sanghyang Analytics.
 * Setiap simpul data membawa sumber, waktu pengamatan, modul aplikasi terkait, dan bobot;
 * setiap relasi membawa bobot kekuatan (`weight`) serta rincian faktor pembentuknya (`factors`).
 */
export const APP_MODULES = [
  "operasional",
  "data-sheets",
  "pantauan-harian",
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
    label: "Operasional & VHP Cloud",
    shortLabel: "VHP Cloud",
    href: "/",
    description:
      "Aliran 12 stream VHP Cloud baca-saja, kinerja & okupansi, rasio P&L, proyeksi reservasi 12 bulan, katalog tarif/paket/kanal, dan prediksi multi-faktor tanpa nominal rupiah",
  },
  "data-sheets": {
    label: "Daily Inventory & Resep",
    shortLabel: "Inventory",
    href: "/data-sheets",
    description:
      "Stok 19 gudang departemen, 24 gudang & master barang VHP, resep POS, konsumsi bahan, transfer antar-gudang, DML, serta audit COGS & stok",
  },
  "pantauan-harian": {
    label: "Pantauan Harian & Eng",
    shortLabel: "Pantauan",
    href: "/pantauan-harian",
    description:
      "Pantauan harian lintas departemen, peringatan audit stok/resep VHP, kamar Out-of-Order (OOO), dan status WO/MR Engineering",
  },
  dashboard: {
    label: "Laporan Resort",
    shortLabel: "Laporan",
    href: "/laporan-resort",
    description: "Ringkasan performa resort, arsip Night Audit VHP, ulasan tamu, berita kawasan, dan sinyal pasar",
  },
  direksi: {
    label: "Evaluasi Harga",
    shortLabel: "Harga",
    href: "/marketing?bagian=insight-pasar&lihat=harga",
    description: "Evaluasi tarif kamar OTA + status sarapan, koridor P25/median, kode tarif VHP, dan perbandingan harga menu",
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
    label: "Media Sosial & Iklan",
    shortLabel: "Sosmed",
    href: "/marketing?bagian=media-sosial",
    description: "Performa akun resmi Instagram & TikTok, iklan berbayar, reservasi WhatsApp, dan kesesuaian demografi audiens vs tamu VHP",
  },
  "omset-strategi": {
    label: "Target & Strategi",
    shortLabel: "Strategi",
    href: "/marketing?bagian=strategy",
    description: "Target bulanan (/pengaturan), potret performa, demografi tamu VHP vs sosmed, dan strategi tanggapan promo",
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

/** Ringkasan menyeluruh seluruh domain VHP Cloud & Daily Inventory (100% bebas nominal rupiah dan bebas PII). */
export interface VhpDeepOperationalSummary {
  masterCatalog: {
    totalItems: number;
    activeItems: number;
    storesCount: number;
    mappedStoresCount: number;
    subgroupsCount: number;
    mainGroups: { name: string; count: number }[];
    stores: { storeNo: string; storeName: string; dailyStore: string | null }[];
  } | null;
  posRecipes: {
    totalArticles: number;
    activeArticles: number;
    articlesWithRecipe: number;
    recipeCoveragePct: number | null;
    totalRecipes: number;
    totalRecipeLines: number;
    zeroCostRecipes: number;
    maxNestingDepth: number;
    departments: {
      deptNo: number;
      deptName: string;
      totalArticles: number;
      activeArticles: number;
      withRecipe: number;
    }[];
  } | null;
  posAudit: {
    dateFrom: string | null;
    dateTo: string | null;
    totalRows: number;
    costedRows: number;
    missingRecipeRows: number;
    zeroCostRecipeRows: number;
    openItemRows: number;
    discountRows: number;
    costedCoveragePct: number | null;
    byOutlet: {
      outletName: string;
      outletKey: OutletKey | null;
      costedRows: number;
      missingRecipeRows: number;
      zeroCostRows: number;
      totalQtySold: number;
    }[];
    dailyConsumptionLines: number;
    consumptionStores: { store: string; lines: number }[];
  } | null;
  inventoryAudit: {
    latestAuditDate: string | null;
    periodMonth: string | null;
    totalAlerts: number;
    byCategory: { category: string; count: number }[];
    topStores: { store: string; count: number }[];
    obsoleteRecipeIngredientsCount: number;
    tempCodeCount: number;
  } | null;
  dailyInventory: {
    activeMonth: string | null;
    totalStores: number;
    totalItems: number;
    totalMovements: number;
    totalNegativeItems: number;
    negativeStores: { store: string; count: number }[];
    stores: { store: string; itemCount: number; negativeCount: number }[];
    transfersTotal: number;
    vhpSyncTransfers: number;
    manualTransfers: number;
    topTransferRoutes: { fromStore: string; toStore: string; count: number }[];
    latestDmlDate: string | null;
    latestDmlSheetName: string | null;
    latestDmlLineCount: number;
  } | null;
  glAndArchive: {
    businessDate: string | null;
    accountingCloseDate: string | null;
    hotelName: string | null;
    hotelCity: string | null;
    daysArchived: number;
    latestArchiveDate: string | null;
    nightAuditReportTypesCount: number;
    coaAccountsTotal: number;
    coaByFsType: { fsType: number; label: string; count: number }[];
    glDepartmentsCount: number;
    glDepartmentNames: string[];
    glVouchersTotal: number;
    glVouchersByJtype: { jtype: number; label: string; count: number }[];
    glMovementsTotal: number;
    suppliersCount: number;
    topSupplierCities: { city: string; count: number }[];
    fixedAssetAdditionsCount: number;
    openBillsCount: number;
    financeGlMainGroupsCount: number | null;
    financeArGroupLines: number | null;
    financeArTransferredLines: number | null;
    financeArReportDate: string | null;
  } | null;
  outOfOrder: {
    reportDate: string | null;
    totalRooms: number;
    nonSaleableCount: number;
    maintenanceCount: number;
    topReasons: { reason: string; count: number }[];
  } | null;
  forwardReservationPlan: {
    totalMonths: number;
    totalFutureRoomNights: number;
    next30DaysRoomNights: number;
    byMonth: { month: string; roomNights: number }[];
    byCategory: { zikatnr: number; code: string; description: string; roomNights: number; sharePct: number }[];
  } | null;
  domainCatalog: {
    syncedAt: string | null;
    hotelDepartments: string[];
    marketSegmentsCount: number;
    marketSegments: string[];
    segmentGroups: string[];
    bookingSources: string[];
    rateCodesCount: number;
    rateCodesSample: { code: string; description: string; segmentHint: string | null }[];
    arrangementsTotal: number;
    arrangementsByCategory: { category: string; count: number }[];
    arrangementsSample: { code: string; description: string; category: string }[];
    foBillingArticlesTotal: number;
    foBillingArticlesSample: string[];
    paymentMethods: string[];
    foDivisionsCount: number;
    foDivisionsSample: string[];
    glMainGroupsTotal: number;
    glMainGroupsSample: string[];
    nightAuditCatalogCount: number;
    currencies: string[];
  } | null;
}

/** Ringkasan demografi tamu menginap Kamar & Resort dari VHP Cloud baca-saja (100% bebas PII & rupiah). */
export interface VhpGuestDemographicsGraphSummary {
  coveredFrom: string | null;
  coveredTo: string | null;
  daysWithData: number;
  totalGuests: number;
  totalRoomStays: number;
  femalePct: number | null;
  malePct: number | null;
  domesticPct: number | null;
  internationalPct: number | null;
  topAges: { label: string; pct: number }[];
  topCities: { label: string; pct: number }[];
  topProvinces: { label: string; pct: number }[];
  topNationalities: { label: string; pct: number }[];
  syncedAt: string | null;
}

/** Ringkasan demografi audiens ekspor TikTok Studio (100% bebas PII & rupiah). */
export interface TikTokStudioGraphSummary {
  accountsCount: number;
  accounts: {
    handle: string;
    outletKey: string;
    followers: number | null;
    videoViews: number | null;
    profileViews: number | null;
    topCities: string[];
    femalePct: number | null;
    malePct: number | null;
    observedAt: string | null;
  }[];
}

/** Ringkasan status Work Order & Material Request Engineering (100% bebas rupiah). */
export interface EngineeringGraphSummary {
  totalJobs: number;
  openJobs: number;
  overdueJobs: number;
  urgentJobs: number;
  completedJobs: number;
  topDepartments: { department: string; count: number }[];
  totalMaterialRequests: number;
  pendingMaterialRequests: number;
  latestJobDate: string | null;
}

/** Ringkasan prediksi multi-faktor (akurasi WAPE %, arah %, dan pendorong masa depan; 100% bebas nominal rupiah). */
export interface ForecastGraphSummary {
  dataUntil: string;
  forecastFrom: string;
  forecastTo: string;
  horizonDays: number;
  trainedAt: string;
  winnerModel: string;
  overallWapePct: number;
  totalDirectionPct: number | null;
  topFutureDrivers: string[];
  outlets: {
    outletKey: OutletKey | null;
    outletName: string;
    winnerModel: string;
    wapePct: number;
    directionPct: number | null;
    topDrivers: string[];
  }[];
}

export interface KnowledgeGraph {
  generatedAt: string;
  range?: { from: string; to: string; label: string } | null;
  nodes: GraphNode[];
  links: GraphLink[];
  /** Ringkasan keterhubungan simpul dan relasi lintas seluruh modul aplikasi. */
  moduleSummary?: KnowledgeGraphModuleSummary[];
  /** Jumlah relasi langsung lintas data internal (operasional VHP) dan data eksternal pasar. */
  internalExternalBridgeCount?: number;
  /** Sinyal operasional VHP terabstraksi per outlet (tanpa nominal rupiah). */
  internalSignals?: InternalOutletSignalsMap | null;
  /** Sinyal pengaruh promo & event media sosial/situs resmi terhadap penjualan VHP (tanpa nominal rupiah). */
  outletPromoSignals?: OutletPromoImpactSignal[] | null;
  /** Status aliran otomatis VHP Cloud real-time & ringkasan okupansi bebas PII. */
  vhpCloudSync?: VhpCloudLiveSummary | null;
  /** Ringkasan menyeluruh seluruh domain VHP Cloud & Daily Inventory (bebas nominal rupiah & PII). */
  vhpDeepSummary?: VhpDeepOperationalSummary | null;
  /** Status tutup buku & rasio margin/kontribusi P&L VHP (bebas nominal rupiah). */
  pnlSummary?: VhpPnlNonRupiahSummary | null;
  /** Ringkasan performa iklan & reservasi WhatsApp (bebas nominal rupiah). */
  adsAndBookings?: AdsAndBookingsSummary | null;
  /** Ringkasan demografi tamu menginap Kamar & Resort dari VHP Cloud baca-saja (bebas PII & rupiah). */
  guestDemographics?: VhpGuestDemographicsGraphSummary | null;
  /** Ringkasan audiens ekspor TikTok Studio (bebas PII & rupiah). */
  tiktokStudio?: TikTokStudioGraphSummary | null;
  /** Ringkasan status WO & MR Engineering (bebas rupiah). */
  engineeringSummary?: EngineeringGraphSummary | null;
  /** Ringkasan prediksi multi-faktor tanpa nominal rupiah. */
  forecastSummary?: ForecastGraphSummary | null;
}
