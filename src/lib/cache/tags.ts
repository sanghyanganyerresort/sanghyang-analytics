/**
 * Daftar terpusat tag cache, TTL, kelompok invalidasi mutasi, dan header Cache-Control privat
 * untuk Sanghyang Analytics (Next.js 16.4.6 native Data Cache, anggaran $0, tanpa Redis).
 *
 * Setiap tag dibatasi jauh di bawah batas 256 karakter Next.js dan selalu menyertakan `propertyId`
 * untuk data operasional multi-tenant agar tidak pernah bocor lintas properti.
 */

export const CACHE_TAGS = {
  // Operasional VHP, Google Sheets, dan Pengaturan (per properti)
  vhpMeetings: (propertyId: string) => `vhp:meetings:${propertyId}`,
  vhpSales: (propertyId: string) => `vhp:sales:${propertyId}`,
  vhpDashboard: (propertyId: string) => `vhp:dashboard:${propertyId}`,
  vhpSyncState: (propertyId: string) => `vhp:sync-state:${propertyId}`,
  vhpOccupancy: (propertyId: string) => `vhp:occupancy:${propertyId}`,
  vhpResortReport: (propertyId: string) => `vhp:resort-report:${propertyId}`,
  revenueForecast: (propertyId: string) => `vhp:forecast:${propertyId}`,
  sheets: (propertyId: string) => `sheets:${propertyId}`,
  settingsTargets: (propertyId: string) => `settings:targets:${propertyId}`,
  settingsBudgets: (propertyId: string) => `settings:budgets:${propertyId}`,
  settingsRooms: (propertyId: string) => `settings:rooms:${propertyId}`,
  settingsMenuRules: (propertyId: string) => `settings:menu-rules:${propertyId}`,
  userProfiles: (propertyId: string) => `users:profiles:${propertyId}`,
  socialPromos: (propertyId: string) => `marketing:social-promos:${propertyId}`,
  whatsappChats: (propertyId: string) => `marketing:wa-chats:${propertyId}`,
  waBookings: (propertyId: string) => `marketing:wa-bookings:${propertyId}`,
  marketingAds: (propertyId: string) => `marketing:ads:${propertyId}`,
  tiktokAds: (propertyId: string) => `marketing:tiktok-ads:${propertyId}`,

  // Market Intelligence, Knowledge Graph, Media Sosial, dan Jembatan Sinyal Internal
  internalSignals: "mi:internal-signals",
  marketIntelligence: "mi:market-intelligence",
  marketSummary: "mi:summary",
  marketCompetitors: "mi:competitors",
  marketEvidence: "mi:evidence",
  marketOtaDirectory: "mi:ota-directory",
  marketSpecs: "mi:specs",
  marketRoomTypes: "mi:room-types",
  marketMenus: "mi:menus",
  marketSize: "mi:market-size",
  knowledgeGraph: "mi:knowledge-graph",
  marketingSosmed: "mi:marketing-sosmed",
  socialCompare: "mi:social-compare",
  outletPromoMetaIg: "mi-outlet-promo-meta-ig",
  fnbCompare: "mi:fnb-compare",
  marketingGoals: "mi:goals",
  marketingSchedule: (propertyId: string) => `marketing:schedule:${propertyId}`,
  vhpResortDemographics: "vhp:resort-demographics",
} as const;

/** Durasi revalidate Next.js Data Cache (detik). Mutasi selalu memanggil invalidateTags({ expire: 0 }). */
export const CACHE_TTL = {
  vhp: 300,
  revenueForecast: 3600,
  sheets: 300,
  settings: 600,
  marketingAds: 600,
  marketingImpact: 21_600,
  marketIntelligence: 300,
  marketingSosmed: 300,
  adminUsers: 300,
} as const;

/**
 * Header HTTP Cache-Control khusus data privat terotentikasi.
 * JANGAN PERNAH menggunakan `public` atau `s-maxage` pada data operasional atau intelijen pasar privat.
 */
export const PRIVATE_CACHE_CONTROL = {
  standard: "private, max-age=60, stale-while-revalidate=300",
  medium: "private, max-age=120, stale-while-revalidate=300",
  trends: "private, max-age=300, stale-while-revalidate=900",
} as const;

