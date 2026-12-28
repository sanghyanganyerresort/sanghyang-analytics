import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const ROLLBACK_SENTINEL = "TEST_ROLLBACK_0142_SENTINEL";
const MIGRATION_FILE = join(
  process.cwd(),
  "supabase/migrations/0142_year_rollover_voucher_pk_and_stock_guards.sql",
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

type TxClient = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

async function expectSqlError(tx: TxClient, savepoint: string, fn: () => Promise<unknown>): Promise<string> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
  try {
    await fn();
    assert.fail(`Query pada ${savepoint} seharusnya gagal tetapi malah berhasil`);
  } catch (err) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    return err instanceof Error ? err.message : String(err);
  }
}

async function impersonateUserInTx(tx: TxClient, user: { id: string; email: string }): Promise<void> {
  const claimsJson = JSON.stringify({ sub: user.id, email: user.email, role: "authenticated" });
  await tx.$executeRaw`SET LOCAL ROLE authenticated`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${user.id}, true)`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claim.email', ${user.email}, true)`;
  await tx.$executeRaw`SELECT set_config('request.jwt.claims', ${claimsJson}, true)`;
}

async function ensureUserInTx(
  tx: TxClient,
  username: string,
  propertyId: string,
  fallbackId: string,
): Promise<{ id: string; email: string; property_id: string }> {
  const email = `${username}@sanghyang-analytics.local`;
  const existing = await tx.$queryRaw<{ id: string; email: string; property_id: string | null }[]>`
    SELECT u.id::text AS id, lower(u.email) AS email, p.property_id::text AS property_id
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE lower(trim(u.email)) = ${email}
    LIMIT 1
  `;
  if (existing[0]?.id && existing[0]?.property_id) {
    return { id: existing[0].id, email: existing[0].email, property_id: existing[0].property_id };
  }
  const uid = existing[0]?.id ?? fallbackId;
  if (!existing[0]?.id) {
    await tx.$executeRaw`
      INSERT INTO auth.users (id, email, email_confirmed_at)
      VALUES (${uid}::uuid, ${email}, now())
      ON CONFLICT (id) DO NOTHING
    `;
  }
  await tx.$executeRaw`
    INSERT INTO public.profiles (id, property_id, role)
    VALUES (${uid}::uuid, ${propertyId}::uuid, 'staff')
    ON CONFLICT (id) DO UPDATE SET property_id = excluded.property_id
  `;
  return { id: uid, email, property_id: propertyId };
}

async function hasRequiredSchema(): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`
      SELECT (
        to_regclass('public.vhp_report_gl_vouchers') IS NOT NULL
        AND to_regclass('public.sheet_hk_months') IS NOT NULL
        AND to_regclass('public.sheet_hk_items') IS NOT NULL
        AND to_regprocedure('public.recalc_web_stock_month(uuid,text,date)') IS NOT NULL
        AND to_regprocedure('public.upsert_web_stock_item(text,date,text,text,text,numeric,numeric,integer,text,text,numeric,numeric)') IS NOT NULL
        AND to_regprocedure('public.open_web_stock_months_batch(text[],date)') IS NOT NULL
      ) AS ok
    `;
    return Boolean(rows[0]?.ok);
  } catch {
    return false;
  }
}

