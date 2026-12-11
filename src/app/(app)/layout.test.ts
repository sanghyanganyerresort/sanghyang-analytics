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
  const rail = findElementByType<{ isAdmin: boolean; showKnowledgeGraph: boolean; dataSheetsOnly?: boolean }>(tree, IconRail);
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

  it("hanya menampilkan menu Daily Inventory untuk akun terbatas devita meskipun cookie KG aktif", async () => {
    jar.values.set("sa-nav-knowledge-graph", "1");
    auth.user = { id: "u-devita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" };
    const props = await railProps();
    expect(props).toEqual({
      isAdmin: false,
      showKnowledgeGraph: false,
      dataSheetsOnly: true,
      canRequestWo: true,
      canOpenDailyInventory: true,
      canChangePassword: true,
    });
    // Akun terbatas tetap boleh meminta WO ke Engineering; Pengaturan langsung ke ganti kata sandi.
    expect(visibleNavItems(props).map((i) => i.href)).toEqual(["/data-sheets", "/engineering/baru", "/pengaturan/kata-sandi"]);
  });

  it("menampilkan seluruh tab operasional dan Marketing untuk akun read-only gm dan owner, dengan Pengaturan hanya ganti kata sandi", async () => {
    for (const [username, role] of [
      ["gm", "staff"],
      ["owner", "admin"],
    ] as const) {
      auth.user = { id: `u-${username}`, role, propertyId: "prop-1", propertyName: "Sanghyang", username };
      const tree = await AppLayout({ children: null });
      const rail = findElementByType<{ isAdmin: boolean; showKnowledgeGraph: boolean; dataSheetsOnly?: boolean }>(tree, IconRail);
      const topBar = findElementByType<{ username: string; role: string; propertyName: string | null; readOnly?: boolean }>(tree, TopBar);
      expect(rail, username).not.toBeNull();
      expect(topBar, username).not.toBeNull();
      expect(rail!.props, username).toEqual({
        isAdmin: false,
        showKnowledgeGraph: false,
        dataSheetsOnly: false,
        canRequestWo: false,
        canOpenDailyInventory: true,
        canChangePassword: true,
      });
      expect(topBar!.props.readOnly, username).toBe(true);
      const items = visibleNavItems(rail!.props);
      expect(items.map((i) => i.label), username).toEqual([
        "Dashboard",
        "Daily Inventory",
        "Laporan Resort",
        "Marketing",
        "Pengaturan",
      ]);
      expect(items.map((i) => i.href), username).not.toContain("/pengaturan");
      expect(items.map((i) => i.href), username).toContain("/pengaturan/kata-sandi");
    }
  });

  it("menyusun menu sesuai peta akses staf (pemilik, 11 Des 2026)", async () => {
    const railFor = async (username: string, role: string) => {
      auth.user = { id: `u-${username}`, role, propertyId: "prop-1", propertyName: "Sanghyang", username };
      const tree = await AppLayout({ children: null });
      const rail = findElementByType<Parameters<typeof visibleNavItems>[0]>(tree, IconRail);
      return visibleNavItems(rail!.props).map((i) => i.href);
    };
    expect(await railFor("fadil", "staff")).toEqual(["/", "/laporan-resort", "/marketing", "/pengaturan/kata-sandi"]);
    expect(await railFor("gita", "staff")).toEqual(["/data-sheets", "/engineering/baru", "/pengaturan/kata-sandi"]);
    expect(await railFor("farhan", "staff")).toEqual(["/data-sheets", "/engineering/baru", "/pengaturan/kata-sandi"]);
    // awi dan trian tidak membuka Pengaturan admin walau role-nya admin di database.
    for (const username of ["awi", "trian"]) {
      expect(await railFor(username, "admin"), username).toEqual([
        "/",
        "/data-sheets",
        "/engineering/baru",
        "/laporan-resort",
        "/marketing",
        "/pengaturan/kata-sandi",
      ]);
    }
    for (const username of ["farras", "demon"]) {
      expect(await railFor(username, "admin"), username).toContain("/pengaturan");
    }
    expect(await railFor("staf_baru", "staff")).toContain("/pengaturan/kata-sandi");
  });
});
