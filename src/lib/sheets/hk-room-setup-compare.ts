import { mergeRoomTypes, type RoomTypeCode } from "@/lib/dashboard/room-types";
import type { LiveRoomDayStream } from "@/lib/vhp-cloud/schema";
import { parseAllRf24, parseAllRf25 } from "@/lib/vhp-report/parsers";
import type { HkItemRow, HkMovementRow } from "./queries";

/** 6 kategori tipe kamar pada acuan `STANDARD ROOM SET UP 2021` (khusus pemetaan standarisasi per kamar). */
export type RoomSetupTypeId =
  | "krakatau"
  | "krakatau_suite"
  | "sanghyang_deluxe"
  | "sanghyang_suite"
  | "baduy_condo"
  | "baduy_suite";

/**
 * Pemetaan kategori tipe kamar VHP ke kolom standarisasi jatah/kamar.
 * Jumlah unit kamar TIDAK ditanam di sini; seluruh kapasitas kamar aktif, Out-of-Order (O-O-O),
 * dan kamar dapat terjual (non-OOO) dibaca 100% dinamis dari arsip VHP (`rf=24` & `rf=25`).
 */
export const ROOM_SETUP_TYPES: readonly {
  id: RoomSetupTypeId;
  label: string;
  shortLabel: string;
  vhpCodes: readonly RoomTypeCode[];
}[] = [
  { id: "krakatau", label: "Krakatau (KV + KVB)", shortLabel: "Krakatau", vhpCodes: ["KV", "KVB"] },
  { id: "krakatau_suite", label: "Krakatau Suite", shortLabel: "Krak. Suite", vhpCodes: ["KS"] },
  { id: "sanghyang_deluxe", label: "Sanghyang Deluxe", shortLabel: "SRD", vhpCodes: ["SRD"] },
  { id: "sanghyang_suite", label: "Sanghyang Suite", shortLabel: "S. Suite", vhpCodes: ["SS"] },
  { id: "baduy_condo", label: "Baduy Condo", shortLabel: "Baduy Condo", vhpCodes: ["BC"] },
  { id: "baduy_suite", label: "Baduy Suite", shortLabel: "Baduy Suite", vhpCodes: ["BS"] },
] as const;

export type RoomSetupCounts = Record<RoomSetupTypeId, number>;

export function emptyRoomSetupCounts(): RoomSetupCounts {
  return {
    krakatau: 0,
    krakatau_suite: 0,
    sanghyang_deluxe: 0,
    sanghyang_suite: 0,
    baduy_condo: 0,
    baduy_suite: 0,
  };
}

/** Memetakan kode RmType VHP (`KV`/`KVB`/`KS`/`SRD`/`SS`/`BC`/`BS`) ke kategori standarisasi kamar. */
export function vhpRoomCodeToSetupType(code: RoomTypeCode | null | undefined): RoomSetupTypeId | null {
  if (!code) return null;
  if (code === "KV" || code === "KVB") return "krakatau";
  if (code === "KS") return "krakatau_suite";
  if (code === "SRD") return "sanghyang_deluxe";
  if (code === "SS") return "sanghyang_suite";
  if (code === "BC") return "baduy_condo";
  if (code === "BS") return "baduy_suite";
  return null;
}

/** Memetakan label kategori kamar pada arsip VHP `rf=24` (`ROOM RECAPITULATION`) ke kategori standarisasi kamar. */
export function rf24CategoryToSetupType(cat: string): RoomSetupTypeId | null {
  const norm = cat.trim().toUpperCase();
  if (norm.startsWith("KRAKATAU VILLA")) return "krakatau";
  if (norm.startsWith("KRAKATAU SUITE")) return "krakatau_suite";
  if (norm.startsWith("SANGHYANG DELUXE")) return "sanghyang_deluxe";
  if (norm.startsWith("SANGHYANG SUITE")) return "sanghyang_suite";
  if (norm.startsWith("BADUY CONDO")) return "baduy_condo";
  if (norm.startsWith("BADUY SUITE")) return "baduy_suite";
  return null;
}

export interface HkLocationClassification {
  roomShares: Partial<Record<RoomSetupTypeId, number>>;
  genericShare: number;
  otherShare: number;
}

const NON_ROOM_LOCATION_RE =
  /\b(room\s*service|ballroom|(?:meeting|staff|control|rest|linen|storage|store|locker|laundry|spa|treatment|karaoke|vip|prayer|dining|engine|pump|machine|boiler|server|utility|pantry|office|hk|housekeeping|changing|fitting|waiting|security|guard|generator|mess|back\s*office)\s*rooms?|kamar\s*(?:mandi|staf|staff|mess|karyawan|ganti|bilas|gudang|umum))\b/;

const ROOM_TYPE_SEGMENT_PATTERNS: readonly { id: RoomSetupTypeId; re: RegExp }[] = [
  // Cek nama Suite lebih dulu agar "Krakatau Suite" / "Baduy Suite" / "Sanghyang Suite" tidak jatuh ke Villa/Condo/Deluxe.
  { id: "krakatau_suite", re: /\b(krakatau\s*suite|krak\.?\s*suite|ks)\b/g },
  { id: "krakatau", re: /\b(krakatau(\s*(villa(\s*b)?|beach\s*view))?|krakata|kvb|kv)\b/g },
  { id: "sanghyang_suite", re: /\b(sanghyang\s*suite|s\.?\s*suite|ss)\b/g },
  { id: "sanghyang_deluxe", re: /\b(sanghyang\s*(room\s*)?deluxe|srd|deluxe)\b/g },
  { id: "baduy_suite", re: /\b(baduy\s*suite|bs)\b/g },
  { id: "baduy_condo", re: /\b(baduy\s*condo|condo|bc)\b/g },
];

