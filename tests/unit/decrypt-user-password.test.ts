import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { encryptEscrowPassword } from "../../src/lib/auth/password-escrow";
import {
  decryptEscrowRecord,
  normalizeEscrowLookupUsername,
  parseEscrowKey,
} from "../../scripts/ops/decrypt-user-password.mjs";

const USER_ID = "11111111-1111-4111-8111-111111111111";

test("CLI decrypt-user-password.mjs mendekripsi payload encryptEscrowPassword dan menormalkan username, alias, serta email kanonik", () => {
  const hexKey = randomBytes(32).toString("hex");
  const base64Key = randomBytes(32).toString("base64");

  for (const key of [hexKey, base64Key]) {
    const enc = encryptEscrowPassword(USER_ID, "SandiLupa#2026", { PASSWORD_ESCROW_KEY: key });
    const keyBuf = parseEscrowKey(key);
    assert.equal(
      decryptEscrowRecord(
        {
          user_id: USER_ID,
          password_ciphertext: enc.ciphertext,
          iv: enc.iv,
          auth_tag: enc.authTag,
        },
        keyBuf,
      ),
      "SandiLupa#2026",
    );
  }

  assert.equal(normalizeEscrowLookupUsername("owner"), "owner");
  assert.equal(normalizeEscrowLookupUsername("Direksi"), "owner");
  assert.equal(normalizeEscrowLookupUsername("owner@sanghyang-analytics.local"), "owner");
  assert.equal(normalizeEscrowLookupUsername("direksi@sanghyang-analytics.local"), "owner");
  assert.equal(normalizeEscrowLookupUsername("demon@gmail.com"), "demon");
  assert.equal(normalizeEscrowLookupUsername("GM"), "gm");
  assert.equal(normalizeEscrowLookupUsername("devita@sanghyang-analytics.local"), "devita");
});
