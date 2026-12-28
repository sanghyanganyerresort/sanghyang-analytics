import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaims: vi.fn(),
  from: vi.fn(),
  maybeSingle: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("react", () => ({
  cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getClaims: mocks.getClaims,
    },
    from: (...args: unknown[]) => {
      mocks.from(...args);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: mocks.maybeSingle,
          }),
        }),
      };
    },
  }),
}));

import { currentUser } from "./role";

describe("currentUser fail-closed untuk akun pensiun", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.maybeSingle.mockResolvedValue({
      data: { role: "staff", property_id: "prop-1", properties: { name: "Sanghyang" } },
    });
  });

  it("mengembalikan null tanpa menyentuh tabel profiles untuk JWT lama owner dan kukuh", async () => {
    for (const email of [
      "owner@sanghyang-analytics.local",
      "OWNER@SANGHYANG-ANALYTICS.LOCAL",
      "  owner@sanghyang-analytics.local  ",
      "kukuh@sanghyang-analytics.local",
      "KUKUH@SANGHYANG-ANALYTICS.LOCAL",
    ]) {
      vi.clearAllMocks();
      mocks.getClaims.mockResolvedValue({
        data: { claims: { sub: "user-retired-1", email } },
        error: null,
      });

      await expect(currentUser(), email).resolves.toBeNull();
      expect(mocks.from, email).not.toHaveBeenCalled();
    }
  });

  it("tetap mengembalikan sesi normal untuk akun aktif direksi", async () => {
    mocks.getClaims.mockResolvedValue({
      data: { claims: { sub: "user-direksi-1", email: "direksi@sanghyang-analytics.local" } },
      error: null,
    });

    await expect(currentUser()).resolves.toEqual({
      id: "user-direksi-1",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang",
      username: "direksi",
    });
    expect(mocks.from).toHaveBeenCalledWith("profiles");
  });
});
