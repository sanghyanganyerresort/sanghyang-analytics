"use server";

import { revalidatePath } from "next/cache";
import { canAccessDml, canEditDataSheets, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { validateChangeNote } from "@/lib/sheets/audit-log";
import { validateDmlLineInput, type DmlLineInput } from "@/lib/sheets/dml-web-input";
import { isValidIsoDate } from "@/lib/sheets/hk-web-input";
import { createClient } from "@/lib/supabase/server";

export type DmlWebActionResult =
  | { ok: true; message: string; sheetName?: string }
  | { ok: false; error: string };

const FORBIDDEN_DML_MESSAGE = "Anda tidak memiliki izin untuk mengakses tab DML.";
const FORBIDDEN_EDIT_MESSAGE =
  "Akses edit / hapus data tersimpan pada Data Sheets hanya diizinkan untuk akun Awi, Trian, Hera, Amy, Demon, dan Farras.";
const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";

function translateDmlError(message: string): string {
  if (/FORBIDDEN_READONLY/.test(message)) return READ_ONLY_FORBIDDEN_MESSAGE;
  if (/FORBIDDEN_EDIT_ACCESS/.test(message)) return FORBIDDEN_EDIT_MESSAGE;
  if (/FORBIDDEN_STORE_ACCESS/.test(message)) return FORBIDDEN_DML_MESSAGE;
  if (/DML_LINE_CONFLICT/.test(message)) {
    return "Baris DML ini baru saja diubah di tempat lain. Muat ulang halaman lalu simpan lagi.";
  }
  if (/NO_CHANGES/.test(message)) {
    return "Tidak ada perubahan data yang perlu disimpan. Ubah minimal satu nilai terlebih dahulu.";
  }
  if (/INVALID_DATE/.test(message)) return "Tanggal DML tidak valid.";
  if (/CHANGE_NOTE_REQUIRED/.test(message)) {
    return "Catatan / alasan perubahan wajib diisi minimal 3 karakter agar tercatat di log audit permanen.";
  }
  if (/CHANGE_NOTE_TOO_LONG/.test(message)) {
    return "Catatan / alasan perubahan maksimal 300 karakter.";
  }
  if (/INVALID_SOH/.test(message)) return "Sisa stok (SOH) tidak boleh negatif.";
  if (/AUDIT_LOG_IMMUTABLE/.test(message)) {
    return "Log perubahan bersifat permanen dan tidak dapat diubah atau dihapus lewat aplikasi.";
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
    return "Migrasi database terbaru (0092_sheet_audit_logs_and_guards.sql) belum terpasang. Terapkan migrasi terlebih dahulu agar pencatatan log permanen aktif.";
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

/** Membuat lembar DML baru untuk 1 tanggal (opsional catatan tambahan; selalu tercatat di Log Permanen). */
export async function createDmlWebSheet(input: {
  listDate: string;
  copyFromSheet?: string | null;
  copyQty?: boolean;
  changeNote?: string | null;
}): Promise<DmlWebActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canAccessDml(me.username)) return { ok: false, error: FORBIDDEN_DML_MESSAGE };
  if (!isValidIsoDate(input.listDate)) {
    return { ok: false, error: "Tanggal DML tidak valid." };
  }
  const cleanNote = input.changeNote?.trim() || null;
  if (cleanNote && cleanNote.length > 300) {
    return { ok: false, error: "Catatan pembukaan lembar DML maksimal 300 karakter." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_web_dml_sheet", {
    p_list_date: input.listDate,
    p_copy_from_sheet: input.copyFromSheet?.trim() || null,
    p_copy_qty: Boolean(input.copyQty),
    p_change_note: cleanNote,
  });
  if (error) return { ok: false, error: translateDmlError(error.message) };

  invalidateAfterDmlChange(me.propertyId);
  const res = (data ?? {}) as { sheet_name?: string; created?: boolean; copied_lines?: number; input_mode?: string };
  if (!res.created) {
    if (res.input_mode === "sheet") {
      return {
        ok: false,
        error: `Tanggal ${input.listDate} sudah tercatat sebagai arsip Google Sheet (${res.sheet_name ?? input.listDate}) yang terkunci. Pilih tanggal lain untuk membuat lembar DML web.`,
      };
    }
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
    message: `Lembar DML ${res.sheet_name ?? input.listDate} berhasil dibuat${copiedNote} dan tercatat di Log Permanen.`,
  };
}

/** Menambah barang baru atau mengubah 1 baris barang pada lembar DML mode web (tercatat di Log Permanen). */
export async function saveDmlWebLine(input: DmlLineInput): Promise<DmlWebActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canAccessDml(me.username)) return { ok: false, error: FORBIDDEN_DML_MESSAGE };

  const validated = validateDmlLineInput(input);
  if (validated.error || !validated.line) {
    return { ok: false, error: validated.error ?? "Isian barang DML belum lengkap." };
  }
  if (validated.line.lineId && !canEditDataSheets(me.username)) {
    return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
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
    p_change_note: validated.line.changeNote,
  });
  if (error) return { ok: false, error: translateDmlError(error.message) };

  invalidateAfterDmlChange(me.propertyId);
  const res = (data ?? {}) as { created?: boolean };
  return {
    ok: true,
    sheetName: validated.line.sheetName,
    message: res.created
      ? `Barang "${validated.line.itemName}" ditambahkan ke ${validated.line.outlet} dan tercatat di Log Permanen.`
      : `Barang "${validated.line.itemName}" berhasil diperbarui dan tercatat di Log Permanen.`,
  };
}

/** Menghapus 1 baris barang dari lembar DML mode web (wajib alasan penghapusan untuk Log Permanen). */
export async function deleteDmlWebLine(lineId: string, changeNote: string): Promise<DmlWebActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canAccessDml(me.username)) return { ok: false, error: FORBIDDEN_DML_MESSAGE };
  if (!canEditDataSheets(me.username)) return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
  if (!lineId?.trim()) return { ok: false, error: "ID baris DML tidak valid." };

  const noteErr = validateChangeNote(changeNote, "Alasan penghapusan baris DML");
  if (noteErr) return { ok: false, error: noteErr };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("delete_web_dml_line", {
    p_line_id: lineId,
    p_change_note: changeNote.trim(),
  });
  if (error) return { ok: false, error: translateDmlError(error.message) };

  invalidateAfterDmlChange(me.propertyId);
  const res = (data ?? {}) as { sheet_name?: string };
  return {
    ok: true,
    sheetName: res.sheet_name,
    message: "Baris barang dihapus, total DML dihitung ulang, dan tercatat di Log Permanen.",
  };
}

/** Menghapus 1 lembar DML buatan web (wajib alasan penghapusan untuk Log Permanen). */
export async function deleteDmlWebSheet(sheetName: string, changeNote: string): Promise<DmlWebActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canAccessDml(me.username)) return { ok: false, error: FORBIDDEN_DML_MESSAGE };
  if (!canEditDataSheets(me.username)) return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
  if (!sheetName?.trim()) return { ok: false, error: "Nama lembar DML tidak valid." };

  const noteErr = validateChangeNote(changeNote, "Alasan penghapusan lembar DML");
  if (noteErr) return { ok: false, error: noteErr };

  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_web_dml_sheet", {
    p_sheet_name: sheetName.trim(),
    p_change_note: changeNote.trim(),
  });
  if (error) return { ok: false, error: translateDmlError(error.message) };

  invalidateAfterDmlChange(me.propertyId);
  return {
    ok: true,
    message: `Lembar DML ${sheetName.trim()} dihapus dan tercatat di Log Permanen.`,
  };
}
