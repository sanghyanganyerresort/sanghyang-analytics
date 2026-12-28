import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { ALL_DATA_SHEET_TABS } from "../../src/lib/auth/capabilities";

const db = new PrismaClient();
const ROLLBACK_SENTINEL = "TEST_ROLLBACK_SENTINEL";
const MIGRATION_0140 = join(process.cwd(), "supabase/migrations/0140_add_amy_data_sheets_all_in_access.sql");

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

async function hasMigration0140(): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`
      SELECT (to_regprocedure('public._is_strict_data_sheets_only_user(text)') IS NOT NULL) AS ok
    `;
    return Boolean(rows[0]?.ok);
  } catch {
    return false;
  }
}

async function impersonate(tx: TxClient, user: { id: string; email: string }): Promise<void> {
  const claimsJson = JSON.stringify({ sub: user.id, email: user.email, role: "authenticated" });
  await tx.$executeRaw`SET LOCAL ROLE authenticated`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${user.id}, true)`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claim.email', ${user.email}, true)`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claims', ${claimsJson}, true)`;
}

async function runAsUserRollback<T>(user: { id: string; email: string }, fn: (tx: TxClient) => Promise<T>): Promise<T> {
  let result!: T;
  try {
    await db.$transaction(async (tx) => {
      await impersonate(tx, user);
      result = await fn(tx);
      throw new Error(ROLLBACK_SENTINEL);
    });
  } catch (err) {
    if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
  }
  return result;
}

