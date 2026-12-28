import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const ROLLBACK_SENTINEL = "TEST_ROLLBACK_SENTINEL";
const MIGRATION_0137 = join(process.cwd(), "supabase/migrations/0137_harden_boolean_rls_helpers_no_null.sql");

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

async function hasRlsHelpers(): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`
      SELECT (
        to_regprocedure('public._can_manage_dept_mr()') IS NOT NULL
        AND to_regprocedure('public._can_read_requester_wo(text)') IS NOT NULL
        AND to_regprocedure('public._can_read_mr(text)') IS NOT NULL
        AND to_regprocedure('public._can_access_data_sheet_store(text, text)') IS NOT NULL
        AND to_regprocedure('public._eng_access(text)') IS NOT NULL
      ) AS ok
    `;
    return Boolean(rows[0]?.ok);
  } catch {
    return false;
  }
}

async function runAsUserRollback<T>(
  user: { id: string; email: string },
  fn: (tx: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">) => Promise<T>,
): Promise<T> {
  let result!: T;
  try {
    await db.$transaction(async (tx) => {
      const claimsJson = JSON.stringify({ sub: user.id, email: user.email, role: "authenticated" });
      await tx.$executeRaw`SET LOCAL ROLE authenticated`;
      await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${user.id}, true)`;
      await tx.$executeRaw`SELECT set_config('request.jwt.claim.email', ${user.email}, true)`;
      await tx.$executeRaw`SELECT set_config('request.jwt.claims', ${claimsJson}, true)`;
      result = await fn(tx);
      throw new Error(ROLLBACK_SENTINEL);
    });
  } catch (err) {
    if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
  }
  return result;
}

test("Migrasi 0137: seluruh helper boolean RLS tidak pernah mengembalikan NULL (fail-closed) dan mengunci search_path", async (t) => {
  if (!(await hasRlsHelpers())) {
    t.skip("Helper RLS operasional belum terpasang di DB uji ini.");
    return;
  }

  try {
    // 1. Sesi JWT yatim (tanpa baris public.profiles) wajib mendapat FALSE mutlak, bukan NULL
    const orphanFlags = await runAsUserRollback(
      { id: "99999999-9999-4999-8999-999999999999", email: "orphan_user@sanghyang-analytics.local" },
      async (tx) => {
        const [row] = await tx.$queryRaw<Record<string, boolean | null>[]>`
          SELECT
            public._can_manage_dept_mr() AS manage_dept_mr,
            public._can_read_all_mr() AS read_all_mr,
            public._can_read_requester_wo('gita') AS read_wo_gita,
            public._can_read_requester_wo(null) AS read_wo_null,
            public._can_read_mr('gita') AS read_mr_gita,
            public._eng_access('create_wo') AS eng_wo,
            public._eng_access('view') AS eng_view,
            public._eng_access('engineer') AS eng_eng,
            public._eng_access(null) AS eng_null
        `;
        return row;
      },
    );
    for (const [k, v] of Object.entries(orphanFlags)) {
      assert.strictEqual(v, false, `orphan JWT: ${k} harus false (bukan ${String(v)})`);
    }

    // 2. Akun grup divisi (gita = kitchen, dibuat sementara dalam transaksi rollback):
    //    tidak boleh NULL saat pembuat WO di luar grup (farras) atau argumen NULL, dan eng_dept_mr_approved wajib FORBIDDEN_ENG
    let gitaFlags: Record<string, boolean | null> = {};
    let gitaDeptMrBlocked = false;
    try {
      await db.$transaction(async (tx) => {
        const gitaId = "99999999-9999-4999-8999-999999999901";
        await tx.$executeRaw`
          INSERT INTO auth.users (id, email, email_confirmed_at)
          VALUES (${gitaId}::uuid, 'gita@sanghyang-analytics.local', now())
          ON CONFLICT (id) DO NOTHING
        `;
        const claimsJson = JSON.stringify({
          sub: gitaId,
          email: "gita@sanghyang-analytics.local",
          role: "authenticated",
        });
        await tx.$executeRaw`SET LOCAL ROLE authenticated`;
        await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${gitaId}, true)`;
        await tx.$executeRaw`SELECT set_config('request.jwt.claim.email', 'gita@sanghyang-analytics.local', true)`;
        await tx.$executeRaw`SELECT set_config('request.jwt.claims', ${claimsJson}, true)`;

        const [row] = await tx.$queryRaw<Record<string, boolean | null>[]>`
          SELECT
            public._can_manage_dept_mr() AS manage_dept_mr,
            public._can_read_requester_wo('farras') AS wo_non_group_creator,
            public._can_read_requester_wo('dian') AS wo_same_group_creator,
            public._can_read_requester_wo('gita') AS wo_self,
            public._can_read_requester_wo(null) AS wo_null_creator,
            public._can_read_mr('farras') AS mr_non_group_creator,
            public._can_read_mr('dian') AS mr_same_group_creator,
            public._eng_access(null) AS eng_null
        `;
        gitaFlags = row;

        await tx.$executeRaw`SAVEPOINT sp_gita_dept_mr`;
        try {
          await tx.$executeRaw`SELECT public.eng_dept_mr_approved('00000000-0000-4000-8000-000000000001'::uuid)`;
        } catch (err) {
          gitaDeptMrBlocked = /FORBIDDEN_ENG/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_gita_dept_mr`;
        }
        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }
    assert.strictEqual(gitaFlags.manage_dept_mr, false);
    assert.strictEqual(gitaFlags.wo_non_group_creator, false, "_can_read_requester_wo harus false (bukan NULL) untuk pembuat non-grup");
    assert.strictEqual(gitaFlags.wo_same_group_creator, true);
    assert.strictEqual(gitaFlags.wo_self, true);
    assert.strictEqual(gitaFlags.wo_null_creator, false);
    assert.strictEqual(gitaFlags.mr_non_group_creator, false, "_can_read_mr harus false (bukan NULL) untuk pembuat non-grup");
    assert.strictEqual(gitaFlags.mr_same_group_creator, true);
    assert.strictEqual(gitaFlags.eng_null, false);
    assert.strictEqual(gitaDeptMrBlocked, true, "eng_dept_mr_approved wajib menolak staf departemen dengan FORBIDDEN_ENG");

    // 3. Akun baca-saja (gm): _eng_access(null) wajib FALSE (bukan NULL)
    const [gmUser] = await db.$queryRaw<{ id: string; email: string }[]>`
      SELECT u.id::text AS id, lower(u.email) AS email
      FROM auth.users u
      JOIN public.profiles p ON p.id = u.id
      WHERE lower(u.email) = 'gm@sanghyang-analytics.local'
      LIMIT 1
    `;
    assert.ok(gmUser, "akun lokal gm wajib tersedia");
    const gmFlags = await runAsUserRollback(gmUser, async (tx) => {
      const [row] = await tx.$queryRaw<Record<string, boolean | null>[]>`
        SELECT
          public._can_manage_dept_mr() AS manage_dept_mr,
          public._eng_access('view') AS eng_view,
          public._eng_access('engineer') AS eng_engineer,
          public._eng_access('create_wo') AS eng_create_wo,
          public._eng_access(null) AS eng_null
      `;
      return row;
    });
    assert.strictEqual(gmFlags.manage_dept_mr, false);
    assert.strictEqual(gmFlags.eng_view, true);
    assert.strictEqual(gmFlags.eng_engineer, false);
    assert.strictEqual(gmFlags.eng_create_wo, false);
    assert.strictEqual(gmFlags.eng_null, false, "gm _eng_access(null) harus false (bukan NULL)");

    // 4. _can_access_data_sheet_store dengan p_store NULL wajib FALSE untuk semua tingkat akun
    const [storeFlags] = await db.$queryRaw<Record<string, boolean | null>[]>`
      SELECT
        public._can_access_data_sheet_store('farras', null) AS farras_null,
        public._can_access_data_sheet_store('awi', null) AS awi_null,
        public._can_access_data_sheet_store('gita', null) AS gita_null,
        public._can_access_data_sheet_store('fadil', null) AS fadil_null,
        public._can_access_data_sheet_store('direksi', null) AS direksi_null,
        public._can_access_data_sheet_store('gm', null) AS gm_null,
        public._can_access_data_sheet_store(null, 'kitchen') AS null_user,
        public._can_access_data_sheet_store('', 'kitchen') AS empty_user,
        public._can_access_data_sheet_store('gita', 'kitchen') AS gita_kitchen,
        public._can_access_data_sheet_store('awi', 'dml') AS awi_dml
    `;
    assert.strictEqual(storeFlags.farras_null, false);
    assert.strictEqual(storeFlags.awi_null, false);
    assert.strictEqual(storeFlags.gita_null, false);
    assert.strictEqual(storeFlags.fadil_null, false);
    assert.strictEqual(storeFlags.direksi_null, false);
    assert.strictEqual(storeFlags.gm_null, false);
    assert.strictEqual(storeFlags.null_user, false);
    assert.strictEqual(storeFlags.empty_user, false);
    assert.strictEqual(storeFlags.gita_kitchen, true);
    assert.strictEqual(storeFlags.awi_dml, true);

    // 4b. _eng_valid_photo_path tidak boleh mengembalikan NULL ketika p_job NULL dan path cocok pola regex
    const [photoFlags] = await db.$queryRaw<Record<string, boolean | null>[]>`
      SELECT
        public._eng_valid_photo_path(
          '00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002/before-00000000-0000-4000-8000-000000000003.jpg',
          NULL::public.eng_jobs
        ) AS valid_regex_null_job,
        public._eng_valid_photo_path(
          'gdrive:00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002/AbCdEfGhIj1234',
          NULL::public.eng_jobs
        ) AS gdrive_null_job,
        public._eng_valid_photo_path(NULL, NULL::public.eng_jobs) AS null_path_null_job
    `;
    assert.strictEqual(photoFlags.valid_regex_null_job, false);
    assert.strictEqual(photoFlags.gdrive_null_job, false);
    assert.strictEqual(photoFlags.null_path_null_job, true);

    // 5. Akun approver resmi tetap true dan search_path terkunci pada seluruh helper 0137
    const [awiUser] = await db.$queryRaw<{ id: string; email: string }[]>`
      SELECT u.id::text AS id, lower(u.email) AS email
      FROM auth.users u
      JOIN public.profiles p ON p.id = u.id
      WHERE lower(u.email) = 'awi@sanghyang-analytics.local'
      LIMIT 1
    `;
    assert.ok(awiUser, "akun lokal awi wajib tersedia");
    const awiCanManage = await runAsUserRollback(awiUser, async (tx) => {
      const [row] = await tx.$queryRaw<{ ok: boolean | null }[]>`SELECT public._can_manage_dept_mr() AS ok`;
      return row.ok;
    });
    assert.strictEqual(awiCanManage, true);

    const searchPathRows = await db.$queryRaw<{ proname: string; proconfig: string[] | null }[]>`
      SELECT p.proname, p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN (
          '_can_manage_dept_mr',
          'eng_dept_mr_approved',
          'eng_dept_mr_arrived',
          '_can_read_requester_wo',
          '_can_read_mr',
          '_can_access_data_sheet_store',
          '_eng_access',
          '_eng_valid_photo_path',
          '_can_access_operational_data',
          '_is_finite_non_negative'
        )
      ORDER BY p.proname
    `;
    assert.equal(searchPathRows.length, 10);
    for (const r of searchPathRows) {
      assert.ok(
        Array.isArray(r.proconfig) && r.proconfig.some((c) => c === 'search_path=""' || c === "search_path="),
        `${r.proname} wajib mengunci set search_path = '' (aktual: ${JSON.stringify(r.proconfig)})`,
      );
    }

    // 6. Idempotensi: jalankan 0137 dua kali berturut-turut dalam transaksi rollback
    const stmts = splitSqlStatements(readFileSync(MIGRATION_0137, "utf8"));
    assert.ok(stmts.length >= 10);
    try {
      await db.$transaction(async (tx) => {
        for (let pass = 0; pass < 2; pass += 1) {
          for (const stmt of stmts) {
            await tx.$executeRawUnsafe(stmt);
          }
        }
        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }
  } finally {
    await db.$disconnect();
  }
});
