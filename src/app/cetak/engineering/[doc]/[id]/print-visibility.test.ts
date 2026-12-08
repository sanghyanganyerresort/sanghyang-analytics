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

  it("pembungkus halaman cetak memakai penanda data-print-sheet dan ukuran A4 portrait serta tabel barang WO", () => {
    expect(page).toMatch(/<div data-print-sheet className="min-h-screen/);
    expect(page).toContain("@page { size: A4 portrait; margin: 12mm; }");
    expect(page).toContain("Nama barang");
    expect(page).toContain("Unit price");
  });

  it("lembar cetak WO dan RAB menyertakan 4 kolom tanda tangan termasuk GM dan Direksi", () => {
    const woSection = page.slice(page.indexOf("function WoSheet"), page.indexOf("function MrSheet"));
    expect(woSection).toContain("Approved by (GM),");
    expect(woSection).toContain("Approved by (Direksi),");

    const rabSection = page.slice(page.indexOf("function RabSheet"), page.indexOf("function SectionRows"));
    expect(rabSection).toContain("Disusun oleh,");
    expect(rabSection).toContain("Diperiksa oleh,");
    expect(rabSection).toContain("Disetujui oleh (GM),");
    expect(rabSection).toContain("Disetujui oleh (Direksi),");
  });

  it("lembar cetak SPK mendukung pilihan ?spk= dan lembar cetak BAPP mencantumkan semua nomor SPK yang terlibat", () => {
    expect(page).toMatch(/searchParams:\s*Promise<\{\s*mr\?:\s*string;\s*spk\?:\s*string\s*\}>/);
    expect(page).toContain("detail.spks.find");
    const bappSection = page.slice(page.indexOf("function BappSheet"));
    expect(bappSection).toContain('spks.map((s) => s.number).join(", ")');
    expect(bappSection).toContain("berdasarkan Surat Perintah Kerja Nomor");
  });
});
