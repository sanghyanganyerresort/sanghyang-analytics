import type { RoomTypeCode } from "@/lib/dashboard/room-types";
import { parseAllRf24, parseAllRf25 } from "@/lib/vhp-report/parsers";
import type { HkItemRow, HkMovementRow } from "./queries";

/** 6 kategori tipe kamar pada dokumen `STANDARD ROOM SET UP 2021` (8/6/2021). */
export type RoomSetupTypeId =
  | "krakatau"
  | "krakatau_suite"
  | "sanghyang_deluxe"
  | "sanghyang_suite"
  | "baduy_condo"
  | "baduy_suite";

export const ROOM_SETUP_TYPES: readonly {
  id: RoomSetupTypeId;
  label: string;
  shortLabel: string;
  vhpCodes: readonly RoomTypeCode[];
  /** Jumlah unit pada dokumen Standard Room Set Up 2021. */
  units2021: number;
  /** Jumlah kamar saleable aktif di VHP 2026 (61 kamar). */
  unitsVhp: number;
}[] = [
  { id: "krakatau", label: "Krakatau (KV + KVB)", shortLabel: "Krakatau", vhpCodes: ["KV", "KVB"], units2021: 17, unitsVhp: 17 },
  { id: "krakatau_suite", label: "Krakatau Suite", shortLabel: "Krak. Suite", vhpCodes: ["KS"], units2021: 3, unitsVhp: 3 },
  { id: "sanghyang_deluxe", label: "Sanghyang Deluxe", shortLabel: "SRD", vhpCodes: ["SRD"], units2021: 22, unitsVhp: 22 },
  { id: "sanghyang_suite", label: "Sanghyang Suite", shortLabel: "S. Suite", vhpCodes: ["SS"], units2021: 2, unitsVhp: 2 },
  { id: "baduy_condo", label: "Baduy Condo", shortLabel: "Baduy Condo", vhpCodes: ["BC"], units2021: 12, unitsVhp: 12 },
  { id: "baduy_suite", label: "Baduy Suite", shortLabel: "Baduy Suite", vhpCodes: ["BS"], units2021: 6, unitsVhp: 5 },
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

/** Memetakan kode RmType VHP (`KV`/`KVB`/`KS`/`SRD`/`SS`/`BC`/`BS`) ke kategori `STANDARD ROOM SET UP 2021`. */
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

/** Memetakan label kategori kamar pada arsip VHP `rf=24` (`ROOM RECAPITULATION`) ke kategori `STANDARD ROOM SET UP 2021`. */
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

/**
 * Ringkasan okupansi harian dari arsip VHP `rf=25` (Room Revenue Breakdown) & `rf=24` (Room Recapitulation).
 * 100% agregat per tanggal & tipe kamar — tanpa nama tamu maupun nomor tagihan (privasi PII terjaga).
 */
export interface HkVhpRoomDay {
  date: string;
  paidByType: RoomSetupCounts;
  arrivalsByType: RoomSetupCounts;
  compByType: RoomSetupCounts;
  houseUseByType: RoomSetupCounts;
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
 * Membangun ringkasan okupansi harian per tipe kamar dari arsip server VHP `rf=24` & `rf=25` untuk 1 tanggal.
 * - `rf=25` (`Room Revenue and Occupancy Report`) menjadi sumber utama per nomor kamar, pax, Arrival/Depart, & segmen.
 * - `rf=24` (`ROOM RECAPITULATION`) melengkapi hitungan Compliment per kategori kamar bila tidak terpisah di `rf=25`.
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

  // Lengkapi hitungan Compliment per kategori dari rf=24 jika belum terdeteksi dari segmen rf=25
  if (rf24Lines && rf24Lines.length > 0) {
    const rf24Parsed = parseAllRf24({ [date]: [...rf24Lines] })[0];
    if (rf24Parsed) {
      if (compTotal === 0 && rf24Parsed.compl > 0) {
        for (const [cat, stats] of Object.entries(rf24Parsed.byCat)) {
          if (stats.comp <= 0) continue;
          const setupType = rf24CategoryToSetupType(cat);
          if (setupType) {
            compByType[setupType] += stats.comp;
            compTotal += stats.comp;
          }
        }
      }
      // Fallback bila rf=25 kosong pada tanggal tersebut tetapi rf=24 ada
      if (rf25Rows.length === 0) {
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
      }
    }
  }

  return {
    date,
    paidByType,
    arrivalsByType,
    compByType,
    houseUseByType,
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

export type StandardAmenityUnitMode = "exact_1_to_1" | "pack_to_piece" | "bulk_dispenser" | "bulk_pack_unknown";

export interface StandardAmenityRule {
  id: string;
  name: string;
  sheetUnit: string;
  /** Jatah standar per 1 kamar sesuai dokumen `STANDARD ROOM SET UP 2021` atau tambahan operasional 2026 terverifikasi. */
  perRoom: RoomSetupCounts;
  /** Batas stok maksimum kolom hijau 2021; null untuk item tambahan operasional 2026 yang tidak tercetak pada lembar 2021. */
  maxStock2021: number | null;
  /** Batas stok minimum kolom hijau 2021; null untuk item tambahan operasional 2026 yang tidak tercetak pada lembar 2021. */
  minStock2021: number | null;
  /** Kode artikel resmi VHP pada gudang Housekeeping (`sheet_hk_items`). */
  hkItemCodes: readonly string[];
  unitMode: StandardAmenityUnitMode;
  /** Faktor konversi satuan stok HK ke satuan acuan (mis. 60 atau 250 sachet/pack); null bila kemasan curah/belum terdefinisi. */
  unitMultiplier: number | null;
  note: string | null;
}

/**
 * Daftar lengkap 21 item Guest Amenities dari dokumen `STANDARD ROOM SET UP 2021` (8/6/2021)
 * ditambah 2 item operasional aktif 2026 yang terverifikasi dari log HK & Master VHP (Air Mineral 600 Ml & Gula Sachet).
 */
export const STANDARD_GUEST_AMENITIES_2021: readonly StandardAmenityRule[] = [
  {
    id: "air_mineral_600ml",
    name: "Air Mineral 600 Ml",
    sheetUnit: "Btl",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    maxStock2021: null,
    minStock2021: null,
    hkItemCodes: ["2200003"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Tambahan operasional 2026 (empiris VHP & log HK: 4 Btl Villa/Condo/Suite, 2 Btl SRD/SS).",
  },
  {
    id: "dental_kit",
    name: "Dental Kit",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    maxStock2021: 3000,
    minStock2021: 1000,
    hkItemCodes: ["3304051"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "slippers",
    name: "Slippers",
    sheetUnit: "Pair",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    maxStock2021: 3000,
    minStock2021: 1000,
    hkItemCodes: ["3304007"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "tissue_roll",
    name: "Tissue Roll (Roll)",
    sheetUnit: "Roll",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 1500,
    minStock2021: 750,
    hkItemCodes: ["3304113"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "coffee_instant",
    name: "Coffee instant",
    sheetUnit: "Sachet",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 3000,
    minStock2021: 800,
    hkItemCodes: ["1107724"],
    unitMode: "pack_to_piece",
    unitMultiplier: 60,
    note: "Stok HK memakai 1107724 (@60 sachet/pack); dikonversi × 60 sachet.",
  },
  {
    id: "tea_bag",
    name: "Tea Bag",
    sheetUnit: "Sachet",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 3000,
    minStock2021: 800,
    hkItemCodes: ["1107723"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "gula_sachet",
    name: "Gula Sachet",
    sheetUnit: "Sachet",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    maxStock2021: null,
    minStock2021: null,
    hkItemCodes: ["1107005"],
    unitMode: "pack_to_piece",
    unitMultiplier: 250,
    note: "Tambahan operasional 2026 (pasangan kopi/teh; stok HK 1107005 @250 sachet/pack di Master VHP).",
  },
  {
    id: "shower_cap",
    name: "Shower Cap",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 1500,
    minStock2021: 500,
    hkItemCodes: ["3304004"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "sanitary_bag",
    name: "Sanitary bag",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 1500,
    minStock2021: 500,
    hkItemCodes: ["3304052"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: null,
  },
  {
    id: "laundry_bag",
    name: "Laundry Bag",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    maxStock2021: 3000,
    minStock2021: 1000,
    hkItemCodes: ["3304115"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Stok HK 3304115 (Pcs); 3304135 Plastik Laundry Bening (Pack @12) tercatat terpisah.",
  },
  {
    id: "sewing_kit",
    name: "Sewing kit",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 0, krakatau_suite: 2, sanghyang_deluxe: 0, sanghyang_suite: 1, baduy_condo: 0, baduy_suite: 2 },
    maxStock2021: 300,
    minStock2021: 100,
    hkItemCodes: ["3999026"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus kamar Suite (Krakatau Suite, Sanghyang Suite, Baduy Suite).",
  },
  {
    id: "sunlight_sachet",
    name: "Sunlight Sachet",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 1, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 1, baduy_suite: 1 },
    maxStock2021: 1350,
    minStock2021: 350,
    hkItemCodes: ["3302156"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus unit berpantry (Krakatau, Krakatau Suite, Baduy Condo, Baduy Suite); stok HK memakai Sunlight 100ml.",
  },
  {
    id: "sponge",
    name: "Sponge",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 1, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 1, baduy_suite: 1 },
    maxStock2021: 1350,
    minStock2021: 350,
    hkItemCodes: ["3303005"],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus unit berpantry (Krakatau, Krakatau Suite, Baduy Condo, Baduy Suite).",
  },
  {
    id: "facial_tissue",
    name: "Isi Facial Tissue (Pack)",
    sheetUnit: "Pack kecil",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 1500,
    minStock2021: 750,
    hkItemCodes: ["3304177"],
    unitMode: "bulk_pack_unknown",
    unitMultiplier: null,
    note: "Stok HK memakai kemasan curah 3304177 Tissue Facial 1Kg (Pack); belum ada faktor konversi ke kotak/kamar.",
  },
  {
    id: "plastic_sampah",
    name: "Plastic sampah (Pc)",
    sheetUnit: "Pc",
    perRoom: { krakatau: 5, krakatau_suite: 6, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 6, baduy_suite: 6 },
    maxStock2021: 5000,
    minStock2021: 2000,
    hkItemCodes: ["3303101", "3303004"],
    unitMode: "bulk_pack_unknown",
    unitMultiplier: null,
    note: "Stok HK memakai satuan Pack (50x60 / 90x120); jumlah lembar per pack belum didefinisikan di master VHP.",
  },
  {
    id: "bath_gel",
    name: "Bath Gel",
    sheetUnit: "Pcs/botol",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    maxStock2021: 3000,
    minStock2021: 1000,
    hkItemCodes: ["3304138", "3302092"],
    unitMode: "bulk_dispenser",
    unitMultiplier: null,
    note: "Operasional 2026 memakai dispenser isi ulang jerigen 20L (3304138 / 3302092), bukan botol satuan.",
  },
  {
    id: "shampoo",
    name: "Shampoo",
    sheetUnit: "Pcs/botol",
    perRoom: { krakatau: 4, krakatau_suite: 4, sanghyang_deluxe: 2, sanghyang_suite: 2, baduy_condo: 4, baduy_suite: 4 },
    maxStock2021: 3000,
    minStock2021: 1000,
    hkItemCodes: ["3304139"],
    unitMode: "bulk_dispenser",
    unitMultiplier: null,
    note: "Operasional 2026 memakai dispenser isi ulang jerigen 20L (3304139), bukan botol satuan.",
  },
  {
    id: "bar_soap",
    name: "Bar Soap",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 1500,
    minStock2021: 500,
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Discontinued di VHP (0 stok se-hotel, 0 pembelian 4 bln terakhir; digantikan Hand Soap dispenser 3303134).",
  },
  {
    id: "body_lotion",
    name: "Body Lotion",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 1500,
    minStock2021: 500,
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Discontinued di VHP (0 stok se-hotel, 0 pembelian 4 bln terakhir).",
  },
  {
    id: "comb",
    name: "Comb (sisir)",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 0, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 1, baduy_condo: 0, baduy_suite: 1 },
    maxStock2021: 165,
    minStock2021: 55,
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus Suite; discontinued di VHP (0 stok se-hotel, 0 pembelian 4 bln terakhir).",
  },
  {
    id: "shaving_kit",
    name: "Shaving kit",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 0, krakatau_suite: 2, sanghyang_deluxe: 0, sanghyang_suite: 1, baduy_condo: 0, baduy_suite: 2 },
    maxStock2021: 300,
    minStock2021: 100,
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus Suite; tidak aktif di HK (0 pembelian 4 bln terakhir; sisa dorman 3304067 hanya di Main Store).",
  },
  {
    id: "shoe_polish",
    name: "Shoe polish",
    sheetUnit: "Pcs",
    perRoom: { krakatau: 0, krakatau_suite: 2, sanghyang_deluxe: 0, sanghyang_suite: 1, baduy_condo: 0, baduy_suite: 2 },
    maxStock2021: 120,
    minStock2021: 40,
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Khusus Suite; tidak aktif di HK (0 pembelian 4 bln terakhir; sisa dorman 3304045 di Main Store; lembar 2021: Baduy Suite tertulis 2 namun total baris 8).",
  },
  {
    id: "laundry_list",
    name: "Laundry List",
    sheetUnit: "Lbr",
    perRoom: { krakatau: 2, krakatau_suite: 2, sanghyang_deluxe: 1, sanghyang_suite: 1, baduy_condo: 2, baduy_suite: 2 },
    maxStock2021: 1500,
    minStock2021: 500,
    hkItemCodes: [],
    unitMode: "exact_1_to_1",
    unitMultiplier: 1,
    note: "Tidak aktif di HK (0 pembelian 4 bln terakhir; sisa dorman 3305015 hanya di Main Store).",
  },
] as const;

export interface StandardLinenParRule {
  id: string;
  name: string;
  twoParStock2021: number;
  hkItemCodes: readonly string[];
  note: string | null;
}

/** Acuan 2 Par Stock Linen & Towel pada dokumen `STANDARD ROOM SET UP 2021` (dibandingkan ke Stok Akhir HK). */
export const STANDARD_LINEN_2_PAR_2021: readonly StandardLinenParRule[] = [
  { id: "inner_duvet_small", name: "Inner Duvet 165x235", twoParStock2021: 60, hkItemCodes: ["3316062"], note: null },
  { id: "inner_duvet_large", name: "Inner Duvet 235x235", twoParStock2021: 80, hkItemCodes: ["3316063"], note: "Di stok HK tercatat Duvet 225 x 235 inner." },
  { id: "cover_duvet_large", name: "Cover Duvet Besar", twoParStock2021: 148, hkItemCodes: ["3316057"], note: "Di stok HK tercatat Duvet 225 x 235 Cover." },
  { id: "cover_duvet_small", name: "Cover Duvet Kecil", twoParStock2021: 104, hkItemCodes: ["3316058"], note: null },
  { id: "bath_towel", name: "Bath Towel", twoParStock2021: 400, hkItemCodes: ["3316001"], note: null },
  { id: "bath_mat", name: "Bath Mat", twoParStock2021: 200, hkItemCodes: ["3316012"], note: null },
  { id: "pillows", name: "Pillows", twoParStock2021: 400, hkItemCodes: ["3316010"], note: null },
  { id: "pillow_case", name: "Pillow Case", twoParStock2021: 800, hkItemCodes: ["3316005"], note: null },
  { id: "clothes_hanger", name: "Clothes Hanger", twoParStock2021: 200, hkItemCodes: ["3304025"], note: "Occ 100% = 400; kolom 2 Par Stock pada lembar 2021 tertulis 200." },
] as const;

export type RoomSetupBasis = "paid_nights" | "check_in_only" | "include_house_use";

export type AmenityComparisonStatus =
  | "sesuai"
  | "di_atas_standar"
  | "di_bawah_standar"
  | "beda_satuan"
  | "belum_di_stok_hk"
  | "belum_ada_vhp";

export type AmenityStockParStatus =
  | "cukup"
  | "di_bawah_min"
  | "di_atas_max"
  | "tanpa_patokan"
  | "beda_satuan"
  | "belum_di_stok_hk";

export interface AmenityComparisonRow {
  rule: StandardAmenityRule;
  matchedItems: { itemCode: string; itemName: string; unit: string | null; stockAkhir: number | null }[];
  expectedQty: number | null;
  actualRawQty: number;
  actualRawUnit: string | null;
  /** Rincian OUT aktual per kode barang HK agar item multi-satuan (mis. Jrg vs Gln) tidak tercampur. */
  actualRawParts: { itemCode: string; unit: string | null; qty: number }[];
  actualComparableQty: number | null;
  deltaQty: number | null;
  ratioPct: number | null;
  status: AmenityComparisonStatus;
  /** Stok akhir HK dalam satuan acuan 2021 untuk dibandingkan ke patokan Min–Max hijau pada Gambar 4. */
  stockAkhirComparable: number | null;
  stockParStatus: AmenityStockParStatus;
}

export interface ExtraRoomOutItem {
  itemCode: string;
  itemName: string;
  unit: string | null;
  qtyOut: number;
  locations: string[];
}

export interface LinenParCheckRow {
  rule: StandardLinenParRule;
  actualStockAkhir: number;
  deltaFrom2Par: number;
  matchedNames: string[];
  ok: boolean;
}

export interface HkRoomSetupComparisonResult {
  dateFrom: string;
  dateTo: string;
  basis: RoomSetupBasis;
  archiveDaysCount: number;
  coveredDateMin: string | null;
  coveredDateMax: string | null;
  roomTotalsByType: RoomSetupCounts;
  summary: {
    paidRooms: number;
    dayUseRooms: number;
    compRooms: number;
    houseUseRooms: number;
    arrivalsRooms: number;
    stayOverRooms: number;
    basisRoomsTotal: number;
    paidPax: number;
    totalPax: number;
    roomRevenueLocal: number;
    unmappedPaidRooms: number;
    unmappedHouseUseRooms: number;
  };
  amenities: AmenityComparisonRow[];
  extraRoomItems: ExtraRoomOutItem[];
  linenParChecks: LinenParCheckRow[];
  counts: {
    sesuai: number;
    diAtasStandar: number;
    diBawahStandar: number;
    bedaSatuan: number;
    belumDiStokHk: number;
    belumAdaVhp: number;
  };
}

const ROOM_LOCATION_RE = /\b(room|kamar|srd|ss|ks|kv|kvb|bc|bs|krakatau|baduy|sanghyang|suite|condo|deluxe)\b/i;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Membandingkan barang keluar aktual Housekeeping (`/data-sheets`) pada periode `[dateFrom, dateTo]`
 * terhadap okupansi VHP `Room Revenue Breakdown` (`rf=25` + `rf=24`) sesuai matriks `STANDARD ROOM SET UP 2021`.
 */
export function compareHkOutAgainstVhpRooms(params: {
  days: readonly HkVhpRoomDay[];
  items: readonly HkItemRow[];
  movements: readonly HkMovementRow[];
  dateFrom: string;
  dateTo: string;
  basis: RoomSetupBasis;
}): HkRoomSetupComparisonResult {
  const { days, items, movements, dateFrom, dateTo, basis } = params;

  const daysInRange = days.filter((d) => d.date >= dateFrom && d.date <= dateTo).sort((a, b) => a.date.localeCompare(b.date));
  const roomTotalsByType = emptyRoomSetupCounts();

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

    for (const rt of ROOM_SETUP_TYPES) {
      const id = rt.id;
      if (basis === "check_in_only") {
        roomTotalsByType[id] += d.arrivalsByType[id];
      } else if (basis === "include_house_use") {
        roomTotalsByType[id] += d.paidByType[id] + d.compByType[id] + d.houseUseByType[id];
      } else {
        roomTotalsByType[id] += d.paidByType[id] + d.compByType[id];
      }
    }
  }

  const basisRoomsTotal = Object.values(roomTotalsByType).reduce((s, n) => s + n, 0);

  // Kumpulkan OUT aktual HK pada [dateFrom, dateTo] (kecuali transfer_out & baris terekonsiliasi),
  // serta pisahkan OUT khusus lokasi kamar agar Barang Kamar Lain tidak tercampur pemakaian PA/Spa/Laundry.
  const itemByCode = new Map(items.map((i) => [i.item_code, i]));
  const outByCode = new Map<string, number>();
  const roomOutByCode = new Map<string, number>();
  const roomLocationsByCode = new Map<string, Set<string>>();

  for (const m of movements) {
    if (m.movement_date < dateFrom || m.movement_date > dateTo) continue;
    if (m.reconciled_by_movement_id || m.movement_kind === "transfer_out") continue;
    const q = m.qty_out ?? 0;
    if (q <= 0) continue;
    outByCode.set(m.item_code, (outByCode.get(m.item_code) ?? 0) + q);
    const loc = m.location?.trim();
    if (loc && ROOM_LOCATION_RE.test(loc)) {
      roomOutByCode.set(m.item_code, (roomOutByCode.get(m.item_code) ?? 0) + q);
      const set = roomLocationsByCode.get(m.item_code) ?? new Set<string>();
      set.add(loc);
      roomLocationsByCode.set(m.item_code, set);
    }
  }

  const mappedCodes = new Set<string>();
  const hasVhpArchive = daysInRange.length > 0;
  const counts = {
    sesuai: 0,
    diAtasStandar: 0,
    diBawahStandar: 0,
    bedaSatuan: 0,
    belumDiStokHk: 0,
    belumAdaVhp: 0,
  };

  const amenities: AmenityComparisonRow[] = STANDARD_GUEST_AMENITIES_2021.map((rule) => {
    for (const c of rule.hkItemCodes) mappedCodes.add(c);
    const matchedItems = rule.hkItemCodes
      .map((code) => itemByCode.get(code))
      .filter((it): it is HkItemRow => Boolean(it))
      .map((it) => ({
        itemCode: it.item_code,
        itemName: it.item_name,
        unit: it.unit,
        stockAkhir: it.stock_akhir,
      }));

    let expectedQty: number | null = null;
    if (hasVhpArchive) {
      let sum = 0;
      for (const rt of ROOM_SETUP_TYPES) {
        sum += roomTotalsByType[rt.id] * rule.perRoom[rt.id];
      }
      expectedQty = round2(sum);
    }

    const actualRawParts = matchedItems.map((it) => ({
      itemCode: it.itemCode,
      unit: it.unit,
      qty: round2(outByCode.get(it.itemCode) ?? 0),
    }));
    const actualRawQty = round2(actualRawParts.reduce((s, p) => s + p.qty, 0));
    const actualRawUnit = matchedItems[0]?.unit ?? null;

    if (matchedItems.length === 0) {
      counts.belumDiStokHk += 1;
      return {
        rule,
        matchedItems,
        expectedQty,
        actualRawQty: 0,
        actualRawUnit: null,
        actualRawParts: [],
        actualComparableQty: null,
        deltaQty: null,
        ratioPct: null,
        status: "belum_di_stok_hk",
        stockAkhirComparable: null,
        stockParStatus: "belum_di_stok_hk",
      };
    }

    if (rule.unitMultiplier === null) {
      counts.bedaSatuan += 1;
      return {
        rule,
        matchedItems,
        expectedQty,
        actualRawQty,
        actualRawUnit,
        actualRawParts,
        actualComparableQty: null,
        deltaQty: null,
        ratioPct: null,
        status: "beda_satuan",
        stockAkhirComparable: null,
        stockParStatus: "beda_satuan",
      };
    }

    const stockAkhirComparable = round2(
      matchedItems.reduce((s, it) => s + (it.stockAkhir ?? 0), 0) * rule.unitMultiplier,
    );
    const stockParStatus: AmenityStockParStatus =
      rule.minStock2021 === null || rule.maxStock2021 === null
        ? "tanpa_patokan"
        : stockAkhirComparable < rule.minStock2021
          ? "di_bawah_min"
          : stockAkhirComparable > rule.maxStock2021
            ? "di_atas_max"
            : "cukup";

    const actualComparableQty = round2(actualRawQty * rule.unitMultiplier);
    if (expectedQty === null) {
      counts.belumAdaVhp += 1;
      return {
        rule,
        matchedItems,
        expectedQty: null,
        actualRawQty,
        actualRawUnit,
        actualRawParts,
        actualComparableQty,
        deltaQty: null,
        ratioPct: null,
        status: "belum_ada_vhp",
        stockAkhirComparable,
        stockParStatus,
      };
    }

    const deltaQty = round2(actualComparableQty - expectedQty);
    const ratioPct = expectedQty > 0 ? round2((actualComparableQty / expectedQty) * 100) : actualComparableQty === 0 ? 100 : null;

    let status: AmenityComparisonStatus;
    if (expectedQty === 0 && actualComparableQty === 0) {
      status = "sesuai";
      counts.sesuai += 1;
    } else if (expectedQty === 0 && actualComparableQty > 0) {
      status = "di_atas_standar";
      counts.diAtasStandar += 1;
    } else if (ratioPct !== null && ratioPct > 110) {
      status = "di_atas_standar";
      counts.diAtasStandar += 1;
    } else if (ratioPct !== null && ratioPct < 90) {
      status = "di_bawah_standar";
      counts.diBawahStandar += 1;
    } else {
      status = "sesuai";
      counts.sesuai += 1;
    }

    return {
      rule,
      matchedItems,
      expectedQty,
      actualRawQty,
      actualRawUnit,
      actualRawParts,
      actualComparableQty,
      deltaQty,
      ratioPct,
      status,
      stockAkhirComparable,
      stockParStatus,
    };
  });

  // Barang keluar khusus ke lokasi kamar di luar 23 item Guest Amenities (mis. Bayfresh, pengharum, perlengkapan kamar lain)
  const extraRoomItems: ExtraRoomOutItem[] = [];
  for (const [code, qtyOut] of roomOutByCode.entries()) {
    if (mappedCodes.has(code)) continue;
    const locs = [...(roomLocationsByCode.get(code) ?? [])].sort();
    const item = itemByCode.get(code);
    extraRoomItems.push({
      itemCode: code,
      itemName: item?.item_name ?? code,
      unit: item?.unit ?? null,
      qtyOut: round2(qtyOut),
      locations: locs,
    });
  }
  extraRoomItems.sort((a, b) => b.qtyOut - a.qtyOut);

  // Cek 2 Par Stock Linen & Towel terhadap stok akhir HK
  const linenParChecks: LinenParCheckRow[] = STANDARD_LINEN_2_PAR_2021.map((rule) => {
    const matched = rule.hkItemCodes.map((c) => itemByCode.get(c)).filter((it): it is HkItemRow => Boolean(it));
    const actualStockAkhir = round2(matched.reduce((s, it) => s + (it.stock_akhir ?? 0), 0));
    const deltaFrom2Par = round2(actualStockAkhir - rule.twoParStock2021);
    return {
      rule,
      actualStockAkhir,
      deltaFrom2Par,
      matchedNames: matched.map((m) => m.item_name),
      ok: actualStockAkhir >= rule.twoParStock2021,
    };
  });

  return {
    dateFrom,
    dateTo,
    basis,
    archiveDaysCount: daysInRange.length,
    coveredDateMin: daysInRange[0]?.date ?? null,
    coveredDateMax: daysInRange[daysInRange.length - 1]?.date ?? null,
    roomTotalsByType,
    summary: {
      paidRooms,
      dayUseRooms,
      compRooms,
      houseUseRooms,
      arrivalsRooms,
      stayOverRooms,
      basisRoomsTotal,
      paidPax,
      totalPax,
      roomRevenueLocal: round2(roomRevenueLocal),
      unmappedPaidRooms,
      unmappedHouseUseRooms,
    },
    amenities,
    extraRoomItems,
    linenParChecks,
    counts,
  };
}
