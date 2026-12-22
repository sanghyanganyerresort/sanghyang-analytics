import assert from "node:assert/strict";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const ROLLBACK_SENTINEL = "TEST_ROLLBACK_SENTINEL";

async function hasMigration0134(): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`
      SELECT (
        to_regclass('public.profiles') IS NOT NULL
        AND to_regclass('public.eng_jobs') IS NOT NULL
        AND to_regclass('public.eng_material_requests') IS NOT NULL
        AND to_regclass('public.eng_user_access') IS NOT NULL
        AND to_regprocedure('public._can_edit_data_sheets(text)') IS NOT NULL
        AND to_regprocedure('public._can_access_settings(text)') IS NOT NULL
        AND to_regprocedure('public._can_read_all_mr()') IS NOT NULL
        AND to_regprocedure('public.eng_create_dept_mr(jsonb)') IS NOT NULL
        AND public._can_edit_data_sheets('kukuh') = true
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

test("Migrasi 0134 RLS & RPC untuk akun Auditor (kukuh): akses operasional penuh tanpa Pengaturan admin, lihat semua WO/MR, dan departemen AUDITOR", async (t) => {
  if (!(await hasMigration0134())) {
    t.skip("Migrasi 0134 belum terpasang di DB uji ini.");
    return;
  }

  // 1. Verifikasi seluruh fungsi helper SQL
  const [flags] = await db.$queryRaw<
    {
      can_edit: boolean;
      can_settings: boolean;
      is_ro: boolean;
      is_dash_only: boolean;
      is_simple: boolean;
      can_op: boolean;
      can_hk: boolean;
      can_dml: boolean;
      can_eng_store: boolean;
    }[]
  >`
    SELECT
      public._can_edit_data_sheets('Kukuh') AS can_edit,
      public._can_access_settings('Kukuh') AS can_settings,
      public._is_readonly_user('Kukuh') AS is_ro,
      public._is_dashboard_only_user('Kukuh') AS is_dash_only,
      public._is_data_sheets_only_user('Kukuh') AS is_simple,
      public._can_access_operational_data('Kukuh') AS can_op,
      public._can_access_data_sheet_store('kukuh', 'hk') AS can_hk,
      public._can_access_data_sheet_store('kukuh', 'dml') AS can_dml,
      public._can_access_data_sheet_store('kukuh', 'eng') AS can_eng_store
  `;
  assert.deepEqual(flags, {
    can_edit: true,
    can_settings: false,
    is_ro: false,
    is_dash_only: false,
    is_simple: false,
    can_op: true,
    can_hk: true,
    can_dml: true,
    can_eng_store: true,
  });

  // 2. Verifikasi baris eng_user_access untuk kukuh
  const engRows = await db.$queryRaw<
    { can_create_wo: boolean; can_engineer: boolean; can_view: boolean }[]
  >`
    SELECT can_create_wo, can_engineer, can_view
    FROM public.eng_user_access
    WHERE username = 'kukuh'
  `;
  assert.ok(engRows.length > 0, "baris eng_user_access untuk kukuh wajib tersedia");
  for (const row of engRows) {
    assert.equal(row.can_create_wo, true);
    assert.equal(row.can_engineer, false);
    assert.equal(row.can_view, true);
  }

  // 3. Verifikasi eksekusi sebagai JWT authenticated kukuh@sanghyang-analytics.local
  const users = await db.$queryRaw<{ id: string; email: string; role: string; property_id: string | null }[]>`
    SELECT u.id::text AS id, lower(u.email) AS email, p.role, p.property_id::text AS property_id
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    WHERE lower(u.email) = 'kukuh@sanghyang-analytics.local'
  `;
  const kukuh = users[0];
  if (!kukuh?.property_id) {
    t.skip("Akun lokal kukuh@sanghyang-analytics.local belum tersedia di auth.users.");
    return;
  }
  assert.notEqual(kukuh.role, "admin", "kukuh wajib bukan admin di public.profiles");

  const sessionCheck = await runAsUserRollback(kukuh, async (tx) => {
    const [engFlags] = await tx.$queryRaw<
      { can_wo: boolean; can_view: boolean; can_eng: boolean; can_all_mr: boolean }[]
    >`
      SELECT
        public._eng_access('create_wo') AS can_wo,
        public._eng_access('view') AS can_view,
        public._eng_access('engineer') AS can_eng,
        public._can_read_all_mr() AS can_all_mr
    `;

    // Buat WO dan MR mandiri dengan departemen AUDITOR wajib berhasil (dibatalkan lewat rollback di akhir transaksi)
    const [woRes] = await tx.$queryRaw<{ res: { id: string; number: string } }[]>`
      SELECT public.eng_create_job(
        'wo',
        jsonb_build_object(
          'department', 'AUDITOR',
          'location', 'Ruang Audit',
          'title', 'Uji otomatis WO Auditor 0134',
          'classification', 'normal',
          'requestedBy', 'kukuh'
        )
      ) AS res
    `;
    const [mrRes] = await tx.$queryRaw<{ res: { id: string; number: string } }[]>`
      SELECT public.eng_create_dept_mr(
        jsonb_build_object(
          'department', 'AUDITOR',
          'requestedBy', 'kukuh',
          'location', 'Ruang Audit',
          'purpose', 'Uji otomatis MR Auditor 0134',
          'lines', jsonb_build_array(
            jsonb_build_object('description', 'Kertas Audit A4', 'quantity', 2, 'unit', 'Rim')
          )
        )
      ) AS res
    `;

    // Pengaturan admin wajib ditolak walaupun dipanggil langsung lewat RPC
    let engSetBlocked = false;
    await tx.$executeRaw`SAVEPOINT sp_eng_set`;
    try {
      await tx.$executeRaw`SELECT public.eng_set_user_access('awi', true, false, true)`;
    } catch (err) {
      engSetBlocked = /FORBIDDEN_ENG|42501/i.test(String(err));
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_eng_set`;
    }

    let settingsBlocked = false;
    await tx.$executeRaw`SAVEPOINT sp_prop_set`;
    try {
      await tx.$executeRaw`
        SELECT public.save_property_settings(
          ${kukuh.property_id}::uuid,
          '[{"key":"test_key","value":1,"version":0}]'::jsonb
        )
      `;
    } catch (err) {
      settingsBlocked = /FORBIDDEN_SETTINGS|42501/i.test(String(err));
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_prop_set`;
    }

    // Bacaan P&L eksekutif & tabel operasional wajib tidak ditolak RLS
    const [pnlRead] = await tx.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.vhp_pnl_entries`;

    return {
      engFlags,
      woNumber: woRes?.res?.number ?? "",
      mrNumber: mrRes?.res?.number ?? "",
      engSetBlocked,
      settingsBlocked,
      pnlCount: pnlRead.c,
    };
  });

  assert.deepEqual(sessionCheck.engFlags, {
    can_wo: true,
    can_view: true,
    can_eng: false,
    can_all_mr: true,
  });
  assert.match(sessionCheck.woNumber, /^WO\/\d{4}\/\d{2}\/\d+$/);
  assert.match(sessionCheck.mrNumber, /^MR\/\d{4}\/\d{2}\/\d+$/);
  assert.equal(sessionCheck.engSetBlocked, true, "eng_set_user_access wajib menolak kukuh");
  assert.equal(sessionCheck.settingsBlocked, true, "save_property_settings wajib menolak kukuh");
  assert.ok(sessionCheck.pnlCount >= 0);

  await db.$disconnect();
});
