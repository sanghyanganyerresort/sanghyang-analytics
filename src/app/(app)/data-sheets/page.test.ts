import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hookState = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = hookState.cursor++;
      if (!(idx in hookState.slots)) {
        hookState.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = hookState.slots[idx] as T;
        hookState.slots[idx] = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      };
      return [hookState.slots[idx] as T, setState] as const;
    },
  };
});
const authRuntime = vi.hoisted(() => ({
  user: { id: "u1", role: "staff", propertyId: "prop-1", username: "trian" },
}));

const syncStatesFixture = vi.hoisted(() => ({
  states: [
    { source: "hk", status: "ok", last_checked_at: "2026-12-03T01:00:00Z", last_changed_at: null, error: null, warnings: [], stats: {} },
    { source: "main", status: "ok", last_checked_at: "2026-12-03T01:00:00Z", last_changed_at: null, error: null, warnings: ["Rahasia Main"], stats: { secret: 1 } },
    { source: "bev", status: "error", last_checked_at: "2026-12-03T01:00:00Z", last_changed_at: null, error: "Error Bev", warnings: [], stats: {} },
    { source: "eng", status: "ok", last_checked_at: "2026-12-03T01:00:00Z", last_changed_at: null, error: null, warnings: [], stats: {} },
    { source: "dml", status: "ok", last_checked_at: "2026-12-03T01:00:00Z", last_changed_at: null, error: null, warnings: ["Rahasia DML"], stats: {} },
  ],
}));

vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => authRuntime.user,
}));
vi.mock("@/lib/sheets/queries", () => ({
  getSyncStates: async () => syncStatesFixture.states,
  getDmlSheets: async () => [],
  getDmlCatalogLines: async () => [],
  getHkItems: async () => [],
  getHkMovements: async () => [],
  getDmlLines: async () => [],
  getStoreWebMeta: async () => ({
    schemaReady: true,
    monthModes: {},
    monthUpdatedAt: {},
    itemVersions: {},
    lockedItems: {},
    movementNotes: {},
  }),
  getDmlWebMeta: async () => ({
    schemaReady: true,
    sheetModes: {},
    sheetUpdatedAt: {},
    lineVersions: {},
  }),
  getSheetAuditLogs: async () => ({
    schemaReady: true,
    logs: [],
  }),
}));
vi.mock("./sync-button", () => ({ SyncButton: () => null }));
vi.mock("./auto-open-web-months", () => ({ AutoOpenWebMonths: () => null }));
vi.mock("./warnings-bell", () => ({ WarningsBell: () => null }));
vi.mock("./hk-section", () => ({ HkSection: () => null }));
vi.mock("./dml-section", () => ({ DmlSection: () => null }));
vi.mock("@/lib/engineering/queries", () => ({
  getEngAccess: async () => ({ schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: false }),
  listJobs: async () => [],
}));

import DataSheetsPage from "./page";
import { AutoOpenWebMonths } from "./auto-open-web-months";
import { DmlSection } from "./dml-section";
import { HkSection } from "./hk-section";
import { SheetsDashboardTabs } from "./sheets-dashboard-tabs";
import { SyncButton } from "./sync-button";

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (!isValidElement(node)) return out;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) out.push(el);
  const children = el.props.children as ReactNode;
  if (Array.isArray(children)) {
    for (const child of children) findElements(child, predicate, out);
  } else if (children) {
    findElements(children, predicate, out);
  }
  return out;
}

