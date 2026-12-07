import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const globalsCss = readFileSync(join(root, "src/app/globals.css"), "utf8");
const page = readFileSync(join(root, "src/app/cetak/engineering/[doc]/[id]/page.tsx"), "utf8");

// The dashboard's one-page report rule hides every direct child of <body> when printing. The Engineering
// sheet is also a direct child of <body>, so it printed as a blank page (owner, 7 Dec 2026).
describe("cetak dokumen Engineering", () => {
  it("lembar cetak tidak ikut disembunyikan aturan cetak laporan dasbor", () => {
    const hideRule = globalsCss.match(/body:not\(\.print-outlet\) > \*([^{]*)\{\s*display: none/);
    expect(hideRule?.[1]).toContain(":not([data-print-sheet])");
    const outletRule = globalsCss.match(/body\.print-outlet > \*([^{]*)\{\s*display: none/);
    expect(outletRule?.[1]).toContain(":not([data-print-sheet])");
  });

  it("pembungkus halaman cetak memakai penanda data-print-sheet", () => {
    expect(page).toMatch(/<div data-print-sheet className="min-h-screen/);
  });
});
