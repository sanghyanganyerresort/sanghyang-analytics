import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildClientXlsxBytes } from "@/lib/export/client-xlsx";
import { reconcileDmlWithVhpPurchases, type DmlReconcileLineInput, type DmlVhpPurchaseRow } from "./dml-vhp-compare";
import {
  areAllSuppliersChecked,
  buildDmlOutletDetailSheet,
  buildDmlOutletsSummarySheet,
  buildDmlOutsideSheet,
  buildDmlReconcileSheet,
  collectDmlSupplierOptions,
  describeDmlSupplierFilter,
  DML_NO_SUPPLIER_TOKEN,
  getReconcileItemVhpSuppliers,
  isDmlSupplierFilterActive,
  matchesDmlSupplierFilter,
  resolveCheckedSuppliersForRule,
  sortDmlOutsideItems,
  sortDmlReconcileItems,
} from "./dml-table-export";

const SAMPLE_LINES: DmlReconcileLineInput[] = [
  {
    row_no: 1,
    outlet: "MAIN KITCHEN",
    item_code: "1109068",
    item_name: "Chicken Nugget 1kg",
    unit: "Kg",
    price: 94794,
    soh: 0,
    qty_req: 2,
    total: 189588,
    purchase_channel: "Sukanda Djaya",
    note: null,
  },
  {
    row_no: 2,
    outlet: "MAIN STORE",
    item_code: "3304007",
    item_name: "Guest Sleeper/Sandal Tamu",
    unit: "Pair",
    price: 1850,
    soh: 0,
    qty_req: 1000,
    total: 1850000,
    purchase_channel: "Adaf safeer",
    note: "belum datang",
  },
  {
    row_no: 3,
    outlet: "BISTRO",
    item_code: "1106068",
    item_name: "Fresh Milk UHT Full Cream 1L (D)",
    unit: "Pack",
    price: 18583,
    soh: 0,
    qty_req: 36,
    total: 668988,
    purchase_channel: "Sukanda Djaya",
    note: null,
  },
  {
    row_no: 4,
    outlet: "SUNSET GRILL",
    item_code: "1106068",
    item_name: "Fresh Milk UHT Full Cream 1L (D)",
    unit: "Pack",
    price: 18583,
    soh: 0,
    qty_req: 24,
    total: 445992,
    purchase_channel: "Sukanda Djaya",
    note: null,
  },
  {
    row_no: 5,
    outlet: "MAIN STORE",
    item_code: "2200003",
    item_name: "Air Mineral 600 Ml",
    unit: "botol",
    price: 1354,
    soh: 0,
    qty_req: 720,
    total: 974880,
    purchase_channel: "Adi Sukses",
    note: null,
  },
  {
    row_no: 6,
    outlet: "MAIN STORE",
    item_code: "1107999",
    item_name: "Minyak Goreng 18L",
    unit: "Jrg",
    price: 300000,
    soh: 0,
    qty_req: 4,
    total: 1200000,
    purchase_channel: "SUKANDA JAYA",
    note: null,
  },
  {
    row_no: 7,
    outlet: "MAIN STORE",
    item_code: "3302199",
    item_name: "Sabun Cuci Online",
    unit: "Jrg",
    price: 75000,
    soh: 0,
    qty_req: 2,
    total: 150000,
    purchase_channel: "Online",
    note: null,
  },
];

const SAMPLE_VHP: DmlVhpPurchaseRow[] = [
  {
    receive_date: "2026-12-28",
    art_no: "1109068",
    description: "Chicken Nugget 1kg",
    unit: "Kg",
    qty: 3,
    amount: 284382,
    supplier_name: "SUKANDA JAYA",
    doc_no: "R1",
    source: "vhp_closed",
  },
  {
    receive_date: "2026-12-28",
    art_no: "3304007",
    description: "Guest Sleeper/Sandal Tamu",
    unit: "Pair",
    qty: 1000,
    amount: 1850000,
    supplier_name: "ADAF SAFEER INDONESIA",
    doc_no: "R2",
    source: "vhp_closed",
  },
  {
    receive_date: "2026-12-28",
    art_no: "1106068",
    description: "Fresh Milk UHT Full Cream 1L (D)",
    unit: "Pack",
    qty: 40,
    amount: 743320,
    supplier_name: "SUKANDA JAYA",
    doc_no: "R3",
    source: "vhp_closed",
  },
  {
    receive_date: "2026-12-29",
    art_no: "1106068",
    description: "Fresh Milk UHT Full Cream 1L (D)",
    unit: "Pack",
    qty: 20,
    amount: 371660,
    supplier_name: "CASH ANYER",
    doc_no: "R4",
    source: "vhp_closed",
  },
  {
    receive_date: "2026-12-29",
    art_no: "2200003",
    description: "Air Mineral 600 Ml",
    unit: "Btl",
    qty: 720,
    amount: null,
    supplier_name: "ADI SUKSES ABADI (VIT)",
    doc_no: "R5",
    source: "vhp_live",
  },
  {
    receive_date: "2026-12-28",
    art_no: "4460045",
    description: "Pertamax",
    unit: "Ltr",
    qty: 20,
    amount: 319000,
    supplier_name: "CASH ANYER",
    doc_no: "R6",
    source: "vhp_closed",
  },
];

