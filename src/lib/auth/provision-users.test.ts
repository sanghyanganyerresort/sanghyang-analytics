import { describe, expect, it } from "vitest";
import {
  assertSupabaseProvisionAllowed,
  normalizeProvisionSpec,
  parseProvisionSpecsJson,
} from "./provision-users";

describe("provision-users: validasi akun & pengaman produksi Supabase Auth", () => {
  it("memvalidasi dan menormalisasi daftar akun dari JSON stdin menjadi email @sanghyang-analytics.local", () => {
    const specs = parseProvisionSpecsJson(
      JSON.stringify([
        { username: " Fadil ", password: "sample-pass-1" },
        { username: "FARRAS", password: "sample-pass-2", role: "staff" },
      ]),
    );

    expect(specs).toEqual([
      {
        username: "fadil",
        email: "fadil@sanghyang-analytics.local",
        password: "sample-pass-1",
        role: "staff",
      },
      {
        username: "farras",
        email: "farras@sanghyang-analytics.local",
        password: "sample-pass-2",
        role: "staff",
      },
    ]);
  });

  it("menolak username tidak valid, duplikat, role tidak dikenal, dan password < 6 karakter", () => {
    expect(() => normalizeProvisionSpec({ username: "bad user!", password: "sample-pass" })).toThrow(/Username/);
    expect(() => normalizeProvisionSpec({ username: "fadil", password: "123" })).toThrow(/minimal 6/);
    expect(() => normalizeProvisionSpec({ username: "fadil", password: "sample-pass", role: "superadmin" })).toThrow(/Role/);
    expect(() =>
      parseProvisionSpecsJson(
        JSON.stringify([
          { username: "fadil", password: "sample-pass-1" },
          { username: "FADIL", password: "sample-pass-2" },
        ]),
      ),
    ).toThrow(/Duplikat/);
  });

  it("menolak penulisan ke Supabase Auth jarak jauh tanpa ALLOW_PRODUCTION_WRITE=1 dan --confirm-supabase-auth", () => {
    expect(() =>
      assertSupabaseProvisionAllowed({
        supabaseUrl: "https://omuqbpxierdlfjascngz.supabase.co",
        env: { ALLOW_PRODUCTION_WRITE: "0" },
        confirmed: false,
      }),
    ).toThrow(/ALLOW_PRODUCTION_WRITE=1/);

    expect(() =>
      assertSupabaseProvisionAllowed({
        supabaseUrl: "https://omuqbpxierdlfjascngz.supabase.co",
        env: { ALLOW_PRODUCTION_WRITE: "1" },
        confirmed: false,
      }),
    ).toThrow(/--confirm-supabase-auth/);

    expect(() =>
      assertSupabaseProvisionAllowed({
        supabaseUrl: "https://omuqbpxierdlfjascngz.supabase.co",
        env: { ALLOW_PRODUCTION_WRITE: "1" },
        confirmed: true,
      }),
    ).not.toThrow();
  });
});
