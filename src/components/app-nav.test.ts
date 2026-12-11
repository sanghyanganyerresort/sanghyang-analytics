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

  it("still hides Pengaturan from staff, so Knowledge Graph closes the list when the browser has it on", () => {
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: true })).toEqual([
      "/",
      "/data-sheets",
      "/laporan-resort",
      "/marketing",
      "/knowledge-graph",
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

  it("gives Devita (Daily Inventory only) just Daily Inventory, where the Engineering tab holds WO and RAB", () => {
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true }).map((i) => i.href)).toEqual(["/data-sheets"]);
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

  it("gives Daily-Inventory-only accounts such as Devita both Daily Inventory and Buat WO", () => {
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true, canRequestWo: true }).map((i) => i.href)).toEqual([
      "/data-sheets",
      "/engineering/baru",
    ]);
  });

  it("hides Buat WO when the layout does not allow it (read-only gm, owner, direksi) or does not say", () => {
    expect(hrefs({ isAdmin: false, showKnowledgeGraph: true })).not.toContain("/engineering/baru");
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: true, canRequestWo: false }).map((i) => i.href)).not.toContain("/engineering/baru");
    expect(visibleNavItems({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true }).map((i) => i.href)).toEqual(["/data-sheets"]);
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

  it("points Pengaturan straight at Ganti kata sandi for every signed-in non-admin account", () => {
    expect(nav({ isAdmin: false, showKnowledgeGraph: false, canChangePassword: true })).toContain("Pengaturan:/pengaturan/kata-sandi");
    expect(nav({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true, canRequestWo: true, canChangePassword: true })).toEqual([
      "Daily Inventory:/data-sheets",
      "Buat WO:/engineering/baru",
      "Pengaturan:/pengaturan/kata-sandi",
    ]);
  });

  it("keeps the full Pengaturan page for admins, whatever canChangePassword says", () => {
    for (const canChangePassword of [true, false]) {
      const items = nav({ isAdmin: true, showKnowledgeGraph: false, canChangePassword });
      expect(items).toContain("Pengaturan:/pengaturan");
      expect(items).not.toContain("Pengaturan:/pengaturan/kata-sandi");
    }
  });

  it("drops Daily Inventory and Buat WO for a Marketing-only account", () => {
    expect(nav({ isAdmin: false, showKnowledgeGraph: false, canOpenDailyInventory: false, canRequestWo: false, canChangePassword: true })).toEqual([
      "Dashboard:/",
      "Laporan Resort:/laporan-resort",
      "Marketing:/marketing",
      "Pengaturan:/pengaturan/kata-sandi",
    ]);
  });

  it("lights Pengaturan on the password page", () => {
    expect(isNavItemActive("/pengaturan/kata-sandi", "/pengaturan/kata-sandi")).toBe(true);
    expect(isNavItemActive("/pengaturan/kata-sandi", "/pengaturan")).toBe(true);
  });
});
