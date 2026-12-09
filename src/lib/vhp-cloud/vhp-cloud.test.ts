import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { parseFoTurnoverReport } from "@/lib/parsers/fo-turnover-parser";

vi.mock("server-only", () => ({}));
import { parseJournalByArticle } from "@/lib/sales/journal-by-article";
import { parseFoJournal } from "@/lib/sales/fo-journal-parser";
import { parseClosedReceiving } from "@/lib/parsers/closed-receiving";
import { articleGroup } from "@/lib/dashboard/purchase-groups";
import {
  computeFoTurnoverFingerprint,
  computeOperationalContentHash,
  computePayloadContentHash,
  computeReceivingContentHash,
  posJournalStreamSchema,
  vhpCloudIngestPayloadSchema,
  type VhpCloudIngestPayloadInput,
} from "./schema";
import { ingestVhpCloudPayload } from "./ingest";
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

describe("ingestVhpCloudPayload: backfill & idempotensi audit POS / konsumsi bahan pasca-katalog", () => {
  const prevAutoPost = process.env.VHP_POS_AUTO_POST_OUT;

  afterEach(() => {
    if (prevAutoPost === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
    else process.env.VHP_POS_AUTO_POST_OUT = prevAutoPost;
  });

  function extractSqlText(args: unknown[]): { sql: string; values: unknown[] } {
    const first = args[0];
    if (Array.isArray(first)) {
      return { sql: first.join(" ? "), values: args.slice(1) };
    }
    if (first && typeof first === "object" && "strings" in first && "values" in first) {
      const q = first as { strings: string[]; values: unknown[] };
      return { sql: q.strings.join(" ? "), values: q.values };
    }
    return { sql: String(first ?? ""), values: args.slice(1) };
  }

  function createFakeIngestClient(initial: {
    contentHash: string;
    operationalHash: string;
    auditCount?: number;
    consumptionCount?: number;
    vkPreis?: number;
    prevPosSummary?: Record<string, unknown>;
    recipesSchemaReady?: boolean;
    monthInputMode?: "web" | "excel" | null;
    pendingOpenWebMonths?: string[];
    hasDeletedItemsTable?: boolean;
  }) {
    const state = {
      auditCount: initial.auditCount ?? 0,
      consumptionCount: initial.consumptionCount ?? 0,
      vkPreis: initial.vkPreis ?? 60_000,
      recipesSchemaReady: initial.recipesSchemaReady ?? true,
      monthInputMode: initial.monthInputMode ?? null,
      pendingOpenWebMonths: [...(initial.pendingOpenWebMonths ?? [])],
      hasDeletedItemsTable: initial.hasDeletedItemsTable ?? true,
      insertedMeetings: 0,
      insertedAuditCalls: 0,
      insertedConsumptionCalls: 0,
      sheetMovementWrites: 0,
      deletedTombstoneCalls: 0,
      auditLogCalls: 0,
      advisoryLocks: [] as string[],
      lastConsumptionValues: [] as unknown[],
      syncRows: new Map<
        string,
        {
          version: number;
          status: string;
          business_date: string | null;
          period_start: string | null;
          period_end: string | null;
          content_hash: string | null;
          summary: Record<string, unknown>;
          error: string | null;
        }
      >([
        [
          "all",
          {
            version: 3,
            status: "ok",
            business_date: "2026-12-09",
            period_start: "2026-12-01",
            period_end: "2026-12-08",
            content_hash: initial.contentHash,
            summary: {
              streams_applied: ["pos-journal"],
              counts: { outlets: 1, posSalesLines: 1, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0 },
              latest_audit_date: null,
              operational_hash: initial.operationalHash,
              receiving_hash: null,
              warnings: [],
            },
            error: null,
          },
        ],
        [
          "pos-journal",
          {
            version: 2,
            status: "ok",
            business_date: "2026-12-09",
            period_start: "2026-12-01",
            period_end: "2026-12-08",
            content_hash: initial.contentHash,
            summary: initial.prevPosSummary ?? {
              date_from: "2026-12-01",
              date_to: "2026-12-08",
              rows_ingested: 1,
              cancellations_applied: 0,
              excluded_transfers: 0,
            },
            error: null,
          },
        ],
      ]),
    };

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSqlText(args);
      if (sql.includes("FROM public.weekly_outlet_metrics")) {
        return [{ outlet_name: "Sunset Grill" }];
      }
      if (sql.includes("FROM public.weekly_meetings")) {
        return [];
      }
      if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
        return [
          {
            has_audit: "vhp_pos_daily_sales_audit",
            has_cons: "vhp_pos_daily_consumption",
            has_art: "vhp_pos_articles",
            has_rez: "vhp_recipes",
            has_lin: "vhp_recipe_lines",
            has_master: "vhp_master_items",
          },
        ];
      }
      if (sql.includes("to_regclass('public.vhp_pos_articles')")) {
        return [
          state.recipesSchemaReady
            ? {
                has_art: "vhp_pos_articles",
                has_rez: "vhp_recipes",
                has_lin: "vhp_recipe_lines",
                has_master: "vhp_master_items",
              }
            : { has_art: null, has_rez: null, has_lin: null, has_master: null },
        ];
      }
      if (sql.includes("to_regclass('public.sheet_hk_deleted_items')")) {
        return [{ has_deleted_tbl: state.hasDeletedItemsTable ? "sheet_hk_deleted_items" : null }];
      }
      if (sql.includes("FROM public.vhp_pos_articles")) {
        return [
          {
            dept_no: 4,
            dept_name: "Sunset Grill",
            art_no: 1430,
            item_name: "BBQ Chicken Pizza",
            subgroup_no: 35,
            subgroup_name: "PASTA & PIZZA",
            main_group_no: 1,
            unit_price: "80000",
            art_type: 0,
            recipe_no: 103072,
            stock_art_no: 0,
            vhp_store_no: null,
            is_open_item: false,
            is_active: true,
          },
        ];
      }
      if (sql.includes("FROM public.vhp_master_items")) {
        return [
          {
            item_code: "1100013",
            item_name: "Dada Ayam Fillet",
            main_group_no: 1,
            subgroup_no: 100,
            unit: "Kg",
            content: "1000",
            vk_preis: String(state.vkPreis),
            ek_aktuell: "58000",
          },
        ];
      }
      if (sql.includes("FROM public.vhp_recipes")) {
        return [
          {
            recipe_no: 103072,
            recipe_name: "BBQ CHICKEN PIZZA",
            category_no: 103,
            portion: 1,
            raw_portion: 1,
            batch_cost_vhp: "6000",
            unit_cost_vhp: "6000",
          },
        ];
      }
      if (sql.includes("FROM public.vhp_recipe_lines")) {
        return [
          {
            recipe_no: 103072,
            component_code: "1100013",
            qty: "100",
            is_subrecipe: false,
            lost_pct: "0",
          },
        ];
      }
      if (sql.includes("cost_basis_param_1024")) {
        return [{ param_1024: "0" }];
      }
      if (sql.includes("AS prev_hash") && sql.includes("stream = 'pos-journal'")) {
        const row = state.syncRows.get("pos-journal");
        if (!row) return [];
        const bf = (row.summary.last_backfill ?? null) as Record<string, unknown> | null;
        return [
          {
            prev_hash: (row.summary.pos_audit_hash as string | undefined) ?? null,
            prev_from: ((row.summary.pos_audit_from ?? row.summary.date_from) as string | undefined) ?? null,
            prev_to: ((row.summary.pos_audit_to ?? row.summary.date_to) as string | undefined) ?? null,
            prev_bf_hash: (bf?.pos_audit_hash as string | undefined) ?? null,
            prev_bf_from: (bf?.pos_audit_from as string | undefined) ?? null,
            prev_bf_to: (bf?.pos_audit_to as string | undefined) ?? null,
          },
        ];
      }
      if (sql.includes("count(*)::int AS cnt") && sql.includes("FROM public.vhp_pos_daily_sales_audit")) {
        return [{ cnt: state.auditCount }];
      }
      if (sql.includes("count(*)::int AS cnt") && sql.includes("FROM public.vhp_pos_daily_consumption")) {
        return [{ cnt: state.consumptionCount }];
      }
      if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("INNER JOIN public.sheet_hk_months")) {
        return state.pendingOpenWebMonths.map((pm) => ({ period_month: pm }));
      }
      if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
        return state.monthInputMode ? [{ input_mode: state.monthInputMode }] : [];
      }
      if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT id::text AS id")) {
        return [];
      }
      if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
        state.sheetMovementWrites += 1;
        state.pendingOpenWebMonths = [];
        return [{ id: "11111111-1111-4111-8111-111111111111" }];
      }
      if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("posted_movement_id IS NOT NULL")) {
        return [];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
        const row = state.syncRows.get("all");
        return row ? [row] : [];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
        const stream = String(values[1] ?? "");
        const row = state.syncRows.get(stream);
        return row ? [row] : [];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        const stream = String(values[values.length - 2] ?? "");
        const cur = state.syncRows.get(stream);
        const nextVer = (cur?.version ?? 0) + 1;
        const summaryJson = String(values[6] ?? "{}");
        state.syncRows.set(stream, {
          version: nextVer,
          status: String(values[0] ?? "ok"),
          business_date: (values[1] as string | null) ?? cur?.business_date ?? null,
          period_start: (values[2] as string | null) ?? cur?.period_start ?? null,
          period_end: (values[3] as string | null) ?? cur?.period_end ?? null,
          content_hash: (values[4] as string | null) ?? cur?.content_hash ?? null,
          summary: JSON.parse(summaryJson) as Record<string, unknown>,
          error: (values[7] as string | null) ?? null,
        });
        return [{ version: nextVer }];
      }
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSqlText(args);
      if (sql.includes("pg_advisory_xact_lock")) {
        state.advisoryLocks.push(String(values[0] ?? ""));
      } else if (sql.includes("DELETE FROM public.sheet_hk_deleted_items")) {
        state.deletedTombstoneCalls += 1;
      } else if (sql.includes("_append_sheet_audit_log")) {
        state.auditLogCalls += 1;
      } else if (sql.includes("INSERT INTO public.weekly_meetings")) {
        state.insertedMeetings += 1;
      } else if (sql.includes("DELETE FROM public.vhp_pos_daily_sales_audit")) {
        state.auditCount = 0;
      } else if (sql.includes("INSERT INTO public.vhp_pos_daily_sales_audit")) {
        state.insertedAuditCalls += 1;
        state.auditCount += 1;
      } else if (sql.includes("DELETE FROM public.vhp_pos_daily_consumption")) {
        state.consumptionCount = 0;
      } else if (sql.includes("INSERT INTO public.vhp_pos_daily_consumption")) {
        state.insertedConsumptionCalls += 1;
        state.consumptionCount += 1;
        state.lastConsumptionValues = values;
      } else if (sql.includes("sheet_hk_movements") || sql.includes("sheet_hk_items")) {
        state.sheetMovementWrites += 1;
      }
      return 1;
    };

    const tx = {
      $queryRaw: queryRaw,
      $executeRaw: executeRaw,
      $executeRawUnsafe: async () => 0,
    };

    const client = {
      $queryRaw: queryRaw,
      $executeRaw: executeRaw,
      $executeRawUnsafe: async () => 0,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    return { client, state };
  }

  it("tetap mem-backfill audit POS & konsumsi dalam mode preview walau content_hash sama, idempoten di run berikutnya, dan hitung ulang saat harga resep berubah atau konsumsi hilang", async () => {
    delete process.env.VHP_POS_AUTO_POST_OUT;
    const payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T02:00:00Z",
      streams: {
        pos_journal: {
          date_from: "2026-12-01",
          date_to: "2026-12-08",
          items: [
            {
              tx_date: "2026-12-08",
              dept_no: 4,
              department: "Sunset Grill",
              bill_no: "1001",
              art_no: "1430",
              qty: 2,
              description: "BBQ Chicken Pizza",
              amount: 160_000,
              category: "Food",
            },
          ],
          cancellations: [],
        },
      },
    });
    const contentHash = computePayloadContentHash(payload);
    const operationalHash = computeOperationalContentHash(payload)!;
    const { client, state } = createFakeIngestClient({
      contentHash,
      operationalHash,
      auditCount: 0,
      consumptionCount: 0,
    });

    // 1. Backfill perdana pasca-katalog: content_hash & operational_hash identik, tetapi audit & konsumsi masih 0 baris -> WAJIB backfill!
    const run1 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
    expect(run1.ok).toBe(true);
    if (!run1.ok) return;
    expect(run1.meetingId).toBeNull();
    expect(run1.posAuditMutated).toBe(true);
    expect(run1.idempotentHit).toBe(false);
    expect(run1.dailyInventoryPosted).toBe(0);
    expect(run1.counts.posAuditRows).toBe(1);
    expect(run1.counts.posConsumptionRows).toBe(1);
    expect(state.insertedMeetings).toBe(0);
    expect(state.insertedAuditCalls).toBe(1);
    expect(state.insertedConsumptionCalls).toBe(1);
    expect(state.sheetMovementWrites).toBe(0);
    expect(JSON.stringify(state.lastConsumptionValues)).toContain("preview");

    // 2. Run ulang dengan payload & katalog identik saat kedua tabel sudah terisi -> WAJIB idempotentHit=true tanpa menulis ulang!
    const run2 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
    expect(run2.ok).toBe(true);
    if (!run2.ok) return;
    expect(run2.posAuditMutated).toBe(false);
    expect(run2.idempotentHit).toBe(true);
    expect(state.insertedAuditCalls).toBe(1);
    expect(state.insertedConsumptionCalls).toBe(1);

    // 3. Harga bahan di Master Barang berubah (vk_preis 60.000 -> 70.000), payload pos-journal sama -> WAJIB hitung ulang karena pos_audit_hash berubah!
    state.vkPreis = 70_000;
    const run3 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
    expect(run3.ok).toBe(true);
    if (!run3.ok) return;
    expect(run3.posAuditMutated).toBe(true);
    expect(run3.idempotentHit).toBe(false);
    expect(state.insertedAuditCalls).toBe(2);
    expect(state.insertedConsumptionCalls).toBe(2);

    // 4. Tabel konsumsi kosong walau tabel audit & hash sama -> WAJIB tetap mem-backfill!
    state.consumptionCount = 0;
    const run4 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
    expect(run4.ok).toBe(true);
    if (!run4.ok) return;
    expect(run4.posAuditMutated).toBe(true);
    expect(run4.idempotentHit).toBe(false);
    expect(state.insertedConsumptionCalls).toBe(3);
  });

  it("memakai cost_basis_param_1024 dari payload yang sama (pos_recipes + pos_journal) dan melewati bersih bila rentang pos_journal di luar periode", async () => {
    delete process.env.VHP_POS_AUTO_POST_OUT;
    // 1. Payload gabungan pos_recipes (cost_basis_param_1024=1 -> ek_aktuell 58.000) + pos_journal saat sync_state DB masih param 0
    const combinedPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T02:00:00Z",
      streams: {
        pos_recipes: {
          business_date: "2026-12-09",
          cost_basis_param_1024: 1,
          departments: [{ dept_no: 4, name: "Sunset Grill" }],
          pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PASTA & PIZZA" }],
          pos_articles: [
            {
              dept_no: 4,
              art_no: 1430,
              name: "BBQ Chicken Pizza",
              subgroup_no: 35,
              main_group_no: 1,
              unit_price: 80_000,
              art_type: 0,
              recipe_no: 103072,
              stock_art_no: 0,
              store_no: null,
              is_open_item: false,
              is_active: true,
            },
          ],
          recipes: [
            {
              recipe_no: 103072,
              name: "BBQ CHICKEN PIZZA",
              category_no: 103,
              portion: 1,
              raw_portion: 1,
              batch_cost_vhp: 5800,
              unit_cost_vhp: 5800,
              created_date: null,
              modified_date: null,
            },
          ],
          recipe_lines: [[103072, "1100013", 100, false, 0]],
        },
        pos_journal: {
          date_from: "2026-12-01",
          date_to: "2026-12-08",
          items: [
            {
              tx_date: "2026-12-08",
              dept_no: 4,
              department: "Sunset Grill",
              bill_no: "1001",
              art_no: "1430",
              qty: 2,
              description: "BBQ Chicken Pizza",
              amount: 160_000,
              category: "Food",
            },
          ],
          cancellations: [],
        },
      },
    });
    const combinedHash = computePayloadContentHash(combinedPayload);
    const combinedOpHash = computeOperationalContentHash(combinedPayload)!;
    const { client, state } = createFakeIngestClient({
      contentHash: combinedHash,
      operationalHash: combinedOpHash,
      auditCount: 0,
      consumptionCount: 0,
    });
    const res = await ingestVhpCloudPayload(combinedPayload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.posAuditMutated).toBe(true);
    // 2 porsi × 100/1000 Kg × ek_aktuell Rp 58.000 = Rp 11.600 (bukan vk_preis Rp 12.000)
    expect(JSON.stringify(state.lastConsumptionValues)).toContain("11600");
    expect(JSON.stringify(state.lastConsumptionValues)).not.toContain("12000");

    // 2. Jika katalog pos_recipes gagal / tabel belum siap (ready=false), cost_basis_param_1024 dari payload
    // tidak boleh bocor ke perhitungan POS; tetap memakai param_1024 DB (0 -> vk_preis Rp 12.000).
    const { client: notReadyClient, state: notReadyState } = createFakeIngestClient({
      contentHash: combinedHash,
      operationalHash: combinedOpHash,
      auditCount: 0,
      consumptionCount: 0,
      recipesSchemaReady: false,
    });
    const notReadyRes = await ingestVhpCloudPayload(
      combinedPayload,
      "2e439433-e59f-4e56-93eb-32f6ee129bf1",
      notReadyClient,
    );
    expect(notReadyRes.ok).toBe(true);
    if (!notReadyRes.ok) return;
    expect(notReadyRes.posAuditMutated).toBe(true);
    expect(JSON.stringify(notReadyState.lastConsumptionValues)).toContain("12000");
    expect(JSON.stringify(notReadyState.lastConsumptionValues)).not.toContain("11600");

    // 3. Rentang pos_journal di luar period_start..period_end (posFrom > posTo) -> tidak menulis audit & tidak merusak hash
    const disjointPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-05",
      period_end: "2026-12-08",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T02:00:00Z",
      streams: {
        pos_journal: {
          date_from: "2026-12-01",
          date_to: "2026-12-03",
          items: [],
          cancellations: [],
        },
      },
    });
    const dHash = computePayloadContentHash(disjointPayload);
    const dOpHash = computeOperationalContentHash(disjointPayload)!;
    const { client: disjointClient, state: disjointState } = createFakeIngestClient({
      contentHash: dHash,
      operationalHash: dOpHash,
      auditCount: 0,
      consumptionCount: 0,
    });
    const disjointRes = await ingestVhpCloudPayload(
      disjointPayload,
      "2e439433-e59f-4e56-93eb-32f6ee129bf1",
      disjointClient,
    );
    expect(disjointRes.ok).toBe(true);
    if (!disjointRes.ok) return;
    expect(disjointRes.posAuditMutated).toBe(false);
    expect(disjointState.insertedAuditCalls).toBe(0);
    expect(disjointState.insertedConsumptionCalls).toBe(0);
  });

  it("tetap mem-posting out_vhp saat VHP_POS_AUTO_POST_OUT=1 dan bulan baru dibuka ke mode web walau pos_audit_hash & jumlah baris sama", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "1";
    try {
      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-08",
        business_date: "2026-12-09",
        fetched_at: "2026-12-09T02:00:00Z",
        streams: {
          pos_journal: {
            date_from: "2026-12-01",
            date_to: "2026-12-08",
            items: [
              {
                tx_date: "2026-12-08",
                dept_no: 4,
                department: "Sunset Grill",
                bill_no: "1001",
                art_no: "1430",
                qty: 2,
                description: "BBQ Chicken Pizza",
                amount: 160_000,
                category: "Food",
              },
            ],
            cancellations: [],
          },
        },
      });
      const contentHash = computePayloadContentHash(payload);
      const operationalHash = computeOperationalContentHash(payload)!;

      // Run 1: bulan belum dibuka (monthInputMode=null) -> tersimpan skipped_month_readonly, outPostedCount=0
      const { client, state } = createFakeIngestClient({
        contentHash,
        operationalHash,
        auditCount: 0,
        consumptionCount: 0,
        monthInputMode: null,
        pendingOpenWebMonths: [],
      });
      const run1 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
      expect(run1.ok).toBe(true);
      if (!run1.ok) return;
      expect(run1.posAuditMutated).toBe(true);
      expect(run1.dailyInventoryPosted).toBe(0);
      expect(state.sheetMovementWrites).toBe(0);

      // Run 2: bulan 2026-12-01 baru dibuka ke mode 'web', hash & jumlah baris identik -> WAJIB mendeteksi pendingOpenWebMonths dan posting out_vhp!
      state.monthInputMode = "web";
      state.pendingOpenWebMonths = ["2026-12-01"];
      const run2 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
      expect(run2.ok).toBe(true);
      if (!run2.ok) return;
      expect(run2.posAuditMutated).toBe(true);
      expect(run2.idempotentHit).toBe(false);
      expect(run2.dailyInventoryPosted).toBe(1);
      expect(state.deletedTombstoneCalls).toBe(1);
      expect(state.auditLogCalls).toBe(1);
      expect(state.advisoryLocks.some((k) => k.startsWith("vhp_pos_audit:"))).toBe(true);
      expect(state.advisoryLocks.some((k) => k.startsWith("sheet_sync:sg_food:"))).toBe(true);

      // Run 3: sudah ter-posting (pendingOpenWebMonths kosong) -> WAJIB idempotentHit=true!
      const run3 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
      expect(run3.ok).toBe(true);
      if (!run3.ok) return;
      expect(run3.posAuditMutated).toBe(false);
      expect(run3.idempotentHit).toBe(true);
    } finally {
      if (prevAuto === undefined) {
        delete process.env.VHP_POS_AUTO_POST_OUT;
      } else {
        process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
      }
    }
  });
});
