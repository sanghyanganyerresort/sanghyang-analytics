import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ values: new Map<string, string>() }));
const auth = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username: "admin" },
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.values.has(name) ? { name, value: jar.values.get(name)! } : undefined),
  }),
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => auth.user,
}));
vi.mock("@/lib/actions/auth", () => ({ signOut: async () => {} }));

import AppLayout from "./layout";
import { IconRail, TopBar } from "@/components/app-chrome";
import { visibleNavItems } from "@/components/app-nav";

function findElementByType<P>(node: ReactNode, targetType: unknown): ReactElement<P> | null {
  if (!isValidElement(node)) return null;
  if (node.type === targetType) return node as ReactElement<P>;
  const children = (node.props as { children?: ReactNode }).children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const hit = findElementByType<P>(child, targetType);
    if (hit) return hit;
  }
  return null;
}

async function railProps() {
  const tree = await AppLayout({ children: null });
  const rail = findElementByType<{
    isAdmin: boolean;
    showKnowledgeGraph: boolean;
    dataSheetsOnly?: boolean;
    strictDataSheetsOnly?: boolean;
    dashboardOnly?: boolean;
    canRequestWo?: boolean;
    canOpenDailyInventory?: boolean;
    canViewDashboard?: boolean;
    showDailyMonitorNav?: boolean;
    canViewMarketingSchedule?: boolean;
  }>(tree, IconRail);
  expect(rail).not.toBeNull();
  return rail!.props;
}

