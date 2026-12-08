import { describe, expect, it } from "vitest";
import { parseFoTurnoverReport } from "@/lib/parsers/fo-turnover-parser";
import { parseJournalByArticle } from "@/lib/sales/journal-by-article";
import { parseFoJournal } from "@/lib/sales/fo-journal-parser";
import { parseClosedReceiving } from "@/lib/parsers/closed-receiving";
import { articleGroup } from "@/lib/dashboard/purchase-groups";
import {
  computeFoTurnoverFingerprint,
  computePayloadContentHash,
  computeReceivingContentHash,
  posJournalStreamSchema,
  vhpCloudIngestPayloadSchema,
  type VhpCloudIngestPayloadInput,
} from "./schema";
import {
  computeVhpReceivingMovementHash,
  extractPhysicalVhpInventoryInputs,
  isDocCountOnlyVhpPurchase,
  mapVhpStoreToDailyInventoryStore,
  normalizeVhpArticleCode,
  parseVhpStoreMapping,
  resolveReceivingDateTo,
  resolveVhpPurchaseFilename,
  transformFoJournalStream,
  transformFoTurnoverStream,
  transformPosJournalStream,
  transformReceivingStream,
} from "./transform";

describe("vhpCloudIngestPayloadSchema (validasi ketat + guard UU PDP)", () => {
  const basePayload: VhpCloudIngestPayloadInput = {
    source: "vhp_cloud_readonly",
    readonly_enforced: true,
    period_start: "2026-11-01",
    period_end: "2026-11-30",
    business_date: "2026-12-06",
    fetched_at: "2026-12-06T02:00:00Z",
    streams: {
      fo_turnover: {
        report_date: "2026-11-30",
        grand_total_turnover: {
          day_net: 7_682_102,
          day_gross: 9_295_343,
          mtd_net: 835_418_895,
          mtd_gross: 1_010_856_863,
        },
        departments_turnover: [
          {
            dept_no: 0,
            name: "Front Office",
            day_net: 2_828_961,
            day_gross: 3_423_043,
            mtd_net: 274_356_204,
            mtd_gross: 331_971_003,
            articles: [
              { art_no: 100, description: "Lodging (Room Revenue)", day_net: 2_746_316, day_gross: 3_323_043, mtd_net: 259_875_672, mtd_gross: 314_449_563 },
            ],
          },
        ],
      },
    },
  };

  it("menerima payload valid baca-saja dan menghasilkan hash konten deterministik", () => {
    const parsed = vhpCloudIngestPayloadSchema.safeParse(basePayload);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const h1 = computePayloadContentHash(parsed.data);
    const h2 = computePayloadContentHash({ ...parsed.data, fetched_at: "2026-12-06T03:00:00Z" });
    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
  });

  it("menolak payload tanpa stream, periode terbalik, atau readonly_enforced=false", () => {
    expect(
      vhpCloudIngestPayloadSchema.safeParse({ ...basePayload, streams: {} }).success,
    ).toBe(false);
    expect(
      vhpCloudIngestPayloadSchema.safeParse({ ...basePayload, period_start: "2026-12-10", period_end: "2026-12-01" }).success,
    ).toBe(false);
    expect(
      vhpCloudIngestPayloadSchema.safeParse({ ...basePayload, readonly_enforced: false }).success,
    ).toBe(false);
  });

  it("menolak stream occupancy/finance bila pii_masked bukan true (UU PDP)", () => {
    const badOcc = vhpCloudIngestPayloadSchema.safeParse({
      ...basePayload,
      streams: {
        occupancy: {
          pii_masked: false,
          business_date: "2026-12-06",
          summary: { total_rooms_registered: 80, sleeping_rooms: 61, room_categories: 7, active_reservations: 10, in_house: 5, reserved_future: 5 },
        },
      },
    });
    expect(badOcc.success).toBe(false);

    const badFin = vhpCloudIngestPayloadSchema.safeParse({
      ...basePayload,
      streams: {
        finance: {
          pii_masked: false,
          business_date: "2026-12-06",
          summary: { gl_main_groups_count: 90, gl_fstype_count: 11, gl_journal_headers_total: 100 },
        },
      },
    });
    expect(badFin.success).toBe(false);
  });
});

