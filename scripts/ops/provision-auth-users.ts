/**
 * Skrip provisioning akun Sanghyang Analytics yang idempoten dan aman terhadap produksi.
 *
 * Contoh pakai (sandi dikirim lewat stdin JSON, tidak pernah ditanam di kode atau argv):
 *   1. Cermin akun ke PostgreSQL lokal (127.0.0.1:55432, aman tanpa menyentuh Supabase Cloud):
 *      echo '[{"username":"fadil"},{"username":"farras"}]' | \
 *        node --env-file=.env.development.local node_modules/tsx/dist/cli.mjs \
 *        scripts/ops/provision-auth-users.ts --target local --from-stdin
 *
 *   2. Uji kering status akun di Supabase Auth (baca-saja):
 *      echo '[{"username":"fadil"},{"username":"farras"}]' | \
 *        node --env-file=.env.local node_modules/tsx/dist/cli.mjs \
 *        scripts/ops/provision-auth-users.ts --target supabase-auth --dry-run --from-stdin
 *
 *   3. Provision akun nyata ke Supabase Auth + selaraskan UUID ke PostgreSQL lokal (khusus pemilik):
 *      printf '%s\n' '[{"username":"fadil","password":"..."},{"username":"farras","password":"..."}]' | \
 *        ALLOW_PRODUCTION_WRITE=1 node --env-file=.env.local node_modules/tsx/dist/cli.mjs \
 *        scripts/ops/provision-auth-users.ts --target supabase-auth --confirm-supabase-auth --from-stdin
 */
import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { createClient } from "@supabase/supabase-js";
import {
  assertSupabaseProvisionAllowed,
  parseProvisionSpecsJson,
  type NormalizedProvisionUser,
} from "@/lib/auth/provision-users";
import { assertLocalWorkDatabase } from "./local-db-guard";

type ProvisionTarget = "local" | "supabase-auth";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

function parseCliArgs(argv: string[]) {
  let target: ProvisionTarget = "local";
  let fromStdin = false;
  let dryRun = false;
  let confirmSupabaseAuth = false;
  let mirrorLocal = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target") {
      const next = argv[i + 1];
      if (next !== "local" && next !== "supabase-auth") {
        throw new Error(`--target harus "local" atau "supabase-auth", diterima: "${next ?? ""}".`);
      }
      target = next;
      i += 1;
    } else if (arg === "--from-stdin") {
      fromStdin = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--confirm-supabase-auth") {
      confirmSupabaseAuth = true;
    } else if (arg === "--mirror-local") {
      mirrorLocal = true;
    } else {
      throw new Error(`Argumen tidak dikenal: ${arg}`);
    }
  }
  return { target, fromStdin, dryRun, confirmSupabaseAuth, mirrorLocal };
}

