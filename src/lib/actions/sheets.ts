"use server";

import { revalidatePath } from "next/cache";
import { allowedDataSheetTabsForUser, canPullDataSheets, formatDisplayUsername, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { syncAllSheets, type SourceSyncResult } from "@/lib/sheets/sync";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  triggerVhpCloudSyncForDataSheets,
  type RecentVhpDispatchContext,
  type VhpSyncDispatchState,
} from "@/lib/vhp-cloud/sync-trigger";

const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";
const PULL_FORBIDDEN_MESSAGE = "Akun ini tidak bisa menarik data. Tombol ini untuk akun yang mengisi Daily Inventory.";

/**
 * Batas putaran dalam satu tekanan: tarikan pertama ditambah ulangan untuk akun yang mengantre selama tarikan berjalan.
 * Antrean yang tersisa sesudah batas ini tetap terlayani karena akun itu menekan ulang otomatis begitu kunci lepas.
 */
const MAX_PULL_ROUNDS = 3;

/** Sama dengan nilai bawaan p_lease_seconds di data_pull_begin (0122): tarikan yang lebih lama dianggap macet. */
const PULL_LEASE_MS = 240_000;

export type DataPullVhpSyncSnapshot = {
  state: VhpSyncDispatchState["state"];
  runId: number | null;
  beforeRunId: number | null;
  beforeLastSyncedAt: string | null;
};

export type DataPullQueueStatus = {
  running: boolean;
  runningBy: string | null;
  /** Masih ada permintaan antre yang belum terlayani setelah kunci lepas; akun yang mengantre menekan ulang sendiri. */
  pending: boolean;
  /** Konteks dispatch VHP Cloud dari tarikan terakhir yang baru selesai (<= PULL_LEASE_MS), untuk polling akun antrean. */
  lastVhpSync: DataPullVhpSyncSnapshot | null;
};

export type SyncSheetsNowResult =
  | { ok: true; queued: false; results: SourceSyncResult[]; vhpSync: VhpSyncDispatchState }
  | { ok: true; queued: true; runningBy: string | null; queuedAt: string }
  | { ok: false; error: string };

async function resolvePullTarget(): Promise<{ propertyId: string; username: string } | { error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) return { error: "Sesi atau properti belum tersedia." };
  if (isReadOnlyUser(me.username)) return { error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canPullDataSheets(me.username)) return { error: PULL_FORBIDDEN_MESSAGE };
  // The sheet ids in env belong to one property; never pull them into another.
  const target = process.env.SHEETS_PROPERTY_ID?.trim();
  if (!target) return { error: "SHEETS_PROPERTY_ID belum diisi di pengaturan server." };
  if (me.propertyId !== target) return { error: "Google Sheets ini bukan milik properti Anda." };
  return { propertyId: target, username: me.username.trim().toLowerCase() };
}

function displayName(username: string | null | undefined): string | null {
  return username ? formatDisplayUsername(username) : null;
}

function serializeVhpSyncSnapshot(vhpSync: VhpSyncDispatchState | undefined): DataPullVhpSyncSnapshot | null {
  if (!vhpSync) return null;
  return {
    state: vhpSync.state,
    runId: typeof vhpSync.runId === "number" ? vhpSync.runId : null,
    beforeRunId: typeof vhpSync.beforeRunId === "number" ? vhpSync.beforeRunId : null,
    beforeLastSyncedAt: typeof vhpSync.beforeLastSyncedAt === "string" ? vhpSync.beforeLastSyncedAt : null,
  };
}

function parseVhpSyncSnapshot(raw: unknown): DataPullVhpSyncSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const state = obj.state;
  if (
    state !== "completed" &&
    state !== "queued" &&
    state !== "in_progress" &&
    state !== "not_configured" &&
    state !== "error"
  ) {
    return null;
  }
  return {
    state,
    runId: typeof obj.runId === "number" ? obj.runId : null,
    beforeRunId: typeof obj.beforeRunId === "number" ? obj.beforeRunId : null,
    beforeLastSyncedAt: typeof obj.beforeLastSyncedAt === "string" ? obj.beforeLastSyncedAt : null,
  };
}

function summarizePullErrors(results: readonly SourceSyncResult[], vhpSync: VhpSyncDispatchState): string | null {
  const failed = results.filter((r) => r.status === "error");
  if (failed.length === 0 && vhpSync.state !== "error") return null;
  const msg = failed
    .map((r) => `${r.label}: ${r.message}`)
    .join("; ")
    .trim();
  return (msg || "Sinkronisasi VHP Cloud gagal.").slice(0, 300);
}

async function pullOnce(propertyId: string, recentDispatch?: RecentVhpDispatchContext | null) {
  const [sheetResults, vhpOutcome] = await Promise.all([
    syncAllSheets(propertyId),
    recentDispatch
      ? triggerVhpCloudSyncForDataSheets(propertyId, { recentDispatch })
      : triggerVhpCloudSyncForDataSheets(propertyId),
  ]);
  return { results: [...sheetResults, vhpOutcome.result] as SourceSyncResult[], vhpSync: vhpOutcome.vhpSync };
}

