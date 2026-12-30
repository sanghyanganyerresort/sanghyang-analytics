import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildClientXlsxBytes } from "@/lib/export/client-xlsx";
import type { GmOutgoingDiscrepancy } from "./daily-monitor";
import {
  buildPantauanOutgoingXlsxFilename,
  buildPantauanOutgoingXlsxSheet,
} from "./outgoing-export";

function makeRow(overrides: Partial<GmOutgoingDiscrepancy> = {}): GmOutgoingDiscrepancy {
  return {
    key: "2026-12-01|bar|dbc|2201001",
    transferDate: "2026-12-01",
    fromStore: "bar",
    toStore: "dbc",
    fromStoreLabel: "Bar",
    toStoreLabel: "DBC",
    itemCode: "2201001",
    itemName: "Beer Bintang Can 330Ml",
    unit: "Can",
    manualQty: 10,
    vhpQty: 0,
    diffQty: 10,
    kind: "only_manual",
    kindLabel: "Belum diinput di VHP",
    docNos: [],
    actorUsernames: ["supomo"],
    actorLabel: "Supomo",
    departmentLabel: "D'Bar",
    summarySentence: "Supomo melakukan Outgoing manual Bar -> DBC · Beer Bintang Can 330Ml (10 Can) pada 01/12/2026.",
    ...overrides,
  };
}

