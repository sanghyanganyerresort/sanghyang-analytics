import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authRuntime = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin", propertyId: "prop-1", username: "admin" as string } as {
    id: string;
    role: string;
    propertyId: string | null;
    username: string;
  } | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => authRuntime.user,
}));

const browserCookies = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (browserCookies.has(name) ? { name, value: browserCookies.get(name)! } : undefined),
  }),
}));

const authUsers = vi.hoisted(() => ({
  users: [] as Array<{ id: string; email?: string; created_at: string; banned_until?: string | null }>,
  profiles: [] as Array<{ id: string; role: string }>,
  listUsersCalls: 0,
  targetCalls: 0,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        listUsers: async () => {
          authUsers.listUsersCalls += 1;
          return { data: { users: authUsers.users }, error: null };
        },
      },
    },
    from: () => ({
      select: async () => ({ data: authUsers.profiles, error: null }),
    }),
  }),
}));

vi.mock("@/lib/dashboard/outlet-targets-query", () => ({
  getOutletTargets: async () => {
    authUsers.targetCalls += 1;
    return [];
  },
}));
vi.mock("@/lib/dashboard/settings-query", () => ({
  getDivisionBudgets: async () => null,
  getRoomSettings: async () => null,
  getMenuRules: async () => null,
}));
vi.mock("@/lib/engineering/queries", () => ({
  listEngAccess: async () => ({ rows: [], schemaReady: false }),
}));
vi.mock("./data-sources", () => ({ DataSources: () => null }));
vi.mock("./change-own-password", () => ({ ChangeOwnPassword: () => null }));

import PengaturanPage from "./page";
import { ChangeOwnPassword } from "./change-own-password";
import { UserAdmin, type ManagedUser } from "./user-admin";
import { KnowledgeGraphNavToggle } from "./knowledge-graph-nav-toggle";

function findElementByType<P>(node: ReactNode, targetType: unknown): ReactElement<P> | null {
  if (!isValidElement(node)) return null;
  if (node.type === targetType) return node as ReactElement<P>;
  const children = (node.props as { children?: ReactNode }).children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const hit = findElementByType<P>(child, targetType);
      if (hit) return hit;
    }
  } else if (children) {
    return findElementByType<P>(children, targetType);
  }
  return null;
}

