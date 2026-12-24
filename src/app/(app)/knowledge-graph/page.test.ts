import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: {
    id: "u-farras",
    role: "admin",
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
  marketingRefusal: null as Response | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => state.user,
}));
vi.mock("@/lib/marketing/web", () => ({
  marketingAccess: async () => state.marketingRefusal,
}));
vi.mock("@/components/knowledge-graph/knowledge-graph-view", () => ({
  KnowledgeGraphView: () => null,
}));

import KnowledgeGraphPage from "./page";
import { KnowledgeGraphView } from "@/components/knowledge-graph/knowledge-graph-view";

describe("KnowledgeGraphPage akses lintas seluruh username", () => {
  beforeEach(() => {
    state.marketingRefusal = null;
    state.user = {
      id: "u-farras",
      role: "admin",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "farras",
    };
  });

  it("mengalihkan akun khusus Data Sheets (devita) ke /data-sheets dan Direksi (owner/direksi) ke /", async () => {
    state.user = { id: "u-devita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" };
    await expect(KnowledgeGraphPage()).rejects.toThrow("NEXT_REDIRECT:/data-sheets");

    for (const username of ["owner", "direksi"]) {
      state.user = { id: `u-${username}`, role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username };
      await expect(KnowledgeGraphPage(), username).rejects.toThrow("NEXT_REDIRECT:/");
    }
  });

  it("menampilkan penolakan saat marketingAccess menolak", async () => {
    state.marketingRefusal = new Response("Tidak ada akses ke Marketing properti ini.", { status: 403 });
    const el = (await KnowledgeGraphPage()) as ReactElement<{ children?: string }>;
    expect(isValidElement(el)).toBe(true);
    expect(el.type).toBe("p");
    expect(el.props.children).toBe("Tidak ada akses ke Marketing properti ini.");
  });

  it("meneruskan hak akses tautan yang tepat untuk semua akun non-devita", async () => {
    const cases: Array<{
      username: string;
      role: string;
      expectedRestricted: boolean;
      expectedSettings: boolean;
      expectedDashboard: boolean;
      expectedDataSheets: boolean;
      expectedDailyMonitor: boolean;
      expectedForecast: boolean;
    }> = [
      { username: "farras", role: "admin", expectedRestricted: true, expectedSettings: true, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: true, expectedForecast: true },
      { username: "demon", role: "admin", expectedRestricted: true, expectedSettings: true, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: true, expectedForecast: false },
      // fadil (marketing): tanpa Daily Inventory, tanpa Engineering, tanpa Pantauan Harian, tanpa Pengaturan admin, tanpa Forecast.
      { username: "fadil", role: "admin", expectedRestricted: true, expectedSettings: false, expectedDashboard: true, expectedDataSheets: false, expectedDailyMonitor: false, expectedForecast: false },
      { username: "fadil", role: "staff", expectedRestricted: true, expectedSettings: false, expectedDashboard: true, expectedDataSheets: false, expectedDailyMonitor: false, expectedForecast: false },
      { username: "awi", role: "admin", expectedRestricted: true, expectedSettings: false, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: true, expectedForecast: false },
      { username: "hera", role: "staff", expectedRestricted: true, expectedSettings: false, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: true, expectedForecast: false },
      { username: "staf_baru", role: "admin", expectedRestricted: false, expectedSettings: true, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: false, expectedForecast: false },
      { username: "gm", role: "staff", expectedRestricted: true, expectedSettings: false, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: true, expectedForecast: false },
      // owner dan direksi (khusus Dashboard) dialihkan ke / di atas; awi dan trian (all-in) membuka tab Marketing terbatas.
      { username: "awi", role: "staff", expectedRestricted: true, expectedSettings: false, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: true, expectedForecast: false },
      { username: "trian", role: "staff", expectedRestricted: true, expectedSettings: false, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: true, expectedForecast: false },
      { username: "staf_baru", role: "staff", expectedRestricted: false, expectedSettings: false, expectedDashboard: true, expectedDataSheets: true, expectedDailyMonitor: false, expectedForecast: false },
    ];

    for (const c of cases) {
      state.user = {
        id: `u-${c.username}`,
        role: c.role,
        propertyId: "prop-1",
        propertyName: "Sanghyang",
        username: c.username,
      };
      const el = (await KnowledgeGraphPage()) as ReactElement<{
        canAccessRestrictedMarketing: boolean;
        canAccessSettings: boolean;
        canViewDashboard: boolean;
        canAccessDataSheets: boolean;
        canViewDailyMonitor: boolean;
        canViewForecast: boolean;
      }>;
      expect(el.type, c.username).toBe(KnowledgeGraphView);
      expect(el.props.canAccessRestrictedMarketing, c.username).toBe(c.expectedRestricted);
      expect(el.props.canAccessSettings, c.username).toBe(c.expectedSettings);
      expect(el.props.canViewDashboard, c.username).toBe(c.expectedDashboard);
      expect(el.props.canAccessDataSheets, c.username).toBe(c.expectedDataSheets);
      expect(el.props.canViewDailyMonitor, c.username).toBe(c.expectedDailyMonitor);
      expect(el.props.canViewForecast, c.username).toBe(c.expectedForecast);
    }
  });
});