describe("DataSheetsPage and SheetsDashboardTabs query tab sync", () => {
  beforeEach(() => {
    hookState.slots = [];
    hookState.cursor = 0;
    authRuntime.user = { id: "u1", role: "staff", propertyId: "prop-1", username: "trian" };
  });

  it("keys SheetsDashboardTabs by active ?tab= query so URL changes synchronize the tab", async () => {
    const hkTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    const mainTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "main" }) });
    const dmlTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "dml" }) });
    const invalidTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "unknown" }) });
    const [hkTabs] = findElements(hkTree, (el) => el.type === SheetsDashboardTabs);
    const [mainTabs] = findElements(mainTree, (el) => el.type === SheetsDashboardTabs);
    const [dmlTabs] = findElements(dmlTree, (el) => el.type === SheetsDashboardTabs);
    const [invalidTabs] = findElements(invalidTree, (el) => el.type === SheetsDashboardTabs);

    expect(hkTabs).toBeDefined();
    expect(mainTabs).toBeDefined();
    expect(dmlTabs).toBeDefined();
    expect(invalidTabs).toBeDefined();
    expect(hkTabs.key).toBe("hk");
    expect(mainTabs.key).toBe("main");
    expect(dmlTabs.key).toBe("dml");
    expect(invalidTabs.key).toBe("hk");
  });

  it("updates active tab when initialTab prop changes without remounting", () => {
    const renderTabs = (initialTab: string) => {
      hookState.cursor = 0;
      return SheetsDashboardTabs({
        initialTab,
        states: [],
        dmlSheets: [],
        selectedDmlSheet: undefined,
        dmlLines: [],
        hkItems: [],
        hkUsageGroups: [],
        hkMonths: [],
      });
    };

    let tree = renderTabs("hk");
    let buttons = findElements(tree, (el) => el.type === "button");
    expect(buttons[0].props["aria-pressed"]).toBe(true);
    expect(buttons[1].props["aria-pressed"]).toBe(false);

    tree = renderTabs("dml");
    buttons = findElements(tree, (el) => el.type === "button");
    expect(buttons[0].props["aria-pressed"]).toBe(false);
    expect(buttons[1].props["aria-pressed"]).toBe(true);
  });

  it("renders store tabs between HK and DML and synchronizes store initialTab", () => {
    const stores = [
      { id: "main", label: "Main Store", title: "Main Store", sheetName: "Google Sheets Main Store", items: [], usage: [], months: [] },
      { id: "bev", label: "Minuman (LH)", title: "Gudang Minuman (LH)", sheetName: "Google Sheets Beverages, tab LH", items: [], usage: [], months: [] },
    ];
    const render = (initialTab: string) => {
      hookState.cursor = 0;
      return SheetsDashboardTabs({
        initialTab,
        states: [],
        dmlSheets: [],
        selectedDmlSheet: undefined,
        dmlLines: [],
        hkItems: [],
        hkUsageGroups: [],
        hkMonths: [],
        stores,
      });
    };

    let tree = render("main");
    let buttons = findElements(tree, (el) => el.type === "button");
    expect(buttons.map((b) => b.props.children)).toEqual(["HK", "Main Store", "Minuman (LH)", "DML"]);
    expect(buttons[1].props["aria-pressed"]).toBe(true);

    tree = render("bev");
    buttons = findElements(tree, (el) => el.type === "button");
    expect(buttons[1].props["aria-pressed"]).toBe(false);
    expect(buttons[2].props["aria-pressed"]).toBe(true);
  });

  it("Daily Inventory: SG Food dan SG Bev satu tab SG, Main Store punya tombol Makanan / Minuman / Lain-lain", () => {
    const empty = { items: [], usage: [], months: [] };
    const stores = [
      { id: "main", label: "Main Store", title: "Main Store", sheetName: "Main", ...empty, parts: [
        { id: "makanan", label: "Makanan", items: [], movements: [], usage: [] },
        { id: "minuman", label: "Minuman", items: [], movements: [], usage: [] },
        { id: "lain", label: "Lain-lain", items: [], movements: [], usage: [] },
      ] },
      { id: "sg_food", label: "Food", title: "SG Food", sheetName: "F&B", group: { id: "sg", label: "SG" }, ...empty },
      { id: "sg_bev", label: "Beverage", title: "SG Beverage", sheetName: "F&B", group: { id: "sg", label: "SG" }, ...empty },
      { id: "eng", label: "Engineering", title: "Engineering", sheetName: "Eng", ...empty },
    ];
    const render = (initialTab: string) => {
      hookState.slots = [];
      hookState.cursor = 0;
      return SheetsDashboardTabs({ initialTab, states: [], dmlSheets: [], selectedDmlSheet: undefined, dmlLines: [], hkItems: [], hkUsageGroups: [], hkMonths: [], stores });
    };
    const labels = (tree: ReturnType<typeof render>) => findElements(tree, (el) => el.type === "button").map((b) => b.props.children);
    const pressed = (tree: ReturnType<typeof render>) =>
      findElements(tree, (el) => el.type === "button").filter((b) => b.props["aria-pressed"]).map((b) => b.props.children);

    const main = render("main");
    expect(labels(main)).toEqual(["HK", "Main Store", "SG", "Engineering", "DML", "Semua", "Makanan", "Minuman", "Lain-lain"]);
    expect(pressed(main)).toEqual(["Main Store", "Semua"]);

    // A link to SG Beverage (?tab=sg_bev) opens the SG tab with Bev picked.
    const sg = render("sg_bev");
    expect(labels(sg)).toEqual(["HK", "Main Store", "SG", "Engineering", "DML", "Food", "Beverage"]);
    expect(pressed(sg)).toEqual(["SG", "Beverage"]);
  });

  it("membatasi devita khusus ke tab HK & Engineering dengan canEdit=false, dan memberi canEdit=true khusus trian/demon/farras", async () => {
    authRuntime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", username: "devita" };
    const devitaTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "main" }) });
    const [devitaTabs] = findElements(devitaTree, (el) => el.type === SheetsDashboardTabs);
    expect(devitaTabs).toBeDefined();
    expect(devitaTabs.key).toBe("hk");
    expect(devitaTabs.props.allowHk).toBe(true);
    expect(devitaTabs.props.allowDml).toBe(false);
    expect(devitaTabs.props.canEdit).toBe(false);
    expect((devitaTabs.props.stores as Array<{ id: string }>).map((s) => s.id)).toEqual(["eng"]);
    // Pastikan syncStates lintas gudang (main, bev, dml) tidak bocor ke payload klien devita
    expect((devitaTabs.props.states as Array<{ source: string }>).map((s) => s.source)).toEqual(["hk", "eng"]);
    expect(findElements(devitaTree, (el) => el.type === SyncButton)).toHaveLength(0);

    // Render SheetsDashboardTabs untuk devita: hanya HK Housekeeping & Engineering yang muncul di DOM
    hookState.slots = [];
    hookState.cursor = 0;
    const devitaTabTree = SheetsDashboardTabs({
      initialTab: "eng",
      allowHk: true,
      allowDml: false,
      canEdit: false,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: [{ id: "eng", label: "Engineering", title: "Engineering", sheetName: "Google Sheets Engineering", items: [], usage: [], months: [] }],
    });
    const devitaButtons = findElements(devitaTabTree, (el) => el.type === "button").map((b) => b.props.children);
    expect(devitaButtons).toEqual(["HK", "Engineering"]);

    for (const editor of ["trian", "demon", "farras"]) {
      authRuntime.user = { id: `u-${editor}`, role: editor === "trian" ? "staff" : "admin", propertyId: "prop-1", username: editor };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.props.canEdit, editor).toBe(true);
      expect(tabs.props.allowDml, editor).toBe(true);
      expect(findElements(tree, (el) => el.type === SyncButton), editor).toHaveLength(1);
    }

    for (const nonEditor of ["awi", "fadil"]) {
      authRuntime.user = { id: `u-${nonEditor}`, role: "staff", propertyId: "prop-1", username: nonEditor };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.props.canEdit, nonEditor).toBe(false);
      expect(tabs.props.allowDml, nonEditor).toBe(true);
      expect(findElements(tree, (el) => el.type === SyncButton), nonEditor).toHaveLength(0);
    }

    // Fail-closed saat username kosong: tidak boleh jatuh balik ke semua tab
    authRuntime.user = { id: "u-empty", role: "staff", propertyId: "prop-1", username: "" };
    const emptyUserTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    expect(findElements(emptyUserTree, (el) => el.type === SheetsDashboardTabs)).toHaveLength(0);
  });

  it("mendukung ?tab=sg ke sg_food, menolak ?tab=bev yang dihapus dari Daily Inventory, dan menjaga key HkSection serta ?part= Main Store", async () => {
    const sgTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "sg" }) });
    const [sgTabs] = findElements(sgTree, (el) => el.type === SheetsDashboardTabs);
    expect(sgTabs.key).toBe("sg_food");
    expect(sgTabs.props.initialTab).toBe("sg_food");

    // ?tab=bev tidak lagi ada di STORE_TABS sehingga jatuh balik ke tab bawaan hk (bukan key phantom "bev").
    const bevTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "bev" }) });
    const [bevTabs] = findElements(bevTree, (el) => el.type === SheetsDashboardTabs);
    expect(bevTabs.key).toBe("hk");

    // Devita tetap ditolak mengakses ?tab=sg.
    authRuntime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", username: "devita" };
    const devitaSgTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "sg" }) });
    const [devitaSgTabs] = findElements(devitaSgTree, (el) => el.type === SheetsDashboardTabs);
    expect(devitaSgTabs.key).toBe("hk");

    // ?tab=main&part=makanan mempertahankan key HkSection="main" agar view & draf tidak terhapus saat ganti bagian.
    const empty = { items: [], usage: [], months: [] };
    const mainStores = [
      {
        id: "main",
        label: "Main Store",
        title: "Main Store",
        sheetName: "Main",
        ...empty,
        webMeta: {
          schemaReady: true,
          monthModes: {},
          monthUpdatedAt: {},
          itemVersions: {},
          lockedItems: {},
          lockedPrices: {},
          movementNotes: {},
        },
        parts: [
          { id: "makanan", label: "Makanan", items: [], movements: [], usage: [] },
          { id: "minuman", label: "Minuman", items: [], movements: [], usage: [] },
          { id: "lain", label: "Lain-lain", items: [], movements: [], usage: [] },
        ],
      },
    ];
    hookState.slots = [];
    hookState.cursor = 0;
    const partTree = SheetsDashboardTabs({
      initialTab: "main",
      initialPart: "makanan",
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: mainStores,
    });
    const pressed = findElements(partTree, (el) => el.type === "button")
      .filter((b) => b.props["aria-pressed"])
      .map((b) => b.props.children);
    expect(pressed).toEqual(["Main Store", "Makanan"]);
    const [hkSectionEl] = findElements(partTree, (el) => el.type === HkSection);
    expect(hkSectionEl.key).toBe("main");
    expect(hkSectionEl.props.partId).toBe("makanan");
    expect(hkSectionEl.props.short).toBe("Main Store Makanan");

    // Re-render dengan initialTab tetap "main" namun initialPart berubah dari URL ("minuman" lalu undefined) wajib ikut tersinkron.
    hookState.cursor = 0;
    const partTreeMinuman = SheetsDashboardTabs({
      initialTab: "main",
      initialPart: "minuman",
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: mainStores,
    });
    const pressedMinuman = findElements(partTreeMinuman, (el) => el.type === "button")
      .filter((b) => b.props["aria-pressed"])
      .map((b) => b.props.children);
    expect(pressedMinuman).toEqual(["Main Store", "Minuman"]);

    hookState.cursor = 0;
    const partTreeSemua = SheetsDashboardTabs({
      initialTab: "main",
      initialPart: undefined,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: mainStores,
    });
    const pressedSemua = findElements(partTreeSemua, (el) => el.type === "button")
      .filter((b) => b.props["aria-pressed"])
      .map((b) => b.props.children);
    expect(pressedSemua).toEqual(["Main Store", "Semua"]);
  });

  it("menjalankan mode read-only bersih untuk gm dan owner: tanpa AutoOpenWebMonths, tanpa SyncButton, dan menonaktifkan input web", async () => {
    for (const username of ["gm", "owner"]) {
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
      expect(findElements(tree, (el) => el.type === AutoOpenWebMonths), username).toHaveLength(0);
      expect(findElements(tree, (el) => el.type === SyncButton), username).toHaveLength(0);

      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs, username).toBeDefined();
      expect(tabs.props.readOnly, username).toBe(true);
      expect(tabs.props.canEdit, username).toBe(false);
      expect(tabs.props.autoOpeningDml, username).toBe(false);
      expect(tabs.props.allowHk, username).toBe(true);
      expect(tabs.props.allowDml, username).toBe(true);
      expect((tabs.props.stores as Array<{ id: string }>).map((s) => s.id), username).toEqual([
        "main",
        "kitchen",
        "sg_food",
        "sg_bev",
        "bar",
        "dbc",
        "bistro",
        "eng",
      ]);
    }

    // Pastikan SheetsDashboardTabs meneruskan readOnly=true dan enableWebInput=false ke HkSection serta readOnly=true ke DmlSection.
    hookState.slots = [];
    hookState.cursor = 0;
    const hkReadOnlyTree = SheetsDashboardTabs({
      initialTab: "hk",
      allowHk: true,
      allowDml: true,
      canEdit: false,
      readOnly: true,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      todayIso: "2026-12-06",
    });
    const [hkEl] = findElements(hkReadOnlyTree, (el) => el.type === HkSection);
    expect(hkEl.props.readOnly).toBe(true);
    expect(hkEl.props.enableWebInput).toBe(false);

    hookState.slots = [];
    hookState.cursor = 0;
    const dmlReadOnlyTree = SheetsDashboardTabs({
      initialTab: "dml",
      allowHk: true,
      allowDml: true,
      canEdit: false,
      readOnly: true,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      todayIso: "2026-12-06",
    });
    const [dmlEl] = findElements(dmlReadOnlyTree, (el) => el.type === DmlSection);
    expect(dmlEl.props.readOnly).toBe(true);
  });
});
