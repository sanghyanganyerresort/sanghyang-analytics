import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SheetRow } from "./dml-parser";
import { outletDestinationShares, parseOutletTab } from "./outlet-sheets";
import { readWorkbookRows } from "./workbook-reader";

// Exports of the live Google Sheets downloaded 3 Dec 2026 (gitignored business data). The expected
// figures were computed separately with openpyxl from the same files (scratch audit, 3 Dec 2026).
// Skipped on a clean clone or CI instead of failing.
const dir = path.resolve(__dirname, "../../../fixtures/arsip/2026-12-03/sheets");
const fnb = path.join(dir, "fnb.xlsx");
const bar = path.join(dir, "bar.xlsx");
const today = "2026-12-03";

async function parse(file: string, tab: string) {
  const rows = await readWorkbookRows(fs.readFileSync(file), (n) => n === tab);
  const result = parseOutletTab(tab, rows.get(tab)!, today);
  expect(result.months).toHaveLength(1);
  return result.months[0];
}

const sum = (xs: (number | null)[]) => xs.reduce<number>((s, x) => s + (x ?? 0), 0);
const days = (m: Awaited<ReturnType<typeof parse>>) => [...new Set(m.movements.map((x) => x.day))].sort((a, b) => a - b);

describe("Opname outlet dari Google Sheets asli (3 Des 2026)", () => {
  const onFnb = fs.existsSync(fnb) ? it : it.skip;
  const onBar = fs.existsSync(bar) ? it : it.skip;

  onFnb("Kitchen: November, barang ganda digabung, hanya 25-29 Nov terisi, stok minus tidak bernilai", async () => {
    const m = await parse(fnb, "KITCHEN- 2026- gita");
    expect(m.month).toBe("2026-11");
    expect(m.items).toHaveLength(425);
    expect(m.movements).toHaveLength(93);
    expect(days(m)).toEqual([25, 26, 27, 28, 29]);
    expect(sum(m.movements.map((x) => x.qtyOut))).toBeCloseTo(6501.475, 3);
    expect(m.warnings.filter((w) => w.includes("tercatat"))).toHaveLength(8);
    expect(m.warnings.some((w) => w.includes("Agar") && w.includes("#REF!"))).toBe(true);
    const oil = m.items.find((i) => i.itemName.startsWith("Minyak Goreng @18L"))!;
    expect(oil.stockAkhir).toBeCloseTo(-3360.86, 2);
    expect(oil.stockValue).toBeNull();
    expect(m.items.every((i) => (i.stockValue ?? 0) >= 0)).toBe(true);
  }, 120_000);

  onFnb("SG Food: 1-30 Nov, keluar dibagi Pemakaian dan Transfer", async () => {
    const m = await parse(fnb, "SG FOOD-2026- sg");
    expect(m.month).toBe("2026-11");
    expect(m.items).toHaveLength(128);
    expect(m.movements).toHaveLength(2134);
    expect(days(m)).toHaveLength(30);
    expect(sum(m.movements.map((x) => x.qtyIn))).toBeCloseTo(644.937, 3);
    expect(sum(m.movements.map((x) => x.qtyOut))).toBeCloseTo(679.393, 3);
    expect(new Set(m.movements.filter((x) => x.qtyOut).map((x) => x.location))).toEqual(new Set(["Pemakaian", "Transfer"]));
    // Bawang Goreng has a stock awal but an empty stok akhir cell: an empty cell is not a mismatch.
    expect(m.items.find((i) => i.itemName.startsWith("Bawang Goreng"))?.stockAkhir).toBeNull();
    expect(m.warnings.some((w) => w.includes("kolom content"))).toBe(false);
  }, 120_000);

  onFnb("SG Bev: tab bernomor hari dibaca sebagai November, terisi sampai 28 Nov", async () => {
    const m = await parse(fnb, "SG BEV-2026- AJO");
    expect(m.month).toBe("2026-11");
    expect(m.items).toHaveLength(89);
    expect(m.movements).toHaveLength(1071);
    expect(days(m).at(-1)).toBe(28);
    expect(sum(m.movements.map((x) => x.qtyIn))).toBeCloseTo(1005.9, 3);
    expect(sum(m.movements.map((x) => x.qtyOut))).toBeCloseTo(996.05, 3);
    // Susu UHT: 7,5 + 42 − 18 = 31,5 while the sheet says 12.
    expect(m.warnings.some((w) => w.includes("Susu UHT") && w.includes("seharusnya"))).toBe(true);
  }, 120_000);

  onFnb("Bistro: daftar barang ada, tanpa gerakan November", async () => {
    const m = await parse(fnb, "BISTRO-2026- bistro");
    expect(m.month).toBe("2026-11");
    expect(m.items).toHaveLength(78);
    expect(m.movements).toHaveLength(0);
  }, 120_000);

  onBar("Bar (dbar): harga dari kolom Cont, penjualan botol dan mixing jadi keluar", async () => {
    const m = await parse(bar, "dbar");
    expect(m.month).toBe("2026-11");
    expect(m.items).toHaveLength(129);
    expect(m.movements).toHaveLength(169);
    expect(days(m).at(-1)).toBe(26);
    expect(sum(m.movements.map((x) => x.qtyIn))).toBe(366);
    expect(sum(m.movements.map((x) => x.qtyOut))).toBe(352);
    // Tequila Herradura stands at -1 bottle (Rp700.000) and is left out of the value.
    expect(m.stats.totalValue).toBeCloseTo(10538066.8, 1);
    expect(m.warnings.filter((w) => w.includes("seharusnya") || w.includes("jumlah harian"))).toEqual([]);
  }, 120_000);

  onBar("DBC: terisi sampai 25 Nov, total cocok dengan jumlah harian", async () => {
    const m = await parse(bar, "DBC");
    expect(m.month).toBe("2026-11");
    expect(m.items).toHaveLength(133);
    expect(m.movements).toHaveLength(277);
    expect(days(m).at(-1)).toBe(25);
    expect(sum(m.movements.map((x) => x.qtyIn))).toBe(948);
    expect(sum(m.movements.map((x) => x.qtyOut))).toBeCloseTo(1143.06, 2);
    expect(m.warnings.filter((w) => w.includes("seharusnya") || w.includes("jumlah harian"))).toEqual([]);
  }, 120_000);
});

