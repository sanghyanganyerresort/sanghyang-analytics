import { describe, expect, it } from "vitest";
import {
  ALL_DATA_SHEET_STOCK_STORES,
  ALL_DATA_SHEET_TABS,
  ALL_OUTGOING_NOTIFICATION_EXTRA_USERNAMES,
  MARKETING_SCHEDULE_API_PREFIX,
  MARKETING_SCHEDULE_PATH,
  RESTRICTED_MARKETING_TAB_KEYS,
  allowedDataSheetTabsForUser,
  canAccessDataSheetStore,
  canAccessDataSheetTab,
  canAccessDml,
  canAccessRestrictedMarketing,
  canAccessSettings,
  canEditDataSheets,
  canEditMarketingSchedule,
  canExportMarkedVhpReport,
  canManageDeptMaterialRequest,
  canRequestWorkOrder,
  canPullDataSheets,
  canMutateAppData,
  canTriggerUnifiedSync,
  canViewAllMaterialRequests,
  canViewAllOutgoingNotifications,
  canViewAllWorkOrders,
  canViewDailyMonitor,
  canViewDashboard,
  canViewForecast,
  canViewMarketingSchedule,
  canViewRequesterWorkOrder,
  defaultHomePathForUser,
  departmentLabelForUser,
  formatActorDepartments,
  formatDisplayUsername,
  getUserCapabilities,
  isDashboardOnlyUser,
  isDataSheetsOnlyUser,
  isStrictDataSheetsOnlyUser,
  isExecutivePnlUser,
  isPathAllowedForUser,
  isReadOnlyAllowedPostPath,
  isReadOnlyUser,
  isRestrictedMarketingQuery,
  isRestrictedMarketingTabKey,
  normalizeCapabilityUsername,
  outgoingNotificationStoresForUser,
  STAFF_ACCESS,
  WO_DIVISION_GROUPS,
  woDivisionGroup,
  woPeerUsernames,
} from "./capabilities";

