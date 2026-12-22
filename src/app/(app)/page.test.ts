import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hookState = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  pushed: [] as string[],
  redirects: [] as string[],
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
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    hookState.redirects.push(href);
    throw new Error(`NEXT_REDIRECT:${href}`);
  },
  useRouter: () => ({
    push: (href: string) => {
      hookState.pushed.push(href);
    },
  }),
}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => true }));

const authState = vi.hoisted(() => ({
  user: {
    id: "u-farras",
    role: "staff",
    propertyId: "prop-1",
    propertyName: "Sanghyang Indah Spa Resort",
    username: "farras",
  } as {
    id: string;
    role: string;
    propertyId: string | null;
    propertyName: string | null;
    username: string;
  } | null,
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => authState.user,
}));

const dashboardQueryState = vi.hoisted(() => ({
  mode: "day" as "day" | "range" | "month",
  startDate: "2026-11-01",
  endDate: "2026-11-25",
  data: null as Record<string, unknown> | null,
  sourceErrors: [] as string[],
  revenueForecast: null as Record<string, unknown> | null,
  purchaseCharts: null as Record<string, unknown> | null,
  unifiedCalls: 0,
}));

vi.mock("@/lib/dashboard/dashboard-data", () => ({
  getUnifiedDashboardData: async () => {
    dashboardQueryState.unifiedCalls += 1;
    return {
      query: {
        allMeetings: [{ id: "m1" }],
        data: dashboardQueryState.data,
        matchedCount: dashboardQueryState.data ? 1 : 0,
        mode: dashboardQueryState.mode,
        selectedMeetingId: "m1",
        startDate: dashboardQueryState.startDate,
        endDate: dashboardQueryState.endDate,
        month: "2026-11",
      },
      sourceErrors: dashboardQueryState.sourceErrors,
      hkLedger: null,
      hkLocations: [],
      hkUnpricedEntries: 0,
      hkSyncedAt: null,
      dmlPurchases: [],
      dmlTotalAmount: 0,
      dmlSheetsUsed: [],
      revenueMerged: [],
      monthToDate: null,
      outletTargets: [],
      divisionBudgets: [],
      roomTypes: null,
      dbarSplit: null,
      revenueCharts: null,
      revenueForecast: dashboardQueryState.revenueForecast,
      purchaseCharts: dashboardQueryState.purchaseCharts,
      previousRevenue: null,
      roomSegments: null,
      occupancy: null,
      menuActivity: null,
      inventory: { departments: [], stockTotal: null, usageTotal: null, notConnected: [] },
      reminders: null,
    };
  },
}));

const executivePnlMock = vi.hoisted(() => ({
  totals: { operatingRevenue: 954_571_758, totalOperatingCost: 805_600_000 },
  calls: 0,
}));

vi.mock("@/lib/dashboard/executive-pnl-query", () => ({
  getExecutivePnlData: async (_propertyId: string, startDate: string, endDate: string) => {
    executivePnlMock.calls += 1;
    return {
      startDate,
      endDate,
      totals: executivePnlMock.totals,
    };
  },
}));

import DashboardPage from "./page";
import { DateInputID } from "@/components/ui/date-input-id";
import { DashboardFilterBar } from "@/components/dashboard-filter-bar";
import { SkeuoDashboard } from "@/components/dashboard/skeuo-dashboard";
import { ExecutivePnlDashboard } from "@/components/dashboard/executive-pnl-dashboard";
import { ExecutiveVhpPdfButton } from "@/components/dashboard/executive-vhp-pdf-button";
import { ReportButton } from "@/components/dashboard/report-sheet";
import { dashboardFilterKey, normalizeDashboardRange } from "@/lib/dashboard/filter-range";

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

