import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/lib/actions/engineering", () => new Proxy({}, { get: () => async () => ({ ok: true }) }));

import type { EngStockItem } from "@/lib/engineering/queries";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { collectStockEntries, PickedStockSummary, StockUseConfirm, UseStockForm } from "./job-actions";

const items: EngStockItem[] = Array.from({ length: 249 }, (_, i) => ({
  item_code: `44${String(i).padStart(5, "0")}`,
  item_name: `Barang ${i + 1}`,
  unit: "Pcs",
  stock_akhir: i + 1,
  average_price: null,
}));

describe("UseStockForm: semua barang gudang Engineering tampil seperti tabel Daily Inventory", () => {
  it("menampilkan 50 barang per halaman dalam tabel berkolom No, Article No, Nama barang, Satuan, Stok, Dipakai", () => {
    const html = renderToStaticMarkup(createElement(UseStockForm, { items, monthMode: "web", pending: false, onSubmit: () => {} }));
    expect(html).toContain("<table");
    for (const head of ["No", "Article No", "Nama barang", "Satuan", "Stok", "Dipakai"]) expect(html).toContain(`>${head}</th>`);
    expect(html).toContain("Barang 1<");
    expect(html).toContain("Barang 50<");
    expect(html).not.toContain("Barang 51<");
    // Satu isian jumlah di kartu ponsel dan satu di tabel layar lebar untuk tiap barang di halaman ini.
    expect((html.match(/aria-label="Jumlah /g) ?? []).length).toBe(100);
    expect(html).toContain("Barang 1–50 dari 249");
    expect(html).toContain("Halaman 1 dari 5");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>‹ Sebelumnya<\/button>/);
    expect(html).toContain("Berikutnya ›");
    expect(html).not.toContain("max-h-80");
  });

  it("tidak menampilkan tombol halaman bila barang 50 atau kurang", () => {
    const html = renderToStaticMarkup(createElement(UseStockForm, { items: items.slice(0, 30), monthMode: "web", pending: false, onSubmit: () => {} }));
    expect((html.match(/aria-label="Jumlah /g) ?? []).length).toBe(60);
    expect(html).not.toContain("Berikutnya");
  });
});

describe("UseStockForm: ponsel memakai kartu, layar lebar memakai tabel", () => {
  it("kartu (sm:hidden) memuat nama, Article No, stok dan satuan, serta isian jumlah 44px; tabel disembunyikan di ponsel", () => {
    const html = renderToStaticMarkup(createElement(UseStockForm, { items: items.slice(0, 3), monthMode: "web", pending: false, onSubmit: () => {} }));
    expect(html).toMatch(/<ul[^>]*data-stock-cards[^>]*class="[^"]*sm:hidden/);
    expect(html).toMatch(/<div[^>]*data-stock-table[^>]*class="[^"]*hidden[^"]*sm:block/);
    const cards = html.slice(html.indexOf("data-stock-cards"), html.indexOf("data-stock-table"));
    expect(cards).toContain("Barang 2<");
    expect(cards).toContain("Article No 4400001");
    expect(cards).toMatch(/Stok <span[^>]*>2<\/span> Pcs/);
    for (const input of html.match(/<input inputMode="decimal"[^>]*>/g) ?? []) expect(input).toContain("min-h-11");
  });
});

describe("UseStockForm: ringkasan Dipilih dan konfirmasi sebelum stok dikurangi", () => {
  it("ringkasan Dipilih mencantumkan barang dari halaman lain lengkap dengan jumlah, satuan, dan tombol hapus 44px", () => {
    const picked = { "4400004": "2", "4400180": "1,5", "4400240": "  " };
    const html = renderToStaticMarkup(createElement(PickedStockSummary, { items, picked, onRemove: () => {} }));
    expect(html).toContain("Dipilih (2 barang)");
    expect(html).toContain("Barang 5<");
    expect(html).toContain("Barang 181<");
    expect(html).not.toContain("Barang 241<");
    expect(html.replace(/<!-- -->/g, "")).toContain("1,5 Pcs");
    expect(html).toContain('aria-label="Hapus Barang 181 dari pilihan"');
    expect(html).toMatch(/aria-label="Hapus Barang 5 dari pilihan"[^>]*class="[^"]*h-11 w-11/);
  });

  it("ringkasan tidak tampil bila belum ada barang yang diisi", () => {
    expect(renderToStaticMarkup(createElement(PickedStockSummary, { items, picked: { "4400001": "" }, onRemove: () => {} }))).toBe("");
  });

  it("tombol Pakai tidak langsung menyimpan: konfirmasi baru tampil setelah ditekan dan hanya Ya, kurangi stok yang mengirim", () => {
    const html = renderToStaticMarkup(createElement(UseStockForm, { items, monthMode: "web", pending: false, onSubmit: () => {} }));
    expect(html).toContain(">Pakai barang</button>");
    expect(html).not.toContain("Ya, kurangi stok");
    const source = readFileSync(join(process.cwd(), "src/app/(app)/engineering/[id]/job-actions.tsx"), "utf8");
    const form = source.slice(source.indexOf("export function UseStockForm"), source.indexOf("type MrLine"));
    expect(form.match(/onSubmit\(/g)).toHaveLength(1);
    expect(form).toContain("onConfirm={() => onSubmit(confirming)}");

    const confirm = renderToStaticMarkup(createElement(StockUseConfirm, { count: 3, pending: false, onConfirm: () => {}, onBack: () => {} }));
    expect(confirm).toContain("Kurangi stok gudang Engineering untuk 3 barang ini?");
    expect(confirm).toContain(">Ya, kurangi stok</button>");
    expect(confirm).toContain(">Kembali</button>");
  });

  it("collectStockEntries mengambil semua isian lintas halaman dan menolak jumlah melebihi stok", () => {
    expect(collectStockEntries(items, { "4400004": "2", "4400180": "1,5", "4400240": "" })).toEqual({
      ok: true,
      entries: [
        { itemCode: "4400004", qty: 2 },
        { itemCode: "4400180", qty: 1.5 },
      ],
    });
    expect(collectStockEntries(items, { "4400000": "5" })).toEqual({ ok: false, error: "Stok Barang 1 tinggal 1." });
    expect(collectStockEntries(items, {})).toEqual({ ok: false, error: "Isi jumlah minimal satu barang." });
  });
});