describe("rekonsiliasi 1:1 transformasi VHP Cloud terhadap parser ekspor eksisting", () => {
  it("fo-turnover: menyamakan MTD Gross, MTD Nett, artikel, dan lastDayLodging 1:1 dengan parseFoTurnoverReport", () => {
    const legacyText = [
      "F/O Turnover Report by Department",
      "Period : 01/11/26 - 30/11/26",
      "0 - Front Office",
      "100 Lodging (Room Revenue) 2,746,316 274,632 302,095 3,323,043 100.00 259,875,672 25,987,567 28,586,324 314,449,563 100.00",
      "T O T A L 2,828,961 282,896 311,186 3,423,043 100.00 274,356,204 27,435,620 30,179,179 331,971,003 100.00",
      "3 - d'Bar Karaoke & DBC",
      "11 Beverage 1,462,810 146,281 160,909 1,770,000 100.00 288,766,109 28,876,611 31,764,280 349,407,000 100.00",
      "T O T A L 1,462,810 146,281 160,909 1,770,000 100.00 288,766,109 28,876,611 31,764,280 349,407,000 100.00",
      "GRAND TOTAL 4,291,771 429,177 472,095 5,193,043 100.00 563,122,313 56,312,231 61,943,459 681,378,003 100.00",
    ].join("\n");
    const legacy = parseFoTurnoverReport(legacyText);
    expect(legacy.fatal).toBe(false);

    const cloud = transformFoTurnoverStream(
      {
        report_date: "2026-11-30",
        grand_total_turnover: { day_net: 4_291_771, day_gross: 5_193_043, mtd_net: 563_122_313, mtd_gross: 681_378_003 },
        departments_turnover: [
          {
            dept_no: 0,
            name: "Front Office",
            day_net: 2_828_961,
            day_gross: 3_423_043,
            mtd_net: 274_356_204,
            mtd_gross: 331_971_003,
            articles: [
              { art_no: 100, description: "Lodging (Room Revenue)", day_net: 2_746_316, day_gross: 3_323_043, mtd_net: 259_875_672, mtd_gross: 314_449_563 },
            ],
          },
          {
            dept_no: 3,
            name: "d'Bar Karaoke & DBC",
            day_net: 1_462_810,
            day_gross: 1_770_000,
            mtd_net: 288_766_109,
            mtd_gross: 349_407_000,
            articles: [
              { art_no: 11, description: "Beverage", day_net: 1_462_810, day_gross: 1_770_000, mtd_net: 288_766_109, mtd_gross: 349_407_000 },
            ],
          },
        ],
      },
      "2026-11-01",
      "2026-11-30",
    );

    expect(cloud.fatal).toBe(false);
    expect(cloud.grandTotalMtdGros).toBe(legacy.grandTotalMtdGros);
    expect(cloud.grandTotalMtdNett).toBe(legacy.grandTotalMtdNett);
    expect(cloud.lastDayLodging).toBe(legacy.lastDayLodging);
    expect(cloud.departments.map((d) => [d.departmentName, d.mtdGros, d.mtdNett])).toEqual(
      legacy.departments.map((d) => [d.departmentName, d.mtdGros, d.mtdNett]),
    );
    expect(cloud.warnings).toEqual([]);
  });

  it("pos-journal: menggabungkan rf=10 + rf=11 pembatalan, membuang transfer art_no=0, dan menyamakan angka bersih terhadap parseJournalByArticle", () => {
    const posLine = (
      date: string,
      tb: string,
      bill: string,
      art: string,
      desc: string,
      dept: string,
      qty: string,
      amount: string,
      time: string,
      foArtikel: string,
    ) =>
      date.padEnd(11) +
      tb.padEnd(10) +
      bill.padEnd(13) +
      art.padEnd(6) +
      desc.padEnd(29) +
      dept.padEnd(23) +
      `${qty.padStart(5)} ${amount.padStart(18)}`.padEnd(24) +
      time.padEnd(64) +
      foArtikel;

    const legacyText = [
      "Restaurant Transaction Journal",
      "Period : 05/11/26 - 05/11/26",
      posLine("05/11/26", "10", "66032", "6805", "CR 12 PACKAGE", "d'Bar Karaoke & DBC", "1", "4,392,000.00", "21:15:00", "Beverage"),
      posLine("05/11/26", "10", "66032", "8912", "Disc Beverage 10%", "d'Bar Karaoke & DBC", "1", "-439,200.00", "21:15:00", "Disc Beverage"),
      posLine("05/11/26", "10", "66032", "9871", "Entertaint - DBC", "d'Bar Karaoke & DBC", "1", "-200,000.00", "21:15:00", "Entertaint"),
      posLine("05/11/26", "10", "66032", "9936", "Debit BCA", "d'Bar Karaoke & DBC", "1", "-3,752,800.00", "21:15:00", "Debit"),
    ].join("\n");
    const legacy = parseJournalByArticle(legacyText);
    expect(legacy.fatal).toBe(false);
    const legacyNet = legacy.rows.reduce((s, r) => s + r.sales - (r.isComplimentary ? -r.payment : 0), 0);

    const cloud = transformPosJournalStream(
      posJournalStreamSchema.parse({
        date_from: "2026-11-05",
        date_to: "2026-11-05",
        items: [
          { tx_date: "2026-11-05", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66032", art_no: "6805", qty: 1, description: "CR 12 PACKAGE", amount: 4_392_000, category: "Beverage" },
          { tx_date: "2026-11-05", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66032", art_no: "6852", qty: 1, description: "TP CHIVAS REGAL 12 YO", amount: 3_520_000, category: "Beverage" },
          { tx_date: "2026-11-05", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66032", art_no: "8912", qty: 1, description: "Disc Beverage 10%", amount: -439_200, category: "Disc Beverage" },
          { tx_date: "2026-11-05", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66032", art_no: "0", qty: 1, description: "To Table 11 *66217", amount: -1_000_000 },
          { tx_date: "2026-11-05", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66032", art_no: "9871", qty: 1, description: "Entertaint - DBC", amount: -200_000, category: "Entertaint" },
          { tx_date: "2026-11-05", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66032", art_no: "9936", qty: 1, description: "Debit BCA", amount: -3_752_800, category: "Debit" },
        ],
        cancellations: [
          { tx_date: "2026-11-05", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66032", art_no: "6852", qty: -1, description: "TP CHIVAS REGAL 12 YO", amount: -3_520_000, category: "Beverage" },
        ],
      }),
      "2026-11-01",
      "2026-11-30",
      ["d'Bar Karaoke & DBC"],
    );

    const cloudNet = cloud.salesLines.reduce((s, r) => s + r.sales_amount - r.coupon_amount, 0);
    expect(cloudNet).toBe(legacyNet);
    expect(cloudNet).toBe(3_752_800);
    expect(cloud.salesLines.some((r) => r.art_no === "0")).toBe(false);
    expect(cloud.salesLines.find((r) => r.art_no === "8912")?.category).toBe("Disc Beverage");
  });

  it("fo-journal: menggabungkan rf=50 + rf=52 pembatalan, membuang transfer *bill;dd/mm/yy, dan menyamakan hasil dengan parseFoJournal", () => {
    const header =
      "Date     RmNo      Bill-No ArtNo Description              Voucher  Department   Outlet  Qty      Amount Guest Name         Bill Receiver SegmentCode Check In Date";
    const foLine = (
      date: string,
      rm: string,
      bill: string,
      art: string,
      desc: string,
      dept: string,
      qty: string,
      amount: string,
      guest: string,
      segment: string,
    ) => {
      const at = (label: string) => header.indexOf(label);
      const buf = Array(header.length + 10).fill(" ");
      const put = (pos: number, s: string) => {
        for (let i = 0; i < s.length; i++) buf[pos + i] = s[i];
      };
      put(0, date);
      put(at("RmNo"), rm);
      put(at("Bill-No"), bill);
      put(at("ArtNo"), art);
      put(at("Description"), desc);
      put(at("Department"), dept);
      put(at("Outlet") + 1, qty);
      put(at("Guest Name") - amount.length - 1, amount);
      put(at("Guest Name"), guest);
      put(at("SegmentCode"), segment);
      put(at("Check In Date"), date);
      return buf.join("").trimEnd();
    };
    const legacyText = [
      "F/O Journal Transaction",
      "Period : 13/11/26 - 13/11/26",
      header,
      foLine("13/11/26", "101", "79172", "0100", "Lodging (Room Revenue)", "Front Office", "1", "344,831.00", "GUEST A", "FIT-TA"),
      foLine("13/11/26", "101", "79172", "0012", "B'fast d'Bistro (FIT)", "d'Bistro", "2", "400,000.00", "GUEST A", "FIT-TA"),
      foLine("13/11/26", "101", "79172", "0002", "Master/6956", "Front Office", "1", "-744,831.00", "GUEST A", "FIT-TA"),
    ].join("\n");
    const legacy = parseFoJournal(legacyText);
    expect(legacy.fatal).toBe(false);
    const legacyTotal = legacy.revenue.reduce((s, r) => s + r.amount, 0);

    const cloud = transformFoJournalStream(
      {
        date_from: "2026-11-13",
        date_to: "2026-11-13",
        items: [
          { tx_date: "2026-11-13", dept_no: 0, department: "Front Office", room_no: "101", bill_no: "79172", art_no: "100", qty: 1, description: "Lodging (Room Revenue)", amount: 344_831, segment: "FIT-TA" },
          { tx_date: "2026-11-13", dept_no: 0, department: "Front Office", room_no: "", bill_no: "79170", art_no: "116", qty: 1, description: "No Show Fee/2067263112", amount: 346_831, segment: "" },
          { tx_date: "2026-11-13", dept_no: 0, department: "Front Office", room_no: "101", bill_no: "79172", art_no: "110", qty: 0, description: "*79171; 13/11/26 RmNo 1", amount: 500_000, segment: "FIT-TA" },
          { tx_date: "2026-11-13", dept_no: 1, department: "d'Bistro", room_no: "101", bill_no: "79172", art_no: "12", qty: 2, description: "B'fast d'Bistro (FIT)", amount: 400_000, segment: "FIT-TA" },
          { tx_date: "2026-11-13", dept_no: 0, department: "Front Office", room_no: "101", bill_no: "79172", art_no: "2", qty: 1, description: "Master/6956", amount: -744_831, segment: "FIT-TA" },
        ],
        cancellations: [
          { tx_date: "2026-11-13", dept_no: 0, department: "Front Office", room_no: "", bill_no: "79170", art_no: "116", qty: -1, description: "No Show Fee/CORRECTION", amount: -346_831, segment: "" },
        ],
      },
      "2026-11-01",
      "2026-11-30",
      ["Front Office", "d'Bistro"],
    );

    const cloudTotal = cloud.salesLines.reduce((s, r) => s + r.sales_amount, 0);
    expect(cloudTotal).toBe(legacyTotal);
    expect(cloudTotal).toBe(744_831);
    expect(cloud.salesLines.every((r) => r.source === "fo")).toBe(true);
    expect(cloud.salesLines.find((r) => r.art_no === "100")?.segment).toBe("FIT-TA");
  });

  it("receiving: menyaring INVENTORY saja (membuang FIXED_ASSET) dan mem-pad art_no 9 digit agar pengelompokan divisi 1:1 dengan parseClosedReceiving", () => {
    const legacyText = [
      "Receiving List - Closed",
      "Date     Supplier     St ArtNo   Description         D-Unit   Price   Quantity      Value Document-No  DeliverNote",
      "04/11/26 CASH ANYER   01 1100005 Ayam Fillet         Kg      48,500      4.00  194,000.00 I261104001   I261104001",
      "04/11/26 KENARI MAKMR 01 4453001 Lampu LED           Pcs     50,000      2.00  100,000.00 I261104002   I261104002",
    ].join("\n");
    const legacy = parseClosedReceiving(legacyText, ["CASH ANYER", "KENARI MAKMUR"]);
    const legacyTotal = legacy.rows.reduce((s, r) => s + (r.value ?? r.price * r.qty), 0);

    const cloud = transformReceivingStream(
      {
        date_from: "2026-11-01",
        date_to: "2026-11-30",
        summary: { reconciled: true, total_debit: 1_144_000, total_credit: 1_144_000, line_count: 3, journal_count: 1 },
        items: [
          { receive_date: "2026-11-04", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", unit_price: 194_000, qty: 1, value: 194_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          { receive_date: "2026-11-04", art_no: "4453001", description: "Lampu LED", unit: "Pcs", unit_price: 100_000, qty: 1, value: 100_000, supplier_name: "KENARI MAKMUR", rcv_kind: "INVENTORY" },
          { receive_date: "2026-11-04", art_no: "FA-15200001", description: "Electrical Equipment (Asset #2745)", unit: "UNIT", unit_price: 850_000, qty: 1, value: 850_000, supplier_name: "CASH ANYER", rcv_kind: "FIXED_ASSET" },
        ],
      },
      "2026-11-01",
      "2026-11-30",
    );

    expect(cloud.excludedFixedAssets).toBe(1);
    expect(cloud.purchaseRows.reduce((s, r) => s + (r.value ?? 0), 0)).toBe(legacyTotal);
    expect(cloud.purchaseRows[0].ingredientCode).toBe("001100005");
    expect(articleGroup(cloud.purchaseRows[0].ingredientCode).main).toBe("Food");
    expect(articleGroup(cloud.purchaseRows[1].ingredientCode).main).toBe("Engineering");
  });

  it("resolveReceivingDateTo memprioritaskan max_receive_date aktual di atas date_to jendela kueri dan null saat 0 baris", () => {
    expect(
      resolveReceivingDateTo({ date_to: "2026-12-05", max_receive_date: "2026-12-03" }, 42),
    ).toBe("2026-12-03");
    expect(
      resolveReceivingDateTo({ date_to: "2026-12-05", max_receive_date: null }, 12),
    ).toBe("2026-12-05");
    expect(
      resolveReceivingDateTo({ date_to: "2026-12-05", max_receive_date: "2026-12-03" }, 0),
    ).toBeNull();
    expect(resolveReceivingDateTo(null, 10)).toBeNull();
    // full_period_covered=true (live stock-in + cek GL): tetap mencakup hingga date_to walau 0 baris pada rentang tersebut.
    expect(
      resolveReceivingDateTo({ date_to: "2026-12-07", max_receive_date: "2026-12-05", full_period_covered: true }, 10),
    ).toBe("2026-12-07");
    expect(
      resolveReceivingDateTo({ date_to: "2026-12-01", max_receive_date: null, full_period_covered: true }, 0),
    ).toBe("2026-12-01");
  });

  it("resolveVhpPurchaseFilename & isDocCountOnlyVhpPurchase membedakan live, hybrid, RCV To GL terperkaya, dan arsip lama", () => {
    const live = transformReceivingStream(
      {
        date_from: "2026-12-01",
        date_to: "2026-12-07",
        summary: {
          receiving_source: "live_stock_in",
          gl_posted: false,
          full_period_covered: true,
          qty_is_physical: true,
          reconciled: true,
        },
        items: [
          {
            receive_date: "2026-12-05",
            art_no: "1100005",
            description: "Ayam Fillet",
            unit: "Kg",
            unit_price: 48_500,
            qty: 12.5,
            value: 606_250,
            supplier_name: "CASH ANYER",
            rcv_kind: "INVENTORY",
            qty_is_physical: true,
          },
        ],
      },
      "2026-12-01",
      "2026-12-07",
    );
    expect(live.receivingSource).toBe("live_stock_in");
    expect(live.glPosted).toBe(false);
    expect(live.fullPeriodCovered).toBe(true);
    expect(live.qtyIsPhysical).toBe(true);
    expect(live.purchaseRows[0].qty).toBe(12.5);
    const liveFn = resolveVhpPurchaseFilename("2026-12-01", "2026-12-07", live);
    expect(liveFn).toBe("vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-07");
    expect(isDocCountOnlyVhpPurchase(liveFn)).toBe(false);

    const glEnriched = transformReceivingStream(
      {
        date_from: "2026-11-01",
        date_to: "2026-11-30",
        summary: {
          receiving_source: "rcv_to_gl",
          gl_posted: true,
          gl_max_date: "2026-11-30",
          full_period_covered: true,
          qty_is_physical: true,
          reconciled: true,
        },
        items: [
          {
            receive_date: "2026-11-30",
            art_no: "1100005",
            description: "Ayam Fillet",
            unit: "Kg",
            unit_price: 48_500,
            qty: 4,
            value: 194_000,
            supplier_name: "CASH ANYER",
            rcv_kind: "INVENTORY",
            qty_is_physical: true,
          },
        ],
      },
      "2026-11-01",
      "2026-11-30",
    );
    const glEnrichedFn = resolveVhpPurchaseFilename("2026-11-01", "2026-11-30", glEnriched);
    expect(glEnrichedFn).toBe("vhp_cloud_readonly:receiving-gl-qty:2026-11-01_2026-11-30");
    expect(isDocCountOnlyVhpPurchase(glEnrichedFn)).toBe(false);

    expect(isDocCountOnlyVhpPurchase("vhp_cloud_readonly:receiving:2026-10-01_2026-10-31")).toBe(true);
    expect(isDocCountOnlyVhpPurchase("vhp_cloud_readonly:receiving-gl:2026-10-01_2026-10-31")).toBe(true);
    expect(isDocCountOnlyVhpPurchase("vhp_cloud_readonly:receiving-hybrid:2026-12-01_2026-12-07")).toBe(true);
    expect(isDocCountOnlyVhpPurchase("vhp_cloud_readonly:receiving-hybrid-qty:2026-12-01_2026-12-07")).toBe(false);
    expect(isDocCountOnlyVhpPurchase("Receiving_Manual.xlsx")).toBe(false);
    expect(isDocCountOnlyVhpPurchase(null)).toBe(false);

    // 0 baris namun fullPeriodCovered=true tetap menghasilkan nama cakupan live penuh.
    const emptyLive = transformReceivingStream(
      {
        date_from: "2026-12-01",
        date_to: "2026-12-01",
        summary: { receiving_source: "live_stock_in", gl_posted: false, full_period_covered: true, qty_is_physical: true },
        items: [],
      },
      "2026-12-01",
      "2026-12-01",
    );
    expect(resolveVhpPurchaseFilename("2026-12-01", "2026-12-01", emptyLive)).toBe(
      "vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-01",
    );
  });

  it("computeReceivingContentHash membedakan mode live_stock_in vs rcv_to_gl meski nilai identik dan mendukung periode kosong full_period_covered", () => {
    const baseItem = {
      receive_date: "2026-12-05",
      art_no: "1100005",
      description: "Ayam Fillet",
      unit: "Kg",
      unit_price: 50_000,
      qty: 4,
      value: 200_000,
      supplier_name: "CASH ANYER",
      rcv_kind: "INVENTORY" as const,
      qty_is_physical: true,
    };
    const livePayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      fetched_at: "2027-01-02T00:00:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-31",
          summary: { receiving_source: "live_stock_in", gl_posted: false, full_period_covered: true, qty_is_physical: true },
          items: [baseItem],
        },
      },
    });
    const glPayload = vhpCloudIngestPayloadSchema.parse({
      ...livePayload,
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-31",
          summary: { receiving_source: "rcv_to_gl", gl_posted: true, gl_max_date: "2026-12-31", full_period_covered: true, qty_is_physical: true },
          items: [baseItem],
        },
      },
    });
    const hLive = computeReceivingContentHash(livePayload);
    const hGl = computeReceivingContentHash(glPayload);
    expect(hLive).not.toBeNull();
    expect(hGl).not.toBeNull();
    expect(hLive).not.toBe(hGl);

    const emptyCovered = vhpCloudIngestPayloadSchema.parse({
      ...livePayload,
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-01",
          summary: { receiving_source: "live_stock_in", gl_posted: false, full_period_covered: true, qty_is_physical: true },
          items: [],
        },
      },
    });
    expect(computeReceivingContentHash(emptyCovered)).not.toBeNull();
  });

  it("computeFoTurnoverFingerprint: menghasilkan SHA-256 identik lintas TS-Python, invarian urutan departemen, peka Rp 1, bebas rupiah", () => {
    const fpA = computeFoTurnoverFingerprint({
      report_date: "2026-12-31",
      grand_total_turnover: { mtd_net: 826_446_281, mtd_gross: 1_000_000_000 },
      departments_turnover: [
        { dept_no: 4, mtd_net: 123_966_942, mtd_gross: 150_000_000 },
        { dept_no: 0, mtd_net: 289_256_198, mtd_gross: 350_000_000 },
      ],
    });
    expect(fpA).toBe("ca115592048e7e92334c9d441f28d381175fff7fe41886d7081a8b104865d1e1");
    expect(fpA).not.toContain("1000000000");

    const fpReordered = computeFoTurnoverFingerprint({
      report_date: "2026-12-31",
      grand_total_turnover: { mtd_net: 826_446_281, mtd_gross: 1_000_000_000 },
      departments_turnover: [
        { dept_no: 0, mtd_net: 289_256_198, mtd_gross: 350_000_000 },
        { dept_no: 4, mtd_net: 123_966_942, mtd_gross: 150_000_000 },
      ],
    });
    expect(fpReordered).toBe(fpA);

    const fpChanged = computeFoTurnoverFingerprint({
      report_date: "2026-12-31",
      grand_total_turnover: { mtd_net: 826_446_282, mtd_gross: 1_000_000_001 },
      departments_turnover: [
        { dept_no: 0, mtd_net: 289_256_199, mtd_gross: 350_000_001 },
        { dept_no: 4, mtd_net: 123_966_942, mtd_gross: 150_000_000 },
      ],
    });
    expect(fpChanged).not.toBe(fpA);
  });

  it("transformReceivingStream mempertahankan qty=0 pada baris penyesuaian nilai fisik tanpa memalsukan qty=1", () => {
    const res = transformReceivingStream(
      {
        date_from: "2026-12-01",
        date_to: "2026-12-07",
        summary: {
          receiving_source: "live_stock_in",
          gl_posted: false,
          full_period_covered: true,
          qty_is_physical: true,
        },
        items: [
          {
            receive_date: "2026-12-06",
            art_no: "1100005",
            description: "Koreksi Harga Ayam",
            unit: "Kg",
            qty: 0,
            value: 50_000,
            supplier_name: "CASH ANYER",
            rcv_kind: "INVENTORY",
            qty_is_physical: true,
          },
        ],
      },
      "2026-12-01",
      "2026-12-07",
    );
    expect(res.purchaseRows).toHaveLength(1);
    expect(res.purchaseRows[0].qty).toBe(0);
    expect(res.purchaseRows[0].value).toBe(50_000);
    expect(res.purchaseRows[0].price).toBe(50_000);
  });

  it("mapVhpStoreToDailyInventoryStore memetakan 17+ gudang VHP termasuk Gudang 29 Sunset Grill (Opsi A: 1xxx->sg_food, 2xxx->sg_bev)", () => {
    expect(mapVhpStoreToDailyInventoryStore("01", "1100001")).toBe("main");
    expect(mapVhpStoreToDailyInventoryStore("3", "1100001")).toBe("kitchen");
    expect(mapVhpStoreToDailyInventoryStore("05", "3304000")).toBe("hk");
    expect(mapVhpStoreToDailyInventoryStore("12", "3300001")).toBe("admin");
    expect(mapVhpStoreToDailyInventoryStore("13", "3300001")).toBe("sales");
    expect(mapVhpStoreToDailyInventoryStore("14", "3300001")).toBe("security");
    expect(mapVhpStoreToDailyInventoryStore("15", "3300001")).toBe("front_office");
    expect(mapVhpStoreToDailyInventoryStore("16", "3300001")).toBe("spa");
    expect(mapVhpStoreToDailyInventoryStore("17", "3300001")).toBe("hrd");
    expect(mapVhpStoreToDailyInventoryStore("21", "1100001")).toBe("bistro");
    expect(mapVhpStoreToDailyInventoryStore("23", "2200001")).toBe("bar");
    expect(mapVhpStoreToDailyInventoryStore("25", "3300001")).toBe("souvenir");
    expect(mapVhpStoreToDailyInventoryStore("26", "3300001")).toBe("sport");
    expect(mapVhpStoreToDailyInventoryStore("28", "2200001")).toBe("dbc");
    expect(mapVhpStoreToDailyInventoryStore("31", "3300001")).toBe("banquet");
    expect(mapVhpStoreToDailyInventoryStore("40", "3300001")).toBe("laundry");

    // Opsi A Sunset Grill (Gudang 29): kode 1xxx -> sg_food, 2xxx -> sg_bev, lainnya -> null
    expect(mapVhpStoreToDailyInventoryStore("29", "001100045")).toBe("sg_food");
    expect(mapVhpStoreToDailyInventoryStore("29", "1107088")).toBe("sg_food");
    expect(mapVhpStoreToDailyInventoryStore("29", "002200004")).toBe("sg_bev");
    expect(mapVhpStoreToDailyInventoryStore("29", "2200012")).toBe("sg_bev");
    expect(mapVhpStoreToDailyInventoryStore("29", "3301001")).toBeNull();
    expect(mapVhpStoreToDailyInventoryStore("99", "1100001")).toBeNull();
    expect(mapVhpStoreToDailyInventoryStore("", "1100001")).toBeNull();

    // Custom mapping opsional (mis. gudang Engineering)
    const custom = parseVhpStoreMapping('{"9":"eng","99":"invalid_store"}');
    expect(custom).toEqual({ "09": "eng" });
    expect(mapVhpStoreToDailyInventoryStore("09", "4457021", custom)).toBe("eng");
    expect(normalizeVhpArticleCode("001100005")).toBe("1100005");
  });

  it("extractPhysicalVhpInventoryInputs hanya mengambil qty_is_physical=true, melewatkan qty semu/FA, dan menghasilkan vhp_source_hash idempoten", () => {
    const stream = {
      date_from: "2026-12-01",
      date_to: "2026-12-08",
      items: [
        // Lolos: fisik ke SG Food (Gudang 29, 11xxxxx)
        {
          receive_date: "2026-12-08",
          store_no: "29",
          art_no: "001100005",
          description: "Ayam Fillet",
          unit: "Kg",
          qty: 5,
          value: 250_000,
          doc_no: "I261208001",
          delivery_note: "SJ-01",
          supplier_name: "CASH ANYER",
          rcv_kind: "INVENTORY" as const,
          qty_is_physical: true,
        },
        // Baris kembar identik pada dokumen sama: wajib dapat hash berbeda (occurrenceIndex=1) tapi deterministik antar run
        {
          receive_date: "2026-12-08",
          store_no: "29",
          art_no: "001100005",
          description: "Ayam Fillet",
          unit: "Kg",
          qty: 5,
          value: 250_000,
          doc_no: "I261208001",
          delivery_note: "SJ-01",
          supplier_name: "CASH ANYER",
          rcv_kind: "INVENTORY" as const,
          qty_is_physical: true,
        },
        // Lolos: fisik ke SG Beverage (Gudang 29, 22xxxxx)
        {
          receive_date: "2026-12-08",
          store_no: "29",
          art_no: "2200004",
          description: "Air Mineral 19 Ltr",
          unit: "Gln",
          qty: 10,
          value: 200_000,
          doc_no: "I261208002",
          supplier_name: "SUPPLIER AIR",
          rcv_kind: "INVENTORY" as const,
          qty_is_physical: true,
        },
        // Ditolak: qty_is_physical = false (angka semu GL qty=1 tidak boleh masuk stok fisik)
        {
          receive_date: "2026-12-08",
          store_no: "01",
          art_no: "1100005",
          description: "GL Non-Physical",
          unit: "LOT",
          qty: 1,
          value: 100_000,
          doc_no: "I261208003",
          supplier_name: "CASH",
          rcv_kind: "INVENTORY" as const,
          qty_is_physical: false,
        },
        // Ditolak: qty_is_physical tidak diset (undefined)
        {
          receive_date: "2026-12-08",
          store_no: "01",
          art_no: "1100006",
          description: "Legacy Tanpa Flag",
          unit: "PCS",
          qty: 1,
          value: 50_000,
          supplier_name: "CASH",
          rcv_kind: "INVENTORY" as const,
        },
        // Ditolak: FIXED_ASSET
        {
          receive_date: "2026-12-08",
          store_no: "01",
          art_no: "FA-100",
          description: "Pompa Air",
          unit: "UNIT",
          qty: 1,
          value: 2_000_000,
          supplier_name: "TOKO MESIN",
          rcv_kind: "FIXED_ASSET" as const,
          qty_is_physical: true,
        },
      ],
    };

    const run1 = extractPhysicalVhpInventoryInputs(stream, "2026-12-01", "2026-12-08");
    const run2 = extractPhysicalVhpInventoryInputs(stream, "2026-12-01", "2026-12-08");

    expect(run1).toHaveLength(3);
    expect(run1[0]).toMatchObject({
      store: "sg_food",
      itemCode: "1100005",
      qty: 5,
      unitPrice: 50_000,
      docNo: "I261208001",
      deliveryNote: "SJ-01",
      supplier: "CASH ANYER",
    });
    expect(run1[2]).toMatchObject({ store: "sg_bev", itemCode: "2200004", qty: 10 });
    // Dua baris kembar pada dokumen sama punya hash berbeda, tetapi run ulang menghasilkan hash identik 100%
    expect(run1[0].sourceHash).not.toBe(run1[1].sourceHash);
    expect(run1.map((x) => x.sourceHash)).toEqual(run2.map((x) => x.sourceHash));

    const directHash = computeVhpReceivingMovementHash({
      store: "sg_food",
      movementDate: "2026-12-08",
      itemCode: "1100005",
      docNo: "I261208001",
      deliveryNote: "SJ-01",
      qty: 5,
      value: 250_000,
      occurrenceIndex: 0,
    });
    expect(run1[0].sourceHash).toBe(directHash);
  });
});
