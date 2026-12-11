import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as null | { id: string; role: string; propertyId: string | null; propertyName: string | null; username: string },
  updateUser: vi.fn(),
  adminCalls: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/role", () => ({ currentUser: async () => state.user }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { updateUser: state.updateUser } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    state.adminCalls += 1;
    throw new Error("klien admin tidak boleh dipakai untuk ganti kata sandi sendiri");
  },
}));

import { changeOwnPassword } from "./password";
import { PASSWORD_CHANGED_MESSAGE, PASSWORD_SESSION_ENDED_MESSAGE } from "@/lib/auth/password-change";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

const signedIn = (username: string) => ({ id: `u-${username}`, role: "staff", propertyId: "prop-1", propertyName: null, username });

describe("changeOwnPassword", () => {
  beforeEach(() => {
    state.user = signedIn("gita");
    state.updateUser.mockReset();
    state.updateUser.mockResolvedValue({ data: { user: { id: "u-gita" } }, error: null });
    state.adminCalls = 0;
  });

  it("menolak tanpa sesi login dan tidak memanggil Supabase", async () => {
    state.user = null;
    expect(await changeOwnPassword(undefined, form({ password: "rahasia1", confirmPassword: "rahasia1" }))).toEqual({
      error: PASSWORD_SESSION_ENDED_MESSAGE,
    });
    expect(state.updateUser).not.toHaveBeenCalled();
  });

  it("memeriksa isi formulir sebelum mengirim apa pun", async () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ password: "", confirmPassword: "" }, /Isi kata sandi baru/],
      [{ password: "abc12", confirmPassword: "abc12" }, /minimal 6 karakter/],
      [{ password: "x".repeat(73), confirmPassword: "x".repeat(73) }, /paling panjang 72 karakter/],
      [{ password: "rahasia1", confirmPassword: "rahasia2" }, /tidak sama/],
      [{ password: "rahasia1" }, /tidak sama/],
    ];
    for (const [fields, message] of cases) {
      const result = await changeOwnPassword(undefined, form(fields));
      expect(result?.error, JSON.stringify(fields)).toMatch(message);
      expect(result?.ok).toBeUndefined();
    }
    expect(state.updateUser).not.toHaveBeenCalled();
  });

  it("hanya mengganti kata sandi akun yang sedang masuk, mengabaikan isian akun lain", async () => {
    const result = await changeOwnPassword(
      undefined,
      form({ password: "rahasia1", confirmPassword: "rahasia1", userId: "u-farras", username: "farras", email: "farras@sanghyang-analytics.local" }),
    );
    expect(result).toEqual({ ok: PASSWORD_CHANGED_MESSAGE });
    expect(state.updateUser).toHaveBeenCalledTimes(1);
    expect(state.updateUser).toHaveBeenCalledWith({ password: "rahasia1" });
    expect(state.adminCalls).toBe(0);
  });

  it("terbuka untuk akun baca-saja GM dan Direksi serta akun Marketing dan Engineering", async () => {
    for (const username of ["gm", "owner", "direksi", "fadil", "farhan", "devita", "farras"]) {
      state.user = signedIn(username);
      expect(await changeOwnPassword(undefined, form({ password: "rahasia1", confirmPassword: "rahasia1" })), username).toEqual({
        ok: PASSWORD_CHANGED_MESSAGE,
      });
    }
  });

  it("menerjemahkan galat Supabase ke kalimat sehari-hari tanpa membocorkan kata sandi", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Array<[string, RegExp]> = [
      ["same_password", /berbeda dari kata sandi yang sekarang/],
      ["weak_password", /terlalu mudah ditebak/],
      ["reauthentication_needed", /login ulang/],
      ["session_not_found", /Sesi login sudah berakhir/],
      ["over_request_rate_limit", /Terlalu sering/],
      ["unexpected_failure", /belum bisa diganti/],
    ];
    for (const [code, message] of cases) {
      state.updateUser.mockResolvedValueOnce({ data: { user: null }, error: { code, status: 422, message: "raw" } });
      const result = await changeOwnPassword(undefined, form({ password: "rahasiaX9", confirmPassword: "rahasiaX9" }));
      expect(result?.error, code).toMatch(message);
    }
    for (const call of warn.mock.calls) expect(String(call[0])).not.toContain("rahasiaX9");
    warn.mockRestore();
  });
});
