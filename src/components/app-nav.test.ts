import { describe, expect, it } from "vitest";
import { isNavItemActive, KNOWLEDGE_GRAPH_NAV_COOKIE, knowledgeGraphNavShown, visibleNavItems } from "./app-nav";

const hrefs = (opts: { isAdmin: boolean; showKnowledgeGraph: boolean }) => visibleNavItems(opts).map((i) => i.href);

describe("Knowledge Graph menu switch (cookie per browser)", () => {
  it("names the cookie the layout and Pengaturan both read", () => {
    expect(KNOWLEDGE_GRAPH_NAV_COOKIE).toBe("sa-nav-knowledge-graph");
  });

  it("turns the menu on only for the exact value the switch writes", () => {
    expect(knowledgeGraphNavShown("1")).toBe(true);
    for (const value of [undefined, "", "0", "true", "on", " 1", "1 "]) {
      expect(knowledgeGraphNavShown(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe("visibleNavItems", () => {
  it("puts Knowledge Graph directly under Pengaturan for an admin who switched it on", () => {
    expect(hrefs({ isAdmin: true, showKnowledgeGraph: true })).toEqual([
      "/",
      "/jadwal-marketing",
      "/data-sheets",
      "/laporan-resort",
      "/marketing",
      "/pengaturan",
      "/knowledge-graph",
    ]);
    expect(hrefs({ isAdmin: true, showKnowledgeGraph: true })).not.toContain("/upload-mingguan");
  });

  it("hides Knowledge Graph when the switch is off, leaving the rail as before", () => {
    expect(hrefs({ isAdmin: true, showKnowledgeGraph: false })).toEqual([
      "/",
      "/jadwal-marketing",
      "/data-sheets",
      "/laporan-resort",
      "/marketing",
      "/pengaturan",
    ]);
  });

  it("shows Pengaturan for staff too (for own password change), with Knowledge Graph closing the list when the browser has it on", () => {
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: true })).toEqual([
      "/",
      "/jadwal-marketing",
      "/data-sheets",
      "/laporan-resort",
      "/marketing",
      "/pengaturan",
      "/knowledge-graph",
    ]);
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: false })).toEqual([
      "/",
      "/jadwal-marketing",
      "/data-sheets",
      "/laporan-resort",
      "/marketing",
      "/pengaturan",
    ]);
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: false })).not.toContain("/knowledge-graph");
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: false })).not.toContain("/upload-mingguan");
  });

  it("labels the new item the way the tooltip and screen readers show it", () => {
    const item = visibleNavItems({ isAdmin: true, showKnowledgeGraph: true }).at(-1);
    expect(item?.label).toBe("Knowledge Graph");
    expect(item?.icon).toBeDefined();
  });
});

describe("Engineering lives inside Daily Inventory (owner, 7 Dec 2026)", () => {
  it("has no rail item of its own for anyone", () => {
    for (const isAdmin of [true, false]) {
      expect(hrefs({ isAdmin, showKnowledgeGraph: true })).not.toContain("/engineering");
    }
  });

  it("gives Devita (Daily Inventory only) Jadwal Marketing, Daily Inventory, and Pengaturan (for own password change)", () => {
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true }).map((i) => i.href)).toEqual([
      "/jadwal-marketing",
      "/data-sheets",
      "/pengaturan",
    ]);
  });

  it("gives Direksi (dashboardOnly) ONLY Dashboard and Pengaturan even when KG cookie, admin, or canRequestWo flags are on", () => {
    expect(
      visibleNavItems({
        isAdmin: true,
        showKnowledgeGraph: true,
        dashboardOnly: true,
        canRequestWo: true,
      }).map((i) => i.href),
    ).toEqual(["/", "/pengaturan"]);
    expect(
      visibleNavItems({
        isAdmin: false,
        showKnowledgeGraph: false,
        dashboardOnly: true,
        canRequestWo: false,
      }).map((i) => i.label),
    ).toEqual(["Dashboard", "Pengaturan"]);
  });

  it("gives amy (strictDataSheetsOnly) ONLY Daily Inventory and Pengaturan even when KG cookie, admin, canRequestWo, or schedule flags are on", () => {
    expect(
      visibleNavItems({
        isAdmin: true,
        showKnowledgeGraph: true,
        strictDataSheetsOnly: true,
        canRequestWo: true,
        showDailyMonitorNav: true,
        canViewDashboard: true,
        canViewMarketingSchedule: true,
      }).map((i) => i.href),
    ).toEqual(["/data-sheets", "/pengaturan"]);
    expect(
      visibleNavItems({
        isAdmin: false,
        showKnowledgeGraph: false,
        strictDataSheetsOnly: true,
        canRequestWo: false,
      }).map((i) => i.label),
    ).toEqual(["Daily Inventory", "Pengaturan"]);
  });
});

