import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { isDashboardOnlyUser, isDataSheetsOnlyUser } from "@/lib/auth/capabilities";
import { timingSafeSecretMatch } from "@/lib/auth/cron-secret";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { getVhpCloudSyncOverview, ingestVhpCloudPayload } from "@/lib/vhp-cloud/ingest";
import { isMissingSyncStateTableError, vhpCloudIngestPayloadSchema } from "@/lib/vhp-cloud/schema";

export const maxDuration = 60;

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

function resolveAllowedSecrets(): string[] {
  const secrets = [process.env.VHP_INGEST_SECRET?.trim(), process.env.CRON_SECRET?.trim()].filter(
    (v): v is string => Boolean(v),
  );
  return [...new Set(secrets)];
}

function isAuthorizedBearer(request: NextRequest, allowedSecrets: readonly string[]): boolean {
  const header = request.headers.get("authorization");
  if (!header || !header.startsWith("Bearer ")) return false;
  const token = header.slice(7).trim();
  if (!token) return false;
  return allowedSecrets.some((secret) => timingSafeSecretMatch(token, secret));
}

function resolveDefaultPropertyId(): string | null {
  return process.env.SHEETS_PROPERTY_ID?.trim() || process.env.MARKETING_PROPERTY_ID?.trim() || null;
}

/**
 * Status sinkronisasi VHP Cloud terakhir (murni baca-saja, tanpa nominal rupiah dan tanpa PII).
 * Dapat dipanggil oleh worker headless memakai Bearer VHP_INGEST_SECRET/CRON_SECRET atau pengguna terlogin.
 */
export async function GET(request: NextRequest) {
  const allowedSecrets = resolveAllowedSecrets();
  const bearerOk = allowedSecrets.length > 0 && isAuthorizedBearer(request, allowedSecrets);

  let propertyId: string | null = null;
  if (bearerOk) {
    propertyId = resolveDefaultPropertyId();
  } else {
    const me = await currentUser();
    if (!me?.propertyId) {
      return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    }
    if (!me.username?.trim() || isDataSheetsOnlyUser(me.username) || isDashboardOnlyUser(me.username)) {
      return NextResponse.json(
        { ok: false, error: "Anda tidak memiliki izin untuk mengakses fitur ini." },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
    propertyId = me.propertyId;
  }

  if (!propertyId) {
    return NextResponse.json(
      { ok: false, error: "SHEETS_PROPERTY_ID atau MARKETING_PROPERTY_ID wajib diisi." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const overview = await getVhpCloudSyncOverview(propertyId);
    return NextResponse.json({ ok: true, ...overview }, { status: 200, headers: NO_STORE_HEADERS });
  } catch (error) {
    if (isMissingSyncStateTableError(error)) {
      return NextResponse.json(
        { ok: false, error: "Tabel vhp_cloud_sync_state belum tersedia di basis data (migrasi 0103 belum diterapkan)." },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
    console.error("[vhp-cloud] Gagal membaca status sinkronisasi:", error instanceof Error ? error.message : String(error));
    return NextResponse.json(
      { ok: false, error: "Gagal membaca status sinkronisasi VHP Cloud." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

/**
 * Endpoint ingest terautentikasi untuk worker headless VHP Cloud (100% read-only di hulu VHP Cloud).
 * Memverifikasi Authorization: Bearer <VHP_INGEST_SECRET | CRON_SECRET> dengan timingSafeEqual,
 * memvalidasi payload ketat (Zod + pii_masked=true), menegakkan OCC (expected_version -> 409),
 * menyimpan secara idempoten, serta menginvalidasi seluruh cache dasbor & Knowledge Graph.
 */
export async function POST(request: NextRequest) {
  const allowedSecrets = resolveAllowedSecrets();
  const defaultPropertyId = resolveDefaultPropertyId();
  if (allowedSecrets.length === 0 || !defaultPropertyId) {
    return NextResponse.json(
      { ok: false, error: "VHP_INGEST_SECRET/CRON_SECRET dan SHEETS_PROPERTY_ID wajib diisi." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }

  if (!isAuthorizedBearer(request, allowedSecrets)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Payload JSON tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = vhpCloudIngestPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: "Validasi payload VHP Cloud gagal.",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      { status: 422, headers: NO_STORE_HEADERS },
    );
  }

  // Batasi lingkup penyewa: token Bearer hanya sah untuk properti yang terkonfigurasi di server.
  if (parsed.data.property_id && parsed.data.property_id !== defaultPropertyId) {
    return NextResponse.json(
      { ok: false, error: "property_id payload tidak cocok dengan properti yang diizinkan server." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const result = await ingestVhpCloudPayload(parsed.data, defaultPropertyId);
  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        ...(result.currentVersion !== undefined ? { currentVersion: result.currentVersion } : {}),
      },
      { status: result.status, headers: NO_STORE_HEADERS },
    );
  }

  // Hemat kuota ISR/Runtime Cache Vercel: lewati semua invalidasi saat dryRun atau idempotentHit (0 perubahan).
  // Invalidasi penuh hanya bila data operasional weekly_* berubah (meetingId !== null);
  // bila hanya Daily Inventory / Master Barang / Resep POS yang berubah (dailyInventoryPosted > 0 atau stream katalog),
  // segarkan CACHE_TAGS.sheets + /data-sheets agar halaman stok tidak menampilkan cache basi.
  if (!result.dryRun && !result.idempotentHit) {
    const touchedDailyInventory =
      (result.dailyInventoryPosted ?? 0) > 0 ||
      Boolean(result.posAuditMutated) ||
      Boolean(result.inventoryTransfersMutated) ||
      Boolean(result.inventoryAuditMutated) ||
      result.streamsApplied.includes("inventory-master") ||
      result.streamsApplied.includes("pos-recipes") ||
      result.streamsApplied.includes("inventory-transfers") ||
      result.streamsApplied.includes("inventory-audit");
    if (result.meetingId !== null || result.pnlChanged) {
      invalidateTags(INVALIDATION_GROUPS.forVhpMutation(result.propertyId));
      clearKnowledgeGraphGroundingMemo();
      revalidatePath("/");
      revalidatePath("/data-sheets");
      revalidatePath("/riwayat");
      revalidatePath("/pengaturan");
      revalidatePath("/marketing");
      revalidatePath("/laporan-resort");
      revalidatePath("/knowledge-graph");
    } else if (touchedDailyInventory) {
      invalidateTags(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(result.propertyId));
      clearKnowledgeGraphGroundingMemo();
      if ((result.dailyInventoryPosted ?? 0) > 0 || (result.counts.posOutDeleted ?? 0) > 0) {
        revalidatePath("/");
      }
      revalidatePath("/data-sheets");
      revalidatePath("/knowledge-graph");
    } else {
      invalidateTags(INVALIDATION_GROUPS.forVhpSyncStateOnly(result.propertyId));
      clearKnowledgeGraphGroundingMemo();
      revalidatePath("/knowledge-graph");
    }
  }

  return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
}