const row = (number: number, values: unknown[]): SheetRow => ({ number, values: [undefined, ...values] });
const excelSerial = (isoDate: string) =>
  Math.round((Date.parse(`${isoDate}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000);

describe("parseOutletTab: regresi kontrak & kasus batas (berjalan tanpa berkas privat)", () => {
  it("mengabaikan kolom tanggal lintas bulan (mis. 01/12 di tab November) dan memilih bulan mayoritas", () => {
    const fnbTab: SheetRow[] = [
      row(1, [
        "NO",
        "No Art",
        "ITEM",
        "Price",
        "D-Unit",
        "Stok Awal",
        "IN",
        "TF SG",
        "OUT",
        "Stok Akhir",
        excelSerial("2026-10-31"),
        null,
        null,
        excelSerial("2026-11-02"),
        null,
        null,
        excelSerial("2026-11-03"),
        null,
        null,
        excelSerial("2026-12-01"),
        null,
        null,
      ]),
      row(2, [
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        "IN",
        "TF SG",
        "OUT",
        "IN",
        "TF SG",
        "OUT",
        "IN",
        "TF SG",
        "OUT",
        "IN",
        "TF SG",
        "OUT",
      ]),
      row(3, [
        1,
        1100001,
        "Minyak Goreng",
        25000,
        "Ltr",
        10,
        5,
        1,
        2,
        12,
        99,
        null,
        null,
        5,
        1,
        null,
        null,
        null,
        2,
        88,
        null,
        null,
      ]),
    ];

    const parsed = parseOutletTab("KITCHEN- 2026- gita", fnbTab, "2026-12-08");
    const m = parsed.months[0];
    expect(parsed.undated).toBe(false);
    expect(m.month).toBe("2026-11");
    expect(m.movements).toEqual([
      { itemCode: "1100001", day: 2, date: "2026-11-02", qtyIn: 5, qtyOut: null, location: null },
      { itemCode: "1100001", day: 2, date: "2026-11-02", qtyIn: null, qtyOut: 1, location: "Transfer SG" },
      { itemCode: "1100001", day: 3, date: "2026-11-03", qtyIn: null, qtyOut: 2, location: "Pemakaian" },
    ]);
    expect(m.warnings.some((w) => w.includes("2026-10") && w.includes("di luar bulan 2026-11"))).toBe(true);
    expect(m.warnings.some((w) => w.includes("2026-12") && w.includes("di luar bulan 2026-11"))).toBe(true);
  });

  it("menjaga tab tak bertanggal tetap di November pada 8 Des+ bila hari terisi jauh di depan atau berjangkar arsip", () => {
    const undatedSgBev: SheetRow[] = [
      row(1, ["NO", "No Art", "ITEM", "Price", "D-Unit", "Stok Awal", "IN", "OUT", "Stok Akhir", 28, null]),
      row(2, [null, null, null, null, null, null, null, null, null, "IN", "OUT"]),
      row(3, [1, 2200010, "Susu UHT", 18000, "Pcs", 10, 4, 2, 12, 4, 2]),
    ];
    // Tanpa anchor pada 8 Des, tgl 28 (> 8 + 3) tetap bulan sebelumnya (2026-11) dan bukan 2026-12.
    const onDec8 = parseOutletTab("SG BEV-2026- AJO", undatedSgBev, "2026-12-08");
    expect(onDec8.undated).toBe(true);
    expect(onDec8.months[0].month).toBe("2026-11");

    // Tab kosong (Bistro) pada 15 Des tetap berjangkar ke arsip 2026-11 saat mode web Desember aktif.
    const emptyBistro: SheetRow[] = [
      row(1, ["NO", "No Art", "ITEM", "Price", "D-Unit", "Stok Awal", "IN", "OUT", "Stok Akhir", 1, null]),
      row(2, [null, null, null, null, null, null, null, null, null, "IN", "OUT"]),
      row(3, [1, 1100099, "Pasta", 30000, "Pack", 5, 0, 0, 5, null, null]),
    ];
    const anchored = parseOutletTab("BISTRO-2026- bistro", emptyBistro, "2026-12-15", { anchorArchiveMonth: "2026-11" });
    expect(anchored.undated).toBe(true);
    expect(anchored.months[0].month).toBe("2026-11");
  });

  it("tab kosong tak bertanggal (Bistro) tanpa anchor selalu dibaca sebagai bulan sebelumnya di seluruh tanggal 1-31 agar tidak mengunci bulan berjalan", () => {
    const emptyBistro: SheetRow[] = [
      row(1, ["NO", "No Art", "ITEM", "Price", "D-Unit", "Stok Awal", "IN", "OUT", "Stok Akhir", 1, null]),
      row(2, [null, null, null, null, null, null, null, null, null, "IN", "OUT"]),
      row(3, [1, 1100099, "Pasta", 30000, "Pack", 5, 0, 0, 5, null, null]),
    ];

    for (const today of ["2026-12-01", "2026-12-08", "2026-12-10", "2026-12-27", "2026-12-28", "2026-12-31"]) {
      const parsed = parseOutletTab("BISTRO-2026- bistro", emptyBistro, today);
      expect(parsed.undated, today).toBe(true);
      expect(parsed.months[0].month, today).toBe("2026-11");
    }

    const onFeb28 = parseOutletTab("BISTRO-2026- bistro", emptyBistro, "2027-02-28");
    expect(onFeb28.undated).toBe(true);
    expect(onFeb28.months[0].month).toBe("2027-01");

    // Tab yang benar-benar terisi gerakan bulan berjalan tetap jatuh ke bulan berjalan.
    const filledDec5: SheetRow[] = [
      row(1, ["NO", "No Art", "ITEM", "Price", "D-Unit", "Stok Awal", "IN", "OUT", "Stok Akhir", 5, null]),
      row(2, [null, null, null, null, null, null, null, null, null, "IN", "OUT"]),
      row(3, [1, 1100099, "Pasta", 30000, "Pack", 5, 2, 1, 6, 2, 1]),
    ];
    const parsedDec5 = parseOutletTab("BISTRO-2026- bistro", filledDec5, "2026-12-10");
    expect(parsedDec5.undated).toBe(true);
    expect(parsedDec5.months[0].month).toBe("2026-12");

    const filledDec28: SheetRow[] = [
      row(1, ["NO", "No Art", "ITEM", "Price", "D-Unit", "Stok Awal", "IN", "OUT", "Stok Akhir", 28, null]),
      row(2, [null, null, null, null, null, null, null, null, null, "IN", "OUT"]),
      row(3, [1, 1100099, "Pasta", 30000, "Pack", 5, 2, 1, 6, 2, 1]),
    ];
    const parsedDec28 = parseOutletTab("BISTRO-2026- bistro", filledDec28, "2026-12-28");
    expect(parsedDec28.undated).toBe(true);
    expect(parsedDec28.months[0].month).toBe("2026-12");
  });

  it("menggabungkan kode ganda dengan harga positif, menolak harga/stok minus dari nilai rupiah, dan membaca subheader Bar dari bawah ke atas", () => {
    const dupAndNegativeFnb: SheetRow[] = [
      row(1, ["NO", "No Art", "ITEM", "Price", "D-Unit", "Stok Awal", "IN", "OUT", "Stok Akhir", 1, null]),
      row(2, [null, null, null, null, null, null, null, null, null, "IN", "OUT"]),
      row(3, [1, 1100005, "Beras", 0, "Kg", 5, 0, 0, 5, null, null]),
      row(4, [2, 1100005, "Beras", 15000, "Kg", 3, 0, 0, 3, null, null]),
      row(5, [3, 1100006, "Minyak Minus", 200000, "Jrg", 1, 0, 5, -4, null, 5]),
      row(6, [4, 1100007, "Harga Salah", -5000, "Pcs", 2, 0, 0, 2, null, null]),
    ];
    const fnbRes = parseOutletTab("KITCHEN- 2026- gita", dupAndNegativeFnb, "2026-12-03").months[0];
    const beras = fnbRes.items.find((i) => i.itemCode === "1100005")!;
    expect(beras.stockAkhir).toBe(8);
    expect(beras.averagePrice).toBe(15000);
    expect(beras.stockValue).toBe(120000);
    expect(fnbRes.items.find((i) => i.itemCode === "1100006")?.stockValue).toBeNull();
    expect(fnbRes.items.find((i) => i.itemCode === "1100007")?.stockValue).toBeNull();
    expect(fnbRes.stats.totalValue).toBe(120000);

    // Bar layout 1 hari dengan urutan subheader Mixing dulu baru Botol di bawah sel gabungan "Sales".
    const barTab: SheetRow[] = [
      row(1, ["Art No", "Description", "D-Unit", "Cont", "SAW", "Total IN", "Total TF", "Total Sales", "SAK", 25, null, null, null]),
      row(2, [null, null, null, null, null, null, null, null, null, "IN", "TF", "Sales", null]),
      row(3, [null, null, null, null, null, null, null, null, null, null, null, "Mixing", "Botol"]),
      row(4, [2200050, "Tequila", "Btl", 700000, 3, 2, 1, 3, 1, 2, 1, 1, 2]),
    ];
    const barRes = parseOutletTab("dbar", barTab, "2026-12-08").months[0];
    expect(barRes.month).toBe("2026-11");
    expect(barRes.movements).toEqual([
      { itemCode: "2200050", day: 25, date: "2026-11-25", qtyIn: 2, qtyOut: null, location: null },
      { itemCode: "2200050", day: 25, date: "2026-11-25", qtyIn: null, qtyOut: 1, location: "Transfer" },
      { itemCode: "2200050", day: 25, date: "2026-11-25", qtyIn: null, qtyOut: 1, location: "Terjual mixing" },
      { itemCode: "2200050", day: 25, date: "2026-11-25", qtyIn: null, qtyOut: 2, location: "Terjual botol" },
    ]);
    expect(barRes.stats.totalValue).toBe(700000);
  });

  it("melempar galat jelas saat format tab tidak dikenali", () => {
    expect(() => parseOutletTab("Random", [row(1, ["A", "B", "C"])], "2026-12-04")).toThrow(/tidak dikenali/i);
  });

  it("barLayout dengan 1 baris subheader tidak menelan barang pertama dan tidak merusak deteksi kolom oleh angka data", () => {
    const oneSubBar: SheetRow[] = [
      row(1, ["DAILY INVENTORY BAR NOVEMBER 2026"]),
      row(2, ["Art No", "Description", "D-Unit", "Cont", "SAW", "Total IN", "Total TF", "Total Sales", "SAK", 25, null, null, null]),
      row(3, [null, null, null, null, null, null, null, null, null, "IN", "TF", "Sales", "Mixing"]),
      row(4, [2200050, "Tequila", "Btl", 700000, 3, 2, 1, 3, 1, 2, 1, 2, 1]),
      row(5, [2200051, "Vodka", "Btl", 500000, 4, 0, 0, 1, 3, null, null, 1, null]),
    ];
    const parsed = parseOutletTab("dbar", oneSubBar, "2026-12-08").months[0];
    expect(parsed.month).toBe("2026-11");
    expect(parsed.items.map((i) => i.itemCode)).toEqual(["2200050", "2200051"]);
    expect(parsed.movements).toEqual([
      { itemCode: "2200050", day: 25, date: "2026-11-25", qtyIn: 2, qtyOut: null, location: null },
      { itemCode: "2200050", day: 25, date: "2026-11-25", qtyIn: null, qtyOut: 1, location: "Transfer" },
      { itemCode: "2200050", day: 25, date: "2026-11-25", qtyIn: null, qtyOut: 2, location: "Terjual botol" },
      { itemCode: "2200050", day: 25, date: "2026-11-25", qtyIn: null, qtyOut: 1, location: "Terjual mixing" },
      { itemCode: "2200051", day: 25, date: "2026-11-25", qtyIn: null, qtyOut: 1, location: "Terjual botol" },
    ]);
  });

  it("1 sel tanggal nyasar di samping banyak kolom hari 1..30 tidak mengubah tab tak bertanggal menjadi bulan Desember", () => {
    const headerCells: unknown[] = ["NO", "No Art", "ITEM", "Price", "D-Unit", "Stok Awal", "IN", "OUT", "Stok Akhir"];
    const subCells: unknown[] = [null, null, null, null, null, null, null, null, null];
    const dataCells: unknown[] = [1, 2200010, "Susu UHT", 18000, "Pcs", 10, 4, 2, 12];
    for (let d = 1; d <= 28; d++) {
      headerCells.push(d, null);
      subCells.push("IN", "OUT");
      dataCells.push(d === 28 ? 4 : null, d === 28 ? 2 : null);
    }
    // 1 sel tanggal opname nyasar di ujung kanan (03/12/2026).
    headerCells.push(excelSerial("2026-12-03"));
    subCells.push(null);
    dataCells.push(null);

    const parsed = parseOutletTab("SG BEV-2026- AJO", [row(1, headerCells), row(2, subCells), row(3, dataCells)], "2026-12-08");
    expect(parsed.undated).toBe(true);
    expect(parsed.months[0].month).toBe("2026-11");
  });

  it("outletDestinationShares memecah multi-lokasi web (&), merapikan spasi ganda, dan menggabung duplikat", () => {
    expect(outletDestinationShares("Pemakaian & Transfer SG")).toEqual([
      { key: "pemakaian", label: "Pemakaian", share: 0.5 },
      { key: "transfer sg", label: "Transfer SG", share: 0.5 },
    ]);
    expect(outletDestinationShares("Transfer  SG & transfer sg")).toEqual([
      { key: "transfer sg", label: "Transfer SG", share: 1 },
    ]);
    expect(outletDestinationShares("Terjual botol")).toEqual([
      { key: "terjual botol", label: "Terjual botol", share: 1 },
    ]);
    expect(outletDestinationShares(null)).toEqual([
      { key: "tanpa tujuan", label: "Tanpa tujuan", share: 1 },
    ]);
  });
});
