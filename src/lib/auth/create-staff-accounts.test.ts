import { describe, expect, it } from "vitest";
import {
  STAFF_USERNAMES,
  emailForUsername,
  parseArgs,
  planAccounts,
  validateStartingPassword,
} from "../../../scripts/ops/create-staff-accounts.mjs";
import { STAFF_ACCESS } from "./capabilities";
import { usernameToEmail } from "./username";

describe("scripts/ops/create-staff-accounts.mjs", () => {
  it("membuat akun untuk setiap username di STAFF_ACCESS kecuali alias login direksi", () => {
    expect([...STAFF_USERNAMES].sort()).toEqual([...STAFF_ACCESS.keys()].filter((u) => u !== "direksi").sort());
  });

  it("memakai email yang sama dengan login aplikasi dan Pengaturan", () => {
    for (const username of STAFF_USERNAMES) {
      expect(emailForUsername(username), username).toBe(usernameToEmail(username));
    }
    expect(emailForUsername("meli")).toBe("meli@sanghyang-analytics.local");
  });

  it("melewati akun yang sudah ada tanpa peduli huruf besar-kecil email", () => {
    const plan = planAccounts(["gita", "demon", "fo"], ["GITA@sanghyang-analytics.local", "demon@gmail.com"]);
    expect(plan.toCreate).toEqual([{ username: "fo", email: "fo@sanghyang-analytics.local" }]);
    expect(plan.skipped.map((s) => s.username)).toEqual(["gita", "demon"]);
  });

  it("hanya menerima --dry-run dan --yes; kata sandi tidak pernah lewat argumen", () => {
    expect(parseArgs([])).toEqual({ dryRun: false, yes: false });
    expect(parseArgs(["--dry-run"])).toEqual({ dryRun: true, yes: false });
    expect(parseArgs(["--yes"])).toEqual({ dryRun: false, yes: true });
    expect(() => parseArgs(["--password=rahasia1"])).toThrow(/tidak boleh lewat argumen/);
    expect(() => parseArgs(["rahasia1"])).toThrow(/Argumen tidak dikenal/);
  });

  it("menolak kata sandi awal yang kosong, pendek, atau terlalu panjang", () => {
    expect(validateStartingPassword("")).toMatch(/kosong/);
    expect(validateStartingPassword("abc12")).toMatch(/minimal 6/);
    expect(validateStartingPassword("x".repeat(73))).toMatch(/72/);
    expect(validateStartingPassword("rahasia1")).toBeNull();
  });
});
