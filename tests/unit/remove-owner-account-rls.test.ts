import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const ROLLBACK_SENTINEL = "TEST_ROLLBACK_0141_SENTINEL";
const MIGRATION_FILE = join(
  process.cwd(),
  "supabase/migrations/0141_remove_owner_account_migrate_to_direksi.sql",
);

function hasExecutableSql(chunk: string): boolean {
  return chunk.split("\n").some((line) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !trimmed.startsWith("--");
  });
}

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

async function hasRequiredSchema(): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`
      SELECT (
        to_regclass('public.profiles') IS NOT NULL
        AND to_regclass('public.user_password_escrow') IS NOT NULL
        AND to_regclass('public.eng_user_access') IS NOT NULL
        AND to_regclass('public.weekly_meetings') IS NOT NULL
        AND to_regprocedure('public._is_dashboard_only_user(text)') IS NOT NULL
        AND to_regprocedure('public._is_readonly_user(text)') IS NOT NULL
        AND to_regprocedure('public._can_access_settings(text)') IS NOT NULL
      ) AS ok
    `;
    return Boolean(rows[0]?.ok);
  } catch {
    return false;
  }
}

test("Migrasi 0141 RLS, migrasi in-place owner -> direksi (Kasus 1), penghapusan duplikat (Kasus 2), anti-NULL, dan idempotensi", async (t) => {
  if (!(await hasRequiredSchema())) {
    t.skip("Skema operasional/RLS belum terpasang di DB uji ini.");
    return;
  }

  try {
    // 1. Keadaan langsung di DB lokal pasca-0141: owner bersih, direksi aktif & satu-satunya Direksi
    const [liveCounts] = await db.$queryRaw<
      {
        owner_auth: number;
        direksi_auth: number;
        owner_escrow: number;
        owner_eng: number;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM auth.users WHERE lower(trim(email)) = 'owner@sanghyang-analytics.local') AS owner_auth,
        (SELECT count(*)::int FROM auth.users WHERE lower(trim(email)) = 'direksi@sanghyang-analytics.local') AS direksi_auth,
        (SELECT count(*)::int FROM public.user_password_escrow WHERE lower(trim(username)) = 'owner') AS owner_escrow,
        (SELECT count(*)::int FROM public.eng_user_access WHERE lower(trim(username)) = 'owner') AS owner_eng
    `;
    assert.equal(liveCounts.owner_auth, 0, "owner@sanghyang-analytics.local wajib sudah tidak ada di auth.users");
    assert.equal(liveCounts.direksi_auth, 1, "direksi@sanghyang-analytics.local wajib aktif di auth.users");
    assert.equal(liveCounts.owner_escrow, 0, "user_password_escrow tidak boleh menyimpan baris owner");
    assert.equal(liveCounts.owner_eng, 0, "eng_user_access tidak boleh menyimpan baris owner");

    // 2. Helper boolean RLS anti-NULL, search_path = '', dan hak eksekusi anon/public dicabut
    const [flags] = await db.$queryRaw<Record<string, boolean | null>[]>`
      SELECT
        public._is_dashboard_only_user('direksi') AS do_direksi,
        public._is_dashboard_only_user('  DIREKSI ') AS do_direksi_upper,
        public._is_dashboard_only_user('owner') AS do_owner,
        public._is_dashboard_only_user('gm') AS do_gm,
        public._is_dashboard_only_user(NULL) AS do_null,
        public._is_readonly_user('gm') AS ro_gm,
        public._is_readonly_user('direksi') AS ro_direksi,
        public._is_readonly_user('owner') AS ro_owner,
        public._is_readonly_user(NULL) AS ro_null,
        public._can_access_settings('farras') AS set_farras,
        public._can_access_settings('demon') AS set_demon,
        public._can_access_settings('direksi') AS set_direksi,
        public._can_access_settings('gm') AS set_gm,
        public._can_access_settings('amy') AS set_amy,
        public._can_access_settings('awi') AS set_awi,
        public._can_access_settings('owner') AS set_owner,
        public._can_access_settings('attacker@gmail.com') AS set_ext_email,
        public._can_access_settings('11111111-1111-4111-8111-111111111111') AS set_uuid,
        public._can_access_settings(NULL) AS set_null,
        public._can_access_settings('') AS set_empty,
        has_function_privilege('anon', 'public._is_dashboard_only_user(text)', 'EXECUTE') AS anon_do,
        has_function_privilege('anon', 'public._is_readonly_user(text)', 'EXECUTE') AS anon_ro,
        has_function_privilege('anon', 'public._can_access_settings(text)', 'EXECUTE') AS anon_set,
        has_function_privilege('authenticated', 'public._is_dashboard_only_user(text)', 'EXECUTE') AS auth_do,
        has_function_privilege('authenticated', 'public._is_readonly_user(text)', 'EXECUTE') AS auth_ro,
        has_function_privilege('authenticated', 'public._can_access_settings(text)', 'EXECUTE') AS auth_set
    `;
    assert.deepEqual(flags, {
      do_direksi: true,
      do_direksi_upper: true,
      do_owner: false,
      do_gm: false,
      do_null: false,
      ro_gm: true,
      ro_direksi: true,
      ro_owner: false,
      ro_null: false,
      set_farras: true,
      set_demon: true,
      set_direksi: false,
      set_gm: false,
      set_amy: false,
      set_awi: false,
      set_owner: false,
      set_ext_email: false,
      set_uuid: false,
      set_null: false,
      set_empty: false,
      anon_do: false,
      anon_ro: false,
      anon_set: false,
      auth_do: true,
      auth_ro: true,
      auth_set: true,
    });

    const searchPathRows = await db.$queryRaw<{ proname: string; proconfig: string[] | null }[]>`
      SELECT p.proname, p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('_is_dashboard_only_user', '_is_readonly_user', '_can_access_settings')
      ORDER BY p.proname
    `;
    assert.equal(searchPathRows.length, 3);
    for (const row of searchPathRows) {
      assert.ok(
        Array.isArray(row.proconfig) && row.proconfig.some((c) => c === 'search_path=""' || c === "search_path="),
        `${row.proname} wajib mengunci search_path = ''`,
      );
    }

    // 3. Hanya fungsi guard fail-closed yang boleh menyebut literal 'owner' (untuk menolaknya);
    //    tidak ada fungsi pemberi hak/peran maupun policy RLS di schema public yang masih menyebut 'owner'
    const allowedDenyGuardFns = new Set([
      "_can_access_settings",
      "_can_access_data_sheet_store",
      "_canonical_app_username",
      "_default_department_label",
      "open_web_stock_months_batch",
      "upsert_web_stock_item",
    ]);
    const leftoverFns = await db.$queryRaw<{ proname: string }[]>`
      SELECT p.proname
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.prokind IN ('f', 'p')
        AND pg_get_functiondef(p.oid) ILIKE '%''owner''%'
    `;
    const unexpectedOwnerFns = leftoverFns.filter((r) => !allowedDenyGuardFns.has(r.proname));
    assert.deepEqual(
      unexpectedOwnerFns,
      [],
      `tidak boleh ada fungsi pemberi peran/hak yang menyebut literal 'owner': ${JSON.stringify(unexpectedOwnerFns)}`,
    );
    const [ownerGuardOut] = await db.$queryRaw<{ canon: string | null; dept: string | null; store: boolean }[]>`
      SELECT
        public._canonical_app_username('owner@sanghyang-analytics.local') AS canon,
        public._default_department_label('owner') AS dept,
        public._can_access_data_sheet_store('owner', 'hk') AS store
    `;
    assert.deepEqual(ownerGuardOut, { canon: null, dept: null, store: false });

    const leftoverPolicies = await db.$queryRaw<{ tablename: string; policyname: string }[]>`
      SELECT tablename, policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND (coalesce(qual, '') ILIKE '%''owner''%' OR coalesce(with_check, '') ILIKE '%''owner''%')
    `;
    assert.deepEqual(leftoverPolicies, [], "tidak boleh ada policy RLS public yang masih menyebut literal 'owner'");

    const stmts0141 = splitSqlStatements(readFileSync(MIGRATION_FILE, "utf8"));
    const [prop] = await db.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM public.properties ORDER BY created_at ASC LIMIT 1
    `;
    assert.ok(prop?.id, "public.properties lokal wajib tersedia");

    // 4. Replay Kasus 1 (rollback bersih): hanya owner@sanghyang-analytics.local ada + raw_user_meta_data + escrow + eng_user_access
    //    -> 0141 memigrasikan in-place ke direksi@sanghyang-analytics.local sambil mempertahankan UUID, email_confirmed_at, meta, & escrow, lalu idempoten 2x
    let case1Result:
      | {
          migratedEmail: string | null;
          emailConfirmed: boolean;
          metaEmail: string | null;
          metaKeep: string | null;
          preservedProfile: boolean;
          escrowUsername: string | null;
          escrowVersion: number | null;
          ownerEngLeft: number;
          ownerAuthLeft: number;
        }
      | undefined;

    try {
      await db.$transaction(async (tx) => {
        // Simulasikan kondisi sebelum 0141: kembalikan baris direksi ke owner@sanghyang-analytics.local + raw_user_meta_data ber-email lama
        const [curDireksi] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id
          FROM auth.users
          WHERE lower(trim(email)) = 'direksi@sanghyang-analytics.local'
          LIMIT 1
        `;
        assert.ok(curDireksi?.id);
        await tx.$executeRaw`
          UPDATE auth.users
          SET email = 'owner@sanghyang-analytics.local',
              email_confirmed_at = NULL,
              raw_user_meta_data = '{"email":"owner@sanghyang-analytics.local","note":"keep"}'::jsonb
          WHERE id = ${curDireksi.id}::uuid
        `;
        await tx.$executeRaw`
          DELETE FROM public.user_password_escrow WHERE lower(trim(username)) IN ('owner', 'direksi')
        `;
        await tx.$executeRaw`
          INSERT INTO public.user_password_escrow (
            user_id, username, password_ciphertext, iv, auth_tag, key_version, version, updated_by
          ) VALUES (
            ${curDireksi.id}::uuid, 'owner', 'cipher-case1', 'iv-case1', 'tag-case1', 1, 1, 'owner'
          )
        `;
        await tx.$executeRaw`
          INSERT INTO public.eng_user_access (
            property_id, username, can_create_wo, can_engineer, can_view, updated_by
          ) VALUES (
            ${prop.id}::uuid, 'owner', false, false, false, 'test'
          )
          ON CONFLICT (property_id, username) DO NOTHING
        `;

        // Jalankan 0141 dua kali berturut-turut untuk memverifikasi migrasi in-place & idempotensi
        for (let run = 0; run < 2; run += 1) {
          for (const stmt of stmts0141) {
            await tx.$executeRawUnsafe(stmt);
          }
        }

        const [afterUser] = await tx.$queryRaw<
          { email: string | null; email_confirmed: boolean; meta_email: string | null; meta_keep: string | null; has_profile: boolean }[]
        >`
          SELECT
            u.email,
            (u.email_confirmed_at IS NOT NULL) AS email_confirmed,
            u.raw_user_meta_data ->> 'email' AS meta_email,
            u.raw_user_meta_data ->> 'note' AS meta_keep,
            (p.id IS NOT NULL) AS has_profile
          FROM auth.users u
          LEFT JOIN public.profiles p ON p.id = u.id
          WHERE u.id = ${curDireksi.id}::uuid
        `;
        const [afterEscrow] = await tx.$queryRaw<{ username: string | null; version: number | null }[]>`
          SELECT username, version FROM public.user_password_escrow WHERE user_id = ${curDireksi.id}::uuid
        `;
        const [afterLeft] = await tx.$queryRaw<{ eng_cnt: number; auth_cnt: number }[]>`
          SELECT
            (SELECT count(*)::int FROM public.eng_user_access WHERE lower(trim(username)) = 'owner') AS eng_cnt,
            (SELECT count(*)::int FROM auth.users WHERE lower(trim(email)) = 'owner@sanghyang-analytics.local') AS auth_cnt
        `;

        case1Result = {
          migratedEmail: afterUser?.email ?? null,
          emailConfirmed: Boolean(afterUser?.email_confirmed),
          metaEmail: afterUser?.meta_email ?? null,
          metaKeep: afterUser?.meta_keep ?? null,
          preservedProfile: Boolean(afterUser?.has_profile),
          escrowUsername: afterEscrow?.username ?? null,
          escrowVersion: afterEscrow?.version ?? null,
          ownerEngLeft: afterLeft.eng_cnt,
          ownerAuthLeft: afterLeft.auth_cnt,
        };

        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }

    assert.deepEqual(case1Result, {
      migratedEmail: "direksi@sanghyang-analytics.local",
      emailConfirmed: true,
      metaEmail: "direksi@sanghyang-analytics.local",
      metaKeep: "keep",
      preservedProfile: true,
      escrowUsername: "direksi",
      escrowVersion: 2,
      ownerEngLeft: 0,
      ownerAuthLeft: 0,
    });

    // 5. Replay Kasus 2 (rollback bersih): direksi sudah ada DAN sisa owner juga ada (plus FK weekly_meetings.created_by)
    //    -> 0141 membersihkan owner tanpa menyentuh direksi, men-NULL-kan weekly_meetings.created_by, dan idempoten 2x
    let case2Result:
      | {
          ownerAuthLeft: number;
          direksiAuthLeft: number;
          ownerEscrowLeft: number;
          ownerEngLeft: number;
          wmCreatedBy: string | null;
        }
      | undefined;

    try {
      await db.$transaction(async (tx) => {
        const dupOwnerId = "88888888-8888-4888-8888-888888880141";
        await tx.$executeRaw`
          INSERT INTO auth.users (id, email, email_confirmed_at)
          VALUES (${dupOwnerId}::uuid, '  Owner@sanghyang-analytics.local  ', now())
        `;
        await tx.$executeRaw`
          INSERT INTO public.user_password_escrow (
            user_id, username, password_ciphertext, iv, auth_tag, updated_by
          ) VALUES (
            ${dupOwnerId}::uuid, 'owner', 'cipher-case2', 'iv-case2', 'tag-case2', 'test'
          )
        `;
        await tx.$executeRaw`
          INSERT INTO public.eng_user_access (
            property_id, username, can_create_wo, can_engineer, can_view, updated_by
          ) VALUES (
            ${prop.id}::uuid, 'owner', false, false, false, 'test'
          )
          ON CONFLICT (property_id, username) DO NOTHING
        `;
        const [wm] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.weekly_meetings (
            property_id, meeting_date, period_start, period_end, title,
            revenue_filename, purchase_filename, inventory_filename, created_by
          ) VALUES (
            ${prop.id}::uuid, '2026-12-28', '2026-12-28', '2026-12-28', 'Uji FK Kasus 2 0141',
            'rev.csv', 'pur.csv', 'inv.csv', ${dupOwnerId}::uuid
          )
          RETURNING id::text AS id
        `;

        for (let run = 0; run < 2; run += 1) {
          for (const stmt of stmts0141) {
            await tx.$executeRawUnsafe(stmt);
          }
        }

        const [counts] = await tx.$queryRaw<
          { owner_auth: number; direksi_auth: number; owner_escrow: number; owner_eng: number }[]
        >`
          SELECT
            (SELECT count(*)::int FROM auth.users WHERE id = ${dupOwnerId}::uuid OR lower(trim(email)) = 'owner@sanghyang-analytics.local') AS owner_auth,
            (SELECT count(*)::int FROM auth.users WHERE lower(trim(email)) = 'direksi@sanghyang-analytics.local') AS direksi_auth,
            (SELECT count(*)::int FROM public.user_password_escrow WHERE user_id = ${dupOwnerId}::uuid OR lower(trim(username)) = 'owner') AS owner_escrow,
            (SELECT count(*)::int FROM public.eng_user_access WHERE lower(trim(username)) = 'owner') AS owner_eng
        `;
        const [wmAfter] = await tx.$queryRaw<{ created_by: string | null }[]>`
          SELECT created_by::text AS created_by FROM public.weekly_meetings WHERE id = ${wm.id}::uuid
        `;

        case2Result = {
          ownerAuthLeft: counts.owner_auth,
          direksiAuthLeft: counts.direksi_auth,
          ownerEscrowLeft: counts.owner_escrow,
          ownerEngLeft: counts.owner_eng,
          wmCreatedBy: wmAfter?.created_by ?? null,
        };

        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }

    assert.deepEqual(case2Result, {
      ownerAuthLeft: 0,
      direksiAuthLeft: 1,
      ownerEscrowLeft: 0,
      ownerEngLeft: 0,
      wmCreatedBy: null,
    });
  } finally {
    await db.$disconnect();
  }
});
