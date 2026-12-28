import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { loadMarketingSchedulePayload } from "@/lib/marketing-schedule/loader";
import {
  ScheduleConflictError,
  ScheduleValidationError,
  adoptSocialScheduleItem,
  createScheduleItem,
  deleteScheduleItem,
  listAllSourceRefs,
  listScheduleItems,
  listScheduleItemsAndSourceRefs,
  rethrowMappedPgError,
  updateScheduleItem,
} from "@/lib/marketing-schedule/repository";
import { collectTrackedSocialPromos, syncSocialPromosToSchedule } from "@/lib/marketing-schedule/social-sync";
import type { ScheduleVhpTarget } from "@/lib/marketing-schedule/types";
import { queryVhpCampaignCatalog } from "@/lib/marketing-schedule/vhp-catalog";

const db = new PrismaClient();
const ROLLBACK_SENTINEL = "TEST_ROLLBACK_SENTINEL";
const MIGRATION_0138 = join(process.cwd(), "supabase/migrations/0138_marketing_schedule_gantt.sql");
const MIGRATION_0139 = join(process.cwd(), "supabase/migrations/0139_marketing_schedule_vhp_targets.sql");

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

async function hasMarketingScheduleSchema(): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`
      SELECT (
        to_regclass('public.marketing_schedule_items') IS NOT NULL
        AND to_regprocedure('public._can_access_marketing_schedule(text)') IS NOT NULL
        AND to_regprocedure('public._can_edit_marketing_schedule(text)') IS NOT NULL
      ) AS ok
    `;
    return Boolean(rows[0]?.ok);
  } catch {
    return false;
  }
}

async function ensureMigration0139Applied(): Promise<void> {
  const rows = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT (
      EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'marketing_schedule_items'
          AND column_name = 'vhp_targets'
      )
      AND EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'marketing_schedule_items_vhp_targets_check'
          AND conrelid = 'public.marketing_schedule_items'::regclass
      )
    ) AS ok
  `;
  if (rows[0]?.ok) return;
  const stmts = splitSqlStatements(readFileSync(MIGRATION_0139, "utf8"));
  await db.$transaction(async (tx) => {
    for (const stmt of stmts) {
      await tx.$executeRawUnsafe(stmt);
    }
  });
}

async function ensureUserInTx(
  tx: TxClient,
  username: string,
  propertyId: string,
  fallbackId: string,
): Promise<{ id: string; email: string }> {
  const email = `${username}@sanghyang-analytics.local`;
  const existing = await tx.$queryRaw<{ id: string; email: string }[]>`
    SELECT u.id::text AS id, lower(u.email) AS email
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    WHERE lower(u.email) = ${email}
    LIMIT 1
  `;
  if (existing.length > 0) return existing[0];

  await tx.$executeRaw`
    INSERT INTO auth.users (id, email, email_confirmed_at)
    VALUES (${fallbackId}::uuid, ${email}, now())
    ON CONFLICT (id) DO NOTHING
  `;
  await tx.$executeRaw`
    INSERT INTO public.profiles (id, role, property_id)
    VALUES (${fallbackId}::uuid, 'staff', ${propertyId}::uuid)
    ON CONFLICT (id) DO UPDATE SET property_id = excluded.property_id
  `;
  return { id: fallbackId, email };
}

async function impersonateUserInTx(tx: TxClient, user: { id: string; email: string }): Promise<void> {
  const claimsJson = JSON.stringify({ sub: user.id, email: user.email, role: "authenticated" });
  // Di PostgreSQL Docker lokal, schema auth belum memiliki GRANT USAGE ke authenticated (berbeda dengan Supabase produksi
  // tempat auth.uid() dapat dipanggil oleh trigger SECURITY INVOKER). Grant sementara ini selalu di-rollback bersama transaksi.
  await tx.$executeRaw`GRANT USAGE ON SCHEMA auth TO authenticated`;
  await tx.$executeRaw`SET LOCAL ROLE authenticated`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${user.id}, true)`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claim.email', ${user.email}, true)`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claims', ${claimsJson}, true)`;
}

async function expectSqlError(tx: TxClient, spName: string, fn: () => Promise<unknown>): Promise<string> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${spName}`);
  try {
    await fn();
  } catch (err) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${spName}`);
    return String(err);
  }
  await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${spName}`);
  assert.fail(`Kueri pada savepoint ${spName} seharusnya ditolak oleh PostgreSQL, tetapi malah berhasil.`);
}

