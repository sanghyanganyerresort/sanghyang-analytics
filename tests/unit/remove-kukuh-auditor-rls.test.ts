import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const ROLLBACK_SENTINEL = "TEST_ROLLBACK_SENTINEL";
const MIGRATION_DIR = join(process.cwd(), "supabase/migrations");

function hasExecutableSql(chunk: string): boolean {
  return chunk.split("\n").some((line) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !trimmed.startsWith("--");
  });
}

/** Memecah skrip SQL PostgreSQL menjadi pernyataan individual dengan menghormati string, komentar, dan blok dollar-quote. */
function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = "";
  let inSingle = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag: string | null = null;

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
      if (trimmed && hasExecutableSql(trimmed)) {
        out.push(trimmed);
      }
      buf = "";
      continue;
    }
    buf += ch;
  }

  const tail = buf.trim();
  if (tail && hasExecutableSql(tail)) {
    out.push(tail);
  }
  return out;
}

async function hasOperationalEngineeringSchema(): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`
      SELECT (
        to_regclass('public.profiles') IS NOT NULL
        AND to_regclass('public.eng_jobs') IS NOT NULL
        AND to_regclass('public.eng_material_requests') IS NOT NULL
        AND to_regclass('public.eng_user_access') IS NOT NULL
        AND to_regclass('public.user_password_escrow') IS NOT NULL
        AND to_regprocedure('public._can_edit_data_sheets(text)') IS NOT NULL
        AND to_regprocedure('public._can_access_settings(text)') IS NOT NULL
        AND to_regprocedure('public._can_read_all_mr()') IS NOT NULL
        AND to_regprocedure('public.eng_create_job(text, jsonb)') IS NOT NULL
        AND to_regprocedure('public.eng_create_dept_mr(jsonb)') IS NOT NULL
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
    if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) {
      throw err;
    }
  }
  return result;
}

test("Migrasi 0136 RLS, akun, dan constraint: username kukuh dan departemen AUDITOR benar-benar dihapus (dan fungsi 0135 tetap utuh)", async (t) => {
  if (!(await hasOperationalEngineeringSchema())) {
    t.skip("Skema operasional Engineering belum terpasang di DB uji ini.");
    return;
  }

  try {
    // 1. Helper _can_edit_data_sheets menolak kukuh tetapi tetap mengizinkan editor resmi,
    //    dan _can_access_settings tetap selaras dengan tier developer vs non-developer
    const [editFlags] = await db.$queryRaw<
      {
        kukuh: boolean;
        kukuh_upper: boolean;
        farras: boolean;
        demon: boolean;
        awi: boolean;
        trian: boolean;
        hera: boolean;
        set_farras: boolean;
        set_demon: boolean;
        set_awi: boolean;
        set_hera: boolean;
        set_gm: boolean;
        set_direksi: boolean;
      }[]
    >`
      SELECT
        public._can_edit_data_sheets('kukuh') AS kukuh,
        public._can_edit_data_sheets('Kukuh') AS kukuh_upper,
        public._can_edit_data_sheets('farras') AS farras,
        public._can_edit_data_sheets('demon') AS demon,
        public._can_edit_data_sheets('awi') AS awi,
        public._can_edit_data_sheets('trian') AS trian,
        public._can_edit_data_sheets('hera') AS hera,
        public._can_access_settings('farras') AS set_farras,
        public._can_access_settings('demon') AS set_demon,
        public._can_access_settings('awi') AS set_awi,
        public._can_access_settings('hera') AS set_hera,
        public._can_access_settings('gm') AS set_gm,
        public._can_access_settings('direksi') AS set_direksi
    `;
    assert.deepEqual(editFlags, {
      kukuh: false,
      kukuh_upper: false,
      farras: true,
      demon: true,
      awi: true,
      trian: true,
      hera: true,
      set_farras: true,
      set_demon: true,
      set_awi: false,
      set_hera: false,
      set_gm: false,
      set_direksi: false,
    });

    // 2. Akun kukuh tidak tersisa di auth.users, public.profiles, public.user_password_escrow, maupun public.eng_user_access
    const [counts] = await db.$queryRaw<
      { auth_cnt: number; escrow_cnt: number; eng_access_cnt: number; job_auditor_cnt: number; mr_auditor_cnt: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM auth.users WHERE lower(trim(email)) = 'kukuh@sanghyang-analytics.local') AS auth_cnt,
        (SELECT count(*)::int FROM public.user_password_escrow WHERE lower(trim(username)) = 'kukuh') AS escrow_cnt,
        (SELECT count(*)::int FROM public.eng_user_access WHERE lower(trim(username)) = 'kukuh') AS eng_access_cnt,
        (SELECT count(*)::int FROM public.eng_jobs WHERE department = 'AUDITOR') AS job_auditor_cnt,
        (SELECT count(*)::int FROM public.eng_material_requests WHERE department = 'AUDITOR') AS mr_auditor_cnt
    `;
    assert.deepEqual(counts, {
      auth_cnt: 0,
      escrow_cnt: 0,
      eng_access_cnt: 0,
      job_auditor_cnt: 0,
      mr_auditor_cnt: 0,
    });

    // 3. Tidak ada fungsi yang menyebut AUDITOR, dan hanya fungsi deny-guard fail-closed
    //    (yang secara eksplisit menolak 'kukuh') yang boleh menyebut literal 'kukuh'
    const allowedKukuhDenyGuardFns = new Set([
      "_canonical_app_username",
      "_default_department_label",
      "_can_access_data_sheet_store",
    ]);
    const auditorFns = await db.$queryRaw<{ proname: string }[]>`
      SELECT p.proname
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.prokind IN ('f', 'p')
        AND pg_get_functiondef(p.oid) ILIKE '%AUDITOR%'
    `;
    assert.deepEqual(auditorFns, [], "tidak boleh ada fungsi public yang masih menyebut AUDITOR");

    const kukuhFns = await db.$queryRaw<{ proname: string }[]>`
      SELECT p.proname
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.prokind IN ('f', 'p')
        AND pg_get_functiondef(p.oid) ILIKE '%kukuh%'
    `;
    const unexpectedKukuhFns = kukuhFns.filter((r) => !allowedKukuhDenyGuardFns.has(r.proname));
    assert.deepEqual(
      unexpectedKukuhFns,
      [],
      `tidak boleh ada fungsi pemberi hak/peran yang masih menyebut kukuh: ${JSON.stringify(unexpectedKukuhFns)}`,
    );
    const [kukuhGuardOut] = await db.$queryRaw<
      { canon: string | null; dept: string | null; store_hk: boolean; store_dml: boolean }[]
    >`
      SELECT
        public._canonical_app_username('kukuh@sanghyang-analytics.local') AS canon,
        public._default_department_label('kukuh') AS dept,
        public._can_access_data_sheet_store('kukuh', 'hk') AS store_hk,
        public._can_access_data_sheet_store('kukuh', 'dml') AS store_dml
    `;
    assert.deepEqual(kukuhGuardOut, { canon: null, dept: null, store_hk: false, store_dml: false });

    const leftoverConstraints = await db.$queryRaw<{ conname: string }[]>`
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'public'
        AND (pg_get_constraintdef(c.oid) ILIKE '%kukuh%' OR pg_get_constraintdef(c.oid) ILIKE '%AUDITOR%')
    `;
    assert.deepEqual(leftoverConstraints, [], "tidak boleh ada constraint public yang masih mengizinkan AUDITOR");

    const leftoverPolicies = await db.$queryRaw<{ tablename: string; policyname: string }[]>`
      SELECT tablename, policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND (
          coalesce(qual, '') ILIKE '%kukuh%'
          OR coalesce(with_check, '') ILIKE '%kukuh%'
          OR coalesce(qual, '') ILIKE '%AUDITOR%'
          OR coalesce(with_check, '') ILIKE '%AUDITOR%'
        )
    `;
    assert.deepEqual(leftoverPolicies, [], "tidak boleh ada policy RLS public yang masih menyebut kukuh atau AUDITOR");

    // 3b. Fungsi 0135_dept_mr_followup_actions tetap utuh dan tidak terpengaruh oleh 0136
    const fns0135 = await db.$queryRaw<{ proname: string }[]>`
      SELECT p.proname
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('_can_manage_dept_mr', 'eng_dept_mr_approved', 'eng_dept_mr_arrived')
      ORDER BY p.proname
    `;
    assert.deepEqual(
      fns0135.map((r) => r.proname),
      ["_can_manage_dept_mr", "eng_dept_mr_approved", "eng_dept_mr_arrived"],
      "ketiga fungsi 0135_dept_mr_followup_actions wajib tetap utuh setelah migrasi 0136",
    );

    // 4. Constraint eng_jobs dan eng_material_requests menolak insert langsung department='AUDITOR' (SQLSTATE 23514)
    const [prop] = await db.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM public.properties ORDER BY created_at LIMIT 1`;
    assert.ok(prop?.id, "public.properties lokal wajib tersedia");

    let jobConstraintBlocked = false;
    let mrConstraintBlocked = false;
    try {
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SAVEPOINT sp_job_auditor`;
        try {
          await tx.$executeRaw`
            INSERT INTO public.eng_jobs (
              property_id, kind, number, job_date, department, location, title, classification, status, created_by
            ) VALUES (
              ${prop.id}::uuid, 'wo', 'WO/TEST/AUDITOR/0136', current_date, 'AUDITOR', 'Ruang Uji', 'Uji tolak AUDITOR', 'normal', 'masuk', 'test'
            )
          `;
        } catch (err) {
          jobConstraintBlocked = /eng_jobs_department_check|23514/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_job_auditor`;
        }

        await tx.$executeRaw`SAVEPOINT sp_mr_auditor`;
        try {
          await tx.$executeRaw`
            INSERT INTO public.eng_material_requests (
              property_id, job_id, number, mr_date, requested_by, department, status, created_by
            ) VALUES (
              ${prop.id}::uuid, null, 'MR/TEST/AUDITOR/0136', current_date, 'test', 'AUDITOR', 'menunggu_acc', 'test'
            )
          `;
        } catch (err) {
          mrConstraintBlocked = /eng_mr_department_check|23514/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_mr_auditor`;
        }

        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) {
        throw err;
      }
    }
    assert.equal(jobConstraintBlocked, true, "eng_jobs_department_check wajib menolak department='AUDITOR'");
    assert.equal(mrConstraintBlocked, true, "eng_mr_department_check wajib menolak department='AUDITOR'");

    // 5. RPC eng_create_job & eng_create_dept_mr sebagai akun aktif menolak AUDITOR dan tetap menerima departemen resmi
    const actors = await db.$queryRaw<{ id: string; email: string }[]>`
      SELECT u.id::text AS id, lower(u.email) AS email
      FROM auth.users u
      JOIN public.profiles p ON p.id = u.id
      WHERE lower(u.email) IN ('awi@sanghyang-analytics.local', 'farras@sanghyang-analytics.local')
        AND p.property_id IS NOT NULL
      ORDER BY CASE WHEN lower(u.email) = 'awi@sanghyang-analytics.local' THEN 0 ELSE 1 END
      LIMIT 1
    `;
    const actor = actors[0];
    assert.ok(actor, "akun lokal awi atau farras wajib tersedia untuk uji RPC 0136");

    const rpcCheck = await runAsUserRollback(actor, async (tx) => {
      const [mrFlag] = await tx.$queryRaw<{ can_all_mr: boolean }[]>`SELECT public._can_read_all_mr() AS can_all_mr`;

      let woAuditorRejected = false;
      await tx.$executeRaw`SAVEPOINT sp_rpc_wo_auditor`;
      try {
        await tx.$executeRaw`
          SELECT public.eng_create_job(
            'wo',
            jsonb_build_object(
              'department', 'AUDITOR',
              'location', 'Ruang Uji',
              'title', 'WO Auditor harus ditolak',
              'classification', 'normal',
              'requestedBy', 'awi'
            )
          )
        `;
      } catch (err) {
        woAuditorRejected = /DEPARTMENT_REQUIRED/i.test(String(err));
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_rpc_wo_auditor`;
      }

      let mrAuditorRejected = false;
      await tx.$executeRaw`SAVEPOINT sp_rpc_mr_auditor`;
      try {
        await tx.$executeRaw`
          SELECT public.eng_create_dept_mr(
            jsonb_build_object(
              'department', 'AUDITOR',
              'requestedBy', 'awi',
              'location', 'Ruang Uji',
              'purpose', 'MR Auditor harus ditolak',
              'lines', jsonb_build_array(
                jsonb_build_object('description', 'Kertas A4', 'quantity', 1, 'unit', 'Rim')
              )
            )
          )
        `;
      } catch (err) {
        mrAuditorRejected = /DEPARTMENT_REQUIRED/i.test(String(err));
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_rpc_mr_auditor`;
      }

      // Departemen resmi & OTHER tetap berjalan normal
      const [woValid] = await tx.$queryRaw<{ res: { number: string } }[]>`
        SELECT public.eng_create_job(
          'wo',
          jsonb_build_object(
            'department', 'OTHER',
            'departmentOther', 'Audit Eksternal',
            'location', 'Ruang Uji',
            'title', 'WO departemen valid 0136',
            'classification', 'normal',
            'requestedBy', 'awi'
          )
        ) AS res
      `;
      const [mrValid] = await tx.$queryRaw<{ res: { number: string } }[]>`
        SELECT public.eng_create_dept_mr(
          jsonb_build_object(
            'department', 'ADMIN',
            'requestedBy', 'awi',
            'location', 'Kantor',
            'purpose', 'MR departemen valid 0136',
            'lines', jsonb_build_array(
              jsonb_build_object('description', 'Pulpen', 'quantity', 2, 'unit', 'Box')
            )
          )
        ) AS res
      `;

      return {
        canAllMr: mrFlag.can_all_mr,
        woAuditorRejected,
        mrAuditorRejected,
        woNumber: woValid?.res?.number ?? "",
        mrNumber: mrValid?.res?.number ?? "",
      };
    });

    assert.equal(rpcCheck.canAllMr, true, "akun aktif awi/farras tetap dapat membaca semua MR");
    assert.equal(rpcCheck.woAuditorRejected, true, "eng_create_job wajib menolak department='AUDITOR'");
    assert.equal(rpcCheck.mrAuditorRejected, true, "eng_create_dept_mr wajib menolak department='AUDITOR'");
    assert.match(rpcCheck.woNumber, /^WO\/\d{4}\/\d{2}\/\d+$/);
    assert.match(rpcCheck.mrNumber, /^MR\/\d{4}\/\d{2}\/\d+$/);

    // 6. Cabang RAB pada eng_create_job juga wajib menolak department='AUDITOR'
    const engActors = await db.$queryRaw<{ id: string; email: string }[]>`
      SELECT u.id::text AS id, lower(u.email) AS email
      FROM auth.users u
      JOIN public.profiles p ON p.id = u.id
      LEFT JOIN public.eng_user_access e
        ON e.property_id = p.property_id
       AND lower(e.username) = split_part(lower(u.email), '@', 1)
      WHERE p.property_id IS NOT NULL
        AND (p.role = 'admin' OR coalesce(e.can_engineer, false) = true)
      ORDER BY CASE WHEN lower(u.email) = 'farras@sanghyang-analytics.local' THEN 0 ELSE 1 END
      LIMIT 1
    `;
    const engActor = engActors[0];
    assert.ok(engActor, "akun lokal dengan hak engineer/admin wajib tersedia untuk uji RAB 0136");
    const rabAuditorRejected = await runAsUserRollback(engActor, async (tx) => {
      await tx.$executeRaw`SAVEPOINT sp_rpc_rab_auditor`;
      try {
        await tx.$executeRaw`
          SELECT public.eng_create_job(
            'rab',
            jsonb_build_object(
              'department', 'AUDITOR',
              'location', 'Ruang Uji',
              'title', 'RAB Auditor harus ditolak',
              'lines', jsonb_build_array(
                jsonb_build_object('section', 'A', 'description', 'Cat', 'volume', 1, 'unit', 'kaleng', 'unitPrice', 100000)
              )
            )
          )
        `;
        return false;
      } catch (err) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_rpc_rab_auditor`;
        return /DEPARTMENT_REQUIRED/i.test(String(err));
      }
    });
    assert.equal(rabAuditorRejected, true, "eng_create_job('rab', ...) wajib menolak department='AUDITOR'");

    // 7. Sesi JWT kukuh yang belum kedaluwarsa setelah penghapusan auth.users wajib terkunci penuh di RLS & RPC
    const staleKukuh = {
      id: "86662f5a-e1c5-461a-8df7-ad4b337d548b",
      email: "kukuh@sanghyang-analytics.local",
    };
    const staleCheck = await runAsUserRollback(staleKukuh, async (tx) => {
      const [flags] = await tx.$queryRaw<
        {
          prop_id: string | null;
          can_all_mr: boolean;
          can_wo: boolean;
          can_view: boolean;
          can_eng: boolean;
          jobs_cnt: number;
          mrs_cnt: number;
          pnl_cnt: number;
          meetings_cnt: number;
        }[]
      >`
        SELECT
          public.auth_property_id()::text AS prop_id,
          public._can_read_all_mr() AS can_all_mr,
          public._eng_access('create_wo') AS can_wo,
          public._eng_access('view') AS can_view,
          public._eng_access('engineer') AS can_eng,
          (SELECT count(*)::int FROM public.eng_jobs) AS jobs_cnt,
          (SELECT count(*)::int FROM public.eng_material_requests) AS mrs_cnt,
          (SELECT count(*)::int FROM public.vhp_pnl_entries) AS pnl_cnt,
          (SELECT count(*)::int FROM public.weekly_meetings) AS meetings_cnt
      `;

      let woBlocked = false;
      await tx.$executeRaw`SAVEPOINT sp_stale_wo`;
      try {
        await tx.$executeRaw`
          SELECT public.eng_create_job(
            'wo',
            jsonb_build_object(
              'department', 'ADMIN',
              'location', 'Kantor',
              'title', 'Sesi usang kukuh harus ditolak',
              'classification', 'normal',
              'requestedBy', 'kukuh'
            )
          )
        `;
      } catch (err) {
        woBlocked = /NO_PROPERTY|FORBIDDEN_ENG/i.test(String(err));
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_stale_wo`;
      }

      let mrBlocked = false;
      await tx.$executeRaw`SAVEPOINT sp_stale_mr`;
      try {
        await tx.$executeRaw`
          SELECT public.eng_create_dept_mr(
            jsonb_build_object(
              'department', 'ADMIN',
              'requestedBy', 'kukuh',
              'location', 'Kantor',
              'purpose', 'Sesi usang kukuh harus ditolak',
              'lines', jsonb_build_array(
                jsonb_build_object('description', 'Kertas', 'quantity', 1, 'unit', 'Rim')
              )
            )
          )
        `;
      } catch (err) {
        mrBlocked = /NO_PROPERTY|FORBIDDEN_ENG/i.test(String(err));
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_stale_mr`;
      }

      return { flags, woBlocked, mrBlocked };
    });
    assert.deepEqual(staleCheck.flags, {
      prop_id: null,
      can_all_mr: false,
      can_wo: false,
      can_view: false,
      can_eng: false,
      jobs_cnt: 0,
      mrs_cnt: 0,
      pnl_cnt: 0,
      meetings_cnt: 0,
    });
    assert.equal(staleCheck.woBlocked, true, "JWT usang kukuh wajib gagal membuat WO");
    assert.equal(staleCheck.mrBlocked, true, "JWT usang kukuh wajib gagal membuat MR");

    // 8. Replay penuh 0134 -> semai data kukuh/AUDITOR/FK weekly_meetings -> jalankan 0136 2x (idempoten, rollback di akhir)
    const sql0134Stmts = splitSqlStatements(readFileSync(join(MIGRATION_DIR, "0134_add_kukuh_auditor_access.sql"), "utf8"));
    const sql0136Stmts = splitSqlStatements(readFileSync(join(MIGRATION_DIR, "0136_remove_kukuh_auditor_access.sql"), "utf8"));
    let replayResult:
      | {
          authCnt: number;
          profileCnt: number;
          escrowCnt: number;
          engAccessCnt: number;
          wmCreatedBy: string | null;
          jobs: { number: string; department: string | null; department_other: string | null; version: number }[];
          mr: { number: string; department: string | null; department_other: string | null } | null;
        }
      | undefined;

    try {
      await db.$transaction(async (tx) => {
        for (const stmt of sql0134Stmts) {
          await tx.$executeRawUnsafe(stmt);
        }

        const seededUserId = "86662f5a-e1c5-461a-8df7-ad4b337d548b";
        await tx.$executeRaw`
          INSERT INTO auth.users (id, email, email_confirmed_at)
          VALUES (${seededUserId}::uuid, '  Kukuh@sanghyang-analytics.local  ', now())
        `;
        await tx.$executeRaw`
          INSERT INTO public.user_password_escrow (
            user_id, username, password_ciphertext, iv, auth_tag, updated_by
          ) VALUES (
            ${seededUserId}::uuid, 'kukuh', 'cipher-test', 'iv-test', 'tag-test', 'test'
          )
        `;
        await tx.$executeRaw`
          INSERT INTO public.eng_user_access (
            property_id, username, can_create_wo, can_engineer, can_view, updated_by
          ) VALUES (
            ${prop.id}::uuid, 'kukuh', true, true, true, 'test'
          )
          ON CONFLICT (property_id, username) DO UPDATE
          SET can_engineer = true, can_view = true
        `;
        const [wm] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.weekly_meetings (
            property_id, meeting_date, period_start, period_end, title,
            revenue_filename, purchase_filename, inventory_filename, created_by
          ) VALUES (
            ${prop.id}::uuid, '2026-12-23', '2026-12-23', '2026-12-23', 'Uji FK 0136',
            'rev.csv', 'pur.csv', 'inv.csv', ${seededUserId}::uuid
          )
          RETURNING id::text AS id
        `;
        await tx.$executeRaw`
          INSERT INTO public.eng_jobs (
            property_id, kind, number, job_date, department, department_other,
            location, title, classification, status, created_by
          ) VALUES
            (${prop.id}::uuid, 'wo', 'WO/TEST/0136/1', '2026-12-23', 'AUDITOR', null, 'Ruang Audit', 'WO Auditor kosong', 'normal', 'masuk', 'kukuh'),
            (${prop.id}::uuid, 'wo', 'WO/TEST/0136/2', '2026-12-23', 'AUDITOR', '  Audit Khusus  ', 'Ruang Audit', 'WO Auditor khusus', 'normal', 'masuk', 'kukuh')
        `;
        await tx.$executeRaw`
          INSERT INTO public.eng_material_requests (
            property_id, job_id, number, mr_date, requested_by, department, department_other, status, created_by
          ) VALUES (
            ${prop.id}::uuid, null, 'MR/TEST/0136/1', '2026-12-23', 'kukuh', 'AUDITOR', '   ', 'menunggu_acc', 'kukuh'
          )
        `;

        // Jalankan 0136 dua kali berturut-turut untuk memverifikasi keamanan FK, normalisasi historis, dan idempotensi
        for (let run = 0; run < 2; run += 1) {
          for (const stmt of sql0136Stmts) {
            await tx.$executeRawUnsafe(stmt);
          }
        }

        const [postCounts] = await tx.$queryRaw<
          { auth_cnt: number; profile_cnt: number; escrow_cnt: number; eng_access_cnt: number }[]
        >`
          SELECT
            (SELECT count(*)::int FROM auth.users WHERE id = ${seededUserId}::uuid OR lower(trim(email)) = 'kukuh@sanghyang-analytics.local') AS auth_cnt,
            (SELECT count(*)::int FROM public.profiles WHERE id = ${seededUserId}::uuid) AS profile_cnt,
            (SELECT count(*)::int FROM public.user_password_escrow WHERE user_id = ${seededUserId}::uuid OR lower(trim(username)) = 'kukuh') AS escrow_cnt,
            (SELECT count(*)::int FROM public.eng_user_access WHERE lower(trim(username)) = 'kukuh') AS eng_access_cnt
        `;
        const [wmAfter] = await tx.$queryRaw<{ created_by: string | null }[]>`
          SELECT created_by::text AS created_by FROM public.weekly_meetings WHERE id = ${wm.id}::uuid
        `;
        const jobsAfter = await tx.$queryRaw<
          { number: string; department: string | null; department_other: string | null; version: number }[]
        >`
          SELECT number, department, department_other, version
          FROM public.eng_jobs
          WHERE number IN ('WO/TEST/0136/1', 'WO/TEST/0136/2')
          ORDER BY number
        `;
        const [mrAfter] = await tx.$queryRaw<
          { number: string; department: string | null; department_other: string | null }[]
        >`
          SELECT number, department, department_other
          FROM public.eng_material_requests
          WHERE number = 'MR/TEST/0136/1'
        `;

        replayResult = {
          authCnt: postCounts.auth_cnt,
          profileCnt: postCounts.profile_cnt,
          escrowCnt: postCounts.escrow_cnt,
          engAccessCnt: postCounts.eng_access_cnt,
          wmCreatedBy: wmAfter?.created_by ?? null,
          jobs: jobsAfter,
          mr: mrAfter ?? null,
        };

        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) {
        throw err;
      }
    }

    assert.deepEqual(replayResult, {
      authCnt: 0,
      profileCnt: 0,
      escrowCnt: 0,
      engAccessCnt: 0,
      wmCreatedBy: null,
      jobs: [
        { number: "WO/TEST/0136/1", department: "OTHER", department_other: "Auditor", version: 2 },
        { number: "WO/TEST/0136/2", department: "OTHER", department_other: "Audit Khusus", version: 2 },
      ],
      mr: { number: "MR/TEST/0136/1", department: "OTHER", department_other: "Auditor" },
    });
  } finally {
    await db.$disconnect();
  }
});
