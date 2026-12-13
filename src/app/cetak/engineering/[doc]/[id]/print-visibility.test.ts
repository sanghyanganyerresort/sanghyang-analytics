import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { EngJobDetail } from "@/lib/engineering/queries";
import { BappForm } from "@/app/(app)/engineering/[id]/job-actions";

const runtime = vi.hoisted(() => ({ detail: null as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/actions/engineering", () => new Proxy({}, { get: () => async () => ({ ok: true }) }));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => ({ id: "u-1", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" }),
}));
vi.mock("@/lib/engineering/queries", () => ({
  getEngAccess: async () => ({ schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true }),
  getJobDetail: async () => runtime.detail,
}));
vi.mock("./print-toolbar", () => ({ PrintToolbar: () => null }));

import PrintEngineeringDoc from "./page";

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
    expect(page).toContain("@page { size: A4 portrait; margin: 10mm; }");
    // Lembar cetak tidak boleh melebar keluar A4: sel tabel boleh dipatahkan dan gaya tabel layar tidak terbawa.
    expect(page).toContain("overflow-wrap: anywhere");
    expect(page).toContain("[data-print-sheet] table thead th");
    expect(page).toContain("white-space: normal !important");
    const rabSection = page.slice(page.indexOf("function RabSheet"), page.indexOf("function SectionRows"));
    expect(rabSection).toContain("table-fixed");
    expect((rabSection.match(/<col className="w-\[\d+%\]" \/>/g) ?? []).length).toBe(7);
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

  it("lembar cetak WO punya Bagian Engineering berisi Tgl Terima dari received_at", () => {
    const woSection = page.slice(page.indexOf("function WoSheet"), page.indexOf("function MrSheet"));
    expect(woSection).toContain("Bagian Engineering");
    expect(woSection).toContain('label="TGL TERIMA"');
    expect(woSection).toContain("job.received_at");
    expect(woSection.indexOf("Bagian Engineering")).toBeLessThan(woSection.indexOf("<Signatures"));
  });

  it("BAPP ber-SPK: PPh 23 dan jumlah dibayarkan ke vendor hanya dari jasa SPK; barang hotel tercetak terpisah", async () => {
    const JOB_ID = "11111111-1111-4111-8111-111111111111";
    runtime.detail = {
      job: { id: JOB_ID, kind: "wo", number: "WO/2026/12/0030", title: "AC kamar 101 mati", department: "ROOM", department_other: null },
      events: [],
      rabLines: [],
      woLines: [],
      mrs: [],
      spk: null,
      spks: [{ id: "s-1", number: "SPK/2026/12/0004", work_title: "Pasang AC", lines: [] }],
      bapp: {
        id: "b-1",
        number: "BAPP/2026/12/0002",
        completed_date: "2026-12-11",
        work_done: "Pasang AC",
        executor: "vendor",
        worker_name: "CV Dingin",
        requester_signer: null,
        engineering_signer: null,
        maker_name: null,
        maker_title: null,
        checker_name: null,
        checker_title: null,
        manager_name: null,
        manager_title: null,
        pph23: true,
        photoBeforeUrl: null,
        photoAfterUrl: null,
        lines: [
          { line_no: 1, scope: "Jasa pasang AC", quantity: 1, unit: "Ls", unit_price: 750000, source: "spk" },
          { line_no: 2, scope: "Freon R32", quantity: 2, unit: "kg", unit_price: 185000, source: "material" },
        ],
      },
      stockUsage: [],
    } as unknown as EngJobDetail;
    const tree = await PrintEngineeringDoc({ params: Promise.resolve({ doc: "bapp", id: JOB_ID }), searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(tree as ReactElement);
    expect(html).toContain("Biaya barang dari hotel (tidak dibayarkan ke vendor)");
    expect(html).toMatch(/Jasa vendor \(SPK\)<\/td><td[^>]*>750\.000/);
    expect(html).toMatch(/Biaya barang dari hotel<\/td><td[^>]*>370\.000/);
    expect(html).toMatch(/Total biaya pekerjaan<\/td><td[^>]*>1\.120\.000/);
    expect(html).toContain("yang harus dibayarkan ke vendor adalah");
    expect(html).toMatch(/Total Penyelesaian \(jasa vendor\)<\/dt><dd[^>]*>750\.000/);
    expect(html).toMatch(/PPH 23 \(2%\)<\/dt><dd[^>]*>- 15\.000/);
    expect(html).toMatch(/Total<\/dt><dd[^>]*>735\.000/);
    expect(html).toContain("Tujuh Ratus Tiga Puluh Lima Ribu Rupiah");
    // Barang hotel bernomor lanjutan sesudah baris SPK.
    expect(html).toMatch(/<td[^>]*>2<\/td><td[^>]*>Freon R32/);
  });

  it("cetak WO menolak bypass URL langsung bila status WO masih masuk, dan mengizinkan setelah diterima", async () => {
    const JOB_ID = "11111111-1111-4111-8111-111111111111";
    const baseDetail = {
      job: {
        id: JOB_ID,
        kind: "wo",
        status: "masuk",
        number: "WO/2026/12/0031",
        job_date: "2026-12-11",
        due_date: "2026-12-14",
        created_at: "2026-12-11T03:00:00Z",
        received_at: null,
        department: "ROOM",
        department_other: null,
        location: "Kamar 101",
        title: "AC bocor",
        details: null,
        classification: "normal",
        requested_by: "awi",
      },
      events: [],
      rabLines: [],
      woLines: [],
      mrs: [],
      spk: null,
      spks: [],
      bapp: null,
      stockUsage: [],
    } as unknown as EngJobDetail;

    runtime.detail = baseDetail;
    await expect(
      PrintEngineeringDoc({ params: Promise.resolve({ doc: "wo", id: JOB_ID }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    runtime.detail = {
      ...baseDetail,
      job: { ...baseDetail.job, status: "diterima", received_at: "2026-12-11T04:00:00Z" },
    } as unknown as EngJobDetail;
    const tree = await PrintEngineeringDoc({ params: Promise.resolve({ doc: "wo", id: JOB_ID }), searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(tree as ReactElement);
    expect(html).toContain("WORK ORDER");
    expect(html).toContain("WO/2026/12/0031");
  });

  it("lembar cetak WO menampilkan daftar nama material yang diambil dari inventory Engineering", async () => {
    const JOB_ID = "22222222-2222-4222-8222-222222222222";
    runtime.detail = {
      job: {
        id: JOB_ID,
        kind: "wo",
        status: "dikerjakan",
        number: "WO/2026/12/0045",
        job_date: "2026-12-12",
        due_date: "2026-12-15",
        created_at: "2026-12-12T03:00:00Z",
        received_at: "2026-12-12T04:00:00Z",
        department: "ROOM",
        department_other: null,
        location: "Kamar 204",
        title: "Ganti kran wastafel bocor",
        details: null,
        classification: "urgent",
        requested_by: "awi",
      },
      events: [],
      rabLines: [],
      woLines: [],
      mrs: [],
      spk: null,
      spks: [],
      bapp: null,
      stockUsage: [
        {
          item_code: "4454012",
          item_name: "Kran Wastafel TOTO TX109",
          unit: "Pcs",
          quantity: 1,
          movement_date: "2026-12-12",
          created_by: "farhan",
        },
        {
          item_code: "4454099",
          item_name: "Seal Tape Onda 12mm",
          unit: "Roll",
          quantity: 2,
          movement_date: "2026-12-12",
          created_by: "farhan",
        },
      ],
    } as unknown as EngJobDetail;

    const tree = await PrintEngineeringDoc({ params: Promise.resolve({ doc: "wo", id: JOB_ID }), searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(tree as ReactElement);
    expect(html).toContain("Material dari Inventory Gudang Engineering");
    expect(html).toContain("Kran Wastafel TOTO TX109");
    expect(html).toContain("4454012");
    expect(html).toContain("Seal Tape Onda 12mm");
    expect(html).toContain("12/12/2026");
  });

  it("BappForm tidak menampilkan Dibayarkan ke vendor Rp 0 atau Nol Rupiah saat nilai SPK Rp 0 dan hanya ada barang hotel", () => {
    const JOB_ID = "11111111-1111-4111-8111-111111111111";
    const html = renderToStaticMarkup(
      createElement(BappForm, {
        job: { id: JOB_ID, version: 4, kind: "wo", status: "dikerjakan", jobDate: "2026-12-10", title: "Pasang pipa", location: "Kamar 105", hasSpk: true },
        prep: {
          hasSpk: true,
          spkNumbers: ["SPK/2026/12/0009"],
          spkDate: "2026-12-10",
          latestMrDate: null,
          workTitle: "Pasang pipa",
          workerName: "CV Uji",
          spkLines: [{ scope: "Garansi jasa", quantity: 1, unit: "Ls", unitPrice: 0 }],
          suggestedLines: [],
          materialLines: [{ key: "stock:4400001", scope: "Kabel", quantity: 2, unit: "Mtr", unitPrice: 25000 }],
          signers: { maker_name: null, maker_title: null, checker_name: null, checker_title: null, manager_name: null, manager_title: null },
          departmentLabel: "Room",
        },
        today: "2026-12-11",
        username: "devita",
        pending: false,
        onSubmit: () => {},
      }),
    );
    expect(html).not.toContain("Dibayarkan ke vendor");
    expect(html).not.toContain("Nol Rupiah");
    expect(html).not.toContain("PPh 23 (2%)");
    expect(html).toContain("Biaya barang dari hotel (tidak dibayar ke vendor)");
    expect(html).toMatch(/Total biaya pekerjaan<\/dt><dd[^>]*>Rp 50\.000/);
  });
});
