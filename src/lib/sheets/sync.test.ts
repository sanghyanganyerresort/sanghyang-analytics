import { describe, expect, it, vi } from "vitest";
import type { SheetRow } from "./dml-parser";
import { nameUnnamedStockTab, parseBeverageStore } from "./store-sheets";

const sheetIoMocks = vi.hoisted(() => ({
  downloadSheetXlsx: vi.fn(async () => Buffer.from("PK\x03\x04")),
  readWorkbookRows: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("./source", async () => {
  const actual = await vi.importActual<typeof import("./source")>("./source");
  return {
    ...actual,
    downloadSheetXlsx: sheetIoMocks.downloadSheetXlsx,
  };
});
vi.mock("./workbook-reader", () => ({
  readWorkbookRows: sheetIoMocks.readWorkbookRows,
}));

import { monthContentHash, parseStoreForSync, resolveArchiveAnchorMonth } from "./sync";

const row = (number: number, values: unknown[]): SheetRow => ({ number, values: [undefined, ...values] });

describe("resolveArchiveAnchorMonth & penjagaan tab tak bertanggal mulai 8 Des", () => {
  it("menjangkarkan seluruh gudang ke arsip sebelum bulan web paling awal saat mode web sudah aktif", () => {
    const stored = [
      { period_month: "2026-11-01", input_mode: "sheet" },
      { period_month: "2026-12-01", input_mode: "web" },
    ];
    for (const store of ["main", "eng", "bev", "kitchen", "sg_food", "sg_bev", "bar", "dbc", "bistro"] as const) {
      expect(resolveArchiveAnchorMonth(stored, store, "2026-12-10"), store).toBe("2026-11");
      expect(resolveArchiveAnchorMonth(stored, store, "2027-01-15"), store).toBe("2026-11");
    }
    // Bila bulan web dibuka tanpa arsip sheet sebelumnya, jangkar mundur 1 bulan dari bulan web pertama.
    expect(resolveArchiveAnchorMonth([{ period_month: "2026-12-01", input_mode: "web" }], "bistro", "2026-12-10")).toBe("2026-11");
  });

  it("menjaga outlet store belum buka web (mis. Bistro kosong) tetap di arsip November pada 8 Des+ maupun Jan 2027", () => {
    const storedNovOnly = [{ period_month: "2026-11-01", input_mode: "sheet" }];
    expect(resolveArchiveAnchorMonth(storedNovOnly, "bistro", "2026-12-08")).toBe("2026-11");
    expect(resolveArchiveAnchorMonth(storedNovOnly, "sg_bev", "2026-12-08")).toBe("2026-11");
    expect(resolveArchiveAnchorMonth(storedNovOnly, "bistro", "2027-01-05")).toBe("2026-11");
    expect(resolveArchiveAnchorMonth(storedNovOnly, "bistro", "2027-01-10")).toBe("2026-11");
    // Gudang non-outlet tanpa bulan web (mis. bev) tetap mengembalikan null agar bisa membaca bulan baru bila memang diganti.
    expect(resolveArchiveAnchorMonth(storedNovOnly, "bev", "2026-12-08")).toBeNull();
  });

  it("parseStoreForSync mencegah tab LH (bev) yang tak tersentuh menggandakan November menjadi Desember/Januari saat melewati tgl 25", () => {
    const lhNov = [
      row(1, ["Art No", "Description", "D-Unit", "Cont", "SAW", "Total IN", "Total TF", "SAK", "IN", 28]),
      row(2, [null, null, null, null, null, null, null, null, null, "Transfer"]),
      row(3, [null, null, null, null, null, null, null, null, null, "BAR", "DBC", "SG", "Bistro"]),
      row(5, [2200001, "Air Mineral", "Carton", 1333, 96, 0, 24, 72, null, 24]),
    ];
    const sheetsNov = new Map([["LH", lhNov]]);
    // Tarikan awal akhir November / awal Desember menyimpan hash arsip 2026-11.
    const initial = parseStoreForSync("bev", sheetsNov, { today: "2026-12-01", priceRows: null }, []);
    expect(initial.parsed.months[0].month).toBe("2026-11");
    const novHash = monthContentHash(initial.parsed.months[0]);
    const storedNov = [{ period_month: "2026-11-01", content_hash: novHash, input_mode: "sheet" }];

    // Pada 25 Des (28 <= 25 + 3) maupun 25 Jan 2027, tab LH yang identik tak tersentuh TETAP 2026-11 (bukan duplikasi 2026-12/2027-01).
    const onDec25 = parseStoreForSync("bev", sheetsNov, { today: "2026-12-25", priceRows: null }, storedNov);
    expect(onDec25.parsed.months[0].month).toBe("2026-11");
    expect(onDec25.hashes.get("2026-11")).toBe(novHash);

    const onJan25 = parseStoreForSync("bev", sheetsNov, { today: "2027-01-25", priceRows: null }, storedNov);
    expect(onJan25.parsed.months[0].month).toBe("2026-11");

    // Namun bila tim benar-benar memperbarui tab LH untuk transaksi baru Desember (tgl 5), hash berbeda sehingga maju ke 2026-12.
    const lhDec = [
      row(1, ["Art No", "Description", "D-Unit", "Cont", "SAW", "Total IN", "Total TF", "SAK", "IN", 5]),
      row(2, [null, null, null, null, null, null, null, null, null, "Transfer"]),
      row(3, [null, null, null, null, null, null, null, null, null, "BAR", "DBC", "SG", "Bistro"]),
      row(5, [2200001, "Air Mineral", "Carton", 1333, 72, 10, 12, 70, 10, 12]),
    ];
    const updatedDec = parseStoreForSync("bev", new Map([["LH", lhDec]]), { today: "2026-12-06", priceRows: null }, storedNov);
    expect(updatedDec.parsed.months[0].month).toBe("2026-12");
  });

  it("nameUnnamedStockTab tanpa anchor pada 8 Des tetap menjaga tab berisi tgl 30 di November (guardFarFuture aktif)", () => {
    const tab = [
      row(1, ["No Art", "Description", "Unit", "Content", "TOTAL", null, null, null, 1, null, null, 30]),
      row(2, [null, null, null, null, "Stock", "IN", "Out", "Stock", "In", "Out", "Digunakan", "In", "Out", "Digunakan"]),
      row(3, [null, null, null, null, "Awal", null, null, "Akhir", null, null, "(Di mana)", null, null, "(Di mana)"]),
      row(4, [1107782, "Beras", "Kg", 1, 50, 0, 5, 45, null, null, null, null, 5, "kichen"]),
    ];
    const out = nameUnnamedStockTab(new Map([["Sheet1", tab]]), "2026-12-08");
    expect([...out.sheets.keys()]).toEqual(["2026-11"]);
  });

  it("parseBeverageStore pada 8 Des tidak salah melabeli tab LH yang masih berisi tanggal 30 November sebagai Desember", () => {
    const lh = [
      row(1, ["Art No", "Description", "D-Unit", "Cont", "SAW", "Total IN", "Total TF", "SAK", "IN", 30]),
      row(2, [null, null, null, null, null, null, null, null, null, "Transfer"]),
      row(3, [null, null, null, null, null, null, null, null, null, "BAR", "DBC", "SG", "Bistro"]),
      row(5, [2200001, "Air Mineral", "Carton", 1333, 96, 0, 24, 72, null, 24]),
      row(6, [2200002, "Botol Minus", "Btl", 50000, 0, 0, 1, -1, null, 1]),
    ];
    const res = parseBeverageStore(new Map([["LH", lh]]), "2026-12-08");
    const m = res.months[0];
    expect(m.month).toBe("2026-11");
    expect(m.items.find((i) => i.itemCode === "2200002")?.stockValue).toBeNull();
    expect(m.stats.totalValue).toBe(72 * 1333);
  });

  it("nameUnnamedStockTab menghormati anchorArchiveMonth pada 10 Des agar Tarik Final Nov memperbarui 2026-11", () => {
    const tab = [
      row(1, ["No Art", "Description", "Unit", "Content", "TOTAL", null, null, null, 1, null, null, 28]),
      row(2, [null, null, null, null, "Stock", "IN", "Out", "Stock", "In", "Out", "Digunakan", "In", "Out", "Digunakan"]),
      row(3, [null, null, null, null, "Awal", null, null, "Akhir", null, null, "(Di mana)", null, null, "(Di mana)"]),
      row(4, [1107782, "Beras", "Kg", 1, 50, 0, 5, 45, null, null, null, null, 5, "kichen"]),
    ];
    const out = nameUnnamedStockTab(new Map([["Sheet1", tab]]), "2026-12-10", "2026-11");
    expect([...out.sheets.keys()]).toEqual(["2026-11"]);
  });

  it("parseStoreForSync menandai bev bernama bulan valid sebagai undated=false dan tab LH tak bernama bulan sebagai undated=true", () => {
    const lh = [
      row(1, ["Art No", "Description", "D-Unit", "Cont", "SAW", "Total IN", "Total TF", "SAK", "IN", 28]),
      row(2, [null, null, null, null, null, null, null, null, null, "Transfer"]),
      row(3, [null, null, null, null, null, null, null, null, null, "BAR", "DBC", "SG", "Bistro"]),
      row(5, [2200001, "Air Mineral", "Carton", 1333, 96, 0, 24, 72, null, 24]),
    ];

    const unnamed = parseStoreForSync("bev", new Map([["LH", lh]]), { today: "2026-12-01", priceRows: null }, []);
    expect(unnamed.undated).toBe(true);
    expect(unnamed.parsed.months[0].month).toBe("2026-11");

    const named = parseStoreForSync("bev", new Map([["Des 2026", lh]]), { today: "2026-12-10", priceRows: null }, []);
    expect(named.undated).toBe(false);
    expect(named.parsed.months[0].month).toBe("2026-12");

    // Jika tab bernama bulan eksplisit "Des 2026", tidak boleh diturunkan ke November oleh penjagaan tab tak bertanggal.
    const namedHash = monthContentHash(named.parsed.months[0]);
    const namedWithStoredNov = parseStoreForSync(
      "bev",
      new Map([["Des 2026", lh]]),
      { today: "2026-12-25", priceRows: null },
      [{ period_month: "2026-11-01", content_hash: namedHash, input_mode: "sheet" }],
    );
    expect(namedWithStoredNov.undated).toBe(false);
    expect(namedWithStoredNov.parsed.months[0].month).toBe("2026-12");

    // Multi-tab LH bernama bulan berdampingan (meski "Des 2026" di kiri sebelum "Nov 2026") wajib terbaca semua agar arsip Nov tidak terhapus.
    const multiNamed = parseStoreForSync(
      "bev",
      new Map([
        ["Des 2026", lh],
        ["Nov 2026", lh],
      ]),
      { today: "2026-12-10", priceRows: null },
      [{ period_month: "2026-11-01", content_hash: namedHash, input_mode: "sheet" }],
    );
    expect(multiNamed.undated).toBe(false);
    expect(multiNamed.parsed.months.map((m) => m.month)).toEqual(["2026-11", "2026-12"]);
  });

  it("parseStoreForSync menjaga tab Bistro kosong tak bertanggal tetap di November saat pertama ditarik pada 10 Des (storedRows=[])", () => {
    const emptyBistro: SheetRow[] = [
      row(1, ["NO", "No Art", "ITEM", "Price", "D-Unit", "Stok Awal", "IN", "OUT", "Stok Akhir", 1, null]),
      row(2, [null, null, null, null, null, null, null, null, null, "IN", "OUT"]),
      row(3, [1, 1100099, "Pasta", 30000, "Pack", 5, 0, 0, 5, null, null]),
    ];
    const res = parseStoreForSync(
      "bistro",
      new Map([["BISTRO-2026- bistro", emptyBistro]]),
      { today: "2026-12-10", priceRows: null },
      [],
    );
    expect(res.undated).toBe(true);
    expect(res.parsed.months[0].month).toBe("2026-11");
  });
});

describe("tarikan Google Sheet stok dihentikan (pemilik, 8 Des 2026)", () => {
  it("hanya DML yang masih ditarik dari Google Sheet; semua bagian stok tidak", async () => {
    const { sheetPullSources } = await import("./sync");
    expect(sheetPullSources().map((s) => s.source)).toEqual(["dml"]);
  });

  it("tarik ulang per bagian langsung ditolak tanpa membuka Google Sheet", async () => {
    const { createAdminClient } = await import("@/lib/supabase/admin");
    const { syncSingleStoreSheet } = await import("./sync");
    for (const store of ["hk", "main", "bev", "eng", "kitchen", "sg_food", "sg_bev", "bar", "dbc", "bistro", "security", "spa", "banquet", "laundry", "hrd", "souvenir", "sport", "admin", "sales", "front_office"] as const) {
      const res = await syncSingleStoreSheet("prop-1", store);
      expect(res.status, store).toBe("not_configured");
      expect(res.message, store).toMatch(/dihentikan/);
    }
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});

describe("syncDmlFromSheet batas 13 Des 2026 & pembersihan arsip lama (pemilik, 16 Des 2026)", () => {
  it("menegakkan batas minimal 2026-12-13 meski DML_MIN_LIST_DATE=2026-11-01 dan menghapus tab sheet lama meski ada lembar web kosong", async () => {
    const prevMin = process.env.DML_MIN_LIST_DATE;
    process.env.DML_MIN_LIST_DATE = "2026-11-01";
    try {
      const sampleRows: SheetRow[] = [
        row(1, ["MAIN KITCHEN"]),
        row(2, ["No Art", "Description", "D-Unit", "Price", "SOH", "Qty Req", "Total", "Pembelanjaan"]),
        row(3, ["1104003", "Bawang Putih", "Kg", 34500, 1, 3, 103500, "DARUS PUTRA"]),
        row(4, [null, null, null, null, null, null, 103500]),
        row(5, [null, null, null, null, null, null, 103500]),
      ];

      const keptNames: string[] = [];
      sheetIoMocks.readWorkbookRows.mockImplementationOnce(async (_buf: Buffer, predicate: (name: string) => boolean) => {
        const workbook = new Map<string, SheetRow[]>([
          ["01-11-26", sampleRows],
          ["06-12-26", sampleRows],
          ["13-12-26", sampleRows],
        ]);
        const filtered = new Map<string, SheetRow[]>();
        for (const [name, rows] of workbook) {
          if (predicate(name)) {
            keptNames.push(name);
            filtered.set(name, rows);
          }
        }
        return filtered;
      });

      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
      const adminMock = {
        from: (table: string) => {
          if (table === "sheet_dml_sheets") {
            return {
              select: () => ({
                eq: () => ({
                  order: () => ({
                    range: async () => ({
                      data: [
                        { sheet_name: "06-12-26", list_date: "2026-12-06", content_hash: "old-hash", input_mode: "sheet" },
                        { sheet_name: "03-12-26", list_date: "2026-12-03", content_hash: "web-hash", input_mode: "web" },
                      ],
                      count: 2,
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "sheet_sync_state") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({ data: null, error: null }),
                  }),
                }),
              }),
              upsert: async () => ({ error: null }),
            };
          }
          throw new Error(`Unexpected table: ${table}`);
        },
        rpc: async (fn: string, args: Record<string, unknown>) => {
          rpcCalls.push({ fn, args });
          return { error: null };
        },
      };

      const { syncDmlFromSheet } = await import("./sync");
      const res = await syncDmlFromSheet(adminMock as never, "prop-1", "dummy-file-id");

      expect(keptNames).toEqual(["13-12-26"]);
      expect(rpcCalls).toHaveLength(1);
      expect(rpcCalls[0].fn).toBe("apply_dml_sheets");
      // p_present hanya berisi 13-12-26 sehingga 06-12-26 (input_mode='sheet') ikut terhapus walau 03-12-26 (web) ada.
      expect(rpcCalls[0].args.p_present).toEqual(["13-12-26"]);
      expect(res.status).toBe("changed");
      expect(res.message).toContain("1 sheet diperbarui, 1 dihapus");
    } finally {
      if (prevMin === undefined) delete process.env.DML_MIN_LIST_DATE;
      else process.env.DML_MIN_LIST_DATE = prevMin;
    }
  });
});
