import assert from "node:assert/strict";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

async function hasCoreTables(): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`
      SELECT (
        to_regclass('public.profiles') IS NOT NULL
        AND to_regclass('public.weekly_meetings') IS NOT NULL
        AND to_regclass('public.eng_jobs') IS NOT NULL
        AND to_regclass('public.sheet_hk_months') IS NOT NULL
        AND to_regprocedure('public._is_readonly_user(text)') IS NOT NULL
      ) AS ok
    `;
    return Boolean(rows[0]?.ok);
  } catch {
    return false;
  }
}

async function runAsUser<T>(
  user: { id: string; email: string },
  fn: (tx: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">) => Promise<T>,
): Promise<T> {
  return db.$transaction(async (tx) => {
    const claimsJson = JSON.stringify({ sub: user.id, email: user.email, role: "authenticated" });
    await tx.$executeRaw`SET LOCAL ROLE authenticated`;
    await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${user.id}, true)`;
    await tx.$executeRaw`SELECT set_config('request.jwt.claim.email', ${user.email}, true)`;
    await tx.$executeRaw`SELECT set_config('request.jwt.claims', ${claimsJson}, true)`;
    return fn(tx);
  });
}

test("Migrasi 0104 RLS & RPC: akun gm dan owner bebas baca seluruh modul termasuk Engineering, tetapi ditolak keras (42501) pada semua mutasi", async (t) => {
  if (!(await hasCoreTables())) {
    t.skip("Tabel operasional / migrasi 0104 belum terpasang di DB uji ini.");
    return;
  }

  const users = await db.$queryRaw<{ id: string; email: string; role: string; property_id: string | null }[]>`
    SELECT u.id::text AS id, lower(u.email) AS email, p.role, p.property_id::text AS property_id
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    WHERE lower(u.email) IN (
      'gm@sanghyang-analytics.local',
      'owner@sanghyang-analytics.local',
      'farras@sanghyang-analytics.local'
    )
  `;
  const gm = users.find((u) => u.email === "gm@sanghyang-analytics.local");
  const owner = users.find((u) => u.email === "owner@sanghyang-analytics.local");
  const farras = users.find((u) => u.email === "farras@sanghyang-analytics.local");

  assert.ok(gm?.property_id, "akun lokal gm@sanghyang-analytics.local wajib terdaftar dengan property_id");
  assert.ok(owner?.property_id, "akun lokal owner@sanghyang-analytics.local wajib terdaftar dengan property_id");
  assert.ok(farras?.property_id, "akun lokal farras@sanghyang-analytics.local wajib terdaftar");
  assert.notEqual(gm.role, "admin", "gm tidak boleh ber-role admin");
  assert.notEqual(owner.role, "admin", "owner tidak boleh ber-role admin");

  // 1. Helper SQL _is_readonly_user dan _can_mutate_operational_data
  const helperFlags = await db.$queryRaw<
    { gm_ro: boolean; owner_ro: boolean; direksi_ro: boolean; farras_ro: boolean; gm_mut: boolean; farras_mut: boolean }[]
  >`
    SELECT
      public._is_readonly_user('GM') AS gm_ro,
      public._is_readonly_user('Owner') AS owner_ro,
      public._is_readonly_user('Direksi') AS direksi_ro,
      public._is_readonly_user('farras') AS farras_ro,
      public._can_mutate_operational_data('gm') AS gm_mut,
      public._can_mutate_operational_data('farras') AS farras_mut
  `;
  assert.equal(helperFlags[0].gm_ro, true);
  assert.equal(helperFlags[0].owner_ro, true);
  assert.equal(helperFlags[0].direksi_ro, true);
  assert.equal(helperFlags[0].farras_ro, false);
  assert.equal(helperFlags[0].gm_mut, false);
  assert.equal(helperFlags[0].farras_mut, true);

  for (const roUser of [gm, owner]) {
    // 2. SELECT seluruh modul (VHP, Daily Inventory, Engineering, Marketing) berjalan normal tanpa 42501.
    const readCheck = await runAsUser(roUser, async (tx) => {
      const [meetings, sales, hk, dml, engJobs, wa, syncState, engFlags] = await Promise.all([
        tx.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.weekly_meetings`,
        tx.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.weekly_sales_lines`,
        tx.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.sheet_hk_months`,
        tx.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.sheet_dml_sheets`,
        tx.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.eng_jobs`,
        tx.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.wa_bookings`,
        tx.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.vhp_cloud_sync_state`,
        tx.$queryRaw<{ can_view: boolean; can_wo: boolean; can_eng: boolean }[]>`
          SELECT
            public._eng_access('view') AS can_view,
            public._eng_access('create_wo') AS can_wo,
            public._eng_access('engineer') AS can_eng
        `,
      ]);
      return {
        meetings: meetings[0].c,
        sales: sales[0].c,
        hk: hk[0].c,
        dml: dml[0].c,
        engJobs: engJobs[0].c,
        wa: wa[0].c,
        syncState: syncState[0].c,
        engFlags: engFlags[0],
      };
    });

    assert.ok(readCheck.meetings >= 0);
    assert.ok(readCheck.sales >= 0);
    assert.ok(readCheck.hk >= 0);
    assert.ok(readCheck.dml >= 0);
    assert.ok(readCheck.engJobs >= 0);
    assert.ok(readCheck.wa >= 0);
    assert.ok(readCheck.syncState >= 0);
    assert.equal(readCheck.engFlags.can_view, true, `${roUser.email} wajib punya _eng_access('view') = true`);
    assert.equal(readCheck.engFlags.can_wo, false, `${roUser.email} wajib punya _eng_access('create_wo') = false`);
    assert.equal(readCheck.engFlags.can_eng, false, `${roUser.email} wajib punya _eng_access('engineer') = false`);

    // 3. Direct mutasi pada weekly_meetings, wa_bookings, social_promo_events, dan sheet_hk_months wajib ditolak.
    await assert.rejects(
      () =>
        runAsUser(roUser, async (tx) => {
          await tx.$executeRaw`DELETE FROM public.weekly_meetings WHERE id = '00000000-0000-0000-0000-000000000000'::uuid`;
        }),
      /42501|baca-saja|permission denied|row-level security/i,
      `${roUser.email} wajib ditolak menghapus weekly_meetings`,
    );

    await assert.rejects(
      () =>
        runAsUser(roUser, async (tx) => {
          await tx.$executeRaw`DELETE FROM public.wa_bookings WHERE property_id = ${roUser.property_id}::uuid`;
        }),
      /42501|baca-saja|permission denied|row-level security/i,
      `${roUser.email} wajib ditolak menghapus wa_bookings`,
    );

    await assert.rejects(
      () =>
        runAsUser(roUser, async (tx) => {
          await tx.$queryRaw`SELECT public.replace_wa_bookings('[]'::jsonb)`;
        }),
      /42501|baca-saja|permission denied|row-level security/i,
      `${roUser.email} wajib ditolak memanggil replace_wa_bookings`,
    );

    await assert.rejects(
      () =>
        runAsUser(roUser, async (tx) => {
          await tx.$executeRaw`
            DELETE FROM public.social_promo_events WHERE property_id = ${roUser.property_id}::uuid
          `;
        }),
      /42501|baca-saja|permission denied|row-level security/i,
      `${roUser.email} wajib ditolak mengubah social_promo_events`,
    );

    // 4. RPC SECURITY DEFINER Daily Inventory (open_web_stock_month, create_web_dml_sheet) wajib ditolak trigger 42501.
    await assert.rejects(
      () =>
        runAsUser(roUser, async (tx) => {
          await tx.$queryRaw`SELECT public.open_web_stock_month('hk', '2026-12-01'::date, 'uji-readonly')`;
        }),
      /42501|baca-saja/i,
      `${roUser.email} wajib ditolak memanggil open_web_stock_month`,
    );

    await assert.rejects(
      () =>
        runAsUser(roUser, async (tx) => {
          await tx.$queryRaw`SELECT public.create_web_dml_sheet('2026-12-06'::date, NULL, false, 'uji-readonly')`;
        }),
      /42501|baca-saja/i,
      `${roUser.email} wajib ditolak memanggil create_web_dml_sheet`,
    );

    // 5. RPC Engineering eng_set_user_access wajib ditolak bagi akun read-only.
    await assert.rejects(
      () =>
        runAsUser(roUser, async (tx) => {
          await tx.$queryRaw`SELECT public.eng_set_user_access('gm', true, true, true)`;
        }),
      /FORBIDDEN_ENG|42501/i,
      `${roUser.email} wajib ditolak mengubah eng_user_access`,
    );
  }

  // 6. Bahkan saat admin farras mencoba menyalakan hak tulis Engineering untuk gm, DB memaksanya tetap read-only.
  await runAsUser(farras, async (tx) => {
    await tx.$executeRaw`SELECT public.eng_set_user_access('gm', true, true, false)`;
    const rows = await tx.$queryRaw<{ can_create_wo: boolean; can_engineer: boolean; can_view: boolean }[]>`
      SELECT can_create_wo, can_engineer, can_view
      FROM public.eng_user_access
      WHERE property_id = ${farras.property_id}::uuid AND username = 'gm'
    `;
    assert.equal(rows[0].can_create_wo, false, "gm wajib tetap terkunci can_create_wo = false");
    assert.equal(rows[0].can_engineer, false, "gm wajib tetap terkunci can_engineer = false");
    assert.equal(rows[0].can_view, true, "gm wajib tetap terkunci can_view = true");
  });

  // 7. Regresi: admin farras tetap memiliki akses Engineering penuh.
  const farrasEng = await runAsUser(farras, async (tx) => {
    const rows = await tx.$queryRaw<{ can_view: boolean; can_wo: boolean; can_eng: boolean }[]>`
      SELECT
        public._eng_access('view') AS can_view,
        public._eng_access('create_wo') AS can_wo,
        public._eng_access('engineer') AS can_eng
    `;
    return rows[0];
  });
  assert.deepEqual(farrasEng, { can_view: true, can_wo: true, can_eng: true });

  // 8. Migrasi 0116: 5 tabel arsip privat Marked VHP Report (vhp_report_*) WAJIB terkunci service_role-only
  //    (SELECT & mutasi oleh anon maupun authenticated — termasuk gm, owner, dan farras — wajib ditolak 42501).
  const has0116 = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT to_regclass('public.vhp_report_daily_archive') IS NOT NULL AS ok
  `;
  if (has0116[0]?.ok) {
    const privateTables = [
      "vhp_report_daily_archive",
      "vhp_report_gl_bs_accounts",
      "vhp_report_gl_bs_movements",
      "vhp_report_gl_vouchers",
      "vhp_report_master_snapshot",
    ];
    for (const tbl of privateTables) {
      await assert.rejects(
        () =>
          db.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL ROLE anon`;
            await tx.$queryRawUnsafe(`SELECT count(*) FROM public.${tbl}`);
          }),
        /42501|permission denied/i,
        `anon wajib ditolak membaca ${tbl}`,
      );
      for (const u of [gm, owner, farras]) {
        await assert.rejects(
          () =>
            runAsUser(u, async (tx) => {
              await tx.$queryRawUnsafe(`SELECT count(*) FROM public.${tbl}`);
            }),
          /42501|permission denied/i,
          `${u.email} (authenticated) wajib ditolak membaca langsung ${tbl}`,
        );
      }
    }
  }
});

test.after(async () => {
  await db.$disconnect();
});
