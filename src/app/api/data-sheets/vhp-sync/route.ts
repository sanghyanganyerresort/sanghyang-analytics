import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { canEditDataSheets, isDataSheetsOnlyUser, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { getVhpCloudSyncOverview } from "@/lib/vhp-cloud/ingest";
import { getLatestVhpWorkflowRun } from "@/lib/vhp-cloud/sync-trigger";

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

/**
 * Status sinkronisasi VHP Cloud untuk tombol "Tarik Data Sekarang" pada /data-sheets.
 * Hanya dapat diakses oleh editor penuh Data Sheets (trian, demon, farras).
 */
export async function GET(request?: NextRequest) {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (isReadOnlyUser(me.username) || isDataSheetsOnlyUser(me.username) || !canEditDataSheets(me.username)) {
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
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Gagal memeriksa status VHP Cloud." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
