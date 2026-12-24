import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL_DATA_SHEET_TABS,
  ALL_MR_APPROVER_USERNAMES,
  ALL_MR_VIEWER_USERNAMES,
  STAFF_ACCESS,
  WO_DIVISION_GROUPS,
  canAccessSettings,
  canEditDataSheets,
  canRequestWorkOrder,
  getUserCapabilities,
  isDashboardOnlyUser,
  isDataSheetsOnlyUser,
  isReadOnlyUser,
} from "./capabilities";
import { DEPARTMENTS } from "@/lib/engineering/model";

// Every function is checked against its newest definition across all migrations, so a later migration that adds an
// account (0122 added ajo and ridwan) is what the database really runs and what STAFF_ACCESS must match.
const MIGRATION_DIR = join(process.cwd(), "supabase/migrations");
const migrations = readdirSync(MIGRATION_DIR)
  .filter((f) => /^\d{4}_.*\.sql$/.test(f))
  .sort()
  .map((f) => ({ file: f, sql: readFileSync(join(MIGRATION_DIR, f), "utf8") }));
// The farhan grant lives in 0121 only; trian grant and WO division groups live in 0128.
const sql = readFileSync(join(MIGRATION_DIR, "0121_staff_store_access.sql"), "utf8");
const sql0128 = readFileSync(join(MIGRATION_DIR, "0128_wo_division_and_trian_gm_visibility.sql"), "utf8");

// The env lists override the code defaults; parity is about the defaults, so read them with no env at all.
const NO_ENV: Record<string, string | undefined> = {};

function functionBody(name: string): string {
  const marker = `create or replace function public.${name}(`;
  const latest = [...migrations].reverse().find((m) => m.sql.includes(marker));
  expect(latest, `${name} tidak ditemukan`).toBeDefined();
  const source = latest!.sql;
  const start = source.lastIndexOf(marker);
  const end = source.indexOf("$$;", start);
  expect(end, `${name} tidak ditutup dengan $$;`).toBeGreaterThan(start);
  return source.slice(start, end);
}

