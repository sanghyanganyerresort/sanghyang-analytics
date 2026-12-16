import { describe, expect, it } from "vitest";
import {
  buildDmlReconciliationCsv,
  computeDmlVhpWindow,
  DML_GOOGLE_SHEET_MIN_DATE,
  filterActiveGoogleSheetDml,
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
  });
});
