import "server-only";

import { cache } from "react";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { mergeRoomTypes, type RoomTypeCode } from "@/lib/dashboard/room-types";
import { db } from "@/lib/db";
import { parseAllRf25 } from "@/lib/vhp-report/parsers";
import { monthEndIso } from "./hk-web-input";
import { buildHkVhpRoomDayFromArchive, type HkVhpRoomDay } from "./hk-room-setup-compare";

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

/**
 * Memuat agregat harian `Room Revenue Breakdown` (`rf=25`) dan `Room Recapitulation` (`rf=24`)
 * dari arsip VHP Cloud (`public.vhp_report_daily_archive`) untuk satu bulan kalender.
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

        if (archiveRows.length === 0) {
          return { days: [], schemaReady: true };
        }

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

        const mergedRooms = mergeRoomTypes([...seenRoomNos], savedRoomTypes);
        const roomTypeByRoomNo = new Map<string, RoomTypeCode | null>(
          mergedRooms.map((r) => [r.room, r.type]),
        );

        const days = normalizedRows
          .filter((r) => Boolean(r.rf24Lines || r.rf25Lines))
          .map((r) =>
            buildHkVhpRoomDayFromArchive({
              date: r.date,
              rf24Lines: r.rf24Lines,
              rf25Lines: r.rf25Lines,
              roomTypeByRoomNo,
            }),
          );

        return { days, schemaReady: true };
      },
      ["hk-vhp-room-breakdown-v3", cleanProp, monthStart],
      {
        tags: [
          CACHE_TAGS.vhpOccupancy(cleanProp),
          CACHE_TAGS.vhpResortReport(cleanProp),
          CACHE_TAGS.settingsRooms(cleanProp),
        ],
        revalidate: CACHE_TTL.vhp,
      },
    );
  },
);
