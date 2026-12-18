import { describe, expect, it } from "vitest";
import type { RoomTypeCode } from "@/lib/dashboard/room-types";
import type { HkItemRow, HkMovementRow } from "./queries";
import {
  buildHkVhpRoomDayFromArchive,
  buildHkVhpRoomDayFromLiveOccupancy,
  classifyHkMovementLocation,
  compareHkOutAgainstVhpRooms,
  ROOM_SETUP_TYPES,
  STANDARD_GUEST_AMENITIES_2021,
} from "./hk-room-setup-compare";

const SAMPLE_RF25 = [
  "135,56",
  "##header",
  "Room Revenue and Occupancy Report",
  "##end-header",
  "PURNOMO,  MR.            SANGHYANG INDAH SPA RESO 103   1 16/12/26 18/12/26 INA HOUSE USE           0.00          0 Rp          0        0",
  "BAGJA BAGJA,  MR.        Agoda Travel,  Pte. Ltd  105   2 17/12/26 18/12/26 INA FIT-TA        354,551.00    354,551 Rp      79827        0",
  "Sarah Allysa,  MRS.      Expedia.com,             117   2 16/12/26 18/12/26 INA FIT-TA        344,802.00    344,802 Rp      79818        0",
  "SITI MASTIAH,  MRS.      Agoda Travel,  Pte. Ltd  132   2 17/12/26 18/12/26 INA FIT-TA        637,850.00    637,850 Rp      79831        0",
  "Taufik Maulana,  MR.                              210   2 17/12/26 17/12/26 INA WALK IN       300,000.00    300,000 Rp      79825        0",
  "YULIANTO ,  Mr.                                   529   4 17/12/26 18/12/26 INA WALK IN       595,639.00    595,639 Rp      79826        0",
  "##end-of-file",
];

// Meniru format aktual NiteHist VHP rf=24 lengkap dengan kolom SALEABLE dan O-O-0 per kategori kamar.
const SAMPLE_RF24 = [
  "83,59",
  "##header",
  "ROOM RECAPITULATION - 17/12/26",
  "##end-header",
  "R O O M           SALEABLE  OCCUPIED   DAYUSE    COMPL     C.B    VACANT  O-O-0",
  "BADUY VILLA              0                                                     ",
  "BADUY CONDO             12         1                                   9      2",
  "KRAKATAU VILLA           6                                             5      1",
  "KRAKATAU SUITE           3                                             2      1",
  "KRAKATAU VILLA B        11                                             2      9",
  "SANGHYANG DELUXE        22         2        1        1                18       ",
  "BADUY SUITE              5                                             5       ",
  "SANGHYANG SUITE          2         1                                   1       ",
  "-----------------------------------------------------------------------------------",
  "T O T A L               61         4        1        1                42     13",
];

const ROOM_MAP = new Map<string, RoomTypeCode | null>([
  ["103", "SRD"],
  ["105", "SRD"],
  ["117", "SRD"],
  ["132", "SS"],
  ["210", "SRD"],
  ["529", "BC"],
  ["505", "BS"],
]);

function makeHkItem(code: string, name: string, unit: string, stockAkhir = 100): HkItemRow {
  return {
    period_month: "2026-12-01",
    item_code: code,
    item_name: name,
    unit,
    stock_awal: stockAkhir,
    total_in: 0,
    total_out: 0,
    total_transfer_in: 0,
    total_transfer_out: 0,
    stock_akhir: stockAkhir,
    average_price: 1000,
    stock_value: stockAkhir * 1000,
  };
}

