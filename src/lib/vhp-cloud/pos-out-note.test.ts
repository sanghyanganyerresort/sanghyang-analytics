import { describe, expect, it } from "vitest";
import {
  extractPosOutMenuNames,
  formatVhpPosOutNote,
  MAX_VHP_POS_OUT_NOTE_LENGTH,
} from "./pos-out-note";

describe("pos-out-note (format catatan OUT otomatis resep POS dengan nama menu terjual)", () => {
  it("menampilkan format persis 'dari menu {nama_menu}' untuk 1 menu terjual", () => {
    const note = formatVhpPosOutNote({
      outletName: "d'Bar Karaoke & DBC",
      menuBreakdown: [
        {
          artNo: 5108,
          itemName: "Mineral Water 330ml",
          recipeNo: 803007,
          qtySold: 10,
          qtyConsumed: 10,
          cogs: 13226.43,
        },
      ],
      fallbackMenuCount: 1,
    });
    expect(note).toBe(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)",
    );
  });

  it("mengurutkan beberapa menu berdasarkan pemakaian bahan terbesar lalu COGS/qty dan menggabungkan duplikat nama case-insensitive", () => {
    const names = extractPosOutMenuNames([
      { itemName: "  ICE   TEA ", qtySold: 2, qtyConsumed: 0.06, cogs: 1050 },
      { itemName: "YOUNG COCONUT", qtySold: 7, qtyConsumed: 0.35, cogs: 6125 },
      { itemName: "ice tea", qtySold: 3, qtyConsumed: 0.09, cogs: 1575 },
      { itemName: "AMERICANO", qtySold: 3, qtyConsumed: 0.09, cogs: 1575 },
    ]);
    // YOUNG COCONUT (0.35) > ICE TEA gabungan (0.06+0.09=0.15) > AMERICANO (0.09)
    expect(names).toEqual(["YOUNG COCONUT", "ICE TEA", "AMERICANO"]);

    const note = formatVhpPosOutNote({
      outletName: "Sunset Grill",
      menuBreakdown: [
        { itemName: "ICE TEA", qtySold: 2, qtyConsumed: 0.06, cogs: 1050 },
        { itemName: "YOUNG COCONUT", qtySold: 7, qtyConsumed: 0.35, cogs: 6125 },
      ],
    });
    expect(note).toBe(
      "OUT otomatis resep POS (Sunset Grill, dari menu YOUNG COCONUT, ICE TEA)",
    );
  });

  it("mengecualikan entri dengan qtyConsumed <= 0 saat masih ada menu ber-qtyConsumed positif, tetapi tetap menerima objek parsial tanpa qtyConsumed", () => {
    expect(
      extractPosOutMenuNames([
        { itemName: "Menu Batal", qtySold: 0, qtyConsumed: 0, cogs: 0 },
        { itemName: "Bacardi Cola", qtySold: 1, qtyConsumed: 0.02, cogs: 5000 },
      ]),
    ).toEqual(["Bacardi Cola"]);

    expect(
      extractPosOutMenuNames([
        { itemName: "Sprite Can" },
        { itemName: "   " },
      ]),
    ).toEqual(["Sprite Can"]);
  });

  it("menerima JSON string menu_breakdown maupun array JSONB dan menangani data kosong/rusak tanpa menghasilkan 'dari menu )'", () => {
    const fromString = formatVhpPosOutNote({
      outletName: "d'Bar Karaoke & DBC",
      menuBreakdown: JSON.stringify([{ itemName: "PKG SPRITE PET", qtySold: 1, qtyConsumed: 1, cogs: 10003 }]),
    });
    expect(fromString).toBe(
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu PKG SPRITE PET)",
    );

    expect(
      formatVhpPosOutNote({
        outletName: "d'Bar Karaoke & DBC",
        menuBreakdown: [],
        fallbackMenuCount: 2,
      }),
    ).toBe("OUT otomatis resep POS (d'Bar Karaoke & DBC, 2 menu)");

    expect(
      formatVhpPosOutNote({
        outletName: "  ",
        menuBreakdown: "{invalid-json",
        fallbackMenuCount: 0,
      }),
    ).toBe("OUT otomatis resep POS (POS, 0 menu)");
  });

  it("memotong daftar menu banyak (mis. 25 menu) secara rapi <= 300 karakter dengan '+N menu lain)' dan selalu menutup tanda kurung", () => {
    const manyMenus = Array.from({ length: 25 }, (_, i) => ({
      itemName: `Menu Spesial Sunset Grill #${String(i + 1).padStart(2, "0")}`,
      qtySold: 25 - i,
      qtyConsumed: (25 - i) * 0.05,
      cogs: (25 - i) * 500,
    }));
    const note = formatVhpPosOutNote({
      outletName: "Sunset Grill",
      menuBreakdown: manyMenus,
    });
    expect(note.length).toBeLessThanOrEqual(MAX_VHP_POS_OUT_NOTE_LENGTH);
    expect(note.startsWith("OUT otomatis resep POS (Sunset Grill, dari menu Menu Spesial Sunset Grill #01")).toBe(true);
    expect(note).toMatch(/, \+\d+ menu lain\)$/);
    expect(note.endsWith(")")).toBe(true);

    // Mode maxLength: null (untuk tooltip / popup lengkap) menampilkan seluruh 25 menu tanpa pemotongan.
    const fullNote = formatVhpPosOutNote({
      outletName: "Sunset Grill",
      menuBreakdown: manyMenus,
      maxLength: null,
    });
    expect(fullNote).toContain("Menu Spesial Sunset Grill #01");
    expect(fullNote).toContain("Menu Spesial Sunset Grill #25");
    expect(fullNote).not.toContain("menu lain)");
    expect(fullNote.endsWith(")")).toBe(true);
  });

  it("menangani satu nama menu sangat panjang (> 280 karakter) dan nama outlet sangat panjang secara aman <= 300 karakter dengan penutup ')'", () => {
    const hugeMenu = "A".repeat(290);
    const note1 = formatVhpPosOutNote({
      outletName: "d'Bar Karaoke & DBC",
      menuBreakdown: [{ itemName: hugeMenu, qtySold: 1, qtyConsumed: 1, cogs: 1000 }],
    });
    expect(note1.length).toBeLessThanOrEqual(MAX_VHP_POS_OUT_NOTE_LENGTH);
    expect(note1).toMatch(/^OUT otomatis resep POS \(d'Bar Karaoke & DBC, dari menu A+…\)$/);

    const hugeOutlet = "Outlet Panjang ".repeat(25).trim();
    const note2 = formatVhpPosOutNote({
      outletName: hugeOutlet,
      menuBreakdown: [{ itemName: "Mineral Water 330ml", qtySold: 1, qtyConsumed: 1, cogs: 1000 }],
    });
    expect(note2.length).toBeLessThanOrEqual(MAX_VHP_POS_OUT_NOTE_LENGTH);
    expect(note2.endsWith(")")).toBe(true);
    expect(note2).toContain("dari menu");
  });

  it("selalu mematuhi batas <= maxLength bahkan pada batas ketat (48..60) dengan banyak menu dan outlet panjang", () => {
    const menus = [
      { itemName: "Mineral Water 330ml", qtySold: 5, qtyConsumed: 5, cogs: 10000 },
      { itemName: "Bacardi Cola", qtySold: 3, qtyConsumed: 3, cogs: 8000 },
      { itemName: "Ice Tea", qtySold: 1, qtyConsumed: 1, cogs: 2000 },
    ];
    for (const limit of [48, 50, 55, 60]) {
      const note = formatVhpPosOutNote({
        outletName: "d'Bar Karaoke & DBC",
        menuBreakdown: menus,
        maxLength: limit,
      });
      expect(note.length).toBeLessThanOrEqual(limit);
      expect(note.includes("dari menu")).toBe(true);
      expect(note.endsWith(")")).toBe(true);
    }
  });

  it("mengeluarkan menu yang seluruh pemakaiannya dibatalkan (net qtyConsumed <= 0 lintas entri bernama sama)", () => {
    const names = extractPosOutMenuNames([
      { itemName: "Mineral Water 330ml", qtySold: 10, qtyConsumed: 10, cogs: 13226 },
      { itemName: "mineral water 330ml", qtySold: -10, qtyConsumed: -10, cogs: -13226 },
      { itemName: "Bacardi Cola", qtySold: 1, qtyConsumed: 0.02, cogs: 5000 },
    ]);
    expect(names).toEqual(["Bacardi Cola"]);
  });
});
