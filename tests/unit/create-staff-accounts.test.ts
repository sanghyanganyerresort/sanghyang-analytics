import assert from "node:assert/strict";
import test from "node:test";
import {
  STAFF_USERNAMES,
  emailForUsername,
  isReservedUsername as scriptIsReserved,
  parseArgs,
  planAccounts,
  validateStartingPassword,
} from "../../scripts/ops/create-staff-accounts.mjs";
import { STAFF_ACCESS } from "../../src/lib/auth/capabilities";
import { isReservedUsername, usernameToEmail } from "../../src/lib/auth/username";

test("scripts/ops/create-staff-accounts.mjs membuat akun untuk setiap username di STAFF_ACCESS (direksi kanonik, tanpa kukuh maupun owner)", () => {
  assert.equal(STAFF_USERNAMES.includes("kukuh"), false, "kukuh tidak boleh ada lagi di STAFF_USERNAMES");
  assert.equal(STAFF_USERNAMES.includes("owner"), false, "owner tidak boleh ada lagi di STAFF_USERNAMES");
  assert.equal(STAFF_USERNAMES.includes("direksi"), true, "direksi wajib ada di STAFF_USERNAMES");
  assert.deepEqual(
    [...STAFF_USERNAMES].sort(),
    [...STAFF_ACCESS.keys()].sort(),
  );
});

test("scripts/ops/create-staff-accounts.mjs memakai email yang sama dengan login aplikasi dan Pengaturan", () => {
  for (const username of STAFF_USERNAMES) {
    assert.equal(emailForUsername(username), usernameToEmail(username), username);
  }
  assert.equal(emailForUsername("meli"), "meli@sanghyang-analytics.local");
});

test("scripts/ops/create-staff-accounts.mjs melewati akun yang sudah ada tanpa peduli huruf besar-kecil email", () => {
  const plan = planAccounts(["gita", "demon", "fo"], ["GITA@sanghyang-analytics.local", "demon@gmail.com"]);
  assert.deepEqual(plan.toCreate, [{ username: "fo", email: "fo@sanghyang-analytics.local" }]);
  assert.deepEqual(
    plan.skipped.map((s) => s.username),
    ["gita", "demon"],
  );
  assert.deepEqual(plan.reserved, []);
});

test("scripts/ops/create-staff-accounts.mjs memakai penjaga duplikat yang sama dengan createUser: username khusus & pensiun tidak pernah dibuat", () => {
  for (const username of ["demon", "direksi", "owner", "kukuh", "gita", "farras"]) {
    assert.equal(scriptIsReserved(username), isReservedUsername(username), username);
  }
  assert.equal(scriptIsReserved("owner"), true);
  assert.equal(scriptIsReserved("kukuh"), true);
  assert.equal(scriptIsReserved("direksi"), false);
  assert.equal(emailForUsername("direksi"), "direksi@sanghyang-analytics.local");
  assert.equal(emailForUsername("direksi"), usernameToEmail("direksi"));
  // Akun bayangan demon@sanghyang-analytics.local tidak menghidupkan pembuatan akun demon kedua.
  const plan = planAccounts(["demon", "fo"], ["demon@sanghyang-analytics.local"]);
  assert.deepEqual(
    plan.toCreate.map((a) => a.username),
    ["fo"],
  );
  assert.deepEqual(
    plan.reserved.map((a) => a.username),
    ["demon"],
  );
});

test("scripts/ops/create-staff-accounts.mjs hanya menerima --dry-run dan --yes; kata sandi tidak pernah lewat argumen", () => {
  assert.deepEqual(parseArgs([]), { dryRun: false, yes: false });
  assert.deepEqual(parseArgs(["--dry-run"]), { dryRun: true, yes: false });
  assert.deepEqual(parseArgs(["--yes"]), { dryRun: false, yes: true });
  assert.throws(() => parseArgs(["--password=rahasia1"]), /tidak boleh lewat argumen/);
  assert.throws(() => parseArgs(["rahasia1"]), /Argumen tidak dikenal/);
});

test("scripts/ops/create-staff-accounts.mjs menolak kata sandi awal yang kosong, pendek, atau terlalu panjang", () => {
  assert.match(validateStartingPassword("") ?? "", /kosong/);
  assert.match(validateStartingPassword("abc12") ?? "", /minimal 6/);
  assert.match(validateStartingPassword("x".repeat(73)) ?? "", /72/);
  assert.equal(validateStartingPassword("rahasia1"), null);
});
