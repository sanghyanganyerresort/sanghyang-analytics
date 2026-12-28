import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  assertValidPasswordEscrowConfig,
  decryptEscrowPassword,
  encryptEscrowPassword,
  isPasswordEscrowConfigured,
  upsertUserPasswordEscrow,
} from "./password-escrow";

const HEX_KEY = randomBytes(32).toString("hex");
const BASE64_KEY = randomBytes(32).toString("base64");
const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";

describe("password-escrow AES-256-GCM", () => {
  it("encrypts and decrypts round-trip with 64-char hex key and 32-byte base64 key, using fresh 12-byte IVs", () => {
    for (const key of [HEX_KEY, BASE64_KEY]) {
      const env = { PASSWORD_ESCROW_KEY: key };
      expect(isPasswordEscrowConfigured(env)).toBe(true);

      const enc1 = encryptEscrowPassword(USER_ID, "SandiRahasia#2026!", env);
      const enc2 = encryptEscrowPassword(USER_ID, "SandiRahasia#2026!", env);

      expect(Buffer.from(enc1.iv, "base64")).toHaveLength(12);
      expect(Buffer.from(enc1.authTag, "base64")).toHaveLength(16);
      expect(enc1.iv).not.toBe(enc2.iv);
      expect(enc1.ciphertext).not.toBe(enc2.ciphertext);
      expect(enc1.keyVersion).toBe(1);

      expect(decryptEscrowPassword(USER_ID, enc1, env)).toBe("SandiRahasia#2026!");
      expect(
        decryptEscrowPassword(
          USER_ID,
          { password_ciphertext: enc2.ciphertext, iv: enc2.iv, auth_tag: enc2.authTag },
          env,
        ),
      ).toBe("SandiRahasia#2026!");
    }
  });

  it("binds AAD to userId so ciphertext cannot be replayed across users, and fails on tampered ciphertext or authTag", () => {
    const env = { PASSWORD_ESCROW_KEY: HEX_KEY };
    const enc = encryptEscrowPassword(USER_ID, "Rahasia#123", env);

    // AAD mismatch (different userId)
    expect(() => decryptEscrowPassword(OTHER_USER_ID, enc, env)).toThrow();

    // Tampered ciphertext
    const rawCipher = Buffer.from(enc.ciphertext, "base64");
    rawCipher[0] ^= 0xff;
    expect(() =>
      decryptEscrowPassword(USER_ID, { ...enc, ciphertext: rawCipher.toString("base64") }, env),
    ).toThrow();

    // Tampered authTag
    const rawTag = Buffer.from(enc.authTag, "base64");
    rawTag[0] ^= 0xff;
    expect(() =>
      decryptEscrowPassword(USER_ID, { ...enc, authTag: rawTag.toString("base64") }, env),
    ).toThrow();

    // Wrong key
    const wrongKeyEnv = { PASSWORD_ESCROW_KEY: "ff".repeat(32) };
    expect(() => decryptEscrowPassword(USER_ID, enc, wrongKeyEnv)).toThrow();
  });

  it("fails fast on missing or malformed PASSWORD_ESCROW_KEY without leaking key material", () => {
    expect(isPasswordEscrowConfigured({})).toBe(false);
    expect(isPasswordEscrowConfigured({ PASSWORD_ESCROW_KEY: "   " })).toBe(false);

    const badKeys = [
      "",
      "   ",
      "short-key",
      "zzzz".repeat(16), // 64 chars but not valid hex nor 32-byte base64
      Buffer.alloc(16).toString("base64"), // 16 bytes, not 32
      `${BASE64_KEY}!!!`,
    ];

    for (const bad of badKeys) {
      let caught: Error | null = null;
      try {
        encryptEscrowPassword(USER_ID, "Secret123", { PASSWORD_ESCROW_KEY: bad });
      } catch (err) {
        caught = err as Error;
      }
      expect(caught, JSON.stringify(bad)).toBeInstanceOf(Error);
      if (bad.trim()) {
        expect(caught!.message).not.toContain(bad.trim());
      }
    }
  });

  it("upsertUserPasswordEscrow throws in production when PASSWORD_ESCROW_KEY is unset and skips cleanly in non-production", async () => {
    const fakeAdmin = { from: vi.fn() } as never;

    await expect(
      upsertUserPasswordEscrow(
        fakeAdmin,
        { userId: USER_ID, username: "direksi", plaintext: "NewPass123", updatedBy: "direksi" },
        { NODE_ENV: "production" },
      ),
    ).rejects.toThrow(/PASSWORD_ESCROW_KEY/);

    const devRes = await upsertUserPasswordEscrow(
      fakeAdmin,
      { userId: USER_ID, username: "direksi", plaintext: "NewPass123", updatedBy: "direksi" },
      { NODE_ENV: "development" },
    );
    expect(devRes).toEqual({ stored: false, version: null });
  });

  it("upsertUserPasswordEscrow inserts version=1 for new row and increments version with OCC check on update", async () => {
    const env = { PASSWORD_ESCROW_KEY: HEX_KEY, NODE_ENV: "production" };
    const storedRows = new Map<string, Record<string, unknown>>();

    const fakeAdmin = {
      from: (table: string) => {
        expect(table).toBe("user_password_escrow");
        return {
          select: () => ({
            eq: (_col: string, val: string) => ({
              maybeSingle: async () => ({
                data: storedRows.has(val) ? { version: storedRows.get(val)!.version } : null,
                error: null,
              }),
            }),
          }),
          insert: (row: Record<string, unknown>) => ({
            select: () => ({
              maybeSingle: async () => {
                storedRows.set(String(row.user_id), row);
                return { data: { version: row.version }, error: null };
              },
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: (_col1: string, uid: string) => ({
              eq: (_col2: string, expectedVer: number) => ({
                select: () => ({
                  maybeSingle: async () => {
                    const cur = storedRows.get(uid);
                    if (!cur || cur.version !== expectedVer) {
                      return { data: null, error: null };
                    }
                    const next = { ...cur, ...patch };
                    storedRows.set(uid, next);
                    return { data: { version: next.version }, error: null };
                  },
                }),
              }),
            }),
          }),
        };
      },
    } as never;

    const first = await upsertUserPasswordEscrow(
      fakeAdmin,
      { userId: USER_ID, username: "Direksi", plaintext: "SandiPertama1!", updatedBy: "Farras" },
      env,
    );
    expect(first).toEqual({ stored: true, version: 1 });
    const row1 = storedRows.get(USER_ID)!;
    expect(row1.username).toBe("direksi");
    expect(row1.updated_by).toBe("farras");
    expect(
      decryptEscrowPassword(
        USER_ID,
        {
          password_ciphertext: String(row1.password_ciphertext),
          iv: String(row1.iv),
          auth_tag: String(row1.auth_tag),
        },
        env,
      ),
    ).toBe("SandiPertama1!");

    const second = await upsertUserPasswordEscrow(
      fakeAdmin,
      { userId: USER_ID, username: "direksi", plaintext: "SandiKedua2@", updatedBy: "direksi" },
      env,
    );
    expect(second).toEqual({ stored: true, version: 2 });
    const row2 = storedRows.get(USER_ID)!;
    expect(row2.version).toBe(2);
    expect(row2.updated_by).toBe("direksi");
    expect(
      decryptEscrowPassword(
        USER_ID,
        {
          password_ciphertext: String(row2.password_ciphertext),
          iv: String(row2.iv),
          auth_tag: String(row2.auth_tag),
        },
        env,
      ),
    ).toBe("SandiKedua2@");
  });

  it("assertValidPasswordEscrowConfig gagal cepat sebelum mutasi Auth bila kunci rusak (dev & prod) atau kosong di produksi", () => {
    expect(() => assertValidPasswordEscrowConfig({ NODE_ENV: "development" })).not.toThrow();
    expect(() => assertValidPasswordEscrowConfig({ NODE_ENV: "production" })).toThrow(/PASSWORD_ESCROW_KEY/);
    expect(() =>
      assertValidPasswordEscrowConfig({ NODE_ENV: "development", PASSWORD_ESCROW_KEY: "bad-key" }),
    ).toThrow(/tidak valid/i);
    expect(() =>
      assertValidPasswordEscrowConfig({ NODE_ENV: "production", PASSWORD_ESCROW_KEY: "bad-key" }),
    ).toThrow(/tidak valid/i);
    expect(() =>
      assertValidPasswordEscrowConfig({ NODE_ENV: "production", PASSWORD_ESCROW_KEY: HEX_KEY }),
    ).not.toThrow();
    expect(() =>
      assertValidPasswordEscrowConfig({ NODE_ENV: "production", PASSWORD_ESCROW_KEY: BASE64_KEY }),
    ).not.toThrow();
  });
});
