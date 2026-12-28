import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { canPullDataSheets } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { getVhpCloudSyncOverview } from "@/lib/vhp-cloud/ingest";
import { getLatestVhpWorkflowRun } from "@/lib/vhp-cloud/sync-trigger";

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

/**
 * Status sinkronisasi VHP Cloud untuk tombol "Tarik Data Sekarang" pada /data-sheets.
 * Terbuka bagi akun yang boleh menekan tombol itu (`canPullDataSheets`).
 */
export async function GET(request?: NextRequest) {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (!canPullDataSheets(me.username)) {
    return NextResponse.json(
      { ok: false, error: "Anda tidak memiliki izin untuk memantau sinkronisasi VHP Cloud." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const target = process.env.SHEETS_PROPERTY_ID?.trim() || me.propertyId;
  if (target !== me.propertyId) {
    return NextResponse.json({ ok: false, error: "Properti tidak sesuai." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  const shouldRevalidate = request?.nextUrl?.searchParams.get("revalidate") === "1";

  try {
    const [overview, workflowRun] = await Promise.all([
      getVhpCloudSyncOverview(target),
      getLatestVhpWorkflowRun().catch(() => null),
    ]);
    if (shouldRevalidate) {
      invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(target));
      clearKnowledgeGraphGroundingMemo();
      revalidatePath("/data-sheets");
      revalidatePath("/");
      revalidatePath("/jadwal-marketing");
      revalidatePath("/marketing");
      revalidatePath("/knowledge-graph");
      revalidatePath("/pantauan-harian");
      revalidatePath("/laporan-resort");
      revalidatePath("/riwayat");
      revalidatePath("/pengaturan");
    }
    return NextResponse.json(
      {
        ok: true,
        businessDate: overview.businessDate,
        lastSyncedAt: overview.lastSyncedAt,
        lastChangedAt: overview.lastChangedAt,
        version: overview.version,
        workflowRun,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error("[api/data-sheets/vhp-sync] Gagal memeriksa status VHP Cloud:", err);
    return NextResponse.json(
      { ok: false, error: "Gagal memeriksa status VHP Cloud." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
