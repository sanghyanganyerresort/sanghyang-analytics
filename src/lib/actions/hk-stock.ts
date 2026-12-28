"use server";

import { revalidatePath } from "next/cache";
import {
  canAccessDataSheetStore,
  canEditDataSheets,
  getUserCapabilities,
  isDataSheetsOnlyUser,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { formatDateID, todayISO } from "@/lib/format-date";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { validateChangeNote } from "@/lib/sheets/audit-log";
import {
  formatLocationsSelection,
  isValidIsoDate,
  isWebStockStore,
  storeDisplayName,
  storeItemCodePrefix,
  supportsManualInColumn,
  supportsManualOutColumn,
  supportsSemiFinishedSection,
  TRANSFER_DESTINATION_STORES,
  validateDailyMovementBatch,
  validateDailyMovementDateWindow,
  validateStockPeriodNotLocked,
  validateWebStockItem,
  type DailyMovementDraft,
  type WebStockItemInput,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import { syncSingleStoreSheet } from "@/lib/sheets/sync";
import { createClient } from "@/lib/supabase/server";
import { normalizeVhpArticleCode } from "@/lib/vhp-cloud/transform";

export type HkStockActionResult =
  | { ok: true; message: string; periodMonth?: string }
  | { ok: false; error: string; hasMovementsCount?: number };

const CONFLICT_MESSAGE = "Data barang ini baru saja diubah di tempat lain. Muat ulang halaman, lalu simpan lagi.";
const FORBIDDEN_STORE_MESSAGE = "Anda tidak memiliki izin untuk mengakses divisi stok ini.";
const FORBIDDEN_EDIT_MESSAGE =
  "Akses edit / hapus data tersimpan pada Data Sheets hanya diizinkan untuk akun Awi, Trian, Hera, Amy, Demon, dan Farras.";
const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";

function resolveStore(store?: string): WebStockStore | null {
  const s = store ?? "hk";
  return isWebStockStore(s) ? s : null;
}

function translateRpcError(message: string): string {
  if (/FORBIDDEN_READONLY/.test(message)) return READ_ONLY_FORBIDDEN_MESSAGE;
  if (/FORBIDDEN_EDIT_ACCESS/.test(message)) return FORBIDDEN_EDIT_MESSAGE;
  if (/FORBIDDEN_STORE_ACCESS/.test(message)) return FORBIDDEN_STORE_MESSAGE;
  if (/SAME_STORE_TRANSFER/.test(message)) return "Divisi tujuan Outgoing tidak boleh sama dengan divisi pengirim.";
  if (/INVALID_DESTINATION_STORE/.test(message)) return "Divisi tujuan Outgoing tidak valid.";
  if (/TRANSFER_CONFLICT/.test(message)) {
    return "Data Outgoing ini baru saja diubah di tempat lain. Muat ulang halaman, lalu coba lagi.";
  }
  if (/TRANSFER_NOT_FOUND/.test(message)) return "Data Outgoing tidak ditemukan.";
  if (/TRANSFER_NOT_ACTIVE/.test(message)) return "Outgoing ini sudah dibatalkan atau tidak aktif.";
  if (/USE_TRANSFER_RPC/.test(message)) {
    return "Catatan Outgoing tidak dapat diubah di sini. Gunakan menu Outgoing.";
  }
  if (/USE_MANUAL_MENU_RPC/.test(message)) {
    return "Catatan ini berasal dari pemakaian Breakfast FIT / Banquet. Ubah melalui tab Breakfast FIT & Banquet.";
  }
  if (/IN_ONLY_MAIN_STORE/.test(message)) {
    return "Kolom IN hanya tersedia di General Store (Main). Departemen lain menerima barang lewat Outgoing dari Main Store atau Kitchen.";
  }
  if (/OUT_MANUAL_LOCKED_STORE/.test(message)) {
    return "Input OUT manual untuk departemen ini dikunci karena terisi otomatis dari penjualan kasir VHP. Untuk kirim barang ke departemen lain, gunakan Outgoing. OUT manual hanya dibuka untuk Engineering, Housekeeping, Kitchen, dan Spa.";
  }
  if (/WIP_FNB_STORE_ONLY/.test(message)) {
    return "Barang Setengah Jadi hanya berlaku untuk departemen F&B (Kitchen, d'Bistro, Sunset Grill).";
  }
  if (/WIP_IN_ONLY_QTY_IN/.test(message)) {
    return "Catatan produksi Barang Setengah Jadi (WIP IN) hanya dapat memiliki angka masuk (lebih dari 0) tanpa angka keluar.";
  }
  if (/WIP_OUT_ONLY_QTY_OUT/.test(message)) {
    return "Catatan pemakaian bahan produksi WIP (WIP OUT) hanya dapat memiliki angka keluar (lebih dari 0) tanpa angka masuk.";
  }
  if (/MENU_NOT_MANUAL_BREAKFAST_BANQUET/.test(message)) {
    return "Fitur pemakaian manual ini khusus untuk menu Breakfast FIT dan Banquet.";
  }
  const vhpMissing = /VHP_ITEM_NOT_REGISTERED:(\S+)/.exec(message);
  if (vhpMissing) {
    return `Kode barang ${vhpMissing[1]} tidak terdaftar di master inventory VHP. Pilih item dari daftar VHP.`;
  }
  if (/EMPTY_INGREDIENTS/.test(message)) {
    return "Tambahkan minimal 1 bahan baku penyusun sebelum menyimpan produksi Barang Setengah Jadi.";
  }
  if (/VHP_TRANSFER_READONLY/.test(message)) {
    return "Catatan Outgoing otomatis dari VHP tidak dapat diubah atau dihapus secara manual.";
  }
  if (/VHP_MOVEMENT_READONLY/.test(message)) {
    return "Catatan otomatis dari Receiving VHP atau OUT POS VHP tidak dapat diubah atau dihapus secara manual.";
  }
  if (/ITEM_HAS_LINKED_TRANSFERS/.test(message)) {
    return "Barang ini terhubung dengan catatan Outgoing/Ingoing, transaksi VHP, Barang Setengah Jadi, atau pemakaian manual Breakfast FIT & Banquet sehingga tidak dapat dihapus.";
  }
  if (/RECONCILE_ITEM_MISMATCH/.test(message)) {
    return "Catatan manual dan data VHP harus untuk barang yang sama.";
  }
  if (/RECONCILE_MONTH_MISMATCH/.test(message)) {
    return "Catatan manual dan data VHP harus berada pada bulan stok yang sama.";
  }
  if (/RECONCILE_INVALID_MANUAL|RECONCILE_INVALID_VHP/.test(message)) {
    return "Hanya catatan manual yang sesuai yang dapat dicocokkan dengan data otomatis VHP.";
  }
  if (/ALREADY_RECONCILED/.test(message)) {
    return "Catatan manual ini sudah pernah dicocokkan dengan data VHP.";
  }
  if (/INVALID_CONTENT/.test(message)) return "Isi kemasan (content) harus lebih dari 0.";
  if (/INVALID_MOVEMENT_KIND/.test(message)) return "Jenis transaksi stok tidak valid.";
  if (/INVALID_ACTION/.test(message)) return "Tindakan transfer tidak valid.";
  const futureMonth = /FUTURE_MONTH_NOT_ALLOWED:(\d{4}-\d{2}-\d{2})/.exec(message);
  if (futureMonth) {
    return `Periode bulan masa depan belum dapat dibuka atau diubah (bulan berjalan saat ini ${futureMonth[1].slice(0, 7)}).`;
  }
  if (/FUTURE_MONTH_NOT_ALLOWED/.test(message)) {
    return "Periode bulan masa depan belum dapat dibuka atau diubah.";
  }
  if (/PERIOD_LOCKED|BACKDATE_GRACE_EXPIRED/.test(message)) {
    return "Migrasi database terbaru (0126) belum diterapkan sehingga aturan batas tanggal lama masih aktif.";
  }
  const futureDate = /FUTURE_DATE_NOT_ALLOWED:(\d{4}-\d{2}-\d{2})/.exec(message);
  if (futureDate) {
    return `Tanggal input stok tidak boleh melebihi hari ini (${formatDateID(futureDate[1])}).`;
  }
  if (/FUTURE_DATE_NOT_ALLOWED/.test(message)) {
    return "Tanggal input stok tidak boleh melebihi hari ini.";
  }
  if (/STOCK_ITEM_CONFLICT/.test(message)) return CONFLICT_MESSAGE;
  if (/NO_CHANGES/.test(message)) {
    return "Tidak ada perubahan data yang perlu disimpan. Ubah minimal satu nilai terlebih dahulu.";
  }
  if (/TOO_MANY_ENTRIES/.test(message)) return "Maksimal 300 baris dalam sekali simpan.";
  if (/INVALID_DATE/.test(message)) return "Tanggal atau bulan yang dipilih tidak valid.";
  if (/ITEM_CODE_EXISTS/.test(message)) {
    return "Kode barang tersebut sudah ada pada bulan ini. Gunakan kode lain atau edit lewat ikon pensil pada baris barang terkait.";
  }
  if (/CHANGE_NOTE_REQUIRED/.test(message)) {
    return "Catatan / alasan perubahan wajib diisi minimal 3 karakter agar tercatat di log audit permanen.";
  }
  if (/CHANGE_NOTE_TOO_LONG/.test(message)) {
    return "Catatan / alasan perubahan maksimal 300 karakter.";
  }
  if (/INVALID_STOCK_AWAL/.test(message)) return "Stok awal tidak boleh negatif.";
  if (/INVALID_PRICE/.test(message)) return "Harga rata-rata tidak boleh negatif.";
  if (/AUDIT_LOG_IMMUTABLE/.test(message)) {
    return "Log perubahan bersifat permanen dan tidak dapat diubah atau dihapus lewat aplikasi.";
  }
  if (/MONTH_READONLY_SHEET/.test(message)) {
    return "Bulan ini adalah arsip Google Sheet yang terkunci. Pilih atau buka bulan mode web untuk mencatat perubahan.";
  }
  if (/LOCATION_REQUIRED/.test(message)) return "Pilih lokasi pemakaian untuk barang yang keluar.";
  if (/INVALID_QTY/.test(message)) return "Jumlah masuk atau keluar harus lebih dari 0 dan tidak boleh negatif.";
  if (/ITEM_NOT_FOUND/.test(message)) return "Barang tidak ditemukan pada bulan aktif. Muat ulang halaman lalu coba lagi.";
  if (/MOVEMENT_NOT_FOUND/.test(message)) return "Catatan transaksi tidak ditemukan atau sudah dihapus.";
  if (/CROSS_MONTH_EDIT_NOT_ALLOWED/.test(message)) return "Tanggal edit harus tetap berada di bulan yang sama.";
  if (/INVALID_STORE|sheet_hk_months_store_check|sheet_hk_deleted_items_store_check|sheet_audit_logs_store_check/i.test(message)) {
    return "Divisi stok belum didukung oleh skema database saat ini. Pastikan migrasi 0096_daily_inventory_outlet_stores.sql, 0110_inventory_pdf_divisions.sql, dan 0111_inventory_pdf_batch2_divisions.sql sudah diterapkan.";
  }
  if (/PGRST202|42883|could not find the function|does not exist/i.test(message)) {
    return "Migrasi database terbaru (0092 / 0112) belum terpasang. Terapkan migrasi terlebih dahulu agar fitur stok & transfer aktif.";
  }
  return `Gagal menyimpan stok: ${message}`;
}

function invalidateAfterHkStockChange(propertyId: string) {
  invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(propertyId));
  clearKnowledgeGraphGroundingMemo();
  revalidatePath("/");
  revalidatePath("/data-sheets");
  revalidatePath("/marketing");
  revalidatePath("/knowledge-graph");
  revalidatePath("/pengaturan");
}

/** Membuka bulan baru mode web untuk salah satu divisi stok, membawa stok akhir bulan terakhir sebelumnya sebagai stok awal. */
export async function openHkWebMonth(
  targetMonth: string,
  store: WebStockStore = "hk",
  changeNote?: string,
): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  const validStore = resolveStore(store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };
  if (!canAccessDataSheetStore(me.username, validStore)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  if (!/^\d{4}-\d{2}-01$/.test(targetMonth)) {
    return { ok: false, error: "Format bulan tidak valid." };
  }
  const periodErr = validateStockPeriodNotLocked(targetMonth, todayISO());
  if (periodErr) return { ok: false, error: periodErr };
  const trimmedNote = changeNote?.trim() ?? "";
  if (trimmedNote.length > 300) {
    return { ok: false, error: "Catatan pembukaan bulan stok maksimal 300 karakter." };
  }
  const effectiveNote =
    trimmedNote || `Pembukaan bulan stok web ${storeDisplayName(validStore)} ${targetMonth.slice(0, 7)}`;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("open_web_stock_month", {
    p_store: validStore,
    p_target_month: targetMonth,
    p_change_note: effectiveNote,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { created?: boolean; copied_items?: number; input_mode?: string };
  if (res.created) {
    return {
      ok: true,
      periodMonth: targetMonth,
      message: `Bulan baru ${storeDisplayName(validStore)} berhasil dibuka di web dengan ${res.copied_items ?? 0} barang dari stok akhir bulan sebelumnya.`,
    };
  }
  if (res.input_mode === "sheet") {
    return {
      ok: false,
      error: `Bulan ${targetMonth.slice(0, 7)} pada ${storeDisplayName(validStore)} adalah arsip Google Sheet yang terkunci dan tidak dapat dibuka sebagai bulan input web.`,
    };
  }
  return {
    ok: true,
    periodMonth: targetMonth,
    message: `Bulan ${storeDisplayName(validStore)} tersebut sudah terbuka dan siap digunakan.`,
  };
}

function isMissingBatchOpenRpcError(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "PGRST202" || err.code === "42883") return true;
  return /PGRST202|42883|could not find the function|does not exist/i.test(err.message ?? "");
}

/** Membuka bulan berjalan secara otomatis dan idempoten untuk seluruh divisi stok yang belum membukanya. */
export async function ensureCurrentWebStockMonths(
  targetMonth: string,
  stores: WebStockStore[],
): Promise<HkStockActionResult & { openedStores?: WebStockStore[] }> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!/^\d{4}-\d{2}-01$/.test(targetMonth)) {
    return { ok: false, error: "Format bulan tidak valid." };
  }
  const periodErr = validateStockPeriodNotLocked(targetMonth, todayISO());
  if (periodErr) return { ok: false, error: periodErr };

  const uniqueStores = [...new Set(stores)].filter(
    (s): s is WebStockStore => isWebStockStore(s) && canAccessDataSheetStore(me.username, s),
  );
  if (uniqueStores.length === 0) {
    return { ok: true, periodMonth: targetMonth, openedStores: [], message: "Semua divisi sudah siap." };
  }

  const supabase = await createClient();
  const batchRes = await supabase.rpc("open_web_stock_months_batch", {
    p_stores: uniqueStores,
    p_target_month: targetMonth,
  });

  if (!batchRes.error && Array.isArray(batchRes.data)) {
    const openedStores = (batchRes.data as unknown[]).filter(
      (s): s is WebStockStore => typeof s === "string" && isWebStockStore(s),
    );
    if (openedStores.length > 0) {
      invalidateAfterHkStockChange(me.propertyId);
    }
    return {
      ok: true,
      periodMonth: targetMonth,
      openedStores,
      message:
        openedStores.length > 0
          ? `Bulan baru otomatis disiapkan untuk ${openedStores.map(storeDisplayName).join(", ")}.`
          : "Semua divisi sudah terbuka untuk bulan ini.",
    };
  }

  if (batchRes.error && !isMissingBatchOpenRpcError(batchRes.error)) {
    return { ok: false, error: translateRpcError(batchRes.error.message) };
  }

  // Fallback sekuensial bila migrasi 0142 (open_web_stock_months_batch) belum terpasang atau pada mock tes lama.
  // Blok finally memastikan invalidasi cache tetap berjalan untuk divisi yang sudah telanjur terbuka walau divisi berikutnya gagal.
  const openedStores: WebStockStore[] = [];
  try {
    for (const store of uniqueStores) {
      const { data, error } = await supabase.rpc("open_web_stock_month", {
        p_store: store,
        p_target_month: targetMonth,
        p_change_note: `Pembukaan otomatis bulan stok web ${storeDisplayName(store)} ${targetMonth.slice(0, 7)}`,
      });
      if (error) return { ok: false, error: translateRpcError(error.message) };
      const res = (data ?? {}) as { created?: boolean };
      if (res.created) openedStores.push(store);
    }
  } finally {
    if (openedStores.length > 0) {
      invalidateAfterHkStockChange(me.propertyId);
    }
  }

  return {
    ok: true,
    periodMonth: targetMonth,
    openedStores,
    message:
      openedStores.length > 0
        ? `Bulan baru otomatis disiapkan untuk ${openedStores.map(storeDisplayName).join(", ")}.`
        : "Semua divisi sudah terbuka untuk bulan ini.",
  };
}

