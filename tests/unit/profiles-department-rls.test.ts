import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { STAFF_ACCESS } from "../../src/lib/auth/capabilities";

const db = new PrismaClient();
const ROLLBACK_SENTINEL = "TEST_ROLLBACK_SENTINEL_0143";
const MIGRATION_0143 = join(process.cwd(), "supabase/migrations/0143_profiles_department_label.sql");
const MIGRATION_0144 = join(process.cwd(), "supabase/migrations/0144_romi_bar_dbc_access.sql");

type TxClient = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = "";
  let inSingle = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag: string | null = null;

  const hasExec = (chunk: string) =>
    chunk.split("\n").some((line) => {
      const trimmed = line.trim();
      return trimmed.length > 0 && !trimmed.startsWith("--");
    });

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1] ?? "";
    if (inLineComment) {
      buf += ch;
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      buf += ch;
      if (ch === "*" && next === "/") {
        buf += "/";
        i += 1;
        inBlockComment = false;
      }
      continue;
    }
    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        buf += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
      } else {
        buf += ch;
      }
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "'") {
        if (next === "'") {
          buf += "'";
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (ch === "-" && next === "-") {
      buf += "--";
      i += 1;
      inLineComment = true;
      continue;
    }
    if (ch === "/" && next === "*") {
      buf += "/*";
      i += 1;
      inBlockComment = true;
      continue;
    }
    if (ch === "'") {
      buf += ch;
      inSingle = true;
      continue;
    }
    if (ch === "$") {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        dollarTag = m[0];
        buf += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }
    if (ch === ";") {
      const trimmed = buf.trim();
      if (trimmed && hasExec(trimmed)) out.push(trimmed);
      buf = "";
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail && hasExec(tail)) out.push(tail);
  return out;
}

async function execStatements(tx: TxClient, statements: readonly string[]): Promise<void> {
  for (const stmt of statements) {
    await tx.$executeRawUnsafe(stmt);
  }
}

async function runInRollback(fn: (tx: TxClient) => Promise<void>): Promise<void> {
  try {
    await db.$transaction(async (tx) => {
      await fn(tx);
      throw new Error(ROLLBACK_SENTINEL);
    });
  } catch (err) {
    if (err instanceof Error && err.message === ROLLBACK_SENTINEL) return;
    throw err;
  }
}

test("Migrasi 0143 + 0144 idempoten, mengisi amy='Cost Control' & romi='SPA, D'Bar & DBC', membuka romi (spa/bar/dbc), menolak akun pensiun/bayangan/UUID, dan melindungi kolom profiles lewat trigger", async () => {
  const statements0143 = splitSqlStatements(readFileSync(MIGRATION_0143, "utf8"));
  const statements0144 = splitSqlStatements(readFileSync(MIGRATION_0144, "utf8"));
  assert.ok(statements0143.length > 5, "0143 harus memiliki beberapa pernyataan SQL valid");
  assert.ok(statements0144.length >= 6, "0144 harus memiliki beberapa pernyataan SQL valid");

  await runInRollback(async (tx) => {
    // 1. Jalankan migrasi 0143 diikuti 0144 dua kali berturut-turut (uji idempotensi penuh)
    await execStatements(tx, statements0143);
    await execStatements(tx, statements0144);
    await execStatements(tx, statements0144);

    // 2. Pastikan seluruh 5 fungsi 0143 mengunci search_path="" dan privilege minimum
    const fnConfigs = await tx.$queryRawUnsafe<Array<{ proname: string; proconfig: string[] | null }>>(`
      SELECT proname, proconfig
      FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace
        AND proname IN (
          '_canonical_app_username',
          '_default_department_label',
          'handle_new_auth_user',
          '_protect_profile_privileged_columns',
          'list_property_user_departments'
        )
      ORDER BY proname
    `);
    assert.equal(fnConfigs.length, 5, "harus ada tepat 5 fungsi dari 0143");
    for (const fn of fnConfigs) {
      assert.ok(
        Array.isArray(fn.proconfig) && fn.proconfig.some((c) => c === 'search_path=""' || c === "search_path="),
        `fungsi ${fn.proname} wajib mengunci search_path = ''`,
      );
    }

    const [privs] = await tx.$queryRawUnsafe<
      Array<{
        rpc_anon: boolean;
        rpc_auth: boolean;
        rpc_svc: boolean;
        trg_pub: boolean;
        trg_auth: boolean;
      }>
    >(`
      SELECT
        has_function_privilege('anon', 'public.list_property_user_departments(uuid)', 'EXECUTE') AS rpc_anon,
        has_function_privilege('authenticated', 'public.list_property_user_departments(uuid)', 'EXECUTE') AS rpc_auth,
        has_function_privilege('service_role', 'public.list_property_user_departments(uuid)', 'EXECUTE') AS rpc_svc,
        has_function_privilege('public', 'public._protect_profile_privileged_columns()', 'EXECUTE') AS trg_pub,
        has_function_privilege('authenticated', 'public._protect_profile_privileged_columns()', 'EXECUTE') AS trg_auth
    `);
    assert.equal(privs?.rpc_anon, false);
    assert.equal(privs?.rpc_auth, false);
    assert.equal(privs?.rpc_svc, true);
    assert.equal(privs?.trg_pub, false);
    assert.equal(privs?.trg_auth, false);

    // 3. Pastikan _default_department_label cocok 1:1 dengan seluruh 29 akun STAFF_ACCESS
    for (const [username, access] of STAFF_ACCESS) {
      const [row] = await tx.$queryRawUnsafe<Array<{ dept: string | null }>>(
        `SELECT public._default_department_label($1) AS dept`,
        username,
      );
      assert.equal(row?.dept, access.departmentLabel, `SQL _default_department_label(${username})`);
    }

    // 3b. Verifikasi akses gudang romi (spa, bar, dbc) & penolakan ketat gudang lain + akun pensiun (kukuh/owner)
    const [storeChecks] = await tx.$queryRawUnsafe<
      Array<{
        romi_spa: boolean;
        romi_bar: boolean;
        romi_dbc: boolean;
        romi_main: boolean;
        romi_hk: boolean;
        romi_dml: boolean;
        meli_bar: boolean;
        meli_dbc: boolean;
        supomo_dbc: boolean;
        vino_bar: boolean;
        kukuh_hk: boolean;
        kukuh_dml: boolean;
        owner_hk: boolean;
      }>
    >(`
      SELECT
        public._can_access_data_sheet_store('romi', 'spa') AS romi_spa,
        public._can_access_data_sheet_store('romi', 'bar') AS romi_bar,
        public._can_access_data_sheet_store('romi', 'dbc') AS romi_dbc,
        public._can_access_data_sheet_store('romi', 'main') AS romi_main,
        public._can_access_data_sheet_store('romi', 'hk') AS romi_hk,
        public._can_access_data_sheet_store('romi', 'dml') AS romi_dml,
        public._can_access_data_sheet_store('meli', 'bar') AS meli_bar,
        public._can_access_data_sheet_store('meli', 'dbc') AS meli_dbc,
        public._can_access_data_sheet_store('supomo', 'dbc') AS supomo_dbc,
        public._can_access_data_sheet_store('vino', 'bar') AS vino_bar,
        public._can_access_data_sheet_store('kukuh', 'hk') AS kukuh_hk,
        public._can_access_data_sheet_store('kukuh', 'dml') AS kukuh_dml,
        public._can_access_data_sheet_store('owner', 'hk') AS owner_hk
    `);
    assert.deepEqual(storeChecks, {
      romi_spa: true,
      romi_bar: true,
      romi_dbc: true,
      romi_main: false,
      romi_hk: false,
      romi_dml: false,
      meli_bar: false,
      meli_dbc: false,
      supomo_dbc: false,
      vino_bar: false,
      kukuh_hk: false,
      kukuh_dml: false,
      owner_hk: false,
    });

    // 3c. Uji UPDATE public.profiles pada baris romi nyata: 'SPA' -> "SPA, D'Bar & DBC", tapi label kustom tidak ditimpa
    const romiUid = "22222222-2222-4222-8222-222222222296";
    await tx.$executeRawUnsafe(
      `INSERT INTO auth.users (id, email) VALUES ($1::uuid, 'romi@sanghyang-analytics.local') ON CONFLICT (id) DO NOTHING`,
      romiUid,
    );
    await tx.$executeRawUnsafe(`UPDATE public.profiles SET department = 'SPA' WHERE id = $1::uuid`, romiUid);
    await execStatements(tx, statements0144);
    const [romiAfter] = await tx.$queryRawUnsafe<Array<{ department: string | null }>>(
      `SELECT department FROM public.profiles WHERE id = $1::uuid`,
      romiUid,
    );
    assert.equal(romiAfter?.department, "SPA, D'Bar & DBC");

    await tx.$executeRawUnsafe(`UPDATE public.profiles SET department = 'SPA Khusus' WHERE id = $1::uuid`, romiUid);
    await execStatements(tx, statements0144);
    const [romiCustom] = await tx.$queryRawUnsafe<Array<{ department: string | null }>>(
      `SELECT department FROM public.profiles WHERE id = $1::uuid`,
      romiUid,
    );
    assert.equal(romiCustom?.department, "SPA Khusus", "0144 tidak boleh menimpa label departemen kustom");
    await tx.$executeRawUnsafe(`UPDATE public.profiles SET department = 'SPA, D''Bar & DBC' WHERE id = $1::uuid`, romiUid);

    // 4. Pastikan backfill mengisi `amy` = 'Cost Control' pada public.profiles
    const [amyRow] = await tx.$queryRawUnsafe<Array<{ department: string | null; property_id: string | null }>>(
      `SELECT p.department, p.property_id
       FROM public.profiles p
       JOIN auth.users u ON u.id = p.id
       WHERE lower(u.email) = 'amy@sanghyang-analytics.local'`,
    );
    assert.ok(amyRow?.property_id, "akun amy harus ada di DB lokal");
    assert.equal(amyRow.department, "Cost Control");

    // 5. Pastikan trigger mengisi akun baru sah (`supomo`), namun menolak akun bayangan, email ganda-@, dan UUID
    const supomoUid = "22222222-2222-4222-8222-222222222291";
    const shadowDemonUid = "22222222-2222-4222-8222-222222222292";
    const doubleAtUid = "22222222-2222-4222-8222-222222222293";
    const uuidLocalUid = "22222222-2222-4222-8222-222222222294";
    const inactiveNewUid = "22222222-2222-4222-8222-222222222295";

    await tx.$executeRawUnsafe(
      `INSERT INTO auth.users (id, email) VALUES
        ($1::uuid, 'supomo@sanghyang-analytics.local'),
        ($2::uuid, 'demon@sanghyang-analytics.local'),
        ($3::uuid, 'amy@evil.com@sanghyang-analytics.local'),
        ($4::uuid, '11111111-1111-4111-8111-111111111111@sanghyang-analytics.local'),
        ($5::uuid, 'budi_lama@sanghyang-analytics.local')
       ON CONFLICT (id) DO NOTHING`,
      supomoUid,
      shadowDemonUid,
      doubleAtUid,
      uuidLocalUid,
      inactiveNewUid,
    );

    // Paksa department pada akun bayangan / ganda-@ / UUID dan nonaktifkan budi_lama untuk uji ketahanan RPC
    await tx.$executeRawUnsafe(
      `UPDATE public.profiles SET department = 'Shadow Fake' WHERE id = $1::uuid`,
      shadowDemonUid,
    );
    await tx.$executeRawUnsafe(
      `UPDATE public.profiles SET department = 'DoubleAt Fake' WHERE id = $1::uuid`,
      doubleAtUid,
    );
    await tx.$executeRawUnsafe(
      `UPDATE public.profiles SET department = 'UUID Fake' WHERE id = $1::uuid`,
      uuidLocalUid,
    );
    await tx.$executeRawUnsafe(
      `UPDATE public.profiles SET department = 'Purchasing', active = false WHERE id = $1::uuid`,
      inactiveNewUid,
    );

    const listed = await tx.$queryRawUnsafe<Array<{ username: string; department: string }>>(
      `SELECT username, department FROM public.list_property_user_departments($1::uuid)`,
      amyRow.property_id,
    );
    const demonRows = listed.filter((r) => r.username === "demon");
    assert.equal(demonRows.length, 1, "demon@sanghyang-analytics.local tidak boleh memunculkan baris ganda");
    assert.equal(demonRows[0]?.department, "Developer / IT");

    const map = new Map(listed.map((r) => [r.username, r.department]));
    assert.equal(map.get("amy"), "Cost Control");
    assert.equal(map.get("supomo"), "D'Bar");
    assert.equal(map.get("budi_lama"), "Purchasing", "departemen historis akun nonaktif harus tetap terbaca");
    assert.equal(map.has("11111111-1111-4111-8111-111111111111"), false);
    assert.equal(map.has("lie011009"), false);
    assert.equal(listed.some((r) => r.department.includes("Fake")), false);

    // 6. Uji langsung trigger `trg_protect_profile_privileged_columns` (dengan GRANT UPDATE + policy sementara
    //    di dalam transaksi rollback ini agar benar-benar membuktikan trigger 0143 menembak kode 42501)
    await tx.$executeRawUnsafe(`GRANT UPDATE ON public.profiles TO authenticated`);
    await tx.$executeRawUnsafe(`
      CREATE POLICY test_temp_profile_update ON public.profiles
      FOR UPDATE TO authenticated
      USING (id = auth.uid())
      WITH CHECK (id = auth.uid())
    `);

    await tx.$executeRawUnsafe(`SET LOCAL ROLE authenticated`);
    await tx.$executeRawUnsafe(`SELECT set_config('request.jwt.claim.sub', $1, true)`, supomoUid);
    await tx.$executeRawUnsafe(
      `SELECT set_config('request.jwt.claims', json_build_object('sub', $1, 'email', 'supomo@sanghyang-analytics.local', 'role', 'authenticated')::text, true)`,
      supomoUid,
    );
    const expectTriggerBlock = async (sql: string, label: string) => {
      await tx.$executeRawUnsafe(`SAVEPOINT sp_trg_guard`);
      try {
        await assert.rejects(tx.$executeRawUnsafe(sql, supomoUid), /administrator sistem/i, label);
      } finally {
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT sp_trg_guard`);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT sp_trg_guard`);
      }
    };
    await expectTriggerBlock(
      `UPDATE public.profiles SET department = 'Direksi' WHERE id = $1::uuid`,
      "trigger 0143 wajib menolak ubah department oleh authenticated",
    );
    await expectTriggerBlock(
      `UPDATE public.profiles SET role = 'admin' WHERE id = $1::uuid`,
      "trigger 0143 wajib menolak eskalasi role oleh authenticated",
    );
    await expectTriggerBlock(
      `UPDATE public.profiles SET active = false WHERE id = $1::uuid`,
      "trigger 0143 wajib menolak ubah active oleh authenticated",
    );
    // Kolom non-istimewa `full_name` tetap diizinkan oleh trigger
    await tx.$executeRawUnsafe(`UPDATE public.profiles SET full_name = 'Supomo Bar' WHERE id = $1::uuid`, supomoUid);
    await tx.$executeRawUnsafe(`RESET ROLE`);
  });
});

test.after(async () => {
  await db.$disconnect();
});