describe("hk-room-setup-compare (Keluar HK vs Kamar Terjual VHP Non-OOO)", () => {
  it("tidak menanam hardcode jumlah kamar 2021 maupun VHP pada definisi ROOM_SETUP_TYPES", () => {
    expect(ROOM_SETUP_TYPES).toHaveLength(6);
    for (const rt of ROOM_SETUP_TYPES) {
      expect("units2021" in rt).toBe(false);
      expect("unitsVhp" in rt).toBe(false);
    }
  });

  it("mengurai kapasitas kamar dapat terjual (SALEABLE - O-O-O) dari rf=24 dan mencegah hitung ganda House Use maupun COMPL saat rf=25 kosong", () => {
    const day = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: SAMPLE_RF25,
      roomTypeByRoomNo: ROOM_MAP,
    });

    // Kapasitas non-OOO murni dari VHP rf=24:
    // Krakatau (KV 6-1=5, KVB 11-9=2) = 7, KS 3-1=2, SRD 22-0=22, SS 2-0=2, BC 12-2=10, BS 5-0=5 -> total 48 dari 61 (13 OOO)
    expect(day.hasRf24Capacity).toBe(true);
    expect(day.saleableTotal).toBe(61);
    expect(day.oooTotal).toBe(13);
    expect(day.availableTotal).toBe(48);
    expect(day.saleableByType.krakatau).toBe(17);
    expect(day.oooByType.krakatau).toBe(10);
    expect(day.availableByType.krakatau).toBe(7);
    expect(day.availableByType.krakatau_suite).toBe(2);
    expect(day.availableByType.sanghyang_deluxe).toBe(22);
    expect(day.availableByType.sanghyang_suite).toBe(2);
    expect(day.availableByType.baduy_condo).toBe(10);
    expect(day.saleableByType.baduy_suite).toBe(5);
    expect(day.oooByType.baduy_suite).toBe(0);
    expect(day.availableByType.baduy_suite).toBe(5);

    // 105, 117, 210 (SRD), 132 (SS), 529 (BC) = 5 paid; 103 (SRD) HOUSE USE -> tidak dihitung ganda ke compByType
    expect(day.paidTotal).toBe(5);
    expect(day.dayUseTotal).toBe(1);
    expect(day.arrivalsTotal).toBe(4);
    expect(day.stayOverTotal).toBe(1);
    expect(day.houseUseTotal).toBe(1);
    expect(day.compTotal).toBe(0);
    expect(JSON.stringify(day)).not.toContain("BAGJA");
    expect(JSON.stringify(day)).not.toContain("PURNOMO");

    // Fallback saat rf=25 kosong tetapi rf=24 punya COMPL=1: tidak boleh menggandakan compTotal menjadi 2!
    const rf24Only = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: null,
      roomTypeByRoomNo: ROOM_MAP,
    });
    expect(rf24Only.paidTotal).toBe(5); // 4 occ + 1 du
    expect(rf24Only.compTotal).toBe(1);
    expect(rf24Only.compByType.sanghyang_deluxe).toBe(1);
  });

  it("mengklasifikasikan lokasi mutasi keluar HK ke tipe kamar, lokasi umum Room, atau non-kamar secara deterministik", () => {
    expect(classifyHkMovementLocation("SRD")).toEqual({ roomShares: { sanghyang_deluxe: 1 }, genericShare: 0, otherShare: 0 });
    expect(classifyHkMovementLocation("Room SRD")).toEqual({ roomShares: { sanghyang_deluxe: 1 }, genericShare: 0, otherShare: 0 });
    expect(classifyHkMovementLocation("Room & SRD")).toEqual({ roomShares: { sanghyang_deluxe: 1 }, genericShare: 0, otherShare: 0 });
    expect(classifyHkMovementLocation("SRD & BC")).toEqual({
      roomShares: { sanghyang_deluxe: 0.5, baduy_condo: 0.5 },
      genericShare: 0,
      otherShare: 0,
    });
    expect(classifyHkMovementLocation("Krakatau Suite")).toEqual({ roomShares: { krakatau_suite: 1 }, genericShare: 0, otherShare: 0 });
    expect(classifyHkMovementLocation("Krakata")).toEqual({ roomShares: { krakatau: 1 }, genericShare: 0, otherShare: 0 });
    expect(classifyHkMovementLocation("Baduy Suite")).toEqual({ roomShares: { baduy_suite: 1 }, genericShare: 0, otherShare: 0 });
    expect(classifyHkMovementLocation("Room 505")).toEqual({ roomShares: { baduy_suite: 1 }, genericShare: 0, otherShare: 0 });
    expect(classifyHkMovementLocation("Room")).toEqual({ roomShares: {}, genericShare: 1, otherShare: 0 });
    expect(classifyHkMovementLocation(null)).toEqual({ roomShares: {}, genericShare: 1, otherShare: 0 });
    expect(classifyHkMovementLocation("Laundry")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("Public Area")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("PA")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("Meeting Room")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("Room Service")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("Laundry Room")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("Spa Room")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("Kamar Mandi")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("Kamar Staf")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("Kamar Mess")).toEqual({ roomShares: {}, genericShare: 0, otherShare: 1 });
    expect(classifyHkMovementLocation("SRD; BC")).toEqual({
      roomShares: { sanghyang_deluxe: 0.5, baduy_condo: 0.5 },
      genericShare: 0,
      otherShare: 0,
    });
    expect(classifyHkMovementLocation("SRD BC")).toEqual({
      roomShares: { sanghyang_deluxe: 0.5, baduy_condo: 0.5 },
      genericShare: 0,
      otherShare: 0,
    });
    expect(classifyHkMovementLocation("SRD & Public Area")).toEqual({
      roomShares: { sanghyang_deluxe: 0.5 },
      genericShare: 0,
      otherShare: 0.5,
    });
  });

  it("menganggap pemakaian keluar lebih sedikit atau 0 sebagai Wajar (tidak memicu alarm), dan hanya menandai Melebihi Batas bila OUT > batas maksimal VHP", () => {
    expect(STANDARD_GUEST_AMENITIES_2021).toHaveLength(23);

    const day = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: SAMPLE_RF25,
      roomTypeByRoomNo: ROOM_MAP,
    });

    const items: HkItemRow[] = [
      makeHkItem("3304051", "Dental Kit", "pcs", 446),
      makeHkItem("3304007", "Guest Sleeper/Sandal Tamu", "Pair", 228),
      makeHkItem("1107724", "Nescafe Classic Sac 1,5Gr @60sac /pack", "Pack", 2),
      makeHkItem("2200003", "Air Mineral 600 Ml", "Btl", 86),
      makeHkItem("3304004", "Shower Cap", "Pcs", 400),
      makeHkItem("3304138", "Bath Gel 20 Liter", "Jrg", 1),
    ];

    // Basis paid_nights: SRD=3, SS=1, BC=1 -> 5 malam terjual dari 48 siap jual (10,42%)
    // Batas maks 4/4/2/2/4/4 = 3*2 + 1*2 + 1*4 = 12; Batas maks 2/2/1/1/2/2 = 6
    const lowUsageMovements: HkMovementRow[] = [
      { id: "1", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 4, location: "SRD", movement_kind: "out_usage" }, // 4 <= 12 -> Wajar!
      { id: "2", period_month: "2026-12-01", item_code: "3304007", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 12, location: "Room", movement_kind: "out_usage" }, // 12 <= 12 -> Wajar!
      { id: "3", period_month: "2026-12-01", item_code: "1107724", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 0.05, location: "Room", movement_kind: "out_usage" }, // 3 <= 6 -> Wajar!
      // Shower Cap & Air Mineral OUT = 0 -> tetap Wajar (tamu tidak wajib pakai semua amenities)
      // Mutasi tanggal 18/12 (belum ada arsip VHP) wajib dikecualikan agar tidak memicu alarm palsu
      { id: "uncovered", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-18", day: 18, qty_in: 0, qty_out: 100, location: "SRD", movement_kind: "out_usage" },
      // Transfer out tidak boleh dihitung sebagai pemakaian kamar
      { id: "tr", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 50, location: null, movement_kind: "transfer_out" },
    ];

    const calm = compareHkOutAgainstVhpRooms({
      days: [day],
      items,
      movements: lowUsageMovements,
      dateFrom: "2026-12-17",
      dateTo: "2026-12-18",
      basis: "paid_nights",
    });

    expect(calm.summary.latestAvailableNonOooTotal).toBe(48);
    expect(calm.summary.latestOooTotal).toBe(13);
    expect(calm.summary.occupancyNonOooPct).toBe(10.42);
    expect(calm.excludedUncoveredOutMovements).toBe(1);
    expect(calm.verdict).toBe("wajar");
    expect(calm.overLimitCount).toBe(0);
    expect(calm.rows).toHaveLength(5); // 5 item terukur di stok HK (Bath Gel 20L masuk bulkOrDispenserNames)
    expect(calm.rows.every((r) => r.status === "wajar")).toBe(true);
    expect(calm.bulkOrDispenserNames).toEqual(["Bath Gel"]);

    // Tambahkan pemakaian berlebih: Air Mineral keluar 15 Btl > batas maks 12 Btl -> wajib Melebihi Batas & muncul paling atas!
    const overRes = compareHkOutAgainstVhpRooms({
      days: [day],
      items,
      movements: [
        ...lowUsageMovements,
        { id: "over", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 15, location: "SRD", movement_kind: "out_usage" },
      ],
      dateFrom: "2026-12-17",
      dateTo: "2026-12-18",
      basis: "paid_nights",
    });

    expect(overRes.verdict).toBe("melebihi_batas");
    expect(overRes.overLimitCount).toBe(1);
    expect(overRes.rows[0].rule.id).toBe("air_mineral_600ml");
    expect(overRes.rows[0].status).toBe("melebihi_batas");
    expect(overRes.rows[0].actualComparableQty).toBe(15);
    expect(overRes.rows[0].maxAllowedQty).toBe(12);
  });

  it("menyaring item & menerapkan jatah per kamar otomatis ketika tipe kamar tertentu dipilih (klik kartu tipe kamar)", () => {
    const day = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: SAMPLE_RF25,
      roomTypeByRoomNo: ROOM_MAP,
    });

    const items: HkItemRow[] = [
      makeHkItem("3304051", "Dental Kit", "pcs", 446),
      makeHkItem("3304113", "Tissue Bathroom LIVI", "Roll", 160),
      makeHkItem("3999026", "Sewing Kits", "Pack", 80), // khusus Suite (0 di SRD & BC)
      makeHkItem("3302156", "Sunlight 100ml", "Pcs", 50), // khusus unit berpantry (0 di SRD & SS, 1 di BC)
    ];

    // SRD = 3 malam terjual -> jatah Dental Kit = 2/kamar (maks 6), Tissue Roll = 1/kamar (maks 3), Sewing/Sunlight = 0 (tidak tampil)
    // BC = 1 malam terjual -> jatah Dental Kit = 4/kamar (maks 4), Sunlight = 1/kamar (maks 1), Sewing = 0 (tidak tampil)
    const movements: HkMovementRow[] = [
      { id: "m1", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 8, location: "SRD", movement_kind: "out_usage" }, // 8 > 6 (Melebihi Batas di SRD!)
      { id: "m2", period_month: "2026-12-01", item_code: "3304113", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 2, location: "SRD & BC", movement_kind: "out_usage" }, // 1 ke SRD, 1 ke BC
      { id: "m3", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 10, location: "Room", movement_kind: "out_usage" }, // lokasi umum Room -> tidak boleh memicu false alarm di BC!
    ];

    const srd = compareHkOutAgainstVhpRooms({
      days: [day],
      items,
      movements,
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "paid_nights",
      roomType: "sanghyang_deluxe",
    });

    expect(srd.selectedRoomType).toBe("sanghyang_deluxe");
    expect(srd.selectedBasisRooms).toBe(3);
    expect(srd.hasGenericRoomMovements).toBe(true);
    // Sewing kit & Sunlight tidak masuk setup SRD (perRoom = 0 dan OUT SRD = 0)
    expect(srd.rows.map((r) => r.rule.id)).toEqual(["dental_kit", "tissue_roll"]);
    expect(srd.rows[0].perRoomQty).toBe(2);
    expect(srd.rows[0].maxAllowedQty).toBe(6);
    expect(srd.rows[0].actualComparableQty).toBe(8);
    expect(srd.rows[0].status).toBe("melebihi_batas");
    expect(srd.rows[1].perRoomQty).toBe(1);
    expect(srd.rows[1].maxAllowedQty).toBe(3);
    expect(srd.rows[1].actualComparableQty).toBe(1);
    expect(srd.rows[1].status).toBe("wajar");
    expect(srd.verdict).toBe("melebihi_batas");

    // Klik Baduy Condo: 1 malam terjual, Sunlight tampil (1/kamar), Dental Kit 4/kamar, lokasi umum Room (10) tidak memicu alarm palsu di BC
    const bc = compareHkOutAgainstVhpRooms({
      days: [day],
      items,
      movements,
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "paid_nights",
      roomType: "baduy_condo",
    });
    expect(bc.selectedBasisRooms).toBe(1);
    expect(bc.rows.map((r) => r.rule.id)).toContain("sunlight_sachet");
    expect(bc.rows.map((r) => r.rule.id)).not.toContain("sewing_kit");
    expect(bc.rows.find((r) => r.rule.id === "dental_kit")?.perRoomQty).toBe(4);
    expect(bc.rows.find((r) => r.rule.id === "dental_kit")?.actualComparableQty).toBe(0);
    expect(bc.rows.find((r) => r.rule.id === "tissue_roll")?.actualComparableQty).toBe(1);
    expect(bc.verdict).toBe("wajar");
  });

  it("menangani periode tanpa arsip VHP (belum_ada_data) dan 0 kamar terjual tanpa false positive (Zero Mock Data)", () => {
    const emptyRes = compareHkOutAgainstVhpRooms({
      days: [],
      items: [makeHkItem("3304051", "Dental Kit", "pcs", 100)],
      movements: [
        { id: "1", period_month: "2026-10-01", item_code: "3304051", movement_date: "2026-10-05", day: 5, qty_in: 0, qty_out: 20, location: "SRD", movement_kind: "out_usage" },
      ],
      dateFrom: "2026-10-01",
      dateTo: "2026-10-15",
      basis: "paid_nights",
    });
    expect(emptyRes.archiveDaysCount).toBe(0);
    expect(emptyRes.verdict).toBe("belum_ada_data");
    expect(emptyRes.summary.latestAvailableNonOooTotal).toBeNull();
    expect(emptyRes.summary.occupancyNonOooPct).toBeNull();

    const zeroRoomDay = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: [
        "83,59",
        "##header",
        "ROOM RECAPITULATION - 17/12/26",
        "##end-header",
        "R O O M           SALEABLE  OCCUPIED   DAYUSE    COMPL     C.B    VACANT  O-O-0",
        "BADUY SUITE              5                                             3      8",
        "SANGHYANG DELUXE        22                                            22       ",
        "-----------------------------------------------------------------------------------",
        "T O T A L               27         0        0        0                25      8",
      ],
      rf25Lines: ["135,56", "##header", "##end-header", "##end-of-file"],
      roomTypeByRoomNo: ROOM_MAP,
    });
    expect(zeroRoomDay.availableByType.baduy_suite).toBe(0);
    expect(zeroRoomDay.availableByType.sanghyang_deluxe).toBe(22);

    const zeroOk = compareHkOutAgainstVhpRooms({
      days: [zeroRoomDay],
      items: [makeHkItem("3304051", "Dental Kit", "pcs", 100)],
      movements: [],
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "paid_nights",
    });
    expect(zeroOk.verdict).toBe("wajar");

    const zeroLeak = compareHkOutAgainstVhpRooms({
      days: [zeroRoomDay],
      items: [makeHkItem("3304051", "Dental Kit", "pcs", 100)],
      movements: [
        { id: "leak", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 10, location: "SRD", movement_kind: "out_usage" },
      ],
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "paid_nights",
    });
    expect(zeroLeak.verdict).toBe("melebihi_batas");
    expect(zeroLeak.overLimitCount).toBe(1);
  });

  it("mengecualikan mutasi keluar lokasi non-kamar (PA, Public Area, Lobby, Meeting Room, Laundry, Room Service) dari Semua Tipe agar tidak memicu alarm palsu", () => {
    const day = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: SAMPLE_RF25,
      roomTypeByRoomNo: ROOM_MAP,
    });
    const items: HkItemRow[] = [
      makeHkItem("3304113", "Tissue Bathroom LIVI", "Roll", 160), // maks 3*1 + 1*1 + 1*2 = 6 Roll
      makeHkItem("2200003", "Air Mineral 600 Ml", "Btl", 200), // maks 3*2 + 1*2 + 1*4 = 12 Btl
    ];
    const movements: HkMovementRow[] = [
      // Pemakaian kamar tamu yang wajar (3 Roll tepat pada batas maks 3 SRD & di bawah batas 6 Semua Tipe)
      { id: "rm1", period_month: "2026-12-01", item_code: "3304113", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 3, location: "SRD", movement_kind: "out_usage" },
      // Pemakaian non-kamar dalam jumlah besar -> tidak boleh dihitung terhadap kamar tamu!
      { id: "pa1", period_month: "2026-12-01", item_code: "3304113", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 25, location: "Public Area", movement_kind: "out_usage" },
      { id: "pa2", period_month: "2026-12-01", item_code: "3304113", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 10, location: "PA", movement_kind: "out_usage" },
      { id: "mr1", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 40, location: "Meeting Room", movement_kind: "out_usage" },
      { id: "rs1", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 20, location: "Room Service", movement_kind: "out_usage" },
      // Lokasi campuran SRD & Public Area: 50% (2 Btl) ke kamar tamu SRD, 50% non-kamar
      { id: "mix1", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 4, location: "SRD & Public Area", movement_kind: "out_usage" },
      // Nilai NaN tidak boleh meracuni kalkulasi
      { id: "nan1", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: Number.NaN, location: "Room", movement_kind: "out_usage" },
    ];

    const resAll = compareHkOutAgainstVhpRooms({
      days: [day],
      items,
      movements,
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "paid_nights",
    });

    expect(resAll.verdict).toBe("wajar");
    expect(resAll.overLimitCount).toBe(0);
    expect(resAll.excludedNonRoomOutMovements).toBe(5);
    expect(resAll.rows.find((r) => r.rule.id === "tissue_roll")?.actualComparableQty).toBe(3);
    expect(resAll.rows.find((r) => r.rule.id === "air_mineral_600ml")?.actualComparableQty).toBe(2);

    const resSrd = compareHkOutAgainstVhpRooms({
      days: [day],
      items,
      movements,
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "paid_nights",
      roomType: "sanghyang_deluxe",
    });
    expect(resSrd.rows.find((r) => r.rule.id === "air_mineral_600ml")?.actualComparableQty).toBe(2);
    expect(resSrd.verdict).toBe("wajar");
  });

  it("menjaga konsistensi okupansi non-OOO & latestCapacityDate saat sebagian hari tidak memiliki rf=24, serta mencegah alarm palsu Check-in Baru pada hari tanpa rf=25", () => {
    const day16WithRf24 = buildHkVhpRoomDayFromArchive({
      date: "2026-12-16",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: SAMPLE_RF25,
      roomTypeByRoomNo: ROOM_MAP,
    });
    const day17Rf25Only = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: null,
      rf25Lines: SAMPLE_RF25,
      roomTypeByRoomNo: ROOM_MAP,
    });

    const partialCap = compareHkOutAgainstVhpRooms({
      days: [day16WithRf24, day17Rf25Only],
      items: [makeHkItem("3304051", "Dental Kit", "pcs", 100)],
      movements: [],
      dateFrom: "2026-12-16",
      dateTo: "2026-12-17",
      basis: "paid_nights",
    });

    expect(partialCap.coveredDateMax).toBe("2026-12-17");
    expect(partialCap.summary.latestCapacityDate).toBe("2026-12-16");
    expect(partialCap.summary.capacityDaysCount).toBe(1);
    expect(partialCap.summary.basisRoomsTotal).toBe(10); // 5 + 5
    expect(partialCap.summary.periodAvailableNights).toBe(48); // hanya dari tgl 16
    // Okupansi non-OOO harus dihitung hanya dari hari yg punya rf=24 (5 / 48 = 10.42%), bukan 10 / 48 = 20.83%!
    expect(partialCap.summary.occupancyNonOooPct).toBe(10.42);

    // Hari yang hanya punya rf=24 (rf=25 kosong padahal ada kamar terisi) tidak punya rincian arrival per tipe:
    // saat basis check_in_only, tidak boleh memicu Melebihi Batas palsu terhadap 0 check-in!
    const rf24OnlyDay = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: null,
      roomTypeByRoomNo: ROOM_MAP,
    });
    expect(rf24OnlyDay.hasRf25Arrivals).toBe(false);

    const checkInMissingRf25 = compareHkOutAgainstVhpRooms({
      days: [rf24OnlyDay],
      items: [makeHkItem("3304051", "Dental Kit", "pcs", 100)],
      movements: [
        { id: "m1", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 4, location: "SRD", movement_kind: "out_usage" },
      ],
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "check_in_only",
    });
    expect(checkInMissingRf25.verdict).toBe("belum_ada_data");
    expect(checkInMissingRf25.overLimitCount).toBe(0);
    expect(checkInMissingRf25.rows[0].status).toBe("belum_ada_vhp");
  });

  it("menggabungkan hari arsip rf=24/25 dengan snapshot live real-time VHP untuk basis include_house_use tanpa mengecualikan OUT hari live", () => {
    const archiveDay = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: SAMPLE_RF25,
      roomTypeByRoomNo: ROOM_MAP,
    });
    const liveDay = buildHkVhpRoomDayFromLiveOccupancy(
      {
        date: "2026-12-18",
        hotel_ci_date: "2026-12-18",
        paid_by_type: { krakatau: 2, krakatau_suite: 0, sanghyang_deluxe: 4, sanghyang_suite: 0, baduy_condo: 1, baduy_suite: 2 },
        arrivals_by_type: { krakatau: 2, krakatau_suite: 0, sanghyang_deluxe: 4, sanghyang_suite: 0, baduy_condo: 1, baduy_suite: 2 },
        comp_by_type: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
        house_use_by_type: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 1, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
        saleable_by_type: { krakatau: 17, krakatau_suite: 3, sanghyang_deluxe: 22, sanghyang_suite: 2, baduy_condo: 12, baduy_suite: 5 },
        ooo_by_type: { krakatau: 1, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 2, baduy_suite: 0 },
        available_by_type: { krakatau: 16, krakatau_suite: 2, sanghyang_deluxe: 22, sanghyang_suite: 2, baduy_condo: 10, baduy_suite: 5 },
        saleable_total: 61,
        ooo_total: 4,
        available_total: 57,
        unmapped_paid_rooms: 0,
        unmapped_house_use_rooms: 4,
        paid_total: 9,
        day_use_total: 0,
        arrivals_total: 9,
        stay_over_total: 0,
        comp_total: 0,
        house_use_total: 5,
        paid_pax: 24,
        total_pax: 34,
        room_revenue_local: 9_500_000,
      },
      "2026-12-18T18:30:00Z",
    );

    expect(archiveDay.source).toBe("archive");
    expect(liveDay.source).toBe("live");
    expect(liveDay.hasRf24Capacity).toBe(true);
    expect(liveDay.availableTotal).toBe(57);
    expect(liveDay.liveSyncedAt).toBe("2026-12-18T18:30:00Z");

    const combined = compareHkOutAgainstVhpRooms({
      days: [archiveDay, liveDay],
      items: [makeHkItem("3304051", "Dental Kit", "Pcs", 100)],
      movements: [
        // Mutasi pada hari live 18/12 wajib ikut dibandingkan (bukan excludedUncoveredOutMovements!)
        { id: "live-out", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-18", day: 18, qty_in: 0, qty_out: 18, location: "SRD", movement_kind: "out_usage" },
      ],
      dateFrom: "2026-12-17",
      dateTo: "2026-12-19",
      basis: "include_house_use",
      roomType: "sanghyang_deluxe",
    });

    expect(combined.archiveDaysCount).toBe(2);
    expect(combined.liveDaysCount).toBe(1);
    expect(combined.latestLiveDate).toBe("2026-12-18");
    expect(combined.latestLiveSyncedAt).toBe("2026-12-18T18:30:00Z");
    expect(combined.coveredDateMax).toBe("2026-12-18");
    expect(combined.excludedUncoveredOutMovements).toBe(0);
    // SRD include_house_use: tgl 17 (3 paid + 1 HU = 4) + tgl 18 live (4 paid + 1 HU = 5) = 9 kamar -> maks Dental Kit 9*2 = 18 -> Wajar!
    expect(combined.selectedBasisRooms).toBe(9);
    expect(combined.rows[0].maxAllowedQty).toBe(18);
    expect(combined.rows[0].actualComparableQty).toBe(18);
    expect(combined.verdict).toBe("wajar");
  });
});
