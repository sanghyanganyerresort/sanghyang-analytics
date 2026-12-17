import { describe, expect, it } from "vitest";
import {
  buildDmlReconciliationCsv,
  computeDmlLateTrackingWindow,
  computeDmlVhpWindow,
  DML_GOOGLE_SHEET_MIN_DATE,
  filterActiveGoogleSheetDml,
  filterLateVhpRowsForDmlLines,
  isDmlOnlinePurchaseChannel,
  mergeVhpPurchaseSources,
  normalizeDmlArticleCode,
  reconcileDmlWithVhpPurchases,
  resolveDmlMinListDate,
  type DmlReconcileLineInput,
  type DmlVhpPurchaseRow,
} from "./dml-vhp-compare";

describe("dml-vhp-compare", () => {
  describe("resolveDmlMinListDate", () => {
    it("menetapkan batas minimal bawaan 2026-12-13 saat env kosong atau masih di tanggal lama (mis. 2026-11-01)", () => {
      expect(resolveDmlMinListDate(undefined)).toBe("2026-12-13");
      expect(resolveDmlMinListDate("")).toBe("2026-12-13");
      expect(resolveDmlMinListDate("2026-11-01")).toBe("2026-12-13");
      expect(resolveDmlMinListDate("2026-12-06")).toBe("2026-12-13");
      expect(resolveDmlMinListDate("2026-12-13")).toBe(DML_GOOGLE_SHEET_MIN_DATE);
    });

    it("menghormati env DML_MIN_LIST_DATE yang lebih baru dari 2026-12-13 dan menolak tanggal tidak sah", () => {
      expect(resolveDmlMinListDate("2027-01-01")).toBe("2027-01-01");
      expect(() => resolveDmlMinListDate("13-12-2026")).toThrow(/YYYY-MM-DD/);
      expect(() => resolveDmlMinListDate("2026-02-30")).toThrow(/tidak sah/i);
    });
  });

  describe("filterActiveGoogleSheetDml", () => {
    it("hanya mempertahankan lembar Google Sheet mulai 13 Des 2026 ke depan dan membuang lembar web serta arsip lama", () => {
      const sheets = [
        { sheet_name: "01-11-26", list_date: "2026-11-01" },
        { sheet_name: "06-12-26", list_date: "2026-12-06" },
        { sheet_name: "03-12-26", list_date: "2026-12-03" },
        { sheet_name: "13-12-26", list_date: "2026-12-13" },
        { sheet_name: "16-12-26", list_date: "2026-12-16" },
        { sheet_name: "20-12-26", list_date: "2026-12-20" },
      ];
      const modes: Record<string, "sheet" | "web"> = {
        "01-11-26": "sheet",
        "06-12-26": "sheet",
        "03-12-26": "web",
        "13-12-26": "sheet",
        "16-12-26": "web",
        "20-12-26": "sheet",
      };
      const active = filterActiveGoogleSheetDml(sheets, modes);
      expect(active.map((s) => s.sheet_name)).toEqual(["20-12-26", "13-12-26"]);
    });
  });

  describe("computeDmlVhpWindow", () => {
    it("menghitung periode pembelian VHP H+1 s.d. H+5 secara tepat, termasuk lintas bulan, tahun, dan kabisat", () => {
      expect(computeDmlVhpWindow("2026-12-13")).toEqual({
        dateFrom: "2026-12-14",
        dateTo: "2026-12-18",
      });
      expect(computeDmlVhpWindow("2026-12-20")).toEqual({
        dateFrom: "2026-12-21",
        dateTo: "2026-12-25",
      });
      expect(computeDmlVhpWindow("2026-12-27")).toEqual({
        dateFrom: "2026-12-28",
        dateTo: "2027-01-01",
      });
      expect(computeDmlVhpWindow("2028-02-27")).toEqual({
        dateFrom: "2028-02-28",
        dateTo: "2028-03-03",
      });
    });

    it("menolak tanggal DML yang tidak valid", () => {
      expect(() => computeDmlVhpWindow("13-12-26")).toThrow(/YYYY-MM-DD/);
      expect(() => computeDmlVhpWindow("2026-13-01")).toThrow(/tidak sah/i);
    });
  });

  describe("normalizeDmlArticleCode", () => {
    it("membuang nol di depan kode artikel numerik VHP dan membersihkan nilai kosong", () => {
      expect(normalizeDmlArticleCode("001104003")).toBe("1104003");
      expect(normalizeDmlArticleCode(" 1104003 ")).toBe("1104003");
      expect(normalizeDmlArticleCode("0000")).toBeNull();
      expect(normalizeDmlArticleCode("")).toBeNull();
      expect(normalizeDmlArticleCode(null)).toBeNull();
      expect(normalizeDmlArticleCode("ab-12")).toBe("AB-12");
    });
  });

  describe("mergeVhpPurchaseSources", () => {
    it("menggabungkan weekly_purchase_lines dan in_vhp tanpa menghitung ganda tanggal tutup hari sambil menyertakan hari berjalan", () => {
      const merged = mergeVhpPurchaseSources(
        [
          {
            receive_date: "2026-12-14",
            supplier_name: "CASH ANYER",
            art_no: "003302143",
            description: "Rinso Matic @5 Liter",
            unit: "Jrg",
            qty: 1,
            amount: 22550,
          },
          {
            receive_date: "2026-12-14",
            supplier_name: "CASH ANYER",
            art_no: "003302143",
            description: "Rinso Matic @5 Liter",
            unit: "Jrg",
            qty: 1.5,
            amount: 32450,
          },
        ],
        [
          // Duplikat tanggal 14 Des yang sudah ada di weekly_purchase_lines -> harus dilewati
          {
            movement_date: "2026-12-14",
            item_code: "3302143",
            item_name: "Rinso Matic @5 Liter",
            unit: "Jrg",
            qty_in: 2.5,
            vhp_supplier: "CASH ANYER",
            vhp_doc_no: "P261214001",
            vhp_delivery_note: null,
          },
          // Hari berjalan 16 Des belum ada di weekly_purchase_lines -> harus masuk (termasuk 2 pengiriman barang sama)
          {
            movement_date: "2026-12-16",
            item_code: "1104003",
            item_name: "Bawang Putih",
            unit: "Kg",
            qty_in: 2,
            vhp_supplier: "DARUS PUTRA",
            vhp_doc_no: "P261214006",
            vhp_delivery_note: "I261216001",
          },
          {
            movement_date: "2026-12-16",
            item_code: "1104003",
            item_name: "Bawang Putih",
            unit: "Kg",
            qty_in: 1.5,
            vhp_supplier: "DARUS PUTRA",
            vhp_doc_no: "P261214007",
            vhp_delivery_note: "I261216002",
          },
        ],
      );

      expect(merged).toHaveLength(4);
      const dec14 = merged.filter((r) => r.receive_date === "2026-12-14");
      expect(dec14.reduce((s, r) => s + r.qty, 0)).toBe(2.5);
      expect(dec14.every((r) => r.source === "vhp_closed" && r.amount !== null)).toBe(true);

      const dec16 = merged.filter((r) => r.receive_date === "2026-12-16");
      expect(dec16).toHaveLength(2);
      expect(dec16.reduce((s, r) => s + r.qty, 0)).toBe(3.5);
      expect(dec16.every((r) => r.source === "vhp_live" && r.amount === null)).toBe(true);
    });
  });

  describe("reconcileDmlWithVhpPurchases", () => {
    const sampleDml: DmlReconcileLineInput[] = [
      // Barang diminta gabungan 2 outlet -> 3 + 0.5 = 3.5 Kg (sesuai VHP)
      {
        row_no: 1,
        outlet: "MAIN KITCHEN",
        item_code: "1104003",
        item_name: "Bawang Putih",
        unit: "Kg",
        price: 34500,
        soh: 0.8,
        qty_req: 3,
        total: 103500,
        purchase_channel: "DARUS PUTRA",
        note: null,
      },
      {
        row_no: 2,
        outlet: "SUNSET GRILL",
        item_code: "1104003",
        item_name: "Bawang Putih",
        unit: "Kg",
        price: 34500,
        soh: 0.2,
        qty_req: 0.5,
        total: 17250,
        purchase_channel: "DARUS PUTRA",
        note: null,
      },
      // Sebagian / kurang: diminta 7 Kg, dibeli 2.5 Kg
      {
        row_no: 3,
        outlet: "MAIN KITCHEN",
        item_code: "1104005",
        item_name: "Bawang Bombay",
        unit: "Kg",
        price: 26250,
        soh: 1,
        qty_req: 7,
        total: 183750,
        purchase_channel: "DARUS PUTRA",
        note: null,
      },
      // Melebihi: diminta 7 Kg, dibeli 7.05 Kg
      {
        row_no: 4,
        outlet: "SUNSET GRILL",
        item_code: "1101062",
        item_name: "Ikan Gurame Hidup",
        unit: "Kg",
        price: 65000,
        soh: 0,
        qty_req: 7,
        total: 455000,
        purchase_channel: "CASH ANYER",
        note: null,
      },
      // Beda satuan sheet (Carton) vs VHP (Btl), qty sama 360
      {
        row_no: 5,
        outlet: "MAIN STORE",
        item_code: "2200003",
        item_name: "Air Mineral 600 Ml",
        unit: "Carton",
        price: 1354,
        soh: 120,
        qty_req: 360,
        total: 487440,
        purchase_channel: "ADI SUKSES",
        note: null,
      },
      // Belum dibeli (punya kode)
      {
        row_no: 6,
        outlet: "MAIN STORE",
        item_code: "1107999",
        item_name: "Minyak Goreng 18L",
        unit: "Jrg",
        price: 310000,
        soh: 2,
        qty_req: 4,
        total: 1240000,
        purchase_channel: "SUKANDA JAYA",
        note: null,
      },
      // Tanpa kode VHP (belum dibeli)
      {
        row_no: 7,
        outlet: "ENGINEERING",
        item_code: null,
        item_name: "PCB Module ex Oven Microwave",
        unit: "Pcs",
        price: 20000,
        soh: 0,
        qty_req: 1,
        total: 20000,
        purchase_channel: "ONLINE",
        note: "Untuk microwave SG",
      },
    ];

    const sampleVhp: DmlVhpPurchaseRow[] = [
      // Di luar periode (tgl 13 & tgl 19) -> HARUS diabaikan!
      {
        receive_date: "2026-12-13",
        art_no: "001107999",
        description: "Minyak Goreng 18L",
        unit: "Jrg",
        qty: 4,
        amount: 1240000,
        supplier_name: "SUKANDA JAYA",
        doc_no: null,
        source: "vhp_closed",
      },
      {
        receive_date: "2026-12-19",
        art_no: "001107999",
        description: "Minyak Goreng 18L",
        unit: "Jrg",
        qty: 4,
        amount: 1240000,
        supplier_name: "SUKANDA JAYA",
        doc_no: null,
        source: "vhp_closed",
      },
      // Di dalam periode 14-18 Des 2026
      {
        receive_date: "2026-12-16",
        art_no: "1104003",
        description: "Bawang Putih",
        unit: "Kg",
        qty: 3.5,
        amount: null,
        supplier_name: "DARUS PUTRA",
        doc_no: "P261214006",
        source: "vhp_live",
      },
      {
        receive_date: "2026-12-16",
        art_no: "1104005",
        description: "Bawang Bombay",
        unit: "Kg",
        qty: 2.5,
        amount: null,
        supplier_name: "DARUS PUTRA",
        doc_no: "P261214006",
        source: "vhp_live",
      },
      {
        receive_date: "2026-12-14",
        art_no: "001101062",
        description: "Ikan Gurame Hidup",
        unit: "Kg",
        qty: 7.05,
        amount: 458250,
        supplier_name: "CASH ANYER",
        doc_no: null,
        source: "vhp_closed",
      },
      {
        receive_date: "2026-12-15",
        art_no: "002200003",
        description: "Air Mineral 600 Ml",
        unit: "Btl",
        qty: 360,
        amount: 487440,
        supplier_name: "ADI SUKSES ABADI (VIT)",
        doc_no: null,
        source: "vhp_closed",
      },
      // Pembelian VHP di luar DML 13-12-26
      {
        receive_date: "2026-12-15",
        art_no: "004460045",
        description: "Pertamax",
        unit: "Ltr",
        qty: 20,
        amount: 319000,
        supplier_name: "CASH ANYER",
        doc_no: null,
        source: "vhp_closed",
      },
    ];

    it("mencocokkan gabungan lintas outlet, mengabaikan tanggal di luar 14-18, mendeteksi beda satuan, dan mencatat pembelian di luar DML", () => {
      const res = reconcileDmlWithVhpPurchases({
        listDate: "2026-12-13",
        dmlLines: sampleDml,
        vhpPurchases: sampleVhp,
      });

      expect(res.summary.windowStart).toBe("2026-12-14");
      expect(res.summary.windowEnd).toBe("2026-12-18");
      expect(res.summary.dmlLineCount).toBe(7);
      expect(res.summary.dmlUniqueItemCount).toBe(6);
      expect(res.summary.exactCount).toBe(2); // Bawang Putih + Air Mineral 600 Ml
      expect(res.summary.lessCount).toBe(1); // Bawang Bombay
      expect(res.summary.moreCount).toBe(1); // Ikan Gurame
      expect(res.summary.purchasedItemCount).toBe(4);
      expect(res.summary.unpurchasedCount).toBe(2); // Minyak Goreng + PCB Module
      expect(res.summary.unpurchasedEstimateTotal).toBe(1260000);
      expect(res.summary.fulfillmentRatePct).toBe(66.7);
      expect(res.summary.outsideDmlCount).toBe(1);
      expect(res.summary.outsideDmlClosedAmount).toBe(319000);
      expect(res.summary.vhpTotalClosedAmount).toBe(458250 + 487440 + 319000);
      expect(res.summary.vhpLiveRowCount).toBe(2);
      expect(res.summary.vhpLiveDates).toEqual(["2026-12-16"]);
      expect(res.summary.vhpCoveredDates).toEqual(["2026-12-14", "2026-12-15", "2026-12-16"]);
      expect(res.summary.vhpLatestPurchaseDate).toBe("2026-12-16");

      const bawangPutih = res.items.find((i) => i.itemCode === "1104003")!;
      expect(bawangPutih.status).toBe("matched_exact");
      expect(bawangPutih.dmlQty).toBe(3.5);
      expect(bawangPutih.vhpQty).toBe(3.5);
      expect(bawangPutih.qtyDiff).toBe(0);
      expect(bawangPutih.vhpClosedAmount).toBeNull();
      expect(bawangPutih.vhpLiveRowsWithoutAmount).toBe(1);
      expect(bawangPutih.outlets.map((o) => o.outlet)).toEqual(["MAIN KITCHEN", "SUNSET GRILL"]);

      const airMineral = res.items.find((i) => i.itemCode === "2200003")!;
      expect(airMineral.status).toBe("matched_exact");
      expect(airMineral.unitMismatch).toBe(true);
      expect(airMineral.vhpClosedAmount).toBe(487440);

      const bombay = res.items.find((i) => i.itemCode === "1104005")!;
      expect(bombay.status).toBe("matched_less");
      expect(bombay.qtyDiff).toBe(-4.5);

      const gurame = res.items.find((i) => i.itemCode === "1101062")!;
      expect(gurame.status).toBe("matched_more");
      expect(gurame.qtyDiff).toBe(0.05);

      // Minyak goreng dibeli tgl 13 & 19 (di luar periode 14-18) -> harus tetap unpurchased
      const minyak = res.items.find((i) => i.itemCode === "1107999")!;
      expect(minyak.status).toBe("unpurchased");
      expect(minyak.vhpQty).toBe(0);

      const pcb = res.items.find((i) => !i.hasCode)!;
      expect(pcb.status).toBe("unpurchased");
      expect(pcb.hasCode).toBe(false);

      expect(res.outsideDml).toHaveLength(1);
      expect(res.outsideDml[0].artNo).toBe("4460045");
      expect(res.outsideDml[0].description).toBe("Pertamax");

      // Progres per outlet
      const sgOutlet = res.outlets.find((o) => o.outlet === "SUNSET GRILL")!;
      expect(sgOutlet.lineCount).toBe(2);
      expect(sgOutlet.purchasedLines).toBe(2);
      expect(sgOutlet.fulfillmentPct).toBe(100);

      const engOutlet = res.outlets.find((o) => o.outlet === "ENGINEERING")!;
      expect(engOutlet.purchasedLines).toBe(0);
      expect(engOutlet.unpurchasedLines).toBe(1);
      expect(engOutlet.fulfillmentPct).toBe(0);
    });

    it("menangani lembar kosong tanpa pembagian nol dan mengekspor CSV UTF-8 BOM yang valid", () => {
      const empty = reconcileDmlWithVhpPurchases({
        listDate: "2026-12-20",
        dmlLines: [],
        vhpPurchases: [],
      });
      expect(empty.summary.dmlUniqueItemCount).toBe(0);
      expect(empty.summary.fulfillmentRatePct).toBeNull();
      expect(empty.summary.vhpLatestPurchaseDate).toBeNull();
      expect(empty.items).toEqual([]);
      expect(empty.outsideDml).toEqual([]);

      const nonEmpty = reconcileDmlWithVhpPurchases({
        listDate: "2026-12-13",
        dmlLines: sampleDml.slice(0, 2),
        vhpPurchases: sampleVhp,
      });
      const csv = buildDmlReconciliationCsv(nonEmpty.items);
      expect(csv.startsWith("\uFEFFKode VHP,Nama Barang,")).toBe(true);
      expect(csv).toContain("1104003,Bawang Putih,MAIN KITCHEN (3) + SUNSET GRILL (0.5),3.5,Kg,120750,3.5,Kg,0,,Sesuai,2026-12-16,DARUS PUTRA,DARUS PUTRA");
    });

    it("menghitung jendela pelacakan susulan H+6 s.d. H+30 dan mendeteksi saluran belanja Online", () => {
      expect(computeDmlLateTrackingWindow("2026-12-13")).toEqual({
        dateFrom: "2026-12-19",
        dateTo: "2027-01-12",
      });
      expect(computeDmlLateTrackingWindow("2026-12-20")).toEqual({
        dateFrom: "2026-12-26",
        dateTo: "2027-01-19",
      });
      expect(isDmlOnlinePurchaseChannel(["Online"])).toBe(true);
      expect(isDmlOnlinePurchaseChannel(["ONLINE"])).toBe(true);
      expect(isDmlOnlinePurchaseChannel(["Beli Online Tokopedia"])).toBe(true);
      expect(isDmlOnlinePurchaseChannel(["DARUS PUTRA", "CASH ANYER"])).toBe(false);
      expect(isDmlOnlinePurchaseChannel([null, undefined, ""])).toBe(false);
    });

    it("melacak otomatis tanggal input VHP susulan (H+6..H+30) hanya untuk barang yang belum dibeli di 5 hari tanpa mengubah angka 5 hari", () => {
      const lateVhp: DmlVhpPurchaseRow[] = [
        // Baris dalam 5 hari (18 Des) & baris sebelum DML (12 Des) di lateVhp HARUS diabaikan
        {
          receive_date: "2026-12-18",
          art_no: "001107999",
          description: "Minyak Goreng 18L",
          unit: "Jrg",
          qty: 99,
          amount: 9_999_000,
          supplier_name: "SALAH WINDOW",
          doc_no: null,
          source: "vhp_closed",
        },
        // Minyak Goreng (belum dibeli 14-18) masuk susulan di 22 Des (2 bon hari sama = 4 Jrg), lalu beli rutin lagi 29 Des
        {
          receive_date: "2026-12-22",
          art_no: "001107999",
          description: "Minyak Goreng 18L",
          unit: "Jrg",
          qty: 2,
          amount: 620_000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-22",
          art_no: "001107999",
          description: "Minyak Goreng 18L",
          unit: "Jrg",
          qty: 2,
          amount: 620_000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-29",
          art_no: "001107999",
          description: "Minyak Goreng 18L",
          unit: "Jrg",
          qty: 6,
          amount: 1_860_000,
          supplier_name: "SUKANDA JAYA",
          doc_no: null,
          source: "vhp_closed",
        },
        // Barang online tanpa kode (PCB Module) masuk susulan 24 Des (cocok nama persis)
        {
          receive_date: "2026-12-24",
          art_no: "4499001",
          description: "PCB Module ex Oven Microwave",
          unit: "Pcs",
          qty: 1,
          amount: null,
          supplier_name: "CC CORPORATE",
          doc_no: "P261224001",
          source: "vhp_live",
        },
        // Barang yang SUDAH dibeli di 14-18 (Bawang Putih) tidak boleh ditandai lateTracked
        {
          receive_date: "2026-12-21",
          art_no: "1104003",
          description: "Bawang Putih",
          unit: "Kg",
          qty: 5,
          amount: 172_500,
          supplier_name: "DARUS PUTRA",
          doc_no: null,
          source: "vhp_closed",
        },
      ];

      const res = reconcileDmlWithVhpPurchases({
        listDate: "2026-12-13",
        dmlLines: sampleDml,
        vhpPurchases: sampleVhp,
        lateVhpPurchases: lateVhp,
      });

      // Metrik 5 hari tetap murni (tidak tercampur pembelian susulan)
      expect(res.summary.purchasedItemCount).toBe(4);
      expect(res.summary.unpurchasedCount).toBe(2);
      expect(res.summary.fulfillmentRatePct).toBe(66.7);
      expect(res.summary.outsideDmlCount).toBe(1);

      // Metrik Online & Masuk Susulan tercatat akurat
      expect(res.summary.onlineItemCount).toBe(1);
      expect(res.summary.onlinePurchasedCount).toBe(0);
      expect(res.summary.onlineLateTrackedCount).toBe(1);
      expect(res.summary.lateTrackedCount).toBe(2);
      expect(res.summary.lateTrackedEstimateTotal).toBe(1_260_000);
      expect(res.summary.lateWindowStart).toBe("2026-12-19");
      expect(res.summary.lateWindowEnd).toBe("2027-01-12");

      // Minyak Goreng: qty hanya mengambil tanggal pertama susulan (22 Des = 4 Jrg), bukan tercampur 29 Des (6 Jrg)
      const minyak = res.items.find((i) => i.itemCode === "1107999")!;
      expect(minyak.status).toBe("unpurchased");
      expect(minyak.isOnline).toBe(false);
      expect(minyak.lateTracked).toEqual({
        firstDate: "2026-12-22",
        dates: ["2026-12-22", "2026-12-29"],
        qty: 4,
        unit: "Jrg",
        closedAmount: 1_240_000,
        liveRowsWithoutAmount: 0,
        suppliers: ["CC CORPORATE"],
        docs: [],
        receiptCount: 2,
        daysAfterDml: 9,
        matchedBy: "code",
      });

      // PCB Module (Online, tanpa kode): terlacak susulan di 24 Des (11 hari setelah DML 13 Des)
      const pcb = res.items.find((i) => !i.hasCode)!;
      expect(pcb.status).toBe("unpurchased");
      expect(pcb.isOnline).toBe(true);
      expect(pcb.lateTracked).toEqual({
        firstDate: "2026-12-24",
        dates: ["2026-12-24"],
        qty: 1,
        unit: "Pcs",
        closedAmount: null,
        liveRowsWithoutAmount: 1,
        suppliers: ["CC CORPORATE"],
        docs: ["P261224001"],
        receiptCount: 1,
        daysAfterDml: 11,
        matchedBy: "name",
      });

      // Bawang Putih yang sudah dibeli dalam 5 hari tidak pernah mendapat lateTracked
      const bawangPutih = res.items.find((i) => i.itemCode === "1104003")!;
      expect(bawangPutih.lateTracked).toBeNull();

      // Ekspor CSV menyertakan status, tanggal, dan supplier Masuk Susulan untuk barang yang terlacak
      const csv = buildDmlReconciliationCsv([minyak]);
      expect(csv).toContain("Masuk Susulan (2026-12-22),2026-12-22,CC CORPORATE,SUKANDA JAYA");
    });

    it("mengabaikan tanggal susulan null/tidak sah, menolak offset terbalik, mencegah cocok nama ganda, dan memangkas baris susulan di server", () => {
      expect(() => computeDmlLateTrackingWindow("2026-12-13", 5, 5)).toThrow(/lebih panjang/i);
      expect(() => computeDmlLateTrackingWindow("2026-12-13", 10, 5)).toThrow(/lebih panjang/i);

      const dirtyLate: DmlVhpPurchaseRow[] = [
        // Tanggal null, tidak sah, dan ada sufiks jam -> HARUS diabaikan tanpa melempar galat
        {
          receive_date: null as unknown as string,
          art_no: "001107999",
          description: "Minyak Goreng 18L",
          unit: "Jrg",
          qty: 4,
          amount: 1_240_000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-32",
          art_no: "001107999",
          description: "Minyak Goreng 18L",
          unit: "Jrg",
          qty: 4,
          amount: 1_240_000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-20T08:00:00Z",
          art_no: "001107999",
          description: "Minyak Goreng 18L",
          unit: "Jrg",
          qty: 4,
          amount: 1_240_000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-22",
          art_no: "001107999",
          description: "Minyak Goreng 18L",
          unit: "Jrg",
          qty: 4,
          amount: 1_240_000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
        // Dua kode berbeda memakai nama PCB Module -> ambigu untuk baris tanpa kode -> harus tetap null
        {
          receive_date: "2026-12-24",
          art_no: "4499001",
          description: "PCB Module ex Oven Microwave",
          unit: "Pcs",
          qty: 1,
          amount: 20_000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-25",
          art_no: "4499002",
          description: "PCB Module ex Oven Microwave",
          unit: "Pcs",
          qty: 1,
          amount: 20_000,
          supplier_name: "CC CORPORATE",
          doc_no: null,
          source: "vhp_closed",
        },
        // Barang tak tercantum di DML sama sekali
        {
          receive_date: "2026-12-23",
          art_no: "9999999",
          description: "Barang Lain Di Luar DML",
          unit: "Pcs",
          qty: 5,
          amount: 50_000,
          supplier_name: "CASH",
          doc_no: null,
          source: "vhp_closed",
        },
      ];

      const pruned = filterLateVhpRowsForDmlLines(sampleDml, dirtyLate);
      expect(pruned.some((r) => r.art_no === "9999999")).toBe(false);
      expect(pruned.some((r) => r.art_no === "001107999")).toBe(true);
      expect(pruned.some((r) => r.art_no === "4499001")).toBe(true);

      const res = reconcileDmlWithVhpPurchases({
        listDate: "2026-12-13",
        dmlLines: sampleDml,
        vhpPurchases: sampleVhp,
        lateVhpPurchases: pruned,
      });
      const minyak = res.items.find((i) => i.itemCode === "1107999")!;
      expect(minyak.lateTracked?.dates).toEqual(["2026-12-22"]);
      expect(minyak.lateTracked?.qty).toBe(4);
      // PCB Module tanpa kode punya 2 kandidat kode berbeda -> tidak boleh nebak
      const pcb = res.items.find((i) => !i.hasCode)!;
      expect(pcb.lateTracked).toBeNull();
    });
  });
});