const SAMPLE_LATE: DmlVhpPurchaseRow[] = [
  {
    receive_date: "2027-01-03",
    art_no: "3302199",
    description: "Sabun Cuci Online",
    unit: "Jrg",
    qty: 2,
    amount: 150000,
    supplier_name: "CC CORPORATE",
    doc_no: "R9",
    source: "vhp_closed",
  },
];

describe("dml-table-export (Filter Supplier VHP, pengurutan, dan ekspor .xlsx sederhana sesuai tabel)", () => {
  const rec = reconcileDmlWithVhpPurchases({
    listDate: "2026-12-27",
    dmlLines: SAMPLE_LINES,
    vhpPurchases: SAMPLE_VHP,
    lateVhpPurchases: SAMPLE_LATE,
  });

  it("mengumpulkan daftar supplier VHP unik (termasuk multi-supplier, susulan, dan tanpa supplier) dengan jumlah akurat", () => {
    const options = collectDmlSupplierOptions(rec.items.map(getReconcileItemVhpSuppliers));
    expect(options.map((o) => [o.value, o.count])).toEqual([
      ["ADAF SAFEER INDONESIA", 1],
      ["ADI SUKSES ABADI (VIT)", 1],
      ["CASH ANYER", 1],
      ["CC CORPORATE", 1],
      ["SUKANDA JAYA", 2],
      [DML_NO_SUPPLIER_TOKEN, 1],
    ]);
    expect(options.at(-1)?.isEmptyOption).toBe(true);
    expect(options.at(-1)?.label).toBe("Belum ada supplier VHP");
  });

  it("menyaring baris berdasarkan mode semua, ada supplier, tanpa supplier, dan checklist multi-supplier", () => {
    const options = collectDmlSupplierOptions(rec.items.map(getReconcileItemVhpSuppliers));

    expect(isDmlSupplierFilterActive(undefined)).toBe(false);
    expect(isDmlSupplierFilterActive({ mode: "all" })).toBe(false);
    expect(isDmlSupplierFilterActive({ mode: "with_supplier" })).toBe(true);

    // Hanya yang ada supplier VHP -> Minyak Goreng 18L hilang, Sabun Cuci Online (CC CORPORATE) & 4 barang VHP masuk
    const withSupplier = rec.items.filter((it) =>
      matchesDmlSupplierFilter(getReconcileItemVhpSuppliers(it), { mode: "with_supplier" }),
    );
    expect(withSupplier.map((i) => i.itemCode).sort()).toEqual([
      "1106068",
      "1109068",
      "2200003",
      "3302199",
      "3304007",
    ]);

    // Hanya yang tanpa supplier VHP -> hanya Minyak Goreng 18L
    const withoutSupplier = rec.items.filter((it) =>
      matchesDmlSupplierFilter(getReconcileItemVhpSuppliers(it), { mode: "without_supplier" }),
    );
    expect(withoutSupplier.map((i) => i.itemCode)).toEqual(["1107999"]);

    // Pilih 1 supplier "SUKANDA JAYA" -> Chicken Nugget + Fresh Milk (walau Fresh Milk punya 2 supplier)
    const sukanda = rec.items.filter((it) =>
      matchesDmlSupplierFilter(getReconcileItemVhpSuppliers(it), {
        mode: "values",
        selectedSuppliers: ["SUKANDA JAYA"],
      }),
    );
    expect(sukanda.map((i) => i.itemCode).sort()).toEqual(["1106068", "1109068"]);

    // Pilih gabungan supplier + tanpa supplier
    const combined = rec.items.filter((it) =>
      matchesDmlSupplierFilter(getReconcileItemVhpSuppliers(it), {
        mode: "values",
        selectedSuppliers: ["CASH ANYER", DML_NO_SUPPLIER_TOKEN],
      }),
    );
    expect(combined.map((i) => i.itemCode).sort()).toEqual(["1106068", "1107999"]);

    // resolveCheckedSuppliersForRule & areAllSuppliersChecked
    const allChecked = resolveCheckedSuppliersForRule(options, undefined);
    expect(areAllSuppliersChecked(options, allChecked)).toBe(true);
    const onlyWith = resolveCheckedSuppliersForRule(options, { mode: "with_supplier" });
    expect(onlyWith.has(DML_NO_SUPPLIER_TOKEN)).toBe(false);
    expect(onlyWith.has("SUKANDA JAYA")).toBe(true);
    expect(areAllSuppliersChecked(options, onlyWith)).toBe(false);

    // Deskripsi chip aktif
    expect(describeDmlSupplierFilter({ mode: "with_supplier" })).toBe("Ada supplier VHP");
    expect(describeDmlSupplierFilter({ mode: "without_supplier" })).toBe("Belum ada supplier VHP");
    expect(describeDmlSupplierFilter({ mode: "values", selectedSuppliers: ["SUKANDA JAYA"] })).toBe("SUKANDA JAYA");
    expect(
      describeDmlSupplierFilter({ mode: "values", selectedSuppliers: ["SUKANDA JAYA", "CASH ANYER"] }),
    ).toBe("2 supplier");
  });

  it("mengurutkan tabel Cocokkan dengan VHP menurut semua kolom termasuk Supplier VHP (nilai kosong selalu di akhir)", () => {
    const ascSupplier = sortDmlReconcileItems(rec.items, { key: "vhpSupplier", dir: "asc" });
    expect(ascSupplier.map((i) => i.itemCode)).toEqual([
      "3304007", // ADAF SAFEER INDONESIA
      "2200003", // ADI SUKSES ABADI (VIT)
      "1106068", // CASH ANYER, SUKANDA JAYA
      "3302199", // CC CORPORATE
      "1109068", // SUKANDA JAYA
      "1107999", // kosong selalu terakhir
    ]);

    const descSupplier = sortDmlReconcileItems(rec.items, { key: "vhpSupplier", dir: "desc" });
    // Kosong tetap paling akhir meski DESC
    expect(descSupplier.at(-1)?.itemCode).toBe("1107999");
    expect(descSupplier[0]?.itemCode).toBe("1109068");

    // Urut Tanggal VHP ASC -> kosong tetap paling akhir
    const ascDate = sortDmlReconcileItems(rec.items, { key: "vhpInfo", dir: "asc" });
    expect(ascDate.at(-1)?.itemCode).toBe("1107999");
    expect(ascDate[0]?.vhpDates[0]).toBe("2026-12-28");
  });

  it("mengekspor .xlsx tabel Cocokkan dengan VHP secara sederhana (1 sheet tanpa ringkasan) sesuai filter & urutan sort", async () => {
    const filtered = rec.items.filter((it) =>
      matchesDmlSupplierFilter(getReconcileItemVhpSuppliers(it), {
        mode: "values",
        selectedSuppliers: ["SUKANDA JAYA", "ADI SUKSES ABADI (VIT)"],
      }),
    );
    const sorted = sortDmlReconcileItems(filtered, { key: "item", dir: "asc" });
    const sheet = buildDmlReconcileSheet(sorted, "2026-12-27");
    const bytes = buildClientXlsxBytes(sheet);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);

    // Hanya 1 sheet sederhana tanpa baris judul/ringkasan
    expect(wb.worksheets).toHaveLength(1);
    const ws = wb.worksheets[0];
    expect(ws.name).toBe("DML 27-12-2026");
    // 1 header + 3 baris hasil filter = 4 baris total
    expect(ws.rowCount).toBe(4);
    expect(ws.getCell("A1").value).toBe("Kode VHP");
    expect(ws.getCell("B1").value).toBe("Nama Barang");
    expect(ws.getCell("K1").value).toBe("Tanggal VHP");
    expect(ws.getCell("L1").value).toBe("Supplier VHP");
    expect(ws.getCell("M1").value).toBe("Status");

    // Urutan sesuai sort Nama Barang ASC: Air Mineral -> Chicken Nugget -> Fresh Milk
    expect(ws.getCell("B2").value).toBe("Air Mineral 600 Ml");
    expect(ws.getCell("I2").value).toBe("Menunggu tutup hari");
    expect(ws.getCell("L2").value).toBe("ADI SUKSES ABADI (VIT)");

    expect(ws.getCell("B3").value).toBe("Chicken Nugget 1kg");
    expect(ws.getCell("D3").value).toBe(2);
    expect(ws.getCell("G3").value).toBe(3);
    expect(ws.getCell("I3").value).toBe(284382);
    expect(ws.getCell("J3").value).toBe(1);
    expect(ws.getCell("K3").value).toBe("28/12/2026");
    expect(ws.getCell("L3").value).toBe("SUKANDA JAYA");
    expect(ws.getCell("M3").value).toBe("Melebihi");

    expect(ws.getCell("B4").value).toBe("Fresh Milk UHT Full Cream 1L (D)");
    expect(ws.getCell("C4").value).toBe("BISTRO (36), SUNSET GRILL (24)");
  });

  it("mengekspor .xlsx tabel Di Luar DML, Ringkasan per Outlet, dan Rincian Outlet secara sederhana (1 sheet)", async () => {
    const outsideSheet = buildDmlOutsideSheet(rec.outsideDml, "2026-12-27");
    const outsideWb = new ExcelJS.Workbook();
    await outsideWb.xlsx.load(
      Buffer.from(buildClientXlsxBytes(outsideSheet)) as unknown as Parameters<typeof outsideWb.xlsx.load>[0],
    );
    expect(outsideWb.worksheets).toHaveLength(1);
    expect(outsideWb.worksheets[0].rowCount).toBe(2);
    expect(outsideWb.worksheets[0].getCell("A2").value).toBe("4460045");
    expect(outsideWb.worksheets[0].getCell("D2").value).toBe("CASH ANYER");
    expect(outsideWb.worksheets[0].getCell("G2").value).toBe(319000);

    const summarySheet = buildDmlOutletsSummarySheet(
      rec.outlets.map((o) => ({ ...o, otherTotal: 0 })),
      "2026-12-27",
      null,
    );
    const summaryWb = new ExcelJS.Workbook();
    await summaryWb.xlsx.load(
      Buffer.from(buildClientXlsxBytes(summarySheet)) as unknown as Parameters<typeof summaryWb.xlsx.load>[0],
    );
    expect(summaryWb.worksheets).toHaveLength(1);
    expect(summaryWb.worksheets[0].rowCount).toBe(1 + rec.outlets.length);

    const detailSheet = buildDmlOutletDetailSheet(
      "MAIN KITCHEN",
      [
        {
          itemCode: "1109068",
          itemName: "Chicken Nugget 1kg",
          dmlUnit: "Kg",
          outletQtyReq: 2,
          outletTotal: 189588,
          vhpQty: 3,
          vhpUnit: "Kg",
          vhpDates: ["2026-12-28"],
          vhpSuppliers: ["SUKANDA JAYA"],
          status: "matched_more",
          lateTracked: null,
        },
      ],
      "2026-12-27",
    );
    const detailWb = new ExcelJS.Workbook();
    await detailWb.xlsx.load(
      Buffer.from(buildClientXlsxBytes(detailSheet)) as unknown as Parameters<typeof detailWb.xlsx.load>[0],
    );
    expect(detailWb.worksheets).toHaveLength(1);
    expect(detailWb.worksheets[0].rowCount).toBe(2);
    expect(detailWb.worksheets[0].getCell("B2").value).toBe("Chicken Nugget 1kg");
    expect(detailWb.worksheets[0].getCell("I2").value).toBe("SUKANDA JAYA");
  });

  it("menjaga kejujuran '+ berjalan' untuk gabungan tutup hari & hari berjalan, toleransi matched_exact=0, dan normalisasi supplier spasi pada Di Luar DML", async () => {
    const partialRec = reconcileDmlWithVhpPurchases({
      listDate: "2026-12-27",
      dmlLines: [
        {
          row_no: 1,
          outlet: "BISTRO",
          item_code: "1106068",
          item_name: "Fresh Milk 1L",
          unit: "Pack",
          price: 18583,
          soh: 0,
          qty_req: 60,
          total: 1114980,
          purchase_channel: "Sukanda",
          note: null,
        },
        {
          row_no: 2,
          outlet: "MAIN KITCHEN",
          item_code: "1101111",
          item_name: "Toleransi 0.0005",
          unit: "Kg",
          price: 50000,
          soh: 0,
          qty_req: 1,
          total: 50000,
          purchase_channel: "Pasar",
          note: null,
        },
      ],
      vhpPurchases: [
        {
          receive_date: "2026-12-28",
          art_no: "1106068",
          description: "Fresh Milk 1L",
          unit: "Pack",
          qty: 40,
          amount: 743320,
          supplier_name: "SUKANDA JAYA",
          doc_no: "R1",
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-29",
          art_no: "1106068",
          description: "Fresh Milk 1L",
          unit: "Pack",
          qty: 20,
          amount: null,
          supplier_name: "SUKANDA JAYA",
          doc_no: "R2",
          source: "vhp_live",
        },
        {
          receive_date: "2026-12-28",
          art_no: "1101111",
          description: "Toleransi 0.0005",
          unit: "Kg",
          qty: 1.0005,
          amount: 50025,
          supplier_name: "PASAR ANYER",
          doc_no: "R3",
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-28",
          art_no: "9990001",
          description: "Di Luar Gabungan",
          unit: "Pcs",
          qty: 5,
          amount: 100000,
          supplier_name: "   ",
          doc_no: "R4",
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-29",
          art_no: "9990001",
          description: "Di Luar Gabungan",
          unit: "Pcs",
          qty: 2,
          amount: null,
          supplier_name: "   ",
          doc_no: "R5",
          source: "vhp_live",
        },
        {
          receive_date: "2026-12-28",
          art_no: "9990002",
          description: "Di Luar Dengan Supplier",
          unit: "Pcs",
          qty: 3,
          amount: 60000,
          supplier_name: "ADAF SAFEER",
          doc_no: "R6",
          source: "vhp_closed",
        },
      ],
    });

    const recSheet = buildDmlReconcileSheet(partialRec.items, "2026-12-27");
    const recWb = new ExcelJS.Workbook();
    await recWb.xlsx.load(
      Buffer.from(buildClientXlsxBytes(recSheet)) as unknown as Parameters<typeof recWb.xlsx.load>[0],
    );
    const recWs = recWb.worksheets[0];
    const rowByName = new Map<string, number>();
    for (let r = 2; r <= recWs.rowCount; r++) {
      rowByName.set(String(recWs.getCell(`B${r}`).value), r);
    }
    const milkRow = rowByName.get("Fresh Milk 1L")!;
    expect(String(recWs.getCell(`I${milkRow}`).value)).toContain("+ berjalan");
    expect(String(recWs.getCell(`I${milkRow}`).value)).toContain("743.320");

    const tolRow = rowByName.get("Toleransi 0.0005")!;
    expect(recWs.getCell(`J${tolRow}`).value).toBe(0);

    // Di Luar DML: supplier spasi "   " diurutkan paling akhir (ASC & DESC) dan nilai partial menampilkan "+ berjalan"
    const outsideWithWhitespace = [
      { ...partialRec.outsideDml[0], suppliers: ["   "] },
      partialRec.outsideDml[1],
    ];
    const sortedOutsideAsc = sortDmlOutsideItems(outsideWithWhitespace, { key: "supplier", dir: "asc" });
    expect(sortedOutsideAsc[0]?.artNo).toBe("9990002");
    expect(sortedOutsideAsc[1]?.artNo).toBe("9990001");

    const outSheet = buildDmlOutsideSheet(sortedOutsideAsc, "2026-12-27");
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(
      Buffer.from(buildClientXlsxBytes(outSheet)) as unknown as Parameters<typeof outWb.xlsx.load>[0],
    );
    expect(outWb.worksheets[0].getCell("D3").value).toBeNull();
    expect(String(outWb.worksheets[0].getCell("G3").value)).toContain("+ berjalan");

    // Ringkasan per Outlet dengan compareDate menampilkan 7 kolom termasuk kolom pembanding
    const cmpSheet = buildDmlOutletsSummarySheet(
      partialRec.outlets.map((o) => ({ ...o, otherTotal: 250000 })),
      "2026-12-27",
      "2026-12-20",
    );
    expect(cmpSheet.columns).toHaveLength(7);
    expect(cmpSheet.columns[5]?.header).toBe("DML 20/12/2026 (Rp)");
  });
});