describe("PengaturanPage user filtering", () => {
  beforeEach(() => {
    authRuntime.user = { id: "admin-1", role: "admin", propertyId: "prop-1", username: "admin" };
    authUsers.listUsersCalls = 0;
    authUsers.targetCalls = 0;
    authUsers.users = [
      { id: "u1", email: "awi@sanghyang-analytics.local", created_at: "2026-11-01T00:00:00Z", banned_until: null },
      { id: "u2", email: "demon@gmail.com", created_at: "2026-11-02T00:00:00Z", banned_until: null },
      { id: "u2-shadow", email: "demon@sanghyang-analytics.local", created_at: "2026-11-02T01:00:00Z", banned_until: null },
      { id: "u-owner", email: "owner@sanghyang-analytics.local", created_at: "2026-11-02T02:00:00Z", banned_until: null },
      { id: "u-direksi-shadow", email: "direksi@sanghyang-analytics.local", created_at: "2026-11-02T03:00:00Z", banned_until: null },
      { id: "u3", email: "other-app-user@gmail.com", created_at: "2026-11-03T00:00:00Z", banned_until: null },
      { id: "u4", email: "outsider@example.com", created_at: "2026-11-04T00:00:00Z", banned_until: null },
      { id: "u5", email: undefined, created_at: "2026-11-05T00:00:00Z", banned_until: null },
    ];
    authUsers.profiles = [
      { id: "u1", role: "staff" },
      { id: "u2", role: "admin" },
      { id: "u-owner", role: "staff" },
      { id: "u3", role: "staff" },
    ];
  });

  it("filters Supabase Auth users with canonical isAppAccount + deduplicates so shadow duplicates and external apps never leak into UserAdmin", async () => {
    const tree = await PengaturanPage();
    const ownPassEl = findElementByType<{ username: string }>(tree, ChangeOwnPassword);
    expect(ownPassEl).not.toBeNull();
    expect(ownPassEl!.props.username).toBe("admin");
    const userAdminEl = findElementByType<{ users: ManagedUser[]; currentUserId: string }>(tree, UserAdmin);
    expect(userAdminEl).not.toBeNull();
    expect(userAdminEl!.props.users.map((u) => u.username)).toEqual(["awi", "demon", "owner"]);
    expect(userAdminEl!.props.users.map((u) => u.id)).toEqual(["u1", "u2", "u-owner"]);
  });

  it("mengalihkan pengunjung tanpa sesi ke /login", async () => {
    authRuntime.user = null;
    await expect(PengaturanPage()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(authUsers.listUsersCalls).toBe(0);
    expect(authUsers.targetCalls).toBe(0);
  });

  it("menampilkan HANYA ChangeOwnPassword tanpa mengeksekusi kueri admin untuk non-admin, devita, gm, owner, dan direksi (meski role admin)", async () => {
    for (const account of [
      { username: "awi", role: "staff" },
      { username: "trian", role: "staff" },
      { username: "fadil", role: "staff" },
      { username: "devita", role: "admin" },
      { username: "gm", role: "admin" },
      { username: "owner", role: "admin" },
      { username: "direksi", role: "admin" },
    ]) {
      authUsers.listUsersCalls = 0;
      authUsers.targetCalls = 0;
      authRuntime.user = { id: `u-${account.username}`, role: account.role, propertyId: "prop-1", username: account.username };
      const tree = await PengaturanPage();
      const ownPassEl = findElementByType<{ username: string }>(tree, ChangeOwnPassword);
      expect(ownPassEl, account.username).not.toBeNull();
      expect(ownPassEl!.props.username, account.username).toBe(account.username);
      expect(findElementByType(tree, UserAdmin), account.username).toBeNull();
      expect(findElementByType(tree, KnowledgeGraphNavToggle), account.username).toBeNull();
      expect(authUsers.listUsersCalls, account.username).toBe(0);
      expect(authUsers.targetCalls, account.username).toBe(0);
    }
  });

  it("hanya menampilkan ubah password sendiri bagi staf, akun all-in (meski role admin), Marketing, Engineering, dan departemen; developer admin tetap melihat Pengaturan admin", async () => {
    for (const [username, role] of [
      ["staf_baru", "staff"],
      ["awi", "admin"],
      ["trian", "admin"],
      ["hera", "admin"],
      ["kukuh", "staff"],
      ["kukuh", "admin"],
      ["fadil", "staff"],
      ["farhan", "staff"],
      ["gita", "staff"],
    ] as const) {
      authUsers.listUsersCalls = 0;
      authRuntime.user = { id: `u-${username}`, role, propertyId: "prop-1", username };
      const tree = await PengaturanPage();
      expect(findElementByType<{ username: string }>(tree, ChangeOwnPassword)?.props.username, username).toBe(username);
      expect(findElementByType(tree, UserAdmin), username).toBeNull();
      expect(authUsers.listUsersCalls, username).toBe(0);
    }
    for (const username of ["farras", "demon"]) {
      authRuntime.user = { id: `u-${username}`, role: "admin", propertyId: "prop-1", username };
      const tree = await PengaturanPage();
      expect(findElementByType(tree, UserAdmin), username).not.toBeNull();
      expect(findElementByType(tree, ChangeOwnPassword), username).not.toBeNull();
    }
  });
});

describe("PengaturanPage Knowledge Graph switch", () => {
  beforeEach(() => {
    authRuntime.user = { id: "admin-1", role: "admin", propertyId: "prop-1", username: "admin" };
    browserCookies.clear();
    authUsers.users = [];
    authUsers.profiles = [];
  });

  const lastRow = async () => {
    const tree = (await PengaturanPage()) as ReactElement<{ children: ReactNode[] }>;
    const rows = tree.props.children.filter(isValidElement);
    return rows.at(-1) as ReactElement<{ shown: boolean }>;
  };

  it("is the last row of the page and starts from the cookie this browser sent", async () => {
    browserCookies.set("sa-nav-knowledge-graph", "1");
    const row = await lastRow();
    expect(row.type).toBe(KnowledgeGraphNavToggle);
    expect(row.props.shown).toBe(true);
  });

  it("starts switched off when the browser has no cookie yet", async () => {
    const row = await lastRow();
    expect(row.type).toBe(KnowledgeGraphNavToggle);
    expect(row.props.shown).toBe(false);
  });
});