describe("Buat WO dan Buat MR in the rail for every account except read-only ones (owner, 10 & 16 Dec 2026)", () => {
  it("shows Buat WO and Buat MR right under Daily Inventory for staff and admins who may request a WO/MR", () => {
    for (const isAdmin of [true, false]) {
      const items = visibleNavItems({ isAdmin, showKnowledgeGraph: false, canRequestWo: true });
      expect(items.map((i) => i.href).slice(0, 5)).toEqual([
        "/",
        "/jadwal-marketing",
        "/data-sheets",
        "/engineering/baru",
        "/engineering/mr/baru",
      ]);
      expect(items.find((i) => i.href === "/engineering/baru")?.label).toBe("Buat WO");
      expect(items.find((i) => i.href === "/engineering/mr/baru")?.label).toBe("Buat MR");
    }
  });

  it("gives Daily-Inventory-only accounts such as Devita Jadwal Marketing, Daily Inventory, Buat WO, Buat MR, and Pengaturan", () => {
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true, canRequestWo: true }).map((i) => i.href)).toEqual([
      "/jadwal-marketing",
      "/data-sheets",
      "/engineering/baru",
      "/engineering/mr/baru",
      "/pengaturan",
    ]);
  });

  it("hides Buat WO and Buat MR when the layout does not allow it (read-only gm, owner, direksi) or does not say", () => {
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: true })).not.toContain("/engineering/baru");
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: true })).not.toContain("/engineering/mr/baru");
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: true, canRequestWo: false }).map((i) => i.href)).not.toContain("/engineering/baru");
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: true, canRequestWo: false }).map((i) => i.href)).not.toContain("/engineering/mr/baru");
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true }).map((i) => i.href)).toEqual([
      "/jadwal-marketing",
      "/data-sheets",
      "/pengaturan",
    ]);
  });

  it("lights Buat WO on WO request/history, Buat MR on MR form/history, and Daily Inventory for read-only GM on /engineering/saya & /engineering/mr", () => {
    expect(isNavItemActive("/engineering/baru", "/engineering/baru", true)).toBe(true);
    expect(isNavItemActive("/engineering/saya", "/engineering/baru", true)).toBe(true);
    expect(isNavItemActive("/engineering/mr/baru", "/engineering/mr/baru", true)).toBe(true);
    expect(isNavItemActive("/engineering/mr", "/engineering/mr/baru", true)).toBe(true);
    expect(isNavItemActive("/engineering/baru", "/data-sheets", true)).toBe(false);
    expect(isNavItemActive("/engineering/saya", "/data-sheets", true)).toBe(false);
    expect(isNavItemActive("/engineering/mr", "/data-sheets", true)).toBe(false);
    // Akun baca-saja (GM) tanpa ikon Buat WO/MR tetap menyorot Daily Inventory saat membuka Riwayat WO atau Riwayat MR.
    expect(isNavItemActive("/engineering/saya", "/data-sheets", false)).toBe(true);
    expect(isNavItemActive("/engineering/mr", "/data-sheets", false)).toBe(true);
    expect(isNavItemActive("/engineering/11111111-1111-4111-8111-111111111111", "/data-sheets", true)).toBe(true);
    expect(isNavItemActive("/engineering/11111111-1111-4111-8111-111111111111", "/engineering/baru", true)).toBe(false);
    expect(isNavItemActive("/pantauan-harian", "/pantauan-harian", false)).toBe(true);
    expect(isNavItemActive("/jadwal-marketing", "/jadwal-marketing", false)).toBe(true);
    expect(isNavItemActive("/data-sheets", "/data-sheets", true)).toBe(true);
    expect(isNavItemActive("/marketing", "/", true)).toBe(false);
  });
});

describe("Pengaturan and Daily Inventory per account (owner, 11 Dec 2026)", () => {
  const nav = (opts: Parameters<typeof visibleNavItems>[0]) => visibleNavItems(opts).map((i) => `${i.label}:${i.href}`);

  it("points Pengaturan at the same page for admins and everyone else (the page shows only own password change to non-admins)", () => {
    expect(nav({ isAdmin: false, showKnowledgeGraph: false })).toContain("Pengaturan:/pengaturan");
    expect(nav({ isAdmin: true, showKnowledgeGraph: false })).toContain("Pengaturan:/pengaturan");
    expect(nav({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true, canRequestWo: true })).toEqual([
      "Jadwal Marketing:/jadwal-marketing",
      "Daily Inventory:/data-sheets",
      "Buat WO:/engineering/baru",
      "Buat MR:/engineering/mr/baru",
      "Pengaturan:/pengaturan",
    ]);
  });

  it("drops Daily Inventory and Buat WO for a Marketing-only account while keeping Jadwal Marketing", () => {
    expect(nav({ isAdmin: false, showKnowledgeGraph: false, canOpenDailyInventory: false, canRequestWo: false })).toEqual([
      "Dashboard:/",
      "Jadwal Marketing:/jadwal-marketing",
      "Laporan Resort:/laporan-resort",
      "Marketing:/marketing",
      "Pengaturan:/pengaturan",
    ]);
  });

  it("shows Pantauan Harian right under Dashboard and Jadwal Marketing right under Pantauan Harian (demon, farras, trian, awi, hera)", () => {
    expect(
      nav({
        isAdmin: true,
        showKnowledgeGraph: false,
        canRequestWo: true,
        canOpenDailyInventory: true,
        canViewDashboard: true,
        showDailyMonitorNav: true,
      }),
    ).toEqual([
      "Dashboard:/",
      "Pantauan Harian:/pantauan-harian",
      "Jadwal Marketing:/jadwal-marketing",
      "Daily Inventory:/data-sheets",
      "Buat WO:/engineering/baru",
      "Buat MR:/engineering/mr/baru",
      "Laporan Resort:/laporan-resort",
      "Marketing:/marketing",
      "Pengaturan:/pengaturan",
    ]);
  });

  it("shows Pantauan Harian at top with Jadwal Marketing right below it when Dashboard is hidden", () => {
    expect(
      nav({
        isAdmin: false,
        showKnowledgeGraph: false,
        canRequestWo: false,
        canOpenDailyInventory: true,
        canViewDashboard: false,
        showDailyMonitorNav: true,
      }),
    ).toEqual([
      "Pantauan Harian:/pantauan-harian",
      "Jadwal Marketing:/jadwal-marketing",
      "Daily Inventory:/data-sheets",
      "Laporan Resort:/laporan-resort",
      "Marketing:/marketing",
      "Pengaturan:/pengaturan",
    ]);
  });
});
