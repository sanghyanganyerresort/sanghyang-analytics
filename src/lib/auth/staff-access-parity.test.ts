import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL_DATA_SHEET_TABS,
  STAFF_ACCESS,
  canEditDataSheets,
  canRequestWorkOrder,
  getUserCapabilities,
  isDataSheetsOnlyUser,
  isReadOnlyUser,
} from "./capabilities";

// The migration that carries the per-account map into Postgres. A later migration that redefines one of these
// functions must move this pointer, so the database and STAFF_ACCESS can never drift apart unnoticed.
const MIGRATION = "supabase/migrations/0121_staff_store_access.sql";
const sql = readFileSync(join(process.cwd(), MIGRATION), "utf8");

// The env lists override the code defaults; parity is about the defaults, so read them with no env at all.
const NO_ENV: Record<string, string | undefined> = {};

function functionBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, `${name} tidak ditemukan di ${MIGRATION}`).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf("$$;", start);
  expect(end, `${name} tidak ditutup dengan $$;`).toBeGreaterThan(start);
  return sql.slice(start, end);
}

function quotedList(raw: string): string[] {
  return [...raw.matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

describe("STAFF_ACCESS sama dengan 0121_staff_store_access.sql", () => {
  it("memberi setiap akun gudang yang sama di TypeScript dan _can_access_data_sheet_store", () => {
    const body = functionBody("_can_access_data_sheet_store");
    const explicit = new Map<string, string[]>();
    for (const m of body.matchAll(/when '([^']+)' then return (false|p_store in \(([^)]*)\));/g)) {
      expect(explicit.has(m[1]), `akun ganda di SQL: ${m[1]}`).toBe(false);
      explicit.set(m[1], m[2] === "false" ? [] : quotedList(m[3]));
    }
    const fallback = body.match(/else\s+return p_store in \(([^)]*)\);/);
    expect(fallback, "cabang else tidak ditemukan").not.toBeNull();
    const defaultStores = quotedList(fallback![1]);
    expect(sorted(defaultStores)).toEqual(sorted(ALL_DATA_SHEET_TABS));

    expect(explicit.size).toBeGreaterThan(0);
    for (const username of explicit.keys()) {
      expect(STAFF_ACCESS.has(username), `${username} ada di SQL tetapi tidak di STAFF_ACCESS`).toBe(true);
    }
    for (const username of STAFF_ACCESS.keys()) {
      const dbStores = explicit.get(username) ?? defaultStores;
      const appStores = getUserCapabilities(username, NO_ENV).allowedDataSheetTabs;
      expect(sorted(dbStores), username).toEqual(sorted(appStores));
    }
    // An account outside the map keeps the old default on both sides.
    expect(sorted(getUserCapabilities("staf_baru", NO_ENV).allowedDataSheetTabs)).toEqual(sorted(defaultStores));
  });

  it("menandai akun tampilan sederhana yang sama di _is_data_sheets_only_user", () => {
    const body = functionBody("_is_data_sheets_only_user");
    const list = body.match(/\)\) in \(([^)]*)\)/);
    expect(list).not.toBeNull();
    const appSimple = [...STAFF_ACCESS.keys()].filter((u) => isDataSheetsOnlyUser(u, NO_ENV));
    expect(sorted(quotedList(list![1]))).toEqual(sorted(appSimple));
  });

  it("memberi hak ubah data tersimpan yang sama di _can_edit_data_sheets", () => {
    const body = functionBody("_can_edit_data_sheets");
    const list = body.match(/\)\) in \(([^)]*)\)/);
    expect(list).not.toBeNull();
    const appEditors = [...STAFF_ACCESS.keys()].filter((u) => canEditDataSheets(u, NO_ENV));
    expect(sorted(quotedList(list![1]))).toEqual(sorted(appEditors));
  });

  it("menolak Buat WO di _eng_access untuk akun yang sama dengan TypeScript", () => {
    const body = functionBody("_eng_access");
    const list = body.match(/v_username not in \(([^)]*)\)/);
    expect(list).not.toBeNull();
    // Read-only accounts are refused earlier in the function by _is_readonly_user, so they are not in this list.
    const appDenied = [...STAFF_ACCESS.keys()].filter((u) => !isReadOnlyUser(u, NO_ENV) && !canRequestWorkOrder(u, NO_ENV));
    expect(sorted(quotedList(list![1]))).toEqual(sorted(appDenied));
    expect(body).toContain("if public._is_readonly_user(v_username) then");
  });

  it("memberi farhan hak Engineering penuh tanpa menyentuh baris devita", () => {
    expect(sql).toMatch(/select p\.id, 'farhan', true, true, true, now\(\), 'migration:0121'/);
    expect(sql).not.toMatch(/'devita', (true|false), (true|false), (true|false)/);
  });
});
