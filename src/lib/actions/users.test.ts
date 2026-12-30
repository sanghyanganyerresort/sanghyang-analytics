import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  signInWithPassword: vi.fn(),
  createSupabaseClient: vi.fn(),
  adminListUsers: vi.fn(),
  adminCreateUser: vi.fn(),
  adminGetUserById: vi.fn(),
  adminUpdateUserById: vi.fn(),
  upsertUserPasswordEscrow: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
  revalidateTag: mocks.revalidateTag,
  unstable_cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: mocks.currentUser,
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => {
    mocks.createSupabaseClient(...args);
    return {
      auth: {
        signInWithPassword: mocks.signInWithPassword,
      },
    };
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        listUsers: mocks.adminListUsers,
        createUser: mocks.adminCreateUser,
        getUserById: mocks.adminGetUserById,
        updateUserById: mocks.adminUpdateUserById,
      },
    },
  }),
}));
vi.mock("@/lib/auth/password-escrow", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/password-escrow")>("@/lib/auth/password-escrow");
  return {
    ...actual,
    upsertUserPasswordEscrow: mocks.upsertUserPasswordEscrow,
  };
});

import { changeOwnPassword, createUser, resetPassword, setUserActive } from "./users";

function makeForm(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

describe("users server actions: changeOwnPassword, anti-duplikat createUser, & escrow sync", () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevPubKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const prevEscrow = process.env.PASSWORD_ESCROW_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
    process.env.PASSWORD_ESCROW_KEY = Buffer.alloc(32, 0x2a).toString("hex");

    mocks.currentUser.mockResolvedValue({
      id: "11111111-1111-4111-8111-111111111111",
      role: "admin",
      propertyId: "prop-1",
      propertyName: "Sanghyang",
      username: "farras",
    });
    mocks.signInWithPassword.mockResolvedValue({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null });
    mocks.adminListUsers.mockResolvedValue({ data: { users: [] }, error: null });
    mocks.adminCreateUser.mockResolvedValue({
      data: { user: { id: "99999999-9999-4999-8999-999999999999", email: "budi@sanghyang-analytics.local" } },
      error: null,
    });
    mocks.adminGetUserById.mockResolvedValue({
      data: { user: { id: "22222222-2222-4222-8222-222222222222", email: "awi@sanghyang-analytics.local" } },
      error: null,
    });
    mocks.adminUpdateUserById.mockResolvedValue({ data: { user: {} }, error: null });
    mocks.upsertUserPasswordEscrow.mockResolvedValue({ stored: true, version: 1 });
  });

  afterEach(() => {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevPubKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevPubKey;
    if (prevEscrow === undefined) delete process.env.PASSWORD_ESCROW_KEY;
    else process.env.PASSWORD_ESCROW_KEY = prevEscrow;
  });

  it("changeOwnPassword mengizinkan semua akun terlogin (gm, direksi, devita, awi, demon, farras), mengabaikan userId dari formData (anti-IDOR), dan menyimpan escrow", async () => {
    for (const account of [
      { id: "u-gm", username: "gm", role: "staff", expectedEmail: "gm@sanghyang-analytics.local" },
      { id: "u-direksi", username: "direksi", role: "staff", expectedEmail: "direksi@sanghyang-analytics.local" },
      { id: "u-devita", username: "devita", role: "staff", expectedEmail: "devita@sanghyang-analytics.local" },
      { id: "u-awi", username: "awi", role: "staff", expectedEmail: "awi@sanghyang-analytics.local" },
      { id: "u-demon", username: "demon", role: "admin", expectedEmail: "demon@gmail.com" },
      { id: "u-farras", username: "farras", role: "admin", expectedEmail: "farras@sanghyang-analytics.local" },
    ]) {
      vi.clearAllMocks();
      mocks.currentUser.mockResolvedValue({
        id: account.id,
        role: account.role,
        propertyId: "prop-1",
        propertyName: "Sanghyang",
        username: account.username,
      });
      mocks.signInWithPassword.mockResolvedValue({ data: { user: { id: account.id } }, error: null });
      mocks.adminUpdateUserById.mockResolvedValue({ data: { user: {} }, error: null });
      mocks.upsertUserPasswordEscrow.mockResolvedValue({ stored: true, version: 1 });

      // Mencoba serangan IDOR dengan menyisipkan userId/username korban di formData
      const res = await changeOwnPassword(
        undefined,
        makeForm({
          userId: "victim-admin-id",
          username: "farras",
          currentPassword: "OldPassword1",
          newPassword: "NewPassword2!",
          confirmPassword: "NewPassword2!",
        }),
      );

      expect(res, account.username).toEqual({ ok: "Password Anda berhasil diubah." });
      expect(mocks.createSupabaseClient, account.username).toHaveBeenCalledWith(
        "https://example.supabase.co",
        "sb_publishable_test",
        { auth: { autoRefreshToken: false, persistSession: false } },
      );
      expect(mocks.signInWithPassword, account.username).toHaveBeenCalledWith({
        email: account.expectedEmail,
        password: "OldPassword1",
      });
      expect(mocks.adminUpdateUserById, account.username).toHaveBeenCalledWith(account.id, {
        password: "NewPassword2!",
      });
      expect(mocks.upsertUserPasswordEscrow, account.username).toHaveBeenCalledWith(
        expect.anything(),
        {
          userId: account.id,
          username: account.username,
          plaintext: "NewPassword2!",
          updatedBy: account.username,
        },
      );
    }
  });

  it("changeOwnPassword menolak sesi kosong, sandi terlalu pendek, konfirmasi tidak cocok, sandi sama, dan password saat ini salah", async () => {
    mocks.currentUser.mockResolvedValueOnce(null);
    expect(
      await changeOwnPassword(
        undefined,
        makeForm({ currentPassword: "OldPassword1", newPassword: "NewPassword2", confirmPassword: "NewPassword2" }),
      ),
    ).toEqual({ error: "Sesi login tidak valid. Silakan login ulang." });

    expect(
      await changeOwnPassword(
        undefined,
        makeForm({ currentPassword: "OldPassword1", newPassword: "123", confirmPassword: "123" }),
      ),
    ).toEqual({ error: "Password baru minimal 6 karakter." });

    expect(
      await changeOwnPassword(
        undefined,
        makeForm({ currentPassword: "OldPassword1", newPassword: "NewPassword2", confirmPassword: "Different2" }),
      ),
    ).toEqual({ error: "Konfirmasi password baru tidak cocok." });

    expect(
      await changeOwnPassword(
        undefined,
        makeForm({ currentPassword: "SamePassword1", newPassword: "SamePassword1", confirmPassword: "SamePassword1" }),
      ),
    ).toEqual({ error: "Password baru tidak boleh sama dengan password saat ini." });

    mocks.signInWithPassword.mockResolvedValueOnce({ data: { user: null }, error: { message: "Invalid login credentials" } });
    expect(
      await changeOwnPassword(
        undefined,
        makeForm({ currentPassword: "WrongPassword", newPassword: "NewPassword2", confirmPassword: "NewPassword2" }),
      ),
    ).toEqual({ error: "Password saat ini tidak sesuai." });
    expect(mocks.adminUpdateUserById).not.toHaveBeenCalled();
    expect(mocks.upsertUserPasswordEscrow).not.toHaveBeenCalled();
  });

  it("createUser menolak username terpetakan (demon), username pensiun (owner, kukuh), dan akun dengan email kanonik yang sudah ada (termasuk direksi), serta menyimpan escrow untuk user baru", async () => {
    for (const reserved of ["demon", "DEMON", "owner", "OWNER", "kukuh", "Kukuh"]) {
      const res = await createUser(undefined, makeForm({ username: reserved, password: "Password123" }));
      expect(res?.error, reserved).toMatch(/sudah dipakai|alias/i);
      expect(mocks.adminCreateUser).not.toHaveBeenCalled();
    }

    mocks.adminListUsers.mockResolvedValueOnce({
      data: { users: [{ id: "u-direksi", email: "direksi@sanghyang-analytics.local" }] },
      error: null,
    });
    const dupDireksiRes = await createUser(undefined, makeForm({ username: "Direksi", password: "Password123" }));
    expect(dupDireksiRes).toEqual({ error: 'Username "direksi" sudah dipakai.' });
    expect(mocks.adminCreateUser).not.toHaveBeenCalled();

    mocks.adminListUsers.mockResolvedValueOnce({
      data: { users: [{ id: "u-existing", email: "budi@sanghyang-analytics.local" }] },
      error: null,
    });
    const dupRes = await createUser(undefined, makeForm({ username: "budi", password: "Password123" }));
    expect(dupRes).toEqual({ error: 'Username "budi" sudah dipakai.' });
    expect(mocks.adminCreateUser).not.toHaveBeenCalled();

    const okRes = await createUser(undefined, makeForm({ username: "budi", password: "Password123" }));
    expect(okRes?.ok).toMatch(/dibuat/i);
    expect(mocks.upsertUserPasswordEscrow).toHaveBeenCalledWith(expect.anything(), {
      userId: "99999999-9999-4999-8999-999999999999",
      username: "budi",
      plaintext: "Password123",
      updatedBy: "farras",
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith("users:profiles:prop-1", { expire: 0 });
  });

  it("resetPassword admin juga menyimpan sandi terbaru ke password escrow", async () => {
    const res = await resetPassword(
      undefined,
      makeForm({ userId: "22222222-2222-4222-8222-222222222222", password: "ResetPass123!" }),
    );
    expect(res).toEqual({ ok: "Password berhasil diubah." });
    expect(mocks.adminUpdateUserById).toHaveBeenCalledWith("22222222-2222-4222-8222-222222222222", {
      password: "ResetPass123!",
    });
    expect(mocks.upsertUserPasswordEscrow).toHaveBeenCalledWith(expect.anything(), {
      userId: "22222222-2222-4222-8222-222222222222",
      username: "awi",
      plaintext: "ResetPass123!",
      updatedBy: "farras",
    });
  });

  it("gagal cepat sebelum mutasi Auth pada createUser, resetPassword, dan changeOwnPassword bila PASSWORD_ESCROW_KEY rusak (anti split-brain)", async () => {
    process.env.PASSWORD_ESCROW_KEY = "bukan-kunci-valid";

    const rCreate = await createUser(undefined, makeForm({ username: "budi", password: "Password123" }));
    expect(rCreate?.error).toMatch(/PASSWORD_ESCROW_KEY/i);
    expect(mocks.adminCreateUser).not.toHaveBeenCalled();

    const rReset = await resetPassword(
      undefined,
      makeForm({ userId: "22222222-2222-4222-8222-222222222222", password: "Password123" }),
    );
    expect(rReset?.error).toMatch(/PASSWORD_ESCROW_KEY/i);
    expect(mocks.adminUpdateUserById).not.toHaveBeenCalled();

    const rOwn = await changeOwnPassword(
      undefined,
      makeForm({ currentPassword: "OldPassword1", newPassword: "NewPassword2!", confirmPassword: "NewPassword2!" }),
    );
    expect(rOwn?.error).toMatch(/PASSWORD_ESCROW_KEY/i);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
    expect(mocks.adminUpdateUserById).not.toHaveBeenCalled();
    expect(mocks.upsertUserPasswordEscrow).not.toHaveBeenCalled();
  });

  it("resetPassword, setUserActive, dan changeOwnPassword menolak akun non-aplikasi atau akun bayangan non-kanonik tanpa menyentuh Auth maupun escrow", async () => {
    for (const nonAppEmail of ["lie011009@gmail.com", "demon@sanghyang-analytics.local"]) {
      vi.clearAllMocks();
      mocks.currentUser.mockResolvedValue({
        id: "11111111-1111-4111-8111-111111111111",
        role: "admin",
        propertyId: "prop-1",
        propertyName: "Sanghyang",
        username: "farras",
      });
      mocks.adminGetUserById.mockResolvedValueOnce({
        data: { user: { id: "33333333-3333-4333-8333-333333333333", email: nonAppEmail } },
        error: null,
      });

      const rReset = await resetPassword(
        undefined,
        makeForm({ userId: "33333333-3333-4333-8333-333333333333", password: "ResetPass123!" }),
      );
      expect(rReset?.error, `resetPassword ${nonAppEmail}`).toMatch(/bukan akun Sanghyang Analytics/i);
      expect(mocks.adminUpdateUserById, `resetPassword ${nonAppEmail}`).not.toHaveBeenCalled();
      expect(mocks.upsertUserPasswordEscrow, `resetPassword ${nonAppEmail}`).not.toHaveBeenCalled();

      mocks.adminGetUserById.mockResolvedValueOnce({
        data: { user: { id: "33333333-3333-4333-8333-333333333333", email: nonAppEmail } },
        error: null,
      });
      const rActive = await setUserActive(
        undefined,
        makeForm({ userId: "33333333-3333-4333-8333-333333333333", activate: "0" }),
      );
      expect(rActive?.error, `setUserActive ${nonAppEmail}`).toMatch(/bukan akun Sanghyang Analytics/i);
      expect(mocks.adminUpdateUserById, `setUserActive ${nonAppEmail}`).not.toHaveBeenCalled();
    }

    vi.clearAllMocks();
    mocks.currentUser.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang",
      username: "lie011009@gmail.com",
    });
    const rOwnNonApp = await changeOwnPassword(
      undefined,
      makeForm({ currentPassword: "OldPassword1", newPassword: "NewPassword2!", confirmPassword: "NewPassword2!" }),
    );
    expect(rOwnNonApp?.error).toMatch(/bukan akun Sanghyang Analytics/i);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
    expect(mocks.adminUpdateUserById).not.toHaveBeenCalled();
  });
});
