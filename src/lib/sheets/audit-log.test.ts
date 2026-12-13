import { describe, expect, it } from "vitest";
import { auditActionMeta, buildAuditDiffs, validateChangeNote } from "./audit-log";

describe("audit-log helpers", () => {
  it("mengembalikan metadata label dan kategori yang tepat untuk aksi stok dan DML", () => {
    expect(auditActionMeta("item_update")).toEqual({
      label: "Edit / Opname",
      category: "item",
      tone: "amber",
    });
    expect(auditActionMeta("movement_delete")).toEqual({
      label: "Hapus Transaksi",
      category: "movement",
      tone: "rose",
    });
    expect(auditActionMeta("dml_line_update")).toEqual({
      label: "Ubah Barang DML",
      category: "dml",
      tone: "amber",
    });
    expect(auditActionMeta("transfer_create")).toEqual({
      label: "Outgoing",
      category: "movement",
      tone: "blue",
    });
    expect(auditActionMeta("transfer_cancel")).toEqual({
      label: "Batal Outgoing",
      category: "movement",
      tone: "rose",
    });
    expect(auditActionMeta("wip_production")).toEqual({
      label: "Produksi Setengah Jadi",
      category: "movement",
      tone: "blue",
    });
    expect(auditActionMeta("manual_menu_out")).toEqual({
      label: "COGS Breakfast/Banquet",
      category: "movement",
      tone: "emerald",
    });
    expect(auditActionMeta("vhp_receiving_sync")).toEqual({
      label: "Receiving VHP",
      category: "system",
      tone: "emerald",
    });
    expect(auditActionMeta("in_reconcile")).toEqual({
      label: "Cocokkan Data VHP",
      category: "movement",
      tone: "emerald",
    });
    expect(auditActionMeta("unknown_action").category).toBe("system");
  });

  it("menyusun diff Sebelum -> Sesudah secara akurat dan mengabaikan field yang tidak berubah", () => {
    const diffs = buildAuditDiffs(
      {
        item_name: "Air Mineral 600 Ml",
        unit: "Carton",
        stock_awal: 21,
        average_price: 1354,
      },
      {
        item_name: "Air Mineral 600 Ml",
        unit: "Box",
        stock_awal: 25,
        average_price: 1500,
      },
    );
    expect(diffs).toEqual([
      { field: "unit", label: "Satuan", before: "Carton", after: "Box" },
      { field: "stock_awal", label: "Stok Awal", before: "21", after: "25" },
      { field: "average_price", label: "Harga Rata-rata", before: "Rp 1.354", after: "Rp 1.500" },
    ]);

    expect(buildAuditDiffs(null, { stock_awal: 10 })).toEqual([]);
    expect(buildAuditDiffs({ stock_awal: 10 }, { stock_awal: 10.0000001 })).toEqual([]);
  });

  it("memvalidasi panjang minimal 3 karakter dan maksimal 300 karakter untuk alasan perubahan", () => {
    expect(validateChangeNote("")).toMatch(/wajib diisi/i);
    expect(validateChangeNote("  ab  ")).toMatch(/wajib diisi/i);
    expect(validateChangeNote("a".repeat(301))).toMatch(/maksimal 300/i);
    expect(validateChangeNote("Hasil stock opname 2 Des")).toBeNull();
  });
});