async function mirrorUsersToLocalPostgres(
  users: Array<Pick<NormalizedProvisionUser, "username" | "email" | "role"> & { id?: string }>,
  dryRun: boolean,
): Promise<void> {
  assertLocalWorkDatabase(process.env);
  const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  try {
    const properties = await prisma.$queryRawUnsafe<Array<{ id: string; name: string }>>(
      "SELECT id::text, name FROM public.properties ORDER BY created_at LIMIT 1",
    );
    const property = properties[0];
    if (!property) {
      throw new Error("Tabel public.properties lokal kosong; tidak ada properti tujuan.");
    }

    for (const user of users) {
      const existing = await prisma.$queryRawUnsafe<Array<{ id: string; email: string }>>(
        "SELECT id::text, email FROM auth.users WHERE lower(email) = lower($1) LIMIT 1",
        user.email,
      );
      const current = existing[0];
      const desiredId = user.id ?? current?.id ?? crypto.randomUUID();

      if (dryRun) {
        console.log(
          `[dry-run][local] ${user.username} (${user.email}) -> ${current ? `sudah ada (${current.id})` : `akan dibuat (${desiredId})`}`,
        );
        continue;
      }

      if (current && user.id && current.id !== user.id) {
        // Selaraskan UUID cermin lokal ke UUID resmi Supabase Auth secara atomik (hapus dulu agar tidak bentrok unique email).
        await prisma.$transaction([
          prisma.$executeRawUnsafe("DELETE FROM auth.users WHERE id = $1::uuid", current.id),
          prisma.$executeRawUnsafe(
            "INSERT INTO auth.users (id, email, role, created_at, updated_at, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, banned_until) VALUES ($1::uuid, $2, 'authenticated', now(), now(), now(), '{\"provider\":\"email\",\"providers\":[\"email\"]}'::jsonb, '{\"email_verified\":true}'::jsonb, null) ON CONFLICT (id) DO NOTHING",
            user.id,
            user.email,
          ),
          prisma.$executeRawUnsafe(
            "INSERT INTO public.profiles (id, property_id, role, active) VALUES ($1::uuid, $2::uuid, $3, true) ON CONFLICT (id) DO UPDATE SET property_id = excluded.property_id, role = excluded.role, active = true, updated_at = now()",
            user.id,
            property.id,
            user.role,
          ),
        ]);
        console.log(`[local] diselaraskan UUID ${user.username} (${user.email}) -> ${user.id}`);
        continue;
      }

      if (!current) {
        await prisma.$executeRawUnsafe(
          "INSERT INTO auth.users (id, email, role, created_at, updated_at, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, banned_until) VALUES ($1::uuid, $2, 'authenticated', now(), now(), now(), '{\"provider\":\"email\",\"providers\":[\"email\"]}'::jsonb, '{\"email_verified\":true}'::jsonb, null) ON CONFLICT (id) DO NOTHING",
          desiredId,
          user.email,
        );
      }

      await prisma.$executeRawUnsafe(
        "INSERT INTO public.profiles (id, property_id, role, active) VALUES ($1::uuid, $2::uuid, $3, true) ON CONFLICT (id) DO UPDATE SET property_id = excluded.property_id, role = excluded.role, active = true, updated_at = now()",
        desiredId,
        property.id,
        user.role,
      );

      console.log(
        `[local] ${current ? "sudah ada (diperbarui profil)" : "dibuat"}: ${user.username} (${user.email}) · id=${desiredId} · property=${property.name}`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function provisionSupabaseAuthUsers(
  users: NormalizedProvisionUser[],
  opts: { dryRun: boolean; confirmed: boolean; mirrorLocal: boolean },
): Promise<void> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!supabaseUrl || !secretKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL dan SUPABASE_SECRET_KEY wajib diisi.");
  }

  if (!opts.dryRun) {
    assertSupabaseProvisionAllowed({
      supabaseUrl,
      env: process.env,
      confirmed: opts.confirmed,
    });
  }

  const admin = createClient(supabaseUrl, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: listData, error: listErr } = await admin.auth.admin.listUsers({ perPage: 1000 });
  if (listErr) throw new Error(`Gagal membaca daftar user Supabase Auth: ${listErr.message}`);

  const existingByEmail = new Map(
    listData.users
      .filter((u) => Boolean(u.email))
      .map((u) => [u.email!.trim().toLowerCase(), u]),
  );

  const { data: propsRows, error: propsErr } = await admin
    .from("properties")
    .select("id, name")
    .order("created_at", { ascending: true })
    .limit(1);
  if (propsErr) throw new Error(`Gagal membaca public.properties Supabase: ${propsErr.message}`);
  const primaryProperty = propsRows?.[0] as { id: string; name: string } | undefined;

  const syncedRecords: Array<Pick<NormalizedProvisionUser, "username" | "email" | "role"> & { id: string }> = [];

  for (const spec of users) {
    const existing = existingByEmail.get(spec.email);
    if (opts.dryRun) {
      console.log(
        `[dry-run][supabase-auth] ${spec.username} (${spec.email}, role=${spec.role}) -> ${existing ? `sudah ada (${existing.id})` : "belum ada, akan dibuat"}`,
      );
      continue;
    }

    let userId: string;
    if (existing) {
      const { error: updateErr } = await admin.auth.admin.updateUserById(existing.id, {
        password: spec.password,
        email_confirm: true,
        ban_duration: "none",
      });
      if (updateErr) {
        throw new Error(`Gagal memperbarui user "${spec.username}": ${updateErr.message}`);
      }
      userId = existing.id;
      console.log(`[supabase-auth] diperbarui: ${spec.username} (${spec.email}) · id=${userId}`);
    } else {
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: spec.email,
        password: spec.password,
        email_confirm: true,
      });
      if (createErr || !created.user) {
        throw new Error(`Gagal membuat user "${spec.username}": ${createErr?.message ?? "user kosong"}`);
      }
      userId = created.user.id;
      console.log(`[supabase-auth] dibuat: ${spec.username} (${spec.email}) · id=${userId}`);
    }

    // Pastikan role dan property_id pada public.profiles Supabase cocok (mis. farras=admin, fadil=staff).
    const profilePayload: Record<string, unknown> = {
      id: userId,
      role: spec.role,
      active: true,
      ...(primaryProperty ? { property_id: primaryProperty.id } : {}),
    };
    const { error: profErr } = await admin
      .from("profiles")
      .upsert(profilePayload, { onConflict: "id" });
    if (profErr) {
      throw new Error(`Gagal menyelaraskan profil Supabase "${spec.username}": ${profErr.message}`);
    }
    console.log(
      `[supabase-profile] diselaraskan: ${spec.username} · role=${spec.role} · property=${primaryProperty?.name ?? "(existing)"}`,
    );

    syncedRecords.push({ ...spec, id: userId });
  }

  if (!opts.dryRun && opts.mirrorLocal && syncedRecords.length > 0) {
    await mirrorUsersToLocalPostgres(syncedRecords, false);
  }
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.fromStdin) {
    throw new Error("Kirim spesifikasi akun lewat stdin JSON menggunakan flag --from-stdin.");
  }
  const rawInput = await readStdin();
  const requirePassword = cli.target === "supabase-auth" && !cli.dryRun;
  const specs = parseProvisionSpecsJson(rawInput, { requirePassword });

  if (cli.target === "local") {
    await mirrorUsersToLocalPostgres(specs, cli.dryRun);
  } else {
    await provisionSupabaseAuthUsers(specs, {
      dryRun: cli.dryRun,
      confirmed: cli.confirmSupabaseAuth,
      mirrorLocal: cli.mirrorLocal,
    });
  }
}

main().catch((err: unknown) => {
  console.error(`[provision-auth-users] Gagal: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
