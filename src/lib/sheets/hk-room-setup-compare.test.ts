import { describe, expect, it } from "vitest";
import type { RoomTypeCode } from "@/lib/dashboard/room-types";
import type { HkItemRow, HkMovementRow } from "./queries";
import {
  buildHkVhpRoomDayFromArchive,
  compareHkOutAgainstVhpRooms,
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

const SAMPLE_RF24 = [
  "83,59",
  "##header",
  "ROOM RECAPITULATION - 17/12/26",
  "##end-header",
  "R O O M           SALEABLE  OCCUPIED   DAYUSE    COMPL     C.B    VACANT  O-O-0",
  "BADUY CONDO             12         1                                   9      2",
  "SANGHYANG DELUXE        22         2        1        1                18       ",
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

describe("hk-room-setup-compare (HK vs VHP Room Revenue Breakdown sesuai Standard Room Set Up 2021)", () => {
  it("mengurai arsip rf=25 & rf=24 menjadi hitungan harian per tipe kamar tanpa membocorkan nama tamu", () => {
    const day = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: SAMPLE_RF25,
      roomTypeByRoomNo: ROOM_MAP,
    });

    // 105 (SRD arrival), 117 (SRD stayover), 210 (SRD dayuse arrival), 132 (SS arrival), 529 (BC arrival) = 5 paid; 103 = 1 house use; rf=24 SRD comp = 1
    expect(day.paidTotal).toBe(5);
    expect(day.dayUseTotal).toBe(1);
    expect(day.arrivalsTotal).toBe(4);
    expect(day.stayOverTotal).toBe(1);
    expect(day.houseUseTotal).toBe(1);
    expect(day.compTotal).toBe(1);
    expect(day.paidByType.sanghyang_deluxe).toBe(3);
    expect(day.paidByType.sanghyang_suite).toBe(1);
    expect(day.paidByType.baduy_condo).toBe(1);
    expect(day.compByType.sanghyang_deluxe).toBe(1);
    expect(day.houseUseByType.sanghyang_deluxe).toBe(1);
    expect(day.paidPax).toBe(12);
    expect(day.totalPax).toBe(13);
    // Pastikan tidak ada nama tamu di struktur output
    expect(JSON.stringify(day)).not.toContain("BAGJA");
    expect(JSON.stringify(day)).not.toContain("PURNOMO");
  });

  it("menghitung standar 23 Guest Amenities (21 lembar 2021 + Air Mineral & Gula Sachet 2026), konversi pack Nescafe x60 & Gula x250, dispenser 20L, barang luar standar, dan 2 Par Linen", () => {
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
      makeHkItem("1107005", "Gula Sachet @250sac /pack", "Pack", 2.5),
      makeHkItem("3304138", "Bath Gel 20 Liter", "Jrg", 1),
      makeHkItem("2200003", "Air Mineral 600 Ml", "Btl", 86),
      makeHkItem("3302011", "Bayfresh Can 600Ml", "Can", 10),
      makeHkItem("3316001", "Bath Towel", "Pcs", 324),
      makeHkItem("3316012", "Bath Mat", "Pcs", 210),
    ];

    // Pada basis paid_nights (+ comp):
    // SRD = 3 + 1 = 4 kamar, SS = 1 kamar, BC = 1 kamar
    // Dental Kit standar = 4*2 + 1*2 + 1*4 = 14 pcs
    // Air Mineral 600 Ml standar = 4*2 + 1*2 + 1*4 = 14 btl
    // Gula Sachet standar = 4*2 + 1*2 + 1*4 = 14 sachet
    // Slippers standar = 14 pair
    // Coffee instant standar = 4*1 + 1*1 + 1*2 = 7 sachet
    const movements: HkMovementRow[] = [
      { id: "1", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 14, location: "SRD", movement_kind: "out_usage" },
      { id: "2", period_month: "2026-12-01", item_code: "3304007", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 20, location: "SRD", movement_kind: "out_usage" },
      { id: "3", period_month: "2026-12-01", item_code: "1107724", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 1, location: "Room", movement_kind: "out_usage" },
      { id: "4", period_month: "2026-12-01", item_code: "2200003", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 14, location: "SRD", movement_kind: "out_usage" },
      { id: "6", period_month: "2026-12-01", item_code: "1107005", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 0.06, location: "Room", movement_kind: "out_usage" },
      { id: "7", period_month: "2026-12-01", item_code: "3302011", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 2, location: "SRD", movement_kind: "out_usage" },
      // Transfer out tidak boleh dihitung sebagai pemakaian kamar
      { id: "5", period_month: "2026-12-01", item_code: "3304051", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 50, location: null, movement_kind: "transfer_out" },
    ];

    const res = compareHkOutAgainstVhpRooms({
      days: [day],
      items,
      movements,
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "paid_nights",
    });

    const byId = new Map(res.amenities.map((a) => [a.rule.id, a]));
    expect(byId.get("dental_kit")?.expectedQty).toBe(14);
    expect(byId.get("dental_kit")?.actualComparableQty).toBe(14);
    expect(byId.get("dental_kit")?.status).toBe("sesuai");

    // Air Mineral 600 Ml masuk tabel utama Guest Amenities dengan patokan empiris 2026 (4/4/2/2/4/4) & tanpa Min-Max 2021 buatan
    expect(byId.get("air_mineral_600ml")?.expectedQty).toBe(14);
    expect(byId.get("air_mineral_600ml")?.actualComparableQty).toBe(14);
    expect(byId.get("air_mineral_600ml")?.status).toBe("sesuai");
    expect(byId.get("air_mineral_600ml")?.stockParStatus).toBe("tanpa_patokan");

    // Gula Sachet 0,06 Pack x 250 = 15 sachet vs standar 14 sachet (107,14% -> sesuai)
    expect(byId.get("gula_sachet")?.expectedQty).toBe(14);
    expect(byId.get("gula_sachet")?.actualComparableQty).toBe(15);
    expect(byId.get("gula_sachet")?.status).toBe("sesuai");
    expect(byId.get("gula_sachet")?.stockAkhirComparable).toBe(625);
    expect(byId.get("gula_sachet")?.stockParStatus).toBe("tanpa_patokan");

    expect(byId.get("slippers")?.expectedQty).toBe(14);
    expect(byId.get("slippers")?.actualComparableQty).toBe(20);
    expect(byId.get("slippers")?.status).toBe("di_atas_standar");

    // Nescafe 1 Pack x 60 = 60 sachet vs standar 7 sachet
    expect(byId.get("coffee_instant")?.expectedQty).toBe(7);
    expect(byId.get("coffee_instant")?.actualRawQty).toBe(1);
    expect(byId.get("coffee_instant")?.actualComparableQty).toBe(60);
    expect(byId.get("coffee_instant")?.status).toBe("di_atas_standar");

    // Bath Gel dispenser 20L -> beda_satuan (bukan angka konversi karangan)
    expect(byId.get("bath_gel")?.status).toBe("beda_satuan");
    expect(byId.get("bath_gel")?.actualComparableQty).toBeNull();

    // Bar Soap tidak ada di stok HK -> belum_di_stok_hk
    expect(byId.get("bar_soap")?.status).toBe("belum_di_stok_hk");

    // Bayfresh (di luar 23 Guest Amenities) muncul di extraRoomItems, sedangkan Air Mineral & Gula tidak dobel di sini
    expect(res.extraRoomItems).toEqual([
      { itemCode: "3302011", itemName: "Bayfresh Can 600Ml", unit: "Can", qtyOut: 2, locations: ["SRD"] },
    ]);

    // 2 Par Stock Linen: Bath Towel 324 vs 400 (kurang -76), Bath Mat 210 vs 200 (ok)
    const towel = res.linenParChecks.find((l) => l.rule.id === "bath_towel");
    const mat = res.linenParChecks.find((l) => l.rule.id === "bath_mat");
    expect(towel?.actualStockAkhir).toBe(324);
    expect(towel?.deltaFrom2Par).toBe(-76);
    expect(towel?.ok).toBe(false);
    expect(mat?.actualStockAkhir).toBe(210);
    expect(mat?.ok).toBe(true);

    // Basis check_in_only mengecualikan stay-over (117 SRD) dan comp -> SRD=2, SS=1, BC=1 -> Dental Kit standar = 2*2 + 1*2 + 1*4 = 10
    const checkInOnly = compareHkOutAgainstVhpRooms({
      days: [day],
      items,
      movements,
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "check_in_only",
    });
    expect(checkInOnly.amenities.find((a) => a.rule.id === "dental_kit")?.expectedQty).toBe(10);
  });

  it("menangani periode tanpa arsip VHP tanpa angka 0 palsu atau false positive Di Atas Standar (Zero Mock Data)", () => {
    const res = compareHkOutAgainstVhpRooms({
      days: [],
      items: [makeHkItem("3304051", "Dental Kit", "pcs", 100)],
      movements: [
        { id: "1", period_month: "2026-10-01", item_code: "3304051", movement_date: "2026-10-05", day: 5, qty_in: 0, qty_out: 20, location: "SRD", movement_kind: "out_usage" },
      ],
      dateFrom: "2026-10-01",
      dateTo: "2026-10-15",
      basis: "paid_nights",
    });
    expect(res.archiveDaysCount).toBe(0);
    expect(res.summary.paidRooms).toBe(0);
    const dental = res.amenities.find((a) => a.rule.id === "dental_kit");
    expect(dental?.expectedQty).toBeNull();
    expect(dental?.actualComparableQty).toBe(20);
    expect(dental?.deltaQty).toBeNull();
    expect(dental?.status).toBe("belum_ada_vhp");
    expect(res.counts.diAtasStandar).toBe(0);
    expect(res.counts.belumAdaVhp).toBe(1);
  });

  it("memisahkan OUT non-kamar (PA/Spa) dari extraRoomItems, menjaga satuan campuran Bath Gel, melaporkan unmappedHouseUseRooms, dan memeriksa Min-Max stok", () => {
    const dayWithUnmappedHu = buildHkVhpRoomDayFromArchive({
      date: "2026-12-17",
      rf24Lines: SAMPLE_RF24,
      rf25Lines: [
        ...SAMPLE_RF25.slice(0, -1),
        "ARY GUNA,  MR.           SANGHYANG INDAH SPA RESO 520   2 30/11/26 31/12/26 INA HOUSE USE           0.00          0 Rp          0        0",
        "##end-of-file",
      ],
      roomTypeByRoomNo: ROOM_MAP,
    });
    const items: HkItemRow[] = [
      makeHkItem("3304051", "Dental Kit", "pcs", 446), // < min 1000
      makeHkItem("3304004", "Shower Cap", "Pcs", 600), // 500..1500 -> cukup
      makeHkItem("3304138", "Bath Gel 20 Liter", "Jrg", 2),
      makeHkItem("3302092", "Body Wash (Bath Gel)", "Gln", 3),
      makeHkItem("3302011", "Bayfresh Can 600Ml", "Can", 10),
    ];
    const movements: HkMovementRow[] = [
      { id: "bg1", period_month: "2026-12-01", item_code: "3304138", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 1, location: "Room", movement_kind: "out_usage" },
      { id: "bg2", period_month: "2026-12-01", item_code: "3302092", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 2, location: "Room", movement_kind: "out_usage" },
      { id: "bf1", period_month: "2026-12-01", item_code: "3302011", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 3, location: "SRD", movement_kind: "out_usage" },
      { id: "bf2", period_month: "2026-12-01", item_code: "3302011", movement_date: "2026-12-17", day: 17, qty_in: 0, qty_out: 2, location: "PA", movement_kind: "out_usage" },
    ];
    const res = compareHkOutAgainstVhpRooms({
      days: [dayWithUnmappedHu],
      items,
      movements,
      dateFrom: "2026-12-17",
      dateTo: "2026-12-17",
      basis: "include_house_use",
    });

    // PA tidak boleh masuk qtyOut maupun locations di extraRoomItems
    expect(res.extraRoomItems).toEqual([
      { itemCode: "3302011", itemName: "Bayfresh Can 600Ml", unit: "Can", qtyOut: 3, locations: ["SRD"] },
    ]);
    // Kamar mess House Use 520 tercatat jelas di summary.unmappedHouseUseRooms
    expect(res.summary.houseUseRooms).toBe(2);
    expect(res.summary.unmappedHouseUseRooms).toBe(1);
    // Multi-satuan Bath Gel mempertahankan rincian Jrg & Gln secara terpisah
    const bathGel = res.amenities.find((a) => a.rule.id === "bath_gel");
    expect(bathGel?.actualRawParts).toEqual([
      { itemCode: "3304138", unit: "Jrg", qty: 1 },
      { itemCode: "3302092", unit: "Gln", qty: 2 },
    ]);
    // Patokan Min-Max stok dari kolom hijau Gambar 4
    expect(res.amenities.find((a) => a.rule.id === "dental_kit")?.stockParStatus).toBe("di_bawah_min");
    expect(res.amenities.find((a) => a.rule.id === "shower_cap")?.stockParStatus).toBe("cukup");
  });
});
