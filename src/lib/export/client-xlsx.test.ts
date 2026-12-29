import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  buildClientXlsxBytes,
  sanitizeExcelFormulaText,
  sanitizeXlsxFilename,
  sanitizeXlsxSheetName,
} from "./client-xlsx";

describe("client-xlsx (pure OOXML .xlsx generator)", () => {
  it("menghasilkan berkas .xlsx valid yang dapat dibaca ulang utuh oleh ExcelJS termasuk angka, UTF-8, dan karakter XML khusus", async () => {
    const bytes = buildClientXlsxBytes({
      name: "DML 27/12/2026: Uji*?[a]",
      columns: [
        { header: "Kode VHP", width: 14 },
        { header: "Nama Barang", width: 30 },
        { header: "Qty", align: "right", numFmt: "decimal" },
        { header: "Nilai (Rp)", align: "right", numFmt: "currency" },
        { header: "Selisih", align: "right", numFmt: "decimal" },
        { header: "Supplier VHP", width: 24 },
      ],
      rows: [
        ["1109068", 'Chicken Nugget <1kg> & "Pedas"', 2.5, 189588, 1, "SUKANDA JAYA"],
        ["2200003", "Air Mineral 600 Ml · Vit", 720, 974880, -2, "ADI SUKSES ABADI (VIT)"],
        [null, "Barang Kosong\u0000Kontrol", null, null, 0, ""],
      ],
    });

    // Magic header ZIP PK\x03\x04
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);

    expect(wb.worksheets).toHaveLength(1);
    const ws = wb.worksheets[0];
    // Nama sheet dibersihkan dari karakter ilegal Excel & <= 31 karakter
    expect(ws.name.length).toBeLessThanOrEqual(31);
    expect(ws.name).not.toMatch(/[[\]:*?/\\]/);

    // Header baris 1 bold & isi persis
    expect(ws.getRow(1).values).toEqual([
      undefined,
      "Kode VHP",
      "Nama Barang",
      "Qty",
      "Nilai (Rp)",
      "Selisih",
      "Supplier VHP",
    ]);
    expect(ws.getCell("A1").font?.bold).toBe(true);

    // Baris data: angka tetap angka asli (termasuk negatif -2 dan nol 0), karakter XML/UTF-8 utuh
    expect(ws.getCell("A2").value).toBe("1109068");
    expect(ws.getCell("B2").value).toBe('Chicken Nugget <1kg> & "Pedas"');
    expect(ws.getCell("C2").value).toBe(2.5);
    expect(ws.getCell("D2").value).toBe(189588);
    expect(ws.getCell("E2").value).toBe(1);
    expect(ws.getCell("F2").value).toBe("SUKANDA JAYA");

    expect(ws.getCell("B3").value).toBe("Air Mineral 600 Ml · Vit");
    expect(ws.getCell("E3").value).toBe(-2);
    expect(ws.getCell("F3").value).toBe("ADI SUKSES ABADI (VIT)");

    // Kontrol karakter ilegal XML dibuang bersih; null jadi kosong; 0 tetap angka 0
    expect(ws.getCell("A4").value).toBeNull();
    expect(ws.getCell("B4").value).toBe("Barang KosongKontrol");
    expect(ws.getCell("E4").value).toBe(0);
  });

  it("menetralisir injeksi rumus Excel pada sel teks & header termasuk spasi/format Unicode tanpa merusak angka negatif", async () => {
    expect(sanitizeExcelFormulaText("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(sanitizeExcelFormulaText('+HYPERLINK("http://evil")')).toBe('\'+HYPERLINK("http://evil")');
    expect(sanitizeExcelFormulaText("-1+1")).toBe("'-1+1");
    expect(sanitizeExcelFormulaText("@SUM(A1:A9)")).toBe("'@SUM(A1:A9)");
    expect(sanitizeExcelFormulaText("  =1+1")).toBe("'  =1+1");
    expect(sanitizeExcelFormulaText("\u00A0=1+1")).toBe("'\u00A0=1+1");
    expect(sanitizeExcelFormulaText("\u200B=CMD|' /C calc'!A0")).toBe("'\u200B=CMD|' /C calc'!A0");
    expect(sanitizeExcelFormulaText("\uFEFF=1+1")).toBe("'\uFEFF=1+1");
    expect(sanitizeExcelFormulaText("\u3000=1+1")).toBe("'\u3000=1+1");
    expect(sanitizeExcelFormulaText("\n=1+1")).toBe("'\n=1+1");
    expect(sanitizeExcelFormulaText("\nfoo")).toBe("'\nfoo");
    expect(sanitizeExcelFormulaText("\tfoo")).toBe("'\tfoo");
    expect(sanitizeExcelFormulaText("\rfoo")).toBe("'\rfoo");
    expect(sanitizeExcelFormulaText("SUKANDA JAYA")).toBe("SUKANDA JAYA");

    const bytes = buildClientXlsxBytes({
      name: "Keamanan",
      columns: [
        { header: "\u00A0=HDR_INJECT" },
        { header: "Selisih Angka", numFmt: "decimal" },
        { header: "Non Finite", numFmt: "decimal" },
      ],
      rows: [
        ["\u200B=1+1", -5, Number.NaN],
        ["aman", 0, Number.POSITIVE_INFINITY],
        ["aman 2", -0, Number.NEGATIVE_INFINITY],
      ],
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.worksheets[0];
    expect(ws.getCell("A1").value).toBe("'\u00A0=HDR_INJECT");
    expect(ws.getCell("A2").value).toBe("'\u200B=1+1");
    expect(ws.getCell("B2").value).toBe(-5);
    // NaN / Infinity / -Infinity menjadi sel kosong (bukan teks literal 'NaN'/'-Infinity')
    expect(ws.getCell("C2").value).toBeNull();
    expect(ws.getCell("C3").value).toBeNull();
    expect(ws.getCell("B4").value).toBe(0);
    expect(ws.getCell("C4").value).toBeNull();
  });

  it("mendukung lebih dari 26 kolom (AA, AB), batas nama sheet (emoji/History), batas 32.767 karakter, dan sanitasi nama berkas Windows", async () => {
    expect(sanitizeXlsxSheetName("  []*?:/\\  ")).toBe("Data");
    expect(sanitizeXlsxSheetName("History")).toBe("Data History");
    expect(sanitizeXlsxSheetName("Nama Sheet Yang Sangat Panjang Sekali Melebihi Batas 31").length).toBeLessThanOrEqual(31);
    expect(sanitizeXlsxSheetName("ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890")).toHaveLength(31);
    // Pemotongan berbasis code point tidak menghasilkan surrogate rusak (\uFFFD)
    const emojiName = sanitizeXlsxSheetName("123456789012345678901234567890🔥");
    expect(emojiName).not.toContain("\uFFFD");
    expect(Array.from(emojiName).length).toBeLessThanOrEqual(31);

    expect(sanitizeXlsxFilename("DML 27/12/2026: Outlet/Main")).toBe("DML_27-12-2026_Outlet_Main.xlsx");
    expect(sanitizeXlsxFilename("laporan.xlsx")).toBe("laporan.xlsx");
    expect(sanitizeXlsxFilename("laporan.xlsx ")).toBe("laporan.xlsx");
    expect(sanitizeXlsxFilename("   .xlsx  ")).toBe("export.xlsx");
    expect(sanitizeXlsxFilename("CON.xlsx")).toBe("_CON.xlsx");
    expect(sanitizeXlsxFilename("NUL")).toBe("_NUL.xlsx");
    expect(sanitizeXlsxFilename(`${"a".repeat(119)}.bcde`)).not.toMatch(/\.\.xlsx$/);
    expect(sanitizeXlsxFilename("../../etc/passwd")).toBe("etc_passwd.xlsx");

    const cols = Array.from({ length: 28 }, (_, i) => ({ header: `Kolom ${i + 1}` }));
    const row = Array.from({ length: 28 }, (_, i) => i + 1);
    const bytes = buildClientXlsxBytes({ name: "Lebar", columns: cols, rows: [row] });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.worksheets[0];
    expect(ws.getCell("AA1").value).toBe("Kolom 27");
    expect(ws.getCell("AB2").value).toBe(28);

    const longBytes = buildClientXlsxBytes({
      name: "Panjang",
      columns: [{ header: "Catatan" }],
      rows: [["x".repeat(35_000)]],
    });
    const wbLong = new ExcelJS.Workbook();
    await wbLong.xlsx.load(Buffer.from(longBytes) as unknown as Parameters<typeof wbLong.xlsx.load>[0]);
    expect(String(wbLong.worksheets[0].getCell("A2").value).length).toBe(32_767);

    const emptyBytes = buildClientXlsxBytes({ name: "Kosong", columns: [{ header: "Nama" }], rows: [] });
    const wbEmpty = new ExcelJS.Workbook();
    await wbEmpty.xlsx.load(Buffer.from(emptyBytes) as unknown as Parameters<typeof wbEmpty.xlsx.load>[0]);
    expect(wbEmpty.worksheets[0].rowCount).toBe(1);
    expect(wbEmpty.worksheets[0].getCell("A1").value).toBe("Nama");
  });
});
