"use server";

import { revalidatePath } from "next/cache";
import { canEditDataSheets, isDataSheetsOnlyUser, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { syncAllSheets, type SourceSyncResult } from "@/lib/sheets/sync";
import { triggerVhpCloudSyncForDataSheets, type VhpSyncDispatchState } from "@/lib/vhp-cloud/sync-trigger";

const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";

/** "Tarik Data Sekarang": menyinkronkan Google Sheet DML dan memicu sinkronisasi VHP Cloud baca-saja untuk properti pengguna. */
export async function syncSheetsNow(): Promise<
  { ok: true; results: SourceSyncResult[]; vhpSync: VhpSyncDispatchState } | { ok: false; error: string }
> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Sesi atau properti belum tersedia." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (isDataSheetsOnlyUser(me.username) || !canEditDataSheets(me.username)) {
    return { ok: false, error: "Akses tarik seluruh Google Sheets hanya diizinkan untuk akun Trian, Demon, dan Farras." };
  }
  // The sheet ids in env belong to one property; never pull them into another.
  const target = process.env.SHEETS_PROPERTY_ID?.trim();
  if (!target) return { ok: false, error: "SHEETS_PROPERTY_ID belum diisi di pengaturan server." };
  if (me.propertyId !== target) return { ok: false, error: "Google Sheets ini bukan milik properti Anda." };
  const [sheetResults, vhpOutcome] = await Promise.all([
    syncAllSheets(target),
    triggerVhpCloudSyncForDataSheets(target),
  ]);
  const results: SourceSyncResult[] = [...sheetResults, vhpOutcome.result];
  invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(target));
  clearKnowledgeGraphGroundingMemo();
  revalidatePath("/data-sheets");
  revalidatePath("/");
  revalidatePath("/pengaturan");
  revalidatePath("/marketing");
  revalidatePath("/knowledge-graph");
  return { ok: true, results, vhpSync: vhpOutcome.vhpSync };
}