/** Kelompok tag invalidasi per jenis mutasi agar seluruh tampilan hilir langsung segar setelah perubahan. */
export const INVALIDATION_GROUPS = {
  forVhpMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.vhpMeetings(propertyId),
    CACHE_TAGS.vhpSales(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.vhpSyncState(propertyId),
    CACHE_TAGS.vhpOccupancy(propertyId),
    CACHE_TAGS.vhpResortReport(propertyId),
    CACHE_TAGS.revenueForecast(propertyId),
    CACHE_TAGS.sheets(propertyId),
    CACHE_TAGS.socialPromos(propertyId),
    CACHE_TAGS.waBookings(propertyId),
    CACHE_TAGS.marketingAds(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSize,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
    CACHE_TAGS.vhpResortDemographics,
    CACHE_TAGS.marketingSchedule(propertyId),
  ],

  /** Invalidasi saat Receiving/Master/Resep/OUT POS/okupansi VHP memperbarui Daily Inventory / Audit POS / Dasbor tanpa mutasi weekly_meetings. */
  forVhpDailyInventoryMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.sheets(propertyId),
    CACHE_TAGS.vhpSales(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.vhpSyncState(propertyId),
    CACHE_TAGS.vhpOccupancy(propertyId),
    CACHE_TAGS.vhpResortReport(propertyId),
    CACHE_TAGS.vhpResortDemographics,
    CACHE_TAGS.marketingSchedule(propertyId),
    CACHE_TAGS.knowledgeGraph,
  ],

  /** Invalidasi bedah saat hanya status sinkronisasi VHP Cloud berubah tanpa mutasi tabel weekly_*. */
  forVhpSyncStateOnly: (propertyId: string): readonly string[] => [
    CACHE_TAGS.vhpSyncState(propertyId),
    CACHE_TAGS.knowledgeGraph,
  ],

  forForecastMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.revenueForecast(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.knowledgeGraph,
  ],

  forSheetsMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.sheets(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.vhpSyncState(propertyId),
    CACHE_TAGS.vhpOccupancy(propertyId),
    CACHE_TAGS.vhpResortReport(propertyId),
    CACHE_TAGS.vhpResortDemographics,
    CACHE_TAGS.marketingSchedule(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],

  forTargetsMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.settingsTargets(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],

  forBudgetsMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.settingsBudgets(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],

  forRoomsMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.settingsRooms(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],

  forMenuRulesMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.settingsMenuRules(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
  ],

  forSocialPromoMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.socialPromos(propertyId),
    CACHE_TAGS.revenueForecast(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],

  forWhatsappChatMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.whatsappChats(propertyId),
    CACHE_TAGS.waBookings(propertyId),
    CACHE_TAGS.marketingAds(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],

  forWaBookingsMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.waBookings(propertyId),
    CACHE_TAGS.whatsappChats(propertyId),
    CACHE_TAGS.marketingAds(propertyId),
    CACHE_TAGS.vhpDashboard(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],

  forMarketingSosmedMutation: (propertyId?: string): readonly string[] => {
    const pid = propertyId?.trim() || process.env.MARKETING_PROPERTY_ID?.trim() || "";
    return [
      CACHE_TAGS.marketingSosmed,
      CACHE_TAGS.socialCompare,
      CACHE_TAGS.outletPromoMetaIg,
      CACHE_TAGS.internalSignals,
      CACHE_TAGS.marketSummary,
      CACHE_TAGS.knowledgeGraph,
      ...(pid
        ? [
            CACHE_TAGS.socialPromos(pid),
            CACHE_TAGS.revenueForecast(pid),
            CACHE_TAGS.marketingSchedule(pid),
          ]
        : []),
    ];
  },

  forTikTokAdsMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.tiktokAds(propertyId),
    CACHE_TAGS.internalSignals,
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],

  forMarketRefreshMutation: (propertyId?: string): readonly string[] => {
    const pid = propertyId?.trim() || process.env.MARKETING_PROPERTY_ID?.trim() || "";
    return [
      CACHE_TAGS.marketIntelligence,
      CACHE_TAGS.marketSummary,
      CACHE_TAGS.marketCompetitors,
      CACHE_TAGS.marketEvidence,
      CACHE_TAGS.marketOtaDirectory,
      CACHE_TAGS.marketSpecs,
      CACHE_TAGS.marketRoomTypes,
      CACHE_TAGS.marketMenus,
      CACHE_TAGS.marketSize,
      CACHE_TAGS.knowledgeGraph,
      CACHE_TAGS.internalSignals,
      CACHE_TAGS.marketingSosmed,
      CACHE_TAGS.socialCompare,
      CACHE_TAGS.outletPromoMetaIg,
      CACHE_TAGS.marketingGoals,
      CACHE_TAGS.fnbCompare,
      CACHE_TAGS.vhpResortDemographics,
      ...(pid
        ? [
            CACHE_TAGS.vhpMeetings(pid),
            CACHE_TAGS.vhpSales(pid),
            CACHE_TAGS.vhpDashboard(pid),
            CACHE_TAGS.vhpSyncState(pid),
            CACHE_TAGS.vhpOccupancy(pid),
            CACHE_TAGS.vhpResortReport(pid),
            CACHE_TAGS.sheets(pid),
            CACHE_TAGS.revenueForecast(pid),
            CACHE_TAGS.socialPromos(pid),
            CACHE_TAGS.marketingAds(pid),
            CACHE_TAGS.whatsappChats(pid),
            CACHE_TAGS.waBookings(pid),
            CACHE_TAGS.tiktokAds(pid),
            CACHE_TAGS.marketingSchedule(pid),
          ]
        : []),
    ];
  },

  /** Invalidasi menyeluruh lintas seluruh modul operasional VHP, Sheets, Jadwal Marketing, Pasar, & Knowledge Graph. */
  forUnifiedSyncMutation: (propertyId?: string): readonly string[] => {
    const pid =
      propertyId?.trim() ||
      process.env.SHEETS_PROPERTY_ID?.trim() ||
      process.env.MARKETING_PROPERTY_ID?.trim() ||
      "";
    return INVALIDATION_GROUPS.forMarketRefreshMutation(pid || undefined);
  },

  forGoalsMutation: (): readonly string[] => [
    CACHE_TAGS.marketingGoals,
    CACHE_TAGS.knowledgeGraph,
  ],

  forMarketingScheduleMutation: (propertyId: string): readonly string[] => [
    CACHE_TAGS.marketingSchedule(propertyId),
  ],

  forMarketItemOrInsightMutation: (): readonly string[] => [
    CACHE_TAGS.marketSummary,
    CACHE_TAGS.knowledgeGraph,
  ],
} as const;
