import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({
  signInCalls: [] as Array<{ email: string; password: string }>,
  error: null as { status?: number; code?: string } | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      signInWithPassword: async (creds: { email: string; password: string }) => {
        authMock.signInCalls.push(creds);
        return { error: authMock.error };
      },
      signOut: async () => ({ error: null }),
    },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(),
}));

import { signIn } from "./auth";

function formWith(username: string, password: string): FormData {
  const fd = new FormData();
  fd.set("username", username);
  fd.set("password", password);
  return fd;
}

describe("signIn Server Action mengarahkan setiap akun ke defaultHomePath yang benar", () => {
  beforeEach(() => {
    authMock.signInCalls = [];
    authMock.error = null;
  });

  it("mengarahkan login akun GM (berbagai variasi huruf/spasi) langsung ke /pantauan-harian selama Dashboard disembunyikan", async () => {
    for (const input of ["gm", "GM", "  Gm "]) {
      const res = await signIn(undefined, formWith(input, "rahasia-uji"));
      expect(res, input).toEqual({ ok: true, redirectTo: "/pantauan-harian" });
    }
    expect(authMock.signInCalls.map((c) => c.email)).toEqual([
      "gm@sanghyang-analytics.local",
      "gm@sanghyang-analytics.local",
      "gm@sanghyang-analytics.local",
    ]);
  });

  it("tetap mengarahkan owner/direksi, developer, all_in, dan marketing ke / serta akun departemen ke /data-sheets", async () => {
    for (const username of ["owner", "direksi", "farras", "demon", "awi", "trian", "fadil"]) {
      const res = await signIn(undefined, formWith(username, "rahasia-uji"));
      expect(res, username).toEqual({ ok: true, redirectTo: "/" });
    }
    for (const username of ["devita", "farhan", "gita"]) {
      const res = await signIn(undefined, formWith(username, "rahasia-uji"));
      expect(res, username).toEqual({ ok: true, redirectTo: "/data-sheets" });
    }
  });
});
