import "server-only";

import { cache } from "react";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { mergeRoomTypes, type RoomTypeCode } from "@/lib/dashboard/room-types";
import { db } from "@/lib/db";
import { toIsoTimestamp } from "@/lib/vhp-cloud/ingest";
import { liveRoomDaySchema } from "@/lib/vhp-cloud/schema";
import { parseAllRf25 } from "@/lib/vhp-report/parsers";
import { monthEndIso } from "./hk-web-input";
import {
  buildHkVhpRoomDayFromArchive,
  buildHkVhpRoomDayFromLiveOccupancy,
  type HkVhpRoomDay,
} from "./hk-room-setup-compare";

export interface HkVhpRoomBreakdownResult {
  days: HkVhpRoomDay[];
  schemaReady: boolean;
}

interface RawDailyArchiveRfRow {
  report_date: string;
  rf24: unknown;
  rf25: unknown;
}

interface RawRoomTypeRow {
  room_no: string;
  room_type: string;
  version: number;
}

interface RawLiveOccupancyStateRow {
  summary: unknown;
  last_synced_at: Date | string | null;
}

const ISO_MONTH_START_RE = /^\d{4}-\d{2}-01$/;

function isMissingArchiveTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /42P01|does not exist|vhp_report_daily_archive/i.test(msg);
}

function toStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") out.push(item);
  }
  return out.length > 0 ? out : null;
}

function extractLiveRoomDay(
  row: RawLiveOccupancyStateRow | undefined,
  monthStart: string,
  monthEnd: string,
): HkVhpRoomDay | null {
  if (!row?.summary || typeof row.summary !== "object" || Array.isArray(row.summary)) {
    return null;
  }
  const rawLive = (row.summary as Record<string, unknown>).live_room_day;
  const parsed = liveRoomDaySchema.safeParse(rawLive);
  if (!parsed.success) return null;
  if (parsed.data.date < monthStart || parsed.data.date > monthEnd) return null;
  return buildHkVhpRoomDayFromLiveOccupancy(parsed.data, toIsoTimestamp(row.last_synced_at));
}

/**
 * Memuat agregat harian `Room Revenue Breakdown` (`rf=25`) dan `Room Recapitulation` (`rf=24`)
 * dari arsip VHP Cloud (`public.vhp_report_daily_archive`) untuk satu bulan kalender, lalu melengkapinya
 * dengan snapshot live hari bisnis aktif VHP dari `public.vhp_cloud_sync_state (stream='occupancy')`
 * selama hari tersebut belum memiliki arsip Night Audit final.
 *
 * Seluruh baris tamu diagregasi di server per tanggal dan tipe kamar sehingga tidak ada nama tamu
 * maupun nomor tagihan (PII) yang dikirim ke komponen klien `/data-sheets`.
 */
export const getHkVhpRoomBreakdownForMonth = cache(
  async (propertyId: string, monthStart: string): Promise<HkVhpRoomBreakdownResult> => {
    const cleanProp = propertyId.trim();
    if (!cleanProp || !ISO_MONTH_START_RE.test(monthStart)) {
      return { days: [], schemaReady: true };
    }
    const monthEnd = monthEndIso(monthStart);

    return withCache(
      async () => {
        let archiveRows: RawDailyArchiveRfRow[];
        try {
          archiveRows = await db.$queryRaw<RawDailyArchiveRfRow[]>`
            SELECT
              report_date::text AS report_date,
              nitehist_reports->'24' AS rf24,
              nitehist_reports->'25' AS rf25
            FROM public.vhp_report_daily_archive
            WHERE property_id = ${cleanProp}::uuid
              AND report_date >= ${monthStart}::date
              AND report_date <= ${monthEnd}::date
            ORDER BY report_date ASC
          `;
        } catch (err) {
          if (isMissingArchiveTableError(err)) {
            return { days: [], schemaReady: false };
          }
          throw err;
        }

        let archiveDays: HkVhpRoomDay[] = [];
        if (archiveRows.length > 0) {
          const savedRoomTypes = await db.$queryRaw<RawRoomTypeRow[]>`
            SELECT room_no, room_type, version::int AS version
            FROM public.room_types
            WHERE property_id = ${cleanProp}::uuid
          `.catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            if (/42P01|does not exist/i.test(msg)) return [] as RawRoomTypeRow[];
            throw err;
          });

          // Kumpulkan nomor kamar yang muncul di rf=25 agar mergeRoomTypes mencakup seluruh kamar aktual + default 61 kamar VHP.
          const seenRoomNos = new Set<string>();
          const normalizedRows = archiveRows.map((row) => {
            const rf24Lines = toStringArray(row.rf24);
            const rf25Lines = toStringArray(row.rf25);
            if (rf25Lines) {
              for (const parsed of parseAllRf25({ [row.report_date]: rf25Lines })) {
                if (parsed.roomNo) seenRoomNos.add(parsed.roomNo);
              }
            }
            return { date: row.report_date, rf24Lines, rf25Lines };
          });

          const mergedRooms = mergeRoomTypes([...seenRoomNos], Array.isArray(savedRoomTypes) ? savedRoomTypes : []);
          const roomTypeByRoomNo = new Map<string, RoomTypeCode | null>(
            mergedRooms.map((r) => [r.room, r.type]),
          );

          archiveDays = normalizedRows
            .filter((r) => Boolean(r.rf24Lines || r.rf25Lines))
            .map((r) =>
              buildHkVhpRoomDayFromArchive({
                date: r.date,
                rf24Lines: r.rf24Lines,
                rf25Lines: r.rf25Lines,
                roomTypeByRoomNo,
              }),
            );
        }

        // Lengkapi hari bisnis aktif VHP secara real-time dari stream `occupancy` bila belum tertutup Night Audit di arsip.
        let occRows: RawLiveOccupancyStateRow[] = [];
        try {
          const rawOcc = await db.$queryRaw<RawLiveOccupancyStateRow[]>`
            SELECT summary, last_synced_at
            FROM public.vhp_cloud_sync_state
            WHERE property_id = ${cleanProp}::uuid
              AND stream = 'occupancy'
            LIMIT 1
          `;
          if (Array.isArray(rawOcc)) {
            occRows = rawOcc;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!/42P01|does not exist/i.test(msg)) throw err;
        }

        const liveDay = extractLiveRoomDay(occRows[0], monthStart, monthEnd);
        const days = [...archiveDays];
        const latestArchiveDate = days.length > 0 ? days[days.length - 1].date : null;
        // Hari live VHP (htparam 87) selalu berada setelah Night Audit terakhir; tolak snapshot live usang <= arsip terbaru.
        if (liveDay && (!latestArchiveDate || liveDay.date > latestArchiveDate)) {
          days.push(liveDay);
          days.sort((a, b) => a.date.localeCompare(b.date));
        }

        return { days, schemaReady: true };
      },
      ["hk-vhp-room-breakdown-v4", cleanProp, monthStart],
      {
        tags: [
          CACHE_TAGS.vhpSyncState(cleanProp),
          CACHE_TAGS.vhpOccupancy(cleanProp),
          CACHE_TAGS.vhpResortReport(cleanProp),
          CACHE_TAGS.settingsRooms(cleanProp),
        ],
        revalidate: CACHE_TTL.vhp,
      },
    );
  },
);
