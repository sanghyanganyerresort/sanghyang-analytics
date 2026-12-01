"use server";

import { revalidatePath } from "next/cache";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { validateDmlLineInput, type DmlLineInput } from "@/lib/sheets/dml-web-input";
import { createClient } from "@/lib/supabase/server";

export type DmlWebActionResult =
  | { ok: true; message: string; sheetName?: string }
  | { ok: false; error: string };

function translateDmlError(message: string): string {
  if (/DML_LINE_CONFLICT/.test(message)) {
    return "Baris DML ini baru saja diubah di tempat lain. Muat ulang halaman lalu simpan lagi.";
  }
  if (/DML_READONLY_SHEET/.test(message)) {
    return "Lembar DML ini adalah arsip Google Sheet yang terkunci. Buat atau pilih lembar DML baru di web untuk menambah atau mengubah barang.";
  }
  if (/DML_SHEET_NOT_FOUND/.test(message)) return "Lembar DML tidak ditemukan. Muat ulang halaman lalu coba lagi.";
  if (/DML_LINE_NOT_FOUND/.test(message)) return "Baris barang tidak ditemukan atau sudah dihapus.";
  if (/INVALID_PRICE/.test(message)) return "Harga tidak boleh negatif.";
  if (/INVALID_QTY/.test(message)) return "Jumlah diminta tidak boleh negatif.";
  if (/INVALID_DML_FIELDS/.test(message)) return "Outlet dan nama barang wajib diisi.";
  if (/PGRST202|42883|could not find the function|does not exist/i.test(message)) {
    return "Fitur input web DML belum aktif di database. Jalankan migrasi 0091_web_dml_and_delete_stock_item.sql terlebih dahulu.";
  }
  return `Gagal menyimpan DML: ${message}`;
}

function invalidateAfterDmlChange(propertyId: string) {
  invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(propertyId));
  clearKnowledgeGraphGroundingMemo();
  revalidatePath("/");
  revalidatePath("/data-sheets");
  revalidatePath("/marketing");
  revalidatePath("/knowledge-graph");
  revalidatePath("/pengaturan");
}

/** Membuat lembar DML baru untuk 1 tanggal (opsional menyalin daftar barang dari lembar sebelumnya). */
export async function createDmlWebSheet(input: {
  listDate: string;
  copyFromSheet?: string | null;
  copyQty?: boolean;
}): Promise<DmlWebActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.listDate)) {
    return { ok: false, error: "Tanggal DML tidak valid." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_web_dml_sheet", {
    p_list_date: input.listDate,
    p_copy_from_sheet: input.copyFromSheet?.trim() || null,
    p_copy_qty: Boolean(input.copyQty),
  });
  if (error) return { ok: false, error: translateDmlError(error.message) };

  invalidateAfterDmlChange(me.propertyId);
  const res = (data ?? {}) as { sheet_name?: string; created?: boolean; copied_lines?: number };
  if (!res.created) {
    return {
      ok: true,
      sheetName: res.sheet_name,
      message: `Lembar DML ${res.sheet_name ?? input.listDate} sudah tersedia dan siap dipakai.`,
    };
  }
  const copiedNote =
    res.copied_lines && res.copied_lines > 0
      ? ` dengan ${res.copied_lines} barang yang disalin dari lembar sebelumnya`
      : " (lembar kosong siap diisi)";
  return {
    ok: true,
    sheetName: res.sheet_name,
    message: `Lembar DML ${res.sheet_name ?? input.listDate} berhasil dibuat${copiedNote}.`,
  };
}

/** Menambah barang baru atau mengubah 1 baris barang pada lembar DML mode web. */
export async function saveDmlWebLine(input: DmlLineInput): Promise<DmlWebActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };

  const validated = validateDmlLineInput(input);
  if (validated.error || !validated.line) {
    return { ok: false, error: validated.error ?? "Isian barang DML belum lengkap." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("upsert_web_dml_line", {
    p_sheet_name: validated.line.sheetName,
    p_line_id: validated.line.lineId,
    p_outlet: validated.line.outlet,
    p_item_code: validated.line.itemCode,
    p_item_name: validated.line.itemName,
    p_unit: validated.line.unit,
    p_price: validated.line.price,
    p_soh: validated.line.soh,
    p_qty_req: validated.line.qtyReq,
    p_purchase_channel: validated.line.purchaseChannel,
    p_note: validated.line.note,
    p_expected_version: validated.line.expectedVersion,
  });
  if (error) return { ok: false, error: translateDmlError(error.message) };

  invalidateAfterDmlChange(me.propertyId);
  const res = (data ?? {}) as { created?: boolean };
  return {
    ok: true,
    sheetName: validated.line.sheetName,
    message: res.created
      ? `Barang "${validated.line.itemName}" ditambahkan ke ${validated.line.outlet}.`
      : `Barang "${validated.line.itemName}" berhasil diperbarui.`,
  };
}

/** Menghapus 1 baris barang dari lembar DML mode web. */
export async function deleteDmlWebLine(lineId: string): Promise<DmlWebActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (!lineId?.trim()) return { ok: false, error: "ID baris DML tidak valid." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("delete_web_dml_line", {
    p_line_id: lineId,
  });
  if (error) return { ok: false, error: translateDmlError(error.message) };

  invalidateAfterDmlChange(me.propertyId);
  const res = (data ?? {}) as { sheet_name?: string };
  return {
    ok: true,
    sheetName: res.sheet_name,
    message: "Baris barang berhasil dihapus dan total DML sudah dihitung ulang.",
  };
}

/** Menghapus 1 lembar DML buatan web (lembar arsip Google Sheet tidak bisa dihapus). */
export async function deleteDmlWebSheet(sheetName: string): Promise<DmlWebActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (!sheetName?.trim()) return { ok: false, error: "Nama lembar DML tidak valid." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_web_dml_sheet", {
    p_sheet_name: sheetName.trim(),
  });
  if (error) return { ok: false, error: translateDmlError(error.message) };

  invalidateAfterDmlChange(me.propertyId);
  return {
    ok: true,
    message: `Lembar DML ${sheetName.trim()} berhasil dihapus.`,
  };
}
