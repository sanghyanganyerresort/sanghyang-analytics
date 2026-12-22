import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  getPresentationData: vi.fn(),
  getHkItems: vi.fn(),
  getHkMovements: vi.fn(),
  getDmlSheets: vi.fn(),
  getSyncStates: vi.fn(),
  getDmlMrLines: vi.fn(),
  getVhpCloudSyncIndicator: vi.fn(),
  loadDashboardRevenueForecast: vi.fn(),
  getOutletTargets: vi.fn(),
  getDivisionBudgets: vi.fn(),
  getNights: vi.fn(),
  getRoomRevenue: vi.fn(),
  getRoomSettings: vi.fn(),
  getDbarSplit: vi.fn(),
  getMenuRules: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
  };
});
vi.mock("@/lib/auth/role", () => ({
  currentUser: mocks.currentUser,
}));
vi.mock("@/lib/actions/weekly-meeting", () => ({
  getPresentationData: mocks.getPresentationData,
}));
vi.mock("@/lib/sheets/queries", () => ({
  getHkItems: mocks.getHkItems,
  getHkMovements: mocks.getHkMovements,
  getDmlSheets: mocks.getDmlSheets,
  getSyncStates: mocks.getSyncStates,
  getDmlMrLines: mocks.getDmlMrLines,
}));
vi.mock("@/lib/vhp-cloud/status", () => ({
  getVhpCloudSyncIndicator: mocks.getVhpCloudSyncIndicator,
}));
vi.mock("@/lib/forecast/pipeline", () => ({
  loadDashboardRevenueForecast: mocks.loadDashboardRevenueForecast,
}));
vi.mock("./outlet-targets-query", () => ({
  getOutletTargets: mocks.getOutletTargets,
}));
vi.mock("./settings-query", () => ({
  getDbarSplit: mocks.getDbarSplit,
  getDivisionBudgets: mocks.getDivisionBudgets,
  getMenuRules: mocks.getMenuRules,
  getRoomRevenue: mocks.getRoomRevenue,
  getRoomSettings: mocks.getRoomSettings,
}));
vi.mock("./occupancy-query", () => ({
  getNights: mocks.getNights,
}));

import { getUnifiedDashboardData } from "./dashboard-data";

describe("getUnifiedDashboardData isolasi akun eksekutif (Direksi & GM)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPresentationData.mockResolvedValue({
      allMeetings: [
        {
          id: "m-nov",
          meeting_date: "2026-11-30",
          period_start: "2026-11-01",
          period_end: "2026-11-30",
          revenue_source: "fo",
          journal_filename: "vhp_cloud_readonly:pos-journal:2026-11-01_2026-11-30",
          purchase_filename: "vhp_cloud_readonly:receiving-gl:2026-11-01_2026-11-30",
          fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
        },
      ],
      data: {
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
      },
      matchedCount: 1,
      mode: "month",
      selectedMeetingId: "m-nov",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      month: "2026-11",
    });
    mocks.getVhpCloudSyncIndicator.mockResolvedValue({
      status: "ok",
      lastSyncedAt: new Date().toISOString(),
      businessDate: "2026-12-10",
      latestAuditDate: "2026-12-10",
      receivingStatus: "ok",
      receivingLastSyncedAt: new Date().toISOString(),
      receivingInventoryRows: 120,
      receivingDateTo: "2026-12-10",
    });
    mocks.getHkItems.mockRejectedValue(new Error("Sheets tidak boleh dipanggil untuk eksekutif"));
    mocks.getHkMovements.mockRejectedValue(new Error("Sheets tidak boleh dipanggil untuk eksekutif"));
    mocks.getDmlSheets.mockRejectedValue(new Error("Sheets tidak boleh dipanggil untuk eksekutif"));
    mocks.getSyncStates.mockRejectedValue(new Error("Sheets tidak boleh dipanggil untuk eksekutif"));
    mocks.getDmlMrLines.mockRejectedValue(new Error("Sheets tidak boleh dipanggil untuk eksekutif"));
  });

  it("Direksi (owner/direksi) dan Auditor (kukuh) tidak membaca Google Sheets (HK/DML/Store) dan tidak membawa pengingat Google Sheets", async () => {
    for (const username of ["owner", "direksi", "kukuh"]) {
      vi.clearAllMocks();
      mocks.currentUser.mockResolvedValue({
        id: `u-${username}`,
        role: "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang Indah Spa Resort",
        username,
      });

      const res = await getUnifiedDashboardData({ mode: "month", month: "2026-11" });

      expect(mocks.getHkItems, username).not.toHaveBeenCalled();
      expect(mocks.getHkMovements, username).not.toHaveBeenCalled();
      expect(mocks.getDmlSheets, username).not.toHaveBeenCalled();
      expect(mocks.getSyncStates, username).not.toHaveBeenCalled();
      expect(mocks.getDmlMrLines, username).not.toHaveBeenCalled();
      expect(mocks.loadDashboardRevenueForecast, username).not.toHaveBeenCalled();
      expect(mocks.getOutletTargets, username).not.toHaveBeenCalled();
      expect(mocks.getNights, username).not.toHaveBeenCalled();

      expect(res.sourceErrors, username).toEqual([]);
      expect(res.reminders, username).not.toBeNull();
      const sheetsGroup = res.reminders?.groups.find((g) => g.name === "Google Sheets");
      expect(sheetsGroup?.items ?? [], username).toEqual([]);
    }
  });

  it("Direksi/GM tetap mendapat reminders VHP-only meskipun periode tutup buku lama tidak memiliki query.data", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "u-owner",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "owner",
    });
    mocks.getPresentationData.mockResolvedValueOnce({
      allMeetings: [
        {
          id: "m-nov",
          meeting_date: "2026-11-30",
          period_start: "2026-11-01",
          period_end: "2026-11-30",
          revenue_source: "fo",
        },
      ],
      data: null,
      matchedCount: 0,
      mode: "month",
      selectedMeetingId: null,
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      month: "2026-10",
    });

    const res = await getUnifiedDashboardData({ mode: "month", month: "2026-10" });
    expect(mocks.getHkItems).not.toHaveBeenCalled();
    expect(res.query.data).toBeNull();
    expect(res.reminders).not.toBeNull();
    expect(res.reminders?.groups.find((g) => g.name === "Google Sheets")?.items ?? []).toEqual([]);
  });
});
