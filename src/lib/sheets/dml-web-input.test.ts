import { describe, expect, it } from "vitest";
import {
  buildDmlCatalog,
  buildDmlCsv,
  DML_CHANNELS,
  DML_OUTLETS,
  formatDmlSheetName,
  suggestNewDmlDate,
  validateDmlLineInput,
} from "./dml-web-input";

describe("dml-web-input", () => {
  it("memformat nama lembar DD-MM-YY dan menyarankan tanggal DML baru yang belum terpakai", () => {
    expect(formatDmlSheetName("2026-12-06")).toBe("06-12-26");
    expect(suggestNewDmlDate(["2026-11-29"], "2026-12-01")).toBe("2026-12-01");
    expect(suggestNewDmlDate(["2026-12-01", "2026-12-02"], "2026-12-01")).toBe("2026-12-03");
    expect(DML_OUTLETS).toContain("MAIN KITCHEN");
    expect(DML_OUTLETS).toContain("BAR");
    expect(DML_OUTLETS).toContain("DBC");
    expect(DML_OUTLETS).toContain("MR");
    expect(DML_CHANNELS).toContain("DARUS PUTRA");
  });

  it("memvalidasi baris DML, menormalkan outlet, mewajibkan catatan saat ubah baris, dan menghitung total otomatis Harga x Diminta", () => {
    const ok = validateDmlLineInput({
      sheetName: "06-12-26",
      outlet: "  main kitchen ",
      itemCode: "1102001",
      itemName: "Ayam Fillet Segar",
      unit: "Kg",
      price: 42000,
      soh: 3,
      qtyReq: 15,
      purchaseChannel: "DARUS PUTRA",
      note: "Pagi jam 07.00",
    });
    expect(ok.error).toBeNull();
    expect(ok.line).toMatchObject({
      sheetName: "06-12-26",
      outlet: "MAIN KITCHEN",
      itemName: "Ayam Fillet Segar",
      unit: "Kg",
      price: 42000,
      soh: 3,
      qtyReq: 15,
      total: 630000,
      purchaseChannel: "DARUS PUTRA",
      note: "Pagi jam 07.00",
      changeNote: null,
    });

    expect(
      validateDmlLineInput({
        sheetName: "06-12-26",
        outlet: "MAIN KITCHEN",
        itemName: "Ayam Fillet Segar",
        changeNote: "a".repeat(301),
      }).error,
    ).toMatch(/maksimal 300/i);

    expect(validateDmlLineInput({ sheetName: "06-12-26", outlet: "", itemName: "Telur" }).error).toMatch(/outlet/i);
    expect(validateDmlLineInput({ sheetName: "06-12-26", outlet: "BISTRO", itemName: "A" }).error).toMatch(/minimal 2/i);
    expect(validateDmlLineInput({ sheetName: "06-12-26", outlet: "BISTRO", itemName: "Telur", price: -500 }).error).toMatch(/negatif/i);
    expect(validateDmlLineInput({ sheetName: "06-12-26", outlet: "BISTRO", itemName: "Telur", qtyReq: -2 }).error).toMatch(/negatif/i);
    expect(validateDmlLineInput({ sheetName: "06-12-26", outlet: "BISTRO", itemName: "Telur", soh: -1 }).error).toMatch(/soh.*negatif/i);
    expect(
      validateDmlLineInput({
        sheetName: "06-12-26",
        lineId: "line-1",
        outlet: "BISTRO",
        itemName: "Telur",
        qtyReq: 5,
        changeNote: "",
      }).error,
    ).toMatch(/alasan perubahan/i);
    expect(
      validateDmlLineInput({
        sheetName: "06-12-26",
        lineId: "line-1",
        outlet: "BISTRO",
        itemName: "Telur",
        qtyReq: 5,
        changeNote: "a".repeat(301),
      }).error,
    ).toMatch(/maksimal 300/i);
    expect(
      validateDmlLineInput({
        sheetName: "06-12-26",
        lineId: "line-1",
        outlet: "BISTRO",
        itemName: "Telur",
        qtyReq: 5,
        changeNote: "Revisi jumlah pesanan dapur",
      }).error,
    ).toBeNull();
  });

  it("menyusun katalog saran barang unik berurut A-Z dengan mengutamakan entri berharga", () => {
    const catalog = buildDmlCatalog([
      { outlet: "BISTRO", item_code: null, item_name: "Telur Ayam", unit: "Kg", price: null, purchase_channel: null },
      { outlet: "MAIN KITCHEN", item_code: "101", item_name: "telur ayam", unit: "Kg", price: 29000, purchase_channel: "CASH ANYER" },
      { outlet: "SUNSET GRILL", item_code: "102", item_name: "Ayam Fillet", unit: "Kg", price: 42000, purchase_channel: "DARUS PUTRA" },
    ]);
    expect(catalog.map((c) => c.item_name)).toEqual(["Ayam Fillet", "telur ayam"]);
    expect(catalog[1].price).toBe(29000);
  });

  it("menghasilkan CSV DML UTF-8 BOM yang siap dibuka di Excel", () => {
    const csv = buildDmlCsv([
      {
        outlet: "MAIN KITCHEN",
        item_code: "1102001",
        item_name: 'Ayam "Fillet" Segar',
        unit: "Kg",
        price: 42000,
        soh: 3,
        qty_req: 15,
        total: 630000,
        purchase_channel: "DARUS PUTRA",
        note: null,
      },
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Outlet,Kode Barang,Nama Barang,Satuan,Harga,Stok (SOH),Diminta,Total,Beli di / Dept,Catatan");
    expect(csv).toContain('MAIN KITCHEN,1102001,"Ayam ""Fillet"" Segar",Kg,42000,3,15,630000,DARUS PUTRA,');
  });
});
