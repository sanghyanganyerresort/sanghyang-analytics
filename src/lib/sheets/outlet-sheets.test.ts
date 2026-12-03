import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseOutletTab } from "./outlet-sheets";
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
