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
  computeInventoryAuditContentHash,
  computeInventoryMasterHash,
  computeInventoryTransfersContentHash,
  computeOperationalContentHash,
  computePayloadContentHash,
  computePosRecipesHash,
  computeReceivingContentHash,
  computeReportArchiveContentHash,
  posJournalStreamSchema,
  vhpCloudIngestPayloadSchema,
  type VhpCloudIngestPayloadInput,
} from "./schema";
import { ingestVhpCloudPayload } from "./ingest";
import { persistPosAuditAndConsumptionTx } from "./pos-audit-persist";
import {
  computePosAuditAndConsumptionHash,
  recomputePosAuditAndConsumptionFromStoredAudit,
  type VhpRecipeCatalogs,
} from "./recipe-cogs";
import {
  computeVhpReceivingMovementHash,
  extractPhysicalVhpInventoryInputs,
  extractVhpTransferInputs,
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

    // Sunset Grill (Gudang 29): kode 2xxx -> sg_bev, kode non-2xxx (1xxx, 3xxx, 4xxx, dll.) -> sg_food, kode kosong -> null
    expect(mapVhpStoreToDailyInventoryStore("29", "001100045")).toBe("sg_food");
    expect(mapVhpStoreToDailyInventoryStore("29", "1107088")).toBe("sg_food");
    expect(mapVhpStoreToDailyInventoryStore("29", "002200004")).toBe("sg_bev");
    expect(mapVhpStoreToDailyInventoryStore("29", "2200012")).toBe("sg_bev");
    expect(mapVhpStoreToDailyInventoryStore("29", "3301001")).toBe("sg_food");
    expect(mapVhpStoreToDailyInventoryStore("29", "3304084")).toBe("sg_food");
    expect(mapVhpStoreToDailyInventoryStore("29", "3999178")).toBe("sg_food");
    expect(mapVhpStoreToDailyInventoryStore("29", "4451001")).toBe("sg_food");
    expect(mapVhpStoreToDailyInventoryStore("29", null)).toBeNull();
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

  it("tetap mem-backfill audit POS & konsumsi dalam mode preview (VHP_POS_AUTO_POST_OUT=0) walau content_hash sama, idempoten di run berikutnya, dan hitung ulang saat harga resep berubah atau konsumsi hilang", async () => {
    process.env.VHP_POS_AUTO_POST_OUT = "0";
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
    process.env.VHP_POS_AUTO_POST_OUT = "0";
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

  it("mode bawaan (VHP_POS_AUTO_POST_OUT kosong) otomatis memposting out_vhp untuk bahan aktif, menahan bahan kode lama, dan tetap idempoten", async () => {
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
    const postedCodes: string[] = [];
    let hasObsoletePendingFilter = false;

    const { client: baseClient, state } = createFakeIngestClient({
      contentHash,
      operationalHash,
      auditCount: 0,
      consumptionCount: 0,
      monthInputMode: "web",
      pendingOpenWebMonths: [],
    });

    const origQueryRaw = (baseClient as unknown as { $queryRaw: (...args: unknown[]) => Promise<unknown> }).$queryRaw;
    const wrappedQueryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSqlText(args);
      if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
        return [{ has_alerts: "vhp_inventory_audit_alerts" }];
      }
      if (sql.includes("FROM public.vhp_inventory_audit_alerts") && sql.includes("period_month = ANY")) {
        return [{ period_month: "2026-12-01", item_code: "2201020" }];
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
            vk_preis: "60000",
            ek_aktuell: "58000",
          },
          {
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            main_group_no: 2,
            subgroup_no: 201,
            unit: "Btl",
            content: "750",
            vk_preis: "400000",
            ek_aktuell: "400000",
          },
        ];
      }
      if (sql.includes("FROM public.vhp_recipe_lines")) {
        return [
          { recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" },
          { recipe_no: 103072, component_code: "2201020", qty: "75", is_subrecipe: false, lost_pct: "0" },
        ];
      }
      if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("INNER JOIN public.sheet_hk_months")) {
        if (sql.includes("obsolete_recipe_ingredient")) {
          hasObsoletePendingFilter = true;
        }
        return [];
      }
      if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
        const joined = values[0] as { values?: unknown[] } | undefined;
        const flatVals = Array.isArray(joined?.values) ? joined.values : values;
        for (let i = 4; i < flatVals.length; i += 10) {
          postedCodes.push(String(flatVals[i] ?? ""));
        }
        return origQueryRaw(...args);
      }
      if (sql.includes("SELECT count(*)::int AS cnt") && sql.includes("vhp_pos_daily_consumption")) {
        return [{ cnt: state.consumptionCount > 0 ? 2 : 0 }];
      }
      return origQueryRaw(...args);
    };

    const origTx = (baseClient as unknown as { $transaction: <T>(fn: (t: unknown) => Promise<T>) => Promise<T> }).$transaction;
    const client = {
      ...baseClient,
      $queryRaw: wrappedQueryRaw,
      $transaction: async <T>(fn: (t: unknown) => Promise<T>) =>
        origTx(async (tx: unknown) =>
          fn({
            ...(tx as Record<string, unknown>),
            $queryRaw: wrappedQueryRaw,
          }),
        ),
    } as unknown as PrismaClient;

    // Run 1: env kosong -> default auto-post ON -> hanya 1100013 yang diposting; 2201020 (kode lama) ditahan!
    const run1 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
    expect(run1.ok).toBe(true);
    if (!run1.ok) return;
    expect(run1.posAuditMutated).toBe(true);
    expect(run1.counts.posConsumptionRows).toBe(2);
    expect(run1.counts.posOutPosted).toBe(1);
    expect(postedCodes).toEqual(["1100013"]);
    expect(hasObsoletePendingFilter).toBe(true);

    // Run 2: identik -> tetap idempotentHit=true walau 2201020 sengaja berstatus preview (posted_movement_id IS NULL)
    const run2 = await ingestVhpCloudPayload(payload, "2e439433-e59f-4e56-93eb-32f6ee129bf1", client);
    expect(run2.ok).toBe(true);
    if (!run2.ok) return;
    expect(run2.idempotentHit).toBe(true);
    expect(run2.posAuditMutated).toBe(false);
    expect(postedCodes).toEqual(["1100013"]);
  });
});

