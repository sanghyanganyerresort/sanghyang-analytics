// CS's file "BOOKING BY WA" (owner, 25 Nov 2026): one row per booking closed on WhatsApp, with guest name, WhatsApp
// number, room, check-in and check-out. Only the row number, the dates and the rooms are read: names and phone
// numbers stay in the file. Pure: the xlsx reading and the database calls are in web.ts.
import type { Period } from "./weekly-report.ts";

export type WaBooking = { ord: number; no: number | null; checkIn: string; checkOut: string; rooms: string[] };
/** One booked night from RPC wa_booking_nights; lodging null = VHP has no room charge for that room that night. */
export type WaNight = { row_no: number | null; night: string; room: string; lodging: number | null; segment: string | null };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, february: 2,
  mar: 3, maret: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  agu: 8, ags: 8, agust: 8, agustus: 8, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, nop: 11, november: 11, nopember: 11,
  des: 12, desember: 12, dec: 12, december: 12,
};

const MAX_STAY_NIGHTS = 180;
const MAX_INT4 = 2_147_483_647;
// Excel 1900 serial date bounds: 1990-01-01 (32874) .. 2100-12-31 (73415)
const MIN_EXCEL_SERIAL = 32_874;
const MAX_EXCEL_SERIAL = 73_415;

const short = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
const norm = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z]/g, "");

/** Mengekstrak nilai sel ExcelJS (richText, hyperlink, formula/result, error) menjadi nilai mentah aman. */
export function unwrapExcelCellValue(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (v instanceof Date || typeof v !== "object") return v;
  const obj = v as Record<string, unknown>;
  if ("error" in obj && obj.error !== undefined) return null;
  if ("result" in obj) return unwrapExcelCellValue(obj.result);
  if (Array.isArray(obj.richText)) {
    return obj.richText.map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : "")).join("");
  }
  if (typeof obj.text === "string") return obj.text;
  if ("formula" in obj || "sharedFormula" in obj) return null;
  return null;
}

