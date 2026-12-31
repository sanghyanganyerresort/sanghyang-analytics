import { renderToStaticMarkup } from "react-dom/server";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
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
  redirects: [] as string[],
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    authRuntime.redirects.push(url);
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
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
const mockHkItems = vi.hoisted(() => ({
  byStore: {} as Record<string, Array<Record<string, unknown>>>,
  movementsByStore: {} as Record<string, Array<Record<string, unknown>>>,
  monthModesByStore: {} as Record<string, Record<string, "web" | "sheet">>,
  outgoingDiscrepancies: [] as Array<Record<string, unknown>>,
  getOutgoingDay1To8DiscrepanciesForProperty: vi.fn<
    (propertyId: string, todayIso: string, allowedStores?: readonly string[]) => Promise<Array<Record<string, unknown>>>
  >(async (): Promise<Array<Record<string, unknown>>> => mockHkItems.outgoingDiscrepancies),
  getHkItemsCalls: [] as string[],
  dmlSheets: [] as Array<Record<string, unknown>>,
  dmlSheetModes: {} as Record<string, "web" | "sheet">,
  dmlLinesBySheet: {} as Record<string, Array<Record<string, unknown>>>,
  getDmlVhpPurchasesForWindow: vi.fn(async (_propId: string, dateFrom: string, dateTo: string) => ({
    dateFrom,
    dateTo,
    rows: [],
    vhpLastSyncedAt: null,
    vhpBusinessDate: null,
    vhpClosedMaxDate: null,
  })),
}));

vi.mock("@/lib/sheets/queries", () => ({
  getSyncStates: async () => syncStatesFixture.states,
  getDmlSheets: async () => mockHkItems.dmlSheets,
  getDmlCatalogLines: async () => [],
  getHkItems: async (_propId: string, store?: string) => {
    mockHkItems.getHkItemsCalls.push(store ?? "hk");
    return mockHkItems.byStore[store ?? "hk"] ?? [];
  },
  getHkMovements: async (_propId: string, store?: string) => mockHkItems.movementsByStore[store ?? "hk"] ?? [],
  getStoreTransfers: async () => ({ schemaReady: true, transfers: [] }),
  getOutgoingDay1To8DiscrepanciesForProperty: mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty,
  getDmlLines: async (_propId: string, sheetName: string) => mockHkItems.dmlLinesBySheet[sheetName] ?? [],
  getDmlVhpPurchasesForWindow: mockHkItems.getDmlVhpPurchasesForWindow,
  getStoreWebMeta: async (_propId: string, store?: string) => ({
    schemaReady: true,
    monthModes: mockHkItems.monthModesByStore[store ?? "hk"] ?? {},
    monthUpdatedAt: {},
    itemVersions: {},
    lockedItems: {},
    movementNotes: {},
  }),
  getDmlWebMeta: async () => ({
    schemaReady: true,
    sheetModes: mockHkItems.dmlSheetModes,
    sheetUpdatedAt: {},
    lineVersions: {},
  }),
  getSheetAuditLogs: async () => ({
    schemaReady: true,
    logs: [],
  }),
}));
const mockPosAudit = vi.hoisted(() => ({
  getVhpPosDailyAuditSummary: vi.fn(async () => ({
    schemaReady: true,
    rows: [] as Array<Record<string, unknown>>,
    totals: {
      totalSales: 0,
      totalCogs: 0,
      costedCount: 0,
      missingRecipeCount: 0,
      packageHeaderCount: 0,
      openItemCount: 0,
    },
  })),
  getVhpInventoryAuditAlerts: vi.fn(async () => ({
    schemaReady: true,
    alerts: [] as Array<Record<string, unknown>>,
  })),
}));

const mockHkVhpRooms = vi.hoisted(() => ({
  getHkVhpRoomBreakdownForMonth: vi.fn(async () => ({
    days: [] as Array<Record<string, unknown>>,
    schemaReady: true,
  })),
}));

vi.mock("@/lib/sheets/hk-vhp-room-breakdown", () => ({
  getHkVhpRoomBreakdownForMonth: mockHkVhpRooms.getHkVhpRoomBreakdownForMonth,
}));
vi.mock("@/lib/sheets/vhp-master-queries", () => ({
  getVhpPosDailyAuditSummary: mockPosAudit.getVhpPosDailyAuditSummary,
  getVhpInventoryAuditAlerts: mockPosAudit.getVhpInventoryAuditAlerts,
}));
vi.mock("./sync-button", () => ({ SyncButton: () => null }));
vi.mock("./auto-open-web-months", () => ({ AutoOpenWebMonths: () => null }));
vi.mock("./hk-section", () => ({ HkSection: () => null }));
vi.mock("./dml-section", () => ({ DmlSection: () => null }));
vi.mock("./master-barang-section", () => ({ MasterBarangSection: () => null }));
vi.mock("./check-cogs-section", () => ({ CheckCogsSection: () => null }));
vi.mock("./manual-menu-cogs-section", () => ({ ManualMenuCogsSection: () => null }));
vi.mock("./out-cogs-section", () => ({ OutCogsSection: () => null }));
vi.mock("./receiving-summary-section", () => ({ ReceivingSummarySection: () => null }));
vi.mock("@/lib/engineering/queries", () => ({
  getEngAccess: async () => ({ schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: false }),
  listJobs: async () => [],
}));

