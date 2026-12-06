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
const eng = vi.hoisted(() => ({ canView: false }));
vi.mock("@/lib/engineering/queries", () => ({
  getEngAccess: async () => ({ schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: eng.canView, canView: eng.canView }),
}));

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
  const rail = findElementByType<{ isAdmin: boolean; showKnowledgeGraph: boolean; dataSheetsOnly?: boolean; showEngineering?: boolean }>(tree, IconRail);
  expect(rail).not.toBeNull();
  return rail!.props;
}

describe("AppLayout reads the Knowledge Graph switch on the server", () => {
  beforeEach(() => {
    jar.values.clear();
    eng.canView = false;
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
    expect(props).toEqual({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true, showEngineering: false });
    expect(visibleNavItems(props).map((i) => i.href)).toEqual(["/data-sheets"]);
  });

  it("adds Engineering next to Daily Inventory for devita once she has Engineering access (owner, 5 Dec 2026)", async () => {
    eng.canView = true;
    auth.user = { id: "u-devita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" };
    const props = await railProps();
    expect(props).toMatchObject({ dataSheetsOnly: true, showEngineering: true });
    expect(visibleNavItems(props).map((i) => i.href)).toEqual(["/data-sheets", "/engineering"]);
  });

  it("menampilkan seluruh tab operasional dan Marketing tanpa tab Pengaturan untuk akun read-only gm dan owner", async () => {
    eng.canView = true;
    for (const [username, role] of [
      ["gm", "staff"],
      ["owner", "admin"],
    ] as const) {
      auth.user = { id: `u-${username}`, role, propertyId: "prop-1", propertyName: "Sanghyang", username };
      const tree = await AppLayout({ children: null });
      const rail = findElementByType<{ isAdmin: boolean; showKnowledgeGraph: boolean; dataSheetsOnly?: boolean; showEngineering?: boolean }>(tree, IconRail);
      const topBar = findElementByType<{ username: string; role: string; propertyName: string | null; readOnly?: boolean }>(tree, TopBar);
      expect(rail, username).not.toBeNull();
      expect(topBar, username).not.toBeNull();
      expect(rail!.props, username).toEqual({
        isAdmin: false,
        showKnowledgeGraph: false,
        dataSheetsOnly: false,
        showEngineering: true,
      });
      expect(topBar!.props.readOnly, username).toBe(true);
      const items = visibleNavItems(rail!.props);
      expect(items.map((i) => i.label), username).toEqual([
        "Dashboard",
        "Daily Inventory",
        "Engineering",
        "Laporan Resort",
        "Marketing",
      ]);
      expect(items.map((i) => i.href), username).not.toContain("/pengaturan");
    }
  });
});