describe("Ekspor Excel (.xlsx) Outgoing Manual Belum Masuk VHP (/pantauan-harian)", () => {
  it("menghasilkan berkas .xlsx sah terbaca ExcelJS dengan 9 kolom persis, seluruh 75 baris tanpa terpotong 25, kolom Departemen akurat, angka numerik, dan sanitasi rumus", async () => {
    const sampleRows: GmOutgoingDiscrepancy[] = [
      makeRow({
        key: "r-supomo",
        transferDate: "2026-12-01",
        actorUsernames: ["supomo"],
        actorLabel: "Supomo",
        departmentLabel: "D'Bar",
        fromStore: "bar",
        toStore: "dbc",
        fromStoreLabel: "Bar",
        toStoreLabel: "DBC",
        itemCode: "2201001",
        itemName: "Beer Bintang Can 330Ml",
        manualQty: 10,
        unit: "Can",
      }),
      makeRow({
        key: "r-farras",
        transferDate: "2026-12-01",
        actorUsernames: ["farras"],
        actorLabel: "Farras",
        departmentLabel: "Developer / IT",
        fromStore: "dbc",
        toStore: "bar",
        fromStoreLabel: "DBC",
        toStoreLabel: "Bar",
        itemCode: "001234",
        itemName: "=CMD|' /C calc'!A0",
        manualQty: 0.13,
        unit: "Barel",
        kind: "qty_mismatch",
        kindLabel: "Jumlah berbeda",
        vhpQty: 0.05,
        diffQty: 0.08,
      }),
      makeRow({
        key: "r-amy",
        transferDate: "2026-12-02",
        actorUsernames: ["amy"],
        actorLabel: "Amy",
        departmentLabel: "", //uji fallback dari actorUsernames -> Cost Control
        fromStore: "main",
        toStore: "kitchen",
        fromStoreLabel: "Main Store",
        toStoreLabel: "Kitchen",
        itemCode: "1103018",
        itemName: "Jeruk Lemon Imp",
        manualQty: 2.5,
        unit: null,
      }),
      makeRow({
        key: "r-only-vhp-ignored",
        kind: "only_vhp",
        itemCode: "9999999",
        itemName: "Harus Tersaring",
      }),
      ...Array.from({ length: 72 }, (_, idx) =>
        makeRow({
          key: `r-extra-${idx + 1}`,
          transferDate: `2026-12-${String((idx % 28) + 1).padStart(2, "0")}`,
          actorUsernames: ["fadli"],
          actorLabel: "Fadli",
          departmentLabel: "DBC",
          itemCode: `3301${String(idx).padStart(3, "0")}`,
          itemName: `Barang Tambahan ${idx + 1}`,
          manualQty: idx + 1,
          unit: "Pack",
        }),
      ),
    ];

    const sheet = buildPantauanOutgoingXlsxSheet(sampleRows);
    expect(sheet.name).toBe("Outgoing Belum Masuk VHP");
    expect(sheet.rows).toHaveLength(75); // 3 valid + 72 ekstra; 1 only_vhp disaring

    const bytes = buildClientXlsxBytes(sheet);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);

    const ws = wb.getWorksheet("Outgoing Belum Masuk VHP");
    expect(ws).toBeDefined();
    expect(ws?.rowCount).toBe(76); // 1 header + 75 baris data penuh

    // Cek 9 header persis sesuai pilihan pemilik
    const headers = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => ws?.getRow(1).getCell(c).value);
    expect(headers).toEqual([
      "Tanggal",
      "Penginput",
      "Departemen",
      "Dari → Ke",
      "Kode Barang",
      "Nama Barang",
      "Qty Manual",
      "Satuan",
      "Keterangan",
    ]);

    // Baris 1: Supomo -> D'Bar, Qty numerik 10
    const row1 = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => ws?.getRow(2).getCell(c).value);
    expect(row1).toEqual([
      "01/12/2026",
      "Supomo",
      "D'Bar",
      "Bar → DBC",
      "2201001",
      "Beer Bintang Can 330Ml",
      10,
      "Can",
      "Belum diinput di VHP",
    ]);

    // Baris 2: Farras -> Developer / IT, leading-zero Kode Barang tetap string, injeksi rumus dinetralisir, qty_mismatch lengkap
    const row2 = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => ws?.getRow(3).getCell(c).value);
    expect(row2[1]).toBe("Farras");
    expect(row2[2]).toBe("Developer / IT");
    expect(row2[4]).toBe("001234");
    expect(row2[5]).toBe("'=CMD|' /C calc'!A0");
    expect(row2[6]).toBe(0.13);
    expect(row2[8]).toBe("Jumlah berbeda (VHP 0,05 Barel)");

    // Uji unit ber-spasi di qty_mismatch tidak menghasilkan spasi berlebih
    const spacedSheet = buildPantauanOutgoingXlsxSheet([
      makeRow({ kind: "qty_mismatch", kindLabel: "Jumlah berbeda", vhpQty: 0.5, unit: " Ltr " }),
      makeRow({ kind: "qty_mismatch", kindLabel: "Jumlah berbeda", vhpQty: 2, unit: "   " }),
    ]);
    expect(spacedSheet.rows[0][8]).toBe("Jumlah berbeda (VHP 0,5 Ltr)");
    expect(spacedSheet.rows[1][8]).toBe("Jumlah berbeda (VHP 2)");

    // Baris 3: Amy fallback -> Cost Control, unit null -> sel kosong (tanpa apostrof '- palsu)
    const row3 = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => ws?.getRow(4).getCell(c).value);
    expect(row3[1]).toBe("Amy");
    expect(row3[2]).toBe("Cost Control");
    expect(row3[7] ?? "").toBe("");

    // Pastikan tidak ada baris only_vhp dan tidak ada bocoran nominal rupiah
    let fullText = "";
    ws?.eachRow((r) => {
      fullText += `${JSON.stringify(r.values)}\n`;
    });
    expect(fullText).not.toContain("Harus Tersaring");
    expect(fullText).not.toMatch(/Rp\s*\d/);
  });

  it("membentuk nama file .xlsx yang aman dan menyertakan tanggal DD-MM-YYYY", () => {
    expect(buildPantauanOutgoingXlsxFilename("2026-12-30")).toBe("Outgoing_Manual_Belum_Masuk_VHP_30-12-2026.xlsx");
    expect(buildPantauanOutgoingXlsxFilename("")).toBe("Outgoing_Manual_Belum_Masuk_VHP_export.xlsx");
  });
});