describe("AppLayout reads the Knowledge Graph switch on the server", () => {
  beforeEach(() => {
    jar.values.clear();
    auth.user = { id: "admin-1", role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username: "admin" };
  });

  it("passes the switch to the rail when this browser turned it on, so the first paint already has the item", async () => {
    jar.values.set("sa-nav-knowledge-graph", "1");
    expect(await railProps()).toMatchObject({ isAdmin: true, showKnowledgeGraph: true, dataSheetsOnly: false });
  });

  it("keeps the item hidden for a browser without the cookie or with the switch off", async () => {
    expect((await railProps()).showKnowledgeGraph).toBe(false);
    jar.values.set("sa-nav-knowledge-graph", "0");
    expect((await railProps()).showKnowledgeGraph).toBe(false);
  });

  it("menampilkan Jadwal Marketing, Daily Inventory, Buat WO, Buat MR, dan Pengaturan untuk akun terbatas devita meskipun cookie KG aktif", async () => {
    jar.values.set("sa-nav-knowledge-graph", "1");
    auth.user = { id: "u-devita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" };
    const props = await railProps();
    expect(props).toEqual({
      isAdmin: false,
      showKnowledgeGraph: false,
      dataSheetsOnly: true,
      strictDataSheetsOnly: false,
      dashboardOnly: false,
      canRequestWo: true,
      canOpenDailyInventory: true,
      canViewDashboard: false,
      showDailyMonitorNav: false,
      canViewMarketingSchedule: true,
    });
    // Akun terbatas tetap melihat Jadwal Marketing di posisi teratas, Daily Inventory, WO/MR, dan Pengaturan.
    expect(visibleNavItems(props).map((i) => i.href)).toEqual([
      "/jadwal-marketing",
      "/data-sheets",
      "/engineering/baru",
      "/engineering/mr/baru",
      "/pengaturan",
    ]);
  });

  it("menampilkan Dashboard, Pantauan Harian, dan Jadwal Marketing untuk GM; hanya Dashboard dan Pengaturan untuk Direksi (owner/direksi)", async () => {
    // 1. GM
    jar.values.set("sa-nav-knowledge-graph", "0");
    auth.user = { id: "u-gm", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "gm" };
    const gmTree = await AppLayout({ children: null });
    const gmRail = findElementByType<{
      isAdmin: boolean;
      showKnowledgeGraph: boolean;
      dataSheetsOnly?: boolean;
      dashboardOnly?: boolean;
      canRequestWo?: boolean;
      canOpenDailyInventory?: boolean;
      canViewDashboard?: boolean;
      showDailyMonitorNav?: boolean;
      canViewMarketingSchedule?: boolean;
    }>(gmTree, IconRail);
    const gmTopBar = findElementByType<{ username: string; role: string; propertyName: string | null; readOnly?: boolean }>(gmTree, TopBar);
    expect(gmRail).not.toBeNull();
    expect(gmTopBar).not.toBeNull();
    expect(gmRail!.props).toEqual({
      isAdmin: false,
      showKnowledgeGraph: false,
      dataSheetsOnly: false,
      strictDataSheetsOnly: false,
      dashboardOnly: false,
      canRequestWo: false,
      canOpenDailyInventory: true,
      canViewDashboard: true,
      showDailyMonitorNav: true,
      canViewMarketingSchedule: true,
    });
    expect(gmTopBar!.props.readOnly).toBe(true);
    expect(visibleNavItems(gmRail!.props).map((i) => i.label)).toEqual([
      "Dashboard",
      "Pantauan Harian",
      "Jadwal Marketing",
      "Daily Inventory",
      "Laporan Resort",
      "Marketing",
      "Pengaturan",
    ]);

    // 2. Direksi (owner / direksi) — bahkan bila cookie KG aktif dan role di DB admin
    jar.values.set("sa-nav-knowledge-graph", "1");
    for (const username of ["owner", "direksi"] as const) {
      auth.user = { id: `u-${username}`, role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username };
      const tree = await AppLayout({ children: null });
      const rail = findElementByType<{
        isAdmin: boolean;
        showKnowledgeGraph: boolean;
        dataSheetsOnly?: boolean;
        dashboardOnly?: boolean;
        canRequestWo?: boolean;
        canOpenDailyInventory?: boolean;
        canViewDashboard?: boolean;
        showDailyMonitorNav?: boolean;
        canViewMarketingSchedule?: boolean;
      }>(tree, IconRail);
      const topBar = findElementByType<{ username: string; role: string; propertyName: string | null; readOnly?: boolean }>(tree, TopBar);
      expect(rail, username).not.toBeNull();
      expect(topBar, username).not.toBeNull();
      expect(rail!.props, username).toEqual({
        isAdmin: false,
        showKnowledgeGraph: false,
        dataSheetsOnly: false,
        strictDataSheetsOnly: false,
        dashboardOnly: true,
        canRequestWo: false,
        canOpenDailyInventory: false,
        canViewDashboard: true,
        showDailyMonitorNav: false,
        canViewMarketingSchedule: false,
      });
      expect(topBar!.props.readOnly, username).toBe(true);
      const items = visibleNavItems(rail!.props);
      expect(items.map((i) => i.label), username).toEqual(["Dashboard", "Pengaturan"]);
      expect(items.map((i) => i.href), username).toEqual(["/", "/pengaturan"]);
    }

    // 3. amy (all_in khusus /data-sheets dan /pengaturan saja) — bahkan bila cookie KG aktif dan role di DB admin
    jar.values.set("sa-nav-knowledge-graph", "1");
    auth.user = { id: "u-amy", role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username: "amy" };
    const amyTree = await AppLayout({ children: null });
    const amyRail = findElementByType<{
      isAdmin: boolean;
      showKnowledgeGraph: boolean;
      dataSheetsOnly?: boolean;
      strictDataSheetsOnly?: boolean;
      dashboardOnly?: boolean;
      canRequestWo?: boolean;
      canOpenDailyInventory?: boolean;
      canViewDashboard?: boolean;
      showDailyMonitorNav?: boolean;
      canViewMarketingSchedule?: boolean;
    }>(amyTree, IconRail);
    const amyTopBar = findElementByType<{ username: string; role: string; propertyName: string | null; readOnly?: boolean }>(amyTree, TopBar);
    expect(amyRail).not.toBeNull();
    expect(amyTopBar).not.toBeNull();
    expect(amyRail!.props).toEqual({
      isAdmin: false,
      showKnowledgeGraph: false,
      dataSheetsOnly: false,
      strictDataSheetsOnly: true,
      dashboardOnly: false,
      canRequestWo: false,
      canOpenDailyInventory: true,
      canViewDashboard: false,
      showDailyMonitorNav: false,
      canViewMarketingSchedule: false,
    });
    expect(amyTopBar!.props.readOnly).toBe(false);
    const amyItems = visibleNavItems(amyRail!.props);
    expect(amyItems.map((i) => i.label)).toEqual(["Daily Inventory", "Pengaturan"]);
    expect(amyItems.map((i) => i.href)).toEqual(["/data-sheets", "/pengaturan"]);
  });

  it("menyusun menu sesuai peta akses staf termasuk Jadwal Marketing", async () => {
    const railFor = async (username: string, role: string) => {
      auth.user = { id: `u-${username}`, role, propertyId: "prop-1", propertyName: "Sanghyang", username };
      const tree = await AppLayout({ children: null });
      const rail = findElementByType<Parameters<typeof visibleNavItems>[0]>(tree, IconRail);
      return visibleNavItems(rail!.props).map((i) => i.href);
    };
    expect(await railFor("fadil", "staff")).toEqual([
      "/",
      "/jadwal-marketing",
      "/laporan-resort",
      "/marketing",
      "/pengaturan",
    ]);
    expect(await railFor("gita", "staff")).toEqual([
      "/jadwal-marketing",
      "/data-sheets",
      "/engineering/baru",
      "/engineering/mr/baru",
      "/pengaturan",
    ]);
    expect(await railFor("farhan", "staff")).toEqual([
      "/jadwal-marketing",
      "/data-sheets",
      "/engineering/baru",
      "/engineering/mr/baru",
      "/pengaturan",
    ]);
    // awi, trian, dan hera melihat ikon Pantauan Harian dan Jadwal Marketing di bawah Dashboard.
    for (const username of ["awi", "trian", "hera"]) {
      expect(await railFor(username, "admin"), username).toEqual([
        "/",
        "/pantauan-harian",
        "/jadwal-marketing",
        "/data-sheets",
        "/engineering/baru",
        "/engineering/mr/baru",
        "/laporan-resort",
        "/marketing",
        "/pengaturan",
      ]);
    }
    for (const username of ["farras", "demon"]) {
      expect(await railFor(username, "admin"), username).toEqual([
        "/",
        "/pantauan-harian",
        "/jadwal-marketing",
        "/data-sheets",
        "/engineering/baru",
        "/engineering/mr/baru",
        "/laporan-resort",
        "/marketing",
        "/pengaturan",
      ]);
    }
    const newStaffNav = await railFor("staf_baru", "staff");
    expect(newStaffNav).toContain("/jadwal-marketing");
    expect(newStaffNav).toContain("/pengaturan");
  });
});
