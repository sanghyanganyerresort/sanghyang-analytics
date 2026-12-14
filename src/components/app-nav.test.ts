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
      "/data-sheets",
      "/laporan-resort",
      "/marketing",
      "/pengaturan",
    ]);
  });

  it("shows Pengaturan for staff too (for own password change), with Knowledge Graph closing the list when the browser has it on", () => {
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: true })).toEqual([
      "/",
      "/data-sheets",
      "/laporan-resort",
      "/marketing",
      "/pengaturan",
      "/knowledge-graph",
    ]);
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: false })).toEqual([
      "/",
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

  it("gives Devita (Daily Inventory only) Daily Inventory and Pengaturan (for own password change)", () => {
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true }).map((i) => i.href)).toEqual([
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
});

describe("Buat WO in the rail for every account except read-only ones (owner, 10 Dec 2026)", () => {
  it("shows Buat WO right under Daily Inventory for staff and admins who may request a WO", () => {
    for (const isAdmin of [true, false]) {
      const items = visibleNavItems({ isAdmin, showKnowledgeGraph: false, canRequestWo: true });
      expect(items.map((i) => i.href).slice(0, 3)).toEqual(["/", "/data-sheets", "/engineering/baru"]);
      expect(items.find((i) => i.href === "/engineering/baru")?.label).toBe("Buat WO");
    }
  });

  it("gives Daily-Inventory-only accounts such as Devita Daily Inventory, Buat WO, and Pengaturan", () => {
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true, canRequestWo: true }).map((i) => i.href)).toEqual([
      "/data-sheets",
      "/engineering/baru",
      "/pengaturan",
    ]);
  });

  it("hides Buat WO when the layout does not allow it (read-only gm, owner, direksi) or does not say", () => {
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: true })).not.toContain("/engineering/baru");
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: true, canRequestWo: false }).map((i) => i.href)).not.toContain("/engineering/baru");
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true }).map((i) => i.href)).toEqual([
      "/data-sheets",
      "/pengaturan",
    ]);
  });

  it("lights Buat WO on the request form and Riwayat WO, and Daily Inventory on other WO/RAB pages", () => {
    expect(isNavItemActive("/engineering/baru", "/engineering/baru")).toBe(true);
    expect(isNavItemActive("/engineering/saya", "/engineering/baru")).toBe(true);
    expect(isNavItemActive("/engineering/baru", "/data-sheets")).toBe(false);
    expect(isNavItemActive("/engineering/saya", "/data-sheets")).toBe(false);
    expect(isNavItemActive("/engineering/11111111-1111-4111-8111-111111111111", "/data-sheets")).toBe(true);
    expect(isNavItemActive("/engineering/11111111-1111-4111-8111-111111111111", "/engineering/baru")).toBe(false);
    expect(isNavItemActive("/data-sheets", "/data-sheets")).toBe(true);
    expect(isNavItemActive("/marketing", "/")).toBe(false);
  });
});

describe("Pengaturan and Daily Inventory per account (owner, 11 Dec 2026)", () => {
  const nav = (opts: Parameters<typeof visibleNavItems>[0]) => visibleNavItems(opts).map((i) => `${i.label}:${i.href}`);

  it("points Pengaturan at the same page for admins and everyone else (the page shows only own password change to non-admins)", () => {
    expect(nav({ isAdmin: false, showKnowledgeGraph: false })).toContain("Pengaturan:/pengaturan");
    expect(nav({ isAdmin: true, showKnowledgeGraph: false })).toContain("Pengaturan:/pengaturan");
    expect(nav({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true, canRequestWo: true })).toEqual([
      "Daily Inventory:/data-sheets",
      "Buat WO:/engineering/baru",
      "Pengaturan:/pengaturan",
    ]);
  });

  it("drops Daily Inventory and Buat WO for a Marketing-only account", () => {
    expect(nav({ isAdmin: false, showKnowledgeGraph: false, canOpenDailyInventory: false, canRequestWo: false })).toEqual([
      "Dashboard:/",
      "Laporan Resort:/laporan-resort",
      "Marketing:/marketing",
      "Pengaturan:/pengaturan",
    ]);
  });

  it("hides only Dashboard when canViewDashboard is false (GM temporary hide) without touching other sections", () => {
    expect(
      nav({
        isAdmin: false,
        showKnowledgeGraph: false,
        canRequestWo: false,
        canOpenDailyInventory: true,
        canViewDashboard: false,
      }),
    ).toEqual([
      "Daily Inventory:/data-sheets",
      "Laporan Resort:/laporan-resort",
      "Marketing:/marketing",
      "Pengaturan:/pengaturan",
    ]);
  });
});
