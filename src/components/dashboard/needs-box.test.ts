import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  username: "farras",
  marketingAccessRefused: false,
  balanceCalls: 0,
  waImportCalls: 0,
  capturedItems: [] as { title: string; href?: string; action?: string }[],
}));

vi.mock("react", () => ({
  cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => ({ id: "u-1", username: state.username, role: state.username === "farras" ? "admin" : "staff", propertyId: "p-1", propertyName: "Sanghyang" }),
}));
vi.mock("@/lib/format-date", () => ({
  todayISO: () => "2026-12-07",
}));
vi.mock("@/lib/marketing/web", () => ({
  marketingAccess: async () => (state.marketingAccessRefused ? new Response("forbidden", { status: 403 }) : null),
  adsBalanceData: async () => {
    state.balanceCalls += 1;
    return { balance: { remaining: 500_000, daysLeft: 2 } };
  },
  lastWaImport: async () => {
    state.waImportCalls += 1;
    return null;
  },
}));
vi.mock("./notification-bell", () => ({
  NotificationBell: (props: { items: { title: string; href?: string; action?: string }[] | null }) => {
    state.capturedItems = props.items ?? [];
    return null;
  },
}));

import { NeedsBell } from "./needs-box";

describe("NeedsBell RBAC untuk notifikasi Marketing / BOOKING BY WA", () => {
  beforeEach(() => {
    state.username = "farras";
    state.marketingAccessRefused = false;
    state.balanceCalls = 0;
    state.waImportCalls = 0;
    state.capturedItems = [];
  });

  it("tidak memanggil atau menampilkan notifikasi Import BOOKING BY WA maupun saldo iklan untuk staf biasa di luar peta akses", async () => {
    for (const u of ["staf_baru", "staf_lain"]) {
      state.username = u;
      state.balanceCalls = 0;
      state.waImportCalls = 0;
      state.capturedItems = [];
      const el = await NeedsBell({ reminders: null });
      const props = (el as { props: { items: { title: string }[] } }).props;
      expect(state.balanceCalls).toBe(0);
      expect(state.waImportCalls).toBe(0);
      expect(props.items.some((i) => /BOOKING BY WA|Saldo iklan/i.test(i.title))).toBe(false);
    }
  });

  it("tidak pernah memanggil lastWaImport atau menampilkan Import BOOKING BY WA, tetapi tetap menampilkan saldo iklan untuk akun berhak", async () => {
    for (const u of ["farras", "demon", "fadil", "awi", "trian", "hera"]) {
      state.username = u;
      state.balanceCalls = 0;
      state.waImportCalls = 0;
      const el = await NeedsBell({ reminders: null });
      const props = (el as { props: { items: { title: string }[] } }).props;
      expect(state.waImportCalls).toBe(0);
      expect(props.items.some((i) => i.title === "Import file BOOKING BY WA")).toBe(false);
      expect(props.items.some((i) => /Saldo iklan/i.test(i.title))).toBe(true);
    }
  });

  it("menyembunyikan ajakan Import BOOKING BY WA untuk akun read-only gm (saldo tetap tampil) dan direksi (dashboardOnly tanpa saldo iklan)", async () => {
    state.username = "gm";
    state.waImportCalls = 0;
    const gmEl = await NeedsBell({ reminders: null });
    const gmProps = (gmEl as { props: { items: { title: string }[] } }).props;
    expect(state.waImportCalls).toBe(0);
    expect(gmProps.items.some((i) => i.title === "Import file BOOKING BY WA")).toBe(false);
    expect(gmProps.items.some((i) => /Saldo iklan/i.test(i.title))).toBe(true);

    state.username = "direksi";
    state.waImportCalls = 0;
    const direksiEl = await NeedsBell({ reminders: null });
    const direksiProps = (direksiEl as { props: { items: { title: string }[] } }).props;
    expect(state.waImportCalls).toBe(0);
    expect(direksiProps.items.some((i) => /BOOKING BY WA|Saldo iklan/i.test(i.title))).toBe(false);
  });
});
