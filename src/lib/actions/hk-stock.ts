"use server";

import { revalidatePath } from "next/cache";
import { canAccessDataSheetStore, canEditDataSheets, isDataSheetsOnlyUser, isReadOnlyUser } from "@/lib/auth/capabilities";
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
  STOCK_BACKDATE_GRACE_DAYS,
  storeDisplayName,
  storeItemCodePrefix,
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

export type HkStockActionResult =
  | { ok: true; message: string; periodMonth?: string }
  | { ok: false; error: string; hasMovementsCount?: number };

const CONFLICT_MESSAGE = "Data barang ini baru saja diubah di tempat lain. Muat ulang halaman, lalu simpan lagi.";
const FORBIDDEN_STORE_MESSAGE = "Anda tidak memiliki izin untuk mengakses divisi stok ini.";
const FORBIDDEN_EDIT_MESSAGE =
  "Akses edit / hapus data tersimpan pada Data Sheets hanya diizinkan untuk akun Trian, Demon, dan Farras.";
const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";

function resolveStore(store?: string): WebStockStore | null {
  const s = store ?? "hk";
  return isWebStockStore(s) ? s : null;
}

function translateRpcError(message: string): string {
  if (/FORBIDDEN_EDIT_ACCESS/.test(message)) return FORBIDDEN_EDIT_MESSAGE;
  if (/FORBIDDEN_STORE_ACCESS/.test(message)) return FORBIDDEN_STORE_MESSAGE;
  const futureMonth = /FUTURE_MONTH_NOT_ALLOWED:(\d{4}-\d{2}-\d{2})/.exec(message);
  if (futureMonth) {
    return `Periode bulan masa depan belum dapat dibuka atau diubah (bulan berjalan saat ini ${futureMonth[1].slice(0, 7)}).`;
  }
  if (/FUTURE_MONTH_NOT_ALLOWED/.test(message)) {
    return "Periode bulan masa depan belum dapat dibuka atau diubah.";
  }
  const periodLocked = /PERIOD_LOCKED:(\d{4}-\d{2}-\d{2})/.exec(message);
  if (periodLocked) {
    return `Periode bulan ini sudah terkunci setelah masa tenggang ${STOCK_BACKDATE_GRACE_DAYS} hari berakhir pada ${formatDateID(periodLocked[1])}.`;
  }
  if (/PERIOD_LOCKED/.test(message)) {
    return `Periode bulan ini sudah terkunci setelah masa tenggang ${STOCK_BACKDATE_GRACE_DAYS} hari berakhir.`;
  }
  const backdateExpired = /BACKDATE_GRACE_EXPIRED:(\d{4}-\d{2}-\d{2})/.exec(message);
  if (backdateExpired) {
    return `Tanggal input melewati masa tenggang backdate ${STOCK_BACKDATE_GRACE_DAYS} hari (paling lama ${formatDateID(backdateExpired[1])}).`;
  }
  if (/BACKDATE_GRACE_EXPIRED/.test(message)) {
    return `Tanggal input melewati masa tenggang backdate ${STOCK_BACKDATE_GRACE_DAYS} hari.`;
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
    return "Divisi stok belum didukung oleh skema database saat ini. Pastikan migrasi 0096_daily_inventory_outlet_stores.sql dan 0110_inventory_pdf_divisions.sql sudah diterapkan.";
  }
  if (/PGRST202|42883|could not find the function|does not exist/i.test(message)) {
    return "Migrasi database terbaru (0092_sheet_audit_logs_and_guards.sql) belum terpasang. Terapkan migrasi terlebih dahulu agar pencatatan log permanen aktif.";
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
  const openedStores: WebStockStore[] = [];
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

  invalidateAfterHkStockChange(me.propertyId);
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
    message: `Tersimpan ${totalInserted} catatan harian ${storeDisplayName(validStore)} untuk tanggal ${input.movementDate}. Stok akhir sudah terhitung otomatis dan tercatat di Log Permanen.`,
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

  // Pada mode create dengan kode kosong, kirim "" agar PostgreSQL membentuk kode unik anti-bentrok di dalam kunci transaksi.
  const rpcCode =
    validated.item.mode === "create" && !String(input.itemCode ?? "").trim()
      ? ""
      : validated.item.itemCode;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("upsert_web_stock_item", {
    p_store: validStore,
    p_period_month: validated.item.periodMonth,
    p_item_code: rpcCode,
    p_item_name: validated.item.itemName,
    p_unit: validated.item.unit,
    p_stock_awal: validated.item.stockAwal,
    p_average_price: validated.item.averagePrice,
    p_expected_version: validated.item.expectedVersion,
    p_mode: validated.item.mode,
    p_change_note: validated.item.changeNote,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { created?: boolean; item_code?: string };
  const finalCode = res.item_code ?? validated.item.itemCode;
  return {
    ok: true,
    periodMonth: validated.item.periodMonth,
    message: res.created
      ? `Barang baru "${validated.item.itemName}" (${finalCode}) berhasil ditambahkan dan tercatat di Log Permanen.`
      : `Perubahan data / opname "${validated.item.itemName}" berhasil disimpan dan tercatat di Log Permanen.`,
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
