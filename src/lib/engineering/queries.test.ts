import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  row: null as { can_create_wo: boolean; can_engineer: boolean; can_view: boolean } | null,
  error: null as { code?: string; message: string } | null,
  eqCalls: [] as [string, unknown][],
  hkItems: [] as Array<{
    period_month: string;
    item_code: string;
    item_name: string;
    unit: string | null;
    stock_akhir: number | null;
    average_price: unknown;
  }>,
  monthModes: {} as Record<string, "web" | "sheet">,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/sheets/queries", () => ({
  getHkItems: vi.fn(async () => state.hkItems),
  getStoreWebMeta: vi.fn(async () => ({ monthModes: state.monthModes })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          state.eqCalls.push([col, val]);
          return chain;
        },
        maybeSingle: async () => ({ data: state.row, error: state.error }),
      };
      return chain;
    },
  }),
}));

import { getEngAccess, getEngStockSnapshot } from "./queries";

const PROP = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

describe("getEngAccess lintas seluruh akun dan peran", () => {
  beforeEach(() => {
    state.row = null;
    state.error = null;
    state.eqCalls = [];
    state.hkItems = [];
    state.monthModes = {};
  });

  it("admin hanya memantau: langkah Engineering mengikuti centang di Pengaturan, bukan peran admin (pemilik, 7 Des 2026)", async () => {
    // demon: Buat WO tercentang untuk uji developer, tanpa hak Engineering -> tombol Terima WO tidak muncul.
    state.row = { can_create_wo: true, can_engineer: false, can_view: true };
    expect(await getEngAccess({ username: "demon", role: "admin", propertyId: PROP })).toEqual({
      schemaReady: true,
      isAdmin: true,
      canCreateWo: true,
      canEngineer: false,
      canView: true,
    });

    // Admin tanpa baris hak tetap bisa melihat semua WO/RAB, tetapi tidak bisa membuat atau menjalankan langkah.
    state.row = null;
    expect(await getEngAccess({ username: "farras", role: "admin", propertyId: PROP })).toEqual({
      schemaReady: true,
      isAdmin: true,
      canCreateWo: false,
      canEngineer: false,
      canView: true,
    });
  });

  it("mematuhi eng_user_access untuk akun staf: devita (Engineering tanpa Buat WO) dan staf tanpa baris (awi/trian/fadil)", async () => {
    state.row = { can_create_wo: false, can_engineer: true, can_view: true };
    expect(await getEngAccess({ username: "devita", role: "staff", propertyId: PROP })).toEqual({
      schemaReady: true,
      isAdmin: false,
      canCreateWo: false,
      canEngineer: true,
      canView: true,
    });

    state.row = null;
    for (const username of ["awi", "trian", "fadil"]) {
      expect(await getEngAccess({ username, role: "staff", propertyId: PROP }), username).toEqual({
        schemaReady: true,
        isAdmin: false,
        canCreateWo: false,
        canEngineer: false,
        canView: false,
      });
    }
  });

  it("mengunci gm dan owner sebagai baca-saja (canView=true, canCreateWo=false, canEngineer=false) meski role admin atau tabel terubah", async () => {
    state.row = { can_create_wo: true, can_engineer: true, can_view: true };
    for (const username of ["gm", "owner"]) {
      expect(await getEngAccess({ username, role: "admin", propertyId: PROP }), username).toEqual({
        schemaReady: true,
        isAdmin: false,
        canCreateWo: false,
        canEngineer: false,
        canView: true,
      });
    }
  });

  it("mengembalikan schemaReady=false saat migrasi 0098 belum terpasang dan melempar galat nyata bila query DB gagal", async () => {
    state.error = { code: "42P01", message: 'relation "public.eng_user_access" does not exist' };
    expect(await getEngAccess({ username: "farras", role: "admin", propertyId: PROP })).toEqual({
      schemaReady: false,
      isAdmin: true,
      canCreateWo: false,
      canEngineer: false,
      canView: false,
    });

    state.error = { code: "08006", message: "connection failure" };
    await expect(getEngAccess({ username: "farras", role: "admin", propertyId: PROP })).rejects.toThrow("connection failure");
  });

  it("menormalisasi huruf besar/spasi username saat membaca eng_user_access", async () => {
    state.row = { can_create_wo: false, can_engineer: true, can_view: true };
    const access = await getEngAccess({ username: " Devita ", role: "staff", propertyId: PROP });
    expect(access.canEngineer).toBe(true);
    expect(state.eqCalls).toContainEqual(["username", "devita"]);
  });

  it("getEngStockSnapshot mengabaikan average_price string kosong/negatif agar tidak berubah menjadi Rp 0 palsu", async () => {
    state.monthModes = { "2026-12-01": "web" };
    state.hkItems = [
      { period_month: "2026-12-01", item_code: "ENG-1", item_name: "Lampu", unit: "Pcs", stock_akhir: 5, average_price: 25000 },
      { period_month: "2026-12-01", item_code: "ENG-EMPTY", item_name: "Kabel", unit: "Mtr", stock_akhir: 10, average_price: "" },
      { period_month: "2026-12-01", item_code: "ENG-NEG", item_name: "Pipa", unit: "Btg", stock_akhir: 3, average_price: -100 },
    ];
    const snap = await getEngStockSnapshot(PROP, "2026-12-07");
    expect(snap.priceByCode).toEqual({ "ENG-1": 25000 });
    expect(snap.items.find((i) => i.item_code === "ENG-EMPTY")?.average_price).toBeNull();
    expect(snap.items.find((i) => i.item_code === "ENG-NEG")?.average_price).toBeNull();
  });
});