describe("DashboardPage and DashboardFilterBar date synchronization", () => {
  beforeEach(() => {
    hookState.slots = [];
    hookState.cursor = 0;
    hookState.pushed = [];
    hookState.redirects = [];
    dashboardQueryState.data = null;
    dashboardQueryState.sourceErrors = [];
    dashboardQueryState.revenueForecast = null;
    dashboardQueryState.purchaseCharts = null;
    dashboardQueryState.unifiedCalls = 0;
    executivePnlMock.calls = 0;
    authState.user = {
      id: "u-farras",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "farras",
    };
  });

  it("assigns a distinct key on DashboardFilterBar when active mode or date range changes (Reset)", async () => {
    dashboardQueryState.mode = "range";
    dashboardQueryState.startDate = "2026-11-10";
    dashboardQueryState.endDate = "2026-11-15";
    const rangeTree = await DashboardPage({
      searchParams: Promise.resolve({ mode: "range", startDate: "2026-11-10", endDate: "2026-11-15" }),
    });
    const [rangeFilter] = findElements(rangeTree, (el) => el.type === DashboardFilterBar);

    dashboardQueryState.mode = "day";
    dashboardQueryState.startDate = "2026-11-01";
    dashboardQueryState.endDate = "2026-11-25";
    const resetTree = await DashboardPage({ searchParams: Promise.resolve({}) });
    const [resetFilter] = findElements(resetTree, (el) => el.type === DashboardFilterBar);

    expect(rangeFilter).toBeDefined();
    expect(resetFilter).toBeDefined();
    expect(rangeFilter.key).toBe(dashboardFilterKey("range", "2026-11-10", "2026-11-15"));
    expect(resetFilter.key).toBe(dashboardFilterKey("day", "2026-11-01", "2026-11-25"));
    expect(rangeFilter.key).not.toBe(resetFilter.key);
    expect(normalizeDashboardRange("2026-11-20", "2026-11-10")).toEqual({
      startDate: "2026-11-10",
      endDate: "2026-11-20",
    });
    expect(normalizeDashboardRange("2026-11-01", "2026-11-31")).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
    });
    expect(normalizeDashboardRange("2026-02-01", "2026-02-31")).toEqual({
      startDate: "2026-02-01",
      endDate: "2026-02-28",
    });
  });

  it("syncs date inputs when props change on Reset and normalizes reversed date ranges on submit", () => {
    const renderBar = (props: { activeMode: "day" | "range" | "month"; activeStartDate: string; activeEndDate: string }) => {
      hookState.cursor = 0;
      return DashboardFilterBar(props);
    };

    // Start in custom range
    let tree = renderBar({ activeMode: "range", activeStartDate: "2026-11-10", activeEndDate: "2026-11-15" });
    let [startInput, endInput] = findElements(tree, (el) => el.type === DateInputID);
    expect(startInput.props.value).toBe("2026-11-10");
    expect(endInput.props.value).toBe("2026-11-15");

    // Simulate Reset updating active props without remounting
    tree = renderBar({ activeMode: "day", activeStartDate: "2026-11-01", activeEndDate: "2026-11-25" });
    [startInput, endInput] = findElements(tree, (el) => el.type === DateInputID);
    expect(startInput.props.value).toBe("2026-11-01");
    expect(endInput.props.value).toBe("2026-11-25");

    // Enter reversed range and submit
    (startInput.props.onChange as (nextIso: string) => void)("2026-11-20");
    tree = renderBar({ activeMode: "day", activeStartDate: "2026-11-01", activeEndDate: "2026-11-25" });
    [startInput, endInput] = findElements(tree, (el) => el.type === DateInputID);
    (endInput.props.onChange as (nextIso: string) => void)("2026-11-10");
    tree = renderBar({ activeMode: "day", activeStartDate: "2026-11-01", activeEndDate: "2026-11-25" });

    const [form] = findElements(tree, (el) => el.type === "form");
    (form.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: () => undefined });
    expect(hookState.pushed.at(-1)).toBe("/?mode=range&startDate=2026-11-10&endDate=2026-11-20");

    tree = renderBar({ activeMode: "day", activeStartDate: "2026-11-01", activeEndDate: "2026-11-25" });
    [startInput, endInput] = findElements(tree, (el) => el.type === DateInputID);
    expect(startInput.props.value).toBe("2026-11-10");
    expect(endInput.props.value).toBe("2026-11-20");
  });

  it("meneruskan revenueForecast dari getUnifiedDashboardData ke SkeuoDashboard", async () => {
    dashboardQueryState.mode = "range";
    dashboardQueryState.startDate = "2026-11-01";
    dashboardQueryState.endDate = "2026-12-12";
    dashboardQueryState.data = {
      meeting: {
        id: "m1",
        meeting_date: "2026-11-29",
        period_start: "2026-11-01",
        period_end: "2026-12-12",
        total_revenue: 100_000_000,
        total_purchase: 25_000_000,
        total_inventory: 0,
        inventory_filename: "(Belum diunggah)",
      },
      outlets: [
        {
          outlet_name: "Front Office",
          revenue_amount: 60_000_000,
          revenue_available: true,
          revenue_share_pct: 60,
        },
      ],
      suppliers: [],
      purchaseGroups: [],
      outletItems: [],
      previous: null,
    };
    const mockForecast = {
      version: 2,
      propertyId: "prop-1",
      dataUntil: "2026-11-29",
      horizonDays: 30,
      forecastFrom: "2026-11-30",
      forecastTo: "2026-12-29",
      trainedAt: "2026-11-29T18:05:00.000Z",
      winnerModelId: "stacking_ensemble",
      winnerModel: "Kombinasi Multi-Faktor",
      overallWapePct: 28.6,
      overallMae: 10_000_000,
      leaderboard: [],
      totalByDay: {
        "2026-12-01": { predicted: 20_000_000, low: 15_000_000, high: 25_000_000, isFuture: true, drivers: ["promo aktif"] },
      },
      outletsByDay: {
        "Front Office": {
          "2026-12-01": { predicted: 12_000_000, low: 9_000_000, high: 15_000_000, isFuture: true, drivers: ["promo aktif"] },
        },
      },
      outletMeta: {},
    };
    dashboardQueryState.revenueForecast = mockForecast;
    const mockPurchaseCharts = {
      months: [{ month: "2026-11", divisions: { Engineering: 15_000_000, Food: 10_000_000 } }],
      days: [{ date: "2026-11-29", divisions: { Engineering: 15_000_000, Food: 10_000_000 } }],
      divisions: ["Engineering", "Food"],
      suppliersByDivision: {
        Engineering: [{ supplier_name: "TB Karya Teknik", purchase_amount: 15_000_000, line_count: 3 }],
      },
      lastDay: "2026-11-29",
    };
    dashboardQueryState.purchaseCharts = mockPurchaseCharts;

    const tree = await DashboardPage({
      searchParams: Promise.resolve({ mode: "range", startDate: "2026-11-01", endDate: "2026-12-12" }),
    });
    const [dashboard] = findElements(tree, (el) => el.type === SkeuoDashboard);
    expect(dashboard).toBeDefined();
    expect(dashboard.props.revenueForecast).toBe(mockForecast);
    expect(dashboard.props.allowForecast).toBe(true);
    expect(dashboard.props.purchaseCharts).toBe(mockPurchaseCharts);
    // Pastikan tidak ada tautan mati ke /upload-mingguan pada headerActions setelah penghapusan halaman upload manual
    const headerLinks = findElements(dashboard.props.headerActions as ReactNode, (el) => el.props.href === "/upload-mingguan");
    expect(headerLinks).toHaveLength(0);

    // Non-farras (fadil, demon, awi, trian) tidak boleh menerima payload revenueForecast maupun flag allowForecast
    for (const username of ["fadil", "demon", "awi", "trian"]) {
      authState.user = {
        id: `u-${username}`,
        role: username === "demon" ? "admin" : "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang Indah Spa Resort",
        username,
      };
      const restrictedTree = await DashboardPage({
        searchParams: Promise.resolve({ mode: "range", startDate: "2026-11-01", endDate: "2026-12-12" }),
      });
      const [restrictedDashboard] = findElements(restrictedTree, (el) => el.type === SkeuoDashboard);
      expect(restrictedDashboard, username).toBeDefined();
      expect(restrictedDashboard.props.revenueForecast, username).toBeNull();
      expect(restrictedDashboard.props.allowForecast, username).toBe(false);
    }

    // Akun khusus Data Sheets (devita) langsung dialihkan ke /data-sheets tanpa merender Dashboard
    authState.user = {
      id: "u-devita",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "devita",
    };
    await expect(
      DashboardPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_REDIRECT:/data-sheets");
    expect(hookState.redirects).toEqual(["/data-sheets"]);
  });

  it("mengosongkan totalPurchase pada ReportButton (null, bukan Rp 0) saat periode berjalan belum memiliki baris RCV To GL", async () => {
    dashboardQueryState.mode = "month";
    dashboardQueryState.startDate = "2026-12-01";
    dashboardQueryState.endDate = "2026-12-06";
    dashboardQueryState.data = {
      meeting: {
        id: "m-dec",
        meeting_date: "2026-12-06",
        period_start: "2026-12-01",
        period_end: "2026-12-06",
        total_revenue: 150_000_000,
        total_purchase: 0,
        total_inventory: 0,
        purchase_filename: "(Belum diunggah)",
        inventory_filename: "(Belum diunggah)",
      },
      outlets: [
        {
          outlet_name: "Front Office",
          revenue_amount: 150_000_000,
          revenue_available: true,
          revenue_share_pct: 100,
        },
      ],
      suppliers: [],
      purchaseGroups: [],
      outletItems: [],
      previous: null,
      range: {
        revenueSource: "fo",
        revenueNotes: [],
        missingOutlets: [],
        purchaseNotes: ["Pembelian VHP belum tersedia untuk tanggal 01/12/2026 dst."],
        salesCoverage: [{ start: "2026-12-01", end: "2026-12-06" }],
        purchaseCoverage: [{ start: "2026-11-01", end: "2026-11-30" }],
        journalFilename: "vhp_cloud_readonly:pos-journal:2026-12-01_2026-12-06",
      },
    };

    const tree = await DashboardPage({ searchParams: Promise.resolve({}) });
    const [dashboard] = findElements(tree, (el) => el.type === SkeuoDashboard);
    const [reportBtn] = findElements(
      dashboard.props.headerActions as ReactNode,
      (el) => typeof el.props.sheet === "object" && el.props.sheet !== null,
    );
    expect(reportBtn).toBeDefined();
    const sheet = reportBtn.props.sheet as { purchases: { total: number | null; notes: string[] } };
    expect(sheet.purchases.total).toBeNull();
    expect(sheet.purchases.notes).toEqual(["Pembelian VHP belum tersedia untuk tanggal 01/12/2026 dst."]);
  });

  it("menampilkan ExecutiveVhpPdfButton khusus Direksi/Owner (normal & bulan tutup buku) sambil mengalihkan GM ke /data-sheets selama Dashboard disembunyikan", async () => {
    dashboardQueryState.mode = "range";
    dashboardQueryState.startDate = "2026-11-01";
    dashboardQueryState.endDate = "2026-11-30";
    dashboardQueryState.data = {
      meeting: {
        id: "m-nov",
        meeting_date: "2026-11-30",
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        total_revenue: 954_571_758,
        total_purchase: 320_000_000,
        total_inventory: 0,
        inventory_filename: "(Belum diunggah)",
      },
      outlets: [],
      suppliers: [],
      purchaseGroups: [],
      outletItems: [],
      previous: null,
    };

    // Akun GM: Dashboard standar muncul kembali dan isinya sama persis dengan user awi (SkeuoDashboard + ReportButton Unduh laporan, tanpa Forecast & tanpa ExecutivePnlDashboard)
    for (const rawGm of ["gm", "GM", "gm@sanghyang-analytics.local"]) {
      hookState.redirects = [];
      dashboardQueryState.unifiedCalls = 0;
      executivePnlMock.calls = 0;
      authState.user = {
        id: "u-gm",
        role: "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang Indah Spa Resort",
        username: rawGm,
      };
      const gmTree = await DashboardPage({
        searchParams: Promise.resolve({ mode: "range", startDate: "2026-11-01", endDate: "2026-11-30" }),
      });
      expect(hookState.redirects, rawGm).toEqual([]);
      expect(dashboardQueryState.unifiedCalls, rawGm).toBe(1);
      expect(executivePnlMock.calls, rawGm).toBe(0);
      const gmDash = findElements(gmTree, (el) => el.type === SkeuoDashboard)[0];
      expect(gmDash, rawGm).toBeDefined();
      expect(gmDash?.props.allowForecast, rawGm).toBe(false);
      expect(gmDash?.props.revenueForecast, rawGm).toBeNull();
      expect(findElements(gmTree, (el) => el.type === ExecutivePnlDashboard), rawGm).toHaveLength(0);
      const gmActions = gmDash?.props.headerActions as ReactNode;
      expect(findElements(gmActions, (el) => el.type === ReportButton), rawGm).toHaveLength(1);
      expect(findElements(gmActions, (el) => el.type === ExecutiveVhpPdfButton), rawGm).toHaveLength(0);
    }

    // Cabang !query.data: GM menampilkan pesan rentang kosong standar (bukan ExecutivePnlDashboard)
    dashboardQueryState.data = null;
    dashboardQueryState.unifiedCalls = 0;
    executivePnlMock.calls = 0;
    hookState.redirects = [];
    authState.user = {
      id: "u-gm",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "gm",
    };
    const gmEmptyTree = await DashboardPage({
      searchParams: Promise.resolve({ mode: "range", startDate: "2026-10-01", endDate: "2026-10-31" }),
    });
    expect(hookState.redirects).toEqual([]);
    expect(executivePnlMock.calls).toBe(0);
    expect(findElements(gmEmptyTree, (el) => el.type === ExecutivePnlDashboard)).toHaveLength(0);

    // Sesi login dengan username kosong tidak boleh memicu redirect loop ke "/"
    hookState.redirects = [];
    authState.user = {
      id: "u-empty-email",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "",
    };
    const emptyUserTree = await DashboardPage({
      searchParams: Promise.resolve({ mode: "range", startDate: "2026-10-01", endDate: "2026-10-31" }),
    });
    expect(emptyUserTree).toBeTruthy();
    expect(hookState.redirects).toEqual([]);

    dashboardQueryState.data = {
      meeting: {
        id: "m-nov",
        meeting_date: "2026-11-30",
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        total_revenue: 954_571_758,
        total_purchase: 320_000_000,
        total_inventory: 0,
        inventory_filename: "(Belum diunggah)",
      },
      outlets: [],
      suppliers: [],
      purchaseGroups: [],
      outletItems: [],
      previous: null,
    };

    for (const username of ["owner", "direksi", "kukuh"]) {
      authState.user = {
        id: `u-${username}`,
        role: "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang Indah Spa Resort",
        username,
      };
      const execTree = await DashboardPage({
        searchParams: Promise.resolve({ mode: "range", startDate: "2026-11-01", endDate: "2026-11-30" }),
      });
      const [execDash] = findElements(execTree, (el) => el.type === ExecutivePnlDashboard);
      expect(execDash, username).toBeDefined();
      expect(findElements(execTree, (el) => el.type === SkeuoDashboard), username).toHaveLength(0);
      const pdfBtns = findElements(execDash.props.headerActions as ReactNode, (el) => el.type === ExecutiveVhpPdfButton);
      const printBtns = findElements(execDash.props.headerActions as ReactNode, (el) => el.type === ReportButton);
      expect(pdfBtns, username).toHaveLength(1);
      expect(pdfBtns[0].props.startDate).toBe("2026-11-01");
      expect(pdfBtns[0].props.endDate).toBe("2026-11-30");
      expect(printBtns, username).toHaveLength(0);
    }

    // Cabang bulan tutup buku tanpa weekly_meetings (!query.data): GM/Direksi tetap mendapat ExecutiveVhpPdfButton
    dashboardQueryState.data = null;
    dashboardQueryState.startDate = "2026-10-01";
    dashboardQueryState.endDate = "2026-10-31";
    authState.user = {
      id: "u-direksi",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "direksi",
    };
    const closedTree = await DashboardPage({
      searchParams: Promise.resolve({ mode: "range", startDate: "2026-10-01", endDate: "2026-10-31" }),
    });
    const [closedDash] = findElements(closedTree, (el) => el.type === ExecutivePnlDashboard);
    expect(closedDash).toBeDefined();
    const closedPdfBtns = findElements(closedDash.props.headerActions as ReactNode, (el) => el.type === ExecutiveVhpPdfButton);
    expect(closedPdfBtns).toHaveLength(1);
    expect(closedPdfBtns[0].props.startDate).toBe("2026-10-01");
    expect(closedPdfBtns[0].props.endDate).toBe("2026-10-31");
  });

  it("notices pada Dashboard eksekutif GM/Direksi tidak menampilkan label Google Sheets saat terjadi galat status VHP", async () => {
    dashboardQueryState.mode = "range";
    dashboardQueryState.startDate = "2026-11-01";
    dashboardQueryState.endDate = "2026-11-30";
    dashboardQueryState.sourceErrors = ["Status sinkron VHP Cloud: timeout"];
    dashboardQueryState.data = {
      meeting: {
        id: "m-nov",
        meeting_date: "2026-11-30",
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        total_revenue: 954_571_758,
        total_purchase: 320_000_000,
        total_inventory: 0,
        inventory_filename: "(Belum diunggah)",
      },
      outlets: [],
      suppliers: [],
      purchaseGroups: [],
      outletItems: [],
      previous: null,
    };

    for (const username of ["owner", "direksi", "kukuh"]) {
      authState.user = {
        id: `u-${username}`,
        role: "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang Indah Spa Resort",
        username,
      };
      const execTree = await DashboardPage({
        searchParams: Promise.resolve({ mode: "range", startDate: "2026-11-01", endDate: "2026-11-30" }),
      });
      const [execDash] = findElements(execTree, (el) => el.type === ExecutivePnlDashboard);
      expect(execDash, username).toBeDefined();
      const noticeNode = execDash.props.notices as ReactNode;
      const noticeParagraphs = findElements(noticeNode, (el) => el.type === "p");
      const noticeText = noticeParagraphs.map((p) => String(p.props.children ?? "")).join(" ");
      expect(noticeText, username).not.toContain("Google Sheets");
      expect(noticeText, username).toContain("VHP");
    }
  });
});
