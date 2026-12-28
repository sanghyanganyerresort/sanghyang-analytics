import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { isDashboardOnlyUser, isDataSheetsOnlyUser, isStrictDataSheetsOnlyUser } from "@/lib/auth/capabilities";
import { timingSafeSecretMatch } from "@/lib/auth/cron-secret";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { getVhpCloudSyncOverview, ingestVhpCloudPayload } from "@/lib/vhp-cloud/ingest";
import { isMissingSyncStateTableError, vhpCloudIngestPayloadSchema } from "@/lib/vhp-cloud/schema";

export const maxDuration = 60;

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;
const gunzipAsync = promisify(gunzip);
/** Batas dekompresi aman anti gzip-bomb (payload katalog normal < 5 MB). */
const MAX_DECOMPRESSED_BODY_BYTES = 20 * 1024 * 1024;

type ParsedBodyResult =
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413 | 415; error: string };

async function parseIngestRequestBody(request: NextRequest): Promise<ParsedBodyResult> {
  const rawEncoding = request.headers.get("content-encoding") ?? "";
  const encodings = rawEncoding
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  if (encodings.length === 0 || (encodings.length === 1 && encodings[0] === "identity")) {
    try {
      return { ok: true, data: await request.json() };
    } catch {
      return { ok: false, status: 400, error: "Payload JSON tidak valid." };
    }
  }

  if (encodings.length === 1 && (encodings[0] === "gzip" || encodings[0] === "x-gzip")) {
    let rawBuf: Buffer;
    try {
      rawBuf = Buffer.from(await request.arrayBuffer());
    } catch {
      return { ok: false, status: 400, error: "Body gzip tidak dapat dibaca." };
    }
    if (rawBuf.length === 0) {
      return { ok: false, status: 400, error: "Payload gzip kosong." };
    }
    // Cek magic byte RFC 1952 (0x1f 0x8b): bila reverse proxy di hulu sudah mendekompresi body secara transparan
    // tanpa mencabut header Content-Encoding: gzip, hanya terima objek JSON valid yang masih di bawah batas ukuran.
    const hasGzipMagic = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
    if (!hasGzipMagic) {
      if (rawBuf.length > MAX_DECOMPRESSED_BODY_BYTES) {
        return { ok: false, status: 413, error: "Ukuran payload hasil dekompresi melebihi batas aman server." };
      }
      const trimmedText = rawBuf.toString("utf-8").trimStart();
      if (trimmedText.startsWith("{")) {
        try {
          const parsedObj: unknown = JSON.parse(trimmedText);
          if (parsedObj !== null && typeof parsedObj === "object" && !Array.isArray(parsedObj)) {
            return { ok: true, data: parsedObj };
          }
        } catch {
          // Jatuh ke 400 di bawah bila bukan objek JSON sah.
        }
      }
      return { ok: false, status: 400, error: "Payload gzip tidak valid." };
    }
    let decompressed: Buffer;
    try {
      decompressed = await gunzipAsync(rawBuf, { maxOutputLength: MAX_DECOMPRESSED_BODY_BYTES });
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === "ERR_BUFFER_TOO_LARGE") {
        return { ok: false, status: 413, error: "Ukuran payload hasil dekompresi melebihi batas aman server." };
      }
      return { ok: false, status: 400, error: "Payload gzip tidak valid." };
    }
    try {
      return { ok: true, data: JSON.parse(decompressed.toString("utf-8")) };
    } catch {
      return { ok: false, status: 400, error: "Payload JSON di dalam gzip tidak valid." };
    }
  }

  return { ok: false, status: 415, error: "Content-Encoding tidak didukung (hanya gzip atau JSON biasa)." };
}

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
    if (
      !me.username?.trim() ||
      isDataSheetsOnlyUser(me.username) ||
      isStrictDataSheetsOnlyUser(me.username) ||
      isDashboardOnlyUser(me.username)
    ) {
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

  const bodyResult = await parseIngestRequestBody(request);
  if (!bodyResult.ok) {
    return NextResponse.json(
      { ok: false, error: bodyResult.error },
      { status: bodyResult.status, headers: NO_STORE_HEADERS },
    );
  }
  const rawBody = bodyResult.data;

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
  // Invalidasi penuh hanya bila data operasional weekly_* atau P&L berubah;
  // invalidasi Daily Inventory (/data-sheets) hanya dijalankan bila baris stok/katalog/audit benar-benar berubah (mutated = true).
  if (!result.dryRun && !result.idempotentHit) {
    const hasCatalogStream =
      result.streamsApplied.includes("inventory-master") || result.streamsApplied.includes("pos-recipes");
    const catalogActuallyMutated =
      result.catalogMutated !== undefined ? result.catalogMutated : hasCatalogStream;
    const transfersActuallyMutated =
      result.inventoryTransfersMutated !== undefined
        ? result.inventoryTransfersMutated
        : result.streamsApplied.includes("inventory-transfers");
    const auditActuallyMutated =
      result.inventoryAuditMutated !== undefined
        ? result.inventoryAuditMutated
        : result.streamsApplied.includes("inventory-audit");
    const touchedRoomBreakdown = Boolean(result.occupancyChanged || result.reportArchiveChanged);
    const touchedMarketingDemographics = Boolean(result.demographicsChanged);
    const touchedDailyInventory =
      (result.dailyInventoryPosted ?? 0) > 0 ||
      Boolean(result.posAuditMutated) ||
      catalogActuallyMutated ||
      transfersActuallyMutated ||
      auditActuallyMutated ||
      touchedRoomBreakdown ||
      touchedMarketingDemographics;
    if (result.meetingId !== null || result.pnlChanged) {
      invalidateTags(INVALIDATION_GROUPS.forVhpMutation(result.propertyId));
      clearKnowledgeGraphGroundingMemo();
      revalidatePath("/");
      revalidatePath("/data-sheets");
      revalidatePath("/jadwal-marketing");
      revalidatePath("/pantauan-harian");
      revalidatePath("/riwayat");
      revalidatePath("/pengaturan");
      revalidatePath("/marketing");
      revalidatePath("/laporan-resort");
      revalidatePath("/knowledge-graph");
    } else if (touchedDailyInventory) {
      invalidateTags(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(result.propertyId));
      clearKnowledgeGraphGroundingMemo();
      if (
        (result.dailyInventoryPosted ?? 0) > 0 ||
        (result.counts.posOutDeleted ?? 0) > 0 ||
        result.occupancyChanged
      ) {
        revalidatePath("/");
      }
      if (result.reportArchiveChanged) {
        revalidatePath("/laporan-resort");
      }
      if (touchedMarketingDemographics) {
        revalidatePath("/marketing");
      }
      revalidatePath("/data-sheets");
      revalidatePath("/jadwal-marketing");
      revalidatePath("/pantauan-harian");
      revalidatePath("/knowledge-graph");
    } else {
      invalidateTags(INVALIDATION_GROUPS.forVhpSyncStateOnly(result.propertyId));
      clearKnowledgeGraphGroundingMemo();
      revalidatePath("/knowledge-graph");
    }
  }

  return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
}