describe("capabilities: kontrol akses terpusat berbasis username", () => {
  it("menormalisasi username dan email akun aplikasi tanpa menerima domain eksternal", () => {
    expect(normalizeCapabilityUsername("farras")).toBe("farras");
    expect(normalizeCapabilityUsername("  Farras ")).toBe("farras");
    expect(normalizeCapabilityUsername("farras@sanghyang-analytics.local")).toBe("farras");
    expect(normalizeCapabilityUsername("FARRAS@SANGHYANG-ANALYTICS.LOCAL")).toBe("farras");
    expect(normalizeCapabilityUsername("devita@sanghyang-analytics.local")).toBe("devita");
    expect(normalizeCapabilityUsername("gm")).toBe("gm");
    expect(normalizeCapabilityUsername("GM")).toBe("gm");
    expect(normalizeCapabilityUsername("gm@sanghyang-analytics.local")).toBe("gm");
    expect(normalizeCapabilityUsername("Direksi")).toBe("direksi");
    expect(normalizeCapabilityUsername("direksi@sanghyang-analytics.local")).toBe("direksi");
    expect(normalizeCapabilityUsername("gm@gmail.com")).toBe("gm@gmail.com");
    expect(normalizeCapabilityUsername("demon@gmail.com")).toBe("demon");
    expect(normalizeCapabilityUsername("farras@gmail.com")).toBe("farras@gmail.com");
    expect(normalizeCapabilityUsername("")).toBe("");
    expect(normalizeCapabilityUsername(null)).toBe("");
    expect(normalizeCapabilityUsername(undefined)).toBe("");
  });

  it("membuka Marketing penuh dan Forecast untuk username farras", () => {
    for (const allowed of ["farras", "  Farras ", "farras@sanghyang-analytics.local", "FARRAS@SANGHYANG-ANALYTICS.LOCAL"]) {
      const caps = getUserCapabilities(allowed);
      expect(caps, allowed).toEqual({
        username: "farras",
        isReadOnly: false,
        isExecutivePnlDashboard: false,
        dashboardOnly: false,
        canMutate: true,
        canAccessSettings: true,
        canAccessRestrictedMarketing: true,
        canViewForecast: true,
        dataSheetsOnly: false,
        strictDataSheetsOnly: false,
        canEditDataSheets: true,
        allowedDataSheetTabs: ALL_DATA_SHEET_TABS,
        defaultHomePath: "/",
        accessTier: "developer",
        canViewDashboard: true,
        canViewDailyMonitor: true,
        canAccessDailyInventory: true,
        canRequestWo: true,
        canViewMarketingSchedule: true,
        canEditMarketingSchedule: true,
      });
      expect(isReadOnlyUser(allowed), allowed).toBe(false);
      expect(canMutateAppData(allowed), allowed).toBe(true);
      expect(canAccessSettings(allowed), allowed).toBe(true);
      expect(canAccessRestrictedMarketing(allowed), allowed).toBe(true);
      expect(canViewForecast(allowed), allowed).toBe(true);
      expect(canEditDataSheets(allowed), allowed).toBe(true);
      expect(isDataSheetsOnlyUser(allowed), allowed).toBe(false);
    }
  });

  it("menyamakan tab Marketing demon dan fadil dengan farras tanpa membuka Forecast Dasbor; fadil hanya Marketing", () => {
    for (const id of ["demon", "  Demon ", "demon@gmail.com", "DEMON@GMAIL.COM"]) {
      const caps = getUserCapabilities(id);
      expect(caps, id).toEqual({
        username: "demon",
        isReadOnly: false,
        isExecutivePnlDashboard: false,
        dashboardOnly: false,
        canMutate: true,
        canAccessSettings: true,
        canAccessRestrictedMarketing: true,
        canViewForecast: false,
        dataSheetsOnly: false,
        strictDataSheetsOnly: false,
        canEditDataSheets: true,
        allowedDataSheetTabs: ALL_DATA_SHEET_TABS,
        defaultHomePath: "/",
        accessTier: "developer",
        canViewDashboard: true,
        canViewDailyMonitor: true,
        canAccessDailyInventory: true,
        canRequestWo: true,
        canViewMarketingSchedule: true,
        canEditMarketingSchedule: true,
      });
      expect(isReadOnlyUser(id), id).toBe(false);
      expect(canMutateAppData(id), id).toBe(true);
      expect(canAccessSettings(id), id).toBe(true);
      expect(canAccessRestrictedMarketing(id), id).toBe(true);
      expect(canViewForecast(id), id).toBe(false);
    }

    for (const id of ["fadil", "  Fadil ", "fadil@sanghyang-analytics.local", "FADIL@SANGHYANG-ANALYTICS.LOCAL"]) {
      const caps = getUserCapabilities(id);
      expect(caps, id).toEqual({
        username: "fadil",
        isReadOnly: false,
        isExecutivePnlDashboard: false,
        dashboardOnly: false,
        canMutate: true,
        canAccessSettings: false,
        canAccessRestrictedMarketing: true,
        canViewForecast: false,
        dataSheetsOnly: false,
        strictDataSheetsOnly: false,
        canEditDataSheets: false,
        allowedDataSheetTabs: [],
        defaultHomePath: "/",
        accessTier: "marketing",
        canViewDashboard: true,
        canViewDailyMonitor: false,
        canAccessDailyInventory: false,
        canRequestWo: false,
        canViewMarketingSchedule: true,
        canEditMarketingSchedule: true,
      });
      expect(isReadOnlyUser(id), id).toBe(false);
      expect(canMutateAppData(id), id).toBe(true);
      expect(canAccessSettings(id), id).toBe(false);
      expect(canAccessRestrictedMarketing(id), id).toBe(true);
      expect(canViewForecast(id), id).toBe(false);
      expect(canEditDataSheets(id), id).toBe(false);
    }
  });

  it("membuka akses edit Data Sheets (ikon pensil) khusus untuk awi, trian, hera, amy, demon, dan farras", () => {
    for (const editor of [
      "awi",
      "awi@sanghyang-analytics.local",
      "trian",
      "trian@sanghyang-analytics.local",
      "hera",
      "hera@sanghyang-analytics.local",
      "amy",
      "amy@sanghyang-analytics.local",
      "demon",
      "demon@gmail.com",
      "farras",
      "farras@sanghyang-analytics.local",
    ]) {
      expect(canEditDataSheets(editor), editor).toBe(true);
      expect(isDataSheetsOnlyUser(editor), editor).toBe(false);
      expect(allowedDataSheetTabsForUser(editor), editor).toEqual(ALL_DATA_SHEET_TABS);
    }

    for (const nonEditor of [
      "kukuh",
      "kukuh@sanghyang-analytics.local",
      "devita",
      "devita@sanghyang-analytics.local",
      "farhan",
      "gita",
      "fadil",
      "fadil@sanghyang-analytics.local",
      "staf_baru",
      "trian@gmail.com",
      "",
      null,
      undefined,
    ]) {
      expect(canEditDataSheets(nonEditor), String(nonEditor)).toBe(false);
    }
  });

  it("membatasi akun devita khusus ke /data-sheets untuk tab HK, Laundry, dan Engineering tanpa akses edit maupun rute lain", () => {
    for (const id of ["devita", "  Devita ", "devita@sanghyang-analytics.local"]) {
      const caps = getUserCapabilities(id);
      expect(caps, id).toEqual({
        username: "devita",
        isReadOnly: false,
        isExecutivePnlDashboard: false,
        dashboardOnly: false,
        canMutate: true,
        canAccessSettings: false,
        canAccessRestrictedMarketing: false,
        canViewForecast: false,
        dataSheetsOnly: true,
        strictDataSheetsOnly: false,
        canEditDataSheets: false,
        allowedDataSheetTabs: ["hk", "laundry", "eng"],
        defaultHomePath: "/data-sheets",
        accessTier: "engineering",
        canViewDashboard: false,
        canViewDailyMonitor: false,
        canAccessDailyInventory: true,
        canRequestWo: true,
        canViewMarketingSchedule: true,
        canEditMarketingSchedule: true,
      });
      expect(isReadOnlyUser(id), id).toBe(false);
      expect(canMutateAppData(id), id).toBe(true);
      expect(canAccessSettings(id), id).toBe(false);
      expect(isDataSheetsOnlyUser(id), id).toBe(true);
      expect(defaultHomePathForUser(id), id).toBe("/data-sheets");
      expect(canAccessDataSheetTab(id, "hk"), id).toBe(true);
      expect(canAccessDataSheetTab(id, "eng"), id).toBe(true);
      expect(canAccessDataSheetStore(id, "hk"), id).toBe(true);
      expect(canAccessDataSheetStore(id, "eng"), id).toBe(true);
      expect(canAccessDataSheetStore(id, "laundry"), id).toBe(true);
      expect(canAccessDataSheetTab(id, "main"), id).toBe(false);
      expect(canAccessDataSheetTab(id, "bev"), id).toBe(false);
      expect(canAccessDataSheetTab(id, "dml"), id).toBe(false);
      expect(canAccessDataSheetStore(id, "main"), id).toBe(false);
      expect(canAccessDataSheetStore(id, "bev"), id).toBe(false);
      expect(canAccessDml(id), id).toBe(false);

      expect(isPathAllowedForUser(id, "/data-sheets"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/pengaturan"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/login"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/api/health"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/api/health/ready"), id).toBe(true);
      // Devita is also the Engineering account (owner, 5 Dec 2026); the page checks Engineering access itself.
      expect(isPathAllowedForUser(id, "/engineering"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/engineering/baru"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/cetak/engineering/mr/abc"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/api/engineering/photo/11111111-1111-4111-8111-111111111111/before"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/engineeringx"), id).toBe(false);

      for (const blockedPath of [
        "/",
        "/upload-mingguan",
        "/laporan-resort",
        "/laporan-resort/lihat",
        "/marketing",
        "/marketing/laporan",
        "/riwayat",
        "/knowledge-graph",
        "/api/market-intelligence/summary",
        "/api/export-meeting",
        "/api/knowledge-graph",
      ]) {
        expect(isPathAllowedForUser(id, blockedPath), `${id} ${blockedPath}`).toBe(false);
      }
    }

    expect(isPathAllowedForUser("trian", "/")).toBe(true);
    expect(isPathAllowedForUser("awi", "/marketing")).toBe(true);
    expect(isPathAllowedForUser("staf_baru", "/marketing")).toBe(true);
    expect(defaultHomePathForUser("trian")).toBe("/");
  });

  it("menetapkan gm sebagai akun baca-saja penuh dengan Dashboard standar identik awi (Ringkasan/Revenue/Purchase/Inventory + Unduh laporan, tanpa Forecast/Marked PDF) dan direksi sebagai satu-satunya akun Direksi khusus Dashboard P&L + Pengaturan", () => {
    const gmInputs = ["gm", "GM", "  Gm ", "gm@sanghyang-analytics.local", "GM@SANGHYANG-ANALYTICS.LOCAL"];

    for (const raw of gmInputs) {
      const caps = getUserCapabilities(raw);
      expect(caps, raw).toEqual({
        username: "gm",
        isReadOnly: true,
        isExecutivePnlDashboard: false,
        dashboardOnly: false,
        canMutate: false,
        canAccessSettings: false,
        canAccessRestrictedMarketing: true,
        canViewForecast: false,
        dataSheetsOnly: false,
        strictDataSheetsOnly: false,
        canEditDataSheets: false,
        allowedDataSheetTabs: ALL_DATA_SHEET_TABS,
        defaultHomePath: "/",
        accessTier: "read_only",
        canViewDashboard: true,
        canViewDailyMonitor: true,
        canAccessDailyInventory: true,
        canRequestWo: false,
        canViewMarketingSchedule: true,
        canEditMarketingSchedule: false,
      });
      expect(isReadOnlyUser(raw), raw).toBe(true);
      expect(isDashboardOnlyUser(raw), raw).toBe(false);
      expect(isExecutivePnlUser(raw), raw).toBe(false);
      expect(canViewDashboard(raw), raw).toBe(true);
      expect(canViewDailyMonitor(raw), raw).toBe(true);
      expect(canMutateAppData(raw), raw).toBe(false);
      expect(canAccessSettings(raw), raw).toBe(false);
      expect(canAccessRestrictedMarketing(raw), raw).toBe(true);
      expect(canExportMarkedVhpReport(raw), raw).toBe(false);
      expect(canViewForecast(raw), raw).toBe(false);
      expect(canEditDataSheets(raw), raw).toBe(false);
      expect(isDataSheetsOnlyUser(raw), raw).toBe(false);
      expect(defaultHomePathForUser(raw), raw).toBe("/");
      expect(allowedDataSheetTabsForUser(raw), raw).toEqual(ALL_DATA_SHEET_TABS);
      expect(canAccessDml(raw), raw).toBe(true);

      // Rute tertutup bagi GM (ekspor PDF Marked VHP khusus Direksi/farras serta formulir buat WO/MR baru tetap diblokir baca-saja)
      for (const blockedPath of [
        "/api/dashboard/export-vhp-pdf",
        "/engineering/baru",
        "/engineering/baru/wo",
        "/engineering/mr/baru",
      ]) {
        expect(isPathAllowedForUser(raw, blockedPath), `${raw} ${blockedPath}`).toBe(false);
      }

      // Dashboard (/), Pantauan Harian, Marketing, Data Sheets, Pengaturan (ubah sandi), Riwayat WO & MR terbuka bagi GM
      for (const allowedPath of [
        "/",
        "/pantauan-harian",
        "/pengaturan",
        "/laporan-resort",
        "/riwayat",
        "/data-sheets",
        "/engineering",
        "/engineering/saya",
        "/engineering/mr",
        "/engineering/job-123",
        "/cetak/engineering/mr/abc",
        "/marketing",
        "/marketing/laporan",
        "/marketing/sanghyang",
        "/knowledge-graph",
        "/api/market-intelligence/summary",
        "/api/export-meeting",
        "/api/knowledge-graph",
      ]) {
        expect(isPathAllowedForUser(raw, allowedPath), `${raw} ${allowedPath}`).toBe(true);
      }
    }

    const direksiInputs: Array<{ raw: string; expected: "direksi" }> = [
      { raw: "direksi", expected: "direksi" },
      { raw: "Direksi", expected: "direksi" },
      { raw: "  DIREKSI ", expected: "direksi" },
      { raw: "direksi@sanghyang-analytics.local", expected: "direksi" },
      { raw: "DIREKSI@SANGHYANG-ANALYTICS.LOCAL", expected: "direksi" },
    ];

    for (const { raw, expected } of direksiInputs) {
      const caps = getUserCapabilities(raw);
      expect(caps, raw).toEqual({
        username: expected,
        isReadOnly: true,
        isExecutivePnlDashboard: true,
        dashboardOnly: true,
        canMutate: false,
        canAccessSettings: false,
        canAccessRestrictedMarketing: false,
        canViewForecast: false,
        dataSheetsOnly: false,
        strictDataSheetsOnly: false,
        canEditDataSheets: false,
        allowedDataSheetTabs: [],
        defaultHomePath: "/",
        accessTier: "read_only",
        canViewDashboard: true,
        canViewDailyMonitor: false,
        canAccessDailyInventory: false,
        canRequestWo: false,
        canViewMarketingSchedule: false,
        canEditMarketingSchedule: false,
      });
      expect(isReadOnlyUser(raw), raw).toBe(true);
      expect(isDashboardOnlyUser(raw), raw).toBe(true);
      expect(canViewDashboard(raw), raw).toBe(true);
      expect(isExecutivePnlUser(raw), raw).toBe(true);
      expect(canExportMarkedVhpReport(raw), raw).toBe(true);
      expect(canMutateAppData(raw), raw).toBe(false);
      expect(canAccessSettings(raw), raw).toBe(false);
      expect(canAccessRestrictedMarketing(raw), raw).toBe(false);
      expect(canViewForecast(raw), raw).toBe(false);
      expect(canEditDataSheets(raw), raw).toBe(false);
      expect(isDataSheetsOnlyUser(raw), raw).toBe(false);
      expect(defaultHomePathForUser(raw), raw).toBe("/");
      expect(allowedDataSheetTabsForUser(raw), raw).toEqual([]);
      expect(canAccessDataSheetTab(raw, "hk"), raw).toBe(false);
      expect(canAccessDml(raw), raw).toBe(false);

      // Rute yang diizinkan khusus Direksi: Dashboard (/), Pengaturan, Login, Health, Export VHP PDF
      for (const allowedPath of [
        "/",
        "/pengaturan",
        "/pengaturan/sub",
        "/login",
        "/api/health",
        "/api/health/ready",
        "/api/dashboard/export-vhp-pdf",
      ]) {
        expect(isPathAllowedForUser(raw, allowedPath), `${raw} ALLOW ${allowedPath}`).toBe(true);
      }

      // Seluruh rute lainnya WAJIB ditolak
      for (const blockedPath of [
        "/data-sheets",
        "/data-sheets/hk",
        "/laporan-resort",
        "/laporan-resort/lihat",
        "/riwayat",
        "/engineering",
        "/engineering/baru",
        "/engineering/saya",
        "/engineering/job-123",
        "/cetak/engineering/mr/abc",
        "/marketing",
        "/marketing/laporan",
        "/marketing/sanghyang",
        "/knowledge-graph",
        "/pengaturanx",
        "/api/market-intelligence/summary",
        "/api/market-intelligence/export-pdf",
        "/api/export-meeting",
        "/api/knowledge-graph",
        "/api/competitors",
        "/api/engineering/photo/11111111-1111-4111-8111-111111111111/before",
        "/api/dashboard/export-vhp-pdf/extra",
        "/api/dashboard/other",
      ]) {
        expect(isPathAllowedForUser(raw, blockedPath), `${raw} BLOCK ${blockedPath}`).toBe(false);
      }
    }

    // Email eksternal gm/direksi tidak diperlakukan sebagai akun baca-saja atau dashboardOnly aplikasi
    for (const external of ["gm@gmail.com", "direksi@gmail.com", "direksi@evil.com"]) {
      expect(isReadOnlyUser(external), external).toBe(false);
      expect(isDashboardOnlyUser(external), external).toBe(false);
      expect(canAccessRestrictedMarketing(external), external).toBe(false);
      expect(canViewForecast(external), external).toBe(false);
    }

    // Override DASHBOARD_ONLY_USERNAMES lewat env
    const dashOnlyEnv = { DASHBOARD_ONLY_USERNAMES: "direksi,komisaris" };
    expect(isDashboardOnlyUser("komisaris", dashOnlyEnv)).toBe(true);
    expect(isReadOnlyUser("komisaris", dashOnlyEnv)).toBe(true);
    expect(canExportMarkedVhpReport("komisaris", dashOnlyEnv)).toBe(true);
    expect(canAccessRestrictedMarketing("komisaris", dashOnlyEnv)).toBe(false);
    expect(allowedDataSheetTabsForUser("komisaris", dashOnlyEnv)).toEqual([]);
    expect(isPathAllowedForUser("komisaris", "/", dashOnlyEnv)).toBe(true);
    expect(isPathAllowedForUser("komisaris", "/pengaturan", dashOnlyEnv)).toBe(true);
    expect(isPathAllowedForUser("komisaris", "/marketing", dashOnlyEnv)).toBe(false);

    // Hanya POST /api/market-intelligence/export-pdf yang dikecualikan untuk akun read-only non-dashboardOnly
    expect(isReadOnlyAllowedPostPath("/api/market-intelligence/export-pdf")).toBe(true);
    for (const blockedPost of [
      "/api/competitors",
      "/api/admin/scraping",
      "/api/market-intelligence/goals",
      "/api/market-intelligence/generate-content",
      "/api/market-intelligence/insights",
      "/api/market-intelligence/refresh",
      "/api/marketing-sosmed/browser-sync",
      "/marketing/laporan",
    ]) {
      expect(isReadOnlyAllowedPostPath(blockedPost), blockedPost).toBe(false);
    }

    // Akun non-read-only dan sesi kosong (fail-closed)
    for (const regular of ["farras", "demon", "fadil", "awi", "trian", "devita"]) {
      expect(isReadOnlyUser(regular), regular).toBe(false);
      expect(isDashboardOnlyUser(regular), regular).toBe(false);
      expect(isExecutivePnlUser(regular), regular).toBe(false);
      expect(canMutateAppData(regular), regular).toBe(true);
    }
    for (const roUser of ["gm", "direksi", "gm@sanghyang-analytics.local", "direksi@sanghyang-analytics.local"]) {
      expect(isReadOnlyUser(roUser), roUser).toBe(true);
    }
    for (const execUser of ["direksi", "direksi@sanghyang-analytics.local"]) {
      expect(isExecutivePnlUser(execUser), execUser).toBe(true);
    }
    expect(isExecutivePnlUser("gm")).toBe(false);
    expect(isExecutivePnlUser("owner")).toBe(false);
    expect(isReadOnlyUser("owner")).toBe(false);
    expect(isDashboardOnlyUser("owner")).toBe(false);
    expect(formatDisplayUsername("gm")).toBe("GM");
    expect(formatDisplayUsername("direksi")).toBe("Direksi");
    expect(formatDisplayUsername("owner")).toBe("owner");
    expect(formatDisplayUsername("farras")).toBe("farras");
    for (const empty of ["", "   ", null, undefined]) {
      expect(isReadOnlyUser(empty), String(empty)).toBe(false);
      expect(isDashboardOnlyUser(empty), String(empty)).toBe(false);
      expect(canViewDashboard(empty), String(empty)).toBe(false);
      expect(canExportMarkedVhpReport(empty), String(empty)).toBe(false);
      expect(canMutateAppData(empty), String(empty)).toBe(false);
      expect(canAccessSettings(empty), String(empty)).toBe(false);
    }

    // Override READ_ONLY_USERNAMES lewat env selalu mendominasi hak mutasi/Forecast/Pengaturan
    const readOnlyOverrideEnv = { READ_ONLY_USERNAMES: "gm,direksi,farras" };
    expect(isReadOnlyUser("farras", readOnlyOverrideEnv)).toBe(true);
    expect(isDashboardOnlyUser("farras", readOnlyOverrideEnv)).toBe(false);
    expect(canMutateAppData("farras", readOnlyOverrideEnv)).toBe(false);
    expect(canAccessSettings("farras", readOnlyOverrideEnv)).toBe(false);
    expect(canViewForecast("farras", readOnlyOverrideEnv)).toBe(false);
    expect(canEditDataSheets("farras", readOnlyOverrideEnv)).toBe(false);
    expect(canAccessRestrictedMarketing("farras", readOnlyOverrideEnv)).toBe(true);
  });

  it("menutup akses fitur terbatas untuk akun departemen, Engineering, staf tak tercantum, email luar, dan sesi kosong (fail-closed)", () => {
    const deniedInputs = [
      "staf_baru",
      "staf_baru@sanghyang-analytics.local",
      "gita",
      "farhan",
      "devita",
      "devita@sanghyang-analytics.local",
      "farras@gmail.com",
      "farras@evil.com",
      "demon@evil.com",
      "fadil@gmail.com",
      "farras2",
      "",
      "   ",
      null,
      undefined,
    ];

    for (const user of deniedInputs) {
      const caps = getUserCapabilities(user);
      expect(caps.canAccessRestrictedMarketing, String(user)).toBe(false);
      expect(caps.canViewForecast, String(user)).toBe(false);
      expect(canAccessRestrictedMarketing(user), String(user)).toBe(false);
      expect(canViewForecast(user), String(user)).toBe(false);
    }
  });

  it("mengidentifikasi tepat 4 kunci tab Marketing terbatas", () => {
    expect([...RESTRICTED_MARKETING_TAB_KEYS].sort()).toEqual([
      "iklan",
      "insight:berita",
      "insight:kompetitor",
      "strategy",
    ]);

    expect(isRestrictedMarketingTabKey("insight:kompetitor")).toBe(true);
    expect(isRestrictedMarketingTabKey("insight:berita")).toBe(true);
    expect(isRestrictedMarketingTabKey("iklan")).toBe(true);
    expect(isRestrictedMarketingTabKey("strategy")).toBe(true);

    expect(isRestrictedMarketingTabKey("insight:ringkasan")).toBe(false);
    expect(isRestrictedMarketingTabKey("insight:kata-tamu")).toBe(false);
    expect(isRestrictedMarketingTabKey("insight:harga")).toBe(false);
    expect(isRestrictedMarketingTabKey("insight:promo")).toBe(false);
    expect(isRestrictedMarketingTabKey("media-sosial")).toBe(false);
  });

  it("mendeteksi seluruh pola query URL Marketing terbatas termasuk ?tab=*, ?lihat=*, dan tautan lama", () => {
    const restrictedQueries = [
      { tab: "kompetitor" },
      { tab: "berita" },
      { tab: "iklan" },
      { tab: "strategy" },
      { tab: "langkah" },
      { bagian: "insight-pasar", lihat: "kompetitor" },
      { bagian: "insight-pasar", lihat: "berita" },
      { bagian: "insight-pasar", lihat: "langkah" },
      { lihat: "kompetitor" },
      { lihat: "berita" },
      { bagian: "iklan" },
      { bagian: "iklan", lihat: "google" },
      { bagian: "iklan", lihat: "tiktok" },
      { bagian: "google" },
      { bagian: "tiktok" },
      { bagian: "meta" },
      { bagian: "strategy" },
      { bagian: "strategy", outlet: "resort" },
      { bagian: "insight-pasar", lihat: "ringkasan", tab: "kompetitor" },
      { bagian: "media-sosial", tab: "berita" },
      { bagian: "media-sosial", tab: "iklan" },
      { bagian: "media-sosial", tab: "strategy" },
    ];

    for (const q of restrictedQueries) {
      expect(isRestrictedMarketingQuery(q), JSON.stringify(q)).toBe(true);
    }

    const allowedQueries = [
      {},
      { bagian: "insight-pasar" },
      { bagian: "insight-pasar", lihat: "ringkasan" },
      { bagian: "insight-pasar", lihat: "kata-tamu" },
      { bagian: "insight-pasar", lihat: "harga" },
      { bagian: "insight-pasar", lihat: "promo" },
      { bagian: "insight-pasar", lihat: "sosmed", outlet: "resort" },
      { bagian: "media-sosial" },
      { bagian: "media-sosial", lihat: "resort", tab: "akun" },
      { bagian: "media-sosial", lihat: "resort", tab: "kompetitor" },
      { bagian: "sosmed" },
    ];

    for (const q of allowedQueries) {
      expect(isRestrictedMarketingQuery(q), JSON.stringify(q)).toBe(false);
    }
  });

  it("aman terhadap prototype pollution pada STAFF_ACCESS dan menghormati override env secara aman", () => {
    for (const protoName of ["toString", "constructor", "__proto__", "valueOf", "hasOwnProperty"]) {
      const caps = getUserCapabilities(protoName);
      expect(Array.isArray(caps.allowedDataSheetTabs), protoName).toBe(true);
      expect(caps.allowedDataSheetTabs, protoName).toEqual(ALL_DATA_SHEET_TABS);
      expect(canAccessDataSheetTab(protoName, "hk"), protoName).toBe(true);
      expect(canAccessDataSheetTab(protoName, "unknown"), protoName).toBe(false);
    }

    // Override env eksplisit (terpisah antara FULL_ACCESS_USERNAMES & MARKETING_FULL_ACCESS_USERNAMES)
    const customEnv = {
      FULL_ACCESS_USERNAMES: "trian",
      MARKETING_FULL_ACCESS_USERNAMES: "trian,awi",
      DATA_SHEETS_ONLY_USERNAMES: "devita,audit_eng",
      DATA_SHEETS_EDIT_USERNAMES: "farras",
    };
    expect(canViewForecast("trian", customEnv)).toBe(true);
    expect(canViewForecast("farras", customEnv)).toBe(false);
    expect(canViewForecast("awi", customEnv)).toBe(false);
    expect(canAccessRestrictedMarketing("trian", customEnv)).toBe(true);
    expect(canAccessRestrictedMarketing("awi", customEnv)).toBe(true);
    expect(canAccessRestrictedMarketing("farras", customEnv)).toBe(false);
    expect(canAccessRestrictedMarketing("demon", customEnv)).toBe(false);
    expect(canAccessRestrictedMarketing("fadil", customEnv)).toBe(false);
    expect(isDataSheetsOnlyUser("audit_eng", customEnv)).toBe(true);
    expect(canEditDataSheets("trian", customEnv)).toBe(false);
    expect(canEditDataSheets("farras", customEnv)).toBe(true);

    // Override FULL_ACCESS_USERNAMES="farras" tidak memutus akses Marketing bawaan demon & fadil
    const fullOnlyEnv = { FULL_ACCESS_USERNAMES: "farras" };
    expect(canAccessRestrictedMarketing("demon", fullOnlyEnv)).toBe(true);
    expect(canAccessRestrictedMarketing("fadil", fullOnlyEnv)).toBe(true);
    expect(canViewForecast("demon", fullOnlyEnv)).toBe(false);
    expect(canViewForecast("fadil", fullOnlyEnv)).toBe(false);
    expect(canViewForecast("farras", fullOnlyEnv)).toBe(true);

    // Env kosong/spasi jatuh balik aman ke daftar bawaan
    const blankEnv = {
      FULL_ACCESS_USERNAMES: "   ",
      MARKETING_FULL_ACCESS_USERNAMES: " , ",
      DATA_SHEETS_ONLY_USERNAMES: "",
      DATA_SHEETS_EDIT_USERNAMES: " , ",
    };
    expect(canAccessRestrictedMarketing("farras", blankEnv)).toBe(true);
    expect(canAccessRestrictedMarketing("demon", blankEnv)).toBe(true);
    expect(canAccessRestrictedMarketing("fadil", blankEnv)).toBe(true);
    expect(canAccessRestrictedMarketing("awi", blankEnv)).toBe(true);
    expect(canAccessRestrictedMarketing("staf_baru", blankEnv)).toBe(false);
    expect(canViewForecast("farras", blankEnv)).toBe(true);
    expect(canViewForecast("demon", blankEnv)).toBe(false);
    expect(canViewForecast("fadil", blankEnv)).toBe(false);
    expect(isDataSheetsOnlyUser("devita", blankEnv)).toBe(true);
    expect(canEditDataSheets("trian", blankEnv)).toBe(true);

    // Fallback ke process.env saat parameter env tidak diteruskan
    const prevMkt = process.env.MARKETING_FULL_ACCESS_USERNAMES;
    try {
      process.env.MARKETING_FULL_ACCESS_USERNAMES = "farras,staf_baru";
      expect(canAccessRestrictedMarketing("staf_baru")).toBe(true);
      expect(canAccessRestrictedMarketing("awi")).toBe(false);
      expect(canViewForecast("staf_baru")).toBe(false);
    } finally {
      if (prevMkt === undefined) delete process.env.MARKETING_FULL_ACCESS_USERNAMES;
      else process.env.MARKETING_FULL_ACCESS_USERNAMES = prevMkt;
    }
  });
});

