import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("react", () => ({
  cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const cacheState = vi.hoisted(() => ({
  lastKeyParts: [] as string[],
  rpcResult: { data: [] as unknown, error: null as { code?: string; message: string } | null },
  rpcCalls: [] as Array<{ fn: string; params: Record<string, unknown> }>,
  hasRpc: true,
}));

vi.mock("@/lib/cache/cached", () => ({
  withPropertySupabaseCache: async <T,>(opts: {
    keyParts: readonly string[];
    query: (supabase: unknown) => Promise<T>;
  }) => {
    cacheState.lastKeyParts = [...opts.keyParts];
    const client = cacheState.hasRpc
      ? {
          rpc: async (fn: string, params: Record<string, unknown>) => {
            cacheState.rpcCalls.push({ fn, params });
            return cacheState.rpcResult;
          },
        }
      : {};
    return opts.query(client);
  },
}));

import { getPropertyUserDepartments } from "./user-departments";

describe("getPropertyUserDepartments (pembacaan departemen user dari DB via RPC 0143)", () => {
  const PROP = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    cacheState.lastKeyParts = [];
    cacheState.rpcResult = { data: [], error: null };
    cacheState.rpcCalls = [];
    cacheState.hasRpc = true;
  });

  it("membaca peta (username -> department) yang bersih, menormalkan huruf kecil, dan menyaring akun pensiun/email", async () => {
    cacheState.rpcResult = {
      data: [
        { username: "Amy", department: " Cost Control " },
        { username: "supomo", department: "D'Bar" },
        { username: "staf_baru", department: "Purchasing" },
        { username: "owner", department: "Direksi" },
        { username: "kukuh", department: "Auditor" },
        { username: "luar@gmail.com", department: "External" },
        { username: "11111111-1111-4111-8111-111111111111", department: "UUID Leak" },
        { username: "constructor", department: "Proto Poison" },
        { username: "__proto__", department: "Proto Poison" },
        { username: "prototype", department: "Proto Poison" },
        { username: "kosong", department: "   " },
      ],
      error: null,
    };

    const map = await getPropertyUserDepartments(PROP);
    expect(cacheState.rpcCalls).toEqual([
      { fn: "list_property_user_departments", params: { p_property_id: PROP } },
    ]);
    expect(cacheState.lastKeyParts).toEqual(["user-departments-v1"]);
    expect(map).toEqual({
      amy: "Cost Control",
      supomo: "D'Bar",
      staf_baru: "Purchasing",
    });
  });

  it("mengembalikan {} tanpa menyentuh cache/DB bila propertyId kosong atau client mock tanpa rpc", async () => {
    expect(await getPropertyUserDepartments("   ")).toEqual({});
    expect(cacheState.rpcCalls).toEqual([]);

    cacheState.hasRpc = false;
    expect(await getPropertyUserDepartments(PROP)).toEqual({});
  });

  it("kembali {} secara aman bila RPC 0143 belum terpasang (42883/PGRST202) atau akses non-service_role (42501), tetapi melempar error transient DB/PGRST002", async () => {
    for (const optionalErr of [
      { code: "42883", message: "function public.list_property_user_departments(uuid) does not exist" },
      { code: "PGRST202", message: "Could not find the function public.list_property_user_departments in the schema cache" },
      { code: "42501", message: "permission denied for function list_property_user_departments" },
    ]) {
      cacheState.rpcResult = { data: null, error: optionalErr };
      expect(await getPropertyUserDepartments(PROP), optionalErr.code).toEqual({});
    }

    for (const transientErr of [
      { code: "57014", message: "canceling statement due to statement timeout" },
      { code: "08006", message: "connection failure" },
      { code: "PGRST002", message: "Could not query the database for the schema cache. Retrying." },
    ]) {
      cacheState.rpcResult = { data: null, error: transientErr };
      await expect(getPropertyUserDepartments(PROP), transientErr.code).rejects.toThrow(
        /Daftar departemen user gagal dibaca/,
      );
    }
  });
});