test("Migrasi 0142: PK voucher lintas tahun, recalc >24 bulan & ROLLOVER_GUARD_EXCEEDED >600 bulan, stock_awal negatif carry-over, dan open_web_stock_months_batch", async (t) => {
  if (!(await hasRequiredSchema())) {
    t.skip("Skema 0142 belum terpasang di DB uji ini.");
    return;
  }

  try {
    // 1. Verifikasi PK vhp_report_gl_vouchers, hak eksekusi, dan search_path = ''
    const [pkRow] = await db.$queryRaw<{ conname: string; def: string }[]>`
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'public.vhp_report_gl_vouchers'::regclass
        AND contype = 'p'
    `;
    assert.equal(pkRow?.def, "PRIMARY KEY (property_id, entry_date, jnr)");

    const [privs] = await db.$queryRaw<Record<string, boolean>[]>`
      SELECT
        has_function_privilege('anon', 'public.open_web_stock_months_batch(text[],date)', 'EXECUTE') AS anon_batch,
        has_function_privilege('authenticated', 'public.open_web_stock_months_batch(text[],date)', 'EXECUTE') AS auth_batch,
        has_function_privilege('service_role', 'public.open_web_stock_months_batch(text[],date)', 'EXECUTE') AS svc_batch,
        has_function_privilege('anon', 'public.recalc_web_stock_month(uuid,text,date)', 'EXECUTE') AS anon_recalc,
        has_function_privilege('authenticated', 'public.recalc_web_stock_month(uuid,text,date)', 'EXECUTE') AS auth_recalc,
        has_function_privilege('service_role', 'public.recalc_web_stock_month(uuid,text,date)', 'EXECUTE') AS svc_recalc,
        has_function_privilege('anon', 'public.upsert_web_stock_item(text,date,text,text,text,numeric,numeric,integer,text,text,numeric,numeric)', 'EXECUTE') AS anon_upsert,
        has_function_privilege('authenticated', 'public.upsert_web_stock_item(text,date,text,text,text,numeric,numeric,integer,text,text,numeric,numeric)', 'EXECUTE') AS auth_upsert
    `;
    assert.deepEqual(privs, {
      anon_batch: false,
      auth_batch: true,
      svc_batch: false,
      anon_recalc: false,
      auth_recalc: false,
      svc_recalc: true,
      anon_upsert: false,
      auth_upsert: true,
    });

    const fnConfigs = await db.$queryRaw<{ proname: string; proconfig: string[] | null }[]>`
      SELECT p.proname, p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('_can_access_data_sheet_store', 'recalc_web_stock_month', 'upsert_web_stock_item', 'open_web_stock_months_batch')
      ORDER BY p.proname
    `;
    assert.equal(fnConfigs.length, 4);
    for (const row of fnConfigs) {
      assert.ok(
        Array.isArray(row.proconfig) && row.proconfig.some((c) => c === 'search_path=""' || c === "search_path="),
        `${row.proname} wajib mengunci search_path = ''`,
      );
    }

    // 1b. _can_access_data_sheet_store wajib menolak fail-closed email eksternal, UUID fallback, dan username pensiun
    const [storeHelperFlags] = await db.$queryRaw<Record<string, boolean | null>[]>`
      SELECT
        public._can_access_data_sheet_store('attacker@gmail.com', 'hk') AS ext_hk,
        public._can_access_data_sheet_store('attacker@gmail.com', 'dml') AS ext_dml,
        public._can_access_data_sheet_store('11111111-1111-4111-8111-111111111111', 'hk') AS uuid_hk,
        public._can_access_data_sheet_store('owner', 'hk') AS owner_hk,
        public._can_access_data_sheet_store('staf_baru', 'hk') AS staff_hk,
        public._can_access_data_sheet_store('awi', 'dml') AS awi_dml
    `;
    assert.deepEqual(storeHelperFlags, {
      ext_hk: false,
      ext_dml: false,
      uuid_hk: false,
      owner_hk: false,
      staff_hk: true,
      awi_dml: true,
    });

    // 2. Uji idempotensi 0142 + insert jnr sama lintas tahun (2026 vs 2027) pada vhp_report_gl_vouchers
    const stmts0142 = splitSqlStatements(readFileSync(MIGRATION_FILE, "utf8"));
    try {
      await db.$transaction(async (tx) => {
        for (const stmt of stmts0142) {
          await tx.$executeRawUnsafe(stmt);
        }

        const [prop] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.properties (name, code) VALUES ('Uji Rollover 0142', 'TEST-0142-VCH')
          RETURNING id::text AS id
        `;

        await tx.$executeRaw`
          INSERT INTO public.vhp_report_gl_vouchers (property_id, jnr, entry_date, jtype, refno, description, debit, credit)
          VALUES
            (${prop.id}::uuid, 1, '2026-12-31'::date, 5, 'GC-2026-1', 'Voucher akhir 2026', 100000, 100000),
            (${prop.id}::uuid, 1, '2027-01-01'::date, 5, 'GC-2027-1', 'Voucher awal 2027 (reset jnr)', 200000, 200000)
        `;
        const [vchCnt] = await tx.$queryRaw<{ c: number }[]>`
          SELECT count(*)::int AS c FROM public.vhp_report_gl_vouchers WHERE property_id = ${prop.id}::uuid
        `;
        assert.equal(vchCnt.c, 2, "jnr yang sama pada tahun berbeda wajib tersimpan sebagai 2 baris terpisah");

        const dupErr = await expectSqlError(tx, "sp_dup_vch", () =>
          tx.$executeRaw`
            INSERT INTO public.vhp_report_gl_vouchers (property_id, jnr, entry_date, jtype, refno, description, debit, credit)
            VALUES (${prop.id}::uuid, 1, '2027-01-01'::date, 5, 'GC-DUP', 'Duplikat', 50000, 50000)
          `,
        );
        assert.match(dupErr, /23505|duplicate key|vhp_report_gl_vouchers_pkey/i);

        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }

    // 3. Uji recalc_web_stock_month: propagasi > 24 bulan (30 bulan) berhasil utuh, dan > 600 bulan melempar ROLLOVER_GUARD_EXCEEDED
    try {
      await db.$transaction(async (tx) => {
        const [prop] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.properties (name, code) VALUES ('Uji Recalc 0142', 'TEST-0142-RECALC')
          RETURNING id::text AS id
        `;

        // Buat 30 bulan berturut-turut (2024-01 s.d. 2026-06) + 1 item WIP pada bulan pertama
        await tx.$executeRaw`
          INSERT INTO public.sheet_hk_months (
            property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version
          )
          SELECT
            ${prop.id}::uuid,
            'kitchen',
            (date '2024-01-01' + make_interval(months => g))::date,
            to_char((date '2024-01-01' + make_interval(months => g))::date, 'Mon YYYY'),
            'web:init:' || g::text,
            0, 0, '[]'::jsonb, 'web', 1
          FROM generate_series(0, 29) AS g
        `;
        await tx.$executeRaw`
          INSERT INTO public.sheet_hk_items (
            property_id, store, period_month, row_no, item_code, item_name, unit,
            item_section, wip_recipe_no,
            stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
            average_price, last_price, stock_value, version
          ) VALUES (
            ${prop.id}::uuid, 'kitchen', '2024-01-01'::date, 1, 'WIP-901', 'Bumbu Dasar', 'Kg',
            'semi_finished', 901,
            25, 0, 0, 0, 0, 25,
            10000, 10000, 250000, 1
          )
        `;

        await tx.$executeRaw`SELECT public.recalc_web_stock_month(${prop.id}::uuid, 'kitchen', '2024-01-01'::date)`;

        const [month30] = await tx.$queryRaw<
          { stock_awal: string; stock_akhir: string; item_section: string; wip_recipe_no: number | null }[]
        >`
          SELECT stock_awal::text, stock_akhir::text, item_section, wip_recipe_no
          FROM public.sheet_hk_items
          WHERE property_id = ${prop.id}::uuid
            AND store = 'kitchen'
            AND period_month = '2026-06-01'::date
            AND item_code = 'WIP-901'
        `;
        assert.deepEqual(
          month30,
          { stock_awal: "25", stock_akhir: "25", item_section: "semi_finished", wip_recipe_no: 901 },
          "propagasi bulan ke-30 (>24) wajib selesai utuh tanpa silent exit dan menjaga item_section/wip_recipe_no",
        );

        // Sekarang uji batas 600 bulan (601 bulan web pada store terpisah 'spa') -> wajib melempar ROLLOVER_GUARD_EXCEEDED
        await tx.$executeRaw`
          INSERT INTO public.sheet_hk_months (
            property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version
          )
          SELECT
            ${prop.id}::uuid,
            'spa',
            (date '2000-01-01' + make_interval(months => g))::date,
            to_char((date '2000-01-01' + make_interval(months => g))::date, 'Mon YYYY'),
            'web:init:' || g::text,
            0, 0, '[]'::jsonb, 'web', 1
          FROM generate_series(0, 600) AS g
        `;
        await tx.$executeRaw`
          INSERT INTO public.sheet_hk_items (
            property_id, store, period_month, row_no, item_code, item_name, unit,
            stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
            average_price, last_price, stock_value, version
          ) VALUES (
            ${prop.id}::uuid, 'spa', '2000-01-01'::date, 1, 'SPA-LIMIT', 'Minyak Pijat', 'Botol',
            10, 0, 0, 0, 0, 10,
            50000, 50000, 500000, 1
          )
        `;
        const limitErr = await expectSqlError(tx, "sp_guard_600", () =>
          tx.$executeRaw`SELECT public.recalc_web_stock_month(${prop.id}::uuid, 'spa', '2000-01-01'::date)`,
        );
        assert.match(limitErr, /ROLLOVER_GUARD_EXCEEDED/, `wajib melempar ROLLOVER_GUARD_EXCEEDED (aktual: ${limitErr})`);

        throw new Error(ROLLBACK_SENTINEL);
      }, { timeout: 20000 });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }

    // 4. Uji upsert_web_stock_item (carry-over negatif eksisting) dan open_web_stock_months_batch
    const [baseProp] = await db.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM public.properties ORDER BY created_at ASC LIMIT 1
    `;
    assert.ok(baseProp?.id, "minimal satu properti wajib tersedia di DB lokal");

    try {
      await db.$transaction(async (tx) => {
        const awi = await ensureUserInTx(tx, "awi", baseProp.id, "99999999-9999-4999-8999-999999990142");
        const gita = await ensureUserInTx(tx, "gita", baseProp.id, "99999999-9999-4999-8999-999999990143");
        const gm = await ensureUserInTx(tx, "gm", baseProp.id, "99999999-9999-4999-8999-999999990144");
        const direksi = await ensureUserInTx(tx, "direksi", baseProp.id, "99999999-9999-4999-8999-999999990145");

        // Siapkan bulan uji masa lampau agar aman terhadap batas bulan berjalan WIB
        const testPrevMonth = "2020-01-01";
        const testTargetMonth = "2020-02-01";
        const futureMonth = "2099-01-01";

        // Bersihkan bila ada sisa bulan 2020 untuk properti uji (dalam transaksi rollback)
        await tx.$executeRaw`
          DELETE FROM public.sheet_hk_months
          WHERE property_id = ${awi.property_id}::uuid
            AND period_month IN (${testPrevMonth}::date, ${testTargetMonth}::date)
        `;

        // Seed bulan sebelumnya hanya untuk 'kitchen' dan 'hk' (TIDAK untuk 'spa')
        await tx.$executeRaw`
          INSERT INTO public.sheet_hk_months (
            property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version
          ) VALUES
            (${awi.property_id}::uuid, 'kitchen', ${testPrevMonth}::date, 'Jan 2020', 'web:2020-01:1', 1, 0, '[]'::jsonb, 'web', 1),
            (${awi.property_id}::uuid, 'hk', ${testPrevMonth}::date, 'Jan 2020', 'web:2020-01:1', 1, 0, '[]'::jsonb, 'web', 1)
        `;
        // Seed item dengan stock_akhir = -5 di kitchen agar terbawa sebagai stock_awal = -5 pada bulan target
        await tx.$executeRaw`
          INSERT INTO public.sheet_hk_items (
            property_id, store, period_month, row_no, item_code, item_name, unit,
            stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
            average_price, last_price, stock_value, version
          ) VALUES
            (${awi.property_id}::uuid, 'kitchen', ${testPrevMonth}::date, 1, 'NEG-001', 'Bawang Merah', 'Kg', -5, 0, 0, 0, 0, -5, 30000, 30000, null, 1),
            (${awi.property_id}::uuid, 'hk', ${testPrevMonth}::date, 1, 'HK-001', 'Sabun Mandi', 'Pcs', 12, 0, 0, 0, 0, 12, 5000, 5000, 60000, 1)
        `;

        // 4.0. Tanpa autentikasi (auth.uid() IS NULL) wajib ditolak NO_PROPERTY
        const unauthErr = await expectSqlError(tx, "sp_batch_unauth", () =>
          tx.$queryRaw`SELECT public.open_web_stock_months_batch(ARRAY['hk']::text[], ${testTargetMonth}::date)`,
        );
        assert.match(unauthErr, /NO_PROPERTY/);

        // 4a. Akun read-only (gm & direksi) ditolak FORBIDDEN_READONLY oleh open_web_stock_months_batch
        for (const ro of [gm, direksi]) {
          await impersonateUserInTx(tx, ro);
          const roErr = await expectSqlError(tx, `sp_batch_${ro.email.split("@")[0]}`, () =>
            tx.$queryRaw`SELECT public.open_web_stock_months_batch(ARRAY['hk','kitchen']::text[], ${testTargetMonth}::date)`,
          );
          assert.match(roErr, /FORBIDDEN_READONLY|42501/i);
          await tx.$executeRaw`RESET ROLE`;
        }

        // 4b. Bulan masa depan, array > 40 elemen, dan array multi-dimensi wajib ditolak
        await impersonateUserInTx(tx, awi);
        const futErr = await expectSqlError(tx, "sp_batch_future", () =>
          tx.$queryRaw`SELECT public.open_web_stock_months_batch(ARRAY['hk']::text[], ${futureMonth}::date)`,
        );
        assert.match(futErr, /FUTURE_MONTH_NOT_ALLOWED/);

        const over40Stores = Array.from({ length: 41 }, (_, i) => (i % 2 === 0 ? "hk" : "kitchen"));
        const over40Err = await expectSqlError(tx, "sp_batch_over_40", () =>
          tx.$queryRaw`SELECT public.open_web_stock_months_batch(${over40Stores}::text[], ${testTargetMonth}::date)`,
        );
        assert.match(over40Err, /INVALID_STORES_BATCH/);

        const multiDimErr = await expectSqlError(tx, "sp_batch_multidim", () =>
          tx.$queryRawUnsafe(
            `SELECT public.open_web_stock_months_batch(ARRAY[['hk'],['kitchen']]::text[], '${testTargetMonth}'::date)`,
          ),
        );
        assert.match(multiDimErr, /INVALID_STORES_BATCH/);
        await tx.$executeRaw`RESET ROLE`;

        // 4b2. Email eksternal (@), UUID fallback (email kosong), dan username pensiun (owner) wajib ditolak
        //      baik di open_web_stock_months_batch maupun upsert_web_stock_item
        const untrustedActors = [
          { tag: "ext", id: "99999999-9999-4999-8999-999999990151", email: "attacker@gmail.com" },
          { tag: "uuid", id: "99999999-9999-4999-8999-999999990152", email: "" },
          { tag: "owner", id: "99999999-9999-4999-8999-999999990153", email: "owner@sanghyang-analytics.local" },
        ];
        for (const bad of untrustedActors) {
          await tx.$executeRaw`
            INSERT INTO auth.users (id, email, email_confirmed_at)
            VALUES (${bad.id}::uuid, ${bad.email || `${bad.id}@external.invalid`}, now())
            ON CONFLICT (id) DO NOTHING
          `;
          await tx.$executeRaw`
            INSERT INTO public.profiles (id, property_id, role)
            VALUES (${bad.id}::uuid, ${awi.property_id}::uuid, 'staff')
            ON CONFLICT (id) DO UPDATE SET property_id = excluded.property_id
          `;
          await impersonateUserInTx(tx, { id: bad.id, email: bad.email });
          const batchDeniedErr = await expectSqlError(tx, `sp_batch_bad_${bad.tag}`, () =>
            tx.$queryRaw`SELECT public.open_web_stock_months_batch(ARRAY['hk']::text[], ${testTargetMonth}::date)`,
          );
          assert.match(batchDeniedErr, /FORBIDDEN_STORE_ACCESS|42501/i, `batch wajib tolak ${bad.tag}`);

          const upsertDeniedErr = await expectSqlError(tx, `sp_upsert_bad_${bad.tag}`, () =>
            tx.$queryRaw`
              SELECT public.upsert_web_stock_item(
                'hk',
                ${testPrevMonth}::date,
                'ATK-01',
                'Item Uji Ditolak',
                'Pcs',
                1,
                1000,
                null,
                'create',
                'Uji tolak aktor tak sah'
              )
            `,
          );
          assert.match(upsertDeniedErr, /FORBIDDEN_STORE_ACCESS|42501/i, `upsert wajib tolak ${bad.tag}`);
          await tx.$executeRaw`RESET ROLE`;
        }

        // 4c. Akun departemen gita (hanya punya akses 'kitchen') mengirim ['spa', 'hk', 'kitchen', 'kitchen', 'dml']:
        //     hanya membuka 'kitchen' (abaikan 'hk' karena tanpa izin, 'spa' tanpa izin/tanpa bulan lalu, 'dml' bukan store stok)
        await impersonateUserInTx(tx, gita);
        const [gitaBatch] = await tx.$queryRaw<{ opened: string[] }[]>`
          SELECT public.open_web_stock_months_batch(
            ARRAY['spa', 'hk', 'kitchen', 'kitchen', 'dml']::text[],
            ${testTargetMonth}::date
          ) AS opened
        `;
        assert.deepEqual(gitaBatch.opened, ["kitchen"]);
        await tx.$executeRaw`RESET ROLE`;

        // 4d. Akun all_in awi mengirim ['spa', 'kitchen', 'hk'] (urutan tak terurut):
        //     'kitchen' sudah terbuka oleh gita -> dilewati; 'spa' tidak punya bulan lalu -> dilewati;
        //     hanya 'hk' yang baru dibuka; panggilan ulang idempoten mengembalikan []
        await impersonateUserInTx(tx, awi);
        const [awiBatch1] = await tx.$queryRaw<{ opened: string[] }[]>`
          SELECT public.open_web_stock_months_batch(
            ARRAY['spa', 'kitchen', 'hk']::text[],
            ${testTargetMonth}::date
          ) AS opened
        `;
        assert.deepEqual(awiBatch1.opened, ["hk"]);

        const [awiBatch2] = await tx.$queryRaw<{ opened: string[] }[]>`
          SELECT public.open_web_stock_months_batch(
            ARRAY['spa', 'kitchen', 'hk']::text[],
            ${testTargetMonth}::date
          ) AS opened
        `;
        assert.deepEqual(awiBatch2.opened, []);

        // Pastikan audit log pembukaan batch mencatat aktor sesi asli (p_system_actor = null, sehingga actor_user_id terisi)
        await tx.$executeRaw`RESET ROLE`;
        const [batchAudit] = await tx.$queryRaw<{ actor_user_id: string | null; actor_username: string | null; actor_role: string | null }[]>`
          SELECT actor_user_id::text AS actor_user_id, actor_username, actor_role
          FROM public.sheet_audit_logs
          WHERE property_id = ${awi.property_id}::uuid
            AND store = 'hk'
            AND period_key = ${testTargetMonth}
            AND action = 'month_open'
          ORDER BY created_at DESC
          LIMIT 1
        `;
        assert.equal(batchAudit?.actor_user_id, awi.id, "p_system_actor = null wajib merekam actor_user_id sesi asli");
        assert.equal(batchAudit?.actor_username, "awi");
        assert.notEqual(batchAudit?.actor_role, "system");
        await impersonateUserInTx(tx, awi);

        // 4e. Uji upsert_web_stock_item pada NEG-001 (stock_awal carry-over = -5 pada testTargetMonth)
        //     - Edit nama/harga sambil mempertahankan p_stock_awal = -5 -> BERHASIL, opening_locked tetap false
        const [okNegEdit] = await tx.$queryRaw<{ res: { period_month: string; item_code: string; created: boolean } }[]>`
          SELECT public.upsert_web_stock_item(
            'kitchen',
            ${testTargetMonth}::date,
            'NEG-001',
            'Bawang Merah Brebes',
            'Kg',
            -5,
            32000,
            1,
            'update',
            'Perbaiki nama & harga saat stok awal masih minus carry-over',
            1,
            32500
          ) AS res
        `;
        assert.deepEqual(okNegEdit.res, {
          period_month: testTargetMonth,
          item_code: "NEG-001",
          created: false,
        });

        const [afterNegEdit] = await tx.$queryRaw<{ opening_locked: boolean }[]>`
          SELECT opening_locked FROM public.sheet_hk_items
          WHERE property_id = ${awi.property_id}::uuid AND store = 'kitchen' AND period_month = ${testTargetMonth}::date AND item_code = 'NEG-001'
        `;
        assert.equal(afterNegEdit.opening_locked, false, "mempertahankan stock_awal negatif warisan tidak boleh mengunci opening_locked");

        //     - Nilai NULL / NaN / Infinity / -Infinity pada stock_awal wajib ditolak INVALID_STOCK_AWAL
        for (const badVal of ["NULL::numeric", "'NaN'::numeric", "'Infinity'::numeric", "'-Infinity'::numeric"]) {
          const badErr = await expectSqlError(tx, `sp_bad_num_${badVal.replace(/[^a-z]/gi, "")}`, () =>
            tx.$queryRawUnsafe(`
              SELECT public.upsert_web_stock_item(
                'kitchen',
                '${testTargetMonth}'::date,
                'NEG-001',
                'Bawang Merah Brebes',
                'Kg',
                ${badVal},
                32000,
                2,
                'update',
                'Coba angka tak valid'
              )
            `),
          );
          assert.match(badErr, /INVALID_STOCK_AWAL/, `${badVal} wajib ditolak INVALID_STOCK_AWAL`);
        }

        //     - Mengubah stock_awal ke nilai negatif BARU yang berbeda (-6) -> DITOLAK INVALID_STOCK_AWAL
        const diffNegErr = await expectSqlError(tx, "sp_diff_neg", () =>
          tx.$queryRaw`
            SELECT public.upsert_web_stock_item(
              'kitchen',
              ${testTargetMonth}::date,
              'NEG-001',
              'Bawang Merah Brebes',
              'Kg',
              -6,
              32000,
              2,
              'update',
              'Coba ubah ke minus baru'
            )
          `,
        );
        assert.match(diffNegErr, /INVALID_STOCK_AWAL/);

        //     - Membuat item baru dengan stock_awal negatif -> DITOLAK INVALID_STOCK_AWAL
        const createNegErr = await expectSqlError(tx, "sp_create_neg", () =>
          tx.$queryRaw`
            SELECT public.upsert_web_stock_item(
              'kitchen',
              ${testTargetMonth}::date,
              'NEG-NEW',
              'Item Minus Baru',
              'Kg',
              -1,
              10000,
              null,
              'create',
              'Coba buat barang minus'
            )
          `,
        );
        assert.match(createNegErr, /INVALID_STOCK_AWAL/);

        //     - Upsert item baru (tidak ada di DB) dengan stock_awal negatif -> DITOLAK INVALID_STOCK_AWAL
        const upsertNegErr = await expectSqlError(tx, "sp_upsert_neg", () =>
          tx.$queryRaw`
            SELECT public.upsert_web_stock_item(
              'kitchen',
              ${testTargetMonth}::date,
              'NEG-UPSERT-NEW',
              'Item Minus Upsert',
              'Kg',
              -2,
              10000,
              null,
              'upsert',
              'Coba upsert barang minus baru'
            )
          `,
        );
        assert.match(upsertNegErr, /INVALID_STOCK_AWAL/);

        //     - Mengoreksi stock_awal dari -5 ke 0 (opname non-negatif) -> BERHASIL
        const [okOpname] = await tx.$queryRaw<{ res: { period_month: string; item_code: string; created: boolean } }[]>`
          SELECT public.upsert_web_stock_item(
            'kitchen',
            ${testTargetMonth}::date,
            'NEG-001',
            'Bawang Merah Brebes',
            'Kg',
            0,
            32000,
            2,
            'update',
            'Opname nolkan stok minus'
          ) AS res
        `;
        assert.deepEqual(okOpname.res, {
          period_month: testTargetMonth,
          item_code: "NEG-001",
          created: false,
        });

        //     - Setelah stock_awal menjadi 0, mencoba mengubah kembali ke -5 -> DITOLAK INVALID_STOCK_AWAL
        const backNegErr = await expectSqlError(tx, "sp_back_neg", () =>
          tx.$queryRaw`
            SELECT public.upsert_web_stock_item(
              'kitchen',
              ${testTargetMonth}::date,
              'NEG-001',
              'Bawang Merah Brebes',
              'Kg',
              -5,
              32000,
              3,
              'update',
              'Coba kembalikan minus'
            )
          `,
        );
        assert.match(backNegErr, /INVALID_STOCK_AWAL/);

        await tx.$executeRaw`RESET ROLE`;

        const [negRow] = await tx.$queryRaw<{ stock_awal: string; opening_locked: boolean; content: string; last_price: string }[]>`
          SELECT stock_awal::text, opening_locked, content::text, last_price::text
          FROM public.sheet_hk_items
          WHERE property_id = ${awi.property_id}::uuid
            AND store = 'kitchen'
            AND period_month = ${testTargetMonth}::date
            AND item_code = 'NEG-001'
        `;
        assert.deepEqual(negRow, {
          stock_awal: "0",
          opening_locked: true,
          content: "1",
          last_price: "32500",
        });

        throw new Error(ROLLBACK_SENTINEL);
      }, { timeout: 20000 });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) throw err;
    }
  } finally {
    await db.$disconnect();
  }
});