function resolveSegmentKind(rawPart: string): RoomSetupTypeId[] | "generic_room" | "other" {
  const norm = rawPart.trim().toLowerCase().replace(/\s+/g, " ");
  if (!norm) return "generic_room";

  // Lokasi non-kamar tamu yang mengandung kata "room"/"kamar" (mis. "Meeting Room", "Room Service", "Laundry Room", "Kamar Mandi").
  if (NON_ROOM_LOCATION_RE.test(norm)) {
    return "other";
  }

  let remaining = norm;
  const matchedTypes: RoomSetupTypeId[] = [];
  for (const { id, re } of ROOM_TYPE_SEGMENT_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(remaining)) {
      matchedTypes.push(id);
      re.lastIndex = 0;
      remaining = remaining.replace(re, " ");
    }
  }
  if (matchedTypes.length > 0) return matchedTypes;

  // Cek nomor kamar resmi VHP (mis. "Room 505", "Kamar 105", "529") menggunakan sumber tunggal room-types.ts.
  const roomNos = norm.match(/\b\d{3}\b/g);
  if (roomNos && roomNos.length > 0) {
    const resolved = mergeRoomTypes(roomNos, [])
      .map((r) => vhpRoomCodeToSetupType(r.type))
      .filter((t): t is RoomSetupTypeId => t !== null);
    if (resolved.length > 0) return resolved;
  }

  if (/\b(room|rooms|kamar|guest\s*rooms?)\b/.test(norm)) return "generic_room";
  return "other";
}

/**
 * Mengklasifikasikan kolom lokasi mutasi keluar HK menjadi porsi per tipe kamar, lokasi umum (`Room`/kosong),
 * atau lokasi non-kamar (`Laundry`, `Public Area`, `PA`, `Lobby`, `Meeting Room`, `Room Service`, dll.).
 * Entri gabungan seperti `"SRD & BC"` dibagi merata; entri `"Room & SRD"` diperlakukan 100% ke `SRD`.
 */
