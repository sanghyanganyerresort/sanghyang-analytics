import { describe, expect, it } from "vitest";
import { KNOWLEDGE_GRAPH_NAV_COOKIE, knowledgeGraphNavShown, visibleNavItems } from "./app-nav";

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