import DataSheetsPage from "./page";
import { AutoOpenWebMonths } from "./auto-open-web-months";
import { CheckCogsSection } from "./check-cogs-section";
import { DmlSection } from "./dml-section";
import { HkSection } from "./hk-section";
import { ManualMenuCogsSection } from "./manual-menu-cogs-section";
import { MasterBarangSection } from "./master-barang-section";
import { OutCogsSection } from "./out-cogs-section";
import { ALL_DATA_SHEET_STOCK_STORES } from "@/lib/auth/capabilities";
import { OutgoingDiscrepancyBell } from "./outgoing-discrepancy-bell";
import { ReceivingSummarySection } from "./receiving-summary-section";
import { SheetsDashboardTabs } from "./sheets-dashboard-tabs";
import { SyncButton } from "./sync-button";
import { TopBarActions } from "@/components/topbar-actions";

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) {
    for (const item of node) findElements(item, predicate, out);
    return out;
  }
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
    mockHkItems.byStore = {};
    mockHkItems.movementsByStore = {};
    mockHkItems.monthModesByStore = {};
    mockHkItems.outgoingDiscrepancies = [];
    mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mockClear();
    mockHkItems.getHkItemsCalls = [];
    mockHkItems.dmlSheets = [];
    mockHkItems.dmlSheetModes = {};
    mockHkItems.dmlLinesBySheet = {};
    mockHkItems.getDmlVhpPurchasesForWindow.mockReset();
    mockHkItems.getDmlVhpPurchasesForWindow.mockImplementation(
      async (_propId: string, dateFrom: string, dateTo: string) => ({
        dateFrom,
        dateTo,
        rows: [],
        vhpLastSyncedAt: null,
        vhpBusinessDate: null,
        vhpClosedMaxDate: null,
      }),
    );
    authRuntime.redirects = [];
    mockPosAudit.getVhpPosDailyAuditSummary.mockReset();
    mockPosAudit.getVhpPosDailyAuditSummary.mockResolvedValue({
      schemaReady: true,
      rows: [],
      totals: {
        totalSales: 0,
        totalCogs: 0,
        costedCount: 0,
        missingRecipeCount: 0,
        packageHeaderCount: 0,
        openItemCount: 0,
      },
    });
    mockPosAudit.getVhpInventoryAuditAlerts.mockReset();
    mockPosAudit.getVhpInventoryAuditAlerts.mockResolvedValue({
      schemaReady: true,
      alerts: [],
    });
    mockHkVhpRooms.getHkVhpRoomBreakdownForMonth.mockReset();
    mockHkVhpRooms.getHkVhpRoomBreakdownForMonth.mockResolvedValue({
      days: [],
      schemaReady: true,
    });
    authRuntime.user = { id: "u1", role: "staff", propertyId: "prop-1", username: "trian" };
  });

  it("memberi tombol Buat WO & Riwayat WO di baris tab untuk akun biasa, hanya Riwayat WO untuk GM, dan mengalihkan Direksi ke /", async () => {
    const staffTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    const [staffTabs] = findElements(staffTree, (el) => el.type === SheetsDashboardTabs);
    expect(staffTabs.props.canRequestWo).toBe(true);
    expect(staffTabs.props.canViewWoHistory).toBe(true);

    authRuntime.user = { id: "u-gm", role: "staff", propertyId: "prop-1", username: "gm" };
    const roTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    const [roTabs] = findElements(roTree, (el) => el.type === SheetsDashboardTabs);
    expect(roTabs.props.canRequestWo, "gm").toBe(false);
    expect(roTabs.props.canViewWoHistory, "gm").toBe(true);

    for (const username of ["direksi"]) {
      authRuntime.redirects = [];
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };
      await expect(DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) }), username).rejects.toThrow(
        "NEXT_REDIRECT:/",
      );
      expect(authRuntime.redirects, username).toEqual(["/"]);
    }
  });

  it("menampilkan Buat WO & MR sebagai tautan di strip aksi, terpisah dari CHECK COGS, dan Riwayat WO/MR + Pantauan Harian untuk GM", () => {
    const html = renderToStaticMarkup(
      SheetsDashboardTabs({
        initialTab: "hk",
        states: [],
        dmlSheets: [],
        selectedDmlSheet: undefined,
        dmlLines: [],
        hkItems: [],
        hkUsageGroups: [],
        hkMonths: [],
        stores: [],
        allowCheckCogs: true,
        canRequestWo: true,
        canViewDailyMonitor: true,
      } as unknown as Parameters<typeof SheetsDashboardTabs>[0]),
    );
    const woTag = html.match(/<a[^>]*data-request-wo[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(woTag).toContain('href="/engineering/baru"');
    expect(woTag).toContain("Buat WO");
    expect(html.indexOf("CHECK COGS")).toBeLessThan(html.indexOf("Buat WO"));
    const historyTag = html.match(/<a[^>]*data-wo-history[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(historyTag).toContain('href="/engineering/saya"');
    expect(historyTag).toContain("Riwayat WO");
    expect(html.indexOf("Buat WO")).toBeLessThan(html.indexOf("Riwayat WO"));
    const mrTag = html.match(/<a[^>]*data-request-mr[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(mrTag).toContain('href="/engineering/mr/baru"');
    expect(mrTag).toContain("Buat MR");
    const mrHistoryTag = html.match(/<a[^>]*data-mr-history[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(mrHistoryTag).toContain('href="/engineering/mr"');
    expect(mrHistoryTag).toContain("Riwayat MR");
    const monitorTag = html.match(/<a[^>]*data-daily-monitor[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(monitorTag).toContain('href="/pantauan-harian"');
    expect(monitorTag).toContain("Pantauan GM");

    const gmHistoryOnly = renderToStaticMarkup(
      SheetsDashboardTabs({
        initialTab: "hk",
        states: [],
        dmlSheets: [],
        selectedDmlSheet: undefined,
        dmlLines: [],
        hkItems: [],
        hkUsageGroups: [],
        hkMonths: [],
        stores: [],
        readOnly: true,
        canRequestWo: false,
        canViewWoHistory: true,
        canViewDailyMonitor: true,
      } as unknown as Parameters<typeof SheetsDashboardTabs>[0]),
    );
    expect(gmHistoryOnly).not.toContain("Buat WO");
    expect(gmHistoryOnly).not.toContain("Buat MR");
    expect(gmHistoryOnly.match(/<a[^>]*data-wo-history[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "").toContain('href="/engineering/saya"');
    expect(gmHistoryOnly.match(/<a[^>]*data-mr-history[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "").toContain('href="/engineering/mr"');
    const gmMonitorTag = gmHistoryOnly.match(/<a[^>]*data-daily-monitor[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(gmMonitorTag).toContain('href="/pantauan-harian"');
    expect(gmMonitorTag).toContain("Pantauan Harian");

    const without = renderToStaticMarkup(
      SheetsDashboardTabs({
        initialTab: "hk", states: [], dmlSheets: [], selectedDmlSheet: undefined, dmlLines: [], hkItems: [],
        hkUsageGroups: [], hkMonths: [], stores: [], canRequestWo: false,
      } as unknown as Parameters<typeof SheetsDashboardTabs>[0]),
    );
    expect(without).not.toContain("Buat WO");
    expect(without).not.toContain("Riwayat WO");
    expect(without).not.toContain("Buat MR");
    expect(without).not.toContain("Riwayat MR");
  });

  it("menampilkan Buat WO dan Riwayat WO berdampingan juga di tata letak panel departemen (dan Riwayat WO saja untuk GM)", () => {
    const store = (id: string) => ({ id, label: id.toUpperCase(), title: id, sheetName: id, items: [], usage: [], months: [] });
    const stores = ["spa", "bistro", "room", "dbar", "eng"].map(store);
    const render = (canRequestWo: boolean, canViewWoHistory?: boolean) => {
      hookState.slots = [];
      hookState.cursor = 0;
      return renderToStaticMarkup(
        SheetsDashboardTabs({
          initialTab: "spa", states: [], dmlSheets: [], selectedDmlSheet: undefined, dmlLines: [], hkItems: [],
          hkUsageGroups: [], hkMonths: [], stores, canRequestWo, canViewWoHistory,
        } as unknown as Parameters<typeof SheetsDashboardTabs>[0]),
      );
    };
    const html = render(true);
    expect(html).toContain("aria-haspopup");
    expect(html).toMatch(/<a[^>]*data-request-wo[^>]*href="\/engineering\/baru"|<a[^>]*href="\/engineering\/baru"[^>]*data-request-wo/);
    expect(html.match(/<a[^>]*data-wo-history[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "").toContain('href="/engineering/saya"');
    const gmPanel = render(false, true);
    expect(gmPanel).not.toContain("Buat WO");
    expect(gmPanel.match(/<a[^>]*data-wo-history[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "").toContain('href="/engineering/saya"');
    const without = render(false);
    expect(without).not.toContain("Buat WO");
    expect(without).not.toContain("Riwayat WO");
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
    expect(buttons.map((b) => b.props.children)).toEqual(["Housekeeping (HK)", "Main Store", "Minuman (LH)", "DML"]);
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
    expect(labels(main)).toEqual(["Housekeeping (HK)", "Main Store", "SG", "Engineering", "DML", "Semua", "Makanan", "Minuman", "Lain-lain"]);
    expect(pressed(main)).toEqual(["Main Store", "Semua"]);

    // A link to SG Beverage (?tab=sg_bev) opens the SG tab with Bev picked.
    const sg = render("sg_bev");
    expect(labels(sg)).toEqual(["Housekeeping (HK)", "Main Store", "SG", "Engineering", "DML", "Food", "Beverage"]);
    expect(pressed(sg)).toEqual(["SG", "Beverage"]);
  });

  it("membatasi devita khusus ke tab HK, Engineering, dan Laundry dengan canEdit=false, dan memberi canEdit=true khusus editor", async () => {
    authRuntime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", username: "devita" };
    const devitaTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "main" }) });
    const [devitaTabs] = findElements(devitaTree, (el) => el.type === SheetsDashboardTabs);
    expect(devitaTabs).toBeDefined();
    expect(devitaTabs.key).toBe("hk");
    expect(devitaTabs.props.allowHk).toBe(true);
    expect(devitaTabs.props.allowDml).toBe(false);
    expect(devitaTabs.props.canEdit).toBe(false);
    expect((devitaTabs.props.stores as Array<{ id: string }>).map((s) => s.id)).toEqual(["eng", "laundry"]);
    // Pastikan syncStates lintas gudang (main, bev, dml) tidak bocor ke payload klien devita
    expect((devitaTabs.props.states as Array<{ source: string }>).map((s) => s.source)).toEqual(["hk", "eng"]);
    // Tombol Tarik Data Sekarang terbuka untuk semua akun Daily Inventory (pemilik, 11 Des 2026).
    expect(findElements(devitaTree, (el) => el.type === SyncButton)).toHaveLength(1);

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
    expect(devitaButtons).toEqual(["Housekeeping (HK)", "Engineering"]);

    for (const editor of ["awi", "trian", "hera", "amy", "demon", "farras"]) {
      authRuntime.user = {
        id: `u-${editor}`,
        role: editor === "demon" || editor === "farras" ? "admin" : "staff",
        propertyId: "prop-1",
        username: editor,
      };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.props.canEdit, editor).toBe(true);
      expect(tabs.props.allowHk, editor).toBe(true);
      expect(tabs.props.allowDml, editor).toBe(true);
      expect(tabs.props.allowMasterCatalog, editor).toBe(true);
      expect(tabs.props.allowCheckCogs, editor).toBe(true);
      expect(tabs.props.allowOutCogs, editor).toBe(true);
      expect(tabs.props.allowManualMenuCogs, editor).toBe(true);
      const syncButtons = findElements(tree, (el) => el.type === SyncButton);
      expect(syncButtons, editor).toHaveLength(1);
      expect(syncButtons[0].props.enableCompanionSync, editor).toBe(editor !== "amy");
      if (editor === "amy") {
        expect(tabs.props.canRequestWo, editor).toBe(false);
        expect(tabs.props.canViewWoHistory, editor).toBe(false);
        expect(tabs.props.canViewDailyMonitor, editor).toBe(false);
        expect((tabs.props.stores as unknown[]).length, editor).toBe(18);
      }
    }

    for (const nonEditor of ["staf_baru"]) {
      authRuntime.user = { id: `u-${nonEditor}`, role: "staff", propertyId: "prop-1", username: nonEditor };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.props.canEdit, nonEditor).toBe(false);
      expect(tabs.props.allowDml, nonEditor).toBe(true);
      expect(findElements(tree, (el) => el.type === SyncButton), nonEditor).toHaveLength(1);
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

  it("menjalankan mode read-only penuh untuk gm (fitur tampilan identik dengan Demon, tanpa mutasi) dan mengalihkan Direksi (direksi) ke /", async () => {
    for (const username of ["direksi"]) {
      authRuntime.redirects = [];
      authRuntime.user = { id: `u-${username}`, role: "admin", propertyId: "prop-1", username };
      await expect(DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) }), username).rejects.toThrow(
        "NEXT_REDIRECT:/",
      );
      expect(authRuntime.redirects, username).toEqual(["/"]);
    }

    authRuntime.user = { id: "u-gm", role: "staff", propertyId: "prop-1", username: "gm" };
    const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    expect(findElements(tree, (el) => el.type === AutoOpenWebMonths), "gm").toHaveLength(0);
    expect(findElements(tree, (el) => el.type === SyncButton), "gm").toHaveLength(0);

    const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
    expect(tabs, "gm").toBeDefined();
    expect(tabs.props.readOnly, "gm").toBe(true);
    expect(tabs.props.canEdit, "gm").toBe(false);
    expect(tabs.props.autoOpeningDml, "gm").toBe(false);
    expect(tabs.props.allowHk, "gm").toBe(true);
    expect(tabs.props.allowDml, "gm").toBe(true);
    expect((tabs.props.stores as Array<{ id: string }>).map((s) => s.id), "gm").toEqual([
      "main",
      "kitchen",
      "sg_food",
      "sg_bev",
      "bar",
      "dbc",
      "bistro",
      "eng",
      "security",
      "spa",
      "banquet",
      "laundry",
      "hrd",
      "souvenir",
      "sport",
      "admin",
      "sales",
      "front_office",
    ]);

    // Pastikan SheetsDashboardTabs meneruskan readOnly=true namun enableWebInput=true ke HkSection (HK & Engineering Store)
    // agar GM melihat tampilan identik dengan Demon tanpa bisa klik input, serta readOnly=true ke DmlSection.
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
    expect(hkEl.props.enableWebInput).toBe(true);

    hookState.slots = [];
    hookState.cursor = 0;
    const engReadOnlyTree = SheetsDashboardTabs({
      initialTab: "eng",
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
      stores: [
        {
          id: "eng",
          label: "Engineering Store",
          title: "Engineering Store",
          sheetName: "Google Sheets Engineering",
          items: [],
          usage: [],
          months: ["2026-12-01"],
          activeMonth: "2026-12-01",
          webMeta: {
            schemaReady: true,
            monthModes: { "2026-12-01": "web" },
            monthUpdatedAt: {},
            itemVersions: {},
            lockedItems: {},
            lockedPrices: {},
            movementNotes: {},
          },
        },
      ],
    });
    const [engEl] = findElements(engReadOnlyTree, (el) => el.type === HkSection);
    expect(engEl.props.readOnly).toBe(true);
    expect(engEl.props.enableWebInput).toBe(true);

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

  it("tidak membuka lembar DML Input Web otomatis karena DML berjalan dari Google Sheet mulai 13/12/2026", async () => {
    const todayMonth = `${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }).slice(0, 7)}-01`;
    const allStores = [
      "hk",
      "main",
      "kitchen",
      "sg_food",
      "sg_bev",
      "bar",
      "dbc",
      "bistro",
      "eng",
      "security",
      "spa",
      "banquet",
      "laundry",
      "hrd",
      "souvenir",
      "sport",
      "admin",
      "sales",
      "front_office",
    ];
    for (const s of allStores) {
      mockHkItems.monthModesByStore[s] = { [todayMonth]: "web" };
    }
    authRuntime.user = { id: "u-trian", role: "staff", propertyId: "prop-1", username: "trian" };
    const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "dml" }) });
    const autoOpenEls = findElements(tree, (el) => el.type === AutoOpenWebMonths);
    expect(autoOpenEls).toHaveLength(0);
    const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
    expect(tabs.props.autoOpeningDml).toBe(false);
  });

  it("menyaring DML khusus Google Sheet mulai 13/12/2026 dan menarik pembelian VHP periode H+1 s.d. H+5", async () => {
    mockHkItems.dmlSheets = [
      { sheet_name: "20-12-26", list_date: "2026-12-20", total_request: 15000000, sheet_grand_total: 15000000, line_count: 20, outlets: [], warnings: [] },
      { sheet_name: "13-12-26", list_date: "2026-12-13", total_request: 34876706, sheet_grand_total: 34876706, line_count: 158, outlets: [], warnings: [] },
      { sheet_name: "06-12-26", list_date: "2026-12-06", total_request: 48521152, sheet_grand_total: 38597152, line_count: 185, outlets: [], warnings: [] },
      { sheet_name: "03-12-26", list_date: "2026-12-03", total_request: 0, sheet_grand_total: 0, line_count: 0, outlets: [], warnings: [] },
      { sheet_name: "16-12-26", list_date: "2026-12-16", total_request: 0, sheet_grand_total: 0, line_count: 0, outlets: [], warnings: [] },
    ];
    mockHkItems.dmlSheetModes = {
      "20-12-26": "sheet",
      "13-12-26": "sheet",
      "06-12-26": "sheet",
      "03-12-26": "web",
      "16-12-26": "web",
    };

    const tree13 = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "dml", dml: "13-12-26" }) });
    const [tabs13] = findElements(tree13, (el) => el.type === SheetsDashboardTabs);
    const visibleSheets = tabs13.props.dmlSheets as Array<{ sheet_name: string }>;
    expect(visibleSheets.map((s) => s.sheet_name)).toEqual(["20-12-26", "13-12-26"]);
    expect((tabs13.props.selectedDmlSheet as { sheet_name: string }).sheet_name).toBe("13-12-26");
    expect(mockHkItems.getDmlVhpPurchasesForWindow).toHaveBeenCalledWith(
      "prop-1",
      "2026-12-14",
      "2026-12-18",
      "2027-01-12",
    );

    // Bila query ?dml= menunjuk tab lama (< 13 Des) atau lembar web, otomatis jatuh ke lembar Google Sheet terbaru (20-12-26 -> VHP 21-25 Des).
    mockHkItems.getDmlVhpPurchasesForWindow.mockClear();
    const treeFallback = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "dml", dml: "06-12-26" }) });
    const [tabsFallback] = findElements(treeFallback, (el) => el.type === SheetsDashboardTabs);
    expect((tabsFallback.props.selectedDmlSheet as { sheet_name: string }).sheet_name).toBe("20-12-26");
    expect(mockHkItems.getDmlVhpPurchasesForWindow).toHaveBeenCalledWith(
      "prop-1",
      "2026-12-21",
      "2026-12-25",
      "2027-01-19",
    );
  });

  it("tidak menampilkan kartu peringatan Google Sheet untuk bagian stok yang tarikannya sudah dihentikan", async () => {
    const prevDml = process.env.GOOGLE_SHEET_DML_ID;
    const prevHk = process.env.GOOGLE_SHEET_HK_ID;
    const prevEng = process.env.GOOGLE_SHEET_ENG_ID;
    try {
      process.env.GOOGLE_SHEET_DML_ID = "dml-sheet-id";
      delete process.env.GOOGLE_SHEET_HK_ID;
      delete process.env.GOOGLE_SHEET_ENG_ID;
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
      const cards = findElements(tree, (el) => typeof el.type === "function" && el.type.name === "StatusCard");
      expect(cards).toHaveLength(0);
    } finally {
      if (prevDml === undefined) delete process.env.GOOGLE_SHEET_DML_ID;
      else process.env.GOOGLE_SHEET_DML_ID = prevDml;
      if (prevHk === undefined) delete process.env.GOOGLE_SHEET_HK_ID;
      else process.env.GOOGLE_SHEET_HK_ID = prevHk;
      if (prevEng === undefined) delete process.env.GOOGLE_SHEET_ENG_ID;
      else process.env.GOOGLE_SHEET_ENG_ID = prevEng;
    }
  });

  it("menjaga key HkSection='hk' stabil saat pindah bagian HK dan tetap menampilkan tombol jenis pada tab grup seperti Sunset Grill", () => {
    const empty = { items: [], usage: [], months: [] };
    const hkParts = [
      { id: "material", label: "Material", items: [], movements: [], usage: [] },
      { id: "food", label: "Food", items: [], movements: [], usage: [] },
    ];
    hookState.slots = [];
    hookState.cursor = 0;
    const hkSemua = SheetsDashboardTabs({
      initialTab: "hk",
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      hkParts,
    });
    const [hkElSemua] = findElements(hkSemua, (el) => el.type === HkSection);
    expect(hkElSemua.key).toBe("hk");

    hookState.cursor = 0;
    const hkMaterial = SheetsDashboardTabs({
      initialTab: "hk",
      initialPart: "material",
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      hkParts,
    });
    const [hkElMaterial] = findElements(hkMaterial, (el) => el.type === HkSection);
    expect(hkElMaterial.key).toBe("hk");
    expect(hkElMaterial.props.partId).toBe("material");

    const groupedStores = [
      {
        id: "sg_food",
        label: "Food",
        title: "SG Food",
        sheetName: "F&B",
        group: { id: "sg", label: "Sunset Grill" },
        ...empty,
        parts: [
          { id: "food", label: "Food", items: [], movements: [], usage: [] },
          { id: "lain", label: "Lain-lain", items: [], movements: [], usage: [] },
        ],
      },
      {
        id: "sg_bev",
        label: "Beverage",
        title: "SG Beverage",
        sheetName: "F&B",
        group: { id: "sg", label: "Sunset Grill" },
        ...empty,
      },
    ];
    hookState.slots = [];
    hookState.cursor = 0;
    const sgFiltered = SheetsDashboardTabs({
      initialTab: "sg_food",
      initialPart: "food",
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: groupedStores,
    });
    const sgButtons = findElements(sgFiltered, (el) => el.type === "button").map((b) => b.props.children);
    expect(sgButtons).toContain("Semua");
    expect(sgButtons).toContain("Lain-lain");
    const sgPressed = findElements(sgFiltered, (el) => el.type === "button")
      .filter((b) => b.props["aria-pressed"])
      .map((b) => b.props.children);
    expect(sgPressed).toEqual(["Sunset Grill", "Food", "Food"]);
  });

  it("tidak menyuruh editor menekan Tarik Data Sekarang saat divisi stok kosong karena tarikan Google Sheet stok sudah dihentikan", () => {
    const emptyStores = [
      { id: "spa", label: "Spa", title: "Spa", sheetName: "Stok Spa", items: [], usage: [], months: [] },
    ];
    hookState.slots = [];
    hookState.cursor = 0;
    const editorTree = SheetsDashboardTabs({
      initialTab: "spa",
      canEdit: true,
      readOnly: false,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: emptyStores,
    });
    const editorTexts = findElements(editorTree, (el) => el.type === "p")
      .map((p) => String(p.props.children ?? ""))
      .join(" ");
    expect(editorTexts).not.toContain("Tarik Data Sekarang");
    expect(editorTexts).toContain("Belum ada data stok untuk divisi ini.");

    hookState.slots = [];
    hookState.cursor = 0;
    const viewerTree = SheetsDashboardTabs({
      initialTab: "spa",
      canEdit: false,
      readOnly: true,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: emptyStores,
    });
    const viewerTexts = findElements(viewerTree, (el) => el.type === "p")
      .map((p) => String(p.props.children ?? ""))
      .join(" ");
    expect(viewerTexts).toBe("Belum ada data stok untuk divisi ini.");
  });

  it("menjadikan tab Engineering, HK, dan SG Food/Beverage bersih tanpa tombol sub-bagian jenis barang (pemilik, 8 Des 2026)", async () => {
    mockHkItems.byStore = {
      hk: [
        { period_month: "2026-12-01", item_code: "3316012", item_name: "Bath Mat", unit: "Pcs", stock_awal: 210, total_in: 0, total_out: 0, stock_akhir: 210, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "4460004", item_name: "Gas Lpg Elpiji 12 Kg", unit: "Tank", stock_awal: 40, total_in: 0, total_out: 0, stock_akhir: 40, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "1107005", item_name: "Gula Sachet @250sac /pack", unit: "Pack", stock_awal: 163, total_in: 0, total_out: 0, stock_akhir: 163, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "2200004", item_name: "Air Mineral 19 Ltr", unit: "Gln", stock_awal: null, total_in: 0, total_out: 0, stock_akhir: null, average_price: null, stock_value: 0 },
      ],
      eng: [
        { period_month: "2026-12-01", item_code: "3306030", item_name: "Baterai Alkalin A2", unit: "Pcs", stock_awal: 28, total_in: 0, total_out: 0, stock_akhir: 28, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "4457021", item_name: "Paku 12 Cm", unit: "Kg", stock_awal: 3.9, total_in: 0, total_out: 0, stock_akhir: 3.9, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "5501029", item_name: "Semen", unit: "Zak", stock_awal: 5.8, total_in: 0, total_out: 0, stock_akhir: 5.8, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "2200004", item_name: "Air Mineral 19 Ltr", unit: "Gln", stock_awal: 1, total_in: 0, total_out: 0, stock_akhir: 1, average_price: null, stock_value: 0 },
      ],
      sg_food: [
        { period_month: "2026-12-01", item_code: "1107088", item_name: "Angciu", unit: "Btl", stock_awal: 0.3, total_in: 0, total_out: 0, stock_akhir: 0.3, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "SFW-TUNA-CAN", item_name: "Tuna Can", unit: null, stock_awal: 1, total_in: 0, total_out: 0, stock_akhir: 1, average_price: null, stock_value: 0 },
      ],
      sg_bev: [
        { period_month: "2026-12-01", item_code: "2200004", item_name: "Air Mineral 19 Ltr", unit: "Gln", stock_awal: 0, total_in: 0, total_out: 0, stock_akhir: 0, average_price: null, stock_value: 0 },
      ],
      bar: [
        { period_month: "2026-12-01", item_code: "2200001", item_name: "Air Mineral 330 Ml", unit: "Btl", stock_awal: 36, total_in: 0, total_out: 0, stock_akhir: 36, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "BRW-RED-LABEL", item_name: "Red label", unit: null, stock_awal: 1, total_in: 0, total_out: 0, stock_akhir: 1, average_price: null, stock_value: 0 },
      ],
    };
    const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "sg_food" }) });
    const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
    const stores = tabs.props.stores as Array<{ id: string; parts?: Array<{ id: string }>; items: unknown[] }>;
    const engStore = stores.find((s) => s.id === "eng");
    const sgFood = stores.find((s) => s.id === "sg_food");
    const sgBev = stores.find((s) => s.id === "sg_bev");
    const barStore = stores.find((s) => s.id === "bar");
    expect(engStore?.parts).toBeUndefined();
    expect(engStore?.items).toHaveLength(4);
    // Sunset Grill (F&B Food & Beverage) memiliki section Bahan Baku + Barang Setengah Jadi; non-F&B (Eng/HK/Bar) tetap tanpa sub-bagian.
    expect(sgFood?.parts?.map((p) => p.id)).toEqual(["bahan", "semi_finished"]);
    expect(sgFood?.items).toHaveLength(2);
    expect(sgBev?.parts?.map((p) => p.id)).toEqual(["bahan", "semi_finished"]);
    expect(sgBev?.items).toHaveLength(1);
    expect(barStore?.parts).toBeUndefined();
    expect(barStore?.items).toHaveLength(2);
    expect(tabs.props.hkParts).toBeUndefined();
    expect(tabs.props.hkItems as unknown[]).toHaveLength(4);
  });

  it("memisahkan Bistro menjadi Food, Beverage, dan Barang Setengah Jadi (tanpa tombol Semua)", async () => {
    mockHkItems.byStore = {
      bistro: [
        { period_month: "2026-12-01", item_code: "1107003", item_name: "Gula Pasir", unit: "Kg", stock_awal: 5, total_in: 0, total_out: 0, stock_akhir: 5, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "BSW-TAMBAHAN", item_name: "Item Tambahan Web", unit: "Pcs", stock_awal: 1, total_in: 0, total_out: 0, stock_akhir: 1, average_price: null, stock_value: 0 },
        { period_month: "2026-12-01", item_code: "2200004", item_name: "Air Mineral 19 Ltr", unit: "Gln", stock_awal: 1, total_in: 0, total_out: 0, stock_akhir: 1, average_price: null, stock_value: 0 },
      ],
    };
    const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "bistro" }) });
    const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
    const stores = tabs.props.stores as Array<{
      id: string;
      hideAllPart?: boolean;
      parts?: Array<{ id: string; label: string; items: Array<{ item_code: string }> }>;
    }>;
    const bistro = stores.find((s) => s.id === "bistro");
    expect(bistro?.hideAllPart).toBe(true);
    expect(bistro?.parts?.map((p) => p.label)).toEqual(["Food", "Beverage", "Barang Setengah Jadi"]);
    expect(bistro?.parts?.[0].items.map((i) => i.item_code)).toEqual(["1107003", "BSW-TAMBAHAN"]);
    expect(bistro?.parts?.[1].items.map((i) => i.item_code)).toEqual(["2200004"]);

    hookState.slots = [];
    hookState.cursor = 0;
    const defaultTree = SheetsDashboardTabs({
      initialTab: "bistro",
      allowHk: false,
      allowDml: false,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: [bistro as never],
    });
    const labels = findElements(defaultTree, (el) => el.type === "button").map((b) => b.props.children);
    const pressed = findElements(defaultTree, (el) => el.type === "button")
      .filter((b) => b.props["aria-pressed"])
      .map((b) => b.props.children);
    expect(labels).toEqual(["d'Bistro", "Food", "Beverage", "Barang Setengah Jadi"]);
    expect(pressed).toEqual(["d'Bistro", "Food"]);
    const [section] = findElements(defaultTree, (el) => el.type === HkSection);
    expect(section.key).toBe("bistro");
    expect(section.props.partId).toBe("food");
    expect(section.props.short).toBe("d'Bistro Food");

    hookState.slots = [];
    hookState.cursor = 0;
    const bevTree = SheetsDashboardTabs({
      initialTab: "bistro",
      initialPart: "beverage",
      allowHk: false,
      allowDml: false,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      stores: [bistro as never],
    });
    const bevPressed = findElements(bevTree, (el) => el.type === "button")
      .filter((b) => b.props["aria-pressed"])
      .map((b) => b.props.children);
    expect(bevPressed).toEqual(["d'Bistro", "Beverage"]);
    const [bevSection] = findElements(bevTree, (el) => el.type === HkSection);
    expect(bevSection.key).toBe("bistro");
    expect(bevSection.props.partId).toBe("beverage");
    expect(bevSection.props.short).toBe("d'Bistro Beverage");
  });

  it("menyaring movement_kind='transfer_out' keluar dari usageByLocation agar transfer tidak mencemari laporan pemakaian", async () => {
    mockHkItems.byStore = {
      hk: [
        {
          period_month: "2026-12-01",
          item_code: "3304051",
          item_name: "Sabun Cair",
          unit: "Pcs",
          stock_awal: 20,
          total_in: 0,
          total_transfer_in: 0,
          total_out: 3,
          total_transfer_out: 5,
          stock_akhir: 12,
          average_price: 10000,
          stock_value: 120000,
        },
      ],
    };
    mockHkItems.movementsByStore = {
      hk: [
        {
          id: "m-usage",
          period_month: "2026-12-01",
          movement_date: "2026-12-08",
          item_code: "3304051",
          day: 8,
          qty_in: null,
          qty_out: 3,
          location: "Room",
          movement_kind: "out_usage",
        },
        {
          id: "m-transfer",
          period_month: "2026-12-01",
          movement_date: "2026-12-08",
          item_code: "3304051",
          day: 8,
          qty_in: null,
          qty_out: 5,
          location: "Transfer ke kitchen",
          movement_kind: "transfer_out",
        },
      ],
    };
    const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
    const usage = tabs.props.hkUsageGroups as Array<{ label: string; value: number }>;
    expect(usage).toHaveLength(1);
    expect(usage[0].label).toBe("Room");
    expect(usage[0].value).toBe(30000);
  });

  it("menampilkan pemilih Departemen 1 tombol + panel 3 kolom (Pilihan C) saat departemen lebih dari 4", () => {
    const empty = { items: [], usage: [], months: [] };
    const manyStores = [
      { id: "main", label: "General Store (Main)", title: "General Store", sheetName: "Main", ...empty },
      { id: "kitchen", label: "Main Kitchen", title: "Main Kitchen", sheetName: "Kitchen", ...empty },
      { id: "sg_food", label: "Food", title: "SG Food", sheetName: "SG", group: { id: "sg", label: "Sunset Grill" }, ...empty },
      { id: "sg_bev", label: "Beverage", title: "SG Bev", sheetName: "SG", group: { id: "sg", label: "Sunset Grill" }, ...empty },
      { id: "eng", label: "Engineering Store", title: "Engineering Store", sheetName: "Eng", ...empty },
      { id: "front_office", label: "Front Office", title: "Front Office", sheetName: "FO", ...empty },
    ];
    const renderMany = () => {
      hookState.cursor = 0;
      return SheetsDashboardTabs({
        initialTab: "hk",
        allowHk: true,
        allowDml: true,
        states: [],
        dmlSheets: [],
        selectedDmlSheet: undefined,
        dmlLines: [],
        hkItems: [],
        hkUsageGroups: [],
        hkMonths: [],
        stores: manyStores,
      });
    };

    const closedTree = renderMany();
    const trigger = findElements(closedTree, (el) => el.type === "button" && el.props["aria-haspopup"] === "dialog")[0];
    expect(trigger).toBeDefined();
    expect(trigger.props["aria-expanded"]).toBe(false);
    expect(findElements(closedTree, (el) => el.props.role === "dialog")).toHaveLength(0);

    // Klik tombol Departemen -> buka panel 3 kolom dan pilih Main Kitchen
    (trigger.props.onClick as () => void)();
    const openTree = renderMany();
    expect(findElements(openTree, (el) => el.props.role === "dialog")).toHaveLength(1);
    const groupTitles = findElements(openTree, (el) => el.type === "p").map((p) => String(p.props.children ?? ""));
    expect(groupTitles).toEqual(["F&B & Dapur", "Gudang & Operasional", "Kantor & Tamu"]);

    const kitchenBtn = findElements(
      openTree,
      (el) =>
        el.type === "button" &&
        Array.isArray(el.props.children) &&
        findElements(el, (c) => c.type === "span" && c.props.children === "Main Kitchen").length > 0,
    )[0];
    expect(kitchenBtn).toBeDefined();
    (kitchenBtn.props.onClick as () => void)();

    const switchedTree = renderMany();
    expect(findElements(switchedTree, (el) => el.props.role === "dialog")).toHaveLength(0);
    const activeTrigger = findElements(
      switchedTree,
      (el) => el.type === "button" && el.props["aria-haspopup"] === "dialog",
    )[0];
    const triggerText = findElements(activeTrigger, (c) => c.type === "span")
      .map((s) => String(s.props.children ?? ""))
      .join(" ");
    expect(triggerText).toContain("Main Kitchen");
  });

  it("mendukung ?tab=master dan menampilkan tab Master Barang di sebelah DML", async () => {
    const masterPageTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "master" }) });
    const [masterTabs] = findElements(masterPageTree, (el) => el.type === SheetsDashboardTabs);
    expect(masterTabs).toBeDefined();
    expect(masterTabs.key).toBe("master");
    expect(masterTabs.props.allowMasterCatalog).toBe(true);

    hookState.slots = [];
    hookState.cursor = 0;
    const tabTree = SheetsDashboardTabs({
      initialTab: "master",
      allowHk: true,
      allowDml: true,
      allowMasterCatalog: true,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
    });
    expect(findElements(tabTree, (el) => el.type === MasterBarangSection)).toHaveLength(1);
    const masterBtn = findElements(tabTree, (el) => el.type === "button" && el.props.children === "Master Barang")[0];
    expect(masterBtn).toBeDefined();
    expect(masterBtn.props["aria-pressed"]).toBe(true);
  });

  it("mendukung ?tab=barang-masuk dan ?view=jobs tanpa menduplikasi tombol Barang Masuk di baris tab atas", async () => {
    const pageTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "barang-masuk" }) });
    const [tabs] = findElements(pageTree, (el) => el.type === SheetsDashboardTabs);
    expect(tabs).toBeDefined();
    expect(tabs.key).toBe("barang-masuk");
    expect(tabs.props.allowReceivingSummary).toBe(true);

    const engJobsPage = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "eng", view: "jobs" }) });
    const [engTabs] = findElements(engJobsPage, (el) => el.type === SheetsDashboardTabs);
    expect(engTabs.key).toBe("eng");
    expect(engTabs.props.initialView).toBe("jobs");

    hookState.slots = [];
    hookState.cursor = 0;
    const tabTree = SheetsDashboardTabs({
      initialTab: "barang-masuk",
      allowHk: true,
      allowDml: true,
      allowReceivingSummary: true,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      todayIso: "2026-12-09",
    });
    expect(findElements(tabTree, (el) => el.type === ReceivingSummarySection)).toHaveLength(1);
    // Tombol Barang Masuk tidak lagi diduplikasi di baris tab atas (sudah ada di sub-tab HkSection tiap departemen)
    const dupBtn = findElements(tabTree, (el) => el.type === "button" && el.props.children === "Barang Masuk")[0];
    expect(dupBtn).toBeUndefined();
  });

  it("mendukung ?tab=out-cogs dengan RBAC ketat (devita tersembunyi & tidak query audit, gm/owner/direksi baca-saja, editor penuh)", async () => {
    // 1. Editor (farras/trian): allowOutCogs=true, canEdit=true, readOnly=false
    authRuntime.user = { id: "u-farras", role: "admin", propertyId: "prop-1", username: "farras" };
    const farrasPage = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "out-cogs" }) });
    const [farrasTabs] = findElements(farrasPage, (el) => el.type === SheetsDashboardTabs);
    expect(farrasTabs.key).toBe("out-cogs");
    expect(farrasTabs.props.allowOutCogs).toBe(true);
    expect(farrasTabs.props.autoPostOutEnabled).toBe(true);
    expect(farrasTabs.props.canEdit).toBe(true);
    expect(farrasTabs.props.readOnly).toBe(false);

    // 2. Read-only operasional (gm): boleh membuka tab OUT Kasir & COGS dalam mode baca-saja; Direksi dialihkan ke /
    authRuntime.user = { id: "u-gm", role: "viewer", propertyId: "prop-1", username: "gm" };
    const roPage = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "out-cogs" }) });
    const [roTabs] = findElements(roPage, (el) => el.type === SheetsDashboardTabs);
    expect(roTabs.key, "gm").toBe("out-cogs");
    expect(roTabs.props.allowOutCogs, "gm").toBe(true);
    expect(roTabs.props.readOnly, "gm").toBe(true);
    expect(roTabs.props.canEdit, "gm").toBe(false);

    for (const direksiUser of ["direksi"]) {
      authRuntime.redirects = [];
      authRuntime.user = { id: `u-${direksiUser}`, role: "viewer", propertyId: "prop-1", username: direksiUser };
      await expect(DataSheetsPage({ searchParams: Promise.resolve({ tab: "out-cogs" }) }), direksiUser).rejects.toThrow(
        "NEXT_REDIRECT:/",
      );
      expect(authRuntime.redirects, direksiUser).toEqual(["/"]);
    }

    // 3. Devita (dataSheetsOnly=true): ?tab=out-cogs jatuh balik ke hk, allowOutCogs=false, dan tidak pernah query audit POS
    mockPosAudit.getVhpPosDailyAuditSummary.mockClear();
    authRuntime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", username: "devita" };
    const devitaPage = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "out-cogs" }) });
    const [devitaTabs] = findElements(devitaPage, (el) => el.type === SheetsDashboardTabs);
    expect(devitaTabs.key).toBe("hk");
    expect(devitaTabs.props.allowOutCogs).toBe(false);
    expect(mockPosAudit.getVhpPosDailyAuditSummary).not.toHaveBeenCalled();

    // Render SheetsDashboardTabs untuk devita (allowOutCogs=false): tombol & OutCogsSection hilang bersih dari DOM
    hookState.slots = [];
    hookState.cursor = 0;
    const devitaTree = SheetsDashboardTabs({
      initialTab: "out-cogs",
      allowHk: true,
      allowDml: false,
      allowOutCogs: false,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      todayIso: "2026-12-09",
    });
    expect(findElements(devitaTree, (el) => el.type === OutCogsSection)).toHaveLength(0);
    expect(findElements(devitaTree, (el) => el.type === "button" && el.props.children === "OUT Kasir & COGS")).toHaveLength(0);

    // Render SheetsDashboardTabs untuk non-devita (allowOutCogs=true)
    hookState.slots = [];
    hookState.cursor = 0;
    const outCogsTree = SheetsDashboardTabs({
      initialTab: "out-cogs",
      allowHk: true,
      allowDml: true,
      allowReceivingSummary: true,
      allowOutCogs: true,
      allowMasterCatalog: true,
      canEdit: true,
      readOnly: false,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      todayIso: "2026-12-09",
    });
    const [outCogsEl] = findElements(outCogsTree, (el) => el.type === OutCogsSection);
    expect(outCogsEl).toBeDefined();
    expect(outCogsEl.props.canEdit).toBe(true);
    expect(outCogsEl.props.readOnly).toBe(false);
    const outBtn = findElements(outCogsTree, (el) => el.type === "button" && el.props.children === "OUT Kasir & COGS")[0];
    expect(outBtn).toBeDefined();
    expect(outBtn.props["aria-pressed"]).toBe(true);
  });

  it("mengirim jumlah menu tanpa COGS ke tombol CHECK COGS secara terisolasi dari devita, yang hanya mendapat Selisih dengan VHP", async () => {
    mockPosAudit.getVhpPosDailyAuditSummary.mockResolvedValue({
      schemaReady: true,
      rows: [
        { sale_date: "2026-12-07", dept_no: 1, outlet_name: "d'Bistro", art_no: 201, item_name: "Menu A", cost_status: "missing_recipe" },
        { sale_date: "2026-12-08", dept_no: 1, outlet_name: "d'Bistro", art_no: 201, item_name: "Menu A", cost_status: "missing_recipe" },
        { sale_date: "2026-12-08", dept_no: 1, outlet_name: "d'Bistro", art_no: 202, item_name: "Menu B", cost_status: "missing_recipe" },
        { sale_date: "2026-12-08", dept_no: 3, outlet_name: "d'Bar & DBC", art_no: 301, item_name: "Menu C", cost_status: "zero_cost_recipe" },
        // Menu Breakfast FIT & Banquet dikelola manual di tab khusus, tidak boleh menaikkan lencana CHECK COGS
        { sale_date: "2026-12-08", dept_no: 1, outlet_name: "d'Bistro", art_no: 1603, item_name: "Breakfast FIT", cost_status: "missing_recipe" },
        { sale_date: "2026-12-08", dept_no: 11, outlet_name: "Banquet", art_no: 1622, item_name: "Banquet - Lunch Package", cost_status: "missing_recipe" },
        // Status lain tidak boleh ikut dihitung sebagai belum ada COGS
        { sale_date: "2026-12-08", dept_no: 2, outlet_name: "Room Service", art_no: 7000, item_name: "Open Item", cost_status: "open_item_no_recipe" },
        { sale_date: "2026-12-08", dept_no: 3, outlet_name: "d'Bar & DBC", art_no: 3952, item_name: "DBC PACKAGE", cost_status: "package_header_excluded" },
        { sale_date: "2026-12-08", dept_no: 4, outlet_name: "Sunset Grill", art_no: 1430, item_name: "Pizza", cost_status: "costed" },
      ],
      totals: { totalSales: 500_000, totalCogs: 100_000, costedCount: 1, missingRecipeCount: 3, packageHeaderCount: 1, openItemCount: 1 },
    });

    // fadil (khusus Marketing) tidak punya Daily Inventory sejak 11 Des 2026 dan owner/direksi khusus Dashboard; keduanya diuji terpisah.
    for (const username of ["farras", "demon", "staf_baru", "trian", "awi", "gm"]) {
      authRuntime.user = { id: `u-${username}`, role: username === "farras" ? "admin" : "staff", propertyId: "prop-1", username };
      const pageTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "check-cogs" }) });
      const [tabs] = findElements(pageTree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.key, username).toBe("check-cogs");
      expect(tabs.props.allowCheckCogs, username).toBe(true);
      expect(tabs.props.missingCogsCount, username).toBe(3);
    }

    // Direksi (direksi) langsung dialihkan ke / tanpa membaca audit POS
    mockPosAudit.getVhpPosDailyAuditSummary.mockClear();
    for (const direksiUser of ["direksi"]) {
      authRuntime.redirects = [];
      authRuntime.user = { id: `u-${direksiUser}`, role: "viewer", propertyId: "prop-1", username: direksiUser };
      await expect(
        DataSheetsPage({ searchParams: Promise.resolve({ tab: "check-cogs" }) }),
        direksiUser,
      ).rejects.toThrow("NEXT_REDIRECT:/");
      expect(authRuntime.redirects, direksiUser).toEqual(["/"]);
    }
    expect(mockPosAudit.getVhpPosDailyAuditSummary).not.toHaveBeenCalled();

    // Setelah Tabel Selisih dengan VHP dihapus (pemilik 13 Des 2026), akun dataSheetsOnly (Devita) tidak membuka CHECK COGS dan tidak query audit POS
    mockPosAudit.getVhpPosDailyAuditSummary.mockClear();
    authRuntime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", username: "devita" };
    const devitaTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "check-cogs" }) });
    const [devitaTabs] = findElements(devitaTree, (el) => el.type === SheetsDashboardTabs);
    expect(devitaTabs.key).toBe("hk");
    expect(devitaTabs.props.allowCheckCogs).toBe(false);
    expect(devitaTabs.props.missingCogsCount).toBe(0);
    expect(devitaTabs.props.allowOutCogs).toBe(false);
    expect(mockPosAudit.getVhpPosDailyAuditSummary).not.toHaveBeenCalled();

    // Render SheetsDashboardTabs dengan allowCheckCogs=true: tombol CHECK COGS tampil di sebelah Master Barang
    hookState.slots = [];
    hookState.cursor = 0;
    const checkCogsTabTree = SheetsDashboardTabs({
      initialTab: "check-cogs",
      allowHk: true,
      allowDml: true,
      allowReceivingSummary: true,
      allowOutCogs: true,
      allowMasterCatalog: true,
      allowCheckCogs: true,
      missingCogsCount: 23,
      canEdit: true,
      readOnly: false,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      todayIso: "2026-12-10",
    });
    const fullCheckCogs = findElements(checkCogsTabTree, (el) => el.type === CheckCogsSection);
    expect(fullCheckCogs).toHaveLength(1);
    const tabBtns = findElements(checkCogsTabTree, (el) => el.type === "button");
    expect(tabBtns.some((b) => b.props["aria-pressed"] === true && JSON.stringify(b.props.children).includes("CHECK COGS"))).toBe(true);
    expect(tabBtns.some((b) => JSON.stringify(b.props.children).includes("CHECK COGS") && JSON.stringify(b.props.children).includes("23"))).toBe(true);

    // Fail-open bila kueri audit POS gagal: /data-sheets tetap merender normal tanpa crash
    authRuntime.user = { id: "u-farras", role: "admin", propertyId: "prop-1", username: "farras" };
    mockPosAudit.getVhpPosDailyAuditSummary.mockRejectedValueOnce(new Error("temporary read failure"));
    const resilientTree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    expect(findElements(resilientTree, (el) => el.type === SheetsDashboardTabs)).toHaveLength(1);
  });

  it("mengecualikan catatan keluar manual yang sudah direkonsiliasi dengan out_vhp dari rekap Pemakaian agar tidak terhitung ganda", async () => {
    mockHkItems.byStore.sg_food = [
      {
        period_month: "2026-12-01",
        item_code: "1100013",
        item_name: "Dada Ayam Fillet",
        unit: "Kg",
        stock_awal: 10,
        total_in: 0,
        total_out: 2,
        stock_akhir: 8,
        average_price: 60_000,
        stock_value: 480_000,
      },
    ];
    mockHkItems.movementsByStore.sg_food = [
      {
        id: "mov-vhp-1",
        period_month: "2026-12-01",
        movement_date: "2026-12-08",
        item_code: "1100013",
        day: 8,
        qty_in: null,
        qty_out: 2,
        location: "POS Sunset Grill",
        movement_kind: "out_vhp",
      },
      {
        id: "mov-manual-reconciled",
        period_month: "2026-12-01",
        movement_date: "2026-12-08",
        item_code: "1100013",
        day: 8,
        qty_in: null,
        qty_out: 2,
        location: "Pemakaian",
        movement_kind: "out_sales",
        reconciled_by_movement_id: "mov-vhp-1",
      },
    ];

    const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "sg_food" }) });
    const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
    const stores = tabs.props.stores as Array<{ id: string; usage: Array<{ label: string; value: number; entries: number }> }>;
    const sgFood = stores.find((s) => s.id === "sg_food");
    expect(sgFood).toBeDefined();
    // Hanya 1 entri (out_vhp = 2 × 60.000 = 120.000), catatan manual yang sudah direkonsiliasi tidak ikut dihitung
    const totalUsageValue = sgFood!.usage.reduce((s, g) => s + g.value, 0);
    const totalEntries = sgFood!.usage.reduce((s, g) => s + g.entries, 0);
    expect(totalUsageValue).toBe(120_000);
    expect(totalEntries).toBe(1);
  });

  it("memasang OutgoingDiscrepancyBell kondisional tepat di sebelah kiri Tarik Data Sekarang (tersembunyi bila 0 selisih, tampil badge bila ada selisih)", async () => {
    for (const username of ["gm", "trian", "farras", "devita"]) {
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
      const [topBar] = findElements(tree, (el) => el.type === TopBarActions);
      expect(topBar, username).toBeDefined();
      const topBarChildren = ([] as ReactNode[]).concat(topBar.props.children as ReactNode).filter(isValidElement);
      const bellIdx = topBarChildren.findIndex((c) => (c as ReactElement).type === OutgoingDiscrepancyBell);
      const syncIdx = topBarChildren.findIndex((c) => (c as ReactElement).type === SyncButton);
      expect(bellIdx, username).toBe(0);
      if (syncIdx >= 0) expect(bellIdx, username).toBeLessThan(syncIdx);
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.props.allowCheckCogs, username).toBe(username !== "devita");
    }
    // Saat 0 selisih: OutgoingDiscrepancyBell merender kosong (tidak muncul terus)
    expect(renderToStaticMarkup(createElement(OutgoingDiscrepancyBell, { discrepancies: [] }))).toBe("");
    // Saat hanya ada kategori terbalik only_vhp: OutgoingDiscrepancyBell merender kosong (ADR-015 §3.2)
    expect(
      renderToStaticMarkup(
        createElement(OutgoingDiscrepancyBell, {
          discrepancies: [
            {
              key: "2026-12-06|main|bistro|2200001",
              transferDate: "2026-12-06",
              fromStore: "main",
              toStore: "bistro",
              itemCode: "2200001",
              itemName: "Air",
              unit: "Ctn",
              manualQty: 0,
              vhpQty: 4,
              diffQty: -4,
              kind: "only_vhp",
              docNos: ["T002"],
            },
          ],
        }),
      ),
    ).toBe("");
    // Saat ada Outgoing manual belum masuk VHP: merender lonceng + jumlah transaksi
    const bellHtml = renderToStaticMarkup(
      createElement(OutgoingDiscrepancyBell, {
        discrepancies: [
          {
            key: "2026-12-03|main|kitchen|1100001",
            transferDate: "2026-12-03",
            fromStore: "main",
            toStore: "kitchen",
            itemCode: "1100001",
            itemName: "Ayam",
            unit: "Kg",
            manualQty: 5,
            vhpQty: 3,
            diffQty: 2,
            kind: "qty_mismatch",
            docNos: ["T001"],
            actorUsernames: ["gita"],
          },
        ],
      }),
    );
    expect(bellHtml).toContain("Peringatan Outgoing manual belum masuk VHP (1 transaksi)");
    expect(mockPosAudit.getVhpInventoryAuditAlerts).not.toHaveBeenCalled();
  });
  it("menampilkan hanya gudang akun departemen, tanpa Master Barang, OUT Kasir, dan DML, tetapi tetap dengan Buat WO dan Tarik Data Sekarang", async () => {
    for (const [username, stores] of [
      ["gita", ["kitchen"]],
      ["rahadika", ["sg_food", "sg_bev"]],
      ["ajo", ["sg_bev"]],
      ["ridwan", ["sg_food"]],
      ["fela", ["souvenir", "sport", "sales"]],
      ["farhan", ["eng"]],
    ] as const) {
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };
      for (const tab of ["master", "dml", "out-cogs", undefined]) {
        const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab }) });
        const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
        expect(tabs, `${username} ${tab}`).toBeDefined();
        expect(tabs.key, `${username} ${tab}`).toBe(stores[0]);
        expect((tabs.props.stores as Array<{ id: string }>).map((s) => s.id), username).toEqual(stores);
        expect(tabs.props.allowHk, username).toBe(false);
        expect(tabs.props.allowDml, username).toBe(false);
        expect(tabs.props.allowMasterCatalog, username).toBe(false);
        expect(tabs.props.allowOutCogs, username).toBe(false);
        expect(tabs.props.allowCheckCogs, username).toBe(false);
        expect(tabs.props.allowManualMenuCogs, username).toBe(username === "gita");
        expect(tabs.props.canEdit, username).toBe(false);
        expect(tabs.props.canRequestWo, username).toBe(true);
        expect(findElements(tree, (el) => el.type === SyncButton), username).toHaveLength(1);
      }
    }
  });

  it("membuka tab Breakfast FIT & Banquet (?tab=breakfast-banquet) untuk akun F&B (gita/lantita/trian) dan menutupnya untuk non-F&B (farhan/devita)", async () => {
    for (const username of ["gita", "lantita", "trian", "farras"]) {
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "breakfast-banquet" }) });
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.key, username).toBe("breakfast-banquet");
      expect(tabs.props.allowManualMenuCogs, username).toBe(true);
    }
    for (const username of ["farhan", "devita"]) {
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "breakfast-banquet" }) });
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.key, username).not.toBe("breakfast-banquet");
      expect(tabs.props.allowManualMenuCogs, username).toBe(false);
    }
    hookState.slots = [];
    hookState.cursor = 0;
    const manualTree = SheetsDashboardTabs({
      initialTab: "breakfast-banquet",
      allowHk: false,
      allowDml: false,
      allowManualMenuCogs: true,
      allowedWebStores: ["kitchen"],
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: [],
      todayIso: "2026-12-13",
    });
    expect(findElements(manualTree, (el) => el.type === ManualMenuCogsSection)).toHaveLength(1);
  });

  it("tidak membuka Daily Inventory bagi fadil", async () => {
    authRuntime.user = { id: "u-fadil", role: "staff", propertyId: "prop-1", username: "fadil" };
    const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    expect(findElements(tree, (el) => el.type === SheetsDashboardTabs)).toHaveLength(0);
  });

  it("tetap memberi Master Barang dan semua gudang kepada akun all-in dan developer", async () => {
    for (const username of ["awi", "trian", "demon", "farras"]) {
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "master" }) });
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.key, username).toBe("master");
      expect(tabs.props.allowMasterCatalog, username).toBe(true);
      expect(tabs.props.allowDml, username).toBe(true);
      expect(tabs.props.canRequestWo, username).toBe(true);
    }
  });

  it("mengeluarkan Breakfast FIT & Banquet serta Master Barang langsung di baris atas tanpa dropdown Menu Lainnya dan tanpa dobel Barang Masuk / OUT Kasir (Semua)", () => {
    const sampleStores = ["main", "kitchen", "bar", "dbc", "eng"].map((id) => ({
      id,
      label: id.toUpperCase(),
      title: id.toUpperCase(),
      sheetName: id,
      items: [],
      usage: [],
      months: ["2026-12-01"],
      activeMonth: "2026-12-01",
      webMeta: {
        schemaReady: true,
        monthModes: { "2026-12-01": "web" as const },
        monthUpdatedAt: {},
        itemVersions: {},
        lockedItems: {},
        lockedPrices: {},
        movementNotes: {},
      },
    }));

    hookState.slots = [];
    hookState.cursor = 0;
    const tree = SheetsDashboardTabs({
      initialTab: "main",
      allowHk: true,
      allowDml: true,
      allowReceivingSummary: true,
      allowOutCogs: true,
      allowManualMenuCogs: true,
      allowMasterCatalog: true,
      allowCheckCogs: true,
      missingCogsCount: 12,
      canRequestWo: true,
      canViewWoHistory: true,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: ["2026-12-01"],
      stores: sampleStores,
      todayIso: "2026-12-16",
    });

    // Tidak ada lagi dropdown Menu Lainnya ataupun menu gabungan Barang Masuk (Semua) / OUT Kasir & COGS (Semua)
    expect(findElements(tree, (el) => el.type === "button" && Boolean(el.props["data-more-tools-trigger"]))).toHaveLength(0);
    const buttons = findElements(tree, (el) => el.type === "button");
    const buttonTexts = buttons.map((b) => String(b.props.children ?? ""));
    expect(buttonTexts).toContain("Breakfast FIT & Banquet");
    expect(buttonTexts).toContain("Master Barang");
    expect(buttonTexts).not.toContain("Menu Lainnya");
    expect(buttonTexts).not.toContain("Barang Masuk (Semua)");
    expect(buttonTexts).not.toContain("OUT Kasir & COGS (Semua)");

    const [hkSectionEl] = findElements(tree, (el) => el.type === HkSection);
    expect(hkSectionEl.props.allowReceivingSummary).toBe(true);
    expect(hkSectionEl.props.allowOutCogs).toBe(true);
  });

  it("memuat arsip VHP Room Revenue Breakdown untuk bulan HK aktif dan meneruskannya ke SheetsDashboardTabs & HkSection", async () => {
    const sampleDay = {
      date: "2026-12-17",
      paidByType: { krakatau: 2, krakatau_suite: 0, sanghyang_deluxe: 3, sanghyang_suite: 1, baduy_condo: 1, baduy_suite: 0 },
      arrivalsByType: { krakatau: 2, krakatau_suite: 0, sanghyang_deluxe: 2, sanghyang_suite: 1, baduy_condo: 1, baduy_suite: 0 },
      compByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 1, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
      houseUseByType: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 1, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
      saleableByType: { krakatau: 17, krakatau_suite: 3, sanghyang_deluxe: 22, sanghyang_suite: 2, baduy_condo: 12, baduy_suite: 5 },
      oooByType: { krakatau: 10, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 2, baduy_suite: 0 },
      availableByType: { krakatau: 7, krakatau_suite: 2, sanghyang_deluxe: 22, sanghyang_suite: 2, baduy_condo: 10, baduy_suite: 5 },
      hasRf24Capacity: true,
      saleableTotal: 61,
      oooTotal: 13,
      availableTotal: 48,
      unmappedPaidRooms: 0,
      unmappedHouseUseRooms: 0,
      paidTotal: 7,
      dayUseTotal: 1,
      arrivalsTotal: 6,
      stayOverTotal: 1,
      compTotal: 1,
      houseUseTotal: 1,
      paidPax: 18,
      totalPax: 19,
      roomRevenueLocal: 5_000_000,
    };
    mockHkItems.monthModesByStore.hk = { "2026-12-01": "web" };
    mockHkVhpRooms.getHkVhpRoomBreakdownForMonth.mockResolvedValueOnce({
      days: [sampleDay],
      schemaReady: true,
    });

    const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });
    expect(mockHkVhpRooms.getHkVhpRoomBreakdownForMonth).toHaveBeenCalledWith("prop-1", "2026-12-01");
    const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
    expect(tabs.props.hkVhpRoomDays).toEqual([sampleDay]);

    hookState.slots = [];
    hookState.cursor = 0;
    const tabsTree = SheetsDashboardTabs({
      initialTab: "hk",
      allowHk: true,
      allowDml: false,
      states: [],
      dmlSheets: [],
      selectedDmlSheet: undefined,
      dmlLines: [],
      hkItems: [],
      hkUsageGroups: [],
      hkMonths: ["2026-12-01"],
      hkActiveMonth: "2026-12-01",
      hkVhpRoomDays: [sampleDay],
      todayIso: "2026-12-17",
    });
    const [hkSectionEl] = findElements(tabsTree, (el) => el.type === HkSection);
    expect(hkSectionEl.props.vhpRoomDays).toEqual([sampleDay]);
  });

  it("memberi yudi dan gita notifikasi lonceng Outgoing seluruh departemen (identik amy) tanpa membuka akses gudang/tab departemen lain, sementara departemen lain tetap terisolasi", async () => {
    const crossDeptDiscrepancies = [
      {
        key: "2026-12-20|dbc|bar|2201126",
        transferDate: "2026-12-20",
        fromStore: "dbc",
        toStore: "bar",
        itemCode: "2201126",
        itemName: "Tequilla Jose Cuervo 750ml",
        unit: "Btl",
        manualQty: 2,
        vhpQty: 0,
        diffQty: 2,
        kind: "only_manual",
        docNos: ["M001"],
        actorUsernames: ["fadli"],
      },
      {
        key: "2026-12-21|main|hk|3304007",
        transferDate: "2026-12-21",
        fromStore: "main",
        toStore: "hk",
        itemCode: "3304007",
        itemName: "Guest Sleeper",
        unit: "Pair",
        manualQty: 10,
        vhpQty: 0,
        diffQty: 10,
        kind: "only_manual",
        docNos: [],
        actorUsernames: ["yudi"],
      },
    ];
    mockHkItems.outgoingDiscrepancies = crossDeptDiscrepancies;

    // 1. amy, yudi, dan gita semuanya meneruskan ALL_DATA_SHEET_STOCK_STORES ke kueri notifikasi lonceng
    for (const [username, expectedStores, expectedManualCogs] of [
      ["yudi", ["main"], false],
      ["gita", ["kitchen"], true],
    ] as const) {
      mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mockClear();
      mockHkItems.getHkItemsCalls = [];
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };

      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: "hk" }) });

      expect(mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty).toHaveBeenCalledTimes(1);
      const passedStores = mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mock.calls[0]?.[2];
      expect(passedStores, `${username} notif stores`).toEqual(ALL_DATA_SHEET_STOCK_STORES);

      // Lonceng menerima seluruh notifikasi lintas departemen (termasuk dbc -> bar yang bukan gudang yudi/gita)
      const [bell] = findElements(tree, (el) => el.type === OutgoingDiscrepancyBell);
      expect(bell, username).toBeDefined();
      expect(bell.props.discrepancies, username).toEqual(crossDeptDiscrepancies);

      // HANYA notifikasinya saja: tab, gudang yang dimuat, DML, CHECK COGS, Master Barang, dan hak edit tetap terkunci ketat
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs.key, username).toBe(expectedStores[0]);
      expect((tabs.props.stores as Array<{ id: string }>).map((s) => s.id), username).toEqual(expectedStores);
      expect(tabs.props.allowedWebStores, username).toEqual(expectedStores);
      expect(tabs.props.allowHk, username).toBe(false);
      expect(tabs.props.allowDml, username).toBe(false);
      expect(tabs.props.allowCheckCogs, username).toBe(false);
      expect(tabs.props.allowMasterCatalog, username).toBe(false);
      expect(tabs.props.allowOutCogs, username).toBe(false);
      expect(tabs.props.allowManualMenuCogs, username).toBe(expectedManualCogs);
      expect(tabs.props.canEdit, username).toBe(false);
      expect(mockHkItems.getHkItemsCalls, `${username} queried stores`).toEqual(expectedStores);
    }

    // 2. Bandingkan dengan amy (persis sama daftar gudang notifikasinya)
    mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mockClear();
    authRuntime.user = { id: "u-amy", role: "staff", propertyId: "prop-1", username: "amy" };
    await DataSheetsPage({ searchParams: Promise.resolve({}) });
    expect(mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mock.calls[0]?.[2]).toEqual(
      ALL_DATA_SHEET_STOCK_STORES,
    );

    // 3. Departemen lain (dian, supomo, devita, farhan, romi) TETAP hanya menerima notifikasi gudang sendiri
    for (const [username, ownStores] of [
      ["dian", ["kitchen"]],
      ["supomo", ["bar"]],
      ["devita", ["hk", "laundry", "eng"]],
      ["farhan", ["eng"]],
      ["romi", ["spa", "bar", "dbc"]],
    ] as const) {
      mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mockClear();
      authRuntime.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", username };
      await DataSheetsPage({ searchParams: Promise.resolve({}) });
      const passedStores = mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mock.calls[0]?.[2];
      expect(passedStores, `${username} isolated notif stores`).toEqual(ownStores);
    }
  });

  it("membuka tepat 3 gudang (d'Bar, DBC, Spa) bagi akun romi tanpa DML/CHECK COGS/OUT Kasir & COGS/edit riwayat", async () => {
    mockHkItems.getHkItemsCalls = [];
    mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mockClear();
    authRuntime.user = { id: "u-romi", role: "staff", propertyId: "prop-1", username: "romi" };

    const treeDefault = await DataSheetsPage({ searchParams: Promise.resolve({}) });
    const [tabsDefault] = findElements(treeDefault, (el) => el.type === SheetsDashboardTabs);
    expect(tabsDefault).toBeDefined();
    expect(tabsDefault.props.allowedWebStores).toEqual(["spa", "bar", "dbc"]);
    expect((tabsDefault.props.stores as { id: string }[]).map((s) => s.id)).toEqual(["bar", "dbc", "spa"]);
    expect(tabsDefault.props.initialTab).toBe("bar");
    expect(tabsDefault.props.allowHk).toBe(false);
    expect(tabsDefault.props.allowDml).toBe(false);
    expect(tabsDefault.props.allowCheckCogs).toBe(false);
    expect(tabsDefault.props.allowMasterCatalog).toBe(false);
    expect(tabsDefault.props.allowOutCogs).toBe(false);
    expect(tabsDefault.props.allowManualMenuCogs).toBe(false);
    expect(tabsDefault.props.canEdit).toBe(false);
    expect(mockHkItems.getHkItemsCalls).toEqual(["bar", "dbc", "spa"]);
    expect(mockHkItems.getOutgoingDay1To8DiscrepanciesForProperty.mock.calls[0]?.[2]).toEqual(["spa", "bar", "dbc"]);

    // Tab diizinkan (?tab=spa, ?tab=dbc) diterima; tab terlarang (?tab=dml, ?tab=main, ?tab=out-cogs) fallback ke bar
    for (const [requested, expected] of [
      ["spa", "spa"],
      ["dbc", "dbc"],
      ["dml", "bar"],
      ["main", "bar"],
      ["out-cogs", "bar"],
    ] as const) {
      const tree = await DataSheetsPage({ searchParams: Promise.resolve({ tab: requested }) });
      const [tabs] = findElements(tree, (el) => el.type === SheetsDashboardTabs);
      expect(tabs?.props.initialTab, `?tab=${requested}`).toBe(expected);
    }
  });
});
