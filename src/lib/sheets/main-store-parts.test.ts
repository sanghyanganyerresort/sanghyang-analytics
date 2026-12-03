import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseHkWorkbook } from "./hk-parser";
import { mainStorePart } from "./main-store-parts";
import { nameUnnamedStockTab } from "./store-sheets";
import { readWorkbookRows } from "./workbook-reader";

// Main Store export downloaded 3 Dec 2026 (gitignored business data); the 15 / 38 / 156 split was
// counted separately with openpyxl from the same file. Skipped on a clean clone or CI.
const mainPath = path.resolve(__dirname, "../../../fixtures/arsip/2026-12-03/sheets/main.xlsx");

describe("Main Store dibagi Makanan, Minuman, Lain-lain", () => {
  it("nomor artikel web (MSW) masuk Lain-lain", () => {
    expect(mainStorePart("MSW-SABUN-2")).toBe("lain");
  });

  (fs.existsSync(mainPath) ? it : it.skip)(
    "November: 15 makanan, 38 minuman, 156 lain-lain",
    async () => {
      const rows = await readWorkbookRows(fs.readFileSync(mainPath), () => true);
      const parsed = parseHkWorkbook(nameUnnamedStockTab(rows, "2026-12-03").sheets);
      const nov = parsed.months.find((m) => m.month === "2026-11")!;
      const count = (part: string) => nov.items.filter((i) => mainStorePart(i.itemCode) === part).length;
      expect([count("makanan"), count("minuman"), count("lain")]).toEqual([15, 38, 156]);
    },
    120_000,
  );
});