function buildIso(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function toIso(raw: unknown): string | null {
  const v = unwrapExcelCellValue(raw);
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return buildIso(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
  }
  if (typeof v === "number" && Number.isFinite(v) && v >= MIN_EXCEL_SERIAL && v <= MAX_EXCEL_SERIAL) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86_400_000);
    return buildIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  const text = String(v ?? "").trim();
  if (!text) return null;
  // Buang akhiran jam opsional seperti "05/11/2026 14:00" atau "2026-11-05T14:00:00Z".
  const datePart = text.replace(/(?:[T\s]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)$/, "").trim();

  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(datePart);
  if (isoMatch) {
    return buildIso(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  const dmyMatch = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(datePart);
  if (dmyMatch) {
    const year = dmyMatch[3].length === 2 ? Number(`20${dmyMatch[3]}`) : Number(dmyMatch[3]);
    return buildIso(year, Number(dmyMatch[2]), Number(dmyMatch[1]));
  }

  const namedMatch = /^(\d{1,2})[\s/-]+([A-Za-z]+)[\s/-]+(\d{2}|\d{4})$/.exec(datePart);
  if (namedMatch) {
    const month = MONTH_NAME_MAP[namedMatch[2].toLowerCase()];
    if (!month) return null;
    const year = namedMatch[3].length === 2 ? Number(`20${namedMatch[3]}`) : Number(namedMatch[3]);
    return buildIso(year, month, Number(namedMatch[1]));
  }

  return null;
}

/** "132", 132, "316-321" (a run of rooms), "101, 102", "101; 102" or "101 & 102". */
function toRooms(raw: unknown): { rooms: string[]; duplicateRoom: string | null } {
  const v = unwrapExcelCellValue(raw);
  const text = String(v ?? "").trim();
  if (!text) return { rooms: [], duplicateRoom: null };
  // Normalkan "s/d" atau "s.d." dan en/em dash menjadi tanda hubung rentang sebelum split delimiter.
  const normalized = text
    .replace(/\s+s\.?\/?d\.?\s+/gi, "-")
    .replace(/[–—]/g, "-");
  const out: string[] = [];
  const seen = new Set<string>();
  let duplicateRoom: string | null = null;
  for (const rawPart of normalized.split(/[,;&/+\r\n]|\s+dan\s+/i).map((p) => p.trim()).filter(Boolean)) {
    const part = rawPart.replace(/^(?:kamar|room|rm)\.?\s*/i, "").trim();
    const run = /^0*(\d{2,4})\s*-\s*0*(\d{2,4})$/.exec(part);
    if (run) {
      const start = Number(run[1]);
      const end = Number(run[2]);
      if (end < start || end - start >= 30) return { rooms: [], duplicateRoom: null };
      for (let r = start; r <= end; r++) {
        const room = String(r);
        if (seen.has(room) && !duplicateRoom) duplicateRoom = room;
        seen.add(room);
        out.push(room);
      }
    } else if (/^0*\d{2,4}$/.test(part)) {
      const room = String(Number(part));
      if (room === "0") return { rooms: [], duplicateRoom: null };
      if (seen.has(room) && !duplicateRoom) duplicateRoom = room;
      seen.add(room);
      out.push(room);
    } else {
      return { rooms: [], duplicateRoom: null };
    }
  }
  return { rooms: out, duplicateRoom };
}

function findHeaderCol(head: string[], aliases: readonly string[]): number {
  for (const alias of aliases) {
    const idx = head.indexOf(alias);
    if (idx >= 0) return idx;
  }
  return -1;
}

const ROOM_HEADERS = ["NOKAMAR", "NOMORKAMAR", "KAMAR"] as const;
const CHECKIN_HEADERS = ["CHECKIN", "TGLCHECKIN", "TANGGALCHECKIN", "CHECKINDATE"] as const;
const CHECKOUT_HEADERS = ["CHECKOUT", "TGLCHECKOUT", "TANGGALCHECKOUT", "CHECKOUTDATE"] as const;

/** Mengecek apakah kumpulan baris memuat 3 kolom wajib BOOKING BY WA. */
export function hasWaBookingHeaders(rows: unknown[][]): boolean {
  return rows.some((r) => {
    const h = r.map((cell) => norm(unwrapExcelCellValue(cell)));
    return findHeaderCol(h, ROOM_HEADERS) >= 0 && findHeaderCol(h, CHECKIN_HEADERS) >= 0 && findHeaderCol(h, CHECKOUT_HEADERS) >= 0;
  });
}

function listBookingNights(checkIn: string, checkOut: string): string[] {
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  const count = Math.round((end - start) / 86_400_000);
  const nights: string[] = [];
  for (let d = 0; d < count; d++) {
    nights.push(new Date(start + d * 86_400_000).toISOString().slice(0, 10));
  }
  return nights;
}

/** Rows of a worksheet as values (strings, numbers, dates). The header row may be anywhere. */
export function parseWaBookings(rows: unknown[][]): { bookings: WaBooking[]; problems: string[] } {
  const at = rows.findIndex((r) => {
    const h = r.map((cell) => norm(unwrapExcelCellValue(cell)));
    return findHeaderCol(h, ROOM_HEADERS) >= 0 && findHeaderCol(h, CHECKIN_HEADERS) >= 0 && findHeaderCol(h, CHECKOUT_HEADERS) >= 0;
  });
  if (at < 0) return { bookings: [], problems: ["File tidak punya kolom NO KAMAR, CHECK-IN, CHECK-OUT. Pakai file BOOKING BY WA dari CS."] };
  const head = rows[at].map((cell) => norm(unwrapExcelCellValue(cell)));
  const cNo = head.indexOf("NO");
  const cRoom = findHeaderCol(head, ROOM_HEADERS);
  const cIn = findHeaderCol(head, CHECKIN_HEADERS);
  const cOut = findHeaderCol(head, CHECKOUT_HEADERS);
  const bookings: WaBooking[] = [];
  const problems: string[] = [];
  const seenRoomNights = new Map<string, string>();

  rows.slice(at + 1).forEach((r, i) => {
    // Baris kosong bernomor urut (kolom NO terisi tetapi 3 kolom wajib kosong) dan baris TOTAL dilewati bersih.
    const requiredCells = [r[cRoom], r[cIn], r[cOut]].map(unwrapExcelCellValue);
    if (requiredCells.every((v) => v === null || v === undefined || String(v).trim() === "")) return;

    const rawNo = cNo >= 0 ? String(unwrapExcelCellValue(r[cNo]) ?? "").trim() : "";
    const parsedNo = /^\d+$/.test(rawNo) ? Number(rawNo) : null;
    const no = parsedNo !== null && parsedNo > 0 && parsedNo <= MAX_INT4 ? parsedNo : null;
    const where = `Baris ${at + i + 2}${no === null ? "" : ` (no ${no})`}`;
    const checkIn = toIso(r[cIn]);
    const checkOut = toIso(r[cOut]);
    const { rooms, duplicateRoom } = toRooms(r[cRoom]);
    if (!checkIn) return void problems.push(`${where}: tanggal check-in tidak terbaca.`);
    if (!checkOut) return void problems.push(`${where}: tanggal check-out tidak terbaca.`);
    if (rooms.length === 0) return void problems.push(`${where}: nomor kamar ${String(unwrapExcelCellValue(r[cRoom]) ?? "").trim() ? "tidak terbaca" : "kosong"}.`);
    if (duplicateRoom) return void problems.push(`${where}: nomor kamar duplikat (${duplicateRoom}).`);
    if (checkOut < checkIn) return void problems.push(`${where}: check-out sebelum check-in.`);
    if (checkOut === checkIn) return void problems.push(`${where}: check-out harus setelah check-in (minimal 1 malam).`);

    const nights = listBookingNights(checkIn, checkOut);
    if (nights.length > MAX_STAY_NIGHTS) {
      return void problems.push(`${where}: lama menginap ${nights.length} malam melebihi batas wajar (${MAX_STAY_NIGHTS} malam), periksa tahun tanggal.`);
    }

    for (const room of rooms) {
      for (const night of nights) {
        const key = `${room}|${night}`;
        const prev = seenRoomNights.get(key);
        if (prev) {
          problems.push(`${where}: kamar ${room} malam ${short(night)} tumpang tindih dengan ${prev}.`);
          return;
        }
      }
    }
    for (const room of rooms) {
      for (const night of nights) {
        seenRoomNights.set(`${room}|${night}`, where);
      }
    }

    bookings.push({ ord: bookings.length + 1, no, checkIn, checkOut, rooms });
  });
  return { bookings, problems };
}

/** Closings in a period, counted on the check-in date (the file has no booking date). */
export const bookingsIn = (list: { checkIn: string }[], p: Period): number => list.filter((b) => b.checkIn >= p.since && b.checkIn <= p.until).length;

/** WA room nights and their room revenue in a period; nights after VHP's last day are left out. */
export function waNightsIn(nights: WaNight[], p: Period, lastVhpDay: string | null) {
  const inside = nights.filter((n) => n.night >= p.since && n.night <= p.until && lastVhpDay !== null && n.night <= lastVhpDay);
  // Gabungkan per (night, room) agar 1 kamar dengan 2 segmen pada tanggal sama tetap dihitung 1 malam.
  const chargedByRoomNight = new Map<string, { revenue: number; topSegment: string; topLodging: number }>();
  for (const n of inside) {
    if (n.lodging === null || n.lodging <= 0) continue;
    const key = `${n.night}|${n.room}`;
    const seg = n.segment || "(tidak diisi)";
    const cur = chargedByRoomNight.get(key);
    if (!cur) {
      chargedByRoomNight.set(key, { revenue: n.lodging, topSegment: seg, topLodging: n.lodging });
    } else {
      cur.revenue += n.lodging;
      if (n.lodging > cur.topLodging) {
        cur.topLodging = n.lodging;
        cur.topSegment = seg;
      }
    }
  }

  const bySegment: Record<string, number> = {};
  let revenue = 0;
  for (const entry of chargedByRoomNight.values()) {
    revenue += entry.revenue;
    bySegment[entry.topSegment] = (bySegment[entry.topSegment] ?? 0) + 1;
  }

  const seenMissing = new Set<string>();
  const missing: string[] = [];
  for (const n of inside) {
    const key = `${n.night}|${n.room}`;
    if (chargedByRoomNight.has(key) || seenMissing.has(key)) continue;
    seenMissing.add(key);
    missing.push(`${n.row_no === null ? "tanpa no" : `no ${n.row_no}`}: kamar ${n.room} malam ${short(n.night)}`);
  }

  return {
    nights: chargedByRoomNight.size,
    revenue,
    bySegment,
    missing,
  };
}