/**
 * "Tarik Data Sekarang": menyinkronkan Google Sheet DML dan memicu sinkronisasi VHP Cloud baca-saja untuk properti
 * pengguna. Tarikan berjalan satu per satu lewat `data_pull_queue` (migrasi 0122): bila akun lain sedang menarik,
 * permintaan ini masuk antrean dan tarikan yang berjalan mengulang sekali lagi untuknya.
 */
export async function syncSheetsNow(): Promise<SyncSheetsNowResult> {
  const target = await resolvePullTarget();
  if ("error" in target) return { ok: false, error: target.error };
  const { propertyId, username } = target;
  const admin = createAdminClient();

  const begin = await admin.rpc("data_pull_begin", { p_property: propertyId, p_username: username });
  if (begin.error) return { ok: false, error: `Antrean tarik data gagal dibaca: ${begin.error.message}` };
  const beginState = begin.data as { state?: string; running_by?: string | null; lease_token?: string | null } | null;
  if (beginState?.state === "queued") {
    return { ok: true, queued: true, runningBy: displayName(beginState.running_by), queuedAt: new Date().toISOString() };
  }
  const leaseToken = typeof beginState?.lease_token === "string" ? beginState.lease_token : null;

  let last: Awaited<ReturnType<typeof pullOnce>> | null = null;
  let recentDispatch: RecentVhpDispatchContext | null = null;
  try {
    for (let round = 1; round <= MAX_PULL_ROUNDS; round += 1) {
      last = await pullOnce(propertyId, recentDispatch);
      const vhpResult = last.results.find((r) => r.source === "vhp_cloud");
      if (vhpResult?.status === "changed" && last.vhpSync?.state === "queued" && last.vhpSync.runId === undefined) {
        recentDispatch = {
          beforeRunId: last.vhpSync.beforeRunId ?? null,
          dispatchedAtMs: Date.now(),
          beforeLastSyncedAt: last.vhpSync.beforeLastSyncedAt ?? null,
        };
      }
      const roundError = summarizePullErrors(last.results, last.vhpSync);
      const roundSucceeded = roundError === null;
      const finish = await admin.rpc("data_pull_finish", {
        p_property: propertyId,
        p_allow_rerun: roundSucceeded && round < MAX_PULL_ROUNDS,
        p_lease_token: leaseToken,
        p_succeeded: roundSucceeded,
        p_error: roundError,
        p_vhp_sync: roundSucceeded ? serializeVhpSyncSnapshot(last.vhpSync) : null,
      });
      if (finish.error) throw new Error(`Antrean tarik data gagal diperbarui: ${finish.error.message}`);
      if (!roundSucceeded) break;
      const finishState = (finish.data as { state?: string } | null)?.state;
      if (finishState !== "rerun") break;
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Gagal menarik data.";
    // Lepas kunci hanya jika masih milik sesi ini (`p_lease_token`) dan pertahankan flag pending bila rerun antrean gagal.
    try {
      await admin.rpc("data_pull_finish", {
        p_property: propertyId,
        p_allow_rerun: false,
        p_lease_token: leaseToken,
        p_succeeded: false,
        p_error: errMsg.slice(0, 300),
        p_vhp_sync: null,
      });
    } catch {
      // Abaikan galat sekunder saat melepas kunci agar pesan galat utama tetap dilaporkan jujur.
    }
    return { ok: false, error: errMsg };
  }

  invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(propertyId));
  clearKnowledgeGraphGroundingMemo();
  revalidatePath("/data-sheets");
  revalidatePath("/");
  revalidatePath("/jadwal-marketing");
  revalidatePath("/pantauan-harian");
  revalidatePath("/laporan-resort");
  revalidatePath("/riwayat");
  revalidatePath("/pengaturan");
  revalidatePath("/marketing");
  revalidatePath("/knowledge-graph");
  // The pull itself is property-wide, but each account only sees result lines for tabs it may open (DML is
  // hidden from department accounts) plus the shared VHP Cloud line.
  const visible = new Set<string>(allowedDataSheetTabsForUser(username));
  const results = last!.results.filter((r) => r.source === "vhp_cloud" || visible.has(r.source));
  return { ok: true, queued: false, results, vhpSync: last!.vhpSync };
}

/** Status antrean untuk akun yang sedang menunggu tarikan akun lain selesai. */
export async function dataPullQueueStatus(): Promise<{ ok: true; status: DataPullQueueStatus } | { ok: false; error: string }> {
  const target = await resolvePullTarget();
  if ("error" in target) return { ok: false, error: target.error };
  const { data, error } = await createAdminClient()
    .from("data_pull_queue")
    .select("running_since, running_by, pending, last_finished_at, last_vhp_sync")
    .eq("property_id", target.propertyId)
    .maybeSingle();
  if (error) return { ok: false, error: `Antrean tarik data gagal dibaca: ${error.message}` };
  const finishedRecently = Boolean(data?.last_finished_at && Date.now() - Date.parse(data.last_finished_at) < PULL_LEASE_MS);
  return {
    ok: true,
    status: {
      running: Boolean(data?.running_since && Date.now() - Date.parse(data.running_since) < PULL_LEASE_MS),
      runningBy: displayName(data?.running_by ?? null),
      pending: Boolean(data?.pending),
      lastVhpSync: finishedRecently ? parseVhpSyncSnapshot(data?.last_vhp_sync) : null,
    },
  };
}