function quotedList(raw: string): string[] {
  return [...raw.matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

describe("STAFF_ACCESS sama dengan definisi terakhir di supabase/migrations", () => {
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
    // Dashboard-only accounts (Direksi) are refused before the per-account branches.
    expect(body).toMatch(/if public\._is_dashboard_only_user\(v_u\) then\s+return false;/);
    for (const username of STAFF_ACCESS.keys()) {
      const dbStores = isDashboardOnlyUser(username, NO_ENV) ? [] : (explicit.get(username) ?? defaultStores);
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
    expect(body).toMatch(/if public\._is_dashboard_only_user\(v_username\) then\s+return false;/);
  });

  it("membuka Pengaturan admin di _can_access_settings untuk akun yang sama dengan TypeScript", () => {
    const body = functionBody("_can_access_settings");
    const list = body.match(/\)\) not in \(([^)]*)\)/);
    expect(list).not.toBeNull();
    const appDenied = [...STAFF_ACCESS.keys()].filter((u) => !canAccessSettings(u, NO_ENV));
    expect(sorted(quotedList(list![1]))).toEqual(sorted(appDenied));
    expect(canAccessSettings("staf_baru", NO_ENV)).toBe(true);
    for (const rpc of ["eng_set_user_access", "save_division_budgets", "save_outlet_targets", "save_property_settings", "save_room_types"]) {
      expect(functionBody(rpc), rpc).toContain("public._can_access_settings(");
    }
  });

  it("memakai daftar Direksi dan baca-saja yang sama dengan database", () => {
    const dashboardOnly = functionBody("_is_dashboard_only_user").match(/\)\) in \(([^)]*)\)/);
    expect(dashboardOnly).not.toBeNull();
    expect(sorted(quotedList(dashboardOnly![1]))).toEqual(sorted([...STAFF_ACCESS.keys()].filter((u) => isDashboardOnlyUser(u, NO_ENV))));
    const readOnly = functionBody("_is_readonly_user").match(/\)\) in \(([^)]*)\)/);
    expect(readOnly).not.toBeNull();
    expect(sorted(quotedList(readOnly![1]))).toEqual(sorted([...STAFF_ACCESS.keys()].filter((u) => isReadOnlyUser(u, NO_ENV))));
  });

  it("memberi farhan hak Engineering penuh tanpa menyentuh baris devita", () => {
    expect(sql).toMatch(/select p\.id, 'farhan', true, true, true, now\(\), 'migration:0121'/);
    expect(sql).not.toMatch(/'devita', (true|false), (true|false), (true|false)/);
  });

  it("menyamakan grup divisi WO antara WO_DIVISION_GROUPS di TypeScript dan _wo_division_group di database", () => {
    const body = functionBody("_wo_division_group");
    const sqlGroups = new Map<string, string[]>();
    const seenUsers = new Set<string>();
    for (const m of body.matchAll(/when '([^']+)' then '([^']+)'/g)) {
      const [, user, group] = m;
      expect(seenUsers.has(user), `akun ganda di _wo_division_group: ${user}`).toBe(false);
      seenUsers.add(user);
      const list = sqlGroups.get(group) ?? [];
      list.push(user);
      sqlGroups.set(group, list);
    }
    expect(sorted(sqlGroups.keys())).toEqual(sorted(Object.keys(WO_DIVISION_GROUPS)));
    for (const [group, members] of Object.entries(WO_DIVISION_GROUPS)) {
      expect(sorted(sqlGroups.get(group) ?? []), group).toEqual(sorted(members));
    }

    const checkerBody = functionBody("_can_read_requester_wo");
    expect(checkerBody).toContain("public._is_dashboard_only_user(v_me)");
    expect(checkerBody).toContain("v_me = 'fadil'");
    expect(checkerBody).toContain("public._wo_division_group(v_me)");
    expect(checkerBody).toContain("public._wo_division_group(v_creator)");
  });

  it("memberi Pak Trian (trian) hak lihat seluruh WO tanpa hak Engineering dan tanpa mengubah awi/devita/farhan di 0128", () => {
    expect(sql0128).toMatch(/select p\.id, 'trian', true, false, true, now\(\), 'migration:0128'/);
    expect(sql0128).not.toMatch(/can_engineer\s*=\s*true/i);
    for (const untouched of ["awi", "devita", "farhan", "fadil", "owner", "direksi"]) {
      expect(sql0128, untouched).not.toMatch(new RegExp(`'${untouched}',\\s*(true|false)`));
    }
  });

  it("menyamakan daftar akun pemantau seluruh MR antara ALL_MR_VIEWER_USERNAMES di TypeScript dan _can_read_all_mr di database (0132+)", () => {
    const body = functionBody("_can_read_all_mr");
    const list = body.match(/v_me in \(([^)]*)\)/);
    expect(list).not.toBeNull();
    expect(sorted(quotedList(list![1]))).toEqual(sorted(ALL_MR_VIEWER_USERNAMES));
    expect(body).toContain("public._is_dashboard_only_user(v_me)");
    expect(body).toContain("v_me = 'fadil'");
  });

  it("menghapus akun kukuh dan departemen AUDITOR secara selaras antara aplikasi dan SQL (0136)", () => {
    const sql0136 = readFileSync(join(MIGRATION_DIR, "0136_remove_kukuh_auditor_access.sql"), "utf8");
    expect(STAFF_ACCESS.has("kukuh")).toBe(false);
    expect(ALL_MR_VIEWER_USERNAMES).not.toContain("kukuh");

    expect(sql0136).toMatch(/delete from public\.eng_user_access\s+where lower\(trim\(username\)\) = 'kukuh';/i);
    expect(sql0136).toMatch(/delete from public\.user_password_escrow\s+where lower\(trim\(username\)\) = 'kukuh';/i);
    expect(sql0136).toMatch(/delete from auth\.users\s+where lower\(trim\(email\)\) = 'kukuh@sanghyang-analytics\.local';/i);
    expect(sql0136).toMatch(/update public\.eng_jobs[\s\S]*where department = 'AUDITOR';/i);
    expect(sql0136).toMatch(/update public\.eng_material_requests[\s\S]*where department = 'AUDITOR';/i);

    const appDepts = sorted(DEPARTMENTS.map((d) => d.id));
    expect(appDepts).not.toContain("AUDITOR");
    for (const fn of ["eng_create_job", "eng_create_dept_mr"]) {
      const body = functionBody(fn);
      const arr = body.match(/v_valid_depts constant text\[\] := array\[([^\]]+)\]/);
      expect(arr, fn).not.toBeNull();
      expect(sorted(quotedList(arr![1])), fn).toEqual(appDepts);
    }
    for (const constraint of ["eng_jobs_department_check", "eng_mr_department_check"]) {
      const m = sql0136.match(new RegExp(`add constraint ${constraint}[\\s\\S]*?department in \\(([^)]+)\\)`, "i"));
      expect(m, constraint).not.toBeNull();
      expect(sorted(quotedList(m![1])), constraint).toEqual(appDepts);
    }
  });

  it("menyamakan daftar akun pengelola tombol lanjutan MR mandiri antara ALL_MR_APPROVER_USERNAMES dan _can_manage_dept_mr (0135)", () => {
    const body = functionBody("_can_manage_dept_mr");
    const list = body.match(/v_me in \(([^)]*)\)/);
    expect(list).not.toBeNull();
    expect(sorted(quotedList(list![1]))).toEqual(sorted(ALL_MR_APPROVER_USERNAMES));
    expect(body).toContain("public._is_dashboard_only_user(v_me)");
    expect(body).toContain("public._is_readonly_user(v_me)");
    expect(body).toContain("v_me = 'fadil'");
    expect(functionBody("eng_dept_mr_approved")).toContain("public._can_manage_dept_mr()");
    expect(functionBody("eng_dept_mr_approved")).toContain("v_mr.job_id is not null or v_mr.status <> 'menunggu_acc'");
    expect(functionBody("eng_dept_mr_arrived")).toContain("public._can_manage_dept_mr()");
    expect(functionBody("eng_dept_mr_arrived")).toContain("v_mr.job_id is not null or v_mr.status <> 'acc'");
  });
});
