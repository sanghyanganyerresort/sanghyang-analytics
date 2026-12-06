import "server-only";

import { cache } from "react";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import { toIsoTimestamp } from "./ingest";
import { isMissingSyncStateTableError } from "./schema";

export interface VhpCloudSyncIndicator {
  status: "ok" | "partial" | "error";
  lastSyncedAt: string;
  businessDate: string | null;
  latestAuditDate: string | null;
  receivingStatus: "ok" | "partial" | "error" | null;
  receivingLastSyncedAt: string | null;
  receivingInventoryRows: number | null;
  receivingDateTo: string | null;
  version: number;
  occupancySummary: {
    businessDate: string | null;
    totalRoomsRegistered: number;
    sleepingRooms: number;
    inHouse: number;
    reservedFuture: number;
    activeReservations: number;
  } | null;
}

async function querySyncIndicator(propertyId: string): Promise<VhpCloudSyncIndicator | null> {
  try {
    const rows = await db.$queryRaw<
      {
        stream: string;
        status: string;
        business_date: string | null;
        period_end: string | null;
        last_synced_at: Date | string;
        summary: Record<string, unknown>;
        version: number;
      }[]
    >`
      SELECT stream, status, business_date::text, period_end::text, last_synced_at, summary, version::int AS version
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid
        AND stream IN ('all', 'fo-turnover', 'receiving', 'occupancy')
    `;
    const allRow = rows.find((r) => r.stream === "all");
    if (!allRow) return null;

    const foRow = rows.find((r) => r.stream === "fo-turnover");
    const rcvRow = rows.find((r) => r.stream === "receiving");
    const occRow = rows.find((r) => r.stream === "occupancy");
    const allSummary = (allRow.summary && typeof allRow.summary === "object" ? allRow.summary : {}) as Record<string, unknown>;
    const foSummary = (foRow?.summary && typeof foRow.summary === "object" ? foRow.summary : {}) as Record<string, unknown>;
    const rcvSummary = (rcvRow?.summary && typeof rcvRow.summary === "object" ? rcvRow.summary : null) as Record<string, unknown> | null;
    const occSummaryRaw = (occRow?.summary && typeof occRow.summary === "object" ? occRow.summary : null) as Record<string, unknown> | null;

    const receivingInventoryRows =
      rcvSummary && typeof rcvSummary.inventory_rows === "number" ? rcvSummary.inventory_rows : null;
    const receivingDateTo =
      receivingInventoryRows !== null && receivingInventoryRows > 0 && typeof rcvSummary?.date_to === "string"
        ? rcvSummary.date_to.slice(0, 10)
        : null;

    const latestAuditDate =
      (typeof foSummary.report_date === "string" ? foSummary.report_date : null) ??
      (typeof allSummary.latest_audit_date === "string" ? allSummary.latest_audit_date : null) ??
      (foRow?.period_end ? foRow.period_end.slice(0, 10) : null) ??
      (allRow.period_end ? allRow.period_end.slice(0, 10) : null);

    const occupancySummary =
      occSummaryRaw && typeof occSummaryRaw.sleeping_rooms === "number"
        ? {
            businessDate: occRow?.business_date ? occRow.business_date.slice(0, 10) : null,
            totalRoomsRegistered: Number(occSummaryRaw.total_rooms_registered ?? 0),
            sleepingRooms: Number(occSummaryRaw.sleeping_rooms ?? 0),
            inHouse: Number(occSummaryRaw.in_house ?? 0),
            reservedFuture: Number(occSummaryRaw.reserved_future ?? 0),
            activeReservations: Number(occSummaryRaw.active_reservations ?? 0),
          }
        : null;

    return {
      status: (allRow.status as "ok" | "partial" | "error") ?? "ok",
      lastSyncedAt: toIsoTimestamp(allRow.last_synced_at) ?? "",
      businessDate: allRow.business_date ? allRow.business_date.slice(0, 10) : null,
      latestAuditDate,
      receivingStatus: rcvRow ? ((rcvRow.status as "ok" | "partial" | "error") ?? "ok") : null,
      receivingLastSyncedAt: toIsoTimestamp(rcvRow?.last_synced_at),
      receivingInventoryRows,
      receivingDateTo,
      version: allRow.version,
      occupancySummary,
    };
  } catch (error) {
    // ZERO-FALLBACK: hanya kembalikan null bila migrasi 0103 belum diterapkan di lingkungan tertentu; galat lain dilempar.
    if (isMissingSyncStateTableError(error)) return null;
    throw error;
  }
}

/** Status sinkronisasi VHP Cloud ter-cache per properti (dipakai Dasbor & Knowledge Graph). */
export const getVhpCloudSyncIndicator = cache(async (propertyId: string): Promise<VhpCloudSyncIndicator | null> =>
  withCache(() => querySyncIndicator(propertyId), ["vhp-cloud-sync-indicator", propertyId], {
    tags: [CACHE_TAGS.vhpMeetings(propertyId), CACHE_TAGS.vhpDashboard(propertyId)],
    revalidate: CACHE_TTL.vhp,
  }),
);