export function classifyHkMovementLocation(location: string | null | undefined): HkLocationClassification {
  const trimmed = (location ?? "").trim();
  if (!trimmed) return { roomShares: {}, genericShare: 1, otherShare: 0 };

  const rawParts = trimmed
    .split(/\s*(?:&|,|\+|\/|;|\bdan\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return { roomShares: {}, genericShare: 1, otherShare: 0 };

  const tokens: Array<RoomSetupTypeId | "generic_room" | "other"> = [];
  for (const part of rawParts) {
    const res = resolveSegmentKind(part);
    if (Array.isArray(res)) {
      tokens.push(...res);
    } else {
      tokens.push(res);
    }
  }

  const hasSpecificRoom = tokens.some((t) => t !== "generic_room" && t !== "other");
  const effectiveTokens = hasSpecificRoom ? tokens.filter((t) => t !== "generic_room") : tokens;
  if (effectiveTokens.length === 0) return { roomShares: {}, genericShare: 1, otherShare: 0 };

  const share = 1 / effectiveTokens.length;
  const roomShares: Partial<Record<RoomSetupTypeId, number>> = {};
  let genericShare = 0;
  let otherShare = 0;

  for (const tok of effectiveTokens) {
    if (tok === "generic_room") {
      genericShare += share;
    } else if (tok === "other") {
      otherShare += share;
    } else {
      roomShares[tok] = (roomShares[tok] ?? 0) + share;
    }
  }

  return { roomShares, genericShare, otherShare };
}

/**
 * Ringkasan okupansi & kapasitas non-OOO harian dari arsip VHP `rf=25` (Room Revenue Breakdown)
 * & `rf=24` (Room Recapitulation). 100% agregat per tanggal & tipe kamar tanpa PII tamu.
 */
export interface HkVhpRoomDay {
  date: string;
  /** Sumber hari: "archive" (Night Audit rf=24/rf=25) atau "live" (snapshot real-time hari bisnis aktif VHP). */
  source?: "archive" | "live";
  /** Timestamp sinkronisasi terakhir dari VHP Cloud untuk hari live (RFC 3339). */
  liveSyncedAt?: string | null;
  paidByType: RoomSetupCounts;
  arrivalsByType: RoomSetupCounts;
  compByType: RoomSetupCounts;
  houseUseByType: RoomSetupCounts;
  /** Jumlah kamar aktif (`SALEABLE`) per tipe dari VHP `rf=24` pada tanggal tersebut. */
  saleableByType: RoomSetupCounts;
  /** Jumlah kamar Out-of-Order (`O-O-0`) per tipe dari VHP `rf=24` pada tanggal tersebut. */
  oooByType: RoomSetupCounts;
  /** Jumlah kamar dapat terjual / bukan O-O-O (`max(0, SALEABLE - O-O-0)`) dari VHP `rf=24`. */
  availableByType: RoomSetupCounts;
  hasRf24Capacity: boolean;
  /** False bila tanggal ini hanya memakai fallback rf=24 (rf=25 kosong padahal ada kamar terisi) sehingga rincian Arrival per tipe belum tersedia. */
  hasRf25Arrivals?: boolean;
  saleableTotal: number;
  oooTotal: number;
  availableTotal: number;
  unmappedPaidRooms: number;
  unmappedHouseUseRooms: number;
  paidTotal: number;
  dayUseTotal: number;
  arrivalsTotal: number;
  stayOverTotal: number;
  compTotal: number;
  houseUseTotal: number;
  paidPax: number;
  totalPax: number;
  roomRevenueLocal: number;
}

function isoToVhpShort(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;
}

/**
 * Membangun ringkasan okupansi & kapasitas non-OOO harian per tipe kamar dari arsip server VHP `rf=24` & `rf=25`.
 * - `rf=25` (`Room Revenue and Occupancy Report`) menjadi sumber utama kamar terjual, pax, Arrival/Depart, & segmen.
 * - `rf=24` (`ROOM RECAPITULATION`) menjadi sumber kapasitas kamar aktif (`SALEABLE`), Out-of-Order (`O-O-0`),
 *   kamar dapat terjual (`SALEABLE - O-O-0`), dan melengkapi Compliment tamu murni (tanpa menghitung ganda House Use).
 */
export function buildHkVhpRoomDayFromArchive(params: {
  date: string;
  rf24Lines: readonly string[] | null | undefined;
  rf25Lines: readonly string[] | null | undefined;
  roomTypeByRoomNo: ReadonlyMap<string, RoomTypeCode | null>;
}): HkVhpRoomDay {
  const { date, rf24Lines, rf25Lines, roomTypeByRoomNo } = params;
  const paidByType = emptyRoomSetupCounts();
  const arrivalsByType = emptyRoomSetupCounts();
  const compByType = emptyRoomSetupCounts();
  const houseUseByType = emptyRoomSetupCounts();
  const saleableByType = emptyRoomSetupCounts();
  const oooByType = emptyRoomSetupCounts();
  const availableByType = emptyRoomSetupCounts();

  let hasRf24Capacity = false;
  let unmappedPaidRooms = 0;
  let unmappedHouseUseRooms = 0;
  let paidTotal = 0;
  let dayUseTotal = 0;
  let arrivalsTotal = 0;
  let stayOverTotal = 0;
  let compTotal = 0;
  let houseUseTotal = 0;
  let paidPax = 0;
  let totalPax = 0;
  let roomRevenueLocal = 0;

  const dateShort = isoToVhpShort(date);
  const rf25Rows = rf25Lines && rf25Lines.length > 0 ? parseAllRf25({ [date]: [...rf25Lines] }) : [];

  for (const row of rf25Rows) {
    const seg = row.segment.trim().toUpperCase();
    const isHouseUse = seg.includes("HOUSE USE");
    const isComp = seg.includes("COMP");
    const isDayUse = row.arrival === row.depart;
    const isArrival = row.arrival === dateShort;
    const roomCode = roomTypeByRoomNo.get(row.roomNo) ?? null;
    const setupType = vhpRoomCodeToSetupType(roomCode);

    totalPax += row.pax;
    roomRevenueLocal += row.rateLocal;

    if (isHouseUse) {
      houseUseTotal += 1;
      if (setupType) houseUseByType[setupType] += 1;
      else unmappedHouseUseRooms += 1;
      continue;
    }

    if (isComp) {
      compTotal += 1;
      paidPax += row.pax;
      if (setupType) compByType[setupType] += 1;
      if (isArrival) {
        arrivalsTotal += 1;
        if (setupType) arrivalsByType[setupType] += 1;
      } else {
        stayOverTotal += 1;
      }
      continue;
    }

    paidTotal += 1;
    paidPax += row.pax;
    if (isDayUse) dayUseTotal += 1;
    if (setupType) paidByType[setupType] += 1;
    else unmappedPaidRooms += 1;

    if (isArrival) {
      arrivalsTotal += 1;
      if (setupType) arrivalsByType[setupType] += 1;
    } else {
      stayOverTotal += 1;
    }
  }

  if (rf24Lines && rf24Lines.length > 0) {
    const rf24Parsed = parseAllRf24({ [date]: [...rf24Lines] })[0];
    if (rf24Parsed) {
      for (const [cat, stats] of Object.entries(rf24Parsed.byCat)) {
        const setupType = rf24CategoryToSetupType(cat);
        if (!setupType) continue;
        const sal = Math.max(0, stats.saleable);
        const ooo = Math.max(0, stats.ooo);
        const avail = Math.max(0, sal - ooo);
        saleableByType[setupType] += sal;
        oooByType[setupType] += ooo;
        availableByType[setupType] += avail;
        hasRf24Capacity = true;
      }

      if (rf25Rows.length === 0) {
        // Fallback bila rf=25 kosong pada tanggal tersebut tetapi rf=24 tersedia (saling eksklusif agar COMPL tidak terhitung ganda).
        for (const [cat, stats] of Object.entries(rf24Parsed.byCat)) {
          const setupType = rf24CategoryToSetupType(cat);
          if (!setupType) continue;
          const occPlusDu = stats.occ + stats.du;
          if (occPlusDu > 0) {
            paidByType[setupType] += occPlusDu;
            paidTotal += occPlusDu;
          }
          dayUseTotal += stats.du;
          if (stats.comp > 0) {
            compByType[setupType] += stats.comp;
            compTotal += stats.comp;
          }
        }
      } else if (compTotal === 0 && rf24Parsed.compl > 0) {
        // Di VHP rf=24, kolom COMPL juga mencakup kamar tamu aktif bersegmen HOUSE USE di rf=25 (mis. kamar 103/322).
        // Kurangi houseUseByType agar kamar staf tidak terhitung ganda sebagai Compliment tamu maupun saat basis Termasuk House Use.
        const rf24CompByType = emptyRoomSetupCounts();
        for (const [cat, stats] of Object.entries(rf24Parsed.byCat)) {
          if (stats.comp <= 0) continue;
          const setupType = rf24CategoryToSetupType(cat);
          if (setupType) rf24CompByType[setupType] += stats.comp;
        }
        for (const rt of ROOM_SETUP_TYPES) {
          const remainingComp = Math.max(0, rf24CompByType[rt.id] - houseUseByType[rt.id]);
          if (remainingComp > 0) {
            compByType[rt.id] += remainingComp;
            compTotal += remainingComp;
          }
        }
      }
    }
  }

  const saleableTotal = Object.values(saleableByType).reduce((s, n) => s + n, 0);
  const oooTotal = Object.values(oooByType).reduce((s, n) => s + n, 0);
  const availableTotal = Object.values(availableByType).reduce((s, n) => s + n, 0);
  const hasRf25Arrivals = !(rf25Rows.length === 0 && (paidTotal > 0 || compTotal > 0));

  return {
    date,
    source: "archive",
    paidByType,
    arrivalsByType,
    compByType,
    houseUseByType,
    saleableByType,
    oooByType,
    availableByType,
    hasRf24Capacity,
    hasRf25Arrivals,
    saleableTotal,
    oooTotal,
    availableTotal,
    unmappedPaidRooms,
    unmappedHouseUseRooms,
    paidTotal,
    dayUseTotal,
    arrivalsTotal,
    stayOverTotal,
    compTotal,
    houseUseTotal,
    paidPax,
    totalPax,
    roomRevenueLocal,
  };
}

function copyRoomCounts(src: RoomSetupCounts): RoomSetupCounts {
  return {
    krakatau: Math.max(0, Math.trunc(src.krakatau)),
    krakatau_suite: Math.max(0, Math.trunc(src.krakatau_suite)),
    sanghyang_deluxe: Math.max(0, Math.trunc(src.sanghyang_deluxe)),
    sanghyang_suite: Math.max(0, Math.trunc(src.sanghyang_suite)),
    baduy_condo: Math.max(0, Math.trunc(src.baduy_condo)),
    baduy_suite: Math.max(0, Math.trunc(src.baduy_suite)),
  };
}

/**
 * Mengonversi snapshot kamar live hari bisnis aktif VHP (`occupancy.live_room_day`) menjadi `HkVhpRoomDay`
 * yang setara 1:1 dengan `buildHkVhpRoomDayFromArchive`, sehingga pemakaian OUT HK hari berjalan
 * dapat dibandingkan secara real-time sebelum Night Audit VHP selesai.
 */
export function buildHkVhpRoomDayFromLiveOccupancy(
  live: LiveRoomDayStream,
  liveSyncedAt: string | null = null,
): HkVhpRoomDay {
  const saleableByType = copyRoomCounts(live.saleable_by_type);
  const oooByType = copyRoomCounts(live.ooo_by_type);
  const availableByType = copyRoomCounts(live.available_by_type);
  const saleableTotal = Object.values(saleableByType).reduce((s, n) => s + n, 0);
  const oooTotal = Object.values(oooByType).reduce((s, n) => s + n, 0);
  const availableTotal = Object.values(availableByType).reduce((s, n) => s + n, 0);

  return {
    date: live.date,
    source: "live",
    liveSyncedAt,
    paidByType: copyRoomCounts(live.paid_by_type),
    arrivalsByType: copyRoomCounts(live.arrivals_by_type),
    compByType: copyRoomCounts(live.comp_by_type),
    houseUseByType: copyRoomCounts(live.house_use_by_type),
    saleableByType,
    oooByType,
    availableByType,
    hasRf24Capacity: saleableTotal > 0,
    hasRf25Arrivals: true,
    saleableTotal,
    oooTotal,
    availableTotal,
    unmappedPaidRooms: Math.max(0, Math.trunc(live.unmapped_paid_rooms)),
    unmappedHouseUseRooms: Math.max(0, Math.trunc(live.unmapped_house_use_rooms)),
    paidTotal: Math.max(0, Math.trunc(live.paid_total)),
    dayUseTotal: Math.max(0, Math.trunc(live.day_use_total)),
    arrivalsTotal: Math.max(0, Math.trunc(live.arrivals_total)),
    stayOverTotal: Math.max(0, Math.trunc(live.stay_over_total)),
    compTotal: Math.max(0, Math.trunc(live.comp_total)),
    houseUseTotal: Math.max(0, Math.trunc(live.house_use_total)),
    paidPax: Math.max(0, Math.trunc(live.paid_pax)),
    totalPax: Math.max(0, Math.trunc(live.total_pax)),
    roomRevenueLocal: Number.isFinite(live.room_revenue_local) ? round2(live.room_revenue_local) : 0,
  };
}

export type StandardAmenityUnitMode = "exact_1_to_1" | "pack_to_piece" | "bulk_dispenser" | "bulk_pack_unknown";
export type StandardAmenitySource = "standard_2021" | "operational_2026";

export interface StandardAmenityRule {
  id: string;
  name: string;
  sheetUnit: string;
  standardSource: StandardAmenitySource;
  /** Jatah standar per 1 kamar sesuai dokumen `STANDARD ROOM SET UP 2021` atau tambahan operasional 2026 terverifikasi. */
  perRoom: RoomSetupCounts;
  /** Kode artikel resmi VHP pada gudang Housekeeping (`sheet_hk_items`). */
  hkItemCodes: readonly string[];
  unitMode: StandardAmenityUnitMode;
  /** Faktor konversi satuan stok HK ke satuan acuan (mis. 60 atau 250 sachet/pack); null bila kemasan curah/belum terdefinisi. */
  unitMultiplier: number | null;
  note: string | null;
}

/**
 * Standarisasi jatah per kamar dari dokumen `STANDARD ROOM SET UP 2021` (21 item Guest Amenities)
 * ditambah 2 item operasional aktif 2026 yang terverifikasi dari log HK & Master VHP (Air Mineral 600 Ml & Gula Sachet).
 * Dokumen ini hanya dipakai sebagai standarisasi jatah/kamar; data kamar dan stok tetap mengikuti VHP.
 */
export const STANDARD_GUEST_AMENITIES_2021: readonly StandardAmenityRule[] = [
  {
    id: "air_mineral_600ml",
    name: "Air Mineral 600 Ml",
    sheetUnit: "Btl",
    standardSource: "operational_2026",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    hkItemCodes: ["2200003"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Standar operasional 2026 (4 Btl Villa/Condo/Suite, 2 Btl SRD/SS).",
  },
  {
    id: "dental_kit",
    name: "Dental Kit",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    hkItemCodes: ["3304051"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "slippers",
    name: "Slippers",
    sheetUnit: "Pair",
    standardSource: "standard_2021",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    hkItemCodes: ["3304007"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "tissue_roll",
    name: "Tissue Roll (Roll)",
    sheetUnit: "Roll",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: ["3304113"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "coffee_instant",
    name: "Coffee instant",
    sheetUnit: "Sachet",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: ["1107724"],
    unitMode: "pack_to_piece",
    unitMultiplier: 60,
    note: "Stok HK 1107724 (@60 sachet/pack), dikonversi ke sachet.",
  },
  {
    id: "tea_bag",
    name: "Tea Bag",
    sheetUnit: "Sachet",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: ["1107723"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "gula_sachet",
    name: "Gula Sachet",
    sheetUnit: "Sachet",
    standardSource: "operational_2026",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    hkItemCodes: ["1107005"],
    unitMode: "pack_to_piece",
    unitMultiplier: 250,
    note: "Standar operasional 2026 (stok HK 1107005 @250 sachet/pack).",
  },
  {
    id: "shower_cap",
    name: "Shower Cap",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: ["3304004"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "sanitary_bag",
    name: "Sanitary bag",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: ["3304052"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "laundry_bag",
    name: "Laundry Bag",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    hkItemCodes: ["3304115"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "sewing_kit",
    name: "Sewing kit",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 0, krakatau_suite: 2, sanghyang_deluxe: 0, sanghyang_suite: 1, baduy_condo: 0, baduy_suite: 2 },
    hkItemCodes: ["3999026"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus kamar Suite.",
  },
  {
    id: "sunlight_sachet",
    name: "Sunlight Sachet",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 1, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 1, baduy_suite: 1 },
    hkItemCodes: ["3302156"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus unit berpantry.",
  },
  {
    id: "sponge",
    name: "Sponge",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 1, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 1, baduy_suite: 1 },
    hkItemCodes: ["3303005"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus unit berpantry.",
  },
  {
    id: "facial_tissue",
    name: "Isi Facial Tissue (Pack)",
    sheetUnit: "Pack kecil",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: ["3304177"],
    unitMode: "bulk_pack_unknown",
    unitMultiplier: null,
    note: "Kemasan curah 1Kg di stok HK.",
  },
  {
    id: "plastic_sampah",
    name: "Plastic sampah (Pc)",
    sheetUnit: "Pc",
    standardSource: "standard_2021",
    perRoom: { krakatau: 5, krakatau_suite: 6, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 6, baduy_suite: 6 },
    hkItemCodes: ["3303101", "3303004"],
    unitMode: "bulk_pack_unknown",
    unitMultiplier: null,
    note: "Kemasan Pack di stok HK.",
  },
  {
    id: "bath_gel",
    name: "Bath Gel",
    sheetUnit: "Pcs/botol",
    standardSource: "standard_2021",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    hkItemCodes: ["3304138", "3302092"],
    unitMode: "bulk_dispenser",
    unitMultiplier: null,
    note: "Dispenser isi ulang jerigen 20L.",
  },
  {
    id: "shampoo",
    name: "Shampoo",
    sheetUnit: "Pcs/botol",
    standardSource: "standard_2021",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    hkItemCodes: ["3304139"],
    unitMode: "bulk_dispenser",
    unitMultiplier: null,
    note: "Dispenser isi ulang jerigen 20L.",
  },
  {
    id: "bar_soap",
    name: "Bar Soap",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Tidak aktif di stok HK.",
  },
  {
    id: "body_lotion",
    name: "Body Lotion",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Tidak aktif di stok HK.",
  },
  {
    id: "comb",
    name: "Comb (sisir)",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 0, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 1, baduy_condo: 0, baduy_suite: 1 },
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Tidak aktif di stok HK.",
  },
  {
    id: "shaving_kit",
    name: "Shaving kit",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 0, krakatau_suite: 2, sanghyang_deluxe: 0, sanghyang_suite: 1, baduy_condo: 0, baduy_suite: 2 },
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Tidak aktif di stok HK.",
  },
  {
    id: "shoe_polish",
    name: "Shoe polish",
    sheetUnit: "Pcs",
    standardSource: "standard_2021",
    perRoom: { krakatau: 0, krakatau_suite: 2, sanghyang_deluxe: 0, sanghyang_suite: 1, baduy_condo: 0, baduy_suite: 2 },
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Tidak aktif di stok HK.",
  },
  {
    id: "laundry_list",
    name: "Laundry List",
    sheetUnit: "Lbr",
    standardSource: "standard_2021",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Tidak aktif di stok HK.",
  },
] as const;

export type RoomSetupBasis = "paid_nights" | "check_in_only" | "include_house_use";

/**
 * Status ringkas per barang: pemakaian <= batas maksimal kamar terjual VHP (termasuk 0) dianggap Wajar
 * karena tidak semua tamu menghabiskan seluruh amenities. Hanya pemakaian > batas yang ditandai Melebihi Batas.
 */
export type HkAmenityStatus = "wajar" | "melebihi_batas" | "belum_ada_vhp";

export type HkRoomAuditVerdict = "wajar" | "melebihi_batas" | "belum_ada_data";

export interface HkAmenitySimpleRow {
  rule: StandardAmenityRule;
  matchedItems: { itemCode: string; itemName: string; unit: string | null; stockAkhir: number | null }[];
  /** Jatah standar per 1 kamar untuk tipe kamar terpilih; null saat menampilkan Semua Tipe. */
  perRoomQty: number | null;
  /** Batas maksimal wajar (kamar terjual VHP × jatah/kamar); null bila arsip VHP belum ada. */
  maxAllowedQty: number | null;
  actualRawQty: number;
  actualRawUnit: string | null;
  actualComparableQty: number;
  status: HkAmenityStatus;
}

export interface RoomTypeVhpCapacity {
  latestSaleable: number | null;
  latestOoo: number | null;
  latestAvailableNonOoo: number | null;
  periodSaleableNights: number;
  periodOooNights: number;
  periodAvailableNights: number;
}

export interface HkRoomSetupComparisonResult {
  dateFrom: string;
  dateTo: string;
  basis: RoomSetupBasis;
  selectedRoomType: RoomSetupTypeId | null;
  selectedRoomTypeLabel: string | null;
  selectedBasisRooms: number;
  archiveDaysCount: number;
  liveDaysCount: number;
  latestLiveDate: string | null;
  latestLiveSyncedAt: string | null;
  coveredDateMin: string | null;
  coveredDateMax: string | null;
  excludedUncoveredOutMovements: number;
  excludedNonRoomOutMovements: number;
  hasGenericRoomMovements: boolean;
  roomTotalsByType: RoomSetupCounts;
  capacityByType: Record<RoomSetupTypeId, RoomTypeVhpCapacity>;
  summary: {
    paidRooms: number;
    dayUseRooms: number;
    compRooms: number;
    houseUseRooms: number;
    arrivalsRooms: number;
    stayOverRooms: number;
    basisRoomsTotal: number;
    latestCapacityDate: string | null;
    capacityDaysCount: number;
    latestSaleableTotal: number | null;
    latestOooTotal: number | null;
    latestAvailableNonOooTotal: number | null;
    periodSaleableNights: number;
    periodOooNights: number;
    periodAvailableNights: number;
    occupancyNonOooPct: number | null;
    paidPax: number;
    totalPax: number;
    roomRevenueLocal: number;
    unmappedPaidRooms: number;
    unmappedHouseUseRooms: number;
  };
  verdict: HkRoomAuditVerdict;
  verdictLabel: string;
  verdictDescription: string;
  overLimitCount: number;
  rows: HkAmenitySimpleRow[];
  bulkOrDispenserNames: string[];
}

const QTY_EPS = 0.005;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function fmtId(n: number): string {
  return n.toLocaleString("id-ID", { maximumFractionDigits: 1 });
}

/**
 * Membandingkan barang keluar aktual Housekeeping (`/data-sheets`) pada periode `[dateFrom, dateTo]`
 * terhadap kamar terjual & kapasitas non-OOO VHP (`rf=25` + `rf=24`) dengan tampilan ringkas:
 * - Keluar lebih sedikit atau 0 dianggap Wajar (tamu tidak selalu menghabiskan seluruh amenities).
 * - Hanya pemakaian yang melebihi batas maksimal kamar terjual VHP yang ditandai `melebihi_batas`.
 * - Saat `roomType` dipilih (klik kartu tipe kamar), jatah/kamar dan item otomatis menyesuaikan tipe kamar tersebut.
 * - Mutasi OUT pada tanggal yang belum memiliki arsip VHP dikecualikan agar tidak memicu alarm palsu.
 */
export function compareHkOutAgainstVhpRooms(params: {
  days: readonly HkVhpRoomDay[];
  items: readonly HkItemRow[];
  movements: readonly HkMovementRow[];
  dateFrom: string;
  dateTo: string;
  basis: RoomSetupBasis;
  roomType?: RoomSetupTypeId | null;
}): HkRoomSetupComparisonResult {
  const { days, items, movements, dateFrom, dateTo, basis, roomType = null } = params;

  const daysInRange = days
    .filter((d) => d.date >= dateFrom && d.date <= dateTo)
    .sort((a, b) => a.date.localeCompare(b.date));
  const basisCoveredDays =
    basis === "check_in_only"
      ? daysInRange.filter((d) => d.hasRf25Arrivals !== false)
      : daysInRange;
  const coveredDateSet = new Set(basisCoveredDays.map((d) => d.date));
  const roomTotalsByType = emptyRoomSetupCounts();

  const periodSaleableByType = emptyRoomSetupCounts();
  const periodOooByType = emptyRoomSetupCounts();
  const periodAvailableByType = emptyRoomSetupCounts();

  let paidRooms = 0;
  let dayUseRooms = 0;
  let compRooms = 0;
  let houseUseRooms = 0;
  let arrivalsRooms = 0;
  let stayOverRooms = 0;
  let paidPax = 0;
  let totalPax = 0;
  let roomRevenueLocal = 0;
  let unmappedPaidRooms = 0;
  let unmappedHouseUseRooms = 0;
  let latestCapDay: HkVhpRoomDay | null = null;
  let capacityDaysCount = 0;
  let basisRoomsOnCapDays = 0;

  for (const d of daysInRange) {
    paidRooms += d.paidTotal;
    dayUseRooms += d.dayUseTotal;
    compRooms += d.compTotal;
    houseUseRooms += d.houseUseTotal;
    arrivalsRooms += d.arrivalsTotal;
    stayOverRooms += d.stayOverTotal;
    paidPax += d.paidPax;
    totalPax += d.totalPax;
    roomRevenueLocal += d.roomRevenueLocal;
    unmappedPaidRooms += d.unmappedPaidRooms;
    unmappedHouseUseRooms += d.unmappedHouseUseRooms;

    const hasCap = Boolean(d.hasRf24Capacity && d.availableByType && d.saleableByType && d.oooByType);
    if (hasCap) {
      latestCapDay = d;
      capacityDaysCount += 1;
    }

    let dayBasisTotal = 0;
    for (const rt of ROOM_SETUP_TYPES) {
      const id = rt.id;
      let dayRtRooms = 0;
      if (basis === "check_in_only") {
        dayRtRooms = d.hasRf25Arrivals === false ? 0 : d.arrivalsByType[id];
      } else if (basis === "include_house_use") {
        dayRtRooms = d.paidByType[id] + d.compByType[id] + d.houseUseByType[id];
      } else {
        dayRtRooms = d.paidByType[id] + d.compByType[id];
      }
      roomTotalsByType[id] += dayRtRooms;
      dayBasisTotal += dayRtRooms;

      if (hasCap) {
        periodSaleableByType[id] += d.saleableByType[id] ?? 0;
        periodOooByType[id] += d.oooByType[id] ?? 0;
        periodAvailableByType[id] += d.availableByType[id] ?? 0;
      }
    }
    if (hasCap) {
      basisRoomsOnCapDays += dayBasisTotal;
    }
  }

  const basisRoomsTotal = Object.values(roomTotalsByType).reduce((s, n) => s + n, 0);
  const periodSaleableNights = Object.values(periodSaleableByType).reduce((s, n) => s + n, 0);
  const periodOooNights = Object.values(periodOooByType).reduce((s, n) => s + n, 0);
  const periodAvailableNights = Object.values(periodAvailableByType).reduce((s, n) => s + n, 0);
  const occupancyNonOooPct =
    periodAvailableNights > 0 ? round2((basisRoomsOnCapDays / periodAvailableNights) * 100) : null;

  const capacityByType = Object.fromEntries(
    ROOM_SETUP_TYPES.map((rt) => [
      rt.id,
      {
        latestSaleable: latestCapDay ? latestCapDay.saleableByType[rt.id] : null,
        latestOoo: latestCapDay ? latestCapDay.oooByType[rt.id] : null,
        latestAvailableNonOoo: latestCapDay ? latestCapDay.availableByType[rt.id] : null,
        periodSaleableNights: periodSaleableByType[rt.id],
        periodOooNights: periodOooByType[rt.id],
        periodAvailableNights: periodAvailableByType[rt.id],
      },
    ]),
  ) as Record<RoomSetupTypeId, RoomTypeVhpCapacity>;

  const hasVhpArchive = daysInRange.length > 0;
  const hasBasisArchive = basisCoveredDays.length > 0;
  const itemByCode = new Map(items.map((i) => [i.item_code, i]));
  const measurableCodeSet = new Set<string>();
  for (const rule of STANDARD_GUEST_AMENITIES_2021) {
    if (rule.unitMultiplier === null) continue;
    for (const code of rule.hkItemCodes) {
      if (itemByCode.has(code)) measurableCodeSet.add(code);
    }
  }

  const outTotalByCode = new Map<string, number>();
  const outByRoomTypeAndCode = new Map<RoomSetupTypeId, Map<string, number>>();
  for (const rt of ROOM_SETUP_TYPES) {
    outByRoomTypeAndCode.set(rt.id, new Map());
  }

  let excludedUncoveredOutMovements = 0;
  let excludedNonRoomOutMovements = 0;
  let hasGenericRoomMovements = false;

  for (const m of movements) {
    if (m.movement_date < dateFrom || m.movement_date > dateTo) continue;
    if (m.reconciled_by_movement_id || m.movement_kind === "transfer_out") continue;
    const q = m.qty_out ?? 0;
    if (!Number.isFinite(q) || q <= 0) continue;

    const isMeasurable = measurableCodeSet.has(m.item_code);
    if (hasVhpArchive && !coveredDateSet.has(m.movement_date)) {
      if (isMeasurable) excludedUncoveredOutMovements += 1;
      continue;
    }

    const locClass = classifyHkMovementLocation(m.location);
    if (locClass.otherShare > 0 && isMeasurable) {
      excludedNonRoomOutMovements += 1;
    }

    const roomPortion = Math.max(0, 1 - locClass.otherShare);
    if (roomPortion > 0) {
      outTotalByCode.set(m.item_code, (outTotalByCode.get(m.item_code) ?? 0) + q * roomPortion);
    }

    if (locClass.genericShare > 0 && isMeasurable) {
      hasGenericRoomMovements = true;
    }
    for (const [rtId, share] of Object.entries(locClass.roomShares) as Array<[RoomSetupTypeId, number]>) {
      if (!share) continue;
      const map = outByRoomTypeAndCode.get(rtId);
      if (map) {
        map.set(m.item_code, (map.get(m.item_code) ?? 0) + q * share);
      }
    }
  }

  const bulkOrDispenserNames: string[] = [];
  const rows: HkAmenitySimpleRow[] = [];

  for (const rule of STANDARD_GUEST_AMENITIES_2021) {
    const matchedItems = rule.hkItemCodes
      .map((code) => itemByCode.get(code))
      .filter((it): it is HkItemRow => Boolean(it))
      .map((it) => ({
        itemCode: it.item_code,
        itemName: it.item_name,
        unit: it.unit,
        stockAkhir: it.stock_akhir,
      }));

    if (matchedItems.length === 0) continue;

    if (rule.unitMultiplier === null) {
      bulkOrDispenserNames.push(rule.name);
      continue;
    }

    const activeOutSource = roomType ? outByRoomTypeAndCode.get(roomType)! : outTotalByCode;
    const actualRawQty = round2(
      matchedItems.reduce((sum, it) => sum + (activeOutSource.get(it.itemCode) ?? 0), 0),
    );
    const actualRawUnit = matchedItems[0]?.unit ?? null;
    const actualComparableQty = round2(actualRawQty * rule.unitMultiplier);

    const perRoomQty = roomType ? rule.perRoom[roomType] : null;
    // Ketika tipe kamar diklik, sembunyikan item yang bukan bagian setup kamar itu kecuali ada OUT tercatat ke tipe tersebut.
    if (roomType && perRoomQty === 0 && actualComparableQty <= QTY_EPS) {
      continue;
    }

    let maxAllowedQty: number | null = null;
    if (hasBasisArchive) {
      if (roomType) {
        maxAllowedQty = round2(roomTotalsByType[roomType] * rule.perRoom[roomType]);
      } else {
        let sum = 0;
        for (const rt of ROOM_SETUP_TYPES) {
          sum += roomTotalsByType[rt.id] * rule.perRoom[rt.id];
        }
        maxAllowedQty = round2(sum);
      }
    }

    let status: HkAmenityStatus;
    if (maxAllowedQty === null) {
      status = "belum_ada_vhp";
    } else if (actualComparableQty > maxAllowedQty + QTY_EPS) {
      status = "melebihi_batas";
    } else {
      status = "wajar";
    }

    rows.push({
      rule,
      matchedItems,
      perRoomQty,
      maxAllowedQty,
      actualRawQty,
      actualRawUnit,
      actualComparableQty,
      status,
    });
  }

  // Urutkan: Melebihi Batas selalu di atas, lalu item yang ada keluar HK, lalu item keluar 0.
  rows.sort((a, b) => {
    const aOver = a.status === "melebihi_batas" ? 0 : 1;
    const bOver = b.status === "melebihi_batas" ? 0 : 1;
    if (aOver !== bOver) return aOver - bOver;
    if (a.status === "melebihi_batas") {
      const aExcess = a.actualComparableQty - (a.maxAllowedQty ?? 0);
      const bExcess = b.actualComparableQty - (b.maxAllowedQty ?? 0);
      return bExcess - aExcess || a.rule.name.localeCompare(b.rule.name, "id");
    }
    const aHasOut = a.actualComparableQty > QTY_EPS ? 0 : 1;
    const bHasOut = b.actualComparableQty > QTY_EPS ? 0 : 1;
    if (aHasOut !== bHasOut) return aHasOut - bHasOut;
    if (a.actualComparableQty !== b.actualComparableQty) {
      return b.actualComparableQty - a.actualComparableQty;
    }
    return a.rule.name.localeCompare(b.rule.name, "id");
  });

  const selectedRoomMeta = roomType ? (ROOM_SETUP_TYPES.find((rt) => rt.id === roomType) ?? null) : null;
  const selectedRoomTypeLabel = selectedRoomMeta?.label ?? null;
  const selectedBasisRooms = roomType ? roomTotalsByType[roomType] : basisRoomsTotal;
  const overLimitRows = rows.filter((r) => r.status === "melebihi_batas");
  const overLimitCount = overLimitRows.length;

  let verdict: HkRoomAuditVerdict;
  let verdictLabel: string;
  let verdictDescription: string;

  const scopeUnit =
    basis === "check_in_only"
      ? roomType
        ? "check-in"
        : "kamar check-in"
      : basis === "include_house_use"
        ? roomType
          ? "malam terisi"
          : "malam kamar terisi"
        : roomType
          ? "malam terjual"
          : "malam kamar terjual";
  const scopeText = selectedRoomTypeLabel
    ? `${selectedRoomTypeLabel} (${fmtId(selectedBasisRooms)} ${scopeUnit})`
    : `${fmtId(basisRoomsTotal)} ${scopeUnit}`;

  if (!hasVhpArchive) {
    verdict = "belum_ada_data";
    verdictLabel = "Belum Ada Data";
    verdictDescription = "Belum ada arsip VHP Room Revenue Breakdown pada rentang tanggal ini.";
  } else if (!hasBasisArchive) {
    verdict = "belum_ada_data";
    verdictLabel = "Belum Ada Data";
    verdictDescription =
      "Data rincian check-in per tipe kamar (VHP rf=25) belum tersedia pada rentang tanggal ini. Gunakan basis Malam Terisi Tamu.";
  } else if (rows.length === 0) {
    verdict = "belum_ada_data";
    verdictLabel = "Belum Ada Data";
    verdictDescription = "Belum ada item amenities standar yang terdaftar di stok HK pada bulan ini.";
  } else if (overLimitCount > 0) {
    verdict = "melebihi_batas";
    verdictLabel = "Melebihi Batas";
    const highlights = overLimitRows
      .slice(0, 3)
      .map(
        (r) =>
          `${r.rule.name} (${fmtId(r.actualComparableQty)} dari maks ${fmtId(r.maxAllowedQty ?? 0)} ${r.rule.sheetUnit})`,
      )
      .join(", ");
    verdictDescription = `Ditemukan ${overLimitCount} item keluar HK melebihi batas ${scopeText}: ${highlights}.`;
  } else {
    verdict = "wajar";
    verdictLabel = "Wajar";
    verdictDescription =
      selectedBasisRooms === 0
        ? `Tidak ada pemakaian keluar HK yang melebihi batas pada ${scopeText}.`
        : `Tidak ada pemakaian keluar HK yang melebihi batas untuk ${scopeText}.`;
  }

  const liveDaysInRange = daysInRange.filter((d) => d.source === "live");
  const latestLiveDay = liveDaysInRange.length > 0 ? liveDaysInRange[liveDaysInRange.length - 1] : null;

  return {
    dateFrom,
    dateTo,
    basis,
    selectedRoomType: roomType,
    selectedRoomTypeLabel,
    selectedBasisRooms,
    archiveDaysCount: daysInRange.length,
    liveDaysCount: liveDaysInRange.length,
    latestLiveDate: latestLiveDay?.date ?? null,
    latestLiveSyncedAt: latestLiveDay?.liveSyncedAt ?? null,
    coveredDateMin: daysInRange[0]?.date ?? null,
    coveredDateMax: daysInRange[daysInRange.length - 1]?.date ?? null,
    excludedUncoveredOutMovements,
    excludedNonRoomOutMovements,
    hasGenericRoomMovements,
    roomTotalsByType,
    capacityByType,
    summary: {
      paidRooms,
      dayUseRooms,
      compRooms,
      houseUseRooms,
      arrivalsRooms,
      stayOverRooms,
      basisRoomsTotal,
      latestCapacityDate: latestCapDay?.date ?? null,
      capacityDaysCount,
      latestSaleableTotal: latestCapDay ? latestCapDay.saleableTotal : null,
      latestOooTotal: latestCapDay ? latestCapDay.oooTotal : null,
      latestAvailableNonOooTotal: latestCapDay ? latestCapDay.availableTotal : null,
      periodSaleableNights,
      periodOooNights,
      periodAvailableNights,
      occupancyNonOooPct,
      paidPax,
      totalPax,
      roomRevenueLocal: round2(roomRevenueLocal),
      unmappedPaidRooms,
      unmappedHouseUseRooms,
    },
    verdict,
    verdictLabel,
    verdictDescription,
    overLimitCount,
    rows,
    bulkOrDispenserNames,
  };
}