test("Migrasi 0138: RLS, helper anti-NULL, trigger anti-siklus/kedalaman, dan paritas akses marketing_schedule_items", async (t) => {
  if (!(await hasMarketingScheduleSchema())) {
    t.skip("Skema 0138 marketing_schedule_items belum terpasang di DB uji ini.");
    return;
  }

  try {
    await ensureMigration0139Applied();
    const [prop] = await db.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM public.properties ORDER BY created_at ASC LIMIT 1
    `;
    assert.ok(prop?.id, "minimal satu properti wajib tersedia di DB lokal");
    const propertyId = prop.id;

    // 1. Verifikasi anti-NULL helper dan kunci search_path = ''
    const [helperFlags] = await db.$queryRaw<Record<string, boolean | null>[]>`
      SELECT
        public._can_access_marketing_schedule(NULL) AS acc_null,
        public._can_access_marketing_schedule('') AS acc_empty,
        public._can_access_marketing_schedule('   ') AS acc_blank,
        public._can_access_marketing_schedule('gm@gmail.com') AS acc_ext_email,
        public._can_access_marketing_schedule('11111111-1111-4111-8111-111111111111') AS acc_uuid,
        public._can_edit_marketing_schedule(NULL) AS edit_null,
        public._can_edit_marketing_schedule('') AS edit_empty,
        public._can_edit_marketing_schedule('   ') AS edit_blank,
        public._can_edit_marketing_schedule('gm@gmail.com') AS edit_ext_email,
        public._can_edit_marketing_schedule('11111111-1111-4111-8111-111111111111') AS edit_uuid,
        public._can_access_marketing_schedule('owner') AS acc_owner,
        public._can_access_marketing_schedule('direksi') AS acc_direksi,
        public._can_edit_marketing_schedule('owner') AS edit_owner,
        public._can_edit_marketing_schedule('direksi') AS edit_direksi,
        public._can_access_marketing_schedule('gm') AS acc_gm,
        public._can_edit_marketing_schedule('gm') AS edit_gm,
        public._can_access_marketing_schedule('farras') AS acc_farras,
        public._can_edit_marketing_schedule('farras') AS edit_farras,
        public._can_edit_marketing_schedule('gita') AS edit_gita,
        public._can_edit_marketing_schedule('fela') AS edit_fela
    `;
    assert.strictEqual(helperFlags.acc_null, false);
    assert.strictEqual(helperFlags.acc_empty, false);
    assert.strictEqual(helperFlags.acc_blank, false);
    assert.strictEqual(helperFlags.acc_ext_email, false);
    assert.strictEqual(helperFlags.acc_uuid, false);
    assert.strictEqual(helperFlags.edit_null, false);
    assert.strictEqual(helperFlags.edit_empty, false);
    assert.strictEqual(helperFlags.edit_blank, false);
    assert.strictEqual(helperFlags.edit_ext_email, false);
    assert.strictEqual(helperFlags.edit_uuid, false);
    assert.strictEqual(helperFlags.acc_owner, false);
    assert.strictEqual(helperFlags.acc_direksi, false);
    assert.strictEqual(helperFlags.edit_owner, false);
    assert.strictEqual(helperFlags.edit_direksi, false);
    assert.strictEqual(helperFlags.acc_gm, true);
    assert.strictEqual(helperFlags.edit_gm, false);
    assert.strictEqual(helperFlags.acc_farras, true);
    assert.strictEqual(helperFlags.edit_farras, true);
    assert.strictEqual(helperFlags.edit_gita, true);
    assert.strictEqual(helperFlags.edit_fela, true);

    const searchPathRows = await db.$queryRaw<{ proname: string; proconfig: string[] | null }[]>`
      SELECT p.proname, p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN (
          '_can_access_marketing_schedule',
          '_can_edit_marketing_schedule',
          '_validate_marketing_schedule_item'
        )
      ORDER BY p.proname
    `;
    assert.equal(searchPathRows.length, 3);
    for (const r of searchPathRows) {
      assert.ok(
        Array.isArray(r.proconfig) && r.proconfig.some((c) => c === 'search_path=""' || c === "search_path="),
        `${r.proname} wajib mengunci search_path = ''`,
      );
    }

    // 2. Uji CRUD penuh untuk semua akun operasional/departemen di dalam transaksi rollback
    const editableAccounts: Array<{ username: string; fallbackId: string; outlet: string }> = [
      { username: "farras", fallbackId: "99999999-9999-4999-8999-999999990101", outlet: "resort" },
      { username: "fadil", fallbackId: "99999999-9999-4999-8999-999999990102", outlet: "all-outlets" },
      { username: "devita", fallbackId: "99999999-9999-4999-8999-999999990103", outlet: "resort" },
      { username: "gita", fallbackId: "99999999-9999-4999-8999-999999990104", outlet: "dbistro" },
      { username: "rahadika", fallbackId: "99999999-9999-4999-8999-999999990105", outlet: "sunset-grill" },
      { username: "supomo", fallbackId: "99999999-9999-4999-8999-999999990106", outlet: "dbar" },
      { username: "fela", fallbackId: "99999999-9999-4999-8999-999999990107", outlet: "sport-recreation" },
    ];

    for (const acc of editableAccounts) {
      try {
        await db.$transaction(async (tx) => {
          const user = await ensureUserInTx(tx, acc.username, propertyId, acc.fallbackId);
          await impersonateUserInTx(tx, user);

          const [inserted] = await tx.$queryRaw<{ id: string; version: number }[]>`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, created_by, updated_by
            )
            VALUES (
              ${propertyId}::uuid, ${acc.outlet}, 'promo', ${`Uji CRUD ${acc.username}`},
              '2026-06-01'::date, '2026-06-10'::date, ${acc.username}, ${acc.username}
            )
            RETURNING id::text AS id, version
          `;
          assert.ok(inserted?.id, `${acc.username} harus bisa INSERT`);
          assert.strictEqual(inserted.version, 1);

          const selected = await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text AS id FROM public.marketing_schedule_items WHERE id = ${inserted.id}::uuid
          `;
          assert.equal(selected.length, 1, `${acc.username} harus bisa SELECT`);

          const [updated] = await tx.$queryRaw<{ title: string; version: number }[]>`
            UPDATE public.marketing_schedule_items
            SET title = ${`Uji Update ${acc.username}`}, version = version + 1, updated_by = ${acc.username}
            WHERE id = ${inserted.id}::uuid
            RETURNING title, version
          `;
          assert.strictEqual(updated.title, `Uji Update ${acc.username}`);
          assert.strictEqual(updated.version, 2);

          const deleted = await tx.$queryRaw<{ id: string }[]>`
            DELETE FROM public.marketing_schedule_items WHERE id = ${inserted.id}::uuid RETURNING id::text AS id
          `;
          assert.equal(deleted.length, 1, `${acc.username} harus bisa DELETE`);

          throw new Error(ROLLBACK_SENTINEL);
        });
      } catch (err) {
        if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
      }
    }

    // 3. Uji GM (bisa SELECT, ditolak INSERT/UPDATE/DELETE) serta owner & direksi (SELECT 0 baris, ditolak tulis)
    try {
      await db.$transaction(async (tx) => {
        const gmUser = await ensureUserInTx(tx, "gm", propertyId, "99999999-9999-4999-8999-999999990108");
        const ownerUser = await ensureUserInTx(tx, "owner", propertyId, "99999999-9999-4999-8999-999999990109");
        const direksiUser = await ensureUserInTx(tx, "direksi", propertyId, "99999999-9999-4999-8999-999999990110");

        // Sisipkan 1 baris seed sebagai superuser sebelum impersonasi
        const [seedRow] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, outlet_key, item_kind, title, start_date, end_date, created_by, updated_by
          )
          VALUES (
            ${propertyId}::uuid, 'resort', 'promo', 'Promo Uji GM & Direksi',
            '2026-08-01'::date, '2026-08-17'::date, 'farras', 'farras'
          )
          RETURNING id::text AS id
        `;

        // 3a. GM: boleh SELECT, namun INSERT/UPDATE/DELETE ditolak RLS & trg_block_readonly_write
        await impersonateUserInTx(tx, gmUser);
        const gmRows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM public.marketing_schedule_items WHERE id = ${seedRow.id}::uuid
        `;
        assert.equal(gmRows.length, 1, "gm wajib dapat membaca jadwal marketing");

        const gmInsErr = await expectSqlError(tx, "sp_gm_ins", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date
            ) VALUES (${propertyId}::uuid, 'resort', 'promo', 'GM Insert', '2026-08-01'::date, '2026-08-02'::date)
          `,
        );
        assert.match(gmInsErr, /baca-saja|row-level security/i, `gm INSERT wajib ditolak RLS/trigger (aktual: ${gmInsErr})`);

        const gmUpdErr = await expectSqlError(tx, "sp_gm_upd", () =>
          tx.$executeRaw`
            UPDATE public.marketing_schedule_items
            SET title = 'GM Update', vhp_targets = '[]'::jsonb
            WHERE id = ${seedRow.id}::uuid
          `,
        );
        assert.match(gmUpdErr, /baca-saja|row-level security/i, `gm UPDATE wajib ditolak RLS/trigger (aktual: ${gmUpdErr})`);

        const gmDelErr = await expectSqlError(tx, "sp_gm_del", () =>
          tx.$executeRaw`
            DELETE FROM public.marketing_schedule_items WHERE id = ${seedRow.id}::uuid
          `,
        );
        assert.match(gmDelErr, /baca-saja|row-level security/i, `gm DELETE wajib ditolak RLS/trigger (aktual: ${gmDelErr})`);

        // Reset role ke pembuat transaksi sebelum impersonasi akun berikutnya
        await tx.$executeRaw`RESET ROLE`;

        // 3b. owner dan direksi: SELECT = 0 baris dan INSERT/UPDATE/DELETE ditolak
        for (const [label, user] of [
          ["owner", ownerUser],
          ["direksi", direksiUser],
        ] as const) {
          await impersonateUserInTx(tx, user);
          const rows = await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text AS id FROM public.marketing_schedule_items
          `;
          assert.equal(rows.length, 0, `${label} wajib menerima 0 baris saat SELECT marketing_schedule_items`);

          const insErr = await expectSqlError(tx, `sp_${label}_ins`, () =>
            tx.$executeRaw`
              INSERT INTO public.marketing_schedule_items (
                property_id, outlet_key, item_kind, title, start_date, end_date
              ) VALUES (${propertyId}::uuid, 'resort', 'promo', 'Blocked', '2026-08-01'::date, '2026-08-02'::date)
            `,
          );
          assert.match(insErr, /baca-saja|row-level security/i, `${label} INSERT wajib ditolak RLS/trigger`);

          const updErr = await expectSqlError(tx, `sp_${label}_upd`, () =>
            tx.$executeRaw`
              UPDATE public.marketing_schedule_items SET title = 'Blocked' WHERE id = ${seedRow.id}::uuid
            `,
          );
          assert.match(updErr, /baca-saja|row-level security/i, `${label} UPDATE wajib ditolak RLS/trigger`);

          const delErr = await expectSqlError(tx, `sp_${label}_del`, () =>
            tx.$executeRaw`
              DELETE FROM public.marketing_schedule_items WHERE id = ${seedRow.id}::uuid
            `,
          );
          assert.match(delErr, /baca-saja|row-level security/i, `${label} DELETE wajib ditolak RLS/trigger`);
          await tx.$executeRaw`RESET ROLE`;
        }

        // 3c. Peran anon ditolak mutlak
        await tx.$executeRaw`SET LOCAL ROLE anon`;
        const anonErr = await expectSqlError(tx, "sp_anon_sel", () =>
          tx.$queryRaw`SELECT id::text AS id FROM public.marketing_schedule_items LIMIT 1`,
        );
        assert.match(anonErr, /permission denied|42501/i, "peran anon wajib ditolak SELECT marketing_schedule_items");
        await tx.$executeRaw`RESET ROLE`;

        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }

    // 4. Uji trigger & constraint integritas: end_date < start_date, self-parent, siklus A -> B -> A, kedalaman > 4, duplikat source_ref
    try {
      await db.$transaction(async (tx) => {
        // 4a. end_date < start_date ditolak
        const dateErr = await expectSqlError(tx, "sp_bad_date", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date
            ) VALUES (${propertyId}::uuid, 'resort', 'promo', 'Tanggal Terbalik', '2026-09-10'::date, '2026-09-01'::date)
          `,
        );
        assert.match(dateErr, /marketing_schedule_date_order_chk|23514/i);

        // Buat rantai 4 tingkat sah: L1 -> L2 -> L3 -> L4
        const [l1] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, outlet_key, item_kind, title, start_date, end_date, source_ref
          ) VALUES (${propertyId}::uuid, 'resort', 'program', 'Level 1', '2026-10-01'::date, '2026-10-31'::date, 'test:ref:unique-1')
          RETURNING id::text AS id
        `;
        const [l2] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, parent_id, outlet_key, item_kind, title, start_date, end_date
          ) VALUES (${propertyId}::uuid, ${l1.id}::uuid, 'resort', 'promo', 'Level 2', '2026-10-01'::date, '2026-10-20'::date)
          RETURNING id::text AS id
        `;
        const [l3] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, parent_id, outlet_key, item_kind, title, start_date, end_date
          ) VALUES (${propertyId}::uuid, ${l2.id}::uuid, 'resort', 'task', 'Level 3', '2026-10-01'::date, '2026-10-10'::date)
          RETURNING id::text AS id
        `;
        const [l4] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, parent_id, outlet_key, item_kind, title, start_date, end_date
          ) VALUES (${propertyId}::uuid, ${l3.id}::uuid, 'resort', 'task', 'Level 4', '2026-10-01'::date, '2026-10-05'::date)
          RETURNING id::text AS id
        `;

        // 4b. Self-parent ditolak
        const selfErr = await expectSqlError(tx, "sp_self_parent", () =>
          tx.$executeRaw`
            UPDATE public.marketing_schedule_items SET parent_id = ${l1.id}::uuid WHERE id = ${l1.id}::uuid
          `,
        );
        assert.match(selfErr, /marketing_schedule_no_self_parent_chk|23514/i);

        // 4c. Siklus L1 -> L2 -> L1 ditolak
        const cycleErr = await expectSqlError(tx, "sp_cycle", () =>
          tx.$executeRaw`
            UPDATE public.marketing_schedule_items SET parent_id = ${l2.id}::uuid WHERE id = ${l1.id}::uuid
          `,
        );
        assert.match(cycleErr, /siklus|loop|23514/i);

        // 4d. Kedalaman > 4 (menambah Level 5 di bawah Level 4) ditolak
        const depthErr = await expectSqlError(tx, "sp_depth5", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, parent_id, outlet_key, item_kind, title, start_date, end_date
            ) VALUES (${propertyId}::uuid, ${l4.id}::uuid, 'resort', 'task', 'Level 5', '2026-10-01'::date, '2026-10-02'::date)
          `,
        );
        assert.match(depthErr, /maksimal 4 tingkat|23514/i);

        // 4e. Duplikat (property_id, source_ref) ditolak
        const dupErr = await expectSqlError(tx, "sp_dup_ref", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, source_ref
            ) VALUES (${propertyId}::uuid, 'resort', 'promo', 'Duplikat Ref', '2026-10-01'::date, '2026-10-05'::date, 'test:ref:unique-1')
          `,
        );
        assert.match(dupErr, /uq_marketing_schedule_prop_source_ref|23505/i);

        // 4f. CHECK source_url: URL Instagram nyata (bebas bug regex DUPMAX) berhasil, javascript: & >1024 karakter ditolak
        const igUrl = "https://www.instagram.com/sanghyangresort/p/DUCcsglD_6O/";
        const [igRow] = await tx.$queryRaw<{ id: string; source_url: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, outlet_key, item_kind, title, start_date, end_date, source_url
          ) VALUES (
            ${propertyId}::uuid, 'resort', 'promo', 'Uji URL IG Nyata',
            '2026-10-01'::date, '2026-10-05'::date, ${igUrl}
          )
          RETURNING id::text AS id, source_url
        `;
        assert.strictEqual(igRow.source_url, igUrl, "URL Instagram nyata wajib lolos CHECK source_url");

        const jsUrlErr = await expectSqlError(tx, "sp_bad_url_js", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, source_url
            ) VALUES (
              ${propertyId}::uuid, 'resort', 'promo', 'Uji JS URL',
              '2026-10-01'::date, '2026-10-05'::date, 'javascript:alert(1)'
            )
          `,
        );
        assert.match(jsUrlErr, /marketing_schedule_items_source_url_check|23514/i);

        const localhostUrlErr = await expectSqlError(tx, "sp_bad_url_localhost", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, source_url
            ) VALUES (
              ${propertyId}::uuid, 'resort', 'promo', 'Uji Localhost URL',
              '2026-10-01'::date, '2026-10-05'::date, 'http://localhost:3001/admin'
            )
          `,
        );
        assert.match(localhostUrlErr, /marketing_schedule_items_source_url_check|23514/i);

        const userinfoUrlErr = await expectSqlError(tx, "sp_bad_url_userinfo", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, source_url
            ) VALUES (
              ${propertyId}::uuid, 'resort', 'promo', 'Uji Userinfo URL',
              '2026-10-01'::date, '2026-10-05'::date, 'https://user:pass@example.com/'
            )
          `,
        );
        assert.match(userinfoUrlErr, /marketing_schedule_items_source_url_check|23514/i);

        const overlongUrl = `https://sanghyang.com/${"a".repeat(1010)}`;
        assert.ok(overlongUrl.length > 1024);
        const longUrlErr = await expectSqlError(tx, "sp_bad_url_long", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, source_url
            ) VALUES (
              ${propertyId}::uuid, 'resort', 'promo', 'Uji URL Terlalu Panjang',
              '2026-10-01'::date, '2026-10-05'::date, ${overlongUrl}
            )
          `,
        );
        assert.match(longUrlErr, /marketing_schedule_items_source_url_check|23514/i);

        // 4g. Siklus depends_on_id (A -> B -> A) ditolak trigger 23514
        const [depA] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, outlet_key, item_kind, title, start_date, end_date
          ) VALUES (${propertyId}::uuid, 'resort', 'task', 'Dep A', '2026-10-01'::date, '2026-10-02'::date)
          RETURNING id::text AS id
        `;
        const [depB] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, depends_on_id, outlet_key, item_kind, title, start_date, end_date
          ) VALUES (${propertyId}::uuid, ${depA.id}::uuid, 'resort', 'task', 'Dep B', '2026-10-03'::date, '2026-10-04'::date)
          RETURNING id::text AS id
        `;
        const depCycleErr = await expectSqlError(tx, "sp_dep_cycle", () =>
          tx.$executeRaw`
            UPDATE public.marketing_schedule_items
            SET depends_on_id = ${depB.id}::uuid
            WHERE id = ${depA.id}::uuid
          `,
        );
        assert.match(depCycleErr, /ketergantungan.*siklus|loop|23514/i);

        // 4h. CHECK campaign_category: menerima '' & 16 kode kanonis, menolak nilai di luar daftar
        const [catOk] = await tx.$queryRaw<{ id: string; campaign_category: string }[]>`
          INSERT INTO public.marketing_schedule_items (
            property_id, outlet_key, item_kind, campaign_category, title, start_date, end_date
          ) VALUES (
            ${propertyId}::uuid, 'sunset-grill', 'promo', 'potongan_harga',
            'Uji Kategori Kanonis', '2026-10-01'::date, '2026-10-05'::date
          )
          RETURNING id::text AS id, campaign_category
        `;
        assert.strictEqual(catOk.campaign_category, "potongan_harga");

        const badCatErr = await expectSqlError(tx, "sp_bad_campaign_cat", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, campaign_category, title, start_date, end_date
            ) VALUES (
              ${propertyId}::uuid, 'sunset-grill', 'promo', 'kategori_liar',
              'Uji Kategori Invalid', '2026-10-01'::date, '2026-10-05'::date
            )
          `,
        );
        assert.match(badCatErr, /marketing_schedule_items_campaign_category_check|23514/i);

        // 4i. CHECK vhp_targets (0139): tolak non-array dan array > 30 elemen (PG 23514)
        const nonArrayTargetsErr = await expectSqlError(tx, "sp_bad_vhp_targets_obj", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, vhp_targets
            ) VALUES (
              ${propertyId}::uuid, 'resort', 'promo', 'Uji Non-Array VHP Targets',
              '2026-10-01'::date, '2026-10-05'::date, '{"refKey":"room_cat:6:SRD"}'::jsonb
            )
          `,
        );
        assert.match(nonArrayTargetsErr, /marketing_schedule_items_vhp_targets_check|23514/i);

        const over30TargetsJson = JSON.stringify(
          Array.from({ length: 31 }, (_, i) => ({
            refKey: `pos:4:${i + 1}`,
            targetKind: "pos_menu",
            outletKey: "sunset-grill",
            code: `#${i + 1}`,
            name: `Menu ${i + 1}`,
            deptNo: 4,
            deptName: "Sunset Grill",
            subgroupName: "SEAFOOD",
            unitPrice: 50000,
          })),
        );
        const over30TargetsErr = await expectSqlError(tx, "sp_bad_vhp_targets_len", () =>
          tx.$executeRaw`
            INSERT INTO public.marketing_schedule_items (
              property_id, outlet_key, item_kind, title, start_date, end_date, vhp_targets
            ) VALUES (
              ${propertyId}::uuid, 'sunset-grill', 'promo', 'Uji 31 VHP Targets',
              '2026-10-01'::date, '2026-10-05'::date, ${over30TargetsJson}::jsonb
            )
          `,
        );
        assert.match(over30TargetsErr, /marketing_schedule_items_vhp_targets_check|23514/i);

        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }

    // 5. Uji integrasi nyata repository + social-sync + loader di PostgreSQL lokal (rollback penuh tanpa residu)
    try {
      await db.$transaction(
        async (tx) => {
          // 5a. createScheduleItem -> updateScheduleItem (OCC) -> tambah anak (bump versi induk -> delete stale 409)
          const { item: parent1 } = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: null,
              outletKey: "sunset-grill",
              itemKind: "program",
              campaignCategory: "paket_bundling",
              title: "Program Integrasi Nyata 1",
              description: "Uji OCC & parent bump",
              startDate: "2026-07-01",
              endDate: "2026-07-31",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "farras",
            tx,
          );
          assert.strictEqual(parent1.version, 1);
          assert.strictEqual(parent1.campaignCategory, "paket_bundling");

          const parent1v2 = await updateScheduleItem(
            propertyId,
            parent1.id,
            { version: 1, title: "Program Integrasi Nyata 1 (Revisi)" },
            "farras",
            tx,
          );
          assert.strictEqual(parent1v2.version, 2);
          assert.strictEqual(parent1v2.campaignCategory, "paket_bundling", "PATCH parsial tidak boleh menghapus campaignCategory");

          // OCC mismatch pada updateScheduleItem (versi basi v1 -> 409)
          await assert.rejects(
            () => updateScheduleItem(propertyId, parent1.id, { version: 1, title: "Basi" }, "farras", tx),
            (err: unknown) => err instanceof ScheduleConflictError && err.status === 409,
          );

          // Menambah anak menaikkan versi induk v2 -> v3 sehingga delete memakai v2 ditolak 409
          const { item: child1 } = await createScheduleItem(
            propertyId,
            {
              parentId: parent1.id,
              dependsOnId: null,
              outletKey: "sunset-grill",
              itemKind: "task",
              title: "Sub-tugas Banner",
              description: "",
              startDate: "2026-07-01",
              endDate: "2026-07-05",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 1,
            },
            "fadil",
            tx,
          );
          assert.strictEqual(child1.parentId, parent1.id);

          await assert.rejects(
            () => deleteScheduleItem(propertyId, parent1.id, 2, "farras", tx),
            (err: unknown) => err instanceof ScheduleConflictError && err.status === 409,
          );

          // Memindah anak ke induk lain (parent2) menaikkan versi kedua induk
          const { item: parent2 } = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: null,
              outletKey: "sunset-grill",
              itemKind: "program",
              title: "Program Integrasi Nyata 2",
              description: "",
              startDate: "2026-07-01",
              endDate: "2026-07-31",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 2,
            },
            "farras",
            tx,
          );
          assert.strictEqual(parent2.version, 1);

          await updateScheduleItem(propertyId, child1.id, { version: 1, parentId: parent2.id }, "fadil", tx);
          await assert.rejects(
            () => deleteScheduleItem(propertyId, parent2.id, 1, "farras", tx),
            (err: unknown) => err instanceof ScheduleConflictError && err.status === 409,
          );

          // Hapus manual item (parent2 v2) -> fisik terhapus (archived: false)
          const delManual = await deleteScheduleItem(propertyId, parent2.id, 2, "farras", tx);
          assert.deepEqual(delManual, { deletedId: parent2.id, archived: false });

          // 5b. adoptSocialScheduleItem idempoten tanpa menimpa updated_at / tuple ctid baris aktif
          const adoptInput = {
            sourceRef: "ig:TESTADOPT01:resort:2026-08-01",
            outletKey: "resort" as const,
            itemKind: "promo" as const,
            title: "Promo Uji Adopt Idempoten",
            description: "Diskon kamar",
            startDate: "2026-08-01",
            endDate: "2026-08-15",
            status: "active" as const,
            channel: "Instagram",
            sourcePlatform: "instagram" as const,
            sourceUrl: "https://www.instagram.com/sanghyangresort/p/DUCcsglD_6O/",
          };
          const adoptedFirst = await adoptSocialScheduleItem(propertyId, adoptInput, "fadil", tx);
          assert.strictEqual(adoptedFirst.version, 1);
          const [{ ctid: ctidBefore }] = await tx.$queryRaw<{ ctid: string }[]>`
            SELECT ctid::text AS ctid FROM public.marketing_schedule_items WHERE id = ${adoptedFirst.id}::uuid
          `;

          const adoptedSecond = await adoptSocialScheduleItem(propertyId, adoptInput, "farras", tx);
          const [{ ctid: ctidAfter }] = await tx.$queryRaw<{ ctid: string }[]>`
            SELECT ctid::text AS ctid FROM public.marketing_schedule_items WHERE id = ${adoptedFirst.id}::uuid
          `;
          assert.strictEqual(adoptedSecond.id, adoptedFirst.id);
          assert.strictEqual(adoptedSecond.version, adoptedFirst.version);
          assert.strictEqual(adoptedSecond.updatedAt, adoptedFirst.updatedAt);
          assert.strictEqual(ctidAfter, ctidBefore, "adopt ulang baris aktif tidak boleh melakukan UPDATE atau mengubah updated_at");

          // Tambahkan sub-tugas di bawah induk sosmed lalu hapus induk sosmed -> soft-archive induk + anak
          const { item: socialChild } = await createScheduleItem(
            propertyId,
            {
              parentId: adoptedFirst.id,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "task",
              title: "Sub-tugas Promo Sosmed",
              description: "",
              startDate: "2026-08-01",
              endDate: "2026-08-03",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "fadil",
            tx,
          );
          const delSocial = await deleteScheduleItem(propertyId, adoptedFirst.id, 2, "farras", tx);
          assert.deepEqual(delSocial, { deletedId: adoptedFirst.id, archived: true });

          const archivedCheck = await tx.$queryRaw<{ id: string; is_archived: boolean; updated_by: string }[]>`
            SELECT id::text AS id, is_archived, updated_by
            FROM public.marketing_schedule_items
            WHERE id IN (${adoptedFirst.id}::uuid, ${socialChild.id}::uuid)
          `;
          assert.equal(archivedCheck.length, 2);
          for (const row of archivedCheck) {
            assert.strictEqual(row.is_archived, true, `baris ${row.id} wajib terarsip`);
            assert.strictEqual(row.updated_by, "farras");
          }

          const allRefsAfterArchive = await listAllSourceRefs(propertyId, tx);
          assert.strictEqual(allRefsAfterArchive.has(adoptInput.sourceRef), true);

          // 5c. Pemetaan D'Bar vs DBC pada social_promo_events + dedup shortcode IG lintas pasangan kasir bersama
          await tx.$executeRaw`
            INSERT INTO public.social_promo_events (
              property_id, post_date, platform, outlet_name, promo_title, menu_keyword, post_url, notes
            ) VALUES
              (
                ${propertyId}::uuid, '2026-09-05'::date, 'instagram', 'Dragon Beach Club (Indoor)',
                'Promo D''Bar Karaoke Night', 'karaoke', 'https://www.instagram.com/p/TESTDBAR99/', 'Khusus ruang karaoke'
              ),
              (
                ${propertyId}::uuid, '2026-09-05'::date, 'instagram', 'Dragon Beach Club (Indoor)',
                'Promo Weekend Bottle', 'bottle', 'https://www.instagram.com/p/TESTDBAR99/', 'Catatan umum'
              )
          `;

          // 5d. syncSocialPromosToSchedule batch cepat, 100% unique sourceRef, skip is_archived, dan loader bebas zombie
          const syncStartMs = Date.now();
          const sync1 = await syncSocialPromosToSchedule(propertyId, "farras", tx, { includeLiveMeta: false });
          const syncElapsedMs = Date.now() - syncStartMs;
          assert.ok(syncElapsedMs < 15_000, `batch sync terlalu lambat: ${syncElapsedMs} ms`);

          const candRefs = sync1.collected.candidates.map((c) => c.sourceRef);
          assert.strictEqual(new Set(candRefs).size, candRefs.length, "seluruh sourceRef kandidat wajib 100% unik");
          assert.ok(sync1.trackedCount > 0, "minimal satu kandidat promo/event sosmed 2026+ wajib ditemukan di DB lokal");
          assert.ok(sync1.created > 0, "sinkronisasi pertama wajib menyisipkan baris baru");
          assert.ok(
            sync1.collected.candidates.every((c) => c.campaignCategory.length > 0),
            "seluruh kandidat social-sync wajib memiliki campaignCategory kanonis",
          );

          // Verifikasi pemetaan D'Bar dan dedup lintas pasangan kasir DBC <-> D'Bar
          const dbarMatches = sync1.collected.candidates.filter((c) =>
            (c.sourceUrl ?? "").includes("TESTDBAR99"),
          );
          assert.strictEqual(dbarMatches.length, 1, "shortcode IG sama lintas DBC/D'Bar tidak boleh ganda");
          assert.strictEqual(dbarMatches[0].outletKey, "dbar", "Dragon Beach Club (Indoor) + kata kunci D'Bar/Karaoke wajib dipetakan ke dbar");

          // Arsipkan salah satu baris hasil sinkron lalu jalankan sync kedua: tidak boleh hidup kembali!
          const activeAfterSync1 = await listScheduleItems(propertyId, tx);
          const targetSynced = activeAfterSync1.find((it) => it.sourceType === "social_sync" && it.sourceRef);
          assert.ok(targetSynced && targetSynced.sourceRef, "wajib ada minimal 1 baris social_sync aktif");

          const archivedSynced = await deleteScheduleItem(propertyId, targetSynced.id, targetSynced.version, "farras", tx);
          assert.strictEqual(archivedSynced.archived, true);

          const sync2 = await syncSocialPromosToSchedule(propertyId, "farras", tx, { includeLiveMeta: false });
          assert.strictEqual(sync2.created, 0, "sync kedua tidak boleh menyisipkan ulang item yang sudah ada/diarsipkan");
          assert.strictEqual(sync2.updated, 0);
          assert.strictEqual(sync2.skipped, sync2.trackedCount);

          // Loader dengan preloadedCollected: tidak memunculkan item terarsip sebagai virtual zombie & 100% ID unik
          const payload = await loadMarketingSchedulePayload(
            {
              propertyId,
              username: "farras",
              displayName: "farras",
              canEdit: true,
              defaultOutletKey: "resort",
              includeLiveMeta: false,
              preloadedCollected: sync2.collected,
            },
            { client: tx },
          );
          const payloadIds = payload.items.map((it) => it.id);
          assert.strictEqual(new Set(payloadIds).size, payloadIds.length, "seluruh item payload wajib memiliki id 100% unik");
          assert.ok(
            payload.items.every((it) => Boolean(it.campaignCategory && it.campaignCategory.length > 0)),
            "seluruh item dari loader (DB lama maupun virtual) wajib memiliki campaignCategory terklasifikasi",
          );
          assert.strictEqual(
            payload.items.some((it) => it.sourceRef === targetSynced.sourceRef),
            false,
            "item social_sync yang sudah diarsipkan tidak boleh hidup kembali sebagai virtual zombie",
          );
          // Promo situs resmi aktif tanpa tanggal berakhir wajib memanjang minimal hingga todayIso (tidak berhenti di masa lalu sambil 50%)
          for (const siteItem of payload.items) {
            if (siteItem.sourcePlatform === "website" && siteItem.status === "active") {
              assert.ok(
                siteItem.endDate >= payload.todayIso,
                `promo situs aktif "${siteItem.title}" tidak boleh memiliki endDate (${siteItem.endDate}) < todayIso (${payload.todayIso})`,
              );
            }
          }

          // Pulihkan item terarsip lewat adoptSocialScheduleItem -> is_archived kembali false & versi naik
          const restored = await adoptSocialScheduleItem(
            propertyId,
            {
              sourceRef: targetSynced.sourceRef,
              outletKey: targetSynced.outletKey,
              itemKind: targetSynced.itemKind === "event" ? "event" : "promo",
              title: targetSynced.title,
              description: targetSynced.description,
              startDate: targetSynced.startDate,
              endDate: targetSynced.endDate,
              status: targetSynced.status,
              channel: targetSynced.channel,
              sourcePlatform: targetSynced.sourcePlatform,
              sourceUrl: targetSynced.sourceUrl,
            },
            "farras",
            tx,
          );
          assert.strictEqual(restored.id, targetSynced.id);
          assert.ok(restored.version > targetSynced.version);
          assert.strictEqual(restored.parentId, null);
          assert.strictEqual(restored.dependsOnId, null);

          // 5e. Hard-delete induk manual yang memiliki anak social_sync:
          // anak social_sync didetas & di-soft-archive (tidak muncul sebagai zombie di loader),
          // sub-tugas manual di bawahnya ikut bersih, dan depends_on_id eksternal dibersihkan + naik versi.
          const { item: manualProgram } = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "program",
              title: "Program Manual Induk Social Child",
              description: "",
              startDate: "2026-09-01",
              endDate: "2026-09-30",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "farras",
            tx,
          );
          const childSocialRef = "ig:TESTMANUALPARENT01:resort:2026-09-10";
          const adoptedUnderManual = await adoptSocialScheduleItem(
            propertyId,
            {
              sourceRef: childSocialRef,
              outletKey: "resort",
              itemKind: "promo",
              title: "Promo Sosmed di Bawah Program Manual",
              description: "Promo terpantau IG",
              startDate: "2026-09-10",
              endDate: "2026-09-20",
              status: "active",
              channel: "Instagram",
              sourcePlatform: "instagram",
              sourceUrl: "https://www.instagram.com/p/TESTMANUALPARENT01/",
            },
            "fadil",
            tx,
          );
          const movedSocialChild = await updateScheduleItem(
            propertyId,
            adoptedUnderManual.id,
            { version: adoptedUnderManual.version, parentId: manualProgram.id },
            "fadil",
            tx,
          );
          const { item: grandManualUnderSocial } = await createScheduleItem(
            propertyId,
            {
              parentId: movedSocialChild.id,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "task",
              title: "Sub-tugas Manual di Bawah Anak Sosmed",
              description: "",
              startDate: "2026-09-10",
              endDate: "2026-09-12",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "fadil",
            tx,
          );
          const { item: externalDepOnSubtree } = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: movedSocialChild.id,
              outletKey: "resort",
              itemKind: "task",
              title: "Tugas Aktif Bergantung pada Anak Sosmed",
              description: "",
              startDate: "2026-09-21",
              endDate: "2026-09-25",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "fadil",
            tx,
          );

          // Baca versi terbaru manualProgram (sudah naik akibat child reparent) lalu hard-delete manualProgram
          const [{ version: manualProgVer }] = await tx.$queryRaw<{ version: number }[]>`
            SELECT version FROM public.marketing_schedule_items WHERE id = ${manualProgram.id}::uuid
          `;
          const delManualWithSocial = await deleteScheduleItem(propertyId, manualProgram.id, Number(manualProgVer), "farras", tx);
          assert.deepEqual(delManualWithSocial, { deletedId: manualProgram.id, archived: false });

          const [socialChildRow] = await tx.$queryRaw<
            { id: string; is_archived: boolean; parent_id: string | null; depends_on_id: string | null }[]
          >`
            SELECT id::text AS id, is_archived, parent_id::text AS parent_id, depends_on_id::text AS depends_on_id
            FROM public.marketing_schedule_items
            WHERE id = ${movedSocialChild.id}::uuid
          `;
          assert.ok(socialChildRow, "anak social_sync wajib tetap ada sebagai arsip (tidak terhapus cascade)");
          assert.strictEqual(socialChildRow.is_archived, true);
          assert.strictEqual(socialChildRow.parent_id, null);
          assert.strictEqual(socialChildRow.depends_on_id, null);

          const remainingManualRows = await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text AS id
            FROM public.marketing_schedule_items
            WHERE id IN (${manualProgram.id}::uuid, ${grandManualUnderSocial.id}::uuid)
          `;
          assert.strictEqual(remainingManualRows.length, 0, "induk manual dan sub-tugas manual di bawahnya wajib terhapus");

          const [extDepAfterManualDel] = await tx.$queryRaw<{ depends_on_id: string | null; version: number }[]>`
            SELECT depends_on_id::text AS depends_on_id, version
            FROM public.marketing_schedule_items
            WHERE id = ${externalDepOnSubtree.id}::uuid
          `;
          assert.strictEqual(extDepAfterManualDel.depends_on_id, null);
          assert.ok(Number(extDepAfterManualDel.version) > externalDepOnSubtree.version);

          // Verifikasi loader (memakai listScheduleItemsAndSourceRefs atomik) TIDAK memunculkan zombie untuk childSocialRef
          const atomicSnap = await listScheduleItemsAndSourceRefs(propertyId, tx);
          assert.strictEqual(atomicSnap.knownSourceRefs.has(childSocialRef), true);
          assert.strictEqual(
            atomicSnap.items.some((it) => it.sourceRef === childSocialRef),
            false,
          );
          const payloadNoZombie = await loadMarketingSchedulePayload(
            {
              propertyId,
              username: "farras",
              displayName: "farras",
              canEdit: true,
              defaultOutletKey: "resort",
              includeLiveMeta: false,
              preloadedCollected: {
                candidates: [
                  {
                    sourceRef: childSocialRef,
                    outletKey: "resort",
                    itemKind: "promo",
                    campaignCategory: "brand_awareness",
                    title: "Promo Sosmed di Bawah Program Manual",
                    description: "Promo terpantau IG",
                    startDate: "2026-09-10",
                    endDate: "2026-09-20",
                    status: "active",
                    progressPct: 50,
                    channel: "Instagram",
                    sourcePlatform: "instagram",
                    sourceUrl: "https://www.instagram.com/p/TESTMANUALPARENT01/",
                  },
                ],
                metaConnectedAccounts: [],
                metaNote: null,
                checkedAt: "2026-12-27T00:00:00.000Z",
              },
            },
            { client: tx },
          );
          assert.strictEqual(
            payloadNoZombie.items.some((it) => it.sourceRef === childSocialRef),
            false,
            "anak social_sync yang diarsipkan saat induk manual dihapus tidak boleh muncul lagi sebagai zombie",
          );

          // 5f. Soft-archive membersihkan depends_on_id aktif & bump versi induk;
          // restore via adoptSocialScheduleItem mereset parent_id = null dan bebas anak hantu terarsip pada cek kedalaman 4 tingkat.
          const { item: topProg } = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "program",
              title: "Program Induk Soft Archive",
              description: "",
              startDate: "2026-11-01",
              endDate: "2026-11-30",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "farras",
            tx,
          );
          const socialRootRef = "ig:TESTSOFTARCHIVE02:resort:2026-11-05";
          const socialRootRaw = await adoptSocialScheduleItem(
            propertyId,
            {
              sourceRef: socialRootRef,
              outletKey: "resort",
              itemKind: "promo",
              title: "Promo Sosmed Soft Archive & Restore",
              description: "",
              startDate: "2026-11-05",
              endDate: "2026-11-15",
              status: "active",
              channel: "Instagram",
              sourcePlatform: "instagram",
              sourceUrl: "https://www.instagram.com/p/TESTSOFTARCHIVE02/",
            },
            "fadil",
            tx,
          );
          const socialRootPlaced = await updateScheduleItem(
            propertyId,
            socialRootRaw.id,
            { version: socialRootRaw.version, parentId: topProg.id },
            "fadil",
            tx,
          );
          // Buat sub-tugas manual di bawah socialRootPlaced (nantinya ikut terarsip sebagai anak hantu saat socialRoot di-soft-archive)
          const { item: ghostChild } = await createScheduleItem(
            propertyId,
            {
              parentId: socialRootPlaced.id,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "task",
              title: "Anak yang Akan Menjadi Arsip",
              description: "",
              startDate: "2026-11-05",
              endDate: "2026-11-08",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "fadil",
            tx,
          );
          const { item: depOnSocialRoot } = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: socialRootPlaced.id,
              outletKey: "resort",
              itemKind: "task",
              title: "Tugas Aktif Bergantung pada Social Root",
              description: "",
              startDate: "2026-11-16",
              endDate: "2026-11-20",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "fadil",
            tx,
          );

          const [{ version: topProgVerBefore }] = await tx.$queryRaw<{ version: number }[]>`
            SELECT version FROM public.marketing_schedule_items WHERE id = ${topProg.id}::uuid
          `;
          const [{ version: socialRootVer }] = await tx.$queryRaw<{ version: number }[]>`
            SELECT version FROM public.marketing_schedule_items WHERE id = ${socialRootPlaced.id}::uuid
          `;

          const archivedSocialRoot = await deleteScheduleItem(
            propertyId,
            socialRootPlaced.id,
            Number(socialRootVer),
            "farras",
            tx,
          );
          assert.deepEqual(archivedSocialRoot, { deletedId: socialRootPlaced.id, archived: true });

          const [depAfterSoftArchive] = await tx.$queryRaw<{ depends_on_id: string | null; version: number }[]>`
            SELECT depends_on_id::text AS depends_on_id, version
            FROM public.marketing_schedule_items
            WHERE id = ${depOnSocialRoot.id}::uuid
          `;
          assert.strictEqual(
            depAfterSoftArchive.depends_on_id,
            null,
            "soft-archive wajib membersihkan depends_on_id aktif yang menunjuknya",
          );
          assert.ok(Number(depAfterSoftArchive.version) > depOnSocialRoot.version);

          const [{ version: topProgVerAfter }] = await tx.$queryRaw<{ version: number }[]>`
            SELECT version FROM public.marketing_schedule_items WHERE id = ${topProg.id}::uuid
          `;
          assert.ok(
            Number(topProgVerAfter) > Number(topProgVerBefore),
            "penghapusan anak wajib menaikkan versi induk aktif",
          );

          // Referensi ke item terarsip lewat createScheduleItem / updateScheduleItem wajib ditolak ScheduleValidationError
          await assert.rejects(
            () =>
              createScheduleItem(
                propertyId,
                {
                  parentId: null,
                  dependsOnId: socialRootPlaced.id,
                  outletKey: "resort",
                  itemKind: "task",
                  title: "Depend ke Arsip",
                  description: "",
                  startDate: "2026-11-20",
                  endDate: "2026-11-21",
                  status: "planned",
                  progressPct: 0,
                  picName: "",
                  channel: "",
                  sourceUrl: null,
                  sortOrder: 0,
                },
                "farras",
                tx,
              ),
            (err: unknown) => err instanceof ScheduleValidationError && /pendahulu/i.test(err.message),
          );

          // Restore via adoptSocialScheduleItem: parent_id = null, dan bisa dipindah ke tingkat 4 (L1 -> L2 -> L3 -> restored)
          // tanpa terhitung ghostChild yang masih berstatus is_archived = true!
          const restoredSocialRoot = await adoptSocialScheduleItem(
            propertyId,
            {
              sourceRef: socialRootRef,
              outletKey: "resort",
              itemKind: "promo",
              title: "Promo Sosmed Soft Archive & Restore",
              description: "",
              startDate: "2026-11-05",
              endDate: "2026-11-15",
              status: "active",
              channel: "Instagram",
              sourcePlatform: "instagram",
              sourceUrl: "https://www.instagram.com/p/TESTSOFTARCHIVE02/",
            },
            "farras",
            tx,
          );
          assert.strictEqual(restoredSocialRoot.parentId, null);
          assert.strictEqual(restoredSocialRoot.dependsOnId, null);

          // Pastikan ghostChild memang masih terarsip dengan parent_id = restoredSocialRoot.id
          const [ghostCheck] = await tx.$queryRaw<{ is_archived: boolean; parent_id: string | null }[]>`
            SELECT is_archived, parent_id::text AS parent_id
            FROM public.marketing_schedule_items
            WHERE id = ${ghostChild.id}::uuid
          `;
          assert.strictEqual(ghostCheck.is_archived, true);
          assert.strictEqual(ghostCheck.parent_id, restoredSocialRoot.id);

          const { item: depthL1 } = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "program",
              title: "Target Program L1",
              description: "",
              startDate: "2026-11-01",
              endDate: "2026-11-30",
              status: "planned",
              progressPct: 0,
              picName: "",
              channel: "",
              sourceUrl: null,
              sortOrder: 0,
            },
            "farras",
            tx,
          );
          const { item: depthL2 } = await createScheduleItem(
            propertyId,
            {
              parentId: depthL1.id,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "promo",
              title: "Target Program L2",
              description: "",
              startDate: "2026-11-01",
              endDate: "2026-11-25",
              status: "planned",
              progressPct: 0,
              picName: "",
              channel: "",
              sourceUrl: null,
              sortOrder: 0,
            },
            "farras",
            tx,
          );
          const { item: depthL3 } = await createScheduleItem(
            propertyId,
            {
              parentId: depthL2.id,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "task",
              title: "Target Program L3",
              description: "",
              startDate: "2026-11-01",
              endDate: "2026-11-20",
              status: "planned",
              progressPct: 0,
              picName: "",
              channel: "",
              sourceUrl: null,
              sortOrder: 0,
            },
            "farras",
            tx,
          );

          const movedToDepth4 = await updateScheduleItem(
            propertyId,
            restoredSocialRoot.id,
            { version: restoredSocialRoot.version, parentId: depthL3.id },
            "farras",
            tx,
          );
          assert.strictEqual(
            movedToDepth4.parentId,
            depthL3.id,
            "baris terpulihkan harus bisa dipindah ke tingkat 4 tanpa menghitung anak hantu terarsip",
          );

          // Pastikan rethrowMappedPgError memetakan deadlock (40P01) & serialization failure (40001) ke ScheduleConflictError (409)
          // serta constraint vhp_targets (23514) ke ScheduleValidationError (400).
          for (const pgCode of ["40P01", "40001"]) {
            assert.throws(
              () => rethrowMappedPgError({ code: "P2010", meta: { code: pgCode, message: "conflict" } }),
              (err: unknown) => err instanceof ScheduleConflictError && err.status === 409,
            );
          }
          assert.throws(
            () =>
              rethrowMappedPgError({
                code: "P2010",
                meta: { code: "23514", message: 'violates check constraint "marketing_schedule_items_vhp_targets_check"' },
              }),
            (err: unknown) => err instanceof ScheduleValidationError && err.status === 400 && /30 item/i.test(err.message),
          );

          // 5g. Simpan & perbarui vhpTargets (partial PATCH mempertahankan data lama + OCC 409)
          const targetRoom: ScheduleVhpTarget = {
            refKey: "room_cat:6:SRD",
            targetKind: "room_category",
            outletKey: "resort",
            code: "SRD",
            name: "SANGHYANG DELUXE",
            deptNo: 0,
            deptName: "Front Office",
            subgroupName: "Jenis Kamar VHP",
            unitPrice: null,
          };
          const targetMenu: ScheduleVhpTarget = {
            refKey: "pos:4:135",
            targetKind: "pos_menu",
            outletKey: "sunset-grill",
            code: "#135",
            name: "Grilled Snapper",
            deptNo: 4,
            deptName: "Sunset Grill",
            subgroupName: "SEAFOOD",
            unitPrice: 145000,
          };

          const { item: vhpItem } = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: null,
              outletKey: "resort",
              itemKind: "promo",
              campaignCategory: "paket_bundling",
              vhpTargets: [targetRoom],
              title: "Promo Stay & Dine VHP",
              description: "Tertaut ke Sanghyang Deluxe",
              startDate: "2026-12-01",
              endDate: "2026-12-15",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
            },
            "fadil",
            tx,
          );
          assert.deepEqual(vhpItem.vhpTargets, [targetRoom]);

          // Partial PATCH tanpa vhpTargets wajib mempertahankan [targetRoom]
          const vhpItemV2 = await updateScheduleItem(
            propertyId,
            vhpItem.id,
            { version: 1, title: "Promo Stay & Dine VHP (Revisi)" },
            "fadil",
            tx,
          );
          assert.strictEqual(vhpItemV2.version, 2);
          assert.deepEqual(
            vhpItemV2.vhpTargets,
            [targetRoom],
            "partial PATCH tanpa vhpTargets wajib mempertahankan daftar vhpTargets lama",
          );

          // OCC mismatch saat memperbarui vhpTargets dengan versi basi -> 409
          await assert.rejects(
            () =>
              updateScheduleItem(
                propertyId,
                vhpItem.id,
                { version: 1, vhpTargets: [targetRoom, targetMenu] },
                "fadil",
                tx,
              ),
            (err: unknown) => err instanceof ScheduleConflictError && err.status === 409,
          );

          // PATCH eksplisit memperbarui vhpTargets lalu membacanya ulang via listScheduleItems
          const vhpItemV3 = await updateScheduleItem(
            propertyId,
            vhpItem.id,
            { version: 2, vhpTargets: [targetRoom, targetMenu] },
            "fadil",
            tx,
          );
          assert.strictEqual(vhpItemV3.version, 3);
          assert.deepEqual(vhpItemV3.vhpTargets, [targetRoom, targetMenu]);

          const listedVhp = (await listScheduleItems(propertyId, tx)).find((r) => r.id === vhpItem.id);
          assert.deepEqual(listedVhp?.vhpTargets, [targetRoom, targetMenu]);

          // 5h. createScheduleItem dengan adoptDependsOn & updateScheduleItem dengan adoptParent + adoptDependsOn
          const createWithAdoptDep = await createScheduleItem(
            propertyId,
            {
              parentId: null,
              dependsOnId: null,
              outletKey: "sunset-grill",
              itemKind: "task",
              title: "Siapkan Evaluasi Promo Sosmed",
              description: "",
              startDate: "2026-12-16",
              endDate: "2026-12-20",
              status: "planned",
              progressPct: 0,
              picName: "Fadil",
              channel: "Instagram",
              sourceUrl: null,
              sortOrder: 0,
              adoptDependsOn: {
                sourceRef: "ig:TESTADOPTDEP01:sunset-grill:2026-12-01",
                outletKey: "sunset-grill",
                itemKind: "promo",
                vhpTargets: [targetMenu],
                title: "Promo Sosmed Pendahulu Virtual",
                description: "Auto-adopsi sebagai pendahulu",
                startDate: "2026-12-01",
                endDate: "2026-12-15",
                status: "active",
                channel: "Instagram",
                sourcePlatform: "instagram",
                sourceUrl: "https://www.instagram.com/p/TESTADOPTDEP01/",
              },
            },
            "fadil",
            tx,
          );
          assert.ok(createWithAdoptDep.adoptedDependsOn, "adoptedDependsOn wajib dikembalikan");
          assert.strictEqual(createWithAdoptDep.item.dependsOnId, createWithAdoptDep.adoptedDependsOn.id);
          assert.deepEqual(createWithAdoptDep.adoptedDependsOn.vhpTargets, [targetMenu]);

          // Tolak bila parentId dan adoptDependsOn merujuk UUID yang sama
          await assert.rejects(
            () =>
              createScheduleItem(
                propertyId,
                {
                  parentId: createWithAdoptDep.adoptedDependsOn!.id,
                  dependsOnId: null,
                  outletKey: "sunset-grill",
                  itemKind: "task",
                  title: "Induk dan Pendahulu Sama",
                  description: "",
                  startDate: "2026-12-16",
                  endDate: "2026-12-18",
                  status: "planned",
                  progressPct: 0,
                  picName: "",
                  channel: "",
                  sourceUrl: null,
                  sortOrder: 0,
                  adoptDependsOn: {
                    sourceRef: "ig:TESTADOPTDEP01:sunset-grill:2026-12-01",
                    outletKey: "sunset-grill",
                    itemKind: "promo",
                    title: "Promo Sosmed Pendahulu Virtual",
                    description: "",
                    startDate: "2026-12-01",
                    endDate: "2026-12-15",
                    status: "active",
                    channel: "Instagram",
                    sourcePlatform: "instagram",
                    sourceUrl: "https://www.instagram.com/p/TESTADOPTDEP01/",
                  },
                },
                "fadil",
                tx,
              ),
            (err: unknown) => err instanceof ScheduleValidationError && /item yang sama/i.test(err.message),
          );

          // updateScheduleItem dengan adoptParent & adoptDependsOn atomik
          const patchedWithAdopts = await updateScheduleItem(
            propertyId,
            createWithAdoptDep.item.id,
            {
              version: createWithAdoptDep.item.version,
              adoptParent: {
                sourceRef: "ig:TESTADOPTPARENT02:sunset-grill:2026-12-01",
                outletKey: "sunset-grill",
                itemKind: "promo",
                title: "Promo Sosmed Induk Virtual",
                description: "",
                startDate: "2026-12-01",
                endDate: "2026-12-25",
                status: "active",
                channel: "Instagram",
                sourcePlatform: "instagram",
                sourceUrl: "https://www.instagram.com/p/TESTADOPTPARENT02/",
              },
              adoptDependsOn: {
                sourceRef: "ig:TESTADOPTDEP02:sunset-grill:2026-12-01",
                outletKey: "sunset-grill",
                itemKind: "promo",
                title: "Promo Sosmed Pendahulu Baru",
                description: "",
                startDate: "2026-12-01",
                endDate: "2026-12-10",
                status: "active",
                channel: "Instagram",
                sourcePlatform: "instagram",
                sourceUrl: "https://www.instagram.com/p/TESTADOPTDEP02/",
              },
            },
            "fadil",
            tx,
          );
          assert.ok(patchedWithAdopts.parentId, "parentId hasil adoptParent wajib terisi");
          assert.ok(patchedWithAdopts.dependsOnId, "dependsOnId hasil adoptDependsOn wajib terisi");
          assert.notStrictEqual(patchedWithAdopts.parentId, patchedWithAdopts.dependsOnId);
          assert.notStrictEqual(patchedWithAdopts.dependsOnId, createWithAdoptDep.adoptedDependsOn.id);

          // Tolak self-reference via adoptParent / adoptDependsOn terhadap baris sosmed dirinya sendiri (400)
          await assert.rejects(
            () =>
              updateScheduleItem(
                propertyId,
                createWithAdoptDep.adoptedDependsOn!.id,
                {
                  version: createWithAdoptDep.adoptedDependsOn!.version,
                  adoptParent: {
                    sourceRef: "ig:TESTADOPTDEP01:sunset-grill:2026-12-01",
                    outletKey: "sunset-grill",
                    itemKind: "promo",
                    title: "Promo Sosmed Pendahulu Virtual",
                    description: "",
                    startDate: "2026-12-01",
                    endDate: "2026-12-15",
                    status: "active",
                    channel: "Instagram",
                    sourcePlatform: "instagram",
                    sourceUrl: "https://www.instagram.com/p/TESTADOPTDEP01/",
                  },
                },
                "fadil",
                tx,
              ),
            (err: unknown) => err instanceof ScheduleValidationError && /induk bagi dirinya sendiri/i.test(err.message),
          );
          await assert.rejects(
            () =>
              updateScheduleItem(
                propertyId,
                createWithAdoptDep.adoptedDependsOn!.id,
                {
                  version: createWithAdoptDep.adoptedDependsOn!.version,
                  adoptDependsOn: {
                    sourceRef: "ig:TESTADOPTDEP01:sunset-grill:2026-12-01",
                    outletKey: "sunset-grill",
                    itemKind: "promo",
                    title: "Promo Sosmed Pendahulu Virtual",
                    description: "",
                    startDate: "2026-12-01",
                    endDate: "2026-12-15",
                    status: "active",
                    channel: "Instagram",
                    sourcePlatform: "instagram",
                    sourceUrl: "https://www.instagram.com/p/TESTADOPTDEP01/",
                  },
                },
                "fadil",
                tx,
              ),
            (err: unknown) => err instanceof ScheduleValidationError && /bergantung pada dirinya sendiri/i.test(err.message),
          );

          // 5i. queryVhpCampaignCatalog baca-saja terhadap tabel VHP lokal
          const localCatalog = await queryVhpCampaignCatalog(propertyId, tx);
          assert.strictEqual(localCatalog.source, "vhp_cloud_readonly");
          assert.ok(localCatalog.roomCategoryCount > 0, "katalog lokal wajib memuat jenis kamar VHP");
          assert.ok(localCatalog.posMenuCount > 0, "katalog lokal wajib memuat menu POS VHP aktif");

          // Pastikan collectTrackedSocialPromos langsung juga bebas duplikat
          const collectedDirect = await collectTrackedSocialPromos(propertyId, { client: tx, includeLiveMeta: false });
          const directRefs = collectedDirect.candidates.map((c) => c.sourceRef);
          assert.strictEqual(new Set(directRefs).size, directRefs.length);

          throw new Error(ROLLBACK_SENTINEL);
        },
        { timeout: 20_000 },
      );
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }

    // 6. Idempotensi: jalankan ulang berkas migrasi 0138 & 0139 dalam transaksi rollback
    const stmts0138 = splitSqlStatements(readFileSync(MIGRATION_0138, "utf8"));
    const stmts0139 = splitSqlStatements(readFileSync(MIGRATION_0139, "utf8"));
    assert.ok(stmts0138.length >= 10);
    assert.ok(stmts0139.length >= 4);
    try {
      await db.$transaction(async (tx) => {
        for (const stmt of [...stmts0138, ...stmts0139]) {
          await tx.$executeRawUnsafe(stmt);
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
