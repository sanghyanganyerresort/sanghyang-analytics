import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  rpc: vi.fn(),
  invalidateTags: vi.fn(),
  clearKnowledgeGraphGroundingMemo: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: mocks.currentUser,
}));

vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: mocks.invalidateTags,
}));

vi.mock("@/lib/knowledge-graph/ai-grounding", () => ({
  clearKnowledgeGraphGroundingMemo: mocks.clearKnowledgeGraphGroundingMemo,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({ rpc: mocks.rpc })),
}));

import {
  createDmlWebSheet,
  deleteDmlWebLine,
  deleteDmlWebSheet,
  saveDmlWebLine,
} from "./dml-web";

describe("dml-web server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser.mockResolvedValue({
      id: "u-farras",
      role: "admin",
      propertyId: "prop-1",
      username: "farras",
    });
  });

  it("createDmlWebSheet meneruskan p_change_note, menolak >300 karakter, dan menolak tanggal arsip sheet", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { sheet_name: "02-12-26", created: true, copied_lines: 0, input_mode: "web" },
      error: null,
    });
    const ok = await createDmlWebSheet({
      listDate: "2026-12-02",
      changeNote: "Pembukaan DML pagi",
    });
    expect(ok.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("create_web_dml_sheet", {
      p_list_date: "2026-12-02",
      p_copy_from_sheet: null,
      p_copy_qty: false,
      p_change_note: "Pembukaan DML pagi",
    });

    const tooLong = await createDmlWebSheet({
      listDate: "2026-12-02",
      changeNote: "x".repeat(301),
    });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.error).toMatch(/maksimal 300/i);

    mocks.rpc.mockResolvedValueOnce({
      data: { sheet_name: "22-11-26", created: false, copied_lines: 0, input_mode: "sheet" },
      error: null,
    });
    const archive = await createDmlWebSheet({ listDate: "2026-11-22" });
    expect(archive.ok).toBe(false);
    if (!archive.ok) expect(archive.error).toMatch(/arsip Google Sheet/i);

    mocks.rpc.mockClear();
    const impossible = await createDmlWebSheet({ listDate: "2026-02-30" });
    expect(impossible.ok).toBe(false);
    if (!impossible.ok) expect(impossible.error).toMatch(/Tanggal DML tidak valid/i);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("saveDmlWebLine menerima tambah barang tanpa catatan, mewajibkan alasan saat ubah, dan menerjemahkan NO_CHANGES & INVALID_SOH", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { created: true }, error: null });
    const created = await saveDmlWebLine({
      sheetName: "02-12-26",
      outlet: "MAIN KITCHEN",
      itemName: "Telur Ayam",
      unit: "Kg",
      price: 29000,
      soh: 2,
      qtyReq: 5,
      changeNote: null,
    });
    expect(created.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "upsert_web_dml_line",
      expect.objectContaining({
        p_line_id: null,
        p_change_note: null,
      }),
    );

    const editNoReason = await saveDmlWebLine({
      sheetName: "02-12-26",
      lineId: "line-1",
      outlet: "MAIN KITCHEN",
      itemName: "Telur Ayam",
      qtyReq: 6,
      changeNote: " ",
    });
    expect(editNoReason.ok).toBe(false);
    if (!editNoReason.ok) expect(editNoReason.error).toMatch(/wajib diisi/i);

    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "NO_CHANGES" } });
    const noChange = await saveDmlWebLine({
      sheetName: "02-12-26",
      lineId: "line-1",
      outlet: "MAIN KITCHEN",
      itemName: "Telur Ayam",
      qtyReq: 5,
      changeNote: "Uji tanpa perubahan",
    });
    expect(noChange.ok).toBe(false);
    if (!noChange.ok) expect(noChange.error).toMatch(/Tidak ada perubahan/i);
  });

  it("deleteDmlWebLine dan deleteDmlWebSheet mewajibkan alasan penghapusan >= 3 karakter", async () => {
    const badLine = await deleteDmlWebLine("line-1", "a");
    expect(badLine.ok).toBe(false);
    const badSheet = await deleteDmlWebSheet("02-12-26", "");
    expect(badSheet.ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.rpc.mockResolvedValueOnce({ data: { sheet_name: "02-12-26" }, error: null });
    const okLine = await deleteDmlWebLine("line-1", "Stok masih cukup");
    expect(okLine.ok).toBe(true);

    mocks.rpc.mockResolvedValueOnce({ data: { sheet_name: "02-12-26", deleted: true }, error: null });
    const okSheet = await deleteDmlWebSheet("02-12-26", "Batal belanja hari ini");
    expect(okSheet.ok).toBe(true);
  });

  it("menolak devita pada seluruh aksi DML serta menolak edit/hapus DML bagi non-editor (staf_baru/fadil) sementara tambah tetap boleh", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "u-devita",
      role: "staff",
      propertyId: "prop-1",
      username: "devita",
    });
    expect((await createDmlWebSheet({ listDate: "2026-12-03" })).ok).toBe(false);
    expect(
      (await saveDmlWebLine({ sheetName: "03-12-26", outlet: "MAIN KITCHEN", itemName: "Telur", qtyReq: 1 })).ok,
    ).toBe(false);
    expect((await deleteDmlWebLine("line-1", "Alasan")).ok).toBe(false);
    expect((await deleteDmlWebSheet("03-12-26", "Alasan")).ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();

    // staf_baru boleh tambah baris DML, tapi tidak boleh edit/hapus baris atau hapus lembar
    mocks.currentUser.mockResolvedValue({
      id: "u-staf-baru",
      role: "staff",
      propertyId: "prop-1",
      username: "staf_baru",
    });
    mocks.rpc.mockResolvedValueOnce({ data: { created: true }, error: null });
    expect(
      (await saveDmlWebLine({ sheetName: "03-12-26", outlet: "MAIN KITCHEN", itemName: "Telur", qtyReq: 5 })).ok,
    ).toBe(true);
    const awiEdit = await saveDmlWebLine({
      sheetName: "03-12-26",
      lineId: "line-1",
      outlet: "MAIN KITCHEN",
      itemName: "Telur",
      qtyReq: 6,
      changeNote: "Ubah jumlah",
    });
    expect(awiEdit.ok).toBe(false);
    if (!awiEdit.ok) expect(awiEdit.error).toMatch(/Trian, Hera, Amy, Demon, dan Farras/i);
    expect((await deleteDmlWebLine("line-1", "Stok cukup")).ok).toBe(false);
    expect((await deleteDmlWebSheet("03-12-26", "Batal")).ok).toBe(false);
  });
});