/** Menyimpan 1 atau banyak catatan masuk/keluar harian untuk divisi stok pilihan dalam transaksi atomik. */
export async function recordHkDailyMovements(input: {
  store?: WebStockStore;
  movementDate: string;
  entries: DailyMovementDraft[];
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  const validStore = resolveStore(input.store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };
  if (!canAccessDataSheetStore(me.username, validStore)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }

  const validated = validateDailyMovementBatch(input.movementDate, input.entries);
  if (validated.error) return { ok: false, error: validated.error };
  if (!supportsManualInColumn(validStore) && validated.entries.some((e) => e.qtyIn > 0 || e.movementKind === "in_manual")) {
    return {
      ok: false,
      error: "Input IN manual hanya tersedia di General Store (Main). Departemen lain menerima barang lewat Outgoing dari Main Store / Kitchen.",
    };
  }
  if (
    !supportsManualOutColumn(validStore) &&
    validated.entries.some(
      (e) => e.qtyOut > 0 || e.movementKind === "out_sales" || e.movementKind === "out_usage",
    )
  ) {
    return {
      ok: false,
      error:
        "Input OUT manual untuk departemen ini dikunci karena terisi otomatis dari penjualan kasir VHP. Untuk kirim barang ke departemen lain, gunakan Outgoing. OUT manual hanya dibuka untuk Engineering, Housekeeping, Kitchen, dan Spa.",
    };
  }

  const today = todayISO();
  const periodMonth = `${input.movementDate.slice(0, 7)}-01`;
  const periodErr = validateStockPeriodNotLocked(periodMonth, today);
  if (periodErr) return { ok: false, error: periodErr };
  const dateErr = validateDailyMovementDateWindow(input.movementDate, today);
  if (dateErr) return { ok: false, error: dateErr };

  const supabase = await createClient();
  // Kirim seluruh batch (maks 300 baris) dalam 1 transaksi RPC atomik agar tidak pernah tersimpan sebagian/ganda.
  const { data, error } = await supabase.rpc("record_web_stock_movements", {
    p_store: validStore,
    p_movement_date: input.movementDate,
    p_entries: validated.entries,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };
  const res = (data ?? {}) as { inserted?: number; period_month?: string };
  const totalInserted = res.inserted ?? validated.entries.length;
  const savedMonth = res.period_month ?? `${input.movementDate.slice(0, 7)}-01`;

  invalidateAfterHkStockChange(me.propertyId);
  return {
    ok: true,
    periodMonth: savedMonth,
    message: `Tersimpan ${totalInserted} catatan harian ${storeDisplayName(validStore)} untuk tanggal ${formatDateID(input.movementDate)}. Stok akhir sudah terhitung otomatis dan tercatat di Log Permanen.`,
  };
}

/** Mengubah 1 baris catatan masuk/keluar harian pada bulan mode web (wajib alasan perubahan untuk log permanen). */
export async function updateHkMovement(input: {
  id: string;
  movementDate: string;
  qtyIn: number;
  qtyOut: number;
  location: string;
  note?: string | null;
  changeNote: string;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canEditDataSheets(me.username)) {
    return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
  }
  if (!input.id?.trim()) return { ok: false, error: "ID catatan tidak valid." };
  if (!isValidIsoDate(input.movementDate)) {
    return { ok: false, error: "Tanggal catatan tidak valid." };
  }
  const today = todayISO();
  const periodErr = validateStockPeriodNotLocked(`${input.movementDate.slice(0, 7)}-01`, today);
  if (periodErr) return { ok: false, error: periodErr };
  if (input.movementDate > today) {
    return { ok: false, error: `Tanggal input stok tidak boleh melebihi hari ini (${formatDateID(today)}).` };
  }

  const noteErr = validateChangeNote(input.changeNote, "Alasan perubahan transaksi");
  if (noteErr) return { ok: false, error: noteErr };

  const qtyIn = Number(input.qtyIn ?? 0);
  const qtyOut = Number(input.qtyOut ?? 0);
  if (!Number.isFinite(qtyIn) || !Number.isFinite(qtyOut) || qtyIn < 0 || qtyOut < 0 || (qtyIn === 0 && qtyOut === 0)) {
    return { ok: false, error: "Jumlah masuk atau keluar harus lebih dari 0 dan tidak boleh negatif." };
  }
  const location = formatLocationsSelection([String(input.location ?? "")]);
  if (qtyOut > 0 && !location) {
    return { ok: false, error: "Pilih lokasi pemakaian untuk barang yang keluar." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("update_web_stock_movement", {
    p_movement_id: input.id,
    p_movement_date: input.movementDate,
    p_qty_in: qtyIn,
    p_qty_out: qtyOut,
    p_location: qtyOut > 0 ? location : null,
    p_note: input.note?.trim() ? input.note.trim().slice(0, 300) : null,
    p_change_note: input.changeNote.trim(),
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  return { ok: true, message: "Catatan harian diperbarui, stok akhir dihitung ulang, dan tercatat di Log Permanen." };
}

/** Menghapus 1 baris catatan harian pada bulan mode web lalu menghitung ulang stok akhir (wajib alasan penghapusan). */
export async function deleteHkMovement(id: string, changeNote: string): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canEditDataSheets(me.username)) {
    return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
  }
  if (!id?.trim()) return { ok: false, error: "ID catatan tidak valid." };

  const noteErr = validateChangeNote(changeNote, "Alasan penghapusan transaksi");
  if (noteErr) return { ok: false, error: noteErr };

  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_web_stock_movement", {
    p_movement_id: id,
    p_change_note: changeNote.trim(),
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  return { ok: true, message: "Catatan harian dihapus, stok akhir diperbarui, dan tercatat di Log Permanen." };
}

/** Menambah barang baru atau mengoreksi data / stok awal / harga pada bulan mode web (dengan OCC & Log Permanen). */
export async function saveHkWebItem(
  input: WebStockItemInput & { store?: WebStockStore },
): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  const validStore = resolveStore(input.store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };
  if (!canAccessDataSheetStore(me.username, validStore)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }

  const validated = validateWebStockItem(input, new Set(), storeItemCodePrefix(validStore));
  if (validated.error || !validated.item) {
    return { ok: false, error: validated.error ?? "Isian barang tidak lengkap." };
  }
  if (validated.item.mode === "update" && !canEditDataSheets(me.username)) {
    return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
  }
  const periodErr = validateStockPeriodNotLocked(validated.item.periodMonth, todayISO());
  if (periodErr) return { ok: false, error: periodErr };

  const supabase = await createClient();
  let rpcCode = validated.item.itemCode;
  let rpcName = validated.item.itemName;
  let rpcUnit = validated.item.unit;
  let rpcContent = validated.item.content;

  if (validated.item.mode === "create") {
    const normalizedCode = normalizeVhpArticleCode(input.itemCode);
    if (!normalizedCode) {
      return {
        ok: false,
        error:
          "Tambah barang baru wajib memilih dari Master Barang VHP. Jika barang belum ada di VHP, minta Pak Trian daftarkan dulu di VHP.",
      };
    }
    const { data: masterRow, error: masterErr } = await supabase
      .from("vhp_master_items")
      .select("item_code, item_name, unit, content, is_active")
      .eq("property_id", me.propertyId)
      .eq("item_code", normalizedCode)
      .maybeSingle();
    if (masterErr) {
      return { ok: false, error: `Gagal memeriksa Master Barang VHP: ${masterErr.message}` };
    }
    if (!masterRow || (masterRow as { is_active?: boolean | null }).is_active === false) {
      return {
        ok: false,
        error: `Barang berkode "${normalizedCode}" belum terdaftar di Master Barang VHP. Minta Pak Trian daftarkan dulu di VHP.`,
      };
    }
    rpcCode = String(masterRow.item_code);
    rpcName = String(masterRow.item_name);
    rpcUnit = masterRow.unit ? String(masterRow.unit) : null;
    const masterContent = Number(masterRow.content ?? 1);
    rpcContent = Number.isFinite(masterContent) && masterContent > 0 ? masterContent : 1;
  }

  const rpcArgs: Record<string, unknown> = {
    p_store: validStore,
    p_period_month: validated.item.periodMonth,
    p_item_code: rpcCode,
    p_item_name: rpcName,
    p_unit: rpcUnit,
    p_stock_awal: validated.item.stockAwal,
    p_average_price: validated.item.averagePrice,
    p_expected_version: validated.item.expectedVersion,
    p_mode: validated.item.mode,
    p_change_note: validated.item.changeNote,
  };
  if (rpcContent !== undefined) {
    rpcArgs.p_content = rpcContent;
  }
  if (validated.item.lastPrice !== undefined) {
    rpcArgs.p_last_price = validated.item.lastPrice;
  }
  const { data, error } = await supabase.rpc("upsert_web_stock_item", rpcArgs);
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { created?: boolean; item_code?: string };
  const finalCode = res.item_code ?? rpcCode;
  return {
    ok: true,
    periodMonth: validated.item.periodMonth,
    message: res.created
      ? `Barang baru "${rpcName}" (${finalCode}) berhasil ditambahkan dari Master Barang VHP dan tercatat di Log Permanen.`
      : `Perubahan data / opname "${rpcName}" berhasil disimpan dan tercatat di Log Permanen.`,
  };
}

/** Menghapus 1 barang dari bulan mode web; wajib alasan penghapusan dan tercatat di Log Permanen. */
export async function deleteHkWebItem(input: {
  store?: WebStockStore;
  periodMonth: string;
  itemCode: string;
  forceWithMovements?: boolean;
  changeNote: string;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canEditDataSheets(me.username)) {
    return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
  }
  const validStore = resolveStore(input.store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };
  if (!canAccessDataSheetStore(me.username, validStore)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  if (!/^\d{4}-\d{2}-01$/.test(input.periodMonth)) {
    return { ok: false, error: "Format bulan tidak valid." };
  }
  const periodErr = validateStockPeriodNotLocked(input.periodMonth, todayISO());
  if (periodErr) return { ok: false, error: periodErr };
  const code = String(input.itemCode ?? "").trim();
  if (!code) return { ok: false, error: "Pilih barang yang ingin dihapus terlebih dahulu." };

  const noteErr = validateChangeNote(input.changeNote, "Alasan penghapusan barang");
  if (noteErr) return { ok: false, error: noteErr };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("delete_web_stock_item", {
    p_store: validStore,
    p_period_month: input.periodMonth,
    p_item_code: code,
    p_force_with_movements: Boolean(input.forceWithMovements),
    p_change_note: input.changeNote.trim(),
  });
  if (error) {
    const movMatch = /ITEM_HAS_MOVEMENTS:(\d+)/.exec(error.message);
    if (movMatch) {
      const count = Number(movMatch[1]);
      return {
        ok: false,
        hasMovementsCount: count,
        error: `Barang ini sudah punya ${count} catatan masuk/keluar di bulan ini. Tekan "Hapus beserta catatannya" bila Anda yakin ingin menghapus semuanya.`,
      };
    }
    return { ok: false, error: translateRpcError(error.message) };
  }

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { item_name?: string; deleted_movements?: number };
  const extra =
    res.deleted_movements && res.deleted_movements > 0
      ? ` beserta ${res.deleted_movements} catatan hariannya`
      : "";
  return {
    ok: true,
    periodMonth: input.periodMonth,
    message: `Barang "${res.item_name ?? code}" berhasil dihapus dari ${storeDisplayName(validStore)}${extra} dan tercatat di Log Permanen.`,
  };
}

/**
 * Menarik ulang Google Sheet bulan arsip (misal November) untuk 1 divisi stok
 * dan otomatis memperbarui stok awal di bulan mode web berikutnya tanpa menghapus catatan web.
 */
export async function pullStoreSheetAndRefreshOpening(
  store: WebStockStore = "hk",
): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (isDataSheetsOnlyUser(me.username) || !canEditDataSheets(me.username)) {
    return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
  }
  const validStore = resolveStore(store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };
  if (!canAccessDataSheetStore(me.username, validStore)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }

  const target = process.env.SHEETS_PROPERTY_ID?.trim();
  if (!target) return { ok: false, error: "Pengaturan Google Sheet belum aktif di server." };
  if (me.propertyId !== target) return { ok: false, error: "Google Sheet ini bukan milik properti Anda." };

  try {
    const res = await syncSingleStoreSheet(target, validStore);
    if (res.status === "error" || res.status === "not_configured") {
      return { ok: false, error: res.message };
    }

    invalidateAfterHkStockChange(me.propertyId);

    const carried = res.carryOver ?? [];
    const updated = carried.reduce((s, c) => s + c.updatedItems, 0);
    const inserted = carried.reduce((s, c) => s + c.insertedItems, 0);
    const name = storeDisplayName(validStore);

    if (carried.length === 0) {
      return {
        ok: true,
        message:
          res.status === "changed"
            ? `Data Google Sheet ${name} berhasil ditarik terbaru. Buka bulan berjalan jika sudah siap mulai mencatat di web.`
            : `Data Google Sheet ${name} sudah paling baru (tidak ada perubahan).`,
      };
    }

    if (updated > 0 || inserted > 0) {
      return {
        ok: true,
        message: `Data terbaru ${name} berhasil ditarik. Stok awal bulan aktif ikut diperbarui (${updated} barang berubah, ${inserted} barang baru) dan catatan harian web tetap aman.`,
      };
    }

    return {
      ok: true,
      message: `Data ${name} sudah dicek ke Google Sheet. Stok awal bulan aktif sudah cocok dengan angka akhir bulan sebelumnya.`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Gagal menarik data Google Sheet." };
  }
}

/** Mengirim transfer stok antar-divisi secara atomik (Opsi A: langsung potong asal & tambah tujuan). */
export async function createWebStockTransfer(input: {
  fromStore: WebStockStore;
  toStore: WebStockStore;
  transferDate: string;
  itemCode: string;
  qty: number;
  docNo?: string | null;
  note?: string | null;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };

  const validFrom = resolveStore(input.fromStore);
  if (!validFrom) return { ok: false, error: "Divisi pengirim tidak dikenali." };
  if (!canAccessDataSheetStore(me.username, validFrom)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  const validTo = resolveStore(input.toStore);
  if (!validTo || !(TRANSFER_DESTINATION_STORES as readonly string[]).includes(validTo)) {
    return { ok: false, error: "Pilih divisi tujuan Outgoing yang valid." };
  }
  if (validFrom === validTo) {
    return { ok: false, error: "Divisi tujuan Outgoing tidak boleh sama dengan divisi pengirim." };
  }

  if (!isValidIsoDate(input.transferDate)) {
    return { ok: false, error: "Tanggal Outgoing tidak valid." };
  }
  const today = todayISO();
  const periodMonth = `${input.transferDate.slice(0, 7)}-01`;
  const periodErr = validateStockPeriodNotLocked(periodMonth, today);
  if (periodErr) return { ok: false, error: periodErr };
  const dateErr = validateDailyMovementDateWindow(input.transferDate, today);
  if (dateErr) return { ok: false, error: dateErr };

  const itemCode = String(input.itemCode ?? "").trim();
  if (!itemCode) return { ok: false, error: "Pilih barang yang akan dikirim Outgoing terlebih dahulu." };

  const qty = Number(input.qty);
  if (!Number.isFinite(qty) || qty <= 0) {
    return { ok: false, error: "Jumlah Outgoing harus lebih dari 0." };
  }

  const docNo = String(input.docNo ?? "").trim();
  if (docNo.length > 80) return { ok: false, error: "Nomor bon maksimal 80 karakter." };
  const note = String(input.note ?? "").trim();
  if (note.length > 300) return { ok: false, error: "Catatan Outgoing maksimal 300 karakter." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_web_stock_transfer", {
    p_from_store: validFrom,
    p_to_store: validTo,
    p_transfer_date: input.transferDate,
    p_item_code: itemCode,
    p_qty: qty,
    p_doc_no: docNo || null,
    p_note: note || null,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { item_name?: string; period_month?: string; auto_created_dest_item?: boolean };
  const autoCreatedHint = res.auto_created_dest_item
    ? ` Artikel tujuan belum ada sehingga otomatis dibuat di ${storeDisplayName(validTo)}.`
    : "";
  return {
    ok: true,
    periodMonth: res.period_month ?? periodMonth,
    message: `Outgoing ${res.item_name ?? itemCode} (${qty}) dari ${storeDisplayName(validFrom)} ke ${storeDisplayName(validTo)} berhasil dicatat.${autoCreatedHint}`,
  };
}

/** Mengoreksi jumlah/catatan atau membatalkan transfer antar-divisi (khusus editor: awi, trian, demon, farras; ber-OCC). */
export async function updateOrCancelWebStockTransfer(input: {
  transferId: string;
  expectedVersion: number;
  action: "update" | "cancel";
  qty?: number | null;
  docNo?: string | null;
  note?: string | null;
  changeNote: string;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canEditDataSheets(me.username)) {
    return { ok: false, error: FORBIDDEN_EDIT_MESSAGE };
  }
  if (!input.transferId?.trim()) return { ok: false, error: "ID Outgoing tidak valid." };
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    return { ok: false, error: "Versi data Outgoing tidak valid. Muat ulang halaman lalu coba lagi." };
  }
  if (input.action !== "update" && input.action !== "cancel") {
    return { ok: false, error: "Tindakan Outgoing tidak valid." };
  }

  const noteErr = validateChangeNote(
    input.changeNote,
    input.action === "cancel" ? "Alasan pembatalan Outgoing" : "Alasan koreksi Outgoing",
  );
  if (noteErr) return { ok: false, error: noteErr };

  let qtyParam: number | null = null;
  if (input.action === "update") {
    const q = Number(input.qty);
    if (!Number.isFinite(q) || q <= 0) {
      return { ok: false, error: "Jumlah Outgoing harus lebih dari 0." };
    }
    qtyParam = q;
  }

  const docNo = String(input.docNo ?? "").trim();
  if (docNo.length > 80) return { ok: false, error: "Nomor bon maksimal 80 karakter." };
  const note = String(input.note ?? "").trim();
  if (note.length > 300) return { ok: false, error: "Catatan Outgoing maksimal 300 karakter." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("update_or_cancel_web_stock_transfer", {
    p_transfer_id: input.transferId.trim(),
    p_expected_version: input.expectedVersion,
    p_action: input.action,
    p_qty: qtyParam,
    p_doc_no: input.action === "update" ? docNo || null : null,
    p_note: input.action === "update" ? note || null : null,
    p_change_note: input.changeNote.trim(),
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  return {
    ok: true,
    message:
      input.action === "cancel"
        ? "Outgoing berhasil dibatalkan. Stok kedua divisi sudah dihitung ulang dan tercatat di Log Permanen."
        : "Outgoing berhasil dikoreksi. Stok kedua divisi sudah dihitung ulang dan tercatat di Log Permanen.",
  };
}

/** Mencocokkan catatan masuk manual terhadap Receiving VHP (anti-dobel Opsi A: tetap disimpan sebagai jejak audit tanpa hitung ganda). */
export async function reconcileManualInWithVhp(input: {
  store: WebStockStore;
  manualMovementId: string;
  vhpMovementId: string;
  changeNote?: string | null;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };

  const validStore = resolveStore(input.store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };
  if (!canAccessDataSheetStore(me.username, validStore)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  if (!input.manualMovementId?.trim() || !input.vhpMovementId?.trim()) {
    return { ok: false, error: "Data masuk manual atau Receiving VHP tidak valid." };
  }
  const trimmedNote = String(input.changeNote ?? "").trim();
  if (trimmedNote.length > 300) {
    return { ok: false, error: "Catatan pencocokan maksimal 300 karakter." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("reconcile_manual_in_with_vhp", {
    p_store: validStore,
    p_manual_movement_id: input.manualMovementId.trim(),
    p_vhp_movement_id: input.vhpMovementId.trim(),
    p_change_note: trimmedNote || "Cocokkan masuk manual dengan data Receiving VHP",
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  return {
    ok: true,
    message: "Catatan masuk manual berhasil dicocokkan dengan data Receiving VHP. Stok sudah dihitung ulang tanpa hitung ganda.",
  };
}

/** Mendaftarkan atau mengatur opname awal Barang Setengah Jadi (WIP) pada departemen F&B (Kitchen, d'Bistro, Sunset Grill). */
export async function registerWipItemAction(input: {
  store: WebStockStore;
  periodMonth: string;
  recipeNo: number;
  itemName: string;
  unit?: string | null;
  stockAwal?: number;
  changeNote?: string | null;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  const validStore = resolveStore(input.store);
  if (!validStore || !supportsSemiFinishedSection(validStore)) {
    return { ok: false, error: "Barang Setengah Jadi hanya berlaku untuk departemen F&B (Kitchen, d'Bistro, Sunset Grill)." };
  }
  if (!canAccessDataSheetStore(me.username, validStore)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  if (!/^\d{4}-\d{2}-01$/.test(input.periodMonth)) {
    return { ok: false, error: "Format bulan tidak valid." };
  }
  const periodErr = validateStockPeriodNotLocked(input.periodMonth, todayISO());
  if (periodErr) return { ok: false, error: periodErr };
  if (!Number.isInteger(input.recipeNo) || input.recipeNo <= 0) {
    return { ok: false, error: "Pilih resep barang setengah jadi VHP terlebih dahulu." };
  }
  const itemName = String(input.itemName ?? "").trim();
  if (itemName.length < 2) return { ok: false, error: "Nama barang setengah jadi minimal 2 huruf." };
  const stockAwal = Number(input.stockAwal ?? 0);
  if (!Number.isFinite(stockAwal) || stockAwal < 0) {
    return { ok: false, error: "Stok awal tidak boleh negatif." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("register_wip_item", {
    p_store: validStore,
    p_period_month: input.periodMonth,
    p_recipe_no: input.recipeNo,
    p_item_name: itemName,
    p_unit: input.unit?.trim() || "Porsi",
    p_stock_awal: stockAwal,
    p_change_note: input.changeNote?.trim() || null,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { item_code?: string };
  return {
    ok: true,
    periodMonth: input.periodMonth,
    message: `Barang setengah jadi "${itemName}" (${res.item_code ?? `WIP-${input.recipeNo}`}) tersimpan di ${storeDisplayName(validStore)}. Penjualan kasir otomatis memotong stok ini.`,
  };
}

/** Mencatat produksi Barang Setengah Jadi: menambah stok WIP (+wip_in) dan memotong bahan baku penyusun (-wip_out) secara atomik. */
export async function recordWipProductionAction(input: {
  store: WebStockStore;
  movementDate: string;
  recipeNo: number;
  itemName: string;
  unit?: string | null;
  qtyProduced: number;
  ingredients: Array<{
    itemCode: string;
    qtyOut: number;
    store?: WebStockStore;
    itemName?: string | null;
    unit?: string | null;
  }>;
  note?: string | null;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  const validStore = resolveStore(input.store);
  if (!validStore || !supportsSemiFinishedSection(validStore)) {
    return { ok: false, error: "Barang Setengah Jadi hanya berlaku untuk departemen F&B (Kitchen, d'Bistro, Sunset Grill)." };
  }
  if (!canAccessDataSheetStore(me.username, validStore)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  const today = todayISO();
  const dateErr = validateDailyMovementDateWindow(input.movementDate, today);
  if (dateErr) return { ok: false, error: dateErr };
  if (!Number.isInteger(input.recipeNo) || input.recipeNo <= 0) {
    return { ok: false, error: "Pilih barang setengah jadi dari daftar resep VHP." };
  }
  const qtyProduced = Number(input.qtyProduced);
  if (!Number.isFinite(qtyProduced) || qtyProduced <= 0) {
    return { ok: false, error: "Jumlah produksi harus lebih dari 0." };
  }
  if (!Array.isArray(input.ingredients) || input.ingredients.length === 0) {
    return { ok: false, error: "Tambahkan minimal 1 bahan baku penyusun." };
  }
  for (const ing of input.ingredients) {
    const ingStore = ing.store ? resolveStore(ing.store) : validStore;
    if (!ingStore || !canAccessDataSheetStore(me.username, ingStore)) {
      return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
    }
    if (!ing.itemCode?.trim() || !Number.isFinite(Number(ing.qtyOut)) || Number(ing.qtyOut) <= 0) {
      return { ok: false, error: "Kode bahan baku dan jumlah keluar harus lebih dari 0." };
    }
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("record_wip_production", {
    p_store: validStore,
    p_movement_date: input.movementDate,
    p_recipe_no: input.recipeNo,
    p_item_name: input.itemName.trim(),
    p_unit: input.unit?.trim() || "Porsi",
    p_qty_produced: qtyProduced,
    p_ingredients: input.ingredients.map((i) => ({
      itemCode: i.itemCode.trim(),
      qtyOut: Number(i.qtyOut),
      store: i.store ?? validStore,
      itemName: i.itemName ?? null,
      unit: i.unit ?? null,
    })),
    p_note: input.note?.trim() || null,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  return {
    ok: true,
    periodMonth: `${input.movementDate.slice(0, 7)}-01`,
    message: `Produksi ${input.itemName.trim()} (+${qtyProduced} ${input.unit?.trim() || "Porsi"}) tanggal ${formatDateID(input.movementDate)} tersimpan; ${input.ingredients.length} bahan baku otomatis terpotong.`,
  };
}

/** Menyimpan pemakaian bahan baku manual khusus menu Breakfast FIT & Banquet (otomatis dikali qty terjual & kebal timpa VHP). */
export async function saveManualMenuOutAction(input: {
  saleDate: string;
  deptNo: number;
  artNo: number;
  menuName: string;
  qtySold: number;
  lines: Array<{
    targetStore: WebStockStore;
    itemCode: string;
    itemName?: string | null;
    unit?: string | null;
    qtyPerPortion: number;
  }>;
  note?: string | null;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  const caps = getUserCapabilities(me.username);
  const canUseManualMenu =
    caps.canAccessDailyInventory &&
    (!caps.dataSheetsOnly ||
      canAccessDataSheetStore(me.username, "kitchen") ||
      canAccessDataSheetStore(me.username, "bistro") ||
      canAccessDataSheetStore(me.username, "banquet"));
  if (!canUseManualMenu) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  const today = todayISO();
  const dateErr = validateDailyMovementDateWindow(input.saleDate, today);
  if (dateErr) return { ok: false, error: dateErr };
  const menuName = String(input.menuName ?? "").trim();
  if (!/\bbreakfast\b.*\bfit\b/i.test(menuName) && !/\bbanquet\b/i.test(menuName)) {
    return { ok: false, error: "Fitur ini khusus untuk menu Breakfast FIT dan Banquet." };
  }
  const qtySold = Number(input.qtySold);
  if (!Number.isFinite(qtySold) || qtySold <= 0) {
    return { ok: false, error: "Jumlah penjualan menu harus lebih dari 0." };
  }
  if (!Array.isArray(input.lines)) {
    return { ok: false, error: "Daftar bahan baku tidak valid." };
  }
  for (const ln of input.lines) {
    const targetStore = resolveStore(ln.targetStore);
    if (!targetStore || !canAccessDataSheetStore(me.username, targetStore)) {
      return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
    }
    if (!ln.itemCode?.trim() || !Number.isFinite(Number(ln.qtyPerPortion)) || Number(ln.qtyPerPortion) <= 0) {
      return { ok: false, error: "Setiap baris bahan wajib memilih item VHP dan takaran per porsi > 0." };
    }
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_pos_manual_menu_out", {
    p_sale_date: input.saleDate,
    p_dept_no: input.deptNo,
    p_art_no: input.artNo,
    p_menu_name: menuName,
    p_qty_sold: qtySold,
    p_lines: input.lines.map((l) => ({
      targetStore: l.targetStore,
      itemCode: l.itemCode.trim(),
      itemName: l.itemName ?? null,
      unit: l.unit ?? null,
      qtyPerPortion: Number(l.qtyPerPortion),
    })),
    p_note: input.note?.trim() || null,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { lines_saved?: number };
  const count = res.lines_saved ?? input.lines.length;
  return {
    ok: true,
    periodMonth: `${input.saleDate.slice(0, 7)}-01`,
    message:
      count > 0
        ? `Tersimpan ${count} bahan pemakaian ${menuName} (${qtySold} porsi, ${formatDateID(input.saleDate)}). Stok inventory otomatis terpotong dan terlindungi dari timpa data VHP.`
        : `Pemakaian manual ${menuName} tanggal ${formatDateID(input.saleDate)} dikosongkan dan stok dihitung ulang.`,
  };
}