describe("permintaan WO untuk semua akun kecuali baca-saja (pemilik, 10 Des 2026)", () => {
  it("membuka formulir WO dan Riwayat WO untuk staf, admin, dan akun Daily-Inventory-saja", () => {
    for (const id of ["awi", "trian", "farras", "demon", "devita", "devita@sanghyang-analytics.local", "farhan", "gita", "staf_baru"]) {
      expect(isPathAllowedForUser(id, "/engineering/baru"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/engineering/saya"), id).toBe(true);
      expect(isReadOnlyUser(id), id).toBe(false);
    }
  });

  it("tetap menutup formulir WO bagi gm dan direksi; membuka Riwayat WO baca-saja khusus gm", () => {
    for (const id of ["gm", "GM", "gm@sanghyang-analytics.local"]) {
      expect(isReadOnlyUser(id), id).toBe(true);
      expect(isPathAllowedForUser(id, "/engineering/baru"), id).toBe(false);
      expect(isPathAllowedForUser(id, "/engineering/saya"), id).toBe(true);
    }
    for (const id of ["direksi", "Direksi", "direksi@sanghyang-analytics.local"]) {
      expect(isReadOnlyUser(id), id).toBe(true);
      expect(isPathAllowedForUser(id, "/engineering/baru"), id).toBe(false);
      expect(isPathAllowedForUser(id, "/engineering/saya"), id).toBe(false);
      expect(isPathAllowedForUser(id, "/engineering/baru?jenis=wo".split("?")[0]), id).toBe(false);
    }
  });
});

describe("visibilitas WO sedivisi dan pemantauan penuh Pak Trian + GM (pemilik, 14 Des 2026)", () => {
  it("mengelompokkan rekan 1 divisi untuk saling melihat WO dan membiarkan departemen tunggal berdiri sendiri", () => {
    expect(Object.keys(WO_DIVISION_GROUPS).sort()).toEqual(["bistro_banquet", "dbc", "eng", "kitchen", "sg", "spa"]);

    expect(woDivisionGroup("gita")).toBe("kitchen");
    expect(woDivisionGroup("  Dian ")).toBe("kitchen");
    expect(woPeerUsernames("gita")).toEqual(["gita", "dian"]);
    expect(woPeerUsernames("dian@sanghyang-analytics.local")).toEqual(["gita", "dian"]);

    expect(woDivisionGroup("rahadika")).toBe("sg");
    expect(woDivisionGroup("ajo")).toBe("sg");
    expect(woDivisionGroup("ridwan@sanghyang-analytics.local")).toBe("sg");
    expect(woPeerUsernames("ridwan")).toEqual(["rahadika", "ajo", "ridwan"]);

    expect(woPeerUsernames("vino")).toEqual(["vino", "fadli"]);
    expect(woPeerUsernames("dewa")).toEqual(["lantita", "dewa"]);
    expect(woPeerUsernames("meli")).toEqual(["meli", "romi"]);
    expect(woPeerUsernames("farhan")).toEqual(["farhan", "devita"]);
    expect(woPeerUsernames("devita")).toEqual(["farhan", "devita"]);

    for (const single of ["supomo", "yudi", "andri", "fo", "liani", "friska", "fela", "awi", "staf_baru"]) {
      expect(woDivisionGroup(single), single).toBeNull();
      expect(woPeerUsernames(single), single).toEqual([single]);
    }
    for (const empty of ["", "   ", null, undefined]) {
      expect(woDivisionGroup(empty), String(empty)).toBeNull();
      expect(woPeerUsernames(empty), String(empty)).toEqual([]);
    }
  });

  it("canViewRequesterWorkOrder mengizinkan diri sendiri atau rekan 1 divisi dan menolak lintas divisi, fadil, serta Direksi", () => {
    expect(canViewRequesterWorkOrder("dian", "gita")).toBe(true);
    expect(canViewRequesterWorkOrder("gita", "dian")).toBe(true);
    expect(canViewRequesterWorkOrder("ridwan", "ajo")).toBe(true);
    expect(canViewRequesterWorkOrder("ajo", "rahadika")).toBe(true);
    expect(canViewRequesterWorkOrder("fadli", "vino")).toBe(true);
    expect(canViewRequesterWorkOrder("dewa", "lantita")).toBe(true);
    expect(canViewRequesterWorkOrder("romi", "meli")).toBe(true);
    expect(canViewRequesterWorkOrder("farhan", "devita")).toBe(true);
    expect(canViewRequesterWorkOrder("yudi", "yudi")).toBe(true);
    expect(canViewRequesterWorkOrder("awi", "awi")).toBe(true);

    // Lintas divisi tetap tertutup
    expect(canViewRequesterWorkOrder("dian", "vino")).toBe(false);
    expect(canViewRequesterWorkOrder("gita", "rahadika")).toBe(false);
    expect(canViewRequesterWorkOrder("meli", "dewa")).toBe(false);
    expect(canViewRequesterWorkOrder("farhan", "gita")).toBe(false);
    expect(canViewRequesterWorkOrder("awi", "trian")).toBe(false);

    // Akun tanpa hak WO / dashboardOnly / kosong
    for (const blocked of ["fadil", "direksi", "gm", "", null, undefined]) {
      expect(canViewRequesterWorkOrder(blocked, "gita"), String(blocked)).toBe(false);
    }
    expect(canViewRequesterWorkOrder("gita", "")).toBe(false);
  });

  it("canViewAllWorkOrders terbuka untuk Pak Trian, GM, dan developer admin, namun tertutup untuk awi, hera, kukuh, Engineering, departemen, fadil, dan Direksi", () => {
    for (const viewer of ["trian", "Trian", "trian@sanghyang-analytics.local", "gm", "GM", "demon", "farras"]) {
      expect(canViewAllWorkOrders(viewer), viewer).toBe(true);
    }
    for (const nonViewer of ["awi", "hera", "amy", "kukuh", "Kukuh", "kukuh@sanghyang-analytics.local", "farhan", "devita", "gita", "dian", "rahadika", "fadil", "direksi", "staf_baru", "", null, undefined]) {
      expect(canViewAllWorkOrders(nonViewer), String(nonViewer)).toBe(false);
    }
  });

  it("canViewAllMaterialRequests terbuka untuk trian, awi, gm, hera, demon, dan farras, serta tertutup untuk amy, kukuh, departemen lain, fadil, dan Direksi", () => {
    for (const viewer of ["trian", "awi", "gm", "GM", "hera", "Hera", "demon", "farras"]) {
      expect(canViewAllMaterialRequests(viewer), viewer).toBe(true);
    }
    for (const nonViewer of ["amy", "Amy", "amy@sanghyang-analytics.local", "kukuh", "Kukuh", "kukuh@sanghyang-analytics.local", "gita", "dian", "vino", "farhan", "devita", "fadil", "direksi", "staf_baru", "", null, undefined]) {
      expect(canViewAllMaterialRequests(nonViewer), String(nonViewer)).toBe(false);
    }
  });
});

describe("peta akses staf yang disetujui pemilik (11 Des 2026)", () => {
  const DEPARTMENT_STORES: Record<string, string[]> = {
    gita: ["kitchen"],
    dian: ["kitchen"],
    rahadika: ["sg_food", "sg_bev"],
    ajo: ["sg_bev"],
    ridwan: ["sg_food"],
    supomo: ["bar"],
    vino: ["dbc"],
    fadli: ["dbc"],
    lantita: ["bistro", "banquet"],
    dewa: ["bistro", "banquet"],
    yudi: ["main"],
    meli: ["spa"],
    romi: ["spa", "bar", "dbc"],
    andri: ["security"],
    fo: ["front_office"],
    liani: ["hrd"],
    friska: ["admin"],
    fela: ["sales", "sport", "souvenir"],
  };

  it("mencantumkan setiap akun dari lembar pemilik dengan tingkat yang benar", () => {
    const tiers = Object.fromEntries([...STAFF_ACCESS].map(([u, a]) => [u, a.tier]));
    expect(tiers).toEqual({
      farras: "developer",
      demon: "developer",
      awi: "all_in",
      trian: "all_in",
      hera: "all_in",
      amy: "all_in",
      fadil: "marketing",
      farhan: "engineering",
      devita: "engineering",
      ...Object.fromEntries(Object.keys(DEPARTMENT_STORES).map((u) => [u, "department"])),
      gm: "read_only",
      direksi: "read_only",
    });
    expect(STAFF_ACCESS.has("owner")).toBe(false);
  });

  it("memberi awi dan trian semua fitur dan semua gudang termasuk DML, tanpa Pengaturan admin dan tanpa Forecast", () => {
    for (const id of ["awi", "trian", "awi@sanghyang-analytics.local"]) {
      const caps = getUserCapabilities(id);
      expect(caps.accessTier, id).toBe("all_in");
      expect(caps.allowedDataSheetTabs, id).toEqual(ALL_DATA_SHEET_TABS);
      expect(canAccessDml(id), id).toBe(true);
      expect(caps.canEditDataSheets, id).toBe(true);
      expect(caps.canAccessRestrictedMarketing, id).toBe(true);
      expect(caps.canRequestWo, id).toBe(true);
      expect(caps.canAccessSettings, id).toBe(false);
      expect(caps.canViewForecast, id).toBe(false);
      expect(caps.dataSheetsOnly, id).toBe(false);
      expect(caps.isReadOnly, id).toBe(false);
      for (const path of ["/", "/data-sheets", "/marketing", "/laporan-resort", "/engineering/baru", "/engineering/saya", "/pengaturan"]) {
        expect(isPathAllowedForUser(id, path), `${id} ${path}`).toBe(true);
      }
    }
  });

  it("membatasi fadil ke Dashboard, Laporan Resort, dan Marketing penuh tanpa Daily Inventory maupun WO", () => {
    const caps = getUserCapabilities("fadil");
    expect(caps.canAccessDailyInventory).toBe(false);
    expect(caps.allowedDataSheetTabs).toEqual([]);
    expect(canRequestWorkOrder("fadil")).toBe(false);
    for (const tab of ALL_DATA_SHEET_TABS) expect(canAccessDataSheetTab("fadil", tab), tab).toBe(false);
    for (const path of ["/", "/laporan-resort", "/marketing", "/marketing/laporan", "/api/market-intelligence/summary", "/pengaturan"]) {
      expect(isPathAllowedForUser("fadil", path), path).toBe(true);
    }
    for (const path of [
      "/data-sheets",
      "/api/data-sheets/vhp-sync",
      "/engineering",
      "/engineering/baru",
      "/engineering/saya",
      "/engineering/11111111-1111-4111-8111-111111111111",
      "/cetak/engineering/wo/abc",
      "/api/engineering/photo/11111111-1111-4111-8111-111111111111/before",
    ]) {
      expect(isPathAllowedForUser("fadil", path), path).toBe(false);
    }
  });

  it("memberi akun Engineering farhan hanya gudang Engineering, WO, dan halaman Engineering dalam tampilan sederhana", () => {
    const caps = getUserCapabilities("farhan");
    expect(caps).toMatchObject({
      accessTier: "engineering",
      dataSheetsOnly: true,
      allowedDataSheetTabs: ["eng"],
      canRequestWo: true,
      canEditDataSheets: false,
      canAccessSettings: false,
      canAccessRestrictedMarketing: false,
      defaultHomePath: "/data-sheets",
    });
    for (const path of ["/data-sheets", "/engineering/baru", "/engineering/saya", "/engineering/abc", "/cetak/engineering/mr/abc", "/pengaturan"]) {
      expect(isPathAllowedForUser("farhan", path), path).toBe(true);
    }
    for (const path of ["/", "/marketing", "/laporan-resort"]) {
      expect(isPathAllowedForUser("farhan", path), path).toBe(false);
    }
  });

  it("membatasi setiap akun departemen ke gudangnya sendiri dengan tampilan sederhana, Buat WO, dan Riwayat WO", () => {
    for (const [username, stores] of Object.entries(DEPARTMENT_STORES)) {
      const caps = getUserCapabilities(username);
      expect(caps.allowedDataSheetTabs, username).toEqual(stores);
      expect(caps.dataSheetsOnly, username).toBe(true);
      expect(caps.canRequestWo, username).toBe(true);
      expect(caps.canEditDataSheets, username).toBe(false);
      expect(caps.canAccessSettings, username).toBe(false);
      expect(caps.canAccessRestrictedMarketing, username).toBe(false);
      expect(caps.canViewForecast, username).toBe(false);
      expect(canAccessDml(username), username).toBe(false);
      for (const tab of ALL_DATA_SHEET_TABS) {
        expect(canAccessDataSheetTab(username, tab), `${username} ${tab}`).toBe(stores.includes(tab));
      }
      expect(defaultHomePathForUser(username), username).toBe("/data-sheets");
      for (const path of ["/data-sheets", "/engineering/baru", "/engineering/saya", "/pengaturan"]) {
        expect(isPathAllowedForUser(username, path), `${username} ${path}`).toBe(true);
      }
      for (const path of ["/", "/marketing", "/laporan-resort", "/riwayat", "/api/market-intelligence/summary"]) {
        expect(isPathAllowedForUser(username, path), `${username} ${path}`).toBe(false);
      }
    }
  });

  it("menampilkan nama Meli Indriani untuk akun meli tanpa mengubah label GM dan Direksi", () => {
    expect(formatDisplayUsername("meli")).toBe("Meli Indriani");
    expect(formatDisplayUsername(" Meli ")).toBe("Meli Indriani");
    expect(formatDisplayUsername("gm")).toBe("GM");
    expect(formatDisplayUsername("direksi")).toBe("Direksi");
    expect(formatDisplayUsername("owner")).toBe("owner");
    expect(formatDisplayUsername("gita")).toBe("gita");
  });

  it("membiarkan akun yang tidak tercantum berperilaku seperti sebelum peta ini ada", () => {
    expect(getUserCapabilities("staf_baru")).toEqual({
      username: "staf_baru",
      isReadOnly: false,
      isExecutivePnlDashboard: false,
      dashboardOnly: false,
      canMutate: true,
      canAccessSettings: true,
      canAccessRestrictedMarketing: false,
      canViewForecast: false,
      dataSheetsOnly: false,
      strictDataSheetsOnly: false,
      canEditDataSheets: false,
      allowedDataSheetTabs: ALL_DATA_SHEET_TABS,
      defaultHomePath: "/",
      accessTier: null,
      canViewDashboard: true,
      canViewDailyMonitor: false,
      canAccessDailyInventory: true,
      canRequestWo: true,
      canViewMarketingSchedule: true,
      canEditMarketingSchedule: true,
    });
    for (const path of ["/", "/data-sheets", "/marketing", "/engineering/baru", "/pengaturan", "/pengaturan"]) {
      expect(isPathAllowedForUser("staf_baru", path), path).toBe(true);
    }
  });

  it("membuka /pengaturan (ubah password sendiri) bagi setiap akun yang masuk, termasuk GM, Direksi, amy, Engineering, dan departemen", () => {
    for (const id of ["farras", "demon", "awi", "trian", "hera", "amy", "fadil", "farhan", "devita", "gita", "fela", "gm", "direksi", "staf_baru"]) {
      expect(isPathAllowedForUser(id, "/pengaturan"), id).toBe(true);
    }
    for (const id of ["direksi", "amy", "gita", "farhan"]) {
      expect(isPathAllowedForUser(id, "/pengaturanx"), id).toBe(false);
    }
  });

  it("menyimpan Pengaturan admin hanya untuk developer dan akun yang tidak tercantum", () => {
    expect(canAccessSettings("farras")).toBe(true);
    expect(canAccessSettings("demon")).toBe(true);
    expect(canAccessSettings("staf_baru")).toBe(true);
    for (const id of ["awi", "trian", "hera", "amy", "fadil", "farhan", "devita", "gita", "gm", "direksi"]) {
      expect(canAccessSettings(id), id).toBe(false);
    }
  });

  it("memberi akun Bu Hera (hera) hak akses all_in sama seperti Pak Trian dan Awi serta lihat semua MR", () => {
    for (const id of ["hera", "  Hera ", "hera@sanghyang-analytics.local", "HERA@SANGHYANG-ANALYTICS.LOCAL"]) {
      const caps = getUserCapabilities(id);
      expect(caps, id).toEqual({
        username: "hera",
        isReadOnly: false,
        isExecutivePnlDashboard: false,
        dashboardOnly: false,
        canMutate: true,
        canAccessSettings: false,
        canAccessRestrictedMarketing: true,
        canViewForecast: false,
        dataSheetsOnly: false,
        strictDataSheetsOnly: false,
        canEditDataSheets: true,
        allowedDataSheetTabs: ALL_DATA_SHEET_TABS,
        defaultHomePath: "/",
        accessTier: "all_in",
        canViewDashboard: true,
        canViewDailyMonitor: true,
        canAccessDailyInventory: true,
        canRequestWo: true,
        canViewMarketingSchedule: true,
        canEditMarketingSchedule: true,
      });
      expect(canViewAllMaterialRequests(id), id).toBe(true);
      expect(canViewAllWorkOrders(id), id).toBe(false);
      expect(canExportMarkedVhpReport(id), id).toBe(false);
      expect(canPullDataSheets(id, {}), id).toBe(true);
      expect(isPathAllowedForUser(id, "/engineering/mr"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/engineering/mr/baru"), id).toBe(true);
      expect(isPathAllowedForUser(id, "/pengaturan"), id).toBe(true);
    }
    // Domain eksternal tidak boleh mewarisi hak all_in atau lihat semua MR milik hera
    expect(canEditDataSheets("hera@gmail.com")).toBe(false);
    expect(canViewAllMaterialRequests("hera@gmail.com")).toBe(false);
  });

  it("memberi akun amy hak all_in penuh di /data-sheets (identik dengan awi) dan ubah sandi di /pengaturan, namun menutup total rute lain", () => {
    for (const id of ["amy", "  Amy ", "amy@sanghyang-analytics.local", "AMY@SANGHYANG-ANALYTICS.LOCAL"]) {
      const caps = getUserCapabilities(id);
      expect(caps, id).toEqual({
        username: "amy",
        isReadOnly: false,
        isExecutivePnlDashboard: false,
        dashboardOnly: false,
        canMutate: true,
        canAccessSettings: false,
        canAccessRestrictedMarketing: false,
        canViewForecast: false,
        dataSheetsOnly: false,
        strictDataSheetsOnly: true,
        canEditDataSheets: true,
        allowedDataSheetTabs: ALL_DATA_SHEET_TABS,
        defaultHomePath: "/data-sheets",
        accessTier: "all_in",
        canViewDashboard: false,
        canViewDailyMonitor: false,
        canAccessDailyInventory: true,
        canRequestWo: false,
        canViewMarketingSchedule: false,
        canEditMarketingSchedule: false,
      });
      expect(isStrictDataSheetsOnlyUser(id), id).toBe(true);
      expect(isDataSheetsOnlyUser(id), id).toBe(false);
      expect(isDashboardOnlyUser(id), id).toBe(false);
      expect(isReadOnlyUser(id), id).toBe(false);
      expect(canEditDataSheets(id), id).toBe(true);
      expect(canAccessDml(id), id).toBe(true);
      expect(canPullDataSheets(id, {}), id).toBe(true);
      expect(canTriggerUnifiedSync(id, {}), id).toBe(false);
      expect(defaultHomePathForUser(id), id).toBe("/data-sheets");
      expect(canAccessSettings(id), id).toBe(false);
      expect(canViewDashboard(id), id).toBe(false);
      expect(canViewDailyMonitor(id), id).toBe(false);
      expect(canAccessRestrictedMarketing(id), id).toBe(false);
      expect(canViewForecast(id), id).toBe(false);
      expect(canExportMarkedVhpReport(id), id).toBe(false);
      expect(canRequestWorkOrder(id), id).toBe(false);
      expect(canViewAllWorkOrders(id), id).toBe(false);
      expect(canViewAllMaterialRequests(id), id).toBe(false);
      expect(canManageDeptMaterialRequest(id), id).toBe(false);
      expect(canViewRequesterWorkOrder(id, "amy"), id).toBe(false);
      expect(canViewMarketingSchedule(id), id).toBe(false);
      expect(canEditMarketingSchedule(id), id).toBe(false);

      // Rute yang diizinkan untuk amy: hanya /data-sheets (+ endpoint sync VHP-nya), /pengaturan, /login, dan /api/health
      for (const allowedPath of [
        "/data-sheets",
        "/data-sheets/hk",
        "/api/data-sheets/vhp-sync",
        "/pengaturan",
        "/pengaturan/sub",
        "/login",
        "/api/health",
        "/api/health/ready",
      ]) {
        expect(isPathAllowedForUser(id, allowedPath), `${id} ALLOW ${allowedPath}`).toBe(true);
      }

      // Seluruh rute lainnya WAJIB ditolak ketat (termasuk /api/sync/all agar tidak menyentuh jadwal marketing/pasar)
      for (const blockedPath of [
        "/",
        "/pantauan-harian",
        "/jadwal-marketing",
        "/api/sync/all",
        "/api/marketing-schedule",
        "/api/marketing-schedule/sync-social",
        "/api/marketing-schedule/vhp-catalog",
        "/engineering",
        "/engineering/baru",
        "/engineering/saya",
        "/engineering/mr",
        "/engineering/mr/baru",
        "/engineering/11111111-1111-4111-8111-111111111111",
        "/cetak/engineering/mr/abc",
        "/api/engineering/photo/11111111-1111-4111-8111-111111111111/before",
        "/laporan-resort",
        "/laporan-resort/lihat",
        "/marketing",
        "/marketing/laporan",
        "/marketing/sanghyang",
        "/knowledge-graph",
        "/riwayat",
        "/api/market-intelligence/summary",
        "/api/market-intelligence/export-pdf",
        "/api/export-meeting",
        "/api/dashboard/export-vhp-pdf",
        "/api/ingest/vhp-cloud",
        "/api/knowledge-graph",
        "/data-sheetsx",
        "/pengaturanx",
      ]) {
        expect(isPathAllowedForUser(id, blockedPath), `${id} BLOCK ${blockedPath}`).toBe(false);
      }
    }

    // Domain eksternal tidak boleh mewarisi hak all_in atau strictDataSheetsOnly milik amy
    expect(isStrictDataSheetsOnlyUser("amy@gmail.com")).toBe(false);
    expect(canEditDataSheets("amy@gmail.com")).toBe(false);
    expect(canTriggerUnifiedSync("amy@gmail.com", {})).toBe(false);

    // Override env STRICT_DATA_SHEETS_ONLY_USERNAMES tetap dihormati
    const strictEnv = { STRICT_DATA_SHEETS_ONLY_USERNAMES: "amy,staf_khusus" };
    expect(isStrictDataSheetsOnlyUser("staf_khusus", strictEnv)).toBe(true);
    expect(isPathAllowedForUser("staf_khusus", "/data-sheets", strictEnv)).toBe(true);
    expect(isPathAllowedForUser("staf_khusus", "/pengaturan", strictEnv)).toBe(true);
    expect(isPathAllowedForUser("staf_khusus", "/", strictEnv)).toBe(false);
    expect(isPathAllowedForUser("staf_khusus", "/jadwal-marketing", strictEnv)).toBe(false);
  });

  it("tidak lagi mencantumkan akun kukuh pada STAFF_ACCESS maupun hak khusus Auditor (permintaan direksi)", () => {
    expect(STAFF_ACCESS.has("kukuh")).toBe(false);
    for (const id of ["kukuh", "  Kukuh ", "kukuh@sanghyang-analytics.local", "KUKUH@SANGHYANG-ANALYTICS.LOCAL"]) {
      const caps = getUserCapabilities(id);
      expect(caps.accessTier, id).toBeNull();
      expect(caps.isExecutivePnlDashboard, id).toBe(false);
      expect(caps.canEditDataSheets, id).toBe(false);
      expect(caps.canAccessRestrictedMarketing, id).toBe(false);
      expect(caps.canViewDailyMonitor, id).toBe(false);
      expect(caps.canViewForecast, id).toBe(false);
      expect(isExecutivePnlUser(id), id).toBe(false);
      expect(canExportMarkedVhpReport(id), id).toBe(false);
      expect(canViewAllWorkOrders(id), id).toBe(false);
      expect(canViewAllMaterialRequests(id), id).toBe(false);
      expect(isPathAllowedForUser(id, "/api/dashboard/export-vhp-pdf"), id).toBe(false);
      expect(isPathAllowedForUser(id, "/pantauan-harian"), id).toBe(false);
    }
  });

  it("tidak lagi mencantumkan akun owner pada STAFF_ACCESS maupun hak khusus Direksi (dimigrasikan ke direksi, 0141) dan bersifat fail-closed untuk akun pensiun, email eksternal, dan UUID", () => {
    expect(STAFF_ACCESS.has("owner")).toBe(false);
    expect(STAFF_ACCESS.has("kukuh")).toBe(false);
    expect(STAFF_ACCESS.has("direksi")).toBe(true);

    const failClosedIds = [
      "owner",
      "  Owner ",
      "owner@sanghyang-analytics.local",
      "OWNER@SANGHYANG-ANALYTICS.LOCAL",
      "kukuh",
      "kukuh@sanghyang-analytics.local",
      "attacker@gmail.com",
      "gm@gmail.com",
      "direksi@evil.com",
      "11111111-1111-4111-8111-111111111111",
      "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
    ];

    for (const id of failClosedIds) {
      const caps = getUserCapabilities(id);
      expect(caps, id).toEqual({
        username: "",
        isReadOnly: false,
        isExecutivePnlDashboard: false,
        dashboardOnly: false,
        canMutate: false,
        canAccessSettings: false,
        canAccessRestrictedMarketing: false,
        canViewForecast: false,
        dataSheetsOnly: false,
        strictDataSheetsOnly: false,
        canEditDataSheets: false,
        allowedDataSheetTabs: [],
        defaultHomePath: "/",
        accessTier: null,
        canViewDashboard: false,
        canViewDailyMonitor: false,
        canAccessDailyInventory: false,
        canRequestWo: false,
        canViewMarketingSchedule: false,
        canEditMarketingSchedule: false,
      });
      expect(isExecutivePnlUser(id), id).toBe(false);
      expect(isDashboardOnlyUser(id), id).toBe(false);
      expect(isReadOnlyUser(id), id).toBe(false);
      expect(canAccessSettings(id), id).toBe(false);
      expect(canMutateAppData(id), id).toBe(false);
      expect(canEditDataSheets(id), id).toBe(false);
      expect(canPullDataSheets(id, {}), id).toBe(false);
      expect(canTriggerUnifiedSync(id, {}), id).toBe(false);
      expect(canRequestWorkOrder(id), id).toBe(false);
      expect(canViewMarketingSchedule(id), id).toBe(false);
      expect(canEditMarketingSchedule(id), id).toBe(false);
      expect(canExportMarkedVhpReport(id), id).toBe(false);
      expect(canAccessDataSheetTab(id, "hk"), id).toBe(false);
      expect(canAccessDml(id), id).toBe(false);
      for (const path of [
        "/",
        "/data-sheets",
        "/pengaturan",
        "/marketing",
        "/jadwal-marketing",
        "/pantauan-harian",
        "/engineering/baru",
        "/api/dashboard/export-vhp-pdf",
        "/api/market-intelligence/summary",
        "/api/sync/all",
      ]) {
        expect(isPathAllowedForUser(id, path), `${id} BLOCK ${path}`).toBe(false);
      }
    }
    expect(formatDisplayUsername("owner")).not.toBe("Direksi");
  });
});

describe("canPullDataSheets (tombol Tarik Data Sekarang untuk semua akun Daily Inventory)", () => {
  it("terbuka bagi developer, all in (termasuk amy), Engineering, departemen, dan akun tak tercantum", () => {
    for (const username of ["demon", "farras", "awi", "trian", "hera", "amy", "farhan", "devita", "gita", "ajo", "ridwan", "fela", "staf_baru"]) {
      expect(canPullDataSheets(username, {}), username).toBe(true);
    }
  });

  it("tertutup bagi akun baca-saja, akun tanpa gudang, dan sesi kosong", () => {
    for (const username of ["gm", "direksi", "fadil", "", null]) {
      expect(canPullDataSheets(username, {}), String(username)).toBe(false);
    }
  });

  it("membiarkan akun departemen memeriksa status tarikan khusus lewat /api/data-sheets/vhp-sync tanpa membuka sub-path lain", () => {
    expect(isPathAllowedForUser("ajo", "/api/data-sheets/vhp-sync")).toBe(true);
    expect(isPathAllowedForUser("ridwan", "/api/data-sheets/vhp-sync")).toBe(true);
    expect(isPathAllowedForUser("ajo", "/api/data-sheets/admin-export")).toBe(false);
    expect(isPathAllowedForUser("fadil", "/api/data-sheets/vhp-sync")).toBe(false);
    expect(isPathAllowedForUser("direksi", "/api/data-sheets/vhp-sync")).toBe(false);
  });
});

describe("canManageDeptMaterialRequest (tombol lanjutan Sudah di-ACC & Barang datang untuk MR mandiri)", () => {
  it("hanya terbuka bagi Pak Trian, Bu Awi, Bu Hera, demon, dan farras", () => {
    for (const username of ["trian", "awi", "hera", "demon", "farras", "trian@sanghyang-analytics.local"]) {
      expect(canManageDeptMaterialRequest(username), username).toBe(true);
    }
  });

  it("tertutup bagi akun baca-saja, Direksi, amy (khusus Daily Inventory), akun dihapus (kukuh/owner), Marketing, Engineering, staf departemen, dan sesi kosong", () => {
    for (const username of ["gm", "direksi", "amy", "kukuh", "owner", "fadil", "farhan", "devita", "meli", "gita", "yudi", "fo", "staf_baru", "", null]) {
      expect(canManageDeptMaterialRequest(username), String(username)).toBe(false);
    }
  });
});

describe("akses Jadwal Marketing Gantt Chart (canViewMarketingSchedule & canEditMarketingSchedule)", () => {
  const EDITABLE_ACCOUNTS = [
    // developer
    "farras",
    "farras@sanghyang-analytics.local",
    "demon",
    "demon@gmail.com",
    // all_in
    "awi",
    "trian",
    "hera",
    // marketing
    "fadil",
    // engineering
    "farhan",
    "devita",
    // department (seluruh 18 akun departemen)
    "gita",
    "dian",
    "rahadika",
    "ajo",
    "ridwan",
    "supomo",
    "vino",
    "fadli",
    "lantita",
    "dewa",
    "yudi",
    "meli",
    "romi",
    "andri",
    "fo",
    "liani",
    "friska",
    "fela",
    // staf tak tercantum
    "staf_baru",
  ] as const;

  it("membuka baca dan tulis penuh untuk developer, all_in, marketing, engineering, seluruh departemen, dan staf baru", () => {
    for (const id of EDITABLE_ACCOUNTS) {
      expect(canViewMarketingSchedule(id), id).toBe(true);
      expect(canEditMarketingSchedule(id), id).toBe(true);
      expect(isPathAllowedForUser(id, MARKETING_SCHEDULE_PATH), `${id} page`).toBe(true);
      expect(isPathAllowedForUser(id, MARKETING_SCHEDULE_API_PREFIX), `${id} api`).toBe(true);
      expect(isPathAllowedForUser(id, `${MARKETING_SCHEDULE_API_PREFIX}/sync-social`), `${id} sync`).toBe(true);
      expect(
        isPathAllowedForUser(id, `${MARKETING_SCHEDULE_API_PREFIX}/11111111-1111-4111-8111-111111111111`),
        `${id} item`,
      ).toBe(true);
    }
    // Pastikan batas prefix tidak meloloskan rute mirip
    expect(isPathAllowedForUser("devita", `${MARKETING_SCHEDULE_PATH}x`)).toBe(false);
    expect(isPathAllowedForUser("gita", `${MARKETING_SCHEDULE_API_PREFIX}x`)).toBe(false);
  });

  it("memberi GM akses baca-saja tanpa hak ubah dan menolak POST/mutasi", () => {
    for (const id of ["gm", "GM", "gm@sanghyang-analytics.local"]) {
      expect(canViewMarketingSchedule(id), id).toBe(true);
      expect(canEditMarketingSchedule(id), id).toBe(false);
      expect(isPathAllowedForUser(id, MARKETING_SCHEDULE_PATH), `${id} page`).toBe(true);
      expect(isPathAllowedForUser(id, MARKETING_SCHEDULE_API_PREFIX), `${id} api`).toBe(true);
    }
    expect(isReadOnlyAllowedPostPath(MARKETING_SCHEDULE_API_PREFIX)).toBe(false);
    expect(isReadOnlyAllowedPostPath(`${MARKETING_SCHEDULE_API_PREFIX}/sync-social`)).toBe(false);
  });

  it("menutup total Jadwal Marketing (halaman dan API) bagi Direksi (direksi), amy (khusus Daily Inventory), serta sesi kosong (fail-closed)", () => {
    for (const id of [
      "direksi",
      "direksi@sanghyang-analytics.local",
      "amy",
      "amy@sanghyang-analytics.local",
    ]) {
      expect(canViewMarketingSchedule(id), id).toBe(false);
      expect(canEditMarketingSchedule(id), id).toBe(false);
      expect(isPathAllowedForUser(id, MARKETING_SCHEDULE_PATH), `${id} page`).toBe(false);
      expect(isPathAllowedForUser(id, MARKETING_SCHEDULE_API_PREFIX), `${id} api`).toBe(false);
      expect(isPathAllowedForUser(id, `${MARKETING_SCHEDULE_API_PREFIX}/sync-social`), `${id} sync`).toBe(false);
    }

    for (const empty of ["", "   ", null, undefined]) {
      expect(canViewMarketingSchedule(empty), String(empty)).toBe(false);
      expect(canEditMarketingSchedule(empty), String(empty)).toBe(false);
      expect(isPathAllowedForUser(empty, MARKETING_SCHEDULE_PATH), `${String(empty)} page`).toBe(false);
      expect(isPathAllowedForUser(empty, MARKETING_SCHEDULE_API_PREFIX), `${String(empty)} api`).toBe(false);
      expect(
        isPathAllowedForUser(empty, `${MARKETING_SCHEDULE_API_PREFIX}/adopt-social`),
        `${String(empty)} adopt`,
      ).toBe(false);
    }

    // Email eksternal non-aplikasi wajib ditolak (fail-closed)
    for (const external of ["gm@gmail.com", "owner@evil.com", "direksi@gmail.com"]) {
      expect(canViewMarketingSchedule(external), external).toBe(false);
      expect(canEditMarketingSchedule(external), external).toBe(false);
      expect(isPathAllowedForUser(external, MARKETING_SCHEDULE_PATH), `${external} page`).toBe(false);
      expect(isPathAllowedForUser(external, MARKETING_SCHEDULE_API_PREFIX), `${external} api`).toBe(false);
    }

    // Hormati override env DASHBOARD_ONLY_USERNAMES & READ_ONLY_USERNAMES
    expect(canViewMarketingSchedule("komisaris", { DASHBOARD_ONLY_USERNAMES: "direksi,komisaris" })).toBe(false);
    expect(canEditMarketingSchedule("komisaris", { DASHBOARD_ONLY_USERNAMES: "direksi,komisaris" })).toBe(false);
    expect(canViewMarketingSchedule("farras", { READ_ONLY_USERNAMES: "gm,direksi,farras" })).toBe(true);
    expect(canEditMarketingSchedule("farras", { READ_ONLY_USERNAMES: "gm,direksi,farras" })).toBe(false);
  });
});

describe("notifikasi Outgoing lintas departemen khusus yudi & gita (hanya lonceng, tanpa membuka akses gudang lain)", () => {
  it("memberi yudi dan gita hak notifikasi lintas semua departemen seperti amy sambil mengunci seluruh izin lain tetap sama persis", () => {
    expect([...ALL_OUTGOING_NOTIFICATION_EXTRA_USERNAMES].sort()).toEqual(["gita", "yudi"]);

    for (const [id, ownStore] of [
      ["yudi", "main"],
      ["YUDI@sanghyang-analytics.local", "main"],
      ["gita", "kitchen"],
      ["gita@sanghyang-analytics.local", "kitchen"],
    ] as const) {
      expect(canViewAllOutgoingNotifications(id), id).toBe(true);
      expect(outgoingNotificationStoresForUser(id), id).toEqual(ALL_DATA_SHEET_STOCK_STORES);

      // Pastikan HANYA notifikasi yang terbuka lintas departemen: seluruh akses gudang, DML, edit, dan rute tetap terkunci
      const caps = getUserCapabilities(id);
      expect(caps.allowedDataSheetTabs, `${id} tabs`).toEqual([ownStore]);
      expect(canAccessDataSheetStore(id, ownStore), `${id} own`).toBe(true);
      expect(canAccessDataSheetStore(id, ownStore === "main" ? "kitchen" : "main"), `${id} other`).toBe(false);
      expect(canAccessDataSheetStore(id, "hk"), `${id} hk`).toBe(false);
      expect(canAccessDataSheetStore(id, "bar"), `${id} bar`).toBe(false);
      expect(canAccessDml(id), `${id} dml`).toBe(false);
      expect(caps.dataSheetsOnly, `${id} simple`).toBe(true);
      expect(caps.canEditDataSheets, `${id} edit`).toBe(false);
      expect(caps.canViewDashboard, `${id} dashboard`).toBe(false);
      expect(caps.canViewDailyMonitor, `${id} monitor`).toBe(false);
      expect(caps.canAccessSettings, `${id} settings`).toBe(false);
      expect(canViewAllWorkOrders(id), `${id} all wo`).toBe(false);
      expect(canViewAllMaterialRequests(id), `${id} all mr`).toBe(false);
      expect(isPathAllowedForUser(id, "/"), `${id} /`).toBe(false);
      expect(isPathAllowedForUser(id, "/pantauan-harian"), `${id} /pantauan-harian`).toBe(false);
      expect(isPathAllowedForUser(id, "/marketing"), `${id} /marketing`).toBe(false);
    }

    // Paritas persis dengan akun penuh (amy, farras, demon, awi, trian, hera, gm)
    for (const fullUser of ["amy", "farras", "demon", "awi", "trian", "hera", "gm", "staf_baru"]) {
      expect(canViewAllOutgoingNotifications(fullUser), fullUser).toBe(true);
      expect(outgoingNotificationStoresForUser(fullUser), fullUser).toEqual(ALL_DATA_SHEET_STOCK_STORES);
    }
  });

  it("tetap membatasi notifikasi akun departemen/engineering lain hanya pada gudangnya sendiri dan fail-closed untuk non-inventory/pensiun/kosong", () => {
    const ownOnlyUsers: ReadonlyArray<readonly [string, readonly string[]]> = [
      ["dian", ["kitchen"]],
      ["supomo", ["bar"]],
      ["farhan", ["eng"]],
      ["devita", ["hk", "laundry", "eng"]],
      ["rahadika", ["sg_food", "sg_bev"]],
      ["ajo", ["sg_bev"]],
      ["ridwan", ["sg_food"]],
      ["vino", ["dbc"]],
      ["fadli", ["dbc"]],
      ["lantita", ["bistro", "banquet"]],
      ["dewa", ["bistro", "banquet"]],
      ["meli", ["spa"]],
      ["romi", ["spa", "bar", "dbc"]],
      ["andri", ["security"]],
      ["fo", ["front_office"]],
      ["liani", ["hrd"]],
      ["friska", ["admin"]],
      ["fela", ["sales", "sport", "souvenir"]],
    ];

    for (const [username, stores] of ownOnlyUsers) {
      expect(canViewAllOutgoingNotifications(username), username).toBe(false);
      expect(outgoingNotificationStoresForUser(username), username).toEqual(stores);
    }

    for (const denied of [
      "direksi",
      "fadil",
      "owner",
      "kukuh",
      "yudi@gmail.com",
      "gita@gmail.com",
      "11111111-1111-4111-8111-111111111111",
      "",
      null,
      undefined,
    ]) {
      expect(canViewAllOutgoingNotifications(denied), String(denied)).toBe(false);
      expect(outgoingNotificationStoresForUser(denied), String(denied)).toEqual([]);
    }

    // Override env DASHBOARD_ONLY_USERNAMES tetap menang (fail-closed) untuk yudi maupun gita
    for (const u of ["yudi", "gita"]) {
      expect(canViewAllOutgoingNotifications(u, { DASHBOARD_ONLY_USERNAMES: `direksi,${u}` }), u).toBe(false);
      expect(outgoingNotificationStoresForUser(u, { DASHBOARD_ONLY_USERNAMES: `direksi,${u}` }), u).toEqual([]);
    }

    // Override env READ_ONLY_USERNAMES: yudi & gita tetap baca notifikasi lintas dept, dian tetap gudang sendiri
    expect(canViewAllOutgoingNotifications("yudi", { READ_ONLY_USERNAMES: "yudi,dian" })).toBe(true);
    expect(outgoingNotificationStoresForUser("yudi", { READ_ONLY_USERNAMES: "yudi,dian" })).toEqual(
      ALL_DATA_SHEET_STOCK_STORES,
    );
    expect(canViewAllOutgoingNotifications("gita", { READ_ONLY_USERNAMES: "gita" })).toBe(true);
    expect(outgoingNotificationStoresForUser("gita", { READ_ONLY_USERNAMES: "gita" })).toEqual(
      ALL_DATA_SHEET_STOCK_STORES,
    );
    expect(canViewAllOutgoingNotifications("dian", { READ_ONLY_USERNAMES: "yudi,dian" })).toBe(false);
    expect(outgoingNotificationStoresForUser("dian", { READ_ONLY_USERNAMES: "yudi,dian" })).toEqual(["kitchen"]);

    // Override env DATA_SHEETS_ONLY_USERNAMES & STRICT_DATA_SHEETS_ONLY_USERNAMES tetap isolasi akun non-daftar
    expect(canViewAllOutgoingNotifications("fadil", { DATA_SHEETS_ONLY_USERNAMES: "fadil" })).toBe(false);
    expect(outgoingNotificationStoresForUser("fadil", { DATA_SHEETS_ONLY_USERNAMES: "fadil" })).toEqual([]);
    expect(canViewAllOutgoingNotifications("dian", { DATA_SHEETS_ONLY_USERNAMES: "dian" })).toBe(false);
    expect(outgoingNotificationStoresForUser("dian", { DATA_SHEETS_ONLY_USERNAMES: "dian" })).toEqual(["kitchen"]);
    expect(canViewAllOutgoingNotifications("yudi", { STRICT_DATA_SHEETS_ONLY_USERNAMES: "yudi" })).toBe(true);
    expect(canViewAllOutgoingNotifications("gita", { STRICT_DATA_SHEETS_ONLY_USERNAMES: "gita" })).toBe(true);
    expect(canViewAllOutgoingNotifications("dian", { STRICT_DATA_SHEETS_ONLY_USERNAMES: "dian" })).toBe(false);
    expect(outgoingNotificationStoresForUser("dian", { STRICT_DATA_SHEETS_ONLY_USERNAMES: "dian" })).toEqual([
      "kitchen",
    ]);
    expect(canViewAllOutgoingNotifications("fadil", { STRICT_DATA_SHEETS_ONLY_USERNAMES: "fadil" })).toBe(false);
    expect(outgoingNotificationStoresForUser("fadil", { STRICT_DATA_SHEETS_ONLY_USERNAMES: "fadil" })).toEqual([]);
  });

  it("memetakan departemen / peran resmi seluruh 29 akun (amy=Cost Control, supomo=D'Bar, vino/fadli=DBC) dengan prioritas DB dan dedup multi-penginput", () => {
    expect(departmentLabelForUser("amy")).toBe("Cost Control");
    expect(departmentLabelForUser("amy@sanghyang-analytics.local")).toBe("Cost Control");
    expect(departmentLabelForUser("supomo")).toBe("D'Bar");
    expect(departmentLabelForUser("vino")).toBe("DBC");
    expect(departmentLabelForUser("fadli")).toBe("DBC");
    expect(departmentLabelForUser("farras")).toBe("Developer / IT");
    expect(departmentLabelForUser("demon")).toBe("Developer / IT");
    expect(departmentLabelForUser("trian")).toBe("Manajemen Operasional");
    expect(departmentLabelForUser("awi")).toBe("Manajemen Operasional");
    expect(departmentLabelForUser("hera")).toBe("Manajemen Operasional");
    expect(departmentLabelForUser("gm")).toBe("General Manager (GM)");
    expect(departmentLabelForUser("direksi")).toBe("Direksi");
    expect(departmentLabelForUser("devita")).toBe("Housekeeping (HK), Laundry & Engineering");
    expect(departmentLabelForUser("lantita")).toBe("Bistro & Banquet");
    expect(departmentLabelForUser("romi")).toBe("SPA, D'Bar & DBC");
    expect(departmentLabelForUser("romi@sanghyang-analytics.local")).toBe("SPA, D'Bar & DBC");

    // Setiap akun pada STAFF_ACCESS wajib punya departmentLabel non-kosong
    for (const [username, access] of STAFF_ACCESS) {
      expect(access.departmentLabel.trim().length, username).toBeGreaterThan(0);
      expect(departmentLabelForUser(username), username).toBe(access.departmentLabel);
    }

    // Prioritas database: nilai di profiles.department mengalahkan bawaan kode, termasuk akun baru di masa depan
    const dbDepts = { staf_baru: "Purchasing", amy: "Cost Control Senior" };
    expect(departmentLabelForUser("staf_baru", dbDepts)).toBe("Purchasing");
    expect(departmentLabelForUser("amy", dbDepts)).toBe("Cost Control Senior");
    expect(departmentLabelForUser("staf_tanpa_dept", dbDepts)).toBeNull();

    // Fail-closed untuk akun pensiun, email eksternal, UUID, dan kosong
    for (const bad of ["owner", "kukuh", "someone@gmail.com", "11111111-1111-4111-8111-111111111111", "", null, undefined]) {
      expect(departmentLabelForUser(bad, dbDepts), String(bad)).toBeNull();
    }

    // Anti-crash lookup Object.prototype (`constructor`, `__proto__`, `prototype`)
    for (const protoKey of ["constructor", "__proto__", "prototype", "toString"]) {
      expect(departmentLabelForUser(protoKey, {}), protoKey).toBeNull();
      expect(departmentLabelForUser(protoKey, dbDepts), protoKey).toBeNull();
      expect(formatActorDepartments([protoKey], {}), protoKey).toBe("-");
    }

    // formatActorDepartments: dedup 1 departemen, gabung lintas departemen, campuran tak dikenal, dan "-" bila kosong
    expect(formatActorDepartments(["gita", "dian"])).toBe("Main Kitchen");
    expect(formatActorDepartments(["supomo", "fadli"])).toBe("D'Bar, DBC");
    expect(formatActorDepartments(["farras", "amy"])).toBe("Developer / IT, Cost Control");
    expect(formatActorDepartments(["supomo", "staf_tanpa_dept"])).toBe("D'Bar, Belum diatur");
    expect(formatActorDepartments(["staf_baru"], dbDepts)).toBe("Purchasing");
    expect(formatActorDepartments(["akun_asing"])).toBe("-");
    expect(formatActorDepartments([])).toBe("-");
  });
});