test("Migrasi 0140: akun amy mendapat akses penuh /data-sheets (identik awi) namun terisolasi ketat di RLS/RPC lain", async (t) => {
  if (!(await hasMigration0140())) {
    t.skip("Migrasi 0140 belum terpasang pada basis data uji ini.");
    return;
  }

  try {
    // 1. Akun lokal amy wajib ada dengan role staff & properti yang sama dengan awi
    const [amyUser] = await db.$queryRaw<{ id: string; email: string; role: string; property_id: string }[]>`
      SELECT u.id::text AS id, lower(u.email) AS email, p.role, p.property_id::text AS property_id
      FROM auth.users u
      JOIN public.profiles p ON p.id = u.id
      WHERE lower(trim(u.email)) = 'amy@sanghyang-analytics.local'
      LIMIT 1
    `;
    const [awiUser] = await db.$queryRaw<{ id: string; email: string; role: string; property_id: string }[]>`
      SELECT u.id::text AS id, lower(u.email) AS email, p.role, p.property_id::text AS property_id
      FROM auth.users u
      JOIN public.profiles p ON p.id = u.id
      WHERE lower(trim(u.email)) = 'awi@sanghyang-analytics.local'
      LIMIT 1
    `;
    assert.ok(amyUser, "akun lokal amy@sanghyang-analytics.local wajib tersedia");
    assert.ok(awiUser, "akun lokal awi@sanghyang-analytics.local wajib tersedia");
    assert.equal(amyUser.role, "staff");
    assert.equal(amyUser.property_id, awiUser.property_id);

    // 2. Uji helper boolean SQL untuk amy dan kasus batas (anti-NULL)
    const [helperFlags] = await db.$queryRaw<Record<string, boolean | null>[]>`
      SELECT
        public._is_strict_data_sheets_only_user('amy') AS strict_amy,
        public._is_strict_data_sheets_only_user('  AMY ') AS strict_amy_upper,
        public._is_strict_data_sheets_only_user('awi') AS strict_awi,
        public._is_strict_data_sheets_only_user('amy@gmail.com') AS strict_amy_ext,
        public._is_strict_data_sheets_only_user(NULL) AS strict_null,
        public._is_strict_data_sheets_only_user('') AS strict_empty,
        public._is_data_sheets_only_user('amy') AS simple_amy,
        public._can_edit_data_sheets('amy') AS edit_ds_amy,
        public._can_access_operational_data('amy') AS op_read_amy,
        public._can_mutate_operational_data('amy') AS op_mut_amy,
        public._can_access_settings('amy') AS settings_amy,
        public._can_access_marketing_schedule('amy') AS mkt_sched_view_amy,
        public._can_edit_marketing_schedule('amy') AS mkt_sched_edit_amy,
        public._can_access_data_sheet_store('amy', NULL) AS store_null_amy
    `;
    assert.strictEqual(helperFlags.strict_amy, true);
    assert.strictEqual(helperFlags.strict_amy_upper, true);
    assert.strictEqual(helperFlags.strict_awi, false);
    assert.strictEqual(helperFlags.strict_amy_ext, false);
    assert.strictEqual(helperFlags.strict_null, false);
    assert.strictEqual(helperFlags.strict_empty, false);
    assert.strictEqual(helperFlags.simple_amy, false);
    assert.strictEqual(helperFlags.edit_ds_amy, true);
    assert.strictEqual(helperFlags.op_read_amy, true);
    assert.strictEqual(helperFlags.op_mut_amy, false);
    assert.strictEqual(helperFlags.settings_amy, false);
    assert.strictEqual(helperFlags.mkt_sched_view_amy, false);
    assert.strictEqual(helperFlags.mkt_sched_edit_amy, false);
    assert.strictEqual(helperFlags.store_null_amy, false);

    // Seluruh 20 gudang + dml wajib true untuk amy
    for (const tab of ALL_DATA_SHEET_TABS) {
      const [row] = await db.$queryRaw<{ ok: boolean | null }[]>`
        SELECT public._can_access_data_sheet_store('amy', ${tab}) AS ok
      `;
      assert.strictEqual(row.ok, true, `amy harus bisa mengakses gudang/tab ${tab}`);
    }

    // 3. Uji impersonasi RLS nyata sebagai amy (termasuk saat role di profiles dinaikkan jadi admin sementara)
    let amyBlockedChecks = {
      engCreateWo: true,
      engView: true,
      engEngineer: true,
      engNull: true,
      readSelfWo: true,
      readAllMr: true,
      manageDeptMr: true,
      woRpcRejected: false,
      mrRpcRejected: false,
      mrApproveRejected: false,
      settingsRpcRejected: false,
      scheduleInsertRejected: false,
      waBookingRpcRejected: false,
      tiktokRpcRejected: false,
      scheduleRows: -1,
      pnlRows: -1,
      weeklyMeetingRows: -1,
      weeklySalesRows: -1,
      socialPromoRows: -1,
      engJobRows: -1,
      engMrRows: -1,
      engAccessRows: -1,
      outletTargetRows: -1,
      divisionBudgetRows: -1,
      propertySettingsRows: -1,
      roomTypesRows: -1,
    };

    try {
      await db.$transaction(async (tx) => {
        // Seed baris nyata di tabel non-/data-sheets agar assert 0 baris benar-benar menguji filter RLS (bukan tabel kosong)
        await tx.$executeRaw`
          INSERT INTO public.marketing_schedule_items (
            property_id, outlet_key, item_kind, title, start_date, end_date, status, created_by, updated_by
          ) VALUES (
            ${amyUser.property_id}::uuid, 'resort', 'promo', 'Uji Isolasi RLS Amy', '2026-12-28'::date, '2026-12-29'::date, 'planned', 'farras', 'farras'
          )
        `;
        await tx.$executeRaw`
          INSERT INTO public.eng_jobs (
            property_id, kind, number, job_date, department, location, title, classification, status, due_date, created_by
          ) VALUES (
            ${amyUser.property_id}::uuid, 'wo', 'WO-TEST-AMY-9999', '2026-12-28'::date, 'HK', 'Lobi', 'Uji Isolasi WO Amy', 'normal', 'masuk', '2026-12-31'::date, 'amy'
          )
        `;
        // Eskalasi defensif: bahkan jika kolom profiles.role = 'admin', semua gerbang amy wajib tetap tertutup
        await tx.$executeRaw`
          UPDATE public.profiles SET role = 'admin' WHERE id = ${amyUser.id}::uuid
        `;

        await impersonate(tx, amyUser);

        const [engFlags] = await tx.$queryRaw<Record<string, boolean | null>[]>`
          SELECT
            public._eng_access('create_wo') AS create_wo,
            public._eng_access('view') AS view_flag,
            public._eng_access('engineer') AS engineer_flag,
            public._eng_access(NULL) AS null_flag,
            public._can_read_requester_wo('amy') AS read_self_wo,
            public._can_read_all_mr() AS read_all_mr,
            public._can_manage_dept_mr() AS manage_dept_mr
        `;
        amyBlockedChecks.engCreateWo = Boolean(engFlags.create_wo);
        amyBlockedChecks.engView = Boolean(engFlags.view_flag);
        amyBlockedChecks.engEngineer = Boolean(engFlags.engineer_flag);
        amyBlockedChecks.engNull = Boolean(engFlags.null_flag);
        amyBlockedChecks.readSelfWo = Boolean(engFlags.read_self_wo);
        amyBlockedChecks.readAllMr = Boolean(engFlags.read_all_mr);
        amyBlockedChecks.manageDeptMr = Boolean(engFlags.manage_dept_mr);

        const [counts] = await tx.$queryRaw<Record<string, bigint>[]>`
          SELECT
            (SELECT count(*) FROM public.marketing_schedule_items) AS schedule_rows,
            (SELECT count(*) FROM public.vhp_pnl_entries) AS pnl_rows,
            (SELECT count(*) FROM public.weekly_meetings) AS weekly_meeting_rows,
            (SELECT count(*) FROM public.weekly_sales_lines) AS weekly_sales_rows,
            (SELECT count(*) FROM public.social_promo_events) AS social_promo_rows,
            (SELECT count(*) FROM public.eng_jobs) AS eng_job_rows,
            (SELECT count(*) FROM public.eng_material_requests) AS eng_mr_rows,
            (SELECT count(*) FROM public.eng_user_access) AS eng_access_rows,
            (SELECT count(*) FROM public.outlet_targets) AS outlet_target_rows,
            (SELECT count(*) FROM public.division_budgets) AS division_budget_rows,
            (SELECT count(*) FROM public.property_settings) AS property_settings_rows,
            (SELECT count(*) FROM public.room_types) AS room_types_rows
        `;
        amyBlockedChecks.scheduleRows = Number(counts.schedule_rows);
        amyBlockedChecks.pnlRows = Number(counts.pnl_rows);
        amyBlockedChecks.weeklyMeetingRows = Number(counts.weekly_meeting_rows);
        amyBlockedChecks.weeklySalesRows = Number(counts.weekly_sales_rows);
        amyBlockedChecks.socialPromoRows = Number(counts.social_promo_rows);
        amyBlockedChecks.engJobRows = Number(counts.eng_job_rows);
        amyBlockedChecks.engMrRows = Number(counts.eng_mr_rows);
        amyBlockedChecks.engAccessRows = Number(counts.eng_access_rows);
        amyBlockedChecks.outletTargetRows = Number(counts.outlet_target_rows);
        amyBlockedChecks.divisionBudgetRows = Number(counts.division_budget_rows);
        amyBlockedChecks.propertySettingsRows = Number(counts.property_settings_rows);
        amyBlockedChecks.roomTypesRows = Number(counts.room_types_rows);

        await tx.$executeRaw`SAVEPOINT sp_wo`;
        try {
          await tx.$executeRaw`
            SELECT public.eng_create_job(
              'wo',
              jsonb_build_object('department', 'HK', 'location', 'Lobi', 'title', 'Tes Ditolak', 'classification', 'normal')
            )
          `;
        } catch (err) {
          amyBlockedChecks.woRpcRejected = /FORBIDDEN_ENG/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_wo`;
        }

        await tx.$executeRaw`SAVEPOINT sp_mr`;
        try {
          await tx.$executeRaw`
            SELECT public.eng_create_dept_mr(
              jsonb_build_object(
                'department', 'HK',
                'requestedBy', 'amy',
                'lines', jsonb_build_array(jsonb_build_object('description', 'Sabun', 'quantity', 1, 'unit', 'pcs'))
              )
            )
          `;
        } catch (err) {
          amyBlockedChecks.mrRpcRejected = /FORBIDDEN_ENG/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_mr`;
        }

        await tx.$executeRaw`SAVEPOINT sp_mr_app`;
        try {
          await tx.$executeRaw`SELECT public.eng_dept_mr_approved('00000000-0000-4000-8000-000000000001'::uuid)`;
        } catch (err) {
          amyBlockedChecks.mrApproveRejected = /FORBIDDEN_ENG/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_mr_app`;
        }

        await tx.$executeRaw`SAVEPOINT sp_settings`;
        try {
          await tx.$executeRaw`SELECT public.save_outlet_targets(${amyUser.property_id}::uuid, '[]'::jsonb)`;
        } catch (err) {
          amyBlockedChecks.settingsRpcRejected = /FORBIDDEN_SETTINGS/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_settings`;
        }

        await tx.$executeRaw`SAVEPOINT sp_sched_ins`;
        try {
          await tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, status, created_by, updated_by
            ) VALUES (
              ${amyUser.property_id}::uuid, 'resort', 'promo', 'Ditolak Amy', '2026-12-28'::date, '2026-12-29'::date, 'planned', 'amy', 'amy'
            )
          `;
        } catch (err) {
          amyBlockedChecks.scheduleInsertRejected = /row-level security|42501/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_sched_ins`;
        }

        await tx.$executeRaw`SAVEPOINT sp_wa_rpc`;
        try {
          await tx.$executeRaw`SELECT public.replace_wa_bookings('[]'::jsonb)`;
        } catch (err) {
          amyBlockedChecks.waBookingRpcRejected = /FORBIDDEN_OPERATIONAL_ACCESS/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_wa_rpc`;
        }

        await tx.$executeRaw`SAVEPOINT sp_tt_rpc`;
        try {
          await tx.$executeRaw`SELECT public.upsert_tiktok_ads_report('[]'::jsonb, '[]'::jsonb)`;
        } catch (err) {
          amyBlockedChecks.tiktokRpcRejected = /FORBIDDEN_OPERATIONAL_ACCESS/i.test(String(err));
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_tt_rpc`;
        }

        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }

    assert.strictEqual(amyBlockedChecks.engCreateWo, false);
    assert.strictEqual(amyBlockedChecks.engView, false);
    assert.strictEqual(amyBlockedChecks.engEngineer, false);
    assert.strictEqual(amyBlockedChecks.engNull, false);
    assert.strictEqual(amyBlockedChecks.readSelfWo, false);
    assert.strictEqual(amyBlockedChecks.readAllMr, false);
    assert.strictEqual(amyBlockedChecks.manageDeptMr, false);
    assert.strictEqual(amyBlockedChecks.scheduleRows, 0);
    assert.strictEqual(amyBlockedChecks.pnlRows, 0);
    assert.strictEqual(amyBlockedChecks.weeklyMeetingRows, 0);
    assert.strictEqual(amyBlockedChecks.weeklySalesRows, 0);
    assert.strictEqual(amyBlockedChecks.socialPromoRows, 0);
    assert.strictEqual(amyBlockedChecks.engJobRows, 0);
    assert.strictEqual(amyBlockedChecks.engMrRows, 0);
    assert.strictEqual(amyBlockedChecks.engAccessRows, 0);
    assert.strictEqual(amyBlockedChecks.outletTargetRows, 0);
    assert.strictEqual(amyBlockedChecks.divisionBudgetRows, 0);
    assert.strictEqual(amyBlockedChecks.propertySettingsRows, 0);
    assert.strictEqual(amyBlockedChecks.roomTypesRows, 0);
    assert.strictEqual(amyBlockedChecks.woRpcRejected, true);
    assert.strictEqual(amyBlockedChecks.mrRpcRejected, true);
    assert.strictEqual(amyBlockedChecks.mrApproveRejected, true);
    assert.strictEqual(amyBlockedChecks.settingsRpcRejected, true);
    assert.strictEqual(amyBlockedChecks.scheduleInsertRejected, true);
    assert.strictEqual(amyBlockedChecks.waBookingRpcRejected, true);
    assert.strictEqual(amyBlockedChecks.tiktokRpcRejected, true);

    // 4. Bandingkan akses baca /data-sheets milik amy vs awi (harus identik untuk tabel DML/Master/POS/Stok)
    const countDataSheetsTables = async (tx: TxClient) => {
      const [row] = await tx.$queryRaw<Record<string, bigint>[]>`
        SELECT
          (SELECT count(*) FROM public.sheet_hk_items) AS hk_items,
          (SELECT count(*) FROM public.weekly_purchase_lines) AS purchase_lines,
          (SELECT count(*) FROM public.vhp_master_items) AS vhp_master,
          (SELECT count(*) FROM public.vhp_pos_articles) AS vhp_pos,
          (SELECT count(*) FROM public.vhp_recipes) AS vhp_recipes,
          (SELECT count(*) FROM public.vhp_cloud_sync_state) AS vhp_sync
      `;
      return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)]));
    };
    const [amyCounts, awiCounts] = await Promise.all([
      runAsUserRollback(amyUser, countDataSheetsTables),
      runAsUserRollback(awiUser, countDataSheetsTables),
    ]);
    assert.deepEqual(amyCounts, awiCounts, "visibilitas tabel /data-sheets milik amy harus identik dengan awi");

    // 5. eng_set_user_access oleh developer admin (farras) wajib memaksa seluruh hak Engineering amy = false
    const [farrasUser] = await db.$queryRaw<{ id: string; email: string }[]>`
      SELECT u.id::text AS id, lower(u.email) AS email
      FROM auth.users u
      JOIN public.profiles p ON p.id = u.id
      WHERE lower(trim(u.email)) = 'farras@sanghyang-analytics.local'
      LIMIT 1
    `;
    if (farrasUser) {
      const forcedRow = await runAsUserRollback(farrasUser, async (tx) => {
        await tx.$executeRaw`SELECT public.eng_set_user_access('amy', true, true, true)`;
        const [r] = await tx.$queryRaw<{ can_create_wo: boolean; can_engineer: boolean; can_view: boolean }[]>`
          SELECT can_create_wo, can_engineer, can_view
          FROM public.eng_user_access
          WHERE lower(trim(username)) = 'amy'
          LIMIT 1
        `;
        return r;
      });
      assert.deepEqual(forcedRow, { can_create_wo: false, can_engineer: false, can_view: false });
    }

    // 6. Semua fungsi yang diperbarui di 0140 wajib mengunci search_path = ''
    const searchPathRows = await db.$queryRaw<{ proname: string; proconfig: string[] | null }[]>`
      SELECT p.proname, p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN (
          '_is_strict_data_sheets_only_user',
          '_can_edit_data_sheets',
          '_can_access_settings',
          '_can_mutate_operational_data',
          '_eng_access',
          'eng_set_user_access',
          '_can_read_requester_wo',
          '_can_read_all_mr',
          '_can_manage_dept_mr',
          '_can_access_marketing_schedule',
          'replace_wa_bookings',
          'upsert_tiktok_ads_report'
        )
      ORDER BY p.proname
    `;
    assert.equal(searchPathRows.length, 12);
    for (const r of searchPathRows) {
      assert.ok(
        Array.isArray(r.proconfig) && r.proconfig.some((c) => c === 'search_path=""' || c === "search_path="),
        `${r.proname} wajib mengunci set search_path = '' (aktual: ${JSON.stringify(r.proconfig)})`,
      );
    }

    // 7. Idempotensi: jalankan 0140 dua kali berturut-turut dalam transaksi rollback
    const stmts = splitSqlStatements(readFileSync(MIGRATION_0140, "utf8"));
    assert.ok(stmts.length >= 25);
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