describe("extractVhpTransferInputs & ingestVhpCloudPayload (Receiving hardening, Transfer VHP, Auto-Recalc Katalog, Audit Malam)", () => {
  const PROP_ID = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

  function extractSql(args: unknown[]): { sql: string; values: unknown[] } {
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

  it("extractVhpTransferInputs memetakan gudang 29 (non-2xxx -> sg_food, 2xxx -> sg_bev), memberi occurrenceIndex untuk baris kembar, dan menyaring tanggal/qty tidak sah", () => {
    const stream = {
      date_from: "2026-12-01",
      date_to: "2026-12-09",
      full_period_covered: true,
      items: [
        // 1. Material 3304084 dari Main Store (01) ke Sunset Grill (29) -> wajib ke sg_food
        {
          transfer_date: "2026-12-08",
          doc_no: "T261208001",
          from_store_no: "01",
          to_store_no: "29",
          item_code: "003304084",
          qty: 2,
          amount: 200_000,
          unit_price: 100_000,
        },
        // 2. Baris kembar identik pada dokumen sama -> wajib hash berbeda tetapi deterministik antar run
        {
          transfer_date: "2026-12-08",
          doc_no: "T261208001",
          from_store_no: "01",
          to_store_no: "29",
          item_code: "3304084",
          qty: 2,
          amount: 200_000,
          unit_price: 100_000,
        },
        // 3. Minuman 2200004 ke Sunset Grill (29) -> sg_bev
        {
          transfer_date: "2026-12-09",
          doc_no: "T261209001",
          from_store_no: "01",
          to_store_no: "29",
          item_code: "2200004",
          qty: 5,
          amount: 100_000,
          unit_price: 20_000,
        },
        // 4. Di luar rentang tanggal -> diabaikan
        {
          transfer_date: "2026-11-30",
          doc_no: "T261130001",
          from_store_no: "01",
          to_store_no: "05",
          item_code: "3304051",
          qty: 1,
          amount: 10_000,
          unit_price: 10_000,
        },
        // 5. Asal == tujuan -> diabaikan
        {
          transfer_date: "2026-12-08",
          doc_no: "T261208002",
          from_store_no: "01",
          to_store_no: "01",
          item_code: "1100001",
          qty: 1,
          amount: 10_000,
          unit_price: 10_000,
        },
      ],
    };

    const runA = extractVhpTransferInputs(stream, "2026-12-01", "2026-12-09");
    const runB = extractVhpTransferInputs(stream, "2026-12-01", "2026-12-09");
    expect(runA).toHaveLength(3);
    expect(runA[0]).toMatchObject({ fromStore: "main", toStore: "sg_food", itemCode: "3304084", qty: 2 });
    expect(runA[1]).toMatchObject({ fromStore: "main", toStore: "sg_food", itemCode: "3304084", qty: 2 });
    expect(runA[2]).toMatchObject({ fromStore: "main", toStore: "sg_bev", itemCode: "2200004", qty: 5 });
    expect(runA[0].sourceHash).not.toBe(runA[1].sourceHash);
    expect(runA.map((x) => x.sourceHash)).toEqual(runB.map((x) => x.sourceHash));

    // Content hash deterministik tanpa tergantung urutan baris
    const hash1 = computeInventoryTransfersContentHash(stream);
    const hash2 = computeInventoryTransfersContentHash({ ...stream, items: [...stream.items].reverse() });
    expect(hash1).toBe(hash2);
  });

  it("postVhpTransfersToDailyInventory: idempoten, kunci alfabetis, buat barang baru tanpa average_price, bersihkan voided (movements sebelum transfer), dan lewati bulan arsip sheet", async () => {
    const ops: string[] = [];
    const locks: string[] = [];
    const insertedItemRows: Array<{ store: string; code: string; hasNullPrices: boolean }> = [];
    const existingTransferRows = new Map<
      string,
      { id: string; from_store: string; to_store: string; period_month: string; vhp_source_hash: string }
    >();
    const deletedTombstones: string[] = [];
    const recalcCalls: string[] = [];
    const auditActions: string[] = [];
    const monthModes: Record<string, string> = {
      "main|2026-12-01": "web",
      "sg_food|2026-12-01": "web",
      "hk|2026-12-01": "sheet", // bulan arsip Google Sheet -> wajib dilewati
    };
    const syncRows = new Map<string, Record<string, unknown>>();
    let nextTrIdx = 1;

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
        const s = String(values[1] ?? "");
        const row = syncRows.get(s);
        return row ? [row] : [];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
        const row = syncRows.get("all");
        return row ? [row] : [];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        const s = String(values[values.length - 2] ?? "");
        const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
        syncRows.set(s, { version: nextVer, status: String(values[0] ?? "ok"), summary: JSON.parse(String(values[6] ?? "{}")) });
        return [{ version: nextVer }];
      }
      if (sql.includes("INSERT INTO public.vhp_cloud_sync_state")) {
        return [];
      }
      if (sql.includes("idx_sheet_stock_transfers_vhp_hash")) {
        return [
          {
            tr_col_count: 2,
            has_hash_idx: "idx_sheet_stock_transfers_vhp_hash",
            has_items: "sheet_hk_items",
            has_months: "sheet_hk_months",
            has_recalc_fn: "recalc_web_stock_month",
            has_audit_fn: "_append_sheet_audit_log",
            has_deleted_tbl: "sheet_hk_deleted_items",
            has_master_tbl: "vhp_master_items",
          },
        ];
      }
      if (sql.includes("to_regclass('public.vhp_stores')")) {
        return [{ has_tbl: null }];
      }
      if (sql.includes("FROM public.sheet_stock_transfers") && sql.includes("source = 'vhp_sync'")) {
        return [...existingTransferRows.values()];
      }
      if (sql.includes("FROM public.vhp_master_items")) {
        return [{ item_code: "3304084", item_name: "Gas LPG 50 Kg", unit: "Tabung", content: "1" }];
      }
      if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
        const store = String(values[1] ?? "");
        const pm = String(values[2] ?? "").slice(0, 10);
        const mode = monthModes[`${store}|${pm}`];
        return mode ? [{ input_mode: mode }] : [];
      }
      if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT id::text AS id")) {
        return [];
      }
      if (sql.includes("INSERT INTO public.sheet_stock_transfers")) {
        const hash = String(values[values.length - 1] ?? "");
        if ([...existingTransferRows.values()].some((r) => r.vhp_source_hash === hash)) {
          return [];
        }
        const id = `00000000-0000-4000-8000-00000000000${nextTrIdx++}`;
        const fromStore = String(values[3] ?? "");
        const toStore = String(values[4] ?? "");
        const pm = String(values[1] ?? "").slice(0, 10);
        existingTransferRows.set(id, { id, from_store: fromStore, to_store: toStore, period_month: pm, vhp_source_hash: hash });
        ops.push(`insert_transfer:${id}:${fromStore}->${toStore}`);
        return [{ id }];
      }
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("pg_advisory_xact_lock")) {
        locks.push(String(values[0] ?? ""));
      } else if (sql.includes("INSERT INTO public.sheet_hk_items")) {
        const store = String(values[1] ?? "");
        const code = String(values[5] ?? "");
        insertedItemRows.push({
          store,
          code,
          hasNullPrices: sql.includes("0, 0, 0, 0, 0, 0,\n        NULL,\n        NULL,\n        NULL,"),
        });
      } else if (sql.includes("DELETE FROM public.sheet_hk_deleted_items")) {
        deletedTombstones.push(`${String(values[1] ?? "")}:${String(values[3] ?? "")}`);
      } else if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
        const isOut = sql.includes("'transfer_out'");
        const locVal = isOut ? String(values[7] ?? "") : "";
        ops.push(`insert_movement:${isOut ? "out" : "in"}:${String(values[1] ?? "")}${locVal ? `:${locVal}` : ""}`);
      } else if (sql.includes("DELETE FROM public.sheet_hk_movements") && sql.includes("transfer_id")) {
        ops.push(`delete_movements:${String(values[1] ?? "")}`);
      } else if (sql.includes("DELETE FROM public.sheet_stock_transfers")) {
        const id = String(values[1] ?? "");
        ops.push(`delete_transfer:${id}`);
        existingTransferRows.delete(id);
      } else if (sql.includes("recalc_web_stock_month")) {
        recalcCalls.push(`${String(values[1] ?? "")}|${String(values[2] ?? "").slice(0, 10)}`);
      } else if (sql.includes("_append_sheet_audit_log")) {
        if (sql.includes("'vhp_transfer_sync'")) auditActions.push("vhp_transfer_sync");
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    // Run 1: 1 transfer valid (main -> sg_food) + 1 transfer ke bulan sheet (main -> hk, wajib dilewati)
    const payload1 = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T02:00:00Z",
      streams: {
        inventory_transfers: {
          date_from: "2026-12-01",
          date_to: "2026-12-09",
          full_period_covered: true,
          items: [
            {
              transfer_date: "2026-12-09",
              doc_no: "T261209001",
              from_store_no: "01",
              to_store_no: "29",
              item_code: "3304084",
              qty: 2,
              amount: 200_000,
              unit_price: 100_000,
            },
            {
              transfer_date: "2026-12-08",
              doc_no: "T261208005",
              from_store_no: "01",
              to_store_no: "05",
              item_code: "3304051",
              qty: 3,
              amount: 30_000,
              unit_price: 10_000,
            },
          ],
        },
      },
    });

    const res1 = await ingestVhpCloudPayload(payload1, PROP_ID, client);
    expect(res1.ok).toBe(true);
    if (!res1.ok) return;
    expect(res1.inventoryTransfersMutated).toBe(true);
    expect(res1.counts.transfersPosted).toBe(1);
    expect(res1.counts.transfersPruned).toBe(0);
    // Kunci advisory sheet_sync wajib urut alfabetis (hk -> main -> sg_food)
    const sheetLocks = locks.filter((k) => k.startsWith("sheet_sync:"));
    expect(sheetLocks).toEqual([
      `sheet_sync:hk:${PROP_ID}`,
      `sheet_sync:main:${PROP_ID}`,
      `sheet_sync:sg_food:${PROP_ID}`,
    ]);
    // Barang baru di main & sg_food dibuat dengan average_price NULL dan tombstone dihapus
    expect(insertedItemRows).toHaveLength(2);
    expect(insertedItemRows.every((r) => r.hasNullPrices)).toBe(true);
    expect(deletedTombstones).toEqual(["main:3304084", "sg_food:3304084"]);
    expect(recalcCalls).toEqual(["main|2026-12-01", "sg_food|2026-12-01"]);
    expect(auditActions).toEqual(["vhp_transfer_sync", "vhp_transfer_sync"]);
    // transfer_out menyertakan location 'Outgoing ke sg_food' konsisten dengan migrasi 0126
    expect(ops.some((o) => o === "insert_movement:out:main:Outgoing ke sg_food")).toBe(true);

    // Run 2: Payload identik -> idempoten (0 posted, 0 pruned) dan jalur cepat melewati transfer sg_food yang sudah tersinkron
    ops.length = 0;
    const res2 = await ingestVhpCloudPayload(payload1, PROP_ID, client);
    expect(res2.ok).toBe(true);
    if (!res2.ok) return;
    expect(res2.counts.transfersPosted).toBe(0);
    expect(res2.counts.transfersPruned).toBe(0);
    expect(res2.inventoryTransfersMutated).toBe(false);
    expect(ops.filter((o) => o.startsWith("insert_transfer:"))).toHaveLength(0);

    // Run 2b: Bila seluruh transfer sudah ada di DB -> fast-path berhenti tanpa mengambil kunci advisory baru
    locks.length = 0;
    const payloadAlreadySynced = vhpCloudIngestPayloadSchema.parse({
      ...payload1,
      streams: {
        inventory_transfers: {
          ...payload1.streams.inventory_transfers!,
          items: [payload1.streams.inventory_transfers!.items[0]],
        },
      },
    });
    const res2b = await ingestVhpCloudPayload(payloadAlreadySynced, PROP_ID, client);
    expect(res2b.ok).toBe(true);
    if (!res2b.ok) return;
    expect(res2b.counts.transfersPosted).toBe(0);
    expect(res2b.counts.transfersPruned).toBe(0);
    expect(locks.filter((k) => k.startsWith("sheet_sync:"))).toHaveLength(0);

    // Run 3: Transfer di-void di VHP (hilang dari items dengan full_period_covered=true) -> hapus movements DULU baru transfer!
    ops.length = 0;
    const payloadVoid = vhpCloudIngestPayloadSchema.parse({
      ...payload1,
      streams: {
        inventory_transfers: {
          date_from: "2026-12-01",
          date_to: "2026-12-09",
          full_period_covered: true,
          items: [],
        },
      },
    });
    const res3 = await ingestVhpCloudPayload(payloadVoid, PROP_ID, client);
    expect(res3.ok).toBe(true);
    if (!res3.ok) return;
    expect(res3.inventoryTransfersMutated).toBe(true);
    expect(res3.counts.transfersPruned).toBe(1);
    const delMovIdx = ops.findIndex((o) => o.startsWith("delete_movements:"));
    const delTrIdx = ops.findIndex((o) => o.startsWith("delete_transfer:"));
    expect(delMovIdx).toBeGreaterThanOrEqual(0);
    expect(delTrIdx).toBeGreaterThan(delMovIdx);
  });

  it("postPhysicalReceivingToDailyInventory: menolak bulan terkunci/masa depan, menerima intraday > period_end, dan membersihkan in_vhp voided", async () => {
    const insertedHashes: string[] = [];
    const prunedStores: string[] = [];
    const recalcMonths: string[] = [];
    const syncRows = new Map<string, Record<string, unknown>>();

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
        const s = String(values[1] ?? "");
        const row = syncRows.get(s);
        return row ? [row] : [];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
        const row = syncRows.get("all");
        return row ? [row] : [];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        const s = String(values[values.length - 2] ?? "");
        const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
        syncRows.set(s, { version: nextVer, status: "ok", summary: JSON.parse(String(values[6] ?? "{}")) });
        return [{ version: nextVer }];
      }
      if (sql.includes("idx_sheet_hk_movements_vhp_hash")) {
        return [
          {
            mov_col_count: 5,
            item_col_count: 2,
            has_items: "sheet_hk_items",
            has_months: "sheet_hk_months",
            has_hash_idx: "idx_sheet_hk_movements_vhp_hash",
            has_recalc_fn: "recalc_web_stock_month",
            has_audit_fn: "_append_sheet_audit_log",
            has_deleted_tbl: "sheet_hk_deleted_items",
            has_master_tbl: "vhp_master_items",
          },
        ];
      }
      if (sql.includes("to_regclass('public.vhp_stores')")) return [{ has_tbl: null }];
      if (sql.includes("SELECT DISTINCT store, period_month::text AS period_month")) {
        // Ada 1 baris in_vhp lama di main Dec 2026 dan 1 di Nov 2026 (terkunci)
        return [
          { store: "main", period_month: "2026-12-01" },
          { store: "main", period_month: "2026-11-01" },
        ];
      }
      if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
        return [{ input_mode: "web" }];
      }
      if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT id::text AS id")) {
        return [{ id: "existing-item" }];
      }
      if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
        const h = String(values[values.length - 1] ?? "");
        insertedHashes.push(h);
        return [{ id: "mov-new-1" }];
      }
      if (sql.includes("DELETE FROM public.sheet_hk_movements") && sql.includes("movement_kind = 'in_vhp'")) {
        const store = String(values[1] ?? "");
        const pm = String(values[2] ?? "").slice(0, 10);
        prunedStores.push(`${store}|${pm}`);
        return [{ id: "mov-voided-1" }];
      }
      if (sql.includes("FROM public.weekly_meetings")) return [];
      if (sql.includes("INSERT INTO public.weekly_meetings")) {
        return [{ id: "22222222-2222-4222-8222-222222222222" }];
      }
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("recalc_web_stock_month")) {
        recalcMonths.push(`${String(values[1] ?? "")}|${String(values[2] ?? "").slice(0, 10)}`);
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    const payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T09:00:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-09",
          summary: { full_period_covered: true, qty_is_physical: true },
          items: [
            // Intraday 9 Des (di atas period_end 8 Des) -> WAJIB masuk
            {
              receive_date: "2026-12-09",
              store_no: "01",
              art_no: "1100001",
              description: "Ayam Fillet",
              unit: "Kg",
              qty: 10,
              value: 500_000,
              doc_no: "I261209001",
              supplier_name: "CASH ANYER",
              rcv_kind: "INVENTORY",
              qty_is_physical: true,
            },
            // Bulan lampau terkunci (Nov 2026) -> WAJIB ditolak period-lock
            {
              receive_date: "2026-11-28",
              store_no: "01",
              art_no: "1100001",
              description: "Ayam Nov",
              unit: "Kg",
              qty: 5,
              value: 250_000,
              doc_no: "I261128001",
              supplier_name: "CASH ANYER",
              rcv_kind: "INVENTORY",
              qty_is_physical: true,
            },
          ],
        },
      },
    });

    const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(insertedHashes).toHaveLength(1);
    // Hanya bulan terbuka Des 2026 yang boleh di-prune & recalc; Nov 2026 terkunci tidak pernah disentuh
    expect(prunedStores).toEqual(["main|2026-12-01"]);
    expect(recalcMonths).toEqual(["main|2026-12-01"]);
    expect(res.dailyInventoryPosted).toBe(2); // 1 baru + 1 pruned
  });

  it("catalogMutated && !streams.pos_journal: hitung ulang otomatis hanya bulan terbuka, kunci vhp_pos_audit sebelum sheet_sync:*, dan selaraskan pos_audit_hash", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "1";
    try {
      const locks: string[] = [];
      const recalcAuditDates: string[] = [];
      let updatedPosJournalSummary: Record<string, unknown> | null = null;
      const syncRows = new Map<string, Record<string, unknown>>([
        [
          "pos-journal",
          {
            version: 4,
            status: "ok",
            summary: {
              date_from: "2026-12-01",
              date_to: "2026-12-08",
              pos_audit_hash: "stale-old-hash",
              pos_audit_from: "2026-12-01",
              pos_audit_to: "2026-12-08",
            },
          },
        ],
      ]);

      const queryRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-recipes'")) {
          return [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-journal'") && sql.includes("FOR UPDATE")) {
          const row = syncRows.get("pos-journal");
          return row ? [row] : [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
          const s = String(values[1] ?? "");
          const row = syncRows.get(s);
          return row ? [row] : [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
          const row = syncRows.get("all");
          return row ? [row] : [];
        }
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
          const s = String(values[values.length - 2] ?? "");
          const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
          syncRows.set(s, { version: nextVer, status: "ok", summary: JSON.parse(String(values[6] ?? "{}")) });
          return [{ version: nextVer }];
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
          return [{ has_art: "vhp_pos_articles", has_rez: "vhp_recipes", has_lin: "vhp_recipe_lines", has_master: "vhp_master_items" }];
        }
        if (sql.includes("to_regclass('public.sheet_hk_deleted_items')")) {
          return [{ has_deleted_tbl: "sheet_hk_deleted_items" }];
        }
        if (sql.includes("date_trunc('month', sale_date)::date::text AS period_month")) {
          // Ada bulan terkunci Nov 2026 & bulan terbuka Des 2026 -> hanya Des 2026 yang boleh dihitung ulang!
          return [
            { period_month: "2026-11-01", min_date: "2026-11-01", max_date: "2026-11-30" },
            { period_month: "2026-12-01", min_date: "2026-12-01", max_date: "2026-12-08" },
          ];
        }
        if (sql.includes("FROM public.vhp_pos_daily_sales_audit") && sql.includes("sale_date::text AS sale_date")) {
          recalcAuditDates.push(`${String(values[1] ?? "")}..${String(values[2] ?? "")}`);
          return [
            {
              sale_date: "2026-12-08",
              dept_no: 4,
              outlet_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              qty_sold: "2",
              qty_cancelled: "0",
              sales_amount: "160000",
              is_complimentary_or_zero: false,
            },
          ];
        }
        if (sql.includes("FROM public.vhp_pos_articles")) {
          return [
            {
              dept_no: 4,
              dept_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              subgroup_no: 35,
              subgroup_name: "PIZZA",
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
              vk_preis: "60000",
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
          return [{ recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" }];
        }
        if (sql.includes("cost_basis_param_1024")) return [{ param_1024: "0" }];
        if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
          return [{ input_mode: "web" }];
        }
        if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT id::text AS id")) {
          return [{ id: "existing-item" }];
        }
        if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
          return [{ id: "11111111-1111-4111-8111-111111111111" }];
        }
        return [];
      };

      const executeRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("pg_advisory_xact_lock")) {
          locks.push(String(values[0] ?? ""));
        } else if (sql.includes("UPDATE public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-journal'")) {
          updatedPosJournalSummary = JSON.parse(String(values[0] ?? "{}")) as Record<string, unknown>;
        }
        return 1;
      };

      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-08",
        business_date: "2026-12-09",
        fetched_at: "2026-12-09T03:00:00Z",
        streams: {
          pos_recipes: {
            business_date: "2026-12-09",
            cost_basis_param_1024: 0,
            departments: [{ dept_no: 4, name: "Sunset Grill" }],
            pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PIZZA" }],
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
                batch_cost_vhp: 6000,
                unit_cost_vhp: 6000,
                created_date: null,
                modified_date: null,
              },
            ],
            recipe_lines: [[103072, "1100013", 100, false, 0]],
          },
        },
      });

      const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.posAuditMutated).toBe(true);
      expect(res.counts.posAuditRows).toBe(1);
      expect(recalcAuditDates).toEqual(["2026-12-01..2026-12-08"]);
      // vhp_pos_audit wajib diambil SEBELUM sheet_sync:*
      const posLockIdx = locks.findIndex((k) => k === `vhp_pos_audit:${PROP_ID}`);
      const sheetLockIdx = locks.findIndex((k) => k.startsWith("sheet_sync:"));
      expect(posLockIdx).toBeGreaterThanOrEqual(0);
      expect(sheetLockIdx).toBeGreaterThan(posLockIdx);
      // pos_audit_hash pada pos-journal wajib diperbarui dari stale-old-hash ke hash baru
      expect(updatedPosJournalSummary).not.toBeNull();
      const syncedSummary = updatedPosJournalSummary as Record<string, unknown> | null;
      expect(syncedSummary?.pos_audit_hash).not.toBe("stale-old-hash");
    } finally {
      if (prevAuto === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
    }
  });

  it("catalogMutated: hitung ulang otomatis pasca-update resep langsung menghapus peringatan obsolete_recipe_ingredient yang sudah dibereskan & mengosongkan alerts_hash", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    delete process.env.VHP_POS_AUTO_POST_OUT;
    try {
      const deletedAlertIds: string[] = [];
      let clearedAuditSummary: Record<string, unknown> | null = null;
      const syncRows = new Map<string, Record<string, unknown>>([
        ["inventory-audit", { version: 2, status: "ok", summary: { alerts_hash: "old-alert-hash", alerts_count: 72 } }],
      ]);

      const queryRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-recipes'")) return [];
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-audit'") && sql.includes("FOR UPDATE")) {
          const row = syncRows.get("inventory-audit");
          return row ? [row] : [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-journal'") && sql.includes("FOR UPDATE")) {
          return [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
          const s = String(values[1] ?? "");
          const row = syncRows.get(s);
          return row ? [row] : [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) return [];
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
          const s = String(values[values.length - 2] ?? "");
          const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
          syncRows.set(s, { version: nextVer, status: "ok", summary: JSON.parse(String(values[6] ?? "{}")) });
          return [{ version: nextVer }];
        }
        if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
          return [{ has_audit: "ok", has_cons: "ok", has_art: "ok", has_rez: "ok", has_lin: "ok", has_master: "ok" }];
        }
        if (sql.includes("to_regclass('public.vhp_pos_articles')")) {
          return [{ has_art: "ok", has_rez: "ok", has_lin: "ok", has_master: "ok" }];
        }
        if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
          return [{ has_alerts: "vhp_inventory_audit_alerts" }];
        }
        if (sql.includes("to_regclass('public.vhp_cloud_sync_state')")) {
          return [{ has_sync: "vhp_cloud_sync_state" }];
        }
        if (sql.includes("to_regclass('public.sheet_hk_deleted_items')")) {
          return [{ has_deleted_tbl: "sheet_hk_deleted_items" }];
        }
        if (sql.includes("date_trunc('month', sale_date)::date::text AS period_month")) {
          return [{ period_month: "2026-12-01", min_date: "2026-12-01", max_date: "2026-12-08" }];
        }
        if (sql.includes("FROM public.vhp_pos_daily_sales_audit") && sql.includes("sale_date::text AS sale_date")) {
          return [
            {
              sale_date: "2026-12-08",
              dept_no: 4,
              outlet_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              qty_sold: "2",
              qty_cancelled: "0",
              sales_amount: "160000",
              is_complimentary_or_zero: false,
            },
          ];
        }
        if (sql.includes("FROM public.vhp_pos_articles")) {
          return [
            {
              dept_no: 4,
              dept_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              subgroup_no: 35,
              subgroup_name: "PIZZA",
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
              vk_preis: "60000",
              ek_aktuell: "58000",
            },
          ];
        }
        if (sql.includes("FROM public.vhp_recipes")) {
          return [{ recipe_no: 103072, recipe_name: "BBQ CHICKEN PIZZA", category_no: 103, portion: 1, raw_portion: 1, batch_cost_vhp: "6000", unit_cost_vhp: "6000" }];
        }
        if (sql.includes("FROM public.vhp_recipe_lines")) {
          // Resep sudah diperbarui ke bahan aktif 1100013 (tidak lagi pakai 1104047 xxx Tahu Putih)
          return [{ recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" }];
        }
        if (sql.includes("cost_basis_param_1024")) return [{ param_1024: "0" }];
        if (sql.includes("FROM public.vhp_inventory_audit_alerts") && sql.includes("period_month = ANY")) {
          return [{ period_month: "2026-12-01", item_code: "1104047" }];
        }
        if (sql.includes("FROM public.vhp_inventory_audit_alerts") && sql.includes("id::text AS id")) {
          return [
            {
              id: "obs-old-tahu",
              item_code: "1104047",
              item_name: "xxx Tahu Putih",
              sheet_qty: "5.0000",
              details: { unit: "Pcs", outlets: ["Sunset Grill"], target_stores: ["sg_food"], total_cogs_preview: 25000 },
            },
          ];
        }
        if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("GROUP BY item_code")) {
          return [
            {
              item_code: "1100013",
              item_name: "Dada Ayam Fillet",
              unit: "Kg",
              target_store: "sg_food",
              outlet_name: "Sunset Grill",
              qty_consumed: "0.2",
              total_cogs: "12000",
            },
          ];
        }
        if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) return [{ input_mode: "web" }];
        if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT item_code")) return [{ item_code: "1100013" }];
        if (sql.includes("INSERT INTO public.sheet_hk_movements")) return [{ id: "11111111-1111-4111-8111-111111111111" }];
        return [];
      };

      const executeRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("DELETE FROM public.vhp_inventory_audit_alerts")) {
          const arg = values[1];
          if (Array.isArray(arg)) {
            deletedAlertIds.push(...arg.map(String));
          } else {
            deletedAlertIds.push(String(values[0] ?? ""));
          }
        } else if (sql.includes("UPDATE public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-audit'")) {
          clearedAuditSummary = JSON.parse(String(values[0] ?? "{}")) as Record<string, unknown>;
        }
        return 1;
      };

      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-08",
        business_date: "2026-12-09",
        fetched_at: "2026-12-09T03:00:00Z",
        streams: {
          pos_recipes: {
            business_date: "2026-12-09",
            cost_basis_param_1024: 0,
            departments: [{ dept_no: 4, name: "Sunset Grill" }],
            pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PIZZA" }],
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
                batch_cost_vhp: 6000,
                unit_cost_vhp: 6000,
                created_date: null,
                modified_date: null,
              },
            ],
            recipe_lines: [[103072, "1100013", 100, false, 0]],
          },
        },
      });

      const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.posAuditMutated).toBe(true);
      expect(res.counts.posOutPosted).toBe(1);
      expect(deletedAlertIds).toEqual(["obs-old-tahu"]);
      expect(clearedAuditSummary).not.toBeNull();
      expect((clearedAuditSummary as Record<string, unknown> | null)?.alerts_hash).toBeUndefined();
    } finally {
      if (prevAuto === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
    }
  });

  it("inventory-audit stream: mengganti peringatan secara atomik per (property_id, period_month) dan idempoten saat alert tidak berubah", async () => {
    let deleteCount = 0;
    let insertCount = 0;
    let deletedAuditAlertMonth: string | null = null;
    let insertedAlertsSql = "";
    const syncRows = new Map<string, Record<string, unknown>>();

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-audit'")) {
        const row = syncRows.get("inventory-audit");
        return row ? [row] : [];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
        const row = syncRows.get("all");
        return row ? [row] : [];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
        const s = String(values[1] ?? "");
        const row = syncRows.get(s);
        return row ? [row] : [];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        const s = String(values[values.length - 2] ?? "");
        const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
        syncRows.set(s, {
          version: nextVer,
          status: String(values[0] ?? "ok"),
          business_date: String(values[1] ?? ""),
          period_start: String(values[2] ?? ""),
          period_end: String(values[3] ?? ""),
          content_hash: String(values[4] ?? ""),
          summary: JSON.parse(String(values[6] ?? "{}")),
          error: null,
        });
        return [{ version: nextVer }];
      }
      if (sql.includes("INSERT INTO public.vhp_cloud_sync_state")) {
        return [];
      }
      if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
        return [
          {
            has_alerts: "vhp_inventory_audit_alerts",
            has_items: "sheet_hk_items",
            has_months: "sheet_hk_months",
            has_master: "vhp_master_items",
            has_cons: "vhp_pos_daily_consumption",
          },
        ];
      }
      if (sql.includes("to_regclass('public.vhp_stores')")) return [{ has_tbl: null }];
      if (sql.includes("SELECT store") && sql.includes("FROM public.sheet_hk_months")) {
        return [{ store: "main" }];
      }
      if (sql.includes("FROM public.sheet_hk_items")) {
        return [
          {
            store: "main",
            item_code: "1100001",
            item_name: "Ayam Fillet",
            unit: "Kg",
            stock_awal: "10",
            total_in: "0",
            total_transfer_in: "0",
            total_out: "0",
            total_transfer_out: "0",
            stock_akhir: "10",
          },
        ];
      }
      if (sql.includes("FROM public.sheet_hk_movements") && sql.includes("movement_kind = 'out_vhp'")) {
        return [];
      }
      if (sql.includes("FROM public.vhp_master_items")) {
        return [{ item_code: "1100001", item_name: "Ayam Fillet", unit: "Kg" }];
      }
      if (sql.includes("FROM public.vhp_pos_daily_consumption")) {
        return [];
      }
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("INSERT INTO public.vhp_cloud_sync_state")) {
        const s = sql.includes("'all'") ? "all" : String(values[1] ?? "");
        const summaryArg = sql.includes("'all'") ? values[7] : values[9];
        const hashArg = sql.includes("'all'") ? values[5] : values[7];
        const statusArg = sql.includes("'all'") ? values[1] : values[3];
        const bdateArg = sql.includes("'all'") ? values[2] : values[4];
        const pStartArg = sql.includes("'all'") ? values[3] : values[5];
        const pEndArg = sql.includes("'all'") ? values[4] : values[6];
        syncRows.set(s, {
          version: 1,
          status: String(statusArg ?? "ok"),
          business_date: String(bdateArg ?? ""),
          period_start: String(pStartArg ?? ""),
          period_end: String(pEndArg ?? ""),
          content_hash: String(hashArg ?? ""),
          summary: typeof summaryArg === "string" ? JSON.parse(summaryArg) : {},
          error: null,
        });
      } else if (sql.includes("DELETE FROM public.vhp_inventory_audit_alerts")) {
        deleteCount += 1;
        deletedAuditAlertMonth = String(values[1] ?? "").slice(0, 10);
      } else if (sql.includes("INSERT INTO public.vhp_inventory_audit_alerts")) {
        insertCount += 1;
        insertedAlertsSql = JSON.stringify(values);
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    const auditStream = {
      business_date: "2026-12-09",
      period_month: "2026-12-01",
      full_vhp_snapshot: true,
      balances: [
        {
          store_no: "01",
          item_code: "1100001",
          opening_qty: 15, // beda 5 dengan sheet (10)
          in_qty: 0,
          out_qty: 0,
          actual_qty: 15,
          receiving_in_qty: 0,
          transfer_in_qty: 0,
          transfer_out_qty: 0,
        },
      ],
    };
    expect(computeInventoryAuditContentHash(auditStream)).toBe(
      computeInventoryAuditContentHash({
        ...auditStream,
        balances: [...auditStream.balances],
      }),
    );
    expect(computeInventoryAuditContentHash(auditStream)).not.toBe(
      computeInventoryAuditContentHash({ ...auditStream, business_date: "2026-12-10" }),
    );

    const payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T03:30:00Z",
      streams: { inventory_audit: auditStream },
    });

    const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.inventoryAuditMutated).toBe(true);
    expect(res.counts.auditAlertsCount).toBe(2); // opening_mismatch + balance_drift
    expect(deletedAuditAlertMonth).toBe("2026-12-01");
    expect(insertedAlertsSql).toContain("opening_mismatch");
    expect(insertedAlertsSql).toContain("balance_drift");
    expect(deleteCount).toBe(1);
    expect(insertCount).toBe(1);

    // Run 2: Alert identik di tanggal & bulan yang sama -> tidak DELETE/INSERT ulang (idempotentHit=true, inventoryAuditMutated=false)
    const res2 = await ingestVhpCloudPayload(payload, PROP_ID, client);
    expect(res2.ok).toBe(true);
    if (!res2.ok) return;
    expect(res2.inventoryAuditMutated).toBe(false);
    expect(res2.idempotentHit).toBe(true);
    expect(deleteCount).toBe(1);
    expect(insertCount).toBe(1);
  });

  it("inventory-audit stream langsung menyelaraskan out_vhp (mencabut kode lama + hapus baris hantu 0-stok, dan memposting bahan valid yang baru aktif/restock)", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    delete process.env.VHP_POS_AUTO_POST_OUT;
    try {
      const revokedMovementIds: string[] = [];
      let ghostItemCleanupCalled = false;
      const postedItemCodes: string[] = [];
      const recalcStores: string[] = [];
      let reconciledOnce = false;
      const syncRows = new Map<string, Record<string, unknown>>();

      const queryRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-audit'")) {
          const row = syncRows.get("inventory-audit");
          return row ? [row] : [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
          const row = syncRows.get("all");
          return row ? [row] : [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
          const s = String(values[1] ?? "");
          const row = syncRows.get(s);
          return row ? [row] : [];
        }
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
          const s = String(values[values.length - 2] ?? "");
          const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
          syncRows.set(s, {
            version: nextVer,
            status: String(values[0] ?? "ok"),
            business_date: String(values[1] ?? ""),
            period_start: String(values[2] ?? ""),
            period_end: String(values[3] ?? ""),
            content_hash: String(values[4] ?? ""),
            summary: JSON.parse(String(values[6] ?? "{}")),
            error: null,
          });
          return [{ version: nextVer }];
        }
        if (sql.includes("INSERT INTO public.vhp_cloud_sync_state")) return [];
        if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
          return [
            {
              has_alerts: "vhp_inventory_audit_alerts",
              has_items: "sheet_hk_items",
              has_months: "sheet_hk_months",
              has_master: "vhp_master_items",
              has_cons: "vhp_pos_daily_consumption",
            },
          ];
        }
        if (sql.includes("to_regclass('public.sheet_hk_deleted_items')")) {
          return [{ has_deleted_tbl: "sheet_hk_deleted_items", has_transfers_tbl: "sheet_stock_transfers" }];
        }
        if (sql.includes("SELECT store") && sql.includes("FROM public.sheet_hk_months")) return [{ store: "sg_food" }];
        if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT item_code")) {
          return [{ item_code: "1100013" }];
        }
        if (sql.includes("FROM public.sheet_hk_items")) return [];
        if (sql.includes("FROM public.sheet_hk_movements") && sql.includes("movement_kind = 'out_vhp'")) return [];
        if (sql.includes("FROM public.vhp_master_items")) {
          return [
            { item_code: "1100013", item_name: "Dada Ayam Fillet", unit: "Kg" },
            { item_code: "1104047", item_name: "xxx Tahu Putih", unit: "Pcs" },
          ];
        }
        if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("GROUP BY item_code")) {
          return [
            {
              item_code: "1100013",
              item_name: "Dada Ayam Fillet",
              unit: "Kg",
              target_store: "sg_food",
              outlet_name: "Sunset Grill",
              qty_consumed: "0.5",
              total_cogs: "30000",
              menu_breakdowns: [[{ artNo: 1430, itemName: "BBQ Chicken Pizza", recipeNo: 103072, qtySold: 2, qtyConsumed: 0.5, cogs: 30000 }]],
            },
            {
              item_code: "1104047",
              item_name: "xxx Tahu Putih",
              unit: "Pcs",
              target_store: "sg_food",
              outlet_name: "Sunset Grill",
              qty_consumed: "2",
              total_cogs: "10000",
              menu_breakdowns: [[{ artNo: 1450, itemName: "Tahu Goreng", recipeNo: 103099, qtySold: 2, qtyConsumed: 2, cogs: 10000 }]],
            },
          ];
        }
        if (sql.includes("CASE WHEN c.posted_movement_id IS NOT NULL THEN 'revoke' ELSE 'post' END")) {
          if (reconciledOnce) return [];
          reconciledOnce = true;
          return [
            {
              action: "revoke",
              id: "cons-obs-1",
              sale_date: "2026-12-08",
              period_month: "2026-12-01",
              dept_no: 4,
              outlet_name: "Sunset Grill",
              target_store: "sg_food",
              item_code: "1104047",
              item_name: "xxx Tahu Putih",
              unit: "Pcs",
              content_snapshot: "1",
              qty_consumed: "2",
              unit_cost_snapshot: "5000",
              menu_breakdown: [{ artNo: 1450, itemName: "Tahu Goreng", recipeNo: 103099, qtySold: 2, qtyConsumed: 2, cogs: 10000 }],
              posted_movement_id: "00000000-0000-4000-8000-000000000099",
              source_hash: "hash-obs-1",
            },
            {
              action: "post",
              id: "cons-valid-1",
              sale_date: "2026-12-08",
              period_month: "2026-12-01",
              dept_no: 4,
              outlet_name: "Sunset Grill",
              target_store: "sg_food",
              item_code: "1100013",
              item_name: "Dada Ayam Fillet",
              unit: "Kg",
              content_snapshot: "1000",
              qty_consumed: "0.5",
              unit_cost_snapshot: "60000",
              menu_breakdown: [{ artNo: 1430, itemName: "BBQ Chicken Pizza", recipeNo: 103072, qtySold: 2, qtyConsumed: 0.5, cogs: 30000 }],
              posted_movement_id: null,
              source_hash: "hash-valid-1",
            },
          ];
        }
        if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
          const joined = values[0] as { values?: unknown[] } | undefined;
          const flatVals = Array.isArray(joined?.values) ? joined.values : values;
          for (let i = 4; i < flatVals.length; i += 10) {
            postedItemCodes.push(String(flatVals[i] ?? ""));
          }
          return [{ id: "00000000-0000-4000-8000-000000000077", vhp_source_hash: "hash-valid-1" }];
        }
        return [];
      };

      const executeRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("INSERT INTO public.vhp_cloud_sync_state")) {
          const s = sql.includes("'all'") ? "all" : String(values[1] ?? "");
          const summaryArg = sql.includes("'all'") ? values[7] : values[9];
          const hashArg = sql.includes("'all'") ? values[5] : values[7];
          const statusArg = sql.includes("'all'") ? values[1] : values[3];
          const bdateArg = sql.includes("'all'") ? values[2] : values[4];
          const pStartArg = sql.includes("'all'") ? values[3] : values[5];
          const pEndArg = sql.includes("'all'") ? values[4] : values[6];
          syncRows.set(s, {
            version: 1,
            status: String(statusArg ?? "ok"),
            business_date: String(bdateArg ?? ""),
            period_start: String(pStartArg ?? ""),
            period_end: String(pEndArg ?? ""),
            content_hash: String(hashArg ?? ""),
            summary: typeof summaryArg === "string" ? JSON.parse(summaryArg) : {},
            error: null,
          });
        } else if (sql.includes("DELETE FROM public.sheet_hk_movements")) {
          const arg = values[0];
          if (Array.isArray(arg)) revokedMovementIds.push(...arg.map(String));
        } else if (sql.includes("DELETE FROM public.sheet_hk_items")) {
          ghostItemCleanupCalled = true;
        } else if (sql.includes("recalc_web_stock_month")) {
          recalcStores.push(String(values[1] ?? ""));
        }
        return 1;
      };

      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-08",
        business_date: "2026-12-09",
        fetched_at: "2026-12-09T03:30:00Z",
        streams: {
          inventory_audit: {
            business_date: "2026-12-09",
            period_month: "2026-12-01",
            full_vhp_snapshot: true,
            balances: [
              {
                store_no: "29",
                item_code: "1100013",
                opening_qty: 5,
                in_qty: 0,
                out_qty: 0,
                actual_qty: 5,
              },
            ],
          },
        },
      });

      const run1 = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(run1.ok).toBe(true);
      if (!run1.ok) return;
      expect(run1.warnings).toEqual([]);
      expect(run1.posAuditMutated).toBe(true);
      expect(run1.counts.posOutPosted).toBe(1);
      expect(run1.counts.posOutDeleted).toBe(1);
      expect(revokedMovementIds).toEqual(["00000000-0000-4000-8000-000000000099"]);
      expect(ghostItemCleanupCalled).toBe(true);
      expect(postedItemCodes).toEqual(["1100013"]);
      expect(recalcStores).toEqual(["sg_food"]);

      // Run 2: sudah selaras -> 0 mutasi, idempotentHit=true
      const run2 = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(run2.ok).toBe(true);
      if (!run2.ok) return;
      expect(run2.idempotentHit).toBe(true);
      expect(run2.posAuditMutated).toBe(false);
    } finally {
      if (prevAuto === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
    }
  });

  it("POST gabungan pos_recipes (diperbarui) + pos_journal (mencakup seluruh bulan) tetap menghapus peringatan obsolete_recipe_ingredient yang selesai dibereskan", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    delete process.env.VHP_POS_AUTO_POST_OUT;
    try {
      const deletedAlertIds: string[] = [];
      const syncRows = new Map<string, Record<string, unknown>>([
        ["pos-recipes", { summary: { stream_hash: "old-hash" } }],
        ["inventory-audit", { summary: { alerts_hash: "old-alerts-hash", alerts_count: 1 } }],
      ]);

      const queryRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
          return [{ has_audit: "ok", has_cons: "ok", has_art: "ok", has_rez: "ok", has_lin: "ok", has_master: "ok" }];
        }
        if (sql.includes("to_regclass('public.vhp_pos_articles')")) {
          return [{ has_art: "ok", has_rez: "ok", has_lin: "ok", has_master: "ok" }];
        }
        if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
          return [{ has_alerts: "vhp_inventory_audit_alerts", has_sync: "vhp_cloud_sync_state" }];
        }
        if (sql.includes("to_regclass('public.sheet_hk_deleted_items')")) {
          return [{ has_deleted_tbl: "sheet_hk_deleted_items", has_transfers_tbl: "sheet_stock_transfers" }];
        }
        if (sql.includes("to_regclass('public.vhp_cloud_sync_state')")) {
          return [{ has_sync: "vhp_cloud_sync_state" }];
        }
        if (sql.includes("SELECT summary ->> 'stream_hash'")) {
          return [{ prev_hash: "old-hash" }];
        }
        if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("INNER JOIN public.sheet_hk_months")) {
          return [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-audit'") && sql.includes("FOR UPDATE")) {
          return [{ summary: syncRows.get("inventory-audit")?.summary ?? null }];
        }
        if (sql.includes("FROM public.vhp_pos_daily_sales_audit") && sql.includes("date_trunc('month'")) {
          // Bulan 2026-12-01 tercakup penuh oleh pos_journal (2026-12-01..2026-12-08) -> recalculateOpenMonthsAfterCatalogUpdateTx akan melewatinya!
          return [{ period_month: "2026-12-01", min_date: "2026-12-08", max_date: "2026-12-08" }];
        }
        if (sql.includes("FROM public.vhp_pos_articles")) {
          return [
            {
              dept_no: 4,
              dept_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              subgroup_no: 35,
              subgroup_name: "PIZZA",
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
              vk_preis: "60000",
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
          return [{ recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" }];
        }
        if (sql.includes("cost_basis_param_1024")) return [{ param_1024: "0" }];
        if (sql.includes("FROM public.vhp_inventory_audit_alerts") && sql.includes("period_month = ANY")) {
          return [{ period_month: "2026-12-01", item_code: "1104047" }];
        }
        if (sql.includes("FROM public.vhp_inventory_audit_alerts") && sql.includes("id::text AS id")) {
          return [
            {
              id: "alert-obs-combined-1",
              item_code: "1104047",
              item_name: "xxx Tahu Putih",
              sheet_qty: "5",
              details: { unit: "Pcs", outlets: ["Sunset Grill"], target_stores: ["sg_food"], total_cogs_preview: 25000 },
            },
          ];
        }
        if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("GROUP BY item_code")) {
          return [
            {
              item_code: "1100013",
              item_name: "Dada Ayam Fillet",
              unit: "Kg",
              target_store: "sg_food",
              outlet_name: "Sunset Grill",
              qty_consumed: "0.2",
              total_cogs: "12000",
            },
          ];
        }
        if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) return [{ input_mode: "web" }];
        if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT item_code")) return [{ item_code: "1100013" }];
        if (sql.includes("INSERT INTO public.sheet_hk_movements")) return [{ id: "11111111-1111-4111-8111-111111111111" }];
        if (sql.includes("INSERT INTO public.weekly_meetings")) return [{ id: "22222222-2222-4222-8222-222222222222" }];
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) return [{ version: 2 }];
        return [];
      };

      const executeRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("DELETE FROM public.vhp_inventory_audit_alerts")) {
          const arg = values[1];
          if (Array.isArray(arg)) deletedAlertIds.push(...arg.map(String));
        }
        return 1;
      };

      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-08",
        business_date: "2026-12-09",
        fetched_at: "2026-12-09T03:00:00Z",
        streams: {
          pos_recipes: {
            business_date: "2026-12-09",
            cost_basis_param_1024: 0,
            departments: [{ dept_no: 4, name: "Sunset Grill" }],
            pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PIZZA" }],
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
                batch_cost_vhp: 6000,
                unit_cost_vhp: 6000,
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

      const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.warnings).toEqual([]);
      // Meskipun recalculateOpenMonthsAfterCatalogUpdateTx melewati bulan karena sudah dicakup pos_journal,
      // processPosSalesAuditAndConsumption WAJIB tetap menghapus peringatan kode lama 1104047!
      expect(deletedAlertIds).toEqual(["alert-obs-combined-1"]);
    } finally {
      if (prevAuto === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
    }
  });

  it("pre-lock sheet_sync:* lintas receiving + inventory_transfers berjalan alfabetis ketat SEBELUM mutasi main agar bebas deadlock AB/BA", async () => {
    const lockEvents: string[] = [];
    const syncRows = new Map<string, Record<string, unknown>>();

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
        const s = String(values[1] ?? "");
        const row = syncRows.get(s);
        return row ? [row] : [];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
        const row = syncRows.get("all");
        return row ? [row] : [];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        const s = String(values[values.length - 2] ?? "");
        const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
        syncRows.set(s, { version: nextVer, status: "ok", summary: JSON.parse(String(values[6] ?? "{}")) });
        return [{ version: nextVer }];
      }
      if (sql.includes("idx_sheet_hk_movements_vhp_hash")) {
        return [
          {
            mov_col_count: 5,
            item_col_count: 2,
            has_items: "sheet_hk_items",
            has_months: "sheet_hk_months",
            has_hash_idx: "idx_sheet_hk_movements_vhp_hash",
            has_recalc_fn: "recalc_web_stock_month",
            has_audit_fn: "_append_sheet_audit_log",
            has_deleted_tbl: "sheet_hk_deleted_items",
            has_master_tbl: "vhp_master_items",
          },
        ];
      }
      if (sql.includes("idx_sheet_stock_transfers_vhp_hash")) {
        return [
          {
            tr_col_count: 2,
            has_hash_idx: "idx_sheet_stock_transfers_vhp_hash",
            has_items: "sheet_hk_items",
            has_months: "sheet_hk_months",
            has_recalc_fn: "recalc_web_stock_month",
            has_audit_fn: "_append_sheet_audit_log",
            has_deleted_tbl: "sheet_hk_deleted_items",
            has_master_tbl: "vhp_master_items",
          },
        ];
      }
      if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
        return [{ input_mode: "web" }];
      }
      if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT id::text AS id")) {
        return [{ id: "existing-item" }];
      }
      if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
        return [{ id: "mov-1" }];
      }
      if (sql.includes("INSERT INTO public.sheet_stock_transfers")) {
        return [{ id: "tr-1" }];
      }
      if (sql.includes("INSERT INTO public.weekly_meetings")) {
        return [{ id: "33333333-3333-4333-8333-333333333333" }];
      }
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("WITH ordered AS MATERIALIZED") && sql.includes("pg_advisory_xact_lock")) {
        const storesArr = Array.isArray(values[0]) ? (values[0] as string[]) : [];
        lockEvents.push(`prelock:${storesArr.join(",")}`);
      } else if (sql.includes("pg_advisory_xact_lock")) {
        lockEvents.push(`lock:${String(values[0] ?? "")}`);
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    const payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T03:00:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-09",
          items: [
            {
              receive_date: "2026-12-09",
              store_no: "01",
              art_no: "1100001",
              description: "Ayam Fillet",
              unit: "Kg",
              qty: 5,
              value: 250_000,
              supplier_name: "PT Segar",
              qty_is_physical: true,
            },
          ],
          summary: { full_period_covered: true },
        },
        inventory_transfers: {
          date_from: "2026-12-01",
          date_to: "2026-12-09",
          full_period_covered: true,
          items: [
            {
              transfer_date: "2026-12-09",
              doc_no: "T261209010",
              from_store_no: "01",
              to_store_no: "05",
              item_code: "3304051",
              qty: 2,
              amount: 20_000,
              unit_price: 10_000,
            },
          ],
        },
      },
    });

    const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
    expect(res.ok).toBe(true);
    // Pre-lock alfabetis wajib dijalankan PALING PERTAMA sebelum receiving mengunci 'main' dan transfers mengunci 'hk'
    expect(lockEvents[0]?.startsWith("prelock:")).toBe(true);
    const prelocked = lockEvents[0].replace("prelock:", "").split(",");
    const sortedCopy = [...prelocked].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(prelocked).toEqual(sortedCopy);
    expect(prelocked.indexOf("hk")).toBeLessThan(prelocked.indexOf("main"));
  });

  it("catalogMutated bersama pos_journal parsial (1 hari) tetap menghitung ulang tanggal awal bulan terbuka yang tersimpan", async () => {
    const deletedAuditSpans: string[] = [];
    const syncRows = new Map<string, Record<string, unknown>>();

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
        const s = String(values[1] ?? "");
        const row = syncRows.get(s);
        return row ? [row] : [];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
        const row = syncRows.get("all");
        return row ? [row] : [];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        const s = String(values[values.length - 2] ?? "");
        const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
        syncRows.set(s, { version: nextVer, status: "ok", summary: JSON.parse(String(values[6] ?? "{}")) });
        return [{ version: nextVer }];
      }
      if (sql.includes("to_regclass('public.vhp_pos_articles')") && !sql.includes("vhp_pos_daily_sales_audit")) {
        return [{ has_art: "vhp_pos_articles", has_rez: "vhp_recipes", has_lin: "vhp_recipe_lines", has_master: "vhp_master_items" }];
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
      if (sql.includes("FROM public.vhp_master_items")) {
        return [
          {
            item_code: "1100013",
            item_name: "Tepung Pizza",
            main_group_no: 1,
            subgroup_no: 11,
            unit: "Kg",
            content: "1000",
            vk_preis: "30000",
            ek_aktuell: "30000",
          },
        ];
      }
      if (sql.includes("FROM public.vhp_pos_articles")) {
        return [
          {
            dept_no: 4,
            dept_name: "Sunset Grill",
            art_no: 1430,
            item_name: "BBQ Chicken Pizza",
            subgroup_no: 35,
            subgroup_name: "PIZZA",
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
        return [{ recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" }];
      }
      if (sql.includes("GROUP BY date_trunc('month', sale_date)")) {
        // Bulan terbuka Des punya data tersimpan dari 1 Des s.d. 9 Des (lebih luas dari pos_journal 9 Des saja!)
        return [{ period_month: "2026-12-01", min_date: "2026-12-01", max_date: "2026-12-09" }];
      }
      if (sql.includes("FROM public.vhp_pos_daily_sales_audit") && sql.includes("ORDER BY sale_date ASC")) {
        return [
          {
            sale_date: "2026-12-01",
            dept_no: 4,
            outlet_name: "Sunset Grill",
            art_no: 1430,
            item_name: "BBQ Chicken Pizza",
            qty_sold: "2",
            qty_cancelled: "0",
            sales_amount: "160000",
            is_complimentary_or_zero: false,
          },
          {
            sale_date: "2026-12-09",
            dept_no: 4,
            outlet_name: "Sunset Grill",
            art_no: 1430,
            item_name: "BBQ Chicken Pizza",
            qty_sold: "1",
            qty_cancelled: "0",
            sales_amount: "80000",
            is_complimentary_or_zero: false,
          },
        ];
      }
      if (sql.includes("INSERT INTO public.weekly_meetings")) {
        return [{ id: "44444444-4444-4444-8444-444444444444" }];
      }
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("DELETE FROM public.vhp_pos_daily_sales_audit")) {
        deletedAuditSpans.push(`${String(values[1] ?? "").slice(0, 10)}..${String(values[2] ?? "").slice(0, 10)}`);
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    const payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-09",
      period_end: "2026-12-09",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T05:00:00Z",
      streams: {
        pos_recipes: {
          cost_basis_param_1024: 0,
          departments: [{ dept_no: 4, name: "Sunset Grill" }],
          pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PIZZA" }],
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
              batch_cost_vhp: 6000,
              unit_cost_vhp: 6000,
              created_date: null,
              modified_date: null,
            },
          ],
          recipe_lines: [[103072, "1100013", 100, false, 0]],
        },
        pos_journal: {
          date_from: "2026-12-09",
          date_to: "2026-12-09",
          items: [
            {
              tx_date: "2026-12-09",
              dept_no: 4,
              department: "Sunset Grill",
              art_no: "1430",
              qty: 1,
              description: "BBQ Chicken Pizza",
              amount: 80_000,
            },
          ],
          cancellations: [],
        },
      },
    });

    const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.posAuditMutated).toBe(true);
    // Pertama pos_journal memproses 2026-12-09..2026-12-09, lalu catalogMutated juga menghitung ulang 2026-12-01..2026-12-09!
    expect(deletedAuditSpans).toEqual(["2026-12-09..2026-12-09", "2026-12-01..2026-12-09"]);
  });

  it("inventory_master non-resep tetap memutasi katalog (Tambah Barang) tanpa memicu hitung ulang POS, sedangkan bahan terpakai resep tetap memicu recalc", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "0";
    try {
      const runCase = async (usedInRecipe: boolean) => {
        const executedSql: string[] = [];
        const queriedSql: string[] = [];
        const syncRows = new Map<string, Record<string, unknown>>([
          [
            "inventory-master",
            {
              version: 1,
              status: "ok",
              summary: { stream_hash: "old-master-hash", cost_basis_param_1024: 0 },
            },
          ],
        ]);

        const queryRaw = async (...args: unknown[]) => {
          const { sql, values } = extractSql(args);
          queriedSql.push(sql);
          if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
            const s = String(values[1] ?? "");
            const row = syncRows.get(s);
            return row ? [row] : [];
          }
          if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-master'")) {
            return [{ prev_hash: "old-master-hash", prev_param_1024: "0" }];
          }
          if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
            return [];
          }
          if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
            return [{ version: 2 }];
          }
          if (sql.includes("to_regclass('public.vhp_stores')")) {
            return [{ has_stores: "vhp_stores", has_items: "vhp_master_items" }];
          }
          if (sql.includes("INSERT INTO public.vhp_master_items")) {
            return [{ item_code: usedInRecipe ? "1100013" : "9900001" }];
          }
          if (sql.includes("to_regclass('public.vhp_recipe_lines')") && !sql.includes("vhp_pos_daily_sales_audit")) {
            return [{ has_lin: "vhp_recipe_lines", has_cons: "vhp_pos_daily_consumption" }];
          }
          if (sql.includes("FROM public.vhp_recipe_lines rl") && sql.includes("AS hit")) {
            return [{ hit: usedInRecipe }];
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
          if (sql.includes("GROUP BY date_trunc('month', sale_date)")) {
            return [{ period_month: "2026-12-01", min_date: "2026-12-09", max_date: "2026-12-09" }];
          }
          if (sql.includes("FROM public.vhp_pos_articles")) {
            return [
              {
                dept_no: 4,
                dept_name: "Sunset Grill",
                art_no: 1430,
                item_name: "BBQ Chicken Pizza",
                subgroup_no: 35,
                subgroup_name: "PIZZA",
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
                item_name: "Tepung Pizza",
                main_group_no: 1,
                subgroup_no: 11,
                unit: "Kg",
                content: "1000",
                vk_preis: "35000",
                ek_aktuell: "35000",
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
                batch_cost_vhp: "7000",
                unit_cost_vhp: "7000",
              },
            ];
          }
          if (sql.includes("FROM public.vhp_recipe_lines")) {
            return [{ recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" }];
          }
          if (sql.includes("FROM public.vhp_pos_daily_sales_audit") && sql.includes("ORDER BY sale_date ASC")) {
            return [
              {
                sale_date: "2026-12-09",
                dept_no: 4,
                outlet_name: "Sunset Grill",
                art_no: 1430,
                item_name: "BBQ Chicken Pizza",
                qty_sold: "1",
                qty_cancelled: "0",
                sales_amount: "80000",
                is_complimentary_or_zero: false,
              },
            ];
          }
          return [];
        };

        const executeRaw = async (...args: unknown[]) => {
          const { sql } = extractSql(args);
          executedSql.push(sql);
          return 0;
        };

        const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
        const client = {
          ...tx,
          $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
        } as unknown as PrismaClient;

        const payload = vhpCloudIngestPayloadSchema.parse({
          source: "vhp_cloud_readonly",
          readonly_enforced: true,
          period_start: "2026-12-01",
          period_end: "2026-12-09",
          business_date: "2026-12-10",
          fetched_at: "2026-12-10T02:00:00Z",
          streams: {
            inventory_master: {
              cost_basis_param_1024: 0,
              stores: [{ store_no: "01", name: "Main Store" }],
              main_groups: [{ group_no: 1, name: "General" }],
              subgroups: [{ subgroup_no: 11, name: "Supplies" }],
              items: [
                {
                  item_code: usedInRecipe ? "1100013" : "9900001",
                  name: usedInRecipe ? "Tepung Pizza" : "Lampu LED 12W Baru",
                  main_group_no: 1,
                  subgroup_no: 11,
                  unit: usedInRecipe ? "Kg" : "Pcs",
                  delivery_unit: null,
                  content: usedInRecipe ? 1000 : 1,
                  vk_preis: usedInRecipe ? 35000 : 25000,
                  ek_aktuell: usedInRecipe ? 35000 : 25000,
                  ek_letzter: usedInRecipe ? 35000 : 25000,
                },
              ],
            },
          },
        });

        const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
        return { res, executedSql, queriedSql };
      };

      // 1. Barang baru non-resep (mis. Lampu Engineering untuk Tambah Barang): catalogMutated=true, tapi 0 POS recalc!
      const nonRecipe = await runCase(false);
      expect(nonRecipe.res.ok).toBe(true);
      if (!nonRecipe.res.ok) return;
      expect(nonRecipe.res.catalogMutated).toBe(true);
      expect(nonRecipe.res.posAuditMutated).toBe(false);
      expect(nonRecipe.queriedSql.some((s) => s.includes("INSERT INTO public.vhp_master_items") && s.includes("IS DISTINCT FROM"))).toBe(true);
      expect(nonRecipe.executedSql.some((s) => s.includes("INSERT INTO public.vhp_pos_daily_sales_audit"))).toBe(false);
      expect(nonRecipe.executedSql.some((s) => s.includes("vhp_pos_audit"))).toBe(false);

      // 2. Barang bahan resep berubah harga: catalogMutated=true DAN POS recalc tetap jalan!
      const recipeItem = await runCase(true);
      expect(recipeItem.res.ok).toBe(true);
      if (!recipeItem.res.ok) return;
      expect(recipeItem.res.catalogMutated).toBe(true);
      expect(recipeItem.res.posAuditMutated).toBe(true);
      expect(recipeItem.executedSql.some((s) => s.includes("INSERT INTO public.vhp_pos_daily_sales_audit") && s.includes("IS DISTINCT FROM"))).toBe(true);
    } finally {
      if (prevAuto === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
    }
  });

  it("recalculateOpenMonthsAfterCatalogUpdateTx melewati penulisan ulang POS bila pos_audit_hash & jumlah baris identik, serta pos_recipes memakai diff-upsert IS DISTINCT FROM", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "0";
    try {
      const catalogs: VhpRecipeCatalogs = {
        masterItemsByCode: new Map([
          [
            "1100013",
            {
              itemCode: "1100013",
              itemName: "Tepung Pizza",
              mainGroupNo: 1,
              subgroupNo: 11,
              unit: "Kg",
              content: 1000,
              vkPreis: 30000,
              ekAktuell: 30000,
            },
          ],
        ]),
        posArticlesByKey: new Map([
          [
            "4:1430",
            {
              deptNo: 4,
              deptName: "Sunset Grill",
              artNo: 1430,
              itemName: "BBQ Chicken Pizza",
              subgroupNo: 35,
              subgroupName: "PIZZA",
              mainGroupNo: 1,
              unitPrice: 80000,
              artType: 0,
              recipeNo: 103072,
              stockArtNo: 0,
              vhpStoreNo: null,
              isOpenItem: false,
              isActive: true,
            },
          ],
        ]),
        recipesByNo: new Map([
          [
            103072,
            {
              recipeNo: 103072,
              recipeName: "BBQ CHICKEN PIZZA",
              categoryNo: 103,
              portion: 1,
              rawPortion: 1,
              batchCostVhp: 6000,
              unitCostVhp: 6000,
            },
          ],
        ]),
        recipeLinesByNo: new Map([
          [
            103072,
            [{ recipeNo: 103072, componentCode: "1100013", qty: 100, isSubrecipe: false, lostPct: 0 }],
          ],
        ]),
        deptNameByNo: new Map([[4, "Sunset Grill"]]),
        costBasis: "vk_preis",
      };
      const expectedRebuilt = recomputePosAuditAndConsumptionFromStoredAudit(
        [
          {
            saleDate: "2026-12-09",
            deptNo: 4,
            outletName: "Sunset Grill",
            artNo: 1430,
            itemName: "BBQ Chicken Pizza",
            qtySold: 1,
            qtyCancelled: 0,
            salesAmount: 80000,
            isComplimentaryOrZero: false,
          },
        ],
        catalogs,
      );
      const matchingHash = computePosAuditAndConsumptionHash(expectedRebuilt, false);

      const executedSql: string[] = [];
      const queryRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-recipes'")) {
          return [{ prev_hash: "older-recipes-hash", prev_param_1024: "0" }];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-journal'") && !sql.includes("FOR UPDATE")) {
          return [
            {
              prev_hash: matchingHash,
              prev_from: "2026-12-09",
              prev_to: "2026-12-09",
              prev_bf_hash: null,
              prev_bf_from: null,
              prev_bf_to: null,
            },
          ];
        }
        if (sql.includes("to_regclass('public.vhp_pos_articles')") && !sql.includes("vhp_pos_daily_sales_audit")) {
          return [{ has_art: "vhp_pos_articles", has_rez: "vhp_recipes", has_lin: "vhp_recipe_lines", has_master: "vhp_master_items" }];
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
        if (sql.includes("FROM public.vhp_master_items")) {
          return [
            {
              item_code: "1100013",
              item_name: "Tepung Pizza",
              main_group_no: 1,
              subgroup_no: 11,
              unit: "Kg",
              content: "1000",
              vk_preis: "30000",
              ek_aktuell: "30000",
            },
          ];
        }
        if (sql.includes("FROM public.vhp_pos_articles")) {
          return [
            {
              dept_no: 4,
              dept_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              subgroup_no: 35,
              subgroup_name: "PIZZA",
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
          return [{ recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" }];
        }
        if (sql.includes("GROUP BY date_trunc('month', sale_date)")) {
          return [{ period_month: "2026-12-01", min_date: "2026-12-09", max_date: "2026-12-09" }];
        }
        if (sql.includes("FROM public.vhp_pos_daily_sales_audit") && sql.includes("ORDER BY sale_date ASC")) {
          return [
            {
              sale_date: "2026-12-09",
              dept_no: 4,
              outlet_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              qty_sold: "1",
              qty_cancelled: "0",
              sales_amount: "80000",
              is_complimentary_or_zero: false,
            },
          ];
        }
        if (sql.includes("SELECT count(*)::int AS cnt") && sql.includes("vhp_pos_daily_consumption")) {
          return [{ cnt: expectedRebuilt.consumptionRows.length }];
        }
        return [];
      };

      const executeRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        executedSql.push(sql);
        // Simulasikan 1 baris resep lain berubah (mutatedRowsCount > 0), tetapi tidak memengaruhi hasil POS bulan berjalan.
        return sql.includes("INSERT INTO public.vhp_recipes") ? 1 : 0;
      };

      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-09",
        business_date: "2026-12-10",
        fetched_at: "2026-12-10T02:05:00Z",
        streams: {
          pos_recipes: {
            cost_basis_param_1024: 0,
            departments: [{ dept_no: 4, name: "Sunset Grill" }],
            pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PIZZA" }],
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
                batch_cost_vhp: 6000,
                unit_cost_vhp: 6000,
                created_date: null,
                modified_date: null,
              },
            ],
            recipe_lines: [[103072, "1100013", 100, false, 0]],
          },
        },
      });

      const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.catalogMutated).toBe(true);
      // Karena pos_audit_hash & jumlah baris audit+konsumsi sudah identik, penulisan ulang penuh dilewati!
      expect(res.posAuditMutated).toBe(false);
      expect(executedSql.some((s) => s.includes("INSERT INTO public.vhp_pos_daily_sales_audit"))).toBe(false);
      expect(executedSql.some((s) => s.includes("INSERT INTO public.vhp_pos_daily_consumption"))).toBe(false);
      // Pastikan vhp_recipe_lines memakai diff-upsert IS DISTINCT FROM + CTE delete terarah, bukan full-table delete!
      expect(
        executedSql.some(
          (s) =>
            s.includes("INSERT INTO public.vhp_recipe_lines") &&
            s.includes("ON CONFLICT (property_id, recipe_no, line_no) DO UPDATE") &&
            s.includes("IS DISTINCT FROM"),
        ),
      ).toBe(true);
      expect(
        executedSql.some(
          (s) =>
            s.includes("WITH incoming AS MATERIALIZED") &&
            s.includes("DELETE FROM public.vhp_recipe_lines rl") &&
            s.includes("rl.line_no <= i.max_line_no") &&
            !s.includes("OR EXISTS"),
        ),
      ).toBe(true);
    } finally {
      if (prevAuto === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
    }
  });

  it("postVhpTransfersToDailyInventory melaporkan inventoryTransfersMutated=true saat vhp_transfer_staging tgl 1-8 berubah dan false saat identik", async () => {
    const runStagingCase = async (stagingRowsAffected: number) => {
      const queryRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("information_schema.columns")) {
          return [
            {
              tr_col_count: 2,
              has_hash_idx: "idx_sheet_stock_transfers_vhp_hash",
              has_items: "sheet_hk_items",
              has_months: "sheet_hk_months",
              has_recalc_fn: "recalc_web_stock_month",
              has_audit_fn: "_append_sheet_audit_log",
              has_deleted_tbl: "sheet_hk_deleted_items",
              has_master_tbl: "vhp_master_items",
              has_staging_tbl: "vhp_transfer_staging",
            },
          ];
        }
        if (sql.includes("FROM public.vhp_master_items")) {
          return [{ item_code: "3304084", item_name: "Gas LPG 50 Kg", unit: "Tabung", content: "1" }];
        }
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
          return [{ version: 2 }];
        }
        return [];
      };
      const executeRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("INSERT INTO public.vhp_transfer_staging")) {
          return stagingRowsAffected;
        }
        return 0;
      };
      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-05",
        business_date: "2026-12-10",
        fetched_at: "2026-12-10T02:00:00Z",
        streams: {
          inventory_transfers: {
            date_from: "2026-12-01",
            date_to: "2026-12-05",
            full_period_covered: true,
            items: [
              {
                transfer_date: "2026-12-03",
                from_store_no: "01",
                to_store_no: "03",
                item_code: "3304084",
                qty: 2,
                unit_price: 850_000,
                doc_no: "TR-003",
              },
            ],
          },
        },
      });
      return ingestVhpCloudPayload(payload, PROP_ID, client);
    };

    const changedRes = await runStagingCase(1);
    expect(changedRes.ok).toBe(true);
    if (!changedRes.ok) return;
    // Hari 1-8 hanya masuk staging (tidak menimpa sheet_stock_transfers), tetapi cache /data-sheets lonceng tetap wajib segar!
    expect(changedRes.dailyInventoryPosted).toBe(0);
    expect(changedRes.inventoryTransfersMutated).toBe(true);

    const unchangedRes = await runStagingCase(0);
    expect(unchangedRes.ok).toBe(true);
    if (!unchangedRes.ok) return;
    expect(unchangedRes.dailyInventoryPosted).toBe(0);
    expect(unchangedRes.inventoryTransfersMutated).toBe(false);
  });

  it("recalculateOpenMonthsAfterCatalogUpdateTx tidak melewatkan bulan terbuka saat masih ada baris out_vhp tertunda meski pos_audit_hash cocok", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "1";
    try {
      const catalogs: VhpRecipeCatalogs = {
        masterItemsByCode: new Map([
          [
            "1100013",
            {
              itemCode: "1100013",
              itemName: "Tepung Pizza",
              mainGroupNo: 1,
              subgroupNo: 11,
              unit: "Kg",
              content: 1000,
              vkPreis: 30000,
              ekAktuell: 30000,
            },
          ],
        ]),
        posArticlesByKey: new Map([
          [
            "4:1430",
            {
              deptNo: 4,
              deptName: "Sunset Grill",
              artNo: 1430,
              itemName: "BBQ Chicken Pizza",
              subgroupNo: 35,
              subgroupName: "PIZZA",
              mainGroupNo: 1,
              unitPrice: 80000,
              artType: 0,
              recipeNo: 103072,
              stockArtNo: 0,
              vhpStoreNo: null,
              isOpenItem: false,
              isActive: true,
            },
          ],
        ]),
        recipesByNo: new Map([
          [
            103072,
            {
              recipeNo: 103072,
              recipeName: "BBQ CHICKEN PIZZA",
              categoryNo: 103,
              portion: 1,
              rawPortion: 1,
              batchCostVhp: 6000,
              unitCostVhp: 6000,
            },
          ],
        ]),
        recipeLinesByNo: new Map([
          [
            103072,
            [{ recipeNo: 103072, componentCode: "1100013", qty: 100, isSubrecipe: false, lostPct: 0 }],
          ],
        ]),
        deptNameByNo: new Map([[4, "Sunset Grill"]]),
        costBasis: "vk_preis",
      };
      const expectedRebuilt = recomputePosAuditAndConsumptionFromStoredAudit(
        [
          {
            saleDate: "2026-12-09",
            deptNo: 4,
            outletName: "Sunset Grill",
            artNo: 1430,
            itemName: "BBQ Chicken Pizza",
            qtySold: 1,
            qtyCancelled: 0,
            salesAmount: 80000,
            isComplimentaryOrZero: false,
          },
        ],
        catalogs,
      );
      const matchingHash = computePosAuditAndConsumptionHash(expectedRebuilt, true);

      const executedSql: string[] = [];
      const queryRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-recipes'")) {
          return [{ prev_hash: "older-recipes-hash", prev_param_1024: "0" }];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-journal'") && !sql.includes("FOR UPDATE")) {
          return [
            {
              prev_hash: matchingHash,
              prev_from: "2026-12-09",
              prev_to: "2026-12-09",
              prev_bf_hash: null,
              prev_bf_from: null,
              prev_bf_to: null,
            },
          ];
        }
        if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')") && !sql.includes("has_sync")) {
          return [{ has_alerts: "vhp_inventory_audit_alerts" }];
        }
        if (sql.includes("FROM public.vhp_pos_daily_consumption c") && sql.includes("INNER JOIN public.sheet_hk_months")) {
          // Masih ada baris konsumsi bulan terbuka yang belum terposting!
          return [{ period_month: "2026-12-01" }];
        }
        if (sql.includes("to_regclass('public.vhp_pos_articles')") && !sql.includes("vhp_pos_daily_sales_audit")) {
          return [{ has_art: "vhp_pos_articles", has_rez: "vhp_recipes", has_lin: "vhp_recipe_lines", has_master: "vhp_master_items" }];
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
        if (sql.includes("FROM public.vhp_master_items")) {
          return [
            {
              item_code: "1100013",
              item_name: "Tepung Pizza",
              main_group_no: 1,
              subgroup_no: 11,
              unit: "Kg",
              content: "1000",
              vk_preis: "30000",
              ek_aktuell: "30000",
            },
          ];
        }
        if (sql.includes("FROM public.vhp_pos_articles")) {
          return [
            {
              dept_no: 4,
              dept_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              subgroup_no: 35,
              subgroup_name: "PIZZA",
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
          return [{ recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" }];
        }
        if (sql.includes("GROUP BY date_trunc('month', sale_date)")) {
          return [{ period_month: "2026-12-01", min_date: "2026-12-09", max_date: "2026-12-09" }];
        }
        if (sql.includes("FROM public.vhp_pos_daily_sales_audit") && sql.includes("ORDER BY sale_date ASC")) {
          return [
            {
              sale_date: "2026-12-09",
              dept_no: 4,
              outlet_name: "Sunset Grill",
              art_no: 1430,
              item_name: "BBQ Chicken Pizza",
              qty_sold: "1",
              qty_cancelled: "0",
              sales_amount: "80000",
              is_complimentary_or_zero: false,
            },
          ];
        }
        if (sql.includes("SELECT count(*)::int AS cnt") && sql.includes("vhp_pos_daily_consumption")) {
          return [{ cnt: expectedRebuilt.consumptionRows.length }];
        }
        if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
          return [{ input_mode: "web" }];
        }
        if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT item_code")) {
          return [{ item_code: "1100013" }];
        }
        if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
          return [{ id: "11111111-1111-4111-8111-111111111111", vhp_source_hash: expectedRebuilt.consumptionRows[0]!.sourceHash }];
        }
        return [];
      };
      const executeRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        executedSql.push(sql);
        return sql.includes("INSERT INTO public.vhp_recipes") ? 1 : 0;
      };
      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-09",
        business_date: "2026-12-10",
        fetched_at: "2026-12-10T02:05:00Z",
        streams: {
          pos_recipes: {
            cost_basis_param_1024: 0,
            departments: [{ dept_no: 4, name: "Sunset Grill" }],
            pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PIZZA" }],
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
                batch_cost_vhp: 6000,
                unit_cost_vhp: 6000,
                created_date: null,
                modified_date: null,
              },
            ],
            recipe_lines: [[103072, "1100013", 100, false, 0]],
          },
        },
      });

      const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.posAuditMutated).toBe(true);
      expect(executedSql.some((s) => s.includes("SELECT public.recalc_web_stock_month"))).toBe(true);
    } finally {
      if (prevAuto === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
    }
  });

  it("persistPosAuditAndConsumptionTx tetap memanggil recalc_web_stock_month saat missing sheet_hk_items disisipkan walau movement sudah tertaut identik, serta menghindari ping-pong status bulan readonly", async () => {
    const sampleRow = {
      saleDate: "2026-12-09",
      periodMonth: "2026-12-01",
      deptNo: 4,
      outletName: "Sunset Grill",
      targetStore: "sg_food" as const,
      itemCode: "1100013",
      itemName: "Tepung Pizza",
      unit: "Kg",
      contentSnapshot: 1000,
      qtyConsumed: 0.1,
      unitCostSnapshot: 30_000,
      totalCogs: 3_000,
      menuBreakdown: [{ artNo: 1430, itemName: "BBQ Chicken Pizza", recipeNo: 103072, qtySold: 1, qtyConsumed: 0.1, cogs: 3_000 }],
      sourceHash: "hash-linked-1100013",
    };

    // 1. Movement sudah ada & tertaut (posted_status='posted'), tetapi sheet_hk_items kehilangan item_code -> INSERT item baru wajib tetap memicu recalc!
    const execSql1: string[] = [];
    const tx1 = {
      $queryRaw: async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("posted_movement_id IS NOT NULL")) {
          return [
            {
              source_hash: sampleRow.sourceHash,
              posted_movement_id: "22222222-2222-4222-8222-222222222222",
              posted_status: "posted",
              target_store: "sg_food",
              period_month: "2026-12-01",
              item_code: "1100013",
            },
          ];
        }
        if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
          return [{ input_mode: "web" }];
        }
        if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT item_code")) {
          return []; // Item hilang di sheet_hk_items!
        }
        if (sql.includes("max(row_no)")) {
          return [{ max_row_no: 5 }];
        }
        if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
          return []; // Movement identik 100% -> 0 baris RETURNING
        }
        return [];
      },
      $executeRaw: async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        execSql1.push(sql);
        if (sql.includes("INSERT INTO public.sheet_hk_items")) {
          return 1; // 1 item baru disisipkan
        }
        return 0;
      },
    } as unknown as PrismaClient;

    const r1 = await persistPosAuditAndConsumptionTx(tx1, {
      propertyId: PROP_ID,
      dateFrom: "2026-12-09",
      dateTo: "2026-12-09",
      built: { auditRows: [], consumptionRows: [sampleRow] },
      autoPostOut: true,
      todayIso: "2026-12-10",
      actorLabel: "system:test",
    });
    expect(r1.outPostedCount).toBe(0);
    expect(execSql1.some((s) => s.includes("INSERT INTO public.sheet_hk_items"))).toBe(true);
    expect(execSql1.some((s) => s.includes("SELECT public.recalc_web_stock_month"))).toBe(true);

    // 2. Bulan baca-saja (input_mode='sheet'): INSERT vhp_pos_daily_consumption langsung menyertakan 'skipped_month_readonly' tanpa ping-pong ke 'preview'.
    const capturedConsValues: unknown[] = [];
    const tx2 = {
      $queryRaw: async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
          return [{ input_mode: "sheet" }];
        }
        return [];
      },
      $executeRaw: async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("INSERT INTO public.vhp_pos_daily_consumption")) {
          capturedConsValues.push(values);
        }
        return 0;
      },
    } as unknown as PrismaClient;

    await persistPosAuditAndConsumptionTx(tx2, {
      propertyId: PROP_ID,
      dateFrom: "2026-12-09",
      dateTo: "2026-12-09",
      built: { auditRows: [], consumptionRows: [sampleRow] },
      autoPostOut: true,
      todayIso: "2026-12-10",
      actorLabel: "system:test",
    });
    const serializedVals = JSON.stringify(capturedConsValues);
    expect(serializedVals).toContain("skipped_month_readonly");
    expect(serializedVals).not.toContain('"preview"');
  });

  it("report-archive split POST menyimpan metadata tanggal per-bagian (daily vs gl_master) secara terpisah untuk self-healing smart_pulse", async () => {
    const savedSummaries: Record<string, unknown>[] = [];
    const syncState = {
      version: 1,
      status: "ok",
      business_date: "2026-12-16",
      period_start: "2026-12-01",
      period_end: "2026-12-15",
      content_hash: "old-ra-hash",
      summary: {
        private_archive_only: true,
        business_date: "2026-12-16",
        daily_hash: "old-daily",
        gl_master_hash: "old-gl",
        daily_synced_period_end: "2026-12-15",
        daily_synced_business_date: "2026-12-16",
        gl_master_synced_period_end: "2026-12-15",
        gl_master_synced_business_date: "2026-12-16",
      } as Record<string, unknown>,
      error: null,
    };

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'report-archive'")) {
        return [syncState];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
        return [syncState];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        const summaryArg = values.find((v) => typeof v === "string" && v.includes("private_archive_only"));
        if (typeof summaryArg === "string") {
          savedSummaries.push(JSON.parse(summaryArg) as Record<string, unknown>);
        }
        return [{ version: 2 }];
      }
      return [];
    };
    const tx = { $queryRaw: queryRaw, $executeRaw: async () => 0, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    // Kirim POST daily saja (simulasi POST gl_master gagal sesudahnya).
    const dailyOnlyPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-14",
      period_end: "2026-12-16",
      business_date: "2026-12-17",
      fetched_at: "2026-12-17T02:00:00Z",
      streams: {
        report_archive: {
          private_archive_only: true,
          business_date: "2026-12-17",
          accounting_close_date: "2026-11-30",
          date_from: "2026-12-14",
          date_to: "2026-12-16",
          daily_archives: [
            { report_date: "2026-12-16", nitehist_reports: {}, out_of_order: [], resplan_rows: [] },
          ],
          gl_bs_accounts: [],
          gl_bs_movements: [],
          gl_vouchers: [],
          master_snapshot: null,
        },
      },
    });

    const res = await ingestVhpCloudPayload(dailyOnlyPayload, PROP_ID, client);
    expect(res.ok).toBe(true);
    expect(savedSummaries.length).toBeGreaterThanOrEqual(1);
    const raSummary = savedSummaries[0]!;
    // daily maju ke 2026-12-16 / 2026-12-17, sedangkan gl_master tetap tertahan di 2026-12-15 / 2026-12-16 agar worker tahu gl_master belum selesai!
    expect(raSummary.daily_synced_period_end).toBe("2026-12-16");
    expect(raSummary.daily_synced_business_date).toBe("2026-12-17");
    expect(raSummary.gl_master_synced_period_end).toBe("2026-12-15");
    expect(raSummary.gl_master_synced_business_date).toBe("2026-12-16");
  });

  it("ADR-015 Jalur A: pada tgl >= 9 VHP menjadi acuan tunggal tgl 1-31, auto-post tgl 1-8 & auto-rekonsiliasi web_manual cocok/beda qty tanpa hapus input admin", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
    try {
    const reconciledTransfers: Array<{ manualId: string; vhpId: string }> = [];
    const reconciledMovs: Array<{ manualId: string; vhpMovId: string; kind: string }> = [];
    const auditLogs: Array<{ action: string; actor: string; summary: string; afterJson: Record<string, unknown> }> = [];
    const recalcStores: string[] = [];
    let nextTrSeq = 1;

    const queryRaw = async (...args: unknown[]) => {
      const { sql } = extractSql(args);
      if (sql.includes("information_schema.columns")) {
        return [
          {
            tr_col_count: 2,
            has_hash_idx: "idx_sheet_stock_transfers_vhp_hash",
            has_items: "sheet_hk_items",
            has_months: "sheet_hk_months",
            has_recalc_fn: "recalc_web_stock_month",
            has_audit_fn: "_append_sheet_audit_log",
            has_deleted_tbl: "sheet_hk_deleted_items",
            has_master_tbl: "vhp_master_items",
            has_staging_tbl: "vhp_transfer_staging",
          },
        ];
      }
      if (sql.includes("FROM public.vhp_master_items")) {
        return [{ item_code: "1100001", item_name: "Ayam", unit: "Kg", content: "1" }];
      }
      if (sql.includes("FROM public.sheet_stock_transfers") && sql.includes("source = 'vhp_sync'")) {
        return [];
      }
      if (sql.includes("FROM public.sheet_stock_transfers") && sql.includes("source = 'web_manual'")) {
        return [
          // Cocok dengan transfer VHP tgl 4 (beda qty 2 vs 3 -> ikut VHP & catat audit)
          {
            id: "11111111-1111-4111-8111-111111111111",
            period_month: "2026-12-01",
            transfer_date: "2026-12-04",
            from_store: "main",
            to_store: "kitchen",
            item_code: "1100001",
            item_name: "Ayam",
            qty: "2",
            created_by_username: "gita",
          },
          // Hanya ada di manual (tgl 5 tidak ada di VHP) -> tetap aktif, tidak direkonsiliasi
          {
            id: "22222222-2222-4222-8222-222222222222",
            period_month: "2026-12-01",
            transfer_date: "2026-12-05",
            from_store: "main",
            to_store: "kitchen",
            item_code: "1100001",
            item_name: "Ayam",
            qty: "4",
            created_by_username: "gita",
          },
        ];
      }
      if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
        return [{ input_mode: "web" }];
      }
      if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT id::text AS id")) {
        return [{ id: "item-1" }];
      }
      if (sql.includes("INSERT INTO public.sheet_stock_transfers")) {
        const id = `99999999-9999-4999-8999-00000000000${nextTrSeq++}`;
        return [{ id }];
      }
      if (sql.includes("FROM public.sheet_hk_movements") && sql.includes("movement_kind IN ('transfer_out', 'transfer_in')")) {
        return [
          { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", movement_kind: "transfer_out" },
          { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", movement_kind: "transfer_in" },
        ];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        return [{ version: 2 }];
      }
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("UPDATE public.sheet_stock_transfers") && sql.includes("reconciled_by_transfer_id")) {
        reconciledTransfers.push({ vhpId: String(values[0]), manualId: String(values[1]) });
        return 1;
      }
      if (sql.includes("UPDATE public.sheet_hk_movements") && sql.includes("reconciled_by_movement_id")) {
        const kind = sql.includes("'transfer_out'") ? "transfer_out" : "transfer_in";
        reconciledMovs.push({ vhpMovId: String(values[0]), manualId: String(values[2]), kind });
        return 1;
      }
      if (sql.includes("recalc_web_stock_month")) {
        recalcStores.push(String(values[1]));
        return 1;
      }
      if (sql.includes("_append_sheet_audit_log") && sql.includes("'transfer_reconcile'")) {
        auditLogs.push({
          action: "transfer_reconcile",
          actor: "system:vhp-transfer",
          summary: String(values[6] ?? ""),
          afterJson: JSON.parse(String(values[9] ?? "{}")),
        });
        return 1;
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    const payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-10",
      business_date: "2026-12-18",
      fetched_at: "2026-12-18T01:30:00Z",
      streams: {
        inventory_transfers: {
          date_from: "2026-12-01",
          date_to: "2026-12-10",
          full_period_covered: true,
          items: [
            // Hanya di VHP tgl 3 -> diposting langsung sebagai vhp_sync
            {
              transfer_date: "2026-12-03",
              from_store_no: "01",
              to_store_no: "03",
              item_code: "1100001",
              qty: 5,
              unit_price: 40_000,
              doc_no: "T261203001",
            },
            // Ada di VHP & manual tgl 4 (qty 3 vs manual 2) -> diposting vhp_sync & auto-reconcile manual
            {
              transfer_date: "2026-12-04",
              from_store_no: "01",
              to_store_no: "03",
              item_code: "1100001",
              qty: 3,
              unit_price: 40_000,
              doc_no: "T261204001",
            },
          ],
        },
      },
    });

    const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.inventoryTransfersMutated).toBe(true);
    expect(res.counts.transfersPosted).toBe(2);
    // Hanya manual tgl 4 (1111...) yang di-auto-reconcile; manual tgl 5 (2222...) tetap aktif!
    expect(reconciledTransfers).toHaveLength(1);
    expect(reconciledTransfers[0].manualId).toBe("11111111-1111-4111-8111-111111111111");
    expect(reconciledMovs).toHaveLength(2);
    expect(auditLogs).toHaveLength(2);
    expect(auditLogs[0].afterJson).toMatchObject({
      auto_reconcile: true,
      manual_actor_username: "gita",
      manual_qty: 2,
      vhp_qty: 3,
      qty_diff: -1,
    });
    expect(recalcStores.sort()).toEqual(["kitchen", "main"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ADR-015 Jalur A: pada tgl 1-8 bulan berjalan, guard tetap melindungi tgl 1-8 (tidak auto-post & tidak auto-rekonsiliasi web_manual)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T05:00:00Z"));
    try {
      let postedInserts = 0;
      let reconciledUpdates = 0;
      const queryRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("information_schema.columns")) {
          return [
            {
              tr_col_count: 2,
              has_hash_idx: "idx_sheet_stock_transfers_vhp_hash",
              has_items: "sheet_hk_items",
              has_months: "sheet_hk_months",
              has_recalc_fn: "recalc_web_stock_month",
              has_audit_fn: "_append_sheet_audit_log",
              has_deleted_tbl: "sheet_hk_deleted_items",
              has_master_tbl: "vhp_master_items",
              has_staging_tbl: "vhp_transfer_staging",
            },
          ];
        }
        if (sql.includes("FROM public.vhp_master_items")) {
          return [{ item_code: "1100001", item_name: "Ayam", unit: "Kg", content: "1" }];
        }
        if (sql.includes("FROM public.sheet_stock_transfers") && sql.includes("source = 'web_manual'")) {
          return [
            {
              id: "11111111-1111-4111-8111-111111111111",
              period_month: "2026-12-01",
              transfer_date: "2026-12-04",
              from_store: "main",
              to_store: "kitchen",
              item_code: "1100001",
              item_name: "Ayam",
              qty: "2",
              created_by_username: "gita",
            },
          ];
        }
        if (sql.includes("INSERT INTO public.sheet_stock_transfers")) {
          postedInserts += 1;
          return [{ id: "99999999-9999-4999-8999-000000000001" }];
        }
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
          return [{ version: 2 }];
        }
        return [];
      };
      const executeRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("reconciled_by_transfer_id")) reconciledUpdates += 1;
        return 1;
      };
      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-05",
        business_date: "2026-12-05",
        fetched_at: "2026-12-05T05:00:00Z",
        streams: {
          inventory_transfers: {
            date_from: "2026-12-01",
            date_to: "2026-12-05",
            full_period_covered: true,
            items: [
              {
                transfer_date: "2026-12-04",
                from_store_no: "01",
                to_store_no: "03",
                item_code: "1100001",
                qty: 2,
                unit_price: 40_000,
                doc_no: "T261204001",
              },
            ],
          },
        },
      });

      const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.counts.transfersPosted).toBe(0);
      expect(postedInserts).toBe(0);
      expect(reconciledUpdates).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("inventory-audit (full_vhp_snapshot=true) otomatis menyelaraskan stock_awal bulan terbuka ke opening_qty VHP, mengunci gudang secara alfabetis, merekalkulasi, dan idempoten pada tarikan kedua", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-18T03:00:00Z"));
      const syncRows = new Map<string, Record<string, unknown>>();
      const lockOrder: string[] = [];
      let preLockAllStoresCalled = false;
      const recalcStores: string[] = [];
      const auditActions: string[] = [];
      const auditLogPayloads: Array<{ store: string; afterData: Record<string, unknown> }> = [];
      let openingUpdateCalls = 0;
      let openingUpdateSql = "";
      let openingUpdateNonWipSql = "";

      const sheetState: Array<{
        store: string;
        item_code: string;
        item_name: string;
        unit: string | null;
        item_section: string;
        opening_locked: boolean;
        stock_awal: string;
        total_in: string;
        total_transfer_in: string;
        total_out: string;
        total_transfer_out: string;
        stock_akhir: string;
      }> = [
        { store: "bar", item_code: "2200008", item_name: "Sprite Slim 250Ml", unit: "Can", item_section: "standard", opening_locked: true, stock_awal: "15", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "15" },
        { store: "bar", item_code: "2201058", item_name: "Gilbey's Dry Gin 700ml", unit: "Btl", item_section: "standard", opening_locked: true, stock_awal: "1", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "1" },
        { store: "sg_food", item_code: "1108010", item_name: "Tuna Can @185gr", unit: "Can", item_section: "standard", opening_locked: true, stock_awal: "1", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "1" },
        { store: "banquet", item_code: "3324036", item_name: "Ice Tong Kecil", unit: "Pcs", item_section: "standard", opening_locked: true, stock_awal: "1", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "1" },
        { store: "dbc", item_code: "2201202", item_name: "Syrup Monin Grenadine 700Ml", unit: "Btl", item_section: "standard", opening_locked: true, stock_awal: "0.9", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "0.9" },
        { store: "dbc", item_code: "1104002", item_name: "Bawang Merah", unit: "Kg", item_section: "standard", opening_locked: true, stock_awal: "0.03", total_in: "0", total_transfer_in: "0", total_out: "0.025", total_transfer_out: "0", stock_akhir: "0.005" },
        { store: "main", item_code: "1100001", item_name: "Ayam Fillet", unit: "Kg", item_section: "standard", opening_locked: false, stock_awal: "10", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "10" },
        { store: "main", item_code: "1100099", item_name: "Gula Seed PDF", unit: "Kg", item_section: "standard", opening_locked: true, stock_awal: "5", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "5" },
        { store: "kitchen", item_code: "KTW-MANUAL-01", item_name: "Bumbu Manual", unit: "Kg", item_section: "standard", opening_locked: true, stock_awal: "6", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "6" },
        { store: "kitchen", item_code: "WIP-SAUS-01", item_name: "Saus Dasar WIP", unit: "Kg", item_section: "semi_finished", opening_locked: false, stock_awal: "4", total_in: "0", total_transfer_in: "0", total_out: "0", total_transfer_out: "0", stock_akhir: "4" },
      ];

      let insertedAlertsPayload = "";

      const queryRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-audit'")) {
          const row = syncRows.get("inventory-audit");
          return row ? [row] : [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
          const row = syncRows.get("all");
          return row ? [row] : [];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
          const s = String(values[1] ?? "");
          const row = syncRows.get(s);
          return row ? [row] : [];
        }
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
          const s = String(values[values.length - 2] ?? "");
          const nextVer = Number((syncRows.get(s)?.version as number | undefined) ?? 0) + 1;
          syncRows.set(s, {
            version: nextVer,
            status: String(values[0] ?? "ok"),
            business_date: String(values[1] ?? ""),
            period_start: String(values[2] ?? ""),
            period_end: String(values[3] ?? ""),
            content_hash: String(values[4] ?? ""),
            summary: JSON.parse(String(values[6] ?? "{}")),
            error: null,
          });
          return [{ version: nextVer }];
        }
        if (sql.includes("INSERT INTO public.vhp_cloud_sync_state")) return [];
        if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
          return [
            {
              has_alerts: "vhp_inventory_audit_alerts",
              has_items: "sheet_hk_items",
              has_months: "sheet_hk_months",
              has_master: "vhp_master_items",
              has_cons: "vhp_pos_daily_consumption",
              has_deleted: "sheet_hk_deleted_items",
              has_recalc_fn: "public.recalc_web_stock_month(uuid,text,date)",
              has_audit_fn: "public._append_sheet_audit_log(...)",
              has_item_section: true,
            },
          ];
        }
        if (sql.includes("SELECT store, input_mode") && sql.includes("FROM public.sheet_hk_months")) {
          return [
            { store: "banquet", input_mode: "web" },
            { store: "bar", input_mode: "web" },
            { store: "dbc", input_mode: "web" },
            { store: "kitchen", input_mode: "web" },
            { store: "main", input_mode: "web" },
            { store: "sg_food", input_mode: "web" },
          ];
        }
        if (sql.includes("FROM public.sheet_hk_items")) {
          return sheetState.map((r) => ({ ...r }));
        }
        if (sql.includes("UPDATE public.sheet_hk_items AS i") && sql.includes("SET stock_awal = v.vhp_opening")) {
          openingUpdateCalls += 1;
          openingUpdateSql = sql;
          const guardFrag = values[2] as { strings?: string[] } | undefined;
          openingUpdateNonWipSql = Array.isArray(guardFrag?.strings) ? guardFrag.strings.join("") : "";
          const store = String(values[values.length - 2] ?? "");
          const joined = values[0] as { values?: unknown[] } | undefined;
          const pairs = Array.isArray(joined?.values) ? joined.values : [];
          const returned: Array<{ item_code: string }> = [];
          for (let i = 0; i < pairs.length; i += 2) {
            const code = String(pairs[i] ?? "");
            const nextOpening = Number(pairs[i + 1] ?? 0);
            const target = sheetState.find((r) => r.store === store && r.item_code === code);
            if (target && Math.abs(Number(target.stock_awal) - nextOpening) > 0.0005 && target.item_section !== "semi_finished") {
              target.stock_awal = String(nextOpening);
              const nextAkhir =
                nextOpening +
                Number(target.total_in) +
                Number(target.total_transfer_in) -
                Number(target.total_out) -
                Number(target.total_transfer_out);
              target.stock_akhir = String(Math.round(nextAkhir * 10_000) / 10_000);
              returned.push({ item_code: code });
            }
          }
          return returned;
        }
        if (sql.includes("FROM public.sheet_hk_movements") && sql.includes("movement_kind = 'out_vhp'")) {
          return [{ store: "dbc", item_code: "1104002", qty_out: "0.025" }];
        }
        if (sql.includes("FROM public.vhp_master_items")) {
          return [
            { item_code: "2200008", item_name: "Sprite Slim 250Ml", unit: "Can" },
            { item_code: "2201058", item_name: "Gilbey's Dry Gin 700ml", unit: "Btl" },
            { item_code: "1108010", item_name: "Tuna Can @185gr", unit: "Can" },
            { item_code: "3324036", item_name: "Ice Tong Kecil", unit: "Pcs" },
            { item_code: "2201202", item_name: "Syrup Monin Grenadine 700Ml", unit: "Btl" },
            { item_code: "1104002", item_name: "Bawang Merah", unit: "Kg" },
            { item_code: "1100001", item_name: "Ayam Fillet", unit: "Kg" },
          ];
        }
        return [];
      };

      const executeRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("pg_advisory_xact_lock")) {
          if (sql.includes("WITH ordered AS MATERIALIZED")) {
            preLockAllStoresCalled = true;
          } else {
            const key = String(values[0] ?? "");
            if (key.startsWith("sheet_sync:")) lockOrder.push(key.split(":")[1] ?? key);
          }
        } else if (sql.includes("recalc_web_stock_month")) {
          recalcStores.push(String(values[1] ?? ""));
        } else if (sql.includes("_append_sheet_audit_log")) {
          auditActions.push(`${values[1]}:${values[4]}`);
          if (typeof values[11] === "string") {
            auditLogPayloads.push({
              store: String(values[2] ?? ""),
              afterData: JSON.parse(values[11]) as Record<string, unknown>,
            });
          }
        } else if (sql.includes("INSERT INTO public.vhp_cloud_sync_state")) {
          const s = sql.includes("'all'") ? "all" : String(values[1] ?? "");
          const summaryArg = sql.includes("'all'") ? values[7] : values[9];
          const hashArg = sql.includes("'all'") ? values[5] : values[7];
          const statusArg = sql.includes("'all'") ? values[1] : values[3];
          const bdateArg = sql.includes("'all'") ? values[2] : values[4];
          const pStartArg = sql.includes("'all'") ? values[3] : values[5];
          const pEndArg = sql.includes("'all'") ? values[4] : values[6];
          syncRows.set(s, {
            version: 1,
            status: String(statusArg ?? "ok"),
            business_date: String(bdateArg ?? ""),
            period_start: String(pStartArg ?? ""),
            period_end: String(pEndArg ?? ""),
            content_hash: String(hashArg ?? ""),
            summary: typeof summaryArg === "string" ? JSON.parse(summaryArg) : {},
            error: null,
          });
        } else if (sql.includes("INSERT INTO public.vhp_inventory_audit_alerts")) {
          insertedAlertsPayload = JSON.stringify(values);
        }
        return 1;
      };

      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-17",
        business_date: "2026-12-18",
        fetched_at: "2026-12-18T03:00:00Z",
        streams: {
          inventory_audit: {
            business_date: "2026-12-18",
            period_month: "2026-12-01",
            full_vhp_snapshot: true,
            balances: [
              // Pak Trian menyesuaikan Ayam Fillet & Gula Main Store; 6 barang lain sudah 0 di VHP sehingga absen dari l-bestand
              { store_no: "01", item_code: "1100001", opening_qty: 14.5, in_qty: 0, out_qty: 0, actual_qty: 14.5 },
              { store_no: "01", item_code: "1100099", opening_qty: 20, in_qty: 0, out_qty: 0, actual_qty: 20 },
            ],
          },
        },
      });

      const run1 = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(run1.ok).toBe(true);
      if (!run1.ok) return;
      expect(run1.inventoryAuditMutated).toBe(true);
      expect(run1.counts.auditOpeningUpdated).toBe(8);
      expect(preLockAllStoresCalled).toBe(true);
      expect(openingUpdateSql).toContain("abs(coalesce(i.stock_awal, 0) - v.vhp_opening)");
      expect(openingUpdateSql).not.toContain("AND i.opening_locked = false");
      expect(openingUpdateSql).not.toContain("opening_locked = true");
      expect(openingUpdateNonWipSql).toContain("coalesce(i.item_section, 'standard') <> 'semi_finished'");
      expect(lockOrder).toEqual(["banquet", "bar", "dbc", "main", "sg_food"]);
      expect(recalcStores).toEqual(["banquet", "bar", "dbc", "main", "sg_food"]);
      expect(auditActions.length).toBe(5);
      expect(auditLogPayloads.every((p) => Array.isArray(p.afterData.changes))).toBe(true);
      const allRowAfterRun1 = syncRows.get("all")?.summary as { counts?: Record<string, unknown> } | undefined;
      expect(allRowAfterRun1?.counts?.auditOpeningUpdated).toBe(8);
      expect(sheetState.find((r) => r.store === "bar" && r.item_code === "2200008")?.stock_awal).toBe("0");
      expect(sheetState.find((r) => r.store === "bar" && r.item_code === "2201058")?.stock_awal).toBe("0");
      expect(sheetState.find((r) => r.store === "sg_food" && r.item_code === "1108010")?.stock_awal).toBe("0");
      expect(sheetState.find((r) => r.store === "banquet" && r.item_code === "3324036")?.stock_awal).toBe("0");
      expect(sheetState.find((r) => r.store === "dbc" && r.item_code === "2201202")?.stock_awal).toBe("0");
      expect(sheetState.find((r) => r.store === "dbc" && r.item_code === "1104002")?.stock_awal).toBe("0");
      expect(sheetState.find((r) => r.store === "dbc" && r.item_code === "1104002")?.stock_akhir).toBe("-0.025");
      expect(sheetState.find((r) => r.store === "main" && r.item_code === "1100001")?.stock_awal).toBe("14.5");
      expect(sheetState.find((r) => r.store === "main" && r.item_code === "1100099")?.stock_awal).toBe("20");
      expect(sheetState.find((r) => r.store === "kitchen" && r.item_code === "KTW-MANUAL-01")?.stock_awal).toBe("6");
      expect(sheetState.find((r) => r.store === "kitchen" && r.item_code === "WIP-SAUS-01")?.stock_awal).toBe("4");
      expect(insertedAlertsPayload).not.toContain("2200008");
      expect(insertedAlertsPayload).not.toContain("1100001");

      // Run 2 identik -> 0 update tambahan, idempotentHit=true
      const updatesBeforeRun2 = openingUpdateCalls;
      const run2 = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(run2.ok).toBe(true);
      if (!run2.ok) return;
      expect(openingUpdateCalls).toBe(updatesBeforeRun2);
      expect(run2.idempotentHit).toBe(true);
      expect(run2.inventoryAuditMutated).toBe(false);
      expect(run2.counts.auditOpeningUpdated).toBeUndefined();
      const allRowAfterRun2 = syncRows.get("all")?.summary as { counts?: Record<string, unknown> } | undefined;
      expect(allRowAfterRun2?.counts?.auditOpeningUpdated).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hash katalog & arsip mendeteksi perubahan delivery_factor, min_stock, created_date, modified_date, dan covered_movement_months", () => {
    const baseMaster = {
      cost_basis_param_1024: 0,
      stores: [{ store_no: "01", name: "Main Store" }],
      main_groups: [{ group_no: 1, name: "Food" }],
      subgroups: [{ subgroup_no: 11, name: "Meat" }],
      items: [
        {
          item_code: "1100001",
          name: "Ayam Fillet",
          main_group_no: 1,
          subgroup_no: 11,
          unit: "Kg",
          delivery_unit: "Box",
          content: 1000,
          delivery_factor: 10,
          min_stock: 5,
          vk_preis: 55000,
          ek_aktuell: 54000,
          ek_letzter: 53000,
        },
      ],
    };
    const hMasterBase = computeInventoryMasterHash(baseMaster);
    expect(
      computeInventoryMasterHash({
        ...baseMaster,
        items: [{ ...baseMaster.items[0], delivery_factor: 12 }],
      }),
    ).not.toBe(hMasterBase);
    expect(
      computeInventoryMasterHash({
        ...baseMaster,
        items: [{ ...baseMaster.items[0], min_stock: 8 }],
      }),
    ).not.toBe(hMasterBase);

    const baseRecipes = {
      cost_basis_param_1024: 0,
      departments: [{ dept_no: 4, name: "Sunset Grill" }],
      pos_subgroups: [{ dept_no: 4, subgroup_no: 1, name: "Food" }],
      pos_articles: [
        {
          dept_no: 4,
          art_no: 101,
          name: "Ayam Bakar",
          subgroup_no: 1,
          main_group_no: 1,
          unit_price: 65000,
          art_type: 0,
          recipe_no: 500,
          stock_art_no: 0,
          store_no: null,
          is_open_item: false,
          is_active: true,
        },
      ],
      recipes: [
        {
          recipe_no: 500,
          name: "AYAM BAKAR",
          category_no: 1,
          portion: 1,
          raw_portion: 1,
          batch_cost_vhp: 15000,
          unit_cost_vhp: 15000,
          created_date: "2026-11-01",
          modified_date: "2026-12-01",
        },
      ],
      recipe_lines: [[500, "1100001", 200, false, 0] as [number, string, number, boolean, number]],
    };
    const hRecBase = computePosRecipesHash(baseRecipes);
    expect(
      computePosRecipesHash({
        ...baseRecipes,
        recipes: [{ ...baseRecipes.recipes[0], created_date: "2026-11-02" }],
      }),
    ).not.toBe(hRecBase);
    expect(
      computePosRecipesHash({
        ...baseRecipes,
        recipes: [{ ...baseRecipes.recipes[0], modified_date: "2026-12-15" }],
      }),
    ).not.toBe(hRecBase);

    const raBase = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-10",
      business_date: "2026-12-11",
      fetched_at: "2026-12-11T02:00:00Z",
      streams: {
        report_archive: {
          private_archive_only: true,
          business_date: "2026-12-11",
          date_from: "2026-12-01",
          date_to: "2026-12-10",
          covered_movement_months: ["2026-12"],
          daily_archives: [],
          gl_bs_accounts: [],
          gl_bs_movements: [],
          gl_vouchers: [],
          master_snapshot: null,
        },
      },
    });
    const raChanged = vhpCloudIngestPayloadSchema.parse({
      ...raBase,
      streams: {
        report_archive: {
          ...raBase.streams.report_archive!,
          covered_movement_months: ["2026-11", "2026-12"],
        },
      },
    });
    expect(computeReportArchiveContentHash(raChanged)).not.toBe(computeReportArchiveContentHash(raBase));
  });

  it("inventory_master untuk item POS stok langsung (vhp_pos_articles.stock_art_no tanpa resep) tetap memicu hitung ulang POS, dan pos_recipes tetap memutakhirkan computed_unit_cost meski stream_hash mentah sama", async () => {
    const prevAuto = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "0";
    try {
      const queriedSql: string[] = [];
      let upsertRecipesCalled = false;

      const queryRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        queriedSql.push(sql);
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
          return [{ version: 1, status: "ok", summary: { stream_hash: "same-hash", cost_basis_param_1024: 0 } }];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-master'")) {
          return [{ prev_hash: "same-hash", prev_param_1024: "0" }];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'pos-recipes'")) {
          // Simulasikan stream_hash pos-recipes SAMA persis dengan run sebelumnya, namun harga bahan baru saja berubah!
          return [{ prev_hash: posRecipesHashMatch, prev_param_1024: "0" }];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'all'")) {
          return [];
        }
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
          return [{ version: 2 }];
        }
        if (sql.includes("to_regclass('public.vhp_stores')")) {
          return [{ has_stores: "vhp_stores", has_items: "vhp_master_items" }];
        }
        if (sql.includes("INSERT INTO public.vhp_master_items")) {
          return [{ item_code: "2200010" }];
        }
        if (sql.includes("to_regclass('public.vhp_recipe_lines')") && !sql.includes("vhp_pos_daily_sales_audit") && !sql.includes("vhp_recipes")) {
          return [{ has_lin: "vhp_recipe_lines", has_cons: "vhp_pos_daily_consumption", has_art: "vhp_pos_articles" }];
        }
        if (sql.includes("FROM public.vhp_pos_articles pa") && sql.includes("stock_art_no")) {
          return [{ hit: true }];
        }
        if (sql.includes("to_regclass('public.vhp_pos_articles')") && sql.includes("to_regclass('public.vhp_recipes')")) {
          return [{ has_art: "vhp_pos_articles", has_rez: "vhp_recipes", has_lin: "vhp_recipe_lines", has_master: "vhp_master_items" }];
        }
        if (sql.includes("INSERT INTO public.vhp_recipes")) {
          upsertRecipesCalled = true;
          return [{ recipe_no: 500 }];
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
        if (sql.includes("GROUP BY date_trunc('month', sale_date)")) {
          return [];
        }
        return [];
      };
      const executeRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("INSERT INTO public.vhp_recipes")) upsertRecipesCalled = true;
        return 1;
      };
      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const posRecipesStream = {
        cost_basis_param_1024: 0,
        departments: [{ dept_no: 4, name: "Sunset Grill" }],
        pos_subgroups: [{ dept_no: 4, subgroup_no: 1, name: "Beverage" }],
        pos_articles: [
          {
            dept_no: 4,
            art_no: 201,
            name: "Bir Botol",
            subgroup_no: 1,
            main_group_no: 2,
            unit_price: 45000,
            art_type: 0,
            recipe_no: 0,
            stock_art_no: 2200010,
            store_no: "29",
            is_open_item: false,
            is_active: true,
          },
        ],
        recipes: [
          {
            recipe_no: 500,
            name: "AYAM BAKAR",
            category_no: 1,
            portion: 1,
            raw_portion: 1,
            batch_cost_vhp: 15000,
            unit_cost_vhp: 15000,
            created_date: null,
            modified_date: null,
          },
        ],
        recipe_lines: [[500, "1100001", 200, false, 0] as [number, string, number, boolean, number]],
      };
      const posRecipesHashMatch = computePosRecipesHash(posRecipesStream);

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-12-01",
        period_end: "2026-12-10",
        business_date: "2026-12-11",
        fetched_at: "2026-12-11T02:00:00Z",
        streams: {
          inventory_master: {
            cost_basis_param_1024: 0,
            stores: [{ store_no: "29", name: "Sunset Grill" }],
            main_groups: [{ group_no: 2, name: "Beverage" }],
            subgroups: [{ subgroup_no: 22, name: "Beer" }],
            items: [
              {
                item_code: "2200010",
                name: "Bir Botol 330ml",
                main_group_no: 2,
                subgroup_no: 22,
                unit: "Btl",
                delivery_unit: null,
                content: 1,
                vk_preis: 22000,
                ek_aktuell: 22000,
                ek_letzter: 22000,
              },
            ],
          },
          pos_recipes: posRecipesStream,
        },
      });

      const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(res.ok).toBe(true);
      expect(queriedSql.some((s) => s.includes("FROM public.vhp_pos_articles pa") && s.includes("stock_art_no"))).toBe(true);
      expect(upsertRecipesCalled).toBe(true);
    } finally {
      if (prevAuto === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAuto;
    }
  });

  it("historical backfill menyimpan operational_hash di last_backfill agar tarikan bulan lalu identik menjadi no-op dan perubahan Rp 1 langsung memutakhirkan", async () => {
    const syncRows = new Map<string, Record<string, unknown>>([
      [
        "all",
        {
          version: 10,
          status: "ok",
          business_date: "2026-12-15",
          period_start: "2026-12-01",
          period_end: "2026-12-14",
          content_hash: "dec-head-hash",
          summary: { operational_hash: "dec-op-hash", receiving_hash: "dec-rcv-hash" },
          error: null,
        },
      ],
      [
        "fo-turnover",
        {
          version: 10,
          status: "ok",
          business_date: "2026-12-15",
          period_start: "2026-12-01",
          period_end: "2026-12-14",
          content_hash: "dec-fo-hash",
          summary: { report_date: "2026-12-14" },
          error: null,
        },
      ],
    ]);
    let meetingInserts = 0;

    const makePayload = (dayNet: number) =>
      vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        business_date: "2026-12-15",
        fetched_at: "2026-12-15T02:00:00Z",
        streams: {
          fo_turnover: {
            report_date: "2026-11-30",
            grand_total_turnover: { day_net: dayNet, day_gross: dayNet, mtd_net: dayNet, mtd_gross: dayNet },
            departments_turnover: [
              { dept_no: 0, name: "Front Office", day_net: dayNet, day_gross: dayNet, mtd_net: dayNet, mtd_gross: dayNet, articles: [] },
            ],
          },
        },
      });

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
        const stream = sql.includes("stream = 'all'") ? "all" : String(values[1] ?? "all");
        const row = syncRows.get(stream);
        return row ? [row] : [];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
        const stream = String(values[values.length - 2] ?? "all");
        const existing = syncRows.get(stream) ?? { version: 0 };
        const nextVer = Number(existing.version ?? 0) + 1;
        // Ambil JSON summary dari parameter (string JSON dimulai dengan "{")
        const sumVal = values.find((v) => typeof v === "string" && v.startsWith("{"));
        const parsedSummary = typeof sumVal === "string" ? (JSON.parse(sumVal) as Record<string, unknown>) : existing.summary;
        syncRows.set(stream, { ...existing, version: nextVer, summary: parsedSummary });
        return [{ version: nextVer }];
      }
      if (sql.includes("INSERT INTO public.weekly_meetings")) {
        meetingInserts++;
        return [{ id: `00000000-0000-4000-8000-00000000000${meetingInserts}` }];
      }
      return [];
    };
    const executeRaw = async () => 0;
    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    // 1. Reconcile Nov pertama -> menulis meeting Nov & menyimpan last_backfill.operational_hash
    const r1 = await ingestVhpCloudPayload(makePayload(5_000_000), PROP_ID, client);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.meetingId).not.toBeNull();
    expect(meetingInserts).toBe(1);
    const allBackfill = (syncRows.get("all")?.summary as { last_backfill?: Record<string, unknown> } | undefined)?.last_backfill;
    expect(typeof allBackfill?.operational_hash).toBe("string");

    // 2. Reconcile Nov kedua identik -> 0 penulisan ulang meeting (no-op / idempotentHit=true)
    const r2 = await ingestVhpCloudPayload(makePayload(5_000_000), PROP_ID, client);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.meetingId).toBeNull();
    expect(r2.idempotentHit).toBe(true);
    expect(meetingInserts).toBe(1);

    // 3. Reconcile Nov ketiga berubah Rp 1 -> langsung menulis ulang meeting Nov!
    const r3 = await ingestVhpCloudPayload(makePayload(5_000_001), PROP_ID, client);
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.meetingId).not.toBeNull();
    expect(meetingInserts).toBe(2);
  });

  it("persistPosAuditAndConsumptionTx dan reconcilePosOutWithObsoleteAlertsTx menulis nama menu terjual 'dari menu ...' ke sheet_hk_movements.note", async () => {
    const { reconcilePosOutWithObsoleteAlertsTx } = await import("./pos-audit-persist");

    // 1. persistPosAuditAndConsumptionTx
    const persistValues: unknown[] = [];
    const txPersist = {
      $queryRaw: async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
          return [{ input_mode: "web" }];
        }
        if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT item_code")) {
          return [{ item_code: "2200001" }];
        }
        if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
          persistValues.push(...values);
          return [{ id: "33333333-3333-4333-8333-333333333333", vhp_source_hash: "hash-bar-water" }];
        }
        return [];
      },
      $executeRaw: async () => 0,
    } as unknown as PrismaClient;

    await persistPosAuditAndConsumptionTx(txPersist, {
      propertyId: PROP_ID,
      dateFrom: "2026-12-19",
      dateTo: "2026-12-19",
      built: {
        auditRows: [],
        consumptionRows: [
          {
            saleDate: "2026-12-19",
            periodMonth: "2026-12-01",
            deptNo: 3,
            outletName: "d'Bar Karaoke & DBC",
            targetStore: "bar",
            itemCode: "2200001",
            itemName: "Air Mineral 330 Ml",
            unit: "Btl",
            contentSnapshot: 1,
            qtyConsumed: 10,
            unitCostSnapshot: 1322.64,
            totalCogs: 13226.4,
            menuBreakdown: [
              {
                artNo: 5108,
                itemName: "Mineral Water 330ml",
                recipeNo: 803007,
                qtySold: 10,
                qtyConsumed: 10,
                cogs: 13226.4,
              },
            ],
            sourceHash: "hash-bar-water",
          },
        ],
      },
      autoPostOut: true,
      todayIso: "2026-12-22",
      actorLabel: "system:test",
    });
    expect(JSON.stringify(persistValues)).toContain(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)",
    );

    // 2. reconcilePosOutWithObsoleteAlertsTx
    const reconcileValues: unknown[] = [];
    const txReconcile = {
      $queryRaw: async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("CASE WHEN c.posted_movement_id IS NOT NULL THEN 'revoke'")) {
          return [
            {
              action: "post",
              id: "44444444-4444-4444-8444-444444444444",
              sale_date: "2026-12-19",
              period_month: "2026-12-01",
              dept_no: 3,
              outlet_name: "d'Bar Karaoke & DBC",
              target_store: "bar",
              item_code: "2201112",
              item_name: "Bacardi Light CK6 750ml",
              unit: "Btl",
              content_snapshot: "1",
              qty_consumed: "0.02",
              unit_cost_snapshot: "375000",
              menu_breakdown: [
                { artNo: 6102, itemName: "Bacardi Cola", recipeNo: 804010, qtySold: 1, qtyConsumed: 0.02, cogs: 7500 },
              ],
              posted_movement_id: null,
              source_hash: "hash-bar-bacardi",
            },
          ];
        }
        if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT item_code")) {
          return [{ item_code: "2201112" }];
        }
        if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
          reconcileValues.push(...values);
          return [{ id: "55555555-5555-4555-8555-555555555555", vhp_source_hash: "hash-bar-bacardi" }];
        }
        return [];
      },
      $executeRaw: async () => 0,
    } as unknown as PrismaClient;

    await reconcilePosOutWithObsoleteAlertsTx(txReconcile, {
      propertyId: PROP_ID,
      periodMonth: "2026-12-01",
      todayIso: "2026-12-22",
      actorLabel: "system:test",
    });
    expect(JSON.stringify(reconcileValues)).toContain(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Bacardi Cola)",
    );
  });

  it("financeStreamSchema menerima domain_catalog bebas PII dan menolak pii_masked=false maupun field PII ekstra", () => {
    const valid = vhpCloudIngestPayloadSchema.safeParse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-24",
      business_date: "2026-12-25",
      fetched_at: "2026-12-25T00:00:00Z",
      streams: {
        finance: {
          pii_masked: true,
          business_date: "2026-12-25",
          summary: {
            gl_main_groups_count: 90,
            gl_fstype_count: 11,
            gl_journal_headers_total: 420,
          },
          domain_catalog: {
            pii_masked: true,
            hotel_departments: [{ dept_no: 1, name: "Front Office" }],
            market_segments: [{ code: 1, group: 1, name: "FIT-TA" }],
            segment_groups: [{ code: 1, name: "Retail" }],
            booking_sources: [{ code: 1, name: "Traveloka" }],
            rate_codes: [{ code: "BAR", description: "Best Available Rate", segment_hint: "Retail" }],
            arrangements_total: 153,
            arrangements_by_category: { "Paket Kamar & Reguler": 73 },
            arrangements_samples: [{ code: "PKG1", description: "Paket Liburan", category: "Paket Kamar & Reguler" }],
            fo_billing_articles_total: 42,
            fo_billing_articles: [{ art_no: 10, name: "Extra Bed", art_type: 0 }],
            payment_methods: ["Cash", "QRIS"],
            fo_divisions: ["Front Office"],
            gl_main_groups_total: 90,
            gl_main_groups_samples: ["Room Revenue"],
            night_audit_reports_total: 30,
            night_audit_reports: [{ rf: 1, title: "Daily Flash Report" }],
            currencies: [{ code: "IDR", name: "RUPIAH" }],
          },
        },
      },
    });
    expect(valid.success).toBe(true);

    const badPii = vhpCloudIngestPayloadSchema.safeParse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-24",
      business_date: "2026-12-25",
      fetched_at: "2026-12-25T00:00:00Z",
      streams: {
        finance: {
          pii_masked: true,
          business_date: "2026-12-25",
          summary: { gl_main_groups_count: 90, gl_fstype_count: 11, gl_journal_headers_total: 420 },
          domain_catalog: {
            pii_masked: false,
            guest_names: ["Budi"],
          },
        },
      },
    });
    expect(badPii.success).toBe(false);

    const extraField = vhpCloudIngestPayloadSchema.safeParse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-24",
      business_date: "2026-12-25",
      fetched_at: "2026-12-25T00:00:00Z",
      streams: {
        finance: {
          pii_masked: true,
          business_date: "2026-12-25",
          summary: { gl_main_groups_count: 90, gl_fstype_count: 11, gl_journal_headers_total: 420 },
          domain_catalog: {
            pii_masked: true,
            unexpected_pii_field: "08123456789",
          },
        },
      },
    });
    expect(extraField.success).toBe(false);
  });
});
